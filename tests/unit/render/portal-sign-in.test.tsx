import { describe, it, expect, vi, beforeEach } from "vitest";
import type { PortalAuth, PortalPatient, PortalPlanDTO } from "@/lib/portal-types";

/**
 * [IAM-3c] Pantalla de ingreso del portal (render sin jsdom): además de «Continuar con Google», el formulario
 * «Entrar con tu email» (magic link propio, IAM-D5). Se monta la page REAL; solo se mockean la lectura de la
 * sesión (`getPortalAuth`) y la server action (red).
 *
 * [VX2-f] Copy neutral por vertical (D-VX28, `lib/portal-copy.ts`): el ingreso y la home no prometen «recuperación»
 * ni «la evolución de tu dolor» (solo Kinesiología), y una ficha de Clínica general no ve «sesiones» ni «sin plan».
 */
const portal = { auth: { signedIn: false } as PortalAuth, plan: null as PortalPlanDTO | null };
vi.mock("@/lib/portal", () => ({
  getPortalAuth: async () => portal.auth,
  getPortalPlan: async () => portal.plan,
  searchMyPortalPatients: vi.fn(),
}));
// La page de un consultorio solo mira el alias de slug cuando la ficha no está (no pasa en estos tests).
vi.mock("@/lib/public-booking-internal", () => ({ resolveSlugAlias: async () => null }));
vi.mock("@/lib/portal-auth", () => ({
  requestPortalLink: async () => ({ ok: true, data: { message: "x" } }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
// VX-Z: qué proveedores están prendidos (GoTrue) y la sesión del layout; el form usa useFormState (el react-dom 18 de
// node no lo trae: se inyecta el estado, como en contact-form.test).
const ext = vi.hoisted(() => ({
  providers: ["google", "facebook"] as ("google" | "facebook")[],
  session: null as null | { id: string },
  formState: null as unknown,
}));
vi.mock("@/lib/oauth-providers-public", () => ({ visibleOAuthProviders: async () => ext.providers }));
vi.mock("@/lib/session-user", () => ({ getSessionUser: async () => ext.session }));
vi.mock("react-dom", async (orig) => ({
  ...(await orig<typeof import("react-dom")>()),
  useFormState: () => [ext.formState, "/"],
  useFormStatus: () => ({ pending: false, data: null, method: null, action: null }),
}));

// PP-UI-CLI (W4): el Inicio del consultorio lee el shell memoizado del layout y los turnos de MGA (server): se mockea solo
// ese borde, con la forma del contrato.
const cli = vi.hoisted(() => ({ shell: null as unknown, upcoming: [] as unknown[], detail: null as unknown }));
vi.mock("@/lib/portal-clinic-shell-internal", () => ({ loadPortalClinicShell: async () => cli.shell }));
vi.mock("@/lib/portal-bookings-internal", () => ({
  getPortalBookings: async () => cli.upcoming,
  getPortalBookingDetail: async () => cli.detail,
}));
// PP-ZF2-6 (ZB-10): Inicio suma plan y deuda por `home-data` (server); acá sin ninguno de los dos.
vi.mock("@/components/portal/clinic/home-data", () => ({ loadClinicHomeExtras: async () => ({ plan: null, dueCents: 0 }) }));

import { renderToStaticMarkup } from "react-dom/server";
import PortalTenantPage from "@/app/(portal)/portal/c/[slug]/page";

beforeEach(() => {
  portal.auth = { signedIn: false };
  portal.plan = null;
  ext.providers = ["google", "facebook"];
  ext.session = null;
  ext.formState = null;
});

const patient = (over: Partial<PortalPatient>): PortalPatient => ({
  id: "p1",
  tenantSlug: "demo",
  tenantName: "Consultorio Demo",
  tenantVertical: "KINESIOLOGY",
  firstName: "Ana",
  lastName: "Pérez",
  sections: ["inicio", "plan", "ejercicios", "cuenta", "reservar"],
  programs: [],
  upcoming: [],
  ...over,
});
const program = { id: "pr1", title: "Hombro", totalSessions: 10, completedSessions: 3, startDate: new Date(0) };

// PP-UI-AUTH (W4): se fueron «[IAM-3c] /portal sin sesión» y «[VX-Z FX-portal] ingreso»: probaban el ingreso viejo (solo
// Google por IAM-D5, form con `useFormState` y hidden `slug`/`n`, nota al pie). El ingreso nuevo (`PortalSignIn` de
// `components/portal/auth/`: Google y Facebook, código o link con `useLightSave`, `?c=`/`?n=`/`?next=`, copy neutral y
// una sola h1) lo cubre `tests/unit/render/pp-ui-auth.test.tsx` ([PP-UI-AUTH1..4]).

// PP-UI-HUB (W4): se fueron «layout: Mis datos solo con sesión» (el layout raíz del portal quedó mínimo; con sesión
// el hub lleva el avatar a Perfil) y «[VX2-f] /portal con sesión, por vertical» (el Inicio del hub ya no pinta la tarjeta
// por ficha con el progreso del plan: eso vive en el Inicio de cada consultorio). Lo nuevo: tests/unit/render/pp-ui-hub.test.tsx.

describe("[CF-L3] el portal no muestra el check-in (EVA fuera, decisión de Martin 30-oct)", () => {
  it("Inicio del consultorio con plan y próxima sesión: ni formulario, ni escala de dolor, ni «check-in»", async () => {
    // Antes de CF: con `planes` ∧ `evaluaciones` la próxima sesión traía «Antes de tu sesión» con un slider EVA 0..10
    // («Dolor ahora») y el estado «Check-in registrado». PP-UI-CLI (W4): el Inicio del consultorio pasó a «Tu próximo
    // turno» + accesos (el recorrido del plan vive en Tratamiento, UI-TRT); se monta la page REAL con una sesión de plan.
    const { portalClinicNav } = await import("@/lib/portal-nav");
    const future = new Date(Date.now() + 86_400_000).toISOString();
    cli.shell = {
      ctx: { slug: "demo", name: "Consultorio Demo", windows: { cancelMinMinutes: null, rescheduleMinMinutes: null } },
      nav: portalClinicNav("demo", new Set(["planes", "ejercicios", "turneroPublico"]), { hasPlan: true, hasSharedExercises: false }),
      patient: { firstName: "Ana", initials: "AP" },
    };
    cli.upcoming = [
      {
        bookingId: "b1",
        scheduledForIso: future,
        durationMin: 45,
        status: "CONFIRMED",
        serviceName: "Kinesiología",
        practitionerName: "Lic. Sosa",
        locationName: null,
        isPlanBooking: true,
      },
    ];
    cli.detail = null;
    void program;
    void patient;
    const html = renderToStaticMarkup(await PortalTenantPage({ params: { slug: "demo" } }));
    expect(html).toContain("Tu próximo turno");
    expect(html).toContain(">Tratamiento<");
    expect(html).not.toMatch(/check-?in|Antes de tu (sesi[oó]n|turno)|dolor|\bEVA\b|type="range"/i);
  });
});
