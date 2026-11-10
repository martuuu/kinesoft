/**
 * [CF2 · T-SE] Mail «Nuevo turno online» al profesional del turno (plan §29, D-CF2-11; kind `booking_created_pro`).
 * Puro: datos → { subject, html, text }, sobre `compose` de `templates.ts` (mismo layout y marca que el resto).
 *
 * **Sin datos del paciente salvo «Juan P.».** El mail lo puede leer cualquiera con acceso al buzón y viaja por
 * proveedores de terceros: ni servicio (puede ser clínico: «rehabilitación de rodilla»), ni DNI, teléfono, mail o
 * notas. La firma NO los recibe, así un cambio futuro no los puede colar por descuido (mismo criterio que
 * `portalDocumentEmail` y `paymentLinkEmail`). Lo demás lo ve el profesional en la agenda, con su sesión.
 *
 * Quien lo manda (`lib/booking-pro-notify-internal.ts`) pasa `kind: "booking_created_pro"`, `entity: "Booking"` y
 * `fromName: tenantName`; `url` llega absoluta (la base de la app + `bookingAgendaUrl`).
 */
import type { RenderedEmail } from "@/lib/email/types";
import { compose, escapeHtml, plain, strong } from "@/lib/email/templates";
import { bookingWhenAR } from "@/lib/booking-pro-notify-logic";
import { PATH_HINTS, pathHintText, pathHintUrl } from "@/lib/path-hints";

/**
 * CF5-X (E5, UX §4): el pie nombraba «Configuración › Avisos» con flecha y sin link. Avisos no es el lugar del botón
 * (la agenda), así que va como botón secundario con su URL absoluta. La base sale del `url` del turno (ya absoluto:
 * la base de la app + `bookingAgendaUrl`), así la firma no cambia y quien manda el mail no tiene que pasar otra cosa.
 * `null` si el `url` no se puede leer (sin botón; el pie igual nombra el lugar).
 */
function avisosUrl(bookingUrl: string): string | null {
  try {
    const u = new URL(bookingUrl);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return pathHintUrl(PATH_HINTS.avisos, u.origin);
  } catch {
    return null;
  }
}

/** «45 min», «1 h», «1 h 30 min». `null` si la duración no sirve (0, negativa, NaN): mejor sin línea que «NaN min». */
function durationLabel(min: number): string | null {
  if (!Number.isFinite(min) || min <= 0) return null;
  const m = Math.round(min);
  const h = Math.floor(m / 60);
  const rest = m % 60;
  if (h === 0) return `${rest} min`;
  return rest === 0 ? `${h} h` : `${h} h ${rest} min`;
}

export function bookingCreatedProEmail(p: {
  tenantName: string;
  /** Ya armado con `patientShortName` («Juan P.»). */
  patientShort: string;
  scheduledFor: Date;
  durationMin: number;
  /** Sede del turno; `null` = consultorio sin sedes (sin la línea). */
  locationName: string | null;
  url: string;
}): RenderedEmail {
  const tenant = plain(p.tenantName);
  const patient = plain(p.patientShort) || "Paciente";
  const location = plain(p.locationName);
  const duration = durationLabel(p.durationMin);
  const { dayLabel, time } = bookingWhenAR(p.scheduledFor);

  const lead = tenant
    ? `${patient} sacó un turno con vos desde el turnero online de ${tenant}.`
    : `${patient} sacó un turno con vos desde el turnero online.`;
  const leadHtml = tenant
    ? `${strong(patient)} sacó un turno con vos desde el turnero online de ${escapeHtml(tenant)}.`
    : `${strong(patient)} sacó un turno con vos desde el turnero online.`;
  const when = `Día y hora: ${dayLabel}, ${time} (hora de Argentina).`;
  const whenHtml = `Día y hora: ${strong(`${dayLabel}, ${time}`)} (hora de Argentina).`;
  const details = [duration ? `Duración: ${duration}.` : null, location ? `Sede: ${location}.` : null].filter(
    (l): l is string => l !== null,
  );

  const alertsUrl = avisosUrl(p.url);

  return compose({
    subject: `Nuevo turno online: ${dayLabel} ${time}`,
    preheader: `${patient} · ${dayLabel} ${time}`,
    context: tenant || null,
    title: "Nuevo turno online",
    paragraphs: [lead, when, ...details],
    htmlParagraphs: [leadHtml, whenHtml, ...details.map(escapeHtml)],
    ctas: [
      { label: "Ver en la agenda", url: p.url },
      ...(alertsUrl ? [{ label: "Configurar mis avisos", url: alertsUrl, variant: "secondary" as const }] : []),
    ],
    footer: [
      `Te llega porque prendiste los avisos en ${pathHintText(PATH_HINTS.avisos)}. Desde ahí los podés apagar.`,
      "Por privacidad, el mail no trae los datos del paciente: los ves en la agenda, con tu sesión.",
    ],
  });
}
