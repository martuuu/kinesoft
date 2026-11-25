/**
 * GA SET-1, sesión 1-A: el registro único de pestañas de Configuración (`lib/path-hints.ts`, C-SET1), los alias de URL
 * (C-SET2, Anexo B), quién ve cada pestaña (`components/configuracion/controls.tsx`, C-SET3), la inicial por rol
 * (D-SET-25), el gate de «Avisos» del loader (C-SET3) y las URL de la barra (§2.5). Símbolos reales; el gate del loader
 * se compila desde la fuente (es privado, como en `cf6d-feature-map.test.ts`) con sus dependencias reales y el entorno
 * mockeado.
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";

const { ENV } = vi.hoisted(() => ({ ENV: { vapid: true } }));
vi.mock("@/lib/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/env")>()),
  mpConnectMode: () => "live",
  whatsappMode: () => "live",
  webPushVapid: () => (ENV.vapid ? { publicKey: "pub", privateKey: "priv", subject: "mailto:x@test.local" } : null),
}));
vi.mock("@/lib/directory-mode", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/directory-mode")>()),
  directoryMode: () => "public",
}));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T,>(fn: T) => fn };
});

import {
  CONFIG_TAB_ALIASES,
  CONFIG_TAB_DESC,
  CONFIG_TAB_GROUPS,
  CONFIG_TAB_KEYS,
  CONFIG_TAB_LABEL,
  PATH_HINTS,
  configAliasRedirect,
  configTabGroupOf,
  configTabLocation,
  configTabTarget,
  isConfigTabKey,
  resolveConfigTabAlias,
} from "@/lib/path-hints";
import { initialConfigTab, visibleConfigTabs, type ConfigTabAccess, type Tab } from "@/components/configuracion/controls";
import { capabilitiesForMember, SUPPORT_CAPS, type Capability } from "@/lib/capabilities";
import { isClinicalMember } from "@/lib/roles-core";
import { isPatientOwnerRecipient } from "@/lib/push-events-logic";
import { modulesFor, roomsEnabled, type TenantEntitlements, type TenantModule } from "@/lib/tenant-modules";
import { mpConnectMode, webPushVapid } from "@/lib/env";
import { directoryMode } from "@/lib/directory-mode";
import { miPerfilTabFor } from "@/lib/configuracion-page-loader";
import { PROFILES, type Profile } from "@/tests/helpers/feature-map";
import { homesOf, linksOf, markersOf, stripComments } from "@/tests/helpers/single-home";

describe("[GA-SET-1A-1] registro único de pestañas (C-SET1)", () => {
  it("cada clave está en exactamente un grupo y aplanar los grupos da `CONFIG_TAB_KEYS` en el mismo orden", () => {
    const flat = CONFIG_TAB_GROUPS.flatMap((g) => g.tabs);
    expect(flat).toEqual([...CONFIG_TAB_KEYS]);
    for (const k of CONFIG_TAB_KEYS) expect(flat.filter((t) => t === k), k).toHaveLength(1);
    expect(new Set(CONFIG_TAB_KEYS).size).toBe(CONFIG_TAB_KEYS.length);
  });

  it("las 8 secciones de §2.2, en orden; «Ayuda» fija al pie y es la única `pinned`", () => {
    expect(CONFIG_TAB_GROUPS.map((g) => [g.id, g.label])).toEqual([
      ["cuenta", "Mi cuenta"],
      ["consultorio", "Consultorio"],
      ["agenda-turnos", "Agenda y turnos"],
      ["cobros", "Cobros"],
      ["equipo", "Equipo"],
      ["suscripcion", "Suscripción"],
      ["datos", "Datos"],
      ["ayuda", "Ayuda"],
    ]);
    expect(CONFIG_TAB_GROUPS.filter((g) => g.pinned).map((g) => g.id)).toEqual(["ayuda"]);
    for (const g of CONFIG_TAB_GROUPS) {
      expect(g.hint.length, g.id).toBeGreaterThan(10);
      expect(g.hint, g.id).not.toMatch(/[→›]/);
    }
  });

  it("hay rótulo y descripción para cada clave, sin «→» ni «›»; los rótulos de D-SET-4", () => {
    for (const k of CONFIG_TAB_KEYS) {
      expect(CONFIG_TAB_LABEL[k], k).toBeTruthy();
      expect(CONFIG_TAB_DESC[k], k).toMatch(/\.$/);
      expect(`${CONFIG_TAB_LABEL[k]} ${CONFIG_TAB_DESC[k]}`, k).not.toMatch(/[→›]/);
    }
    expect(Object.keys(CONFIG_TAB_LABEL).sort()).toEqual([...CONFIG_TAB_KEYS].sort());
    expect(Object.keys(CONFIG_TAB_DESC).sort()).toEqual([...CONFIG_TAB_KEYS].sort());
    expect(CONFIG_TAB_LABEL.general).toBe("Datos del consultorio");
    expect(CONFIG_TAB_LABEL.sedes).toBe("Sedes y salas");
    expect(CONFIG_TAB_LABEL.usuarios).toBe("Usuarios y permisos");
    expect(CONFIG_TAB_LABEL["cobros-online"]).toBe("Mercado Pago del consultorio");
    expect(CONFIG_TAB_LABEL.soporte).toBe("Mensajes con soporte");
    expect(CONFIG_TAB_LABEL.exportar).toBe("Respaldo y exportación");
    expect(CONFIG_TAB_LABEL.plan).toBe("Plan y uso");
    expect(CONFIG_TAB_LABEL.facturacion).toBe("Facturación");
  });

  it("`PATH_HINTS` tiene un hint por clave con `within: \"Configuración\"`; `configTabGroupOf` la ubica", () => {
    for (const k of CONFIG_TAB_KEYS) {
      expect(PATH_HINTS[k], k).toEqual({ label: CONFIG_TAB_LABEL[k], within: "Configuración", href: `/configuracion?tab=${k}` });
      expect(configTabGroupOf(k).tabs, k).toContain(k);
    }
    expect(configTabGroupOf("politica").label).toBe("Cobros");
    expect(configTabGroupOf("accesos-soporte").id).toBe("ayuda");
  });

  it("D-SET-3: se conservan las 20 claves de antes salvo `mis-fichas`; las nuevas son las 5 de SET-1, `seguridad` de SET-3 y `mi-whatsapp` de GA WA2", () => {
    const OLD = [
      "general", "sedes", "profesionales", "servicios", "obras-sociales", "cobros-online", "whatsapp", "diagnosticos",
      "directorio", "sitio-web", "usuarios", "plan", "facturacion", "mi-perfil", "mi-agenda", "avisos", "mercado-pago",
      "archivados", "soporte", "exportar",
    ];
    for (const k of OLD) expect(isConfigTabKey(k), k).toBe(true);
    expect(isConfigTabKey("mis-fichas")).toBe(false);
    // SET-3U: la pestaña «Seguridad» de Mi cuenta ya existe.
    expect(isConfigTabKey("seguridad")).toBe(true);
    expect(CONFIG_TAB_KEYS.filter((k) => !OLD.includes(k)).sort()).toEqual(["acceso-hc", "accesos-soporte", "agenda", "mi-whatsapp", "politica", "seguridad", "turnero"]);
  });

  it("`lib/path-hints.ts` sigue puro (sin React ni Next): solo importa la marca", () => {
    const imports = readFileSync("lib/path-hints.ts", "utf8").split("\n").filter((l) => /^import\s/.test(l));
    expect(imports).toEqual(['import { BRAND_NAME } from "@/lib/brand";']);
  });
});

describe("[GA-SET-1A-2] alias de URL (C-SET2, Anexo B literal)", () => {
  it("la tabla es la del Anexo B", () => {
    expect(CONFIG_TAB_ALIASES).toEqual([
      { from: "mis-fichas", to: "mi-perfil", toHash: "firma" },
      { from: "soporte", fromHash: "accesos", to: "accesos-soporte" },
      { from: "general", fromHash: "funciones", to: "turnero", toHash: "funciones" },
      { from: "general", fromHash: "portal-paciente", to: "politica", toHash: "plazos" },
    ]);
  });

  it.each([
    ["mis-fichas", null, { tab: "mi-perfil", hash: "firma" }],
    ["mis-fichas", "lo-que-sea", { tab: "mi-perfil", hash: "firma" }],
    ["soporte", "accesos", { tab: "accesos-soporte", hash: null }],
    ["soporte", "#accesos", { tab: "accesos-soporte", hash: null }],
    ["general", "funciones", { tab: "turnero", hash: "funciones" }],
    ["general", "portal-paciente", { tab: "politica", hash: "plazos" }],
  ] as const)("%s#%s → %j", (tab, hash, to) => {
    expect(resolveConfigTabAlias(tab, hash)).toEqual(to);
  });

  it("con otro hash, o sin hash, los que dependen del hash no matchean (siguen siendo pestañas válidas)", () => {
    expect(resolveConfigTabAlias("soporte", null)).toBeNull();
    expect(resolveConfigTabAlias("soporte", "otra")).toBeNull();
    expect(resolveConfigTabAlias("general", null)).toBeNull();
    expect(resolveConfigTabAlias("general", "contacto")).toBeNull();
    expect(resolveConfigTabAlias("cobros-online", null)).toBeNull();
    expect(resolveConfigTabAlias("usuarios", null)).toBeNull();
    expect(resolveConfigTabAlias(null, "accesos")).toBeNull();
    expect(resolveConfigTabAlias(undefined, undefined)).toBeNull();
  });

  it("nunca devuelve una clave inexistente", () => {
    for (const a of CONFIG_TAB_ALIASES) expect(isConfigTabKey(a.to), a.from).toBe(true);
  });

  it("servidor: `mis-fichas` redirige conservando `tenant`, `mp` y `nuevo`; lo demás no redirige", () => {
    expect(configAliasRedirect({ tab: "mis-fichas" })).toBe("/configuracion?tab=mi-perfil#firma");
    expect(configAliasRedirect({ tab: ["mis-fichas", "x"], tenant: "t9", mp: "ok", nuevo: "plan" })).toBe(
      "/configuracion?tab=mi-perfil&tenant=t9&mp=ok&nuevo=plan#firma"
    );
    expect(configAliasRedirect({ tab: "general" })).toBeNull();
    expect(configAliasRedirect({ tab: "soporte" })).toBeNull();
    expect(configAliasRedirect({})).toBeNull();
  });

  it("la página aplica la redirección antes de leer nada", () => {
    const src = readFileSync("app/(app)/configuracion/page.tsx", "utf8");
    const at = src.indexOf("configAliasRedirect(searchParams");
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(src.indexOf("await getActor()"));
  });
});

const ALL: ConfigTabAccess = {
  tenantAdmin: true,
  billing: true,
  team: true,
  canExport: true,
  directory: true,
  sensitive: true,
  fichas: true,
  miPerfil: true,
  miAgenda: true,
  avisos: true,
  onlinePayments: true,
  myMp: true,
  myWhatsApp: true,
  whatsapp: true,
  coOwner: false,
  archives: true,
  supportAccess: true,
};
const NONE: ConfigTabAccess = { tenantAdmin: false, billing: false, team: false, canExport: false };
const KINE: TenantModule[] = ["diagnostico", "evoluciones"];
const sees = (a: Partial<ConfigTabAccess>, t: Tab, modules: TenantModule[] = KINE) =>
  visibleConfigTabs({ ...NONE, ...a }, modules).includes(t);

describe("[GA-SET-1A-3] quién ve cada pestaña (C-SET3, una fila por regla)", () => {
  it("con todo, todas (en el orden del registro)", () => {
    expect(visibleConfigTabs(ALL, KINE)).toEqual([...CONFIG_TAB_KEYS]);
  });

  it.each([
    ["mi-perfil", { miPerfil: true }, {}],
    ["avisos", { avisos: true }, {}],
    ["mi-agenda", { miAgenda: true }, {}],
    ["mercado-pago", { myMp: true }, {}],
    ["mi-whatsapp", { myWhatsApp: true }, { whatsapp: true, myMp: true }],
    ["general", { tenantAdmin: true, sensitive: true }, { tenantAdmin: true }],
    ["sedes", { tenantAdmin: true }, { sensitive: true }],
    ["agenda", { tenantAdmin: true }, { sensitive: true }],
    ["servicios", { tenantAdmin: true }, { sensitive: true }],
    ["obras-sociales", { tenantAdmin: true }, { sensitive: true }],
    ["profesionales", { tenantAdmin: true }, { sensitive: true }],
    ["sitio-web", { sensitive: true }, { tenantAdmin: true }],
    ["directorio", { tenantAdmin: true, sensitive: true, directory: true }, { tenantAdmin: true, sensitive: true }],
    ["turnero", { tenantAdmin: true, sensitive: true }, { tenantAdmin: true }],
    ["politica", { tenantAdmin: true, sensitive: true }, { sensitive: true }],
    ["acceso-hc", { tenantAdmin: true, sensitive: true }, { tenantAdmin: true }],
    ["whatsapp", { sensitive: true, whatsapp: true }, { whatsapp: true }],
    ["cobros-online", { sensitive: true, onlinePayments: true }, { onlinePayments: true }],
    ["usuarios", { team: true, sensitive: true }, { team: true }],
    ["plan", { billing: true }, { billing: true, coOwner: true }],
    ["facturacion", { billing: true }, { billing: true, coOwner: true }],
    ["archivados", { archives: true }, {}],
    ["exportar", { canExport: true }, {}],
    ["accesos-soporte", { supportAccess: true }, {}],
  ] as const)("%s: la ve con %j y no con %j", (t, yes, no) => {
    expect(sees(yes, t)).toBe(true);
    expect(sees(no, t)).toBe(false);
  });

  it("soporte (Mensajes): siempre, también sin nada", () => {
    expect(visibleConfigTabs(NONE, [])).toEqual(["soporte"]);
  });

  it("diagnosticos: «Configuración» con el módulo Diagnóstico, o quien atiende con Evoluciones", () => {
    expect(sees({ tenantAdmin: true }, "diagnosticos", ["diagnostico"])).toBe(true);
    expect(sees({ tenantAdmin: true }, "diagnosticos", ["evoluciones"])).toBe(false);
    expect(sees({ fichas: true }, "diagnosticos", ["evoluciones"])).toBe(true);
    expect(sees({ fichas: true }, "diagnosticos", ["diagnostico"])).toBe(false);
    expect(sees({}, "diagnosticos", KINE)).toBe(false);
  });

  it("exportar: puede exportar, o es co-titular, o atiende con Evoluciones", () => {
    expect(sees({ coOwner: true }, "exportar", [])).toBe(true);
    expect(sees({ fichas: true }, "exportar", ["evoluciones"])).toBe(true);
    expect(sees({ fichas: true }, "exportar", [])).toBe(false);
  });

  it("`mis-fichas` ya no es una pestaña: `fichas` no abre nada propio", () => {
    expect(visibleConfigTabs({ ...NONE, fichas: true }, KINE)).toEqual(["diagnosticos", "exportar", "soporte"]);
  });
});

describe("[GA-SET-1A-4] `initialConfigTab` (D-SET-25)", () => {
  const all = [...CONFIG_TAB_KEYS] as Tab[];
  it("con `?tab=` visible, esa; desconocida o que no ve, la inicial del rol", () => {
    expect(initialConfigTab("plan", all)).toBe("plan");
    expect(initialConfigTab(["avisos", "x"], all)).toBe("avisos");
    expect(initialConfigTab("hackeo", all)).toBe("general");
    expect(initialConfigTab("plan", ["mi-perfil", "mi-agenda", "soporte"])).toBe("mi-agenda");
  });

  it("sin `tab`: general → mi-agenda → agenda → la primera visible → «soporte»", () => {
    expect(initialConfigTab(undefined, all)).toBe("general");
    expect(initialConfigTab(undefined, ["mi-perfil", "avisos", "mi-agenda", "soporte"])).toBe("mi-agenda");
    expect(initialConfigTab(undefined, ["mi-perfil", "avisos", "sedes", "agenda", "soporte"])).toBe("agenda");
    expect(initialConfigTab(undefined, ["mi-perfil", "soporte"])).toBe("mi-perfil");
    expect(initialConfigTab(undefined, [])).toBe("soporte");
  });

  it("aplica el alias antes de mirar si la ve: `mis-fichas` abre «Mi perfil»", () => {
    expect(initialConfigTab("mis-fichas", all)).toBe("mi-perfil");
    expect(initialConfigTab("mis-fichas", ["sedes", "soporte"])).toBe("sedes");
  });
});

// ─── El gate REAL de «Avisos» del loader (fuente compilada) ────────────────────────────────────────────────────────

const LOADER_SRC = readFileSync("lib/configuracion-page-loader.ts", "utf8");
function extractFn(name: string): string {
  const at = LOADER_SRC.indexOf(`\nfunction ${name}(`);
  if (at < 0) throw new Error(`lib/configuracion-page-loader.ts ya no tiene \`function ${name}(\``);
  return LOADER_SRC.slice(at + 1, LOADER_SRC.indexOf("\n}\n", at) + 2);
}
const GATE_DEPS = { isClinicalMember, isPatientOwnerRecipient, miPerfilTabFor, modulesFor, roomsEnabled, mpConnectMode, directoryMode, webPushVapid };
const gatesFor = (() => {
  const js = transformSync(`${extractFn("isClinicalSelf")}\n${extractFn("gatesFor")}`, { loader: "ts" }).code;
  return new Function(...Object.keys(GATE_DEPS), `"use strict";\n${js}\nreturn gatesFor;`)(...Object.values(GATE_DEPS)) as (
    actor: unknown,
    caps: ReadonlySet<Capability>
  ) => { avisos: boolean; avisosPush: boolean };
})();
const ENT = { vertical: "KINESIOLOGY", plan: "CLINICA", publicBookingEnabled: true, moduleGrants: [], moduleRevokes: [] } as unknown as TenantEntitlements;
const gates = (p: Profile) =>
  gatesFor(
    {
      tenantId: "t1",
      userId: "u1",
      support: p.support ? { sessionId: "s1", superadminEmail: "root@test.local" } : null,
      membership: p.membership,
      practitionerId: p.practitionerId,
      entitlements: ENT,
    },
    p.support ? SUPPORT_CAPS : p.membership ? capabilitiesForMember(p.membership) : new Set<Capability>()
  );

describe("[GA-SET-1A-5] gate de «Avisos» (C-SET3, D-SET-11)", () => {
  it("la Secretaria y el Admin (operan la agenda de todos) tienen «Avisos», sin push propio", () => {
    for (const n of ["Secretaria", "Secretaria con «Configuración»", "Admin", "Admin con «Configuración»"] as const) {
      expect(gates(PROFILES[n]), n).toEqual(expect.objectContaining({ avisos: true, avisosPush: false }));
    }
  });

  it("Facturación y el soporte, no", () => {
    for (const n of ["Facturación", "Facturación con «Planes y pagos»", "Soporte"] as const) {
      expect(gates(PROFILES[n]).avisos, n).toBe(false);
    }
  });

  it("quien atiende y el Titular con push siguen con su push; sin VAPID el Titular que no atiende queda por la sala", () => {
    expect(gates(PROFILES.Profesional)).toEqual(expect.objectContaining({ avisos: true, avisosPush: true }));
    expect(gates(PROFILES["Titular que no atiende"])).toEqual(expect.objectContaining({ avisos: true, avisosPush: true }));
    ENV.vapid = false;
    try {
      expect(gates(PROFILES["Titular que no atiende"])).toEqual(expect.objectContaining({ avisos: true, avisosPush: false }));
      expect(gates(PROFILES.Profesional).avisosPush).toBe(true);
    } finally {
      ENV.vapid = true;
    }
  });

  it("la vista de quien entra solo por la sala no lee las preferencias: la sentencia va con `avisosPush`", () => {
    expect(LOADER_SRC).toMatch(/g\.avisosPush\s*\?\s*tx\.userPreferences\.findUnique/);
    expect(extractFn("avisosViewOf")).toMatch(/if \(!g\.avisosPush\)[\s\S]*?events: \[\][\s\S]*?onlineBooking: null[\s\S]*?vapidPublicKey: null/);
  });
});

describe("[GA-SET-1A-6] URL de la barra (§2.5) y `configTabTarget` con alias", () => {
  it("`configTabLocation` deja `tab=general` (antes la sacaba), se va `mp`, conserva el resto", () => {
    const base = "https://app.example.com/configuracion?tab=plan&mp=ok&nuevo=x#servicios";
    expect(configTabLocation(base, "general")).toBe("https://app.example.com/configuracion?tab=general&nuevo=x");
    expect(configTabLocation(base, "politica", "plazos")).toBe("https://app.example.com/configuracion?tab=politica&nuevo=x#plazos");
  });

  it("`configTabTarget` aplica el alias: un link viejo dentro de Configuración cambia a la pestaña nueva", () => {
    expect(configTabTarget("/configuracion?tab=soporte#accesos")).toEqual({ tab: "accesos-soporte", hash: null });
    expect(configTabTarget("/configuracion?tab=general#funciones")).toEqual({ tab: "turnero", hash: "funciones" });
    expect(configTabTarget("/configuracion?tab=general#portal-paciente")).toEqual({ tab: "politica", hash: "plazos" });
    expect(configTabTarget("/configuracion?tab=mis-fichas")).toEqual({ tab: "mi-perfil", hash: "firma" });
    expect(configTabTarget("/configuracion?tab=general#contacto")).toEqual({ tab: "general", hash: "contacto" });
    expect(configTabTarget("/configuracion?tab=soporte")).toEqual({ tab: "soporte", hash: null });
  });
});

describe("[GA-SET-1A] helper de hogar único (C-SET6, `tests/helpers/single-home.ts`)", () => {
  it("encuentra marcadores fuera de comentarios, con `archivo:línea`", () => {
    expect(stripComments('a // data-set-home="x"\n{/* data-set-home="y" */}\nb')).not.toContain("data-set-home");
    // Ningún id inventado tiene hogar ni enlace.
    expect(homesOf("__no-existe__")).toEqual([]);
    expect(linksOf("__no-existe__")).toEqual([]);
    expect(markersOf("data-set-home", "__no-existe__", ["components/configuracion"])).toEqual([]);
  });
});
