import { describe, expect, it, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { transformSync } from "esbuild";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";

/**
 * GA · SIT-WEB (corrida 6, W2b; `wip-20/ga-c6-design.md` §4.10, C-SIT17, C-SIT20, D-SIT-31, Q-4) · `/consultorios`.
 *
 * Se mockea solo la red (`getClinicShowcase`, que en prod lee la base por el canal service) y `next/navigation` para el
 * shell; la página, el componente y la isla son los reales. La isla se ejecuta de verdad: se captura su efecto (el
 * entorno es node, sin jsdom) y se corre sobre un documento mínimo con las mismas ids y `data-*` que pinta el server.
 */
const state = vi.hoisted(() => ({
  entries: [] as unknown[],
  fail: false,
  effects: [] as Array<() => void | (() => void)>,
}));
vi.mock("@/lib/clinic-showcase-internal", () => ({
  getClinicShowcase: async () => {
    if (state.fail) throw new Error("base caída");
    return { version: 1, builtAt: "2026-11-20T12:00:00.000Z", entries: state.entries };
  },
}));
vi.mock("next/navigation", async (orig) => ({
  ...(await orig<typeof import("next/navigation")>()),
  usePathname: () => "/consultorios",
}));
vi.mock("react", async (orig) => {
  const real = await orig<typeof import("react")>();
  return { ...real, useEffect: (fn: () => void | (() => void)) => void state.effects.push(fn) };
});

import * as page from "@/app/(marketing)/consultorios/page";
import { CLIENTS_COPY } from "@/components/marketing/clients/clients-page";
import { ClientsFilter } from "@/components/marketing/clients/clients-filter";
import { SiteFooter } from "@/components/marketing/site-footer";
import { HEADER_NAV_PATHS, NAV_PENDING_PATHS, headerNavItems } from "@/components/marketing/site-header";
import { expandShowcase, assembleShowcase, normalizeShowcaseQuery, type ShowcaseCandidate, type ShowcaseEntry } from "@/lib/clinic-showcase-logic";
import { CONSULTORIOS_PATH, findMarketingRoute } from "@/lib/marketing/routes";
import { findClaims } from "../public-claims.test";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const PAGE = "app/(marketing)/consultorios/page.tsx";
const COMP = "components/marketing/clients/clients-page.tsx";
const ISLAND = "components/marketing/clients/clients-filter.tsx";
const CSS = "components/marketing/clients/clients.module.css";

/** Candidatos ficticios armados con las funciones reales del loader (assemble + expand). */
function cand(over: Partial<ShowcaseCandidate> & { slug: string; name: string }): ShowcaseCandidate {
  return {
    vertical: "KINESIOLOGY",
    listed: true,
    hidden: false,
    blocked: false,
    reservedOrInvalidSlug: false,
    sitePublished: true,
    turneroOpen: true,
    label: null,
    logoStorageKey: null,
    logoUpdatedAt: null,
    city: "Rosario",
    province: "Santa Fe",
    ...over,
  };
}
const FOUR: ShowcaseCandidate[] = [
  cand({ slug: "kine-almagro", name: "Kine Almagro", city: "Almagro", province: "CABA" }),
  cand({ slug: "solo-turnero", name: "Solo Turnero", sitePublished: false, city: "Córdoba", province: "Córdoba" }),
  cand({ slug: "solo-sitio", name: "Solo Sitio", turneroOpen: false, vertical: "GENERAL", logoStorageKey: "k", logoUpdatedAt: new Date(1_700_000_000_000) }),
  cand({ slug: "nutri-sur", name: "Nutri Sur", label: "Nutrición", vertical: "GENERAL", city: null, province: null }),
];
const entriesOf = (cs: ShowcaseCandidate[]): ShowcaseEntry[] =>
  expandShowcase(assembleShowcase(cs, new Date("2026-11-20T12:00:00Z"))).entries;

async function html(): Promise<string> {
  return renderToStaticMarkup((await page.default()) as ReactElement);
}

beforeEach(() => {
  state.entries = [];
  state.fail = false;
  state.effects = [];
});

describe("[GA-SIT-WEB1] «Sacar turno» solo con turnero abierto; «Ver sitio» solo con sitio publicado", () => {
  it("cada fila lleva los links que corresponden y nada más", async () => {
    state.entries = entriesOf(FOUR);
    const h = await html();
    const row = (slug: string) => {
      const items = h.split("<li").slice(1);
      const it = items.find((x) => x.includes(`/${slug}`));
      expect(it, slug).toBeDefined();
      return it as string;
    };
    expect(row("kine-almagro")).toContain('href="/c/kine-almagro/booking"');
    expect(row("kine-almagro")).toContain('href="/kine-almagro"');
    expect(row("solo-turnero")).toContain('href="/c/solo-turnero/booking"');
    expect(row("solo-turnero")).not.toContain(CLIENTS_COPY.site);
    expect(row("solo-sitio")).toContain('href="/solo-sitio"');
    expect(row("solo-sitio")).not.toContain(CLIENTS_COPY.book);
    // Logo cuando hay; iniciales cuando no.
    expect(row("solo-sitio")).toMatch(/<img[^>]+src="\/solo-sitio\/logo\?v=1700000000000"/);
    expect(row("kine-almagro")).toContain(">KA<");
    // «Qué atienden» propio o el tipo; la ciudad igual a la provincia va una sola vez; sin lugar, solo el rótulo.
    expect(row("nutri-sur")).toContain(">Nutrición<");
    expect(row("solo-turnero")).toContain("Córdoba<");
    expect(row("solo-turnero")).not.toContain("Córdoba, Córdoba");
  });

  it("el DTO no trae teléfonos, mails ni profesionales y la página no los inventa", async () => {
    state.entries = entriesOf(FOUR);
    const h = await html();
    expect(h).not.toMatch(/mailto:|tel:|wa\.me|[\w.]+@[\w-]+\.\w/i);
  });
});

describe("[GA-SIT-WEB2] sin consultorios: sin lista ni buscador, con el texto alternativo", () => {
  it("cero listados", async () => {
    const h = await html();
    expect(h).toContain(CLIENTS_COPY.leadEmpty);
    expect(h).not.toContain(CLIENTS_COPY.lead);
    expect(h).not.toContain('id="cs-list"');
    expect(h).not.toContain('id="cs-bar"');
    expect(h).not.toContain('id="cs-q"');
    // El cierre sigue.
    expect(h).toContain(CLIENTS_COPY.joinTitle);
    // Sin cifras inventadas.
    expect(h).not.toMatch(/\d+\s+consultorios/);
  });

  it("base caída: la página sale vacía y con noindex, sin tirar", async () => {
    state.fail = true;
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const h = await html();
    expect(h).toContain(CLIENTS_COPY.leadEmpty);
    expect((await page.generateMetadata()).robots).toEqual({ index: false, follow: true });
    spy.mockRestore();
  });
});

describe("[GA-SIT-WEB3] la lista completa está en el HTML del server (anda sin JS)", () => {
  it("todas las filas visibles, la barra escondida hasta que la isla monte, sin contador", async () => {
    state.entries = entriesOf(FOUR);
    const h = await html();
    expect(h.split("<li ").filter((x) => x.includes("data-q=")).length).toBe(4);
    expect(h).toMatch(/<div id="cs-bar"[^>]*hidden/);
    expect(h).toMatch(/<p id="cs-empty"[^>]*hidden/);
    expect(h).not.toMatch(/<li [^>]*hidden/);
    // D-SIT-31: el contador está vacío en el HTML (solo lo escribe el buscador).
    expect(h).toMatch(/<p id="cs-n"[^>]*><\/p>/);
    // Filtro por tipo: «Todos» + los «qué atienden» presentes, en orden.
    expect(h).toContain('data-cs-f=""');
    expect([...h.matchAll(/data-cs-f="([^"]+)"/g)].map((m) => m[1])).toEqual(["Clínica general", "Kinesiología y osteopatía", "Nutrición"]);
    // El orden de la lista es el del snapshot (por nombre).
    const names = [...h.matchAll(/<h3[^>]*>([^<]+)<\/h3>/g)].map((m) => m[1]);
    expect(names).toEqual(["Kine Almagro", "Nutri Sur", "Solo Sitio", "Solo Turnero"]);
  });

  it("con un solo «qué atienden» no hay botones de filtro (solo el buscador)", async () => {
    state.entries = entriesOf(FOUR.slice(0, 2));
    const h = await html();
    expect(h).toContain('id="cs-q"');
    expect(h).not.toContain("data-cs-f");
  });
});

/** Documento mínimo con lo que la isla toca. */
function fakeDom(entries: ShowcaseEntry[], labels: string[]) {
  const el = (extra: Record<string, unknown> = {}) => {
    const attrs: Record<string, string> = {};
    const o = {
      hidden: true,
      textContent: "",
      value: "",
      dataset: {} as Record<string, string>,
      attrs,
      oninput: null as null | (() => void),
      onclick: null as null | (() => void),
      setAttribute: (k: string, v: string) => void (attrs[k] = v),
      fire(t: "input" | "click") {
        (t === "input" ? o.oninput : o.onclick)?.();
      },
      ...extra,
    };
    return o;
  };
  const bar = el();
  const q = el();
  const n = el();
  const empty = el();
  const rows = entries.map((e) => {
    const r = el({ hidden: false });
    r.dataset = { l: e.label, q: normalizeShowcaseQuery([e.name, e.label, e.city ?? "", e.province ?? ""].join(" ")) };
    return r;
  });
  const chips = ["", ...labels].map((l) => {
    const b = el();
    b.dataset = { csF: l };
    return b;
  });
  const ids: Record<string, unknown> = { "cs-bar": bar, "cs-q": q, "cs-n": n, "cs-empty": empty };
  const doc = {
    getElementById: (id: string) => ids[id] ?? null,
    querySelectorAll: (sel: string) => (sel === "#cs-list>li" ? rows : sel === "[data-cs-f]" ? chips : []),
  };
  return { doc, bar, q, n, empty, rows, chips };
}

describe("[GA-SIT-WEB4] la isla: muestra la barra, filtra lo renderizado, no importa nada prohibido y pesa ≤ 0,5 kB", () => {
  it("buscar sin acentos, por ciudad y por tipo; el contador solo con un filtro activo", () => {
    const entries = entriesOf(FOUR);
    const dom = fakeDom(entries, ["Clínica general", "Kinesiología y osteopatía", "Nutrición"]);
    vi.stubGlobal("document", dom.doc);
    try {
      expect(ClientsFilter()).toBeNull();
      expect(state.effects).toHaveLength(1);
      state.effects[0]();
      expect(dom.bar.hidden).toBe(false);
      expect(dom.n.textContent).toBe("");
      const visible = () => dom.rows.filter((r) => !r.hidden).map((_, i) => i).length;

      dom.q.value = "CORDOBA";
      dom.q.fire("input");
      expect(dom.rows.map((r) => r.hidden)).toEqual([true, true, true, false]);
      expect(dom.n.textContent).toBe("1 consultorio");
      expect(dom.empty.hidden).toBe(true);

      dom.q.value = "zzz";
      dom.q.fire("input");
      expect(visible()).toBe(0);
      expect(dom.empty.hidden).toBe(false);
      expect(dom.n.textContent).toBe("0 consultorios");

      dom.q.value = "";
      dom.q.fire("input");
      expect(visible()).toBe(4);
      expect(dom.n.textContent).toBe("");

      dom.chips[2].fire("click"); // Kinesiología y osteopatía
      expect(dom.chips.map((c) => c.attrs["aria-pressed"])).toEqual(["false", "false", "true", "false"]);
      expect(dom.rows.map((r) => r.hidden)).toEqual([false, true, true, false]);
      expect(dom.n.textContent).toBe("2 consultorios");

      dom.q.value = "almagro";
      dom.q.fire("input");
      expect(dom.rows.map((r) => r.hidden)).toEqual([false, true, true, true]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("solo importa react, es cliente y pesa ≤ 0,5 kB gz", () => {
    const code = read(ISLAND);
    expect(code.trimStart().startsWith('"use client"')).toBe(true);
    const imports = [...code.matchAll(/^import[^;]*from\s+"([^"]+)"/gm)].map((m) => m[1]);
    expect(imports).toEqual(["react"]);
    // Lo que viaja: el módulo minificado (react queda afuera, ya está en el bundle del shell).
    const min = transformSync(code, { loader: "tsx", minify: true, format: "esm", jsx: "automatic", target: "es2020" }).code;
    expect(gzipSync(min).length).toBeLessThanOrEqual(512);
  });

  it("la página y el componente no montan providers, framer, toast, modal ni drawer (C-SIT20)", () => {
    for (const f of [PAGE, COMP, ISLAND])
      expect(read(f), f).not.toMatch(/framer-motion|components\/ui\/(toast|modal|drawer)|ui-providers|use-confirm/);
  });
});

describe("[GA-SIT-WEB5] /consultorios salió de NAV_PENDING_PATHS y está en el encabezado y en el pie", () => {
  it("menú y pie", () => {
    expect(NAV_PENDING_PATHS).not.toContain(CONSULTORIOS_PATH);
    expect(HEADER_NAV_PATHS).toContain(CONSULTORIOS_PATH);
    expect(headerNavItems().map((i) => i.href)).toContain(CONSULTORIOS_PATH);
    expect(renderToStaticMarkup(<SiteFooter />)).toContain(`href="${CONSULTORIOS_PATH}"`);
  });
});

describe("[GA-SIT-WEB6] sin links a /consultorios/<slug>; force-static, ISR de 600 s y sin cookies", () => {
  it("HTML y fuentes", async () => {
    state.entries = entriesOf(FOUR);
    const h = await html();
    expect(h).not.toMatch(/href="\/consultorios\//);
    expect(page.dynamic).toBe("force-static");
    expect(page.revalidate).toBe(600);
    const noComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
    for (const f of [PAGE, COMP]) expect(noComments(read(f)), f).not.toMatch(/next\/headers|cookies\(|headers\(|searchParams/);
    expect(read(CSS)).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  });
});

describe("[GA-SIT-WEB7] pasa public-claims: sin cifras de la marca", () => {
  it("los archivos de la sesión", () => {
    for (const f of [PAGE, COMP, ISLAND]) expect(findClaims(f, read(f)), f).toEqual([]);
  });
});

describe("[GA-SIT-WEB8] indexación condicional (Q-4): noindex con menos de 3; ItemList solo indexable", () => {
  const route = findMarketingRoute(CONSULTORIOS_PATH);
  it.each([
    [0, false],
    [2, false],
    [4, true],
  ])("con %i listados", async (count, enough) => {
    state.entries = entriesOf(FOUR.slice(0, count));
    const meta = await page.generateMetadata();
    const indexable = enough && route?.indexable === true;
    if (indexable) expect(meta.robots).toBeUndefined();
    else expect(meta.robots).toEqual({ index: false, follow: true });
    const h = await html();
    expect(h).toContain('"BreadcrumbList"');
    expect(h.includes('"ItemList"')).toBe(indexable);
    // La página no escribe un `robots` propio: el `noindex` va por el atajo del registro (`[GA-LOAD-ZF4-6]`).
    expect(read(PAGE)).not.toMatch(/robots:\s*\{\s*index:\s*false\b/);
  });
});
