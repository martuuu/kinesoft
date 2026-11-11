/**
 * [PP-UIK] Entrada de página del portal sin framer (plan §33 §5.1): opacidad + 6 px en 160 ms.
 *
 * Va en `template.tsx` de W4 (`export default function Template({ children }) { return <PageEnter>{children}</PageEnter>; }`):
 * el template se vuelve a montar en cada navegación, el layout no, así que la barra y el header no parpadean y solo el
 * contenido entra. CSS puro: el server lo manda ya con la clase y no hay JS.
 *
 * `pressClass`: el `:active scale(.98)` de tarjetas y botones (prototipo «.press»), para sumarlo a un `className`.
 */
import type { ReactNode } from "react";
import s from "./page-enter.module.css";

export function PageEnter({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={className ? `${s.enter} ${className}` : s.enter}>{children}</div>;
}

export const pressClass: string = s.press;
