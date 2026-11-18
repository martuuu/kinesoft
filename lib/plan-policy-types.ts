/**
 * CF6b W1 · PSM-K1 (M38 `cf6_plan_sena_multa`, ADR-052; `wip-20/cf6-design-psm.md` §B.3 C-PSM1/2/8/9/16, §B.4 B3/B7/B8) ·
 * vocabulario, zod, copy, audit y mapeo de errores de la REGLA DEL PLAN (`PlanPolicyRule`: la seña del plan y la multa del
 * plan, juntas). Client-safe (sin Prisma runtime, sin `server-only`, sin `next/*`): lo importan las actions y el internal de
 * PSM-POL (`lib/plan-policy{,-internal}.ts`), el alta del plan (PSM-PLAN, la foto), la tarjeta de Configuración / Mi agenda
 * (PSM-U-CFG, valida con el MISMO schema antes de mandar) y la lógica pura (`lib/plan-policy-logic.ts`).
 *
 * Los literales y topes son los de los CHECK de M38 (`PlanPolicyRule_deposit_check` / `_fee_check`): un input que pasa
 * `PlanPolicyRuleSchema` no puede ser un 23514. En Prisma las columnas son `String`: el caller angosta con `isPlan*Kind` o
 * con `planPolicyRuleFromRow` (que tira ante un valor imposible, como `ruleFromRaw` de `lib/booking-policy-logic.ts`).
 *
 * Por qué una tabla propia y no una columna de ámbito en `AbsenceFeeRule` (D-CF6-B1): con un rollback de código, el código
 * viejo leería la regla del plan como multa por turno (`lib/booking-policy-internal.ts:96-116`).
 *
 * PHI (C-PSM1/13): los audits llevan SOLO ids, centavos, bps, tipos y booleanos (`PlanPolicyAuditPayload` es cerrado: un
 * campo de texto libre no compila). Ningún copy de acá nombra paciente, servicio, profesional ni diagnóstico.
 */
import { z } from "zod";

// ─── Vocabulario y topes (CHECK de M38) ─────────────────────────────────────────────────────────────────────────────

/** Seña del plan: NONE = sin seña · FIXED = monto fijo · PERCENT = bps del total pactado del plan AL CREARLO (C-PSM3). */
export const PLAN_DEPOSIT_KINDS = ["NONE", "FIXED", "PERCENT"] as const;
export type PlanDepositKind = (typeof PLAN_DEPOSIT_KINDS)[number];

/** Multa del plan: NONE = sin multa · FIXED = monto fijo · PERCENT = bps del precio de la sesión (C-PSM8, B7). */
export const PLAN_FEE_KINDS = ["NONE", "FIXED", "PERCENT"] as const;
export type PlanFeeKind = (typeof PLAN_FEE_KINDS)[number];

/** `depositFixedCents` / `feeFixedCents` BETWEEN 100 AND 100000000 ($1 .. $1.000.000), como `AbsenceFeeRule`. */
export const PLAN_POLICY_FIXED_MIN_CENTS = 100;
export const PLAN_POLICY_FIXED_MAX_CENTS = 100_000_000;
/** `depositPercentBps` / `feePercentBps` BETWEEN 1 AND 10000 (0,01 % .. 100 %). */
export const PLAN_POLICY_PERCENT_BPS_MAX = 10_000;

const inList =
  <T extends string>(list: readonly T[]) =>
  (v: unknown): v is T =>
    typeof v === "string" && (list as readonly string[]).includes(v);
export const isPlanDepositKind = inList(PLAN_DEPOSIT_KINDS);
export const isPlanFeeKind = inList(PLAN_FEE_KINDS);

// ─── Forma de la regla (C-PSM1) ─────────────────────────────────────────────────────────────────────────────────────

/**
 * Los campos EDITABLES de una versión (lo que manda el editor y lo que se compara para «sin cambios»). La seña y la multa
 * viajan juntas: la versión propia del profesional manda EN BLOQUE (D-CF6-B3), así que no hay «heredar solo la seña».
 * Apagar = una versión con NONE en las dos (no es lo mismo que «Usar la del consultorio», que cierra la propia).
 */
export type PlanPolicyRuleValues = {
  depositKind: PlanDepositKind;
  depositFixedCents: number | null;
  depositPercentBps: number | null;
  feeKind: PlanFeeKind;
  feeFixedCents: number | null;
  feePercentBps: number | null;
  /** Cobra por Ausente. Con `feeKind = NONE` va en false (el CHECK lo exige). */
  feeOnNoShow: boolean;
  /** Cobra por cancelación tardía (plazo efectivo del profesional del turno, C-AUS3 / E13). */
  feeOnLateCancel: boolean;
  /** Los cargos del plan se pueden pagar por link de Mercado Pago; la seña también (C-PSM5: «Pagar la seña» del portal). */
  chargeViaMp: boolean;
};

/** Una versión de `PlanPolicyRule` ya angostada (lo que lee el server: fechas como `Date`). */
export type PlanPolicyRuleVersion = PlanPolicyRuleValues & {
  id: string;
  /** null = la del consultorio. */
  practitionerId: string | null;
  effectiveFrom: Date;
  effectiveTo: Date | null;
};

/** Lo que necesita la multa del plan de la foto (C-PSM8): la parte «multa» de la versión, con su id. */
export type PlanFeeRule = Pick<
  PlanPolicyRuleVersion,
  "id" | "feeKind" | "feeFixedCents" | "feePercentBps" | "feeOnNoShow" | "feeOnLateCancel" | "chargeViaMp"
>;

/** Una versión VIGENTE para mostrar (cruza al cliente: fecha ISO). */
export type PlanPolicyRuleView = PlanPolicyRuleValues & {
  id: string;
  practitionerId: string | null;
  effectiveFrom: string; // ISO
};

/** Lo que Configuración y Mi agenda necesitan de la regla del plan (PSM-POL lo arma como tercer `json_agg`, C-PSM15 +0). */
export type PlanPolicyConfigView = {
  /** La vigente del consultorio (null = sin seña ni multa del plan: «nace apagada», como la multa por turno). */
  clinicPlanRule: PlanPolicyRuleView | null;
  /** Las vigentes propias de los profesionales (sin entrada = hereda la del consultorio EN BLOQUE). */
  practitionerPlanRules: Record<string, PlanPolicyRuleView>;
};

/** La regla que rige HOY para un alcance, con de dónde sale (lo que muestran la tarjeta y la línea del alta del plan). */
export type EffectivePlanPolicyRule = {
  /** null = no hay versión que rija (sin seña ni multa del plan). Una versión NONE/NONE se devuelve tal cual. */
  rule: PlanPolicyRuleView | null;
  scope: "practitioner" | "clinic" | null;
  /** true = el profesional no tiene versión propia (hereda la del consultorio EN BLOQUE). */
  inherits: boolean;
};

/** Sin seña ni multa (lo que guarda «apagar»). */
export const PLAN_POLICY_OFF: PlanPolicyRuleValues = {
  depositKind: "NONE",
  depositFixedCents: null,
  depositPercentBps: null,
  feeKind: "NONE",
  feeFixedCents: null,
  feePercentBps: null,
  feeOnNoShow: false,
  feeOnLateCancel: false,
  chargeViaMp: false,
};

// ─── zod (espejo de los CHECK de M38) ───────────────────────────────────────────────────────────────────────────────

const Id = z.string().trim().min(1).max(64);
const FixedCents = z.number().int().min(PLAN_POLICY_FIXED_MIN_CENTS).max(PLAN_POLICY_FIXED_MAX_CENTS).nullable();
const PercentBps = z.number().int().min(1).max(PLAN_POLICY_PERCENT_BPS_MAX).nullable();

export const PLAN_POLICY_FIELD_COPY = {
  depositFixed: "Poné el monto de la seña.",
  depositPercent: "Poné el porcentaje de la seña.",
  feeFixed: "Poné el monto del cargo.",
  feePercent: "Poné el porcentaje del cargo.",
  fixedOnly: "El monto fijo va solo con «monto fijo».",
  percentOnly: "El porcentaje va solo con «porcentaje».",
  feeTriggers: "Elegí si el cargo va por ausencia, por cancelación tardía o por las dos.",
  feeOffTriggers: "Sin cargo no se elige por qué se cobra.",
} as const;

type AmountPart = { kind: string; fixed: number | null; percent: number | null };

function amountIssues(
  p: AmountPart,
  ctx: z.RefinementCtx,
  paths: { fixed: string; percent: string },
  copy: { fixed: string; percent: string }
): void {
  const C = PLAN_POLICY_FIELD_COPY;
  if (p.kind === "FIXED" && p.fixed == null) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [paths.fixed], message: copy.fixed });
  if (p.kind === "PERCENT" && p.percent == null) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: [paths.percent], message: copy.percent });
  }
  if (p.kind !== "FIXED" && p.fixed != null) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [paths.fixed], message: C.fixedOnly });
  if (p.kind !== "PERCENT" && p.percent != null) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: [paths.percent], message: C.percentOnly });
  }
}

const PlanPolicyValuesShape = {
  depositKind: z.enum(PLAN_DEPOSIT_KINDS),
  depositFixedCents: FixedCents,
  depositPercentBps: PercentBps,
  feeKind: z.enum(PLAN_FEE_KINDS),
  feeFixedCents: FixedCents,
  feePercentBps: PercentBps,
  feeOnNoShow: z.boolean(),
  feeOnLateCancel: z.boolean(),
  chargeViaMp: z.boolean(),
};

/** Los CHECK de M38 sobre los valores (los dos schemas los comparten). */
function planPolicyValueIssues(p: PlanPolicyRuleValues, ctx: z.RefinementCtx): void {
  const C = PLAN_POLICY_FIELD_COPY;
  amountIssues(
    { kind: p.depositKind, fixed: p.depositFixedCents, percent: p.depositPercentBps },
    ctx,
    { fixed: "depositFixedCents", percent: "depositPercentBps" },
    { fixed: C.depositFixed, percent: C.depositPercent }
  );
  amountIssues(
    { kind: p.feeKind, fixed: p.feeFixedCents, percent: p.feePercentBps },
    ctx,
    { fixed: "feeFixedCents", percent: "feePercentBps" },
    { fixed: C.feeFixed, percent: C.feePercent }
  );
  if (p.feeKind === "NONE" && (p.feeOnNoShow || p.feeOnLateCancel)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["feeOnNoShow"], message: C.feeOffTriggers });
  }
  if (p.feeKind !== "NONE" && !p.feeOnNoShow && !p.feeOnLateCancel) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["feeOnNoShow"], message: C.feeTriggers });
  }
}

/** Solo los valores (la tarjeta valida el form antes de mandar). */
export const PlanPolicyValuesSchema = z.object(PlanPolicyValuesShape).strict().superRefine(planPolicyValueIssues);

/**
 * Input de `setPlanPolicyRule` (PSM-POL). `practitionerId` null = la del consultorio. `expectedOpenId` = la versión vigente
 * que vio el editor (null = no había): CAS contra la vigente leída bajo el lock `kinesoft:planpol:<tenant>:<alcance>`.
 * Con NONE el monto y los motivos van vacíos (el CHECK lo exige): el editor puede guardar el último monto en su estado, pero
 * manda `normalizePlanPolicyValues(values)`.
 */
export const PlanPolicyRuleSchema = z
  .object({ practitionerId: Id.nullable(), expectedOpenId: Id.nullable(), ...PlanPolicyValuesShape })
  .strict()
  .superRefine(planPolicyValueIssues);
export type PlanPolicyRuleInput = z.input<typeof PlanPolicyRuleSchema>;

/** Input de `inheritPlanPolicyRule` («Usar la del consultorio»): cierra la vigente del profesional, sin abrir otra. */
export const InheritPlanPolicyRuleSchema = z.object({ practitionerId: Id, expectedOpenId: Id }).strict();
export type InheritPlanPolicyRuleInput = z.input<typeof InheritPlanPolicyRuleSchema>;

/**
 * C-PSM16 «Aplicar la regla vigente» a un plan sin regla (PSM-PLAN). Un solo input con los DOS CAS (W1-REV-1: K1 había
 * fijado `{ programId, expectedPlanRuleId }` y la suite de PSM-T `{ programId, expectedUpdatedAt }`; no se podían
 * cumplir las dos): `expectedUpdatedAt` = el `TreatmentProgram.updatedAt` que mostró el panel (lock optimista del plan,
 * convención del repo) y `expectedPlanRuleId` = la versión cuyo «$X» mostró el `useConfirm` (`getPlanPolicyForPlan().
 * snapshotId`; si cambió entre el diálogo y el clic, `planRuleApplyDecision` da `"changed"` y se vuelve a preguntar).
 */
export const ApplyPlanPolicyRuleSchema = z
  .object({
    programId: Id,
    expectedUpdatedAt: z.string().datetime({ offset: true, message: "Versión inválida. Recargá la página." }),
    expectedPlanRuleId: Id,
  })
  .strict();
export type ApplyPlanPolicyRuleInput = z.input<typeof ApplyPlanPolicyRuleSchema>;

// ─── Lock (C-PSM1) ──────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Clave del advisory lock de la regla del plan de UN alcance (C-PSM1, literal): `kinesoft:planpol:<tenant>:<practitionerId
 * | clinic>`. La clave incluye el alcance para que «no había vigente» (`expectedOpenId = null`) quede serializada igual que
 * en `absenceFeeRuleLockKey` (`lib/absence-fee-rules-internal.ts`): dos «primeras» versiones a la vez dan un conflicto.
 */
export function planPolicyLockKey(tenantId: string, practitionerId: string | null): string {
  return `kinesoft:planpol:${tenantId}:${practitionerId ?? "clinic"}`;
}

// ─── Audit (C-PSM1/16; solo ids, centavos, bps, tipos y booleanos) ─────────────────────────────────────────────────

export const PLAN_POLICY_AUDIT = {
  /** Abre una versión (y cierra la anterior, si había). Entity `PlanPolicyRule`, id = la versión nueva. */
  set: "plan_policy_rule.set",
  /** «Usar la del consultorio»: cierra la versión del profesional. Entity `PlanPolicyRule`, id = la cerrada. */
  inherit: "plan_policy_rule.inherit",
  /** C-PSM16: «Aplicar la regla vigente» a un plan sin regla. Entity `TreatmentProgram`, id = el plan. */
  apply: "plan_policy_rule.apply",
} as const;
export type PlanPolicyAuditAction = (typeof PLAN_POLICY_AUDIT)[keyof typeof PLAN_POLICY_AUDIT];

/** Payload cerrado (sin PHI): un campo de texto libre (nombre, servicio, concepto) no compila. */
export type PlanPolicyAuditPayload = {
  ruleId?: string;
  closedRuleId?: string | null;
  practitionerId?: string | null;
  programId?: string;
  planRuleId?: string;
  depositKind?: PlanDepositKind;
  depositFixedCents?: number | null;
  depositPercentBps?: number | null;
  feeKind?: PlanFeeKind;
  feeFixedCents?: number | null;
  feePercentBps?: number | null;
  feeOnNoShow?: boolean;
  feeOnLateCancel?: boolean;
  chargeViaMp?: boolean;
};

// ─── Copy (voseo; los textos de la base se mapean acá y nunca se muestran crudos) ──────────────────────────────────

export type PlanPolicyErrorCode =
  | "invalid"
  | "forbiddenClinic"
  | "forbiddenPractitioner"
  | "notFound"
  | "conflict"
  | "readOnly"
  | "generic";

export const PLAN_POLICY_COPY = {
  invalid: "Revisá la seña y el cargo de los planes.",
  forbiddenClinic:
    "Solo el titular o quien tenga «Configuración» (no la Secretaría ni Facturación) configura la seña y el cargo de los planes del consultorio.",
  forbiddenPractitioner:
    "Solo el profesional o quien tenga «Configuración» (no la Secretaría ni Facturación) cambia la seña y el cargo de sus planes.",
  notFound: "Profesional no encontrado.",
  conflict: "Otra persona cambió esto mientras lo editabas. Recargá la página y revisá antes de guardar.",
  readOnly: "El consultorio está en solo lectura.",
  generic: "No pudimos guardar. Probá de nuevo.",
} as const satisfies Record<PlanPolicyErrorCode, string>;

export type PlanPolicyDbError = { code: PlanPolicyErrorCode; error: string };

const err = (code: PlanPolicyErrorCode): PlanPolicyDbError => ({ code, error: PLAN_POLICY_COPY[code] });

/**
 * Error de la base de `PlanPolicyRule` (M38) → `{ code, error }`, o `null` si no es suyo (el caller sigue con su mapeo y,
 * si tampoco, da el genérico y loguea solo el nombre). Mismo orden que `bookingFeeDbError`: primero el TEXTO del guard
 * (el 23514 explícito de `plan_policy_rule_guard` y su P0001 de DELETE/TRUNCATE), después 23505 por índice parcial, 23514
 * por CHECK y 23503 por FK.
 *  - cerrar una versión ya cerrada (otra pestaña la cerró antes) → `conflict`;
 *  - dos vigentes del mismo alcance (`PlanPolicyRule_{clinic,practitioner}_open_key`) → `conflict`;
 *  - un CHECK (`PlanPolicyRule_*_check`) → `invalid` (el zod tendría que haberlo frenado);
 *  - la FK del profesional (`PlanPolicyRule_practitioner_tenant_fkey`) → `notFound`.
 */
export function planPolicyDbError(e: {
  code?: string | null;
  message?: string | null;
  target?: string | readonly string[] | null;
}): PlanPolicyDbError | null {
  const code = e.code ?? "";
  const msg = e.message ?? "";
  if (/PlanPolicyRule .*solo se cierra una versión vigente/.test(msg)) return err("conflict");
  if (/PlanPolicyRule no se borra nunca/.test(msg)) return err("generic");
  if (code === "23505" || code === "P2002") {
    if (/PlanPolicyRule_(clinic|practitioner)_open_key/.test(msg)) return err("conflict");
    return null;
  }
  if (code === "23514") {
    if (/PlanPolicyRule_\w+_check/.test(msg)) return err("invalid");
    return null;
  }
  if (code === "23503" || code === "P2003") {
    if (/PlanPolicyRule_practitioner_tenant_fkey/.test(msg)) return err("notFound");
    return null;
  }
  return null;
}
