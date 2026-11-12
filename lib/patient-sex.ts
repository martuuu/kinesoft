/**
 * Sexo del paciente (BC1, M30: `Patient.sex` TEXT + CHECK `Patient_sex_check`).
 *
 * TEXT y no enum de Postgres a propósito (diseño §A): `ALTER TYPE … ADD VALUE` no corre dentro de una transacción y deja
 * el rollback de la migración inseguro. Por eso el tipo vive acá, en TS, y los valores TIENEN que coincidir con el CHECK:
 * `('FEMALE','MALE','X','UNDISCLOSED')`.
 *
 * Puro y sin `server-only`: lo usan el import (server), la ficha y los filtros (cliente).
 */

export type PatientSex = "FEMALE" | "MALE" | "X" | "UNDISCLOSED";

/** Mismo orden y valores que `Patient_sex_check` (M30). */
export const PATIENT_SEX_VALUES: readonly PatientSex[] = ["FEMALE", "MALE", "X", "UNDISCLOSED"];

export const PATIENT_SEX_LABELS: Record<PatientSex, string> = {
  FEMALE: "Femenino",
  MALE: "Masculino",
  X: "X",
  UNDISCLOSED: "Prefiero no decir",
};

export function isPatientSex(v: unknown): v is PatientSex {
  return typeof v === "string" && (PATIENT_SEX_VALUES as readonly string[]).includes(v);
}

/**
 * Texto libre (drapp `gender` en inglés, planilla «Sexo» en castellano) → sexo, según C-IMP3 literal:
 * female/F/Femenino/Mujer → FEMALE; male/M/Masculino/Hombre → MALE; **resto null**.
 *
 * «X», «otro», «unknown» dan null a propósito: el contrato no los mapea y un import no debe inventar una identidad que el
 * paciente no declaró en el consultorio (se carga a mano desde la ficha). Sin tildes ni mayúsculas.
 */
export function parsePatientSex(raw: unknown): PatientSex | null {
  if (typeof raw !== "string") return null;
  const v = raw
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .toLowerCase();
  if (v === "female" || v === "f" || v === "femenino" || v === "mujer") return "FEMALE";
  if (v === "male" || v === "m" || v === "masculino" || v === "hombre") return "MALE";
  return null;
}
