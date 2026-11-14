/**
 * [PP-K-SELF] Reglas puras de la autogestión del turno en el portal: qué variante de «Cancelar» se ofrece (R4,
 * decisión 2, C-PP-M2, C-PP-M4) y si se puede «Cambiar día y horario» (C-PP-M3, D-PP-5). Sin I/O: el server junta los
 * datos (turno, plazos del consultorio, cobros efectivos, `Payment` legado, cuenta de Mercado Pago) y llama acá dos
 * veces: para pintar el detalle (MGA) y otra vez dentro de la tx con el `Booking FOR UPDATE` antes de escribir (CXL,
 * RSC). Si las dos evaluaciones difieren, gana la de la tx; la hoja que el paciente vio queda vieja y la action
 * responde con el error de copy `stale`.
 *
 * Reloj: los plazos son aritmética de instantes (`scheduledFor − minutos`), sin días ni horas del host. Por eso no
 * hay un solo `getDay`/`setHours` acá: en Vercel (UTC) el plazo de un turno de las 22:30 AR cae «otro día» en UTC y
 * cualquier cuenta por fecha de calendario lo corría. Las etiquetas para el paciente («hasta mañana a las 22:30») las
 * arma `lib/portal-self-service-copy.ts` con `lib/datetime-ar.ts`.
 */
import { refundBlocker } from "@/lib/online-charge-imputation-logic";
import { lateCancelContact } from "@/lib/booking-fee-message-logic";
import {
  CANCEL_BLOCK_ORDER,
  type CancelBlockReason,
  type CancelDecision,
  type CancelModeInput,
  type CancelMoneyInput,
  type LateCancelFacts,
  type PortalRescheduleAudit,
  type RefundSubject,
  type RescheduleInput,
  type RescheduleVerdict,
  type SelfServiceChargeInput,
  type SelfServiceState,
} from "@/lib/portal-self-service-types";

/** D-PP-5: cambios de día y horario que el paciente puede hacer solo, por turno (C-PP-M3; los cuenta el audit). */
export const PORTAL_RESCHEDULE_MAX = 2;

/**
 * Nombre del audit de la reprogramación del paciente (contrato de K-SELF, fila 26 de los hallazgos de PP). RSC lo
 * escribe; CXL y MGA lo leen para el tope de 2 (D-PP-5) y para A1 (`rescheduledOutsideCancelWindow`). Payload
 * `{ fromScheduledFor, toScheduledFor }` en ISO. INT de W2: UNA constante (CXL y RSC tenían una cada uno, con el mismo
 * string); si alguien la cambia de un lado, A1 dejaba de ver las reprogramaciones sin que nada fallara.
 */
export const PORTAL_RESCHEDULE_AUDIT_ACTION = "booking.portal.reschedule";

/**
 * B5 / H-RSC-1 (INT de PP-W2): el valor que va en `attendingAt` de `CancelModeInput` y `RescheduleInput`. «Llegó» de
 * Recepción escribe `arrivedAt` (`lib/reception-state.ts`); `calledAt` es «Llamar» y `attendingAt` «En atención».
 * K-SELF modeló B5 solo con `attendingAt`, así que con plazo 0 un paciente marcado «Llegó» (sentado en la sala) todavía
 * podía cancelar con reintegro. Cualquiera de las tres marcas cierra la autogestión. Una sola regla para CXL, RSC y MGA.
 */
export function portalReceptionMark(b: { arrivedAt: Date | null; calledAt: Date | null; attendingAt: Date | null }): Date | null {
  return b.attendingAt ?? b.calledAt ?? b.arrivedAt;
}

/** Techo de los plazos (CHECK de M27 `Tenant_portal*MinMinutes_check`: 0..20160 = 14 días). */
export const PORTAL_WINDOW_MAX_MINUTES = 20_160;

const MINUTE_MS = 60_000;

/**
 * ¿El plazo es usable? NULL = apagado (R10: al deploy todos arrancan en NULL). Un valor fuera del CHECK de la base no
 * debería existir; si llega (dato roto, lectura a mano) se trata como apagado: fail-closed, al consultorio.
 */
function validWindow(minutes: number | null): minutes is number {
  return minutes != null && Number.isInteger(minutes) && minutes >= 0 && minutes <= PORTAL_WINDOW_MAX_MINUTES;
}

/** Último instante en que vale la autogestión: `scheduledFor − minutes`. */
export function windowDeadline(scheduledFor: Date, minutes: number): Date {
  return new Date(scheduledFor.getTime() - minutes * MINUTE_MS);
}

/**
 * C-PP-M2/M3 literal: `scheduledFor − now ≥ minutos`. El borde exacto entra; un milisegundo después ya no (no se
 * redondea a minutos: la action y la vista comparan lo mismo, y redondear abriría un minuto de diferencia entre las dos).
 */
export function isWithinWindow(scheduledFor: Date, now: Date, minutes: number): boolean {
  return scheduledFor.getTime() - now.getTime() >= minutes * MINUTE_MS;
}

/**
 * A1 (ALTO, revisor de W1) · ¿el paciente reprogramó este turno cuando ya estaba FUERA del plazo de cancelar? Hay un
 * audit `booking.portal.reschedule` con `fromScheduledFor − createdAt < cancelMinMinutes` (el horario del que se movió
 * ya no se podía cancelar en el momento en que lo movió).
 *
 * Por qué: el plazo de reprogramar suele ser más corto que el de cancelar (12 h vs 24 h). Un turno a 20 h no se podía
 * cancelar, pero sí mover a 10 días; y a 10 días el turno nuevo vuelve a estar «en plazo» de cancelar, con reintegro de
 * la seña. Reprogramar servía de puerta trasera al plazo de cancelar. Con este flag ese turno pierde el reintegro y la
 * cancelación automáticos para siempre (los dos audits de D-PP-5 cuentan: uno solo tarde alcanza).
 *
 * - Borde: `fromScheduledFor − createdAt ≥ cancelMin` estaba en plazo (misma regla `≥` que `isWithinWindow`).
 * - Plazo de cancelar NULL o fuera de rango: `false` (no hay plazo que saltear; `decideCancelMode` ya manda al
 *   consultorio con `window-off`).
 * - Se compara contra el plazo de cancelar VIGENTE (el que va a aplicar `decideCancelMode`), no contra el de cuando se
 *   reprogramó: el server no guarda la historia del plazo y la regla tiene que ser la misma en la vista y en la tx.
 * - Un audit ilegible (sin fechas o con fechas que no parsean) cuenta como tarde: fail-closed, nunca un reintegro
 *   automático por un dato roto (mismo criterio que el contador ilegible de `decideReschedule`).
 */
export function rescheduledOutsideCancelWindow(
  audits: readonly PortalRescheduleAudit[],
  cancelMinMinutes: number | null,
): boolean {
  if (!validWindow(cancelMinMinutes)) return false;
  const ms = (v: Date | string | null): number => (v == null ? NaN : new Date(v).getTime());
  return audits.some((a) => {
    const from = ms(a.fromScheduledFor);
    const at = ms(a.createdAt);
    if (!Number.isFinite(from) || !Number.isFinite(at)) return true;
    return from - at < cancelMinMinutes * MINUTE_MS;
  });
}

/**
 * Lo que se reintegra de UN cobro: total (D-CF5-7, siempre total; TP-D25), con lo que acreditó Mercado Pago si está y
 * si no el monto del cobro — la misma cuenta que `beginChargeRefundInTx` (`lib/online-charge-refund-internal.ts`), así
 * el monto que ve el paciente es el que sale. Un cobro no PAID no tiene nada para devolver.
 */
export function chargeRefundCents(c: SelfServiceChargeInput): number {
  if (c.status !== "PAID") return 0;
  return c.paidAmountCents ?? c.amountCents;
}

/**
 * R5 · monto EXACTO del reintegro al cancelar: Σ de los cobros PAID efectivos del turno que recibe (el server ya los
 * filtró con `effectiveBookingWhere(B)`: lo imputado A este turno se reintegra, decisión 37; lo imputado DESDE él a otro
 * no viene). Nunca la seña teórica de la política: el paciente ve lo que va a volver.
 */
export function portalRefundCents(charges: readonly SelfServiceChargeInput[]): number {
  return charges.reduce((sum, c) => sum + chargeRefundCents(c), 0);
}

/**
 * ¿El copago del turno lo cobró el consultorio a mano? C-PP-M2: «copago cobrado a mano (PAID/AUTHORIZED/REFUNDED salvo
 * un FULL pagado por MP)». El FULL de Mercado Pago deja `copagoPaymentMethod = MERCADO_PAGO` SIN quién cobró
 * (`bookingEffectFor` → `mark-paid`/`mark-refunded`); la Secretaría que marca «Mercado Pago» por un QR en el mostrador
 * deja quién cobró (C-AS2), y eso sí es a mano. Además tiene que haber un FULL efectivo en el estado que corresponde:
 * sin esa prueba no se sabe de dónde vino la plata → fail-closed. AUTHORIZED nunca se exime (es plata retenida).
 */
function copagoCollectedManually(m: CancelMoneyInput): boolean {
  if (m.copagoStatus === "UNPAID" || m.copagoStatus === "FAILED") return false;
  if (m.copagoStatus === "AUTHORIZED") return true;
  const viaOnlineFull =
    m.copagoPaymentMethod === "MERCADO_PAGO" &&
    m.copagoCollectedById == null &&
    m.charges.some((c) => c.kind === "FULL" && c.status === m.copagoStatus);
  return !viaOnlineFull;
}

/** `Payment` legado (checkout viejo, `lib/mercadopago.ts`) con plata o en un estado que no es «nada pasó». */
function legacyPaymentHasMoney(p: CancelMoneyInput["legacyPayment"]): boolean {
  if (!p) return false;
  return p.amountCents > 0 || (p.status !== "UNPAID" && p.status !== "FAILED");
}

/**
 * Bloqueos fail-closed de C-PP-M2 dentro del plazo, todos y en el orden de `CANCEL_BLOCK_ORDER`. `mp-off` y
 * `account-inactive` solo cuentan si hay plata PAID para reintegrar: sin plata no hace falta Mercado Pago para cancelar
 * (un consultorio sin cobro online también deja cancelar, prototipo «sin seña»).
 */
function cancelBlockers(m: CancelMoneyInput, now: Date): CancelBlockReason[] {
  const found = new Set<CancelBlockReason>();
  const paid = m.charges.filter((c) => c.status === "PAID");
  if (m.charges.some((c) => c.status === "AUTHORIZED")) found.add("charge-authorized");
  for (const c of paid) {
    const blocked = refundBlocker({
      status: c.status,
      mpStatus: c.mpStatus,
      refundState: c.refundState,
      requestedAt: c.refundRequestedAt,
      now,
    });
    if (blocked) found.add("refund-blocked");
    // Un valor que no es un entero 0 (basura, negativo o un parcial) no es «sin reintegro»: fail closed, como
    // `imputationBlocker`.
    if (!Number.isInteger(c.refundedCents) || c.refundedCents !== 0) found.add("partial-refund");
  }
  if (copagoCollectedManually(m)) found.add("manual-copago");
  if (m.insurerPaidAt != null) found.add("insurer-paid");
  if (legacyPaymentHasMoney(m.legacyPayment)) found.add("legacy-payment");
  if (paid.length > 0) {
    if (paid.some((c) => c.accountStatus !== "ACTIVE")) found.add("account-inactive");
    if (!m.mpEnabled) found.add("mp-off");
  }
  return CANCEL_BLOCK_ORDER.filter((r) => found.has(r));
}

/** «La seña» si todo lo cobrado son señas; «el pago» si hay un FULL o un pago libre imputado. */
function refundSubjectOf(charges: readonly SelfServiceChargeInput[]): RefundSubject {
  return charges.every((c) => c.status !== "PAID" || c.kind === "DEPOSIT") ? "deposit" : "payment";
}

/**
 * Ya avisó «no puedo ir» para ESTE horario. Misma regla que la respuesta de WhatsApp (M15, WA-D22): `patientReplyFor`
 * es el horario al que respondió; si el turno se movió después, el aviso es viejo y no cuenta.
 */
function notifiedFor(i: CancelModeInput): string | null {
  if (!i.patientCancelRequestedAt || !i.patientReplyFor) return null;
  return i.patientReplyFor.getTime() === i.scheduledFor.getTime() ? i.patientCancelRequestedAt.toISOString() : null;
}

/**
 * BC3 C-AUS4 · ¿cancelar AHORA es «tarde» para el portal? Fuera del plazo efectivo (`!isWithinWindow`, mismo borde `≥`
 * que `isLateCancel` de AUS-K) o reprogramado fuera de ese plazo (A1, «reprogramado tarde = tarde»). Sin plazo usable:
 * nunca tarde (D-AUS-6; `decideCancelMode` ya manda al consultorio con `window-off`). El server lo usa para decidir si
 * cotiza la pérdida (`PortalLatePenalty`) antes de llamar a `decideCancelMode`: una sola regla para las dos cosas.
 * A1 con `!== false` (como en `decideCancelMode`): un flag ausente no puede reabrir el reintegro.
 */
export function portalCancelIsLate(i: {
  scheduledFor: Date;
  now: Date;
  cancelMinMinutes: number | null;
  rescheduledOutsideCancelWindow: boolean;
}): boolean {
  if (!validWindow(i.cancelMinMinutes)) return false;
  return !isWithinWindow(i.scheduledFor, i.now, i.cancelMinMinutes) || i.rescheduledOutsideCancelWindow !== false;
}

/**
 * Bloqueos que frenan «Cancelar igual» (C-AUS4 `forfeit`): los de C-PP-M2 MENOS `mp-off` y `account-inactive`, que
 * solo cuentan para un reintegro (tarde no se reintegra nada; el link del cargo, si no se puede armar, queda para
 * cobrarlo a mano). Con cualquiera de los demás no se sabe bien qué plata hay (un cobro retenido, un reintegro en curso
 * o parcial, un copago cobrado a mano, la obra social, el `Payment` legado): lo resuelve el consultorio.
 */
function forfeitBlockers(m: CancelMoneyInput, now: Date): CancelBlockReason[] {
  return cancelBlockers(m, now).filter((r) => r !== "mp-off" && r !== "account-inactive");
}

/**
 * R4 · variante de «Cancelar» (la UI pinta esta y nada más). Orden:
 * 1. CANCELLED / COMPLETED / NO_SHOW o ya llegó (`attendingAt`, B5) → nada; ya empezó (`now ≥ scheduledFor`) → nada.
 * 2. PENDING → `contact` (C-PP-M2: elegible solo CONFIRMED; una reserva esperando el pago o sin confirmar la resuelve
 *    el consultorio, nunca un cancelar/reintegrar automático).
 * 3. Plazo NULL → `contact` (R10/E9, también en un turno de plan: con la autogestión apagada no hay «Avisar»; el
 *    prototipo «apagado» muestra solo WhatsApp y Llamar).
 * 4. Turno de plan → `notify` (decisión 7, C-PP-M4, E14), en plazo o no.
 * 5. Tarde (`portalCancelIsLate`: fuera del plazo efectivo del profesional, o reprogramado fuera de él, A1) — BC3 C-AUS4:
 *    - pérdida `whatsapp` (sin pagado de antemano ni multa, o sin calcular) → `whatsapp`: sin botón, nada se escribe;
 *    - pérdida `forfeit` → bloqueos de `forfeitBlockers` → `contact`; si no, `forfeit` («Cancelar igual»).
 * 6. En plazo: bloqueos de C-PP-M2 → `contact`.
 * 7. Con plata PAID → `refund` (monto exacto, R5); sin plata → `cancel` (C-PP-M2 sin cambios).
 */
export function decideCancelMode(i: CancelModeInput): CancelDecision {
  // `attendingAt != null` (B5): ya está en la sala. Con plazo 0 el horario «todavía no llegó» y sin esto se cancelaba
  // con reintegro después de «Llegó».
  if (i.status === "CANCELLED" || i.status === "COMPLETED" || i.status === "NO_SHOW" || i.attendingAt != null) {
    return { mode: null, reason: "not-active" };
  }
  if (i.now.getTime() >= i.scheduledFor.getTime()) return { mode: null, reason: "past" };
  if (i.status !== "CONFIRMED") return { mode: "contact", reason: "not-confirmed", blockers: [] };
  if (!validWindow(i.cancelMinMinutes)) return { mode: "contact", reason: "window-off", blockers: [] };

  if (i.isPlanBooking) {
    const notifiedAtIso = notifiedFor(i);
    return { mode: "notify", reason: "plan-booking", alreadyNotified: notifiedAtIso != null, notifiedAtIso };
  }

  if (portalCancelIsLate(i)) {
    const notifiedAtIso = notifiedFor(i);
    const facts: LateCancelFacts = {
      reason: "late",
      rescheduledLate: isWithinWindow(i.scheduledFor, i.now, i.cancelMinMinutes),
      alreadyNotified: notifiedAtIso != null,
      notifiedAtIso,
    };
    const p = i.latePenalty;
    if (p?.mode === "forfeit") {
      const blockers = forfeitBlockers(i.money, i.now);
      if (blockers.length > 0) return { mode: "contact", reason: "blocked", blockers };
      return {
        mode: "forfeit",
        ...facts,
        forfeitCents: p.forfeitCents,
        feeCents: p.feeCents,
        feeOwedCents: p.feeOwedCents,
        lines: [...p.lines],
        confirmLabel: p.confirmLabel,
      };
    }
    return { mode: "whatsapp", ...facts, ...lateCancelContact(i.clinicContact, i.scheduledFor) };
  }

  const blockers = cancelBlockers(i.money, i.now);
  if (blockers.length > 0) return { mode: "contact", reason: "blocked", blockers };

  const deadlineIso = windowDeadline(i.scheduledFor, i.cancelMinMinutes).toISOString();
  const refundCents = portalRefundCents(i.money.charges);
  if (refundCents > 0) {
    return {
      mode: "refund",
      reason: "in-window",
      refundCents,
      refundSubject: refundSubjectOf(i.money.charges),
      deadlineIso,
    };
  }
  return { mode: "cancel", reason: "in-window", deadlineIso };
}

/**
 * C-PP-M3 / D-PP-5 · «Cambiar día y horario». Sueltos y de plan por igual (decisión 7: el de plan mantiene sesión,
 * profesional y servicio; ninguno cambia de profesional ni de servicio, AUDIT §5.93). Orden:
 * 1. CANCELLED / COMPLETED / NO_SHOW o ya llegó (`attendingAt`, B5) → nada; ya empezó → nada.
 * 2. PENDING → `contact` (solo CONFIRMED).
 * 3. Plazo NULL → `contact` (R10).
 * 4. Ya usó los `PORTAL_RESCHEDULE_MAX` → `contact` con WhatsApp. Va antes que el plazo: es lo que no se arregla
 *    esperando. Un contador ilegible (negativo, decimal, NaN) cuenta como agotado: nunca un tercer cambio por un dato roto.
 * 5. Plazo sobre el horario ORIGINAL vencido → `contact`.
 */
export function decideReschedule(i: RescheduleInput): RescheduleVerdict {
  if (i.status === "CANCELLED" || i.status === "COMPLETED" || i.status === "NO_SHOW" || i.attendingAt != null) {
    return { kind: "unavailable", reason: "not-active" };
  }
  if (i.now.getTime() >= i.scheduledFor.getTime()) return { kind: "unavailable", reason: "past" };
  if (i.status !== "CONFIRMED") return { kind: "contact", reason: "not-confirmed" };
  if (!validWindow(i.rescheduleMinMinutes)) return { kind: "contact", reason: "window-off" };
  const used = i.reschedulesUsed;
  if (!Number.isInteger(used) || used < 0 || used >= PORTAL_RESCHEDULE_MAX) {
    return { kind: "contact", reason: "limit-reached" };
  }
  if (!isWithinWindow(i.scheduledFor, i.now, i.rescheduleMinMinutes)) return { kind: "contact", reason: "out-of-window" };
  return {
    kind: "allowed",
    remaining: PORTAL_RESCHEDULE_MAX - used,
    deadlineIso: windowDeadline(i.scheduledFor, i.rescheduleMinMinutes).toISOString(),
  };
}

/**
 * E4 · algún camino manda al consultorio → el DTO lleva WhatsApp y teléfono. BC3: `whatsapp` también (es «escribile
 * al consultorio» con el mensaje armado); `forfeit` no (tiene su botón). Una sola regla para K-SELF y MGA.
 */
export function needsClinicContact(c: CancelDecision, r: RescheduleVerdict): boolean {
  return c.mode === "notify" || c.mode === "contact" || c.mode === "whatsapp" || r.kind === "contact";
}

/**
 * Estado completo de la autogestión del turno. `needsClinicContact` (E4): algún camino manda al consultorio
 * («Avisar», «Escribile al consultorio», cambios agotados o fuera de plazo) → el DTO lleva WhatsApp y teléfono.
 */
export function buildSelfServiceState(cancel: CancelModeInput, reschedule: RescheduleInput): SelfServiceState {
  const c = decideCancelMode(cancel);
  const r = decideReschedule(reschedule);
  return {
    cancel: c,
    reschedule: r,
    needsClinicContact: needsClinicContact(c, r),
  };
}
