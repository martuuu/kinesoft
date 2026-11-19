import type { CSSProperties } from "react";
import s from "./motion.module.css";

/**
 * GA WEB-0 D (plan «GA» §5.2) · Props de movimiento para los componentes de servidor de la landing.
 *
 * Cada función devuelve las props que se esparcen en el elemento (`<p {...rv({ fade: true })}>`): la clase de
 * `motion.module.css`, el turno del escalonado y, salvo en `now`, el atributo que la isla `Reveal` observa. Van juntos
 * a propósito: una clase sin su atributo no esconde nada (ver la cabecera del CSS) y un atributo sin su clase no anima.
 *
 * No es `"use client"`: se llama desde server components y no suma JS. El único JS de todo esto es la isla.
 *
 * `now` es para la primera pantalla: la entrada corre sola al montar (CSS puro), sin esperar a la isla. Cuidado con
 * el titular que es el LCP: con `rise({ now: true })` el texto arranca fuera de su máscara y el navegador puede medir
 * el LCP en otro elemento; WEB-2 lo decide mirando la medición, no acá.
 */

type MotionProps = {
  className: string;
  style?: CSSProperties;
  "data-rv"?: "";
  "data-play"?: "";
};

type Common = {
  /** Turno en la entrada escalonada (0 = primero). 70 ms por paso; 90 ms entre renglones de un titular. */
  i?: number;
  /** Primera pantalla: entra al montar, sin esperar al scroll ni a la isla. */
  now?: boolean;
  /** Clases propias del elemento, que se suman. */
  className?: string;
};

const cx = (...parts: Array<string | false | undefined>) => parts.filter(Boolean).join(" ");

// `--rv-i` solo si hace falta: el default (0) está en `:root`.
const step = (i: number | undefined): CSSProperties | undefined =>
  i ? ({ "--rv-i": i } as CSSProperties) : undefined;

/** Pieza que aparece: sube 34 px y se funde; con `fade`, solo se funde (rótulos y textos cortos). */
export function rv({ i, now, className, fade }: Common & { fade?: boolean } = {}): MotionProps {
  return {
    className: cx(s.rv, fade && s.fade, now && s.now, className),
    style: step(i),
    ...(now ? {} : { "data-rv": "" as const }),
  };
}

/**
 * Titular que sube por máscara, renglón por renglón. Va en el `<h1>`/`<h2>`; cada renglón es
 * `<span {...riseLine(n)}><span>texto</span></span>` (el `span` de adentro es el que se mueve) y el punto final lleva
 * `className={RISE_DOT}`.
 */
export function rise({ i, now, className }: Common = {}): MotionProps {
  return {
    className: cx(s.rise, now && s.now, className),
    style: step(i),
    ...(now ? {} : { "data-rv": "" as const }),
  };
}

/** Renglón `n` (desde 0) de un titular `rise()`. */
export function riseLine(n: number): { className: string; style?: CSSProperties } {
  return { className: s.ln, style: step(n) };
}

/** Clase del punto final de un titular `rise()`: cae con rebote cuando terminó de subir su renglón. */
export const RISE_DOT: string = s.dot;

/**
 * Raíz de una escena de producto que es función de `--p`: el avance corre de 0 a 1 una vez (2,6 s) cuando la escena
 * entra en pantalla, o al montar con `now`. Las piezas leen `var(--p)` en el CSS de la escena.
 */
export function play({ now, className }: Pick<Common, "now" | "className"> = {}): MotionProps {
  return {
    className: cx(s.play, now && s.now, className),
    ...(now ? {} : { "data-play": "" as const }),
  };
}
