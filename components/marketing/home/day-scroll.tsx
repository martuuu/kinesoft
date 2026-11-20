"use client";

import {
  clockAt,
  dayMode,
  deckProgress,
  hzFrame,
  hzProgress,
  hzSectionHeight,
  type DayMode,
} from "./day-scroll-logic";

/**
 * GA WEB-HOME-R · La isla de «Un día en tu consultorio»: lo que en el prototipo aprobado hacía su script propio
 * (`landing-home.html`, el bloque que mueve `.day`). No es un componente de React: la carga `Reveal` con un `import()`
 * diferido (después de `requestIdleCallback`) y solo si la página tiene `[data-day]`, así no suma al JS inicial de `/`.
 *
 * Qué hace:
 *  - **Escritorio (≥ 1024 × 620):** pone `html.day-hz`. El CSS fija el marco (`position: sticky`) y la isla da el alto
 *    de la sección, corre la tira en horizontal con el scroll, entra cada panel (texto, escenas y hora), avanza sus
 *    escenas (`--p`) y llena la barra de progreso.
 *  - **Celular / tablet con alto suficiente:** pone `html.day-deck`. El CSS fija cada panel arriba y el siguiente lo
 *    tapa (mazo); la isla avanza la escena del panel fijo.
 *  - **Sin modo** (movimiento reducido, ventana baja, sin JS): no toca nada. Los paneles quedan apilados y las escenas
 *    terminadas o corriendo una vez al entrar (`play()`).
 *
 * El movimiento reducido no se lee con `matchMedia` (ratchet de MB2): el CSS de la home le da `scroll-margin-bottom:
 * 1px` a la sección solo dentro de `prefers-reduced-motion: no-preference`, y la isla mira ese valor. Las reglas que
 * fijan y mueven también viven ahí adentro: aunque la isla se equivocara, con movimiento reducido no se fija nada.
 *
 * Todo lo que escribe es estilo en línea (alto de la sección, `transform`, `--p`) y texto del reloj; al desmontar lo
 * borra y saca la clase del `<html>`. No esconde nada: el estado sin isla es la página entera.
 */

const HZ = "day-hz";
const DECK = "day-deck";

type Panel = {
  el: HTMLElement;
  /** El separador que lo sigue en el mazo. */
  hold: HTMLElement | null;
  /** Contenedor de las escenas: recibe `--p`. */
  sc: HTMLElement | null;
  txt: HTMLElement | null;
  hr: HTMLElement | null;
  clocks: Array<{ el: HTMLElement; end: string }>;
};

export function mountDayScroll(day: HTMLElement): () => void {
  const root = document.documentElement;
  const found = day.querySelector<HTMLElement>("[data-day-track]");
  if (!found) return () => {};
  const track: HTMLElement = found;
  const panels: Panel[] = Array.from(track.querySelectorAll<HTMLElement>("[data-scrub]")).map((el) => {
    const next = el.nextElementSibling;
    return {
      el,
      hold: next instanceof HTMLElement && next.hasAttribute("data-hold") ? next : null,
      sc: el.querySelector<HTMLElement>("[data-e='sc']"),
      txt: el.querySelector<HTMLElement>("[data-e='txt']"),
      hr: el.querySelector<HTMLElement>("[data-e='hr']"),
      clocks: Array.from(el.querySelectorAll<HTMLElement>("[data-clock]")).map((c) => ({
        el: c,
        end: c.dataset.clock ?? "",
      })),
    };
  });
  const segs = Array.from(day.querySelectorAll<HTMLElement>("[data-day-prog] > i > span"));
  let mode: DayMode = "";
  let raf = 0;
  let lastH = 0;

  const setP = (pn: Panel, p: number) => {
    pn.sc?.style.setProperty("--p", p.toFixed(3));
    for (const c of pn.clocks) {
      const t = clockAt(c.end, p);
      if (c.el.textContent !== t) c.el.textContent = t;
    }
  };
  const setE = (pn: Panel, e: number) => {
    // Lo mismo que `--e` del prototipo, escrito como `transform` (una variable propia no podría leerse en el CSS:
    // `[P0-S04a]` exige que toda `var()` esté en globals.css). En 1 no queda ningún `transform` puesto.
    const k = 1 - e;
    const tr = (px: string) => (k > 0.0005 ? `translate3d(${px},0,0)` : "");
    if (pn.txt) pn.txt.style.transform = tr(`${(k * 220).toFixed(1)}px`);
    if (pn.sc) pn.sc.style.transform = tr(`${(k * 460).toFixed(1)}px`);
    if (pn.hr) pn.hr.style.transform = `translate3d(${(k * 34 - 4).toFixed(2)}%,0,0)`;
  };
  const clear = () => {
    track.style.transform = "";
    day.style.height = "";
    for (const pn of panels) {
      pn.sc?.style.removeProperty("--p");
      if (pn.txt) pn.txt.style.transform = "";
      if (pn.sc) pn.sc.style.transform = "";
      if (pn.hr) pn.hr.style.transform = "";
      for (const c of pn.clocks) c.el.textContent = c.end;
    }
    for (const s of segs) s.style.transform = "";
  };

  const motion = () => getComputedStyle(day).scrollMarginBottom === "1px";

  function update() {
    raf = 0;
    const vh = window.innerHeight;
    if (mode === "hz") {
      const r = day.getBoundingClientRect();
      const { x, panels: fr } = hzFrame(hzProgress(r.top, r.height, vh), panels.length);
      panels.forEach((pn, i) => {
        setE(pn, fr[i].e);
        setP(pn, fr[i].p);
        if (segs[i]) segs[i].style.transform = `scaleX(${fr[i].p.toFixed(3)})`;
      });
      track.style.transform = `translate3d(${(-x * window.innerWidth).toFixed(1)}px,0,0)`;
    } else if (mode === "deck") {
      for (const pn of panels) {
        if (!pn.hold) continue;
        const top = pn.hold.getBoundingClientRect().top - pn.el.offsetHeight;
        setP(pn, deckProgress(top, pn.hold.offsetHeight, vh));
      }
    }
  }

  function layout() {
    const m = dayMode(window.innerWidth, window.innerHeight, motion());
    if (m !== mode) {
      root.classList.remove(HZ, DECK);
      clear();
      if (m) root.classList.add(m === "hz" ? HZ : DECK);
      mode = m;
    }
    // El alto solo se reescribe si cambió (en el celular la barra del navegador dispara `resize` al scrollear).
    const h = mode === "hz" ? Math.round(hzSectionHeight(panels.length, window.innerHeight)) : 0;
    if (h !== lastH) {
      day.style.height = h ? `${h}px` : "";
      lastH = h;
    }
    update();
  }

  const onScroll = () => {
    if (!raf) raf = requestAnimationFrame(update);
  };
  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", layout);
  layout();

  return () => {
    window.removeEventListener("scroll", onScroll);
    window.removeEventListener("resize", layout);
    if (raf) cancelAnimationFrame(raf);
    root.classList.remove(HZ, DECK);
    clear();
  };
}
