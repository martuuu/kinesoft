import type { ReactNode } from "react";
import Link from "next/link";
import { isHardNavHref } from "@/components/marketing/site-header";
import { gaAttrs, type GaCta } from "@/lib/analytics/events";
import { ArrowIcon, cx } from "@/components/marketing/kit/parts";
import { RISE_DOT, rise, riseLine, rv } from "@/components/marketing/motion";
import s from "./home.module.css";

/**
 * GA WEB-2 HOME · piezas chicas de la home: el titular por renglones, el rótulo, los dos botones y el distintivo.
 * Server components sin estado: cero JS propio. Diseño: `_fuente/parts.mjs` de LAB-4 (`lines`, `cta`, `.kick`).
 *
 * Por qué la home tiene las suyas y no usa las de `features/parts.tsx` o `segments/kit.tsx`: en esas el color del punto
 * final y de los botones depende de la clase de tono de SU módulo de CSS (`.sky .fin`, `.claro .btn`), y la home suma
 * un quinto tono, el lima de la oferta, que ninguna de las dos tiene. Lo que no depende de un CSS (`cx`, `nn`, los
 * íconos) sale de `components/marketing/kit/parts.tsx` (WEB-Z, INT-5).
 */

export { cx, nn } from "@/components/marketing/kit/parts";

/** Los cinco fondos de la home. El lima es solo de la oferta: un bloque lima fuerte por página. */
export type Tone = "sky" | "navy" | "claro" | "app" | "lima";

/** Clase de fondo y tintas de una sección. */
export const tone = (t: Tone): string => s[t];

/** Rótulo chico en mono con el punto del logo adelante. */
export function Kicker({ children }: { children: ReactNode }) {
  return <p {...rv({ fade: true, className: cx(s.mono, s.kick) })}>{children}</p>;
}

/** El punto del logo como punto final (decorativo: el lector no lo anuncia). */
export function Fin({ className }: { className?: string }) {
  return <i className={cx(s.fin, className)} aria-hidden="true" />;
}

/**
 * Titular que sube por máscara, renglón por renglón, con el punto del logo al final. Los renglones van separados por un
 * espacio real: el lector de pantalla y quien copia el texto leen una sola frase.
 *
 * No usa `now` ni en el hero: la isla `Reveal` deja quieto lo que ya estaba a la vista al cargar (el `<h1>` es el LCP y
 * no se mueve si se llega desde un buscador) y lo anima en la navegación interna. `outline` = renglón en contorno.
 */
export function Titular({
  as: Tag = "h2",
  lines,
  className,
  id,
  outline,
}: {
  as?: "h1" | "h2";
  lines: readonly string[];
  className: string;
  id?: string;
  /** Índice del renglón que va en contorno (el «consultorio» de «Un día»). */
  outline?: number;
}) {
  return (
    <Tag id={id} {...rise({ className })}>
      {lines.map((line, n) => (
        <span key={n}>
          {n > 0 ? " " : null}
          <span {...riseLine(n)}>
            <span>
              {n === outline ? <span className={s.outline}>{line}</span> : line}
              {n === lines.length - 1 ? <Fin className={RISE_DOT} /> : null}
            </span>
          </span>
        </span>
      ))}
    </Tag>
  );
}

/** Botón principal: píldora con la flecha en su círculo. `ink` = el oscuro, para los fondos claros y el lima. */
export function Cta({
  href,
  ink = false,
  cta,
  location,
  children,
}: {
  href: string;
  ink?: boolean;
  /** Qué CTA es, para GA4 (`cta_click`). */
  cta: GaCta;
  /** Dónde está el botón: token corto (`hero`, `home_oferta`). */
  location: string;
  children: ReactNode;
}) {
  // `<a>` plano hacia el alta (GA-5-ZF M3): §5.8 barrera 4, al alta se entra con navegación dura.
  const El = isHardNavHref(href) ? "a" : Link;
  return (
    <El href={href} className={cx(s.btn, ink && s.btnInk)} {...gaAttrs("cta_click", { cta, location })}>
      {children}
      <span className={s.btnIcon}>
        <ArrowIcon />
      </span>
    </El>
  );
}

/** Botón secundario (contorno). */
export function Ghost({ href, cta, location, children }: { href: string; cta: GaCta; location: string; children: ReactNode }) {
  const El = isHardNavHref(href) ? "a" : Link;
  return (
    <El href={href} className={s.btnGhost} {...gaAttrs("cta_click", { cta, location })}>
      {children}
    </El>
  );
}

export function Badge({ kine = false, children }: { kine?: boolean; children: ReactNode }) {
  return <span className={cx(s.bdg, kine && s.bdgKine)}>{children}</span>;
}

