/**
 * [GA-5-ZF-1..8] Fixer 5-ZF de la corrida 5 del plan «GA» (arreglos del revisor sobre la cara pública).
 *
 * Por qué: la cara pública publicaba cosas que el producto todavía no hace (pago anual con descuento, oferta
 * lanzamiento, el Sitio con «tres estilos» y editor), nombraba Mercado Pago con los cobros online apagados y sugería
 * que el alta respeta el plan elegido. Este archivo fija:
 *   - A1: la etapa de precios. Con `"lista"` (el default de hoy, `PRICING_STAGE`) se ven los precios de lista mensuales
 *     y el Sitio / Sitio PRO se consultan; con `"anual"` sigue lo de §2b/§2c (eso lo fijan `ga-web2-pre-precios` y
 *     `landing-pricing`, que ahora fuerzan `"anual"` por prop). Sin mockear la función bajo test: la etapa entra por
 *     parámetro.
 *   - M1: «Credenciales de Mercado Pago» en `/seguridad` solo con `onlinePayments`.
 *   - M2: «Creás tu cuenta» no promete elegir el plan, y `/precios` aclara que se cambia después.
 *   - M3: todo link a `/signup` de las superficies con GA4 es `<a>` plano (navegación dura, barrera 4 de §5.8). Para
 *     distinguir un `next/link` de un `<a>` en el HTML estático se mockea `next/link` con una marca (no es la función
 *     bajo test: es el vehículo).
 *   - B1: la pregunta que abre desplegada en `/para/*` no lleva `data-ga-faq`.
 *   - B6: el límite de fotos de un ejercicio que publica `/funcionalidades` es el del código.
 * Se renderizan los componentes reales con `renderToStaticMarkup`; se mockean la base, `next/cache`, la ruta y `next/link`.
 */
import { describe, expect, it, vi } from "vitest";
import { createElement, type AnchorHTMLAttributes } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";

type DbRow = {
  plan: string;
  label: string;
  priceCents: number | null;
  maxUsers: number | null;
  maxProfessionals: number | null;
  maxStaff: number | null;
  trialDays: number;
  isPublic: boolean;
  sortOrder: number;
};
let DB_ROWS: DbRow[] = [];
vi.mock("@/lib/db", () => ({ prismaService: { saasPlanConfig: { findMany: async () => DB_ROWS } } }));
vi.mock("next/cache", () => ({ unstable_cache: (fn: unknown) => fn }));
vi.mock("next/navigation", async (orig) => ({
  ...(await orig<typeof import("next/navigation")>()),
  usePathname: () => "/precios",
}));
// La home monta el form de contacto (isla con `useFormState`, que el react-dom 18 de node no trae).
vi.mock("react-dom", async (orig) => ({
  ...(await orig<typeof import("react-dom")>()),
  useFormState: () => [null, "/"],
  useFormStatus: () => ({ pending: false, data: null, method: null, action: null }),
}));
vi.mock("@/lib/leads", () => ({ submitLeadForm: vi.fn() }));
// Marca los `next/link` para poder distinguirlos de un `<a>` plano en el HTML (M3).
vi.mock("next/link", () => ({
  default: ({ href, prefetch: _p, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; prefetch?: boolean }) =>
    createElement("a", { ...rest, href, "data-next-link": "" }),
}));

import MarketingLayout from "@/app/(marketing)/layout";
import { PreciosContent } from "@/app/(marketing)/precios/precios-content";
import { HomeContent } from "@/components/marketing/home/home-page";
import { HOME_OFFER, HOME_STEPS } from "@/components/marketing/home/content";
import { faqItems } from "@/components/landing/faq";
import {
  PricingSection,
  SITE_PRO_HREF,
  buildCompare,
  buildPricing,
  pricingFaqItems,
} from "@/components/marketing/pricing";
import { SIGNUP_PLAN_NOTE } from "@/components/marketing/pricing/pricing-section";
import { MarketingShell } from "@/components/marketing/shell";
import { SegmentPage } from "@/components/marketing/segments/segment-page";
import { securityGroups, securityParagraphs } from "@/components/marketing/security/content";
import { SecurityPage } from "@/components/marketing/security/security-page";
import { SIGNUP_CTA, isHardNavHref } from "@/components/marketing/site-header";
import { EXERCISE_IMAGE_LIMITS } from "@/lib/exercise-images-types";
import { formatARS } from "@/lib/format";
import { OFFER_DEFAULTS, PRICING_STAGE, offerForStage } from "@/lib/marketing/offer";
import { SEGMENT_SLUGS } from "@/lib/marketing/routes";
import { segmentContent } from "@/lib/marketing/segmentos";
import { PLAN_DEFAULTS, SAAS_PLANS } from "@/lib/saas-plans-logic";
import { toPublicPlans, type PublicPlan } from "@/lib/saas-plans-public";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

const LIST: Record<string, number | null> = { INDIVIDUAL: 2_990_000, CONSULTORIO: 7_990_000, CLINICA: 13_990_000, LIBRE: null };
const ROWS = SAAS_PLANS.map((plan) => ({ plan, ...PLAN_DEFAULTS[plan] }));
const PRICED: PublicPlan[] = toPublicPlans(ROWS.map((r) => ({ ...r, priceCents: LIST[r.plan] })));
const dbRows = (): DbRow[] =>
  ROWS.map((r) => ({
    plan: r.plan,
    label: r.label,
    priceCents: LIST[r.plan],
    maxUsers: r.limits.maxUsers,
    maxProfessionals: r.limits.maxProfessionals,
    maxStaff: r.limits.maxStaff,
    trialDays: r.trialDays,
    isPublic: r.isPublic,
    sortOrder: r.sortOrder,
  }));

const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const money = (cents: number) => formatARS(cents).replace(/\s+/g, " ");
const row = (h: string, plan: string) => h.match(new RegExp(`<li[^>]*data-plan="${plan}"[\\s\\S]*?</li>`))?.[0] ?? "";

const preciosPage = async (stage?: "lista" | "anual") => {
  DB_ROWS = dbRows();
  return renderToStaticMarkup(<MarketingLayout>{await PreciosContent(stage ? { stage } : {})}</MarketingLayout>);
};
const homePage = (stage?: "lista" | "anual") =>
  renderToStaticMarkup(
    <MarketingShell surface="marketing">
      <HomeContent
        plans={PRICED}
        flags={{ onlinePayments: false, tvDisplay: false }}
        offer={OFFER_DEFAULTS}
        today="2026-11-20"
        faq={faqItems({ trialDays: null, billingMode: "off" })}
        startedAt={1}
        {...(stage ? { stage } : {})}
      />
    </MarketingShell>
  );

/** Lo que la etapa «lista» no puede decir en ningún lado: sale con BIL / SIT. */
const ANNUAL_WORDS = /\banual|pagando el año|bonificad|oferta lanzamiento|tres estilos|desde Configuración la edit|la editás|149\.000|a presupuesto|\d\s?%/i;

describe("[GA-5-ZF-1] A1 · la etapa de precios: «lista» por default", () => {
  it("la llave existe, está tipada y vale «lista» hasta que BIL cobre el año y SIT habilite el Sitio", () => {
    expect(PRICING_STAGE).toBe("lista");
    const src = read("lib/marketing/offer.ts");
    expect(src).toMatch(/export type PricingStage = "lista" \| "anual";/);
    expect(src).toMatch(/BIL cobre el año y SIT habilite el Sitio/);
  });

  it("offerForStage: en «lista» sin descuento ni oferta; en «anual», la oferta tal cual", () => {
    const l = offerForStage(OFFER_DEFAULTS, "lista");
    expect(l.annualDiscountPct).toBe(0);
    expect(l.launch.enabled).toBe(false);
    expect(l.sitePriceCents).toBe(OFFER_DEFAULTS.sitePriceCents);
    expect(offerForStage(OFFER_DEFAULTS, "anual")).toBe(OFFER_DEFAULTS);
  });

  it("buildPricing en «lista»: sin descuento, sin oferta, sin Sitio bonificado; el equivalente es el de lista", () => {
    const m = buildPricing(PRICED, OFFER_DEFAULTS, undefined, undefined, "lista");
    expect(m.stage).toBe("lista");
    expect(m.discountPct).toBe(0);
    expect(m.offerOn).toBe(false);
    expect(m.rows.every((r) => !r.siteBonus)).toBe(true);
    for (const r of m.rows) {
      if (r.price.kind !== "priced") throw new Error("sin precio");
      expect(r.price.equivalent).toBe(r.price.list);
      expect(r.price.discounted).toBe(false);
    }
    // Sin etapa, rige la del código.
    expect(buildPricing(PRICED, OFFER_DEFAULTS).stage).toBe(PRICING_STAGE);
  });
});

describe("[GA-5-ZF-2] A1 · `/precios` en «lista»: precios de lista mensuales y el Sitio por consulta", () => {
  it("el renglón muestra el precio de lista en grande, sin interruptor, sin total del año y sin línea del Sitio", () => {
    const h = renderToStaticMarkup(<PricingSection plans={PRICED} variant="full" stage="lista" />);
    expect(h).not.toContain('role="switch"');
    expect(h).not.toContain("Pagar mensual");
    for (const plan of ["INDIVIDUAL", "CONSULTORIO", "CLINICA"]) {
      const r = row(h, plan);
      const t = text(r);
      expect(t, plan).toContain(`${money(LIST[plan]!)} por mes`);
      expect(t, plan).toContain("Se paga mes a mes");
      expect(t, plan).not.toMatch(ANNUAL_WORDS);
      expect(t, plan).not.toContain("Sitio web");
      // Un solo «Creá tu cuenta», con `select_plan` sin período (no hay a qué período elegir).
      expect(r.match(/data-ga-event="select_plan"/g), plan).toHaveLength(1);
      expect(r, plan).not.toContain("data-ga-period");
    }
    expect(text(h)).not.toMatch(ANNUAL_WORDS);
  });

  it("la página entera (default = «lista»): sin anual, sin oferta, sin $ 149.000 ni «tres estilos»", async () => {
    const h = await preciosPage();
    const t = text(h);
    expect(t).not.toMatch(ANNUAL_WORDS);
    expect(h).not.toContain('id="oferta"');
    expect(t).toContain("Precios finales en pesos argentinos.");
    // El default y la etapa explícita pintan lo mismo.
    expect(await preciosPage("lista")).toBe(h);
  });

  it("el sitio: Base incluido (lo que existe hoy) y «Sitio» / «Sitio PRO» como «Consultanos» → /contacto?motivo=sitio-pro", async () => {
    const h = await preciosPage();
    const tiers = h.slice(h.indexOf('id="sitio-web"'), h.indexOf('id="comparacion"'));
    const t = text(tiers);
    expect(t).toContain("Incluido en todos los planes Base");
    expect(t).toContain("Consultanos Sitio");
    expect(t).toContain("Consultanos Sitio PRO");
    expect(t).not.toMatch(/Configuración|estilos|\$/);
    const links = [...tiers.matchAll(/<a\s[^>]*href="([^"]+)"/g)].map((m) => m[1]);
    expect(links.length).toBe(2);
    expect(new Set(links)).toEqual(new Set([SITE_PRO_HREF.replace("&", "&amp;")]));
  });

  it("la comparativa: sin «Pago anual» y el Sitio / Sitio PRO por consulta en todas las columnas", () => {
    const cmp = buildCompare(PRICED, OFFER_DEFAULTS, undefined, undefined, "lista");
    const labels = cmp.groups.flatMap((g) => g.rows.map((r) => r.label));
    expect(labels.join(" | ")).not.toMatch(/\banual/i);
    const site = cmp.groups.find((g) => g.title === "Sitio web")!;
    for (const r of site.rows.slice(1)) expect(r.cells.every((c) => c.kind === "text" && c.text === "Consultanos"), r.label).toBe(true);
    expect(site.rows[0].cells.every((c) => c.kind === "yes")).toBe(true);
  });

  it("las preguntas: sin «pago anual» ni «Sitio bonificado»; en «anual», las dos", () => {
    const base = { discountPct: 10, offerOn: true, maxSeats: 10, billingMode: "off", hasTransfer: false } as const;
    const lista = pricingFaqItems({ ...base, stage: "lista" }).map((i) => i.id);
    expect(lista).not.toContain("pago-anual");
    expect(lista).not.toContain("sitio-bonificado");
    expect(lista[0]).toBe("cambiar-plan");
    const anual = pricingFaqItems({ ...base, stage: "anual" }).map((i) => i.id);
    expect(anual.slice(0, 2)).toEqual(["pago-anual", "sitio-bonificado"]);
  });

  it("con «anual» forzado, la página vuelve a lo de §2b/§2c (interruptor, oferta, Sitio a su precio)", async () => {
    const h = await preciosPage("anual");
    expect(h).toContain('role="switch"');
    expect(h).toContain('id="oferta"');
    expect(text(h)).toContain(`${money(OFFER_DEFAULTS.sitePriceCents)} por única vez`);
  });
});

describe("[GA-5-ZF-3] A1 · la home en «lista»: teaser de lista y el bloque del sitio sin precio", () => {
  const between = (h: string, a: string, b: string) => h.slice(h.indexOf(a), h.indexOf(b));

  it("default = «lista»: sin anual, oferta ni $ 149.000 en toda la home; el Sitio y el Sitio PRO por contacto", () => {
    const h = homePage();
    expect(h).toBe(homePage("lista"));
    expect(text(h)).not.toMatch(ANNUAL_WORDS);
    const of = between(h, 'id="oferta"', 'id="seguridad"');
    const t = text(of);
    expect(t).toContain(HOME_OFFER.tagOff);
    expect(t).toContain(HOME_OFFER.leadLista);
    expect(t).toContain(`Sitio ${HOME_OFFER.consult}`);
    expect(t).toContain(`Sitio PRO ${HOME_OFFER.consult}`);
    expect(t).toContain(HOME_OFFER.levels.base.price);
    expect(of.match(/href="\/contacto\?motivo=sitio-pro"/g)).toHaveLength(2);
    // El teaser de precios: lista, sin interruptor.
    const p = between(h, 'id="precios"', 'id="empezar"');
    expect(p).not.toContain('role="switch"');
    expect(text(row(p, "CONSULTORIO"))).toContain(`${money(LIST.CONSULTORIO!)} por mes`);
  });

  it("con «anual» forzado vuelven la oferta y el Sitio a su precio", () => {
    const t = text(homePage("anual"));
    expect(t).toContain(HOME_OFFER.tag);
    expect(t).toContain(`${money(OFFER_DEFAULTS.sitePriceCents)} por única vez`);
  });

  it("el JSON-LD publica precios de lista mensuales (no depende de la etapa)", () => {
    const src = read("lib/seo/jsonld.ts");
    expect(src).toMatch(/unitCode: "MON"/);
    expect(src).not.toMatch(/annual|anual/i);
  });
});

describe("[GA-5-ZF-4] M1 · /seguridad: las credenciales de Mercado Pago solo con los cobros online prendidos", () => {
  const mp = (flags: { onlinePayments: boolean }) =>
    securityGroups(flags)
      .flatMap((g) => g.items)
      .some((i) => i.title === "Credenciales de Mercado Pago");

  it("apagado (prod hoy): no se nombra; prendido: sí", () => {
    expect(mp({ onlinePayments: false })).toBe(false);
    expect(mp({ onlinePayments: true })).toBe(true);
    expect(securityParagraphs().join(" ")).not.toContain("conectás tu cuenta para cobrar");
    expect(securityParagraphs({ onlinePayments: true }).join(" ")).toContain("conectás tu cuenta para cobrar");
  });

  it("la página real sigue a sus flags, y la ruta los lee como /funcionalidades", () => {
    const off = text(renderToStaticMarkup(<SecurityPage />));
    expect(off).not.toContain("Credenciales de Mercado Pago");
    expect(text(renderToStaticMarkup(<SecurityPage flags={{ onlinePayments: true }} />))).toContain("Credenciales de Mercado Pago");
    const route = read("app/(marketing)/seguridad/page.tsx");
    expect(route).toMatch(/onlinePayments: mpConnectMode\(\) !== "off"/);
    expect(route).toContain("<SecurityPage flags={flags} />");
  });
});

describe("[GA-5-ZF-5] M2 · el alta no elige el plan", () => {
  it("«Creás tu cuenta.»: el tipo de consultorio, y el plan después desde Configuración (sin prometer días)", () => {
    const step = HOME_STEPS.steps[0];
    expect(step.title).toBe("Creás tu cuenta.");
    expect(step.text).toMatch(/^Elegís el tipo de consultorio\./);
    expect(step.text).toContain("desde Configuración");
    expect(step.text).not.toMatch(/\bdías?\b|prueba|y el plan\./i);
  });

  it("/precios aclara que la cuenta se crea igual desde cualquier plan; los «Creá tu cuenta» van todos a /signup", async () => {
    const h = await preciosPage();
    expect(text(h)).toContain(SIGNUP_PLAN_NOTE);
    expect(text(h)).not.toMatch(/con (este|ese) plan|se crea con el plan/i);
    const hrefs = [...h.matchAll(/<a\s[^>]*>Creá tu cuenta/g)].map((m) => m[0].match(/href="([^"]+)"/)?.[1]);
    expect(hrefs.length).toBeGreaterThanOrEqual(4);
    expect(new Set(hrefs)).toEqual(new Set([SIGNUP_CTA.href]));
  });
});

describe("[GA-5-ZF-6] M3 · barrera 4 de GA4: todo link a /signup es navegación dura", () => {
  const signupAnchors = (h: string) => [...h.matchAll(/<a\s[^>]*href="\/signup(?:[?#][^"]*)?"[^>]*>/g)].map((m) => m[0]);

  it("isHardNavHref: /signup y /login (con o sin consulta); el resto no", () => {
    expect(isHardNavHref("/signup")).toBe(true);
    expect(isHardNavHref("/signup?x=1")).toBe(true);
    expect(isHardNavHref("/login")).toBe(true);
    expect(isHardNavHref("/precios")).toBe(false);
    expect(isHardNavHref("/signupx")).toBe(false);
  });

  it("home, /precios, /para y /seguridad (con el shell): ningún link a /signup es `next/link`", async () => {
    const pages: [string, string][] = [
      ["home", homePage()],
      ["home anual", homePage("anual")],
      ["precios", await preciosPage()],
      ["precios anual", await preciosPage("anual")],
      ["seguridad", renderToStaticMarkup(<MarketingLayout><SecurityPage /></MarketingLayout>)],
      ...SEGMENT_SLUGS.map((slug): [string, string] => [`para/${slug}`, renderToStaticMarkup(<MarketingLayout><SegmentPage slug={slug} /></MarketingLayout>)]),
    ];
    for (const [name, h] of pages) {
      const as = signupAnchors(h);
      expect(as.length, name).toBeGreaterThan(0);
      for (const a of as) expect(a, name).not.toContain("data-next-link");
    }
  });

  it("en el código de las superficies con GA4 no queda un `<Link>` hacia el alta", () => {
    const files = [
      "components/marketing/mobile-nav.tsx",
      "components/marketing/home/parts.tsx",
      "components/marketing/home/offer.tsx",
      "components/marketing/home/hero.tsx",
      "components/marketing/features/parts.tsx",
      "components/marketing/features/closing.tsx",
      "components/marketing/features/module-page.tsx",
      "components/marketing/pricing/pricing-section.tsx",
      "components/marketing/pricing/blocks.tsx",
      "components/marketing/segments/kit.tsx",
    ];
    for (const f of files) {
      const src = read(f);
      expect(src, f).not.toMatch(/<Link[^>]*href=\{(SIGNUP_CTA\.href|signup\.href|common\.href)\}/);
      expect(src, f).not.toMatch(/<Link[^>]*\{\.\.\.common\}/);
      expect(src, f).not.toMatch(/<Link[^>]*href="\/signup/);
    }
  });
});

describe("[GA-5-ZF-7] B1 · /para/*: la pregunta que abre desplegada no se mide", () => {
  it("la primera <details open> sin `data-ga-faq`; las demás con su id y la ubicación", () => {
    for (const slug of SEGMENT_SLUGS) {
      const h = renderToStaticMarkup(<SegmentPage slug={slug} />);
      const details = [...h.matchAll(/<details[^>]*>/g)].map((m) => m[0]);
      const faqs = segmentContent(slug).faqs;
      expect(details.length, slug).toBe(faqs.length);
      expect(details[0], slug).toMatch(/\bopen=""/);
      expect(details[0], slug).not.toContain("data-ga-faq");
      details.slice(1).forEach((d, i) => {
        expect(d, slug).toContain(`data-ga-faq="${faqs[i + 1].id}"`);
        expect(d, slug).toContain('data-ga-location="segmento"');
      });
    }
  });
});

describe("[GA-5-ZF-8] B6 · /funcionalidades: el límite de fotos de un ejercicio es el del código", () => {
  it("«hasta diez fotos y un video de YouTube» y el tope real es 10", () => {
    expect(EXERCISE_IMAGE_LIMITS.maxPerExercise).toBe(10);
    const src = read("lib/marketing/modulos.ts");
    expect(src).toContain("hasta diez fotos y un video de YouTube");
    expect(src).not.toContain("hasta diez fotos o un video");
  });
});
