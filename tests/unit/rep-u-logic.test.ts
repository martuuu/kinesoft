import { describe, expect, it } from "vitest";
import {
  barHeights,
  deltaView,
  formatDayKey,
  formatMonthKey,
  formatPct,
  periodNote,
  reportDescription,
  reportExportHref,
  reportJumpOptions,
  reportKindTabs,
  reportScopeLabel,
  seriesTick,
  seriesTickEvery,
  vsLabel,
} from "@/components/reportes/report-view-logic";
import { parseReportSearchParams, reportPeriodFor } from "@/lib/reports/report-period";

/**
 * [REP-U1] BC1 · REP-U · lógica pura de la página `/reportes` (`components/reportes/report-view-logic.ts`): links (pestañas,
 * Excel), etiquetas del período y la comparación con el anterior. Corre en TZ=UTC: nada depende del TZ del proceso.
 */
describe("[REP-U1] report-view-logic", () => {
  it("[REP-U1a] el Excel lleva los mismos parámetros que la página y el `pro` VALIDADO (uno ajeno no viaja)", () => {
    const params = parseReportSearchParams({ periodo: "trimestre", fecha: "2026-08-01", pro: "ajeno" });
    expect(reportExportHref(params, null)).toBe("/api/reportes/export?periodo=trimestre&fecha=2026-08-01");
    expect(reportExportHref(params, "p1")).toBe("/api/reportes/export?periodo=trimestre&fecha=2026-08-01&pro=p1");
    // Mes en curso sin filtro = la ruta pelada (misma forma canónica que `reportHref`).
    expect(reportExportHref(parseReportSearchParams({}), null)).toBe("/api/reportes/export");
  });

  it("[REP-U1b] las pestañas conservan el ancla: de noviembre a Trimestre abre el 4.º; Rango arranca con los mismos días", () => {
    const period = reportPeriodFor(parseReportSearchParams({ fecha: "2026-11" }), "2026-11-13");
    const tabs = reportKindTabs(period, "p1");
    expect(tabs.map((t) => [t.label, t.current])).toEqual([
      ["Mes", true],
      ["Trimestre", false],
      ["Año", false],
      ["Rango", false],
    ]);
    expect(tabs[1].href).toBe("/reportes?periodo=trimestre&fecha=2026-11-01&pro=p1");
    expect(tabs[3].href).toBe("/reportes?periodo=rango&desde=2026-11-01&hasta=2026-11-30&pro=p1");
    const q4 = reportPeriodFor(parseReportSearchParams({ periodo: "trimestre", fecha: "2026-11-01" }), "2026-11-13");
    expect(q4.label).toBe("4.º trimestre 2026");
  });

  it("[REP-U1c] selector de trimestre (12, del más nuevo, cruza años) y de año (6)", () => {
    const q = reportJumpOptions("trimestre", "2026-02-10");
    expect(q).toHaveLength(12);
    expect(q[0]).toEqual({ value: "2026-01-01", label: "1.er trimestre 2026" });
    expect(q[1]).toEqual({ value: "2025-10-01", label: "4.º trimestre 2025" });
    expect(q[11]).toEqual({ value: "2023-04-01", label: "2.º trimestre 2023" });
    expect(reportJumpOptions("anio", "2026-02-10").map((o) => o.label)).toEqual(["2026", "2025", "2024", "2023", "2022", "2021"]);
  });

  it("[ZB-10] selector de mes: 24 meses en rioplatense, del más nuevo, cruza años, valor = primer día", () => {
    const m = reportJumpOptions("mes", "2026-02-10");
    expect(m).toHaveLength(24);
    expect(m[0]).toEqual({ value: "2026-02-01", label: "febrero 2026" });
    expect(m[2]).toEqual({ value: "2025-12-01", label: "diciembre 2025" });
    expect(m[23]).toEqual({ value: "2024-03-01", label: "marzo 2024" });
  });

  it("[REP-U1d] «vs.» y el aviso del período en curso / rango recortado", () => {
    expect(vsLabel("Octubre 2026")).toBe("vs. octubre 2026");
    expect(vsLabel("3.er trimestre 2026")).toBe("vs. 3.er trimestre 2026");
    expect(vsLabel("01/10/2026 – 10/10/2026")).toBe("vs. 01/10/2026 – 10/10/2026");
    expect(periodNote({ isCurrent: true, clamped: false, kind: "mes" }, "Octubre 2026")).toBe(
      "En curso, hasta hoy. Se compara con octubre 2026 completo."
    );
    expect(periodNote({ isCurrent: false, clamped: true, kind: "rango" }, "x")).toMatch(/366/);
    expect(periodNote({ isCurrent: false, clamped: false, kind: "mes" }, "Octubre 2026")).toBeNull();
  });

  it("[REP-U1e] la comparación dice signo y palabra además del color (y se calla cuando no hay nada que comparar)", () => {
    const vs = "vs. octubre 2026";
    expect(deltaView(120, 100, { kind: "count", better: "up", vs })).toEqual({
      dir: "up",
      text: "+20%",
      tone: "good",
      srText: "20% más que en octubre 2026",
    });
    // Más ausencias es malo: la flecha sube, el tono es «bad».
    expect(deltaView(6, 4, { kind: "count", better: "down", vs })).toMatchObject({ dir: "up", tone: "bad", text: "+50%" });
    expect(deltaView(80, 100, { kind: "count", better: "up", vs })).toMatchObject({ dir: "down", tone: "bad", text: "−20%" });
    // Ausentismo en puntos, no en % de un %.
    expect(deltaView(12, 15, { kind: "points", better: "down", vs })).toEqual({
      dir: "down",
      text: "−3 puntos",
      tone: "good",
      srText: "3 puntos menos que en octubre 2026",
    });
    expect(deltaView(5, 0, { kind: "count", better: "up", vs })).toMatchObject({ dir: "new", text: "Sin datos antes", tone: "neutral" }); // ZB-13
    expect(deltaView(0, 0, { kind: "count", better: "up", vs })).toBeNull();
    expect(deltaView(null, 10, { kind: "points", better: "down", vs })).toBeNull();
    expect(deltaView(7, 7, { kind: "count", better: "up", vs })).toMatchObject({ dir: "flat", text: "Igual" });
    expect(deltaView(1001, 1000, { kind: "count", better: "up", vs })).toMatchObject({ dir: "flat", text: "Casi igual" });
  });

  it("[REP-U1f] encabezado por alcance", () => {
    expect(reportScopeLabel({ view: "team", practitionerFilter: null }, null)).toBe("Todo el consultorio");
    expect(reportScopeLabel({ view: "team", practitionerFilter: "p1" }, "Ana Pérez")).toBe("Todo el consultorio · Ana Pérez");
    expect(reportScopeLabel({ view: "practitioner", practitionerFilter: null }, null)).toBe("Tus números");
    expect(reportDescription({ view: "team", money: { kind: "none" } })).toMatch(/cantidades/);
    expect(reportDescription({ view: "team", money: { kind: "tenant" } })).toMatch(/Cuánto entró/);
  });

  it("[REP-U1g] etiquetas sin `toLocale*`: claves AR cortadas, % sin base = «—»", () => {
    expect(formatDayKey("2026-03-09")).toBe("09/03/2026");
    expect(formatMonthKey("2026-11")).toBe("nov 2026");
    expect(formatMonthKey("2026-11", true)).toBe("noviembre 2026");
    expect(formatPct(null)).toBe("—");
    expect(formatPct(14)).toBe("14%");
    expect(seriesTick("2026-11-05", "day")).toBe("5");
    expect(seriesTick("2026-11", "month")).toBe("nov");
  });

  it("[REP-U1h] barras: alto relativo, un valor chico nunca invisible, rótulos espaciados", () => {
    expect(barHeights([0, 50, 100, 1])).toEqual([0, 50, 100, 2]);
    expect(barHeights([0, 0])).toEqual([0, 0]);
    expect(seriesTickEvery(12)).toBe(1);
    expect(seriesTickEvery(30)).toBe(7);
    expect(seriesTickEvery(62)).toBe(11);
  });
});
