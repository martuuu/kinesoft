/**
 * CF2 (§29 D-CF2-7, brief A.4) — modelo PURO de la vista Mes: de `AgendaMonthSummary` (el cable compacto de
 * `getAgendaMonthSummary`) a lo que pinta cada celda. Client-safe, sin React: lo prueba
 * `tests/unit/cf2-month-view-state.test.ts` en TZ=UTC y AR.
 *
 * Por qué el filtro de profesionales va acá y no en el server: el resumen viaja por profesional, así cambiar los chips
 * no re-pide nada (la sede sí, porque cambia qué turnos y qué franjas cuentan). La cantidad de la celda es la de los
 * ELEGIDOS; con los ausentes ocultos se restan (la misma regla que `showNoShow` en las otras vistas). El candado se
 * agrega con `aggregateDayLock` sobre los visibles, igual que el header de Día y la tira de Semana: el que no atiende
 * ese día no cuenta, y si nadie atiende el día es «Sin atención».
 *
 * Fechas: todo sobre DayKeys AR. El día de la semana sale de la posición en la grilla (`monthGridRange` arranca
 * siempre en lunes) y los nombres de días y meses son tablas fijas: nada de `getDay`/`toLocale*` del host.
 *
 * CF5-MES (MES-V, cf5-design-mes §3-§4): suma los modelos de los dos modos del Mes — la celda «Turnos» (desde el extra
 * `t`), la celda «Carga» (desde `m`), el resumen por semana ISO y el total del mes, `pickMonthData` (qué base y qué
 * extra pintar entre lo que hay en la cache del cliente) y el movimiento del foco con flechas. Vive en el chunk del
 * Mes: `agenda-client` NO lo importa (guard [CF5-MES27]); por eso todo lo de presentación (aria, «62 %», «5 h 10 min»)
 * se arma acá y no en el first load. Lo prueba `tests/unit/cf5-mes-view-state.test.ts` en TZ=UTC y AR.
 */
import { aggregateDayLock, type AggregatedDayLock } from "@/lib/agenda-client-state";
import { addDays, dayKeyDiff, formatWallTime } from "@/lib/availability/day";
import type { DayKey, DayLockState } from "@/lib/availability/types";
import {
  MONTH_TURNO_NO_SHOW,
  MONTH_TURNO_OVERBOOKED,
  MONTH_TURNO_PENDING,
  MONTH_TURNOS_PER_DAY,
  type AgendaMonthCarga,
  type AgendaMonthDay,
  type AgendaMonthMode,
  type AgendaMonthSummary,
  type AgendaMonthTurnos,
  type MonthLockCode,
  type MonthTurno,
} from "@/lib/agenda-month-types";
import type { AgendaViewDensity } from "@/lib/preferences-constants";

export type MonthViewPractitioner = { id: string; name: string; initials: string };

export type MonthCellPractitioner = MonthViewPractitioner & { count: number };

/** Estado del día que se pinta (sin `blockIds`: el candado no se abre desde Mes). */
export type MonthCellLock = Pick<AggregatedDayLock, "status" | "detail">;

export type MonthCellModel = {
  key: DayKey;
  /** Número del día (1-31). */
  day: number;
  /** 0 = lunes … 6 = domingo (columna de la grilla). */
  dow: number;
  inMonth: boolean;
  isToday: boolean;
  /** Turnos de los profesionales visibles (sin cancelados; sin ausentes si se ocultan). */
  count: number;
  /** Desglose por profesional (orden de la lista, solo con turnos). Vacío si hay un solo visible o un solo con turnos. */
  perPractitioner: MonthCellPractitioner[];
  lock: MonthCellLock;
  ariaLabel: string;
  /** Tooltip del estado («Bloqueado: Vacaciones»); undefined si está abierto. */
  title: string | undefined;
};

export type MonthCellContext = {
  /** "YYYY-MM" del mes que se mira (el resto de la grilla va atenuado). */
  monthKey: string;
  todayKey: DayKey;
  /** `[]` = «Todos» (como `?pros=` vacío). */
  selectedIds: ReadonlyArray<string>;
  /** En el orden de los chips. */
  practitioners: ReadonlyArray<MonthViewPractitioner>;
  hideNoShow: boolean;
};

const WEEKDAYS = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"] as const;
const MONTHS = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
] as const;

/** Encabezado corto de columna (0 = lunes). */
export const MONTH_WEEKDAY_SHORT = ["lun", "mar", "mié", "jue", "vie", "sáb", "dom"] as const;

/** «noviembre de 2026» desde "2026-11" (tabla fija: el mismo texto en el server y en cualquier TZ). */
export function monthLabel(monthKey: string): string {
  return `${MONTHS[Number(monthKey.slice(5, 7)) - 1]} de ${monthKey.slice(0, 4)}`;
}

/** Día de la semana de un DayKey, 0 = lunes. Aritmética de etiquetas (2024-01-01 fue lunes), sin reloj del host. */
function mondayDow(key: DayKey): number {
  return (((dayKeyDiff("2024-01-01", key) % 7) + 7) % 7) as number;
}

/**
 * Código del cable → `DayLockState` del motor, para reusar `aggregateDayLock` tal cual. `x` es «sin franjas» (no
 * atiende): `aggregateDayLock` lo descarta. `l` puede venir de un bloqueo o de una excepción CERRADO: para el agregado
 * da igual (solo importa que no es `sin-franjas`).
 */
export function monthLockToState(code: MonthLockCode | undefined, detail: string | undefined): DayLockState {
  if (code === "p") return { status: "partial", reason: "bloqueo", detail: detail ?? null, blockIds: [] };
  if (code === "l") return { status: "locked", reason: "bloqueo", detail: detail ?? null, blockIds: [] };
  if (code === "x") return { status: "locked", reason: "sin-franjas", detail: null, blockIds: [] };
  return { status: "open", reason: null, detail: null, blockIds: [] };
}

/** Tooltip del estado. Mismo copy que la tira (`week-strip.tsx`) + «Sin atención». */
export function monthLockTitle(lock: MonthCellLock): string | undefined {
  const why = lock.detail ? `: ${lock.detail}` : "";
  if (lock.status === "locked") return `Bloqueado${why}`;
  if (lock.status === "partial") return `Bloqueado en parte${why}`;
  if (lock.status === "off") return "Sin atención";
  return undefined;
}

/**
 * «Martes 3 de noviembre: 12 turnos, bloqueado: Vacaciones. Ver el día». El botón es la celda entera: el lector de
 * pantalla tiene que oír todo lo que se ve (cantidad, desglose, estado), porque el contenido visual va `aria-hidden`.
 */
export function monthDayAriaLabel(c: Pick<MonthCellModel, "key" | "isToday" | "count" | "perPractitioner" | "lock">): string {
  let what = turnosCountText(c.count);
  if (c.perPractitioner.length > 0) what += ` (${c.perPractitioner.map((p) => `${p.name} ${p.count}`).join(", ")})`;
  return `${dayAriaHead(c.key, c.isToday)}: ${what}${lockAriaClause(c.lock)}. Ver el día`;
}

/** «Martes 3 de noviembre» / «Hoy, martes 3 de noviembre» (cabeza de todos los aria-label de celda). */
function dayAriaHead(key: DayKey, isToday: boolean): string {
  const date = `${WEEKDAYS[mondayDow(key)]} ${Number(key.slice(8, 10))} de ${MONTHS[Number(key.slice(5, 7)) - 1]}`;
  return isToday ? `Hoy, ${date}` : date.charAt(0).toUpperCase() + date.slice(1);
}

function turnosCountText(n: number): string {
  return n === 0 ? "sin turnos" : n === 1 ? "1 turno" : `${n} turnos`;
}

/** «, bloqueado: Vacaciones» / «, bloqueado en parte: Reunión» / «, sin atención» / «» (abierto). */
function lockAriaClause(lock: MonthCellLock): string {
  const why = lock.detail ? `: ${lock.detail}` : "";
  if (lock.status === "locked") return `, bloqueado${why}`;
  if (lock.status === "partial") return `, bloqueado en parte${why}`;
  if (lock.status === "off") return ", sin atención";
  return "";
}

const countOf = (pair: readonly [number, number] | undefined, hideNoShow: boolean) =>
  pair ? pair[0] - (hideNoShow ? pair[1] : 0) : 0;

export function monthCellModel(day: AgendaMonthDay, ctx: MonthCellContext): MonthCellModel {
  const all = ctx.selectedIds.length === 0;
  const visibleIds = all ? ctx.practitioners.map((p) => p.id) : ctx.selectedIds;
  const c = day.c ?? {};

  // «Todos» suma TODO lo del día, también turnos de un profesional que no está en la lista (suspendido, con turnos
  // viejos): en Semana el filtro vacío los deja pasar, y el Mes no puede dar un número menor que la semana.
  let count = 0;
  if (all) for (const pair of Object.values(c)) count += countOf(pair, ctx.hideNoShow);
  else for (const id of visibleIds) count += countOf(c[id], ctx.hideNoShow);

  const known = new Map(ctx.practitioners.map((p) => [p.id, p]));
  const withCount: MonthCellPractitioner[] = [];
  if (visibleIds.length > 1) {
    for (const id of visibleIds) {
      const p = known.get(id);
      const n = countOf(c[id], ctx.hideNoShow);
      if (p && n > 0) withCount.push({ ...p, count: n });
    }
  }
  // Un solo profesional con turnos: el desglose repetiría la cantidad.
  const perPractitioner = withCount.length > 1 ? withCount : [];

  const agg = aggregateDayLock(visibleIds.map((id) => monthLockToState(day.l?.[id], day.d?.[id])));
  const lock: MonthCellLock = { status: agg.status, detail: agg.detail };

  const base = {
    key: day.k,
    day: Number(day.k.slice(8, 10)),
    dow: mondayDow(day.k),
    inMonth: day.k.slice(0, 7) === ctx.monthKey,
    isToday: day.k === ctx.todayKey,
    count,
    perPractitioner,
    lock,
  };
  return { ...base, ariaLabel: monthDayAriaLabel(base), title: monthLockTitle(lock) };
}

export type MonthGridModel = {
  /** Columnas visibles (0 = lunes … 6 = domingo), en orden. */
  columns: number[];
  /** Semanas de la grilla, cada una con las celdas de `columns`. */
  weeks: MonthCellModel[][];
  /** Turnos visibles en los días DEL MES (para el estado vacío). */
  monthTotal: number;
};

export function monthGridModel(
  summary: AgendaMonthSummary,
  ctx: MonthCellContext & { showSaturday: boolean; showSunday: boolean }
): MonthGridModel {
  const columns = [0, 1, 2, 3, 4];
  if (ctx.showSaturday) columns.push(5);
  if (ctx.showSunday) columns.push(6);
  const show = new Set(columns);
  const weeks: MonthCellModel[][] = [];
  let monthTotal = 0;
  summary.days.forEach((d, i) => {
    const cell = monthCellModel(d, ctx);
    if (cell.inMonth) monthTotal += cell.count;
    if (i % 7 === 0) weeks.push([]);
    if (show.has(cell.dow)) weeks[weeks.length - 1].push(cell);
  });
  return { columns, weeks, monthTotal };
}

/**
 * Conteo de los chips en Mes: turnos de cada profesional en los días DEL MES (los de la semana anterior/siguiente
 * que completan la grilla son de otro mes). Como los chips de Día y Semana: sin filtrar por la selección (cada chip
 * dice cuántos tiene ese profesional) y en la sede elegida (el resumen ya viene de esa sede).
 */
export function monthPractitionerCounts(
  summary: AgendaMonthSummary,
  p: { monthKey: string; hideNoShow: boolean }
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const d of summary.days) {
    if (d.k.slice(0, 7) !== p.monthKey || !d.c) continue;
    for (const [id, pair] of Object.entries(d.c)) out[id] = (out[id] ?? 0) + countOf(pair, p.hideNoShow);
  }
  return out;
}

/** ¿El resumen cargado es el de esta grilla y esta sede? Si no, hay que pedirlo. */
export function monthSummaryMatches(
  s: Pick<AgendaMonthSummary, "from" | "to" | "locationId"> | null | undefined,
  want: { from: DayKey; to: DayKey; locationId: string | null }
): boolean {
  return !!s && s.from === want.from && s.to === want.to && (s.locationId ?? null) === (want.locationId ?? null);
}

// ── CF5-MES · formateadores ───────────────────────────────────────────────────────────────────────────────────────

/**
 * «5 h 10 min», «1 h», «45 min» (D-CF5-MES3: la carga se lee en horas, no en minutos sueltos). Distinto de
 * `formatMinutes` de `lib/schedule-validate.ts` («8:30», un horario de pared): acá es una DURACIÓN.
 */
export function formatMinutes(min: number): string {
  const total = Math.max(0, Math.round(min));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/**
 * Porcentaje ENTERO que se muestra, o null sin disponible. Redondeo honesto en los bordes (D-CF5-MES3): un día con
 * algo ocupado nunca dice «0 %» (da «1 %») y uno con un hueco nunca dice «100 %» (99,6 da «99 %»): con
 * `Math.round` pelado la Secretaria vería «100 %» y no buscaría el hueco que sí queda.
 */
function loadPercent(busy: number, avail: number): number | null {
  if (!(avail > 0)) return null;
  if (busy <= 0) return 0;
  if (busy >= avail) return 100;
  return Math.min(99, Math.max(1, Math.round((busy / avail) * 100)));
}

/** «62 %» (con espacio fino de la norma: el mismo «1-20 %» de la leyenda), o null sin disponible. */
export function loadPercentLabel(busy: number, avail: number): string | null {
  const pct = loadPercent(busy, avail);
  return pct === null ? null : `${pct} %`;
}

export type MonthLoadLevel = 0 | 1 | 2 | 3 | 4 | 5;

/**
 * Nivel de color por quintil FIJO del % que se muestra (D-CF5-MES10): 0 % = l0, 1-20 = l1 … 81-100 = l5. Fijo y no
 * relativo al máximo (como Ocupación, `lib/agenda-occupancy.ts`) para que el mismo color diga lo mismo en todos los
 * meses; se calcula sobre el entero mostrado para que «20 %» y la leyenda «1-20 %» nunca discrepen.
 */
export function monthLoadLevel(busy: number, avail: number): MonthLoadLevel | null {
  const pct = loadPercent(busy, avail);
  if (pct === null) return null;
  return (pct === 0 ? 0 : Math.ceil(pct / 20)) as MonthLoadLevel;
}

/** Semana ISO 8601 de un DayKey (la que contiene su jueves). Aritmética de etiquetas, sin reloj del host. */
export function isoWeekOfDayKey(key: DayKey): number {
  const thursday = addDays(key, 3 - mondayDow(key));
  const dayOfYear = dayKeyDiff(`${thursday.slice(0, 4)}-01-01`, thursday);
  return Math.floor(dayOfYear / 7) + 1;
}

/** Visibles de la celda: «Todos» = lo que vino en el cable (`all`), si no la selección. */
function visibleIdsOf(selectedIds: ReadonlyArray<string>, all: ReadonlyArray<string>): ReadonlyArray<string> {
  return selectedIds.length === 0 ? all : selectedIds;
}

/** ¿Hay más de un profesional visible? «Todos» = los de la lista de chips (como el desglose de CF2). */
function manyVisible(ctx: Pick<MonthCellContext, "selectedIds" | "practitioners">): boolean {
  return (ctx.selectedIds.length === 0 ? ctx.practitioners.length : ctx.selectedIds.length) > 1;
}

// ── CF5-MES · celda «Turnos» ──────────────────────────────────────────────────────────────────────────────────────

/** Turnos por celda (D-CF5-MES2): 3 en cómoda, 2 en compacta (la celda compacta mide 80 px, no 96). */
export function monthTurnosPerCell(density: AgendaViewDensity | undefined): number {
  return density === "compact" ? 2 : MONTH_TURNOS_PER_DAY;
}

export type MonthTurnoLine = {
  /** Key estable para React dentro de la celda. */
  key: string;
  /** «10:30» (minuto de pared AR del cable). */
  time: string;
  /** Nombre corto que armó el server («Martina G.», invitado o «Sin asignar»). */
  name: string;
  /** Iniciales del profesional; null con un solo visible o si no está en la lista de chips. */
  initials: string | null;
  /** Nombre del profesional para el lector (mismo criterio que `initials`). */
  practitionerName: string | null;
  noShow: boolean;
  pending: boolean;
  overbooked: boolean;
};

export type MonthTurnosCellModel = {
  lines: MonthTurnoLine[];
  /** «+N más» = cuenta de la celda − mostrados; nunca < 0. */
  more: number;
  /** El extra es un interino de otra selección (`pickMonthData`): la UI lo atenúa hasta que llegue el exacto. */
  stale: boolean;
  ariaLabel: string;
};

export type MonthTurnosCellContext = MonthCellContext & {
  /** `monthTurnosPerCell(density)`. */
  perCell: number;
  stale?: boolean;
};

/**
 * Celda «Turnos» (D-CF5-MES1/2/9). La CANTIDAD manda y sale de la base (`cell.count`, la misma de CF2): las líneas
 * son un adelanto. Por eso «+N» = cuenta − mostrados, y si un interino trae más líneas que la cuenta fresca (se canceló
 * uno entre medio) se recortan las líneas en vez de dar «+-1». Se vuelve a filtrar por la selección y por ausentes
 * aunque el server ya lo hizo: así un interino o un `t` viejo nunca muestran a alguien que el filtro saca.
 */
export function monthTurnosCell(
  cell: MonthCellModel,
  dayTurnos: ReadonlyArray<MonthTurno> | 0 | undefined,
  p: ReadonlyArray<string>,
  ctx: MonthTurnosCellContext
): MonthTurnosCellModel {
  const selected = ctx.selectedIds.length > 0 ? new Set(ctx.selectedIds) : null;
  const known = new Map(ctx.practitioners.map((x) => [x.id, x]));
  const showPro = manyVisible(ctx);
  const cap = Math.max(0, Math.min(ctx.perCell, cell.count));
  const lines: MonthTurnoLine[] = [];
  for (const [min, name, pi, f = 0] of dayTurnos || []) {
    if (lines.length >= cap) break;
    const proId = p[pi];
    if (selected && !(proId !== undefined && selected.has(proId))) continue;
    if (ctx.hideNoShow && f & MONTH_TURNO_NO_SHOW) continue;
    const pro = showPro && proId !== undefined ? known.get(proId) : undefined;
    lines.push({
      key: `${min}-${lines.length}`,
      time: formatWallTime(min),
      name,
      initials: pro?.initials ?? null,
      practitionerName: pro?.name ?? null,
      noShow: (f & MONTH_TURNO_NO_SHOW) !== 0,
      pending: (f & MONTH_TURNO_PENDING) !== 0,
      overbooked: (f & MONTH_TURNO_OVERBOOKED) !== 0,
    });
  }
  const more = Math.max(0, cell.count - lines.length);
  return { lines, more, stale: !!ctx.stale, ariaLabel: monthTurnosAriaLabel(cell, lines, more) };
}

/** «10:30 Martina G. (Laura Pérez, pendiente)»: el estado va en texto, nunca solo en color. */
function turnoLineAria(l: MonthTurnoLine): string {
  const notes = [l.practitionerName, l.noShow && "ausente", l.pending && "pendiente", l.overbooked && "sobreturno"].filter(
    (x): x is string => !!x
  );
  return notes.length > 0 ? `${l.time} ${l.name} (${notes.join(", ")})` : `${l.time} ${l.name}`;
}

/**
 * Literal de cf5-design-mes §4: «Martes 3 de noviembre: 12 turnos (10:30 Martina G. (Laura Pérez), …, y 9 más),
 * bloqueado en parte: Reunión. Ver el día». La celda sigue siendo UN botón hacia el Día y lo visual va `aria-hidden`:
 * el lector tiene que oír las mismas líneas que se ven.
 */
function monthTurnosAriaLabel(cell: MonthCellModel, lines: ReadonlyArray<MonthTurnoLine>, more: number): string {
  let what = turnosCountText(cell.count);
  if (lines.length > 0) what += ` (${lines.map(turnoLineAria).join(", ")}${more > 0 ? `, y ${more} más` : ""})`;
  return `${dayAriaHead(cell.key, cell.isToday)}: ${what}${lockAriaClause(cell.lock)}. Ver el día`;
}

// ── CF5-MES · celda «Carga» ───────────────────────────────────────────────────────────────────────────────────────

export type MonthLoadPractitioner = MonthViewPractitioner & {
  avail: number;
  busy: number;
  over: number;
  pctLabel: string | null;
};

export type MonthLoadCellModel = {
  /** Σ minutos disponibles de los visibles. */
  avail: number;
  /** Σ minutos ocupados de los visibles (≤ avail: el server lo garantiza por profesional). */
  busy: number;
  /** Σ sobreturnos (por encima del tope o fuera de franja). */
  over: number;
  /** «62 %»; null sin disponible (D-CF5-MES5: sin %). */
  pctLabel: string | null;
  /** Clase `.l0`-`.l5`; null sin disponible. */
  level: MonthLoadLevel | null;
  /**
   * `load` = hay disponible (se pinta el %); sin disponible: `locked` (bloqueado entero), `off` (no atiende nadie de
   * los visibles) o `none` (sin horario cargado / sin datos todavía).
   */
  state: "load" | "locked" | "off" | "none";
  /** «▲ 2» con disponible; «▲ 3 fuera de horario» sin disponible (D-CF5-MES5); null sin sobreturnos. */
  overLabel: string | null;
  /** Detalle por profesional visible con algo (panel de mobile), en el orden de los chips. */
  perPractitioner: MonthLoadPractitioner[];
  ariaLabel: string;
};

/**
 * Celda «Carga» (D-CF5-MES3/5/11): Σ ocupados / Σ disponibles de los visibles. «Todos» = todo lo que vino en `m.p`,
 * también quien tiene turnos y no está en la lista de chips (como la cantidad de CF2: el Mes no puede esconder
 * sobreturnos que la Semana muestra). Sin disponible no hay % y el estado sale del candado de la base.
 */
export function monthLoadCell(
  cell: MonthCellModel,
  loads: AgendaMonthCarga["d"][number] | undefined,
  p: ReadonlyArray<string>,
  ctx: Pick<MonthCellContext, "selectedIds" | "practitioners">
): MonthLoadCellModel {
  const byId = new Map<string, { avail: number; busy: number; over: number }>();
  if (loads) {
    p.forEach((id, i) => {
      const c = loads[i];
      if (c) byId.set(id, { avail: c[0], busy: c[1], over: c[2] ?? 0 });
    });
  }
  let avail = 0;
  let busy = 0;
  let over = 0;
  for (const id of visibleIdsOf(ctx.selectedIds, p)) {
    const c = byId.get(id);
    if (!c) continue;
    avail += c.avail;
    busy += c.busy;
    over += c.over;
  }
  const visible = new Set(visibleIdsOf(ctx.selectedIds, p));
  const perPractitioner: MonthLoadPractitioner[] = [];
  for (const pr of ctx.practitioners) {
    const c = byId.get(pr.id);
    if (!c || !visible.has(pr.id) || (c.avail === 0 && c.busy === 0 && c.over === 0)) continue;
    perPractitioner.push({ ...pr, ...c, pctLabel: loadPercentLabel(c.busy, c.avail) });
  }

  const pctLabel = loadPercentLabel(busy, avail);
  const state: MonthLoadCellModel["state"] =
    avail > 0 ? "load" : cell.lock.status === "locked" ? "locked" : cell.lock.status === "off" ? "off" : "none";
  const overLabel = over === 0 ? null : avail > 0 ? `▲ ${over}` : `▲ ${over} fuera de horario`;

  const head = dayAriaHead(cell.key, cell.isToday);
  let ariaLabel: string;
  if (avail > 0) {
    const overText = over === 0 ? "" : over === 1 ? ", 1 sobreturno" : `, ${over} sobreturnos`;
    ariaLabel =
      `${head}: ${pctLabel} ocupado (${formatMinutes(busy)} de ${formatMinutes(avail)}), ` +
      `${turnosCountText(cell.count)}${overText}${lockAriaClause(cell.lock)}. Ver el día`;
  } else {
    const why = cell.lock.detail ? `: ${cell.lock.detail}` : "";
    const stateText = state === "locked" ? `bloqueado${why}` : state === "off" ? "sin atención" : "sin horario";
    const countText = cell.count > 0 ? `, ${turnosCountText(cell.count)}` : "";
    const overText = over > 0 ? `, ${over} fuera de horario` : "";
    ariaLabel = `${head}: ${stateText}${countText}${overText}. Ver el día`;
  }
  return {
    avail,
    busy,
    over,
    pctLabel,
    level: monthLoadLevel(busy, avail),
    state,
    overLabel,
    perPractitioner,
    ariaLabel,
  };
}

// ── CF5-MES · semana ISO y total del mes ──────────────────────────────────────────────────────────────────────────

export type MonthWeekLoad = {
  week: number;
  avail: number;
  busy: number;
  pctLabel: string | null;
  /** «sem 46». */
  shortLabel: string;
  /** «62 % ocupado» o «sin horario». */
  label: string;
  /** «Semana 46, del 9 al 15 de noviembre: 62 % ocupado (31 h de 50 h)». */
  ariaLabel: string;
};

function dayMonthText(key: DayKey, withMonth: boolean): string {
  const d = Number(key.slice(8, 10));
  return withMonth ? `${d} de ${MONTHS[Number(key.slice(5, 7)) - 1]}` : String(d);
}

/**
 * Resumen de una fila de la grilla (D-CF5-MES6): SOLO los días que se pasan, que son los visibles (sábado y domingo
 * según prefs): si el sábado está oculto, su carga no puede mover el % de la columna lateral que se lee al lado de
 * lunes a viernes. La semana ISO sale del primer día (cualquiera de la fila da la misma).
 */
export function monthWeekLoad(days: ReadonlyArray<{ key: DayKey; avail: number; busy: number }>): MonthWeekLoad {
  let avail = 0;
  let busy = 0;
  for (const d of days) {
    avail += d.avail;
    busy += d.busy;
  }
  const first = days[0]?.key ?? "1970-01-05";
  const last = days[days.length - 1]?.key ?? first;
  const week = isoWeekOfDayKey(first);
  const pctLabel = loadPercentLabel(busy, avail);
  const label = pctLabel === null ? "sin horario" : `${pctLabel} ocupado`;
  const sameMonth = first.slice(0, 7) === last.slice(0, 7);
  const range = `del ${dayMonthText(first, !sameMonth)} al ${dayMonthText(last, true)}`;
  const detail = pctLabel === null ? "" : ` (${formatMinutes(busy)} de ${formatMinutes(avail)})`;
  return {
    week,
    avail,
    busy,
    pctLabel,
    shortLabel: `sem ${week}`,
    label,
    ariaLabel: `Semana ${week}, ${range}: ${label}${detail}`,
  };
}

export type MonthLoadTotal = { avail: number; busy: number; pctLabel: string | null; label: string };

export type MonthLoadGridCell = MonthCellModel & { load: MonthLoadCellModel };

export type MonthLoadGridModel = {
  columns: number[];
  weeks: Array<{ cells: MonthLoadGridCell[]; summary: MonthWeekLoad }>;
  /** «Noviembre: 58 % ocupado»: solo los días DEL MES (D-CF5-MES6), como `monthTotal` de CF2. */
  total: MonthLoadTotal;
};

/**
 * Grilla del modo «Carga». Sin `m` todavía (se está pidiendo) las celdas quedan sin carga (`none`) en vez de romper:
 * la base ya alcanza para pintar número y candado. El total del mes, igual que `monthTotal` de CF2, suma todos los
 * días del mes (también los de columnas ocultas): es «el mes», no «lo que entra en pantalla».
 */
export function monthLoadGridModel(
  summary: AgendaMonthSummary,
  ctx: MonthCellContext & { showSaturday: boolean; showSunday: boolean }
): MonthLoadGridModel {
  const base = monthGridModel(summary, ctx);
  const m = summary.m;
  const indexOf = new Map(summary.days.map((d, i) => [d.k, i]));
  let tAvail = 0;
  let tBusy = 0;
  summary.days.forEach((d, i) => {
    if (d.k.slice(0, 7) !== ctx.monthKey || !m) return;
    const cell = monthCellModel(d, ctx);
    const load = monthLoadCell(cell, m.d[i], m.p, ctx);
    tAvail += load.avail;
    tBusy += load.busy;
  });
  const weeks = base.weeks.map((row) => {
    const cells = row.map((cell) => {
      const i = indexOf.get(cell.key) ?? -1;
      return { ...cell, load: monthLoadCell(cell, m ? m.d[i] : undefined, m ? m.p : [], ctx) };
    });
    return { cells, summary: monthWeekLoad(cells.map((c) => ({ key: c.key, avail: c.load.avail, busy: c.load.busy }))) };
  });
  const pctLabel = loadPercentLabel(tBusy, tAvail);
  const monthName = monthLabel(ctx.monthKey).split(" ")[0];
  const label = `${monthName.charAt(0).toUpperCase()}${monthName.slice(1)}: ${pctLabel === null ? "sin horario" : `${pctLabel} ocupado`}`;
  return { columns: base.columns, weeks, total: { avail: tAvail, busy: tBusy, pctLabel, label } };
}

export type MonthTurnosGridCell = MonthCellModel & { turnos: MonthTurnosCellModel };

/** Grilla del modo «Turnos»: la de CF2 con las líneas de cada celda (sin `t` todavía, todo va a «+N»). */
export function monthTurnosGridModel(
  summary: AgendaMonthSummary,
  ctx: MonthCellContext & { showSaturday: boolean; showSunday: boolean; perCell: number; stale?: boolean }
): MonthGridModel & { weeks: MonthTurnosGridCell[][] } {
  const base = monthGridModel(summary, ctx);
  const t = summary.t;
  const indexOf = new Map(summary.days.map((d, i) => [d.k, i]));
  const weeks = base.weeks.map((row) =>
    row.map((cell) => ({
      ...cell,
      turnos: monthTurnosCell(cell, t ? t.d[indexOf.get(cell.key) ?? -1] : undefined, t ? t.p : [], ctx),
    }))
  );
  return { ...base, weeks };
}

// ── CF5-MES · cache del cliente ───────────────────────────────────────────────────────────────────────────────────

export type MonthDataWant = {
  from: DayKey;
  to: DayKey;
  locationId: string | null;
  mode: AgendaMonthMode;
  /** Selección actual; `[]` = Todos. El orden no importa. */
  pros: ReadonlyArray<string>;
  /** Ausentes visibles. */
  ns: boolean;
};

export type MonthDataPick = {
  /** La base más nueva del rango y la sede: conteos y candados. */
  base: AgendaMonthSummary;
  /** Extra «Turnos» exacto, o el interino filtrado (`stale`); null si no hay ninguno o el modo es «Carga». */
  t: AgendaMonthTurnos | null;
  /** Extra «Carga» más nuevo del rango y la sede; null si no hay o el modo es «Turnos». */
  m: AgendaMonthCarga | null;
  /** `t` es un interino de otra selección: hay que pedir y la UI lo atenúa. */
  stale: boolean;
  /** El extra del modo activo es exacto: no hace falta pedir. */
  exact: boolean;
};

const samePros = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) => {
  if (a.length !== b.length) return false;
  const x = [...a].sort();
  const y = [...b].sort();
  return x.every((v, i) => v === y[i]);
};

/**
 * Qué pintar entre lo que hay en la cache (cf5-design-mes §3). `candidates` va de la más VIEJA a la más NUEVA (el
 * `initial` del loader primero, después las respuestas en el orden en que llegaron); null/undefined se ignoran.
 *   • base: la más nueva que coincide en rango y sede (los conteos frescos mandan siempre);
 *   • extra exacto: en «Turnos», mismo `pros` (sin importar el orden: el server devuelve el eco ordenado y los chips
 *     no) y mismo `ns`; en «Carga», el `m` más nuevo del rango y la sede (no depende de la selección: se filtra acá);
 *   • interino en «Turnos»: si no hay exacto, el `t` más nuevo del rango y la sede filtrado por `p[pi]` y por ausentes,
 *     marcado `stale`. Nunca agrega a nadie (no puede: no vinieron sus nombres), solo saca: así cambiar un chip no deja
 *     la celda en blanco mientras llega el pedido, pero tampoco muestra a alguien que el filtro sacó.
 * Un extra de otro rango o de otra sede nunca sirve: `d` está alineado con OTROS días.
 */
export function pickMonthData(
  candidates: ReadonlyArray<AgendaMonthSummary | null | undefined>,
  want: MonthDataWant
): MonthDataPick | null {
  const matching = candidates.filter((c): c is AgendaMonthSummary => monthSummaryMatches(c, want));
  if (matching.length === 0) return null;
  const base = matching[matching.length - 1];
  const newest = <T>(get: (c: AgendaMonthSummary) => T | undefined | null): T | null => {
    for (let i = matching.length - 1; i >= 0; i--) {
      const v = get(matching[i]);
      if (v) return v;
    }
    return null;
  };

  if (want.mode === "carga") {
    const m = newest((c) => c.m);
    return { base, t: null, m, stale: false, exact: !!m };
  }

  const exact = newest((c) => (c.t && samePros(c.t.pros, want.pros) && c.t.ns === want.ns ? c.t : null));
  if (exact) return { base, t: exact, m: null, stale: false, exact: true };

  const old = newest((c) => c.t);
  if (!old) return { base, t: null, m: null, stale: false, exact: false };
  const selected = want.pros.length > 0 ? new Set(want.pros) : null;
  const d = old.d.map((day) => {
    if (!day) return 0 as const;
    const kept = day.filter(([, , pi, f = 0]) => {
      const proId = old.p[pi];
      if (selected && !(proId !== undefined && selected.has(proId))) return false;
      return want.ns || (f & MONTH_TURNO_NO_SHOW) === 0;
    });
    return kept.length > 0 ? kept : (0 as const);
  });
  return { base, t: { pros: [...want.pros].sort(), ns: want.ns, p: old.p, d }, m: null, stale: true, exact: false };
}

// ── CF5-MES · teclado (roving tabindex) ───────────────────────────────────────────────────────────────────────────

/**
 * Día que recibe el foco tras una tecla en la grilla (cf5-design-mes §4: un solo tab stop). `weeks` son las filas
 * VISIBLES (`monthGridModel(...).weeks`: las columnas ocultas ya no están, así que ←/→ las saltean solos y el viernes
 * pasa al lunes siguiente si el finde está oculto). ←/→ por día (cruzan de fila), ↑/↓ por semana, Home/End al inicio
 * o fin de la fila. En el borde se queda donde está: nunca sale de la grilla. null = tecla que no es de navegación o
 * día que no está en la grilla visible (la UI no hace `preventDefault`).
 */
export function monthGridFocusMove(
  weeks: ReadonlyArray<ReadonlyArray<{ key: DayKey }>>,
  current: DayKey,
  key: string
): DayKey | null {
  let r = -1;
  let c = -1;
  for (let i = 0; i < weeks.length && r < 0; i++) {
    const j = weeks[i].findIndex((x) => x.key === current);
    if (j >= 0) [r, c] = [i, j];
  }
  if (r < 0) return null;
  const row = weeks[r];
  const at = (i: number, j: number) => weeks[i]?.[Math.min(j, weeks[i].length - 1)]?.key ?? current;
  switch (key) {
    case "ArrowRight":
      if (c < row.length - 1) return row[c + 1].key;
      return r < weeks.length - 1 ? at(r + 1, 0) : current;
    case "ArrowLeft":
      if (c > 0) return row[c - 1].key;
      return r > 0 ? at(r - 1, weeks[r - 1].length - 1) : current;
    case "ArrowDown":
      return r < weeks.length - 1 ? at(r + 1, c) : current;
    case "ArrowUp":
      return r > 0 ? at(r - 1, c) : current;
    case "Home":
      return row[0].key;
    case "End":
      return row[row.length - 1].key;
    default:
      return null;
  }
}
