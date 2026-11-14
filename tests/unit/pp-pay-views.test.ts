/**
 * [PP-PAY] Cobros (staff): de dónde vino el cobro (C-PP-M1 «Link de pago · desde el portal», C-PP-M5 «Pago del plan»).
 * Puro: `chargeSourceOf` (server) + `cobroRowView` (client-safe). Corre en TZ=UTC y AR (no hay fechas que dependan).
 */
import { describe, it, expect } from "vitest";
import { chargeSourceOf, chargeViewOf, type OnlineChargeRow } from "@/lib/online-charges-view";
import { CHARGE_SOURCE_LABEL, cobroRowView } from "@/lib/cobros-view";
import { PORTAL_PAY_COPY, portalBookingIdempotencyKey } from "@/lib/portal-payments-logic";
import { PLAN_CHARGE_CONCEPT, planPaymentIdempotencyKey } from "@/lib/plan-payment-logic";

const UUID = "0f8fad5b-d9cb-469f-a165-70867728950e";

function row(o: Partial<OnlineChargeRow> = {}): OnlineChargeRow {
  return {
    id: "c1",
    origin: "LINK",
    kind: "FULL",
    status: "ACTIVE",
    practitionerId: "p1",
    bookingId: "b1",
    amountCents: 1_000_00,
    concept: "Saldo del turno del lun 09/11 10:30",
    publicToken: "A".repeat(22),
    createdAt: new Date("2026-11-09T12:00:00Z"),
    expiresAt: new Date("2026-11-10T12:00:00Z"),
    mpPaymentId: null,
    mpStatus: null,
    mpStatusDetail: null,
    paymentMethodId: null,
    paymentTypeId: null,
    installments: null,
    paidAmountCents: null,
    approvedAt: null,
    refundedAt: null,
    cancelledAt: null,
    accountKind: "PRACTITIONER",
    practitionerName: "Ana",
    flags: { duplicate: false, amountMismatch: false, lapsed: null, duplicateRefund: null, refundState: null, refundRequestedAt: null, refundedCents: 0, portalRefundOpen: false },
    ...o,
  };
}

describe("[PP-PAY] origen del cobro en Cobros", () => {
  it("[PP-PAY-V1] la etiqueta «desde el portal» es la de K-PAY (copia client-safe, sin divergir)", () => {
    expect(CHARGE_SOURCE_LABEL.portal).toBe(PORTAL_PAY_COPY.fromPortal);
  });

  it("[PP-PAY-V2] key `portal:` del turno → portal; `link:` → link; turnero → turnero; sin key (lector viejo) → link", () => {
    expect(chargeSourceOf({ origin: "LINK", idempotencyKey: portalBookingIdempotencyKey("b1", "REST", UUID) })).toBe("portal");
    expect(chargeSourceOf({ origin: "LINK", idempotencyKey: `link:${UUID}` })).toBe("link");
    expect(chargeSourceOf({ origin: "TURNERO", idempotencyKey: "turnero:b1" })).toBe("turnero");
    expect(chargeSourceOf({ origin: "LINK" })).toBe("link");
    // Una key que solo EMPIEZA con `portal:` pero no tiene la forma no cuenta (la misma regla que el webhook, M2).
    expect(chargeSourceOf({ origin: "LINK", idempotencyKey: "portal:b1:REST:no-uuid" })).toBe("link");
  });

  it("[PP-PAY-V3] pago del plan: del staff → «Pago del plan»; del portal → «Pago del plan · desde el portal»", () => {
    expect(chargeSourceOf({ origin: "LINK", programId: "prog1", idempotencyKey: planPaymentIdempotencyKey("staff", "prog1", UUID) })).toBe("plan");
    expect(chargeSourceOf({ origin: "LINK", programId: "prog1", idempotencyKey: planPaymentIdempotencyKey("portal", "prog1", UUID) })).toBe("plan-portal");
  });

  it("[PP-PAY-V4] la fila de /cobros pinta el origen y no deja salir la key ni el programId", () => {
    const v = chargeViewOf(row({ idempotencyKey: portalBookingIdempotencyKey("b1", "REST", UUID) }), { appUrl: "https://app.test" });
    expect(v.source).toBe("portal");
    expect(JSON.stringify(v)).not.toContain(UUID);
    expect(cobroRowView(v).originLabel).toBe("Link de pago · desde el portal");

    const plan = chargeViewOf(
      row({ kind: "FREE", bookingId: null, concept: PLAN_CHARGE_CONCEPT, programId: "prog1", idempotencyKey: planPaymentIdempotencyKey("portal", "prog1", UUID) }),
      { appUrl: "https://app.test" }
    );
    const r = cobroRowView(plan);
    expect(r).toMatchObject({ title: PLAN_CHARGE_CONCEPT, originLabel: "Pago del plan · desde el portal", kindLabel: "Del plan" });
    expect(JSON.stringify(plan)).not.toContain("prog1");
  });

  it("[PP-PAY-V5] una vista sin `source` (fixture o superficie previa a PP) sale como antes", () => {
    const v = chargeViewOf(row(), { appUrl: "https://app.test" });
    const { source: _s, ...old } = v;
    expect(cobroRowView(old).originLabel).toBe("Link de pago");
    expect(cobroRowView({ ...old, origin: "TURNERO", concept: null, kind: "DEPOSIT" }).originLabel).toBe("Turnero");
  });

  // BC3 (integrador W3, handoff «AUS-U4 → integrador / ZF1»): el link de un cargo por ausencia tiene rótulo propio.
  it("[PP-PAY-V6] link con `feeId` (staff `fee:` o portal `portal:fee:`) → «Cargo por ausencia», «Cargo del turno» (ZB-14)", () => {
    expect(chargeSourceOf({ origin: "LINK", feeId: "fee1", idempotencyKey: "fee:fee1:auto" })).toBe("fee");
    expect(chargeSourceOf({ origin: "LINK", feeId: "fee1", idempotencyKey: `portal:fee:fee1:${UUID}` })).toBe("fee");
    expect(chargeSourceOf({ origin: "LINK", feeId: null, idempotencyKey: `link:${UUID}` })).toBe("link");
    expect(CHARGE_SOURCE_LABEL.fee).toBe("Cargo por ausencia");
    const v = chargeViewOf(row({ kind: "FREE", bookingId: null, feeId: "fee1", idempotencyKey: "fee:fee1:auto" }), { appUrl: "https://app.test" });
    expect(v.source).toBe("fee");
    expect(cobroRowView(v)).toMatchObject({ originLabel: "Cargo por ausencia", kindLabel: "Cargo del turno" });
  });
});
