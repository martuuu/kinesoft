/**
 * CF6d · QF-K (W1, §37.9 Anexo D del plan): contratos PUROS del import y de la «Nota del consultorio» que usan las
 * sesiones de W2 (QF-STG, QF-ACT, QF-COMMIT, QF-PAT, QF-SUP) y W3 (QF-UR, QF-UC, QF-UP).
 *
 *   [CF6D-K1] `normalizeOfficeNote` (C-QF-IMP3, compartida por el import y el perfil).
 *   [CF6D-K2] reporte con «Con nota» y NUNCA el texto (C-QF-IMP7), con PREV_IMPORTED / NOTE_KEPT en «Motivos».
 *   [CF6D-K3] reductor `readyCountsFrom` de la barra de confirmar (C-QF-IMP8): «No importar» deja de contar como nuevo.
 *   [CF6D-K4] textos (C-QF-IMP9 y C-QF-IMP2): «No importar» (decisión) ≠ «Ignorar columna» (mapeo).
 *
 * Se testea el símbolo real y el texto exacto que termina en la pantalla o en el archivo. Datos sintéticos.
 */
import { describe, it, expect } from "vitest";
import {
  normalizeOfficeNote,
  OFFICE_NOTE_COPY,
  OFFICE_NOTE_MAX_CHARS,
  OFFICE_NOTE_RAW_MAX,
  officeNoteStampLabel,
} from "@/lib/patient-office-note-logic";
import { buildImportReportCsv, buildImportReportRows, IMPORT_REPORT_HEADER, type ImportReportRowInput } from "@/lib/patient-import/report";
import { readyCountsFrom, type ReadyUnitShape } from "@/lib/patient-import/ready-counts";
import {
  IMPORT_COPY,
  IMPORT_DECISION_COPY,
  IMPORT_DISCARD_COPY,
  IMPORT_PREV_IMPORTED_COPY,
  IMPORT_RESULT_COPY,
  IMPORT_TABS,
  IMPORT_TAB_HINTS,
  importWarningLabel,
} from "@/lib/patient-import/copy";
import { hasListedWarning, NOTE_KEPT_WARNING, PREV_IMPORTED_WARNING } from "@/lib/patient-import/types";
import { SETUP_COPY } from "@/components/patients/import/setup/setup-copy";

// ── [CF6D-K1] normalizeOfficeNote ───────────────────────────────────────────

describe("[CF6D-K1] normalizeOfficeNote (C-QF-IMP3)", () => {
  const ok = (raw: string | null | undefined) => {
    const r = normalizeOfficeNote(raw);
    if (!r.ok) throw new Error(`esperaba ok: ${r.error}`);
    return r.note;
  };

  it("[CF6D-K1] CRLF → LF (y un CR suelto también es salto)", () => {
    expect(ok("Hola\r\nchau")).toBe("Hola\nchau");
    expect(ok("uno\rdos")).toBe("uno\ndos");
  });

  it("[CF6D-K1] saca controles salvo \\n y \\t (C0, DEL y C1)", () => {
    expect(ok("a\u0000b\u0007c\u007f\u0085d\te\u001bf")).toBe("abcd\tef");
  });

  it("[CF6D-K1] saca bidi U+202A–202E / U+2066–2069, U+200B y U+FEFF", () => {
    expect(ok("‪a‫b‬c‭d‮e⁦f⁧g⁨h⁩i​j﻿k")).toBe("abcdefghijk");
  });

  it("[CF6D-K1] ≤ 2 saltos seguidos (una línea vacía como mucho, aunque tenga espacios)", () => {
    expect(ok("a\n\n\n\nb")).toBe("a\n\nb");
    expect(ok("a\n \n\t\n\nb")).toBe("a\n\nb");
    expect(ok("a\n\nb")).toBe("a\n\nb");
    expect(ok("a\r\n\r\n\r\nb")).toBe("a\n\nb");
  });

  it("[CF6D-K1] trim y «vacío» = null (null, undefined, espacios, solo invisibles)", () => {
    expect(ok("  \n hola \n ")).toBe("hola");
    expect(ok("")).toBeNull();
    expect(ok("   \n\t ")).toBeNull();
    expect(ok(null)).toBeNull();
    expect(ok(undefined)).toBeNull();
    expect(ok("​﻿‮")).toBeNull();
  });

  it("[CF6D-K1] tope = 2000 code points DESPUÉS de normalizar (como `char_length` del CHECK de M40)", () => {
    expect(OFFICE_NOTE_MAX_CHARS).toBe(2000);
    expect(OFFICE_NOTE_RAW_MAX).toBe(4000);
    // 2000 emojis = 4000 unidades UTF-16 pero 2000 code points: entra.
    expect(ok("😀".repeat(2000))).toBe("😀".repeat(2000));
    // Lo invisible que se saca no cuenta.
    expect(ok("a".repeat(2000) + "​".repeat(50))).toHaveLength(2000);
    const r = normalizeOfficeNote("a".repeat(2001));
    expect(r).toEqual({ ok: false, error: OFFICE_NOTE_COPY.tooLong });
    expect(OFFICE_NOTE_COPY.tooLong).toMatch(/2\.000/);
    // El texto del error nunca interpola la nota.
    expect(OFFICE_NOTE_COPY.tooLong).not.toMatch(/a{3}/);
  });

  it("[CF6D-K1] el resultado siempre cumple el CHECK de M40 (≤ 2000 y algún carácter visible)", () => {
    for (const raw of ["x", "   y   ", "\t\tz", "línea 1\n\n\n\nlínea 2", "‮abc‬"]) {
      const n = ok(raw);
      expect(n).not.toBeNull();
      expect([...(n as string)].length).toBeLessThanOrEqual(2000);
      expect(n).toMatch(/\S/);
    }
  });

  it("[CF6D-K1] copy de la nota: título, hint y «Editada por / Borrada por <nombre> · dd/mm» en hora AR", () => {
    expect(OFFICE_NOTE_COPY.title).toBe("Nota del consultorio");
    expect(OFFICE_NOTE_COPY.hint).toBe(
      "Nota interna del equipo: el paciente no la ve. No es historia clínica: lo clínico va en las fichas.",
    );
    // 02:30 UTC del 13-nov = 23:30 AR del 12-nov.
    expect(officeNoteStampLabel({ cleared: false, editedByName: "Ana Gómez", editedAtIso: "2026-11-13T02:30:00.000Z" })).toBe(
      "Editada por Ana Gómez · 12/11",
    );
    expect(officeNoteStampLabel({ cleared: true, editedByName: "Ana Gómez", editedAtIso: "2026-11-13T15:00:00.000Z" })).toBe(
      "Borrada por Ana Gómez · 13/11",
    );
    expect(officeNoteStampLabel({ cleared: false, editedByName: null, editedAtIso: "2026-11-13T15:00:00.000Z" })).toBe(
      "Editada · 13/11",
    );
  });
});

// ── [CF6D-K2] reporte «Con nota» ────────────────────────────────────────────

const SECRET = "Paga en efectivo; NO llamar al 11 4321-8765 (Zulema Quintanilla)";

function stagingRow(over: Partial<ImportReportRowInput> & Record<string, unknown> = {}) {
  return {
    rowNumber: 2,
    externalId: "65f0c0ffee0000000000abcd",
    kind: "NEW",
    status: "APPLIED",
    decision: null,
    conflict: null,
    warnings: [],
    keptReasons: [],
    fillFields: [],
    resultPatientId: "cm3patient000000000000001",
    // La ruta podría pasar la fila de Prisma con la nota colgando: el reporte NUNCA la lee.
    note: SECRET,
    ...over,
  } as ImportReportRowInput & Record<string, unknown>;
}

describe("[CF6D-K2] reporte: «Con nota» sin el texto (C-QF-IMP7)", () => {
  it("[CF6D-K2] columna «Con nota» antes de «Link»; «Sí» o vacío según `hasNote`", () => {
    expect(IMPORT_REPORT_HEADER).toEqual(["Fila", "Id externo", "Resultado", "Motivos", "Campos completados", "Con nota", "Link"]);
    const rows = buildImportReportRows([
      stagingRow({ rowNumber: 2, hasNote: true }),
      stagingRow({ rowNumber: 3, hasNote: false }),
      // Sin `hasNote` (aunque `note` venga con texto): vacío. El booleano lo arma la ruta con una consulta aparte.
      stagingRow({ rowNumber: 4 }),
    ]);
    expect(rows.map((r) => r[5])).toEqual(["Sí", "", ""]);
    expect(rows.map((r) => r[6])).toEqual([
      "/pacientes/cm3patient000000000000001",
      "/pacientes/cm3patient000000000000001",
      "/pacientes/cm3patient000000000000001",
    ]);
  });

  it("[CF6D-K2] el CSV no contiene la nota ni pedazos de ella", () => {
    const csv = buildImportReportCsv([stagingRow({ hasNote: true }), stagingRow({ rowNumber: 3, hasNote: true, kind: "FILL" })]);
    expect(csv).toContain("Con nota");
    for (const piece of [SECRET, "efectivo", "Zulema", "4321"]) expect(csv).not.toContain(piece);
  });

  it("[CF6D-K2] PREV_IMPORTED y NOTE_KEPT salen con su texto en «Motivos»", () => {
    const [prev, kept] = buildImportReportRows([
      stagingRow({ rowNumber: 2, kind: "FILL", status: "SKIPPED", decision: "DISCARD", warnings: ["PREV_IMPORTED"] }),
      stagingRow({ rowNumber: 3, kind: "FILL", warnings: ["NOTE_KEPT"], hasNote: true }),
    ]);
    expect(prev[2]).toBe("Marcado «No importar»");
    expect(prev[3]).toBe("No importar · Ya se importó en una importación anterior.");
    expect(kept[3]).toBe("La ficha ya tenía una nota del consultorio: no la cambiamos.");
    expect(kept[5]).toBe("Sí");
  });
});

// ── [CF6D-K3] readyCountsFrom ───────────────────────────────────────────────

const shape = (over: Partial<ReadyUnitShape>): ReadyUnitShape => ({
  kind: "NEW",
  conflict: null,
  prevImported: false,
  rows: { NONE: 1 },
  units: 1,
  ...over,
});

describe("[CF6D-K3] barra de confirmar: readyCountsFrom (C-QF-IMP8)", () => {
  it("[CF6D-K3] «No importar» deja de contar como nuevo (hoy `readySummary` lo cuenta)", () => {
    const r = readyCountsFrom([
      shape({ kind: "NEW", rows: { NONE: 1 }, units: 10 }),
      shape({ kind: "NEW", rows: { DISCARD: 1 }, units: 3 }),
      shape({ kind: "MERGED", rows: { NONE: 2 }, units: 2 }),
      shape({ kind: "MERGED", rows: { DISCARD: 3 }, units: 1 }),
    ]);
    expect(r).toEqual({ created: 12, filled: 0, same: 0, reactivated: 0, conflicts: 0, notImported: 4, prevImportedSkipped: 0 });
  });

  it("[CF6D-K3] FILL, SAME y REACTIVATE por separado (SAME ya no se pierde)", () => {
    const r = readyCountsFrom([
      shape({ kind: "FILL", units: 5 }),
      shape({ kind: "SAME", units: 4 }),
      shape({ kind: "REACTIVATE", units: 2 }),
      shape({ kind: "FILL", rows: { DISCARD: 1 }, units: 1 }),
    ]);
    expect(r).toMatchObject({ filled: 5, same: 4, reactivated: 2, notImported: 1, created: 0 });
  });

  it("[CF6D-K3] «Ya importados»: DISCARD precargado → prevImportedSkipped; «Completar vacíos» (null) → filled/same", () => {
    const r = readyCountsFrom([
      shape({ kind: "FILL", prevImported: true, rows: { DISCARD: 2 }, units: 7 }),
      shape({ kind: "SAME", prevImported: true, rows: { DISCARD: 1 }, units: 3 }),
      shape({ kind: "FILL", prevImported: true, rows: { NONE: 1 }, units: 2 }),
      shape({ kind: "SAME", prevImported: true, rows: { NONE: 1 }, units: 1 }),
    ]);
    expect(r).toEqual({ created: 0, filled: 2, same: 1, reactivated: 0, conflicts: 0, notImported: 0, prevImportedSkipped: 10 });
  });

  it("[CF6D-K3] SAME con `noteFill` (trae nota y la ficha no tiene) cuenta como «completó», como el commit (QF-COMMIT-H1)", () => {
    const r = readyCountsFrom([
      shape({ kind: "SAME", noteFill: true, units: 2 }),
      shape({ kind: "SAME", noteFill: false, units: 3 }),
      shape({ kind: "FILL", noteFill: true, units: 1 }),
      shape({ kind: "NEW", noteFill: true, units: 4 }),
      shape({ kind: "REACTIVATE", noteFill: true, units: 1 }),
      // Descartado: no escribe nada aunque el server mande `noteFill` (el SQL ya lo pone false con DISCARD).
      shape({ kind: "SAME", prevImported: true, noteFill: true, rows: { DISCARD: 1 }, units: 5 }),
    ]);
    expect(r).toEqual({ created: 4, filled: 3, same: 3, reactivated: 1, conflicts: 0, notImported: 0, prevImportedSkipped: 5 });
  });

  it("[CF6D-K3] unificado con «Separar»: cada fila separada crea uno y el resto del grupo otro", () => {
    expect(readyCountsFrom([shape({ kind: "MERGED", rows: { NONE: 2, SPLIT: 1 }, units: 1 })]).created).toBe(2);
    // Separadas todas menos ninguna: solo las separadas.
    expect(readyCountsFrom([shape({ kind: "MERGED", rows: { SPLIT: 2 }, units: 1 })]).created).toBe(2);
    expect(readyCountsFrom([shape({ kind: "MERGED", rows: { NONE: 1, SPLIT: 2 }, units: 3 })]).created).toBe(9);
  });

  it("[CF6D-K3] conflictos: solo decididos y vivos; las filas «No importar» del archivo cuentan una por una", () => {
    const r = readyCountsFrom([
      // Sin decidir: no cuenta en nada (lo bloquea `confirmBlocker`).
      shape({ kind: "CONFLICT", conflict: "DNI_NAME_DB", rows: { NONE: 1 }, units: 4 }),
      shape({ kind: "CONFLICT", conflict: "DNI_NAME_FILE", rows: { KEEP: 1, NONE: 1 }, units: 1 }),
      // Decididos y vivos.
      shape({ kind: "CONFLICT", conflict: "DNI_NAME_DB", rows: { NO_DNI: 1 }, units: 2 }),
      shape({ kind: "CONFLICT", conflict: "ARCHIVED", rows: { REACTIVATE: 1 }, units: 1 }),
      shape({ kind: "CONFLICT", conflict: "DNI_NAME_FILE", rows: { KEEP: 2, DISCARD: 1 }, units: 1 }),
      // Descartados enteros.
      shape({ kind: "CONFLICT", conflict: "NODNI_DOUBT", rows: { DISCARD: 1 }, units: 2 }),
      shape({ kind: "CONFLICT", conflict: "DOB_FILE", rows: { DISCARD: 2 }, units: 1 }),
    ]);
    expect(r.conflicts).toBe(4);
    // 1 (fila del archivo) + 2 (unidades contra la base) + 2 (filas del archivo).
    expect(r.notImported).toBe(5);
    expect(r.created).toBe(0);
  });

  it("[CF6D-K3] errores, unidades vacías y la lista vacía no suman", () => {
    const zero = { created: 0, filled: 0, same: 0, reactivated: 0, conflicts: 0, notImported: 0, prevImportedSkipped: 0 };
    expect(readyCountsFrom([])).toEqual(zero);
    expect(readyCountsFrom([shape({ kind: "ERROR", rows: { NONE: 1 }, units: 9 }), shape({ rows: {}, units: 5 })])).toEqual(zero);
    expect(readyCountsFrom([shape({ units: 0 }), shape({ units: -3 })])).toEqual(zero);
  });
});

// ── [CF6D-K4] textos ────────────────────────────────────────────────────────

describe("[CF6D-K4] textos del import (C-QF-IMP9, C-QF-IMP2)", () => {
  it("[CF6D-K4] «No importar» (decisión de una fila) ≠ «Ignorar columna» (opción del mapeo)", () => {
    expect(IMPORT_DECISION_COPY.DISCARD).toBe("No importar");
    expect(IMPORT_COPY.mappingIgnore).toBe("Ignorar columna");
    expect(IMPORT_COPY.mappingIgnore).not.toBe(IMPORT_DECISION_COPY.DISCARD);
    expect(SETUP_COPY.mappingIntro).toContain("«Ignorar columna»");
    expect(SETUP_COPY.mappingIntro).not.toContain("No importar");
  });

  it("[CF6D-K4] pastilla, vuelta atrás y resultado", () => {
    expect(IMPORT_DISCARD_COPY.pill).toBe("No se importa");
    expect(IMPORT_DISCARD_COPY.undo).toBe("Volver a incluir");
    expect(IMPORT_DISCARD_COPY.undoPrevImported).toBe("Completar vacíos");
    expect(IMPORT_RESULT_COPY.discarded).toBe("Marcado «No importar»");
  });

  it("[CF6D-K4] reportHint suma «Posponer»; avisos PREV_IMPORTED y NOTE_KEPT con su texto", () => {
    expect(IMPORT_COPY.reportHint).toContain(
      "Los marcados «No importar» quedan listados: los podés importar después con otro archivo",
    );
    expect(IMPORT_COPY.reportHint).toContain("No incluye nombres, DNI ni contactos.");
    expect(importWarningLabel(PREV_IMPORTED_WARNING)).toBe("Ya se importó en una importación anterior.");
    expect(importWarningLabel(NOTE_KEPT_WARNING)).toBe("La ficha ya tenía una nota del consultorio: no la cambiamos.");
  });

  it("[CF6D-K4] pestaña «Ya importados» después de «Completar vacíos», con hint", () => {
    const keys = IMPORT_TABS.map((t) => t.key);
    expect(keys.indexOf("imported")).toBe(keys.indexOf("fill") + 1);
    expect(IMPORT_TABS.find((t) => t.key === "imported")?.label).toBe("Ya importados");
    expect(IMPORT_TAB_HINTS.imported.length).toBeGreaterThan(0);
  });

  it("[CF6D-K4] banner de «Ya importados» con la fecha en hora AR (dd/mm/aaaa)", () => {
    // 02:30 UTC del 13-nov = 23:30 AR del 12-nov.
    expect(IMPORT_PREV_IMPORTED_COPY.banner(4, "2026-11-13T02:30:00.000Z")).toBe(
      "4 pacientes de este archivo ya se importaron (el 12/11/2026). No se importan de nuevo salvo que elijas «Completar vacíos».",
    );
    expect(IMPORT_PREV_IMPORTED_COPY.banner(1, "2026-11-13T15:00:00.000Z")).toBe(
      "1 paciente de este archivo ya se importó (el 13/11/2026). No se importa de nuevo salvo que elijas «Completar vacíos».",
    );
  });

  it("[CF6D-K4] PREV_IMPORTED sola no lleva la fila a «Errores y advertencias»; NOTE_KEPT y el resto sí", () => {
    expect(hasListedWarning([])).toBe(false);
    expect(hasListedWarning([PREV_IMPORTED_WARNING])).toBe(false);
    expect(hasListedWarning([PREV_IMPORTED_WARNING, "DNI_FROM_CUIT"])).toBe(true);
    expect(hasListedWarning([NOTE_KEPT_WARNING])).toBe(true);
  });

  it("[CF6D-K4] copy nuevo sin tuteo ni jerga («lote», «staging»)", () => {
    const all = JSON.stringify([
      IMPORT_DISCARD_COPY,
      IMPORT_TAB_HINTS,
      IMPORT_PREV_IMPORTED_COPY.banner(3, "2026-11-13T15:00:00.000Z"),
      OFFICE_NOTE_COPY,
      importWarningLabel(PREV_IMPORTED_WARNING),
      importWarningLabel(NOTE_KEPT_WARNING),
      IMPORT_COPY.reportHint,
    ]);
    expect(all).not.toMatch(/\b(tú|puedes|tienes|quieres|elige|sube)\b/i);
    expect(all).not.toMatch(/\b(staging|batch|matchKey|lote)\b/i);
  });
});
