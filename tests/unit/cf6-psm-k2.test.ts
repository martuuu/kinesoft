/**
 * [CF6-PSM-K2] Seña del plan y plata, pura (CF6b W1, ADR-052; contratos C-PSM3, C-PSM5, C-PSM6, C-PSM7 y C-PSM11 de
 * `wip-20/cf6-design-psm.md` §B.3).
 *
 * El riesgo que custodia este archivo es el doble conteo (B.6, «Riesgos de PSM»): la seña cobrada a mano es crédito del
 * plan y se asigna a los turnos con el motor de M28 como SEGUNDA FUENTE (`depositId`). Si la regla pura propusiera algo
 * que `online_charge_allocation_guard` de M38 rechaza, el cobro de la seña abortaría con P0001; y si un peso quedara en
 * dos partes a la vez (en el copago de un turno PAID y en el crédito, por ejemplo), «Pagado» y Caja mentirían. Por eso
 * la propiedad central re-implementa el guard de M38 LITERAL (`prisma/migrations/20261120120000_cf6_plan_sena_multa/
 * migration.sql`, `online_charge_allocation_guard` y `booking_online_deposit_total`) y aplica la salida fila por fila.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  allocatePlanPayment,
  applyPlanCreditToBooking,
  releaseOnPlanCancel,
  planPaymentView,
  planOwedCents,
  canPayPlan,
  PLAN_PAY_COPY,
  type AllocBooking,
  type AllocCharge,
  type AllocDeposit,
  type AllocationPlan,
  type LiveAllocation,
} from "@/lib/plan-payment-logic";
import { planBalance, planAgreedCents } from "@/lib/plan-pricing";
import {
  planDepositAmountCents,
  planDepositRequestedCents,
  planDepositIdempotencyKey,
  canPayPlanDeposit,
  planDepositCollectBlock,
  planDepositWaiveBlock,
  planDepositUncollect,
  planDepositSettlesOnPlanChargePaid,
  planDepositWaivedByRefund,
  planDepositOnUnprice,
} from "@/lib/plan-deposit-logic";
import { PLAN_DEPOSIT_CHARGE_CONCEPT, PLAN_DEPOSIT_COPY, type PlanDepositRuleFacts } from "@/lib/plan-deposit-types";
import { percentOfCentsHalfUpPesos } from "@/lib/absence-fee-logic";
import {
  decidePortalBookingPayment,
  perBookingDepositAllowed,
  PLAN_BOOKING_NO_DEPOSIT_COPY,
  type PortalBookingPaymentInput,
} from "@/lib/portal-payments-logic";

const NOW = new Date("2026-11-20T12:00:00.000Z");
const day = (n: number) => new Date(Date.UTC(2026, 10, 20 + n, 13, 0));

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
const dep = (amountCents: number, o: Partial<AllocDeposit> = {}): AllocDeposit => ({
  id: "dep1",
  amountCents,
  status: "PAID",
  paidVia: "MANUAL",
  paidAt: day(-10),
  ...o,
});
const lvc = (id: string, chargeId: string, bookingId: string, cents: number): LiveAllocation => ({ id, chargeId, bookingId, cents });
const lvd = (id: string, depositId: string, bookingId: string, cents: number): LiveAllocation => ({
  id,
  chargeId: null,
  depositId,
  bookingId,
  cents,
});
const sum = (xs: readonly { cents: number }[]) => xs.reduce((t, x) => t + x.cents, 0);

// ── Simulador del guard de M38 (literal del SQL aplicado) ─────────────────────────────────────────────────────────

type SimState = {
  bookings: Map<string, AllocBooking>;
  charges: Map<string, AllocCharge>;
  deposits: Map<string, AllocDeposit>;
  live: LiveAllocation[];
};

const DEAD = new Set(["CANCELLED", "NO_SHOW"]);
const ALIVE = new Set(["PENDING", "CONFIRMED", "COMPLETED"]);

/** `booking_online_deposit_total` de M38, términos 2 y 3 (en estos escenarios no hay señas por turno: término 1 = 0). */
function triggerCounts(s: SimState, a: { chargeId?: string | null; depositId?: string | null }): boolean {
  if (a.depositId != null) {
    const d = s.deposits.get(a.depositId);
    return d?.status === "PAID" && d.paidVia === "MANUAL";
  }
  return s.charges.get(a.chargeId as string)?.status === "PAID";
}

/**
 * Aplica la salida como el server (`writeAllocationPlanInTx`): releases → INSERT fila por fila → mark-paid. Cada
 * INSERT pasa por `online_charge_allocation_guard` de M38, en el orden del SQL:
 *   0. CHECK `OnlineChargeAllocation_source_check` (exactamente una fuente) y `cents` 1..100.000.000;
 *   1. el turno: vivo (PENDING/CONFIRMED/COMPLETED) e impago (UNPAID/FAILED);
 *   2. la fuente: pago del plan PAID (rama `chargeId`, M28 literal) o seña PAID a mano (rama `depositId`, M38);
 *   3. total del turno (`booking_online_deposit_total`) + esta ≤ copago (copago NULL → rechazo);
 *   4. Σ vivas de ESA fuente + esta ≤ monto de la fuente.
 */
function applyLikeServer(s: SimState, plan: AllocationPlan): SimState {
  const bookings = new Map([...s.bookings].map(([k, v]) => [k, { ...v }]));
  let live = [...s.live];
  for (const r of plan.releases) {
    const a = live.find((x) => x.id === r.allocationId);
    if (!a) throw new Error(`release de una asignación que no está viva: ${r.allocationId}`);
    if ((r.depositId ?? null) !== (a.depositId ?? null) || (r.chargeId ?? null) !== (a.chargeId ?? null)) {
      throw new Error(`release con otra fuente: ${r.allocationId}`);
    }
    live = live.filter((x) => x.id !== r.allocationId);
    if (triggerCounts(s, a)) bookings.get(a.bookingId)!.onlineDepositCents -= a.cents;
  }
  let seq = 0;
  for (const ins of plan.inserts) {
    if ((ins.chargeId != null) === (ins.depositId != null)) throw new Error("23514 OnlineChargeAllocation_source_check");
    if (!Number.isInteger(ins.cents) || ins.cents < 1 || ins.cents > 100_000_000) throw new Error("23514 cents_check");
    const b = bookings.get(ins.bookingId);
    if (!b || !ALIVE.has(b.status) || !["UNPAID", "FAILED"].includes(b.paymentStatus)) {
      throw new Error(`P0001 el turno ${ins.bookingId} no es un turno vivo e impago del plan`);
    }
    let amount: number;
    if (ins.chargeId != null) {
      const c = s.charges.get(ins.chargeId);
      if (!c || c.status !== "PAID") throw new Error(`P0001 el cobro ${ins.chargeId} no es un pago PAID de este plan`);
      amount = c.amountCents;
    } else {
      const d = s.deposits.get(ins.depositId as string);
      if (!d || d.status !== "PAID" || d.paidVia !== "MANUAL") {
        throw new Error(`P0001 la seña ${ins.depositId} no es una seña cobrada a mano de este plan`);
      }
      amount = d.amountCents;
    }
    if (b.copagoCents == null || b.onlineDepositCents + ins.cents > b.copagoCents) {
      throw new Error(`P0001 asignaría ${ins.cents} más de lo que le falta cobrar al turno ${b.id}`);
    }
    const used = live
      .filter((a) => (ins.depositId != null ? a.depositId === ins.depositId : a.chargeId === ins.chargeId))
      .reduce((t, a) => t + a.cents, 0);
    if (used + ins.cents > amount) throw new Error(`P0001 asignaría ${used + ins.cents} de un cobro de ${amount}`);
    live.push({
      id: `n${seq++}-${ins.chargeId ?? ins.depositId}-${ins.bookingId}`,
      chargeId: ins.chargeId ?? null,
      depositId: ins.depositId ?? null,
      bookingId: ins.bookingId,
      cents: ins.cents,
    });
    b.onlineDepositCents += ins.cents;
  }
  for (const id of plan.markPaid) {
    const b = bookings.get(id)!;
    if (b.onlineDepositCents !== b.copagoCents) throw new Error(`mark-paid de un turno no cubierto: ${id}`);
    b.paymentStatus = "PAID";
  }
  return { bookings, charges: s.charges, deposits: s.deposits, live };
}

const stateOf = (o: { charges?: AllocCharge[]; deposits?: AllocDeposit[]; bookings: AllocBooking[]; live?: LiveAllocation[] }): SimState => ({
  charges: new Map((o.charges ?? []).map((c) => [c.id, c])),
  deposits: new Map((o.deposits ?? []).map((d) => [d.id, d])),
  bookings: new Map(o.bookings.map((b) => [b.id, b])),
  live: o.live ?? [],
});
const inputOf = (s: SimState) => ({
  charges: [...s.charges.values()],
  deposits: [...s.deposits.values()],
  bookings: [...s.bookings.values()],
  live: s.live,
});

// ── [1] Monto de la seña (C-PSM3) ───────────────────────────────────────────────────────────────────────────────────

describe("[CF6-PSM-K2-1] C-PSM3: monto de la seña (FIXED tal cual; % half-up a pesos del pactado; tope; mínimo)", () => {
  const fixed = (c: number): PlanDepositRuleFacts => ({ depositKind: "FIXED", depositFixedCents: c, depositPercentBps: null });
  const pct = (bps: number): PlanDepositRuleFacts => ({ depositKind: "PERCENT", depositFixedCents: null, depositPercentBps: bps });

  it("QA (2) del anexo: 20 % de un plan de $100.000 → $20.000; FIXED $25.000 → $25.000", () => {
    expect(planDepositAmountCents({ rule: pct(2_000), agreedCents: 10_000_000 })).toBe(2_000_000);
    expect(planDepositAmountCents({ rule: fixed(2_500_000), agreedCents: 10_000_000 })).toBe(2_500_000);
  });

  it("PERCENT: half-up a PESOS con `percentOfCentsHalfUpPesos` (el símbolo real, no una copia)", () => {
    // 33,33 % de $1.234,56 = $411,48… → $411; 50 % de $1.001 = $500,50 → $501 (half-up).
    for (const [bps, agreed] of [
      [3_333, 123_456],
      [5_000, 100_100],
      [1, 10_000_000],
      [9_999, 7_777_777],
      [2_500, 333_333],
    ] as const) {
      const got = planDepositAmountCents({ rule: pct(bps), agreedCents: agreed });
      const expected = Math.min(percentOfCentsHalfUpPesos(agreed, bps), agreed);
      expect(got).toBe(expected < 100 ? null : expected);
      if (got != null) expect(got % 100 === 0 || got === agreed).toBe(true);
    }
    expect(planDepositAmountCents({ rule: pct(5_000), agreedCents: 100_100 })).toBe(50_100);
  });

  it("tope = el pactado (FIXED mayor que el plan, y 100 % de un pactado con centavos que redondearía para arriba)", () => {
    expect(planDepositAmountCents({ rule: fixed(5_000_000), agreedCents: 3_000_000 })).toBe(3_000_000);
    // 100 % de $10.000,50 → half-up a pesos daría $10.001: el tope lo deja en el pactado exacto.
    expect(planDepositAmountCents({ rule: pct(10_000), agreedCents: 1_000_050 })).toBe(1_000_050);
  });

  it("menos de $1, plan sin precio o NONE → sin fila (null)", () => {
    expect(planDepositAmountCents({ rule: pct(1), agreedCents: 400_000 })).toBeNull(); // 0,01 % de $4.000 = $0,40 → $0
    expect(planDepositAmountCents({ rule: pct(2_000), agreedCents: null })).toBeNull();
    expect(planDepositAmountCents({ rule: pct(2_000), agreedCents: 0 })).toBeNull();
    expect(planDepositAmountCents({ rule: fixed(100), agreedCents: 50 })).toBeNull(); // tope = $0,50 < $1
    expect(planDepositAmountCents({ rule: { depositKind: "NONE", depositFixedCents: null, depositPercentBps: null }, agreedCents: 10_000_000 })).toBeNull();
  });

  it("PSM-K2-H1: más de $1.000.000 (techo del CHECK de la seña y de un pago de MP) → el techo, no un 23514 en el alta", () => {
    expect(planDepositAmountCents({ rule: pct(5_000), agreedCents: 300_000_000 })).toBe(100_000_000);
  });

  it("el pactado al crear = paquete, o precio × sesiones (`planAgreedCents` = el `agreedCents` de `planBalance`)", () => {
    const sessions = (n: number) => Array.from({ length: n }, () => ({ priceCents: 1_000_000, completed: false }));
    for (const pricing of [
      { mode: "PACKAGE" as const, totalPriceCents: 8_000_000 },
      { mode: "PER_SESSION" as const, pricePerSessionCents: 1_000_000 },
      null,
    ]) {
      expect(planAgreedCents(pricing, 10)).toBe(planBalance({ pricing, sessions: sessions(10), bookings: [] }).agreedCents);
    }
    // PER_SESSION $10.000 × 10 al 20 % → $20.000.
    expect(planDepositAmountCents({ rule: pct(2_000), agreedCents: planAgreedCents({ mode: "PER_SESSION", pricePerSessionCents: 1_000_000 }, 10) })).toBe(2_000_000);
  });

  it("entradas que no son plata o bps fuera de rango → tira (bug del caller)", () => {
    expect(() => planDepositAmountCents({ rule: pct(2_000), agreedCents: 1.5 })).toThrow(RangeError);
    expect(() => planDepositAmountCents({ rule: pct(0), agreedCents: 1_000_000 })).toThrow(RangeError);
    expect(() => planDepositAmountCents({ rule: pct(10_001), agreedCents: 1_000_000 })).toThrow(RangeError);
    expect(() => planDepositAmountCents({ rule: fixed(-1), agreedCents: 1_000_000 })).toThrow(RangeError);
    expect(() => planAgreedCents({ mode: "PER_SESSION", pricePerSessionCents: 1_000_000 }, -1)).toThrow(RangeError);
  });
});

// ── [2] Lo pedido, la clave y el concepto ───────────────────────────────────────────────────────────────────────────

describe("[CF6-PSM-K2-2] C-PSM3/C-PSM5: lo pedido = min(seña, falta pagar); clave `plandep:<programId>`; concepto", () => {
  it("min(monto, falta pagar); sin precio → 0", () => {
    expect(planDepositRequestedCents({ amountCents: 2_000_000, dueCents: 8_000_000 })).toBe(2_000_000);
    expect(planDepositRequestedCents({ amountCents: 2_000_000, dueCents: 500_000 })).toBe(500_000);
    expect(planDepositRequestedCents({ amountCents: 2_000_000, dueCents: 0 })).toBe(0);
    expect(planDepositRequestedCents({ amountCents: 2_000_000, dueCents: null })).toBe(0);
  });

  it("idempotencyKey literal (≤ 120 y ≥ 8, CHECK de M38) y concepto sin título ni servicio", () => {
    const k = planDepositIdempotencyKey("ckxyz0000000000000000000a");
    expect(k).toBe("plandep:ckxyz0000000000000000000a");
    expect(k.length).toBeGreaterThanOrEqual(8);
    expect(k.length).toBeLessThanOrEqual(120);
    expect(() => planDepositIdempotencyKey("p:1")).toThrow(RangeError);
    expect(PLAN_DEPOSIT_CHARGE_CONCEPT).toBe("Seña del plan");
  });
});

// ── [3] Asignación con dos fuentes ──────────────────────────────────────────────────────────────────────────────────

describe("[CF6-PSM-K2-3] allocatePlanPayment con dos fuentes (pago del plan o seña a mano)", () => {
  it("QA (2): seña de $20.000 a mano sobre 10 × $10.000 → turnos 1 y 2 «Pagado con el plan», crédito 0", () => {
    const bookings = Array.from({ length: 10 }, (_, i) => bk(`b${i}`, { scheduledFor: day(1 + i) }));
    const s = stateOf({ deposits: [dep(2_000_000)], bookings });
    const p = allocatePlanPayment(inputOf(s));
    expect(p.inserts).toEqual([
      { depositId: "dep1", bookingId: "b0", cents: 1_000_000 },
      { depositId: "dep1", bookingId: "b1", cents: 1_000_000 },
    ]);
    expect(p.markPaid).toEqual(["b0", "b1"]);
    expect(p.creditAfterCents).toBe(0);
    applyLikeServer(s, p);
  });

  it("QA (3): seña de $25.000 → el tercer turno queda cubierto en parte ($5.000 en `onlineDepositCents`)", () => {
    const bookings = Array.from({ length: 4 }, (_, i) => bk(`b${i}`, { scheduledFor: day(1 + i) }));
    const s = stateOf({ deposits: [dep(2_500_000)], bookings });
    const p = allocatePlanPayment(inputOf(s));
    expect(p.inserts.at(-1)).toEqual({ depositId: "dep1", bookingId: "b2", cents: 500_000 });
    expect(p.markPaid).toEqual(["b0", "b1"]);
    const after = applyLikeServer(s, p);
    expect(after.bookings.get("b2")).toMatchObject({ paymentStatus: "UNPAID", onlineDepositCents: 500_000 });
  });

  it("una seña PENDING, WAIVED o saldada por Mercado Pago NO es fuente (el guard la rechaza; la de MP es la plata del cobro)", () => {
    for (const d of [dep(2_000_000, { status: "PENDING", paidVia: null, paidAt: null }), dep(2_000_000, { status: "WAIVED", paidVia: null, paidAt: null }), dep(2_000_000, { paidVia: "ONLINE" })]) {
      const s = stateOf({ deposits: [d], bookings: [bk("a")] });
      const p = allocatePlanPayment(inputOf(s));
      expect(p.inserts).toEqual([]);
      expect(p.creditAfterCents).toBe(0);
    }
    // La saldada por MP: su plata entra como el pago del plan que la saldó, una sola vez.
    const s = stateOf({ charges: [ch("cMP", 2_000_000)], deposits: [dep(2_000_000, { paidVia: "ONLINE" })], bookings: [bk("a"), bk("b", { scheduledFor: day(2) })] });
    const p = allocatePlanPayment(inputOf(s));
    expect(p.inserts.every((i) => i.chargeId === "cMP")).toBe(true);
    expect(sum(p.inserts) + p.creditAfterCents).toBe(2_000_000);
  });

  it("orden entre fuentes por fecha de cobro (a igual fecha, la seña primero); un turno partido entre la seña y un pago", () => {
    const s = stateOf({
      charges: [ch("c1", 1_000_000, { approvedAt: day(-5) })],
      deposits: [dep(600_000, { paidAt: day(-5) })],
      bookings: [bk("a"), bk("b", { scheduledFor: day(2) })],
    });
    const p = allocatePlanPayment(inputOf(s));
    expect(p.inserts).toEqual([
      { depositId: "dep1", bookingId: "a", cents: 600_000 },
      { chargeId: "c1", bookingId: "a", cents: 400_000 },
      { chargeId: "c1", bookingId: "b", cents: 600_000 },
    ]);
    applyLikeServer(s, p);
    // Un pago del plan aprobado ANTES que la seña se consume primero.
    const s2 = stateOf({ charges: [ch("c1", 1_000_000, { approvedAt: day(-9) })], deposits: [dep(600_000, { paidAt: day(-5) })], bookings: [bk("a")] });
    expect(allocatePlanPayment(inputOf(s2)).inserts).toEqual([{ chargeId: "c1", bookingId: "a", cents: 1_000_000 }]);
  });

  it("las vivas de la seña cuentan para su tope; liberar una de un turno muerto la devuelve a la seña y se reasigna", () => {
    const s = stateOf({
      deposits: [dep(1_000_000)],
      bookings: [
        bk("dead", { status: "CANCELLED", onlineDepositCents: 400_000, scheduledFor: day(-1) }),
        bk("alive", { onlineDepositCents: 600_000, scheduledFor: day(3) }),
      ],
      live: [lvd("a1", "dep1", "dead", 400_000), lvd("a2", "dep1", "alive", 600_000)],
    });
    const p = allocatePlanPayment(inputOf(s));
    expect(p.releases).toEqual([{ allocationId: "a1", depositId: "dep1", bookingId: "dead", cents: 400_000 }]);
    expect(p.inserts).toEqual([{ depositId: "dep1", bookingId: "alive", cents: 400_000 }]);
    expect(p.markPaid).toEqual(["alive"]);
    expect(p.creditAfterCents).toBe(0);
    applyLikeServer(s, p);
  });

  it("E-1 (`applyPlanCreditToBooking`): el crédito de la seña cubre los turnos nuevos del plan", () => {
    const s = stateOf({ deposits: [dep(2_000_000)], bookings: [bk("old", { paymentStatus: "PAID" }), bk("new1", { scheduledFor: day(5) })] });
    const p = applyPlanCreditToBooking({ ...inputOf(s), bookingIds: ["new1"] });
    expect(p.inserts).toEqual([{ depositId: "dep1", bookingId: "new1", cents: 1_000_000 }]);
    expect(p.creditAfterCents).toBe(1_000_000);
  });

  it("ids iguales en las dos tablas no se confunden (la clave interna es por fuente)", () => {
    const s = stateOf({
      charges: [ch("same", 500_000, { approvedAt: day(-1) })],
      deposits: [dep(500_000, { id: "same", paidAt: day(-2) })],
      bookings: [bk("a")],
      live: [lvc("x1", "same", "a", 0 + 300_000)],
    });
    s.bookings.get("a")!.onlineDepositCents = 300_000;
    const p = allocatePlanPayment(inputOf(s));
    expect(p.inserts).toEqual([
      { depositId: "same", bookingId: "a", cents: 500_000 },
      { chargeId: "same", bookingId: "a", cents: 200_000 },
    ]);
    applyLikeServer(s, p);
  });

  it("una viva sin fuente o con las dos → RangeError (fila rota o un SELECT sin `depositId`)", () => {
    const base = { charges: [], deposits: [dep(1_000_000)], bookings: [bk("a")] };
    expect(() => allocatePlanPayment({ ...base, live: [{ id: "x", chargeId: null, depositId: null, bookingId: "a", cents: 1 }] })).toThrow(RangeError);
    expect(() => allocatePlanPayment({ ...base, live: [{ id: "x", chargeId: null, bookingId: "a", cents: 1 }] })).toThrow(RangeError);
    expect(() => allocatePlanPayment({ ...base, live: [{ id: "x", chargeId: "c", depositId: "dep1", bookingId: "a", cents: 1 }] })).toThrow(RangeError);
    expect(() => allocatePlanPayment({ ...base, deposits: [dep(1.5)], live: [] })).toThrow(RangeError);
  });
});

// ── [4] Propiedad: cada peso en una sola de tres partes (600 semillas) ──────────────────────────────────────────────

/** mulberry32 (el mismo de `[PP-KPAY22]`). */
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

/**
 * Un plan donde TODA la plata es del plan (pagos del plan y la seña): ningún turno arranca con seña propia ni cobrado
 * por otro lado. Así «Pagado» tiene que ser exactamente Σ fuentes, ni un peso más (doble conteo) ni uno menos (pérdida).
 * Turnos AUTHORIZED o REFUNDED sin plata, para que la elegibilidad los salte.
 */
function scenario(seed: number): SimState {
  const r = rng(seed);
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)];
  const bookings: AllocBooking[] = [];
  const nB = 1 + Math.floor(r() * 9);
  for (let i = 0; i < nB; i++) {
    bookings.push(
      bk(`b${i}`, {
        status: pick(["PENDING", "CONFIRMED", "CONFIRMED", "COMPLETED", "COMPLETED"] as const),
        paymentStatus: pick(["UNPAID", "UNPAID", "UNPAID", "FAILED", "AUTHORIZED", "REFUNDED"] as const),
        copagoCents: r() < 0.1 ? pick([null, 0]) : 1 + Math.floor(r() * 2_000_000),
        scheduledFor: day(Math.floor(r() * 20) - 10),
        practitionerId: pick(["prA", "prB"]),
        activeChargeIds: r() < 0.2 ? [`lk${i}`] : [],
      })
    );
  }
  const charges: AllocCharge[] = [];
  const nC = Math.floor(r() * 3);
  for (let i = 0; i < nC; i++) {
    charges.push(
      ch(`c${i}`, 100 + Math.floor(r() * 1_500_000), {
        approvedAt: day(Math.floor(r() * 6) - 6),
        status: r() < 0.8 ? "PAID" : pick(["REFUNDED", "AUTHORIZED"] as const),
        refundRequested: r() < 0.1,
      })
    );
  }
  const status = pick(["PAID", "PAID", "PAID", "PAID", "PAID", "PENDING", "WAIVED"] as const);
  const paidVia = status === "PAID" ? (r() < 0.85 ? ("MANUAL" as const) : ("ONLINE" as const)) : null;
  const deposit = dep(100 + Math.floor(r() * 3_000_000), { status, paidVia, paidAt: status === "PAID" ? day(Math.floor(r() * 6) - 6) : null });
  // La seña está desde el principio (se asignó y algo se libera) o se cobra después (plata nueva para la corrida).
  const later = r() < 0.3;
  let s = stateOf({ charges, deposits: later ? [] : [deposit], bookings });
  s = applyLikeServer(s, allocatePlanPayment(inputOf(s)));
  for (const b of s.bookings.values()) {
    // Ausente o cancelado: impago (se libera) o cubierto por el plan (PAID muerto: nunca se libera).
    if ((b.paymentStatus === "UNPAID" || b.paymentStatus === "PAID") && r() < 0.3) b.status = pick(["CANCELLED", "NO_SHOW"] as const);
  }
  if (later) s = { ...s, deposits: new Map([[deposit.id, deposit]]) };
  if (r() < 0.5) {
    const c = ch("cN", 1 + Math.floor(r() * 3_000_000), { approvedAt: day(0) });
    s = { ...s, charges: new Map([...s.charges, [c.id, c]]) };
  }
  return s;
}

/** Σ de las fuentes: pagos PAID + seña PAID a mano. La saldada por MP no suma (su plata es la del cobro). */
function sourcesTotal(s: SimState): number {
  let t = 0;
  for (const c of s.charges.values()) if (c.status === "PAID") t += c.amountCents;
  for (const d of s.deposits.values()) if (d.status === "PAID" && d.paidVia === "MANUAL") t += d.amountCents;
  return t;
}

describe("[CF6-PSM-K2-4] propiedad (600 semillas, guard de M38): cada peso en UNA sola de tres partes", () => {
  it("pasa el guard fila por fila; Σ fuentes = adentro de PAID + adentro de `onlineDepositCents` + crédito; «Pagado» = Σ fuentes", () => {
    const seen = { depositInserts: 0, depositReleases: 0, chargeInserts: 0, markPaid: 0, partial: 0, credit: 0, deadPaid: 0 };
    for (let seed = 1; seed <= 600; seed++) {
      const s = scenario(seed);
      const p = allocatePlanPayment(inputOf(s));
      seen.depositInserts += p.inserts.filter((i) => i.depositId != null).length;
      seen.chargeInserts += p.inserts.filter((i) => i.chargeId != null).length;
      seen.depositReleases += p.releases.filter((r) => r.depositId != null).length;
      seen.markPaid += p.markPaid.length;
      if (p.creditAfterCents > 0) seen.credit++;
      const after = applyLikeServer(s, p); // tira si el guard de M38 rechazaría algo

      const counting = after.live.filter((a) => triggerCounts(after, a));
      let insidePaid = 0;
      let insideUnpaid = 0;
      for (const b of after.bookings.values()) {
        const mine = sum(counting.filter((a) => a.bookingId === b.id));
        if (b.paymentStatus === "PAID") {
          // Parte 1: adentro del copago de un PAID, y ENTERO (un PAID del plan no queda «en parte»).
          if (mine > 0) expect(mine).toBe(b.copagoCents);
          if (mine > 0 && DEAD.has(b.status)) seen.deadPaid++;
          insidePaid += mine;
        } else {
          // Parte 2: adentro de `onlineDepositCents` (sin seña propia en estos escenarios: es exactamente lo asignado).
          expect(b.onlineDepositCents).toBe(mine);
          if (mine > 0) seen.partial++;
          insideUnpaid += mine;
        }
      }
      // Parte 3: el crédito sin asignar. Las tres suman Σ fuentes, sin solaparse.
      expect(insidePaid + insideUnpaid + p.creditAfterCents).toBe(sourcesTotal(after));
      // Lo que el saldo cuenta: `planBalance` con el crédito (la seña NO tiene término propio, D-CF5-14 literal).
      const bal = planBalance({ pricing: null, sessions: [], bookings: [...after.bookings.values()], planCreditCents: p.creditAfterCents });
      expect(bal.collectedCents).toBe(sourcesTotal(after));
      const view = planPaymentView({
        pricing: { mode: "PACKAGE", totalPriceCents: 900_000_000 },
        sessions: [],
        bookings: [...after.bookings.values()],
        planCreditCents: p.creditAfterCents,
      });
      expect(view.paidCents).toBe(sourcesTotal(after));
      // Idempotente con dos fuentes: reaplicar no hace nada.
      const again = allocatePlanPayment(inputOf(after));
      expect([again.releases, again.inserts, again.markPaid]).toEqual([[], [], []]);
      expect(again.creditAfterCents).toBe(p.creditAfterCents);
    }
    // Anti-false-green: las semillas de verdad asignan la seña, la liberan, la mezclan con pagos y dejan turnos en parte.
    // Medido (17-nov): 165 de la seña, 23 liberadas de la seña, 366 de pagos, 315 cubiertos, 255 en parte, 314 con crédito,
    // 124 PAID muertos. Los umbrales quedan en ~la mitad: si un cambio del generador los baja, el test deja de probar.
    expect(seen.depositInserts).toBeGreaterThan(100);
    expect(seen.chargeInserts).toBeGreaterThan(200);
    expect(seen.depositReleases).toBeGreaterThan(10);
    expect(seen.markPaid).toBeGreaterThan(150);
    expect(seen.partial).toBeGreaterThan(100);
    expect(seen.credit).toBeGreaterThan(100);
    expect(seen.deadPaid).toBeGreaterThan(50);
  });

  it("determinista con dos fuentes: el mismo estado en otro orden da la misma salida", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const i = inputOf(scenario(seed));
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
});

// ── [5] Cancelar el plan con seña (C-PSM11) ─────────────────────────────────────────────────────────────────────────

describe("[CF6-PSM-K2-5] releaseOnPlanCancel con seña (C-PSM11)", () => {
  it("seña pagada: lo asignado a futuros vuelve al crédito, el crédito cubre realizados impagos y lo que sobra queda «a favor»", () => {
    const s = stateOf({
      deposits: [dep(3_000_000)],
      bookings: [
        bk("done", { status: "COMPLETED", paymentStatus: "PAID", onlineDepositCents: 1_000_000, scheduledFor: day(-5) }),
        bk("done-unpaid", { status: "COMPLETED", scheduledFor: day(-3) }),
        bk("f1", { paymentStatus: "PAID", onlineDepositCents: 1_000_000, scheduledFor: day(2) }),
        bk("f2", { paymentStatus: "PAID", onlineDepositCents: 1_000_000, scheduledFor: day(3) }),
      ],
      live: [lvd("a0", "dep1", "done", 1_000_000), lvd("a1", "dep1", "f1", 1_000_000), lvd("a2", "dep1", "f2", 1_000_000)],
    });
    const r = releaseOnPlanCancel({ ...inputOf(s), now: NOW });
    expect(r.cancel).toEqual(["f1", "f2"]);
    expect(r.unmarkPaid).toEqual(["f1", "f2"]);
    expect(r.releases).toEqual([
      { allocationId: "a1", depositId: "dep1", bookingId: "f1", cents: 1_000_000 },
      { allocationId: "a2", depositId: "dep1", bookingId: "f2", cents: 1_000_000 },
    ]);
    // La seña es plata DEL PLAN: un futuro cubierto por ella no es «Plata a resolver».
    expect(r.moneyToResolve).toEqual([]);
    expect(r.allocation.inserts).toEqual([{ depositId: "dep1", bookingId: "done-unpaid", cents: 1_000_000 }]);
    expect(r.allocation.markPaid).toEqual(["done-unpaid"]);
    expect(r.creditAfterCents).toBe(1_000_000);
    expect(r.waiveDepositIds).toEqual([]);
  });

  it("seña PENDING → WAIVED `plan_closed` (sin plata que mover); sin seña o perdonada → nada", () => {
    const pending = stateOf({ deposits: [dep(2_000_000, { status: "PENDING", paidVia: null, paidAt: null })], bookings: [bk("f", { scheduledFor: day(2) })] });
    const r = releaseOnPlanCancel({ ...inputOf(pending), now: NOW });
    expect(r.waiveDepositIds).toEqual(["dep1"]);
    expect(r.releases).toEqual([]);
    expect(r.creditAfterCents).toBe(0);
    expect(releaseOnPlanCancel({ ...inputOf(stateOf({ bookings: [bk("f")] })), now: NOW }).waiveDepositIds).toEqual([]);
    const waived = stateOf({ deposits: [dep(2_000_000, { status: "WAIVED", paidVia: null, paidAt: null })], bookings: [bk("f")] });
    expect(releaseOnPlanCancel({ ...inputOf(waived), now: NOW }).waiveDepositIds).toEqual([]);
  });

  it("un futuro PAID a mano con una parte de la seña: la asignación NO se libera (doble conteo) y se informa", () => {
    const s = stateOf({
      deposits: [dep(400_000)],
      bookings: [bk("hand", { paymentStatus: "PAID", collectedByHand: true, onlineDepositCents: 400_000, scheduledFor: day(2) })],
      live: [lvd("a1", "dep1", "hand", 400_000)],
    });
    const r = releaseOnPlanCancel({ ...inputOf(s), now: NOW });
    expect(r.releases).toEqual([]);
    expect(r.kept).toEqual([{ allocationId: "a1", depositId: "dep1", bookingId: "hand", cents: 400_000 }]);
    expect(r.moneyToResolve).toEqual(["hand"]);
  });

  it("repreciar a «sin precio»: seña PAID → rechazo; PENDING → se perdona; sin seña o WAIVED → nada", () => {
    expect(planDepositOnUnprice({ status: "PAID" })).toBe("reject");
    expect(planDepositOnUnprice({ status: "PENDING" })).toBe("waive");
    expect(planDepositOnUnprice({ status: "WAIVED" })).toBe("none");
    expect(planDepositOnUnprice(null)).toBe("none");
  });
});

// ── [6] C-PSM7: un turno de plan no ofrece DEPOSIT ──────────────────────────────────────────────────────────────────

describe("[CF6-PSM-K2-6] C-PSM7: con `programId != null` nunca se ofrece seña por turno", () => {
  const input = (o: Partial<PortalBookingPaymentInput["booking"]> = {}, rest: Partial<PortalBookingPaymentInput> = {}): PortalBookingPaymentInput => ({
    now: NOW,
    ctx: {
      connectMode: "fake",
      policy: { mode: "OPTIONAL", chargeKind: "FIXED", fixedCents: 300_000, percentBps: null },
      account: { kind: "PRACTITIONER" },
    },
    patientId: "pat1",
    booking: {
      id: "bk1",
      patientId: "pat1",
      status: "CONFIRMED",
      paymentStatus: "UNPAID",
      scheduledFor: day(2),
      resolvedCopagoCents: 1_000_000,
      onlineDepositCents: 0,
      publicHold: false,
      legacyPaid: false,
      programId: null,
      ...o,
    },
    planPaymentMode: null,
    charges: [],
    planLiveLink: null,
    ...rest,
  });

  it("portal: ningún modo ni política ofrece DEPOSIT en un turno de plan; REST sigue según `planPaymentMode`", () => {
    const policies = [
      { mode: "OPTIONAL" as const, chargeKind: "FIXED" as const, fixedCents: 300_000, percentBps: null },
      { mode: "REQUIRED" as const, chargeKind: "PERCENT" as const, fixedCents: null, percentBps: 3_000 },
    ];
    for (const policy of policies) {
      for (const planPaymentMode of [null, "PER_BOOKING", "BOTH", "TOTAL"] as const) {
        const got = decidePortalBookingPayment(input({ programId: "prog1" }, { ctx: { connectMode: "fake", policy, account: { kind: "PRACTITIONER" } }, planPaymentMode }));
        if (got.kind === "payable") expect(got.options.map((o) => o.purpose)).toEqual(["REST"]);
        else expect(got.reason).toBe("plan-total");
      }
      // El turno suelto sí (la regla es solo de plan).
      const loose = decidePortalBookingPayment(input({}, { ctx: { connectMode: "fake", policy, account: { kind: "PRACTITIONER" } } }));
      expect(loose.kind === "payable" && loose.options.map((o) => o.purpose)).toEqual(["DEPOSIT", "REST"]);
    }
  });

  it("lo existente no se migra: el link DEPOSIT vivo del staff en un turno de plan se sigue pudiendo pagar hasta vencer", () => {
    const staffDeposit = {
      id: "ch-staff",
      origin: "LINK" as const,
      kind: "DEPOSIT" as const,
      status: "ACTIVE",
      idempotencyKey: "link:11111111",
      amountCents: 200_000,
      expiresAt: day(3),
    };
    const got = decidePortalBookingPayment(input({ programId: "prog1" }, { planPaymentMode: "BOTH", charges: [staffDeposit] }));
    expect(got).toEqual({
      kind: "payable",
      options: [{ purpose: "DEPOSIT", chargeKind: "DEPOSIT", amountCents: 200_000, link: { action: "reuse", chargeId: "ch-staff", by: "staff" } }],
    });
  });

  it("una regla para el link del equipo (`perBookingDepositAllowed`) con su copy neutro", () => {
    expect(perBookingDepositAllowed({ programId: "prog1" })).toBe(false);
    expect(perBookingDepositAllowed({ programId: null })).toBe(true);
    expect(PLAN_BOOKING_NO_DEPOSIT_COPY).toBe("Este turno es de un plan: no lleva seña por turno. La seña se cobra desde el plan.");
    // Sin PHI: ni título del plan, ni servicio, ni profesional.
    expect(PLAN_BOOKING_NO_DEPOSIT_COPY).not.toMatch(/\$|kine|osteo/i);
  });
});

// ── [7] canPayPlanDeposit (C-PSM5) ───────────────────────────────────────────────────────────────────────────────────

describe("[CF6-PSM-K2-7] canPayPlanDeposit: compuertas de «Pagar la seña» (portal) y del link del equipo", () => {
  const ok = {
    via: "portal" as const,
    connectMode: "fake",
    accountActive: true,
    policyMode: "OPTIONAL",
    ruleChargeViaMp: true,
    program: { status: "ACTIVE" as const, archived: false, hasPrice: true, practitionerId: "prA" },
    deposit: { status: "PENDING" as const, amountCents: 2_000_000 },
    dueCents: 10_000_000,
    inFlight: false,
  };

  it("todo prendido → el monto = min(seña, falta pagar)", () => {
    expect(canPayPlanDeposit(ok)).toEqual({ ok: true, amountCents: 2_000_000 });
    expect(canPayPlanDeposit({ ...ok, dueCents: 700_000 })).toEqual({ ok: true, amountCents: 700_000 });
  });

  it("D-CF6-B15: no depende de `planPaymentMode` (un plan PER_BOOKING no ofrece «Pagar el plan» pero sí la seña)", () => {
    const planPay = canPayPlan({ via: "portal", connectMode: "fake", accountActive: true, program: ok.program, mode: "PER_BOOKING", dueCents: ok.dueCents, inFlight: false });
    expect(planPay).toEqual({ ok: false, reason: "mode" });
    expect(canPayPlanDeposit(ok).ok).toBe(true);
    // La firma ni siquiera recibe el modo: un objeto con `mode` extra se ignora.
    expect(canPayPlanDeposit({ ...ok, mode: "TOTAL" } as typeof ok)).toEqual(canPayPlanDeposit(ok));
  });

  it("portal: MP apagado, política OFF o sin fila, la foto no cobra por MP, sin cuenta → no se ofrece", () => {
    expect(canPayPlanDeposit({ ...ok, connectMode: "off" })).toEqual({ ok: false, reason: "mp-off" });
    expect(canPayPlanDeposit({ ...ok, connectMode: "otro" })).toEqual({ ok: false, reason: "mp-off" });
    expect(canPayPlanDeposit({ ...ok, policyMode: "OFF" })).toEqual({ ok: false, reason: "policy-off" });
    expect(canPayPlanDeposit({ ...ok, policyMode: null })).toEqual({ ok: false, reason: "policy-off" });
    expect(canPayPlanDeposit({ ...ok, policyMode: "REQUIRED" }).ok).toBe(true);
    expect(canPayPlanDeposit({ ...ok, ruleChargeViaMp: false })).toEqual({ ok: false, reason: "no-online" });
    expect(canPayPlanDeposit({ ...ok, accountActive: false })).toEqual({ ok: false, reason: "no-account" });
    // El portal muestra «Se paga en el consultorio» (C-PSM13).
    expect(PLAN_DEPOSIT_COPY.block["policy-off"]).toBe(PLAN_DEPOSIT_COPY.payAtClinic);
    expect(PLAN_DEPOSIT_COPY.block["no-online"]).toBe(PLAN_DEPOSIT_COPY.payAtClinic);
  });

  it("el equipo genera el link siempre: sin mirar la política ni `chargeViaMp` (sí MP y la cuenta, que cobran de verdad)", () => {
    const staff = { ...ok, via: "staff" as const, policyMode: "OFF", ruleChargeViaMp: false };
    expect(canPayPlanDeposit(staff)).toEqual({ ok: true, amountCents: 2_000_000 });
    expect(canPayPlanDeposit({ ...staff, connectMode: "off" })).toEqual({ ok: false, reason: "mp-off" });
    expect(canPayPlanDeposit({ ...staff, accountActive: false })).toEqual({ ok: false, reason: "no-account" });
  });

  it("seña no PENDING, plan no pagable, en proceso, nada que pagar o menos de $1", () => {
    expect(canPayPlanDeposit({ ...ok, deposit: null })).toEqual({ ok: false, reason: "not-pending" });
    expect(canPayPlanDeposit({ ...ok, deposit: { status: "PAID", amountCents: 2_000_000 } })).toEqual({ ok: false, reason: "not-pending" });
    expect(canPayPlanDeposit({ ...ok, deposit: { status: "WAIVED", amountCents: 2_000_000 } })).toEqual({ ok: false, reason: "not-pending" });
    expect(canPayPlanDeposit({ ...ok, program: { ...ok.program, archived: true } })).toEqual({ ok: false, reason: "not-payable", detail: "archived" });
    expect(canPayPlanDeposit({ ...ok, program: { ...ok.program, status: "PAUSED" } })).toEqual({ ok: false, reason: "not-payable", detail: "status" });
    expect(canPayPlanDeposit({ ...ok, program: { ...ok.program, practitionerId: null } })).toEqual({ ok: false, reason: "not-payable", detail: "no-practitioner" });
    expect(canPayPlanDeposit({ ...ok, dueCents: null })).toEqual({ ok: false, reason: "not-payable", detail: "no-price" });
    expect(canPayPlanDeposit({ ...ok, inFlight: true })).toEqual({ ok: false, reason: "in-flight" });
    expect(canPayPlanDeposit({ ...ok, dueCents: 0 })).toEqual({ ok: false, reason: "nothing-due" });
    expect(canPayPlanDeposit({ ...ok, dueCents: 99 })).toEqual({ ok: false, reason: "below-min" });
  });

  it("el webhook salda la seña PENDING con cualquier pago del plan; el reintegro de ESE cobro la deja WAIVED `refunded`", () => {
    expect(planDepositSettlesOnPlanChargePaid({ status: "PENDING" })).toBe(true);
    expect(planDepositSettlesOnPlanChargePaid({ status: "PAID" })).toBe(false);
    expect(planDepositSettlesOnPlanChargePaid(null)).toBe(false);
    const paid = { status: "PAID" as const, paidVia: "ONLINE" as const, paidChargeId: "c1" };
    expect(planDepositWaivedByRefund(paid, "c1")).toBe(true);
    expect(planDepositWaivedByRefund(paid, "c2")).toBe(false);
    expect(planDepositWaivedByRefund({ ...paid, paidVia: "MANUAL", paidChargeId: null }, "c1")).toBe(false);
  });
});

// ── [8] C-PSM6: el saldo no suma un término por la seña; D-CF5-14 literal ──────────────────────────────────────────

describe("[CF6-PSM-K2-8] C-PSM6: sin doble conteo en el saldo; D-CF5-14 queda literal", () => {
  it("D-CF5-14 sigue en `lib/plan-pricing.ts:448`, carácter por carácter", () => {
    const line = readFileSync(join(process.cwd(), "lib/plan-pricing.ts"), "utf8").split("\n")[447];
    expect(line).toBe('    const deposit = b.paymentStatus === "PAID" ? 0 : Math.max(0, b.onlineDepositCents ?? 0);');
  });

  it("QA (2)/(3) del anexo en el saldo: seña $25.000 a mano en un plan de $100.000 → Pagado $25.000, Falta $75.000", () => {
    const bookings = Array.from({ length: 10 }, (_, i) => bk(`b${i}`, { scheduledFor: day(1 + i) }));
    const s = stateOf({ deposits: [dep(2_500_000)], bookings });
    const p = allocatePlanPayment(inputOf(s));
    const after = applyLikeServer(s, p);
    const sessions = Array.from({ length: 10 }, () => ({ priceCents: 1_000_000, completed: false }));
    const v = planPaymentView({
      pricing: { mode: "PACKAGE", totalPriceCents: 10_000_000 },
      sessions,
      bookings: [...after.bookings.values()],
      planCreditCents: p.creditAfterCents,
    });
    expect(v).toMatchObject({ agreedCents: 10_000_000, paidCents: 2_500_000, dueCents: 7_500_000, overpaidCents: 0 });
    // Cobrar a mano el resto del tercer turno ($5.000): el copago entero entra como PAID y la asignación ya está adentro.
    const third = { ...after.bookings.get("b2")!, paymentStatus: "PAID" as const };
    const withHand = [...after.bookings.values()].map((b) => (b.id === "b2" ? third : b));
    const v2 = planPaymentView({ pricing: { mode: "PACKAGE", totalPriceCents: 10_000_000 }, sessions, bookings: withHand, planCreditCents: 0 });
    expect(v2.paidCents).toBe(3_000_000); // $25.000 de seña + $5.000 en efectivo, no $35.000
  });

  it("«Debe del plan» = «Falta pagar» + cargos pendientes; sin precio, solo los cargos", () => {
    expect(planOwedCents({ dueCents: 7_500_000, feesOwedCents: 500_000 })).toBe(8_000_000);
    expect(planOwedCents({ dueCents: null, feesOwedCents: 500_000 })).toBe(500_000);
    expect(planOwedCents({ dueCents: 0, feesOwedCents: 0 })).toBe(0);
    expect(() => planOwedCents({ dueCents: 1, feesOwedCents: -1 })).toThrow(RangeError);
    expect(PLAN_PAY_COPY.owed).toBe("Debe del plan");
  });
});

// ── [9] C-PSM4: cobrar, anular y perdonar a mano (gates de estado) y copy ───────────────────────────────────────────

describe("[CF6-PSM-K2-9] C-PSM4: gates de la seña a mano y copy literal de los contratos", () => {
  const fut = { status: "CONFIRMED" as const, paymentStatus: "PAID" as const, collectedByHand: false, scheduledFor: day(3), attendingAt: null };

  it("cobrar: solo PENDING y sin pago del plan AUTHORIZED; perdonar: solo PENDING", () => {
    const owe = { amountCents: 2_000_000, dueCents: 8_000_000 };
    expect(planDepositCollectBlock({ status: "PENDING", planChargeInFlight: false, ...owe })).toBeNull();
    expect(planDepositCollectBlock({ status: "PENDING", planChargeInFlight: true, ...owe })).toBe("in-flight");
    expect(planDepositCollectBlock({ status: "PAID", planChargeInFlight: false, ...owe })).toBe("not-pending");
    // W1-REV-2 (INT-W1): cobrarla entera con menos de la seña por pagar dejaría plata «a favor» → `covered`.
    // Plan de $100.000 con $90.000 pagos y seña de $20.000: falta $10.000 < $20.000.
    expect(planDepositCollectBlock({ status: "PENDING", planChargeInFlight: false, amountCents: 2_000_000, dueCents: 1_000_000 })).toBe("covered");
    expect(planDepositCollectBlock({ status: "PENDING", planChargeInFlight: false, amountCents: 2_000_000, dueCents: 1_999_999 })).toBe("covered");
    expect(planDepositCollectBlock({ status: "PENDING", planChargeInFlight: false, amountCents: 2_000_000, dueCents: 0 })).toBe("covered");
    expect(planDepositCollectBlock({ status: "PENDING", planChargeInFlight: false, amountCents: 2_000_000, dueCents: null })).toBe("covered");
    // Borde: falta exactamente la seña → se cobra (no queda nada «a favor»).
    expect(planDepositCollectBlock({ status: "PENDING", planChargeInFlight: false, amountCents: 2_000_000, dueCents: 2_000_000 })).toBeNull();
    // Precedencia: los estados y el pago en vuelo mandan sobre `covered`.
    expect(planDepositCollectBlock({ status: "WAIVED", planChargeInFlight: true, amountCents: 2_000_000, dueCents: 0 })).toBe("not-pending");
    expect(planDepositCollectBlock({ status: "PENDING", planChargeInFlight: true, amountCents: 2_000_000, dueCents: 0 })).toBe("in-flight");
    expect(PLAN_DEPOSIT_COPY.collectCovered).toBe("Al plan le falta pagar menos que la seña: perdoná la seña y, si falta algo, cobralo como pago del plan."); // ZB-2
    expect(planDepositWaiveBlock({ status: "PENDING" })).toBeNull();
    expect(planDepositWaiveBlock({ status: "PAID" })).toBe("not-pending");
    expect(planDepositWaiveBlock({ status: "WAIVED" })).toBe("not-pending");
  });

  it("anular cobro: solo PAID a mano; con todo reversible revierte sus vivas y re-chequea cada turno", () => {
    const got = planDepositUncollect({
      deposit: { status: "PAID", paidVia: "MANUAL" },
      allocations: [
        { allocationId: "a2", bookingId: "b2", booking: { ...fut, paymentStatus: "UNPAID" } },
        { allocationId: "a1", bookingId: "b1", booking: fut },
        { allocationId: "a3", bookingId: "b1", booking: fut },
      ],
      now: NOW,
    });
    expect(got).toEqual({ ok: true, revertAllocationIds: ["a1", "a2", "a3"], recheckBookingIds: ["b1", "b2"] });
    expect(planDepositUncollect({ deposit: { status: "PAID", paidVia: "MANUAL" }, allocations: [], now: NOW })).toEqual({
      ok: true,
      revertAllocationIds: [],
      recheckBookingIds: [],
    });
    expect(planDepositUncollect({ deposit: { status: "PAID", paidVia: "ONLINE" }, allocations: [], now: NOW })).toEqual({ ok: false, reason: "not-collected-by-hand" });
    expect(planDepositUncollect({ deposit: { status: "PENDING", paidVia: null }, allocations: [], now: NOW })).toEqual({ ok: false, reason: "not-collected-by-hand" });
  });

  it("QA (4): con una sesión realizada (o pasada, en sala, cobrada a mano) cubierta por la seña → `used`", () => {
    for (const booking of [
      { ...fut, status: "COMPLETED" as const },
      { ...fut, scheduledFor: day(-1) },
      { ...fut, attendingAt: NOW },
      { ...fut, collectedByHand: true },
    ]) {
      expect(
        planDepositUncollect({ deposit: { status: "PAID", paidVia: "MANUAL" }, allocations: [{ allocationId: "a", bookingId: "b", booking }], now: NOW })
      ).toEqual({ ok: false, reason: "used" });
    }
    expect(PLAN_DEPOSIT_COPY.usedInSessions).toBe("La seña ya se usó en sesiones realizadas: no se puede anular");
  });

  it("copy literal de C-PSM13 (portal) sin título, servicio ni profesional", () => {
    expect(PLAN_DEPOSIT_COPY.homePending(2_000_000)).toMatch(/^Tenés que pagar la seña de tu plan: \$\s?20\.000(,00)?\.$/);
    expect(PLAN_DEPOSIT_COPY.row).toBe("Seña del plan");
    expect(PLAN_DEPOSIT_COPY.pay).toBe("Pagar la seña");
    expect(PLAN_DEPOSIT_COPY.payAtClinic).toBe("Se paga en el consultorio");
  });
});
