import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";

/**
 * [CF5-R2] Editores en línea de Profesionales y «Mi agenda» con los tres estados por texto (§1d: «Sin cambios /
 * Guardando… / Guardado ✓», sin toast) y los botones de Drawer con `busy`; [CF5-R3] los lugares como link, sin «→/›».
 *
 * Render real (`renderToStaticMarkup`, sin jsdom: no hay clics). Recién montado cada editor está «Sin cambios»; los
 * estados de después de un clic los prueban `cf5-save-button` / `cf4-btn-inline-save` sobre los mismos símbolos
 * (`SaveButton`, `InlineSave`) y `cf5-save-core` la lógica del hook. Se mockean solo las server actions, `next/*` y el
 * `cache` de React (la cadena `useSaveAction` → step-up → `lib/session`).
 */
vi.mock("next/navigation", () => ({
  usePathname: () => "/configuracion",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T,>(fn: T) => fn };
});
vi.mock("@/lib/two-factor", () => ({ getStepUpOptions: async () => null }));
vi.mock("@/lib/practitioner-schedule", () => ({
  setPractitionerBookingCap: async () => ({ ok: true, data: undefined }),
  setPractitionerAgendaRules: async () => ({ ok: true, data: undefined }),
  getPractitionerSchedule: async () => null,
  savePractitionerWeek: async () => ({ ok: true, data: { version: null } }),
  listExceptions: async () => ({ ok: true, data: [] }),
  upsertException: async () => ({ ok: true, data: { id: "x" } }),
  deleteException: async () => ({ ok: true, data: undefined }),
}));
vi.mock("@/lib/practitioner-services", () => ({
  listPractitionerServices: async () => ({ ok: true, data: [] }),
  upsertPractitionerService: async () => ({ ok: true, data: undefined }),
}));
vi.mock("@/lib/practitioner-self-settings", () => ({
  setPractitionerPublicLead: async () => ({ ok: true, data: { publicMinLeadMinutes: null } }),
  hidePractitionerLeadContact: async () => ({ ok: true, data: { show: false } }),
  hidePractitionerInsuredContact: async () => ({ ok: true, data: { showContactForInsured: false } }),
  setOwnLeadContact: async () => ({ ok: true, data: { contactWhatsapp: null, show: false } }),
  setOwnInsuredContact: async () => ({ ok: true, data: { showContactForInsured: false } }),
  setOwnShowPublicPrice: async () => ({ ok: true, data: undefined }),
}));
vi.mock("@/lib/practitioner-public", () => ({ setPractitionerPublicBooking: async () => ({ ok: true, data: undefined }) }));
vi.mock("@/lib/directory-settings", () => ({ setPractitionerSpecialties: async () => ({ ok: true, data: { specialtyIds: [] } }) }));

import { PractitionerPanel, TURNERO_LINK_COPY } from "@/components/configuracion/panels/practitioners/practitioner-panel";
import { SpecialtiesEditor } from "@/components/configuracion/panels/practitioners/specialties-editor";
import { WeekDrawer } from "@/components/configuracion/panels/practitioners/week-drawer";
import { LeadContactForm } from "@/components/configuracion/panels/mi-agenda-panel";
import { SAVE_BUTTON_COPY } from "@/components/ui/save-button";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import type { TenantModule } from "@/lib/tenant-modules";
import type { ConfiguracionMiAgendaData } from "@/lib/configuracion-page-loader";
import type { LocationRow } from "@/lib/locations-schemas";

const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const wrap = (el: ReactElement, modules: TenantModule[] = ["turneroPublico"]) =>
  renderToStaticMarkup(
    <TenantModulesProvider modules={modules}>
      <ToastProvider>
        <ConfirmProvider>{el}</ConfirmProvider>
      </ToastProvider>
    </TenantModulesProvider>
  );
/** Los `<button>` con `data-save-state` (los de `SaveButton`). */
const saveButtons = (h: string) => h.match(/<button[^>]*data-save-state="[^"]*"[^>]*>[\s\S]*?<\/button>/g) ?? [];

const ROW = {
  practitionerId: "p1",
  name: "Ana Pérez",
  summary: "Lun-Vie 08:00-19:00",
  isFallback: false,
  rangeCount: 5,
  locationIds: [],
  bookingCap: { mode: "INHERIT" as const, count: null, intervalMin: null, tenant: null },
  agendaRules: { allowParallelServices: false, agendaSlotStepMin: null, publicSlotStepMin: null, tenant: { agendaSlotStepMin: null, publicSlotStepMin: null } },
  publicLead: { own: null, tenant: 60 },
};

describe("[CF5-R2] editores en línea recién montados: «Sin cambios», sin aria-busy", () => {
  // GA SET-2F (C-SET7): tope, reglas y anticipación se mudaron de Horarios a la sub-pestaña «Turnero».
  it("Profesionales › Turnero: tope, reglas y anticipación dicen «Sin cambios» (no un «Guardar …» deshabilitado)", () => {
    const h = wrap(<PractitionerPanel summary={[ROW]} locations={[]} initialSub="turnero" />);
    const pies = h.match(/<div data-inline-save[^>]*>[\s\S]*?<\/button>/g) ?? [];
    expect(pies).toHaveLength(3);
    for (const p of pies) {
      expect(p).toContain(`>${SAVE_BUTTON_COPY.noChanges}</button>`);
      expect(p).toMatch(/aria-disabled="true"/);
      expect(p).not.toContain("aria-busy");
    }
    for (const label of ["Guardar tope", "Guardar reglas", "Guardar anticipación"]) expect(h).not.toContain(label);
  });

  it("Especialidades: `SaveButton` limpio y sin el «Sin cambios» repetido en la línea de estado", () => {
    const h = wrap(
      <SpecialtiesEditor practitionerId="p1" practitionerName="Ana" catalog={[{ id: "s1", name: "Deportología" }]} initial={["s1"]} />
    );
    const [b, ...rest] = saveButtons(h);
    expect(rest).toHaveLength(0);
    expect(b).toContain('data-save-state="clean"');
    expect(b).toContain(`>${SAVE_BUTTON_COPY.noChanges}</button>`);
    expect(b).not.toContain("aria-busy");
    expect(text(h).split(SAVE_BUTTON_COPY.noChanges)).toHaveLength(2);
  });

  it("Mi agenda › «Si te piden un turno antes»: submit con `SaveButton` (antes «Guardar» + «Listo, quedó guardado.»)", () => {
    const data = {
      contactWhatsapp: "+5491123456789",
      showContactInLeadWindow: false,
      contactConsentAt: null,
    } as unknown as ConfiguracionMiAgendaData;
    const h = wrap(<LeadContactForm data={data} readOnly={false} onDirtyChange={() => {}} />);
    const [b] = saveButtons(h);
    expect(b).toMatch(/type="submit"/);
    expect(b).toContain('data-save-state="clean"');
    expect(b).toContain(`>${SAVE_BUTTON_COPY.noChanges}</button>`);
    expect(h).not.toContain("Listo, quedó guardado.");
  });
});

describe("[CF5-R3] los lugares como link, sin «Configuración → / ›»", () => {
  // GA C7 SET-1 (§2.4 `turnero.consultorio`): el interruptor de los turnos online salió de General a «Turnero y portal».
  it("link del turnero con el consultorio apagado: «Se prenden en [Turnero y portal] de Configuración»", () => {
    const h = wrap(
      <PractitionerPanel
        summary={[{ ...ROW, publicBookingEnabled: true }]}
        locations={[]}
        turnero={{ slug: "kine-sur", clinicName: "Kine Sur" }}
        initialSub="turnero"
      />,
      []
    );
    const reason = h.match(/<div[^>]*data-turnero-link-reason[^>]*>[\s\S]*?<\/div>/)?.[0] ?? "";
    expect(text(reason)).toContain(`${TURNERO_LINK_COPY.tenantOff} ${TURNERO_LINK_COPY.tenantOffWhere} Turnero y portal de Configuración.`);
    expect(reason).toContain('href="/configuracion?tab=turnero"');
    expect(reason).not.toMatch(/[→›]/);
  });

  it("Editar semana sin salas: «El plan se cambia en [Plan y uso] de Configuración»", () => {
    const loc = { id: "L1", name: "Centro", isPrimary: true, active: true } as unknown as LocationRow;
    const h = wrap(
      <WeekDrawer
        view={{ practitionerId: "p1", ranges: [], version: null, isFallback: false, tenantHours: { startMin: 480, endMin: 1200 }, roomUsage: [] }}
        practitionerId="p1"
        practitionerName="Ana"
        locations={[loc]}
        primaryLocationId="L1"
        reload={async () => null}
        onClose={() => {}}
        onSaved={() => {}}
      />,
      []
    );
    const upsell = h.match(/<div[^>]*data-rooms-upsell[^>]*>[\s\S]*?<\/div>/)?.[0] ?? "";
    expect(text(upsell)).toContain("El plan se cambia en Plan y uso de Configuración.");
    expect(upsell).toContain('href="/configuracion?tab=plan"');
    expect(upsell).not.toMatch(/[→›]/);
    // [CF5-R2] el botón principal del drawer lleva `busy` (aria-busy al guardar), no un «Guardando…» a mano.
    expect(h).toContain("Guardar horario");
  });
});
