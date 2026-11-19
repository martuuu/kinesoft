/**
 * BC1 · IMP-UI1: lógica PURA de la entrada de «Importar pacientes» (chequeo previo del archivo y estado del paso de
 * columnas). Fuera de los componentes para testearla sin React (AGENTS §3) y para que la vista previa (IMP-UI2) pueda
 * reusar el mismo paso de columnas si «El mapeo se puede cambiar» llega allá.
 *
 * Nada de acá reemplaza al server: `createPatientImport` vuelve a chequear tamaño y formato y `setImportMapping` vuelve
 * a validar el mapeo con `validateMapping`. Es para que el error se vea en el acto, sin gastar uno de los 6 intentos
 * por hora de la subida en un `.pdf` o un archivo de 10 MB.
 */
import { IMPORT_ERROR_COPY } from "@/lib/patient-import/copy";
import { validateMapping } from "@/lib/patient-import/columns";
import {
  IMPORT_FIELDS,
  IMPORT_LIMITS,
  MULTI_COLUMN_FIELDS,
  type ImportField,
  type Mapping,
  type MappingError,
} from "@/lib/patient-import/types";
import { MAPPING_FIELD_LABELS, SETUP_COPY } from "./setup-copy";

// ── Archivo ─────────────────────────────────────────────────────────────────

/** Lo que acepta el `<input type="file">` (el server decide igual por el contenido, no por la extensión). */
export const IMPORT_FILE_ACCEPT =
  ".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const IMPORT_EXTENSIONS = [".csv", ".xlsx"] as const;

/**
 * Chequeo previo del archivo elegido. `null` = se puede subir. Mismo copy que el server (`IMPORT_ERROR_COPY`), así el
 * mensaje no cambia según quién lo detecte. Un `.xls` viejo cae en «Subí un CSV o un Excel (.xlsx)»: ExcelJS no lo lee.
 */
export function precheckImportFile(file: { name: string; size: number } | null | undefined): string | null {
  if (!file || file.size === 0) return IMPORT_ERROR_COPY.emptyFile;
  const name = file.name.trim().toLowerCase();
  if (!IMPORT_EXTENSIONS.some((ext) => name.endsWith(ext))) return IMPORT_ERROR_COPY.unreadable;
  if (file.size > IMPORT_LIMITS.maxBytes) return IMPORT_ERROR_COPY.fileTooBig;
  return null;
}

/** «1,2 MB» / «840 KB»: el tamaño del archivo que se está leyendo, con coma decimal. */
export function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${new Intl.NumberFormat("es-AR", { maximumFractionDigits: 1 }).format(bytes / (1024 * 1024))} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

// ── Columnas ────────────────────────────────────────────────────────────────

/** Valor del `<select>` para «Ignorar columna» (los campos usan su clave; ninguna es vacía). */
export const IGNORE_VALUE = "";

export const REQUIRED_FIELDS: readonly ImportField[] = ["firstName", "lastName"];

export type MappingOption = { value: string; label: string };

/** Opciones del selector: «Ignorar columna» primero y después los campos en el orden de `IMPORT_FIELDS`. */
export function mappingOptions(ignoreLabel: string): MappingOption[] {
  return [
    { value: IGNORE_VALUE, label: ignoreLabel },
    ...IMPORT_FIELDS.map((f) => ({
      value: f,
      label: REQUIRED_FIELDS.includes(f)
        ? `${MAPPING_FIELD_LABELS[f]} (${SETUP_COPY.mappingRequired})`
        : MAPPING_FIELD_LABELS[f],
    })),
  ];
}

/** Lo que eligió el usuario en un `<select>` → campo del mapeo (cualquier valor desconocido = «Ignorar columna»). */
export function fieldFromSelect(value: string): ImportField | null {
  return (IMPORT_FIELDS as readonly string[]).includes(value) ? (value as ImportField) : null;
}

export type MappingState = {
  /** Errores de todo el mapeo (los de `validateMapping`, que es lo que corre el server). */
  errors: MappingError[];
  /** Mensaje por columna (campo repetido); las columnas sin problema no están. */
  columnErrors: Map<number, string>;
  /** Obligatorios que faltan, con su nombre visible («Nombre», «Apellido»). */
  missingRequired: string[];
  /** Se puede guardar: ningún error. */
  ready: boolean;
};

/**
 * Estado del paso de columnas para el mapeo actual. Corre el MISMO `validateMapping` que el server (no una copia de
 * sus reglas): si el server cambia una regla, el botón se habilita o no igual que lo que va a aceptar.
 */
export function mappingState(mapping: Mapping): MappingState {
  const errors = validateMapping(mapping);
  const columnErrors = new Map<number, string>();
  const missingRequired: string[] = [];
  for (const e of errors) {
    if (e.code === "MISSING_FIRST_NAME" || e.code === "MISSING_LAST_NAME") {
      missingRequired.push(MAPPING_FIELD_LABELS[e.field ?? (e.code === "MISSING_FIRST_NAME" ? "firstName" : "lastName")]);
      continue;
    }
    for (const col of e.columns ?? []) if (!columnErrors.has(col)) columnErrors.set(col, e.message);
  }
  return { errors, columnErrors, missingRequired, ready: errors.length === 0 };
}

/** Pista bajo el selector de un campo que admite varias columnas («Teléfonos», «Emails», «Obra social»). */
export function isMultiColumnField(field: ImportField | null): boolean {
  return field !== null && MULTI_COLUMN_FIELDS.includes(field);
}

/** Nombre visible de una columna: su encabezado o «Columna N» si vino vacío. */
export function columnTitle(header: string, index: number): string {
  const h = header.trim();
  return h === "" ? SETUP_COPY.mappingColumn(index + 1) : h;
}

/**
 * Ejemplos de una columna para ayudar a elegir (hasta 3, no vacíos, cortados a 40 caracteres). Hoy el resumen del lote
 * no los trae (hallazgo IMP-UI1-1): el paso funciona sin ellos y los muestra cuando lleguen. Es lo mínimo de PHI que
 * hace falta para reconocer una columna «Col3» de una planilla genérica; no se loguea ni va a la URL.
 */
export function columnSamples(samples: readonly (readonly string[])[] | null | undefined, index: number): string[] {
  const col = samples?.[index] ?? [];
  return col
    .map((s) => s.trim())
    .filter((s) => s !== "")
    .slice(0, 3)
    .map((s) => (s.length > 40 ? `${s.slice(0, 39)}…` : s));
}
