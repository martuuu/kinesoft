/**
 * [GA-WEB2-HOME16..20] Precios y oferta lanzamiento EN LA HOME (plan «GA» §5.2, §2b, §2c y §5.9; sesión WEB-2 «Home»).
 * Reemplaza a los tests de `LandingPricing` (las tarjetas de la landing B de VX2-c2, que la home ya no monta).
 *
 * Por qué: la home publica plata dos veces (el resumen de precios y el bloque lima de la oferta) y las dos tienen que
 * decir lo mismo que `/precios`, que es quien manda:
 *   - el resumen es `PricingSection` en su variante `teaser` (de la sesión Precios, con sus propios tests en
 *     `ga-web2-pre-precios.test.tsx`): acá se fija que la home lo monta con el catálogo, la oferta y los flags, como
 *     `<h2>` y con su ubicación de GA4 ([HOME16], [HOME17]);
 *   - el bloque de la oferta no tiene ningún monto escrito: el precio del Sitio, los planes con la bonificación y la
 *     vigencia salen de `lib/marketing/offer.ts`. Si la oferta cambia o se apaga, el bloque cambia con ella
 *     ([HOME18], [HOME19]);
 *   - el precio regular no va tachado (decisión de Martin, §2c) y el Sitio PRO es a presupuesto ([HOME18], [HOME20]).
 * Se renderiza `HomeContent` real dentro del shell real; el catálogo sale de `toPublicPlans` (la función real). Se
 * mockean la ruta actual, la server action del formulario y los hooks de `react-dom` que el 18 estable no trae.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";

vi.mock("@/lib/db", () => ({ prismaService: {} }));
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

import { faqItems } from "@/components/landing/faq";
import { HOME_OFFER } from "@/components/marketing/home/content";
import { HomeContent } from "@/components/marketing/home/home-page";
import { MarketingShell } from "@/components/marketing/shell";
import { SIGNUP_CTA } from "@/components/marketing/site-header";
import { GA_PERIODS, GA_PLANS } from "@/lib/analytics/events";
import { formatARS as formatARSRaw } from "@/lib/format";
import { NO_FEATURE_FLAGS, type FeatureFlags } from "@/lib/marketing/modulos";
import { OFFER_DEFAULTS, annualMonthlyEquivalentCents, annualTotalCents, type MarketingOffer } from "@/lib/marketing/offer";
import { PLAN_DEFAULTS, SAAS_PLANS } from "@/lib/saas-plans-logic";
import { toPublicPlans, type PublicPlan } from "@/lib/saas-plans-public";

const PRICES: Record<string, number | null> = { INDIVIDUAL: 2_990_000, CONSULTORIO: 7_990_000, CLINICA: 13_990_000, LIBRE: null };
const plans = (priced: boolean): PublicPlan[] =>
  toPublicPlans(SAAS_PLANS.map((plan) => ({ plan, ...PLAN_DEFAULTS[plan], priceCents: priced ? PRICES[plan] : null })));

/** `formatARS` separa el signo con un espacio duro; `text()` deja espacios comunes: se compara en ese formato. */
const formatARS = (cents: number) => formatARSRaw(cents).replace(/\s/g, " ");

const TODAY = "2026-11-19";
function home({
  catalog = plans(true),
  offer = OFFER_DEFAULTS,
  flags = NO_FEATURE_FLAGS,
  today = TODAY,
}: { catalog?: readonly PublicPlan[]; offer?: MarketingOffer; flags?: FeatureFlags; today?: string } = {}): string {
  return renderToStaticMarkup(
    <MarketingShell surface="marketing">
      {/* [GA-5-ZF A1] Estos tests fijan la etapa «anual»; la «lista» (default hoy) va en `ga-5-zf.test.tsx`. */}
      <HomeContent plans={catalog} flags={flags} offer={offer} today={today} faq={faqItems({ trialDays: null, billingMode: "off" })} startedAt={1} stage="anual" />
    </MarketingShell>
  );
}
/** El tramo de HTML entre dos marcas, desde el `<` de la etiqueta que lleva la primera. */
const between = (html: string, from: string, to: string) => html.slice(html.lastIndexOf("<", html.indexOf(from)), html.lastIndexOf("<", html.indexOf(to)));
const precios = (html: string) => between(html, 'id="precios"', 'id="empezar"');
const oferta = (html: string) => between(html, 'id="oferta"', 'id="seguridad"');
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const anchors = (html: string): Record<string, string>[] =>
  [...html.matchAll(/<a\s([^>]*)>/g)].map((m) => Object.fromEntries([...m[1].matchAll(/([a-zA-Z:-]+)="([^"]*)"/g)].map((a) => [a[1], a[2]])));
const withLaunch = (launch: Partial<MarketingOffer["launch"]>, rest: Partial<MarketingOffer> = {}): MarketingOffer => ({
  ...OFFER_DEFAULTS,
  ...rest,
  launch: { ...OFFER_DEFAULTS.launch, ...launch },
});

describe("[GA-WEB2-HOME16] el resumen de precios de la home es el `teaser` de /precios", () => {
  it("[GA-WEB2-HOME16] section#precios con <h2> (el <h1> es el del hero) y un renglón por plan más el plan a medida", () => {
    const html = home();
    expect(html).toMatch(/<section id="precios" aria-labelledby="precios-title"/);
    expect(precios(html)).toMatch(/<h2 id="precios-title"/);
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
    const rows = [...precios(html).matchAll(/<li[^>]*data-plan="([A-Z]+)"/g)].map((m) => m[1]);
    expect(rows).toEqual(["INDIVIDUAL", "CONSULTORIO", "CLINICA", "LIBRE"]);
  });

  it("[GA-WEB2-HOME16] en grande el mensual equivalente pagando el año, debajo el regular y el total, al centavo", () => {
    const t = text(precios(home()));
    for (const plan of ["INDIVIDUAL", "CONSULTORIO", "CLINICA"]) {
      const list = PRICES[plan]!;
      expect(t, plan).toContain(formatARS(annualMonthlyEquivalentCents(list, OFFER_DEFAULTS.annualDiscountPct)));
      expect(t, plan).toContain(`Precio regular: ${formatARS(list)} por mes`);
      expect(t, plan).toContain(`Pagando el año: ${formatARS(annualTotalCents(list, OFFER_DEFAULTS.annualDiscountPct))} en un pago`);
    }
  });

  it("[GA-WEB2-HOME16] el interruptor «Pagar mensual» y la leyenda del sitio bonificado (§2c)", () => {
    const p = precios(home());
    expect(p).toMatch(/<input[^>]*type="checkbox"[^>]*role="switch"[^>]*aria-label="Pagar mensual"/);
    expect(text(p)).toContain("Pagando el año, el sitio web va bonificado en Consultorio y Clínica.");
    expect(text(p)).toContain("+ Sitio web bonificado");
  });

  it("[GA-WEB2-HOME16] GA4: `select_plan` con plan y período de la lista, y todo con la ubicación de la home", () => {
    const as = anchors(precios(home()));
    const picks = as.filter((a) => a["data-ga-event"] === "select_plan");
    expect(picks).toHaveLength(6); // tres planes × los dos modos del interruptor
    for (const a of picks) {
      expect(a.href).toBe(SIGNUP_CTA.href);
      expect(GA_PLANS as readonly string[]).toContain(a["data-ga-plan"]);
      expect(GA_PERIODS as readonly string[]).toContain(a["data-ga-period"]);
      expect(a["data-ga-location"]).toBe("home_precios");
    }
    const more = as.find((a) => a["data-ga-cta"] === "ver_precios");
    expect(more?.href).toBe("/precios");
    expect(more?.["data-ga-location"]).toBe("home_precios");
  });
});

describe("[GA-WEB2-HOME17] sin precio cargado no se inventa un monto", () => {
  it("[GA-WEB2-HOME17] `priceCents` null (prod hoy): «Consultá», sin interruptor y sin ningún precio de plan", () => {
    const p = precios(home({ catalog: plans(false) }));
    expect(text(p).match(/Consultá/g)).toHaveLength(3);
    expect(p).not.toContain('role="switch"');
    expect(text(p)).not.toMatch(/por mes/);
    // El único monto del bloque es el del Sitio, que no depende del catálogo.
    const amounts = text(p).match(/\$\s?[\d.]+/g) ?? [];
    expect(new Set(amounts)).toEqual(new Set([formatARS(OFFER_DEFAULTS.sitePriceCents)]));
  });

  it("[GA-WEB2-HOME17] catálogo vacío (la base no respondió en el build): la página se rinde igual, con el contacto", () => {
    const html = home({ catalog: [] });
    const rows = [...precios(html).matchAll(/<li[^>]*data-plan="([A-Z]+)"/g)].map((m) => m[1]);
    expect(rows).toEqual(["LIBRE"]);
    expect(text(precios(html))).toContain("Escribinos y te pasamos los precios.");
    // Sin planes no hay a quién bonificarle el sitio: el bloque lima cuenta el sitio, sin la oferta.
    expect(text(oferta(html))).not.toMatch(/bonificado/i);
    expect(html).toContain('id="contacto"');
  });
});

describe("[GA-WEB2-HOME18] la oferta lanzamiento: los valores salen de `lib/marketing/offer.ts`", () => {
  it("[GA-WEB2-HOME18] Sitio a su precio por única vez, bonificado pagando el año en Consultorio y Clínica", () => {
    const o = oferta(home());
    const t = text(o);
    const site = formatARS(OFFER_DEFAULTS.sitePriceCents);
    expect(site).toBe("$ 149.000");
    expect(t).toContain(HOME_OFFER.tag);
    expect(t).toContain(HOME_OFFER.headline.join(" "));
    expect(t).toContain(formatARS(0));
    expect(t).toContain(`Precio regular: ${site} por única vez`);
    expect(t).toContain("En los planes Consultorio y Clínica, pagando el año al empezar.");
    expect(t).toContain("queda bonificado mientras tu suscripción esté paga");
    // Individual no entra en la oferta (D-GA-2).
    expect(t).not.toContain("Individual");
  });

  it("[GA-WEB2-HOME18] no hay montos escritos a mano: otro precio y otros planes cambian el bloque", () => {
    const offer = withLaunch({ plans: ["CLINICA"] }, { sitePriceCents: 19_900_000 });
    const t = text(oferta(home({ offer })));
    expect(t).toContain(`Precio regular: ${formatARS(19_900_000)} por única vez`);
    expect(t).toContain(`${formatARS(19_900_000)} por única vez`);
    expect(t).not.toContain(formatARS(OFFER_DEFAULTS.sitePriceCents));
    expect(t).toContain("En los planes Clínica, pagando el año al empezar.");
    expect(t).not.toContain("Consultorio y Clínica");
  });

  it("[GA-WEB2-HOME18] el precio regular NO va tachado (§2c): ni <s>, ni <del>, ni line-through", () => {
    const html = home();
    expect(html).not.toMatch(/<s[\s>]|<del[\s>]|<strike/);
    for (const f of ["components/marketing/home/home.module.css", "components/marketing/home/offer.tsx"]) {
      expect(readFileSync(join(process.cwd(), f), "utf8").replace(/\/\*[\s\S]*?\*\//g, ""), f).not.toMatch(/line-through/);
    }
  });

  it("[GA-WEB2-HOME18] sin días de prueba y con sus dos botones medidos", () => {
    const o = oferta(home());
    expect(text(o)).not.toMatch(/días|gratis|prueba/i);
    const as = anchors(o).filter((a) => a["data-ga-event"] === "cta_click");
    expect(as.map((a) => [a.href, a["data-ga-cta"], a["data-ga-location"]])).toEqual([
      ["/precios", "ver_precios", "home_oferta"],
      [SIGNUP_CTA.href, "probar_gratis", "home_oferta"],
      ["/contacto?motivo=sitio-pro", "contacto", "home_sitio_pro"],
    ]);
  });

  it("[GA-WEB2-HOME18] vigencia: solo si la oferta tiene fechas (hoy no las tiene, D-GA-4)", () => {
    expect(text(oferta(home()))).not.toMatch(/Oferta válida|vigencia/i);
    const dated = withLaunch({ startsOn: "2026-11-01", endsOn: "2027-01-31" });
    expect(text(oferta(home({ offer: dated })))).toContain("Oferta válida del 01/11/2026 al 31/01/2027.");
  });
});

describe("[GA-WEB2-HOME19] oferta apagada o fuera de fecha: el bloque cuenta el sitio y no promete la bonificación", () => {
  const cases: [string, { offer: MarketingOffer; today?: string }][] = [
    ["apagada", { offer: withLaunch({ enabled: false }) }],
    ["todavía no empezó", { offer: withLaunch({ startsOn: "2026-12-01", endsOn: "2027-01-31" }), today: "2026-11-30" }],
    ["ya terminó", { offer: withLaunch({ startsOn: "2026-10-01", endsOn: "2026-10-31" }), today: "2026-11-01" }],
  ];

  it.each(cases)("[GA-WEB2-HOME19] %s", (_name, c) => {
    const html = home(c);
    const t = text(oferta(html));
    expect(t).not.toMatch(/bonificad|Oferta/i);
    expect(t).not.toContain(formatARS(0));
    expect(t).toContain(HOME_OFFER.tagOff);
    expect(t).toContain(HOME_OFFER.headlineOff.join(" "));
    // El sitio y sus tres niveles se siguen contando, con su precio.
    expect(t).toContain(`${formatARS(OFFER_DEFAULTS.sitePriceCents)} por única vez`);
    for (const lv of ["Base", "Sitio", "Sitio PRO"]) expect(t).toContain(lv);
    // Y los precios tampoco la anuncian.
    expect(text(precios(html))).not.toMatch(/bonificado/i);
  });
});

describe("[GA-WEB2-HOME20] el sitio en tres niveles", () => {
  it("[GA-WEB2-HOME20] Base incluido, Sitio por única vez y Sitio PRO a presupuesto, con su contacto", () => {
    const o = oferta(home());
    const levels = [...o.matchAll(/<li><h3>([\s\S]*?)<\/h3>/g)].map((m) => text(m[1]).trim());
    expect(levels).toEqual([
      `Base ${HOME_OFFER.levels.base.price}`,
      `Sitio ${formatARS(OFFER_DEFAULTS.sitePriceCents)} por única vez`,
      `Sitio PRO ${HOME_OFFER.levels.pro.price}`,
    ]);
    expect(HOME_OFFER.levels.base.price).toBe("Incluido en todos los planes");
    expect(HOME_OFFER.levels.pro.price).toBe("A presupuesto");
    expect(o).toMatch(/<a[^>]*href="\/contacto\?motivo=sitio-pro"[^>]*>Pedí tu presupuesto<\/a>/);
  });

  it("[GA-WEB2-HOME20] la escena del sitio es adorno y el bloque es el único lima de la página", () => {
    const html = home();
    expect(oferta(html)).toMatch(/data-scene="site"/);
    expect(html.match(/<section[^>]*class="[^"]*_lima_[^"]*"/g)).toHaveLength(1);
  });
});
