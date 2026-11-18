/**
 * [PP-K-PAY] C-PP-M1 · pago de un turno desde el portal (plan §33 §5.3), puro. Lo consumen PAY (W2) y UI-PAY (W4).
 *
 * Por qué estos tests: los montos del portal NO tienen fórmula propia. Si la tuvieran, el portal podría cobrar una seña
 * distinta de la del turnero o un «lo que falta» distinto del que cobra la Secretaría con un link. Por eso la tabla de
 * montos compara contra `decideOnlineCharge` y `linkAmountFor` (los símbolos reales), no contra números escritos a mano.
 */
import { describe, it, expect } from "vitest";
import {
  decidePortalBookingPayment,
  portalLinkAction,
  pickPortalPayOption,
  portalBookingIdempotencyKey,
  parsePortalChargeKey,
  portalChargeConcept,
  portalLinkExpiresAt,
  PORTAL_LINK_TTL_MS,
  type PortalBookingPaymentInput,
  type PortalChargeFacts,
} from "@/lib/portal-payments-logic";
import { decideOnlineCharge, type OnlineChargePolicy } from "@/lib/online-charge-logic";
import { linkAmountFor } from "@/lib/payment-links-logic";

const NOW = new Date("2026-11-11T12:00:00.000Z");
const LATER = new Date("2026-11-12T12:00:00.000Z");
const UUID = "3f2b6a1e-9c4d-4e8f-a1b2-c3d4e5f60718";

const policy = (o: Partial<OnlineChargePolicy> = {}): OnlineChargePolicy => ({
  mode: "OPTIONAL",
  chargeKind: "FIXED",
  fixedCents: 300_000,
  percentBps: null,
  ...o,
});

const input = (o: {
  ctx?: Partial<PortalBookingPaymentInput["ctx"]>;
  booking?: Partial<PortalBookingPaymentInput["booking"]>;
  planPaymentMode?: PortalBookingPaymentInput["planPaymentMode"];
  charges?: PortalChargeFacts[];
  planLiveLink?: PortalBookingPaymentInput["planLiveLink"];
  patientId?: string;
} = {}): PortalBookingPaymentInput => ({
  now: NOW,
  ctx: { connectMode: "fake", policy: policy(), account: { kind: "PRACTITIONER" }, ...o.ctx },
  patientId: o.patientId ?? "pat1",
  booking: {
    id: "bk1",
    patientId: "pat1",
    status: "CONFIRMED",
    paymentStatus: "UNPAID",
    scheduledFor: new Date("2026-11-16T13:30:00.000Z"),
    resolvedCopagoCents: 1_000_000,
    onlineDepositCents: 0,
    publicHold: false,
    legacyPaid: false,
    programId: null,
    ...o.booking,
  },
  planPaymentMode: o.planPaymentMode ?? null,
  charges: o.charges ?? [],
  planLiveLink: o.planLiveLink ?? null,
});

const link = (o: Partial<PortalChargeFacts>): PortalChargeFacts => ({
  id: "ch-x",
  origin: "LINK",
  kind: "FULL",
  status: "ACTIVE",
  idempotencyKey: "link:abcdefgh",
  amountCents: 1_000_000,
  expiresAt: LATER,
  ...o,
});

const portalKey = (purpose: "DEPOSIT" | "REST") => `portal:bk1:${purpose}:${UUID}`;

describe("[PP-KPAY1] C-PP-M1: cuándo se puede pagar un turno desde el portal", () => {
  it("MP apagado, sin política o política OFF → off (la regla del turnero, `decideOnlineCharge`)", () => {
    expect(decidePortalBookingPayment(input({ ctx: { connectMode: "off" } }))).toEqual({ kind: "unavailable", reason: "off" });
    expect(decidePortalBookingPayment(input({ ctx: { policy: null } }))).toEqual({ kind: "unavailable", reason: "off" });
    expect(decidePortalBookingPayment(input({ ctx: { policy: policy({ mode: "OFF" }) } }))).toEqual({
      kind: "unavailable",
      reason: "off",
    });
  });

  it("sin cuenta ACTIVE resuelta por `loadPublicChargeContext` → no-account", () => {
    expect(decidePortalBookingPayment(input({ ctx: { account: null } }))).toEqual({ kind: "unavailable", reason: "no-account" });
  });

  it("turno de otra ficha → not-yours (mismo resultado que inexistente)", () => {
    expect(decidePortalBookingPayment(input({ patientId: "pat2" }))).toEqual({ kind: "unavailable", reason: "not-yours" });
    // Antes que el gate de MP: un turno ajeno no revela si el profesional tiene cuenta (C-PP5).
    expect(decidePortalBookingPayment(input({ patientId: "pat2", ctx: { account: null } }))).toEqual({
      kind: "unavailable",
      reason: "not-yours",
    });
    expect(decidePortalBookingPayment(input({ booking: { patientId: null } }))).toEqual({ kind: "unavailable", reason: "not-yours" });
  });

  it("solo CONFIRMED o COMPLETED: PENDING, CANCELLED y NO_SHOW → status", () => {
    for (const status of ["PENDING", "CANCELLED", "NO_SHOW"] as const) {
      expect(decidePortalBookingPayment(input({ booking: { status } }))).toEqual({ kind: "unavailable", reason: "status" });
    }
    expect(decidePortalBookingPayment(input({ booking: { status: "COMPLETED" } })).kind).toBe("payable");
  });

  it("turno de un plan cobrado TOTAL → plan-total (se paga con «Pagar el plan»); PER_BOOKING y BOTH sí REST, nunca DEPOSIT (C-PSM7)", () => {
    const plan = { programId: "prog1" };
    expect(decidePortalBookingPayment(input({ booking: plan, planPaymentMode: "TOTAL" }))).toEqual({
      kind: "unavailable",
      reason: "plan-total",
    });
    // CF6b (PSM-K2, C-PSM7): la política ofrece seña ($3.000 FIXED < lo que falta), pero un turno de plan no lleva seña
    // por turno: el plan tiene la suya. Solo «lo que falta» (REST), según `planPaymentMode`.
    for (const planPaymentMode of ["PER_BOOKING", "BOTH"] as const) {
      const got = decidePortalBookingPayment(input({ booking: plan, planPaymentMode }));
      expect(got.kind === "payable" && got.options.map((o) => [o.purpose, o.chargeKind, o.amountCents])).toEqual([
        ["REST", "FULL", 1_000_000],
      ]);
    }
    // El mismo turno suelto sí ofrece las dos (la regla es solo de los turnos de plan).
    const loose = decidePortalBookingPayment(input());
    expect(loose.kind === "payable" && loose.options.map((o) => o.purpose)).toEqual(["DEPOSIT", "REST"]);
  });

  it("ya cobrado (PAID, REFUNDED, FULL pagado, `Payment` legado) → paid", () => {
    expect(decidePortalBookingPayment(input({ booking: { paymentStatus: "PAID" } }))).toEqual({ kind: "unavailable", reason: "paid" });
    expect(decidePortalBookingPayment(input({ booking: { paymentStatus: "REFUNDED" } }))).toEqual({ kind: "unavailable", reason: "paid" });
    expect(decidePortalBookingPayment(input({ booking: { legacyPaid: true } }))).toEqual({ kind: "unavailable", reason: "paid" });
    expect(
      decidePortalBookingPayment(input({ charges: [link({ status: "PAID", idempotencyKey: "link:zzzzzzzz" })] }))
    ).toEqual({ kind: "unavailable", reason: "paid" });
  });

  it("algo en proceso (turno AUTHORIZED, cobro AUTHORIZED, checkout del turnero ACTIVE, pago del plan AUTHORIZED) → in-flight", () => {
    expect(decidePortalBookingPayment(input({ booking: { paymentStatus: "AUTHORIZED" } })).kind).toBe("unavailable");
    expect(decidePortalBookingPayment(input({ charges: [link({ status: "AUTHORIZED" })] }))).toEqual({
      kind: "unavailable",
      reason: "in-flight",
    });
    expect(
      decidePortalBookingPayment(input({ charges: [link({ origin: "TURNERO", status: "ACTIVE", idempotencyKey: "pub:x" })] }))
    ).toEqual({ kind: "unavailable", reason: "in-flight" });
    expect(
      decidePortalBookingPayment(
        input({ booking: { programId: "prog1" }, planPaymentMode: "BOTH", planLiveLink: { id: "plan-ch", status: "AUTHORIZED" } })
      )
    ).toEqual({ kind: "unavailable", reason: "in-flight" });
  });

  it("nada para cobrar (copago 0 o ya cubierto por señas) → nothing-due", () => {
    expect(decidePortalBookingPayment(input({ booking: { resolvedCopagoCents: 0 } }))).toEqual({
      kind: "unavailable",
      reason: "nothing-due",
    });
    expect(
      decidePortalBookingPayment(input({ booking: { resolvedCopagoCents: 500_000, onlineDepositCents: 500_000 } }))
    ).toEqual({ kind: "unavailable", reason: "nothing-due" });
  });
});

describe("[PP-KPAY2] C-PP-M1: montos con paridad contra `decideOnlineCharge` y `linkAmountFor`", () => {
  const policies: OnlineChargePolicy[] = [
    policy({ chargeKind: "COPAGO", fixedCents: null }),
    policy({ chargeKind: "FIXED", fixedCents: 300_000 }),
    policy({ chargeKind: "FIXED", fixedCents: 2_000_000 }),
    policy({ chargeKind: "FIXED", fixedCents: 50 }),
    policy({ chargeKind: "PERCENT", fixedCents: null, percentBps: 3_000 }),
    policy({ chargeKind: "PERCENT", fixedCents: null, percentBps: 9_999 }),
    policy({ chargeKind: "PERCENT", fixedCents: null, percentBps: 3_333 }),
    policy({ mode: "REQUIRED", chargeKind: "FIXED", fixedCents: 100_000 }),
  ];
  const copagos = [0, 99, 100, 101, 1_000_000, 1_234_567, 100_000_000];
  const deposits = [0, 1, 300_000];

  it("cada combinación: DEPOSIT = seña de la política (solo sin seña previa y menor que lo que falta), REST = linkAmountFor(REST)", () => {
    let checked = 0;
    for (const p of policies) {
      for (const copago of copagos) {
        for (const dep of deposits) {
          const got = decidePortalBookingPayment(
            input({ ctx: { policy: p }, booking: { resolvedCopagoCents: copago, onlineDepositCents: dep } })
          );
          const gate = decideOnlineCharge({
            connectMode: "fake",
            policy: p,
            account: { kind: "PRACTITIONER" },
            payNow: true,
            copagoCents: copago,
          });
          if (gate.kind === "none" && (gate.reason === "off" || gate.reason === "no-account")) {
            expect(got).toEqual({ kind: "unavailable", reason: gate.reason });
            continue;
          }
          const rest = linkAmountFor("REST", { resolvedCopagoCents: copago, onlineDepositCents: dep });
          const deposit =
            p.chargeKind !== "COPAGO" && dep === 0 && gate.kind === "charge" && gate.chargeKind === "DEPOSIT"
              ? linkAmountFor("DEPOSIT", { resolvedCopagoCents: copago, onlineDepositCents: dep, amountCents: gate.amountCents })
              : null;
          const expected: { purpose: string; chargeKind: string; amountCents: number }[] = [];
          if (deposit?.ok) expected.push({ purpose: "DEPOSIT", chargeKind: deposit.kind, amountCents: deposit.amountCents });
          if (rest.ok) expected.push({ purpose: "REST", chargeKind: rest.kind, amountCents: rest.amountCents });
          if (expected.length === 0) {
            expect(got).toEqual({ kind: "unavailable", reason: "nothing-due" });
          } else {
            expect(got.kind).toBe("payable");
            if (got.kind !== "payable") continue;
            expect(got.options.map(({ purpose, chargeKind, amountCents }) => ({ purpose, chargeKind, amountCents }))).toEqual(expected);
          }
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(100);
  });

  it("[PP-KPAY3] con COPAGO solo se ofrece REST (aunque no haya seña)", () => {
    const got = decidePortalBookingPayment(input({ ctx: { policy: policy({ chargeKind: "COPAGO", fixedCents: null }) } }));
    expect(got.kind === "payable" && got.options.map((o) => o.purpose)).toEqual(["REST"]);
  });

  it("con seña ya pagada no se ofrece otra seña: solo «lo que falta»", () => {
    const got = decidePortalBookingPayment(input({ booking: { onlineDepositCents: 300_000 } }));
    expect(got.kind === "payable" && got.options.map((o) => [o.purpose, o.amountCents])).toEqual([["REST", 700_000]]);
  });

  it("seña FIXED ≥ lo que falta → no hay DEPOSIT (sería un REST mal rotulado)", () => {
    const got = decidePortalBookingPayment(input({ ctx: { policy: policy({ fixedCents: 1_000_000 }) } }));
    expect(got.kind === "payable" && got.options.map((o) => o.purpose)).toEqual(["REST"]);
  });
});

describe("[PP-KPAY4] `bookingLinkBlock` para el portal: las 4 ramas del contrato", () => {
  it("link vivo del STAFF → se reusa su /pagar (y es la única opción)", () => {
    const staff = link({ id: "ch-staff", kind: "DEPOSIT", amountCents: 200_000, idempotencyKey: "link:11111111" });
    const got = decidePortalBookingPayment(input({ charges: [staff] }));
    expect(got).toEqual({
      kind: "payable",
      options: [
        { purpose: "DEPOSIT", chargeKind: "DEPOSIT", amountCents: 200_000, link: { action: "reuse", chargeId: "ch-staff", by: "staff" } },
      ],
    });
  });

  it("link vivo del PORTAL con el mismo propósito y monto → se reusa; el otro propósito → anular y crear", () => {
    const mine = link({ id: "ch-p", kind: "DEPOSIT", amountCents: 300_000, idempotencyKey: portalKey("DEPOSIT") });
    const got = decidePortalBookingPayment(input({ charges: [mine] }));
    expect(got.kind).toBe("payable");
    if (got.kind !== "payable") return;
    expect(pickPortalPayOption(got, "DEPOSIT")?.link).toEqual({ action: "reuse", chargeId: "ch-p", by: "portal" });
    expect(pickPortalPayOption(got, "REST")?.link).toEqual({
      action: "create",
      cancelChargeIds: ["ch-p"],
      cancelPlanChargeId: null,
    });
  });

  it("link del portal con otro propósito y ACTIVE → se anula y se crea", () => {
    const a = portalLinkAction({
      charges: [link({ id: "ch-rest", kind: "FULL", idempotencyKey: portalKey("REST") })],
      purpose: "DEPOSIT",
      amountCents: 300_000,
      planLiveLink: null,
      now: NOW,
    });
    expect(a).toEqual({ action: "create", cancelChargeIds: ["ch-rest"], cancelPlanChargeId: null });
  });

  it("algo AUTHORIZED → bloquea", () => {
    const a = portalLinkAction({
      charges: [link({ id: "ch-auth", status: "AUTHORIZED", idempotencyKey: portalKey("REST") })],
      purpose: "REST",
      amountCents: 1_000_000,
      planLiveLink: null,
      now: NOW,
    });
    expect(a).toEqual({ action: "blocked" });
  });

  it("mismo propósito con OTRO monto (cambió el copago) → anular y crear: nunca se cobra un monto viejo", () => {
    const a = portalLinkAction({
      charges: [link({ id: "ch-old", amountCents: 900_000, idempotencyKey: portalKey("REST") })],
      purpose: "REST",
      amountCents: 1_000_000,
      planLiveLink: null,
      now: NOW,
    });
    expect(a).toEqual({ action: "create", cancelChargeIds: ["ch-old"], cancelPlanChargeId: null });
  });

  it("link ACTIVE vencido por reloj (el cron todavía no lo pasó) → anular y crear, también si es del staff", () => {
    const a = portalLinkAction({
      charges: [link({ id: "ch-exp", expiresAt: NOW, idempotencyKey: "link:22222222" })],
      purpose: "REST",
      amountCents: 1_000_000,
      planLiveLink: null,
      now: NOW,
    });
    expect(a).toEqual({ action: "create", cancelChargeIds: ["ch-exp"], cancelPlanChargeId: null });
  });

  it("pago del plan ACTIVE: crear el link del turno anula el del plan (§2.2); reusar no lo toca", () => {
    const got = decidePortalBookingPayment(
      input({ booking: { programId: "prog1" }, planPaymentMode: "BOTH", planLiveLink: { id: "plan-ch", status: "ACTIVE" } })
    );
    // CF6b (C-PSM7): turno de plan → solo REST (antes también DEPOSIT, con el mismo link).
    expect(got.kind === "payable" && got.options.map((o) => [o.purpose, o.link])).toEqual([
      ["REST", { action: "create", cancelChargeIds: [], cancelPlanChargeId: "plan-ch" }],
    ]);
  });
});

describe("[PP-KPAY5] idempotencyKey `portal:<bookingId>:<DEPOSIT|REST>:<uuid>` y su lectura", () => {
  it("forma literal, ≤ 120 (CHECK de M18) y se lee de vuelta", () => {
    const k = portalBookingIdempotencyKey("ckxyz0000000000000000000a", "DEPOSIT", UUID);
    expect(k).toBe(`portal:ckxyz0000000000000000000a:DEPOSIT:${UUID}`);
    expect(k.length).toBeLessThanOrEqual(120);
    expect(parsePortalChargeKey(k)).toEqual({ via: "portal", bookingId: "ckxyz0000000000000000000a", purpose: "DEPOSIT" });
    expect(parsePortalChargeKey(`portal:plan:prog1:${UUID}`)).toEqual({ via: "portal", programId: "prog1" });
    expect(parsePortalChargeKey("link:abcdefgh")).toBeNull();
    expect(parsePortalChargeKey(null)).toBeNull();
  });

  it("entradas que no son un id o un uuid → tira (bug del caller, el zod de la action ya las frena)", () => {
    expect(() => portalBookingIdempotencyKey("bk:1", "REST", UUID)).toThrow(RangeError);
    expect(() => portalBookingIdempotencyKey("bk1", "REST", "no-es-uuid")).toThrow(RangeError);
    expect(() => portalBookingIdempotencyKey("bk1", "TOTAL" as "REST", UUID)).toThrow(RangeError);
  });
});

describe("[PP-KPAY6] concepto sin PHI, fecha y hora AR (C-PP6)", () => {
  it("«Seña del turno del lun 09/11 10:30» y «Saldo del turno del …» (sin servicio ni profesional)", () => {
    const d = new Date("2026-11-09T13:30:00.000Z"); // lun 09/11 10:30 AR
    expect(portalChargeConcept("DEPOSIT", d)).toBe("Seña del turno del lun 09/11 10:30");
    expect(portalChargeConcept("REST", d)).toBe("Saldo del turno del lun 09/11 10:30");
  });

  it("23:30 AR es el día AR aunque en UTC ya sea el siguiente", () => {
    expect(portalChargeConcept("DEPOSIT", "2026-11-11T02:30:00.000Z")).toBe("Seña del turno del mar 10/11 23:30");
  });
});

describe("[PP-KPAY7] el link del portal vence a las 24 h", () => {
  it("now + 24 h", () => {
    expect(PORTAL_LINK_TTL_MS).toBe(86_400_000);
    expect(portalLinkExpiresAt(NOW).toISOString()).toBe("2026-11-12T12:00:00.000Z");
  });
});
