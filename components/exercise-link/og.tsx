/**
 * F1 EJ-UL · árbol de la imagen para compartir de `/e/<code>` (C-EJ8): 1200×630, la primera foto del ejercicio a la
 * izquierda (4:5 exacto: 504×630), el nombre del ejercicio y el del consultorio a la derecha. Lo pinta `next/og`
 * (satori) desde `app/(booking)/e/[code]/opengraph-image.tsx`; vive acá para poder testear el árbol sin renderizar
 * el PNG.
 *
 * - Con `og = null` (código desconocido, revocado, rate limit…) → la imagen GENÉRICA, idéntica para todos: ni el
 *   ejercicio ni el consultorio (C-EJ6 «sin oráculo»; la vista previa queda en el chat).
 * - La foto llega como data URI (`exerciseOgImageDataUri`: JPEG o PNG ya re-leídos por magic bytes; satori no lee
 *   WEBP). Sin foto, el lugar lo ocupa un bloque de color con una mancuerna.
 * - Colores copiados de los tokens de `app/globals.css` (sky/navy/lime base): satori no lee variables CSS.
 * - satori exige `display: flex` en todo nodo con más de un hijo.
 */
import { BRAND_NAME } from "@/lib/brand";
import { clinicInitials } from "@/lib/portal-branding";
import { EXERCISE_LINK_COPY } from "./view-logic";

export const EXERCISE_OG_SIZE = { width: 1200, height: 630 } as const;
/**
 * Headers de la respuesta de la OG. `ImageResponse` manda por defecto `public, immutable, max-age=31536000`: la CDN
 * guardaría un año la foto y el nombre de un compartido ya revocado bajo la URL del código. C-EJ6: `private, no-store`
 * y `noindex` también en esta respuesta (no hereda los de la página).
 */
export const EXERCISE_OG_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow",
} as const;
/** Ancho de la foto: 4:5 sobre el alto entero (630 × 4/5). */
const PHOTO_W = 504;

const C = {
  navy900: "#0f1e33",
  sky700: "#1f4fbe",
  sky500: "#5e92cc",
  sky200: "#d2e2f4",
  lime300: "#c8f564",
  white: "#ffffff",
} as const;

export type ExerciseOgContent = { exerciseName: string; clinicName: string; imageDataUri: string | null } | null;

const clip = (t: string, max: number) => (t.length > max ? `${t.slice(0, max - 1)}…` : t);

/** Tamaño del nombre según el largo: uno de 60 letras a 68 px ocupaba cuatro renglones y tapaba el pie. */
function titleSize(name: string): number {
  if (name.length <= 22) return 68;
  if (name.length <= 44) return 56;
  return 46;
}

function Dumbbell() {
  return (
    <svg width="168" height="168" viewBox="0 0 24 24">
      <path
        d="M3 9.5V14M21 9.5V14M6 7v10M18 7v10M6 12h12"
        fill="none"
        stroke="rgba(255, 255, 255, 0.92)"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function exerciseOgElement(og: ExerciseOgContent) {
  const name = og ? clip(og.exerciseName, 90) : EXERCISE_LINK_COPY.genericTitle;
  const clinic = og ? clip(og.clinicName, 44) : BRAND_NAME;
  const initials = clinicInitials(og ? og.clinicName : BRAND_NAME) || "·";
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        background: C.navy900,
        color: C.white,
        fontFamily: "sans-serif",
      }}
    >
      {og?.imageDataUri ? (
        // eslint-disable-next-line @next/next/no-img-element -- satori: <img> es la única forma de pintar una imagen (la OG entera lleva su `alt`)
        <img
          src={og.imageDataUri}
          alt=""
          width={PHOTO_W}
          height={630}
          style={{ width: PHOTO_W, height: 630, objectFit: "cover", flexShrink: 0 }}
        />
      ) : (
        <div
          style={{
            width: PHOTO_W,
            height: 630,
            flexShrink: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            backgroundImage: `linear-gradient(150deg, ${C.sky700}, ${C.sky500})`,
          }}
        >
          <Dumbbell />
        </div>
      )}
      <div
        style={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "64px 64px 60px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
          <div
            style={{
              width: 56,
              height: 56,
              borderRadius: 16,
              flexShrink: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              background: og ? C.sky700 : C.lime300,
              color: og ? C.white : C.navy900,
              fontSize: 22,
              fontWeight: 700,
            }}
          >
            {initials}
          </div>
          <div style={{ display: "flex", fontSize: 30, fontWeight: 600, color: C.sky200, lineHeight: 1.2 }}>{clinic}</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          <div style={{ display: "flex", fontSize: 22, fontWeight: 700, letterSpacing: 4, color: C.lime300 }}>
            {EXERCISE_LINK_COPY.eyebrow.toLocaleUpperCase("es-AR")}
          </div>
          <div style={{ display: "flex", fontSize: titleSize(name), fontWeight: 700, lineHeight: 1.08, letterSpacing: "-0.03em" }}>
            {name}
          </div>
        </div>
        <div style={{ display: "flex", fontSize: 26, color: C.sky200 }}>Abrí el link para ver cómo se hace</div>
      </div>
    </div>
  );
}
