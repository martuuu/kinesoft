import type { BookingStatus } from "@prisma/client";
import { DAYS } from "@/components/agenda/agenda-utils";
import { BOOKING_STATUS_LABEL } from "@/components/ui/status-tag";
import { minutesOfDayAR } from "@/lib/availability/day";
import { DEMO_BOOKINGS, DEMO_DAY, DEMO_PRACTITIONERS, DEMO_WEEK, demoBookingsOn, demoInstant } from "@/lib/demo-data";
import { formatDateAR } from "@/lib/format";
import { NAV_ITEMS } from "@/lib/nav";

/**
 * GA WEB-1c · Escenas III · lo propio de la agenda semanal compacta, armado con los 25 turnos de la semana del elenco
 * (`DEMO_BOOKINGS`, lunes 16 a viernes 20). Datos ficticios (D-GA-8).
 *
 * Anclas al producto: «Agenda» es el rótulo del nav (`NAV_ITEMS`), los días son `DAYS` de la agenda («lun», «mar»…),
 * los estados son `BOOKING_STATUS_LABEL` y los totales se CUENTAN sobre los turnos (no se escriben). Las pestañas de
 * vista viven en un archivo cliente (`SEGMENT_LABEL` de `agenda-toolbar.tsx`): van copiadas en `SEMANA_VIEW_TABS`
 * y `[GA-WEB1-ESC6]` las compara contra el original, como `[GA-WEB-0D-3]` con la agenda del día.
 */

/** Copia de `SEGMENT_LABEL` (day, week, month, list) de `components/agenda/agenda-toolbar.tsx`. */
export const SEMANA_VIEW_TABS = ["Día", "Semana", "Mes", "Lista"] as const;

/** Ventana que se dibuja: de 08:00 a 13:00 (todos los turnos de la semana caen adentro; lo afirma el test). */
export const SEMANA_FROM_MIN = 8 * 60;
export const SEMANA_SPAN_MIN = 5 * 60;

/** Orden de los totales del pie: lo que viene primero, lo hecho después. */
const TOTALS_ORDER = ["CONFIRMED", "PENDING", "COMPLETED", "NO_SHOW"] as const satisfies readonly BookingStatus[];

const pct = (n: number) => Math.round(n * 1000) / 10;

export function semanaSceneView() {
  const month = formatDateAR(demoInstant(DEMO_DAY, "12:00"), "monthYear");
  return {
    title: NAV_ITEMS.find((i) => i.href === "/agenda")?.label ?? "",
    tabs: SEMANA_VIEW_TABS.map((label) => ({ label, on: label === SEMANA_VIEW_TABS[1] })),
    when: month.charAt(0).toLocaleUpperCase("es") + month.slice(1),
    days: DEMO_WEEK.map((day, i) => ({
      key: day,
      label: `${DAYS[i]} ${Number(day.slice(8))}`,
      today: day === DEMO_DAY,
      blocks: demoBookingsOn(day).map((b) => {
        const lane = DEMO_PRACTITIONERS.findIndex((p) => p.id === b.practitionerId);
        return {
          id: b.id,
          status: b.status,
          color: b.serviceColor,
          // Un carril por profesional (como «Por profesional» de la Semana real): nadie se pisa.
          left: pct(lane / DEMO_PRACTITIONERS.length),
          width: pct(1 / DEMO_PRACTITIONERS.length),
          top: pct((minutesOfDayAR(b.scheduledFor) - SEMANA_FROM_MIN) / SEMANA_SPAN_MIN),
          height: pct(b.durationMin / SEMANA_SPAN_MIN),
        };
      }),
    })),
    totals: TOTALS_ORDER.map((status) => ({
      status,
      label: BOOKING_STATUS_LABEL[status],
      count: DEMO_BOOKINGS.filter((b) => b.status === status).length,
    })),
  };
}
