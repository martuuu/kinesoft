import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import {
  ANNUAL_ONLY_CLASS,
  MONTHLY_ONLY_CLASS,
  PricingSection,
  SWITCH_ANNUAL_TEXT,
  SWITCH_MONTHLY_TEXT,
} from "@/components/marketing/pricing/pricing-section";
import { SedePage } from "@/components/sede/sede-page";
import { PrecisaSite } from "@/components/sede/sitio/precisa/precisa-site";
import { clinicSiteSchema, type ClinicSite, type ClinicSitePractitioner } from "@/lib/clinic-site-types";
import { PLAN_DEFAULTS, SAAS_PLANS } from "@/lib/saas-plans-logic";
import { toPublicPlans } from "@/lib/saas-plans-public";

/**
 * HF-WEB (hotfix post-deploy, 29-nov; pedidos de Martin sobre prod):
 *   1. el rótulo del interruptor de precios decía «Pagar mensual» en los dos modos: tiene que decir el modo actual;
 *   2. las tarjetas de profesionales de la sede y las franjas de «Semana» tenían bordes de color, degradé y sombras
 *      («de IA»): superficie lisa, foto a sangre en el tercio de arriba (o iniciales) y la info abajo.
 * Render de los componentes reales; el CSS se lee como texto (el archivo que sirve Next).
 */
const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const noComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "");
/** Cuerpo de la primera regla de nivel superior con ese selector exacto. */
const rule = (css: string, sel: string) => {
  const m = noComments(css).match(new RegExp(`(?:^|\\n)${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`));
  return m ? m[1] : "";
};

const LIST: Record<string, number | null> = { INDIVIDUAL: 2_340_000, CONSULTORIO: 7_890_000, CLINICA: 13_690_000, LIBRE: null };
const PLANS = toPublicPlans(SAAS_PLANS.map((plan) => ({ plan, ...PLAN_DEFAULTS[plan], priceCents: LIST[plan] })));
const pricing = (stage: "anual" | "lista") => renderToStaticMarkup(<PricingSection plans={PLANS} variant="teaser" stage={stage} />);

describe("[HF-WEB1] interruptor de precios: el rótulo dice el modo actual", () => {
  it("[HF-WEB1] anual (apagado) → «Pago anualizado»; mensual (prendido) → «Pago mensual»; cada rótulo con su clase de modo", () => {
    const h = pricing("anual");
    const input = h.match(/<input[^>]*role="switch"[^>]*>/)?.[0] ?? "";
    const id = input.match(/id="([^"]+)"/)?.[1];
    const labels = [...h.matchAll(new RegExp(`<label for="${id}" class="([^"]*)"[^>]*>([^<]*)</label>`, "g"))];
    expect(labels.map((m) => m[2])).toEqual([SWITCH_ANNUAL_TEXT, SWITCH_MONTHLY_TEXT]);
    expect(SWITCH_ANNUAL_TEXT).toBe("Pago anualizado");
    expect(SWITCH_MONTHLY_TEXT).toBe("Pago mensual");
    expect(labels[0][1].split(" ")).toContain(ANNUAL_ONLY_CLASS);
    expect(labels[1][1].split(" ")).toContain(MONTHLY_ONLY_CLASS);
  });

  it("[HF-WEB1b] accesible: nombre fijo «Pagar mensual» y el estado lo da el checkbox nativo (sin aria-checked/aria-pressed fijo que mienta)", () => {
    const input = pricing("anual").match(/<input[^>]*role="switch"[^>]*>/)?.[0] ?? "";
    expect(input).toContain('type="checkbox"');
    expect(input).toContain('aria-label="Pagar mensual"');
    expect(input).not.toMatch(/aria-(checked|pressed)=/);
    expect(input).not.toMatch(/\bchecked\b/);
  });

  it("[HF-WEB1c] etapa «lista»: sin interruptor, sin ninguno de los dos rótulos", () => {
    const h = pricing("lista");
    expect(h).not.toContain('role="switch"');
    expect(h).not.toContain(SWITCH_ANNUAL_TEXT);
    expect(h).not.toContain(SWITCH_MONTHLY_TEXT);
  });
});

const PHOTO = "/api/public/pro-photo/p1?v=1730800000000";
const pro = (id: string, name: string, photoUrl: string | null): ClinicSitePractitioner => ({
  id,
  name,
  specialty: "Osteopatía",
  license: "MN 12345",
  bookingUrl: `/c/tmp/booking?pro=${id}`,
  services: [{ id: `${id}-s`, name: "Osteopatía", durationMin: 45, priceCents: null, description: null }],
  hours: [{ dow: 1, startMin: 480, endMin: 780 }],
  photoUrl,
  bio: null,
});
const site = (template: "clasica" | "precisa"): ClinicSite =>
  clinicSiteSchema.parse({
    slug: "tmp",
    name: "TMP",
    palette: "tmp",
    tagline: null,
    description: null,
    logoUrl: null,
    contact: { phone: null, whatsapp: null },
    locations: [],
    openingSummary: null,
    coverages: [],
    bookingUrl: "/c/tmp/booking",
    practitioners: [pro("p1", "Lic. Ana Pérez", PHOTO), pro("p2", "Lic. Beto Gómez", null)],
    online: { bookingOpen: true },
    tier: "sitio",
    baseLayout: "partida",
    template,
    instagram: null,
    visitNote: null,
    logoBoxed: false,
    images: { baseSide: null, cover: null, gallery: [] },
  });
const articles = (h: string) => h.match(/<article[\s\S]*?<\/article>/g) ?? [];
const prosOf = (h: string) => {
  const i = h.indexOf('id="profesionales"');
  return h.slice(i, h.indexOf("</section>", i));
};

const SEDE_CSS = read("components/sede/sede.module.css");
const PRECISA_CSS = read("components/sede/sitio/precisa/precisa.module.css");

describe("[HF-WEB2] sede clásica: tarjeta con la foto en el tercio de arriba, sin bordes «de IA»", () => {
  it("[HF-WEB2] foto (opt-in ya resuelto en el DTO) a sangre antes del nombre; sin foto, iniciales en el mismo lugar", () => {
    const [ana = "", beto = ""] = articles(prosOf(renderToStaticMarkup(<SedePage site={site("clasica")} />)));
    expect(ana).toMatch(/class="[^"]*_proMedia_[^"]*" aria-hidden="true"><img class="[^"]*_proImg_[^"]*" src="\/api\/public\/pro-photo\/p1\?v=1730800000000" alt="" loading="lazy" decoding="async"\/>/);
    expect(ana.search(/_proMedia_/)).toBeLessThan(ana.indexOf("Lic. Ana Pérez</h3>"));
    expect(ana.indexOf("Lic. Ana Pérez</h3>")).toBeLessThan(ana.indexOf("Sacar turno con"));
    expect(beto).not.toContain("<img");
    expect(beto).toMatch(/_proIni_[^"]*">BG</);
    // Sin el marco con anillo e insignia de la primitiva.
    expect(read("components/sede/sede-page.tsx")).not.toMatch(/from "@\/components\/ui\/practitioner-photo"/);
  });

  it("[HF-WEB2b] CSS: recorte con cover, superficie lisa con borde fino neutro; sin barra de degradé, sin sombra", () => {
    expect(rule(SEDE_CSS, ".proImg")).toMatch(/object-fit:\s*cover/);
    expect(rule(SEDE_CSS, ".proMedia")).toMatch(/aspect-ratio:\s*3\s*\/\s*2/);
    expect(rule(SEDE_CSS, ".pro")).toMatch(/border:\s*1px solid var\(--line\)/);
    expect(rule(SEDE_CSS, ".pro")).not.toMatch(/box-shadow|gradient/);
    expect(noComments(SEDE_CSS)).not.toMatch(/\.pro::before/);
  });

  it("[HF-WEB2c] «Semana»: las franjas son renglones (sin fondo teñido ni borde izquierdo de color) y las iniciales sin anillo", () => {
    expect(rule(SEDE_CSS, ".slot")).not.toMatch(/border-left|background|box-shadow/);
    expect(rule(SEDE_CSS, ".ini")).not.toMatch(/box-shadow/);
    expect(rule(SEDE_CSS, ".day")).toMatch(/border:\s*1px solid var\(--line\)/);
  });
});

describe("[HF-WEB3] «Precisa»: tarjeta con el tercio de arriba para la foto o las iniciales", () => {
  it("[HF-WEB3] con `photoUrl` en el DTO, la foto; sin ella (hoy siempre en «Precisa»), las iniciales", () => {
    const [ana = "", beto = ""] = articles(prosOf(renderToStaticMarkup(<PrecisaSite site={site("precisa")} />)));
    expect(ana).toContain(`src="${PHOTO.replace(/&/g, "&amp;")}"`);
    expect(ana).toContain('alt=""');
    expect(ana.search(/_pMedia_/)).toBeLessThan(ana.indexOf("Lic. Ana Pérez</h3>"));
    expect(beto).not.toContain("<img");
    expect(beto).toMatch(/_ini_[^"]*">BG</);
  });

  it("[HF-WEB3b] CSS: cover, filete neutro, sin sombra; el solo no se estira a todo el ancho", () => {
    expect(rule(PRECISA_CSS, ".pImg")).toMatch(/object-fit:\s*cover/);
    expect(rule(PRECISA_CSS, ".pcard")).toMatch(/border:\s*1px solid var\(--navy-100\)/);
    expect(rule(PRECISA_CSS, ".pcard")).not.toMatch(/box-shadow|gradient/);
    expect(rule(PRECISA_CSS, ".pros[data-solo]")).toMatch(/max-width:\s*420px/);
  });
});
