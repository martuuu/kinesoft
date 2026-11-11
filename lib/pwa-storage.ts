/**
 * [MB2-ZF2] (ZA-M1, opcional) Lo mínimo de C-MB2-INSTALL que corre en el first load del shell del staff: la clave del
 * dispositivo y `localStorage` a prueba de Safari privado. Lo importan `components/pwa/sw-register.tsx` (captura del
 * `beforeinstallprompt` al evaluar el módulo) y `components/pwa/install-prompt.ts`. Antes lo sacaban de
 * `lib/pwa-install-core.ts`, que además trae la regla de apertura automática, el host canónico y el copy de la entrada
 * «Instalar la app»: todo eso viajaba en `shell-app` en todas las rutas sin usarse ahí (medido por ZA: ~0,3-0,4 kB gz).
 * `lib/pwa-install-core.ts` y `lib/pwa-install.ts` lo reexportan: la API pública (la que consume PP) no cambia.
 *
 * Sin dependencias: apto para superficies públicas.
 */

/** localStorage, por dispositivo: `shown` (se abrió sola), `later` («Ahora no»), `installed` («Ya la instalé» o `appinstalled`). */
export const INSTALL_GUIDE_KEY = "kinesoft:install-guide";
export type InstallGuideState = "shown" | "later" | "installed";

export type StorageLike = { getItem(key: string): string | null; setItem(key: string, value: string): void };

/** `localStorage` del navegador o null (Safari privado / datos bloqueados tiran al ACCEDER, no solo al escribir). */
export function safeLocalStorage(): StorageLike | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function readInstallGuideState(storage: StorageLike | null): string | null {
  try {
    return storage?.getItem(INSTALL_GUIDE_KEY) ?? null;
  } catch {
    return null;
  }
}

export function writeInstallGuideState(storage: StorageLike | null, state: InstallGuideState): void {
  try {
    storage?.setItem(INSTALL_GUIDE_KEY, state);
  } catch {
    /* sin storage: la guía vuelve a abrirse en el próximo ingreso; el launcher igual la abre una sola vez por sesión */
  }
}
