/**
 * [CF5-BLK] Bloquear un horario avisa y anula las reservas online que se están pagando (CF5a, MON-W2; diseño
 * `wip-20/cf5-design-mon.md` §3.2 «Block flows», D-CF5-9 / D-CF5-13 / D-CF5-16).
 *
 * Por qué (F7): `createTimeBlock` no miraba las reservas del turnero en pasarela y `applyDayLock` con «Mantener» las
 * dejaba vivas: el webhook las confirmaba igual y el turno aparecía DENTRO del bloqueo. Decisión de Martin (10-nov):
 * avisar ANTES de confirmar el bloqueo y anular la reserva; el paciente ve «El profesional bloqueó ese horario».
 *
 *   - [CF5-BLK1] `createTimeBlock` sobre una reserva en pasarela con `cancelPaymentHolds: false` → `needsHoldConfirm` sin
 *     escribir nada; con `true` → bloqueo, reserva CANCELLED, cobro `slot_blocked`, preferencia vencida, audit.
 *   - [CF5-BLK2] Pago en curso (AUTHORIZED): el bloqueo se crea, la reserva queda (el guard prohíbe anularla) y su
 *     preferencia se vence.
 *   - [CF5-BLK3] `applyDayLock` con «Mantener» igual anula las reservas en pasarela; el preview marca `paymentHold`.
 *     Con «Cancelar», el link de pago vivo de un turno de la agenda se anula con el turno (`booking_cancelled`).
 *   - [CF5-BLK4] Un bloqueo de SALA no mira reservas (ni avisa ni anula).
 *   - [CF5-BLK5] Sin el flag (bundle viejo durante el deploy) se anula igual, sin aviso previo (D-CF5-13).
 *
 * Símbolo real (las actions de `lib/time-blocks.ts` con `getActor` real y la sesión mockeada) contra Postgres, en los
 * tres roles (`test:integration`, `:owner`, `:service`). Lo único falso es la red de Mercado Pago (`installFakeMp`): la
 * preferencia vive en el fake y se afirma que quedó vencida.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { applyDayLock, createTimeBlock, previewDayLock } from "@/lib/time-blocks";
import { mpCreatePreference } from "@/lib/mp-connect/account-client";
import { HOLDS_COPY } from "@/lib/online-payments-copy";
import {
  FAKE_APP_URL,
  connectFakeAccount,
  fakeMpGetPreference,
  installFakeMp,
  type FakeAccount,
  type InstalledFakeMp,
} from "@/tests/helpers/mp-connect-fake";
import {
  addPatient,
  addRoom,
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";

const RUN = process.env.INTEGRATION === "1";
const MIN = 60_000;
const DAY_MS = 86_400_000;

/** Hora de pared AR de un día lejano (sin depender del TZ del host). */
const at = (day: string, hhmm: string) => `${day}T${hhmm}:00-03:00`;

describe.skipIf(!RUN)("[CF5-BLK] bloqueos frente a reservas que se están pagando", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let acc: FakeAccount;
  let fake: InstalledFakeMp;
  let patientId: string;

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
  });
  afterAll(async () => {
    await db?.$disconnect();
  });
  beforeEach(async () => {
    // Salas: Clínica (PL-2f). El fake primero: `connectFakeAccount` emite los tokens en su store.
    T = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    fake = installFakeMp();
    acc = await connectFakeAccount(db, T, {});
    patientId = await addPatient(db, T);
    asUser(T.userId);
  });
  afterEach(async () => {
    fake?.uninstall();
    await T?.cleanup();
  });

  /** Reserva del turnero (`pub:` + PENDING, creada hace 2') o turno de la agenda (UUID + CONFIRMED). */
  async function booking(o: {
    when: string;
    pub?: boolean;
    paymentStatus?: "UNPAID" | "AUTHORIZED";
    room?: { roomId: string; locationId: string };
  }): Promise<string> {
    const pub = o.pub !== false;
    const b = await db.booking.create({
      data: {
        tenantId: T.tenantId,
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        patientId,
        scheduledFor: new Date(o.when),
        durationMin: 45,
        status: pub ? "PENDING" : "CONFIRMED",
        paymentStatus: o.paymentStatus ?? "UNPAID",
        idempotencyKey: pub ? `pub:${T.tenantId}:${randomUUID()}` : randomUUID(),
        roomId: o.room?.roomId ?? null,
        locationId: o.room?.locationId ?? null,
        createdAt: new Date(Date.now() - 2 * MIN),
      },
      select: { id: true },
    });
    return b.id;
  }

  /** Cobro con su preferencia REAL en el fake (para afirmar que el bloqueo la vence). */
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
        expiresAt: new Date(Date.now() + DAY_MS),
        idempotencyKey: link ? `link:${randomUUID()}` : `turnero:${o.bookingId}`,
        ...(link
          ? { publicToken: randomUUID().replace(/-/g, "").slice(0, 22), concept: "Sesión", createdByUserId: T.userId }
          : {}),
      },
      select: { id: true },
    });
    const pref = await mpCreatePreference(
      { id: acc.accountId, tenantId: T.tenantId, kind: acc.kind, status: "ACTIVE", mpUserId: acc.mpUserId, webhookRef: acc.webhookRef },
      {
        items: [{ title: "Sesión", quantity: 1, unit_price: 5000, currency_id: "ARS" }],
        external_reference: `oc:${c.id}`,
        notification_url: `${FAKE_APP_URL}/api/webhooks/mercadopago/${acc.webhookRef}`,
        expires: true,
        expiration_date_to: new Date(Date.now() + DAY_MS).toISOString(),
      }
    );
    if (!pref.ok) throw new Error(`preferencia del fake: ${pref.error}`);
    await db.onlineCharge.update({
      where: { id: c.id },
      data: { preferenceId: pref.preferenceId, checkoutUrl: pref.initPoint, ...(o.status === "AUTHORIZED" ? { status: "AUTHORIZED" } : {}) },
    });
    return { id: c.id, preferenceId: pref.preferenceId };
  }

  const chargeRow = (id: string) =>
    db.onlineCharge.findUniqueOrThrow({ where: { id }, select: { status: true, cancelReason: true } });
  const bookingStatus = async (id: string) =>
    (await db.booking.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;
  const prefExpired = (preferenceId: string) => fakeMpGetPreference(preferenceId)!.expired;
  const audits = (action: string) => db.auditEvent.findMany({ where: { tenantId: T.tenantId, action }, select: { entityId: true } });
  const liveBlocks = () => db.timeBlock.count({ where: { tenantId: T.tenantId, deletedAt: null } });

  describe("[CF5-BLK1] createTimeBlock sobre una reserva en pasarela", () => {
    it("[CF5-BLK1] con false avisa sin escribir; con true bloquea, anula la reserva y su cobro, vence la preferencia y audita", async () => {
      const DAY = "2031-03-04";
      const hold = await booking({ when: at(DAY, "10:00") });
      const holdCharge = await charge({ bookingId: hold });
      const staff = await booking({ when: at(DAY, "11:00"), pub: false });
      const input = { practitionerId: T.practitionerId, startsAt: at(DAY, "09:00"), endsAt: at(DAY, "12:00") };

      const warn = await createTimeBlock({ ...input, cancelPaymentHolds: false });
      expect(warn).toMatchObject({
        ok: false,
        needsHoldConfirm: true,
        error: HOLDS_COPY.warn(1),
        paymentHolds: { count: 1, inFlight: 0, bookings: [{ id: hold, paymentHold: "cancellable" }] },
      });
      // Nada escrito: ni bloqueo, ni reserva, ni cobro, ni preferencia.
      expect(await liveBlocks()).toBe(0);
      expect(await bookingStatus(hold)).toBe("PENDING");
      expect(await chargeRow(holdCharge.id)).toEqual({ status: "ACTIVE", cancelReason: null });
      expect(prefExpired(holdCharge.preferenceId)).toBe(false);

      const r = await createTimeBlock({ ...input, cancelPaymentHolds: true });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.data.paymentHolds).toEqual({ cancelled: 1, inFlight: 0 });
      // La reserva anulada ya no queda «debajo»; el turno de la agenda sí (lo decide el staff).
      expect(r.data.affected.bookings.map((b) => b.id)).toEqual([staff]);
      expect(await liveBlocks()).toBe(1);
      expect(await bookingStatus(hold)).toBe("CANCELLED");
      expect(await bookingStatus(staff)).toBe("CONFIRMED");
      expect(await chargeRow(holdCharge.id)).toEqual({ status: "CANCELLED", cancelReason: "slot_blocked" });
      expect(prefExpired(holdCharge.preferenceId)).toBe(true);
      expect((await audits("booking.cancel.slotBlocked")).map((a) => a.entityId)).toEqual([hold]);
    });
  });

  describe("[CF5-BLK2] pago en curso", () => {
    it("[CF5-BLK2] AUTHORIZED: avisa; al confirmar crea el bloqueo, la reserva queda y su preferencia se vence", async () => {
      const DAY = "2031-03-05";
      const inFlight = await booking({ when: at(DAY, "10:00"), paymentStatus: "AUTHORIZED" });
      const c = await charge({ bookingId: inFlight, status: "AUTHORIZED" });
      const input = { practitionerId: T.practitionerId, startsAt: at(DAY, "09:00"), endsAt: at(DAY, "12:00") };

      const warn = await createTimeBlock({ ...input, cancelPaymentHolds: false });
      expect(warn).toMatchObject({
        ok: false,
        needsHoldConfirm: true,
        paymentHolds: { count: 1, inFlight: 1, bookings: [{ id: inFlight, paymentHold: "in-flight" }] },
      });
      expect(!warn.ok && warn.error).toBe(HOLDS_COPY.inFlight(1)); // CF5 INT: con solo pagos en curso no dice «se van a anular»
      expect(await liveBlocks()).toBe(0);

      const r = await createTimeBlock({ ...input, cancelPaymentHolds: true });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.data.paymentHolds).toEqual({ cancelled: 0, inFlight: 1 });
      expect(r.data.affected.bookings.map((b) => b.id)).toEqual([inFlight]);
      expect(await liveBlocks()).toBe(1);
      expect(await bookingStatus(inFlight)).toBe("PENDING");
      expect(await chargeRow(c.id)).toEqual({ status: "AUTHORIZED", cancelReason: null });
      expect(prefExpired(c.preferenceId)).toBe(true);
      expect(await audits("booking.cancel.slotBlocked")).toEqual([]);
    });
  });

  describe("[CF5-BLK3] candado del día", () => {
    it("[CF5-BLK3] preview marca paymentHold; MANTENER igual anula la reserva en pasarela y deja el turno de la agenda", async () => {
      const DAY = "2031-03-06";
      const hold = await booking({ when: at(DAY, "10:00") });
      const holdCharge = await charge({ bookingId: hold });
      const inFlight = await booking({ when: at(DAY, "12:00"), paymentStatus: "AUTHORIZED" });
      const inFlightCharge = await charge({ bookingId: inFlight, status: "AUTHORIZED" });
      const staff = await booking({ when: at(DAY, "11:00"), pub: false });

      const p = await previewDayLock({ dayKey: DAY, practitionerIds: [T.practitionerId], allDay: true });
      if (!p.ok) throw new Error(p.error);
      expect(p.data.affected.map((a) => [a.id, a.paymentHold])).toEqual([
        [hold, "cancellable"],
        [staff, null],
        [inFlight, "in-flight"],
      ]);

      const r = await applyDayLock({
        dayKey: DAY,
        practitionerIds: [T.practitionerId],
        allDay: true,
        bookingsDecision: "keep",
        expectedAffectedIds: p.data.affected.map((a) => a.id),
      });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.data.paymentHolds).toEqual({ cancelled: 1, inFlight: 1 });
      expect(r.data.cancelled.map((c) => c.id)).toEqual([hold]);
      expect(r.data.kept.map((k) => k.id)).toEqual([staff, inFlight]);
      expect(await bookingStatus(hold)).toBe("CANCELLED");
      expect(await bookingStatus(staff)).toBe("CONFIRMED");
      expect(await bookingStatus(inFlight)).toBe("PENDING");
      expect(await chargeRow(holdCharge.id)).toEqual({ status: "CANCELLED", cancelReason: "slot_blocked" });
      expect(await chargeRow(inFlightCharge.id)).toEqual({ status: "AUTHORIZED", cancelReason: null });
      expect(prefExpired(holdCharge.preferenceId)).toBe(true);
      expect(prefExpired(inFlightCharge.preferenceId)).toBe(true);
      expect((await audits("booking.cancel.slotBlocked")).map((a) => a.entityId)).toEqual([hold]);
      expect(await audits("booking.cancel.dayLock")).toEqual([]);
    });

    it("[CF5-BLK3] CANCELAR: la reserva con su motivo, el turno de la agenda con el suyo y su link de pago vivo anulado", async () => {
      const DAY = "2031-03-07";
      const hold = await booking({ when: at(DAY, "10:00") });
      const holdCharge = await charge({ bookingId: hold });
      const staff = await booking({ when: at(DAY, "11:00"), pub: false });
      const staffLink = await charge({ bookingId: staff, origin: "LINK" });

      const p = await previewDayLock({ dayKey: DAY, practitionerIds: null, allDay: true });
      if (!p.ok) throw new Error(p.error);
      const r = await applyDayLock({
        dayKey: DAY,
        practitionerIds: null,
        allDay: true,
        bookingsDecision: "cancel",
        expectedAffectedIds: p.data.affected.map((a) => a.id),
      });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.data.paymentHolds).toEqual({ cancelled: 1, inFlight: 0 });
      expect(r.data.cancelled.map((c) => c.id).sort()).toEqual([hold, staff].sort());
      expect(r.data.kept).toEqual([]);
      expect(await chargeRow(holdCharge.id)).toEqual({ status: "CANCELLED", cancelReason: "slot_blocked" });
      expect(await chargeRow(staffLink.id)).toEqual({ status: "CANCELLED", cancelReason: "booking_cancelled" });
      expect(prefExpired(holdCharge.preferenceId)).toBe(true);
      expect(prefExpired(staffLink.preferenceId)).toBe(true);
      expect((await audits("booking.cancel.slotBlocked")).map((a) => a.entityId)).toEqual([hold]);
      expect((await audits("booking.cancel.dayLock")).map((a) => a.entityId)).toEqual([staff]);
    });
  });

  describe("[CF5-BLK4] bloqueo de sala", () => {
    it("[CF5-BLK4] ni createTimeBlock ni el candado de sala miran las reservas en pasarela", async () => {
      const DAY = "2031-03-10";
      const room = await addRoom(db, T);
      const hold = await booking({ when: at(DAY, "10:00"), room });
      const holdCharge = await charge({ bookingId: hold });

      const r = await createTimeBlock({
        roomId: room.roomId,
        startsAt: at(DAY, "09:00"),
        endsAt: at(DAY, "12:00"),
        cancelPaymentHolds: false,
      });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.data.paymentHolds).toEqual({ cancelled: 0, inFlight: 0 });
      expect(r.data.affected.bookings.map((b) => b.id)).toEqual([hold]);

      const p = await previewDayLock({ dayKey: DAY, practitionerIds: null, roomId: room.roomId, allDay: true });
      if (!p.ok) throw new Error(p.error);
      expect(p.data.affected.map((a) => [a.id, a.paymentHold])).toEqual([[hold, null]]);
      const d = await applyDayLock({
        dayKey: DAY,
        practitionerIds: null,
        roomId: room.roomId,
        allDay: true,
        bookingsDecision: "keep",
        expectedAffectedIds: [hold],
      });
      expect(d.ok && d.data.paymentHolds).toEqual({ cancelled: 0, inFlight: 0 });

      expect(await bookingStatus(hold)).toBe("PENDING");
      expect(await chargeRow(holdCharge.id)).toEqual({ status: "ACTIVE", cancelReason: null });
      expect(prefExpired(holdCharge.preferenceId)).toBe(false);
      expect(await audits("booking.cancel.slotBlocked")).toEqual([]);
    });
  });

  describe("[CF5-BLK5] sin el flag (D-CF5-13)", () => {
    it("[CF5-BLK5] un bundle viejo (sin cancelPaymentHolds) anula igual, sin aviso previo", async () => {
      const DAY = "2031-03-11";
      const hold = await booking({ when: at(DAY, "10:00") });
      const holdCharge = await charge({ bookingId: hold });

      const r = await createTimeBlock({ practitionerId: null, startsAt: at(DAY, "09:00"), endsAt: at(DAY, "12:00") });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.data.paymentHolds).toEqual({ cancelled: 1, inFlight: 0 });
      expect(r.data.affected.count).toBe(0);
      expect(await bookingStatus(hold)).toBe("CANCELLED");
      expect(await chargeRow(holdCharge.id)).toEqual({ status: "CANCELLED", cancelReason: "slot_blocked" });
      expect(prefExpired(holdCharge.preferenceId)).toBe(true);
    });
  });
});
