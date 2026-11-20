import type { ReactNode } from "react";
import Link from "next/link";
import { isHardNavHref } from "@/components/marketing/site-header";
import { gaAttrs, type GaCta } from "@/lib/analytics/events";
import { RISE_DOT, rise, riseLine } from "../motion";
import { ArrowIcon, cx } from "@/components/marketing/kit/parts";
import s from "./features.module.css";

/**
 * GA WEB-2 «Funcionalidades» · piezas chicas que comparten `/funcionalidades` y `/funcionalidades/<modulo>`: íconos,
 * el titular por renglones, el botón principal y los distintivos. Server components sin estado: cero JS propio.
 * El diseño es `_fuente/parts.mjs` de LAB-4 (`ARR`, `PLUS`, `CHECK`, `lines`, `cta`).
 */

// GA WEB-Z (INT-5): `cx`, `nn` y los íconos viven en `components/marketing/kit/parts.tsx`; se reexportan para no mover
// cada import de las páginas de funcionalidades.
export { ArrowIcon, CheckIcon, PlusIcon, cx, nn } from "@/components/marketing/kit/parts";

/**
 * Titular que sube por máscara, renglón por renglón, con el punto del logo como punto final. Los renglones van
 * separados por un espacio real: el lector de pantalla y quien copia el texto leen una sola frase.
 *
 * No usa `now` ni en la primera pantalla: la isla `Reveal` deja quieto lo que ya estaba a la vista al cargar (el
 * `<h1>` es el LCP y no se mueve si se llega desde un buscador) y lo anima en la navegación interna.
 */
export function Titular({
  as: Tag = "h2",
  lines,
  className,
  id,
}: {
  as?: "h1" | "h2";
  lines: readonly string[];
  className: string;
  id?: string;
}) {
  return (
    <Tag id={id} {...rise({ className })}>
      {lines.map((line, n) => (
        <span key={n}>
          {n > 0 ? " " : null}
          <span {...riseLine(n)}>
            <span>
              {line}
              {n === lines.length - 1 ? <i className={cx(s.fin, RISE_DOT)} aria-hidden="true" /> : null}
            </span>
          </span>
        </span>
      ))}
    </Tag>
  );
}

/** El punto final de un título que no sube por máscara (los `<h2>` de los bloques, que entran con su columna). */
export function Fin() {
  return <i className={s.fin} aria-hidden="true" />;
}

/** Botón principal del diseño (`.btn` con la flecha en su círculo). `ink` = el oscuro, para fondos claros. */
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
  /** Dónde está el botón: token corto (`hero`, `cierre`). */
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
export function GhostCta({ href, cta, location, children }: { href: string; cta: GaCta; location: string; children: ReactNode }) {
  return (
    <Link href={href} className={s.btnGhost} {...gaAttrs("cta_click", { cta, location })}>
      {children}
    </Link>
  );
}

export function Badge({ kine = false, children }: { kine?: boolean; children: ReactNode }) {
  return <span className={cx(s.bdg, kine && s.bdgKine)}>{children}</span>;
}

