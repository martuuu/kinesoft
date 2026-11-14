import { describe, it, expect } from "vitest";
import {
  DAY_REMINDER_PRESET_HOURS,
  PLAN_PAYMENT_COPY,
  PLAN_PAYMENT_MODE_COPY,
  PORTAL_SETTINGS_COPY,
  PORTAL_WINDOW_PRESET_HOURS,
  PORTAL_WINDOWS_NOTICE_HOURS,
  PlanPaymentModeSchema,
  PortalSettingsSchema,
  cancelHint,
  dayReminderHint,
  dayReminderOptions,
  portalSettingsDraft,
  portalSettingsInput,
  portalWindowsNeedSetup,
  recommendClinicAccount,
  rescheduleHint,
  samePortalSettings,
  windowOptions,
} from "@/lib/portal-settings-logic";
import { PORTAL_WINDOW_MAX_MINUTES } from "@/lib/portal-self-service-logic";

/**
 * [PP-STAFF1] Configuración del portal del paciente, lógica pura (plan §33: R10/E9, G2, C-PP-M5). Lo que la tarjeta
 * ofrece y lo que la action valida salen de acá: si el schema se aparta de los CHECK de M27/M28, el panel ofrecería
 * valores que la base rechaza (23514 → «No pudimos guardar» sin decir por qué).
 */
const OFF = { cancelMinMinutes: null, rescheduleMinMinutes: null, dayReminderHour: null };

describe("[PP-STAFF1] schema = CHECK de M27 / M28", () => {
  it("[PP-STAFF1-1] plazos 0..20160 (NULL = apagado) y hora 6..11 (NULL = apagado)", () => {
    expect(PORTAL_WINDOW_MAX_MINUTES).toBe(20_160);
    for (const ok of [
      OFF,
      { cancelMinMinutes: 0, rescheduleMinMinutes: 20_160, dayReminderHour: 6 },
      { cancelMinMinutes: 1440, rescheduleMinMinutes: 720, dayReminderHour: 11 },
    ]) {
      expect(PortalSettingsSchema.safeParse(ok).success, JSON.stringify(ok)).toBe(true);
    }
    for (const bad of [
      { ...OFF, cancelMinMinutes: -1 },
      { ...OFF, cancelMinMinutes: 20_161 },
      { ...OFF, rescheduleMinMinutes: 12.5 },
      { ...OFF, dayReminderHour: 5 },
      { ...OFF, dayReminderHour: 12 },
      { ...OFF, dayReminderHour: "8" },
      { cancelMinMinutes: null, rescheduleMinMinutes: null }, // falta un campo: el form viaja entero
      { ...OFF, extra: 1 }, // .strict()
    ]) {
      expect(PortalSettingsSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("[PP-STAFF1-2] planPaymentMode: solo PER_BOOKING | TOTAL | BOTH (el CHECK rechaza minúsculas y vacío)", () => {
    for (const ok of ["PER_BOOKING", "TOTAL", "BOTH"]) expect(PlanPaymentModeSchema.safeParse(ok).success).toBe(true);
    for (const bad of ["per_booking", "", "ALL", null]) expect(PlanPaymentModeSchema.safeParse(bad).success).toBe(false);
  });
});

describe("[PP-STAFF1] opciones de los selects", () => {
  it("[PP-STAFF1-3] plazos: «Apagado» + 2/12/24/48/72 h en minutos, todos válidos para el schema", () => {
    expect([...PORTAL_WINDOW_PRESET_HOURS]).toEqual([2, 12, 24, 48, 72]);
    const opts = windowOptions(null);
    expect(opts.map((o) => o.value)).toEqual(["", "120", "720", "1440", "2880", "4320"]);
    expect(opts[0].label).toBe("Apagado");
    expect(opts[3].label).toBe("24 horas antes");
    for (const o of opts.slice(1)) {
      expect(PortalSettingsSchema.safeParse({ ...OFF, cancelMinMinutes: Number(o.value) }).success).toBe(true);
    }
  });

  it("[PP-STAFF1-4] un valor guardado fuera de los presets (carga a mano) se conserva como opción, en orden", () => {
    expect(windowOptions(360).map((o) => o.value)).toEqual(["", "120", "360", "720", "1440", "2880", "4320"]);
    expect(windowOptions(90).find((o) => o.value === "90")?.label).toBe("90 minutos antes");
    expect(windowOptions(0).find((o) => o.value === "0")?.label).toBe("Sin anticipación");
    expect(windowOptions(1440).map((o) => o.value)).toEqual(["", "120", "720", "1440", "2880", "4320"]);
  });

  it("[PP-STAFF1-5] aviso del mismo día: «Apagado» + 7/8/9 h; 6, 10 u 11 guardados se conservan", () => {
    expect([...DAY_REMINDER_PRESET_HOURS]).toEqual([7, 8, 9]);
    expect(dayReminderOptions(null).map((o) => o.value)).toEqual(["", "7", "8", "9"]);
    expect(dayReminderOptions(8)[2].label).toBe("A las 08:00");
    expect(dayReminderOptions(11).map((o) => o.value)).toEqual(["", "7", "8", "9", "11"]);
  });

  it("[PP-STAFF1-6] borrador ↔ input: ida y vuelta sin cambios, «Apagado» = NULL", () => {
    for (const v of [OFF, { cancelMinMinutes: 1440, rescheduleMinMinutes: 720, dayReminderHour: 8 }]) {
      expect(portalSettingsInput(portalSettingsDraft(v))).toEqual(v);
      expect(samePortalSettings(portalSettingsInput(portalSettingsDraft(v)), v)).toBe(true);
    }
    expect(portalSettingsInput({ cancel: "2880", reschedule: "", dayHour: "9" })).toEqual({
      cancelMinMinutes: 2880,
      rescheduleMinMinutes: null,
      dayReminderHour: 9,
    });
  });
});

describe("[PP-STAFF1] R10 y copy", () => {
  it("[PP-STAFF1-7] el aviso «Configurá los plazos del portal» va solo con los DOS plazos apagados", () => {
    expect(portalWindowsNeedSetup(OFF)).toBe(true);
    expect(portalWindowsNeedSetup({ cancelMinMinutes: 1440, rescheduleMinMinutes: null })).toBe(false);
    expect(portalWindowsNeedSetup({ cancelMinMinutes: null, rescheduleMinMinutes: 0 })).toBe(false);
    expect(PORTAL_SETTINGS_COPY.setupTitle).toBe("Configurá los plazos del portal");
    // El descarte de Inicio dura lo que acepta `dismissReminder` (1..720 h).
    expect(PORTAL_WINDOWS_NOTICE_HOURS).toBeLessThanOrEqual(720);
  });

  it("[PP-STAFF1-8] qué ve el paciente: apagado = «Escribile al consultorio» con WhatsApp; prendido = hasta cuándo", () => {
    expect(cancelHint(null)).toContain("Escribile al consultorio");
    expect(cancelHint(null)).toContain("WhatsApp");
    expect(rescheduleHint(null)).toContain("Escribile al consultorio");
    expect(cancelHint(1440)).toContain("Hasta 24 horas antes del turno");
    expect(cancelHint(1440)).toContain("reintegro");
    // ZB-1 (BC3, C-AUS4): fuera de plazo, «Cancelar igual» con seña o cargo, o WhatsApp; «Avisar» ya no es la salida general.
    expect(cancelHint(1440)).toContain("«Cancelar igual»");
    expect(cancelHint(1440)).toContain("«Escribile al consultorio»");
    expect(cancelHint(1440)).not.toContain("«Avisar que no puedo ir»");
    expect(cancelHint(0)).toContain("Hasta la hora del turno");
    expect(rescheduleHint(720)).toContain("Hasta 12 horas antes del turno");
    expect(rescheduleHint(720)).toContain("2 veces");
    expect(dayReminderHint(null)).toMatch(/^Apagado/);
    expect(dayReminderHint(7)).toContain("A las 07:00 del día del turno");
    // Vocabulario del brief: nunca «reembolso».
    const all = [cancelHint(null), cancelHint(1440), rescheduleHint(120), dayReminderHint(8)].join(" ");
    expect(all).not.toMatch(/reembolso/i);
  });

  it("[PP-STAFF1-9] cobro de planes: tres opciones con copy y la recomendación de la cuenta del consultorio", () => {
    expect(Object.keys(PLAN_PAYMENT_MODE_COPY)).toEqual(["PER_BOOKING", "TOTAL", "BOTH"]);
    expect(PLAN_PAYMENT_MODE_COPY.PER_BOOKING.label).toBe("Por turno");
    expect(PLAN_PAYMENT_MODE_COPY.TOTAL.label).toBe("Total del plan");
    expect(PLAN_PAYMENT_MODE_COPY.BOTH.label).toBe("Las dos");
    expect(PLAN_PAYMENT_MODE_COPY.TOTAL.hint).toContain("«Pagar el plan»");
    expect(PLAN_PAYMENT_COPY.clinicAccountTip).toContain("cuenta del consultorio");
    expect(recommendClinicAccount({ practitionerCount: 2, usesClinicAccount: false })).toBe(true);
    expect(recommendClinicAccount({ practitionerCount: 2, usesClinicAccount: true })).toBe(false);
    expect(recommendClinicAccount({ practitionerCount: 1, usesClinicAccount: false })).toBe(false);
  });
});
