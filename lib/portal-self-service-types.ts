/**
 * [PP-K-SELF] Tipos de la autogestión del turno en el portal del paciente: cancelar, «Avisar que no puedo ir» y
 * «Cambiar día y horario». Puro (sin server-only, sin Prisma, sin React): lo importan las piezas de server de PP-W2/W3
 * (CXL `lib/portal-booking-cancel-internal.ts`, RSC `lib/portal-booking-reschedule-internal.ts`, MGA
 * `lib/portal-bookings-internal.ts`) y las páginas de W4.
 *
 * Por qué el server decide la variante (R4 del gate, 10-nov): la hoja «¿Cancelar tu turno?» mostraba «Te devolvemos la
 * seña» y después la acción fallaba por un bloqueo fail-closed de C-PP-M2 (copago cobrado a mano, cobro retenido…).
 * El paciente veía una promesa que el server no podía cumplir. Ahora el DTO trae `cancel.mode` y la UI pinta esa
 * variante y nada más; la action vuelve a evaluar lo mismo dentro de la tx (`Booking FOR UPDATE`) antes de escribir.
 *
 * Las fechas del DTO viajan como ISO (string): el DTO cruza de server a cliente y no depende de cómo serialice `Date`.
 */

/** `BookingStatus` de Prisma como string (no se importa el cliente de Prisma en un módulo puro). */
export type SelfServiceBookingStatus = "PENDING" | "CONFIRMED" | "CANCELLED" | "NO_SHOW" | "COMPLETED";

/** `PaymentStatus` de Prisma (estado del COPAGO del turno). */
export type SelfServiceCopagoStatus = "UNPAID" | "AUTHORIZED" | "PAID" | "REFUNDED" | "FAILED";

/** `OnlineChargeStatus` / `OnlineChargeKind` / `MpAccountStatus` de Prisma. */
export type SelfServiceChargeStatus = "ACTIVE" | "AUTHORIZED" | "PAID" | "REFUNDED" | "EXPIRED" | "CANCELLED";
export type SelfServiceChargeKind = "FULL" | "DEPOSIT" | "FREE";
export type SelfServiceMpAccountStatus = "ACTIVE" | "REAUTH_REQUIRED" | "DISCONNECTED";

/**
 * R4 · variante de «Cancelar» que manda el server:
 * - `refund`: dentro del plazo, con plata cobrada por Mercado Pago que se reintegra entera y sola (decisión 2, C-PP-M2);
 * - `cancel`: dentro del plazo y sin plata: se cancela y el horario queda libre;
 * - `notify`: «Avisar que no puedo ir» (fuera del plazo o turno de plan; C-PP-M4): no cancela ni reintegra;
 * - `contact`: «Escribile al consultorio» con WhatsApp y teléfono (plazo apagado, bloqueo fail-closed, sin confirmar);
 * - `whatsapp` (BC3, C-AUS4): TARDE sin pagado de antemano ni multa aplicable. Sin botón: el mensaje armado para WhatsApp,
 *   el número clickeable y el teléfono. Reemplaza a `notify` en los turnos sueltos (decisión 34);
 * - `forfeit` (BC3, C-AUS4): TARDE con pagado de antemano o multa. «Cancelar igual» con la pérdida armada en el server
 *   (`forfeitCents` / `feeCents` / `feeOwedCents`); al confirmar cancela SIN reintegro y el cargo se crea solo.
 * `notify` queda SOLO para los turnos de plan (E14). «Tarde» = fuera del plazo EFECTIVO del profesional del turno
 * (`effectiveBookingPolicy`, C-AUS1) o reprogramado fuera de ese plazo (A1).
 */
export type CancelMode = "refund" | "cancel" | "notify" | "contact" | "whatsapp" | "forfeit";

/**
 * Bloqueos fail-closed de C-PP-M2 (D-PP-7). Con cualquiera de estos, dentro del plazo, el portal NO cancela: manda al
 * consultorio. Se evalúan todos (la action los loguea; la UI muestra el primero en este orden).
 * - `manual-copago`: copago PAID/AUTHORIZED/REFUNDED que no vino de un FULL cobrado por Mercado Pago;
 * - `insurer-paid`: `insurerPaidAt` (la obra social ya liquidó el turno);
 * - `legacy-payment`: `Payment` legado (checkout viejo) con plata o en un estado distinto de UNPAID/FAILED;
 * - `charge-authorized`: un cobro AUTHORIZED cuyo turno efectivo es este (la plata está retenida, no se sabe si entra);
 * - `refund-blocked`: un cobro PAID con `refundBlocker` (en disputa o con un reintegro en curso);
 * - `mp-off`: hay plata para reintegrar y `MP_CONNECT_MODE` está apagado;
 * - `account-inactive`: hay plata para reintegrar y la cuenta de Mercado Pago que la cobró no está ACTIVE.
 */
export type CancelBlockReason =
  | "manual-copago"
  | "insurer-paid"
  | "legacy-payment"
  | "charge-authorized"
  | "refund-blocked"
  /**
   * Fixer de PP-W2: el cobro ya tuvo un reintegro PARCIAL en Mercado Pago (`chargeFlagsOf(...).refundedCents > 0`, F4: MP
   * lo informa como `approved` sin transición). El reintegro automático es TOTAL con la clave fija: devolvería de más o
   * MP lo rechazaría. Lo resuelve el consultorio.
   */
  | "partial-refund"
  | "mp-off"
  | "account-inactive";

/** Orden de prioridad de los bloqueos (el primero es el que ve el paciente). */
export const CANCEL_BLOCK_ORDER: readonly CancelBlockReason[] = [
  "charge-authorized",
  "refund-blocked",
  "partial-refund",
  "manual-copago",
  "insurer-paid",
  "legacy-payment",
  "account-inactive",
  "mp-off",
];

/**
 * Por qué la autogestión no está disponible o manda al consultorio (cancelar y reprogramar):
 * - `not-active`: CANCELLED, COMPLETED o NO_SHOW, o el paciente ya llegó (`attendingAt`, B5): no hay nada que ofrecer;
 * - `past`: el horario ya llegó;
 * - `not-confirmed`: PENDING (reserva del turnero esperando el pago, o un turno sin confirmar): va al consultorio;
 * - `window-off`: el plazo del consultorio está en NULL (R10/E9, «Escribile al consultorio»);
 * - `out-of-window`: ya pasó el plazo;
 * - `limit-reached`: ya se reprogramó `PORTAL_RESCHEDULE_MAX` veces (D-PP-5);
 * - `plan-booking`: turno de plan (decisión 7: no se cancela; se avisa);
 * - `rescheduled-late`: el paciente lo reprogramó cuando ya estaba fuera del plazo de cancelar (A1): no se cancela
 *   solo aunque el horario nuevo esté en plazo; se avisa;
 * - `blocked`: bloqueo fail-closed de C-PP-M2 (ver `blockers`).
 */
export type SelfServiceReason =
  | "not-active"
  | "past"
  | "not-confirmed"
  | "window-off"
  | "out-of-window"
  | "limit-reached"
  | "plan-booking"
  | "rescheduled-late"
  | "blocked";

/**
 * Qué se reintegra: `deposit` si todo lo cobrado son señas (copy «la seña»), `payment` si hay un FULL o un pago libre
 * imputado al turno (copy «el pago»).
 */
export type RefundSubject = "deposit" | "payment";

/**
 * Un audit `booking.portal.reschedule` tal como lo lee el server (contrato de RSC, PP-W1-FIX → W2): el horario del que
 * se movió (`payload.fromScheduledFor`, ISO) y cuándo (`AuditLog.createdAt`). Acepta string porque el payload es JSON.
 */
export type PortalRescheduleAudit = { fromScheduledFor: Date | string | null; createdAt: Date | string | null };

/** Resultado de `decideCancelMode` (serializable: va tal cual en el DTO). */
export type CancelDecision =
  | { mode: null; reason: "not-active" | "past" }
  | {
      mode: "refund";
      reason: "in-window";
      /** R5: monto EXACTO que se reintegra (Σ de los cobros PAID efectivos), nunca la seña teórica. */
      refundCents: number;
      refundSubject: RefundSubject;
      /** Hasta cuándo se puede cancelar (ISO): `scheduledFor − portalCancelMinMinutes`. */
      deadlineIso: string;
    }
  | { mode: "cancel"; reason: "in-window"; deadlineIso: string }
  | {
      mode: "notify";
      reason: "plan-booking" | "out-of-window" | "rescheduled-late";
      /** Ya avisó para ESTE horario (`patientCancelRequestedAt` con `patientReplyFor = scheduledFor`). */
      alreadyNotified: boolean;
      /** Cuándo avisó (ISO), solo si `alreadyNotified`. */
      notifiedAtIso: string | null;
    }
  | {
      mode: "contact";
      reason: "window-off" | "not-confirmed" | "blocked";
      /** Vacío salvo con `reason: "blocked"`; ordenado por `CANCEL_BLOCK_ORDER`. */
      blockers: CancelBlockReason[];
    }
  | ({
      /** BC3 C-AUS4: tarde sin pagado de antemano ni multa → sin botón; WhatsApp con el mensaje armado y el teléfono. */
      mode: "whatsapp";
    } & LateCancelFacts &
      LateCancelContactView)
  | ({
      /** BC3 C-AUS4: tarde con pagado de antemano o multa → «Cancelar igual» con la pérdida armada en el server. */
      mode: "forfeit";
    } & LateCancelFacts &
      PortalForfeit);

/** Lo común de las dos variantes tardías (C-AUS4). */
export type LateCancelFacts = {
  reason: "late";
  /** A1: es tarde porque lo reprogramó fuera del plazo de cancelar (el horario nuevo puede estar lejos). */
  rescheduledLate: boolean;
  /** Ya avisó «no puedo ir» para ESTE horario (WhatsApp del turno o el portal), como en `notify`. */
  alreadyNotified: boolean;
  notifiedAtIso: string | null;
};

/**
 * Modo `whatsapp` (AUS-MAIL `lateCancelContact`): el mensaje SIN servicio, profesional ni paciente (solo día y hora,
 * `[AUS-PT10]`), el `wa.me` solo con un celular AR válido y el teléfono. La UI los pinta tal cual (con «Copiar»).
 */
export type LateCancelContactView = {
  message: string;
  whatsappHref: string | null;
  whatsappLabel: string | null;
  phoneHref: string | null;
  phoneLabel: string | null;
};

/**
 * La pérdida de `forfeit` (C-AUS4), armada en el server con `patientLatePenalty` (AUS-K) y el copy único de
 * `BOOKING_FEE_COPY`: la hoja la muestra tal cual y la reenvía como `expected` (R5: si cambió, `stale`).
 *  - `forfeitCents`: lo pagado de antemano que se pierde (sin reintegro);
 *  - `feeCents`: la multa entera; `feeOwedCents`: lo que queda por pagar después de descontar lo pagado (la mayor, C-AUS2);
 *  - `lines`: «Perdés la seña de $X.» / «Se te cobra un cargo de $Y.» (`BOOKING_FEE_COPY.patientPenaltyLines`);
 *  - `confirmLabel`: «Cancelar igual» (`BOOKING_FEE_COPY.cancelAnyway`).
 * El copy viaja armado para que el portal no cargue `lib/booking-fees-types` (zod) en su bundle (techo 125 kB, §G-4).
 */
export type PortalForfeit = {
  forfeitCents: number;
  feeCents: number;
  feeOwedCents: number;
  lines: string[];
  confirmLabel: string;
};

/**
 * Lo que el server calculó para «si cancela tarde AHORA» (C-AUS4): `whatsapp` o `forfeit` con la pérdida. null = no se
 * calculó (el turno no es tarde, es de plan o no está CONFIRMED); si igual llega a la rama tardía, cuenta como `whatsapp`
 * (fail-closed: sin botón, nada se escribe).
 */
export type PortalLatePenalty = { mode: "whatsapp" } | ({ mode: "forfeit" } & PortalForfeit);

/** Resultado de `decideReschedule` (serializable). */
export type RescheduleVerdict =
  | { kind: "unavailable"; reason: "not-active" | "past" }
  | {
      kind: "allowed";
      /** Cambios que quedan contando el que se está por hacer (1 o 2; D-PP-5 lo muestra). */
      remaining: number;
      /** Hasta cuándo se puede cambiar (ISO): `scheduledFor ORIGINAL − portalRescheduleMinMinutes`. */
      deadlineIso: string;
    }
  | { kind: "contact"; reason: "window-off" | "out-of-window" | "limit-reached" | "not-confirmed" };

/**
 * Un cobro EFECTIVO del turno (`effectiveBookingWhere(B)`: los del turno sin imputar a otro + los imputados a él),
 * en cualquier estado. Lo arma el server; acá no se filtra por turno.
 */
export type SelfServiceChargeInput = {
  id: string;
  kind: SelfServiceChargeKind;
  status: SelfServiceChargeStatus;
  amountCents: number;
  /** Lo que acreditó Mercado Pago; si falta, cuenta `amountCents` (misma regla que `beginChargeRefundInTx`). */
  paidAmountCents: number | null;
  /** Para `refundBlocker` (`lib/online-charge-imputation-logic.ts`). */
  mpStatus: string | null;
  refundState: "requested" | "failed" | null;
  refundRequestedAt: string | null;
  /** `chargeFlagsOf(...).refundedCents` (F4): > 0 = ya hubo un reintegro parcial → bloqueo `partial-refund`. */
  refundedCents: number;
  /** Estado de la cuenta de Mercado Pago que lo cobró. */
  accountStatus: SelfServiceMpAccountStatus;
};

/** Datos de plata del turno que mira C-PP-M2 (columnas del Booking + cobros efectivos + `Payment` legado). */
export type CancelMoneyInput = {
  copagoStatus: SelfServiceCopagoStatus;
  /** `Booking.copagoPaymentMethod` (`BookingPaymentMethod`), como string. */
  copagoPaymentMethod: string | null;
  /** `Booking.copagoCollectedById`: con valor, alguien del equipo lo cobró a mano. */
  copagoCollectedById: string | null;
  insurerPaidAt: Date | null;
  /** `Payment` legado del turno (1:1), si existe. */
  legacyPayment: { status: SelfServiceCopagoStatus; amountCents: number } | null;
  charges: SelfServiceChargeInput[];
  /** `MP_CONNECT_MODE` prendido. */
  mpEnabled: boolean;
};

export type CancelModeInput = {
  status: SelfServiceBookingStatus;
  scheduledFor: Date;
  now: Date;
  /**
   * `Booking.attendingAt` («Llegó», B5 del revisor de W1). Con valor el paciente está en el consultorio: no se cancela
   * ni se reprograma desde el portal aunque el plazo sea 0 y el horario todavía no haya llegado (si no, podía cancelar
   * con reintegro sentado en la sala).
   */
  attendingAt: Date | null;
  /**
   * A1 (ALTO, revisor de W1): el paciente reprogramó este turno desde el portal cuando ya estaba FUERA del plazo de
   * cancelar (`rescheduledOutsideCancelWindow` sobre los audits `booking.portal.reschedule`). Con `true`, lo que sería
   * `refund` o `cancel` en plazo pasa a `notify` (`rescheduled-late`). Sin esto, con cancelar 24 h y reprogramar 12 h,
   * un turno a 20 h se movía a 10 días y ahí se cancelaba con reintegro: reprogramar salteaba el plazo de cancelar.
   */
  rescheduledOutsideCancelWindow: boolean;
  /**
   * Plazo EFECTIVO para cancelar del profesional del turno (BC3 C-AUS1: `COALESCE(PractitionerBookingPolicy,
   * Tenant.portalCancelMinMinutes)`, `effectiveBookingPolicy`). NULL = apagado (R10 / D-AUS-13).
   */
  cancelMinMinutes: number | null;
  /** `Booking.programId != null`. */
  isPlanBooking: boolean;
  /** `Booking.patientCancelRequestedAt` / `patientReplyFor` (C-PP-M4 escribe los dos, como WhatsApp). */
  patientCancelRequestedAt: Date | null;
  patientReplyFor: Date | null;
  money: CancelMoneyInput;
  /**
   * BC3 C-AUS4: la pérdida si cancela tarde AHORA (la arma el server: lo pagado de antemano + la multa que aplicaría).
   * Solo se mira en la rama tardía; null ahí = `whatsapp`.
   */
  latePenalty: PortalLatePenalty | null;
  /** BC3 C-AUS4: WhatsApp y teléfono públicos del consultorio para el modo `whatsapp` (`lateCancelContact`). */
  clinicContact: ClinicContactAccess | null;
};

export type RescheduleInput = {
  status: SelfServiceBookingStatus;
  /** El horario ORIGINAL (el que tiene hoy el turno), no el destino. */
  scheduledFor: Date;
  now: Date;
  /** `Booking.attendingAt` («Llegó»): con valor, nada (B5; mismo criterio que `CancelModeInput.attendingAt`). */
  attendingAt: Date | null;
  /** Plazo EFECTIVO para reprogramar del profesional del turno (BC3 C-AUS1 / D-AUS-5). NULL = apagado (R10). */
  rescheduleMinMinutes: number | null;
  /** Reprogramaciones del paciente ya hechas sobre este turno (audit `booking.portal.reschedule`). */
  reschedulesUsed: number;
};

/**
 * E4 · accesos directos al consultorio (WhatsApp y teléfono) como DATOS, no como copy: la UI arma el link
 * (`wa.me/<e164>` / `tel:`) y el ícono. Los dos pueden faltar; si faltan los dos, la UI muestra solo el texto.
 */
export type ClinicContactAccess = { whatsapp: string | null; phone: string | null };

/** Estado de autogestión de un turno (la parte que decide este módulo). */
export type SelfServiceState = {
  cancel: CancelDecision;
  reschedule: RescheduleVerdict;
  /** E4: hay que mostrar WhatsApp y teléfono (algún camino manda al consultorio). */
  needsClinicContact: boolean;
};

/**
 * DTO del turno para la autogestión del portal y de la gestión del invitado (C-PP4, C-PP6: allow-list). Nunca DNI,
 * teléfono ni email del paciente, cobertura, notas, plan, documentos ni nada clínico. Lo arma MGA; `selfService` sale
 * de `buildSelfServiceState`.
 */
export type SelfServiceBookingDTO = {
  bookingId: string;
  scheduledForIso: string;
  durationMin: number;
  status: SelfServiceBookingStatus;
  serviceName: string;
  /** Nombre público del profesional. */
  practitionerName: string;
  locationName: string | null;
  locationAddress: string | null;
  /** `Booking.onlineDepositCents`: lo que ya pagó online (seña o pagos del plan asignados). */
  paidOnlineCents: number;
  isPlanBooking: boolean;
  selfService: SelfServiceState;
  /** Solo si `selfService.needsClinicContact`; si no, null (no se manda lo que no se usa). */
  clinicContact: ClinicContactAccess | null;
};
