"use client";

import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";
import { useConfigTabNav, type ConfigTabNav } from "@/components/configuracion/config-tab-nav";
import { configTabTarget, type ConfigTabKey, type PathHint } from "@/lib/path-hints";

/**
 * CF5-B (E5, UX §4): un lugar de la app como texto con link, en vez de «Configuración → Profesionales».
 *  - Afuera de Configuración: «habilitalo en [Profesionales] de Configuración» (link de Next a la pestaña).
 *  - Adentro de Configuración (hay `ConfigTabNav`): «en [Profesionales]», y el click cambia de pestaña en el lugar con
 *    el dirty-guard (`goTo`), sin recargar. Un `<Link>` solo cambiaba la URL: `ConfiguracionClient` lee `initialTab`
 *    al montar (riesgo 8 de UX §7: la URL de `replaceState` puede estar vieja).
 *  - `href: null` (el lector no puede abrir el lugar, `pathHintFor`) o una pestaña que el contexto dice que no ve →
 *    el mismo texto, sin link (falla cerrado).
 *
 * El `href` queda real siempre que hay link: cmd/ctrl-click abre otra pestaña del navegador y sirve sin JS.
 * `prefetch={false}`: son links al pie de avisos; prefetchear `/configuracion` desde cada aviso visible no vale la pena.
 */
export type PathHintLinkProps = {
  hint: PathHint;
  /** Texto del link; default `hint.label`. */
  children?: ReactNode;
  /**
   * « de {within}» después del link. `"auto"` (default): se muestra salvo adentro de Configuración cuando el lugar es
   * de Configuración (ahí sobra: «en [Profesionales]»). `false` cuando la frase ya nombra el lugar.
   */
  showWithin?: boolean | "auto";
  className?: string;
  style?: CSSProperties;
};

export function PathHintLink({ hint, children, showWithin = "auto", className, style }: PathHintLinkProps) {
  const nav = useConfigTabNav();
  const target = configTabTarget(hint.href);
  const label = children ?? hint.label;
  const within = withinText(hint, showWithin, nav !== null && target !== null);
  if (!pathHintOpenable(hint, target, nav)) {
    return (
      <>
        {label}
        {within}
      </>
    );
  }
  return (
    <>
      <Link
        href={hint.href as string}
        prefetch={false}
        className={className ?? "k-link"}
        style={style}
        onClick={(e) => pathHintClick(e, nav, target)}
      >
        {label}
      </Link>
      {within}
    </>
  );
}

function withinText(hint: PathHint, show: boolean | "auto", insideConfig: boolean): string | null {
  if (!hint.within || show === false) return null;
  if (show === "auto" && insideConfig) return null;
  return ` de ${hint.within}`;
}

/** ¿Lleva link? Sin `href` no; con contexto, una pestaña que el lector no ve tampoco. Exportado para el test. */
export function pathHintOpenable(
  hint: PathHint,
  target: { tab: ConfigTabKey } | null,
  nav: ConfigTabNav | null
): boolean {
  if (!hint.href) return false;
  if (nav && target && nav.canOpen && !nav.canOpen(target.tab)) return false;
  return true;
}

type ClickLike = {
  defaultPrevented?: boolean;
  button?: number;
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  preventDefault(): void;
};

/**
 * El click del link: adentro de Configuración y a una pestaña de Configuración → `goTo` (y Next no navega:
 * `link.js` respeta `defaultPrevented`). Con modificadores o botón del medio, el navegador hace lo suyo (otra pestaña).
 * Devuelve si lo interceptó. Puro respecto del DOM (el render test lo llama con un evento falso: sin jsdom).
 */
export function pathHintClick(
  e: ClickLike,
  nav: ConfigTabNav | null,
  target: { tab: ConfigTabKey; hash: string | null } | null
): boolean {
  if (!nav || !target || e.defaultPrevented) return false;
  if ((e.button ?? 0) !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return false;
  e.preventDefault();
  nav.goTo(target.tab, target.hash);
  return true;
}
