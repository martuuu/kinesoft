/**
 * BC2 · HC por registro (M32, ADR-046) · sesión R-PAT (W2). Tipos del RESUMEN CLÍNICO POR AUTOR del perfil del paciente
 * (`PatientClinicalSummary`): las notas generales y el diagnóstico activo («Mi diagnóstico») de CADA profesional.
 *
 * Puro (sin `server-only`, solo tipos y constantes): lo importan el server (`lib/patient-clinical-summary-internal.ts`,
 * `lib/patients-profile-internal.ts`) y la UI de W3 (U-PAT: hero, Resumen, «Editar paciente»).
 *
 * Por qué por autor (decisión 1 de Martin, 10-nov): «una sola ficha de datos por DNI, que usa todo profesional que lo
 * atiende. Lo clínico es de cada autor y se comparte a mano». Desde M32 `Patient.notes/diagnosisTitle/diagnosisNote`
 * están CONGELADAS (las lee solo el export completo, C-HCR8): el perfil nunca las devuelve.
 */
import type { PatientCore, PatientOfficeNoteField } from "@/lib/patients-types";

/** Un resumen visible para quien mira (C-HCR2: el suyo, o el de un autor que le compartió su HC o del que es custodio). */
export type PatientClinicalSummaryView = {
  authorPractitionerId: string;
  /** Nombre público del autor (nunca el email). `null` si ya no es miembro del consultorio. */
  authorName: string | null;
  /** `true` = es el resumen de quien mira («Mi diagnóstico»): el único que puede editar. */
  mine: boolean;
  notes: string | null;
  diagnosisTitle: string | null;
  diagnosisNote: string | null;
  updatedAt: Date;
};

/**
 * Lo que se escribe del resumen del autor. `undefined` = no tocar; `null` o «» = borrar. Mismos topes que el CHECK
 * `PatientClinicalSummary_text_check` de M32 y que el zod de `lib/validation.ts` (4000 / 80 / 2000, PA-5).
 */
export type PatientClinicalSummaryPatch = {
  notes?: string | null;
  diagnosisTitle?: string | null;
  diagnosisNote?: string | null;
};

/** Topes del resumen (= CHECK de M32, PA-5). Un texto más largo da 23514 en la base: se valida antes. */
export const CLINICAL_SUMMARY_MAX = { notes: 4000, diagnosisTitle: 80, diagnosisNote: 2000 } as const;

/**
 * Core `full` del perfil (`getPatientCore` / loader): DATOS del paciente (C-HCR1) + lo clínico POR AUTOR.
 *   - `notes` / `diagnosisTitle` / `diagnosisNote` = el resumen PROPIO de quien mira («Mi diagnóstico»; `null` si no
 *     escribió). Nunca las columnas congeladas de `Patient` (C-HCR8: solo el export completo).
 *   - `clinicalSummaries` = los resúmenes que el resolver deja ver (el propio primero; los de quien le compartió su HC o
 *     del que es custodio, con el autor). La UI de «Mi diagnóstico» (U-PAT, W3) los muestra por autor.
 */
// CF6d (QF-PAT-H3, INT-W2): la rama full también trae la «Nota del consultorio» como VISTA (`officeNoteView`, C-QF-NOTE2);
// sin esto el loader la tipaba `PatientFullCore` y la UI no la veía en la rama full aunque el valor viajara.
export type PatientFullCore = PatientCore &
  PatientOfficeNoteField & { access: "full"; clinicalSummaries: PatientClinicalSummaryView[] };
