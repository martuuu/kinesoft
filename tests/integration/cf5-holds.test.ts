/**
 * [CF5-HOLD] Reservas en pasarela frente a bloqueos (CF5a, MON-W1; diseño `wip-20/cf5-design-mon.md` §3.2, §6).
 *
 *   - [CF5-HOLD1] `cancelBookingsInTx(..., { liveCharges })`: anula en UNA sentencia los cobros ACTIVE (TURNERO y LINK)
 *     de los turnos que efectivamente canceló y devuelve sus ids. Un cobro AUTHORIZED (pago en curso) no se toca (el
 *     guard de M18 no permite AUTHORIZED→CANCELLED y el turno igual se saltea como `has-payment`). Sin el flag, la
 *     salida y los efectos son los de siempre (D-CF5-16: Planes sigue dependiendo del cron, que además vence la
 *     preferencia). Antes de CF5 un bloqueo cancelaba la reserva y dejaba el cobro ACTIVE: el paciente podía pagar un
 *     turno ya cancelado (F7).
 *
 *   - [CF5-HOLD3] `slotBlockedInTx`: bloqueo del profesional o de todos cuenta, uno de SALA no, uno de sede solo en esa
 *     sede (la principal resuelve el null de la base); CERRADO propio o de todo el consultorio; CERRADO del consultorio
 *     con CUSTOM_HOURS propio que cubre → libre; 23:30 AR; ≤ 2 sentencias. Y las otras dos piezas de
 *     `lib/slot-holds-internal.ts`: `holdChargeIdsInTx` (TURNERO ACTIVE|AUTHORIZED) y `lockCapacityScopeInTx` (las
 *     mismas claves de cupo que el alta).
 *
 * Símbolo real contra Postgres (`runWithRls`, la tx de prod), con los tres roles (`kinesoft_app`, owner y service).
 * `@/lib/db` solo se instrumenta con `installQueryCounter` (un listener de `query`) para contar sentencias.
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { runWithRls } from "@/lib/rls";
import { cancelBookingsInTx } from "@/lib/bookings-cancel-internal";
import { holdChargeIdsInTx, lockCapacityScopeInTx, slotBlockedInTx } from "@/lib/slot-holds-internal";
import { capacityLockKey } from "@/lib/booking-cap-lock";
import { measure } from "@/tests/helpers/query-counter";
import { connectFakeAccount, type FakeAccount } from "@/tests/helpers/mp-connect-fake";
import {
  addPatient,
  addPractitioner,
  addRoom,
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const MIN = 60_000;
const DAY = 86_400_000;

/** 2031: nada depende del reloj salvo el `createdAt` de las reservas (corrido desde ahora). */
const AT = (iso: string) => new Date(iso);

describe.skipIf(!RUN)("[CF5-HOLD] reservas en pasarela frente a bloqueos", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let acc: FakeAccount;
  let patientId: string;

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
  });
  afterAll(async () => {
    await db?.$disconnect();
  });
  beforeEach(async () => {
    T = await createEphemeralTenant(db);
    acc = await connectFakeAccount(db, T, {});
    patientId = await addPatient(db, T);
  });
  afterEach(async () => {
    await T?.cleanup();
  });

  /** Turno con la forma que deja el turnero (`pub:` + PENDING) o la agenda (UUID + CONFIRMED). */
  async function booking(o: {
    at: Date;
    pub?: boolean;
    status?: "PENDING" | "CONFIRMED";
    paymentStatus?: "UNPAID" | "AUTHORIZED" | "PAID";
    locationId?: string | null;
  }): Promise<string> {
    const b = await db.booking.create({
      data: {
        tenantId: T.tenantId,
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        patientId,
        scheduledFor: o.at,
        durationMin: 45,
        status: o.status ?? (o.pub === false ? "CONFIRMED" : "PENDING"),
        paymentStatus: o.paymentStatus ?? "UNPAID",
        idempotencyKey: o.pub === false ? randomUUID() : `pub:${T.tenantId}:${randomUUID()}`,
        locationId: o.locationId ?? null,
        createdAt: new Date(Date.now() - 2 * MIN),
      },
      select: { id: true },
    });
    return b.id;
  }

  async function charge(o: { bookingId: string; origin?: "TURNERO" | "LINK"; status?: "ACTIVE" | "AUTHORIZED" }) {
    const link = o.origin === "LINK";
    const c = await db.onlineCharge.create({
      data: {
        tenantId: T.tenantId,
        origin: link ? "LINK" : "TURNERO",
        kind: "FULL",
        mpAccountId: acc.accountId,
        practitionerId: T.practitionerId,
        patientId,
        bookingId: o.bookingId,
        amountCents: 5_000_00,
        copagoBasisCents: 5_000_00,
        expiresAt: new Date(Date.now() + DAY),
        idempotencyKey: link ? `link:${randomUUID()}` : `turnero:${o.bookingId}`,
        ...(link
          ? { publicToken: randomUUID().replace(/-/g, "").slice(0, 22), concept: "Sesión", createdByUserId: T.userId }
          : {}),
      },
      select: { id: true },
    });
    if (o.status === "AUTHORIZED") await db.onlineCharge.update({ where: { id: c.id }, data: { status: "AUTHORIZED" } });
    return c.id;
  }

  const chargeRow = (id: string) =>
    db.onlineCharge.findUniqueOrThrow({
      where: { id },
      select: { status: true, cancelReason: true, cancelledAt: true, cancelledByUserId: true },
    });

  describe("[CF5-HOLD1] cancelBookingsInTx con liveCharges", () => {
    it("[CF5-HOLD1] anula los ACTIVE (TURNERO y LINK) de los cancelados y devuelve sus ids; AUTHORIZED y ajenos quedan", async () => {
      const hold = await booking({ at: AT("2031-03-03T13:00:00.000Z") });
      const holdCharge = await charge({ bookingId: hold });
      // Link de pago vivo sobre un turno de la agenda que también cae bajo el bloqueo.
      const staff = await booking({ at: AT("2031-03-03T14:00:00.000Z"), pub: false });
      const staffLink = await charge({ bookingId: staff, origin: "LINK" });
      // Pago en curso: el turno queda AUTHORIZED (mark-authorized) → `has-payment`, y el cobro no se toca.
      const inFlight = await booking({ at: AT("2031-03-03T15:00:00.000Z"), paymentStatus: "AUTHORIZED" });
      const inFlightCharge = await charge({ bookingId: inFlight, status: "AUTHORIZED" });
      // Turno que NO está en el lote: su cobro sigue vivo.
      const other = await booking({ at: AT("2031-03-04T13:00:00.000Z") });
      const otherCharge = await charge({ bookingId: other });

      const res = await runWithRls(T.tenantId, (tx) =>
        cancelBookingsInTx(tx, {
          tenantId: T.tenantId,
          bookingIds: [hold, staff, inFlight],
          reason: "Bloqueo",
          actorId: T.userId,
          cancelSource: "BLOCK",
          auditAction: "booking.cancel.slotBlocked",
          liveCharges: { cancelReason: "slot_blocked" },
        })
      );

      expect(res.cancelled.map((c) => c.id).sort()).toEqual([hold, staff].sort());
      expect(res.skipped).toEqual([{ id: inFlight, reason: "has-payment" }]);
      expect(res.cancelledChargeIds).toEqual([holdCharge, staffLink].sort());

      for (const id of [holdCharge, staffLink]) {
        const c = await chargeRow(id);
        expect(c.status).toBe("CANCELLED");
        expect(c.cancelReason).toBe("slot_blocked");
        expect(c.cancelledAt).not.toBeNull();
        expect(c.cancelledByUserId).toBe(T.userId);
      }
      expect((await chargeRow(inFlightCharge)).status).toBe("AUTHORIZED");
      expect((await chargeRow(otherCharge)).status).toBe("ACTIVE");
      expect((await db.booking.findUniqueOrThrow({ where: { id: inFlight } })).status).toBe("PENDING");
      expect(
        await db.auditEvent.count({ where: { tenantId: T.tenantId, action: "booking.cancel.slotBlocked" } })
      ).toBe(2);
    });

    it("[CF5-HOLD1] sin liveCharges: la salida y los cobros quedan como antes de CF5", async () => {
      const hold = await booking({ at: AT("2031-03-03T13:00:00.000Z") });
      const holdCharge = await charge({ bookingId: hold });

      const res = await runWithRls(T.tenantId, (tx) =>
        cancelBookingsInTx(tx, { tenantId: T.tenantId, bookingIds: [hold], reason: "Plan", actorId: null, cancelSource: "PLAN" })
      );

      expect(Object.keys(res).sort()).toEqual(["cancelled", "skipped"]);
      expect(res.cancelled.map((c) => c.id)).toEqual([hold]);
      expect((await chargeRow(holdCharge)).status).toBe("ACTIVE");
    });

    it("[CF5-HOLD1] con liveCharges y nada que cancelar: lista vacía, sin tocar cobros", async () => {
      const inFlight = await booking({ at: AT("2031-03-03T15:00:00.000Z"), paymentStatus: "AUTHORIZED" });
      const inFlightCharge = await charge({ bookingId: inFlight, status: "AUTHORIZED" });
      const res = await runWithRls(T.tenantId, (tx) =>
        cancelBookingsInTx(tx, {
          tenantId: T.tenantId,
          bookingIds: [inFlight],
          reason: "Bloqueo",
          actorId: null,
          cancelSource: "BLOCK",
          liveCharges: { cancelReason: "slot_blocked" },
        })
      );
      expect(res.cancelled).toEqual([]);
      expect(res.cancelledChargeIds).toEqual([]);
      expect((await chargeRow(inFlightCharge)).status).toBe("AUTHORIZED");
    });
  });
  describe("[CF5-HOLD3] slotBlockedInTx, holdChargeIdsInTx y lockCapacityScopeInTx", () => {
    // Lunes 03-03-2031 10:00 AR = 13:00Z, 45 min.
    const START = AT("2031-03-03T13:00:00.000Z");
    const END = AT("2031-03-03T13:45:00.000Z");
    let primaryId: string;
    let otherLocId: string;

    beforeEach(async () => {
      primaryId = (await db.location.create({ data: { tenantId: T.tenantId, name: "Principal", isPrimary: true } })).id;
      otherLocId = (await db.location.create({ data: { tenantId: T.tenantId, name: "Norte" } })).id;
    });

    const blocked = (o: { locationId?: string | null; start?: Date; end?: Date; practitionerId?: string } = {}) =>
      runWithRls(T.tenantId, (tx) =>
        slotBlockedInTx(tx, {
          tenantId: T.tenantId,
          practitionerId: o.practitionerId ?? T.practitionerId,
          locationId: o.locationId === undefined ? null : o.locationId,
          start: o.start ?? START,
          end: o.end ?? END,
        })
      );
    const addBlock = (o: { practitionerId?: string | null; locationId?: string | null; roomId?: string; startsAt?: Date; endsAt?: Date }) =>
      db.timeBlock.create({
        data: {
          tenantId: T.tenantId,
          practitionerId: o.practitionerId === undefined ? T.practitionerId : o.practitionerId,
          locationId: o.locationId ?? null,
          roomId: o.roomId ?? null,
          startsAt: o.startsAt ?? START,
          endsAt: o.endsAt ?? END,
          createdById: T.userId,
        },
      });
    const addException = (o: {
      practitionerId?: string | null;
      date?: string;
      kind: "CLOSED" | "CUSTOM_HOURS";
      ranges?: { startMin: number; endMin: number; locationId?: string | null }[];
    }) =>
      db.scheduleException.create({
        data: {
          tenantId: T.tenantId,
          practitionerId: o.practitionerId === undefined ? T.practitionerId : o.practitionerId,
          date: new Date(`${o.date ?? "2031-03-03"}T00:00:00.000Z`),
          kind: o.kind,
          ...(o.ranges ? { ranges: o.ranges } : {}),
          createdById: T.userId,
        },
      });

    it("[CF5-HOLD3] sin nada → libre, en 2 sentencias", async () => {
      const { result, m } = await measure(() => blocked());
      expect(result).toEqual({ blocked: false, reason: null });
      // Exactas: bloqueos + (excepciones con la sede principal en la misma fila).
      expect(m.statements).toBe(2);
    });

    it("[CF5-HOLD3] bloqueo del profesional o de todos cuenta; el de otro profesional o uno borrado no", async () => {
      const other = await addPractitioner(db, T);
      await addBlock({ practitionerId: other.practitionerId });
      const deleted = await addBlock({});
      await db.timeBlock.update({ where: { id: deleted.id }, data: { deletedAt: new Date() } });
      expect((await blocked()).blocked).toBe(false);

      const all = await addBlock({ practitionerId: null });
      const { result, m } = await measure(() => blocked());
      expect(result).toEqual({ blocked: true, reason: "time-block" });
      expect(m.statements).toBeLessThanOrEqual(2);
      await db.timeBlock.delete({ where: { id: all.id } });

      await addBlock({ startsAt: AT("2031-03-03T13:30:00.000Z"), endsAt: AT("2031-03-03T15:00:00.000Z") });
      expect((await blocked()).reason).toBe("time-block");
    });

    it("[CF5-HOLD3] un bloqueo de SALA no bloquea al profesional (D-CF5-9)", async () => {
      const { roomId, locationId } = await addRoom(db, T, { locationId: primaryId });
      await addBlock({ practitionerId: null, roomId, locationId });
      expect(await blocked({ locationId: primaryId })).toEqual({ blocked: false, reason: null });
    });

    it("[CF5-HOLD3] bloqueo de una sede: cuenta en esa sede; el turno en la principal (null) no lo toma uno de otra sede", async () => {
      await addBlock({ locationId: otherLocId });
      expect((await blocked({ locationId: otherLocId })).reason).toBe("time-block");
      expect((await blocked({ locationId: primaryId })).blocked).toBe(false);
      // locationId null en la base = la principal (como el loader): un bloqueo de «Norte» no la tapa.
      expect((await blocked({ locationId: null })).blocked).toBe(false);
      await addBlock({ locationId: primaryId });
      expect((await blocked({ locationId: null })).reason).toBe("time-block");
    });

    it("[CF5-HOLD3] CERRADO del profesional o de todo el consultorio → closed; el de otro profesional no", async () => {
      const other = await addPractitioner(db, T);
      await addException({ kind: "CLOSED", practitionerId: other.practitionerId });
      expect((await blocked()).blocked).toBe(false);
      const own = await addException({ kind: "CLOSED" });
      expect(await blocked()).toEqual({ blocked: true, reason: "closed" });
      await db.scheduleException.delete({ where: { id: own.id } });
      await addException({ kind: "CLOSED", practitionerId: null });
      const { result, m } = await measure(() => blocked());
      expect(result).toEqual({ blocked: true, reason: "closed" });
      expect(m.statements).toBeLessThanOrEqual(2);
    });

    it("[CF5-HOLD3] CERRADO del consultorio + CUSTOM_HOURS propio que cubre el turno → libre; si no cubre → custom-hours", async () => {
      await addException({ kind: "CLOSED", practitionerId: null });
      // Franja sin sede en el JSON = la principal (como el loader).
      const own = await addException({ kind: "CUSTOM_HOURS", ranges: [{ startMin: 9 * 60, endMin: 12 * 60 }] });
      expect(await blocked({ locationId: primaryId })).toEqual({ blocked: false, reason: null });
      expect(await blocked({ locationId: null })).toEqual({ blocked: false, reason: null });
      // En otra sede no cubre.
      expect((await blocked({ locationId: otherLocId })).reason).toBe("custom-hours");
      await db.scheduleException.update({ where: { id: own.id }, data: { ranges: [{ startMin: 14 * 60, endMin: 18 * 60 }] } });
      expect(await blocked({ locationId: primaryId })).toEqual({ blocked: true, reason: "custom-hours" });
    });

    it("[CF5-HOLD3] 23:30 AR (02:30Z del día siguiente): cuenta la excepción del día AR, no la del día UTC", async () => {
      const start = AT("2031-03-04T02:30:00.000Z");
      const end = AT("2031-03-04T03:00:00.000Z");
      const tue = await addException({ kind: "CLOSED", date: "2031-03-04" });
      expect((await blocked({ start, end })).blocked).toBe(false);
      await db.scheduleException.delete({ where: { id: tue.id } });
      await addException({ kind: "CLOSED", date: "2031-03-03" });
      const { result, m } = await measure(() => blocked({ start, end }));
      expect(result).toEqual({ blocked: true, reason: "closed" });
      expect(m.statements).toBeLessThanOrEqual(2);
    });

    it("[CF5-HOLD3] holdChargeIdsInTx: solo cobros del TURNERO ACTIVE o AUTHORIZED de esas reservas", async () => {
      const a = await booking({ at: AT("2031-03-03T13:00:00.000Z") });
      const aCharge = await charge({ bookingId: a });
      const b = await booking({ at: AT("2031-03-03T14:00:00.000Z"), paymentStatus: "AUTHORIZED" });
      const bCharge = await charge({ bookingId: b, status: "AUTHORIZED" });
      const staff = await booking({ at: AT("2031-03-03T15:00:00.000Z"), pub: false });
      await charge({ bookingId: staff, origin: "LINK" });
      const outside = await booking({ at: AT("2031-03-04T13:00:00.000Z") });
      await charge({ bookingId: outside });

      const { result, m } = await measure(() =>
        runWithRls(T.tenantId, (tx) => holdChargeIdsInTx(tx, { tenantId: T.tenantId, bookingIds: [a, b, staff] }))
      );
      expect(result).toEqual([aCharge, bCharge].sort());
      expect(m.statements).toBe(1);
      // Otro tenant con los mismos ids: nada (tenantId a mano; en prod la conexión tiene BYPASSRLS).
      const U = await createEphemeralTenant(db);
      try {
        expect(await runWithRls(U.tenantId, (tx) => holdChargeIdsInTx(tx, { tenantId: U.tenantId, bookingIds: [a, b] }))).toEqual([]);
      } finally {
        await U.cleanup();
      }
      expect(await runWithRls(T.tenantId, (tx) => holdChargeIdsInTx(tx, { tenantId: T.tenantId, bookingIds: [] }))).toEqual([]);
    });

    it("[CF5-HOLD3] lockCapacityScopeInTx toma las claves de cupo (profesional, servicio, día) que toma el alta", async () => {
      const key = capacityLockKey({ tenantId: T.tenantId, practitionerId: T.practitionerId, serviceId: T.serviceId, dayKey: "2031-03-03" });
      const probe = ownerClient();
      try {
        const tryLock = async () =>
          (await probe.$queryRaw<{ ok: boolean }[]>`SELECT pg_try_advisory_lock(hashtextextended(${key}, 0)) AS ok`)[0].ok;
        const unlock = () => probe.$queryRaw`SELECT pg_advisory_unlock(hashtextextended(${key}, 0))`;
        let heldInside: boolean | null = null;
        await runWithRls(T.tenantId, async (tx) => {
          await lockCapacityScopeInTx(tx, { tenantId: T.tenantId, practitionerIds: [T.practitionerId], dayKeys: ["2031-03-03"] });
          heldInside = !(await tryLock());
        });
        expect(heldInside).toBe(true);
        // Fuera de la tx (xact lock liberado al COMMIT) la clave está libre.
        expect(await tryLock()).toBe(true);
        await unlock();
      } finally {
        await probe.$disconnect();
      }
    });
  });
});
