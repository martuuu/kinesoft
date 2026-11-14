/**
 * [ARC-K11..14] · BC4 W1 (ARC-K) · núcleo de «Archivados» contra Postgres en los 3 roles (`test:integration` =
 * `kinesoft_app` con RLS, `:owner` = BYPASSRLS como prod, `:service`). Diseño: `wip-20/bc-design-arc.md` C-ARC1 (1 tx y
 * 1 sentencia para el resumen y para cada página), C-ARC2 (el dispatcher re-chequea el gate), C-ARC5 (choques → copy,
 * nunca 500) y C-ARC7 (payload del audit solo con ids).
 *
 * Qué es real y qué no: corren el `getActor()` real, las actions de `lib/archive.ts`, los cuerpos de
 * `lib/archive-internal.ts`, `runWithRls`, `auditArchiveInTx`, `archivePageSql` y `mapRestoreConflict` contra errores
 * REALES de la base (23505 de los parciales de M35, 23514 de las CHECK de M34). En W1 las 11 áreas son esqueletos
 * («pendiente»): para medir la lista y el choque se instalan DOS áreas de prueba en el dispatcher (`booking` e `insurer`),
 * escritas como lo pide la interfaz `ArchiveArea` (1 sentencia con `archivePageSql`; restaurar con `restoreStamp`, CAS y
 * `auditArchiveInTx` sin atrapar el choque). Son el contrato que W2 implementa; el núcleo bajo test no se toca.
 * Se mockean la sesión de Supabase y `next/cache` (integration-setup) y el cliente de `@/lib/db` (query-counter).
 */
import { vi, describe, it, expect, beforeAll, afterAll } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { getArchivedSummary, listArchived, restoreArchived } from "@/lib/archive";
import {
  AREAS,
  archivePageSql,
  archiveStamp,
  archivedSummaryFor,
  auditArchiveInTx,
  listArchivedFor,
  mapRestoreConflict,
  restoreArchivedFor,
  restoreStamp,
} from "@/lib/archive-internal";
import { decodeArchiveCursor } from "@/lib/archive-logic";
import { ARCHIVE_COPY, ARCHIVE_KINDS, type ArchiveArea, type ArchiveKind, type ArchivedRow } from "@/lib/archive-types";
import { runWithRls } from "@/lib/rls";
import { getActor, type Actor } from "@/lib/session";
import { measure } from "@/tests/helpers/query-counter";
import { addPractitioner, addStaff, createEphemeralTenant, ownerClient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";

const RUN = process.env.INTEGRATION === "1";
const NOW_SQL = `(now() AT TIME ZONE 'UTC')`;
const ARCHIVED_BOOKINGS = 53;

describe.skipIf(!RUN)("[ARC-K11..14] núcleo de Archivados (C-ARC1/2/5/7)", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let pro: { userId: string; practitionerId: string };
  let billing: { userId: string };
  const original: Partial<Record<ArchiveKind, ArchiveArea>> = {};
  const insurerRestoreCalls: string[] = [];
  const bookingRestoreCalls: string[] = [];

  /** Área de prueba de turnos: 1 sentencia, keyset de `archivePageSql`, el nombre de quien archivó por JOIN. */
  const testBookingArea: ArchiveArea<"booking"> = {
    kind: "booking",
    countSql: (ctx) =>
      Prisma.sql`SELECT count(*) FROM "Booking" b WHERE b."tenantId" = ${ctx.tenantId} AND b."archivedAt" IS NOT NULL`,
    async listInTx(tx, ctx, page) {
      const rows = await tx.$queryRaw<{ id: string; archivedAt: Date; byName: string | null }[]>`
        SELECT b.id, b."archivedAt", u."fullName" AS "byName"
        FROM "Booking" b LEFT JOIN "UserProfile" u ON u.id = b."archivedByUserId"
        WHERE b."tenantId" = ${ctx.tenantId} AND b."archivedAt" IS NOT NULL
        ${archivePageSql({ alias: "b" }, page)}`;
      return rows.map(
        (r): ArchivedRow => ({
          kind: "booking",
          id: r.id,
          title: "Turno",
          subtitle: null,
          archivedAt: r.archivedAt.toISOString(),
          archivedByName: r.byName,
          canRestore: true,
          blockedReason: null,
        })
      );
    },
    async restore(_actor, ref) {
      bookingRestoreCalls.push(ref.id);
      return { ok: true, data: {} };
    },
  };

  /** Área de prueba de obras sociales: restaurar = `restoreStamp` + `active` en el MISMO UPDATE, CAS, audit; el choque NO se atrapa. */
  const testInsurerArea: ArchiveArea<"insurer"> = {
    kind: "insurer",
    countSql: (ctx) =>
      Prisma.sql`SELECT count(*) FROM "Insurer" i WHERE i."tenantId" = ${ctx.tenantId} AND i."archivedAt" IS NOT NULL`,
    listInTx: async () => [],
    async restore(actor, ref) {
      insurerRestoreCalls.push(ref.id);
      return runWithRls(actor.tenantId, async (tx) => {
        const r = await tx.insurer.updateMany({
          where: {
            id: ref.id,
            tenantId: actor.tenantId,
            archivedAt: ref.expectedArchivedAt ? new Date(ref.expectedArchivedAt) : { not: null },
          },
          data: { ...restoreStamp(), active: true },
        });
        if (r.count !== 1) return { ok: false, error: ARCHIVE_COPY.notFound };
        await auditArchiveInTx(tx, { tenantId: actor.tenantId, actorId: actor.userId, kind: "insurer", id: ref.id, action: "restore", payload: { via: "config" } });
        return { ok: true, data: {} };
      });
    },
  };

  async function actorOf(userId: string): Promise<Actor> {
    asUser(userId);
    return getActor();
  }

  async function seedArchivedBookings(n: number): Promise<string[]> {
    const tag = `arck-${uniqueSuffix()}`;
    // Vivos → CANCELLED + ARCHIVE + archivado en el MISMO UPDATE (C-ARC10; el trigger de cierre estampa la hora).
    // Los `archivedAt` se repiten de a 5 (empates): el keyset tiene que desempatar por id sin perder ni repetir filas.
    const ids = Array.from({ length: n }, (_, i) => `${tag}-${String(i).padStart(3, "0")}`);
    await db.$executeRawUnsafe(
      `INSERT INTO "Booking" (id, "tenantId", "patientId", "practitionerId", "serviceId", "scheduledFor", "durationMin", status,
         "idempotencyKey", "updatedAt")
       SELECT x.id, $1, NULL, $2, $3, ${NOW_SQL} + make_interval(days => 5, mins => x.ord::int), 45, 'CONFIRMED'::"BookingStatus",
              x.id || '-${randomUUID()}', ${NOW_SQL}
       FROM unnest($4::text[]) WITH ORDINALITY AS x(id, ord)`,
      T.tenantId,
      T.practitionerId,
      T.serviceId,
      ids
    );
    await db.$executeRawUnsafe(
      `UPDATE "Booking" b SET status = 'CANCELLED', "cancelSource" = 'ARCHIVE', "cancelledByUserId" = $2,
              "archivedAt" = timestamp '2026-11-10 12:00:00' - make_interval(secs => (x.ord / 5)::int), "archivedByUserId" = $2
       FROM unnest($1::text[]) WITH ORDINALITY AS x(id, ord) WHERE b.id = x.id`,
      ids,
      T.userId
    );
    return ids;
  }

  async function insertInsurer(name: string, archived: boolean): Promise<string> {
    const i = await db.insurer.create({
      data: {
        tenantId: T.tenantId,
        name,
        active: !archived,
        ...(archived ? { archivedAt: new Date(), archivedByUserId: T.userId } : {}),
      },
      select: { id: true },
    });
    return i.id;
  }

  beforeAll(async () => {
    db = ownerClient();
    // CLINICA: los 11 tipos existen (plantillas y ejercicios necesitan Consultorio o más).
    T = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    pro = await addPractitioner(db, T, "PRACTITIONER");
    billing = await addStaff(db, T, "BILLING");
    for (const k of ["booking", "insurer"] as const) original[k] = AREAS[k] as ArchiveArea;
    (AREAS as unknown as Record<ArchiveKind, ArchiveArea>).booking = testBookingArea as ArchiveArea;
    (AREAS as unknown as Record<ArchiveKind, ArchiveArea>).insurer = testInsurerArea as ArchiveArea;
    await seedArchivedBookings(ARCHIVED_BOOKINGS);
  });

  afterAll(async () => {
    for (const [k, a] of Object.entries(original)) (AREAS as unknown as Record<string, ArchiveArea>)[k] = a!;
    await T?.cleanup();
    await db?.$disconnect();
  });

  // ── [ARC-K11] resumen: 1 tx, 1 sentencia ──────────────────────────────────────────────────────────────────────────

  describe("[ARC-K11] getArchivedSummary = 1 tx y 1 sentencia (UNION ALL de los tipos permitidos)", () => {
    it("Titular: los 11 tipos en una sentencia, con los contadores del área", async () => {
      const actor = await actorOf(T.userId);
      const { result, m } = await measure(() => archivedSummaryFor(actor));
      expect(m.statements).toBe(1);
      expect(m.transactions).toBe(1);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.data.kinds.map((k) => k.kind)).toEqual([...ARCHIVE_KINDS]);
      const count = Object.fromEntries(result.data.kinds.map((k) => [k.kind, k.count]));
      expect(count.booking).toBe(ARCHIVED_BOOKINGS);
      // Esqueletos de W1: cuentan 0 sin romper la sentencia única.
      expect(count.service).toBe(0);
      expect(result.data.patientsHref).toBe("/pacientes?filter=archived");
    });

    it("la action real suma exactamente 1 tx y 1 sentencia sobre resolver el actor", async () => {
      asUser(T.userId);
      const base = await measure(() => getActor());
      const full = await measure(() => getArchivedSummary());
      expect(full.result.ok).toBe(true);
      expect(full.m.statements - base.m.statements).toBe(1);
      expect(full.m.transactions - base.m.transactions).toBe(1);
    });

    it("Profesional: solo sus tipos (sin obras sociales, condiciones ni equipo)", async () => {
      const actor = await actorOf(pro.userId);
      const { result, m } = await measure(() => archivedSummaryFor(actor));
      expect(m.statements).toBe(1);
      expect(result.ok && result.data.kinds.map((k) => k.kind)).toEqual([
        "booking", "patientFile", "service", "tenantDiagnosis", "planTemplate", "ownExercise", "scheduleException", "timeBlock",
      ]);
    });

    it("Facturación: ningún tipo y 0 sentencias", async () => {
      const actor = await actorOf(billing.userId);
      const { result, m } = await measure(() => archivedSummaryFor(actor));
      expect(m.statements).toBe(0);
      expect(m.transactions).toBe(0);
      expect(result).toEqual({ ok: true, data: { kinds: [], patientsHref: "/pacientes?filter=archived" } });
    });
  });

  // ── [ARC-K12] lista: 1 sentencia por página, keyset estable ────────────────────────────────────────────────────────

  describe("[ARC-K12] listArchived = 1 tx y 1 sentencia por página; 50 por página, archivedAt DESC, id DESC", () => {
    it("53 archivados con empates: 50 + 3, sin perder ni repetir, en orden; los vivos no aparecen", async () => {
      const actor = await actorOf(T.userId);
      const p1 = await measure(() => listArchivedFor(actor, { kind: "booking" }));
      expect(p1.m.statements).toBe(1);
      expect(p1.m.transactions).toBe(1);
      expect(p1.result.ok).toBe(true);
      if (!p1.result.ok) return;
      expect(p1.result.data.rows).toHaveLength(50);
      expect(p1.result.data.nextCursor).not.toBeNull();
      expect(decodeArchiveCursor(p1.result.data.nextCursor!)?.id).toBe(p1.result.data.rows[49].id);

      const p2 = await measure(() => listArchivedFor(actor, { kind: "booking", cursor: p1.result.ok ? p1.result.data.nextCursor : null }));
      expect(p2.m.statements).toBe(1);
      expect(p2.result.ok).toBe(true);
      if (!p2.result.ok) return;
      expect(p2.result.data.rows).toHaveLength(ARCHIVED_BOOKINGS - 50);
      expect(p2.result.data.nextCursor).toBeNull();

      const all = [...p1.result.data.rows, ...p2.result.data.rows];
      expect(new Set(all.map((r) => r.id)).size).toBe(ARCHIVED_BOOKINGS);
      const sorted = [...all].sort((a, b) => (a.archivedAt === b.archivedAt ? (a.id < b.id ? 1 : -1) : a.archivedAt < b.archivedAt ? 1 : -1));
      expect(all.map((r) => r.id)).toEqual(sorted.map((r) => r.id));
      expect(all.every((r) => r.archivedByName?.startsWith("Test "))).toBe(true);
    });

    it("la action real; cursor manipulado → «Datos inválidos» sin tocar la base", async () => {
      asUser(T.userId);
      const ok = await listArchived({ kind: "booking" });
      expect(ok.ok && ok.data.rows.length).toBe(50);
      const actor = await actorOf(T.userId);
      const bad = await measure(() => listArchivedFor(actor, { kind: "booking", cursor: "x' OR 1=1 --" }));
      expect(bad.result).toEqual({ ok: false, error: ARCHIVE_COPY.invalid });
      expect(bad.m.statements).toBe(0);
      expect(await listArchivedFor(actor, { kind: "patient" })).toEqual({ ok: false, error: ARCHIVE_COPY.invalid });
    });

    it("un tipo que el actor no ve → «No tenés permiso» con 0 sentencias", async () => {
      const actor = await actorOf(pro.userId);
      const { result, m } = await measure(() => listArchivedFor(actor, { kind: "insurer" }));
      expect(result).toEqual({ ok: false, error: ARCHIVE_COPY.forbidden });
      expect(m.statements).toBe(0);
    });
  });

  // ── [ARC-K13] el dispatcher re-chequea el gate; choques → copy ────────────────────────────────────────────────────

  describe("[ARC-K13] restoreArchived: gate del tipo antes del área, choques reales → copy de C-ARC5 (nunca 500)", () => {
    it("Facturación y Profesional no llegan al área (ni la consultan)", async () => {
      insurerRestoreCalls.length = 0;
      bookingRestoreCalls.length = 0;
      const archived = await insertInsurer(`OS-${uniqueSuffix()}`, true);
      asUser(billing.userId);
      expect(await restoreArchived({ kind: "booking", id: "cualquiera" })).toEqual({ ok: false, error: ARCHIVE_COPY.forbidden });
      asUser(pro.userId);
      expect(await restoreArchived({ kind: "insurer", id: archived })).toEqual({ ok: false, error: ARCHIVE_COPY.forbidden });
      expect(insurerRestoreCalls).toEqual([]);
      expect(bookingRestoreCalls).toEqual([]);
      expect((await db.insurer.findUniqueOrThrow({ where: { id: archived } })).archivedAt).not.toBeNull();
    });

    it("ref inválido → «Datos inválidos»; un servicio VIVO → «no encontrado» (no 500)", async () => {
      asUser(T.userId);
      expect(await restoreArchived({ kind: "insurer", id: "a b" } as never)).toEqual({ ok: false, error: ARCHIVE_COPY.invalid });
      expect(await restoreArchived({ kind: "patient", id: "x" } as never)).toEqual({ ok: false, error: ARCHIVE_COPY.invalid });
      // INT-W2: ya no hay áreas esqueleto (W2 las implementó todas); restaurar algo que no está archivado no es un 500.
      expect(await restoreArchived({ kind: "service", id: T.serviceId })).toEqual({ ok: false, error: ARCHIVE_COPY.notFound });
    });

    it("Titular restaura una OS: limpia los sellos y la activa en el MISMO UPDATE, con audit", async () => {
      const id = await insertInsurer(`OS-${uniqueSuffix()}`, true);
      const before = await db.insurer.findUniqueOrThrow({ where: { id } });
      asUser(T.userId);
      const r = await restoreArchived({ kind: "insurer", id, expectedArchivedAt: before.archivedAt!.toISOString() });
      expect(r).toEqual({ ok: true, data: {} });
      const after = await db.insurer.findUniqueOrThrow({ where: { id } });
      expect({ archivedAt: after.archivedAt, archivedByUserId: after.archivedByUserId, active: after.active }).toEqual({
        archivedAt: null,
        archivedByUserId: null,
        active: true,
      });
      const ev = await db.auditEvent.findMany({ where: { tenantId: T.tenantId, entityId: id }, select: { action: true, entity: true, actorId: true, payload: true } });
      expect(ev).toEqual([{ action: "insurer.restore", entity: "Insurer", actorId: T.userId, payload: { via: "config" } }]);
    });

    it("choque de nombre con una viva (23505 del parcial de M35) → copy, la fila sigue archivada y sin audit", async () => {
      const name = `OSDE-${uniqueSuffix()}`;
      await insertInsurer(name, false);
      const id = await insertInsurer(name, true);
      asUser(T.userId);
      const r = await restoreArchived({ kind: "insurer", id });
      expect(r).toEqual({ ok: false, error: ARCHIVE_COPY.conflictInsurerName });
      const row = await db.insurer.findUniqueOrThrow({ where: { id } });
      expect(row.archivedAt).not.toBeNull();
      expect(row.active).toBe(false);
      expect(await db.auditEvent.count({ where: { tenantId: T.tenantId, entityId: id } })).toBe(0);
    });

    it("mapRestoreConflict con errores REALES: ORM y SQL crudo, 23505 de Patient (normalizado) e Insurer, 23514 de Booking e Insurer", async () => {
      const capture = async (fn: (tx: Prisma.TransactionClient) => Promise<unknown>): Promise<unknown> => {
        try {
          await runWithRls(T.tenantId, fn);
        } catch (e) {
          return e;
        }
        throw new Error("se esperaba un error de la base");
      };
      // Patient: un vivo y un archivado con el MISMO DNI; restaurar el archivado choca (casi siempre el normalizado, ARC-MIG-H3).
      const dni = `30${String(Date.now()).slice(-6)}`;
      await db.patient.create({ data: { tenantId: T.tenantId, firstName: "P", lastName: "Vivo", documentId: dni } });
      const archivedPatient = await db.patient.create({
        data: { tenantId: T.tenantId, firstName: "P", lastName: "Arch", documentId: dni, archivedAt: new Date() },
      });
      const ePat = await capture((tx) =>
        tx.patient.updateMany({ where: { id: archivedPatient.id, tenantId: T.tenantId }, data: { archivedAt: null } })
      );
      expect(mapRestoreConflict(ePat, "patient")).toBe(ARCHIVE_COPY.conflictPatientDni);

      // Insurer por SQL crudo (P2010 con el 23505 adentro).
      const name = `IOMA-${uniqueSuffix()}`;
      await insertInsurer(name, false);
      const arch = await insertInsurer(name, true);
      const eRaw = await capture((tx) =>
        tx.$executeRaw`UPDATE "Insurer" SET "archivedAt" = NULL, "archivedByUserId" = NULL, active = true WHERE id = ${arch} AND "tenantId" = ${T.tenantId}`
      );
      expect(mapRestoreConflict(eRaw, "insurer")).toBe(ARCHIVE_COPY.conflictInsurerName);

      // 23514: activar una OS archivada sin restaurarla; reactivar un turno archivado.
      const eChk = await capture((tx) => tx.insurer.updateMany({ where: { id: arch, tenantId: T.tenantId }, data: { active: true } }));
      expect(mapRestoreConflict(eChk, "insurer")).toBe(ARCHIVE_COPY.insurerRestoreFirst);
      const [bk] = await db.booking.findMany({ where: { tenantId: T.tenantId, archivedAt: { not: null } }, take: 1, select: { id: true } });
      const eBk = await capture((tx) =>
        tx.booking.updateMany({
          where: { id: bk.id, tenantId: T.tenantId },
          data: { status: "CONFIRMED", cancelSource: null, cancelledAt: null, cancelledByUserId: null },
        })
      );
      expect(mapRestoreConflict(eBk, "booking")).toBe(ARCHIVE_COPY.bookingRestoreFirst);

      // Un error que no es choque no se disfraza.
      expect(mapRestoreConflict(new Error("otra cosa"), "insurer")).toBeNull();
    });
  });

  // ── [ARC-K14] audit con solo ids ─────────────────────────────────────────────────────────────────────────────────

  describe("[ARC-K14] auditArchiveInTx: en la tx de la escritura, payload solo con ids/enums/conteos", () => {
    it("archivar un turno vivo + audit en la misma tx (sellos de archiveStamp)", async () => {
      const [id] = await (async () => {
        const tag = `arck14-${uniqueSuffix()}`;
        await db.$executeRawUnsafe(
          `INSERT INTO "Booking" (id, "tenantId", "patientId", "practitionerId", "serviceId", "scheduledFor", "durationMin", status, "idempotencyKey", "updatedAt")
           VALUES ($1, $2, NULL, $3, $4, ${NOW_SQL} + interval '9 days', 45, 'CONFIRMED', $5, ${NOW_SQL})`,
          tag,
          T.tenantId,
          T.practitionerId,
          T.serviceId,
          randomUUID()
        );
        return [tag];
      })();
      const actor = await actorOf(T.userId);
      await runWithRls(T.tenantId, async (tx) => {
        await tx.booking.update({
          where: { id, tenantId: T.tenantId },
          data: { status: "CANCELLED", cancelSource: "ARCHIVE", cancelledByUserId: actor.userId, ...archiveStamp(actor) },
        });
        await auditArchiveInTx(tx, { tenantId: T.tenantId, actorId: actor.userId, kind: "booking", id, action: "archive", payload: { via: "config", cancelled: true } });
      });
      const row = await db.booking.findUniqueOrThrow({ where: { id } });
      expect(row.status).toBe("CANCELLED");
      expect(row.cancelSource).toBe("ARCHIVE");
      expect(row.archivedByUserId).toBe(T.userId);
      expect(row.archivedAt).not.toBeNull();
      const ev = await db.auditEvent.findFirstOrThrow({ where: { tenantId: T.tenantId, entityId: id } });
      expect({ action: ev.action, entity: ev.entity, actorId: ev.actorId, payload: ev.payload }).toEqual({
        action: "booking.archive",
        entity: "Booking",
        actorId: T.userId,
        payload: { via: "config", cancelled: true },
      });
    });

    it("un payload con PHI tira DENTRO de la tx: el write y el audit se revierten", async () => {
      const id = await insertInsurer(`OS-${uniqueSuffix()}`, false);
      await expect(
        runWithRls(T.tenantId, async (tx) => {
          await tx.insurer.update({ where: { id, tenantId: T.tenantId }, data: { active: false, ...archiveStamp({ userId: T.userId }) } });
          await auditArchiveInTx(tx, {
            tenantId: T.tenantId,
            actorId: T.userId,
            kind: "insurer",
            id,
            action: "archive",
            payload: { name: "OSDE 210" } as never,
          });
        })
      ).rejects.toThrow();
      const row = await db.insurer.findUniqueOrThrow({ where: { id } });
      expect(row.archivedAt).toBeNull();
      expect(row.active).toBe(true);
      expect(await db.auditEvent.count({ where: { tenantId: T.tenantId, entityId: id } })).toBe(0);
    });

    it("sin payload → AuditEvent.payload NULL; ownExercise audita como `exercise.*`", async () => {
      const id = `arck14-ex-${uniqueSuffix()}`;
      await runWithRls(T.tenantId, (tx) =>
        auditArchiveInTx(tx, { tenantId: T.tenantId, actorId: T.userId, kind: "ownExercise", id, action: "restore" })
      );
      const ev = await db.auditEvent.findFirstOrThrow({ where: { tenantId: T.tenantId, entityId: id } });
      expect({ action: ev.action, entity: ev.entity, payload: ev.payload }).toEqual({ action: "exercise.restore", entity: "Exercise", payload: null });
    });
  });

  it("[ARC-K13] restoreArchivedFor también mapea un choque que el área dejó escapar en el canal crudo", async () => {
    // Igual que el de arriba pero sin pasar por la action (cuerpo con el actor ya resuelto).
    const name = `OSEP-${uniqueSuffix()}`;
    await insertInsurer(name, false);
    const id = await insertInsurer(name, true);
    const actor = await actorOf(T.userId);
    expect(await restoreArchivedFor(actor, { kind: "insurer", id })).toEqual({ ok: false, error: ARCHIVE_COPY.conflictInsurerName });
  });
});
