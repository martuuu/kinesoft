/**
 * [MB2-W2 integrador · E10] El pedido de abrir la guía de instalación, en un módulo mínimo y sin React.
 *
 * Por qué aparte del launcher: el launcher (`install-guide-launcher.tsx`) pasó a `next/dynamic` en el AppShell para
 * salir del first load de todas las rutas del equipo (/agenda estaba en 182,9/180). Las entradas «Instalar la app»
 * (`install-entry.tsx`) solo necesitan disparar el pedido; si lo importaran del launcher, lo volverían a meter estático
 * en `shell-app`.
 *
 * El «pendiente» cubre la carrera nueva que trae diferirlo: si alguien toca «Instalar la app» antes de que baje el
 * chunk del launcher (red lenta, primeros ms después de hidratar), el evento no tiene oyente y se perdería. Queda
 * anotado y el launcher lo consume al montarse.
 */

/** Evento que escucha el launcher para abrir la guía a pedido (lo despachan las entradas `InstallEntry`). */
export const OPEN_INSTALL_GUIDE_EVENT = "k:install-guide";

let pending = false;

/** Abre la guía de instalación desde cualquier lugar del workspace (no-op fuera del navegador). */
export function openInstallGuide(): void {
  if (typeof window === "undefined") return;
  pending = true;
  window.dispatchEvent(new Event(OPEN_INSTALL_GUIDE_EVENT));
}

/** El launcher ya atendió el pedido (lo escuchó en vivo o lo encontró al montarse). */
export function clearInstallGuideRequest(): void {
  pending = false;
}

/** ¿Hubo un pedido que nadie atendió todavía? Lo consume (devuelve true una sola vez). */
export function takeInstallGuideRequest(): boolean {
  const was = pending;
  pending = false;
  return was;
}
