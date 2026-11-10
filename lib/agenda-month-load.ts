/**
 * CF5-MES (cf5-design-mes §1 D-CF5-MES3..6, §2) — «Carga» del Mes: cuánto de lo disponible está ocupado, por día y por
 * profesional. Puro y apto cliente (sin Prisma, sin `server-only`, sin reloj): lo llama el server del Mes
 * (`loadAgendaMonthSummaryInTx` con `include: "carga"`) y lo puede reusar C-REP (Reportes) con la misma fórmula.
 *
 * La fórmula (D-CF5-MES3, decisión de Martin; una sola fuente acá):
 *   • % ocupado = minutos ocupados / minutos disponibles. La vista agrega varios profesionales como Σ ocupados /
 *     Σ disponibles (no promedio de %), así que viajan MINUTOS ENTEROS, no porcentajes.
 *   • Disponibles = las franjas del día después de la excepción y los bloqueos, en la sede elegida: es
 *     `workingRanges` del motor tal cual (plantilla o red de seguridad, excepción, bloqueos y sede). No se duplica
 *     nada de eso acá: si el motor cambia, la Carga cambia con él (lo cuida [CF5-MES28] contra `getAgendaAvailability`).
 *   • Ocupados, por profesional:
 *       – con tope «N turnos cada X min» (`intervalCaps`, C-AS3): cada intervalo X alineado a la hora AR aporta
 *         min(1, turnos que EMPIEZAN en él / N) × su parte dentro de las franjas. Es la misma regla que usa el tope
 *         (`lib/availability/interval-cap.ts`: cuentan los que empiezan, no los que solapan), así «lleno» en el Mes
 *         quiere decir lo mismo que «lleno» en el modal y en el turnero; la duración del turno no entra.
 *       – sin tope: el tiempo cubierto por al menos un turno, dentro de las franjas (unión, no suma: dos turnos
 *         pisados a las 9 son 60 min, no 120). D-CF5-MES4: un servicio con cupo (`maxConcurrent`) sin tope se mide
 *         por tiempo; para medir por cupo se configura el tope.
 *   • Nunca pasa de 100 % (`busy ≤ avail`): los sobreturnos van a un contador aparte (`over`, el ▲ de la vista) y NO
 *     ocupan. Sobreturno = turno que empieza fuera de las franjas (incluido un día sin franjas: «▲ 3 fuera de
 *     horario», D-CF5-MES5), o el exceso del tope en su intervalo, o (sin tope) uno marcado `isOverbooked`.
 *     Con tope, un intervalo aporta max(empiezan − N, marcados) sobreturnos: cada turno cuenta una sola vez (un
 *     `isOverbooked` del 3.º de un tope 2 no se cuenta dos veces) y un marcado que quedó dentro del tope porque se
 *     canceló otro (marca vieja) sigue en el ▲, que es lo que el staff confirmó al crearlo.
 *   • Universo: cuentan los que retienen cupo. Atendidos y ausentes sí (ocuparon el horario, D-CF5-MES9); cancelados
 *     no (se descartan acá también, como red); las reservas online vencidas las saca el server en la query
 *     (`notLapsedPublicHoldWhere`), igual que la base del Mes: esta función recibe las filas ya filtradas.
 *   • El tope que se aplica es el de HOY para todo el mes (D-CF5-MES6): `intervalCaps` no tiene historia.
 *
 * Día y minuto de pared: del instante, contra la medianoche AR de cada día del rango (`dayWindow` de
 * `lib/availability/day.ts`), nunca `getDay/getHours` del host (en Vercel, UTC, un turno de las 23:30 AR cae al día
 * siguiente). Por qué no `dayKeyOf` + `minuteInDay` por turno: son un `Intl.formatToParts` y un parseo de fecha por
 * fila; con 8 × 42 × 10 turnos ([CF5-MES10], presupuesto 16 ms de CPU) esos dos solos se comían el presupuesto. Se
 * usan los 42 inicios de día ya calculados y la misma premisa que `day.ts` (Argentina sin DST: todo día AR dura
 * 24 h), con una corrección contra los inicios reales por si algún día no la cumple.
 * Un turno que cruza la medianoche se recorta a 1440: lo que cae del otro lado no se le carga al día siguiente
 * (ese día no lo tiene entre sus turnos; contarlo ahí rompería la paridad con los conteos de la base).
 */
import { dayKeyRange, dayWindow } from "@/lib/availability/day";
import { workingRanges, type RangesInput } from "@/lib/availability/ranges";
import { MINUTES_PER_DAY, type AvailabilityInput, type DayKey } from "@/lib/availability/types";
import type { IntervalCap } from "@/lib/availability/interval-cap";
import type { AgendaMonthCarga, MonthLoadCell } from "@/lib/agenda-month-types";

/** Lo que lee la Carga del input del loader (`loadAvailabilityInputs(…, rangesOnly: true)` ya trae `intervalCaps`). */
export type MonthLoadInput = RangesInput & Pick<AvailabilityInput, "intervalCaps">;

/** Lo que la Carga necesita de cada turno: el select de la base + `durationMin` e `isOverbooked` (0 sentencias nuevas). */
export type MonthLoadBooking = {
  practitionerId: string;
  scheduledFor: Date;
  /** `BookingStatus` de Prisma (string para no arrastrar `@prisma/client` al cliente). */
  status: string;
  durationMin: number;
  isOverbooked?: boolean;
};

/** Pedido ya validado (el mismo `from`/`to`/`locationId` de la base). */
export type MonthLoadQuery = { from: DayKey; to: DayKey; locationId?: string | null };

/** Tramo de un turno en minutos de pared de SU día AR: `[inicio, fin, sobreturno marcado?]` (fin puede pasar de 1440). */
export type MonthLoadSpan = readonly [startMin: number, endMin: number, overbooked?: boolean];

/** Franja en minutos de pared (alcanza con `ScheduleRange`; la sede no importa para medir). */
type MinuteRange = { startMin: number; endMin: number };

const DAY_MS = MINUTES_PER_DAY * 60_000;
const NO_SPANS: ReadonlyArray<MonthLoadSpan> = [];
const NO_RANGES: ReadonlyArray<MinuteRange> = [];

/**
 * Unión de las franjas en el tiempo, ordenada y recortada a [0, 1440). `workingRanges` fusiona solo dentro de la
 * MISMA sede (el turno lleva sede); sin filtro de sede, dos sedes con horarios pisados (mal cargadas, pero posibles)
 * sumarían dos veces el mismo minuto y podrían dar más de 100 %. Para medir minutos importa el tiempo, no la sede.
 */
function unionRanges(ranges: ReadonlyArray<MinuteRange>): MinuteRange[] {
  const valid = ranges
    .map((r) => ({ startMin: Math.max(0, r.startMin), endMin: Math.min(MINUTES_PER_DAY, r.endMin) }))
    .filter((r) => r.startMin < r.endMin)
    .sort((a, b) => a.startMin - b.startMin);
  const out: MinuteRange[] = [];
  for (const r of valid) {
    const last = out[out.length - 1];
    if (last && r.startMin <= last.endMin) last.endMin = Math.max(last.endMin, r.endMin);
    else out.push(r);
  }
  return out;
}

/** Minutos de `[s, e)` que caen dentro de la unión `open`. */
function overlapWith(open: ReadonlyArray<MinuteRange>, s: number, e: number): number {
  let n = 0;
  for (const r of open) {
    if (r.startMin >= e) break;
    const lo = Math.max(s, r.startMin);
    const hi = Math.min(e, r.endMin);
    if (lo < hi) n += hi - lo;
  }
  return n;
}

/** ¿Empieza dentro de alguna franja? (semiabierta: a las 13:00 con franja hasta las 13 ya está afuera). */
function startsInside(open: ReadonlyArray<MinuteRange>, s: number): boolean {
  for (const r of open) {
    if (s < r.startMin) return false;
    if (s < r.endMin) return true;
  }
  return false;
}

/**
 * Carga de UN profesional en UN día: `[disponibles, ocupados, sobreturnos?]` en minutos enteros (`over` omitido si
 * es 0, como el resto del cable). `ranges` = `workingRanges` del día (ya con excepción, bloqueos y sede); `spans` =
 * sus turnos que retienen cupo, en minutos de pared del día; `cap` = su tope efectivo o null. Ver la cabecera.
 * Invariante: `0 ≤ busy ≤ avail` (lo fija la propiedad de [CF5-MES7]).
 */
export function practitionerDayLoad(
  ranges: ReadonlyArray<MinuteRange>,
  spans: ReadonlyArray<MonthLoadSpan>,
  cap: IntervalCap | null
): MonthLoadCell {
  const open = unionRanges(ranges);
  let availRaw = 0;
  for (const r of open) availRaw += r.endMin - r.startMin;
  let over = 0;
  let busyRaw = 0;

  if (cap != null) {
    // Por intervalo alineado a la hora AR: [empiezan dentro de franja, de esos, marcados `isOverbooked`]. La
    // medianoche AR está alineada a la hora y X ∈ {15, 30, 60} divide 60: el intervalo del minuto s es
    // floor(s / X), lo mismo que `arIntervalWindow` (que también descarta los segundos).
    const X = cap.intervalMin;
    const byInterval = new Map<number, [number, number]>();
    for (const [s, , flagged] of spans) {
      if (!startsInside(open, s)) {
        over++;
        continue;
      }
      const i = Math.floor(s / X);
      const c = byInterval.get(i) ?? [0, 0];
      c[0]++;
      if (flagged) c[1]++;
      byInterval.set(i, c);
    }
    byInterval.forEach(([k, flagged], i) => {
      const extra = Math.max(k - cap.count, flagged);
      over += extra;
      const part = overlapWith(open, i * X, (i + 1) * X);
      busyRaw += Math.min(1, (k - extra) / cap.count) * part;
    });
  } else {
    // Unión de los tramos que cuentan, recortados a la medianoche, y después su parte dentro de las franjas.
    const counted: MinuteRange[] = [];
    for (const [s, e, flagged] of spans) {
      if (flagged || !startsInside(open, s)) {
        over++;
        continue;
      }
      counted.push({ startMin: s, endMin: Math.min(e, MINUTES_PER_DAY) });
    }
    for (const r of unionRanges(counted)) busyRaw += overlapWith(open, r.startMin, r.endMin);
  }

  const avail = Math.round(availRaw);
  // El redondeo a minutos enteros es el único lugar donde busy podría pasar a avail por medio minuto: se recorta.
  const busy = Math.min(avail, Math.round(busyRaw));
  return over > 0 ? [avail, busy, over] : [avail, busy];
}

/**
 * Carga del rango `q.from..q.to` para el cable del Mes (`AgendaMonthSummary.m`).
 *
 * `p` = los profesionales de `input.templates` (en ese orden, el del loader) y después los que solo tienen turnos en el
 * rango (suspendidos, una Secretaria con turnos viejos), ordenados por su posición en `order` y, los que no están ahí,
 * por id (con `order = []` es el mismo orden que la base, `aggregateMonthSummary`). Uno que no está en `templates`
 * NO tiene franjas: `workingRanges` le aplicaría la red de seguridad lun-sáb y le inventaría disponibilidad, así que
 * todos sus turnos van a `over` (`[0, 0, n]`), igual que la base le pone `x`.
 *
 * `d` alineado con los días de `from` a `to`; cada día alineado con `p`. `0` = vacío: un profesional sin franjas y
 * sin turnos ese día, o un día donde todos están vacíos (D-CF5-MES5: sin %, la vista pinta el glifo de la base).
 */
export function aggregateMonthLoad(
  input: MonthLoadInput,
  rows: ReadonlyArray<MonthLoadBooking>,
  q: MonthLoadQuery,
  order: ReadonlyArray<string>
): AgendaMonthCarga {
  const keys = dayKeyRange(q.from, q.to);
  const nDays = keys.length;
  if (nDays === 0) return { p: [], d: [] };
  const starts = keys.map((k) => dayWindow(k).start.getTime());
  const t0 = starts[0];
  const tEnd = starts[nDays - 1] + DAY_MS;

  const tplIds: string[] = [];
  const inTemplates = new Set<string>();
  for (const t of input.templates) {
    if (inTemplates.has(t.practitionerId)) continue;
    inTemplates.add(t.practitionerId);
    tplIds.push(t.practitionerId);
  }

  // Tramos por profesional y por día (índice en `keys`).
  const byPro = new Map<string, Array<MonthLoadSpan[] | undefined>>();
  for (const b of rows) {
    if (b.status === "CANCELLED") continue;
    const t = b.scheduledFor.getTime();
    if (!(t >= t0 && t < tEnd)) continue; // fuera del rango pedido (o fecha inválida)
    let di = Math.floor((t - t0) / DAY_MS);
    // Red por si algún día AR no durara 24 h (ver cabecera): se ajusta contra los inicios reales.
    while (di > 0 && t < starts[di]) di--;
    while (di < nDays - 1 && t >= starts[di + 1]) di++;
    const s = (t - starts[di]) / 60_000;
    let perDay = byPro.get(b.practitionerId);
    if (!perDay) {
      perDay = new Array<MonthLoadSpan[] | undefined>(nDays);
      byPro.set(b.practitionerId, perDay);
    }
    (perDay[di] ??= []).push([s, s + Math.max(0, b.durationMin), b.isOverbooked === true]);
  }

  const rank = new Map<string, number>();
  order.forEach((id, i) => {
    if (!rank.has(id)) rank.set(id, i);
  });
  const extras = [...byPro.keys()]
    .filter((id) => !inTemplates.has(id))
    .sort((a, b) => {
      const ra = rank.get(a) ?? Infinity;
      const rb = rank.get(b) ?? Infinity;
      if (ra !== rb) return ra < rb ? -1 : 1;
      return a < b ? -1 : a > b ? 1 : 0;
    });
  const p = [...tplIds, ...extras];
  const caps = input.intervalCaps ?? {};
  const opts = { locationId: q.locationId ?? null };

  const d = keys.map((k, di): Array<MonthLoadCell | 0> | 0 => {
    let any = false;
    const row = p.map((pid, pi): MonthLoadCell | 0 => {
      const spans = byPro.get(pid)?.[di] ?? NO_SPANS;
      const ranges = pi < tplIds.length ? workingRanges(pid, k, input, opts) : NO_RANGES;
      if (ranges.length === 0 && spans.length === 0) return 0;
      const c = practitionerDayLoad(ranges, spans, caps[pid] ?? null);
      if (c[0] === 0 && c[1] === 0 && c[2] == null) return 0;
      any = true;
      return c;
    });
    return any ? row : 0;
  });
  return { p, d };
}
