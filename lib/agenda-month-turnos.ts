/**
 * CF5-MES · MES-T (cf5-design-mes §2, D-CF5-MES1/MES2/MES9): piezas PURAS del modo «Turnos» del Mes. Las usa el
 * server (`loadAgendaMonthSummaryInTx` con `include: "turnos"` y `loadAgendaMonthDayListInTx`); sin Prisma ni zod.
 *
 * Flujo del server, con una sola lectura de pacientes:
 *   1. `booking.findMany` del rango (la misma fila que cuenta la base: conteos y turnos coinciden por construcción),
 *      con el select de `MonthTurnoRow`.
 *   2. `pickMonthTurnos(rows, q, MONTH_TURNOS_PER_DAY)` → los elegidos por día y `patientIds` SOLO de esos.
 *   3. `tx.patient.findMany({ where: { tenantId, id: { in: patientIds } }, select: { id, firstName, lastName } })`
 *      (si `patientIds` está vacío —todos invitados— no se hace: 0 sentencias).
 *   4. `buildMonthTurnos(picked, names, q)`.
 *   La lista del día (mobile / panel) es lo mismo con `from = to = dayKey` y `perDay = MONTH_DAY_LIST_MAX` en el paso
 *   2 (para saber qué pacientes buscar) y `buildMonthDayList` en el 4, que además cuenta lo que no entró (`more`).
 *
 * Nombres (decisión de Martin, 10-nov, E4: «10:30 Martina G.» para quien ve la Semana): el nombre corto se arma ACÁ,
 * en el server, con `shortPatientName` (fuente única, `lib/patient-short-name.ts`). El apellido completo nunca entra
 * al cable, ni el `patientId` ([CF5-MES12] lo afirma sobre `JSON.stringify` del resultado entero).
 *
 * Orden: (minuto de pared AR, id). El id desempata dos turnos a la misma hora (sobreturno, gimnasio) para que la
 * celda del Mes y la lista del día muestren SIEMPRE los mismos tres, pida quien pida.
 */
import type { BookingStatus, PaymentStatus } from "@prisma/client";
import { isPublicReservation, isUnpaidPublicPending } from "@/lib/booking-capacity";
import { toARDateKey, toARMinutes } from "@/lib/datetime-ar";
import { shortPatientName } from "@/lib/patient-short-name";
import type { DayKey } from "@/lib/availability/types";
import {
  MONTH_DAY_LIST_MAX,
  MONTH_TURNO_NO_SHOW,
  MONTH_TURNO_OVERBOOKED,
  MONTH_TURNO_PENDING,
  type AgendaMonthDayList,
  type AgendaMonthTurnos,
  type MonthDayTurno,
  type MonthTurno,
} from "@/lib/agenda-month-types";

/**
 * Lo que estas funciones leen de cada turno (= el select de Booking del server en modo Turnos y en la lista del día).
 * `paymentStatus` e `idempotencyKey` están para el flag «pendiente» (ver `monthTurnoFlags`); no viajan al cliente.
 */
export type MonthTurnoRow = {
  id: string;
  practitionerId: string;
  scheduledFor: Date;
  status: BookingStatus;
  isOverbooked: boolean;
  patientId: string | null;
  guestName: string | null;
  paymentStatus: PaymentStatus;
  idempotencyKey: string;
};

/** Nombres de los pacientes elegidos, por id (el `findMany` del paso 3). */
export type MonthPatientNames = ReadonlyMap<string, { firstName: string; lastName: string }>;

/** Selección: `pros: []` = Todos (también los que no están en ninguna lista: suspendidos con turnos viejos). */
export type MonthTurnosSelection = { pros: readonly string[]; noShow: boolean };
export type MonthTurnosRangeQuery = MonthTurnosSelection & { from: DayKey; to: DayKey };
export type MonthDayListQuery = MonthTurnosSelection & { dayKey: DayKey; locationId: string | null };

const NO_ASSIGNED = "Sin asignar";

/** Día AR → índice desde `from`, sin `Date` del host (YYYY-MM-DD en UTC puro: sin horario de verano en AR). */
function dayIndex(from: DayKey, k: DayKey): number {
  return Math.round((Date.parse(`${k}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** Cancelados nunca (red: la query ya los saca); otro profesional o un ausente con `noShow:false`, tampoco. */
function selectionFilter(q: MonthTurnosSelection): (r: MonthTurnoRow) => boolean {
  const pros = q.pros.length > 0 ? new Set(q.pros) : null;
  return (r) =>
    r.status !== "CANCELLED" && (pros == null || pros.has(r.practitionerId)) && (q.noShow || r.status !== "NO_SHOW");
}

type Keyed = { r: MonthTurnoRow; min: number };
const byTimeThenId = (a: Keyed, b: Keyed) => a.min - b.min || (a.r.id < b.r.id ? -1 : a.r.id > b.r.id ? 1 : 0);

/** Eco de la selección: sin repetidos y ordenado (el cliente compara su selección con el eco para saber si es vieja). */
function echoPros(pros: readonly string[]): string[] {
  return [...new Set(pros)].sort();
}

/**
 * D-CF5-MES2/MES9: por cada día de `from..to` (AR), los primeros `perDay` turnos de la selección por (hora AR, id). El
 * tope se aplica DESPUÉS de filtrar: los profesionales no elegidos y los ausentes ocultos no le roban lugar a nadie.
 * `picked` va alineado con los días del rango (un día sin turnos = `[]`). `patientIds` = pacientes de los elegidos,
 * sin repetidos: el server busca nombres solo de lo que se va a ver (no viajan nombres que no se ven, ni se leen).
 */
export function pickMonthTurnos(
  rows: ReadonlyArray<MonthTurnoRow>,
  q: MonthTurnosRangeQuery,
  perDay: number
): { picked: MonthTurnoRow[][]; patientIds: string[] } {
  const nDays = dayIndex(q.from, q.to) + 1;
  const byDay: Keyed[][] = Array.from({ length: Math.max(0, nDays) }, () => []);
  const keep = selectionFilter(q);
  for (const r of rows) {
    if (!keep(r)) continue;
    // Día y minuto de pared AR (`lib/datetime-ar`): en Vercel (UTC) un turno de las 23:30 AR ya es el día siguiente.
    const i = dayIndex(q.from, toARDateKey(r.scheduledFor));
    if (i < 0 || i >= byDay.length) continue;
    byDay[i].push({ r, min: toARMinutes(r.scheduledFor) });
  }
  const patientIds = new Set<string>();
  const picked = byDay.map((list) => {
    const top = list.sort(byTimeThenId).slice(0, Math.max(0, perDay)).map((x) => x.r);
    for (const r of top) if (r.patientId) patientIds.add(r.patientId);
    return top;
  });
  return { picked, patientIds: [...patientIds] };
}

/**
 * Nombre corto del turno: paciente → `shortPatientName("firstName lastName")` («María González» → «María G.»; las
 * partículas en minúscula no dan inicial); invitado → `shortPatientName(guestName)`; si no, «Sin asignar».
 *
 * Bordes que se cubren a propósito para que el apellido NUNCA salga entero:
 *   - paciente sin nombre de pila (`firstName` vacío): `shortPatientName` devolvería la primera palabra del apellido
 *     entera; acá va solo su inicial («Z.»).
 *   - paciente que no vino en `names` (otro consultorio o borrado entre lecturas): «Sin asignar», no se inventa.
 */
export function monthTurnoName(
  row: Pick<MonthTurnoRow, "patientId" | "guestName">,
  names: MonthPatientNames
): string {
  if (row.patientId) {
    const n = names.get(row.patientId);
    if (!n) return NO_ASSIGNED;
    const first = n.firstName.trim();
    const last = n.lastName.trim();
    if (!first) return last ? `${last.charAt(0).toUpperCase()}.` : NO_ASSIGNED;
    return shortPatientName(`${first} ${last}`) || NO_ASSIGNED;
  }
  const guest = row.guestName?.trim();
  if (!guest) return NO_ASSIGNED;
  // CF5-ZF5 (ZM-3): el invitado es texto libre (`guestName`, ≤ 120). Tipeado «Pérez, Juan» (apellido primero, con
  // coma) salía «Pérez, J.»: el apellido viajaba entero a todos los roles. Se da vuelta a «Juan Pérez» → «Juan P.».
  // Solo en el Mes: `shortPatientName` lo usan Sala y la Pantalla y no se toca acá.
  // Una sola palabra («Pérez») NO se distingue de un nombre de pila y queda como está (decisión de Martin pendiente,
  // default: dejarla): en invitados el nombre corto depende de cómo lo tipeó la recepción.
  const comma = /^([^,]+),\s*(.+)$/.exec(guest);
  const ordered = comma ? `${comma[2].trim()} ${comma[1].trim()}` : guest;
  return shortPatientName(ordered) || NO_ASSIGNED;
}

/**
 * Bits del turno: 1 = ausente (`NO_SHOW`), 2 = pendiente, 4 = sobreturno (`isOverbooked`).
 *
 * «Pendiente» = el criterio del código para «Pendiente de pago» (`isUnpaidPublicPending`, `lib/booking-capacity.ts`;
 * lo mismo que rotula la Semana en `lib/agenda-filters.ts`): una reserva ONLINE del turnero (`isPublicReservation`:
 * con paciente y key `pub:`) en `PENDING` con el pago `UNPAID`/`FAILED`, es decir, retenida en la pasarela sin pagar.
 * NO es cualquier `PENDING`: el turno de recepción con invitado también nace `PENDING`/`UNPAID` y no espera ningún pago
 * online. Las vencidas (más de 25 min) ya no llegan: la query las saca con `notLapsedPublicHoldWhere`.
 */
export function monthTurnoFlags(row: MonthTurnoRow): number {
  let f = 0;
  if (row.status === "NO_SHOW") f |= MONTH_TURNO_NO_SHOW;
  if (
    isUnpaidPublicPending({
      status: row.status,
      paymentStatus: row.paymentStatus,
      publicReservation: isPublicReservation(row),
    })
  ) {
    f |= MONTH_TURNO_PENDING;
  }
  if (row.isOverbooked) f |= MONTH_TURNO_OVERBOOKED;
  return f;
}

/** Índice estable de profesionales por orden de aparición (hora): `p` corto, sin ids que no se usan. */
function proIndexer(): { p: string[]; index: (id: string) => number } {
  const p: string[] = [];
  const at = new Map<string, number>();
  return {
    p,
    index(id) {
      let i = at.get(id);
      if (i === undefined) {
        i = p.length;
        p.push(id);
        at.set(id, i);
      }
      return i;
    },
  };
}

/**
 * El extra `t` del resumen. `picked` = lo de `pickMonthTurnos` con el MISMO `q` (alineado con `from..to`); `names` =
 * los pacientes de su `patientIds`. Flags 0 se omite (`[min, nombre, pi]`): es lo normal y ahorra bytes del cable.
 */
export function buildMonthTurnos(
  picked: ReadonlyArray<ReadonlyArray<MonthTurnoRow>>,
  names: MonthPatientNames,
  q: MonthTurnosSelection
): AgendaMonthTurnos {
  const pros = proIndexer();
  const d = picked.map((list): MonthTurno[] | 0 => {
    if (list.length === 0) return 0;
    return list.map((r): MonthTurno => {
      const t = [toARMinutes(r.scheduledFor), monthTurnoName(r, names), pros.index(r.practitionerId)] as const;
      const f = monthTurnoFlags(r);
      return f ? [...t, f] : t;
    });
  });
  return { pros: echoPros(q.pros), ns: q.noShow, p: pros.p, d };
}

/**
 * Lista completa de un día (D-CF5-MES8: mobile y panel del día): hasta `MONTH_DAY_LIST_MAX` turnos de la selección por
 * (hora AR, id), con flags SIEMPRE (posicional fijo) y el id del turno para abrir el Día con `?open=`. `more` = turnos
 * de la selección ese día que no entraron. `rows` puede traer otros días: se filtran por `q.dayKey` (día AR).
 */
export function buildMonthDayList(
  rows: ReadonlyArray<MonthTurnoRow>,
  names: MonthPatientNames,
  q: MonthDayListQuery
): AgendaMonthDayList {
  const { picked } = pickMonthTurnos(rows, { ...q, from: q.dayKey, to: q.dayKey }, Number.MAX_SAFE_INTEGER);
  const all = picked[0] ?? [];
  const pros = proIndexer();
  const items = all
    .slice(0, MONTH_DAY_LIST_MAX)
    .map(
      (r): MonthDayTurno => [
        toARMinutes(r.scheduledFor),
        monthTurnoName(r, names),
        pros.index(r.practitionerId),
        monthTurnoFlags(r),
        r.id,
      ]
    );
  return {
    k: q.dayKey,
    locationId: q.locationId,
    pros: echoPros(q.pros),
    ns: q.noShow,
    p: pros.p,
    items,
    more: Math.max(0, all.length - items.length),
  };
}
