import "server-only";
import { cookies } from "next/headers";
import { logger } from "@/lib/logger";
import {
  BOOKING_MANAGE_COOKIE,
  bookingManageLinkPath,
  signBookingManageToken,
  verifyBookingManageCookie,
} from "@/lib/booking-manage-token";
import { loadPortalClinicContext } from "@/lib/portal-identity-internal";
import type { ClinicContactAccess } from "@/lib/portal-self-service-types";

/**
 * [PP-UI-RSC] Lo que la gestión del invitado necesita además del DTO de MGA (`getGuestBookingDetail`). Server-only; solo
 * LEE (C-PP4: nada de esto escribe, ni siquiera en un GET).
 */

function readCookie(): string | null {
  try {
    return cookies().get(BOOKING_MANAGE_COOKIE)?.value ?? null;
  } catch {
    return null;
  }
}

/** Marca y contacto del consultorio para la página «Este link ya no sirve». */
export type GuestExpiredClinic = {
  slug: string;
  name: string;
  palette: string | null;
  logoUrl: string | null;
  contact: ClinicContactAccess;
};

/**
 * «Este link ya no sirve» con el contacto del consultorio SOLO si se deriva sin revelar nada: de una cookie de gestión
 * firmada por nosotros PARA ESTE turno y sin vencer (firma + `expectedBookingId` + reloj, sin mirar el horario). Es el
 * caso del link que quedó viejo porque el turno se reprogramó (el canje no mira la base y deja la cookie; la page ve que
 * el horario ya no es el firmado): quien la tiene recibió el link de ese consultorio. Sin cookie, vencida, de otro turno
 * o con un id raro → null (página genérica, sin consultorio): un id de turno suelto en la URL no alcanza para saber de
 * qué consultorio es.
 */
export async function guestExpiredClinic(bookingId: string): Promise<GuestExpiredClinic | null> {
  const v = verifyBookingManageCookie(readCookie(), { expectedBookingId: bookingId });
  if (v.status !== "ok") return null;
  try {
    const ctx = await loadPortalClinicContext(v.claims.tenantId);
    if (!ctx) return null;
    return { slug: ctx.slug, name: ctx.name, palette: ctx.palette, logoUrl: ctx.logoUrl, contact: ctx.contact };
  } catch (err) {
    logger.warn("booking.manage.expired_clinic_failed", { bookingId, error: err instanceof Error ? err.name : "unknown" });
    return null;
  }
}

/**
 * «Guardá este link» (R7, R3): el link de gestión VIGENTE del turno, firmado sobre el horario actual. Se llama solo
 * después de que `getGuestBookingDetail` aceptó la cookie (firma, turno, vencimiento y horario contra la fila), así que
 * los `claims` de la cookie son los del turno tal como está. Hace falta re-firmarlo: después de «Cambiar día y horario»
 * el link del mail (o del resultado del turnero) queda viejo, y quien dejó solo el celular no recibe el mail con el
 * nuevo. Mismo vencimiento que cualquier link del turno (`x = min(s + 24 h, ahora + 90 d)`). null = no se pudo firmar
 * (la sección no se pinta).
 */
export function guestManageLink(bookingId: string, scheduledForIso: string): string | null {
  const v = verifyBookingManageCookie(readCookie(), { expectedBookingId: bookingId, currentScheduledFor: new Date(scheduledForIso) });
  if (v.status !== "ok") return null;
  try {
    const token = signBookingManageToken({
      bookingId,
      patientId: v.claims.patientId,
      tenantId: v.claims.tenantId,
      scheduledFor: new Date(scheduledForIso),
    });
    return bookingManageLinkPath(bookingId, token);
  } catch {
    return null;
  }
}
