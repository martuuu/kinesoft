import "server-only";

/**
 * Excel de Reportes (BC1 REP-X, C-REP5; decisión 13 de Martin: «.xlsx generado en el server con ExcelJS, 0 kB al
 * navegador; montos como número con formato $, fechas reales, una hoja por bloque, encabezado con consultorio y
 * período»). Lo consume `app/api/reportes/export/route.ts` con los MISMOS loaders y proyección que la página: este
 * módulo no lee la base ni decide alcance, solo vuelca bloques ya proyectados.
 *
 * Por qué cada regla:
 *  - Montos `cents/100` con numFmt `"$" #,##0.00`: el contador suma y filtra en Excel; un «$ 12.345,67» de
 *    `formatARS` como texto no se puede sumar. Excel muestra el separador según la configuración regional de quien
 *    abre (en es-AR, `12.345,67`): el formato con `,`/`.` del numFmt es el invariante de Excel, no el de EE.UU.
 *    La entrada TIENE que ser un entero de centavos (AGENTS §4 «Plata»): si llega un float es un bug del llamador y se
 *    tira en vez de redondear callado.
 *  - Fechas desde la CLAVE DE DÍA AR (`YYYY-MM-DD`, `toARDateKey` de `lib/datetime-ar.ts`) como `Date.UTC(...)`: Excel
 *    guarda el día como serial SIN zona y ExcelJS lo calcula desde `getTime()` en UTC. Un `Date` de medianoche AR
 *    (03:00Z) saldría «01/10/2026 03:00» y, mal formateado, del día anterior en un host UTC (Vercel). Pasar la clave y
 *    no un `Date` deja el día del calendario AR fijo, sin importar el TZ del host.
 *  - Texto siempre como celda STRING y neutralizado con `neutralizeFormula` (`lib/csv.ts`, A2b-S-vis): ExcelJS no
 *    convierte un string en fórmula, pero el texto lo tipeó cualquiera (nombres, obras sociales; el turnero público es
 *    anónimo) y basta un «Guardar como CSV» o copiar/pegar para que Excel/Sheets lo evalúen. Un DNI o código numérico
 *    en una columna de texto queda texto (no pierde ceros ni pasa a notación científica).
 *  - ExcelJS se carga con `import()` dentro de la función: solo la ruta del export paga el `require` (~1 MB de JS con
 *    jszip/archiver), no cada función que por accidente importe tipos o helpers de este archivo. Es externo en la capa
 *    RSC (`REPORTS_SERVER_EXTERNAL_PACKAGES` en `next.config.mjs`) y ningún cliente puede alcanzarlo
 *    (`tests/unit/rep-xlsx-guard.test.ts`).
 *  - Sin PHI en metadatos del libro (autor, título): solo el nombre del producto.
 */
import type ExcelJSNs from "exceljs";
import { neutralizeFormula } from "@/lib/csv";
import { BRAND_NAME } from "@/lib/brand";
import { lateCancelSinceLabel } from "@/lib/reports/report-logic";
import {
  REPORT_AGING_LABELS,
  REPORT_FEE_COLLECTED_LABELS,
  REPORT_FEE_EVENTS,
  REPORT_FEE_EVENT_LABELS,
  REPORT_FEE_MONEY_KEYS,
  REPORT_FEE_PENDING_LABEL,
  REPORT_LATE_CANCELS_LABEL,
  type ReportBookingsBlock,
  type ReportBookingsPractitionerRow,
  type ReportFeeCounts,
  type ReportFeeMoney,
  type ReportFeeMoneyEntries,
  type ReportFeeMoneyKey,
  type ReportFeePending,
  type ReportLateCancelCounts,
  type ReportLateCancelCoverage,
} from "@/lib/reports/report-types";

export type XlsxColumnType = "text" | "money" | "int" | "percent" | "date";

export type XlsxColumn = {
  key: string;
  label: string;
  /**
   * text: cualquier valor → string neutralizado · money: entero de CENTAVOS · int: entero · percent: FRACCIÓN
   * (0.25 = 25 %) · date: clave de día AR `YYYY-MM-DD`.
   */
  type: XlsxColumnType;
  /** Ancho en caracteres; por defecto se estima del label y del contenido (tope 50). */
  width?: number;
};

export type XlsxCellInput = string | number | null | undefined;

export type XlsxBlock = {
  /** Nombre de la hoja; se sanea (Excel: ≤ 31, sin `[]:*?/\`, único sin mayúsculas). */
  sheetName: string;
  /** Líneas de encabezado arriba de la tabla: consultorio, período, alcance (la primera va en negrita). */
  headerLines: string[];
  columns: XlsxColumn[];
  rows: Record<string, XlsxCellInput>[];
};

export const XLSX_MONEY_FMT = '"$" #,##0.00';
export const XLSX_INT_FMT = "#,##0";
export const XLSX_PERCENT_FMT = "0.0%";
export const XLSX_DATE_FMT = "dd/mm/yyyy";
export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;
const SHEET_FORBIDDEN = /[[\]:*?/\\]/g;
const SHEET_MAX = 31;

/** `YYYY-MM-DD` → `Date` a las 00:00 UTC de ese día; tira si no es una fecha de calendario válida. */
export function dayKeyToUtcDate(key: string): Date {
  const m = DAY_KEY.exec(key);
  if (!m) throw new Error(`xlsx: fecha inválida (se espera la clave de día AR YYYY-MM-DD): ${JSON.stringify(key)}`);
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  // Date.UTC normaliza (2026-13-01 → 2027-01-01): si no vuelve igual, el día no existe.
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) {
    throw new Error(`xlsx: fecha inválida (no existe ese día): ${JSON.stringify(key)}`);
  }
  return date;
}

/** Nombres de hoja válidos para Excel y únicos (comparación sin mayúsculas, como Excel). */
export function sheetNames(raw: readonly string[]): string[] {
  const used = new Set<string>();
  return raw.map((name, i) => {
    const base = name.replace(SHEET_FORBIDDEN, " ").replace(/\s+/g, " ").replace(/^'+|'+$/g, "").trim() || `Hoja ${i + 1}`;
    let candidate = base.slice(0, SHEET_MAX).trim();
    for (let n = 2; used.has(candidate.toLowerCase()); n++) {
      const suffix = ` (${n})`;
      candidate = base.slice(0, SHEET_MAX - suffix.length).trim() + suffix;
    }
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

/** Valor de celda según el tipo de columna. `null`/`undefined`/"" → celda vacía (no 0). */
function cellValue(col: XlsxColumn, v: XlsxCellInput): string | number | Date | null {
  if (v === null || v === undefined || v === "") return null;
  switch (col.type) {
    case "text":
      return neutralizeFormula(String(v));
    case "money":
      if (typeof v !== "number" || !Number.isSafeInteger(v)) {
        throw new Error(`xlsx: la columna «${col.key}» espera centavos enteros`);
      }
      // Entero de centavos / 100 da el double más cercano al decimal (12345.67), igual que tipearlo en Excel.
      return v / 100;
    case "int":
      if (typeof v !== "number" || !Number.isSafeInteger(v)) throw new Error(`xlsx: la columna «${col.key}» espera un entero`);
      return v;
    case "percent":
      if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`xlsx: la columna «${col.key}» espera una fracción`);
      return v;
    case "date":
      if (typeof v !== "string") throw new Error(`xlsx: la columna «${col.key}» espera una fecha YYYY-MM-DD`);
      return dayKeyToUtcDate(v);
  }
}

const NUM_FMT: Partial<Record<XlsxColumnType, string>> = {
  money: XLSX_MONEY_FMT,
  int: XLSX_INT_FMT,
  percent: XLSX_PERCENT_FMT,
  date: XLSX_DATE_FMT,
};

/** Ancho visible estimado de un valor ya convertido (para el ancho de columna). */
function displayLength(col: XlsxColumn, v: string | number | Date | null): number {
  if (v === null) return 0;
  if (col.type === "date") return 10;
  if (col.type === "money") return String(Math.round(Math.abs(Number(v)))).length + 8; // "$ " + miles + ",00"
  return String(v).length;
}

async function loadExcelJS(): Promise<typeof ExcelJSNs> {
  // exceljs es CJS (`module.exports = { Workbook, … }`): según quién resuelva el `import()` (webpack con el paquete
  // externo, Node ESM, vitest) los nombres llegan sueltos o bajo `default`. Se aceptan las dos formas.
  const mod = (await import("exceljs")) as typeof ExcelJSNs & { default?: typeof ExcelJSNs };
  return mod.default ?? mod;
}

/** Arma el libro (una hoja por bloque) y lo devuelve como `Buffer` listo para la respuesta `attachment`. */
export async function buildReportWorkbook(blocks: readonly XlsxBlock[]): Promise<Buffer> {
  const ExcelJS = await loadExcelJS();
  const wb = new ExcelJS.Workbook();
  wb.creator = BRAND_NAME;
  wb.lastModifiedBy = BRAND_NAME;

  const names = sheetNames(blocks.map((b) => b.sheetName));
  blocks.forEach((block, bi) => {
    const ws = wb.addWorksheet(names[bi]);

    // Encabezado: consultorio, período, alcance (como celdas de texto: también vienen de datos del consultorio).
    block.headerLines.forEach((line, li) => {
      const row = ws.addRow([neutralizeFormula(line)]);
      if (li === 0) row.font = { bold: true, size: 13 };
    });
    if (block.headerLines.length > 0) ws.addRow([]);

    const headerRow = ws.addRow(block.columns.map((c) => neutralizeFormula(c.label)));
    headerRow.font = { bold: true };
    headerRow.eachCell((cell) => {
      cell.border = { bottom: { style: "thin" } };
    });
    // Los títulos quedan fijos al scrollear (las tablas de pacientes pueden tener cientos de filas).
    ws.views = [{ state: "frozen", ySplit: headerRow.number }];

    const widths = block.columns.map((c) => c.label.length);
    for (const input of block.rows) {
      const values = block.columns.map((col) => cellValue(col, input[col.key]));
      const row = ws.addRow(values);
      block.columns.forEach((col, ci) => {
        const fmt = NUM_FMT[col.type];
        if (fmt && values[ci] !== null) row.getCell(ci + 1).numFmt = fmt;
        widths[ci] = Math.max(widths[ci], displayLength(col, values[ci]));
      });
    }
    block.columns.forEach((col, ci) => {
      ws.getColumn(ci + 1).width = col.width ?? Math.min(50, Math.max(8, widths[ci] + 2));
    });
  });

  const out = await wb.xlsx.writeBuffer();
  // ExcelJS tipa el resultado con su propio `Buffer` (interfaz sobre ArrayBuffer); en Node es un Buffer real.
  return Buffer.isBuffer(out) ? out : Buffer.from(out as ArrayBuffer);
}

// ─── BC3 · Reportes+ (C-REP+): tardías y cargos por ausencia en el Excel ─────
// Filas listas para sumar a las tablas «largas» de la ruta (`app/api/reportes/export/route.ts`): mismas columnas
// `section` / `concept` / `count` / `amount` de (a) y (d); (b) suma sus columnas (`XLSX_BOOKINGS_PLUS_COLUMNS`). Puras:
// no leen la base ni deciden alcance (vuelcan el bloque ya proyectado, como el resto de este módulo). Sin PHI: conteos,
// centavos y el nombre del profesional que la página ya muestra.

export type XlsxRow = Record<string, XlsxCellInput>;

/** (b) Columnas que se suman a la tabla de Turnos: tardías (total, del paciente, del consultorio) y cargos (conteos). */
export const XLSX_BOOKINGS_PLUS_COLUMNS: readonly XlsxColumn[] = [
  { key: "lateTotal", label: REPORT_LATE_CANCELS_LABEL, type: "int" },
  { key: "lateByPatient", label: "Tardías del paciente", type: "int" },
  { key: "lateByClinic", label: "Tardías del consultorio", type: "int" },
  ...REPORT_FEE_EVENTS.map((e): XlsxColumn => ({ key: `fee_${e}`, label: REPORT_FEE_EVENT_LABELS[e], type: "int" })),
];

/** Tardías como celdas; con cobertura `none` quedan VACÍAS (nunca un «0» que mentiría: no había rastro todavía). */
function lateCells(c: ReportLateCancelCounts | undefined, coverage: ReportLateCancelCoverage): XlsxRow {
  if (!c || coverage === "none") return {};
  return { lateTotal: c.total, lateByPatient: c.byPatient, lateByClinic: c.byClinic };
}

function feeCountCells(f: ReportFeeCounts | undefined): XlsxRow {
  if (!f) return {};
  return Object.fromEntries(REPORT_FEE_EVENTS.map((e) => [`fee_${e}`, f[e]]));
}

/**
 * (b) Tardías y cargos del período: el resumen (período y anterior), la leyenda «Se registran desde» cuando algún tramo
 * no es completo (C-REP+ (b), D-AUS-20) y una fila por profesional (equipo) o la propia (`mine`). `[]` si el bloque no
 * trae los campos (bloque vacío por alcance).
 */
export function bookingsPlusXlsxRows(b: ReportBookingsBlock): XlsxRow[] {
  const late = b.lateCancels;
  if (!late && !b.fees) return [];
  const section = `${REPORT_LATE_CANCELS_LABEL} y cargos por ausencia`;
  const coverage = late?.coverage ?? "full";
  const rows: XlsxRow[] = [
    { section, concept: "Período", ...lateCells(late?.current, coverage), ...feeCountCells(b.fees) },
    { section, concept: "Período anterior", ...lateCells(late?.previous, late?.previousCoverage ?? "full") },
  ];
  if (late && (late.coverage !== "full" || late.previousCoverage !== "full")) {
    rows.push({ section, concept: lateCancelSinceLabel(late.sinceKey) });
  }
  const proRow = (r: ReportBookingsPractitionerRow): XlsxRow => ({
    section,
    concept: r.practitionerName,
    ...lateCells(r.lateCancels, coverage),
    ...feeCountCells(r.fees),
  });
  rows.push(...b.byPractitioner.map(proRow));
  if (b.mine) rows.push(proRow(b.mine));
  return rows;
}

/** Sección de los cargos en la hoja de Ingresos; las filas por profesional van en `«sección» · «nombre»`. */
export const XLSX_FEE_MONEY_SECTION = "Cargos por ausencia";

/** Concepto de cada cifra de los cargos en el Excel («Cargos cobrados · A mano», …). */
export const XLSX_FEE_MONEY_CONCEPTS: Record<ReportFeeMoneyKey, string> = {
  generated: REPORT_FEE_EVENT_LABELS.generated,
  collectedManual: `${REPORT_FEE_EVENT_LABELS.paid} · ${REPORT_FEE_COLLECTED_LABELS.collectedManual}`,
  collectedOnline: `${REPORT_FEE_EVENT_LABELS.paid} · ${REPORT_FEE_COLLECTED_LABELS.collectedOnline}`,
  collectedDeposit: `${REPORT_FEE_EVENT_LABELS.paid} · ${REPORT_FEE_COLLECTED_LABELS.collectedDeposit}`,
  waived: REPORT_FEE_EVENT_LABELS.waived,
};

function feeMoneyEntryRows(section: string, e: ReportFeeMoneyEntries): XlsxRow[] {
  return REPORT_FEE_MONEY_KEYS.map((k) => ({ section, concept: XLSX_FEE_MONEY_CONCEPTS[k], count: e[k].count, amount: e[k].cents }));
}

/**
 * (a) La plata de los cargos del período (columnas `count` / `amount` de la tabla de Ingresos). Es un DESGLOSE de lo
 * que ya está en las líneas: la última fila lo aclara para que nadie lo sume dos veces.
 *
 * CF6a · RC-S (C-RC4, default B20): después del total van las MISMAS cinco filas por profesional (sección
 * `Cargos por ausencia · <nombre>`, el desglose completo: a mano, Mercado Pago y con la seña por separado), en el orden y
 * con el alcance que trae el bloque (el Profesional, solo la suya). El total de arriba es Σ de esas filas por
 * construcción (`sumFeeMoney`): filtrando por concepto, el contador llega al mismo número.
 */
export function moneyFeeXlsxRows(fees: ReportFeeMoney | undefined): XlsxRow[] {
  if (!fees) return [];
  const section = XLSX_FEE_MONEY_SECTION;
  return [
    ...feeMoneyEntryRows(section, fees),
    ...(fees.byPractitioner ?? []).flatMap((r) => feeMoneyEntryRows(`${section} · ${r.practitionerName}`, r)),
    { section, concept: "Lo cobrado ya está en las líneas del resumen (no se suma otra vez)." },
  ];
}

/** (d) Cargos pendientes por antigüedad + total (columnas `count` / `amount`; sin montos los `cents` ya vienen null). */
export function receivablesFeeXlsxRows(fees: ReportFeePending | undefined): XlsxRow[] {
  if (!fees) return [];
  return [
    ...fees.rows.map((r) => ({ section: REPORT_FEE_PENDING_LABEL, concept: REPORT_AGING_LABELS[r.bucket], count: r.count, amount: r.cents })),
    { section: REPORT_FEE_PENDING_LABEL, concept: "Total", count: fees.total.count, amount: fees.total.cents },
  ];
}
