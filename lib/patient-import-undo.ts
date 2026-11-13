"use server";
/**
 * BC1 · IMP-UNDO (C-IMP6): «Deshacer importación» por tramos. El cliente (IMP-UI2, con `useConfirm` ANTES del primer
 * await y `useSaveAction`) llama en loop hasta `done: true`; cada llamada es una tx de ≤ 500 pacientes con el lock del
 * import (`lib/patient-import-undo-internal.ts`, donde está el porqué de cada paso y la carrera con un turno nuevo).
 *
 * C-IMP2 + IMP-UP-1: solo Titular y co-titular (`tenant.sensitive` + `account.export`, `canImportPatients`) y nunca
 * soporte, chequeado ANTES de leer o escribir nada. El lote se busca con `where: { id, tenantId }` a mano (en
 * prod la conexión es BYPASSRLS): un id de otro consultorio da «no encontrado», igual que uno inexistente.
 * Límite: el de los tramos del commit (§B.11, 240 por minuto por consultorio + usuario).
 */
import { revalidatePath } from "next/cache";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { getActor } from "@/lib/session";
import { memberCapabilitiesForActor } from "@/lib/authz";
import { canImportPatients } from "@/lib/patient-import/access";
import { runWithRls } from "@/lib/rls";
import { rateLimit } from "@/lib/rate-limit";
import { logger } from "@/lib/logger";
import { readOnlyFailure, withReadOnlyResult } from "@/lib/read-only-result";
import { reportError } from "@/lib/error-report";
import type { ActionResult } from "@/lib/validation";
import { IMPORT_ERROR_COPY, IMPORT_UNDO_COPY } from "@/lib/patient-import/copy";
import {
  UNDO_TX_OPTIONS,
  undoPatientImportChunkInTx,
  type UndoTotals,
} from "@/lib/patient-import-undo-internal";

const batchIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

const WINDOW_COPY = {
  not_committed: IMPORT_UNDO_COPY.notCommitted,
  expired: IMPORT_UNDO_COPY.windowExpired,
  undone: IMPORT_UNDO_COPY.alreadyUndone,
  purged: IMPORT_UNDO_COPY.purged,
  other_open: IMPORT_UNDO_COPY.otherOpen,
} as const;

/**
 * Un tramo. `done: false` → volver a llamar; `done: true` trae los totales del lote (pacientes archivados, mantenidos y
 * restaurados por el barrido final). Tipo de retorno inferible en el cliente con
 * `Awaited<ReturnType<typeof undoPatientImportChunk>>` (este archivo exporta solo funciones async).
 */
export async function undoPatientImportChunk(
  batchId: string,
): Promise<ActionResult<{ done: false; archived: number; kept: number } | ({ done: true } & UndoTotals)>> {
  return withReadOnlyResult(async () => {
    const actor = await getActor();
    if (actor.support) return { ok: false as const, error: IMPORT_ERROR_COPY.support };
    const caps = await memberCapabilitiesForActor(actor);
    // IMP-UP-1 (INT-W3): Titular o co-titular (`tenant.sensitive` + `account.export`, `lib/patient-import/access.ts`).
    if (!canImportPatients(caps)) return { ok: false as const, error: IMPORT_ERROR_COPY.forbidden };
    const id = batchIdSchema.safeParse(batchId);
    if (!id.success) return { ok: false as const, error: IMPORT_ERROR_COPY.closed };
    const rl = await rateLimit(`pimport:undo:${actor.tenantId}:${actor.userId}`, { limit: 240, windowMs: 60_000 });
    if (!rl.ok) return { ok: false as const, error: IMPORT_ERROR_COPY.rateLimited };

    // ZA-1 (cierre de BC1): antes sin try/catch, así que un 23505 del único «un lote abierto» o un timeout del tramo
    // (P2028) salían como throw → toast genérico sin decir nada. Molde de `patient-import-commit.ts`: solo lectura con
    // su copy; P2002 = otro lote se abrió entre la pregunta del tramo y el update (la subida no toma el lock del
    // import) → el mismo copy que `other_open`; el resto se reporta sin PHI y vuelve con el genérico (el tramo se
    // revirtió entero y es repetible).
    let out: Awaited<ReturnType<typeof undoPatientImportChunkInTx>>;
    try {
      out = await runWithRls(
        actor.tenantId,
        (tx) =>
          undoPatientImportChunkInTx(tx, { tenantId: actor.tenantId, batchId: id.data, actorId: actor.userId, now: new Date() }),
        UNDO_TX_OPTIONS,
      );
    } catch (e) {
      const ro = readOnlyFailure(e);
      if (ro) return ro;
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        return { ok: false as const, error: IMPORT_UNDO_COPY.otherOpen };
      }
      reportError("patientImport.undo.failed", e, { tenantId: actor.tenantId, batchId: id.data });
      return { ok: false as const, error: IMPORT_ERROR_COPY.generic };
    }
    switch (out.kind) {
      case "not_found":
        return { ok: false as const, error: IMPORT_ERROR_COPY.closed };
      case "window":
        return { ok: false as const, error: WINDOW_COPY[out.reason] };
      case "chunk":
        logger.info("patient_import.undo.chunk", { batchId: id.data, archived: out.archived, kept: out.kept });
        return { ok: true as const, data: { done: false as const, archived: out.archived, kept: out.kept } };
      case "done":
        logger.info("patient_import.undo.done", { batchId: id.data, ...out.totals });
        revalidatePath("/pacientes");
        revalidatePath(`/pacientes/importar/${id.data}`);
        return { ok: true as const, data: { done: true as const, ...out.totals } };
    }
  });
}
