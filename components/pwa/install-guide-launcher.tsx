"use client";

/**
 * MB2-TIER (W1) · STUB de C-MB2-INSTALL: lo completa la sesión PWA en W2. El AppShell ya lo monta (una vez, en todo el
 * workspace) para que PWA no tenga que tocar `app-shell.tsx`.
 *
 * Lo que va a hacer (contrato C-MB2-INSTALL, plan §33 §4.1): abrir la guía de instalación sola una vez por dispositivo
 * al primer ingreso (3 s quieto), nunca en standalone, en soporte, con un Drawer abierto ni fuera del host canónico;
 * hoja < 768, modal ≥ 768; la guía (`install-guide.tsx`) se baja con `next/dynamic` recién al abrirse (bundle del
 * shell, E10). Se reabre desde «Más», el menú de cuenta y Configuración › Avisos con `openInstallGuide()`.
 */

/** Evento que escucha el launcher para abrir la guía a pedido (lo despachan las entradas `InstallEntry`). */
export const OPEN_INSTALL_GUIDE_EVENT = "k:install-guide";

/** Abre la guía de instalación desde cualquier lugar del workspace (no-op fuera del navegador). */
export function openInstallGuide(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(OPEN_INSTALL_GUIDE_EVENT));
}

export function InstallGuideLauncher(): null {
  return null;
}
