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
import { dayKeyDiff, dayKeyRange, isDayKey } from "@/lib/availability/day";
import { displayMemberName } from "@/lib/display-name";
import { CAJA_CLINIC_ROW_ID, CAJA_CLINIC_ROW_NAME } from "@/lib/caja-types";
import {
  REPORT_AGING_BUCKETS,
  REPORT_AGING_MAX_DAYS,
  REPORT_FEE_EVENTS,
  REPORT_FEE_MONEY_KEYS,
  REPORT_WEEKDAY_ORDER,
  type ReportAgingBucket,
  type ReportComparison,
  type ReportFeeCounts,
  type ReportFeeMoney,
  type ReportFeeMoneyEntries,
  type ReportFeeMoneyEntry,
  type ReportFeeMoneyKey,
  type ReportFeeMoneyPractitionerRow,
  type ReportFeePending,
  type ReportLateCancelCounts,
  type ReportLateCancelCoverage,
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

// ─── BC3 · Reportes+ (C-REP+, ADR-048): tardías y cargos por ausencia ────────
// La SQL está en `lib/reports/report-fees-sql.ts` (server-only); acá solo se proyecta lo que devuelve. Tests:
// `tests/unit/rep-plus-logic.test.ts` ([REP+2k], [REP+4k]).

/**
 * Día AR desde el que hay rastro de cierre (D-AUS-20): el que devuelve `reportCancelTrailSinceKeySql`, o HOY si todavía
 * no hay ninguno (o si el dato no es un día válido o cae después de hoy: nunca una leyenda «desde» en el futuro).
 */
export function lateCancelSinceKey(sinceKey: string | null, todayKey: DayKey): DayKey {
  if (sinceKey == null || !isDayKey(sinceKey) || sinceKey > todayKey) return todayKey;
  return sinceKey as DayKey;
}

/** «Se registran desde dd/mm/aaaa» (sin `toLocale*`: no depende del ICU ni del TZ del proceso). */
export function lateCancelSinceLabel(sinceKey: DayKey): string {
  return `Se registran desde ${sinceKey.slice(8, 10)}/${sinceKey.slice(5, 7)}/${sinceKey.slice(0, 4)}`;
}

/** ¿Las tardías del tramo están completas? Ver `ReportLateCancelCoverage`. */
export function lateCancelCoverage(sinceKey: DayKey, span: { fromKey: string; toKey: string }): ReportLateCancelCoverage {
  if (span.toKey < sinceKey) return "none";
  return span.fromKey < sinceKey ? "partial" : "full";
}

export function emptyLateCancelCounts(): ReportLateCancelCounts {
  return { total: 0, byPatient: 0, byClinic: 0 };
}

/**
 * Suma las tardías de una fila del agregado (`COUNT(*) FILTER (WHERE late)` y `… WHERE late AND byPatient`). Lo que no
 * es del paciente es del consultorio (STAFF y UNKNOWN, D-AUS-21). Un dato roto (más del paciente que el total) se
 * recorta: nunca un negativo. Devuelve un objeto nuevo.
 */
export function addLateCancels(c: ReportLateCancelCounts, late: number, latePatient: number): ReportLateCancelCounts {
  const total = Math.max(0, late);
  const byPatient = Math.min(Math.max(0, latePatient), total);
  return { total: c.total + total, byPatient: c.byPatient + byPatient, byClinic: c.byClinic + total - byPatient };
}

export function emptyFeeCounts(): ReportFeeCounts {
  return { generated: 0, paid: 0, waived: 0 };
}

/** Suma un evento de la rama de cargos del agregado (`reportFeeEventsSql`); uno desconocido no cuenta. Objeto nuevo. */
export function addFeeEvent(c: ReportFeeCounts, event: string | null, n = 1): ReportFeeCounts {
  if (event == null || !(REPORT_FEE_EVENTS as readonly string[]).includes(event)) return c;
  const k = event as keyof ReportFeeCounts;
  return { ...c, [k]: c[k] + n };
}

/** Entero ≥ 0 desde lo que mande el driver (número, string de un `bigint`); cualquier otra cosa → 0. */
function nonNegInt(v: unknown): number {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : NaN;
  return Number.isSafeInteger(n) && n >= 0 ? n : 0;
}

/** Prefijo de cada cifra en la columna `json` de `reportFeeMoneyJsonSql` (`<prefijo>Count` / `<prefijo>Cents`). */
const FEE_MONEY_JSON_PREFIX: Record<ReportFeeMoneyKey, string> = {
  generated: "generated",
  collectedManual: "manual",
  collectedOnline: "online",
  collectedDeposit: "deposit",
  waived: "waived",
};

const zeroFeeEntry = (): ReportFeeMoneyEntry => ({ count: 0, cents: 0 });

/** Las cinco cifras en 0 (objeto nuevo). */
export function emptyFeeMoneyEntries(): ReportFeeMoneyEntries {
  return Object.fromEntries(REPORT_FEE_MONEY_KEYS.map((k) => [k, zeroFeeEntry()])) as ReportFeeMoneyEntries;
}

/**
 * CF6a · RC-S (C-RC1): el total de (a) es la SUMA de las filas por profesional, por construcción (nunca una suma
 * paralela que pueda desencontrarse de las filas). Devuelve el bloque con `byPractitioner` = las filas recibidas.
 */
export function sumFeeMoney(rows: readonly ReportFeeMoneyPractitionerRow[]): ReportFeeMoney {
  const total = emptyFeeMoneyEntries();
  for (const r of rows) {
    for (const k of REPORT_FEE_MONEY_KEYS) {
      total[k] = { count: total[k].count + r[k].count, cents: total[k].cents + r[k].cents };
    }
  }
  return { ...total, byPractitioner: [...rows] };
}

/**
 * Default B20 de CF6a: la columna «Cargos cobrados» de la tabla de (a) = a mano + Mercado Pago. Lo cubierto por la seña
 * no entra: no es plata nueva (ya contó como seña, C-AUS5) y su desglose queda en el Excel.
 */
export function feeCollectedCents(e: Pick<ReportFeeMoneyEntries, "collectedManual" | "collectedOnline">): number {
  return e.collectedManual.cents + e.collectedOnline.cents;
}

/** Nombre de la fila: el del roster si lo hay; si no, el de la base (o «Consultorio» para la fila de la cuenta del consultorio). */
function feeRowName(id: string, fullName: unknown): string {
  if (id === CAJA_CLINIC_ROW_ID) return CAJA_CLINIC_ROW_NAME;
  return displayMemberName(typeof fullName === "string" ? fullName : null);
}

/**
 * La columna `json` de `reportFeeMoneyJsonSql` → `ReportFeeMoney`. CF6a · RC-S (C-RC1): la columna es un ARRAY con una
 * fila por profesional (`pid`, `name` = `UserProfile.fullName` y las cinco cifras); el total es Σ filas (`sumFeeMoney`).
 * Acepta el array ya parseado o el texto JSON; sin columna, rota o con otra forma → todo en 0 y sin filas. Una fila sin
 * `pid` se descarta (no puede pasar: `BookingFee.practitionerId` y `OnlineCharge.practitionerId` son NOT NULL). Los
 * centavos llegan como número (o string si el driver deja el `bigint` como texto); lo que no es un entero ≥ 0 → 0.
 */
export function feeMoneyFromJson(raw: unknown): ReportFeeMoney {
  let list: unknown = raw;
  if (typeof raw === "string") {
    try {
      list = JSON.parse(raw);
    } catch {
      list = null;
    }
  }
  const rows: ReportFeeMoneyPractitionerRow[] = [];
  if (Array.isArray(list)) {
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const o = item as Record<string, unknown>;
      if (typeof o.pid !== "string" || o.pid === "") continue;
      const entries = emptyFeeMoneyEntries();
      for (const k of REPORT_FEE_MONEY_KEYS) {
        const p = FEE_MONEY_JSON_PREFIX[k];
        entries[k] = { count: nonNegInt(o[`${p}Count`]), cents: nonNegInt(o[`${p}Cents`]) };
      }
      rows.push({ practitionerId: o.pid, practitionerName: feeRowName(o.pid, o.name), ...entries });
    }
  }
  return sumFeeMoney(rows);
}

/**
 * CF6a · RC-S (C-RC1 + C-RC3): el desglose de (a) listo para la página y el Excel.
 *   - Alcance (última barrera, como `projectRowsForScope`): `own` → solo la fila del Profesional; `tenant` con `?pro`
 *     → esa fila; `none` → nada. La SQL ya viene acotada a lo mismo: si algún día trajera de más, acá no pasa.
 *   - Nombres: los de `names` (los de la tabla de (a): roster / liquidación de Caja) ganan sobre los de la base, para
 *     que la página y el Excel digan el mismo nombre en las dos tablas.
 *   - Orden: el de `order` (las filas de la tabla de (a)) y después el resto por nombre (y id, estable).
 *   - Total = Σ de las filas que quedaron (`sumFeeMoney`): el Profesional nunca ve un total que incluya a un colega.
 */
export function projectFeeMoney(
  fees: ReportFeeMoney,
  scope: RevenueScope,
  practitionerFilter: string | null,
  names: ReadonlyMap<string, string> = new Map(),
  order: readonly string[] = []
): ReportFeeMoney {
  const visible = projectRowsForScope(fees.byPractitioner ?? [], scope, practitionerFilter).map((r) => ({
    ...r,
    practitionerName: names.get(r.practitionerId) ?? r.practitionerName,
  }));
  const pos = new Map(order.map((id, i) => [id, i]));
  visible.sort((a, b) => {
    const pa = pos.get(a.practitionerId);
    const pb = pos.get(b.practitionerId);
    if (pa != null || pb != null) return (pa ?? Number.MAX_SAFE_INTEGER) - (pb ?? Number.MAX_SAFE_INTEGER);
    return (
      a.practitionerName.localeCompare(b.practitionerName, "es") ||
      (a.practitionerId < b.practitionerId ? -1 : a.practitionerId > b.practitionerId ? 1 : 0)
    );
  });
  return sumFeeMoney(visible);
}

/**
 * (d) Cargos pendientes por antigüedad desde las filas de `reportFeePendingSql` (`{ dayKey, n, cents }` por día AR de
 * `createdAt`): los 4 tramos de los copagos, siempre y en orden, con el mismo corte (`agingBucketOf`: lo futuro y lo de
 * más de 12 meses no entra). Sin montos (Secretaria, soporte) → todos los `cents` null (`receivablesAmount`).
 */
export function feeAgingRows(
  rows: ReadonlyArray<{ dayKey: string; n: number | string; cents: number | string | bigint }>,
  todayKey: DayKey,
  scope: ReportReceivablesScope
): ReportFeePending {
  const acc = new Map<ReportAgingBucket, { count: number; cents: number }>(
    REPORT_AGING_BUCKETS.map((b) => [b, { count: 0, cents: 0 }])
  );
  for (const r of rows) {
    if (!isDayKey(r.dayKey)) continue;
    const bucket = agingBucketOf(r.dayKey as DayKey, todayKey);
    if (!bucket) continue;
    const cur = acc.get(bucket)!;
    cur.count += nonNegInt(r.n);
    cur.cents += nonNegInt(typeof r.cents === "bigint" ? r.cents.toString() : r.cents);
  }
  let count = 0;
  let cents = 0;
  const out = REPORT_AGING_BUCKETS.map((bucket) => {
    const a = acc.get(bucket)!;
    count += a.count;
    cents += a.cents;
    return { bucket, count: a.count, cents: receivablesAmount(scope, a.cents) };
  });
  return { rows: out, total: { count, cents: receivablesAmount(scope, cents) } };
}

/**
 * «Pendiente de la OS» de una fila (OS × mes) con 4B (C-4B/P4, C-REP+ (d)): sesiones × arancel + Σ `copagoInsurerCents`
 * (el copago que tomó la OS). Arancel 0 = «sin arancel cargado» → null, como hoy: no se inventa un monto a medias.
 */
export function insurerPendingCents(sessions: number, feeCents: number, copagoInsurerCents: number | null): number | null {
  if (!(feeCents > 0)) return null;
  return sessions * feeCents + (copagoInsurerCents ?? 0);
}
