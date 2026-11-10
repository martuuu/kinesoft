/**
 * [CF5-MPW] Consumidor del webhook de Mercado Pago y reintegros (CF5 MON-W2, sesión MPW; diseño
 * `wip-20/cf5-design-mon.md` §3.2 `consume.ts` / `online-charge-refund-internal.ts`, §4 orden de locks, §6 MPW1..8).
 *
 * Por la RUTA REAL: `POST` de `app/api/webhooks/mercadopago/route.ts` → `consumeConnectWebhook` → GET del pago contra el
 * MP FALSO (C-TP12) → Postgres (guard y trigger de M18/M26 reales, locks reales). El reintegro automático hace el POST
 * real a `/v1/payments/:id/refunds` del fake, que POSTea el webhook firmado del reintegro a la misma ruta ANTES de
 * responder (determinístico; en MP llega después). Lo único reemplazado es lo externo (red de MP, rate limit), un ESPÍA
 * sobre `lateConfirmVerdictInTx` (envuelve al símbolo real) y el listener de `query` de `@/lib/db` para contar sentencias.
 *
 * Los tres roles: `test:integration` (kinesoft_app), `:owner` y `:service` (el consumidor siempre va por service).
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});
vi.mock("@/lib/rate-limit", () => ({
  rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }),
}));
const spies = vi.hoisted(() => ({ verdict: 0 }));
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

import { randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { POST } from "@/app/api/webhooks/mercadopago/route";
import { logger } from "@/lib/logger";
import { PENDING_PUBLIC_HOLD_MS } from "@/lib/booking-capacity";
import { collectedGroupsInTx } from "@/lib/caja-internal";
import { formatARS } from "@/lib/format";
import { mpFetch } from "@/lib/mp-connect/http";
import { consumeConnectWebhook } from "@/lib/mp-connect/consume";
import { runMpConnectMaintenance } from "@/lib/mp-connect/cron-internal";
import { buildChargePreference, connectNotificationUrl } from "@/lib/mp-connect/preference";
import { signMpNotification } from "@/lib/mp-connect/signature";
import { chargeFlagsOf, chargeNoticesOf, type OnlineChargeRow } from "@/lib/online-charges-view";
import { ONLINE_PAYMENT_NOTIFICATION_COPY as N } from "@/lib/online-payments-copy";
import { ONLINE_PAYMENTS_AUDIT } from "@/lib/online-payments-types";
import { duplicateRefundKey } from "@/lib/online-charge-refund-internal";
import { measure } from "@/tests/helpers/query-counter";
import {
  connectFakeAccount,
  fakeMpFailNext,
  fakeMpGetPayment,
  fakeMpRefunds,
  fakeMpRevokeApp,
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
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const HOOK_URL = `${FAKE_APP_URL}/api/webhooks/mercadopago`;
const MIN = 60_000;

describe.skipIf(!RUN)("[CF5-MPW] webhook: turno efectivo, respaldo de bloqueos, banderas y reintegro de duplicados", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let acc: FakeAccount;
  let fake: InstalledFakeMp | null = null;
  let slot = 0;
  /** Espía opcional del webhook: corre ANTES de pasarle el request a la ruta real (p. ej. leer el estado intermedio). */
  let onHook: ((paymentId: string) => Promise<void>) | null = null;

  const routeWithSpy = async (req: Request) => {
    const id = new URL(req.url).searchParams.get("data.id");
    if (onHook && id) await onHook(id);
    return POST(req);
  };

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
    onHook = null;
    T = await createEphemeralTenant(db);
    acc = await connectFakeAccount(db, T, {});
    fake = installFakeMp({ webhook: routeWithSpy, reset: false });
  });
  afterEach(async () => {
    fake?.uninstall();
    fake = null;
    await T?.cleanup();
  });

  /** Un día distinto por llamada (sin choques entre tests del mismo tenant), 13:00 UTC = 10:00 AR. */
  function nextSlot(): Date {
    slot += 1;
    const d = new Date(Date.now() + (3 + slot) * 86_400_000);
    d.setUTCHours(13, 0, 0, 0);
    return d;
  }

  async function preferenceFor(chargeId: string, amountCents: number, scheduledFor: Date, mode: "REQUIRED" | "LINK"): Promise<string> {
    const body = buildChargePreference({
      charge: { id: chargeId, amountCents, scheduledFor },
      tenantName: "Consultorio de prueba",
      mode,
      notificationUrl: connectNotificationUrl(FAKE_APP_URL, acc.webhookRef),
      backUrls: { success: `${FAKE_APP_URL}/ok`, failure: `${FAKE_APP_URL}/ko`, pending: `${FAKE_APP_URL}/pend` },
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    const r = await mpFetch("/checkout/preferences", { token: acc.accessToken, method: "POST", body });
    if (!r.ok) throw new Error("no se creó la preferencia en el fake");
    const pref = r.json as { id: string; init_point: string };
    await db.onlineCharge.update({ where: { id: chargeId }, data: { preferenceId: pref.id, checkoutUrl: pref.init_point } });
    return pref.id;
  }

  type Hold = { chargeId: string; bookingId: string; patientId: string; prefId: string; scheduledFor: Date; createdAt: Date };

  /** Reserva temporal del turnero (PENDING, key `pub:`) con su cobro TURNERO ACTIVE y la preferencia en el fake. */
  async function makeHold(o: { createdAgoMs: number; kind?: "FULL" | "DEPOSIT"; amountCents?: number }): Promise<Hold> {
    const kind = o.kind ?? "FULL";
    const amountCents = o.amountCents ?? 5000;
    const patientId = await addPatient(db, T, { firstName: "Ana", lastName: "Pérez" });
    const scheduledFor = nextSlot();
    const createdAt = new Date(Date.now() - o.createdAgoMs);
    const b = await db.booking.create({
      data: {
        tenantId: T.tenantId,
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        patientId,
        scheduledFor,
        durationMin: 45,
        status: "PENDING",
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
    const prefId = await preferenceFor(charge.id, amountCents, scheduledFor, "REQUIRED");
    return { chargeId: charge.id, bookingId: b.id, patientId, prefId, scheduledFor, createdAt };
  }

  /** Link de pago de un turno (origen: el turno `bookingId`). */
  async function makeLink(o: { patientId: string; bookingId: string; kind: "FULL" | "DEPOSIT"; amountCents: number }) {
    const charge = await db.onlineCharge.create({
      data: {
        tenantId: T.tenantId,
        origin: "LINK",
        kind: o.kind,
        mpAccountId: acc.accountId,
        practitionerId: T.practitionerId,
        patientId: o.patientId,
        bookingId: o.bookingId,
        amountCents: o.amountCents,
        copagoBasisCents: o.kind === "FULL" ? o.amountCents : null,
        concept: "Sesión de kinesiología",
        publicToken: randomBytes(16).toString("base64url"),
        createdByUserId: T.userId,
        expiresAt: new Date(Date.now() + 86_400_000),
        idempotencyKey: `link:${randomUUID()}`,
      },
    });
    const prefId = await preferenceFor(charge.id, o.amountCents, new Date(), "LINK");
    return { chargeId: charge.id, prefId };
  }

  async function booking(patientId: string, o: { status: "CONFIRMED" | "CANCELLED"; copagoCents?: number }) {
    return db.booking.create({
      data: {
        tenantId: T.tenantId,
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        patientId,
        scheduledFor: nextSlot(),
        durationMin: 45,
        status: o.status,
        copagoCents: o.copagoCents ?? 5000,
        idempotencyKey: `test-${randomUUID()}`,
      },
    });
  }

  /** Paga en el fake SIN notificar (el webhook llega después, aparte) y fija el `date_approved` del GET. */
  async function payQuietly(prefId: string, approvedAt: Date, amountCents?: number): Promise<string> {
    fake!.uninstall();
    fake = installFakeMp({ reset: false, webhook: async () => new Response("{}", { status: 200 }) });
    const p = await payFake(prefId, "approved", amountCents ? { amountCents } : {});
    fake.uninstall();
    fake = installFakeMp({ webhook: routeWithSpy, reset: false });
    fakeMpGetPayment(p.paymentId)!.approvedAt = approvedAt.toISOString();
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
    db.notification.findMany({
      where: { tenantId: T.tenantId, kind: "PAYMENT_RECEIVED" },
      select: { userId: true, title: true, body: true },
      orderBy: { createdAt: "asc" },
    });
  const raw = async (chargeId: string) =>
    (await db.onlineCharge.findUniqueOrThrow({ where: { id: chargeId }, select: { rawPayload: true } })).rawPayload as Record<string, any>;

  const EXPIRED_AGO = PENDING_PUBLIC_HOLD_MS + 20 * MIN;

  // ── MPW1: pago FULL fuera de término (D-CF5-1) ─────────────────────────────────────────────────────────────────

  it("[CF5-MPW1] FULL fuera de término → CANCELLED + PAID por Mercado Pago, Caja lo cuenta una vez, aviso nuevo y `flags.lapsed = late`", async () => {
    const h = await makeHold({ createdAgoMs: EXPIRED_AGO });
    const pid = await payQuietly(h.prefId, new Date(h.createdAt.getTime() + PENDING_PUBLIC_HOLD_MS + 5 * MIN));
    expect(await hook(pid)).toMatchObject({ status: 200, body: { result: "applied" } });

    expect(await db.booking.findUniqueOrThrow({ where: { id: h.bookingId } })).toMatchObject({
      status: "CANCELLED",
      paymentStatus: "PAID",
      copagoPaymentMethod: "MERCADO_PAGO",
      copagoCollectedById: null,
    });
    expect((await raw(h.chargeId)).flags).toEqual({ lapsed: "late" });
    // Caja: el cobro online entra una vez; la rama manual excluye el copago de Mercado Pago sin quién cobró.
    const groups = await db.$transaction((tx) =>
      collectedGroupsInTx(tx, T.tenantId, { start: new Date(Date.now() - 86_400_000), end: new Date(Date.now() + 86_400_000) }, { includeInsurer: false })
    );
    expect(groups.reduce((a, g) => a + g.amountCents, 0)).toBe(5000);
    expect(groups.map((g) => g.source)).toEqual(["online"]);
    const n = await notifs();
    expect(n.map((x) => x.title)).toEqual(n.map(() => N.lateHoldTitle(formatARS(5000))));
    expect(n[0].body).toContain("· Ana Pérez. ");
    expect(n[0].body?.endsWith(N.lateHoldBody)).toBe(true);
  });

  // ── MPW2/3: respaldo de bloqueos con la reserva todavía reteniendo el cupo (D-CF5-9/11) ─────────────────────────

  it("[CF5-MPW2] reserva vigente + bloqueo creado mientras paga + pago a tiempo → sin turno, `lapsed = blocked`, aviso «horario bloqueado», +2 sentencias", async () => {
    const h = await makeHold({ createdAgoMs: 2 * MIN });
    // El bloqueo entra por fuera de `createTimeBlock` (que desde BLK anula la reserva): es justo el caso del respaldo.
    await db.timeBlock.create({
      data: {
        tenantId: T.tenantId,
        practitionerId: T.practitionerId,
        startsAt: new Date(h.scheduledFor.getTime() - 30 * MIN),
        endsAt: new Date(h.scheduledFor.getTime() + 2 * 60 * MIN),
        createdById: T.userId,
      },
    });
    const pid = await payQuietly(h.prefId, new Date());
    const { result, m } = await measure(() => hook(pid));
    expect(result).toMatchObject({ status: 200, body: { result: "applied" } });

    expect(await db.booking.findUniqueOrThrow({ where: { id: h.bookingId } })).toMatchObject({
      status: "CANCELLED",
      paymentStatus: "PAID",
      copagoPaymentMethod: "MERCADO_PAGO",
    });
    expect(await db.onlineCharge.findUniqueOrThrow({ where: { id: h.chargeId } })).toMatchObject({ status: "PAID" });
    expect((await raw(h.chargeId)).flags).toEqual({ lapsed: "blocked" });
    // Con la reserva vigente no se corre el veredicto de ocupación: solo el respaldo (bloqueos + excepciones = 2).
    expect(spies.verdict).toBe(0);
    expect(m.statements).toBeGreaterThan(0);
    expect(blockQueries()).toEqual({ timeBlock: 1, scheduleException: 1 });
    const n = await notifs();
    expect(n.length).toBeGreaterThan(0);
    expect(n.every((x) => x.title === N.blockedHoldTitle(formatARS(5000)))).toBe(true);
    expect(n[0].body?.endsWith(N.blockedHoldBody)).toBe(true);
  });

  it("[CF5-MPW3] ídem con un día CERRADO (excepción del profesional) → sin turno, `lapsed = blocked`", async () => {
    const h = await makeHold({ createdAgoMs: 2 * MIN });
    await db.scheduleException.create({
      data: {
        tenantId: T.tenantId,
        practitionerId: T.practitionerId,
        date: new Date(`${h.scheduledFor.toISOString().slice(0, 10)}T00:00:00.000Z`),
        kind: "CLOSED",
        createdById: T.userId,
      },
    });
    const pid = await payQuietly(h.prefId, new Date());
    expect(await hook(pid)).toMatchObject({ status: 200, body: { result: "applied" } });
    expect((await db.booking.findUniqueOrThrow({ where: { id: h.bookingId } })).status).toBe("CANCELLED");
    expect((await raw(h.chargeId)).flags).toEqual({ lapsed: "blocked" });
    expect((await notifs())[0].title).toBe(N.blockedHoldTitle(formatARS(5000)));
  });

  it("[CF5-MPW3] control: reserva vigente sin bloqueo → CONFIRMED (el respaldo no frena lo libre)", async () => {
    const h = await makeHold({ createdAgoMs: 2 * MIN });
    const pid = await payQuietly(h.prefId, new Date());
    expect(await hook(pid)).toMatchObject({ status: 200, body: { result: "applied" } });
    expect((await db.booking.findUniqueOrThrow({ where: { id: h.bookingId } })).status).toBe("CONFIRMED");
    expect((await raw(h.chargeId)).flags).toBeUndefined();
  });

  it("[CF5-MPW3] reserva anulada por un bloqueo (`slot_blocked`) que igual se paga → PAID, turno sigue CANCELLED, aviso «horario bloqueado»", async () => {
    const h = await makeHold({ createdAgoMs: 2 * MIN });
    // Lo que deja BLK (D-CF5-9): la reserva CANCELLED y su cobro CANCELLED con el motivo.
    await db.booking.update({ where: { id: h.bookingId }, data: { status: "CANCELLED" } });
    await db.onlineCharge.update({
      where: { id: h.chargeId },
      data: { status: "CANCELLED", cancelledAt: new Date(), cancelReason: "slot_blocked" },
    });
    const pid = await payQuietly(h.prefId, new Date());
    expect(await hook(pid)).toMatchObject({ status: 200, body: { result: "applied" } });
    expect(await db.booking.findUniqueOrThrow({ where: { id: h.bookingId } })).toMatchObject({ status: "CANCELLED", paymentStatus: "PAID" });
    const n = await notifs();
    expect(n[0].title).toBe(N.blockedHoldTitle(formatARS(5000)));
    expect(n[0].body?.endsWith(N.blockedHoldBody)).toBe(true);
  });

  // ── MPW4: cobro imputado → el efecto cae en el turno destino ────────────────────────────────────────────────────

  /** Pago FULL de un turno cancelado, imputado a otro turno vivo (lo que deja IMP: origen sin pagar, destino PAID MP). */
  async function imputedFull() {
    const patientId = await addPatient(db, T, { firstName: "Ana", lastName: "Pérez" });
    const source = await booking(patientId, { status: "CANCELLED" });
    const target = await booking(patientId, { status: "CONFIRMED" });
    const link = await makeLink({ patientId, bookingId: source.id, kind: "FULL", amountCents: 5000 });
    const pay = await payFake(link.prefId, "approved");
    expect(pay.webhookResult).toBe("applied");
    await db.$transaction(async (tx) => {
      await tx.booking.update({ where: { id: source.id }, data: { paymentStatus: "UNPAID", copagoPaymentMethod: null } });
      await tx.onlineCharge.update({
        where: { id: link.chargeId },
        data: { imputedBookingId: target.id, imputedKind: "FULL", imputedAt: new Date(), imputedByUserId: T.userId },
      });
      await tx.booking.update({
        where: { id: target.id },
        data: { paymentStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO", copagoCollectedById: null },
      });
    });
    return { patientId, source, target, link, paymentId: pay.paymentId };
  }

  it("[CF5-MPW4] FULL imputado y reintegrado en MP → destino REFUNDED, origen intacto", async () => {
    const f = await imputedFull();
    const srcBefore = await db.booking.findUniqueOrThrow({ where: { id: f.source.id } });
    const r = await payFake(f.link.prefId, "refunded");
    expect(r.webhookResult).toBe("applied");
    expect((await db.onlineCharge.findUniqueOrThrow({ where: { id: f.link.chargeId } })).status).toBe("REFUNDED");
    expect(await db.booking.findUniqueOrThrow({ where: { id: f.target.id } })).toMatchObject({
      paymentStatus: "REFUNDED",
      copagoPaymentMethod: "MERCADO_PAGO",
    });
    const srcAfter = await db.booking.findUniqueOrThrow({ where: { id: f.source.id } });
    expect(srcAfter).toMatchObject({ status: "CANCELLED", paymentStatus: "UNPAID", copagoPaymentMethod: null });
    expect(srcAfter.updatedAt.getTime()).toBe(srcBefore.updatedAt.getTime());
  });

  it("[CF5-MPW4] seña imputada con contracargo → baja la seña del DESTINO (trigger de M26), el origen no se toca", async () => {
    const patientId = await addPatient(db, T, { firstName: "Ana", lastName: "Pérez" });
    const source = await booking(patientId, { status: "CANCELLED" });
    const target = await booking(patientId, { status: "CONFIRMED" });
    const link = await makeLink({ patientId, bookingId: source.id, kind: "DEPOSIT", amountCents: 2000 });
    const pay = await payFake(link.prefId, "approved");
    expect(pay.webhookResult).toBe("applied");
    await db.onlineCharge.update({
      where: { id: link.chargeId },
      data: { imputedBookingId: target.id, imputedKind: "DEPOSIT", imputedAt: new Date(), imputedByUserId: T.userId },
    });
    expect((await db.booking.findUniqueOrThrow({ where: { id: target.id } })).onlineDepositCents).toBe(2000);
    expect((await db.booking.findUniqueOrThrow({ where: { id: source.id } })).onlineDepositCents).toBe(0);
    const srcBefore = await db.booking.findUniqueOrThrow({ where: { id: source.id } });

    (fakeMpGetPayment(pay.paymentId) as { status: string }).status = "charged_back";
    expect(await hook(pay.paymentId)).toMatchObject({ status: 200, body: { result: "applied" } });
    expect((await db.onlineCharge.findUniqueOrThrow({ where: { id: link.chargeId } })).status).toBe("REFUNDED");
    expect((await db.booking.findUniqueOrThrow({ where: { id: target.id } })).onlineDepositCents).toBe(0);
    const srcAfter = await db.booking.findUniqueOrThrow({ where: { id: source.id } });
    expect(srcAfter.onlineDepositCents).toBe(0);
    expect(srcAfter.updatedAt.getTime()).toBe(srcBefore.updatedAt.getTime());
    expect((await notifs()).map((x) => x.title)).toContain(N.disputeTitle(formatARS(2000)));
  });

  it("[CF5-MPW4] relock: se imputa MIENTRAS el webhook espera el turno de origen → relee y el reintegro cae en el destino", async () => {
    const patientId = await addPatient(db, T, { firstName: "Ana", lastName: "Pérez" });
    const source = await booking(patientId, { status: "CANCELLED" });
    const target = await booking(patientId, { status: "CONFIRMED" });
    const link = await makeLink({ patientId, bookingId: source.id, kind: "FULL", amountCents: 5000 });
    const pay = await payFake(link.prefId, "approved");
    expect(pay.webhookResult).toBe("applied");
    // Reintegro hecho en MP (sin notificar todavía): el webhook va a leer el cobro SIN imputar y bloquear el origen.
    fakeMpGetPayment(pay.paymentId)!.status = "refunded";
    fakeMpGetPayment(pay.paymentId)!.refundedCents = 5000;

    const info = vi.spyOn(logger, "info");
    let pending: Promise<{ status: number; body: { result: string } }> | null = null;
    await db.$transaction(
      async (tx) => {
        // La imputación de IMP toma origen y destino (id asc) y después el cobro; acá el origen alcanza para frenar al webhook.
        await tx.$queryRaw`SELECT "id" FROM "Booking" WHERE "id" = ${source.id} FOR UPDATE`;
        const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        pending = hook(pay.paymentId);
        await waitBlockedBy(pid);
        await tx.booking.update({ where: { id: source.id }, data: { paymentStatus: "UNPAID", copagoPaymentMethod: null } });
        await tx.onlineCharge.update({
          where: { id: link.chargeId },
          data: { imputedBookingId: target.id, imputedKind: "FULL", imputedAt: new Date(), imputedByUserId: T.userId },
        });
        await tx.booking.update({ where: { id: target.id }, data: { paymentStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO" } });
      },
      { timeout: 20_000 }
    );
    expect(await pending!).toMatchObject({ status: 200, body: { result: "applied" } });
    expect((await db.onlineCharge.findUniqueOrThrow({ where: { id: link.chargeId } })).status).toBe("REFUNDED");
    expect((await db.booking.findUniqueOrThrow({ where: { id: target.id } })).paymentStatus).toBe("REFUNDED");
    expect(await db.booking.findUniqueOrThrow({ where: { id: source.id } })).toMatchObject({ paymentStatus: "UNPAID" });
    // El relock pasó de verdad (si no, el test no probó la carrera).
    expect(info.mock.calls.filter(([ev]) => ev === "mp_connect.webhook.relock").map(([, d]) => (d as { reason: string }).reason)).toEqual([
      "effective_booking",
    ]);
    info.mockRestore();
  });

  /** Espera a que alguna sesión quede bloqueada por `pid` (la tx del test): la carrera ocurrió de verdad. */
  async function waitBlockedBy(pid: number, timeoutMs = 10_000) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      const [{ n }] = await db.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))`;
      if (n > 0) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error("el webhook nunca quedó esperando el lock del turno");
  }

  // ── MPW5/6: pago duplicado de MP → reintegro automático (D-CF5-8) ──────────────────────────────────────────────

  /** Turno del turnero pagado (CONFIRMED + PAID) con la preferencia todavía abierta (el vencimiento falló). */
  async function paidWithOpenPreference() {
    const h = await makeHold({ createdAgoMs: 2 * MIN });
    fakeMpFailNext("preference.update", 500);
    const first = await payFake(h.prefId, "approved");
    expect(first.webhookResult).toBe("applied");
    expect((await db.booking.findUniqueOrThrow({ where: { id: h.bookingId } })).status).toBe("CONFIRMED");
    return { h, first: first.paymentId };
  }

  it("[CF5-MPW5] segundo pago aprobado → se reintegra solo (requested → done), `flags.duplicate`; tres webhooks a la vez = UN reintegro", async () => {
    const { h, first } = await paidWithOpenPreference();
    const dup = await payQuietly(h.prefId, new Date());
    // El webhook del reintegro (lo manda el fake ANTES de responder el POST) ve la entrada `requested`.
    const seenStates: string[] = [];
    onHook = async (id) => {
      if (id !== dup) return;
      const d = ((await raw(h.chargeId)).duplicates ?? [])[0];
      if (d) seenStates.push(d.refund.state);
    };
    const results = await Promise.all([hook(dup), hook(dup), hook(dup)]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(results.map((r) => r.body.result).sort()).toEqual(["applied", "replay", "replay"]);

    const refunds = fakeMpRefunds();
    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({ paymentId: dup });
    expect(fakeMpGetPayment(dup)!.status).toBe("refunded");
    expect(seenStates).toContain("requested");

    const c = await db.onlineCharge.findUniqueOrThrow({ where: { id: h.chargeId } });
    expect(c).toMatchObject({ status: "PAID", mpPaymentId: first });
    const p = c.rawPayload as Record<string, any>;
    expect(p.flags).toEqual({ duplicate: true });
    expect(p.duplicates).toHaveLength(1);
    expect(p.duplicates[0]).toMatchObject({ paymentId: dup, amountCents: 5000, refund: { state: "done", key: duplicateRefundKey(h.chargeId, dup) } });
    expect(chargeFlagsOf(p, { mpPaymentId: c.mpPaymentId })).toMatchObject({ duplicate: true, duplicateRefund: "done", refundedCents: 0 });
    // El turno no se toca (sigue cobrado por el primer pago).
    expect(await db.booking.findUniqueOrThrow({ where: { id: h.bookingId } })).toMatchObject({ status: "CONFIRMED", paymentStatus: "PAID" });
    const n = await notifs();
    expect(n.map((x) => x.title)).toContain(N.duplicateRefundedTitle(formatARS(5000)));
    expect(n.find((x) => x.title === N.duplicateRefundedTitle(formatARS(5000)))!.body?.endsWith(N.duplicateRefundedBody)).toBe(true);
    expect(await db.auditEvent.count({ where: { tenantId: T.tenantId, action: ONLINE_PAYMENTS_AUDIT.onlineChargeDuplicateRefund } })).toBe(1);

    // Replays después y el barrido del cron: nada nuevo.
    expect((await hook(dup)).body.result).toBe("replay");
    await runMpConnectMaintenance(new Date(), 8_000, { tenantIds: [T.tenantId] });
    expect(fakeMpRefunds()).toHaveLength(1);
  });

  it("[CF5-MPW5] el reintegro de OTRO pago no reintegra el cobro ni dispara otro automático (turno ya cobrado a mano = aviso, sin automático)", async () => {
    const patientId = await addPatient(db, T, { firstName: "Ana", lastName: "Pérez" });
    const b = await booking(patientId, { status: "CONFIRMED" });
    await db.booking.update({
      where: { id: b.id },
      data: { paymentStatus: "PAID", copagoPaymentMethod: "CASH", copagoCollectedById: T.userId, copagoPaidAt: new Date() },
    });
    const link = await makeLink({ patientId, bookingId: b.id, kind: "FULL", amountCents: 5000 });
    expect((await payFake(link.prefId, "approved")).webhookResult).toBe("applied");
    const p = await raw(link.chargeId);
    expect(p.flags).toEqual({ duplicate: true });
    expect(p.duplicates).toBeUndefined();
    expect(fakeMpRefunds()).toHaveLength(0);
    const n = await notifs();
    expect(n[0].title).toBe(N.duplicateTitle(formatARS(5000)));
    expect(n[0].body?.endsWith(N.duplicateBody)).toBe(true);
  });

  it("[CF5-MPW6] el reintegro automático falla (5xx) → `failed` + aviso «no pudimos»; el cron reintenta con la MISMA clave y queda `done`", async () => {
    const { h } = await paidWithOpenPreference();
    const dup = await payQuietly(h.prefId, new Date());
    fakeMpFailNext("refund", 500);
    expect(await hook(dup)).toMatchObject({ status: 200, body: { result: "applied" } });

    let p = await raw(h.chargeId);
    expect(p.duplicates[0].refund).toMatchObject({ state: "failed", error: "network", key: duplicateRefundKey(h.chargeId, dup) });
    expect(chargeFlagsOf(p).duplicateRefund).toBe("failed");
    expect(fakeMpRefunds()).toHaveLength(0);
    let n = await notifs();
    const failed = n.find((x) => x.title === N.duplicateTitle(formatARS(5000)));
    expect(failed?.body?.endsWith(N.duplicateRefundFailedBody)).toBe(true);

    const r = await runMpConnectMaintenance(new Date(), 8_000, { tenantIds: [T.tenantId] });
    expect(r.errors).toBe(0);
    const refunds = fakeMpRefunds();
    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({ paymentId: dup });
    p = await raw(h.chargeId);
    expect(p.duplicates[0].refund).toMatchObject({ state: "done", key: duplicateRefundKey(h.chargeId, dup) });
    expect(p.duplicates[0].refund.error).toBeUndefined();
    n = await notifs();
    expect(n.map((x) => x.title)).toContain(N.duplicateRefundedTitle(formatARS(5000)));
    // Una segunda corrida no hace nada.
    await runMpConnectMaintenance(new Date(), 8_000, { tenantIds: [T.tenantId] });
    expect(fakeMpRefunds()).toHaveLength(1);
  });

  // ── MPW7: monto distinto ─────────────────────────────────────────────────────────────────────────────────────

  it("[CF5-MPW7] pago con monto distinto → cobro sin cambiar, `flags.amountMismatch` escrito y el chip «Monto distinto» sale de la bandera", async () => {
    const h = await makeHold({ createdAgoMs: 2 * MIN });
    const pid = await payQuietly(h.prefId, new Date(), 100);
    expect(await hook(pid)).toMatchObject({ status: 200, body: { result: "mismatch" } });
    const c = await db.onlineCharge.findUniqueOrThrow({ where: { id: h.chargeId } });
    expect(c).toMatchObject({ status: "ACTIVE", paidAmountCents: null });
    expect((c.rawPayload as Record<string, any>).flags).toEqual({ amountMismatch: true });
    const flags = chargeFlagsOf(c.rawPayload, { mpPaymentId: c.mpPaymentId });
    expect(flags.amountMismatch).toBe(true);
    // Sin la bandera, un cobro no PAID no tiene `paidAmountCents` para comparar: el chip no salía (F3).
    const row = { status: c.status, amountCents: c.amountCents, paidAmountCents: null, mpStatus: null, mpStatusDetail: null, cancelledAt: null, cancelReason: null, flags } as unknown as OnlineChargeRow;
    expect(chargeNoticesOf(row)).toContain("amount-mismatch");
    expect(chargeNoticesOf({ ...row, flags: chargeFlagsOf(null) })).not.toContain("amount-mismatch");
  });

  // ── MPW8: REAUTH con source «webhook» ────────────────────────────────────────────────────────────────────────

  it("[CF5-MPW8] app revocada en MP → el webhook marca REAUTH con `source: webhook` (audit), avisa una vez y responde 503", async () => {
    const h = await makeHold({ createdAgoMs: 2 * MIN });
    const pid = await payQuietly(h.prefId, new Date());
    fakeMpRevokeApp(acc.mpUserId);
    expect((await hook(pid)).status).toBe(503);
    expect((await db.mpAccount.findUniqueOrThrow({ where: { id: acc.accountId } })).status).toBe("REAUTH_REQUIRED");
    const audits = await db.auditEvent.findMany({
      where: { tenantId: T.tenantId, action: ONLINE_PAYMENTS_AUDIT.mpAccountReauthRequired },
      select: { payload: true },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0].payload).toMatchObject({ accountId: acc.accountId, source: "webhook" });
    expect(await db.notification.count({ where: { tenantId: T.tenantId, kind: "SYSTEM" } })).toBe(1);
    // Nada se escribió en el cobro: MP reintenta cuando el Titular reconecte.
    expect((await db.onlineCharge.findUniqueOrThrow({ where: { id: h.chargeId } })).status).toBe("ACTIVE");
    // `source: "request"` (lo que pasan /ok y /pagar) con la cuenta ya marcada: no vuelve a auditar ni a avisar.
    expect((await consumeConnectWebhook({ acct: acc.webhookRef, paymentId: pid, source: "request" })).status).toBe(503);
    expect(await db.auditEvent.count({ where: { tenantId: T.tenantId, action: ONLINE_PAYMENTS_AUDIT.mpAccountReauthRequired } })).toBe(1);
  });
});

/**
 * Sentencias del respaldo de bloqueos en la ÚLTIMA medición (`measure` deja los eventos en el recorder global de
 * `tests/helpers/query-counter.ts` hasta la próxima): `liveBlocksInTx` (FROM TimeBlock) + excepciones del día. Con la
 * reserva vigente ninguna otra lectura del webhook toca esas tablas, así que son exactamente las +2 del diseño.
 */
function blockQueries(): { timeBlock: number; scheduleException: number } {
  const rec = (globalThis as unknown as { __kineQueryRecorder?: { events: { query: string }[] } }).__kineQueryRecorder;
  const ev = rec?.events ?? [];
  return {
    timeBlock: ev.filter((e) => /FROM "public"\."TimeBlock"|FROM "TimeBlock"/.test(e.query)).length,
    scheduleException: ev.filter((e) => /"ScheduleException"/.test(e.query)).length,
  };
}
