/**
 * F1 EJ-UL + DEC-PUB (decisión 6 de Martin, 13-nov; enmienda de C-EJ8) · árbol de la imagen para compartir de
 * `/e/<code>`: 1200×630 con los COLORES DEL CONSULTORIO (`Tenant.palette`, CF3b/ADR-038). Lo pinta `next/og` (satori)
 * desde `app/(booking)/e/[code]/opengraph-image.tsx`; vive acá para poder testear el árbol sin renderizar el PNG.
 *
 * Dos composiciones con la MISMA columna de texto a la izquierda (consultorio, «EJERCICIO», nombre, llamada a abrir):
 *   - **Con foto**: la miniatura JPEG del primer paso (la guarda DEC-OGU al subir la foto; `ogKeyFor`) en una tarjeta
 *     4:5 con marco blanco a la derecha, sobre una placa de color de la paleta girada (profundidad sin costo de bytes).
 *   - **Sin foto («mockup»)**: el ejercicio no tiene fotos, la miniatura falta (foto subida sin ella, Storage caído) o
 *     la imagen del catálogo global hizo pasar el tope a la ruta → una tarjeta que dibuja la hoja del link (foto de
 *     color con una mancuerna, renglones y fichitas abstractas). Nada de datos reales en la tarjeta: es decorado.
 *     (Si el que pasa el tope es un propio con miniatura, la ruta sirve la miniatura JPEG tal cual: foto siempre.)
 *
 * - Con `og = null` (código desconocido, revocado, rate limit…) → la imagen GENÉRICA, idéntica para todos: paleta de la
 *   plataforma (sky), ni el ejercicio ni el consultorio (C-EJ6 «sin oráculo»; la vista previa queda en el chat).
 * - Sin PHI ni `frequency` (ZA-6): solo nombre del ejercicio y del consultorio, como antes.
 * - Peso (medido en `[DEC-PUB]`, `dec-hallazgos.md`): el fondo y las formas son colores PLANOS, el degradé es
 *   vertical (cada fila es un color: el PNG lo comprime casi gratis) y las sombras son placas sin desenfoque. Con eso
 *   el «mockup» y la genérica pesan ~110-125 kB. Lo caro es la foto (~2 B por píxel con textura de cámara), por eso su
 *   caja es de 352×440 y no el alto entero; si igual pasa el tope, la ruta sirve la miniatura JPEG tal cual.
 * - Colores: `components/sede/sede-og.ts` (`sedeOgColors`, copia de los tokens de cada `[data-palette]` que un test
 *   compara con globals.css): satori no lee variables CSS ni `color-mix`.
 * - satori exige `display: flex` en todo nodo con más de un hijo.
 */
import { BRAND_NAME } from "@/lib/brand";
import { DEFAULT_PALETTE, type AppPalette } from "@/lib/brand-palettes";
import { clinicInitials } from "@/lib/portal-branding";
import { hexAlpha, sedeOgColors, type SedeOgColors } from "@/components/sede/sede-og";
import { EXERCISE_LINK_COPY } from "./view-logic";

export const EXERCISE_OG_SIZE = { width: 1200, height: 630 } as const;
/**
 * Headers de la respuesta de la OG. `ImageResponse` manda por defecto `public, immutable, max-age=31536000`: la CDN
 * guardaría un año la foto y el nombre de un compartido ya revocado bajo la URL del código. C-EJ6: `private, no-store`
 * y `noindex` también en esta respuesta (no hereda los de la página).
 * Claves en MINÚSCULA (DEC-ZG-1): `ImageResponse` arma `{ "cache-control": <default>, ...headers }`; con
 * «Cache-Control» quedaban dos claves y `Headers` las juntaba en `public, immutable, …, private, no-store`.
 */
export const EXERCISE_OG_HEADERS = {
  "cache-control": "private, no-store",
  "x-robots-tag": "noindex, nofollow",
} as const;

/**
 * Caja de la foto (4:5). Los píxeles de foto son lo único caro del PNG (el resto es plano): 352×440 = 155 k px. La
 * miniatura de DEC-OGU es una TARJETA 1200×630 con la foto nítida al centro (`EXERCISE_IMAGE_OG.photo`, 504×630);
 * `objectFit: "cover"` en una caja 4:5 muestra exactamente esa foto (centrada), achicada.
 */
export const EXERCISE_OG_PHOTO = { width: 352, height: 440 } as const;

export type ExerciseOgContent = {
  exerciseName: string;
  clinicName: string;
  /** `Tenant.palette` ya validada (`exerciseLinkPalette`): una de `ALL_PALETTES`. */
  palette: AppPalette;
  imageDataUri: string | null;
} | null;

/** La llamada del pie (igual en las dos composiciones y en la genérica). */
export const EXERCISE_LINK_OG_CTA = "Abrí el link para ver cómo se hace";

const NAVY_900 = "#0f1e33";
const WHITE = "#ffffff";

const clip = (t: string, max: number) => (t.length > max ? `${t.slice(0, max - 1)}…` : t);

/** Tamaño del nombre según el largo (columna de ~600 px): uno de 60 letras a 64 px ocupaba cuatro renglones. */
export function exerciseOgTitleSize(name: string): number {
  if (name.length <= 22) return 64;
  if (name.length <= 44) return 52;
  return 42;
}

function Dumbbell({ size, stroke }: { size: number; stroke: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24">
      <path
        d="M3 9.5V14M21 9.5V14M6 7v10M18 7v10M6 12h12"
        fill="none"
        stroke={stroke}
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Formas del fondo: un anillo grande arriba a la derecha, un halo del acento abajo a la izquierda y una «estela» de puntos. */
function Backdrop({ c }: { c: SedeOgColors }) {
  return (
    <div style={{ position: "absolute", top: 0, left: 0, width: 1200, height: 630, display: "flex" }}>
      <div
        style={{
          position: "absolute",
          top: -260,
          right: -200,
          width: 760,
          height: 760,
          borderRadius: 760,
          border: `2px solid ${hexAlpha("#ffffff", 0.09)}`,
        }}
      />
      <div
        style={{
          position: "absolute",
          top: -150,
          right: -90,
          width: 540,
          height: 540,
          borderRadius: 540,
          background: hexAlpha(c.s600, 0.28),
        }}
      />
      <div
        style={{
          position: "absolute",
          bottom: -260,
          left: -200,
          width: 620,
          height: 620,
          borderRadius: 620,
          background: hexAlpha(c.lime300, 0.07),
        }}
      />
      {[0, 1, 2, 3, 4].map((i) => (
        <div
          key={i}
          style={{
            position: "absolute",
            left: 640 + i * 18,
            top: 560 - i * 9,
            width: 8,
            height: 8,
            borderRadius: 8,
            background: hexAlpha(c.lime300, 0.35 + i * 0.12),
          }}
        />
      ))}
    </div>
  );
}

/** La foto del primer paso en una tarjeta con marco, sobre una placa de color girada. */
function PhotoCard({ src, c }: { src: string; c: SedeOgColors }) {
  const { width: w, height: h } = EXERCISE_OG_PHOTO;
  return (
    <div style={{ position: "relative", width: w + 20, height: h + 20, display: "flex" }}>
      <div
        style={{
          position: "absolute",
          top: 18,
          left: 30,
          width: w,
          height: h,
          borderRadius: 30,
          background: c.lime300,
          transform: "rotate(6deg)",
        }}
      />
      <div
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          width: w + 20,
          height: h + 20,
          padding: 10,
          borderRadius: 34,
          background: WHITE,
          boxShadow: `0 18px 0 ${hexAlpha("#000000", 0.18)}`,
          display: "flex",
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- satori: <img> es la única forma de pintar una imagen (la OG entera lleva su `alt`) */}
        <img src={src} alt="" width={w} height={h} style={{ width: w, height: h, borderRadius: 24, objectFit: "cover" }} />
      </div>
    </div>
  );
}

/** «Mockup»: la hoja del link dibujada (foto de color con la mancuerna, renglones y fichitas). Decorado, sin datos. */
function MockCard({ c }: { c: SedeOgColors }) {
  const W = 344;
  const bar = (width: number, alpha: number) => (
    <div style={{ width, height: 14, borderRadius: 14, background: hexAlpha(NAVY_900, alpha), display: "flex" }} />
  );
  return (
    <div style={{ position: "relative", width: W + 40, height: 500, display: "flex" }}>
      {/* Hoja de atrás: profundidad, en el claro de la paleta. */}
      <div
        style={{
          position: "absolute",
          top: 26,
          left: 38,
          width: W,
          height: 456,
          borderRadius: 32,
          background: hexAlpha(c.s200, 0.35),
          transform: "rotate(7deg)",
        }}
      />
      <div
        style={{
          position: "absolute",
          top: 10,
          left: 10,
          width: W,
          height: 470,
          borderRadius: 32,
          background: WHITE,
          boxShadow: `0 18px 0 ${hexAlpha("#000000", 0.18)}`,
          transform: "rotate(-3deg)",
          padding: 18,
          display: "flex",
          flexDirection: "column",
          gap: 16,
        }}
      >
        <div
          style={{
            width: W - 36,
            height: 300,
            borderRadius: 22,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            backgroundImage: `linear-gradient(150deg, ${c.s700} 0%, ${c.s600} 55%, ${c.s200} 130%)`,
          }}
        >
          <Dumbbell size={132} stroke={hexAlpha("#ffffff", 0.92)} />
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 10, paddingLeft: 4 }}>
          {bar(220, 0.82)}
          {bar(150, 0.22)}
        </div>
        <div style={{ display: "flex", gap: 10, paddingLeft: 4 }}>
          {[78, 96, 70].map((w, i) => (
            <div key={i} style={{ width: w, height: 34, borderRadius: 12, background: hexAlpha(c.s200, i === 0 ? 0.9 : 0.55), display: "flex" }} />
          ))}
        </div>
      </div>
    </div>
  );
}

export function exerciseOgElement(og: ExerciseOgContent) {
  const c = sedeOgColors(og?.palette ?? DEFAULT_PALETTE);
  const name = og ? clip(og.exerciseName, 90) : EXERCISE_LINK_COPY.genericTitle;
  const clinic = og ? clip(og.clinicName, 40) : BRAND_NAME;
  const initials = clinicInitials(og ? og.clinicName : BRAND_NAME) || "·";
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        position: "relative",
        backgroundImage: `linear-gradient(180deg, ${c.s800} 0%, ${c.s700} 100%)`,
        color: WHITE,
        fontFamily: "sans-serif",
      }}
    >
      <Backdrop c={c} />
      <div
        style={{
          position: "relative",
          width: 680,
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "64px 0 60px 72px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
          <div
            style={{
              width: 60,
              height: 60,
              borderRadius: 18,
              flexShrink: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              background: hexAlpha("#ffffff", 0.12),
              border: `1px solid ${hexAlpha("#ffffff", 0.28)}`,
              color: WHITE,
              fontSize: 22,
              fontWeight: 700,
            }}
          >
            {initials}
          </div>
          <div style={{ display: "flex", fontSize: 28, fontWeight: 600, color: c.s200, lineHeight: 1.2 }}>{clinic}</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 18, paddingRight: 24 }}>
          <div style={{ display: "flex", fontSize: 20, fontWeight: 700, letterSpacing: 4, color: c.lime300 }}>
            {EXERCISE_LINK_COPY.eyebrow.toLocaleUpperCase("es-AR")}
          </div>
          <div style={{ display: "flex", fontSize: exerciseOgTitleSize(name), fontWeight: 700, lineHeight: 1.08, letterSpacing: "-0.03em" }}>
            {name}
          </div>
        </div>
        <div style={{ display: "flex" }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 12,
              padding: "12px 24px",
              borderRadius: 999,
              background: c.lime300,
              color: NAVY_900,
              fontSize: 24,
              fontWeight: 700,
            }}
          >
            {EXERCISE_LINK_OG_CTA}
          </div>
        </div>
      </div>
      <div style={{ position: "relative", flex: 1, display: "flex", alignItems: "center", justifyContent: "center", paddingRight: 24 }}>
        {og?.imageDataUri ? <PhotoCard src={og.imageDataUri} c={c} /> : <MockCard c={c} />}
      </div>
    </div>
  );
}
