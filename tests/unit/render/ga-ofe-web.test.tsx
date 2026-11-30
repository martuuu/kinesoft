/**
 * [GA OFE-WEB · diseño `wip-20/ga-c6-design.md` §3.6 y §8 W2, C-OFE1/C-OFE4/C-OFE5] La home y `/precios` leen la oferta
 * de la base (`getPublicOffer()`, la función real) y pasan `offer` y `stage` explícitos.
 *
 * Se mockea solo lo que no es de esta sesión: la base (filas de `SaasPlanConfig` y la fila `'default'` de
 * `SaasOfferConfig`, como las devuelve Prisma: columnas `DATE` en medianoche UTC), `next/cache` (pasante), la ruta, la
 * server action del formulario, los dos hooks de `react-dom` que el 18 estable no trae y `reportError` (para afirmar
 * que la caída queda reportada). El reloj se fija con fake timers SOLO de `Date` (el `today` de la página).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({ plans: [] as Row[], offer: null as Row | null, offerFails: false }));

vi.mock("@/lib/db", () => ({
  prismaService: {
    saasPlanConfig: { findMany: async () => db.plans },
    saasOfferConfig: {
      findUnique: async () => {
        if (db.offerFails) throw new Error("base caída");
        return db.offer;
      },
    },
  },
}));
vi.mock("next/cache", () => ({ unstable_cache: (fn: unknown) => fn }));
vi.mock("next/navigation", async (orig) => ({ ...(await orig<typeof import("next/navigation")>()), usePathname: () => "/" }));
vi.mock("react-dom", async (orig) => ({
  ...(await orig<typeof import("react-dom")>()),
  useFormState: () => [null, "/"],
  useFormStatus: () => ({ pending: false, data: null, method: null, action: null }),
}));
vi.mock("@/lib/leads", () => ({ submitLeadForm: vi.fn() }));
const reported = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock("@/lib/error-report", () => ({ reportError: (kind: string) => void reported.calls.push(kind) }));

import HomePage from "@/app/page";
import MarketingLayout from "@/app/(marketing)/layout";
import { PreciosContent } from "@/app/(marketing)/precios/precios-content";
import { formatARS } from "@/lib/format";
import { annualMonthlyEquivalentCents } from "@/lib/marketing/offer";
import { PLAN_DEFAULTS, SAAS_PLANS } from "@/lib/saas-plans-logic";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const text = (h: string) =>
  h
    .replace(/<script[\s\S]*?<\/script>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;| /g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ")
    .trim();

const PRICES: Record<string, number | null> = { INDIVIDUAL: 2_990_000, CONSULTORIO: 7_990_000, CLINICA: 13_990_000, LIBRE: null };
const planRows = (trial: Partial<Record<string, number>> = {}): Row[] =>
  SAAS_PLANS.map((plan) => {
    const d = PLAN_DEFAULTS[plan];
    return {
      plan,
      label: d.label,
      priceCents: PRICES[plan],
      maxUsers: d.limits.maxUsers,
      maxProfessionals: d.limits.maxProfessionals,
      maxStaff: d.limits.maxStaff,
      trialDays: trial[plan] ?? d.trialDays,
      isPublic: d.isPublic,
      sortOrder: d.sortOrder,
    };
  });

const utcDay = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));
const offerRow = (patch: Row = {}): Row => ({
  annualDiscountPct: 15,
  sitePriceCents: 14_900_000,
  annualPublic: false,
  launchEnabled: true,
  launchStartsOn: null,
  launchEndsOn: null,
  launchPlans: ["CONSULTORIO", "CLINICA"],
  ...patch,
});

const precios = async () => renderToStaticMarkup(<MarketingLayout>{await PreciosContent()}</MarketingLayout>);
const home = async () => renderToStaticMarkup(await HomePage());

beforeEach(() => {
  // 21-nov-2026 12:00 en Argentina: `today` = "2026-11-21" con cualquier TZ del host.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-21T15:00:00.000Z"));
  db.plans = planRows();
  db.offer = offerRow();
  db.offerFails = false;
  reported.calls = [];
});
afterEach(() => {
  vi.useRealTimers();
});

describe("[GA-OFE-WEB1] etapa «anual» vs «lista»", () => {
  it("[GA-OFE-WEB1] «anual»: «Pagar mensual», el equivalente en grande, el regular sin tachar y la oferta", async () => {
    db.offer = offerRow({ annualPublic: true });
    const h = await precios();
    const t = text(h);
    // [HF-WEB1] El rótulo visible dice el modo actual («Pago anualizado»); «Pagar mensual» queda como nombre accesible.
    expect(t).toContain("Pago anualizado");
    expect(h).toContain('aria-label="Pagar mensual"');
    expect(t).toContain(text(formatARS(annualMonthlyEquivalentCents(7_990_000, 15))));
    expect(t).toContain(`Precio regular: ${text(formatARS(7_990_000))} por mes`);
    expect(h).not.toMatch(/<(s|del)>/);
    expect(t).toMatch(/Pagando el año, el sitio web va bonificado en Consultorio y Clínica/);
  });

  it("[GA-OFE-WEB1] «lista» (la fila con la etapa apagada) es el mismo render que el respaldo de antes de M41", async () => {
    const lista = await precios();
    db.offerFails = true;
    const fallback = await precios();
    expect(lista).toBe(fallback);
    const t = text(lista);
    expect(t).not.toContain("Pagar mensual");
    expect(t).not.toMatch(/bonificado/);
    expect(t).not.toContain(text(formatARS(annualMonthlyEquivalentCents(7_990_000, 15))));
  });

  it("[GA-OFE-WEB1] la home en «lista» es igual a la de antes (respaldo) y en «anual» muestra el equivalente", async () => {
    const lista = await home();
    db.offerFails = true;
    expect(await home()).toBe(lista);
    db.offerFails = false;
    db.offer = offerRow({ annualPublic: true });
    const anual = text(await home());
    expect(anual).toContain(text(formatARS(annualMonthlyEquivalentCents(7_990_000, 15))));
    expect(text(lista)).not.toContain(text(formatARS(annualMonthlyEquivalentCents(7_990_000, 15))));
  });
});

describe("[GA-OFE-WEB2] el precio del Sitio sale de la base", () => {
  it("[GA-OFE-WEB2] $ 169.000 en /precios y en la home; nunca el default de código", async () => {
    db.offer = offerRow({ annualPublic: true, sitePriceCents: 16_900_000 });
    const want = `${text(formatARS(16_900_000))} por única vez`;
    for (const t of [text(await precios()), text(await home())]) {
      expect(t).toContain(want);
      expect(t).not.toContain(text(formatARS(14_900_000)));
    }
  });

  it("[GA-OFE-WEB2] el descuento también: 20 % en la base → equivalente al 20 %", async () => {
    db.offer = offerRow({ annualPublic: true, annualDiscountPct: 20 });
    const t = text(await precios());
    expect(t).toContain(text(formatARS(annualMonthlyEquivalentCents(7_990_000, 20))));
    expect(t).not.toContain(text(formatARS(annualMonthlyEquivalentCents(7_990_000, 15))));
  });
});

describe("[GA-OFE-WEB3] las dos páginas pasan `offer` y `stage` explícitos (C-OFE1)", () => {
  it("[GA-OFE-WEB3] leen getPublicOffer y no usan los defaults de código", () => {
    const homeSrc = read("app/page.tsx");
    expect(homeSrc).toMatch(/getPublicOffer\(\)/);
    expect(homeSrc).toMatch(/offer=\{publicOffer\.offer\}/);
    expect(homeSrc).toMatch(/stage=\{publicOffer\.stage\}/);
    expect(homeSrc).not.toMatch(/OFFER_DEFAULTS|PRICING_STAGE/);

    const pre = read("app/(marketing)/precios/precios-content.tsx");
    expect(pre).toMatch(/getPublicOffer\(\)/);
    expect(pre).toMatch(/const offer = publicOffer\.offer;/);
    expect(pre).toMatch(/stageForTest \?\? publicOffer\.stage/);
    expect(pre).not.toMatch(/OFFER_DEFAULTS|PRICING_STAGE/);
    for (const call of ["<PricingSection", "buildPricing(", "buildCompare("]) {
      const at = pre.indexOf(call);
      expect(at, call).toBeGreaterThan(0);
      expect(pre.slice(at, at + 200), call).toMatch(/stage/);
    }
    // La página no pisa la etapa: la prop queda solo para los tests.
    expect(read("app/(marketing)/precios/page.tsx")).toMatch(/<PreciosContent \/>/);
  });
});

describe("[GA-OFE-WEB4] bordes de la oferta lanzamiento (día de Argentina, inclusive)", () => {
  it("[GA-OFE-WEB4] fin ayer → no se anuncia; fin hoy → sí; empieza mañana → no", async () => {
    const anounced = async (patch: Row) => {
      db.offer = offerRow({ annualPublic: true, ...patch });
      return /Pagando el año, el sitio web va bonificado en/.test(text(await precios()));
    };
    expect(await anounced({ launchEndsOn: utcDay(2026, 11, 20) })).toBe(false);
    expect(await anounced({ launchEndsOn: utcDay(2026, 11, 21) })).toBe(true);
    expect(await anounced({ launchStartsOn: utcDay(2026, 11, 22) })).toBe(false);
    expect(await anounced({ launchStartsOn: utcDay(2026, 11, 21) })).toBe(true);
  });
});

describe("[GA-OFE-WEB5] días de prueba en la home (D-OFE-10)", () => {
  it("[GA-OFE-WEB5] prueba pareja de 14 → la FAQ la nombra; despareja o en 0 → no", async () => {
    db.plans = planRows({ INDIVIDUAL: 14, CONSULTORIO: 14, CLINICA: 14 });
    expect(text(await home())).toContain("Tenés 14 días gratis en cualquier plan");
    db.plans = planRows({ INDIVIDUAL: 30, CONSULTORIO: 0, CLINICA: 0 });
    const t = text(await home());
    expect(t).not.toMatch(/días gratis|\b30 días\b/);
    db.plans = planRows({ INDIVIDUAL: 0, CONSULTORIO: 0, CLINICA: 0 });
    expect(text(await home())).not.toMatch(/días gratis/);
  });
});

describe("[GA-OFE-WEB6] base caída (C-OFE5)", () => {
  it("[GA-OFE-WEB6] la oferta no responde → «lista» con los cuatro planes, sin anual, y queda reportado", async () => {
    db.offerFails = true;
    const t = text(await precios());
    for (const label of ["Libre", "Individual", "Consultorio", "Clínica"]) expect(t).toContain(label);
    expect(t).not.toContain("Pagar mensual");
    expect(reported.calls).toContain("saas_offer.public_failed");
  });

  it("[GA-OFE-WEB6] fila ausente o que no valida (descuento 80 %) → también el respaldo", async () => {
    db.offer = null;
    expect(text(await precios())).not.toContain("Pagar mensual");
    db.offer = offerRow({ annualPublic: true, annualDiscountPct: 80 });
    expect(text(await precios())).not.toContain("Pagar mensual");
    expect(reported.calls.filter((k) => k === "saas_offer.public_failed").length).toBe(2);
  });
});
