"use client";

/**
 * F1 EJ-GAL · puntos tipo píldora de la galería (C-EJ11).
 *
 * Son anclas `#<id del slide>`: sin JS el navegador lleva el slide a la vista dentro del track (scroll-snap hace el
 * resto). Con JS, `onPick` centra el slide con `scrollTo` y el CSS decide si es suave (reduced motion = instantáneo).
 * El activo lleva `aria-current="step"` (es el valor de ARIA para «paso actual de un proceso») y se dibuja como una
 * píldora más ancha: la transición de ancho/color está en `gallery.module.css`, solo con `no-preference`.
 * Área de toque 24 px de alto (WCAG 2.5.8) aunque el punto mida 6.
 */
import type { MouseEvent } from "react";
import s from "./gallery.module.css";

export type GalleryDotsProps = {
  count: number;
  active: number;
  /** id del slide i (el mismo que lleva el `<li>`). */
  idFor: (i: number) => string;
  onPick: (i: number) => void;
};

export function GalleryDots({ count, active, idFor, onPick }: GalleryDotsProps) {
  return (
    <div className={s.dots}>
      {Array.from({ length: count }, (_, i) => (
        <a
          key={i}
          href={`#${idFor(i)}`}
          className={s.dot}
          aria-label={`Ver paso ${i + 1}`}
          aria-current={i === active ? "step" : undefined}
          onClick={(e: MouseEvent) => {
            e.preventDefault();
            onPick(i);
          }}
        />
      ))}
    </div>
  );
}
