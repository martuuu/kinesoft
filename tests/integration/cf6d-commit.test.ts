/**
 * CF6d W2 · QF-COMMIT — la «Nota del consultorio» en «Confirmar importación» (`lib/patient-import-commit-internal.ts`).
 *
 * C-QF-IMP5 (literal, enmienda de C-IMP5): «Nunca escribe `notes`, `diagnosis*` ni HC; escribe `officeNote` **solo si
 * está vacía**, desde `PatientImportRow.note`, con sello = (T, el que importa)». Nota de cada paciente = la primera no
 * nula de sus filas por `rowNumber` (MERGED: la de menor número; SPLIT/NO_DNI/KEEP: cada una la suya). Altas: en el
 * `createManyAndReturn`. Existentes (FILL, SAME, REACTIVATE, SAME_PERSON, KEEP contra la base, y el modo OVERWRITE):
 * `COALESCE("officeNote", $n)` con sello solo si estaba NULL; si ya tenía otra, queda la suya y las filas suman
 * `NOTE_KEPT`. DISCARD y ERROR no escriben. Audit `patient.officeNote.update {length, cleared:false, source:"import",
 * batchId}`; `patient.import.fill` suma `"officeNote"` a `fields`.
 *
 *   [CF6D-C1] NEW / MERGED / SPLIT nacen con su nota y el sello del que importa (T = `appliedAt`).
 *   [CF6D-C2] existentes: COALESCE + sello solo si estaba NULL; la que ya tenía otra queda y la fila suma `NOTE_KEPT`;
 *             un SAME con nota hace UPDATE y cuenta como «completó vacíos»; REACTIVATE (OVERWRITE) tampoco la pisa.
 *   [CF6D-C3] «No importar» (DISCARD) y una fila ERROR con nota no escriben nada.
 *   [CF6D-C4] el audit nunca lleva el texto (centinela); un `patient.officeNote.update` por ficha escrita, ninguno por
 *             la que se conservó; `length` en code points.
 *   [CF6D-C5] el conteo de los tramos es coherente: suma las filas del lote, un SAME con nota cuenta en `filled` y la
 *             nota de cada fila llega a su paciente aunque el lote vaya en varios tramos.
 *
 * Las notas de staging se ponen directo en `PatientImportRow.note` (la action `setImportRowNote` es de QF-ACT, en
 * paralelo: acá se prueba el commit, no la carga). El resto con los símbolos reales (subida, decisiones y tramos de
 * IMP-UP / IMP-COMMIT). Tres roles: `npm run test:integration -- cf6d-commit` (app), `:owner` y `:service`. Datos
 * sintéticos.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { createPatientImport, setImportDecisions } from "@/lib/patient-import";
import { commitPatientImportChunk } from "@/lib/patient-import-commit";
import { commitPatientImportChunkInTx } from "@/lib/patient-import-commit-internal";
import { runWithRls } from "@/lib/rls";
import { DRAPP_HEADER } from "@/tests/fixtures/patient-import/synth";
import { ownerClient, createEphemeralTenant, addPatient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";

const RUN = process.env.INTEGRATION === "1";

type Row = Partial<Record<"firstName" | "lastName" | "identification" | "dob" | "gender" | "phones" | "emails" | "financiers" | "id", string>>;

const cell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
function drappCsv(rows: Row[]): string {
  const lines = [DRAPP_HEADER.join(",")];
  for (const r of rows) {
    lines.push(DRAPP_HEADER.map((h) => cell(h === "country" ? "AR" : ((r as Record<string, string | undefined>)[h] ?? ""))).join(","));
  }
  return lines.join("\n") + "\n";
}

let dniSeq = 20_000_000 + Math.floor(Math.random() * 70_000_000);
const dni = () => String(++dniSeq);

const OTHER_EDITOR = "cf6d-otro-editor";
const OLD_STAMP = new Date("2026-11-01T12:00:00.000Z");

describe.skipIf(!RUN)("[CF6D-C] «Nota del consultorio» al confirmar la importación (C-QF-IMP5)", () => {
  let db: PrismaClient;
  const tenants: EphemeralTenant[] = [];

  beforeAll(() => {
    db = ownerClient();
  });

  afterAll(async () => {
    for (const t of tenants) await t.cleanup();
    await db?.$disconnect();
  });

  async function tenant(): Promise<EphemeralTenant> {
    const t = await createEphemeralTenant(db);
    tenants.push(t);
    return t;
  }

  async function upload(t: EphemeralTenant, rows: Row[]): Promise<{ batchId: string; version: number }> {
    asUser(t.userId);
    const fd = new FormData();
    fd.set("file", new File([drappCsv(rows)], "pacientes.csv", { type: "text/csv" }));
    const r = await createPatientImport(fd);
    if (!r.ok) throw new Error(`upload: ${r.error}`);
    expect(r.data.needsMapping).toBe(false);
    return { batchId: r.data.batchId, version: r.data.version };
  }

  async function commitAll(batchId: string, version: number) {
    for (let i = 0; i < 50; i++) {
      const r = await commitPatientImportChunk(batchId, version);
      if (!r.ok) throw new Error(`chunk: ${r.error}`);
      if (r.data.status === "COMMITTED" || r.data.pendingUnits === 0) return r.data;
    }
    throw new Error("demasiados tramos");
  }

  /** La nota de staging (lo que dejaría `setImportRowNote`, ya normalizada: cumple el CHECK de M40). */
  async function setNote(batchId: string, rowNumber: number, note: string | null) {
    const r = await db.patientImportRow.updateMany({ where: { batchId, rowNumber }, data: { note } });
    expect(r.count).toBe(1);
  }

  const rowsOf = (batchId: string) => db.patientImportRow.findMany({ where: { batchId }, orderBy: { rowNumber: "asc" } });
  const noteOf = (id: string) =>
    db.patient.findUniqueOrThrow({
      where: { id },
      select: { officeNote: true, officeNoteUpdatedAt: true, officeNoteUpdatedByUserId: true, updatedAt: true, notes: true },
    });

  /** Paciente de un «Import deshecho» intacto (molde de [IMP-COMMIT9]): el próximo import lo REACTIVA en modo OVERWRITE. */
  async function undoArchivedPatient(A: EphemeralTenant, s: string, d: string, lastName: string): Promise<string> {
    const oldBatch = `cf6dc-old-${s}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "PatientImportBatch" (id, "tenantId", status, source, "fileKind", "fileSha256", "rowCount", "createdById",
         "updatedAt", "purgeAfter", "committedAt", "undoUntil", "undoneAt")
       VALUES ($1, $2, 'UNDONE', 'drapp', 'csv', $3, 1, $4, now(), now() + interval '7 days', now(), now() + interval '7 days', now())`,
      oldBatch,
      A.tenantId,
      "0".repeat(64),
      A.userId,
    );
    const pid = `cf6dc-p-${s}`;
    const t0 = new Date(Date.now() - 86_400_000);
    await db.$executeRawUnsafe(
      `INSERT INTO "Patient" (id, "tenantId", "firstName", "lastName", "documentId", phone, "importBatchId", "externalSource",
         "externalId", "archivedAt", "archivedReason", "createdAt", "updatedAt")
       VALUES ($1, $2, 'Rosa', $3, $4, '+5491100009999', $5, 'drapp', $6, $7, 'import_undo', $7, $7)`,
      pid,
      A.tenantId,
      lastName,
      d,
      oldBatch,
      `rv-${s}`,
      t0,
    );
    return pid;
  }

  // ── [CF6D-C1] ────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6D-C1] NEW, MERGED (la nota de menor número) y SPLIT (cada fila la suya) nacen con la nota y el sello del que importa", async () => {
    const A = await tenant();
    const s = uniqueSuffix();
    const dMerged = dni();
    const dLate = dni();
    const dSplit = dni();
    const { batchId, version } = await upload(A, [
      { firstName: "Nueva", lastName: `Nota ${s}`, identification: dni(), id: `n1-${s}` }, // 2 · NEW
      { firstName: "Mergio", lastName: `Nota ${s}`, identification: dMerged, phones: "+54 9 11 4000-0001" }, // 3 · MERGED
      { firstName: "Mergio", lastName: `Nota ${s}`, identification: dMerged, phones: "+54 9 11 4000-0002" }, // 4
      { firstName: "Tardia", lastName: `Nota ${s}`, identification: dLate, phones: "+54 9 11 4000-0003" }, // 5 · MERGED
      { firstName: "Tardia", lastName: `Nota ${s}`, identification: dLate, phones: "+54 9 11 4000-0004" }, // 6
      { firstName: "Sepa", lastName: `Nota ${s}`, identification: dSplit, phones: "+54 9 11 4000-0005" }, // 7 · MERGED → SPLIT 8
      { firstName: "Sepa", lastName: `Nota ${s}`, identification: dSplit, phones: "+54 9 11 4000-0006" }, // 8
      { firstName: "Sinnota", lastName: `Nota ${s}`, identification: dni(), id: `x1-${s}` }, // 9 · NEW sin nota
    ]);
    const kinds = (await rowsOf(batchId)).map((r) => [r.rowNumber, r.kind, r.unitKey]);
    expect(kinds).toEqual([
      [2, "NEW", "u2"],
      [3, "MERGED", "u3"],
      [4, "MERGED", "u3"],
      [5, "MERGED", "u5"],
      [6, "MERGED", "u5"],
      [7, "MERGED", "u7"],
      [8, "MERGED", "u7"],
      [9, "NEW", "u9"],
    ]);
    await setNote(batchId, 2, "Llamar antes\nde las 10");
    await setNote(batchId, 3, "Nota de la fila 3");
    await setNote(batchId, 4, "Nota de la fila 4");
    await setNote(batchId, 6, "Solo la fila 6");
    await setNote(batchId, 7, "Nota de la fila 7");
    await setNote(batchId, 8, "Nota de la fila 8");
    asUser(A.userId);
    const dec = await setImportDecisions(batchId, [{ rowNumber: 8, decision: "SPLIT" }], version);
    expect(dec.ok).toBe(true);
    const done = await commitAll(batchId, dec.ok ? dec.data.version : -1);
    expect(done).toMatchObject({ status: "COMMITTED" });

    const rows = await rowsOf(batchId);
    expect(rows.every((r) => r.status === "APPLIED")).toBe(true);
    const T = rows[0].appliedAt!;
    const of = (n: number) => rows.find((r) => r.rowNumber === n)!.resultPatientId!;
    expect(of(3)).toBe(of(4));
    expect(of(7)).not.toBe(of(8));
    const stamped = (officeNote: string) => ({ officeNote, officeNoteUpdatedAt: T, officeNoteUpdatedByUserId: A.userId });
    expect(await noteOf(of(2))).toMatchObject(stamped("Llamar antes\nde las 10"));
    expect(await noteOf(of(3))).toMatchObject(stamped("Nota de la fila 3"));
    expect(await noteOf(of(5))).toMatchObject(stamped("Solo la fila 6"));
    expect(await noteOf(of(7))).toMatchObject(stamped("Nota de la fila 7"));
    expect(await noteOf(of(8))).toMatchObject(stamped("Nota de la fila 8"));
    // Sin nota: ni texto ni sello (el CHECK de M40 exige los dos juntos).
    expect(await noteOf(of(9))).toMatchObject({ officeNote: null, officeNoteUpdatedAt: null, officeNoteUpdatedByUserId: null, notes: null });
    // Un alta nunca lleva NOTE_KEPT (no había nota que conservar).
    expect(rows.some((r) => r.warnings.includes("NOTE_KEPT"))).toBe(false);
  });

  // ── [CF6D-C2] ────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6D-C2] existentes: COALESCE y sello solo si estaba vacía; la que ya tenía otra queda con NOTE_KEPT; SAME con nota completa; OVERWRITE no la pisa", async () => {
    const A = await tenant();
    const s = uniqueSuffix();
    const dFill = dni();
    const dKept = dni();
    const dSame = dni();
    const dCleared = dni();
    const dRe = dni();
    const pFill = await addPatient(db, A, { firstName: "Fila", lastName: `Llena ${s}`, documentId: dFill });
    const pKept = await addPatient(db, A, { firstName: "Kepa", lastName: `Guarda ${s}`, documentId: dKept, notes: "HC vieja" });
    await db.patient.update({
      where: { id: pKept },
      data: { officeNote: "La de antes", officeNoteUpdatedAt: OLD_STAMP, officeNoteUpdatedByUserId: OTHER_EDITOR },
    });
    const pSame = await addPatient(db, A, { firstName: "Sami", lastName: `Igual ${s}`, documentId: dSame });
    // «Borrada por …»: nota NULL con sello. Está vacía: el import la escribe y el sello pasa a ser el suyo.
    const pCleared = await addPatient(db, A, { firstName: "Bora", lastName: `Borrada ${s}`, documentId: dCleared });
    await db.patient.update({ where: { id: pCleared }, data: { officeNoteUpdatedAt: OLD_STAMP, officeNoteUpdatedByUserId: OTHER_EDITOR } });
    const pRe = await undoArchivedPatient(A, s, dRe, `Vuelve ${s}`);
    const sameBefore = (await noteOf(pSame)).updatedAt;

    const { batchId, version } = await upload(A, [
      { firstName: "Fila", lastName: `Llena ${s}`, identification: dFill, phones: "+54 9 11 4100-0001" }, // 2 · FILL
      { firstName: "Kepa", lastName: `Guarda ${s}`, identification: dKept, phones: "+54 9 11 4100-0002" }, // 3 · FILL (tenía nota)
      { firstName: "Sami", lastName: `Igual ${s}`, identification: dSame }, // 4 · SAME
      { firstName: "Bora", lastName: `Borrada ${s}`, identification: dCleared }, // 5 · SAME (nota borrada)
      { firstName: "Rosa", lastName: `Vuelve ${s}`, identification: dRe, phones: "+54 9 11 7777-0000", id: `rv-${s}` }, // 6 · REACTIVATE
    ]);
    expect((await rowsOf(batchId)).map((r) => r.kind)).toEqual(["FILL", "FILL", "SAME", "SAME", "REACTIVATE"]);
    await setNote(batchId, 2, "Nota para Fila");
    await setNote(batchId, 3, "Nota que NO entra");
    await setNote(batchId, 4, "Nota para Sami");
    await setNote(batchId, 5, "Nota para Bora");
    await setNote(batchId, 6, "Nota para Rosa");
    const done = await commitAll(batchId, version);
    expect(done).toMatchObject({ status: "COMMITTED", chunk: { created: 0, filled: 4, same: 0, reactivated: 1 } });

    const rows = await rowsOf(batchId);
    const T = rows[0].appliedAt!;
    const stamped = (officeNote: string) => ({ officeNote, officeNoteUpdatedAt: T, officeNoteUpdatedByUserId: A.userId });
    expect(await noteOf(pFill)).toMatchObject(stamped("Nota para Fila"));
    // La que ya tenía: queda la suya con SU sello; `notes` (HC) intacta.
    expect(await noteOf(pKept)).toMatchObject({
      officeNote: "La de antes",
      officeNoteUpdatedAt: OLD_STAMP,
      officeNoteUpdatedByUserId: OTHER_EDITOR,
      notes: "HC vieja",
    });
    // SAME con nota: hace UPDATE (mueve `updatedAt`) y cuenta como «completó vacíos».
    const same = await noteOf(pSame);
    expect(same).toMatchObject(stamped("Nota para Sami"));
    expect(same.updatedAt.getTime()).toBe(T.getTime());
    expect(same.updatedAt.getTime()).not.toBe(sameBefore.getTime());
    expect(await noteOf(pCleared)).toMatchObject(stamped("Nota para Bora"));
    expect(await db.patient.findUniqueOrThrow({ where: { id: pRe } })).toMatchObject({ ...stamped("Nota para Rosa"), archivedAt: null });

    expect(rows.find((r) => r.rowNumber === 3)!.warnings).toContain("NOTE_KEPT");
    expect(rows.filter((r) => r.warnings.includes("NOTE_KEPT")).map((r) => r.rowNumber)).toEqual([3]);

    const fills = await db.auditEvent.findMany({ where: { tenantId: A.tenantId, action: "patient.import.fill" } });
    const fieldsOf = (id: string) => (fills.find((a) => a.entityId === id)!.payload as { fields: string[] }).fields;
    expect(fieldsOf(pFill)).toEqual(["phone", "officeNote"]);
    expect(fieldsOf(pKept)).toEqual(["phone"]);
    expect(fieldsOf(pSame)).toEqual(["officeNote"]);
    expect(fieldsOf(pCleared)).toEqual(["officeNote"]);
    const re = await db.auditEvent.findFirstOrThrow({ where: { tenantId: A.tenantId, action: "patient.import.reactivate", entityId: pRe } });
    expect(re.payload).toMatchObject({ batchId, mode: "OVERWRITE", fields: ["phone", "officeNote"] });
  });

  it("[CF6D-C2] REACTIVATE (OVERWRITE) de una ficha que ya tenía nota: no la pisa y la fila suma NOTE_KEPT", async () => {
    const A = await tenant();
    const s = uniqueSuffix();
    const d = dni();
    const pid = await undoArchivedPatient(A, s, d, `Conserva ${s}`);
    await db.patient.update({
      where: { id: pid },
      data: { officeNote: "Nota de antes del deshacer", officeNoteUpdatedAt: OLD_STAMP, officeNoteUpdatedByUserId: OTHER_EDITOR },
    });
    // Que siga «intacta» para el deshacer (updatedAt = archivedAt): el sello de la nota no es una edición de datos.
    await db.$executeRawUnsafe(`UPDATE "Patient" SET "updatedAt" = "archivedAt" WHERE id = $1`, pid);
    const { batchId, version } = await upload(A, [
      { firstName: "Rosa", lastName: `Conserva ${s}`, identification: d, phones: "+54 9 11 7777-0001", id: `rv-${s}` },
    ]);
    expect((await rowsOf(batchId))[0].kind).toBe("REACTIVATE");
    await setNote(batchId, 2, "Otra nota");
    const done = await commitAll(batchId, version);
    expect(done).toMatchObject({ status: "COMMITTED", chunk: { reactivated: 1 } });
    expect(await db.patient.findUniqueOrThrow({ where: { id: pid } })).toMatchObject({
      archivedAt: null,
      officeNote: "Nota de antes del deshacer",
      officeNoteUpdatedAt: OLD_STAMP,
      officeNoteUpdatedByUserId: OTHER_EDITOR,
    });
    expect((await rowsOf(batchId))[0].warnings).toContain("NOTE_KEPT");
    const re = await db.auditEvent.findFirstOrThrow({ where: { tenantId: A.tenantId, action: "patient.import.reactivate", entityId: pid } });
    expect((re.payload as { fields: string[] }).fields).not.toContain("officeNote");
    expect(await db.auditEvent.count({ where: { tenantId: A.tenantId, action: "patient.officeNote.update" } })).toBe(0);
  });

  // ── [CF6D-C3] ────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6D-C3] «No importar» (DISCARD) y una fila ERROR con nota no escriben nada", async () => {
    const A = await tenant();
    const s = uniqueSuffix();
    const dFill = dni();
    const pFill = await addPatient(db, A, { firstName: "Desca", lastName: `Fila ${s}`, documentId: dFill });
    const { batchId, version } = await upload(A, [
      { firstName: "Nodeja", lastName: `Nueva ${s}`, identification: dni() }, // 2 · NEW → DISCARD
      { firstName: "Desca", lastName: `Fila ${s}`, identification: dFill, phones: "+54 9 11 4200-0001" }, // 3 · FILL → DISCARD
      { firstName: "Sinapellido", identification: dni() }, // 4 · ERROR
      { firstName: "Control", lastName: `Entra ${s}`, identification: dni() }, // 5 · NEW (control)
    ]);
    expect((await rowsOf(batchId)).map((r) => r.kind)).toEqual(["NEW", "FILL", "ERROR", "NEW"]);
    for (const n of [2, 3, 4, 5]) await setNote(batchId, n, `Nota de la fila ${n}`);
    asUser(A.userId);
    const dec = await setImportDecisions(
      batchId,
      [
        { rowNumber: 2, decision: "DISCARD" },
        { rowNumber: 3, decision: "DISCARD" },
      ],
      version,
    );
    expect(dec.ok).toBe(true);
    await commitAll(batchId, dec.ok ? dec.data.version : -1);
    const rows = await rowsOf(batchId);
    expect(rows.map((r) => r.status)).toEqual(["SKIPPED", "SKIPPED", "SKIPPED", "APPLIED"]);
    expect(await noteOf(pFill)).toMatchObject({ officeNote: null, officeNoteUpdatedAt: null, officeNoteUpdatedByUserId: null });
    const notes = await db.patient.findMany({ where: { tenantId: A.tenantId, officeNote: { not: null } }, select: { id: true, officeNote: true } });
    expect(notes).toEqual([{ id: rows[3].resultPatientId, officeNote: "Nota de la fila 5" }]);
    expect(await db.auditEvent.count({ where: { tenantId: A.tenantId, action: "patient.officeNote.update" } })).toBe(1);
  });

  // ── [CF6D-C4] ────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6D-C4] el audit nunca lleva el texto: un `patient.officeNote.update` por ficha escrita, ninguno por la conservada", async () => {
    const A = await tenant();
    const s = uniqueSuffix();
    const sentinel = `CENTINELA-${s.replace(/[^a-z0-9]/gi, "")}`;
    const dFill = dni();
    const dKept = dni();
    const pFill = await addPatient(db, A, { firstName: "Audi", lastName: `Llena ${s}`, documentId: dFill });
    const pKept = await addPatient(db, A, { firstName: "Audi", lastName: `Guarda ${s}`, documentId: dKept });
    await db.patient.update({
      where: { id: pKept },
      data: { officeNote: "Ya estaba", officeNoteUpdatedAt: OLD_STAMP, officeNoteUpdatedByUserId: OTHER_EDITOR },
    });
    const { batchId, version } = await upload(A, [
      { firstName: "Audi", lastName: `Nueva ${s}`, identification: dni() }, // 2 · NEW
      { firstName: "Audi", lastName: `Llena ${s}`, identification: dFill, phones: "+54 9 11 4300-0001" }, // 3 · FILL
      { firstName: "Audi", lastName: `Guarda ${s}`, identification: dKept, phones: "+54 9 11 4300-0002" }, // 4 · FILL (conserva)
    ]);
    // Code points: el emoji es 1 (2 unidades UTF-16), como cuenta el CHECK (`char_length`).
    const noteNew = `${sentinel} alta 🦴`;
    const noteFill = `${sentinel} existente\nsegunda línea`;
    await setNote(batchId, 2, noteNew);
    await setNote(batchId, 3, noteFill);
    await setNote(batchId, 4, `${sentinel} no entra`);
    await commitAll(batchId, version);
    const rows = await rowsOf(batchId);
    const pNew = rows[0].resultPatientId!;

    const audits = await db.auditEvent.findMany({ where: { tenantId: A.tenantId } });
    expect(JSON.stringify(audits)).not.toContain(sentinel);
    expect(JSON.stringify(audits)).not.toContain("segunda línea");
    const notes = audits.filter((a) => a.action === "patient.officeNote.update");
    expect(notes.map((a) => a.entityId).sort()).toEqual([pNew, pFill].sort());
    for (const a of notes) {
      expect(a).toMatchObject({ entity: "Patient", actorId: A.userId });
      const expected = a.entityId === pNew ? noteNew : noteFill;
      expect(a.payload).toEqual({ length: [...expected].length, cleared: false, source: "import", batchId });
    }
    expect([...noteNew].length).toBe(noteNew.length - 1);
    expect(await noteOf(pNew)).toMatchObject({ officeNote: noteNew });
  });

  // ── [CF6D-C5] ────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6D-C5] tramos de 2 unidades: el conteo suma las filas del lote, SAME con nota cuenta en `filled` y cada nota llega a su ficha", async () => {
    const A = await tenant();
    const s = uniqueSuffix();
    const dSameNote = dni();
    const dSamePlain = dni();
    const dFill = dni();
    const pSameNote = await addPatient(db, A, { firstName: "Cinco", lastName: `Igualnota ${s}`, documentId: dSameNote });
    const pSamePlain = await addPatient(db, A, { firstName: "Cinco", lastName: `Igual ${s}`, documentId: dSamePlain });
    const pFill = await addPatient(db, A, { firstName: "Cinco", lastName: `Llena ${s}`, documentId: dFill });
    const plainBefore = (await noteOf(pSamePlain)).updatedAt;
    const { batchId, version } = await upload(A, [
      { firstName: "Cinco", lastName: `Nueva ${s}`, identification: dni() }, // 2 · NEW con nota
      { firstName: "Cinco", lastName: `Nuevasin ${s}`, identification: dni() }, // 3 · NEW sin nota
      { firstName: "Cinco", lastName: `Igualnota ${s}`, identification: dSameNote }, // 4 · SAME con nota
      { firstName: "Cinco", lastName: `Igual ${s}`, identification: dSamePlain }, // 5 · SAME sin nota
      { firstName: "Cinco", lastName: `Llena ${s}`, identification: dFill, phones: "+54 9 11 4400-0001" }, // 6 · FILL con nota
      { firstName: "Cinco", lastName: `Descarta ${s}`, identification: dni() }, // 7 · NEW → DISCARD con nota
    ]);
    expect((await rowsOf(batchId)).map((r) => r.kind)).toEqual(["NEW", "NEW", "SAME", "SAME", "FILL", "NEW"]);
    await setNote(batchId, 2, "Nota 2");
    await setNote(batchId, 4, "Nota 4");
    await setNote(batchId, 6, "Nota 6");
    await setNote(batchId, 7, "Nota 7");
    asUser(A.userId);
    const dec = await setImportDecisions(batchId, [{ rowNumber: 7, decision: "DISCARD" }], version);
    expect(dec.ok).toBe(true);
    const v = dec.ok ? dec.data.version : -1;

    const sum = { created: 0, filled: 0, reactivated: 0, same: 0, skipped: 0, needsReview: 0 };
    let status = "";
    for (let i = 0; i < 10 && status !== "COMMITTED"; i++) {
      const r = await runWithRls(A.tenantId, (tx) =>
        commitPatientImportChunkInTx(tx, { tenantId: A.tenantId, batchId, expectedVersion: v, actorId: A.userId, now: new Date(), maxUnits: 2 }),
      );
      if (r.kind !== "ok") throw new Error(r.kind);
      for (const k of Object.keys(sum) as (keyof typeof sum)[]) sum[k] += r.result.chunk[k];
      status = r.result.status;
    }
    expect(status).toBe("COMMITTED");
    expect(sum).toEqual({ created: 2, filled: 2, reactivated: 0, same: 1, skipped: 1, needsReview: 0 });
    const rows = await rowsOf(batchId);
    expect(Object.values(sum).reduce((a, b) => a + b, 0)).toBe(rows.length);

    const of = (n: number) => rows.find((r) => r.rowNumber === n)!.resultPatientId!;
    expect((await noteOf(of(2))).officeNote).toBe("Nota 2");
    expect((await noteOf(of(3))).officeNote).toBeNull();
    expect((await noteOf(pSameNote)).officeNote).toBe("Nota 4");
    expect((await noteOf(pFill)).officeNote).toBe("Nota 6");
    // SAME sin nota: sigue sin UPDATE (ni `updatedAt`).
    const plain = await noteOf(pSamePlain);
    expect(plain).toMatchObject({ officeNote: null, officeNoteUpdatedAt: null });
    expect(plain.updatedAt.getTime()).toBe(plainBefore.getTime());
    expect(await db.patient.count({ where: { tenantId: A.tenantId, officeNote: "Nota 7" } })).toBe(0);
    // Los tramos distintos estampan su propio T (el de `appliedAt` de cada fila).
    for (const n of [2, 4, 6]) {
      const r = rows.find((x) => x.rowNumber === n)!;
      expect((await noteOf(r.resultPatientId!)).officeNoteUpdatedAt!.getTime()).toBe(r.appliedAt!.getTime());
    }
  });
});
