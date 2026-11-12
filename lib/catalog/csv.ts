/**
 * Parser CSV RFC 4180 mínimo para los archivos del catálogo (`prisma/catalog/`,
 * contrato B1.1/B1.2): UTF-8, coma, header obligatorio, comillas dobles con
 * `""` como escape y saltos de línea dentro de comillas. Propio y sin
 * dependencias (regla del repo: nada de paquetes npm nuevos); `lib/csv.ts` es
 * el ESCRITOR del export de pacientes, no parsea.
 *
 * Lógica PURA (sin fs): recibe el texto y devuelve filas con su número de
 * línea física, para que los conflictos del import apunten a la línea exacta
 * del archivo.
 */

export class CsvParseError extends Error {
  constructor(
    message: string,
    readonly line: number,
  ) {
    super(`línea ${line}: ${message}`);
    this.name = "CsvParseError";
  }
}

export type CsvRecord = { line: number; cells: string[] };

export type CsvDelimiter = "," | ";";

/**
 * Opciones ADITIVAS (BC1 IMP-MAP, import de pacientes). Sin opciones el parser es exactamente el
 * de siempre (catálogo): coma y comillas estrictas.
 * - `delimiter`: `;` es lo que exporta Excel en castellano (la coma es el separador decimal).
 * - `lenientQuotes`: las planillas de los consultorios traen apodos entre comillas sin escapar
 *   (`Juan "Pepe"`); rechazar las 6.000 filas por una comilla es peor que leerla literal. Una `"` en
 *   medio de un campo sin comillas es texto; dentro de un campo entre comillas, una `"` cierra solo si
 *   la sigue el separador, un fin de línea o el fin del archivo (si no, es texto); texto después de
 *   cerrar se agrega al campo. Las comillas sin cerrar al final del archivo siguen siendo error.
 */
export type CsvParseOptions = { delimiter?: CsvDelimiter; lenientQuotes?: boolean };

/**
 * Separador del archivo según la PRIMERA línea (fuera de comillas): `;` solo si hay más `;` que `,`.
 * Un encabezado drapp/genérico no tiene ninguno de los dos dentro de los nombres de columna.
 */
export function detectCsvDelimiter(text: string): CsvDelimiter {
  let commas = 0;
  let semis = 0;
  let quoted = false;
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (ch === "\n" || ch === "\r") break;
    else if (ch === ",") commas++;
    else if (ch === ";") semis++;
  }
  return semis > commas ? ";" : ",";
}

/** Tokeniza el texto en registros. Ignora el BOM y los registros vacíos. */
export function parseCsv(text: string, options: CsvParseOptions = {}): CsvRecord[] {
  const delimiter = options.delimiter ?? ",";
  const lenient = options.lenientQuotes === true;
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const out: CsvRecord[] = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false; // dentro de un campo entre comillas
  let wasQuoted = false; // el campo actual abrió con comillas
  let line = 1;
  let recordLine = 1;

  const endCell = () => {
    cells.push(cell);
    cell = "";
    wasQuoted = false;
  };
  const endRecord = () => {
    endCell();
    // Una línea en blanco (un solo campo vacío sin comillas) no es un registro.
    if (!(cells.length === 1 && cells[0] === "")) out.push({ line: recordLine, cells });
    cells = [];
  };

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        const next = src[i + 1];
        if (next === '"') {
          cell += '"';
          i++;
        } else if (
          lenient &&
          next !== undefined &&
          next !== delimiter &&
          next !== "\n" &&
          next !== "\r"
        ) {
          cell += '"'; // comilla sin escapar dentro del campo: texto
        } else {
          quoted = false;
        }
      } else {
        if (ch === "\n") line++;
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      if (cell !== "" || wasQuoted) {
        if (!lenient) throw new CsvParseError("comilla en medio de un campo sin comillas", line);
        cell += ch;
        continue;
      }
      quoted = true;
      wasQuoted = true;
    } else if (ch === delimiter) {
      endCell();
    } else if (ch === "\r" && src[i + 1] === "\n") {
      // CRLF: lo consume el "\n" siguiente.
    } else if (ch === "\n") {
      endRecord();
      line++;
      recordLine = line;
    } else {
      if (wasQuoted && !lenient) throw new CsvParseError("texto después de cerrar comillas", line);
      cell += ch;
    }
  }
  if (quoted) throw new CsvParseError("comillas sin cerrar", recordLine);
  if (cell !== "" || cells.length > 0 || wasQuoted) endRecord();
  return out;
}

export type CsvTable = {
  header: string[];
  rows: { line: number; values: Record<string, string> }[];
  /** Filas cuyo número de columnas no coincide con el header (no se mapean). */
  malformed: { line: number; got: number; expected: number }[];
};

/** `parseCsv` + mapeo por header (los nombres de columna se trimean). */
export function parseCsvTable(text: string): CsvTable {
  const records = parseCsv(text);
  if (records.length === 0) return { header: [], rows: [], malformed: [] };
  const header = records[0].cells.map((h) => h.trim());
  const rows: CsvTable["rows"] = [];
  const malformed: CsvTable["malformed"] = [];
  for (const r of records.slice(1)) {
    if (r.cells.length !== header.length) {
      malformed.push({ line: r.line, got: r.cells.length, expected: header.length });
      continue;
    }
    const values: Record<string, string> = {};
    header.forEach((h, i) => (values[h] = r.cells[i]));
    rows.push({ line: r.line, values });
  }
  return { header, rows, malformed };
}
