/**
 * [MB2-PWA · C-MB2-INSTALL] Lo de `lib/pwa-install.ts` que necesita el SHELL del staff (first load de todas las rutas):
 * la clave del dispositivo, si ya está instalada, el host canónico y la regla de apertura automática. Nada de pasos,
 * pestañas ni copy de la guía.
 *
 * Por qué un módulo aparte (medido en el build de MB2-W2): con todo en `lib/pwa-install.ts`, el launcher, la entrada
 * «Instalar la app» y `sw-register` lo importaban y webpack dejaba el módulo ENTERO en `shell-app` (detección de UA,
 * pestañas y el copy de los avisos: ~1,5 kB gz), porque el chunk diferido de la guía usa el resto y los exports
 * usados se suman por módulo. Así el shell solo trae esto y la guía baja con el resto. `lib/pwa-install.ts` lo
 * reexporta: la API de C-MB2-INSTALL (la que consume PP) sigue en un solo lugar.
 *
 * Sin dependencias (ni `lib/brand`): apto para superficies públicas.
 */

/** localStorage, por dispositivo: `shown` (se abrió sola), `later` («Ahora no»), `installed` («Ya la instalé» o `appinstalled`). */
export const INSTALL_GUIDE_KEY = "kinesoft:install-guide";
export type InstallGuideState = "shown" | "later" | "installed";

/** «3 s quieto» de D-MB2-6: sin tocar, tipear ni scrollear. Más corto que la sugerencia de tablet (5 s, C-MB2-T). */
export const INSTALL_AUTO_SHOW_QUIET_MS = 3000;

/** Texto de la entrada «Instalar la app» (prototipo `design_source/mb2/apariencia.html`). */
export const INSTALL_ENTRY_COPY = {
  title: "Instalar la app",
  sub: "Con ícono propio y sin la barra del navegador",
} as const;

/** Lo mínimo de `window` que mira `isStandalone` (el real en el cliente; uno falso en el test). */
export type PwaWindowLike = {
  matchMedia?: (query: string) => { matches: boolean };
  /** `object` y no `{ standalone?: boolean }`: `Navigator` de lib.dom no declara `standalone` (es de Safari). */
  navigator?: object;
};

/**
 * ¿Corre como app instalada? `display-mode: standalone` (manifest, D-MB2-14) o `window-controls-overlay`, y
 * `navigator.standalone` del Safari de iOS viejo. NO `fullscreen`: Chrome lo da también con F11 en una pestaña común.
 */
export function isStandalone(w: PwaWindowLike | null | undefined): boolean {
  if (!w) return false;
  if ((w.navigator as { standalone?: unknown } | undefined)?.standalone === true) return true;
  try {
    return (
      w.matchMedia?.("(display-mode: standalone)").matches === true ||
      w.matchMedia?.("(display-mode: window-controls-overlay)").matches === true
    );
  } catch {
    return false;
  }
}

/**
 * Host (con puerto) de `NEXT_PUBLIC_APP_URL`, en minúscula; null si falta o no parsea. La guía se abre sola solo ahí
 * (D-MB2-6): instalar desde un preview (`*.vercel.app`) o desde el dominio sin `www` crea OTRA app (otro origen, otras
 * cookies) que después no recibe los avisos ni comparte la sesión.
 */
export function canonicalHostOf(appUrl: string | null | undefined): string | null {
  const raw = appUrl?.trim();
  if (!raw) return null;
  try {
    const host = new URL(raw).host.toLowerCase();
    return host || null;
  } catch {
    return null;
  }
}

export type AutoShowInput = {
  standalone: boolean;
  /** Lo que hay en `kinesoft:install-guide` (cualquier valor = ya se vio en este dispositivo). */
  stored: string | null;
  /** Modo soporte (Plataforma entrando a un consultorio): no es el dispositivo del cliente. */
  support: boolean;
  /** Hay un Drawer o modal abierto (`html[data-k-drawer-open]`, `[aria-modal]`): no se tapa una carga a medias. */
  overlayOpen: boolean;
  host: string;
  canonicalHost: string | null;
};
/** `wait` = ahora no, pero se puede reintentar en esta sesión (solo por un Drawer abierto). */
export type AutoShowVerdict = "show" | "wait" | "never";

export function autoShowVerdict(i: AutoShowInput): AutoShowVerdict {
  if (i.stored !== null) return "never";
  if (i.standalone || i.support) return "never";
  if (!i.canonicalHost || i.host.toLowerCase() !== i.canonicalHost) return "never";
  if (i.overlayOpen) return "wait";
  return "show";
}

export function shouldAutoShow(i: AutoShowInput): boolean {
  return autoShowVerdict(i) === "show";
}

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
