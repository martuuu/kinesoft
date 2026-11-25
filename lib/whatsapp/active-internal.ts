import "server-only";
import { whatsappMode, type WhatsappMode } from "@/lib/env";
import { getLiveAccountsCached, type LiveWaAccount, type LiveWaAccounts } from "@/lib/whatsapp/account-internal";
import { resolveWaSender, type WaSender } from "@/lib/whatsapp/sender";
import { logger } from "@/lib/logger";

/**
 * ZF2 (T6+T7 cierre; hallazgo de ZB + handoff de WA-U3) · La regla «el consultorio tiene WhatsApp activo», en UN lugar.
 * Antes estaba triplicada (`turneroWhatsAppActive` en public-booking-internal, `agendaWhatsAppFor` en agenda-page-loader,
 * `tenantWhatsAppActive` en whatsapp-patient-ui-internal), cada copia con su comentario «misma regla que las otras». ZB
 * encontró que el turnero prometía «te avisamos por WhatsApp» con los DOS avisos automáticos apagados: la regla común
 * no alcanzaba para esa superficie, y por eso las variantes son explícitas:
 *
 *   - `"channel"` (panel / compartir): modo ≠ off, cuenta ACTIVE y en el MISMO modo que el env (una cuenta `fake` con
 *     `WHATSAPP_MODE=sandbox` no manda: el outbox re-chequea, C-WA7). Lo usan la agenda (sección WhatsApp del drawer:
 *     el recordatorio a mano no depende del switch automático), las pantallas del paciente (casilla de consentimiento,
 *     compartir ficha) y el portal (dar el consentimiento: vale para documentos y avisos manuales).
 *   - `"notices"` (avisos automáticos): lo de `channel` Y al menos uno de `autoBookingNotice` / `autoReminder`. Es lo
 *     que promete el turnero («Quiero recibir avisos de este turno»): con los dos apagados no sale ningún aviso solo.
 *
 * GA WA2 (W2a, WA2-ACT; C-WA2-1, D-WA2-1): desde M42c el consultorio puede tener su número y cada profesional el suyo.
 * La pregunta ya no es «¿la cuenta del tenant está viva?» sino «¿hay un remitente?», y la respuesta sale de la MISMA
 * regla que usa el envío (`resolveWaSender`), así una pantalla nunca promete un aviso que el hook no va a mandar:
 *   - `whatsAppActiveFor(tenantId, practitionerId, purpose)`: el remitente de un turno de ESE profesional (consultorio
 *     vivo → él decide solo, con SUS llaves; si no, el número del profesional). Lo usan el turnero de un profesional y
 *     todo lo que ya sabe de quién es el turno.
 *   - `tenantWhatsAppActiveFor(tenantId, purpose)`: el consultorio en general (alta de paciente, portal, agenda): con el
 *     número del consultorio vivo decide él (sin segunda caída: con sus avisos apagados, `notices` es false aunque un
 *     profesional tenga los suyos prendidos, porque todos los turnos salen por el del consultorio); si no, alcanza con
 *     que ALGUNA cuenta de profesional cumpla («alguna cuenta ACTIVE en el modo vigente», §B del diseño).
 *
 * Lectura: `getLiveAccountsCached` (tag `whatsappAccount(tenantId)`), en caliente 0 sentencias. Con `off` corta ANTES de
 * leer (regla de T6: el modo apagado no agrega queries). Si la lectura falla, false y log sin PHI: ninguna de estas
 * superficies depende de WhatsApp para funcionar.
 */

export type WaActivePurpose = "channel" | "notices";
export type WaActiveAccount = Pick<LiveWaAccount, "status" | "mode" | "autoBookingNotice" | "autoReminder">;

/** Regla pura (unit: tests/unit/wa-zf2-active.test.ts). */
export function isWhatsAppActive(a: WaActiveAccount | null | undefined, mode: WhatsappMode, purpose: WaActivePurpose): boolean {
  if (mode === "off" || !a) return false;
  if (a.status !== "ACTIVE" || a.mode !== mode) return false;
  return purpose === "channel" ? true : a.autoBookingNotice || a.autoReminder;
}

/** El remitente de un turno de `practitionerId` (null = sin profesional: solo el consultorio), sobre cuentas ya leídas. */
export function pickWaSender(accounts: LiveWaAccounts, practitionerId: string | null, mode: WhatsappMode): WaSender<LiveWaAccount> | null {
  return resolveWaSender<LiveWaAccount>({
    mode,
    clinic: accounts.clinic,
    practitioner: practitionerId ? accounts.byPractitioner[practitionerId] ?? null : null,
  });
}

/** Regla pura del consultorio en general (ver arriba): el del consultorio vivo decide solo; si no, alguna propia. */
export function anyWhatsAppActive(accounts: LiveWaAccounts, mode: WhatsappMode, purpose: WaActivePurpose): boolean {
  if (mode === "off") return false;
  if (isWhatsAppActive(accounts.clinic, mode, "channel")) return isWhatsAppActive(accounts.clinic, mode, purpose);
  return Object.values(accounts.byPractitioner).some((a) => a.practitionerActive && isWhatsAppActive(a, mode, purpose));
}

/**
 * La cuenta por la que sale un envío manual (recordatorio a mano, documento) de un turno o un registro de
 * `practitionerId`. Con `off`, null sin leer nada. NO atrapa el error de lectura: el caller de un envío decide.
 */
export async function liveSenderFor(
  tenantId: string,
  practitionerId: string | null,
  mode: WhatsappMode = whatsappMode()
): Promise<WaSender<LiveWaAccount> | null> {
  if (mode === "off") return null;
  return pickWaSender(await getLiveAccountsCached(tenantId), practitionerId, mode);
}

export async function tenantWhatsAppActiveFor(
  tenantId: string,
  purpose: WaActivePurpose,
  o: { mode?: WhatsappMode; logEvent: string }
): Promise<boolean> {
  const mode = o.mode ?? whatsappMode();
  if (mode === "off") return false;
  try {
    return anyWhatsAppActive(await getLiveAccountsCached(tenantId), mode, purpose);
  } catch (e) {
    logger.warn(o.logEvent, { tenantId, err: e instanceof Error ? e.message : String(e) });
    return false;
  }
}

/** GA WA2: ¿un turno de `practitionerId` tiene remitente que cumpla `purpose`? (turnero de un profesional, etc.). */
export async function whatsAppActiveFor(
  tenantId: string,
  practitionerId: string | null,
  purpose: WaActivePurpose,
  o: { mode?: WhatsappMode; logEvent?: string } = {}
): Promise<boolean> {
  const mode = o.mode ?? whatsappMode();
  if (mode === "off") return false;
  try {
    const sender = pickWaSender(await getLiveAccountsCached(tenantId), practitionerId, mode);
    return isWhatsAppActive(sender?.account ?? null, mode, purpose);
  } catch (e) {
    logger.warn(o.logEvent ?? "whatsapp.active_for_failed", { tenantId, err: e instanceof Error ? e.message : String(e) });
    return false;
  }
}
