import { headers } from "next/headers";
import { ImageResponse } from "next/og";
import { clientIp } from "@/lib/client-ip";
import { exerciseOgImageDataUri, getExerciseLinkOg } from "@/lib/public-exercise-link-internal";
import { EXERCISE_OG_HEADERS, exerciseOgElement, type ExerciseOgContent } from "@/components/exercise-link/og";

/**
 * F1 EJ-UL + DEC-PUB · imagen para compartir `/e/<code>` (C-EJ8, enmendado por la decisión 6 de Martin del 13-nov):
 * la vista previa de WhatsApp (el texto armado de C-EJ9 no lleva la foto; la pone esta imagen). 1200×630 con los
 * colores del consultorio, el nombre del ejercicio y el del consultorio.
 *
 * - `getExerciseLinkOg` (EJ-PUB) devuelve la paleta y, si hay, la imagen: la MINIATURA JPEG de la primera foto de un
 *   propio (`card`, la guarda DEC-OGU al subir) o la primera imagen del catálogo global (`catalog`), ya re-leídas por
 *   magic bytes; acá van como data URI (satori no lee WEBP ni URLs firmadas). Comparte el cupo de 60/min/IP con la página.
 * - Código inválido, revocado, rate limit o cualquier otro negativo → `null` → la imagen GENÉRICA, idéntica para todos
 *   (sin ejercicio ni consultorio, con la paleta de la plataforma): la imagen no confirma que el código existió.
 * - **Headers propios**: `ImageResponse` manda por defecto `public, immutable, max-age=31536000`. Con eso la CDN
 *   guardaría un año la foto y el nombre de un compartido ya revocado bajo su URL (la del código). Va
 *   `private, no-store` (C-EJ6) y `X-Robots-Tag` también acá: es otra respuesta, no hereda los de la página.
 * - Sin PHI ni `frequency` (ZA-6): la imagen solo lleva los dos nombres.
 * - Nunca se loguea el código.
 */
export const dynamic = "force-dynamic";
export const alt = "Ejercicio compartido";
// Literal (no `EXERCISE_OG_SIZE`): Next lee `size` de este módulo para el `og:image:width/height`; = `EXERCISE_OG_SIZE` ([EJ-UL3]).
export const size = { width: 1200, height: 630 };
/**
 * El tipo que anuncia `og:image:type`. Casi siempre es PNG (`next/og`); cuando sale la miniatura tal cual es JPEG
 * (abajo). Los crawlers de las vistas previas leen los bytes, no este meta (DEC-PUB-H en `dec-hallazgos.md`).
 */
export const contentType = "image/png";

/**
 * Tope del PNG compuesto (la red: WhatsApp no muestra la imagen de la vista previa por encima de ~300 kB; meta ≤ 200).
 * El PNG crece con los píxeles de foto (~2 B por píxel con textura de cámara; EJ-E2E-2 midió 854 kB con la foto entera
 * a 504×630). Con la caja de 352×440 una foto lisa entra (~140-240 kB) y una con mucha textura no. Si pasa:
 *   - propio con miniatura → se sirve la MINIATURA JPEG tal cual (≤ 200 KiB por contrato de DEC-OGU: foto siempre;
 *     es la foto sobre su propio fondo desenfocado, sin nombres: los nombres van en `og:title`, debajo de la imagen);
 *   - imagen del catálogo global → la misma composición con el «mockup» (no hay miniatura que servir).
 * Si satori no puede pintar la imagen (bytes raros que pasaron el sniff), lo mismo: nunca un 500 en la vista previa.
 */
const OG_MAX_BYTES = 280 * 1024;

export default async function ExerciseLinkOpengraphImage({ params }: { params: { code: string } }) {
  const og = await getExerciseLinkOg(params.code, clientIp(headers()));
  const opts = { ...size, headers: { ...EXERCISE_OG_HEADERS } };
  if (!og) return new ImageResponse(exerciseOgElement(null), opts);

  const content: NonNullable<ExerciseOgContent> = {
    exerciseName: og.exerciseName,
    clinicName: og.clinicName,
    palette: og.palette,
    imageDataUri: og.image ? exerciseOgImageDataUri(og.image) : null,
  };
  if (!og.image || !content.imageDataUri) return new ImageResponse(exerciseOgElement(content), opts);

  let png: ArrayBuffer | null = null;
  try {
    png = await new ImageResponse(exerciseOgElement(content), opts).arrayBuffer();
  } catch {
    png = null;
  }
  if (png && png.byteLength <= OG_MAX_BYTES) {
    return new Response(png, { headers: { "Content-Type": "image/png", ...EXERCISE_OG_HEADERS } });
  }
  if (og.image.source === "card") {
    // Copia a un `Uint8Array<ArrayBuffer>` (lo que tipa `BodyInit`); ≤ 200 KiB por contrato.
    return new Response(new Uint8Array(og.image.bytes), { headers: { "Content-Type": og.image.mime, ...EXERCISE_OG_HEADERS } });
  }
  return new ImageResponse(exerciseOgElement({ ...content, imageDataUri: null }), opts);
}
