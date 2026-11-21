/**
 * CF5-F (§32, diseño UX §2 «CF5-F») · render real (`renderToStaticMarkup`) de lo que cambió en pantalla:
 * - [CF5-F4] el pie del onboarding marca `aria-busy` + «Guardando…» en el botón principal SOLO cuando el que guarda es
 *   él (los «Agregar» de Servicios/Obras sociales/Equipo apagan el pie sin decir «Guardando…» en «Seguir»).
 * - [CF5-F5] copy sin separadores de ruta: onboarding (turnos online) y perfil público (dónde se cargan las
 *   especialidades), los dos sin link (falla cerrado: el lector no puede abrir esa pestaña desde ahí).
 * - [CF5-F6] botones con `busy` en reposo se ven como siempre (sin `aria-busy`), con el texto de siempre.
 * No hay clics en vitest: la carrera async (try/catch, compuerta) está en las piezas puras de `cf5-f-zero.test.ts`.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/onboarding",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/lib/onboarding", () => ({
  saveOnboardingClinic: vi.fn(),
  completeOnboarding: vi.fn(),
  saveOnboardingLocation: vi.fn(),
  openPendingInvitation: vi.fn(),
}));
vi.mock("@/lib/tenant-settings", () => ({ setBusinessHours: vi.fn() }));
vi.mock("@/lib/invitations", () => ({ createInvitation: vi.fn(), revokeInvitation: vi.fn() }));
vi.mock("@/lib/public-profile", () => ({
  getMyPublicProfile: vi.fn(),
  savePublicProfile: vi.fn(),
  publishPublicProfile: vi.fn(),
  withdrawPublicProfile: vi.fn(),
}));

import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { StepFooter } from "@/components/onboarding/step-nav";
import { StepClinic } from "@/components/onboarding/steps-basic";
import { PendingInvites } from "@/components/onboarding/step-team";
import { PublicProfileForm } from "@/components/account/public-profile-form";
import type { OnboardingTenant } from "@/lib/onboarding-internal";
import type { MyPublicProfile } from "@/lib/public-profile-types";

const wrap = (el: ReactElement) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>{el}</ConfirmProvider>
    </ToastProvider>
  );
const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

const TENANT: OnboardingTenant = {
  id: "t1",
  name: "Consultorio Norte",
  slug: "consultorio-norte",
  phone: null,
  whatsapp: null,
  publicEmail: null,
  businessHoursStart: 8,
  businessHoursEnd: 19,
  agendaSlotMinutes: 30,
  vertical: "KINESIOLOGY",
};

/** El `<button>` principal del pie (el último del markup). */
const lastButton = (h: string) => {
  const all = [...h.matchAll(/<button[^>]*>[\s\S]*?<\/button>/g)].map((m) => m[0]);
  return all[all.length - 1] ?? "";
};

describe("[CF5-F4] pie del onboarding: busy solo en el botón que guarda", () => {
  it("guardando el paso → «Guardando…» con aria-busy y Volver apagado", () => {
    const h = wrap(<StepFooter back={1} primaryLabel="Guardar y seguir" pending />);
    const primary = lastButton(h);
    expect(primary).toContain('aria-busy="true"');
    expect(text(primary)).toContain("Guardando…");
    expect(text(primary)).not.toContain("Guardar y seguir");
    expect(h).toMatch(/<button[^>]*disabled=""[^>]*>[\s\S]*?Volver/);
  });

  it("agregando un servicio (`busy={false}`) → «Seguir» apagado pero SIN «Guardando…» ni aria-busy", () => {
    const h = wrap(<StepFooter back={1} primaryLabel="Seguir" pending busy={false} />);
    const primary = lastButton(h);
    expect(primary).not.toContain("aria-busy");
    expect(primary).toContain('disabled=""');
    expect(text(primary)).toContain("Seguir");
  });

  it("en reposo, como siempre: sin aria-busy, habilitado, con su texto", () => {
    const primary = lastButton(wrap(<StepFooter primaryLabel="Seguir" />));
    expect(primary).not.toContain("aria-busy");
    expect(primary).not.toContain("disabled");
    expect(text(primary)).toContain("Seguir");
  });
});

describe("[CF5-F5] copy sin separadores de ruta", () => {
  it("onboarding: «Activalos en Turnero y portal de Configuración cuando termines el alta», sin link y sin «→»", () => {
    const h = wrap(<StepClinic tenant={TENANT} patientIdentity={false} legalAccepted />);
    const t = text(h);
    // GA C7 SET-1 (§2.4 `turnero.consultorio`): el interruptor de los turnos online salió de General.
    expect(t).toContain("Activalos en Turnero y portal de Configuración cuando termines el alta.");
    expect(t).not.toMatch(/Configuración\s*→/);
    // GA SET-2M: el único link a Configuración es el de la firma (hogar `firma`, Mi perfil); las especialidades siguen
    // sin link.
    expect(h).not.toContain('href="/configuracion?tab=profesionales');
  });

  it("perfil público: «se cargan en Profesionales de Configuración», sin link y sin «→»", () => {
    const data: MyPublicProfile = { defaultPublicName: "Ana Pérez", status: "none", profile: null };
    const h = wrap(<PublicProfileForm data={data} backHref="/dashboard" directoryOpen />);
    const t = text(h);
    expect(t).toContain("se cargan en Profesionales de Configuración.");
    expect(t).not.toMatch(/Configuración\s*→/);
    // GA SET-2M: el único link a Configuración es el de la firma (hogar `firma`, Mi perfil); las especialidades siguen
    // sin link.
    expect(h).not.toContain('href="/configuracion?tab=profesionales');
  });
});

describe("[CF5-F6] botones con busy, en reposo", () => {
  it("perfil público: «Publicar» y «Guardar sin publicar» con su texto, sin aria-busy", () => {
    const data: MyPublicProfile = { defaultPublicName: "Ana Pérez", status: "none", profile: null };
    const h = wrap(<PublicProfileForm data={data} backHref="/dashboard" directoryOpen />);
    expect(h).not.toContain("aria-busy");
    expect(text(h)).toContain("Publicar");
    expect(text(h)).toContain("Guardar sin publicar");
  });

  it("invitación pendiente: «Ver y aceptar» habilitado, sin aria-busy", () => {
    const h = wrap(
      <PendingInvites
        invites={[{ id: "i1", tenantName: "Consultorio Sur", role: "PRACTITIONER", expiresAt: new Date("2026-12-01T12:00:00Z") }]}
      />
    );
    const btn = h.match(/<button[^>]*>[\s\S]*?Ver y aceptar[\s\S]*?<\/button>/)?.[0] ?? "";
    expect(btn).not.toContain("aria-busy");
    expect(btn).not.toContain("disabled");
  });
});
