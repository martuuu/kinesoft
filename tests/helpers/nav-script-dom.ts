/**
 * DOM falso para EJECUTAR el script en línea de la barra de navegación (`lib/nav-progress-script.ts`): la capa unit no
 * tiene jsdom. Modela solo lo que el script usa; si el script empieza a usar otra API (otro selector, otro método), el
 * falso tira y el test lo dice. Lo comparten `[GA-LOAD-K*]` (`ga-load-k-nav-script.test.ts`) y `[GA-LOAD-MNT*]`
 * (`ga-load-mnt.test.ts`).
 */
import { NAV_A4_SELECTOR, NAV_ATTR, NAV_BUSY_SELECTOR, NAV_PROGRESS_SCRIPT, NAV_STATUS_ID } from "@/lib/nav-progress-script";

export type FakeEvent = Record<string, unknown> & { defaultPrevented: boolean; preventDefault(): void };
export type Listener = (e: Record<string, unknown>) => void;

export class FakeEl {
  attrs = new Map<string, string>();
  children: FakeEl[] = [];
  textContent = "";
  id = "";
  className = "";
  /** Sin caja (como dentro de un `display: none`): `getClientRects()` vuelve vacío para él y sus hijos. */
  boxless = false;
  constructor(
    public tag: string,
    attrs: Record<string, string> = {},
    public parent: FakeEl | null = null
  ) {
    for (const [k, v] of Object.entries(attrs)) this.attrs.set(k, v);
    // Con padre, queda en el árbol (lo recorre `querySelector`); sin padre, entra con `appendChild`.
    parent?.children.push(this);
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
  /** Solo `NAV_A4_SELECTOR` (`.k-btn,.k-busy`): los controles que dibujan la A4. */
  matches(sel: string): boolean {
    if (sel !== NAV_A4_SELECTOR) throw new Error(`selector no soportado por el DOM falso: ${sel}`);
    const cls = `${this.className} ${this.getAttribute("class") ?? ""}`.split(/\s+/);
    return cls.includes("k-btn") || cls.includes("k-busy");
  }
  /** [LOAD-MNT] Lo que matchea `NAV_BUSY_SELECTOR` (`.k-btn`/`.k-busy` con aria-busy="true"; un <button> crudo NO). */
  showsBusy(): boolean {
    return this.getAttribute("aria-busy") === "true" && this.matches(NAV_A4_SELECTOR);
  }
  getClientRects(): unknown[] {
    for (let n: FakeEl | null = this; n; n = n.parent) if (n.boxless) return [];
    return [{}];
  }
  /** Lo saca del árbol (un drawer que se cierra y desmonta su botón). */
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
  appendChild(c: FakeEl) {
    c.parent = this;
    this.children.push(c);
    return c;
  }
}

export function setup(start = "https://app.test/agenda?d=2026-11-19") {
  let href = start;
  const winL: Record<string, Listener[]> = {};
  const winC: Record<string, Listener[]> = {}; // fase de captura (antes que React)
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
    querySelectorAll: (sel: string) => {
      if (sel !== NAV_BUSY_SELECTOR) throw new Error(`selector no soportado por el DOM falso: ${sel}`);
      const out: FakeEl[] = [];
      const walk = (n: FakeEl) => {
        if (n.showsBusy()) out.push(n);
        for (const c of n.children) walk(c);
      };
      walk(body);
      return out;
    },
    addEventListener: (t: string, f: Listener) => void (docL[t] ??= []).push(f),
  };
  const win: Record<string, unknown> = {
    document,
    location,
    history,
    addEventListener: (t: string, f: Listener, capture?: boolean) => void ((capture ? winC : winL)[t] ??= []).push(f),
  };
  const run = (script = NAV_PROGRESS_SCRIPT) => new Function("window", script)(win);
  /**
   * Orden real de un evento del usuario: captura en `window` → handlers de React (en `document`; `react` los simula:
   * el `<Link>` de Next, un `onClick` propio) → burbuja en `window`. `which` vive en el prototipo, como en el DOM.
   */
  const fire = (type: string, ev: Record<string, unknown> = {}, react?: (e: FakeEvent) => void) => {
    const proto = { get which() { return 1; } };
    const e: FakeEvent = Object.assign(Object.create(proto), {
      type, button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      ...ev,
    });
    for (const f of winC[type] ?? []) f(e);
    react?.(e);
    for (const f of winL[type] ?? []) f(e);
  };
  const link = (attrs: Record<string, string>) => new FakeEl("a", attrs, body);
  const nav = () => html.getAttribute(NAV_ATTR);
  const status = () => (document.getElementById(NAV_STATUS_ID) as FakeEl | null)?.textContent ?? null;
  const setHref = (u: string) => void (href = new URL(u, href).href);
  return { win, html, body, history, document, run, fire, link, nav, status, docL, winL, winC, setHref, kNav: () => win.__kNav as { start(h?: string): boolean; stop(): void } };
}


/**
 * El `<Link>` de Next 14 tal cual (`next/dist/client/link.js`): primero el `onClick` propio; si nadie previno, entra a
 * `linkClicked`, que lee `nativeEvent.which` en `isModifiedEvent` y recién ahí llama `preventDefault` y navega.
 */
export const nextLink =
  (own?: (e: FakeEvent) => void) =>
  (e: FakeEvent): void => {
    own?.(e);
    if (e.defaultPrevented) return;
    void (e as { which?: unknown }).which;
    e.preventDefault();
  };
