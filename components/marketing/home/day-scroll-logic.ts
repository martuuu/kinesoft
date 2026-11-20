/**
 * GA WEB-HOME-R · Lógica pura de «Un día en tu consultorio» atada al scroll. La usa la isla `day-scroll.tsx` y la
 * fijan los tests de `tests/unit/ga-home-day-scroll.test.ts` (la capa unit no tiene navegador).
 *
 * Sale tal cual del script del prototipo aprobado (`brand-kit/prototipos/lab-4-sistema/landing-home.html`, el bloque
 * que mueve `.day`): mismas constantes, misma curva y el mismo reparto del scroll entre el viaje de un panel y su
 * escena. Lo único que cambia es el corte a escritorio (ver `dayMode`).
 */

/** Cómo se recorre la sección. `""` = paneles apilados normales (sin isla, movimiento reducido o ventana muy baja). */
export type DayMode = "hz" | "deck" | "";

/**
 * Corte a escritorio: 1024 y no los 900 del prototipo. El CSS de la home pasa a la composición apilada por debajo de
 * 1024 (`--k-tablet-down`, MB2): una tira horizontal con paneles de una columna se vería rota entre 900 y 1023.
 */
export const HZ_MIN_W = 1024;
/** Alto mínimo para fijar la tira (el prototipo: 620) y para el mazo del celular (600). */
export const HZ_MIN_H = 620;
export const DECK_MIN_H = 600;

/**
 * Modo según la ventana (`innerWidth` / `innerHeight`, como el prototipo: `matchMedia` está en ratchet desde MB2).
 * Con movimiento reducido no hay modo: paneles apilados, escenas terminadas.
 */
export function dayMode(w: number, h: number, motion: boolean): DayMode {
  if (!motion) return "";
  if (w >= HZ_MIN_W) return h >= HZ_MIN_H ? "hz" : "";
  return h >= DECK_MIN_H ? "deck" : "";
}

/** Reparto del scroll, en «pantallas»: el viaje de un panel (MOVE), su escena (PLAY) y el respiro inicial (HEAD). */
export const MOVE = 1;
export const PLAY = 1.15;
export const HEAD = 0.3;
const TAIL = 0.2;

export const clamp = (v: number, a = 0, b = 1): number => Math.min(b, Math.max(a, v));
/** easeInOutQuad: el panel arranca y frena suave. */
export const ease = (t: number): number => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);

/** Largo total del recorrido, en unidades de la línea de tiempo, para `scrub` paneles después de la portada. */
export function hzUnits(scrub: number): number {
  return HEAD + scrub * (MOVE + PLAY) + TAIL;
}

/**
 * Alto de la sección en modo `hz`, en px: la línea de tiempo cuesta el 62 % de una pantalla por unidad, más la pantalla
 * que ocupa el marco fijo. Con 4 paneles y una ventana de 1000: 6642 px.
 */
export function hzSectionHeight(scrub: number, vh: number): number {
  return (hzUnits(scrub) * 0.62 + 1) * vh;
}

/** Avance (0 → 1) dentro de la sección fija, a partir de su `getBoundingClientRect().top` y su alto. */
export function hzProgress(top: number, height: number, vh: number): number {
  const run = height - vh;
  return run > 0 ? clamp(-top / run) : top < 0 ? 1 : 0;
}

export type HzPanel = {
  /** Entrada del panel (0 = afuera, a la derecha; 1 = en su lugar): corre el texto, las escenas y la hora. */
  e: number;
  /** Avance de sus escenas (`--p`) y de su tramo de la barra de progreso. */
  p: number;
};

/**
 * Cuadro de la tira para un avance `q` (0 → 1): cuánto se corrió (`x`, en anchos de ventana) y el estado de cada panel.
 * Un panel entra (MOVE) y después corre su escena (PLAY); la escena arranca a mitad del viaje para que llegue andando.
 */
export function hzFrame(q: number, scrub: number): { x: number; panels: HzPanel[] } {
  const t = clamp(q) * hzUnits(scrub) - HEAD;
  let x = 0;
  const panels: HzPanel[] = [];
  for (let i = 0; i < scrub; i++) {
    const s = i * (MOVE + PLAY);
    const e = ease(clamp((t - s) / MOVE));
    x += e;
    panels.push({ e, p: clamp((t - s - MOVE * 0.55) / (PLAY + MOVE * 0.3)) });
  }
  return { x, panels };
}

/**
 * Mazo del celular: el avance de la escena de un panel fijo. `top` = dónde quedaría el panel si no estuviera fijo
 * (el borde de arriba del separador que lo sigue, menos su alto); la escena corre mientras el separador sube.
 */
export function deckProgress(top: number, holdHeight: number, vh: number): number {
  return clamp((vh * 0.3 - top) / (vh * 0.3 + holdHeight * 0.8));
}

/** «08:07» → minutos y vuelta. El reloj de cada panel corre los 3 minutos anteriores a su hora mientras pasa la escena. */
export function clockAt(end: string, p: number): string {
  const [h, m] = end.split(":").map(Number);
  const to = h * 60 + m;
  const from = to - 3;
  const now = from + Math.floor((to - from) * clamp(p * 1.25));
  return `${String(Math.floor(now / 60)).padStart(2, "0")}:${String(now % 60).padStart(2, "0")}`;
}
