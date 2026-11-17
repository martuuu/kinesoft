/**
 * [REP+S-X1..4] · BC3 · Reportes+ en el Excel (C-REP+, REP+S W3): las filas que `lib/reports/xlsx-internal.ts` arma
 * para sumar a las hojas de (a), (b) y (d). Puras: se prueban sin base. Lo que fijan:
 *   - (b) tardías con cobertura `none` → celdas VACÍAS (nunca «0») + la leyenda «Se registran desde»; con `full`, sin
 *     leyenda; cargos en conteos por profesional y en el resumen;
 *   - (a) los cargos como desglose, con la aclaración de que ya están en las líneas;
 *   - (d) los 4 tramos + el total; sin montos los `cents` siguen null;
 *   - el libro se arma con esas columnas (montos enteros de centavos: no tira).
 * CF6a · RC-S: `[CF6-RC-S5]` (C-RC4) las mismas filas por profesional en (a), con Σ filas = total por concepto.
 */
import { describe, expect, it } from "vitest";
import {
  XLSX_BOOKINGS_PLUS_COLUMNS,
  bookingsPlusXlsxRows,
  buildReportWorkbook,
  moneyFeeXlsxRows,
  receivablesFeeXlsxRows,
} from "@/lib/reports/xlsx-internal";
import { feeMoneyFromJson } from "@/lib/reports/report-logic";
import type { ReportBookingsBlock, ReportFeeMoney, ReportFeePending } from "@/lib/reports/report-types";

const counts = { done: 0, missed: 0, upcoming: 0, cancelled: 0 };
const bookings = (over: Partial<ReportBookingsBlock> = {}): ReportBookingsBlock => ({
  totals: counts,
  previousTotals: counts,
  absencePct: null,
  previousAbsencePct: null,
  occupancyPct: null,
  byWeekday: [],
  byPractitioner: [
    {
      practitionerId: "p1",
      practitionerName: "Ana",
      counts,
      absencePct: null,
      occupancyPct: null,
      lateCancels: { total: 2, byPatient: 1, byClinic: 1 },
      fees: { generated: 3, paid: 1, waived: 1 },
    },
  ],
  mine: null,
  absenceRanking: [],
  series: [],
  granularity: "day",
  lateCancels: {
    current: { total: 2, byPatient: 1, byClinic: 1 },
    previous: { total: 0, byPatient: 0, byClinic: 0 },
    sinceKey: "2026-11-15",
    coverage: "partial",
    previousCoverage: "none",
  },
  fees: { generated: 3, paid: 1, waived: 1 },
  ...over,
});

describe("[REP+S-X] Reportes+ en el Excel", () => {
  it("[REP+S-X1] (b) tardías: `none` deja celdas vacías y suma la leyenda; los cargos van en conteos", () => {
    const rows = bookingsPlusXlsxRows(bookings());
    const [cur, prev, legend, ana] = rows;
    expect(cur).toMatchObject({ concept: "Período", lateTotal: 2, lateByPatient: 1, lateByClinic: 1, fee_generated: 3, fee_paid: 1, fee_waived: 1 });
    expect(prev.concept).toBe("Período anterior");
    expect(prev.lateTotal).toBeUndefined();
    expect(legend.concept).toBe("Se registran desde 15/11/2026");
    expect(ana).toMatchObject({ concept: "Ana", lateTotal: 2, fee_generated: 3 });
  });

  it("[REP+S-X2] (b) con cobertura completa no hay leyenda; sin campos no hay filas", () => {
    const full = bookings();
    full.lateCancels = { ...full.lateCancels!, coverage: "full", previousCoverage: "full" };
    const rows = bookingsPlusXlsxRows(full);
    expect(rows.some((r) => String(r.concept).startsWith("Se registran desde"))).toBe(false);
    expect(rows.find((r) => r.concept === "Período anterior")?.lateTotal).toBe(0);
    expect(bookingsPlusXlsxRows(bookings({ lateCancels: undefined, fees: undefined }))).toEqual([]);
  });

  it("[REP+S-X3] (a) desglose de cargos y (d) pendientes por tramo (sin montos, null)", () => {
    const fees: ReportFeeMoney = {
      generated: { count: 3, cents: 1_000_000 },
      collectedManual: { count: 1, cents: 500_000 },
      collectedOnline: { count: 0, cents: 0 },
      collectedDeposit: { count: 0, cents: 0 },
      waived: { count: 1, cents: 300_000 },
      byPractitioner: [],
    };
    const a = moneyFeeXlsxRows(fees);
    expect(a.map((r) => r.concept)).toEqual([
      "Cargos generados",
      "Cargos cobrados · A mano",
      "Cargos cobrados · Por Mercado Pago",
      "Cargos cobrados · Con la seña",
      "Cargos perdonados",
      "Lo cobrado ya está en las líneas del resumen (no se suma otra vez).",
    ]);
    expect(a[1]).toMatchObject({ count: 1, amount: 500_000 });
    expect(moneyFeeXlsxRows(undefined)).toEqual([]);

    const pending: ReportFeePending = {
      rows: [
        { bucket: "0-30", count: 1, cents: null },
        { bucket: "31-60", count: 0, cents: null },
        { bucket: "61-90", count: 0, cents: null },
        { bucket: "90+", count: 0, cents: null },
      ],
      total: { count: 1, cents: null },
    };
    const d = receivablesFeeXlsxRows(pending);
    expect(d).toHaveLength(5);
    expect(d[4]).toMatchObject({ section: "Cargos por ausencia pendientes", concept: "Total", count: 1, amount: null });
  });

  it("[CF6-RC-S5] (a) el Excel suma las MISMAS filas por profesional (C-RC4): Σ filas = total por concepto", () => {
    // Bloque como lo deja el loader: total = Σ filas (`projectFeeMoney` / `sumFeeMoney`).
    const fees = feeMoneyFromJson([
      { pid: "p1", name: "Ana", generatedCount: 2, generatedCents: 800_000, manualCount: 1, manualCents: 300_000, onlineCount: 1, onlineCents: 250_000, depositCount: 1, depositCents: 50_000 },
      { pid: "p2", name: "Bruno", generatedCount: 1, generatedCents: 500_000, waivedCount: 1, waivedCents: 500_000 },
    ]);
    const rows = moneyFeeXlsxRows(fees);
    // 5 del total + 5 por cada profesional + la aclaración, en ese orden.
    expect(rows).toHaveLength(5 + 5 * 2 + 1);
    expect(rows.slice(5, 10).every((r) => r.section === "Cargos por ausencia · Ana")).toBe(true);
    expect(rows.slice(10, 15).every((r) => r.section === "Cargos por ausencia · Bruno")).toBe(true);
    expect(rows[rows.length - 1].concept).toBe("Lo cobrado ya está en las líneas del resumen (no se suma otra vez).");
    const total = rows.slice(0, 5);
    for (const t of total) {
      const per = rows.filter((r) => r.concept === t.concept && String(r.section).startsWith("Cargos por ausencia · "));
      expect(per, String(t.concept)).toHaveLength(2);
      expect(per.reduce((a, r) => a + Number(r.count), 0), String(t.concept)).toBe(t.count);
      expect(per.reduce((a, r) => a + Number(r.amount), 0), String(t.concept)).toBe(t.amount);
    }
    // El desglose completo por profesional: a mano, MP y con la seña por separado.
    expect(rows.slice(5, 10).map((r) => [r.concept, r.count, r.amount])).toEqual([
      ["Cargos generados", 2, 800_000],
      ["Cargos cobrados · A mano", 1, 300_000],
      ["Cargos cobrados · Por Mercado Pago", 1, 250_000],
      ["Cargos cobrados · Con la seña", 1, 50_000],
      ["Cargos perdonados", 0, 0],
    ]);
  });

  it("[CF6-RC-S5] el libro se arma con las filas por profesional de (a) (montos enteros: no tira)", async () => {
    const fees = feeMoneyFromJson([{ pid: "p1", name: "=HYPERLINK(\"x\")", manualCount: 1, manualCents: 300_000 }]);
    const buf = await buildReportWorkbook([
      {
        sheetName: "Ingresos",
        headerLines: ["Consultorio Sintético"],
        columns: [
          { key: "section", label: "Sección", type: "text" },
          { key: "concept", label: "Concepto", type: "text" },
          { key: "count", label: "Cobros", type: "int" },
          { key: "amount", label: "Monto", type: "money" },
        ],
        rows: moneyFeeXlsxRows(fees),
      },
    ]);
    expect(buf.length).toBeGreaterThan(0);
  });

  it("[REP+S-X4] el libro se arma con las columnas nuevas de (b)", async () => {
    const buf = await buildReportWorkbook([
      {
        sheetName: "Turnos",
        headerLines: ["Consultorio Sintético"],
        columns: [
          { key: "section", label: "Sección", type: "text" },
          { key: "concept", label: "Concepto", type: "text" },
          ...XLSX_BOOKINGS_PLUS_COLUMNS,
        ],
        rows: bookingsPlusXlsxRows(bookings()),
      },
    ]);
    expect(buf.length).toBeGreaterThan(0);
  });
});
