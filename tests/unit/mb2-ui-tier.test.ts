import { describe, expect, it } from "vitest";
import {
  LEGACY_TWEAKS_KEY,
  UI_COOKIE,
  UI_COOKIE_MAX_AGE_S,
  UI_COOKIE_MAX_LENGTH,
  UI_DEFAULTS,
  applyUiRootAttributes,
  buildBootScript,
  clearUiRootAttributes,
  parseUiCookie,
  serializeUiCookie,
  shouldSuggestTablet,
  uiCookieString,
  uiPrefsFromLegacyTweaks,
  uiTierFrom,
  type UiPrefs,
} from "@/lib/ui-tier";

/**
 * [MB2-TIER] (§33 §4.1, C-MB2-TIER con la enmienda E2): cookie `ks_ui` por dispositivo, migración de `kinesoft:tweaks`,
 * script de arranque sin flash y la regla de la sugerencia del modo tablet. Todo con los símbolos reales de
 * `lib/ui-tier.ts`; el script se EJECUTA contra un `document`/`localStorage` falsos (sin DOM en la capa unit).
 */

const ALL: UiPrefs = { tier: "tablet", bar: "fixed", hide: false, chrome: "topbar", rail: false };

describe("[MB2-TIER1] parse/serialize de la cookie ks_ui", () => {
  it("[MB2-TIER1] defaults literales del contrato (flotante + oculta al scrollear) y round-trip", () => {
    expect(UI_COOKIE).toBe("ks_ui");
    expect(UI_DEFAULTS).toEqual({ tier: "auto", bar: "floating", hide: true, chrome: "sidebar", rail: true });
    expect(serializeUiCookie(UI_DEFAULTS)).toBe("v1:tier=auto&bar=floating&hide=1&chrome=sidebar&rail=1");
    expect(serializeUiCookie(ALL)).toBe("v1:tier=tablet&bar=fixed&hide=0&chrome=topbar&rail=0");
    for (const p of [UI_DEFAULTS, ALL, { ...UI_DEFAULTS, chrome: "topbar" as const }]) {
      expect(parseUiCookie(serializeUiCookie(p))).toEqual(p);
    }
  });

  it("[MB2-TIER2] tolerante: valor desconocido → default de esa clave; claves extra, orden y repetidos no rompen", () => {
    expect(parseUiCookie("v1:tier=phablet&bar=fixed&hide=2&chrome=topbar&rail=x")).toEqual({
      ...UI_DEFAULTS,
      bar: "fixed",
      chrome: "topbar",
    });
    expect(parseUiCookie("v1:rail=0&zzz=1&chrome=topbar&&=&tier")).toEqual({ ...UI_DEFAULTS, rail: false, chrome: "topbar" });
    // `__proto__` y compañía no tocan nada.
    expect(parseUiCookie("v1:__proto__=1&constructor=x&tier=tablet")).toEqual({ ...UI_DEFAULTS, tier: "tablet" });
    expect(Object.getPrototypeOf(parseUiCookie("v1:__proto__=x"))).toBe(Object.prototype);
  });

  it("[MB2-TIER2] sin cookie, basura, otra versión o más de 200 caracteres → defaults", () => {
    for (const raw of [undefined, null, "", "basura", "tier=tablet", "v2:tier=tablet", "V1:tier=tablet", "v1"]) {
      expect(parseUiCookie(raw), String(raw)).toEqual(UI_DEFAULTS);
    }
    expect(UI_COOKIE_MAX_LENGTH).toBe(200);
    const long = "v1:tier=tablet&" + "x=1&".repeat(60);
    expect(long.length).toBeGreaterThan(200);
    expect(parseUiCookie(long)).toEqual(UI_DEFAULTS);
    // Justo en el tope todavía se lee.
    const edge = ("v1:tier=tablet&" + "x".repeat(200)).slice(0, 200);
    expect(parseUiCookie(edge).tier).toBe("tablet");
  });

  it("[MB2-TIER3] la escritura: path /, Lax, 400 días, Secure solo en HTTPS", () => {
    expect(UI_COOKIE_MAX_AGE_S).toBe(400 * 24 * 60 * 60);
    const plain = uiCookieString(ALL, { secure: false });
    expect(plain).toBe("ks_ui=v1:tier=tablet&bar=fixed&hide=0&chrome=topbar&rail=0; Path=/; Max-Age=34560000; SameSite=Lax");
    expect(uiCookieString(ALL, { secure: true })).toBe(`${plain}; Secure`);
  });
});

describe("[MB2-TIER4] migración silenciosa desde localStorage (kinesoft:tweaks)", () => {
  it("[MB2-TIER4] dashChrome y sidebarCollapsed pasan a la cookie; el resto queda en el default", () => {
    expect(LEGACY_TWEAKS_KEY).toBe("kinesoft:tweaks");
    expect(uiPrefsFromLegacyTweaks(JSON.stringify({ palette: "mint", dashChrome: "topbar", sidebarCollapsed: false }))).toEqual({
      ...UI_DEFAULTS,
      chrome: "topbar",
      rail: false,
    });
    expect(uiPrefsFromLegacyTweaks(JSON.stringify({ dashChrome: "sidebar", sidebarCollapsed: true }))).toEqual(UI_DEFAULTS);
    for (const raw of [null, "", "{no json", "null", "42", JSON.stringify({ dashChrome: "x", sidebarCollapsed: "no" })]) {
      expect(uiPrefsFromLegacyTweaks(raw), String(raw)).toEqual(UI_DEFAULTS);
    }
  });
});

/** `document.documentElement` y `localStorage` falsos: lo justo para ejecutar el script inline. */
function runBoot(script: string, stored: string | null, opts: { storageThrows?: boolean } = {}) {
  const attrs = new Map<string, string>();
  const documentElement = {
    setAttribute: (k: string, v: string) => void attrs.set(k, String(v)),
    removeAttribute: (k: string) => void attrs.delete(k),
    getAttribute: (k: string) => attrs.get(k) ?? null,
  };
  const localStorage = {
    getItem: (k: string) => {
      if (opts.storageThrows) throw new Error("SecurityError");
      return k === LEGACY_TWEAKS_KEY ? stored : null;
    },
  };
  new Function("document", "window", script)({ documentElement }, { localStorage });
  return Object.fromEntries(attrs);
}

describe("[MB2-TIER5] bootScript: atributos de <html> antes de pintar", () => {
  const P = ["sky", "mint", "coral", "violet"] as const;

  it("[MB2-TIER5] con cookie: chrome, barra, autohide y tier forzado salen de la cookie (localStorage no manda)", () => {
    const s = buildBootScript({ allowedPalettes: P, serverPalette: "mint", ui: ALL });
    expect(runBoot(s, JSON.stringify({ dashChrome: "sidebar", palette: "coral" }))).toEqual({
      "data-palette": "mint",
      "data-k-chrome": "topbar",
      "data-k-bnav": "fixed",
      "data-ui-tier": "tablet",
    });
    const d = runBoot(buildBootScript({ allowedPalettes: P, serverPalette: null, ui: UI_DEFAULTS }), null);
    expect(d).toEqual({ "data-palette": "sky", "data-k-chrome": "sidebar", "data-k-bnav": "floating", "data-k-bnav-autohide": "" });
  });

  it("[MB2-TIER5] sin cookie (ui null): lee kinesoft:tweaks igual que la migración del cliente", () => {
    const s = buildBootScript({ allowedPalettes: P, serverPalette: null, ui: null });
    const raw = JSON.stringify({ palette: "coral", dashChrome: "topbar", sidebarCollapsed: false });
    const out = runBoot(s, raw);
    const migrated = uiPrefsFromLegacyTweaks(raw);
    expect(out["data-palette"]).toBe("coral");
    expect(out["data-k-chrome"]).toBe(migrated.chrome);
    expect(out["data-k-bnav"]).toBe(migrated.bar);
    expect("data-k-bnav-autohide" in out).toBe(migrated.hide);
    expect("data-ui-tier" in out).toBe(false);
    // Paleta fuera de la lista de este consultorio → sky; storage bloqueado → defaults, sin tirar.
    expect(runBoot(s, JSON.stringify({ palette: "tmp" }))["data-palette"]).toBe("sky");
    expect(runBoot(s, null, { storageThrows: true })).toEqual({
      "data-palette": "sky",
      "data-k-chrome": "sidebar",
      "data-k-bnav": "floating",
      "data-k-bnav-autohide": "",
    });
  });

  it("[MB2-TIER5] los helpers del cliente ponen y sacan los mismos atributos que el script", () => {
    const attrs = new Map<string, string>();
    const el = {
      setAttribute: (k: string, v: string) => void attrs.set(k, v),
      removeAttribute: (k: string) => void attrs.delete(k),
    };
    attrs.set("data-ui-tier", "tablet");
    applyUiRootAttributes(el, UI_DEFAULTS);
    expect(Object.fromEntries(attrs)).toEqual({ "data-k-chrome": "sidebar", "data-k-bnav": "floating", "data-k-bnav-autohide": "" });
    attrs.set("data-palette", "mint");
    attrs.set("data-k-drawer-open", "");
    clearUiRootAttributes(el);
    // Saca los del contrato (paleta incluida) y deja los ajenos.
    expect(Object.fromEntries(attrs)).toEqual({ "data-k-drawer-open": "" });
  });
});

describe("[MB2-TIER6] el script no inyecta HTML aunque la cookie traiga </script>", () => {
  it("[MB2-TIER6] una cookie hostil se parsea a enums y el script no lleva '<'", () => {
    const hostile = 'v1:chrome=</script><img src=x onerror=alert(1)>&bar=fixed&tier=tablet"});alert(1);//';
    const ui = parseUiCookie(hostile);
    expect(ui).toEqual({ ...UI_DEFAULTS, bar: "fixed" });
    const s = buildBootScript({ allowedPalettes: ["sky"], serverPalette: null, ui });
    expect(s).not.toMatch(/<|alert/);
  });

  it("[MB2-TIER6] defensa en profundidad: aunque un valor sin validar llegara al builder, sale escapado", () => {
    const evil = { ...UI_DEFAULTS, chrome: "</script><script>alert(1)</script>" } as unknown as UiPrefs;
    const s = buildBootScript({ allowedPalettes: ["sky", "</script>" as never], serverPalette: null, ui: evil });
    expect(s).not.toContain("</script");
    expect(s).not.toContain("<");
    // Y sigue siendo JS válido que pone el valor tal cual (como texto de un atributo, no como HTML).
    expect(runBoot(s, null)["data-k-chrome"]).toBe("</script><script>alert(1)</script>");
  });
});

describe("[MB2-TIER7] shouldSuggestTablet (C-MB2-T: puntero fino, screen ≤ 1366, viewport ≥ 1024)", () => {
  it.each([
    [{ pointerFine: true, screenWidth: 1366, viewportWidth: 1366 }, true],
    [{ pointerFine: true, screenWidth: 1280, viewportWidth: 1024 }, true],
    [{ pointerFine: true, screenWidth: 1367, viewportWidth: 1366 }, false],
    [{ pointerFine: true, screenWidth: 1920, viewportWidth: 1100 }, false],
    [{ pointerFine: true, screenWidth: 1366, viewportWidth: 1023 }, false],
    [{ pointerFine: false, screenWidth: 1180, viewportWidth: 1180 }, false],
    [{ pointerFine: true, screenWidth: 0, viewportWidth: 1200 }, false],
    [{ pointerFine: true, screenWidth: Number.NaN, viewportWidth: 1200 }, false],
  ])("[MB2-TIER7] %o → %s", (input, expected) => {
    expect(shouldSuggestTablet(input)).toBe(expected);
  });
});

describe("[MB2-TIER8] uiTierFrom: teléfono gana; tablet natural 768-1023 o forzado", () => {
  it("[MB2-TIER8] tabla", () => {
    expect(uiTierFrom({ phone: true, narrow: true, forced: true })).toBe("phone");
    expect(uiTierFrom({ phone: false, narrow: true, forced: false })).toBe("tablet");
    expect(uiTierFrom({ phone: false, narrow: false, forced: true })).toBe("tablet");
    expect(uiTierFrom({ phone: false, narrow: false, forced: false })).toBe("desktop");
  });
});
