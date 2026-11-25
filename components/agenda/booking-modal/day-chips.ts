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
 *
 * GA WA2 (BK-U2, `ga-wa2-design.md` §C «Días con libres»): la tira pasa a TODOS los anchos (reemplaza el «‹ Hoy ›» del
 * escritorio) y cada chip dice «6 libres» / «Lleno» / «—» con UNA consulta por ventana (`listAvailableDays`, 14 días;
 * lo que en MB2 quedó fuera). En el escritorio se ven 7 a la vez y ‹ › pasan de a 7: la ventana de 14 se pide entera
 * y el escritorio muestra una de sus dos mitades (`page`), así el primer › no vuelve a consultar. En el celular se ven
 * los 14 con scroll, como siempre. La mitad visible es CSS (`data-page` / `data-desk`): el server no sabe el ancho.
 */
import { addDays, dayKeyDiff, dowOfDayKey } from "@/lib/availability/day";
import type { DayKey } from "@/lib/availability/types";
import type { AvailableDayStatus } from "@/lib/availability-actions-types";
import { nextDayWithFree } from "@/lib/slot-picker-state";

export const DAY_CHIP_COUNT = 14;
/** GA WA2 (BK-U2): días visibles a la vez en el escritorio, y el salto de ‹ ›. */
export const DAY_STRIP_PAGE = 7;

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

/** Dónde arranca la ventana para el día elegido `day`: hoy si cae en las dos semanas desde hoy; si no, ese día. */
export function stripStartFor(day: DayKey, today: DayKey, count: number = DAY_CHIP_COUNT): DayKey {
  const offset = dayKeyDiff(today, day);
  return offset >= 0 && offset < count ? today : day;
}

/** ¿`day` cae en la ventana de `count` días desde `start`? */
export function inStrip(start: DayKey, day: DayKey, count: number = DAY_CHIP_COUNT): boolean {
  const i = dayKeyDiff(start, day);
  return i >= 0 && i < count;
}

/** GA WA2 (BK-U2): la mitad de la ventana que muestra el escritorio. 0 = los primeros 7 días, 1 = los otros 7. */
export type StripPage = 0 | 1;

/** La mitad del escritorio que contiene `day` (0 si no está en la ventana). */
export function deskPageOf(start: DayKey, day: DayKey): StripPage {
  const i = dayKeyDiff(start, day);
  return i >= DAY_STRIP_PAGE && i < DAY_CHIP_COUNT ? 1 : 0;
}

export type StripState = { start: DayKey; page: StripPage };

/** Estado de la tira para el día elegido (al abrir, o cuando el día salta afuera de la ventana). */
export function stripFor(day: DayKey, today: DayKey): StripState {
  const start = stripStartFor(day, today);
  return { start, page: deskPageOf(start, day) };
}

/**
 * ‹ (-1) / › (+1) del escritorio, de a 7 días. Dentro de la ventana solo cambia la mitad visible (sin consultar);
 * al pasarse, la ventana se corre 7 días y queda a la vista la mitad nueva. NO cambia el día elegido: pasar de semana
 * es mirar, elegir es tocar un día.
 */
export function pageStrip(s: StripState, dir: 1 | -1): StripState {
  if (dir === 1) return s.page === 0 ? { ...s, page: 1 } : { start: addDays(s.start, DAY_STRIP_PAGE), page: 1 };
  return s.page === 1 ? { ...s, page: 0 } : { start: addDays(s.start, -DAY_STRIP_PAGE), page: 0 };
}

/** Un chip de la tira: `desk` = mitad del escritorio donde se ve («all» = el «Hoy» antepuesto, siempre a la vista). */
export type StripChip = DayChip & { desk: StripPage | "all" };

/** Los chips de la ventana que arranca en `start`; si no trae hoy, se antepone «Hoy» para volver (ver la cabecera). */
export function stripChips(start: DayKey, today: DayKey, count: number = DAY_CHIP_COUNT): StripChip[] {
  const chips: StripChip[] = Array.from({ length: count }, (_, i) => ({
    ...chipOf(addDays(start, i), today),
    desk: i < DAY_STRIP_PAGE ? 0 : 1,
  }));
  // Un día pasado cercano ya trae «Hoy» adentro de su ventana: no se repite (dos chips con la misma `key`).
  return chips.some((c) => c.key === today) ? chips : [{ ...chipOf(today, today), desk: "all" }, ...chips];
}

/** Los chips a mostrar para el día elegido `day` (ver la ventana en la cabecera). */
export function dayChips(day: DayKey, today: DayKey, count: number = DAY_CHIP_COUNT): DayChip[] {
  return stripChips(stripStartFor(day, today, count), today, count).map(({ desk: _desk, ...c }) => c);
}

/**
 * GA WA2 (BK-U2): el tercer renglón del chip y lo que suma al nombre para el lector de pantalla. «6 libres» /
 * «1 libre» si hay; «Lleno» si atiende pero no queda nada; «—» si no atiende, está bloqueado o ya pasó. null = todavía
 * no se sabe (cargando, «cualquier profesional» o la consulta falló): el chip no dice nada, no inventa.
 */
export type DayAvailabilityView = { text: string; aria: string; tone: "free" | "full" | "none" };

export function dayAvailabilityView(d: { free: number; status: AvailableDayStatus } | null | undefined): DayAvailabilityView | null {
  if (!d) return null;
  switch (d.status) {
    case "free":
      return { text: `${d.free} ${d.free === 1 ? "libre" : "libres"}`, aria: `${d.free} ${d.free === 1 ? "horario libre" : "horarios libres"}`, tone: "free" };
    case "full":
      return { text: "Lleno", aria: "sin horarios libres", tone: "full" };
    case "closed":
      return { text: "—", aria: "no atiende", tone: "none" };
    case "locked":
      return { text: "—", aria: "día bloqueado", tone: "none" };
    case "past":
      return { text: "—", aria: "ya pasó", tone: "none" };
  }
}

/**
 * GA WA2 (BK-U2): adónde lleva «Próximo día con horarios: jue 12/11 →». Solo si ya se sabe que el día elegido no
 * tiene libres (cargando o sin conteo, nada: no se ofrece un salto a ciegas) y hay uno después en la ventana.
 */
export function nextDayTarget(
  days: ReadonlyArray<{ dayKey: DayKey; free: number; status: AvailableDayStatus }> | null,
  day: DayKey
): DayKey | null {
  const info = days?.find((d) => d.dayKey === day);
  if (!days || !info || info.free > 0) return null;
  return nextDayWithFree(days, day);
}

/**
 * GA WA2 (BK-U2): la consulta de `listAvailableDays` para la ventana que arranca en `start`. null = no se consulta:
 * sin servicio, o con «cualquier profesional» (la tira cuenta los libres de UNO; en «cualquiera» el modo any ya
 * muestra el primer libre de cada uno). Sin cobertura: la tira cuenta horarios, la cobertura solo avisa.
 */
export function availableDaysQuery(q: {
  practitionerId: string | "any";
  serviceId: string | null;
  start: DayKey;
  locationId?: string | null;
  patientId?: string | null;
  durationMin?: number;
}): {
  practitionerId: string;
  serviceId: string;
  from: DayKey;
  days: number;
  locationId: string | null;
  patientId: string | null;
  durationMin?: number;
} | null {
  if (!q.serviceId || q.practitionerId === "any") return null;
  return {
    practitionerId: q.practitionerId,
    serviceId: q.serviceId,
    from: q.start,
    days: DAY_CHIP_COUNT,
    locationId: q.locationId ?? null,
    patientId: q.patientId ?? null,
    ...(q.durationMin !== undefined ? { durationMin: q.durationMin } : {}),
  };
}
