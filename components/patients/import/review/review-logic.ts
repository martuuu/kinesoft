/**
 * BC1 · IMP-UI2a: lógica PURA de la vista previa de «Importar pacientes» (qué se muestra y qué se puede decidir en
 * cada unidad). Sin React ni server: la leen `import-review.tsx` (server-safe) y `review-actions.tsx` (isla cliente),
 * y la prueba `tests/unit/imp-ui2a-review.test.tsx`.
 *
 * Por qué acá y no en los componentes: las reglas de «qué opciones van» son las MISMAS que valida el server
 * (`IMPORT_ALLOWED_DECISIONS`, `isUnitWideDecision`, y en COMMITTING solo NO_DNI / DISCARD / SAME_PERSON sobre filas
 * NEEDS_REVIEW). Si la UI ofreciera otra, el usuario tocaría un botón que el server rechaza con «Esa decisión no
 * corresponde…»; testearlo puro evita ese falso camino sin montar nada.
 *
 * PHI: nada de lo que arma este módulo va a una URL salvo el id opaco del lote, la pestaña y la página.
 */
import { IMPORT_ALLOWED_DECISIONS, isUnitWideDecision } from "@/lib/patient-import-types";
import type {
  ImportBatchSummary,
  ImportDecisionItem,
  ImportPreviewRow,
  ImportPreviewUnit,
} from "@/lib/patient-import-types";
import { IMPORT_DECISION_COPY, IMPORT_RESULT_COPY, type ImportTabKey } from "@/lib/patient-import/copy";
import type { ImportConflict, ImportDecision, NormalizedRow } from "@/lib/patient-import/types";

/**
 * Textos de la vista previa que `lib/patient-import/copy.ts` (de IMP-RPT, no de esta sesión) todavía no tiene. Mismo
 * registro: voseo, sin jerga, sin datos del paciente interpolados (solo números de fila y conteos).
 */
export const REVIEW_COPY = {
  tabsLabel: "Pestañas de la vista previa",
  colRow: "Fila",
  colPatient: "Paciente",
  colDni: "DNI",
  colDob: "Nacimiento",
  colPhone: "Teléfono",
  colDecision: "Qué hacemos",
  colWarnings: "Avisos",
  undecided: "Sin decidir",
  suggested: "Sugerido",
  discarded: "Descartado",
  include: "Incluir de nuevo",
  splitDone: "Separado",
  unsplit: "Volver a unificar",
  importAsIs: "Se importa",
  willNotImport: "No se importa",
  withWarning: "Se importa con aviso",
  sameNoChanges: "Ya estaba, sin cambios",
  inClinic: "Ya está en el consultorio:",
  // ZB-23 (a): de un archivado (o de un «Import deshecho») «ya está en el consultorio» se leía como activo.
  inArchived: "Está en Archivados:",
  archivedTag: "Archivado",
  fillTitle: "Completar vacíos",
  mergedSummary: (n: number) => `Se crea un solo paciente con estas ${n} filas.`,
  relatedRow: (row: number) => `Se parece a la fila ${row} del archivo.`,
  needsReviewTitle: "Para revisar",
  // INT-W3 (IMP-UI2b-3): cuenta UNIDADES (`summary.needsReview.units`, un paciente cada una), no filas.
  needsReviewBanner: (n: number) =>
    n === 1
      ? "Hay 1 paciente para revisar: alguien lo cambió mientras importabas. Decidí qué hacer para terminar."
      : `Hay ${n} pacientes para revisar: alguien los cambió mientras importabas. Decidí qué hacer para terminar.`,
  noConflictsLeft: "No quedan conflictos por decidir.",
  acceptedSuggestions: "Listo: aplicamos las sugerencias.",
  moreDetails: "Más datos",
  phonesMore: (n: number) => `+${n}`,
  rowFallback: (row: number) => `Fila ${row}`,
  decisionFor: (row: number) => `Qué hacemos con la fila ${row}`,
  decisionForUnit: (row: number) => `Qué hacemos con el paciente de la fila ${row}`,
} as const;

/** Qué se puede hacer en la vista previa según el estado del lote. */
export type ReviewMode = "draft" | "review" | "readonly";

/**
 * - `draft`: borrador editable → todas las decisiones de `IMPORT_ALLOWED_DECISIONS`.
 * - `review`: el lote ya se está confirmando (COMMITTING): solo las filas que el tramo frenó (NEEDS_REVIEW), con
 *   NO_DNI / DISCARD / SAME_PERSON (pedido 4 de IMP-COMMIT; lo demás ya se aplicó y el server lo rechaza).
 * - `readonly`: sin permiso de escritura o lote cerrado (COMMITTED, UNDONE, DISCARDED…).
 */
export function reviewMode(status: ImportBatchSummary["status"], editable: boolean): ReviewMode {
  if (!editable) return "readonly";
  if (status === "DRAFT") return "draft";
  if (status === "COMMITTING") return "review";
  return "readonly";
}

/** Link de una pestaña/página (server-rendered). Solo el id opaco del lote: sin PHI en la URL. */
export function reviewHref(batchId: string, tab: ImportTabKey, page = 1): string {
  const qs = new URLSearchParams({ tab });
  if (page > 1) qs.set("page", String(page));
  return `/pacientes/importar/${encodeURIComponent(batchId)}?${qs.toString()}`;
}

/**
 * `YYYY-MM-DD` → `DD/MM/YYYY` por texto. `dateOfBirth` es la excepción de AGENTS §4 (día de calendario, medianoche
 * UTC): pasarlo por `Date` + `toLocale*` en el host podría correrlo un día; partir el string no depende del huso.
 */
export function formatImportDob(ymd: string | null | undefined): string | null {
  if (!ymd) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : null;
}

export function importRowName(data: Pick<NormalizedRow, "firstName" | "lastName"> | null, rowNumber: number): string {
  const name = data ? `${data.firstName} ${data.lastName}`.trim() : "";
  return name || REVIEW_COPY.rowFallback(rowNumber);
}

/** Texto de una decisión. «Es la misma persona» contra un ARCHIVADO = reactivarlo (así lo aplica el tramo). */
export function decisionLabel(decision: ImportDecision, conflict: ImportConflict | null): string {
  if (decision === "SAME_PERSON" && conflict === "ARCHIVED") return IMPORT_DECISION_COPY.REACTIVATE;
  return IMPORT_DECISION_COPY[decision];
}

const NEEDS_REVIEW_DECISIONS: readonly ImportDecision[] = ["NO_DNI", "SAME_PERSON", "DISCARD"];

/** ¿La unidad es un conflicto del ARCHIVO (se decide fila por fila)? */
export function isFileConflict(unit: Pick<ImportPreviewUnit, "kind" | "conflict">): boolean {
  return unit.kind === "CONFLICT" && (unit.conflict === "DNI_NAME_FILE" || unit.conflict === "DOB_FILE");
}

export function needsReviewRows(unit: ImportPreviewUnit): ImportPreviewRow[] {
  return unit.rows.filter((r) => r.status === "NEEDS_REVIEW");
}

/**
 * Controles de una unidad:
 * - `unit`: opciones que valen para la unidad entera (se mandan TODAS sus filas; el server igual las expande).
 * - `row(r)`: opciones por fila (conflicto del archivo: quedarse / sin DNI / descartar; unificado: «Separar»).
 * Vacío = no hay nada para decidir (solo lectura o la unidad no admite cambios).
 */
export function unitControls(
  unit: ImportPreviewUnit,
  mode: ReviewMode,
): { unit: ImportDecision[]; row: (r: ImportPreviewRow) => ImportDecision[] } {
  const none = { unit: [] as ImportDecision[], row: () => [] as ImportDecision[] };
  if (mode === "readonly") return none;
  if (mode === "review") {
    if (needsReviewRows(unit).length === 0) return none;
    // SAME_PERSON exige la ficha que frenó (el server lo rechaza sin `matchPatientId`; la ficha borrada deja NULL).
    return { unit: NEEDS_REVIEW_DECISIONS.filter((d) => d !== "SAME_PERSON" || unit.match !== null), row: () => [] };
  }
  if (unit.kind === "ERROR") return none;
  if (unit.kind === "CONFLICT") {
    const allowed = unit.conflict ? [...IMPORT_ALLOWED_DECISIONS.conflict[unit.conflict]] : [];
    if (isFileConflict(unit)) return { unit: [], row: () => allowed };
    // SAME_PERSON en NODNI_DOUBT vale contra la base (`match`) o contra otra unidad del archivo (`relatedUnitKey`).
    const unitOpts = allowed.filter(
      (d) => d !== "SAME_PERSON" || unit.match !== null || unit.relatedUnitKey !== null,
    );
    return { unit: unitOpts, row: () => [] };
  }
  const allowed = IMPORT_ALLOWED_DECISIONS.kind[unit.kind];
  const unitOpts = allowed.filter((d) => isUnitWideDecision(unit.kind, unit.conflict, d));
  const rowOpts = allowed.filter((d) => !isUnitWideDecision(unit.kind, unit.conflict, d));
  // «Separar» solo tiene sentido si la unidad no está descartada entera y tiene más de una fila.
  return {
    unit: unitOpts,
    row: () => (unit.rows.length > 1 && unitDecision(unit) !== "DISCARD" ? rowOpts : []),
  };
}

/** La decisión de la unidad entera si todas sus filas tienen la misma (null = mezcla o ninguna). */
export function unitDecision(unit: ImportPreviewUnit): ImportDecision | null {
  const first = unit.rows[0]?.decision ?? null;
  return first !== null && unit.rows.every((r) => r.decision === first) ? first : null;
}

/**
 * «Sin decidir»: un conflicto con alguna fila sin decisión (bloquea confirmar), o en COMMITTING una unidad con filas
 * NEEDS_REVIEW (frena el resto del import hasta que se decida).
 */
export function isUnitUndecided(unit: ImportPreviewUnit, mode: ReviewMode): boolean {
  if (mode === "review") return needsReviewRows(unit).length > 0;
  return unit.kind === "CONFLICT" && unit.rows.some((r) => r.decision === null && r.status === "PENDING");
}

/** Filas a mandar para una decisión de unidad (en `review`, solo las NEEDS_REVIEW: el server rechaza las demás). */
export function unitDecisionItems(
  unit: ImportPreviewUnit,
  decision: ImportDecision | null,
  mode: ReviewMode,
): ImportDecisionItem[] {
  const rows = mode === "review" ? needsReviewRows(unit) : unit.rows;
  return rows.map((r) => ({ rowNumber: r.rowNumber, decision }));
}

/**
 * Qué pasó (o va a pasar) con una fila una vez que el lote empezó a confirmarse. Mismo copy que el reporte CSV
 * (`IMPORT_RESULT_COPY`), así la pantalla y el archivo dicen lo mismo.
 */
export function rowResultLabel(row: Pick<ImportPreviewRow, "status" | "kind" | "decision">): string {
  switch (row.status) {
    case "PENDING":
      return IMPORT_RESULT_COPY.pending;
    case "NEEDS_REVIEW":
      return IMPORT_RESULT_COPY.needsReview;
    case "UNDONE":
      return IMPORT_RESULT_COPY.undone;
    case "KEPT":
      return IMPORT_RESULT_COPY.kept;
    case "SKIPPED":
      return row.kind === "ERROR" ? IMPORT_RESULT_COPY.error : IMPORT_RESULT_COPY.discarded;
    case "APPLIED":
      switch (row.decision) {
        case "NO_DNI":
          return IMPORT_RESULT_COPY.createdNoDni;
        case "SPLIT":
          return IMPORT_RESULT_COPY.createdSplit;
        case "SAME_PERSON":
          return IMPORT_RESULT_COPY.filled;
        case "REACTIVATE":
          return IMPORT_RESULT_COPY.reactivated;
        default:
          break;
      }
      if (row.kind === "FILL") return IMPORT_RESULT_COPY.filled;
      if (row.kind === "SAME") return IMPORT_RESULT_COPY.same;
      if (row.kind === "REACTIVATE") return IMPORT_RESULT_COPY.reactivated;
      if (row.kind === "MERGED") return IMPORT_RESULT_COPY.createdMerged;
      return IMPORT_RESULT_COPY.created;
  }
}

/** Tono del pill de resultado: verde lo aplicado, ámbar lo que falta revisar, gris lo que no entra. */
export function rowResultTone(row: Pick<ImportPreviewRow, "status">): "ok" | "warn" | "muted" | "pending" {
  if (row.status === "APPLIED" || row.status === "KEPT") return "ok";
  if (row.status === "NEEDS_REVIEW") return "warn";
  if (row.status === "PENDING") return "pending";
  return "muted";
}

/** Número de fila de una `unitKey` (`u<fila líder>`, sin PHI). */
export function unitKeyRow(unitKey: string): number | null {
  const n = Number(unitKey.slice(1));
  return unitKey.startsWith("u") && Number.isInteger(n) && n > 0 ? n : null;
}
