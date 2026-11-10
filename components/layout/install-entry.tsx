"use client";

/**
 * MB2-TIER (W1) · STUB de C-MB2-INSTALL: lo completa la sesión PWA en W2 (lo consumen NAV en «Más», PWA en el menú de
 * cuenta y CFG en Configuración › Avisos). No lo monta el AppShell: es una fila/ítem de cada uno de esos menús.
 *
 * Lo que va a hacer: la entrada «Instalar la app» («Con ícono propio y sin la barra del navegador», prototipo
 * `design_source/mb2/apariencia.html`) que llama a `openInstallGuide()` de `components/pwa/install-guide-launcher.tsx`;
 * no se muestra en standalone (ya instalada).
 */
export type InstallEntryVariant = "more" | "account-menu" | "settings";

export function InstallEntry(props: { variant: InstallEntryVariant }): null {
  void props; // stub: la firma es el contrato con W2
  return null;
}
