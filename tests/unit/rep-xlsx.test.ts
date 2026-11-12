/**
 * [REP-X1-3] `lib/reports/xlsx-internal.ts` (C-REP5): el xlsx que arma el server se vuelve a LEER con ExcelJS y se
 * afirma lo que ve quien lo abre: una hoja por bloque con su encabezado, montos como NÚMERO con formato $, fechas como
 * celdas `Date` reales (no texto) y el texto siempre como string neutralizado contra fórmulas.
 *
 * Por qué leerlo de vuelta y no mirar el objeto antes de serializar: lo que importa es el archivo. Un `numFmt` mal
 * escrito o un `Date` en hora local (no UTC) se ven recién en el xlsx (Excel guarda serial de día SIN zona: un `Date`
 * de medianoche AR sería 03:00 del día y, con otro TZ del host, el día anterior). Corre con `TZ=UTC` y con TZ=AR.
 * Datos 100 % sintéticos (brief BC1: nunca los .csv/.xlsx de `.docs/`).
 */
import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { buildReportWorkbook, type XlsxBlock } from "@/lib/reports/xlsx-internal";

const MONEY_FMT = '"$" #,##0.00';

const BLOCKS: XlsxBlock[] = [
  {
    sheetName: "Ingresos y caja",
    headerLines: ["Consultorio Sintético", "Período: 01/10/2026 al 31/10/2026", "Alcance: todo el consultorio"],
    columns: [
      { key: "day", label: "Día", type: "date" },
      { key: "pro", label: "Profesional", type: "text" },
      { key: "amount", label: "Cobrado", type: "money" },
      { key: "count", label: "Cobros", type: "int" },
      { key: "share", label: "Parte", type: "percent" },
    ],
    rows: [
      { day: "2026-10-01", pro: "Ana Prueba", amount: 1234567, count: 3, share: 0.25 },
      { day: "2026-10-31", pro: "=HYPERLINK(\"http://x\",\"ver\")", amount: 0, count: 0, share: null },
    ],
  },
  {
    // Nombre largo con caracteres prohibidos por Excel ([]:*?/\) y > 31: se sanea sin romper el archivo.
    sheetName: "Por cobrar / obras sociales [detalle por mes y antigüedad]",
    headerLines: ["Consultorio Sintético"],
    columns: [
      { key: "os", label: "Obra social", type: "text" },
      { key: "dni", label: "Código", type: "text" },
      { key: "owed", label: "Pendiente", type: "money" },
    ],
    rows: [{ os: "+Salud", dni: "12345678", owed: -5050 }],
  },
  { sheetName: "Ingresos y caja", headerLines: [], columns: [{ key: "a", label: "A", type: "text" }], rows: [] },
];

async function roundTrip(blocks: XlsxBlock[]) {
  const buf = await buildReportWorkbook(blocks);
  expect(Buffer.isBuffer(buf)).toBe(true);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ExcelJS.Buffer);
  return wb;
}

/** Primera fila cuyo primer valor es el label de la primera columna (la fila de títulos de la tabla). */
function headerRowOf(ws: ExcelJS.Worksheet, firstLabel: string): number {
  for (let r = 1; r <= ws.rowCount; r++) if (ws.getRow(r).getCell(1).value === firstLabel) return r;
  throw new Error(`sin fila de títulos en ${ws.name}`);
}

describe("[REP-X1-3] xlsx de Reportes (C-REP5)", () => {
  it("[REP-X1] una hoja por bloque, nombres válidos y únicos, encabezado y títulos", async () => {
    const wb = await roundTrip(BLOCKS);
    const names = wb.worksheets.map((w) => w.name);
    expect(names).toHaveLength(3);
    expect(names[0]).toBe("Ingresos y caja");
    for (const n of names) {
      expect(n.length).toBeLessThanOrEqual(31);
      expect(n).not.toMatch(/[[\]:*?/\\]/);
    }
    expect(new Set(names.map((n) => n.toLowerCase())).size).toBe(3); // Excel compara sin mayúsculas
    const ws = wb.worksheets[0];
    expect(ws.getRow(1).getCell(1).value).toBe("Consultorio Sintético");
    expect(ws.getRow(2).getCell(1).value).toBe("Período: 01/10/2026 al 31/10/2026");
    expect(ws.getRow(3).getCell(1).value).toBe("Alcance: todo el consultorio");
    const h = headerRowOf(ws, "Día");
    expect(h).toBeGreaterThan(3);
    expect(ws.getRow(h).values).toEqual([, "Día", "Profesional", "Cobrado", "Cobros", "Parte"]);
    expect(ws.getRow(h + 1).getCell(2).value).toBe("Ana Prueba");
    // Hoja vacía: igual tiene sus títulos (el Excel no «pierde» el bloque).
    expect(headerRowOf(wb.worksheets[2], "A")).toBeGreaterThan(0);
  });

  it("[REP-X2] montos como número (cents/100) con formato $, enteros y porcentajes", async () => {
    const wb = await roundTrip(BLOCKS);
    const ws = wb.worksheets[0];
    const h = headerRowOf(ws, "Día");
    const money = ws.getRow(h + 1).getCell(3);
    expect(money.type).toBe(ExcelJS.ValueType.Number);
    expect(money.value).toBe(12345.67);
    expect(money.numFmt).toBe(MONEY_FMT);
    expect(ws.getRow(h + 2).getCell(3).value).toBe(0);
    expect(ws.getRow(h + 1).getCell(4).value).toBe(3);
    expect(ws.getRow(h + 1).getCell(4).type).toBe(ExcelJS.ValueType.Number);
    expect(ws.getRow(h + 1).getCell(5).value).toBe(0.25);
    expect(ws.getRow(h + 1).getCell(5).numFmt).toMatch(/%$/);
    expect(ws.getRow(h + 2).getCell(5).value).toBeNull(); // null → celda vacía, no 0
    const ws2 = wb.worksheets[1];
    const owed = ws2.getRow(headerRowOf(ws2, "Obra social") + 1).getCell(3);
    expect(owed.value).toBe(-50.5);
    expect(owed.numFmt).toBe(MONEY_FMT);
  });

  it("[REP-X2b] un monto que no es centavos enteros es un error del llamador, no un redondeo silencioso", async () => {
    const bad: XlsxBlock[] = [
      { sheetName: "X", headerLines: [], columns: [{ key: "m", label: "M", type: "money" }], rows: [{ m: 10.5 }] },
    ];
    await expect(buildReportWorkbook(bad)).rejects.toThrow(/centavos/);
  });

  it("[REP-X3] fechas como celdas Date (día AR en UTC, dd/mm/yyyy) y texto siempre string neutralizado", async () => {
    const wb = await roundTrip(BLOCKS);
    const ws = wb.worksheets[0];
    const h = headerRowOf(ws, "Día");
    const d1 = ws.getRow(h + 1).getCell(1);
    expect(d1.type).toBe(ExcelJS.ValueType.Date);
    expect(d1.value).toBeInstanceOf(Date);
    expect((d1.value as Date).toISOString()).toBe("2026-10-01T00:00:00.000Z");
    expect(d1.numFmt).toBe("dd/mm/yyyy");
    expect((ws.getRow(h + 2).getCell(1).value as Date).toISOString()).toBe("2026-10-31T00:00:00.000Z");
    // Fórmula tipeada por alguien: queda como TEXTO con el apóstrofo (lib/csv.ts), nunca como fórmula.
    const evil = ws.getRow(h + 2).getCell(2);
    expect(evil.type).toBe(ExcelJS.ValueType.String);
    expect(evil.value).toBe("'=HYPERLINK(\"http://x\",\"ver\")");
    const ws2 = wb.worksheets[1];
    const r = ws2.getRow(headerRowOf(ws2, "Obra social") + 1);
    expect(r.getCell(1).value).toBe("'+Salud");
    // Un código numérico en columna de texto sigue siendo texto (no pierde ceros ni pasa a notación científica).
    expect(r.getCell(2).type).toBe(ExcelJS.ValueType.String);
    expect(r.getCell(2).value).toBe("12345678");
  });

  it("[REP-X3b] una fecha que no es clave de día AR es un error del llamador", async () => {
    const bad: XlsxBlock[] = [
      { sheetName: "X", headerLines: [], columns: [{ key: "d", label: "D", type: "date" }], rows: [{ d: "2026-13-01" }] },
    ];
    await expect(buildReportWorkbook(bad)).rejects.toThrow(/fecha/);
  });
});
