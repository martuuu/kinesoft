/**
 * [CF4-TPX] Pasarela de pago de 15 min del turnero (CF4, enmienda E2 = decisión 16 de Martin: «el turno no se reserva
 * sin pagar… Solo deja insistir nuevamente si le queda tiempo pendiente de reserva por la pasarela de pago, caso
 * contrario, tiene que volver al menú de selección de hora»).
 *
 * Símbolos REALES contra Postgres (en los dos roles): `submitPublicBooking`, `listPublicSlots`, `loadPublicPayRetry`,
 * `confirmReturnedPayment` (lo que hace `/booking/[id]/ok`), `consumeConnectWebhook`, `listAgendaBookings`,
 * `getAgendaMonthSummary`, los turnos de la ficha, el portal y el ICS. Mercado Pago es el FALSO local (`installFakeMp`,
 * C-TP12): solo se reemplaza la red. Se mockea el rate limit. Las fechas se arman con los SÍMBOLOS
 * (`PENDING_PUBLIC_HOLD_MS`, `PUBLIC_HOLD_CAPACITY_MS`), todo en TZ=UTC.
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }),
}));

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { submitPublicBooking, listPublicSlots } from "@/lib/public-booking";
import { confirmReturnedPayment, loadPublicPayRetry } from "@/lib/public-booking-return-internal";
import { consumeConnectWebhook } from "@/lib/mp-connect/consume";
import { createBooking, listAgendaBookings } from "@/lib/bookings";
import { getAgendaMonthSummary } from "@/lib/agenda-month";
import { getPatientBookingsAll, getPatientBookingsSummary } from "@/lib/patients";
import { patientUpcomingBookingsInTx } from "@/lib/patient-profile-loader";
import { exportBookingsIcs } from "@/lib/bookings-export-internal";
import { loadPortalAccount } from "@/lib/portal-account-internal";
import { getActor } from "@/lib/session";
import {
  PENDING_PUBLIC_HOLD_MS,
  PUBLIC_HOLD_CAPACITY_MS,
  isLapsedPublicHold,
} from "@/lib/booking-capacity";
import { notLapsedPublicHoldSql, notLapsedPublicHoldWhere } from "@/lib/booking-visibility";
import { addDays, dowOfDayKey } from "@/lib/availability/day";
import { localToARIso, toARDateKey, toARDow } from "@/lib/datetime-ar";
import { formatARS } from "@/lib/format";
import { ONLINE_PAYMENT_NOTIFICATION_COPY } from "@/lib/online-payments-copy";
import type { SubmitPublicBookingInput } from "@/lib/public-booking-types";
import { asUser } from "@/tests/helpers/actor";
import {
  connectFakeAccount,
  fakeMpGetPayment,
  installFakeMp,
  payFake,
  resetFakeMp,
  setPaymentPolicy,
  type FakeAccount,
  type InstalledFakeMp,
} from "@/tests/helpers/mp-connect-fake";
import {
  addPatient,
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const MIN = 60_000;
const PRICE = 5_000_00;
const LATE_TITLE = `Pago recibido fuera de término · ${formatARS(PRICE)}`;

/** Días hábiles (no domingo) de 3 a 25 días adelante, en calendario AR. */
function weekdays(): string[] {
  const out: string[] = [];
  for (let d = 3; d <= 25; d++) {
    const key = toARDateKey(new Date(Date.now() + d * 86_400_000));
    if (toARDow(new Date(localToARIso(`${key}T12:00:00`))) !== 0) out.push(key);
  }
  return out;
}

describe.skipIf(!RUN)("[CF4-TPX] pasarela de 15 min del turnero", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let acc: FakeAccount;
  let fake: InstalledFakeMp | null = null;
  let svc: string;
  const DAYS = weekdays();

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
  });
  afterAll(async () => {
    await db?.$disconnect();
  });
  beforeEach(async () => {
    process.env.MP_CONNECT_MODE = "fake";
    resetFakeMp();
    T = await createEphemeralTenant(db);
    // Cupo 1 y ofrecido por todos: el horario «ocupado» es el cupo lleno.
    svc = (
      await db.service.create({
        data: { tenantId: T.tenantId, practitionerId: null, name: "Osteopatía", durationMin: 60, priceCents: PRICE, maxConcurrent: 1 },
        select: { id: true },
      })
    ).id;
    // El particular cotiza el precio: con «Particular» en $ 0 el turnero reserva sin cobro (PEND-a).
    await db.insurer.update({ where: { id: T.particularInsurerId }, data: { copagoCents: PRICE } });
    fake = installFakeMp({ reset: false });
    acc = await connectFakeAccount(db, T, {});
    await setPaymentPolicy(db, T.tenantId, { mode: "REQUIRED" });
    asUser(T.userId);
  });
  afterEach(async () => {
    fake?.uninstall();
    fake = null;
    await T?.cleanup();
  });

  function input(o: { slot: string; key?: string }): SubmitPublicBookingInput {
    const n = Math.floor(Math.random() * 1e8);
    return {
      tenantSlug: T.slug,
      idempotencyKey: o.key ?? randomUUID(),
      practitionerId: T.practitionerId,
      serviceId: svc,
      scheduledFor: o.slot,
      patient: {
        firstName: "Ana",
        lastName: "Pérez",
        email: `ana-${randomUUID().slice(0, 8)}@test.local`,
        phone: `11${n.toString().padStart(8, "0")}`,
        documentId: `${30_000_000 + (n % 9_000_000)}`,
        dateOfBirth: "1990-05-10",
        title: "Lumbalgia",
      },
    };
  }

  async function slotsOf(date: string) {
    return listPublicSlots({ tenantSlug: T.slug, practitionerId: T.practitionerId, serviceId: svc, date });
  }

  async function freeSlot(): Promise<string> {
    for (const date of DAYS) {
      const s = (await slotsOf(date)).find((x) => x.available);
      if (s) return s.iso;
    }
    throw new Error("sin horarios libres en los días de prueba");
  }

  /** Reserva REQUIRED por el submit real: PENDING + cobro ACTIVE + preferencia en el fake. */
  async function reserve(key = randomUUID()) {
    const slot = await freeSlot();
    const r = await submitPublicBooking(input({ slot, key }));
    if (!r.ok || r.data.next !== "checkout") throw new Error(`submit: ${JSON.stringify(r)}`);
    const charge = await db.onlineCharge.findFirstOrThrow({ where: { bookingId: r.data.bookingId, origin: "TURNERO" } });
    return { key, slot, bookingId: r.data.bookingId, initPoint: r.data.initPoint!, charge };
  }

  /**
   * Corre el alta `ago` ms al pasado. El `expiresAt` del cobro no se toca (inmutable por el guard de M18): la pasarela se
   * mide siempre desde `Booking.createdAt` (`publicPaymentWindowOpen`, `paidWithinHold`), no desde el cobro.
   */
  async function age(bookingId: string, ago: number) {
    const createdAt = new Date(Date.now() - ago);
    await db.booking.update({ where: { id: bookingId }, data: { createdAt } });
    return createdAt;
  }

  /** Paga en el fake SIN mandar el webhook (llega después, aparte) y fija el `date_approved` que devuelve el GET. */
  async function payQuietly(prefId: string, approvedAt: Date | null, outcome: "approved" | "rejected" = "approved") {
    fake!.uninstall();
    fake = installFakeMp({ reset: false, webhook: async () => new Response("{}", { status: 200 }) });
    const p = await payFake(prefId, outcome);
    fake.uninstall();
    fake = installFakeMp({ reset: false });
    if (approvedAt) fakeMpGetPayment(p.paymentId)!.approvedAt = approvedAt.toISOString();
    return p.paymentId;
  }

  const slotAvailable = async (iso: string) => {
    const s = (await slotsOf(toARDateKey(new Date(iso)))).find((x) => x.iso === iso);
    return s?.available ?? false;
  };

  // ── TPX1 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF4-TPX1] la reserva retiene el horario 15 min de pasarela + 10 de margen: a los 25 sigue ocupado, a los 26 libera", async () => {
    const h = await reserve();
    // La preferencia (y el cobro) vencen con la pasarela, no con el cupo.
    expect(h.charge.expiresAt.getTime() - (await db.booking.findUniqueOrThrow({ where: { id: h.bookingId } })).createdAt.getTime()).toBe(
      PENDING_PUBLIC_HOLD_MS
    );
    expect(await slotAvailable(h.slot)).toBe(false);
    await age(h.bookingId, PENDING_PUBLIC_HOLD_MS + 5 * MIN); // minuto 20: ya no se puede pagar, pero el cupo sigue
    expect(await slotAvailable(h.slot)).toBe(false);
    await age(h.bookingId, PUBLIC_HOLD_CAPACITY_MS - 30_000); // 24:30
    expect(await slotAvailable(h.slot)).toBe(false);
    await age(h.bookingId, PUBLIC_HOLD_CAPACITY_MS + MIN); // 26
    expect(await slotAvailable(h.slot)).toBe(true);
  });

  // ── TPX2 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF4-TPX2] vencida sin pago no aparece en agenda, Mes, ficha, portal ni ICS (la vigente sí); queda en la base", async () => {
    const patientId = await addPatient(db, T, { firstName: "Lia", lastName: "Sosa" });
    const day = DAYS[2];
    const at = (hh: string) => new Date(localToARIso(`${day}T${hh}:00`));
    const mk = (scheduledFor: Date, agoMs: number) =>
      db.booking.create({
        data: {
          tenantId: T.tenantId,
          practitionerId: T.practitionerId,
          serviceId: svc,
          patientId,
          scheduledFor,
          durationMin: 60,
          status: "PENDING",
          paymentStatus: "UNPAID",
          idempotencyKey: `pub:${T.tenantId}:${randomUUID()}`,
          createdAt: new Date(Date.now() - agoMs),
        },
        select: { id: true },
      });
    const lapsed = await mk(at("10:00"), PUBLIC_HOLD_CAPACITY_MS + MIN);
    const live = await mk(at("12:00"), 5 * MIN);
    const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

    // Agenda
    const agenda = await listAgendaBookings({ from: at("00:00"), to: new Date(at("00:00").getTime() + 86_400_000) } as never);
    expect(ids(agenda)).toContain(live.id);
    expect(ids(agenda)).not.toContain(lapsed.id);

    // Mes: solo la vigente cuenta en el día.
    let monday = day;
    while (dowOfDayKey(monday) !== 1) monday = addDays(monday, -1);
    const month = await getAgendaMonthSummary({ from: monday, to: addDays(monday, 6) });
    expect(month.ok, JSON.stringify(month)).toBe(true);
    if (month.ok) expect(month.data.days.find((d) => d.k === day)?.c?.[T.practitionerId]?.[0]).toBe(1);

    // Ficha: resumen, todos y «próximo turno» para compartir.
    expect(ids(await getPatientBookingsSummary(patientId, 20))).toEqual([live.id]);
    const all = await getPatientBookingsAll(patientId, 100);
    expect(ids("rows" in all ? all.rows : (all as never))).toEqual([live.id]);
    const upcoming = await db.$transaction((tx) => patientUpcomingBookingsInTx(tx, T.tenantId, patientId, 5));
    expect(ids(upcoming)).toEqual([live.id]);

    // Portal (turnos sueltos de «Mi cuenta»).
    const tenant = await db.tenant.findUniqueOrThrow({
      where: { id: T.tenantId },
      select: { id: true, slug: true, name: true, vertical: true, publicEmail: true },
    });
    const portal = await loadPortalAccount({
      tenantId: T.tenantId,
      patientId,
      tenant: { id: tenant.id, slug: tenant.slug, name: tenant.name, vertical: tenant.vertical, publicEmail: tenant.publicEmail },
      // Sin módulo de planes: los turnos van todos a «sueltos» (lo que se mira acá).
      modules: new Set(),
    });
    expect(ids(portal.looseBookings)).toContain(live.id);
    expect(ids(portal.looseBookings)).not.toContain(lapsed.id);

    // ICS
    const ics = await exportBookingsIcs(await getActor(), { from: at("00:00"), to: new Date(at("00:00").getTime() + 86_400_000) });
    expect(ics).toContain(`UID:${live.id}@kinesoft`);
    expect(ics).not.toContain(`UID:${lapsed.id}@kinesoft`);

    // Queda en la base.
    expect((await db.booking.findUniqueOrThrow({ where: { id: lapsed.id } })).status).toBe("PENDING");
  });

  it("[CF4-TPX2] el fragmento de Prisma y el de SQL dicen lo mismo que el predicado puro (matriz de filas)", async () => {
    const patientId = await addPatient(db, T, { firstName: "Mat", lastName: "Riz" });
    const base = Date.now() + 10 * 86_400_000;
    const now = new Date();
    const combos: { status: "PENDING" | "CONFIRMED"; paymentStatus: "UNPAID" | "FAILED" | "AUTHORIZED"; pub: boolean; withPatient: boolean; ago: number }[] = [];
    for (const status of ["PENDING", "CONFIRMED"] as const)
      for (const paymentStatus of ["UNPAID", "FAILED", "AUTHORIZED"] as const)
        for (const pub of [true, false])
          for (const withPatient of [true, false])
            for (const ago of [5 * MIN, PUBLIC_HOLD_CAPACITY_MS - MIN, PUBLIC_HOLD_CAPACITY_MS + MIN, 3 * 3_600_000])
              combos.push({ status, paymentStatus, pub, withPatient, ago });
    const rows = await Promise.all(
      combos.map((c, i) =>
        db.booking.create({
          data: {
            tenantId: T.tenantId,
            practitionerId: T.practitionerId,
            serviceId: svc,
            patientId: c.withPatient ? patientId : null,
            scheduledFor: new Date(base + i * 3_600_000),
            durationMin: 30,
            status: c.status,
            paymentStatus: c.paymentStatus,
            idempotencyKey: c.pub ? `pub:${T.tenantId}:${randomUUID()}` : randomUUID(),
            createdAt: new Date(now.getTime() - c.ago),
          },
          select: { id: true, status: true, paymentStatus: true, createdAt: true, patientId: true, idempotencyKey: true },
        })
      )
    );
    const expected = rows.filter((r) => !isLapsedPublicHold(r, now)).map((r) => r.id).sort();
    expect(expected.length).toBeLessThan(rows.length); // no vacuo
    const viaWhere = await db.booking.findMany({
      where: { tenantId: T.tenantId, AND: [notLapsedPublicHoldWhere(now)] },
      select: { id: true },
    });
    expect(viaWhere.map((r) => r.id).sort()).toEqual(expected);
    const viaSql = await db.$queryRaw<{ id: string }[]>`
      SELECT b."id" FROM "Booking" b WHERE b."tenantId" = ${T.tenantId} AND ${notLapsedPublicHoldSql(now, "b")}`;
    expect(viaSql.map((r) => r.id).sort()).toEqual(expected);
  });

  // ── TPX3 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF4-TPX3] dentro de los 15 min el reintento reabre el pago de la MISMA reserva; vencido, sin reintento", async () => {
    const h = await reserve();
    // CF5 (F6, D-CF5-12): el botón ya no lleva al checkout sino a `/pagar`, que busca un pago antes de reabrir
    // ([CF5-PUB2..4]); el replay del wizard (abajo) sigue dando el MISMO checkout cuando no hay pago.
    const payUrl = `/booking/${h.bookingId}/pagar`;
    const retry = await loadPublicPayRetry(h.bookingId);
    expect(retry).toMatchObject({ kind: "retry", url: payUrl });
    if (retry?.kind === "retry") {
      expect(retry.remainingMs).toBeGreaterThan(PENDING_PUBLIC_HOLD_MS - MIN);
      expect(retry.remainingMs).toBeLessThanOrEqual(PENDING_PUBLIC_HOLD_MS);
    }
    // Un pago rechazado no cierra la pasarela: sigue el reintento con la misma preferencia.
    await payQuietly(h.charge.preferenceId!, null, "rejected");
    await age(h.bookingId, 11 * MIN);
    const again = await loadPublicPayRetry(h.bookingId);
    expect(again).toMatchObject({ kind: "retry", url: payUrl });
    if (again?.kind === "retry") expect(again.remainingMs).toBeLessThanOrEqual(4 * MIN);
    // El replay del wizard (misma key) también: el MISMO checkout, sin turno ni cobro nuevo.
    const replay = await submitPublicBooking(input({ slot: h.slot, key: h.key }));
    expect(replay).toMatchObject({ ok: true, data: { bookingId: h.bookingId, next: "checkout", initPoint: h.initPoint } });

    // Pasada la pasarela (aunque el cupo siga retenido por el margen): sin reintento, «Elegir otro horario».
    await age(h.bookingId, PENDING_PUBLIC_HOLD_MS + MIN);
    expect(await loadPublicPayRetry(h.bookingId)).toEqual({ kind: "expired", bookAgainUrl: `/c/${T.slug}/booking` });
    const late = await submitPublicBooking(input({ slot: h.slot, key: h.key }));
    expect(late.ok).toBe(false);
    expect(await db.booking.count({ where: { tenantId: T.tenantId } })).toBe(1);
    expect(await db.onlineCharge.count({ where: { tenantId: T.tenantId } })).toBe(1);
  });

  // ── TPX4 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF4-TPX4] /ok confirma CONSULTANDO el pago a MP (camino del webhook), nunca por la URL", async () => {
    const h = await reserve();
    // Un id de pago inventado (o la URL diciendo «approved» sin pago) no confirma nada.
    expect(await confirmReturnedPayment(h.bookingId, "999999999")).not.toBe("applied");
    expect((await db.booking.findUniqueOrThrow({ where: { id: h.bookingId } })).status).toBe("PENDING");
    // Un pago RECHAZADO con su id real tampoco.
    const rejected = await payQuietly(h.charge.preferenceId!, null, "rejected");
    await confirmReturnedPayment(h.bookingId, rejected);
    expect((await db.booking.findUniqueOrThrow({ where: { id: h.bookingId } })).status).toBe("PENDING");

    // Pago aprobado sin que llegue el webhook: el regreso a /ok lo confirma.
    const pid = await payQuietly(h.charge.preferenceId!, new Date());
    expect((await db.booking.findUniqueOrThrow({ where: { id: h.bookingId } })).status).toBe("PENDING");
    expect(await confirmReturnedPayment(h.bookingId, pid)).toBe("applied");
    expect(await db.booking.findUniqueOrThrow({ where: { id: h.bookingId } })).toMatchObject({ status: "CONFIRMED", paymentStatus: "PAID" });
    expect((await db.onlineCharge.findUniqueOrThrow({ where: { id: h.charge.id } })).status).toBe("PAID");
    // Idempotente: volver a /ok (o el webhook después) no escribe ni avisa de nuevo.
    const n = await db.notification.count({ where: { tenantId: T.tenantId, kind: "PAYMENT_RECEIVED" } });
    expect(await confirmReturnedPayment(h.bookingId, pid)).toBe("skipped");
    expect((await consumeConnectWebhook({ acct: acc.webhookRef, paymentId: pid })).result).toBe("replay");
    expect(await db.notification.count({ where: { tenantId: T.tenantId, kind: "PAYMENT_RECEIVED" } })).toBe(n);
  });

  // ── TPX5 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF4-TPX5] pagó fuera de término → turno CANCELLED + cobro PAID + aviso; el mismo paciente vuelve a reservar ese horario", async () => {
    const h = await reserve();
    const createdAt = await age(h.bookingId, PUBLIC_HOLD_CAPACITY_MS + 5 * MIN);
    const pid = await payQuietly(h.charge.preferenceId!, new Date(createdAt.getTime() + PENDING_PUBLIC_HOLD_MS + 5 * MIN));
    expect(await confirmReturnedPayment(h.bookingId, pid)).toBe("applied");
    const b = await db.booking.findUniqueOrThrow({ where: { id: h.bookingId } });
    // CF5 (D-CF5-1, [CF5-K1]): CANCELLED con el copago PAID por Mercado Pago (como «turno muerto + FULL», D-CF4-8).
    expect(b).toMatchObject({ status: "CANCELLED", paymentStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO", isOverbooked: false });
    expect((await db.onlineCharge.findUniqueOrThrow({ where: { id: h.charge.id } })).status).toBe("PAID");
    const titles = (await db.notification.findMany({ where: { tenantId: T.tenantId, kind: "PAYMENT_RECEIVED" }, select: { title: true } })).map(
      (x) => x.title
    );
    expect(titles.length).toBeGreaterThan(0);
    expect(titles.every((t) => t === LATE_TITLE)).toBe(true);
    // El índice único parcial del paciente ya no lo frena: la misma ficha, el mismo horario, por la agenda.
    const again = await createBooking({
      patientId: b.patientId!,
      serviceId: svc,
      practitionerId: T.practitionerId,
      scheduledFor: b.scheduledFor.toISOString(),
      durationMin: 60,
      idempotencyKey: randomUUID(),
    } as Parameters<typeof createBooking>[0]);
    expect(again, JSON.stringify(again)).toMatchObject({ ok: true });
    // Y por el turnero (otro intento, otra key): el horario vuelve a ofrecerse cuando la agenda lo libera.
    expect(await db.booking.count({ where: { tenantId: T.tenantId, scheduledFor: b.scheduledFor, status: { not: "CANCELLED" } } })).toBe(1);
  });

  // ── TPX6 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF4-TPX6] bloqueo creado durante la pasarela → el pago a tiempo que se confirma tarde no asigna turno", async () => {
    const h = await reserve();
    const createdAt = await age(h.bookingId, PUBLIC_HOLD_CAPACITY_MS + 5 * MIN);
    const start = new Date(h.slot);
    // El profesional bloquea el horario mientras el paciente paga (después del alta de la reserva).
    await db.timeBlock.create({
      data: {
        tenantId: T.tenantId,
        practitionerId: T.practitionerId,
        startsAt: new Date(start.getTime() - 30 * MIN),
        endsAt: new Date(start.getTime() + 2 * 60 * MIN),
        reason: "Capacitación",
        createdById: T.userId,
        createdAt: new Date(createdAt.getTime() + 5 * MIN),
      },
    });
    // Aprobado en el minuto 14 (a tiempo); la confirmación llega cuando el cupo ya no lo retiene.
    const pid = await payQuietly(h.charge.preferenceId!, new Date(createdAt.getTime() + PENDING_PUBLIC_HOLD_MS - MIN));
    expect((await consumeConnectWebhook({ acct: acc.webhookRef, paymentId: pid })).result).toBe("applied");
    expect(await db.booking.findUniqueOrThrow({ where: { id: h.bookingId } })).toMatchObject({ status: "CANCELLED", isOverbooked: false });
    expect((await db.onlineCharge.findUniqueOrThrow({ where: { id: h.charge.id } })).status).toBe("PAID");
    const titles = (await db.notification.findMany({ where: { tenantId: T.tenantId, kind: "PAYMENT_RECEIVED" }, select: { title: true } })).map(
      (x) => x.title
    );
    // CF5 (D-CF5-9, MPW): el aviso dice que el horario se BLOQUEÓ (no «fuera de término»): el pago llegó a tiempo.
    expect(titles.every((t) => t === ONLINE_PAYMENT_NOTIFICATION_COPY.blockedHoldTitle(formatARS(PRICE))) && titles.length > 0).toBe(true);
  });
});
