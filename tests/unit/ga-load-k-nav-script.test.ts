import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  NAV_ATTR,
  NAV_CANCEL_EVENT,
  NAV_CAP_MS,
  NAV_IGNORE_ATTR,
  NAV_LOADING,
  NAV_PROGRESS_SCRIPT,
  NAV_STATUS_DELAY_MS,
  NAV_STATUS_ID,
  NAV_STATUS_TEXT,
  buildNavProgressScript,
} from "@/lib/nav-progress-script";

/**
 * [GA-LOAD-K1..K5] Script en línea de la barra de navegación (relevamiento LOAD-0 §4.3, con la enmienda de Martin:
 * solo la barra, sin la pastilla). Se EJECUTA el string real que va al HTML (el mismo símbolo que monta
 * `NavProgress`) contra un DOM mínimo falso, como el `bootScript` de MB2-TIER (`mb2-ui-tier.test.ts`): la capa unit no
 * tiene jsdom (no está en las dependencias). El DOM falso modela solo lo que el script usa; si el script empieza a usar
 * otra API, el falso tira y el test lo dice.
 *
 * Por qué los eventos se disparan en `window` y no en `document`: Next 14 hidrata con `hydrateRoot(document, …)`
 * (`next/dist/client/app-index.js`), así que el handler de React (el `<Link>` que llama `preventDefault`, el `<form
 * action={fn}>`) vive en `document`. Un listener del script en `document` se registra ANTES que React (el script corre
 * al parsear) y correría primero: vería `defaultPrevented = false` en un submit de server action. En `window`, en
 * burbuja, corre siempre después.
 */

type Listener = (e: Record<string, unknown>) => void;

class FakeEl {
  attrs = new Map<string, string>();
  children: FakeEl[] = [];
  textContent = "";
  id = "";
  className = "";
  constructor(
    public tag: string,
    attrs: Record<string, string> = {},
    public parent: FakeEl | null = null
  ) {
    for (const [k, v] of Object.entries(attrs)) this.attrs.set(k, v);
  }
  getAttribute(k: string) {
    return this.attrs.has(k) ? this.attrs.get(k)! : null;
  }
  setAttribute(k: string, v: string) {
    this.attrs.set(k, String(v));
  }
  removeAttribute(k: string) {
    this.attrs.delete(k);
  }
  hasAttribute(k: string) {
    return this.attrs.has(k);
  }
  closest(sel: string): FakeEl | null {
    if (sel !== "a[href]") throw new Error(`selector no soportado por el DOM falso: ${sel}`);
    for (let n: FakeEl | null = this; n; n = n.parent) if (n.tag === "a" && n.hasAttribute("href")) return n;
    return null;
  }
  appendChild(c: FakeEl) {
    c.parent = this;
    this.children.push(c);
    return c;
  }
}

function setup(start = "https://app.test/agenda?d=2026-11-19") {
  let href = start;
  const winL: Record<string, Listener[]> = {};
  const docL: Record<string, Listener[]> = {};
  const html = new FakeEl("html");
  const body = new FakeEl("body", {}, html);
  const location = {
    get href() {
      return href;
    },
    get origin() {
      return new URL(href).origin;
    },
  };
  const history = {
    pushState(_s: unknown, _t: string, u?: string | null) {
      if (u != null) href = new URL(String(u), href).href;
    },
    replaceState(_s: unknown, _t: string, u?: string | null) {
      if (u != null) href = new URL(String(u), href).href;
    },
  };
  const document = {
    documentElement: html,
    body,
    createElement: (tag: string) => new FakeEl(tag),
    getElementById: (id: string) => body.children.find((c) => c.id === id) ?? null,
    addEventListener: (t: string, f: Listener) => void (docL[t] ??= []).push(f),
  };
  const win: Record<string, unknown> = {
    document,
    location,
    history,
    addEventListener: (t: string, f: Listener) => void (winL[t] ??= []).push(f),
  };
  const run = (script = NAV_PROGRESS_SCRIPT) => new Function("window", script)(win);
  const fire = (type: string, ev: Record<string, unknown> = {}) => {
    const e = { type, button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false, ...ev };
    for (const f of winL[type] ?? []) f(e);
  };
  const link = (attrs: Record<string, string>) => new FakeEl("a", attrs, body);
  const nav = () => html.getAttribute(NAV_ATTR);
  const status = () => (document.getElementById(NAV_STATUS_ID) as FakeEl | null)?.textContent ?? null;
  const setHref = (u: string) => void (href = new URL(u, href).href);
  return { win, html, body, history, document, run, fire, link, nav, status, docL, winL, setHref, kNav: () => win.__kNav as { start(h?: string): boolean; stop(): void } };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("[GA-LOAD-K1] el script ignora lo que no es una navegación de este documento", () => {
  it("[GA-LOAD-K1] ignora modificadores, botón ≠ 0, _blank, download, otro origen, solo #hash, la misma URL, /api/ y el escape", () => {
    const t = setup();
    t.run();
    const cases: Array<[string, Record<string, string>, Record<string, unknown>]> = [
      ["⌘ clic", { href: "/pacientes" }, { metaKey: true }],
      ["ctrl clic", { href: "/pacientes" }, { ctrlKey: true }],
      ["shift clic", { href: "/pacientes" }, { shiftKey: true }],
      ["alt clic", { href: "/pacientes" }, { altKey: true }],
      ["botón del medio", { href: "/pacientes" }, { button: 1 }],
      ["target _blank", { href: "/pacientes", target: "_blank" }, {}],
      ["download", { href: "/pacientes", download: "" }, {}],
      ["otro origen", { href: "https://otro.test/pacientes" }, {}],
      ["mailto", { href: "mailto:hola@consultorio.test" }, {}],
      ["solo #hash", { href: "#seccion" }, {}],
      ["misma ruta + #hash", { href: "/agenda?d=2026-11-19#hoy" }, {}],
      ["la misma URL", { href: "/agenda?d=2026-11-19" }, {}],
      ["descarga por /api/", { href: "/api/pacientes/export" }, {}],
      ["escape data-nav-ignore", { href: "/pacientes", [NAV_IGNORE_ATTR]: "" }, {}],
    ];
    for (const [name, attrs, ev] of cases) {
      const a = t.link(attrs);
      t.fire("click", { target: a, ...ev });
      expect(t.nav(), name).toBeNull();
      expect(a.getAttribute("aria-busy"), name).toBeNull();
    }
    // Control positivo (sin falso verde): el mismo link sin el modificador SÍ prende.
    const ok = t.link({ href: "/pacientes" });
    t.fire("click", { target: ok });
    expect(t.nav()).toBe(NAV_LOADING);
  });

  it("[GA-LOAD-K1] escucha en window (después de React, que vive en document) y corre una sola vez", () => {
    const t = setup();
    t.run();
    t.run(); // un segundo montaje (dos layouts) no duplica listeners ni re-envuelve history
    expect(Object.keys(t.docL)).toEqual([]);
    expect(t.winL.click).toHaveLength(1);
    expect(t.winL.submit).toHaveLength(1);
    expect(NAV_PROGRESS_SCRIPT).toBe(buildNavProgressScript());
    // Va crudo en un <script> del HTML: nada que cierre la etiqueta.
    expect(NAV_PROGRESS_SCRIPT).not.toMatch(/<\//);
  });
});

describe("[GA-LOAD-K2] al iniciar: html[data-nav] y aria-busy en el <a>", () => {
  it("[GA-LOAD-K2] un clic (también en un hijo del <a>) marca html y el link; «Cargando…» en la región viva pasado 1 s", () => {
    const t = setup();
    t.run();
    const a = t.link({ href: "/pacientes?filter=archived" });
    const icon = new FakeEl("svg", {}, a);
    t.fire("click", { target: icon, defaultPrevented: true }); // el <Link> de Next ya llamó preventDefault: igual es navegación
    expect(t.nav()).toBe(NAV_LOADING);
    expect(a.getAttribute("aria-busy")).toBe("true");
    // La región se monta vacía al iniciar (siempre antes que su texto) y dice «Cargando…» solo si la espera se alarga.
    expect(t.status()).toBe("");
    vi.advanceTimersByTime(NAV_STATUS_DELAY_MS);
    expect(t.status()).toBe(NAV_STATUS_TEXT);
    const region = t.document.getElementById(NAV_STATUS_ID) as FakeEl;
    expect(region.getAttribute("role")).toBe("status");
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(region.className).toBe("k-navprog-status");
  });

  it("[GA-LOAD-K2] un segundo clic pasa la marca al nuevo link; un aria-busy que ya estaba no se toca", () => {
    const t = setup();
    t.run();
    const a = t.link({ href: "/pacientes" });
    const b = t.link({ href: "/caja" });
    t.fire("click", { target: a });
    t.fire("click", { target: b });
    expect(a.getAttribute("aria-busy")).toBeNull();
    expect(b.getAttribute("aria-busy")).toBe("true");
    const own = t.link({ href: "/reportes", "aria-busy": "true" });
    t.fire("click", { target: own });
    t.history.pushState(null, "", "/reportes");
    expect(own.getAttribute("aria-busy")).toBe("true");
  });
});

describe("[GA-LOAD-K3] el fin: la URL cambió", () => {
  it("[GA-LOAD-K3] un replaceState a la misma URL (revalidación) NO apaga; el pushState a otra URL sí", () => {
    const t = setup();
    t.run();
    const a = t.link({ href: "/pacientes" });
    t.fire("click", { target: a });
    t.history.replaceState({ __NA: true }, "", "https://app.test/agenda?d=2026-11-19");
    t.history.replaceState({ __NA: true }, "", null);
    expect(t.nav()).toBe(NAV_LOADING);
    vi.advanceTimersByTime(NAV_STATUS_DELAY_MS);
    t.history.pushState(null, "", "/pacientes");
    expect(t.nav()).toBeNull();
    expect(a.getAttribute("aria-busy")).toBeNull();
    expect(t.status()).toBe("");
  });

  it("[GA-LOAD-K3] un replaceState a otra URL (Link con replace) apaga; popstate (atrás) también", () => {
    const t = setup();
    t.run();
    t.fire("click", { target: t.link({ href: "/agenda?d=2026-11-20" }) });
    t.history.replaceState(null, "", "/agenda?d=2026-11-20");
    expect(t.nav()).toBeNull();
    t.fire("click", { target: t.link({ href: "/caja" }) });
    expect(t.nav()).toBe(NAV_LOADING);
    t.setHref("/dashboard");
    t.fire("popstate");
    expect(t.nav()).toBeNull();
  });

  it("[GA-LOAD-K3] el texto demorado no aparece si la navegación terminó antes", () => {
    const t = setup();
    t.run();
    t.fire("click", { target: t.link({ href: "/caja" }) });
    t.history.pushState(null, "", "/caja");
    vi.advanceTimersByTime(NAV_STATUS_DELAY_MS * 2);
    expect(t.status()).toBe("");
  });
});

describe("[GA-LOAD-K4] cancelación y tope", () => {
  it(`[GA-LOAD-K4] el evento ${NAV_CANCEL_EVENT} (useConfirm al abrirse) apaga en el acto`, () => {
    const t = setup();
    t.run();
    const a = t.link({ href: "/planes" });
    t.fire("click", { target: a });
    t.fire(NAV_CANCEL_EVENT);
    expect(t.nav()).toBeNull();
    expect(a.getAttribute("aria-busy")).toBeNull();
  });

  it("[GA-LOAD-K4] tope de 20 s: a los 19 999 ms sigue, a los 20 000 se apaga sola", () => {
    expect(NAV_CAP_MS).toBe(20_000);
    const t = setup();
    t.run();
    t.fire("click", { target: t.link({ href: "/reportes" }) });
    vi.advanceTimersByTime(NAV_CAP_MS - 1);
    expect(t.nav()).toBe(NAV_LOADING);
    vi.advanceTimersByTime(1);
    expect(t.nav()).toBeNull();
    expect(t.status()).toBe("");
  });

  it("[GA-LOAD-K4] window.__kNav: start(href) prende (useNavigate), la misma URL no, stop() apaga", () => {
    const t = setup();
    t.run();
    expect(t.kNav().start("/agenda?d=2026-11-19")).toBe(false);
    expect(t.kNav().start()).toBe(false);
    expect(t.nav()).toBeNull();
    expect(t.kNav().start("/agenda?d=2026-11-26")).toBe(true);
    expect(t.nav()).toBe(NAV_LOADING);
    t.kNav().stop();
    expect(t.nav()).toBeNull();
  });
});

describe("[GA-LOAD-K5] forms nativos y bfcache", () => {
  it("[GA-LOAD-K5] submit nativo prende y marca el submitter; con defaultPrevented (server action, useSaveAction) no", () => {
    const t = setup();
    t.run();
    const form = new FakeEl("form", { method: "get", action: "/caja" }, t.body);
    const btn = new FakeEl("button", { type: "submit" }, form);
    t.fire("submit", { target: form, submitter: btn, defaultPrevented: true });
    expect(t.nav()).toBeNull();
    expect(btn.getAttribute("aria-busy")).toBeNull();
    t.fire("submit", { target: form, submitter: btn });
    expect(t.nav()).toBe(NAV_LOADING);
    expect(btn.getAttribute("aria-busy")).toBe("true");
    // Sin submitter (Enter en un campo en Safari viejo): igual prende.
    t.kNav().stop();
    t.fire("submit", { target: form });
    expect(t.nav()).toBe(NAV_LOADING);
  });

  it("[GA-LOAD-K5] un form a otra pestaña, method=dialog o con el escape no prende", () => {
    const t = setup();
    t.run();
    const forms: Array<Record<string, string>> = [{ target: "_blank" }, { method: "dialog" }, { [NAV_IGNORE_ATTR]: "" }];
    for (const attrs of forms) {
      t.fire("submit", { target: new FakeEl("form", attrs, t.body) });
      expect(t.nav(), JSON.stringify(attrs)).toBeNull();
    }
  });

  it("[GA-LOAD-K5] pageshow (volver con bfcache) resetea barra, submitter y región", () => {
    const t = setup();
    t.run();
    const form = new FakeEl("form", { action: "/logout", method: "post" }, t.body);
    const btn = new FakeEl("button", {}, form);
    t.fire("submit", { target: form, submitter: btn });
    vi.advanceTimersByTime(NAV_STATUS_DELAY_MS);
    t.fire("pageshow", { persisted: true });
    expect(t.nav()).toBeNull();
    expect(btn.getAttribute("aria-busy")).toBeNull();
    expect(t.status()).toBe("");
  });
});
