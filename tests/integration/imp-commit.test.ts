/**
 * BC1 W2 · IMP-COMMIT — «Confirmar importación» por tramos (`lib/patient-import-commit.ts`).
 *
 * Contratos (literales de `wip-20/bc-design-imp.md`):
 *  - C-IMP5: §B.7 + «Orden de locks: `kinesoft:pimport:<tenant>` → filas Patient por id. Nunca locks de agenda.»
 *    Tramos de ≤ 250 unidades u 8 s, reanudables y repetibles; re-chequeo contra la base; `createManyAndReturn` con
 *    `skipDuplicates` y `createdAt = updatedAt = T`; lo salteado por un DNI cargado en paralelo → NEEDS_REVIEW; completar
 *    SOLO vacíos; reactivar; staging APPLIED con `appliedAt`; nunca notes/diagnosis/HC ni la asignación de existentes;
 *    sin campana ni push. COMMITTED sin PENDING/NEEDS_REVIEW, `undoUntil = committedAt + 7 días`.
 *  - C-IMP7: un profesional para todas las filas o «Consultorio común» (`autoAssignOnFirstBooking`, lo usa el trigger
 *    `Booking_import_autoassign` al primer turno); el profesional se re-valida en cada tramo.
 *
 *   [IMP-COMMIT1]  replay: repetir el tramo (y con el lote COMMITTED) no duplica ni escribe.
 *   [IMP-COMMIT2]  reanudar: un tramo que falla no deja nada; el siguiente sigue donde quedó.
 *   [IMP-COMMIT3]  carrera con `createPatient` del mismo DNI (antes del tramo y EN VUELO) → NEEDS_REVIEW, sin duplicar.
 *   [IMP-COMMIT4]  dos pestañas a la vez: se serializan con el lock y cada fila se aplica una vez.
 *   [IMP-COMMIT5]  completar vacíos nunca pisa (ni notas, diagnóstico, nota del consultorio ni asignación); lo distinto va
 *                  a «Otros» (CF6d, C-QF-IMP5: la nota que ya estaba queda y la fila suma NOTE_KEPT).
 *   [IMP-COMMIT6]  0 `Notification` y audit sin PHI (solo nombres de campo, ids y conteos).
 *   [IMP-COMMIT7]  obras sociales: Vincular / Crear en tu catálogo / Dejar como texto / Particular; huella para deshacer.
 *   [IMP-COMMIT8]  asignación: «Consultorio común» + el trigger al primer turno; profesional elegido; profesional que
 *                  dejó de atender frena el tramo sin escribir.
 *   [IMP-COMMIT9]  conflictos del archivo (KEEP / NO_DNI) y gate de conflictos sin decidir; reactivar un «Import deshecho».
 *   [IMP-COMMIT10] 6.231 filas sintéticas confirman en tramos < 8 s cada uno.
 *
 * Símbolos reales contra la DB (subida, decisiones y asignación por las actions de IMP-UP); solo se mockea la sesión de
 * Supabase (integration-setup). Tres roles: `npm run test:integration -- imp-commit` (kinesoft_app, RLS), `:owner`
 * (BYPASSRLS = prod) y `:service`. Datos 100% sintéticos (nunca `.docs/*.csv`).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { createPatient } from "@/lib/patients";
import { createPatientImport, getPatientImportBatch, setImportAssignment, setImportDecisions } from "@/lib/patient-import";
import { commitPatientImportChunk, prepareImportInsurers } from "@/lib/patient-import-commit";
import { commitPatientImportChunkInTx } from "@/lib/patient-import-commit-internal";
import { undoPatientImportChunk } from "@/lib/patient-import-undo";
import { runWithRls } from "@/lib/rls";
import { matchKey } from "@/lib/catalog/normalize";
import { IMPORT_ERROR_COPY } from "@/lib/patient-import/copy";
import { DRAPP_HEADER, generateSynthImport, toDrappCsv } from "@/tests/fixtures/patient-import/synth";
import {
  ownerClient,
  createEphemeralTenant,
  addPatient,
  addPractitioner,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";

const RUN = process.env.INTEGRATION === "1";

type Row = Partial<Record<"firstName" | "lastName" | "identification" | "dob" | "gender" | "phones" | "emails" | "financiers" | "id", string>>;

const cell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
/** CSV con el encabezado de drapp (la fuente se detecta por el encabezado). */
function drappCsv(rows: Row[]): string {
  const lines = [DRAPP_HEADER.join(",")];
  for (const r of rows) {
    lines.push(
      DRAPP_HEADER.map((h) => cell(h === "country" ? "AR" : ((r as Record<string, string | undefined>)[h] ?? ""))).join(","),
    );
  }
  return lines.join("\n") + "\n";
}

let dniSeq = 20_000_000 + Math.floor(Math.random() * 70_000_000);
const dni = () => String(++dniSeq);

describe.skipIf(!RUN)("[IMP-COMMIT] confirmar importación por tramos", () => {
  let db: PrismaClient;
  const tenants: EphemeralTenant[] = [];
  const payerIds: string[] = [];

  beforeAll(() => {
    db = ownerClient();
  });

  afterAll(async () => {
    for (const t of tenants) await t.cleanup();
    if (payerIds.length) await db.payer.deleteMany({ where: { id: { in: payerIds } } });
    await db?.$disconnect();
  });

  async function tenant(): Promise<EphemeralTenant> {
    const t = await createEphemeralTenant(db);
    tenants.push(t);
    return t;
  }

  /** Sube el CSV con la action real de IMP-UP (como el titular) y devuelve el lote. */
  async function upload(t: EphemeralTenant, rows: Row[] | string): Promise<{ batchId: string; version: number }> {
    asUser(t.userId);
    const fd = new FormData();
    const text = typeof rows === "string" ? rows : drappCsv(rows);
    fd.set("file", new File([text], "pacientes.csv", { type: "text/csv" }));
    const r = await createPatientImport(fd);
    if (!r.ok) throw new Error(`upload: ${r.error}`);
    expect(r.data.needsMapping).toBe(false);
    return { batchId: r.data.batchId, version: r.data.version };
  }

  /** Loop del cliente: tramos hasta COMMITTED o hasta que solo queden filas a revisar. */
  async function commitAll(batchId: string, version: number) {
    const calls: { ms: number; wall: number; status: string }[] = [];
    for (let i = 0; i < 200; i++) {
      const t0 = Date.now();
      const r = await commitPatientImportChunk(batchId, version);
      if (!r.ok) throw new Error(`chunk: ${r.error}`);
      calls.push({ ms: r.data.ms, wall: Date.now() - t0, status: r.data.status });
      if (r.data.status === "COMMITTED" || r.data.pendingUnits === 0) return { last: r.data, calls };
    }
    throw new Error("demasiados tramos");
  }

  const rowsOf = (batchId: string) =>
    db.patientImportRow.findMany({ where: { batchId }, orderBy: { rowNumber: "asc" } });
  const batchOf = (batchId: string) => db.patientImportBatch.findUniqueOrThrow({ where: { id: batchId } });
  const imported = (t: EphemeralTenant, batchId: string) =>
    db.patient.findMany({ where: { tenantId: t.tenantId, importBatchId: batchId }, orderBy: { lastName: "asc" } });

  // ── [IMP-COMMIT1] ──────────────────────────────────────────────────────────────────────────────────────────────

  it("[IMP-COMMIT1] confirma, repetir el tramo no duplica y un lote COMMITTED devuelve lo mismo sin escribir", async () => {
    const A = await tenant();
    const s = uniqueSuffix();
    const { batchId, version } = await upload(A, [
      { firstName: "Ana", lastName: `Uno ${s}`, identification: dni(), id: `d1-${s}`, phones: "+54 9 11 2345-6701" },
      { firstName: "Beto", lastName: `Dos ${s}`, identification: dni(), id: `d2-${s}` },
      { firstName: "Caro", lastName: `Tres ${s}`, id: `d3-${s}` },
    ]);
    const r1 = await commitPatientImportChunk(batchId, version);
    expect(r1.ok && r1.data).toMatchObject({ status: "COMMITTED", pendingUnits: 0, needsReviewUnits: 0, chunk: { created: 3 } });
    const b = await batchOf(batchId);
    expect(b.status).toBe("COMMITTED");
    expect(b.committedById).toBe(A.userId);
    expect(b.undoUntil!.getTime() - b.committedAt!.getTime()).toBe(7 * 86_400_000);
    expect(b.purgeAfter.getTime()).toBe(b.undoUntil!.getTime());
    const ps = await imported(A, batchId);
    expect(ps).toHaveLength(3);
    const rows = await rowsOf(batchId);
    for (const p of ps) {
      const row = rows.find((r) => r.resultPatientId === p.id)!;
      expect(row.status).toBe("APPLIED");
      // §B.7.5/9: createdAt = updatedAt = appliedAt = T (lo que el deshacer lee como «intacto»).
      expect(p.createdAt.getTime()).toBe(row.appliedAt!.getTime());
      expect(p.updatedAt.getTime()).toBe(row.appliedAt!.getTime());
      expect(p.id).toBe(row.plannedPatientId);
      expect(p).toMatchObject({ externalSource: "drapp", externalId: row.externalId, autoAssignOnFirstBooking: true, assignedPractitionerId: null });
    }
    expect(ps.find((p) => p.firstName === "Ana")).toMatchObject({ phone: "+5491123456701" });

    // Replay: misma versión, versión vieja; nada nuevo.
    const r2 = await commitPatientImportChunk(batchId, version);
    expect(r2.ok && r2.data).toMatchObject({ status: "COMMITTED", chunk: { created: 0 } });
    const r3 = await commitPatientImportChunk(batchId, 0);
    expect(r3.ok && r3.data.status).toBe("COMMITTED");
    expect(await imported(A, batchId)).toHaveLength(3);
    expect(await db.auditEvent.count({ where: { tenantId: A.tenantId, action: "patientImport.committed", entityId: batchId } })).toBe(1);
    expect((await batchOf(batchId)).version).toBe(b.version);
  });

  // ── [IMP-COMMIT2] ──────────────────────────────────────────────────────────────────────────────────────────────

  it("[IMP-COMMIT2] tramos chicos: uno que falla no deja nada y el siguiente sigue donde quedó (sin duplicar)", async () => {
    const A = await tenant();
    const s = uniqueSuffix().replace(/[^a-z0-9]/gi, "");
    const boom = `Explota${s}`;
    const { batchId, version } = await upload(A, [
      { firstName: "Uno", lastName: `Ok ${s}`, identification: dni(), id: `r1-${s}` },
      { firstName: "Dos", lastName: `Ok ${s}`, identification: dni(), id: `r2-${s}` },
      { firstName: "Tres", lastName: boom, identification: dni(), id: `r3-${s}` },
      { firstName: "Cuatro", lastName: `Ok ${s}`, identification: dni(), id: `r4-${s}` },
      { firstName: "Cinco", lastName: `Ok ${s}`, identification: dni(), id: `r5-${s}` },
    ]);
    // Primer tramo de 2 unidades (el corte por cantidad): COMMITTING con 3 pendientes.
    const first = await runWithRls(A.tenantId, (tx) =>
      commitPatientImportChunkInTx(tx, { tenantId: A.tenantId, batchId, expectedVersion: version, actorId: A.userId, now: new Date(), maxUnits: 2 }),
    );
    expect(first).toMatchObject({ kind: "ok", result: { status: "COMMITTING", pendingUnits: 3, chunk: { created: 2 } } });

    // Un trigger de prueba hace fallar el alta de la fila «Explota»: el tramo entero se revierte.
    const fn = `imp_commit_boom_${s.toLowerCase()}`;
    await db.$executeRawUnsafe(
      `CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$`,
    );
    await db.$executeRawUnsafe(
      `CREATE TRIGGER ${fn} BEFORE INSERT ON "Patient" FOR EACH ROW WHEN (NEW."lastName" = '${boom}') EXECUTE FUNCTION ${fn}()`,
    );
    try {
      asUser(A.userId);
      const failed = await commitPatientImportChunk(batchId, version);
      expect(failed).toEqual({ ok: false, error: IMPORT_ERROR_COPY.generic });
      expect(await imported(A, batchId)).toHaveLength(2);
      expect((await rowsOf(batchId)).filter((r) => r.status === "PENDING")).toHaveLength(3);
      expect(await db.auditEvent.count({ where: { tenantId: A.tenantId, action: "patientImport.chunk" } })).toBe(1);
    } finally {
      await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${fn} ON "Patient"`);
      await db.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${fn}()`);
    }
    const done = await commitAll(batchId, version);
    expect(done.last).toMatchObject({ status: "COMMITTED", needsReviewUnits: 0 });
    const ps = await imported(A, batchId);
    expect(ps).toHaveLength(5);
    expect(new Set(ps.map((p) => p.documentId)).size).toBe(5);
    expect((await rowsOf(batchId)).every((r) => r.status === "APPLIED")).toBe(true);
  });

  // ── [IMP-COMMIT3] ──────────────────────────────────────────────────────────────────────────────────────────────

  it("[IMP-COMMIT3] `createPatient` del mismo DNI entre la vista previa y el tramo → NEEDS_REVIEW; «Es la misma persona» completa", async () => {
    const A = await tenant();
    const s = uniqueSuffix();
    const d = dni();
    const { batchId, version } = await upload(A, [
      { firstName: "Laura", lastName: `Carrera ${s}`, identification: d, phones: "+54 9 11 5555-0101", id: `c1-${s}` },
      { firstName: "Otro", lastName: `Paciente ${s}`, identification: dni(), id: `c2-${s}` },
    ]);
    asUser(A.userId);
    const manual = await createPatient({ firstName: "Laura", lastName: `Carrera ${s}`, documentId: d });
    expect(manual.ok).toBe(true);
    const manualId = manual.ok ? manual.data.id : "";

    const r = await commitPatientImportChunk(batchId, version);
    expect(r.ok && r.data).toMatchObject({ status: "COMMITTING", pendingUnits: 0, needsReviewUnits: 1, chunk: { created: 1, needsReview: 1 } });
    const row = (await rowsOf(batchId)).find((x) => x.rowNumber === 2)!;
    expect(row).toMatchObject({ status: "NEEDS_REVIEW", matchPatientId: manualId, conflict: "DNI_NAME_DB" });
    expect(row.warnings).toContain("NEEDS_REVIEW_DUP_DNI");
    expect(await db.patient.count({ where: { tenantId: A.tenantId, documentId: d } })).toBe(1);

    // IMP-UP devuelve la fila a PENDING con la decisión; el próximo tramo completa la ficha a mano y cierra.
    const dec = await setImportDecisions(batchId, [{ rowNumber: 2, decision: "SAME_PERSON" }], version);
    expect(dec.ok).toBe(true);
    const v2 = dec.ok ? dec.data.version : -1;
    const done = await commitAll(batchId, v2);
    expect(done.last.status).toBe("COMMITTED");
    const after = await db.patient.findUniqueOrThrow({ where: { id: manualId } });
    expect(after).toMatchObject({ phone: "+5491155550101", importBatchId: null, externalId: `c1-${s}` });
    expect((await rowsOf(batchId)).find((x) => x.rowNumber === 2)).toMatchObject({ status: "APPLIED", resultPatientId: manualId });
    expect(await db.patient.count({ where: { tenantId: A.tenantId, documentId: d } })).toBe(1);
  });

  it("[IMP-COMMIT3] alta del mismo DNI EN VUELO durante el tramo: el único la saltea (ON CONFLICT) → NEEDS_REVIEW, sin P2002", async () => {
    const A = await tenant();
    const s = uniqueSuffix();
    const d = dni();
    const { batchId, version } = await upload(A, [
      { firstName: "Marta", lastName: `Vuelo ${s}`, identification: d, id: `v1-${s}` },
      { firstName: "Nico", lastName: `Vuelo ${s}`, identification: dni(), id: `v2-${s}` },
    ]);
    let release!: () => void;
    const gate = new Promise<void>((res) => (release = res));
    let inserted!: () => void;
    const insertedP = new Promise<void>((res) => (inserted = res));
    // Otra conexión carga la ficha con el mismo DNI y NO comitea hasta que el tramo ya está esperando en el INSERT.
    const other = db.$transaction(
      async (tx) => {
        await tx.patient.create({
          data: { tenantId: A.tenantId, firstName: "Marta", lastName: `Vuelo ${s}`, documentId: d, assignedPractitionerId: A.practitionerId },
        });
        inserted();
        await gate;
      },
      { timeout: 20_000 },
    );
    await insertedP;
    asUser(A.userId);
    const chunkP = commitPatientImportChunk(batchId, version);
    await new Promise((res) => setTimeout(res, 800));
    release();
    await other;
    const r = await chunkP;
    expect(r.ok && r.data).toMatchObject({ status: "COMMITTING", needsReviewUnits: 1, chunk: { created: 1, needsReview: 1 } });
    const manual = await db.patient.findFirstOrThrow({ where: { tenantId: A.tenantId, documentId: d } });
    expect(manual.importBatchId).toBeNull();
    expect((await rowsOf(batchId)).find((x) => x.rowNumber === 2)).toMatchObject({
      status: "NEEDS_REVIEW",
      matchPatientId: manual.id,
      resultPatientId: null,
    });
    expect(await db.patient.count({ where: { tenantId: A.tenantId, documentId: d } })).toBe(1);
  });

  // ── [IMP-COMMIT4] ──────────────────────────────────────────────────────────────────────────────────────────────

  it("[IMP-COMMIT4] dos pestañas confirman a la vez con la misma versión: se serializan y cada fila se aplica una vez", async () => {
    const A = await tenant();
    const s = uniqueSuffix();
    const rows: Row[] = Array.from({ length: 6 }, (_, i) => ({ firstName: `P${i}`, lastName: `Tab ${s}`, identification: dni(), id: `t${i}-${s}` }));
    const { batchId, version } = await upload(A, rows);
    const run = () =>
      runWithRls(A.tenantId, (tx) =>
        commitPatientImportChunkInTx(tx, { tenantId: A.tenantId, batchId, expectedVersion: version, actorId: A.userId, now: new Date(), maxUnits: 3 }),
      );
    const [a, b] = await Promise.all([run(), run()]);
    expect(a.kind).toBe("ok");
    expect(b.kind).toBe("ok");
    const statuses = [a, b].map((x) => (x.kind === "ok" ? x.result.status : null)).sort();
    expect(statuses).toEqual(["COMMITTED", "COMMITTING"]);
    const ps = await imported(A, batchId);
    expect(ps).toHaveLength(6);
    const applied = await rowsOf(batchId);
    expect(applied.every((r) => r.status === "APPLIED")).toBe(true);
    expect(new Set(applied.map((r) => r.resultPatientId)).size).toBe(6);
  });

  // ── [IMP-COMMIT5] y [IMP-COMMIT6] ──────────────────────────────────────────────────────────────────────────────

  // CF6d (C-QF-IMP5, enmienda literal de C-IMP5): «Nunca escribe `notes`, `diagnosis*` ni HC; escribe `officeNote` solo
  // si está vacía, desde `PatientImportRow.note`, con sello = (T, el que importa)». Acá la ficha YA tiene nota del
  // consultorio: queda la suya (con su sello), la fila suma NOTE_KEPT y `patient.import.fill` no suma "officeNote".
  it("[IMP-COMMIT5] completar vacíos nunca pisa: nacimiento, contacto, notas, diagnóstico, nota del consultorio y asignación quedan; lo distinto va a «Otros»", async () => {
    const A = await tenant();
    const kine2 = await addPractitioner(db, A, "PRACTITIONER");
    const s = uniqueSuffix();
    const d = dni();
    const osName = `OSDE Prueba ${s}`;
    const ins = await db.insurer.create({ data: { tenantId: A.tenantId, name: osName } });
    const pid = await addPatient(db, A, {
      firstName: "Ana",
      lastName: `Pérez ${s}`,
      documentId: d,
      phone: "+5491100000001",
      email: "ana.base@example.test",
      notes: "nota del consultorio",
    });
    await db.patient.update({
      where: { id: pid },
      data: { dateOfBirth: new Date("1980-01-01T00:00:00Z"), diagnosisTitle: "Lumbalgia", diagnosisNote: "dx" },
    });
    await db.coverage.create({ data: { patientId: pid, insurer: osName, insurerId: ins.id } });
    const noteStamp = new Date("2026-11-01T12:00:00.000Z");
    await db.patient.update({
      where: { id: pid },
      data: { officeNote: "Nota interna de antes", officeNoteUpdatedAt: noteStamp, officeNoteUpdatedByUserId: kine2.userId },
    });

    const { batchId, version } = await upload(A, [
      {
        firstName: "Ana",
        lastName: `Pérez ${s}`,
        identification: d,
        dob: "1990-05-05",
        gender: "female",
        phones: "+54 9 11 2222-3333",
        emails: "otra@example.test",
        financiers: `${osName} - 210 #123`,
        id: `n1-${s}`,
      },
    ]);
    const rowBefore = (await rowsOf(batchId))[0];
    expect(rowBefore).toMatchObject({ kind: "FILL", matchPatientId: pid });
    // La nota de la fila (lo que deja `setImportRowNote`): no reemplaza la que la ficha ya tiene.
    await db.patientImportRow.updateMany({ where: { batchId, rowNumber: rowBefore.rowNumber }, data: { note: "Nota del archivo" } });
    // Asignación del lote a otro profesional: NO alcanza a los existentes (C-IMP7 / §B.7).
    const asg = await setImportAssignment(batchId, kine2.practitionerId, version);
    expect(asg.ok).toBe(true);
    const v = asg.ok ? asg.data.version : -1;
    const done = await commitAll(batchId, v);
    expect(done.last).toMatchObject({ status: "COMMITTED", chunk: { filled: 1, created: 0 } });

    const p = await db.patient.findUniqueOrThrow({ where: { id: pid }, include: { coverages: true } });
    expect(p).toMatchObject({
      dateOfBirth: new Date("1980-01-01T00:00:00Z"),
      phone: "+5491100000001",
      email: "ana.base@example.test",
      otherPhones: ["+5491122223333"],
      otherEmails: ["otra@example.test"],
      sex: "FEMALE",
      notes: "nota del consultorio",
      diagnosisTitle: "Lumbalgia",
      diagnosisNote: "dx",
      officeNote: "Nota interna de antes",
      officeNoteUpdatedAt: noteStamp,
      officeNoteUpdatedByUserId: kine2.userId,
      assignedPractitionerId: A.practitionerId,
      autoAssignOnFirstBooking: false,
      importBatchId: null,
      externalSource: "drapp",
      externalId: `n1-${s}`,
      archivedAt: null,
    });
    expect(p.coverages).toHaveLength(1);
    expect(p.coverages[0]).toMatchObject({ insurerId: ins.id, planName: "210", memberId: "123" });
    const fill = await db.auditEvent.findFirstOrThrow({ where: { tenantId: A.tenantId, action: "patient.import.fill", entityId: pid } });
    expect(fill.payload).toEqual({
      batchId,
      fields: ["sex", "otherPhones", "otherEmails", "memberId", "planName", "externalId"],
    });
    const rowAfter = (await rowsOf(batchId))[0];
    expect(rowAfter).toMatchObject({ status: "APPLIED", resultPatientId: pid });
    expect(rowAfter.warnings).toContain("NOTE_KEPT");
    expect(await db.auditEvent.count({ where: { tenantId: A.tenantId, action: "patient.officeNote.update" } })).toBe(0);
  });

  it("[IMP-COMMIT6] sin campana ni push: 0 Notification; el audit no lleva nombre, DNI ni contacto", async () => {
    const A = await tenant();
    const s = uniqueSuffix();
    const d = dni();
    const { batchId, version } = await upload(A, [
      { firstName: "Sofía", lastName: `Privada ${s}`, identification: d, phones: "+54 9 11 4444-0000", emails: "sofia@example.test", id: `p1-${s}` },
      { firstName: "Tomás", lastName: `Privado ${s}`, id: `p2-${s}` },
    ]);
    const before = await db.notification.count({ where: { tenantId: A.tenantId } });
    await commitAll(batchId, version);
    expect(await db.notification.count({ where: { tenantId: A.tenantId } })).toBe(before);
    expect(before).toBe(0);
    const audits = await db.auditEvent.findMany({ where: { tenantId: A.tenantId, action: { startsWith: "patient" } } });
    const blob = JSON.stringify(audits.map((a) => a.payload));
    for (const pii of ["Sofía", "Privada", d, "4444", "sofia@example.test", "Tomás"]) expect(blob).not.toContain(pii);
  });

  // ── [IMP-COMMIT7] ──────────────────────────────────────────────────────────────────────────────────────────────

  it("[IMP-COMMIT7] obras sociales: Vincular, Crear en tu catálogo (una vez, sin subir la versión), texto y Particular", async () => {
    const A = await tenant();
    const s = uniqueSuffix().replace(/[^a-z0-9]/gi, "");
    const linkedName = `Obra Vinculada ${s}`;
    const linked = await db.insurer.create({ data: { tenantId: A.tenantId, name: linkedName } });
    const payerName = `Prepaga Sintetica ${s}`;
    const payer = await db.payer.create({
      data: {
        slug: `prepaga-sintetica-${s.toLowerCase()}`,
        name: payerName,
        kind: "PREPAGA",
        matchKey: matchKey(payerName),
        aliases: [],
        source: "RNEMP",
        sourceDate: new Date(),
      },
    });
    payerIds.push(payer.id);
    const textName = `Obra Rara ${s}`;
    const { batchId, version } = await upload(A, [
      { firstName: "Uno", lastName: `Cob ${s}`, identification: dni(), financiers: `${linkedName} #11`, id: `o1-${s}` },
      { firstName: "Dos", lastName: `Cob ${s}`, identification: dni(), financiers: `${payerName} - Plan 3 #999`, id: `o2-${s}` },
      { firstName: "Tres", lastName: `Cob ${s}`, identification: dni(), financiers: textName, id: `o3-${s}` },
      { firstName: "Cuatro", lastName: `Cob ${s}`, identification: dni(), financiers: "Particular", id: `o4-${s}` },
    ]);
    const map0 = (await batchOf(batchId)).insurerMap as Record<string, { action: string }>;
    expect(map0[matchKey(payerName)]).toEqual({ action: "CREATE", payerId: payer.id });

    asUser(A.userId);
    const prep = await prepareImportInsurers(batchId, version);
    expect(prep).toEqual({ ok: true, data: { created: 1, linked: 0 } });
    const created = await db.insurer.findFirstOrThrow({ where: { tenantId: A.tenantId, name: payerName } });
    expect(created).toMatchObject({ payerId: payer.id, copagoCents: 0, active: true });
    const b1 = await batchOf(batchId);
    expect(b1.version).toBe(version);
    expect((b1.insurerMap as Record<string, unknown>)[matchKey(payerName)]).toEqual({ action: "LINK", insurerId: created.id });
    // Repetir no crea otra.
    expect(await prepareImportInsurers(batchId, version)).toEqual({ ok: true, data: { created: 0, linked: 0 } });

    await commitAll(batchId, version);
    const ps = await db.patient.findMany({ where: { tenantId: A.tenantId, importBatchId: batchId }, include: { coverages: true } });
    const cov = (first: string) => ps.find((p) => p.firstName === first)!.coverages;
    expect(cov("Uno")).toEqual([expect.objectContaining({ insurerId: linked.id, insurer: linkedName, memberId: "11", planName: null })]);
    expect(cov("Dos")).toEqual([expect.objectContaining({ insurerId: created.id, insurer: payerName, planName: "Plan 3", memberId: "999" })]);
    expect(cov("Tres")).toEqual([expect.objectContaining({ insurerId: null, insurer: textName })]);
    expect(cov("Cuatro")).toEqual([]);
    // La huella exacta que lee el deshacer (`importedCoverageFor`).
    const rows = await rowsOf(batchId);
    const fp = (n: number) => (rows.find((r) => r.rowNumber === n)!.data as Record<string, unknown>).appliedCoverage;
    expect(fp(3)).toEqual({ insurer: payerName, insurerId: created.id, payerPlanId: null, planName: "Plan 3", memberId: "999", copagoCents: null, validUntil: null });
    expect(fp(5)).toBeNull();

    // De punta a punta con IMP-UNDO: con la huella exacta, ninguna ficha intacta queda como «cobertura cambiada».
    let undo = await undoPatientImportChunk(batchId);
    for (let i = 0; i < 10 && undo.ok && !undo.data.done; i++) undo = await undoPatientImportChunk(batchId);
    expect(undo.ok && undo.data).toMatchObject({ done: true, archived: 4, kept: 0 });
    expect(await db.patient.count({ where: { tenantId: A.tenantId, importBatchId: batchId, archivedReason: "import_undo" } })).toBe(4);
  });

  // ── [IMP-COMMIT8] ──────────────────────────────────────────────────────────────────────────────────────────────

  it("[IMP-COMMIT8] «Consultorio común»: el trigger asigna al profesional del primer turno; con profesional elegido nace asignado", async () => {
    const A = await tenant();
    const kine2 = await addPractitioner(db, A, "PRACTITIONER");
    const s = uniqueSuffix();
    const common = await upload(A, [{ firstName: "Común", lastName: `Auto ${s}`, identification: dni(), id: `a1-${s}` }]);
    await commitAll(common.batchId, common.version);
    const [p] = await imported(A, common.batchId);
    expect(p).toMatchObject({ assignedPractitionerId: null, autoAssignOnFirstBooking: true });
    const booking = await db.booking.create({
      data: {
        tenantId: A.tenantId,
        patientId: p.id,
        practitionerId: kine2.practitionerId,
        serviceId: A.serviceId,
        scheduledFor: new Date(Date.now() + 9 * 86_400_000),
        durationMin: 45,
        status: "CONFIRMED",
        idempotencyKey: `impc-${randomUUID()}`,
      },
    });
    expect(await db.patient.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({
      assignedPractitionerId: kine2.practitionerId,
      autoAssignOnFirstBooking: false,
    });
    expect(await db.auditEvent.count({ where: { tenantId: A.tenantId, action: "patient.import.autoAssign", entityId: p.id } })).toBe(1);
    await db.booking.delete({ where: { id: booking.id } });

    const chosen = await upload(A, [{ firstName: "Elegido", lastName: `Kine ${s}`, identification: dni(), id: `a2-${s}` }]);
    const asg = await setImportAssignment(chosen.batchId, kine2.practitionerId, chosen.version);
    expect(asg.ok).toBe(true);
    await commitAll(chosen.batchId, asg.ok ? asg.data.version : -1);
    expect((await imported(A, chosen.batchId))[0]).toMatchObject({ assignedPractitionerId: kine2.practitionerId, autoAssignOnFirstBooking: false });
  });

  it("[IMP-COMMIT8] el profesional elegido dejó de atender: el tramo frena sin escribir nada", async () => {
    const A = await tenant();
    const kine3 = await addPractitioner(db, A, "PRACTITIONER");
    const s = uniqueSuffix();
    const { batchId, version } = await upload(A, [{ firstName: "Frena", lastName: `Kine ${s}`, identification: dni(), id: `f1-${s}` }]);
    const asg = await setImportAssignment(batchId, kine3.practitionerId, version);
    expect(asg.ok).toBe(true);
    await db.membership.update({
      where: { userId_tenantId: { userId: kine3.userId, tenantId: A.tenantId } },
      data: { disabledAt: new Date() },
    });
    asUser(A.userId);
    const r = await commitPatientImportChunk(batchId, asg.ok ? asg.data.version : -1);
    expect(r).toEqual({ ok: false, error: IMPORT_ERROR_COPY.practitionerUnavailable });
    expect((await batchOf(batchId)).status).toBe("DRAFT");
    expect(await imported(A, batchId)).toHaveLength(0);
  });

  // ── [IMP-COMMIT9] ──────────────────────────────────────────────────────────────────────────────────────────────

  it("[IMP-COMMIT9] conflicto del archivo: sin decidir frena; KEEP crea con DNI y NO_DNI crea otra ficha sin DNI ni contactos ajenos", async () => {
    const A = await tenant();
    const s = uniqueSuffix();
    const d = dni();
    const { batchId, version } = await upload(A, [
      { firstName: "Juan", lastName: `Conflicto ${s}`, identification: d, phones: "+54 9 11 3000-0001", id: `k1-${s}` },
      { firstName: "María", lastName: `Distinta ${s}`, identification: d, phones: "+54 9 11 3000-0002", id: `k2-${s}` },
    ]);
    const rows0 = await rowsOf(batchId);
    expect(rows0.map((r) => [r.kind, r.conflict])).toEqual([
      ["CONFLICT", "DNI_NAME_FILE"],
      ["CONFLICT", "DNI_NAME_FILE"],
    ]);
    asUser(A.userId);
    expect(await commitPatientImportChunk(batchId, version)).toEqual({ ok: false, error: IMPORT_ERROR_COPY.conflictsPending });
    expect((await batchOf(batchId)).status).toBe("DRAFT");

    const dec = await setImportDecisions(
      batchId,
      [
        { rowNumber: 2, decision: "KEEP" },
        { rowNumber: 3, decision: "NO_DNI" },
      ],
      version,
    );
    expect(dec.ok).toBe(true);
    await commitAll(batchId, dec.ok ? dec.data.version : -1);
    const ps = await imported(A, batchId);
    expect(ps).toHaveLength(2);
    expect(ps.find((p) => p.firstName === "Juan")).toMatchObject({ documentId: d, phone: "+5491130000001", otherPhones: [] });
    expect(ps.find((p) => p.firstName === "María")).toMatchObject({ documentId: null, phone: "+5491130000002", otherPhones: [] });
  });

  it("[IMP-COMMIT9] reimportar un «Import deshecho» intacto lo REACTIVA y lo pisa con el archivo (D-IMP-1), sin cambiarle el lote", async () => {
    const A = await tenant();
    const s = uniqueSuffix();
    const d = dni();
    const oldBatch = `impc-old-${s}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "PatientImportBatch" (id, "tenantId", status, source, "fileKind", "fileSha256", "rowCount", "createdById",
         "updatedAt", "purgeAfter", "committedAt", "undoUntil", "undoneAt")
       VALUES ($1, $2, 'UNDONE', 'drapp', 'csv', $3, 1, $4, now(), now() + interval '7 days', now(), now() + interval '7 days', now())`,
      oldBatch,
      A.tenantId,
      "0".repeat(64),
      A.userId,
    );
    const pid = `impc-p-${s}`;
    const t0 = new Date(Date.now() - 86_400_000);
    await db.$executeRawUnsafe(
      `INSERT INTO "Patient" (id, "tenantId", "firstName", "lastName", "documentId", phone, "importBatchId", "externalSource",
         "externalId", "archivedAt", "archivedReason", "createdAt", "updatedAt")
       VALUES ($1, $2, 'Rosa', $3, $4, '+5491100009999', $5, 'drapp', $6, $7, 'import_undo', $7, $7)`,
      pid,
      A.tenantId,
      `Vuelve ${s}`,
      d,
      oldBatch,
      `rv-${s}`,
      t0,
    );
    const { batchId, version } = await upload(A, [
      { firstName: "Rosa", lastName: `Vuelve ${s}`, identification: d, phones: "+54 9 11 7777-0000", id: `rv-${s}` },
    ]);
    expect((await rowsOf(batchId))[0]).toMatchObject({ kind: "REACTIVATE", matchPatientId: pid });
    const done = await commitAll(batchId, version);
    expect(done.last).toMatchObject({ status: "COMMITTED", chunk: { reactivated: 1, created: 0 } });
    expect(await db.patient.findUniqueOrThrow({ where: { id: pid } })).toMatchObject({
      archivedAt: null,
      archivedReason: null,
      phone: "+5491177770000",
      importBatchId: oldBatch,
    });
    const audit = await db.auditEvent.findFirstOrThrow({ where: { tenantId: A.tenantId, action: "patient.import.reactivate", entityId: pid } });
    expect(audit.payload).toMatchObject({ batchId, mode: "OVERWRITE", fields: ["phone"] });
    expect(await db.patient.count({ where: { tenantId: A.tenantId, documentId: d } })).toBe(1);
  });

  // ── [IMP-COMMIT11] (INT-W3, handoff IMP-UI2b-1) ──────────────────────────────────────────────────────────────────

  it("[IMP-COMMIT11] `getPatientImportBatch` trae el ciclo de vida: NEEDS_REVIEW con su pestaña (COMMITTING), fechas y creados (COMMITTED), totales y motivos (UNDONE)", async () => {
    const A = await tenant();
    const s = uniqueSuffix();
    const d = dni();
    const { batchId, version } = await upload(A, [
      { firstName: "Laura", lastName: `Ciclo ${s}`, identification: d, id: `lc1-${s}` },
      { firstName: "Otro", lastName: `Ciclo ${s}`, identification: dni(), id: `lc2-${s}` },
    ]);
    asUser(A.userId);
    const draft = await getPatientImportBatch(batchId);
    expect(draft.ok && draft.data).toMatchObject({
      committedAtIso: null,
      undoUntilIso: null,
      patientsCreated: null,
      undoTotals: null,
      keptByReason: [],
      needsReview: null,
      mappingSamples: null,
    });

    // Alta manual del mismo DNI → el tramo frena esa unidad (kind NEW → pestaña «new»).
    expect((await createPatient({ firstName: "Laura", lastName: `Ciclo ${s}`, documentId: d })).ok).toBe(true);
    const r = await commitPatientImportChunk(batchId, version);
    expect(r.ok && r.data).toMatchObject({ status: "COMMITTING", needsReviewUnits: 1 });
    const mid = await getPatientImportBatch(batchId);
    expect(mid.ok && mid.data).toMatchObject({ status: "COMMITTING", needsReview: { units: 1, tab: "new" } });

    const dec = await setImportDecisions(batchId, [{ rowNumber: 2, decision: "NO_DNI" }], mid.ok ? mid.data.version : -1);
    expect(dec.ok).toBe(true);
    await commitAll(batchId, dec.ok ? dec.data.version : -1);
    const b = await batchOf(batchId);
    const done = await getPatientImportBatch(batchId);
    expect(done.ok && done.data).toMatchObject({
      status: "COMMITTED",
      committedAtIso: b.committedAt!.toISOString(),
      undoUntilIso: new Date(b.committedAt!.getTime() + 7 * 86_400_000).toISOString(),
      patientsCreated: 2,
      needsReview: null,
      undoTotals: null,
    });

    // Un turno en una de las creadas → el deshacer la mantiene «booking»; la otra se archiva.
    const [first] = await imported(A, batchId);
    await db.booking.create({
      data: {
        tenantId: A.tenantId,
        patientId: first.id,
        practitionerId: A.practitionerId,
        serviceId: A.serviceId,
        scheduledFor: new Date(Date.now() + 3 * 86_400_000),
        durationMin: 45,
        status: "CONFIRMED",
        idempotencyKey: `impc11-${randomUUID()}`,
      },
    });
    for (let i = 0; i < 10; i++) {
      const u = await undoPatientImportChunk(batchId);
      expect(u.ok).toBe(true);
      if (u.ok && u.data.done) break;
    }
    const undone = await getPatientImportBatch(batchId);
    expect(undone.ok && undone.data).toMatchObject({
      status: "UNDONE",
      undoTotals: { archived: 1, kept: 1, restored: 0 },
    });
    expect(undone.ok && undone.data.undoneAtIso).toBe((await batchOf(batchId)).undoneAt!.toISOString());
    // El turno dispara `Booking_import_autoassign` (C-IMP7: asigna al profesional del primer turno y mueve `updatedAt` a
    // propósito). ZB-6 (ZF1): con turno, `decideUndo` no suma «edited» (era el trigger, no una edición; «Se mantuvieron
    // 1» con dos motivos de 1 paciente cada uno confundía). Orden: más pacientes primero, después por código.
    expect(undone.ok && undone.data.keptByReason).toEqual([{ reason: "booking", patients: 1 }]);
  });

  // ── [IMP-COMMIT10] ─────────────────────────────────────────────────────────────────────────────────────────────

  it(
    "[IMP-COMMIT10] 6.231 filas sintéticas: aceptar sugerencias y confirmar en tramos < 8 s cada uno, sin duplicar DNI",
    async () => {
      const A = await tenant();
      const synth = generateSynthImport();
      expect(synth.rows).toHaveLength(6231);
      const { batchId, version } = await upload(A, toDrappCsv(synth.rows));
      const dec = await setImportDecisions(batchId, "ACCEPT_SUGGESTIONS", version);
      expect(dec.ok && dec.data.undecided).toBe(0);
      const v = dec.ok ? dec.data.version : -1;
      const prep = await prepareImportInsurers(batchId, v);
      expect(prep.ok).toBe(true);
      const { last, calls } = await commitAll(batchId, v);
      expect(last.status).toBe("COMMITTED");
      expect(calls.length).toBeGreaterThan(1);
      for (const c of calls) {
        expect(c.ms).toBeLessThan(8_000);
        expect(c.wall).toBeLessThan(10_000);
      }
      const rows = await db.patientImportRow.groupBy({ by: ["status"], where: { batchId }, _count: { _all: true } });
      const byStatus = Object.fromEntries(rows.map((r) => [r.status, r._count._all]));
      expect(byStatus.PENDING ?? 0).toBe(0);
      expect(byStatus.NEEDS_REVIEW ?? 0).toBe(0);
      const created = await db.patient.count({ where: { tenantId: A.tenantId, importBatchId: batchId } });
      const results = await db.patientImportRow.findMany({
        where: { batchId, status: "APPLIED" },
        select: { resultPatientId: true },
        distinct: ["resultPatientId"],
      });
      expect(created).toBe(results.length);
      const dup = await db.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM (SELECT patient_dni_norm("documentId") FROM "Patient"
           WHERE "tenantId" = $1 AND "documentId" IS NOT NULL AND "archivedAt" IS NULL GROUP BY 1 HAVING count(*) > 1) x`,
        A.tenantId,
      );
      expect(dup[0].n).toBe(0);
      expect(await db.notification.count({ where: { tenantId: A.tenantId } })).toBe(0);
      // eslint-disable-next-line no-console
      console.info(`[IMP-COMMIT10] ${calls.length} tramos, max ${Math.max(...calls.map((c) => c.ms))} ms, ${created} pacientes`);
    },
    240_000,
  );
});
