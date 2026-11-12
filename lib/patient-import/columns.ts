/**
 * Mapeo de columnas de «Importar pacientes» (BC1 IMP-MAP, §B.2). PURO.
 *
 * - Preset drapp: su CSV trae encabezados en inglés (`firstName, lastName, identification, dob,
 *   gender, phones, emails, financiers, id`, más `country, createdAt, createdBy, teamID` que se
 *   ignoran) y su XLSX los trae en castellano (`Nombre, Apellido, Documento, Fecha de nacimiento,
 *   Sexo, Teléfono, Email, Cobertura / Financiador`).
 * - Cualquier otra planilla: autodetección por sinónimos ES/EN y el usuario corrige a mano; el server
 *   valida ese mapeo con `validateMapping` antes de recalcular `data` desde `source`.
 *
 * Los encabezados se comparan normalizados (sin tildes, mayúsculas ni puntuación), así «F. Nac.»,
 * «f nac» y «F.NAC» son lo mismo.
 */
import {
  IMPORT_FIELDS,
  MULTI_COLUMN_FIELDS,
  type ImportField,
  type ImportSource,
  type MappedRow,
  type Mapping,
  type MappingError,
  type RawImportPatient,
  type RawRow,
} from "./types";

/** Minúsculas, sin tildes, la puntuación como espacio y espacios colapsados. */
export function normalizeHeader(h: string): string {
  return h
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Encabezados del CSV de drapp (normalizados). `null` = columna conocida que se ignora a propósito. */
const DRAPP_EN: Record<string, ImportField | null> = {
  firstname: "firstName",
  lastname: "lastName",
  identification: "documentId",
  dob: "dateOfBirth",
  gender: "sex",
  phones: "phones",
  emails: "emails",
  financiers: "coverage",
  id: "externalId",
  country: null,
  createdat: null,
  createdby: null,
  teamid: null,
};

/** Encabezados del XLSX de drapp en castellano (normalizados). */
const DRAPP_ES: Record<string, ImportField | null> = {
  nombre: "firstName",
  apellido: "lastName",
  documento: "documentId",
  "fecha de nacimiento": "dateOfBirth",
  sexo: "sex",
  telefono: "phones",
  email: "emails",
  "cobertura financiador": "coverage",
  id: "externalId",
};

/**
 * Columnas que solo exporta drapp. Con ellas alcanza para reconocerlo: `identification` +
 * `financiers` en inglés, `Cobertura / Financiador` + `Documento` en castellano. No pedimos TODAS
 * las columnas para que un export con alguna de menos (versión vieja, columna borrada) siga
 * reconociéndose.
 */
const DRAPP_EN_SIGNATURE = ["firstname", "lastname", "identification", "financiers"];
const DRAPP_ES_SIGNATURE = ["nombre", "apellido", "documento", "cobertura financiador"];

/** Sinónimos ES/EN (normalizados) para planillas genéricas. Comparación exacta, no por substring. */
const SYNONYMS: Record<ImportField, string[]> = {
  firstName: ["nombre", "nombres", "primer nombre", "first name", "firstname", "given name", "name"],
  lastName: ["apellido", "apellidos", "last name", "lastname", "surname", "family name"],
  documentId: [
    "dni",
    "d n i",
    "documento",
    "nro documento",
    "nro de documento",
    "n documento",
    "numero de documento",
    "num documento",
    "doc",
    "nro doc",
    "documento de identidad",
    "identification",
    "document",
    "id number",
    "national id",
  ],
  dateOfBirth: [
    "fecha de nacimiento",
    "fecha nacimiento",
    "nacimiento",
    "f nac",
    "f nacimiento",
    "fecha nac",
    "fec nac",
    "dob",
    "birth date",
    "birthdate",
    "date of birth",
    "birthday",
  ],
  sex: ["sexo", "genero", "gender", "sex"],
  phones: [
    "telefono",
    "telefonos",
    "tel",
    "telefono fijo",
    "telefono movil",
    "telefono celular",
    "celular",
    "cel",
    "movil",
    "whatsapp",
    "phone",
    "phones",
    "mobile",
    "cellphone",
    "phone number",
  ],
  emails: ["email", "emails", "e mail", "mail", "correo", "correo electronico", "email address"],
  coverage: [
    "obra social",
    "obras sociales",
    "cobertura",
    "cobertura financiador",
    "financiador",
    "prepaga",
    "os",
    "obra social prepaga",
    "financiers",
    "insurance",
    "health insurance",
  ],
  // Sin sinónimos A PROPÓSITO: en una planilla genérica «ID» suele ser un correlativo 1, 2, 3… y
  // `(tenantId, externalSource='csv', externalId)` es la clave con la que una reimportación REACTIVA
  // un paciente: dos planillas distintas con «ID = 1» pisarían a personas distintas. Solo a mano.
  externalId: [],
};

const SYNONYM_INDEX = new Map<string, ImportField>();
for (const f of IMPORT_FIELDS) for (const s of SYNONYMS[f]) SYNONYM_INDEX.set(s, f);

/** drapp (ES o EN) si el encabezado trae su firma; si no, planilla genérica. */
export function detectImportSource(header: string[]): ImportSource {
  const set = new Set(header.map(normalizeHeader));
  const has = (sig: string[]) => sig.every((k) => set.has(k));
  return has(DRAPP_EN_SIGNATURE) || has(DRAPP_ES_SIGNATURE) ? "drapp" : "generic";
}

/**
 * Mapeo sugerido. drapp usa su preset exacto (y nada más: una columna desconocida se ignora);
 * genérico usa los sinónimos. En los dos, un campo de una sola columna se asigna a la PRIMERA
 * columna que lo reconoce y las siguientes quedan ignoradas (el usuario puede cambiarlo).
 */
export function autodetectMapping(header: string[]): { source: ImportSource; mapping: Mapping } {
  const source = detectImportSource(header);
  const norm = header.map(normalizeHeader);
  const isEn = source === "drapp" && DRAPP_EN_SIGNATURE.every((k) => norm.includes(k));
  const preset = source === "drapp" ? (isEn ? DRAPP_EN : DRAPP_ES) : null;
  const taken = new Set<ImportField>();
  const fields = norm.map((h): ImportField | null => {
    const f = preset ? (preset[h] ?? null) : (SYNONYM_INDEX.get(h) ?? null);
    if (f === null) return null;
    if (!MULTI_COLUMN_FIELDS.includes(f)) {
      if (taken.has(f)) return null;
      taken.add(f);
    }
    return f;
  });
  return { source, mapping: { header: [...header], fields } };
}

const FIELD_LABEL: Record<ImportField, string> = {
  firstName: "Nombre",
  lastName: "Apellido",
  documentId: "DNI",
  dateOfBirth: "Fecha de nacimiento",
  sex: "Sexo",
  phones: "Teléfono",
  emails: "Email",
  coverage: "Obra social",
  externalId: "Id",
};

/**
 * Valida un mapeo (el sugerido o el que mandó el usuario; el server NUNCA confía en el cliente).
 * Exige Nombre y Apellido mapeados; un campo de una sola columna no puede repetirse.
 */
export function validateMapping(mapping: Mapping): MappingError[] {
  const errors: MappingError[] = [];
  if (!Array.isArray(mapping.header) || !Array.isArray(mapping.fields) || mapping.header.length !== mapping.fields.length) {
    return [{ code: "LENGTH_MISMATCH", message: "El mapeo no coincide con las columnas del archivo." }];
  }
  const cols = new Map<ImportField, number[]>();
  mapping.fields.forEach((f, i) => {
    if (f === null) return;
    if (!(IMPORT_FIELDS as readonly string[]).includes(f)) {
      errors.push({ code: "UNKNOWN_FIELD", columns: [i], message: `La columna ${i + 1} tiene un campo desconocido.` });
      return;
    }
    cols.set(f, [...(cols.get(f) ?? []), i]);
  });
  for (const [f, idx] of cols) {
    if (idx.length > 1 && !MULTI_COLUMN_FIELDS.includes(f)) {
      errors.push({
        code: "DUPLICATE_FIELD",
        field: f,
        columns: idx,
        message: `«${FIELD_LABEL[f]}» está en ${idx.length} columnas: elegí una sola.`,
      });
    }
  }
  if (!cols.has("firstName")) {
    errors.push({ code: "MISSING_FIRST_NAME", field: "firstName", message: "Elegí la columna del nombre." });
  }
  if (!cols.has("lastName")) {
    errors.push({ code: "MISSING_LAST_NAME", field: "lastName", message: "Elegí la columna del apellido." });
  }
  return errors;
}

/**
 * Aplica un mapeo YA VALIDADO a una fila: strings crudos con trim. Los multi-columna juntan las
 * celdas no vacías en orden de columna; partir «a; b» es de la normalización (IMP-NORM).
 */
export function applyMapping(mapping: Mapping, row: RawRow): MappedRow {
  const out: MappedRow = {
    rowNumber: row.rowNumber,
    firstName: "",
    lastName: "",
    documentId: "",
    dateOfBirth: "",
    sex: "",
    phones: [],
    emails: [],
    coverage: [],
    externalId: "",
    truncatedFields: [],
  };
  const truncated = new Set(row.truncated ?? []);
  mapping.fields.forEach((f, i) => {
    if (f === null) return;
    const v = (row.cells[i] ?? "").trim();
    if (truncated.has(i) && !out.truncatedFields.includes(f)) out.truncatedFields.push(f);
    if (f === "phones" || f === "emails" || f === "coverage") {
      if (v !== "") out[f].push(v);
    } else if (out[f] === "") {
      out[f] = v;
    }
  });
  return out;
}

/**
 * `MappedRow` → la entrada de `normalizeImportPatient` (IMP-NORM). Las columnas múltiples se juntan con
 * «; », que es separador para teléfonos, emails Y coberturas en `normalize.ts` (la coma y la barra no
 * lo son para coberturas: los nombres de OS las usan).
 */
export function toRawImportPatient(row: MappedRow): RawImportPatient {
  const opt = (v: string) => (v === "" ? null : v);
  const join = (vs: string[]) => (vs.length === 0 ? null : vs.join("; "));
  return {
    firstName: opt(row.firstName),
    lastName: opt(row.lastName),
    documentId: opt(row.documentId),
    birthDate: opt(row.dateOfBirth),
    sex: opt(row.sex),
    phones: join(row.phones),
    emails: join(row.emails),
    coverage: join(row.coverage),
    externalId: opt(row.externalId),
  };
}
