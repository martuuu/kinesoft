"use server";

/**
 * CF6b W1 · PSM-POL (M38 `cf6_plan_sena_multa`, ADR-052; `wip-20/cf6-design-psm.md` §B.3 C-PSM1, P0-14) · actions de la
 * REGLA DEL PLAN (la seña del plan y la multa del plan, juntas: `PlanPolicyRule`).
 *
 * - `setPlanPolicyRule(raw)`: «Guardar» la regla del consultorio (`practitionerId` null) o la de un profesional. Cambiar =
 *   cerrar la vigente y abrir otra desde ahora, bajo el advisory lock `kinesoft:planpol:<tenant>:<practitionerId|clinic>`
 *   y con CAS por `expectedOpenId`; apagar = una versión con NONE. Append-only: nunca se borra.
 * - `inheritPlanPolicyRule(raw)`: «Usar la del consultorio» = cerrar la propia del profesional, sin abrir otra.
 * - `getPlanPolicyForPlan(raw)`: lectura diferida (P0-14) para la línea de seña y multa del alta del plan y el «$X» del
 *   `useConfirm` de «Aplicar la regla vigente» (C-PSM16): la regla que regiría un plan nuevo de ese responsable.
 *
 * Gate de las escrituras (C-PSM1, literal: «Edita la del consultorio y la de cualquier profesional quien tiene
 * `tenant.sensitive`; cada profesional edita la suya en Mi agenda»): el propio profesional por `actor.practitionerId`
 * (sin query) o `tenant.sensitive` (el Titular, o un Admin / Profesional con «Configuración»; la Secretaria y Facturación
 * nunca, por el corte de staff). Soporte tiene `tenant.sensitive` pero su tx va en solo lectura: `writableError` lo frena
 * antes de leer (sin entrada en `SUPPORT_WRITABLE_ACTIONS`).
 *
 * Gate de la lectura: quien arma o edita planes (`plans.manage`) o quien maneja lo delicado (`tenant.sensitive`: el Titular
 * que no atiende ve el panel del plan y es quien aplica C-PSM16). Devuelve solo tipos, centavos, bps y el resumen: sin PHI.
 *
 * Patrón: `getActor()` → zod (`PlanPolicyRuleSchema`, espejo de los CHECK de M38) → `tenantId` a mano → `runWithRls`, con el
 * audit en la MISMA tx (`plan_policy_rule.set` / `.inherit`, solo ids, centavos, bps, tipos y booleanos).
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { runWithRls } from "@/lib/rls";
import { getActor, writableError } from "@/lib/session";
import { capabilitiesForActor } from "@/lib/authz";
import { isActorPractitioner } from "@/lib/practitioner-scope";
import { logger } from "@/lib/logger";
import { readOnlyFailure, withReadOnlyResult } from "@/lib/read-only-result";
import { practitionerOfTenantInTx } from "@/lib/absence-fee-rules-internal";
import {
  PlanPolicyRuleConflictAbort,
  closePlanPolicyRuleInTx,
  isPlanPolicyRuleConflict,
  loadPlanPolicyForPlanInTx,
  planPolicyErrorOf,
  writePlanPolicyRuleVersionInTx,
  type PlanPolicyForPlanView,
  type PlanPolicyWriteOutcome,
} from "@/lib/plan-policy-internal";
import { normalizePlanPolicyValues } from "@/lib/plan-policy-logic";
import {
  InheritPlanPolicyRuleSchema,
  PLAN_POLICY_COPY as COPY,
  PlanPolicyRuleSchema,
} from "@/lib/plan-policy-types";
import type { ActionResult } from "@/lib/validation";

type Actor = Awaited<ReturnType<typeof getActor>>;

/** Gate por alcance de las escrituras (ver la cabecera). Devuelve el copy del rechazo o null. */
async function scopeForbidden(actor: Actor, practitionerId: string | null): Promise<string | null> {
  if (practitionerId !== null && isActorPractitioner(actor, practitionerId)) return null;
  const caps = await capabilitiesForActor(actor);
  if (caps.has("tenant.sensitive")) return null;
  return practitionerId === null ? COPY.forbiddenClinic : COPY.forbiddenPractitioner;
}

function fieldErrorsOf(flat: Record<string, string[] | undefined>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(flat)) if (v && v.length) out[k] = v;
  return out;
}

type TxResult = PlanPolicyWriteOutcome | { kind: "notFound" };

/**
 * Corre la tx y traduce las fallas: solo lectura → su copy; carrera (abort del CAS, 23514 del trigger, parcial único) →
 * conflicto; otro error de `PlanPolicyRule` → el copy de K1 (`planPolicyDbError`); resto → genérico, logueado sin PHI.
 */
async function runRuleTx(
  tenantId: string,
  event: string,
  fn: Parameters<typeof runWithRls<TxResult>>[1],
): Promise<TxResult | { kind: "error"; error: string }> {
  try {
    return await runWithRls(tenantId, fn);
  } catch (e) {
    const ro = readOnlyFailure(e);
    if (ro) return { kind: "error", error: ro.error };
    if (e instanceof PlanPolicyRuleConflictAbort || isPlanPolicyRuleConflict(e)) return { kind: "conflict" };
    const mapped = planPolicyErrorOf(e);
    logger.error(event, { err: e instanceof Error ? e.message : String(e) });
    return { kind: "error", error: mapped?.error ?? COPY.generic };
  }
}

export async function setPlanPolicyRule(
  ...args: Parameters<typeof setPlanPolicyRuleImpl>
): ReturnType<typeof setPlanPolicyRuleImpl> {
  return withReadOnlyResult(() => setPlanPolicyRuleImpl(...args));
}

async function setPlanPolicyRuleImpl(raw: unknown): Promise<ActionResult<{ id: string | null }>> {
  const actor = await getActor();
  const parsed = PlanPolicyRuleSchema.safeParse(raw);
  if (!parsed.success) {
    const fieldErrors = fieldErrorsOf(parsed.error.flatten().fieldErrors);
    return { ok: false, error: Object.values(fieldErrors)[0]?.[0] ?? COPY.invalid, fieldErrors };
  }
  const { practitionerId, expectedOpenId, ...rawValues } = parsed.data;
  // El zod ya exige NONE ⇒ montos y motivos vacíos; normalizar no cambia nada válido y deja una sola forma para «sin cambios».
  const values = normalizePlanPolicyValues(rawValues);
  const forbidden = await scopeForbidden(actor, practitionerId);
  if (forbidden) return { ok: false, error: forbidden };
  const ro = writableError(actor);
  if (ro) return { ok: false, error: ro };
  const tenantId = actor.tenantId;

  const res = await runRuleTx(tenantId, "planPolicyRule.set.failed", async (tx) => {
    if (practitionerId !== null && !(await practitionerOfTenantInTx(tx, tenantId, practitionerId))) {
      return { kind: "notFound" };
    }
    return writePlanPolicyRuleVersionInTx(tx, { tenantId, actorUserId: actor.userId, practitionerId, expectedOpenId, values });
  });
  switch (res.kind) {
    case "error":
      return { ok: false, error: res.error };
    case "notFound":
      return { ok: false, error: COPY.notFound };
    case "conflict":
      return { ok: false, error: COPY.conflict };
    case "same":
      return { ok: true, data: { id: res.id } };
    case "changed":
      revalidatePath("/configuracion");
      return { ok: true, data: { id: res.id } };
  }
}

export async function inheritPlanPolicyRule(
  ...args: Parameters<typeof inheritPlanPolicyRuleImpl>
): ReturnType<typeof inheritPlanPolicyRuleImpl> {
  return withReadOnlyResult(() => inheritPlanPolicyRuleImpl(...args));
}

async function inheritPlanPolicyRuleImpl(raw: unknown): Promise<ActionResult<null>> {
  const actor = await getActor();
  const parsed = InheritPlanPolicyRuleSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: COPY.invalid };
  const { practitionerId, expectedOpenId } = parsed.data;
  const forbidden = await scopeForbidden(actor, practitionerId);
  if (forbidden) return { ok: false, error: forbidden };
  const ro = writableError(actor);
  if (ro) return { ok: false, error: ro };
  const tenantId = actor.tenantId;

  const res = await runRuleTx(tenantId, "planPolicyRule.inherit.failed", async (tx) => {
    if (!(await practitionerOfTenantInTx(tx, tenantId, practitionerId))) return { kind: "notFound" };
    return closePlanPolicyRuleInTx(tx, { tenantId, actorUserId: actor.userId, practitionerId, expectedOpenId });
  });
  switch (res.kind) {
    case "error":
      return { ok: false, error: res.error };
    case "notFound":
      return { ok: false, error: COPY.notFound };
    case "conflict":
      return { ok: false, error: COPY.conflict };
    case "same":
    case "changed":
      revalidatePath("/configuracion");
      return { ok: true, data: null };
  }
}

const ForPlanSchema = z.object({ practitionerId: z.string().trim().min(1).max(64).nullable() }).strict();

/** Copy del rechazo de la lectura (sin `plans.manage` ni `tenant.sensitive`). */
const FORBIDDEN_READ = "No tenés permiso para ver la seña y el cargo de los planes.";

/**
 * P0-14: la regla que regiría un plan NUEVO del responsable `practitionerId` (null = sin responsable: la del consultorio).
 * UNA tx, UNA sentencia (`loadPlanPolicyForPlanInTx`). Solo lectura: no pasa por `writableError` (soporte y un consultorio
 * en solo lectura la ven). Un profesional de otro consultorio → «Profesional no encontrado.».
 */
export async function getPlanPolicyForPlan(raw: unknown): Promise<ActionResult<PlanPolicyForPlanView>> {
  const actor = await getActor();
  const parsed = ForPlanSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: COPY.invalid };
  const caps = await capabilitiesForActor(actor);
  if (!caps.has("plans.manage") && !caps.has("tenant.sensitive")) return { ok: false, error: FORBIDDEN_READ };
  const tenantId = actor.tenantId;
  const view = await runWithRls(tenantId, (tx) => loadPlanPolicyForPlanInTx(tx, tenantId, parsed.data.practitionerId));
  if (!view) return { ok: false, error: COPY.notFound };
  return { ok: true, data: view };
}
