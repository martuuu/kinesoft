/**
 * GA WEB-Z (unificación, INT-5 de la corrida 5) · Piezas del sitio de la marca que no dependen del CSS de ninguna
 * página: `cx`, el contador «01», «02»… y los tres trazos del kit de LAB-4 (`_fuente/parts.mjs`: `ARR`, `PLUS`,
 * `CHECK`). Antes cada página tenía su copia (features, home, segments y pricing); el dibujo era el mismo y solo
 * cambiaba dónde iban los atributos del trazo (en el `<svg>` o en el `<path>`), que no cambia lo que se ve: ninguna
 * hoja de estilos del sitio pisa `stroke` ni `stroke-width`.
 *
 * Lo que NO se unificó (el cierre, los botones, el titular por renglones y el rótulo): su color sale de la clase de
 * tono de la hoja de cada página (`.sky .fin`, `.claro .btn`, el lima de la oferta en la home) y llevarlos a una sola
 * pieza obliga a mudar y fusionar esas reglas. Queda anotado para WEB-Z.
 *
 * Server components sin estado ni CSS: los importan las cuatro (y la de Seguridad, por `segments/kit.tsx`).
 */

/** Une clases, salteando las vacías. */
export const cx = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(" ");

/** «01», «02»… */
export const nn = (i: number) => String(i + 1).padStart(2, "0");

const ICON = { viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", "aria-hidden": true, focusable: false } as const;

/** Flecha (`ARR`). Decorativa: el texto lo pone quien la usa. El tamaño, el CSS del contenedor. */
export function ArrowIcon() {
  return (
    <svg {...ICON} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2 8h11M9 3.5 13.5 8 9 12.5" />
    </svg>
  );
}

/** Más (`PLUS`): el ícono de las preguntas, que gira a «×» al abrir. */
export function PlusIcon() {
  return (
    <svg {...ICON} strokeWidth="2" strokeLinecap="round">
      <path d="M8 2v12M2 8h12" />
    </svg>
  );
}

/** Tilde (`CHECK`). */
export function CheckIcon() {
  return (
    <svg {...ICON} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 8.5 6.5 12 13 4.5" />
    </svg>
  );
}
