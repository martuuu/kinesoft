/**
 * GA SET-2GE (corrida 7, ola 2; diseño `wip-20/ga-set-design.md` §2.2, §2.4, C-SET6, D-SET-6) · composición final de
 * las cuatro vistas de `general-panel.tsx`:
 *   [GA-SET-2G-1] cada vista pinta exactamente sus tarjetas, en el orden de §2.2 (Datos · Contacto · Marca; Horario ·
 *                 Tope · Reglas; Turnero del consultorio · Portal; ¿Quién ve los datos? · custodia);
 *   [GA-SET-2G-2] «N de M profesionales aparecen» (pura y en la tarjeta), con su enlace a Profesionales; sin el dato,
 *                 no se cuenta (falla cerrado);
 *   [GA-SET-2G-3] se fue la fila «Plan»; el tipo de consultorio pasó a «Marca»; la sala ya no está en este panel;
 *   [GA-SET-2G-4] `homesOf` de `turnero.consultorio`, `logo` y `hc.visibilidad` apunta a este archivo, una vez; los
 *                 enlaces `turnero.profesional` y `plazos` no llevan controles;
 *   [GA-SET-2G-5] cada tarjeta dice su alcance («Del consultorio»);
 *   [GA-SET-2G-6] guardar el contacto (que trae un `tenant.updatedAt` nuevo) no remonta los campos de «Datos» con un
 *                 borrador sucio (riesgo avisado por SET-2S).
 *
 * Render real sin jsdom (`renderToStaticMarkup`); se mockean las server actions (red), `next/navigation` y `next/cache`.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import React from "react";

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
vi.mock("@/lib/tenant-settings", () => ({
  setSharedPatientView: async () => ({ ok: true, data: undefined }),
  updateTenantBasics: async () => ({ ok: true, data: undefined }),
  setBusinessHours: async () => ({ ok: true, data: undefined }),
  setPublicBookingEnabled: async () => ({ ok: true, data: undefined }),
  setTenantBookingCap: async () => ({ ok: true, data: undefined }),
  setTenantAgendaRules: async () => ({ ok: true, data: undefined }),
}));
vi.mock("@/lib/clinic-contact", () => ({
  getClinicContact: async () => ({ ok: false, error: "x" }),
  updateClinicContact: async () => ({ ok: true, data: { updatedAt: "x", changed: [] } }),
}));
vi.mock("@/lib/portal-settings", () => ({
  savePortalSettings: async () => ({ ok: true, data: undefined }),
  savePlanPaymentMode: async () => ({ ok: true, data: { created: false } }),
}));
vi.mock("@/lib/absence-fee-rules", () => ({
  setAbsenceFeeRule: async () => ({ ok: true, data: { id: "r" } }),
  inheritAbsenceFeeRule: async () => ({ ok: true, data: null }),
}));
vi.mock("@/lib/practitioner-booking-policy", () => ({
  setPractitionerBookingPolicy: async () => ({ ok: true, data: { updatedAt: null } }),
}));
vi.mock("@/lib/clinical-grants", () => ({
  listCustodyCandidates: async () => ({ ok: false, error: "x" }),
  transferClinicalCustody: async () => ({ ok: true, data: undefined }),
}));
vi.mock("@/lib/practice-assets", () => ({
  updateOwnSignatureInfo: async () => ({ ok: true, data: undefined }),
  uploadOwnSignature: async () => ({ ok: true, data: undefined }),
  removeOwnSignature: async () => ({ ok: true, data: undefined }),
  uploadTenantLogo: async () => ({ ok: true, data: undefined }),
  removeTenantLogo: async () => ({ ok: true, data: undefined }),
}));
vi.mock("@/lib/diagnoses", () => ({
  listTenantDiagnoses: async () => [],
  archiveTenantDiagnosis: async () => ({ ok: true, data: undefined }),
  updateTenantDiagnosis: async () => ({ ok: true, data: undefined }),
}));
vi.mock("@/lib/two-factor", () => ({ getStepUpOptions: async () => ({ ok: false, error: "x" }) }));
vi.mock("@/components/fichas/backup-setup", () => ({ BackupSetup: () => <div data-backup-setup="" /> }));

import {
  GeneralPanel,
  basicsFieldsVersion,
  turneroAppearCount,
  turneroAppearText,
} from "@/components/configuracion/panels/general-panel";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { TweaksProvider } from "@/components/layout/tweaks-context";
import type { TenantSettings } from "@/lib/tenant-settings";
import { homesOf, linksOf, stripComments } from "../../helpers/single-home";

const PANEL = "components/configuracion/panels/general-panel.tsx";
const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const wrap = (el: ReactElement) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>
        <TweaksProvider>{el}</TweaksProvider>
      </ConfirmProvider>
    </ToastProvider>
  );

const TENANT = {
  slug: "norte",
  vertical: "KINESIOLOGY",
  plan: "PRO",
  saasPlan: "CLINICA",
  publicBookingEnabled: true,
  name: "Norte",
  legalName: null,
  taxId: null,
  timezone: "America/Argentina/Buenos_Aires",
  currency: "ARS",
  sharedPatientView: false,
  businessHoursStart: 8,
  businessHoursEnd: 19,
  agendaSlotMinutes: 60,
  bookingCapCount: null,
  bookingCapIntervalMin: null,
  agendaSlotStepMin: null,
  publicSlotStepMin: null,
  publicMinLeadMinutes: null,
  updatedAt: "2026-11-11T12:00:00.000Z",
} satisfies TenantSettings;
const PORTAL = { cancelMinMinutes: 1440, rescheduleMinMinutes: 720, dayReminderHour: 8 };
const LOGO = { has: false, updatedAt: null };
const PRACS = [
  { practitionerId: "p1", publicBookingEnabled: true },
  { practitionerId: "p2", publicBookingEnabled: true },
  { practitionerId: "p3", publicBookingEnabled: true },
  { practitionerId: "p4", publicBookingEnabled: false },
];
const full = { tenant: TENANT, admin: true, sensitive: true, logo: LOGO, portal: PORTAL, practitioners: PRACS };

/** Marcadores de cada tarjeta, en el orden en que aparecen en el HTML. */
const CARD_RE = /data-general-card="([a-z]+)"/g;
const cards = (h: string) => [...h.matchAll(CARD_RE)].map((m) => m[1]);

describe("[GA-SET-2G-1] cada vista pinta sus tarjetas, en el orden de §2.2", () => {
  it("datos: Datos · Contacto · Marca", () => {
    const h = wrap(<GeneralPanel view="datos" {...full} />);
    expect(cards(h)).toEqual(["datos", "contacto", "marca"]);
    // El ancla del contacto la lleva la tarjeta de SET-2S; la marca, este panel.
    expect(h).toContain('id="contacto"');
    expect(h).toContain('id="marca"');
  });

  it("agenda: Horario · Turnos por profesional · Reglas de la agenda", () => {
    const h = wrap(<GeneralPanel view="agenda" {...full} />);
    expect(cards(h)).toEqual(["hours"]);
    const t = text(h);
    expect(t.indexOf("Horario del consultorio")).toBeLessThan(t.indexOf("Turnos por profesional"));
    expect(t.indexOf("Turnos por profesional")).toBeLessThan(t.indexOf("Reglas de la agenda"));
  });

  it("turnero: Turnero del consultorio y, debajo, el portal con el enlace a los plazos", () => {
    const h = wrap(<GeneralPanel view="turnero" {...full} />);
    expect(cards(h)).toEqual(["features", "portal"]);
    expect(h).toContain('id="funciones"');
    expect(h).toContain('id="aviso"');
    const plazos = h.match(/<p[^>]*data-set-link="plazos"[^>]*>[\s\S]*?<\/p>/)?.[0] ?? "";
    expect(text(plazos)).toContain("Los plazos para cancelar o cambiar un turno desde el portal se cambian en Cancelaciones, seña y ausencias");
    expect(plazos).toContain('href="/configuracion?tab=politica#plazos"');
  });

  it("acceso-hc: ¿Quién ve los datos? y, para quien puede transferir, la custodia", () => {
    const h = wrap(<GeneralPanel view="acceso-hc" {...full} canTransferCustody selfPractitionerId="p1" />);
    expect(h).toContain('id="datos"');
    expect(h).toContain('id="custodia"');
    expect(h.indexOf('id="datos"')).toBeLessThan(h.indexOf('id="custodia"'));
    // Mientras carga la lista, la custodia reserva su lugar (no queda media pestaña vacía).
    expect(h).toContain('data-custody-transfer="loading"');
    expect(wrap(<GeneralPanel view="acceso-hc" {...full} />)).not.toContain('id="custodia"');
  });

  it("sin lo delicado, las vistas de lo delicado no pintan nada; Horarios y reglas, sí", () => {
    const no = { ...full, sensitive: false };
    for (const v of ["datos", "turnero", "acceso-hc"] as const) expect(cards(wrap(<GeneralPanel view={v} {...no} />)), v).toEqual([]);
    expect(cards(wrap(<GeneralPanel view="agenda" {...no} />))).toEqual(["hours"]);
  });
});

describe("[GA-SET-2G-2] «N de M profesionales aparecen en el turnero»", () => {
  it("la cuenta, pura", () => {
    expect(turneroAppearCount(PRACS)).toEqual({ shown: 3, total: 4 });
    expect(turneroAppearCount([])).toBeNull();
    expect(turneroAppearCount(undefined)).toBeNull();
    // `scheduleSummary` tipado sin el campo: no se cuenta (mejor nada que «0 de 4» falso).
    expect(turneroAppearCount([{ practitionerId: "p1" }, { practitionerId: "p2", publicBookingEnabled: true }])).toBeNull();
  });

  it("la frase y sus bordes", () => {
    expect(turneroAppearText({ shown: 3, total: 4 })).toBe("3 de 4 profesionales aparecen en el turnero.");
    expect(turneroAppearText({ shown: 4, total: 4 })).toBe("Los 4 profesionales aparecen en el turnero.");
    expect(turneroAppearText({ shown: 0, total: 3 })).toBe("Ninguno de los 3 profesionales aparece en el turnero.");
    expect(turneroAppearText({ shown: 1, total: 1 })).toBe("El profesional del consultorio aparece en el turnero.");
    expect(turneroAppearText({ shown: 0, total: 1 })).toBe("El profesional del consultorio no aparece en el turnero.");
  });

  it("en la tarjeta: el estado, el enlace a Profesionales y ningún control propio", () => {
    const h = wrap(<GeneralPanel view="turnero" {...full} />);
    const line = h.match(/<div[^>]*data-set-link="turnero\.profesional"[^>]*>[\s\S]*?<\/div>/)?.[0] ?? "";
    expect(line).toContain('data-turnero-count="3/4"');
    expect(text(line)).toContain("3 de 4 profesionales aparecen en el turnero. Se cambia en la ficha de cada uno, en Profesionales");
    expect(line).toContain('href="/configuracion?tab=profesionales"');
    expect(line).not.toMatch(/role="switch"|<input|<select/);
  });

  it("sin profesionales (o sin el dato), no hay línea", () => {
    expect(wrap(<GeneralPanel view="turnero" {...full} practitioners={[]} />)).not.toContain("data-turnero-count");
    expect(wrap(<GeneralPanel view="turnero" {...full} practitioners={undefined} />)).not.toContain("data-turnero-count");
  });
});

describe("[GA-SET-2G-3] lo que se fue y lo que se mudó", () => {
  it("sin la fila «Plan» en ninguna vista ni en el General de siempre", () => {
    for (const h of [
      wrap(<GeneralPanel {...full} />),
      wrap(<GeneralPanel view="turnero" {...full} />),
      wrap(<GeneralPanel view="datos" {...full} />),
    ]) {
      expect(text(h)).not.toContain("Los usuarios que incluye y el uso");
      expect(text(h)).not.toMatch(/\bPlan\b Clínica|>Clínica</);
    }
    const code = stripComments(readFileSync(PANEL, "utf8"));
    expect(code).not.toContain("SAAS_PLAN_LABEL");
    expect(code).not.toContain("PLAN_ASK_OWNER_HINT");
  });

  it("el tipo de consultorio vive en «Marca», con el enlace a Mensajes con soporte; no en el turnero", () => {
    const datos = wrap(<GeneralPanel view="datos" {...full} />);
    const marca = datos.slice(datos.indexOf('id="marca"'));
    expect(text(marca)).toContain("Tipo de consultorio");
    expect(text(marca)).toContain("Kinesiología");
    expect(marca).toContain('href="/configuracion?tab=soporte"');
    expect(text(wrap(<GeneralPanel view="turnero" {...full} />))).not.toContain("Tipo de consultorio");
  });

  it("la marca se ve aunque la página no haya leído el logo (queda el tipo)", () => {
    const h = wrap(<GeneralPanel view="datos" {...full} logo={null} />);
    expect(h).toContain('id="marca"');
    expect(h).not.toContain('data-set-home="logo"');
  });

  it("los avisos de la sala ya no están en este panel (hogar: Avisos, SET-2PA)", () => {
    const code = stripComments(readFileSync(PANEL, "utf8"));
    expect(code).not.toContain("AlertPrefsCard");
    expect(code).not.toContain("useAlertPrefs");
    expect(code).not.toMatch(/view === "sala"|"sala"/);
    expect(text(wrap(<GeneralPanel {...full} />))).not.toContain("Avisos de la sala de espera");
  });

  it("«Funciones del consultorio» como tarjeta se fue: queda «Turnero del consultorio» con el interruptor «Turnos online»", () => {
    const h = wrap(<GeneralPanel view="turnero" {...full} />);
    expect(text(h)).not.toContain("Funciones del consultorio");
    expect(text(h)).toContain("Turnero del consultorio");
    expect(h).toContain('aria-label="Turnos online"');
  });
});

describe("[GA-SET-2G-4] un solo hogar (C-SET6)", () => {
  const code = stripComments(readFileSync(PANEL, "utf8"));
  const lineOf = (needle: string) => `${PANEL}:${code.slice(0, code.indexOf(needle)).split("\n").length}`;

  it("turnero.consultorio, logo y hc.visibilidad tienen su hogar acá, una sola vez", () => {
    expect(homesOf("turnero.consultorio")).toEqual([lineOf('data-set-home="turnero.consultorio"')]);
    expect(homesOf("logo")).toEqual([lineOf('data-set-home="logo"')]);
    expect(homesOf("hc.visibilidad")).toEqual([lineOf('data-set-home="hc.visibilidad"')]);
  });

  it("el contacto tiene su hogar en la tarjeta de SET-2S, no acá", () => {
    expect(code).not.toContain('data-set-home="contacto"');
    expect(homesOf("contacto").every((h) => h.startsWith("components/configuracion/panels/clinic-contact-card.tsx:"))).toBe(true);
  });

  it("los enlaces de este panel (turnero.profesional, plazos) existen y no son hogares", () => {
    expect(linksOf("turnero.profesional")).toContain(lineOf('data-set-link="turnero.profesional"'));
    expect(linksOf("plazos")).toContain(lineOf('data-set-link="plazos"'));
    expect(code).not.toMatch(/data-set-home="(turnero\.profesional|plazos)"/);
  });
});

describe("[GA-SET-2G-5] cada tarjeta dice su alcance", () => {
  const scopes = (h: string) => (text(h).match(/Del consultorio/g) ?? []).length;

  it("datos: Datos y Marca (el contacto trae la suya)", () => {
    expect(scopes(wrap(<GeneralPanel view="datos" {...full} />))).toBeGreaterThanOrEqual(2);
  });
  it("agenda: las tres tarjetas", () => {
    expect(scopes(wrap(<GeneralPanel view="agenda" {...full} />))).toBe(3);
  });
  it("turnero: el turnero del consultorio", () => {
    expect(scopes(wrap(<GeneralPanel view="turnero" {...full} />))).toBeGreaterThanOrEqual(1);
  });
  it("acceso-hc: quién ve los datos y la custodia", () => {
    const h = wrap(<GeneralPanel view="acceso-hc" {...full} />);
    expect(scopes(h)).toBe(1);
  });
});

describe("[GA-SET-2G-6] un `updatedAt` nuevo no pisa un nombre a medio escribir", () => {
  it("la versión, pura: quieta con borrador sucio, al día sin él", () => {
    expect(basicsFieldsVersion("v1", "v2", true)).toBe("v1");
    expect(basicsFieldsVersion("v1", "v2", false)).toBe("v2");
  });

  it("los campos de «Datos» se arman con esa versión, no con `tenant.updatedAt` directo", () => {
    const code = stripComments(readFileSync(PANEL, "utf8"));
    for (const f of ["name", "legal", "tax"]) {
      expect(code).toContain(`key={\`${f}-\${basicsVersion}\`}`);
      expect(code).not.toContain(`key={\`${f}-\${tenant.updatedAt}\`}`);
    }
    // El borrador se ensucia al tipear y se limpia al guardar bien o al «Recargar».
    expect(code).toMatch(/onInput=\{\(\) => \{[^}]*setBasicsDirty\(true\)/);
    expect(code.match(/setBasicsDirty\(false\)/g)?.length).toBe(2);
  });

  it("con la versión del server, el HTML sigue mostrando lo guardado", () => {
    const h = wrap(<GeneralPanel view="datos" {...full} tenant={{ ...TENANT, name: "Norte Kine" }} />);
    expect(h).toContain('value="Norte Kine"');
  });
});
