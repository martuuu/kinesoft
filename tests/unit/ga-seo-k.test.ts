/**
 * [GA SEO-K · plan «GA» §5.7] Piezas del SEO: registro de rutas (`lib/marketing/routes.ts`), metadata
 * (`lib/seo/metadata.ts`), JSON-LD (`lib/seo/jsonld.ts`) e intención de búsqueda (`lib/seo/keywords.ts`).
 *
 * Qué cuida cada uno:
 *  - K1: el registro no tiene rutas repetidas, los slugs son los literales del §5.7, cada primer segmento está
 *    reservado (si no, un consultorio con ese slug taparía la página o al revés), las migas apuntan a rutas que
 *    existen y cada página tiene su intención de búsqueda propia (dos páginas con la misma = canibalización).
 *  - K2: la metadata sale con canónica ABSOLUTA del origen, el mismo URL en OG, y un título con la marca único por ruta.
 *  - K3: el JSON-LD es schema.org válido en forma (contexto, tipos), sin campos vacíos y sin valoraciones ni reseñas.
 *  - K4: las ofertas salen solo de planes con precio, con el precio exacto desde centavos.
 *  - K5: el JSON se escapa (`</script>` no cierra el bloque) y el copy de estos módulos pasa el guard de claims.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { BRAND_NAME } from "@/lib/brand";
import { RESERVED_SLUGS } from "@/lib/onboarding-logic";
import {
  MARKETING_ROUTES,
  MODULE_SLUGS,
  SEGMENT_SLUGS,
  breadcrumbTrail,
  findMarketingRoute,
  ga4Routes,
  isGa4Path,
  marketingRoute,
  moduleStaticParams,
  segmentStaticParams,
  sitemapEntries,
} from "@/lib/marketing/routes";
import { DEFAULT_OG_IMAGE, absoluteUrl, formatPageTitle, marketingPageMetadata, pageMetadata } from "@/lib/seo/metadata";
import {
  SCHEMA_CONTEXT,
  articleJsonLd,
  breadcrumbJsonLd,
  centsToSchemaPrice,
  faqPageJsonLd,
  itemListJsonLd,
  jsonLdHtml,
  organizationJsonLd,
  planOffers,
  softwareApplicationJsonLd,
  websiteJsonLd,
  type JsonLdNode,
} from "@/lib/seo/jsonld";
import { SEARCH_INTENTS, routesWithoutIntent } from "@/lib/seo/keywords";
import { faqItems } from "@/components/landing/faq";
import type { PublicPlan } from "@/lib/saas-plans-public";
import { findClaims } from "./public-claims.test";

const ORIGIN = "https://www.consultorio-online.com";
const SLUG_SHAPE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

describe("[GA-SEO-K1] registro de rutas: únicas, slugs del §5.7, reservadas, migas e intención", () => {
  it("paths únicos, con forma válida y sin barra final", () => {
    const paths = MARKETING_ROUTES.map((r) => r.path);
    expect(new Set(paths).size).toBe(paths.length);
    for (const p of paths) {
      expect(p === "/" || /^(\/[a-z0-9]+(?:-[a-z0-9]+)*)+$/.test(p), p).toBe(true);
    }
  });

  it("los slugs de módulos y segmentos son los literales del §5.7 y coinciden con el path", () => {
    expect([...MODULE_SLUGS]).toEqual([
      "agenda",
      "turnos-online",
      "historia-clinica",
      "planes-y-ejercicios",
      "cobros",
      "caja",
      "reportes",
      "portal-del-paciente",
    ]);
    expect([...SEGMENT_SLUGS]).toEqual(["profesionales-independientes", "consultorios", "clinicas", "kinesiologia", "osteopatia"]);
    for (const r of MARKETING_ROUTES.filter((x) => x.kind === "modulo" || x.kind === "segmento")) {
      expect(r.slug && SLUG_SHAPE.test(r.slug), r.path).toBe(true);
      expect(r.path.split("/").pop()).toBe(r.slug);
      expect(r.path.startsWith(r.kind === "modulo" ? "/funcionalidades/" : "/para/")).toBe(true);
    }
    expect(moduleStaticParams().map((p) => p.modulo)).toEqual([...MODULE_SLUGS]);
    expect(segmentStaticParams().map((p) => p.tipo)).toEqual([...SEGMENT_SLUGS]);
  });

  it("todo primer segmento está en RESERVED_SLUGS (la sede `/<slug>` no puede taparlo)", () => {
    const firsts = new Set(MARKETING_ROUTES.filter((r) => r.path !== "/").map((r) => r.path.split("/")[1]));
    for (const seg of firsts) expect(RESERVED_SLUGS.has(seg), seg).toBe(true);
  });

  it("padres registrados, migas que arrancan en la home y sin ciclos", () => {
    for (const r of MARKETING_ROUTES) {
      if (r.parent) expect(findMarketingRoute(r.parent), `${r.path} → ${r.parent}`).toBeDefined();
      const trail = breadcrumbTrail(r.path);
      expect(trail.at(-1)?.path).toBe(r.path);
      expect(trail[0].path).toBe("/");
    }
    expect(breadcrumbTrail("/funcionalidades/agenda").map((t) => t.path)).toEqual(["/", "/funcionalidades", "/funcionalidades/agenda"]);
    expect(breadcrumbTrail("/no-existe")).toEqual([]);
    expect(() => marketingRoute("/no-existe")).toThrow();
  });

  it("sitemap: solo indexables; noindex nunca entra", () => {
    const entries = sitemapEntries();
    const paths = entries.map((e) => e.path);
    expect(paths).toContain("/");
    for (const e of entries) {
      expect(findMarketingRoute(e.path)?.indexable).toBe(true);
      expect(e.priority).toBeGreaterThan(0);
      expect(e.priority).toBeLessThanOrEqual(1);
    }
    expect(paths).not.toContain("/onboarding");
    // [GA-SEO-1] Desde SEO-1 entran las páginas con contenido de WEB-2; las de bloques que todavía no existen (AYU, SIT),
    // no (revisor 4a, B7: el registro no promete una página que dice lo contrario).
    for (const p of ["/funcionalidades", "/funcionalidades/agenda", "/para/clinicas", "/precios", "/seguridad"]) {
      expect(paths, p).toContain(p);
    }
    expect(paths, "/ayuda").not.toContain("/ayuda");
    // GA SIT-WEB (corrida 6): `/consultorios` ya tiene página y es indexable en el registro; `app/sitemap.ts` la saca
    // con < 3 consultorios listados (Q-4), la misma regla del `noindex` de la página.
    expect(paths).toContain("/consultorios");
  });

  it("[GA-LOAD-ZF4-6] `indexable` del registro y el `robots` de la página coinciden en app/(marketing) y app/(ayuda)", () => {
    const ROOT = process.cwd();
    // Página de cada ruta registrada en esos dos grupos (los módulos y segmentos comparten su página dinámica).
    const pageOf = (path: string, kind: string): string | null => {
      const candidates =
        kind === "modulo"
          ? ["app/(marketing)/funcionalidades/[modulo]/page.tsx"]
          : kind === "segmento"
            ? ["app/(marketing)/para/[tipo]/page.tsx"]
            : [`app/(marketing)${path}/page.tsx`, `app/(ayuda)${path}/page.tsx`];
      return candidates.find((f) => existsSync(join(ROOT, f))) ?? null;
    };
    const covered = MARKETING_ROUTES.flatMap((r) => {
      const f = r.path === "/" ? null : pageOf(r.path, r.kind);
      return f ? [{ r, f }] : [];
    });
    // Sin falso verde: el cruce ve las 18 páginas de los dos grupos (índice, 8 módulos, 5 segmentos, precios,
    // seguridad, ayuda y consultorios).
    // GA WA2 LEGC-K: + `/condiciones`.
    expect(covered.length).toBe(1 + MODULE_SLUGS.length + SEGMENT_SLUGS.length + 5);
    for (const { r, f } of covered) {
      // Sin comentarios (las cabeceras cuentan la historia del `noindex`) y sin las líneas del 404 de las dinámicas
      // («Página no encontrada», `noindex` propio): son de otro slug.
      const src = readFileSync(join(ROOT, f), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .split("\n")
        .filter((l) => !l.includes("Página no encontrada"))
        .join("\n");
      const noindex = /robots:\s*\{\s*index:\s*false\b/.test(src);
      expect(r.indexable, `${r.path} (${f}) dice ${noindex ? "noindex" : "index"}`).toBe(!noindex);
      if (!r.indexable) expect(r.sitemap, r.path).toBeNull();
    }
    // Y toda página de esos grupos está en el registro (una nueva no se escapa del cruce).
    const files = new Set(covered.map((c) => c.f));
    const walk = (d: string): string[] =>
      readdirSync(join(ROOT, d), { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walk(`${d}/${e.name}`) : e.name === "page.tsx" ? [`${d}/${e.name}`] : []
      );
    for (const f of [...walk("app/(marketing)"), ...walk("app/(ayuda)")]) expect(files.has(f), f).toBe(true);
  });

  it("GA4: lista blanca exacta o por subárbol; la app, el login y los legales quedan afuera", () => {
    expect(ga4Routes().length).toBeGreaterThan(10);
    for (const ok of ["/", "/precios", "/funcionalidades/caja", "/para/osteopatia", "/ayuda", "/ayuda/agenda/primer-turno", "/signup", "/contacto"]) {
      expect(isGa4Path(ok), ok).toBe(true);
    }
    // [GA-GA4-MNT1] /onboarding salió de la lista blanca (decisión de Martin, 21-nov: solo el sitio público y el alta).
    for (const no of ["/agenda", "/pacientes/abc", "/portal", "/login", "/terminos", "/consultorios", "/ayudas", "/precios-x", "/mi-consultorio", "/onboarding"]) {
      expect(isGa4Path(no), no).toBe(false);
    }
  });

  it("cada ruta tiene intención de búsqueda propia: principal única y 3-5 relacionadas", () => {
    expect(routesWithoutIntent()).toEqual([]);
    const primaries = MARKETING_ROUTES.map((r) => SEARCH_INTENTS[r.path].primary.toLowerCase());
    expect(new Set(primaries).size).toBe(primaries.length);
    for (const r of MARKETING_ROUTES) {
      const k = SEARCH_INTENTS[r.path];
      expect(k.related.length, r.path).toBeGreaterThanOrEqual(3);
      expect(k.related.length, r.path).toBeLessThanOrEqual(5);
      // Sin cifras ni promesas: ni números ni superlativos.
      for (const t of [k.primary, ...k.related]) expect(/\d|el mejor|la mejor|gratis para siempre/i.test(t), t).toBe(false);
    }
  });
});

describe("[GA-SEO-K2] metadata: canónica absoluta, OG coherente y título único con la marca", () => {
  const all = MARKETING_ROUTES.map((r) => ({ r, m: marketingPageMetadata(r.path, {}, ORIGIN) }));

  it("canónica absoluta del origen, igual a og:url, y metadataBase", () => {
    for (const { r, m } of all) {
      const canonical = m.alternates?.canonical;
      expect(typeof canonical).toBe("string");
      expect(canonical).toBe(r.path === "/" ? `${ORIGIN}/` : `${ORIGIN}${r.path}`);
      expect((m.openGraph as { url?: string }).url).toBe(canonical);
      expect(String(m.metadataBase)).toBe(`${ORIGIN}/`);
    }
  });

  it("títulos únicos, con la marca una vez y ≤ 65 caracteres; descripciones únicas de 50-160", () => {
    const titles = all.map(({ m }) => (m.title as { absolute: string }).absolute);
    expect(new Set(titles).size).toBe(titles.length);
    for (const t of titles) {
      expect(t.split(BRAND_NAME).length - 1, t).toBe(1);
      expect(t.length, t).toBeLessThanOrEqual(65);
    }
    const descs = all.map(({ m }) => String(m.description));
    expect(new Set(descs).size).toBe(descs.length);
    for (const d of descs) {
      expect(d.length, d).toBeGreaterThanOrEqual(50);
      expect(d.length, d).toBeLessThanOrEqual(160);
    }
    expect(formatPageTitle("precios")).toBe(`Precios · ${BRAND_NAME}`);
    expect(marketingPageMetadata("/", {}, ORIGIN).title).toEqual({ absolute: `${BRAND_NAME}: sistema de turnos para tu consultorio` });
  });

  it("OG y Twitter llevan el mismo título; noindex → robots index false", () => {
    for (const { r, m } of all) {
      const title = (m.title as { absolute: string }).absolute;
      expect((m.openGraph as { title?: string }).title).toBe(title);
      expect((m.twitter as { title?: string }).title).toBe(title);
      if (r.indexable) expect(m.robots).toBeUndefined();
      else expect(m.robots).toEqual({ index: false, follow: true });
    }
  });

  it("imagen: default del root absoluta; `segment-file` no pisa el opengraph-image del segmento", () => {
    const def = pageMetadata({ path: "/precios", title: "Precios", description: "x".repeat(60) }, ORIGIN);
    const imgs = (def.openGraph as { images?: { url: string }[] }).images;
    expect(imgs?.[0].url).toBe(`${ORIGIN}${DEFAULT_OG_IMAGE.src}`);
    const seg = pageMetadata({ path: "/", title: "x", description: "y", ogImage: "segment-file" }, ORIGIN);
    expect((seg.openGraph as Record<string, unknown>).images).toBeUndefined();
    expect((seg.twitter as Record<string, unknown>).images).toBeUndefined();
  });

  it("el origen ignora el path de la variable y un path inválido tira", () => {
    expect(absoluteUrl("/precios", "https://www.consultorio-online.com/algo/")).toBe(`${ORIGIN}/precios`);
    for (const bad of ["precios", "/precios/", "/precios?x=1", "/precios#a"]) {
      expect(() => pageMetadata({ path: bad, title: "t", description: "d" }, ORIGIN), bad).toThrow();
    }
  });
});

const RATING_KEYS = /^(aggregateRating|rating|ratingValue|ratingCount|bestRating|worstRating|review|reviews|reviewCount|reviewRating)$/i;

/** Recorre el JSON y junta problemas: vacíos y claves de valoración. */
function problems(v: unknown, at = "$"): string[] {
  if (v === null || v === undefined) return [`${at}: vacío`];
  if (typeof v === "string") return v.trim() === "" ? [`${at}: string vacío`] : [];
  if (Array.isArray(v)) return v.length === 0 ? [`${at}: array vacío`] : v.flatMap((x, i) => problems(x, `${at}[${i}]`));
  if (typeof v === "object") {
    const entries = Object.entries(v as Record<string, unknown>);
    if (entries.length === 0) return [`${at}: objeto vacío`];
    return entries.flatMap(([k, x]) => [
      // Por nombre exacto: `/rating/i` pelado agarra `operatingSystem`.
      ...(RATING_KEYS.test(k) ? [`${at}.${k}: valoración`] : []),
      ...problems(x, `${at}.${k}`),
    ]);
  }
  return [];
}

const plan = (p: Partial<PublicPlan> & Pick<PublicPlan, "plan" | "label" | "priceCents">): PublicPlan => ({
  priceLabel: "",
  period: p.priceCents === null ? null : "mes",
  limits: { maxUsers: 1, maxProfessionals: 1, maxStaff: 0 },
  limitsLabel: "",
  trialDays: 14,
  features: [],
  cta: "signup",
  order: 0,
  ...p,
});

const PLANS: PublicPlan[] = [
  plan({ plan: "INDIVIDUAL", label: "Individual", priceCents: 1_234_567 }),
  plan({ plan: "CONSULTORIO", label: "Consultorio", priceCents: null }),
  plan({ plan: "CLINICA", label: "Clínica", priceCents: 9_000_000 }),
  plan({ plan: "LIBRE", label: "Libre", priceCents: null, cta: "contact" }),
];

describe("[GA-SEO-K3] JSON-LD: schema.org, sin vacíos y sin valoraciones", () => {
  const faq = faqItems({ trialDays: 14, billingMode: "manual" });
  const nodes: [string, JsonLdNode | null][] = [
    ["Organization", organizationJsonLd({ origin: ORIGIN, email: null, sameAs: [] })],
    ["WebSite", websiteJsonLd({ origin: ORIGIN })],
    ["SoftwareApplication", softwareApplicationJsonLd({ origin: ORIGIN, plans: PLANS, description: "Gestión para consultorios" })],
    ["FAQPage", faqPageJsonLd(faq)],
    ["BreadcrumbList", breadcrumbJsonLd(breadcrumbTrail("/funcionalidades/agenda"), ORIGIN)],
    ["TechArticle", articleJsonLd({ origin: ORIGIN, path: "/ayuda/agenda/primer-turno", headline: "Tu primer turno", datePublished: "2026-11-19" })],
    ["ItemList", itemListJsonLd([{ name: "Kine Sur", path: "/kine-sur" }, { name: " ", path: "/x" }], ORIGIN, "Consultorios")],
  ];

  it.each(nodes)("%s: contexto, tipo y sin campos vacíos ni valoraciones", (type, n) => {
    expect(n).not.toBeNull();
    expect(n!["@context"]).toBe(SCHEMA_CONTEXT);
    expect(n!["@type"]).toBe(type);
    expect(problems(n)).toEqual([]);
    expect(JSON.stringify(n)).not.toMatch(/aggregateRating|"review"/);
  });

  it("FAQ con todas las preguntas de faqItems; breadcrumb con posiciones y URLs absolutas", () => {
    const f = faqPageJsonLd(faq)!;
    expect((f.mainEntity as unknown[]).length).toBe(faq.length);
    const b = breadcrumbJsonLd(breadcrumbTrail("/funcionalidades/agenda"), ORIGIN)!;
    expect(b.itemListElement).toEqual([
      { "@type": "ListItem", position: 1, name: "Inicio", item: `${ORIGIN}/` },
      { "@type": "ListItem", position: 2, name: "Funcionalidades", item: `${ORIGIN}/funcionalidades` },
      { "@type": "ListItem", position: 3, name: "Agenda", item: `${ORIGIN}/funcionalidades/agenda` },
    ]);
    const list = itemListJsonLd([{ name: "Kine Sur", path: "/kine-sur" }, { name: " ", path: "/x" }], ORIGIN)!;
    expect(list.numberOfItems).toBe(1);
  });

  it("sin contenido devuelven null; Organization sin email ni redes no deja claves colgando", () => {
    expect(faqPageJsonLd([])).toBeNull();
    expect(faqPageJsonLd([{ q: " ", a: "x" }])).toBeNull();
    expect(breadcrumbJsonLd([{ name: "Inicio", path: "/" }], ORIGIN)).toBeNull();
    expect(itemListJsonLd([], ORIGIN)).toBeNull();
    const org = organizationJsonLd({ origin: ORIGIN });
    expect(org).not.toHaveProperty("contactPoint");
    expect(org).not.toHaveProperty("sameAs");
    expect(organizationJsonLd({ origin: ORIGIN, email: "hola@example.com" }).contactPoint).toMatchObject({ email: "hola@example.com" });
  });

  it("@graph: un solo @context para varios nodos; un nodo solo va pelado; ninguno → vacío", () => {
    const html = jsonLdHtml(organizationJsonLd({ origin: ORIGIN }), websiteJsonLd({ origin: ORIGIN }), null);
    const parsed = JSON.parse(html) as { "@context": string; "@graph": Record<string, unknown>[] };
    expect(parsed["@context"]).toBe(SCHEMA_CONTEXT);
    expect(parsed["@graph"].map((g) => g["@type"])).toEqual(["Organization", "WebSite"]);
    for (const g of parsed["@graph"]) expect(g).not.toHaveProperty("@context");
    expect(JSON.parse(jsonLdHtml(websiteJsonLd({ origin: ORIGIN })))["@type"]).toBe("WebSite");
    expect(jsonLdHtml(null, undefined)).toBe("");
  });
});

describe("[GA-SEO-K4] ofertas: solo planes con precio, precio exacto desde centavos", () => {
  it("una Offer por plan con precio, en ARS y mensual", () => {
    const offers = planOffers(PLANS, ORIGIN);
    expect(offers.map((o) => o.name)).toEqual(["Plan Individual", "Plan Clínica"]);
    expect(offers[0]).toMatchObject({ "@type": "Offer", price: "12345.67", priceCurrency: "ARS", url: `${ORIGIN}/precios` });
    expect(offers[1].price).toBe("90000.00");
  });

  it("sin ningún precio cargado (PL-D19 «Consultá») no hay `offers`", () => {
    const none = PLANS.map((p) => ({ ...p, priceCents: null, period: null }));
    const sw = softwareApplicationJsonLd({ origin: ORIGIN, plans: none, description: "Gestión" });
    expect(sw).not.toHaveProperty("offers");
    expect(softwareApplicationJsonLd({ origin: ORIGIN, plans: [], description: "Gestión" })).not.toHaveProperty("offers");
  });

  it("centavos → precio de schema.org sin flotantes", () => {
    expect(centsToSchemaPrice(0)).toBe("0.00");
    expect(centsToSchemaPrice(5)).toBe("0.05");
    expect(centsToSchemaPrice(100)).toBe("1.00");
    expect(centsToSchemaPrice(4_590_010)).toBe("45900.10");
    expect(() => centsToSchemaPrice(1.5)).toThrow();
    expect(() => centsToSchemaPrice(-1)).toThrow();
  });
});

describe("[GA-SEO-K5] escapado del JSON y guard de claims sobre el copy de SEO", () => {
  it("`</script>` y compañía no cierran el bloque y el JSON vuelve igual", () => {
    const evil = { q: "</script><script>alert(1)</script>", a: "a & b \u2028 <b>c</b>" };
    const html = jsonLdHtml(faqPageJsonLd([evil]));
    expect(html).not.toMatch(/<\/?script/i);
    expect(html).not.toMatch(/[<>&\u2028\u2029]/);
    const back = JSON.parse(html) as { mainEntity: { name: string; acceptedAnswer: { text: string } }[] };
    expect(back.mainEntity[0].name).toBe(evil.q);
    expect(back.mainEntity[0].acceptedAnswer.text).toBe(evil.a);
  });

  it("los títulos, descripciones y términos no tienen claims prohibidos", () => {
    const files = ["lib/marketing/routes.ts", "lib/seo/keywords.ts", "lib/seo/metadata.ts", "lib/seo/jsonld.ts"];
    const hits = files.flatMap((f) => findClaims(f, readFileSync(join(process.cwd(), f), "utf8")));
    expect(hits).toEqual([]);
  });
});
