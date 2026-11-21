import { describe, it, expect, vi, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [PF1.1-config] Bundle y pulido de Configuración (brief PF §3, C-PF2/C-PF4/C-PF5).
 *  - Ningún panel entra estático en `configuracion-client.tsx` (cada pestaña es un chunk de `next/dynamic`).
 *  - Encabezado con `PageHeader`, pestañas en sentence case con teclado de tablist (una sola parada de Tab).
 *  - General: sin jerga de rol ni «Tweaks» (C3), datos en una columna < 640 (C4), selects con foco visible.
 *  - Servicios: la fila es un botón (antes `<li onClick>`, sin teclado) y el conteo en singular/plural (C6).
 * Componentes reales; se mockean solo las server actions (red), `next/navigation` y `next/dynamic`.
 */
const { dynamicLoads } = vi.hoisted(() => ({ dynamicLoads: [] as Promise<unknown>[] }));
vi.mock("next/dynamic", () => ({
  default: (loader: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
    let Loaded: React.ComponentType<Record<string, unknown>> | null = null;
    dynamicLoads.push(loader().then((C) => (Loaded = C)));
    return function DynamicMock(props: Record<string, unknown>) {
      return Loaded ? <Loaded {...props} /> : null;
    };
  },
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/configuracion",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T,>(fn: T) => fn };
});
vi.mock("@/lib/tenant-settings", () => ({
  setSharedPatientView: async () => ({ ok: true, data: undefined }),
  updateTenantBasics: async () => ({ ok: true, data: undefined }),
  setBusinessHours: async () => ({ ok: true, data: undefined }),
  setPublicBookingEnabled: async () => ({ ok: true, data: undefined }),
}));
vi.mock("@/lib/services", () => ({
  createService: async () => ({ ok: true, data: undefined }),
  updateService: async () => ({ ok: true, data: { updatedAt: "2026-11-09T12:00:00.000Z" } }),
  deleteService: async () => ({ ok: true, data: undefined }),
}));
vi.mock("@/lib/preferences", () => ({ updateUserPreferences: async () => ({ ok: true, data: undefined }) }));
vi.mock("@/lib/practitioner-public", () => ({ setPractitionerPublicBooking: async () => ({ ok: true, data: undefined }) }));
vi.mock("@/lib/support-threads", () => ({
  listSupportThreads: async () => ({ ok: true, data: [] }),
  getSupportThread: async () => ({ ok: false, error: "x" }),
  createSupportThread: async () => ({ ok: true, data: { threadId: "t" } }),
  replySupportThread: async () => ({ ok: true, data: { messageId: "m" } }),
  markSupportThreadRead: async () => ({ ok: true, data: undefined }),
}));
vi.mock("@/lib/saas-billing", () => ({
  getBillingOverview: async () => ({ ok: false, error: "x" }),
  getReceiptUrl: async () => ({ ok: false, error: "x" }),
}));
vi.mock("@/lib/two-factor", () => ({ getStepUpOptions: async () => ({ ok: false, error: "x" }) }));

import { ConfiguracionClient } from "@/components/configuracion/configuracion-client";
import { GeneralPanel } from "@/components/configuracion/panels/general-panel";
import { ServicesPanel } from "@/components/configuracion/panels/services-panel";
import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import { TweaksProvider } from "@/components/layout/tweaks-context";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { modulesFor } from "@/lib/tenant-modules";
import type { TenantSettings } from "@/lib/tenant-settings";
import type { ServiceRow } from "@/lib/services-types";

beforeAll(async () => {
  await Promise.all(dynamicLoads);
});

const KINE = Array.from(modulesFor({ vertical: "KINESIOLOGY", plan: "CLINICA", publicBookingEnabled: false, moduleGrants: [], moduleRevokes: [] }));

const TENANT = {
  id: "t1",
  name: "Consultorio Uno",
  slug: "uno",
  legalName: null,
  taxId: null,
  sharedPatientView: false,
  businessHoursStart: 8,
  businessHoursEnd: 20,
  agendaSlotMinutes: 60,
  publicBookingEnabled: false,
  vertical: "KINESIOLOGY",
  saasPlan: "CLINICA",
  updatedAt: "2026-10-14T12:00:00.000Z",
} as unknown as TenantSettings;

function wrap(node: React.ReactNode) {
  return renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>
        <TenantModulesProvider modules={KINE} vertical="KINESIOLOGY">
          <TweaksProvider>{node}</TweaksProvider>
        </TenantModulesProvider>
      </ConfirmProvider>
    </ToastProvider>
  );
}

describe("[PF1.1-config · C-PF2] paneles fuera del JS inicial", () => {
  it("configuracion-client no importa ningún panel ni el StepUpProvider de forma estática (solo `import type`)", () => {
    const src = readFileSync("components/configuracion/configuracion-client.tsx", "utf8");
    const staticImports = src
      .split("\n")
      .filter((l) => /^import\s/.test(l) && !/^import\s+type\s/.test(l))
      .join("\n");
    expect(staticImports).not.toMatch(/\.\/panels\//);
    expect(staticImports).not.toMatch(/step-up-modal/);
    // Cada pestaña tiene su loader con `import()` literal.
    expect(src.match(/import\("\.\/panels\//g)?.length ?? 0).toBeGreaterThanOrEqual(11);
  });

  it("los drawers pesados (cambio de plan, comprobante, semana del profesional) tampoco van estáticos en su panel", () => {
    const check = (file: string, mod: string) => {
      const src = readFileSync(file, "utf8");
      const statics = src.split("\n").filter((l) => /^import\s/.test(l) && !/^import\s+type\s/.test(l));
      expect(statics.join("\n")).not.toContain(mod);
      expect(src).toContain(`import("./${mod}")`);
    };
    check("components/configuracion/panels/plan-usage-panel.tsx", "plan-change-drawer");
    check("components/configuracion/panels/billing-panel.tsx", "receipt-upload-drawer");
    check("components/configuracion/panels/practitioners/schedule-editor.tsx", "week-drawer");
  });
});

describe("[PF1.1-config · C-PF5] página y pestañas", () => {
  const page = () =>
    wrap(
      <ConfiguracionClient
        role="OWNER"
        access={{ tenantAdmin: true, billing: true, team: true, sensitive: true }}
        modules={KINE}
        tenant={TENANT}
        insurers={[]}
        services={[]}
        team={[]}
        pending={[]}
        practitioners={[]}
        customConditions={[]}
        locations={[]}
        rooms={[]}
        scheduleSummary={[]}
        planUsage={null}
        supportSessions={null}
      />
    );

  it("un solo h1 (PageHeader), la pestaña inicial pintada y el tablist con nombre", () => {
    const html = page();
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toMatch(/<h1[^>]*>Configuración<\/h1>/);
    expect(html).toContain("Panel del consultorio");
    expect(html).toContain('aria-label="Secciones de Configuración"');
    // General se pinta en el primer render (SSR del dynamic): nada de esqueleto en la pestaña inicial.
    expect(html).toContain("Datos del consultorio");
  });

  // GA SET-1 (C-SET5.1): la barra es navegación, no un `tablist`: cada pestaña es un botón (todos en el orden de Tab)
  // y la activa lleva `aria-current="page"`. Reemplaza al roving tabindex de la barra vieja.
  it("sentence case, sin `tablist` y una sola pestaña marcada como actual", () => {
    const html = page();
    const tabs = Array.from(html.matchAll(/<button[^>]*data-config-tab="[^"]+"[^>]*>/g), (m) => m[0]);
    expect(tabs.length).toBeGreaterThan(5);
    expect(html).toContain(">Obras sociales<");
    expect(html).not.toContain("Obras Sociales");
    expect(html).not.toMatch(/role="tab(list)?"/);
    expect(tabs.filter((t) => t.includes('aria-current="page"'))).toHaveLength(1);
    expect(tabs.find((t) => t.includes('aria-current="page"'))).toContain('data-config-tab="general"');
  });
});

describe("[PF1.1-config · C3/C4] General", () => {
  const html = () => wrap(<GeneralPanel tenant={TENANT} admin sensitive />);

  it("sin jerga de rol ni «Tweaks»", () => {
    const h = html();
    expect(h).not.toMatch(/OWNER|ADMIN/);
    expect(h).not.toContain("Tweaks");
    // [FC-3i] Hallazgo 13 (§24.2): «ven todo» era falso desde PL-1b. [HCR-UCFG] BC2 (decisión 7): ni el rol ni la
    // opción abren la HC ajena; el copy del Titular que «ve la de todos» quedó falso.
    expect(h).toContain("La historia clínica no depende de esta opción");
    expect(h).not.toContain("ven la historia clínica de todos los pacientes");
    expect(h).not.toContain("El Titular y los administradores ven todo");
    // GA SET-1 (D-SET-12): «Mi vista de agenda» (la que remitía a «Apariencia») se fue de General.
    expect(h).not.toContain("Mi vista de agenda");
  });

  it("razón social y CUIT en la grilla que baja a una columna < 640, y los selects sin foco apagado", () => {
    const h = html();
    expect(h).toMatch(/class="[^"]*twoCol[^"]*"/);
    expect(h).not.toMatch(/outline:\s*none/);
    // Apertura, Cierre, Vista de agenda, (T3e-2c) el intervalo del tope de «Turnos por profesional» y (CF-U4) los 3 de
    // «Reglas de la agenda» (agenda, turnero y unidad de la anticipación).
    expect(h.match(/<select[^>]*class="[^"]*select[^"]*"/g)?.length).toBe(7);
  });
});

describe("[PF1.1-config · C6] Servicios", () => {
  const svc = (over: Partial<ServiceRow>): ServiceRow => ({
    id: "s1",
    name: "Kinesiología",
    description: null,
    color: "#d2e2f4",
    durationMin: 45,
    priceCents: 1500000,
    practitionerId: null,
    practitionerName: null,
    maxConcurrent: null,
    bookingsCount: 1,
    practiceId: null,
    practiceName: null,
    discipline: null,
    suggestedDiscipline: null,
    updatedAt: "2026-11-09T12:00:00.000Z",
    ...over,
  });

  it("cada fila es un botón con nombre accesible (no un <li> clickeable) y el conteo concuerda en número", () => {
    const h = wrap(
      <ServicesPanel services={[svc({}), svc({ id: "s2", name: "Osteopatía", bookingsCount: 3 })]} practitioners={[]} />
    );
    expect(h).not.toMatch(/<li[^>]*onclick/i);
    expect(h).toMatch(/<button[^>]*aria-label="Editar Kinesiología"/);
    expect(h).toContain("1 turno<");
    expect(h).toContain("3 turnos<");
    expect(h).toContain("Todos los profesionales");
  });
});
