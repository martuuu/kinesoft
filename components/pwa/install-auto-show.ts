/**
 * [MB2-PWA · C-MB2-INSTALL] Reloj de la apertura automática de la guía (D-MB2-6). Chunk aparte que el launcher baja en
 * un idle, y solo si la guía todavía puede abrirse sola en este dispositivo: así no pesa en el first load del shell
 * (E10, /agenda al borde del techo). Las reglas puras están en `lib/pwa-install-core.ts` (`autoShowVerdict`).
 *
 * Cuándo se abre sola: 3 s sin tocar, tipear ni scrollear (no interrumpe a quien está cargando algo), nunca en la app
 * instalada, en modo soporte (no es el dispositivo del cliente), con un Drawer o modal abierto (espera a que se cierre)
 * ni fuera del host canónico (`NEXT_PUBLIC_APP_URL`: instalar desde un preview crea otra app). Al abrirse sola deja
 * `shown` en `kinesoft:install-guide`: cerrarla con la X ya cuenta como vista. Si el storage no anda (Safari privado),
 * una marca de módulo evita que se repita en la misma sesión.
 */
import {
  INSTALL_AUTO_SHOW_QUIET_MS,
  autoShowVerdict,
  canonicalHostOf,
  isStandalone,
  readInstallGuideState,
  safeLocalStorage,
  writeInstallGuideState,
  type StorageLike,
} from "@/lib/pwa-install-core";

/** Lo que mira la apertura automática (el navegador real en la app; uno falso en el test). */
export type AutoShowEnv = {
  /** Dónde escuchar la actividad que reinicia los 3 s (window). */
  target: Pick<EventTarget, "addEventListener" | "removeEventListener">;
  storage: StorageLike | null;
  host: string;
  canonicalHost: string | null;
  standalone: () => boolean;
  support: () => boolean;
  overlayOpen: () => boolean;
};

/** Actividad que cuenta como «no está quieto». `scroll` en captura: el que scrollea suele ser un contenedor. */
const ACTIVITY = ["pointerdown", "keydown", "wheel", "touchstart", "scroll"] as const;

let shownThisSession = false;

/** Solo tests: una recarga de página (la marca de módulo vuelve a cero; el storage no). */
export function resetInstallGuideSessionForTests(): void {
  shownThisSession = false;
}

/**
 * Programa la apertura automática y devuelve el cleanup. Reinicia la cuenta con cada actividad; al cumplirse mira
 * `autoShowVerdict`: `show` abre (y marca), `wait` (Drawer abierto) vuelve a contar, `never` se da de baja sin marcar
 * nada (p. ej. soporte: el dueño del dispositivo todavía tiene que verla).
 */
export function scheduleInstallGuideAutoShow(env: AutoShowEnv, onShow: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let done = false;
  const opts = { capture: true, passive: true } as const;
  const stop = () => {
    done = true;
    if (timer) clearTimeout(timer);
    timer = null;
    for (const t of ACTIVITY) env.target.removeEventListener(t, restart, opts);
  };
  const verdict = () =>
    shownThisSession
      ? "never"
      : autoShowVerdict({
          standalone: env.standalone(),
          stored: readInstallGuideState(env.storage),
          support: env.support(),
          overlayOpen: env.overlayOpen(),
          host: env.host,
          canonicalHost: env.canonicalHost,
        });
  const fire = () => {
    timer = null;
    const v = verdict();
    if (v === "wait") return restart();
    stop();
    if (v !== "show") return;
    shownThisSession = true;
    writeInstallGuideState(env.storage, "shown");
    onShow();
  };
  function restart() {
    if (done) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(fire, INSTALL_AUTO_SHOW_QUIET_MS);
  }
  // Lo que ya se sabe al montar (instalada, soporte, otro host, ya vista) no espera los 3 s para darse de baja.
  if (verdict() === "never") {
    done = true;
    return () => {};
  }
  for (const t of ACTIVITY) env.target.addEventListener(t, restart, opts);
  restart();
  return stop;
}

/** El navegador real. `support`: la banda de soporte (`data-support-banner`, la monta el AppShell con `actor.support`). */
export function browserAutoShowEnv(): AutoShowEnv {
  const root = document.documentElement;
  return {
    target: window,
    storage: safeLocalStorage(),
    host: window.location.host,
    // Leída literal para que Next la inline en el build (variable pública).
    canonicalHost: canonicalHostOf(process.env.NEXT_PUBLIC_APP_URL),
    standalone: () => isStandalone(window),
    support: () => document.querySelector("[data-support-banner]") !== null,
    overlayOpen: () => root.hasAttribute("data-k-drawer-open") || document.querySelector('[aria-modal="true"]') !== null,
  };
}
