/**
 * [SRZ-FX3] B8 · selector de KPIs fijados con el scope de ingresos (SR-D5I).
 *
 * Antes la Secretaria (`revenueScope: "none"`) podía fijar "Ingresos del mes"
 * desde los dos pickers (el "+ Agregar" de la fila y Ajustes del menú de
 * perfil): la KPI nunca se dibuja para ella, así que si fijaba solo esa la fila
 * quedaba vacía. Y el PRACTITIONER veía "Ingresos del mes" en el picker pero
 * "Tus ingresos del mes" en la KPI. Se montan los pickers reales con
 * `renderToStaticMarkup`; se mockean solo la action (red), el router y Tweaks.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";

vi.mock("@/lib/preferences", () => ({ updateUserPreferences: vi.fn() }));
// PL-Z: el menú de perfil monta el switch del propio turnero (server action: red).
vi.mock("@/lib/practitioner-public", () => ({ setPractitionerPublicBooking: async () => ({ ok: true, data: { enabled: true } }) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
}));
// [CF3-ZF4b] «Ajustes» arranca con la paleta efectiva (`t.palette`), así que el mock la trae.
vi.mock("@/components/layout/tweaks-context", () => ({ useTweaks: () => ({ t: { palette: "sky" }, set: () => {} }) }));

// PF1.1-dashboard: los dos pickers viven en su propio módulo (los bajan con `next/dynamic` el botón y el menú).
import { PinKpiModal } from "@/components/dashboard/pin-kpi-modal";
import { SettingsModal } from "@/components/global/settings-modal";
import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import { ToastProvider } from "@/components/ui/toast";
import { modulesFor } from "@/lib/tenant-modules";
import { DEFAULT_PREFERENCES, type KpiKey } from "@/lib/preferences-constants";
import {
  KPI_OPTIONS,
  NO_PLANS_DEFAULT_PINNED_KPIS,
  effectivePinnedKpis,
  kpiOptionsFor,
  pinnableKpis,
} from "@/lib/dashboard-kpi-options";

/** CF5-ZF3: los dos pickers guardan con `useSaveAction`, que pide el `ToastProvider` (lo monta `UIProviders`). */
const renderToast = (el: ReactElement) => renderToStaticMarkup(<ToastProvider>{el}</ToastProvider>);

const pinned: KpiKey[] = ["activePatients", "monthRevenue", "todayCount"];
const noop = () => {};

const pinModal = (scope: "tenant" | "own" | "none") =>
  renderToast(<PinKpiModal open currentPinned={pinned} onClose={noop} revenueScope={scope} />);
const settings = (scope: "tenant" | "own" | "none") =>
  renderToast(
    <SettingsModal preferences={{ ...DEFAULT_PREFERENCES, pinnedKpis: pinned }} onClose={noop} revenueScope={scope} />
  );

describe("kpiOptionsFor / pinnableKpis (puros)", () => {
  it("tenant = KPI_OPTIONS sin cambios (OWNER/ADMIN/BILLING ven lo de siempre)", () => {
    expect(kpiOptionsFor("tenant")).toEqual(KPI_OPTIONS);
  });
  it("own: misma lista, ingresos rotulados 'Tus ingresos del mes'", () => {
    const opts = kpiOptionsFor("own");
    expect(opts.map((o) => o.key)).toEqual(KPI_OPTIONS.map((o) => o.key));
    expect(opts.find((o) => o.key === "monthRevenue")?.label).toBe("Tus ingresos del mes");
  });
  it("none: sin la opción de ingresos", () => {
    expect(kpiOptionsFor("none").some((o) => o.key === "monthRevenue")).toBe(false);
    expect(kpiOptionsFor("none")).toHaveLength(KPI_OPTIONS.length - 1);
  });
  it("pinnableKpis saca del borrador lo que el rol no puede ver (no cuenta para el tope de 6)", () => {
    expect(pinnableKpis(pinned, "none")).toEqual(["activePatients", "todayCount"]);
    expect(pinnableKpis(pinned, "own")).toEqual(pinned);
    expect(pinnableKpis(pinned, "tenant")).toEqual(pinned);
  });
});

describe("PinKpiModal (+ Agregar)", () => {
  it("Secretaria (none): no ofrece ingresos y el contador no cuenta la KPI oculta", () => {
    const html = pinModal("none");
    expect(html).not.toContain("Ingresos del mes");
    expect(html).not.toContain("ingresos");
    // [CF5-D8] rótulo nuevo (antes «Pacientes activos»).
    expect(html).toContain("Pacientes con plan en curso");
    expect(html).toContain("2 de 6 seleccionados");
  });
  it("PRACTITIONER (own): 'Tus ingresos del mes'", () => {
    const html = pinModal("own");
    expect(html).toContain("Tus ingresos del mes");
    expect(html).toContain("3 de 6 seleccionados");
  });
  it("tenant: 'Ingresos del mes' como siempre", () => {
    const html = pinModal("tenant");
    expect(html).toContain("Ingresos del mes");
    expect(html).not.toContain("Tus ingresos");
  });
});

describe("SettingsModal (Ajustes del menú de perfil)", () => {
  // EV1-A: el picker de Ajustes usa los módulos del consultorio, igual que el «+ Agregar» de la fila.
  it("[EV1-A] Clínica general: sin KPIs de planes y con la fila default de General preseleccionada", () => {
    const html = renderToast(
      <TenantModulesProvider modules={modulesFor({ vertical: "GENERAL", plan: "CLINICA", publicBookingEnabled: false, moduleGrants: [], moduleRevokes: [] })}>
        <SettingsModal preferences={DEFAULT_PREFERENCES} onClose={noop} revenueScope="tenant" />
      </TenantModulesProvider>
    );
    expect(html).not.toContain("Planes en curso");
    expect(html).not.toContain("Cerca del alta");
    expect(html).toContain("Pacientes atendidos");
    expect(html).toContain("Turnos esta semana");
  });

  it("Secretaria (none): no ofrece ingresos", () => {
    const html = settings("none");
    expect(html).not.toContain("ngresos del mes");
    expect(html).toContain("Turnos de hoy");
  });
  it("PRACTITIONER (own): 'Tus ingresos del mes'", () => {
    expect(settings("own")).toContain("Tus ingresos del mes");
  });
  it("tenant: 'Ingresos del mes'", () => {
    const html = settings("tenant");
    expect(html).toContain("Ingresos del mes");
    expect(html).not.toContain("Tus ingresos");
  });
});

describe("[CF5-ZF3] sin `plans.manage` (ZB-11 y handoff CF5-D 4)", () => {
  const PLAN_LABELS = ["Planes en curso", "Cerca del alta", "Pacientes con plan en curso"];

  it("[CF5-ZF3-11a] kpiOptionsFor sin seesPlans: fuera las tres de planes; en General «Pacientes atendidos» se queda", () => {
    const kine = kpiOptionsFor("none", undefined, false).map((o) => o.key);
    expect(kine).not.toContain("activePrograms");
    expect(kine).not.toContain("nearingDischarge");
    expect(kine).not.toContain("activePatients");
    const general = kpiOptionsFor(
      "none",
      modulesFor({ vertical: "GENERAL", plan: "CLINICA", publicBookingEnabled: false, moduleGrants: [], moduleRevokes: [] }),
      false
    );
    expect(general.find((o) => o.key === "activePatients")?.label).toBe("Pacientes atendidos");
  });

  it("[CF5-ZF3-11b] la fila default de Kine sin plans.manage no queda en una sola tarjeta; lo elegido a mano se respeta", () => {
    expect(effectivePinnedKpis(DEFAULT_PREFERENCES.pinnedKpis, "none", undefined, false)).toEqual(
      pinnableKpis(NO_PLANS_DEFAULT_PINNED_KPIS, "none", undefined, false)
    );
    expect(effectivePinnedKpis(["weekSessions", "activePrograms"], "none", undefined, false)).toEqual(["weekSessions"]);
    // Con plans.manage, lo de antes.
    expect(effectivePinnedKpis(DEFAULT_PREFERENCES.pinnedKpis, "tenant")).toEqual(DEFAULT_PREFERENCES.pinnedKpis);
  });

  it("[CF5-ZF3-11c] «+ Agregar» y «Ajustes» no ofrecen KPIs de planes con seesPlans=false", () => {
    const add = renderToast(<PinKpiModal open currentPinned={pinned} onClose={noop} revenueScope="none" seesPlans={false} />);
    const adj = renderToast(<SettingsModal preferences={DEFAULT_PREFERENCES} onClose={noop} revenueScope="none" seesPlans={false} />);
    for (const html of [add, adj]) {
      for (const l of PLAN_LABELS) expect(html).not.toContain(l);
      expect(html).toContain("Turnos de hoy");
    }
    // «N de 6» no cuenta lo oculto: de [activePatients, monthRevenue, todayCount] solo queda «Turnos de hoy».
    expect(add).toContain("1 de 6 seleccionados");
    // Control: con seesPlans (default) se ofrecen.
    expect(renderToast(<PinKpiModal open currentPinned={pinned} onClose={noop} revenueScope="none" />)).toContain(
      "Pacientes con plan en curso"
    );
  });

  it("[CF5-ZF3-3] los dos pickers: «Guardar» con `busy` del hook y el error en un role=alert (sin `disabled` por pending)", async () => {
    const fs = await import("node:fs");
    for (const f of ["components/dashboard/pin-kpi-modal.tsx", "components/global/settings-modal.tsx"]) {
      const src = fs.readFileSync(f, "utf8");
      expect(src, f).toContain("useSaveAction({ errorTo: \"inline\" })");
      expect(src, f).toMatch(/busy=\{save\.isBusy\(\)\} busyText="Guardando…"/);
      expect(src, f).not.toContain("useTransition");
    }
  });
});
