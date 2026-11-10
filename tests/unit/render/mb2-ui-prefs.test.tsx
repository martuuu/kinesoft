/**
 * [MB2-TIER] (§33 §4.1, C-MB2-TIER): `UiPrefsProvider` + `useUiPrefs` / `useUiTier`, el cableado con `TweaksProvider`
 * (chrome y riel salen de la cookie, no de localStorage) y el SSR del shell con la cookie. Componentes reales; se mockean
 * el router, la red (server actions) y los providers pesados (mismo molde que `in-app-shell.test.tsx`). Sin DOM en la
 * capa unit: para `set` se instala un `document`/`window` falso mínimo y se mira el efecto observable (la cookie
 * escrita, el atributo de <html>, el evento).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import type { ReactNode } from "react";

const prefsCalls = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/agenda",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }),
}));
vi.mock("@/lib/notifications", () => ({
  listNotifications: async () => ({ rows: [], unread: 0 }),
  markAllNotificationsRead: async () => ({ ok: true }),
  markNotificationRead: async () => ({ ok: true }),
}));
vi.mock("@/components/providers/arrival-alerts", () => ({ ArrivalAlerts: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock("@/components/providers/realtime-provider", () => ({
  RealtimeProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  useRealtime: () => ({ subscribe: () => () => {} }),
}));
vi.mock("@/components/global/command-palette", () => ({ CommandPalette: () => null }));
vi.mock("@/lib/preferences", () => ({
  updateUserPreferences: async (patch: unknown) => {
    prefsCalls.calls.push(patch);
    return { ok: true, data: undefined };
  },
  updateAgendaViewPrefs: async () => ({ ok: true, data: undefined }),
}));
vi.mock("@/lib/practitioner-public", () => ({ setPractitionerPublicBooking: async () => ({ ok: true, data: undefined }) }));

import { renderToStaticMarkup } from "react-dom/server";
import { AppShell } from "@/components/layout/app-shell";
import { TweaksProvider, useTweaks } from "@/components/layout/tweaks-context";
import { UiPrefsProvider, useUiPrefs, useUiPrefsOptional, useUiTier } from "@/components/layout/ui-prefs-context";
import { InstallGuideLauncher } from "@/components/pwa/install-guide-launcher";
import { InstallEntry } from "@/components/layout/install-entry";
import { UiTierSuggest } from "@/components/layout/ui-tier-suggest";
import { UI_DEFAULTS, UI_PREFS_EVENT, parseUiCookie, type UiPrefs } from "@/lib/ui-tier";
import { capabilitiesFor } from "@/lib/capabilities";
import { modulesFor } from "@/lib/tenant-modules";

const KINE = Array.from(modulesFor({ vertical: "KINESIOLOGY", plan: "CLINICA", publicBookingEnabled: false, moduleGrants: [], moduleRevokes: [] }));
const CAPS = Array.from(capabilitiesFor("OWNER"));
const src = (f: string) => readFileSync(join(process.cwd(), f), "utf8");

/** `document`/`window` falsos: registran la cookie escrita, los atributos de <html> y los eventos despachados. */
function installFakeDom(protocol = "https:") {
  const attrs = new Map<string, string>();
  const cookies: string[] = [];
  const events: string[] = [];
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
  g.window = {
    location: { protocol },
    dispatchEvent: (e: Event) => {
      events.push(e.type);
      return true;
    },
  };
  return { attrs, cookies, events };
}
afterEach(() => {
  const g = globalThis as Record<string, unknown>;
  delete g.document;
  delete g.window;
  prefsCalls.calls = [];
});

function captureUiPrefs(initial: UiPrefs) {
  const out: { set?: ReturnType<typeof useUiPrefs>["set"]; prefs?: UiPrefs } = {};
  function Probe() {
    const ui = useUiPrefs();
    out.set = ui.set;
    out.prefs = ui.prefs;
    return null;
  }
  renderToStaticMarkup(
    <UiPrefsProvider initial={initial} hasCookie>
      <Probe />
    </UiPrefsProvider>
  );
  return out;
}

describe("[MB2-TIER9] useUiPrefs().set: cookie y atributo al instante, sin recargar", () => {
  it("[MB2-TIER9] tier=tablet + barra fija: escribe ks_ui (Secure en HTTPS), pone los atributos y avisa con k:ui-prefs", () => {
    const { set, prefs } = captureUiPrefs(UI_DEFAULTS);
    expect(prefs).toEqual(UI_DEFAULTS);
    const dom = installFakeDom("https:");
    set?.({ tier: "tablet", bar: "fixed" });
    expect(dom.cookies).toEqual([
      "ks_ui=v1:tier=tablet&bar=fixed&hide=1&chrome=sidebar&rail=1; Path=/; Max-Age=34560000; SameSite=Lax; Secure",
    ]);
    expect(dom.attrs.get("data-ui-tier")).toBe("tablet");
    expect(dom.attrs.get("data-k-bnav")).toBe("fixed");
    expect(dom.attrs.get("data-k-bnav-autohide")).toBe("");
    expect(dom.events).toEqual([UI_PREFS_EVENT]);
    // Acumula sobre lo anterior (no vuelve al default) y saca el atributo al volver a automático.
    set?.({ tier: "auto", hide: false });
    expect(dom.cookies[1]).toMatch(/^ks_ui=v1:tier=auto&bar=fixed&hide=0&chrome=sidebar&rail=1; Path=\/;/);
    expect(dom.attrs.has("data-ui-tier")).toBe(false);
    expect(dom.attrs.has("data-k-bnav-autohide")).toBe(false);
  });

  it("[MB2-TIER9] un valor fuera del enum no llega a la cookie (queda el default de esa clave); en HTTP sin Secure", () => {
    const { set } = captureUiPrefs(UI_DEFAULTS);
    const dom = installFakeDom("http:");
    set?.({ chrome: "</script>" as never, rail: false });
    expect(dom.cookies).toEqual(["ks_ui=v1:tier=auto&bar=floating&hide=1&chrome=sidebar&rail=0; Path=/; Max-Age=34560000; SameSite=Lax"]);
  });

  it("[MB2-TIER9] fuera del provider: useUiPrefs tira, useUiPrefsOptional da null", () => {
    function Strict() {
      useUiPrefs();
      return null;
    }
    expect(() => renderToStaticMarkup(<Strict />)).toThrow(/UiPrefsProvider/);
    let seen: unknown = "unset";
    function Optional() {
      seen = useUiPrefsOptional();
      return null;
    }
    renderToStaticMarkup(<Optional />);
    expect(seen).toBeNull();
  });
});

describe("[MB2-TIER10] Tweaks: chrome y riel salen de la cookie (SSR sin salto)", () => {
  const shell = (cookie: string | undefined) =>
    renderToStaticMarkup(
      <UiPrefsProvider initial={parseUiCookie(cookie)} hasCookie={cookie !== undefined}>
        <TweaksProvider>
          <AppShell
            modules={KINE}
            caps={CAPS}
            realtime={{ driver: "off", tenantId: "t1" }}
            alertViewer={{ practitionerId: null, canOperateAll: true }}
            initialAlertPrefs={{ arrivalAlert: "off", callAlert: "off" } as never}
            userName="Ana Pérez"
          >
            <p>contenido</p>
          </AppShell>
        </TweaksProvider>
      </UiPrefsProvider>
    );

  it("[MB2-TIER10] cookie chrome=topbar → el SSR trae la barra superior (MB2-CHROME: el sidebar también; elige el CSS)", () => {
    const top = shell("v1:tier=auto&bar=floating&hide=1&chrome=topbar&rail=1");
    // MB2-CHROME (C-MB2-T): los dos chromes salen siempre y `html[data-k-chrome]` (bootScript) + el tier eligen en el
    // CSS; lo que se ve con cada cookie lo prueba `mb2-chrome.test.tsx`.
    expect(top).toMatch(/<div class="[^"]*topbarSlot[^"]*">\s*<header/);
    expect(top).toContain('aria-label="Menú de cuenta de Ana Pérez"');
    expect(top).toContain("<p>contenido</p>");
  });

  it("[MB2-TIER10] sin cookie: sidebar contraído (default); rail=0 → expandido", () => {
    const def = shell(undefined);
    expect(def).toMatch(/<aside[^>]*aria-label="Navegación principal"/);
    expect(def).toContain("width:64px");
    expect(shell("v1:chrome=sidebar&rail=0")).toContain("width:232px");
  });

  it("[MB2-TIER12] set('dashChrome') / set('sidebarCollapsed') de Apariencia van a la cookie, no al server", () => {
    const out: { t?: ReturnType<typeof useTweaks>["t"]; set?: ReturnType<typeof useTweaks>["set"] } = {};
    function Probe() {
      const ctx = useTweaks();
      out.t = ctx.t;
      out.set = ctx.set;
      return null;
    }
    renderToStaticMarkup(
      <UiPrefsProvider initial={{ ...UI_DEFAULTS, chrome: "topbar", rail: false }} hasCookie>
        <TweaksProvider>
          <Probe />
        </TweaksProvider>
      </UiPrefsProvider>
    );
    // El contexto de Tweaks expone lo de la cookie (las pantallas que leen `t.dashChrome` no cambian).
    expect(out.t?.dashChrome).toBe("topbar");
    expect(out.t?.sidebarCollapsed).toBe(false);
    const dom = installFakeDom();
    out.set?.("dashChrome", "sidebar");
    expect(dom.cookies.at(-1)).toMatch(/^ks_ui=v1:tier=auto&bar=floating&hide=1&chrome=sidebar&rail=0;/);
    expect(dom.attrs.get("data-k-chrome")).toBe("sidebar");
    out.set?.("sidebarCollapsed", true);
    expect(dom.cookies.at(-1)).toMatch(/&chrome=sidebar&rail=1;/);
    expect(prefsCalls.calls).toEqual([]);
  });
});

describe("[MB2-TIER11] useUiTier: snapshot de server = tablet si está forzado, desktop si no", () => {
  function Tier() {
    return <i>{useUiTier()}</i>;
  }
  it("[MB2-TIER11] SSR", () => {
    const at = (p: UiPrefs) =>
      renderToStaticMarkup(
        <UiPrefsProvider initial={p} hasCookie>
          <Tier />
        </UiPrefsProvider>
      );
    expect(at(UI_DEFAULTS)).toBe("<i>desktop</i>");
    expect(at({ ...UI_DEFAULTS, tier: "tablet" })).toBe("<i>tablet</i>");
    // Sin provider (tests sueltos): desktop.
    expect(renderToStaticMarkup(<Tier />)).toBe("<i>desktop</i>");
  });
});

describe("[MB2-TIER13] cableado del layout (app), el shell y Playwright", () => {
  it("[MB2-TIER13] el layout lee ks_ui, monta UiPrefsProvider sobre Tweaks y emite bootScript (no paletteScript)", () => {
    const layout = src("app/(app)/layout.tsx");
    expect(layout).toMatch(/cookies\(\)\.get\(UI_COOKIE\)\?\.value/);
    expect(layout).toMatch(/<UiPrefsProvider initial=\{ui\} hasCookie=\{uiRaw !== undefined\}>\s*(\{\/\*[\s\S]*?\*\/\}\s*)?<TweaksProvider/);
    expect(layout).toContain("bootScript(prefs.palette, brand.palette, uiRaw === undefined ? null : ui)");
    expect(layout).not.toMatch(/function paletteScript/);
    // Nunca en el root: haría dinámicas a las públicas.
    const root = src("app/layout.tsx");
    expect(root).not.toMatch(/ks_ui|UI_COOKIE|bootScript|cookies\(\)/);
  });

  it("[MB2-TIER14] AppShell: --k-topbar-h a 0 con la barra oculta y saca los atributos al desmontar; monta los stubs", () => {
    const shell = src("components/layout/app-shell.tsx");
    expect(shell).toMatch(/if \(h > 0\) root\.style\.setProperty\("--k-topbar-h", `\$\{Math\.ceil\(h\)\}px`\);\s*else root\.style\.setProperty\("--k-topbar-h", "0px"\);/);
    expect(shell).toMatch(/return \(\) => clearUiRootAttributes\(document\.documentElement\)/);
    expect(shell).toContain("<InstallGuideLauncher />");
    expect(shell).toContain("<UiTierSuggest onOpenAppearance={openAppearance} />");
  });

  it("[MB2-TIER14] en el server InstallGuideLauncher / UiTierSuggest / InstallEntry no pintan nada", () => {
    expect(renderToStaticMarkup(<InstallGuideLauncher />)).toBe("");
    expect(renderToStaticMarkup(<UiTierSuggest onOpenAppearance={() => {}} />)).toBe("");
    for (const v of ["more", "account-menu", "settings"] as const) expect(renderToStaticMarkup(<InstallEntry variant={v} />)).toBe("");
  });

  it("[MB2-TIER15] Playwright: el proyecto chromium excluye @390/@tablet/@desk (E9)", () => {
    const cfg = src("playwright.config.ts");
    const chromium = cfg.slice(cfg.indexOf('name: "chromium"'), cfg.indexOf('name: "mobile-390"'));
    expect(chromium).toContain("grepInvert: /@390|@tablet|@desk/");
  });
});
