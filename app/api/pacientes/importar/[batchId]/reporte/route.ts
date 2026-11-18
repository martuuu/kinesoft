import { tryGetActor } from "@/lib/session";
import { memberCapabilitiesForActor } from "@/lib/authz";
import { canImportPatients } from "@/lib/patient-import/access";
import { rateLimit } from "@/lib/rate-limit";
import { runWithRls } from "@/lib/rls";
import { auditSecurityEvent } from "@/lib/audit";
import { reportError } from "@/lib/error-report";
import { env } from "@/lib/env";
import { toARDateKey } from "@/lib/datetime-ar";
import { readIdleShellState } from "@/lib/idle-logout-internal";
import { buildImportReportCsv } from "@/lib/patient-import/report";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;
const BATCH_ID = /^[A-Za-z0-9_-]{1,64}$/;

const plain = (status: number, body: string, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { ...NO_STORE, ...headers } });

/**
 * BC1 · IMP-UNDO (§B.9, D-IMP-3) · `GET /api/pacientes/importar/<batchId>/reporte`: CSV con el destino de cada fila de una
 * importación (fila, id externo, resultado, motivos, campos completados, link a la ficha). SIN nombre, DNI ni contacto:
 * lo garantiza `buildImportReportCsv` por construcción (lista blanca de columnas de staging; `data`/`source` ni se leen).
 *
 * Los mismos chequeos que `app/api/pacientes/export/route.ts`, en el mismo orden, más los de C-IMP2:
 *   1. cierre por inactividad (`kine_idle` vencida → 401 sin leer nada; PV-Z ZA M2);
 *   2. actor (401);
 *   3. soporte → 403 (BO2-E: soporte no baja datos del consultorio) y sin `tenant.sensitive` + `account.export` → 403 (C-IMP2 + IMP-UP-1: el reporte es
 *      parte de la importación, que es solo del Titular / co-titular);
 *   4. rate limit 10 por hora por consultorio + usuario (§B.11);
 *   5. el lote de ESTE consultorio (`where: { id, tenantId }` a mano: en prod la conexión es BYPASSRLS) → 404 si no;
 *      purgado → 410 («solo hasta la purga»: sin `data` no cambia el reporte, pero el diseño lo corta ahí);
 *   6. evento de seguridad `patientImport.report` ANTES del primer byte; si el audit falla → 503 sin cuerpo (molde C-FC7).
 * Nombre del archivo: la fecha AR de la importación, nunca el `fileName` subido (puede traer el nombre de una persona).
 *
 * CF6d (C-QF-IMP7, literal): «Columna «Con nota» («Sí» o vacío) por una segunda consulta de `rowNumber` con nota; el
 * texto nunca se lee.» La nota es texto libre del consultorio (un teléfono, un diagnóstico, un apodo) y este CSV se baja
 * y se reenvía: la consulta principal NO suma `note` y la segunda solo trae los números de fila (`note IS NOT NULL`).
 */
export async function GET(req: Request, ctx: { params: { batchId: string } }) {
  if ((await readIdleShellState()).kind === "expired") return plain(401, "Unauthorized");
  const actor = await tryGetActor();
  if (!actor) return plain(401, "Unauthorized");
  if (actor.support) return plain(403, "Forbidden");
  const caps = await memberCapabilitiesForActor(actor);
  if (!canImportPatients(caps)) return plain(403, "Forbidden"); // IMP-UP-1: Titular o co-titular

  const batchId = ctx.params?.batchId ?? "";
  if (!BATCH_ID.test(batchId)) return plain(404, "Not found");

  const rl = await rateLimit(`pimport:report:${actor.tenantId}:${actor.userId}`, { limit: 10, windowMs: 3_600_000 });
  if (!rl.ok) return plain(429, "Too many requests", { "Retry-After": String(Math.ceil(rl.retryAfterMs / 1000)) });

  const found = await runWithRls(actor.tenantId, async (tx) => {
    const batch = await tx.patientImportBatch.findFirst({
      where: { id: batchId, tenantId: actor.tenantId },
      select: { id: true, status: true, createdAt: true, purgedAt: true },
    });
    if (!batch || batch.purgedAt) return { batch, rows: [] };
    // Lista blanca: lo único que el reporte usa. `source`/`data` (PHI) no salen de la base.
    const rows = await tx.patientImportRow.findMany({
      where: { batchId, tenantId: actor.tenantId },
      select: {
        rowNumber: true,
        externalId: true,
        kind: true,
        status: true,
        decision: true,
        conflict: true,
        warnings: true,
        keptReasons: true,
        fillFields: true,
        resultPatientId: true,
      },
      orderBy: { rowNumber: "asc" },
    });
    const withNote = await tx.patientImportRow.findMany({
      where: { batchId, tenantId: actor.tenantId, note: { not: null } },
      select: { rowNumber: true },
    });
    const noted = new Set(withNote.map((r) => r.rowNumber));
    return { batch, rows: rows.map((r) => ({ ...r, hasNote: noted.has(r.rowNumber) })) };
  });
  if (!found.batch) return plain(404, "Not found");
  if (found.batch.purgedAt) return plain(410, "Gone");

  try {
    await auditSecurityEvent({
      tenantId: actor.tenantId,
      actorId: actor.userId ?? undefined,
      action: "patientImport.report",
      entity: "PatientImportBatch",
      entityId: batchId,
      payload: { rows: found.rows.length, status: found.batch.status },
    });
  } catch (err) {
    reportError("patient_import.report.audit_failed", err, { batchId });
    return new Response(null, { status: 503, headers: NO_STORE });
  }

  const csv = buildImportReportCsv(found.rows, { origin: env.NEXT_PUBLIC_APP_URL });
  const filename = `importacion-pacientes-${toARDateKey(found.batch.createdAt)}.csv`;
  return new Response(csv, {
    status: 200,
    headers: {
      ...NO_STORE,
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "X-Content-Type-Options": "nosniff",
    },
  });
}
