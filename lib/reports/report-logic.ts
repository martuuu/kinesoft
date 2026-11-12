/**
 * BC1 · Reportes · proyección PURA (sin DB, sin reloj, client-safe). La usan los loaders `lib/reports/*-internal.ts`
 * (REP-Q1/Q2/Q3), la página (REP-U) y el Excel (REP-R / `xlsx-internal.ts`): una sola proyección para que la página y
 * el archivo digan lo mismo (C-REP5, «mismos loaders y proyección que la página»).
 *
 * Lo que NO va acá: la plata de Caja. Montos cobrados, reparto y medios de pago salen de `lib/caja-logic.ts`
 * (`settleRevenueShares` / `methodBreakdown` / `projectCajaForScope`) tal cual (C-REP2): acá solo se compara y se
 * proyecta lo que ellas devuelven. Tests: `tests/unit/rep-logic.test.ts`.
 */
import type { DayKey, Dow } from "@/lib/availability/types";
import { dayKeyDiff, dayKeyRange } from "@/lib/availability/day";
import {
  REPORT_AGING_MAX_DAYS,
  REPORT_WEEKDAY_ORDER,
  type ReportAgingBucket,
  type ReportComparison,
  type ReportOpsScope,
  type ReportOutcome,
  type ReportOutcomeCounts,
  type ReportReceivablesScope,
  type ReportSeriesGranularity,
  type ReportSpan,
} from "@/lib/reports/report-types";
import type { RevenueScope } from "@/lib/dashboard-revenue";

// ─── Agregados y porcentajes ─────────────────────────────────────────────────

/** Suma entera (centavos o conteos). */
export function sumBy<T>(rows: readonly T[], pick: (r: T) => number): number {
  let n = 0;
  for (const r of rows) n += pick(r);
  return n;
}

/** % entero de `part` sobre `total`; null sin base (la UI muestra «—», no «0 %»). */
export function pctOf(part: number, total: number): number | null {
  return total > 0 ? Math.round((part / total) * 100) : null;
}

/** % de cambio contra el anterior, entero; null si el anterior fue 0 (mismo criterio que `summarizeRevenue`). */
export function deltaPct(current: number, previous: number): number | null {
  return previous ? Math.round(((current - previous) / previous) * 100) : null;
}

export function compareValues(current: number, previous: number): ReportComparison {
  return { current, previous, delta: current - previous, deltaPct: deltaPct(current, previous) };
}

/**
 * Participaciones en % enteros que suman EXACTO 100 (resto mayor; empate → el primero). Todo en 0 → todos 0. Sin
 * esto, tres tercios redondeados dan 99 y la barra apilada queda corta (o 101 y se sale).
 */
export function sharesOf(values: readonly number[]): number[] {
  const total = sumBy(values, (v) => Math.max(0, v));
  if (total <= 0) return values.map(() => 0);
  const raw = values.map((v) => (Math.max(0, v) / total) * 100);
  const out = raw.map(Math.floor);
  let left = 100 - sumBy(out, (v) => v);
  const order = raw.map((r, i) => ({ i, rem: r - Math.floor(r) })).sort((a, b) => b.rem - a.rem || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    out[i] += 1;
    left -= 1;
  }
  return out;
}

// ─── Turnos y ausentismo ─────────────────────────────────────────────────────

export function emptyOutcomeCounts(): ReportOutcomeCounts {
  return { done: 0, missed: 0, upcoming: 0, cancelled: 0 };
}

/**
 * Suma un resultado. Recibe lo que devuelve `bookingOutcome` (`lib/dashboard-logic.ts`; `null` = no cuenta) o
 * `"cancelled"`, que el reporte cuenta aparte (sin reservas `pub:` impagas que nunca tuvieron un cobro: eso lo filtra
 * la sentencia de REP-Q2). Devuelve un objeto nuevo.
 */
export function addOutcome(c: ReportOutcomeCounts, outcome: ReportOutcome | null, n = 1): ReportOutcomeCounts {
  if (outcome == null) return c;
  return { ...c, [outcome]: c[outcome] + n };
}

export function sumOutcomes(rows: readonly ReportOutcomeCounts[]): ReportOutcomeCounts {
  const out = emptyOutcomeCounts();
  for (const r of rows) {
    out.done += r.done;
    out.missed += r.missed;
    out.upcoming += r.upcoming;
    out.cancelled += r.cancelled;
  }
  return out;
}

/**
 * Ausentismo = ausentes / (realizados + ausentes). Ni los futuros ni los cancelados entran en la base (decisión 1 del
 * 10-nov para la adherencia del Inicio: una cancelación con aviso no es una ausencia).
 */
export function absencePct(c: ReportOutcomeCounts): number | null {
  return pctOf(c.missed, c.done + c.missed);
}

/** Filas por día de la semana de lunes a domingo (`REPORT_WEEKDAY_ORDER`); los días sin fila no se inventan. */
export function orderWeekdays<T extends { dow: Dow | number }>(rows: readonly T[]): T[] {
  const pos = new Map<number, number>(REPORT_WEEKDAY_ORDER.map((d, i) => [d, i]));
  return [...rows].filter((r) => pos.has(r.dow)).sort((a, b) => pos.get(a.dow)! - pos.get(b.dow)!);
}

// ─── Por cobrar ──────────────────────────────────────────────────────────────

/**
 * Antigüedad de una deuda por la fecha AR del turno: 0–30 / 31–60 / 61–90 / 90+ días. Futuro → null (todavía no se
 * debe); más de 12 meses (`REPORT_AGING_MAX_DAYS`) → null (el diseño corta ahí: deuda vieja que nadie va a cobrar
 * inflaría el total).
 */
export function agingBucketOf(dueKey: DayKey, todayKey: DayKey): ReportAgingBucket | null {
  const days = dayKeyDiff(dueKey, todayKey);
  if (days < 0 || days > REPORT_AGING_MAX_DAYS) return null;
  if (days <= 30) return "0-30";
  if (days <= 60) return "31-60";
  if (days <= 90) return "61-90";
  return "90+";
}

/** Monto de por cobrar según el alcance: sin montos (Secretaria, soporte) → null, nunca un «$ 0». */
export function receivablesAmount(scope: ReportReceivablesScope, cents: number): number | null {
  if (scope.kind === "none" || !scope.amounts) return null;
  return cents;
}

// ─── Series ──────────────────────────────────────────────────────────────────

/** Hasta dos meses de días se leen por día; más que eso, por mes (un gráfico de 366 barras no se lee). */
const DAILY_SERIES_MAX_DAYS = 62;

export function seriesGranularity(p: Pick<ReportSpan, "days">): ReportSeriesGranularity {
  return p.days <= DAILY_SERIES_MAX_DAYS ? "day" : "month";
}

/** Claves de la serie del período, en orden: DayKeys o "YYYY-MM" (AR). Los loaders rellenan con 0 lo que falte. */
export function reportSeriesKeys(p: Pick<ReportSpan, "fromKey" | "toKey" | "days">): string[] {
  const days = dayKeyRange(p.fromKey, p.toKey);
  if (seriesGranularity(p) === "day") return days;
  const months: string[] = [];
  for (const k of days) {
    const m = k.slice(0, 7);
    if (months[months.length - 1] !== m) months.push(m);
  }
  return months;
}

// ─── Proyección por alcance ──────────────────────────────────────────────────

/**
 * Filas por profesional que puede ver el alcance. Acepta el de operación (`team`/`clinic`) y el de plata
 * (`tenant`/`own`): equipo → todas o la del `?pro`; Profesional → solo la suya (sin filas de colegas, decisión 12);
 * none → nada. Es la última barrera: aunque un loader trajera de más, la página y el Excel no lo muestran.
 */
export function projectRowsForScope<T extends { practitionerId: string }>(
  rows: readonly T[],
  scope: ReportOpsScope | RevenueScope,
  practitionerFilter: string | null = null
): T[] {
  switch (scope.kind) {
    case "none":
      return [];
    case "tenant":
      return practitionerFilter ? rows.filter((r) => r.practitionerId === practitionerFilter) : [...rows];
    case "team":
      return scope.practitionerId ? rows.filter((r) => r.practitionerId === scope.practitionerId) : [...rows];
    case "clinic":
    case "own":
      return rows.filter((r) => r.practitionerId === scope.practitionerId);
  }
}
