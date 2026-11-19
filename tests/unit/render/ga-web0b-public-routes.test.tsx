/**
 * [GA-WEB-0B-1..7] Esqueleto de las rutas públicas de GA (plan «GA» §5.2 y §5.7, sesión WEB-0 B).
 *
 * Por qué: las páginas del sitio de la marca (`app/(marketing)/`) y la ayuda (`app/(ayuda)/ayuda/`) existen desde WEB-0 B
 * con contenido provisorio, para que las olas siguientes (WEB-1 shell, WEB-2 contenido, AYU, SEO-K/SEO-1) trabajen sobre
 * rutas reales con los guards ya puestos. Este test fija el contrato del esqueleto:
 *   - el mapa del SEO (§5.7) completo, cada ruta `force-static` y las dinámicas con `dynamicParams = false`;
 *   - `noindex` en todas mientras el contenido sea provisorio (lo saca WEB-3: ese cambio reescribe [GA-WEB-0B-3]);
 *   - un 404 estático por grupo (el del root lee la cookie → 500 en una página estática, DIR-Z-F1);
 *   - layouts server sin providers ni lectura del request, y registrados como shells de bundle.
 * Lo que una superficie pública no puede importar (framer, toast, modal, drawer, providers) lo vigila, por el grafo
 * real, `tests/unit/public-surface-imports.test.ts`; los claims, `tests/unit/public-claims.test.ts`.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { RESERVED_SLUGS, isValidSlug } from "@/lib/onboarding-logic";

// Las sedes del sitemap salen de la base: acá no hay ninguna (como en `robots-sitemap.test.ts`).
vi.mock("@/lib/clinic-site-internal", () => ({ listEnabledSiteSlugs: async () => [] }));
import sitemap from "@/app/sitemap";

import MarketingLayout from "@/app/(marketing)/layout";
import MarketingNotFound, { metadata as marketingNotFoundMeta } from "@/app/(marketing)/not-found";
import AyudaLayout from "@/app/(ayuda)/ayuda/layout";
import AyudaNotFound, { metadata as ayudaNotFoundMeta } from "@/app/(ayuda)/ayuda/not-found";
import * as funcionalidades from "@/app/(marketing)/funcionalidades/page";
import * as modulo from "@/app/(marketing)/funcionalidades/[modulo]/page";
import * as precios from "@/app/(marketing)/precios/page";
import * as seguridad from "@/app/(marketing)/seguridad/page";
import * as para from "@/app/(marketing)/para/[tipo]/page";
import * as ayuda from "@/app/(ayuda)/ayuda/page";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const noComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

// §5.7 (literal): `/funcionalidades/{…}` y `/para/{…}`.
const MODULOS = [
  "agenda",
  "turnos-online",
  "historia-clinica",
  "planes-y-ejercicios",
  "cobros",
  "caja",
  "reportes",
  "portal-del-paciente",
];
const TIPOS = ["profesionales-independientes", "consultorios", "clinicas", "kinesiologia", "osteopatia"];

type StaticPage = { url: string; file: string; mod: { dynamic?: string; metadata?: Metadata; default: () => JSX.Element } };
const STATIC_PAGES: StaticPage[] = [
  { url: "/funcionalidades", file: "app/(marketing)/funcionalidades/page.tsx", mod: funcionalidades },
  { url: "/precios", file: "app/(marketing)/precios/page.tsx", mod: precios },
  { url: "/seguridad", file: "app/(marketing)/seguridad/page.tsx", mod: seguridad },
  { url: "/ayuda", file: "app/(ayuda)/ayuda/page.tsx", mod: ayuda },
];

/** Las URLs concretas de las páginas dinámicas, con el render de cada una. */
const DYNAMIC_URLS = [
  ...MODULOS.map((m) => ({
    url: `/funcionalidades/${m}`,
    meta: () => modulo.generateMetadata({ params: { modulo: m } }),
    el: () => modulo.default({ params: { modulo: m } }),
    layout: MarketingLayout,
  })),
  ...TIPOS.map((t) => ({
    url: `/para/${t}`,
    meta: () => para.generateMetadata({ params: { tipo: t } }),
    el: () => para.default({ params: { tipo: t } }),
    layout: MarketingLayout,
  })),
];

const ALL_RENDERS: { url: string; meta: () => Metadata | undefined; el: () => JSX.Element; layout: (p: { children: ReactNode }) => JSX.Element }[] = [
  ...STATIC_PAGES.map((p) => ({
    url: p.url,
    meta: () => p.mod.metadata,
    el: () => p.mod.default(),
    layout: p.url === "/ayuda" ? AyudaLayout : MarketingLayout,
  })),
  ...DYNAMIC_URLS,
];

function walkPages(dir: string, out: string[] = []): string[] {
  const abs = join(ROOT, dir);
  if (!existsSync(abs)) return out;
  for (const name of readdirSync(abs)) {
    const p = join(abs, name);
    if (statSync(p).isDirectory()) walkPages(relative(ROOT, p).split(sep).join("/"), out);
    else if (name === "page.tsx") out.push(relative(ROOT, p).split(sep).join("/"));
  }
  return out;
}

/** El digest con el que `notFound()` corta el render (lo que el boundary del grupo atrapa). */
function notFoundDigest(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (e) {
    return (e as { digest?: string }).digest ?? null;
  }
}

describe("[GA-WEB-0B-1] cada ruta del esqueleto es estática", () => {
  it("las cuatro sin parámetros son force-static", () => {
    for (const p of STATIC_PAGES) expect(p.mod.dynamic, p.url).toBe("force-static");
  });

  it("las dinámicas son force-static, con generateStaticParams y dynamicParams = false (otro slug no se renderiza)", () => {
    for (const mod of [modulo, para]) {
      expect(mod.dynamic).toBe("force-static");
      expect(mod.dynamicParams).toBe(false);
      expect(typeof mod.generateStaticParams).toBe("function");
    }
  });

  it("ninguna página ni layout lee el request (cookies, headers, sesión, searchParams) ni es async", () => {
    const files = [
      ...walkPages("app/(marketing)"),
      ...walkPages("app/(ayuda)"),
      "app/(marketing)/layout.tsx",
      "app/(ayuda)/ayuda/layout.tsx",
      "components/marketing/skeleton.tsx",
    ];
    expect(files.length).toBeGreaterThanOrEqual(9);
    for (const f of files)
      expect(noComments(read(f)), f).not.toMatch(
        /next\/headers|cookies\(|headers\(|searchParams|getSessionUser|session-user|getActor|async function|revalidate\s*=/
      );
  });
});

describe("[GA-WEB-0B-2] el mapa del SEO (§5.7) está completo", () => {
  it("/funcionalidades/<modulo>: exactamente los ocho módulos, en orden", () => {
    expect(modulo.generateStaticParams().map((p) => p.modulo)).toEqual(MODULOS);
  });

  it("/para/<tipo>: exactamente los cinco tipos, en orden", () => {
    expect(para.generateStaticParams().map((p) => p.tipo)).toEqual(TIPOS);
  });

  it("cada página del mapa existe como archivo, y no hay páginas de más en los grupos", () => {
    const pages = [...walkPages("app/(marketing)"), ...walkPages("app/(ayuda)")].sort();
    expect(pages).toEqual(
      [
        "app/(marketing)/funcionalidades/page.tsx",
        "app/(marketing)/funcionalidades/[modulo]/page.tsx",
        "app/(marketing)/precios/page.tsx",
        "app/(marketing)/seguridad/page.tsx",
        "app/(marketing)/para/[tipo]/page.tsx",
        "app/(ayuda)/ayuda/page.tsx",
      ].sort()
    );
  });

  it("los segmentos de primer nivel nuevos están reservados (un consultorio no puede tomarlos como slug)", () => {
    for (const s of ["funcionalidades", "precios", "seguridad", "para", "ayuda"]) {
      expect(RESERVED_SLUGS.has(s), s).toBe(true);
      expect(isValidSlug(s), s).toBe(false);
    }
  });
});

describe("[GA-WEB-0B-3] noindex mientras el contenido sea provisorio (lo saca WEB-3)", () => {
  it("las 17 URLs llevan robots index: false", () => {
    expect(ALL_RENDERS).toHaveLength(4 + MODULOS.length + TIPOS.length);
    for (const r of ALL_RENDERS) {
      const robots = r.meta()?.robots;
      expect(robots && typeof robots === "object" ? robots.index : undefined, r.url).toBe(false);
    }
  });

  it("cada URL tiene su título (no cae en el default de la marca)", () => {
    for (const r of ALL_RENDERS) expect(typeof r.meta()?.title, r.url).toBe("string");
    expect(modulo.generateMetadata({ params: { modulo: "historia-clinica" } }).title).toBe("Historia clínica");
    expect(para.generateMetadata({ params: { tipo: "clinicas" } }).title).toBe("Para clínicas");
  });
});

describe("[GA-WEB-0B-4] 404 estático propio de cada grupo", () => {
  it("no lee sesión, cookies ni headers (el del root sí, y en una página estática da 500: DIR-Z-F1)", () => {
    for (const f of ["app/(marketing)/not-found.tsx", "app/(ayuda)/ayuda/not-found.tsx"])
      expect(noComments(read(f)), f).not.toMatch(
        /session-user|getSessionUser|next\/headers|cookies\(|headers\(|searchParams|async function/
      );
  });

  it("noindex y el mismo título que el 404 del root", () => {
    for (const m of [marketingNotFoundMeta, ayudaNotFoundMeta]) {
      expect(m.robots).toEqual({ index: false, follow: false });
      expect(m.title).toBe("Página no encontrada");
    }
  });

  it("se renderiza dentro del marco de su grupo, con un h1 y la salida al inicio", () => {
    const mk = renderToStaticMarkup(
      <MarketingLayout>
        <MarketingNotFound />
      </MarketingLayout>
    );
    expect(mk).toContain("No encontramos esta página");
    expect(mk).toContain('data-surface="marketing"');
    expect(mk.match(/<h1/g)).toHaveLength(1);
    expect(mk).toMatch(/<a href="\/" class="k-link">Ir al inicio<\/a>/);

    const ay = renderToStaticMarkup(
      <AyudaLayout>
        <AyudaNotFound />
      </AyudaLayout>
    );
    expect(ay).toContain("No encontramos esta página");
    expect(ay).toContain('data-surface="ayuda"');
    expect(ay).toMatch(/<a href="\/ayuda" class="k-link">Ir a la ayuda<\/a>/);
  });

  it("un slug fuera de la lista corta con notFound() (lo atrapa el 404 del grupo si llega a renderizar)", () => {
    expect(notFoundDigest(() => modulo.default({ params: { modulo: "facturacion" } }))).toBe("NEXT_NOT_FOUND");
    expect(notFoundDigest(() => para.default({ params: { tipo: "odontologia" } }))).toBe("NEXT_NOT_FOUND");
    // Anti verde falso: uno de la lista no corta.
    expect(notFoundDigest(() => modulo.default({ params: { modulo: "agenda" } }))).toBeNull();
  });
});

describe("[GA-WEB-0B-5] cada página renderiza su esqueleto dentro del marco", () => {
  it("un h1 con su título, un párrafo y el salto al contenido", () => {
    for (const r of ALL_RENDERS) {
      const Layout = r.layout;
      const html = renderToStaticMarkup(<Layout>{r.el()}</Layout>);
      expect(html.match(/<h1/g), r.url).toHaveLength(1);
      expect(html, r.url).toContain('<main id="main"');
      expect(html, r.url).toContain('href="#main"');
      expect(html, r.url).toContain("Estamos ");
      const title = r.meta()?.title;
      expect(html, r.url).toContain(`>${String(title)}</h1>`);
    }
  });

  it("los párrafos de /funcionalidades/* y /para/* no se repiten entre sí (cada URL dice de qué es)", () => {
    const leads = DYNAMIC_URLS.map((r) => renderToStaticMarkup(r.el()).match(/<p class="[^"]*">([^<]+)<\/p>/g)?.at(-1));
    expect(new Set(leads).size).toBe(leads.length);
  });
});

describe("[GA-WEB-0B-6] layouts: server, sin providers, registrados como shells de bundle", () => {
  it("sin \"use client\", UIProviders, framer ni next/link (anclas planas: cero JS propio en el esqueleto)", () => {
    for (const f of ["app/(marketing)/layout.tsx", "app/(ayuda)/ayuda/layout.tsx", "components/marketing/skeleton.tsx"]) {
      const src = noComments(read(f));
      expect(src, f).not.toMatch(/["']use client["']/);
      expect(src, f).not.toMatch(/ui-providers|UIProviders|framer-motion|lib\/motion|next\/link|components\/ui\/(toast|modal|drawer|confirm)/);
    }
  });

  it("SHELL_LAYOUTS de next.config.mjs suma «(marketing)» y «(ayuda)/ayuda»", async () => {
    const { SHELL_LAYOUTS } = (await import("../../../next.config.mjs")) as unknown as { SHELL_LAYOUTS: string[] };
    expect(SHELL_LAYOUTS).toEqual(expect.arrayContaining(["(marketing)", "(ayuda)/ayuda"]));
  });
});

describe("[GA-WEB-0B-7] fuera del sitemap hasta WEB-3 / SEO-1", () => {
  it("el sitemap no lista ninguna de las URLs provisorias", async () => {
    const paths = (await sitemap()).map((e) => new URL(e.url).pathname);
    expect(paths.length).toBeGreaterThan(0);
    for (const r of ALL_RENDERS) expect(paths, r.url).not.toContain(r.url);
  });
});
