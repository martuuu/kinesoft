import { practitionerInitials } from "@/lib/agenda-layout";
import { formatWallTime, minutesOfDayAR } from "@/lib/availability/day";
import { DEMO_DAY, DEMO_NOW, DEMO_PATIENTS, DEMO_PRACTITIONERS, demoBookingsOn, demoInstant } from "@/lib/demo-data";
import { formatDateAR } from "@/lib/format";

/**
 * GA WEB-1c · Escenas III · lo propio de la tira del día: los 13 turnos del jueves 19 (`demoBookingsOn(DEMO_DAY)`),
 * uno por profesional y por fila, sobre una línea de horas de 08:00 a 13:00, con la línea de «ahora» (`DEMO_NOW`,
 * 09:40). Es la misma jornada que la agenda del hero, acostada: sirve para una banda angosta donde la grilla no entra.
 *
 * Los nombres van cortos («Lucía G.», como la tele de la sala) porque un turno de media hora es una caja chica.
 */

export const STRIP_FROM_MIN = 8 * 60;
export const STRIP_HOURS = 5;
const SPAN = STRIP_HOURS * 60;

const pct = (n: number) => Math.round(n * 1000) / 10;

export function stripAgendaSceneView() {
  const day = formatDateAR(demoInstant(DEMO_DAY, "12:00"), "weekdayDayMonth").replace(",", "");
  const bookings = demoBookingsOn(DEMO_DAY);
  return {
    when: day.charAt(0).toLocaleUpperCase("es") + day.slice(1),
    hours: Array.from({ length: STRIP_HOURS + 1 }, (_, h) => ({ label: formatWallTime(STRIP_FROM_MIN + h * 60), left: pct(h / STRIP_HOURS) })),
    rows: DEMO_PRACTITIONERS.map((p) => ({
      id: p.id,
      initials: practitionerInitials(p.name),
      color: p.color,
      blocks: bookings
        .filter((b) => b.practitionerId === p.id)
        .map((b) => {
          const patient = DEMO_PATIENTS.find((x) => x.id === b.patientId)!;
          const start = minutesOfDayAR(b.scheduledFor);
          return {
            id: b.id,
            status: b.status,
            color: b.serviceColor,
            name: `${patient.firstName} ${patient.lastName.charAt(0)}.`,
            time: formatWallTime(start),
            /** Hora entera desde las 08:00: en qué tanda aparece. */
            hour: Math.floor((start - STRIP_FROM_MIN) / 60),
            left: pct((start - STRIP_FROM_MIN) / SPAN),
            width: pct(b.durationMin / SPAN),
          };
        }),
    })),
    now: { label: formatWallTime(minutesOfDayAR(DEMO_NOW)), left: pct((minutesOfDayAR(DEMO_NOW) - STRIP_FROM_MIN) / SPAN) },
  };
}
