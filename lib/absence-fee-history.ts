"use server";

/**
 * CF6a W1 · MH-S (C-MH1, C-MH2; B19) · `getAbsenceFeeRuleHistory`: el historial de la multa por ausencia que abre
 * «Ver cambios» dentro de `AbsenceFeeEditor` (Configuración y «Mi agenda», MH-U en W3). Solo lectura: no escribe ni
 * audita (las versiones ya son la historia, append-only en M33).
 *
 * Gate (C-MH2), el mismo corte que la escritura (`lib/absence-fee-rules.ts`, D-AUS-15):
 *  - el consultorio (`practitionerId` null): `tenant.sensitive` (Titular, co-titular, Admin / Profesional con
 *    «Configuración», soporte). La Secretaria y Facturación nunca (aun con «Configuración», por el corte de staff).
 *  - un profesional: él mismo (por `actor.practitionerId`, sin query) o `tenant.sensitive`. Él mismo SIN
 *    `tenant.sensitive` ve las versiones del consultorio sin nombres (`showClinicNames = false`).
 * El soporte lee (no es una escritura): no pasa por `withReadOnlyResult` ni `writableError`.
 *
 * Patrón: `getActor()` → zod → `tenantId` a mano → `runWithRls`, con UNA sentencia de datos (el lector valida en el mismo
 * SELECT que el profesional sea del consultorio: un id ajeno → «no encontrado»). Se llama solo al abrir el historial;
 * el loader de Configuración no lo carga (`[AUS-U3-6]` intacto).
 */
import { runWithRls } from "@/lib/rls";
import { getActor } from "@/lib/session";
import { capabilitiesForActor } from "@/lib/authz";
import { isActorPractitioner } from "@/lib/practitioner-scope";
import { logger } from "@/lib/logger";
import { loadAbsenceFeeRuleHistoryInTx } from "@/lib/absence-fee-history-internal";
import {
  ABSENCE_FEE_HISTORY_COPY as COPY,
  AbsenceFeeRuleHistorySchema,
  type AbsenceFeeRuleHistoryView,
} from "@/lib/absence-fee-history-types";
import type { ActionResult } from "@/lib/validation";

export async function getAbsenceFeeRuleHistory(raw: unknown): Promise<ActionResult<AbsenceFeeRuleHistoryView>> {
  const actor = await getActor();
  const parsed = AbsenceFeeRuleHistorySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: COPY.invalid };
  const { practitionerId } = parsed.data;

  const own = practitionerId !== null && isActorPractitioner(actor, practitionerId);
  const sensitive = (await capabilitiesForActor(actor)).has("tenant.sensitive");
  if (!own && !sensitive) {
    return { ok: false, error: practitionerId === null ? COPY.forbiddenClinic : COPY.forbiddenPractitioner };
  }
  const tenantId = actor.tenantId;

  let view: AbsenceFeeRuleHistoryView | null;
  try {
    view = await runWithRls(tenantId, (tx) =>
      loadAbsenceFeeRuleHistoryInTx(tx, tenantId, { practitionerId, showClinicNames: sensitive }),
    );
  } catch (e) {
    logger.error("absenceFeeRule.history.failed", { err: e instanceof Error ? e.message : String(e) });
    return { ok: false, error: COPY.loadFailed };
  }
  if (!view) return { ok: false, error: COPY.notFound };
  return { ok: true, data: view };
}
