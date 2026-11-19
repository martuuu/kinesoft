/**
 * [CF6D-SUP2..4] · CF6d W2 (QF-SUP): la «Nota del consultorio» y la nota de la fila del import en la supresión y en la purga,
 * y SUP-ERASE-H3 con el criterio corregido del §37.2 del plan (literal):
 *
 *  - C-QF-NOTE7 · «Supresión: no fuerza la conservación (C-SUP3 es HC y plata; una nota interna no es ninguna de las dos);
 *    `LEGACY_TEXT` no cambia; se borra con la ficha.»
 *  - C-QF-IMP6 · «Purga y supresión ponen `PatientImportRow.note` en NULL.»
 *  - SUP-ERASE-H3 · «En la tx de la supresión se vacía `mapping` (`header` y `fields` en `[]`, como la purga) de los lotes
 *    **no purgados** del consultorio cuyo encabezado tenga alguna celda que coincida con el DNI normalizado, el email, la
 *    clave de teléfono o los tokens del nombre de la ficha borrada.» (No es un delete: `[ARC-G7]` no cambia.)
 *
 *   [CF6D-SUP2] una ficha con solo la nota del consultorio sale «Se borra» (sin motivos) y se va con su nota; la misma
 *               ficha con `notes` (LEGACY_TEXT) se conserva. La nota de una ficha que se conserva queda.
 *   [CF6D-SUP3] SUP-ERASE-H3 por contenido: DNI (con puntos y como CUIT), email (otra mayúscula, en una celda con dos),
 *               clave de teléfono (otro formato) y nombre (en dos columnas y en una sola) → `mapping` vacío; el encabezado
 *               de OTRA persona (comparte el nombre de pila), un encabezado de verdad, un lote ya purgado y un lote de otro
 *               consultorio con el mismo DNI no se tocan. Solo cambia `mapping` (ni estado, ni versión, ni filas).
 *   [CF6D-SUP4] la purga pone `PatientImportRow.note` en NULL (un lote vencido); un lote vivo conserva la nota.
 *
 * Símbolos reales: `executePatientErasure` (canal service) con la vista previa de `readErasureScope`, y
 * `runPatientImportPurge`. Se mockea solo la red (Auth con GotrueFake, transporte de mail, Storage). Corre en los 3 roles.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/admin", async () => {
  const { storageFake } = await import("@/tests/helpers/storage-fake");
  return { getSupabaseAdminClient: () => storageFake.client() };
});

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { executePatientErasure } from "@/lib/patient-erasure-internal";
import { readErasureScope } from "@/lib/patient-erasure-scope-internal";
import { runPatientImportPurge } from "@/lib/patient-import-purge-internal";
import { VERDICT_LABEL } from "@/components/plataforma/inbox/privacy-erasure-logic";
import { __setEmailTransportForTests, type SendEmailInput, type SendEmailResult } from "@/lib/email";
import { __setAuthAdminForTests } from "@/lib/identity/auth-admin";
import { GotrueFake } from "@/tests/helpers/gotrue-fake";
import { storageFake } from "@/tests/helpers/storage-fake";
import { addLinkedPatient, cleanupErasureFixture, createErasureFixture, type ErasureFixture } from "@/tests/helpers/erasure-fixture";
import { createEphemeralTenant, ownerClient, sweepOrphanTestTenants, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const T_OUT = 180_000;
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const INBOX = "plataforma-cf6dsup@test.local";
const EMPTY_MAPPING = { header: [], fields: [] };

const mail = {
  sent: [] as SendEmailInput[],
  transport: async (i: SendEmailInput): Promise<SendEmailResult> => {
    mail.sent.push(i);
    return { ok: true, transport: "resend", providerId: `re_${mail.sent.length}` };
  },
};

describe.skipIf(!RUN)("CF6d QF-SUP · nota del consultorio y encabezado del import en la supresión y la purga", () => {
  let db: PrismaClient;
  let gotrue: GotrueFake;
  let superId: string;
  const superRef = () => ({ userId: superId, email: null, homeTenantId: null });
  const fixtures: ErasureFixture[] = [];
  const extraTenants: EphemeralTenant[] = [];
  const prevInbox = process.env.PLATFORM_INBOX_EMAIL;

  async function fixture(): Promise<ErasureFixture> {
    const fx = await createErasureFixture(db, { archived: true, request: "CONFIRMED" });
    fixtures.push(fx);
    const now = new Date().toISOString();
    gotrue.users.set(fx.userId, {
      id: fx.userId,
      email: fx.email,
      emailConfirmedAt: now,
      lastSignInAt: now,
      createdAt: now,
      bannedUntil: null,
      password: null,
      fullName: null,
    });
    return fx;
  }

  async function execute(fx: ErasureFixture) {
    return executePatientErasure({
      requestId: fx.requestId!,
      expectedScopeHash: (await readErasureScope(fx.userId, { eraseRecords: true })).scopeHash,
      eraseRecords: true,
      actor: superRef(),
    });
  }

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db).catch(() => 0);
    superId = `cf6dsup-admin-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id: superId, email: `${superId}@test.local`, fullName: "Soporte", isPlatformAdmin: true } });
    process.env.PLATFORM_INBOX_EMAIL = INBOX;
  });

  afterAll(async () => {
    if (prevInbox === undefined) delete process.env.PLATFORM_INBOX_EMAIL;
    else process.env.PLATFORM_INBOX_EMAIL = prevInbox;
    if (!db) return;
    const users = fixtures.map((f) => f.userId);
    await db.$transaction([
      db.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
      db.$executeRaw`DELETE FROM "PlatformAuditEvent" WHERE "targetUserId" = ANY(${users}::text[]) OR "actorId" = ${superId}`,
    ]);
    await db.emailLog.deleteMany({ where: { tenantId: null, entityId: { in: fixtures.map((f) => f.requestId!) } } });
    await cleanupErasureFixture(db, {
      userIds: [...users, superId],
      threadIds: fixtures.map((f) => f.threadId),
      tenants: [...fixtures.flatMap((f) => f.tenants), ...extraTenants],
    });
    await db.$disconnect();
  }, T_OUT);

  beforeEach(() => {
    gotrue = new GotrueFake();
    __setAuthAdminForTests(gotrue);
    mail.sent.length = 0;
    __setEmailTransportForTests(mail.transport);
    storageFake.reset();
  });

  afterEach(() => {
    __setAuthAdminForTests(null);
    __setEmailTransportForTests(null);
  });

  /** Lote del consultorio con el encabezado dado (como lo guarda la subida: `fields` alineado por índice). */
  async function batchWith(
    t: EphemeralTenant,
    header: string[],
    o: { status?: "DRAFT" | "COMMITTED" | "UNDONE"; purgedAt?: Date; committedAt?: Date; note?: string | null; fileName?: string } = {}
  ): Promise<string> {
    const id = `cf6dsup-${uniqueSuffix()}`;
    const status = o.status ?? "COMMITTED";
    const committedAt = status === "DRAFT" ? null : (o.committedAt ?? new Date(Date.now() - HOUR));
    const undoUntil = committedAt ? new Date(committedAt.getTime() + 7 * DAY) : null;
    await db.patientImportBatch.create({
      data: {
        id,
        tenantId: t.tenantId,
        status,
        source: "generic",
        fileKind: "csv",
        fileName: o.fileName ?? "pacientes.csv",
        fileSha256: "0".repeat(64),
        rowCount: 1,
        counts: { byKind: { NEW: 1 } },
        mapping: { header, fields: header.map(() => null) },
        createdById: t.userId,
        createdAt: new Date((committedAt ?? new Date()).getTime() - 10 * 60_000),
        committedAt,
        committedById: committedAt ? t.userId : null,
        undoUntil,
        purgeAfter: undoUntil ?? new Date(Date.now() + 2 * DAY),
        purgedAt: o.purgedAt ?? null,
      },
    });
    await db.patientImportRow.create({
      data: {
        id: `cf6dsup-row-${uniqueSuffix()}`,
        tenantId: t.tenantId,
        batchId: id,
        rowNumber: 2,
        unitKey: "u2",
        source: { firstName: "Otra" },
        data: { row: { firstName: "Otra" } },
        kind: "NEW",
        plannedPatientId: `cf6dsup-p-${uniqueSuffix()}`,
        status: status === "DRAFT" ? "PENDING" : "APPLIED",
        note: o.note === undefined ? "Llamar antes de las 10" : o.note,
      },
    });
    return id;
  }

  const batchState = (id: string) =>
    db.patientImportBatch.findUniqueOrThrow({
      where: { id },
      select: { mapping: true, status: true, version: true, fileName: true, purgedAt: true },
    });

  // ── [CF6D-SUP2] ──────────────────────────────────────────────────────────────────────────────────────────────────────

  it(
    "[CF6D-SUP2] una ficha con solo la nota del consultorio sale «Se borra» y se va con su nota; con `notes` (LEGACY_TEXT) se conserva",
    async () => {
      const fx = await fixture();
      // D: otro consultorio, una ficha vinculada a la cuenta sin nada más que la nota del consultorio.
      const tD = await createEphemeralTenant(db);
      extraTenants.push(tD);
      const sD = `zqd${randomUUID().replace(/-/g, "").slice(0, 5)}`;
      const pD = await addLinkedPatient(db, tD, { userId: fx.userId, sentinel: sD, link: "UNLINKED" });
      await db.patient.update({
        where: { id: pD },
        data: { officeNote: `Solo nota ${sD}`, officeNoteUpdatedAt: new Date(), officeNoteUpdatedByUserId: tD.userId },
      });

      const scope = await readErasureScope(fx.userId, { eraseRecords: true });
      const recD = scope.records.find((r) => r.patientId === pD)!;
      expect(recD).toMatchObject({ verdict: "ERASE", reasons: [] });
      expect(VERDICT_LABEL[recD.verdict]).toBe("Se borra");
      // A también lleva la nota (fixture) y sigue borrable; B (HC) se conserva con su nota.
      expect(scope.records.find((r) => r.patientId === fx.A.patientId)).toMatchObject({ verdict: "ERASE", reasons: [] });

      // Contraste: la misma ficha con `notes` (HC congelada, LEGACY_TEXT) se conserva. La nota del consultorio no es eso.
      await db.$executeRaw`UPDATE "Patient" SET notes = 'Texto viejo' WHERE id = ${pD}`;
      expect((await readErasureScope(fx.userId, { eraseRecords: true })).records.find((r) => r.patientId === pD)).toMatchObject({
        verdict: "RETAIN",
        reasons: ["LEGACY_TEXT"],
      });
      await db.$executeRaw`UPDATE "Patient" SET notes = NULL WHERE id = ${pD}`;

      const r = await execute(fx);
      expect(r).toMatchObject({ ok: true, data: { already: false } });
      expect(await db.patient.count({ where: { id: { in: [pD, fx.A.patientId] } } })).toBe(0);
      const hits = await db.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM "Patient" WHERE "officeNote" ILIKE ${"%" + sD + "%"} OR "officeNote" ILIKE ${"%" + fx.sentinels.A + "%"}`;
      expect(Number(hits[0]!.n)).toBe(0);
      // La que se conserva queda con su nota y su sello (C-SUP5: solo se desvincula).
      expect(await db.patient.findUniqueOrThrow({ where: { id: fx.B.patientId }, select: { officeNote: true, officeNoteUpdatedByUserId: true } })).toEqual({
        officeNote: `Nota del consultorio ${fx.sentinels.B}`,
        officeNoteUpdatedByUserId: fx.B.t.userId,
      });
    },
    T_OUT
  );

  // ── [CF6D-SUP3] ──────────────────────────────────────────────────────────────────────────────────────────────────────

  it(
    "[CF6D-SUP3] SUP-ERASE-H3: se vacía el `mapping` de los lotes no purgados del consultorio cuyo encabezado nombra a la ficha borrada (DNI, email, teléfono, nombre); otra persona, un encabezado real, un purgado y otro consultorio no",
    async () => {
      const fx = await fixture();
      const S = fx.sentinels.A;
      const tA = fx.A.t;
      // Datos de A con forma real (el DNI y el teléfono de la fixture llevan el centinela). Antes de la vista previa.
      const dniA = String(30_000_000 + Math.floor(Math.random() * 9_000_000));
      await db.patient.update({ where: { id: fx.A.patientId }, data: { documentId: dniA, phone: "+5491187654321" } });
      const dotted = `${dniA.slice(0, 2)}.${dniA.slice(2, 5)}.${dniA.slice(5)}`;

      const byDni = await batchWith(tA, ["x", ` ${dotted} `, ""]);
      const byCuit = await batchWith(tA, [`20-${dniA}-7`]);
      const byEmail = await batchWith(tA, ["Ana", `otra@x.com; ${S.toUpperCase()}@TEST.LOCAL`], { status: "UNDONE" });
      const byPhone = await batchWith(tA, ["Femenino", "011 15 8765-4321"]);
      const byNameCols = await batchWith(tA, [`ANA ${S.toUpperCase()}`, `Paz ${S}`, "F"], { status: "DRAFT" });
      const byNameOne = await batchWith(tA, [`Paz, Ana ${S}`, "Femenino"]);
      // No se tocan: otra persona que comparte el nombre de pila, un encabezado de verdad, un lote ya purgado (la purga ya lo
      // vació; acá se fuerza un encabezado para probar el filtro) y un lote de OTRO consultorio con el mismo DNI.
      const other = await batchWith(tA, ["Ana", "Gómez", "30.999.888", "+54 9 11 2222-3333", "otra@test.local"]);
      const realHeader = await batchWith(tA, ["Nombre", "Apellido", "DNI", "Celular", "Email"]);
      const purged = await batchWith(tA, [dotted], { committedAt: new Date(Date.now() - 8 * DAY), purgedAt: new Date() });
      const otherTenant = await batchWith(fx.B.t, [dotted, `Ana ${S}`, `Paz ${S}`]);

      const before = new Map<string, Awaited<ReturnType<typeof batchState>>>();
      const all = [byDni, byCuit, byEmail, byPhone, byNameCols, byNameOne, other, realHeader, purged, otherTenant];
      for (const id of all) before.set(id, await batchState(id));
      const rowsBefore = await db.patientImportRow.findMany({ where: { batchId: { in: all } }, orderBy: { id: "asc" } });

      const r = await execute(fx);
      expect(r).toMatchObject({ ok: true, data: { already: false } });

      for (const id of [byDni, byCuit, byEmail, byPhone, byNameCols, byNameOne]) {
        const b = await batchState(id);
        expect(b.mapping, id).toEqual(EMPTY_MAPPING);
        // [CF6D-ZF1-9] QF-SUP-H1 (decidido en el cierre Z): el lote que matchea pierde también el nombre del archivo
        // (`fileName` NULL, como la purga), en la misma tx.
        expect(b.fileName, id).toBeNull();
        // Solo `mapping` y `fileName`: ni estado, ni versión, ni marca de purga.
        const prev = before.get(id)!;
        expect({ ...b, mapping: null, fileName: null }, id).toEqual({ ...prev, mapping: null, fileName: null });
      }
      for (const id of [other, realHeader, purged, otherTenant]) expect(await batchState(id), id).toEqual(before.get(id));
      // Las filas de esos lotes (de otras personas) no cambian.
      expect(await db.patientImportRow.findMany({ where: { batchId: { in: all } }, orderBy: { id: "asc" } })).toEqual(rowsBefore);
      // Ningún encabezado vivo del consultorio A sigue nombrando a la ficha borrada.
      const left = await db.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM "PatientImportBatch"
         WHERE "tenantId" = ${tA.tenantId} AND "purgedAt" IS NULL
           AND (mapping::text ILIKE ${"%" + S + "%"} OR mapping::text LIKE ${"%" + dotted + "%"})`;
      expect(Number(left[0]!.n)).toBe(0);
    },
    T_OUT
  );

  // ── [CF6D-ZF1-9] ─────────────────────────────────────────────────────────────────────────────────────────────────────

  it(
    "[CF6D-ZF1-9] QF-SUP-H1: el `fileName` que nombra a la ficha borrada (nombre o DNI) queda en NULL en la tx de la supresión; un encabezado real no se toca; otro nombre de archivo, otra persona y otro consultorio tampoco",
    async () => {
      const fx = await fixture();
      const S = fx.sentinels.A;
      const tA = fx.A.t;
      const dniA = String(30_000_000 + Math.floor(Math.random() * 9_000_000));
      await db.patient.update({ where: { id: fx.A.patientId }, data: { documentId: dniA } });
      const dotted = `${dniA.slice(0, 2)}.${dniA.slice(2, 5)}.${dniA.slice(5)}`;
      const real = ["Nombre", "Apellido", "DNI"];
      // Nombre completo en el archivo (con guiones y mayúsculas), y el DNI con puntos.
      const byName = await batchWith(tA, real, { fileName: `pacientes-de-ANA-${S.toUpperCase()}-Paz.xlsx` });
      const byDni = await batchWith(tA, real, { fileName: `ficha ${dotted}.csv`, status: "DRAFT" });
      // No se tocan: un nombre de archivo cualquiera, otra persona que comparte el nombre de pila, y el mismo nombre de
      // archivo en otro consultorio.
      const plain = await batchWith(tA, real, { fileName: "pacientes-2026-11-18.csv" });
      const otherPerson = await batchWith(tA, real, { fileName: "Ana-Gomez.csv" });
      const otherTenant = await batchWith(fx.B.t, real, { fileName: `pacientes-de-ANA-${S.toUpperCase()}-Paz.xlsx` });
      const all = [byName, byDni, plain, otherPerson, otherTenant];
      const before = new Map<string, Awaited<ReturnType<typeof batchState>>>();
      for (const id of all) before.set(id, await batchState(id));

      expect(await execute(fx)).toMatchObject({ ok: true, data: { already: false } });

      for (const id of [byName, byDni]) {
        const b = await batchState(id);
        expect(b.fileName, id).toBeNull();
        // El encabezado no nombra a nadie: el `mapping` queda (un borrador se puede seguir re-mapeando).
        expect(b, id).toEqual({ ...before.get(id)!, fileName: null });
      }
      for (const id of [plain, otherPerson, otherTenant]) expect(await batchState(id), id).toEqual(before.get(id));
    },
    T_OUT
  );

  // ── [CF6D-SUP4] ──────────────────────────────────────────────────────────────────────────────────────────────────────

  it(
    "[CF6D-SUP4] la purga pone `PatientImportRow.note` en NULL; un lote vivo conserva la nota",
    async () => {
      const t = await createEphemeralTenant(db);
      extraTenants.push(t);
      const t2 = await createEphemeralTenant(db);
      extraTenants.push(t2);
      const marker = `nota-purga-${randomUUID()}`;
      const due = await batchWith(t, ["Nombre"], { committedAt: new Date(Date.now() - 7 * DAY - HOUR), note: `${marker} vencida` });
      const live = await batchWith(t2, ["Nombre"], { note: `${marker} viva` });

      const now = new Date();
      expect((await runPatientImportPurge(now)).errors).toBe(0);

      expect(await batchState(due)).toMatchObject({ purgedAt: now, mapping: EMPTY_MAPPING, fileName: null });
      expect(await db.patientImportRow.findMany({ where: { batchId: due }, select: { note: true, source: true, status: true } })).toEqual([
        { note: null, source: null, status: "APPLIED" },
      ]);
      expect((await batchState(live)).purgedAt).toBeNull();
      expect(await db.patientImportRow.findMany({ where: { batchId: live }, select: { note: true } })).toEqual([{ note: `${marker} viva` }]);
    },
    T_OUT
  );
});
