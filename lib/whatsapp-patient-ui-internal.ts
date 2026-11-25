import "server-only";

/**
 * WA-U3 (T6, brief §26.5) · ¿El consultorio tiene el canal de WhatsApp? Flag `whatsappActive` de las pantallas del
 * paciente (alta, «Editar paciente», compartir ficha).
 *
 * Regla común de `lib/whatsapp/active-internal.ts` (ZF2), variante `channel`: modo ≠ off, cuenta ACTIVE y en el MISMO
 * modo que el env. No exige un aviso automático prendido: compartir una ficha y el consentimiento valen aunque el
 * consultorio haya apagado los avisos de turnos. Con `off`, 0 sentencias; si la lectura falla, false.
 *
 * GA WA2 (W2b, WA2-CONS; diseño §B «Consentimiento por defecto (B2)», D-WA2-10/11): `whatsAppPatientUiFlags` suma
 * `consentDefault`, lo que decide si la casilla de consentimiento arranca TILDADA (alta del staff, modal de turno con
 * paciente nuevo, portal; el turnero lo lee de su propia lectura del `Tenant`, ver `turneroWhatsAppFlags`).
 */
import { unstable_cache } from "next/cache";
import { prismaService } from "@/lib/db";
import { tags, ttl } from "@/lib/cache-tags";
import { whatsappMode, type WhatsappMode } from "@/lib/env";
import { logger } from "@/lib/logger";
import { tenantWhatsAppActiveFor, whatsAppActiveFor, type WaActivePurpose } from "@/lib/whatsapp/active-internal";

export async function tenantWhatsAppActive(tenantId: string, mode?: WhatsappMode): Promise<boolean> {
  return tenantWhatsAppActiveFor(tenantId, "channel", { mode, logEvent: "patients.whatsapp_account_failed" });
}

/** Lo que la UI del paciente necesita para la casilla de WhatsApp. */
export type WhatsAppPatientUiFlags = {
  /** Hay remitente activo (cuenta ACTIVE en el modo vigente): sin esto la casilla no se muestra. */
  active: boolean;
  /**
   * El consultorio prendió «Avisos por WhatsApp activados por defecto» (`Tenant.waConsentDefault`, D-WA2-10): la
   * casilla arranca tildada, con el texto a la vista, SOLO si el paciente nunca respondió (`waConsent` NULL; un
   * REVOKED nunca se pretilda) y NUNCA en «Editar paciente» (D-WA2-11: ahí solo la pista). Siempre false si
   * `active` es false: sin remitente no hay casilla que pretildar.
   */
  consentDefault: boolean;
};

const NONE: WhatsAppPatientUiFlags = { active: false, consentDefault: false };

/**
 * `Tenant.waConsentDefault`, cacheado bajo el MISMO tag que las cuentas (`whatsappAccount(tenantId)`): el único
 * escritor (`setWhatsAppConsentDefault`, `lib/whatsapp-actions.ts`) revalida ese tag después del commit, así que el
 * cache nunca muestra el valor viejo después de prenderlo o apagarlo desde Configuración (`[GA-WA2-CONS2]`). Un tag
 * propio habría pedido un segundo `revalidateTag` en la action, y olvidarlo dejaría pretildando hasta el TTL. TTL
 * corto como red, igual que las cuentas. Canal de servicio: es un booleano de configuración del consultorio, sin PHI,
 * y la lectura cacheada no puede depender del Actor (la clave es solo el tenant).
 */
async function consentDefaultCached(tenantId: string): Promise<boolean> {
  return unstable_cache(
    async (tid: string) =>
      (await prismaService.tenant.findFirst({ where: { id: tid }, select: { waConsentDefault: true } }))?.waConsentDefault === true,
    ["whatsapp:consent-default:v1"],
    { tags: [tags.whatsappAccount(tenantId)], revalidate: ttl.short }
  )(tenantId);
}

/**
 * Flags de la casilla de WhatsApp de las pantallas del paciente (contrato para W3: alta del staff, modal de turno,
 * portal).
 *
 *   - `practitionerId` AUSENTE (`undefined`): el consultorio en general (`tenantWhatsAppActiveFor`: con el número del
 *     consultorio vivo decide él; si no, alcanza con que alguna cuenta de profesional cumpla). Es lo del alta de un
 *     paciente sin turno.
 *   - `practitionerId` string (o null = turno sin profesional): el remitente de un turno de ESE profesional
 *     (`whatsAppActiveFor`, la misma regla que el envío, C-WA2-1): el modal de turno y el turnero de un profesional.
 *   - `purpose`: `channel` por defecto (consentimiento, documentos); `notices` donde se promete un aviso automático
 *     (turnero).
 *
 * Con `off`, 0 sentencias. El default solo se lee si hay remitente (un consultorio sin WhatsApp no paga la lectura).
 * Si algo falla, todo false (la casilla destildada o ausente es el lado seguro) y log sin PHI.
 */
export async function whatsAppPatientUiFlags(
  tenantId: string,
  practitionerId?: string | null,
  o: { purpose?: WaActivePurpose; mode?: WhatsappMode } = {}
): Promise<WhatsAppPatientUiFlags> {
  const mode = o.mode ?? whatsappMode();
  if (mode === "off") return NONE;
  const purpose = o.purpose ?? "channel";
  const logEvent = "patients.whatsapp_flags_failed";
  const active =
    practitionerId === undefined
      ? await tenantWhatsAppActiveFor(tenantId, purpose, { mode, logEvent })
      : await whatsAppActiveFor(tenantId, practitionerId, purpose, { mode, logEvent });
  if (!active) return NONE;
  try {
    return { active: true, consentDefault: await consentDefaultCached(tenantId) };
  } catch (e) {
    logger.warn(logEvent, { tenantId, err: e instanceof Error ? e.message : String(e) });
    return { active: true, consentDefault: false };
  }
}

