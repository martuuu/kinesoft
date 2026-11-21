/**
 * GA SET-1D1 (C-SET9): «Portal del paciente» se parte en dos tarjetas en dos pestañas, con UN solo guardado en el
 * server. `savePortalSettings` no cambia: recibe siempre los tres valores juntos (`PortalSettingsSchema` es `.strict()`
 * y un campo ausente sería ambiguo entre «apagar» y «no tocar»). Cada tarjeta manda su BORRADOR de los campos que muestra
 * y lo GUARDADO (props) de los que no muestra, así guardar el aviso no toca los plazos y al revés.
 *
 *  - `plazos` («Cancelaciones, seña y ausencias»): cancelar y cambiar día y horario;
 *  - `aviso` («Turnero y portal»): el aviso el día del turno;
 *  - `cargos`: ningún campo de esta fila (cargo por ausencia, regla del plan y «Por profesional», cada uno con su
 *    propia action);
 *  - `cargo`, `plan-regla` y `por-profesional` (GA SET-2C, orden final de §2.2): el cargo por ausencia, la regla del
 *    plan y el resumen por profesional por separado, para que «Planes» junte sus dos piezas en una tarjeta. Tampoco
 *    tocan esta fila;
 *  - sin parte: los tres, como fue siempre.
 *
 * Lógica pura, sin React: la usan la tarjeta y el test de integración `[GA-SET-1D1-5]` (dos guardados seguidos desde
 * tarjetas distintas dejan los tres valores bien).
 */
import type { PortalSettingsDraft, PortalSettingsView } from "@/lib/portal-settings-logic";
import { portalSettingsInput, samePortalSettings } from "@/lib/portal-settings-logic";

export type PortalSettingsPart = "plazos" | "aviso" | "cargos" | "cargo" | "plan-regla" | "por-profesional";

export type PortalPartFields = { windows: boolean; dayReminder: boolean };

/** Qué campos de la fila edita cada parte. */
export function portalPartFields(part: PortalSettingsPart | undefined): PortalPartFields {
  if (part === "plazos") return { windows: true, dayReminder: false };
  if (part === "aviso") return { windows: false, dayReminder: true };
  if (part === "cargos" || part === "cargo" || part === "plan-regla" || part === "por-profesional") {
    return { windows: false, dayReminder: false };
  }
  return { windows: true, dayReminder: true };
}

/** Input de `savePortalSettings` para una parte: borrador de lo que muestra, lo guardado de lo que no. */
export function portalPartInput(
  part: PortalSettingsPart | undefined,
  draft: PortalSettingsDraft,
  saved: PortalSettingsView
): PortalSettingsView {
  const fields = portalPartFields(part);
  const next = portalSettingsInput(draft);
  return {
    cancelMinMinutes: fields.windows ? next.cancelMinMinutes : saved.cancelMinMinutes,
    rescheduleMinMinutes: fields.windows ? next.rescheduleMinMinutes : saved.rescheduleMinMinutes,
    dayReminderHour: fields.dayReminder ? next.dayReminderHour : saved.dayReminderHour,
  };
}

/** Dirty de una parte: solo cuentan sus campos (un borrador viejo del otro campo no prende el botón). */
export function portalPartDirty(
  part: PortalSettingsPart | undefined,
  draft: PortalSettingsDraft,
  saved: PortalSettingsView
): boolean {
  return !samePortalSettings(portalPartInput(part, draft, saved), saved);
}
