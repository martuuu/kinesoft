/**
 * GA SIT-BIO (corrida 6, M42; D-SIT-8, D-SIT-26, C6-H6, C-SIT11) — la presentación del profesional para el Sitio del
 * consultorio (`Practitioner.bio`). PURO y sin imports del server: lo usan la action (`setOwnSiteBio`, en
 * `lib/practitioner-self-settings.ts`) y la sección de «Mi perfil» (contador y validación sin round-trip).
 *
 * Por qué un módulo aparte y no `practitioner-self-settings-logic.ts`: ese es de CF2/CF3 (contacto y avisos) y lo
 * importa «Mi agenda»; la presentación vive en «Mi perfil» y no tiene que arrastrar ese chunk.
 *
 * Espejo del CHECK `Practitioner_bio_check` de M42 (`prisma/migrations/20261124120000_ga_sitio_niveles`):
 *   "bio" IS NULL OR (char_length("bio") BETWEEN 1 AND 400 AND "bio" ~ '\S')
 * `char_length` cuenta CARACTERES (puntos de código), no unidades UTF-16: un emoji es 1 para Postgres y 2 para
 * `String.length`. Contar con `.length` rebotaría en la UI una presentación que la base acepta; contar de menos al revés
 * dejaría pasar una que el CHECK rebota como 500. Por eso `siteBioLength` cuenta con el iterador de strings.
 *
 * Vacía (o solo espacios) = se borra (NULL): el CHECK no admite '' ni solo espacios, y «no tengo presentación» es NULL.
 */
import { z } from "zod";

/** Tope del CHECK de M42 (y de `clinicSiteSchema.practitioners[].bio`). */
export const SITE_BIO_MAX = 400;

export const SITE_BIO_COPY = {
  section: "Presentación para el sitio",
  intro:
    "Unas líneas sobre vos para el sitio web del consultorio: tu formación, qué tratás y cómo trabajás. Es solo de este consultorio.",
  label: "Tu presentación",
  placeholder: "Por ejemplo: Trabajo con deportistas y en rehabilitación de rodilla y hombro.",
  /** D-SIT-8: escribirla es aceptar que se publica; el Titular decide si la sección se muestra. */
  where:
    "Se publica en el sitio web del consultorio solo si tiene el nivel Sitio y el consultorio muestra las presentaciones. No es la de tu perfil público del directorio.",
  tooLong: `La presentación puede tener hasta ${SITE_BIO_MAX} caracteres.`,
  save: "Guardar presentación",
  invalid: "Datos inválidos",
  /** Soporte no escribe por un profesional (D-SIT-26: ni el Titular escribe la de otro). */
  supportDenied: "Soporte no puede cambiar la presentación de un profesional.",
} as const;

/** Caracteres como los cuenta Postgres (`char_length`): puntos de código. */
export function siteBioLength(s: string): number {
  let n = 0;
  for (const _ of s) n++;
  return n;
}

/**
 * Normaliza lo tipeado: saltos `\r\n`/`\r` → `\n`, sin caracteres de control (salvo el salto; un tab pasa a espacio),
 * espacios de los bordes de cada línea y del total fuera, y como mucho una línea en blanco seguida (el render del sitio
 * no tiene párrafos de tres líneas vacías). Lo que queda vacío → null.
 */
export function normalizeSiteBio(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const text = raw
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, " ")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, "")
    .split("\n")
    .map((l) => l.replace(/\s+$/u, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text === "" ? null : text;
}

export type SiteBioParse = { ok: true; value: string | null } | { ok: false; error: string };

/** La validación de la UI y del server (la misma): normaliza y mide contra el CHECK. */
export function parseSiteBio(raw: unknown): SiteBioParse {
  if (raw !== null && raw !== undefined && typeof raw !== "string") return { ok: false, error: SITE_BIO_COPY.invalid };
  // Un payload enorme se corta antes de normalizar (4× el tope cubre cualquier texto con espacios de más).
  if (typeof raw === "string" && raw.length > SITE_BIO_MAX * 4) return { ok: false, error: SITE_BIO_COPY.tooLong };
  const value = normalizeSiteBio(raw);
  if (value !== null && siteBioLength(value) > SITE_BIO_MAX) return { ok: false, error: SITE_BIO_COPY.tooLong };
  return { ok: true, value };
}

/** Forma del input de `setOwnSiteBio` (estricto: una clave de más se rechaza). */
export const SiteBioInput = z.object({ bio: z.string().max(SITE_BIO_MAX * 4).nullable() }).strict();
