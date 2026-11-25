/**
 * [PP-UI-CLI] Links de contacto del detalle del turno (E4 / D-PP-4) y «Cómo llegar». Aparte de `clinic-format.ts`
 * porque arrastra `lib/phone.ts`: lo usan solo las pages (server), no las islas de cliente.
 */
import { toWhatsAppE164, waMeHref } from "@/lib/phone";
import type { ClinicContactAccess } from "@/lib/portal-self-service-types";

/** Mensaje precargado del chat: genérico, sin datos del paciente ni del turno (C-PP6). */
export const BOOKING_CONTACT_MESSAGE = "Hola, te escribo por un turno.";

/**
 * Accesos directos al consultorio (E4 / D-PP-4) desde el detalle del turno: `wa.me` solo con un número apto para
 * WhatsApp (`toWhatsAppE164`; un fijo cargado como WhatsApp no abre un chat; GA WA2 TEL-U-SHOW: un extranjero con `+`
 * sí, D-TEL-3) y `tel:` con al menos 6 dígitos. null = no se ofrece ese canal.
 */
export function clinicContactHrefs(c: ClinicContactAccess | null | undefined): { whatsapp: string | null; phone: string | null } {
  if (!c) return { whatsapp: null, phone: null };
  const e164 = toWhatsAppE164(c.whatsapp ?? null);
  const digits = (c.phone ?? "").trim().replace(/[^\d+]/g, "");
  return {
    whatsapp: e164 ? waMeHref(e164, BOOKING_CONTACT_MESSAGE) : null,
    phone: digits.replace(/\D/g, "").length >= 6 ? `tel:${digits}` : null,
  };
}

/** «Cómo llegar»: búsqueda de Google Maps con la dirección PÚBLICA de la sede (no es dato del paciente). */
export function directionsHref(address: string | null | undefined): string | null {
  const a = address?.trim();
  return a ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(a)}` : null;
}
