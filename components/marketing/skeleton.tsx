import { HEADER_ON_CLARO } from "./shell";
import s from "./skeleton.module.css";

/**
 * GA WEB-0 B (plan «GA» §5.2) · Contenido PROVISORIO de las páginas públicas de la marca (`app/(marketing)/`) y de la
 * ayuda (`app/(ayuda)/ayuda/`), y de sus 404. Existe para que las rutas del mapa del SEO (§5.7) respondan estáticas
 * desde ya, con sus guards puestos, mientras WEB-2 / AYU escriben el contenido. Cuando no quede ninguna página que lo
 * use, este archivo y su CSS se borran.
 *
 * WEB-1: el marco (`SkeletonShell`) se fue; lo reemplaza `MarketingShell` (`shell.tsx`), con el encabezado, el menú y el
 * pie reales. Acá queda solo el contenido, que ahora trae su propia columna y su aire arriba (el `<main>` del shell va
 * de lado a lado y el encabezado flota encima) y avisa que abre sobre fondo claro (`HEADER_ON_CLARO`).
 *
 * Superficie pública (C-F3 / C-F7): server component sin estado, sin `next/link` (anclas planas), sin providers,
 * framer, toast, modal ni drawer. No lee cookies ni headers: las páginas son `force-static`.
 */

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
    <div className={s.band} {...HEADER_ON_CLARO}>
      <article className={`k-container-narrow ${s.article}`}>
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
    </div>
  );
}
