/**
 * [GA-WEB2-HOME1..12] La home (`app/page.tsx` real, render sin jsdom), plan «GA» §5.2, sesión WEB-2 «Home». Reemplaza
 * a los tests de la landing B de VX2-c1; conserva los contratos que siguen vigentes (C-VX-L, D-VX17, C-F7) y fija los
 * de la home nueva.
 *
 * Por qué: la home es la página más visitada del sitio y casi todo lo que puede romperse no se ve en una captura:
 *   - que siga siendo estática con ISR y siga indexable (las demás páginas del sitio todavía llevan `noindex`) ([HOME1]);
 *   - el titular que eligió Martin, un solo `<h1>` y el orden de la narrativa ([HOME2], [HOME3]);
 *   - que los CTAs lleven a donde dicen y con los atributos de la taxonomía cerrada de GA4 ([HOME4], [HOME5]);
 *   - que el formulario de contacto reciba el instante del render (sin él, el anti-bot descarta el lead) ([HOME6]);
 *   - que las preguntas que se ven sean las mismas que lee Google en el JSON-LD ([HOME7], [HOME8]);
 *   - que GA4 no emita nada sin id ([HOME9]);
 *   - que la home no repita párrafos de otras URLs (§5.7) ni prometa lo que el sitio todavía no puede ([HOME10]);
 *   - que roles y módulos funcionen sin JavaScript y las escenas sean adorno para el lector de pantalla ([HOME11]);
 *   - que el CSS y los archivos propios cumplan los contratos de las superficies públicas ([HOME12]).
 * Los flags del deploy (HD-18) van en `hd18-landing-polish.test.tsx`; precios y oferta, en `landing-pricing.test.tsx`.
 *
 * Se mockea solo lo que no es de esta página: la base (el catálogo sale de `toPublicPlans`, la función real, sobre
 * filas con precio), `next/cache`, la ruta actual, la server action del formulario y los dos hooks de `react-dom` que
 * el 18 estable de node_modules no trae (en la app los da el canary de Next). Todo lo demás es el markup real.
 * La comparación visual contra el diseño aprobado (LAB-4) se hizo aparte con Playwright; está en el informe.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

type DbRow = Record<string, unknown>;
const db = vi.hoisted(() => ({ rows: [] as DbRow[] }));

vi.mock("@/lib/db", () => ({ prismaService: { saasPlanConfig: { findMany: async () => db.rows } } }));
vi.mock("next/cache", () => ({ unstable_cache: (fn: unknown) => fn }));
vi.mock("next/navigation", async (orig) => ({
  ...(await orig<typeof import("next/navigation")>()),
  usePathname: () => "/",
}));
vi.mock("react-dom", async (orig) => ({
  ...(await orig<typeof import("react-dom")>()),
  useFormState: () => [null, "/"],
  useFormStatus: () => ({ pending: false, data: null, method: null, action: null }),
}));
vi.mock("@/lib/leads", () => ({ submitLeadForm: vi.fn() }));
// GA WA2 · ZF3: la home difiere el formulario con `next/dynamic` (`contact-form-lazy.tsx`; en el SSR de prod sale el mismo
// marcado). `renderToStaticMarkup` no espera un chunk diferido (pintaba el fallback según el orden de los tests): acá el
// envoltorio es el `ContactForm` real, directo. El diferido lo custodia `[GA-WA2-ZF3-5]`.
vi.mock("@/components/landing/contact-form-lazy", async () => ({
  LazyContactForm: (await import("@/components/landing/contact-form")).ContactForm,
}));

import HomePage, * as page from "@/app/page";
import { faqItems } from "@/components/landing/faq";
import { HOME_HERO, homeModules, homeParagraphs } from "@/components/marketing/home/content";
import { securityParagraphs } from "@/components/marketing/security/content";
import { SIGNUP_CTA } from "@/components/marketing/site-header";
import { GA_CTAS, GA_FAQ_ATTR, GA_TOKEN_RE } from "@/lib/analytics/events";
import { GA_BANNER_ID } from "@/lib/analytics/inline-script";
import { BRAND_NAME } from "@/lib/brand";
import { ALL_FEATURE_FLAGS, NO_FEATURE_FLAGS, moduloViews } from "@/lib/marketing/modulos";
import { MODULE_SLUGS, marketingRoute, modulePath } from "@/lib/marketing/routes";
import { allSegmentContent, segmentParagraphs } from "@/lib/marketing/segmentos";
import { PLAN_DEFAULTS, SAAS_PLANS } from "@/lib/saas-plans-logic";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const HOME_DIR = "components/marketing/home";
const HOME_FILES = readdirSync(join(ROOT, HOME_DIR)).map((f) => `${HOME_DIR}/${f}`);

const PRICES: Record<string, number | null> = { INDIVIDUAL: 2_990_000, CONSULTORIO: 7_990_000, CLINICA: 13_990_000, LIBRE: null };
const dbRows = (priced: boolean): DbRow[] =>
  SAAS_PLANS.map((plan) => {
    const d = PLAN_DEFAULTS[plan];
    return {
      plan,
      label: d.label,
      priceCents: priced ? PRICES[plan] : null,
      maxUsers: d.limits.maxUsers,
      maxProfessionals: d.limits.maxProfessionals,
      maxStaff: d.limits.maxStaff,
      trialDays: d.trialDays,
      isPublic: d.isPublic,
      sortOrder: d.sortOrder,
    };
  });

const render = async (): Promise<string> => renderToStaticMarkup(await HomePage());
const count = (html: string, re: RegExp) => (html.match(re) ?? []).length;
/** Texto visible aproximado: sin etiquetas, sin el JSON-LD. */
const text = (html: string) =>
  html
    .replace(/<script[\s\S]*?<\/script>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");
/** Los `<a>` como mapas de atributos (el orden de los atributos lo decide React: no se afirma sobre él). */
const anchors = (html: string): Record<string, string>[] =>
  [...html.matchAll(/<a\s([^>]*)>/g)].map((m) => Object.fromEntries([...m[1].matchAll(/([a-zA-Z:-]+)="([^"]*)"/g)].map((a) => [a[1], a[2]])));
const jsonLd = (html: string): { "@graph": Record<string, unknown>[] } =>
  JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1] ?? "{}");
const norm = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

const ENV_KEYS = ["SAAS_BILLING_MODE", "SAAS_BILLING_TRANSFER_INFO", "MP_CONNECT_MODE", "NEXT_PUBLIC_GA_ID"] as const;
const prev: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const k of ENV_KEYS) {
    prev[k] = process.env[k];
    delete process.env[k];
  }
  db.rows = dbRows(true);
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (prev[k] === undefined) delete process.env[k];
    else process.env[k] = prev[k];
  }
});

describe("[GA-WEB2-HOME1] ruta: estática con ISR, indexable y con la metadata del registro", () => {
  it("[GA-WEB2-HOME1] ISR de 1 h + force-static (C-VX-L, DIR-Z)", () => {
    expect(page.revalidate).toBe(3600);
    expect(page.dynamic).toBe("force-static");
  });

  it("[GA-WEB2-HOME1] sigue indexable: sin `robots`, a diferencia de las páginas de (marketing)", () => {
    expect(page.metadata.robots).toBeUndefined();
    expect(marketingRoute("/").indexable).toBe(true);
    // El literal que `[GA-LOAD-ZF4-6]` busca en las páginas con noindex no está en el archivo.
    expect(read("app/page.tsx").replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(/robots:\s*\{/);
  });

  it("[GA-WEB2-HOME1] título con la marca adelante, canónica absoluta, OG y la imagen del segmento", () => {
    const m = page.metadata;
    const title = (m.title as { absolute: string }).absolute;
    expect(title).toBe(`${BRAND_NAME}: ${marketingRoute("/").title}`);
    expect(m.description).toBe(marketingRoute("/").description);
    expect(m.metadataBase).toBeInstanceOf(URL);
    expect(String(m.alternates?.canonical)).toMatch(/^https?:\/\/[^/]+\/$/);
    expect(m.openGraph?.siteName).toBe(BRAND_NAME);
    expect(m.openGraph?.title).toBe(title);
    // `app/opengraph-image.tsx` es la imagen de este segmento: si la metadata trajera `images`, Next no la usaría.
    expect((m.openGraph as { images?: unknown }).images).toBeUndefined();
    expect(existsSync(join(ROOT, "app/opengraph-image.tsx"))).toBe(true);
  });
});

describe("[GA-WEB2-HOME2] titular, landmarks y un solo <h1>", () => {
  it("[GA-WEB2-HOME2] el <h1> es el titular 1 de Martin, completo y sobre el fondo Sky", async () => {
    const html = await render();
    expect(count(html, /<h1[\s>]/g)).toBe(1);
    const h1 = html.match(/<h1[\s\S]*?<\/h1>/)?.[0] ?? "";
    // Los renglones van separados por un espacio real: el lector y quien copia leen la frase entera.
    expect(text(h1).trim()).toBe("Toda la gestión de tu consultorio, en un solo lugar");
    expect(HOME_HERO.headline.join(" ")).toBe("Toda la gestión de tu consultorio, en un solo lugar");
    // El punto final es el del logo, de adorno.
    expect(h1).toMatch(/<i class="[^"]*_fin_[^"]*" aria-hidden="true">/);
    const hero = html.match(/<section[^>]*aria-labelledby="home-titulo"[^>]*>/)?.[0] ?? "";
    expect(hero).toMatch(/class="[^"]*_sky_/);
    expect(hero).toMatch(/class="[^"]*_hero_/);
  });

  it("[GA-WEB2-HOME2] skip link primero, <main id=main>, encabezado y pie del shell", async () => {
    const html = await render();
    expect(html).toMatch(/^<div[^>]*><a class="k-skip-link" href="#main">Saltar al contenido<\/a>/);
    expect(html).toMatch(/<main id="main"/);
    expect(html).toMatch(/<header[\s>]/);
    expect(html).toMatch(/<footer[\s>]/);
    expect(html).toContain(`© 2026 ${BRAND_NAME}`);
  });

  it("[GA-WEB2-HOME2] toda sección con nombre apunta a un título que existe, sin ids repetidos", async () => {
    const html = await render();
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
    expect(ids.length).toBe(new Set(ids).size);
    // WEB-HOME-R: los paneles de «Un día» son `<article>` adentro de su `<section>` (la tira del prototipo).
    const labelled = [...html.matchAll(/<(?:section|article)[^>]*aria-labelledby="([^"]+)"/g)].map((m) => m[1]);
    expect(labelled.length).toBeGreaterThanOrEqual(14);
    for (const id of labelled) expect(ids, id).toContain(id);
  });
});

describe("[GA-WEB2-HOME3] la narrativa del plan §5.2, en orden", () => {
  it("[GA-WEB2-HOME3] hero → un día → roles → módulos → importar → oferta → seguridad → precios → pasos → preguntas → contacto → cierre", async () => {
    const html = await render();
    const marks = [
      'aria-labelledby="home-titulo"',
      'aria-label="En pocas palabras"',
      'id="dia"',
      'data-panel="reserva"',
      'data-panel="aviso"',
      'data-panel="llegada"',
      'data-panel="cobro"',
      'id="roles"',
      'id="modulos"',
      'id="importar"',
      'id="oferta"',
      'id="seguridad"',
      'id="precios"',
      'id="empezar"',
      'id="preguntas"',
      'id="contacto"',
      'aria-labelledby="cierre-titulo"',
    ];
    const at = marks.map((m) => html.indexOf(m));
    for (const [i, pos] of at.entries()) expect(pos, marks[i]).toBeGreaterThan(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  it("[GA-WEB2-HOME3] ritmo de fondos: un solo bloque lima (la oferta) y el cierre sobre Sky con Bruma", async () => {
    const html = await render();
    const limas = html.match(/<section[^>]*class="[^"]*_lima_[^"]*"[^>]*>/g) ?? [];
    expect(limas).toHaveLength(1);
    expect(limas[0]).toContain('id="oferta"');
    const tone = (mark: string) => html.match(new RegExp(`<(?:section|article)[^>]*${mark}[^>]*>`))?.[0] ?? "";
    // WEB-HOME-R: «Un día» es una sola sección (fondo Navy propio) y la portada es su primer panel, Navy.
    expect(tone('id="dia"')).toMatch(/_day_/);
    expect(html.slice(html.indexOf('id="dia"'), html.indexOf('data-panel="reserva"'))).toMatch(/_pnIntro_[^"]*_navy_|_navy_[^"]*_pnIntro_/);
    expect(tone('data-panel="reserva"')).toMatch(/_claro_/);
    expect(tone('data-panel="aviso"')).toMatch(/_sky_/);
    expect(tone('data-panel="llegada"')).toMatch(/_app_/);
    expect(tone('data-panel="cobro"')).toMatch(/_navy_/);
    expect(tone('id="roles"')).toMatch(/_claro_/);
    expect(tone('id="modulos"')).toMatch(/_navy_/);
    expect(tone('id="seguridad"')).toMatch(/_navy_/);
    expect(tone('id="empezar"')).toMatch(/_sky_/);
    expect(tone('id="preguntas"')).toMatch(/_app_/);
    const cierre = html.slice(html.indexOf('aria-labelledby="cierre-titulo"'));
    expect(cierre).toMatch(/_bruma_/);
    expect(cierre).toMatch(/_grain_/);
  });

  it("[GA-WEB2-HOME3] «Un día» son cuatro paneles con su par de escenas en un mismo reloj", async () => {
    const html = await render();
    const pairs = [...html.matchAll(/<div([^>]*)data-pair="([a-z]+)"([^>]*)>/g)];
    expect(pairs.map((p) => p[2])).toEqual(["reserva", "aviso", "llegada", "cobro"]);
    // El contenedor lleva `data-play` (lo mira la isla) y sus escenas van en `run="off"`: heredan su `--p`.
    for (const p of pairs) expect(p[1] + p[3]).toContain('data-play=""');
    const cobro = html.slice(html.indexOf('data-pair="cobro"'), html.indexOf('id="roles"'));
    expect(cobro).toMatch(/data-scene="cobro" data-run="off"/);
    expect(cobro).toMatch(/data-scene="caja" data-run="off"/);
  });
});

describe("[GA-WEB2-HOME4] CTAs y GA4 (taxonomía cerrada)", () => {
  it("[GA-WEB2-HOME4] «Creá tu cuenta» → /signup como `probar_gratis`, en el hero, la oferta y el cierre", async () => {
    const as = anchors(await render()).filter((a) => a["data-ga-cta"] === "probar_gratis");
    for (const a of as) {
      expect(a.href).toBe(SIGNUP_CTA.href);
      expect(a["data-ga-event"]).toBe("cta_click");
    }
    const where = as.map((a) => a["data-ga-location"]);
    for (const loc of ["hero", "home_oferta", "cierre"]) expect(where, loc).toContain(loc);
  });

  it("[GA-WEB2-HOME4] «Ver precios» → /precios como `ver_precios`", async () => {
    const as = anchors(await render()).filter((a) => a["data-ga-cta"] === "ver_precios");
    expect(as.length).toBeGreaterThanOrEqual(3);
    for (const a of as) expect(a.href).toBe("/precios");
    expect(as.map((a) => a["data-ga-location"])).toContain("hero");
  });

  it("[GA-WEB2-HOME4] todo `data-ga-cta` es de la lista y toda ubicación es un token (`data-ga-location`)", async () => {
    const html = await render();
    const as = anchors(html).filter((a) => a["data-ga-event"]);
    expect(as.length).toBeGreaterThan(15);
    for (const a of as) {
      if (a["data-ga-cta"]) expect(GA_CTAS as readonly string[], a["data-ga-cta"]).toContain(a["data-ga-cta"]);
      expect(a["data-ga-location"], JSON.stringify(a)).toMatch(GA_TOKEN_RE);
    }
    // El atributo de ubicación es `data-ga-location` (`gaParamAttr`): el nombre corto no existe.
    expect(html).not.toMatch(/data-ga-loc=/);
  });

  it("[GA-WEB2-HOME4] un CTA es un solo <a>, sin <button> adentro", async () => {
    const html = await render();
    expect(html).not.toMatch(/<a[^>]*>(?:(?!<\/a>).)*<button/s);
    expect(html).toMatch(/<a[^>]*href="\/login"[^>]*>/);
  });
});

describe("[GA-WEB2-HOME5] módulos: los ocho, enlazados a su página", () => {
  it("[GA-WEB2-HOME5] un link por módulo a /funcionalidades/<m> con `feature_view` y su `data-ga-feature`", async () => {
    const html = await render();
    const mod = html.slice(html.indexOf('id="modulos"'), html.indexOf('id="importar"'));
    const as = anchors(mod).filter((a) => a["data-ga-event"] === "feature_view");
    expect(as.map((a) => a["data-ga-feature"])).toEqual([...MODULE_SLUGS]);
    for (const a of as) {
      expect(a.href).toBe(modulePath(a["data-ga-feature"] as (typeof MODULE_SLUGS)[number]));
      expect(a["data-ga-location"]).toBe("home_modulos");
    }
    expect(anchors(mod).map((a) => a.href)).toContain("/funcionalidades");
  });

  it("[GA-WEB2-HOME5] el nombre de cada módulo es el del registro de rutas; el resumen es propio de la home", async () => {
    const html = await render();
    const views = moduloViews(NO_FEATURE_FLAGS);
    for (const v of views) expect(html, v.name).toMatch(new RegExp(`<h3 class="[^"]*_mdName_[^"]*">${v.name}</h3>`));
    for (const flags of [NO_FEATURE_FLAGS, ALL_FEATURE_FLAGS]) {
      const home = homeModules(flags);
      expect(home.map((m) => m.slug)).toEqual([...MODULE_SLUGS]);
      const cards = new Map(moduloViews(flags).map((v) => [v.slug, v]));
      for (const m of home) {
        expect(m.text, m.slug).not.toBe(cards.get(m.slug)!.card.text);
        expect(m.text, m.slug).not.toBe(cards.get(m.slug)!.lead);
      }
    }
  });
});

describe("[GA-WEB2-HOME6] contacto (C-VX-L): el formulario recibe el instante del render", () => {
  it("[GA-WEB2-HOME6] `startedAt` oculto con el `Date.now()` del render, y el honeypot", async () => {
    const before = Date.now();
    const html = await render();
    const startedAt = Number(html.match(/<input type="hidden" name="startedAt" value="(\d+)"\/>/)?.[1]);
    expect(startedAt).toBeGreaterThanOrEqual(before);
    expect(startedAt).toBeLessThanOrEqual(Date.now());
    expect(html).toMatch(/<section id="contacto" aria-labelledby="contacto-title"/);
    expect(html).toMatch(/name="website"[^>]*tabindex="-1"/);
  });

  it("[GA-WEB2-HOME6] «Escribinos» de las preguntas lleva al formulario de la misma página", async () => {
    const html = await render();
    const faq = html.slice(html.indexOf('id="preguntas"'), html.indexOf('id="contacto"'));
    const a = anchors(faq).find((x) => x["data-ga-cta"] === "contacto");
    expect(a?.href).toBe("#contacto");
    expect(anchors(faq).map((x) => x.href)).toContain("/ayuda");
  });
});

describe("[GA-WEB2-HOME7] preguntas: `faqItems()` es la única fuente", () => {
  const visible = (html: string) => {
    const faq = html.slice(html.indexOf('id="preguntas"'), html.indexOf('id="contacto"'));
    return [...faq.matchAll(/<details([^>]*)><summary>([\s\S]*?)<i aria-hidden="true">[\s\S]*?<\/summary><p>([\s\S]*?)<\/p><\/details>/g)].map((m) => ({
      attrs: m[1],
      q: m[2],
      a: m[3],
    }));
  };

  it("[GA-WEB2-HOME7] se ven las mismas preguntas y respuestas, en el mismo orden", async () => {
    const items = faqItems({ trialDays: null, billingMode: "off" });
    const seen = visible(await render());
    expect(seen.map((d) => d.q)).toEqual(items.map((i) => i.q));
    expect(seen.map((d) => d.a)).toEqual(items.map((i) => i.a));
    expect(items.map((i) => i.q)).toContain("¿Puedo traer mis pacientes de otro sistema?");
  });

  it("[GA-WEB2-HOME7] la primera abre desplegada y SIN `data-ga-faq`; las demás llevan su id (token) y su ubicación", async () => {
    const items = faqItems({ trialDays: null, billingMode: "off" });
    const seen = visible(await render());
    expect(seen[0].attrs).toContain("open");
    expect(seen[0].attrs).not.toContain(GA_FAQ_ATTR);
    seen.slice(1).forEach((d, i) => {
      expect(d.attrs).not.toContain("open");
      expect(d.attrs).toContain(`${GA_FAQ_ATTR}="${items[i + 1].id}"`);
      expect(d.attrs).toContain('data-ga-location="home_preguntas"');
    });
    const ids = items.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of faqItems({ trialDays: 14, billingMode: "mp" }).map((i) => i.id)) expect(id).toMatch(GA_TOKEN_RE);
  });

  it("[GA-WEB2-HOME7] «¿Cómo pago?» solo con SAAS_BILLING_MODE distinto de off, y sigue al modo (D-VX17, MPS-4a, ZF3)", async () => {
    expect(await render()).not.toContain("¿Cómo pago?");
    process.env.SAAS_BILLING_MODE = "off";
    expect(await render()).not.toContain("¿Cómo pago?");
    process.env.SAAS_BILLING_MODE = "manual";
    const manual = await render();
    expect(manual).toContain("¿Cómo pago?");
    expect(manual).toContain("desde la pestaña Facturación de la Configuración"); // CF5-X: sin separador
    expect(manual).not.toMatch(/débito automático/i);
    process.env.SAAS_BILLING_MODE = "mp";
    process.env.SAAS_BILLING_TRANSFER_INFO = "Alias kinesoft.pagos";
    const mp = await render();
    expect(mp).toContain("débito automático o Mercado Pago cada mes, o transferencia informando el comprobante.");
    expect(mp).not.toContain("Con un pago manual");
    // Sin datos para transferir no se promete la transferencia, y el alias nunca se imprime en una página pública.
    expect(mp).not.toContain("kinesoft.pagos");
    delete process.env.SAAS_BILLING_TRANSFER_INFO;
    const noTransfer = await render();
    expect(noTransfer).toContain("débito automático o Mercado Pago cada mes.");
    expect(noTransfer).not.toContain("o transferencia");
  });

  it("[GA-WEB2-HOME7] la respuesta de la reserva no nombra Mercado Pago (la FAQ no recibe el flag del turnero)", () => {
    const reserva = faqItems({ trialDays: null, billingMode: "manual" }).find((i) => i.id === "reservar-turno");
    expect(reserva?.a).toBe("Desde el link de tu consultorio: eligen profesional, servicio y horario.");
    for (const i of faqItems({ trialDays: null, billingMode: "manual" })) expect(i.a).not.toMatch(/mercado\s*pago/i);
  });
});

describe("[GA-WEB2-HOME8] JSON-LD: Organization + WebSite + SoftwareApplication + FAQPage", () => {
  it("[GA-WEB2-HOME8] un solo bloque con los cuatro nodos; el FAQPage trae las preguntas que se ven", async () => {
    process.env.SAAS_BILLING_MODE = "manual";
    const html = await render();
    expect(count(html, /<script type="application\/ld\+json">/g)).toBe(1);
    const graph = jsonLd(html)["@graph"];
    expect(graph.map((n) => n["@type"])).toEqual(["Organization", "WebSite", "SoftwareApplication", "FAQPage"]);
    const faq = graph[3].mainEntity as { name: string; acceptedAnswer: { text: string } }[];
    const items = faqItems({ trialDays: null, billingMode: "manual" });
    expect(faq.map((q) => q.name)).toEqual(items.map((i) => i.q));
    expect(faq.map((q) => q.acceptedAnswer.text)).toEqual(items.map((i) => i.a));
    for (const q of items) expect(html).toContain(`<summary>${q.q}`);
  });

  it("[GA-WEB2-HOME8] ofertas desde el catálogo: una por plan con precio; sin precios, sin ofertas", async () => {
    const offers = (jsonLd(await render())["@graph"][2].offers ?? []) as { name: string; price: string; url: string }[];
    expect(offers.map((o) => o.price)).toEqual(["29900.00", "79900.00", "139900.00"]);
    for (const o of offers) expect(o.url).toMatch(/\/precios$/);
    db.rows = dbRows(false);
    expect(jsonLd(await render())["@graph"][2].offers).toBeUndefined();
    db.rows = [];
    expect(jsonLd(await render())["@graph"].map((n) => n["@type"])).toContain("SoftwareApplication");
  });

  it("[GA-WEB2-HOME8] sin valoraciones inventadas y sin el email de soporte (el contacto público es /contacto)", async () => {
    const raw = (await render()).match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1] ?? "";
    expect(raw).not.toMatch(/aggregateRating|"review"|ratingValue/);
    expect(raw).not.toMatch(/"email"|contactPoint|mailto:/);
  });
});

describe("[GA-WEB2-HOME9] GA4 montado e inerte sin id (§5.8)", () => {
  it("[GA-WEB2-HOME9] sin NEXT_PUBLIC_GA_ID: ni script de Google, ni banner", async () => {
    const html = await render();
    expect(html).not.toMatch(/googletagmanager|google-analytics|gtag\(/);
    expect(html).not.toContain(`id="${GA_BANNER_ID}"`);
    // El único `<script>` de la página es el JSON-LD.
    expect(count(html, /<script/g)).toBe(1);
  });

  it("[GA-WEB2-HOME9] con un id válido aparece el banner (oculto) y el script; con uno inválido, nada", async () => {
    process.env.NEXT_PUBLIC_GA_ID = "G-TEST12345";
    const on = await render();
    expect(on).toMatch(new RegExp(`<section id="${GA_BANNER_ID}"[^>]*hidden`));
    expect(on).toContain("G-TEST12345");
    process.env.NEXT_PUBLIC_GA_ID = "UA-123";
    expect(await render()).not.toContain(`id="${GA_BANNER_ID}"`);
  });

  it("[GA-WEB2-HOME9] `GaMount` vive en la página, no en el contenido reusable", () => {
    expect(read("app/page.tsx")).toMatch(/<GaMount \/>/);
    for (const f of HOME_FILES.filter((x) => /\.tsx?$/.test(x))) expect(read(f), f).not.toContain("ga-mount");
  });
});

describe("[GA-WEB2-HOME10] copy: nada que el sitio no pueda prometer y sin párrafos de otras URLs", () => {
  it("[GA-WEB2-HOME10] sin días de prueba ni «gratis» (vuelven con BIL), con los dos extremos de flags", async () => {
    for (const mode of [undefined, "live"]) {
      if (mode) process.env.MP_CONNECT_MODE = mode;
      const t = text(await render());
      expect(t).not.toMatch(/días gratis|días de prueba|prueba gratis|gratis/i);
      expect(t).not.toMatch(/\b14 días\b/);
    }
  });

  it("[GA-WEB2-HOME10] seguridad: resumen que enlaza a /seguridad, sin el detalle interno del aislamiento", async () => {
    const html = await render();
    const sec = html.slice(html.indexOf('id="seguridad"'), html.indexOf('id="precios"'));
    expect(anchors(sec).map((a) => a.href)).toContain("/seguridad");
    expect(count(sec, /<li/g)).toBe(6);
    expect(text(sec)).not.toMatch(/acceso por fila|RLS|row level/i);
    expect(text(sec)).not.toMatch(/pantalla de TV|televisor/i);
  });

  it("[GA-WEB2-HOME10] ningún párrafo de la home repite uno de un módulo, un segmento o /seguridad (§5.7)", () => {
    const others: [string, string[]][] = [
      ...moduloViews(ALL_FEATURE_FLAGS).map((m): [string, string[]] => [
        m.path,
        [m.lead, ...m.about, ...m.points, m.card.text, ...m.blocks.map((b) => b.text), ...m.plans.map((p) => p.text), ...m.faqs.map((q) => q.a)],
      ]),
      ...allSegmentContent().map((c): [string, string[]] => [`/para/${c.slug}`, segmentParagraphs(c)]),
      ["/seguridad", securityParagraphs()],
    ];
    const shingles = (texts: string[]) => {
      const out = new Set<string>();
      for (const t of texts) {
        const w = norm(t).match(/[a-z0-9ñ]+/g) ?? [];
        for (let i = 0; i + 10 <= w.length; i++) out.add(w.slice(i, i + 10).join(" "));
      }
      return out;
    };
    const clash: string[] = [];
    for (const flags of [NO_FEATURE_FLAGS, ALL_FEATURE_FLAGS]) {
      const home = homeParagraphs(flags);
      // Anti verde falso: el barrido ve la prosa de todas las secciones.
      expect(home.length).toBeGreaterThan(60);
      const mine = shingles(home);
      for (const [url, texts] of others) {
        const whole = new Set(texts.filter((t) => t.length >= 60).map(norm));
        for (const p of home) if (whole.has(norm(p))) clash.push(`${url}: ${p.slice(0, 70)}`);
        for (const s of shingles(texts)) if (mine.has(s)) clash.push(`${url} (10 palabras): ${s}`);
      }
    }
    expect([...new Set(clash)], [...new Set(clash)].join("\n")).toEqual([]);
    expect(others.length).toBe(MODULE_SLUGS.length + allSegmentContent().length + 1);
  });
});

describe("[GA-WEB2-HOME11] sin JavaScript se usa todo; las escenas son adorno", () => {
  it("[GA-WEB2-HOME11] roles: cuatro radios nativos con su etiqueta, uno elegido, y cada panel sigue a su radio", async () => {
    const html = await render();
    const roles = html.slice(html.indexOf('id="roles"'), html.indexOf('id="modulos"'));
    const radios = [...roles.matchAll(/<input([^>]*)type="radio"([^>]*)>/g)].map((m) => m[1] + m[2]);
    expect(radios).toHaveLength(4);
    expect(radios.filter((r) => /\schecked/.test(r))).toHaveLength(1);
    for (const id of ["profesional", "secretaria", "titular", "paciente"]) {
      // GA WEB-HOME-R3: el radio es el primer hijo de su panel (`.rlP:has(> .rlInput:checked)`). Como hermano quedaba
      // posicionado arriba del acordeón y al tocar un rol la página scrolleaba hasta ahí.
      expect(roles, id).toMatch(new RegExp(`<article[^>]*data-role="${id}"[^>]*><input[^>]*id="rol-${id}"[^>]*/>`));
      expect(roles, id).toMatch(new RegExp(`<label[^>]*for="rol-${id}"`));
    }
    expect(text(roles)).toContain("Secretaría");
    expect(roles).toContain('role="radiogroup"');
  });

  it("[GA-WEB2-HOME11] módulos: ocho radios; cada radio va adentro de su fila, con su etiqueta, y la lámina sigue a la fila", async () => {
    const html = await render();
    const mod = html.slice(html.indexOf('id="modulos"'), html.indexOf('id="importar"'));
    expect(count(mod, /<input[^>]*type="radio"/g)).toBe(8);
    expect(count(mod, /<input[^>]*type="radio"[^>]*\schecked/g)).toBe(1);
    for (const slug of MODULE_SLUGS) {
      // GA WEB-HOME-R3: el radio va adentro de la fila (`.mdRow:has(> .mdInput:checked) + .mf`), por el mismo salto
      // de scroll que en roles.
      expect(mod, slug).toMatch(new RegExp(`<div class="[^"]*_mdRow_[^"]*"><input[^>]*id="mod-${slug}"[^>]*/><label[^>]*for="mod-${slug}"`));
    }
    expect(count(mod, /<div class="[^"]*_mf_[^"]*" data-scene="/g)).toBe(8);
  });

  it("[GA-WEB2-HOME11] toda escena es adorno (aria-hidden + inert) y no tiene links ni botones adentro", async () => {
    process.env.MP_CONNECT_MODE = "live";
    const html = await render();
    const roots = html.match(/<div[^>]*data-scene="[^"]+"[^>]*>/g) ?? [];
    // Las láminas de módulos son el marco (llevan `data-scene` para el tamaño); la escena está adentro.
    const scenes = roots.filter((r) => !/_mf_/.test(r));
    expect(scenes.length).toBeGreaterThan(20);
    for (const r of scenes) {
      expect(r, r).toContain('aria-hidden="true"');
      expect(r, r).toContain('inert=""');
    }
    // Los dos recortes del hero (el aviso y «Cobrado hoy») van en un contenedor de adorno.
    const frags = html.match(/<div class="[^"]*_frags_[^"]*"[^>]*>/)?.[0] ?? "";
    expect(frags).toContain('aria-hidden="true"');
    expect(frags).toContain('inert=""');
    expect(html.indexOf("Cobrado hoy")).toBeGreaterThan(html.indexOf(frags));
  });

  it("[GA-WEB2-HOME11] la agenda del hero corre sola (sin esperar a la isla) y el <h1> no es `now` (LCP)", async () => {
    const html = await render();
    const hero = html.slice(html.indexOf('aria-labelledby="home-titulo"'), html.indexOf('aria-label="En pocas palabras"'));
    expect(hero).toMatch(/data-scene="agenda" data-run="load"/);
    expect(html.match(/<h1[^>]*>/)?.[0]).toContain('data-rv=""');
  });
});

describe("[GA-WEB2-HOME12] contratos de superficie pública en los archivos de la home", () => {
  const TSX = HOME_FILES.filter((f) => /\.tsx?$/.test(f));
  const CSS = HOME_FILES.filter((f) => f.endsWith(".css"));
  const noComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

  // WEB-HOME-R (20-nov): la única isla propia de la home es la de «Un día» (la tira del prototipo). El cargador es chico y
  // trae el motor con `import()` diferido; los dos los fija `tests/unit/ga-home-day-scroll.test.ts`.
  const ISLANDS = ["day-scroll-loader.tsx", "day-scroll.tsx"];
  it("[GA-WEB2-HOME12] todo es server: ningún `use client`, ni hooks, ni islas nuevas (salvo la de «Un día»)", () => {
    expect(TSX.length).toBeGreaterThanOrEqual(10);
    expect(TSX.filter((f) => ISLANDS.some((i) => f.endsWith(`/${i}`)))).toHaveLength(2);
    for (const f of TSX.filter((x) => !ISLANDS.some((i) => x.endsWith(`/${i}`)))) {
      const src = noComments(read(f));
      expect(src, f).not.toMatch(/["']use client["']/);
      expect(src, f).not.toMatch(/\buse(State|Effect|Ref|Reducer|LayoutEffect)\b/);
      expect(src, f).not.toMatch(/from "[^"]*(framer-motion|lib\/motion|ui\/toast|ui\/modal|ui\/drawer|confirm-dialog)/);
    }
    // Las islas de la página son las que ya existían.
    const page = noComments(read(`${HOME_DIR}/home-page.tsx`));
    for (const island of ["@/components/marketing/page-enter", "@/components/marketing/reveal", "@/components/landing/contact"]) expect(page).toContain(island);
  });

  it("[GA-WEB2-HOME12] CSS: sin hex, sin backdrop-filter, sin breakpoints crudos de tier y sin variables propias", () => {
    expect(CSS).toEqual([`${HOME_DIR}/home.module.css`]);
    for (const f of [...CSS, "components/landing/contact.module.css"]) {
      const css = read(f).replace(/\/\*[\s\S]*?\*\//g, "");
      expect(css, f).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(css, f).not.toMatch(/backdrop-filter/);
      expect(css, f).not.toMatch(/\((?:max|min)-width:\s*10(?:23|24)/);
      expect(css, f).toMatch(/@media \(--k-tablet-down\)/);
      // Las únicas variables que se asignan son tokens de globals (la unidad y el reloj de las escenas).
      const declared = new Set([...css.matchAll(/(?:^|[;{\s])(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]));
      expect([...declared].filter((v) => !["--sc-u", "--t-escena"].includes(v)), f).toEqual([]);
    }
  });

  it("[GA-WEB2-HOME12] todo lo que esconde vive bajo movimiento permitido: sin `opacity: 0` fuera de radios y keyframes", () => {
    const css = read(`${HOME_DIR}/home.module.css`).replace(/\/\*[\s\S]*?\*\//g, "");
    // Reglas con `opacity: 0` o `visibility: hidden`: los paneles que abre un radio (roles y láminas) y, desde GA
    // WEB-Z VIS, la tercera profesional de la agenda del hero en el celular (≤ 899 px). Esa no esconde contenido a la
    // espera de movimiento: es el recorte responsive que en roles se hace con `display: none`, escrito con
    // `position: absolute` + `visibility: hidden` porque prender y apagar el `display` reinicia la entrada de esos
    // turnos (`run="load"`) y la columna salía vacía en una captura de página entera.
    const hiding = [...css.matchAll(/([^{}]+)\{[^{}]*(?:opacity:\s*0;|visibility:\s*hidden)[^{}]*\}/g)].map((m) => m[1].trim());
    // GA WEB-HOME-R3: las dos caras del rótulo de un rol (`.rlH` cerrado, `.rlV` abierto) y la capa azul del panel
    // (`.rlP::before`) también dependen del radio: se funden al abrir y cerrar.
    expect(hiding.sort()).toEqual(
      ['.board .boardAgenda [data-col="3"]', ".mf", ".rlBody", ".rlH", ".rlP::before", ".rlP:has(> .rlInput:checked) .rlV", "from"].sort(),
    );
    // Y esa regla vive solo dentro del corte del celular: en escritorio las tres columnas se ven siempre.
    const phone = css.slice(css.lastIndexOf("@media (max-width: 899px)"));
    expect(phone).toContain('.board .boardAgenda [data-col="3"]');
    expect(css.split('.board .boardAgenda [data-col="3"]').length - 1).toBe(1);
  });

  it("[GA-WEB2-HOME12] la landing vieja ya no está en la página", () => {
    const src = read("app/page.tsx");
    for (const gone of ["landing/hero", "landing/features", "landing/specialty", "landing/steps", "landing/pricing", "landing/site-header", "landing/site-footer"]) {
      expect(src, gone).not.toContain(gone);
    }
    for (const f of ["hero.tsx", "features.tsx", "steps.tsx", "product-mock.tsx"]) expect(existsSync(join(ROOT, "components/landing", f)), f).toBe(false);
    expect(src).toContain("@/components/landing/faq");
  });
});
