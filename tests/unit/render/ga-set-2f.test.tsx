import { describe, it, expect, vi, beforeAll } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [GA-SET-2F-1..5] GA SET-2F (corrida 7, ola 2; C-SET7 «La ficha del profesional, igual por las dos puertas»). Render
 * sin jsdom de los componentes REALES (`PractitionerPanel`, `MiAgendaPanel`, `PractitionerPoliciesCard`); se mockean
 * solo las actions (red) y los tres editores pesados (cada uno tiene su test).
 *
 *   [GA-SET-2F-1] Mismos nombres y orden por las dos puertas: Servicios · Horarios · Excepciones · Turnero ·
 *                 Cancelaciones y cobros (y en Profesionales, después, Coberturas · Especialidades · Reparto).
 *   [GA-SET-2F-2] `subTabFromHash` / `fichaTargetFromHash`: los hashes viejos y los nuevos; el profesional del `#`.
 *   [GA-SET-2F-3] Índice de Mi agenda: un enlace por sección, cada uno a un `id` que existe; 44 de alto.
 *   [GA-SET-2F-4] Mi agenda sin las líneas del pie («Avisos» y «Mi perfil»).
 *   [GA-SET-2F-5] El resumen «Por profesional» no edita: sin controles, un enlace por fila a la ficha; hogar único.
 *   [GA-SET-2F-LOAD] Los archivos de la ficha en cero para los siete escáneres de carga.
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
});
vi.mock("next/navigation", () => ({
  usePathname: () => "/configuracion",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T,>(fn: T) => fn };
});
vi.mock("@/lib/absence-fee-rules", () => ({
  setAbsenceFeeRule: async () => ({ ok: true, data: { id: "r" } }),
  inheritAbsenceFeeRule: async () => ({ ok: true, data: null }),
}));
vi.mock("@/lib/practitioner-booking-policy", () => ({
  setPractitionerBookingPolicy: async () => ({ ok: true, data: { updatedAt: null } }),
}));
vi.mock("@/lib/practitioner-self-settings", () => ({
  setOwnLeadContact: async () => ({ ok: true, data: { contactWhatsapp: null, show: false } }),
  setOwnInsuredContact: async () => ({ ok: true, data: { show: false } }),
  setOwnShowPublicPrice: async () => ({ ok: true, data: { show: false } }),
  setPractitionerPublicLead: async () => ({ ok: true, data: { publicMinLeadMinutes: null } }),
  hidePractitionerLeadContact: async () => ({ ok: true, data: { show: false } }),
  hidePractitionerInsuredContact: async () => ({ ok: true, data: { show: false } }),
}));
vi.mock("@/lib/practitioner-public", () => ({ setPractitionerPublicBooking: async () => ({ ok: true, data: undefined }) }));
vi.mock("@/components/configuracion/panels/practitioners/services-editor", () => ({ ServicesEditor: () => <div data-mock-editor="services" /> }));
vi.mock("@/components/configuracion/panels/practitioners/schedule-editor", () => ({ ScheduleEditor: () => <div data-mock-editor="schedule" /> }));
vi.mock("@/components/configuracion/panels/practitioners/exceptions-editor", () => ({ ExceptionsEditor: () => <div data-mock-editor="exceptions" /> }));
vi.mock("@/lib/locations", () => ({ listLocations: async () => [] }));
vi.mock("@/lib/rooms", () => ({ listRooms: async () => [] }));

import { PractitionerPanel } from "@/components/configuracion/panels/practitioners/practitioner-panel";
import {
  FICHA_COPY,
  FICHA_SECTIONS,
  PRACTITIONER_ONLY_SECTIONS,
  fichaHash,
  fichaTargetFromHash,
  subTabFromHash,
} from "@/components/configuracion/panels/practitioners/practitioner-panel-logic";
import { MiAgendaPanel } from "@/components/configuracion/panels/mi-agenda-panel";
import { PractitionerPoliciesCard } from "@/components/configuracion/panels/practitioner-policy-editor";
import { BOOKING_POLICY_UI_COPY, MI_AGENDA_COPY } from "@/components/configuracion/panels/mi-agenda-logic";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import { homesOf, linksOf } from "@/tests/helpers/single-home";
import { formatLoadOffenders, loadOffenders, loadScanFiles } from "@/tests/helpers/load-scan";
import type {
  ConfiguracionBookingPolicyData,
  ConfiguracionClinicBookingPolicy,
  ConfiguracionMiAgendaData,
} from "@/lib/configuracion-page-loader";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const wrap = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <TenantModulesProvider modules={["turneroPublico"]}>
      <ToastProvider>
        <ConfirmProvider>{node}</ConfirmProvider>
      </ToastProvider>
    </TenantModulesProvider>
  );

const CLINIC: ConfiguracionClinicBookingPolicy = {
  cancelMinMinutes: 1440,
  rescheduleMinMinutes: null,
  deposit: { mode: "OPTIONAL", chargeKind: "PERCENT", fixedCents: null, percentBps: 3000, useClinicAccount: false, cancellationNote: null },
  feeRule: null,
};
const BP: ConfiguracionBookingPolicyData = {
  clinic: CLINIC,
  practitioners: [
    { practitionerId: "pr_1", name: "Ana Gómez", policy: null, feeRule: null, depositAccountReady: true },
    {
      practitionerId: "pr_2",
      name: "Bruno Díaz",
      policy: {
        practitionerId: "pr_2",
        updatedAt: "2026-11-12T10:00:00.000Z",
        cancelMinMinutes: 720,
        rescheduleMinMinutes: null,
        deposit: { mode: "REQUIRED", kind: "FIXED", fixedCents: 300_000, percentBps: null },
      },
      feeRule: null,
      depositAccountReady: false,
    },
  ],
};
const row = (practitionerId: string, name: string) => ({
  practitionerId,
  name,
  summary: "Lun-Vie 08:00-19:00",
  isFallback: false,
  rangeCount: 5,
  locationIds: [],
  bookingCap: { mode: "INHERIT" as const, count: null, intervalMin: null, tenant: null },
  agendaRules: {
    allowParallelServices: false,
    agendaSlotStepMin: null,
    publicSlotStepMin: null,
    tenant: { agendaSlotStepMin: null, publicSlotStepMin: null },
  },
  publicLead: { own: null, tenant: 60 },
  publicBookingEnabled: true,
});
const SUMMARY = [row("pr_1", "Ana Gómez"), row("pr_2", "Bruno Díaz")];
const TEAM = [
  { practitionerId: "pr_1", publicBookingEnabled: true },
  { practitionerId: "pr_2", publicBookingEnabled: false },
];
const SPECIALTIES = { catalog: [{ id: "s1", name: "Deportología" }], byPractitioner: {} };
const TURNERO = { slug: "tmp", clinicName: "Consultorio TMP" };

type PanelProps = Partial<React.ComponentProps<typeof PractitionerPanel>>;
const panel = (p: PanelProps = {}) =>
  wrap(
    <PractitionerPanel
      summary={SUMMARY}
      locations={[]}
      team={TEAM}
      sensitive
      specialties={SPECIALTIES}
      turnero={TURNERO}
      bookingPolicy={BP}
      {...p}
    />
  );
const tabsOf = (html: string) =>
  Array.from(html.matchAll(/<button[^>]*role="tab"[^>]*data-ficha-tab="([^"]+)"[^>]*>([^<]*)<\/button>/g), (m) => ({
    key: m[1],
    label: m[2],
  }));

const MI: ConfiguracionMiAgendaData = {
  practitionerId: "pr_2",
  name: "Bruno Díaz",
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
  bookingUrl: "/c/tmp/booking?pro=pr_2",
  license: { license: null, updatedAt: null },
  photo: { url: null, showPublic: false },
  bookingPolicy: { clinic: CLINIC, own: BP.practitioners[1] },
};
const mi = (data: ConfiguracionMiAgendaData = MI) => wrap(<MiAgendaPanel data={data} agendaCatalog={{ locations: [], rooms: [] }} />);
const sectionsOf = (html: string) => Array.from(html.matchAll(/data-mi-agenda-section="([^"]+)"/g), (m) => m[1]);
/** El título (`EyebrowLabel as="h2"`) de cada sección de Mi agenda, en orden. */
const titlesOf = (html: string) =>
  Array.from(html.matchAll(/data-mi-agenda-section="[^"]+"[^>]*>\s*<div>\s*<h2[^>]*>([^<]*)<\/h2>/g), (m) => m[1]);
const indexOf = (html: string) =>
  Array.from(html.matchAll(/<a href="#([^"]+)" data-mi-agenda-index-link="[^"]+"[^>]*>([^<]*)<\/a>/g), (m) => ({
    key: m[1],
    label: m[2],
  }));

const COMMON = FICHA_SECTIONS.map((s) => ({ key: s.key, label: s.label }));

describe("[GA-SET-2F-1] la ficha tiene los mismos nombres y el mismo orden por las dos puertas", () => {
  it("lo común es Servicios · Horarios · Excepciones · Turnero · Cancelaciones y cobros (literal de C-SET7)", () => {
    expect(FICHA_SECTIONS.map((s) => s.label)).toEqual(["Servicios", "Horarios", "Excepciones", "Turnero", "Cancelaciones y cobros"]);
    expect(PRACTITIONER_ONLY_SECTIONS.map((s) => s.label)).toEqual(["Coberturas", "Especialidades", "Reparto"]);
  });

  it("Profesionales (con lo delicado): lo común y después Coberturas · Especialidades · Reparto; arranca en Servicios", () => {
    const html = panel();
    expect(tabsOf(html)).toEqual([...COMMON, ...PRACTITIONER_ONLY_SECTIONS.map((s) => ({ key: s.key, label: s.label }))]);
    expect(html).toMatch(/aria-selected="true" data-ficha-tab="servicios"/);
    expect(html).toContain('data-ficha-panel="servicios"');
  });

  it("Mi agenda: el índice, los títulos y el orden de las secciones son los mismos", () => {
    const html = mi();
    expect(indexOf(html)).toEqual(COMMON);
    expect(sectionsOf(html)).toEqual(COMMON.map((s) => s.key));
    expect(titlesOf(html)).toEqual(COMMON.map((s) => s.label));
    expect(MI_AGENDA_COPY.sectionServices).toBe("Servicios");
    expect(BOOKING_POLICY_UI_COPY.sectionTitle).toBe("Cancelaciones y cobros");
  });

  it("sin lo delicado no hay «Cancelaciones y cobros» ni «Reparto», aunque un caller pase `bookingPolicy`", () => {
    const keys = tabsOf(panel({ sensitive: false, team: undefined })).map((t) => t.key);
    expect(keys).toEqual(["servicios", "horarios", "excepciones", "turnero", "coberturas", "especialidades"]);
    expect(tabsOf(panel({ bookingPolicy: null })).map((t) => t.key)).not.toContain("cancelaciones");
  });

  it("Turnero junta interruptor, link, anticipación, intervalos y tope; Horarios queda solo con la semana", () => {
    const tur = panel({ initialSub: "turnero" });
    const body = tur.slice(tur.indexOf("data-ficha-turnero"));
    const at = (needle: string) => body.indexOf(needle);
    for (const n of ['data-set-home="turnero.profesional"', "data-turnero-link", "data-booking-cap-editor"]) expect(at(n), n).toBeGreaterThan(-1);
    expect(text(tur)).toContain("Atiende servicios distintos a la vez");
    // Orden de C-SET7: interruptor → link → … → tope (último).
    expect(at('data-set-home="turnero.profesional"')).toBeLessThan(at("data-turnero-link"));
    expect(at("data-turnero-link")).toBeLessThan(at("data-booking-cap-editor"));
    const hor = panel({ initialSub: "horarios" });
    expect(hor).toContain('data-mock-editor="schedule"');
    for (const n of ["data-booking-cap-editor", "data-turnero-link", 'role="switch"']) expect(hor, n).not.toContain(n);
    // El interruptor de otro profesional ya no está arriba de las sub-pestañas.
    const header = hor.slice(0, hor.indexOf("data-ficha-tabs"));
    expect(header).not.toContain('role="switch"');
  });

  it("Cancelaciones y cobros: el MISMO `PractitionerPolicySection` de Mi agenda, para el profesional elegido", () => {
    const html = panel({ initialSub: "cancelaciones" });
    expect(html).toContain('data-practitioner-policy-section="pr_1"');
    expect(html).toContain('data-set-home="politica.profesional"');
    expect(text(html)).toContain(FICHA_COPY.policyIntroOther("Ana Gómez"));
    expect(html).toContain("data-deposit-editor");
    expect(html).toContain('data-fee-editor="practitioner"');
    // Mi agenda monta la misma sección para el propio.
    expect(mi()).toContain('data-practitioner-policy-section="pr_2"');
  });
});

describe("[GA-SET-2F-2] el `#` elige la sub-pestaña (y la persona)", () => {
  const ALL = ["servicios", "horarios", "excepciones", "turnero", "cancelaciones", "coberturas", "especialidades", "reparto"] as const;
  it("los hashes viejos (`#horarios`, `#excepciones`, `#servicios`) y los nuevos (`#turnero`, `#cancelaciones`)", () => {
    for (const k of ["horarios", "excepciones", "servicios", "turnero", "cancelaciones"] as const) {
      expect(subTabFromHash(`#${k}`, ALL)).toBe(k);
    }
    expect(subTabFromHash("#Turnero", ALL)).toBe("turnero");
  });

  it("`#cancelaciones:<id>` elige a esa persona solo si está en la lista; una sub-pestaña ausente no se abre", () => {
    expect(fichaHash("cancelaciones", "pr_2")).toBe("cancelaciones:pr_2");
    expect(fichaHash("horarios")).toBe("horarios");
    expect(fichaTargetFromHash("#cancelaciones:pr_2", ALL, ["pr_1", "pr_2"])).toEqual({ sub: "cancelaciones", practitionerId: "pr_2" });
    expect(fichaTargetFromHash("#cancelaciones:pr_9", ALL, ["pr_1", "pr_2"])).toEqual({ sub: "cancelaciones", practitionerId: null });
    expect(fichaTargetFromHash(`#${fichaHash("turnero", "a b")}`, ALL, ["a b"])).toEqual({ sub: "turnero", practitionerId: "a b" });
    const sinDelicado = ALL.filter((k) => k !== "cancelaciones" && k !== "reparto");
    expect(fichaTargetFromHash("#cancelaciones:pr_2", sinDelicado, ["pr_2"])).toEqual({ sub: null, practitionerId: null });
    expect(fichaTargetFromHash("#inventado", ALL, ["pr_2"])).toEqual({ sub: null, practitionerId: null });
  });

  it("la ficha lleva los `id` que baja `scrollToConfigHash`: la sub-pestaña y `<sub>:<id>`", () => {
    const html = panel({ initialSub: "cancelaciones" });
    expect(html).toMatch(/id="cancelaciones:pr_1"/);
    expect(html).toMatch(/role="tabpanel" id="cancelaciones"/);
  });
});

describe("[GA-SET-2F-3] índice de Mi agenda", () => {
  it("un enlace por sección, a un `id` que existe, con 44 de alto", () => {
    const html = mi();
    expect(html).toMatch(new RegExp(`<nav aria-label="${MI_AGENDA_COPY.indexLabel}"`));
    for (const { key } of indexOf(html)) expect(html, key).toContain(`id="${key}"`);
    const links = html.match(/<a href="#[^"]+" data-mi-agenda-index-link[^>]*>/g) ?? [];
    expect(links).toHaveLength(5);
    for (const a of links) expect(a).toMatch(/min-height:44px/);
  });

  it("sin `bookingPolicy` (soporte, fixture viejo) no hay sección ni enlace a Cancelaciones y cobros", () => {
    const { bookingPolicy: _bp, ...old } = MI;
    const html = mi(old as ConfiguracionMiAgendaData);
    expect(indexOf(html).map((l) => l.key)).toEqual(["servicios", "horarios", "excepciones", "turnero"]);
    expect(html).not.toContain('id="cancelaciones"');
  });
});

describe("[GA-SET-2F-4] Mi agenda sin las líneas del pie", () => {
  it("ni «Avisos» ni «Mi perfil» como línea: son vecinas en la barra", () => {
    const html = mi();
    expect(sectionsOf(html)).not.toContain("avisos");
    expect(sectionsOf(html)).not.toContain("mi-perfil");
    expect(html).not.toContain("tab=avisos");
    expect(html).not.toContain("tab=mi-perfil");
    expect(text(html)).not.toContain(MI_AGENDA_COPY.avisosLine);
  });
});

describe("[GA-SET-2F-5] el resumen «Por profesional» no edita y la regla tiene un solo hogar", () => {
  it("sin controles: una fila por profesional con su resumen y el enlace a su ficha", () => {
    const html = wrap(<PractitionerPoliciesCard data={BP} />);
    expect(html).not.toMatch(/<(input|select|textarea|button)\b/);
    expect(html).not.toContain('role="switch"');
    expect(html).not.toContain(BOOKING_POLICY_UI_COPY.editPractitioner);
    expect(text(html)).toContain(FICHA_COPY.summaryIntro);
    expect(text(html)).toContain(BOOKING_POLICY_UI_COPY.allInherited);
    expect(text(html)).toContain(BOOKING_POLICY_UI_COPY.noAccountOther);
    for (const p of BP.practitioners) {
      const link = new RegExp(
        `data-set-link="politica.profesional"[^>]*><a[^>]*href="/configuracion\\?tab=profesionales#cancelaciones:${p.practitionerId}"[^>]*>${FICHA_COPY.summaryLink(p.name)}</a>`
      );
      expect(html, p.name).toMatch(link);
    }
  });

  it("hogares únicos (C-SET6): la regla de un profesional, su interruptor y el propio", () => {
    expect(homesOf("politica.profesional")).toEqual([
      expect.stringMatching(/^components\/configuracion\/panels\/practitioner-policy-editor\.tsx:\d+$/),
    ]);
    expect(linksOf("politica.profesional")).toEqual(
      expect.arrayContaining([expect.stringMatching(/^components\/configuracion\/panels\/practitioner-policy-editor\.tsx:\d+$/)])
    );
    expect(homesOf("turnero.profesional")).toEqual([
      expect.stringMatching(/^components\/configuracion\/panels\/practitioners\/practitioner-panel\.tsx:\d+$/),
    ]);
    expect(homesOf("turnero.propio")).toEqual([expect.stringMatching(/^components\/configuracion\/panels\/mi-agenda-panel\.tsx:\d+$/)]);
  });
});

describe("[GA-SET-2F-LOAD] la ficha del profesional sin deuda de carga", () => {
  it("los siete contadores están en cero (antes: un caso en cada editor compartido)", () => {
    const list = loadOffenders(
      loadScanFiles([
        "components/configuracion/panels/practitioners/practitioner-panel.tsx",
        "components/configuracion/panels/practitioners/practitioner-panel-logic.ts",
        "components/configuracion/panels/practitioners/exceptions-editor.tsx",
        "components/configuracion/panels/practitioners/schedule-editor.tsx",
        "components/configuracion/panels/practitioners/services-editor.tsx",
        "components/configuracion/panels/mi-agenda-panel.tsx",
        "components/configuracion/panels/mi-agenda-logic.ts",
        "components/configuracion/panels/practitioner-policy-editor.tsx",
      ])
    );
    expect(list, formatLoadOffenders(list)).toEqual([]);
  });
});
