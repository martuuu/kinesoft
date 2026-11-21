import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { TenantModule } from "@/lib/tenant-modules";
import * as P from "@/lib/portal-paths";
import {
  PORTAL_CLINIC_TABS,
  PORTAL_HUB_TABS,
  portalActiveTab,
  portalClinicNav,
  portalHubNav,
  portalReturnPath,
} from "@/lib/portal-nav";

/**
 * PP-K-NAV (plan §33 §5.1, D-PP-1, D-PP-24): `lib/portal-paths.ts` es la única fuente de URLs del portal, y
 * `lib/portal-nav.ts` decide las pestañas de los dos contextos (hub y consultorio).
 */

const APP = "https://app.consultorio.test";

describe("[PP-KNAV1] builders del hub", () => {
  it.each<[string, () => string, string]>([
    ["hubHome", P.hubHome, "/portal"],
    ["hubClinics", P.hubClinics, "/portal/consultorios"],
    ["hubProfile", P.hubProfile, "/portal/perfil"],
    ["hubProfileDetails", P.hubProfileDetails, "/portal/perfil/datos"],
    ["hubAddresses", P.hubAddresses, "/portal/perfil/domicilios"],
    ["hubBilling", P.hubBilling, "/portal/perfil/facturacion"],
    // GA SET-3P (C-SET23): Ajustes se juntó con Perfil en «Mi cuenta»; su destino es la sección «Cuenta».
    ["hubSettings", P.hubSettings, "/portal/perfil#cuenta"],
    ["hubLegacySettings", P.hubLegacySettings, "/portal/ajustes"],
    ["hubOnboarding", P.hubOnboarding, "/portal/incorporacion"],
    ["hubWelcome", P.hubWelcome, "/portal/bienvenida"],
    ["hubManifest", P.hubManifest, "/portal/manifest.webmanifest"],
    ["hubPwaScope", P.hubPwaScope, "/portal/"],
  ])("%s", (_n, fn, expected) => {
    expect(fn()).toBe(expected);
  });

  it("domicilio con id codificado", () => {
    expect(P.hubAddress("addr_1")).toBe("/portal/perfil/domicilios/addr_1");
    expect(P.hubAddress("a/b?c")).toBe("/portal/perfil/domicilios/a%2Fb%3Fc");
  });

  it("vincular: path vigente, token en `t` codificado", () => {
    expect(P.hubLink()).toBe("/portal/vincular");
    expect(P.hubLink("abc.DEF-_")).toBe("/portal/vincular?t=abc.DEF-_");
    expect(P.hubLink("a+b/c=")).toBe("/portal/vincular?t=a%2Bb%2Fc%3D");
  });

  it("ingreso = /portal con ?c / ?n / ?error (lo vigente), sin /portal/ingresar", () => {
    expect(P.portalSignIn()).toBe("/portal");
    expect(P.portalSignIn({ slug: "sur" })).toBe("/portal?c=sur");
    expect(P.portalSignIn({ slug: "sur", section: "documentos" })).toBe("/portal?c=sur&n=documentos");
    // sin consultorio no hay a qué sección volver (igual que la page vigente)
    expect(P.portalSignIn({ section: "documentos" })).toBe("/portal");
    expect(P.portalSignIn({ error: "otp_invalid" })).toBe("/portal?error=otp_invalid");
    expect(P.portalSignIn({ slug: "a&b=c" })).toBe("/portal?c=a%26b%3Dc");
  });
});

describe("[PP-KNAV2] builders del consultorio", () => {
  const s = "centro-sur";
  it.each<[string, () => string, string]>([
    ["clinicHome", () => P.clinicHome(s), "/portal/c/centro-sur"],
    ["clinicBookings", () => P.clinicBookings(s), "/portal/c/centro-sur/turnos"],
    ["clinicBookings historial", () => P.clinicBookings(s, "historial"), "/portal/c/centro-sur/turnos?ver=historial"],
    ["clinicBooking", () => P.clinicBooking(s, "bk1"), "/portal/c/centro-sur/turnos/bk1"],
    ["clinicBookingReschedule", () => P.clinicBookingReschedule(s, "bk1"), "/portal/c/centro-sur/turnos/bk1/reprogramar"],
    ["clinicBookingCancel", () => P.clinicBookingCancel(s, "bk1"), "/portal/c/centro-sur/turnos/bk1/cancelar"],
    ["clinicTreatment", () => P.clinicTreatment(s), "/portal/c/centro-sur/tratamiento"],
    ["clinicDocuments (vigente)", () => P.clinicDocuments(s), "/portal/c/centro-sur/documentos"],
    ["clinicDocument (vigente)", () => P.clinicDocument(s, "d1"), "/portal/c/centro-sur/documentos/d1"],
    ["clinicDocumentPdf (vigente)", () => P.clinicDocumentPdf(s, "d1"), "/portal/c/centro-sur/documentos/d1/pdf"],
    ["clinicExercises (vigente)", () => P.clinicExercises(s), "/portal/c/centro-sur/ejercicios"],
    ["clinicExercise", () => P.clinicExercise(s, "e1"), "/portal/c/centro-sur/ejercicios/e1"],
    ["clinicPayments", () => P.clinicPayments(s), "/portal/c/centro-sur/pagos"],
    ["clinicPlanPayment", () => P.clinicPlanPayment(s), "/portal/c/centro-sur/pagos/plan"],
    ["clinicProfile", () => P.clinicProfile(s), "/portal/c/centro-sur/perfil"],
    ["clinicManifest", () => P.clinicManifest(s), "/portal/c/centro-sur/manifest.webmanifest"],
    ["clinicPwaScope", () => P.clinicPwaScope(s), "/portal/c/centro-sur/"],
    ["clinicBookingWizard (turnero)", () => P.clinicBookingWizard(s), "/c/centro-sur/booking"],
  ])("%s", (_n, fn, expected) => {
    expect(fn()).toBe(expected);
  });

  it("el manifest queda dentro del scope de su PWA", () => {
    expect(P.clinicManifest(s).startsWith(P.clinicPwaScope(s))).toBe(true);
    expect(P.hubManifest().startsWith(P.hubPwaScope())).toBe(true);
    // y el scope de un consultorio no contiene al de otro con prefijo común
    expect(P.clinicHome("sur-2").startsWith(P.clinicPwaScope("sur"))).toBe(false);
  });
});

describe("[PP-KNAV3] grupo del turnero que usa PP", () => {
  it.each<[string, () => string, string]>([
    ["bookingManage", () => P.bookingManage("bk1"), "/booking/bk1/gestionar"],
    ["bookingManage con token", () => P.bookingManage("bk1", "v1.abc_D-E"), "/booking/bk1/gestionar?t=v1.abc_D-E"],
    ["bookingReschedule", () => P.bookingReschedule("bk1"), "/booking/bk1/reprogramar"],
    ["bookingIcs", () => P.bookingIcs("bk1"), "/booking/bk1/ics"],
    ["bookingManageCookiePath", () => P.bookingManageCookiePath("bk1"), "/booking/bk1"],
    ["payLink (vigente)", () => P.payLink("tok"), "/pagar/tok"],
  ])("%s", (_n, fn, expected) => {
    expect(fn()).toBe(expected);
  });

  it("las rutas de gestión quedan bajo el Path de la cookie (C-PP4)", () => {
    const cookie = P.bookingManageCookiePath("bk1");
    for (const p of [P.bookingManage("bk1"), P.bookingReschedule("bk1"), P.bookingIcs("bk1")]) {
      expect(p.startsWith(`${cookie}/`)).toBe(true);
    }
  });
});

describe("[PP-KNAV4] encoding de slugs e ids", () => {
  it("un slug o id con `/`, `?`, `#` o `..` no cambia de ruta ni suma query", () => {
    const evil = "../../dashboard?x=1#y";
    const builders = [
      P.clinicHome(evil),
      P.clinicBooking(evil, evil),
      P.clinicBookingCancel("sur", evil),
      P.clinicDocumentPdf("sur", evil),
      P.bookingManage(evil),
      P.bookingIcs(evil),
      P.payLink(evil),
      P.clinicBookingWizard(evil),
    ];
    for (const b of builders) {
      expect(b).not.toContain("?x=");
      expect(b).not.toContain("#");
      const u = new URL(b, APP);
      expect(u.origin).toBe(APP);
      expect(u.search).toBe("");
      expect(u.pathname).toBe(b); // el browser no la normaliza (no hay `..` vivo)
    }
    expect(P.clinicHome(evil)).toBe("/portal/c/..%2F..%2Fdashboard%3Fx%3D1%23y");
  });

  it("slug con espacios y acentos se codifica", () => {
    expect(P.clinicHome("año nuevo")).toBe("/portal/c/a%C3%B1o%20nuevo");
  });

  it("un slug o id vacío es un bug del llamador: tira", () => {
    expect(() => P.clinicHome("")).toThrow(TypeError);
    expect(() => P.clinicBooking("sur", "")).toThrow(TypeError);
    expect(() => P.bookingManage("")).toThrow(TypeError);
    expect(() => P.payLink("")).toThrow(TypeError);
  });
});

describe("[PP-KNAV5] safePortalNext (C-PP2: el `next` solo va a /portal…)", () => {
  it.each([
    "/portal",
    "/portal/",
    "/portal/c/sur",
    "/portal/c/sur/turnos/bk1",
    "/portal?c=sur&n=documentos",
    "/portal/vincular?t=abc",
    "/portal#x",
  ])("acepta %s", (p) => {
    expect(P.safePortalNext(p)).toBe(p);
  });

  it.each([
    ["protocol-relative", "//evil.com"],
    ["protocol-relative al portal ajeno", "//evil.com/portal"],
    ["backslash", "/\\evil.com"],
    ["backslash con portal", "/\\evil.com/portal"],
    ["esquema https", "https://evil.com/portal"],
    ["https propio absoluto", `${APP}/portal`],
    ["javascript:", "javascript:alert(1)"],
    ["staff", "/dashboard"],
    ["login del staff", "/login"],
    ["parecido", "/portalx"],
    ["parecido con guion", "/portal-evil"],
    ["dot-dot", "/portal/../dashboard"],
    ["dot-dot codificado", "/portal/%2e%2e/dashboard"],
    ["dot-dot codificado mayúsculas", "/portal/%2E%2E/plataforma"],
    ["TAB", "/\t/evil.com"],
    ["vacío", ""],
  ])("rechaza %s", (_label, payload) => {
    expect(P.safePortalNext(payload)).toBe("/portal");
  });

  it("null/undefined y fallback configurable", () => {
    expect(P.safePortalNext(null)).toBe("/portal");
    expect(P.safePortalNext(undefined, "/portal/c/sur")).toBe("/portal/c/sur");
    expect(P.safePortalNext("/dashboard", P.clinicHome("sur"))).toBe("/portal/c/sur");
  });

  it("lo aceptado, resuelto contra el origin real, se queda en /portal del mismo origin", () => {
    for (const p of ["/portal/c/sur", "/portal/./c/sur", "/portal/c/sur/../x"]) {
      const r = P.safePortalNext(p);
      const u = new URL(r, APP);
      expect(u.origin).toBe(APP);
      expect(u.pathname === "/portal" || u.pathname.startsWith("/portal/")).toBe(true);
    }
  });
});

describe("[PP-KNAV6] parsePortalPath y redirects de rutas vigentes", () => {
  it("contextos", () => {
    expect(P.parsePortalPath("/portal")).toEqual({ context: "hub", segments: [] });
    expect(P.parsePortalPath("/portal/perfil/datos?x=1")).toEqual({ context: "hub", segments: ["perfil", "datos"] });
    expect(P.parsePortalPath("/portal/c/sur/turnos/bk1")).toEqual({ context: "clinic", slug: "sur", segments: ["turnos", "bk1"] });
    expect(P.parsePortalPath("/portal/c/a%C3%B1o/")).toEqual({ context: "clinic", slug: "año", segments: [] });
    expect(P.parsePortalPath("/portalx")).toBeNull();
    expect(P.parsePortalPath("/dashboard")).toBeNull();
    expect(P.parsePortalPath("/c/sur/booking")).toBeNull();
  });

  it("round-trip: el slug que arma el builder es el que lee el parser", () => {
    for (const slug of ["sur", "año nuevo", "a/b"]) {
      const p = P.parsePortalPath(P.clinicBooking(slug, "bk1"));
      expect(p).toEqual({ context: "clinic", slug, segments: ["turnos", "bk1"] });
    }
  });

  it("cuenta → pagos, /portal/me → perfil y /portal/ajustes → perfil#cuenta; el resto no es alias", () => {
    expect(P.portalLegacyRedirect("/portal/c/sur/cuenta")).toBe("/portal/c/sur/pagos");
    expect(P.portalLegacyRedirect("/portal/me")).toBe("/portal/perfil");
    expect(P.portalLegacyRedirect("/portal/ajustes")).toBe("/portal/perfil#cuenta");
    for (const p of ["/portal", "/portal/ajustes/x", "/portal/c/sur/ajustes", "/portal/c/sur/documentos", "/portal/c/sur/ejercicios", "/portal/vincular", "/portal/c/sur/cuenta/x", "/dashboard"]) {
      expect(P.portalLegacyRedirect(p), p).toBeNull();
    }
  });
});

describe("[PP-KNAV7] pestañas del consultorio (D-PP-24) y el caso «Documentos»", () => {
  const mods = (...m: TenantModule[]) => new Set<TenantModule>(m);
  const none = { hasPlan: false, hasSharedExercises: false };

  it("las cinco, en orden, con su href", () => {
    const nav = portalClinicNav("sur", mods("planes", "ejercicios", "turneroPublico"), { hasPlan: true, hasSharedExercises: false });
    expect(nav.tabs.map((t) => t.key)).toEqual([...PORTAL_CLINIC_TABS]);
    expect(nav.tabs.map((t) => t.label)).toEqual(["Inicio", "Turnos", "Tratamiento", "Pagos", "Mis datos"]);
    expect(nav.tabs.map((t) => t.href)).toEqual([
      "/portal/c/sur",
      "/portal/c/sur/turnos",
      "/portal/c/sur/tratamiento",
      "/portal/c/sur/pagos",
      "/portal/c/sur/perfil",
    ]);
    expect(nav.treatment).toEqual({ plan: true, exercises: true, documents: true });
    expect(nav.canBook).toBe(true);
  });

  it("sin plan ni ejercicios → «Documentos» (también en un Kine con módulos de planes)", () => {
    for (const m of [mods(), mods("planes", "ejercicios"), mods("turneroPublico")]) {
      const nav = portalClinicNav("sur", m, none);
      expect(nav.treatmentLabel).toBe("Documentos");
      expect(nav.tabs[2]).toMatchObject({ key: "tratamiento", label: "Documentos", icon: "file" });
      expect(nav.treatment).toEqual({ plan: false, exercises: false, documents: true });
      expect(nav.tabs).toHaveLength(5);
    }
  });

  it("ejercicios compartidos sin plan (D-PP-19) → «Tratamiento»", () => {
    const nav = portalClinicNav("sur", mods("ejercicios"), { hasPlan: false, hasSharedExercises: true });
    expect(nav.treatmentLabel).toBe("Tratamiento");
    expect(nav.treatment).toEqual({ plan: false, exercises: true, documents: true });
    expect(nav.tabs[2].icon).toBe("heart");
  });

  it("un dato sin su módulo no se muestra (el gate de la page daría 404)", () => {
    expect(portalClinicNav("sur", mods(), { hasPlan: true, hasSharedExercises: true }).treatmentLabel).toBe("Documentos");
    const soloPlanes = portalClinicNav("sur", mods("planes"), { hasPlan: true, hasSharedExercises: true });
    expect(soloPlanes.treatment).toEqual({ plan: true, exercises: false, documents: true });
    expect(soloPlanes.treatmentLabel).toBe("Tratamiento");
  });

  it("«Sacar turno»: módulo turneroPublico y turnero abierto", () => {
    expect(portalClinicNav("sur", mods(), none).canBook).toBe(false);
    expect(portalClinicNav("sur", mods("turneroPublico"), none).canBook).toBe(true);
    expect(portalClinicNav("sur", mods("turneroPublico"), { ...none, bookingOpen: false }).canBook).toBe(false);
  });
});

describe("[PP-KNAV8] pestañas del hub y pestaña activa", () => {
  it("hub: Inicio · Consultorios · Mi cuenta (GA SET-3P, C-SET23)", () => {
    const nav = portalHubNav();
    expect(nav.map((t) => t.key)).toEqual([...PORTAL_HUB_TABS]);
    expect([...PORTAL_HUB_TABS]).toEqual(["inicio", "consultorios", "perfil"]);
    expect(nav.map((t) => t.label)).toEqual(["Inicio", "Consultorios", "Mi cuenta"]);
    expect(nav.map((t) => t.href)).toEqual(["/portal", "/portal/consultorios", "/portal/perfil"]);
  });

  it.each<[string, ReturnType<typeof portalActiveTab>]>([
    ["/portal", { context: "hub", tab: "inicio" }],
    ["/portal/", { context: "hub", tab: "inicio" }],
    ["/portal?c=sur", { context: "hub", tab: "inicio" }],
    ["/portal/consultorios", { context: "hub", tab: "consultorios" }],
    ["/portal/perfil/domicilios/a1", { context: "hub", tab: "perfil" }],
    ["/portal/me", { context: "hub", tab: "perfil" }],
    ["/portal/ajustes", { context: "hub", tab: "perfil" }],
    ["/portal/vincular", { context: "hub", tab: null }],
    ["/portal/bienvenida", { context: "hub", tab: null }],
    ["/portal/c", { context: "hub", tab: null }],
    ["/portal/c/sur", { context: "clinic", slug: "sur", tab: "inicio" }],
    ["/portal/c/sur/turnos/bk1/reprogramar", { context: "clinic", slug: "sur", tab: "turnos" }],
    ["/portal/c/sur/tratamiento", { context: "clinic", slug: "sur", tab: "tratamiento" }],
    ["/portal/c/sur/documentos/d1", { context: "clinic", slug: "sur", tab: "tratamiento" }],
    ["/portal/c/sur/ejercicios", { context: "clinic", slug: "sur", tab: "tratamiento" }],
    ["/portal/c/sur/pagos/plan", { context: "clinic", slug: "sur", tab: "pagos" }],
    ["/portal/c/sur/cuenta", { context: "clinic", slug: "sur", tab: "pagos" }],
    ["/portal/c/sur/perfil", { context: "clinic", slug: "sur", tab: "perfil" }],
    ["/portal/c/sur/manifest.webmanifest", { context: "clinic", slug: "sur", tab: null }],
    ["/portal/c/sur/constructor", { context: "clinic", slug: "sur", tab: null }],
    ["/dashboard", null],
    ["/booking/bk1/gestionar", null],
  ])("%s", (pathname, expected) => {
    expect(portalActiveTab(pathname)).toEqual(expected);
  });

  it("cada pestaña construida se reconoce a sí misma como activa", () => {
    for (const t of portalHubNav()) expect(portalActiveTab(t.href)).toEqual({ context: "hub", tab: t.key });
    const nav = portalClinicNav("sur", new Set<TenantModule>(), { hasPlan: false, hasSharedExercises: false });
    for (const t of nav.tabs) expect(portalActiveTab(t.href)).toEqual({ context: "clinic", slug: "sur", tab: t.key });
  });
});

describe("[PP-KNAV9] compatibilidad y pureza", () => {
  it("portalReturnPath sigue igual para slugs válidos y ahora codifica", () => {
    expect(portalReturnPath(null, "documentos")).toBe("/portal");
    expect(portalReturnPath("sur", null)).toBe("/portal/c/sur");
    expect(portalReturnPath("sur", "documentos")).toBe("/portal/c/sur/documentos");
    expect(portalReturnPath("a/b", null)).toBe("/portal/c/a%2Fb");
  });

  it("portal-paths y portal-nav no importan nada con I/O", () => {
    for (const f of ["lib/portal-paths.ts", "lib/portal-nav.ts"]) {
      const src = readFileSync(path.join(process.cwd(), f), "utf8");
      const imports = [...src.matchAll(/^import\s[^;]*?from\s+"([^"]+)"/gms)].map((m) => m[1]);
      for (const i of imports) expect(["./safe-next", "./tenant-modules", "./portal-paths"], `${f} → ${i}`).toContain(i);
    }
  });
});

/**
 * PP-W1-FIX (revisor de W1, M4 y M5; `pp-hallazgos.md` fila 54).
 *  - M5: el `.ics` del mail lleva su propio token de solo lectura en `?t=` (no el de gestión).
 *  - M4: el token de reclamo del mail no tenía ruta propia. `portalClaimEntry(t)` = `/portal/reclamar?t=`: la route
 *    (CLAIM-TRN, W2) lo valida, lo canjea por la cookie `ks_claim` (≤ 2 h) y responde 303 a `/portal` SIN el token.
 */
describe("[PP-W1-FIX] rutas del .ics con token y del reclamo desde el mail", () => {
  const Px = P as typeof P & Record<string, unknown>;

  it("[PP-W1F7] bookingIcs(id, icsToken?): sin token igual que antes; con token en `?t=`, codificado", () => {
    const ics = Px.bookingIcs as (id: string, t?: string | null) => string;
    expect(ics("bk1")).toBe("/booking/bk1/ics");
    expect(ics("bk1", null)).toBe("/booking/bk1/ics");
    expect(ics("bk1", "abc.DEF-_")).toBe("/booking/bk1/ics?t=abc.DEF-_");
    expect(ics("bk1", "a+b/c=")).toBe("/booking/bk1/ics?t=a%2Bb%2Fc%3D");
    // Sigue bajo el Path de la cookie de gestión (C-PP4), aunque esta route no la necesite.
    expect(ics("bk1", "x").startsWith(`${P.bookingManageCookiePath("bk1")}/`)).toBe(true);
  });

  it("[PP-W1F10] portalClaimEntry(t) = /portal/reclamar?t=…; sin token tira; no es pestaña; `next` lo acepta", () => {
    const entry = Px.portalClaimEntry as (t: string) => string;
    expect(entry("abc.DEF-_")).toBe("/portal/reclamar?t=abc.DEF-_");
    expect(entry("a+b/c=")).toBe("/portal/reclamar?t=a%2Bb%2Fc%3D");
    expect(() => entry("")).toThrow(TypeError);
    const u = new URL(entry("../../dashboard?x=1#y"), APP);
    expect(u.pathname).toBe("/portal/reclamar");
    expect([...u.searchParams.keys()]).toEqual(["t"]);
    // Es del hub pero no es ninguna pestaña (como vincular / bienvenida).
    expect(portalActiveTab(entry("tok"))).toEqual({ context: "hub", tab: null });
  });
});
