/**
 * BC3 W1 · AUS-K (M33 `bc_cargos_ausencia`, ADR-048; `wip-20/bc-design-aus.md` §C C-AUS3/4/5/7/8/9, §D) · vocabulario,
 * zod, copy y mapeo de errores de la base del CARGO POR AUSENCIA (`BookingFee`). Client-safe (sin Prisma runtime, sin
 * `server-only`, sin `next/*`): lo importan las actions de `lib/booking-fees.ts` ("use server": solo exporta async),
 * su núcleo `lib/booking-fees-internal.ts`, `lib/bookings*.ts` (`feePrompt` y la vuelta con decisión), el portal y la UI
 * de W3 (diálogo, chip «Debe $X», sección del cargo, modal de cobro).
 *
 * Los literales son los de los CHECK de M33 (en Prisma son `String`): un valor que pasa estos zod no puede ser un 23514.
 * La lógica (versión de la regla, monto, la mayor, tarde, 30 días, cotización, perdón) vive en `lib/absence-fee-logic.ts`.
 *
 * PHI (C-AUS8): ningún copy de acá nombra servicio, profesional, diagnóstico ni paciente; los audits llevan solo ids y
 * centavos (`BookingFeeAuditPayload`).
 */
import { z } from "zod";
import { formatARS } from "@/lib/format";
import { PAYMENT_METHODS, type PaymentMethod } from "@/lib/payment-method";

// ─── Vocabulario (CHECK de M33) ─────────────────────────────────────────────────────────────────────────────────────

export const BOOKING_FEE_KINDS = ["NO_SHOW", "LATE_CANCEL"] as const;
export type BookingFeeKind = (typeof BOOKING_FEE_KINDS)[number];

export const BOOKING_FEE_STATUSES = ["PENDING", "PAID", "WAIVED"] as const;
export type BookingFeeStatus = (typeof BOOKING_FEE_STATUSES)[number];

/** STAFF = al marcar/cancelar (la pregunta) · STAFF_LATER = «Generar cargo» · PATIENT_* = el paciente cancela tarde. */
export const BOOKING_FEE_ORIGINS = ["STAFF", "STAFF_LATER", "PATIENT_PORTAL", "PATIENT_LINK"] as const;
export type BookingFeeOrigin = (typeof BOOKING_FEE_ORIGINS)[number];

/** DEPOSIT = cubierto por lo pagado de antemano (nace así) · MANUAL = a mano con medio · ONLINE = link de MP. */
export const BOOKING_FEE_PAID_VIA = ["DEPOSIT", "MANUAL", "ONLINE"] as const;
export type BookingFeePaidVia = (typeof BOOKING_FEE_PAID_VIA)[number];

/** manual = «Perdonar» · reactivated = se reactivó el turno · refunded = reintegro/contracargo del cobro de MP (webhook). */
export const BOOKING_FEE_WAIVE_REASONS = ["manual", "reactivated", "refunded"] as const;
export type BookingFeeWaiveReason = (typeof BOOKING_FEE_WAIVE_REASONS)[number];

/** Topes del CHECK `BookingFee_amount_check`: $1 .. $1.000.000 (D-AUS-12: menos de $1 = sin cargo). */
export const BOOKING_FEE_MIN_CENTS = 100;
export const BOOKING_FEE_MAX_CENTS = 100_000_000;

/**
 * De dónde sale la regla de un cargo (CF6b M38, `BookingFee_rule_source_check`: exactamente una). Turno suelto: `ruleId`
 * (una versión de `AbsenceFeeRule`). Turno de plan: `planRuleId` (la foto del plan, `TreatmentProgram.planRuleId`).
 * P0-11 (aditiva): `ruleId` sigue siendo `string` en la variante del turno suelto.
 */
export type BookingFeeRuleSource = { ruleId: string; planRuleId: null } | { ruleId: null; planRuleId: string };

/** Lo que cada lector necesita de una fila (Prisma devuelve `String`: el caller lo angosta con estos tipos). */
export type BookingFeeRow = BookingFeeRuleSource & {
  id: string;
  bookingId: string;
  patientId: string;
  practitionerId: string;
  kind: BookingFeeKind;
  amountCents: number;
  depositAppliedCents: number;
  status: BookingFeeStatus;
  origin: BookingFeeOrigin;
  paidVia: BookingFeePaidVia | null;
  paymentMethod: PaymentMethod | null;
  paidAt: Date | null;
  paidChargeId: string | null;
  waivedAt: Date | null;
  waiveReason: BookingFeeWaiveReason | null;
  createdAt: Date;
  updatedAt: Date;
};

const inList =
  <T extends string>(list: readonly T[]) =>
  (v: unknown): v is T =>
    typeof v === "string" && (list as readonly string[]).includes(v);
export const isBookingFeeKind = inList(BOOKING_FEE_KINDS);
export const isBookingFeeStatus = inList(BOOKING_FEE_STATUSES);
export const isBookingFeeOrigin = inList(BOOKING_FEE_ORIGINS);
export const isBookingFeePaidVia = inList(BOOKING_FEE_PAID_VIA);
export const isBookingFeeWaiveReason = inList(BOOKING_FEE_WAIVE_REASONS);

// ─── La pregunta del staff (C-AUS3) ─────────────────────────────────────────────────────────────────────────────────

/**
 * Lo que el server devuelve ANTES de escribir (patrón `intervalCap`, 0 filas tocadas) cuando quien marca Ausente o
 * cancela tarde todavía no decidió. El copy viene armado (riesgo 4 del diseño: el diálogo de /agenda no carga lógica):
 * el cliente lo muestra tal cual con `useConfirm` DESPUÉS de que `run` vuelve y reenvía con `fee` = `FeeDecision`.
 */
export type FeePrompt = {
  bookingId: string;
  kind: BookingFeeKind;
  /** La multa entera ($X). Es lo que vuelve como `fee.quoteCents`: si cambió, se vuelve a preguntar. */
  quoteCents: number;
  prepaidCents: number;
  depositAppliedCents: number;
  owedCents: number;
  title: string;
  /**
   * «La seña de $Y queda retenida.» / «Se descuenta la seña de $Y: quedan $Z.» / sin pagado de antemano (ZB-8) «Queda
   * como deuda del paciente: …». `null` ya no sale del server; el tipo lo conserva por compatibilidad del cliente.
   */
  line: string | null;
  chargeLabel: string;
  skipLabel: string;
};

/** La vuelta del cliente. Cerrar el diálogo = «No cobrar» (D-AUS-9, audit `booking_fee.skip`). */
export const FeeDecisionSchema = z
  .object({
    decision: z.enum(["charge", "skip"]),
    quoteCents: z.number().int().min(0).max(BOOKING_FEE_MAX_CENTS),
  })
  .strict();
export type FeeDecision = z.infer<typeof FeeDecisionSchema>;

// ─── El paciente cancela tarde (C-AUS4) ─────────────────────────────────────────────────────────────────────────────

/**
 * La pérdida armada en el server para «Cancelar igual»; el cliente la reenvía como `expected` y, si cambió, `stale`
 * (R5). `forfeitCents` = lo pagado de antemano que se pierde entero; `feeCents` = la multa; `feeOwedCents` = lo que se
 * le cobra aparte (multa − lo aplicado de lo pagado).
 */
export const PatientPenaltyExpectedSchema = z
  .object({
    forfeitCents: z.number().int().min(0).max(BOOKING_FEE_MAX_CENTS),
    feeCents: z.number().int().min(0).max(BOOKING_FEE_MAX_CENTS),
    feeOwedCents: z.number().int().min(0).max(BOOKING_FEE_MAX_CENTS),
  })
  .strict();
export type PatientPenaltyExpected = z.infer<typeof PatientPenaltyExpectedSchema>;

export type PatientLatePenalty = { mode: "whatsapp" } | ({ mode: "forfeit" } & PatientPenaltyExpected);

// ─── Inputs de las actions del cargo (AUS-FEE) ──────────────────────────────────────────────────────────────────────

const Id = z.string().trim().min(1).max(64);
const ExpectedUpdatedAt = z.string().datetime({ offset: true, message: "Versión inválida. Recargá la página." });

/** «Cobrar» a mano (C-AS2: con medio). `expectedUpdatedAt` = el del cargo que vio la recepción. */
export const FeeCollectInputSchema = z
  .object({ feeId: Id, method: z.enum(PAYMENT_METHODS), expectedUpdatedAt: ExpectedUpdatedAt })
  .strict();
export type FeeCollectInput = z.infer<typeof FeeCollectInputSchema>;

/** «Anular cobro» (PAID(MANUAL) → PENDING) y «Perdonar» (PENDING | PAID(DEPOSIT) → WAIVED manual). */
export const FeeTransitionInputSchema = z.object({ feeId: Id, expectedUpdatedAt: ExpectedUpdatedAt }).strict();
export type FeeTransitionInput = z.infer<typeof FeeTransitionInputSchema>;

/** «Generar cargo» (STAFF_LATER, ≤ 30 días): con la cotización que vio y una clave por instancia del diálogo. */
export const FeeGenerateInputSchema = z
  .object({
    bookingId: Id,
    quoteCents: z.number().int().min(BOOKING_FEE_MIN_CENTS).max(BOOKING_FEE_MAX_CENTS),
    idempotencyKey: z.string().uuid(),
  })
  .strict();
export type FeeGenerateInput = z.infer<typeof FeeGenerateInputSchema>;

/** «Reenviar link» (D-AUS-16): clave por clic. */
export const FeeResendInputSchema = z.object({ feeId: Id, idempotencyKey: z.string().uuid() }).strict();
export type FeeResendInput = z.infer<typeof FeeResendInputSchema>;

/** `getPatientFeeDues(patientIds)` (C-AUS9): ≤ 200 pacientes en 1 sentencia. */
export const PATIENT_FEE_DUES_MAX = 200;
export const PatientFeeDuesInputSchema = z.array(Id).max(PATIENT_FEE_DUES_MAX);

/** Lo que pinta el chip «Debe $X» y el modal de cobro (≤ 10 cargos por paciente, C-AUS9). */
export const FEE_COLLECT_MODAL_MAX = 10;
export type PatientFeeDue = { patientId: string; owedCents: number; count: number };

// ─── Claves de idempotencia (C-AUS8; CHECK 8..120) ──────────────────────────────────────────────────────────────────

/** Clave de `BookingFee.idempotencyKey`: `fee:<origin>:<bookingId>:<nonce>` (nonce = uuid del diálogo o del intento). */
export function bookingFeeIdempotencyKey(origin: BookingFeeOrigin, bookingId: string, nonce: string): string {
  return `fee:${origin.toLowerCase()}:${bookingId}:${nonce}`.slice(0, 120);
}

/** Link del cargo (C-AUS8): `fee:<feeId>:auto` al crearlo o `fee:<feeId>:<uuid>` al reenviar. */
export function feeLinkIdempotencyKey(feeId: string, resendUuid?: string): string {
  return `fee:${feeId}:${resendUuid ?? "auto"}`;
}

/** «Pagar» del estado de cuenta del portal (C-AUS8): `portal:fee:<feeId>:<uuid>`. */
export function portalFeeLinkIdempotencyKey(feeId: string, uuid: string): string {
  return `portal:fee:${feeId}:${uuid}`;
}

// ─── Audit (C-AUS7; solo ids y centavos) ────────────────────────────────────────────────────────────────────────────

export const BOOKING_FEE_AUDIT = {
  generate: "booking_fee.generate",
  skip: "booking_fee.skip",
  waive: "booking_fee.waive",
  collect: "booking_fee.collect",
  uncollect: "booking_fee.uncollect",
  paidOnline: "booking_fee.paid_online",
  refunded: "booking_fee.refunded",
} as const;
export type BookingFeeAuditAction = (typeof BOOKING_FEE_AUDIT)[keyof typeof BOOKING_FEE_AUDIT];

/** Payload cerrado: un campo de texto libre (nombre, servicio, concepto) no compila. */
export type BookingFeeAuditPayload = {
  feeId?: string;
  bookingId: string;
  kind: BookingFeeKind;
  origin?: BookingFeeOrigin;
  /** La versión de `AbsenceFeeRule` (turno suelto). CF6b (P0-11): null en un cargo de turno de plan. */
  ruleId?: string | null;
  /** CF6b: la foto del plan (`PlanPolicyRule`) en un cargo de turno de plan. */
  planRuleId?: string | null;
  amountCents?: number;
  depositAppliedCents?: number;
  owedCents?: number;
  quoteCents?: number;
  paymentMethod?: PaymentMethod;
  chargeId?: string;
  reason?: BookingFeeWaiveReason;
  idempotencyKey?: string;
};

// ─── Copy (voseo, formatARS, sin «→»; los textos de la base se mapean acá y nunca se muestran crudos) ──────────────

export type BookingFeeErrorCode =
  | "invalid"
  | "generic"
  | "stale"
  | "notFound"
  | "readOnly"
  | "forbidden"
  | "alreadyLive"
  | "replay"
  | "notPending"
  | "alreadyWaived"
  | "uncollectFirst"
  | "reactivateUncollectFirst"
  | "reactivateForbidden"
  | "refundInCobros"
  | "quoteChanged"
  | "noFee"
  | "generateExpired"
  | "noTrail"
  | "hasFeeDelete"
  | "copagoHasFee"
  | "hasFeePatient"
  | "feeApplied"
  | "linkLive"
  | "feeInFlight"
  | "ruleChanged";

export const BOOKING_FEE_COPY = {
  // Pregunta del staff (C-AUS3).
  promptTitle: (quoteCents: number) => `¿Cobrar cargo por ausencia de ${formatARS(quoteCents)}?`,
  promptRetained: (prepaidCents: number) => `La seña de ${formatARS(prepaidCents)} queda retenida.`,
  promptDiscount: (prepaidCents: number, owedCents: number) =>
    `Se descuenta la seña de ${formatARS(prepaidCents)}: quedan ${formatARS(owedCents)}.`,
  /**
   * ZB-8: sin pagado de antemano, qué pasa al «Cobrar» (crea una deuda, no registra un pago). No promete mail: el link
   * sale solo con MP y el paciente puede no tener mail.
   */
  promptDebt: (chargeViaMp: boolean) =>
    chargeViaMp
      ? "Queda como deuda del paciente: se la cobrás en Recepción o él la paga por el link."
      : "Queda como deuda del paciente: se la cobrás en Recepción.",
  /**
   * CZ (ZA-5 del 15-nov, enmienda de C-AUS3): el copago del turno ya se cobró A MANO (`paymentStatus = 'PAID'` y no es el
   * pagado total online: `copagoCollectedByHand`). La pregunta lo dice para que quien marca no cobre la multa creyendo que
   * el paciente no pagó nada (o, al revés, cobre dos veces sin saberlo). Va al final de `FeePrompt.line` y a la pregunta de
   * «Generar cargo» (`BookingFeesData.copagoCollected`).
   */
  promptCopago: "El copago ya está cobrado.",
  /**
   * CF6b (C-PSM8, literal): la línea de la pregunta en un turno de PLAN. El cargo no descuenta lo pagado de antemano
   * (D-CF6-B9): se suma a lo que debe del plan. Con `chargeViaMp` de la foto, «… o lo paga por el link.».
   */
  promptPlanDebt: (chargeViaMp: boolean) =>
    chargeViaMp
      ? "Se suma a lo que debe del plan: se lo cobrás en Recepción o lo paga por el link."
      : "Se suma a lo que debe del plan: se lo cobrás en Recepción.",
  /** CF6b (C-PSM8, literal): la cuota del turno de plan ya está cobrada; la ausencia no consume la sesión (D-CF6-B10). */
  promptPlanSessionPaid: "La sesión ya está paga: queda para el turno que la reemplace.",
  charge: "Cobrar",
  skip: "No cobrar",
  // El paciente cancela tarde (C-AUS4).
  patientPenaltyLines: (p: { forfeitCents: number; feeOwedCents: number }): string[] => [
    ...(p.forfeitCents > 0 ? [`Perdés la seña de ${formatARS(p.forfeitCents)}.`] : []),
    ...(p.feeOwedCents > 0 ? [`Se te cobra un cargo de ${formatARS(p.feeOwedCents)}.`] : []),
  ],
  cancelAnyway: "Cancelar igual",
  // Recepción y Sala (C-AUS9).
  dueChip: (owedCents: number) => `Debe ${formatARS(owedCents)}`,
  // Etiquetas.
  kindLabel: { NO_SHOW: "Ausente", LATE_CANCEL: "Cancelación tardía" } satisfies Record<BookingFeeKind, string>,
  statusLabel: { PENDING: "Por cobrar", PAID: "Cobrado", WAIVED: "Perdonado" } satisfies Record<BookingFeeStatus, string>,
  // ZB-18e: «En el consultorio» como en el portal (no «A mano»).
  paidViaLabel: { DEPOSIT: "Con la seña", MANUAL: "En el consultorio", ONLINE: "Mercado Pago" } satisfies Record<BookingFeePaidVia, string>,
  waiveReasonLabel: {
    manual: "Perdonado",
    reactivated: "Turno reactivado",
    refunded: "Reintegrado",
  } satisfies Record<BookingFeeWaiveReason, string>,
  waive: "Perdonar",
  uncollect: "Anular cobro",
  generate: "Generar cargo",
  resendLink: "Reenviar link",
  // Errores.
  invalid: "Datos inválidos.",
  generic: "No pudimos guardar el cargo. Probá de nuevo.",
  stale: "El turno cambió: recargá.",
  notFound: "No encontramos ese cargo. Actualizá la página.",
  readOnly: "El consultorio está en solo lectura.",
  forbidden: "Solo el profesional del turno o el titular pueden perdonar o generar un cargo.",
  alreadyLive: "Este turno ya tiene un cargo por ausencia. Actualizá la página.",
  replay: "Ese cargo ya estaba registrado.",
  notPending: "Este cargo ya no está pendiente. Actualizá la página.",
  alreadyWaived: "Este cargo ya estaba perdonado.",
  uncollectFirst: "Anulá el cobro del cargo antes de perdonarlo.",
  reactivateUncollectFirst: "Anulá el cobro del cargo antes de reactivar.",
  // ZA-1 (C-AUS7): reactivar perdona el cargo pendiente: sin el permiso de perdonar (y sin haber creado el cargo), se frena.
  reactivateForbidden:
    "Este turno tiene un cargo por ausencia: solo el profesional del turno o el Titular pueden reactivarlo. Pediles que perdonen el cargo.",
  refundInCobros: "Este cargo se pagó por Mercado Pago: reintegralo desde Cobros.",
  quoteChanged: "El monto del cargo cambió. Revisalo antes de confirmar.",
  noFee: "Este turno no lleva cargo por ausencia.",
  generateExpired: "Pasaron más de 30 días: ya no se puede generar el cargo.",
  noTrail: "Este turno se cerró antes de que se registrara cuándo: no se puede generar el cargo.",
  hasFeeDelete: "Este turno tiene un cargo por ausencia: cancelalo en vez de archivarlo.",
  // INT-W1 (AUS-T-H3): el copago de un turno con cargo vivo (C-AUS9, `[AUS-BK9]`); lo usa AUS-BK en `toggleBilling`.
  copagoHasFee: "Este turno tiene un cargo por ausencia: cobralo o perdonalo desde el cargo, no como copago.",
  hasFeePatient: "Este turno tiene un cargo por ausencia: no se le puede cambiar el paciente.",
  feeApplied: "Lo pagado está retenido por un cargo por ausencia: perdonalo antes de imputarlo o reintegrarlo.",
  linkLive: "Ya hay un link de pago vivo para este cargo.",
  // AUS-FEE-H6: cobrar o perdonar con un pago de MP retenido (AUTHORIZED) del link del cargo: se espera a que se resuelva.
  feeInFlight: "Hay un pago de Mercado Pago en proceso para este cargo. Esperá a que se acredite o se libere.",
  // AUS-FEE-H7 (ex `COPY_EXTRA` de booking-fees-internal): textos con el código `forbidden` / `generic`, sin código propio.
  /** El profesional / la Secretaria sin permiso de cobro sobre ese turno (C-AS2). */
  collectForbidden: "No tenés permiso para cobrar este cargo.",
  /** Ver la sección del cargo de un turno ajeno sin permiso de cobro. */
  viewForbidden: "No tenés acceso a los cargos de este turno.",
  /** «Reenviar link» sin MP o sin cuenta de cobro activa. */
  noLink: "No hay una cuenta de Mercado Pago activa para generar el link de este cargo.",
  ruleChanged: "La multa cambió mientras la editabas. Actualizá la página.",
} as const;

export type BookingFeeDbError = { code: BookingFeeErrorCode; error: string };

const err = (code: BookingFeeErrorCode): BookingFeeDbError => ({ code, error: BOOKING_FEE_COPY[code] as string });

/**
 * Error de la base de M33 → `{ code, error }`, o `null` si no es uno de M33 (el caller sigue con su propio mapeo y, si
 * tampoco, da el genérico y loguea solo el nombre). Orden (AUS-MIG-H6: los guards corren ANTES que CHECK y FK): primero
 * el TEXTO del P0001 (y el 23514 explícito de `absence_fee_rule_guard`, AUS-MIG-H5), después 23505 por índice, 23514 por
 * CHECK y 23503 por FK. `code` = SQLSTATE (de `pgErrorCode(e)`) o el código de Prisma (`P2002` / `P2003`); `target` =
 * `meta.target` de un P2002 del ORM, que informa los CAMPOS y no el nombre del índice parcial.
 */
export function bookingFeeDbError(e: {
  code?: string | null;
  message?: string | null;
  target?: string | readonly string[] | null;
}): BookingFeeDbError | null {
  const code = e.code ?? "";
  const msg = e.message ?? "";
  const target = Array.isArray(e.target) ? e.target.join(",") : ((e.target as string | null | undefined) ?? "");

  // P0001 de booking_fee_guard (texto exacto = contrato del handoff de AUS-MIG, solo ids).
  // Forma de los RAISE: «BookingFee <id>: …» o «BookingFee no se borra nunca …» (nunca «BookingFee_…», que es un índice).
  // CF6b (M38, contrato de B.2): «la regla % no es la del plan del turno o no cobra ese motivo» = la foto cambió o el motivo
  // se apagó entre la pregunta y el «Cobrar» → `stale` (recargar y volver a preguntar). «el cargo de un turno de plan usa la
  // regla del plan, no aplica lo pagado de antemano y nace PENDING» = un bug del caller (forma de la fila) → `generic`.
  if (/BookingFee (no se borra|\S+: )/.test(msg)) {
    if (/no está cerrado con ese motivo|la regla .* no es del consultorio|la regla .* no es la del plan/.test(msg)) return err("stale");
    if (/transición PAID \u2192 WAIVED/.test(msg)) return err("uncollectFirst");
    if (/transición WAIVED \u2192 /.test(msg)) return err("alreadyWaived");
    if (/transición .* no permitida/.test(msg)) return err("notPending");
    if (/no se borra|nace PENDING|usa la regla del plan|inmutables|cambian solo con el estado|no se borra al perdonar|no registra un cobro/.test(msg)) {
      return err("generic");
    }
  }
  // absence_fee_rule_guard: UPDATE → 23514 con texto; DELETE/TRUNCATE → P0001.
  if (/AbsenceFeeRule .*solo se cierra una versión vigente/.test(msg)) return err("ruleChanged");
  if (/AbsenceFeeRule no se borra nunca/.test(msg)) return err("generic");
  // online_charge_guard (M33): link de cargo y «fee-applied».
  if (/OnlineCharge .*el cargo .* no está pendiente/.test(msg)) return err("notPending");
  if (/\(fee-applied\)/.test(msg)) return err("feeApplied");

  if (code === "23505" || code === "P2002") {
    if (/BookingFee_tenantId_idempotencyKey_key/.test(msg) || /idempotencyKey/.test(target)) return err("replay");
    if (/BookingFee_bookingId_live_key/.test(msg) || /^bookingId$/.test(target)) return err("alreadyLive");
    if (/AbsenceFeeRule_(clinic|practitioner)_open_key/.test(msg)) return err("ruleChanged");
    if (/OnlineCharge_feeId_live_link_key/.test(msg) || /^feeId$/.test(target)) return err("linkLive");
    return null;
  }
  if (code === "23514") {
    if (/AbsenceFeeRule_\w+_check/.test(msg)) return err("invalid");
    if (/BookingFee_\w+_check|OnlineCharge_fee_shape_check/.test(msg)) return err("generic");
    return null;
  }
  if (code === "23503" || code === "P2003") {
    if (/BookingFee_booking_tenant_patient_fkey/.test(msg)) return err("hasFeePatient");
    if (/BookingFee_bookingId_fkey/.test(msg)) return err("hasFeeDelete");
    // CF6b: `BookingFee_planRule_tenant_fkey` (la foto no es de este consultorio) se trata como la de la regla suelta.
    if (/BookingFee_(rule|planRule|practitioner)_tenant_fkey|OnlineCharge_fee_tenant_patient_fkey|OnlineCharge_feeId_fkey/.test(msg)) {
      return err("stale");
    }
    return null;
  }
  return null;
}
