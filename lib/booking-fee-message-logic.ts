/**
 * BC3 · AUS-MAIL (W1) · Textos armados del cargo por ausencia y del aviso de cancelación tardía (C-AUS4, C-AUS8).
 *
 * Puro y client-safe (sin `server-only`, sin red, sin env, sin Prisma): lo usan el server (concepto del link de MP,
 * mail, campana) y la UI del portal / link de gestión (el WhatsApp de «tarde sin penalidad»). Un solo lugar para que
 * Cobros, el portal, el mail y el link digan exactamente lo mismo.
 *
 * **Sin PHI (C-AUS8).** Las firmas reciben SOLO el horario del turno (y el contacto PÚBLICO del consultorio): ni
 * servicio, ni profesional, ni diagnóstico, ni el nombre del paciente. Así un cambio futuro no puede colarlos por
 * descuido (mismo criterio que `paymentLinkEmail`). El concepto viaja a Mercado Pago y a los listados de Cobros; el
 * mensaje de WhatsApp lo lee cualquiera con acceso al chat del consultorio.
 *
 * Fechas en hora de Argentina con `lib/datetime-ar.ts` (correcto en un host UTC: un turno de las 23:30 AR ya es el día
 * siguiente en UTC).
 */
import { toARDateKey, toARDow, toARMinutes } from "@/lib/datetime-ar";
import { toArMobileE164 } from "@/lib/phone-e164";
import { formatArPhone } from "@/lib/phone-format";

const DOW_SHORT = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"] as const;

/** Horario del turno en hora AR: `{ day: "lun 9/11", time: "10:30" }`. `null` si la fecha no se puede leer. */
export function bookingFeeWhenAR(scheduledFor: Date | string): { day: string; time: string } | null {
  const d = typeof scheduledFor === "string" ? new Date(scheduledFor) : scheduledFor;
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) return null;
  const [, month, dayOfMonth] = toARDateKey(d).split("-").map(Number);
  const m = toARMinutes(d);
  const time = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  return { day: `${DOW_SHORT[toARDow(d)]} ${dayOfMonth}/${month}`, time };
}

/** Concepto cuando la fecha no se puede leer (no debería pasar: `scheduledFor` es NOT NULL). ≥ 3 caracteres. */
export const BOOKING_FEE_CONCEPT_FALLBACK = "Cargo por ausencia de un turno";

/**
 * Concepto del cargo (C-AUS8, literal): «Cargo por ausencia del turno del lun 10/11 10:30». Va al `OnlineCharge.concept`
 * del link (CHECK 3..120: mide ~50), a Cobros, al estado de cuenta del portal y al mail. Mismo texto para NO_SHOW y
 * LATE_CANCEL: el contrato no los distingue y el tipo se ve en la sección del cargo, con sesión.
 */
export function bookingFeeConcept(scheduledFor: Date | string): string {
  const w = bookingFeeWhenAR(scheduledFor);
  return w ? `Cargo por ausencia del turno del ${w.day} ${w.time}` : BOOKING_FEE_CONCEPT_FALLBACK;
}

/** Mensaje cuando la fecha no se puede leer: genérico, sin datos (como `BOOKING_CONTACT_MESSAGE`). */
export const LATE_CANCEL_MESSAGE_FALLBACK = "Hola, necesito cancelar mi turno.";

/**
 * Mensaje precargado del chat para cancelar dentro del plazo sin penalidad (C-AUS4, literal): «Hola, necesito cancelar
 * mi turno del lun 10/11 a las 10:30». Sin servicio ni profesional ni el nombre del paciente (el consultorio lo
 * reconoce por el número desde el que le escriben).
 */
export function lateCancelWhatsAppMessage(scheduledFor: Date | string): string {
  const w = bookingFeeWhenAR(scheduledFor);
  return w ? `Hola, necesito cancelar mi turno del ${w.day} a las ${w.time}` : LATE_CANCEL_MESSAGE_FALLBACK;
}

/**
 * `https://wa.me/<dígitos>?text=<mensaje>` al WhatsApp del consultorio, solo con un celular argentino válido
 * (`toArMobileE164`: un fijo cargado como WhatsApp no abre un chat). `null` = no se ofrece el link (la UI muestra el
 * teléfono). Nunca un `wa.me` sin destinatario: el paciente tiene que escribirle a SU consultorio.
 */
export function lateCancelWhatsAppHref(clinicWhatsapp: string | null | undefined, scheduledFor: Date | string): string | null {
  const e164 = toArMobileE164(clinicWhatsapp ?? null);
  if (!e164) return null;
  return `https://wa.me/${e164.slice(1)}?text=${encodeURIComponent(lateCancelWhatsAppMessage(scheduledFor))}`;
}

/** `tel:` del teléfono público del consultorio (6 a 15 dígitos, con el `+` inicial si lo tenía). `null` si no sirve. */
export function clinicPhoneHref(phone: string | null | undefined): string | null {
  const v = (phone ?? "").trim();
  const digits = v.replace(/\D/g, "");
  if (digits.length < 6 || digits.length > 15) return null;
  return `tel:${v.startsWith("+") ? "+" : ""}${digits}`;
}

/** Contacto público del consultorio (el de `ClinicContactAccess`): WhatsApp y teléfono tal como los cargó. */
// claim-ok: lib/clinic-site-settings-schemas.ts:13
export type LateCancelClinicContact = { whatsapp: string | null; phone: string | null };

/**
 * Modo `whatsapp` de C-AUS4 (tarde, sin pagado de antemano ni multa): sin botón de cancelar; el mensaje armado, el
 * número de WhatsApp clickeable y el teléfono. Devuelve DATOS (la UI pone el ícono y el copy alrededor):
 *  - `message`: el texto (también para «Copiar» si no hay WhatsApp);
 *  - `whatsappHref` / `whatsappLabel`: el `wa.me` con el mensaje y el número a mostrar, o null. CZ (ZG-2 (3)): el label va
 *    legible («+54 9 11 2222-3333», `formatArPhone`), no el E.164 pegado; el `wa.me` sigue con los dígitos;
 *  - `phoneHref` / `phoneLabel`: el `tel:` y el teléfono tal como lo cargó el consultorio, o null.
 * Con los dos en null, la UI muestra solo el mensaje y «Escribile al consultorio».
 */
export function lateCancelContact(
  contact: LateCancelClinicContact | null | undefined,
  scheduledFor: Date | string,
): {
  message: string;
  whatsappHref: string | null;
  whatsappLabel: string | null;
  phoneHref: string | null;
  phoneLabel: string | null;
} {
  const message = lateCancelWhatsAppMessage(scheduledFor);
  // claim-ok: lib/clinic-site-settings-schemas.ts:13
  const e164 = toArMobileE164(contact?.whatsapp ?? null);
  const phoneHref = clinicPhoneHref(contact?.phone ?? null);
  return {
    message,
    whatsappHref: e164 ? `https://wa.me/${e164.slice(1)}?text=${encodeURIComponent(message)}` : null,
    whatsappLabel: e164 ? formatArPhone(e164) : null,
    phoneHref,
    phoneLabel: phoneHref ? (contact?.phone ?? "").trim() : null,
  };
}
