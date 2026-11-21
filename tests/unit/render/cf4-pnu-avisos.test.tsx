import { describe, it, expect, vi, beforeAll } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [CF4-PNU] Configuración › «Avisos» (plan §31.5, diseño A.6, D-CF4-5/6), por rol: el profesional ve los cuatro eventos
 * y «Turnos online»; el Titular que no atiende, solo «Paciente nuevo» (con el texto del consultorio) y sin «Turnos
 * online»; la Secretaria no tiene la pestaña (ni entrando por `?tab=avisos`).
 *
 * Componentes REALES (`ConfiguracionClient`, `AvisosPanel`, `PushDeviceCard`). Se mockean `next/dynamic` (resuelto en
 * `beforeAll`), el router y las server actions (red). Qué filas recibe cada rol lo decide el loader
 * (`tests/integration/pf2-config-budget.test.ts` [CF4-PNU2]); acá se prueba que la UI pinta lo que el loader manda.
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
vi.mock("@/lib/practitioner-self-settings", () => ({
  setOwnLeadContact: async () => ({ ok: true, data: { contactWhatsapp: null, show: false } }),
  setOwnBookingNotifications: async () => ({ ok: true, data: { email: false, push: false } }),
  setPractitionerPublicLead: async () => ({ ok: true, data: { publicMinLeadMinutes: null } }),
  hidePractitionerLeadContact: async () => ({ ok: true, data: { show: false } }),
}));
vi.mock("@/lib/web-push-actions", () => ({
  savePushSubscription: async () => ({ ok: true, data: { deviceId: "d" } }),
  deletePushSubscription: async () => ({ ok: true, data: { removed: true } }),
  deleteMyPushDevice: async () => ({ ok: true, data: { removed: true } }),
  listMyPushDevices: async () => ({ ok: true, data: [] }),
  sendTestPush: async () => ({ ok: true, data: { sent: 1, removed: 0, failed: 0 } }),
}));
vi.mock("@/lib/preferences", () => ({
  updateUserPreferences: async () => ({ ok: true, data: undefined }),
  updateNotificationPrefs: async () => ({ ok: true, data: undefined }),
}));
vi.mock("@/lib/support-threads", () => ({
  listSupportThreads: async () => ({ ok: true, data: [] }),
  getSupportThread: async () => ({ ok: false, error: "x" }),
  createSupportThread: async () => ({ ok: true, data: { threadId: "t" } }),
  replySupportThread: async () => ({ ok: true, data: { messageId: "m" } }),
  markSupportThreadRead: async () => ({ ok: true, data: undefined }),
}));
vi.mock("@/lib/support-session-tenant", () => ({ endSupportAccessForTenant: async () => ({ ok: true, data: undefined }) }));

import { ConfiguracionClient } from "@/components/configuracion/configuracion-client";
import { AvisosPanel } from "@/components/configuracion/panels/avisos-panel";
import {
  AVISOS_COPY,
  AVISOS_EVENT_COPY,
  PATIENT_NEW_CLINIC_HINT,
  avisosEventRows,
  avisosTogglePatch,
} from "@/components/configuracion/panels/avisos-logic";
import { MI_AGENDA_COPY } from "@/components/configuracion/panels/mi-agenda-logic";
import { visibleConfigTabs, type ConfigTabAccess } from "@/components/configuracion/controls";
import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import { TweaksProvider } from "@/components/layout/tweaks-context";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { modulesFor } from "@/lib/tenant-modules";
import { DEFAULT_NOTIFICATION_PREFS, PUSH_EVENT_KEYS } from "@/lib/notification-prefs";
import type { ConfiguracionAvisosData, ConfiguracionMiAgendaData } from "@/lib/configuracion-page-loader";
import type { Role } from "@prisma/client";
import { activeConfigTab, configNavLabels } from "../../helpers/config-nav-html";

const KINE = Array.from(
  modulesFor({ vertical: "KINESIOLOGY", plan: "CLINICA", publicBookingEnabled: true, moduleGrants: [], moduleRevokes: [] })
);
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const VAPID = "B" + "A".repeat(86);

const MI_AGENDA: ConfiguracionMiAgendaData = {
  practitionerId: "pr_1",
  name: "Ana Gómez",
  publicBookingEnabled: true,
  tenantPublicBookingEnabled: true,
  publicMinLeadMinutes: null,
  tenantPublicMinLeadMinutes: null,
  contactWhatsapp: null,
  showContactInLeadWindow: false,
  contactConsentAt: null,
  notifyBookingEmail: true,
  notifyBookingPush: true,
  ownPublicBookingEnabled: true,
  showPublicPrice: true,
  showContactForInsured: false,
  tenantSlug: "tmp",
  bookingUrl: "/c/tmp/booking?pro=pr_1",
  license: { license: null, updatedAt: null },
  photo: { url: null, showPublic: false },
};

const PRO_AVISOS: ConfiguracionAvisosData = {
  prefs: { push: { ...DEFAULT_NOTIFICATION_PREFS.push, patientArrived: false } },
  events: [...PUSH_EVENT_KEYS],
  patientNewScope: "mine",
  onlineBooking: { email: true, push: false },
  pushConfigured: true,
  vapidPublicKey: VAPID,
};
const OWNER_AVISOS: ConfiguracionAvisosData = {
  prefs: DEFAULT_NOTIFICATION_PREFS,
  events: ["patientNew"],
  patientNewScope: "clinic",
  onlineBooking: null,
  pushConfigured: true,
  vapidPublicKey: VAPID,
};

function wrap(node: React.ReactNode) {
  return renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>
        <TenantModulesProvider modules={KINE} vertical="KINESIOLOGY">
          <TweaksProvider>{node}</TweaksProvider>
        </TenantModulesProvider>
      </ConfirmProvider>
    </ToastProvider>
  );
}

function page(o: {
  role: Role;
  access: Omit<ConfigTabAccess, "canExport">;
  miAgenda?: ConfiguracionMiAgendaData | null;
  avisos?: ConfiguracionAvisosData | null;
  tab?: string;
}) {
  return wrap(
    <ConfiguracionClient
      role={o.role}
      access={o.access}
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
      initialTab={o.tab ?? "avisos"}
      miAgenda={o.miAgenda ?? null}
      avisos={o.avisos ?? null}
    />
  );
}

// GA C7 SET-1 (C-SET5): la barra es `ConfigNav`, sin `role="tab"`; se lee con `data-config-tab` / `aria-current`.
const tabsOf = configNavLabels;
const switchOf = (html: string, label: string) =>
  new RegExp(`role="switch"[^>]*aria-checked="(true|false)"[^>]*aria-label="${label}"([^>]*)>`).exec(html);
const NONE = { tenantAdmin: false, billing: false, team: false, sensitive: false } as const;

describe("[CF4-PNU] pestaña «Avisos» por rol", () => {
  it("[CF4-PNU3] Profesional: «Avisos» antes de «Mi agenda»; los 4 eventos con lo guardado, «Turnos online» y el pie", () => {
    const html = page({ role: "PRACTITIONER", access: NONE, miAgenda: MI_AGENDA, avisos: PRO_AVISOS });
    const tabs = tabsOf(html);
    // GA C7 SET-1 (C-SET1): en «Mi cuenta» el orden es Mi perfil · Avisos · Mi agenda (antes, Avisos después).
    expect(tabs.indexOf("Mi agenda")).toBe(tabs.indexOf("Avisos") + 1);
    expect(activeConfigTab(html)).toBe("avisos");
    const t = text(html);
    for (const k of PUSH_EVENT_KEYS) {
      expect(t).toContain(AVISOS_EVENT_COPY[k].label);
      expect(t).toContain(AVISOS_EVENT_COPY[k].hint);
    }
    // Orden de la pantalla = el del loader.
    expect(Array.from(html.matchAll(/data-avisos-event="([^"]+)"/g), (m) => m[1])).toEqual([...PUSH_EVENT_KEYS]);
    // Lo guardado: «Llegó tu paciente» apagado, el resto prendido.
    expect(switchOf(html, "Llegó tu paciente")?.[1]).toBe("false");
    expect(switchOf(html, "Turno nuevo para vos")?.[1]).toBe("true");
    // «Turnos online» (lo de CF2): mail prendido, notificación apagada.
    expect(t).toContain(AVISOS_COPY.onlineTitle);
    expect(switchOf(html, MI_AGENDA_COPY.emailLabel)?.[1]).toBe("true");
    expect(switchOf(html, MI_AGENDA_COPY.pushLabel)?.[1]).toBe("false");
    // «Este dispositivo» (movida desde «Mi agenda»): SSR «revisando», nunca pide el permiso.
    expect(t).toContain(MI_AGENDA_COPY.deviceTitle);
    expect(t).toContain(MI_AGENDA_COPY.pushChecking);
    expect(t).toContain("Los avisos no muestran el nombre del paciente: se ven en la pantalla bloqueada.");
    // Orden de las tarjetas: dispositivos → eventos → turnos online.
    expect(Array.from(html.matchAll(/data-avisos-section="([^"]+)"/g), (m) => m[1])).toEqual([
      "dispositivos",
      "eventos",
      "turnos-online",
    ]);
  });

  it("[CF4-PNU4] Titular que no atiende: la pestaña existe, solo «Paciente nuevo» (del consultorio) y sin «Turnos online»", () => {
    const html = page({
      role: "OWNER",
      access: { tenantAdmin: true, billing: true, team: true, sensitive: true },
      avisos: OWNER_AVISOS,
    });
    const tabs = tabsOf(html);
    expect(tabs).toContain("Avisos");
    expect(tabs).not.toContain("Mi agenda");
    expect(activeConfigTab(html)).toBe("avisos");
    const t = text(html);
    expect(t).toContain(AVISOS_EVENT_COPY.patientNew.label);
    expect(t).toContain(PATIENT_NEW_CLINIC_HINT);
    expect(t).not.toContain(AVISOS_EVENT_COPY.patientNew.hint);
    for (const k of ["bookingForMe", "bookingChanged", "patientArrived"] as const) {
      expect(t).not.toContain(AVISOS_EVENT_COPY[k].label);
    }
    expect(t).not.toContain(AVISOS_COPY.onlineTitle);
    expect(html).not.toMatch(/aria-label="Avisarme por mail"/);
    expect(t).toContain(AVISOS_COPY.footer);
  });

  it("[CF4-PNU5] Secretaria (el loader no le manda `avisos`): sin la pestaña, ni entrando por `?tab=avisos`", () => {
    const html = page({ role: "ASSISTANT", access: { ...NONE, tenantAdmin: true }, avisos: null });
    expect(tabsOf(html)).not.toContain("Avisos");
    expect(html).not.toContain("data-avisos-section");
    expect(text(html)).not.toContain(AVISOS_COPY.footer);
    // La regla pura, igual: sin `avisos` no se ve para nadie.
    expect(visibleConfigTabs({ ...NONE, canExport: false, tenantAdmin: true }, KINE)).not.toContain("avisos");
    expect(visibleConfigTabs({ ...NONE, canExport: false, avisos: true }, KINE)).toContain("avisos");
  });

  it("[CF4-PNU6] sin VAPID: «todavía no habilitados», sin switches de eventos ni push de turnos online (el mail sigue)", () => {
    const html = wrap(<AvisosPanel data={{ ...PRO_AVISOS, pushConfigured: false, vapidPublicKey: null }} />);
    const t = text(html);
    expect(t).toContain(MI_AGENDA_COPY.pushNoVapid);
    expect(html).not.toContain('data-avisos-section="eventos"');
    expect(html).not.toMatch(/aria-label="Avisarme con una notificación"/);
    expect(switchOf(html, MI_AGENDA_COPY.emailLabel)?.[1]).toBe("true");
  });

  it("[CF4-PNU7] consultorio en modo lectura: los switches se ven deshabilitados", () => {
    const html = wrap(<AvisosPanel data={PRO_AVISOS} readOnly />);
    for (const label of ["Turno nuevo para vos", "Paciente nuevo", MI_AGENDA_COPY.emailLabel]) {
      expect(switchOf(html, label)?.[2]).toContain('disabled=""');
    }
  });

  it("[CF4-PNU8] «Mi agenda» ya no tiene los switches de avisos (ni, desde GA SET-2F / C-SET7, la línea del pie)", () => {
    const html = page({ role: "PRACTITIONER", access: NONE, miAgenda: MI_AGENDA, avisos: PRO_AVISOS, tab: "mi-agenda" });
    expect(activeConfigTab(html)).toBe("mi-agenda");
    // «Avisos» es la pestaña vecina en la barra: la entrada queda ahí, no como línea al pie de la agenda.
    expect(tabsOf(html)).toContain("Avisos");
    expect(html).not.toContain('data-mi-agenda-section="avisos"');
    expect(html).not.toMatch(/aria-label="Avisarme por mail"/);
    expect(text(html)).not.toContain(MI_AGENDA_COPY.deviceTitle);
  });
});

describe("[CF4-PNU] lógica pura de «Avisos»", () => {
  it("filas en el orden del loader y patch de UNA clave (lo que acepta el zod estricto)", () => {
    const rows = avisosEventRows({ events: ["patientNew", "bookingForMe"], patientNewScope: "mine" }, DEFAULT_NOTIFICATION_PREFS);
    expect(rows.map((r) => r.key)).toEqual(["patientNew", "bookingForMe"]);
    expect(rows[0].hint).toBe(AVISOS_EVENT_COPY.patientNew.hint);
    expect(avisosTogglePatch("bookingChanged", false)).toEqual({ push: { bookingChanged: false } });
  });
});

describe("[CF4-ZF2] Avisos: copy y pie (cierre de CF4, revisor ZB)", () => {
  it("[CF4-ZF2-1] el switch de notificación de «Turnos online» apunta a los dispositivos de ARRIBA", () => {
    const html = wrap(<AvisosPanel data={{ ...PRO_AVISOS, onlineBooking: { email: true, push: true } }} />);
    const t = text(html);
    expect(t).toContain(AVISOS_COPY.onlinePushHint);
    expect(AVISOS_COPY.onlinePushHint).toBe("En los dispositivos que actives arriba.");
    expect(t).not.toContain("acá abajo");
    // La tarjeta de dispositivos está antes que la de «Turnos online» (lo que hace verdadero el «arriba»).
    expect(html.indexOf('data-avisos-section="dispositivos"')).toBeLessThan(html.indexOf('data-avisos-section="turnos-online"'));
  });

  it("[CF4-ZF2-2] sin VAPID no se dibuja el pie (no hay avisos al dispositivo que describir); con VAPID sí", () => {
    expect(wrap(<AvisosPanel data={{ ...PRO_AVISOS, pushConfigured: false, vapidPublicKey: null }} />)).not.toContain(
      "data-avisos-footer"
    );
    expect(wrap(<AvisosPanel data={PRO_AVISOS} />)).toContain("data-avisos-footer");
  });

  it("[CF4-ZF2-8] sin VAPID: la plataforma, no «este consultorio», con punto; título sin «al celular»", () => {
    expect(MI_AGENDA_COPY.pushNoVapid).toBe("Los avisos en el celular y la compu todavía no están disponibles.");
    expect(MI_AGENDA_COPY.pushNoVapid).not.toContain("consultorio");
    expect(AVISOS_COPY.eventsTitle).toBe("Avisos en tus dispositivos");
    expect(AVISOS_COPY.footer).not.toContain("al celular");
  });

  it("[CF4-ZF2-13] «Mi agenda» no dice «ahora están»: la línea del pie se fue con GA SET-2F (C-SET7)", () => {
    const html = page({ role: "PRACTITIONER", access: NONE, miAgenda: MI_AGENDA, avisos: PRO_AVISOS, tab: "mi-agenda" });
    const t = text(html);
    expect(t).not.toContain("ahora están");
    expect(t).not.toMatch(/Los avisos de turnos por mail y al celular están en/);
  });
});
