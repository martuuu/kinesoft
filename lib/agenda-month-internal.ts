import "server-only";
/**
 * CF2 (§29 D-CF2-7, brief A.4) — resumen del Mes de la agenda, en UNA tx que abre el caller (`getAgendaMonthSummary`
 * o el loader de la página con `view=month`).
 *
 *   1. `loadAvailabilityInputs(…, rangesOnly: true)`: plantillas, excepciones y bloqueos (lo único que lee
 *      `dayLockState`), sin turnos/servicios/coberturas → 6-7 sentencias.
 *   2. `tx.booking.findMany` con 3 columnas: tenant, rango, sin cancelados, sede con la regla de `listAgendaBookings`
 *      (`lib/bookings.ts`: la principal incluye los turnos con `locationId` null; una sede ajena no matchea nada).
 *   3. `aggregateMonthSummary` (puro): cuenta por día AR (`dayKeyOf`, nunca el día del host: en Vercel un turno de
 *      las 23:30 AR cae al día siguiente en UTC) y pone el candado por profesional.
 *
 * CF5-MES (cf5-design-mes §2): con `include` el mismo `findMany` del paso 2 suma columnas para «Carga»
 * (`aggregateMonthLoad`, +0 sentencias) o «Turnos» (`pickMonthTurnos` + nombres de los elegidos, +1). Y
 * `loadAgendaMonthDayListInTx` arma la lista de un día (≤ 3 sentencias) con la misma regla de sede y de reservas
 * vencidas (`monthLocationWhere` / `monthBookingsWhere`, una sola fuente).
 *
 * Por qué Prisma + JS y no un GROUP BY: con el volumen del fixture de la Secretaria (~1.000 turnos/mes) la query de
 * 3 columnas por el índice (tenantId, scheduledFor) es barata y agrupar en JS es trivial; si en volumen dbMs > 40 ms,
 * se pasa a GROUP BY raw (brief A.4). Lo mide el escenario `g.getAgendaMonthSummary` de agenda-multi.perf.
 */
import type { BookingStatus, Prisma } from "@prisma/client";
import type { DbClient } from "@/lib/rls";
import type { Actor } from "@/lib/session";
import { loadAvailabilityInputs } from "@/lib/availability-loader";
import { dayKeyOf, dayKeyRange, dayWindow } from "@/lib/availability/day";
import { dayLockState, type RangesInput } from "@/lib/availability/ranges";
import type { DayKey } from "@/lib/availability/types";
import {
  MONTH_DAY_LIST_MAX,
  MONTH_TURNOS_PER_DAY,
  type AgendaMonthDay,
  type AgendaMonthDayList,
  type AgendaMonthSummary,
  type MonthLockCode,
} from "@/lib/agenda-month-types";
import type { AgendaMonthDayQueryParsed, AgendaMonthQueryParsed } from "@/lib/agenda-month-schemas";
import { aggregateMonthLoad } from "@/lib/agenda-month-load";
import {
  buildMonthDayList,
  buildMonthTurnos,
  pickMonthTurnos,
  type MonthPatientNames,
} from "@/lib/agenda-month-turnos";
import { notLapsedPublicHoldWhere } from "@/lib/booking-visibility";

/** Lo que `aggregateMonthSummary` necesita de cada turno (el select de la query 2). */
export type MonthBookingRow = { practitionerId: string; scheduledFor: Date; status: BookingStatus };

/**
 * Puro. `input` = lo que cargó el loader (solo se leen franjas, excepciones y bloqueos); `bookings` = los turnos del
 * rango (los cancelados se descartan acá también, como red: la query ya los saca).
 *
 * Profesionales = los de `input.templates` (reservables, con franjas o con la red de seguridad) ∪ los que tienen turnos
 * en el rango. Uno con turnos que NO está en `templates` (suspendido, Secretaria con turnos viejos) no tiene franjas:
 * va `x` todos los días, en vez de `dayLockState(pid)` — que para un id fuera de `templates` aplica la red de seguridad
 * lun-sáb y lo pintaría «abierto». Así `aggregateDayLock` lo ignora, igual que la Semana (que no le trae candado).
 */
export function aggregateMonthSummary(
  input: RangesInput,
  bookings: ReadonlyArray<MonthBookingRow>,
  q: AgendaMonthQueryParsed
): AgendaMonthSummary {
  const keys = dayKeyRange(q.from, q.to);
  const counts = new Map<DayKey, Map<string, [number, number]>>();
  for (const k of keys) counts.set(k, new Map());

  const inTemplates = new Set(input.templates.map((t) => t.practitionerId));
  const withBookingsOnly = new Set<string>();
  for (const b of bookings) {
    if (b.status === "CANCELLED") continue;
    // Día AR del instante (`dayKeyOf` → `toARDateKey`), nunca `toISOString().slice(0,10)` del host.
    const perDay = counts.get(dayKeyOf(b.scheduledFor));
    if (!perDay) continue; // fuera del rango pedido
    const c = perDay.get(b.practitionerId) ?? [0, 0];
    c[0]++;
    if (b.status === "NO_SHOW") c[1]++;
    perDay.set(b.practitionerId, c);
    if (!inTemplates.has(b.practitionerId)) withBookingsOnly.add(b.practitionerId);
  }
  // Orden estable: el de `templates` (createdAt del loader) y después los que solo tienen turnos, por id.
  const extra = [...withBookingsOnly].sort();
  const opts = { locationId: q.locationId };

  const days = keys.map((k): AgendaMonthDay => {
    const day: AgendaMonthDay = { k };
    const perDay = counts.get(k)!;
    if (perDay.size > 0) day.c = Object.fromEntries(perDay);
    const l: Record<string, MonthLockCode> = {};
    const d: Record<string, string> = {};
    for (const t of input.templates) {
      const s = dayLockState(t.practitionerId, k, input, opts);
      if (s.status === "open") continue;
      l[t.practitionerId] = s.status === "partial" ? "p" : s.reason === "sin-franjas" ? "x" : "l";
      if (s.detail) d[t.practitionerId] = s.detail;
    }
    for (const pid of extra) l[pid] = "x";
    if (Object.keys(l).length > 0) day.l = l;
    if (Object.keys(d).length > 0) day.d = d;
    return day;
  });
  return { from: q.from, to: q.to, locationId: q.locationId, days };
}

/**
 * Regla de sede de `listAgendaBookings` (`lib/bookings.ts`): la principal incluye los turnos con `locationId` null;
 * otra sede, solo la suya; una sede ajena no matchea nada porque el `tenantId` va a mano al lado. Una sola fuente
 * para el resumen y la lista del día ([CF5-MES32]: los conteos y la lista no pueden diferir por la sede).
 */
function monthLocationWhere(
  locationId: string | null,
  primaryLocationId: string | null
): Prisma.BookingWhereInput {
  if (locationId == null) return {};
  return locationId === primaryLocationId ? { OR: [{ locationId }, { locationId: null }] } : { locationId };
}

/**
 * Turnos del rango que ve el Mes (los tres modos y la lista del día, [CF5-MES31]): tenant a mano, sin cancelados, sede
 * con `monthLocationWhere` y sin la reserva online vencida (CF4 E2, TPX: `notLapsedPublicHoldWhere`, el mismo
 * predicado que la Semana y Ocupación; una de menos de 25 min sí se ve).
 */
function monthBookingsWhere(
  tenantId: string,
  range: { from: string; to: string },
  locationWhere: Prisma.BookingWhereInput,
  now: Date
): Prisma.BookingWhereInput {
  return {
    tenantId,
    scheduledFor: { gte: dayWindow(range.from).start, lt: dayWindow(range.to).end },
    status: { not: "CANCELLED" },
    ...locationWhere,
    AND: [notLapsedPublicHoldWhere(now)],
  };
}

/**
 * Select de «Turnos» y de la lista del día: lo que pide `MonthTurnoRow` (`paymentStatus`/`idempotencyKey` son para el
 * flag «Pendiente» y no viajan). Lleva también lo de la base, porque en el resumen es la MISMA fila que cuenta.
 */
const TURNOS_SELECT = {
  id: true,
  practitionerId: true,
  scheduledFor: true,
  status: true,
  isOverbooked: true,
  patientId: true,
  guestName: true,
  paymentStatus: true,
  idempotencyKey: true,
} as const satisfies Prisma.BookingSelect;

/**
 * Nombres de los pacientes ELEGIDOS (no de todo el rango: no se leen nombres que no se ven). `tenantId` a mano: un
 * `patientId` que apuntara a otro consultorio (las FK saltean RLS) no trae nombre y el turno sale «Sin asignar». Sin
 * ids (todos invitados) no hay sentencia.
 */
async function loadMonthPatientNames(
  tx: DbClient,
  tenantId: string,
  patientIds: string[]
): Promise<MonthPatientNames> {
  if (patientIds.length === 0) return new Map();
  const patients = await tx.patient.findMany({
    where: { tenantId, id: { in: patientIds } },
    select: { id: true, firstName: true, lastName: true },
  });
  return new Map(patients.map((p) => [p.id, { firstName: p.firstName, lastName: p.lastName }]));
}

/**
 * Pasos 1-3 de la cabecera, dentro de la tx del caller. `q` ya validado con `AgendaMonthQuery`.
 *
 * CF5-MES (cf5-design-mes §2, presupuestos [CF5-MES28/29/36]): según `q.include`, el MISMO `booking.findMany` suma
 * columnas y los conteos de la base y el extra salen de la misma fila (coinciden por construcción):
 *   - sin `include`: el select de CF2 (3 columnas, sin `durationMin`: [CF2-MS17]). Cable y sentencias sin cambio.
 *   - «carga»: + `durationMin`, `isOverbooked` → `aggregateMonthLoad`. +0 sentencias (`intervalCaps` ya viene del
 *     loader con `rangesOnly`).
 *   - «turnos»: + lo de `MonthTurnoRow` → `pickMonthTurnos` → nombres SOLO de los elegidos (+1 sentencia, 0 si son
 *     todos invitados) → `buildMonthTurnos`.
 * Los `pros` de la selección NO filtran la query (la base cuenta a todos); un id ajeno simplemente no matchea filas
 * del tenant.
 */
export async function loadAgendaMonthSummaryInTx(
  tx: DbClient,
  actor: Pick<Actor, "tenantId">,
  q: AgendaMonthQueryParsed
): Promise<AgendaMonthSummary> {
  const tenantId = actor.tenantId;
  const locationId = q.locationId ?? null;
  const include = q.include ?? null;
  // 1. Franjas, excepciones y bloqueos (sede ajena → el loader no matchea nada: todo `x`).
  const input = await loadAvailabilityInputs(tx, {
    tenantId,
    from: q.from,
    to: q.to,
    ...(locationId ? { locationId } : {}),
    rangesOnly: true,
  });
  // 2. Turnos del rango. La principal sale del loader (`primaryLocationId`), sin otra sentencia.
  const where = monthBookingsWhere(tenantId, q, monthLocationWhere(locationId, input.primaryLocationId), new Date());
  const base = { from: q.from, to: q.to, locationId };

  if (include === "carga") {
    const rows = await tx.booking.findMany({
      where,
      select: { practitionerId: true, scheduledFor: true, status: true, durationMin: true, isOverbooked: true },
    });
    // `order = []`: los que solo tienen turnos van por id, el mismo orden que la base (nota de MES-L).
    return { ...aggregateMonthSummary(input, rows, base), m: aggregateMonthLoad(input, rows, base, []) };
  }

  if (include === "turnos") {
    const rows = await tx.booking.findMany({ where, select: TURNOS_SELECT });
    const sel = { pros: q.pros ?? [], noShow: q.noShow ?? true };
    const { picked, patientIds } = pickMonthTurnos(rows, { ...sel, from: q.from, to: q.to }, MONTH_TURNOS_PER_DAY);
    const names = await loadMonthPatientNames(tx, tenantId, patientIds);
    return { ...aggregateMonthSummary(input, rows, base), t: buildMonthTurnos(picked, names, sel) };
  }

  const rows = await tx.booking.findMany({
    where,
    select: { practitionerId: true, scheduledFor: true, status: true },
  });
  // 3. Puro.
  return aggregateMonthSummary(input, rows, base);
}

/**
 * CF5-MES (D-CF5-MES8, [CF5-MES35]): la lista completa de un día del Mes (mobile / panel del día), en la tx del caller
 * (`getAgendaMonthDayList`). ≤ 3 sentencias:
 *   1. la sede principal, SOLO si se pidió una sede (para la regla de `monthLocationWhere`);
 *   2. los turnos del día con el mismo where que el resumen (sede y reservas vencidas) y, acá sí, la selección en la
 *      query (`pros`, ausentes): no hay base que contar, así que no se leen filas que no se van a mostrar;
 *   3. los nombres de los primeros `MONTH_DAY_LIST_MAX` (0 si son todos invitados).
 * `more` cuenta lo que no entró: son filas ya leídas (un día de gimnasio lleno son ~300, ver [CF5-MES47]).
 */
export async function loadAgendaMonthDayListInTx(
  tx: DbClient,
  actor: Pick<Actor, "tenantId">,
  q: AgendaMonthDayQueryParsed
): Promise<AgendaMonthDayList> {
  const tenantId = actor.tenantId;
  const locationId = q.locationId ?? null;
  let primaryLocationId: string | null = null;
  if (locationId) {
    const primary = await tx.location.findFirst({ where: { tenantId, isPrimary: true }, select: { id: true } });
    primaryLocationId = primary?.id ?? null;
  }
  const where = monthBookingsWhere(
    tenantId,
    { from: q.dayKey, to: q.dayKey },
    monthLocationWhere(locationId, primaryLocationId),
    new Date()
  );
  const rows = await tx.booking.findMany({
    where: {
      ...where,
      ...(q.pros.length > 0 ? { practitionerId: { in: q.pros } } : {}),
      ...(q.noShow ? {} : { status: { notIn: ["CANCELLED", "NO_SHOW"] } }),
    },
    select: TURNOS_SELECT,
  });
  const sel = { pros: q.pros, noShow: q.noShow };
  const { patientIds } = pickMonthTurnos(rows, { ...sel, from: q.dayKey, to: q.dayKey }, MONTH_DAY_LIST_MAX);
  const names = await loadMonthPatientNames(tx, tenantId, patientIds);
  return buildMonthDayList(rows, names, { ...sel, dayKey: q.dayKey, locationId });
}
