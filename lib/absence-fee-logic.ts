/**
 * BC3 W1 · AUS-K (M33 `bc_cargos_ausencia`, ADR-048; `wip-20/bc-design-aus.md` §C C-AUS1/2/3/4/7/8, §D) · núcleo PURO
 * del cargo por ausencia: versión de la regla por instante, monto (fijo o % de `particularQuoteCents`), la mayor entre
 * lo pagado de antemano y la multa, «tarde» (E13), la ventana de 30 días, la cotización y las decisiones / parches de
 * estado del cargo. Sin I/O ni reloj propio (el caller pasa `now`), client-safe (solo `import type` de Prisma).
 *
 * Lo usan `lib/booking-fees-internal.ts` (AUS-FEE: `quoteFeeInTx`, `createFeeInTx`, `waiveOnReactivateInTx`),
 * `lib/bookings*.ts` (AUS-BK: `feePrompt`), el portal (AUS-PORT: `whatsapp` / `forfeit`), el resolver de la regla
 * (AUS-POL: misma convención de vigencia que `absenceRuleVersionAt`) y Reportes (REP+K: `isLateCancel`).
 *
 * Tiempo: todo compara INSTANTES (`getTime()`), nunca días de calendario del host: da lo mismo con `TZ=UTC` que en AR
 * (`[AUS-K]` corre en las dos).
 *
 * CF6b (PSM-K1, M38, ADR-052): un turno de plan CON foto ya no queda afuera (`bookingFeeEligibility` con `planRuleId`):
 * cotiza por la regla del plan en `quotePlanAbsenceFee` (`lib/plan-policy-logic.ts`) y la cotización trae `scope` y
 * `planRuleId` (P0-11, aditiva: la variante del turno suelto es la de siempre). `feePromptOf` arma las dos preguntas.
 */
import type { BookingStatus } from "@prisma/client";
import {
  BOOKING_FEE_COPY,
  BOOKING_FEE_MAX_CENTS,
  BOOKING_FEE_MIN_CENTS,
  type BookingFeeKind,
  type BookingFeePaidVia,
  type BookingFeeStatus,
  type BookingFeeWaiveReason,
  type FeePrompt,
  type PatientLatePenalty,
} from "@/lib/booking-fees-types";
import type { PaymentMethod } from "@/lib/payment-method";
import type { AbsenceFeeAmountKind } from "@/lib/practitioner-booking-policy-types";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** D-AUS-2: «Generar cargo» hasta 30 días (instantes) después de `noShowAt` / `cancelledAt`. */
export const FEE_GENERATE_WINDOW_DAYS = 30;
/** D-AUS-3: el link del cargo dura 7 días. */
export const FEE_LINK_TTL_DAYS = 7;
/** Techo de los plazos (CHECK de M27 / `PractitionerBookingPolicy_windows_check`: 0..20160 = 14 días). */
const WINDOW_MAX_MINUTES = 20_160;

// ─── Versión de la regla (C-AUS1) ──────────────────────────────────────────────────────────────────────────────────

/** Una versión de `AbsenceFeeRule` (lo que lee `absenceRuleAtInTx` de AUS-POL, ya angostado de `String`). */
export type AbsenceFeeRuleVersion = {
  id: string;
  /** null = la del consultorio. */
  practitionerId: string | null;
  active: boolean;
  amountKind: AbsenceFeeAmountKind; // INT-W1: fuente única de los literales (AUS-CFG; AUS-POL-H2)
  fixedCents: number | null;
  percentBps: number | null;
  onNoShow: boolean;
  onLateCancel: boolean;
  chargeViaMp: boolean;
  effectiveFrom: Date;
  effectiveTo: Date | null;
};

/** Vigencia SEMIABIERTA `effectiveFrom ≤ at < effectiveTo` (la misma de Caja con las reglas de reparto, M21). */
export function ruleCoversInstant(v: Pick<AbsenceFeeRuleVersion, "effectiveFrom" | "effectiveTo">, at: Date): boolean {
  const t = at.getTime();
  return v.effectiveFrom.getTime() <= t && (v.effectiveTo == null || t < v.effectiveTo.getTime());
}

/**
 * La versión que rige en `at` para el profesional: la SUYA que cubre ese instante; si no tiene (nunca tuvo override, o
 * lo cerró para volver a heredar: el «hueco»), la del consultorio que lo cubre; si tampoco, null (sin multa, D-AUS-22).
 * Las versiones de otro profesional se ignoran. Si por un dato roto hubiera dos que cubren el instante, gana la de
 * `effectiveFrom` más nuevo (los únicos parciales de M33 dejan una sola vigente; las cerradas no se solapan si se
 * cierran y abren bajo el mismo lock, como hace AUS-CFG).
 */
export function absenceRuleVersionAt(
  versions: readonly AbsenceFeeRuleVersion[],
  practitionerId: string,
  at: Date,
): AbsenceFeeRuleVersion | null {
  const pick = (owner: string | null) =>
    versions
      .filter((v) => v.practitionerId === owner && ruleCoversInstant(v, at))
      .sort((a, b) => b.effectiveFrom.getTime() - a.effectiveFrom.getTime())[0] ?? null;
  return pick(practitionerId) ?? pick(null);
}

export function ruleTriggersOn(v: Pick<AbsenceFeeRuleVersion, "onNoShow" | "onLateCancel">, kind: BookingFeeKind): boolean {
  return kind === "NO_SHOW" ? v.onNoShow : v.onLateCancel;
}

export type AbsenceRuleNone = "no-rule" | "inactive-at-creation" | "no-rule-today" | "inactive-today" | "kind-off";
export type AbsenceRuleResolution =
  | {
      kind: "rule";
      /** La versión que cubre `Booking.createdAt`: monto y `BookingFee.ruleId`. */
      rule: AbsenceFeeRuleVersion;
      /** La versión de hoy (misma resolución). */
      today: AbsenceFeeRuleVersion;
      /** MP: prendido en las DOS (el link se arma hoy: si hoy lo apagaron, no se manda). */
      chargeViaMp: boolean;
    }
  | { kind: "none"; reason: AbsenceRuleNone };

/**
 * C-AUS1: rige la versión que cubre `Booking.createdAt` (profesional > consultorio); esa versión tiene que estar
 * `active` y la de hoy (con la misma resolución) también. El MOTIVO (`onNoShow` / `onLateCancel`) tiene que estar prendido
 * en las dos: «la de hoy tiene que estar prendida» se lee para ese motivo (si hoy el profesional dejó solo las tardías,
 * un Ausente no se cobra aunque al sacar el turno sí). Default conservador: ante la duda, sin cargo.
 */
export function resolveAbsenceRule(args: {
  versions: readonly AbsenceFeeRuleVersion[];
  practitionerId: string;
  bookingCreatedAt: Date;
  now: Date;
  kind: BookingFeeKind;
}): AbsenceRuleResolution {
  const rule = absenceRuleVersionAt(args.versions, args.practitionerId, args.bookingCreatedAt);
  if (!rule) return { kind: "none", reason: "no-rule" };
  if (!rule.active) return { kind: "none", reason: "inactive-at-creation" };
  const today = absenceRuleVersionAt(args.versions, args.practitionerId, args.now);
  if (!today) return { kind: "none", reason: "no-rule-today" };
  if (!today.active) return { kind: "none", reason: "inactive-today" };
  if (!ruleTriggersOn(rule, args.kind) || !ruleTriggersOn(today, args.kind)) return { kind: "none", reason: "kind-off" };
  return { kind: "rule", rule, today, chargeViaMp: rule.chargeViaMp && today.chargeViaMp };
}

// ─── Monto (C-AUS1, D-AUS-11/12) ────────────────────────────────────────────────────────────────────────────────────

/** `bps` de `baseCents`, redondeado a PESOS half-up (D-AUS-11), en centavos. Enteros: sin flotantes intermedios. */
export function percentOfCentsHalfUpPesos(baseCents: number, bps: number): number {
  if (!Number.isFinite(baseCents) || !Number.isFinite(bps) || baseCents <= 0 || bps <= 0) return 0;
  // pesos = base · bps / 10.000 / 100 → half-up = floor((base · bps + 500.000) / 1.000.000). base ≤ 1e8, bps ≤ 1e4:
  // el producto (≤ 1e12) es exacto en un double.
  return Math.floor((Math.trunc(baseCents) * Math.trunc(bps) + 500_000) / 1_000_000) * 100;
}

/**
 * La multa de una versión en centavos: FIXED tal cual; PERCENT sobre `particularQuoteCents` (profesional → Particular →
 * servicio, `lib/copago.ts`) del profesional y servicio del turno. 0 = sin cargo (sin precio, o < $1: D-AUS-12). Nunca
 * supera el tope del CHECK (`BookingFee_amount_check`).
 */
export function absenceFeeAmountCents(
  rule: Pick<AbsenceFeeRuleVersion, "amountKind" | "fixedCents" | "percentBps">,
  particularQuoteCents: number | null,
): number {
  const raw =
    rule.amountKind === "FIXED"
      ? (rule.fixedCents ?? 0)
      : particularQuoteCents == null
        ? 0
        : percentOfCentsHalfUpPesos(particularQuoteCents, rule.percentBps ?? 0);
  if (!Number.isInteger(raw) || raw < BOOKING_FEE_MIN_CENTS) return 0;
  return Math.min(raw, BOOKING_FEE_MAX_CENTS);
}

// ─── Lo pagado de antemano y la mayor (C-AUS2) ─────────────────────────────────────────────────────────────────────

/** Un `OnlineCharge` como lo necesita `prepaidCentsOf` (Prisma: enums como string). */
export type PrepaidChargeInput = {
  status: string;
  kind: "FULL" | "DEPOSIT" | "FREE";
  bookingId: string | null;
  imputedBookingId: string | null;
  imputedKind: "FULL" | "DEPOSIT" | null;
  amountCents: number;
};

/**
 * «Pagado de antemano» del turno (C-AUS2 / E8): Σ `amountCents` de los `OnlineCharge` PAID cuyo turno EFECTIVO es este
 * (`COALESCE(imputedBookingId, bookingId)`) y cuyo efecto EFECTIVO es DEPOSIT o FULL (`COALESCE(imputedKind, kind)`;
 * FULL cuenta: D-AUS-10 / §H-3). SIN las asignaciones del plan de M28 (no entran acá: el caller no las pasa), sin links
 * libres sin imputar, sin pagos del plan ni links de cargo (no tienen turno). Misma regla que `effectiveChargeTarget`
 * (`lib/online-charge-logic.ts`) y los helpers de `lib/online-charge-effective-sql.ts`: el SQL de AUS-FEE la usa.
 */
export function prepaidCentsOf(charges: readonly PrepaidChargeInput[], bookingId: string): number {
  let total = 0;
  for (const c of charges) {
    if (c.status !== "PAID") continue;
    const target = c.imputedBookingId ?? c.bookingId;
    const effect = c.imputedBookingId ? (c.imputedKind ?? c.kind) : c.kind;
    if (target !== bookingId || (effect !== "DEPOSIT" && effect !== "FULL")) continue;
    if (Number.isInteger(c.amountCents) && c.amountCents > 0) total += c.amountCents;
  }
  return total;
}

export type FeeAfterPrepaid = {
  depositAppliedCents: number;
  owedCents: number;
  status: "PENDING" | "PAID";
  paidVia: "DEPOSIT" | null;
};

/**
 * Penalidad = la mayor (decisión 31): `depositAppliedCents = min(multa, pagado)`. Multa ≤ pagado → nace PAID
 * (`paidVia = DEPOSIT`) y el sobrante no se devuelve ni queda a favor; multa > pagado → PENDING por la diferencia.
 * Es la forma exacta que acepta `booking_fee_guard` al INSERT (PAID solo con `depositAppliedCents = amountCents`).
 */
export function applyPrepaidToFee(amountCents: number, prepaidCents: number): FeeAfterPrepaid {
  const applied = Math.max(0, Math.min(amountCents, prepaidCents));
  const owed = amountCents - applied;
  return owed === 0
    ? { depositAppliedCents: applied, owedCents: 0, status: "PAID", paidVia: "DEPOSIT" }
    : { depositAppliedCents: applied, owedCents: owed, status: "PENDING", paidVia: null };
}

// ─── Elegibilidad, «tarde» y 30 días (C-AUS1/3/7, E9, E13) ─────────────────────────────────────────────────────────

export type BookingFeeIneligible = "plan" | "guest" | "not-confirmed";

/**
 * E9 / C-AUS1: nunca hay cargo de invitado (sin paciente) ni en los que no estaban CONFIRMED antes de cerrarse.
 * `fromStatus` = el estado ANTES de la transición (la pregunta del staff y el portal lo tienen); para «Generar cargo»
 * después (STAFF_LATER) el estado anterior no se guarda: AUS-FEE decide qué pasa (ver hallazgo AUS-K-H2) y pasa
 * `"CONFIRMED"` solo si lo pudo establecer.
 *
 * Turnos de plan (CF6b, C-PSM8 / D-CF6-B8, enmienda de E9): un plan SIN foto (`TreatmentProgram.planRuleId` NULL, todos
 * los planes de antes de M38) nunca cobra → `"plan"`. Con foto, el turno es elegible y cotiza por la regla del plan
 * (`quotePlanAbsenceFee` de `lib/plan-policy-logic.ts`), NUNCA por `AbsenceFeeRule`. `planRuleId` omitido = sin foto: los
 * callers de BC3 que no lo pasan siguen viendo `"plan"` (comportamiento de M33, aditivo).
 */
export function bookingFeeEligibility(b: {
  fromStatus: BookingStatus;
  programId: string | null;
  patientId: string | null;
  /** La foto del plan del turno (`TreatmentProgram.planRuleId`). Solo cuenta con `programId`. */
  planRuleId?: string | null;
}): BookingFeeIneligible | null {
  if (b.programId != null && b.planRuleId == null) return "plan";
  if (b.patientId == null) return "guest";
  if (b.fromStatus !== "CONFIRMED") return "not-confirmed";
  return null;
}

/** ¿El plazo es usable? NULL o fuera del CHECK = sin plazo (D-AUS-6: sin plazo no hay tardía; fail-closed). */
function validWindow(minutes: number | null): minutes is number {
  return minutes != null && Number.isInteger(minutes) && minutes >= 0 && minutes <= WINDOW_MAX_MINUTES;
}

/**
 * E13: la referencia de «tarde» es `patientCancelRequestedAt` SOLO si `patientReplyFor = scheduledFor` (el aviso del
 * paciente era para ESTE horario); si no (no avisó, o avisó por un horario viejo que después se reprogramó), el momento
 * de la cancelación (`cancelledAt`, o `now` si todavía no se escribió).
 */
export function lateCancelRef(b: {
  scheduledFor: Date;
  cancelledAt: Date;
  patientCancelRequestedAt: Date | null;
  patientReplyFor: Date | null;
}): Date {
  if (b.patientCancelRequestedAt && b.patientReplyFor && b.patientReplyFor.getTime() === b.scheduledFor.getTime()) {
    return b.patientCancelRequestedAt;
  }
  return b.cancelledAt;
}

/**
 * C-AUS3: tarde = `scheduledFor − ref < plazo efectivo` (estricto: el borde exacto es a tiempo, la misma regla `≥` que
 * `isWithinWindow` del portal). Sin plazo, nunca tarde. Cancelar con el turno ya empezado es tarde con cualquier plazo.
 */
export function isLateCancel(b: {
  scheduledFor: Date;
  cancelledAt: Date;
  patientCancelRequestedAt: Date | null;
  patientReplyFor: Date | null;
  windowMinutes: number | null;
}): boolean {
  if (!validWindow(b.windowMinutes)) return false;
  return b.scheduledFor.getTime() - lateCancelRef(b).getTime() < b.windowMinutes * MINUTE_MS;
}

/** Último instante en que vale «Generar cargo»: cierre + 30 días exactos (instantes, no días de calendario). */
export function feeGenerateDeadline(closedAt: Date): Date {
  return new Date(closedAt.getTime() + FEE_GENERATE_WINDOW_DAYS * DAY_MS);
}

/** C-AUS7: «Generar cargo» hasta 30 días después del cierre, borde incluido. Sin rastro (`closedAt` null) no se genera. */
export function canGenerateFeeLater(args: { closedAt: Date | null; now: Date }): boolean {
  if (!args.closedAt) return false;
  return args.now.getTime() <= feeGenerateDeadline(args.closedAt).getTime();
}

// ─── Cotización (C-AUS1/2/3) ────────────────────────────────────────────────────────────────────────────────────────

export type AbsenceFeeQuoteNone = BookingFeeIneligible | AbsenceRuleNone | "below-min";

/**
 * La cotización de un turno SUELTO (C-AUS1/2): regla = una versión de `AbsenceFeeRule` (`BookingFee.ruleId`), con la mayor
 * entre lo pagado de antemano y la multa.
 */
export type BookingAbsenceFeeQuote = {
  kind: "fee";
  /** CF6b (P0-11): de dónde sale la regla. `"booking"` = `AbsenceFeeRule` (turno suelto). */
  scope: "booking";
  feeKind: BookingFeeKind;
  ruleId: string;
  planRuleId: null;
  /** La multa entera (`BookingFee.amountCents`): el «$X» de la pregunta y el `fee.quoteCents` de la vuelta. */
  quoteCents: number;
  prepaidCents: number;
  depositAppliedCents: number;
  owedCents: number;
  /** Cómo NACE el cargo (PAID solo por lo pagado de antemano). */
  status: "PENDING" | "PAID";
  paidVia: "DEPOSIT" | null;
  chargeViaMp: boolean;
};

/**
 * CF6b (C-PSM8/9, P0-11): la cotización de un turno de PLAN con foto (`quotePlanAbsenceFee` de `lib/plan-policy-logic.ts`).
 * La regla es la del plan (`BookingFee.planRuleId`, `ruleId` NULL); lo pagado de antemano no se aplica (D-CF6-B9): es la
 * forma EXACTA que exige la rama del plan de `booking_fee_guard` (M38).
 */
export type PlanAbsenceFeeQuote = {
  kind: "fee";
  scope: "plan";
  feeKind: BookingFeeKind;
  ruleId: null;
  planRuleId: string;
  quoteCents: number;
  prepaidCents: 0;
  depositAppliedCents: 0;
  owedCents: number;
  status: "PENDING";
  paidVia: null;
  /** El `chargeViaMp` de la foto (D-CF6-B8: rige la foto sola, sin la regla de hoy). */
  chargeViaMp: boolean;
};

/**
 * P0-11 (aditiva): `ruleId` sigue siendo `string` en la variante del turno suelto (`scope: "booking"`), así que
 * `quoteAbsenceFee` y sus callers de BC3 no cambian; la variante del plan trae `planRuleId`. Para escribir el cargo:
 * `ruleId: q.ruleId, planRuleId: q.planRuleId` (exactamente una va con valor, como `BookingFee_rule_source_check`).
 */
export type AbsenceFeeQuote = BookingAbsenceFeeQuote | PlanAbsenceFeeQuote | { kind: "none"; reason: AbsenceFeeQuoteNone };

/**
 * La cotización completa de un cierre: elegibilidad → regla (por instante, activa al crear y hoy, motivo) → monto
 * (≥ $1) → la mayor con lo pagado. Que el cierre sea «tarde» lo decide el caller ANTES (`isLateCancel` con el plazo
 * efectivo de AUS-POL): acá `kind = LATE_CANCEL` ya supone que lo es. `particularQuoteCents` = la escalera de
 * `lib/copago.ts` sin overrides para el profesional y servicio del turno (solo hace falta con PERCENT).
 */
export function quoteAbsenceFee(args: {
  kind: BookingFeeKind;
  booking: { fromStatus: BookingStatus; programId: string | null; patientId: string | null; createdAt: Date };
  practitionerId: string;
  versions: readonly AbsenceFeeRuleVersion[];
  now: Date;
  particularQuoteCents: number | null;
  prepaidCents: number;
}): AbsenceFeeQuote {
  // Campos explícitos (no `args.booking` entero): un turno de plan NUNCA cotiza por `AbsenceFeeRule`, aunque el objeto del
  // caller traiga la foto del plan (`planRuleId`) por tipado estructural. Ese turno va por `quotePlanAbsenceFee`.
  const ineligible = bookingFeeEligibility({
    fromStatus: args.booking.fromStatus,
    programId: args.booking.programId,
    patientId: args.booking.patientId,
  });
  if (ineligible) return { kind: "none", reason: ineligible };
  const r = resolveAbsenceRule({
    versions: args.versions,
    practitionerId: args.practitionerId,
    bookingCreatedAt: args.booking.createdAt,
    now: args.now,
    kind: args.kind,
  });
  if (r.kind === "none") return r;
  const amount = absenceFeeAmountCents(r.rule, args.particularQuoteCents);
  if (amount < BOOKING_FEE_MIN_CENTS) return { kind: "none", reason: "below-min" };
  const prepaid = Math.max(0, Math.trunc(args.prepaidCents));
  const after = applyPrepaidToFee(amount, prepaid);
  return {
    kind: "fee",
    scope: "booking",
    feeKind: args.kind,
    ruleId: r.rule.id,
    planRuleId: null,
    quoteCents: amount,
    prepaidCents: prepaid,
    ...after,
    chargeViaMp: r.chargeViaMp,
  };
}

/** C-AUS3: si la multa que vio quien marca (`fee.quoteCents`) ya no es la de ahora, se vuelve a preguntar. */
export function feeQuoteStillValid(sentQuoteCents: number, quote: Extract<AbsenceFeeQuote, { kind: "fee" }>): boolean {
  return sentQuoteCents === quote.quoteCents;
}

/**
 * CZ (ZA-5, enmienda de C-AUS3): ¿el copago del turno se cobró A MANO? `paymentStatus = 'PAID'` y lo pagado online no lo
 * cubre. El pagado TOTAL online (webhook de un FULL o la cobertura entera del plan) lo escribe el server como medio
 * `MERCADO_PAGO` SIN quién cobró: es la misma regla que `manualCollectedWhereSql` (Caja) y `paidOnline` de
 * `components/payments/patient-links-list.tsx`. Un cobro de antes de M12 (medio NULL) es manual. Puro: lo usan la pregunta
 * del cierre (`lib/bookings*.ts`, CZ-BK, con las columnas de la select que ya lee el turno: +0 sentencias) y la sección
 * del cargo (`bookingFeesInTx`).
 */
export function copagoCollectedByHand(b: {
  paymentStatus: string;
  copagoPaymentMethod: string | null;
  copagoCollectedById: string | null;
}): boolean {
  if (b.paymentStatus !== "PAID") return false;
  return !(b.copagoPaymentMethod === "MERCADO_PAGO" && b.copagoCollectedById == null);
}

/**
 * La pregunta del staff con el copy armado (C-AUS3; el cliente la muestra tal cual). CZ (ZA-5): con
 * `opts.copagoCollected`, la línea suma «El copago ya está cobrado.» AL FINAL de la de la seña / deuda (misma `line`, así
 * el drawer, la vista Turnos y el menú de Inicio la muestran sin cambiar el cliente: `feePromptConfirm` la pasa entera
 * como `message`). Sin `opts` (o `false`), el texto es el de siempre.
 *
 * CF6b (C-PSM8, D-CF6-B1 #8): un turno de PLAN (`scope: "plan"`) pregunta lo MISMO (título y botones), con la línea
 * «Se suma a lo que debe del plan: se lo cobrás en Recepción.» («… o lo paga por el link.» con `chargeViaMp` de la foto).
 * Si la cuota ya está cobrada (`opts.sessionPaid`, o `copagoCollected`, que la implica) suma «La sesión ya está paga:
 * queda para el turno que la reemplace.» en lugar de «El copago ya está cobrado.»: la ausencia no consume la sesión
 * (D-CF6-B10), así que esa plata queda para el turno que la reemplace. Una cotización sin `scope` (las de antes de CF6b) es
 * de turno suelto.
 */
export function feePromptOf(
  bookingId: string,
  q: Extract<AbsenceFeeQuote, { kind: "fee" }>,
  opts?: { copagoCollected?: boolean; sessionPaid?: boolean }
): FeePrompt {
  const C = BOOKING_FEE_COPY;
  let line: string;
  if (q.scope === "plan") {
    const base = C.promptPlanDebt(q.chargeViaMp);
    const paid = opts?.sessionPaid === true || opts?.copagoCollected === true;
    line = paid ? `${base} ${C.promptPlanSessionPaid}` : base;
  } else {
    const base =
      q.prepaidCents <= 0
        ? C.promptDebt(q.chargeViaMp)
        : q.owedCents === 0
          ? C.promptRetained(q.prepaidCents)
          : C.promptDiscount(q.prepaidCents, q.owedCents);
    line = opts?.copagoCollected === true ? `${base} ${C.promptCopago}` : base;
  }
  return {
    bookingId,
    kind: q.feeKind,
    quoteCents: q.quoteCents,
    prepaidCents: q.prepaidCents,
    depositAppliedCents: q.depositAppliedCents,
    owedCents: q.owedCents,
    title: C.promptTitle(q.quoteCents),
    line,
    chargeLabel: C.charge,
    skipLabel: C.skip,
  };
}

// ─── El paciente cancela tarde (C-AUS4) ─────────────────────────────────────────────────────────────────────────────

/**
 * Tarde sin pagado de antemano ni multa aplicable → `whatsapp` (sin botón, sin escribir). Con cualquiera de las dos →
 * `forfeit` con la pérdida armada: lo pagado se pierde ENTERO (`forfeitCents`) y, si hay multa, `feeOwedCents` es lo que
 * se cobra aparte (multa − lo que cubre lo pagado). `quote` = `quoteAbsenceFee(kind LATE_CANCEL)` o null si no aplica.
 */
export function patientLatePenalty(args: {
  prepaidCents: number;
  quote: AbsenceFeeQuote | null;
}): PatientLatePenalty {
  const fee = args.quote?.kind === "fee" ? args.quote : null;
  const forfeit = Math.max(0, Math.trunc(args.prepaidCents));
  if (forfeit === 0 && !fee) return { mode: "whatsapp" };
  return {
    mode: "forfeit",
    forfeitCents: forfeit,
    feeCents: fee?.quoteCents ?? 0,
    feeOwedCents: fee?.owedCents ?? 0,
  };
}

/** R5: la pérdida que confirmó el paciente (`expected`) tiene que ser la de ahora; si no, `stale`. */
export function samePatientPenalty(a: PatientLatePenalty, b: PatientLatePenalty): boolean {
  if (a.mode !== b.mode) return false;
  if (a.mode === "whatsapp" || b.mode === "whatsapp") return true;
  return a.forfeitCents === b.forfeitCents && a.feeCents === b.feeCents && a.feeOwedCents === b.feeOwedCents;
}

// ─── Link (C-AUS8, D-AUS-12) ────────────────────────────────────────────────────────────────────────────────────────

/** LINK FREE con `feeId`: MP prendido, cuenta ACTIVE, `chargeViaMp` (de la regla y de hoy) y diferencia ≥ $1. */
export function feeLinkEligible(a: {
  chargeViaMp: boolean;
  mpEnabled: boolean;
  accountActive: boolean;
  owedCents: number;
}): boolean {
  return a.chargeViaMp && a.mpEnabled && a.accountActive && a.owedCents >= BOOKING_FEE_MIN_CENTS;
}

// ─── Estado del cargo: quién, qué se puede y qué se escribe (C-AUS5/7, W0-REV-1) ────────────────────────────────────

type FeeState = { status: BookingFeeStatus; paidVia: BookingFeePaidVia | null };

/** C-AUS7 / D-AUS-1: perdonan y generan SOLO el profesional del cargo o el Titular (`account.manage`). */
export function canDecideFee(a: {
  feePractitionerId: string;
  actorPractitionerId: string | null;
  canManageAccount: boolean;
}): boolean {
  return a.canManageAccount || (a.actorPractitionerId != null && a.actorPractitionerId === a.feePractitionerId);
}

/** Lo que el cargo debe todavía (0 si no está PENDING). */
export function feeOwedCents(f: { status: BookingFeeStatus; amountCents: number; depositAppliedCents: number }): number {
  return f.status === "PENDING" ? Math.max(0, f.amountCents - f.depositAppliedCents) : 0;
}

/** «Perdonar» (manual): PENDING o PAID(DEPOSIT) sí; cobrado a mano → anular antes; por MP → reintegro en Cobros. */
export function feeWaiveDecision(f: FeeState): "ok" | "uncollect-first" | "refund-in-cobros" | "already-waived" {
  if (f.status === "WAIVED") return "already-waived";
  if (f.status === "PENDING") return "ok";
  if (f.paidVia === "DEPOSIT") return "ok";
  return f.paidVia === "ONLINE" ? "refund-in-cobros" : "uncollect-first";
}

/**
 * Reactivar el turno (C-AUS7): sin cargo vivo → nada; PENDING o PAID por lo pagado → se perdona (`reactivated`); cobrado
 * a mano o por MP → se rechaza («Anulá el cobro del cargo antes de reactivar»).
 */
export function feeReactivateDecision(f: FeeState | null): "none" | "waive" | "blocked-manual" | "blocked-online" {
  if (!f || f.status === "WAIVED") return "none";
  if (f.status === "PENDING" || f.paidVia === "DEPOSIT") return "waive";
  return f.paidVia === "ONLINE" ? "blocked-online" : "blocked-manual";
}

/**
 * Perdonar (manual o al reactivar) escribe SOLO el perdón (handoff W0-REV / W0-REV-1): `status`, `waivedAt`,
 * `waivedByUserId`, `waiveReason` (y `updatedAt`, que pone Prisma). NUNCA el rastro del cobro: perdonar un PAID(DEPOSIT)
 * lo conserva (el guard lo exige) y perdonar un PENDING no inventa uno (el guard lo rechaza).
 */
export function waivePatch(a: { reason: "manual" | "reactivated"; byUserId: string; now: Date }): {
  status: "WAIVED";
  waivedAt: Date;
  waivedByUserId: string;
  waiveReason: BookingFeeWaiveReason;
} {
  return { status: "WAIVED", waivedAt: a.now, waivedByUserId: a.byUserId, waiveReason: a.reason };
}

/** Reintegro / contracargo del cobro de MP (webhook): PAID(ONLINE) → WAIVED `refunded`, sin quién, conservando el cobro. */
export function refundWaivePatch(now: Date): {
  status: "WAIVED";
  waivedAt: Date;
  waivedByUserId: null;
  waiveReason: "refunded";
} {
  return { status: "WAIVED", waivedAt: now, waivedByUserId: null, waiveReason: "refunded" };
}

/** «Cobrar» a mano (C-AS2): PENDING → PAID(MANUAL) con medio y quién. Caja cuenta `amountCents − depositAppliedCents`. */
export function collectManualPatch(a: { method: PaymentMethod; collectedById: string; now: Date }): {
  status: "PAID";
  paidVia: "MANUAL";
  paidAt: Date;
  paymentMethod: PaymentMethod;
  collectedById: string;
} {
  return { status: "PAID", paidVia: "MANUAL", paidAt: a.now, paymentMethod: a.method, collectedById: a.collectedById };
}

/** Webhook PAID del link del cargo (C-AUS8): PENDING → PAID(ONLINE) con el cobro que lo pagó. */
export function paidOnlinePatch(a: { chargeId: string; paidAt: Date }): {
  status: "PAID";
  paidVia: "ONLINE";
  paidAt: Date;
  paidChargeId: string;
} {
  return { status: "PAID", paidVia: "ONLINE", paidAt: a.paidAt, paidChargeId: a.chargeId };
}

/** «Anular cobro» (E11): PAID(MANUAL) → PENDING limpiando los 5 campos del cobro (el CHECK de PENDING lo exige). */
export function uncollectPatch(): {
  status: "PENDING";
  paidAt: null;
  paidVia: null;
  paymentMethod: null;
  collectedById: null;
  paidChargeId: null;
} {
  return { status: "PENDING", paidAt: null, paidVia: null, paymentMethod: null, collectedById: null, paidChargeId: null };
}
