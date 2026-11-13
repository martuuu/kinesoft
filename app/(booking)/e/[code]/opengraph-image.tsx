import { headers } from "next/headers";
import { ImageResponse } from "next/og";
import { clientIp } from "@/lib/client-ip";
import { exerciseOgImageDataUri, getExerciseLinkOg } from "@/lib/public-exercise-link-internal";
import { EXERCISE_OG_HEADERS, exerciseOgElement } from "@/components/exercise-link/og";

/**
 * F1 EJ-UL · imagen para compartir `/e/<code>` (C-EJ8): la vista previa de WhatsApp (el texto armado de C-EJ9 no
 * lleva la foto; la pone esta imagen). PNG 1200×630 con la primera foto del ejercicio, su nombre y el del consultorio.
 *
 * - `getExerciseLinkOg` (EJ-PUB) baja la primera foto por el canal service y la re-lee por magic bytes; acá se pasa a
 *   data URI (satori no lee WEBP ni URLs firmadas de Storage). Comparte el cupo de 60/min/IP con la página.
 * - Código inválido, revocado, rate limit o cualquier otro negativo → `null` → la imagen GENÉRICA, idéntica para todos
 *   (sin ejercicio ni consultorio): la imagen no confirma que el código existió.
 * - **Headers propios**: `ImageResponse` manda por defecto `public, immutable, max-age=31536000`. Con eso la CDN
 *   guardaría un año la foto y el nombre de un compartido ya revocado bajo su URL (la del código). Va
 *   `private, no-store` (C-EJ6) y `X-Robots-Tag` también acá: es otra respuesta, no hereda los de la página.
 * - Nunca se loguea el código.
 */
export const dynamic = "force-dynamic";
export const alt = "Ejercicio compartido";
// Literal (no `EXERCISE_OG_SIZE`): Next lee `size` de este módulo para el `og:image:width/height`; = `EXERCISE_OG_SIZE` ([EJ-UL3]).
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default async function ExerciseLinkOpengraphImage({ params }: { params: { code: string } }) {
  const og = await getExerciseLinkOg(params.code, clientIp(headers()));
  const content = og
    ? { exerciseName: og.exerciseName, clinicName: og.clinicName, imageDataUri: og.image ? exerciseOgImageDataUri(og.image) : null }
    : null;
  return new ImageResponse(exerciseOgElement(content), { ...size, headers: { ...EXERCISE_OG_HEADERS } });
}
