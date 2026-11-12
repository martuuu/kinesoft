/**
 * [CF5-K2..K4] Reglas puras de la imputación y el reintegro de cobros online (CF5, `cf5-design-mon.md` §3.1;
 * D-CF5-2..8). Símbolo real, sin mocks: lo que acá se decide es lo que el server (IMP/ACT) vuelve a chequear bajo lock y
 * lo que la UI (UIM) habilita o deshabilita, así que la matriz tiene que ser exacta.
 */
import { describe, expect, it } from "vitest";
import { effectiveChargeTarget } from "@/lib/online-charge-logic";
import {
  imputationBlocker,
  imputationBlockerCopy,
  imputationFit,
  refundBlocker,
  refundBlockerCopy,
  refundPermission,
  targetBlocker,
  type ImputationSourceFacts,
  type ImputationTargetFacts,
} from "@/lib/online-charge-imputation-logic";
import { IMPUTE_COPY, REFUND_COPY } from "@/lib/online-payments-copy";
import type { Capability } from "@/lib/capabilities";

describe("[CF5-K2] effectiveChargeTarget", () => {
  it("sin imputar: bookingId y kind tal cual (incluido el link FREE sin turno)", () => {
    expect(effectiveChargeTarget({ bookingId: "b1", kind: "FULL", imputedBookingId: null, imputedKind: null })).toEqual({
      bookingId: "b1",
      kind: "FULL",
      imputed: false,
    });
    expect(effectiveChargeTarget({ bookingId: null, kind: "FREE", imputedBookingId: null, imputedKind: null })).toEqual({
      bookingId: null,
      kind: "FREE",
      imputed: false,
    });
  });

  it("imputado: el destino y el efecto imputado (un FULL parcial cuenta como seña)", () => {
    expect(effectiveChargeTarget({ bookingId: "b1", kind: "FULL", imputedBookingId: "b2", imputedKind: "DEPOSIT" })).toEqual({
      bookingId: "b2",
      kind: "DEPOSIT",
      imputed: true,
    });
    expect(effectiveChargeTarget({ bookingId: null, kind: "FREE", imputedBookingId: "b2", imputedKind: "FULL" })).toEqual({
      bookingId: "b2",
      kind: "FULL",
      imputed: true,
    });
    // Defensivo: el CHECK de M26 no deja destino sin `imputedKind`; si pasara, no se inventa un efecto.
    expect(effectiveChargeTarget({ bookingId: "b1", kind: "DEPOSIT", imputedBookingId: "b2", imputedKind: null })).toEqual({
      bookingId: "b2",
      kind: "DEPOSIT",
      imputed: true,
    });
  });
});

describe("[CF5-K3] imputationBlocker (origen, D-CF5-4)", () => {
  const src = (over: Partial<ImputationSourceFacts> = {}): ImputationSourceFacts => ({
    status: "PAID",
    imputedBookingId: null,
    source: { status: "CANCELLED", paymentStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO", copagoCollectedById: null },
    mpStatus: "approved",
    refundedCents: 0,
    refundState: null,
    portalRefundOpen: false,
    programId: null,
    ...over,
  });
  const dead = (over: Partial<NonNullable<ImputationSourceFacts["source"]>> = {}) => ({
    status: "CANCELLED",
    paymentStatus: "UNPAID",
    copagoPaymentMethod: null,
    copagoCollectedById: null,
    ...over,
  });

  it("imputable: FULL de un cancelado pagado por Mercado Pago, seña de un ausente, link FREE", () => {
    expect(imputationBlocker(src())).toBeNull();
    expect(imputationBlocker(src({ source: dead({ status: "NO_SHOW" }) }))).toBeNull();
    expect(imputationBlocker(src({ source: null }))).toBeNull();
    // Un reintegro que falló no bloquea (la plata sigue en la cuenta del consultorio).
    expect(imputationBlocker(src({ refundState: "failed" }))).toBeNull();
  });

  it("not-paid: cualquier estado que no sea PAID", () => {
    for (const status of ["ACTIVE", "AUTHORIZED", "REFUNDED", "EXPIRED", "CANCELLED"] as const) {
      expect(imputationBlocker(src({ status }))).toBe("not-paid");
    }
  });

  it("[PP-INT-W4-7] plan-charge: un pago del plan (programId) nunca se imputa, y gana a cualquier otro motivo (H-STAFF3-1)", () => {
    expect(imputationBlocker(src({ programId: "prog1" }))).toBe("plan-charge");
    expect(imputationBlocker(src({ programId: "prog1", status: "ACTIVE", imputedBookingId: "b9" }))).toBe("plan-charge");
    expect(imputationBlockerCopy("plan-charge")).toBe("Un pago del plan no se imputa a un turno: ya cubre los turnos del plan.");
  });

  it("already-imputed (write-once, D-CF5-5)", () => {
    expect(imputationBlocker(src({ imputedBookingId: "b9" }))).toBe("already-imputed");
  });

  it("source-live: el turno de origen sigue vivo (PENDING, CONFIRMED, COMPLETED)", () => {
    for (const status of ["PENDING", "CONFIRMED", "COMPLETED"]) {
      expect(imputationBlocker(src({ source: dead({ status }) }))).toBe("source-live");
    }
  });

  it("source-collected: el origen se cobró en el consultorio (con quién cobró, u otro medio)", () => {
    expect(imputationBlocker(src({ source: dead({ paymentStatus: "PAID", copagoPaymentMethod: "CASH", copagoCollectedById: "u1" }) }))).toBe(
      "source-collected"
    );
    expect(imputationBlocker(src({ source: dead({ paymentStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO", copagoCollectedById: "u1" }) }))).toBe(
      "source-collected"
    );
    expect(imputationBlocker(src({ source: dead({ paymentStatus: "PAID", copagoPaymentMethod: null }) }))).toBe("source-collected");
    // PAID por Mercado Pago sin quién cobró = el `mark-paid` del propio cobro (D-CF4-8 / D-CF5-1): imputable.
    expect(imputationBlocker(src({ source: dead({ paymentStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO" }) }))).toBeNull();
  });

  it("disputed, partial-refund y refund-pending", () => {
    expect(imputationBlocker(src({ mpStatus: "in_mediation" }))).toBe("disputed");
    expect(imputationBlocker(src({ mpStatus: "charged_back" }))).toBe("disputed");
    expect(imputationBlocker(src({ refundedCents: 1 }))).toBe("partial-refund");
    expect(imputationBlocker(src({ refundState: "requested" }))).toBe("refund-pending");
  });

  it("precedencia: el orden del union (lo primero que el usuario tiene que resolver)", () => {
    expect(imputationBlocker(src({ status: "REFUNDED", imputedBookingId: "b9" }))).toBe("not-paid");
    expect(imputationBlocker(src({ imputedBookingId: "b9", source: dead({ status: "CONFIRMED" }) }))).toBe("already-imputed");
    expect(imputationBlocker(src({ source: dead({ status: "CONFIRMED" }), mpStatus: "in_mediation" }))).toBe("source-live");
    expect(imputationBlocker(src({ mpStatus: "in_mediation", refundedCents: 100, refundState: "requested" }))).toBe("disputed");
    expect(imputationBlocker(src({ refundedCents: 100, refundState: "requested" }))).toBe("partial-refund");
  });
});

describe("[PP-W2F1] imputationBlocker con un reintegro del portal sin agotar (A1 del revisor de W2)", () => {
  const src = (over: Partial<ImputationSourceFacts> = {}): ImputationSourceFacts => ({
    status: "PAID",
    imputedBookingId: null,
    source: { status: "CANCELLED", paymentStatus: "UNPAID", copagoPaymentMethod: null, copagoCollectedById: null },
    mpStatus: "approved",
    refundedCents: 0,
    refundState: null,
    portalRefundOpen: false,
    programId: null,
    ...over,
  });

  // Por qué: el cron `retryPendingPatientRefunds` re-postea el reintegro de una cancelación del portal mientras no esté
  // agotado. Un `failed` del staff no bloquea (la plata sigue en la cuenta), pero uno del PORTAL todavía va a salir
  // solo: si se imputa la seña a otro turno, el cron la devolvería igual y ese turno quedaría pagado con plata que ya
  // volvió al paciente.
  it("[PP-W2F1] `via: portal` sin `exhaustedAt` bloquea como refund-pending (también `failed`)", () => {
    expect(imputationBlocker(src({ refundState: "failed", portalRefundOpen: true }))).toBe("refund-pending");
    expect(imputationBlocker(src({ refundState: "requested", portalRefundOpen: true }))).toBe("refund-pending");
    // Agotado (o del staff) y fallido: imputable como siempre.
    expect(imputationBlocker(src({ refundState: "failed", portalRefundOpen: false }))).toBeNull();
    // Precedencia: lo de antes sigue ganando.
    expect(imputationBlocker(src({ refundedCents: 5, portalRefundOpen: true }))).toBe("partial-refund");
  });
});

describe("[CF5-K3] targetBlocker (destino, D-CF5-3)", () => {
  const charge = { bookingId: "src", patientId: "pat", practitionerId: "pro" };
  const t = (over: Partial<ImputationTargetFacts> = {}): ImputationTargetFacts => ({
    id: "dst",
    patientId: "pat",
    practitionerId: "pro",
    status: "CONFIRMED",
    paymentStatus: "UNPAID",
    legacyPaid: false,
    inFlight: false,
    resolvedCopagoCents: 12_000_00,
    onlineDepositCents: 0,
    ...over,
  });

  it("destino válido: CONFIRMED o COMPLETED, UNPAID o FAILED, debe algo", () => {
    expect(targetBlocker(charge, t())).toBeNull();
    expect(targetBlocker(charge, t({ status: "COMPLETED", paymentStatus: "FAILED" }))).toBeNull();
    // Link FREE (sin turno de origen): cualquier turno del paciente con ese profesional.
    expect(targetBlocker({ ...charge, bookingId: null }, t())).toBeNull();
  });

  it("same-booking, other-patient, other-practitioner (siempre al mismo profesional, D-CF5-6)", () => {
    expect(targetBlocker(charge, t({ id: "src" }))).toBe("same-booking");
    expect(targetBlocker(charge, t({ patientId: "otro" }))).toBe("other-patient");
    expect(targetBlocker(charge, t({ patientId: null }))).toBe("other-patient");
    expect(targetBlocker(charge, t({ practitionerId: "otro" }))).toBe("other-practitioner");
  });

  it("not-live: PENDING (reserva del turnero), CANCELLED, NO_SHOW", () => {
    for (const status of ["PENDING", "CANCELLED", "NO_SHOW"]) expect(targetBlocker(charge, t({ status }))).toBe("not-live");
  });

  it("already-paid / in-flight: copago PAID o REFUNDED, Payment legado, pago de Mercado Pago en proceso", () => {
    expect(targetBlocker(charge, t({ paymentStatus: "PAID" }))).toBe("already-paid");
    expect(targetBlocker(charge, t({ paymentStatus: "REFUNDED" }))).toBe("already-paid");
    expect(targetBlocker(charge, t({ legacyPaid: true }))).toBe("already-paid");
    expect(targetBlocker(charge, t({ paymentStatus: "AUTHORIZED" }))).toBe("in-flight");
    expect(targetBlocker(charge, t({ inFlight: true }))).toBe("in-flight");
  });

  it("nothing-owed: copago 0 o señas que ya lo cubren", () => {
    expect(targetBlocker(charge, t({ resolvedCopagoCents: 0 }))).toBe("nothing-owed");
    expect(targetBlocker(charge, t({ resolvedCopagoCents: 5000, onlineDepositCents: 5000 }))).toBe("nothing-owed");
    expect(targetBlocker(charge, t({ resolvedCopagoCents: 5000, onlineDepositCents: 4999 }))).toBeNull();
  });
});

describe("[CF5-K3] imputationFit (D-CF5-2: sin excedente)", () => {
  it("exacto → FULL; parcial → DEPOSIT con lo que queda; excedente → sin efecto", () => {
    expect(imputationFit(12_000_00, 12_000_00)).toEqual({ fit: "exact", imputedKind: "FULL", afterCents: 0 });
    expect(imputationFit(10_000_00, 12_000_00)).toEqual({ fit: "partial", imputedKind: "DEPOSIT", afterCents: 2_000_00 });
    expect(imputationFit(13_000_00, 12_000_00)).toEqual({ fit: "excess", imputedKind: null, afterCents: 12_000_00 });
  });

  it("borde de 1 centavo, para los dos lados", () => {
    expect(imputationFit(12_000_00 - 1, 12_000_00)).toEqual({ fit: "partial", imputedKind: "DEPOSIT", afterCents: 1 });
    expect(imputationFit(12_000_00 + 1, 12_000_00)).toEqual({ fit: "excess", imputedKind: null, afterCents: 12_000_00 });
  });

  it("montos inválidos → excess (fail closed: nunca se imputa un monto que no sale limpio)", () => {
    expect(imputationFit(100.5, 12_000_00).fit).toBe("excess");
    expect(imputationFit(0, 12_000_00).fit).toBe("excess");
    expect(imputationFit(-1, 12_000_00).fit).toBe("excess");
    expect(imputationFit(100, Number.NaN).fit).toBe("excess");
    expect(imputationFit(100, 0).fit).toBe("excess");
  });
});

describe("[CF5-K4] refundPermission (D-CF5-7)", () => {
  const caps = (...c: Capability[]) => new Set<Capability>(c);
  const PRO = "pro-1";
  const proAccount = { kind: "PRACTITIONER" as const, practitionerId: PRO };
  const clinic = { kind: "CLINIC" as const, practitionerId: null };
  const base = { support: false, chargePractitionerId: PRO };

  it("cuenta del profesional: solo ese profesional reintegra (sin step-up)", () => {
    // El profesional dueño (collectOwn).
    expect(refundPermission({ ...base, caps: caps("billing.collectOwn"), actorPractitionerId: PRO, account: proAccount })).toEqual({
      kind: "allowed",
      stepUp: false,
    });
    // Otro profesional (solo lo suyo) → ni lo ve.
    expect(refundPermission({ ...base, caps: caps("billing.collectOwn"), actorPractitionerId: "pro-2", account: proAccount })).toBeNull();
    // Secretaria (cobra todo, sin profesional) → «Lo reintegra Ana…».
    expect(refundPermission({ ...base, caps: caps("billing.collect"), actorPractitionerId: null, account: proAccount })).toEqual({
      kind: "owner-only",
      owner: "practitioner",
    });
    // Titular (con account.owner) tampoco: la cuenta es del profesional.
    expect(
      refundPermission({ ...base, caps: caps("billing.collect", "account.owner"), actorPractitionerId: "pro-titular", account: proAccount })
    ).toEqual({ kind: "owner-only", owner: "practitioner" });
  });

  it("cuenta del consultorio: el Titular principal (account.owner) con step-up; co-titular y Secretaria, owner-only", () => {
    expect(
      refundPermission({ ...base, caps: caps("billing.collect", "account.owner"), actorPractitionerId: "pro-titular", account: clinic })
    ).toEqual({ kind: "allowed", stepUp: true });
    // Co-titular: tiene billing.collect pero no account.owner (CO_OWNER_CUT_CAPS).
    expect(refundPermission({ ...base, caps: caps("billing.collect"), actorPractitionerId: "pro-co", account: clinic })).toEqual({
      kind: "owner-only",
      owner: "clinic-owner",
    });
    expect(refundPermission({ ...base, caps: caps("billing.collect"), actorPractitionerId: null, account: clinic })).toEqual({
      kind: "owner-only",
      owner: "clinic-owner",
    });
    // El profesional del cobro, cobrado en la cuenta del consultorio: no es suya.
    expect(refundPermission({ ...base, caps: caps("billing.collectOwn"), actorPractitionerId: PRO, account: clinic })).toEqual({
      kind: "owner-only",
      owner: "clinic-owner",
    });
  });

  it("soporte nunca; sin permiso de cobro, nada", () => {
    expect(
      refundPermission({ ...base, support: true, caps: caps("billing.collect", "account.owner"), actorPractitionerId: null, account: clinic })
    ).toBeNull();
    expect(refundPermission({ ...base, support: true, caps: caps("billing.collectOwn"), actorPractitionerId: PRO, account: proAccount })).toBeNull();
    expect(refundPermission({ ...base, caps: caps("account.owner"), actorPractitionerId: null, account: clinic })).toBeNull();
  });
});

describe("[CF5-K4] refundBlocker", () => {
  it("solo PAID, sin reclamo ni reintegro en curso; un reintegro fallido se puede reintentar", () => {
    expect(refundBlocker({ status: "PAID", mpStatus: "approved", refundState: null })).toBeNull();
    expect(refundBlocker({ status: "PAID", mpStatus: "approved", refundState: "failed" })).toBeNull();
    expect(refundBlocker({ status: "REFUNDED", mpStatus: "refunded", refundState: null })).toBe("already-refunded");
    for (const status of ["ACTIVE", "AUTHORIZED", "EXPIRED", "CANCELLED"] as const) {
      expect(refundBlocker({ status, mpStatus: null, refundState: null })).toBe("not-paid");
    }
    expect(refundBlocker({ status: "PAID", mpStatus: "in_mediation", refundState: null })).toBe("disputed");
    expect(refundBlocker({ status: "PAID", mpStatus: "approved", refundState: "requested" })).toBe("refund-pending");
  });
});

describe("[CF5-K3/K4] copy de cada bloqueo", () => {
  it("cada motivo tiene su texto de IMPUTE_COPY / REFUND_COPY (literal de §3.1)", () => {
    expect(imputationBlockerCopy("other-practitioner")).toBe(IMPUTE_COPY.otherPractitioner);
    expect(imputationBlockerCopy("already-imputed")).toBe(IMPUTE_COPY.alreadyImputed);
    expect(imputationBlockerCopy("source-collected")).toBe(IMPUTE_COPY.sourceCollected);
    expect(imputationBlockerCopy("partial-refund")).toBe(IMPUTE_COPY.partialRefund);
    expect(imputationBlockerCopy("in-flight")).toBe(IMPUTE_COPY.inFlight);
    expect(imputationBlockerCopy("excess")).toBe(IMPUTE_COPY.excess);
    expect(imputationBlockerCopy("stale")).toBe(IMPUTE_COPY.stale);
    for (const r of ["not-live", "already-paid", "nothing-owed", "same-booking", "other-patient"] as const) {
      expect(imputationBlockerCopy(r)).toBe(IMPUTE_COPY.notLive);
    }
    expect(refundBlockerCopy("disputed")).toBe(IMPUTE_COPY.disputed);
    expect(refundBlockerCopy("refund-pending")).toBe(IMPUTE_COPY.refundPending);
    expect(refundBlockerCopy("not-paid")).toBe(IMPUTE_COPY.notPaid);
    expect(refundBlockerCopy("already-refunded")).toBe(REFUND_COPY.alreadyRefunded);
  });
});
