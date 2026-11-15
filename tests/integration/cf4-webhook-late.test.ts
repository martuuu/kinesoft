/**
 * [CF4-MPW] Webhook de Mercado Pago (rama `?acct=`) con la pasarela de 15 min (CF4, enmienda E2 = decisión 16 de
 * Martin: «sin pago no hay turno»; reemplaza TP-D24 y el «confirmar como sobreturno» de cf4-design §C.b) y la regla
 * única de «turno muerto + pago» (D-CF4-8, §C.c), más el borrado de cobros ajenos de la factory (§C.d).
 *
 * Por la RUTA REAL: `POST` de `app/api/webhooks/mercadopago/route.ts` → `consumeConnectWebhook` → GET del pago contra el
 * MP FALSO (C-TP12) → Postgres (guard y trigger de M18 reales, locks de agenda reales). Lo único reemplazado es lo
 * externo (red de MP, rate limit) y dos ESPÍAS que envuelven al símbolo real sin cambiar lo que hace:
 *   - `lateConfirmVerdictInTx` (para afirmar que con la reserva vigente NO se corre la query de ocupación, [CF4-MPW5]);
 *   - `notifyPractitionerOfOnlineBooking` (el aviso de turno online al profesional no sale si no hubo turno).
 *
 * Las fechas se arman con el SÍMBOLO `PENDING_PUBLIC_HOLD_MS` (15 min desde TPX, más un margen de 10 para el cupo): «vencida» = alta hace plazo + 20 min (no retiene cupo ni con el margen), «a tiempo» = aprobado 1 min antes
 * del fin del plazo, «fuera de término» = 5 min después (más que la tolerancia de 2 min).
 *
 * Corre igual en `test:integration` (kinesoft_app: la alta del staff de [CF4-MPW4] va con RLS) y en `:owner`.
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }),
}));
const spies = vi.hoisted(() => ({ verdict: 0, proNotify: 0 }));
vi.mock("@/lib/booking-late-confirm-internal", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/booking-late-confirm-internal")>();
  return {
    ...actual,
    lateConfirmVerdictInTx: (...args: Parameters<typeof actual.lateConfirmVerdictInTx>) => {
      spies.verdict++;
      return actual.lateConfirmVerdictInTx(...args);
    },
  };
});
vi.mock("@/lib/booking-pro-notify-internal", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/booking-pro-notify-internal")>();
  return {
    ...actual,
    notifyPractitionerOfOnlineBooking: (...args: Parameters<typeof actual.notifyPractitionerOfOnlineBooking>) => {
      spies.proNotify++;
      return actual.notifyPractitionerOfOnlineBooking(...args);
    },
  };
});

import { randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { POST } from "@/app/api/webhooks/mercadopago/route";
import { PENDING_PUBLIC_HOLD_MS } from "@/lib/booking-capacity";
import { createBooking } from "@/lib/bookings";
import { formatARS } from "@/lib/format";
import { mpFetch } from "@/lib/mp-connect/http";
import { buildChargePreference, connectNotificationUrl } from "@/lib/mp-connect/preference";
import { signMpNotification } from "@/lib/mp-connect/signature";
import { asUser } from "@/tests/helpers/actor";
import {
  connectFakeAccount,
  fakeMpGetPayment,
  FAKE_APP_URL,
  FAKE_HOOK_SECRET,
  installFakeMp,
  payFake,
  resetFakeMp,
  type FakeAccount,
  type InstalledFakeMp,
} from "@/tests/helpers/mp-connect-fake";
import {
  addPatient,
  addStaff,
  createEphemeralTenant,
  deleteTenantDeep,
  ownerClient,
  sweepOrphanTestTenants,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const HOOK_URL = `${FAKE_APP_URL}/api/webhooks/mercadopago`;
const MIN = 60_000;
const LATE_TITLE = (cents: number) => `Pago recibido fuera de término · ${formatARS(cents)}`;
// CF5 (D-CF5-2..7): la app ya imputa y reintegra; el aviso lo dice (literal fijado en tests/unit/online-payments-copy.test.ts).
const LATE_BODY = "No se asignó turno. Imputalo a otro turno del paciente con el mismo profesional, o reintegralo desde Cobros.";

describe.skipIf(!RUN)("[CF4-MPW] webhook: pasarela de 15 min, turno muerto + pago", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let acc: FakeAccount;
  let fake: InstalledFakeMp | null = null;
  let slot = 0;

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
  });
  afterAll(async () => {
    await db?.$disconnect();
  });
  beforeEach(async () => {
    resetFakeMp();
    spies.verdict = 0;
    spies.proNotify = 0;
    T = await createEphemeralTenant(db);
    // Cupo 1 (osteopatía): el horario «ocupado» es el cupo lleno.
    await db.service.update({ where: { id: T.serviceId }, data: { maxConcurrent: 1 } });
    acc = await connectFakeAccount(db, T, {});
    fake = installFakeMp({ webhook: POST, reset: false });
    asUser(T.userId);
  });
  afterEach(async () => {
    fake?.uninstall();
    fake = null;
    await T?.cleanup();
  });

  /** Instante del turno: un día distinto por llamada (sin choques entre tests del mismo tenant), 10:00 AR (13:00 UTC). */
  function nextSlot(): Date {
    // INT-W1 (CZ): de lunes a viernes. Antes caía en cualquier día y [CF4-MPW3b] fallaba según la fecha de la corrida (el
    // 15-nov su turno cayó domingo 22: el alta del staff da «fuera del horario de atención» y el test no mide eso). A las
    // 13:00 UTC el día UTC es el mismo que en AR, así que `getUTCDay` alcanza.
    for (;;) {
      slot += 1;
      const d = new Date(Date.now() + (3 + slot) * 86_400_000);
      d.setUTCHours(13, 0, 0, 0);
      const dow = d.getUTCDay();
      if (dow !== 0 && dow !== 6) return d;
    }
  }

  type Hold = { chargeId: string; bookingId: string; patientId: string; prefId: string; scheduledFor: Date; createdAt: Date };

  /** Reserva temporal del turnero (PENDING, key `pub:`) con su cobro TURNERO ACTIVE y la preferencia en el fake. */
  async function makeHold(o: {
    createdAgoMs: number;
    kind?: "FULL" | "DEPOSIT";
    amountCents?: number;
    bookingStatus?: "PENDING" | "CANCELLED" | "NO_SHOW";
    paymentStatus?: "UNPAID" | "AUTHORIZED";
    chargeStatus?: "ACTIVE" | "AUTHORIZED";
    scheduledFor?: Date;
  }): Promise<Hold> {
    const kind = o.kind ?? "FULL";
    const amountCents = o.amountCents ?? 5000;
    const patientId = await addPatient(db, T, { firstName: "Ana", lastName: "Pérez" });
    const scheduledFor = o.scheduledFor ?? nextSlot();
    const createdAt = new Date(Date.now() - o.createdAgoMs);
    const b = await db.booking.create({
      data: {
        tenantId: T.tenantId,
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        patientId,
        scheduledFor,
        durationMin: 45,
        status: o.bookingStatus ?? "PENDING",
        paymentStatus: o.paymentStatus ?? "UNPAID",
        idempotencyKey: `pub:${T.tenantId}:${randomUUID()}`,
        createdAt,
      },
    });
    const charge = await db.onlineCharge.create({
      data: {
        tenantId: T.tenantId,
        origin: "TURNERO",
        kind,
        mpAccountId: acc.accountId,
        practitionerId: T.practitionerId,
        patientId,
        bookingId: b.id,
        amountCents,
        copagoBasisCents: kind === "FULL" ? amountCents : null,
        expiresAt: new Date(Date.now() + 86_400_000),
        idempotencyKey: `turnero:${b.id}`,
      },
    });
    const body = buildChargePreference({
      charge: { id: charge.id, amountCents, scheduledFor },
      tenantName: "Consultorio de prueba",
      mode: "REQUIRED",
      notificationUrl: connectNotificationUrl(FAKE_APP_URL, acc.webhookRef),
      backUrls: { success: `${FAKE_APP_URL}/ok`, failure: `${FAKE_APP_URL}/ko`, pending: `${FAKE_APP_URL}/pend` },
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    const r = await mpFetch("/checkout/preferences", { token: acc.accessToken, method: "POST", body });
    if (!r.ok) throw new Error("no se creó la preferencia en el fake");
    const pref = r.json as { id: string; init_point: string };
    await db.onlineCharge.update({ where: { id: charge.id }, data: { preferenceId: pref.id, checkoutUrl: pref.init_point } });
    // El guard de M18 exige que el cobro nazca ACTIVE: «en proceso» (efectivo, revisión) es una transición aparte.
    if (o.chargeStatus === "AUTHORIZED") {
      await db.onlineCharge.update({ where: { id: charge.id }, data: { status: "AUTHORIZED", mpStatus: "in_process" } });
    }
    return { chargeId: charge.id, bookingId: b.id, patientId, prefId: pref.id, scheduledFor, createdAt };
  }

  /** Paga en el fake SIN notificar y fija el `date_approved` que devuelve el GET (el webhook llega después, aparte). */
  async function payQuietly(prefId: string, approvedAt: Date, outcome: "approved" | "refunded" = "approved"): Promise<string> {
    fake!.uninstall();
    fake = installFakeMp({ reset: false, webhook: async () => new Response("{}", { status: 200 }) });
    const p = await payFake(prefId, outcome);
    fake.uninstall();
    fake = installFakeMp({ webhook: POST, reset: false });
    if (outcome === "approved") fakeMpGetPayment(p.paymentId)!.approvedAt = approvedAt.toISOString();
    return p.paymentId;
  }

  async function hook(paymentId: string) {
    const requestId = randomUUID();
    const ts = Math.floor(Date.now() / 1000);
    const res = await POST(
      new Request(`${HOOK_URL}?acct=${encodeURIComponent(acc.webhookRef)}&data.id=${paymentId}&type=payment`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-request-id": requestId,
          "x-signature": signMpNotification({ dataId: paymentId, secret: FAKE_HOOK_SECRET, ts, requestId }),
        },
        body: JSON.stringify({ type: "payment", data: { id: paymentId } }),
      })
    );
    return { status: res.status, body: (await res.json()) as { ok: boolean; result: string } };
  }

  const notifs = () =>
    db.notification.findMany({ where: { tenantId: T.tenantId, kind: "PAYMENT_RECEIVED" }, select: { userId: true, title: true, body: true } });

  /** Alta de la agenda por la action real (staff, sin forzar sobreturno). */
  async function staffBooking(when: Date, patient?: string) {
    const patientId = patient ?? (await addPatient(db, T, { firstName: "Beto", lastName: "Staff" }));
    return createBooking({
      patientId,
      serviceId: T.serviceId,
      practitionerId: T.practitionerId,
      scheduledFor: when.toISOString(),
      durationMin: 45,
      idempotencyKey: randomUUID(),
    } as Parameters<typeof createBooking>[0]);
  }

  const EXPIRED_AGO = PENDING_PUBLIC_HOLD_MS + 20 * MIN;
  const onTime = (h: Hold) => new Date(h.createdAt.getTime() + PENDING_PUBLIC_HOLD_MS - MIN);
  const late = (h: Hold) => new Date(h.createdAt.getTime() + PENDING_PUBLIC_HOLD_MS + 5 * MIN);

  // ── E2: pasarela de 15 min ──────────────────────────────────────────────────────────────────────────────────────

  it("[CF4-MPW1] aprobado dentro del plazo, webhook tardío (la reserva ya no retiene cupo), horario libre → CONFIRMED", async () => {
    const h = await makeHold({ createdAgoMs: EXPIRED_AGO });
    const pid = await payQuietly(h.prefId, onTime(h));
    expect(await hook(pid)).toMatchObject({ status: 200, body: { result: "applied" } });

    expect(await db.booking.findUniqueOrThrow({ where: { id: h.bookingId } })).toMatchObject({
      status: "CONFIRMED",
      isOverbooked: false,
      paymentStatus: "PAID",
      copagoPaymentMethod: "MERCADO_PAGO",
    });
    expect((await db.onlineCharge.findUniqueOrThrow({ where: { id: h.chargeId } })).status).toBe("PAID");
    // Se re-chequeó el horario (la reserva ya no lo retenía) y el aviso es el de un pago normal, no el de antes.
    expect(spies.verdict).toBe(1);
    const titles = (await notifs()).map((n) => n.title);
    expect(titles).toEqual([`Pago recibido · ${formatARS(5000)}`]);
    expect(spies.proNotify).toBe(1);
  });

  // [CF5-K1] D-CF5-1 (unificar con D-CF4-8): el FULL tardío deja la reserva CANCELLED y el copago PAID por Mercado Pago
  // (visible en Facturación como «turno muerto + pago»). Antes quedaba CANCELLED + UNPAID.
  it("[CF4-MPW2][CF5-K1] aprobado fuera de término → sin turno (CANCELLED + PAID por Mercado Pago), aviso «fuera de término»; sin aviso de turno online", async () => {
    // Destinatarios: Titular (acá también el profesional del turno) + la Secretaria (operadora de agenda). El cobro del
    // turnero no tiene creador (`createdByUserId` es del link e inmutable en M18); el mismo `notifyTenantOwners` lo suma
    // cuando existe.
    const sec = await addStaff(db, T, "ASSISTANT");
    const h = await makeHold({ createdAgoMs: EXPIRED_AGO });
    const pid = await payQuietly(h.prefId, late(h));
    expect(await hook(pid)).toMatchObject({ status: 200, body: { result: "applied" } });

    const b = await db.booking.findUniqueOrThrow({ where: { id: h.bookingId } });
    // Ni CONFIRMED ni sobreturno. TPX (H-MPW-1): CANCELLED en la misma tx (antes quedaba PENDING y el índice único parcial
    // impedía volver a reservar ese horario). CF5 (D-CF5-1): con el copago PAID por Mercado Pago, sin quién cobró (nunca
    // PENDING + PAID: retendría el cupo).
    expect(b).toMatchObject({
      status: "CANCELLED",
      isOverbooked: false,
      paymentStatus: "PAID",
      copagoPaymentMethod: "MERCADO_PAGO",
      copagoCollectedById: null,
    });
    expect(await db.onlineCharge.findUniqueOrThrow({ where: { id: h.chargeId } })).toMatchObject({ status: "PAID", mpPaymentId: pid });
    const n = await notifs();
    expect(n.length).toBeGreaterThan(0);
    expect(n.every((x) => x.title === LATE_TITLE(5000))).toBe(true);
    expect(n[0].body).toContain(LATE_BODY);
    expect(n.map((x) => x.userId).sort()).toEqual([T.userId, sec.userId].sort());
    // Fuera de término no hace falta mirar el horario, y no hay turno que avisar al profesional (ni mail ni push).
    expect(spies.verdict).toBe(0);
    expect(spies.proNotify).toBe(0);
  });

  it("[CF4-MPW3][CF5-K1] dentro del plazo pero el horario lo tomó un turno del staff → sin turno (CANCELLED + PAID por Mercado Pago) + aviso", async () => {
    const h = await makeHold({ createdAgoMs: EXPIRED_AGO });
    const staff = await staffBooking(h.scheduledFor);
    expect(staff, JSON.stringify(staff)).toMatchObject({ ok: true });
    const pid = await payQuietly(h.prefId, onTime(h));
    expect(await hook(pid)).toMatchObject({ status: 200, body: { result: "applied" } });

    expect(await db.booking.findUniqueOrThrow({ where: { id: h.bookingId } })).toMatchObject({
      status: "CANCELLED", // TPX (H-MPW-1)
      isOverbooked: false,
      paymentStatus: "PAID", // CF5 (D-CF5-1)
      copagoPaymentMethod: "MERCADO_PAGO",
    });
    // El turno del staff que ganó el horario sigue igual (sin cobrar): la plata quedó en el cancelado, para imputar.
    const others = await db.booking.findMany({
      where: { tenantId: T.tenantId, scheduledFor: h.scheduledFor, id: { not: h.bookingId } },
      select: { status: true, paymentStatus: true },
    });
    expect(others).toEqual([{ status: "CONFIRMED", paymentStatus: "UNPAID" }]);
    expect((await db.onlineCharge.findUniqueOrThrow({ where: { id: h.chargeId } })).status).toBe("PAID");
    const n = await notifs();
    expect(n.map((x) => x.title)).toEqual([LATE_TITLE(5000)]);
    expect(n[0].body).toContain(LATE_BODY);
    expect(spies.verdict).toBe(1);
    expect(spies.proNotify).toBe(0);
  });

  it("[CF4-MPW3b] seña AUTHORIZED (retiene cupo) aprobada fuera de término → vuelve a «Por cobrar» y suelta el cupo, sin turno", async () => {
    const h = await makeHold({ createdAgoMs: EXPIRED_AGO, kind: "DEPOSIT", amountCents: 2000, paymentStatus: "AUTHORIZED", chargeStatus: "AUTHORIZED" });
    const pid = await payQuietly(h.prefId, late(h));
    expect(await hook(pid)).toMatchObject({ status: 200, body: { result: "applied" } });
    // PENDING + AUTHORIZED retenía el cupo sin plazo (TP-ZF1); con el pago resuelto tarde vuelve a UNPAID y deja de
    // retenerlo. La seña igual se suma (trigger de M18): queda para conciliar, como el cobro PAID.
    expect(await db.booking.findUniqueOrThrow({ where: { id: h.bookingId } })).toMatchObject({
      status: "CANCELLED", // TPX (H-MPW-1)
      paymentStatus: "UNPAID",
      onlineDepositCents: 2000,
    });
    expect((await db.onlineCharge.findUniqueOrThrow({ where: { id: h.chargeId } })).status).toBe("PAID");
    expect((await notifs()).map((n) => n.title)).toEqual([LATE_TITLE(2000)]);
    // El horario quedó libre para la agenda: un alta del staff entra normal (cupo 1).
    const s = await staffBooking(h.scheduledFor);
    expect(s.ok, JSON.stringify(s)).toBe(true);
    expect(spies.proNotify).toBe(0);
  });

  it("[CF4-MPW4] 10 rondas de webhook ∥ alta del staff con cupo 1 → nunca dos turnos activos en el cupo", async () => {
    const wins = { hold: 0, staff: 0 };
    for (let round = 0; round < 10; round++) {
      const h = await makeHold({ createdAgoMs: EXPIRED_AGO });
      const pid = await payQuietly(h.prefId, onTime(h));
      // El paciente del staff se crea antes: la carrera es solo webhook ∥ alta. En las rondas impares el webhook arranca
      // unos ms después, para que también gane el staff (sin eso el webhook ganaba siempre y la carrera era vacua).
      const staffPatient = await addPatient(db, T, { firstName: "Beto", lastName: "Staff" });
      const delayed = async () => {
        if (round % 2 === 1) await new Promise((r) => setTimeout(r, 60 + round * 40));
        return hook(pid);
      };
      const [w, s] = await Promise.all([delayed(), staffBooking(h.scheduledFor, staffPatient)]);
      expect(w.status, `ronda ${round}`).toBe(200);
      const rows = await db.booking.findMany({
        where: { tenantId: T.tenantId, scheduledFor: h.scheduledFor, status: { not: "CANCELLED" } },
        select: { id: true, status: true, isOverbooked: true },
      });
      const confirmed = rows.filter((r) => r.status === "CONFIRMED");
      expect(confirmed, `ronda ${round}`).toHaveLength(1);
      expect(rows.some((r) => r.isOverbooked), `ronda ${round}`).toBe(false);
      // Uno de los dos ganó: o el pago confirmó la reserva (y el staff recibió el aviso de cupo), o entró el staff (y la
      // reserva quedó CANCELLED con el cobro PAID, TPX/H-MPW-1).
      const holdWon = confirmed[0].id === h.bookingId;
      expect(s.ok, `ronda ${round}`).toBe(!holdWon);
      expect((await db.onlineCharge.findUniqueOrThrow({ where: { id: h.chargeId } })).status).toBe("PAID");
      if (holdWon) wins.hold++;
      else wins.staff++;
    }
    // No vacuo: se probaron los dos órdenes.
    expect(wins.hold, JSON.stringify(wins)).toBeGreaterThan(0);
    expect(wins.staff, JSON.stringify(wins)).toBeGreaterThan(0);
  }, 180_000);

  it("[CF4-MPW5] reserva todavía vigente → confirma sin la query de ocupación", async () => {
    const h = await makeHold({ createdAgoMs: 2 * MIN });
    const pid = await payQuietly(h.prefId, new Date());
    expect(await hook(pid)).toMatchObject({ status: 200, body: { result: "applied" } });
    expect((await db.booking.findUniqueOrThrow({ where: { id: h.bookingId } })).status).toBe("CONFIRMED");
    expect(spies.verdict).toBe(0);
    expect(spies.proNotify).toBe(1);
  });

  // ── C.c: turno muerto + pago ────────────────────────────────────────────────────────────────────────────────────

  it("[CF4-MPW6] turno CANCELLED + cobro completo AUTHORIZED aprobado → PAID (Mercado Pago), sigue CANCELLED", async () => {
    const h = await makeHold({ createdAgoMs: 2 * MIN, bookingStatus: "CANCELLED", paymentStatus: "AUTHORIZED", chargeStatus: "AUTHORIZED" });
    const pid = await payQuietly(h.prefId, new Date());
    expect(await hook(pid)).toMatchObject({ status: 200, body: { result: "applied" } });
    expect(await db.booking.findUniqueOrThrow({ where: { id: h.bookingId } })).toMatchObject({
      status: "CANCELLED",
      paymentStatus: "PAID",
      copagoPaymentMethod: "MERCADO_PAGO",
      copagoCollectedById: null,
    });
    const n = await notifs();
    expect(n[0].title).toBe(`Pago de un turno cancelado · ${formatARS(5000)}`);
    // CF5 (MPW): `deadPaidBody` (la app ya imputa y reintegra); antes «si corresponde, reintegralo desde Mercado Pago».
    expect(n[0].body?.endsWith("El turno no se reactivó. Imputalo a otro turno del paciente o reintegralo desde Cobros.")).toBe(true);
    expect(spies.proNotify).toBe(0);
  });

  it("[CF4-MPW7] turno CANCELLED + seña del turnero AUTHORIZED aprobada → «Por cobrar» (UNPAID)", async () => {
    const h = await makeHold({
      createdAgoMs: 2 * MIN,
      kind: "DEPOSIT",
      amountCents: 2000,
      bookingStatus: "CANCELLED",
      paymentStatus: "AUTHORIZED",
      chargeStatus: "AUTHORIZED",
    });
    const pid = await payQuietly(h.prefId, new Date());
    expect(await hook(pid)).toMatchObject({ status: 200 });
    expect(await db.booking.findUniqueOrThrow({ where: { id: h.bookingId } })).toMatchObject({
      status: "CANCELLED",
      paymentStatus: "UNPAID",
      copagoPaymentMethod: null,
    });
    expect((await db.onlineCharge.findUniqueOrThrow({ where: { id: h.chargeId } })).status).toBe("PAID");
  });

  it("[CF4-MPW8] turno CANCELLED pagado completo y después reintegrado → REFUNDED", async () => {
    const h = await makeHold({ createdAgoMs: 2 * MIN, bookingStatus: "CANCELLED" });
    const pid = await payQuietly(h.prefId, new Date());
    await hook(pid);
    expect((await db.booking.findUniqueOrThrow({ where: { id: h.bookingId } })).paymentStatus).toBe("PAID");
    const r = await payFake(h.prefId, "refunded");
    expect(r.webhookResult).toBe("applied");
    expect(await db.booking.findUniqueOrThrow({ where: { id: h.bookingId } })).toMatchObject({
      status: "CANCELLED",
      paymentStatus: "REFUNDED",
      copagoPaymentMethod: "MERCADO_PAGO",
    });
    expect((await db.onlineCharge.findUniqueOrThrow({ where: { id: h.chargeId } })).status).toBe("REFUNDED");
  });
});

// ── C.d: deleteTenantDeep con un cobro de un consultorio ajeno ──────────────────────────────────────────────────────

describe.skipIf(!RUN)("[CF4-MPW9] deleteTenantDeep y cobros de planes ajenos", () => {
  let db: PrismaClient;

  beforeAll(async () => {
    db = ownerClient();
  });
  afterAll(async () => {
    await db?.$disconnect();
  });

  it("[CF4-MPW9] plan ajeno que apunta a este consultorio, con un turno que tiene OnlineCharge → se borra sin 23503", async () => {
    const A = await createEphemeralTenant(db);
    const B = await createEphemeralTenant(db);
    let aGone = false;
    try {
      const accB = await connectFakeAccount(db, B, {});
      const patB = await addPatient(db, B);
      // Plan de B que apunta al servicio de A (las FKs simples de TreatmentProgram lo permiten: fixture de los tests
      // que prueban que el motor lo rechaza). Es lo que la rama de «programas ajenos» de `deleteTenantDeep` borra.
      const prog = await db.treatmentProgram.create({
        data: { tenantId: B.tenantId, patientId: patB, title: "Plan ajeno", startDate: new Date(), serviceId: A.serviceId },
      });
      // Booking_plan_link_check: un turno de plan lleva su sesión (cascadea del plan).
      const ses = await db.session.create({
        data: { programId: prog.id, practitionerId: B.practitionerId, index: 1, scheduledFor: new Date(Date.now() + 9 * 86_400_000) },
      });
      const bk = await db.booking.create({
        data: {
          sessionId: ses.id,
          tenantId: B.tenantId,
          practitionerId: B.practitionerId,
          serviceId: B.serviceId,
          patientId: patB,
          programId: prog.id,
          scheduledFor: new Date(Date.now() + 9 * 86_400_000),
          durationMin: 45,
          idempotencyKey: randomUUID(),
        },
      });
      await db.onlineCharge.create({
        data: {
          tenantId: B.tenantId,
          origin: "LINK",
          kind: "FULL",
          mpAccountId: accB.accountId,
          practitionerId: B.practitionerId,
          patientId: patB,
          bookingId: bk.id,
          amountCents: 5000,
          copagoBasisCents: 5000,
          concept: "Sesión",
          publicToken: randomBytes(16).toString("base64url"),
          createdByUserId: B.userId,
          expiresAt: new Date(Date.now() + 86_400_000),
          idempotencyKey: `link:${randomUUID()}`,
        },
      });
      await deleteTenantDeep(db, A.tenantId);
      aGone = true;
      expect(await db.tenant.findUnique({ where: { id: A.tenantId } })).toBeNull();
      expect(await db.booking.findUnique({ where: { id: bk.id } })).toBeNull();
    } finally {
      if (!aGone) await A.cleanup().catch(() => undefined);
      await B.cleanup();
    }
  });
});
