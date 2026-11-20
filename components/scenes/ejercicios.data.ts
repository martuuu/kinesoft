import { DEMO_CLINIC, DEMO_EXERCISES, DEMO_EXERCISE_CODE } from "@/lib/demo-data";
import { exerciseLinkPath } from "@/lib/exercise-link-logic";
import { EXERCISE_LINK_COPY, exerciseLinkDose, frequencyLabel, sharedOnLabel } from "@/components/exercise-link/view-logic";
import { SCENE_STORY } from "./turnero.data";

/**
 * GA WEB-1c · Escenas III · lo propio de la escena de ejercicios: el link corto `/e/<code>` que el profesional le
 * comparte al paciente (F1), con el elenco único (`DEMO_EXERCISES`, `DEMO_EXERCISE_CODE`). Datos ficticios (D-GA-8).
 *
 * Los rótulos y los formatos son los de la página pública real, que vive en módulos puros:
 * `EXERCISE_LINK_COPY` («Ejercicio», «Cuánto hacer», «Frecuencia», «Compartido el…»), `exerciseLinkDose` (las
 * fichitas «Series 3», «Repeticiones 12», «Descanso 60 s»), `frequencyLabel` y `sharedOnLabel`. La ruta es
 * `exerciseLinkPath`, sobre el dominio de ejemplo de las escenas (`SCENE_STORY.siteHost`).
 *
 * Fotos: el ejercicio tiene `photos` fotos 4:5 cargadas; la escena dibuja los MARCOS con esa proporción, sin imagen.
 */

/** El ejercicio compartido: el primero del plan que el paciente hace en casa (las maniobras no se comparten). */
const SHARED_ID = "demo-ex-sentadilla";
/** Día en que Julia se lo compartió: el de la 5.ª sesión del plan (jueves 19). */
const SHARED_ON = "2026-11-19";

export function ejerciciosSceneView() {
  const ex = DEMO_EXERCISES.find((e) => e.id === SHARED_ID);
  if (!ex || ex.kind !== "EXERCISE") throw new Error(`demo-data: falta el ejercicio ${SHARED_ID}`);
  return {
    url: `${SCENE_STORY.siteHost}${exerciseLinkPath(DEMO_EXERCISE_CODE)}`,
    clinic: { name: DEMO_CLINIC.name, initials: DEMO_CLINIC.initials },
    eyebrow: EXERCISE_LINK_COPY.eyebrow,
    name: ex.name,
    photos: ex.photos,
    doseTitle: EXERCISE_LINK_COPY.doseHeading,
    dose: exerciseLinkDose({
      sets: ex.sets,
      reps: ex.reps,
      durationSeconds: null,
      weightGrams: null,
      restSeconds: ex.restSeconds,
      frequency: ex.frequency,
      instructions: null,
    }),
    frequency: { label: EXERCISE_LINK_COPY.frequency, value: frequencyLabel(ex.frequency) },
    shared: EXERCISE_LINK_COPY.sharedOn(sharedOnLabel(SHARED_ON)),
  };
}
