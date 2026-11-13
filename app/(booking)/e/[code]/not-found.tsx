import type { Metadata } from "next";
import { ExerciseLinkUnavailable } from "@/components/exercise-link/view";
import { EXERCISE_LINK_COPY, EXERCISE_LINK_ROBOTS } from "@/components/exercise-link/view-logic";
import { BRAND_NAME } from "@/lib/brand";

/** Mismo título que la metadata de la página con `null` (`exerciseLinkMetadata`): ninguno de los dos es un oráculo. */
export const metadata: Metadata = {
  title: { absolute: `${EXERCISE_LINK_COPY.genericTitle} · ${BRAND_NAME}` },
  robots: EXERCISE_LINK_ROBOTS,
};

/**
 * F1 EJ-UL · 404 del link público `/e/<code>` (C-EJ6 «sin oráculo»). Lo dispara `notFound()` de la página para TODO
 * caso negativo que devuelve `getExerciseLinkView` como `null`: código desconocido o mal formado, compartido revocado,
 * ejercicio archivado, consultorio sin el módulo, suspendido o de baja, y rate limit. La MISMA página, el mismo texto
 * («Este ejercicio ya no está disponible») y el mismo status 404 en todos: no confirma que el código existió ni por qué
 * dejó de verse.
 *
 * Estático (sin sesión, cookies ni headers) y sin el nombre del consultorio: no lo sabe, y no tiene que saberlo.
 */
export default function ExerciseLinkNotFound() {
  return <ExerciseLinkUnavailable />;
}
