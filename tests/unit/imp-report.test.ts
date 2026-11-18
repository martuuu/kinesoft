/**
 * BC1 · IMP-RPT (C-IMP6, §B.8-B.9 de `wip-20/bc-design-imp.md`): reporte CSV del import sin PHI, decisión pura de
 * «deshacer» (archivar o mantener, con motivos) y copy. Datos SINTÉTICOS (nunca el archivo real de `.docs/`).
 *
 * Se testea el símbolo real (`buildImportReportCsv`, `decideUndo`, …) y el efecto observable: el texto exacto que
 * termina en el archivo y la acción que recibe cada paciente.
 */
import { describe, it, expect } from "vitest";
import {
  buildImportReportCsv,
  buildImportReportRows,
  IMPORT_REPORT_HEADER,
  type ImportReportRowInput,
} from "@/lib/patient-import/report";
import {
  decideUndo,
  reimportMode,
  undoUntilFor,
  undoWindowState,
  UNDO_RELATIONS,
  type UndoPatientFacts,
} from "@/lib/patient-import/undo-logic";
import {
  IMPORT_TABS,
  IMPORT_BADGES,
  IMPORT_ASSIGN_COPY,
  IMPORT_UNDO_COPY,
  IMPORT_RESULT_COPY,
  IMPORT_KEPT_REASON_COPY,
  IMPORT_CONFLICT_CODES,
  IMPORT_CONFLICT_COPY,
  IMPORT_DECISION_COPY,
  importWarningLabel,
  IMPORT_ERROR_COPY,
  IMPORT_INSURER_COPY,
} from "@/lib/patient-import/copy";
import { IMPORT_DECISIONS } from "@/lib/patient-import/types";

// ── Fixtures sintéticos ─────────────────────────────────────────────────────

const PHI = {
  firstName: "Zulema",
  lastName: "Quintanilla",
  documentId: "31.987.654",
  phone: "+54 9 11 4321-8765",
  email: "zulema.q@example.test",
};

/** Fila de staging tal como la leería la ruta: con `data`/`source` (PHI) colgando, que el reporte debe ignorar. */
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
    data: { ...PHI },
    source: { firstName: PHI.firstName, identification: PHI.documentId, phones: PHI.phone, emails: PHI.email },
    ...over,
  } as ImportReportRowInput & Record<string, unknown>;
}

const T0 = new Date("2026-11-12T15:00:00.000Z");

function facts(over: Partial<UndoPatientFacts> = {}): UndoPatientFacts {
  return {
    patientId: "cm3patient000000000000001",
    batchId: "batch-1",
    importBatchId: "batch-1",
    archivedAt: null,
    userId: null,
    updatedAt: T0,
    appliedAt: T0,
    relations: {},
    coverages: [{ insurer: "OSDE", insurerId: "ins-1", payerPlanId: null, planName: "210", memberId: "123", copagoCents: null, validUntil: null }],
    importedCoverage: { insurer: "OSDE", insurerId: "ins-1", payerPlanId: null, planName: "210", memberId: "123", copagoCents: null, validUntil: null },
    ...over,
  };
}

// ── [IMP-RPT1] columnas y resultado por fila ────────────────────────────────

describe("[IMP-RPT1] reporte: columnas y resultado", () => {
  it("[IMP-RPT1] encabezado fijo y una fila por fila del archivo, ordenadas por número de fila", () => {
    // CF6d (QF-K, C-QF-IMP7): + «Con nota» antes de «Link» (el texto de la nota nunca: [CF6D-K2]).
    expect(IMPORT_REPORT_HEADER).toEqual(["Fila", "Id externo", "Resultado", "Motivos", "Campos completados", "Con nota", "Link"]);
    const rows = buildImportReportRows([
      stagingRow({ rowNumber: 5, kind: "FILL", fillFields: ["dateOfBirth", "otherPhones"], resultPatientId: "p5" }),
      stagingRow({ rowNumber: 3, kind: "ERROR", status: "SKIPPED", warnings: ["NAME_MISSING"], resultPatientId: null, externalId: null }),
      stagingRow({ rowNumber: 4, kind: "MERGED", resultPatientId: "p4" }),
    ]);
    expect(rows.map((r) => r[0])).toEqual(["3", "4", "5"]);
    expect(rows[0]).toEqual(["3", "", "No se importó", "Falta el nombre o el apellido: la fila no se puede importar.", "", "", ""]);
    expect(rows[1].slice(2)).toEqual(["Creado (unificado)", "", "", "", "/pacientes/p4"]);
    expect(rows[2].slice(2)).toEqual(["Completó vacíos", "", "Fecha de nacimiento · Otros teléfonos", "", "/pacientes/p5"]);
  });

  it("[IMP-RPT1] resultados de conflictos decididos, deshacer y pendientes", () => {
    const res = (o: Partial<ImportReportRowInput>) => buildImportReportRows([stagingRow(o)])[0][2];
    expect(res({ kind: "CONFLICT", conflict: "DNI_NAME_FILE", decision: "NO_DNI" })).toBe("Creado sin DNI");
    expect(res({ kind: "CONFLICT", conflict: "DNI_NAME_FILE", decision: "DISCARD", status: "SKIPPED" })).toBe("Marcado «No importar»"); // CF6d (C-QF-IMP9)
    expect(res({ kind: "CONFLICT", conflict: "ARCHIVED", decision: "REACTIVATE" })).toBe("Reactivado");
    expect(res({ kind: "CONFLICT", conflict: "NODNI_DOUBT", decision: "SAME_PERSON" })).toBe("Completó vacíos");
    expect(res({ kind: "REACTIVATE" })).toBe("Reactivado");
    expect(res({ kind: "SAME", status: "SKIPPED" })).toBe("Ya estaba, sin cambios");
    expect(res({ status: "UNDONE" })).toBe("Import deshecho");
    expect(res({ status: "KEPT", keptReasons: ["booking"] })).toBe("Se mantuvo al deshacer");
    expect(res({ status: "NEEDS_REVIEW" })).toBe("Para revisar");
    expect(res({ status: "PENDING" })).toBe("Pendiente");
  });

  it("[IMP-RPT1] los motivos suman conflicto, decisión, avisos y motivos de «se mantuvo»", () => {
    const [row] = buildImportReportRows([
      stagingRow({ kind: "CONFLICT", conflict: "DNI_NAME_FILE", decision: "NO_DNI", warnings: ["DNI_FROM_CUIT"], status: "KEPT", keptReasons: ["booking", "edited"] }),
    ]);
    expect(row[3]).toBe(
      "Mismo DNI, otra persona · Crear sin DNI · El documento parecía un CUIT: guardamos el DNI del medio. · " +
        "Tiene turnos · Se modificó después de importarlo",
    );
  });

  it("[IMP-RPT1] CSV: BOM para Excel, encabezado y filas con `\\n`", () => {
    const csv = buildImportReportCsv([stagingRow({ rowNumber: 2 })]);
    expect(csv.startsWith("﻿")).toBe(true);
    const lines = csv.slice(1).split("\n");
    expect(lines[0]).toBe("Fila,Id externo,Resultado,Motivos,Campos completados,Con nota,Link");
    expect(lines[1]).toBe("2,65f0c0ffee0000000000abcd,Creado,,,,/pacientes/cm3patient000000000000001");
    expect(lines).toHaveLength(2);
  });

  it("[IMP-RPT1] link absoluto cuando se pasa el origen", () => {
    const [row] = buildImportReportRows([stagingRow({ resultPatientId: "pX" })], { origin: "https://app.example.test/" });
    expect(row[6]).toBe("https://app.example.test/pacientes/pX");
  });
});

// ── [IMP-RPT2] sin PHI y celdas seguras ─────────────────────────────────────

describe("[IMP-RPT2] reporte sin PHI (D-IMP-3)", () => {
  it("[IMP-RPT2] el CSV no contiene nombre, DNI ni contacto aunque la fila de staging los traiga", () => {
    const csv = buildImportReportCsv([
      stagingRow({ rowNumber: 2 }),
      stagingRow({ rowNumber: 3, kind: "FILL", fillFields: ["phone", "email", "documentId"] }),
      stagingRow({ rowNumber: 4, kind: "CONFLICT", conflict: "DNI_NAME_DB", decision: "KEEP", matchPatientId: "pm" }),
    ]);
    const digits = PHI.documentId.replace(/\D/g, "");
    for (const needle of [PHI.firstName, PHI.lastName, PHI.documentId, digits, PHI.email, "4321", "8765"]) {
      expect(csv).not.toContain(needle);
    }
    // Los campos completados van por NOMBRE, nunca con el valor.
    expect(csv).toContain("Teléfono · Email · DNI");
  });

  it("[IMP-RPT2] códigos desconocidos (avisos, motivos, campos, conflicto) nunca se vuelcan crudos", () => {
    const [row] = buildImportReportRows([
      stagingRow({
        kind: "CONFLICT",
        conflict: `Zulema ${PHI.documentId}`,
        warnings: [`teléfono ${PHI.phone}`],
        keptReasons: [PHI.email],
        fillFields: [PHI.lastName, "sex"],
      }),
    ]);
    const joined = row.join("|");
    expect(joined).not.toContain(PHI.lastName);
    expect(joined).not.toContain(PHI.documentId);
    expect(joined).not.toContain(PHI.email);
    expect(joined).not.toContain("4321");
    expect(row[4]).toBe("Sexo");
  });

  it("[IMP-RPT2] un id externo que parece DNI, CUIT, teléfono o email no se escribe", () => {
    for (const ext of ["31987654", "20319876547", "1143218765", "z@example.test", "31.987.654", "+54 9 11 4321-8765"]) {
      const [row] = buildImportReportRows([stagingRow({ externalId: ext })]);
      expect(row[1], ext).toBe("");
    }
    const [ok] = buildImportReportRows([stagingRow({ externalId: "abc-42" })]);
    expect(ok[1]).toBe("abc-42");
  });

  it("[IMP-RPT2] un id externo con fórmula sale neutralizado (csvCell) y un id de paciente raro no arma link", () => {
    const csv = buildImportReportCsv([stagingRow({ externalId: "=HYPERLINK(\"x\")", resultPatientId: "../../x?y" })]);
    const line = csv.slice(1).split("\n")[1];
    expect(line.startsWith(`2,"'=HYPERLINK(""x"")",Creado,`)).toBe(true);
    expect(line.endsWith(",")).toBe(true);
  });
});

// ── [IMP-RPT3] deshacer: un caso por criterio de «tocado» (§B.8 literal) ─────

describe("[IMP-RPT3] decideUndo: criterios de §B.8", () => {
  it("[IMP-RPT3] creado por el lote y no tocado → ARCHIVE sin motivos", () => {
    expect(decideUndo(facts())).toEqual({ patientId: "cm3patient000000000000001", action: "ARCHIVE", reasons: [] });
  });

  it("[IMP-RPT3] la lista de relaciones es la literal de §B.8 (+ ClinicalCase y PortalLinkRequest, IMP-UNDO-2)", () => {
    expect(UNDO_RELATIONS.map((r) => r.model)).toEqual([
      "Booking",
      "ClinicalNote",
      "PatientFile",
      "PatientDocument",
      "OnlineCharge",
      "TreatmentProgram",
      "EvaScore",
      "PatientShare",
      "PatientChangeRequest",
      "WhatsAppMessage",
      "EmergencyContact",
      "PatientExerciseShare",
      // INT-W3 (IMP-UNDO-2, default revertible).
      "ClinicalCase",
      "PortalLinkRequest",
      // BC2 (W0-REV-2): grants de HC y resumen por autor.
      "ClinicalAccessGrant",
      "PatientClinicalSummary",
    ]);
  });

  for (const rel of [
    "booking",
    "clinical_note",
    "patient_file",
    "patient_document",
    "online_charge",
    "treatment_program",
    "eva_score",
    "patient_share",
    "patient_change_request",
    "whatsapp_message",
    "emergency_contact",
    "patient_exercise_share",
    "clinical_case",
    "portal_link_request",
    "clinical_access_grant",
    "clinical_summary",
  ] as const) {
    it(`[IMP-RPT3] con filas en ${rel} → KEEP «${IMPORT_KEPT_REASON_COPY[rel]}»`, () => {
      const d = decideUndo(facts({ relations: { [rel]: 1 } }));
      expect(d).toEqual({ patientId: "cm3patient000000000000001", action: "KEEP", reasons: [rel] });
      // 0 filas no cuenta.
      expect(decideUndo(facts({ relations: { [rel]: 0 } })).action).toBe("ARCHIVE");
    });
  }

  it("[IMP-RPT3] userId no nulo (cuenta del portal) → KEEP", () => {
    expect(decideUndo(facts({ userId: "u1" })).reasons).toEqual(["portal_account"]);
  });

  it("[IMP-RPT3] updatedAt > appliedAt → KEEP «edited»; igual no cuenta (el commit escribe los dos con T)", () => {
    expect(decideUndo(facts({ updatedAt: new Date(T0.getTime() + 1) })).reasons).toEqual(["edited"]);
    expect(decideUndo(facts({ updatedAt: new Date(T0.getTime()) })).action).toBe("ARCHIVE");
  });

  it("[ZB-6] con turno, «edited» no se suma (el trigger de auto-asignación de M30 mueve updatedAt al dar el primer turno); sin turno sí", () => {
    const later = new Date(T0.getTime() + 1);
    expect(decideUndo(facts({ relations: { booking: 1 }, updatedAt: later })).reasons).toEqual(["booking"]);
    expect(decideUndo(facts({ relations: { clinical_note: 1 }, updatedAt: later })).reasons).toEqual(["clinical_note", "edited"]);
  });

  it("[IMP-RPT3] cobertura distinta de la que creó el import → KEEP «coverage_changed»", () => {
    const base = facts();
    const imported = base.importedCoverage!;
    expect(decideUndo(facts({ coverages: [{ ...imported, memberId: "999" }] })).reasons).toEqual(["coverage_changed"]);
    expect(decideUndo(facts({ coverages: [{ ...imported, copagoCents: 150000 }] })).reasons).toEqual(["coverage_changed"]);
    expect(decideUndo(facts({ coverages: [] })).reasons).toEqual(["coverage_changed"]);
    expect(decideUndo(facts({ coverages: [imported, { ...imported, insurer: "Swiss" }] })).reasons).toEqual([
      "coverage_changed",
    ]);
    // Sin cobertura importada y sin cobertura actual: intacto.
    expect(decideUndo(facts({ coverages: [], importedCoverage: null })).action).toBe("ARCHIVE");
    expect(decideUndo(facts({ coverages: [imported], importedCoverage: null })).reasons).toEqual(["coverage_changed"]);
    // Mismo contenido con fechas como instancias distintas → igual.
    const withDate = { ...imported, validUntil: new Date("2027-01-01T00:00:00.000Z") };
    expect(
      decideUndo(facts({ importedCoverage: withDate, coverages: [{ ...withDate, validUntil: new Date(withDate.validUntil.getTime()) }] }))
        .action,
    ).toBe("ARCHIVE");
  });

  it("[IMP-RPT3] no creado por este lote (completó vacíos / reactivado / otro lote) → KEEP «not_created»", () => {
    expect(decideUndo(facts({ importBatchId: null })).reasons).toEqual(["not_created"]);
    expect(decideUndo(facts({ importBatchId: "batch-0" })).reasons).toEqual(["not_created"]);
  });

  it("[IMP-RPT3] ya archivado → KEEP «archived» (el deshacer mira solo no archivados)", () => {
    expect(decideUndo(facts({ archivedAt: T0 })).reasons).toEqual(["archived"]);
  });

  it("[IMP-RPT3] varios motivos se acumulan en orden estable", () => {
    const d = decideUndo(facts({ userId: "u1", updatedAt: new Date(T0.getTime() + 5), relations: { booking: 2, clinical_note: 1 } }));
    expect(d.action).toBe("KEEP");
    // ZB-6 (ZF1): con turno no se suma «edited» (lo mueve el trigger de auto-asignación); el orden del resto no cambia.
    expect(d.reasons).toEqual(["booking", "clinical_note", "portal_account"]);
    const noBooking = decideUndo(facts({ userId: "u1", updatedAt: new Date(T0.getTime() + 5), relations: { clinical_note: 1, patient_file: 1 } }));
    expect(noBooking.reasons).toEqual(["clinical_note", "patient_file", "portal_account", "edited"]);
  });

  it("[IMP-RPT3] sin appliedAt (fila nunca aplicada) se mantiene por las dudas", () => {
    expect(decideUndo(facts({ appliedAt: null })).reasons).toEqual(["edited"]);
  });
});

// ── [IMP-RPT4] ventana, reimportación y copy ────────────────────────────────

describe("[IMP-RPT4] ventana de 7 días, reimportación y copy", () => {
  const committedAt = new Date("2026-11-01T12:00:00.000Z");
  const undoUntil = undoUntilFor(committedAt);

  it("[IMP-RPT4] undoUntil = committedAt + 7 días exactos", () => {
    expect(undoUntil.toISOString()).toBe("2026-11-08T12:00:00.000Z");
  });

  it("[IMP-RPT4] ventana: abierta hasta undoUntil (exclusivo), cerrada por estado o purga", () => {
    const b = { status: "COMMITTED" as const, undoUntil, purgedAt: null };
    expect(undoWindowState(b, new Date("2026-11-02T12:00:00.000Z"))).toEqual({ ok: true, daysLeft: 6 });
    expect(undoWindowState(b, new Date("2026-11-08T11:59:59.999Z"))).toEqual({ ok: true, daysLeft: 1 });
    expect(undoWindowState(b, undoUntil)).toEqual({ ok: false, reason: "expired" });
    // UNDOING se puede reanudar (un tramo se cortó) mientras la ventana siga abierta.
    expect(undoWindowState({ ...b, status: "UNDOING" }, new Date("2026-11-02T12:00:00.000Z")).ok).toBe(true);
    expect(undoWindowState({ ...b, status: "UNDONE" }, committedAt)).toEqual({ ok: false, reason: "undone" });
    expect(undoWindowState({ ...b, status: "DRAFT", undoUntil: null }, committedAt)).toEqual({ ok: false, reason: "not_committed" });
    expect(undoWindowState({ ...b, status: "COMMITTING", undoUntil: null }, committedAt)).toEqual({ ok: false, reason: "not_committed" });
    expect(undoWindowState({ ...b, status: "DISCARDED", undoUntil: null }, committedAt)).toEqual({ ok: false, reason: "not_committed" });
    expect(undoWindowState({ ...b, purgedAt: committedAt }, committedAt)).toEqual({ ok: false, reason: "purged" });
    expect(undoWindowState({ ...b, undoUntil: null }, committedAt)).toEqual({ ok: false, reason: "not_committed" });
  });

  it("[IMP-RPT4] reimportar: intacto desde el deshacer → OVERWRITE (D-IMP-1); si no → FILL", () => {
    const archivedAt = new Date("2026-11-03T10:00:00.000Z");
    const intact = { archivedAt, archivedReason: "import_undo", updatedAt: archivedAt, userId: null, relations: {} };
    expect(reimportMode(intact)).toBe("OVERWRITE");
    expect(reimportMode({ ...intact, updatedAt: new Date(archivedAt.getTime() + 1) })).toBe("FILL");
    expect(reimportMode({ ...intact, relations: { booking: 1 } })).toBe("FILL");
    expect(reimportMode({ ...intact, userId: "u1" })).toBe("FILL");
    expect(reimportMode({ ...intact, archivedReason: null })).toBe("FILL");
    expect(reimportMode({ ...intact, archivedAt: null, archivedReason: null })).toBe("FILL");
  });

  it("[IMP-RPT4] copy: palabras fijas del brief", () => {
    expect(IMPORT_TABS.map((t) => t.label)).toEqual([
      "Nuevos",
      "Unificados",
      "Completar vacíos",
      "Ya importados", // CF6d (C-QF-IMP2)
      "Reactivar",
      "Conflictos",
      "Errores y advertencias",
    ]);
    expect(IMPORT_BADGES.missingDni).toBe("Falta DNI");
    expect(IMPORT_ASSIGN_COPY.common).toBe("Consultorio común");
    expect(IMPORT_RESULT_COPY.undone).toBe("Import deshecho");
    expect(IMPORT_UNDO_COPY.cta).toBe("Deshacer importación");
    expect(IMPORT_INSURER_COPY.title).toBe("Obras sociales");
    expect(IMPORT_ERROR_COPY.dniTaken).toBe("Ya existe un paciente con ese DNI en este consultorio."); // BC4 (M35): C-IMP1 enmendado
    expect(IMPORT_UNDO_COPY.done(3, 1)).toBe("Import deshecho: se archivaron 3 pacientes y se mantuvo 1 (ver motivos).");
    expect(IMPORT_UNDO_COPY.done(1, 0)).toBe("Import deshecho: se archivaron 1 paciente.");
  });

  it("[IMP-RPT4] copy: cada conflicto, decisión y motivo tiene texto; un aviso desconocido no se muestra crudo", () => {
    for (const c of IMPORT_CONFLICT_CODES) expect(IMPORT_CONFLICT_COPY[c].title.length).toBeGreaterThan(0);
    for (const d of IMPORT_DECISIONS) expect(IMPORT_DECISION_COPY[d].length).toBeGreaterThan(0);
    for (const r of UNDO_RELATIONS) expect(IMPORT_KEPT_REASON_COPY[r.reason]).toBeTruthy();
    for (const r of ["portal_account", "edited", "coverage_changed", "not_created", "archived"]) {
      expect(IMPORT_KEPT_REASON_COPY[r]).toBeTruthy();
    }
    expect(importWarningLabel("PHONE_NOT_MOBILE")).toBe("El teléfono no parece un celular: se guardó tal cual.");
    expect(importWarningLabel("31987654")).toBe("Revisá el formato de esta fila.");
    // Códigos que emiten hoy normalize.ts (IMP-NORM) y types.ts (IMP-MAP): ninguno cae en el texto genérico (el tipo de
    // IMPORT_WARNING_COPY ya lo exige en tsc; esto fija además el fallback).
    for (const code of [
      "DNI_FROM_CUIT", "DNI_UNUSUAL", "DNI_ALPHANUMERIC", "DNI_TOO_SHORT", "PHONE_NOT_MOBILE", "PHONE_INVALID",
      "EMAIL_INVALID", "DOB_INVALID", "DOB_OUT_OF_RANGE", "NAME_MISSING", "COVERAGE_EXTRA", "CONTACTS_OVERFLOW", "CELL_TRUNCATED", "ROW_EXTRA_CELLS",
      "PREV_IMPORTED", "NOTE_KEPT", // CF6d (C-QF-IMP1 / C-QF-IMP5)
    ]) {
      expect(importWarningLabel(code), code).not.toBe("Revisá el formato de esta fila.");
    }
  });

  it("[IMP-RPT4] copy sin tuteo («tú/puedes/tienes») ni jerga técnica", () => {
    const all = JSON.stringify([IMPORT_TABS, IMPORT_BADGES, IMPORT_ASSIGN_COPY, IMPORT_UNDO_COPY, IMPORT_ERROR_COPY, IMPORT_CONFLICT_COPY, IMPORT_DECISION_COPY, IMPORT_KEPT_REASON_COPY]);
    expect(all).not.toMatch(/\b(tú|puedes|tienes|quieres|elige|sube)\b/i);
    expect(all).not.toMatch(/\b(staging|batch|matchKey|lote)\b/i);
  });
});
