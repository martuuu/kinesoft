/**
 * BC1 · IMP-UP: tipos y constantes de las actions de «Importar pacientes» (`lib/patient-import.ts`, "use server").
 * PURO (sin Prisma ni server): lo leen la UI de la vista previa (IMP-UI1/UI2) y los tests. AGENTS §4: un "use server"
 * exporta solo funciones async; los DTO viven acá.
 *
 * Los literales de kind/decisión/estado son los de `lib/patient-import/types.ts` (= CHECK de M30, única fuente).
 */
import type { CoverageGroup } from "@/lib/patient-import/insurers";
import type { ImportTabKey, ImportWarningCopyKey } from "@/lib/patient-import/copy";
import type { ImportReadyCounts } from "@/lib/patient-import/ready-counts";
import type {
  FillField,
  ImportBatchStatus,
  ImportConflict,
  ImportCounts,
  ImportDecision,
  ImportFileKind,
  ImportRowKind,
  ImportRowStatus,
  ImportSource,
  ImportWarningCode,
  InsurerDecision,
  Mapping,
  MappingError,
  NormalizedRow,
} from "@/lib/patient-import/types";

/** §B.6: la vista previa se arma en el server de a 50 (unidades en las pestañas de unidades, filas en «Errores»). */
export const IMPORT_PAGE_SIZE = 50;

/**
 * Tope de filas por llamada a `setImportDecisions` (= tope de filas del archivo: «Aplicar a todos» de una pestaña
 * entera entra en una sola llamada).
 */
export const IMPORT_DECISIONS_MAX = 10_000;

/** «Aceptar sugerencias»: el server copia `suggested` → `decision` en los conflictos sin decidir (sin mandar filas). */
export const ACCEPT_SUGGESTIONS = "ACCEPT_SUGGESTIONS" as const;

export type CreatePatientImportResult = { batchId: string; version: number; needsMapping: boolean };
export type ImportVersionResult = { version: number };
export type ImportDecisionsResult = { version: number; undecided: number };

export type ImportDecisionItem = { rowNumber: number; decision: ImportDecision | null };
export type ImportDecisionsInput = ImportDecisionItem[] | typeof ACCEPT_SUGGESTIONS;

/** Decisiones válidas por clase/conflicto (el server rechaza el resto). La UI muestra solo estas. */
export const IMPORT_ALLOWED_DECISIONS: {
  conflict: Record<ImportConflict, readonly ImportDecision[]>;
  kind: Record<Exclude<ImportRowKind, "CONFLICT">, readonly ImportDecision[]>;
} = {
  conflict: {
    // C-IMP4: «quedarse con uno, crear el otro sin DNI, o descartar» (por FILA).
    DNI_NAME_FILE: ["KEEP", "NO_DNI", "DISCARD"],
    DOB_FILE: ["KEEP", "NO_DNI", "DISCARD"],
    // Contra la base: la decisión es de la UNIDAD entera (se aplica a todas sus filas).
    DNI_NAME_DB: ["NO_DNI", "SAME_PERSON", "DISCARD"],
    // «nunca se crea un duplicado de un archivado; se ofrece Reactivar»: sin NO_DNI ni CREATE.
    ARCHIVED: ["REACTIVATE", "DISCARD"],
    NODNI_DOUBT: ["CREATE", "SAME_PERSON", "DISCARD"],
  },
  kind: {
    NEW: ["DISCARD"],
    MERGED: ["SPLIT", "DISCARD"],
    FILL: ["DISCARD"],
    SAME: ["DISCARD"],
    REACTIVATE: ["DISCARD"],
    ERROR: [],
  },
};

/**
 * Decisiones que valen para la UNIDAD entera (se expanden a todas sus filas): todo lo que no es por fila. Por fila:
 * los conflictos del archivo (KEEP/NO_DNI/DISCARD de cada fila) y «Separar» una fila de un unificado.
 */
export function isUnitWideDecision(kind: ImportRowKind, conflict: ImportConflict | null, decision: ImportDecision): boolean {
  if (kind === "CONFLICT") return conflict !== "DNI_NAME_FILE" && conflict !== "DOB_FILE";
  return !(kind === "MERGED" && decision === "SPLIT");
}

/** Una obra social del archivo con la decisión vigente (la sugerida hasta que el consultorio la cambie). */
export type ImportCoverageGroupView = CoverageGroup & { decision: InsurerDecision };

export type ImportBatchSummary = {
  id: string;
  status: ImportBatchStatus;
  source: ImportSource;
  fileKind: ImportFileKind;
  fileName: string | null;
  rowCount: number;
  version: number;
  /** El mapeo no alcanza (falta nombre/apellido, campo repetido): hay que corregirlo con `setImportMapping`. */
  needsMapping: boolean;
  mapping: Mapping;
  mappingErrors: MappingError[];
  counts: ImportCounts;
  /** Unidades por pestaña (en «errors», FILAS con error o aviso). */
  tabCounts: Record<ImportTabKey, number>;
  coverageGroups: ImportCoverageGroupView[];
  /** NULL = «Consultorio común». */
  assignPractitionerId: string | null;
  /** Para el selector de asignación (profesionales reservables, sin deshabilitados). */
  practitioners: { id: string; name: string }[];
  /** Para «Vincular» (obras sociales del consultorio, sin la Particular). */
  insurers: { id: string; name: string; active: boolean }[];
  createdAtIso: string;
  purgeAfterIso: string;
  // BC1 · IMP-UI2b (INT-W3): ciclo de vida para la página del lote (confirmada / deshecha / a mitad). Opcionales en el tipo
  // para no romper a quien arme el DTO a mano en tests; `getPatientImportBatch` los llena siempre.
  committedAtIso?: string | null;
  undoUntilIso?: string | null;
  undoneAtIso?: string | null;
  purgedAtIso?: string | null;
  /** `counts.committed.patientsCreated` (lo escribe el último tramo); null antes de confirmar. */
  patientsCreated?: number | null;
  /** `counts.undo` (lo escribe el cierre del deshacer); null antes. */
  undoTotals?: { archived: number; kept: number; restored: number } | null;
  /** UNDONE: pacientes que se mantuvieron, por motivo (`keptReasons`), de más a menos. */
  keptByReason?: { reason: string; patients: number }[];
  /** COMMITTING: unidades frenadas (NEEDS_REVIEW) y la pestaña de su `kind` donde se deciden; null si no hay. */
  needsReview?: { units: number; tab: ImportTabKey } | null;
  /**
   * BC1 (IMP-UI1-1, INT-W3): ejemplos por columna para el paso «Columnas» (alineados a `mapping.header`; hasta 3 celdas
   * no vacías de las primeras filas, cortadas a 40). Solo con `needsMapping`: una planilla con encabezados genéricos
   * («Col1, Col2…») no se puede mapear sin ver qué hay adentro. Sale de `PatientImportRow.source` (bajo el gate C-IMP2 y
   * se purga con el lote); nunca va a un log ni a una URL.
   */
  mappingSamples?: string[][] | null;
  /**
   * CF6d (C-QF-IMP2): unidades de este archivo que ya entraron con un lote CONFIRMADO anterior (PREV_IMPORTED en la
   * líder): cuántas, de cuántos lotes y la fecha del más reciente (para el banner «… ya se importaron (el dd/mm/aaaa)»).
   * null (o ausente) = ninguna. `getPatientImportBatch` lo llena siempre (de `data.prevImport` de las líderes FILL/SAME
   * con el aviso, en la misma consulta de los conteos); opcional para los DTO armados a mano en tests.
   */
  prevImported?: { units: number; batches: number; lastCommittedAtIso: string } | null;
  /**
   * CF6d (C-QF-IMP8): lo que la barra de confirmar promete, ya reducido con `readyCountsFrom`. Solo en DRAFT (null en
   * los demás estados). `getPatientImportBatch` lo llena siempre (una consulta agrupada por unidad, solo en DRAFT);
   * opcional para los DTO armados a mano: sin él, la barra sigue con `readySummary`.
   */
  ready?: ImportReadyCounts | null;
};

export type ImportPreviewRow = {
  rowNumber: number;
  unitKey: string;
  kind: ImportRowKind;
  conflict: ImportConflict | null;
  decision: ImportDecision | null;
  suggested: ImportDecision | null;
  status: ImportRowStatus;
  /** Avisos de lectura (`ImportWarningCode`) y los `NEEDS_REVIEW_*` que escribe el tramo de confirmar (IMP-UI2a-2). */
  warnings: ImportWarningCopyKey[];
  isLead: boolean;
  /** La fila normalizada propia (null si el mapeo todavía no alcanza). */
  data: NormalizedRow | null;
  /**
   * CF6d (C-QF-IMP3): la nota de la fila (`PatientImportRow.note`, ya normalizada con `normalizeOfficeNote`). Solo la
   * ve quien puede importar (gate C-IMP2), nunca va a un log, al reporte (C-QF-IMP7) ni a una URL. La escribe
   * `setImportRowNote`; `listPatientImportRows` la trae siempre (null = sin nota).
   */
  note?: string | null;
};

/** El paciente de la base con el que matchea la unidad (FILL, SAME, REACTIVATE o conflicto contra la base). */
export type ImportPreviewMatch = {
  id: string;
  firstName: string;
  lastName: string;
  documentId: string | null;
  /** `YYYY-MM-DD` (excepción `dateOfBirth`: medianoche UTC). */
  dateOfBirth: string | null;
  archived: boolean;
  importUndone: boolean;
  /**
   * CF6d (C-QF-NOTE8): la ficha ya tiene «Nota del consultorio». SOLO el booleano: el texto de `Patient.officeNote`
   * nunca sale por el import. La revisión avisa «Ya tiene una nota del consultorio: la tuya no la reemplaza».
   * `listPatientImportRows` lo calcula en la base (`"officeNote" IS NOT NULL`): el texto ni llega al proceso.
   */
  hasOfficeNote?: boolean;
};

export type ImportPreviewUnit = {
  unitKey: string;
  kind: ImportRowKind;
  conflict: ImportConflict | null;
  leadRowNumber: number;
  /** La unidad unificada (lo que se crearía o completaría). */
  unit: NormalizedRow | null;
  rows: ImportPreviewRow[];
  /** NODNI_DOUBT contra otra unidad del archivo. */
  relatedUnitKey: string | null;
  match: ImportPreviewMatch | null;
  /** «Completar vacíos» campo por campo: vacío → `value` (solo lo que se escribiría). */
  fill: { field: FillField; value: string }[];
  /**
   * CF6d (C-QF-IMP1): la unidad ya entró con otro lote confirmado (`data.prevImport` de la líder): el más reciente.
   * null (o ausente) = no. `listPatientImportRows` lo llena siempre (null en lotes previos a CF6d).
   */
  prevImport?: { batchId: string; committedAtIso: string } | null;
};

export type ImportPreviewPage =
  | { tab: Exclude<ImportTabKey, "errors">; page: number; pages: number; total: number; units: ImportPreviewUnit[] }
  | { tab: "errors"; page: number; pages: number; total: number; rows: ImportPreviewRow[] };
