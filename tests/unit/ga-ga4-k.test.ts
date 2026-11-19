import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NAV_ATTR, NAV_PROGRESS_SCRIPT } from "@/lib/nav-progress-script";
import { GaMount } from "@/components/analytics/ga-mount";
import { gaMeasurementId } from "@/lib/env";
import {
  GA_BANNER_ID,
  GA_CONSENT_COOKIE,
  GA_SCROLL_THROTTLE_MS,
  buildGaScript,
  gaDisableKey,
  gaWhitelist,
} from "@/lib/analytics/inline-script";
import { GA_EVENT_SPEC, gaAttrs, gaSubmitAttrs } from "@/lib/analytics/events";
import { track } from "@/lib/analytics/track";
import { ga4Routes } from "@/lib/marketing/routes";
import { TEST_GA_ID, setupGa } from "@/tests/helpers/ga-script-dom";

/**
 * [GA-GA4-K1..K7] GA4 con consentimiento (plan «GA» §5.8, sesión GA4-K). Se EJECUTA el string real que monta
 * `GaMount` (`buildGaScript`) contra el DOM falso (`tests/helpers/ga-script-dom.ts`, montado sobre el de la barra de
 * navegación): la capa unit no tiene jsdom. «Pedido a Google» = un `<script src>` de googletagmanager agregado al
 * `<head>`; «evento enviado» = una entrada `['event', …]` en `dataLayer` (gtag.js solo lee de ahí).
 */

const ORIGIN = "https://consultorio.test";
const DIS = gaDisableKey(TEST_GA_ID);
const GRANTED = `${GA_CONSENT_COOKIE}=granted`;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("[GA-GA4-K1] sin id no se renderiza nada", () => {
  it("[GA-GA4-K1] sin NEXT_PUBLIC_GA_ID (o vacío, o con un id que no es G-…) GaMount devuelve null", () => {
    for (const v of ["", "   ", "UA-12345-1", "G-abc", "G-12</script><script>alert(1)"]) {
      vi.stubEnv("NEXT_PUBLIC_GA_ID", v);
      expect(gaMeasurementId(), v).toBeNull();
      expect(GaMount(), v).toBeNull();
      expect(renderToStaticMarkup(createElement(GaMount)), v).toBe("");
    }
    vi.stubEnv("NEXT_PUBLIC_GA_ID", undefined);
    expect(gaMeasurementId()).toBeNull();
    expect(GaMount()).toBeNull();
    expect(() => buildGaScript("UA-1")).toThrow();
  });

  it("[GA-GA4-K1] con id: banner oculto con Aceptar y Rechazar del mismo peso, link a /privacidad y el script después", () => {
    vi.stubEnv("NEXT_PUBLIC_GA_ID", ` ${TEST_GA_ID} `);
    const html = renderToStaticMarkup(createElement(GaMount));
    expect(html).toContain(`id="${GA_BANNER_ID}"`);
    expect(html).toMatch(/<section[^>]* hidden=""/);
    expect(html).toContain('href="/privacidad"');
    const btns = [...html.matchAll(/<button type="button" class="([^"]*)" data-ga-consent="(accept|reject)">/g)];
    expect(btns.map((m) => m[2]).sort()).toEqual(["accept", "reject"]);
    expect(btns[0][1]).toBe(btns[1][1]); // misma clase = mismo peso visual
    expect(html.indexOf("<script")).toBeGreaterThan(html.indexOf(GA_BANNER_ID));
    expect(html).toContain(JSON.stringify(TEST_GA_ID));
    // El HTML del servidor no trae nada de Google: el gtag lo inyecta el script, y solo con consentimiento.
    expect(html).not.toMatch(/<script[^>]+src=/);
  });
});

describe("[GA-GA4-K2] sin consentimiento no hay script de Google ni cookies", () => {
  it("[GA-GA4-K2] sin decisión: banner visible, sin dataLayer, sin <script> de Google, sin cookies, nada sale", () => {
    const t = setupGa(`${ORIGIN}/`);
    t.runGa();
    t.loaded();
    expect(t.banner.hasAttribute("hidden")).toBe(false);
    expect(t.layer()).toBeUndefined();
    expect(t.googleScripts()).toEqual([]);
    expect(t.writes).toEqual([]);
    expect(t.kGa().consent()).toBeNull();
    expect(t.kGa().track("cta_click", { cta: "probar_gratis" })).toBe(false);
    t.fire("click", { target: t.el("a", { href: "/signup", ...gaAttrs("cta_click", { cta: "probar_gratis" }) }) });
    t.go("/precios");
    vi.runAllTimers();
    expect(t.layer()).toBeUndefined();
    expect(t.googleScripts()).toEqual([]);
    expect(t.writes).toEqual([]);
    expect(t.win[DIS]).toBe(true);
  });

  it("[GA-GA4-K2] «Rechazar» escribe solo ks_consent=denied, esconde el banner y no carga nada; al volver no pregunta", () => {
    const t = setupGa(`${ORIGIN}/`);
    t.runGa();
    t.loaded();
    t.fire("click", { target: t.reject });
    expect(t.writes).toHaveLength(1);
    expect(t.writes[0]).toMatch(/^ks_consent=denied; Max-Age=15552000; Path=\/; SameSite=Lax; Secure$/);
    expect([...t.jar.keys()]).toEqual([GA_CONSENT_COOKIE]);
    expect(t.banner.hasAttribute("hidden")).toBe(true);
    expect(t.layer()).toBeUndefined();
    expect(t.googleScripts()).toEqual([]);

    const again = setupGa(`${ORIGIN}/precios`, { cookie: `${GA_CONSENT_COOKIE}=denied` });
    again.runGa();
    again.loaded();
    expect(again.banner.hasAttribute("hidden")).toBe(true);
    expect(again.layer()).toBeUndefined();
    expect(again.googleScripts()).toEqual([]);
  });

  it("[GA-GA4-K2] «Aceptar»: consent default + config sin page_view automático; el gtag recién con la página cargada", () => {
    const t = setupGa(`${ORIGIN}/`);
    t.runGa();
    t.fire("click", { target: t.accept });
    expect(t.consentCookie()).toBe("granted");
    expect(t.banner.hasAttribute("hidden")).toBe(true);
    expect(t.googleScripts()).toEqual([]); // carga diferida: todavía no terminó de cargar la página
    t.loaded();
    expect(t.googleScripts()).toEqual([`https://www.googletagmanager.com/gtag/js?id=${TEST_GA_ID}`]);
    const dl = t.layer()!;
    expect(dl[0]).toEqual(["consent", "default", { ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied", analytics_storage: "granted" }]);
    const config = dl.find((a) => a[0] === "config")!;
    expect(config[1]).toBe(TEST_GA_ID);
    expect(config[2]).toMatchObject({ send_page_view: false, allow_google_signals: false, allow_ad_personalization_signals: false });
    expect(t.events().map((e) => e.name)).toEqual(["page_view"]);
    expect(t.win[DIS]).toBe(false);
    // Un segundo «load» no duplica el script.
    t.fire("load");
    expect(t.googleScripts()).toHaveLength(1);
  });

  it("[GA-GA4-K2] revocar: «Rechazar» después de aceptar apaga, avisa a gtag y borra las cookies _ga*", () => {
    const t = setupGa(`${ORIGIN}/`, { cookie: `${GRANTED}; _ga=GA1.1.123; _ga_TEST123456=GS1.1.9; otra=1` });
    t.runGa();
    t.loaded();
    expect(t.banner.hasAttribute("hidden")).toBe(true);
    t.fire("click", { target: t.el("button", { "data-ga-consent": "open" }) });
    expect(t.banner.hasAttribute("hidden")).toBe(false);
    t.fire("click", { target: t.reject });
    expect(t.consentCookie()).toBe("denied");
    expect([...t.jar.keys()].sort()).toEqual([GA_CONSENT_COOKIE, "otra"]);
    expect(t.layer()!.some((a) => a[0] === "consent" && a[1] === "update" && (a[2] as Record<string, string>).analytics_storage === "denied")).toBe(true);
    expect(t.win[DIS]).toBe(true);
    const n = t.events().length;
    t.go("/precios");
    expect(t.kGa().track("cta_click", { cta: "ingresar" })).toBe(false);
    expect(t.events()).toHaveLength(n);
    expect(t.win[DIS]).toBe(true);
  });
});

describe("[GA-GA4-K3] fuera de la lista blanca: ga-disable y ningún page_view", () => {
  it("[GA-GA4-K3] la lista embebida es la de ga4Routes()", () => {
    expect(gaWhitelist()).toEqual(ga4Routes().map((r) => [r.path, r.subtree ? 1 : 0, r.pageType]));
  });

  it("[GA-GA4-K3] de la landing a la app por navegación blanda: se apaga, no sale nada, el banner se esconde", () => {
    const t = setupGa(`${ORIGIN}/`, { cookie: GRANTED });
    t.runGa();
    t.loaded();
    expect(t.events().map((e) => e.name)).toEqual(["page_view"]);
    for (const u of ["/pacientes/123?tab=hc", "/agenda", "/login", "/consultorios", "/privacidad", "/ayudas", "/portal/c/mi-consultorio", "/mi-consultorio"]) {
      t.go(u);
      expect(t.win[DIS], u).toBe(true);
      expect(t.kGa().track("cta_click", { cta: "ingresar" }), u).toBe(false);
      t.fire("click", { target: t.el("a", { href: "/x", ...gaAttrs("cta_click", { cta: "ingresar" }) }) });
    }
    t.history.replaceState(null, "", "/pacientes/123?tab=planes");
    t.fire("popstate");
    expect(t.events().map((e) => e.name)).toEqual(["page_view"]);

    t.go("/precios");
    expect(t.win[DIS]).toBe(false);
    const pv = t.events().filter((e) => e.name === "page_view");
    expect(pv).toHaveLength(2);
    expect(pv[1].params).toMatchObject({ page_type: "precios", page_location: `${ORIGIN}/precios` });
  });

  it("[GA-GA4-K3] entrar directo a una ruta de la app con consentimiento: ni dataLayer ni <script> de Google", () => {
    const t = setupGa(`${ORIGIN}/agenda?d=2026-11-19`, { cookie: GRANTED });
    t.runGa();
    t.loaded();
    expect(t.win[DIS]).toBe(true);
    expect(t.layer()).toBeUndefined();
    expect(t.googleScripts()).toEqual([]);
    expect(t.banner.hasAttribute("hidden")).toBe(true);
  });

  it("[GA-GA4-K3] subárbol: /ayuda/<area>/<slug> sí, /onboarding exacta; tipo de página por la ruta", () => {
    const t = setupGa(`${ORIGIN}/ayuda/agenda/nuevo-turno`, { cookie: GRANTED });
    t.runGa();
    t.go("/onboarding");
    t.go("/funcionalidades/agenda");
    t.go("/para/clinicas");
    expect(t.events().map((e) => [e.name, e.params.page_type ?? e.params.feature ?? e.params.segment])).toEqual([
      ["page_view", "ayuda"],
      ["page_view", "alta"],
      ["page_view", "modulo"],
      ["feature_view", "agenda"],
      ["page_view", "segmento"],
      ["segment_view", "clinicas"],
    ]);
  });
});

describe("[GA-GA4-K4] URL saneada", () => {
  it("[GA-GA4-K4] sin consulta salvo utm_* con valores seguros, sin hash; el referrer de otra página es solo su origen", () => {
    const t = setupGa(
      `${ORIGIN}/precios/?utm_source=ig&email=ana%40mail.com&utm_medium=social&utm_content=ana%40mail.com&utm_source=dup&gclid=abc&utm_campaign=lanzamiento-2026#plan`,
      { cookie: GRANTED, referrer: `${ORIGIN}/pacientes/123?tab=hc` }
    );
    t.runGa();
    const loc = `${ORIGIN}/precios?utm_source=ig&utm_medium=social&utm_campaign=lanzamiento-2026`;
    const [pv] = t.events();
    expect(pv.params).toEqual({ page_type: "precios", page_location: loc, page_referrer: `${ORIGIN}/` });
    const config = t.layer()!.find((a) => a[0] === "config")!;
    expect((config[2] as Record<string, unknown>).page_location).toBe(loc);
    expect(t.layer()!.find((a) => a[0] === "set")![1]).toEqual({ page_location: loc, page_referrer: `${ORIGIN}/` });

    // Navegación blanda: el referrer es la página anterior YA saneada.
    t.go("/ayuda/agenda/nuevo-turno/?q=dolor%20lumbar&nombre=Juan#paso-2");
    const last = t.events().at(-1)!;
    expect(last.params).toEqual({ page_type: "ayuda", page_location: `${ORIGIN}/ayuda/agenda/nuevo-turno`, page_referrer: loc });

    // Cambiar solo la consulta o el hash (o el replaceState de cada commit de Next) no es otra vista.
    const n = t.events().length;
    t.history.replaceState(null, "", "/ayuda/agenda/nuevo-turno?q=otra#x");
    t.go("/ayuda/agenda/nuevo-turno#y");
    expect(t.events()).toHaveLength(n);
    // Ninguna URL enviada trae datos del usuario.
    expect(JSON.stringify(t.layer())).not.toMatch(/ana@|ana%40|Juan|dolor|pacientes|gclid|@/);
  });

  it("[GA-GA4-K4] referrer externo: solo el origen", () => {
    const t = setupGa(`${ORIGIN}/`, { cookie: GRANTED, referrer: "https://www.google.com/search?q=turnos+kinesiologia" });
    t.runGa();
    expect(t.events()[0].params.page_referrer).toBe("https://www.google.com/");
  });
});

describe("[GA-4B-ZF-6] bajos del revisor de la 4b sobre el script de GA4", () => {
  it("[GA-4B-ZF-6a] /onboarding se mide como ruta exacta: /onboarding/<algo> queda afuera (ga-disable, sin page_view)", () => {
    expect(ga4Routes().find((r) => r.path === "/onboarding")).toMatchObject({ subtree: false, pageType: "alta" });
    const t = setupGa(`${ORIGIN}/signup`, { cookie: GRANTED });
    t.runGa();
    t.go("/onboarding");
    expect(t.win[DIS]).toBe(false);
    for (const u of ["/onboarding/equipo", "/onboarding/x/y"]) {
      t.go(u);
      expect(t.win[DIS], u).toBe(true);
    }
    expect(t.events().map((e) => e.params.page_location)).toEqual([`${ORIGIN}/signup`, `${ORIGIN}/onboarding`]);
  });

  it("[GA-4B-ZF-6b] utm_* solo con un token seguro: espacios, acentos, @, + o más de 64 caracteres se descartan", () => {
    const bad = ["Ana Pérez", "ana@mail.com", "ana+1", "a b", "x".repeat(65), "café", "<x>", "a/b", "a~b"];
    for (const v of bad) {
      const t = setupGa(`${ORIGIN}/precios?utm_source=ig&utm_content=${encodeURIComponent(v)}`, { cookie: GRANTED });
      t.runGa();
      expect(t.events()[0].params.page_location, v).toBe(`${ORIGIN}/precios?utm_source=ig`);
    }
    const okV = ["lanzamiento-2026", "ig_story.v2", "x".repeat(64)];
    for (const v of okV) {
      const t = setupGa(`${ORIGIN}/precios?utm_content=${v}`, { cookie: GRANTED });
      t.runGa();
      expect(t.events()[0].params.page_location, v).toBe(`${ORIGIN}/precios?utm_content=${v}`);
    }
  });

  it("[GA-4B-ZF-6c] el banner abierto a mano («open») se cierra al cambiar de camino, no con un replaceState del mismo", () => {
    const t = setupGa(`${ORIGIN}/`, { cookie: GRANTED });
    t.runGa();
    t.loaded();
    t.fire("click", { target: t.el("button", { "data-ga-consent": "open" }) });
    expect(t.banner.hasAttribute("hidden")).toBe(false);
    // El commit de Next re-escribe la misma URL: sigue abierto.
    t.history.replaceState(null, "", "/?x=1");
    vi.runAllTimers();
    expect(t.banner.hasAttribute("hidden")).toBe(false);
    // Otra página (y fuera de la lista blanca): se cierra y no vuelve.
    t.go("/pacientes/123");
    vi.runAllTimers();
    expect(t.banner.hasAttribute("hidden")).toBe(true);
    t.go("/precios");
    vi.runAllTimers();
    expect(t.banner.hasAttribute("hidden")).toBe(true);
  });
});

describe("[GA-GA4-K5] lo que no está en la lista no se envía", () => {
  it("[GA-GA4-K5] track(): parámetros fuera de la tabla, valores fuera de regla, eventos desconocidos o del script", () => {
    const t = setupGa(`${ORIGIN}/`, { cookie: GRANTED });
    t.runGa();
    const kGa = t.kGa();
    const sent = (n: number) => t.events().slice(n);
    let n = t.events().length;

    expect(kGa.track("cta_click", { cta: "probar_gratis", location: "hero", email: "ana@mail.com", user_id: "u1", slug: "mi-consultorio" })).toBe(true);
    expect(sent(n)).toEqual([{ name: "cta_click", params: { cta: "probar_gratis", location: "hero", page_location: `${ORIGIN}/` } }]);

    n = t.events().length;
    kGa.track("cta_click", { cta: "otra_cosa", location: "Ana Pérez" });
    kGa.track("cta_click", { cta: "ingresar", location: "ana@mail.com" });
    kGa.track("help_search", { results: 7, query: "dolor lumbar", q: "dolor" });
    kGa.track("help_search", { results: 500 });
    kGa.track("help_search", { results: "-3" });
    kGa.track("help_search", { results: "dolor" });
    kGa.track("sign_up_submit", { email: "ana@mail.com", exists: true });
    kGa.track("select_plan", { plan: "libre", period: "anual" });
    kGa.track("generate_lead", { lead_type: "sitio", location: "contacto", name: "Ana" });
    expect(sent(n).map((e) => e.params)).toEqual([
      { page_location: `${ORIGIN}/` },
      { cta: "ingresar", page_location: `${ORIGIN}/` },
      { results: 7, page_location: `${ORIGIN}/` },
      { results: 50, page_location: `${ORIGIN}/` },
      { page_location: `${ORIGIN}/` },
      { page_location: `${ORIGIN}/` },
      { page_location: `${ORIGIN}/` },
      { period: "anual", page_location: `${ORIGIN}/` },
      { lead_type: "sitio", location: "contacto", page_location: `${ORIGIN}/` },
    ]);

    n = t.events().length;
    for (const bad of ["login", "page_view", "scroll_depth", "__proto__", "constructor", "toString", "purchase"]) {
      expect(kGa.track(bad, { cta: "ingresar" }), bad).toBe(false);
    }
    expect(sent(n)).toEqual([]);
  });

  it("[GA-GA4-K5] atributos data-ga-*: clic en un hijo, submit de form y <details>; los data-ga-* ajenos no viajan", () => {
    const t = setupGa(`${ORIGIN}/`, { cookie: GRANTED });
    t.runGa();
    const n = t.events().length;

    const a = t.el("a", { href: "/signup", ...gaAttrs("cta_click", { cta: "probar_gratis", location: "header" }), "data-ga-email": "ana@mail.com", "data-ga-user-id": "u1" });
    t.fire("click", { target: t.el("span", {}, a) });
    const form = t.el("form", { ...gaSubmitAttrs("sign_up_submit"), "data-ga-email": "ana@mail.com" });
    t.fire("submit", { target: form });
    const details = t.el("details", { "data-ga-faq": "prueba-gratis", "data-ga-location": "precios" });
    t.fire("toggle", { target: details }); // se cierra: nada
    details.open = true;
    t.fire("toggle", { target: details });
    t.fire("toggle", { target: t.el("details", { "data-ga-faq": "¿Cuánto cuesta?" }) }); // cerrado
    const bad = t.el("details", { "data-ga-faq": "¿Cuánto cuesta?" });
    bad.open = true;
    t.fire("toggle", { target: bad }); // texto en vez de id: sale sin `question`
    t.fire("click", { target: t.el("a", { href: "/", "data-ga-event": "page_view", "data-ga-page-type": "home" }) });
    t.fire("click", { target: t.el("a", { href: "/", "data-ga-event": "inventado" }) });

    expect(t.events().slice(n)).toEqual([
      { name: "cta_click", params: { cta: "probar_gratis", location: "header", page_location: `${ORIGIN}/` } },
      { name: "sign_up_submit", params: { page_location: `${ORIGIN}/` } },
      { name: "faq_open", params: { question: "prueba-gratis", location: "precios", page_location: `${ORIGIN}/` } },
      { name: "faq_open", params: { page_location: `${ORIGIN}/` } },
    ]);
  });

  it("[GA-GA4-K5] scroll_depth: 25/50/75/90 una vez por vista, solo en home y precios", () => {
    const t = setupGa(`${ORIGIN}/`, { cookie: GRANTED });
    t.runGa();
    const depth = () => t.events().filter((e) => e.name === "scroll_depth").map((e) => [e.params.percent, e.params.page_type]);
    const scrollTo = (y: number) => {
      t.win.scrollY = y;
      t.fire("scroll");
      vi.advanceTimersByTime(GA_SCROLL_THROTTLE_MS);
    };
    scrollTo(1300); // (1300 + 800) / 4000 = 52 %
    scrollTo(1300);
    expect(depth()).toEqual([[25, "home"], [50, "home"]]);
    scrollTo(3200); // 100 %
    expect(depth()).toEqual([[25, "home"], [50, "home"], [75, "home"], [90, "home"]]);
    t.go("/contacto");
    t.win.scrollY = 0;
    scrollTo(3200);
    expect(depth()).toHaveLength(4);
    t.go("/precios");
    scrollTo(3200);
    expect(depth().slice(4)).toEqual([[25, "precios"], [50, "precios"], [75, "precios"], [90, "precios"]]);
  });

  it("[GA-GA4-K5] la taxonomía: help_search sin texto y sign_up_submit sin parámetros", () => {
    expect(Object.keys(GA_EVENT_SPEC.help_search)).toEqual(["results"]);
    expect(Object.keys(GA_EVENT_SPEC.sign_up_submit)).toEqual([]);
    const all = Object.values(GA_EVENT_SPEC).flatMap((p) => Object.keys(p));
    expect(all.filter((k) => /mail|name|nombre|slug|user|uid|query|text|term|phone|tel/i.test(k))).toEqual([]);
  });

  it("[GA-GA4-K5] track() desde una isla: no-op sin el script; pasa por __kGa con él", () => {
    expect(track("cta_click", { cta: "ingresar" })).toBe(false); // node: sin window
    const calls: unknown[] = [];
    vi.stubGlobal("window", { __kGa: { track: (n: string, p: unknown) => (calls.push([n, p]), true) } });
    try {
      expect(track("help_search", { results: 3 })).toBe(true);
      expect(calls).toEqual([["help_search", { results: 3 }]]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("[GA-GA4-K6] encadenado con la barra de navegación", () => {
  for (const order of ["barra → GA", "GA → barra"] as const) {
    it(`[GA-GA4-K6] ${order}: la barra se prende y se apaga y GA manda el page_view`, () => {
      const t = setupGa(`${ORIGIN}/`, { cookie: GRANTED });
      if (order === "barra → GA") {
        t.run(NAV_PROGRESS_SCRIPT);
        t.runGa();
      } else {
        t.runGa();
        t.run(NAV_PROGRESS_SCRIPT);
      }
      const link = t.link({ href: "/precios" });
      t.fire("click", { target: link });
      expect(t.html.getAttribute(NAV_ATTR)).not.toBeNull();
      t.go("/precios");
      expect(t.html.getAttribute(NAV_ATTR)).toBeNull();
      expect(t.events().map((e) => [e.name, e.params.page_type])).toEqual([["page_view", "home"], ["page_view", "precios"]]);
      // Y hacia la app: la barra sigue andando y GA se apaga.
      t.fire("click", { target: t.link({ href: "/agenda" }) });
      expect(t.html.getAttribute(NAV_ATTR)).not.toBeNull();
      t.go("/agenda");
      expect(t.html.getAttribute(NAV_ATTR)).toBeNull();
      expect(t.win[DIS]).toBe(true);
      expect(t.events()).toHaveLength(2);
    });
  }
});

describe("[GA-GA4-K7] el script no corta el <script> y es idempotente", () => {
  it("[GA-GA4-K7] sin </ ni <!-- en el texto", () => {
    const s = buildGaScript(TEST_GA_ID);
    expect(s).not.toContain("</");
    expect(s).not.toContain("<!--");
  });

  it("[GA-GA4-K7] dos montajes: un solo juego de listeners, un solo envoltorio de history, un page_view por vista", () => {
    const t = setupGa(`${ORIGIN}/`, { cookie: GRANTED });
    t.runGa();
    const push = t.history.pushState;
    const listeners = Object.fromEntries(Object.entries(t.winL).map(([k, v]) => [k, v.length]));
    const capture = Object.fromEntries(Object.entries(t.winC).map(([k, v]) => [k, v.length]));
    t.runGa();
    expect(t.history.pushState).toBe(push);
    expect(Object.fromEntries(Object.entries(t.winL).map(([k, v]) => [k, v.length]))).toEqual(listeners);
    expect(Object.fromEntries(Object.entries(t.winC).map(([k, v]) => [k, v.length]))).toEqual(capture);
    t.loaded();
    t.go("/precios");
    expect(t.events().map((e) => e.name)).toEqual(["page_view", "page_view"]);
    expect(t.googleScripts()).toHaveLength(1);
  });
});
