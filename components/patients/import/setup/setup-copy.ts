/**
 * BC1 · IMP-UI1: copy de la ENTRADA de «Importar pacientes» (`/pacientes/importar`): explicación, zona de subida,
 * importación en curso y paso de columnas. Lo compartido con la vista previa, el reporte y las actions (títulos,
 * errores, estados, «Consultorio común», «Completar vacíos», «Import deshecho») vive en `lib/patient-import/copy.ts` y
 * se usa desde ahí; acá solo lo que dice esta pantalla, para no tocar el módulo del integrador por textos que nadie más
 * lee.
 *
 * Reglas (brief BC1): voseo, sin jerga («lote», «staging», «mapeo» no aparecen) y NUNCA un dato del paciente
 * interpolado; solo conteos y fechas.
 */
import { IMPORT_FIELD_LABELS } from "@/lib/patient-import/copy";
import type { ImportField } from "@/lib/patient-import/types";

export const SETUP_COPY = {
  eyebrow: "Pacientes",
  back: "Volver a Pacientes",

  // Explicación corta (qué se importa y qué garantías hay) antes de pedir el archivo.
  howTitle: "Cómo funciona",
  how: [
    {
      title: "Solo pacientes",
      body: "Se importan nombre, DNI, nacimiento, sexo, teléfonos, emails y obra social. Turnos, historia clínica y cobros no.",
    },
    {
      title: "Un paciente por DNI",
      body: "Si el archivo repite un DNI, lo unificamos en un solo paciente o te preguntamos cuando no está claro.",
    },
    {
      title: "Nada se pisa",
      body: "A los pacientes que ya tenías solo les completamos los datos vacíos («Completar vacíos»).",
    },
    {
      title: "Se puede deshacer",
      body: "Durante 7 días podés deshacer la importación. Los pacientes que no se modificaron después quedan en Archivados.",
    },
  ],

  // Zona de subida.
  dropTitle: "Arrastrá el archivo acá",
  dropOr: "o",
  dropActive: "Soltalo para subirlo",
  dropLabel: "Archivo de pacientes (CSV o Excel)",
  readingName: (name: string) => `Leyendo «${name}»…`,
  readingHint: "Puede tardar unos segundos si el archivo es grande. No cierres esta pestaña.",
  nothingSaved: "Todavía no se guarda ningún paciente: primero te mostramos todo para que lo revises.",

  // Importación en curso (un consultorio tiene una sola abierta a la vez).
  openDraftTitle: "Tenés una importación en curso",
  openDraftBody:
    "Todavía no se guardó ningún paciente. Retomala para revisar y confirmar, o descartala para subir otro archivo.",
  openMappingTitle: "Falta indicar las columnas",
  openMappingBody:
    "No pudimos reconocer todas las columnas del archivo. Indicá qué dato hay en cada una y seguimos con la revisión.",
  openCommittingTitle: "Hay una importación a mitad de camino",
  openCommittingBody:
    "Se interrumpió mientras se guardaban los pacientes. Retomala para terminar: lo que ya se guardó no se duplica.",
  openUndoingTitle: "Se está deshaciendo una importación",
  openUndoingBody: "Se interrumpió mientras se deshacía. Retomala para terminar de deshacerla.",
  resume: "Retomar",
  discard: "Descartar",
  discarding: "Descartando…",
  discardConfirmCta: "Descartar",
  rows: (n: number) => (n === 1 ? "1 fila" : `${new Intl.NumberFormat("es-AR").format(n)} filas`),
  uploadedAt: (when: string) => `Subido el ${when}`,
  purgesAt: (when: string) => `Si no la retomás, se borra sola el ${when}.`,

  // Paso de columnas.
  mappingIntro:
    // CF6d (C-QF-IMP9): «Ignorar columna» = `IMPORT_COPY.mappingIgnore`; «No importar» es la decisión de una fila.
    "Elegí qué dato tiene cada columna del archivo. Nombre y Apellido son obligatorios; lo que no corresponda a ningún dato, dejalo en «Ignorar columna».",
  mappingColumn: (n: number) => `Columna ${n}`,
  mappingSamples: "Ejemplos",
  mappingRequiredMissing: (labels: string[]) => `Falta elegir: ${labels.join(" y ")}.`,
  mappingMulti: "Podés elegirlo en más de una columna.",
  mappingRequired: "obligatorio",
  mappingSave: "Guardar columnas y revisar",
  mappingSaving: "Guardando…",
  mappingReady: "Columnas listas.",
  reload: "Recargar",

  // Sin permiso (C-IMP2).
  noAccessTitle: "No podés importar pacientes",
} as const;

/**
 * Nombre visible de cada campo del archivo en el selector de columnas. Toma los de `IMPORT_FIELD_LABELS` (los mismos
 * que la vista previa y el reporte) y nombra en plural los multi-columna: «Teléfonos» se puede elegir en «Teléfono» y
 * «Celular» a la vez, y el singular hacía pensar que la segunda columna pisaba a la primera.
 */
export const MAPPING_FIELD_LABELS: Record<ImportField, string> = {
  firstName: IMPORT_FIELD_LABELS.firstName,
  lastName: IMPORT_FIELD_LABELS.lastName,
  documentId: IMPORT_FIELD_LABELS.documentId,
  dateOfBirth: IMPORT_FIELD_LABELS.dateOfBirth,
  sex: IMPORT_FIELD_LABELS.sex,
  phones: "Teléfonos",
  emails: "Emails",
  coverage: IMPORT_FIELD_LABELS.coverage,
  externalId: IMPORT_FIELD_LABELS.externalId,
};
