/**
 * [CF5-EXC] Días cerrados y horarios especiales frente a reservas en pasarela (CF5a, MON-W2; diseño
 * `wip-20/cf5-design-mon.md` §3.2 «Block flows», §4 fila `upsertException`, §6 EXC; D-CF5-9, D-CF5-11, D-CF5-13).
 *
 * Por qué (F7/F8 de la auditoría del 10-nov): cerrar un día o cargarle un horario especial no miraba las reservas del
 * turnero que el paciente estaba pagando, y `upsertException` no tomaba ningún lock de cupo: la reserva seguía
 * reteniendo el horario y el webhook de Mercado Pago la confirmaba DENTRO del día cerrado. Ahora:
 *
 *   - [CF5-EXC1] CERRADO sobre una reserva en pasarela: con `cancelPaymentHolds: false` vuelve `needsHoldConfirm` sin
 *     escribir nada; con `true` guarda, anula la reserva y su cobro (`slot_blocked`, audit `booking.cancel.slotBlocked`)
 *     y vence la preferencia en Mercado Pago. Una con el pago en curso (AUTHORIZED) no se anula: se avisa y se vence la
 *     preferencia. `undefined` (un bundle viejo durante el deploy, D-CF5-13) anula igual.
 *   - [CF5-EXC2] HORARIO ESPECIAL que cubre la reserva la deja; uno que no la cubre la anula.
 *   - [CF5-EXC3] Excepción de TODO el consultorio + la propia del profesional: la propia gana (como el motor), así que
 *     las reservas de ese profesional quedan y las de los demás se anulan.
 *   - [CF5-EXC5] Borrar la excepción propia que tapaba un CERRADO del consultorio también cierra el día para ese
 *     profesional: mismo aviso y misma anulación (el otro camino que cierra un día, «revisá el archivo»).
 *   - [CF5-EXC4] (orden de locks, cap antes que sedes) vive en `tests/integration/locks-order.test.ts`.
 *
 * Símbolo real (`upsertException` / `deleteException` con `getActor` real y la sesión mockeada) contra Postgres, con
 * los tres roles (`kinesoft_app`, owner y service). Mercado Pago es el FALSO (`installFakeMp`): nada sale a la red.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { archiveException, upsertException } from "@/lib/practitioner-schedule";
import { mpCreatePreference, type MpAccountRef } from "@/lib/mp-connect/account-client";
import { HOLDS_COPY } from "@/lib/online-payments-copy";
import {
  connectFakeAccount,
  fakeMpGetPreference,
  installFakeMp,
  type FakeAccount,
  type InstalledFakeMp,
} from "@/tests/helpers/mp-connect-fake";
import {
  addPatient,
  addPractitioner,
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";

const RUN = process.env.INTEGRATION === "1";
const MIN = 60_000;
const DAY_MS = 86_400_000;

/** Lunes lejano: nada depende del reloj salvo el `createdAt` de las reservas (corrido desde ahora). */
const DAY = "2031-03-03";
/** 10:00 AR (13:00 UTC), 45 min. */
const AT_10 = new Date("2031-03-03T13:00:00.000Z");

describe.skipIf(!RUN)("[CF5-EXC] excepciones del día frente a reservas en pasarela", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let acc: FakeAccount;
  let fake: InstalledFakeMp;
  let patientId: string;
  let locationId: string;

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
  });
  afterAll(async () => {
    await db?.$disconnect();
  });
  beforeEach(async () => {
    fake = installFakeMp();
    T = await createEphemeralTenant(db);
    acc = await connectFakeAccount(db, T, {});
    patientId = await addPatient(db, T);
    locationId = (await db.location.create({ data: { tenantId: T.tenantId, name: "Principal", isPrimary: true } })).id;
    asUser(T.userId);
  });
  afterEach(async () => {
    fake?.uninstall();
    await T?.cleanup();
  });

  /** Reserva del turnero (`pub:` + PENDING, retiene cupo) o turno de la agenda (UUID + CONFIRMED). */
  async function booking(o: {
    at?: Date;
    practitionerId?: string;
    pub?: boolean;
    paymentStatus?: "UNPAID" | "AUTHORIZED";
    /** Otro paciente (índice único parcial: un paciente no tiene dos turnos vivos a la misma hora). */
    patientId?: string;
  }): Promise<string> {
    const b = await db.booking.create({
      data: {
        tenantId: T.tenantId,
        practitionerId: o.practitionerId ?? T.practitionerId,
        serviceId: T.serviceId,
        patientId: o.patientId ?? patientId,
        scheduledFor: o.at ?? AT_10,
        durationMin: 45,
        status: o.pub === false ? "CONFIRMED" : "PENDING",
        paymentStatus: o.paymentStatus ?? "UNPAID",
        idempotencyKey: o.pub === false ? randomUUID() : `pub:${T.tenantId}:${randomUUID()}`,
        locationId: null, // = la principal
        createdAt: new Date(Date.now() - 2 * MIN),
      },
      select: { id: true },
    });
    return b.id;
  }

  /** Cobro del turnero con su preferencia en el Mercado Pago falso (para afirmar que se venció). */
  async function holdCharge(bookingId: string, status: "ACTIVE" | "AUTHORIZED" = "ACTIVE") {
    const c = await db.onlineCharge.create({
      data: {
        tenantId: T.tenantId,
        origin: "TURNERO",
        kind: "FULL",
        mpAccountId: acc.accountId,
        practitionerId: T.practitionerId,
        patientId,
        bookingId,
        amountCents: 5_000_00,
        copagoBasisCents: 5_000_00,
        expiresAt: new Date(Date.now() + DAY_MS),
        idempotencyKey: `turnero:${bookingId}`,
      },
      select: { id: true },
    });
    const ref: MpAccountRef = {
      id: acc.accountId,
      tenantId: T.tenantId,
      kind: "PRACTITIONER",
      status: "ACTIVE",
      mpUserId: acc.mpUserId,
      webhookRef: acc.webhookRef,
    };
    const pref = await mpCreatePreference(ref, {
      items: [{ id: c.id, title: "Turno", quantity: 1, unit_price: 5000, currency_id: "ARS" }],
      external_reference: `oc:${c.id}`,
    });
    if (!pref.ok) throw new Error(pref.error);
    await db.onlineCharge.update({ where: { id: c.id }, data: { preferenceId: pref.preferenceId, checkoutUrl: pref.initPoint } });
    if (status === "AUTHORIZED") await db.onlineCharge.update({ where: { id: c.id }, data: { status: "AUTHORIZED" } });
    expect(fakeMpGetPreference(pref.preferenceId)?.expired).toBe(false);
    return { id: c.id, preferenceId: pref.preferenceId };
  }

  const bookingStatus = async (id: string) => (await db.booking.findUniqueOrThrow({ where: { id } })).status;
  const chargeRow = (id: string) =>
    db.onlineCharge.findUniqueOrThrow({ where: { id }, select: { status: true, cancelReason: true, cancelledByUserId: true } });
  const exceptionsOfDay = () =>
    db.scheduleException.findMany({
      // BC4: solo las vivas (una archivada no tapa el día).
      where: { tenantId: T.tenantId, date: new Date(`${DAY}T00:00:00.000Z`), archivedAt: null },
      select: { id: true, practitionerId: true, kind: true },
    });
  const slotBlockedAudits = () =>
    db.auditEvent.findMany({
      where: { tenantId: T.tenantId, action: "booking.cancel.slotBlocked" },
      select: { entityId: true, actorId: true },
    });

  describe("[CF5-EXC1] día CERRADO sobre una reserva en pasarela", () => {
    it("[CF5-EXC1] con false avisa sin escribir; al confirmar guarda, anula reserva y cobro, audita y vence la preferencia", async () => {
      const hold = await booking({});
      const ch = await holdCharge(hold);
      const staff = await booking({ pub: false, at: new Date("2031-03-03T15:00:00.000Z") });

      const warn = await upsertException({
        practitionerId: T.practitionerId,
        date: DAY,
        kind: "CLOSED",
        cancelPaymentHolds: false,
      });
      expect(warn).toMatchObject({
        ok: false,
        error: HOLDS_COPY.warn(1),
        needsHoldConfirm: true,
        paymentHolds: { count: 1, inFlight: 0 },
      });
      if (!warn.ok && "needsHoldConfirm" in warn) {
        expect(warn.paymentHolds.bookings).toEqual([
          { id: hold, practitionerId: T.practitionerId, scheduledFor: AT_10.toISOString(), kind: "cancellable" },
        ]);
      }
      // Nada escrito: ni la excepción, ni la reserva, ni el cobro, ni la preferencia.
      expect(await exceptionsOfDay()).toEqual([]);
      expect(await bookingStatus(hold)).toBe("PENDING");
      expect((await chargeRow(ch.id)).status).toBe("ACTIVE");
      expect(fakeMpGetPreference(ch.preferenceId)?.expired).toBe(false);

      const ok = await upsertException({
        practitionerId: T.practitionerId,
        date: DAY,
        kind: "CLOSED",
        cancelPaymentHolds: true,
      });
      expect(ok).toMatchObject({ ok: true, data: { paymentHolds: { cancelled: 1, inFlight: 0 } } });
      expect((await exceptionsOfDay()).map((e) => e.kind)).toEqual(["CLOSED"]);
      expect(await bookingStatus(hold)).toBe("CANCELLED");
      expect(await chargeRow(ch.id)).toEqual({ status: "CANCELLED", cancelReason: "slot_blocked", cancelledByUserId: T.userId });
      expect(await slotBlockedAudits()).toEqual([{ entityId: hold, actorId: T.userId }]);
      expect(fakeMpGetPreference(ch.preferenceId)?.expired).toBe(true);
      // Un turno de la agenda no es una reserva en pasarela: el día cerrado no lo toca (lo resuelve el staff).
      expect(await bookingStatus(staff)).toBe("CONFIRMED");
    });

    it("[CF5-EXC1] pago en curso (AUTHORIZED): no se anula, se avisa y se vence la preferencia", async () => {
      const inFlight = await booking({ paymentStatus: "AUTHORIZED" });
      const ch = await holdCharge(inFlight, "AUTHORIZED");

      const warn = await upsertException({
        practitionerId: T.practitionerId,
        date: DAY,
        kind: "CLOSED",
        cancelPaymentHolds: false,
      });
      expect(warn).toMatchObject({
        ok: false,
        error: HOLDS_COPY.inFlight(1),
        needsHoldConfirm: true,
        paymentHolds: { count: 1, inFlight: 1 },
      });
      expect(await exceptionsOfDay()).toEqual([]);

      const ok = await upsertException({ practitionerId: T.practitionerId, date: DAY, kind: "CLOSED", cancelPaymentHolds: true });
      expect(ok).toMatchObject({ ok: true, data: { paymentHolds: { cancelled: 0, inFlight: 1 } } });
      expect(await bookingStatus(inFlight)).toBe("PENDING");
      expect((await chargeRow(ch.id)).status).toBe("AUTHORIZED");
      expect(await slotBlockedAudits()).toEqual([]);
      expect(fakeMpGetPreference(ch.preferenceId)?.expired).toBe(true);
    });

    it("[CF5-EXC1] sin el flag (bundle viejo, D-CF5-13) anula igual, sin aviso previo", async () => {
      const hold = await booking({});
      const ch = await holdCharge(hold);
      const ok = await upsertException({ practitionerId: T.practitionerId, date: DAY, kind: "CLOSED" });
      expect(ok).toMatchObject({ ok: true, data: { paymentHolds: { cancelled: 1, inFlight: 0 } } });
      expect(await bookingStatus(hold)).toBe("CANCELLED");
      expect((await chargeRow(ch.id)).cancelReason).toBe("slot_blocked");
    });

    it("[CF5-EXC1] sin reservas en pasarela: guarda con false como siempre (0 y 0)", async () => {
      // Reserva VENCIDA (25 min sin pago): ya no retiene el horario, no hay nada que anular.
      const stale = await db.booking.create({
        data: {
          tenantId: T.tenantId,
          practitionerId: T.practitionerId,
          serviceId: T.serviceId,
          patientId,
          scheduledFor: AT_10,
          durationMin: 45,
          status: "PENDING",
          paymentStatus: "UNPAID",
          idempotencyKey: `pub:${T.tenantId}:${randomUUID()}`,
          createdAt: new Date(Date.now() - 2 * 60 * MIN),
        },
        select: { id: true },
      });
      const ok = await upsertException({ practitionerId: T.practitionerId, date: DAY, kind: "CLOSED", cancelPaymentHolds: false });
      expect(ok).toMatchObject({ ok: true, data: { paymentHolds: { cancelled: 0, inFlight: 0 } } });
      expect(await bookingStatus(stale.id)).toBe("PENDING");
    });
  });

  describe("[CF5-EXC2] HORARIO ESPECIAL", () => {
    it("[CF5-EXC2] si cubre la reserva la deja; si no la cubre, la anula", async () => {
      const hold = await booking({});
      const ch = await holdCharge(hold);

      // 9 a 12 AR cubre 10:00-10:45: nada que avisar ni anular, aun con false.
      const covers = await upsertException({
        practitionerId: T.practitionerId,
        date: DAY,
        kind: "CUSTOM_HOURS",
        ranges: [{ startMin: 540, endMin: 720, locationId }],
        cancelPaymentHolds: false,
      });
      expect(covers).toMatchObject({ ok: true, data: { paymentHolds: { cancelled: 0, inFlight: 0 } } });
      expect(await bookingStatus(hold)).toBe("PENDING");

      // 10:15 a 13 AR: la reserva empieza antes → no entra entera. La excepción se REEMPLAZA (misma clave):
      // se evalúa contra la de después del write, no contra la vieja que la cubría.
      const narrow = {
        practitionerId: T.practitionerId,
        date: DAY,
        kind: "CUSTOM_HOURS" as const,
        ranges: [{ startMin: 615, endMin: 780, locationId }],
      };
      const warn = await upsertException({ ...narrow, cancelPaymentHolds: false });
      expect(warn).toMatchObject({ ok: false, needsHoldConfirm: true, paymentHolds: { count: 1, inFlight: 0 } });
      const stillOld = await db.scheduleException.findFirstOrThrow({
        where: { tenantId: T.tenantId, practitionerId: T.practitionerId },
        select: { ranges: true },
      });
      expect(stillOld.ranges).toEqual([{ startMin: 540, endMin: 720, locationId, roomId: null }]);

      const ok = await upsertException({ ...narrow, cancelPaymentHolds: true });
      expect(ok).toMatchObject({ ok: true, data: { paymentHolds: { cancelled: 1, inFlight: 0 } } });
      expect(await bookingStatus(hold)).toBe("CANCELLED");
      expect((await chargeRow(ch.id)).cancelReason).toBe("slot_blocked");
      expect(fakeMpGetPreference(ch.preferenceId)?.expired).toBe(true);
    });
  });

  describe("[CF5-EXC3] excepción del consultorio vs la propia del profesional", () => {
    it("[CF5-EXC3] CERRADO de todo el consultorio: la excepción propia que cubre gana; las reservas de los demás se anulan", async () => {
      const other = await addPractitioner(db, T, "PRACTITIONER");
      const mine = await booking({});
      const theirs = await booking({ practitionerId: other.practitionerId, patientId: await addPatient(db, T) });

      const own = await upsertException({
        practitionerId: T.practitionerId,
        date: DAY,
        kind: "CUSTOM_HOURS",
        ranges: [{ startMin: 540, endMin: 720, locationId }],
        cancelPaymentHolds: false,
      });
      expect(own.ok).toBe(true);

      const warn = await upsertException({ practitionerId: null, date: DAY, kind: "CLOSED", reason: "Feriado", cancelPaymentHolds: false });
      expect(warn).toMatchObject({ ok: false, needsHoldConfirm: true, paymentHolds: { count: 1, inFlight: 0 } });
      if (!warn.ok && "needsHoldConfirm" in warn) {
        expect(warn.paymentHolds.bookings.map((b) => b.id)).toEqual([theirs]);
      }
      expect((await exceptionsOfDay()).length).toBe(1);

      const ok = await upsertException({ practitionerId: null, date: DAY, kind: "CLOSED", reason: "Feriado", cancelPaymentHolds: true });
      expect(ok).toMatchObject({ ok: true, data: { paymentHolds: { cancelled: 1, inFlight: 0 } } });
      expect(await bookingStatus(mine)).toBe("PENDING");
      expect(await bookingStatus(theirs)).toBe("CANCELLED");
      expect((await slotBlockedAudits()).map((a) => a.entityId)).toEqual([theirs]);
    });
  });

  describe("[CF5-EXC5] borrar la excepción propia deja regir el CERRADO del consultorio", () => {
    it("[CF5-EXC5] con false avisa sin borrar; al confirmar borra y anula", async () => {
      const hold = await booking({});
      const ch = await holdCharge(hold);
      const own = await upsertException({
        practitionerId: T.practitionerId,
        date: DAY,
        kind: "CUSTOM_HOURS",
        ranges: [{ startMin: 540, endMin: 720, locationId }],
      });
      if (!own.ok) throw new Error(own.error);
      const tw = await upsertException({ practitionerId: null, date: DAY, kind: "CLOSED", cancelPaymentHolds: false });
      expect(tw.ok).toBe(true);
      expect(await bookingStatus(hold)).toBe("PENDING");

      const warn = await archiveException(own.data.id, { cancelPaymentHolds: false });
      expect(warn).toMatchObject({ ok: false, error: HOLDS_COPY.warn(1), needsHoldConfirm: true, paymentHolds: { count: 1 } });
      expect((await exceptionsOfDay()).length).toBe(2);
      expect(await bookingStatus(hold)).toBe("PENDING");

      const ok = await archiveException(own.data.id, { cancelPaymentHolds: true });
      expect(ok).toMatchObject({ ok: true, data: { paymentHolds: { cancelled: 1, inFlight: 0 } } });
      expect((await exceptionsOfDay()).map((e) => e.practitionerId)).toEqual([null]);
      expect(await bookingStatus(hold)).toBe("CANCELLED");
      expect((await chargeRow(ch.id)).cancelReason).toBe("slot_blocked");
      expect(fakeMpGetPreference(ch.preferenceId)?.expired).toBe(true);
    });

    it("[CF5-EXC5] borrar la del consultorio (o sin otra que la tape) solo abre el día: no avisa ni anula", async () => {
      const hold = await booking({});
      const tw = await upsertException({
        practitionerId: null,
        date: DAY,
        kind: "CUSTOM_HOURS",
        ranges: [{ startMin: 540, endMin: 720, locationId }],
      });
      if (!tw.ok) throw new Error(tw.error);
      const r = await archiveException(tw.data.id, { cancelPaymentHolds: false });
      expect(r).toMatchObject({ ok: true, data: { paymentHolds: { cancelled: 0, inFlight: 0 } } });
      expect(await bookingStatus(hold)).toBe("PENDING");
    });
  });
});
