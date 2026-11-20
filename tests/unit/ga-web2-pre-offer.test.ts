/**
 * [GA-WEB2-PRE1..4] `lib/marketing/offer.ts` (plan «GA» §5.9): los defaults de la oferta hasta M41 y la cuenta del
 * precio anual que muestra `/precios`.
 *
 * Por qué: el número grande de la página es plata publicada. Si la cuenta pasa por decimales (`precio * 0.9`) o redondea
 * para el lado equivocado, la página promete un precio que después no es el que se cobra. Acá se fija:
 *   - los montos de la decisión 2 de GA (19-nov), al centavo;
 *   - que todo sale en centavos enteros y qué pasa cuando la división no es exacta (el total, al centavo más cercano;
 *     el mensual equivalente, hacia arriba: publicado × 12 nunca da menos que el total);
 *   - la ventana de la oferta lanzamiento y a qué planes alcanza;
 *   - que el módulo sigue siendo puro (lo importan páginas estáticas y tests).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  OFFER_DEFAULTS,
  annualMonthlyEquivalentCents,
  annualSavingsCents,
  annualTotalCents,
  isLaunchOfferOn,
  siteBonusApplies,
  type MarketingOffer,
} from "@/lib/marketing/offer";

const SRC = readFileSync(join(process.cwd(), "lib/marketing/offer.ts"), "utf8");
const code = SRC.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const withLaunch = (launch: Partial<MarketingOffer["launch"]>): MarketingOffer => ({
  ...OFFER_DEFAULTS,
  launch: { ...OFFER_DEFAULTS.launch, ...launch },
});

describe("[GA-WEB2-PRE1] defaults de código hasta M41", () => {
  it("15 % anual (Martin, 21-nov), Sitio a $ 149.000 en centavos y oferta prendida en Consultorio y Clínica, sin fechas publicadas", () => {
    expect(OFFER_DEFAULTS.annualDiscountPct).toBe(15);
    expect(OFFER_DEFAULTS.sitePriceCents).toBe(14_900_000);
    expect(OFFER_DEFAULTS.launch).toEqual({ enabled: true, startsOn: null, endsOn: null, plans: ["CONSULTORIO", "CLINICA"] });
  });

  it("están congelados: una página no los puede pisar para la siguiente", () => {
    expect(Object.isFrozen(OFFER_DEFAULTS)).toBe(true);
    expect(Object.isFrozen(OFFER_DEFAULTS.launch)).toBe(true);
    expect(Object.isFrozen(OFFER_DEFAULTS.launch.plans)).toBe(true);
  });
});

describe("[GA-WEB2-PRE2] total anual y mensual equivalente, en centavos enteros", () => {
  it("los tres planes dan los montos de la decisión 2 de GA", () => {
    // [lista por mes, total del año con 10 %, mensual equivalente]
    const cases: [number, number, number][] = [
      [2_990_000, 32_292_000, 2_691_000],
      [7_990_000, 86_292_000, 7_191_000],
      [13_990_000, 151_092_000, 12_591_000],
    ];
    for (const [list, total, eq] of cases) {
      expect(annualTotalCents(list, 10), `total de ${list}`).toBe(total);
      expect(annualMonthlyEquivalentCents(list, 10), `equivalente de ${list}`).toBe(eq);
      expect(annualSavingsCents(list, 10)).toBe(list * 12 - total);
    }
  });

  it("sin el porcentaje usa el default (15)", () => {
    expect(annualTotalCents(2_990_000)).toBe(30_498_000);
    expect(annualMonthlyEquivalentCents(2_990_000)).toBe(2_541_500);
  });

  it("el total redondea al centavo más cercano cuando la cuenta no cierra", () => {
    // 3 × 12 × 90 / 100 = 32,4 → 32;  7 × 12 × 90 / 100 = 75,6 → 76.
    expect(annualTotalCents(3, 10)).toBe(32);
    expect(annualTotalCents(7, 10)).toBe(76);
    // $ 29.999,99 por mes: 2.999.999 × 12 × 90 / 100 = 32.399.989,2.
    expect(annualTotalCents(2_999_999, 10)).toBe(32_399_989);
  });

  it("el equivalente redondea hacia ARRIBA: publicado × 12 nunca da menos que el total", () => {
    // 32.399.989 / 12 = 2.699.999,08…
    expect(annualMonthlyEquivalentCents(2_999_999, 10)).toBe(2_700_000);
    for (const list of [1, 3, 7, 99, 101, 2_990_000, 2_999_999, 7_990_001, 13_990_000, 123_456_789]) {
      for (const pct of [0, 1, 7, 10, 15, 33, 50, 99, 100]) {
        const total = annualTotalCents(list, pct);
        const eq = annualMonthlyEquivalentCents(list, pct);
        expect(Number.isInteger(total) && Number.isInteger(eq), `${list} @ ${pct}`).toBe(true);
        expect(eq * 12, `${list} @ ${pct}`).toBeGreaterThanOrEqual(total);
        // …y es el entero más chico que lo cumple.
        expect((eq - 1) * 12, `${list} @ ${pct}`).toBeLessThan(total);
        expect(eq, `${list} @ ${pct}`).toBeLessThanOrEqual(list);
      }
    }
  });

  it("los bordes: sin descuento el equivalente es el de lista; con 100, cero", () => {
    expect(annualMonthlyEquivalentCents(2_990_000, 0)).toBe(2_990_000);
    expect(annualTotalCents(2_990_000, 0)).toBe(35_880_000);
    expect(annualTotalCents(2_990_000, 100)).toBe(0);
    expect(annualMonthlyEquivalentCents(0, 10)).toBe(0);
  });

  it("rechaza lo que no es un entero de centavos o un porcentaje entero de 0 a 100", () => {
    for (const bad of [29_900.5, -1, Number.NaN, Number.POSITIVE_INFINITY]) expect(() => annualTotalCents(bad, 10), String(bad)).toThrow(RangeError);
    for (const bad of [-1, 101, 9.5, Number.NaN]) expect(() => annualTotalCents(2_990_000, bad), String(bad)).toThrow(RangeError);
  });
});

describe("[GA-WEB2-PRE3] oferta lanzamiento: ventana y planes", () => {
  it("con los defaults rige, y alcanza a Consultorio y Clínica (Individual y Libre no)", () => {
    expect(isLaunchOfferOn(OFFER_DEFAULTS)).toBe(true);
    expect(isLaunchOfferOn(OFFER_DEFAULTS, "2026-11-21")).toBe(true);
    expect(siteBonusApplies(OFFER_DEFAULTS, "CONSULTORIO")).toBe(true);
    expect(siteBonusApplies(OFFER_DEFAULTS, "CLINICA")).toBe(true);
    expect(siteBonusApplies(OFFER_DEFAULTS, "INDIVIDUAL")).toBe(false);
    expect(siteBonusApplies(OFFER_DEFAULTS, "LIBRE")).toBe(false);
  });

  it("apagada o sin planes, no rige para nadie", () => {
    expect(isLaunchOfferOn(withLaunch({ enabled: false }), "2026-11-21")).toBe(false);
    expect(siteBonusApplies(withLaunch({ enabled: false }), "CLINICA", "2026-11-21")).toBe(false);
    expect(isLaunchOfferOn(withLaunch({ plans: [] }), "2026-11-21")).toBe(false);
  });

  it("con fechas: los dos extremos entran, el día anterior y el siguiente no", () => {
    const o = withLaunch({ startsOn: "2026-12-01", endsOn: "2027-01-31" });
    expect(isLaunchOfferOn(o, "2026-11-30")).toBe(false);
    expect(isLaunchOfferOn(o, "2026-12-01")).toBe(true);
    expect(isLaunchOfferOn(o, "2027-01-31")).toBe(true);
    expect(isLaunchOfferOn(o, "2027-02-01")).toBe(false);
    expect(siteBonusApplies(o, "CONSULTORIO", "2027-02-01")).toBe(false);
    // Solo fin o solo comienzo.
    expect(isLaunchOfferOn(withLaunch({ endsOn: "2026-12-31" }), "2026-12-31")).toBe(true);
    expect(isLaunchOfferOn(withLaunch({ endsOn: "2026-12-31" }), "2027-01-01")).toBe(false);
    expect(isLaunchOfferOn(withLaunch({ startsOn: "2026-12-01" }), "2026-11-30")).toBe(false);
  });

  it("con fechas y sin decir qué día es, no la da por vigente (falla cerrado) y rechaza una fecha mal escrita", () => {
    expect(isLaunchOfferOn(withLaunch({ endsOn: "2026-12-31" }))).toBe(false);
    expect(() => isLaunchOfferOn(OFFER_DEFAULTS, "21/11/2026")).toThrow(RangeError);
  });
});

describe("[GA-WEB2-PRE4] módulo puro y sin plata en coma flotante", () => {
  it("no importa nada de Next, del entorno ni de la base (solo tipos)", () => {
    const imports = [...code.matchAll(/^import\s+(type\s+)?[^;]+from\s+"([^"]+)";/gm)].map((m) => ({ type: Boolean(m[1]), from: m[2] }));
    expect(imports.every((i) => i.type), JSON.stringify(imports)).toBe(true);
    expect(code).not.toMatch(/next\/|server-only|@\/lib\/env|@\/lib\/db|process\.env/);
  });

  it("la cuenta no usa Number()*100, parseFloat, toFixed ni un factor decimal", () => {
    expect(code).not.toMatch(/Number\s*\(|parseFloat|toFixed|Math\.round/);
    // Ningún literal con coma decimal (0.9, 0.1): el descuento es un entero de puntos.
    expect(code).not.toMatch(/\d\.\d/);
  });
});
