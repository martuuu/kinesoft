/**
 * BC1 · IMP-RPT (C-IMP, ADR-047): todo el copy de «Importar pacientes» en un solo lugar. Módulo PURO (sin "use
 * server" ni imports de servidor): lo leen la UI (IMP-UI1/UI2), las actions (errores que vuelven al cliente) y el
 * reporte CSV (`report.ts`), así la pantalla, el toast y el archivo dicen lo mismo.
 *
 * Por qué centralizado: el brief fija palabras exactas («Consultorio común», «Falta DNI», «Import deshecho»,
 * «Completar vacíos», «Obra social») y el revisor visual de Z las busca. Si cada componente escribiera la suya, la
 * vista previa diría «Completar vacíos» y el reporte «Rellenado», y el usuario no las asocia.
 *
 * Reglas del copy: rioplatense con voseo, sin jerga («lote», «staging», «matchKey» no aparecen), y NUNCA un dato del
 * paciente interpolado (nombre, DNI, contacto): los textos son genéricos o reciben solo conteos.
 *
 * Los CÓDIGOS (conflictos, avisos, motivos de «se mantuvo») son los que guardan `PatientImportRow.conflict`,
 * `.warnings` y `.keptReasons`. Los de conflicto salen de §B.5 del diseño; los de aviso, de §B.3 (IMP-NORM los
 * emite): si un productor usa un código que no está acá, `importWarningLabel` cae en un texto genérico en vez de
 * mostrar el código crudo (y el reporte nunca vuelca texto libre, ver `report.ts`).
 */
import { toARDateKey } from "@/lib/datetime-ar";
import { PATH_HINTS, pathHintText } from "@/lib/path-hints";
// Solo tipo: types.ts también importa tipos de acá; un ciclo `import type` no existe en runtime.
import type { ImportBatchStatus, ImportDecision, ImportWarningCode, NOTE_KEPT_WARNING } from "./types";

// ── Pantalla y pestañas (§B.6) ──────────────────────────────────────────────

export const IMPORT_COPY = {
  pageTitle: "Importar pacientes",
  pageIntro:
    "Subí el archivo que exportaste de tu sistema anterior (CSV o Excel). Antes de guardar nada te mostramos qué " +
    "pacientes son nuevos, cuáles ya estaban y qué hay que decidir.",
  uploadCta: "Elegir archivo",
  uploadHint: "CSV o Excel (.xlsx), hasta 4 MB y 10.000 filas.",
  uploading: "Leyendo el archivo…",
  sourceDrapp: "Detectamos un archivo exportado de drapp.",
  sourceGeneric: "Revisá qué columna corresponde a cada dato.",
  mappingTitle: "Columnas",
  // CF6d (C-QF-IMP9): era «No importar», que desde CF6d es la decisión de una FILA (`IMPORT_DECISION_COPY.DISCARD`).
  // Con el mismo texto, «No importar» en el mapeo (una columna entera) y en la revisión (un paciente) se confundían.
  mappingIgnore: "Ignorar columna",
  previewTitle: "Revisá antes de importar",
  confirmCta: "Importar pacientes",
  confirming: "Importando…",
  confirmProgress: (done: number, total: number) => `Importando… ${done} de ${total}`,
  committed: (n: number) => (n === 1 ? "Se importó 1 paciente." : `Se importaron ${n} pacientes.`),
  discardCta: "Descartar importación",
  discardConfirm: "¿Descartar esta importación? No se guardó ningún paciente todavía.",
  discarded: "Importación descartada.",
  reportCta: "Descargar reporte",
  // CF6d (C-QF-IMP9): «Posponer» = «No importar» ahora y subirlos después en otra importación; el reporte es la lista.
  reportHint:
    "El reporte lista cada fila y qué pasó con ella. Los marcados «No importar» quedan listados: los podés importar " +
    "después con otro archivo. No incluye nombres, DNI ni contactos.",
  acceptSuggestions: "Aceptar sugerencias",
  applyToAll: "Aplicar a todos",
  split: "Separar",
  pageOf: (page: number, pages: number) => `Página ${page} de ${pages}`,
  empty: "No hay filas en esta pestaña.",
} as const;

/** Pestañas de la vista previa, en el orden de §B.6. */
export const IMPORT_TABS = [
  { key: "new", label: "Nuevos" },
  { key: "merged", label: "Unificados" },
  { key: "fill", label: "Completar vacíos" },
  // CF6d (C-QF-IMP2): los FILL/SAME con PREV_IMPORTED salen de «Completar vacíos» y van acá.
  { key: "imported", label: "Ya importados" },
  { key: "reactivate", label: "Reactivar" },
  { key: "conflicts", label: "Conflictos" },
  { key: "errors", label: "Errores y advertencias" },
] as const;
export type ImportTabKey = (typeof IMPORT_TABS)[number]["key"];

export const IMPORT_TAB_HINTS: Record<ImportTabKey, string> = {
  new: "Pacientes que no estaban en el consultorio. Se crean tal cual.",
  merged:
    "Filas del archivo que son la misma persona (mismo DNI y nombre compatible). Se crea un solo paciente con los " +
    "teléfonos, emails y coberturas sumados. Si no son la misma persona, tocá «Separar».",
  fill:
    "Pacientes que ya estaban. Nunca pisamos lo que cargaste: solo completamos los datos vacíos, campo por campo.",
  imported:
    "Pacientes que ya entraron con una importación anterior. No se importan de nuevo: si querés completar sus datos " +
    "vacíos, elegí «Completar vacíos».",
  reactivate: "Pacientes de una importación deshecha. Se vuelven a activar en vez de duplicarse.",
  conflicts: "Casos que tenés que decidir vos. Mientras haya alguno sin decidir no se puede importar.",
  errors: "Filas que no se pueden importar y avisos de formato (el dato se guarda igual, revisalo después).",
};

// ── «Ya importados» (CF6d, C-QF-IMP1/IMP2) ──────────────────────────────────

/** `dd/mm/aaaa` en hora de Argentina (en Vercel el host es UTC: a la noche AR, la fecha UTC ya es la del día siguiente). */
function arDateDmy(iso: string): string {
  const [y, m, d] = toARDateKey(iso).split("-");
  return `${d}/${m}/${y}`;
}

export const IMPORT_PREV_IMPORTED_COPY = {
  /**
   * Banner del borrador (C-QF-IMP2, literal): `units` = `summary.prevImported.units`, la fecha =
   * `summary.prevImported.lastCommittedAtIso` (la importación anterior más reciente). Singular gramatical para 1.
   */
  banner: (units: number, lastCommittedAtIso: string) =>
    units === 1
      ? `1 paciente de este archivo ya se importó (el ${arDateDmy(lastCommittedAtIso)}). No se importa de nuevo salvo que elijas «Completar vacíos».`
      : `${units} pacientes de este archivo ya se importaron (el ${arDateDmy(lastCommittedAtIso)}). No se importan de nuevo salvo que elijas «Completar vacíos».`,
} as const;

// ── «No importar» (CF6d, C-QF-IMP9) ─────────────────────────────────────────

/**
 * La decisión DISCARD de una fila o unidad. Antes era «Descartar», escondida en cada fila; Martin pidió «No importar» /
 * «Posponer» (18-nov) y ya existía: se renombra para que se encuentre. La acción en sí es `IMPORT_DECISION_COPY.DISCARD`.
 */
export const IMPORT_DISCARD_COPY = {
  /** Pastilla de una fila/unidad marcada. */
  pill: "No se importa",
  /** Vuelta atrás (manda `null`). */
  undo: "Volver a incluir",
  /** Vuelta atrás en «Ya importados»: el null deja la unidad como FILL/SAME, o sea «Completar vacíos». */
  undoPrevImported: "Completar vacíos",
} as const;

// ── Nota de la fila (CF6d, C-QF-IMP5; la usa la revisión, QF-UR) ────────────

export const IMPORT_ROW_NOTE_COPY = {
  /** La ficha de la base ya tiene «Nota del consultorio»: el commit no la pisa (COALESCE) y la fila suma NOTE_KEPT. */
  matchHasNote: "Ya tiene una nota del consultorio: la tuya no la reemplaza",
  /** Una fila ERROR no se importa: no admite nota (C-QF-IMP3). */
  errorRow: "Esa fila no se importa",
} as const;

// ── Asignación (C-IMP7) ─────────────────────────────────────────────────────

export const IMPORT_ASSIGN_COPY = {
  title: "¿De quién son estos pacientes?",
  common: "Consultorio común",
  // CZ-HCU (R-W0-3, decisión de Martin del 15-nov: se mantiene la asignación al primer turno). Literal del brief de CZ
  // §35.4 (d): dice dónde quedan, qué pasa solo y qué hacer si ya se sabe de quién son (el selector ya existe).
  commonHint:
    "Quedan en «Consultorio común», sin profesional. Cuando cada paciente saque su primer turno, queda asignado al " +
    "profesional de ese turno. Si ya sabés de quién son, elegí «Un profesional».",
  /**
   * CZ-HCU: el panel «Importado» (`batch-panels.tsx`) reusaba `commonHint`, que ahora ofrece «elegí «Un profesional»»:
   * después de importar ya no hay selector. Este es el mismo dato en pasado, sin la acción (handoff al integrador).
   */
  commonSaved:
    "Los pacientes nuevos quedaron en «Consultorio común», sin profesional. Cuando cada paciente saque su primer " +
    "turno, queda asignado al profesional de ese turno.",
  practitionerHint: "Todos los pacientes nuevos quedan asignados a este profesional.",
  existingUntouched: "A los pacientes que ya estaban no les cambiamos la asignación.",
} as const;

// ── Obras sociales (§B.4) ───────────────────────────────────────────────────

export const IMPORT_INSURER_COPY = {
  title: "Obras sociales",
  intro: "Decidí qué hacer con cada obra social del archivo.",
  link: "Vincular",
  // ZB-1 (ZF1): corto, para que el select muestre A QUÉ obra se vincula (la opción se cortaba en «…vinculada a Swis…»);
  // el grupo y el hint ya dicen que se crea en tu catálogo.
  createLinked: (payerName: string) => `Crear vinculada a ${payerName}`,
  create: "Crear en tu catálogo",
  keepText: "Dejar como texto",
  keepTextHint: "Se guarda el nombre en la cobertura, pero los turnos se cobran como Particular.",
  particular: "Particular (sin obra social)",
  // [CF5-B3] el lugar se nombra con `pathHintText` (nunca «A → B» a mano): la UI lo puede volver link con PathHintLink.
  createdCopagoZero: `La obra social se creó con copago $ 0: configurá el precio en ${pathHintText(PATH_HINTS["obras-sociales"])}.`,
  secondCoverageListed: "El archivo trae más de una cobertura: se guarda la primera y las demás quedan listadas.",
  rows: (n: number) => (n === 1 ? "1 paciente" : `${n} pacientes`),
} as const;

// ── Conflictos (§B.5, C-IMP4) ───────────────────────────────────────────────

// Mismos códigos que `ImportConflict` de `types.ts` (IMP-MAP). No se importa el tipo para que este módulo no dependa
// del orden de las sesiones; el test [IMP-RPT4] fija que cada código tenga texto.
export const IMPORT_CONFLICT_CODES = ["DNI_NAME_FILE", "DOB_FILE", "DNI_NAME_DB", "ARCHIVED", "NODNI_DOUBT"] as const;
export type ImportConflictCode = (typeof IMPORT_CONFLICT_CODES)[number];

export const IMPORT_CONFLICT_COPY: Record<ImportConflictCode, { title: string; hint: string }> = {
  DNI_NAME_FILE: {
    title: "Mismo DNI, otra persona",
    hint:
      "El archivo trae varias filas con el mismo DNI y nombres que no coinciden. Elegí con cuál quedarte; las demás " +
      "se pueden crear sin DNI o descartar.",
  },
  DOB_FILE: {
    title: "Mismo DNI, otra fecha de nacimiento",
    hint:
      "El archivo trae varias filas con el mismo DNI y nombre, pero con fechas de nacimiento distintas. Elegí con " +
      "cuál quedarte; las demás se pueden crear sin DNI o descartar.",
  },
  DNI_NAME_DB: {
    title: "El DNI ya es de otro paciente",
    hint: "En el consultorio ya hay un paciente con ese DNI y otro nombre. Revisá cuál es el correcto.",
  },
  ARCHIVED: {
    title: "Paciente archivado",
    hint: "Ese DNI es de un paciente que archivaste. No creamos un duplicado: podés reactivarlo y completar vacíos.",
  },
  NODNI_DOUBT: {
    title: "¿Es la misma persona?",
    hint:
      "No tiene DNI y se parece a otro paciente (nombre y algún dato en común). Decidí si es la misma persona o " +
      "alguien distinto.",
  },
};

// `IMPORT_DECISIONS` / `ImportDecision` viven en types.ts (= CHECK de M30, una sola fuente): acá solo el copy, y el
// `Record` hace que una decisión nueva sin texto rompa tsc.
export const IMPORT_DECISION_COPY: Record<ImportDecision, string> = {
  KEEP: "Quedarme con este",
  NO_DNI: "Crear sin DNI",
  // CF6d (C-QF-IMP9): era «Descartar». «No importar» = «Posponer»: la fila queda listada en el reporte y se importa
  // después con otro archivo. Tiene que ser distinto de `IMPORT_COPY.mappingIgnore` («Ignorar columna»).
  DISCARD: "No importar",
  SAME_PERSON: "Es la misma persona",
  REACTIVATE: "Reactivar y completar vacíos",
  CREATE: "Es otra persona: crear",
  SPLIT: "Separar",
};

export const IMPORT_CONFLICT_PENDING = (n: number) =>
  n === 1 ? "Falta decidir 1 conflicto." : `Faltan decidir ${n} conflictos.`;

// ── Campos (vista «Completar vacíos» y columna del reporte) ─────────────────

/**
 * Nombre visible de cada campo que el import puede completar. Es también la LISTA BLANCA del reporte: un nombre de
 * campo que no esté acá no se escribe en el CSV (ver `report.ts`), así un productor que meta un valor en `fillFields`
 * por error no filtra PHI al archivo.
 */
export const IMPORT_FIELD_LABELS = {
  firstName: "Nombre",
  lastName: "Apellido",
  documentId: "DNI",
  dateOfBirth: "Fecha de nacimiento",
  sex: "Sexo",
  phone: "Teléfono",
  email: "Email",
  otherPhones: "Otros teléfonos",
  otherEmails: "Otros emails",
  coverage: "Obra social",
  memberId: "N.º de afiliado",
  planName: "Plan de la obra social",
  externalId: "Id del sistema anterior",
} as const;
export type ImportFieldKey = keyof typeof IMPORT_FIELD_LABELS;

export function importFieldLabel(field: string): string | null {
  return Object.prototype.hasOwnProperty.call(IMPORT_FIELD_LABELS, field)
    ? IMPORT_FIELD_LABELS[field as ImportFieldKey]
    : null;
}

export const IMPORT_FILL_COPY = {
  emptyToNew: "vacío → nuevo",
  neverOverwrite: "Nunca pisamos un dato cargado.",
  otherContactNote: "El teléfono o email distinto se agrega en «Otros».",
} as const;

// ── Marcas en la lista de pacientes ─────────────────────────────────────────

// REP-PERF-2 (ZF1): viven en `./badges` para que las islas de `/pacientes` no arrastren este módulo entero al bundle.
export { IMPORT_BADGES } from "./badges";

// ── Avisos de normalización (§B.3; códigos que emite IMP-NORM) ──────────────

// Claves = `ImportWarningCode` de `types.ts` (que re-exporta `ImportWarning` de normalize.ts + los de lectura y
// unificación) + los dos que va a escribir IMP-COMMIT. Tipado con la unión para que un aviso nuevo sin texto rompa
// `tsc` (REV-W1 cerró IMP-RPT-1: los sinónimos DNI_CUIT/DNI_ALNUM/DNI_ODD_LENGTH/PHONE_RAW/SEX_UNKNOWN no los emitía
// nadie y se podaron).
// CF6d: + NOTE_KEPT (lo escribe el commit, C-QF-IMP5). PREV_IMPORTED ya entra por `ImportWarningCode` (lo emite la subida).
export type ImportWarningCopyKey =
  | ImportWarningCode
  | "NO_DNI"
  | "NEEDS_REVIEW_DUP_DNI"
  | "NEEDS_REVIEW_CHANGED"
  | typeof NOTE_KEPT_WARNING;
export const IMPORT_WARNING_COPY: Record<ImportWarningCopyKey, string> = {
  DNI_FROM_CUIT: "El documento parecía un CUIT: guardamos el DNI del medio.",
  DNI_UNUSUAL: "El DNI tiene un largo poco común: revisalo.",
  DNI_ALPHANUMERIC: "El documento tiene letras: revisalo.",
  DNI_TOO_SHORT: "El documento es muy corto: se importa sin DNI.",
  PHONE_NOT_MOBILE: "El teléfono no parece un celular: se guardó tal cual.",
  PHONE_INVALID: "Había un teléfono demasiado corto y no se importó.",
  EMAIL_INVALID: "Había un email inválido y no se importó.",
  DOB_INVALID: "La fecha de nacimiento no es válida y no se importó.",
  DOB_OUT_OF_RANGE: "La fecha de nacimiento está fuera de rango y no se importó.",
  CONTACTS_OVERFLOW: "Había más de 5 teléfonos o emails extra: se guardaron los primeros 5.",
  COVERAGE_EXTRA: "El archivo trae más de una cobertura: se guardó la primera.",
  CELL_TRUNCATED: "Una celda tenía más de 500 caracteres y se cortó.",
  ROW_EXTRA_CELLS: "La fila tenía más columnas que el encabezado: las de más se ignoraron.",
  // IMP-CLS-1: el ERROR también sale si falta SOLO el nombre o SOLO el apellido (`Patient` exige los dos).
  NAME_MISSING: "Falta el nombre o el apellido: la fila no se puede importar.",
  NO_DNI: "Falta DNI",
  NEEDS_REVIEW_DUP_DNI: "Mientras importabas, alguien cargó un paciente con el mismo DNI: revisalo.",
  // IMP-COMMIT (W2): la ficha de la vista previa se borró, se archivó a mano o cambió de nombre antes del tramo.
  NEEDS_REVIEW_CHANGED: "El paciente cambió mientras importabas: revisalo.",
  // CF6d (C-QF-IMP9, literales).
  PREV_IMPORTED: "Ya se importó en una importación anterior.",
  NOTE_KEPT: "La ficha ya tenía una nota del consultorio: no la cambiamos.",
};

const WARNING_FALLBACK = "Revisá el formato de esta fila.";

/** Texto de un aviso; un código desconocido NUNCA se muestra crudo (podría ser cualquier cosa). */
export function importWarningLabel(code: string): string {
  return Object.prototype.hasOwnProperty.call(IMPORT_WARNING_COPY, code)
    ? IMPORT_WARNING_COPY[code as ImportWarningCopyKey]
    : WARNING_FALLBACK;
}

// ── Resultados por fila (reporte y resumen final) ───────────────────────────

export const IMPORT_RESULT_COPY = {
  created: "Creado",
  createdMerged: "Creado (unificado)",
  createdNoDni: "Creado sin DNI",
  createdSplit: "Creado (separado)",
  filled: "Completó vacíos",
  same: "Ya estaba, sin cambios",
  reactivated: "Reactivado",
  // CF6d (C-QF-IMP9, literal): resultado de una fila con DISCARD (marcada a mano o propuesta por «Ya importado»).
  discarded: "Marcado «No importar»",
  error: "No se importó",
  pending: "Pendiente",
  needsReview: "Para revisar",
  undone: "Import deshecho",
  kept: "Se mantuvo al deshacer",
} as const;

// ── Deshacer (C-IMP6, §B.8) ─────────────────────────────────────────────────

export const IMPORT_UNDO_COPY = {
  cta: "Deshacer importación",
  confirmTitle: "¿Deshacer la importación?",
  confirmBody:
    // DEC-MIN (decisión 5, 13-nov): el criterio de §B.8 no cambia, pero en lo visible se dice «modificado», no «tocado».
    "Se archivan los pacientes que creó esta importación y que no se modificaron después (quedan en Archivados con " +
    "el motivo «Import deshecho» y se pueden restaurar). Los modificados (con turnos, historia clínica, archivos u " +
    // CF6d (C-QF-IMP6): la «Nota del consultorio» que el import puso en una ficha que ya estaba tampoco se revierte.
    "otros cambios) se mantienen. Los datos y las notas del consultorio que se completaron en pacientes que ya " +
    "estaban no se revierten.",
  confirmCta: "Deshacer",
  undoing: "Deshaciendo…",
  done: (archived: number, kept: number) =>
    `Import deshecho: se archivaron ${archived} ${archived === 1 ? "paciente" : "pacientes"}` +
    (kept > 0 ? ` y se ${kept === 1 ? "mantuvo 1" : `mantuvieron ${kept}`} (ver motivos).` : "."),
  windowLeft: (days: number) =>
    days <= 1 ? "Podés deshacerla hasta mañana." : `Podés deshacerla durante ${days} días más.`,
  windowExpired: "Pasaron los 7 días: esta importación ya no se puede deshacer.",
  notCommitted: "Esta importación no se completó, así que no hay nada que deshacer.",
  alreadyUndone: "Esta importación ya se deshizo.",
  purged: "Los datos de esta importación ya se borraron: no se puede deshacer.",
  // ZA-1: el único parcial «un lote abierto por consultorio» no deja pasar este lote a UNDOING. Mismo texto que
  // `COMMIT_COPY.undoOtherOpen` de la UI (ZA-1b), que lo dice antes del clic.
  otherOpen: "Hay otra importación abierta en el consultorio. Terminala o descartala para poder deshacer esta.",
  fillsNotReverted: "Los «Completar vacíos» no se revierten; quedan listados en el reporte.",
  reimportReactivates:
    "Si volvés a importar el mismo archivo, estos pacientes se reactivan en vez de duplicarse.",
  dniBlocksManual:
    // INT-W2-H1: desde M35 el DNI único es parcial de vivos, así que un archivado ya no bloquea el alta manual.
    "Un paciente con «Import deshecho» queda en Archivados: para recuperarlo, restauralo desde ahí (si lo cargás a mano, se crea otro).",
} as const;

/** Motivos por los que un paciente se mantuvo al deshacer (códigos de `PatientImportRow.keptReasons`). */
export const IMPORT_KEPT_REASON_COPY: Record<string, string> = {
  not_created: "Ya estaba antes de la importación",
  archived: "Ya estaba archivado",
  booking: "Tiene turnos",
  clinical_note: "Tiene fichas en la historia clínica", // [FC-3h] «ficha», no «evolución»
  patient_file: "Tiene archivos",
  patient_document: "Tiene fichas compartidas",
  online_charge: "Tiene cobros online",
  treatment_program: "Tiene planes de tratamiento",
  eva_score: "Tiene registros de dolor (EVA)",
  patient_share: "Se compartió con otro profesional",
  patient_change_request: "Tiene pedidos de cambio del portal",
  whatsapp_message: "Tiene mensajes de WhatsApp",
  emergency_contact: "Tiene contacto de emergencia",
  patient_exercise_share: "Tiene ejercicios compartidos",
  clinical_case: "Tiene un caso de diagnóstico", // IMP-UNDO-2
  portal_link_request: "Pidió vincularse desde el portal", // IMP-UNDO-2
  clinical_access_grant: "Tiene historia clínica compartida", // BC2 (W0-REV-2)
  clinical_summary: "Tiene diagnóstico o notas cargadas", // BC2 (W0-REV-2)
  portal_account: "Tiene cuenta en el portal",
  edited: "Se modificó después de importarlo", // DEC-MIN (decisión 5): «modificado», no «tocado»/«editado»
  coverage_changed: "Se modificó su obra social",
};

export function importKeptReasonLabel(code: string): string {
  return Object.prototype.hasOwnProperty.call(IMPORT_KEPT_REASON_COPY, code)
    ? IMPORT_KEPT_REASON_COPY[code]
    : "Se mantuvo por otro motivo";
}

// ── Errores (subida, decisiones, confirmar) ─────────────────────────────────

export const IMPORT_ERROR_COPY = {
  forbidden: "Solo el titular o un co-titular pueden importar pacientes.",
  support: "Soporte no puede importar pacientes.",
  fileTooBig: "El archivo pesa más de 4 MB. Partilo en dos y subilos por separado.",
  tooManyRows: "El archivo tiene más de 10.000 filas. Partilo en dos y subilos por separado.",
  tooManyColumns: "El archivo tiene más de 40 columnas. Sacá las que no uses y volvé a subirlo.",
  cellTooLong: "Hay una celda con más de 500 caracteres. Revisá el archivo y volvé a subirlo.",
  emptyFile: "El archivo no tiene pacientes.",
  unreadable: "No pudimos leer el archivo. Subí un CSV o un Excel (.xlsx).",
  noNameColumn: "No encontramos la columna del nombre. Indicá cuál es en «Columnas».",
  openBatch: "Ya hay una importación abierta en el consultorio. Terminala o descartala antes de empezar otra.",
  rateLimited: "Hiciste muchos intentos seguidos. Esperá unos minutos y probá de nuevo.",
  stale: "Alguien más cambió esta importación. Recargá la página para ver lo último.",
  closed: "Esta importación ya se cerró.",
  conflictsPending: "Todavía hay conflictos sin decidir.",
  practitionerUnavailable: "El profesional elegido ya no atiende en el consultorio. Elegí otro o «Consultorio común».",
  // BC4 (M35, C-IMP1 enmendado): un archivado ya no ocupa el DNI (únicos parciales de vivos).
  dniTaken: "Ya existe un paciente con ese DNI en este consultorio.",
  generic: "No pudimos completar la importación. Probá de nuevo; lo que ya se guardó no se duplica.",
} as const;

// ── Estado del lote ─────────────────────────────────────────────────────────

export const IMPORT_BATCH_STATUS_COPY: Record<ImportBatchStatus, string> = {
  DRAFT: "Borrador",
  COMMITTING: "Importando",
  COMMITTED: "Importada",
  UNDOING: "Deshaciendo",
  UNDONE: "Import deshecho",
  DISCARDED: "Descartada",
};
