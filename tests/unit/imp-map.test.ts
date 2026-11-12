/**
 * BC1 W1 · IMP-MAP: lectura y mapeo del import de pacientes (C-IMP, §B.1-B.2 de bc-design-imp.md).
 * PURO y con datos SINTÉTICOS (nunca el export real de `.docs/`). La hoja «Control duplicados» del
 * XLSX la cubre IMP-UP con ExcelJS.
 */
import { describe, it, expect } from "vitest";
import { CsvParseError, detectCsvDelimiter, parseCsv } from "@/lib/catalog/csv";
import {
  applyMapping,
  autodetectMapping,
  detectImportSource,
  toRawImportPatient,
  validateMapping,
} from "@/lib/patient-import/columns";
import { normalizeImportPatient } from "@/lib/patient-import/normalize";
import { decodeImportBytes, finalizeRawRows, readCsvImport } from "@/lib/patient-import/read-csv";
import { IMPORT_LIMITS, type Mapping } from "@/lib/patient-import/types";

const enc = (s: string) => new TextEncoder().encode(s);

/** Codifica a windows-1252 solo lo que este test usa (Latin-1 + comillas tipográficas). */
function cp1252(s: string): Uint8Array {
  const extra: Record<string, number> = { "“": 0x93, "”": 0x94, "€": 0x80 };
  return Uint8Array.from([...s].map((ch) => extra[ch] ?? ch.charCodeAt(0)));
}

const DRAPP_EN =
  "firstName,lastName,identification,dob,gender,phones,emails,financiers,id,country,createdAt,createdBy,teamID";

function ok<T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> {
  if (!r.ok) throw new Error(`se esperaba ok: ${JSON.stringify(r)}`);
  return r as Extract<T, { ok: true }>;
}

describe("[IMP-MAP] lectura y mapeo", () => {
  it("[IMP-MAP1] preset drapp en inglés: se autodetecta, mapea los 9 campos e ignora country/createdAt/createdBy/teamID", () => {
    const csv =
      `${DRAPP_EN}\n` +
      `Ana,Gómez,30111222,1990-05-04,female,+54 911 2345678; +549 11 8765 4321,ana@x.test,OSDE - 210 #123 456,drp-1,AR,2024-01-01,u1,t1\n`;
    const r = ok(readCsvImport(enc(csv)));
    expect(r.delimiter).toBe(",");
    expect(r.encoding).toBe("utf-8");
    const { source, mapping } = autodetectMapping(r.sheet.header);
    expect(source).toBe("drapp");
    expect(mapping.fields).toEqual([
      "firstName",
      "lastName",
      "documentId",
      "dateOfBirth",
      "sex",
      "phones",
      "emails",
      "coverage",
      "externalId",
      null,
      null,
      null,
      null,
    ]);
    expect(validateMapping(mapping)).toEqual([]);
    const row = applyMapping(mapping, r.sheet.rows[0]);
    expect(row).toEqual({
      rowNumber: 2,
      firstName: "Ana",
      lastName: "Gómez",
      documentId: "30111222",
      dateOfBirth: "1990-05-04",
      sex: "female",
      phones: ["+54 911 2345678; +549 11 8765 4321"],
      emails: ["ana@x.test"],
      coverage: ["OSDE - 210 #123 456"],
      externalId: "drp-1",
      truncatedFields: [],
    });
  });

  it("[IMP-MAP2] preset drapp en castellano (XLSX) y autodetección genérica ES/EN con varias columnas de teléfono", () => {
    const es = ["Nombre", "Apellido", "Documento", "Fecha de nacimiento", "Sexo", "Teléfono", "Email", "Cobertura / Financiador"];
    expect(detectImportSource(es)).toBe("drapp");
    expect(autodetectMapping(es).mapping.fields).toEqual([
      "firstName",
      "lastName",
      "documentId",
      "dateOfBirth",
      "sex",
      "phones",
      "emails",
      "coverage",
    ]);

    const generic = [" APELLIDOS ", "Nombres", "D.N.I.", "F. Nac.", "Celular", "Teléfono fijo", "Correo electrónico", "Obra Social", "Observaciones"];
    const g = autodetectMapping(generic);
    expect(g.source).toBe("generic");
    expect(g.mapping.fields).toEqual([
      "lastName",
      "firstName",
      "documentId",
      "dateOfBirth",
      "phones",
      "phones",
      "emails",
      "coverage",
      null,
    ]);
    expect(validateMapping(g.mapping)).toEqual([]);
    const row = applyMapping(g.mapping, { rowNumber: 7, cells: ["Pérez", "Juan", "", "", "11 5555-0000", " ", "", "", "x"] });
    expect(row.phones).toEqual(["11 5555-0000"]);
    expect(row.documentId).toBe("");

    // Dos columnas de teléfono y dos de cobertura llegan a la normalización como una celda con «; ».
    const two = applyMapping(
      { header: ["n", "a", "t1", "t2", "os1", "os2"], fields: ["firstName", "lastName", "phones", "phones", "coverage", "coverage"] },
      { rowNumber: 3, cells: ["ana", "GÓMEZ", "+54 9 11 2345-6789", "+54 9 11 8765-4321", "OSDE - 210", "IOMA #12"] },
    );
    const raw = toRawImportPatient(two);
    expect(raw).toMatchObject({ phones: "+54 9 11 2345-6789; +54 9 11 8765-4321", coverage: "OSDE - 210; IOMA #12", documentId: null });
    const norm = normalizeImportPatient(raw, { today: "2026-11-12" });
    expect(norm.phones).toHaveLength(2);
    expect(norm.coverages.map((c) => c.insurerName)).toEqual(["OSDE", "IOMA"]);

    // Inglés genérico (no drapp).
    const en = autodetectMapping(["Last Name", "First Name", "DNI", "Birth date", "Mobile", "E-mail", "Insurance"]);
    expect(en.source).toBe("generic");
    expect(en.mapping.fields).toEqual(["lastName", "firstName", "documentId", "dateOfBirth", "phones", "emails", "coverage"]);

    // Mapeo manual inválido: campo único repetido y falta el apellido.
    const bad: Mapping = { header: ["a", "b", "c"], fields: ["firstName", "documentId", "documentId"] };
    const errs = validateMapping(bad).map((e) => e.code).sort();
    expect(errs).toEqual(["DUPLICATE_FIELD", "MISSING_LAST_NAME"]);
    expect(validateMapping({ header: ["a"], fields: ["firstName", "lastName"] }).map((e) => e.code)).toContain(
      "LENGTH_MISMATCH",
    );
    expect(
      validateMapping({ header: ["a", "b"], fields: ["firstName", "nope" as never] }).map((e) => e.code),
    ).toContain("UNKNOWN_FIELD");
  });

  it("[IMP-MAP3] separador ';' detectado del encabezado; el default de parseCsv sigue siendo la coma", () => {
    const csv = 'Apellido;Nombre;DNI;Obra social\nGómez;Ana;30.111.222;"OSDE; 210"\n';
    expect(detectCsvDelimiter(csv)).toBe(";");
    expect(detectCsvDelimiter("a,b;c,d\n")).toBe(",");
    // Un ';' dentro de comillas no cuenta para la detección.
    expect(detectCsvDelimiter('"a;b;c",d\n')).toBe(",");
    // Comportamiento por defecto intacto: sin opciones, ';' es texto.
    expect(parseCsv("a;b\n1;2\n")[0].cells).toEqual(["a;b"]);
    expect(parseCsv("a;b\n1;2\n", { delimiter: ";" })[1].cells).toEqual(["1", "2"]);

    const r = ok(readCsvImport(enc(csv)));
    expect(r.delimiter).toBe(";");
    expect(r.sheet.header).toEqual(["Apellido", "Nombre", "DNI", "Obra social"]);
    expect(r.sheet.rows[0].cells).toEqual(["Gómez", "Ana", "30.111.222", "OSDE; 210"]);
  });

  it("[IMP-MAP4] bytes windows-1252 (Excel en castellano) se decodifican; UTF-8 con BOM queda UTF-8", () => {
    const bytes = cp1252("Nombre,Apellido\nMaría José,Muñoz “Pepa”\n");
    const d = decodeImportBytes(bytes);
    expect(d.encoding).toBe("windows-1252");
    expect(d.text).toBe("Nombre,Apellido\nMaría José,Muñoz “Pepa”\n");
    const r = ok(readCsvImport(bytes));
    expect(r.encoding).toBe("windows-1252");
    expect(r.sheet.rows[0].cells).toEqual(["María José", "Muñoz “Pepa”"]);

    const bom = Uint8Array.from([0xef, 0xbb, 0xbf, ...enc("Nombre,Apellido\nÑandú,Pérez\n")]);
    const u = ok(readCsvImport(bom));
    expect(u.encoding).toBe("utf-8");
    expect(u.sheet.header).toEqual(["Nombre", "Apellido"]);
    expect(u.sheet.rows[0].cells).toEqual(["Ñandú", "Pérez"]);
  });

  it("[IMP-MAP5] comillas laxas: una comilla suelta no rompe el archivo del import; el default sigue estricto", () => {
    const csv =
      'Nombre,Apellido,Notas\n' +
      'Juan "Pepe",Pérez,a\n' + // comilla en medio de un campo sin comillas
      '"Carlos "el" Ruso",Gómez,b\n' + // comillas sin escapar dentro de un campo entre comillas
      '"Lía",Paz"x,c\n' + // comilla en medio después de texto
      '"Ana ""Anita""","Ruiz, h",d\n'; // RFC 4180 normal sigue igual
    expect(() => parseCsv(csv)).toThrow(CsvParseError);
    const recs = parseCsv(csv, { lenientQuotes: true });
    expect(recs.map((r) => r.cells)).toEqual([
      ["Nombre", "Apellido", "Notas"],
      ['Juan "Pepe"', "Pérez", "a"],
      ['Carlos "el" Ruso', "Gómez", "b"],
      ["Lía", 'Paz"x', "c"],
      ['Ana "Anita"', "Ruiz, h", "d"],
    ]);
    const r = ok(readCsvImport(enc(csv)));
    expect(r.sheet.rows.map((x) => x.cells[0])).toEqual(['Juan "Pepe"', 'Carlos "el" Ruso', "Lía", 'Ana "Anita"']);
    // Lo que sí es ilegible (comillas sin cerrar hasta el final) rechaza con la línea.
    const bad = readCsvImport(enc('Nombre,Apellido\n"Ana,Gómez\n'));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toMatchObject({ code: "UNREADABLE", line: 2 });
  });

  it("[IMP-MAP6] topes: 4 MB, 10.000 filas, 40 columnas, 500 caracteres; filas vacías, cortas y largas", () => {
    const big = new Uint8Array(IMPORT_LIMITS.maxBytes + 1).fill(0x61);
    expect(readCsvImport(big)).toMatchObject({ ok: false, error: { code: "TOO_BIG" } });
    expect(readCsvImport(enc(""))).toMatchObject({ ok: false, error: { code: "EMPTY" } });
    expect(readCsvImport(enc("Nombre,Apellido\n\n"))).toMatchObject({ ok: false, error: { code: "NO_DATA_ROWS" } });

    const cols41 = Array.from({ length: 41 }, (_, i) => `c${i}`).join(",");
    expect(readCsvImport(enc(`${cols41}\n${"x,".repeat(40)}x\n`))).toMatchObject({
      ok: false,
      error: { code: "TOO_MANY_COLUMNS" },
    });
    // Columnas vacías al final del encabezado (Excel) no cuentan.
    const cols40 = Array.from({ length: 40 }, (_, i) => `c${i}`).join(",") + ",,,";
    expect(ok(readCsvImport(enc(`${cols40}\nx\n`))).sheet.header).toHaveLength(40);

    const rows = (n: number) => "Nombre,Apellido\n" + "A,B\n".repeat(n);
    expect(ok(readCsvImport(enc(rows(IMPORT_LIMITS.maxRows)))).sheet.rows).toHaveLength(10_000);
    expect(readCsvImport(enc(rows(IMPORT_LIMITS.maxRows + 1)))).toMatchObject({
      ok: false,
      error: { code: "TOO_MANY_ROWS" },
    });

    const long = "x".repeat(600);
    const r = ok(readCsvImport(enc(`Nombre,Apellido,Notas\nAna,${long},z\n,,\nSolo\nLeo,Paz,n,,\nMía,Sol,n,extra\n`)));
    expect(r.sheet.rows.map((x) => x.rowNumber)).toEqual([2, 4, 5, 6]); // la fila 3 (todo vacío) se saltea
    expect(r.sheet.rows[0].cells[1]).toHaveLength(500);
    expect(r.sheet.rows[0].truncated).toEqual([1]);
    expect(r.sheet.rows[1].cells).toEqual(["Solo", "", ""]); // corta → se completa
    expect(r.sheet.rows[2]).toEqual({ rowNumber: 5, cells: ["Leo", "Paz", "n"] }); // vacías de más: sin marca
    expect(r.sheet.rows[3]).toMatchObject({ cells: ["Mía", "Sol", "n"], extraCells: true });

    const m = autodetectMapping(r.sheet.header).mapping;
    expect(applyMapping(m, r.sheet.rows[0]).truncatedFields).toEqual(["lastName"]);

    // El lector XLSX de IMP-UP usa los mismos topes.
    expect(finalizeRawRows(["a", "b"], [{ rowNumber: 2, cells: ["1"] }])).toEqual({
      ok: true,
      sheet: { header: ["a", "b"], rows: [{ rowNumber: 2, cells: ["1", ""] }] },
    });
  });
});
