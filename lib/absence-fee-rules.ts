"use server";

/**
 * BC3 W1 · AUS-CFG (C-AUS1, decisiones 15 y 33; D-AUS-15/22; M33) · actions de la MULTA por ausencia / cancelación tardía.
 *
 * - `setAbsenceFeeRule(raw)`: «Guardar desde ahora» de la multa del consultorio (`practitionerId` null) o de un profesional.
 *   Cambiar = cerrar la vigente en `now` + abrir otra desde `now`, bajo el advisory lock del alcance y con CAS
 *   (`expectedOpenId`); apagar = versión `active = false`. Lo ya cerrado no cambia: la regla de un turno es la versión
 *   que cubre su `createdAt` (C-AUS1). Append-only: el trigger de M33 solo deja cerrar una vigente.
 * - `inheritAbsenceFeeRule(raw)`: «Usar la del consultorio» = cerrar la vigente del profesional, sin abrir otra.
 *
 * Gate (D-AUS-15): la del consultorio, `tenant.sensitive` (el Titular, o un Admin / Profesional con «Configuración»; la
 * Secretaria y Facturación nunca, por el corte de staff). La de un profesional, el propio profesional (desde «Mi
 * agenda», por `actor.practitionerId`, sin query) o `tenant.sensitive` (cualquier profesional, desde Configuración).
 * Soporte tiene `tenant.sensitive` pero su tx va en solo lectura: `withReadOnlyResult` lo devuelve con su copy (sin
 * entrada en `SUPPORT_WRITABLE_ACTIONS`). `writableError` antes de leer: un guardado «sin cambios» no le dice
 * «guardado» a soporte ni a un consultorio en solo lectura.
 *
 * Patrón: `getActor()` → zod (espejo de los CHECK de M33) → `tenantId` a mano → `runWithRls`, con el audit en la MISMA tx
 * (`absence_fee_rule.set` / `.inherit`, solo ids, centavos, bps y booleanos: C-AUS8).
 */
import { revalidatePath } from "next/cache";
import { runWithRls } from "@/lib/rls";
import { getActor, writableError } from "@/lib/session";
import { capabilitiesForActor } from "@/lib/authz";
import { isActorPractitioner } from "@/lib/practitioner-scope";
import { logger } from "@/lib/logger";
import { readOnlyFailure, withReadOnlyResult } from "@/lib/read-only-result";
import {
  AbsenceFeeRuleConflictAbort,
  closeAbsenceFeeRuleInTx,
  isAbsenceFeeRuleConflict,
  practitionerOfTenantInTx,
  writeAbsenceFeeRuleVersionInTx,
  type RuleWriteOutcome,
} from "@/lib/absence-fee-rules-internal";
import {
  AbsenceFeeRuleSchema,
  BOOKING_POLICY_CONFIG_COPY as COPY,
  InheritAbsenceFeeRuleSchema,
} from "@/lib/practitioner-booking-policy-types";
import type { ActionResult } from "@/lib/validation";

type Actor = Awaited<ReturnType<typeof getActor>>;

/** Gate por alcance (ver la cabecera). Devuelve el copy del rechazo o null. */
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

type TxResult = RuleWriteOutcome | { kind: "notFound" };

/** Corre la tx y traduce las fallas: solo lectura → su copy; carrera → conflicto; resto → genérico (logueado, sin PHI). */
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
    if (e instanceof AbsenceFeeRuleConflictAbort || isAbsenceFeeRuleConflict(e)) return { kind: "conflict" };
    logger.error(event, { err: e instanceof Error ? e.message : String(e) });
    return { kind: "error", error: COPY.saveFailed };
  }
}

export async function setAbsenceFeeRule(
  ...args: Parameters<typeof setAbsenceFeeRuleImpl>
): ReturnType<typeof setAbsenceFeeRuleImpl> {
  return withReadOnlyResult(() => setAbsenceFeeRuleImpl(...args));
}

async function setAbsenceFeeRuleImpl(raw: unknown): Promise<ActionResult<{ id: string | null }>> {
  const actor = await getActor();
  const parsed = AbsenceFeeRuleSchema.safeParse(raw);
  if (!parsed.success) {
    const fieldErrors = fieldErrorsOf(parsed.error.flatten().fieldErrors);
    return { ok: false, error: Object.values(fieldErrors)[0]?.[0] ?? COPY.invalidRule, fieldErrors };
  }
  const { practitionerId, expectedOpenId, ...values } = parsed.data;
  const forbidden = await scopeForbidden(actor, practitionerId);
  if (forbidden) return { ok: false, error: forbidden };
  const ro = writableError(actor);
  if (ro) return { ok: false, error: ro };
  const tenantId = actor.tenantId;

  const res = await runRuleTx(tenantId, "absenceFeeRule.set.failed", async (tx) => {
    if (practitionerId !== null && !(await practitionerOfTenantInTx(tx, tenantId, practitionerId))) {
      return { kind: "notFound" };
    }
    return writeAbsenceFeeRuleVersionInTx(tx, { tenantId, actorUserId: actor.userId, practitionerId, expectedOpenId, values });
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

export async function inheritAbsenceFeeRule(
  ...args: Parameters<typeof inheritAbsenceFeeRuleImpl>
): ReturnType<typeof inheritAbsenceFeeRuleImpl> {
  return withReadOnlyResult(() => inheritAbsenceFeeRuleImpl(...args));
}

async function inheritAbsenceFeeRuleImpl(raw: unknown): Promise<ActionResult<null>> {
  const actor = await getActor();
  const parsed = InheritAbsenceFeeRuleSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: COPY.invalidRule };
  const { practitionerId, expectedOpenId } = parsed.data;
  const forbidden = await scopeForbidden(actor, practitionerId);
  if (forbidden) return { ok: false, error: forbidden };
  const ro = writableError(actor);
  if (ro) return { ok: false, error: ro };
  const tenantId = actor.tenantId;

  const res = await runRuleTx(tenantId, "absenceFeeRule.inherit.failed", async (tx) => {
    if (!(await practitionerOfTenantInTx(tx, tenantId, practitionerId))) return { kind: "notFound" };
    return closeAbsenceFeeRuleInTx(tx, { tenantId, actorUserId: actor.userId, practitionerId, expectedOpenId });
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
