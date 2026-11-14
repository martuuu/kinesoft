/**
 * [AUS-MP1..9] · BC3, el cargo por ausencia y Mercado Pago (C-AUS2 «fee-applied», C-AUS6 locks, C-AUS8 link y webhook;
 * D-AUS-17/18), suite escrita en W1 por AUS-T para que la implemente AUS-MP en W2 (`lib/mp-connect/consume.ts`,
 * `lib/online-charge-imputation-{logic,internal}.ts`, `lib/online-charge-refund-internal.ts`, `lib/online-charge-actions.ts`,
 * `lib/online-charges-{read,view}.ts`) con `createFeeLinkInTx` de AUS-FEE.
 *
 *   - webhook PAID de un link con `feeId` → el cargo PAID (`paidVia = ONLINE`, `paidChargeId`) en la MISMA tx, audit
 *     `booking_fee.paid_online`, y la campana sin PHI (ni servicio, ni profesional, ni nombre: brief «PHI»);
 *   - pago con el cargo ya pagado o perdonado → campana al dueño de la cuenta, sin reintegro automático (D-AUS-17);
 *   - REFUNDED de ese cobro (staff o MP) → cargo WAIVED (`refunded`) conservando el rastro del cobro;
 *   - lo pagado de antemano que consume un cargo vivo: `imputationBlocker` / `refundBlocker` = `fee-applied`;
 *   - reintegro por fuera (panel de MP) de una seña consumida → campana; el cargo no cambia (D-AUS-18);
 *   - el webhook de un cobro con `feeId` bloquea `fee.bookingId` (orden Booking → BookingFee → OnlineCharge).
 *
 * NACEN `it.fails`: hoy el webhook trata el link del cargo como un link FREE cualquiera (no toca el cargo, no bloquea el
 * turno, la campana lleva el nombre), y la imputación / el reintegro no conocen `fee-applied` (la base lo frena con un
 * P0001 que hoy sube como excepción). El integrador de W2 los da vuelta; nunca se borran.
 * W2 (AUS-MP): `[AUS-MP1..9]` pasan a `it` (`[AUS-MP8]` con `resendBookingFeeLink` de AUS-FEE ya en el árbol).
 *
 * Contratos que la suite fija (handoff «AUS-T (W1) → AUS-MP / AUS-FEE»): `imputeChargeInTx` → `{ kind: "blocked",
 * reason: "fee-applied" }`; `refundOnlineCharge` → `{ ok: false, error }` con «cargo» en el texto; las campanas nuevas
 * (duplicado y reintegro por fuera) dicen «cargo» en el título; `resendBookingFeeLink({ feeId, idempotencyKey })` en `lib/booking-fees.ts`
 * (AUS-FEE) crea el link con clave `fee:<feeId>:<uuid>` y concepto `bookingFeeConcept(scheduledFor)`.
 *
 * Símbolos reales contra Postgres en los 3 roles; se reemplazan la red de MP (fake), el rate limit y la sesión.
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }),
}));

import { randomBytes, randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { POST } from "@/app/api/webhooks/mercadopago/route";
import { runWithRls } from "@/lib/rls";
import { imputeChargeInTx } from "@/lib/online-charge-imputation-internal";
import { refundOnlineCharge } from "@/lib/online-charge-actions";
import { bookingFeeConcept } from "@/lib/booking-fee-message-logic";
import { mpFetch } from "@/lib/mp-connect/http";
import { buildChargePreference, connectNotificationUrl } from "@/lib/mp-connect/preference";
import { signMpNotification } from "@/lib/mp-connect/signature";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import {
  connectFakeAccount,
  fakeMpRefunds,
  FAKE_APP_URL,
  FAKE_HOOK_SECRET,
  installFakeMp,
  payFake,
  type FakeAccount,
  type InstalledFakeMp,
} from "@/tests/helpers/mp-connect-fake";
import { addPatient, createEphemeralTenant, ownerClient, sweepOrphanTestTenants, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const FEE = 5000_00;
const DEPOSIT = 2000_00;
const NOW_SQL = `(now() AT TIME ZONE 'UTC')`;
const HOOK_URL = `${FAKE_APP_URL}/api/webhooks/mercadopago`;
const TEST_TIMEOUT = 180_000;
const HOOK_TIMEOUT = 120_000;

/** Un módulo de W2 por nombre (todavía no existe): falla con un mensaje claro, sin romper tsc ni la colección. */
async function w2(mod: string, fn: string): Promise<(...a: unknown[]) => Promise<unknown>> {
  const m = (await import(/* @vite-ignore */ mod).catch((e: unknown) => {
    throw new Error(`[W2 pendiente] ${mod}: ${e instanceof Error ? e.message : String(e)}`);
  })) as Record<string, unknown>;
  if (typeof m[fn] !== "function") throw new Error(`[W2 pendiente] ${mod} no exporta ${fn}`);
  return m[fn] as (...a: unknown[]) => Promise<unknown>;
}

describe.skipIf(!RUN)("[AUS-MP] el cargo por ausencia, el webhook, la imputación y el reintegro (C-AUS2/6/8)", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let acc: FakeAccount;
  let fake: InstalledFakeMp | null = null;
  let ruleId: string;
  let slot = 0;
  /** El webhook que el fake POSTea entra acá; `quiet` lo apaga un momento (para mandarlo a mano, [AUS-MP7]). */
  let quiet = false;

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
  }, HOOK_TIMEOUT);
  afterAll(async () => {
    await db?.$disconnect();
  });
  beforeEach(async () => {
    T = await createEphemeralTenant(db);
    quiet = false;
    fake = installFakeMp({ webhook: (req) => (quiet ? Promise.resolve(new Response("{}", { status: 200 })) : POST(req)) });
    acc = await connectFakeAccount(db, T, {});
    ruleId = `ausmp-rule-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "AbsenceFeeRule" (id, "tenantId", "practitionerId", active, "amountKind", "fixedCents", "percentBps",
         "onNoShow", "onLateCancel", "chargeViaMp", "effectiveFrom", "effectiveTo", "createdByUserId")
       VALUES ($1, $2, NULL, true, 'FIXED', $3, NULL, true, true, true, '2026-01-01 00:00:00'::timestamp, NULL, $4)`,
      ruleId,
      T.tenantId,
      FEE,
      T.userId
    );
    asAnonymous();
  }, HOOK_TIMEOUT);
  afterEach(async () => {
    fake?.uninstall();
    fake = null;
    asAnonymous();
    await T?.cleanup();
  }, HOOK_TIMEOUT);

  // ── fixtures ────────────────────────────────────────────────────────────────────────────────────────────────────

  async function booking(patientId: string, o: { close?: boolean; copagoCents?: number } = {}) {
    slot += 1;
    const b = await db.booking.create({
      data: {
        tenantId: T.tenantId,
        patientId,
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        scheduledFor: new Date(Date.now() - 2 * HOUR - slot * 60_000),
        durationMin: 45,
        status: "CONFIRMED",
        copagoCents: o.copagoCents ?? null,
        idempotencyKey: randomUUID(),
      },
      select: { id: true, scheduledFor: true },
    });
    if (o.close !== false) await closeNoShow(b.id);
    return b;
  }
  const closeNoShow = (id: string) => db.$executeRawUnsafe(`UPDATE "Booking" SET status = 'NO_SHOW' WHERE id = $1`, id);
  const patient = () => addPatient(db, T, { firstName: "Ana", lastName: "Pérez", email: `ana-${randomUUID().slice(0, 8)}@test.local` });

  async function insertFee(bookingId: string, patientId: string, o: { amount?: number; deposit?: number } = {}) {
    const id = `ausmp-fee-${uniqueSuffix()}`;
    const amount = o.amount ?? FEE;
    const deposit = o.deposit ?? 0;
    const bornPaid = deposit > 0 && deposit === amount;
    await db.$executeRawUnsafe(
      `INSERT INTO "BookingFee" (id, "tenantId", "bookingId", "patientId", "practitionerId", kind, "ruleId", "amountCents",
         "depositAppliedCents", status, origin, "idempotencyKey", "createdByUserId", "paidAt", "paidVia", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, 'NO_SHOW', $6, $7, $8, $9, 'STAFF', $10, $11, ${bornPaid ? NOW_SQL : "NULL"}, $12, ${NOW_SQL})`,
      id,
      T.tenantId,
      bookingId,
      patientId,
      T.practitionerId,
      ruleId,
      amount,
      deposit,
      bornPaid ? "PAID" : "PENDING",
      `fee:${randomUUID()}`,
      T.userId,
      bornPaid ? "DEPOSIT" : null
    );
    return id;
  }

  /** Cobro LINK (seña del turno o link del cargo) con su preferencia en el fake. */
  async function link(o: { patientId: string; bookingId?: string; feeId?: string; amount: number; concept: string }) {
    const charge = await db.onlineCharge.create({
      data: {
        tenantId: T.tenantId,
        origin: "LINK",
        kind: o.bookingId ? "DEPOSIT" : "FREE",
        mpAccountId: acc.accountId,
        practitionerId: T.practitionerId,
        patientId: o.patientId,
        bookingId: o.bookingId ?? null,
        feeId: o.feeId ?? null,
        amountCents: o.amount,
        concept: o.concept,
        publicToken: randomBytes(16).toString("base64url"),
        createdByUserId: T.userId,
        expiresAt: new Date(Date.now() + 7 * DAY),
        idempotencyKey: o.feeId ? `fee:${o.feeId}:auto` : `link:${randomUUID()}`,
      },
    });
    const body = buildChargePreference({
      charge: { id: charge.id, amountCents: o.amount, scheduledFor: new Date() },
      tenantName: "Consultorio de prueba",
      mode: "LINK",
      notificationUrl: connectNotificationUrl(FAKE_APP_URL, acc.webhookRef),
      backUrls: { success: `${FAKE_APP_URL}/ok`, failure: `${FAKE_APP_URL}/ko`, pending: `${FAKE_APP_URL}/pend` },
      expiresAt: new Date(Date.now() + DAY),
    });
    const r = await mpFetch("/checkout/preferences", { token: acc.accessToken, method: "POST", body });
    if (!r.ok) throw new Error("no se creó la preferencia en el fake");
    const pref = r.json as { id: string; init_point: string };
    await db.onlineCharge.update({ where: { id: charge.id }, data: { preferenceId: pref.id, checkoutUrl: pref.init_point } });
    return { chargeId: charge.id, prefId: pref.id };
  }

  /** Cargo PENDING con su link de MP vivo (como lo deja `createFeeLinkInTx`). */
  async function feeWithLink() {
    const patientId = await patient();
    const b = await booking(patientId);
    const feeId = await insertFee(b.id, patientId);
    const l = await link({ patientId, feeId, amount: FEE, concept: bookingFeeConcept(b.scheduledFor) });
    return { patientId, bookingId: b.id, scheduledFor: b.scheduledFor, feeId, ...l };
  }

  /** Turno con seña PAID por MP (webhook real), cerrado NO_SHOW, con el cargo que la consume entera (nace PAID). */
  async function consumedDeposit() {
    const patientId = await patient();
    const b = await booking(patientId, { close: false });
    const l = await link({ patientId, bookingId: b.id, amount: DEPOSIT, concept: "Seña del turno" });
    const pay = await payFake(l.prefId, "approved");
    expect(pay.webhookResult).toBe("applied");
    await closeNoShow(b.id);
    const feeId = await insertFee(b.id, patientId, { amount: DEPOSIT, deposit: DEPOSIT });
    return { patientId, bookingId: b.id, feeId, ...l, paymentId: pay.paymentId };
  }

  const feeRow = (id: string) => db.bookingFee.findUniqueOrThrow({ where: { id } });
  const bells = (since: Date) =>
    db.notification.findMany({ where: { tenantId: T.tenantId, createdAt: { gte: since } }, select: { title: true, body: true, kind: true } });

  async function hook(paymentId: string): Promise<{ status: number }> {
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
    return { status: res.status };
  }

  // ── webhook ─────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[AUS-MP1] webhook PAID del link del cargo → cargo PAID(ONLINE) en la misma tx, audit y campana sin PHI", async () => {
    const f = await feeWithLink();
    const since = new Date();
    const pay = await payFake(f.prefId, "approved");
    expect(pay.webhookResult).toBe("applied");
    expect(await db.onlineCharge.findUniqueOrThrow({ where: { id: f.chargeId }, select: { status: true } })).toEqual({ status: "PAID" });
    expect(await feeRow(f.feeId)).toMatchObject({ status: "PAID", paidVia: "ONLINE", paidChargeId: f.chargeId, paymentMethod: null });
    expect(await db.auditEvent.count({ where: { tenantId: T.tenantId, entityId: f.feeId, action: "booking_fee.paid_online" } })).toBe(1);
    const svc = await db.service.findUniqueOrThrow({ where: { id: T.serviceId }, select: { name: true } });
    const all = JSON.stringify(await bells(since));
    expect(all).not.toMatch(/Ana|Pérez/);
    expect(all).not.toContain(svc.name);
  }, TEST_TIMEOUT);

  it("[AUS-MP2] pago con el cargo ya cobrado a mano → campana del cargo al dueño de la cuenta, sin reintegro automático", async () => {
    const f = await feeWithLink();
    await db.$executeRawUnsafe(
      `UPDATE "BookingFee" SET status = 'PAID', "paidAt" = ${NOW_SQL}, "paidVia" = 'MANUAL', "paymentMethod" = 'CASH', "collectedById" = $2,
         "updatedAt" = ${NOW_SQL} WHERE id = $1`,
      f.feeId,
      T.userId
    );
    const refundsBefore = fakeMpRefunds().length;
    const since = new Date();
    const pay = await payFake(f.prefId, "approved");
    expect(pay.webhookResult).toBe("applied");
    expect(await feeRow(f.feeId)).toMatchObject({ status: "PAID", paidVia: "MANUAL", paidChargeId: null });
    expect(fakeMpRefunds().length).toBe(refundsBefore);
    expect((await bells(since)).some((n) => /cargo/i.test(n.title))).toBe(true);
  }, TEST_TIMEOUT);

  it("[AUS-MP3] reintegro del cobro del cargo (staff y MP) → cargo WAIVED `refunded`, conserva el rastro del cobro", async () => {
    const f = await feeWithLink();
    const pay = await payFake(f.prefId, "approved");
    expect(pay.webhookResult).toBe("applied");
    // Lo que hace [AUS-MP1] (si W2 todavía no lo hace, el cargo se deja PAID(ONLINE) a mano para aislar el reintegro).
    await db.$executeRawUnsafe(
      `UPDATE "BookingFee" SET status = 'PAID', "paidAt" = ${NOW_SQL}, "paidVia" = 'ONLINE', "paidChargeId" = $2, "updatedAt" = ${NOW_SQL}
        WHERE id = $1 AND status = 'PENDING'`,
      f.feeId,
      f.chargeId
    );
    asUser(T.userId);
    const r = await refundOnlineCharge({ chargeId: f.chargeId });
    expect(r).toMatchObject({ ok: true });
    asAnonymous();
    expect(await feeRow(f.feeId)).toMatchObject({ status: "WAIVED", waiveReason: "refunded", paidVia: "ONLINE", paidChargeId: f.chargeId });
    expect(await db.auditEvent.count({ where: { tenantId: T.tenantId, entityId: f.feeId, action: "booking_fee.refunded" } })).toBe(1);
  }, TEST_TIMEOUT);

  // ── fee-applied (C-AUS2) ────────────────────────────────────────────────────────────────────────────────────────

  it("[AUS-MP4] imputar la seña que consume un cargo vivo → `fee-applied` desde la app (sin llegar al P0001 de la base)", async () => {
    const f = await consumedDeposit();
    const target = await booking(f.patientId, { close: false, copagoCents: FEE }); // con deuda: la imputación llegaría a escribir
    const t = await db.booking.findUniqueOrThrow({ where: { id: target.id }, select: { updatedAt: true } });
    const r = await runWithRls(T.tenantId, (tx) =>
      imputeChargeInTx(tx, { tenantId: T.tenantId, chargeId: f.chargeId, targetBookingId: target.id, expectedTargetUpdatedAt: t.updatedAt, actorUserId: T.userId, now: new Date() })
    );
    expect(r).toEqual({ kind: "blocked", reason: "fee-applied" });
    expect(await db.onlineCharge.findUniqueOrThrow({ where: { id: f.chargeId }, select: { imputedBookingId: true } })).toEqual({ imputedBookingId: null });
  }, TEST_TIMEOUT);

  it("[AUS-MP5] reintegrar la seña que consume un cargo vivo → rechazado con «cargo» (refundBlocker `fee-applied`), ni un POST", async () => {
    const f = await consumedDeposit();
    const before = fakeMpRefunds().length;
    asUser(T.userId);
    const r = await refundOnlineCharge({ chargeId: f.chargeId });
    asAnonymous();
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatch(/cargo/i);
    expect(fakeMpRefunds().length).toBe(before);
    expect(await db.onlineCharge.findUniqueOrThrow({ where: { id: f.chargeId }, select: { status: true } })).toEqual({ status: "PAID" });
  }, TEST_TIMEOUT);

  it("[AUS-MP6] perdonar el cargo libera lo pagado: después se imputa (y antes, `fee-applied`)", async () => {
    const f = await consumedDeposit();
    const target = await booking(f.patientId, { close: false, copagoCents: FEE }); // con deuda: la imputación llegaría a escribir
    const impute = async () => {
      const t = await db.booking.findUniqueOrThrow({ where: { id: target.id }, select: { updatedAt: true } });
      return runWithRls(T.tenantId, (tx) =>
        imputeChargeInTx(tx, { tenantId: T.tenantId, chargeId: f.chargeId, targetBookingId: target.id, expectedTargetUpdatedAt: t.updatedAt, actorUserId: T.userId, now: new Date() })
      );
    };
    expect(await impute()).toEqual({ kind: "blocked", reason: "fee-applied" });
    await db.$executeRawUnsafe(
      `UPDATE "BookingFee" SET status = 'WAIVED', "waivedAt" = ${NOW_SQL}, "waivedByUserId" = $2, "waiveReason" = 'manual', "updatedAt" = ${NOW_SQL}
        WHERE id = $1`,
      f.feeId,
      T.userId
    );
    expect(await impute()).toMatchObject({ kind: "ok" });
  }, TEST_TIMEOUT);

  // ── locks (C-AUS6) ──────────────────────────────────────────────────────────────────────────────────────────────

  it("[AUS-MP7] el webhook de un cobro con `feeId` bloquea `fee.bookingId` primero (espera detrás del turno tomado)", async () => {
    const f = await feeWithLink();
    // El pago existe en MP pero la notificación no llega sola: la mandamos a mano con el turno del cargo tomado.
    quiet = true;
    const pay = await payFake(f.prefId, "approved");
    quiet = false;
    let release!: () => void;
    const free = new Promise<void>((r) => (release = r));
    let gatePid = 0;
    const ready = new Promise<void>((resolve) => {
      void db.$transaction(
        async (tx: Prisma.TransactionClient) => {
          await tx.$queryRaw`SELECT "id" FROM "Booking" WHERE "id" = ${f.bookingId} FOR UPDATE`;
          gatePid = (await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`)[0].pid;
          resolve();
          await free;
        },
        { timeout: 60_000, maxWait: 10_000 }
      );
    });
    await ready;
    let done = false;
    const pending = hook(pay.paymentId).finally(() => (done = true));
    let blocked = false;
    for (let i = 0; i < 200 && !done && !blocked; i++) {
      const [{ n }] = await db.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity a WHERE ${gatePid}::int = ANY (pg_blocking_pids(a.pid))`;
      blocked = n > 0;
      if (!blocked) await new Promise((r) => setTimeout(r, 25));
    }
    release();
    await pending;
    expect(blocked).toBe(true);
    expect(await feeRow(f.feeId)).toMatchObject({ status: "PAID", paidChargeId: f.chargeId });
  }, TEST_TIMEOUT);

  // ── Cobros y reintegro por fuera ────────────────────────────────────────────────────────────────────────────────

  it("[AUS-MP8] «Reenviar link» (AUS-FEE): link nuevo con clave `fee:<id>:<uuid>`, concepto sin PHI y el viejo anulado", async () => {
    const f = await feeWithLink();
    asUser(T.userId);
    const resend = await w2("@/lib/booking-fees", "resendBookingFeeLink");
    const r = (await resend({ feeId: f.feeId, idempotencyKey: randomUUID() })) as { ok: boolean }; // `FeeResendInputSchema`
    asAnonymous();
    expect(r).toMatchObject({ ok: true });
    const links = await db.onlineCharge.findMany({ where: { tenantId: T.tenantId, feeId: f.feeId }, orderBy: { createdAt: "asc" } });
    expect(links).toHaveLength(2);
    expect(links[0]).toMatchObject({ id: f.chargeId, status: "CANCELLED" });
    expect(links[1].idempotencyKey).toMatch(new RegExp(`^fee:${f.feeId}:[0-9a-f-]{36}$`));
    expect(links[1]).toMatchObject({ status: "ACTIVE", kind: "FREE", bookingId: null, concept: bookingFeeConcept(f.scheduledFor) });
    const svc = await db.service.findUniqueOrThrow({ where: { id: T.serviceId }, select: { name: true } });
    expect(links[1].concept).not.toContain(svc.name);
  }, TEST_TIMEOUT);

  it("[AUS-MP9] la seña consumida por un cargo se reintegra por fuera (panel de MP) → campana del cargo; el cargo no cambia", async () => {
    const f = await consumedDeposit();
    const since = new Date();
    const r = await payFake(f.prefId, "refunded");
    expect(r.webhookResult).toBe("applied");
    expect(await db.onlineCharge.findUniqueOrThrow({ where: { id: f.chargeId }, select: { status: true } })).toEqual({ status: "REFUNDED" });
    expect(await feeRow(f.feeId)).toMatchObject({ status: "PAID", paidVia: "DEPOSIT", depositAppliedCents: DEPOSIT });
    expect((await bells(since)).some((n) => /cargo/i.test(n.title))).toBe(true);
  }, TEST_TIMEOUT);
});
