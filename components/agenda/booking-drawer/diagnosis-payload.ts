/**
 * BC2 · U-AG (C-HCR9): «Usar como mi diagnóstico» del drawer de la agenda.
 *
 * Desde M32 `setPatientDiagnosis` escribe el RESUMEN de quien lo usa (`PatientClinicalSummary`, «Mi diagnóstico»), ya
 * no `Patient.diagnosis*`: el copy dice «tu diagnóstico» para no prometer que cambia lo que ven los demás. Ese resumen
 * es el que el alta de turnos usa para autocompletar los turnos de ESE profesional ([HCR-D1]).
 *
 * Topes (HCR-R-PAT-H4): el CHECK de M32 y el zod de la action aceptan 80 el título y 2000 la nota (antes 200/4000 en
 * `Patient`). El título del turno ya llega ≤ 80 por el input, pero un turno viejo o una descripción larga rebotaban con
 * «El diagnóstico es muy largo…» sin que el usuario pudiera hacer nada desde acá: se recorta con «…» y se avisa.
 * Se cuenta como lo cuenta zod (unidades UTF-16, `.length`), sin partir un carácter fuera del BMP (emoji) al medio.
 *
 * Puro (sin React ni server): vive en el chunk perezoso del drawer, nada nuevo en el bundle inicial de /agenda.
 */
import { CLINICAL_SUMMARY_MAX } from "@/lib/patient-clinical-summary-types";

export const MY_DIAGNOSIS_COPY = {
  button: "Usar como mi diagnóstico",
  hint: "Guarda este título y esta descripción como tu diagnóstico del paciente: tus turnos nuevos con él se completan solos.",
  success: "Tu diagnóstico del paciente quedó actualizado",
  clipped: "Lo recortamos para que entre: hasta 80 caracteres el título y 2000 la descripción.",
  errorTitle: "No pudimos guardar tu diagnóstico",
} as const;

const ELLIPSIS = "…";

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  let out = "";
  // `for…of` recorre por code point: un emoji (2 unidades) entra entero o no entra.
  for (const ch of text) {
    if (out.length + ch.length > max - ELLIPSIS.length) break;
    out += ch;
  }
  return `${out.trimEnd()}${ELLIPSIS}`;
}

export function diagnosisPayloadFromBooking(
  title: string,
  description: string
): { title: string; note: string; clipped: boolean } {
  const t = clip(title, CLINICAL_SUMMARY_MAX.diagnosisTitle);
  const n = clip(description, CLINICAL_SUMMARY_MAX.diagnosisNote);
  return { title: t, note: n, clipped: t !== title || n !== description };
}
