/**
 * [GA-WEB2-PRE5..16] `/precios` y `PricingSection` (plan «GA» §5.2, §2b, §2c y §5.9; sesión WEB-2 «Precios»).
 *
 * Por qué: la página publica plata y promesas. Este test fija lo que no se ve en una captura y que una sesión posterior
 * puede romper sin darse cuenta:
 *   - los montos (el mensual equivalente pagando el año en grande, el de lista con «Pagar mensual», el total del año)
 *     salen del catálogo real y de `lib/marketing/offer.ts`, al centavo;
 *   - sin precio cargado (`priceCents` null, que es prod hoy) el renglón dice «Consultá» y no inventa un monto;
 *   - el precio regular NO va tachado (decisión de Martin, §2c): ni `<s>` ni `line-through`;
 *   - la leyenda de que pagando el año el sitio web va bonificado, y a qué planes alcanza;
 *   - el interruptor funciona sin JS de React (un checkbox y CSS con `:has()`), con su salida si el navegador no lo
 *     soporta, y los `data-ga-*` cumplen la taxonomía cerrada de GA4;
 *   - las funciones por plan salen de la matriz real (`modulesFor`): Salas desde Consultorio;
 *   - nada de lo que el sitio todavía no puede prometer (días de prueba), ningún claim del guard y ningún import
 *     prohibido en una superficie pública.
 * Se renderizan los componentes REALES con `renderToStaticMarkup`; el catálogo sale de `toPublicPlans` (la función
 * real) sobre las filas por defecto con precios de ejemplo. Se mockean solo la base, `next/cache` y la ruta actual.
 * La comparación visual contra el diseño aprobado (LAB-4) se hizo aparte con Playwright a 390 y 1366; está en el
 * informe de la sesión.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Metadata } from "next";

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

import MarketingLayout from "@/app/(marketing)/layout";
import * as page from "@/app/(marketing)/precios/page";
import { PreciosContent } from "@/app/(marketing)/precios/precios-content";
import {
  ANNUAL_ONLY_CLASS,
  MONTHLY_ONLY_CLASS,
  PRICING_SCOPE_CLASS,
  OfferBand,
  PlanCompare,
  PricingFaq,
  PricingSection,
  buildCompare,
  buildPricing,
  pricingFaqItems,
  type PricingFlags,
} from "@/components/marketing/pricing";
import { GA_EVENT_ATTR, GA_EVENT_SPEC, GA_FAQ_ATTR, GA_TOKEN_RE, gaParamAttr, type GaRule } from "@/lib/analytics/events";
import { formatARS } from "@/lib/format";
import { OFFER_DEFAULTS, type MarketingOffer } from "@/lib/marketing/offer";
import { findMarketingRoute } from "@/lib/marketing/routes";
import { PLAN_DEFAULTS, SAAS_PLANS } from "@/lib/saas-plans-logic";
import { toPublicPlans, type PublicPlan } from "@/lib/saas-plans-public";
import { NO_MODULE_OVERRIDES, modulesFor } from "@/lib/tenant-modules";
import { forbiddenReach, fmtViolations, type SpecCache } from "@/tests/helpers/import-graph";
import { findClaims, publicCopyFiles } from "../public-claims.test";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const noComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

/** Los archivos de la sesión (dueño único en la ola A de la corrida 5). */
const OWN_TS = [
  "lib/marketing/offer.ts",
  "components/marketing/pricing/index.ts",
  "components/marketing/pricing/model.ts",
  "components/marketing/pricing/faq.ts",
  "components/marketing/pricing/icons.tsx",
  "components/marketing/pricing/pricing-section.tsx",
  "components/marketing/pricing/blocks.tsx",
  "app/(marketing)/precios/page.tsx",
  "app/(marketing)/precios/precios-content.tsx",
];
const OWN_CSS = ["components/marketing/pricing/pricing.module.css", "components/marketing/pricing/blocks.module.css"];

/** Precios de lista de ejemplo (los de M42d, ajustados por Martin el 29-nov): Libre no lleva precio. */
const LIST: Record<string, number | null> = { INDIVIDUAL: 2_340_000, CONSULTORIO: 7_890_000, CLINICA: 13_690_000, LIBRE: null };
const ROWS = SAAS_PLANS.map((plan) => ({ plan, ...PLAN_DEFAULTS[plan] }));
type Row = (typeof ROWS)[number];
const catalog = (patch: (r: Row) => Row = (r) => ({ ...r, priceCents: LIST[r.plan] })): PublicPlan[] => toPublicPlans(ROWS.map(patch));
const PRICED = catalog();
const UNPRICED = catalog((r) => r);

const dbRows = (priced: boolean): DbRow[] =>
  ROWS.map((r) => ({
    plan: r.plan,
    label: r.label,
    priceCents: priced ? LIST[r.plan] : null,
    maxUsers: r.limits.maxUsers,
    maxProfessionals: r.limits.maxProfessionals,
    maxStaff: r.limits.maxStaff,
    trialDays: r.trialDays,
    isPublic: r.isPublic,
    sortOrder: r.sortOrder,
  }));

const section = (plans: PublicPlan[], props: Partial<Parameters<typeof PricingSection>[0]> = {}) =>
  // [GA-5-ZF A1] Estos tests fijan la etapa «anual» (la de §2b/§2c); la «lista» va en `ga-5-zf.test.tsx`.
  renderToStaticMarkup(<PricingSection plans={plans} variant="full" stage="anual" {...props} />);
/** Texto visible, con los espacios duros de `formatARS` como espacios comunes. */
const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const money = (cents: number) => formatARS(cents).replace(/\s+/g, " ");
/** HTML del renglón de un plan. */
const row = (h: string, plan: string) => {
  const m = h.match(new RegExp(`<li[^>]*data-plan="${plan}"[\\s\\S]*?</li>`));
  if (!m) throw new Error(`no hay renglón de ${plan}`);
  return m[0];
};
/** Textos de los elementos que llevan esa clase (de modo) dentro de un fragmento. */
const withClass = (h: string, cls: string) =>
  [...h.matchAll(new RegExp(`<(span|a|p|small|label)[^>]*class="[^"]*\\b${cls}\\b[^"]*"[^>]*>([\\s\\S]*?)</\\1>`, "g"))].map((m) => text(m[2]));

/** La etiqueta de apertura del link con ese texto (los atributos salen en cualquier orden: `next/link` deja `href` al final). */
const linkTag = (h: string, label: string) => {
  const m = h.match(new RegExp(`<a\\s[^>]*>${label}`));
  if (!m) throw new Error(`no hay link «${label}»`);
  return m[0];
};

const fullPage = async (priced = true) => {
  DB_ROWS = dbRows(priced);
  return renderToStaticMarkup(<MarketingLayout>{await PreciosContent({ stage: "anual" })}</MarketingLayout>);
};

const offerWith = (patch: Omit<Partial<MarketingOffer>, "launch"> & { launch?: Partial<MarketingOffer["launch"]> }): MarketingOffer => ({
  ...OFFER_DEFAULTS,
  ...patch,
  launch: { ...OFFER_DEFAULTS.launch, ...(patch.launch ?? {}) },
});

describe("[GA-WEB2-PRE5] montos: el equivalente anual en grande, el de lista con «Pagar mensual»", () => {
  it("cada plan muestra los tres montos de M42d (29-nov), en el modo que corresponde", () => {
    const h = section(PRICED);
    // [plan, lista, equivalente, total del año]
    const cases: [string, string, string, string][] = [
      ["INDIVIDUAL", "$ 23.400", "$ 19.890", "$ 238.680"],
      ["CONSULTORIO", "$ 78.900", "$ 67.065", "$ 804.780"],
      ["CLINICA", "$ 136.900", "$ 116.365", "$ 1.396.380"],
    ];
    for (const [plan, list, eq, total] of cases) {
      const r = row(h, plan);
      const annual = withClass(r, ANNUAL_ONLY_CLASS);
      const monthly = withClass(r, MONTHLY_ONLY_CLASS);
      // Pagando el año (el modo por defecto): el equivalente en grande, el total y el regular.
      expect(annual[0], plan).toBe(eq);
      expect(annual, plan).toContain(`Pagando el año: ${total} en un pago`);
      expect(annual, plan).toContain(`Precio regular: ${list} por mes`);
      // «Pagar mensual»: el de lista en grande y el equivalente como dato.
      expect(monthly[0], plan).toBe(list);
      expect(monthly, plan).toContain("Se paga mes a mes");
      expect(monthly, plan).toContain(`Pagando el año: ${eq} por mes`);
      // El precio de lista no aparece como número grande del modo anual ni al revés.
      expect(annual[0], plan).not.toBe(list);
      expect(text(r), plan).toContain("por mes");
    }
  });

  it("los montos salen de formatARS sobre el catálogo y la oferta (otro precio y otro descuento, otros montos)", () => {
    const plans = catalog((r) => ({ ...r, priceCents: r.plan === "INDIVIDUAL" ? 4_000_000 : LIST[r.plan] }));
    const r = row(section(plans, { offer: offerWith({ annualDiscountPct: 25 }) }), "INDIVIDUAL");
    expect(withClass(r, ANNUAL_ONLY_CLASS)[0]).toBe(money(3_000_000));
    expect(text(r)).toContain(`Pagando el año: ${money(36_000_000)} en un pago`);
    expect(text(r)).toContain(`Precio regular: ${money(4_000_000)} por mes`);
  });

  it("sin descuento no hay «precio regular» que mostrar ni se anuncia un descuento", () => {
    const h = section(PRICED, { offer: offerWith({ annualDiscountPct: 0 }) });
    expect(text(h)).not.toContain("Precio regular");
    expect(text(h)).not.toContain("de descuento");
    expect(withClass(row(h, "CLINICA"), ANNUAL_ONLY_CLASS)[0]).toBe("$ 136.900");
  });

  it("Libre no lleva monto: «A medida», «Se consulta» y el contacto", () => {
    const r = row(section(PRICED), "LIBRE");
    expect(text(r)).toContain("A medida");
    expect(text(r)).toContain("Se consulta");
    expect(text(r)).not.toMatch(/\$\s?\d/);
    expect(r).toContain('href="/contacto?motivo=plan-libre&amp;plan=LIBRE"');
    expect(text(r)).toContain("¿Son más de diez o necesitan otra cosa?");
  });
});

describe("[GA-WEB2-PRE6] sin precio cargado (priceCents null) → «Consultá»", () => {
  it("el renglón dice «Consultá», pide el precio por contacto y no muestra ningún monto de plan", () => {
    const h = section(UNPRICED);
    for (const plan of ["INDIVIDUAL", "CONSULTORIO", "CLINICA"]) {
      const r = row(h, plan);
      expect(text(r), plan).toContain("Consultá");
      expect(r, plan).toContain(`href="/contacto?motivo=precio&amp;plan=${plan}"`);
      expect(text(r), plan).not.toContain("por mes");
      expect(text(r), plan).not.toContain("Pagando el año:");
      // El único monto que puede quedar es el del Sitio, que no depende del plan.
      expect(text(r).replace("$ 149.000", ""), plan).not.toMatch(/\$\s?\d/);
    }
  });

  it("sin ningún precio no hay interruptor (no habría nada que alternar)", () => {
    const h = section(UNPRICED);
    expect(h).not.toContain('role="switch"');
    expect(h).not.toContain("pricing_toggle");
    expect(section(PRICED)).toContain('role="switch"');
  });

  it("uno con precio y otro sin: cada renglón lo suyo", () => {
    const h = section(catalog((r) => ({ ...r, priceCents: r.plan === "CONSULTORIO" ? LIST.CONSULTORIO : null })));
    expect(text(row(h, "INDIVIDUAL"))).toContain("Consultá");
    expect(withClass(row(h, "CONSULTORIO"), ANNUAL_ONLY_CLASS)[0]).toBe("$ 67.065");
    expect(h).toContain('role="switch"');
  });

  it("catálogo vacío (la base no respondió): sin planes, queda el contacto y no rompe", () => {
    const h = section([]);
    expect(text(h)).toContain("Escribinos y te pasamos los precios.");
    expect(h.match(/data-plan="/g)).toHaveLength(1);
    expect(row(h, "LIBRE")).toContain('href="/contacto?motivo=plan-libre&amp;plan=LIBRE"');
    expect(h).not.toContain('role="switch"');
  });
});

describe("[GA-WEB2-PRE7] el precio regular no se tacha (§2c)", () => {
  it("ningún <s>, <del> ni <strike> en la página, con precios y sin precios", async () => {
    for (const priced of [true, false]) {
      const h = await fullPage(priced);
      expect(h, String(priced)).not.toMatch(/<(s|del|strike)[\s>]/i);
    }
    expect(section(PRICED, { variant: "teaser" })).not.toMatch(/<(s|del|strike)[\s>]/i);
  });

  it("ningún line-through en los estilos ni en el JSX de la sesión", () => {
    for (const f of [...OWN_CSS, ...OWN_TS]) expect(noComments(read(f)), f).not.toMatch(/line-through|text-decoration-line|<s>|<del>/);
  });

  it("el regular va en el renglón chico, no en el número grande", () => {
    const r = row(section(PRICED), "CONSULTORIO");
    const big = [...r.matchAll(/<span class="([^"]*)">\$[^<]*<\/span>/g)].map((m) => m[1]);
    // Dos números grandes (uno por modo) y ninguno comparte clase con «Precio regular».
    expect(big).toHaveLength(2);
    const regular = r.match(/<span class="([^"]*)">Precio regular:/)?.[1] ?? "";
    expect(regular).not.toBe("");
    for (const cls of big) expect(cls.split(" ")[0]).not.toBe(regular.split(" ")[0]);
  });
});

describe("[GA-WEB2-PRE8] la leyenda del sitio bonificado y a quién alcanza", () => {
  it("debajo del interruptor, a la vista en los dos modos, con los planes de la oferta", () => {
    const h = section(PRICED);
    const legend = "Pagando el año, el sitio web va bonificado en Consultorio y Clínica.";
    expect(text(h)).toContain(legend);
    // [GA-WA2-ZF3-4] (ZG-4): se lee en LOS DOS modos, cada uno con su frase. En anual, una sola frase con el descuento y
    // el sitio (antes «Pagando el año tenés 15 % de descuento. Pagando el año, el sitio web va…»: el arranque dos veces).
    const annual = withClass(h, ANNUAL_ONLY_CLASS).filter((t) => t.includes("de descuento"));
    expect(annual).toEqual(["Pagando el año tenés 15 % de descuento y, en Consultorio y Clínica, el sitio web bonificado."]);
    const monthly = withClass(h, MONTHLY_ONLY_CLASS).filter((t) => t.includes("Precios de lista"));
    expect(monthly).toEqual([`Precios de lista, mes a mes. ${legend}`]);
    for (const t of [...annual, ...monthly]) expect(t.match(/Pagando el año/g) ?? []).toHaveLength(1);
    // Va después del interruptor.
    expect(h.indexOf('role="switch"')).toBeLessThan(h.indexOf("el sitio web bonificado"));
  });

  it("[GA-WA2-ZF3-4] sin descuento anual, la leyenda del sitio sola y en los dos modos", () => {
    const h = section(PRICED, { offer: offerWith({ annualDiscountPct: 0 }) });
    expect(text(h)).toContain("Pagando el año, el sitio web va bonificado en Consultorio y Clínica.");
    expect(withClass(h, ANNUAL_ONLY_CLASS).join(" | ")).not.toContain("el sitio web va bonificado en");
    expect(withClass(h, MONTHLY_ONLY_CLASS).join(" | ")).not.toContain("el sitio web va bonificado en");
  });

  it("Consultorio y Clínica: bonificado pagando el año; con «Pagar mensual», el precio del Sitio", () => {
    const h = section(PRICED);
    for (const plan of ["CONSULTORIO", "CLINICA"]) {
      const r = row(h, plan);
      expect(withClass(r, ANNUAL_ONLY_CLASS), plan).toContain("+ Sitio web bonificado");
      expect(withClass(r, MONTHLY_ONLY_CLASS), plan).toContain("Sitio web: $ 149.000 por única vez");
    }
  });

  it("Individual no entra en la oferta: el Sitio a $ 149.000 por única vez en los dos modos", () => {
    const r = row(section(PRICED), "INDIVIDUAL");
    expect(text(r)).not.toContain("bonificado");
    expect(text(r)).toContain("Sitio web: $ 149.000 por única vez");
    expect(withClass(r, ANNUAL_ONLY_CLASS).join(" | ")).not.toContain("Sitio web");
    expect(withClass(r, MONTHLY_ONLY_CLASS).join(" | ")).not.toContain("Sitio web");
  });

  it("con la oferta apagada no hay leyenda, pastilla ni bloque de oferta", () => {
    const off = offerWith({ launch: { enabled: false } });
    const h = section(PRICED, { offer: off });
    expect(text(h)).not.toContain("bonificado");
    expect(text(h)).not.toContain("Oferta lanzamiento");
    const model = buildPricing(PRICED, off, undefined, undefined, "anual");
    expect(model.offerOn).toBe(false);
    expect(renderToStaticMarkup(<OfferBand model={model} offer={off} />)).toBe("");
  });

  it("el bloque de oferta dice para quién, qué incluye y hasta cuándo; la vigencia, solo si hay fechas", () => {
    const model = buildPricing(PRICED, OFFER_DEFAULTS, undefined, undefined, "anual");
    const band = text(renderToStaticMarkup(<OfferBand model={model} offer={OFFER_DEFAULTS} />));
    expect(band).toContain("Pagando el año, tu sitio web va bonificado");
    expect(band).toContain("Para quién: planes Consultorio y Clínica, pagando el año al empezar.");
    expect(band).toContain("Qué incluye: el nivel Sitio, que vale $ 149.000 por única vez.");
    expect(band).toContain("Hasta cuándo lo tenés: mientras tu suscripción esté paga.");
    expect(band).not.toContain("Vigencia");
    const dated = offerWith({ launch: { startsOn: "2026-12-01", endsOn: "2027-01-31" } });
    const m2 = buildPricing(PRICED, dated, undefined, "2026-12-15", "anual");
    expect(text(renderToStaticMarkup(<OfferBand model={m2} offer={dated} />))).toContain("Vigencia: del 01/12/2026 al 31/01/2027.");
    // Vencida: no se anuncia.
    expect(buildPricing(PRICED, dated, undefined, "2027-02-01", "anual").offerOn).toBe(false);
  });
});

describe("[GA-WEB2-PRE9] el interruptor «Pagar mensual» funciona sin JS de React", () => {
  it("ningún archivo de la sesión es cliente ni usa estado, efectos o handlers", () => {
    for (const f of OWN_TS) {
      const src = noComments(read(f));
      expect(src, f).not.toMatch(/["']use client["']/);
      expect(src, f).not.toMatch(/\buse(State|Effect|Reducer|Ref|Transition)\b|\bon(Click|Change|Toggle|Input)=/);
    }
  });

  it("es un checkbox con rol de interruptor y nombre accesible, apagado por defecto (abre en anual)", () => {
    const h = section(PRICED);
    const input = h.match(/<input[^>]*role="switch"[^>]*>/)?.[0] ?? "";
    expect(input).toContain('type="checkbox"');
    expect(input).toContain('aria-label="Pagar mensual"');
    expect(input).not.toMatch(/\bchecked\b/);
    const id = input.match(/id="([^"]+)"/)?.[1];
    expect(id).toBeTruthy();
    // Dos rótulos para el mismo control, uno por modo. [HF-WEB1] Antes los dos decían «Pagar mensual» y con el
    // interruptor en el año parecía elegido el mensual (prod, 29-nov): ahora cada uno dice el modo que se ve.
    const labels = [...h.matchAll(new RegExp(`<label for="${id}"[^>]*>([^<]*)</label>`, "g"))];
    expect(labels.map((m) => m[1])).toEqual(["Pago anualizado", "Pago mensual"]);
  });

  it("los dos modos conviven en el HTML y el CSS muestra uno con :has(), dentro del ámbito", () => {
    const h = section(PRICED);
    expect(h).toContain(`class="${PRICING_SCOPE_CLASS} `);
    expect(withClass(h, ANNUAL_ONLY_CLASS).length).toBeGreaterThan(6);
    expect(withClass(h, MONTHLY_ONLY_CLASS).length).toBeGreaterThan(6);
    const css = noComments(read("components/marketing/pricing/pricing.module.css")).replace(/\s+/g, " ");
    expect(css).toContain(".scope:not(:has(.bill:checked)) .mMes { display: none; }");
    expect(css).toContain(".scope:has(.bill:checked) .mAnio { display: none; }");
  });

  it("sin :has() queda el modo anual y el interruptor se esconde (nunca los dos precios a la vez)", () => {
    const css = noComments(read("components/marketing/pricing/pricing.module.css")).replace(/\s+/g, " ");
    // Las reglas con :has() viven dentro de @supports: sueltas, un navegador sin soporte descarta la regla entera.
    expect(css).toMatch(/@supports selector\(:has\(\*\)\) \{ \.scope:not\(:has\(\.bill:checked\)\)/);
    expect(css).toMatch(/@supports not selector\(:has\(\*\)\) \{ \.mMes, \.sw \{ display: none; \} \}/);
    // Ninguna regla con :has() queda fuera de esos dos bloques: dos selectores y las dos condiciones de @supports.
    expect(css.match(/:has\(/g)).toHaveLength(4);
  });

  it("en /precios el ámbito envuelve también a la comparación, que sigue al interruptor", async () => {
    const h = await fullPage();
    const scopeAt = h.indexOf(`class="${PRICING_SCOPE_CLASS}"`);
    expect(scopeAt).toBeGreaterThan(-1);
    const table = h.slice(h.indexOf("<table"), h.indexOf("</table>"));
    expect(scopeAt).toBeLessThan(h.indexOf("<table"));
    expect(withClass(table, ANNUAL_ONLY_CLASS)).toEqual(["Bonificado pagando el año", "Bonificado pagando el año"]);
    expect(withClass(table, MONTHLY_ONLY_CLASS)).toEqual(["$ 149.000 por única vez", "$ 149.000 por única vez"]);
  });
});

describe("[GA-WEB2-PRE10] GA4: atributos de la taxonomía cerrada, sin JS propio", () => {
  const valid = (rule: GaRule, v: string) =>
    rule.kind === "enum" ? rule.values.includes(v) : rule.kind === "token" ? GA_TOKEN_RE.test(v) : /^\d+$/.test(v);

  /** Todo elemento con `data-ga-event` → [evento, { param: valor }]. */
  const events = (h: string) =>
    [...h.matchAll(/<[a-z]+[^>]*\sdata-ga-event="([^"]+)"[^>]*>/g)].map((m) => {
      const params = Object.fromEntries([...m[0].matchAll(/\sdata-ga-(?!event)([a-z-]+)="([^"]*)"/g)].map((p) => [p[1].replace(/-/g, "_"), p[2]]));
      return [m[1], params] as [string, Record<string, string>];
    });

  it("todo data-ga-* de la página existe en GA_EVENT_SPEC y su valor cumple la regla", async () => {
    const all = events(await fullPage());
    expect(all.length).toBeGreaterThan(10);
    for (const [name, params] of all) {
      const spec = (GA_EVENT_SPEC as Record<string, Record<string, GaRule>>)[name];
      expect(spec, name).toBeTruthy();
      for (const [k, v] of Object.entries(params)) {
        expect(spec[k], `${name}.${k}`).toBeTruthy();
        expect(valid(spec[k], v), `${name}.${k}=${v}`).toBe(true);
      }
    }
  });

  it("pricing_toggle: en los rótulos (no en el input), cada uno con el período al que lleva", () => {
    const h = section(PRICED);
    const toggles = events(h).filter(([n]) => n === "pricing_toggle");
    expect(toggles.map(([, p]) => p)).toEqual([
      { period: "mensual", location: "precios" },
      { period: "anual", location: "precios" },
    ]);
    // El que se ve pagando el año lleva a mensual, y al revés.
    expect(h).toMatch(new RegExp(`<label[^>]*class="[^"]*\\b${ANNUAL_ONLY_CLASS}\\b[^"]*"[^>]*data-ga-period="mensual"`));
    expect(h).toMatch(new RegExp(`<label[^>]*class="[^"]*\\b${MONTHLY_ONLY_CLASS}\\b[^"]*"[^>]*data-ga-period="anual"`));
    // Con el atributo en el input el clic del rótulo contaría doble y el período no seguiría al estado.
    expect(h.match(/<input[^>]*>/g)?.join("")).not.toContain(GA_EVENT_ATTR);
  });

  it("select_plan: un link al alta por plan y por modo, con plan y período", () => {
    const h = section(PRICED);
    const picks = events(h).filter(([n]) => n === "select_plan").map(([, p]) => `${p.plan}/${p.period}/${p.location}`);
    expect(picks).toEqual([
      "individual/anual/precios",
      "individual/mensual/precios",
      "consultorio/anual/precios",
      "consultorio/mensual/precios",
      "clinica/anual/precios",
      "clinica/mensual/precios",
    ]);
    for (const plan of ["INDIVIDUAL", "CONSULTORIO", "CLINICA"]) {
      const links = [...row(h, plan).matchAll(/<a[^>]*data-ga-event="select_plan"[^>]*>([^<]*)<\/a>/g)];
      expect(links.map((m) => m[1]), plan).toEqual(["Creá tu cuenta", "Creá tu cuenta"]);
      for (const m of links) {
        expect(m[0], plan).toContain('href="/signup"');
        expect(m[0], plan).toContain(`aria-describedby="plan-${plan.toLowerCase()}"`);
      }
    }
    // Libre no se elige: se consulta.
    expect(row(h, "LIBRE")).not.toContain("select_plan");
    // En la home, otra ubicación (un token).
    expect(events(section(PRICED, { variant: "teaser" })).every(([, p]) => p.location === "home_precios")).toBe(true);
  });

  it("preguntas: <details> nativo con el id corto de la pregunta, nunca su texto", () => {
    const items = pricingFaqItems({ stage: "anual", discountPct: 10, offerOn: true, maxSeats: 10, billingMode: "mp", hasTransfer: true });
    expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
    for (const it of items) expect(it.id, it.id).toMatch(GA_TOKEN_RE);
    const h = renderToStaticMarkup(<PricingFaq items={items} />);
    const details = [...h.matchAll(/<details[^>]*>/g)].map((m) => m[0]);
    expect(details).toHaveLength(items.length);
    // La primera abre desplegada y NO se mide: un <details open> dispara `toggle` al montarse.
    expect(details[0]).toContain("open");
    expect(details[0]).not.toContain(GA_FAQ_ATTR);
    details.slice(1).forEach((d, i) => {
      expect(d).toContain(`${GA_FAQ_ATTR}="${items[i + 1].id}"`);
      expect(d).toContain(`${gaParamAttr("location")}="precios"`);
      expect(d).not.toContain("open");
    });
  });
});

describe("[GA-WEB2-PRE11] variantes: full (la página) y teaser (la home)", () => {
  it("full: trae el h1, avisa que abre sobre fondo claro y no linkea a sí misma", () => {
    const h = section(PRICED);
    expect(h.match(/<h1/g)).toHaveLength(1);
    expect(h).toMatch(/<h1 id="precios-title"/);
    expect(text(h)).toContain("Planes y precios");
    expect(h).toMatch(/^<section[^>]*data-hd="claro"/);
    expect(h).not.toContain("Comparar los planes en detalle");
    expect(h).not.toMatch(/^<section id="precios"/);
  });

  it("teaser: section#precios con h2, sin h1, y el link a /precios", () => {
    const h = section(PRICED, { variant: "teaser" });
    expect(h).toMatch(/^<section id="precios" aria-labelledby="precios-title"/);
    expect(h).toMatch(/<h2 id="precios-title"/);
    expect(h.match(/<h1/g)).toBeNull();
    expect(h).not.toContain("data-hd");
    const more = linkTag(h, "Comparar los planes en detalle");
    expect(more).toContain('href="/precios"');
    expect(more).toContain('data-ga-event="cta_click"');
    expect(more).toContain('data-ga-cta="ver_precios"');
    // Mismos renglones y mismos montos que la página.
    expect(withClass(row(h, "CONSULTORIO"), ANNUAL_ONLY_CLASS)[0]).toBe("$ 67.065");
    expect(h.match(/data-plan="/g)).toHaveLength(4);
  });

  it("los cuatro planes, en el orden del catálogo, con sus cupos", () => {
    const h = section(PRICED);
    expect([...h.matchAll(/data-plan="([A-Z]+)"/g)].map((m) => m[1])).toEqual(["INDIVIDUAL", "CONSULTORIO", "CLINICA", "LIBRE"]);
    expect(text(row(h, "INDIVIDUAL"))).toContain("1 usuario");
    expect(text(row(h, "CONSULTORIO"))).toContain("Hasta 5 usuarios");
    expect(text(row(h, "CLINICA"))).toContain("Hasta 10 usuarios");
    // «Un punto por persona»: 1, 5 y 10.
    for (const [plan, n] of [["INDIVIDUAL", 1], ["CONSULTORIO", 5], ["CLINICA", 10]] as const)
      expect(row(h, plan).match(/<i><\/i>/g), plan).toHaveLength(n);
  });
});

describe("[GA-WEB2-PRE12] funciones por plan desde la matriz real (Salas desde Consultorio)", () => {
  const flagsOff: PricingFlags = { onlinePayments: false, tvDisplay: false };
  const cells = (label: string, flags = flagsOff) => {
    const cmp = buildCompare(PRICED, OFFER_DEFAULTS, flags, undefined, "anual");
    const r = cmp.groups.flatMap((g) => g.rows).find((x) => x.label.startsWith(label));
    if (!r) throw new Error(`no hay fila «${label}»`);
    return r.cells.map((c) => c.kind);
  };

  it("columnas: Individual, Consultorio, Clínica y Libre", () => {
    expect(buildCompare(PRICED, OFFER_DEFAULTS, undefined, undefined, "anual").columns.map((c) => `${c.label} · ${c.seats}`)).toEqual([
      "Individual · 1 usuario",
      "Consultorio · hasta 5",
      "Clínica · hasta 10",
      "Libre · a medida",
    ]);
  });

  it("Salas desde Consultorio; sala de espera desde Clínica; el núcleo en todos", () => {
    expect(cells("Salas")).toEqual(["no", "yes", "yes", "yes"]);
    expect(cells("Sala de espera")).toEqual(["no", "no", "yes", "yes"]);
    expect(cells("Agenda compartida")).toEqual(["no", "yes", "yes", "yes"]);
    expect(cells("Agenda por profesional")).toEqual(["yes", "yes", "yes", "yes"]);
    expect(cells("Reportes")).toEqual(["yes", "yes", "yes", "yes"]);
    expect(cells("Plantillas de plan")).toEqual(["no", "yes", "yes", "yes"]);
  });

  it("las celdas coinciden con modulesFor (si un módulo cambia de plan, la tabla se mueve sola)", () => {
    const has = (plan: (typeof SAAS_PLANS)[number], vertical: "GENERAL" | "KINESIOLOGY", m: Parameters<ReadonlySet<string>["has"]>[0]) =>
      (modulesFor({ vertical, plan, publicBookingEnabled: true, ...NO_MODULE_OVERRIDES }) as ReadonlySet<string>).has(m);
    expect(cells("Salas")).toEqual(SAAS_PLANS.map((p) => (has(p, "GENERAL", "salas") ? "yes" : "no")));
    expect(cells("Sala de espera")).toEqual(SAAS_PLANS.map((p) => (has(p, "GENERAL", "salaEspera") ? "yes" : "no")));
    expect(cells("Planes de tratamiento")).toEqual(SAAS_PLANS.map((p) => (has(p, "KINESIOLOGY", "planes") ? "yes" : "no")));
    expect(cells("Plantillas de plan")).toEqual(SAAS_PLANS.map((p) => (has(p, "KINESIOLOGY", "plantillas") ? "yes" : "no")));
  });

  it("el renglón de cada plan cuenta lo que suma, también desde la matriz", () => {
    const h = section(PRICED);
    expect(text(row(h, "INDIVIDUAL"))).toContain("Para atender solo: agenda, turnos online, historia clínica, cobros y reportes.");
    expect(text(row(h, "CONSULTORIO"))).toContain("Para un equipo. Suma la agenda compartida y las salas del consultorio.");
    expect(text(row(h, "CLINICA"))).toContain("Suma la sala de espera con llamado de pacientes.");
    expect(text(row(h, "CLINICA"))).not.toContain("salas del consultorio");
  });

  it("cobros online y pantalla de TV, solo con su flag (apagados en prod)", () => {
    const off = text(renderToStaticMarkup(<PlanCompare compare={buildCompare(PRICED, OFFER_DEFAULTS, flagsOff, undefined, "anual")} />));
    expect(off).not.toContain("Mercado Pago");
    expect(off).not.toContain("pantalla de TV");
    const on = { onlinePayments: true, tvDisplay: true };
    const withFlags = text(renderToStaticMarkup(<PlanCompare compare={buildCompare(PRICED, OFFER_DEFAULTS, on, undefined, "anual")} />));
    expect(withFlags).toContain("Señas y pagos online con Mercado Pago");
    expect(withFlags).toContain("Sala de espera con llamado y pantalla de TV");
    expect(text(row(section(PRICED, { flags: on }), "CLINICA"))).toContain("Suma la sala de espera con llamado y la pantalla de TV.");
  });

  it("la tabla es una tabla: encabezados de columna y de fila, y texto para el tilde y la raya", () => {
    const h = renderToStaticMarkup(<PlanCompare compare={buildCompare(PRICED, OFFER_DEFAULTS, undefined, undefined, "anual")} />);
    expect(h.match(/<th scope="col"/g)).toHaveLength(5);
    expect(h.match(/<th scope="row"/g)!.length).toBeGreaterThan(15);
    expect(h).toContain("<caption");
    expect(h).toContain(">Incluido<");
    expect(h).toContain(">No incluido<");
    // Pestañas del celular: un radio por plan, Consultorio elegido.
    const radios = [...h.matchAll(/<input type="radio"[^>]*>/g)].map((m) => m[0]);
    expect(radios).toHaveLength(4);
    expect(radios.map((r) => /checked/.test(r))).toEqual([false, true, false, false]);
    expect(new Set(radios.map((r) => r.match(/name="([^"]+)"/)?.[1])).size).toBe(1);
  });

  it("sin planes que comparar no hay tabla", () => {
    expect(renderToStaticMarkup(<PlanCompare compare={buildCompare([], OFFER_DEFAULTS)} />)).toBe("");
  });
});

describe("[GA-WEB2-PRE13] la página: estática, indexable (SEO-1) y completa", () => {
  it("force-static con revalidate de 1 h, como la home", () => {
    expect(page.dynamic).toBe("force-static");
    expect(page.revalidate).toBe(3600);
    const src = noComments(read("app/(marketing)/precios/page.tsx")) + noComments(read("app/(marketing)/precios/precios-content.tsx"));
    expect(src).not.toMatch(/next\/headers|cookies\(|headers\(|searchParams|getSessionUser|session-user|getActor/);
  });

  it("metadata desde el registro (pageMetadata): título, descripción, canónica y OG; indexable desde SEO-1 (sin robots propio)", () => {
    const m = page.metadata as Metadata;
    const route = findMarketingRoute("/precios")!;
    expect(m.robots).toBeUndefined();
    expect(m.title).toEqual({ absolute: expect.stringContaining(route.title) });
    expect(m.description).toBe(route.description);
    expect(String(m.alternates?.canonical)).toMatch(/\/precios$/);
    expect(m.openGraph?.url).toBe(m.alternates?.canonical);
    // SEO-1 (corrida 5): indexable; la página no escribe su propio `robots` (lo cruza `[GA-LOAD-ZF4-6]`).
    expect(read("app/(marketing)/precios/page.tsx")).not.toMatch(/robots:\s*\{\s*index:\s*false\b/);
    expect(route.indexable).toBe(true);
  });

  it("un h1, el marco del sitio y las secciones en el orden del diseño", async () => {
    const h = await fullPage();
    expect(h.match(/<h1/g)).toHaveLength(1);
    expect(h).toContain('<main id="main"');
    expect(h).toContain('data-surface="marketing"');
    const order = ["precios-title", "oferta-title", "sitio-web-title", "comparacion-title", "preguntas-title", "cierre-title"].map((id) =>
      h.indexOf(`id="${id}"`)
    );
    expect(order.every((n) => n > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // Los hijos directos del envoltorio (PageEnter) son las secciones: lo pide su contrato.
    const inner = h.slice(h.indexOf("data-page-enter"));
    expect(inner.slice(inner.indexOf(">") + 1)).toMatch(/^<section/);
  });

  it("el Sitio en tres niveles: Base incluido, Sitio $ 149.000 por única vez y Sitio PRO a presupuesto por contacto", async () => {
    const h = await fullPage();
    const tiers = text(h.slice(h.indexOf('id="sitio-web"'), h.indexOf('id="comparacion"')));
    expect(tiers).toContain("Incluido en todos los planes Base");
    expect(tiers).toContain("$ 149.000 por única vez Sitio");
    expect(tiers).toContain("A presupuesto Sitio PRO");
    expect(linkTag(h, "Pedí tu presupuesto")).toContain('href="/contacto?motivo=sitio-pro"');
  });

  it("CTA principal «Creá tu cuenta» → /signup, y el contacto", async () => {
    const h = await fullPage();
    const end = h.slice(h.indexOf('id="cierre"'), h.indexOf("</main>"));
    const signup = linkTag(end, "Creá tu cuenta");
    expect(signup).toContain('href="/signup"');
    expect(signup).toContain('data-ga-cta="probar_gratis"');
    const contact = linkTag(end, "Escribinos");
    expect(contact).toContain('href="/contacto"');
    expect(contact).toContain('data-ga-cta="contacto"');
  });

  it("sin precios cargados (prod hoy) la página se arma igual, con «Consultá»", async () => {
    const h = await fullPage(false);
    expect(h.match(/<h1/g)).toHaveLength(1);
    expect(text(h).match(/Consultá/g)).toHaveLength(3);
    expect(h).not.toContain('role="switch"');
    expect(h).toContain("<table");
  });
});

describe("[GA-WEB2-PRE14] preguntas de precios: solo lo que hoy es cierto", () => {
  const base = { stage: "anual", discountPct: 10, offerOn: true, maxSeats: 10, hasTransfer: true } as const;

  it("con el cobro apagado (prod hoy) no hay «¿Cómo pago?»", () => {
    const qs = pricingFaqItems({ ...base, billingMode: "off" }).map((i) => i.q);
    expect(qs).toEqual([
      "¿Cómo funciona el pago anual?",
      "¿Qué pasa con el Sitio bonificado si dejo de pagar?",
      "¿Puedo cambiar de plan?",
      "¿Los precios incluyen impuestos?",
      "¿Y si somos más de diez?",
    ]);
  });

  it("«¿Cómo pago?» sigue al modo de cobro, y la transferencia solo si hay a dónde transferir", () => {
    const answer = (billingMode: "manual" | "mp", hasTransfer = true) =>
      pricingFaqItems({ ...base, billingMode, hasTransfer }).find((i) => i.id === "como-pago")?.a ?? "";
    expect(answer("manual")).toContain("pago manual");
    expect(answer("mp")).toContain("Mercado Pago");
    expect(answer("mp")).toContain("transferencia");
    expect(answer("mp", false)).not.toContain("transferencia");
  });

  it("el pago anual nombra el descuento que rige; sin oferta no se habla del Sitio bonificado", () => {
    const annual = (pct: number) => pricingFaqItems({ ...base, discountPct: pct, billingMode: "off" })[0].a.replace(/\s+/g, " ");
    expect(annual(10)).toContain("con 10 % de descuento sobre el precio mensual");
    expect(annual(15)).toContain("con 15 % de descuento");
    expect(annual(0)).not.toContain("descuento");
    expect(pricingFaqItems({ ...base, offerOn: false, billingMode: "off" }).map((i) => i.id)).not.toContain("sitio-bonificado");
  });
});

describe("[GA-WEB2-PRE15] ningún claim prohibido", () => {
  it("los archivos de la sesión están en el alcance del guard y no marcan nada", () => {
    const scope = publicCopyFiles();
    for (const f of OWN_TS) {
      expect(existsSync(join(ROOT, f)), f).toBe(true);
      expect(scope, f).toContain(f);
    }
    const hits = OWN_TS.flatMap((f) => findClaims(f, read(f)));
    expect(hits, hits.join("\n")).toEqual([]);
  });

  it("la página no promete días de prueba (llegan con BIL) ni «sin tarjeta»", async () => {
    for (const priced of [true, false]) {
      const t = text(await fullPage(priced)).toLowerCase();
      for (const bad of ["días gratis", "dias gratis", "prueba gratis", "días de prueba", "sin tarjeta", "probá", "gratis"])
        expect(t, `${bad} (${priced})`).not.toContain(bad);
    }
  });

  it("sin cifras inventadas: el único porcentaje es el del descuento anual, y ningún superlativo", async () => {
    const t = text(await fullPage());
    const pcts = [...t.matchAll(/(\d+)\s?%/g)].map((m) => m[1]);
    expect(pcts.length).toBeGreaterThan(0);
    expect(new Set(pcts)).toEqual(new Set([String(OFFER_DEFAULTS.annualDiscountPct)]));
    expect(t).not.toMatch(/\+\s?\d+\s+(consultorios|profesionales|pacientes)|el más usado|líder|n\.º\s?1|número uno|mejor sistema/i);
    expect(t).not.toMatch(/IVA|sin impuestos/);
    expect(t).toContain("Precios finales en pesos argentinos.");
  });

  it("vocabulario: «Mercado Pago» completo y nunca «reembolso», «cupón» ni «preferencia»", async () => {
    const t = text(await fullPage());
    expect(t).not.toMatch(/reembolso|cupón|preferencia|\bMP\b/i);
  });
});

describe("[GA-WEB2-PRE16] superficie pública: sin imports prohibidos ni estilos fuera de contrato", () => {
  it("los archivos de la sesión caen en las entradas del ratchet de superficies públicas (`public-surface-imports`)", () => {
    // `DIR_PREFIXES` y `COMPONENT_ENTRY_DIRS` de ese test: el grupo de la marca y `components/marketing`.
    for (const f of OWN_TS.filter((x) => !x.startsWith("lib/")))
      expect(f.startsWith("app/(marketing)/") || f.startsWith("components/marketing/"), f).toBe(true);
    const ratchet = read("tests/unit/public-surface-imports.test.ts");
    expect(ratchet).toContain('"app/(marketing)/"');
    expect(ratchet).toContain('"components/marketing"');
  });

  it("no alcanzan framer, lib/motion*, toast, modal, drawer, confirm ni UIProviders (directo ni transitivo)", () => {
    const FORBIDDEN_FILES = [
      "lib/motion.ts",
      "lib/motion-features.ts",
      "components/providers/ui-providers.tsx",
      "components/ui/toast.tsx",
      "components/ui/confirm-dialog.tsx",
      "components/ui/confirm-dialog-panel.tsx",
      "components/ui/drawer.tsx",
      "components/ui/modal.tsx",
    ];
    const cache: SpecCache = new Map();
    const violations = OWN_TS.flatMap((e) =>
      forbiddenReach(e, { isForbiddenFile: (f) => FORBIDDEN_FILES.includes(f), forbiddenPackages: ["framer-motion"] }, cache)
    );
    expect(violations, fmtViolations(violations)).toEqual([]);
  });

  it("las únicas islas que monta la página son las del sistema (PageEnter y Reveal)", () => {
    const src = noComments(read("app/(marketing)/precios/precios-content.tsx"));
    const local = [...src.matchAll(/from "(@\/components\/[^"]+)"/g)].map((m) => m[1]);
    expect(local.sort()).toEqual(["@/components/marketing/page-enter", "@/components/marketing/pricing", "@/components/marketing/reveal"]);
    for (const f of OWN_TS) expect(noComments(read(f)), f).not.toMatch(/matchMedia|next\/dynamic|next\/script|dangerouslySetInnerHTML/);
  });

  it("estilos: sin hex, sin backdrop-filter, sin Google Fonts, sin cortes crudos de tier y solo tokens que existen", () => {
    const tokens = new Set(Array.from(read("app/globals.css").matchAll(/(--[a-z0-9-]+)\s*:/gi), (m) => m[1]));
    for (const f of OWN_CSS) {
      const css = noComments(read(f));
      expect(css, f).not.toMatch(/#[0-9a-f]{3,8}\b/i);
      expect(css, f).not.toMatch(/backdrop-filter|fonts\.googleapis|@import/);
      expect(css, f).not.toMatch(/\((?:max|min)-width:\s*10(?:23|24)(?:\.\d+)?px\)/);
      for (const m of css.matchAll(/var\((--[a-z0-9-]+)/gi)) expect(tokens.has(m[1]), `${f}: ${m[1]}`).toBe(true);
      // Sin variables propias: una que no esté en globals.css rompe `[P0-S04a] tokens inexistentes`.
      expect(css.match(/^\s*--[a-z0-9-]+\s*:/gim), f).toBeNull();
    }
  });

  it("movimiento: las transiciones se apagan con movimiento reducido y nada queda oculto sin JS", () => {
    for (const f of OWN_CSS) {
      const css = noComments(read(f));
      expect(css, f).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
      // Lo único que se esconde con `display` es el modo que no está elegido y las pestañas del celular en escritorio.
      expect(css, f).not.toMatch(/visibility:\s*hidden/);
    }
    const h = section(PRICED);
    // Las entradas van por `rv()` / `rise()`: llevan el atributo que la isla busca (sin isla, se ve todo).
    expect(h.match(/data-rv=""/g)!.length).toBeGreaterThanOrEqual(5);
  });
});
