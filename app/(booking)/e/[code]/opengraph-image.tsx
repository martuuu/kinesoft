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

/**
 * EJ-E2E-2 (F1 W3): con una foto con entropía de cámara el PNG pesó 854 kB (con la sintética lisa del E2E, 264); por
 * encima de ~300 kB WhatsApp no muestra la imagen de la vista previa. `next/og` no emite JPEG y el peso escala con los
 * píxeles de la foto (504×630), así que si se pasa sale la versión sin foto (nombre + consultorio): la vista previa
 * siempre aparece. El doble render solo pasa con fotos pesadas y la ruta ya tiene el cupo de 60/min/IP. La alternativa
 * con foto siempre (miniatura JPEG guardada al subir, enmienda de C-EJ8) queda para F1b: decide Martin.
 */
const OG_MAX_BYTES = 280 * 1024;

export default async function ExerciseLinkOpengraphImage({ params }: { params: { code: string } }) {
  const og = await getExerciseLinkOg(params.code, clientIp(headers()));
  const content = og
    ? { exerciseName: og.exerciseName, clinicName: og.clinicName, imageDataUri: og.image ? exerciseOgImageDataUri(og.image) : null }
    : null;
  const opts = { ...size, headers: { ...EXERCISE_OG_HEADERS } };
  if (!content?.imageDataUri) return new ImageResponse(exerciseOgElement(content), opts);
  const png = await new ImageResponse(exerciseOgElement(content), opts).arrayBuffer();
  if (png.byteLength <= OG_MAX_BYTES) {
    return new Response(png, { headers: { "Content-Type": "image/png", ...EXERCISE_OG_HEADERS } });
  }
  return new ImageResponse(exerciseOgElement({ ...content, imageDataUri: null }), opts);
}
