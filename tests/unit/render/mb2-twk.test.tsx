/**
 * [MB2-TWK] (§33 §4.1: C-MB2-NAV «Apariencia … = Drawer side=bottom», C-MB2-T «Sugerencia», C-MB2-TIER; enmienda E2).
 *
 * Mismo molde que `mb2-ui-prefs.test.tsx` y `tweaks-panel.test.tsx`: vitest en `node` (sin jsdom). El panel se
 * renderiza con `renderToStaticMarkup` y los providers reales (`UiPrefsProvider`, `TweaksProvider`, `ToastProvider`).
 * Los clics se prueban llamando a los controles sin hooks (`BarStyleControls`, `TierControl`, `TierSuggestCard`) y
 * disparando el `onClick` real de cada botón; lo que escriben pasa por el `set` REAL de `useUiPrefs` sobre un
 * `document`/`window` falso mínimo (efecto observable: la cookie `ks_ui` escrita y el atributo de `<html>`).
 *
 * Lo único mockeado: la red (server actions de preferencias), `useConfirm` del Drawer (sin ConfirmProvider) y
 * `useUiTier` (el ancho: sin DOM el snapshot del server es siempre «desktop»/«tablet forzado», nunca «phone»).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const tierMock = vi.hoisted(() => ({ value: "desktop" as "phone" | "tablet" | "desktop" }));
vi.mock("@/components/layout/ui-prefs-context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/layout/ui-prefs-context")>();
  return { ...actual, useUiTier: () => tierMock.value };
});
vi.mock("@/components/ui/confirm-dialog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui/confirm-dialog")>();
  return { ...actual, useConfirm: () => vi.fn(async () => true) };
});
vi.mock("@/lib/preferences", () => ({
  updateUserPreferences: async (patch: unknown) => ({ ok: true, data: patch }),
  updateAgendaViewPrefs: async (patch: unknown) => ({ ok: true, data: patch }),
}));

import { TweaksProvider, useTweaks } from "@/components/layout/tweaks-context";
import {
  TweaksPanel,
  BarStyleControls,
  TierControl,
  changeTier,
  BAR_STYLE_HINT,
  TIER_HELP_TEXT,
} from "@/components/layout/tweaks-panel";
import {
  UiTierSuggest,
  TierSuggestCard,
  runTierSuggest,
  tierSuggestSeen,
  tryTabletTier,
  readTierSuggestEnv,
  TIER_SUGGEST_KEY,
  TIER_SUGGEST_IDLE_MS,
  TIER_SUGGEST_TEXT,
  TIER_TRIED_TEXT,
  type TierSuggestEnv,
} from "@/components/layout/ui-tier-suggest";
import { UiPrefsProvider, useUiPrefs } from "@/components/layout/ui-prefs-context";
import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import { ToastProvider } from "@/components/ui/toast";
import { modulesFor } from "@/lib/tenant-modules";
import { UI_DEFAULTS, type UiPrefs } from "@/lib/ui-tier";

const CLINICA = Array.from(modulesFor({ vertical: "KINESIOLOGY", plan: "CLINICA", publicBookingEnabled: false, moduleGrants: [], moduleRevokes: [] }));
const GLOBALS = readFileSync(join(process.cwd(), "app/globals.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

function ForceOpen({ children }: { children: ReactNode }) {
  const { t } = useTweaks();
  // Solo para el render estático (sin effects): abre el panel del provider real.
  (t as { minimised: boolean }).minimised = false;
  return <>{children}</>;
}

function panel(o: { tier: "phone" | "tablet" | "desktop"; prefs?: UiPrefs; canReception?: boolean }) {
  tierMock.value = o.tier;
  return renderToStaticMarkup(
    <ToastProvider>
      <TenantModulesProvider modules={CLINICA}>
        <UiPrefsProvider initial={o.prefs ?? UI_DEFAULTS} hasCookie>
          <TweaksProvider>
            <ForceOpen>
              <TweaksPanel canReception={o.canReception ?? false} />
            </ForceOpen>
          </TweaksProvider>
        </UiPrefsProvider>
      </TenantModulesProvider>
    </ToastProvider>
  );
}

/** `document`/`window` falsos (mismo recurso que `mb2-ui-prefs.test.tsx`): cookie, atributos de <html> y eventos. */
function installFakeDom() {
  const attrs = new Map<string, string>();
  const cookies: string[] = [];
  const g = globalThis as Record<string, unknown>;
  g.document = {
    documentElement: {
      setAttribute: (k: string, v: string) => void attrs.set(k, v),
      removeAttribute: (k: string) => void attrs.delete(k),
      getAttribute: (k: string) => attrs.get(k) ?? null,
    },
    set cookie(v: string) {
      cookies.push(v);
    },
  };
  g.window = { location: { protocol: "https:" }, dispatchEvent: () => true };
  return { attrs, cookies };
}

/** El `useUiPrefs()` real de un provider montado en SSR (su `set` es el que corre en la app). */
function realUiPrefs(initial: UiPrefs = UI_DEFAULTS) {
  const out: { ui?: ReturnType<typeof useUiPrefs> } = {};
  function Probe() {
    out.ui = useUiPrefs();
    return null;
  }
  renderToStaticMarkup(
    <UiPrefsProvider initial={initial} hasCookie>
      <Probe />
    </UiPrefsProvider>
  );
  // `prefs` del objeto capturado no se actualiza (no hay re-render en SSR): se lee la última cookie.
  return out.ui!;
}

type Btn = ReactElement<{ onClick?: () => void; "aria-pressed"?: boolean; "aria-label"?: string; children?: ReactNode }>;
/** Botones del árbol, expandiendo los componentes sin hooks (Radio, Button) para llegar al `<button>` real. */
function buttons(node: ReactNode): Btn[] {
  const out: Btn[] = [];
  const walk = (n: ReactNode) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!isValidElement(n)) return;
    if (typeof n.type === "function") return walk((n.type as (p: unknown) => ReactNode)(n.props));
    if (n.type === "button") out.push(n as Btn);
    walk((n.props as { children?: ReactNode }).children);
  };
  walk(node);
  return out;
}
const textOf = (n: ReactNode): string => {
  if (n == null || typeof n === "boolean") return "";
  if (typeof n === "string" || typeof n === "number") return String(n);
  if (Array.isArray(n)) return n.map(textOf).join("");
  if (isValidElement(n)) return textOf((n.props as { children?: ReactNode }).children);
  return "";
};
const byText = (list: Btn[], text: string) => {
  const b = list.find((x) => textOf(x.props.children).trim() === text);
  if (!b) throw new Error(`no hay botón «${text}»`);
  return b;
};

beforeEach(() => {
  tierMock.value = "desktop";
});
afterEach(() => {
  const g = globalThis as Record<string, unknown>;
  delete g.document;
  delete g.window;
});

describe("[MB2-TWK1] Apariencia en el celular: hoja inferior (Drawer side=bottom)", () => {
  it("[MB2-TWK1] bajo 768: hoja con grupos y filas de ≥ 44, cierre de 44, sin la caja flotante de 296", () => {
    const html = panel({ tier: "phone" });
    // Es el Drawer real en modo hoja: diálogo modal, clase de hoja, título.
    expect(html).toMatch(/<aside[^>]*role="dialog"[^>]*aria-modal="true"[^>]*aria-label="Apariencia"[^>]*class="[^"]*k-sheet-panel/);
    expect(html).toContain('class="k-sheet-close"');
    expect(html).not.toContain('aria-label="Cerrar Apariencia"');
    expect(html).not.toContain("width:296px");
    // Grupos y filas del prototipo.
    expect(html).toContain('class="k-sheet-group"');
    expect((html.match(/class="k-sheet-row"/g) ?? []).length).toBeGreaterThanOrEqual(2);
    // Los segmentados de la hoja tienen 44 de alto (área tocable entera, no solo visual).
    expect(html).toMatch(/aria-pressed="true"[^>]*style="[^"]*min-height:44px/);
    // Las medidas de la hoja (globals.css de PRIM): filas de 52, cierre de 44, hasta 85dvh.
    const row = GLOBALS.match(/\.k-sheet-row\s*\{([^}]*)\}/)![1];
    expect(row).toMatch(/min-height:\s*52px/);
    const sheet = GLOBALS.match(/\.k-sheet-panel\s*\{([^}]*)\}/)![1];
    expect(sheet).toMatch(/max-height:\s*85dvh/);
  });

  it("[MB2-TWK1] en el celular: «Barra inferior» sí; «Diseño de pantalla», navegación y tira de días no (no aplican < 768)", () => {
    const html = panel({ tier: "phone" });
    expect(html).toContain(">Barra inferior<");
    expect(html).toContain(">Estilo<");
    expect(html).toContain(">Ocultar al scrollear<");
    expect(html).not.toContain("Diseño de pantalla");
    expect(html).not.toContain("Barra lateral contraída");
    expect(html).not.toContain("Tira de días");
    // Lo que sí aplica sigue: paleta, aviso de espera, sábado y domingo.
    expect(html).toContain('aria-label="Paleta Celeste"');
    expect(html).toContain("Aviso de espera");
    expect(html).toContain("Mostrar sábado");
  });

  it("[MB2-TWK2] tablet y escritorio: sigue el panel, con cierre y switches con área tocable de 44 (.k-hit44)", () => {
    for (const tier of ["desktop", "tablet"] as const) {
      const html = panel({ tier });
      expect(html).toMatch(/<aside aria-label="Apariencia"/);
      expect(html).not.toContain("k-sheet-panel");
      expect(html).toMatch(/<button type="button" aria-label="Cerrar Apariencia" class="k-hit44"/);
      const switches = html.match(/<button[^>]*role="switch"[^>]*>/g) ?? [];
      // [MB2-ZF1] (ZB-M6) en tablet no van «Barra lateral contraída» ni «Tira de días» (no cambian nada ahí).
      expect(switches.length).toBeGreaterThanOrEqual(tier === "tablet" ? 2 : 3);
      for (const s of switches) expect(s).toContain('class="k-hit44"');
      // Debajo de modales (40), Drawers (45) y toasts (90), como antes.
      expect(html).toContain("z-index:35");
      // Desde 768: «Diseño de pantalla» con su ayuda; la barra inferior no existe ahí.
      expect(html).toContain(">Diseño de pantalla<");
      expect(html).toContain(TIER_HELP_TEXT);
      expect(html).not.toContain(">Barra inferior<");
    }
    expect(TIER_HELP_TEXT).toBe("En pantallas chicas, el diseño tablet muestra el menú en un riel y barras más compactas.");
  });
});

describe("[MB2-TWK3] Barra inferior: dos ejes (E2) que escriben la cookie y el atributo al instante", () => {
  it("[MB2-TWK3] default Flotante + Sí; «Fija» → bar=fixed y data-k-bnav; «No» → hide=0 y sin data-k-bnav-autohide", () => {
    const ui = realUiPrefs();
    const dom = installFakeDom();
    const tree = BarStyleControls({ bar: UI_DEFAULTS.bar, hide: UI_DEFAULTS.hide, onChange: ui.set });
    const list = buttons(tree);
    expect(byText(list, "Flotante").props["aria-pressed"]).toBe(true);
    expect(byText(list, "Fija").props["aria-pressed"]).toBe(false);
    expect(byText(list, "Sí").props["aria-pressed"]).toBe(true);
    expect(byText(list, "No").props["aria-pressed"]).toBe(false);

    byText(list, "Fija").props.onClick!();
    expect(dom.cookies.at(-1)).toMatch(/^ks_ui=v1:tier=auto&bar=fixed&hide=1&/);
    expect(dom.attrs.get("data-k-bnav")).toBe("fixed");
    expect(dom.attrs.get("data-k-bnav-autohide")).toBe("");

    byText(list, "No").props.onClick!();
    expect(dom.cookies.at(-1)).toMatch(/^ks_ui=v1:tier=auto&bar=fixed&hide=0&/);
    expect(dom.attrs.has("data-k-bnav-autohide")).toBe(false);

    byText(list, "Flotante").props.onClick!();
    byText(list, "Sí").props.onClick!();
    expect(dom.cookies.at(-1)).toMatch(/^ks_ui=v1:tier=auto&bar=floating&hide=1&/);
    expect(dom.attrs.get("data-k-bnav")).toBe("floating");
  });

  it("[MB2-TWK3] la ayuda cambia con el estilo y el «ocultar» avisa lo de reducir movimiento", () => {
    expect(textOf(BarStyleControls({ bar: "fixed", hide: false, onChange: () => {} }))).toContain(BAR_STYLE_HINT.fixed);
    expect(textOf(BarStyleControls({ bar: "floating", hide: false, onChange: () => {} }))).toContain(BAR_STYLE_HINT.floating);
    expect(textOf(BarStyleControls({ bar: "floating", hide: true, onChange: () => {} }))).toMatch(/Reducir movimiento/);
  });
});

describe("[MB2-TWK4] «Diseño de pantalla»: Automático / Tablet escribe tier, con Deshacer", () => {
  it("[MB2-TWK4] Tablet → tier=tablet + data-ui-tier; el toast trae Deshacer y vuelve a Automático", () => {
    const ui = realUiPrefs();
    const dom = installFakeDom();
    const toasts: { title: string; action?: { label: string; onClick: () => void } }[] = [];
    const toast = { success: (title: string, o?: { action?: { label: string; onClick: () => void } }) => (toasts.push({ title, action: o?.action }), "id") };

    const list = buttons(TierControl({ tier: "auto", onChange: (v) => changeTier(ui, "auto", v, toast) }));
    expect(byText(list, "Automático").props["aria-pressed"]).toBe(true);
    byText(list, "Tablet").props.onClick!();
    expect(dom.cookies.at(-1)).toMatch(/^ks_ui=v1:tier=tablet&/);
    expect(dom.attrs.get("data-ui-tier")).toBe("tablet");
    expect(toasts).toHaveLength(1);
    expect(toasts[0].action?.label).toBe("Deshacer");

    toasts[0].action!.onClick();
    expect(dom.cookies.at(-1)).toMatch(/^ks_ui=v1:tier=auto&/);
    expect(dom.attrs.has("data-ui-tier")).toBe(false);
  });

  it("[MB2-TWK4] elegir el que ya está no escribe ni avisa; con tier forzado el panel marca «Tablet»", () => {
    const ui = realUiPrefs();
    const dom = installFakeDom();
    const toasts: string[] = [];
    changeTier(ui, "auto", "auto", { success: (t: string) => (toasts.push(t), "id") });
    expect(dom.cookies).toEqual([]);
    expect(toasts).toEqual([]);
    expect(panel({ tier: "tablet", prefs: { ...UI_DEFAULTS, tier: "tablet" } })).toMatch(/aria-pressed="true"[^>]*>Tablet</);
  });
});

/** Reloj y actividad manuales para `runTierSuggest` (el componente le pasa los de `window`). */
function harness(env: Partial<TierSuggestEnv> = {}, storage: Map<string, string> | "throws" | null = new Map()) {
  let timer: { fn: () => void; ms: number } | null = null;
  const listeners = new Set<() => void>();
  const shown: number[] = [];
  const store =
    storage === "throws"
      ? { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } }
      : storage && { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v) };
  const full: TierSuggestEnv = { tier: "auto", pointerFine: true, screenWidth: 1280, viewportWidth: 1280, overlayOpen: false, ...env };
  const stop = runTierSuggest({
    storage: store,
    readEnv: () => full,
    setTimer: (fn, ms) => ((timer = { fn, ms }), 1),
    clearTimer: () => void (timer = null),
    onActivity: (fn) => (listeners.add(fn), () => listeners.delete(fn)),
    show: () => void shown.push(1),
  });
  return {
    env: full,
    shown,
    stop,
    elapse: () => {
      const t = timer;
      timer = null;
      t?.fn();
    },
    timerMs: () => timer?.ms ?? null,
    activity: () => listeners.forEach((l) => l()),
    listening: () => listeners.size,
  };
}

describe("[MB2-TWK5] Sugerencia del modo tablet: una sola vez por dispositivo, tras 5 s quieto", () => {
  it("[MB2-TWK5] aparece a los 5 s sin actividad; la actividad reinicia la cuenta; se anota en localStorage", () => {
    const storage = new Map<string, string>();
    const h = harness({}, storage);
    expect(h.timerMs()).toBe(TIER_SUGGEST_IDLE_MS);
    expect(TIER_SUGGEST_IDLE_MS).toBe(5000);
    h.activity();
    expect(h.shown).toEqual([]);
    expect(h.timerMs()).toBe(5000);
    h.elapse();
    expect(h.shown).toEqual([1]);
    expect(storage.has(TIER_SUGGEST_KEY)).toBe(true);
    expect(TIER_SUGGEST_KEY).toBe("kinesoft:ui-tier-suggest");
    // Ya mostrada: deja de escuchar.
    expect(h.listening()).toBe(0);
  });

  it("[MB2-TWK5] aparece una sola vez: la segunda carga (mismo storage) no arma nada", () => {
    const storage = new Map<string, string>();
    const first = harness({}, storage);
    first.elapse();
    expect(first.shown).toEqual([1]);
    const second = harness({}, storage);
    expect(second.timerMs()).toBeNull();
    second.elapse();
    expect(second.shown).toEqual([]);
    expect(tierSuggestSeen({ getItem: (k) => storage.get(k) ?? null })).toBe(true);
  });

  it("[MB2-TWK6] no aparece con tier forzado, con puntero grueso, en pantallas grandes ni con la ventana < 1024", () => {
    for (const env of [{ tier: "tablet" as const }, { pointerFine: false }, { screenWidth: 1920 }, { viewportWidth: 900 }]) {
      const storage = new Map<string, string>();
      const h = harness(env, storage);
      h.elapse();
      expect(h.shown).toEqual([]);
      // No se gasta la «única vez» en un dispositivo que no la iba a ver.
      expect(storage.has(TIER_SUGGEST_KEY)).toBe(false);
    }
  });

  it("[MB2-TWK6] con un Drawer abierto espera a la próxima pausa; con storage bloqueado no aparece (ni tira)", () => {
    const h = harness({ overlayOpen: true });
    h.elapse();
    expect(h.shown).toEqual([]);
    h.env.overlayOpen = false;
    h.activity();
    h.elapse();
    expect(h.shown).toEqual([1]);

    const blocked = harness({}, "throws");
    blocked.elapse();
    expect(blocked.shown).toEqual([]);
    expect(harness({}, null).timerMs()).toBeNull();
  });

  it("[MB2-TWK6] readTierSuggestEnv lee puntero, pantalla, ventana y la marca de Drawer abierto del <html>", () => {
    const env = readTierSuggestEnv(
      {
        matchMedia: (q: string) => ({ matches: q === "(pointer: fine)" }),
        screen: { width: 1366 },
        innerWidth: 1280,
      },
      { hasAttribute: (a: string) => a === "data-k-drawer-open" },
      "auto"
    );
    expect(env).toEqual({ tier: "auto", pointerFine: true, screenWidth: 1366, viewportWidth: 1280, overlayOpen: true });
    // Sin matchMedia (navegador viejo o test): no se sugiere.
    expect(readTierSuggestEnv({ screen: { width: 1280 }, innerWidth: 1280 }, null, "auto").pointerFine).toBe(false);
  });

  it("[MB2-TWK6b] un diálogo [aria-modal=\"true\"] abierto (la guía de instalación en modal) también es capa abierta", () => {
    const win = { matchMedia: (q: string) => ({ matches: q === "(pointer: fine)" }), screen: { width: 1366 }, innerWidth: 1280 };
    const sels: string[] = [];
    const withModal = {
      hasAttribute: () => false,
      querySelector: (sel: string) => (sels.push(sel), sel === '[aria-modal="true"]' ? {} : null),
    };
    expect(readTierSuggestEnv(win, withModal, "auto").overlayOpen).toBe(true);
    expect(sels).toContain('[aria-modal="true"]');
    expect(readTierSuggestEnv(win, { hasAttribute: () => false, querySelector: () => null }, "auto").overlayOpen).toBe(false);
    // Y con la capa abierta, la quietud cumplida no la muestra: espera a la próxima pausa.
    let overlay = true;
    let fire: (() => void) | null = null;
    let activity: (() => void) | null = null;
    let shown = 0;
    const store = new Map<string, string>();
    runTierSuggest({
      storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v) },
      readEnv: () => readTierSuggestEnv(win, { hasAttribute: () => false, querySelector: () => (overlay ? {} : null) }, "auto"),
      setTimer: (fn) => ((fire = fn), 1),
      clearTimer: () => {},
      onActivity: (fn) => ((activity = fn), () => {}),
      show: () => void shown++,
    });
    fire!();
    expect(shown).toBe(0);
    expect(store.has(TIER_SUGGEST_KEY)).toBe(false);
    // Se cierra la guía (clic = actividad): vuelve a contar y a la próxima quietud sí se muestra.
    overlay = false;
    activity!();
    fire!();
    expect(shown).toBe(1);
    expect(store.has(TIER_SUGGEST_KEY)).toBe(true);
  });
});

describe("[MB2-TWK7] Sugerencia: «Probar» aplica al instante y «Deshacer» vuelve; «Ahora no» cierra", () => {
  it("[MB2-TWK7] copy y botones de la tarjeta (voseo, sin «→»)", () => {
    expect(TIER_SUGGEST_TEXT).toBe("Tu pantalla es chica: probá el diseño tablet, con el menú en riel y barras más compactas.");
    expect(TIER_TRIED_TEXT).toBe("Listo. Lo cambiás en Apariencia.");
    const calls: string[] = [];
    const tree = TierSuggestCard({ onTry: () => calls.push("try"), onDismiss: () => calls.push("no") });
    const html = renderToStaticMarkup(tree);
    expect(html).toContain(TIER_SUGGEST_TEXT);
    expect(html).not.toContain("→");
    const list = buttons(tree);
    byText(list, "Probar").props.onClick!();
    byText(list, "Ahora no").props.onClick!();
    expect(calls).toEqual(["try", "no"]);
  });

  it("[MB2-TWK7] Probar → tier=tablet en la cookie y el <html>; Deshacer → vuelve al estado anterior", () => {
    const ui = realUiPrefs();
    const dom = installFakeDom();
    const toasts: { title: string; action?: { label: string; onClick: () => void } }[] = [];
    tryTabletTier(ui, "auto", { success: (title, o) => (toasts.push({ title, action: o?.action }), "id") });
    expect(dom.cookies.at(-1)).toMatch(/^ks_ui=v1:tier=tablet&bar=floating&hide=1&/);
    expect(dom.attrs.get("data-ui-tier")).toBe("tablet");
    expect(toasts).toEqual([{ title: TIER_TRIED_TEXT, action: { label: "Deshacer", onClick: expect.any(Function) } }]);
    toasts[0].action!.onClick();
    expect(dom.cookies.at(-1)).toMatch(/^ks_ui=v1:tier=auto&bar=floating&hide=1&/);
    expect(dom.attrs.has("data-ui-tier")).toBe(false);
  });

  it("[MB2-TWK7] en SSR no pinta nada y no necesita ToastProvider (el AppShell lo monta en todas las pantallas)", () => {
    expect(renderToStaticMarkup(<UiTierSuggest onOpenAppearance={() => {}} />)).toBe("");
    expect(
      renderToStaticMarkup(
        <UiPrefsProvider initial={UI_DEFAULTS} hasCookie>
          <UiTierSuggest onOpenAppearance={() => {}} />
        </UiPrefsProvider>
      )
    ).toBe("");
  });
});
