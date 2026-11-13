/**
 * BC1 · IMP-UNDO (C-IMP6, §B.8 de `wip-20/bc-design-imp.md`): el tramo de «Deshacer importación» dentro de la tx.
 *
 * Contrato literal (C-IMP6): «Ventana de 7 días. Deshace solo pacientes CREADOS por ese lote que nadie tocó (§B.8). El
 * resto queda y se lista. Los «completar vacíos» NO se revierten; quedan listados. «Deshacer importación» ARCHIVA los no
 * tocados con motivo «Import deshecho» (`archivedReason='import_undo'`), restaurables; una reimportación del mismo archivo
 * los REACTIVA por externalId en vez de duplicar. Sin borrado duro.»
 *
 * La DECISIÓN (tocado o no, la ventana, pisar al reimportar) es pura y vive en `lib/patient-import/undo-logic.ts`; acá se
 * juntan los hechos con locks y se escribe. Cada llamada = una tx (`runWithRls` del caller), 500 pacientes como mucho:
 *   1. lock `kinesoft:pimport:<tenant>` (el MISMO del commit por tramos, C-IMP5: commit, deshacer, descartar y purga del
 *      mismo consultorio no se cruzan; nunca locks de agenda);
 *   2. el lote (de ESTE consultorio) y su ventana; COMMITTED → UNDOING en el primer tramo;
 *   3. los próximos ≤ 500 pacientes NO archivados creados por el lote con fila `APPLIED`, `FOR UPDATE` ordenados por id;
 *   4. RECIÉN DESPUÉS, en sentencias aparte, sus relaciones, cobertura y fila de staging (ver «Carrera» abajo);
 *   5. no tocados → `archivedAt = updatedAt = T`, `archivedReason = 'import_undo'`, filas `UNDONE`; tocados → filas
 *      `KEPT` con los motivos (`keptReasons`), el paciente no se toca;
 *   6. sin pacientes pendientes → barrido final + cierre (`UNDONE`), en una llamada APARTE del último tramo.
 *
 * Carrera con un turno nuevo (hallazgo 2 de IMP-MIG, W0). Dos órdenes posibles:
 *   (A) el turno ya se INSERTÓ y no comiteó: el INSERT de `Booking` tomó `FOR KEY SHARE` sobre la ficha (chequeo de la
 *       FK `Booking_patientId_fkey`; igual las otras 11 tablas de §B.8, todas con FK a `Patient`). Nuestro `FOR UPDATE`
 *       choca con ese lock y ESPERA el commit del turno; las relaciones se cuentan en una sentencia POSTERIOR al lock
 *       (READ COMMITTED: snapshot nuevo por sentencia) → el turno se ve → `KEPT` («Tiene turnos»). Por eso el conteo
 *       NUNCA va en la misma sentencia que el `FOR UPDATE` (su snapshot sería el de antes de esperar).
 *   (B) el alta del turno ya LEYÓ la ficha (`validateBookingRefsInTx`, sin lock) pero inserta DESPUÉS de que este tramo
 *       archivó y comiteó: la FK solo pide que la fila exista, así que el turno entra apuntando a una ficha archivada.
 *       Sin tocar el alta de turnos (`lib/bookings*.ts`, serial) no se puede cerrar del todo; se ACHICA con el barrido
 *       final (paso 6): corre en una tx posterior al último tramo y RESTAURA (archivedAt → NULL, fila `KEPT`) a todo
 *       archivado por este lote que para entonces tenga relaciones, cuenta del portal o una edición. Lo que comitee
 *       después del cierre lo frena el alta: desde INT-W3 `validateBookingRefsInTx` (lib/bookings-core.ts) lee la ficha
 *       `FOR KEY SHARE` y rechaza un «Import deshecho» (`[IMP-UNDO14]`). Residuo: el preflight de `createBooking` es una
 *       tx aparte de la del INSERT; un deshacer que archive Y cierre entre las dos deja el turno (ver IMP-UNDO-1b).
 *
 * PHI: nada de nombre, DNI ni contacto en audit ni logs; solo ids y conteos.
 */
import "server-only";
import type { Prisma } from "@prisma/client";
import {
  UNDO_RELATIONS,
  decideUndo,
  undoWindowState,
  type CoverageFingerprint,
  type UndoKeepReason,
  type UndoRelation,
} from "@/lib/patient-import/undo-logic";
import type { ImportBatchStatus } from "@/lib/patient-import/types";
import { auditInTx } from "@/lib/audit";

type Tx = Prisma.TransactionClient;

/** §B.8: «500 por tx». */
export const UNDO_CHUNK_SIZE = 500;
/** Igual que el commit por tramos (§B.7: 20 s); el deshacer de 500 fichas mide < 1 s en local. */
export const UNDO_TX_OPTIONS = { timeout: 20_000, maxWait: 5_000 } as const;

/** La clave del lock del lote (C-IMP5). Literal compartido con IMP-COMMIT / IMP-UP: misma cadena, mismo hash. */
export const patientImportLockKey = (tenantId: string) => `kinesoft:pimport:${tenantId}`;

/** Lock de transacción del import del consultorio (se suelta en el COMMIT/ROLLBACK). */
export async function lockPatientImport(tx: Tx, tenantId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${patientImportLockKey(tenantId)}, 0))`;
}

/**
 * Tabla de cada relación de §B.8 (en el orden de `UNDO_RELATIONS`). Nombres FIJOS (no vienen del input): se interpolan
 * con `Prisma.raw`. Todas tienen FK a `Patient` (por eso el `FOR UPDATE` de la ficha espera un INSERT en vuelo), SALVO
 * `ClinicalCase` (IMP-UNDO-2): su `patientId` es una columna suelta, así que un caso asignado en vuelo no espera el lock;
 * lo cubre el barrido del cierre (paso 6), que restaura a quien para entonces tenga la relación.
 */
const RELATION_TABLE: Record<UndoRelation, string> = {
  booking: "Booking",
  clinical_note: "ClinicalNote",
  patient_file: "PatientFile",
  patient_document: "PatientDocument",
  online_charge: "OnlineCharge",
  treatment_program: "TreatmentProgram",
  eva_score: "EvaScore",
  patient_share: "PatientShare",
  patient_change_request: "PatientChangeRequest",
  whatsapp_message: "WhatsAppMessage",
  emergency_contact: "EmergencyContact",
  patient_exercise_share: "PatientExerciseShare",
  clinical_case: "ClinicalCase",
  portal_link_request: "PortalLinkRequest",
};

/** `EXISTS(...) AS "<reason>"` por relación. Exportado para el guard del test (las 12 de §B.8 + 2 de IMP-UNDO-2). */
export const UNDO_RELATION_SQL: readonly { reason: UndoRelation; table: string }[] = UNDO_RELATIONS.map((r) => ({
  reason: r.reason,
  table: RELATION_TABLE[r.reason],
}));

/** Columnas `EXISTS(...) AS "<reason>"`. Solo literales de este módulo: `$queryRawUnsafe` no recibe nada del input. */
const relationColumns = UNDO_RELATION_SQL.map(
  (r) => `EXISTS (SELECT 1 FROM "${r.table}" x WHERE x."patientId" = p.id) AS "${r.reason}"`,
).join(", ");

type RelationRow = { id: string } & Record<UndoRelation, boolean>;

/** Qué relaciones tiene cada ficha. UNA sentencia (snapshot posterior a cualquier lock tomado antes en la tx). */
async function relationsOf(tx: Tx, ids: readonly string[]): Promise<Map<string, Partial<Record<UndoRelation, number>>>> {
  const out = new Map<string, Partial<Record<UndoRelation, number>>>();
  if (ids.length === 0) return out;
  const rows = await tx.$queryRawUnsafe<RelationRow[]>(
    `SELECT p.id, ${relationColumns} FROM unnest($1::text[]) AS p(id)`,
    [...ids],
  );
  for (const row of rows) {
    const rel: Partial<Record<UndoRelation, number>> = {};
    for (const r of UNDO_RELATION_SQL) if (row[r.reason]) rel[r.reason] = 1;
    out.set(row.id, rel);
  }
  return out;
}

// ── Cobertura que creó el import ────────────────────────────────────────────

type CoverageRow = {
  patientId: string;
  insurer: string;
  insurerId: string | null;
  payerPlanId: string | null;
  planName: string | null;
  memberId: string | null;
  copagoCents: number | null;
  validUntil: Date | null;
};

const fingerprintOf = (c: CoverageRow): CoverageFingerprint => ({
  insurer: c.insurer,
  insurerId: c.insurerId,
  payerPlanId: c.payerPlanId,
  planName: c.planName,
  memberId: c.memberId,
  copagoCents: c.copagoCents,
  validUntil: c.validUntil,
});

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const strOrNull = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** `data.appliedCoverage` (contrato pedido a IMP-COMMIT): `undefined` = la clave no está; `null` = no creó cobertura. */
function appliedCoverageOf(data: unknown): CoverageFingerprint | null | undefined {
  if (!isObj(data) || !Object.prototype.hasOwnProperty.call(data, "appliedCoverage")) return undefined;
  const c = data.appliedCoverage;
  if (!isObj(c)) return null;
  const until = strOrNull(c.validUntil);
  return {
    insurer: typeof c.insurer === "string" ? c.insurer : "",
    insurerId: strOrNull(c.insurerId),
    payerPlanId: strOrNull(c.payerPlanId),
    planName: strOrNull(c.planName),
    memberId: strOrNull(c.memberId),
    copagoCents: typeof c.copagoCents === "number" ? c.copagoCents : null,
    validUntil: until ? new Date(until) : null,
  };
}

/** La primera cobertura del archivo (`data.unit` de la líder o `data.row`; forma de IMP-UP), para el fallback. */
function stagedCoverageOf(data: unknown): { planName: string | null; memberId: string | null } | null {
  if (!isObj(data)) return null;
  for (const key of ["unit", "row"] as const) {
    const part = data[key];
    if (isObj(part) && Array.isArray(part.coverages) && isObj(part.coverages[0])) {
      const c = part.coverages[0];
      return { planName: strOrNull(c.planName), memberId: strOrNull(c.memberId) };
    }
  }
  return null;
}

/**
 * La cobertura que creó el import, para `decideUndo`. Con `appliedCoverage` (lo exacto que escribió el commit) se usa
 * tal cual. Sin esa clave, fallback conservador: el import crea a lo sumo UNA, sin copago propio, sin vigencia y sin plan
 * del catálogo (§B.7.6), con el plan y el afiliado del archivo; si la actual cumple eso, es «la del import».
 * Cualquier otra cosa → `null`, que con ≥ 1 cobertura actual da `coverage_changed` (ante la duda, no archivar).
 */
export function importedCoverageFor(
  current: readonly CoverageRow[],
  stagingData: readonly unknown[],
): CoverageFingerprint | null {
  for (const d of stagingData) {
    const applied = appliedCoverageOf(d);
    if (applied !== undefined) return applied;
  }
  if (current.length !== 1) return null;
  const c = current[0];
  if (c.copagoCents !== null || c.validUntil !== null || c.payerPlanId !== null) return null;
  const staged = stagingData.map(stagedCoverageOf).find((s) => s !== null) ?? null;
  if (!staged) return null;
  return staged.planName === c.planName && staged.memberId === c.memberId ? fingerprintOf(c) : null;
}

// ── El tramo ────────────────────────────────────────────────────────────────

export type UndoChunkInput = { tenantId: string; batchId: string; actorId: string | null; now: Date };

export type UndoTotals = { archived: number; kept: number; restored: number };

export type UndoChunkOutcome =
  | { kind: "not_found" }
  | { kind: "window"; reason: "not_committed" | "expired" | "undone" | "purged" }
  | { kind: "chunk"; archived: number; kept: number }
  | { kind: "done"; totals: UndoTotals };

type BatchRow = {
  id: string;
  status: string;
  undoUntil: Date | null;
  purgedAt: Date | null;
};

type CandidateRow = { id: string; userId: string | null; updatedAt: Date; archivedAt: Date | null; importBatchId: string | null };

/**
 * Ventana del tramo. `UNDOING` sigue aunque haya vencido `undoUntil`: el deshacer se decidió dentro de los 7 días y
 * quedó cortado (red, pestaña cerrada); dejarlo a medias deja el lote abierto (único de lote abierto por consultorio) y
 * la mitad de los pacientes archivados. Lo purgado nunca (sin staging no hay contra qué comparar).
 */
function windowFor(batch: BatchRow, now: Date): UndoChunkOutcome | null {
  if (batch.status === "UNDOING" && batch.purgedAt === null) return null;
  const w = undoWindowState(
    { status: batch.status as ImportBatchStatus, undoUntil: batch.undoUntil, purgedAt: batch.purgedAt },
    now,
  );
  return w.ok ? null : { kind: "window", reason: w.reason };
}

function groupByReasons(decisions: readonly { patientId: string; reasons: UndoKeepReason[] }[]): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const d of decisions) {
    const key = d.reasons.join(",");
    const list = groups.get(key) ?? [];
    list.push(d.patientId);
    groups.set(key, list);
  }
  return groups;
}

async function markKept(tx: Tx, o: UndoChunkInput, decisions: readonly { patientId: string; reasons: UndoKeepReason[] }[], from: string) {
  for (const [key, ids] of groupByReasons(decisions)) {
    await tx.patientImportRow.updateMany({
      where: { tenantId: o.tenantId, batchId: o.batchId, status: from, resultPatientId: { in: ids } },
      data: { status: "KEPT", keptReasons: key === "" ? [] : key.split(",") },
    });
  }
}

/**
 * Un tramo del deshacer. Devuelve el resultado; nunca tira por reglas de negocio (ventana, lote ajeno): el caller las
 * traduce a copy. El `actorId` va al audit y a `undoneById`.
 */
export async function undoPatientImportChunkInTx(tx: Tx, o: UndoChunkInput): Promise<UndoChunkOutcome> {
  await lockPatientImport(tx, o.tenantId);
  const batch = await tx.patientImportBatch.findFirst({
    where: { id: o.batchId, tenantId: o.tenantId },
    select: { id: true, status: true, undoUntil: true, purgedAt: true },
  });
  if (!batch) return { kind: "not_found" };
  const closed = windowFor(batch, o.now);
  if (closed) return closed;
  if (batch.status === "COMMITTED") {
    await tx.patientImportBatch.update({
      where: { id: batch.id, tenantId: o.tenantId },
      data: { status: "UNDOING", version: { increment: 1 } },
    });
  }

  // 3. Candidatos con lock. `FOR UPDATE OF p` solo sobre la ficha; el EXISTS lee la fila de staging (sin lock: el
  //    lock del lote ya serializa a todos los que escriben staging).
  const candidates = await tx.$queryRaw<CandidateRow[]>`
    SELECT p.id, p."userId", p."updatedAt", p."archivedAt", p."importBatchId"
      FROM "Patient" p
     WHERE p."tenantId" = ${o.tenantId} AND p."importBatchId" = ${o.batchId} AND p."archivedAt" IS NULL
       AND EXISTS (SELECT 1 FROM "PatientImportRow" r
                    WHERE r."batchId" = ${o.batchId} AND r."tenantId" = ${o.tenantId}
                      AND r."resultPatientId" = p.id AND r.status = 'APPLIED')
     ORDER BY p.id
     LIMIT ${UNDO_CHUNK_SIZE}
       FOR UPDATE OF p`;

  if (candidates.length === 0) return finishUndo(tx, o);

  // 4. Hechos, en sentencias POSTERIORES al lock (caso (A) de la cabecera).
  const ids = candidates.map((c) => c.id);
  const relations = await relationsOf(tx, ids);
  const coverages = await tx.coverage.findMany({
    where: { patientId: { in: ids } },
    select: {
      patientId: true,
      insurer: true,
      insurerId: true,
      payerPlanId: true,
      planName: true,
      memberId: true,
      copagoCents: true,
      validUntil: true,
    },
  });
  const staging = await tx.patientImportRow.findMany({
    where: { tenantId: o.tenantId, batchId: o.batchId, status: "APPLIED", resultPatientId: { in: ids } },
    select: { resultPatientId: true, appliedAt: true, data: true },
  });

  const decisions = candidates.map((p) => {
    const rows = staging.filter((s) => s.resultPatientId === p.id);
    // Las filas de una unidad se aplican en la misma tx (mismo T). Si hubiera varias, la más tardía: un paciente creado
    // por el lote no es destino de un FILL del mismo lote (la foto de la clasificación es de antes del import).
    const appliedAt = rows.reduce<Date | null>(
      (acc, r) => (r.appliedAt && (!acc || r.appliedAt > acc) ? r.appliedAt : acc),
      null,
    );
    const current = coverages.filter((c) => c.patientId === p.id);
    return decideUndo({
      patientId: p.id,
      batchId: o.batchId,
      importBatchId: p.importBatchId,
      archivedAt: p.archivedAt,
      userId: p.userId,
      updatedAt: p.updatedAt,
      appliedAt,
      relations: relations.get(p.id) ?? {},
      coverages: current.map(fingerprintOf),
      importedCoverage: importedCoverageFor(
        current,
        rows.map((r) => r.data),
      ),
    });
  });

  const archive = decisions.filter((d) => d.action === "ARCHIVE").map((d) => d.patientId);
  const kept = decisions.filter((d) => d.action === "KEEP");

  // 5. Archivar con `updatedAt = archivedAt = T` exactos: es lo que `reimportMode()` lee como «intacto desde el
  //    deshacer» (D-IMP-1). SQL crudo para que `@updatedAt` de Prisma no estampe otro instante. El trigger
  //    Patient_import_guard no limpia el motivo (archivedAt queda NO nulo). La marca de auto-asignación queda: con la
  //    ficha archivada el trigger del turno no la usa, y si alguien la restaura vuelve a valer (sigue en común).
  if (archive.length > 0) {
    await tx.$executeRaw`
      UPDATE "Patient" SET "archivedAt" = ${o.now}, "updatedAt" = ${o.now}, "archivedReason" = 'import_undo'
       WHERE "tenantId" = ${o.tenantId} AND "importBatchId" = ${o.batchId} AND "archivedAt" IS NULL
         AND "id" = ANY(${archive}::text[])`;
    await tx.patientImportRow.updateMany({
      where: { tenantId: o.tenantId, batchId: o.batchId, status: "APPLIED", resultPatientId: { in: archive } },
      data: { status: "UNDONE" },
    });
  }
  await markKept(tx, o, kept, "APPLIED");

  await auditInTx(tx, {
    tenantId: o.tenantId,
    actorId: o.actorId ?? undefined,
    action: "patientImport.undo",
    entity: "PatientImportBatch",
    entityId: o.batchId,
    payload: { phase: "chunk", archived: archive.length, kept: kept.length },
  });
  return { kind: "chunk", archived: archive.length, kept: kept.length };
}

/**
 * Paso 6, en una tx POSTERIOR al último tramo que archivó (por eso se llega con 0 candidatos):
 *   a) barrido: archivados por ESTE deshacer que ya tienen relaciones, cuenta del portal o una edición posterior al
 *      archivo → se restauran y su fila pasa a `KEPT` (caso (B) de la cabecera). Primero se buscan sin lock (casi
 *      siempre 0) y solo esos se lockean y se re-chequean. No se restaura si otro paciente activo ya ocupa su DNI
 *      normalizado (el único de M30 lo rechazaría y abortaría el cierre): queda archivado y se cuenta.
 *   a') filas `UNDONE` cuya ficha alguien ya restauró antes del cierre (turnero D-IMP-2, Archivados) → `KEPT`.
 *   b) filas `APPLIED` de pacientes del lote que alguien archivó A MANO antes del deshacer → `KEPT` «Ya estaba
 *      archivado» (§B.8 opera sobre los no archivados; no se pisa el motivo de nadie).
 *   c) el lote → `UNDONE` con los totales en `counts.undo`.
 * Las filas de pacientes que el lote NO creó («completar vacíos», reactivados, iguales) quedan `APPLIED`: no se
 * revierten y el reporte las sigue listando con lo que pasó (C-IMP6).
 */
async function finishUndo(tx: Tx, o: UndoChunkInput): Promise<UndoChunkOutcome> {
  const touchedSql = UNDO_RELATION_SQL.map(
    (r) => `EXISTS (SELECT 1 FROM "${r.table}" x WHERE x."patientId" = p.id)`,
  ).join(" OR ");
  const suspects = await tx.$queryRawUnsafe<{ id: string }[]>(
    `SELECT p.id FROM "Patient" p
      WHERE p."tenantId" = $1 AND p."importBatchId" = $2 AND p."archivedReason" = 'import_undo'
        AND EXISTS (SELECT 1 FROM "PatientImportRow" r WHERE r."batchId" = $2 AND r."tenantId" = $1
                     AND r."resultPatientId" = p.id AND r.status = 'UNDONE')
        AND (p."userId" IS NOT NULL OR p."updatedAt" > p."archivedAt" OR ${touchedSql})`,
    o.tenantId,
    o.batchId,
  );

  let restored = 0;
  let restoreBlocked = 0;
  if (suspects.length > 0) {
    const locked = await tx.$queryRaw<{ id: string; userId: string | null; updatedAt: Date; archivedAt: Date | null; dniTaken: boolean }[]>`
      SELECT p.id, p."userId", p."updatedAt", p."archivedAt",
             (p."documentId" IS NOT NULL AND EXISTS (
                SELECT 1 FROM "Patient" q
                 WHERE q."tenantId" = p."tenantId" AND q."archivedAt" IS NULL AND q.id <> p.id
                   AND patient_dni_norm(q."documentId") = patient_dni_norm(p."documentId"))) AS "dniTaken"
        FROM "Patient" p
       WHERE p."tenantId" = ${o.tenantId} AND p."importBatchId" = ${o.batchId} AND p."archivedReason" = 'import_undo'
         AND p.id = ANY(${suspects.map((s) => s.id)}::text[])
       ORDER BY p.id
         FOR UPDATE OF p`;
    const relations = await relationsOf(
      tx,
      locked.map((p) => p.id),
    );
    const restore: { patientId: string; reasons: UndoKeepReason[] }[] = [];
    for (const p of locked) {
      const rel = relations.get(p.id) ?? {};
      const reasons: UndoKeepReason[] = UNDO_RELATIONS.filter((r) => (rel[r.reason] ?? 0) > 0).map((r) => r.reason);
      if (p.userId !== null) reasons.push("portal_account");
      if (p.archivedAt && p.updatedAt.getTime() > p.archivedAt.getTime()) reasons.push("edited");
      if (reasons.length === 0) continue;
      if (p.dniTaken) {
        restoreBlocked++;
        continue;
      }
      restore.push({ patientId: p.id, reasons });
    }
    if (restore.length > 0) {
      // archivedAt → NULL: el trigger Patient_import_guard limpia `archivedReason` (el CHECK no deja motivo sin archivo).
      await tx.$executeRaw`
        UPDATE "Patient" SET "archivedAt" = NULL, "updatedAt" = ${o.now}
         WHERE "tenantId" = ${o.tenantId} AND "importBatchId" = ${o.batchId} AND "archivedReason" = 'import_undo'
           AND "id" = ANY(${restore.map((r) => r.patientId)}::text[])`;
      await markKept(tx, o, restore, "UNDONE");
      restored = restore.length;
    }
  }

  // a') archivados por ESTE deshacer que alguien ya RESTAURÓ antes del cierre (el turnero reactiva un «Import deshecho»
  //     por DNI, D-IMP-2; o el consultorio desde Archivados): la ficha está activa, así que la fila no puede decir
  //     UNDONE (el reporte mentiría). Restaurar mueve `updatedAt` → «edited», más lo que ya tenga.
  const reopened = await tx.$queryRaw<{ id: string; userId: string | null }[]>`
    SELECT p.id, p."userId" FROM "Patient" p
     WHERE p."tenantId" = ${o.tenantId} AND p."importBatchId" = ${o.batchId} AND p."archivedAt" IS NULL
       AND EXISTS (SELECT 1 FROM "PatientImportRow" r WHERE r."batchId" = ${o.batchId} AND r."tenantId" = ${o.tenantId}
                    AND r."resultPatientId" = p.id AND r.status = 'UNDONE')`;
  if (reopened.length > 0) {
    const rel = await relationsOf(
      tx,
      reopened.map((p) => p.id),
    );
    await markKept(
      tx,
      o,
      reopened.map((p) => {
        const r = rel.get(p.id) ?? {};
        const reasons: UndoKeepReason[] = UNDO_RELATIONS.filter((x) => (r[x.reason] ?? 0) > 0).map((x) => x.reason);
        if (p.userId !== null) reasons.push("portal_account");
        reasons.push("edited");
        return { patientId: p.id, reasons };
      }),
      "UNDONE",
    );
  }

  const archivedByHand = await tx.patient.findMany({
    where: { tenantId: o.tenantId, importBatchId: o.batchId, archivedAt: { not: null }, archivedReason: null },
    select: { id: true },
  });
  if (archivedByHand.length > 0) {
    await markKept(
      tx,
      o,
      archivedByHand.map((p) => ({ patientId: p.id, reasons: ["archived"] as UndoKeepReason[] })),
      "APPLIED",
    );
  }

  const byStatus = await tx.patientImportRow.groupBy({
    by: ["status"],
    where: { tenantId: o.tenantId, batchId: o.batchId, status: { in: ["UNDONE", "KEPT"] } },
    _count: { _all: true },
  });
  // Totales en PACIENTES (una unidad unificada son varias filas del mismo paciente).
  const patientsBy = async (status: "UNDONE" | "KEPT") =>
    (
      await tx.patientImportRow.findMany({
        where: { tenantId: o.tenantId, batchId: o.batchId, status, resultPatientId: { not: null } },
        select: { resultPatientId: true },
        distinct: ["resultPatientId"],
      })
    ).length;
  const totals: UndoTotals = { archived: await patientsBy("UNDONE"), kept: await patientsBy("KEPT"), restored };
  const rowsByStatus = Object.fromEntries(byStatus.map((g) => [g.status, g._count._all]));

  // `counts` es JSONB del lote (lo escriben subida y commit): se SUMA la clave `undo` sin pisar el resto.
  await tx.$executeRaw`
    UPDATE "PatientImportBatch"
       SET "status" = 'UNDONE', "undoneAt" = ${o.now}, "undoneById" = ${o.actorId}, "version" = "version" + 1,
           "updatedAt" = ${o.now},
           "counts" = "counts" || jsonb_build_object('undo', jsonb_build_object(
             'archived', ${totals.archived}::int, 'kept', ${totals.kept}::int, 'restored', ${restored}::int,
             'restoreBlocked', ${restoreBlocked}::int))
     WHERE "id" = ${o.batchId} AND "tenantId" = ${o.tenantId}`;
  await auditInTx(tx, {
    tenantId: o.tenantId,
    actorId: o.actorId ?? undefined,
    action: "patientImport.undo",
    entity: "PatientImportBatch",
    entityId: o.batchId,
    payload: { phase: "done", ...totals, restoreBlocked, rows: rowsByStatus },
  });
  return { kind: "done", totals };
}
