/**
 * [MB2-PWA] C-MB2-INSTALL · apertura automática (`scheduleInstallGuideAutoShow` del launcher) y captura del
 * `beforeinstallprompt` (`components/pwa/install-prompt.ts`, la llama `sw-register` a nivel de módulo).
 *
 * Sin jsdom: el «window» es un EventTarget real de Node con lo mínimo (listeners, storage en memoria) y el reloj es el
 * de `vi.useFakeTimers`. Lo observable: si la guía se abrió (callback), qué quedó en `kinesoft:install-guide`, si se
 * llamó `preventDefault`/`prompt()` y qué devuelve `canPromptInstall()`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  resetInstallGuideSessionForTests,
  scheduleInstallGuideAutoShow,
  type AutoShowEnv,
} from "@/components/pwa/install-auto-show";
import {
  canPromptInstall,
  captureInstallPrompt,
  promptInstall,
  resetInstallPromptForTests,
} from "@/components/pwa/install-prompt";
import { INSTALL_GUIDE_KEY, autoShowVerdict } from "@/lib/pwa-install";
import { applyInstallGuideChoice } from "@/components/pwa/install-guide-choice";

function memoryStorage() {
  const map = new Map<string, string>();
  return { map, storage: { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) } };
}

function env(over: Partial<AutoShowEnv> = {}) {
  const target = new EventTarget();
  const mem = memoryStorage();
  const e: AutoShowEnv = {
    target,
    storage: mem.storage,
    host: "www.consultorio-online.com",
    canonicalHost: "www.consultorio-online.com",
    standalone: () => false,
    support: () => false,
    overlayOpen: () => false,
    ...over,
  };
  return { env: e, target, map: mem.map };
}

describe("[MB2-PWA8] la guía se abre sola una vez por dispositivo, a los 3 s quieto", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetInstallGuideSessionForTests();
  });
  afterEach(() => vi.useRealTimers());

  it("a los 3 s se abre y marca `shown`; la segunda vez (otro ingreso, mismo storage) ya no", () => {
    const { env: e, map } = env();
    const onShow = vi.fn();
    scheduleInstallGuideAutoShow(e, onShow);
    vi.advanceTimersByTime(2999);
    expect(onShow).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onShow).toHaveBeenCalledTimes(1);
    expect(map.get(INSTALL_GUIDE_KEY)).toBe("shown");

    resetInstallGuideSessionForTests(); // recarga de página: el módulo arranca de cero, el storage no
    const again = vi.fn();
    scheduleInstallGuideAutoShow({ ...e }, again);
    vi.advanceTimersByTime(10_000);
    expect(again).not.toHaveBeenCalled();
  });

  it("«quieto»: tocar, tipear o scrollear reinicia los 3 s", () => {
    const { env: e, target } = env();
    const onShow = vi.fn();
    scheduleInstallGuideAutoShow(e, onShow);
    vi.advanceTimersByTime(2000);
    target.dispatchEvent(new Event("pointerdown"));
    vi.advanceTimersByTime(2000);
    target.dispatchEvent(new Event("keydown"));
    vi.advanceTimersByTime(2999);
    expect(onShow).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onShow).toHaveBeenCalledTimes(1);
  });

  it("sin storage (Safari privado) igual se abre una sola vez por sesión", () => {
    const { env: e } = env({
      storage: {
        getItem: () => {
          throw new Error("SecurityError");
        },
        setItem: () => {
          throw new Error("SecurityError");
        },
      },
    });
    const onShow = vi.fn();
    scheduleInstallGuideAutoShow(e, onShow);
    vi.advanceTimersByTime(3000);
    scheduleInstallGuideAutoShow(e, onShow); // el shell se vuelve a montar (cambio de consultorio)
    vi.advanceTimersByTime(10_000);
    expect(onShow).toHaveBeenCalledTimes(1);
  });

  it("nunca en la app instalada, en soporte ni fuera del host canónico (y no marca nada)", () => {
    for (const over of [
      { standalone: () => true },
      { support: () => true },
      { host: "kinesoft-git-develop.vercel.app" },
      { canonicalHost: null },
    ] satisfies Partial<AutoShowEnv>[]) {
      resetInstallGuideSessionForTests();
      const { env: e, map } = env(over);
      const onShow = vi.fn();
      scheduleInstallGuideAutoShow(e, onShow);
      vi.advanceTimersByTime(30_000);
      expect(onShow, JSON.stringify(Object.keys(over))).not.toHaveBeenCalled();
      expect(map.has(INSTALL_GUIDE_KEY)).toBe(false);
    }
  });

  it("con un Drawer abierto espera: se abre 3 s después de que se cierra", () => {
    let overlay = true;
    const { env: e } = env({ overlayOpen: () => overlay });
    const onShow = vi.fn();
    scheduleInstallGuideAutoShow(e, onShow);
    vi.advanceTimersByTime(9000);
    expect(onShow).not.toHaveBeenCalled();
    overlay = false;
    vi.advanceTimersByTime(3000);
    expect(onShow).toHaveBeenCalledTimes(1);
  });

  it("el cleanup (desmontar el shell) cancela el timer y saca los listeners", () => {
    const { env: e, target } = env();
    const remove = vi.spyOn(target, "removeEventListener");
    const onShow = vi.fn();
    const stop = scheduleInstallGuideAutoShow(e, onShow);
    vi.advanceTimersByTime(1000);
    stop();
    vi.advanceTimersByTime(10_000);
    expect(onShow).not.toHaveBeenCalled();
    expect(remove).toHaveBeenCalled();
  });
});

describe("[MB2-PWA9] «Ahora no» y «Ya la instalé» persisten en el dispositivo", () => {
  it("escriben `later` / `installed`, cierran y avisan; la apertura automática queda descartada", () => {
    for (const choice of ["later", "installed"] as const) {
      const { map, storage } = memoryStorage();
      const close = vi.fn();
      const toast = vi.fn();
      applyInstallGuideChoice(choice, { storage, close, toast, wide: false });
      expect(map.get(INSTALL_GUIDE_KEY)).toBe(choice);
      expect(close).toHaveBeenCalledTimes(1);
      expect(toast).toHaveBeenCalledTimes(1);
      expect(
        autoShowVerdict({
          standalone: false,
          stored: storage.getItem(INSTALL_GUIDE_KEY),
          support: false,
          overlayOpen: false,
          host: "a",
          canonicalHost: "a",
        })
      ).toBe("never");
    }
  });

  it("el aviso de «Ahora no» dice dónde reencontrarla: «Más» en el celular, Configuración en la computadora", () => {
    const toast = vi.fn();
    applyInstallGuideChoice("later", { storage: null, close: () => {}, toast, wide: false });
    expect(toast.mock.calls[0][0]).toBe("Listo. La guía queda en «Más», en «Instalar la app».");
    applyInstallGuideChoice("later", { storage: null, close: () => {}, toast, wide: true });
    expect(toast.mock.calls[1][0]).toMatch(/«Avisos» de Configuración/);
    expect(toast.mock.calls[1][0]).not.toMatch(/[→›]/);
  });
});

type FakePromptEvent = Event & { prompt: ReturnType<typeof vi.fn>; userChoice: Promise<{ outcome: string; platform: string }> };
function bip(outcome: "accepted" | "dismissed"): FakePromptEvent {
  const e = new Event("beforeinstallprompt", { cancelable: true }) as FakePromptEvent;
  e.prompt = vi.fn(async () => {});
  e.userChoice = Promise.resolve({ outcome, platform: "web" });
  return e;
}

describe("[MB2-PWA10] captura de `beforeinstallprompt` / `appinstalled`", () => {
  beforeEach(() => resetInstallPromptForTests());

  it("hace preventDefault, guarda el evento y `promptInstall()` llama prompt() una sola vez", async () => {
    const w = new EventTarget();
    captureInstallPrompt(w, null);
    captureInstallPrompt(w, null); // idempotente: el shell y Plataforma la llaman los dos
    expect(canPromptInstall()).toBe(false);
    const e = bip("accepted");
    w.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(canPromptInstall()).toBe(true);
    await expect(promptInstall()).resolves.toBe("accepted");
    expect(e.prompt).toHaveBeenCalledTimes(1);
    // El evento es de un solo uso: después ya no hay botón «Instalar».
    expect(canPromptInstall()).toBe(false);
    await expect(promptInstall()).resolves.toBe("unavailable");
  });

  it("si el usuario lo descarta, devuelve `dismissed` y tampoco queda reutilizable", async () => {
    const w = new EventTarget();
    captureInstallPrompt(w, null);
    w.dispatchEvent(bip("dismissed"));
    await expect(promptInstall()).resolves.toBe("dismissed");
    expect(canPromptInstall()).toBe(false);
  });

  it("`appinstalled` borra el prompt y deja `installed` en el dispositivo", () => {
    const w = new EventTarget();
    const { map, storage } = memoryStorage();
    captureInstallPrompt(w, storage);
    w.dispatchEvent(bip("accepted"));
    w.dispatchEvent(new Event("appinstalled"));
    expect(canPromptInstall()).toBe(false);
    expect(map.get(INSTALL_GUIDE_KEY)).toBe("installed");
  });

  it("sw-register la arma a nivel de módulo (antes de cualquier efecto: el evento llega temprano)", () => {
    const src = readFileSync(join(process.cwd(), "components/pwa/sw-register.tsx"), "utf8");
    expect(src).toMatch(/^if \(typeof window !== "undefined"\) captureInstallPrompt\(window, safeLocalStorage\(\)\);$/m);
  });
});

describe("[MB2-PWA14] el launcher diferido no pierde un «Instalar la app» tocado antes de bajar (E10)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("openInstallGuide sin oyente queda pendiente una sola vez; con oyente lo atiende en vivo", async () => {
    const { OPEN_INSTALL_GUIDE_EVENT, clearInstallGuideRequest, openInstallGuide, takeInstallGuideRequest } = await import(
      "@/components/pwa/install-guide-events"
    );
    const win = new EventTarget();
    vi.stubGlobal("window", win);
    // Sin launcher montado: nadie escucha, el pedido queda anotado y se consume una vez.
    openInstallGuide();
    expect(takeInstallGuideRequest()).toBe(true);
    expect(takeInstallGuideRequest()).toBe(false);
    // Con el launcher montado: el oyente abre (y limpia, como `show`) → no queda nada para el próximo montaje.
    let opened = 0;
    win.addEventListener(OPEN_INSTALL_GUIDE_EVENT, () => {
      opened++;
      clearInstallGuideRequest();
    });
    openInstallGuide();
    expect(opened).toBe(1);
    expect(takeInstallGuideRequest()).toBe(false);
    // El launcher re-exporta el mismo pedido (quien lo importaba de ahí sigue andando).
    const launcher = readFileSync(join(process.cwd(), "components/pwa/install-guide-launcher.tsx"), "utf8");
    expect(launcher).toMatch(/export \{ OPEN_INSTALL_GUIDE_EVENT, openInstallGuide \} from "\.\/install-guide-events";/);
    expect(launcher).toMatch(/if \(takeInstallGuideRequest\(\)\) show\(\);/);
  });

  it("el AppShell monta el launcher y la sugerencia con next/dynamic ssr:false; la entrada no importa el launcher", () => {
    const shell = readFileSync(join(process.cwd(), "components/layout/app-shell.tsx"), "utf8");
    expect(shell).not.toMatch(/^import[^;]*install-guide-launcher/m);
    expect(shell).not.toMatch(/^import[^;]*\.\/ui-tier-suggest/m);
    expect(shell).toMatch(/import\("@\/components\/pwa\/install-guide-launcher"\)[\s\S]{0,80}\{ ssr: false \}/);
    expect(shell).toMatch(/import\("\.\/ui-tier-suggest"\)[\s\S]{0,80}\{ ssr: false \}/);
    const entry = readFileSync(join(process.cwd(), "components/layout/install-entry.tsx"), "utf8");
    expect(entry).not.toMatch(/install-guide-launcher/);
    const menu = readFileSync(join(process.cwd(), "components/layout/topbar-account-menu.tsx"), "utf8");
    expect(menu).not.toMatch(/^import \{[^}]*\} from "\.\/install-entry"/m);
  });
});
