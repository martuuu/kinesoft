/**
 * [REP-L1-9] · BC1 Reportes · proyección pura (`lib/reports/report-logic.ts`): agregados, porcentajes, comparación con
 * el período anterior, antigüedad de copagos, series y la proyección por alcance que usan página y Excel por igual.
 */
import { describe, expect, it } from "vitest";
import {
  absencePct,
  addOutcome,
  agingBucketOf,
  compareValues,
  deltaPct,
  emptyOutcomeCounts,
  orderWeekdays,
  pctOf,
  projectRowsForScope,
  receivablesAmount,
  reportSeriesKeys,
  seriesGranularity,
  sharesOf,
  sumBy,
} from "@/lib/reports/report-logic";
import { reportPeriodFor } from "@/lib/reports/report-period";
import { REPORT_WEEKDAY_ORDER, type ReportScope } from "@/lib/reports/report-types";

const TODAY = "2026-11-12";

describe("[REP-L] porcentajes y comparación", () => {
  it("[REP-L1] deltaPct / compareValues: sin base → null; redondeo entero; negativos", () => {
    expect(deltaPct(150, 100)).toBe(50);
    expect(deltaPct(50, 100)).toBe(-50);
    expect(deltaPct(1, 3)).toBe(-67);
    expect(deltaPct(10, 0)).toBeNull();
    expect(deltaPct(0, 0)).toBeNull();
    expect(compareValues(1_250_00, 1_000_00)).toEqual({ current: 125000, previous: 100000, delta: 25000, deltaPct: 25 });
  });

  it("[REP-L2] pctOf y sharesOf (suman 100 exacto por resto mayor)", () => {
    expect(pctOf(1, 3)).toBe(33);
    expect(pctOf(0, 0)).toBeNull();
    expect(sharesOf([1, 1, 1])).toEqual([34, 33, 33]);
    expect(sharesOf([2, 1])).toEqual([67, 33]);
    expect(sharesOf([0, 0])).toEqual([0, 0]);
    expect(sharesOf([])).toEqual([]);
    for (const v of [[7, 13, 29, 51], [1, 2, 3, 4, 5, 6, 7], [999, 1]]) expect(sharesOf(v).reduce((a, b) => a + b, 0)).toBe(100);
  });

  it("[REP-L3] sumBy suma enteros (centavos) sin floats raros", () => {
    expect(sumBy([{ c: 10 }, { c: 20 }, { c: 30 }], (r) => r.c)).toBe(60);
    expect(sumBy([], (r: { c: number }) => r.c)).toBe(0);
  });
});

describe("[REP-L] turnos y ausentismo", () => {
  it("[REP-L4] addOutcome espeja `bookingOutcome` (null = no cuenta) y absencePct = ausentes / (realizados + ausentes)", () => {
    let c = emptyOutcomeCounts();
    for (const o of ["done", "done", "done", "missed", "upcoming", null] as const) c = addOutcome(c, o);
    expect(c).toEqual({ done: 3, missed: 1, upcoming: 1, cancelled: 0 });
    expect(addOutcome(c, "cancelled").cancelled).toBe(1);
    expect(absencePct(c)).toBe(25);
    expect(absencePct(emptyOutcomeCounts())).toBeNull();
  });

  it("[REP-L5] días de la semana de lunes a domingo (AR: 0 = domingo al final)", () => {
    expect(REPORT_WEEKDAY_ORDER).toEqual([1, 2, 3, 4, 5, 6, 0]);
    const rows = [0, 3, 1].map((dow) => ({ dow, n: dow }));
    expect(orderWeekdays(rows).map((r) => r.dow)).toEqual([1, 3, 0]);
    expect(orderWeekdays(rows).find((r) => r.dow === 2)).toBeUndefined();
  });
});

describe("[REP-L] por cobrar", () => {
  it("[REP-L6] antigüedad 0–30 / 31–60 / 61–90 / 90+; más de 12 meses o futuro → fuera", () => {
    expect(agingBucketOf("2026-11-12", TODAY)).toBe("0-30");
    expect(agingBucketOf("2026-10-13", TODAY)).toBe("0-30"); // 30 días
    expect(agingBucketOf("2026-10-12", TODAY)).toBe("31-60"); // 31
    expect(agingBucketOf("2026-09-13", TODAY)).toBe("31-60"); // 60
    expect(agingBucketOf("2026-09-12", TODAY)).toBe("61-90"); // 61
    expect(agingBucketOf("2026-09-14", TODAY)).toBe("31-60"); // 59
    expect(agingBucketOf("2026-08-14", TODAY)).toBe("61-90"); // 90
    expect(agingBucketOf("2026-08-13", TODAY)).toBe("90+"); // 91
    expect(agingBucketOf("2025-11-12", TODAY)).toBe("90+"); // 365: dentro de los 12 meses
    expect(agingBucketOf("2025-11-11", TODAY)).toBeNull(); // 366: fuera
    expect(agingBucketOf("2026-11-13", TODAY)).toBeNull(); // futuro: todavía no se debe
  });

  it("[REP-L7] receivablesAmount: la Secretaria y soporte ven conteos, nunca montos", () => {
    const tenantNoMoney: ReportScope["receivables"] = { kind: "tenant", practitionerId: null, amounts: false };
    const tenant: ReportScope["receivables"] = { kind: "tenant", practitionerId: null, amounts: true };
    expect(receivablesAmount(tenantNoMoney, 1500)).toBeNull();
    expect(receivablesAmount(tenant, 1500)).toBe(1500);
    expect(receivablesAmount({ kind: "none" }, 1500)).toBeNull();
  });
});

describe("[REP-L] series y proyección por alcance", () => {
  it("[REP-L8] granularidad: mes y rango corto por día; trimestre, año y rango largo por mes", () => {
    const base = { date: null, from: null, to: null, pro: null };
    const mes = reportPeriodFor({ ...base, period: "mes" }, TODAY);
    expect(seriesGranularity(mes)).toBe("day");
    expect(reportSeriesKeys(mes)).toHaveLength(30);
    expect(reportSeriesKeys(mes)[0]).toBe("2026-11-01");
    const anio = reportPeriodFor({ ...base, period: "anio" }, TODAY);
    expect(seriesGranularity(anio)).toBe("month");
    expect(reportSeriesKeys(anio)).toEqual(Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, "0")}`));
    const q = reportPeriodFor({ ...base, period: "trimestre", date: "2026-12-31" }, TODAY);
    expect(reportSeriesKeys(q)).toEqual(["2026-10", "2026-11", "2026-12"]);
    const shortR = reportPeriodFor({ ...base, period: "rango", from: "2026-01-01", to: "2026-03-03" }, TODAY);
    expect(seriesGranularity(shortR)).toBe("day");
    const longR = reportPeriodFor({ ...base, period: "rango", from: "2025-12-15", to: "2026-03-03" }, TODAY);
    expect(seriesGranularity(longR)).toBe("month");
    expect(reportSeriesKeys(longR)).toEqual(["2025-12", "2026-01", "2026-02", "2026-03"]);
  });

  it("[REP-L9] projectRowsForScope: equipo todo (o el filtrado), profesional solo su fila, none nada", () => {
    const rows = [{ practitionerId: "a" }, { practitionerId: "b" }, { practitionerId: "c" }];
    expect(projectRowsForScope(rows, { kind: "team", practitionerId: null })).toEqual(rows);
    expect(projectRowsForScope(rows, { kind: "team", practitionerId: "b" })).toEqual([{ practitionerId: "b" }]);
    expect(projectRowsForScope(rows, { kind: "clinic", practitionerId: "c" })).toEqual([{ practitionerId: "c" }]);
    expect(projectRowsForScope(rows, { kind: "own", practitionerId: "a" })).toEqual([{ practitionerId: "a" }]);
    expect(projectRowsForScope(rows, { kind: "tenant" })).toEqual(rows);
    expect(projectRowsForScope(rows, { kind: "none" })).toEqual([]);
  });
});
