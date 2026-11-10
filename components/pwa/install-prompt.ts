/**
 * [MB2-PWA · C-MB2-INSTALL] El `beforeinstallprompt` de Chromium, capturado y guardado para el botón «Instalar» de la
 * guía.
 *
 * Por qué a nivel de módulo y no en un efecto: Chrome lo dispara una sola vez por carga, apenas el manifest y el SW
 * cumplen, y puede llegar antes de que React monte la guía (que además baja diferida). Si nadie lo escucha en ese
 * momento, se pierde hasta la próxima carga. `sw-register.tsx` (first load del shell del staff y de Plataforma) llama
 * `captureInstallPrompt` al evaluarse; el portal (PP) lo llama desde su propio layout.
 *
 * `preventDefault()` saca el mini-infobar de Chrome Android: la invitación es la guía (D-MB2-6), no dos avisos
 * distintos. El ícono de instalar de la barra de direcciones de escritorio y el «Instalar app» del menú siguen igual.
 *
 * Apto para superficies públicas: solo React (para el hook) y `lib/pwa-install-core` (guard
 * `tests/unit/mb2-install-guide-public.test.ts`).
 */
import { useSyncExternalStore } from "react";
import { writeInstallGuideState, type StorageLike } from "@/lib/pwa-install-core";

/** El evento de Chromium (no está en lib.dom). */
type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
};
export type InstallPromptOutcome = "accepted" | "dismissed" | "unavailable";

type Target = Pick<EventTarget, "addEventListener">;

let deferred: BeforeInstallPromptEvent | null = null;
const armed = new WeakSet<Target>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/**
 * Escucha `beforeinstallprompt` (lo guarda) y `appinstalled` (lo descarta y deja `installed` en el dispositivo, así la
 * guía no vuelve a abrirse sola aunque la instalación haya salido del menú del navegador). Idempotente por target.
 */
export function captureInstallPrompt(target: Target, storage: StorageLike | null): void {
  if (armed.has(target)) return;
  armed.add(target);
  target.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferred = e as BeforeInstallPromptEvent;
    emit();
  });
  target.addEventListener("appinstalled", () => {
    deferred = null;
    writeInstallGuideState(storage, "installed");
    emit();
  });
}

export function canPromptInstall(): boolean {
  return deferred !== null;
}

/**
 * Abre el diálogo nativo de instalación. El evento es de un solo uso (Chrome tira si se llama `prompt()` dos veces):
 * se suelta antes de esperar la respuesta, así la guía cae a los pasos manuales si el usuario lo cierra.
 */
export async function promptInstall(): Promise<InstallPromptOutcome> {
  const e = deferred;
  if (!e) return "unavailable";
  deferred = null;
  emit();
  try {
    await e.prompt();
    const choice = await e.userChoice;
    return choice.outcome === "accepted" ? "accepted" : "dismissed";
  } catch {
    return "unavailable";
  }
}

export function subscribeInstallPrompt(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Para la guía: ¿hay «Instalar» del navegador? En el server (y al hidratar) no. */
export function useCanPromptInstall(): boolean {
  return useSyncExternalStore(subscribeInstallPrompt, canPromptInstall, () => false);
}

/** Solo tests: el estado del módulo vuelve a cero (en la app dura lo que dura la página). */
export function resetInstallPromptForTests(): void {
  deferred = null;
  listeners.clear();
}
