/**
 * [PP-K-PAY] C-PP-M5 · pago del plan, puro (plan §33 §5.3; diseño `pp-design-planpay.md` §2.8 y §10, que manda).
 * Lo consumen PLANPAY-a (W2: webhook, `applyPlanCreditInTx`, `commitPlanRowsInTx`), PLANPAY-b (W3: cancelar el plan,
 * estado de cuenta) y UI-PAY / STAFF3 (W4).
 *
 * La propiedad central: la asignación NUNCA propone algo que el guard de M28 (`online_charge_allocation_guard()`)
 * rechace. Si lo hiciera, el webhook abortaría con P0001 y Mercado Pago reintentaría para siempre. Por eso el test de
 * propiedades re-implementa el guard (literal del SQL aplicado, `prisma/migrations/20261111130000_pp_cobro_plan`) y
 * aplica la salida fila por fila, en el orden en que la escribe el server.
 */
import { describe, it, expect } from "vitest";
import {
  asPlanPaymentMode,
  effectivePlanPaymentMode,
  planPaymentView,
  canPayPlan,
  allocatePlanPayment,
  applyPlanCreditToBooking,
  releaseOnPlanCancel,
  planRefundBlocker,
  planCoverageLost,
  planPaymentIdempotencyKey,
  planLinkAction,
  PLAN_CHARGE_CONCEPT,
  type PlanLiveLink,
  type AllocBooking,
  type AllocCharge,
  type AllocDeposit,
  type LiveAllocation,
  type AllocationPlan,
  type PlanPaymentMode,
} from "@/lib/plan-payment-logic";
import { planBalance } from "@/lib/plan-pricing";
import { MAX_ONLINE_CHARGE_CENTS } from "@/lib/online-charge-logic";

const NOW = new Date("2026-11-11T12:00:00.000Z");
const day = (n: number) => new Date(Date.UTC(2026, 10, 11 + n, 13, 0));

const bk = (id: string, o: Partial<AllocBooking> = {}): AllocBooking => ({
  id,
  status: "CONFIRMED",
  paymentStatus: "UNPAID",
  copagoCents: 1_000_000,
  onlineDepositCents: 0,
  scheduledFor: day(1),
  practitionerId: "prA",
  legacyMoney: false,
  inFlight: false,
  ...o,
});
const ch = (id: string, amountCents: number, o: Partial<AllocCharge> = {}): AllocCharge => ({
  id,
  amountCents,
  approvedAt: NOW,
  status: "PAID",
  ...o,
});
const lv = (id: string, chargeId: string, bookingId: string, cents: number): LiveAllocation => ({ id, chargeId, bookingId, cents });

// ── Simulador del guard (M28; desde CF6b, el de M38 con la fuente seña) ───────────────────────────────────────────

type SimState = {
  bookings: Map<string, AllocBooking>;
  charges: Map<string, AllocCharge>;
  /** CF6b (M38): las señas del plan; solo una PAID a mano es fuente. */
  deposits: Map<string, AllocDeposit>;
  live: LiveAllocation[];
};

const DEAD = new Set(["CANCELLED", "NO_SHOW"]);

/**
 * Aplica la salida como el server: liberar → INSERT fila por fila (guard) → mark-paid. Tira con el texto del P0001.
 * CF6b (PSM-K2, P0-17): re-implementa `online_charge_allocation_guard` de M38 (`20261120120000_cf6_plan_sena_multa`):
 * la rama `depositId` exige la seña PAID a mano, el tope es por FUENTE, y `booking_online_deposit_total` suma las vivas
 * de pagos PAID y de la seña PAID a mano.
 */
function applyLikeServer(s: SimState, plan: AllocationPlan): SimState {
  const bookings = new Map([...s.bookings].map(([k, v]) => [k, { ...v }]));
  let live = [...s.live];
  const counts = (a: { chargeId?: string | null; depositId?: string | null }) => {
    if (a.depositId != null) {
      const d = s.deposits.get(a.depositId);
      return d?.status === "PAID" && d.paidVia === "MANUAL";
    }
    return s.charges.get(a.chargeId as string)?.status === "PAID";
  };
  const sameSource = (a: LiveAllocation, ins: { chargeId?: string; depositId?: string }) =>
    ins.depositId != null ? a.depositId === ins.depositId : a.chargeId === ins.chargeId;
  for (const r of plan.releases) {
    const a = live.find((x) => x.id === r.allocationId);
    if (!a) throw new Error(`release de una asignación que no está viva: ${r.allocationId}`);
    live = live.filter((x) => x.id !== r.allocationId);
    // booking_resync_online_deposit: el total baja (solo cuentan las de fuentes que cuentan).
    if (counts(a)) bookings.get(a.bookingId)!.onlineDepositCents -= a.cents;
  }
  let seq = 0;
  for (const ins of plan.inserts) {
    if (!Number.isInteger(ins.cents) || ins.cents < 1 || ins.cents > 100_000_000) throw new Error("cents_check");
    if ((ins.chargeId != null) === (ins.depositId != null)) throw new Error("23514 OnlineChargeAllocation_source_check");
    const b = bookings.get(ins.bookingId);
    if (!b || DEAD.has(b.status) || !["UNPAID", "FAILED"].includes(b.paymentStatus)) {
      throw new Error(`P0001 el turno ${ins.bookingId} no es un turno vivo e impago del plan`);
    }
    let amount: number;
    if (ins.chargeId != null) {
      const c = s.charges.get(ins.chargeId);
      if (!c || c.status !== "PAID") throw new Error(`P0001 el cobro ${ins.chargeId} no es un pago PAID`);
      amount = c.amountCents;
    } else {
      const d = s.deposits.get(ins.depositId as string);
      if (!d || d.status !== "PAID" || d.paidVia !== "MANUAL") throw new Error(`P0001 la seña ${ins.depositId} no es una seña cobrada a mano`);
      amount = d.amountCents;
    }
    if (b.copagoCents == null || b.onlineDepositCents + ins.cents > b.copagoCents) {
      throw new Error(`P0001 asignaría ${ins.cents} más de lo que le falta cobrar al turno ${b.id}`);
    }
    const used = live.filter((a) => sameSource(a, ins)).reduce((t, a) => t + a.cents, 0);
    if (used + ins.cents > amount) throw new Error(`P0001 asignaría ${used + ins.cents} de un cobro de ${amount}`);
    const id = `new${seq++}-${ins.chargeId ?? ins.depositId}-${ins.bookingId}`;
    live.push({ id, chargeId: ins.chargeId ?? null, depositId: ins.depositId ?? null, bookingId: ins.bookingId, cents: ins.cents });
    b.onlineDepositCents += ins.cents;
  }
  for (const id of plan.markPaid) {
    const b = bookings.get(id)!;
    if (b.onlineDepositCents !== b.copagoCents) throw new Error(`mark-paid de un turno no cubierto: ${id}`);
    b.paymentStatus = "PAID";
  }
  return { bookings, charges: s.charges, deposits: s.deposits, live };
}

const stateOf = (
  charges: AllocCharge[],
  bookings: AllocBooking[],
  live: LiveAllocation[] = [],
  deposits: AllocDeposit[] = []
): SimState => ({
  charges: new Map(charges.map((c) => [c.id, c])),
  bookings: new Map(bookings.map((b) => [b.id, b])),
  deposits: new Map(deposits.map((d) => [d.id, d])),
  live,
});
const inputOf = (s: SimState) => ({
  charges: [...s.charges.values()],
  deposits: [...s.deposits.values()],
  bookings: [...s.bookings.values()],
  live: s.live,
});
const sum = (xs: readonly { cents: number }[]) => xs.reduce((t, x) => t + x.cents, 0);
const paidTotal = (charges: AllocCharge[]) => charges.filter((c) => c.status === "PAID").reduce((t, c) => t + c.amountCents, 0);

// ── Modo ────────────────────────────────────────────────────────────────────────────────────────────────────────

describe("[PP-KPAY10] modo efectivo = override del plan ?? el del consultorio ?? PER_BOOKING", () => {
  it("tabla 4 × 4 (consultorio sin fila de política = null)", () => {
    const modes: (PlanPaymentMode | null)[] = [null, "PER_BOOKING", "TOTAL", "BOTH"];
    for (const policy of modes) {
      for (const program of modes) {
        expect(effectivePlanPaymentMode(policy, program)).toBe(program ?? policy ?? "PER_BOOKING");
      }
    }
  });

  it("solo los 3 valores del CHECK (mayúsculas exactas); cualquier otro cae al siguiente nivel", () => {
    expect(asPlanPaymentMode("TOTAL")).toBe("TOTAL");
    expect(asPlanPaymentMode("total")).toBeNull();
    expect(asPlanPaymentMode("")).toBeNull();
    expect(effectivePlanPaymentMode("BOTH", "otro")).toBe("BOTH");
  });
});

// ── Vista P3 ────────────────────────────────────────────────────────────────────────────────────────────────────

describe("[PP-KPAY11] P3 · Pactado / Pagado / Falta pagar / Saldo a favor, con PACKAGE y PER_SESSION (P4)", () => {
  const sessions = (n: number, done = 0) =>
    Array.from({ length: n }, (_, i) => ({ priceCents: 1_000_000, completed: i < done }));
  const unpaid = (n: number) =>
    Array.from({ length: n }, () => ({ status: "CONFIRMED" as const, paymentStatus: "UNPAID" as const, copagoCents: 1_000_000, onlineDepositCents: 0 }));
  const paid = (n: number) =>
    Array.from({ length: n }, () => ({ status: "COMPLETED" as const, paymentStatus: "PAID" as const, copagoCents: 1_000_000, onlineDepositCents: 0 }));

  it("PACKAGE $80.000 con 2 cobradas a mano → Falta pagar $60.000 (fila 1 de §4)", () => {
    const v = planPaymentView({
      pricing: { mode: "PACKAGE", totalPriceCents: 8_000_000 },
      sessions: sessions(8, 2),
      bookings: [...paid(2), ...unpaid(6)],
    });
    expect(v).toMatchObject({ agreedCents: 8_000_000, paidCents: 2_000_000, inProcessCents: 0, dueCents: 6_000_000, overpaidCents: 0 });
  });

  it("PER_SESSION $10.000 × 8 con seña de $3.000 → Falta pagar $77.000 (fila 2)", () => {
    const bookings = unpaid(8);
    bookings[2] = { ...bookings[2], onlineDepositCents: 300_000 };
    const v = planPaymentView({ pricing: { mode: "PER_SESSION", pricePerSessionCents: 1_000_000 }, sessions: sessions(8), bookings });
    expect(v).toMatchObject({ agreedCents: 8_000_000, paidCents: 300_000, dueCents: 7_700_000, overpaidCents: 0 });
  });

  it("prepago entero con solo 5 turnos: el crédito es Pagado; prepagar y hacer 2 NO es «a favor» (P3)", () => {
    const v = planPaymentView({
      pricing: { mode: "PACKAGE", totalPriceCents: 8_000_000 },
      sessions: sessions(8, 2),
      bookings: [...paid(2), ...Array.from({ length: 3 }, () => ({ status: "CONFIRMED" as const, paymentStatus: "PAID" as const, copagoCents: 1_000_000, onlineDepositCents: 1_000_000 }))],
      planCreditCents: 3_000_000,
    });
    expect(v).toMatchObject({ agreedCents: 8_000_000, paidCents: 8_000_000, dueCents: 0, overpaidCents: 0 });
    // El «a favor contra lo devengado» de hoy (staff) sigue en `balance`, sin tocar.
    expect(v.balance.creditCents).toBeGreaterThan(0);
  });

  it("pagó de más → Saldo a favor = pagado − pactado", () => {
    const v = planPaymentView({
      pricing: { mode: "PER_SESSION", pricePerSessionCents: 1_000_000 },
      sessions: sessions(2),
      bookings: unpaid(2),
      planCreditCents: 2_500_000,
    });
    expect(v).toMatchObject({ agreedCents: 2_000_000, paidCents: 2_500_000, dueCents: 0, overpaidCents: 500_000 });
  });

  it("pago del plan en proceso resta de Falta pagar (no es Pagado)", () => {
    const v = planPaymentView({
      pricing: { mode: "PACKAGE", totalPriceCents: 8_000_000 },
      sessions: sessions(8),
      bookings: unpaid(8),
      planChargesInProcessCents: 8_000_000,
    });
    expect(v).toMatchObject({ paidCents: 0, inProcessCents: 8_000_000, dueCents: 0 });
  });

  it("plan CANCELLED: pactado = devengado (S14r); prepago de más → Saldo a favor (fila de §4)", () => {
    const v = planPaymentView({
      pricing: { mode: "PACKAGE", totalPriceCents: 8_000_000 },
      sessions: sessions(8, 3),
      bookings: paid(3),
      programStatus: "CANCELLED",
      planCreditCents: 5_000_000,
    });
    expect(v).toMatchObject({ agreedCents: 3_000_000, paidCents: 8_000_000, dueCents: 0, overpaidCents: 5_000_000 });
  });

  it("sin precio → pactado y falta pagar null", () => {
    const v = planPaymentView({ pricing: null, sessions: sessions(2), bookings: unpaid(2) });
    expect(v).toMatchObject({ agreedCents: null, dueCents: null, overpaidCents: 0 });
  });

  it("la base es `planBalance` (no una copia): mismos pagado y en proceso sin los términos de M28", () => {
    const i = { pricing: { mode: "PACKAGE" as const, totalPriceCents: 8_000_000 }, sessions: sessions(8, 1), bookings: [...paid(1), ...unpaid(7)] };
    const b = planBalance(i);
    const v = planPaymentView(i);
    expect(v.balance).toEqual(b);
    expect(v.paidCents).toBe(b.collectedCents);
    expect(v.inProcessCents).toBe(b.inProcessCents);
  });

  it("crédito que no es plata (negativo, float) → tira: un due inventado cobraría de más", () => {
    expect(() => planPaymentView({ pricing: null, sessions: [], bookings: [], planCreditCents: -1 })).toThrow(RangeError);
    expect(() => planPaymentView({ pricing: null, sessions: [], bookings: [], planCreditCents: 1.5 })).toThrow(RangeError);
  });
});

// ── ¿Se puede pagar? ────────────────────────────────────────────────────────────────────────────────────────────

describe("[PP-KPAY12] canPayPlan: P2 (ACTIVE o COMPLETED con deuda), P6 (el staff ignora el modo)", () => {
  const ok = {
    via: "portal" as const,
    connectMode: "fake",
    accountActive: true,
    program: { status: "ACTIVE" as const, archived: false, hasPrice: true, practitionerId: "prA" },
    mode: "TOTAL" as const,
    dueCents: 6_000_000,
    inFlight: false,
  };

  it("ACTIVE y COMPLETED con deuda → ok con el monto = falta pagar", () => {
    expect(canPayPlan(ok)).toEqual({ ok: true, amountCents: 6_000_000, capped: false });
    expect(canPayPlan({ ...ok, program: { ...ok.program, status: "COMPLETED" } })).toEqual({ ok: true, amountCents: 6_000_000, capped: false });
  });

  it("PAUSED, CANCELLED, archivado, sin precio o sin responsable → not-payable con el detalle", () => {
    expect(canPayPlan({ ...ok, program: { ...ok.program, status: "PAUSED" } })).toEqual({ ok: false, reason: "not-payable", detail: "status" });
    expect(canPayPlan({ ...ok, program: { ...ok.program, status: "CANCELLED" } })).toEqual({ ok: false, reason: "not-payable", detail: "status" });
    expect(canPayPlan({ ...ok, program: { ...ok.program, archived: true } })).toEqual({ ok: false, reason: "not-payable", detail: "archived" });
    expect(canPayPlan({ ...ok, program: { ...ok.program, hasPrice: false } })).toEqual({ ok: false, reason: "not-payable", detail: "no-price" });
    expect(canPayPlan({ ...ok, program: { ...ok.program, practitionerId: null } })).toEqual({ ok: false, reason: "not-payable", detail: "no-practitioner" });
  });

  it("portal con PER_BOOKING → mode; el staff con el mismo plan sí puede (P6)", () => {
    expect(canPayPlan({ ...ok, mode: "PER_BOOKING" })).toEqual({ ok: false, reason: "mode" });
    expect(canPayPlan({ ...ok, via: "staff", mode: "PER_BOOKING" })).toEqual({ ok: true, amountCents: 6_000_000, capped: false });
    expect(canPayPlan({ ...ok, mode: "BOTH" }).ok).toBe(true);
  });

  it("MP apagado, sin cuenta, pago en proceso, nada que pagar o menos de $1", () => {
    expect(canPayPlan({ ...ok, connectMode: "off" })).toEqual({ ok: false, reason: "mp-off" });
    expect(canPayPlan({ ...ok, accountActive: false })).toEqual({ ok: false, reason: "no-account" });
    expect(canPayPlan({ ...ok, inFlight: true })).toEqual({ ok: false, reason: "in-flight" });
    expect(canPayPlan({ ...ok, dueCents: 0 })).toEqual({ ok: false, reason: "nothing-due" });
    expect(canPayPlan({ ...ok, dueCents: null })).toEqual({ ok: false, reason: "not-payable", detail: "no-price" });
    expect(canPayPlan({ ...ok, dueCents: 99 })).toEqual({ ok: false, reason: "below-min" });
  });

  it("falta pagar > $1.000.000 (tope del CHECK de M18) → se cobra el tope y el resto queda en Falta pagar", () => {
    expect(canPayPlan({ ...ok, dueCents: MAX_ONLINE_CHARGE_CENTS + 1 })).toEqual({ ok: true, amountCents: MAX_ONLINE_CHARGE_CENTS, capped: true });
  });

  it("idempotencyKey y concepto del pago del plan (C-PP6: sin servicio)", () => {
    const u = "3f2b6a1e-9c4d-4e8f-a1b2-c3d4e5f60718";
    expect(planPaymentIdempotencyKey("portal", "prog1", u)).toBe(`portal:plan:prog1:${u}`);
    expect(planPaymentIdempotencyKey("staff", "prog1", u)).toBe(`plan:prog1:${u}`);
    expect(() => planPaymentIdempotencyKey("staff", "p:1", u)).toThrow(RangeError);
    expect(PLAN_CHARGE_CONCEPT).toBe("Saldo del plan");
  });
});

// ── Asignación (§2.8 enmendado por P5) ──────────────────────────────────────────────────────────────────────────

describe("[PP-KPAY13] asignación: orden por fecha e id, tope en la cuota, el último parcial", () => {
  it("cubre por scheduledFor y después por id; el último queda en parte; crédito 0", () => {
    const s = stateOf(
      [ch("c1", 2_500_000)],
      [bk("b3", { scheduledFor: day(3) }), bk("b1b", { scheduledFor: day(1) }), bk("b1a", { scheduledFor: day(1) }), bk("b0", { scheduledFor: day(-2), status: "COMPLETED" })]
    );
    const p = allocatePlanPayment(inputOf(s));
    expect(p.inserts).toEqual([
      { chargeId: "c1", bookingId: "b0", cents: 1_000_000 },
      { chargeId: "c1", bookingId: "b1a", cents: 1_000_000 },
      { chargeId: "c1", bookingId: "b1b", cents: 500_000 },
    ]);
    expect(p.markPaid).toEqual(["b0", "b1a"]);
    expect(p.creditAfterCents).toBe(0);
    expect(p.releases).toEqual([]);
    applyLikeServer(s, p);
  });
});

describe("[PP-KPAY14] P5: cubre turnos de CUALQUIER profesional del plan", () => {
  it("un turno de otro profesional es elegible (reemplaza E-3)", () => {
    const s = stateOf([ch("c1", 2_000_000)], [bk("a", { practitionerId: "prA" }), bk("b", { practitionerId: "prB", scheduledFor: day(2) })]);
    const p = allocatePlanPayment(inputOf(s));
    expect(p.inserts.map((i) => i.bookingId)).toEqual(["a", "b"]);
    expect(p.markPaid).toEqual(["a", "b"]);
  });
});

describe("[PP-KPAY15] turno con seña previa: la cuota es copago − señas − asignaciones vivas", () => {
  it("seña de $3.000 → recibe $7.000 y queda cubierto", () => {
    const s = stateOf([ch("c1", 1_700_000)], [bk("s", { onlineDepositCents: 300_000 }), bk("t", { scheduledFor: day(2) })]);
    const p = allocatePlanPayment(inputOf(s));
    expect(p.inserts).toEqual([
      { chargeId: "c1", bookingId: "s", cents: 700_000 },
      { chargeId: "c1", bookingId: "t", cents: 1_000_000 },
    ]);
    expect(p.markPaid).toEqual(["s", "t"]);
    applyLikeServer(s, p);
  });

  it("asignación viva previa de otro cobro cuenta (el total del trigger ya la suma)", () => {
    const s = stateOf(
      [ch("c0", 400_000, { approvedAt: day(-5) }), ch("c1", 600_000)],
      [bk("x", { onlineDepositCents: 400_000 })],
      [lv("a0", "c0", "x", 400_000)]
    );
    const p = allocatePlanPayment(inputOf(s));
    expect(p.inserts).toEqual([{ chargeId: "c1", bookingId: "x", cents: 600_000 }]);
    expect(p.markPaid).toEqual(["x"]);
    expect(p.creditAfterCents).toBe(0);
  });
});

describe("[PP-KPAY16] elegibilidad: lo que el guard rechaza o lo que cobraría dos veces", () => {
  it("PAID, AUTHORIZED, REFUNDED, legado, inFlight, sin copago, copago 0, muertos → no se tocan; todo queda de crédito", () => {
    const s = stateOf(
      [ch("c1", 5_000_000)],
      [
        bk("paid", { paymentStatus: "PAID" }),
        bk("auth", { paymentStatus: "AUTHORIZED" }),
        bk("ref", { paymentStatus: "REFUNDED" }),
        bk("legacy", { legacyMoney: true }),
        bk("flight", { inFlight: true }),
        bk("nocopago", { copagoCents: null }),
        bk("zero", { copagoCents: 0 }),
        bk("canc", { status: "CANCELLED" }),
        bk("noshow", { status: "NO_SHOW" }),
      ]
    );
    const p = allocatePlanPayment(inputOf(s));
    expect(p.inserts).toEqual([]);
    expect(p.markPaid).toEqual([]);
    expect(p.creditAfterCents).toBe(5_000_000);
  });

  it("FAILED y PENDING sí son elegibles (el guard los acepta)", () => {
    const s = stateOf([ch("c1", 2_000_000)], [bk("f", { paymentStatus: "FAILED" }), bk("p", { status: "PENDING", scheduledFor: day(2) })]);
    expect(allocatePlanPayment(inputOf(s)).markPaid).toEqual(["f", "p"]);
  });
});

describe("[PP-KPAY17] pago mayor que la deuda → el sobrante es crédito (derivado, sin filas: E-2)", () => {
  it("$100.000 sobre 2 turnos de $10.000 → 2 cubiertos y $80.000 de crédito", () => {
    const s = stateOf([ch("c1", 10_000_000)], [bk("a"), bk("b", { scheduledFor: day(2) })]);
    const p = allocatePlanPayment(inputOf(s));
    expect(sum(p.inserts)).toBe(2_000_000);
    expect(p.creditAfterCents).toBe(8_000_000);
  });
});

describe("[PP-KPAY18] varios cobros: el más viejo primero; un turno partido entre dos cobros", () => {
  it("c-old ($6.000) y c-new ($10.000) sobre 2 turnos de $10.000", () => {
    const s = stateOf(
      [ch("c-new", 1_000_000, { approvedAt: day(0) }), ch("c-old", 600_000, { approvedAt: day(-3) })],
      [bk("a"), bk("b", { scheduledFor: day(2) })]
    );
    const p = allocatePlanPayment(inputOf(s));
    expect(p.inserts).toEqual([
      { chargeId: "c-old", bookingId: "a", cents: 600_000 },
      { chargeId: "c-new", bookingId: "a", cents: 400_000 },
      { chargeId: "c-new", bookingId: "b", cents: 600_000 },
    ]);
    expect(p.markPaid).toEqual(["a"]);
    applyLikeServer(s, p);
  });

  it("mismo approvedAt → desempata por id", () => {
    const s = stateOf([ch("z", 500_000), ch("m", 500_000)], [bk("a")]);
    expect(allocatePlanPayment(inputOf(s)).inserts.map((i) => i.chargeId)).toEqual(["m", "z"]);
  });

  it("un cobro con reintegro pedido (`requested`) no se consume (§5.2.4) pero su plata sigue en el crédito", () => {
    const s = stateOf([ch("c1", 1_000_000, { refundRequested: true })], [bk("a")]);
    const p = allocatePlanPayment(inputOf(s));
    expect(p.inserts).toEqual([]);
    expect(p.creditAfterCents).toBe(1_000_000);
  });

  it("un cobro que no está PAID no se asigna ni es crédito", () => {
    const s = stateOf([ch("c1", 1_000_000, { status: "REFUNDED" }), ch("c2", 1_000_000, { status: "AUTHORIZED" })], [bk("a")]);
    const p = allocatePlanPayment(inputOf(s));
    expect(p.inserts).toEqual([]);
    expect(p.creditAfterCents).toBe(0);
  });
});

describe("[PP-KPAY19] liberar: el parcial de un turno muerto sí; el PAID muerto nunca", () => {
  it("lo liberado vuelve al cobro y se reasigna en la misma corrida sin pasar el tope del cobro", () => {
    const s = stateOf(
      [ch("c1", 1_000_000)],
      [bk("dead", { status: "CANCELLED", onlineDepositCents: 400_000, scheduledFor: day(-1) }), bk("alive", { scheduledFor: day(3) })],
      [lv("a1", "c1", "dead", 400_000), lv("a2", "c1", "alive", 600_000)]
    );
    // `alive` ya tenía 600_000 asignados: su total del trigger los suma.
    s.bookings.get("alive")!.onlineDepositCents = 600_000;
    const p = allocatePlanPayment(inputOf(s));
    expect(p.releases).toEqual([{ allocationId: "a1", chargeId: "c1", bookingId: "dead", cents: 400_000 }]);
    expect(p.inserts).toEqual([{ chargeId: "c1", bookingId: "alive", cents: 400_000 }]);
    expect(p.markPaid).toEqual(["alive"]);
    applyLikeServer(s, p);
  });

  it("turno muerto cubierto entero (PAID por el plan) no se libera: su reemplazo quedó en $0", () => {
    const s = stateOf(
      [ch("c1", 1_000_000)],
      [bk("dead", { status: "NO_SHOW", paymentStatus: "PAID", onlineDepositCents: 1_000_000 })],
      [lv("a1", "c1", "dead", 1_000_000)]
    );
    const p = allocatePlanPayment(inputOf(s));
    expect(p.releases).toEqual([]);
    expect(p.creditAfterCents).toBe(0);
  });

  it("turno muerto con un pago en proceso o AUTHORIZED no se libera (si MP lo cobra, el copago entero contaría dos veces)", () => {
    const s = stateOf(
      [ch("c1", 1_000_000)],
      [
        bk("d1", { status: "CANCELLED", inFlight: true, onlineDepositCents: 300_000 }),
        bk("d2", { status: "CANCELLED", paymentStatus: "AUTHORIZED", onlineDepositCents: 300_000 }),
      ],
      [lv("a1", "c1", "d1", 300_000), lv("a2", "c1", "d2", 300_000)]
    );
    expect(allocatePlanPayment(inputOf(s)).releases).toEqual([]);
  });
});

describe("[PP-KPAY20] H-MIG2-4: los links ACTIVE de los turnos que cubre (entero o en parte) se anulan", () => {
  it("lista los cobros ACTIVE de cada turno cubierto; el que no recibe nada no se toca", () => {
    const s = stateOf(
      [ch("c1", 1_500_000)],
      [
        bk("a", { activeChargeIds: ["lk-a"] }),
        bk("b", { scheduledFor: day(2), activeChargeIds: ["lk-b2", "lk-b1"] }),
        bk("c", { scheduledFor: day(3), activeChargeIds: ["lk-c"] }),
      ]
    );
    const p = allocatePlanPayment(inputOf(s));
    expect(p.cancelLinks).toEqual([
      { bookingId: "a", chargeIds: ["lk-a"] },
      { bookingId: "b", chargeIds: ["lk-b1", "lk-b2"] },
    ]);
  });

  it("un link AUTHORIZED vuelve el turno `inFlight`: no se cubre y el monto queda de crédito", () => {
    const s = stateOf([ch("c1", 1_000_000)], [bk("a", { inFlight: true, activeChargeIds: [] })]);
    const p = allocatePlanPayment(inputOf(s));
    expect(p.inserts).toEqual([]);
    expect(p.cancelLinks).toEqual([]);
    expect(p.creditAfterCents).toBe(1_000_000);
  });
});

describe("[PP-KPAY21] centavos impares: nunca se pierde ni se crea un centavo", () => {
  it("cobros y cuotas con centavos: Σ asignado + crédito = Σ cobros PAID", () => {
    const charges = [ch("c1", 333_333, { approvedAt: day(-2) }), ch("c2", 100_001, { approvedAt: day(-1) }), ch("c3", 77)];
    const bookings = [bk("a", { copagoCents: 333_334 }), bk("b", { copagoCents: 33_333, scheduledFor: day(2) }), bk("c", { copagoCents: 66_667, onlineDepositCents: 1, scheduledFor: day(3) })];
    const s = stateOf(charges, bookings);
    const p = allocatePlanPayment(inputOf(s));
    expect(sum(p.inserts) + p.creditAfterCents).toBe(paidTotal(charges));
    for (const i of p.inserts) expect(Number.isInteger(i.cents)).toBe(true);
    applyLikeServer(s, p);
  });
});

// ── Propiedades con semillas (el repo no usa fast-check) ────────────────────────────────────────────────────────

/**
 * mulberry32. No el LCG de `availability-classify.test.ts`: con semillas consecutivas su primer valor casi no cambia
 * (+1664525/2³² por semilla) y las 600 corridas salían casi iguales (medido: 82 filas en 600 corridas; con mulberry32 y cobros chicos, 311 filas, 62 liberadas, 55 en parte).
 */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

function randomScenario(seed: number): SimState {
  const r = rng(seed);
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)];
  const nB = 1 + Math.floor(r() * 9);
  const bookings: AllocBooking[] = [];
  for (let i = 0; i < nB; i++) {
    const copago = r() < 0.1 ? pick([null, 0]) : 1 + Math.floor(r() * 2_000_000);
    const dep = copago && r() < 0.3 ? Math.floor(r() * copago) : 0;
    bookings.push(
      bk(`b${i}`, {
        status: pick(["PENDING", "CONFIRMED", "COMPLETED", "COMPLETED", "CONFIRMED", "CANCELLED", "NO_SHOW"] as const),
        paymentStatus: pick(["UNPAID", "UNPAID", "UNPAID", "FAILED", "PAID", "AUTHORIZED", "REFUNDED"] as const),
        copagoCents: copago,
        onlineDepositCents: dep,
        scheduledFor: day(Math.floor(r() * 20) - 10),
        practitionerId: pick(["prA", "prB"]),
        legacyMoney: r() < 0.05,
        inFlight: r() < 0.1,
        activeChargeIds: r() < 0.2 ? [`lk${i}`] : [],
      })
    );
  }
  const nC = 1 + Math.floor(r() * 4);
  const charges: AllocCharge[] = [];
  for (let i = 0; i < nC; i++) {
    charges.push(
      // Cobros chicos frente a la deuda: la primera corrida deja turnos sin cubrir o en parte, que la corrida bajo test
      // llena con lo liberado y con el pago nuevo.
      ch(`c${i}`, 100 + Math.floor(r() * 1_200_000), {
        approvedAt: day(Math.floor(r() * 5) - 5),
        status: r() < 0.85 ? "PAID" : pick(["REFUNDED", "AUTHORIZED"] as const),
        refundRequested: r() < 0.1,
      })
    );
  }
  // CF6b (M38): la seña del plan como segunda fuente. A mano PAID (fuente), o PENDING / WAIVED / PAID por Mercado
  // Pago (no son fuente: el guard las rechaza y el total del trigger no las suma). Con su propio generador, así la
  // secuencia de turnos y cobros de cada semilla es la de antes de M38 (los umbrales de abajo no se tocan). La mitad
  // existe desde el principio (tiene vivas que se liberan) y la otra mitad se cobra después (plata nueva, como el pago cN).
  const rd = rng(seed ^ 0x5eed5eed);
  let deposit: AllocDeposit | null = null;
  let depositLater = false;
  if (rd() < 0.6) {
    const status = (["PAID", "PAID", "PAID", "PENDING", "WAIVED"] as const)[Math.floor(rd() * 5)];
    const paidVia = status === "PAID" ? (rd() < 0.8 ? ("MANUAL" as const) : ("ONLINE" as const)) : null;
    deposit = {
      id: "dep1",
      amountCents: 100 + Math.floor(rd() * 1_500_000),
      status,
      paidVia,
      paidAt: status === "PAID" ? day(Math.floor(rd() * 5) - 6) : null,
    };
    depositLater = rd() < 0.5;
  }
  const deposits: AllocDeposit[] = deposit && !depositLater ? [deposit] : [];
  let s = stateOf(charges, bookings, [], deposits);
  const first = allocatePlanPayment(inputOf(s));
  s = applyLikeServer(s, first);
  for (const b of s.bookings.values()) {
    if (b.paymentStatus === "UNPAID" && r() < 0.25) b.status = pick(["CANCELLED", "NO_SHOW"] as const);
  }
  // Un pago nuevo del plan llega después (el caso del webhook), así la corrida bajo test tiene plata nueva que repartir
  // además de la liberada.
  if (r() < 0.7) {
    const c = ch(`cN`, 1 + Math.floor(r() * 4_000_000), { approvedAt: day(1) });
    s = { ...s, charges: new Map([...s.charges, [c.id, c]]) };
  }
  if (deposit && depositLater) s = { ...s, deposits: new Map([[deposit.id, deposit]]) };
  return s;
}

describe("[PP-KPAY22] propiedades (600 semillas): guard de M28 (desde CF6b, M38 con la fuente seña), sin sobrecobertura, determinista, idempotente", () => {
  it("la salida pasa el guard fila por fila, Σ ≤ disponible y la invariante de suma se cumple", () => {
    // Anti-false-green: que las 600 semillas de verdad liberen, partan cobros y dejen turnos en parte.
    const seen = { inserts: 0, releases: 0, partial: 0, split: 0, markPaid: 0, deposit: 0 };
    for (let seed = 1; seed <= 600; seed++) {
      const s = randomScenario(seed);
      const p = allocatePlanPayment(inputOf(s));
      seen.inserts += p.inserts.length;
      seen.releases += p.releases.length;
      seen.markPaid += p.markPaid.length;
      seen.partial += new Set(p.inserts.map((x) => x.bookingId)).size - p.markPaid.length;
      seen.split += p.inserts.length - new Set(p.inserts.map((x) => x.bookingId)).size;
      const after = applyLikeServer(s, p); // tira si el guard rechazaría algo
      // Ningún turno por encima de su cuota.
      for (const b of after.bookings.values()) {
        if (p.inserts.some((i) => i.bookingId === b.id)) expect(b.onlineDepositCents).toBeLessThanOrEqual(b.copagoCents ?? 0);
      }
      // Invariante de suma: Σ fuentes (cobros PAID + seña PAID a mano) = Σ asignaciones vivas de esas fuentes + crédito.
      const paidIds = new Set([...after.charges.values()].filter((c) => c.status === "PAID").map((c) => c.id));
      const manual = [...after.deposits.values()].filter((d) => d.status === "PAID" && d.paidVia === "MANUAL");
      const manualIds = new Set(manual.map((d) => d.id));
      const livePaid = after.live.filter((a) => (a.depositId != null ? manualIds.has(a.depositId) : paidIds.has(a.chargeId as string)));
      expect(sum(livePaid) + p.creditAfterCents).toBe(paidTotal([...after.charges.values()]) + manual.reduce((t, d) => t + d.amountCents, 0));
      // Ninguna fuente con más asignado que su monto.
      for (const c of after.charges.values()) {
        expect(sum(after.live.filter((a) => a.chargeId === c.id))).toBeLessThanOrEqual(c.amountCents);
      }
      for (const d of after.deposits.values()) {
        expect(sum(after.live.filter((a) => a.depositId === d.id))).toBeLessThanOrEqual(d.amountCents);
      }
      seen.deposit += p.inserts.filter((i) => i.depositId != null).length;
      // Todo turno que quedó cubierto entero está en markPaid (no queda un UNPAID con total = copago por esta corrida).
      for (const id of new Set(p.inserts.map((i) => i.bookingId))) {
        const b = after.bookings.get(id)!;
        expect(b.paymentStatus === "PAID").toBe(b.onlineDepositCents === b.copagoCents);
      }
    }
    expect(seen.inserts).toBeGreaterThan(300);
    expect(seen.releases).toBeGreaterThan(20);
    expect(seen.partial).toBeGreaterThan(20);
    expect(seen.split).toBeGreaterThan(5);
    expect(seen.markPaid).toBeGreaterThan(100);
    // CF6b: la fuente seña de verdad se usa en las semillas (no solo pagos del plan).
    expect(seen.deposit).toBeGreaterThan(30);
  });

  it("determinista: el mismo estado en otro orden da la misma salida", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const s = randomScenario(seed);
      const i = inputOf(s);
      const a = allocatePlanPayment(i);
      const b = allocatePlanPayment({
        charges: [...i.charges].reverse(),
        deposits: [...i.deposits].reverse(),
        bookings: [...i.bookings].reverse(),
        live: [...i.live].reverse(),
      });
      expect(b).toEqual(a);
    }
  });

  it("idempotente: con el resultado aplicado, correrlo de nuevo no hace nada y el crédito no cambia", () => {
    for (let seed = 1; seed <= 600; seed++) {
      const s = randomScenario(seed);
      const p = allocatePlanPayment(inputOf(s));
      const after = applyLikeServer(s, p);
      const again = allocatePlanPayment(inputOf(after));
      expect(again.releases).toEqual([]);
      expect(again.inserts).toEqual([]);
      expect(again.markPaid).toEqual([]);
      expect(again.cancelLinks).toEqual([]);
      expect(again.creditAfterCents).toBe(p.creditAfterCents);
    }
  });
});

// ── Consumo del crédito (E-1) ───────────────────────────────────────────────────────────────────────────────────

describe("[PP-KPAY23] applyPlanCreditToBooking: el crédito cubre los turnos nuevos del plan (commitPlanRowsInTx)", () => {
  it("solo los turnos pedidos reciben asignación; liberar sigue siendo del plan entero", () => {
    const s = stateOf(
      [ch("c1", 3_000_000)],
      [
        bk("old", { scheduledFor: day(1), inFlight: false }),
        bk("new1", { scheduledFor: day(5) }),
        bk("new2", { scheduledFor: day(6), practitionerId: "prB" }),
        bk("dead", { status: "CANCELLED", onlineDepositCents: 200_000 }),
      ],
      [lv("a-dead", "c1", "dead", 200_000)]
    );
    const p = applyPlanCreditToBooking({ ...inputOf(s), bookingIds: ["new2", "new1"] });
    expect(p.releases.map((r) => r.allocationId)).toEqual(["a-dead"]);
    expect(p.inserts).toEqual([
      { chargeId: "c1", bookingId: "new1", cents: 1_000_000 },
      { chargeId: "c1", bookingId: "new2", cents: 1_000_000 },
    ]);
    expect(p.creditAfterCents).toBe(1_000_000);
    applyLikeServer(s, p);
  });

  it("sin crédito no hace nada", () => {
    const s = stateOf([ch("c1", 1_000_000)], [bk("a", { onlineDepositCents: 1_000_000, paymentStatus: "PAID" }), bk("n")], [lv("x", "c1", "a", 1_000_000)]);
    const p = applyPlanCreditToBooking({ ...inputOf(s), bookingIds: ["n"] });
    expect(p.inserts).toEqual([]);
    expect(p.creditAfterCents).toBe(0);
  });
});

// ── Cancelar el plan (P7 + fila 18) ─────────────────────────────────────────────────────────────────────────────

describe("[PP-KPAY24] releaseOnPlanCancel: libera los futuros (también los cubiertos), el crédito va a realizados impagos", () => {
  it("3 realizadas PAID por el plan + 5 futuras cubiertas → 5 desmarcadas y liberadas, crédito = lo de las 5", () => {
    const done = [0, 1, 2].map((i) => bk(`d${i}`, { status: "COMPLETED", paymentStatus: "PAID", onlineDepositCents: 1_000_000, scheduledFor: day(-5 + i) }));
    const fut = [0, 1, 2, 3, 4].map((i) => bk(`f${i}`, { paymentStatus: "PAID", onlineDepositCents: 1_000_000, scheduledFor: day(1 + i) }));
    const live = [...done, ...fut].map((b) => lv(`a-${b.id}`, "c1", b.id, 1_000_000));
    const s = stateOf([ch("c1", 8_000_000)], [...done, ...fut], live);
    const r = releaseOnPlanCancel({ ...inputOf(s), now: NOW });
    expect(r.cancel).toEqual(["f0", "f1", "f2", "f3", "f4"]);
    expect(r.unmarkPaid).toEqual(["f0", "f1", "f2", "f3", "f4"]);
    expect(r.releases.map((x) => x.bookingId)).toEqual(["f0", "f1", "f2", "f3", "f4"]);
    expect(r.kept).toEqual([]);
    expect(r.moneyToResolve).toEqual([]);
    expect(r.allocation.inserts).toEqual([]);
    expect(r.creditAfterCents).toBe(5_000_000);
  });

  it("fila 18: el crédito liberado se imputa a turnos REALIZADOS impagos del mismo plan; el resto va al reintegro", () => {
    const s = stateOf(
      [ch("c1", 2_000_000)],
      [
        bk("done-unpaid", { status: "COMPLETED", scheduledFor: day(-3) }),
        bk("past-confirmed", { status: "CONFIRMED", scheduledFor: day(-1) }),
        bk("fut", { paymentStatus: "PAID", onlineDepositCents: 1_000_000, scheduledFor: day(2) }),
        bk("fut2", { onlineDepositCents: 1_000_000, copagoCents: 2_000_000, scheduledFor: day(3) }),
      ],
      [lv("a1", "c1", "fut", 1_000_000), lv("a2", "c1", "fut2", 1_000_000)]
    );
    const r = releaseOnPlanCancel({ ...inputOf(s), now: NOW });
    expect(r.cancel).toEqual(["fut", "fut2"]);
    expect(r.allocation.inserts).toEqual([{ chargeId: "c1", bookingId: "done-unpaid", cents: 1_000_000 }]);
    expect(r.allocation.markPaid).toEqual(["done-unpaid"]);
    expect(r.creditAfterCents).toBe(1_000_000);
  });

  it("P7-a: un futuro con plata PROPIA se cancela igual; la seña queda en el turno («Plata a resolver»)", () => {
    const s = stateOf(
      [ch("c1", 700_000)],
      // copago $15.000: seña propia $3.000 + $7.000 del plan → en parte (UNPAID).
      [bk("f", { copagoCents: 1_500_000, onlineDepositCents: 1_000_000, scheduledFor: day(2) })],
      [lv("a1", "c1", "f", 700_000)]
    );
    const r = releaseOnPlanCancel({ ...inputOf(s), now: NOW });
    expect(r.releases.map((x) => x.allocationId)).toEqual(["a1"]);
    expect(r.unmarkPaid).toEqual([]);
    expect(r.moneyToResolve).toEqual(["f"]);
    expect(r.creditAfterCents).toBe(700_000);
  });

  it("futuro PAID a mano (o por un FULL propio) con una parte del plan: la asignación NO se libera (doble conteo) y se informa", () => {
    const s = stateOf(
      [ch("c1", 400_000)],
      [
        bk("hand", { paymentStatus: "PAID", collectedByHand: true, onlineDepositCents: 400_000, scheduledFor: day(2) }),
        bk("full", { paymentStatus: "PAID", ownFullPaid: true, onlineDepositCents: 0, scheduledFor: day(3) }),
      ],
      [lv("a1", "c1", "hand", 400_000)]
    );
    const r = releaseOnPlanCancel({ ...inputOf(s), now: NOW });
    expect(r.releases).toEqual([]);
    expect(r.unmarkPaid).toEqual([]);
    expect(r.kept).toEqual([{ allocationId: "a1", chargeId: "c1", bookingId: "hand", cents: 400_000 }]);
    expect(r.moneyToResolve).toEqual(["hand", "full"]);
    expect(r.cancel).toEqual(["hand", "full"]);
    expect(r.creditAfterCents).toBe(0);
  });

  it("con `attendingAt` (en sala) no es futuro; `bookingIds` del caller acota y nunca libera un COMPLETED", () => {
    const s = stateOf(
      [ch("c1", 2_000_000)],
      [
        bk("sala", { scheduledFor: day(1), attendingAt: NOW, paymentStatus: "PAID", onlineDepositCents: 1_000_000 }),
        bk("done", { status: "COMPLETED", paymentStatus: "PAID", onlineDepositCents: 1_000_000, scheduledFor: day(2) }),
      ],
      [lv("a1", "c1", "sala", 1_000_000), lv("a2", "c1", "done", 1_000_000)]
    );
    expect(releaseOnPlanCancel({ ...inputOf(s), now: NOW }).cancel).toEqual([]);
    expect(releaseOnPlanCancel({ ...inputOf(s), now: NOW, bookingIds: ["done"] }).releases).toEqual([]);
  });
});

// ── Reintegro y cobertura perdida ───────────────────────────────────────────────────────────────────────────────

describe("[PP-KPAY25] planRefundBlocker (§5.1): solo se reintegra entero si todo lo asignado es reversible", () => {
  const fut = { status: "CONFIRMED" as const, paymentStatus: "PAID" as const, collectedByHand: false, scheduledFor: day(3), attendingAt: null };

  it("futuras cubiertas por el plan y crédito en turnos muertos sin cobrar → null", () => {
    expect(planRefundBlocker([fut, { ...fut, paymentStatus: "UNPAID" }, { ...fut, status: "CANCELLED", paymentStatus: "UNPAID" }], NOW)).toBeNull();
    expect(planRefundBlocker([], NOW)).toBeNull();
  });

  it("realizada, pasada, cobrada a mano, en sala, muerta PAID o con un FULL propio → plan-consumed", () => {
    expect(planRefundBlocker([{ ...fut, status: "COMPLETED" }], NOW)).toBe("plan-consumed");
    expect(planRefundBlocker([{ ...fut, scheduledFor: day(-1) }], NOW)).toBe("plan-consumed");
    expect(planRefundBlocker([{ ...fut, collectedByHand: true }], NOW)).toBe("plan-consumed");
    expect(planRefundBlocker([{ ...fut, attendingAt: NOW }], NOW)).toBe("plan-consumed");
    expect(planRefundBlocker([{ ...fut, status: "NO_SHOW" }], NOW)).toBe("plan-consumed");
    expect(planRefundBlocker([{ ...fut, ownFullPaid: true }], NOW)).toBe("plan-consumed");
    expect(planRefundBlocker([{ ...fut, paymentStatus: "AUTHORIZED" }], NOW)).toBe("plan-consumed");
  });
});

describe("[PP-KPAY26] planCoverageLost: cuándo un turno «Pagado con el plan» vuelve a «por cobrar»", () => {
  const covered = {
    paymentStatus: "PAID" as const,
    collectedByHand: false,
    ownFullPaid: false,
    legacyMoney: false,
    hasPlanAllocations: true,
    copagoCents: 1_000_000,
    onlineDepositCents: 1_000_000,
  };
  it("reversión del plan o seña reintegrada (total < copago) → true", () => {
    expect(planCoverageLost({ ...covered, onlineDepositCents: 0 })).toBe(true);
    expect(planCoverageLost({ ...covered, onlineDepositCents: 700_000 })).toBe(true);
  });
  it("sigue cubierto, FULL propio vigente, cobrado a mano, legado, sin asignaciones del plan o no PAID → false", () => {
    expect(planCoverageLost(covered)).toBe(false);
    expect(planCoverageLost({ ...covered, onlineDepositCents: 0, ownFullPaid: true })).toBe(false);
    expect(planCoverageLost({ ...covered, onlineDepositCents: 0, collectedByHand: true })).toBe(false);
    expect(planCoverageLost({ ...covered, onlineDepositCents: 0, legacyMoney: true })).toBe(false);
    expect(planCoverageLost({ ...covered, onlineDepositCents: 0, hasPlanAllocations: false })).toBe(false);
    expect(planCoverageLost({ ...covered, onlineDepositCents: 0, paymentStatus: "UNPAID" })).toBe(false);
  });
});

/**
 * PP-W1-FIX (revisor de W1, B6): el link del plan no tenía la decisión «reusar / reemplazar / bloquear» que sí tiene el
 * del turno (`portalLinkAction`). El único parcial de M28 (un solo pago del plan vivo por plan) hace que «crear» sin
 * anular el vivo dé 23505; y reusar uno con otro monto (cambió lo que falta) o vencido por reloj cobraría un monto
 * viejo o mostraría «vencido». Mismo criterio que el default de K-PAY para el turno (hallazgo #38).
 */
describe("[PP-W1-FIX] planLinkAction: reusar, reemplazar o bloquear el link vivo del plan (B6)", () => {
  const live = (o: Partial<PlanLiveLink> = {}): PlanLiveLink => ({
    id: "ch_plan_1",
    status: "ACTIVE",
    amountCents: 4_000_000,
    expiresAt: new Date(NOW.getTime() + 3_600_000),
    ...o,
  });

  it("[PP-W1F12] sin vivo → crear; mismo monto y vigente → reusar; otro monto o vencido → anular y crear; AUTHORIZED → bloquear", () => {
    expect(planLinkAction({ liveLink: null, amountCents: 4_000_000, now: NOW })).toEqual({ action: "create", cancelChargeId: null });
    expect(planLinkAction({ liveLink: live(), amountCents: 4_000_000, now: NOW })).toEqual({ action: "reuse", chargeId: "ch_plan_1" });
    // Cambió lo que falta (se pagó un turno a mano, cambió el precio): el link viejo cobraría de más o de menos.
    expect(planLinkAction({ liveLink: live(), amountCents: 3_000_000, now: NOW })).toEqual({ action: "create", cancelChargeId: "ch_plan_1" });
    // ACTIVE pero vencido por reloj (el cron todavía no lo pasó a EXPIRED): `/pagar` diría «vencido».
    expect(planLinkAction({ liveLink: live({ expiresAt: NOW }), amountCents: 4_000_000, now: NOW })).toEqual({
      action: "create",
      cancelChargeId: "ch_plan_1",
    });
    expect(
      planLinkAction({ liveLink: live({ expiresAt: new Date(NOW.getTime() + 1) }), amountCents: 4_000_000, now: NOW }),
    ).toEqual({ action: "reuse", chargeId: "ch_plan_1" });
    // AUTHORIZED: Mercado Pago retiene un pago que puede acreditarse. Ni reusar ni anular: se espera.
    for (const amountCents of [4_000_000, 1_000]) {
      expect(planLinkAction({ liveLink: live({ status: "AUTHORIZED" }), amountCents, now: NOW })).toEqual({ action: "blocked" });
    }
  });
});
