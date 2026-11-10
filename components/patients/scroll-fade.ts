/**
 * Fade de borde de una fila con scroll horizontal (puro). MB-1d lo escribió para las pestañas del perfil
 * (`tabsFadeState`, que ahora re-exporta esto); MB2-PAC lo reusa en la fila de orden de Pacientes (R-MB-24). Vive
 * aparte de `tabs-bar.tsx` para que el directorio no arrastre framer por un cálculo de tres números.
 */

/** Margen de los cálculos de overflow: el zoom deja subpíxeles que no son contenido escondido. */
const FADE_EPSILON = 1;

/** Qué bordes se desvanecen. Inicio = se scrolleó; final = queda contenido a la derecha. */
export function scrollFadeState(box: { scrollLeft: number; clientWidth: number; scrollWidth: number }): {
  start: boolean;
  end: boolean;
} {
  return {
    start: box.scrollLeft > FADE_EPSILON,
    end: box.scrollLeft + box.clientWidth < box.scrollWidth - FADE_EPSILON,
  };
}
