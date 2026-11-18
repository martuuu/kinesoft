/**
 * CF6b W1 · PSM-K1 (M38 `cf6_plan_sena_multa`, ADR-052; `wip-20/cf6-design-psm.md` §B.3 C-PSM1/2/8/9/16, §B.4) · núcleo
 * PURO de la regla del plan: herencia EN BLOQUE (profesional > consultorio, D-CF6-B3), la foto (C-PSM2), la decisión de
 * cerrar / abrir con CAS (C-PSM1) y la COTIZACIÓN de la multa de un turno de plan (C-PSM8/9). Sin I/O ni reloj propio (el
 * caller pasa `at` / `now`), client-safe (solo `import type` de Prisma).
 *
 * Lo usan PSM-POL (`lib/plan-policy-internal.ts`: el set, el inherit y la vista de Configuración), PSM-PLAN (la foto en
 * `createPlanInTx` y C-PSM16), PSM-FEE (`quoteFeeInTx` con un turno de plan) y PSM-PORT (el aviso del plan).
 *
 * El monto de la SEÑA del plan (C-PSM3: % del pactado, tope, mínimo) es de PSM-K2 (`lib/plan-deposit-logic.ts`); acá solo
 * se decide si la foto tiene seña (`planRuleHasDeposit`).
 *
 * Tiempo: todo compara INSTANTES (`getTime()`), nunca días de calendario del host (corre igual en `TZ=UTC` y en AR).
 */
import type { BookingStatus } from "@prisma/client";
import {
  BOOKING_FEE_MAX_CENTS,
  BOOKING_FEE_MIN_CENTS,
  type BookingFeeKind,
} from "@/lib/booking-fees-types";
import {
  bookingFeeEligibility,
  percentOfCentsHalfUpPesos,
  ruleCoversInstant,
  type AbsenceFeeQuote,
  type PlanAbsenceFeeQuote,
} from "@/lib/absence-fee-logic";
import {
  isPlanDepositKind,
  isPlanFeeKind,
  type EffectivePlanPolicyRule,
  type PlanFeeRule,
  type PlanPolicyRuleValues,
  type PlanPolicyRuleVersion,
  type PlanPolicyRuleView,
} from "@/lib/plan-policy-types";

// ─── Filas crudas → versión (lo que lee POL; json_agg trae las fechas como texto) ────────────────────────────────────

/** Una fila de `PlanPolicyRule` como la devuelve Prisma o un `json_agg` (tipos `String`, fechas `Date` o ISO). */
export type RawPlanPolicyRuleRow = {
  id: string;
  practitionerId: string | null;
  depositKind: string;
  depositFixedCents: number | null;
  depositPercentBps: number | null;
  feeKind: string;
  feeFixedCents: number | null;
  feePercentBps: number | null;
  feeOnNoShow: boolean;
  feeOnLateCancel: boolean;
  chargeViaMp: boolean;
  effectiveFrom: Date | string;
  effectiveTo: Date | string | null;
};

const asDate = (v: Date | string): Date => (v instanceof Date ? v : new Date(v));

/**
 * Angosta una fila. Un tipo fuera del CHECK o una fecha inválida es imposible con M38; si apareciera (base tocada a mano)
 * se tira con el id y sin datos: cobrar una seña o un cargo con una forma inventada sería peor que un 500 visible (mismo
 * criterio que `ruleFromRaw` de `lib/booking-policy-logic.ts`).
 */
export function planPolicyRuleFromRow(r: RawPlanPolicyRuleRow): PlanPolicyRuleVersion {
  const from = asDate(r.effectiveFrom);
  const to = r.effectiveTo == null ? null : asDate(r.effectiveTo);
  if (!isPlanDepositKind(r.depositKind) || !isPlanFeeKind(r.feeKind) || Number.isNaN(from.getTime()) || (to && Number.isNaN(to.getTime()))) {
    throw new Error(`[plan-policy] PlanPolicyRule ${r.id}: valor fuera de los CHECK de la base`);
  }
  return {
    id: r.id,
    practitionerId: r.practitionerId,
    depositKind: r.depositKind,
    depositFixedCents: r.depositFixedCents,
    depositPercentBps: r.depositPercentBps,
    feeKind: r.feeKind,
    feeFixedCents: r.feeFixedCents,
    feePercentBps: r.feePercentBps,
    feeOnNoShow: r.feeOnNoShow === true,
    feeOnLateCancel: r.feeOnLateCancel === true,
    chargeViaMp: r.chargeViaMp === true,
    effectiveFrom: from,
    effectiveTo: to,
  };
}

/** Los valores editables de una versión (sin id ni vigencia). */
export function planPolicyValuesOf(v: PlanPolicyRuleValues): PlanPolicyRuleValues {
  return {
    depositKind: v.depositKind,
    depositFixedCents: v.depositFixedCents,
    depositPercentBps: v.depositPercentBps,
    feeKind: v.feeKind,
    feeFixedCents: v.feeFixedCents,
    feePercentBps: v.feePercentBps,
    feeOnNoShow: v.feeOnNoShow,
    feeOnLateCancel: v.feeOnLateCancel,
    chargeViaMp: v.chargeViaMp,
  };
}

/** La vista de una versión (fecha ISO: cruza al cliente). */
export function planPolicyRuleViewOf(v: PlanPolicyRuleVersion): PlanPolicyRuleView {
  return { ...planPolicyValuesOf(v), id: v.id, practitionerId: v.practitionerId, effectiveFrom: v.effectiveFrom.toISOString() };
}

export function samePlanPolicyRule(a: PlanPolicyRuleValues, b: PlanPolicyRuleValues): boolean {
  return (
    a.depositKind === b.depositKind &&
    a.depositFixedCents === b.depositFixedCents &&
    a.depositPercentBps === b.depositPercentBps &&
    a.feeKind === b.feeKind &&
    a.feeFixedCents === b.feeFixedCents &&
    a.feePercentBps === b.feePercentBps &&
    a.feeOnNoShow === b.feeOnNoShow &&
    a.feeOnLateCancel === b.feeOnLateCancel &&
    a.chargeViaMp === b.chargeViaMp
  );
}

/**
 * Lo que el editor manda: con NONE, monto y porcentaje en null (y, en la multa, los motivos en false), porque el CHECK
 * `PlanPolicyRule_{deposit,fee}_check` lo exige. Con FIXED / PERCENT, el campo del otro tipo en null. No inventa montos:
 * un FIXED sin monto sigue sin monto y lo frena el zod con su copy.
 */
export function normalizePlanPolicyValues(v: PlanPolicyRuleValues): PlanPolicyRuleValues {
  const feeOff = v.feeKind === "NONE";
  return {
    depositKind: v.depositKind,
    depositFixedCents: v.depositKind === "FIXED" ? v.depositFixedCents : null,
    depositPercentBps: v.depositKind === "PERCENT" ? v.depositPercentBps : null,
    feeKind: v.feeKind,
    feeFixedCents: v.feeKind === "FIXED" ? v.feeFixedCents : null,
    feePercentBps: v.feeKind === "PERCENT" ? v.feePercentBps : null,
    feeOnNoShow: feeOff ? false : v.feeOnNoShow,
    feeOnLateCancel: feeOff ? false : v.feeOnLateCancel,
    chargeViaMp: v.chargeViaMp,
  };
}

// ─── Herencia EN BLOQUE (C-PSM1, D-CF6-B3) ──────────────────────────────────────────────────────────────────────────

/**
 * La versión que rige en `at` para el responsable del plan: la SUYA que cubre ese instante, aunque esté en NONE/NONE
 * (apagar es una versión, no un hueco: así un profesional puede no cobrar seña ni multa en un consultorio que sí); si no
 * tiene (nunca tuvo, o cerró la propia con «Usar la del consultorio»), la del consultorio que lo cubre; si tampoco, null.
 * La propia manda EN BLOQUE: nunca seña de una y multa de la otra. `practitionerId` null (plan sin responsable) = solo la
 * del consultorio. Las versiones de otro profesional se ignoran; con dos que cubren el instante (dato roto) gana la de
 * `effectiveFrom` más nuevo, como `absenceRuleVersionAt`. Vigencia semiabierta `effectiveFrom ≤ at < effectiveTo`.
 */
export function planRuleVersionAt<V extends Pick<PlanPolicyRuleVersion, "practitionerId" | "effectiveFrom" | "effectiveTo">>(
  versions: readonly V[],
  practitionerId: string | null,
  at: Date
): V | null {
  const pick = (owner: string | null) =>
    versions
      .filter((v) => v.practitionerId === owner && ruleCoversInstant(v, at))
      .sort((a, b) => b.effectiveFrom.getTime() - a.effectiveFrom.getTime())[0] ?? null;
  return (practitionerId != null ? pick(practitionerId) : null) ?? pick(null);
}

/**
 * La regla vigente de un alcance para Configuración / Mi agenda / la línea del alta (sobre las VIGENTES que trae POL).
 * `practitionerId` null = el consultorio. La propia manda en bloque aunque esté en NONE/NONE.
 */
export function effectivePlanPolicyRule(
  view: { clinicPlanRule: PlanPolicyRuleView | null; practitionerPlanRules: Record<string, PlanPolicyRuleView> },
  practitionerId: string | null
): EffectivePlanPolicyRule {
  const own = practitionerId != null ? (view.practitionerPlanRules[practitionerId] ?? null) : null;
  if (own) return { rule: own, scope: "practitioner", inherits: false };
  const clinic = view.clinicPlanRule;
  return { rule: clinic, scope: clinic ? "clinic" : null, inherits: practitionerId != null };
}

// ─── La foto (C-PSM2) ───────────────────────────────────────────────────────────────────────────────────────────────

export function planRuleHasDeposit(v: Pick<PlanPolicyRuleValues, "depositKind">): boolean {
  return v.depositKind !== "NONE";
}

export function planRuleHasFee(v: Pick<PlanPolicyRuleValues, "feeKind" | "feeOnNoShow" | "feeOnLateCancel">): boolean {
  return v.feeKind !== "NONE" && (v.feeOnNoShow || v.feeOnLateCancel);
}

/**
 * C-PSM2: el `planRuleId` que escribe el alta del plan. Solo si la versión vigente del responsable (o la del consultorio)
 * tiene seña o multa distinta de NONE; si no, NULL (= el plan no tiene seña ni multa del plan). Es la letra que repite el
 * SQL de una sentencia de PSM-PLAN: este puro es la referencia de sus tests.
 */
export function planRuleSnapshotId(
  v: (Pick<PlanPolicyRuleVersion, "id"> & Pick<PlanPolicyRuleValues, "depositKind" | "feeKind" | "feeOnNoShow" | "feeOnLateCancel">) | null
): string | null {
  if (!v) return null;
  return planRuleHasDeposit(v) || planRuleHasFee(v) ? v.id : null;
}

/**
 * C-PSM16 «Aplicar la regla vigente» (solo la multa; no genera seña): escribe SOLO si el plan no tiene foto y la vigente
 * tiene la multa prendida. `expectedPlanRuleId` = la versión que el usuario vio en el `useConfirm` (CAS: si cambió, se
 * vuelve a preguntar con el monto nuevo). Plan archivado o sin responsable lo rechaza el caller antes (PSM-PLAN).
 */
export function planRuleApplyDecision(a: {
  programPlanRuleId: string | null;
  current: (Pick<PlanPolicyRuleVersion, "id"> & Pick<PlanPolicyRuleValues, "feeKind" | "feeOnNoShow" | "feeOnLateCancel">) | null;
  expectedPlanRuleId: string;
}): "apply" | "already" | "no-fee" | "changed" {
  if (a.programPlanRuleId != null) return "already";
  if (!a.current || !planRuleHasFee(a.current)) return "no-fee";
  if (a.current.id !== a.expectedPlanRuleId) return "changed";
  return "apply";
}

// ─── Cerrar y abrir con CAS (C-PSM1) ────────────────────────────────────────────────────────────────────────────────

/**
 * «Guardar» bajo el lock del alcance, contra la vigente LEÍDA bajo el lock (`open`): si no es la que vio el editor
 * (`expectedOpenId`), conflicto; si los valores son los mismos, nada (mismo id); si no, cerrar `closeId` (si hay) y abrir
 * una versión nueva desde ahora. Mismo molde que `writeAbsenceFeeRuleVersionInTx` (`kind: "same"`).
 */
export function decidePlanPolicySet(a: {
  open: (PlanPolicyRuleValues & { id: string }) | null;
  expectedOpenId: string | null;
  next: PlanPolicyRuleValues;
}): { kind: "conflict" } | { kind: "same"; id: string } | { kind: "write"; closeId: string | null } {
  if ((a.open?.id ?? null) !== a.expectedOpenId) return { kind: "conflict" };
  if (a.open && samePlanPolicyRule(a.open, a.next)) return { kind: "same", id: a.open.id };
  return { kind: "write", closeId: a.open?.id ?? null };
}

/** «Usar la del consultorio»: cierra la vigente propia del profesional, si es la que vio el editor. Sin abrir otra. */
export function decidePlanPolicyInherit(a: {
  open: { id: string } | null;
  expectedOpenId: string;
}): { kind: "conflict" } | { kind: "close"; closeId: string } {
  if (!a.open || a.open.id !== a.expectedOpenId) return { kind: "conflict" };
  return { kind: "close", closeId: a.open.id };
}

// ─── Multa del plan: monto y cotización (C-PSM8/9, D-CF6-B7/B8/B9) ──────────────────────────────────────────────────

/**
 * La base del % de la multa del plan (C-PSM8 / D-CF6-B7): con precio, la cuota de la sesión
 * (`COALESCE(Session.priceCents, pricePerSessionCents)`, la arma el SQL de PSM-FEE); sin precio
 * (`TreatmentProgram.pricingMode` NULL), el precio Particular (`particularQuoteCents`, la escalera de `lib/copago.ts`).
 */
export type PlanFeeBase = {
  /** `TreatmentProgram.pricingMode IS NOT NULL`. */
  planHasPrice: boolean;
  /** `COALESCE(Session.priceCents, pricePerSessionCents)`; null si el turno no tiene cuota. */
  sessionPriceCents: number | null;
  /** Profesional → «Particular» → servicio (sin overrides), como el turno suelto. */
  particularQuoteCents: number | null;
};

/**
 * La multa del plan en centavos: FIXED tal cual; PERCENT sobre la base de `PlanFeeBase`, half-up a pesos con
 * `percentOfCentsHalfUpPesos` (D-AUS-11). 0 = sin cargo (multa apagada, sin base, o menos de $1). Nunca supera el tope del
 * CHECK `BookingFee_amount_check`. Con precio y sin cuota NO cae al Particular: el plan tiene precio y esa sesión no (una
 * sesión de cortesía), así que no hay sobre qué calcular.
 */
export function planFeeAmountCents(
  rule: Pick<PlanFeeRule, "feeKind" | "feeFixedCents" | "feePercentBps">,
  base: PlanFeeBase
): number {
  let raw = 0;
  if (rule.feeKind === "FIXED") raw = rule.feeFixedCents ?? 0;
  else if (rule.feeKind === "PERCENT") {
    const b = base.planHasPrice ? base.sessionPriceCents : base.particularQuoteCents;
    raw = b == null ? 0 : percentOfCentsHalfUpPesos(b, rule.feePercentBps ?? 0);
  }
  if (!Number.isInteger(raw) || raw < BOOKING_FEE_MIN_CENTS) return 0;
  return Math.min(raw, BOOKING_FEE_MAX_CENTS);
}

/**
 * C-PSM8: la cotización del cargo de un turno de plan. Rige SOLO la foto (`TreatmentProgram.planRuleId`, D-CF6-B8): ni la
 * regla de hoy ni la multa por turno. Elegible si estaba CONFIRMED (`fromStatus`), tiene paciente y el motivo está prendido
 * en la foto; que una cancelación sea «tarde» lo decide el caller ANTES con `isLateCancel` y el plazo efectivo del
 * profesional del turno (C-AUS3 / E13), igual que con el turno suelto. Monto por `planFeeAmountCents`; menos de $1 = sin
 * cargo. Lo pagado de antemano NO se aplica (D-CF6-B9: sigue contando en el saldo del plan por D-CF5-14; aplicarlo lo
 * contaría dos veces): `prepaidCents = 0`, `depositAppliedCents = 0`, nace PENDING por el total (la base lo exige).
 *
 * Sin foto (`planRule` null) → `none / plan`: los planes de antes de M38 nunca cobran (C-PSM2).
 */
export function quotePlanAbsenceFee(args: {
  kind: BookingFeeKind;
  booking: { fromStatus: BookingStatus; programId: string; patientId: string | null };
  /** La versión de la foto del plan (null = el plan no tiene `planRuleId`). */
  planRule: PlanFeeRule | null;
  base: PlanFeeBase;
}): AbsenceFeeQuote {
  const rule = args.planRule;
  const ineligible = bookingFeeEligibility({
    fromStatus: args.booking.fromStatus,
    programId: args.booking.programId,
    patientId: args.booking.patientId,
    planRuleId: rule?.id ?? null,
  });
  if (ineligible) return { kind: "none", reason: ineligible };
  if (!rule) return { kind: "none", reason: "plan" };
  const on = rule.feeKind !== "NONE" && (args.kind === "NO_SHOW" ? rule.feeOnNoShow : rule.feeOnLateCancel);
  if (!on) return { kind: "none", reason: "kind-off" };
  const amount = planFeeAmountCents(rule, args.base);
  if (amount < BOOKING_FEE_MIN_CENTS) return { kind: "none", reason: "below-min" };
  const quote: PlanAbsenceFeeQuote = {
    kind: "fee",
    scope: "plan",
    feeKind: args.kind,
    ruleId: null,
    planRuleId: rule.id,
    quoteCents: amount,
    prepaidCents: 0,
    depositAppliedCents: 0,
    owedCents: amount,
    status: "PENDING",
    paidVia: null,
    chargeViaMp: rule.chargeViaMp,
  };
  return quote;
}
