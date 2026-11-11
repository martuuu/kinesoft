import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }), usePathname: () => "/dashboard" }));

import { InstallGuide } from "@/components/pwa/install-guide";
import { centeredTabScrollLeft } from "@/lib/pwa-install";
import { TIER_SUGGEST_KEY } from "@/lib/ui-tier-suggest-constants";
import { TIER_SUGGEST_KEY as TIER_SUGGEST_KEY_COMPONENT } from "@/components/layout/ui-tier-suggest";
import { loadMenuChunks, shouldIdlePreloadMenu } from "@/components/global/profile-menu";
import { importClosure } from "@/tests/helpers/import-graph";
import * as core from "@/lib/pwa-install-core";
import * as storage from "@/lib/pwa-storage";

/**
 * [MB2-ZF2] ZB-B2 (guía de instalación), fila 54 (`ProfileMenu`) y fila 55 (constante de la sugerencia de tablet).
 * Node sin DOM, como el resto de las unit de MB2: lo puro con su símbolo real; el markup por SSR; el cableado del
 * launcher por su fuente. La pestaña centrada y el foco en vivo se midieron con Playwright (reporte de la sesión).
 */
const src = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

describe("[MB2-ZF2] ZB-B2 · la pestaña elegida queda centrada al abrir", () => {
  it("[MB2-ZF2-12] centra la pestaña y no se pasa de lo que la tira scrollea", () => {
    // Tira de 350 visible con 900 de contenido. Pestaña en 600..700: centro 650 → 650 − 175 = 475.
    expect(centeredTabScrollLeft({ tabLeft: 600, tabWidth: 100, listWidth: 350, scrollWidth: 900 })).toBe(475);
    // La primera: no hay nada a la izquierda → 0 (nunca negativo).
    expect(centeredTabScrollLeft({ tabLeft: 20, tabWidth: 90, listWidth: 350, scrollWidth: 900 })).toBe(0);
    // La última: tope = 900 − 350 = 550.
    expect(centeredTabScrollLeft({ tabLeft: 820, tabWidth: 80, listWidth: 350, scrollWidth: 900 })).toBe(550);
    // Todo entra: 0.
    expect(centeredTabScrollLeft({ tabLeft: 200, tabWidth: 80, listWidth: 700, scrollWidth: 700 })).toBe(0);
  });

  it("[MB2-ZF2-13] el panel es enfocable por script (tabindex -1, sin parada de Tab extra) y la guía acepta `focusPanel`", () => {
    const html = renderToStaticMarkup(
      <InstallGuide detected="ios-safari" canPrompt={false} onInstall={() => {}} onLater={() => {}} onDone={() => {}} focusPanel />
    );
    expect(html).toMatch(/<div role="tabpanel"[^>]*tabindex="-1"/);
    // Solo el panel suma tabindex -1: las pestañas siguen con el foco itinerante (0 la elegida, -1 el resto).
    expect(html.match(/role="tab"[^>]*tabindex="0"/g)).toHaveLength(1);
  });

  it("[MB2-ZF2-14] abierta SOLA → `autoOpened` → `focusPanel`; a pedido, no", () => {
    const launcher = src("components/pwa/install-guide-launcher.tsx");
    // El reloj de la apertura automática llama a `showAuto`; el evento «Instalar la app» y el pedido pendiente, a `show`.
    expect(launcher).toMatch(/scheduleInstallGuideAutoShow\(m\.browserAutoShowEnv\(\), showAuto\)/);
    expect(launcher).toMatch(/window\.addEventListener\(OPEN_INSTALL_GUIDE_EVENT, show\)/);
    expect(launcher).toMatch(/if \(takeInstallGuideRequest\(\)\) show\(\);/);
    expect(launcher).toMatch(/<InstallGuideSheet open=\{open\} onClose=\{close\} autoOpened=\{auto\} \/>/);
    expect(src("components/pwa/install-guide-sheet.tsx")).toMatch(/focusPanel=\{autoOpened\}/);
    // El foco al panel corre en un efecto de la guía, ANTES que el del focus trap (padre): con el foco ya adentro el trap
    // no lo manda a la X (`initialFocusTarget` devuelve null).
    expect(src("components/pwa/install-guide.tsx")).toMatch(/if \(focusPanel\) panelRef\.current\?\.focus\(\{ preventScroll: true \}\)/);
  });
});

describe("[MB2-ZF2] fila 54 · ProfileMenu: un chunk que falla no deja el esqueleto del otro", () => {
  it("[MB2-ZF2-15] avisa por cada chunk que llega, aunque el otro falle", async () => {
    const onReady = vi.fn();
    let failSwitch!: (e: Error) => void;
    let okEntry!: (v: unknown) => void;
    loadMenuChunks(
      [() => new Promise((res) => (okEntry = res)), () => new Promise((_res, rej) => (failSwitch = rej))],
      onReady
    );
    failSwitch(new Error("ChunkLoadError"));
    await Promise.resolve();
    await Promise.resolve();
    expect(onReady).not.toHaveBeenCalled();
    okEntry({});
    await Promise.resolve();
    await Promise.resolve();
    // Con `Promise.all` esto quedaba en 0: el menú nunca se re-renderizaba con la entrada ya cargada.
    expect(onReady).toHaveBeenCalledTimes(1);
  });

  it("[MB2-ZF2-16] los `null` (módulo ya cargado o sin switch) no se piden; un rechazo no tira (sin unhandled)", async () => {
    const onReady = vi.fn();
    const load = vi.fn(() => Promise.reject(new Error("x")));
    loadMenuChunks([null, load, null], onReady);
    await new Promise((r) => setTimeout(r, 0));
    expect(load).toHaveBeenCalledTimes(1);
    expect(onReady).not.toHaveBeenCalled();
  });

  it("[MB2-ZF2-17] la precarga en idle solo en escritorio (bajo 1024 y en tablet forzado el menú está oculto)", () => {
    expect(shouldIdlePreloadMenu("desktop")).toBe(true);
    expect(shouldIdlePreloadMenu("tablet")).toBe(false);
    expect(shouldIdlePreloadMenu("phone")).toBe(false);
    const menu = src("components/global/profile-menu.tsx");
    expect(menu).not.toMatch(/Promise\.all\(/);
    expect(menu).toMatch(/if \(!shouldIdlePreloadMenu\(tier\)\) return;/);
  });
});

describe("[MB2-ZF2] fila 55 · la clave de la sugerencia de tablet en un módulo sin React", () => {
  it("[MB2-ZF2-18] el componente y los E2E usan la MISMA clave (y el módulo no importa nada)", () => {
    expect(TIER_SUGGEST_KEY_COMPONENT).toBe(TIER_SUGGEST_KEY);
    expect(src("lib/ui-tier-suggest-constants.ts")).not.toMatch(/^import /m);
    const support = src("tests/e2e/support/mb2.ts");
    expect(support).toMatch(/import \{ TIER_SUGGEST_KEY \} from "\.\.\/\.\.\/\.\.\/lib\/ui-tier-suggest-constants";/);
    expect(support).toMatch(/export const TIER_SUGGEST_KEY_E2E = TIER_SUGGEST_KEY;/);
    expect(support).not.toMatch(/"kinesoft:ui-tier-suggest"/);
  });
});

describe("[MB2-ZF2] ZA-M1 (opcional) · el first load del shell solo trae `lib/pwa-storage`", () => {
  it("[MB2-ZF2-20] `sw-register` e `install-prompt` no alcanzan `lib/pwa-install-core` (regla de apertura, host, copy)", () => {
    const closure = [...importClosure(["components/pwa/sw-register.tsx"], new Map()).keys()];
    // Anti-false-green: el recorrido ve los imports (llega a install-prompt y al storage).
    expect(closure).toEqual(expect.arrayContaining(["components/pwa/install-prompt.ts", "lib/pwa-storage.ts"]));
    expect(closure).not.toContain("lib/pwa-install-core.ts");
    expect(closure).not.toContain("lib/pwa-install.ts");
  });

  it("[MB2-ZF2-21] el core los reexporta: la API de C-MB2-INSTALL (la que usa PP) no cambia", () => {
    expect(core.INSTALL_GUIDE_KEY).toBe(storage.INSTALL_GUIDE_KEY);
    expect(core.safeLocalStorage).toBe(storage.safeLocalStorage);
    expect(core.readInstallGuideState).toBe(storage.readInstallGuideState);
    expect(core.writeInstallGuideState).toBe(storage.writeInstallGuideState);
  });
});
