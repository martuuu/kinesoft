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
    return;
  }
  if (tries <= 0) return;
  window.setTimeout(() => scrollToConfigHash(hash, tries - 1), 50);
}
