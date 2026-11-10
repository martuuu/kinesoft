/**
 * CF2 (§29 D-CF2-7, brief A.4) — vista Mes de la agenda: tipos del resumen que devuelve `getAgendaMonthSummary`
 * (`lib/agenda-month.ts`). Client-safe: sin zod ni Prisma (lo importan la vista y `agenda-client-state`).
 *
 * Por qué un cable propio y no `listAgendaBookings` + `getAgendaAvailability` de 6 semanas: el mes de la Secretaria
 * (6 profesionales, ~1.000 turnos) eran ~600 kB de filas para pintar un número por celda. Acá viaja, por día y por
 * profesional, cuántos turnos hay (sin cancelados), cuántos de esos son ausentes y el candado del día. La BASE sigue
 * sin pacientes ni bloqueos accionables (el candado no se abre desde Mes).
 *
 * CF5-MES (10-nov, D-CF5-MES1, enmienda D-CF2-7): el Mes tiene dos modos, «Turnos» y «Carga», que viajan como extras
 * OPCIONALES (`t` / `m`) sobre la base, solo cuando se piden con `include`. En «Turnos» viaja hora + nombre CORTO
 * («Martina G.», `shortPatientName`, armado en el server) de los primeros turnos del día de la selección: el apellido
 * completo nunca sale del server. Lo ve quien ve la Semana (`agenda.viewAll`). Sin `include`, el cable es idéntico al de
 * CF2 (la base de [CF2-MS18] roza los 24 kB: los extras se presupuestan como delta, ver cf5-design-mes §2).
 *
 * Forma compacta a propósito (presupuesto ≤ 24 kB, A.5): claves de una letra y lo «normal» AUSENTE — un día sin turnos
 * no trae `c`, un profesional abierto no aparece en `l`, sin texto de bloqueo no hay `d`.
 */
import type { DayKey } from "@/lib/availability/types";

/** Tope de días del pedido: 6 semanas de lunes a domingo (`monthGridRange` nunca pide más). */
export const AGENDA_MONTH_MAX_DAYS = 42;

/**
 * Candado del día de un profesional, del `DayLockState` del motor:
 *   `p` = parcial (un bloqueo recorta parte de sus franjas);
 *   `l` = día completo cerrado (bloqueos que tapan todo o excepción CLOSED);
 *   `x` = sin franjas ese día (no atiende: `aggregateDayLock` no lo cuenta).
 * Ausente = abierto.
 */
export type MonthLockCode = "p" | "l" | "x";

export type AgendaMonthDay = {
  k: DayKey;
  /** Por profesional: `[turnos no cancelados (ausentes incluidos), de esos, ausentes]`. Ausente = 0 turnos. */
  c?: Record<string, readonly [active: number, noShow: number]>;
  /** Por profesional que NO está abierto ese día. */
  l?: Record<string, MonthLockCode>;
  /** Texto del bloqueo / excepción que explica un `p` o `l` (p. ej. «Vacaciones»), si tiene. */
  d?: Record<string, string>;
};

export type AgendaMonthSummary = {
  from: DayKey;
  to: DayKey;
  /** La sede pedida (null = todas). */
  locationId: string | null;
  /** Un elemento por día de `from` a `to`, en orden. */
  days: AgendaMonthDay[];
  /** CF5-MES: solo con `include: "turnos"`. */
  t?: AgendaMonthTurnos;
  /** CF5-MES: solo con `include: "carga"`. */
  m?: AgendaMonthCarga;
};

// ── CF5-MES (cf5-design-mes §2, literal): modos «Turnos» y «Carga» ──────────────────────────────────────────────────

/** Modo del Mes (D-CF5-MES7: por usuario en `agendaPrefs.monthMode`, default «turnos»). */
export const AGENDA_MONTH_MODES = ["turnos", "carga"] as const;
export type AgendaMonthMode = (typeof AGENDA_MONTH_MODES)[number];
/** D-CF5-MES2: turnos por celda en densidad cómoda (2 en compacta; el corte lo hace la vista). */
export const MONTH_TURNOS_PER_DAY = 3;
/** D-CF5-MES8: tope de la lista completa de un día (mobile / panel del día); el resto va en `more`. */
export const MONTH_DAY_LIST_MAX = 60;
/** Tope de `pros` del pedido (= `AGENDA_MAX_FAVORITES`; no se importa para que este archivo no arrastre las prefs). */
export const MONTH_MAX_PROS = 50;
/** Flags de `MonthTurno` / `MonthDayTurno` (bits): «Ausente», «Pendiente», «Sobreturno» (los arma `monthTurnoFlags`). */
export const MONTH_TURNO_NO_SHOW = 1, MONTH_TURNO_PENDING = 2, MONTH_TURNO_OVERBOOKED = 4;

/** [minuto de pared AR, nombre corto, índice en `p`, flags? (omitido si 0)] */
export type MonthTurno = readonly [min: number, name: string, pi: number, f?: number];
export type AgendaMonthTurnos = {
  /** Eco de la selección pedida, ordenado; `[]` = Todos. */
  pros: string[];
  /** Eco de `noShow` (ausentes incluidos). */
  ns: boolean;
  /** Ids de profesional a los que apunta `MonthTurno.pi`. */
  p: string[];
  /** Alineado con `days`; `0` = día sin turnos. */
  d: Array<MonthTurno[] | 0>;
};

/** [disponibles, ocupados, sobreturnos?] en minutos enteros */
export type MonthLoadCell = readonly [avail: number, busy: number, over?: number];
export type AgendaMonthCarga = {
  /** Templates del loader, después los que solo tienen turnos. */
  p: string[];
  /** Alineado con `days`; por día, alineado con `p`. `0` = vacío. */
  d: Array<Array<MonthLoadCell | 0> | 0>;
};

export type AgendaMonthQueryInput = {
  from: string;
  to: string;
  locationId?: string | null;
  /** Extra a sumar a la base; ausente/null = solo la base (cable de CF2). */
  include?: AgendaMonthMode | null;
  /** Selección de profesionales para «Turnos»; `[]`/ausente = Todos. */
  pros?: string[];
  /** Ausentes incluidos en «Turnos» (D-CF5-MES9); default true. */
  noShow?: boolean;
};

/** [minuto de pared AR, nombre corto, índice en `p`, flags, id del turno (para `?open=`)] */
export type MonthDayTurno = readonly [min: number, name: string, pi: number, f: number, id: string];
export type AgendaMonthDayList = {
  k: DayKey;
  locationId: string | null;
  pros: string[];
  ns: boolean;
  p: string[];
  /** ≤ `MONTH_DAY_LIST_MAX`, por hora. */
  items: MonthDayTurno[];
  /** Turnos del día que no entraron en `items`. */
  more: number;
};
export type AgendaMonthDayQueryInput = { dayKey: string; locationId?: string | null; pros?: string[]; noShow?: boolean };
