/**
 * [AUS-PTK1..9] · BC3 AUS-PORT (W2): la regla del portal cuando el paciente cancela TARDE (C-AUS4, decisiones 32 y 34),
 * del lado puro: `decideCancelMode` con la pérdida que arma el server (`PortalLatePenalty`), `portalCancelIsLate` y el
 * copy del detalle/hoja. La integración con la base (cargo automático, rastro, link y mail) es `[AUS-PT1..10]`
 * (`tests/integration/aus-pt.test.ts`).
 *
 * Se corre con TZ=UTC y con TZ=America/Argentina/Buenos_Aires: la lógica es aritmética de instantes y el mensaje de
 * WhatsApp sale de `lib/datetime-ar.ts` (AUS-MAIL).
 */
import { describe, expect, it } from "vitest";
import { buildSelfServiceState, decideCancelMode, needsClinicContact, portalCancelIsLate } from "@/lib/portal-self-service-logic";
import { SELF_SERVICE_COPY, cancelSheetBody, lateCancelNote, selfServiceNotes } from "@/lib/portal-self-service-copy";
import { formatARS } from "@/lib/format";
import { lateCancelContact, lateCancelWhatsAppMessage } from "@/lib/booking-fee-message-logic";
import type {
  CancelDecision,
  CancelModeInput,
  PortalLatePenalty,
  RescheduleInput,
  SelfServiceChargeInput,
} from "@/lib/portal-self-service-types";

const MIN = 60_000;
const HOUR = 60 * MIN;
const ar = (local: string) => new Date(`${local}-03:00`);

// Jueves 12-nov-2026 10:30 AR; plazo de cancelar 24 h → miércoles 11 10:30 AR.
const SCHED = ar("2026-11-12T10:30:00");
const BORDER = ar("2026-11-11T10:30:00");
const EARLY = ar("2026-11-09T09:00:00");
const LATE = new Date(BORDER.getTime() + MIN);
const CONTACT = { whatsapp: "11 5555-1234", phone: "011 4444-5555" };

const forfeit = (forfeitCents: number, feeCents: number, feeOwedCents: number): Extract<PortalLatePenalty, { mode: "forfeit" }> => ({
  mode: "forfeit",
  forfeitCents,
  feeCents,
  feeOwedCents,
  lines: [`L ${forfeitCents}/${feeOwedCents}`],
  confirmLabel: "Cancelar igual",
});

function charge(over: Partial<SelfServiceChargeInput> = {}): SelfServiceChargeInput {
  return {
    id: "ch1",
    kind: "DEPOSIT",
    status: "PAID",
    amountCents: 200_000,
    paidAmountCents: 200_000,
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
    now: LATE,
    cancelMinMinutes: 1440,
    isPlanBooking: false,
    attendingAt: null,
    rescheduledOutsideCancelWindow: false,
    patientCancelRequestedAt: null,
    patientReplyFor: null,
    latePenalty: null,
    clinicContact: CONTACT,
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
  return { status: "CONFIRMED", scheduledFor: SCHED, now: LATE, rescheduleMinMinutes: 720, reschedulesUsed: 0, attendingAt: null, ...over };
}

describe("[AUS-PTK] el paciente cancela tarde desde el portal (C-AUS4)", () => {
  it("[AUS-PTK1] tarde sin pagado de antemano ni multa → `whatsapp` con el mensaje armado y los accesos; null también", () => {
    for (const latePenalty of [null, { mode: "whatsapp" } as const]) {
      const d = decideCancelMode(cancelIn({ latePenalty }));
      expect(d).toEqual({
        mode: "whatsapp",
        reason: "late",
        rescheduledLate: false,
        alreadyNotified: false,
        notifiedAtIso: null,
        ...lateCancelContact(CONTACT, SCHED),
      });
      expect(d.mode === "whatsapp" && d.message).toBe(lateCancelWhatsAppMessage(SCHED));
    }
    // Sin contacto cargado: el mensaje igual sale (la UI muestra solo el texto con «Copiar»).
    const bare = decideCancelMode(cancelIn({ clinicContact: null }));
    expect(bare).toMatchObject({ mode: "whatsapp", whatsappHref: null, phoneHref: null, message: lateCancelWhatsAppMessage(SCHED) });
  });

  it("[AUS-PTK2] tarde con pérdida → `forfeit` con lo que armó el server (montos, líneas y botón), tal cual", () => {
    const d = decideCancelMode(cancelIn({ latePenalty: forfeit(200_000, 150_000, 0) }, { charges: [charge()] }));
    expect(d).toEqual({
      mode: "forfeit",
      reason: "late",
      rescheduledLate: false,
      alreadyNotified: false,
      notifiedAtIso: null,
      forfeitCents: 200_000,
      feeCents: 150_000,
      feeOwedCents: 0,
      lines: ["L 200000/0"],
      confirmLabel: "Cancelar igual",
    });
  });

  it("[AUS-PTK3] `forfeit` con un bloqueo de plata → `contact`; `mp-off` y cuenta inactiva NO frenan (no hay reintegro)", () => {
    const p = forfeit(200_000, 0, 0);
    expect(decideCancelMode(cancelIn({ latePenalty: p }, { charges: [charge(), charge({ id: "ch2", status: "AUTHORIZED" })] }))).toEqual({
      mode: "contact",
      reason: "blocked",
      blockers: ["charge-authorized"],
    });
    expect(decideCancelMode(cancelIn({ latePenalty: p }, { copagoStatus: "PAID", copagoPaymentMethod: "CASH", copagoCollectedById: "u1" }))).toMatchObject({
      mode: "contact",
      blockers: ["manual-copago"],
    });
    expect(decideCancelMode(cancelIn({ latePenalty: p }, { insurerPaidAt: EARLY }))).toMatchObject({ mode: "contact", blockers: ["insurer-paid"] });
    expect(decideCancelMode(cancelIn({ latePenalty: p }, { charges: [charge({ refundedCents: 1 })] }))).toMatchObject({
      mode: "contact",
      blockers: ["partial-refund"],
    });
    expect(decideCancelMode(cancelIn({ latePenalty: p }, { charges: [charge()], mpEnabled: false })).mode).toBe("forfeit");
    expect(decideCancelMode(cancelIn({ latePenalty: p }, { charges: [charge({ accountStatus: "DISCONNECTED" })] })).mode).toBe("forfeit");
    // `whatsapp` no escribe nada: los bloqueos no lo cambian.
    expect(decideCancelMode(cancelIn({ latePenalty: { mode: "whatsapp" } }, { insurerPaidAt: EARLY })).mode).toBe("whatsapp");
  });

  it("[AUS-PTK4] reprogramado tarde (A1) = tarde aunque el horario nuevo esté en plazo (`rescheduledLate`); fuera de plazo no lo marca", () => {
    const a1 = decideCancelMode(cancelIn({ now: EARLY, rescheduledOutsideCancelWindow: true, latePenalty: forfeit(0, 500_000, 500_000) }));
    expect(a1).toMatchObject({ mode: "forfeit", rescheduledLate: true, feeOwedCents: 500_000 });
    expect(decideCancelMode(cancelIn({ now: EARLY, rescheduledOutsideCancelWindow: true }))).toMatchObject({
      mode: "whatsapp",
      rescheduledLate: true,
    });
    expect(decideCancelMode(cancelIn({ rescheduledOutsideCancelWindow: true }))).toMatchObject({ mode: "whatsapp", rescheduledLate: false });
  });

  it("[AUS-PTK5] turno de plan: `notify` («Avisar que no puedo ir», E14) en plazo o tarde, aunque haya pérdida", () => {
    for (const now of [EARLY, LATE]) {
      expect(decideCancelMode(cancelIn({ now, isPlanBooking: true, latePenalty: forfeit(200_000, 500_000, 300_000) }))).toEqual({
        mode: "notify",
        reason: "plan-booking",
        alreadyNotified: false,
        notifiedAtIso: null,
      });
    }
  });

  it("[AUS-PTK6] a tiempo: C-PP-M2 sin cambios (refund / cancel); la pérdida no se mira; plazo NULL y PENDING igual que antes", () => {
    const p = forfeit(200_000, 500_000, 300_000);
    expect(decideCancelMode(cancelIn({ now: EARLY, latePenalty: p }, { charges: [charge()] }))).toEqual({
      mode: "refund",
      reason: "in-window",
      refundCents: 200_000,
      refundSubject: "deposit",
      deadlineIso: BORDER.toISOString(),
    });
    expect(decideCancelMode(cancelIn({ now: BORDER, latePenalty: p }))).toEqual({ mode: "cancel", reason: "in-window", deadlineIso: BORDER.toISOString() });
    expect(decideCancelMode(cancelIn({ cancelMinMinutes: null, latePenalty: p }))).toEqual({ mode: "contact", reason: "window-off", blockers: [] });
    expect(decideCancelMode(cancelIn({ status: "PENDING", latePenalty: p }))).toMatchObject({ mode: "contact", reason: "not-confirmed" });
    expect(decideCancelMode(cancelIn({ now: SCHED, latePenalty: p }))).toEqual({ mode: null, reason: "past" });
  });

  it("[AUS-PTK7] ya avisó para ESTE horario: lo dicen las dos variantes; `whatsapp` pide contacto (E4), `forfeit` no", () => {
    const at = new Date(LATE.getTime() - HOUR);
    const w = decideCancelMode(cancelIn({ patientCancelRequestedAt: at, patientReplyFor: SCHED }));
    expect(w).toMatchObject({ mode: "whatsapp", alreadyNotified: true, notifiedAtIso: at.toISOString() });
    const moved = decideCancelMode(cancelIn({ patientCancelRequestedAt: at, patientReplyFor: EARLY, latePenalty: forfeit(1, 0, 0) }));
    expect(moved).toMatchObject({ mode: "forfeit", alreadyNotified: false, notifiedAtIso: null });
    const allowed = { kind: "allowed", remaining: 2, deadlineIso: BORDER.toISOString() } as const;
    expect(needsClinicContact(w, allowed)).toBe(true);
    expect(needsClinicContact(moved, allowed)).toBe(false);
    expect(buildSelfServiceState(cancelIn({ now: EARLY }), reschedIn({ now: EARLY })).needsClinicContact).toBe(false);
  });

  it("[AUS-PTK8] copy: hoja de «Cancelar igual», nota del detalle por variante, sin «reembolso» ni datos clínicos", () => {
    const f = decideCancelMode(cancelIn({ latePenalty: { ...forfeit(200_000, 150_000, 0), lines: ["Perdés la seña de $ 2.000."] } })) as Extract<
      CancelDecision,
      { mode: "forfeit" }
    >;
    expect(cancelSheetBody(f)).toBe(
      `${SELF_SERVICE_COPY.forfeitSheet.lead} Perdés la seña de $ 2.000. ${SELF_SERVICE_COPY.forfeitSheet.freed}`,
    );
    const w = decideCancelMode(cancelIn()) as Extract<CancelDecision, { mode: "whatsapp" }>;
    expect(cancelSheetBody(w)).toBeNull();
    const o = { clinicName: "Kine Palermo", now: LATE, cancelMinMinutes: 1440, rescheduleMinMinutes: 720, isPlanBooking: false };
    expect(lateCancelNote(w, o)).toBe(
      "Ya pasó el plazo para cancelar este turno online: Kine Palermo lo permite hasta 24 h antes. Si no podés venir, escribile al consultorio.",
    );
    // ZB-11: coma + minúscula; sin cargo aparte, sin total.
    expect(lateCancelNote(f, o)).toMatch(/Si cancelás igual, perdés la seña de \$ 2\.000\.$/);
    const a1 = decideCancelMode(cancelIn({ now: EARLY, rescheduledOutsideCancelWindow: true })) as Extract<CancelDecision, { mode: "whatsapp" }>;
    expect(lateCancelNote(a1, { ...o, now: EARLY })).toMatch(/^Como cambiaste este turno cuando ya había pasado el plazo para cancelar/);
    // Detalle: una nota `warn`; con «Cambiar día y horario» disponible, primero eso.
    const notes = selfServiceNotes(buildSelfServiceState(cancelIn(), reschedIn({ now: EARLY })), o);
    expect(notes).toEqual([{ tone: "warn", text: `Podés cambiarlo hasta 12 h antes. ${lateCancelNote(w, o)}` }]);
    const all = JSON.stringify([SELF_SERVICE_COPY.forfeitSheet, SELF_SERVICE_COPY.lateContact, lateCancelNote(w, o), lateCancelNote(f, o)]);
    expect(all).not.toMatch(/reembolso/i);
  });

  it("[AUS-PTK8] ZB-4 / ZB-11 / ZB-22: total de la pérdida, resultado con el cargo que quedó y el invitado", () => {
    const lines = ["Perdés la seña de $ 3.000.", "Se te cobra un cargo de $ 2.000."];
    const f = decideCancelMode(cancelIn({ latePenalty: { ...forfeit(300_000, 500_000, 200_000), lines } })) as Extract<
      CancelDecision,
      { mode: "forfeit" }
    >;
    const total = `En total, ${formatARS(500_000)}.`;
    expect(cancelSheetBody(f)).toBe(`${SELF_SERVICE_COPY.forfeitSheet.lead} ${lines.join(" ")} ${total} ${SELF_SERVICE_COPY.forfeitSheet.freed}`);
    expect(cancelSheetBody(f, { guest: true })).toBe(
      `${SELF_SERVICE_COPY.forfeitSheet.lead} ${lines.join(" ")} ${total} ${SELF_SERVICE_COPY.forfeitSheet.guestPay} ${SELF_SERVICE_COPY.forfeitSheet.freed}`,
    );
    const o = { clinicName: "Kine Palermo", now: LATE, cancelMinMinutes: 1440, rescheduleMinMinutes: 720, isPlanBooking: false };
    expect(lateCancelNote(f, o)).toMatch(/Si cancelás igual, perdés la seña de \$ 3\.000\. Se te cobra un cargo de \$ 2\.000\. En total, /);
    const c = SELF_SERVICE_COPY.cancelled.forfeit;
    expect(c({ forfeitCents: 300_000, feeOwedCents: 200_000 }, true)).toBe(
      `Cancelaste el turno. Le avisamos al consultorio. Te quedó un cargo de ${formatARS(200_000)}: lo podés pagar en Pagos.`,
    );
    expect(c({ forfeitCents: 0, feeOwedCents: 500_000 }, false)).toBe(
      `Cancelaste el turno. Le avisamos al consultorio. Te quedó un cargo de ${formatARS(500_000)}: el consultorio te dice cómo pagarlo.`,
    );
    expect(c({ forfeitCents: 300_000, feeOwedCents: 0 }, true)).toBe(
      `Cancelaste el turno. Le avisamos al consultorio. La seña de ${formatARS(300_000)} no se devuelve.`,
    );
  });

  it("[AUS-PTK9] `portalCancelIsLate`: borde exacto a tiempo, 1 ms después tarde, A1 tarde, sin plazo nunca tarde", () => {
    const base = { scheduledFor: SCHED, cancelMinMinutes: 1440, rescheduledOutsideCancelWindow: false };
    expect(portalCancelIsLate({ ...base, now: BORDER })).toBe(false);
    expect(portalCancelIsLate({ ...base, now: new Date(BORDER.getTime() + 1) })).toBe(true);
    expect(portalCancelIsLate({ ...base, now: EARLY, rescheduledOutsideCancelWindow: true })).toBe(true);
    expect(portalCancelIsLate({ ...base, now: LATE, cancelMinMinutes: null })).toBe(false);
    expect(portalCancelIsLate({ ...base, now: LATE, cancelMinMinutes: 99_999 })).toBe(false);
  });
});
