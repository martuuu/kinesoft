/**
 * [PP-UIK] Lógica pura de la barra de pestañas del portal (fuera del archivo `"use client"` para testearla sola).
 *
 * Una sola regla para «qué pestaña está activa» (B3 del revisor de W1): la de `portalActiveTab` (`lib/portal-nav.ts`).
 * Antes la barra tenía la suya («prefijo más largo» de los hrefs) y no coincidía con portal-nav en los alias: en
 * `/portal/c/<slug>/documentos/<id>` (de Tratamiento), `…/cuenta` (alias de Pagos) o `/portal/me` (de Perfil) la barra
 * marcaba «Inicio», y en `…/turnosviejos` también, mientras portal-nav decía «ninguna». Ahora un ítem está activo si
 * su `href` cae, según `portalActiveTab`, en el MISMO contexto (hub o consultorio con el mismo slug) y la misma pestaña
 * que el pathname. No depende de que las claves de los ítems sean las de portal-nav: compara lo que dicen los paths.
 *
 * Fuera del portal (un pathname que `portalActiveTab` no reconoce) queda la regla de antes, por segmento y prefijo más
 * largo, para un uso de la barra con otros hrefs. Las externas (p. ej. «Sacar turno», que sale al turnero) nunca quedan
 * activas: no son una sección del portal.
 */
import { portalActiveTab, type PortalActiveTab } from "@/lib/portal-nav";

export type TabMatchItem = { key: string; href: string; external?: boolean };

const trim = (p: string) => (p.length > 1 && p.endsWith("/") ? p.slice(0, -1) : p);

function sameTab(a: PortalActiveTab, b: PortalActiveTab | null): boolean {
  if (!b || a.tab === null || a.tab !== b.tab || a.context !== b.context) return false;
  return a.context === "hub" || (b.context === "clinic" && a.slug === b.slug);
}

function byPrefix(items: readonly TabMatchItem[], path: string): string | null {
  let best: TabMatchItem | null = null;
  for (const it of items) {
    if (it.external) continue;
    const href = trim(it.href.split(/[?#]/)[0]);
    if (path !== href && !path.startsWith(`${href}/`)) continue;
    if (!best || href.length > trim(best.href).length) best = it;
  }
  return best?.key ?? null;
}

export function activeTabKey(items: readonly TabMatchItem[], pathname: string | null | undefined): string | null {
  if (!pathname) return null;
  const here = portalActiveTab(pathname);
  if (here) {
    // Del portal: manda portal-nav. `tab: null` (vincular, bienvenida, una ruta desconocida) = ninguna activa.
    if (here.tab === null) return null;
    const hit = items.find((it) => !it.external && sameTab(here, portalActiveTab(it.href)));
    return hit?.key ?? null;
  }
  return byPrefix(items, trim(pathname.split(/[?#]/)[0]));
}
