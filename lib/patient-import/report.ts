/**
 * BC1 · IMP-RPT (§B.9 de `wip-20/bc-design-imp.md`, D-IMP-3): filas del CSV de reporte de una importación. Módulo
 * PURO: la ruta `GET /api/pacientes/importar/[batchId]/reporte` (IMP-UNDO, W2) hace los chequeos (idle, actor,
 * soporte, rate limit, evento `patientImport.report` antes del primer byte), lee `PatientImportRow` y llama acá.
 *
 * Columnas (§B.9): fila, id externo, resultado, motivos, campos completados (solo NOMBRES), «Con nota» y link opaco.
 *
 * Sin PHI, por construcción y no por disciplina del que llama:
 *   - el input es una LISTA BLANCA de campos de la fila de staging; `data`/`source` (nombre, DNI, contacto) pueden
 *     venir colgando del objeto (la ruta pasa la fila de Prisma tal cual) y se ignoran;
 *   - los códigos (conflicto, avisos, motivos, campos) se traducen con `copy.ts`; un código desconocido sale como un
 *     texto genérico, NUNCA crudo: `warnings` es TEXT[] libre en la base y un productor podría meter el valor;
 *   - el id externo se descarta si parece un DNI/CUIT/teléfono/email: en un CSV genérico el usuario puede mapear
 *     «Id» a la columna del documento (en drapp es un ObjectId hexadecimal y pasa);
 *   - el link es `/pacientes/<id>` con el cuid del paciente (opaco); un id con otra forma no arma link;
 *   - CF6d (C-QF-IMP7): «Con nota» es un BOOLEANO (`hasNote`, que la ruta arma con una consulta aparte de los
 *     `rowNumber` con nota): el texto de `PatientImportRow.note` nunca se lee acá, aunque venga colgando de la fila. Es
 *     texto libre del consultorio (puede tener un teléfono, un diagnóstico, un apodo) y el reporte se baja y se reenvía.
 * Cada celda pasa por `csvCell` (`lib/csv.ts`): neutraliza fórmulas (`=`, `+`, `-`, `@`) ANTES de citar.
 */
import { csvRow } from "@/lib/csv";
import {
  IMPORT_CONFLICT_COPY,
  IMPORT_DECISION_COPY,
  IMPORT_RESULT_COPY,
  importFieldLabel,
  importKeptReasonLabel,
  importWarningLabel,
  type ImportConflictCode,
} from "@/lib/patient-import/copy";
// Literales del CHECK de M30: una sola fuente en types.ts.
import type { ImportDecision, ImportRowKind, ImportRowStatus } from "@/lib/patient-import/types";

/** Lo único que el reporte lee de `PatientImportRow`. Tipos laxos (`string`) porque vienen de columnas TEXT. */
export type ImportReportRowInput = {
  rowNumber: number;
  externalId: string | null;
  kind: ImportRowKind | string;
  status: ImportRowStatus | string;
  decision: ImportDecision | string | null;
  conflict: string | null;
  warnings: readonly string[];
  keptReasons: readonly string[];
  fillFields: readonly string[];
  resultPatientId: string | null;
  /**
   * CF6d (C-QF-IMP7): la fila tiene nota. Opcional para no romper a quien arma la fila a mano: sin él, la celda queda
   * vacía. NUNCA se deriva de `note` (el texto no se lee).
   */
  hasNote?: boolean;
};

export const IMPORT_REPORT_HEADER: readonly string[] = [
  "Fila",
  "Id externo",
  "Resultado",
  "Motivos",
  "Campos completados",
  "Con nota",
  "Link",
];

/** CF6d (C-QF-IMP7): «Sí» o vacío. */
export const IMPORT_REPORT_HAS_NOTE = "Sí";

/**
 * BOM UTF-8: Excel en Windows abre un CSV sin BOM como ANSI y rompe «Completó vacíos». El export de pacientes no lo
 * lleva (solo ASCII en el encabezado); acá el copy tiene tildes en casi todas las filas.
 */
export const IMPORT_REPORT_BOM = "﻿";

const SEP = " · ";

function has<K extends string>(obj: Record<K, unknown>, key: string): key is K {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/** Resultado de la fila (`IMPORT_RESULT_COPY`). El estado manda; en APPLIED, la decisión del conflicto y si no la clase. */
export function importReportResult(row: Pick<ImportReportRowInput, "kind" | "status" | "decision">): string {
  const R = IMPORT_RESULT_COPY;
  switch (row.status) {
    case "UNDONE":
      return R.undone;
    case "KEPT":
      return R.kept;
    case "PENDING":
      return R.pending;
    case "NEEDS_REVIEW":
      return R.needsReview;
    case "SKIPPED":
      if (row.decision === "DISCARD") return R.discarded;
      if (row.kind === "ERROR") return R.error;
      if (row.kind === "SAME") return R.same;
      return R.discarded;
  }
  switch (row.decision) {
    case "KEEP":
    case "CREATE":
      return row.kind === "MERGED" ? R.createdMerged : R.created;
    case "NO_DNI":
      return R.createdNoDni;
    case "SPLIT":
      return R.createdSplit;
    case "SAME_PERSON":
      return R.filled;
    case "REACTIVATE":
      return R.reactivated;
    case "DISCARD":
      return R.discarded;
  }
  switch (row.kind) {
    case "MERGED":
      return R.createdMerged;
    case "FILL":
      return R.filled;
    case "SAME":
      return R.same;
    case "REACTIVATE":
      return R.reactivated;
    case "ERROR":
      return R.error;
    default:
      return R.created;
  }
}

function reasonsCell(row: ImportReportRowInput): string {
  const out: string[] = [];
  if (row.conflict !== null || row.kind === "CONFLICT") {
    out.push(
      row.conflict !== null && has(IMPORT_CONFLICT_COPY, row.conflict)
        ? IMPORT_CONFLICT_COPY[row.conflict as ImportConflictCode].title
        : "Conflicto",
    );
  }
  if (row.decision !== null && has(IMPORT_DECISION_COPY, row.decision)) {
    out.push(IMPORT_DECISION_COPY[row.decision as ImportDecision]);
  }
  for (const w of row.warnings) out.push(importWarningLabel(w));
  for (const k of row.keptReasons) out.push(importKeptReasonLabel(k));
  return [...new Set(out)].join(SEP);
}

function fieldsCell(fields: readonly string[]): string {
  const labels = fields.map(importFieldLabel).filter((l): l is string => l !== null);
  return [...new Set(labels)].join(SEP);
}

/**
 * Id externo apto para el reporte. Se descarta si, sacando separadores típicos, son 6-15 dígitos (DNI, CUIT,
 * teléfono), si tiene `@` (email) o si es largo (> 64): preferimos una celda vacía a una PHI en un archivo que se
 * baja y se reenvía. Falso positivo aceptado: un id numérico de 6+ dígitos de otro sistema no se escribe.
 */
export function safeExternalId(externalId: string | null): string {
  if (externalId === null) return "";
  const v = externalId.trim();
  if (v === "" || v.length > 64 || v.includes("@")) return "";
  if (/^\d{6,15}$/.test(v.replace(/[\s.\-()+/]/g, ""))) return "";
  return v;
}

const OPAQUE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Link al perfil. Solo ids con forma de cuid/uuid: nada de `../` ni query string armados desde la base. */
export function importPatientLink(patientId: string | null, origin?: string): string {
  if (patientId === null || !OPAQUE_ID.test(patientId)) return "";
  const base = origin ? origin.replace(/\/+$/, "") : "";
  return `${base}/pacientes/${patientId}`;
}

export type ImportReportOptions = {
  /** Origen absoluto (`https://…`) para que el link funcione abierto desde Excel. Sin él, ruta relativa. */
  origin?: string;
};

/** Celdas crudas (sin escapar), ordenadas por número de fila. `buildImportReportCsv` las escapa. */
export function buildImportReportRows(
  rows: readonly ImportReportRowInput[],
  opts: ImportReportOptions = {},
): string[][] {
  return [...rows]
    .sort((a, b) => a.rowNumber - b.rowNumber)
    .map((row) => [
      String(row.rowNumber),
      safeExternalId(row.externalId),
      importReportResult(row),
      reasonsCell(row),
      fieldsCell(row.fillFields),
      row.hasNote === true ? IMPORT_REPORT_HAS_NOTE : "",
      importPatientLink(row.resultPatientId, opts.origin),
    ]);
}

/** El archivo completo: BOM + encabezado + filas, separadas por `\n` (como el export de pacientes). */
export function buildImportReportCsv(rows: readonly ImportReportRowInput[], opts: ImportReportOptions = {}): string {
  const lines = [csvRow(IMPORT_REPORT_HEADER), ...buildImportReportRows(rows, opts).map((cells) => csvRow(cells))];
  return IMPORT_REPORT_BOM + lines.join("\n");
}
