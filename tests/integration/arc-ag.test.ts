/**
 * [ARC-AG1..8] · BC4 «Archivados», agenda: excepciones de horario y bloqueos (C-ARC2, C-ARC4 (c), C-ARC5; D-ARC-10/11,
 * §A-10/11). Suite escrita en W1 por ARC-T para que la implemente ARC-AG en W2 (`lib/practitioner-schedule.ts`,
 * `lib/locations.ts`, `lib/rooms.ts`, `lib/time-blocks.ts`, `lib/archived/{schedule-exception,time-block}.ts`) con los
 * lectores de disponibilidad de ARC-SVC (`lib/availability-loader.ts`) y el núcleo de ARC-K (`lib/archive.ts`).
 *
 * Nacieron `it.fails` en W1 (ARC-T); ARC-AG (W2) los dio vuelta con `archiveException`/`restoreException`
 * (`lib/practitioner-schedule.ts`), `restoreTimeBlock` (`lib/time-blocks.ts`) y las áreas
 * `lib/archived/{schedule-exception,time-block}.ts`. [ARC-AG1]/[ARC-AG3] dependen además de que la disponibilidad
 * (`lib/availability-loader.ts`, de ARC-SVC) excluya las archivadas. Nunca se borran.
 *
 * Firmas que la suite fija (handoff «ARC-T (W1) → ARC-AG / ARC-K»):
 *   - `archiveException(id: string, opts?: ExceptionHoldsOptions): Promise<ActionResult<ArchiveDone & ExceptionHoldsDone> | ExceptionHoldConfirm>`
 *     en `lib/practitioner-schedule.ts` (mismos argumentos, gate y validación de reservas a confirmar que `deleteException`,
 *     que delega hasta ZF1);
 *   - `deleteTimeBlock` / `removeDayLock` estampan `deletedByUserId` en el mismo update que `deletedAt`;
 *   - `restoreArchived({ kind: "scheduleException", id })` y `restoreArchived({ kind: "timeBlock", id })` donde el id del
 *     bloqueo es el de CUALQUIER bloque del grupo y se restaura el grupo entero (§A-11); un bloque sin grupo, solo él.
 *
 *   [ARC-AG1] archivar una excepción CERRADO futura reabre el día: no la listan `listExceptions` ni la disponibilidad, y la
 *             clave viva queda libre (se puede cargar otra ese día).
 *   [ARC-AG2] archivar pasa por la misma validación del delete: sin reservas en pasarela, `cancelPaymentHolds: false` no frena.
 *   [ARC-AG3] restaurar una futura: vuelve a cerrar el día; limpia los dos campos.
 *   [ARC-AG4] restaurar una vencida → «Ya pasó: no hace falta restaurarlo.».
 *   [ARC-AG5] restaurar con otra viva en la misma clave (profesional y de consultorio) → «Ya hay otra excepción ese día: editala.».
 *   [ARC-AG6] permisos: el profesional archiva/restaura las propias, no las de otro; la Secretaria sin «Configuración» no.
 *   [ARC-AG7] bloqueo: quitar estampa `deletedByUserId`; restaurar un grupo futuro lo devuelve entero, sin cancelar turnos.
 *   [ARC-AG9] (ARC-AG, W2) Archivados lista las excepciones: título sin el motivo, la vencida y la que choca bloqueadas
 *             con su copy, el profesional solo ve las suyas; el resumen las cuenta en la misma sentencia.
 *   [ARC-AG10] (ARC-AG, W2) bloqueos: UNA fila por quita (el grupo de 3 días es una), solo con algo futuro; archivar
 *             una sala estampa quién y su bloqueo no revive mientras la sala esté archivada.
 *   [ARC-AG8] bloqueo vencido → «Ya pasó…»; quien no gestiona bloqueos no restaura (otro profesional y Facturación;
 *             la Secretaria sí los gestiona, C-ARC2).
 *
 * Actions reales contra Postgres en los 3 roles. Solo se mockean la sesión y `next/cache` (integration-setup).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { listExceptions, upsertException } from "@/lib/practitioner-schedule";
import { deleteTimeBlock } from "@/lib/time-blocks";
import { loadAvailabilityInputs } from "@/lib/availability-loader";
import { runWithRls } from "@/lib/rls";
import { getArchivedSummary, listArchived, restoreArchived } from "@/lib/archive";
import { archiveRoom } from "@/lib/rooms";
import { BAD_ROOM_ERROR } from "@/lib/bookings-constants";
import { ARCHIVE_COPY, type ArchiveDone } from "@/lib/archive-types";
import type { ActionResult } from "@/lib/validation";
import { asUser } from "@/tests/helpers/actor";
import {
  addPractitioner,
  addRoom,
  addStaff,
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const DAY_MS = 86_400_000;
/** C-ARC5, literales. */
const EXCEPTION_CLASH = "Ya hay otra excepción ese día: editala.";
const EXPIRED = "Ya pasó: no hace falta restaurarlo.";

// ── símbolos de W2 (todavía no existen: la falla es «PENDIENTE», la razón correcta) ────────────────────────────────
type ArchiveException = (id: string, opts?: { cancelPaymentHolds?: boolean }) => Promise<ActionResult<Partial<ArchiveDone>> | { ok: false; needsHoldConfirm: true }>;

async function need<F>(spec: string, name: string): Promise<F> {
  let mod: Record<string, unknown>;
  try {
    mod = (await import(/* @vite-ignore */ spec)) as Record<string, unknown>;
  } catch (e) {
    throw new Error(`PENDIENTE: el módulo ${spec} no existe todavía (${String((e as Error).message).slice(0, 80)})`);
  }
  const f = mod[name];
  if (typeof f !== "function") throw new Error(`PENDIENTE: ${spec} todavía no exporta ${name}`);
  return f as F;
}
const archiveException: ArchiveException = async (...a) =>
  (await need<ArchiveException>("@/lib/practitioner-schedule", "archiveException"))(...a);

/** Día AR como clave (`YYYY-MM-DD`) a `d` días de hoy (UTC alcanza: el mediodía UTC cae el mismo día en AR). */
const dayKey = (d: number) => new Date(Date.now() + d * DAY_MS).toISOString().slice(0, 10);
const dbDate = (k: string) => new Date(`${k}T00:00:00.000Z`);

describe.skipIf(!RUN)("[ARC-AG] excepciones y bloqueos archivados", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let kine: { userId: string; practitionerId: string };
  let secretary: { userId: string };
  let offset = 20;

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    T = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    kine = await addPractitioner(db, T, "PRACTITIONER");
    secretary = await addStaff(db, T, "ASSISTANT");
  });

  afterAll(async () => {
    await T?.cleanup();
    await db?.$disconnect();
  });

  // ── fixtures (owner) ────────────────────────────────────────────────────────────────────────────────────────────

  /** Cada caso usa su propio día futuro (no se pisan las claves vivas entre casos). */
  const freshDay = () => dayKey((offset += 2));
  async function exception(o: { day: string; practitionerId?: string | null; archived?: boolean }) {
    const e = await db.scheduleException.create({
      data: {
        tenantId: T.tenantId,
        practitionerId: o.practitionerId === undefined ? T.practitionerId : o.practitionerId,
        date: dbDate(o.day),
        kind: "CLOSED",
        createdById: T.userId,
        ...(o.archived ? { archivedAt: new Date(), archivedByUserId: T.userId } : {}),
      },
      select: { id: true },
    });
    return e.id;
  }
  async function blockGroup(o: { days: number[]; practitionerId?: string; deleted?: boolean }) {
    const groupId = `arcag-grp-${uniqueSuffix()}`;
    const ids: string[] = [];
    for (const d of o.days) {
      const start = new Date(Date.now() + d * DAY_MS);
      start.setUTCHours(13, 0, 0, 0);
      const b = await db.timeBlock.create({
        data: {
          tenantId: T.tenantId,
          practitionerId: o.practitionerId ?? T.practitionerId,
          startsAt: start,
          endsAt: new Date(start.getTime() + 2 * 3_600_000),
          groupId,
          reason: "Congreso",
          createdById: T.userId,
          ...(o.deleted ? { deletedAt: new Date(), deletedByUserId: T.userId } : {}),
        },
        select: { id: true },
      });
      ids.push(b.id);
    }
    return { groupId, ids };
  }
  const excRow = (id: string) => db.scheduleException.findUniqueOrThrow({ where: { id } });
  async function listedExceptionIds(day: string, practitionerId = T.practitionerId) {
    const r = await listExceptions({ from: day, to: day, practitionerId });
    if (!r.ok) throw new Error(r.error);
    return r.data.map((e) => e.id);
  }
  async function availabilityExceptions(day: string) {
    const av = await runWithRls(T.tenantId, (tx) =>
      loadAvailabilityInputs(tx, { tenantId: T.tenantId, practitionerIds: [T.practitionerId], from: day, to: day })
    );
    return JSON.stringify(av.exceptions);
  }

  // ── excepciones ─────────────────────────────────────────────────────────────────────────────────────────────────

  it("[ARC-AG1] archivar un CERRADO futuro reabre el día: ni la lista ni la disponibilidad lo ven y la clave queda libre", async () => {
    const day = freshDay();
    const id = await exception({ day });
    asUser(T.userId);
    expect(await listedExceptionIds(day)).toContain(id);
    const r = await archiveException(id);
    expect(r).toMatchObject({ ok: true, data: { kind: "scheduleException", id } });
    const row = await excRow(id);
    expect(row.archivedAt).toBeInstanceOf(Date);
    expect(row.archivedByUserId).toBe(T.userId);
    expect(await listedExceptionIds(day)).not.toContain(id);
    expect(await availabilityExceptions(day)).not.toContain(day);
    // La viva quedó libre: cargar otra ese día crea una fila NUEVA (no revive la archivada).
    const again = await upsertException({ practitionerId: T.practitionerId, date: day, kind: "CLOSED" });
    expect(again.ok).toBe(true);
    if (again.ok && "data" in again) expect(again.data.id).not.toBe(id);
    expect((await excRow(id)).archivedAt).toBeInstanceOf(Date);
  });

  it("[ARC-AG2] archivar pasa por la validación de reservas a confirmar: sin reservas, `cancelPaymentHolds: false` no frena", async () => {
    const day = freshDay();
    const id = await exception({ day });
    asUser(T.userId);
    const r = await archiveException(id, { cancelPaymentHolds: false });
    expect(r.ok).toBe(true);
    expect(r).not.toHaveProperty("needsHoldConfirm");
    expect((await excRow(id)).archivedAt).toBeInstanceOf(Date);
    expect(await db.scheduleException.count({ where: { id } })).toBe(1);
  });

  it("[ARC-AG3] restaurar una futura vuelve a cerrar el día y limpia los dos campos", async () => {
    const day = freshDay();
    const id = await exception({ day, archived: true });
    asUser(T.userId);
    expect(await availabilityExceptions(day)).not.toContain(day);
    expect((await restoreArchived({ kind: "scheduleException", id })).ok).toBe(true);
    expect(await excRow(id)).toMatchObject({ archivedAt: null, archivedByUserId: null });
    expect(await listedExceptionIds(day)).toContain(id);
    expect(await availabilityExceptions(day)).toContain(day);
  });

  it("[ARC-AG4] restaurar una vencida → «Ya pasó: no hace falta restaurarlo.»", async () => {
    const id = await exception({ day: dayKey(-3), archived: true });
    asUser(T.userId);
    expect(ARCHIVE_COPY.expired).toBe(EXPIRED);
    expect(await restoreArchived({ kind: "scheduleException", id })).toEqual({ ok: false, error: EXPIRED });
    expect((await excRow(id)).archivedAt).toBeInstanceOf(Date);
  });

  it("[ARC-AG5] restaurar con otra viva en la misma clave → «Ya hay otra excepción ese día: editala.» (profesional y consultorio)", async () => {
    asUser(T.userId);
    expect(ARCHIVE_COPY.conflictScheduleException).toBe(EXCEPTION_CLASH);
    for (const practitionerId of [T.practitionerId, null]) {
      const day = freshDay();
      const archived = await exception({ day, practitionerId, archived: true });
      await exception({ day, practitionerId });
      expect(await restoreArchived({ kind: "scheduleException", id: archived }), String(practitionerId)).toEqual({
        ok: false,
        error: EXCEPTION_CLASH,
      });
      expect((await excRow(archived)).archivedAt).toBeInstanceOf(Date);
    }
  });

  it("[ARC-AG6] el profesional archiva y restaura las propias, no las de otro; la Secretaria sin «Configuración» no", async () => {
    const own = await exception({ day: freshDay(), practitionerId: kine.practitionerId });
    const foreign = await exception({ day: freshDay() });
    asUser(kine.userId);
    expect((await archiveException(own)).ok).toBe(true);
    expect((await restoreArchived({ kind: "scheduleException", id: own })).ok).toBe(true);
    expect((await archiveException(foreign)).ok).toBe(false);
    expect((await excRow(foreign)).archivedAt).toBeNull();

    const archivedForeign = await exception({ day: freshDay(), archived: true });
    expect((await restoreArchived({ kind: "scheduleException", id: archivedForeign })).ok).toBe(false);
    asUser(secretary.userId);
    expect((await archiveException(foreign)).ok).toBe(false);
    expect((await restoreArchived({ kind: "scheduleException", id: archivedForeign })).ok).toBe(false);
    expect((await excRow(archivedForeign)).archivedAt).toBeInstanceOf(Date);
  });

  // ── bloqueos ────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[ARC-AG7] bloqueo: quitar estampa quién; restaurar un grupo futuro lo devuelve entero, sin cancelar turnos", async () => {
    const g = await blockGroup({ days: [30, 31, 32] });
    asUser(T.userId);
    const del = await deleteTimeBlock({ groupId: g.groupId });
    expect(del).toEqual({ ok: true, data: { deleted: 3 } });
    const removed = await db.timeBlock.findMany({ where: { id: { in: g.ids } } });
    expect(removed.every((b) => b.deletedAt && b.deletedByUserId === T.userId)).toBe(true);

    const before = await db.booking.count({ where: { tenantId: T.tenantId, status: "CANCELLED" } });
    expect((await restoreArchived({ kind: "timeBlock", id: g.ids[1]! })).ok).toBe(true);
    const back = await db.timeBlock.findMany({ where: { id: { in: g.ids } } });
    expect(back.map((b) => [b.deletedAt, b.deletedByUserId])).toEqual(g.ids.map(() => [null, null]));
    expect(await db.booking.count({ where: { tenantId: T.tenantId, status: "CANCELLED" } })).toBe(before);
  });

  it("[ARC-AG8] bloqueo vencido → «Ya pasó…»; quien no gestiona bloqueos no restaura", async () => {
    const past = await blockGroup({ days: [-5], deleted: true });
    asUser(T.userId);
    expect(await restoreArchived({ kind: "timeBlock", id: past.ids[0]! })).toEqual({ ok: false, error: EXPIRED });

    const future = await blockGroup({ days: [40], deleted: true });
    // ARC-AG (W2): la Secretaria SÍ gestiona bloqueos (`agenda.manageBlocks`, C-ARC2); «quien no gestiona» los de esta
    // agenda es otro profesional (`manageOwnBlocks`, solo la suya) y Facturación (sin ninguna de las dos).
    const billing = await addStaff(db, T, "BILLING");
    for (const who of [kine.userId, billing.userId]) {
      asUser(who);
      expect((await restoreArchived({ kind: "timeBlock", id: future.ids[0]! })).ok, who).toBe(false);
    }
    expect((await db.timeBlock.findUniqueOrThrow({ where: { id: future.ids[0]! } })).deletedAt).toBeInstanceOf(Date);
    asUser(T.userId);
    expect((await restoreArchived({ kind: "timeBlock", id: future.ids[0]! })).ok).toBe(true);
  });

  // ── la vista (ARC-AG, W2) ─────────────────────────────────────────────────────────────────────────────────────────

  async function listed(kind: "scheduleException" | "timeBlock") {
    const r = await listArchived({ kind });
    if (!r.ok) throw new Error(r.error);
    return r.data.rows;
  }

  it("[ARC-AG9] Archivados lista las excepciones con su estado y por alcance; el resumen las cuenta", async () => {
    const ok = await exception({ day: freshDay(), archived: true });
    const past = await exception({ day: dayKey(-4), archived: true });
    const clashDay = freshDay();
    const clash = await exception({ day: clashDay, archived: true });
    await exception({ day: clashDay });
    const kines = await exception({ day: freshDay(), practitionerId: kine.practitionerId, archived: true });
    await db.scheduleException.update({ where: { id: ok }, data: { reason: "Turno con el dentista" } });

    asUser(T.userId);
    const rows = await listed("scheduleException");
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(ok)).toMatchObject({ canRestore: true, blockedReason: null, archivedByName: expect.any(String) });
    expect(byId.get(ok)!.title).toMatch(/^Día cerrado · \d{2}\/\d{2}\/\d{4}$/);
    expect(JSON.stringify(byId.get(ok))).not.toContain("dentista");
    expect(byId.get(past)).toMatchObject({ canRestore: false, blockedReason: EXPIRED });
    expect(byId.get(clash)).toMatchObject({ canRestore: false, blockedReason: EXCEPTION_CLASH });
    expect(byId.has(kines)).toBe(true);
    const sum = await getArchivedSummary();
    if (!sum.ok) throw new Error(sum.error);
    expect(sum.data.kinds.find((k) => k.kind === "scheduleException")?.count).toBe(rows.length);

    asUser(kine.userId);
    expect((await listed("scheduleException")).map((r) => r.id)).toEqual([kines]);
  });

  it("[ARC-AG10] bloqueos: una fila por quita y solo con algo futuro; la sala archivada estampa quién y no revive", async () => {
    asUser(T.userId);
    const g = await blockGroup({ days: [50, 51, 52] });
    expect((await deleteTimeBlock({ groupId: g.groupId })).ok).toBe(true);
    const gone = await blockGroup({ days: [-9], deleted: true });
    const rows = await listed("timeBlock");
    const mine = rows.filter((r) => g.ids.includes(r.id));
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ canRestore: true, subtitle: expect.any(String) });
    expect(mine[0]!.title).toMatch(/^Bloqueo · \d{2}\/\d{2} al \d{2}\/\d{2}$/);
    expect(JSON.stringify(mine[0])).not.toContain("Congreso");
    expect(rows.some((r) => gone.ids.includes(r.id))).toBe(false);

    // Sala con un bloqueo futuro: archivarla lo quita (con quién) y no se restaura mientras la sala esté archivada.
    const room = await addRoom(db, T);
    const start = new Date(Date.now() + 60 * DAY_MS);
    start.setUTCHours(14, 0, 0, 0);
    const blk = await db.timeBlock.create({
      data: {
        tenantId: T.tenantId,
        practitionerId: null,
        roomId: room.roomId,
        locationId: room.locationId,
        startsAt: start,
        endsAt: new Date(start.getTime() + 3_600_000),
        createdById: T.userId,
      },
      select: { id: true },
    });
    const arch = await archiveRoom({ id: room.roomId });
    expect(arch.ok).toBe(true);
    expect(await db.timeBlock.findUniqueOrThrow({ where: { id: blk.id } })).toMatchObject({ deletedByUserId: T.userId });
    expect(await restoreArchived({ kind: "timeBlock", id: blk.id })).toEqual({ ok: false, error: BAD_ROOM_ERROR });
    expect((await db.timeBlock.findUniqueOrThrow({ where: { id: blk.id } })).deletedAt).toBeInstanceOf(Date);
  });
});
