import { describe, it, expect, vi, beforeAll } from "vitest";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [CF6D-PRF] Pestaña personal «Mi perfil» (CF6d, C-QF-PRF, hallazgo 4 de §37.1): la foto quedó al final de «Mi agenda»
 * (CF4, `efcf3e9`), el Titular entra por General y quien no atiende nunca tuvo dónde subirla. Ahora «Mi perfil» es de
 * TODO miembro (no de una sesión de soporte), primera de las personales, con la foto (y el switch «Mostrar mi foto…» y
 * la matrícula solo si atiende); «Mi agenda» queda con una línea con el link, y el menú de cuenta y el «Más» de la PWA
 * llevan a `?tab=mi-perfil`.
 *
 * Símbolos REALES: `miPerfilTabFor` (el gate del loader, puro), `visibleConfigTabs`, `initialConfigTab`,
 * `ConfiguracionClient`, `MiPerfilPanel`, `PhotoSection`, `MiAgendaPanel`, `AccountMenuPanel` y `MobileNavDrawer`. Se
 * mockean la red (server actions), el router, `next/dynamic` (corre el mismo loader) y los editores de Profesionales.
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
beforeAll(async () => {
  let n = -1;
  while (n !== dynamicLoads.length) {
    n = dynamicLoads.length;
    await Promise.all(dynamicLoads);
  }
  await loadAccountPanel();
});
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
vi.mock("@/lib/user-photo", () => ({
  uploadOwnPhoto: async () => ({ ok: true, data: { photoUrl: "/api/me/photo?v=2" } }),
  removeOwnPhoto: async () => ({ ok: true, data: undefined }),
  setOwnShowPhotoPublic: async (show: boolean) => ({ ok: true, data: { showPhotoPublic: show } }),
}));
vi.mock("@/lib/user-license", () => ({
  setOwnLicense: async () => ({ ok: true, data: { license: null, updatedAt: null } }),
  getOwnLicense: async () => ({ ok: true, data: { license: null, updatedAt: null } }),
}));
vi.mock("@/lib/practitioner-self-settings", () => ({
  setOwnLeadContact: async () => ({ ok: true, data: { contactWhatsapp: null, show: false } }),
  setOwnBookingNotifications: async () => ({ ok: true, data: { email: false, push: false } }),
  setOwnShowPublicPrice: async () => ({ ok: true, data: { showPublicPrice: true } }),
  setOwnInsuredContact: async () => ({ ok: true, data: { showContactForInsured: true } }),
  setPractitionerPublicLead: async () => ({ ok: true, data: { publicMinLeadMinutes: null } }),
  hidePractitionerLeadContact: async () => ({ ok: true, data: { show: false } }),
}));
vi.mock("@/lib/practitioner-booking-policy", () => ({ setPractitionerBookingPolicy: async () => ({ ok: true, data: undefined }) }));
vi.mock("@/lib/absence-fee-rules", () => ({
  setAbsenceFeeRule: async () => ({ ok: true, data: undefined }),
  inheritAbsenceFeeRule: async () => ({ ok: true, data: undefined }),
}));
vi.mock("@/lib/locations", () => ({ listLocations: async () => [] }));
vi.mock("@/lib/rooms", () => ({ listRooms: async () => [] }));
vi.mock("@/lib/web-push-actions", () => ({
  savePushSubscription: async () => ({ ok: true, data: { deviceId: "d" } }),
  deletePushSubscription: async () => ({ ok: true, data: { removed: true } }),
  deleteMyPushDevice: async () => ({ ok: true, data: { removed: true } }),
  listMyPushDevices: async () => ({ ok: true, data: [] }),
  sendTestPush: async () => ({ ok: true, data: { sent: 1, removed: 0, failed: 0 } }),
}));
vi.mock("@/lib/practitioner-public", () => ({ setPractitionerPublicBooking: async () => ({ ok: true, data: undefined }) }));
vi.mock("@/lib/preferences", () => ({ updateUserPreferences: async () => ({ ok: true, data: undefined }) }));
vi.mock("@/lib/two-factor", () => ({ getStepUpOptions: async () => ({ ok: false, error: "x" }) }));
vi.mock("@/lib/support-threads", () => ({
  listSupportThreads: async () => ({ ok: true, data: [] }),
  getSupportThread: async () => ({ ok: false, error: "x" }),
  createSupportThread: async () => ({ ok: true, data: { threadId: "t" } }),
  replySupportThread: async () => ({ ok: true, data: { messageId: "m" } }),
  markSupportThreadRead: async () => ({ ok: true, data: undefined }),
}));
vi.mock("@/lib/support-session-tenant", () => ({ endSupportAccessForTenant: async () => ({ ok: true, data: undefined }) }));
vi.mock("@/components/configuracion/panels/practitioners/services-editor", () => ({ ServicesEditor: () => null }));
vi.mock("@/components/configuracion/panels/practitioners/schedule-editor", () => ({ ScheduleEditor: () => null }));
vi.mock("@/components/configuracion/panels/practitioners/exceptions-editor", () => ({ ExceptionsEditor: () => null }));
vi.mock("@/components/configuracion/panels/practitioners/lead-editor", () => ({ PractitionerLeadEditor: () => null }));

import { ConfiguracionClient } from "@/components/configuracion/configuracion-client";
import { MiPerfilPanel } from "@/components/configuracion/panels/mi-perfil-panel";
import { MiAgendaPanel } from "@/components/configuracion/panels/mi-agenda-panel";
import { PhotoSection } from "@/components/configuracion/panels/photo-section";
import { MI_PERFIL_COPY, MI_PERFIL_TAB_HREF } from "@/components/configuracion/panels/mi-perfil-logic";
import { PHOTO_COPY } from "@/components/configuracion/panels/mi-agenda-logic";
import { CONFIG_TABS, initialConfigTab, parseConfigTab, visibleConfigTabs, type ConfigTabAccess } from "@/components/configuracion/controls";
import { AccountMenuPanel } from "@/components/layout/topbar-account-menu-panel";
import { loadAccountPanel } from "@/components/layout/topbar-account-menu";
import { MobileNavDrawer } from "@/components/layout/mobile-nav-drawer";
import { MY_PROFILE_HREF } from "@/components/layout/my-profile-href";
import { ProfileMenu } from "@/components/global/profile-menu";
import { DEFAULT_PREFERENCES } from "@/lib/preferences-constants";
import { TenantChoiceProvider } from "@/components/layout/tenant-switcher";
import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import { TenantBrandProvider } from "@/components/layout/tenant-brand-context";
import { TweaksProvider } from "@/components/layout/tweaks-context";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { USER_LICENSE_COPY } from "@/lib/user-license-logic";
import { CONFIG_TAB_LABEL, configTabHref } from "@/lib/path-hints";
import { capabilitiesFor } from "@/lib/capabilities";
import { modulesFor } from "@/lib/tenant-modules";
import {
  miPerfilTabFor,
  type ConfiguracionMiAgendaData,
  type ConfiguracionMiPerfilData,
} from "@/lib/configuracion-page-loader";
import type { MemberAccess } from "@/lib/saas-plans-types";
import { activeConfigTab, configNavKeys } from "../../helpers/config-nav-html";

const KINE = Array.from(
  modulesFor({ vertical: "KINESIOLOGY", plan: "CLINICA", publicBookingEnabled: true, moduleGrants: [], moduleRevokes: [] })
);
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const PHOTO = "/api/me/photo?v=123";

function wrap(node: ReactNode) {
  return renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>
        <TenantModulesProvider modules={KINE} vertical="KINESIOLOGY">
          <TenantBrandProvider value={{ name: "Consultorio TMP", logoUrl: null, palette: "sky" }}>
            <TweaksProvider>{node}</TweaksProvider>
          </TenantBrandProvider>
        </TenantModulesProvider>
      </ConfirmProvider>
    </ToastProvider>
  );
}

const switchTag = (html: string) => /<button[^>]*role="switch"[^>]*>/.exec(html)?.[0] ?? null;
const fileInput = (html: string) => /<input[^>]*type="file"[^>]*>/.exec(html)?.[0] ?? null;

// ── Los 7 perfiles del mapa de C-QF-GRD (más el soporte, que no es miembro) ─────────────────────────────────────────
const m = (role: MemberAccess["role"], extra: Partial<MemberAccess> = {}): MemberAccess => ({
  role,
  clinical: false,
  grantSettings: false,
  grantBilling: false,
  ...extra,
});
const ROLES = {
  "Titular que atiende": { actor: { support: null, membership: m("OWNER", { clinical: true }), practitionerId: "p_own" }, attends: true },
  "Titular que no atiende": { actor: { support: null, membership: m("OWNER"), practitionerId: null }, attends: false },
  "Co-titular": {
    actor: { support: null, membership: m("PRACTITIONER", { clinical: true, grantCoOwner: true }), practitionerId: "p_co" },
    attends: true,
  },
  Profesional: { actor: { support: null, membership: m("PRACTITIONER", { clinical: true }), practitionerId: "p_pro" }, attends: true },
  Secretaria: { actor: { support: null, membership: m("ASSISTANT", { grantSettings: true }), practitionerId: null }, attends: false },
  Admin: { actor: { support: null, membership: m("ADMIN", { grantSettings: true }), practitionerId: null }, attends: false },
  "Facturación": { actor: { support: null, membership: m("BILLING", { grantBilling: true }), practitionerId: null }, attends: false },
} as const;
const SUPPORT_ACTOR = { support: { sessionId: "s1", superadminEmail: "root@test.local" }, membership: null, practitionerId: null };

const NONE: ConfigTabAccess = { tenantAdmin: false, billing: false, team: false, canExport: false };
/** Lo que ve cada uno en la barra (las capacidades de siempre) + «Mi perfil» = lo que dice el gate del loader. */
const ACCESS: Record<keyof typeof ROLES, ConfigTabAccess> = {
  "Titular que atiende": { tenantAdmin: true, billing: true, team: true, canExport: true, sensitive: true, fichas: true, miAgenda: true, avisos: true },
  "Titular que no atiende": { tenantAdmin: true, billing: true, team: true, canExport: true, sensitive: true, avisos: true },
  "Co-titular": { tenantAdmin: true, billing: false, team: true, canExport: true, sensitive: true, fichas: true, miAgenda: true, coOwner: true },
  Profesional: { ...NONE, fichas: true, miAgenda: true, avisos: true },
  Secretaria: { ...NONE, tenantAdmin: true },
  Admin: { ...NONE, tenantAdmin: true, team: true, sensitive: true },
  "Facturación": { ...NONE, billing: true },
};

const perfil = (attends: boolean, url: string | null = null, showPhotoPublic = false): ConfiguracionMiPerfilData => ({
  name: "Ana Gómez",
  photo: { url },
  attending: attends ? { showPhotoPublic, license: { license: null, updatedAt: null }, bio: null } : null,
});

function page(
  access: Omit<ConfigTabAccess, "canExport">,
  opts: { miPerfil?: ConfiguracionMiPerfilData | null; miAgenda?: ConfiguracionMiAgendaData | null; initialTab?: string; support?: boolean } = {}
) {
  return wrap(
    <ConfiguracionClient
      role="OWNER"
      access={access}
      modules={KINE}
      tenant={null}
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
      supportSessions={[]}
      support={opts.support}
      initialTab={opts.initialTab}
      miAgenda={opts.miAgenda ?? null}
      miPerfil={opts.miPerfil ?? null}
      clinicName="Consultorio TMP"
    />
  );
}

const AGENDA: ConfiguracionMiAgendaData = {
  practitionerId: "pr_1",
  name: "Ana Gómez",
  publicBookingEnabled: true,
  tenantPublicBookingEnabled: true,
  publicMinLeadMinutes: null,
  tenantPublicMinLeadMinutes: 60,
  contactWhatsapp: null,
  showContactInLeadWindow: false,
  contactConsentAt: null,
  notifyBookingEmail: true,
  notifyBookingPush: false,
  ownPublicBookingEnabled: true,
  showPublicPrice: true,
  showContactForInsured: false,
  tenantSlug: "tmp",
  bookingUrl: "/c/tmp/booking?pro=pr_1",
  license: { license: null, updatedAt: null },
  photo: { url: PHOTO, showPublic: false },
};

describe("[CF6D-PRF1] «Mi perfil» por rol: todo miembro, primera de las personales; el soporte no", () => {
  it("el gate del loader: los 7 perfiles la ven; atiende = clínico con ficha propia; el soporte no la tiene", () => {
    for (const [name, r] of Object.entries(ROLES)) {
      expect(miPerfilTabFor(r.actor), name).toEqual({ show: true, attends: r.attends });
    }
    expect(miPerfilTabFor(SUPPORT_ACTOR)).toEqual({ show: false, attends: false });
    // Sin membresía (actor demo) tampoco: no hay de quién leer el perfil.
    expect(miPerfilTabFor({ support: null, membership: null, practitionerId: null })).toEqual({ show: false, attends: false });
  });

  it("pestaña conocida (`?tab=mi-perfil`), rótulo «Mi perfil», antes de «Mi agenda» en el orden", () => {
    expect(CONFIG_TABS).toContain("mi-perfil");
    expect(parseConfigTab("mi-perfil")).toBe("mi-perfil");
    expect(CONFIG_TAB_LABEL["mi-perfil"]).toBe("Mi perfil");
    // GA C7 SET-1 (C-SET1): «Mi cuenta» es Mi perfil · Avisos · Mi agenda (antes Mi perfil iba pegada a Mi agenda).
    expect(CONFIG_TABS.indexOf("mi-perfil")).toBeLessThan(CONFIG_TABS.indexOf("mi-agenda"));
    expect(CONFIG_TABS[0]).toBe("mi-perfil");
    expect(configTabHref("mi-perfil")).toBe(MI_PERFIL_TAB_HREF);
  });

  it("por rol: la ve, es la primera de las personales y la inicial no cambia (el Titular sigue en General)", () => {
    const PERSONAL = ["mi-perfil", "mi-agenda", "avisos", "mis-fichas", "mercado-pago"];
    for (const [name, a] of Object.entries(ACCESS)) {
      const v = visibleConfigTabs({ ...a, miPerfil: true }, KINE);
      expect(v, name).toContain("mi-perfil");
      expect(v.filter((t) => PERSONAL.includes(t))[0], name).toBe("mi-perfil");
      // Sin el flag (tests viejos, soporte) no existe.
      expect(visibleConfigTabs(a, KINE), name).not.toContain("mi-perfil");
    }
    expect(initialConfigTab(undefined, visibleConfigTabs({ ...ACCESS["Titular que no atiende"], miPerfil: true }, KINE))).toBe("general");
    expect(initialConfigTab(undefined, visibleConfigTabs({ ...ACCESS["Titular que atiende"], miPerfil: true }, KINE))).toBe("general");
    expect(initialConfigTab(undefined, visibleConfigTabs({ ...ACCESS.Profesional, miPerfil: true }, KINE))).toBe("mi-agenda");
    // Deep-link: quien la ve entra directo.
    expect(initialConfigTab("mi-perfil", visibleConfigTabs({ ...ACCESS.Secretaria, miPerfil: true }, KINE))).toBe("mi-perfil");
  });

  it("la página: con `miPerfil` hay pestaña y `?tab=mi-perfil` la abre; sin él (soporte) no hay, y el link cae en la de siempre", () => {
    const html = page({ ...ACCESS["Titular que no atiende"] }, { miPerfil: perfil(false), initialTab: "mi-perfil" });
    expect(activeConfigTab(html)).toBe("mi-perfil");
    expect(html).toContain("data-mi-perfil-section=\"foto\"");
    const support = page({ ...ACCESS.Admin }, { miPerfil: null, initialTab: "mi-perfil", support: true });
    expect(configNavKeys(support)).not.toContain("mi-perfil");
    expect(activeConfigTab(support)).toBe("general");
  });
});

describe("[CF6D-PRF2] la foto para quien no atiende, sin el switch; la matrícula solo si atiende", () => {
  it("no atiende: «Subir foto» y el avatar, sin «Mostrar mi foto…» ni «Matrícula»", () => {
    const html = wrap(<MiPerfilPanel data={perfil(false)} />);
    expect(fileInput(html)).not.toBeNull();
    expect(text(html)).toContain(PHOTO_COPY.upload);
    expect(switchTag(html)).toBeNull();
    expect(text(html)).not.toContain(PHOTO_COPY.publicLabel);
    expect(text(html)).toContain(MI_PERFIL_COPY.photoIntroStaff);
    expect(text(html)).not.toContain(PHOTO_COPY.intro);
    expect(html).not.toContain('data-mi-perfil-section="matricula"');
    expect(text(html)).not.toContain(USER_LICENSE_COPY.intro);
  });

  it("atiende: foto con el switch de ESTE consultorio y la matrícula al lado", () => {
    const html = wrap(<MiPerfilPanel data={perfil(true, PHOTO, true)} />);
    expect(html).toContain(`src="${PHOTO}"`);
    expect(switchTag(html)).toContain('aria-checked="true"');
    expect(text(html)).toContain(PHOTO_COPY.intro);
    const order = Array.from(html.matchAll(/data-mi-perfil-section="([^"]+)"/g), (x) => x[1]);
    expect(order).toEqual(["foto", "matricula", "presentacion"]);
    expect(text(html)).toContain(USER_LICENSE_COPY.section);
  });

  it("`PhotoSection` con `showPublicSwitch={false}`: la foto sola (el switch es del `Practitioner`)", () => {
    const html = wrap(<PhotoSection initial={{ url: PHOTO, showPublic: true }} name="Ana Gómez" showPublicSwitch={false} />);
    expect(switchTag(html)).toBeNull();
    expect(html).not.toContain("data-photo-public-hint");
    expect(text(html)).toContain(PHOTO_COPY.change);
  });
});

describe("[CF6D-PRF3] «Mi agenda»: sin «Tu perfil», con la línea que lleva a «Mi perfil»", () => {
  it("no monta la foto ni la matrícula; la línea es la última, con el link a la pestaña", () => {
    const html = wrap(<MiAgendaPanel data={AGENDA} agendaCatalog={{ locations: [], rooms: [] }} onGoToPerfil={() => {}} />);
    const order = Array.from(html.matchAll(/data-mi-agenda-section="([^"]+)"/g), (x) => x[1]);
    expect(order).toEqual(["servicios", "horarios", "excepciones", "turnero", "avisos", "mi-perfil"]);
    expect(html).not.toContain("data-photo-section");
    expect(fileInput(html)).toBeNull();
    expect(html).not.toContain("data-mi-agenda-subsection");
    const line = /<div[^>]*data-mi-agenda-section="mi-perfil"[\s\S]*?<\/div>/.exec(html)?.[0] ?? "";
    // `text()` separa cada etiqueta con un espacio: «… están en [Mi perfil].» se lee «… están en Mi perfil .».
    expect(text(line)).toContain(`${MI_PERFIL_COPY.agendaLine} ${MI_PERFIL_COPY.agendaLink} .`);
    expect(line).toMatch(new RegExp(`<a href="${MI_PERFIL_TAB_HREF.replace("?", "\\?")}"[^>]*>${MI_PERFIL_COPY.agendaLink}</a>`));
  });

  it("la página pasa el cambio de pestaña con el dirty-guard (`onGoToPerfil`) cuando «Mi perfil» existe", () => {
    const html = page(
      { ...ACCESS.Profesional },
      { miAgenda: AGENDA, miPerfil: perfil(true, PHOTO), initialTab: "mi-agenda" }
    );
    expect(activeConfigTab(html)).toBe("mi-agenda");
    expect(html).toContain('data-mi-agenda-section="mi-perfil"');
  });
});

describe("[CF6D-PRF4] menú de cuenta (escritorio): «Mi perfil» arriba de «Mi perfil público»", () => {
  const panel = (own: boolean, showPublicProfile: boolean) =>
    wrap(
      <AccountMenuPanel
        name="Ana Gómez"
        brandName="Consultorio TMP"
        ownPublicBooking={own ? { practitionerId: "p1", enabled: true } : null}
        canSwitch={false}
        showPublicProfile={showPublicProfile}
        setOpen={() => {}}
      />
    );

  it("quien no atiende también la tiene (es su único camino a la foto); va a `?tab=mi-perfil`", () => {
    const html = panel(false, false);
    expect(html).toMatch(new RegExp(`<a href="${MY_PROFILE_HREF.replace("?", "\\?")}" role="menuitem"[^>]*>[\\s\\S]*?Mi perfil</a>`));
  });

  it("con «Mi perfil público», «Mi perfil» va justo antes", () => {
    const html = panel(true, true);
    const own = html.indexOf(`href="${MY_PROFILE_HREF}"`);
    const pub = html.indexOf('href="/cuenta/perfil-publico"');
    expect(own).toBeGreaterThan(-1);
    expect(pub).toBeGreaterThan(own);
    const between = html.slice(own, pub);
    expect((between.match(/role="menuitem"/g) ?? []).length).toBe(1);
  });

  it("el destino del menú es el de la pestaña", () => {
    expect(MY_PROFILE_HREF).toBe(configTabHref("mi-perfil"));
  });
});

describe("[CF6D-PRF5] «Más» de la PWA: «Mi perfil» arriba de «Mi perfil público»", () => {
  const drawer = (role: "OWNER" | "ASSISTANT" | "PRACTITIONER", publicProfile: boolean) =>
    wrap(
      <TenantChoiceProvider options={[]} activeTenantId="a" switchTenant={null} publicProfile={publicProfile}>
        <MobileNavDrawer open onClose={() => {}} isPlatformAdmin={false} caps={Array.from(capabilitiesFor(role))} onOpenAppearance={() => {}} />
      </TenantChoiceProvider>
    );

  it("todo miembro (la Secretaria también) tiene la fila, que va a `?tab=mi-perfil`", () => {
    for (const role of ["OWNER", "ASSISTANT", "PRACTITIONER"] as const) {
      const html = drawer(role, false);
      expect(html, role).toMatch(new RegExp(`<a[^>]*href="${MY_PROFILE_HREF.replace("?", "\\?")}"[^>]*>[\\s\\S]*?Mi perfil<`));
    }
  });

  it("con el directorio prendido, «Mi perfil» va justo antes de «Mi perfil público»", () => {
    const html = drawer("PRACTITIONER", true);
    const own = html.indexOf(`href="${MY_PROFILE_HREF}"`);
    const pub = html.indexOf('href="/cuenta/perfil-publico"');
    expect(own).toBeGreaterThan(-1);
    expect(pub).toBeGreaterThan(own);
    // Entre los dos `href` solo cabe la apertura de la fila de «Mi perfil público» (ninguna otra fila en el medio).
    expect((html.slice(own, pub).match(/<a /g) ?? []).length).toBe(1);
  });
});

describe("[CF6D-PRF6] menú de cuenta de la BARRA LATERAL (`ProfileMenu`, chrome default de escritorio): «Mi perfil» (QF-E2E-B-H1)", () => {
  const menu = (own: boolean) =>
    wrap(
      <ProfileMenu
        name="Ana Gómez"
        preferences={DEFAULT_PREFERENCES}
        ownPublicBooking={own ? { practitionerId: "p1", enabled: true } : null}
        defaultOpen
      />
    );
  const items = (html: string) => Array.from(html.matchAll(/<(a|button)[^>]*role="menuitem"[^>]*>[\s\S]*?<\/\1>/g), (x) => x[0]);

  it("quien no atiende también la tiene (su único camino a la foto en la compu); va a `?tab=mi-perfil` con el avatar de 18", () => {
    const html = menu(false);
    const entry = items(html).find((i) => i.includes(`href="${MY_PROFILE_HREF}"`)) ?? "";
    expect(text(entry)).toContain("Mi perfil");
    expect(entry).toContain("data-my-profile");
    // ZB-6: el avatar del mismo tamaño que en el menú del topbar (decorativo: el texto ya dice adónde va).
    expect(entry).toMatch(/<span aria-hidden="true"[^>]*>[\s\S]*?(width|height):\s*18px/);
  });

  it("va después de «Cambiar de consultorio» y antes de «Seguridad de la cuenta», también para quien atiende", () => {
    for (const own of [false, true]) {
      const labels = items(menu(own)).map((i) => text(i).trim());
      const at = labels.findIndex((l) => l.endsWith("Mi perfil"));
      expect(at, String(own)).toBeGreaterThan(-1);
      expect(labels[at + 1], String(own)).toContain("Seguridad de la cuenta");
    }
  });
});
