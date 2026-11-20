import { DEMO_EXERCISES, DEMO_PATIENTS, DEMO_PLAN } from "@/lib/demo-data";
import { formatWallTime, minutesOfDayAR } from "@/lib/availability/day";
import { formatDateAR } from "@/lib/format";
import { sessionHeading } from "@/components/seguimiento/seguimiento-model";

/**
 * GA WEB-1c · Escenas III · lo propio de la escena de una sesión del plan (Seguimiento › sesión), armado con el
 * elenco único: la 5.ª sesión de `DEMO_PLAN` (jueves 19, 08:00) con los ejercicios y la maniobra de `DEMO_EXERCISES`.
 * Datos ficticios (D-GA-8) y sin contenido clínico: las anotaciones van como renglones vacíos, como la ficha.
 *
 * Anclas al producto: el título es `sessionHeading` («Sesión 5 de 10», el de Seguimiento). Lo demás vive en el JSX de
 * `components/seguimiento/session-detail.tsx`, que es `"use client"`: va copiado en `SESION_COPIED` y
 * `[GA-WEB1-ESC5]` lo compara contra ese archivo.
 */

/** Literales copiados de `components/seguimiento/session-detail.tsx` (cliente: no se importa). */
export const SESION_COPIED = {
  /** Tag del encabezado de una sesión cerrada. */
  done: "Realizada",
  exercisesTitle: "Ejercicios de la sesión",
  /** Botón de estado de un ejercicio marcado. */
  exerciseDone: "Hecho",
  sets: "series",
  reps: "reps",
  notesTitle: "Anotaciones del profesional",
  rpe: "RPE",
} as const;

/** RPE de la sesión (esfuerzo percibido, 0-10): el único dato «clínico» de la escena, y es un número. */
const SESSION_RPE = 6;

export function sesionSceneView() {
  const p = DEMO_PLAN;
  const patient = DEMO_PATIENTS.find((x) => x.id === p.patientId);
  if (!patient) throw new Error("demo-data: falta la paciente del plan");
  // «Jue 19 nov». El ICU de Node y el del navegador no coinciden en la coma después del día: se saca (como `agenda.tsx`).
  const day = formatDateAR(p.lastSessionAt, "weekdayDayMonth").replace(",", "");
  return {
    heading: `${patient.firstName} ${patient.lastName} · ${sessionHeading({ ordinal: p.done, totalLive: p.totalSessions })}`,
    when: `${day.charAt(0).toLocaleUpperCase("es") + day.slice(1)} · ${formatWallTime(minutesOfDayAR(p.lastSessionAt))} · ${p.title}`,
    rows: DEMO_EXERCISES.map((e, i) => ({
      order: String(i + 1).padStart(2, "0"),
      name: e.name,
      muscleGroups: e.muscleGroups,
      sets: e.sets,
      reps: e.reps,
    })),
    rpe: SESSION_RPE,
  };
}
