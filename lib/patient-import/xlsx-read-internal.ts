import "server-only";

/**
 * BC1 · IMP-UP: lector XLSX de «Importar pacientes» (§B.1 de `wip-20/bc-design-imp.md`). Bytes → `RawSheet`, con los
 * MISMOS topes que el CSV (`finalizeRawRows` de `read-csv.ts`): un archivo da el mismo resultado sin importar el
 * formato.
 *
 * Por qué cada regla:
 *  - El tope de bytes va ANTES de `wb.xlsx.load`: ExcelJS descomprime todo en memoria y un .xlsx de 40 MB tiraría la
 *    función antes de llegar a contar filas.
 *  - Hoja = la que tiene MÁS encabezados reconocidos (`autodetectMapping`), ignorando «Control duplicados»: el export de
 *    drapp en castellano trae esa hoja auxiliar con los mismos encabezados (Nombre, Apellido, Documento…) y las filas
 *    REPETIDAS; importarla duplicaría pacientes. Se la descarta por nombre, no por puntaje, porque puede empatar.
 *  - Celdas `Date` → `YYYY-MM-DD` con getters UTC: ExcelJS arma el `Date` del serial de Excel en UTC (sin zona); con
 *    `getDate()` del host una fecha de nacimiento saldría del día anterior en AR (o al revés en Vercel). Números →
 *    `String(n)` (un DNI numérico «30123456» no pasa a «3.0123456e7» hasta 1e21). Fórmulas → su resultado; texto
 *    enriquecido e hipervínculos → su texto.
 *  - ExcelJS con `import()` dinámico (patrón `loadExcelJS` de `lib/reports/xlsx-internal.ts`): solo la subida paga el
 *    `require` (~1 MB). Este archivo es `-internal` con `server-only`: el guard `rep-xlsx-guard` impide que un cliente
 *    lo alcance.
 *
 * Nunca loguea ni devuelve contenido de celdas en los errores (PHI): solo códigos.
 */
import type ExcelJSNs from "exceljs";
import { autodetectMapping, normalizeHeader } from "./columns";
import { finalizeRawRows } from "./read-csv";
import { XLSX_MAX_ENTRIES, XLSX_MAX_UNCOMPRESSED, zipCentralDirectoryStats } from "./zip-guard";
import { IMPORT_LIMITS, type ImportReadError, type RawSheet } from "./types";

export type ReadXlsxResult = { ok: true; sheet: RawSheet; sheetName: string } | { ok: false; error: ImportReadError };

/** Hojas auxiliares que nunca se importan (comparadas con `normalizeHeader`). */
const IGNORED_SHEETS = new Set(["control duplicados", "control de duplicados"]);

async function loadExcelJS(): Promise<typeof ExcelJSNs> {
  // exceljs es CJS: según quién resuelva el `import()` (webpack con el paquete externo, Node ESM, vitest) los nombres
  // llegan sueltos o bajo `default`. Se aceptan las dos formas (igual que lib/reports/xlsx-internal.ts).
  const mod = (await import("exceljs")) as typeof ExcelJSNs & { default?: typeof ExcelJSNs };
  return mod.default ?? mod;
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** Valor de celda de ExcelJS → texto crudo (lo normaliza después IMP-NORM). Exportada para el test. */
export function xlsxCellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return "";
    return `${pad(v.getUTCFullYear(), 4)}-${pad(v.getUTCMonth() + 1)}-${pad(v.getUTCDate())}`;
  }
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (Array.isArray(o.richText)) return o.richText.map((r) => xlsxCellText((r as { text?: unknown }).text)).join("");
    if ("error" in o) return "";
    // Fórmula (también la compartida): vale el resultado cacheado; sin resultado, vacío (no evaluamos fórmulas).
    if ("formula" in o || "sharedFormula" in o) return xlsxCellText(o.result);
    if ("text" in o) return xlsxCellText(o.text);
    if ("result" in o) return xlsxCellText(o.result);
  }
  return "";
}

type Extracted = { header: string[]; rows: { rowNumber: number; cells: string[] }[] };

/** Encabezado = la primera fila con algo; el resto son datos con su número de fila FÍSICO (el que ve el usuario). */
function extractSheet(ws: ExcelJSNs.Worksheet): Extracted | null {
  let header: string[] | null = null;
  const rows: { rowNumber: number; cells: string[] }[] = [];
  ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    const cells: string[] = [];
    for (let c = 1; c <= row.cellCount; c++) cells.push(xlsxCellText(row.getCell(c).value));
    if (!header) {
      if (cells.some((x) => x.trim() !== "")) header = cells;
      return;
    }
    rows.push({ rowNumber, cells });
  });
  return header ? { header, rows } : null;
}

/** Bytes de un .xlsx → la hoja de pacientes con los topes aplicados. */
export async function readXlsxImport(bytes: Uint8Array): Promise<ReadXlsxResult> {
  if (bytes.byteLength > IMPORT_LIMITS.maxBytes) {
    return { ok: false, error: { code: "TOO_BIG", message: "El archivo pesa más de 4 MB." } };
  }
  // ZA-5 (cierre de BC1): el tope de arriba es sobre lo comprimido; ExcelJS infla TODO en memoria. Antes de cargar, lo
  // que declara el directorio central del zip (`zip-guard.ts`, con el porqué y su límite). Un no-zip sale como ilegible
  // sin pagar el `require` de ExcelJS.
  const zip = zipCentralDirectoryStats(bytes);
  if (!zip) return { ok: false, error: { code: "UNREADABLE", message: "No pudimos leer el archivo." } };
  if (zip.uncompressed > XLSX_MAX_UNCOMPRESSED || zip.entries > XLSX_MAX_ENTRIES) {
    return {
      ok: false,
      error: { code: "TOO_BIG", message: "El archivo es demasiado grande para importarlo. Guardalo como CSV y probá de nuevo." },
    };
  }
  const ExcelJS = await loadExcelJS();
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) as unknown as ExcelJSNs.Buffer);
  } catch {
    return { ok: false, error: { code: "UNREADABLE", message: "No pudimos leer el archivo." } };
  }
  let best: { name: string; score: number; data: Extracted } | null = null;
  let tooMany = false;
  for (const ws of wb.worksheets) {
    if (IGNORED_SHEETS.has(normalizeHeader(ws.name))) continue;
    // Antes de recorrer celdas: una hoja con más filas que el tope no se extrae (memoria y tiempo de la función).
    if (ws.actualRowCount > IMPORT_LIMITS.maxRows + 1) {
      tooMany = true;
      continue;
    }
    const data = extractSheet(ws);
    if (!data) continue;
    const score = autodetectMapping(data.header).mapping.fields.filter((f) => f !== null).length;
    // Empate: la primera hoja (orden del libro).
    if (!best || score > best.score) best = { name: ws.name, score, data };
  }
  if (!best) {
    if (tooMany) {
      return {
        ok: false,
        error: { code: "TOO_MANY_ROWS", message: `El archivo tiene más de ${IMPORT_LIMITS.maxRows} filas.` },
      };
    }
    return { ok: false, error: { code: "EMPTY", message: "El archivo está vacío." } };
  }
  const res = finalizeRawRows(best.data.header, best.data.rows);
  return res.ok ? { ok: true, sheet: res.sheet, sheetName: best.name } : res;
}
