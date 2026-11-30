/**
 * Hotfix del 29-nov (M42e `hf_pasaporte`, pedido de Martin): pasaporte OPCIONAL del paciente, aparte del DNI. Vive en la
 * ficha de cada consultorio (`Patient.passport`) y en la cuenta del portal (`PatientUserProfile.passport`).
 *
 * Una sola regla para la app y la base: `PASSPORT_RE` es la MISMA expresión que los CHECK `Patient_passport_check` y
 * `PatientUserProfile_passport_check` (= `M42E_PASSPORT_RE` de `scripts/lib/prod-precheck-core.ts`; el unit test
 * `tests/unit/passport.test.ts` las compara). NULL, o 3..30 caracteres que empiezan y terminan con letra o dígito ASCII y en
 * el medio admiten también «.», «-» y espacio.
 *
 * Forma guardada: recortado en los extremos y en MAYÚSCULAS («ab 123456 » → «AB 123456»); vacío = NULL. Mayúsculas porque
 * el pasaporte se lee en voz alta y se compara a ojo: «ab123» y «AB123» son el mismo documento. NO se quitan los separadores
 * del medio (a diferencia del DNI, `normalizePatientDocumentId`): el pasaporte no tiene único ni normalizado en la base, y
 * hay formatos que se escriben con espacio o guion.
 *
 * Sin imports a propósito: lo usan formularios del cliente (alta, «Editar datos», portal, turnero) y `lib/validation.ts`.
 */

/** = `M42E_PASSPORT_RE` (CHECK de M42e). */
export const PASSPORT_RE = /^[0-9A-Za-z][0-9A-Za-z. -]{1,28}[0-9A-Za-z]$/;

/** Tope del texto que se acepta ANTES de recortar (el CHECK topa en 30 ya recortado). */
export const PASSPORT_INPUT_MAX = 60;

/** Copy del error de validación (formulario y server). */
export const PASSPORT_INVALID_COPY = "Revisá el pasaporte: de 3 a 30 letras o números.";

/** Rótulo del campo en todos los formularios del paciente. */
export const PASSPORT_LABEL = "Pasaporte (opcional)";

/** Forma guardada: recorta y pasa a mayúsculas; vacío (o solo espacios) → `null`. No valida: eso es `isValidPassport`. */
export function normalizePassport(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const v = raw.trim().toUpperCase();
  return v === "" ? null : v;
}

/** ¿Pasa el CHECK de M42e? (sobre el valor ya normalizado). */
export function isValidPassport(v: string): boolean {
  return PASSPORT_RE.test(v);
}

/**
 * ¿El valor del formulario es el mismo pasaporte que tenía la ficha al abrir? (criterio D-TEL-4 de «Editar datos»: lo que
 * no se tocó no viaja). Compara las formas normalizadas: un pasaporte viejo que se ve igual no cuenta como cambio.
 */
export function samePassport(submitted: string | null | undefined, initial: string | null | undefined): boolean {
  return normalizePassport(submitted) === normalizePassport(initial);
}
