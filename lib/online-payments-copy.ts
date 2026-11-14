/**
 * [TP-P5] Copy de T5 (cobros online con la cuenta de Mercado Pago del vendedor, ADR-026): una sola fuente para el
 * vocabulario de §25.10 y los textos literales del brief (C-TP7 campana, C-TP9 links, §25.5 turnero, §25.8 cobro).
 *
 * Vocabulario (tabla literal de §25.10; lo hace cumplir `tests/unit/online-payments-copy.test.ts` sobre los archivos
 * de T5):
 *   - **seña**: lo que se paga antes · **pago**: lo que hace el paciente · **cobro**: lo que registra el consultorio;
 *   - **link de pago**: nunca la palabra de la API de MP para el checkout ni la del vale de descuento (TP-UI-D1: también
 *     en el switch de delegación);
 *   - **reintegro**: nunca el sinónimo que usa el webhook legado (hallazgo 17 de §25.2; el legado queda como está por
 *     AUDIT §5.4);
 *   - **Mercado Pago**: siempre completo. Única abreviatura: el badge «Pagado MP» de la card de la agenda (TP-UI-D4),
 *     que no entra de otra forma en una card de 15 minutos; su nombre accesible sí lo dice completo;
 *   - **Secretaría**, con tilde, como en la app (`lib/tenant-plan-usage-logic.ts`).
 *
 * Puro y client-safe: lo importan la card de la agenda (techo de `/agenda` +0,3 kB, §25.11), el turnero, `/pagar`,
 * el drawer, /cobros, Configuración, los emails y la campana. Por eso solo depende de `lib/datetime-ar.ts` (sin
 * imports) y nada de `server-only`, Prisma ni React. Los tipos de estado son unions de string a propósito (como
 * `lib/online-charge-logic.ts`, TP-P3): los enums de M18 no existen hasta T5b y este módulo no puede esperar.
 */
import { toARDateKey, toARDow, toARMinutes } from "@/lib/datetime-ar";

/** Tabla de §25.10, para quien necesite la palabra (y para que el test fije la tabla). */
export const ONLINE_PAYMENTS_VOCAB = {
  deposit: "seña",
  payment: "pago",
  charge: "cobro",
  paymentLink: "link de pago",
  refund: "reintegro",
  mercadoPago: "Mercado Pago",
  secretary: "Secretaría",
} as const;

// ── Estados ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** = `ChargeStatus` de C-TP7 (enum `OnlineChargeStatus` de M18). */
export type OnlineChargeStatusValue = "ACTIVE" | "AUTHORIZED" | "PAID" | "REFUNDED" | "EXPIRED" | "CANCELLED";
export type OnlineChargeKindValue = "FULL" | "DEPOSIT" | "FREE";
export type OnlineChargeOriginValue = "TURNERO" | "LINK";

/**
 * Estado del cobro en /cobros, Facturación y el drawer. «Pendiente de pago» es el texto que ya ve el hold del turnero
 * (QA manual 4 de T5); AUTHORIZED es el pago retenido que MP todavía no acreditó.
 */
export const CHARGE_STATUS_LABEL: Readonly<Record<OnlineChargeStatusValue, string>> = {
  ACTIVE: "Pendiente de pago",
  AUTHORIZED: "En proceso",
  PAID: "Pagado",
  REFUNDED: "Reintegrado",
  EXPIRED: "Vencido",
  CANCELLED: "Anulado",
};

export const CHARGE_KIND_LABEL: Readonly<Record<OnlineChargeKindValue, string>> = {
  FULL: "Total",
  DEPOSIT: "Seña",
  FREE: "Sin turno",
};

export const CHARGE_ORIGIN_LABEL: Readonly<Record<OnlineChargeOriginValue, string>> = {
  TURNERO: "Turnero",
  LINK: "Link de pago",
};

/** Estado del pago según MP (`mpStatus`, los valores del CHECK `OnlineCharge_mpStatus_check` de M18). */
export const MP_STATUS_LABEL: Readonly<Record<string, string>> = {
  approved: "Aprobado",
  authorized: "Autorizado",
  pending: "Pendiente",
  in_process: "En proceso",
  in_mediation: "En disputa",
  rejected: "Rechazado",
  cancelled: "Cancelado",
  refunded: "Reintegrado",
  charged_back: "Contracargo",
};
export const MP_STATUS_UNKNOWN = "Sin informar";

/**
 * Medio de pago (`payment_type_id` de MP). `ticket` es el pago en efectivo en un local (Rapipago, Pago Fácil): MP le
 * dice de otra forma, pero acá es «Efectivo». El turnero REQUIRED no lo ofrece (TP-D15); un link sí puede recibirlo.
 */
export const MP_PAYMENT_TYPE_LABEL: Readonly<Record<string, string>> = {
  credit_card: "Tarjeta de crédito",
  debit_card: "Tarjeta de débito",
  prepaid_card: "Tarjeta prepaga",
  account_money: "Dinero en cuenta de Mercado Pago",
  digital_currency: "Crédito de Mercado Pago",
  digital_wallet: "Billetera virtual",
  bank_transfer: "Transferencia",
  ticket: "Efectivo",
  atm: "Cajero automático",
};

/** Marca de la tarjeta (`payment_method_id`). Solo las de Argentina que vale la pena nombrar; el resto, sin marca. */
export const MP_CARD_BRAND_LABEL: Readonly<Record<string, string>> = {
  visa: "Visa",
  debvisa: "Visa",
  master: "Mastercard",
  debmaster: "Mastercard",
  maestro: "Maestro",
  amex: "American Express",
  naranja: "Naranja",
  cabal: "Cabal",
  debcabal: "Cabal",
  argencard: "Argencard",
  cencosud: "Cencosud",
  tarshop: "Tarjeta Shopping",
  cordobesa: "Cordobesa",
  diners: "Diners",
};
export const MP_METHOD_FALLBACK = "Mercado Pago";

// ── Comprobante (TP-D20 / TP-UI-D11) ────────────────────────────────────────────────────────────────────────────────

export const RECEIPT_COPY = {
  title: "Comprobante",
  operation: "N° de operación",
  date: "Fecha",
  amount: "Monto",
  method: "Medio de pago",
  installments: "Cuotas",
  status: "Estado",
  account: "Acreditado en",
  refunded: "Reintegrado el",
  oneInstallment: "En un pago",
  manyInstallments: (n: number) => `${n} cuotas`,
  practitionerAccount: (name: string) => `Mercado Pago de ${name}`,
  clinicAccount: "Mercado Pago del consultorio",
} as const;

// ── Turno: agenda y drawer (§25.10) ─────────────────────────────────────────────────────────────────────────────────

/** Mini-badge de la card (TP-UI-D4: solo estos dos). El nombre accesible lo dice completo. */
export const MONEY_BADGE_COPY = {
  deposit: { label: "Seña", aria: (amount: string) => `Seña pagada por Mercado Pago: ${amount}` },
  paidMp: { label: "Pagado MP", aria: "Pagado por Mercado Pago" },
} as const;

export const BOOKING_MONEY_COPY = {
  depositPaid: (amount: string) => `Seña pagada · ${amount}`,
  remaining: (amount: string) => `Por cobrar · ${amount}`,
  paidOnline: "Pagado por Mercado Pago",
  refundedOnline: "Reintegrado por Mercado Pago",
  receipt: "Comprobante",
  generateLink: "Generar link de pago",
  newLink: "Nuevo link de pago",
  sendLink: "Enviar link de pago",
  copy: "Copiar",
  whatsapp: "WhatsApp",
  cancelLink: "Anular",
  linkReady: "Link listo",
} as const;

/** §25.8: cobro a mano sobre un turno con plata online (literales). */
export const ONLINE_COLLECT_COPY = {
  mercadoPagoLocked: "Este turno se pagó por Mercado Pago: el cobro no se cambia a mano.",
  mercadoPagoInFlight: "Hay un pago de Mercado Pago en proceso: esperá a que se resuelva.",
  deleteWithOnlineCharge: "Este turno tiene un cobro online: cancelalo en vez de archivarlo.",
} as const;

// ── Links de pago (C-TP9, literales) ────────────────────────────────────────────────────────────────────────────────

export const PAYMENT_LINK_COPY = {
  notDelegated: (name: string) => `${name} no autorizó links de pago a su Mercado Pago.`,
  noAccount: (name: string) => `${name} no tiene Mercado Pago conectado.`,
  reauth: (name: string) => `El Mercado Pago de ${name} necesita reconectarse.`,
  alreadyPaid: "Este turno ya está cobrado.",
  liveLinkExists: "Ya hay un link de pago activo para este turno: anulalo antes de generar otro.",
  amountRange: "El monto tiene que ser de $ 1 a $ 1.000.000.",
  depositTooHigh: "La seña tiene que ser menor que lo que falta cobrar.",
  depositAlreadyPaid: "Este turno ya tiene una seña pagada: generá el link por lo que falta.",
  preferenceFailed: "No pudimos crear el link en Mercado Pago. Probá de nuevo en unos minutos.",
  inFlight: "Hay un pago en proceso: esperá a que Mercado Pago lo resuelva.",
  conceptWarning: "No pongas datos clínicos en el concepto: lo ven el paciente y Mercado Pago.",
  noEmail: (name: string) => `${name} no tiene email cargado.`,
  // PP (diseño planpay §2.2, fila 80): el link de un TURNO del plan desde el staff, con el pago del plan vivo.
  planLinkLive: "Hay un link de pago del plan vivo: anulalo primero.",
  planPaymentInFlight: "Hay un pago del plan en proceso: esperá a que Mercado Pago lo resuelva.",
} as const;

const AR_WEEKDAY_SHORT = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"] as const;

/**
 * Concepto por default de un link con turno (TP-UI-D12): «Turno del lun 20/10 a las 10:00», **sin el servicio** (el
 * concepto lo ven el paciente y Mercado Pago; un servicio puede ser un dato clínico). Día y hora en AR por
 * `lib/datetime-ar.ts`: un turno de las 23:30 AR es del día siguiente en UTC.
 */
export function defaultLinkConcept(startsAt: Date | string): string {
  const when = bookingWhenLabel(startsAt);
  return when ? `Turno del ${when}` : "Turno";
}

/**
 * «lun 20/10 a las 10:00» en hora AR (CF5): el «cuándo» de un turno en el copy de la imputación y el reintegro («pasa al
 * turno del …», «Este pago cubre el turno del …»). Misma forma que el concepto del link (TP-UI-D12), sin el servicio.
 * Fecha inválida → "".
 */
export function bookingWhenLabel(startsAt: Date | string): string {
  const d = typeof startsAt === "string" ? new Date(startsAt) : startsAt;
  if (Number.isNaN(d.getTime())) return "";
  const [, mm, dd] = toARDateKey(d).split("-");
  const min = toARMinutes(d);
  const hh = String(Math.floor(min / 60)).padStart(2, "0");
  const mi = String(min % 60).padStart(2, "0");
  return `${AR_WEEKDAY_SHORT[toARDow(d)]} ${dd}/${mm} a las ${hh}:${mi}`;
}

// ── Turnero (§25.5 / §25.10) ────────────────────────────────────────────────────────────────────────────────────────

export const TURNERO_PAYMENT_COPY = {
  payLater: "Reservar y pagar en el consultorio",
  payNow: "Pagar ahora con Mercado Pago",
  depositNow: "Seña a pagar ahora",
  restAtClinic: "Resto en el consultorio",
  requiredUnavailable: "No pudimos abrir Mercado Pago. Probá de nuevo en unos minutos.",
  optionalUnavailable: "No pudimos abrir Mercado Pago: lo pagás en el consultorio.",
  depositPaid: "Seña pagada",
  paid: "Pagado",
  refunded: "Reintegrado",
} as const;

// ── Cuentas y Configuración (§25.10) ────────────────────────────────────────────────────────────────────────────────

/** Estado de una cuenta de Mercado Pago conectada (`MpAccount.status` de M18) más «sin cuenta». */
export const MP_ACCOUNT_STATUS_LABEL = {
  ACTIVE: "Conectada",
  REAUTH_REQUIRED: "Necesita reconectarse",
  DISCONNECTED: "Desconectada",
  NONE: "Sin conectar",
} as const;

export const MP_CONNECT_COPY = {
  onlinePaymentsTab: "Cobros online",
  myMpTab: "Mi Mercado Pago",
  chargeOnlineSwitch: "¿Cobrás el turno online?",
  allowBookWithoutPaying: "Permitir reservar sin pagar",
  howMuch: "¿Cuánto se cobra online?",
  useClinicAccount: "Usar la cuenta del consultorio para los profesionales sin Mercado Pago",
  clinicAccountCard: "Cuenta del consultorio",
  practitionersCard: "Profesionales",
  delegationSwitch: "Permitir que la Secretaría y los administradores generen links de pago a mi cuenta",
  badgeSandbox: "Cuenta de prueba",
  badgeFake: "Simulador local",
  reauthTitle: "Reconectá tu Mercado Pago",
  reauthBody: "El acceso de la app a tu cuenta venció: hasta que lo reconectes, el turnero reserva sin cobro online.",
} as const;

/** Aviso de Configuración: «{n} profesionales sin Mercado Pago conectado» (con el singular bien). */
export function missingMpAccountsNotice(n: number): string {
  return `${n} ${n === 1 ? "profesional" : "profesionales"} sin Mercado Pago conectado`;
}

// ── Campana (C-TP7, literales) ──────────────────────────────────────────────────────────────────────────────────────

export const ONLINE_PAYMENT_NOTIFICATION_COPY = {
  paymentTitle: (amount: string) => `Pago recibido · ${amount}`,
  depositTitle: (amount: string) => `Seña recibida · ${amount}`,
  duplicateTitle: (amount: string) => `Pago duplicado · ${amount}`,
  duplicateBody: "El turno ya estaba cobrado: revisá el reintegro en Mercado Pago.",
  cancelledBookingTitle: (amount: string) => `Pago de un turno cancelado · ${amount}`,
  cancelledBookingBody: "si corresponde, reintegralo desde Mercado Pago.",
  // CF4 (E2, decisión 16 de Martin; reemplaza «Pago recibido (reserva vencida) · revisá que el horario siga libre» de
  // TP-D24): el pago llegó fuera de término o el horario ya no estaba libre → no hay turno. Lo emite
  // `lib/mp-connect/consume.ts` (cuerpo = `<servicio> · <paciente>. ` + esto).
  lateHoldTitle: (amount: string) => `Pago recibido fuera de término · ${amount}`,
  // CF5 (D-CF5-2..7): la app ya imputa y reintegra (Cobros); antes decía «Reintegralo desde Mercado Pago o escribile al
  // paciente para darle otro horario».
  lateHoldBody: "No se asignó turno. Imputalo a otro turno del paciente con el mismo profesional, o reintegralo desde Cobros.",
  // CF5 (D-CF5-9/11): el profesional bloqueó el horario (bloqueo, día cerrado, horario especial) mientras el paciente
  // pagaba. Lo emite el consumidor con `cancelReason = slot_blocked` o `flags.lapsed = blocked`.
  blockedHoldTitle: (amount: string) => `Pago de un horario bloqueado · ${amount}`,
  blockedHoldBody:
    "El horario se bloqueó mientras el paciente pagaba: no se asignó turno. Imputalo a otro turno del paciente o reintegralo desde Cobros.",
  // CF5 (D-CF5-8): el único reintegro automático, el del segundo pago de MP sobre el mismo cobro.
  duplicateRefundedTitle: (amount: string) => `Pago duplicado reintegrado · ${amount}`,
  duplicateRefundedBody: "El paciente pagó dos veces: el segundo pago se reintegró solo.",
  // CF5 (INT, hallazgo de MPW): «Reintegrar» de Cobros devuelve el pago PRINCIPAL del cobro, no el duplicado; mandar ahí
  // podía reintegrar los dos. El duplicado se reintegra desde Mercado Pago (y el cron lo sigue reintentando 7 días).
  duplicateRefundFailedBody: "No pudimos reintegrarlo solo: lo seguimos intentando. Si querés hacerlo ya, reintegralo desde Mercado Pago (no desde Cobros: eso devuelve el pago bueno).",
  // CF5: turno muerto (CANCELLED / NO_SHOW) + pago. Reemplaza «si corresponde, reintegralo desde Mercado Pago».
  deadPaidBody: "El turno no se reactivó. Imputalo a otro turno del paciente o reintegralo desde Cobros.",
  cancelledLinkTitle: (amount: string) => `Pago de un link anulado · ${amount}`,
  mismatchTitle: (amount: string) => `Pago con monto distinto · ${amount}`,
  mismatchBody: (expected: string) => `Esperábamos ${expected}. Revisalo en Mercado Pago.`,
  refundTitle: (amount: string) => `Reintegro registrado · ${amount}`,
  disputeTitle: (amount: string) => `Pago en disputa · ${amount}`,
  linkBody: (patient: string) => `Link de pago · ${patient}`,
} as const;

// ── CF5: imputar y reintegrar (cf5-design-mon §3.1, literales) ──────────────────────────────────────────────────────

/**
 * Imputar un pago a otro turno del MISMO paciente y profesional (D-CF5-2..6). `amount`, `rest` y `owed` llegan ya
 * formateados con `formatARS`; `when` con `bookingWhenLabel` («lun 20/10 a las 10:00»).
 */
export const IMPUTE_COPY = {
  action: "Imputar a un turno",
  title: "Imputar el pago a otro turno",
  lead: (amount: string, pro: string) => `${amount} con ${pro}. Elegí el turno impago al que corresponde.`,
  fitExact: "Lo cubre entero",
  fitPartial: (rest: string) => `Queda ${rest} por cobrar`,
  fitExcess: (owed: string) => `El pago supera lo que falta (${owed})`,
  confirmTitle: "¿Imputar el pago?",
  confirmLabel: "Imputar",
  confirmBody: (amount: string, when: string, rest: string | null) =>
    `${amount} pasa al turno del ${when}. ${rest ? `Queda ${rest} por cobrar.` : "El turno queda pagado."} No se puede deshacer.`,
  done: (when: string) => `Pago imputado al turno del ${when}`,
  empty: "No hay turnos impagos de este paciente con este profesional.",
  stale: "Ese turno cambió. Recargamos la lista.",
  excess: "El pago supera lo que falta cobrar de ese turno. Elegí otro turno o reintegralo.",
  otherPractitioner:
    "Solo se imputa a un turno del mismo profesional. Si es de otro, reintegralo y que el paciente reserve con ese profesional.",
  alreadyImputed: "Este pago ya se imputó a otro turno.",
  notPaid: "Este pago no está acreditado.",
  /** H-STAFF3-1 (F11 del diseño de PLANPAY): un pago del plan (`programId`) se reparte por asignaciones (M28). */
  planCharge: "Un pago del plan no se imputa a un turno: ya cubre los turnos del plan.",
  sourceLive: "Este pago es de un turno vigente: no se puede mover.",
  sourceCollected: "El turno de origen se cobró en el consultorio: reintegrá la seña en vez de imputarla.",
  disputed: "Hay un reclamo abierto en Mercado Pago: resolvelo desde Mercado Pago.",
  partialRefund: "Este pago tiene un reintegro parcial en Mercado Pago: no se puede imputar.",
  refundPending: "Hay un reintegro en curso.",
  inFlight: "Hay un pago de Mercado Pago en proceso para ese turno.",
  notLive: "Ese turno ya no está por cobrar. Elegí otro.",
} as const;

/** De dónde vino un pago imputado, visto desde el turno destino (`ChargeImputationView` «in»). */
export const IMPUTATION_VIEW_COPY = {
  fromBooking: (when: string) => `Turno del ${when}`,
  fromFreeLink: "Link de pago sin turno",
  fromUnknown: "Otro turno",
} as const;

/** Reintegrar desde la app (D-CF5-7: siempre total, solo el dueño de la cuenta). */
export const REFUND_COPY = {
  action: "Reintegrar",
  confirmTitle: (amount: string) => `¿Reintegrar ${amount}?`,
  confirmLabel: "Reintegrar",
  confirmBody: "Mercado Pago le devuelve el pago entero al paciente. No se puede deshacer.",
  imputedWarning: (when: string) => `Este pago cubre el turno del ${when}: si lo reintegrás, ese turno vuelve a quedar por cobrar.`,
  done: (amount: string) => `Reintegro hecho: Mercado Pago ya le devolvió ${amount}.`,
  requested: "Pedimos el reintegro: Mercado Pago lo confirma en unos minutos.",
  failed: (why: string) => `Mercado Pago no hizo el reintegro (${why}). Probá de nuevo o hacelo desde Mercado Pago.`,
  ownerPractitioner: (pro: string) => `Lo reintegra ${pro} desde Cobros o desde su Mercado Pago.`,
  ownerClinic: "Lo reintegra el Titular desde Cobros (con la verificación en dos pasos) o desde Mercado Pago.",
  disconnected: "La cuenta de Mercado Pago está desconectada: reintegralo desde Mercado Pago.",
  reauth: "Reconectá tu Mercado Pago para reintegrar.",
  // CF5-K (no está en §3.1): el motivo `already-refunded` de `refundBlocker` necesita su texto.
  alreadyRefunded: "Este pago ya se reintegró.",
  /**
   * PP (H-PPA-2, P1 / fila 14): un pago del plan que ya cubrió sesiones realizadas o cobradas no se reintegra entero (el
   * parcial es M29). Vive acá para que `refundBlockerCopy` no importe la lógica del plan; `PLAN_PAY_COPY.planConsumed` es
   * este mismo texto.
   */
  planConsumed:
    "Este pago ya cubrió sesiones realizadas o cobradas: no se puede reintegrar entero. El reintegro parcial todavía no está disponible.",
} as const;

/** Reservas online que se están pagando bajo un bloqueo nuevo (D-CF5-9: avisar y anular). */
export const HOLDS_COPY = {
  warn: (n: number) =>
    `Hay ${n} ${n === 1 ? "reserva online pagándose" : "reservas online pagándose"} en ese horario: se van a anular y el paciente va a ver «El profesional bloqueó ese horario».`,
  inFlight: (n: number) =>
    `${n} con un pago en proceso en Mercado Pago no se ${n === 1 ? "puede" : "pueden"} anular: si se acredita, no se asigna turno y te avisamos para reintegrarlo.`,
  confirm: "Bloquear igual",
  // CF5-K: el literal de §3.1 decía «Se anuló 1 reserva online que se estaban pagando» (concordancia en singular).
  done: (n: number) =>
    n === 1 ? "Se anuló 1 reserva online que se estaba pagando." : `Se anularon ${n} reservas online que se estaban pagando.`,
} as const;

/**
 * Lo que ve el PACIENTE (turnero y pantalla del resultado) cuando el profesional bloqueó el horario mientras pagaba, o
 * cuando no pudimos consultar el pago a MP (D-CF5-12: fail closed, no se reabre el pago). `slotBlocked` es el error del
 * replay del wizard (`SLOT_BLOCKED_ERROR`); `paidBlockedLead`, la bajada de la variante `blocked` con el pago acreditado.
 * La pantalla del resultado copia estos literales con paridad fijada por test (no importa este módulo: peso de ruta).
 */
export const PUBLIC_SLOT_BLOCKED_COPY = {
  slotBlocked: "El profesional bloqueó ese horario. Elegí otro.",
  paidBlockedLead:
    "Recibimos tu pago, pero el profesional bloqueó ese horario. El consultorio te va a reintegrar el pago o darte otro turno.",
  verifyUnavailable: "No pudimos verificar tu pago con Mercado Pago. Esperá unos segundos y probá de nuevo.",
} as const;
export const SLOT_BLOCKED_ERROR = PUBLIC_SLOT_BLOCKED_COPY.slotBlocked;
