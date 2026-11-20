import { describe, expect, it, vi } from "vitest";
// El provider de Plataforma monta el `StepUpProvider`, que trae la server action `getStepUpOptions`.
vi.mock("@/lib/two-factor", () => ({ getStepUpOptions: async () => ({ ok: false, error: "x" }) }));
vi.mock("@/lib/platform-offer", () => ({ updateOffer: vi.fn(), getOfferSettings: vi.fn(), listOfferHistory: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/plataforma/precios" }));
vi.mock("@/components/ui/toast", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => vi.fn(async () => true), useOptionalConfirm: () => vi.fn(async () => true) }));
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * [GA OFE-UP · diseño §3.5 y §8 W2] Plataforma › Precios, sección «Pago anual y oferta». Sin jsdom (molde
 * `platform-billing.test.tsx`): se renderizan los componentes reales con props; se mockean la action, el router, el
 * toast y el confirm, nunca lo que se prueba.
 */
import { OfferEditorForm, OfferHistoryList, OfferSection } from "@/components/plataforma/billing/offer-editor";
import { ANNUAL_PUBLIC_NOTICE, offerFormFor, type OfferTarget } from "@/components/plataforma/billing/offer-logic";
import { formatARS } from "@/lib/format";
import { annualMonthlyEquivalentCents } from "@/lib/marketing/offer";
import type { OfferHistoryRow, OfferSettings } from "@/lib/saas-offer-types";

const SETTINGS: OfferSettings = {
  current: {
    annualDiscountPct: 15,
    sitePriceCents: 14_900_000,
    annualPublic: false,
    launch: { enabled: true, startsOn: null, endsOn: null, plans: ["CONSULTORIO", "CLINICA"] },
  },
  pending: {
    ANNUAL_PUBLIC: { changeId: "c1", value: { kind: "ANNUAL_PUBLIC", annualPublic: true }, effectiveFrom: "2026-12-01" },
    ANNUAL_DISCOUNT: null,
    LAUNCH_OFFER: null,
    SITE_PRICE: { changeId: "c2", value: { kind: "SITE_PRICE", sitePriceCents: 16_900_000 }, effectiveFrom: "2026-12-15" },
  },
  trialDays: [
    { plan: "INDIVIDUAL", label: "Individual", trialDays: 30, pending: null },
    {
      plan: "CONSULTORIO",
      label: "Consultorio",
      trialDays: 0,
      pending: { changeId: "c3", value: { kind: "TRIAL_DAYS", plan: "CONSULTORIO", trialDays: 30 }, effectiveFrom: "2026-12-01" },
    },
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

const NOW = new Date("2026-11-21T13:00:00.000Z");
const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/&nbsp;| /g, " ").replace(/\s+/g, " ").trim();
const noop = () => {};

function formHtml(target: OfferTarget, patch: Partial<ReturnType<typeof offerFormFor>> = {}, opts: { pending?: boolean; dirty?: boolean; errors?: Record<string, string> } = {}) {
  return renderToStaticMarkup(
    <OfferEditorForm
      target={target}
      settings={SETTINGS}
      state={{ ...offerFormFor(target, SETTINGS, NOW), ...patch }}
      errors={opts.errors ?? {}}
      serverError={null}
      pending={opts.pending ?? false}
      dirty={opts.dirty ?? true}
      onChange={noop}
      onSubmit={noop}
      onCancel={noop}
    />
  );
}

describe("[GA-OFE-UP1] los cinco renglones con lo vigente y el próximo cambio", () => {
  const html = renderToStaticMarkup(<OfferSection settings={SETTINGS} />);
  const t = text(html);

  it("[GA-OFE-UP1] etapa, descuento, oferta, Sitio y días por plan, cada uno con «Cambiar»", () => {
    const rows = [...html.matchAll(/data-offer-row="([^"]+)"/g)].map((m) => m[1]);
    expect(rows).toEqual([
      "ANNUAL_PUBLIC",
      "ANNUAL_DISCOUNT",
      "LAUNCH_OFFER",
      "SITE_PRICE",
      "TRIAL_DAYS:INDIVIDUAL",
      "TRIAL_DAYS:CONSULTORIO",
      "TRIAL_DAYS:CLINICA",
    ]);
    expect((html.match(/>Cambiar</g) ?? []).length).toBe(7);
    expect(t).toContain("Apagado · el sitio muestra los precios por mes");
    expect(t).toContain("15 %");
    expect(t).toContain("Prendida · Consultorio y Clínica · sin fecha de fin");
    expect(t).toContain(`${text(formatARS(14_900_000))} por única vez`);
    expect(t).toMatch(/Días de prueba · Individual 30 días/);
    expect(t).toMatch(/Días de prueba · Clínica Sin prueba/);
  });

  it("[GA-OFE-UP1] el próximo cambio programado, con su fecha; sin pendiente no hay línea", () => {
    expect(t).toContain("Programado: Prendido desde el 01/12/2026");
    expect(t).toContain(`Programado: ${text(formatARS(16_900_000))} desde el 15/12/2026`);
    expect(t).toContain("Programado: 30 días desde el 01/12/2026");
    expect((html.match(/data-offer-pending=/g) ?? []).length).toBe(3);
  });

  it("[GA-OFE-UP1] la página monta la sección y el historial, y el encabezado lo anuncia", () => {
    const page = readFileSync(join(process.cwd(), "app/(platform)/plataforma/precios/page.tsx"), "utf8");
    expect(page).toMatch(/getOfferSettings\(\)/);
    expect(page).toMatch(/listOfferHistory\(\)/);
    expect(page).toMatch(/<OfferSection settings=\{offer\} \/>/);
    expect(page).toMatch(/<OfferHistoryList rows=\{offerHistory\} \/>/);
    expect(page).toContain("El descuento anual, la oferta, el precio del Sitio y los días de prueba también se cambian acá.");
  });
});

describe("[GA-OFE-UP2] la vista previa recalcula al cambiar el porcentaje", () => {
  it("[GA-OFE-UP2] 15 % y 20 % dan equivalentes distintos; Libre no aparece", () => {
    const at = (pct: string) => text(formHtml({ kind: "ANNUAL_DISCOUNT" }, { discountPct: pct }));
    const t15 = at("15");
    const t20 = at("20");
    expect(t15).toContain("Vista previa");
    expect(t15).toContain(text(formatARS(annualMonthlyEquivalentCents(7_990_000, 15))));
    expect(t20).toContain(text(formatARS(annualMonthlyEquivalentCents(7_990_000, 20))));
    expect(t20).not.toContain(text(formatARS(annualMonthlyEquivalentCents(7_990_000, 15))));
    expect(t15).not.toContain("Libre");
    for (const h of ["Por mes", "Se cobra por año", "Equivale por mes", "Ahorro"]) expect(t15).toContain(h);
    expect(at("60")).toContain("La vista previa aparece con un porcentaje válido.");
  });
});

describe("[GA-OFE-UP3] errores en pantalla", () => {
  it("[GA-OFE-UP3] el error de planes y el de «Hasta» se pintan en el Drawer de la oferta", () => {
    const t = text(
      formHtml({ kind: "LAUNCH_OFFER" }, { launchPlans: [] }, { errors: { launchPlans: "Elegí al menos un plan.", launchEndsOn: "«Hasta» no puede ser antes de «Desde»." } })
    );
    expect(t).toContain("Elegí al menos un plan.");
    expect(t).toContain("«Hasta» no puede ser antes de «Desde».");
    for (const p of ["Individual", "Consultorio", "Clínica"]) expect(t).toContain(p);
    expect(t).not.toContain("Libre");
  });
});

describe("[GA-OFE-UP4] el Drawer de la etapa avisa del cobro a mano", () => {
  it("[GA-OFE-UP4] aviso fijo, literal del diseño", () => {
    const t = text(formHtml({ kind: "ANNUAL_PUBLIC" }));
    expect(t).toContain(ANNUAL_PUBLIC_NOTICE);
    expect(ANNUAL_PUBLIC_NOTICE).toContain("lo cobrás a mano (transferencia y pago manual en Facturación)");
    expect(text(formHtml({ kind: "ANNUAL_DISCOUNT" }))).not.toContain("lo cobrás a mano");
  });
});

describe("[GA-OFE-UP5] dirty-guard y A4", () => {
  it("[GA-OFE-UP5] guardando: botón con aria-busy, «Guardando…» y campos apagados; sin cambios no se puede guardar", () => {
    const busy = formHtml({ kind: "SITE_PRICE" }, {}, { pending: true });
    expect(busy).toMatch(/<button[^>]*type="submit"[^>]*aria-busy="true"|<button[^>]*aria-busy="true"[^>]*type="submit"/);
    expect(text(busy)).toContain("Guardando…");
    const clean = formHtml({ kind: "SITE_PRICE" }, {}, { dirty: false });
    expect(clean).toMatch(/<button[^>]*type="submit"[^>]*disabled=""|<button[^>]*disabled=""[^>]*type="submit"/);
  });

  it("[GA-OFE-UP5] el Drawer recibe el dirty-guard, confirma antes de `save.run` y guarda por usePlatformSave", () => {
    const src = readFileSync(join(process.cwd(), "components/plataforma/billing/offer-editor.tsx"), "utf8");
    expect(src).toMatch(/<Drawer[\s\S]{0,200}?dirty=\{dirty\}/);
    expect(src).toMatch(/usePlatformSave\(/);
    expect(src.indexOf("await confirm(")).toBeGreaterThan(0);
    expect(src.indexOf("await confirm(")).toBeLessThan(src.indexOf("save.run("));
    expect(src).not.toMatch(/window\.(confirm|alert)/);
  });
});

describe("[GA-OFE-UP1] historial de la oferta", () => {
  it("[GA-OFE-UP1] de cuánto a cuánto, desde cuándo, aplicado o pendiente, la nota y el email rotulado", () => {
    const rows: OfferHistoryRow[] = [
      {
        id: "h1",
        kind: "ANNUAL_DISCOUNT",
        plan: null,
        value: { kind: "ANNUAL_DISCOUNT", annualDiscountPct: 20 },
        previous: { annualDiscountPct: 15 },
        effectiveFrom: "2026-12-01",
        appliedAt: null,
        note: "promo de verano",
        createdAt: "2026-11-21T13:00:00.000Z",
        createdByEmail: "admin@example.com",
      },
      {
        id: "h2",
        kind: "TRIAL_DAYS",
        plan: "CLINICA",
        value: { kind: "TRIAL_DAYS", plan: "CLINICA", trialDays: 30 },
        previous: { plan: "CLINICA", trialDays: 0 },
        effectiveFrom: "2026-11-21",
        appliedAt: "2026-11-21T13:00:00.000Z",
        note: null,
        createdAt: "2026-11-21T13:00:00.000Z",
        createdByEmail: null,
      },
    ];
    const t = text(renderToStaticMarkup(<OfferHistoryList rows={rows} />));
    expect(t).toContain("Descuento por pagar el año 15 % → 20 % Desde el 01/12/2026 Pendiente «promo de verano»");
    expect(t).toContain("Email de quien lo cargó: admin@example.com");
    expect(t).toMatch(/Días de prueba · Clínica Sin prueba → 30 días Desde el 21\/11\/2026 Aplicado el/);
    expect(text(renderToStaticMarkup(<OfferHistoryList rows={[]} />))).toContain("Todavía no se cambió nada de la oferta.");
  });
});
