import { describe, it, expect, vi, beforeAll } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [AUS-U3-R] BC3 W3 · Configuración (consultorio) y «Mi agenda» (profesional): plazos, seña y cargo por ausencia con
 * «Usar la del consultorio» (C-AUS1, decisiones 15 y 33; D-AUS-13/14/15/22; C-AUS10 en la vista previa).
 *
 *   [AUS-U3-R1] General › «Portal del paciente» con `bookingPolicy`: debajo, la tarjeta del cargo por ausencia del
 *               consultorio (nace apagada, D-AUS-22) y la lista «Por profesional» con el resumen de cada uno y el aviso
 *               TP-D8 (seña sin cuenta). Sin `bookingPolicy` (o sin `tenant.sensitive`): nada de eso.
 *   [AUS-U3-R2] «Mi agenda»: la sección «Cancelaciones, seña y cargo por ausencia» con «Usar el del consultorio (…)» en
 *               cada plazo, la seña (solo con cobros online) y el cargo, más la vista previa de lo que ve el paciente.
 *   [AUS-U3-R3] Sin cobros online: la seña no se muestra; plazos y cargo sí; sin «Cobrar por Mercado Pago».
 *   [AUS-U3-R4] Copy: voseo, sin «→», sin servicio ni diagnóstico; el aviso de que apagar el cargo vale también para los
 *               turnos ya dados (C-AUS1: la versión de hoy tiene que estar prendida).
 *
 * Componentes REALES. Se mockean `next/dynamic` (resuelto en `beforeAll`), el router y las server actions (red).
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
vi.mock("@/lib/portal-settings", () => ({ savePortalSettings: async () => ({ ok: true, data: undefined }) }));
vi.mock("@/lib/practitioner-self-settings", () => ({
  setOwnLeadContact: async () => ({ ok: true, data: { contactWhatsapp: null, show: false } }),
  setOwnInsuredContact: async () => ({ ok: true, data: { show: false } }),
  setOwnShowPublicPrice: async () => ({ ok: true, data: { show: false } }),
  setPractitionerPublicLead: async () => ({ ok: true, data: { publicMinLeadMinutes: null } }),
  hidePractitionerLeadContact: async () => ({ ok: true, data: { show: false } }),
}));
vi.mock("@/lib/practitioner-public", () => ({ setPractitionerPublicBooking: async () => ({ ok: true, data: undefined }) }));
vi.mock("@/components/configuracion/panels/practitioners/services-editor", () => ({ ServicesEditor: () => <div /> }));
vi.mock("@/components/configuracion/panels/practitioners/schedule-editor", () => ({ ScheduleEditor: () => <div /> }));
vi.mock("@/components/configuracion/panels/practitioners/exceptions-editor", () => ({ ExceptionsEditor: () => <div /> }));
vi.mock("@/lib/locations", () => ({ listLocations: async () => [] }));
vi.mock("@/lib/rooms", () => ({ listRooms: async () => [] }));

import { PortalSettingsCard } from "@/components/configuracion/panels/portal-settings-card";
import { MiAgendaPanel } from "@/components/configuracion/panels/mi-agenda-panel";
import { BOOKING_POLICY_UI_COPY as COPY } from "@/components/configuracion/panels/mi-agenda-logic";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import type {
  ConfiguracionBookingPolicyData,
  ConfiguracionClinicBookingPolicy,
  ConfiguracionMiAgendaData,
} from "@/lib/configuracion-page-loader";
import type { AbsenceFeeRuleView } from "@/lib/practitioner-booking-policy-types";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const wrap = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>{node}</ConfirmProvider>
    </ToastProvider>
  );

const CLINIC_RULE: AbsenceFeeRuleView = {
  id: "rule_c",
  practitionerId: null,
  effectiveFrom: "2026-11-10T12:00:00.000Z",
  active: true,
  amountKind: "FIXED",
  fixedCents: 500_000,
  percentBps: null,
  onNoShow: true,
  onLateCancel: true,
  chargeViaMp: true,
};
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
      feeRule: { ...CLINIC_RULE, id: "rule_p", practitionerId: "pr_2" },
      depositAccountReady: false,
    },
  ],
};
const PORTAL = { cancelMinMinutes: 1440, rescheduleMinMinutes: null, dayReminderHour: null };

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
  bookingPolicy: { clinic: { ...CLINIC, feeRule: CLINIC_RULE }, own: BP.practitioners[1] },
};

describe("[AUS-U3-R] plazos, seña y cargo por ausencia en Configuración y «Mi agenda»", () => {
  it("[AUS-U3-R1] General: el cargo del consultorio (apagado) y la lista por profesional", () => {
    const html = wrap(<PortalSettingsCard portal={PORTAL} bookingPolicy={BP} />);
    const t = text(html);
    expect(html).toContain("data-absence-fee-card");
    expect(html).toContain('data-fee-editor="clinic"');
    expect(t).toContain(COPY.feeTitle);
    // D-AUS-22: sin fila, el switch arranca apagado.
    expect(html).toMatch(/data-fee-active="off"/);
    expect(html).toContain("data-practitioner-policies");
    expect(html).toContain('data-policy-row="pr_1"');
    expect(html).toContain('data-policy-row="pr_2"');
    expect(t).toContain(COPY.allInherited);
    expect(t).toContain("Cancelar: 12 horas antes · Seña propia · Cargo propio");
    // TP-D8: Bruno cobra seña obligatoria sin cuenta.
    expect(t).toContain(COPY.noAccountOther);
    // Sin `bookingPolicy`: solo la tarjeta del portal.
    const bare = wrap(<PortalSettingsCard portal={PORTAL} />);
    expect(bare).not.toContain("data-absence-fee-card");
    expect(bare).not.toContain("data-practitioner-policies");
  });

  it("[AUS-U3-R2] «Mi agenda»: plazos con «Usar el del consultorio», seña, cargo y vista previa", () => {
    const html = wrap(<MiAgendaPanel data={MI} />);
    const t = text(html);
    expect(html).toContain('data-mi-agenda-section="cancelaciones"');
    expect(t).toContain(COPY.sectionTitle);
    expect(t).toContain("Usar el del consultorio (24 horas antes)");
    expect(html).toContain("data-deposit-editor");
    expect(html).toContain('data-fee-editor="practitioner"');
    expect(t).toContain(COPY.feeInheritPrefix);
    expect(html).toContain("data-policy-preview");
    expect(t).toContain("Podés cancelar desde la app hasta 12 h antes.");
    expect(t).toContain(COPY.noAccountSelf);
    // Sin la sección cuando el loader no la manda (fixture viejo / soporte).
    const { bookingPolicy: _bp, ...old } = MI;
    expect(wrap(<MiAgendaPanel data={old} />)).not.toContain('data-mi-agenda-section="cancelaciones"');
  });

  it("[AUS-U3-R3] sin cobros online: sin seña ni «Cobrar por Mercado Pago»; plazos y cargo sí", () => {
    const noMp: ConfiguracionMiAgendaData = {
      ...MI,
      bookingPolicy: { clinic: { ...MI.bookingPolicy!.clinic, deposit: null }, own: { ...BP.practitioners[1], depositAccountReady: null } },
    };
    const html = wrap(<MiAgendaPanel data={noMp} />);
    expect(html).not.toContain("data-deposit-editor");
    expect(html).toContain('data-fee-editor="practitioner"');
    expect(text(html)).not.toContain(COPY.feeViaMp);
    expect(text(html)).not.toContain(COPY.noAccountSelf);
    const general = wrap(<PortalSettingsCard portal={PORTAL} bookingPolicy={{ ...BP, clinic: { ...CLINIC, deposit: null } }} />);
    expect(text(general)).not.toContain(COPY.feeViaMp);
    expect(text(general)).not.toContain("Seña propia");
  });

  it("[AUS-U3-R4] copy: voseo, sin «→», sin diagnóstico; apagar vale también para los turnos ya dados", () => {
    const html = wrap(<PortalSettingsCard portal={PORTAL} bookingPolicy={{ ...BP, clinic: { ...CLINIC, feeRule: CLINIC_RULE } }} />);
    const t = text(html);
    expect(t).toContain(COPY.feeClinicNote);
    expect(t).not.toContain("→");
    expect(t).not.toMatch(/diagn[oó]stico/i);
    expect(html).toMatch(/data-fee-active="on"/);
  });
});
