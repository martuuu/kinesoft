/**
 * MB2-NAV (C-MB2-NAV, D-MB2-1 enmendada por E2): reducer puro de «Ocultar al scrollear» de la barra inferior.
 *
 * Por qué así y no con IntersectionObserver o un umbral fijo: la Secretaria scrollea la agenda del día con el pulgar
 * en ráfagas de pocos px; con un umbral por evento la barra parpadeaba (cada evento chico la mostraba y la ocultaba).
 * Se ACUMULA el desplazamiento en la misma dirección y recién al pasar el umbral cambia; un cambio de dirección
 * reinicia la cuenta. Umbrales del prototipo aprobado (`design_source/mb2/shared.js`, `wireBnav`):
 *   - arriba de y=56 (el alto de la barra superior del celular) nunca se oculta: ahí se está leyendo el encabezado;
 *   - se oculta tras 24 px hacia abajo: un toque que mueve la lista 10 px no la esconde;
 *   - vuelve con 8 px hacia arriba: el gesto de «quiero la barra» es corto y tiene que responder enseguida;
 *   - a 24 px del final vuelve: al terminar la lista la barra no tiene que quedar escondida sobre el último turno.
 * El prototipo usaba 72 px del final; el contrato (C-MB2-NAV) fija 24 y manda el contrato.
 *
 * Con reduced motion nunca se oculta (D-MB2-1): ocultarse sin animación es un salto, y con animación no se puede.
 * El scroll horizontal (o mayormente horizontal: tiras de chips, la grilla de la semana) no cuenta.
 *
 * Puro y sin DOM: lo usa el controlador diferido `components/layout/bottom-nav-autohide.ts`. No lo importa la barra
 * (está en el first load de todas las rutas del equipo): baja recién en el celular con la opción prendida.
 */

export const AUTOHIDE = { topZone: 56, hideAfter: 24, showAfter: 8, endZone: 24 } as const;

/** `acc` = desplazamiento acumulado en la dirección actual (positivo = hacia abajo). */
export type AutohideState = { hidden: boolean; acc: number };
export const AUTOHIDE_INITIAL: AutohideState = Object.freeze({ hidden: false, acc: 0 }) as AutohideState;

/** Una muestra de scroll de UN scroller: su posición vertical, el delta desde la anterior y sus medidas. */
export type ScrollSample = {
  y: number;
  dy: number;
  dx: number;
  /** Alto visible del scroller (`innerHeight` para la página, `clientHeight` para uno interno). */
  viewportHeight: number;
  scrollHeight: number;
};

const SHOWN: AutohideState = AUTOHIDE_INITIAL;

/**
 * Próximo estado. Devuelve el MISMO objeto cuando la muestra no cuenta (horizontal o sin movimiento) o cuando nada
 * cambia: el controlador compara por identidad y no toca el `<html>` en cada evento.
 */
export function autohideStep(s: AutohideState, e: ScrollSample, opts: { reducedMotion: boolean }): AutohideState {
  if (opts.reducedMotion) return s.hidden || s.acc !== 0 ? SHOWN : s;
  // Horizontal (o diagonal mayormente horizontal): ni oculta ni muestra, ni toca lo acumulado.
  if (e.dy === 0 || Math.abs(e.dx) > Math.abs(e.dy)) return s;
  const nearTop = e.y <= AUTOHIDE.topZone;
  const nearEnd = e.y + e.viewportHeight >= e.scrollHeight - AUTOHIDE.endZone;
  if (nearTop || nearEnd) return s.hidden || s.acc !== 0 ? SHOWN : s;
  if (e.dy > 0) {
    const acc = s.acc > 0 ? s.acc + e.dy : e.dy;
    return { hidden: s.hidden || acc >= AUTOHIDE.hideAfter, acc };
  }
  const acc = s.acc < 0 ? s.acc + e.dy : e.dy;
  return { hidden: s.hidden && acc > -AUTOHIDE.showAfter, acc };
}
