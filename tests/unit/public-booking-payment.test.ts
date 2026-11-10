import { describe, expect, expectTypeOf, it } from "vitest";
import {
  MIN_ONLINE_CHARGE_CENTS,
  publicOnlineChargeView,
  publicPayRetryStep,
  publicPayRetryUrl,
  publicStatusAmountCents,
  turneroChargeExpiresAt,
  turneroReplayStep,
  type TurneroReplayStep,
} from "@/lib/public-booking-payment";
import type { ChargeStatus } from "@/lib/online-charge-logic";
import type { PublicBookingOnlineCharge, PublicBookingStatus, PublicPayRetryView } from "@/lib/public-booking-types";
import { payMinutesLeft } from "@/lib/booking-capacity";

// TP-0 (H-TP2) y T5 (TP-2c, C-TP8): reglas puras del cobro del turnero (vencimiento, replay, vista pública) y el monto
// de la pantalla de estado del checkout legado. Lo que pasa con el turno y el cobro contra Postgres:
// tests/integration/tp0-turnero-sin-cobro.test.ts y tests/integration/tp2t-turnero-cobro.test.ts.

describe("MIN_ONLINE_CHARGE_CENTS", () => {
  it("[TP-2c] el piso del turnero es el de las reglas de plata ($1)", () => {
    // `decidePublicCheckout`/`isOnlineCheckoutAvailable` (TP-0, cuenta de la plataforma) se borraron en TP-2c: el piso
    // lo decide `decideOnlineCharge` (tests/unit/online-charge-logic.test.ts); el wizard sigue importándolo de acá.
    expect(MIN_ONLINE_CHARGE_CENTS).toBe(100);
  });
});

describe("turneroChargeExpiresAt", () => {
  const createdAt = new Date("2026-10-22T13:00:00.000Z");
  it("[TP-2c][CF4-TPX1] REQUIRED vence al final de la pasarela (alta + 15 min, sin el margen del cupo)", () => {
    const at = turneroChargeExpiresAt({ required: true, createdAt, scheduledFor: new Date("2026-10-30T13:00:00.000Z") });
    expect(at.toISOString()).toBe("2026-10-22T13:15:00.000Z");
  });
  it("[TP-2c] OPTIONAL vence a las 48 h o al empezar el turno, lo que llegue antes", () => {
    expect(
      turneroChargeExpiresAt({ required: false, createdAt, scheduledFor: new Date("2026-10-30T13:00:00.000Z") }).toISOString()
    ).toBe("2026-10-24T13:00:00.000Z");
    expect(
      turneroChargeExpiresAt({ required: false, createdAt, scheduledFor: new Date("2026-10-22T15:00:00.000Z") }).toISOString()
    ).toBe("2026-10-22T15:00:00.000Z");
  });
});

describe("turneroReplayStep", () => {
  const ch = (status: ChargeStatus, hasPreference = true, cancelReason: string | null = null) => ({
    status,
    hasPreference,
    cancelReason,
  });
  it("[TP-2c] tabla del replay (misma key)", () => {
    const table: Array<[Parameters<typeof turneroReplayStep>[0], TurneroReplayStep]> = [
      [{ bookingStatus: "CANCELLED", holdAlive: true, charge: ch("ACTIVE") }, "cancelled"],
      // Sin cobro de T5: TP-0 tal cual.
      [{ bookingStatus: "CONFIRMED", holdAlive: true, charge: null }, "reserved"],
      [{ bookingStatus: "PENDING", holdAlive: true, charge: null }, "promote"],
      // REQUIRED: mismo initPoint; sin preferencia (MP caído) → reintento con el mismo cobro (TP-D29); hold vencido.
      [{ bookingStatus: "PENDING", holdAlive: true, charge: ch("ACTIVE") }, "checkout"],
      [{ bookingStatus: "PENDING", holdAlive: true, charge: ch("ACTIVE", false) }, "open-preference"],
      [{ bookingStatus: "PENDING", holdAlive: false, charge: ch("ACTIVE") }, "hold-expired"],
      [{ bookingStatus: "PENDING", holdAlive: true, charge: ch("AUTHORIZED") }, "payment-in-flight"],
      [{ bookingStatus: "PENDING", holdAlive: false, charge: ch("EXPIRED") }, "hold-expired"],
      [{ bookingStatus: "PENDING", holdAlive: true, charge: ch("CANCELLED", false, "preference_failed") }, "preference-error"],
      [{ bookingStatus: "PENDING", holdAlive: true, charge: ch("PAID") }, "reserved"],
      // OPTIONAL: el turno ya está reservado; el link sigue mientras el cobro está vivo.
      [{ bookingStatus: "CONFIRMED", holdAlive: true, charge: ch("ACTIVE") }, "checkout"],
      [{ bookingStatus: "CONFIRMED", holdAlive: true, charge: ch("ACTIVE", false) }, "open-preference"],
      [{ bookingStatus: "CONFIRMED", holdAlive: true, charge: ch("CANCELLED", false, "preference_failed") }, "reserved-notice"],
      [{ bookingStatus: "CONFIRMED", holdAlive: true, charge: ch("CANCELLED", true, "collected") }, "reserved"],
      [{ bookingStatus: "CONFIRMED", holdAlive: true, charge: ch("EXPIRED") }, "reserved"],
      [{ bookingStatus: "CONFIRMED", holdAlive: true, charge: ch("AUTHORIZED") }, "reserved"],
      [{ bookingStatus: "COMPLETED", holdAlive: true, charge: ch("REFUNDED") }, "reserved"],
    ];
    for (const [input, expected] of table) expect(turneroReplayStep(input), JSON.stringify(input)).toBe(expected);
  });
});

describe("publicOnlineChargeView", () => {
  const paid = {
    mpPaymentId: "1234567890",
    approvedAt: new Date("2026-10-21T02:30:00.000Z"), // 20/10 23:30 AR
    paidAmountCents: 8000,
    paymentMethodId: "visa",
    paymentTypeId: "credit_card",
    installments: 1,
    mpStatus: "approved",
    refundedAt: null,
  };
  it("[TP-2c] FULL pendiente: falta todo el monto (nunca $0) y sin comprobante", () => {
    expect(
      publicOnlineChargeView({ kind: "FULL", status: "ACTIVE", amountCents: 8000, copagoCents: 0, onlineDepositCents: 0, receipt: null })
    ).toEqual({ kind: "FULL", status: "ACTIVE", amountCents: 8000, remainingCents: 8000, receipt: null });
  });
  it("[TP-2c] FULL pagado: no falta nada y el comprobante en hora AR", () => {
    expect(
      publicOnlineChargeView({ kind: "FULL", status: "PAID", amountCents: 8000, copagoCents: 0, onlineDepositCents: 0, receipt: paid })
    ).toEqual({
      kind: "FULL",
      status: "PAID",
      amountCents: 8000,
      remainingCents: 0,
      receipt: { operationId: "1234567890", approvedAtLabel: "20/10/2026, 23:30", methodLabel: expect.any(String) },
    });
  });
  it("[TP-2c] seña: falta el copago menos lo señado; el comprobante solo con PAID", () => {
    const pending = publicOnlineChargeView({
      kind: "DEPOSIT",
      status: "ACTIVE",
      amountCents: 2000,
      copagoCents: 8000,
      onlineDepositCents: 0,
      receipt: { ...paid, mpPaymentId: null, approvedAt: null, paidAmountCents: null },
    });
    expect([pending.remainingCents, pending.receipt]).toEqual([8000, null]);
    const done = publicOnlineChargeView({
      kind: "DEPOSIT",
      status: "PAID",
      amountCents: 2000,
      copagoCents: 8000,
      onlineDepositCents: 2000,
      receipt: { ...paid, paidAmountCents: 2000 },
    });
    expect(done.remainingCents).toBe(6000);
    expect(done.receipt?.operationId).toBe("1234567890");
  });
});

describe("publicStatusAmountCents", () => {
  it("[TP-0] status pendiente muestra expectedAmountCents, no $0", () => {
    // Pendiente: `amountCents` vale 0 hasta que el webhook acredita.
    expect(
      publicStatusAmountCents({ priceCents: 8000, payment: { status: "UNPAID", amountCents: 0, expectedAmountCents: 7500 } })
    ).toBe(7500);
    expect(
      publicStatusAmountCents({ priceCents: 8000, payment: { status: "FAILED", amountCents: 0, expectedAmountCents: 7500 } })
    ).toBe(7500);
    // Fila legada sin el ancla: el precio del servicio.
    expect(
      publicStatusAmountCents({ priceCents: 8000, payment: { status: "UNPAID", amountCents: 0, expectedAmountCents: null } })
    ).toBe(8000);
    // Pagado: lo capturado.
    expect(
      publicStatusAmountCents({ priceCents: 8000, payment: { status: "PAID", amountCents: 7500, expectedAmountCents: 7500 } })
    ).toBe(7500);
    // Sin pago online (reservado): el precio del servicio, lo que se paga en el consultorio.
    expect(publicStatusAmountCents({ priceCents: 8000, payment: null })).toBe(8000);
  });
});

// [CF4-TPX3] E2 (decisión 16 de Martin): «solo deja insistir nuevamente si le queda tiempo pendiente de reserva por la
// pasarela de pago, caso contrario, tiene que volver al menú de selección de hora». Puro, en TZ=UTC.
describe("publicPayRetryStep", () => {
  const createdAt = new Date("2026-11-09T13:00:00.000Z");
  const at = (min: number) => new Date(createdAt.getTime() + min * 60_000);
  const step = (min: number, status: ChargeStatus | null, bookingStatus = "PENDING") =>
    publicPayRetryStep({ bookingStatus, createdAt, charge: status ? { status } : null, now: at(min) });

  it("[CF4-TPX3] dentro de los 15 min con el cobro vivo → reintento con lo que queda", () => {
    expect(step(0, "ACTIVE")).toEqual({ kind: "retry", remainingMs: 15 * 60_000 });
    expect(step(11, "ACTIVE")).toEqual({ kind: "retry", remainingMs: 4 * 60_000 });
    expect(step(15, "ACTIVE")).toEqual({ kind: "retry", remainingMs: 0 });
  });
  it("[CF4-TPX3] vencida la pasarela (aunque el cupo siga retenido por el margen) → sin reintento", () => {
    expect(step(15.01, "ACTIVE")).toEqual({ kind: "expired" });
    expect(step(20, "ACTIVE")).toEqual({ kind: "expired" });
    expect(step(5, "EXPIRED")).toEqual({ kind: "expired" });
    expect(step(5, "CANCELLED")).toEqual({ kind: "expired" });
  });
  it("[CF4-TPX3] pago en proceso → esperar; pagado, confirmado, cancelado o sin cobro → nada que ofrecer", () => {
    expect(step(5, "AUTHORIZED")).toEqual({ kind: "wait" });
    expect(step(5, "PAID")).toEqual({ kind: "none" });
    expect(step(5, "ACTIVE", "CONFIRMED")).toEqual({ kind: "none" });
    expect(step(5, "ACTIVE", "CANCELLED")).toEqual({ kind: "none" });
    expect(step(5, null)).toEqual({ kind: "none" });
  });
  it("[CF4-TPX3] «Te quedan N min»: hacia arriba y nunca 0", () => {
    expect(payMinutesLeft(4 * 60_000)).toBe(4);
    expect(payMinutesLeft(4 * 60_000 + 1)).toBe(5);
    expect(payMinutesLeft(30_000)).toBe(1);
    expect(payMinutesLeft(0)).toBe(1);
  });
});

// ── CF5 (MON-W1, PUBK): el lado del paciente cuando el profesional bloquea el horario mientras paga (D-CF5-9/10) y el
// reintento que pasa por el server (D-CF5-12, F6: «Intentar de nuevo» reusaba el checkoutUrl con un `next/link` que
// prefetcheaba y nunca preguntaba a Mercado Pago). Lo que pasa contra Postgres y MP: tests de PUB ([CF5-PUB*]).
describe("CF5 · horario bloqueado y reintento (PUBK)", () => {
  const ch = (status: ChargeStatus, cancelReason: string | null = null, hasPreference = true) => ({
    status,
    hasPreference,
    cancelReason,
  });

  it("[CF5-PUBK1] replay de un turno anulado por bloqueo → «slot-blocked» (no el «cancelled» genérico)", () => {
    expect(
      turneroReplayStep({ bookingStatus: "CANCELLED", holdAlive: false, charge: ch("CANCELLED", "slot_blocked") })
    ).toBe("slot-blocked");
    // Otro motivo, o sin cobro, sigue siendo el «cancelled» de siempre.
    expect(turneroReplayStep({ bookingStatus: "CANCELLED", holdAlive: false, charge: ch("CANCELLED", "booking_cancelled") })).toBe("cancelled");
    expect(turneroReplayStep({ bookingStatus: "CANCELLED", holdAlive: false, charge: null })).toBe("cancelled");
    // El motivo solo cuenta con el turno ANULADO: un CONFIRMED con un cobro anulado así sigue reservado.
    expect(turneroReplayStep({ bookingStatus: "CONFIRMED", holdAlive: true, charge: ch("CANCELLED", "slot_blocked") })).toBe("reserved");
  });

  it("[CF5-PUBK2] pasos del reintento con el horario bloqueado → «blocked»", () => {
    const createdAt = new Date("2026-11-10T13:00:00.000Z");
    const now = new Date(createdAt.getTime() + 5 * 60_000);
    const step = (bookingStatus: string, status: ChargeStatus | null, cancelReason: string | null, blocked: boolean) =>
      publicPayRetryStep({ bookingStatus, createdAt, now, charge: status ? { status, cancelReason } : null, blocked });
    // Ya anulado por el bloqueo (BLK/EXC): turno CANCELLED, cobro CANCELLED con slot_blocked.
    expect(step("CANCELLED", "CANCELLED", "slot_blocked", false)).toEqual({ kind: "blocked" });
    // Todavía PENDING pero el server vio el bloqueo (`slotBlockedVerdict`): no se reabre, se avisa.
    expect(step("PENDING", "ACTIVE", null, true)).toEqual({ kind: "blocked" });
    // Bloqueado con la pasarela ya cerrada: el motivo concreto le gana a «se terminó el tiempo».
    expect(
      publicPayRetryStep({ bookingStatus: "PENDING", createdAt, now: new Date(createdAt.getTime() + 20 * 60_000), charge: { status: "ACTIVE" }, blocked: true })
    ).toEqual({ kind: "blocked" });
    // AUTHORIZED no se anula (el guard de M18 lo prohíbe, D-CF5-9): se espera al webhook, aunque esté bloqueado.
    expect(step("PENDING", "AUTHORIZED", null, true)).toEqual({ kind: "wait" });
    // Pagado: no hay nada que reintentar (el «Recibimos tu pago, pero…» sale de `blockedByPractitioner`).
    expect(step("CANCELLED", "PAID", null, true)).toEqual({ kind: "none" });
    // Sin bloqueo, lo de CF4 tal cual.
    expect(step("PENDING", "ACTIVE", null, false)).toEqual({ kind: "retry", remainingMs: 10 * 60_000 });
    expect(step("CANCELLED", "CANCELLED", "booking_cancelled", false)).toEqual({ kind: "none" });
    // Compatibilidad: el caller viejo (sin `blocked` ni `cancelReason`) sigue igual.
    expect(publicPayRetryStep({ bookingStatus: "PENDING", createdAt, now, charge: { status: "ACTIVE" } })).toEqual({
      kind: "retry",
      remainingMs: 10 * 60_000,
    });
  });

  it("[CF5-PUBK3] el reintento es un POST a /booking/<id>/pagar, nunca el checkoutUrl de MP", () => {
    expect(publicPayRetryUrl("clx123abc")).toBe("/booking/clx123abc/pagar");
    expect(publicPayRetryUrl("a/b?c")).toBe("/booking/a%2Fb%3Fc/pagar");
    // La vista del reintento admite la variante «blocked» con el link a elegir otro horario.
    const blocked: PublicPayRetryView = { kind: "blocked", bookAgainUrl: "/c/tmp/booking" };
    expect(blocked.kind).toBe("blocked");
  });

  it("[CF5-PUBK4] el estado público lleva `blockedByPractitioner` y nunca `rawPayload`", () => {
    const base = { kind: "FULL" as const, amountCents: 8000, copagoCents: 0, onlineDepositCents: 0, receipt: null };
    // El caller pasa la fila del cobro; si trae `rawPayload` (PUB lo lee para `lapsed`), no tiene que filtrarse.
    const leaky = { ...base, status: "CANCELLED" as const, cancelReason: "slot_blocked", rawPayload: { flags: { lapsed: "blocked" } } };
    const v = publicOnlineChargeView(leaky);
    expect(v.blockedByPractitioner).toBe(true);
    // Pagado DESPUÉS del bloqueo (AUTHORIZED que se aprobó): lo marca el consumer en `flags.lapsed`.
    expect(publicOnlineChargeView({ ...base, status: "PAID", lapse: "blocked" }).blockedByPractitioner).toBe(true);
    // Fuera de término por tiempo u ocupado: no es un bloqueo del profesional.
    expect(publicOnlineChargeView({ ...base, status: "PAID", lapse: "late" }).blockedByPractitioner).toBeUndefined();
    // Solo campos de la lista blanca: nada del payload de MP (pagador, tarjeta, tokens) llega a un endpoint sin auth.
    const allowed = ["kind", "status", "amountCents", "remainingCents", "receipt", "blockedByPractitioner"];
    for (const k of Object.keys(v)) expect(allowed, k).toContain(k);
    expect(JSON.stringify(v)).not.toContain("rawPayload");
    // A nivel tipo (lo chequea `tsc`): ni el cobro ni el estado público tienen `rawPayload`.
    expectTypeOf<PublicBookingOnlineCharge>().not.toHaveProperty("rawPayload");
    expectTypeOf<PublicBookingStatus>().not.toHaveProperty("rawPayload");
  });
});
