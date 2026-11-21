"use client";

import { createContext, useContext } from "react";
import type { ConfigTabKey } from "@/lib/path-hints";

/**
 * CF5-B (UX §1f): cambiar de pestaña de Configuración desde ADENTRO de Configuración. `ConfiguracionClient` lee
 * `initialTab` solo al montar, así que un `<Link href="/configuracion?tab=…">` desde un panel cambiaba la URL y no la
 * pestaña (o recargaba el server); y saltear `setTab` salteaba el dirty-guard y perdía lo cargado en línea. Con este
 * contexto, `PathHintLink` llama `goTo`, que pasa por el mismo `setTab` de la barra (con el confirm de «¿Descartar los
 * cambios sin guardar?»). Es el patrón de la línea «Avisos» de Mi agenda (`onGoToAvisos`, CF4 PNU), generalizado.
 *
 * Fuera de Configuración no hay provider (`null`): el link navega normal.
 */
export type ConfigTabNav = {
  /** Cambia a la pestaña (con el dirty-guard) y, si hay `hash`, lleva la vista a esa sección. */
  goTo(tab: ConfigTabKey, hash?: string | null): void;
  /** ¿El lector ve la pestaña? Sin esto, se asume que sí. Una pestaña que no ve → texto sin link (falla cerrado). */
  canOpen?(tab: ConfigTabKey): boolean;
};

const ConfigTabNavContext = createContext<ConfigTabNav | null>(null);

export const ConfigTabNavProvider = ConfigTabNavContext.Provider;

export function useConfigTabNav(): ConfigTabNav | null {
  return useContext(ConfigTabNavContext);
}

/**
 * Lleva la vista a `#hash` cuando aparezca: cada pestaña es un `next/dynamic` (C-PF2) y su panel puede montar varios
 * frames después del cambio de pestaña. Se reintenta un rato corto y se abandona sin ruido (el link ya abrió la
 * pestaña, que es lo esencial). Sin `behavior: "smooth"`: con `reducedMotion` el salto tiene que ser igual de completo.
 */
export function scrollToConfigHash(hash: string, tries = 40): void {
  if (typeof document === "undefined") return;
  const el = document.getElementById(hash);
  if (el) {
    el.scrollIntoView?.({ block: "start" });
    focusConfigTarget(el);
    return;
  }
  if (tries <= 0) return;
  window.setTimeout(() => scrollToConfigHash(hash, tries - 1), 50);
}

/** Lo mínimo de un elemento que tocan los helpers de foco (para el test sin DOM). */
export type FocusableLike = {
  hasAttribute(name: string): boolean;
  setAttribute(name: string, value: string): void;
  focus(options?: FocusOptions): void;
  getClientRects?(): { length: number };
};

/**
 * CF5-ZF2 (ZB-6, a11y): el `PathHintLink` clickeado se desmonta con el panel viejo y el foco caía al `<body>`: con
 * teclado había que volver a tabular desde arriba y el lector no anunciaba nada. Se lleva el foco a la sección de
 * destino (una sección no es focuseable: `tabindex="-1"`, que no la suma al orden de Tab). `preventScroll`: el scroll
 * ya lo hizo `scrollIntoView` y un segundo salto del foco movería la vista. Exportada para el test.
 */
export function focusConfigTarget(el: FocusableLike): void {
  if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
  el.focus({ preventScroll: true });
}

/** Lo mínimo del `document` que usa `focusActiveConfigTab` (para el test sin DOM). */
export type FocusRootLike = { querySelector(selector: string): FocusableLike | null };

/**
 * La pestaña activa de la barra y, si está oculta (celular en `data-view="tab"`: la barra se esconde por CSS), el
 * botón «‹ Configuración» de arriba del panel. GA SET-1B (C-SET5.9): la barra dejó de ser un `tablist` (ya no hay
 * `role="tab"`) y el `select` del celular no existe más.
 */
export const ACTIVE_CONFIG_TAB_SELECTORS = ['[data-config-tab][aria-current="page"]', "[data-config-back]"] as const;

/**
 * CF5-ZF2 (ZB-6): un link a una pestaña SIN sección (`hash`) cambiaba de pestaña sin mover el foco ni la vista: con un
 * link al pie de un panel largo, el panel nuevo aparecía con el scroll abajo. Va arriba y el foco a la pestaña activa
 * (o a «‹ Configuración» en el celular: enfocar un elemento con `display:none` no hace nada). Devuelve si enfocó algo.
 */
export function focusActiveConfigTab(root: FocusRootLike, scrollTop?: () => void): boolean {
  scrollTop?.();
  for (const sel of ACTIVE_CONFIG_TAB_SELECTORS) {
    const el = root.querySelector(sel);
    if (!el) continue;
    // Sin layout (`display:none`) `getClientRects()` viene vacío. Sin el método (test), se toma como visible.
    if (el.getClientRects && el.getClientRects().length === 0) continue;
    el.focus({ preventScroll: true });
    return true;
  }
  return false;
}
