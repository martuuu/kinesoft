/**
 * [CF5-ZA1] Un reintegro pedido desde la app que quedó `requested` (la función murió entre el commit y el POST a MP, o
 * MP lo aceptó y se perdió el webhook con el consumidor en 503) se puede volver a pedir pasados 15 min, con la MISMA
 * clave. Antes `refundBlocker` devolvía `refund-pending` para siempre: sin botón «Reintegrar», la imputación trabada y
 * ningún proceso que lo destrabara (revisor ZA, `wip-20/cf5-za.md`). La imputación sigue bloqueada: la plata pudo
 * haber vuelto. Símbolo real (`refundBlocker`, `chargeFlagsOf`, `chargeViewOf`), sin mocks.
 */
import { describe, expect, it } from "vitest";
import {
  imputationBlocker,
  refundBlocker,
  refundRequestStale,
  REFUND_REQUEST_STALE_MS,
} from "@/lib/online-charge-imputation-logic";
import { chargeFlagsOf, chargeViewOf, type OnlineChargeRow } from "@/lib/online-charges-view";

const NOW = new Date("2026-11-10T15:00:00.000Z");
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();

describe("[CF5-ZA1] refundBlocker con un pedido `requested` viejo", () => {
  it("15 min es el umbral", () => {
    expect(REFUND_REQUEST_STALE_MS).toBe(15 * 60_000);
  });

  it("de hace 20 min → se puede reintentar; de hace 5 (o justo 15) → sigue en curso", () => {
    const base = { status: "PAID", mpStatus: "approved", refundState: "requested" } as const;
    expect(refundBlocker({ ...base, requestedAt: ago(20), now: NOW })).toBeNull();
    expect(refundBlocker({ ...base, requestedAt: ago(5), now: NOW })).toBe("refund-pending");
    expect(refundBlocker({ ...base, requestedAt: ago(15), now: NOW })).toBe("refund-pending");
  });

  it("fail closed: sin reloj, sin fecha o con una fecha ilegible sigue en curso", () => {
    const base = { status: "PAID", mpStatus: "approved", refundState: "requested" } as const;
    expect(refundBlocker(base)).toBe("refund-pending");
    expect(refundBlocker({ ...base, requestedAt: ago(60) })).toBe("refund-pending");
    expect(refundBlocker({ ...base, requestedAt: null, now: NOW })).toBe("refund-pending");
    expect(refundBlocker({ ...base, requestedAt: "ayer", now: NOW })).toBe("refund-pending");
    expect(refundRequestStale(undefined, NOW)).toBe(false);
  });

  it("lo viejo no saltea los otros bloqueos: disputa, ya reintegrado, no pagado", () => {
    expect(refundBlocker({ status: "PAID", mpStatus: "in_mediation", refundState: "requested", requestedAt: ago(60), now: NOW })).toBe("disputed");
    expect(refundBlocker({ status: "REFUNDED", mpStatus: "refunded", refundState: "requested", requestedAt: ago(60), now: NOW })).toBe("already-refunded");
  });

  it("la imputación sigue bloqueada aunque el pedido sea viejo (la plata pudo haber vuelto)", () => {
    expect(
      imputationBlocker({
        status: "PAID",
        imputedBookingId: null,
        source: null,
        mpStatus: "approved",
        refundedCents: 0,
        refundState: "requested",
        portalRefundOpen: false,
        programId: null,
      })
    ).toBe("refund-pending");
  });
});

describe("[CF5-ZA1] chargeFlagsOf y la vista", () => {
  it("chargeFlagsOf expone `refundRequestedAt` solo si es una fecha legible", () => {
    expect(chargeFlagsOf({ refund: { state: "requested", key: "k", requestedAt: ago(20) } }).refundRequestedAt).toBe(ago(20));
    expect(chargeFlagsOf({ refund: { state: "requested", key: "k", requestedAt: "x" } }).refundRequestedAt).toBeNull();
    expect(chargeFlagsOf({ refund: { state: "requested", key: "k", requestedAt: 123 } }).refundRequestedAt).toBeNull();
    expect(chargeFlagsOf({}).refundRequestedAt).toBeNull();
  });

  const row = (requestedAt: string): OnlineChargeRow => ({
    id: "oc1",
    origin: "LINK",
    kind: "FREE",
    status: "PAID",
    practitionerId: "p1",
    bookingId: null,
    amountCents: 10_000,
    concept: null,
    publicToken: null,
    createdAt: new Date("2026-11-01T12:00:00Z"),
    expiresAt: new Date("2026-11-02T12:00:00Z"),
    mpPaymentId: "111",
    mpStatus: "approved",
    mpStatusDetail: "accredited",
    paymentMethodId: "visa",
    paymentTypeId: "credit_card",
    installments: 1,
    paidAmountCents: 10_000,
    approvedAt: new Date("2026-11-01T12:05:00Z"),
    refundedAt: null,
    cancelledAt: null,
    accountKind: "PRACTITIONER",
    practitionerName: "Pro",
    flags: chargeFlagsOf({ refund: { state: "requested", key: "kinesoft-refund-oc1", requestedAt } }),
    imputedBookingId: null,
    imputedKind: null,
    booking: null,
  });
  const allowed = { kind: "allowed" as const, stepUp: false };
  const ctx = { appUrl: "https://app.test", refund: allowed, canImpute: true, now: NOW };

  it("viejo → vuelve «Reintegrar» (refundPending false), sin imputar, y el aviso «en curso» se mantiene", () => {
    const v = chargeViewOf(row(ago(20)), ctx);
    expect(v.actions).toEqual({ impute: false, refund: allowed, refundPending: false });
    expect(v.notices).toContain("refund-pending");
  });

  it("reciente → sigue «en curso»", () => {
    expect(chargeViewOf(row(ago(5)), ctx).actions).toEqual({ impute: false, refund: allowed, refundPending: true });
  });
});
