/**
 * BC3 W1 · AUS-CFG (C-AUS1, decisiones 15 y 33; D-AUS-13/14/15/22): tipos, zod y copy de la CONFIGURACIÓN de la regla por
 * profesional. Client-safe (sin Prisma ni server-only): la tarjeta de Configuración (consultorio) y la de «Mi agenda»
 * (profesional) validan con los MISMOS schemas que las actions, así el error de forma se ve antes de mandar.
 *
 * Lo que configura (las actions viven en `lib/practitioner-booking-policy.ts` y `lib/absence-fee-rules.ts`):
 *  - `PractitionerBookingPolicy` (M33): plazo para cancelar, plazo para reprogramar y seña del profesional. Cada plazo
 *    hereda solo (NULL = «Usar la del consultorio»: `Tenant.portal*MinMinutes`); la seña hereda EN BLOQUE (D-AUS-14:
 *    `deposit = null` = la de `BookingPaymentPolicy`, modo + tipo + monto juntos). Cuenta y nota de cancelación son
 *    siempre del consultorio (C-AUS1): no viajan acá.
 *  - `AbsenceFeeRule` (M33): la multa, versionada y append-only. Una vigente del consultorio (`practitionerId` null) y
 *    una por profesional. Cambiar = cerrar la vigente + abrir otra desde ahora; apagar = versión `active = false`;
 *    volver a heredar = cerrar la del profesional (sin abrir otra). La multa nace apagada: sin fila no hay multa
 *    (D-AUS-22).
 *
 * Los zod son espejo de los CHECK de M33 (`PractitionerBookingPolicy_windows_check` / `_deposit_check`,
 * `AbsenceFeeRule_amount_check` / `_triggers_check`): un input que pasa no puede ser un 23514.
 *
 * PHI (C-AUS8): los payloads de audit (`*AuditPayload`) llevan SOLO ids, centavos, bps, minutos y booleanos; nunca
 * nombres, servicio ni diagnóstico.
 */
import { z } from "zod";
import {
  BOOKING_CHARGE_KINDS,
  BOOKING_PAYMENT_MODES,
  PERCENT_BPS_MAX,
  type BookingChargeKind,
  type BookingPaymentMode,
} from "@/lib/booking-payment-policy-types";
// CF6b PSM-POL: la vista de la regla del plan (client-safe, de PSM-K1) viaja en `BookingPolicyConfigView`.
import type { PlanPolicyConfigView } from "@/lib/plan-policy-types";

// ── Topes (= CHECK de M33) ─────────────────────────────────────────────────────────────────────────────────────────

/** `PractitionerBookingPolicy_windows_check` = los topes de `Tenant_portal*_check` de M27 (0..14 días, en minutos). */
export const PRACTITIONER_WINDOW_MAX_MINUTES = 20_160;
/** Monto fijo de la seña o de la multa: $1 .. $1.000.000 (`*_deposit_check` / `AbsenceFeeRule_amount_check`). */
export const POLICY_FIXED_MIN_CENTS = 100;
export const POLICY_FIXED_MAX_CENTS = 100_000_000;

export const ABSENCE_FEE_AMOUNT_KINDS = ["FIXED", "PERCENT"] as const;
export type AbsenceFeeAmountKind = (typeof ABSENCE_FEE_AMOUNT_KINDS)[number];

// ── Ids ────────────────────────────────────────────────────────────────────────────────────────────────────────────

const Id = z.string().trim().min(1).max(64);
const ExpectedUpdatedAt = z.string().datetime({ offset: true }).nullable();

// ── Seña del profesional (en bloque) ───────────────────────────────────────────────────────────────────────────────

/** La seña propia del profesional: los 4 campos juntos (D-AUS-14). `null` en el input = la del consultorio. */
export type PractitionerDepositInput = {
  mode: BookingPaymentMode;
  kind: BookingChargeKind;
  fixedCents: number | null;
  percentBps: number | null;
};

const amountIssues = (
  p: { kind: string; fixedCents: number | null; percentBps: number | null },
  ctx: z.RefinementCtx,
  copy: { fixed: string; percent: string },
) => {
  if (p.kind === "FIXED" && p.fixedCents == null) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["fixedCents"], message: copy.fixed });
  }
  if (p.kind === "PERCENT" && p.percentBps == null) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["percentBps"], message: copy.percent });
  }
  if (p.kind !== "FIXED" && p.fixedCents != null) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["fixedCents"], message: "El monto fijo va solo con «monto fijo»." });
  }
  if (p.kind !== "PERCENT" && p.percentBps != null) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["percentBps"], message: "El porcentaje va solo con «porcentaje»." });
  }
};

export const PractitionerDepositSchema = z
  .object({
    mode: z.enum(BOOKING_PAYMENT_MODES),
    kind: z.enum(BOOKING_CHARGE_KINDS),
    fixedCents: z.number().int().min(POLICY_FIXED_MIN_CENTS).max(POLICY_FIXED_MAX_CENTS).nullable(),
    percentBps: z.number().int().min(1).max(PERCENT_BPS_MAX).nullable(),
  })
  .strict()
  .superRefine((p, ctx) => amountIssues(p, ctx, { fixed: "Poné el monto de la seña.", percent: "Poné el porcentaje de la seña." }));

const WindowMinutes = z.number().int().min(0).max(PRACTITIONER_WINDOW_MAX_MINUTES).nullable();

/**
 * Input de `setPractitionerBookingPolicy`. El form ENTERO (como `savePortalSettings`): un campo ausente sería ambiguo entre
 * «Usar la del consultorio» y «no tocar». `null` = «Usar la del consultorio». `expectedUpdatedAt` = el `updatedAt` que vio
 * el editor (null = no había fila): optimistic lock, dos pestañas no se pisan en silencio.
 */
export const PractitionerBookingPolicySchema = z
  .object({
    practitionerId: Id,
    cancelMinMinutes: WindowMinutes,
    rescheduleMinMinutes: WindowMinutes,
    deposit: PractitionerDepositSchema.nullable(),
    expectedUpdatedAt: ExpectedUpdatedAt,
  })
  .strict();
export type PractitionerBookingPolicyInput = z.input<typeof PractitionerBookingPolicySchema>;

/** Lo que guarda (y devuelve) la fila del profesional, sin metadatos. Todo `null` = hereda todo. */
export type PractitionerBookingPolicyValues = {
  cancelMinMinutes: number | null;
  rescheduleMinMinutes: number | null;
  deposit: PractitionerDepositInput | null;
};

export const INHERIT_ALL_POLICY: PractitionerBookingPolicyValues = {
  cancelMinMinutes: null,
  rescheduleMinMinutes: null,
  deposit: null,
};

export function samePractitionerPolicy(a: PractitionerBookingPolicyValues, b: PractitionerBookingPolicyValues): boolean {
  if (a.cancelMinMinutes !== b.cancelMinMinutes || a.rescheduleMinMinutes !== b.rescheduleMinMinutes) return false;
  if (a.deposit === null || b.deposit === null) return a.deposit === b.deposit;
  return (
    a.deposit.mode === b.deposit.mode &&
    a.deposit.kind === b.deposit.kind &&
    a.deposit.fixedCents === b.deposit.fixedCents &&
    a.deposit.percentBps === b.deposit.percentBps
  );
}

/** Columnas de `PractitionerBookingPolicy` ↔ valores (la seña, todo o nada como el CHECK). */
export type PractitionerBookingPolicyColumns = {
  cancelMinMinutes: number | null;
  rescheduleMinMinutes: number | null;
  depositMode: string | null;
  depositKind: string | null;
  depositFixedCents: number | null;
  depositPercentBps: number | null;
};

export function policyColumnsOf(v: PractitionerBookingPolicyValues): PractitionerBookingPolicyColumns {
  return {
    cancelMinMinutes: v.cancelMinMinutes,
    rescheduleMinMinutes: v.rescheduleMinMinutes,
    depositMode: v.deposit?.mode ?? null,
    depositKind: v.deposit?.kind ?? null,
    depositFixedCents: v.deposit?.fixedCents ?? null,
    depositPercentBps: v.deposit?.percentBps ?? null,
  };
}

const asMode = (v: string | null): BookingPaymentMode | null =>
  (BOOKING_PAYMENT_MODES as readonly string[]).includes(v ?? "") ? (v as BookingPaymentMode) : null;
const asKind = (v: string | null): BookingChargeKind | null =>
  (BOOKING_CHARGE_KINDS as readonly string[]).includes(v ?? "") ? (v as BookingChargeKind) : null;

/** Inversa de `policyColumnsOf`. Un modo o tipo fuera del CHECK no puede existir; si existiera, la seña se lee heredada. */
export function policyValuesOf(c: PractitionerBookingPolicyColumns): PractitionerBookingPolicyValues {
  const mode = asMode(c.depositMode);
  const kind = asKind(c.depositKind);
  return {
    cancelMinMinutes: c.cancelMinMinutes,
    rescheduleMinMinutes: c.rescheduleMinMinutes,
    deposit:
      mode && kind ? { mode, kind, fixedCents: c.depositFixedCents, percentBps: c.depositPercentBps } : null,
  };
}

// ── Multa (AbsenceFeeRule) ─────────────────────────────────────────────────────────────────────────────────────────

/** Los campos de una versión de la multa (lo que el editor manda y lo que se compara para «sin cambios»). */
export type AbsenceFeeRuleValues = {
  active: boolean;
  amountKind: AbsenceFeeAmountKind;
  fixedCents: number | null;
  percentBps: number | null;
  onNoShow: boolean;
  onLateCancel: boolean;
  chargeViaMp: boolean;
};

/**
 * Input de `setAbsenceFeeRule`. `practitionerId` null = la del consultorio. `expectedOpenId` = la versión vigente que vio
 * el editor (null = no había): CAS contra la vigente leída bajo el lock. El monto viaja SIEMPRE, también con la multa
 * apagada (el CHECK `AbsenceFeeRule_amount_check` lo exige en toda versión: el editor conserva el último).
 * Prendida exige «por ausente» y/o «por cancelación tardía» (`AbsenceFeeRule_triggers_check`).
 */
export const AbsenceFeeRuleSchema = z
  .object({
    practitionerId: Id.nullable(),
    expectedOpenId: Id.nullable(),
    active: z.boolean(),
    amountKind: z.enum(ABSENCE_FEE_AMOUNT_KINDS),
    fixedCents: z.number().int().min(POLICY_FIXED_MIN_CENTS).max(POLICY_FIXED_MAX_CENTS).nullable(),
    percentBps: z.number().int().min(1).max(PERCENT_BPS_MAX).nullable(),
    onNoShow: z.boolean(),
    onLateCancel: z.boolean(),
    chargeViaMp: z.boolean(),
  })
  .strict()
  .superRefine((p, ctx) => {
    amountIssues({ kind: p.amountKind, fixedCents: p.fixedCents, percentBps: p.percentBps }, ctx, {
      fixed: "Poné el monto del cargo.",
      percent: "Poné el porcentaje del cargo.",
    });
    if (p.active && !p.onNoShow && !p.onLateCancel) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["onNoShow"],
        message: "Elegí si el cargo va por ausencia, por cancelación tardía o por las dos.",
      });
    }
  });
export type AbsenceFeeRuleInput = z.input<typeof AbsenceFeeRuleSchema>;

/** Input de `inheritAbsenceFeeRule` («Usar la del consultorio»): cierra la vigente del profesional, sin abrir otra. */
export const InheritAbsenceFeeRuleSchema = z
  .object({ practitionerId: Id, expectedOpenId: Id })
  .strict();
export type InheritAbsenceFeeRuleInput = z.input<typeof InheritAbsenceFeeRuleSchema>;

export function sameAbsenceFeeRule(a: AbsenceFeeRuleValues, b: AbsenceFeeRuleValues): boolean {
  return (
    a.active === b.active &&
    a.amountKind === b.amountKind &&
    a.fixedCents === b.fixedCents &&
    a.percentBps === b.percentBps &&
    a.onNoShow === b.onNoShow &&
    a.onLateCancel === b.onLateCancel &&
    a.chargeViaMp === b.chargeViaMp
  );
}

export function absenceFeeRuleValuesOf(r: {
  active: boolean;
  amountKind: string;
  fixedCents: number | null;
  percentBps: number | null;
  onNoShow: boolean;
  onLateCancel: boolean;
  chargeViaMp: boolean;
}): AbsenceFeeRuleValues {
  return {
    active: r.active,
    amountKind: r.amountKind === "PERCENT" ? "PERCENT" : "FIXED",
    fixedCents: r.fixedCents,
    percentBps: r.percentBps,
    onNoShow: r.onNoShow,
    onLateCancel: r.onLateCancel,
    chargeViaMp: r.chargeViaMp,
  };
}

// ── Vistas (las arma `loadBookingPolicyConfigInTx` para Configuración y «Mi agenda») ───────────────────────────────

/** Una versión VIGENTE de la multa. */
export type AbsenceFeeRuleView = AbsenceFeeRuleValues & {
  id: string;
  practitionerId: string | null;
  effectiveFrom: string; // ISO
};

/** El override de un profesional tal cual está en la fila (sin resolver la herencia: eso es `effectiveBookingPolicy`). */
export type PractitionerBookingPolicyView = PractitionerBookingPolicyValues & {
  practitionerId: string;
  updatedAt: string; // ISO: el `expectedUpdatedAt` del próximo guardado
};

/**
 * CF6b PSM-POL (C-PSM15): suma la regla del PLAN (`clinicPlanRule` / `practitionerPlanRules`, M38) como TERCER `json_agg`
 * de la misma sentencia de `loadBookingPolicyConfigInTx` (+0 sentencias en Configuración). Es otra tabla y otra regla: la
 * seña y la multa del plan no se mezclan con la multa por turno (D-CF6-B1), solo viajan en la misma lectura.
 */
export type BookingPolicyConfigView = PlanPolicyConfigView & {
  /** La multa vigente del consultorio (null = sin multa, D-AUS-22). */
  clinicFeeRule: AbsenceFeeRuleView | null;
  /** Las multas vigentes propias de los profesionales (sin entrada = hereda la del consultorio). */
  practitionerFeeRules: Record<string, AbsenceFeeRuleView>;
  /** Los overrides de plazos y seña (sin entrada = hereda todo). */
  practitionerPolicies: Record<string, PractitionerBookingPolicyView>;
};

// ── Audit (sin PHI) ────────────────────────────────────────────────────────────────────────────────────────────────

export const BOOKING_POLICY_CONFIG_AUDIT = {
  /** Abre una versión de la multa (y cierra la anterior, si había). Entity `AbsenceFeeRule`, id = la versión nueva. */
  feeRuleSet: "absence_fee_rule.set",
  /** «Usar la del consultorio»: cierra la versión del profesional. Entity `AbsenceFeeRule`, id = la cerrada. */
  feeRuleInherit: "absence_fee_rule.inherit",
  /** Plazos y seña del profesional. Entity `PractitionerBookingPolicy`, id = el profesional. */
  policyUpdate: "practitioner_booking_policy.update",
} as const;

// ── Copy (voseo) ───────────────────────────────────────────────────────────────────────────────────────────────────

export const BOOKING_POLICY_CONFIG_COPY = {
  forbiddenClinic: "Solo el titular o quien tenga «Configuración» (no la Secretaría ni Facturación) configura el cargo por ausencia del consultorio.",
  forbiddenPractitioner:
    "Solo el profesional o quien tenga «Configuración» (no la Secretaría ni Facturación) cambia sus plazos, su seña y su cargo por ausencia.",
  notFound: "Profesional no encontrado.",
  invalidRule: "Revisá los datos del cargo por ausencia.",
  invalidPolicy: "Revisá los plazos y la seña.",
  conflict: "Otra persona cambió esto mientras lo editabas. Recargá la página y revisá antes de guardar.",
  saveFailed: "No pudimos guardar. Probá de nuevo.",
} as const;
