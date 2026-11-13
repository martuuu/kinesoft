/**
 * BC1 · ZF1 (cierre): guardas del server de «Importar pacientes» que se prueban sin base.
 *
 *   [ZA-5] el tope de 4 MB es sobre el .xlsx COMPRIMIDO y ExcelJS infla todo en memoria: un zip armado (o recibido de un
 *          tercero) con un `sharedStrings.xml` de GB tumba la función. Antes del `load` se suman los tamaños SIN
 *          comprimir del directorio central del zip y se rechaza > 64 MB o > 500 entradas (`TOO_BIG`).
 *   [ZA-7] AGENTS §4 («`where: { tenantId }` a mano»): ningún `patientImportBatch.update` de `lib/patient-import.ts`
 *          busca el lote solo por id (hoy no explotable porque la misma tx ya lo leyó con el tenant, pero en prod la
 *          conexión es BYPASSRLS y un refactor que mueva esa lectura lo vuelve un write cruzado).
 *
 * Zips SINTÉTICOS armados acá (nunca un archivo real de pacientes).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { XLSX_MAX_ENTRIES, XLSX_MAX_UNCOMPRESSED, zipCentralDirectoryStats } from "@/lib/patient-import/zip-guard";
import { readXlsxImport } from "@/lib/patient-import/xlsx-read-internal";

/** Directorio central + EOCD de un zip con estas entradas (sin datos: el guard solo lee el directorio). */
function fakeZip(entries: { name: string; uncompressed: number }[], opts: { comment?: string } = {}): Uint8Array {
  const parts: number[] = [];
  const u16 = (n: number) => parts.push(n & 0xff, (n >>> 8) & 0xff);
  const u32 = (n: number) => parts.push(n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff);
  // 30 bytes de «datos» para que el directorio central no empiece en 0.
  for (let i = 0; i < 30; i++) parts.push(0);
  const cdOffset = parts.length;
  for (const e of entries) {
    const name = new TextEncoder().encode(e.name);
    u32(0x02014b50);
    u16(20); // versión que lo hizo
    u16(20); // versión para extraer
    u16(0); // flags
    u16(8); // deflate
    u16(0); // hora
    u16(0); // fecha
    u32(0); // crc
    u32(10); // comprimido
    u32(e.uncompressed); // SIN comprimir (+24)
    u16(name.length); // +28
    u16(0); // extra (+30)
    u16(0); // comentario (+32)
    u16(0); // disco
    u16(0); // atributos internos
    u32(0); // atributos externos
    u32(0); // offset del header local
    parts.push(...name);
  }
  const cdSize = parts.length - cdOffset;
  const comment = new TextEncoder().encode(opts.comment ?? "");
  u32(0x06054b50);
  u16(0);
  u16(0);
  u16(entries.length);
  u16(entries.length);
  u32(cdSize);
  u32(cdOffset);
  u16(comment.length);
  parts.push(...comment);
  return Uint8Array.from(parts);
}

async function realXlsx(): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Pacientes");
  ws.addRow(["Nombre", "Apellido", "DNI"]);
  ws.addRow(["Sintética", "Prueba", "30111222"]);
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

describe("[ZA-5] zip bomb: tope de lo que ExcelJS va a inflar", () => {
  it("[ZA-5] suma los tamaños sin comprimir del directorio central (con comentario al final del zip)", () => {
    expect(
      zipCentralDirectoryStats(fakeZip([{ name: "a.xml", uncompressed: 100 }, { name: "b.xml", uncompressed: 250 }], { comment: "hola" })),
    ).toEqual({ entries: 2, uncompressed: 350 });
  });

  it("[ZA-5] un .xlsx real de ExcelJS se lee con sus entradas y queda muy debajo del tope", async () => {
    const s = zipCentralDirectoryStats(await realXlsx());
    expect(s).not.toBeNull();
    expect(s!.entries).toBeGreaterThan(3);
    expect(s!.uncompressed).toBeLessThan(XLSX_MAX_UNCOMPRESSED);
  });

  it("[ZA-5] sin EOCD o con el directorio fuera del archivo → null (lo rechaza el lector como ilegible)", () => {
    expect(zipCentralDirectoryStats(new TextEncoder().encode("esto no es un zip"))).toBeNull();
    const z = fakeZip([{ name: "a.xml", uncompressed: 1 }]);
    // offset del directorio central apuntando afuera
    const bad = z.slice();
    const eocd = bad.length - 22;
    bad[eocd + 16] = 0xff;
    bad[eocd + 17] = 0xff;
    expect(zipCentralDirectoryStats(bad)).toBeNull();
  });

  it("[ZA-5] readXlsxImport rechaza con TOO_BIG > 64 MB inflados o > 500 entradas, ANTES de cargar; el real pasa", async () => {
    const huge = await readXlsxImport(fakeZip([{ name: "xl/sharedStrings.xml", uncompressed: XLSX_MAX_UNCOMPRESSED + 1 }]));
    expect(huge).toMatchObject({ ok: false, error: { code: "TOO_BIG" } });
    const split = await readXlsxImport(
      fakeZip([
        { name: "a.xml", uncompressed: XLSX_MAX_UNCOMPRESSED / 2 },
        { name: "b.xml", uncompressed: XLSX_MAX_UNCOMPRESSED / 2 + 1 },
      ]),
    );
    expect(split).toMatchObject({ ok: false, error: { code: "TOO_BIG" } });
    const many = await readXlsxImport(fakeZip(Array.from({ length: XLSX_MAX_ENTRIES + 1 }, (_, i) => ({ name: `x${i}`, uncompressed: 1 }))));
    expect(many).toMatchObject({ ok: false, error: { code: "TOO_BIG" } });
    expect(await readXlsxImport(new TextEncoder().encode("no es un zip"))).toMatchObject({ ok: false, error: { code: "UNREADABLE" } });
    const real = await readXlsxImport(await realXlsx());
    expect(real).toMatchObject({ ok: true, sheetName: "Pacientes" });
  });
});

describe("[ZA-7] lib/patient-import.ts: todo update del lote lleva el tenant en el where", () => {
  it("[ZA-7] ningún `patientImportBatch.update({ where: { id: … } })` sin tenantId", () => {
    const src = readFileSync(resolve(process.cwd(), "lib/patient-import.ts"), "utf8");
    const calls = [...src.matchAll(/patientImportBatch\.update(?:Many)?\(\{\s*where:\s*\{([^}]*)\}/g)].map((m) => m[1]);
    expect(calls.length).toBeGreaterThanOrEqual(7);
    for (const where of calls) expect(where, where).toMatch(/tenantId/);
  });
});
