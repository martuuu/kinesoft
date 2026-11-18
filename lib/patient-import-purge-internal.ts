/**
 * BC1 · IMP-UNDO (§B.10 de `wip-20/bc-design-imp.md`): purga diaria del staging de importaciones. La llama el cron diario
 * (`runDaily` de `lib/cron-jobs-internal.ts`, handoff «IMP-UNDO → integrador»).
 *
 * «Borradores y descartados a las 48 h; confirmados al vencer `undoUntil`. `source`, `data`, `fileName` → NULL;
 * conserva estados y conteos.» `source`/`data` son PHI en reposo (la fila tal cual vino del archivo y su versión
 * normalizada) y `fileName` puede traer el nombre de una persona; todo lo demás (estado, clase, motivos, ids, conteos)
 * queda para el reporte y la auditoría. CF6d (C-QF-IMP6): la nota de la fila (`note`, M40) también → NULL.
 *
 * Reglas (con el porqué):
 *   - DRAFT con 48 h → además pasa a DISCARDED: un borrador sin datos no se puede revisar ni confirmar, y como ocupa el
 *     único de «un lote abierto por consultorio» (`PatientImportBatch_open_key`) bloquearía la próxima importación.
 *   - DISCARDED con 48 h desde el alta.
 *   - COMMITTED / UNDONE al vencer `undoUntil` (la ventana del deshacer: después ya no hay vista previa ni deshacer que
 *     necesiten `data`). UNDONE también espera la ventana: el reporte se puede bajar hasta la purga.
 *   - COMMITTING / UNDOING NUNCA: el tramo que falta los necesita (el commit lee `data`; el deshacer, la cobertura que
 *     creó el import). Un lote trabado ahí lo resuelve una persona (hallazgo IMP-UNDO-3).
 *   - 48 h = `createdAt + 48 h` o `purgeAfter`, lo que llegue primero (IMP-UP fija `purgeAfter` al crear; si lo pone en
 *     otro plazo, el tope de 48 h del diseño igual rige).
 *
 * Superficie sin Actor que cruza consultorios → `prismaService` (AGENTS §4). Un lote por tx con el lock del import del
 * consultorio (`kinesoft:pimport:<tenant>`): no se cruza con un commit o un deshacer en curso, y el estado se re-lee
 * bajo el lock. Idempotente (`purgedAt IS NULL`). Acotada (`take`). Nunca lee `source`/`data`: los pone en NULL. Logs
 * solo con conteos.
 */
import "server-only";
import { Prisma } from "@prisma/client";
import { prismaService } from "@/lib/db";
import { logger } from "@/lib/logger";
import { lockPatientImport } from "@/lib/patient-import-undo-internal";

/** «a las 48 h» (§B.10). */
export const IMPORT_DRAFT_PURGE_MS = 48 * 3600_000;
/** Techo de lotes por corrida (hoy son pocos; el resto entra al día siguiente). */
export const IMPORT_PURGE_BATCH_LIMIT = 200;

export type PatientImportPurgeResult = { purged: number; discarded: number; rows: number; truncated: boolean; errors: number };

type Due = { id: string; tenantId: string };

/** Filtro de «vencido» en SQL (el mismo bajo el lock, para no purgar algo que cambió de estado entre la lista y la tx). */
function dueWhere(now: Date) {
  const draftCutoff = new Date(now.getTime() - IMPORT_DRAFT_PURGE_MS);
  return {
    purgedAt: null,
    OR: [
      { status: { in: ["DRAFT", "DISCARDED"] }, OR: [{ createdAt: { lte: draftCutoff } }, { purgeAfter: { lte: now } }] },
      { status: { in: ["COMMITTED", "UNDONE"] }, undoUntil: { lte: now } },
    ],
  };
}

export async function runPatientImportPurge(now: Date): Promise<PatientImportPurgeResult> {
  const due = await prismaService.patientImportBatch.findMany({
    where: dueWhere(now),
    select: { id: true, tenantId: true },
    orderBy: { createdAt: "asc" },
    take: IMPORT_PURGE_BATCH_LIMIT + 1,
  });
  const truncated = due.length > IMPORT_PURGE_BATCH_LIMIT;
  const result: PatientImportPurgeResult = { purged: 0, discarded: 0, rows: 0, truncated, errors: 0 };
  for (const b of due.slice(0, IMPORT_PURGE_BATCH_LIMIT)) {
    try {
      const r = await purgeOne(b, now);
      if (r) {
        result.purged++;
        result.rows += r.rows;
        if (r.discarded) result.discarded++;
      }
    } catch (err) {
      // Un lote que falla no frena a los demás (contrato de los jobs del cron): se reintenta mañana.
      result.errors++;
      logger.warn("cron.daily.patient_import_purge.error", { batchId: b.id, err: err instanceof Error ? err.name : "unknown" });
    }
  }
  logger.info("cron.daily.patient_import_purge", { ...result });
  return result;
}

async function purgeOne(b: Due, now: Date): Promise<{ rows: number; discarded: boolean } | null> {
  return prismaService.$transaction(
    async (tx) => {
      await lockPatientImport(tx, b.tenantId);
      // Re-lectura bajo el lock: un commit pudo pasarlo de DRAFT a COMMITTING entre la lista y acá.
      const batch = await tx.patientImportBatch.findFirst({
        where: { id: b.id, tenantId: b.tenantId, ...dueWhere(now) },
        select: { status: true },
      });
      if (!batch) return null;
      const rows = await tx.patientImportRow.updateMany({
        where: { batchId: b.id, tenantId: b.tenantId },
        // SQL NULL (`DbNull`), no el JSON `null`: «sin datos», no «un dato que vale null».
        // ZA-4 (cierre de BC1): también `externalId`: en un CSV genérico con «Id» mapeado a la columna del documento es
        // el DNI (IMP-RPT-5 lo admite). Después de la purga el reporte da 410 y el deshacer está cerrado: nadie lo lee.
        // CF6d C-QF-IMP6: también la «Nota del consultorio» de la fila (M40, `note`): es texto libre del equipo sobre el
        // paciente; el commit ya la pasó a `Patient.officeNote` (solo si la ficha no tenía) y después nadie la lee.
        data: { source: Prisma.DbNull, data: Prisma.DbNull, externalId: null, note: null },
      });
      const discarded = batch.status === "DRAFT";
      await tx.patientImportBatch.update({
        where: { id: b.id, tenantId: b.tenantId },
        data: {
          fileName: null,
          // ZA-4: `mapping.header` es la PRIMERA fila no vacía del archivo; en una planilla sin encabezado son nombre,
          // DNI y teléfono del primer paciente, guardados para siempre. `readStoredMapping` tolera el vacío.
          mapping: { header: [], fields: [] },
          purgedAt: now,
          ...(discarded ? { status: "DISCARDED", version: { increment: 1 } } : {}),
        },
      });
      return { rows: rows.count, discarded };
    },
    { timeout: 20_000, maxWait: 5_000 },
  );
}
