import type { ReactNode } from "react";
import { KineLogo } from "@/components/ui/kine-logo";
import { BRAND_NAME } from "@/lib/brand";
import s from "./skeleton.module.css";

/**
 * GA WEB-0 B (plan «GA» §5.2) · Esqueleto PROVISORIO de las páginas públicas de la marca (`app/(marketing)/`) y de la
 * ayuda (`app/(ayuda)/ayuda/`). Existe para que las rutas del mapa del SEO (§5.7) respondan estáticas desde ya, con sus
 * guards (C-F7, claims, slugs reservados, shells de bundle) puestos, mientras WEB-1 arma el shell real (header opaco,
 * nav, pie) y WEB-2 / AYU el contenido. Cuando lleguen, este archivo y su CSS se borran.
 *
 * Superficie pública (C-F3 / C-F7): server component sin estado, sin `next/link` (anclas planas: cero JS en el first
 * load de un esqueleto que nadie navega todavía), sin providers, framer, toast, modal ni drawer. No lee cookies ni
 * headers: las páginas son `force-static` y el 404 de cada grupo tiene que poder renderizarse en el build.
 */

type Surface = "marketing" | "ayuda";

/** Marco mínimo: salto al contenido, logo al inicio, «Ingresar», `<main id="main">` y un pie con los legales. */
export function SkeletonShell({ surface, children }: { surface: Surface; children: ReactNode }) {
  return (
    <div className={`k-app ${s.page}`} data-surface={surface}>
      <a className="k-skip-link" href="#main">
        Saltar al contenido
      </a>
      <header className={`k-container-narrow ${s.top}`}>
        <a href="/" className={s.logo} aria-label={`${BRAND_NAME}, inicio`}>
          <KineLogo size={30} />
        </a>
        <a href="/login" className={`k-link ${s.topLink}`}>
          Ingresar
        </a>
      </header>
      <main id="main" className={`k-container-narrow ${s.main}`}>
        {children}
      </main>
      <footer className={`k-container-narrow ${s.foot}`}>
        <span>© 2026 {BRAND_NAME}</span>
        <ul className={s.footLinks} role="list">
          <li>
            <a href="/terminos" className="k-link">
              Términos
            </a>
          </li>
          <li>
            <a href="/privacidad" className="k-link">
              Privacidad
            </a>
          </li>
          <li>
            <a href="/contacto" className="k-link">
              Contacto
            </a>
          </li>
        </ul>
      </footer>
    </div>
  );
}

export type SkeletonLink = { href: string; label: string };

/** Contenido provisorio de una página: un título, un párrafo verdadero y links a lo que ya existe. Un solo `<h1>`. */
export function SkeletonPage({
  eyebrow,
  title,
  lead,
  links = [],
}: {
  eyebrow?: string;
  title: string;
  lead: string;
  links?: SkeletonLink[];
}) {
  return (
    <article>
      {eyebrow ? <p className={s.eyebrow}>{eyebrow}</p> : null}
      <h1 className={s.title}>{title}</h1>
      <p className={s.lead}>{lead}</p>
      {links.length > 0 ? (
        <ul className={s.links} role="list">
          {links.map((l) => (
            <li key={l.href}>
              <a href={l.href} className="k-link">
                {l.label}
              </a>
            </li>
          ))}
        </ul>
      ) : null}
    </article>
  );
}
