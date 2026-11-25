/**
 * Normalización pura del import de pacientes (BC1, contrato C-IMP3 = `bc-design-imp.md` §B.3 literal).
 *
 * Toma las celdas ya mapeadas (IMP-MAP: drapp CSV, XLSX en castellano o genérico) y devuelve los campos en la forma en
 * que se clasifican (IMP-CLS) y se escriben (IMP-COMMIT). No decide nada contra la base: solo limpia y AVISA. Los avisos
 * son códigos (`ImportWarning`) porque van a `PatientImportRow.warnings TEXT[]` y al reporte, que no puede llevar PHI
 * (C-IMP2): el copy lo arma `lib/patient-import/copy.ts` (IMP-RPT).
 *
 * Reglas que vienen del archivo real medido (solo estadísticas, §E): CUIT cargado en el campo DNI, DNI con puntos,
 * celulares en tres formatos (`+54 911…`, `+54 9 11…`, `+549…`), 93 filas con 2 teléfonos y 45 con 2-3 emails en la
 * misma celda, coberturas «OS - Plan #afiliado» y fechas ISO / dd/mm/aaaa / serial de Excel.
 *
 * Puro y sin `server-only`: lo usan el server (subida) y los tests; no toca el reloj del host (ver `todayYmd`).
 */
import { z } from "zod";
import { normalizeDocumentId } from "@/lib/public-booking-types";
import { parsePhone } from "@/lib/phone";
import { normalizeEmail } from "@/lib/email-match";
import { toARDateKey } from "@/lib/datetime-ar";
import { parsePatientSex, type PatientSex } from "@/lib/patient-sex";

export type ImportWarning =
  /** 11 dígitos con prefijo de CUIT/CUIL: se tomaron los 8 del medio. */
  | "DNI_FROM_CUIT"
  /** Solo dígitos pero con un largo que no es de DNI (4-6, 9-10, 11 sin prefijo de CUIT, 12+): se guarda igual. */
  | "DNI_UNUSUAL"
  /** Tiene letras (pasaporte, DNI extranjero): se guarda igual. */
  | "DNI_ALPHANUMERIC"
  /** Había algo pero con < 4 caracteres útiles: queda «Falta DNI». */
  | "DNI_TOO_SHORT"
  /** No es un celular argentino reconocible (fijo, extranjero, sin área): se guarda crudo. */
  | "PHONE_NOT_MOBILE"
  /** Menos de 6 dígitos: no se guarda (no sirve para contactar ni para deduplicar). */
  | "PHONE_INVALID"
  | "EMAIL_INVALID"
  /** No se pudo leer como fecha (o fecha imposible como 31/02). */
  | "DOB_INVALID"
  /** Fecha válida pero antes de 1900 o después de hoy. */
  | "DOB_OUT_OF_RANGE"
  /** Sin nombre ni apellido → la fila va a «Errores» (§B.5). */
  | "NAME_MISSING";

// ── DNI ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Prefijos de CUIT/CUIL (personas 20/23/24/27, empresas 30/33/34). */
const CUIT_PREFIXES = new Set(["20", "23", "24", "27", "30", "33", "34"]);

export type ImportDni = { value: string | null; warning: ImportWarning | null };

/**
 * DNI → la misma forma que `normalizeDocumentId` (y que `patient_dni_norm` de M30, así un import con puntos choca con
 * una ficha cargada sin puntos). C-IMP3: 7-8 dígitos ok; CUIT → 8 del medio con aviso; 6/9/10 dígitos o alfanumérico
 * → se guarda con aviso; < 4 caracteres → sin DNI.
 */
export function normalizeImportDni(raw: string | null | undefined): ImportDni {
  const v = normalizeDocumentId(raw ?? "");
  if (!v) return { value: null, warning: null };
  if (v.length < 4) return { value: null, warning: "DNI_TOO_SHORT" };
  if (!/^\d+$/.test(v)) return { value: v, warning: "DNI_ALPHANUMERIC" };
  if (v.length === 7 || v.length === 8) return { value: v, warning: null };
  // El dígito verificador no se valida: un CUIT mal tipeado sigue trayendo el DNI bien en el medio, y rechazarlo
  // dejaría la fila «Falta DNI» por un error que no es del DNI.
  if (v.length === 11 && CUIT_PREFIXES.has(v.slice(0, 2))) return { value: v.slice(2, 10), warning: "DNI_FROM_CUIT" };
  return { value: v, warning: "DNI_UNUSUAL" };
}

// ── Teléfonos ─────────────────────────────────────────────────────────────────────────────────────────────────────

export type ImportPhone = {
  /** E.164 si es celular AR; si no, el texto tal cual (trim). */
  value: string;
  /** Últimos 8 dígitos: lo que comparten `+54 9 11 2345-6789`, `011 15 2345-6789` y `2345-6789`. */
  key: string;
  e164: boolean;
};

/**
 * Clave de comparación de un teléfono: los últimos 8 dígitos (C-IMP3). Así matchean formatos distintos del mismo número
 * sin adivinar el área. < 6 dígitos → null (no identifica a nadie).
 */
export function phoneMatchKey(raw: string | null | undefined): string | null {
  const d = (raw ?? "").replace(/\D/g, "");
  return d.length < 6 ? null : d.slice(-8);
}

/** Separadores de varios valores en una celda (C-IMP3: `;` `,` `/`; `|` y salto de línea por las planillas). */
const MULTI_SPLIT = /[;,/|\n\r]+/;

/**
 * Split + celular AR → E.164; si no, crudo con aviso; deduplicado por clave, en el orden del archivo. GA WA2 TEL-U-SHOW:
 * `parsePhone` con `kind === "mobile"` es exactamente el `normalizeArMobile` del shim (un fijo o un extranjero quedan
 * crudos con `PHONE_NOT_MOBILE`). Pasar a D-TEL-3 / E.164 de fijos cambia lo que el import guarda: no se hace acá.
 */
export function normalizeImportPhones(raw: string | null | undefined): {
  phones: ImportPhone[];
  warnings: ImportWarning[];
} {
  const phones: ImportPhone[] = [];
  const warnings: ImportWarning[] = [];
  const seen = new Set<string>();
  for (const part of (raw ?? "").split(MULTI_SPLIT)) {
    const text = part.trim().replace(/\s+/g, " ");
    if (!text) continue;
    const key = phoneMatchKey(text);
    if (!key) {
      warnings.push("PHONE_INVALID");
      continue;
    }
    const parsed = parsePhone(text);
    const m = parsed.ok && parsed.kind === "mobile" ? { ok: true as const, e164: parsed.e164 } : { ok: false as const };
    const phone: ImportPhone = m.ok ? { value: m.e164, key, e164: true } : { value: text, key, e164: false };
    if (seen.has(key)) continue;
    seen.add(key);
    if (!m.ok) warnings.push("PHONE_NOT_MOBILE");
    phones.push(phone);
  }
  return { phones, warnings };
}

// ── Emails ────────────────────────────────────────────────────────────────────────────────────────────────────────

const EmailSchema = z.string().email();

/**
 * Split (también por espacios: hay celdas «a@x.com b@y.com»), trim + minúsculas (`normalizeEmail`, la forma canónica de
 * `lib/email-match.ts`), validación zod; inválidos fuera con aviso; sin repetidos.
 */
export function normalizeImportEmails(raw: string | null | undefined): {
  emails: string[];
  warnings: ImportWarning[];
} {
  const emails: string[] = [];
  const warnings: ImportWarning[] = [];
  for (const part of (raw ?? "").split(/[;,/|\s]+/)) {
    const e = normalizeEmail(part);
    if (!e) continue;
    if (!EmailSchema.safeParse(e).success) {
      warnings.push("EMAIL_INVALID");
      continue;
    }
    if (!emails.includes(e)) emails.push(e);
  }
  return { emails, warnings };
}

// ── Nacimiento ────────────────────────────────────────────────────────────────────────────────────────────────────

const pad2 = (n: number) => String(n).padStart(2, "0");

/** Y-M-D de una fecha real del calendario (31/02 → null). Todo en UTC: el host no interviene. */
function ymdIfValid(y: number, m: number, d: number): string | null {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

/** Día 0 del serial de Excel (sistema 1900). Arranca el 30-dic-1899 para absorber el 29-feb-1900 inexistente de Excel. */
const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 30);

function excelSerialToYmd(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < 1) return null;
  const t = new Date(EXCEL_EPOCH_MS + Math.floor(serial) * 86_400_000);
  return `${t.getUTCFullYear()}-${pad2(t.getUTCMonth() + 1)}-${pad2(t.getUTCDate())}`;
}

/**
 * Nacimiento → `YYYY-MM-DD` (C-IMP3): ISO (con hora o sin), `DD/MM/YYYY` (también `-` o `.`), serial de Excel (número o
 * texto de dígitos) o `Date` de ExcelJS. Rango 1900-01-01..hoy.
 *
 * `todayYmd` = hoy en Argentina (`toARDateKey`), inyectable para el test; nunca `new Date().getDate()` del host.
 * Un texto de 4 dígitos entre 1900 y 2100 es un año solo («1980»), no un serial de 1905: → `DOB_INVALID`.
 * La fecha se toma ESCRITA (un ISO con `Z` no se convierte de zona): es `dateOfBirth`, sin hora.
 */
export function normalizeImportBirthDate(
  raw: string | number | Date | null | undefined,
  todayYmd: string = toARDateKey(new Date()),
): { ymd: string | null; warning: ImportWarning | null } {
  let ymd: string | null = null;
  if (raw == null) return { ymd: null, warning: null };
  if (raw instanceof Date) {
    // ExcelJS entrega las celdas de fecha como medianoche UTC: se leen en UTC.
    if (Number.isNaN(raw.getTime())) return { ymd: null, warning: "DOB_INVALID" };
    ymd = ymdIfValid(raw.getUTCFullYear(), raw.getUTCMonth() + 1, raw.getUTCDate());
  } else if (typeof raw === "number") {
    ymd = excelSerialToYmd(raw);
  } else {
    const s = raw.trim();
    if (!s) return { ymd: null, warning: null };
    let m: RegExpMatchArray | null;
    if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/))) {
      ymd = ymdIfValid(Number(m[1]), Number(m[2]), Number(m[3]));
    } else if ((m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/))) {
      ymd = ymdIfValid(Number(m[3]), Number(m[2]), Number(m[1]));
    } else if (/^\d{1,5}(?:\.\d+)?$/.test(s) && !(/^\d{4}$/.test(s) && Number(s) >= 1900 && Number(s) <= 2100)) {
      ymd = excelSerialToYmd(Number(s));
    }
  }
  if (!ymd) return { ymd: null, warning: "DOB_INVALID" };
  // Comparación de strings Y-M-D (mismo largo, orden lexicográfico = cronológico).
  if (ymd < "1900-01-01" || ymd > todayYmd) return { ymd: null, warning: "DOB_OUT_OF_RANGE" };
  return { ymd, warning: null };
}

/** `YYYY-MM-DD` → `Date` a medianoche UTC (la excepción `dateOfBirth` de AGENTS.md §4). */
export function birthDateToUtc(ymd: string): Date {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

// ── Coberturas ────────────────────────────────────────────────────────────────────────────────────────────────────

export type ImportCoverage = { insurerName: string; planName: string | null; memberId: string | null };

const squash = (s: string) => s.trim().replace(/\s+/g, " ");

/**
 * Una cobertura (C-IMP3): lo que va después de `#` → `memberId` sin espacios; el resto se parte en el PRIMER « - »
 * (con espacios: «Unión Personal-Classic» es un nombre) → obra social y plan. Sin nombre de OS → null.
 * «Particular» / «sin OS» NO se resuelven acá: es una decisión de obras sociales (§B.4, `insurers.ts`).
 */
export function parseImportCoverage(raw: string | null | undefined): ImportCoverage | null {
  const s = raw ?? "";
  const hash = s.indexOf("#");
  const head = hash >= 0 ? s.slice(0, hash) : s;
  const memberId = hash >= 0 ? s.slice(hash + 1).replace(/\s+/g, "") || null : null;
  const sep = head.indexOf(" - ");
  const insurerName = squash(sep >= 0 ? head.slice(0, sep) : head);
  const planName = sep >= 0 ? squash(head.slice(sep + 3)) || null : null;
  if (!insurerName) return null;
  return { insurerName, planName, memberId };
}

/**
 * Varias coberturas en una celda (drapp `financiers`). Se separa por `;`, `|` o salto de línea, NO por `,` ni `/`: hay
 * nombres de OS y números de afiliado con esos caracteres. La primera es la que se importa; las demás solo se listan (§B.4).
 */
export function parseImportCoverages(raw: string | null | undefined): ImportCoverage[] {
  return (raw ?? "")
    .split(/[;|\n\r]+/)
    .map(parseImportCoverage)
    .filter((c): c is ImportCoverage => c !== null);
}

// ── Nombres ───────────────────────────────────────────────────────────────────────────────────────────────────────

const capitalize = (w: string) => (w ? w[0].toLocaleUpperCase("es") + w.slice(1) : w);

/**
 * trim + colapsar espacios; Title Case SOLO si venía todo en mayúsculas o todo en minúsculas (C-IMP3). Una mezcla
 * («de la PEÑA», «McDonald») se respeta: alguien la escribió así a propósito. Capitaliza también después de `-` y `'`.
 */
export function normalizePersonName(raw: string | null | undefined): string {
  const s = squash(raw ?? "");
  if (!s) return "";
  const allUpper = s === s.toLocaleUpperCase("es");
  const allLower = s === s.toLocaleLowerCase("es");
  if (!allUpper && !allLower) return s;
  return s
    .toLocaleLowerCase("es")
    .split(" ")
    .map((w) => w.split(/([-'’])/).map(capitalize).join(""))
    .join(" ");
}

/** Partículas que no cuentan para comparar nombres (C-IMP3). */
const NAME_STOPWORDS = new Set(["de", "del", "la", "las", "los", "y"]);

/**
 * Palabras de comparación del nombre completo: sin tildes, sin mayúsculas, sin signos y sin «de, del, la, las, los, y».
 * En el orden en que vienen (IMP-CLS arma los conjuntos para «compatible»).
 */
export function nameKeyTokens(...parts: Array<string | null | undefined>): string[] {
  return parts
    .join(" ")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9ñ]+/)
    .filter((t) => t && !NAME_STOPWORDS.has(t));
}

/**
 * Clave de nombre: tokens ORDENADOS y únicos. Ordenados porque el mismo paciente aparece «Pérez, Ana» en una planilla y
 * nombre/apellido separados en otra; la clave igual es la «misma clave de nombre» de §B.5 (sin DNI).
 */
export function nameKey(...parts: Array<string | null | undefined>): string {
  return Array.from(new Set(nameKeyTokens(...parts)))
    .sort()
    .join(" ");
}

// ── Fila completa ─────────────────────────────────────────────────────────────────────────────────────────────────

/** Celdas ya mapeadas a campos (lo que produce IMP-MAP). Todo opcional: el mapeo genérico puede no traer columnas. */
export type RawImportPatient = {
  firstName?: string | null;
  lastName?: string | null;
  documentId?: string | null;
  birthDate?: string | number | Date | null;
  sex?: string | null;
  phones?: string | null;
  emails?: string | null;
  coverage?: string | null;
  /** Id de la fuente (drapp `id`): reimportar reactiva por esto (C-IMP6). */
  externalId?: string | null;
};

export type NormalizedImportPatient = {
  firstName: string;
  lastName: string;
  nameKey: string;
  documentId: string | null;
  /** `YYYY-MM-DD`; a `Date` con `birthDateToUtc` al escribir. */
  dateOfBirth: string | null;
  sex: PatientSex | null;
  phones: ImportPhone[];
  emails: string[];
  coverages: ImportCoverage[];
  externalId: string | null;
  /** En el orden DNI → teléfonos → emails → nacimiento → nombre. */
  warnings: ImportWarning[];
};

export function normalizeImportPatient(
  raw: RawImportPatient,
  opts: { today?: string } = {},
): NormalizedImportPatient {
  const firstName = normalizePersonName(raw.firstName);
  const lastName = normalizePersonName(raw.lastName);
  const dni = normalizeImportDni(raw.documentId);
  const phones = normalizeImportPhones(raw.phones);
  const emails = normalizeImportEmails(raw.emails);
  const dob = normalizeImportBirthDate(raw.birthDate, opts.today);
  const warnings: ImportWarning[] = [];
  if (dni.warning) warnings.push(dni.warning);
  warnings.push(...phones.warnings, ...emails.warnings);
  if (dob.warning) warnings.push(dob.warning);
  if (!firstName && !lastName) warnings.push("NAME_MISSING");
  return {
    firstName,
    lastName,
    nameKey: nameKey(firstName, lastName),
    documentId: dni.value,
    dateOfBirth: dob.ymd,
    sex: parsePatientSex(raw.sex),
    phones: phones.phones,
    emails: emails.emails,
    coverages: parseImportCoverages(raw.coverage),
    externalId: squash(raw.externalId ?? "") || null,
    warnings,
  };
}
