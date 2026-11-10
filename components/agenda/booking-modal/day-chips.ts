/**
 * MB2-BOOK (C-MB2-SCR «Nuevo turno»): los chips de día del selector de horarios en el celular. En el escritorio sigue
 * el navegador «‹ Hoy ›» (`DayNav` de `slot-picker.tsx`); bajo 768 un «‹ › + rótulo» de 28 px no se toca bien con el
 * pulgar y obliga a ir de a un día: los chips muestran dos semanas de un vistazo (prototipo aprobado
 * `design_source/mb2/nuevo-turno-390.html`).
 *
 * Puro (sin React ni huso del host): todo en DayKey AR con la aritmética de calendario de `lib/availability/day`.
 *
 * Ventana: `DAY_CHIP_COUNT` días desde hoy. Si el día elegido cae afuera (una celda de la agenda de dentro de un mes,
 * o un día pasado para cargar retroactivo), la ventana arranca en ese día y, si no lo trae, se antepone «Hoy» para volver:
 * en el celular no hay otro control para eso (el ‹ › es del escritorio). Lo que quede más lejos se carga con la fecha
 * a mano de abajo («¿Otro horario? Cargalo a mano»), como siempre.
 *
 * El prototipo mostraba «6 libres» por día: eso pide una consulta de disponibilidad por chip (14 por apertura) y no
 * entra en «solo UI». Queda fuera; el día elegido sí dice cuántos libres tiene, debajo de la grilla.
 */
import { addDays, dayKeyDiff, dowOfDayKey } from "@/lib/availability/day";
import type { DayKey } from "@/lib/availability/types";

export const DAY_CHIP_COUNT = 14;

const DOW_SHORT = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"] as const;
const DOW_LONG = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"] as const;

export type DayChip = {
  key: DayKey;
  /** Renglón de arriba: «Hoy», «Mañana», «Ayer» o el día de la semana abreviado («Jue»). */
  top: string;
  /** Renglón de abajo: «12/11». */
  bottom: string;
  /** Nombre completo para el lector de pantalla: «Hoy, martes 10/11», «jueves 12/11». */
  label: string;
};

function chipOf(key: DayKey, today: DayKey): DayChip {
  const diff = dayKeyDiff(today, key);
  const dow = dowOfDayKey(key);
  const [, m, d] = key.split("-");
  const bottom = `${d}/${m}`;
  const relative = diff === 0 ? "Hoy" : diff === 1 ? "Mañana" : diff === -1 ? "Ayer" : null;
  return {
    key,
    top: relative ?? DOW_SHORT[dow],
    bottom,
    label: relative ? `${relative}, ${DOW_LONG[dow]} ${bottom}` : `${DOW_LONG[dow]} ${bottom}`,
  };
}

/** Los chips a mostrar para el día elegido `day` (ver la ventana en la cabecera). */
export function dayChips(day: DayKey, today: DayKey, count: number = DAY_CHIP_COUNT): DayChip[] {
  const offset = dayKeyDiff(today, day);
  const start = offset >= 0 && offset < count ? today : day;
  const chips = Array.from({ length: count }, (_, i) => chipOf(addDays(start, i), today));
  // Un día pasado cercano ya trae «Hoy» adentro de su ventana: no se repite (dos chips con la misma `key`).
  return chips.some((c) => c.key === today) ? chips : [chipOf(today, today), ...chips];
}
