/**
 * GA · WA2-K2 (C-WA2-1, D-WA2-1) · Quién le escribe al paciente: la cuenta de WhatsApp del consultorio o la del
 * profesional del turno.
 *
 * Desde M42c un consultorio puede tener su número (`practitionerId` NULL) y cada profesional el suyo. La regla es una
 * sola y la comparten el hook de turnos, el cron de las 18:00, la predicción de las 08:00 y la UI:
 *   1. la cuenta del consultorio, si está ACTIVE en el modo vigente;
 *   2. si no, la del profesional del turno, si está ACTIVE en el modo vigente y su membresía sigue viva;
 *   3. si no, ninguna (`no_account`).
 * Un consultorio en SETUP o REAUTH_REQUIRED cae al profesional: el paciente no se queda sin aviso porque el Titular
 * está reconectando.
 *
 * **Sin segunda caída.** Elegida la cuenta, deciden SUS llaves (`autoBookingNotice`, `autoReminder`) y SUS plantillas.
 * Si el consultorio está ACTIVE con el recordatorio apagado, no sale el recordatorio por el número del profesional:
 * apagarlo es una decisión del consultorio, y caer al siguiente la desobedecería (y mandaría desde un número que el
 * paciente no espera). Por eso la función no mira las llaves: solo estado, modo y membresía.
 *
 * Puro, sin I/O ni `server-only`: el caller le pasa las cuentas ya leídas (cache `getLiveAccountsCached`, 0 sentencias
 * en caliente).
 */
import type { WaAccountMode, WaAccountStatus, WaMode } from "@/lib/whatsapp/types";

export type WaSenderCandidate = {
  id: string;
  status: WaAccountStatus;
  mode: WaAccountMode;
  connectedAt: string;
  autoBookingNotice: boolean;
  autoReminder: boolean;
  autoReplyText: boolean;
  /**
   * Solo para la cuenta de un profesional: su membresía no tiene `disabledAt`. Falla cerrada: una cuenta de
   * profesional sin este dato en `true` NO se elige (un loader que se olvidó de leerlo calla, no le escribe a nadie en
   * nombre de alguien que ya no está en el consultorio). En la del consultorio se ignora.
   */
  practitionerActive?: boolean;
};

export type WaSenderScope = "clinic" | "practitioner";

export type WaSender<T extends WaSenderCandidate = WaSenderCandidate> = { account: T; scope: WaSenderScope };

const live = (c: WaSenderCandidate | null, mode: WaMode): boolean =>
  c !== null && mode !== "off" && c.status === "ACTIVE" && c.mode === mode;

/**
 * C-WA2-1. Genérica sobre la fila del caller (`LiveWaAccount` u otra que extienda `WaSenderCandidate`) para que la
 * cuenta elegida vuelva con todos sus campos; con el tipo base es exactamente la firma del contrato.
 */
export function resolveWaSender<T extends WaSenderCandidate = WaSenderCandidate>(i: {
  mode: WaMode;
  clinic: T | null;
  practitioner: T | null;
}): WaSender<T> | null {
  if (i.clinic && live(i.clinic, i.mode)) return { account: i.clinic, scope: "clinic" };
  if (i.practitioner && live(i.practitioner, i.mode) && i.practitioner.practitionerActive === true) {
    return { account: i.practitioner, scope: "practitioner" };
  }
  return null;
}
