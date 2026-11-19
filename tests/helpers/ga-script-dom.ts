/**
 * [GA-GA4-K] DOM falso para EJECUTAR el script en línea de GA4 (`lib/analytics/inline-script.ts`). Se apoya en el de la
 * barra de navegación (`tests/helpers/nav-script-dom.ts`, mismo `window`, mismo `history` y mismo orden de eventos) y le
 * suma solo lo que usa este script: `document.cookie` (con registro de cada escritura), `document.head`, `readyState`,
 * `referrer`, el alto del documento y el scroll, y elementos con `closest('[atributo]')` y `open` (para `<details>`).
 * Así `[GA-GA4-K6]` corre los DOS scripts sobre el mismo `window`. No toca el helper de la barra (lo usan otras suites).
 */
import { FakeEl, setup } from "@/tests/helpers/nav-script-dom";
import { GA_BANNER_ID, GA_CONSENT_COOKIE, buildGaScript } from "@/lib/analytics/inline-script";
import { GA_CONSENT_ATTR } from "@/lib/analytics/events";

export const TEST_GA_ID = "G-TEST123456";

/** Elemento con `closest('[attr]')` (y el `a[href]` del falso de la barra) y `open` de `<details>`. */
export class GaEl extends FakeEl {
  open = false;
  closest(sel: string): FakeEl | null {
    const m = /^\[([a-z-]+)\]$/.exec(sel);
    if (!m) return super.closest(sel);
    for (let n: FakeEl | null = this; n; n = n.parent) if (n.hasAttribute(m[1])) return n;
    return null;
  }
}

export function setupGa(start = "https://consultorio.test/", opts: { referrer?: string; cookie?: string } = {}) {
  const t = setup(start);
  const doc = t.document as unknown as Record<string, unknown>;
  const jar = new Map<string, string>();
  const writes: string[] = [];
  if (opts.cookie) for (const kv of opts.cookie.split(";")) {
    const [k, ...v] = kv.trim().split("=");
    if (k) jar.set(k, v.join("="));
  }
  Object.defineProperty(doc, "cookie", {
    configurable: true,
    get: () => [...jar].map(([k, v]) => `${k}=${v}`).join("; "),
    set: (raw: string) => {
      writes.push(raw);
      const [pair, ...attrs] = String(raw).split(";").map((x) => x.trim());
      const i = pair.indexOf("=");
      const k = pair.slice(0, i);
      const v = pair.slice(i + 1);
      if (attrs.some((a) => /^max-age=0$/i.test(a))) jar.delete(k);
      else jar.set(k, v);
    },
  });
  const head = new FakeEl("head", {}, t.html);
  doc.head = head;
  doc.readyState = "loading";
  doc.referrer = opts.referrer ?? "";
  (t.html as unknown as Record<string, unknown>).scrollHeight = 4000;
  t.win.scrollY = 0;
  t.win.innerHeight = 800;

  // Banner tal cual lo renderiza `GaMount` (hijo directo del body, con `hidden`).
  const banner = new GaEl("section", { hidden: "" }, t.body);
  banner.id = GA_BANNER_ID;
  const reject = new GaEl("button", { [GA_CONSENT_ATTR]: "reject" }, banner);
  const accept = new GaEl("button", { [GA_CONSENT_ATTR]: "accept" }, banner);

  const runGa = (id = TEST_GA_ID) => new Function("window", buildGaScript(id))(t.win);
  /** Pedidos a Google: `<script src>` que el script agregó al `<head>`. */
  const googleScripts = () =>
    head.children.map((c) => (c as unknown as { src?: string }).src ?? "").filter((s) => s.includes("google"));
  /** `dataLayer` como arrays (gtag empuja `arguments`). `undefined` si nunca se creó. */
  const layer = () => {
    const dl = t.win.dataLayer as ArrayLike<unknown>[] | undefined;
    return dl ? Array.from(dl, (a) => Array.from(a)) : undefined;
  };
  /** Eventos enviados (`['event', nombre, params]`). */
  const events = () =>
    (layer() ?? []).filter((a) => a[0] === "event").map((a) => ({ name: a[1] as string, params: a[2] as Record<string, unknown> }));
  const el = (tag: string, attrs: Record<string, string>, parent: FakeEl = t.body) => new GaEl(tag, attrs, parent);
  // El `link` de la barra crea un FakeEl: acá un GaEl, así el clic pasa también por la delegación de GA.
  const link = (attrs: Record<string, string>) => new GaEl("a", attrs, t.body);
  const consentCookie = () => jar.get(GA_CONSENT_COOKIE) ?? null;
  return {
    ...t,
    jar,
    writes,
    head,
    banner,
    accept,
    reject,
    runGa,
    googleScripts,
    layer,
    events,
    el,
    link,
    consentCookie,
    kGa: () => t.win.__kGa as { track(n: string, p?: Record<string, unknown>): boolean; consent(): string | null },
    go: (u: string) => t.history.pushState(null, "", u),
    loaded: () => {
      doc.readyState = "complete";
      t.fire("load");
    },
  };
}
