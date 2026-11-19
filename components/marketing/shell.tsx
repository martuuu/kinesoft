import type { ReactNode } from "react";
import { SiteFooter } from "./site-footer";
import { SiteHeader } from "./site-header";
import s from "./shell.module.css";

/**
 * GA WEB-1 «Shell» (plan «GA» §5.2) · Marco del sitio de la marca: salto al contenido, encabezado, `<main id="main">` y
 * pie. Lo montan `app/(marketing)/layout.tsx` y `app/(ayuda)/ayuda/layout.tsx`, y sus 404 se pintan adentro; la home
 * (`app/page.tsx`, fuera del grupo) lo puede montar igual (WEB-2).
 *
 * Superficie pública (C-F3 / C-F7): server component sin estado ni providers; no lee cookies ni headers (las páginas son
 * `force-static` y el 404 de cada grupo tiene que poder renderizarse en el build). La única isla es la barra del
 * encabezado (`mobile-nav.tsx`).
 *
 * Contrato con las páginas (WEB-2):
 *   - `<main>` va de lado a lado y SIN relleno: cada página pinta sus secciones con su fondo. El encabezado flota
 *     encima de la primera pantalla (70 px en escritorio: 14 + 56; 62 px en el celular: 10 + 52), así que la primera
 *     sección deja ese aire arriba.
 *   - El encabezado asume que la página abre sobre un fondo oscuro (Sky o Navy): texto blanco. Si abre sobre un fondo
 *     claro, lo declara con `{...HEADER_ON_CLARO}` en cualquier elemento de su contenido (lo normal: la primera
 *     sección). No es una prop del shell porque el layout es compartido por todas las páginas del grupo.
 *   - Un solo `<h1>` por página, adentro del contenido.
 */

/** Atributo con el que una página avisa que abre sobre fondo claro (lo lee el CSS del encabezado con `:has()`). */
export const HEADER_ON_CLARO = { "data-hd": "claro" } as const;

export type MarketingSurface = "marketing" | "ayuda";

export function MarketingShell({ surface, children }: { surface: MarketingSurface; children: ReactNode }) {
  return (
    <div className={`k-app ${s.page}`} data-surface={surface}>
      <a className="k-skip-link" href="#main">
        Saltar al contenido
      </a>
      <SiteHeader />
      <main id="main" className={s.main}>
        {children}
      </main>
      <SiteFooter />
    </div>
  );
}
