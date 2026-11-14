/**
 * [AUS-R1..5] · BC3, carreras del cargo por ausencia (C-AUS6: `Booking FOR UPDATE` → `BookingFee FOR UPDATE` →
 * `OnlineCharge`, en marcar, cobrar, anular el cobro, perdonar, generar, webhook, reactivar y portal). Suite escrita en W1
 * por AUS-T para W2 (AUS-BK, AUS-FEE, AUS-MP, AUS-PORT). 10 rondas por carrera; corre en `kinesoft_app` y owner (y en
 * `:service` también, como toda la integración).
 *
 * Molde `pp-cxl-cancel` / `cf5-races`: un «portón» toma el turno `FOR UPDATE`, los dos contendientes quedan detrás
 * (`pg_blocking_pids` encadenado) y se abre; se alterna quién llega primero (la cola de Postgres es FIFO) y se exige ver
 * los dos órdenes. Si un contendiente HOY no toma el lock del turno, termina antes de abrir el portón: la ronda sigue igual
 * (el orden de locks lo prueba `[AUS-MP7]`); lo que se afirma acá son los invariantes del final:
 *   [AUS-R1] marcar Ausente con «Cobrar» vs el webhook de la seña del turno: un solo cargo, sin excepción ni deadlock;
 *            `depositAppliedCents` = min(multa, seña) si la seña llegó antes, 0 si llegó después (queda retenida).
 *   [AUS-R2] cobrar a mano vs el webhook del link del cargo: el cargo queda PAID una sola vez (MANUAL u ONLINE); si ganó
 *            el manual, el pago de MP queda como duplicado con campana (D-AUS-17) y sin reintegro automático.
 *   [AUS-R3] cobrar vs perdonar: gana uno (PAID(MANUAL) o WAIVED `manual`) y el otro vuelve `ok: false` sin escribir.
 *   [AUS-R4] el paciente cancela tarde («Cancelar igual») vs el staff marca Ausente: un solo cierre, a lo sumo un cargo.
 *   [AUS-R5] reactivar vs pagar el link del cargo: o el cargo queda WAIVED (`reactivated`) y el pago es duplicado con
 *            campana, o queda PAID(ONLINE) y reactivar se rechaza con «Anulá el cobro del cargo antes de reactivar».
 *
 * NACEN `it.fails` (hoy no hay cargo automático ni acciones del cargo; `lib/booking-fees.ts` no existe). Firmas de W2
 * (handoff «AUS-T (W1) → AUS-FEE»): `collectBookingFee({ feeId, method, expectedUpdatedAt })` y
 * `waiveBookingFee({ feeId, expectedUpdatedAt })` en `lib/booking-fees.ts`, con `expectedUpdatedAt` = `BookingFee.updatedAt`.
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }),
}));

import { randomBytes, randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { POST } from "@/app/api/webhooks/mercadopago/route";
import { setBookingStatus } from "@/lib/bookings";
import { STALE_ERROR } from "@/lib/bookings-constants";
import type { ForceFlags } from "@/lib/booking-force-flags";
import { cancelPortalBooking, type PortalCancelInput } from "@/lib/portal-booking-cancel-internal";
import { makeBookingManageCookie } from "@/lib/booking-manage-token";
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
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const FEE = 5000_00;
const DEPOSIT = 2000_00;
const ROUNDS = 10;
const NOW_SQL = `(now() AT TIME ZONE 'UTC')`;
const HOOK_URL = `${FAKE_APP_URL}/api/webhooks/mercadopago`;
const RACE_TIMEOUT = 300_000;
const HOOK_TIMEOUT = 120_000;
const REACTIVATE_PAID = /Anulá el cobro del cargo antes de reactivar/;

type Settled<T> = { v: T; e?: undefined } | { v?: undefined; e: unknown };
const settle = <T,>(p: Promise<T>): Promise<Settled<T>> => p.then((v) => ({ v }), (e: unknown) => ({ e }));
function valueOf<T>(s: Settled<T>, what: string): T {
  if (s.e !== undefined) throw new Error(`${what} tiró: ${s.e instanceof Error ? `${s.e.name}: ${s.e.message}` : String(s.e)}`);
  return s.v as T;
}
type Result = { ok: boolean; error?: string; feePrompt?: unknown };
const withFee = (decision: "charge" | "skip", quoteCents: number) => ({ fee: { decision, quoteCents } }) as unknown as ForceFlags;

/** Un módulo de W2 por nombre (todavía no existe): falla con un mensaje claro, sin romper tsc ni la colección. */
async function w2(mod: string, fn: string): Promise<(...a: unknown[]) => Promise<Result>> {
  const m = (await import(/* @vite-ignore */ mod).catch((e: unknown) => {
    throw new Error(`[W2 pendiente] ${mod}: ${e instanceof Error ? e.message : String(e)}`);
  })) as Record<string, unknown>;
  if (typeof m[fn] !== "function") throw new Error(`[W2 pendiente] ${mod} no exporta ${fn}`);
  return m[fn] as (...a: unknown[]) => Promise<Result>;
}

describe.skipIf(!RUN)("[AUS-R] carreras del cargo por ausencia (C-AUS6, 10 rondas)", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let acc: FakeAccount;
  let fake: InstalledFakeMp | null = null;
  let ruleId: string;
  let slot = 0;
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
    await db.tenant.update({ where: { id: T.tenantId }, data: { portalCancelMinMinutes: 24 * 60 } });
    ruleId = `ausr-rule-${uniqueSuffix()}`;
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

  const patient = () => addPatient(db, T, { firstName: "Ana", lastName: "Pérez", email: `ana-${randomUUID().slice(0, 8)}@test.local` });
  async function booking(patientId: string, o: { inMs?: number; close?: boolean } = {}) {
    slot += 1;
    const b = await db.booking.create({
      data: {
        tenantId: T.tenantId,
        patientId,
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        scheduledFor: new Date(Date.now() + (o.inMs ?? -2 * HOUR) + slot * MIN),
        durationMin: 45,
        status: "CONFIRMED",
        idempotencyKey: randomUUID(),
      },
      select: { id: true, scheduledFor: true },
    });
    if (o.close) await db.$executeRawUnsafe(`UPDATE "Booking" SET status = 'NO_SHOW' WHERE id = $1`, b.id);
    return b;
  }
  async function insertFee(bookingId: string, patientId: string) {
    const id = `ausr-fee-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "BookingFee" (id, "tenantId", "bookingId", "patientId", "practitionerId", kind, "ruleId", "amountCents",
         "depositAppliedCents", status, origin, "idempotencyKey", "createdByUserId", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, 'NO_SHOW', $6, $7, 0, 'PENDING', 'STAFF', $8, $9, ${NOW_SQL})`,
      id,
      T.tenantId,
      bookingId,
      patientId,
      T.practitionerId,
      ruleId,
      FEE,
      `fee:${randomUUID()}`,
      T.userId
    );
    return id;
  }
  async function link(o: { patientId: string; bookingId?: string; feeId?: string; amount: number }) {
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
        concept: o.feeId ? "Cargo por ausencia" : "Seña del turno",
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
  /** El pago existe en MP pero su notificación todavía no llegó (se manda con `hook` dentro de la carrera). */
  async function paidQuietly(prefId: string): Promise<string> {
    quiet = true;
    try {
      return (await payFake(prefId, "approved")).paymentId;
    } finally {
      quiet = false;
    }
  }
  async function hook(paymentId: string): Promise<number> {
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
    return res.status;
  }
  const feeOf = (bookingId: string) => db.bookingFee.findMany({ where: { tenantId: T.tenantId, bookingId } });
  const fresh = async (bookingId: string) => (await db.booking.findUniqueOrThrow({ where: { id: bookingId } })).updatedAt.toISOString();
  const feeVersion = async (feeId: string) => (await db.bookingFee.findUniqueOrThrow({ where: { id: feeId } })).updatedAt.toISOString();

  // ── portón ──────────────────────────────────────────────────────────────────────────────────────────────────────

  type Gate = { pid: number; release: () => Promise<void> };
  async function rowGate(bookingId: string): Promise<Gate> {
    let free!: () => void;
    const freeP = new Promise<void>((r) => (free = r));
    let ready!: (pid: number) => void;
    let failed!: (e: unknown) => void;
    const readyP = new Promise<number>((res, rej) => {
      ready = res;
      failed = rej;
    });
    const done = db.$transaction(
      async (tx: Prisma.TransactionClient) => {
        await tx.$queryRaw`SELECT "id" FROM "Booking" WHERE "id" = ${bookingId} FOR UPDATE`;
        const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        ready(pid);
        await freeP;
      },
      { timeout: 90_000, maxWait: 10_000 }
    );
    done.catch((e: unknown) => failed(e));
    const pid = await readyP;
    return {
      pid,
      release: async () => {
        free();
        await done;
      },
    };
  }
  async function blockedBehind(pid: number): Promise<number> {
    const [{ n }] = await db.$queryRaw<{ n: number }[]>`
      WITH RECURSIVE w(pid) AS (
        SELECT a.pid FROM pg_stat_activity a WHERE ${pid}::int = ANY (pg_blocking_pids(a.pid))
        UNION
        SELECT a.pid FROM pg_stat_activity a JOIN w ON w.pid = ANY (pg_blocking_pids(a.pid))
      )
      SELECT count(*)::int AS n FROM w`;
    return n;
  }
  /** Espera `n` detrás del portón; si alguno ya terminó (hoy no toma el lock), sigue sin esperar más. */
  async function waitBehind(gate: Gate, n: number, finished: () => number) {
    const until = Date.now() + 5_000;
    while (Date.now() < until) {
      if ((await blockedBehind(gate.pid)) + finished() >= n) return;
      await new Promise((r) => setTimeout(r, 20));
    }
  }
  async function race<A, B>(bookingId: string, a: () => Promise<A>, b: () => Promise<B>, aFirst: boolean) {
    const gate = await rowGate(bookingId);
    let ended = 0;
    const track = <X,>(p: Promise<X>) => settle(p).finally(() => (ended += 1));
    let pa: Promise<Settled<A>> | null = null;
    let pb: Promise<Settled<B>> | null = null;
    try {
      if (aFirst) {
        pa = track(a());
        await waitBehind(gate, 1, () => ended);
        pb = track(b());
      } else {
        pb = track(b());
        await waitBehind(gate, 1, () => ended);
        pa = track(a());
      }
      await waitBehind(gate, 2, () => ended);
    } finally {
      await gate.release();
    }
    const [ra, rb] = await Promise.all([pa, pb]);
    return { a: ra!, b: rb! };
  }

  // ── carreras ────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[AUS-R1] marcar Ausente con «Cobrar» vs el webhook de la seña: un cargo, sin deadlock, seña aplicada según el orden", async () => {
    const seen = new Set<string>();
    for (let i = 0; i < ROUNDS; i++) {
      const p = await patient();
      const b = await booking(p);
      const dep = await link({ patientId: p, bookingId: b.id, amount: DEPOSIT });
      const paymentId = await paidQuietly(dep.prefId);
      const v = await fresh(b.id);
      asUser(T.userId);
      const r = await race(
        b.id,
        () => setBookingStatus(b.id, "NO_SHOW", v, withFee("charge", FEE)),
        () => hook(paymentId),
        i % 2 === 0
      );
      asAnonymous();
      const mark = valueOf(r.a, "setBookingStatus") as Result;
      expect(valueOf(r.b, "webhook")).toBe(200);
      // Si la seña entró antes, la cotización cambió (lo pagado baja la diferencia) y vuelve a preguntar: también vale.
      // W2-REV (handoff AUS-BK → AUS-T): el resync de M18 mueve `Booking.updatedAt`, así que lo normal es STALE_ERROR (lock
      // optimista de siempre) antes que `feePrompt`. Los dos son «no escribió nada».
      if (!mark.ok) {
        expect(mark.feePrompt ?? mark.error === STALE_ERROR).toBeTruthy();
        seen.add("re-prompt");
        continue;
      }
      const fees = await feeOf(b.id);
      expect(fees).toHaveLength(1);
      expect([0, DEPOSIT]).toContain(fees[0].depositAppliedCents);
      seen.add(fees[0].depositAppliedCents === 0 ? "fee-first" : "deposit-first");
    }
    expect(seen.has("fee-first")).toBe(true);
  }, RACE_TIMEOUT);

  it("[AUS-R2] cobrar a mano vs el webhook del link del cargo: PAID una sola vez; el pago perdedor es duplicado sin reintegro", async () => {
    const collect = await w2("@/lib/booking-fees", "collectBookingFee");
    const seen = new Set<string>();
    for (let i = 0; i < ROUNDS; i++) {
      const p = await patient();
      const b = await booking(p, { close: true });
      const feeId = await insertFee(b.id, p);
      const l = await link({ patientId: p, feeId, amount: FEE });
      const paymentId = await paidQuietly(l.prefId);
      const v = await feeVersion(feeId);
      const refunds = fakeMpRefunds().length;
      asUser(T.userId);
      const r = await race(b.id, () => collect({ feeId, method: "CASH", expectedUpdatedAt: v }), () => hook(paymentId), i % 2 === 0);
      asAnonymous();
      valueOf(r.a, "collectBookingFee");
      expect(valueOf(r.b, "webhook")).toBe(200);
      const [fee] = await feeOf(b.id);
      expect(fee.status).toBe("PAID");
      expect(["MANUAL", "ONLINE"]).toContain(fee.paidVia);
      expect(fakeMpRefunds().length).toBe(refunds);
      seen.add(fee.paidVia!);
    }
    expect(seen.size).toBe(2);
  }, RACE_TIMEOUT);

  it("[AUS-R3] cobrar vs perdonar: gana uno y el otro vuelve `ok: false` sin escribir", async () => {
    const collect = await w2("@/lib/booking-fees", "collectBookingFee");
    const waive = await w2("@/lib/booking-fees", "waiveBookingFee");
    const seen = new Set<string>();
    for (let i = 0; i < ROUNDS; i++) {
      const p = await patient();
      const b = await booking(p, { close: true });
      const feeId = await insertFee(b.id, p);
      const v = await feeVersion(feeId);
      asUser(T.userId);
      const r = await race(
        b.id,
        () => collect({ feeId, method: "CASH", expectedUpdatedAt: v }),
        () => waive({ feeId, expectedUpdatedAt: v }),
        i % 2 === 0
      );
      asAnonymous();
      const c = valueOf(r.a, "collectBookingFee");
      const w = valueOf(r.b, "waiveBookingFee");
      expect([c.ok, w.ok].filter(Boolean)).toHaveLength(1);
      const [fee] = await feeOf(b.id);
      if (c.ok) expect(fee).toMatchObject({ status: "PAID", paidVia: "MANUAL", waivedAt: null });
      else expect(fee).toMatchObject({ status: "WAIVED", waiveReason: "manual", paidAt: null });
      seen.add(fee.status);
    }
    expect(seen.size).toBe(2);
  }, RACE_TIMEOUT);

  it("[AUS-R4] el paciente cancela tarde vs el staff marca Ausente: un solo cierre y a lo sumo un cargo", async () => {
    const seen = new Set<string>();
    for (let i = 0; i < ROUNDS; i++) {
      const p = await patient();
      const b = await booking(p, { inMs: 3 * HOUR });
      const cookie = makeBookingManageCookie({ bookingId: b.id, patientId: p, tenantId: T.tenantId, scheduledFor: b.scheduledFor });
      if (!cookie) throw new Error("no se pudo emitir la cookie");
      const input: PortalCancelInput = {
        principal: { kind: "guest", manageCookie: cookie.value },
        bookingId: b.id,
        expectedScheduledFor: b.scheduledFor.toISOString(),
        expected: { mode: "forfeit", forfeitCents: 0, feeCents: FEE, feeOwedCents: FEE } as unknown as PortalCancelInput["expected"],
        idempotencyKey: randomUUID(),
      };
      const v = await fresh(b.id);
      asUser(T.userId);
      const r = await race(
        b.id,
        () => cancelPortalBooking(input),
        () => setBookingStatus(b.id, "CANCELLED", v, withFee("charge", FEE)),
        i % 2 === 0
      );
      asAnonymous();
      const portal = valueOf(r.a, "cancelPortalBooking");
      const staff = valueOf(r.b, "setBookingStatus") as Result;
      expect([portal.ok, staff.ok].filter(Boolean)).toHaveLength(1);
      const row = await db.booking.findUniqueOrThrow({ where: { id: b.id }, select: { status: true, cancelSource: true } });
      expect(row.status).toBe("CANCELLED");
      expect(["PATIENT_LINK", "STAFF"]).toContain(row.cancelSource);
      expect((await feeOf(b.id)).length).toBeLessThanOrEqual(1);
      seen.add(row.cancelSource!);
    }
    expect(seen.size).toBe(2);
  }, RACE_TIMEOUT);

  it("[AUS-R5] reactivar vs pagar el link del cargo: WAIVED + duplicado, o PAID(ONLINE) + reactivar rechazado", async () => {
    const seen = new Set<string>();
    for (let i = 0; i < ROUNDS; i++) {
      const p = await patient();
      const b = await booking(p, { close: true });
      const feeId = await insertFee(b.id, p);
      const l = await link({ patientId: p, feeId, amount: FEE });
      const paymentId = await paidQuietly(l.prefId);
      const v = await fresh(b.id);
      asUser(T.userId);
      const r = await race(b.id, () => setBookingStatus(b.id, "COMPLETED", v), () => hook(paymentId), i % 2 === 0);
      asAnonymous();
      const re = valueOf(r.a, "setBookingStatus") as Result;
      expect(valueOf(r.b, "webhook")).toBe(200);
      const [fee] = await feeOf(b.id);
      if (re.ok) {
        expect(fee).toMatchObject({ status: "WAIVED", waiveReason: "reactivated" });
        seen.add("reactivated");
      } else {
        expect(re.error).toMatch(REACTIVATE_PAID);
        expect(fee).toMatchObject({ status: "PAID", paidVia: "ONLINE", paidChargeId: l.chargeId });
        seen.add("paid");
      }
    }
    expect(seen.size).toBe(2);
  }, RACE_TIMEOUT);
});
