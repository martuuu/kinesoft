/**
 * [GA · LOAD-K] A4 «Órbita»: EL indicador de carga de la app (prototipo `brand-kit/prototipos/lab-1-logo`, A4, y
 * `lab-4-sistema/sistema.html` §08 «Carga»). El Sello C (`mk-a`) sin baldosa: la C en `currentColor` y el punto lima.
 * El punto guía y la C lo sigue, se estira y se recupera (1,5 s, loop).
 *
 * Por qué así:
 * - **Server-safe, sin "use client", sin framer** (C-F3, relevamiento LOAD-0 §4.1): lo montan los `loading.tsx` y los
 *   server components. Las animaciones son `@keyframes k-orbit-*` en `app/globals.css`; acá solo hay SVG.
 * - **El estado base es el final** (convención del prototipo): sin animación (reduce motion, CSS que no cargó) queda el
 *   logo quieto, que se lee junto a su texto («Cargando…»).
 * - **Siempre `aria-hidden`:** el texto lo pone quien lo usa (`Loading`, `PageSkeleton`, `busyText`).
 * - Dentro de un `Button` NO va: ahí la A4 la dibuja el CSS (`.k-btn[aria-busy="true"]::before`), sin tocar el JSX
 *   de los 252 `busy` existentes.
 *
 * Si D-GA-15 elige el monograma CO, cambian este SVG y los keyframes; los usos no.
 */
import type { CSSProperties } from "react";
import { cn } from "@/lib/cn";

export type OrbitMarkSize = 14 | 16 | 20 | 40;
/** `ink`: sobre una superficie clara u oscura (punto lima). `onFill`: sobre un relleno lima, donde el punto lima
 *  desaparecería: va navy. Otro color de punto: `--k-orbit-dot` en el contenedor. */
export type OrbitMarkTone = "ink" | "onFill";

export function OrbitMark({
  size = 16,
  tone = "ink",
  className,
  style,
}: {
  size?: OrbitMarkSize;
  tone?: OrbitMarkTone;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <svg
      className={cn("k-orbit", tone === "onFill" && "k-orbit-onfill", className)}
      style={style}
      viewBox="13 13 34 34"
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
    >
      <g transform="translate(29.4 30)">
        <g className="k-orbit-spin">
          <path className="k-orbit-c" d="M6.88 -9.83A12 12 0 1 0 6.88 9.83" />
          <g className="k-orbit-pen">
            <circle className="k-orbit-dot" cx="12" cy="0" r="4.4" />
          </g>
        </g>
      </g>
    </svg>
  );
}

/**
 * A4 + texto a la vista, para los «Cargando…» sueltos (relevamiento §4.1: 38 en 28 archivos, los adopta W2). No es
 * `role="status"`: una región viva montada junto con su texto no se anuncia (`save-button.tsx`); si hace falta
 * anunciar, la región la pone quien la usa, siempre montada.
 */
export function Loading({ label = "Cargando…", size = 16, className }: { label?: string; size?: OrbitMarkSize; className?: string }) {
  return (
    <span className={cn("k-loading", className)}>
      <OrbitMark size={size} />
      {label}
    </span>
  );
}
