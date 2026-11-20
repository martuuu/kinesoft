/**
 * [GA-OFE-K1..K8] Contratos puros de OFE (plan «GA» §5.9, diseño `wip-20/ga-c6-design.md` §3.1-§3.2, C-OFE1/4/9/10):
 * `lib/saas-offer-logic.ts` y el respaldo de `lib/marketing/offer.ts`.
 *
 * Por qué: la oferta deja de ser una constante y pasa a salir de la fila `'default'` de `SaasOfferConfig` (M41). Lo que
 * se publica como precio sale de acá, así que se fija:
 *   - la etapa sale de `annualPublic` y el respaldo es siempre «lista» (ante la duda no se publica un precio anual);
 *   - la fila sembrada por M41 produce EXACTAMENTE el modelo de precios que la página publicaba con las constantes;
 *   - una columna `DATE` se lee con los getters UTC (`toARDateKey` la correría un día para atrás), en cualquier TZ;
 *   - la vista previa de Plataforma usa la misma aritmética entera que `/precios` (C-OFE10).
 */
import { afterEach, describe, expect, it } from "vitest";
import { FALLBACK_PUBLIC_OFFER, OFFER_DEFAULTS, PRICING_STAGE } from "@/lib/marketing/offer";
import {
  dateFromKey,
  dbDateKey,
  launchBoundaryToday,
  offerPreviewRows,
  publicOfferOf,
  sameOfferValue,
  uniformTrialDays,
} from "@/lib/saas-offer-logic";
import type { OfferConfigRow } from "@/lib/saas-offer-types";
import { buildCompare, buildPricing } from "@/components/marketing/pricing/model";
import { defaultPublicPlans } from "@/lib/saas-plans-public";
import { toARDateKey } from "@/lib/datetime-ar";

/** La fila tal como la deja M41 (todos los DEFAULT). */
const SEEDED: OfferConfigRow = {
  annualDiscountPct: 15,
  sitePriceCents: 14_900_000,
  annualPublic: false,
  launchEnabled: true,
  launchStartsOn: null,
  launchEndsOn: null,
  launchPlans: ["CONSULTORIO", "CLINICA"],
};

const ORIGINAL_TZ = process.env.TZ;
afterEach(() => {
  process.env.TZ = ORIGINAL_TZ;
});

describe("[GA-OFE-K1] publicOfferOf: la etapa sale de annualPublic", () => {
  it("false → «lista», true → «anual»", () => {
    expect(publicOfferOf(SEEDED)?.stage).toBe("lista");
    expect(publicOfferOf({ ...SEEDED, annualPublic: true })?.stage).toBe("anual");
  });

  it("un plan desconocido se descarta y los repetidos quedan una vez", () => {
    const r = publicOfferOf({ ...SEEDED, launchPlans: ["CLINICA", "PREMIUM", "CLINICA", "LIBRE", "CONSULTORIO"] });
    expect(r?.offer.launch.plans).toEqual(["CLINICA", "CONSULTORIO"]);
  });

  it("las fechas se publican como día YYYY-MM-DD; una fila fuera de rango no se publica (null → respaldo)", () => {
    const r = publicOfferOf({ ...SEEDED, launchStartsOn: dateFromKey("2026-12-01"), launchEndsOn: dateFromKey("2027-01-31") });
    expect(r?.offer.launch).toMatchObject({ startsOn: "2026-12-01", endsOn: "2027-01-31" });
    expect(publicOfferOf({ ...SEEDED, annualDiscountPct: 51 })).toBeNull();
    expect(publicOfferOf({ ...SEEDED, annualDiscountPct: 10.5 })).toBeNull();
    expect(publicOfferOf({ ...SEEDED, sitePriceCents: -1 })).toBeNull();
  });
});

describe("[GA-OFE-K2] el respaldo es «lista»", () => {
  it("FALLBACK_PUBLIC_OFFER = OFFER_DEFAULTS en etapa «lista»", () => {
    expect(FALLBACK_PUBLIC_OFFER.stage).toBe("lista");
    expect(FALLBACK_PUBLIC_OFFER.offer).toEqual(OFFER_DEFAULTS);
    expect(PRICING_STAGE).toBe("lista");
  });
});

describe("[GA-OFE-K3] la fila sembrada publica lo mismo que las constantes de hoy", () => {
  it("mismo offer, misma etapa y el mismo modelo de precios y comparativa", () => {
    const seeded = publicOfferOf(SEEDED);
    expect(seeded).not.toBeNull();
    if (!seeded) return;
    expect(seeded.offer).toEqual(OFFER_DEFAULTS);
    expect(seeded.stage).toBe(PRICING_STAGE);
    const plans = defaultPublicPlans();
    const today = "2026-11-21";
    expect(buildPricing(plans, seeded.offer, undefined, today, seeded.stage)).toEqual(
      buildPricing(plans, OFFER_DEFAULTS, undefined, today, PRICING_STAGE)
    );
    expect(buildCompare(plans, seeded.offer, undefined, today, seeded.stage)).toEqual(
      buildCompare(plans, OFFER_DEFAULTS, undefined, today, PRICING_STAGE)
    );
  });
});

describe("[GA-OFE-K4] dbDateKey: una columna DATE se lee igual en cualquier TZ del host", () => {
  for (const tz of ["UTC", "America/Argentina/Buenos_Aires"]) {
    it(`TZ=${tz}: ida y vuelta, y la medianoche UTC de Prisma no corre de día`, () => {
      process.env.TZ = tz;
      for (const key of ["2026-01-01", "2026-12-31", "2027-02-28", "2028-02-29"]) {
        expect(dbDateKey(dateFromKey(key))).toBe(key);
      }
      // Así llega una columna DATE desde Prisma: medianoche UTC.
      const fromPrisma = new Date("2026-12-31T00:00:00.000Z");
      expect(dbDateKey(fromPrisma)).toBe("2026-12-31");
      // El error que se evita: en hora de Argentina esa medianoche es el día anterior.
      expect(toARDateKey(fromPrisma)).toBe("2026-12-30");
    });
  }
});

describe("[GA-OFE-K5] uniformTrialDays", () => {
  it("14/14/14 → 14; 14/0/0 → null; 0/0/0 → null; Libre no cuenta; falta uno → null", () => {
    const rows = (i: number, c: number, k: number, l = 0) => [
      { plan: "INDIVIDUAL" as const, trialDays: i },
      { plan: "CONSULTORIO" as const, trialDays: c },
      { plan: "CLINICA" as const, trialDays: k },
      { plan: "LIBRE" as const, trialDays: l },
    ];
    expect(uniformTrialDays(rows(14, 14, 14))).toBe(14);
    expect(uniformTrialDays(rows(30, 30, 30, 0))).toBe(30);
    expect(uniformTrialDays(rows(14, 14, 14, 90))).toBe(14);
    expect(uniformTrialDays(rows(14, 0, 0))).toBeNull();
    expect(uniformTrialDays(rows(0, 0, 0))).toBeNull();
    expect(uniformTrialDays(rows(14, 14, 14).filter((r) => r.plan !== "CLINICA"))).toBeNull();
  });
});

describe("[GA-OFE-K6] vista previa de Plataforma con la aritmética de /precios", () => {
  const LIST = [
    { plan: "INDIVIDUAL" as const, label: "Individual", priceCents: 2_990_000 },
    { plan: "CONSULTORIO" as const, label: "Consultorio", priceCents: 7_990_000 },
    { plan: "CLINICA" as const, label: "Clínica", priceCents: 13_990_000 },
    { plan: "LIBRE" as const, label: "Libre", priceCents: null },
  ];

  it("con 10 %: $ 322.920 / $ 862.920 / $ 1.510.920 por año y $ 26.910 / $ 71.910 / $ 125.910 por mes; Libre y sin precio no van", () => {
    const rows = offerPreviewRows(LIST, 10);
    expect(rows.map((r) => r.plan)).toEqual(["INDIVIDUAL", "CONSULTORIO", "CLINICA"]);
    expect(rows.map((r) => r.annualTotalCents)).toEqual([32_292_000, 86_292_000, 151_092_000]);
    expect(rows.map((r) => r.monthlyEquivalentCents)).toEqual([2_691_000, 7_191_000, 12_591_000]);
    expect(rows.map((r) => r.savingsCents)).toEqual([3_588_000, 9_588_000, 16_788_000]);
    expect(rows.map((r) => r.monthlyCents)).toEqual([2_990_000, 7_990_000, 13_990_000]);
  });

  it("con 15 % y un precio con centavos: todo entero y equivalente × 12 ≥ total", () => {
    const rows = offerPreviewRows([{ plan: "INDIVIDUAL", label: "Individual", priceCents: 2_990_001 }], 15);
    expect(rows).toHaveLength(1);
    const r = rows[0];
    for (const v of [r.annualTotalCents, r.monthlyEquivalentCents, r.savingsCents]) expect(Number.isInteger(v)).toBe(true);
    expect(r.monthlyEquivalentCents * 12).toBeGreaterThanOrEqual(r.annualTotalCents);
    expect(r.annualTotalCents + r.savingsCents).toBe(2_990_001 * 12);
  });
});

describe("[GA-OFE-K7] launchBoundaryToday", () => {
  const offer = (startsOn: string | null, endsOn: string | null, enabled = true) => ({
    ...OFFER_DEFAULTS,
    launch: { ...OFFER_DEFAULTS.launch, enabled, startsOn, endsOn },
  });

  it("verdadero el día de inicio y el día siguiente al fin; falso el resto y con la oferta apagada", () => {
    const o = offer("2026-12-01", "2026-12-31");
    expect(launchBoundaryToday(o, "2026-12-01")).toBe(true);
    expect(launchBoundaryToday(o, "2027-01-01")).toBe(true);
    expect(launchBoundaryToday(o, "2026-12-31")).toBe(false);
    expect(launchBoundaryToday(o, "2026-12-15")).toBe(false);
    expect(launchBoundaryToday(offer("2026-02-01", "2028-02-28"), "2028-02-29")).toBe(true);
    expect(launchBoundaryToday(offer(null, null), "2026-12-01")).toBe(false);
    expect(launchBoundaryToday(offer("2026-12-01", "2026-12-31", false), "2026-12-01")).toBe(false);
  });
});

describe("[GA-OFE-K8] sameOfferValue", () => {
  it("los mismos planes en otro orden es «sin cambios»; otro tipo u otro valor, no", () => {
    const a = { kind: "LAUNCH_OFFER" as const, launchEnabled: true, launchStartsOn: null, launchEndsOn: null, launchPlans: ["CONSULTORIO", "CLINICA"] as const };
    expect(sameOfferValue(a, { ...a, launchPlans: ["CLINICA", "CONSULTORIO"] })).toBe(true);
    expect(sameOfferValue(a, { ...a, launchPlans: ["CLINICA"] })).toBe(false);
    expect(sameOfferValue(a, { ...a, launchEndsOn: "2026-12-31" })).toBe(false);
    expect(sameOfferValue({ kind: "ANNUAL_DISCOUNT", annualDiscountPct: 15 }, { kind: "ANNUAL_DISCOUNT", annualDiscountPct: 15 })).toBe(true);
    expect(sameOfferValue({ kind: "ANNUAL_DISCOUNT", annualDiscountPct: 15 }, { kind: "SITE_PRICE", sitePriceCents: 15 })).toBe(false);
    expect(sameOfferValue({ kind: "TRIAL_DAYS", plan: "INDIVIDUAL", trialDays: 30 }, { kind: "TRIAL_DAYS", plan: "CLINICA", trialDays: 30 })).toBe(false);
  });
});
