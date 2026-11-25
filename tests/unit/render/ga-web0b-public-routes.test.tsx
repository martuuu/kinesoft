/**
 * [GA-WEB-0B-1..7] Rutas públicas de GA (plan «GA» §5.2 y §5.7): lo que sigue siendo contrato desde WEB-0 B, en la
 * etapa WEB-2 (reescrito por SEO-1 en la corrida 5).
 *
 * Por qué: las páginas del sitio de la marca (`app/(marketing)/`) y la ayuda (`app/(ayuda)/ayuda/`) nacieron en WEB-0 B
 * como esqueletos para que las olas siguientes trabajaran sobre rutas reales con los guards puestos. Con el contenido
 * de WEB-2 adentro, lo que fijaba el esqueleto («Estamos…», el título como string suelto, `revalidate` prohibido) ya no
 * es contrato: el contenido lo fijan los tests de cada sesión de WEB-2 (`ga-web2-*.test.tsx`), el título y la canónica
 * salen del registro (`[GA-SEO-1-4]`) y `/precios` lleva ISR de 1 h como la home. Lo que queda acá:
 *   - el mapa del SEO (§5.7) completo, cada ruta `force-static` y las dinámicas con `dynamicParams = false`;
 *   - ninguna página ni layout lee el request (cookies, headers, sesión, `searchParams`);
 *   - `indexable` del registro = `robots` de la metadata real: indexables las de WEB-2, `noindex` la ayuda (hasta AYU);
 *   - un 404 estático por grupo (el del root lee la cookie → 500 en una página estática, DIR-Z-F1);
 *   - layouts server sin providers, con su `data-surface`, registrados como shells de bundle;
 *   - slugs de primer nivel reservados (una sede `/<slug>` no puede tapar una página).
 * Lo que una superficie pública no puede importar (framer, toast, modal, drawer, providers) lo vigila, por el grafo
 * real, `tests/unit/public-surface-imports.test.ts`; los claims, `tests/unit/public-claims.test.ts`.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { Metadata } from "next";
import { RESERVED_SLUGS, isValidSlug } from "@/lib/onboarding-logic";
import { findMarketingRoute } from "@/lib/marketing/routes";

// Las sedes del sitemap salen de la base: acá no hay ninguna (como en `robots-sitemap.test.ts`).
vi.mock("@/lib/clinic-site-internal", () => ({ listEnabledSiteSlugs: async () => [] }));
// GA SIT-WEB: `/consultorios` va al sitemap solo con ≥ 3 listados (otra lectura de la base); acá ninguno.
vi.mock("@/lib/clinic-showcase-internal", () => ({ getClinicShowcase: async () => ({ version: 1, builtAt: "", entries: [] }) }));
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

type StaticMod = { dynamic?: string; metadata?: Metadata };
const STATIC_PAGES: { url: string; mod: StaticMod }[] = [
  { url: "/funcionalidades", mod: funcionalidades },
  { url: "/precios", mod: precios },
  { url: "/seguridad", mod: seguridad },
  { url: "/ayuda", mod: ayuda },
];

/** Cada URL del mapa con su metadata real (la que Next sirve). */
const ALL_META: { url: string; meta: () => Metadata | undefined }[] = [
  ...STATIC_PAGES.map((p) => ({ url: p.url, meta: () => p.mod.metadata })),
  ...MODULOS.map((m) => ({ url: `/funcionalidades/${m}`, meta: () => modulo.generateMetadata({ params: { modulo: m } }) })),
  ...TIPOS.map((t) => ({ url: `/para/${t}`, meta: () => para.generateMetadata({ params: { tipo: t } }) })),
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

const robotsIndex = (m: Metadata | undefined) => {
  const r = m?.robots;
  return r && typeof r === "object" ? r.index : undefined;
};

describe("[GA-WEB-0B-1] cada ruta del sitio de la marca es estática", () => {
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

  it("ninguna página ni layout lee el request (cookies, headers, sesión, searchParams)", () => {
    const files = [
      ...walkPages("app/(marketing)"),
      ...walkPages("app/(ayuda)"),
      "app/(marketing)/layout.tsx",
      "app/(ayuda)/ayuda/layout.tsx",
    ];
    expect(files.length).toBeGreaterThanOrEqual(8);
    for (const f of files)
      expect(noComments(read(f)), f).not.toMatch(
        /next\/headers|cookies\(|headers\(|searchParams|getSessionUser|session-user|getActor/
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
        // GA SIT-WEB (corrida 6): la página de consultorios clientes (su robots depende de cuántos hay: Q-4).
        "app/(marketing)/consultorios/page.tsx",
        // GA WA2 LEGC-K: condiciones de contratación.
        "app/(marketing)/condiciones/page.tsx",
        "app/(ayuda)/ayuda/page.tsx",
      ].sort()
    );
  });

  it("los segmentos de primer nivel están reservados (un consultorio no puede tomarlos como slug)", () => {
    for (const s of ["funcionalidades", "precios", "seguridad", "para", "ayuda"]) {
      expect(RESERVED_SLUGS.has(s), s).toBe(true);
      expect(isValidSlug(s), s).toBe(false);
    }
  });
});

describe("[GA-WEB-0B-3] robots de la metadata real = `indexable` del registro (WEB-2: se indexa; la ayuda, no)", () => {
  it("las 16 de WEB-2 sin noindex; /ayuda con noindex hasta AYU", () => {
    expect(ALL_META).toHaveLength(4 + MODULOS.length + TIPOS.length);
    for (const r of ALL_META) {
      const indexable = findMarketingRoute(r.url)?.indexable;
      expect(indexable, r.url).toBe(r.url !== "/ayuda");
      expect(robotsIndex(r.meta()), r.url).toBe(indexable ? undefined : false);
    }
  });

  it("las URLs indexables están en el sitemap; la ayuda no", async () => {
    const paths = (await sitemap()).map((e) => new URL(e.url).pathname);
    for (const r of ALL_META) expect(paths.includes(r.url), r.url).toBe(r.url !== "/ayuda");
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

  it("un slug fuera de la lista corta con notFound() y su metadata es noindex", () => {
    expect(notFoundDigest(() => modulo.default({ params: { modulo: "facturacion" } }))).toBe("NEXT_NOT_FOUND");
    expect(notFoundDigest(() => para.default({ params: { tipo: "odontologia" } }))).toBe("NEXT_NOT_FOUND");
    expect(robotsIndex(modulo.generateMetadata({ params: { modulo: "facturacion" } }))).toBe(false);
    expect(robotsIndex(para.generateMetadata({ params: { tipo: "odontologia" } }))).toBe(false);
    // Anti verde falso: uno de la lista no corta.
    expect(notFoundDigest(() => modulo.default({ params: { modulo: "agenda" } }))).toBeNull();
  });
});

describe("[GA-WEB-0B-6] layouts: server, sin providers, registrados como shells de bundle", () => {
  it("sin \"use client\", UIProviders, framer ni primitivas pesadas", () => {
    for (const f of ["app/(marketing)/layout.tsx", "app/(ayuda)/ayuda/layout.tsx"]) {
      const src = noComments(read(f));
      expect(src, f).not.toMatch(/["']use client["']/);
      expect(src, f).not.toMatch(/ui-providers|UIProviders|framer-motion|lib\/motion|components\/ui\/(toast|modal|drawer|confirm)/);
    }
  });

  it("SHELL_LAYOUTS de next.config.mjs suma «(marketing)» y «(ayuda)/ayuda»", async () => {
    const { SHELL_LAYOUTS } = (await import("../../../next.config.mjs")) as unknown as { SHELL_LAYOUTS: string[] };
    expect(SHELL_LAYOUTS).toEqual(expect.arrayContaining(["(marketing)", "(ayuda)/ayuda"]));
  });
});
