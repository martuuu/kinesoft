/**
 * [CF6D-GRD1] Mapa de funciones por rol (CF6d, C-QF-GRD punto 1; lo pidió Martin con el ítem 4 de §37.1: «si pasó con la
 * foto, puede pasar con cualquier spec o con seguridad»).
 *
 * Por qué existe: la foto de perfil «desapareció» sin que nadie la borrara. CF4 W2 (`efcf3e9`) la mandó al final de «Mi
 * agenda»; el Titular entra a Configuración por General y quien no atiende no tiene «Mi agenda», así que no la encontraba
 * (§37.1, hallazgo 4). Los tests de entonces fijaban la reubicación de la sección, no si cada uno seguía llegando. Esta tabla
 * fija QUIÉN LLEGA A QUÉ: por cada perfil, las pestañas de Configuración (en orden), la inicial, el menú de cuenta del
 * escritorio y el «Más» de la PWA. **Cambiar quién llega a qué obliga a editar `MAP` y a escribir el motivo en su `why`**
 * (con la decisión o el ID de la sesión). Si un cambio rompe esta tabla sin que nadie lo haya pedido, eso es el bug.
 *
 * Símbolos REALES, sin mocks de la función bajo test:
 *  - capacidades: `capabilitiesForMember` (la matriz de siempre, con delegaciones, cortes de staff y de co-titular) y
 *    `SUPPORT_CAPS`;
 *  - gates del loader: `gatesFor` de `lib/configuracion-page-loader.ts` (+ `isClinicalSelf`). Es privado y esta sesión es
 *    dueña solo de tests, así que se compila desde la FUENTE del loader con esbuild y corre con sus dependencias reales.
 *    Si `gatesFor` empieza a usar algo nuevo, la construcción tira y el test lo dice (handoff QF-GRD → INT-W3 / DOC:
 *    exportarlo puro y reemplazar esto por un import). `miPerfilTabFor` y `whatsappTabFor` se importan;
 *  - armado de `access`: el de `app/(app)/configuracion/page.tsx` + `ConfiguracionClient`. Ese pegamento no es una función
 *    exportable; se replica en `accessOf` y se ANCLA por texto (claves exactas de los dos objetos y de `ConfigTabAccess`),
 *    así una pestaña nueva con su flag no puede quedar fuera del mapa;
 *  - pestañas: `visibleConfigTabs` / `initialConfigTab`; menús: `AccountMenuPanel`, `ProfileMenu` (el menú de cuenta de la
 *    barra lateral, el chrome default de escritorio; CF6d Z, QF-E2E-B-H1) y `MobileNavDrawer` renderizados (con
 *    `ownPublicBooking` y `showPublicProfile` armados como el layout `(app)`, `TopbarAccountMenu` y el Inicio).
 * Se mockean solo lo de Next (`next/navigation`, `next/cache`, `react.cache`) y el ENTORNO (`lib/env`, `lib/directory-mode`):
 * la tabla es con todo prendido (cobros online, directorio, WhatsApp y VAPID), lo máximo a lo que se puede llegar; el bloque
 * «todo apagado» fija qué cae con el entorno de prod de hoy, y nada más.
 *
 * Supuestos (los mismos del loader con datos): el profesional que atiende tiene su fila de `Practitioner` (sin ella «Mis
 * fichas» y «Mi agenda» vienen en null), un solo consultorio (sin «Cambiar de consultorio») y módulos de Kinesiología CLINICA.
 * «Instalar la app» no aparece en el render del server (la decide el navegador): no está en los menús.
 */
import { describe, expect, it, vi } from "vitest";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";

const { ENV } = vi.hoisted(() => ({
  ENV: {
    mp: "live" as "off" | "live",
    directory: "public" as "off" | "public",
    whatsapp: "live" as "off" | "live",
    vapid: true,
  },
}));
vi.mock("@/lib/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/env")>()),
  mpConnectMode: () => ENV.mp,
  whatsappMode: () => ENV.whatsapp,
  webPushVapid: () => (ENV.vapid ? { publicKey: "pub", privateKey: "priv", subject: "mailto:x@test.local" } : null),
}));
vi.mock("@/lib/directory-mode", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/directory-mode")>()),
  directoryMode: () => ENV.directory,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T,>(fn: T) => fn };
});

import { CONFIG_TABS, initialConfigTab, visibleConfigTabs, type ConfigTabAccess, type Tab } from "@/components/configuracion/controls";
import { AccountMenuPanel } from "@/components/layout/topbar-account-menu-panel";
import { showsPublicProfileEntry } from "@/components/layout/topbar-account-menu";
import { MobileNavDrawer } from "@/components/layout/mobile-nav-drawer";
import { ProfileMenu } from "@/components/global/profile-menu";
import { DEFAULT_PREFERENCES } from "@/lib/preferences-constants";
import { OnlinePaymentsProvider } from "@/components/layout/sidebar";
import { TenantChoiceProvider } from "@/components/layout/tenant-switcher";
import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import { TenantBrandProvider } from "@/components/layout/tenant-brand-context";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { capabilitiesForMember, isCoOwner, SUPPORT_CAPS, type Capability } from "@/lib/capabilities";
import { isClinicalMember } from "@/lib/roles-core";
import { isPatientOwnerRecipient } from "@/lib/push-events-logic";
import { modulesFor, roomsEnabled, type TenantEntitlements } from "@/lib/tenant-modules";
import { archiveAccessOf, canSeeArchives } from "@/lib/archive-logic";
import { mpConnectMode, webPushVapid } from "@/lib/env";
import { directoryMode } from "@/lib/directory-mode";
import { miPerfilTabFor, whatsappTabFor } from "@/lib/configuracion-page-loader";
import type { MemberAccess } from "@/lib/saas-plans-types";

const ENT = {
  vertical: "KINESIOLOGY",
  plan: "CLINICA",
  publicBookingEnabled: true,
  moduleGrants: [],
  moduleRevokes: [],
} as unknown as TenantEntitlements;
const KINE = Array.from(modulesFor(ENT));

// ─── Los gates REALES del loader (fuente compilada; ver cabecera) ───────────────────────────────────────────────────

const read = (p: string) => readFileSync(p, "utf8");
const LOADER_SRC = read("lib/configuracion-page-loader.ts");

function extractFn(src: string, name: string): string {
  const at = src.indexOf(`\nfunction ${name}(`);
  if (at < 0) throw new Error(`lib/configuracion-page-loader.ts ya no tiene \`function ${name}(\`: actualizá este mapa`);
  const end = src.indexOf("\n}\n", at);
  return src.slice(at + 1, end + 2);
}

/** Lo que `gatesFor` puede usar. Uno nuevo hace tirar la construcción: sumalo acá y revisá la tabla. */
const GATE_DEPS = { isClinicalMember, isPatientOwnerRecipient, miPerfilTabFor, modulesFor, roomsEnabled, mpConnectMode, directoryMode, webPushVapid };

type Gates = {
  team: boolean;
  sensitive: boolean;
  directory: boolean;
  fichas: boolean;
  miAgenda: boolean;
  miPerfil: boolean;
  avisos: boolean;
  onlinePayments: boolean;
  myMp: boolean;
};
const gatesFor = (() => {
  const js = transformSync(`${extractFn(LOADER_SRC, "isClinicalSelf")}\n${extractFn(LOADER_SRC, "gatesFor")}`, { loader: "ts" }).code;
  return new Function(...Object.keys(GATE_DEPS), `"use strict";\n${js}\nreturn gatesFor;`)(...Object.values(GATE_DEPS)) as (
    actor: unknown,
    caps: ReadonlySet<Capability>
  ) => Gates;
})();

// ─── Perfiles ───────────────────────────────────────────────────────────────────────────────────────────────────────

const m = (role: MemberAccess["role"], extra: Partial<MemberAccess> = {}): MemberAccess => ({
  role,
  clinical: false,
  grantSettings: false,
  grantBilling: false,
  ...extra,
});
type Profile = { membership: MemberAccess | null; practitionerId: string | null; support?: true };

/** Los 7 del contrato (C-QF-GRD) + las delegaciones que cambian lo que se ve + el soporte (no es miembro). */
const PROFILES = {
  "Titular que atiende": { membership: m("OWNER", { clinical: true }), practitionerId: "p_own" },
  "Titular que no atiende": { membership: m("OWNER"), practitionerId: null },
  "Co-titular": { membership: m("PRACTITIONER", { clinical: true, grantCoOwner: true }), practitionerId: "p_co" },
  Profesional: { membership: m("PRACTITIONER", { clinical: true }), practitionerId: "p_pro" },
  "Profesional con «Configuración»": { membership: m("PRACTITIONER", { clinical: true, grantSettings: true }), practitionerId: "p_cfg" },
  Secretaria: { membership: m("ASSISTANT"), practitionerId: null },
  "Secretaria con «Configuración»": { membership: m("ASSISTANT", { grantSettings: true }), practitionerId: null },
  Admin: { membership: m("ADMIN"), practitionerId: null },
  "Admin con «Configuración»": { membership: m("ADMIN", { grantSettings: true }), practitionerId: null },
  "Facturación": { membership: m("BILLING"), practitionerId: null },
  "Facturación con «Planes y pagos»": { membership: m("BILLING", { grantBilling: true }), practitionerId: null },
  Soporte: { membership: null, practitionerId: null, support: true },
} satisfies Record<string, Profile>;
type Name = keyof typeof PROFILES;
const CONTRACT_ROLES: readonly Name[] = [
  "Titular que atiende",
  "Titular que no atiende",
  "Co-titular",
  "Profesional",
  "Secretaria",
  "Admin",
  "Facturación",
];

const actorOf = (p: Profile) => ({
  tenantId: "t1",
  userId: "u1",
  support: p.support ? { sessionId: "s1", superadminEmail: "root@test.local" } : null,
  membership: p.membership,
  practitionerId: p.practitionerId,
  entitlements: ENT,
});
const capsOf = (p: Profile): ReadonlySet<Capability> =>
  p.support ? SUPPORT_CAPS : p.membership ? capabilitiesForMember(p.membership) : new Set<Capability>();

/**
 * `access` como lo arman la página (6 claves) y `ConfiguracionClient` (canExport + una por pestaña con datos del loader:
 * un gate en true = datos no null). `exportBlocked` vacío (ningún consultorio suspendido).
 */
function accessOf(p: Profile): Required<ConfigTabAccess> {
  const actor = actorOf(p);
  const caps = capsOf(p);
  const g = gatesFor(actor, caps);
  return {
    // app/(app)/configuracion/page.tsx
    tenantAdmin: caps.has("tenant.admin"),
    billing: caps.has("account.billing"),
    team: g.team,
    sensitive: g.sensitive,
    coOwner: !p.support && !!p.membership && isCoOwner(p.membership),
    archives: canSeeArchives(archiveAccessOf(actor as Parameters<typeof archiveAccessOf>[0], caps)),
    // components/configuracion/configuracion-client.tsx
    canExport: !p.support && caps.has("account.export"),
    directory: g.directory,
    fichas: g.fichas,
    onlinePayments: g.onlinePayments,
    myMp: g.myMp,
    whatsapp: whatsappTabFor(actor, caps) !== null,
    miAgenda: g.miAgenda,
    miPerfil: g.miPerfil,
    avisos: g.avisos,
  };
}

// ─── Menús renderizados ─────────────────────────────────────────────────────────────────────────────────────────────

/** Primer texto VISIBLE de un ítem (fuera de `aria-hidden`: íconos, el avatar con iniciales, el chevron): su rótulo. */
function label(inner: string): string {
  const hidden: boolean[] = [];
  for (const tok of inner.split(/(<[^>]+>)/)) {
    if (tok.startsWith("</")) hidden.pop();
    else if (tok.startsWith("<")) {
      if (!tok.endsWith("/>")) hidden.push(hidden.includes(true) || /aria-hidden="true"/.test(tok));
    } else if (!hidden.includes(true) && tok.trim()) return tok.replace(/\s+/g, " ").trim();
  }
  return "";
}

/** Menú de cuenta del escritorio. `ownPublicBooking` = el del layout `(app)` (ficha propia); el resto, `TopbarAccountMenu`. */
function accountMenu(p: Profile): string[] {
  const own = p.practitionerId ? { practitionerId: p.practitionerId, enabled: true, myMp: ENV.mp !== "off" } : null;
  const options = p.membership ? [{ role: p.membership.role }] : [];
  const html = renderToStaticMarkup(
    h(AccountMenuPanel, {
      name: "Ana Gómez",
      brandName: "Consultorio TMP",
      ownPublicBooking: own,
      canSwitch: false,
      showPublicProfile: ENV.directory !== "off" && showsPublicProfileEntry(own !== null, options),
      onOpenAppearance: () => {},
      setOpen: () => {},
    })
  );
  return [...html.matchAll(/<(a|button)[^>]*role="menuitem"[^>]*>([\s\S]*?)<\/\1>/g)].map((x) => label(x[2]));
}

/**
 * Menú de cuenta de la BARRA LATERAL (`ProfileMenu`, solo en el Inicio): el chrome default de escritorio
 * (`lib/ui-tier.ts`, `chrome: "sidebar"`). `ownPublicBooking` = el del Inicio (ficha propia). CF6d Z (QF-E2E-B-H1): el
 * mapa miraba solo el del topbar y este no tenía «Mi perfil»: el Titular que no atiende seguía sin camino a su foto en
 * la compu. «Instalar la app» y el switch del turnero bajan aparte (no hay en el render del server).
 */
function sidebarMenu(p: Profile): string[] {
  const own = p.practitionerId ? { practitionerId: p.practitionerId, enabled: true, myMp: ENV.mp !== "off" } : null;
  const menu = h(ProfileMenu, { name: "Ana Gómez", preferences: DEFAULT_PREFERENCES, ownPublicBooking: own, defaultOpen: true });
  const modules = h(TenantModulesProvider, { modules: KINE, vertical: "KINESIOLOGY", children: menu });
  const html = renderToStaticMarkup(h(ToastProvider, { children: h(ConfirmProvider, { children: modules }) }));
  return [...html.matchAll(/<(a|button)[^>]*role="menuitem"[^>]*>([\s\S]*?)<\/\1>/g)].map((x) => label(x[2]));
}

/** «Más» de la PWA con las caps del actor (las que el layout le pasa al chrome). */
function mas(p: Profile): string[] {
  const options = p.membership
    ? [{ tenantId: "t1", name: "Consultorio TMP", slug: "tmp", role: p.membership.role, vertical: "KINESIOLOGY" as const }]
    : [];
  const drawer = h(MobileNavDrawer, { open: true, onClose: () => {}, isPlatformAdmin: false, caps: Array.from(capsOf(p)), onOpenAppearance: () => {} });
  const choice = h(TenantChoiceProvider, { options, activeTenantId: "t1", switchTenant: null, publicProfile: ENV.directory !== "off", children: drawer });
  const online = h(OnlinePaymentsProvider, { value: ENV.mp !== "off", children: choice });
  const brand = h(TenantBrandProvider, { value: { name: "Consultorio TMP", logoUrl: null, palette: "sky" }, children: online });
  const modules = h(TenantModulesProvider, { modules: KINE, vertical: "KINESIOLOGY", children: brand });
  const html = renderToStaticMarkup(h(ToastProvider, { children: h(ConfirmProvider, { children: modules }) }));
  return [...html.matchAll(/<(a|button)[^>]*class="k-sheet-row[^"]*"[^>]*>([\s\S]*?)<\/\1>/g)].map((x) => label(x[2]));
}

// ─── EL MAPA (con todo prendido). Editarlo = escribir el motivo en `why`. ──────────────────────────────────────────

type Row = {
  tabs: readonly Tab[];
  initial: Tab;
  menu: readonly string[] | null;
  /** `ProfileMenu` (barra lateral del Inicio). */
  sidebar: readonly string[] | null;
  mas: readonly string[] | null;
  why: string;
};

/** Lo del consultorio que ve quien tiene «Configuración» y lo delicado (`tenant.sensitive`). */
const CONSULTORIO: readonly Tab[] = [
  "general",
  "sedes",
  "profesionales",
  "servicios",
  "obras-sociales",
  "cobros-online",
  "whatsapp",
  "diagnosticos",
  "directorio",
  "sitio-web",
  "usuarios",
];
/** Lo personal de quien atiende (con ficha propia). */
const ATIENDE: readonly Tab[] = ["mi-perfil", "mi-agenda", "avisos", "mis-fichas", "mercado-pago"];

const MENU_ATIENDE = [
  "Apariencia",
  "Mi agenda",
  "Ayuda y soporte",
  "Mi perfil",
  "Mi perfil público",
  "Mi Mercado Pago",
  "Seguridad de la cuenta",
  "Cerrar sesión",
];
const MENU_NO_ATIENDE = ["Apariencia", "Ayuda y soporte", "Mi perfil", "Seguridad de la cuenta", "Cerrar sesión"];
/** Menú de cuenta de la barra lateral (chrome default de escritorio), QF-E2E-B-H1: «Mi perfil» para todo miembro. */
const SIDEBAR_ATIENDE = ["Ajustes", "Mi perfil", "Seguridad de la cuenta", "Mi agenda", "Ayuda y soporte", "Mi Mercado Pago", "Cerrar sesión"];
const SIDEBAR_NO_ATIENDE = ["Ajustes", "Mi perfil", "Seguridad de la cuenta", "Ayuda y soporte", "Cerrar sesión"];
const AJUSTES = ["Configuración", "Apariencia", "Ayuda y soporte"];
const CLINICO = ["Planes", "Seguimiento", "Ejercicios", "Terapia Manual"];
const MAS_STAFF = ["Caja", "Cobros", "Reportes", ...AJUSTES, "Mi perfil", "Cerrar sesión"];

const MAP: Record<Name, Row> = {
  "Titular que atiende": {
    tabs: [...CONSULTORIO, "plan", "facturacion", ...ATIENDE, "archivados", "soporte", "exportar"],
    initial: "general",
    menu: MENU_ATIENDE,
    sidebar: SIDEBAR_ATIENDE,
    mas: [...CLINICO, "Caja", "Cobros", "Reportes", ...AJUSTES, "Mi perfil", "Mi perfil público", "Cerrar sesión"],
    why: "Todo (OWNER + clínico). Entra por General (D-CF3-13); «Mi perfil» primera de las personales (C-QF-PRF).",
  },
  "Titular que no atiende": {
    tabs: [...CONSULTORIO, "plan", "facturacion", "mi-perfil", "avisos", "archivados", "soporte", "exportar"],
    initial: "general",
    menu: MENU_NO_ATIENDE,
    sidebar: SIDEBAR_NO_ATIENDE,
    mas: MAS_STAFF,
    why: "Sin lo clínico (decisión 8, H-PL1): sin «Mi agenda», «Mis fichas», «Mi Mercado Pago» ni Planes/Seguimiento/Ejercicios. «Avisos» por «Paciente nuevo» (D-CF4-6, con VAPID). «Mi perfil» es su ÚNICO camino a la foto (hallazgo 4 de §37.1).",
  },
  "Co-titular": {
    tabs: [...CONSULTORIO, ...ATIENDE, "archivados", "soporte", "exportar"],
    initial: "general",
    menu: MENU_ATIENDE,
    sidebar: SIDEBAR_ATIENDE,
    mas: [...CLINICO, "Caja", "Cobros", "Reportes", ...AJUSTES, "Mi perfil", "Mi perfil público", "Cerrar sesión"],
    why: "Lo del Titular salvo la suscripción: nunca «Plan y uso» ni «Facturación»; «Exportar datos» sí (CF3b, decisión de Martin del 05-nov, CT-K1).",
  },
  Profesional: {
    tabs: [...ATIENDE, "archivados", "soporte"],
    initial: "mi-agenda",
    menu: MENU_ATIENDE,
    sidebar: SIDEBAR_ATIENDE,
    mas: [...CLINICO, "Caja", "Reportes", ...AJUSTES, "Mi perfil", "Mi perfil público", "Cerrar sesión"],
    why: "Lo personal + Archivados de lo propio + Soporte (PL-F1b). Entra por «Mi agenda» (D-CF3-13). Sin «Cobros» (la plata online del consultorio).",
  },
  "Profesional con «Configuración»": {
    tabs: [...CONSULTORIO, ...ATIENDE, "archivados", "soporte"],
    initial: "general",
    menu: MENU_ATIENDE,
    sidebar: SIDEBAR_ATIENDE,
    mas: [...CLINICO, "Caja", "Reportes", ...AJUSTES, "Mi perfil", "Mi perfil público", "Cerrar sesión"],
    why: "«Configuración» le abre lo del consultorio y lo delicado (T3, decisión 4 del 19-oct); la suscripción y Exportar, no.",
  },
  Secretaria: {
    tabs: ["mi-perfil", "archivados", "soporte"],
    initial: "mi-perfil",
    menu: MENU_NO_ATIENDE,
    sidebar: SIDEBAR_NO_ATIENDE,
    mas: MAS_STAFF,
    why: "Sin delegaciones: «Mi perfil» (C-QF-PRF; antes entraba por Soporte, QF-PRF-D3), Archivados de lo que opera (C-ARC3) y Soporte.",
  },
  "Secretaria con «Configuración»": {
    tabs: ["general", "sedes", "profesionales", "servicios", "obras-sociales", "diagnosticos", "mi-perfil", "archivados", "soporte"],
    initial: "general",
    menu: MENU_NO_ATIENDE,
    sidebar: SIDEBAR_NO_ATIENDE,
    mas: MAS_STAFF,
    why: "Corte de staff (T3, decisión 3 del 19-oct): lo operativo, nunca lo delicado (cobros online, WhatsApp, directorio, sitio web, usuarios).",
  },
  Admin: {
    tabs: ["mi-perfil", "archivados", "soporte"],
    initial: "mi-perfil",
    menu: MENU_NO_ATIENDE,
    sidebar: SIDEBAR_NO_ATIENDE,
    mas: MAS_STAFF,
    why: "ADMIN sin «Configuración» delegada (PL-1, C-PL5): como la Secretaria. Nunca atiende (§20.17).",
  },
  "Admin con «Configuración»": {
    tabs: [...CONSULTORIO, "mi-perfil", "archivados", "soporte"],
    initial: "general",
    menu: MENU_NO_ATIENDE,
    sidebar: SIDEBAR_NO_ATIENDE,
    mas: MAS_STAFF,
    why: "El ADMIN de siempre (backfill de M8): lo del consultorio y lo delicado; ni la suscripción ni Exportar (BO5-C).",
  },
  "Facturación": {
    tabs: ["mi-perfil", "soporte"],
    initial: "mi-perfil",
    menu: MENU_NO_ATIENDE,
    sidebar: SIDEBAR_NO_ATIENDE,
    mas: ["Cobros", "Reportes", ...AJUSTES, "Mi perfil", "Cerrar sesión"],
    why: "«Mi perfil» y Soporte. Sin Archivados (ARC-K-H4: ningún tipo le corresponde) ni Caja.",
  },
  "Facturación con «Planes y pagos»": {
    tabs: ["mi-perfil", "soporte"],
    initial: "mi-perfil",
    menu: MENU_NO_ATIENDE,
    sidebar: SIDEBAR_NO_ATIENDE,
    mas: ["Cobros", "Reportes", ...AJUSTES, "Mi perfil", "Cerrar sesión"],
    why: "«Planes y pagos» no le abre nada: el corte de staff le saca `account.billing` (T3, decisión 3). Ver QF-GRD-H7.",
  },
  Soporte: {
    tabs: [...CONSULTORIO, "archivados", "soporte"],
    initial: "general",
    menu: null,
    sidebar: null,
    mas: null,
    why: "No es miembro: sin «Mi perfil» (su foto no es de este consultorio), sin la suscripción ni Exportar (BO-D4); lo del consultorio en solo lectura (SUPPORT_CAPS). El chrome no sabe si es soporte (QF-PRF-D2): sus menús no se fijan acá.",
  },
};

// ─── Tests ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const PROFILE_NAMES = Object.keys(PROFILES) as Name[];
const MEMBERS = PROFILE_NAMES.filter((n) => n !== "Soporte");

describe("[CF6D-GRD1] mapa de funciones por rol: pestañas de Configuración, menú de cuenta y «Más» (todo prendido)", () => {
  it("están los 7 perfiles del contrato y cada fila dice por qué", () => {
    for (const n of CONTRACT_ROLES) expect(MAP[n], n).toBeDefined();
    for (const n of PROFILE_NAMES) expect(MAP[n].why.length, n).toBeGreaterThanOrEqual(20);
  });

  it.each(PROFILE_NAMES)("%s: pestañas visibles (en orden) e inicial", (n) => {
    const vis = visibleConfigTabs(accessOf(PROFILES[n]), KINE);
    expect(vis, n).toEqual(MAP[n].tabs);
    expect(initialConfigTab(undefined, vis), n).toBe(MAP[n].initial);
  });

  it.each(MEMBERS)("%s: menú de cuenta del escritorio", (n) => {
    expect(accountMenu(PROFILES[n]), n).toEqual(MAP[n].menu);
  });

  it.each(MEMBERS)("%s: menú de cuenta de la barra lateral (chrome default de escritorio, QF-E2E-B-H1)", (n) => {
    expect(sidebarMenu(PROFILES[n]), n).toEqual(MAP[n].sidebar);
  });

  it.each(MEMBERS)("%s: «Más» de la PWA", (n) => {
    expect(mas(PROFILES[n]), n).toEqual(MAP[n].mas);
  });

  it("«Mi perfil» (la foto): todo miembro la tiene en Configuración, en el menú de cuenta y en el «Más», y `?tab=mi-perfil` la abre; el soporte no", () => {
    for (const n of MEMBERS) {
      const vis = visibleConfigTabs(accessOf(PROFILES[n]), KINE);
      expect(vis, n).toContain("mi-perfil");
      expect(initialConfigTab("mi-perfil", vis), n).toBe("mi-perfil");
      expect(accountMenu(PROFILES[n]), n).toContain("Mi perfil");
      expect(sidebarMenu(PROFILES[n]), n).toContain("Mi perfil");
      expect(mas(PROFILES[n]), n).toContain("Mi perfil");
    }
    expect(visibleConfigTabs(accessOf(PROFILES.Soporte), KINE)).not.toContain("mi-perfil");
  });

  it("toda pestaña de Configuración la ve alguien (una pestaña nueva entra al mapa o no existe para nadie)", () => {
    const reached = new Set(PROFILE_NAMES.flatMap((n) => MAP[n].tabs));
    expect([...CONFIG_TABS].filter((t) => !reached.has(t))).toEqual([]);
  });
});

describe("[CF6D-GRD1] todo apagado (el entorno de prod de hoy): qué cae y nada más", () => {
  const OFF_TABS: readonly Tab[] = ["cobros-online", "whatsapp", "directorio", "mercado-pago"];
  const OFF_ITEMS = ["Mi perfil público", "Mi Mercado Pago", "Cobros"];
  const off = <T,>(fn: () => T): T => {
    const saved = { ...ENV };
    Object.assign(ENV, { mp: "off", directory: "off", whatsapp: "off", vapid: false });
    try {
      return fn();
    } finally {
      Object.assign(ENV, saved);
    }
  };

  it.each(PROFILE_NAMES)("%s", (n) => {
    const p = PROFILES[n];
    const row = MAP[n];
    // Sin VAPID, «Avisos» se va solo para quien no atiende (su único evento es el push de «Paciente nuevo», CF4 ZF2).
    const attends = row.tabs.includes("mi-agenda");
    const kept = (t: Tab) => !OFF_TABS.includes(t) && !(t === "avisos" && !attends);
    off(() => {
      expect(visibleConfigTabs(accessOf(p), KINE), n).toEqual(row.tabs.filter(kept));
      if (row.menu) expect(accountMenu(p), n).toEqual(row.menu.filter((i) => !OFF_ITEMS.includes(i)));
      if (row.sidebar) expect(sidebarMenu(p), n).toEqual(row.sidebar.filter((i) => !OFF_ITEMS.includes(i)));
      if (row.mas) expect(mas(p), n).toEqual(row.mas.filter((i) => !OFF_ITEMS.includes(i)));
    });
  });
});

describe("[CF6D-GRD1] anclas: el armado de `access` que replica `accessOf` sigue siendo el de la app", () => {
  const keysOf = (body: string) =>
    [...body.matchAll(/^\s*(?:\.\.\.)?([A-Za-z]+)\??\s*[:,]/gm)].map((x) => x[1]).filter((k) => k !== "props");
  const between = (src: string, start: string, end: string) => {
    const at = src.indexOf(start);
    expect(at, start).toBeGreaterThan(-1);
    return src.slice(at + start.length, src.indexOf(end, at + start.length));
  };

  it("`ConfigTabAccess` tiene exactamente las claves que arma `accessOf` (una pestaña con flag nuevo obliga a mirar el mapa)", () => {
    const type = between(read("components/configuracion/controls.tsx"), "export type ConfigTabAccess = {", "\n};");
    expect(keysOf(type).sort()).toEqual(Object.keys(accessOf(PROFILES.Profesional)).sort());
  });

  it("la página arma `tenantAdmin, billing, team, sensitive, coOwner, archives` y el cliente suma canExport + un flag por pestaña con datos", () => {
    const page = between(read("app/(app)/configuracion/page.tsx"), "access={{", "}}");
    expect(keysOf(page).sort()).toEqual(["archives", "billing", "coOwner", "sensitive", "team", "tenantAdmin"]);
    const client = between(read("components/configuracion/configuracion-client.tsx"), "const access: ConfigTabAccess = {", "\n  };");
    expect(keysOf(client).sort()).toEqual(
      ["avisos", "canExport", "directory", "fichas", "miAgenda", "miPerfil", "myMp", "onlinePayments", "whatsapp"].sort()
    );
  });

  it("`gatesFor` corre desde la fuente del loader con sus dependencias reales (si suma una, esto tira)", () => {
    const p = PROFILES["Titular que no atiende"];
    const g = gatesFor(actorOf(p), capsOf(p));
    expect(Object.keys(g)).toEqual(
      expect.arrayContaining(["team", "sensitive", "directory", "fichas", "miAgenda", "miPerfil", "avisos", "onlinePayments", "myMp"])
    );
    expect(g.miPerfil).toBe(true);
    expect(g.miAgenda).toBe(false);
  });
});
