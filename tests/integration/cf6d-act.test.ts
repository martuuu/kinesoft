/**
 * CF6d W2 · QF-ACT — las actions y lecturas del import que cambian con «Ya importados» y la nota de cada fila
 * (`lib/patient-import.ts`, `lib/patient-import-types.ts`, la ruta del reporte). Contratos LITERALES del §37.9 (Anexo D):
 *
 *  - C-QF-IMP2: «Pestaña `imported` «Ya importados» después de «Completar vacíos» (que las excluye); «Errores y
 *    advertencias» excluye las filas cuyo único aviso es `PREV_IMPORTED`. `summary.prevImported = { units, batches,
 *    lastCommittedAtIso }`.»
 *  - C-QF-IMP3: «`setImportRowNote(batchId, rowNumber, note | null, expectedVersion)` («use server»,
 *    `lib/patient-import.ts`): `importGate` → `limited("decide")` → zod (`note` crudo ≤ 4000) → `normalizeOfficeNote` →
 *    `lockDraft` (en COMMITTING, `closed`) → CAS de versión. Fila inexistente → `ROW_GONE`; `kind = ERROR` → «Esa fila no
 *    se importa». Sin audit (es staging), sin texto en logs.»
 *  - C-QF-IMP7: «Columna «Con nota» («Sí» o vacío) por una segunda consulta de `rowNumber` con nota; el texto nunca se
 *    lee.»
 *  - C-QF-IMP8: «`summary.ready` (server, solo DRAFT) + reductor puro `readyCountsFrom()` … «No importar» deja de contar
 *    como nuevo.»
 *  - C-QF-NOTE8: del import solo sale el BOOLEANO «ya tiene nota» (`match.hasOfficeNote`), nunca el texto.
 *
 * «Ya importado» lo detecta la subida (QF-STG, misma ola): acá se SIMULA lo que deja en el staging (aviso PREV_IMPORTED
 * en la líder, `data.prevImport` y DISCARD propuesto con `decidedById` NULL) con un UPDATE directo, así este archivo prueba
 * las lecturas sin depender de la clasificación. Los pacientes de la base se crean a mano (ningún lote confirmado):
 * con la detección real de QF-STG ninguna fila sale marcada sola.
 *
 *   [CF6D-ACT1] pestaña «Ya importados», «Completar vacíos» sin ellas, «Errores y advertencias» sin las de solo
 *               PREV_IMPORTED (conteo y lista), `summary.prevImported` y `unit.prevImport`; en COMMITTING, una unidad
 *               «ya importada» frenada manda a su pestaña (`needsReview.tab`).
 *   [CF6D-ACT2] `setImportRowNote`: normaliza, vacía, topes, versión vieja, ROW_GONE, ERROR, COMMITTING, lote ajeno;
 *               sin audit ni texto en logs; la fila trae `note` y el reporte dice «Con nota: Sí» sin el texto.
 *   [CF6D-ACT3] `summary.ready`: «No importar» no cuenta como nuevo; «Ya importados» descartados van aparte y
 *               «Completar vacíos» los devuelve; null fuera de DRAFT.
 *   [CF6D-ACT4] `match.hasOfficeNote` en la vista previa: booleano, y el texto de la nota no sale en ninguna respuesta.
 *
 * Tres roles: `npm run test:integration -- cf6d-act` (kinesoft_app, RLS), `:owner` (BYPASSRLS = prod) y `:service`.
 * Datos 100% sintéticos.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { cookies } from "next/headers";
import {
  createPatientImport,
  getPatientImportBatch,
  listPatientImportRows,
  setImportDecisions,
  setImportRowNote,
} from "@/lib/patient-import";
import { GET as reportGET } from "@/app/api/pacientes/importar/[batchId]/reporte/route";
import { IMPORT_ERROR_COPY, IMPORT_ROW_NOTE_COPY } from "@/lib/patient-import/copy";
import { OFFICE_NOTE_COPY } from "@/lib/patient-office-note-logic";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { logger } from "@/lib/logger";
import { SUPPORT_COOKIE } from "@/lib/support-session-internal";
import { DRAPP_HEADER } from "@/tests/fixtures/patient-import/synth";
import { ownerClient, createEphemeralTenant, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";

const RUN = process.env.INTEGRATION === "1";

type Drapp = Partial<Record<(typeof DRAPP_HEADER)[number], string>>;
const cell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
function drappCsv(rows: Drapp[]): string {
  return [DRAPP_HEADER.join(","), ...rows.map((r) => DRAPP_HEADER.map((h) => cell(r[h] ?? "")).join(","))].join("\n") + "\n";
}
function fileForm(content: string): FormData {
  const fd = new FormData();
  fd.set("file", new File([new TextEncoder().encode(content) as Uint8Array<ArrayBuffer>], "pacientes.csv"));
  return fd;
}
const ok = <T,>(r: { ok: true; data: T } | { ok: false; error: string }): T => {
  if (!r.ok) throw new Error(`esperaba ok, vino: ${r.error}`);
  return r.data;
};

/** Centinela: el texto de la «Nota del consultorio» de la ficha de la base. No puede salir por el import. */
const DB_NOTE = "CENTINELA-NOTA-FICHA-7Q2";
/** Centinela de la nota de una FILA: puede verla quien importa en la vista previa, nunca en logs ni en el reporte. */
const ROW_NOTE = "CENTINELA-NOTA-FILA-4K9";

const OLD_BATCH_1 = { batchId: "prev-batch-1", committedAtIso: "2026-10-01T15:00:00.000Z" };
const OLD_BATCH_2 = { batchId: "prev-batch-2", committedAtIso: "2026-11-10T13:30:00.000Z" };

const CSV = drappCsv([
  /* 2 NEW   */ { firstName: "Ana", lastName: "Gómez", identification: "31111222", id: "a2" },
  /* 3 FILL  */ { firstName: "Laura", lastName: "Díaz", identification: "31333444", phones: "+54 9 11 3456 7890", id: "a3" },
  // Sin id externo: la ficha de la base no lo tiene y sería un campo a completar (FILL, no SAME).
  /* 4 SAME  */ { firstName: "Marta", lastName: "Ruiz", identification: "31444555" },
  /* 5 FILL  */ { firstName: "Nora", lastName: "Vidal", identification: "31555666", phones: "+54 9 11 4567 8901", id: "a5" },
  /* 6 NEW   */ { firstName: "Bruno", lastName: "Paz", identification: "31666777", id: "a6" },
  /* 7 ERROR */ { firstName: "", lastName: "", identification: "31777888", id: "a7" },
  /* 8 FILL  */ { firstName: "Pía", lastName: "Sosa", identification: "31888999", phones: "+54 9 11 5678 9012", id: "a8" },
]);

describe.skipIf(!RUN)("[CF6D-ACT] QF-ACT · «Ya importados», nota de la fila, barra de confirmar y «ya tiene nota»", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let other: EphemeralTenant;
  let batchId: string;
  let piaId: string;
  const logged: string[] = [];

  const row = async (n: number) => (await db.patientImportRow.findFirst({ where: { batchId, rowNumber: n } }))!;
  const version = async () => (await db.patientImportBatch.findUnique({ where: { id: batchId } }))!.version;

  /** Lo que deja la subida de QF-STG en la líder de una unidad «ya importada» (C-QF-IMP1). */
  async function markPrevImported(rowNumber: number, prev: { batchId: string; committedAtIso: string }, extra: string[] = []) {
    await db.$executeRaw`
      UPDATE "PatientImportRow"
         SET "warnings" = ${[...extra, "PREV_IMPORTED"]}::text[],
             "decision" = 'DISCARD', "decidedById" = NULL, "decidedAt" = NULL,
             "data" = jsonb_set("data"::jsonb, '{prevImport}', ${JSON.stringify(prev)}::jsonb)
       WHERE "batchId" = ${batchId} AND "rowNumber" = ${rowNumber}`;
  }

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
    other = await createEphemeralTenant(db);
    const mk = (firstName: string, lastName: string, documentId: string, extra: object = {}) =>
      db.patient.create({ data: { tenantId: T.tenantId, firstName, lastName, documentId, ...extra }, select: { id: true } });
    await mk("Laura", "Díaz", "31333444");
    await mk("Marta", "Ruiz", "31444555");
    await mk("Nora", "Vidal", "31555666");
    piaId = (
      await mk("Pía", "Sosa", "31888999", {
        officeNote: DB_NOTE,
        officeNoteUpdatedAt: new Date("2026-11-01T12:00:00.000Z"),
        officeNoteUpdatedByUserId: T.userId,
      })
    ).id;
    asUser(T.userId);
    __rateLimitInternals.reset();
    batchId = ok(await createPatientImport(fileForm(CSV))).batchId;
    // Laura: «ya importada» con su único aviso; Marta: «ya importada» con otro aviso más (sigue en «Errores»).
    await markPrevImported(3, OLD_BATCH_1);
    await markPrevImported(4, OLD_BATCH_2, ["ROW_EXTRA_CELLS"]);
  }, 60_000);

  afterAll(async () => {
    if (!db) return;
    await T?.cleanup();
    await other?.cleanup();
    await db.$disconnect();
  });

  beforeEach(() => {
    __rateLimitInternals.reset();
    cookies().delete(SUPPORT_COOKIE);
    asUser(T.userId);
    logged.length = 0;
    for (const lvl of ["debug", "info", "warn", "error"] as const) {
      vi.spyOn(logger, lvl).mockImplementation(((...args: unknown[]) => {
        logged.push(JSON.stringify(args));
      }) as never);
    }
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("fixture: la clasificación de la subida es la esperada", async () => {
    expect((await row(2)).kind).toBe("NEW");
    expect((await row(3)).kind).toBe("FILL");
    expect((await row(4)).kind).toBe("SAME");
    expect((await row(5)).kind).toBe("FILL");
    expect((await row(6)).kind).toBe("NEW");
    expect((await row(7)).kind).toBe("ERROR");
    expect((await row(8)).kind).toBe("FILL");
    expect((await row(3)).warnings).toEqual(["PREV_IMPORTED"]);
    expect((await row(4)).warnings).toEqual(["ROW_EXTRA_CELLS", "PREV_IMPORTED"]);
  });

  // ── [CF6D-ACT1] ──────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6D-ACT1] pestaña «Ya importados» (FILL/SAME con PREV_IMPORTED en la líder), «Completar vacíos» sin ellas, «Errores y advertencias» sin las de solo PREV_IMPORTED, summary.prevImported y unit.prevImport", async () => {
    const s = ok(await getPatientImportBatch(batchId));
    expect(s.tabCounts).toMatchObject({ new: 2, fill: 2, imported: 2, merged: 0, reactivate: 0, conflicts: 0 });
    // Errores: la fila 7 (ERROR) y la 4 (ROW_EXTRA_CELLS + PREV_IMPORTED). La 3 (solo PREV_IMPORTED) no.
    expect(s.tabCounts.errors).toBe(2);
    expect(s.prevImported).toEqual({ units: 2, batches: 2, lastCommittedAtIso: OLD_BATCH_2.committedAtIso });

    const imported = ok(await listPatientImportRows(batchId, "imported", 1));
    if (imported.tab === "errors") throw new Error("tab");
    expect(imported.total).toBe(2);
    expect(imported.units.map((u) => [u.leadRowNumber, u.kind])).toEqual([
      [3, "FILL"],
      [4, "SAME"],
    ]);
    expect(imported.units.map((u) => u.prevImport)).toEqual([OLD_BATCH_1, OLD_BATCH_2]);
    expect(imported.units.every((u) => u.rows.every((r) => r.decision === "DISCARD"))).toBe(true);

    const fill = ok(await listPatientImportRows(batchId, "fill", 1));
    if (fill.tab === "errors") throw new Error("tab");
    expect(fill.total).toBe(2);
    expect(fill.units.map((u) => u.leadRowNumber)).toEqual([5, 8]);
    expect(fill.units.map((u) => u.prevImport ?? null)).toEqual([null, null]);

    const errors = ok(await listPatientImportRows(batchId, "errors", 1));
    if (errors.tab !== "errors") throw new Error("tab");
    expect(errors.total).toBe(2);
    expect(errors.rows.map((r) => r.rowNumber)).toEqual([4, 7]);

    // Sin «ya importados» (otro lote del mismo consultorio no hay: se mira uno de otro consultorio) → null.
    asUser(other.userId);
    const otherBatch = ok(await createPatientImport(fileForm(drappCsv([{ firstName: "Eva", lastName: "Luna", identification: "32111222" }]))));
    const os = ok(await getPatientImportBatch(otherBatch.batchId));
    expect(os.prevImported).toBeNull();
    expect(os.tabCounts.imported).toBe(0);
  });

  it("[CF6D-ACT1] COMMITTING: una unidad «ya importada» que el tramo frenó (NEEDS_REVIEW) manda a «Ya importados», no a «Completar vacíos»", async () => {
    asUser(T.userId);
    await db.patientImportBatch.update({ where: { id: batchId }, data: { status: "COMMITTING" } });
    await db.patientImportRow.updateMany({ where: { batchId, rowNumber: 3 }, data: { status: "NEEDS_REVIEW" } });
    try {
      expect(ok(await getPatientImportBatch(batchId)).needsReview).toEqual({ units: 1, tab: "imported" });
      // Control: con un FILL común frenado también, gana la primera pestaña («Completar vacíos»), como antes.
      await db.patientImportRow.updateMany({ where: { batchId, rowNumber: 5 }, data: { status: "NEEDS_REVIEW" } });
      expect(ok(await getPatientImportBatch(batchId)).needsReview).toEqual({ units: 2, tab: "fill" });
    } finally {
      await db.patientImportRow.updateMany({ where: { batchId, rowNumber: { in: [3, 5] } }, data: { status: "PENDING" } });
      await db.patientImportBatch.update({ where: { id: batchId }, data: { status: "DRAFT" } });
    }
  });

  // ── [CF6D-ACT2] ──────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6D-ACT2] setImportRowNote: normaliza y guarda (versión +1), vacía con \"\" o null; la fila la trae en la vista previa; topes; sin audit ni texto en logs", async () => {
    const auditsBefore = await db.auditEvent.count({ where: { tenantId: T.tenantId } });
    let v = await version();
    // CRLF, 4 saltos, bidi y ZWSP: se guarda normalizado (`normalizeOfficeNote`).
    const raw = `  ${ROW_NOTE}\r\n\r\n\r\n\r\nllamar antes‮​  `;
    let r = ok(await setImportRowNote(batchId, 2, raw, v));
    expect(r).toEqual({ version: v + 1 });
    v = r.version;
    expect((await row(2)).note).toBe(`${ROW_NOTE}\n\nllamar antes`);
    const page = ok(await listPatientImportRows(batchId, "new", 1));
    if (page.tab === "errors") throw new Error("tab");
    expect(page.units.find((u) => u.leadRowNumber === 2)!.rows[0].note).toBe(`${ROW_NOTE}\n\nllamar antes`);
    expect(page.units.find((u) => u.leadRowNumber === 6)!.rows[0].note).toBeNull();

    // Una fila que no es la líder ni de una unidad propia también admite nota (SPLIT/conflicto los decide la UI).
    v = ok(await setImportRowNote(batchId, 3, "Nota en un ya importado", v)).version;
    expect((await row(3)).note).toBe("Nota en un ya importado");

    // Vaciar: "" y solo espacios → NULL; null → NULL.
    v = ok(await setImportRowNote(batchId, 3, "   \n\t ", v)).version;
    expect((await row(3)).note).toBeNull();
    v = ok(await setImportRowNote(batchId, 3, "otra", v)).version;
    v = ok(await setImportRowNote(batchId, 3, null, v)).version;
    expect((await row(3)).note).toBeNull();

    // 2000 code points (4000 unidades UTF-16) entra justo; 2001 no. [CF6D-ZF1-7] ZB-7 / W2-REV-7: > 4000 crudos también da
    // `OFFICE_NOTE_COPY.tooLong` (antes «Datos inválidos.», distinto del perfil), con el lote y la versión válidos.
    const emoji2000 = "😀".repeat(2000);
    v = ok(await setImportRowNote(batchId, 5, emoji2000, v)).version;
    expect((await row(5)).note).toBe(emoji2000);
    expect(await setImportRowNote(batchId, 5, "a".repeat(2001), v)).toEqual({ ok: false, error: OFFICE_NOTE_COPY.tooLong });
    expect(await setImportRowNote(batchId, 5, "a".repeat(4001), v)).toEqual({ ok: false, error: OFFICE_NOTE_COPY.tooLong });
    // …pero con la fila inválida sigue siendo «Datos inválidos.» (el tope no tapa otro error del input).
    expect(await setImportRowNote(batchId, 1, "a".repeat(4001), v)).toEqual({ ok: false, error: "Datos inválidos." });
    expect(await setImportRowNote(batchId, 5, 42 as never, v)).toEqual({ ok: false, error: "Datos inválidos." });
    expect(await setImportRowNote(batchId, 1, "x", v)).toEqual({ ok: false, error: "Datos inválidos." });
    expect((await row(5)).note).toBe(emoji2000);
    expect(await version()).toBe(v);
    v = ok(await setImportRowNote(batchId, 5, null, v)).version;

    // Sin audit (es staging) y el texto nunca en un log.
    expect(await db.auditEvent.count({ where: { tenantId: T.tenantId } })).toBe(auditsBefore);
    expect(logged.join("\n")).not.toContain(ROW_NOTE);
    expect(logged.join("\n")).not.toContain("Nota en un ya importado");
  });

  it("[CF6D-ACT2] setImportRowNote: versión vieja, fila inexistente, fila ERROR, lote en COMMITTING y lote ajeno → error y nada escrito", async () => {
    const v = await version();
    const before = (await row(6)).note;
    expect(await setImportRowNote(batchId, 6, "x", v + 1)).toEqual({ ok: false, error: IMPORT_ERROR_COPY.stale });
    expect(await setImportRowNote(batchId, 6, "x", v - 1)).toEqual({ ok: false, error: IMPORT_ERROR_COPY.stale });
    expect(await setImportRowNote(batchId, 99, "x", v)).toEqual({
      ok: false,
      error: "Alguna fila ya no está en la importación. Recargá la página.",
    });
    expect(await setImportRowNote(batchId, 7, "x", v)).toEqual({ ok: false, error: IMPORT_ROW_NOTE_COPY.errorRow });
    expect(await setImportRowNote(batchId, 7, null, v)).toEqual({ ok: false, error: IMPORT_ROW_NOTE_COPY.errorRow });
    expect((await row(7)).note).toBeNull();

    // Lote ajeno: el titular de otro consultorio no sabe que existe.
    asUser(other.userId);
    expect(await setImportRowNote(batchId, 6, "x", v)).toEqual({
      ok: false,
      error: "No encontramos esta importación. Puede que se haya descartado.",
    });
    asUser(T.userId);

    // COMMITTING = cerrado para la nota (C-QF-IMP3), aunque las decisiones NEEDS_REVIEW sigan abiertas.
    await db.patientImportBatch.update({ where: { id: batchId }, data: { status: "COMMITTING" } });
    try {
      expect(await setImportRowNote(batchId, 6, "x", v)).toEqual({ ok: false, error: IMPORT_ERROR_COPY.closed });
    } finally {
      await db.patientImportBatch.update({ where: { id: batchId }, data: { status: "DRAFT" } });
    }
    expect((await row(6)).note).toBe(before);
    expect(await version()).toBe(v);
  });

  it("[CF6D-ACT2] reporte: columna «Con nota» = «Sí» en la fila con nota (por una consulta de rowNumber), nunca el texto", async () => {
    let v = await version();
    v = ok(await setImportRowNote(batchId, 6, ROW_NOTE, v)).version;
    const res = await reportGET(new Request(`http://localhost/api/pacientes/importar/${batchId}/reporte`), {
      params: { batchId },
    });
    expect(res.status).toBe(200);
    const text = (await res.text()).replace(/^﻿/, "");
    expect(text).not.toContain(ROW_NOTE);
    const [header, ...lines] = text.split("\n");
    const cols = header.split(",");
    const noteCol = cols.indexOf("Con nota");
    expect(noteCol).toBeGreaterThan(0);
    const byRow = new Map(lines.map((l) => [l.split(",")[0], l.split(",")]));
    expect(byRow.get("6")?.[noteCol]).toBe("Sí");
    expect(byRow.get("2")?.[noteCol]).toBe("Sí"); // la del primer caso
    expect(byRow.get("5")?.[noteCol]).toBe("");
    ok(await setImportRowNote(batchId, 6, null, v));
  });

  // ── [CF6D-ACT3] ──────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6D-ACT3] summary.ready: «No importar» no cuenta como nuevo; «Ya importados» descartados aparte; «Completar vacíos» los devuelve; null fuera de DRAFT", async () => {
    let s = ok(await getPatientImportBatch(batchId));
    // NEW: Ana y Bruno · FILL: Nora y Pía · «ya importados» (Laura FILL, Marta SAME) con DISCARD propuesto.
    expect(s.ready).toEqual({
      created: 2,
      filled: 2,
      same: 0,
      reactivated: 0,
      conflicts: 0,
      notImported: 0,
      prevImportedSkipped: 2,
    });
    // «No importar» en Bruno (fila 6): sale de `created` y entra en `notImported`.
    let v = ok(await setImportDecisions(batchId, [{ rowNumber: 6, decision: "DISCARD" }], s.version)).version;
    s = ok(await getPatientImportBatch(batchId));
    expect(s.ready).toMatchObject({ created: 1, notImported: 1, prevImportedSkipped: 2 });
    // «Completar vacíos» en Marta (SAME ya importada) y en Laura (FILL ya importada): decisión null.
    v = ok(await setImportDecisions(batchId, [{ rowNumber: 4, decision: null }, { rowNumber: 3, decision: null }], v)).version;
    s = ok(await getPatientImportBatch(batchId));
    expect(s.ready).toEqual({
      created: 1,
      filled: 3,
      same: 1,
      reactivated: 0,
      conflicts: 0,
      notImported: 1,
      prevImportedSkipped: 0,
    });
    // La pestaña sigue igual: «Ya importados» es por el aviso, no por la decisión.
    expect(s.tabCounts.imported).toBe(2);

    // Fuera de DRAFT: null (la barra solo existe en el borrador).
    await db.patientImportBatch.update({ where: { id: batchId }, data: { status: "COMMITTING" } });
    try {
      expect(ok(await getPatientImportBatch(batchId)).ready).toBeNull();
    } finally {
      await db.patientImportBatch.update({ where: { id: batchId }, data: { status: "DRAFT" } });
    }
    // Volver al estado del sistema para los demás casos.
    ok(await setImportDecisions(batchId, [{ rowNumber: 6, decision: null }], v));
    await markPrevImported(3, OLD_BATCH_1);
    await markPrevImported(4, OLD_BATCH_2, ["ROW_EXTRA_CELLS"]);
  });

  // QF-COMMIT-H1 / W2-REV-1 (INT-W2): el commit cuenta en `filled` un SAME cuya fila viva trae nota y cuya ficha no tiene
  // (C-QF-IMP5). La barra tiene que prometer lo mismo; con la ficha con nota el commit no escribe (NOTE_KEPT) → «sin cambios».
  it("[CF6D-ACT3] summary.ready: un SAME con nota de fila y la ficha sin nota cuenta como «completó» (como el commit); con la ficha con nota, o descartado, no", async () => {
    let s = ok(await getPatientImportBatch(batchId));
    // «Completar vacíos» en Marta (SAME ya importada) + nota en su fila.
    let v = ok(await setImportDecisions(batchId, [{ rowNumber: 4, decision: null }], s.version)).version;
    v = ok(await setImportRowNote(batchId, 4, "Nota para Marta", v)).version;
    const martaId = (await row(4)).matchPatientId!;
    expect(martaId).toBeTruthy();
    try {
      s = ok(await getPatientImportBatch(batchId));
      expect(s.ready).toMatchObject({ filled: 3, same: 0, prevImportedSkipped: 1 });

      // La ficha ya tiene OTRA nota: el commit la conserva y no escribe → vuelve a «sin cambios».
      await db.patient.update({
        where: { id: martaId },
        data: { officeNote: "Ya tenía", officeNoteUpdatedAt: new Date(), officeNoteUpdatedByUserId: T.userId },
      });
      try {
        expect(ok(await getPatientImportBatch(batchId)).ready).toMatchObject({ filled: 2, same: 1 });
      } finally {
        await db.patient.update({
          where: { id: martaId },
          data: { officeNote: null, officeNoteUpdatedAt: null, officeNoteUpdatedByUserId: null },
        });
      }

      // Descartada con nota: no escribe nada (DISCARD sale primero).
      v = ok(await setImportDecisions(batchId, [{ rowNumber: 4, decision: "DISCARD" }], v)).version;
      expect(ok(await getPatientImportBatch(batchId)).ready).toMatchObject({ filled: 2, same: 0, prevImportedSkipped: 2 });
    } finally {
      ok(await setImportRowNote(batchId, 4, null, await version()));
      await markPrevImported(4, OLD_BATCH_2, ["ROW_EXTRA_CELLS"]);
    }
  });

  // ── [CF6D-ACT4] ──────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6D-ACT4] match.hasOfficeNote: booleano en la vista previa; el texto de la nota de la ficha no sale en ninguna respuesta del import", async () => {
    const fill = ok(await listPatientImportRows(batchId, "fill", 1));
    if (fill.tab === "errors") throw new Error("tab");
    const pia = fill.units.find((u) => u.match?.id === piaId)!;
    expect(pia.match).toMatchObject({ id: piaId, firstName: "Pía", hasOfficeNote: true, archived: false });
    const nora = fill.units.find((u) => u.leadRowNumber === 5)!;
    expect(nora.match?.hasOfficeNote).toBe(false);
    const imported = ok(await listPatientImportRows(batchId, "imported", 1));
    if (imported.tab === "errors") throw new Error("tab");
    expect(imported.units.every((u) => u.match?.hasOfficeNote === false)).toBe(true);

    const everything = JSON.stringify([
      fill,
      imported,
      ok(await listPatientImportRows(batchId, "new", 1)),
      ok(await listPatientImportRows(batchId, "errors", 1)),
      ok(await getPatientImportBatch(batchId)),
    ]);
    expect(everything).not.toContain(DB_NOTE);
    // Control positivo: el centinela está en la base (si no, el «no contiene» no prueba nada).
    expect((await db.patient.findUnique({ where: { id: piaId }, select: { officeNote: true } }))!.officeNote).toBe(DB_NOTE);
    expect(logged.join("\n")).not.toContain(DB_NOTE);
  });

  // ── [CF6D-INT3-1] QF-UC-H1 (preexistente de BC4): una obra social archivada no viaja en el DTO del lote ──────────────
  // Sin el filtro, salía como «Vincular: X (inactiva)» en cada select y contaba como viva para «Usar la sugerida»; el server
  // la rechaza (`validateInsurerDecisionsInTx`) y, en «Aplicar a todas», tiraba abajo el tramo entero.
  it("[CF6D-INT3-1] summary.insurers trae las vivas (activas o inactivas), nunca las archivadas ni «Particular»", async () => {
    const mk = (name: string, extra: object = {}) =>
      db.insurer.create({ data: { tenantId: T.tenantId, name, ...extra }, select: { id: true } });
    const viva = await mk("CF6D INT3 Viva");
    const inactiva = await mk("CF6D INT3 Inactiva", { active: false });
    const archivada = await mk("CF6D INT3 Archivada", {
      active: false,
      archivedAt: new Date("2026-11-10T12:00:00.000Z"),
      archivedByUserId: T.userId,
    });
    try {
      const ids = ok(await getPatientImportBatch(batchId)).insurers.map((i) => i.id);
      expect(ids).toContain(viva.id);
      expect(ids).toContain(inactiva.id);
      expect(ids).not.toContain(archivada.id);
      // Control positivo: la archivada existe en el consultorio (si no, el «no contiene» no prueba nada).
      expect(await db.insurer.count({ where: { id: archivada.id, tenantId: T.tenantId } })).toBe(1);
    } finally {
      await db.insurer.updateMany({
        where: { id: { in: [viva.id, inactiva.id, archivada.id] } },
        data: { active: false, archivedAt: new Date(), archivedByUserId: T.userId },
      });
    }
  });
});
