"use client";

import { useEffect, useState } from "react";
import { googleCalendarUrl, preferredCalendar, staffBookingEvent, type CalendarKind } from "@/lib/calendar-links";
import { miniGhostBtn, sectionCard } from "./styles";
import styles from "./booking-drawer.module.css";
import type { DrawerBooking } from "./types";

/**
 * MB2-BOOK (C-CAL, §33 §1b R9/R11): «Agregar a mi calendario» en el drawer del turno del staff. Dos opciones, la de la
 * plataforma primero (`preferredCalendar`):
 *   - **Google Calendar**: link de plantilla armado acá (`googleCalendarUrl`), en otra pestaña. No pasa por el server:
 *     todo lo que lleva ya está en la fila de la agenda.
 *   - **Apple / otro calendario**: el `.ics` de la route `/agenda/turno/<id>/calendario` (sesión + tenant + permiso).
 *     Link común, sin `download` ni `blob:`: en iOS Safari solo una respuesta `text/calendar` abre «Agregar al
 *     Calendario»; un blob se baja a Archivos y no pasa nada.
 * Título y descripción salen de `staffBookingEvent`, el mismo que usa la route: nombre corto + servicio, sin datos
 * clínicos del turno. Un turno cancelado no ofrece agregarlo.
 *
 * La plataforma se detecta DESPUÉS de montar (el primer render, también el del server, sale con Google primero): leer
 * `navigator` durante el render daría un markup distinto en el server y en el cliente.
 */
export function CalendarActions({
  booking,
  practitionerName = null,
  locationAddress = null,
}: {
  booking: Pick<DrawerBooking, "id" | "scheduledFor" | "durationMin" | "serviceName" | "patientId" | "patientName" | "status"> &
    Partial<Pick<DrawerBooking, "locationName" | "isTelemedicine">> & { patientGivenWords?: number | null };
  practitionerName?: string | null;
  /**
   * [MB2-ZF2] ZA-B3: «Dirección, Ciudad» de la sede del turno. La route del `.ics` manda nombre + dirección; sin esto el
   * link de Google llevaba solo el nombre y el mismo turno quedaba con dos ubicaciones según el calendario. La resuelve
   * el drawer con el catálogo de sedes de la agenda (`locationAddresses`); null = sin dirección cargada.
   */
  locationAddress?: string | null;
}) {
  const [first, setFirst] = useState<CalendarKind>("google");
  const [origin, setOrigin] = useState<string | null>(null);
  useEffect(() => {
    setFirst(preferredCalendar(navigator.userAgent));
    setOrigin(window.location.origin);
  }, []);

  if (booking.status === "CANCELLED") return null;
  const start = new Date(booking.scheduledFor);
  if (Number.isNaN(start.getTime()) || !(booking.durationMin > 0)) return null;

  const event = staffBookingEvent({
    id: booking.id,
    scheduledFor: start,
    durationMin: booking.durationMin,
    serviceName: booking.serviceName,
    practitionerName,
    // `patientName` de un turno sin paciente es el `guestName` (o «Sin asignar»): ese no va al calendario.
    patient: booking.patientId
      ? { patientName: booking.patientName, patientGivenWords: booking.patientGivenWords ?? undefined }
      : booking.patientName && booking.patientName !== "Sin asignar"
        ? booking.patientName
        : null,
    locationName: booking.locationName ?? null,
    locationAddress,
    telemedicine: booking.isTelemedicine ?? false,
    appUrl: origin,
  });
  const google = googleCalendarUrl({
    title: event.title,
    start: event.start,
    end: event.end,
    details: event.description,
    location: event.location,
  });
  const ics = `/agenda/turno/${encodeURIComponent(booking.id)}/calendario`;

  const btn = { ...miniGhostBtn, gap: 6, textDecoration: "none" } as const;
  const links: Record<CalendarKind, JSX.Element> = {
    google: (
      <a key="google" href={google} target="_blank" rel="noopener" className={styles.tapLink} style={btn} data-calendar="google">
        Google Calendar
      </a>
    ),
    apple: (
      // `data-nav-ignore` (NAV_IGNORE_ATTR): la route responde `attachment` y la URL no cambia; sin él, la barra de
      // navegación quedaría prendida hasta su tope de 20 s (LOAD-ZF3 M1, `ga-load-zf3-attachment-links`).
      <a key="apple" href={ics} className={styles.tapLink} style={btn} data-nav-ignore="" data-calendar="apple">
        Apple / otro calendario
      </a>
    ),
  };
  const order: CalendarKind[] = first === "apple" ? ["apple", "google"] : ["google", "apple"];

  return (
    <section aria-label="Agregar a mi calendario" style={{ ...sectionCard, display: "grid", gap: 10 }}>
      <div style={{ display: "grid", gap: 2 }}>
        <div
          style={{
            fontSize: 11,
            fontWeight: 700,
            textTransform: "uppercase",
            letterSpacing: "0.06em",
            color: "var(--navy-300)",
          }}
        >
          Agregar a mi calendario
        </div>
        <div style={{ fontSize: 11.5, color: "var(--navy-500)" }}>Sin datos clínicos: solo el nombre corto y el servicio.</div>
      </div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>{order.map((k) => links[k])}</div>
    </section>
  );
}
