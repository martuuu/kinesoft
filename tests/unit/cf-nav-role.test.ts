import { describe, it, expect } from "vitest";
import { bottomNavFor, navFor, shortcutsFor, NAV_ITEMS } from "@/lib/nav";
import { capabilitiesFor, capabilitiesForMember, SUPPORT_CAPS } from "@/lib/capabilities";
import { modulesFor } from "@/lib/tenant-modules";

/**
 * CF-NAV (§28, decisión 7 de Martin): la Secretaria, Facturación y el Titular que no atiende (todo rol sin
 * `clinical.read`) no ven Diagnóstico, Planes, Ejercicios (biblioteca), Seguimiento ni Terapia manual. Las cinco
 * entradas de `lib/nav.ts` llevan `capability: "clinical.read"`; el ⌘K (`shortcutsFor`) filtra con las mismas caps.
 * Capabilities reales de la matriz (`capabilitiesFor` / `capabilitiesForMember`), no sets armados a mano.
 */
const KINE = modulesFor({ vertical: "KINESIOLOGY", plan: "CLINICA", publicBookingEnabled: true, moduleGrants: [], moduleRevokes: [] });
const GENERAL = modulesFor({ vertical: "GENERAL", plan: "CLINICA", publicBookingEnabled: true, moduleGrants: [], moduleRevokes: [] });

// CF4-NAV (§31.4): «Diagnóstico» salió del nav para todos (ver [CF4-NAV1] abajo); quedan cuatro entradas clínicas.
const CLINICAL_HREFS = ["/planes", "/seguimiento", "/biblioteca", "/terapia-manual"];

const OWNER_CLINICAL = capabilitiesForMember({ role: "OWNER", clinical: true, grantSettings: false, grantBilling: false });
const OWNER_NOT_CLINICAL = capabilitiesForMember({ role: "OWNER", clinical: false, grantSettings: false, grantBilling: false });
const PRACTITIONER = capabilitiesForMember({ role: "PRACTITIONER", clinical: true, grantSettings: false, grantBilling: false });

const hrefs = (xs: { href: string }[]) => xs.map((x) => x.href);

describe("[CF-I1] navFor por rol: lo clínico solo con clinical.read", () => {
  it("las cuatro entradas clínicas exigen clinical.read en NAV_ITEMS", () => {
    for (const h of CLINICAL_HREFS) {
      expect(NAV_ITEMS.find((it) => it.href === h)?.capability, h).toBe("clinical.read");
    }
  });

  it.each([
    ["ASSISTANT (Secretaría)", capabilitiesFor("ASSISTANT")],
    ["BILLING (Facturación)", capabilitiesFor("BILLING")],
    ["Titular que no atiende", OWNER_NOT_CLINICAL],
    ["Soporte de Plataforma (ve lo que ve la Secretaría)", SUPPORT_CAPS],
  ])("%s: sin Planes/Diagnóstico/Seguimiento/Ejercicios/Terapia manual", (_name, caps) => {
    const h = hrefs(navFor(KINE, caps));
    for (const c of CLINICAL_HREFS) expect(h, c).not.toContain(c);
    // Lo operativo sigue: Inicio, Agenda, Pacientes.
    expect(h).toEqual(expect.arrayContaining(["/dashboard", "/agenda", "/pacientes"]));
    // La barra inferior sale de navFor: tampoco las ofrece en sus 4 lugares.
    const bottom = bottomNavFor(KINE, caps).flatMap((e) => (e.kind === "link" ? [e.href] : []));
    for (const c of CLINICAL_HREFS) expect(bottom, c).not.toContain(c);
  });

  it.each([
    ["PRACTITIONER", PRACTITIONER],
    ["Titular que atiende", OWNER_CLINICAL],
  ])("%s en Kine: con las cuatro", (_name, caps) => {
    expect(hrefs(navFor(KINE, caps))).toEqual(expect.arrayContaining(CLINICAL_HREFS));
  });

  it("el módulo sigue mandando: General sin las cuatro aunque el rol tenga clinical.read", () => {
    const h = hrefs(navFor(GENERAL, OWNER_CLINICAL));
    for (const c of CLINICAL_HREFS) expect(h, c).not.toContain(c);
  });
});

describe("[CF-I3] atajos del ⌘K por capabilities", () => {
  // CF2 (P-NAV): + «Caja», que ven las tres capabilities de cobro (el Profesional por `billing.collectOwn`).
  // CF4-NAV: sin «Diagnóstico». BC1 C-REP6: + «Reportes» (`memberOnly`: todo miembro con caps conocidas).
  const ALL = ["/dashboard", "/agenda", "/pacientes", "/planes", "/seguimiento", "/biblioteca", "/caja", "/reportes"];

  it("Profesional / Titular que atiende en Kine: los seis atajos de siempre + Caja + Reportes", () => {
    expect(hrefs(shortcutsFor(KINE, PRACTITIONER))).toEqual(ALL);
    expect(hrefs(shortcutsFor(KINE, OWNER_CLINICAL))).toEqual(ALL);
  });

  it.each([
    ["ASSISTANT", capabilitiesFor("ASSISTANT")],
    ["BILLING", capabilitiesFor("BILLING")],
    ["Titular que no atiende", OWNER_NOT_CLINICAL],
  ])("%s: solo Inicio, Agenda, Pacientes, Caja y Reportes", (_name, caps) => {
    expect(hrefs(shortcutsFor(KINE, caps))).toEqual(["/dashboard", "/agenda", "/pacientes", "/caja", "/reportes"]);
  });

  it("sin caps falla cerrado (como navFor)", () => {
    expect(hrefs(shortcutsFor(KINE))).toEqual(["/dashboard", "/agenda", "/pacientes"]);
  });

  it("una entrada sin `shortcut` no es atajo aunque el rol la vea (Sala, Cobros, Terapia manual, Configuración)", () => {
    const h = hrefs(shortcutsFor(KINE, capabilitiesFor("OWNER")));
    for (const x of ["/sala", "/cobros", "/terapia-manual", "/configuracion"]) expect(h, x).not.toContain(x);
  });
});

const ALL_ROLES = [
  ["PRACTITIONER", PRACTITIONER],
  ["Titular que atiende", OWNER_CLINICAL],
  ["Titular que no atiende", OWNER_NOT_CLINICAL],
  ["OWNER (rol en abstracto)", capabilitiesFor("OWNER")],
  ["ADMIN", capabilitiesFor("ADMIN")],
  ["ASSISTANT", capabilitiesFor("ASSISTANT")],
  ["BILLING", capabilitiesFor("BILLING")],
  ["Soporte", SUPPORT_CAPS],
] as const;

describe("[CF4-NAV1] «Diagnóstico» no está en el nav de nadie", () => {
  it("no hay entrada /diagnostico en NAV_ITEMS", () => {
    expect(NAV_ITEMS.some((it) => it.href === "/diagnostico")).toBe(false);
  });

  it.each(ALL_ROLES)("%s en Kine: ni sidebar, ni barra inferior, ni ⌘K", (_name, caps) => {
    expect(hrefs(navFor(KINE, caps))).not.toContain("/diagnostico");
    const bottom = bottomNavFor(KINE, caps).flatMap((e) => (e.kind === "link" ? [e.href] : []));
    expect(bottom).not.toContain("/diagnostico");
    expect(shortcutsFor(KINE, caps).some((s) => s.href === "/diagnostico" || s.id === "nav:diagnostico")).toBe(false);
  });

  it("el MÓDULO diagnostico sigue en Kine (fichas, Configuración → Diagnósticos, Biblioteca dependen de él)", () => {
    expect(KINE.has("diagnostico")).toBe(true);
  });
});

describe("[CF4-NAV2] «Configuración» en el nav para todo miembro", () => {
  const PRACTITIONER_NO_GRANTS = capabilitiesForMember({ role: "PRACTITIONER", clinical: true, grantSettings: false, grantBilling: false });

  it("un Profesional sin permisos de configuración (sin tenant.admin) la ve", () => {
    expect(PRACTITIONER_NO_GRANTS.has("tenant.admin")).toBe(false);
    expect(hrefs(navFor(KINE, PRACTITIONER_NO_GRANTS))).toContain("/configuracion");
    expect(hrefs(navFor(GENERAL, PRACTITIONER_NO_GRANTS))).toContain("/configuracion");
  });

  it.each(ALL_ROLES)("%s la ve", (_name, caps) => {
    expect(hrefs(navFor(KINE, caps))).toContain("/configuracion");
  });

  it("sin caps conocidas falla cerrado (como las entradas con capability)", () => {
    expect(hrefs(navFor(KINE))).not.toContain("/configuracion");
  });

  it("sigue sin ser atajo del ⌘K y no le quita lugar a la barra inferior del Profesional", () => {
    expect(hrefs(shortcutsFor(KINE, PRACTITIONER_NO_GRANTS))).not.toContain("/configuracion");
    const bottom = bottomNavFor(KINE, PRACTITIONER_NO_GRANTS).flatMap((e) => (e.kind === "link" ? [e.href] : []));
    expect(bottom).not.toContain("/configuracion");
    expect(bottom).toEqual(expect.arrayContaining(["/dashboard", "/agenda", "/pacientes"]));
  });
});
