import "server-only";
/**
 * CF6b W1 · PSM-POL (M38 `cf6_plan_sena_multa`, ADR-052; `wip-20/cf6-design-psm.md` §B.3 C-PSM1/C-PSM15, P0-14) · helpers
 * de DB de la REGLA DEL PLAN (`PlanPolicyRule`: la seña del plan y la multa del plan, juntas). `server-only` y sin
 * `"use server"`: ninguno es un RPC (asumen el gate del caller y el `tx` de `runWithRls`). Las actions viven en
 * `lib/plan-policy.ts`.
 *
 * Molde: la multa por turno (`lib/absence-fee-rules-internal.ts`, M33), con las piezas puras de PSM-K1
 * (`lib/plan-policy-{logic,types}.ts`):
 *  - `writePlanPolicyRuleVersionInTx`: cambiar = cerrar la vigente en `now` y abrir otra desde `now`, bajo el advisory
 *    lock del ALCANCE (`kinesoft:planpol:<tenant>:<practitionerId|clinic>`, C-PSM1 literal) y con CAS contra la vigente
 *    que vio el editor (`expectedOpenId`, `decidePlanPolicySet`). Apagar = una versión NONE/NONE.
 *  - `closePlanPolicyRuleInTx`: «Usar la del consultorio» = cerrar la propia del profesional, sin abrir otra
 *    (`decidePlanPolicyInherit`). Desde ahí rige la del consultorio EN BLOQUE (D-CF6-B3).
 *  - `loadPlanPolicyForPlanInTx`: la lectura diferida de P0-14 (la línea de seña y multa del alta del plan y el «$X» del
 *    `useConfirm` de C-PSM16): la regla vigente del responsable, resumida, en UNA sentencia.
 * Nunca se borra (el trigger `plan_policy_rule_guard` rechaza DELETE/TRUNCATE y todo UPDATE que no sea cerrar una vigente).
 *
 * Por qué un lock por ALCANCE y no del consultorio entero: las versiones no se validan como grafo; dos profesionales no se
 * pisan y la del consultorio no depende de las propias. La clave incluye el alcance para que «no había vigente»
 * (`expectedOpenId = null`) quede serializada: dos primeros guardados del mismo alcance esperan el mismo lock y el
 * segundo ve la versión del primero (→ conflicto). Los únicos parciales `PlanPolicyRule_{clinic,practitioner}_open_key`
 * y el 23514 del trigger son la red para un escritor que no tome el lock (`isPlanPolicyRuleConflict`).
 *
 * Por qué no hay lock sobre los planes: la foto (`TreatmentProgram.planRuleId`, C-PSM2) apunta a una versión INMUTABLE;
 * cerrar la vigente no cambia ningún plan ya creado (D-CF6-B2/B8). Un alta de plan concurrente con un cambio de regla toma
 * la versión que veía su sentencia: la vieja o la nueva, las dos válidas en ese instante.
 *
 * Aislamiento: cada query lleva `tenantId` a mano (en prod la conexión es BYPASSRLS). El profesional se valida ANTES de
 * escribir (`practitionerOfTenantInTx`, el mismo de la multa): la FK compuesta frenaría un id ajeno recién con un 23503.
 * Hora: `effectiveFrom` / `effectiveTo` = `now` del server (vigencia por INSTANTE); si la vigente empezara «después» (reloj
 * de otra instancia unos ms adelantado) se cierra en su propio `effectiveFrom` (CHECK `PlanPolicyRule_period_check`).
 * PHI: los audits llevan SOLO ids, centavos, bps, tipos y booleanos (`PlanPolicyAuditPayload`, cerrado).
 */
import { Prisma } from "@prisma/client";
import type { DbClient } from "@/lib/rls";
import { auditInTx } from "@/lib/audit";
import { formatARS } from "@/lib/format";
import { percentLabel } from "@/lib/booking-policy-logic";
import {
  decidePlanPolicyInherit,
  decidePlanPolicySet,
  effectivePlanPolicyRule,
  planPolicyRuleFromRow,
  planPolicyRuleViewOf,
  planRuleHasDeposit,
  planRuleHasFee,
  planRuleSnapshotId,
  type RawPlanPolicyRuleRow,
} from "@/lib/plan-policy-logic";
import {
  PLAN_POLICY_AUDIT,
  planPolicyDbError,
  planPolicyLockKey,
  type PlanPolicyAuditPayload,
  type PlanPolicyDbError,
  type PlanPolicyRuleValues,
  type PlanPolicyRuleVersion,
  type PlanPolicyRuleView,
} from "@/lib/plan-policy-types";

type Tx = DbClient;

// ── Lock y lectura de la vigente ───────────────────────────────────────────────────────────────────────────────────

/** Lock EXCLUSIVO del alcance, con alcance de tx (se suelta en el COMMIT/ROLLBACK). Se toma ANTES de leer la vigente. */
export async function lockPlanPolicyScopeInTx(tx: Tx, tenantId: string, practitionerId: string | null): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${planPolicyLockKey(tenantId, practitionerId)}, 0))`;
}

const RULE_SELECT = {
  id: true,
  practitionerId: true,
  depositKind: true,
  depositFixedCents: true,
  depositPercentBps: true,
  feeKind: true,
  feeFixedCents: true,
  feePercentBps: true,
  feeOnNoShow: true,
  feeOnLateCancel: true,
  chargeViaMp: true,
  effectiveFrom: true,
  effectiveTo: true,
} as const;

/** La versión VIGENTE de un alcance (`practitionerId` null = la del consultorio). Leer bajo el lock del alcance. */
export async function openPlanPolicyRuleInTx(
  tx: Tx,
  tenantId: string,
  practitionerId: string | null,
): Promise<PlanPolicyRuleVersion | null> {
  const r = await tx.planPolicyRule.findFirst({
    where: { tenantId, practitionerId, effectiveTo: null },
    select: RULE_SELECT,
  });
  return r ? planPolicyRuleFromRow(r) : null;
}

// ── Errores de la base ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * SQLSTATE de un error de Postgres que atraviesa Prisma (mismo parseo que `pgErrorCode` de
 * `lib/patient-documents-internal.ts`; no se importa de ahí para no arrastrar sus dependencias clínicas a Configuración).
 */
function pgErrorCode(e: unknown): string | null {
  if (e instanceof Prisma.PrismaClientKnownRequestError) {
    const meta = (e.meta as { code?: unknown } | undefined)?.code;
    if (typeof meta === "string") return meta;
  }
  if (e instanceof Prisma.PrismaClientKnownRequestError || e instanceof Prisma.PrismaClientUnknownRequestError) {
    const m = /SQLSTATE[: ]+([0-9A-Z]{5})|code: "([0-9A-Z]{5})"/.exec(e.message);
    return m?.[1] ?? m?.[2] ?? null;
  }
  return null;
}

function prismaErrorText(e: unknown): string {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError || e instanceof Prisma.PrismaClientUnknownRequestError)) return "";
  const metaAll = e instanceof Prisma.PrismaClientKnownRequestError ? JSON.stringify(e.meta ?? {}) : "";
  return `${e.message} ${metaAll}`;
}

/**
 * Error de Prisma → el mapeo de K1 (`planPolicyDbError`), o null si no es de `PlanPolicyRule`. El SQLSTATE de un RAISE
 * de trigger solo viaja en el texto (`pgErrorCode`); el nombre del índice o del CHECK, en el mensaje o en `meta`.
 */
export function planPolicyErrorOf(e: unknown): PlanPolicyDbError | null {
  const code = e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002" ? "P2002" : pgErrorCode(e);
  return planPolicyDbError({ code, message: prismaErrorText(e) });
}

/**
 * ¿El error es una carrera contra otra escritura de la regla del plan? El 23514 del trigger de solo cierre (otra pestaña
 * la cerró entre la lectura y el UPDATE) o un 23505 / P2002 de los únicos parciales «una vigente por alcance». Un P2002 al
 * crear una versión solo puede ser ese parcial (el `id` es un cuid nuevo): como en la multa, cuenta como conflicto aunque
 * Prisma no traiga el nombre del índice. Un CHECK de forma NO es una carrera (zod tendría que haberlo frenado).
 */
export function isPlanPolicyRuleConflict(e: unknown): boolean {
  if (planPolicyErrorOf(e)?.code === "conflict") return true;
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
}

/** El UPDATE de cierre no encontró la vigente (otro la cerró): se TIRA para que `runWithRls` haga ROLLBACK de todo. */
export class PlanPolicyRuleConflictAbort extends Error {
  constructor() {
    super("planPolicyRule.conflict");
  }
}

// ── Escrituras (C-PSM1) ────────────────────────────────────────────────────────────────────────────────────────────

export type PlanPolicyWriteOutcome =
  | { kind: "changed"; id: string }
  | { kind: "same"; id: string | null }
  | { kind: "conflict" };

/** Payload del audit: los valores de la versión, solo centavos, bps, tipos y booleanos (C-PSM1). */
function valuesAudit(v: PlanPolicyRuleValues): PlanPolicyAuditPayload {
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

/** Cierra la vigente en `at` con CAS a nivel fila (`effectiveTo: null`). Sin fila tocada → conflicto (rollback). */
async function closeOpenRule(tx: Tx, tenantId: string, ruleId: string, at: Date, actorUserId: string): Promise<void> {
  const closed = await tx.planPolicyRule.updateMany({
    where: { id: ruleId, tenantId, effectiveTo: null },
    data: { effectiveTo: at, closedByUserId: actorUserId },
  });
  if (closed.count !== 1) throw new PlanPolicyRuleConflictAbort();
}

/**
 * «Guardar desde ahora» (C-PSM1): bajo el lock del alcance, CAS contra la vigente; si cambia algo, cierra la vigente en
 * `now` y abre otra desde `now`. Mismo contenido = sin write ni audit (un doble clic no ensucia el historial). Sin vigente
 * del CONSULTORIO y NONE/NONE = sin write (sin fila ya es «sin seña ni multa del plan»). Para un profesional, una versión
 * NONE/NONE sin vigente SÍ se escribe: es «sin seña ni multa en mis planes» aunque el consultorio tenga (manda en bloque).
 * Asume el gate, el profesional ya validado y los valores normalizados (`normalizePlanPolicyValues`) por el caller.
 */
export async function writePlanPolicyRuleVersionInTx(
  tx: Tx,
  args: {
    tenantId: string;
    actorUserId: string;
    practitionerId: string | null;
    expectedOpenId: string | null;
    values: PlanPolicyRuleValues;
  },
): Promise<PlanPolicyWriteOutcome> {
  const { tenantId, actorUserId, practitionerId, expectedOpenId, values } = args;
  await lockPlanPolicyScopeInTx(tx, tenantId, practitionerId);
  const open = await openPlanPolicyRuleInTx(tx, tenantId, practitionerId);
  const decision = decidePlanPolicySet({ open, expectedOpenId, next: values });
  if (decision.kind === "conflict") return { kind: "conflict" };
  if (decision.kind === "same") return { kind: "same", id: decision.id };
  if (!open && practitionerId === null && !planRuleHasDeposit(values) && !planRuleHasFee(values)) {
    return { kind: "same", id: null };
  }

  let now = new Date();
  if (open && open.effectiveFrom > now) now = open.effectiveFrom;
  if (decision.closeId) await closeOpenRule(tx, tenantId, decision.closeId, now, actorUserId);
  const created = await tx.planPolicyRule.create({
    data: { tenantId, practitionerId, ...values, effectiveFrom: now, createdByUserId: actorUserId },
    select: { id: true },
  });
  await auditInTx(tx, {
    tenantId,
    actorId: actorUserId,
    action: PLAN_POLICY_AUDIT.set,
    entity: "PlanPolicyRule",
    entityId: created.id,
    payload: { ruleId: created.id, closedRuleId: decision.closeId, practitionerId, ...valuesAudit(values) },
  });
  return { kind: "changed", id: created.id };
}

/**
 * «Usar la del consultorio» (C-PSM1): cierra en `now` la vigente del profesional, sin abrir otra. CAS: lo que vio el editor
 * tiene que seguir siendo la vigente; si no, no se cierra a ciegas la que haya.
 */
export async function closePlanPolicyRuleInTx(
  tx: Tx,
  args: { tenantId: string; actorUserId: string; practitionerId: string; expectedOpenId: string },
): Promise<PlanPolicyWriteOutcome> {
  const { tenantId, actorUserId, practitionerId, expectedOpenId } = args;
  await lockPlanPolicyScopeInTx(tx, tenantId, practitionerId);
  const open = await openPlanPolicyRuleInTx(tx, tenantId, practitionerId);
  const decision = decidePlanPolicyInherit({ open, expectedOpenId });
  if (decision.kind === "conflict") return { kind: "conflict" };
  let now = new Date();
  if (open!.effectiveFrom > now) now = open!.effectiveFrom;
  await closeOpenRule(tx, tenantId, decision.closeId, now, actorUserId);
  await auditInTx(tx, {
    tenantId,
    actorId: actorUserId,
    action: PLAN_POLICY_AUDIT.inherit,
    entity: "PlanPolicyRule",
    entityId: decision.closeId,
    payload: { ruleId: decision.closeId, practitionerId } satisfies PlanPolicyAuditPayload,
  });
  return { kind: "changed", id: decision.closeId };
}

// ── Lectura diferida del alta del plan y de C-PSM16 (P0-14) ────────────────────────────────────────────────────────

/**
 * La regla que regiría un plan NUEVO de ese responsable (o la del consultorio), resumida. Cruza al cliente.
 *  - `rule`: la versión vigente que manda en bloque (la propia aunque esté NONE/NONE; si no, la del consultorio).
 *  - `snapshotId`: lo que el alta escribiría en `planRuleId` (C-PSM2: solo con seña o multa ≠ NONE; null = sin regla).
 *    También es el `expectedPlanRuleId` del `useConfirm` de C-PSM16 (si `hasFee`).
 *  - `lines`: el resumen en texto (copy de sesión, D-POL-1; lo arma el server para no sumar bytes al cliente).
 */
export type PlanPolicyForPlanView = {
  rule: PlanPolicyRuleView | null;
  scope: "practitioner" | "clinic" | null;
  snapshotId: string | null;
  hasDeposit: boolean;
  hasFee: boolean;
  /** Monto de la multa si es FIJA (el «$X» del `useConfirm` de C-PSM16); null si es % o no hay multa. */
  feeFixedCents: number | null;
  lines: string[];
};

/**
 * D-POL-1 (copy de sesión; C-PSM1/16 no fijan el literal del resumen, PSM-K1-H7): una línea por parte prendida.
 *  - Seña FIXED: «Seña del plan: $X.» · PERCENT: «Seña del plan: el N % del total.»
 *  - Multa: «Si el paciente falta o cancela tarde, se cobra un cargo de $X (o del N % del precio de la sesión), que se
 *    suma a lo que debe del plan.» (la condición según los motivos prendidos).
 *  - Nada: «Sin seña ni cargo por ausencia.»
 * Puro (sin I/O): lo prueba `[CF6-PSM-POL5]` por la action.
 */
export function planPolicySummaryLines(rule: PlanPolicyRuleValues | null): string[] {
  const out: string[] = [];
  if (rule && planRuleHasDeposit(rule)) {
    if (rule.depositKind === "FIXED" && rule.depositFixedCents != null) {
      // ZB-8 (= W3-REV-9): C-PSM3 topa la seña FIJA al pactado; sin esto, con un plan barato prometía más de lo que se pide.
      out.push(`Seña del plan: ${formatARS(rule.depositFixedCents)}, sin pasar del total del plan.`);
    } else if (rule.depositKind === "PERCENT" && rule.depositPercentBps != null) {
      out.push(`Seña del plan: el ${percentLabel(rule.depositPercentBps)} del total.`);
    }
  }
  if (rule && planRuleHasFee(rule)) {
    const cond =
      rule.feeOnNoShow && rule.feeOnLateCancel ? "falta o cancela tarde" : rule.feeOnNoShow ? "falta" : "cancela tarde";
    const what =
      rule.feeKind === "FIXED" && rule.feeFixedCents != null
        ? `un cargo de ${formatARS(rule.feeFixedCents)}`
        : `un cargo del ${percentLabel(rule.feePercentBps ?? 0)} del precio de la sesión`;
    out.push(`Si el paciente ${cond}, se cobra ${what}, que se suma a lo que debe del plan.`);
  }
  return out.length ? out : ["Sin seña ni cargo por ausencia."];
}

type ForPlanRow = {
  practitionerOk: boolean;
  rules: Array<Omit<RawPlanPolicyRuleRow, "effectiveFrom" | "effectiveTo"> & { effectiveFrom: string; effectiveTo: null }> | null;
};

/** `timestamp(3)` sin zona sale de `to_json` sin offset: es UTC (la conexión va en UTC), como en la multa. */
function isoOfDbTimestamp(s: string): string {
  return new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`).toISOString();
}

/**
 * P0-14: la regla vigente del responsable para la línea del alta del plan y el botón de C-PSM16, en UNA sentencia (las
 * vigentes del consultorio y del responsable + que el responsable sea del consultorio). `practitionerId` null = plan sin
 * responsable (rige la del consultorio). Un profesional de otro consultorio → `null` (el caller dice «no encontrado»):
 * nunca se resuelve una regla con un id ajeno. Asume el gate del caller.
 */
export async function loadPlanPolicyForPlanInTx(
  tx: Tx,
  tenantId: string,
  practitionerId: string | null,
): Promise<PlanPolicyForPlanView | null> {
  const [row] = await tx.$queryRaw<ForPlanRow[]>`
    SELECT
      (${practitionerId}::text IS NULL OR EXISTS (
         SELECT 1 FROM "Practitioner" p WHERE p."id" = ${practitionerId}::text AND p."tenantId" = ${tenantId})) AS "practitionerOk",
      (SELECT json_agg(json_build_object(
                'id', q."id", 'practitionerId', q."practitionerId", 'depositKind', q."depositKind",
                'depositFixedCents', q."depositFixedCents", 'depositPercentBps', q."depositPercentBps",
                'feeKind', q."feeKind", 'feeFixedCents', q."feeFixedCents", 'feePercentBps', q."feePercentBps",
                'feeOnNoShow', q."feeOnNoShow", 'feeOnLateCancel', q."feeOnLateCancel", 'chargeViaMp', q."chargeViaMp",
                'effectiveFrom', q."effectiveFrom", 'effectiveTo', q."effectiveTo"))
         FROM "PlanPolicyRule" q
        WHERE q."tenantId" = ${tenantId} AND q."effectiveTo" IS NULL
          AND (q."practitionerId" IS NULL OR q."practitionerId" = ${practitionerId}::text)) AS "rules"`;
  if (!row?.practitionerOk) return null;

  let clinicPlanRule: PlanPolicyRuleView | null = null;
  const practitionerPlanRules: Record<string, PlanPolicyRuleView> = {};
  for (const q of row.rules ?? []) {
    const view = planPolicyRuleViewOf(
      planPolicyRuleFromRow({ ...q, effectiveFrom: isoOfDbTimestamp(q.effectiveFrom), effectiveTo: null }),
    );
    if (q.practitionerId === null) clinicPlanRule = view;
    else practitionerPlanRules[q.practitionerId] = view;
  }
  const eff = effectivePlanPolicyRule({ clinicPlanRule, practitionerPlanRules }, practitionerId);
  const rule = eff.rule;
  return {
    rule,
    scope: eff.scope,
    snapshotId: planRuleSnapshotId(rule),
    hasDeposit: rule ? planRuleHasDeposit(rule) : false,
    hasFee: rule ? planRuleHasFee(rule) : false,
    feeFixedCents: rule && planRuleHasFee(rule) && rule.feeKind === "FIXED" ? rule.feeFixedCents : null,
    lines: planPolicySummaryLines(rule),
  };
}
