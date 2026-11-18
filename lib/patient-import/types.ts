/**
 * Tipos compartidos de «Importar pacientes» (BC1, C-IMP, ADR-047). PURO: sin Prisma ni server.
 *
 * Es el contrato entre las sesiones del import (IMP-MAP lee y mapea, IMP-NORM normaliza, IMP-CLS
 * clasifica, IMP-RPT arma el reporte, IMP-UP/COMMIT/UNDO persisten). Los literales de estado, kind,
 * conflicto y decisión son los mismos strings que los CHECK de M30 (`PatientImportBatch.status`,
 * `PatientImportRow.kind|decision|status`): si cambian acá, cambia la migración, no al revés.
 */
import type { ImportCoverage, ImportPhone, ImportWarning, NormalizedImportPatient } from "./normalize";
import type { ImportConflictCode, ImportFieldKey } from "./copy";

// ─── Topes de la subida (§B.1). Los aplica `read-csv.ts` y el lector de XLSX de IMP-UP. ───

export const IMPORT_LIMITS = {
  /** Bytes del archivo (el body de la action es 4.5 MB; dejamos margen para el multipart). */
  maxBytes: 4 * 1024 * 1024,
  /** Filas de datos (sin el encabezado). Es también el CHECK de `PatientImportBatch.rowCount`. */
  maxRows: 10_000,
  /** Columnas del encabezado (después de sacar las vacías del final). */
  maxColumns: 40,
  /** Caracteres por celda: lo que excede se corta y la celda queda marcada en `RawRow.truncated`. */
  maxCellChars: 500,
} as const;

// ─── Lectura cruda ───

/** Una fila del archivo tal cual vino, alineada al encabezado (`cells.length === header.length`). */
export type RawRow = {
  /** Número de fila FÍSICA en el archivo (1 = encabezado): lo que ve el usuario en su planilla. */
  rowNumber: number;
  cells: string[];
  /** Índices de columna cuya celda se cortó a `IMPORT_LIMITS.maxCellChars`. */
  truncated?: number[];
  /** La fila traía celdas NO vacías más allá del encabezado (se descartaron). */
  extraCells?: boolean;
};

export type RawSheet = { header: string[]; rows: RawRow[] };

export type ImportFileKind = "csv" | "xlsx";

/** Errores que rechazan el archivo entero (nada se escribe). */
export type ImportReadErrorCode =
  | "TOO_BIG"
  | "EMPTY"
  | "NO_DATA_ROWS"
  | "TOO_MANY_ROWS"
  | "TOO_MANY_COLUMNS"
  | "UNREADABLE";

export type ImportReadError = { code: ImportReadErrorCode; message: string; line?: number };

// ─── Mapeo de columnas ───

/**
 * Campos del paciente a los que se puede mapear una columna. `phones`, `emails` y `coverage`
 * admiten VARIAS columnas (p. ej. «Teléfono» + «Celular»); el resto, una sola.
 */
export const IMPORT_FIELDS = [
  "firstName",
  "lastName",
  "documentId",
  "dateOfBirth",
  "sex",
  "phones",
  "emails",
  "coverage",
  "externalId",
] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];

export const MULTI_COLUMN_FIELDS: readonly ImportField[] = ["phones", "emails", "coverage"];

/** Origen detectado del archivo. Es el CHECK `PatientImportBatch.source`. */
export type ImportSource = "drapp" | "generic";

/** `Patient.externalSource` (CHECK de M30): drapp para su export, csv para cualquier otra planilla. */
export type ExternalSource = "drapp" | "csv";

/**
 * Mapeo guardado en `PatientImportBatch.mapping` (JSONB). `fields[i]` es el campo de la columna
 * `header[i]`, o `null` = ignorar. Va por índice y no por nombre porque una planilla puede repetir
 * encabezados («Teléfono», «Teléfono»).
 */
export type Mapping = { header: string[]; fields: (ImportField | null)[] };

export type MappingErrorCode =
  | "LENGTH_MISMATCH"
  | "UNKNOWN_FIELD"
  | "DUPLICATE_FIELD"
  | "MISSING_FIRST_NAME"
  | "MISSING_LAST_NAME";

export type MappingError = { code: MappingErrorCode; field?: ImportField; columns?: number[]; message: string };

/**
 * Una fila con el mapeo aplicado: strings CRUDOS (trim y nada más). Es la entrada de la
 * normalización (IMP-NORM). Los multi-columna llegan como lista de celdas no vacías; partir
 * «a; b / c» es de la normalización.
 */
export type MappedRow = {
  rowNumber: number;
  firstName: string;
  lastName: string;
  documentId: string;
  dateOfBirth: string;
  sex: string;
  phones: string[];
  emails: string[];
  coverage: string[];
  externalId: string;
  /** Campos cuya celda vino cortada por el tope de 500 caracteres. */
  truncatedFields: ImportField[];
};

// ─── Normalización (IMP-NORM) ───
// Los tipos de la normalización son de `normalize.ts` (IMP-NORM los escribió en paralelo, W1): acá se
// re-exportan para que el resto importe todo de un lugar, sin definirlos dos veces.

export type { ImportCoverage, ImportPhone, ImportWarning, NormalizedImportPatient, RawImportPatient } from "./normalize";
export type { PatientSex as ImportSex } from "@/lib/patient-sex";

/**
 * La fila normalizada con su número de fila del archivo (el que ve el usuario). `warnings` se ensancha a
 * `ImportWarningCode` (REV-W1): la unidad unificada de classify suma CONTACTS_OVERFLOW / COVERAGE_EXTRA y la subida
 * suma CELL_TRUNCATED / ROW_EXTRA_CELLS, que no son de `normalize.ts`; antes entraban con un cast.
 */
export type NormalizedRow = Omit<NormalizedImportPatient, "warnings"> & {
  rowNumber: number;
  warnings: ImportWarningCode[];
};

/**
 * Avisos por fila (strings en `PatientImportRow.warnings`; el copy está en `copy.ts`). No bloquean:
 * bloquean `ERROR` (kind) o un conflicto. Los de `normalize.ts` + los de lectura y unificación.
 */
export type ImportWarningCode =
  | ImportWarning
  | "CELL_TRUNCATED" // celda cortada a 500 caracteres (`RawRow.truncated` en un campo mapeado)
  | "ROW_EXTRA_CELLS" // la fila traía más celdas con texto que el encabezado (`RawRow.extraCells`)
  | "COVERAGE_EXTRA" // segunda cobertura: solo se lista
  | "CONTACTS_OVERFLOW" // más de 5 teléfonos/emails extra: el resto se descarta
  | typeof PREV_IMPORTED_WARNING; // CF6d (C-QF-IMP1): FILL/SAME cuyo paciente ya lo aplicó otro lote confirmado

/**
 * CF6d · C-QF-IMP1: «Ya importado». Lo pone la subida (QF-STG) en la LÍDER de una unidad FILL o SAME cuyo paciente
 * tiene una fila APPLIED en OTRO lote COMMITTED, junto con DISCARD precargado (`decidedById` NULL). Es informativo: no
 * suma a `counts.withWarnings` ni lleva la fila a «Errores y advertencias» (`hasListedWarning`), tiene su pestaña.
 */
export const PREV_IMPORTED_WARNING = "PREV_IMPORTED" as const;

/**
 * CF6d · C-QF-IMP5: lo escribe el COMMIT (no la subida) en las filas de un paciente que YA tenía «Nota del
 * consultorio»: la del archivo no la reemplaza (`COALESCE`). Por eso vive en `ImportWarningCopyKey` (copy.ts), como los
 * `NEEDS_REVIEW_*`, y no en `ImportWarningCode`.
 */
export const NOTE_KEPT_WARNING = "NOTE_KEPT" as const;

/** Avisos que NO llevan una fila a «Errores y advertencias» ni cuentan en `withWarnings` (C-QF-IMP1/IMP2). */
const NOT_LISTED_WARNINGS: ReadonlySet<string> = new Set([PREV_IMPORTED_WARNING]);

/**
 * ¿La fila tiene algún aviso que se lista en «Errores y advertencias» / cuenta en `withWarnings`? Hoy el criterio era
 * «`warnings` no vacío»; con PREV_IMPORTED, una fila cuyo ÚNICO aviso es «ya importado» va solo a «Ya importados».
 * El SQL equivalente (para QF-ACT) es `NOT ("warnings" <@ ARRAY['PREV_IMPORTED']::text[])` (un arreglo vacío está
 * contenido en cualquiera, así que también deja afuera las filas sin avisos).
 */
export function hasListedWarning(warnings: readonly string[]): boolean {
  return warnings.some((w) => !NOT_LISTED_WARNINGS.has(w));
}

// ─── Clasificación (IMP-CLS) ───

/** CHECK `PatientImportRow.kind`. */
export const IMPORT_ROW_KINDS = ["NEW", "MERGED", "FILL", "SAME", "REACTIVATE", "CONFLICT", "ERROR"] as const;
export type ImportRowKind = (typeof IMPORT_ROW_KINDS)[number];

/**
 * `PatientImportRow.conflict` (TEXT sin CHECK). Los códigos son los de `copy.ts` (IMP-RPT):
 * DNI_NAME_FILE (mismo DNI en el archivo, nombre no compatible), DOB_FILE (mismo DNI y nombre, nacimiento distinto),
 * DNI_NAME_DB, ARCHIVED (archivado a mano → «Reactivar y completar vacíos»), NODNI_DOUBT.
 */
export type ImportConflict = ImportConflictCode;

/** CHECK `PatientImportRow.decision`. */
export const IMPORT_DECISIONS = ["KEEP", "NO_DNI", "DISCARD", "SAME_PERSON", "REACTIVATE", "CREATE", "SPLIT"] as const;
export type ImportDecision = (typeof IMPORT_DECISIONS)[number];

/** CHECK `PatientImportRow.status`. */
export const IMPORT_ROW_STATUSES = ["PENDING", "NEEDS_REVIEW", "APPLIED", "SKIPPED", "UNDONE", "KEPT"] as const;
export type ImportRowStatus = (typeof IMPORT_ROW_STATUSES)[number];

/** CHECK `PatientImportBatch.status`. */
export const IMPORT_BATCH_STATUSES = ["DRAFT", "COMMITTING", "COMMITTED", "UNDOING", "UNDONE", "DISCARDED"] as const;
export type ImportBatchStatus = (typeof IMPORT_BATCH_STATUSES)[number];

/**
 * Campos que «Completar vacíos» puede escribir (van a `fillFields` y al audit, solo el NOMBRE). Son
 * las claves de `IMPORT_FIELD_LABELS` (copy.ts) salvo el nombre, que nunca se completa.
 */
export type FillField = Exclude<ImportFieldKey, "firstName" | "lastName">;

/**
 * Una unidad = una fila suelta o un grupo unificado. Cada fila del archivo se guarda en staging con
 * el `unitKey` de su unidad; `data` (la unidad ya unificada) va en la fila de menor `rowNumber`.
 */
export type ImportUnit = {
  unitKey: string;
  kind: ImportRowKind;
  rowNumbers: number[];
  data: NormalizedRow | null;
  conflict: ImportConflict | null;
  /** Paciente de la base con el que matchea (FILL, SAME, REACTIVATE, conflictos contra la base). */
  matchPatientId: string | null;
  /** Sugerencia por fila para un conflicto («Aceptar sugerencias»): el mayor subconjunto compatible KEEP. */
  suggested: Record<number, ImportDecision> | null;
  fillFields: FillField[];
  warnings: ImportWarningCode[];
};

// Los tipos de la clasificación viven en classify.ts (IMP-CLS); re-exportados para importar todo de acá. Solo tipos:
// classify.ts importa de este archivo con `import type`, así que no hay ciclo en runtime.
export type { ClassifiedUnit, ClassifyResult, ExistingPatientSnapshot, StagingRowDraft } from "./classify";

// ─── Obras sociales ───

/** Una decisión por grupo `matchKey`; se guarda en `PatientImportBatch.insurerMap`. */
export type InsurerDecision =
  | { action: "LINK"; insurerId: string } // «Vincular» a una del consultorio
  | { action: "CREATE"; payerId: string } // «Crear en tu catálogo vinculada a X»
  | { action: "TEXT" } // «Dejar como texto» (default): insurerId NULL, rige Particular
  | { action: "NONE" }; // «Particular» / «sin OS»: sin cobertura
export type InsurerMap = Record<string, InsurerDecision>;

// ─── Conteos (`PatientImportBatch.counts`) ───

export type ImportCounts = {
  rows: number;
  units: number;
  /** UNIDADES por kind (las filas, en `ClassifyResult.rowsByKind`). */
  byKind: Record<ImportRowKind, number>;
  /** Unidades con al menos un aviso que se lista (`hasListedWarning`: PREV_IMPORTED solo no cuenta, C-QF-IMP1). */
  withWarnings: number;
  /** Unidades que entran sin DNI («Falta DNI»). */
  noDni: number;
  /** Conflictos todavía sin decisión: > 0 bloquea confirmar. */
  undecided: number;
  /** Después de confirmar / deshacer (por fila de staging). */
  byStatus?: Partial<Record<ImportRowStatus, number>>;
};
