/**
 * [PP-STAFF1] Configuración del portal del paciente, puro y client-safe (plan §33 §1b R10/G2, §5.3 C-PP-M5, §5.5 W3).
 *
 * Lo consumen la action (`lib/portal-settings.ts`, que valida con los MISMOS schemas antes de escribir) y las tarjetas de
 * Configuración (`components/configuracion/panels/portal-settings-card.tsx` y `plan-payment-mode-card.tsx`). Vive aparte
 * porque un archivo `"use server"` exporta solo funciones async, y para que la UI y el server midan con la misma vara:
 * si el panel ofreciera un valor que el server rechaza, el usuario vería «No pudimos guardar» sin saber por qué.
 *
 * Rangos = los CHECK de M27 (`Tenant_portalCancelMinMinutes_check`, `_portalRescheduleMinMinutes_check`: 0..20160;
 * `Tenant_patientDayReminderHour_check`: 6..11) y de M28 (`BookingPaymentPolicy_planPaymentMode_check`). Un input que
 * pasa acá no puede ser un 23514. NULL = apagado (R10: así arrancan todos al deploy).
 */
import { z } from "zod";
import { PORTAL_WINDOW_MAX_MINUTES } from "@/lib/portal-self-service-logic";
import { PLAN_PAYMENT_MODES, type PlanPaymentMode } from "@/lib/plan-payment-logic";
import { PORTAL_WINDOWS_NOTICE_COPY } from "@/lib/portal-windows-notice";

// ── Plazos del portal (cancelar / reprogramar) ──────────────────────────────────────────────────────────────────────

/** Presets de la UI, en horas (R10 / §5.5: 2, 12, 24, 48 y 72 h). La base guarda MINUTOS. */
export const PORTAL_WINDOW_PRESET_HOURS = [2, 12, 24, 48, 72] as const;

/** Presets del aviso del mismo día (G2: 7, 8 y 9 h AR). El CHECK admite 6..11 (lo que cubre el cron horario). */
export const DAY_REMINDER_PRESET_HOURS = [7, 8, 9] as const;
export const DAY_REMINDER_HOUR_MIN = 6;
export const DAY_REMINDER_HOUR_MAX = 11;

/** Lo que el panel lee y la action escribe (columnas crudas de `Tenant`, M27). */
export type PortalSettingsView = {
  cancelMinMinutes: number | null;
  rescheduleMinMinutes: number | null;
  dayReminderHour: number | null;
};

/**
 * Espejo de los CHECK de M27. `.strict()`: un campo de más es un cliente que no es el panel (y no se ignora en silencio).
 * Los tres viajan siempre (el form entero, como `setTenantAgendaRules`): un campo ausente sería ambiguo entre «apagar» y
 * «no tocar».
 */
export const PortalSettingsSchema = z
  .object({
    cancelMinMinutes: z.number().int().min(0).max(PORTAL_WINDOW_MAX_MINUTES).nullable(),
    rescheduleMinMinutes: z.number().int().min(0).max(PORTAL_WINDOW_MAX_MINUTES).nullable(),
    dayReminderHour: z.number().int().min(DAY_REMINDER_HOUR_MIN).max(DAY_REMINDER_HOUR_MAX).nullable(),
  })
  .strict();

export const PlanPaymentModeSchema = z.enum(PLAN_PAYMENT_MODES);

// R10 (E9): la condición del aviso, su clave y su copy viven en `lib/portal-windows-notice.ts` (sin zod: el aviso de
// Inicio los importa y no puede arrastrar este módulo al first load de /dashboard). Re-export: una sola fuente.
export {
  PORTAL_WINDOWS_NOTICE_HOURS,
  PORTAL_WINDOWS_NOTICE_KEY,
  portalWindowsNeedSetup,
} from "@/lib/portal-windows-notice";

// ── Opciones de los <select> (valor = string del <option>) ──────────────────────────────────────────────────────────

/** Valor del `<option>` de «Apagado» (NULL). */
export const OFF_OPTION = "";

export type SelectOption = { value: string; label: string };

function hoursLabel(h: number): string {
  return h === 1 ? "1 hora antes" : `${h} horas antes`;
}

/** Etiqueta de un plazo en minutos (los que no son horas enteras se muestran en minutos; vienen de una carga a mano). */
export function windowLabel(minutes: number): string {
  if (minutes === 0) return "Sin anticipación";
  if (minutes % 60 === 0) return hoursLabel(minutes / 60);
  return `${minutes} minutos antes`;
}

/**
 * «Apagado» + los presets. Si el valor guardado no es un preset (lo cargó Martin a mano en el deploy, o un preset viejo)
 * se suma como opción propia: si no, el `<select>` mostraría otro valor y guardar lo cambiaría sin que nadie lo eligiera.
 */
export function windowOptions(current: number | null): SelectOption[] {
  const presets = PORTAL_WINDOW_PRESET_HOURS.map((h) => h * 60);
  const values = current != null && !presets.includes(current) ? [...presets, current].sort((a, b) => a - b) : presets;
  return [{ value: OFF_OPTION, label: "Apagado" }, ...values.map((m) => ({ value: String(m), label: windowLabel(m) }))];
}

export function dayReminderLabel(hour: number): string {
  return `A las ${String(hour).padStart(2, "0")}:00`;
}

/** Igual que `windowOptions`: un valor válido fuera de los presets (6, 10 u 11) se conserva como opción. */
export function dayReminderOptions(current: number | null): SelectOption[] {
  const presets: number[] = [...DAY_REMINDER_PRESET_HOURS];
  const values = current != null && !presets.includes(current) ? [...presets, current].sort((a, b) => a - b) : presets;
  return [{ value: OFF_OPTION, label: "Apagado" }, ...values.map((h) => ({ value: String(h), label: dayReminderLabel(h) }))];
}

/** Borrador del form: los `<select>` trabajan con strings. */
export type PortalSettingsDraft = { cancel: string; reschedule: string; dayHour: string };

export function portalSettingsDraft(v: PortalSettingsView): PortalSettingsDraft {
  return {
    cancel: v.cancelMinMinutes == null ? OFF_OPTION : String(v.cancelMinMinutes),
    reschedule: v.rescheduleMinMinutes == null ? OFF_OPTION : String(v.rescheduleMinMinutes),
    dayHour: v.dayReminderHour == null ? OFF_OPTION : String(v.dayReminderHour),
  };
}

function optionToNumber(v: string): number | null {
  return v === OFF_OPTION ? null : Number(v);
}

/** Borrador → input de la action (sin validar: lo valida `PortalSettingsSchema` en los dos lados). */
export function portalSettingsInput(d: PortalSettingsDraft): PortalSettingsView {
  return {
    cancelMinMinutes: optionToNumber(d.cancel),
    rescheduleMinMinutes: optionToNumber(d.reschedule),
    dayReminderHour: optionToNumber(d.dayHour),
  };
}

export function samePortalSettings(a: PortalSettingsView, b: PortalSettingsView): boolean {
  return (
    a.cancelMinMinutes === b.cancelMinMinutes &&
    a.rescheduleMinMinutes === b.rescheduleMinMinutes &&
    a.dayReminderHour === b.dayReminderHour
  );
}

// ── Copy: qué ve el paciente en cada caso ───────────────────────────────────────────────────────────────────────────

export const PORTAL_SETTINGS_COPY = {
  title: "Portal del paciente",
  // ZB-1 (BC3, decisión 33): lo del consultorio; cada profesional puede tener sus plazos. GA SET-2C (§2.6, C-SET7): los
  // propios ya no se editan en «Por profesional» sino en la ficha de cada uno; ese resumen dice quién los tiene.
  intro:
    "Lo que tus pacientes pueden hacer solos desde el portal con sus turnos. Es lo del consultorio: un profesional puede tener sus propios plazos en su ficha, y en «Por profesional», más abajo, ves quién los tiene.",
  ...PORTAL_WINDOWS_NOTICE_COPY,
  cancelLabel: "Cancelar un turno",
  rescheduleLabel: "Cambiar día y horario",
  dayReminderLabel: "Aviso el día del turno",
  save: "Guardar portal",
  // Cancelar (C-PP-M2 / C-PP-M4 / R4).
  cancelOff:
    "Apagado: el portal no deja cancelar. Al paciente le mostramos «Escribile al consultorio» con el WhatsApp y el teléfono del consultorio.",
  cancelOn: (until: string) =>
    // ZB-1 (C-AUS4 / E14): fuera de plazo, «Cancelar igual» (con seña o cargo) o WhatsApp; «Avisar» queda para los de plan.
    `${until}, el paciente lo cancela solo desde el portal; si pagó online, el reintegro sale automático. Más cerca del turno, si hay seña o cargo por ausencia puede «Cancelar igual» (le mostramos antes lo que pierde); si no, le mostramos «Escribile al consultorio» con tu WhatsApp. Los turnos de un plan no los cancela el paciente: te avisa que no puede ir.`,
  // Reprogramar (C-PP-M3: máx. 2 cambios por turno).
  rescheduleOff:
    "Apagado: el portal no deja cambiar el horario. Al paciente le mostramos «Escribile al consultorio» con el WhatsApp y el teléfono del consultorio.",
  rescheduleOn: (until: string) =>
    `${until}, el paciente elige otro día y horario libre del mismo profesional y servicio, hasta 2 veces por turno.`,
  // Aviso del mismo día (G2).
  dayReminderOff: "Apagado: el día del turno no le mandamos ningún aviso extra.",
  dayReminderOn: (label: string) =>
    `${label} del día del turno, le recordamos el horario: por notificación si la activó en el portal y, si no, por mail. Cada paciente lo puede apagar en sus ajustes.`,
} as const;

/** «Hasta 24 horas antes del turno» / «Hasta la hora del turno» (plazo 0). */
export function untilPhrase(minutes: number): string {
  return minutes === 0 ? "Hasta la hora del turno" : `Hasta ${windowLabel(minutes)} del turno`;
}

export function cancelHint(minutes: number | null): string {
  return minutes == null ? PORTAL_SETTINGS_COPY.cancelOff : PORTAL_SETTINGS_COPY.cancelOn(untilPhrase(minutes));
}

export function rescheduleHint(minutes: number | null): string {
  return minutes == null ? PORTAL_SETTINGS_COPY.rescheduleOff : PORTAL_SETTINGS_COPY.rescheduleOn(untilPhrase(minutes));
}

export function dayReminderHint(hour: number | null): string {
  return hour == null ? PORTAL_SETTINGS_COPY.dayReminderOff : PORTAL_SETTINGS_COPY.dayReminderOn(dayReminderLabel(hour));
}

// ── Cobro de planes (C-PP-M5 «Configuración») ──────────────────────────────────────────────────────────────────────

export const PLAN_PAYMENT_MODE_COPY: Record<PlanPaymentMode, { label: string; hint: string }> = {
  PER_BOOKING: {
    label: "Por turno",
    hint: "En el portal, el paciente paga cada turno del plan por separado, con «Pagar» en el turno.",
  },
  TOTAL: {
    label: "Total del plan",
    hint: "En el portal, el paciente paga lo que falta del plan de una vez, con «Pagar el plan». Lo pagado cubre los turnos del plan en orden de fecha.",
  },
  BOTH: {
    label: "Las dos",
    hint: "El paciente elige: pagar turno por turno o lo que falta del plan de una vez.",
  },
};

export const PLAN_PAYMENT_COPY = {
  title: "Cobro de planes",
  intro:
    "Cómo pueden pagar los planes tus pacientes desde el portal. Cada plan puede tener su propia forma, al crearlo o editarlo. Desde el consultorio siempre podés mandar el link de pago del plan.",
  clinicAccountTip:
    "Tenés más de un profesional: un plan puede tener turnos con distintos profesionales y el pago del plan cubre los de cualquiera de ellos. Te recomendamos conectar la cuenta en Mercado Pago del consultorio y prender «Usar la cuenta del consultorio para los profesionales sin Mercado Pago» en la seña online, más arriba.",
  save: "Guardar cobro de planes",
} as const;

/**
 * Recomendación de C-PP-M5 (P5: la asignación del pago del plan cubre turnos de CUALQUIER profesional del plan). Se
 * muestra con más de un profesional que atiende y sin la cuenta del consultorio en uso: es una señal barata (0
 * sentencias; la lista ya viene en la vista de «Cobros online») de que puede haber planes de varios profesionales.
 */
export function recommendClinicAccount(input: { practitionerCount: number; usesClinicAccount: boolean }): boolean {
  return input.practitionerCount > 1 && !input.usesClinicAccount;
}
