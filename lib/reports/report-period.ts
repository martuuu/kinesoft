/**
 * BC1 · Reportes · período de `/reportes` (`?periodo=mes|trimestre|anio|rango&fecha=…&desde=…&hasta=…&pro=…`).
 *
 * Puro y client-safe: sin DB y sin reloj propio. `todayKey` lo pasa el caller como `toARDateKey(now)` del server:
 * nunca el día del host (a las 23:30 AR un host UTC ya está en el día siguiente, y el «mes en curso» saltaría al otro).
 * Toda la aritmética va sobre `DayKey` con `lib/availability/day.ts` (UTC puro sobre etiquetas) y los instantes salen
 * de `dayWindow` (medianoche AR → la siguiente; AR no tiene DST). Tests: `tests/unit/rep-period.test.ts` en TZ=UTC y
 * TZ=America/Argentina/Buenos_Aires.
 *
 * «Período anterior de igual largo» (diseño C-REP):
 *   - mes / trimestre / año → el mes / trimestre / año CALENDARIO previo (mismo criterio que `revenuePeriod` del
 *     Inicio y que Caja: «vs. el mes pasado»). Octubre (31) contra septiembre (30) es lo que espera un consultorio;
 *     «los 31 días antes del 1-oct» cortaría agosto y no lo reconoce nadie.
 *   - rango → los N días inmediatamente antes (N = largo del rango, inclusive).
 * Un período EN CURSO se compara contra el anterior COMPLETO (como el Inicio); la UI lo aclara con `isCurrent`.
 */
import type { DayKey } from "@/lib/availability/types";
import { addDays, dayKeyDiff, dayWindow, isDayKey } from "@/lib/availability/day";
import {
  REPORTS_PATH,
  REPORT_MAX_RANGE_DAYS,
  REPORT_PERIOD_KINDS,
  type ReportPeriod,
  type ReportPeriodKind,
  type ReportPeriodWire,
  type ReportSearchParams,
  type ReportSpan,
  type ReportSpanWire,
} from "@/lib/reports/report-types";

type SearchParamsLike = URLSearchParams | Readonly<Record<string, string | readonly string[] | undefined>> | null | undefined;

function firstParam(sp: SearchParamsLike, key: string): string | undefined {
  if (!sp) return undefined;
  if (sp instanceof URLSearchParams) return sp.get(key) ?? undefined;
  const v = sp[key];
  return typeof v === "string" ? v : Array.isArray(v) && typeof v[0] === "string" ? v[0] : undefined;
}

const MONTH_KEY_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Un cuid mide 25; 64 corta cualquier basura antes de que llegue a una sentencia (como `parseOccupancyParams`). */
const MAX_PRO_LEN = 64;

function dayParam(raw: string | undefined): DayKey | null {
  const v = raw?.trim();
  if (!v) return null;
  if (isDayKey(v)) return v;
  if (MONTH_KEY_RE.test(v)) return `${v}-01`;
  return null;
}

/**
 * `searchParams` de Next o un `URLSearchParams` → parámetros válidos. Lo inválido queda `null` y no tira: una URL vieja
 * o tipeada a mano abre el mes en curso. `periodo` desconocido → mes. Repetidos → el primero.
 */
export function parseReportSearchParams(sp: SearchParamsLike): ReportSearchParams {
  const rawPeriod = firstParam(sp, "periodo");
  const period: ReportPeriodKind = (REPORT_PERIOD_KINDS as readonly string[]).includes(rawPeriod ?? "")
    ? (rawPeriod as ReportPeriodKind)
    : "mes";
  const pro = firstParam(sp, "pro")?.trim();
  return {
    period,
    date: dayParam(firstParam(sp, "fecha")),
    from: dayParam(firstParam(sp, "desde")),
    to: dayParam(firstParam(sp, "hasta")),
    pro: pro && pro.length <= MAX_PRO_LEN ? pro : null,
  };
}

/** Link de `/reportes`. Round-trip con `parseReportSearchParams`; el default (mes en curso, sin filtro) es la ruta pelada. */
export function reportHref(p: ReportSearchParams): string {
  const q = new URLSearchParams();
  if (p.period !== "mes") q.set("periodo", p.period);
  if (p.period === "rango") {
    if (p.from) q.set("desde", p.from);
    if (p.to) q.set("hasta", p.to);
  } else if (p.date) {
    q.set("fecha", p.date);
  }
  if (p.pro) q.set("pro", p.pro);
  const s = q.toString();
  return s ? `${REPORTS_PATH}?${s}` : REPORTS_PATH;
}

// ─── Aritmética de calendario sobre etiquetas ────────────────────────────────

/** "YYYY-MM-01" del mes de `dayKey` desplazado `delta` meses (cruza años). */
function monthStart(dayKey: DayKey, delta = 0): DayKey {
  const y = Number(dayKey.slice(0, 4));
  const m = Number(dayKey.slice(5, 7));
  const abs = y * 12 + (m - 1) + delta;
  const ny = Math.floor(abs / 12);
  return `${String(ny).padStart(4, "0")}-${String(abs - ny * 12 + 1).padStart(2, "0")}-01`;
}

function span(fromKey: DayKey, toKey: DayKey): ReportSpan {
  return {
    fromKey,
    toKey,
    start: dayWindow(fromKey).start,
    end: dayWindow(toKey).end,
    days: dayKeyDiff(fromKey, toKey) + 1,
  };
}

/** Período calendario (mes/trimestre/año) que contiene `anchor`, desplazado `delta` períodos. */
function calendarSpan(kind: Exclude<ReportPeriodKind, "rango">, anchor: DayKey, delta: number): ReportSpan {
  const months = kind === "mes" ? 1 : kind === "trimestre" ? 3 : 12;
  const m = Number(anchor.slice(5, 7)) - 1;
  // Primer mes del período que contiene el ancla: enero para el año, el del trimestre para el trimestre.
  const first = monthStart(anchor, -(m % months) + delta * months);
  return span(first, addDays(monthStart(first, months), -1));
}

const MONTH_NAMES = [
  "Enero",
  "Febrero",
  "Marzo",
  "Abril",
  "Mayo",
  "Junio",
  "Julio",
  "Agosto",
  "Septiembre",
  "Octubre",
  "Noviembre",
  "Diciembre",
] as const;
const QUARTER_ORDINALS = ["1.er", "2.º", "3.er", "4.º"] as const;

/** "dd/mm/aaaa" de la etiqueta, sin `toLocale*` (no depende del ICU ni del TZ del proceso). */
function shortDate(k: DayKey): string {
  return `${k.slice(8, 10)}/${k.slice(5, 7)}/${k.slice(0, 4)}`;
}

function labelFor(kind: ReportPeriodKind, s: ReportSpan): string {
  const year = s.fromKey.slice(0, 4);
  const month = Number(s.fromKey.slice(5, 7));
  switch (kind) {
    case "mes":
      return `${MONTH_NAMES[month - 1]} ${year}`;
    case "trimestre":
      return `${QUARTER_ORDINALS[Math.floor((month - 1) / 3)]} trimestre ${year}`;
    case "anio":
      return `Año ${year}`;
    case "rango":
      return `${shortDate(s.fromKey)} – ${shortDate(s.toKey)}`;
  }
}

// ─── Período ─────────────────────────────────────────────────────────────────

/**
 * Período efectivo de la página y del Excel (los dos lo arman igual: mismo `todayKey`, mismos parámetros).
 *   - mes / trimestre / año: el que contiene `fecha` (o hoy).
 *   - rango: `desde`..`hasta` inclusive; invertido se da vuelta; más de 366 días se recorta desde `hasta` (lo
 *     reciente es lo que se mira) y queda `clamped`. Con un extremo faltante cae al mes del que vino (o al de hoy).
 */
export function reportPeriodFor(params: ReportSearchParams, todayKey: DayKey): ReportPeriod {
  if (params.period === "rango" && params.from && params.to) {
    let [from, to] = params.from <= params.to ? [params.from, params.to] : [params.to, params.from];
    let clamped = false;
    if (dayKeyDiff(from, to) + 1 > REPORT_MAX_RANGE_DAYS) {
      from = addDays(to, -(REPORT_MAX_RANGE_DAYS - 1));
      clamped = true;
    }
    const cur = span(from, to);
    const n = cur.days;
    const previous = span(addDays(from, -n), addDays(from, -1));
    const nextFrom = addDays(to, 1);
    return {
      ...cur,
      kind: "rango",
      label: labelFor("rango", cur),
      isCurrent: from <= todayKey && todayKey <= to,
      clamped,
      previous,
      navPrev: { period: "rango", date: null, from: previous.fromKey, to: previous.toKey, pro: params.pro },
      navNext:
        nextFrom > todayKey ? null : { period: "rango", date: null, from: nextFrom, to: addDays(to, n), pro: params.pro },
    };
  }

  const kind: Exclude<ReportPeriodKind, "rango"> = params.period === "rango" ? "mes" : params.period;
  const anchor = (params.period === "rango" ? (params.from ?? params.to) : params.date) ?? todayKey;
  const cur = calendarSpan(kind, anchor, 0);
  const previous = calendarSpan(kind, anchor, -1);
  const next = calendarSpan(kind, anchor, 1);
  return {
    ...cur,
    kind,
    label: labelFor(kind, cur),
    isCurrent: cur.fromKey <= todayKey && todayKey <= cur.toKey,
    clamped: false,
    previous,
    navPrev: { period: kind, date: previous.fromKey, from: null, to: null, pro: params.pro },
    navNext: next.fromKey > todayKey ? null : { period: kind, date: next.fromKey, from: null, to: null, pro: params.pro },
  };
}

function spanWire(s: ReportSpan): ReportSpanWire {
  const { start, end, ...rest } = s;
  return { ...rest, startIso: start.toISOString(), endIso: end.toISOString() };
}

/** Para el cliente (barra de filtros) y el encabezado del Excel: los instantes en ISO. */
export function reportPeriodWire(p: ReportPeriod): ReportPeriodWire {
  const { start, end, previous, ...rest } = p;
  return { ...rest, startIso: start.toISOString(), endIso: end.toISOString(), previous: spanWire(previous) };
}
