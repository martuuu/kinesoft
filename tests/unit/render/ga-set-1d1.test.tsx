import { beforeAll, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { readFileSync } from "node:fs";

/**
 * GA SET-1D1 (diseño `wip-20/ga-set-design.md` §2.2, C-SET9, C-SET10.1): cortes de pestaña de General, del «Portal del
 * paciente» y de «Mis fichas». Render real (`renderToStaticMarkup`, sin jsdom): cada `view` / `part` monta exactamente sus
 * tarjetas, con los `id` de §2.2; sin la prop, el panel de siempre.
 *   [GA-SET-1D1-1] cada `view` de `GeneralPanel` pinta exactamente sus tarjetas;
 *   [GA-SET-1D1-2] `sala` anda sin `tenant` (y el soporte no la ve);
 *   [GA-SET-1D1-3] el dirty de una vista no cuenta el de otra (cada vista monta solo lo suyo; el de una parte del portal
 *                  no cuenta los campos de la otra);
 *   [GA-SET-1D1-4] C-SET9: cada parte manda lo guardado de los campos que no muestra (guardar el aviso no cambia los
 *                  plazos y al revés), siempre los tres valores que pide el schema de la action;
 *   [GA-SET-1D1-6] `FichasPanel` por `view`; «Mi vista de agenda» ya no está en ningún panel.
 * ([GA-SET-1D1-5] es de integración: `tests/integration/ga-set-1d1-portal-parts.test.ts`.)
 * Se mockean `next/dynamic` (resuelto en `beforeAll`), el router, el contexto de avisos y las server actions (red).
 */
const { dynamicLoads, alertPrefs } = vi.hoisted(() => ({
  dynamicLoads: [] as Promise<unknown>[],
  alertPrefs: {
    arrivalAlert: "visual",
    callAlert: "visual",
    setArrivalAlert: () => {},
    setCallAlert: () => {},
    appliesArrival: true,
    appliesCall: true,
    live: true,
  },
}));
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
vi.mock("@/components/providers/arrival-alerts", () => ({ useAlertPrefs: () => alertPrefs }));
vi.mock("@/lib/tenant-settings", () => ({
  setSharedPatientView: async () => ({ ok: true, data: undefined }),
  updateTenantBasics: async () => ({ ok: true, data: undefined }),
  setBusinessHours: async () => ({ ok: true, data: undefined }),
  setPublicBookingEnabled: async () => ({ ok: true, data: undefined }),
  setTenantBookingCap: async () => ({ ok: true, data: undefined }),
  setTenantAgendaRules: async () => ({ ok: true, data: undefined }),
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

import { GeneralPanel } from "@/components/configuracion/panels/general-panel";
import { PortalSettingsCard, PORTAL_SETTINGS_ANCHOR } from "@/components/configuracion/panels/portal-settings-card";
import { portalPartDirty, portalPartFields, portalPartInput } from "@/components/configuracion/panels/portal-settings-parts";
import { FichasPanel } from "@/components/configuracion/panels/fichas-panel";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { TweaksProvider } from "@/components/layout/tweaks-context";
import type { TenantSettings } from "@/lib/tenant-settings";
import type { ConfiguracionBookingPolicyData } from "@/lib/configuracion-page-loader";
import { PortalSettingsSchema, portalSettingsDraft } from "@/lib/portal-settings-logic";

const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const wrap = (el: ReactElement) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>
        <TweaksProvider>{el}</TweaksProvider>
      </ConfirmProvider>
    </ToastProvider>
  );
const selectBy = (h: string, label: string) =>
  h.match(new RegExp(`<select[^>]*aria-label="${label}"[^>]*>[\\s\\S]*?</select>`))?.[0] ?? "";
const selectedValue = (sel: string) => sel.match(/<option[^>]*value="([^"]*)"[^>]*selected=""/)?.[1];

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
const OFF = { cancelMinMinutes: null, rescheduleMinMinutes: null, dayReminderHour: null };
const LOGO = { has: false, updatedAt: null };
const BP: ConfiguracionBookingPolicyData = {
  clinic: { cancelMinMinutes: 1440, rescheduleMinMinutes: null, deposit: null, feeRule: null },
  practitioners: [{ practitionerId: "pr_1", name: "Ana Gómez", policy: null, feeRule: null, depositAccountReady: true }],
};

/** Marcadores de cada tarjeta de General (lo que se monta, no el copy fino). */
const CARDS = {
  basics: (h: string) => h.includes('name="legalName"'),
  logo: (h: string) => h.includes('id="marca"'),
  features: (h: string) => h.includes('id="funciones"'),
  portalAll: (h: string) => h.includes(`id="${PORTAL_SETTINGS_ANCHOR}"`),
  portalAviso: (h: string) => h.includes('data-portal-part="aviso"'),
  hc: (h: string) => h.includes("data-hc-visibility"),
  custody: (h: string) => h.includes('id="custodia"'),
  hours: (h: string) => h.includes("Horario del consultorio"),
  cap: (h: string) => h.includes("Turnos por profesional"),
  rules: (h: string) => h.includes("Reglas de la agenda"),
  sala: (h: string) => h.includes("Avisos de la sala de espera"),
} as const;
type CardKey = keyof typeof CARDS;
const mounted = (h: string) => (Object.keys(CARDS) as CardKey[]).filter((k) => CARDS[k](h));

const full = { tenant: TENANT, admin: true, sensitive: true, logo: LOGO, portal: PORTAL, bookingPolicy: BP };

describe("[GA-SET-1D1] General por pestaña", () => {
  it("[GA-SET-1D1-1] cada `view` pinta exactamente sus tarjetas (y sin `view`, General de siempre)", () => {
    expect(mounted(wrap(<GeneralPanel view="datos" {...full} />))).toEqual(["basics", "logo"]);
    expect(mounted(wrap(<GeneralPanel view="agenda" {...full} />))).toEqual(["hours", "cap", "rules"]);
    expect(mounted(wrap(<GeneralPanel view="turnero" {...full} />))).toEqual(["features", "portalAviso"]);
    expect(mounted(wrap(<GeneralPanel view="acceso-hc" {...full} />))).toEqual(["hc"]);
    expect(mounted(wrap(<GeneralPanel view="acceso-hc" {...full} canTransferCustody selfPractitionerId="pr_1" />))).toEqual([
      "hc",
      "custody",
    ]);
    // Compatibilidad mientras se integra la barra: todo junto, sin la custodia (sigue en Usuarios).
    expect(mounted(wrap(<GeneralPanel {...full} canTransferCustody />))).toEqual([
      "basics",
      "logo",
      "features",
      "portalAll",
      "hc",
      "hours",
      "cap",
      "rules",
      "sala",
    ]);
  });

  it("[GA-SET-1D1-1] los `id` de §2.2 en cada vista", () => {
    expect(wrap(<GeneralPanel view="turnero" {...full} />)).toContain('id="aviso"');
    const hc = wrap(<GeneralPanel view="acceso-hc" {...full} canTransferCustody />);
    expect(hc).toContain('id="datos"');
    expect(hc).toContain('id="custodia"');
    expect(wrap(<GeneralPanel view="datos" {...full} />)).toContain('id="marca"');
  });

  it("[GA-SET-1D1-1] lo delicado sigue pidiendo `sensitive` también por vista; la nota solo en el General de siempre", () => {
    const noSens = { ...full, sensitive: false };
    expect(mounted(wrap(<GeneralPanel view="datos" {...noSens} />))).toEqual([]);
    expect(mounted(wrap(<GeneralPanel view="turnero" {...noSens} />))).toEqual([]);
    expect(mounted(wrap(<GeneralPanel view="acceso-hc" {...noSens} canTransferCustody />))).toEqual([]);
    // La Secretaría con «Configuración» entra por «Horarios y reglas» (§2.3, cambio 3): sin la nota de lo escondido.
    expect(wrap(<GeneralPanel view="agenda" {...noSens} />)).not.toContain("data-sensitive-note");
    expect(wrap(<GeneralPanel {...noSens} />)).toContain("data-sensitive-note");
  });

  it("[GA-SET-1D1-2] `sala` anda sin `tenant` y el soporte no la ve", () => {
    const h = wrap(<GeneralPanel view="sala" tenant={null} />);
    expect(mounted(h)).toEqual(["sala"]);
    expect(h).toContain('id="sala"');
    expect(text(h)).toContain("Cuando llega un paciente mío");
    expect(text(h)).toContain("Cuando un profesional llama a un paciente");
    expect(wrap(<GeneralPanel view="sala" />)).toContain('id="sala"');
    expect(mounted(wrap(<GeneralPanel view="sala" tenant={null} support />))).toEqual([]);
  });

  it("[GA-SET-1D1-3] cada vista monta solo lo suyo: las tarjetas con borrador de otra vista no existen", () => {
    // Las que levantan el dirty-guard: tope y reglas (agenda), portal (turnero / plazos). Ninguna se cruza de vista.
    const agenda = wrap(<GeneralPanel view="agenda" {...full} />);
    expect(agenda).not.toContain("data-portal-settings-card");
    const turnero = wrap(<GeneralPanel view="turnero" {...full} />);
    expect(CARDS.cap(turnero) || CARDS.rules(turnero)).toBe(false);
    // El aviso del día no trae los cargos ni «Por profesional» (son de «Cancelaciones, seña y ausencias»).
    expect(turnero).not.toContain('id="cargo"');
    expect(turnero).not.toContain('id="por-profesional"');
  });

  it("[GA-SET-1D1-3] el dirty de una parte del portal no cuenta los campos de la otra", () => {
    const draft = portalSettingsDraft(PORTAL);
    // Un borrador que cambió los plazos: para el aviso no hay nada que guardar, para los plazos sí.
    const windowsEdited = { ...draft, cancel: "120", reschedule: "" };
    expect(portalPartDirty("aviso", windowsEdited, PORTAL)).toBe(false);
    expect(portalPartDirty("plazos", windowsEdited, PORTAL)).toBe(true);
    expect(portalPartDirty(undefined, windowsEdited, PORTAL)).toBe(true);
    const dayEdited = { ...draft, dayHour: "9" };
    expect(portalPartDirty("plazos", dayEdited, PORTAL)).toBe(false);
    expect(portalPartDirty("aviso", dayEdited, PORTAL)).toBe(true);
    expect(portalPartDirty("cargos", { ...windowsEdited, dayHour: "9" }, PORTAL)).toBe(false);
  });
});

describe("[GA-SET-1D1] «Portal del paciente» en partes (C-SET9)", () => {
  it("[GA-SET-1D1-4] guardar el aviso no cambia los plazos y al revés; siempre los tres valores del schema", () => {
    const draft = { cancel: "120", reschedule: "", dayHour: "9" }; // todo distinto de lo guardado
    const aviso = portalPartInput("aviso", draft, PORTAL);
    expect(aviso).toEqual({ cancelMinMinutes: 1440, rescheduleMinMinutes: 720, dayReminderHour: 9 });
    const plazos = portalPartInput("plazos", draft, PORTAL);
    expect(plazos).toEqual({ cancelMinMinutes: 120, rescheduleMinMinutes: null, dayReminderHour: 8 });
    // Sin parte: los tres del borrador, como siempre.
    expect(portalPartInput(undefined, draft, PORTAL)).toEqual({ cancelMinMinutes: 120, rescheduleMinMinutes: null, dayReminderHour: 9 });
    // La action recibe siempre el objeto entero (`.strict()`, sin campos ausentes).
    for (const input of [aviso, plazos]) expect(PortalSettingsSchema.safeParse(input).success).toBe(true);
    expect(portalPartFields("cargos")).toEqual({ windows: false, dayReminder: false });
  });

  it("[GA-SET-1D1-4] `plazos`: cancelar y cambiar, con el aviso R10; sin el aviso del día", () => {
    const h = wrap(<PortalSettingsCard part="plazos" portal={OFF} />);
    expect(h).toContain('id="plazos"');
    expect(h).not.toContain(`id="${PORTAL_SETTINGS_ANCHOR}"`);
    expect(text(h)).toContain("Cancelar y cambiar turnos");
    expect(selectBy(h, "Cancelar un turno")).not.toBe("");
    expect(selectBy(h, "Cambiar día y horario")).not.toBe("");
    expect(selectBy(h, "Aviso el día del turno")).toBe("");
    expect(h).toContain("data-portal-setup-notice");
    expect(h).not.toContain('id="cargo"');
  });

  it("[GA-SET-1D1-4] `aviso`: solo el aviso del día, sin el aviso R10 de los plazos", () => {
    const h = wrap(<PortalSettingsCard part="aviso" portal={OFF} bookingPolicy={BP} />);
    expect(h).toContain('id="aviso"');
    expect(selectBy(h, "Aviso el día del turno")).not.toBe("");
    expect(selectBy(h, "Cancelar un turno")).toBe("");
    expect(h).not.toContain("data-portal-setup-notice");
    expect(h).not.toContain('id="cargo"');
    const saved = wrap(<PortalSettingsCard part="aviso" portal={PORTAL} />);
    expect(selectedValue(selectBy(saved, "Aviso el día del turno"))).toBe("8");
  });

  it("[GA-SET-1D1-4] `cargos`: cargo por ausencia y «Por profesional», sin la fila del portal", () => {
    const h = wrap(<PortalSettingsCard part="cargos" bookingPolicy={BP} />);
    expect(h).toContain('id="cargo"');
    expect(h).toContain('id="por-profesional"');
    expect(h).not.toContain("data-portal-settings-card");
    expect(text(h)).toContain("Ana Gómez");
    // Sin `bookingPolicy`, nada.
    expect(wrap(<PortalSettingsCard part="cargos" portal={PORTAL} />)).toBe("");
  });

  it("[GA-SET-1D1-4] sin `part`, la tarjeta de siempre (ancla del aviso de Inicio y los tres selects)", () => {
    const h = wrap(<PortalSettingsCard portal={PORTAL} />);
    expect(h).toContain(`id="${PORTAL_SETTINGS_ANCHOR}"`);
    expect(text(h)).toContain("Portal del paciente");
    for (const l of ["Cancelar un turno", "Cambiar día y horario", "Aviso el día del turno"]) expect(selectBy(h, l)).not.toBe("");
  });
});

const FICHAS_ME = { honorific: null, licenseNumber: null, signature: { has: false, updatedAt: null } };
const SCOPE = { tenantId: "t_1", userId: "u_1" };

describe("[GA-SET-1D1-6] «Mis fichas» repartida por `view`", () => {
  const marks = (h: string) =>
    [
      h.includes('id="firma"') && "firma",
      h.includes('name="licenseNumber"') && "info",
      h.includes('id="respaldo"') && "respaldo",
      h.includes('id="propios"') && "propios",
    ].filter(Boolean);

  it("cada `view` monta sus tarjetas; sin `view`, las cuatro", () => {
    expect(marks(wrap(<FichasPanel view="firma" me={FICHAS_ME} backupScope={SCOPE} />))).toEqual(["firma", "info"]);
    expect(marks(wrap(<FichasPanel view="respaldo" me={FICHAS_ME} backupScope={SCOPE} />))).toEqual(["respaldo"]);
    expect(marks(wrap(<FichasPanel view="diagnosticos" me={FICHAS_ME} backupScope={SCOPE} />))).toEqual(["propios"]);
    expect(marks(wrap(<FichasPanel me={FICHAS_ME} backupScope={SCOPE} />))).toEqual(["firma", "info", "respaldo", "propios"]);
  });

  it("«Mi vista de agenda» ya no está en ningún panel (su hogar es Apariencia, D-SET-12)", () => {
    const views = ["datos", "agenda", "turnero", "acceso-hc"] as const;
    const htmls = [
      wrap(<GeneralPanel {...full} />),
      ...views.map((v) => wrap(<GeneralPanel view={v} {...full} />)),
      wrap(<GeneralPanel view="sala" />),
      wrap(<FichasPanel me={FICHAS_ME} backupScope={SCOPE} />),
    ];
    for (const h of htmls) {
      expect(h).not.toContain("Mi vista de agenda");
      expect(h).not.toContain("Mostrar sábado");
    }
    // Y en el código: General ya no usa las preferencias de vista semanal.
    const src = readFileSync("components/configuracion/panels/general-panel.tsx", "utf8");
    expect(src).not.toContain("useTweaks");
    expect(src).not.toContain("agendaShowSaturday");
  });
});
