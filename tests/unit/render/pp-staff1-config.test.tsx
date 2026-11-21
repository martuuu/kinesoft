import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";

/**
 * [PP-STAFF1] Configuración del portal del paciente (plan §33: R10/E9, G2, C-PP-M5). Render real
 * (`renderToStaticMarkup`, no hay jsdom): la tarjeta «Portal del paciente» de General (presets, qué ve el paciente,
 * aviso de R10), «Cobro de planes» en «Cobros online» (tres opciones, recomendación de la cuenta del consultorio) y el
 * aviso descartable de Inicio. Se mockean solo las server actions (red) y `next/navigation`.
 */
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
vi.mock("@/lib/portal-settings", () => ({
  savePortalSettings: async () => ({ ok: true, data: undefined }),
  savePlanPaymentMode: async () => ({ ok: true, data: { created: false } }),
}));
vi.mock("@/lib/notifications", () => ({ dismissReminder: async () => ({ ok: true, data: undefined }) }));
vi.mock("@/lib/preferences", () => ({ updateUserPreferences: async () => ({ ok: true, data: undefined }) }));
vi.mock("@/lib/booking-payment-policy", () => ({
  savePaymentPolicy: async () => ({ ok: true, data: { updatedAt: "2026-11-11T12:00:00.000Z" } }),
}));
vi.mock("@/lib/mp-connect-actions", () => ({
  startMpConnect: async () => ({ ok: true, data: { url: "https://auth.example/x" } }),
  disconnectMpAccount: async () => ({ ok: true, data: { cancelledLinks: 0 } }),
  setMpLinksDelegated: async () => ({ ok: true, data: undefined }),
  getMyMpAccount: async () => null,
}));
vi.mock("@/lib/two-factor", () => ({ getStepUpOptions: async () => ({ ok: false, error: "x" }) }));

import { GeneralPanel } from "@/components/configuracion/panels/general-panel";
import { PortalSettingsCard, PORTAL_SETTINGS_ANCHOR } from "@/components/configuracion/panels/portal-settings-card";
import { PlanPaymentModeCard } from "@/components/configuracion/panels/plan-payment-mode-card";
import { OnlinePaymentsPanel } from "@/components/configuracion/panels/online-payments-panel";
import { PortalWindowsNotice, PORTAL_WINDOWS_NOTICE_HREF } from "@/components/dashboard/portal-windows-notice";
import { TweaksProvider } from "@/components/layout/tweaks-context";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import type { TenantSettings } from "@/lib/tenant-settings";
import { DEFAULT_PAYMENT_POLICY } from "@/lib/booking-payment-policy-types";
import { MP_ACCOUNT_NONE, type OnlinePaymentsSettingsView } from "@/lib/mp-connect-types";
import { PLAN_PAYMENT_COPY } from "@/lib/portal-settings-logic";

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
const optionValues = (sel: string) => [...sel.matchAll(/<option[^>]*value="([^"]*)"/g)].map((m) => m[1]);
const checkedRadio = (h: string) =>
  [...h.matchAll(/<input[^>]*type="radio"[^>]*>/g)].map((m) => m[0]).find((i) => i.includes('checked=""'))?.match(/value="([^"]*)"/)?.[1];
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

const OFF = { cancelMinMinutes: null, rescheduleMinMinutes: null, dayReminderHour: null };

describe("[PP-STAFF1] General › «Portal del paciente»", () => {
  it("[PP-STAFF1-R1] R10: todo apagado → aviso «Configurá los plazos del portal» y los tres selects en «Apagado»", () => {
    const h = wrap(<PortalSettingsCard portal={OFF} />);
    const t = text(h);
    expect(h).toContain(`id="${PORTAL_SETTINGS_ANCHOR}"`);
    expect(h).toContain("data-portal-setup-notice");
    expect(t).toContain("Configurá los plazos del portal");
    const cancel = selectBy(h, "Cancelar un turno");
    expect(optionValues(cancel)).toEqual(["", "120", "720", "1440", "2880", "4320"]);
    expect(selectedValue(cancel)).toBe("");
    expect(optionValues(selectBy(h, "Cambiar día y horario"))).toEqual(["", "120", "720", "1440", "2880", "4320"]);
    const day = selectBy(h, "Aviso el día del turno");
    expect(optionValues(day)).toEqual(["", "7", "8", "9"]);
    expect(selectedValue(day)).toBe("");
    // Qué ve el paciente con el plazo apagado.
    expect(t).toContain("Escribile al consultorio");
    expect(t).toContain("WhatsApp");
    // Sin cambios: el botón dice «Sin cambios» (no guarda nada).
    expect(t).toContain("Sin cambios");
  });

  it("[PP-STAFF1-R2] con plazos: sin aviso de R10, lo guardado seleccionado y el copy de cada valor", () => {
    const h = wrap(<PortalSettingsCard portal={{ cancelMinMinutes: 1440, rescheduleMinMinutes: 720, dayReminderHour: 8 }} />);
    const t = text(h);
    expect(h).not.toContain("data-portal-setup-notice");
    expect(selectedValue(selectBy(h, "Cancelar un turno"))).toBe("1440");
    expect(selectedValue(selectBy(h, "Cambiar día y horario"))).toBe("720");
    expect(selectedValue(selectBy(h, "Aviso el día del turno"))).toBe("8");
    expect(t).toContain("Hasta 24 horas antes del turno");
    expect(t).toContain("Hasta 12 horas antes del turno");
    expect(t).toContain("A las 08:00 del día del turno");
  });

  it("[PP-STAFF1-R3] con UN plazo prendido ya no se pide configurar (apagar el otro es una decisión)", () => {
    const h = wrap(<PortalSettingsCard portal={{ ...OFF, rescheduleMinMinutes: 120 }} />);
    expect(h).not.toContain("data-portal-setup-notice");
  });

  it("[PP-STAFF1-R4] la tarjeta va en General solo con `tenant.sensitive` y los datos del loader", () => {
    expect(wrap(<GeneralPanel tenant={TENANT} admin sensitive portal={OFF} />)).toContain("data-portal-settings-card");
    expect(wrap(<GeneralPanel tenant={TENANT} admin sensitive={false} portal={OFF} />)).not.toContain(
      "data-portal-settings-card"
    );
    expect(wrap(<GeneralPanel tenant={TENANT} admin sensitive />)).not.toContain("data-portal-settings-card");
  });

  it("[PP-STAFF1-R5] sin colores literales en las tarjetas nuevas (tokens del design system)", async () => {
    const { readFileSync } = await import("node:fs");
    for (const f of [
      "components/configuracion/panels/portal-settings-card.tsx",
      "components/configuracion/panels/plan-payment-mode-card.tsx",
      "components/dashboard/portal-windows-notice.tsx",
    ]) {
      const src = readFileSync(f, "utf8");
      expect(src, f).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
    }
  });
});

function settings(over: Partial<OnlinePaymentsSettingsView> = {}): OnlinePaymentsSettingsView {
  return {
    policy: { ...DEFAULT_PAYMENT_POLICY },
    policyUpdatedAt: null,
    planPaymentMode: "PER_BOOKING",
    connectMode: "fake",
    publicBookingEnabled: true,
    clinicAccount: MP_ACCOUNT_NONE,
    canManageClinicAccount: true,
    practitioners: [
      { practitionerId: "p1", name: "Ana Pérez", status: "ACTIVE", linksDelegated: true },
      { practitionerId: "p2", name: "Bruno Díaz", status: "NONE", linksDelegated: false },
    ],
    withoutMpCount: 1,
    particularCopagoCents: 1_500_000,
    ...over,
  };
}

describe("[PP-STAFF1] Cobros online › «Cobro de planes»", () => {
  it("[PP-STAFF1-R6] tres opciones con su explicación; marcada la guardada (default «Por turno»)", () => {
    const h = wrap(<PlanPaymentModeCard mode="PER_BOOKING" practitionerCount={1} usesClinicAccount={false} readOnly={false} />);
    const t = text(h);
    expect(t).toContain("Cobro de planes");
    for (const l of ["Por turno", "Total del plan", "Las dos"]) expect(t).toContain(l);
    expect(t).toContain("«Pagar el plan»");
    expect(checkedRadio(h)).toBe("PER_BOOKING");
    expect(checkedRadio(h)).not.toBe("TOTAL");
    expect(h).not.toContain("data-plan-clinic-tip");
  });

  it("[PP-STAFF1-R7] varios profesionales sin la cuenta del consultorio → recomendación; con ella, no", () => {
    const tip = wrap(<PlanPaymentModeCard mode="BOTH" practitionerCount={2} usesClinicAccount={false} readOnly={false} />);
    expect(tip).toContain("data-plan-clinic-tip");
    expect(text(tip)).toContain(PLAN_PAYMENT_COPY.clinicAccountTip);
    expect(checkedRadio(tip)).toBe("BOTH");
    expect(wrap(<PlanPaymentModeCard mode="BOTH" practitionerCount={2} usesClinicAccount readOnly={false} />)).not.toContain(
      "data-plan-clinic-tip"
    );
  });

  it("[PP-STAFF1-R8] soporte la ve deshabilitada; el panel de «Cobros online» la monta con el modo de la vista", () => {
    const ro = wrap(<PlanPaymentModeCard mode="TOTAL" practitionerCount={1} usesClinicAccount={false} readOnly />);
    expect(ro).toMatch(/<input[^>]*disabled=""/);
    const h = wrap(<OnlinePaymentsPanel settings={settings({ planPaymentMode: "TOTAL" })} previewServicePriceCents={2_000_000} mpReturn={null} />);
    expect(h).toContain("data-plan-payment-card");
    expect(checkedRadio(h)).toBe("TOTAL");
    // Dos profesionales y sin la cuenta del consultorio conectada: va la recomendación.
    expect(h).toContain("data-plan-clinic-tip");
    // Vista vieja sin el campo (fixture previo a M28): «Por turno».
    const old = wrap(<OnlinePaymentsPanel settings={settings({ planPaymentMode: undefined })} previewServicePriceCents={null} mpReturn={null} />);
    expect(checkedRadio(old)).toBe("PER_BOOKING");
  });
});

describe("[PP-STAFF1] Inicio › aviso de R10", () => {
  it("[PP-STAFF1-R9] el aviso lleva a la tarjeta de Configuración y se puede descartar", () => {
    const h = wrap(<PortalWindowsNotice />);
    const t = text(h);
    expect(t).toContain("Configurá los plazos del portal");
    // GA SET-2X (§2.4, hogar `plazos`): el aviso lleva a los plazos de «Cancelaciones, seña y ausencias»; el link viejo
    // (`general#portal-paciente`) queda como alias del cliente (Anexo B).
    expect(PORTAL_WINDOWS_NOTICE_HREF).toBe("/configuracion?tab=politica#plazos");
    expect(h).toContain(`href="${PORTAL_WINDOWS_NOTICE_HREF}"`);
    expect(t).toContain("Ahora no");
  });
});
