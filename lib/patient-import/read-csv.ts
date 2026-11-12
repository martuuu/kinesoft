/**
 * Lectura del CSV de «Importar pacientes» (BC1 IMP-MAP, §B.1). PURO: bytes → filas crudas.
 *
 * - Decodifica UTF-8 `fatal` y, si los bytes no son UTF-8 válido, windows-1252: es lo que guarda Excel
 *   en castellano con «Guardar como CSV»; leerlo como UTF-8 no-fatal dejaría «Mu�oz» en la ficha.
 * - Separador `,` o `;` detectado del encabezado y comillas laxas (opciones aditivas de `parseCsv`).
 * - Aplica los topes (`IMPORT_LIMITS`). `finalizeRawRows` es la misma regla para el lector XLSX de
 *   IMP-UP, así un archivo da el mismo resultado sin importar el formato.
 *
 * Nunca loguea ni devuelve contenido de celdas en los errores (PHI): solo códigos y números de línea.
 */
import { CsvParseError, detectCsvDelimiter, parseCsv, type CsvDelimiter } from "@/lib/catalog/csv";
import { IMPORT_LIMITS, type ImportReadError, type RawRow, type RawSheet } from "./types";

export type { CsvDelimiter };
export type ImportTextEncoding = "utf-8" | "windows-1252";

export type ReadCsvResult =
  | { ok: true; sheet: RawSheet; encoding: ImportTextEncoding; delimiter: CsvDelimiter }
  | { ok: false; error: ImportReadError };

export type FinalizeResult = { ok: true; sheet: RawSheet } | { ok: false; error: ImportReadError };

/** UTF-8 estricto (con o sin BOM) o windows-1252 como fallback. El BOM se quita. */
export function decodeImportBytes(bytes: Uint8Array): { text: string; encoding: ImportTextEncoding } {
  try {
    // `ignoreBOM: false` (default) ya descarta el BOM UTF-8.
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { text, encoding: "utf-8" };
  } catch {
    // windows-1252 decodifica cualquier byte: no hay tercer intento.
    return { text: decodeWindows1252(bytes), encoding: "windows-1252" };
  }
}

/**
 * 0x80-0x9F de windows-1252 (los únicos bytes que difieren de Latin-1). A mano y no con
 * `new TextDecoder("windows-1252")`: medido en Node 20 local (12-nov), ese decoder los trata como Latin-1 y
 * deja las comillas tipográficas de Excel (0x93/0x94) como caracteres de control U+0093/U+0094.
 * Los 5 bytes sin asignar (0x81, 0x8D, 0x8F, 0x90, 0x9D) quedan como su código, igual que el estándar.
 */
const CP1252_HIGH = [
  0x20ac, 0x81, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x8d, 0x017d,
  0x8f, 0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x9d,
  0x017e, 0x0178,
];

function decodeWindows1252(bytes: Uint8Array): string {
  let out = "";
  const CHUNK = 8192;
  for (let start = 0; start < bytes.length; start += CHUNK) {
    const codes: number[] = [];
    const end = Math.min(bytes.length, start + CHUNK);
    for (let i = start; i < end; i++) {
      const b = bytes[i];
      codes.push(b >= 0x80 && b <= 0x9f ? CP1252_HIGH[b - 0x80] : b);
    }
    out += String.fromCharCode(...codes);
  }
  return out;
}

const isBlank = (c: string) => c.trim() === "";

/**
 * Normaliza encabezado + filas a los topes: saca las columnas vacías del final del encabezado (Excel
 * las deja), rechaza > 40 columnas o > 10.000 filas, saltea filas todo vacías, completa las cortas,
 * descarta las celdas de más (marcando `extraCells` si alguna tenía texto) y corta las celdas largas
 * a 500 caracteres (marcando `truncated`). Cortar y no rechazar: una columna «Observaciones» larga que
 * ni siquiera se mapea no debería tirar abajo el archivo entero.
 */
export function finalizeRawRows(
  headerIn: string[],
  rowsIn: { rowNumber: number; cells: string[] }[],
): FinalizeResult {
  const header = headerIn.map((h) => h.trim());
  while (header.length > 0 && header[header.length - 1] === "") header.pop();
  if (header.length === 0) return { ok: false, error: { code: "EMPTY", message: "El archivo no tiene encabezado." } };
  if (header.length > IMPORT_LIMITS.maxColumns) {
    return {
      ok: false,
      error: {
        code: "TOO_MANY_COLUMNS",
        message: `El archivo tiene ${header.length} columnas; el máximo es ${IMPORT_LIMITS.maxColumns}.`,
      },
    };
  }
  const width = header.length;
  const rows: RawRow[] = [];
  for (const r of rowsIn) {
    if (r.cells.every(isBlank)) continue;
    if (rows.length === IMPORT_LIMITS.maxRows) {
      return {
        ok: false,
        error: {
          code: "TOO_MANY_ROWS",
          message: `El archivo tiene más de ${IMPORT_LIMITS.maxRows.toLocaleString("es-AR")} filas. Partilo en varios.`,
          line: r.rowNumber,
        },
      };
    }
    const cells: string[] = [];
    const truncated: number[] = [];
    for (let i = 0; i < width; i++) {
      const c = r.cells[i] ?? "";
      if (c.length > IMPORT_LIMITS.maxCellChars) {
        cells.push(c.slice(0, IMPORT_LIMITS.maxCellChars));
        truncated.push(i);
      } else {
        cells.push(c);
      }
    }
    const row: RawRow = { rowNumber: r.rowNumber, cells };
    if (truncated.length > 0) row.truncated = truncated;
    if (r.cells.slice(width).some((c) => !isBlank(c))) row.extraCells = true;
    rows.push(row);
  }
  if (rows.length === 0) {
    return { ok: false, error: { code: "NO_DATA_ROWS", message: "El archivo no tiene filas de pacientes." } };
  }
  return { ok: true, sheet: { header, rows } };
}

/** Bytes de un CSV → hoja cruda con los topes aplicados. */
export function readCsvImport(bytes: Uint8Array): ReadCsvResult {
  if (bytes.byteLength > IMPORT_LIMITS.maxBytes) {
    return { ok: false, error: { code: "TOO_BIG", message: "El archivo pesa más de 4 MB." } };
  }
  const { text, encoding } = decodeImportBytes(bytes);
  if (text.trim() === "") return { ok: false, error: { code: "EMPTY", message: "El archivo está vacío." } };
  const delimiter = detectCsvDelimiter(text);
  let records;
  try {
    records = parseCsv(text, { delimiter, lenientQuotes: true });
  } catch (e) {
    if (e instanceof CsvParseError) {
      return {
        ok: false,
        error: { code: "UNREADABLE", message: `No pudimos leer el archivo (línea ${e.line}).`, line: e.line },
      };
    }
    throw e;
  }
  if (records.length === 0) return { ok: false, error: { code: "EMPTY", message: "El archivo está vacío." } };
  const [head, ...rest] = records;
  const res = finalizeRawRows(
    head.cells,
    rest.map((r) => ({ rowNumber: r.line, cells: r.cells })),
  );
  return res.ok ? { ok: true, sheet: res.sheet, encoding, delimiter } : res;
}
