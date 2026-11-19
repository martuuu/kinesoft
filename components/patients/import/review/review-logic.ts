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
import {
  IMPORT_DECISION_COPY,
  IMPORT_DISCARD_COPY,
  IMPORT_RESULT_COPY,
  type ImportTabKey,
} from "@/lib/patient-import/copy";
import { PREV_IMPORTED_WARNING, type ImportConflict, type ImportDecision, type NormalizedRow } from "@/lib/patient-import/types";
import { OFFICE_NOTE_MAX_CHARS, OFFICE_NOTE_RAW_MAX, normalizeOfficeNote } from "@/lib/patient-office-note-logic";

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
  // CF6d (C-QF-IMP9, QF-K-H2): eran «Descartado» / «Incluir de nuevo». Una sola fuente con el resto del import.
  discarded: IMPORT_DISCARD_COPY.pill,
  include: IMPORT_DISCARD_COPY.undo,
  /** En «Ya importados» la vuelta atrás de «No importar» deja la unidad como FILL/SAME: eso es «Completar vacíos». */
  includePrevImported: IMPORT_DISCARD_COPY.undoPrevImported,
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
  // CF6d (C-QF-IMP3 desde la UI): nota por paciente. «Con nota» = el mismo rótulo que la columna del reporte (C-QF-IMP7).
  noteButton: "Nota",
  noteAria: (row: number) => `Nota del paciente de la fila ${row}`,
  hasNote: "Con nota",
  noteFor: (row: number) => `Paciente de la fila ${row} del archivo. Al importar, la nota queda en su ficha.`,
  // CF6d Z (ZB-1, W3-REV-9): el commit no escribe las filas en «No importar»; una nota ahí se perdía sin aviso. No se
  // esconde el botón (puede querer anotar y después incluirlo): sin la promesa y con el aviso.
  noteForDiscarded: (row: number) => `Paciente de la fila ${row} del archivo.`,
  noteDiscarded: "Este paciente está en «No importar»: la nota llega a su ficha solo si lo volvés a incluir.",
  noteDiscardedPrev: "Este paciente ya se importó antes: la nota llega a su ficha solo si elegís «Completar vacíos».",
  noteSave: "Guardar",
  noteCancel: "Cancelar",
  // ZB-2 (W3-REV-8): sin punto, la convención de los toasts de `useSaveAction` y la del perfil (`office-note.tsx`).
  noteSaved: "Nota guardada",
  noteCleared: "Nota borrada",
  // ZB-2: el mismo aviso de cambios sin guardar que el Drawer de la nota del perfil (`OFFICE_NOTE_UI_COPY.dirty`; no se
  // importa de ahí para no traer el módulo del perfil a la revisión del import).
  noteDirty: "Tenés cambios en la nota sin guardar. Si cerrás, se pierden.",
} as const;

// ── CF6d · «Ya importados», «No importar» y la nota de la fila ─────────────

/**
 * ¿La unidad ya entró con un lote confirmado anterior (C-QF-IMP1)? La subida deja `PREV_IMPORTED` en la líder y
 * `data.prevImport`; se miran los dos porque `prevImport` falta en lotes subidos antes de CF6d y en DTO armados a mano.
 */
export function isPrevImportedUnit(unit: Pick<ImportPreviewUnit, "rows" | "prevImport">): boolean {
  if (unit.prevImport) return true;
  const lead = unit.rows.find((r) => r.isLead) ?? unit.rows[0];
  return lead?.warnings.includes(PREV_IMPORTED_WARNING) ?? false;
}

/** La vuelta atrás de «No importar»: «Completar vacíos» en un ya importado, «Volver a incluir» en el resto. */
export function discardUndoLabel(unit: Pick<ImportPreviewUnit, "rows" | "prevImport">): string {
  return isPrevImportedUnit(unit) ? REVIEW_COPY.includePrevImported : REVIEW_COPY.include;
}

/**
 * Lo que manda un interruptor de una sola decisión. La vuelta atrás manda `null` en TODAS las filas en juego: en un
 * unificado o en un «ya importado» (DISCARD precargado en cada fila, QF-STG) mandar solo la líder dejaría el resto
 * sin importar; con `null` en todas, la unidad vuelve a FILL/SAME («Completar vacíos», C-QF-IMP2).
 */
export function toggleItems(rowNumbers: readonly number[], decision: ImportDecision, active: boolean): ImportDecisionItem[] {
  return rowNumbers.map((rowNumber) => ({ rowNumber, decision: active ? null : decision }));
}

/** Fila líder de la unidad (la que lleva la decisión de unidad y la nota del paciente). */
export function unitLeadRow(unit: Pick<ImportPreviewUnit, "rows" | "leadRowNumber">): number | null {
  return unit.rows.find((r) => r.isLead)?.rowNumber ?? unit.rows[0]?.rowNumber ?? unit.leadRowNumber ?? null;
}

/**
 * ¿Esta fila lleva el botón «Nota»? Una nota por PACIENTE que se va a crear o completar (C-QF-IMP5: nota de cada
 * paciente = la primera no nula de sus filas): la líder de la unidad, cada fila separada (SPLIT crea otra ficha) y cada
 * fila de un conflicto del archivo (cada una es su propia persona). Nunca en ERROR (el server lo rechaza: «Esa fila no
 * se importa») y solo en borrador (confirmando, `setImportRowNote` responde `closed`). Una fila que YA trae nota también
 * (p. ej. la separaron, le pusieron nota y la volvieron a unificar): si no, esa nota quedaría sin forma de borrarse.
 */
export function canNoteRow(unit: ImportPreviewUnit, row: ImportPreviewRow, mode: ReviewMode): boolean {
  if (mode !== "draft") return false;
  if (unit.kind === "ERROR" || row.kind === "ERROR") return false;
  return (
    row.rowNumber === unitLeadRow(unit) ||
    row.decision === "SPLIT" ||
    isFileConflict(unit) ||
    (row.note ?? null) !== null
  );
}

/** Decisiones con las que la fila termina en una ficha NUEVA: la nota de la ficha de la base no le aplica. */
const CREATES_NEW: readonly (ImportDecision | null)[] = ["SPLIT", "NO_DNI", "CREATE"];

/**
 * ¿La nota de esta fila choca con la «Nota del consultorio» que la ficha ya tiene? El commit hace
 * `COALESCE("officeNote", nota)` (C-QF-IMP5): la de la ficha queda y la fila suma `NOTE_KEPT`. Solo el booleano
 * `match.hasOfficeNote` (C-QF-NOTE8): el texto de la ficha nunca llega al import.
 */
export function rowNoteMatchWarning(unit: Pick<ImportPreviewUnit, "match" | "kind" | "conflict">, row: Pick<ImportPreviewRow, "decision">): boolean {
  if (unit.match?.hasOfficeNote !== true) return false;
  if (isFileConflict(unit)) return false;
  return !CREATES_NEW.includes(row.decision);
}

/** `2000` → `2.000` (sin `toLocale*`: no depende del locale del host). */
function thousands(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

/**
 * Contador del Drawer de la nota: mide el texto NORMALIZADO (`normalizeOfficeNote`, la misma función del server) en
 * code points, así «2.000» es lo mismo que el CHECK de M40. Un CRLF de una planilla o espacios de más no cuentan. Más
 * de 2.000 (o un texto crudo de más de 4.000, que el zod del server rechazaría con «Datos inválidos», W2-REV-7) = `over`.
 */
export function rowNoteCounter(raw: string): { count: number; over: boolean; label: string } {
  const n = normalizeOfficeNote(raw);
  const count = n.ok ? [...(n.note ?? "")].length : [...raw.trim()].length;
  const over = !n.ok || raw.length > OFFICE_NOTE_RAW_MAX;
  return { count, over, label: `${thousands(count)} / ${thousands(OFFICE_NOTE_MAX_CHARS)}` };
}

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
