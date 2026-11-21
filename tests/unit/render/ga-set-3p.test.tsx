/**
 * GA SET-3P (corrida 7, ola 3; C-SET23 y C-SET24 de `wip-20/ga-set-design.md`) · «Mi cuenta» del hub y «Mis datos en
 * <consultorio>», con las pages REALES (`renderToStaticMarkup`, sin DOM). La frontera mockeada es la misma de
 * `pp-ui-perfil.test.tsx` (identidad y contexto del hub, ACC, PUSH, la cookie y la navegación de Next).
 *
 *   - [GA-SET-3P1-1] `/portal/perfil` junta Perfil y Ajustes: las cinco secciones con sus anclas, en orden;
 *   - [GA-SET-3P1-2] «Email de ingreso» de solo lectura en `#cuenta` y las islas de la Cuenta (cerrar sesión, en todos
 *     lados, eliminar) siguen ahí; ningún link a `/portal/ajustes`;
 *   - [GA-SET-3P1-3] `/portal/ajustes` redirige a `/portal/perfil#cuenta`, con o sin sesión (sin leer nada);
 *   - [GA-SET-3P1-4] sin sesión, Mi cuenta manda al ingreso con `?next=/portal/perfil`;
 *   - [GA-SET-3P1-5] las sentencias no suben: la cuenta se lee una vez;
 *   - [GA-SET-3P2-1] «Mis datos en <consultorio>»: título, `id="contacto"`, el enlace «Mi cuenta» y cerrar sesión.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PortalHubContext } from "@/lib/portal-identity-internal";
import type { MyAccountDTO } from "@/lib/patient-user-profile-types";
import type { PortalClinicProfileDTO } from "@/lib/portal-profile-types";

const st = vi.hoisted(() => ({
  hub: { status: "signed-out" } as PortalHubContext,
  account: null as null | MyAccountDTO,
  accountCalls: 0,
  push: { ok: true, data: { vapidPublicKey: null as string | null, dayReminder: true } } as
    | { ok: true; data: { vapidPublicKey: string | null; dayReminder: boolean } }
    | { ok: false; error: string },
  dayHours: {} as Record<string, number | null>,
  cookie: undefined as string | undefined,
  shell: null as unknown,
  clinicProfile: null as null | PortalClinicProfileDTO,
}));

vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/portal-identity-internal", async (orig) => ({
  ...(await orig<typeof import("@/lib/portal-identity-internal")>()),
  loadPortalHubContext: async () => st.hub,
  requirePortalPatient: async (slug: string) => (slug in st.dayHours ? { tenantId: `t-${slug}` } : null),
  loadPortalClinicContext: async (tenantId: string) => ({ dayReminderHour: st.dayHours[tenantId.slice(2)] ?? null }),
}));
vi.mock("@/lib/session-user", () => ({ getVerifiedSessionUser: async () => null, getSessionUser: async () => null }));
vi.mock("@/lib/portal-claim", () => ({ listPendingPortalLinkRequests: async () => [] }));
vi.mock("@/lib/portal", () => ({ searchMyPortalPatients: vi.fn() }));
// CF6c INT-W3 (SUP-UI-PORT-H4): la hoja «Eliminar mi cuenta» importa también la supresión (frontera del server action).
vi.mock("@/lib/portal-erasure", () => ({ requestAccountErasure: vi.fn() }));
vi.mock("@/lib/patient-user-profile", () => ({
  getMyAccount: async () => {
    st.accountCalls++;
    return st.account ? { ok: true, data: st.account } : { ok: false, error: "Tu sesión venció." };
  },
  updateMyProfile: vi.fn(),
  addAddress: vi.fn(),
  updateAddress: vi.fn(),
  archiveAddress: vi.fn(),
  setPrimaryAddress: vi.fn(),
  updateBillingData: vi.fn(),
  requestAccountDeletion: vi.fn(),
  // BC4 (ARC-U-PORT): Ajustes lee los domicilios quitados ([ARC-U-PORT1..2] fija la sección; acá, ninguno).
  restoreMyAddress: vi.fn(),
  getMyArchivedAddresses: async () => ({ ok: true, data: [] }),
}));
vi.mock("@/lib/portal-push", () => ({
  getPortalPushSettings: async () => st.push,
  savePortalPushSubscription: vi.fn(),
  deletePortalPushSubscription: vi.fn(),
  setPortalDayReminder: vi.fn(),
}));
vi.mock("@/lib/portal-profile", () => ({ requestPortalProfileChange: vi.fn(), signOutPortalEverywhere: vi.fn() }));
vi.mock("@/lib/portal-clinic-shell-internal", () => ({ loadPortalClinicShell: async () => st.shell }));
vi.mock("@/lib/portal-profile-internal", () => ({ loadPortalClinicProfile: async () => st.clinicProfile }));
vi.mock("@/lib/env", async (orig) => ({ ...(await orig<typeof import("@/lib/env")>()), whatsappMode: () => "off" }));
vi.mock("next/headers", () => ({
  cookies: () => ({ get: (n: string) => (n === "ks_ui" && st.cookie ? { name: n, value: st.cookie } : undefined) }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/portal/perfil",
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

import { renderToStaticMarkup } from "react-dom/server";
import {
  ARCHIVED_ADDRESSES_COPY,
  CLINIC_PROFILE_COPY,
  MY_ACCOUNT_COPY,
  MY_ACCOUNT_SECTIONS,
  SETTINGS_COPY,
} from "@/components/portal/profile/profile-copy";
import type { ReactNode } from "react";
import ProfilePage from "@/app/(portal)/portal/(hub)/perfil/page";
import SettingsPage from "@/app/(portal)/portal/(hub)/ajustes/page";
import ClinicProfilePage from "@/app/(portal)/portal/c/[slug]/perfil/page";
import { ACCOUNT_DELETION_INFO_HREF } from "@/lib/patient-user-profile-types";

type Clinic = Extract<PortalHubContext, { status: "ok" }>["clinics"][number];
const clinic = (slug: string, name = `Consultorio ${slug}`): Clinic => ({
  slug,
  name,
  palette: "sky",
  logoUrl: null,
  canBook: true,
  nextBooking: null,
});
const hubOk = (clinics: Clinic[]): PortalHubContext => ({
  status: "ok",
  clinics,
  install:
    clinics.length === 1
      ? { scope: "clinic", slug: clinics[0].slug, manifest: "/m", pwaScope: "/s" }
      : { scope: "hub", manifest: "/portal/manifest.webmanifest", pwaScope: "/portal/" },
});

const addr = (id: string, isPrimary: boolean, over: Partial<MyAccountDTO["addresses"][number]> = {}) => ({
  id,
  label: null,
  line: `Calle ${id} 123`,
  unit: null,
  city: "Palermo",
  provinceCode: "C" as never,
  provinceName: "Ciudad Autónoma de Buenos Aires",
  postalCode: "C1414",
  notes: null,
  isPrimary,
  updatedAt: "2026-11-01T10:00:00.000Z",
  ...over,
});

const account = (over: Partial<MyAccountDTO> = {}): MyAccountDTO => ({
  email: "lucia@mail.com",
  signInProvider: null,
  onboarded: true,
  profile: {
    firstName: "Lucía",
    lastName: "Fernández",
    documentId: "34567890",
    dateOfBirth: "1989-03-14",
    phone: "11 5023-4417",
    updatedAt: "2026-11-01T10:00:00.000Z",
  },
  billing: { billingName: "Lucía Fernández", billingTaxId: "27345678904", billingTaxIdKind: "CUIT", billingTaxCondition: "CONSUMIDOR_FINAL" },
  addresses: [addr("a1", true, { unit: "4.° A" }), addr("a2", false, { label: "Trabajo" })],
  canAddAddress: true,
  clinics: [
    { slug: "palermo", name: "Kinesio Palermo" },
    { slug: "belgrano", name: "Espacio Belgrano" },
  ],
  ...over,
});

const html = async (el: Promise<ReactNode> | ReactNode) => renderToStaticMarkup(<>{await el}</>);

beforeEach(() => {
  st.hub = hubOk([clinic("palermo", "Kinesio Palermo"), clinic("belgrano", "Espacio Belgrano")]);
  st.account = account();
  st.accountCalls = 0;
  st.push = { ok: true, data: { vapidPublicKey: null, dayReminder: true } };
  st.dayHours = {};
  st.cookie = undefined;
  st.shell = null;
  st.clinicProfile = null;
});

/** El bloque `<section id="…">…</section>` de primer nivel de esa ancla (las secciones de Mi cuenta no se anidan). */
function sectionOf(out: string, id: string): string {
  const start = out.indexOf(`<section id="${id}"`);
  if (start < 0) return "";
  const next = out.slice(start + 1).search(/<section id="(datos|avisos|app|legales|cuenta)"/);
  return next < 0 ? out.slice(start) : out.slice(start, start + 1 + next);
}

describe("[GA-SET-3P1-1] Mi cuenta junta Perfil y Ajustes", () => {
  it("las cinco secciones con sus anclas, en el orden de C-SET23", async () => {
    const out = await html(ProfilePage());
    const ids = [...out.matchAll(/<section id="([a-z]+)"[^>]*data-my-account-section/g)].map((m) => m[1]);
    expect(ids).toEqual(["datos", "avisos", "app", "legales", "cuenta"]);
    expect(MY_ACCOUNT_SECTIONS.map((x) => x.id)).toEqual(ids);
    for (const x of MY_ACCOUNT_SECTIONS) expect(out).toContain(`aria-label="${x.label}"`);
  });

  it("Mis datos: personales, domicilios (con la pista de los quitados) y facturación; Avisos, App y Legales mudados", async () => {
    st.dayHours = { palermo: 9 };
    st.cookie = "bar=fixed";
    const out = await html(ProfilePage());
    const datos = sectionOf(out, "datos");
    expect(datos).toContain("Datos personales");
    expect(datos).toContain("Calle a1 123, 4.° A");
    expect(datos).toContain(ARCHIVED_ADDRESSES_COPY.hint);
    expect(datos).toContain("Datos de facturación");
    expect(sectionOf(out, "avisos")).toContain("Avisos en este dispositivo");
    expect(sectionOf(out, "app")).toContain(`Instalar`);
    expect(sectionOf(out, "app")).toContain("Barra de pestañas");
    expect(sectionOf(out, "legales")).toContain("#derechos");
  });
});

describe("[GA-SET-3P1-2] la Cuenta", () => {
  it("«Email de ingreso» de solo lectura, cerrar sesión, en todos lados y eliminar", async () => {
    const out = await html(ProfilePage());
    const cuenta = sectionOf(out, "cuenta");
    expect(cuenta).toContain(MY_ACCOUNT_COPY.loginEmail);
    expect(cuenta).toMatch(/<span data-login-email="">lucia@mail\.com<\/span>/);
    expect(cuenta).toContain(MY_ACCOUNT_COPY.loginEmailFoot);
    // D-SET-22: el email no se edita (ni input ni link a otra pantalla en su fila).
    expect(cuenta).not.toMatch(/<input[^>]*type="email"/);
    expect(cuenta).toContain('form="portal-sign-out"');
    expect(cuenta).toContain(SETTINGS_COPY.signOutAll);
    expect(cuenta).toContain("Eliminar mi cuenta");
    expect(out).toContain(`href="${ACCOUNT_DELETION_INFO_HREF}"`);
    expect(out).not.toContain('href="/portal/ajustes"');
  });

  it("el título de la pestaña es «Mi cuenta»", async () => {
    const mod = await import("@/app/(portal)/portal/(hub)/perfil/page");
    expect(mod.metadata).toEqual({ title: "Mi cuenta" });
  });
});

describe("[GA-SET-3P1-3] /portal/ajustes redirige a la sección Cuenta", () => {
  it("con sesión y sin sesión, sin leer la cuenta", () => {
    for (const hub of [hubOk([clinic("palermo")]), { status: "signed-out" } as PortalHubContext]) {
      st.hub = hub;
      expect(() => SettingsPage()).toThrow("REDIRECT:/portal/perfil#cuenta");
    }
    expect(st.accountCalls).toBe(0);
  });
});

describe("[GA-SET-3P1-4] sin sesión, al ingreso con ?next= a Mi cuenta", () => {
  it("vuelve a /portal/perfil", async () => {
    st.hub = { status: "signed-out" };
    await expect(ProfilePage()).rejects.toThrow(new RegExp(`^REDIRECT:/portal\\?next=${encodeURIComponent("/portal/perfil")}$`));
  });
});

describe("[GA-SET-3P1-5] sentencias", () => {
  it("la cuenta se lee una sola vez", async () => {
    await html(ProfilePage());
    expect(st.accountCalls).toBe(1);
  });
});

describe("[GA-SET-3P2-1] Mis datos en <consultorio>", () => {
  const profile = (): PortalClinicProfileDTO => ({
    slug: "palermo",
    clinicName: "Kinesio Palermo",
    canRequestChanges: true,
    patient: {
      firstName: "Lucía",
      lastName: "Fernández",
      documentId: "34567890",
      phone: "11 5023-4417",
      email: "lucia@mail.com",
      dateOfBirth: null,
      coverage: null,
      address: null,
      emergencyContact: null,
    },
    pending: null,
    accountAddresses: [],
  });
  const shell = (contact: { whatsapp: string | null; phone: string | null } | null) => ({
    userId: "u1",
    ctx: { slug: "palermo", name: "Kinesio Palermo", palette: "sky", logoUrl: null, contact },
    nav: {},
    patient: { firstName: "Lucía", initials: "LF" },
    clinics: [{ slug: "palermo", name: "Kinesio Palermo", palette: "sky", logoUrl: null, nextBookingIso: null }],
    install: { scope: "hub" },
  });

  it("título con el consultorio, contacto con id, «Mi cuenta» y cerrar sesión", async () => {
    st.shell = shell({ whatsapp: "11 5023-4417", phone: "4777-1234" });
    st.clinicProfile = profile();
    const out = await html(ClinicProfilePage({ params: { slug: "palermo" } }));
    expect(out).toMatch(/<h1[^>]*>Mis datos en Kinesio Palermo<\/h1>/);
    expect(out).toMatch(/<div id="contacto"[^>]*>[\s\S]*Contacto del consultorio/);
    expect(out).toContain('href="/portal/perfil"');
    expect(out).toContain(CLINIC_PROFILE_COPY.yourAccount);
    expect(out).toContain(CLINIC_PROFILE_COPY.yourAccountSub);
    expect(out).toContain('form="clinic-sign-out"');
    expect(out).not.toContain(">Perfil<");
    // SET no crea nada llamado «Ayuda» en el portal (C-SET24: lo hace AYU).
    expect(out).not.toMatch(/>Ayuda</);
  });

  it("sin canales publicados, el ancla sigue (con el texto que lo dice)", async () => {
    st.shell = shell(null);
    st.clinicProfile = profile();
    const out = await html(ClinicProfilePage({ params: { slug: "palermo" } }));
    expect(out).toMatch(/<div id="contacto"[^>]*>[\s\S]*El consultorio no cargó un teléfono/);
  });

  it("el título de la pestaña es «Mis datos»", async () => {
    const mod = await import("@/app/(portal)/portal/c/[slug]/perfil/page");
    expect(mod.metadata).toEqual({ title: "Mis datos" });
  });
});
