/**
 * [GA OFE-UP · diseño `wip-20/ga-c6-design.md` §3.5 y §8 W2] Lógica pura del editor «Pago anual y oferta» de Plataforma ›
 * Precios: estado inicial, dirty-guard, validación antes de enviar y payload exacto de `updateOffer`. El payload se pasa
 * además por `parseOfferUpdate` (la barrera real del server, `.strict()`): lo que arma el editor tiene que pasar tal cual.
 */
import { describe, expect, it } from "vitest";
import {
  buildOfferPayload,
  isOfferFormDirty,
  offerFormFor,
  offerValueText,
  previewFor,
  validateOfferForm,
  type OfferFormState,
  type OfferTarget,
} from "@/components/plataforma/billing/offer-logic";
import { parseOfferUpdate } from "@/lib/platform-offer-schemas";
import { annualMonthlyEquivalentCents, annualTotalCents } from "@/lib/marketing/offer";
import type { OfferSettings } from "@/lib/saas-offer-types";

const SETTINGS: OfferSettings = {
  current: {
    annualDiscountPct: 15,
    sitePriceCents: 14_900_000,
    annualPublic: false,
    launch: { enabled: true, startsOn: null, endsOn: null, plans: ["CONSULTORIO", "CLINICA"] },
  },
  pending: { ANNUAL_PUBLIC: null, ANNUAL_DISCOUNT: null, LAUNCH_OFFER: null, SITE_PRICE: null },
  trialDays: [
    { plan: "INDIVIDUAL", label: "Individual", trialDays: 30, pending: null },
    { plan: "CONSULTORIO", label: "Consultorio", trialDays: 0, pending: null },
    { plan: "CLINICA", label: "Clínica", trialDays: 0, pending: null },
  ],
  listPrices: [
    { plan: "LIBRE", label: "Libre", priceCents: null },
    { plan: "INDIVIDUAL", label: "Individual", priceCents: 2_990_000 },
    { plan: "CONSULTORIO", label: "Consultorio", priceCents: 7_990_000 },
    { plan: "CLINICA", label: "Clínica", priceCents: 13_990_000 },
  ],
  updatedAt: "2026-11-20T12:00:00.000Z",
};

// 21-nov 10:00 en Argentina (13:00 UTC): «rige desde» arranca en el día AR, con cualquier TZ del host.
const NOW = new Date("2026-11-21T13:00:00.000Z");
const T = {
  pub: { kind: "ANNUAL_PUBLIC" },
  pct: { kind: "ANNUAL_DISCOUNT" },
  launch: { kind: "LAUNCH_OFFER" },
  site: { kind: "SITE_PRICE" },
  trialC: { kind: "TRIAL_DAYS", plan: "CONSULTORIO" },
} as const satisfies Record<string, OfferTarget>;

const form = (t: OfferTarget, patch: Partial<OfferFormState> = {}): OfferFormState => ({ ...offerFormFor(t, SETTINGS, NOW), ...patch });

describe("[GA-OFE-UP2] vista previa del descuento", () => {
  it("[GA-OFE-UP2] recalcula con el porcentaje, con la aritmética única de lib/marketing/offer (sin Libre ni planes sin precio)", () => {
    const p15 = previewFor(SETTINGS.listPrices, "15")!;
    const p20 = previewFor(SETTINGS.listPrices, "20")!;
    expect(p15.map((r) => r.plan)).toEqual(["INDIVIDUAL", "CONSULTORIO", "CLINICA"]);
    expect(p15[1]).toMatchObject({
      monthlyCents: 7_990_000,
      annualTotalCents: annualTotalCents(7_990_000, 15),
      monthlyEquivalentCents: annualMonthlyEquivalentCents(7_990_000, 15),
    });
    expect(p20[1].annualTotalCents).toBe(annualTotalCents(7_990_000, 20));
    expect(p20[1].annualTotalCents).toBeLessThan(p15[1].annualTotalCents);
    expect(p20[1].savingsCents).toBe(7_990_000 * 12 - p20[1].annualTotalCents);
  });

  it("[GA-OFE-UP2] porcentaje inválido → sin vista previa (no una cuenta a medias)", () => {
    for (const bad of ["", "51", "1.5", "abc", "-3"]) expect(previewFor(SETTINGS.listPrices, bad), bad).toBeNull();
    expect(previewFor(SETTINGS.listPrices, "0")![0].savingsCents).toBe(0);
  });
});

describe("[GA-OFE-UP3] validación antes de enviar", () => {
  it("[GA-OFE-UP3] oferta prendida sin planes → error en los planes", () => {
    expect(validateOfferForm(T.launch, form(T.launch, { launchPlans: [] }))).toHaveProperty("launchPlans");
    // Apagada sin planes vale (la base lo admite: no hay nada que bonificar).
    expect(validateOfferForm(T.launch, form(T.launch, { launchEnabled: false, launchPlans: [] }))).toEqual({});
  });

  it("[GA-OFE-UP3] fechas invertidas → error en «Hasta»; iguales valen (inclusive)", () => {
    expect(validateOfferForm(T.launch, form(T.launch, { launchStartsOn: "2026-12-10", launchEndsOn: "2026-12-01" }))).toHaveProperty(
      "launchEndsOn"
    );
    expect(validateOfferForm(T.launch, form(T.launch, { launchStartsOn: "2026-12-10", launchEndsOn: "2026-12-10" }))).toEqual({});
    expect(validateOfferForm(T.launch, form(T.launch, { launchStartsOn: "2026-02-31" }))).toHaveProperty("launchStartsOn");
  });

  it("[GA-OFE-UP3] porcentaje, Sitio, días, vigencia y nota fuera de rango", () => {
    expect(validateOfferForm(T.pct, form(T.pct, { discountPct: "51" }))).toHaveProperty("annualDiscountPct");
    expect(validateOfferForm(T.pct, form(T.pct, { discountPct: "" }))).toHaveProperty("annualDiscountPct");
    expect(validateOfferForm(T.site, form(T.site, { sitePriceCents: null }))).toHaveProperty("sitePriceCents");
    expect(validateOfferForm(T.site, form(T.site, { sitePriceCents: 0 }))).toHaveProperty("sitePriceCents");
    expect(validateOfferForm(T.site, form(T.site, { sitePriceCents: 2_000_000_001 }))).toHaveProperty("sitePriceCents");
    expect(validateOfferForm(T.trialC, form(T.trialC, { trialDays: "91" }))).toHaveProperty("trialDays");
    expect(validateOfferForm(T.trialC, form(T.trialC, { trialDays: "90" }))).toEqual({});
    expect(validateOfferForm(T.pub, form(T.pub, { effectiveFrom: "" }))).toHaveProperty("effectiveFrom");
    expect(validateOfferForm(T.pub, form(T.pub, { note: "x".repeat(501) }))).toHaveProperty("note");
  });
});

describe("[GA-OFE-UP5] dirty-guard", () => {
  it("[GA-OFE-UP5] recién abierto no está sucio; cada tipo se ensucia solo con sus campos, la vigencia o la nota", () => {
    for (const t of Object.values(T)) expect(isOfferFormDirty(t, form(t), form(t)), t.kind).toBe(false);
    expect(isOfferFormDirty(T.pct, form(T.pct, { discountPct: "20" }), form(T.pct))).toBe(true);
    expect(isOfferFormDirty(T.pct, form(T.pct, { sitePriceCents: 1 }), form(T.pct))).toBe(false);
    expect(isOfferFormDirty(T.pub, form(T.pub, { annualPublic: true }), form(T.pub))).toBe(true);
    expect(isOfferFormDirty(T.pub, form(T.pub, { note: "lanzamiento" }), form(T.pub))).toBe(true);
    expect(isOfferFormDirty(T.pub, form(T.pub, { effectiveFrom: "2026-12-01" }), form(T.pub))).toBe(true);
    // Los planes se comparan como conjunto: reordenar no es un cambio.
    expect(isOfferFormDirty(T.launch, form(T.launch, { launchPlans: ["CLINICA", "CONSULTORIO"] }), form(T.launch))).toBe(false);
    expect(isOfferFormDirty(T.trialC, form(T.trialC, { trialDays: "30" }), form(T.trialC))).toBe(true);
  });

  it("[GA-OFE-UP5] el estado inicial es lo vigente con «rige desde» = hoy en Argentina", () => {
    const f = form(T.trialC);
    expect(f.effectiveFrom).toBe("2026-11-21");
    expect(f.trialDays).toBe("0");
    expect(form({ kind: "TRIAL_DAYS", plan: "INDIVIDUAL" }).trialDays).toBe("30");
    expect(form(T.pct).discountPct).toBe("15");
    expect(form(T.launch).launchStartsOn).toBe("");
  });
});

describe("[GA-OFE-UP6] payload exacto por tipo", () => {
  const ok = (p: Record<string, unknown>) => {
    const r = parseOfferUpdate(p);
    expect(r.ok, JSON.stringify(r)).toBe(true);
  };

  it("[GA-OFE-UP6] cada tipo manda solo sus claves, enteros y día AR, y pasa la barrera `.strict()` del server", () => {
    const pub = buildOfferPayload(T.pub, form(T.pub, { annualPublic: true, note: "  arranca  " }));
    expect(pub).toEqual({ kind: "ANNUAL_PUBLIC", annualPublic: true, effectiveFrom: "2026-11-21", note: "arranca" });
    ok(pub);

    const pct = buildOfferPayload(T.pct, form(T.pct, { discountPct: "20" }));
    expect(pct).toEqual({ kind: "ANNUAL_DISCOUNT", annualDiscountPct: 20, effectiveFrom: "2026-11-21", note: null });
    expect(Number.isInteger(pct.annualDiscountPct)).toBe(true);
    ok(pct);

    const site = buildOfferPayload(T.site, form(T.site, { sitePriceCents: 16_900_000 }));
    expect(site).toEqual({ kind: "SITE_PRICE", sitePriceCents: 16_900_000, effectiveFrom: "2026-11-21", note: null });
    ok(site);

    const trial = buildOfferPayload(T.trialC, form(T.trialC, { trialDays: "30", effectiveFrom: "2026-12-01" }));
    expect(trial).toEqual({ kind: "TRIAL_DAYS", plan: "CONSULTORIO", trialDays: 30, effectiveFrom: "2026-12-01", note: null });
    ok(trial);

    const launch = buildOfferPayload(
      T.launch,
      form(T.launch, { launchPlans: ["CLINICA", "INDIVIDUAL"], launchStartsOn: "2026-12-01", launchEndsOn: "" })
    );
    // Planes en el orden de la página (no en el del clic) y «sin fecha» = null.
    expect(launch).toEqual({
      kind: "LAUNCH_OFFER",
      launchEnabled: true,
      launchStartsOn: "2026-12-01",
      launchEndsOn: null,
      launchPlans: ["INDIVIDUAL", "CLINICA"],
      effectiveFrom: "2026-11-21",
      note: null,
    });
    ok(launch);
  });

  it("[GA-OFE-UP6] los textos del renglón y del historial leen las claves del tipo (también el `previous`)", () => {
    expect(offerValueText("ANNUAL_DISCOUNT", { annualDiscountPct: 15 })).toBe("15 %");
    expect(offerValueText("ANNUAL_PUBLIC", { annualPublic: false })).toBe("Apagado");
    expect(offerValueText("TRIAL_DAYS", { plan: "CLINICA", trialDays: 0 })).toBe("Sin prueba");
    expect(offerValueText("LAUNCH_OFFER", { launchEnabled: true, launchStartsOn: null, launchEndsOn: "2026-12-31", launchPlans: ["CONSULTORIO"] })).toBe(
      "Prendida · Consultorio · hasta el 31/12/2026"
    );
    expect(offerValueText("SITE_PRICE", null)).toBe("—");
    expect(offerValueText("SITE_PRICE", {})).toBe("—");
  });
});
