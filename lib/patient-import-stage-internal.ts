import "server-only";

/**
 * BC1 · IMP-UP: del archivo al staging de «Importar pacientes» (§B.1-B.5 de `wip-20/bc-design-imp.md`, C-IMP4).
 *
 * Pipeline (todo puro salvo la foto de la base y los INSERT):
 *   bytes → tipo (firma ZIP = xlsx) → `RawSheet` (CSV: `readCsvImport`; XLSX: `readXlsxImport`) → SHA-256 → mapeo
 *   (`autodetectMapping`; el del cliente se valida contra el encabezado GUARDADO) → `normalizeImportPatient` (con
 *   `today` UNA vez por lote) → foto de TODOS los pacientes del consultorio, ARCHIVADOS incluidos (C-IMP4: «los
 *   archivados se miran siempre») → `classifyImport` → `PatientImportRow` en lotes de 1.000.
 *
 * Lo que guarda cada fila (todo se purga a NULL con `source`/`data`, §B.10):
 *   - `source` = la fila CRUDA alineada al encabezado (`StoredSource`): cambiar el mapeo recalcula `data` desde acá
 *     sin volver a subir el archivo.
 *   - `data` = `StoredRowData`: la fila normalizada propia, la unidad unificada (solo la líder), la sugerencia para
 *     «Aceptar sugerencias» y la unidad relacionada de un NODNI_DOUBT (M30 no tiene columnas para esas tres; rec. de
 *     IMP-CLS). OJO (INT-W1 ⏳1): en un CONFLICT del archivo (`DNI_NAME_FILE`/`DOB_FILE`) `unit` SUMA contactos y
 *     coberturas de las dos personas: es solo para mostrar; crear/completar sale de `row` de las filas KEEP.
 *
 * `PatientImportBatch.counts` = `StoredBatchCounts`: los `ImportCounts` de la clasificación + los grupos de obras
 * sociales (para el paso «Obras sociales» sin recalcular) + `needsMapping`/`mappingErrors`. Quien lo actualice después
 * (IMP-COMMIT/UNDO) MEZCLA (`{ ...counts, byStatus }`), no pisa.
 *
 * PHI: nada de esto loguea valores. `unitKey` = `u<fila>`; los conteos y los ids son lo único que sale a logs/audit.
 */
import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { autodetectMapping, applyMapping, toRawImportPatient, validateMapping } from "@/lib/patient-import/columns";
import { readCsvImport } from "@/lib/patient-import/read-csv";
import { readXlsxImport } from "@/lib/patient-import/xlsx-read-internal";
import { normalizeImportPatient } from "@/lib/patient-import/normalize";
import { classifyImport, stagingRowsFor } from "@/lib/patient-import/classify";
import { IMPORT_ERROR_COPY } from "@/lib/patient-import/copy";
import type { CoverageGroup } from "@/lib/patient-import/insurers";
import {
  coverageGroupsFor,
  loadCoverageCatalogsInTx,
  mergeInsurerMap,
} from "@/lib/patient-import/payer-match-internal";
import type { PrevImport } from "@/lib/patient-import/classify";
import {
  IMPORT_ROW_KINDS,
  type ExistingPatientSnapshot,
  type ExternalSource,
  type ImportCounts,
  type ImportDecision,
  type ImportFileKind,
  type ImportReadErrorCode,
  type ImportRowKind,
  type ImportSource,
  type ImportWarningCode,
  type InsurerMap,
  type Mapping,
  type MappingError,
  type NormalizedRow,
  type RawRow,
  type RawSheet,
} from "@/lib/patient-import/types";

type Tx = Prisma.TransactionClient;

/**
 * Filas por INSERT del staging (§B.1). 16 columnas × 1.000 = 16.000 parámetros: lejos del tope de 32.767 de Postgres.
 * CF6d (C-QF-IMP4): eran 14; suman `decision` (el «No importar» precargado de «Ya importado», C-QF-IMP1) y `note` (la
 * nota de la fila que el re-mapeo repone). Con 2.000 filas por INSERT serían 32.000: no subir este número sin recontar.
 */
export const STAGE_CHUNK = 1000;
/** Columnas que escribe cada fila del staging (`[CF6D-STG2]` fija que `STAGE_CHUNK × STAGE_COLUMNS` < 32.767). */
export const STAGE_COLUMNS = 16;

/** Borradores y descartados se purgan a las 48 h (§B.10). */
export const DRAFT_PURGE_MS = 48 * 60 * 60 * 1000;

/** Timeout de la tx de la subida / del re-mapeo: 6k filas miden ~2-4 s en local; el presupuesto es < 10 s (§B.1). */
export const STAGE_TX_OPTS = { timeout: 20_000, maxWait: 5_000 } as const;

export type StoredSource = { cells: string[]; truncated?: number[]; extraCells?: boolean };

export type StoredRowData = {
  row: NormalizedRow;
  /** Solo en la fila líder. */
  unit: NormalizedRow | null;
  suggested: ImportDecision | null;
  /** Solo en la fila líder de un NODNI_DOUBT contra otra unidad del archivo. */
  related: string | null;
  /**
   * CF6d · C-QF-IMP1: solo en la LÍDER de una unidad FILL/SAME «Ya importado» = el lote confirmado anterior más
   * reciente. Ausente en el resto (y en todo lote subido antes de CF6d): leer con `?? null`. QF-ACT lo expone como
   * `ImportPreviewUnit.prevImport`. Son un id de lote y una fecha: sin PHI (y se va con `data` en la purga).
   */
  prevImport?: PrevImport;
};

export type StoredBatchCounts = ImportCounts & {
  needsMapping: boolean;
  mappingErrors: MappingError[];
  coverageGroups: CoverageGroup[];
};

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Tipo por CONTENIDO y no por extensión: un .xlsx es un ZIP (`PK\x03\x04`); el .xls viejo (OLE2, `D0 CF 11 E0`) no se
 * lee (se le pide guardarlo como .xlsx o CSV). Todo lo demás se intenta como CSV (el decoder decide la codificación).
 */
export function sniffImportKind(bytes: Uint8Array): ImportFileKind | "xls" {
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) return "xlsx";
  if (bytes.length >= 4 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) return "xls";
  return "csv";
}

const READ_ERROR_COPY: Record<ImportReadErrorCode, string> = {
  TOO_BIG: IMPORT_ERROR_COPY.fileTooBig,
  EMPTY: IMPORT_ERROR_COPY.emptyFile,
  NO_DATA_ROWS: IMPORT_ERROR_COPY.emptyFile,
  TOO_MANY_ROWS: IMPORT_ERROR_COPY.tooManyRows,
  TOO_MANY_COLUMNS: IMPORT_ERROR_COPY.tooManyColumns,
  UNREADABLE: IMPORT_ERROR_COPY.unreadable,
};

export type ImportFileRead =
  | { ok: true; kind: ImportFileKind; sheet: RawSheet }
  | { ok: false; code: ImportReadErrorCode; error: string };

/** Bytes → hoja cruda con los topes. El error vuelve con el copy de `copy.ts` (sin contenido de celdas). */
export async function readImportFile(bytes: Uint8Array): Promise<ImportFileRead> {
  const kind = sniffImportKind(bytes);
  if (kind === "xls") return { ok: false, code: "UNREADABLE", error: IMPORT_ERROR_COPY.unreadable };
  const res = kind === "xlsx" ? await readXlsxImport(bytes) : readCsvImport(bytes);
  if (!res.ok) return { ok: false, code: res.error.code, error: READ_ERROR_COPY[res.error.code] };
  return { ok: true, kind, sheet: res.sheet };
}

export function toStoredSource(r: RawRow): StoredSource {
  const s: StoredSource = { cells: r.cells };
  if (r.truncated?.length) s.truncated = r.truncated;
  if (r.extraCells) s.extraCells = true;
  return s;
}

export function fromStoredSource(rowNumber: number, s: StoredSource): RawRow {
  const r: RawRow = { rowNumber, cells: s.cells };
  if (s.truncated?.length) r.truncated = s.truncated;
  if (s.extraCells) r.extraCells = true;
  return r;
}

/**
 * Filas crudas + mapeo VALIDADO → filas normalizadas. Suma los avisos de lectura que `toRawImportPatient` descarta
 * (INT-W1 ⏳2): `CELL_TRUNCATED` si una celda MAPEADA se cortó a 500 caracteres, `ROW_EXTRA_CELLS` si la fila traía
 * texto más allá del encabezado. `today` se calcula una vez por lote (INT-W1 ⏳5): la fila 6.000 no puede tener otro
 * «hoy» que la 1 si la subida cruza la medianoche.
 */
export function normalizeSheetRows(rows: readonly RawRow[], mapping: Mapping, today: string): NormalizedRow[] {
  return rows.map((raw) => {
    const mapped = applyMapping(mapping, raw);
    const n = normalizeImportPatient(toRawImportPatient(mapped), { today });
    const warnings: ImportWarningCode[] = [...n.warnings];
    if (mapped.truncatedFields.length > 0) warnings.push("CELL_TRUNCATED");
    if (raw.extraCells) warnings.push("ROW_EXTRA_CELLS");
    return { ...n, rowNumber: raw.rowNumber, warnings };
  });
}

type SnapshotRow = {
  id: string;
  firstName: string;
  lastName: string;
  documentId: string | null;
  dateOfBirth: Date | null;
  sex: string | null;
  email: string | null;
  phone: string | null;
  otherPhones: string[];
  otherEmails: string[];
  archivedAt: Date | null;
  archivedReason: string | null;
  externalSource: string | null;
  externalId: string | null;
  covInsurer: string | null;
  covPlan: string | null;
  covMember: string | null;
  /** IMP-COMMIT-2: la cobertura no tiene ningún dato propio (NULL sin cobertura). */
  covEmpty: boolean | null;
  insName: string | null;
  insParticular: boolean | null;
  /** CF6d · C-QF-IMP1 (CTE `prev`): NULL = nunca lo aplicó otro lote confirmado. */
  prevBatchId: string | null;
  prevCommittedAt: Date | null;
};

/**
 * La sentencia de la foto (exportada para que `[CF6D-STG3]` haga EXPLAIN de EXACTAMENTE esta, no de una copia).
 *
 * CF6d · C-QF-IMP1: por paciente, el lote CONFIRMADO más reciente (distinto de `batchId`) con una fila `APPLIED` cuyo
 * `resultPatientId` es él («Ya importado»). +0 sentencias: va en la misma.
 *
 * FORMA (CF6d W3, QF-STG2; enmienda de FORMA de C-QF-IMP1, no de su semántica, por INT-W2-H1):
 *   - La letra del contrato pedía un `LEFT JOIN LATERAL … ORDER BY b."committedAt" DESC LIMIT 1` POR PACIENTE. Con
 *     `'APPLIED'` literal el planner PODÍA usar el parcial de M40, pero no estaba obligado: en 1 de 9 corridas de
 *     INT-W2, con estadísticas viejas (el caso de prod justo después de confirmar un lote grande), eligió
 *     `PatientImportRow_batchId_resultPatientId_idx [("resultPatientId" = p.id)]` = el índice de M33b ENTERO por
 *     paciente, O(pacientes × filas).
 *   - Se probó (y se descartó, medido en `[CF6D-STG3]`) el CTE `DISTINCT ON` + `LEFT JOIN prev ON prev."resultPatientId"
 *     = p.id` esperando un hash join: con las tablas recién llenadas y estadísticas de tabla vacía el planner estima
 *     1 fila en el CTE y elige `Nested Loop` con `CTE Scan on prev` del lado interno (loops 6.000): 4,0-4,2 s con 6.000,
 *     PEOR que la LATERAL. El tipo de join depende de las estadísticas; no hay forma de fijarlo en una sola sentencia.
 *   - Lo que quedó NO depende del planner: el CTE `prev` lee `PatientImportRow` UNA vez (`DISTINCT ON
 *     ("resultPatientId")` ordenado por `committedAt DESC`; `batchId DESC` solo desempata dos lotes del mismo instante,
 *     que la LATERAL dejaba al azar) y lo agrega en UN `jsonb` `{ resultPatientId: [batchId, committedAt] }`. La foto lo
 *     toma con un sub-SELECT no correlacionado (`(SELECT m FROM prev)` = InitPlan: se evalúa una vez por sentencia) y
 *     busca la clave del paciente (`-> p.id`, búsqueda binaria en el objeto jsonb). No hay join con `prev`: no hay
 *     plan que lo recorra por paciente. Costo: O(filas aplicadas) + O(pacientes × log filas).
 *   - `committedAt` vuelve con `::timestamp(3)` (el jsonb lo guarda ISO, `2026-11-18T19:14:24.123`, sin zona como la
 *     columna; la entrada ISO no depende de `DateStyle`): el mismo valor que antes, hasta el milisegundo.
 *   - Misma semántica: los mismos casos de `[CF6D-STG1]` (más reciente, UNDONE no, fila no APPLIED no, otro consultorio
 *     no, el lote actual no).
 *
 * Además:
 *   - `r.status = 'APPLIED'` sigue como LITERAL y `r."resultPatientId" IS NOT NULL` explícito (QF-MIG-H1): así el
 *     planner puede probar el predicado del índice PARCIAL de M40 (`WHERE "resultPatientId" IS NOT NULL AND "status" =
 *     'APPLIED'`) también con un plan genérico (Prisma prepara: desde la 6.ª ejecución puede quedar el genérico), y
 *     leer solo las filas aplicadas del consultorio.
 *   - `r."tenantId" = $tenant` y `b."tenantId" = r."tenantId"` a mano (BYPASSRLS en prod; `resultPatientId` no tiene FK y
 *     podría repetirse en otro consultorio): el mapa es de UN consultorio y se consulta con los ids de ese consultorio.
 *   - `b.status = 'COMMITTED'`: un lote deshecho (UNDONE) no cuenta (sus fichas se archivan con `import_undo` y vuelven
 *     como REACTIVATE), ni uno en curso (COMMITTING/UNDOING) ni el borrador actual (`r."batchId" <> $batch`).
 *   - Medido en `[CF6D-STG3]` (6.000 fichas recién confirmadas, sin ANALYZE y con estadísticas desfasadas, plan a medida
 *     y genérico): ver la cabecera de ese test.
 */
export function existingSnapshotSql(tenantId: string, batchId: string): Prisma.Sql {
  return Prisma.sql`
    WITH prev AS MATERIALIZED (
      SELECT jsonb_object_agg(x."resultPatientId", jsonb_build_array(x."batchId", x."committedAt")) AS m
        FROM (
          SELECT DISTINCT ON (r."resultPatientId") r."resultPatientId", r."batchId", b."committedAt"
            FROM "PatientImportRow" r
            JOIN "PatientImportBatch" b ON b.id = r."batchId" AND b."tenantId" = r."tenantId"
           WHERE r."tenantId" = ${tenantId} AND r."resultPatientId" IS NOT NULL AND r.status = 'APPLIED'
             AND b.status = 'COMMITTED' AND r."batchId" <> ${batchId}
           ORDER BY r."resultPatientId", b."committedAt" DESC, r."batchId" DESC
        ) x
    )
    SELECT p."id", p."firstName", p."lastName", p."documentId", p."dateOfBirth", p."sex", p."email", p."phone",
           p."otherPhones", p."otherEmails", p."archivedAt", p."archivedReason", p."externalSource", p."externalId",
           c."insurer" AS "covInsurer", c."planName" AS "covPlan", c."memberId" AS "covMember",
           (c."planName" IS NULL AND c."memberId" IS NULL AND c."copagoCents" IS NULL AND c."payerPlanId" IS NULL
             AND c."validUntil" IS NULL) AS "covEmpty",
           i."name" AS "insName", i."isParticular" AS "insParticular",
           ((SELECT m FROM prev) -> p.id) ->> 0 AS "prevBatchId",
           (((SELECT m FROM prev) -> p.id) ->> 1)::timestamp(3) AS "prevCommittedAt"
      FROM "Patient" p
      LEFT JOIN LATERAL (
        SELECT cv."insurer", cv."insurerId", cv."planName", cv."memberId", cv."copagoCents", cv."payerPlanId", cv."validUntil"
          FROM "Coverage" cv WHERE cv."patientId" = p."id" ORDER BY cv."id" DESC LIMIT 1
      ) c ON true
      LEFT JOIN "Insurer" i ON i."id" = c."insurerId" AND i."tenantId" = p."tenantId"
     WHERE p."tenantId" = ${tenantId}`;
}

/**
 * Foto de TODOS los pacientes del consultorio (activos y ARCHIVADOS) con su cobertura vigente (la más reciente por id,
 * la misma regla que la ficha, `patients-profile-internal.ts`) y, desde CF6d, su último lote confirmado («Ya
 * importado», C-QF-IMP1). UNA sentencia: con 6k pacientes, un `include` de Prisma serían dos consultas y el doble de
 * filas por el cable. `tenantId` a mano en Patient y en Insurer (BYPASSRLS en prod). `batchId` = el lote que se está
 * subiendo o re-mapeando (sus propias filas nunca lo marcan «ya importado»).
 */
export async function loadExistingSnapshotInTx(tx: Tx, tenantId: string, batchId: string): Promise<ExistingPatientSnapshot[]> {
  const rows = await tx.$queryRaw<SnapshotRow[]>(existingSnapshotSql(tenantId, batchId));
  return rows.map((r) => ({
    id: r.id,
    firstName: r.firstName,
    lastName: r.lastName,
    documentId: r.documentId,
    dateOfBirth: r.dateOfBirth,
    sex: r.sex,
    email: r.email,
    phone: r.phone,
    otherPhones: r.otherPhones ?? [],
    otherEmails: r.otherEmails ?? [],
    coverage:
      r.covInsurer === null && r.insName === null
        ? null
        : {
            insurerName: r.insName ?? r.covInsurer ?? "",
            isParticular: r.insParticular === true,
            planName: r.covPlan,
            memberId: r.covMember,
            empty: r.covEmpty !== false,
          },
    archivedAt: r.archivedAt,
    archivedReason: r.archivedReason,
    externalSource: r.externalSource,
    externalId: r.externalId,
    prevImport:
      r.prevBatchId !== null && r.prevCommittedAt !== null
        ? { batchId: r.prevBatchId, committedAtIso: r.prevCommittedAt.toISOString() }
        : null,
  }));
}

function zeroKinds(): Record<ImportRowKind, number> {
  return Object.fromEntries(IMPORT_ROW_KINDS.map((k) => [k, 0])) as Record<ImportRowKind, number>;
}

export type StageArgs = {
  tenantId: string;
  batchId: string;
  source: ImportSource;
  mapping: Mapping;
  rawRows: readonly RawRow[];
  /** `toARDateKey(now)`, una vez por lote. */
  today: string;
  /** Decisiones de obras sociales ya tomadas (re-mapeo): se conservan para las claves que siguen. */
  previousInsurerMap: InsurerMap | null;
  /** true en el re-mapeo: borra el staging anterior antes de insertar. */
  replace: boolean;
};

export type StageResult = { counts: StoredBatchCounts; insurerMap: InsurerMap; ms: number };

/**
 * Clasifica y escribe el staging del lote en la tx del caller (la del alta del lote o la del re-mapeo, con el lote
 * tomado `FOR UPDATE`). Con un mapeo que no alcanza (`validateMapping` ≠ []) guarda las filas CRUDAS como ERROR sin
 * `data` y marca `needsMapping`: el usuario corrige las columnas y `setImportMapping` vuelve a pasar por acá.
 * IMP-COMMIT no confirma un lote con `needsMapping` (handoff).
 */
export async function stageImportRowsInTx(tx: Tx, a: StageArgs): Promise<StageResult> {
  const t0 = Date.now();
  const mappingErrors = validateMapping(a.mapping);
  const externalSource: ExternalSource = a.source === "drapp" ? "drapp" : "csv";
  let counts: StoredBatchCounts;
  let insurerMap: InsurerMap = {};
  let rows: Prisma.PatientImportRowCreateManyInput[];
  const sourceByRow = new Map(a.rawRows.map((r) => [r.rowNumber, toStoredSource(r)]));

  if (mappingErrors.length > 0) {
    const byKind = zeroKinds();
    byKind.ERROR = a.rawRows.length;
    counts = {
      rows: a.rawRows.length,
      units: a.rawRows.length,
      byKind,
      withWarnings: 0,
      noDni: 0,
      undecided: 0,
      needsMapping: true,
      mappingErrors,
      coverageGroups: [],
    };
    rows = a.rawRows.map((r) => ({
      id: randomUUID(),
      tenantId: a.tenantId,
      batchId: a.batchId,
      rowNumber: r.rowNumber,
      unitKey: `u${r.rowNumber}`,
      externalId: null,
      source: sourceByRow.get(r.rowNumber) as Prisma.InputJsonValue,
      kind: "ERROR",
      plannedPatientId: randomUUID(),
    }));
  } else {
    const normalized = normalizeSheetRows(a.rawRows, a.mapping, a.today);
    const [existing, catalogs] = await Promise.all([
      loadExistingSnapshotInTx(tx, a.tenantId, a.batchId),
      loadCoverageCatalogsInTx(tx, a.tenantId),
    ]);
    const result = classifyImport(normalized, existing, { externalSource });
    const groups = coverageGroupsFor(result.units, catalogs);
    insurerMap = mergeInsurerMap(groups, a.previousInsurerMap);
    counts = { ...result.counts, needsMapping: false, mappingErrors: [], coverageGroups: groups };
    const relatedByUnit = new Map(result.units.map((u) => [u.unitKey, u.relatedUnitKey]));
    rows = stagingRowsFor(result.units).map((d) => {
      const data: StoredRowData = {
        row: d.data,
        unit: d.unitData,
        suggested: d.suggestedDecision,
        related: d.unitData ? (relatedByUnit.get(d.unitKey) ?? null) : null,
        // C-QF-IMP1: solo en la líder «Ya importado» (la clave ni aparece en el resto: lotes viejos no la traen).
        ...(d.prevImport ? { prevImport: d.prevImport } : {}),
      };
      return {
        id: randomUUID(),
        tenantId: a.tenantId,
        batchId: a.batchId,
        rowNumber: d.rowNumber,
        unitKey: d.unitKey,
        // El id de la fuente, para el reporte y para la reimportación: solo si es corto (un «id» de 500 caracteres
        // es una columna mal mapeada, no un id).
        externalId: d.externalId && d.externalId.length <= 64 ? d.externalId : null,
        source: sourceByRow.get(d.rowNumber) as Prisma.InputJsonValue,
        data: data as unknown as Prisma.InputJsonValue,
        kind: d.kind,
        conflict: d.conflict,
        matchPatientId: d.matchPatientId,
        plannedPatientId: d.plannedPatientId,
        fillFields: d.fillFields,
        warnings: d.warnings,
        // C-QF-IMP1: «No importar» PRECARGADO en una unidad «Ya importado». `decidedById`/`decidedAt` quedan NULL a
        // propósito («lo propuso el sistema», no una persona): la revisión lo distingue de un «No importar» elegido.
        decision: d.decision,
      };
    });
  }

  // C-QF-IMP4: el re-mapeo borra y re-stagea; las NOTAS de fila (`PatientImportRow.note`, C-QF-IMP3) son del
  // consultorio, no del mapeo: se guardan `{ rowNumber, note }` ANTES del `deleteMany` y se reponen por `rowNumber`
  // (el número de fila del archivo no cambia con el mapeo). Las DECISIONES sí se reinician como siempre (las unidades
  // pueden cambiar) y el DISCARD de «Ya importado» se recalcula con la foto nueva. Se repone también en una fila que con
  // el mapeo nuevo quedó ERROR o sin `data` (QF-STG-D1): no se importa, pero vuelve si el mapeo se corrige, y la purga
  // la limpia igual (C-QF-IMP6). El texto nunca sale de la base a un log.
  if (a.replace) {
    const notes = await tx.patientImportRow.findMany({
      where: { batchId: a.batchId, tenantId: a.tenantId, note: { not: null } },
      select: { rowNumber: true, note: true },
    });
    if (notes.length > 0) {
      const byRow = new Map(notes.map((n) => [n.rowNumber, n.note]));
      rows = rows.map((r) => (byRow.has(r.rowNumber) ? { ...r, note: byRow.get(r.rowNumber) } : r));
    }
    await tx.patientImportRow.deleteMany({ where: { batchId: a.batchId, tenantId: a.tenantId } });
  }
  for (let i = 0; i < rows.length; i += STAGE_CHUNK) {
    await tx.patientImportRow.createMany({ data: rows.slice(i, i + STAGE_CHUNK) });
  }
  return { counts, insurerMap, ms: Date.now() - t0 };
}

export type LockedBatch = {
  id: string;
  status: string;
  source: string;
  version: number;
  mapping: Prisma.JsonValue;
  insurerMap: Prisma.JsonValue;
  counts: Prisma.JsonValue;
};

/**
 * Toma el lote `FOR UPDATE` (serializa dos pestañas que deciden a la vez: la segunda espera y después ve la versión
 * nueva). `tenantId` a mano: un id de otro consultorio no existe.
 */
export async function lockBatchInTx(tx: Tx, tenantId: string, batchId: string): Promise<LockedBatch | null> {
  const rows = await tx.$queryRaw<LockedBatch[]>`
    SELECT "id", "status", "source", "version", "mapping", "insurerMap", "counts"
      FROM "PatientImportBatch" WHERE "id" = ${batchId} AND "tenantId" = ${tenantId} FOR UPDATE`;
  return rows[0] ?? null;
}

/** Conflictos sin decidir = UNIDADES en conflicto con alguna fila sin decisión (bloquea confirmar, §B.6). */
export async function countUndecidedInTx(tx: Tx, tenantId: string, batchId: string): Promise<number> {
  const r = await tx.$queryRaw<{ n: number }[]>`
    SELECT count(DISTINCT "unitKey")::int AS "n" FROM "PatientImportRow"
     WHERE "batchId" = ${batchId} AND "tenantId" = ${tenantId} AND "kind" = 'CONFLICT' AND "decision" IS NULL`;
  return r[0]?.n ?? 0;
}

/** `counts` guardado → tipado (un lote viejo o purgado puede no traer todas las claves). */
export function readStoredCounts(json: Prisma.JsonValue): StoredBatchCounts {
  const c = (json && typeof json === "object" && !Array.isArray(json) ? json : {}) as Partial<StoredBatchCounts>;
  return {
    rows: c.rows ?? 0,
    units: c.units ?? 0,
    byKind: { ...zeroKinds(), ...(c.byKind ?? {}) },
    withWarnings: c.withWarnings ?? 0,
    noDni: c.noDni ?? 0,
    undecided: c.undecided ?? 0,
    ...(c.byStatus ? { byStatus: c.byStatus } : {}),
    needsMapping: c.needsMapping ?? false,
    mappingErrors: c.mappingErrors ?? [],
    coverageGroups: c.coverageGroups ?? [],
  };
}

export function readStoredMapping(json: Prisma.JsonValue): Mapping {
  const m = (json && typeof json === "object" && !Array.isArray(json) ? json : {}) as Partial<Mapping>;
  return { header: Array.isArray(m.header) ? m.header : [], fields: Array.isArray(m.fields) ? m.fields : [] };
}

export function readStoredInsurerMap(json: Prisma.JsonValue): InsurerMap {
  return (json && typeof json === "object" && !Array.isArray(json) ? json : {}) as InsurerMap;
}

/** Mapeo sugerido de un encabezado (para el alta). */
export function suggestedMapping(header: string[]): { source: ImportSource; mapping: Mapping } {
  return autodetectMapping(header);
}
