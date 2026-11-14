/**
 * [AUS-MP4k..AUS-MP8k] · BC3 (AUS-MP, W2): la parte pura de «fee-applied» (C-AUS2) y del link del cargo (C-AUS8) en las reglas
 * de imputar y reintegrar (`lib/online-charge-imputation-logic.ts`) y en la vista de Cobros (`lib/online-charges-view.ts`).
 * Símbolos reales, sin mocks. La integración (`tests/integration/aus-mp.test.ts`, `[AUS-MP1..9]`) prueba lo mismo contra
 * Postgres bajo lock; esto fija la precedencia, el copy y que la vista no ofrezca lo que el server y la base rechazan.
 */
import { describe, expect, it } from "vitest";
import {
  FEE_APPLIED_COPY,
  FEE_LINK_NOT_IMPUTABLE_COPY,
  imputationBlocker,
  imputationBlockerCopy,
  refundBlocker,
  refundBlockerCopy,
  type ImputationSourceFacts,
} from "@/lib/online-charge-imputation-logic";
import { BOOKING_FEE_COPY } from "@/lib/booking-fees-types";
import { chargeViewOf, type OnlineChargeRow } from "@/lib/online-charges-view";

const src = (over: Partial<ImputationSourceFacts> = {}): ImputationSourceFacts => ({
  status: "PAID",
  imputedBookingId: null,
  source: { status: "NO_SHOW", paymentStatus: "UNPAID", copagoPaymentMethod: null, copagoCollectedById: null },
  mpStatus: "approved",
  refundedCents: 0,
  refundState: null,
  portalRefundOpen: false,
  programId: null,
  ...over,
});

describe("[AUS-MP4k] imputationBlocker: fee-applied y link del cargo", () => {
  it("la seña que consume un cargo vivo no se imputa (`fee-applied`); sin cargo vivo, sí", () => {
    expect(imputationBlocker(src({ feeApplied: true }))).toBe("fee-applied");
    expect(imputationBlocker(src({ feeApplied: false }))).toBeNull();
    // Sin el dato (lectores de antes de BC3): como antes. La base (guard de M33) es la red.
    expect(imputationBlocker(src())).toBeNull();
  });

  it("precedencia: lo que hay que resolver antes (no pagado, ya imputado, turno vivo, cobrado a mano) gana a `fee-applied`", () => {
    expect(imputationBlocker(src({ feeApplied: true, status: "ACTIVE" }))).toBe("not-paid");
    expect(imputationBlocker(src({ feeApplied: true, imputedBookingId: "b9" }))).toBe("already-imputed");
    expect(imputationBlocker(src({ feeApplied: true, source: { status: "CONFIRMED", paymentStatus: "UNPAID", copagoPaymentMethod: null, copagoCollectedById: null } }))).toBe(
      "source-live"
    );
    // `fee-applied` gana a reclamo, parcial y reintegro en curso (perdonar el cargo es lo primero que destraba).
    expect(imputationBlocker(src({ feeApplied: true, mpStatus: "in_mediation" }))).toBe("fee-applied");
    expect(imputationBlocker(src({ feeApplied: true, refundedCents: 100 }))).toBe("fee-applied");
  });

  it("el link de un cargo (`feeId`) nunca se imputa (CHECK `OnlineCharge_fee_shape_check`): `fee-link`, antes que todo salvo el plan", () => {
    expect(imputationBlocker(src({ source: null, feeLink: true }))).toBe("fee-link");
    expect(imputationBlocker(src({ source: null, feeLink: true, status: "ACTIVE" }))).toBe("fee-link");
    expect(imputationBlocker(src({ source: null, feeLink: true, programId: "p1" }))).toBe("plan-charge");
    expect(imputationBlocker(src({ source: null, feeLink: false }))).toBeNull();
  });

  it("copy: `fee-applied` dice «cargo» y es el mismo texto que `BOOKING_FEE_COPY.feeApplied` (copiado, no importado)", () => {
    expect(FEE_APPLIED_COPY).toBe(BOOKING_FEE_COPY.feeApplied);
    expect(imputationBlockerCopy("fee-applied")).toBe(FEE_APPLIED_COPY);
    expect(imputationBlockerCopy("fee-link")).toBe(FEE_LINK_NOT_IMPUTABLE_COPY);
    expect(FEE_LINK_NOT_IMPUTABLE_COPY).toMatch(/cargo/i);
  });
});

describe("[AUS-MP5k] refundBlocker: fee-applied", () => {
  const base = { status: "PAID" as const, mpStatus: "approved", refundState: null };
  it("la seña que consume un cargo vivo no se reintegra; sin el dato, como antes", () => {
    expect(refundBlocker({ ...base, feeApplied: true })).toBe("fee-applied");
    expect(refundBlocker({ ...base, feeApplied: false })).toBeNull();
    expect(refundBlocker(base)).toBeNull();
  });
  it("precedencia: ya reintegrado / no pagado ganan; `fee-applied` gana a reclamo y a reintegro en curso", () => {
    expect(refundBlocker({ ...base, status: "REFUNDED", feeApplied: true })).toBe("already-refunded");
    expect(refundBlocker({ ...base, status: "ACTIVE", feeApplied: true })).toBe("not-paid");
    expect(refundBlocker({ ...base, mpStatus: "in_mediation", feeApplied: true })).toBe("fee-applied");
    expect(refundBlocker({ ...base, refundState: "requested", feeApplied: true })).toBe("fee-applied");
  });
  it("copy con «cargo»", () => {
    expect(refundBlockerCopy("fee-applied")).toBe(FEE_APPLIED_COPY);
    expect(refundBlockerCopy("fee-applied")).toMatch(/cargo/i);
  });
});

describe("[AUS-MP8k] Cobros: el link del cargo (concepto sin PHI, no imputable, reintegrable)", () => {
  const row = (over: Partial<OnlineChargeRow> = {}): OnlineChargeRow => ({
    id: "c1",
    origin: "LINK",
    kind: "FREE",
    status: "PAID",
    practitionerId: "p1",
    bookingId: null,
    amountCents: 500000,
    concept: "Cargo por ausencia del turno del lun 10/11 10:30",
    publicToken: null,
    createdAt: new Date("2026-11-10T13:00:00Z"),
    expiresAt: new Date("2026-11-17T13:00:00Z"),
    mpPaymentId: "123",
    mpStatus: "approved",
    mpStatusDetail: "accredited",
    paymentMethodId: "visa",
    paymentTypeId: "credit_card",
    installments: 1,
    paidAmountCents: 500000,
    approvedAt: new Date("2026-11-10T14:00:00Z"),
    refundedAt: null,
    cancelledAt: null,
    accountKind: "CLINIC",
    practitionerName: "Dra. X",
    flags: { duplicate: false, amountMismatch: false, lapsed: null, duplicateRefund: null, refundState: null, refundRequestedAt: null, refundedCents: 0, portalRefundOpen: false },
    imputedBookingId: null,
    imputedKind: null,
    cancelReason: null,
    idempotencyKey: "fee:f1:auto",
    programId: null,
    booking: null,
    imputedBooking: null,
    feeId: "f1",
    ...over,
  });
  const ctx = { appUrl: "https://x.test", canManage: true, canImpute: true, refund: { kind: "allowed", stepUp: false } as const };

  it("el link del cargo pagado: concepto tal cual (sin servicio ni profesional), sin «Imputar», con «Reintegrar»", () => {
    const v = chargeViewOf(row(), ctx);
    expect(v.concept).toBe("Cargo por ausencia del turno del lun 10/11 10:30");
    expect(v.actions?.impute).toBe(false);
    expect(v.actions?.refund).toEqual({ kind: "allowed", stepUp: false });
  });

  it("control: un link FREE común pagado sí se ofrece imputar", () => {
    expect(chargeViewOf(row({ feeId: null, idempotencyKey: "link:x" }), ctx).actions?.impute).toBe(true);
  });
});
