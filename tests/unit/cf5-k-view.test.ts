/**
 * [CF5-K5..K6] `rawPayload` → banderas reducidas y el DTO del cobro con imputación y acciones
 * (`lib/online-charges-view.ts`, CF5 `cf5-design-mon.md` §3.1). Símbolo real, sin mocks.
 *
 * Por qué importa K5: `rawPayload` guarda lo que mandó MP (redactado) más lo que escriben el consumidor y el reintegro
 * (`flags`, `duplicates[]`, `refund`). Solo `chargeFlagsOf` lo lee, y a la vista llegan OCHO campos (CF5 ZA-1 sumó `refundRequestedAt`; el fixer de PP-W2, `portalRefundOpen`): ningún id de MP,
 * clave de idempotencia, usuario ni texto de error del payload.
 */
import { describe, expect, it } from "vitest";
import { chargeFlagsOf, chargeNoticesOf, chargeViewOf, type OnlineChargeRow } from "@/lib/online-charges-view";
import { IMPUTATION_VIEW_COPY } from "@/lib/online-payments-copy";

const FLAGS0 = { duplicate: false, amountMismatch: false, lapsed: null, duplicateRefund: null, refundState: null, refundRequestedAt: null, refundedCents: 0, portalRefundOpen: false } as const;

describe("[CF5-K5] chargeFlagsOf pasa solo las banderas reducidas", () => {
  it("sin payload, basura o forma desconocida → todo apagado", () => {
    for (const raw of [null, undefined, 1, "x", [1, 2], {}, { flags: [] }, { duplicates: "x", refund: 3, attempts: {} }]) {
      expect(chargeFlagsOf(raw)).toEqual(FLAGS0);
    }
  });

  it("devuelve EXACTAMENTE ocho claves, aunque el payload traiga ids, claves y errores", () => {
    const raw = {
      payment: { id: 111, status: "approved", payer: { email: "x@y.z" } },
      attempts: [{ id: 111, status: "approved", refundedCents: 0, receivedAt: "2026-11-10T10:00:00Z", applied: true }],
      flags: { duplicate: true, amountMismatch: true, lapsed: "blocked", payer: "secreto" },
      duplicates: [
        { paymentId: "222", amountCents: 5000, detectedAt: "2026-11-10T10:00:00Z", refund: { state: "done", key: "kinesoft-dup-c1-222", refundId: "r1" } },
      ],
      refund: { state: "failed", key: "kinesoft-refund-c1", requestedAt: "2026-11-10T10:00:00Z", byUserId: "u1", error: "insufficient_funds" },
    };
    const f = chargeFlagsOf(raw);
    expect(Object.keys(f).sort()).toEqual(["amountMismatch", "duplicate", "duplicateRefund", "lapsed", "portalRefundOpen", "refundRequestedAt", "refundState", "refundedCents"]);
    expect(f).toEqual({ duplicate: true, amountMismatch: true, lapsed: "blocked", duplicateRefund: "done", refundState: "failed", refundRequestedAt: "2026-11-10T10:00:00Z", refundedCents: 0, portalRefundOpen: false });
    expect(JSON.stringify(f)).not.toMatch(/kinesoft-|u1|insufficient|222|secreto|x@y/);
  });

  it("lapsed solo late|occupied|blocked; booleanos solo con true literal", () => {
    expect(chargeFlagsOf({ flags: { lapsed: "late" } }).lapsed).toBe("late");
    expect(chargeFlagsOf({ flags: { lapsed: "occupied" } }).lapsed).toBe("occupied");
    expect(chargeFlagsOf({ flags: { lapsed: "otra" } }).lapsed).toBeNull();
    expect(chargeFlagsOf({ flags: { duplicate: "true", amountMismatch: 1 } })).toMatchObject({ duplicate: false, amountMismatch: false });
  });

  it("duplicates[] solo: también marca duplicado; el estado agregado de sus reintegros (failed > pending > done)", () => {
    const dup = (state: string) => ({ paymentId: "2", amountCents: 1, detectedAt: "x", refund: { state, key: "k" } });
    expect(chargeFlagsOf({ duplicates: [dup("done")] })).toMatchObject({ duplicate: true, duplicateRefund: "done" });
    expect(chargeFlagsOf({ duplicates: [dup("done"), dup("requested")] }).duplicateRefund).toBe("pending");
    expect(chargeFlagsOf({ duplicates: [dup("pending")] }).duplicateRefund).toBe("pending");
    expect(chargeFlagsOf({ duplicates: [dup("done"), dup("pending"), dup("failed")] }).duplicateRefund).toBe("failed");
    expect(chargeFlagsOf({ duplicates: [dup("raro")] }).duplicateRefund).toBeNull();
  });

  it("refundState solo requested|failed", () => {
    expect(chargeFlagsOf({ refund: { state: "requested", key: "k" } }).refundState).toBe("requested");
    expect(chargeFlagsOf({ refund: { state: "done", key: "k" } }).refundState).toBeNull();
  });

  it("[PP-W2F2] portalRefundOpen: reintegro pedido por el portal y todavía no agotado (lo reintenta el cron)", () => {
    const at = "2026-11-10T10:00:00.000Z";
    const r = (refund: Record<string, unknown>) => chargeFlagsOf({ refund }).portalRefundOpen;
    expect(r({ state: "requested", key: "k", requestedAt: at, via: "portal" })).toBe(true);
    expect(r({ state: "failed", key: "k", requestedAt: at, via: "portal", error: "network" })).toBe(true);
    // Agotado por el cron (o descartado porque el cobro se imputó): ya no sale solo.
    expect(r({ state: "failed", key: "k", via: "portal", exhaustedAt: at })).toBe(false);
    expect(r({ state: "superseded", key: "k", via: "portal", exhaustedAt: at })).toBe(false);
    // Del staff (sin `via`): lo decide quien apretó «Reintegrar», el cron no lo toca.
    expect(r({ state: "failed", key: "k", requestedAt: at })).toBe(false);
    // `exhaustedAt` ilegible = no agotado (fail closed: sigue bloqueando la imputación).
    expect(r({ state: "failed", key: "k", via: "portal", exhaustedAt: "ayer" })).toBe(true);
    expect(chargeFlagsOf(null).portalRefundOpen).toBe(false);
  });

  it("refundedCents (F4): el máximo de attempts[].refundedCents DEL PAGO del cobro, no de un duplicado", () => {
    const raw = {
      payment: { id: 111 },
      attempts: [
        { id: 111, status: "approved", refundedCents: 0 },
        { id: "111", status: "approved", refundedCents: 2500 },
        { id: 111, status: "approved", refundedCents: 1000 },
        // El duplicado reintegrado entero (otro pago): no es un reintegro parcial de ESTE cobro.
        { id: 222, status: "refunded", refundedCents: 9000 },
        { id: 111, status: "approved", refundedCents: 1.5 },
        { id: 111, status: "approved", refundedCents: -3 },
      ],
    };
    expect(chargeFlagsOf(raw).refundedCents).toBe(2500);
    // Sin `payment` en el payload: el id que pasa el lector (columna `mpPaymentId`).
    const { payment: _p, ...noPayment } = raw;
    void _p;
    expect(chargeFlagsOf(noPayment, { mpPaymentId: "222" }).refundedCents).toBe(9000);
    // Sin ningún id: todos los intentos.
    expect(chargeFlagsOf(noPayment).refundedCents).toBe(9000);
  });
});

function row(over: Partial<OnlineChargeRow> = {}): OnlineChargeRow {
  return {
    id: "c1",
    origin: "TURNERO",
    kind: "FULL",
    status: "PAID",
    practitionerId: "p1",
    bookingId: "src",
    amountCents: 10_000_00,
    concept: null,
    publicToken: null,
    createdAt: new Date("2026-10-20T13:00:00.000Z"),
    expiresAt: new Date("2026-10-27T13:00:00.000Z"),
    mpPaymentId: "123456789",
    mpStatus: "approved",
    mpStatusDetail: "accredited",
    paymentMethodId: "master",
    paymentTypeId: "credit_card",
    installments: 1,
    paidAmountCents: 10_000_00,
    approvedAt: new Date("2026-10-21T02:30:00.000Z"),
    refundedAt: null,
    cancelledAt: null,
    accountKind: "PRACTITIONER",
    practitionerName: "Ana Kine",
    flags: { ...FLAGS0 },
    // 23:30 AR del martes 20/10 = 02:30 UTC del miércoles 21.
    booking: { status: "CANCELLED", scheduledFor: new Date("2026-10-21T02:30:00.000Z") },
    imputedBookingId: null,
    imputedKind: null,
    imputedBooking: null,
    cancelReason: null,
    ...over,
  };
}
const ctx = { appUrl: "https://app.test" };

describe("[CF5-K6] chargeViewOf: imputación", () => {
  it("sin imputar → null; imputado visto desde el cobro → out con el cuándo en hora AR", () => {
    expect(chargeViewOf(row(), ctx).imputation).toBeNull();
    const v = chargeViewOf(
      row({ imputedBookingId: "dst", imputedKind: "DEPOSIT", imputedBooking: { scheduledFor: new Date("2026-10-26T13:00:00.000Z") } }),
      ctx
    );
    expect(v.imputation).toEqual({ direction: "out", bookingId: "dst", whenLabel: "lun 26/10 a las 10:00", kind: "DEPOSIT" });
  });

  it("visto desde el turno destino → in, con el turno de origen (o el link sin turno)", () => {
    const imputed = { imputedBookingId: "dst", imputedKind: "FULL" as const, imputedBooking: { scheduledFor: new Date("2026-10-26T13:00:00.000Z") } };
    expect(chargeViewOf(row(imputed), { ...ctx, perspectiveBookingId: "dst" }).imputation).toEqual({
      direction: "in",
      fromBookingId: "src",
      fromLabel: IMPUTATION_VIEW_COPY.fromBooking("mar 20/10 a las 23:30"),
      kind: "FULL",
    });
    expect(
      chargeViewOf(row({ ...imputed, origin: "LINK", kind: "FREE", bookingId: null, booking: null }), { ...ctx, perspectiveBookingId: "dst" })
        .imputation
    ).toEqual({ direction: "in", fromBookingId: null, fromLabel: IMPUTATION_VIEW_COPY.fromFreeLink, kind: "FULL" });
    // Desde el turno de ORIGEN (el drawer del cancelado): out.
    expect(chargeViewOf(row(imputed), { ...ctx, perspectiveBookingId: "src" }).imputation).toMatchObject({ direction: "out", bookingId: "dst" });
  });
});

describe("[CF5-K6] chargeViewOf: acciones", () => {
  const allowed = { kind: "allowed" as const, stepUp: false };

  it("sin contexto de acciones → ninguna (impute false, refund null)", () => {
    expect(chargeViewOf(row(), ctx).actions).toEqual({ impute: false, refund: null, refundPending: false });
  });

  it("imputar: solo si quien mira puede Y el cobro es imputable (misma regla que imputationBlocker)", () => {
    expect(chargeViewOf(row(), { ...ctx, canImpute: true }).actions?.impute).toBe(true);
    expect(chargeViewOf(row(), { ...ctx, canImpute: false }).actions?.impute).toBe(false);
    // Link FREE sin turno: imputable.
    expect(chargeViewOf(row({ origin: "LINK", kind: "FREE", bookingId: null, booking: null }), { ...ctx, canImpute: true }).actions?.impute).toBe(true);
    // Origen vigente, ya imputado, en disputa, reintegro parcial, no pagado.
    expect(chargeViewOf(row({ booking: { status: "CONFIRMED", scheduledFor: new Date() } }), { ...ctx, canImpute: true }).actions?.impute).toBe(false);
    expect(chargeViewOf(row({ imputedBookingId: "dst", imputedKind: "FULL" }), { ...ctx, canImpute: true }).actions?.impute).toBe(false);
    expect(chargeViewOf(row({ mpStatus: "in_mediation" }), { ...ctx, canImpute: true }).actions?.impute).toBe(false);
    expect(chargeViewOf(row({ flags: { ...FLAGS0, refundedCents: 100 } }), { ...ctx, canImpute: true }).actions?.impute).toBe(false);
    expect(chargeViewOf(row({ status: "ACTIVE" }), { ...ctx, canImpute: true }).actions?.impute).toBe(false);
    // Origen cobrado a mano (si el lector trajo el copago del turno).
    const handPaid = { status: "CANCELLED", scheduledFor: new Date(), paymentStatus: "PAID", copagoPaymentMethod: "CASH", copagoCollectedById: "u1" };
    expect(chargeViewOf(row({ booking: handPaid }), { ...ctx, canImpute: true }).actions?.impute).toBe(false);
    // Turno de origen sin leer (el lector no lo trajo): fail closed.
    expect(chargeViewOf(row({ booking: undefined }), { ...ctx, canImpute: true }).actions?.impute).toBe(false);
  });

  it("reintegrar: el permiso del contexto solo sobre un PAID sin reclamo; reintegro en curso → refundPending", () => {
    expect(chargeViewOf(row(), { ...ctx, refund: allowed }).actions?.refund).toEqual(allowed);
    expect(chargeViewOf(row(), { ...ctx, refund: { kind: "owner-only", owner: "practitioner" } }).actions?.refund).toEqual({
      kind: "owner-only",
      owner: "practitioner",
    });
    expect(chargeViewOf(row({ status: "REFUNDED", refundedAt: new Date() }), { ...ctx, refund: allowed }).actions?.refund).toBeNull();
    expect(chargeViewOf(row({ status: "ACTIVE" }), { ...ctx, refund: allowed }).actions?.refund).toBeNull();
    expect(chargeViewOf(row({ mpStatus: "charged_back" }), { ...ctx, refund: allowed }).actions?.refund).toBeNull();
    const pending = chargeViewOf(row({ flags: { ...FLAGS0, refundState: "requested" } }), { ...ctx, refund: allowed }).actions;
    expect(pending).toEqual({ impute: false, refund: allowed, refundPending: true });
    // Uno que falló se puede reintentar.
    expect(chargeViewOf(row({ flags: { ...FLAGS0, refundState: "failed" } }), { ...ctx, refund: allowed }).actions).toEqual({
      impute: false,
      refund: allowed,
      refundPending: false,
    });
  });

  it("el DTO nunca trae rawPayload ni las banderas crudas", () => {
    const v = chargeViewOf(row({ flags: { ...FLAGS0, refundState: "failed", duplicateRefund: "failed" } }), ctx);
    expect(Object.keys(v)).not.toContain("flags");
    expect(Object.keys(v)).not.toContain("rawPayload");
    expect(Object.keys(v)).not.toContain("booking");
  });
});

describe("[CF5-K6] avisos nuevos", () => {
  it("duplicado reintegrado, reintegro en curso o fallido", () => {
    expect(chargeNoticesOf(row({ flags: { ...FLAGS0, duplicate: true, duplicateRefund: "done" } }))).toEqual(["duplicate", "duplicate-refunded"]);
    expect(chargeNoticesOf(row({ flags: { ...FLAGS0, duplicate: true, duplicateRefund: "pending" } }))).toEqual(["duplicate", "refund-pending"]);
    expect(chargeNoticesOf(row({ flags: { ...FLAGS0, duplicate: true, duplicateRefund: "failed" } }))).toEqual(["duplicate", "refund-failed"]);
    expect(chargeNoticesOf(row({ flags: { ...FLAGS0, refundState: "requested" } }))).toEqual(["refund-pending"]);
    expect(chargeNoticesOf(row({ flags: { ...FLAGS0, refundState: "failed" } }))).toEqual(["refund-failed"]);
    // Ya REFUNDED: el pedido terminó, no hay nada «en curso».
    expect(chargeNoticesOf(row({ status: "REFUNDED", refundedAt: new Date(), flags: { ...FLAGS0, refundState: "requested" } }))).toEqual([]);
  });

  it("reintegro parcial también por attempts[].refundedCents (F4: MP no cambia status_detail)", () => {
    expect(chargeNoticesOf(row({ flags: { ...FLAGS0, refundedCents: 500 } }))).toEqual(["partial-refund"]);
  });

  it("horario bloqueado (por el cobro anulado o la bandera) y fuera de término", () => {
    // Anulado por el bloqueo y pagado igual: «horario bloqueado» en vez del genérico «pagado después de anulado».
    expect(chargeNoticesOf(row({ cancelledAt: new Date(), cancelReason: "slot_blocked" }))).toEqual(["slot-blocked"]);
    expect(chargeNoticesOf(row({ flags: { ...FLAGS0, lapsed: "blocked" } }))).toEqual(["slot-blocked"]);
    expect(chargeNoticesOf(row({ flags: { ...FLAGS0, lapsed: "late" } }))).toEqual(["late-hold"]);
    expect(chargeNoticesOf(row({ flags: { ...FLAGS0, lapsed: "occupied" } }))).toEqual(["late-hold"]);
    // El anulado a mano sigue igual.
    expect(chargeNoticesOf(row({ cancelledAt: new Date(), cancelReason: "manual" }))).toEqual(["late-after-cancel"]);
  });
});
