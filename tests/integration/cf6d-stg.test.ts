/**
 * CF6d W2 · QF-STG — «Ya importado» en la subida y notas de fila en el re-mapeo (`lib/patient-import-stage-internal.ts`,
 * `lib/patient-import/classify.ts`).
 *
 * Contratos (LITERALES del §37.9, Anexo D, del plan):
 *  - C-QF-IMP1 · «Ya importado». «Una unidad FILL o SAME cuyo paciente tiene una fila `APPLIED` en un lote `COMMITTED`
 *    distinto de este: aviso `PREV_IMPORTED` en la líder, `data.prevImport = { batchId, committedAtIso }` (el más
 *    reciente) y `DISCARD` precargado en todas sus filas con `decidedById`/`decidedAt` NULL («lo propuso el sistema»).
 *    Nunca REACTIVATE (el lote de un «Import deshecho» está UNDONE), CONFLICT, NEW ni MERGED. La foto de la subida suma
 *    un `LEFT JOIN LATERAL` (`r.tenantId = p.tenantId AND r.resultPatientId = p.id AND r.status = 'APPLIED' AND b.status
 *    = 'COMMITTED' AND r.batchId <> $batch ORDER BY b.committedAt DESC LIMIT 1`, por el índice nuevo; +0 sentencias). No
 *    suma a `counts.withWarnings`. Se recalcula en cada re-mapeo.»
 *    Enmienda de FORMA (CF6d W3, QF-STG2, por INT-W2-H1): la LATERAL por paciente pasó a un CTE que lee
 *    `PatientImportRow` una vez y arma un mapa `jsonb` (ver `existingSnapshotSql`). La semántica es la misma: estos
 *    casos son su red y no cambiaron.
 *  - C-QF-IMP4 · Re-mapeo. «`stageImportRowsInTx({ replace: true })` guarda `{ rowNumber, note }` antes del `deleteMany`
 *    y las repone por `rowNumber`. Las decisiones se reinician como hoy; el DISCARD de «Ya importado» se recalcula.»
 *
 *   [CF6D-STG1] lote COMMITTED → marca + DISCARD + fecha (el más reciente); UNDONE no; fila no APPLIED no; otro
 *               consultorio no; REACTIVATE ni CONFLICT tampoco; NEW tampoco; un clic lo vuelve a null y el re-mapeo lo
 *               recalcula.
 *   [CF6D-STG2] el re-mapeo conserva las notas por número de fila (también entre tramos de 1.000 filas) y reinicia las
 *               decisiones.
 *
 * Símbolos reales contra la DB (las actions de `lib/patient-import.ts` y del commit); solo se mockea la sesión. Tres
 * roles: `npm run test:integration -- cf6d-stg` (kinesoft_app, RLS), `:owner` (BYPASSRLS = prod) y `:service`. Las
 * notas se escriben con el cliente owner (la action `setImportRowNote` es de QF-ACT, en la misma ola). Datos sintéticos.
 * El caso de perf (`[CF6D-STG3]`) está en `cf6d-stg-perf.test.ts`.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { createPatientImport, getPatientImportBatch, setImportDecisions, setImportMapping } from "@/lib/patient-import";
import { commitPatientImportChunk } from "@/lib/patient-import-commit";
import { STAGE_CHUNK, STAGE_COLUMNS } from "@/lib/patient-import-stage-internal";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { DRAPP_HEADER } from "@/tests/fixtures/patient-import/synth";
import { createEphemeralTenant, ownerClient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";

const RUN = process.env.INTEGRATION === "1";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

type Row = Partial<Record<(typeof DRAPP_HEADER)[number], string>>;
const cell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
function drappCsv(rows: Row[]): string {
  return [DRAPP_HEADER.join(","), ...rows.map((r) => DRAPP_HEADER.map((h) => cell(h === "country" ? "AR" : (r[h] ?? ""))).join(","))].join("\n") + "\n";
}
let dniSeq = 20_000_000 + Math.floor(Math.random() * 60_000_000);
const dni = () => String(++dniSeq);
const cuid = () => `c${randomUUID().replace(/-/g, "").slice(0, 24)}`;
const ok = <T,>(r: { ok: true; data: T } | { ok: false; error: string }): T => {
  if (!r.ok) throw new Error(`esperaba ok, vino: ${r.error}`);
  return r.data;
};

describe.skipIf(!RUN)("[CF6D-STG] «Ya importado» en la subida y notas en el re-mapeo", () => {
  let db: PrismaClient;
  const tenants: EphemeralTenant[] = [];

  beforeAll(() => {
    db = ownerClient();
  });
  afterAll(async () => {
    for (const t of tenants) await t.cleanup();
    await db?.$disconnect();
  });
  beforeEach(() => {
    __rateLimitInternals.reset();
  });

  async function tenant(): Promise<EphemeralTenant> {
    const t = await createEphemeralTenant(db);
    tenants.push(t);
    return t;
  }

  /** Sube el CSV con la action real, como el titular. */
  async function upload(t: EphemeralTenant, rows: Row[]): Promise<{ batchId: string; version: number }> {
    asUser(t.userId);
    const fd = new FormData();
    fd.set("file", new File([drappCsv(rows)], "pacientes.csv", { type: "text/csv" }));
    const r = ok(await createPatientImport(fd));
    expect(r.needsMapping).toBe(false);
    return { batchId: r.batchId, version: r.version };
  }

  /** Loop del cliente hasta COMMITTED. */
  async function commitAll(batchId: string, version: number): Promise<void> {
    for (let i = 0; i < 50; i++) {
      const r = ok(await commitPatientImportChunk(batchId, version));
      if (r.status === "COMMITTED") return;
    }
    throw new Error("demasiados tramos");
  }

  /** Lote sintético como lo deja el commit (o el deshacer): solo lo que la LATERAL lee. */
  async function makeBatch(t: EphemeralTenant, status: "COMMITTED" | "UNDONE", committedAt: Date): Promise<string> {
    const id = `cf6dstg-${uniqueSuffix()}`;
    await db.patientImportBatch.create({
      data: {
        id,
        tenantId: t.tenantId,
        status,
        source: "drapp",
        fileKind: "csv",
        fileName: "sintetico.csv",
        fileSha256: "0".repeat(64),
        rowCount: 1,
        counts: { byKind: { NEW: 1 } },
        createdById: t.userId,
        createdAt: new Date(committedAt.getTime() - 10 * 60_000),
        committedAt,
        committedById: t.userId,
        undoUntil: new Date(committedAt.getTime() + 7 * DAY),
        purgeAfter: new Date(committedAt.getTime() + 7 * DAY),
      },
    });
    return id;
  }
  async function appliedRow(t: EphemeralTenant, batchId: string, rowNumber: number, patientId: string, status = "APPLIED") {
    await db.patientImportRow.create({
      data: {
        id: cuid(),
        tenantId: t.tenantId,
        batchId,
        rowNumber,
        unitKey: `u${rowNumber}`,
        kind: "SAME",
        plannedPatientId: cuid(),
        status,
        resultPatientId: patientId,
        appliedAt: new Date(),
      },
    });
  }
  async function patient(
    t: EphemeralTenant,
    p: { firstName: string; lastName: string; documentId: string; archived?: "import_undo" | "manual" },
  ): Promise<string> {
    const id = cuid();
    await db.patient.create({
      data: {
        id,
        tenantId: t.tenantId,
        firstName: p.firstName,
        lastName: p.lastName,
        documentId: p.documentId,
        ...(p.archived
          ? {
              archivedAt: new Date(Date.now() - DAY),
              archivedByUserId: t.userId,
              archivedReason: p.archived === "import_undo" ? "import_undo" : null,
            }
          : {}),
      },
    });
    return id;
  }

  const rowsOf = (batchId: string) => db.patientImportRow.findMany({ where: { batchId }, orderBy: { rowNumber: "asc" } });
  const batchOf = (batchId: string) => db.patientImportBatch.findUniqueOrThrow({ where: { id: batchId } });
  const prevOf = (data: unknown) => (data as { prevImport?: unknown } | null)?.prevImport ?? null;

  // ── [CF6D-STG1] ─────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6D-STG1] lote COMMITTED → PREV_IMPORTED en la líder + DISCARD precargado (sin decidedBy) + fecha del más reciente; UNDONE, fila no APPLIED, otro consultorio, REACTIVATE, CONFLICT y NEW no; un clic lo vuelve a null y el re-mapeo lo recalcula", async () => {
    const A = await tenant();
    const B = await tenant();
    const s = uniqueSuffix();
    const ana = { firstName: "Ana", lastName: `Uno ${s}`, identification: dni(), id: `a-${s}` };
    const bruno = { firstName: "Bruno", lastName: `Dos ${s}`, identification: dni(), id: `b-${s}` };

    // Lote 1, REAL: sube y se confirma (Ana y Bruno quedan APPLIED con resultPatientId).
    const first = await upload(A, [ana, bruno]);
    await commitAll(first.batchId, first.version);
    const b1 = await batchOf(first.batchId);
    expect(b1.status).toBe("COMMITTED");

    // Lotes sintéticos para los bordes.
    const P = await patient(A, { firstName: "Pablo", lastName: `Deshecho ${s}`, documentId: dni() }); // lote UNDONE
    const Q = await patient(A, { firstName: "Quique", lastName: `Salteado ${s}`, documentId: dni() }); // fila SKIPPED
    const R = await patient(A, { firstName: "Rita", lastName: `Reactivar ${s}`, documentId: dni(), archived: "import_undo" });
    const S = await patient(A, { firstName: "Sara", lastName: `Archivada ${s}`, documentId: dni(), archived: "manual" });
    const T = await patient(A, { firstName: "María", lastName: `Gómez ${s}`, documentId: dni() }); // DNI_NAME_DB
    const U = await patient(A, { firstName: "Ulises", lastName: `Dos lotes ${s}`, documentId: dni() });
    const V = await patient(A, { firstName: "Vera", lastName: `Otro consultorio ${s}`, documentId: dni() });
    const old = await makeBatch(A, "COMMITTED", new Date(Date.now() - 3 * DAY));
    const recent = await makeBatch(A, "COMMITTED", new Date(Date.now() - DAY));
    const undone = await makeBatch(A, "UNDONE", new Date(Date.now() - 2 * DAY));
    const otherTenant = await makeBatch(B, "COMMITTED", new Date(Date.now() - DAY));
    await appliedRow(A, old, 2, U);
    await appliedRow(A, recent, 2, U);
    await appliedRow(A, old, 3, R);
    await appliedRow(A, old, 4, S);
    await appliedRow(A, old, 5, T);
    await appliedRow(A, old, 6, Q, "SKIPPED");
    await appliedRow(A, undone, 2, P);
    // `resultPatientId` no tiene FK: una fila de OTRO consultorio con el id de V no la marca (tenantId a mano).
    await appliedRow(B, otherTenant, 2, V);

    const dniOf = async (id: string) => (await db.patient.findUniqueOrThrow({ where: { id } })).documentId!;
    const nameOf = async (id: string) => {
      const p = await db.patient.findUniqueOrThrow({ where: { id } });
      return { firstName: p.firstName, lastName: p.lastName, identification: p.documentId! };
    };
    const second = await upload(A, [
      { ...ana, phones: "+54 9 11 2345-6701" }, // fila 2: FILL (completa el celular)
      bruno, // 3: SAME
      await nameOf(U), // 4: SAME, dos lotes → el más reciente
      await nameOf(P), // 5: SAME, su único lote está UNDONE
      await nameOf(Q), // 6: SAME, su fila no es APPLIED
      await nameOf(V), // 7: SAME, el lote es de otro consultorio
      await nameOf(R), // 8: REACTIVATE
      await nameOf(S), // 9: CONFLICT ARCHIVED
      { firstName: "Raúl", lastName: `Gómez ${s}`, identification: await dniOf(T) }, // 10: CONFLICT DNI_NAME_DB
      { firstName: "Walter", lastName: `Nuevo ${s}`, identification: dni() }, // 11: NEW
    ]);
    const rows = await rowsOf(second.batchId);
    const at = (n: number) => rows.find((r) => r.rowNumber === n)!;
    const marked = (n: number, batchId: string, committedAt: Date) => {
      const r = at(n);
      expect(r.warnings, `fila ${n}`).toContain("PREV_IMPORTED");
      expect(r.decision, `fila ${n}`).toBe("DISCARD");
      expect(r.decidedById, `fila ${n}`).toBeNull();
      expect(r.decidedAt, `fila ${n}`).toBeNull();
      expect(prevOf(r.data), `fila ${n}`).toEqual({ batchId, committedAtIso: committedAt.toISOString() });
    };
    const unmarked = (n: number) => {
      const r = at(n);
      expect(r.warnings, `fila ${n}`).not.toContain("PREV_IMPORTED");
      expect(r.decision, `fila ${n}`).toBeNull();
      expect(prevOf(r.data), `fila ${n}`).toBeNull();
    };
    expect(rows.map((r) => [r.rowNumber, r.kind, r.conflict])).toEqual([
      [2, "FILL", null],
      [3, "SAME", null],
      [4, "SAME", null],
      [5, "SAME", null],
      [6, "SAME", null],
      [7, "SAME", null],
      [8, "REACTIVATE", null],
      [9, "CONFLICT", "ARCHIVED"],
      [10, "CONFLICT", "DNI_NAME_DB"],
      [11, "NEW", null],
    ]);
    marked(2, first.batchId, b1.committedAt!);
    marked(3, first.batchId, b1.committedAt!);
    marked(4, recent, (await batchOf(recent)).committedAt!);
    for (const n of [5, 6, 7, 8, 9, 10, 11]) unmarked(n);
    // No suma a withWarnings (ninguna fila trae otro aviso).
    const counts = (await batchOf(second.batchId)).counts as { withWarnings: number; undecided: number };
    expect(counts.withWarnings).toBe(0);
    expect(counts.undecided).toBe(2);
    // La cadena con la lectura de QF-ACT (misma ola): el banner sale de lo que escribió la subida.
    asUser(A.userId);
    expect(ok(await getPatientImportBatch(second.batchId)).prevImported).toEqual({
      units: 3,
      batches: 2,
      lastCommittedAtIso: b1.committedAt!.toISOString(),
    });

    // «Completar vacíos» = un clic: la decisión vuelve a null (FILL/SAME admiten DISCARD y null, sin cambio de server).
    asUser(A.userId);
    const d1 = ok(await setImportDecisions(second.batchId, [{ rowNumber: 2, decision: null }], second.version));
    expect((await rowsOf(second.batchId)).find((r) => r.rowNumber === 2)!.decision).toBeNull();

    // El re-mapeo (mismo mapeo) reinicia las decisiones y RECALCULA el «No importar» de «Ya importado».
    const mapping = (await batchOf(second.batchId)).mapping;
    const v2 = ok(await setImportMapping(second.batchId, mapping, d1.version)).version;
    expect(v2).toBe(d1.version + 1);
    const again = await rowsOf(second.batchId);
    const atAgain = (n: number) => again.find((r) => r.rowNumber === n)!;
    for (const n of [2, 3, 4]) {
      expect(atAgain(n).decision, `fila ${n}`).toBe("DISCARD");
      expect(atAgain(n).decidedById, `fila ${n}`).toBeNull();
      expect(atAgain(n).warnings, `fila ${n}`).toContain("PREV_IMPORTED");
    }
    expect(prevOf(atAgain(4).data)).toEqual({ batchId: recent, committedAtIso: (await batchOf(recent)).committedAt!.toISOString() });
    for (const n of [5, 6, 7, 8, 9, 10, 11]) {
      expect(atAgain(n).decision, `fila ${n}`).toBeNull();
      expect(atAgain(n).warnings, `fila ${n}`).not.toContain("PREV_IMPORTED");
    }
  }, 60_000);

  // ── [CF6D-STG2] ─────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6D-STG2] el re-mapeo conserva las notas de fila por número de fila (también en filas de otros tramos de 1.000), deja NULL las demás y reinicia las decisiones", async () => {
    const C = await tenant();
    const s = uniqueSuffix();
    const N = 1_250; // dos tramos de STAGE_CHUNK
    const file: Row[] = Array.from({ length: N }, (_, i) => ({
      firstName: "Paciente",
      lastName: `N${i} ${s}`,
      identification: dni(),
      id: `r${i}-${s}`,
      emails: `p${i}-${s}@example.com`,
    }));
    const { batchId, version } = await upload(C, file);
    const before = await rowsOf(batchId);
    expect(before).toHaveLength(N);
    const NOTE_A = "Llamar después de las 18 h.\nPrefiere WhatsApp ✓ — «sin tildes» no";
    const NOTE_B = "Viene con la hija";
    const NOTE_C = "Tramo 2";
    const withNote = new Map<number, string>([
      [2, NOTE_A],
      [1_001, NOTE_B],
      [N + 1, NOTE_C], // la última fila (rowNumber = índice + 2)
    ]);
    for (const [rowNumber, note] of withNote) {
      await db.patientImportRow.updateMany({ where: { batchId, tenantId: C.tenantId, rowNumber }, data: { note } });
    }
    // Una decisión del usuario en otra fila: el re-mapeo la reinicia (como hoy).
    asUser(C.userId);
    const d = ok(await setImportDecisions(batchId, [{ rowNumber: 3, decision: "DISCARD" }], version));

    // Re-mapeo con «Ignorar columna» en los emails: cambia `data`, no el número de fila.
    const stored = (await batchOf(batchId)).mapping as { header: string[]; fields: (string | null)[] };
    const ignoreEmails = { header: stored.header, fields: stored.fields.map((f) => (f === "emails" ? null : f)) };
    expect(ignoreEmails.fields).not.toEqual(stored.fields);
    const v1 = ok(await setImportMapping(batchId, ignoreEmails, d.version)).version;

    const check = async (label: string) => {
      const rows = await rowsOf(batchId);
      expect(rows, label).toHaveLength(N);
      for (const r of rows) expect(r.note, `${label} · fila ${r.rowNumber}`).toBe(withNote.get(r.rowNumber) ?? null);
      expect(rows.find((r) => r.rowNumber === 3)!.decision, label).toBeNull();
      return rows;
    };
    const after = await check("re-mapeo 1");
    // Pasó de verdad por borrar y re-stagear (ids nuevos) y el mapeo nuevo se aplicó.
    const beforeIds = new Set(before.map((r) => r.id));
    expect(after.every((r) => !beforeIds.has(r.id))).toBe(true);
    expect((after[0].data as { row: { emails: string[] } }).row.emails).toEqual([]);

    // Vuelta al mapeo original: las notas siguen.
    ok(await setImportMapping(batchId, stored, v1));
    const back = await check("re-mapeo 2");
    expect((back[0].data as { row: { emails: string[] } }).row.emails).toEqual([`p0-${s}@example.com`]);

    // 16 columnas por fila (C-QF-IMP4: + `decision` y `note`): el INSERT del tramo sigue lejos del tope de 32.767
    // parámetros de Postgres (los 1.250 de arriba ya pasaron por dos tramos con las 16).
    expect(STAGE_COLUMNS).toBe(16);
    expect(STAGE_CHUNK * STAGE_COLUMNS).toBeLessThan(32_767);
  }, 120_000);
});
