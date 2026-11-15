/**
 * BC2 · HC por registro (M32, ADR-046) · K-SCOPE (W1). El resolver único (C-HCR3) contra Postgres, con la matriz de 15
 * actores (`tests/integration/hcr-matrix-harness.ts`). Corre en `test:integration` (kinesoft_app, RLS), `:owner`
 * (BYPASSRLS = prod) y `:service`.
 *
 * C-HCR3 (literal): «`lib/clinical-visibility-{logic,internal,types}.ts`: `loadClinicalScope(tx, actor, patientIds)`
 * resuelve en 1 sentencia; fragmentos Prisma (`noteVisibleWhere`…) y SQL (`noteVisibleSql`) con un test de paridad; en
 * las listas, ≤ 1 sentencia extra por request; el PHI se nulifica en el server.»
 *
 *   [HCR-H1]  El harness: centinelas únicos (ninguno contiene a otro), cada registro tiene su fila con su centinela y
 *             cada actor de la matriz resuelve con `getActor` REAL (solo se mockea la sesión/cookie).
 *   [HCR-SC1] La regla pura sobre el scope REAL (`loadClinicalScope` → `clinicalVisible`) = la matriz declarativa, para
 *             los 15 actores (`sharedView` con «todo el consultorio» prendido: no suma nada).
 *   [HCR-SC2] Los fragmentos Prisma, consultados en la base: cada tabla devuelve exactamente lo que la matriz dice.
 *   [HCR-P1]  Paridad Prisma/SQL: `noteVisibleWhere`/`noteVisibleSql`, raíces, archivos, resúmenes y sesiones dan los
 *             mismos ids sobre el mismo fixture, para cada actor.
 *   [HCR-SC3] Una sentencia: 1 paciente = 50 pacientes = 1 sentencia; un no lector, 0 (bulk del query-counter).
 *   [HCR-SC4] Bordes: grant revocado no abre; reasignar el autor de un archivo con un grant FILE vivo lo rechaza la base
 *             (W0-REV-1, cerrado por M33b de CZ) y el grant sigue abriendo;
 *             un paciente de OTRO consultorio no entra al scope aunque se lo pida.
 */
import { vi, describe, it, expect, beforeAll, afterAll } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

import { Prisma, type PrismaClient } from "@prisma/client";
import { getActor } from "@/lib/session";
import { runWithRls } from "@/lib/rls";
import {
  loadClinicalScope,
  fileVisibleSql,
  noteRootVisibleSql,
  noteVisibleSql,
  sessionClinicalVisibleSql,
  summaryVisibleSql,
} from "@/lib/clinical-visibility-internal";
import {
  caseVisibleWhere,
  clinicalVisible,
  documentVisibleWhere,
  exerciseShareVisibleWhere,
  fileVisibleWhere,
  noteRevisionVisibleWhere,
  noteRootVisibleWhere,
  noteVisibleWhere,
  sessionClinicalVisibleWhere,
  summaryVisibleWhere,
} from "@/lib/clinical-visibility-logic";
import type { ClinicalScope } from "@/lib/clinical-visibility-types";
import { measure } from "@/tests/helpers/query-counter";
import { addPatient, createEphemeralTenant, ownerClient, sweepOrphanTestTenants, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import {
  HCR_ACTORS,
  HCR_EXPECTED,
  HCR_RECORDS,
  createHcrMatrix,
  hcrExpectVisible,
  hcrSentinel,
  type HcrActor,
  type HcrMatrix,
  type HcrRecord,
  type HcrRecordFixture,
} from "@/tests/integration/hcr-matrix-harness";

const RUN = process.env.INTEGRATION === "1";

describe.skipIf(!RUN)("BC2 K-SCOPE · resolver único (C-HCR3) con la matriz de 15 actores", () => {
  let db: PrismaClient;
  let m: HcrMatrix;
  let other: EphemeralTenant;
  let otherPatientId: string;

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    m = await createHcrMatrix(db);
    other = await createEphemeralTenant(db);
    otherPatientId = await addPatient(db, other);
  }, 120_000);

  afterAll(async () => {
    await m?.cleanup();
    await other?.cleanup();
    await db?.$disconnect();
  });

  /** Scope del actor de la matriz sobre los dos pacientes (getActor REAL + runWithRls de la app). */
  async function scopeOf(a: HcrActor, ids: readonly string[] = [m.patientId, m.otherPatientId]): Promise<ClinicalScope> {
    await m.asActor(a);
    const actor = await getActor();
    return runWithRls(actor.tenantId, (tx) => loadClinicalScope(tx, actor, ids));
  }

  const recordsIn = (table: HcrRecordFixture["table"]): HcrRecordFixture[] => HCR_RECORDS.map((k) => m.records[k]).filter((r) => r.table === table);
  const keysOf = (table: HcrRecordFixture["table"], ids: readonly string[]): HcrRecord[] => {
    const byId = new Map(recordsIn(table).map((r) => [r.id, r.key] as const));
    // Un id que no es de la matriz también se reporta (no se filtra: sería esconder una fuga).
    return ids.map((id) => byId.get(id) ?? (`?${id}` as HcrRecord)).sort();
  };
  const expectedIn = (a: HcrActor, table: HcrRecordFixture["table"]): HcrRecord[] =>
    recordsIn(table)
      .filter((r) => hcrExpectVisible(a, r.key))
      .map((r) => r.key)
      .sort();

  describe("[HCR-H1] harness", () => {
    it("centinelas únicos: ninguno contiene a otro (un `includes` no puede confundirlos)", () => {
      const all = HCR_RECORDS.map(hcrSentinel);
      expect(new Set(all).size).toBe(all.length);
      for (const a of all) for (const b of all) if (a !== b) expect(b.includes(a), `${b} contiene ${a}`).toBe(false);
      for (const r of HCR_RECORDS) for (const a of HCR_EXPECTED[r]) expect(HCR_ACTORS).toContain(a);
      expect(HCR_ACTORS).toHaveLength(15);
    });

    it("cada registro tiene su fila y la fila lleva su centinela", async () => {
      const read: Record<HcrRecordFixture["table"], (id: string) => Promise<unknown>> = {
        ClinicalNote: (id) => db.clinicalNote.findUnique({ where: { id } }),
        ClinicalNoteRevision: (id) => db.clinicalNoteRevision.findUnique({ where: { id } }),
        PatientDocument: (id) => db.patientDocument.findUnique({ where: { id } }),
        PatientFile: (id) => db.patientFile.findUnique({ where: { id } }),
        PatientClinicalSummary: (id) => db.patientClinicalSummary.findUnique({ where: { id } }),
        ClinicalCase: (id) => db.clinicalCase.findUnique({ where: { id } }),
        Booking: (id) => db.booking.findUnique({ where: { id } }),
        PatientExerciseShare: (id) => db.patientExerciseShare.findUnique({ where: { id } }),
        TreatmentProgram: (id) => db.treatmentProgram.findUnique({ where: { id } }),
        Session: (id) => db.session.findUnique({ where: { id } }),
        SessionExercise: (id) => db.sessionExercise.findUnique({ where: { id } }),
        EvaScore: (id) => db.evaScore.findUnique({ where: { id } }),
      };
      for (const k of HCR_RECORDS) {
        const r = m.records[k];
        const row = await read[r.table](r.id);
        expect(JSON.stringify(row), k).toContain(r.sentinel);
      }
    });

    it("los 15 actores resuelven con getActor real (no clínicos sin profesional)", async () => {
      for (const a of HCR_ACTORS) {
        await m.asActor(a);
        const actor = await getActor();
        expect(actor.tenantId, a).toBe(m.tenantId);
        if (["ownerNoAgenda", "secretary", "billing", "support"].includes(a)) expect(actor.practitionerId, a).toBeNull();
        else expect(actor.practitionerId, a).toBe(m.actors[a].practitionerId);
      }
      await m.asActor("support");
      expect((await getActor()).support?.sessionId).toBe(m.supportSessionId);
    });
  });

  describe("[HCR-SC1] la regla pura sobre el scope real = la matriz", () => {
    for (const a of HCR_ACTORS) {
      it(a, async () => {
        const scope = await scopeOf(a);
        const seen = HCR_RECORDS.filter((k) => clinicalVisible(scope, m.records[k].ref));
        expect(seen).toEqual(HCR_RECORDS.filter((k) => hcrExpectVisible(a, k)));
      });
    }

    it("lo que el scope trae del paciente (ids, nunca contenido) para el atajo, el custodio y el equipo", async () => {
      const sc = (await scopeOf("shortcut")).patients.get(m.patientId)!;
      expect([...sc.authorGrantsFrom]).toEqual([m.actors.author.practitionerId]);
      expect([...sc.readProgramIds]).toEqual([m.programs.p]);
      expect(sc.teamProgramIds.size).toBe(0);
      expect([...sc.liveGrantScopes]).toEqual(["AUTHOR"]);
      const cu = (await scopeOf("custodian")).patients.get(m.patientId)!;
      expect([...cu.custodyOf]).toEqual([m.departed.practitionerId]);
      expect([...cu.teamProgramIds]).toEqual([m.programs.departed]);
      expect([...cu.authorUserIds].sort()).toEqual([m.actors.custodian.userId, m.departed.userId].sort());
      const pt = (await scopeOf("planTeam")).patients.get(m.patientId)!;
      expect([...pt.teamProgramIds]).toEqual([m.programs.p]);
      const as = (await scopeOf("assigned")).patients.get(m.patientId)!;
      expect([...as.teamProgramIds]).toEqual([m.programs.legacy]);
      const rg = (await scopeOf("recordGrantee")).patients.get(m.patientId)!;
      expect([...rg.noteIds]).toEqual([m.records["root-author"].id]);
      expect([...rg.fileIds]).toEqual([m.records["file-author"].id]);
      expect([...rg.liveGrantScopes].sort()).toEqual(["FILE", "NOTE"]);
      // El atajo es por paciente: en el otro paciente (a cargo del autor) no hay nada.
      expect((await scopeOf("shortcut")).patients.get(m.otherPatientId)!.authors.size).toBe(1);
      expect(JSON.stringify([...sc.authors, ...sc.noteIds])).not.toContain("HCR-SENTINEL");
    });

    it("no lectores: scope vacío (Titular sin agenda, Secretaria, Facturación, soporte)", async () => {
      for (const a of ["ownerNoAgenda", "secretary", "billing", "support"] as const) {
        const s = await scopeOf(a);
        expect(s.canRead, a).toBe(false);
        expect(s.patients.size, a).toBe(0);
      }
    });
  });

  /** Ids que devuelve cada fragmento Prisma, por tabla, en la tx de la app. */
  async function prismaIds(scope: ClinicalScope) {
    const tenantId = m.tenantId;
    return runWithRls(tenantId, async (tx) => {
      const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
      return {
        ClinicalNote: ids(await tx.clinicalNote.findMany({ where: { AND: [{ tenantId }, noteVisibleWhere(scope)] }, select: { id: true } })),
        roots: ids(await tx.clinicalNote.findMany({ where: { AND: [{ tenantId, amendsNoteId: null }, noteRootVisibleWhere(scope)] }, select: { id: true } })),
        ClinicalNoteRevision: ids(await tx.clinicalNoteRevision.findMany({ where: { AND: [{ tenantId }, noteRevisionVisibleWhere(scope)] }, select: { id: true } })),
        PatientDocument: ids(await tx.patientDocument.findMany({ where: { AND: [{ tenantId }, documentVisibleWhere(scope)] }, select: { id: true } })),
        PatientFile: ids(await tx.patientFile.findMany({ where: { AND: [{ tenantId }, fileVisibleWhere(scope)] }, select: { id: true } })),
        PatientClinicalSummary: ids(await tx.patientClinicalSummary.findMany({ where: { AND: [{ tenantId }, summaryVisibleWhere(scope)] }, select: { id: true } })),
        ClinicalCase: ids(await tx.clinicalCase.findMany({ where: { AND: [{ tenantId }, caseVisibleWhere(scope)] }, select: { id: true } })),
        PatientExerciseShare: ids(await tx.patientExerciseShare.findMany({ where: { AND: [{ tenantId }, exerciseShareVisibleWhere(scope)] }, select: { id: true } })),
        Session: ids(await tx.session.findMany({ where: { AND: [{ program: { tenantId } }, sessionClinicalVisibleWhere(scope)] }, select: { id: true } })),
      };
    });
  }

  /** Lo mismo con los fragmentos SQL (espejo). */
  async function sqlIds(scope: ClinicalScope) {
    const tenantId = m.tenantId;
    return runWithRls(tenantId, async (tx) => {
      const q = async (sql: Prisma.Sql) => (await tx.$queryRaw<{ id: string }[]>(sql)).map((r) => r.id);
      return {
        ClinicalNote: await q(Prisma.sql`SELECT n.id FROM "ClinicalNote" n WHERE n."tenantId" = ${tenantId} AND ${noteVisibleSql(scope, "n")}`),
        roots: await q(Prisma.sql`SELECT n.id FROM "ClinicalNote" n WHERE n."tenantId" = ${tenantId} AND n."amendsNoteId" IS NULL AND ${noteRootVisibleSql(scope, "n")}`),
        PatientDocument: await q(
          Prisma.sql`SELECT d.id FROM "PatientDocument" d JOIN "ClinicalNote" r ON r.id = d."noteId" WHERE d."tenantId" = ${tenantId} AND ${noteRootVisibleSql(scope, "r")}`
        ),
        PatientFile: await q(Prisma.sql`SELECT f.id FROM "PatientFile" f WHERE f."tenantId" = ${tenantId} AND ${fileVisibleSql(scope, "f")}`),
        PatientClinicalSummary: await q(
          Prisma.sql`SELECT s.id FROM "PatientClinicalSummary" s WHERE s."tenantId" = ${tenantId} AND ${summaryVisibleSql(scope, "s")}`
        ),
        Session: await q(
          Prisma.sql`SELECT s.id FROM "Session" s JOIN "TreatmentProgram" tp ON tp.id = s."programId" WHERE tp."tenantId" = ${tenantId} AND ${sessionClinicalVisibleSql(scope, "s", "tp")}`
        ),
      };
    });
  }

  describe("[HCR-SC2] fragmentos Prisma en la base = la matriz", () => {
    for (const a of HCR_ACTORS) {
      it(a, async () => {
        const got = await prismaIds(await scopeOf(a));
        for (const table of [
          "ClinicalNote",
          "ClinicalNoteRevision",
          "PatientDocument",
          "PatientFile",
          "PatientClinicalSummary",
          "ClinicalCase",
          "PatientExerciseShare",
          "Session",
        ] as const) {
          expect(keysOf(table, got[table]), `${a} · ${table}`).toEqual(expectedIn(a, table));
        }
      });
    }
  });

  describe("[HCR-P1] paridad Prisma / SQL sobre el mismo fixture", () => {
    for (const a of HCR_ACTORS) {
      it(a, async () => {
        const scope = await scopeOf(a);
        const [p, s] = [await prismaIds(scope), await sqlIds(scope)];
        for (const k of ["ClinicalNote", "roots", "PatientDocument", "PatientFile", "PatientClinicalSummary", "Session"] as const) {
          expect([...s[k]].sort(), `${a} · ${k}`).toEqual([...p[k]].sort());
        }
      });
    }

    it("no es trivial: el atajo ve pares (paciente, autor), el destinatario ids de registro y el equipo planes", async () => {
      const total = async (a: HcrActor) => {
        const p = await prismaIds(await scopeOf(a));
        return p.ClinicalNote.length + p.PatientFile.length + p.Session.length;
      };
      expect(await total("shortcut")).toBeGreaterThan(5);
      expect(await total("recordGrantee")).toBe(3); // raíz + enmienda + archivo
      expect(await total("planTeam")).toBe(3); // las 3 sesiones del plan P
      expect(await total("owner")).toBe(0);
    });
  });

  describe("[HCR-SC3] una sola sentencia, también para 50 pacientes", () => {
    it("1 paciente = 50 pacientes = 1 sentencia; no lector = 0; el bulk no cambia lo del paciente de la matriz", async () => {
      const extra = await db.patient.createManyAndReturn({
        data: Array.from({ length: 48 }, (_, i) => ({
          tenantId: m.tenantId,
          firstName: "Bulk",
          lastName: `HCR ${i}`,
          documentId: `HCR-BULK-${m.tenantId.slice(-6)}-${i}`,
          assignedPractitionerId: i % 2 ? m.actors.author.practitionerId : m.actors.shortcut.practitionerId,
        })),
        select: { id: true },
      });
      const ids50 = [m.patientId, m.otherPatientId, ...extra.map((p) => p.id)];
      expect(ids50).toHaveLength(50);

      await m.asActor("shortcut");
      const actor = await getActor();
      const one = await measure(() => runWithRls(actor.tenantId, (tx) => loadClinicalScope(tx, actor, [m.patientId])));
      const fifty = await measure(() => runWithRls(actor.tenantId, (tx) => loadClinicalScope(tx, actor, ids50)));
      expect(one.m.statements).toBe(1);
      expect(fifty.m.statements).toBe(1);
      expect(fifty.result.patients.size).toBe(50);
      expect([...fifty.result.patients.get(m.patientId)!.authors].sort()).toEqual(
        [...one.result.patients.get(m.patientId)!.authors].sort()
      );

      await m.asActor("secretary");
      const sec = await getActor();
      const none = await measure(() => runWithRls(sec.tenantId, (tx) => loadClinicalScope(tx, sec, ids50)));
      expect(none.m.statements).toBe(0);
      const empty = await measure(() => runWithRls(actor.tenantId, (tx) => loadClinicalScope(tx, actor, [])));
      expect(empty.m.statements).toBe(0);
    });
  });

  describe("[HCR-SC4] bordes", () => {
    it("un paciente de OTRO consultorio no entra al scope aunque se lo pida", async () => {
      const s = await scopeOf("author", [m.patientId, otherPatientId]);
      expect(s.patients.has(otherPatientId)).toBe(false);
      expect(s.patients.has(m.patientId)).toBe(true);
    });

    it("un grant revocado no abre nada", async () => {
      const g = await db.clinicalAccessGrant.create({
        data: {
          tenantId: m.tenantId,
          patientId: m.patientId,
          scope: "AUTHOR",
          authorPractitionerId: m.pid("author"),
          granteePractitionerId: m.pid("bookingOnly"),
          source: "MANUAL",
          createdByUserId: m.actors.author.userId,
        },
        select: { id: true, createdAt: true },
      });
      expect(clinicalVisible(await scopeOf("bookingOnly"), m.records["root-author"].ref)).toBe(true);
      await db.clinicalAccessGrant.update({
        where: { id: g.id },
        data: { revokedAt: new Date(g.createdAt.getTime() + 1000), revokedByUserId: m.actors.author.userId, revokeReason: "MANUAL" },
      });
      const after = await scopeOf("bookingOnly");
      expect(clinicalVisible(after, m.records["root-author"].ref)).toBe(false);
      expect(after.patients.get(m.patientId)!.liveGrantScopes.size).toBe(0);
    });

    // CZ M33b (§H-2 de BC3, decisión 1 de Martin del 15-nov): el agujero de W0-REV-1 lo cierra la BASE. Antes este caso
    // reasignaba el autor con el grant vivo y verificaba que el scope no lo abría; ahora el UPDATE del autor se rechaza
    // (PatientFile_author_guard, P0001) y el grant FILE sigue abriendo el archivo. El filtro por autor del scope queda
    // como segunda barrera (no se puede llegar a ese estado sin deshabilitar el trigger).
    it("W0-REV-1: reasignar el autor de un archivo con un grant FILE vivo se rechaza en la base (M33b) y el grant sigue abriendo", async () => {
      const f = await db.patientFile.create({
        data: {
          tenantId: m.tenantId,
          patientId: m.patientId,
          uploaderId: m.actors.author.userId,
          name: "estudio-hcr-reassigned.pdf",
          mime: "application/pdf",
          sizeBytes: 1000,
          storageKey: `stub:hcr-reassigned-${m.tenantId}`,
          authorPractitionerId: m.pid("author"),
        },
        select: { id: true },
      });
      await db.clinicalAccessGrant.create({
        data: {
          tenantId: m.tenantId,
          patientId: m.patientId,
          scope: "FILE",
          fileId: f.id,
          authorPractitionerId: m.pid("author"),
          granteePractitionerId: m.pid("assigned"),
          source: "MANUAL",
          createdByUserId: m.actors.author.userId,
        },
      });
      expect([...(await scopeOf("assigned")).patients.get(m.patientId)!.fileIds]).toEqual([f.id]);
      await expect(
        db.patientFile.update({ where: { id: f.id }, data: { authorPractitionerId: m.departed.practitionerId } })
      ).rejects.toThrow(/PatientFile: el autor clínico no se cambia/);
      expect((await db.patientFile.findUniqueOrThrow({ where: { id: f.id }, select: { authorPractitionerId: true } })).authorPractitionerId).toBe(
        m.pid("author")
      );
      expect([...(await scopeOf("assigned")).patients.get(m.patientId)!.fileIds]).toEqual([f.id]);
    });
  });
});
