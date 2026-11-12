/**
 * [REP-PER1-10] · BC1 Reportes · período de `/reportes` (`lib/reports/report-period.ts`, puro).
 * `?periodo=mes|trimestre|anio|rango&fecha=…&desde=…&hasta=…&pro=…`. Días AR con `lib/datetime-ar.ts` /
 * `lib/availability/day.ts`: corre igual en TZ=UTC (Vercel) y TZ=America/Argentina/Buenos_Aires (`npm run test:tz-ar`).
 */
import { describe, expect, it } from "vitest";
import {
  parseReportSearchParams,
  reportHref,
  reportPeriodFor,
  reportPeriodWire,
} from "@/lib/reports/report-period";
import { REPORT_MAX_RANGE_DAYS } from "@/lib/reports/report-types";

const ar = (s: string) => new Date(`${s}-03:00`);
const TODAY = "2026-11-12";

describe("[REP-PER] parseReportSearchParams", () => {
  it("[REP-PER1] sin nada → mes; basura → null sin tirar; repetidos → el primero", () => {
    expect(parseReportSearchParams({})).toEqual({ period: "mes", date: null, from: null, to: null, pro: null });
    expect(parseReportSearchParams(null)).toEqual({ period: "mes", date: null, from: null, to: null, pro: null });
    expect(
      parseReportSearchParams({ periodo: "semana", fecha: "2026-02-30", desde: "x", hasta: "2026-13-01", pro: "  " })
    ).toEqual({ period: "mes", date: null, from: null, to: null, pro: null });
    expect(parseReportSearchParams({ periodo: ["anio", "mes"], fecha: ["2025-03-04", "2026-01-01"] })).toMatchObject({
      period: "anio",
      date: "2025-03-04",
    });
    expect(parseReportSearchParams(new URLSearchParams("periodo=rango&desde=2026-01-01&hasta=2026-01-31&pro=abc"))).toEqual({
      period: "rango",
      date: null,
      from: "2026-01-01",
      to: "2026-01-31",
      pro: "abc",
    });
    // Un id largo es basura: no llega a la sentencia.
    expect(parseReportSearchParams({ pro: "x".repeat(65) }).pro).toBeNull();
  });

  it("[REP-PER2] `fecha=YYYY-MM` se lee como el día 1 de ese mes", () => {
    expect(parseReportSearchParams({ fecha: "2026-03" }).date).toBe("2026-03-01");
  });
});

describe("[REP-PER] reportPeriodFor · bordes en días AR", () => {
  it("[REP-PER3] mes: del 1 a fin de mes, medianoche AR a medianoche AR; anterior = mes calendario previo", () => {
    const p = reportPeriodFor({ period: "mes", date: null, from: null, to: null, pro: null }, TODAY);
    expect(p.kind).toBe("mes");
    expect([p.fromKey, p.toKey, p.days]).toEqual(["2026-11-01", "2026-11-30", 30]);
    expect(p.start.toISOString()).toBe(ar("2026-11-01T00:00:00").toISOString());
    expect(p.end.toISOString()).toBe(ar("2026-12-01T00:00:00").toISOString());
    expect(p.isCurrent).toBe(true);
    expect([p.previous.fromKey, p.previous.toKey, p.previous.days]).toEqual(["2026-10-01", "2026-10-31", 31]);
    expect(p.previous.end.getTime()).toBe(p.start.getTime());
    expect(p.label).toBe("Noviembre 2026");
    // Febrero bisiesto y cruce de año hacia atrás.
    const feb = reportPeriodFor({ period: "mes", date: "2028-02-10", from: null, to: null, pro: null }, TODAY);
    expect([feb.fromKey, feb.toKey, feb.days]).toEqual(["2028-02-01", "2028-02-29", 29]);
    const jan = reportPeriodFor({ period: "mes", date: "2027-01-31", from: null, to: null, pro: null }, TODAY);
    expect([jan.previous.fromKey, jan.previous.toKey]).toEqual(["2026-12-01", "2026-12-31"]);
  });

  it("[REP-PER4] trimestre calendario y su anterior (cruza el año)", () => {
    const q = reportPeriodFor({ period: "trimestre", date: "2026-02-15", from: null, to: null, pro: null }, TODAY);
    expect([q.fromKey, q.toKey, q.days]).toEqual(["2026-01-01", "2026-03-31", 90]);
    expect([q.previous.fromKey, q.previous.toKey]).toEqual(["2025-10-01", "2025-12-31"]);
    expect(q.label).toBe("1.er trimestre 2026");
    expect(q.isCurrent).toBe(false);
    const q4 = reportPeriodFor({ period: "trimestre", date: null, from: null, to: null, pro: null }, TODAY);
    expect([q4.fromKey, q4.toKey, q4.label]).toEqual(["2026-10-01", "2026-12-31", "4.º trimestre 2026"]);
  });

  it("[REP-PER5] año calendario y el anterior; bisiesto = 366 días", () => {
    const y = reportPeriodFor({ period: "anio", date: "2028-07-01", from: null, to: null, pro: null }, TODAY);
    expect([y.fromKey, y.toKey, y.days]).toEqual(["2028-01-01", "2028-12-31", 366]);
    expect([y.previous.fromKey, y.previous.toKey, y.previous.days]).toEqual(["2027-01-01", "2027-12-31", 365]);
    expect(y.label).toBe("Año 2028");
  });

  it("[REP-PER6] rango: inclusive en los dos extremos; anterior = los N días inmediatamente antes", () => {
    const r = reportPeriodFor({ period: "rango", date: null, from: "2026-03-10", to: "2026-03-19", pro: null }, TODAY);
    expect([r.kind, r.fromKey, r.toKey, r.days, r.clamped]).toEqual(["rango", "2026-03-10", "2026-03-19", 10, false]);
    expect([r.previous.fromKey, r.previous.toKey, r.previous.days]).toEqual(["2026-02-28", "2026-03-09", 10]);
    expect(r.end.toISOString()).toBe(ar("2026-03-20T00:00:00").toISOString());
    expect(r.label).toBe("10/03/2026 – 19/03/2026");
  });

  it("[REP-PER7] rango ≤ 366 días: 366 entra justo; 367 se recorta desde `hasta`; invertido se da vuelta", () => {
    const max = reportPeriodFor({ period: "rango", date: null, from: "2025-01-01", to: "2026-01-01", pro: null }, TODAY);
    expect([max.days, max.clamped]).toEqual([REPORT_MAX_RANGE_DAYS, false]);
    const over = reportPeriodFor({ period: "rango", date: null, from: "2024-12-31", to: "2026-01-01", pro: null }, TODAY);
    expect([over.fromKey, over.toKey, over.days, over.clamped]).toEqual(["2025-01-01", "2026-01-01", 366, true]);
    const inv = reportPeriodFor({ period: "rango", date: null, from: "2026-03-19", to: "2026-03-10", pro: null }, TODAY);
    expect([inv.fromKey, inv.toKey]).toEqual(["2026-03-10", "2026-03-19"]);
    // Un rango de un día.
    const one = reportPeriodFor({ period: "rango", date: null, from: TODAY, to: TODAY, pro: null }, TODAY);
    expect([one.days, one.previous.fromKey, one.previous.toKey]).toEqual([1, "2026-11-11", "2026-11-11"]);
  });

  it("[REP-PER8] rango incompleto → el mes de `desde`/`hasta` o el de hoy", () => {
    const a = reportPeriodFor({ period: "rango", date: null, from: "2026-05-07", to: null, pro: null }, TODAY);
    expect([a.kind, a.fromKey, a.toKey]).toEqual(["mes", "2026-05-01", "2026-05-31"]);
    const b = reportPeriodFor({ period: "rango", date: null, from: null, to: null, pro: null }, TODAY);
    expect([b.kind, b.fromKey]).toEqual(["mes", "2026-11-01"]);
  });

  it("[REP-PER9] navegación: anterior siempre; siguiente solo si no empieza después de hoy", () => {
    const now = reportPeriodFor({ period: "mes", date: null, from: null, to: null, pro: null }, TODAY);
    expect(now.navPrev).toEqual({ period: "mes", date: "2026-10-01", from: null, to: null, pro: null });
    expect(now.navNext).toBeNull();
    const past = reportPeriodFor({ period: "mes", date: "2026-10-05", from: null, to: null, pro: null }, TODAY);
    expect(past.navNext).toEqual({ period: "mes", date: "2026-11-01", from: null, to: null, pro: null });
    const r = reportPeriodFor({ period: "rango", date: null, from: "2026-10-01", to: "2026-10-10", pro: "p1" }, TODAY);
    expect(r.navPrev).toEqual({ period: "rango", date: null, from: "2026-09-21", to: "2026-09-30", pro: "p1" });
    expect(r.navNext).toEqual({ period: "rango", date: null, from: "2026-10-11", to: "2026-10-20", pro: "p1" });
  });

  it("[REP-PER10] borde de medianoche AR: hoy lo decide el caller con `toARDateKey`, el período no mira el host", () => {
    // 31-oct 23:30 AR = 1-nov 02:30 UTC. Con el día AR, el mes es octubre en cualquier TZ del proceso.
    const p = reportPeriodFor({ period: "mes", date: "2026-10-31", from: null, to: null, pro: null }, "2026-10-31");
    expect([p.fromKey, p.toKey, p.isCurrent]).toEqual(["2026-10-01", "2026-10-31", true]);
    expect(p.end.toISOString()).toBe("2026-11-01T03:00:00.000Z");
    expect(p.start.toISOString()).toBe("2026-10-01T03:00:00.000Z");
  });
});

describe("[REP-PER] href y wire", () => {
  it("[REP-PER11] reportHref ida y vuelta con parseReportSearchParams", () => {
    const cases = [
      { period: "mes", date: null, from: null, to: null, pro: null },
      { period: "trimestre", date: "2026-04-01", from: null, to: null, pro: "p1" },
      { period: "rango", date: null, from: "2026-01-01", to: "2026-02-01", pro: null },
    ] as const;
    for (const c of cases) {
      const href = reportHref(c);
      expect(href.startsWith("/reportes")).toBe(true);
      const q = href.includes("?") ? href.slice(href.indexOf("?") + 1) : "";
      expect(parseReportSearchParams(new URLSearchParams(q))).toEqual(c);
    }
    expect(reportHref({ period: "mes", date: null, from: null, to: null, pro: null })).toBe("/reportes");
  });

  it("[REP-PER12] wire: instantes en ISO, sin Date", () => {
    const p = reportPeriodFor({ period: "mes", date: null, from: null, to: null, pro: null }, TODAY);
    const w = reportPeriodWire(p);
    expect(w.startIso).toBe(p.start.toISOString());
    expect(w.previous.endIso).toBe(p.previous.end.toISOString());
    expect(JSON.parse(JSON.stringify(w))).toEqual(w);
    expect("start" in w).toBe(false);
  });
});
