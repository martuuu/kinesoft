/**
 * [PP-K-SELF] Autogestión del turno en el portal: `decideCancelMode` (R4, decisión 2, C-PP-M2, C-PP-M4),
 * `decideReschedule` (C-PP-M3, D-PP-5), bordes de ventana y copy (D-PP-25: nunca «reembolso»).
 *
 * Se corre con TZ=UTC y con TZ=America/Argentina/Buenos_Aires: la lógica es aritmética de instantes (no depende del
 * host) y las etiquetas de fecha salen de `lib/datetime-ar.ts`. Los casos de las 22:30 AR (01:30 UTC del día
 * siguiente) son los que rompía un `getDay`/`getDate` del host.
 */
import { describe, expect, it } from "vitest";
import {
  PORTAL_RESCHEDULE_MAX,
  buildSelfServiceState,
  chargeRefundCents,
  decideCancelMode,
  decideReschedule,
  isWithinWindow,
  portalRefundCents,
  rescheduledOutsideCancelWindow,
  windowDeadline,
} from "@/lib/portal-self-service-logic";
import * as COPY from "@/lib/portal-self-service-copy";
import {
  SELF_SERVICE_COPY,
  cancelContactNote,
  cancelSheetBody,
  momentLabel,
  notifiedNote,
  notifySheetBody,
  paidTravelsNote,
  refundTimeline,
  refundTitle,
  rescheduleContactNote,
  rescheduleDoneLead,
  rescheduleRemainingHint,
  selfServiceNotes,
  windowDuration,
} from "@/lib/portal-self-service-copy";
import type {
  CancelBlockReason,
  CancelDecision,
  CancelModeInput,
  RescheduleInput,
  SelfServiceChargeInput,
} from "@/lib/portal-self-service-types";

const MIN = 60_000;
const ar = (local: string) => new Date(`${local}-03:00`);

// Jueves 12-nov-2026 10:30 AR. Plazo de cancelar 24 h → miércoles 11 10:30 AR; reprogramar 12 h → miércoles 11 22:30.
const SCHED = ar("2026-11-12T10:30:00");
const CANCEL_BORDER = ar("2026-11-11T10:30:00");
const RESCHED_BORDER = ar("2026-11-11T22:30:00");
const EARLY = ar("2026-11-09T09:00:00");

function charge(over: Partial<SelfServiceChargeInput> = {}): SelfServiceChargeInput {
  return {
    id: "ch1",
    kind: "DEPOSIT",
    status: "PAID",
    amountCents: 600_000,
    paidAmountCents: 600_000,
    mpStatus: "approved",
    refundState: null,
    refundRequestedAt: null,
    refundedCents: 0,
    accountStatus: "ACTIVE",
    ...over,
  };
}

function cancelIn(over: Partial<CancelModeInput> = {}, money: Partial<CancelModeInput["money"]> = {}): CancelModeInput {
  return {
    status: "CONFIRMED",
    scheduledFor: SCHED,
    now: EARLY,
    cancelMinMinutes: 1440,
    isPlanBooking: false,
    attendingAt: null,
    rescheduledOutsideCancelWindow: false,
    patientCancelRequestedAt: null,
    patientReplyFor: null,
    // BC3 C-AUS4 (AUS-PORT): sin pérdida calculada, la rama tardía es `whatsapp` (sin botón, nada escrito).
    latePenalty: null,
    clinicContact: null,
    ...over,
    money: {
      copagoStatus: "UNPAID",
      copagoPaymentMethod: null,
      copagoCollectedById: null,
      insurerPaidAt: null,
      legacyPayment: null,
      charges: [],
      mpEnabled: true,
      ...money,
    },
  };
}

function reschedIn(over: Partial<RescheduleInput> = {}): RescheduleInput {
  return {
    status: "CONFIRMED",
    scheduledFor: SCHED,
    now: EARLY,
    rescheduleMinMinutes: 720,
    reschedulesUsed: 0,
    attendingAt: null,
    ...over,
  };
}

describe("[PP-K-SELF] ventanas", () => {
  it("[PP-KSELF1] borde exacto, un minuto antes y un minuto después (cancelar 24 h y reprogramar 12 h)", () => {
    expect(windowDeadline(SCHED, 1440).toISOString()).toBe(CANCEL_BORDER.toISOString());
    expect(windowDeadline(SCHED, 720).toISOString()).toBe(RESCHED_BORDER.toISOString());

    expect(isWithinWindow(SCHED, CANCEL_BORDER, 1440)).toBe(true); // justo en el borde: entra (≥)
    expect(isWithinWindow(SCHED, new Date(CANCEL_BORDER.getTime() - MIN), 1440)).toBe(true);
    expect(isWithinWindow(SCHED, new Date(CANCEL_BORDER.getTime() + MIN), 1440)).toBe(false);
    // Un ms después del borde ya no entra (no se redondea a minutos).
    expect(isWithinWindow(SCHED, new Date(CANCEL_BORDER.getTime() + 1), 1440)).toBe(false);

    expect(isWithinWindow(SCHED, RESCHED_BORDER, 720)).toBe(true);
    expect(isWithinWindow(SCHED, new Date(RESCHED_BORDER.getTime() - MIN), 720)).toBe(true);
    expect(isWithinWindow(SCHED, new Date(RESCHED_BORDER.getTime() + MIN), 720)).toBe(false);
  });

  it("[PP-KSELF2] el mismo instante escrito en UTC y en AR da el mismo resultado (sin depender del TZ del host)", () => {
    const schedUtc = new Date("2026-11-13T01:30:00Z"); // jueves 12 22:30 AR
    const schedAr = ar("2026-11-12T22:30:00");
    expect(schedUtc.getTime()).toBe(schedAr.getTime());
    const borderUtc = new Date("2026-11-12T01:30:00Z"); // miércoles 11 22:30 AR (en UTC ya es jueves)
    expect(windowDeadline(schedAr, 1440).getTime()).toBe(borderUtc.getTime());
    for (const [now, ok] of [
      [borderUtc, true],
      [new Date(borderUtc.getTime() - MIN), true],
      [new Date(borderUtc.getTime() + MIN), false],
    ] as const) {
      expect(isWithinWindow(schedUtc, now, 1440)).toBe(ok);
      // BC3 C-AUS4: tarde sin pérdida = `whatsapp` (antes `notify`, que quedó solo para los turnos de plan).
      expect(decideCancelMode(cancelIn({ scheduledFor: schedUtc, now })).mode).toBe(ok ? "cancel" : "whatsapp");
      expect(decideReschedule(reschedIn({ scheduledFor: schedAr, now, rescheduleMinMinutes: 1440 })).kind).toBe(
        ok ? "allowed" : "contact",
      );
    }
  });

  it("[PP-KSELF3] plazo 0 = hasta el horario del turno; plazos inválidos = apagado (fail-closed)", () => {
    expect(isWithinWindow(SCHED, new Date(SCHED.getTime() - 1), 0)).toBe(true);
    expect(decideCancelMode(cancelIn({ cancelMinMinutes: 0, now: new Date(SCHED.getTime() - MIN) })).mode).toBe("cancel");
    for (const bad of [-1, 1.5, Number.NaN, 20_161, Number.POSITIVE_INFINITY]) {
      expect(decideCancelMode(cancelIn({ cancelMinMinutes: bad }))).toEqual({
        mode: "contact",
        reason: "window-off",
        blockers: [],
      });
      expect(decideReschedule(reschedIn({ rescheduleMinMinutes: bad }))).toEqual({
        kind: "contact",
        reason: "window-off",
      });
    }
    expect(decideCancelMode(cancelIn({ cancelMinMinutes: 20_160, now: ar("2026-10-01T00:00:00") })).mode).toBe("cancel");
  });
});

describe("[PP-K-SELF] decideCancelMode", () => {
  it("[PP-KSELF4] estados sin autogestión y turno que ya empezó", () => {
    for (const status of ["CANCELLED", "COMPLETED", "NO_SHOW"] as const) {
      expect(decideCancelMode(cancelIn({ status }))).toEqual({ mode: null, reason: "not-active" });
    }
    expect(decideCancelMode(cancelIn({ now: SCHED }))).toEqual({ mode: null, reason: "past" });
    expect(decideCancelMode(cancelIn({ now: new Date(SCHED.getTime() + MIN), isPlanBooking: true }))).toEqual({
      mode: null,
      reason: "past",
    });
    // PENDING (reserva esperando el pago o sin confirmar) → al consultorio, nunca cancelar/reintegrar solo.
    expect(decideCancelMode(cancelIn({ status: "PENDING" }, { charges: [charge()] }))).toEqual({
      mode: "contact",
      reason: "not-confirmed",
      blockers: [],
    });
  });

  it("[PP-KSELF5] ventana NULL → contact (R10/E9), también en un turno de plan", () => {
    expect(decideCancelMode(cancelIn({ cancelMinMinutes: null }))).toEqual({
      mode: "contact",
      reason: "window-off",
      blockers: [],
    });
    expect(decideCancelMode(cancelIn({ cancelMinMinutes: null, isPlanBooking: true })).mode).toBe("contact");
    expect(decideCancelMode(cancelIn({ cancelMinMinutes: null }, { charges: [charge()] })).mode).toBe("contact");
  });

  it("[PP-KSELF6] turno de plan → notify, dentro y fuera del plazo, aunque tenga plata (decisión 7)", () => {
    const inside = decideCancelMode(cancelIn({ isPlanBooking: true }, { charges: [charge()] }));
    expect(inside).toEqual({ mode: "notify", reason: "plan-booking", alreadyNotified: false, notifiedAtIso: null });
    const outside = decideCancelMode(cancelIn({ isPlanBooking: true, now: new Date(CANCEL_BORDER.getTime() + MIN) }));
    expect(outside.mode).toBe("notify");
    expect(outside.reason).toBe("plan-booking");
  });

  it("[PP-KSELF7] fuera del plazo → nunca reintegra aunque haya seña pagada (BC3 C-AUS4: `whatsapp` o `forfeit`, ya no `notify`)", () => {
    const d = decideCancelMode(cancelIn({ now: new Date(CANCEL_BORDER.getTime() + MIN) }, { charges: [charge()] }));
    expect(d).toMatchObject({ mode: "whatsapp", reason: "late", rescheduledLate: false, alreadyNotified: false, notifiedAtIso: null });
  });

  it("[PP-KSELF8] ya avisó para ESTE horario; un aviso de otro horario (turno movido) no cuenta", () => {
    const at = ar("2026-11-11T09:41:00");
    const now = new Date(CANCEL_BORDER.getTime() + 10 * MIN);
    const same = decideCancelMode(cancelIn({ now, patientCancelRequestedAt: at, patientReplyFor: SCHED }));
    // BC3 C-AUS4: el suelto tarde es `whatsapp`; «ya avisó» viaja igual que en `notify`.
    expect(same).toMatchObject({
      mode: "whatsapp",
      reason: "late",
      alreadyNotified: true,
      notifiedAtIso: at.toISOString(),
    });
    const moved = decideCancelMode(
      cancelIn({ now, patientCancelRequestedAt: at, patientReplyFor: ar("2026-11-10T10:30:00") }),
    );
    expect(moved).toMatchObject({ mode: "whatsapp", alreadyNotified: false, notifiedAtIso: null });
    const noReplyFor = decideCancelMode(cancelIn({ now, patientCancelRequestedAt: at, patientReplyFor: null }));
    expect(noReplyFor).toMatchObject({ alreadyNotified: false });
  });

  it("[PP-KSELF9] en plazo sin plata → cancel (links ACTIVE, cobros vencidos, anulados o ya reintegrados no cuentan)", () => {
    const deadlineIso = CANCEL_BORDER.toISOString();
    expect(decideCancelMode(cancelIn())).toEqual({ mode: "cancel", reason: "in-window", deadlineIso });
    for (const status of ["ACTIVE", "EXPIRED", "CANCELLED", "REFUNDED"] as const) {
      expect(decideCancelMode(cancelIn({}, { charges: [charge({ status })] }))).toEqual({
        mode: "cancel",
        reason: "in-window",
        deadlineIso,
      });
    }
    // Sin plata no hace falta Mercado Pago: con MP apagado o la cuenta caída igual se cancela.
    expect(decideCancelMode(cancelIn({}, { mpEnabled: false })).mode).toBe("cancel");
    expect(
      decideCancelMode(cancelIn({}, { charges: [charge({ status: "EXPIRED", accountStatus: "DISCONNECTED" })] })).mode,
    ).toBe("cancel");
  });

  it("[PP-KSELF10] en plazo con seña PAID por Mercado Pago y cuenta ACTIVE → refund con el monto EXACTO (R5)", () => {
    const d = decideCancelMode(cancelIn({}, { charges: [charge({ amountCents: 600_000, paidAmountCents: 612_345 })] }));
    expect(d).toEqual({
      mode: "refund",
      reason: "in-window",
      refundCents: 612_345,
      refundSubject: "deposit",
      deadlineIso: CANCEL_BORDER.toISOString(),
    });
    // Dos cobros efectivos (una seña + un pago libre imputado a este turno, decisión 37) → se suman los dos.
    const two = decideCancelMode(
      cancelIn({}, {
        charges: [
          charge({ id: "a", paidAmountCents: null, amountCents: 300_000 }),
          charge({ id: "b", kind: "FREE", amountCents: 250_050, paidAmountCents: 250_050 }),
          charge({ id: "c", status: "EXPIRED", amountCents: 999_900, paidAmountCents: null }),
        ],
      }),
    );
    expect(two).toMatchObject({ mode: "refund", refundCents: 550_050, refundSubject: "payment" });
  });

  it("[PP-KSELF11] el copago pagado por un FULL de Mercado Pago no es «cobrado a mano»", () => {
    const full = charge({ kind: "FULL", amountCents: 1_250_000, paidAmountCents: 1_250_000 });
    const viaMp = { copagoStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO", copagoCollectedById: null } as const;
    expect(decideCancelMode(cancelIn({}, { ...viaMp, charges: [full] }))).toMatchObject({
      mode: "refund",
      refundCents: 1_250_000,
      refundSubject: "payment",
    });
    // FULL ya reintegrado por el consultorio: el copago quedó REFUNDED por MP y no hay plata → se cancela.
    expect(
      decideCancelMode(
        cancelIn({}, { ...viaMp, copagoStatus: "REFUNDED", charges: [{ ...full, status: "REFUNDED" }] }),
      ).mode,
    ).toBe("cancel");
  });

  // Bajo del revisor de W2: un reintegro PARCIAL hecho en Mercado Pago (F4: llega como `approved` sin transición) deja
  // el cobro PAID por menos de lo que dice. El reintegro automático es TOTAL con la misma clave: MP lo rechazaría o
  // devolvería de más. Lo resuelve el consultorio.
  it("[PP-W2F3] un cobro con reintegro parcial (refundedCents > 0) → contact con `partial-refund`", () => {
    const d = decideCancelMode(cancelIn({}, { charges: [charge({ refundedCents: 1 })] }));
    // Basura en el número: no es «sin reintegro» (fail closed).
    expect(decideCancelMode(cancelIn({}, { charges: [charge({ refundedCents: Number.NaN })] }))).toMatchObject({ blockers: ["partial-refund"] });
    expect(d).toEqual({ mode: "contact", reason: "blocked", blockers: ["partial-refund"] });
    expect(cancelContactNote({ mode: "contact", reason: "blocked", blockers: ["partial-refund"] })).toMatch(
      /^Ya te devolvimos una parte de este pago\. Para cancelarlo, escribile al consultorio\.$/,
    );
  });

  it("[PP-KSELF12] cada bloqueo fail-closed de C-PP-M2 → contact con su motivo", () => {
    const cases: Array<[CancelBlockReason, Partial<CancelModeInput["money"]>]> = [
      ["manual-copago", { copagoStatus: "PAID", copagoPaymentMethod: "CASH", copagoCollectedById: "u1" }],
      // Marcado «Mercado Pago» a mano por la Secretaría (QR en el mostrador): tiene quién cobró → es manual.
      ["manual-copago", { copagoStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO", copagoCollectedById: "u1" }],
      // Copago PAID «por MP» sin un FULL PAID que lo respalde: no se puede probar que fue online → fail-closed.
      ["manual-copago", { copagoStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO", copagoCollectedById: null }],
      ["manual-copago", { copagoStatus: "AUTHORIZED", copagoPaymentMethod: null }],
      ["manual-copago", { copagoStatus: "REFUNDED", copagoPaymentMethod: "TRANSFER", copagoCollectedById: "u1" }],
      ["insurer-paid", { insurerPaidAt: ar("2026-11-01T12:00:00") }],
      ["legacy-payment", { legacyPayment: { status: "PAID", amountCents: 100_000 } }],
      ["legacy-payment", { legacyPayment: { status: "UNPAID", amountCents: 50 } }],
      ["legacy-payment", { legacyPayment: { status: "REFUNDED", amountCents: 0 } }],
      ["charge-authorized", { charges: [charge({ status: "AUTHORIZED" })] }],
      ["refund-blocked", { charges: [charge({ mpStatus: "in_mediation" })] }],
      ["refund-blocked", { charges: [charge({ mpStatus: "charged_back" })] }],
      [
        "refund-blocked",
        { charges: [charge({ refundState: "requested", refundRequestedAt: new Date(EARLY.getTime() - MIN).toISOString() })] },
      ],
      ["mp-off", { mpEnabled: false, charges: [charge()] }],
      ["account-inactive", { charges: [charge({ accountStatus: "REAUTH_REQUIRED" })] }],
      ["account-inactive", { charges: [charge({ accountStatus: "DISCONNECTED" })] }],
    ];
    for (const [reason, money] of cases) {
      const d = decideCancelMode(cancelIn({}, money));
      expect(d, reason).toEqual({ mode: "contact", reason: "blocked", blockers: [reason] });
    }
  });

  it("[PP-KSELF13] un reintegro `requested` viejo (> 15 min) o `failed` se puede reintentar: no bloquea", () => {
    const stale = charge({ refundState: "requested", refundRequestedAt: new Date(EARLY.getTime() - 16 * MIN).toISOString() });
    expect(decideCancelMode(cancelIn({}, { charges: [stale] })).mode).toBe("refund");
    expect(decideCancelMode(cancelIn({}, { charges: [charge({ refundState: "failed" })] })).mode).toBe("refund");
  });

  it("[PP-KSELF14] legado UNPAID/FAILED en 0 no bloquea; varios bloqueos salen todos y en orden", () => {
    expect(decideCancelMode(cancelIn({}, { legacyPayment: { status: "UNPAID", amountCents: 0 } })).mode).toBe("cancel");
    expect(decideCancelMode(cancelIn({}, { legacyPayment: { status: "FAILED", amountCents: 0 } })).mode).toBe("cancel");
    const d = decideCancelMode(
      cancelIn({}, {
        mpEnabled: false,
        insurerPaidAt: ar("2026-11-01T12:00:00"),
        copagoStatus: "PAID",
        copagoPaymentMethod: "CASH",
        copagoCollectedById: "u1",
        charges: [charge({ id: "x", status: "AUTHORIZED" }), charge({ id: "y", accountStatus: "DISCONNECTED" })],
      }),
    );
    expect(d).toEqual({
      mode: "contact",
      reason: "blocked",
      blockers: ["charge-authorized", "manual-copago", "insurer-paid", "account-inactive", "mp-off"],
    });
    // Copago AUTHORIZED por un FULL de Mercado Pago retenido: «salvo un FULL PAGADO» no lo exime (plata retenida).
    const held = decideCancelMode(
      cancelIn({}, {
        copagoStatus: "AUTHORIZED",
        copagoPaymentMethod: "MERCADO_PAGO",
        copagoCollectedById: null,
        charges: [charge({ kind: "FULL", status: "AUTHORIZED" })],
      }),
    );
    expect(held).toEqual({ mode: "contact", reason: "blocked", blockers: ["charge-authorized", "manual-copago"] });
  });

  it("[PP-KSELF15] los bloqueos de plata no aplican fuera del plazo ni en turnos de plan (no se cancela igual)", () => {
    const money = { insurerPaidAt: ar("2026-11-01T12:00:00"), charges: [charge({ status: "AUTHORIZED" })] };
    expect(decideCancelMode(cancelIn({ isPlanBooking: true }, money)).mode).toBe("notify");
    // BC3 C-AUS4: tarde sin pérdida = `whatsapp` (no escribe nada: los bloqueos no lo cambian). Con pérdida (`forfeit`)
    // los bloqueos sí mandan al consultorio: `[AUS-PTK3]`.
    expect(decideCancelMode(cancelIn({ now: new Date(CANCEL_BORDER.getTime() + MIN) }, money)).mode).toBe("whatsapp");
  });
});

describe("[PP-K-SELF] reintegro (R5)", () => {
  it("[PP-KSELF16] suma solo los PAID, con lo acreditado si está y si no el monto del cobro", () => {
    expect(chargeRefundCents(charge({ paidAmountCents: 700_000, amountCents: 600_000 }))).toBe(700_000);
    expect(chargeRefundCents(charge({ paidAmountCents: null, amountCents: 600_000 }))).toBe(600_000);
    expect(chargeRefundCents(charge({ status: "AUTHORIZED" }))).toBe(0);
    expect(
      portalRefundCents([
        charge({ id: "1", paidAmountCents: 100 }),
        charge({ id: "2", status: "REFUNDED", paidAmountCents: 9_999 }),
        charge({ id: "3", status: "ACTIVE", paidAmountCents: null, amountCents: 5_000 }),
        charge({ id: "4", paidAmountCents: null, amountCents: 250 }),
      ]),
    ).toBe(350);
    expect(portalRefundCents([])).toBe(0);
  });
});

describe("[PP-K-SELF] decideReschedule", () => {
  it("[PP-KSELF17] solo CONFIRMED: PENDING al consultorio; cancelado/realizado/ausente o ya empezado, nada", () => {
    expect(decideReschedule(reschedIn({ status: "PENDING" }))).toEqual({ kind: "contact", reason: "not-confirmed" });
    for (const status of ["CANCELLED", "COMPLETED", "NO_SHOW"] as const) {
      expect(decideReschedule(reschedIn({ status }))).toEqual({ kind: "unavailable", reason: "not-active" });
    }
    expect(decideReschedule(reschedIn({ now: SCHED }))).toEqual({ kind: "unavailable", reason: "past" });
  });

  it("[PP-KSELF18] ventana sobre el horario ORIGINAL: borde, -1 y +1 minuto; NULL = apagado", () => {
    const deadlineIso = RESCHED_BORDER.toISOString();
    expect(decideReschedule(reschedIn({ now: RESCHED_BORDER }))).toEqual({ kind: "allowed", remaining: 2, deadlineIso });
    expect(decideReschedule(reschedIn({ now: new Date(RESCHED_BORDER.getTime() - MIN) })).kind).toBe("allowed");
    expect(decideReschedule(reschedIn({ now: new Date(RESCHED_BORDER.getTime() + MIN) }))).toEqual({
      kind: "contact",
      reason: "out-of-window",
    });
    expect(decideReschedule(reschedIn({ rescheduleMinMinutes: null }))).toEqual({ kind: "contact", reason: "window-off" });
  });

  it("[PP-KSELF19] máximo 2 por turno (D-PP-5): cuántos quedan y agotados → contact", () => {
    expect(PORTAL_RESCHEDULE_MAX).toBe(2);
    expect(decideReschedule(reschedIn({ reschedulesUsed: 0 }))).toMatchObject({ kind: "allowed", remaining: 2 });
    expect(decideReschedule(reschedIn({ reschedulesUsed: 1 }))).toMatchObject({ kind: "allowed", remaining: 1 });
    expect(decideReschedule(reschedIn({ reschedulesUsed: 2 }))).toEqual({ kind: "contact", reason: "limit-reached" });
    expect(decideReschedule(reschedIn({ reschedulesUsed: 5 }))).toEqual({ kind: "contact", reason: "limit-reached" });
    // Contador ilegible → como agotado (fail-closed: nunca un tercer cambio por un dato roto).
    for (const bad of [-1, 0.5, Number.NaN]) {
      expect(decideReschedule(reschedIn({ reschedulesUsed: bad }))).toEqual({ kind: "contact", reason: "limit-reached" });
    }
    // Agotado y fuera de plazo: manda «agotado» (es lo que no cambia esperando).
    expect(
      decideReschedule(reschedIn({ reschedulesUsed: 2, now: new Date(RESCHED_BORDER.getTime() + MIN) })),
    ).toEqual({ kind: "contact", reason: "limit-reached" });
  });

  it("[PP-KSELF20] turno de plan: se reprograma (decisión 7) y cancelar es «Avisar»; E4 pide los accesos", () => {
    const state = buildSelfServiceState(cancelIn({ isPlanBooking: true }), reschedIn());
    expect(state.reschedule).toMatchObject({ kind: "allowed", remaining: 2 });
    expect(state.cancel.mode).toBe("notify");
    expect(state.needsClinicContact).toBe(true);
  });

  it("[PP-KSELF21] needsClinicContact solo cuando algún camino manda al consultorio", () => {
    expect(buildSelfServiceState(cancelIn(), reschedIn()).needsClinicContact).toBe(false);
    expect(buildSelfServiceState(cancelIn({}, { charges: [charge()] }), reschedIn()).needsClinicContact).toBe(false);
    expect(buildSelfServiceState(cancelIn(), reschedIn({ reschedulesUsed: 2 })).needsClinicContact).toBe(true);
    expect(buildSelfServiceState(cancelIn({ cancelMinMinutes: null }), reschedIn()).needsClinicContact).toBe(true);
    expect(
      buildSelfServiceState(cancelIn({ status: "CANCELLED" }), reschedIn({ status: "CANCELLED" })).needsClinicContact,
    ).toBe(false);
  });
});

describe("[PP-K-SELF] copy", () => {
  const NOW = ar("2026-11-10T09:00:00"); // martes 10

  it("[PP-KSELF22] plazos y momentos en hora AR (22:30 AR = 01:30 UTC del día siguiente)", () => {
    expect(windowDuration(1440)).toBe("24 h");
    expect(windowDuration(720)).toBe("12 h");
    expect(windowDuration(120)).toBe("2 h");
    expect(windowDuration(90)).toBe("1 h 30 min");
    expect(windowDuration(45)).toBe("45 min");
    expect(momentLabel(CANCEL_BORDER.toISOString(), NOW)).toBe("mañana a las 10:30");
    expect(momentLabel(ar("2026-11-11T22:30:00").toISOString(), NOW)).toBe("mañana a las 22:30");
    expect(momentLabel(new Date("2026-11-12T01:30:00Z").toISOString(), ar("2026-11-11T20:00:00"))).toBe(
      "hoy a las 22:30",
    );
    expect(momentLabel(ar("2026-11-12T08:05:00").toISOString(), NOW)).toBe("el jueves 12 a las 8:05");
    expect(momentLabel(ar("2026-11-10T00:15:00").toISOString(), NOW)).toBe("hoy a las 0:15");
    expect(momentLabel(ar("2026-11-09T23:59:00").toISOString(), NOW)).toBe("ayer a las 23:59");
    expect(momentLabel(ar("2026-11-08T09:41:00").toISOString(), NOW)).toBe("el domingo 8 a las 9:41");
  });

  it("[PP-KSELF23] hoja de cancelar: refund con el monto exacto y «la seña» / «el pago»; cancel sin plata", () => {
    const refund: CancelDecision = {
      mode: "refund",
      reason: "in-window",
      refundCents: 600_000,
      refundSubject: "deposit",
      deadlineIso: CANCEL_BORDER.toISOString(),
    };
    expect(cancelSheetBody(refund)).toMatch(/^Te devolvemos la seña de \$\s6\.000 por Mercado Pago, al mismo medio/);
    expect(cancelSheetBody({ ...refund, refundCents: 1_250_050, refundSubject: "payment" })).toMatch(
      /^Te devolvemos el pago de \$\s12\.500,50 por Mercado Pago/,
    );
    expect(cancelSheetBody({ mode: "cancel", reason: "in-window", deadlineIso: refund.deadlineIso })).toBe(
      SELF_SERVICE_COPY.cancelSheet.noMoney,
    );
    expect(cancelSheetBody({ mode: "notify", reason: "out-of-window", alreadyNotified: false, notifiedAtIso: null })).toBe(
      null,
    );
    expect(refundTitle("deposit")).toBe("Reintegro de la seña");
    expect(refundTitle("payment")).toBe("Reintegro del pago");
    expect(refundTimeline().map((s) => s.title)).toEqual([
      "Cancelaste el turno",
      "Reintegro en proceso",
      "Lo ves en tu medio de pago",
    ]);
  });

  it("[PP-KSELF24] avisar, ya avisado y contact por cada motivo", () => {
    expect(notifySheetBody("Kine Palermo")).toBe(
      "Le avisamos a Kine Palermo. El turno no se cancela solo: te van a escribir para reorganizarlo.",
    );
    expect(
      notifiedNote({ clinicName: "Kine Palermo", notifiedAtIso: ar("2026-11-10T08:41:00").toISOString(), now: NOW, isPlanBooking: true }),
    ).toBe("Le avisaste a Kine Palermo hoy a las 8:41. Te van a escribir para reorganizar la sesión.");
    expect(
      notifiedNote({ clinicName: "Kine Palermo", notifiedAtIso: ar("2026-11-10T08:41:00").toISOString(), now: NOW, isPlanBooking: false }),
    ).toMatch(/reorganizar el turno\.$/);

    const reasons: CancelBlockReason[] = [
      "manual-copago",
      "insurer-paid",
      "legacy-payment",
      "charge-authorized",
      "refund-blocked",
      "partial-refund",
      "mp-off",
      "account-inactive",
    ];
    for (const b of reasons) {
      const t = cancelContactNote({ mode: "contact", reason: "blocked", blockers: [b] });
      expect(t, b).toMatch(/escribile al consultorio\.$/);
    }
    expect(cancelContactNote({ mode: "contact", reason: "window-off", blockers: [] })).toBe(
      "Para cambiar o cancelar este turno, escribile al consultorio.",
    );
    expect(cancelContactNote({ mode: "contact", reason: "not-confirmed", blockers: [] })).toMatch(/no está confirmado/);
  });

  it("[PP-KSELF25] reprogramar: cambios que quedan, agotados, fuera de plazo y la seña que viaja", () => {
    expect(rescheduleRemainingHint(2)).toBe("Mismo servicio y profesional. Te quedan 2 cambios para este turno.");
    expect(rescheduleRemainingHint(1)).toBe("Mismo servicio y profesional. Te queda 1 cambio para este turno.");
    const ctx = { clinicName: "Kine Palermo", rescheduleMinMinutes: 720 };
    expect(rescheduleContactNote({ kind: "contact", reason: "limit-reached" }, ctx)).toBe(
      "Ya cambiaste este turno 2 veces, que es lo máximo desde acá. Si necesitás otro cambio, escribile al consultorio.",
    );
    expect(rescheduleContactNote({ kind: "contact", reason: "out-of-window" }, ctx)).toBe(
      "Ya pasó el plazo para cambiar este turno online: Kine Palermo lo permite hasta 12 h antes. Si no podés venir, avisales.",
    );
    expect(rescheduleContactNote({ kind: "contact", reason: "window-off" }, ctx)).toBe(
      "Para cambiar o cancelar este turno, escribile al consultorio.",
    );
    expect(paidTravelsNote(600_000)).toMatch(/^La seña de \$\s6\.000 sigue con tu turno\. No tenés que pagar de nuevo\.$/);
    expect(paidTravelsNote(600_000, "payment")).toMatch(/^Lo que pagaste \(\$\s6\.000\) sigue con tu turno\./);
    expect(paidTravelsNote(0)).toBe(null);
    expect(rescheduleDoneLead({ whenLabel: "Lunes 16 de noviembre, 18:00", practitionerName: "Lic. Carolina Ríos" })).toBe(
      "Lunes 16 de noviembre, 18:00 con Lic. Carolina Ríos. Te mandamos un mail con los datos nuevos.",
    );
    expect(
      rescheduleDoneLead({ whenLabel: "Lunes 16 de noviembre, 18:00", practitionerName: "Lic. Carolina Ríos", guest: true }),
    ).toMatch(/link nuevo para gestionarlo\.$/);
  });

  it("[PP-KSELF26] notas del detalle por escenario del prototipo", () => {
    const ctx = { clinicName: "Kine Palermo", now: NOW, cancelMinMinutes: 1440, rescheduleMinMinutes: 720 };
    // Suelto con seña, en plazo.
    const refundState = buildSelfServiceState(cancelIn({ now: NOW }, { charges: [charge()] }), reschedIn({ now: NOW }));
    expect(selfServiceNotes(refundState, { ...ctx, isPlanBooking: false })).toEqual([
      {
        tone: "neutral",
        text: "Podés cambiarlo hasta 12 h antes y cancelarlo hasta 24 h antes: hasta mañana a las 10:30. Si cancelás a tiempo, te devolvemos la seña.",
      },
    ]);
    // Turno de plan en plazo.
    const plan = buildSelfServiceState(cancelIn({ now: NOW, isPlanBooking: true }), reschedIn({ now: NOW }));
    expect(selfServiceNotes(plan, { ...ctx, isPlanBooking: true })).toEqual([
      {
        tone: "neutral",
        text: "Los turnos de tu plan no se cancelan desde acá. Podés cambiarlo hasta 12 h antes; si no podés venir, avisá y el consultorio te ayuda a reorganizar la sesión.",
      },
    ]);
    // Fuera de los dos plazos.
    const late = new Date(RESCHED_BORDER.getTime() + MIN);
    const out = buildSelfServiceState(cancelIn({ now: late, isPlanBooking: true }), reschedIn({ now: late }));
    expect(selfServiceNotes(out, { ...ctx, now: late, isPlanBooking: true })).toEqual([
      {
        tone: "warn",
        text: "Ya pasó el plazo para cambiar este turno online: Kine Palermo lo permite hasta 12 h antes. Si no podés venir, avisales.",
      },
    ]);
    // Cancelar ya no, cambiar todavía sí (plazo de cancelar más largo que el de reprogramar). BC3 C-AUS4: el suelto
    // tarde es `whatsapp` («escribile al consultorio», ya no «avisales»).
    const mid = new Date(CANCEL_BORDER.getTime() + MIN);
    const half = buildSelfServiceState(cancelIn({ now: mid }), reschedIn({ now: mid }));
    expect(selfServiceNotes(half, { ...ctx, now: mid, isPlanBooking: false })).toEqual([
      {
        tone: "warn",
        text: "Podés cambiarlo hasta 12 h antes. Ya pasó el plazo para cancelar este turno online: Kine Palermo lo permite hasta 24 h antes. Si no podés venir, escribile al consultorio.",
      },
    ]);
    // Plazos apagados.
    const off = buildSelfServiceState(cancelIn({ cancelMinMinutes: null }), reschedIn({ rescheduleMinMinutes: null }));
    expect(selfServiceNotes(off, { ...ctx, cancelMinMinutes: null, rescheduleMinMinutes: null, isPlanBooking: false })).toEqual([
      { tone: "neutral", text: "Para cambiar o cancelar este turno, escribile al consultorio." },
    ]);
    // Cancelado o realizado: nada.
    const done = buildSelfServiceState(cancelIn({ status: "COMPLETED" }), reschedIn({ status: "COMPLETED" }));
    expect(selfServiceNotes(done, { ...ctx, isPlanBooking: false })).toEqual([]);
  });

  it("[PP-KSELF27] vocabulario D-PP-25: nunca «reembolso», «preferencia» ni «cupón»; «Mercado Pago» completo", () => {
    const strings: string[] = [];
    const walk = (v: unknown) => {
      if (typeof v === "string") strings.push(v);
      else if (v && typeof v === "object") Object.values(v).forEach(walk);
    };
    walk(SELF_SERVICE_COPY);
    // Además, las salidas de las funciones en todas las variantes.
    const now = ar("2026-11-10T09:00:00");
    const decisions: CancelDecision[] = [
      { mode: "refund", reason: "in-window", refundCents: 600_000, refundSubject: "deposit", deadlineIso: CANCEL_BORDER.toISOString() },
      { mode: "refund", reason: "in-window", refundCents: 600_000, refundSubject: "payment", deadlineIso: CANCEL_BORDER.toISOString() },
      { mode: "cancel", reason: "in-window", deadlineIso: CANCEL_BORDER.toISOString() },
      { mode: "contact", reason: "window-off", blockers: [] },
      { mode: "contact", reason: "not-confirmed", blockers: [] },
      ...(["manual-copago", "insurer-paid", "legacy-payment", "charge-authorized", "refund-blocked", "mp-off", "account-inactive"] as const).map(
        (b): CancelDecision => ({ mode: "contact", reason: "blocked", blockers: [b] }),
      ),
    ];
    for (const d of decisions) {
      walk(cancelSheetBody(d));
      if (d.mode === "contact") walk(cancelContactNote(d));
    }
    walk(refundTimeline());
    walk([refundTitle("deposit"), refundTitle("payment"), paidTravelsNote(100, "deposit"), paidTravelsNote(100, "payment")]);
    for (const r of ["limit-reached", "out-of-window", "window-off", "not-confirmed"] as const) {
      walk(rescheduleContactNote({ kind: "contact", reason: r }, { clinicName: "X", rescheduleMinMinutes: 60 }));
    }
    walk(notifySheetBody("X"));
    walk(COPY.RESCHEDULE_NOT_ALLOWED_COPY); // integrador de W4: suelto para el bundle de «Cambiar día y horario»
    walk(notifiedNote({ clinicName: "X", notifiedAtIso: now.toISOString(), now, isPlanBooking: false }));
    // Las funciones exportadas existen todas (si se suma una, que entre en este barrido).
    expect(Object.keys(COPY).sort()).toEqual(
      [
        "RESCHEDULE_NOT_ALLOWED_COPY",
        "SELF_SERVICE_COPY",
        "cancelContactNote",
        "cancelSheetBody",
        "lateCancelNote",
        "momentLabel",
        "notifiedNote",
        "notifySheetBody",
        "paidTravelsNote",
        "refundTimeline",
        "refundTitle",
        "rescheduleContactNote",
        "rescheduleDoneLead",
        "rescheduleRemainingHint",
        "selfServiceNotes",
        "windowDuration",
      ].sort(),
    );
    const all = strings.join("\n");
    expect(strings.length).toBeGreaterThan(40);
    expect(all).not.toMatch(/reembols/i);
    expect(all).not.toMatch(/preferencia|cup[oó]n/i);
    expect(all).not.toMatch(/\bMP\b/);
    expect(all).not.toMatch(/Mercadopago|MercadoPago/);
    // Voseo: nada de tuteo ni de usted.
    expect(all).not.toMatch(/\b(puedes|tienes|quieres|usted)\b/i);
    expect(all).toContain("Cambiar día y horario");
    expect(all).toContain("Avisar que no puedo ir");
    expect(all).toMatch(/[Rr]eintegro/);
    expect(all).toContain("Mercado Pago");
  });
});

/**
 * PP-W1-FIX (revisor de W1, hallazgos A1 y B5; `pp-hallazgos.md` filas 50 y 55).
 *
 * A1 (ALTO): reprogramar servía para saltear el plazo de cancelar. Con cancelar 24 h y reprogramar 12 h, un turno a
 * 20 h se movía (en plazo de reprogramar) a 10 días y ahí volvía a estar «en plazo» de cancelar, con reintegro de la
 * seña. Default del orquestador: si el paciente reprogramó cuando ya estaba fuera del plazo de cancelar, ese turno
 * pierde el reintegro automático (`notify`). RSC guarda `fromScheduledFor` en el audit `booking.portal.reschedule` y
 * CXL/MGA calculan el flag con `rescheduledOutsideCancelWindow`.
 *
 * B5: con «Llegó» (`attendingAt`) y plazo 0, el paciente podía cancelar con reintegro estando en la sala.
 */
describe("[PP-W1-FIX] reprogramar no saltea el plazo de cancelar (A1) y «Llegó» corta la autogestión (B5)", () => {
  const HOUR = 60 * MIN;
  const T0 = ar("2026-11-10T09:00:00");
  const plus = (ms: number) => new Date(T0.getTime() + ms);

  it("[PP-W1F1] escenario exacto: cancelar 24 h, reprogramar 12 h, turno a 20 h → se mueve a 10 días → cancelar = notify", () => {
    const flag = rescheduledOutsideCancelWindow;
    const original = plus(20 * HOUR);
    // 1. Reprogramar a las 20 h del turno: entra en el plazo de 12 h (eso no cambia).
    expect(decideReschedule(reschedIn({ scheduledFor: original, now: T0, rescheduleMinMinutes: 720 })).kind).toBe("allowed");
    // 2. RSC escribe el audit con el horario de origen; el turno queda a 10 días.
    const audits = [{ fromScheduledFor: original.toISOString(), createdAt: T0 }];
    const moved = plus(10 * 24 * HOUR);
    const later = plus(HOUR);
    expect(flag(audits, 1440)).toBe(true);
    // 3. Intentar cancelar: sin el flag era `refund` (el bug); con el flag, tarde (BC3 C-AUS4: «reprogramado tarde = tarde»,
    //    `whatsapp` sin pérdida calculada / `forfeit` con ella; ya no `notify`), con `rescheduledLate` que dice por qué.
    const money = { charges: [charge()] };
    expect(decideCancelMode(cancelIn({ scheduledFor: moved, now: later }, money)).mode).toBe("refund");
    const d = decideCancelMode(cancelIn({ scheduledFor: moved, now: later, rescheduledOutsideCancelWindow: true }, money));
    expect(d).toMatchObject({ mode: "whatsapp", reason: "late", rescheduledLate: true, alreadyNotified: false, notifiedAtIso: null });
    // Sin plata tampoco se cancela solo (lo que sería `cancel` también pasa a la rama tardía).
    expect(decideCancelMode(cancelIn({ scheduledFor: moved, now: later, rescheduledOutsideCancelWindow: true })).mode).toBe("whatsapp");
    // Copy: lo dice con voseo y manda a avisar.
    const s = buildSelfServiceState(
      cancelIn({ scheduledFor: moved, now: later, rescheduledOutsideCancelWindow: true }, money),
      reschedIn({ scheduledFor: moved, now: later, reschedulesUsed: 1 }),
    );
    const notes = selfServiceNotes(s, { clinicName: "Kine Palermo", now: later, cancelMinMinutes: 1440, rescheduleMinMinutes: 720, isPlanBooking: false });
    expect(notes).toHaveLength(1);
    expect(notes[0].tone).toBe("warn");
    expect(notes[0].text).toMatch(/cambiaste este turno cuando ya había pasado el plazo para cancelar/);
    expect(notes[0].text).toMatch(/escribile al consultorio\.$/); // BC3 C-AUS4: `whatsapp`
    expect(s.needsClinicContact).toBe(true);
  });

  it("[PP-W1F2] contrario: reprogramó DENTRO del plazo de cancelar (turno a 30 h) → sigue siendo refund", () => {
    const flag = rescheduledOutsideCancelWindow;
    const original = plus(30 * HOUR);
    const audits = [{ fromScheduledFor: original, createdAt: T0 }];
    expect(flag(audits, 1440)).toBe(false);
    const moved = plus(10 * 24 * HOUR);
    const d = decideCancelMode(
      cancelIn({ scheduledFor: moved, now: plus(HOUR), rescheduledOutsideCancelWindow: flag(audits, 1440) }, { charges: [charge()] }),
    );
    expect(d.mode).toBe("refund");
  });

  it("[PP-W1F3] rescheduledOutsideCancelWindow: borde, NULL, varios audits y datos rotos (fail-closed)", () => {
    const flag = rescheduledOutsideCancelWindow;
    const at = (h: number) => ({ fromScheduledFor: plus(h * HOUR), createdAt: T0 });
    // Borde: justo 24 h antes todavía estaba en plazo (≥, como `isWithinWindow`); 1 ms menos ya no.
    expect(flag([at(24)], 1440)).toBe(false);
    expect(flag([{ fromScheduledFor: new Date(plus(24 * HOUR).getTime() - 1), createdAt: T0 }], 1440)).toBe(true);
    // Plazo de cancelar apagado: no hay plazo que saltear.
    expect(flag([at(1)], null)).toBe(false);
    expect(flag([], 1440)).toBe(false);
    // Uno solo tarde alcanza (el segundo cambio no «lava» el primero).
    expect(flag([at(48), at(5)], 1440)).toBe(true);
    // Un audit ilegible cuenta como tarde: nunca un reintegro automático por un dato roto.
    expect(flag([{ fromScheduledFor: "no-es-fecha", createdAt: T0 }], 1440)).toBe(true);
    expect(flag([{ fromScheduledFor: plus(48 * HOUR), createdAt: null }], 1440)).toBe(true);
    // Un caller que no pasa el flag (JS sin tipos, DTO viejo) no reabre el reintegro: `!== false` es fail-closed.
    const missing = { ...cancelIn({}, { charges: [charge()] }), rescheduledOutsideCancelWindow: undefined as unknown as boolean };
    expect(decideCancelMode(missing).mode).toBe("whatsapp"); // BC3 C-AUS4: tarde, sin reintegro
  });

  it("[PP-W1F4] B5: con «Llegó» (attendingAt) no hay autogestión, aunque el plazo sea 0 y haya seña", () => {
    const arrived = ar("2026-11-12T10:20:00");
    const now = ar("2026-11-12T10:25:00");
    const c = decideCancelMode(cancelIn({ now, cancelMinMinutes: 0, attendingAt: arrived }, { charges: [charge()] }));
    expect(c).toEqual({ mode: null, reason: "not-active" });
    const r = decideReschedule(reschedIn({ now, rescheduleMinMinutes: 0, attendingAt: arrived }));
    expect(r).toEqual({ kind: "unavailable", reason: "not-active" });
    // Sin «Llegó», el mismo instante con plazo 0 sigue en plazo (control).
    expect(decideCancelMode(cancelIn({ now, cancelMinMinutes: 0 }, { charges: [charge()] })).mode).toBe("refund");
  });
});
