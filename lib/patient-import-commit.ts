"use server";

/**
 * BC1 · IMP-COMMIT: «Confirmar importación» (C-IMP5, C-IMP7; §B.7 de `wip-20/bc-design-imp.md`). La lógica del tramo
 * vive en `lib/patient-import-commit-internal.ts`; acá van el gate, el rate limit, zod y la tx.
 *
 * C-IMP2 (literal): «Importan solo `tenant.sensitive` (Titular y co-titular). Chequeo con
 * `memberCapabilitiesForActor(actor).has("tenant.sensitive")` y `!actor.support`, en TODA action, página y ruta de
 * importación.» Mismo gate que `lib/patient-import.ts` (IMP-UP): soporte con su copy → `tenant.sensitive` → solo
 * lectura. No se importa de allá: un "use server" exporta solo actions, y el gate no lo es.
 *
 * El cliente (IMP-UI2) llama primero `prepareImportInsurers` (crea las obras sociales «Crear en tu catálogo» UNA vez, en
 * su tx) y después `commitPatientImportChunk` en loop hasta `COMMITTED`, o hasta que queden solo filas a revisar
 * (`pendingUnits === 0 && needsReviewUnits > 0`). Cada tramo es repetible: un tramo que falla no deja nada a medias (es
 * una tx) y el siguiente sigue donde quedó; repetir uno ya aplicado no duplica (las filas APPLIED no se vuelven a leer).
 *
 * Rate limit (tenant+usuario, §B.11): tramos 240/min (6k filas = 25 tramos; el margen es para reintentos).
 * Logs y audit: solo ids y conteos.
 */
import { z } from "zod";
import { getActor, writableError, type Actor } from "@/lib/session";
import { memberCapabilitiesForActor } from "@/lib/authz";
import { canImportPatients } from "@/lib/patient-import/access";
import { runWithRls } from "@/lib/rls";
import { rateLimit } from "@/lib/rate-limit";
import { logger } from "@/lib/logger";
import { readOnlyFailure, withReadOnlyResult } from "@/lib/read-only-result";
import { IMPORT_ERROR_COPY } from "@/lib/patient-import/copy";
import {
  commitPatientImportChunkInTx,
  prepareImportInsurersTxn,
  type CommitChunkOutcome,
} from "@/lib/patient-import-commit-internal";
import { COMMIT_TX_OPTS, type CommitChunkResult, type PrepareInsurersResult } from "@/lib/patient-import-commit-types";
import type { ActionResult } from "@/lib/validation";

const NOT_FOUND = "No encontramos esta importación. Puede que se haya descartado.";
const BAD_INPUT = "Datos inválidos.";

type Gate = { ok: true; actor: Actor } | { ok: false; error: string };

async function importGate(): Promise<Gate> {
  const actor = await getActor();
  if (actor.support) return { ok: false, error: IMPORT_ERROR_COPY.support };
  // IMP-UP-1 (INT-W3): `tenant.sensitive` + `account.export` = Titular o co-titular (`lib/patient-import/access.ts`).
  if (!canImportPatients(await memberCapabilitiesForActor(actor))) {
    return { ok: false, error: IMPORT_ERROR_COPY.forbidden };
  }
  const ro = writableError(actor);
  if (ro) return { ok: false, error: ro };
  return { ok: true, actor };
}

const CHUNK_LIMIT = { limit: 240, windowMs: 60 * 1000 } as const;

const BatchId = z.string().min(1).max(64);
const Version = z.number().int().min(0).max(1_000_000);

function outcomeError(o: Exclude<CommitChunkOutcome, { kind: "ok" }>): string {
  switch (o.kind) {
    case "not_found":
      return NOT_FOUND;
    case "closed":
      return IMPORT_ERROR_COPY.closed;
    case "stale":
      return IMPORT_ERROR_COPY.stale;
    case "needs_mapping":
      return IMPORT_ERROR_COPY.noNameColumn;
    case "conflicts_pending":
      return IMPORT_ERROR_COPY.conflictsPending;
    case "practitioner_unavailable":
      return IMPORT_ERROR_COPY.practitionerUnavailable;
  }
}

/**
 * «Crear en tu catálogo» de las obras sociales del lote, una vez y antes de los tramos (§B.7). Reescribe cada decisión
 * CREATE a «Vincular» con la obra social creada (o la que ya existía con ese nombre). No cambia la versión.
 */
export async function prepareImportInsurers(
  batchId: string,
  expectedVersion: number,
): Promise<ActionResult<PrepareInsurersResult>> {
  return withReadOnlyResult(() => prepareImportInsurersImpl(batchId, expectedVersion));
}

async function prepareImportInsurersImpl(batchIdRaw: string, versionRaw: number): Promise<ActionResult<PrepareInsurersResult>> {
  const gate = await importGate();
  if (!gate.ok) return gate;
  const { actor } = gate;
  const rl = await rateLimit(`pimport:chunk:${actor.tenantId}:${actor.userId}`, CHUNK_LIMIT);
  if (!rl.ok) return { ok: false, error: IMPORT_ERROR_COPY.rateLimited };
  const id = BatchId.safeParse(batchIdRaw);
  const v = Version.safeParse(versionRaw);
  if (!id.success || !v.success) return { ok: false, error: BAD_INPUT };

  const out = await runWithRls(
    actor.tenantId,
    (tx) => prepareImportInsurersTxn(tx, { tenantId: actor.tenantId, batchId: id.data, expectedVersion: v.data, actorId: actor.userId }),
    COMMIT_TX_OPTS,
  );
  if (out.kind === "ok") {
    logger.info("patientImport.insurers", { tenantId: actor.tenantId, batchId: id.data, ...out.result });
    return { ok: true, data: out.result };
  }
  return { ok: false, error: out.kind === "not_found" ? NOT_FOUND : out.kind === "stale" ? IMPORT_ERROR_COPY.stale : IMPORT_ERROR_COPY.closed };
}

/**
 * Un tramo de la confirmación (≤ 250 unidades u 8 s). Repetible: con el lote ya COMMITTED devuelve COMMITTED sin
 * escribir. Un error de la base revierte el tramo entero y vuelve con el copy genérico («lo que ya se guardó no se
 * duplica»): el cliente reintenta.
 */
export async function commitPatientImportChunk(
  batchId: string,
  expectedVersion: number,
): Promise<ActionResult<CommitChunkResult>> {
  return withReadOnlyResult(() => commitPatientImportChunkImpl(batchId, expectedVersion));
}

async function commitPatientImportChunkImpl(batchIdRaw: string, versionRaw: number): Promise<ActionResult<CommitChunkResult>> {
  const gate = await importGate();
  if (!gate.ok) return gate;
  const { actor } = gate;
  const rl = await rateLimit(`pimport:chunk:${actor.tenantId}:${actor.userId}`, CHUNK_LIMIT);
  if (!rl.ok) return { ok: false, error: IMPORT_ERROR_COPY.rateLimited };
  const id = BatchId.safeParse(batchIdRaw);
  const v = Version.safeParse(versionRaw);
  if (!id.success || !v.success) return { ok: false, error: BAD_INPUT };

  let out: CommitChunkOutcome;
  try {
    out = await runWithRls(
      actor.tenantId,
      (tx) =>
        commitPatientImportChunkInTx(tx, {
          tenantId: actor.tenantId,
          batchId: id.data,
          expectedVersion: v.data,
          actorId: actor.userId,
          now: new Date(),
        }),
      COMMIT_TX_OPTS,
    );
  } catch (e) {
    const ro = readOnlyFailure(e);
    if (ro) return ro;
    // Timeout de la tx (P2028), un único inesperado, la conexión: el tramo se revirtió entero. Sin PHI en el reporte.
    // W2-REV-4 de CF6d (decidido en el cierre Z): solo `name` y `code`, como `setPatientOfficeNote`. El `message` de
    // Prisma de un 23514 / 23502 sobre `Patient` trae la fila entera en el DETAIL (nombre, DNI y, desde M40, la «Nota del
    // consultorio»); `lib/redact.ts` lo tapa (ZA-1), pero acá no se manda ni el mensaje ni el stack.
    const err = e as { name?: unknown; code?: unknown } | null;
    logger.error("patientImport.chunk.failed", {
      tenantId: actor.tenantId,
      batchId: id.data,
      err: e instanceof Error ? e.name : "unknown",
      code: typeof err?.code === "string" || typeof err?.code === "number" ? String(err.code) : null,
    });
    return { ok: false, error: IMPORT_ERROR_COPY.generic };
  }
  if (out.kind !== "ok") return { ok: false, error: outcomeError(out) };
  logger.info("patientImport.chunk", {
    tenantId: actor.tenantId,
    batchId: id.data,
    status: out.result.status,
    ...out.result.chunk,
    pendingUnits: out.result.pendingUnits,
    needsReviewUnits: out.result.needsReviewUnits,
    ms: out.result.ms,
  });
  return { ok: true, data: out.result };
}
