/**
 * [PP-UI-PERFIL] Perfil y Ajustes del hub + Perfil del consultorio (W4; plan §33 §5.1, D-PP-12/13/14/20, G3, R6,
 * PP0-a; prototipo `design_source/pp0/hub.html` y `consultorio.html`).
 *
 * Se montan las pages REALES con `renderToStaticMarkup` (sin DOM). Solo se mockea la frontera: la identidad y el
 * contexto del hub, las actions/lecturas de ACC y PUSH (sus contratos tienen sus propios tests), la cookie y la
 * navegación de Next.
 *
 *   - [PP-UI-PERFIL1] piezas puras: formatos (fecha de calendario sin zona), la nota de propagación, el pedido abierto,
 *     la cookie `ks_ui` (no pisa la preferencia del staff), el estado de los avisos y el diff del pedido de cambio;
 *   - [PP-UI-PERFIL2] `/portal/perfil`: datos, domicilios (principal, tope de 5 con «Quitá uno»), facturación (R6) y
 *     «no se guardan tarjetas»; sin el tag del proveedor (hallazgo 67);
 *   - [PP-UI-PERFIL3] sin sesión → ingreso; rechazada → el estado del hub, sin leer la cuenta;
 *   - [PP-UI-PERFIL4] datos y domicilios: switches por consultorio APAGADOS (opt-in, D-PP-12), principal fijo, alta con
 *     5 bloqueada, domicilio ajeno → 404;
 *   - [PP-UI-PERFIL5] facturación: leyenda R6 + privacidad, segmentado CUIT/DNI;
 *   - [PP-UI-PERFIL6] Ajustes: avisos (sin VAPID → mail; aviso del mismo día solo si algún consultorio lo manda),
 *     instalar con el nombre de D-PP-16, barra desde `ks_ui`, legales, cerrar sesión y «Eliminar mi cuenta» (G3) con
 *     el link a `/privacidad#eliminar-cuenta`;
 *   - [PP-UI-PERFIL7] Perfil del consultorio: ficha, pedido pendiente con valores y sin «Anular pedido», «Pedir un
 *     cambio» solo con el consultorio abierto, contacto, cambiar de consultorio y «Tu cuenta»;
 *   - [PP-UI-PERFIL8] `/portal/me` → `/portal/perfil`;
 *   - [PP-UI-PERFIL9] el ancla `#eliminar-cuenta` existe en `/privacidad` (hallazgo 46) y la guía de instalación acepta
 *     `appName` (H-PWA-7) sin cambiar el default.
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
import type { ReactNode } from "react";
import ProfilePage from "@/app/(portal)/portal/(hub)/perfil/page";
import DetailsPage from "@/app/(portal)/portal/(hub)/perfil/datos/page";
import NewAddressPage from "@/app/(portal)/portal/(hub)/perfil/domicilios/page";
import EditAddressPage from "@/app/(portal)/portal/(hub)/perfil/domicilios/[id]/page";
import BillingPage from "@/app/(portal)/portal/(hub)/perfil/facturacion/page";
import SettingsPage from "@/app/(portal)/portal/(hub)/ajustes/page";
import ClinicProfilePage from "@/app/(portal)/portal/c/[slug]/perfil/page";
import MePage from "@/app/(portal)/portal/me/page";
import {
  formatBirthDate,
  formatDocumentId,
  listJoin,
  pendingPhrases,
  profileInitials,
  propagationNote,
  readCookieValue,
} from "@/components/portal/profile/profile-format";
import { nextUiCookie } from "@/components/portal/profile/bar-settings";
import { PUSH_COPY, portalPushUi } from "@/components/portal/profile/push-settings";
import { changesFrom } from "@/components/portal/profile/clinic-change-request";
import { PrivacidadContent } from "@/components/legal/privacidad-content";
import { InstallGuide } from "@/components/pwa/install-guide";
import { ACCOUNT_DELETION_INFO_HREF, NO_CARDS_NOTE } from "@/lib/patient-user-profile-types";
import { parseUiCookie } from "@/lib/ui-tier";
import { BRAND_NAME } from "@/lib/brand";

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
/** El `<input …/>` que tiene ese atributo (React ordena `checked` al final: se mira la etiqueta entera). */
const inputWith = (out: string, attr: string) => out.match(new RegExp(`<input[^>]*${attr}[^>]*/>`))?.[0] ?? "";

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

describe("[PP-UI-PERFIL1] piezas puras", () => {
  it("formatos: DNI con puntos, pasaporte tal cual, fecha de calendario sin zona", () => {
    expect(formatDocumentId("34567890")).toBe("34.567.890");
    expect(formatDocumentId("1234567")).toBe("1.234.567");
    expect(formatDocumentId("AB123456")).toBe("AB123456");
    // Sin `Date`: en un host UTC, «1989-03-14» nunca se vuelve el 13.
    expect(formatBirthDate("1989-03-14")).toBe("14/03/1989");
    expect(formatBirthDate(null)).toBe("");
    expect(listJoin(["a"])).toBe("a");
    expect(listJoin(["a", "b", "c"])).toBe("a, b y c");
    expect(profileInitials("lucía", "fernández", "x@y.z")).toBe("LF");
    expect(profileInitials(null, null, "zoe@x.com")).toBe("Z");
  });
  it("nota de propagación: a qué consultorios y qué campos, en las palabras del paciente", () => {
    expect(propagationNote("Guardamos tus datos", { sentTo: [], fields: [] })).toEqual({
      lead: "Guardamos tus datos.",
      clinics: null,
      tail: null,
    });
    expect(
      propagationNote("Guardamos tus datos", { sentTo: [{ name: "Kinesio Palermo" }], fields: ["phone", "dateOfBirth"] })
    ).toEqual({
      lead: "Guardamos tus datos. Le mandamos el cambio de celular y fecha de nacimiento a ",
      clinics: "Kinesio Palermo",
      tail: " para que lo revise.",
    });
    expect(propagationNote("X", { sentTo: [{ name: "A" }, { name: "B" }], fields: ["address"] }).tail).toBe(
      " para que lo revisen."
    );
  });
  it("pedido abierto en frases (valores del propio paciente)", () => {
    expect(pendingPhrases({ phone: "11 6144-0298", dateOfBirth: "1990-01-02" }, "Thames 1520")).toEqual([
      "tu celular a 11 6144-0298",
      "tu fecha de nacimiento a 02/01/1990",
      "tu domicilio a Thames 1520",
    ]);
  });
  it("cookie ks_ui: cambia solo bar/hide y conserva tier/chrome/rail del dispositivo (C-MB2-TIER)", () => {
    const staff = "v1:tier=tablet&bar=floating&hide=1&chrome=topbar&rail=0";
    const raw = readCookieValue(`a=1; ks_ui=${staff}; b=2`, "ks_ui");
    expect(raw).toBe(staff);
    const str = nextUiCookie(raw, { bar: "fixed", hide: false }, true);
    expect(str).toMatch(/^ks_ui=v1:/);
    expect(str).toContain("; Secure");
    const p = parseUiCookie(str.slice("ks_ui=".length, str.indexOf(";")));
    expect(p).toEqual({ tier: "tablet", bar: "fixed", hide: false, chrome: "topbar", rail: false });
    expect(nextUiCookie(undefined, { bar: "floating", hide: true }, false)).not.toContain("Secure");
  });
  it("avisos: qué dice y qué ofrece según el navegador", () => {
    expect(portalPushUi(null, null).message).toBe(PUSH_COPY.checking);
    expect(portalPushUi("needs-install-ios", null)).toEqual({ message: PUSH_COPY.ios, canActivate: false, canDeactivate: false });
    expect(portalPushUi("denied", false).canActivate).toBe(false);
    expect(portalPushUi("ready", false)).toEqual({ message: PUSH_COPY.ready, canActivate: true, canDeactivate: false });
    expect(portalPushUi("granted", true)).toEqual({ message: PUSH_COPY.on, canActivate: false, canDeactivate: true });
    // Permiso dado pero sin suscripción (la quitó en otro lado): se ofrece activar de nuevo.
    expect(portalPushUi("granted", false).canActivate).toBe(true);
  });
  it("pedido de cambio: solo lo que cambió; vacío = no lo cambio", () => {
    const cur = { phone: "11 1111-1111", email: "a@b.com", insurerName: "OSDE", planName: "310", memberId: "1" };
    expect(changesFrom(cur, cur)).toEqual({});
    expect(changesFrom({ ...cur, phone: " 11 2222-2222 ", email: "A@B.com" }, cur)).toEqual({ phone: "11 2222-2222" });
    expect(changesFrom({ ...cur, phone: "", planName: "410" }, cur)).toEqual({
      coverage: { insurerName: "OSDE", planName: "410", memberId: "1" },
    });
  });
});

describe("[PP-UI-PERFIL2] /portal/perfil", () => {
  it("datos personales, domicilios y facturación con los links de portal-paths", async () => {
    const out = await html(ProfilePage());
    expect(out).toContain("Lucía Fernández");
    expect(out).toContain("lucia@mail.com");
    expect(out).toContain("34.567.890");
    expect(out).toContain("14/03/1989");
    expect(out).toContain('href="/portal/perfil/datos"');
    expect(out).toContain('href="/portal/perfil/domicilios/a1"');
    expect(out).toContain("Calle a1 123, 4.° A");
    expect(out).toContain("Trabajo · Palermo, Ciudad Autónoma de Buenos Aires · C1414");
    expect((out.match(/>Principal</g) ?? []).length).toBe(1);
    expect(out).toContain('href="/portal/perfil/domicilios"');
    expect(out).toContain("Agregar domicilio");
    expect(out).toContain('href="/portal/perfil/facturacion"');
    expect(out).toContain("27-34567890-4");
    expect(out).toContain("Consumidor final");
    expect(out).toContain("Los usa el consultorio si te hace una factura.");
    expect(out).toContain(NO_CARDS_NOTE.slice(0, 40));
    expect(out).not.toMatch(/Ingresás con/);
  });
  it("con 5 domicilios no se ofrece agregar y dice «Quitá uno» (D-PP-20)", async () => {
    st.account = account({
      addresses: ["a1", "a2", "a3", "a4", "a5"].map((id, i) => addr(id, i === 0)),
      canAddAddress: false,
    });
    const out = await html(ProfilePage());
    expect(out).not.toContain("Agregar domicilio");
    expect(out).toContain("Quitá uno para agregar otro");
    expect(out).not.toMatch(/Borrá/);
  });
});

describe("[PP-UI-PERFIL3] sin sesión o rechazada", () => {
  it("sin sesión: al ingreso", async () => {
    st.hub = { status: "signed-out" };
    await expect(ProfilePage()).rejects.toThrow("REDIRECT:/portal");
    // GA SET-3P (C-SET23): Ajustes es solo un redirect a la sección «Cuenta» de Mi cuenta (que manda al ingreso).
    expect(() => SettingsPage()).toThrow("REDIRECT:/portal/perfil#cuenta");
  });
  it("[PP-W4F7] W4R-7: sin sesión, Perfil / Ajustes / pantallas del perfil → ingreso con ?next= a ESA pantalla", async () => {
    st.hub = { status: "signed-out" };
    const to = (path: string) => new RegExp(`^REDIRECT:/portal\\?next=${encodeURIComponent(path)}$`);
    await expect(ProfilePage()).rejects.toThrow(to("/portal/perfil"));
    expect(() => SettingsPage()).toThrow("REDIRECT:/portal/perfil#cuenta");
    await expect(DetailsPage()).rejects.toThrow(to("/portal/perfil/datos"));
    await expect(NewAddressPage()).rejects.toThrow(to("/portal/perfil/domicilios"));
    await expect(EditAddressPage({ params: { id: "a1" } })).rejects.toThrow(to("/portal/perfil/domicilios/a1"));
    await expect(BillingPage()).rejects.toThrow(to("/portal/perfil/facturacion"));
  });
  it("rechazada: el estado del hub, sin leer la cuenta", async () => {
    st.hub = { status: "denied", reason: "staff" };
    const out = await html(ProfilePage());
    expect(out).toContain("Esta cuenta es del equipo");
    expect(st.accountCalls).toBe(0);
  });
});

describe("[PP-UI-PERFIL4] datos y domicilios", () => {
  it("datos: el form con los valores, switches por consultorio APAGADOS (opt-in) y el pie de lo que se manda", async () => {
    const out = await html(DetailsPage());
    expect(out).toContain('value="Lucía"');
    expect(out).toContain('value="1989-03-14"');
    expect(out).toContain('aria-label="Mandar a Kinesio Palermo"');
    expect(out).toContain('aria-label="Mandar a Espacio Belgrano"');
    expect(out).not.toMatch(/<input[^>]*checked[^>]*aria-label="Mandar a/);
    expect(out).toContain("El nombre y el DNI no");
    expect(out).toContain('href="/portal/perfil"');
  });
  it("domicilio principal: switch prendido y bloqueado; el otro se puede marcar", async () => {
    const primary = await html(EditAddressPage({ params: { id: "a1" } }));
    const sw = inputWith(primary, 'aria-label="Domicilio principal"');
    expect(sw).toContain('checked=""');
    expect(sw).toContain('disabled=""');
    expect(primary).toContain("Quitar domicilio");
    const other = await html(EditAddressPage({ params: { id: "a2" } }));
    expect(inputWith(other, 'aria-label="Domicilio principal"')).not.toContain('disabled=""');
  });
  it("un domicilio que no es de la cuenta (o archivado) → 404", async () => {
    await expect(EditAddressPage({ params: { id: "ajeno" } })).rejects.toThrow("NOT_FOUND");
  });
  it("alta: el primero es principal sí o sí; con 5, la nota y sin guardar", async () => {
    st.account = account({ addresses: [] });
    const first = await html(NewAddressPage());
    expect(inputWith(first, 'aria-label="Domicilio principal"')).toMatch(/disabled="".*checked=""/);
    expect(first).not.toContain("Quitar domicilio");
    st.account = account({ addresses: ["a1", "a2", "a3", "a4", "a5"].map((id, i) => addr(id, i === 0)), canAddAddress: false });
    const max = await html(NewAddressPage());
    expect(max).toContain("Ya tenés 5 domicilios, el máximo. Quitá uno para agregar otro.");
    expect(max).toMatch(/<button type="submit"[^>]*disabled=""/);
  });
});

describe("[PP-UI-PERFIL5] facturación", () => {
  it("leyenda R6 + privacidad, CUIT elegido y la condición", async () => {
    const out = await html(BillingPage());
    expect(out).toContain("Los usa el consultorio si te hace una factura. No los compartimos con nadie más.");
    expect(inputWith(out, 'value="CUIT"')).toContain('checked=""');
    expect(inputWith(out, 'value="DNI"')).not.toContain('checked=""');
    expect(out).toContain("CUIT o CUIL");
    expect(out).toContain('value="27-34567890-4"');
    expect(out).toContain("Responsable inscripto");
  });
});

// GA SET-3P (C-SET23): lo que era Ajustes se mudó tal cual a Mi cuenta (`/portal/perfil`).
describe("[PP-UI-PERFIL6] Ajustes, en Mi cuenta", () => {
  it("sin VAPID: los avisos salen por mail; sin consultorio con aviso del mismo día, no hay switch", async () => {
    const out = await html(ProfilePage());
    expect(out).toContain(PUSH_COPY.off);
    expect(out).not.toContain("data-day-reminder");
  });
  it("con un consultorio que manda el aviso del mismo día: el switch, con la preferencia guardada", async () => {
    st.dayHours = { palermo: null, belgrano: 8 };
    st.push = { ok: true, data: { vapidPublicKey: "BAbc", dayReminder: false } };
    const out = await html(ProfilePage());
    expect(out).toContain(PUSH_COPY.dayTitle);
    expect(inputWith(out, "data-day-reminder")).not.toBe("");
    expect(inputWith(out, "data-day-reminder")).not.toContain('checked=""');
    // En el SSR no hay navegador: «Revisando…» y ningún botón.
    expect(out).toContain(PUSH_COPY.checking);
    expect(out).not.toContain(">Activar<");
  });
  it("instalar: con un consultorio, su nombre (D-PP-16); con dos, BRAND_NAME", async () => {
    st.hub = hubOk([clinic("palermo", "Kinesio Palermo")]);
    expect(await html(ProfilePage())).toContain("Instalar Kinesio Palermo");
    st.hub = hubOk([clinic("palermo"), clinic("belgrano")]);
    expect(await html(ProfilePage())).toContain(`Instalar ${BRAND_NAME}`);
  });
  it("barra (PP0-a): flotante y oculta por defecto; la cookie manda", async () => {
    const def = await html(ProfilePage());
    expect(inputWith(def, 'value="floating"')).toContain('checked=""');
    expect(inputWith(def, 'aria-label="Ocultar al bajar"')).toContain('checked=""');
    st.cookie = "v1:tier=auto&bar=fixed&hide=0&chrome=sidebar&rail=1";
    const fixed = await html(ProfilePage());
    expect(inputWith(fixed, 'value="fixed"')).toContain('checked=""');
    expect(inputWith(fixed, 'aria-label="Ocultar al bajar"')).not.toContain('checked=""');
  });
  it("legales, cerrar sesión y «Eliminar mi cuenta» (BC4: archiva en el acto; [ARC-U-PORT3] fija la hoja)", async () => {
    const out = await html(ProfilePage());
    expect(out).toContain('href="/terminos"');
    expect(out).toContain('href="/privacidad"');
    expect(out).toContain('href="/privacidad#derechos"');
    expect(out).toContain('action="/api/auth/sign-out?next=%2Fportal"');
    expect(out).toMatch(/<button type="submit"[^>]*form="portal-sign-out"/);
    expect(out).toContain("Cerrar sesión en todos lados");
    expect(out).toContain("Eliminar mi cuenta");
    expect(out).toContain(`href="${ACCOUNT_DELETION_INFO_HREF}"`);
    expect(out).toContain("Ley 26.529");
    // El prototipo prometía un borrado definitivo: desde BC4 la baja es inmediata pero la cuenta se ARCHIVA (C-ARC8).
    expect(out).not.toMatch(/no se puede deshacer|Eliminamos tu cuenta|Se borran tu cuenta/);
  });
});

describe("[PP-UI-PERFIL7] Perfil del consultorio", () => {
  const profile = (over: Partial<PortalClinicProfileDTO> = {}): PortalClinicProfileDTO => ({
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
      coverage: { insurerName: "OSDE", planName: "310", memberId: "61 234567 8 01" },
      address: null,
      emergencyContact: null,
    },
    pending: null,
    accountAddresses: [{ id: "a1", text: "Thames 1520, 4.° A, Palermo", label: null, isPrimary: true }],
    ...over,
  });
  const shell = (clinics = 2) => ({
    userId: "u1",
    ctx: {
      slug: "palermo",
      name: "Kinesio Palermo",
      palette: "sky",
      logoUrl: null,
      contact: { whatsapp: "11 5023-4417", phone: "4777-1234" },
    },
    nav: {},
    patient: { firstName: "Lucía", initials: "LF" },
    clinics: [
      { slug: "palermo", name: "Kinesio Palermo", palette: "sky", logoUrl: null, nextBookingIso: null },
      ...(clinics > 1 ? [{ slug: "belgrano", name: "Espacio Belgrano", palette: "sky", logoUrl: null, nextBookingIso: null }] : []),
    ],
    install: { scope: "hub" },
  });
  const render = () => html(ClinicProfilePage({ params: { slug: "palermo" } }));

  it("los datos de la ficha de este consultorio + «Pedir un cambio» con el domicilio de la cuenta", async () => {
    st.shell = shell();
    st.clinicProfile = profile();
    const out = await render();
    expect(out).toContain("Mis datos en Kinesio Palermo");
    expect(out).toContain("34.567.890");
    expect(out).toContain("OSDE 310");
    expect(out).toContain("Pedir un cambio");
    expect(out).toContain("Thames 1520, 4.° A, Palermo (principal)");
    expect(out).toContain('href="/portal/perfil/domicilios"');
    expect(out).not.toContain("Cambio pedido");
  });
  it("pedido pendiente: los valores pedidos, la marca en la fila y sin «Anular pedido» (hallazgo 63)", async () => {
    st.shell = shell();
    st.clinicProfile = profile({
      pending: { fields: ["phone"], changes: { phone: "11 6144-0298" }, updatedAt: "2026-11-10T12:00:00.000Z" },
    });
    const out = await render();
    expect(out).toContain("Pediste cambiar tu celular a 11 6144-0298. Kinesio Palermo lo tiene que aprobar.");
    expect((out.match(/Cambio pedido/g) ?? []).length).toBe(1);
    expect(out).not.toContain("Anular");
  });
  it("consultorio suspendido: sin «Pedir un cambio»", async () => {
    st.shell = shell();
    st.clinicProfile = profile({ canRequestChanges: false });
    const out = await render();
    expect(out).not.toContain("Mandar pedido");
    expect(out).toContain("no está recibiendo pedidos");
  });
  it("contacto, cambiar de consultorio (hoja con 2+, hub con 1), «Tu cuenta» y cerrar sesión", async () => {
    st.shell = shell(2);
    st.clinicProfile = profile();
    const out = await render();
    expect(out).toContain('href="https://wa.me/5491150234417');
    expect(out).toContain('href="tel:47771234"');
    expect(out).toContain("Cambiar de consultorio");
    expect(out).toContain("Tus consultorios");
    expect(out).toContain('href="/portal/perfil"');
    expect(out).toContain('action="/api/auth/sign-out?next=%2Fportal%2Fc%2Fpalermo"');
    st.shell = shell(1);
    const one = await render();
    expect(one).toMatch(/<a [^>]*href="\/portal"[^>]*>.*Cambiar de consultorio/);
  });
  it("sin ficha vinculada → 404", async () => {
    st.shell = shell();
    st.clinicProfile = null;
    await expect(ClinicProfilePage({ params: { slug: "palermo" } })).rejects.toThrow("NOT_FOUND");
  });
});

describe("[PP-UI-PERFIL8] /portal/me", () => {
  it("redirige al Perfil del hub", async () => {
    await expect(MePage()).rejects.toThrow("REDIRECT:/portal/perfil");
  });
});

describe("[PP-UI-PERFIL9] privacidad e instalación", () => {
  it("/privacidad tiene el ancla #eliminar-cuenta con las instrucciones (hallazgo 46, Meta)", () => {
    expect(ACCOUNT_DELETION_INFO_HREF).toBe("/privacidad#eliminar-cuenta");
    const out = renderToStaticMarkup(<PrivacidadContent />);
    expect(out).toContain('id="eliminar-cuenta"');
    expect(out).toContain('href="#eliminar-cuenta"');
    expect(out).toContain("Facebook");
    // GA SET-3P: el vigente sigue en la ruta vieja (redirige a Mi cuenta › Cuenta); ver [CF6-LEG-TXT1].
    expect(out).toContain('href="/portal/ajustes"');
    expect(out).toContain("Eliminar mi cuenta");
  });
  it("InstallGuide: `appName` opcional cambia el título; sin él, BRAND_NAME (C-MB2-INSTALL)", () => {
    const base = { detected: "android-chrome" as never, canPrompt: false, onInstall: () => {}, onLater: () => {}, onDone: () => {} };
    expect(renderToStaticMarkup(<InstallGuide {...base} />)).toContain(`Instalá ${BRAND_NAME}`);
    const named = renderToStaticMarkup(<InstallGuide {...base} appName="Kinesio Palermo" />);
    expect(named).toContain("Instalá Kinesio Palermo");
    expect(named).not.toContain(`Instalá ${BRAND_NAME}`);
  });
});
