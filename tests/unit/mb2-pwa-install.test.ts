/**
 * [MB2-PWA] C-MB2-INSTALL · lógica pura de la guía de instalación (`lib/pwa-install.ts`).
 *
 * Qué fija: la matriz UA × táctil de `detectInstallPlatform` (iPad = «Macintosh» con touch, navegadores dentro de otra
 * app, Samsung/Firefox en Android), los pasos por plataforma con y sin el «Instalar» del navegador (`installSteps`), el
 * copy literal del contrato (iPhone, Mac Safari, Firefox), `isStandalone`, el host canónico y la regla de apertura
 * automática (`autoShowVerdict` / `shouldAutoShow`). Todo símbolo real, sin mocks.
 */
import { describe, expect, it } from "vitest";
import {
  INSTALL_COPY,
  INSTALL_GUIDE_KEY,
  INSTALL_TABS,
  autoShowVerdict,
  canonicalHostOf,
  detectInstallPlatform,
  installSteps,
  installTabOf,
  isStandalone,
  platformForTab,
  readInstallGuideState,
  shouldAutoShow,
  stepPlainText,
  writeInstallGuideState,
  type InstallPlatform,
} from "@/lib/pwa-install";
import { BRAND_NAME } from "@/lib/brand";

const UA = {
  androidChrome:
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36",
  androidEdge:
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36 EdgA/130.0.0.0",
  samsung:
    "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36",
  androidFirefox: "Mozilla/5.0 (Android 14; Mobile; rv:131.0) Gecko/131.0 Firefox/131.0",
  androidWebView:
    "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.0.0 Mobile Safari/537.36",
  androidFacebook:
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/480.0.0.38.108;]",
  iphoneSafari:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  iphoneChrome:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.6723.90 Mobile/15E148 Safari/604.1",
  iphoneFirefox:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/132.0 Mobile/15E148 Safari/605.1.15",
  iphoneInstagram:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 339.0.3.12.91 (iPhone15,3; iOS 17_5; es_AR; es; scale=3.00; 1290x2796)",
  iphoneWhatsApp:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 WhatsApp/24.20.79",
  // iPadOS ≥ 13 se presenta como Safari de Mac: lo único que lo delata es el táctil.
  macSafariOrIpad:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  macChrome:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
  macEdge:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0",
  macFirefox: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:132.0) Gecko/20100101 Firefox/132.0",
  winChrome:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
  winEdge:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0",
  winFirefox: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0",
  linuxChrome: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
};

const ALL_PLATFORMS: InstallPlatform[] = [
  "android-chrome",
  "android-samsung",
  "android-firefox",
  "ios-safari",
  "ios-other",
  "windows-chromium",
  "mac-chromium",
  "mac-safari",
  "desktop-firefox",
  "in-app",
  "unknown",
];

describe("[MB2-PWA1] detectInstallPlatform: matriz UA × táctil", () => {
  const cases: [string, string, number, InstallPlatform][] = [
    ["Chrome Android", UA.androidChrome, 5, "android-chrome"],
    ["Edge Android (Chromium)", UA.androidEdge, 5, "android-chrome"],
    ["Samsung Internet", UA.samsung, 5, "android-samsung"],
    ["Firefox Android", UA.androidFirefox, 5, "android-firefox"],
    ["WebView de Android (wv)", UA.androidWebView, 5, "in-app"],
    ["Facebook en Android", UA.androidFacebook, 5, "in-app"],
    ["Safari iPhone", UA.iphoneSafari, 5, "ios-safari"],
    ["Chrome iPhone", UA.iphoneChrome, 5, "ios-other"],
    ["Firefox iPhone", UA.iphoneFirefox, 5, "ios-other"],
    ["Instagram iPhone", UA.iphoneInstagram, 5, "in-app"],
    ["WhatsApp iPhone", UA.iphoneWhatsApp, 5, "in-app"],
    ["iPad (Macintosh con touch)", UA.macSafariOrIpad, 5, "ios-safari"],
    ["Safari de Mac (sin touch)", UA.macSafariOrIpad, 0, "mac-safari"],
    ["Mac con 1 punto de touch (trackpad raro) sigue siendo Mac", UA.macSafariOrIpad, 1, "mac-safari"],
    ["Chrome Mac", UA.macChrome, 0, "mac-chromium"],
    ["Edge Mac", UA.macEdge, 0, "mac-chromium"],
    ["Firefox Mac", UA.macFirefox, 0, "desktop-firefox"],
    ["Chrome Windows", UA.winChrome, 0, "windows-chromium"],
    ["Edge Windows", UA.winEdge, 0, "windows-chromium"],
    ["Edge Windows con pantalla táctil", UA.winEdge, 10, "windows-chromium"],
    ["Firefox Windows", UA.winFirefox, 0, "desktop-firefox"],
    ["Chrome Linux", UA.linuxChrome, 0, "unknown"],
    ["UA vacío", "", 0, "unknown"],
  ];
  it.each(cases)("%s", (_name, ua, touch, expected) => {
    expect(detectInstallPlatform(ua, touch)).toBe(expected);
  });
});

describe("[MB2-PWA2] installSteps: pasos por plataforma, con y sin «Instalar» del navegador", () => {
  it("iPhone: los 4 pasos literales del contrato, el aviso de push y sin botón (el prompt no existe en iOS)", () => {
    for (const p of ["ios-safari", "ios-other"] as const) {
      for (const canPrompt of [false, true]) {
        const c = installSteps(p, canPrompt);
        expect(c.steps.map(stepPlainText)).toEqual([
          "Abrí esta página en Safari.",
          "Tocá Compartir (el cuadrado con la flecha).",
          "Elegí «Agregar a inicio».",
          "Tocá «Agregar».",
        ]);
        expect(c.note).toEqual({ tone: "warn", text: "En iPhone, los avisos funcionan solo con la app instalada." });
        expect(c.action).toBe("none");
      }
    }
    // Notas de iOS 26 (ola0-hallazgos): el botón puede estar detrás de «⋯» y aparece «Abrir como app web».
    const ios = installSteps("ios-safari", false);
    expect(ios.steps[1].detail).toContain("Si no lo ves, tocá ⋯ primero.");
    expect(ios.steps[2].detail).toBe("Si aparece «Abrir como app web», dejalo prendido.");
    expect(ios.steps[1].icon).toBe("share");
  });

  it("Mac Safari: «Abrí el menú Archivo.» + «Elegí «Agregar al Dock».» y que hace falta Sonoma", () => {
    const c = installSteps("mac-safari", true);
    expect(c.steps.map(stepPlainText)).toEqual(["Abrí el menú Archivo.", "Elegí «Agregar al Dock»."]);
    expect(c.note?.text).toMatch(/macOS Sonoma o más nuevo/);
    expect(c.action).toBe("none");
  });

  it("Firefox de escritorio: no instala, copiar el link para abrirla en Chrome o Edge", () => {
    const c = installSteps("desktop-firefox", true);
    expect(c.note).toEqual({ tone: "warn", text: "Firefox no instala apps web: abrila en Chrome o Edge." });
    expect(c.action).toBe("copy");
  });

  it("dentro de otra app: abrir en el navegador y copiar el link", () => {
    const c = installSteps("in-app", true);
    expect(c.action).toBe("copy");
    expect(c.steps.map(stepPlainText).join(" ")).toContain("«Abrir en el navegador»");
  });

  it("Chromium con prompt → acción «prompt»; sin prompt → pasos del menú del navegador", () => {
    for (const p of ["android-chrome", "android-samsung", "windows-chromium", "mac-chromium", "unknown"] as const) {
      expect(installSteps(p, true).action, p).toBe("prompt");
      expect(installSteps(p, false).action, p).toBe("none");
    }
    expect(installSteps("android-chrome", false).steps.map(stepPlainText).join(" ")).toContain("«Instalar app»");
    expect(installSteps("android-samsung", false).steps.map(stepPlainText).join(" ")).toContain("«Agregar página a»");
    expect(installSteps("windows-chromium", true).steps.map(stepPlainText).join(" ")).toContain("«Instalar»");
    // Firefox de Android sí instala, pero no tiene `beforeinstallprompt`: nunca «prompt».
    expect(installSteps("android-firefox", true).action).toBe("none");
  });

  it("todo paso es texto no vacío, en lista numerada, sin «→»/«›» de camino ni la marca vieja", () => {
    for (const p of ALL_PLATFORMS) {
      for (const canPrompt of [false, true]) {
        const c = installSteps(p, canPrompt);
        expect(c.steps.length, p).toBeGreaterThanOrEqual(2);
        const texts = [...c.steps.flatMap((s) => [stepPlainText(s), s.detail ?? ""]), c.note?.text ?? ""];
        for (const t of texts) {
          expect(t, `${p}: ${t}`).not.toMatch(/[→›]/);
          expect(t).not.toMatch(/KineSoft|Kinesoft/);
          expect(t).not.toMatch(/\{i\}/);
        }
        for (const s of c.steps) expect(stepPlainText(s).length, p).toBeGreaterThan(5);
      }
    }
  });

  it("copy del encabezado: «Instalá {BRAND_NAME}» y la bajada literal", () => {
    expect(INSTALL_COPY.title).toBe(`Instalá ${BRAND_NAME}`);
    expect(INSTALL_COPY.lead).toBe("Abrila como una app: con ícono propio y sin la barra del navegador.");
  });
});

describe("[MB2-PWA3] pestañas: la detectada preseleccionada", () => {
  it("cada plataforma cae en una pestaña; la pestaña de la detectada muestra SUS pasos, las otras el default", () => {
    const ids = INSTALL_TABS.map((t) => t.id);
    for (const p of ALL_PLATFORMS) expect(ids).toContain(installTabOf(p));
    expect(installTabOf("android-samsung")).toBe("android");
    expect(installTabOf("ios-other")).toBe("ios");
    expect(installTabOf("desktop-firefox")).toBe("firefox");
    expect(platformForTab("android", "android-samsung")).toBe("android-samsung");
    expect(platformForTab("android", "windows-chromium")).toBe("android-chrome");
    expect(platformForTab("ios", "windows-chromium")).toBe("ios-safari");
    expect(INSTALL_TABS.find((t) => t.id === "ios")?.label).toBe("iPhone y iPad");
  });
});

describe("[MB2-PWA4] isStandalone", () => {
  const mm = (match: string | null) => (q: string) => ({ matches: match !== null && q.includes(match) });
  it("display-mode standalone o navigator.standalone (iOS) = instalada; pestaña común o fullscreen (F11) = no", () => {
    expect(isStandalone({ matchMedia: mm("standalone"), navigator: {} })).toBe(true);
    expect(isStandalone({ matchMedia: mm("window-controls-overlay"), navigator: {} })).toBe(true);
    expect(isStandalone({ matchMedia: mm(null), navigator: { standalone: true } })).toBe(true);
    expect(isStandalone({ matchMedia: mm(null), navigator: {} })).toBe(false);
    expect(isStandalone({ matchMedia: mm("fullscreen"), navigator: {} })).toBe(false);
    expect(isStandalone({})).toBe(false);
    expect(
      isStandalone({
        matchMedia: () => {
          throw new Error("raro");
        },
      })
    ).toBe(false);
  });
});

describe("[MB2-PWA5] host canónico (NEXT_PUBLIC_APP_URL)", () => {
  it("toma el host (con puerto) y devuelve null si falta o no parsea", () => {
    expect(canonicalHostOf("https://www.consultorio-online.com")).toBe("www.consultorio-online.com");
    expect(canonicalHostOf("https://www.consultorio-online.com/")).toBe("www.consultorio-online.com");
    expect(canonicalHostOf("http://localhost:3000")).toBe("localhost:3000");
    expect(canonicalHostOf("  https://WWW.Consultorio-Online.com  ")).toBe("www.consultorio-online.com");
    expect(canonicalHostOf("")).toBeNull();
    expect(canonicalHostOf(undefined)).toBeNull();
    expect(canonicalHostOf("no es una url")).toBeNull();
  });
});

describe("[MB2-PWA6] apertura automática: una vez por dispositivo, nunca instalada / soporte / fuera del canónico", () => {
  const base = {
    standalone: false,
    stored: null,
    support: false,
    overlayOpen: false,
    host: "www.consultorio-online.com",
    canonicalHost: "www.consultorio-online.com",
  };
  it("matriz", () => {
    expect(autoShowVerdict(base)).toBe("show");
    expect(shouldAutoShow(base)).toBe(true);
    for (const stored of ["shown", "later", "installed", "cualquier cosa"]) {
      expect(autoShowVerdict({ ...base, stored }), stored).toBe("never");
    }
    expect(autoShowVerdict({ ...base, standalone: true })).toBe("never");
    expect(autoShowVerdict({ ...base, support: true })).toBe("never");
    expect(autoShowVerdict({ ...base, host: "kinesoft-git-develop.vercel.app" })).toBe("never");
    expect(autoShowVerdict({ ...base, host: "consultorio-online.com" })).toBe("never");
    expect(autoShowVerdict({ ...base, canonicalHost: null })).toBe("never");
    expect(autoShowVerdict({ ...base, host: "WWW.consultorio-online.com" })).toBe("show");
    // Un Drawer o modal abierto no la descarta: espera a que se cierre.
    expect(autoShowVerdict({ ...base, overlayOpen: true })).toBe("wait");
    expect(shouldAutoShow({ ...base, overlayOpen: true })).toBe(false);
  });
});

describe("[MB2-PWA7] localStorage `kinesoft:install-guide` (try/catch)", () => {
  it("lee y escribe la clave; con storage que tira o sin storage no rompe", () => {
    expect(INSTALL_GUIDE_KEY).toBe("kinesoft:install-guide");
    const map = new Map<string, string>();
    const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
    expect(readInstallGuideState(storage)).toBeNull();
    writeInstallGuideState(storage, "installed");
    expect(map.get("kinesoft:install-guide")).toBe("installed");
    expect(readInstallGuideState(storage)).toBe("installed");
    const broken = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    expect(readInstallGuideState(broken)).toBeNull();
    expect(() => writeInstallGuideState(broken, "later")).not.toThrow();
    expect(readInstallGuideState(null)).toBeNull();
    expect(() => writeInstallGuideState(null, "later")).not.toThrow();
  });
});
