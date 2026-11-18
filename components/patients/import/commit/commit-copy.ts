/**
 * BC1 · IMP-UI2b: textos de la página de un lote (`/pacientes/importar/<id>`) que `lib/patient-import/copy.ts` (de
 * IMP-RPT, no de esta sesión) todavía no tiene: encabezados por estado, «Retomar», los atajos a Pacientes y los pasos
 * de asignación y obras sociales. Lo que copy.ts ya dice se importa de ahí (no se duplica): «Consultorio común»,
 * «Import deshecho», «Dejar como texto», el copy del deshacer y los errores.
 *
 * Mismo registro: voseo, sin jerga («lote», «tramo», «staging» no aparecen) y NUNCA un dato del paciente interpolado;
 * solo conteos, fechas del lote y nombres de obra social o de profesional (no son PHI).
 */
import { PATH_HINTS, pathHintText } from "@/lib/path-hints";
import type { ImportBatchStatus } from "@/lib/patient-import/types";

const COUNT = new Intl.NumberFormat("es-AR");
/** «1.234»: separador de miles AR (las importaciones son de miles de filas). */
export const fmtCount = (n: number) => COUNT.format(n);

const plural = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${fmtCount(n)} ${many}`);

/** Título de la página según el estado del lote (el h1 de `PageHeader`). */
export const COMMIT_TITLES: Record<ImportBatchStatus, string> = {
  DRAFT: "Revisá antes de importar",
  COMMITTING: "Importación a mitad",
  COMMITTED: "Importación completa",
  UNDOING: "Deshaciendo la importación",
  UNDONE: "Import deshecho",
  DISCARDED: "Importación descartada",
};

export const COMMIT_COPY = {
  eyebrow: "Pacientes · Importar",
  backToPatients: "Volver a Pacientes",
  fileMeta: (rows: number, fileName: string | null) =>
    (fileName ? `${fileName} · ` : "") + plural(rows, "fila", "filas"),
  uploadedAt: (when: string) => `Subido el ${when}`,
  draftPurge: (when: string) => `Si no la confirmás, este borrador se borra solo el ${when}.`,
  loadError: "No pudimos abrir esta importación.",
  previewError: "No pudimos cargar esta parte de la vista previa. Recargá la página.",

  // Pasos del borrador.
  stepReview: "Revisá cada caso",
  needsMappingTitle: "Falta indicar las columnas",
  needsMappingCta: "Corregir columnas",

  // Asignación (C-IMP7). Los textos largos están en IMPORT_ASSIGN_COPY.
  assignOnePractitioner: "Un profesional",
  assignPickPractitioner: "Profesional",
  assignNoPractitioners: "No hay profesionales que atiendan en el consultorio: los pacientes quedan en «Consultorio común».",
  assignSavedTo: (name: string) => `Los pacientes nuevos quedan asignados a ${name}.`,

  // Obras sociales (§B.4).
  insurersSummary: (groups: number, link: number, create: number, text: number) =>
    [
      plural(groups, "obra social en el archivo", "obras sociales en el archivo"),
      link ? `${fmtCount(link)} para vincular` : null,
      create ? `${fmtCount(create)} para crear` : null,
      text ? `${fmtCount(text)} como texto` : null,
    ]
      .filter(Boolean)
      .join(" · "),
  insurerAlsoWritten: (names: string[]) => `También escrita: ${names.map((n) => `«${n}»`).join(", ")}`,
  insurerLinkGroup: "Vincular a una de tu catálogo",
  insurerLinkTo: (name: string, active: boolean) => (active ? name : `${name} (inactiva)`),
  insurerLinkHint: "Los turnos de estos pacientes se cobran con la configuración de esa obra social.",
  // [CF5-B3] el lugar se nombra con `pathHintText` (nunca «A → B» a mano).
  insurerCreateHint: `Se crea en tu catálogo con copago $ 0: después configurá el precio en ${pathHintText(PATH_HINTS["obras-sociales"])}.`,
  insurerNoneHint: "Los pacientes quedan sin obra social (Particular).",
  showAllInsurers: (n: number) => `Ver ${plural(n, "obra social más", "obras sociales más")}`,
  showFewerInsurers: "Ver menos",

  // «Aplicar a todas» (CF6d · C-QF-IMP10). Las otras dos opciones son las de cada select (`IMPORT_INSURER_COPY.keepText`
  // / `.particular`): mismo texto arriba y en cada fila.
  // El nombre del grupo NO puede ser el de una obra social: el e2e [IMP-E2E-1] busca el select con `getByLabel(/^galeno$/i)`.
  bulkLabel: "Aplicar a todas",
  bulkSuggested: "Usar la sugerida",
  bulkConfirmTitle: "¿Aplicar a todas las obras sociales?",
  bulkConfirmBody: (mode: "suggested" | "text" | "none", groups: number, stale: number) => {
    const subject = groups === 1 ? "La obra social del archivo" : `Las ${fmtCount(groups)} obras sociales del archivo`;
    const what =
      mode === "suggested"
        ? `${groups === 1 ? "vuelve" : "vuelven"} a la opción sugerida.` +
          (stale > 0
            ? ` ${stale === 1 ? "1 apuntaba" : `${fmtCount(stale)} apuntaban`} a una obra social que ya no está en tu ` +
              `catálogo: ${stale === 1 ? "queda" : "quedan"} como texto.`
            : "")
        : `${groups === 1 ? "queda" : "quedan"} en «${mode === "text" ? "Dejar como texto" : "Particular (sin obra social)"}».`;
    return `${subject} ${what} Después podés cambiar cualquiera.`;
  },
  bulkConfirmCta: "Aplicar a todas",
  bulkDone: "Obras sociales actualizadas",
  bulkBusy: "Aplicando…",

  // Barra de confirmar.
  // CF6d · C-QF-IMP8: `notImported` = «No importar» + «Ya importados» que quedan afuera (`summary.ready`); se nombran
  // aparte («X no se importan») y nunca dentro de «nuevos». Los SAME («sin cambios») no se nombran: el resultado («Qué
  // se importó») tampoco tiene esa cifra.
  readyLine: (created: number, filled: number, reactivated: number, conflicts = 0, notImported = 0) => {
    const live = [
      created ? `${fmtCount(created)} ${created === 1 ? "nuevo" : "nuevos"}` : null,
      filled ? `${fmtCount(filled)} ${filled === 1 ? "completa" : "completan"} vacíos` : null,
      reactivated ? `${fmtCount(reactivated)} ${reactivated === 1 ? "se reactiva" : "se reactivan"}` : null,
      // ZB-5: los conflictos decididos también se importan (o no, según la decisión); sin este tramo la barra no cerraba.
      conflicts ? `${fmtCount(conflicts)} ${conflicts === 1 ? "conflicto decidido" : "conflictos decididos"}` : null,
    ].filter(Boolean);
    const skipped = notImported ? `${fmtCount(notImported)} ${notImported === 1 ? "no se importa" : "no se importan"}` : null;
    if (live.length === 0) return skipped ? `No hay pacientes para importar: ${skipped}.` : "No hay pacientes para importar.";
    return [...live, skipped].filter(Boolean).join(" · ");
  },
  readyHint: "Podés deshacerla durante 7 días.",
  confirmTitle: "¿Importar los pacientes?",
  confirmBody:
    "Se guardan en Pacientes tal como los revisaste. Los que ya estaban solo completan datos vacíos. Podés deshacer " +
    "la importación durante 7 días.",
  confirmCta: "Importar",
  seeConflicts: "Ver conflictos",
  preparing: "Preparando…",
  // ZB-5: en porcentaje. El total es en UNIDADES del lote (incluye errores y descartadas), que no coincide con ningún
  // número que el usuario vio («… de 5.486» con «5.186 nuevos» en la barra y 5.556 al final).
  commitProgress: (done: number, total: number) =>
    `Importando… ${total > 0 ? Math.min(100, Math.round((100 * done) / total)) : 100} %`,
  resumeTitle: "La importación quedó a mitad",
  resumeBody: "Retomala para terminar: lo que ya se guardó no se duplica.",
  resumeCta: "Retomar importación",
  needsReviewTitle: "Hay pacientes para revisar",
  needsReviewBody: (n: number) =>
    `${n === 1 ? "1 paciente cambió" : `${fmtCount(n)} pacientes cambiaron`} mientras importabas. Decidí qué hacer y ` +
    "después retomá la importación.",
  committedToast: "Importación completa",
  stalled: "La importación no avanza. Recargá la página y retomala.",

  // Confirmada.
  committedAt: (when: string) => `Confirmada el ${when}`,
  statCreated: "Pacientes nuevos",
  statFilled: "Completaron vacíos",
  statReactivated: "Reactivados",
  statSkipped: "Filas sin importar",
  statNoDni: "Con «Falta DNI»",
  shortcutsTitle: "Revisalos en Pacientes",
  shortcutImported: "Todos los importados",
  shortcutNoDni: "Con «Falta DNI»",
  shortcutCommon: "En «Consultorio común»",
  detailTitle: "Detalle por fila",
  seeDetail: "Ver el detalle por fila",
  // ZB-20: el h1 ya dice «Importación completa»; el panel dice qué hay adentro (paralelo a «Qué se deshizo»).
  committedPanelTitle: "Qué se importó",
  undoTitle: "Deshacer",
  // ZA-1b: con OTRO lote abierto el server rechaza el deshacer (índice único del lote abierto, ZA-1). Se dice antes del
  // clic, con el atajo a ese lote. Mismo texto que `IMPORT_UNDO_COPY.otherOpen` del server (ZF1).
  undoOtherOpen:
    "Hay otra importación abierta en el consultorio. Terminala o descartala para poder deshacer esta.",
  undoOtherOpenCta: "Ir a la importación abierta",
  undoUntil: (when: string) => `Hasta el ${when}.`,
  undoProgress: (n: number) => (n === 0 ? "Deshaciendo…" : `Deshaciendo… ${plural(n, "paciente revisado", "pacientes revisados")}`),

  // Deshaciendo / deshecha / descartada.
  undoResumeBody: "El deshacer quedó a mitad. Retomalo para terminar: los pacientes que ya se archivaron no se vuelven a procesar.",
  undoResumeCta: "Retomar el deshacer",
  // ZB-20: el título del panel era el mismo texto que el botón.
  undoResumeTitle: "El deshacer quedó a mitad",
  undoneAt: (when: string) => `Deshecha el ${when}`,
  undoneTitle: "Qué se deshizo",
  statArchived: "Archivados («Import deshecho»)",
  statKept: "Se mantuvieron",
  undoneGeneric: "Se archivaron los pacientes que creó esta importación y que no se modificaron después.",
  // ZB-6: el mismo paciente puede sumar en dos motivos (turno + «se editó», porque el auto-asignar del primer turno
  // mueve `updatedAt`); sin esta aclaración «Se mantuvieron 1» con dos motivos de 1 parecía un error de cuenta.
  keptTitle: "Los que se mantuvieron (un paciente puede tener más de un motivo)",
  keptReason: (label: string, n: number) => `${label}: ${plural(n, "paciente", "pacientes")}`,
  seeArchived: "Ver en Archivados",
  importAnother: "Importar otro archivo",
  discardedBody: "No se guardó ningún paciente.",
  reportPurged: "El reporte ya no está disponible: los datos de la importación se borraron.",
} as const;
