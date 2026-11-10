"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { scrollFadeState } from "./scroll-fade";

/**
 * MB2-PAC (R-MB-24): la fila «Ordenar / Cobertura / Ver archivados» de Pacientes. Bajo 768 es una sola línea con
 * scroll horizontal (MB-1d) y cortaba «Más recient…» sin ninguna pista de que había más. Este envoltorio prende
 * `data-fade-start` / `data-fade-end` según el overflow real (el CSS pinta la máscara: `.sortRow[data-fade-*]`). El SSR
 * sale sin fade (no se sabe el ancho); prenderlo después es solo una máscara, no mueve layout. Los hijos siguen siendo
 * los del Server Component de la página.
 */
export function ScrollFadeRow({
  className,
  style,
  children,
}: {
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [fade, setFade] = useState({ start: false, end: false });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const next = scrollFadeState(el);
      setFade((prev) => (prev.start === next.start && prev.end === next.end ? prev : next));
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    ro?.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      ro?.disconnect();
    };
  }, []);
  return (
    <div
      ref={ref}
      className={className}
      style={style}
      data-testid="patients-sort-row"
      data-fade-start={fade.start ? "" : undefined}
      data-fade-end={fade.end ? "" : undefined}
    >
      {children}
    </div>
  );
}
