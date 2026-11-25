import { describe, it, expect, vi, beforeAll } from "vitest";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * CF4-NAV (§31.4, «no puedo crear un servicio»): la causa real era que el profesional no tenía cómo llegar a
 * Configuración. Render real sin jsdom; se mockean solo las server actions (red) y `next/navigation`.
 *
 * [CF4-NAV2] un Profesional sin permisos ve «Configuración» en el nav (sidebar) y «Mi agenda» en los dos menús de
 *            cuenta (perfil del tablero y barra superior); quien no atiende no ve «Mi agenda».
 * [CF4-NAV3] el aviso «sin servicios» del turno nuevo manda a Mi agenda › Servicios y precios al propio profesional y a
 *            Configuración → Profesionales a quien configura.
 */
// `parseConfigTab` (controls) arrastra módulos con `cache` de React (solo existe en el build server).
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T,>(fn: T) => fn };
});
vi.mock("next/navigation", () => ({
  usePathname: () => "/agenda",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
}));
vi.mock("@/lib/practitioner-public", () => ({ setPractitionerPublicBooking: async () => ({ ok: true, data: undefined }) }));
vi.mock("@/lib/preferences", () => ({ updateUserPreferences: async () => ({ ok: true, data: undefined }) }));

import { TopbarAccountMenu, loadAccountPanel } from "@/components/layout/topbar-account-menu";
import { ProfileMenu } from "@/components/global/profile-menu";
import { Sidebar } from "@/components/layout/sidebar";
import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import { MY_AGENDA_HREF } from "@/components/layout/shell-links";
import { NotOfferedCard, ServiceSection, noServicesCopy } from "@/components/agenda/booking-modal/service-section";
import { PractitionerGrid } from "@/components/agenda/booking-modal/slot-picker";
import {
  ADMIN_SERVICES_HREF,
  SELF_SERVICES_HREF,
  servicesFixHint,
  servicesHintViewer,
} from "@/components/agenda/booking-modal/services-hint";
import { capabilitiesForMember } from "@/lib/capabilities";
import { DEFAULT_PREFERENCES } from "@/lib/preferences-constants";
import { modulesFor } from "@/lib/tenant-modules";
import { parseConfigTab } from "@/components/configuracion/controls";
import type { PractitionerSlots } from "@/lib/availability-actions-types";

const KINE = [
  ...modulesFor({ vertical: "KINESIOLOGY", plan: "CLINICA", publicBookingEnabled: true, moduleGrants: [], moduleRevokes: [] }),
];
const inTenant = (ui: ReactElement) =>
  renderToStaticMarkup(
    <TenantModulesProvider modules={KINE} vertical="KINESIOLOGY">
      {ui}
    </TenantModulesProvider>
  );
const PRACTITIONER_CAPS = [
  ...capabilitiesForMember({ role: "PRACTITIONER", clinical: true, grantSettings: false, grantBilling: false }),
];
const OWN = { practitionerId: "pr-1", enabled: true, myMp: false };
const myAgendaLink = `href="${MY_AGENDA_HREF}"`;

// [MB2-ZF1] (ZA-M1) El panel del menú de cuenta baja aparte: sin effects, se espera antes de dibujar el menú abierto.
beforeAll(async () => {
  await loadAccountPanel();
});

describe("[CF4-NAV2] el Profesional sin permisos llega a Configuración y a Mi agenda", () => {
  it("Mi agenda es la pestaña registrada de Configuración", () => {
    expect(MY_AGENDA_HREF).toBe("/configuracion?tab=mi-agenda");
    expect(parseConfigTab("mi-agenda")).toBe("mi-agenda");
  });

  it("sidebar: «Configuración» aparece con las caps reales de un Profesional sin tenant.admin", () => {
    expect(PRACTITIONER_CAPS).not.toContain("tenant.admin");
    const html = inTenant(<Sidebar caps={PRACTITIONER_CAPS} isPlatformAdmin={false} />);
    expect(html).toContain('href="/configuracion"');
    expect(html).toContain(">Configuración<");
    expect(html).not.toContain(">Diagnóstico<");
  });

  it("menú de perfil del tablero: «Mi agenda» con ficha propia; sin ficha, no", () => {
    const own = inTenant(<ProfileMenu name="Ana Pérez" preferences={DEFAULT_PREFERENCES} ownPublicBooking={OWN} defaultOpen />);
    expect(own).toContain(myAgendaLink);
    expect(own).toMatch(/data-my-agenda[^>]*>.*Mi agenda<\/a>/);
    const none = inTenant(<ProfileMenu name="Ana Pérez" preferences={DEFAULT_PREFERENCES} ownPublicBooking={null} defaultOpen />);
    expect(none).not.toContain("tab=mi-agenda");
    expect(none).not.toContain("Mi agenda");
  });

  it("menú de cuenta de la barra superior: mismo criterio", () => {
    const own = inTenant(<TopbarAccountMenu name="Ana Pérez" ownPublicBooking={OWN} defaultOpen />);
    expect(own).toContain(myAgendaLink);
    expect(own).toMatch(/data-my-agenda[^>]*>.*Mi agenda<\/a>/);
    const none = inTenant(<TopbarAccountMenu name="Ana Pérez" ownPublicBooking={null} defaultOpen />);
    expect(none).not.toContain("tab=mi-agenda");
  });
});

describe("[CF4-NAV3] aviso «sin servicios» según quién lo lee", () => {
  const SELF = servicesHintViewer(PRACTITIONER_CAPS, "pr-1");
  const OWNER = servicesHintViewer(
    [...capabilitiesForMember({ role: "OWNER", clinical: true, grantSettings: false, grantBilling: false })],
    "pr-owner"
  );
  const ASSISTANT = servicesHintViewer(
    [...capabilitiesForMember({ role: "ASSISTANT", clinical: false, grantSettings: false, grantBilling: false })],
    null
  );

  // CF5-M: el hint es un `PathHint` de `lib/path-hints.ts` (sin separadores); misma regla de a quién se linkea.
  it("servicesFixHint: propio → Servicios y precios de Mi agenda; quien configura → Profesionales; el resto sin link", () => {
    expect(SELF.canConfigure).toBe(false);
    expect(OWNER.canConfigure).toBe(true);
    expect(servicesFixHint(SELF, "pr-1")).toEqual({
      label: "Servicios y precios de Mi agenda",
      within: "Configuración",
      href: "/configuracion?tab=mi-agenda#servicios",
    });
    expect(servicesFixHint(OWNER, "pr-1")).toEqual({ label: "Profesionales", within: "Configuración", href: ADMIN_SERVICES_HREF });
    // El Titular mirando su propia agenda también va a Profesionales (configura el consultorio).
    expect(servicesFixHint(OWNER, "pr-owner").href).toBe(ADMIN_SERVICES_HREF);
    // Profesional mirando a OTRO: no puede abrir Profesionales → texto sin link.
    expect(servicesFixHint(SELF, "pr-2")).toEqual({ label: "Profesionales", within: "Configuración", href: null });
    expect(servicesFixHint(ASSISTANT, "pr-1").href).toBeNull();
    // Sin visor: falla cerrado al texto de siempre, sin link.
    expect(servicesFixHint(null, "pr-1")).toEqual({ label: "Profesionales", within: "Configuración", href: null });
    expect(ADMIN_SERVICES_HREF).toBe("/configuracion?tab=profesionales");
    expect(parseConfigTab("profesionales")).toBe("profesionales");
    expect(SELF_SERVICES_HREF.startsWith(`${MY_AGENDA_HREF}#`)).toBe(true);
  });

  const section = (viewer: ReturnType<typeof servicesHintViewer> | null) =>
    renderToStaticMarkup(
      <ServiceSection
        practitioners={[{ id: "pr-1", name: "Lucía Méndez" } as never]}
        practitionerId="pr-1"
        onPractitionerChange={() => {}}
        services={[]}
        serviceId=""
        onServiceChange={() => {}}
        viewer={viewer}
      />
    );
  const text = (html: string) => html.replace(/<[^>]+>/g, "");

  it("ServiceSection sin servicios: el propio profesional ve Mi agenda con link", () => {
    const html = section(SELF);
    expect(text(html)).toContain(noServicesCopy("Lucía Méndez", servicesFixHint(SELF, "pr-1")));
    // [CF5-ZF5-9] hallazgo 58: el texto plano sigue la misma regla que el link.
    expect(noServicesCopy("Lucía Méndez", servicesFixHint(SELF, "pr-1"))).toBe(
      "Lucía Méndez no tiene servicios habilitados. Habilitalos en Servicios y precios de Mi agenda."
    );
    expect(html).toContain(`href="${SELF_SERVICES_HREF}"`);
    expect(html).not.toContain("tab=profesionales");
  });

  it("ServiceSection sin servicios: quien configura ve Profesionales con link", () => {
    const html = section(OWNER);
    expect(text(html)).toContain(noServicesCopy("Lucía Méndez"));
    expect(html).toContain(`href="${ADMIN_SERVICES_HREF}"`);
  });

  // GA WA2 (BK-U1, invertido): la línea «no atiende este servicio (se habilita en …)» bajo el select pasó a ser la
  // tarjeta del par inválido (`NotOfferedCard`, copy de `notOfferedCopy`). El criterio del link es el mismo.
  it("NotOfferedCard (par inválido): mismo criterio", () => {
    const card = (viewer: ReturnType<typeof servicesHintViewer> | null) =>
      renderToStaticMarkup(
        <NotOfferedCard
          practitionerName="Lucía Méndez"
          practitionerId="pr-1"
          serviceName="Kinesio"
          byNames={["Luis Gómez"]}
          viewer={viewer}
        />
      );
    const self = card(SELF);
    // [CF5-ZF5-9] hallazgo 58: sin « de Configuración» cuando el rótulo ya dice dónde está.
    expect(text(self)).toContain("habilitáselo en Servicios y precios de Mi agenda.");
    expect(text(self)).not.toContain("Mi agenda de Configuración");
    const owner = card(OWNER);
    expect(text(owner)).toContain(
      "Lucía Méndez no atiende Kinesio. Lo atiende Luis Gómez: elegí uno de sus horarios abajo, o habilitáselo en Profesionales de Configuración."
    );
    expect(owner).toContain(`href="${ADMIN_SERVICES_HREF}"`);
    expect(text(owner)).not.toMatch(/[→›]/);
  });

  it("PractitionerGrid del SlotPicker: el aviso «No atiende este servicio» sigue al lector", () => {
    const data = {
      mode: "practitioner",
      dayKey: "2026-11-10",
      practitionerId: "pr-1",
      serviceId: "s-1",
      durationMin: 45,
      cap: null,
      stepMin: 15,
      serviceEnabled: false,
      acceptsInsurer: true,
      isFallbackSchedule: false,
      dayLockState: { status: "none" },
      slots: [],
    } as unknown as PractitionerSlots;
    const self = renderToStaticMarkup(
      <PractitionerGrid data={data} value={null} onPick={() => {}} insurerAsked={false} viewer={SELF} />
    );
    expect(text(self)).toContain("habilitalo en Servicios y precios de Mi agenda.");
    expect(text(self)).not.toContain("Mi agenda de Configuración");
    expect(self).toContain(`href="${SELF_SERVICES_HREF}"`);
    const owner = renderToStaticMarkup(
      <PractitionerGrid data={data} value={null} onPick={() => {}} insurerAsked={false} viewer={OWNER} />
    );
    expect(text(owner)).toContain("habilitalo en Profesionales de Configuración.");
    const legacy = renderToStaticMarkup(<PractitionerGrid data={data} value={null} onPick={() => {}} insurerAsked={false} />);
    expect(text(legacy)).toContain("habilitalo en Profesionales de Configuración.");
    expect(legacy).not.toContain("tab=profesionales");
  });
});
