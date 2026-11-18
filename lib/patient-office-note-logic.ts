/**
 * CF6d · QF-K (C-QF-IMP3, C-QF-NOTE3/5; ADR-055): lógica PURA de la «Nota del consultorio» (`Patient.officeNote`) y de
 * la nota de cada fila del import (`PatientImportRow.note`). Sin Prisma ni server: la usan las dos actions que escriben
 * (`setPatientOfficeNote` del perfil y `setImportRowNote` del import), el commit del import y la UI, así el texto que se
 * valida en el cliente es el mismo que guarda el server y el mismo que acepta el CHECK de M40.
 *
 * Por qué se normaliza (y no solo se recorta):
 *   - El CHECK de M40 exige `char_length <= 2000` (code points) y `~ '\S'` (algún carácter visible). Si la app midiera
 *     en unidades UTF-16 (`.length`) o dejara pasar una nota de puros espacios, la base rechazaría con un 23514 que el
 *     usuario ve como «Algo falló». Acá se cuenta con `[...s].length` (= code points) y «vacío» pasa a `null`.
 *   - La nota viene de planillas (Excel guarda CRLF y a veces controles sueltos) y de un textarea: sin normalizar, la
 *     misma nota guardada dos veces da textos distintos y el CAS de «mismo texto = no escribir» (C-QF-NOTE3) falla.
 *   - Los caracteres bidi (U+202A–202E, U+2066–2069) permiten un texto que se LEE distinto de lo que dice
 *     («Trojan Source»): en una nota que ve todo el equipo, alguien podría disfrazar un dato. U+200B y U+FEFF son
 *     invisibles: harían «distintas» dos notas iguales y pasarían el `\S` del CHECK con una nota que se ve vacía.
 *   - Más de 2 saltos seguidos: una planilla con celdas «estiradas» deja decenas de líneas vacías que empujan el
 *     perfil hacia abajo. Una línea en blanco (2 saltos) alcanza para separar párrafos.
 *
 * Decisión de sesión (QF-K-D1): un CR SUELTO (`\r` sin `\n`, Mac viejo / algunas exportaciones) también es un salto
 * de línea. El contrato dice «CRLF→LF» y «sin controles»: tomado al pie de la letra, `uno\rdos` quedaba `unodos`
 * (dos líneas pegadas en una palabra). Convertirlo es lo que el usuario escribió.
 */
import { toARDateKey } from "@/lib/datetime-ar";

/** Tope del CHECK de M40 (`char_length("officeNote") <= 2000`, code points). */
export const OFFICE_NOTE_MAX_CHARS = 2000;

/**
 * Tope del texto CRUDO que acepta el zod de las actions (C-QF-IMP3: `note` crudo ≤ 4000), ANTES de normalizar: deja
 * margen para CRLF, invisibles y espacios que la normalización saca, y corta un body enorme antes de recorrerlo.
 */
export const OFFICE_NOTE_RAW_MAX = 4000;

export const OFFICE_NOTE_COPY = {
  title: "Nota del consultorio",
  hint: "Nota interna del equipo: el paciente no la ve. No es historia clínica: lo clínico va en las fichas.",
  tooLong: "La nota puede tener hasta 2.000 caracteres. Acortala y probá de nuevo.",
  /** C-QF-NOTE3, literal. */
  supportReadOnly: "Soporte solo puede ver la nota.",
  /** C-QF-NOTE3, literal (CAS sobre `officeNoteUpdatedAt`). */
  stale: "Alguien cambió la nota mientras la editabas. Recargá para ver la última versión.",
  edited: "Editada",
  cleared: "Borrada",
} as const;

export type OfficeNoteNormalized = { ok: true; note: string | null } | { ok: false; error: string };

// C0 salvo \t (U+0009) y \n (U+000A), DEL y C1. El \r ya se convirtió antes.
// eslint-disable-next-line no-control-regex
const CONTROLS = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;
// Bidi (embeddings/overrides U+202A–202E, isolates U+2066–2069), ZWSP (U+200B) y BOM / ZWNBSP (U+FEFF).
const INVISIBLE = /[‪-‮⁦-⁩​﻿]/g;
// 3 o más saltos seguidos, aunque las líneas «vacías» del medio tengan espacios o tabs → una sola línea en blanco.
const BLANK_RUN = /\n[ \t]*\n(?:[ \t]*\n)+/g;

/**
 * Normaliza una nota (C-QF-IMP3, en este orden): CRLF → LF (y CR suelto → LF), sin controles salvo `\n`/`\t`, sin
 * bidi ni U+200B/U+FEFF, ≤ 2 saltos seguidos, trim, `""` → `null`; > 2000 code points = error con copy. El largo se
 * mide DESPUÉS de normalizar: lo invisible que se saca no cuenta contra el tope.
 */
export function normalizeOfficeNote(raw: string | null | undefined): OfficeNoteNormalized {
  if (raw === null || raw === undefined) return { ok: true, note: null };
  const text = raw
    .replace(/\r\n?/g, "\n")
    .replace(CONTROLS, "")
    .replace(INVISIBLE, "")
    .replace(BLANK_RUN, "\n\n")
    .trim();
  if (text === "") return { ok: true, note: null };
  if ([...text].length > OFFICE_NOTE_MAX_CHARS) return { ok: false, error: OFFICE_NOTE_COPY.tooLong };
  return { ok: true, note: text };
}

/**
 * «Editada por <nombre> · dd/mm» (o «Borrada por…» si la última edición la vació; C-QF-NOTE5). La fecha es la de
 * Argentina (`toARDateKey`): en Vercel el host es UTC y un `getDate()` mostraría el día siguiente a la noche. Sin
 * nombre (la membresía ya no existe) queda «Editada · dd/mm»: el sello es un rastro, no se inventa un autor.
 */
export function officeNoteStampLabel(s: { cleared: boolean; editedByName: string | null; editedAtIso: string }): string {
  const [, mm, dd] = toARDateKey(s.editedAtIso).split("-");
  const verb = s.cleared ? OFFICE_NOTE_COPY.cleared : OFFICE_NOTE_COPY.edited;
  const who = s.editedByName && s.editedByName.trim() !== "" ? `${verb} por ${s.editedByName.trim()}` : verb;
  return `${who} · ${dd}/${mm}`;
}
