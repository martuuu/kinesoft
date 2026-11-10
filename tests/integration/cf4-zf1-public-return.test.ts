/**
 * [CF4-ZF1] Cierre de CF4, fixer ZF1: las páginas de regreso de Mercado Pago (`/booking/<id>/ok|failed|pending`) son
 * anónimas y cada carga puede costar una llamada a MP con el token del VENDEDOR. Hallazgos del revisor ZA:
 *
 *   - ZA-4 (B): `/ok?payment_id=<n>` con `n` inventados = un GET a MP por carga. El tope era solo por IP (20/min, y por
 *     instancia mientras Upstash esté diferido). Ahora además hay tope por RESERVA y no se consulta a MP si el cobro no
 *     está ACTIVE/AUTHORIZED (EXPIRED/CANCELLED seguían consultando; PAID/REFUNDED = nada que hacer).
 *   - ZA-5 (B): `loadPublicPayRetry` creaba una preferencia en cada carga si el cobro no tenía `checkoutUrl`, sin tope
 *     y sin serializar: dos cargas a la vez (el poller, dos pestañas) = dos preferencias. Ahora reusa la vigente, dos
 *     cargas a la vez en la misma instancia piden UNA (single-flight por cobro) y la creación lleva el mismo tope.
 *
 * Símbolos reales (`confirmReturnedPayment`, `loadPublicPayRetry`, `openTurneroPreference` adentro) contra Postgres y el
 * MP FALSO local (solo se reemplaza la red; `calls` registra cada pedido al fake). El rate limit se reemplaza por un
 * contador en memoria con la MISMA semántica de ventana fija, para poder afirmar sus claves y su tope.
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";

const { rlHits } = vi.hoisted(() => ({ rlHits: new Map<string, number>() }));
vi.mock("@/lib/rate-limit", () => ({
  rateLimit: async (key: string, o: { limit: number; windowMs: number }) => {
    const n = (rlHits.get(key) ?? 0) + 1;
    rlHits.set(key, n);
    return { ok: n <= o.limit, remaining: Math.max(0, o.limit - n), retryAfterMs: n <= o.limit ? 0 : o.windowMs };
  },
}));

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { confirmReturnedPayment, loadPublicPayRetry } from "@/lib/public-booking-return-internal";
import { asUser } from "@/tests/helpers/actor";
import {
  connectFakeAccount,
  installFakeMp,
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
const DAY = 86_400_000;

describe.skipIf(!RUN)("[CF4-ZF1] regreso de MP: topes y preferencia única", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let acc: FakeAccount;
  let fake: InstalledFakeMp | null = null;

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
  });
  afterAll(async () => {
    await db?.$disconnect();
  });
  beforeEach(async () => {
    rlHits.clear();
    process.env.MP_CONNECT_MODE = "fake";
    resetFakeMp();
    T = await createEphemeralTenant(db);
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

  /** Reserva del turnero recién hecha (dentro de la pasarela) con su cobro TURNERO ACTIVE SIN preferencia (MP caído al reservar, TP-D29). */
  async function holdWithoutPreference() {
    const patientId = await addPatient(db, T);
    const b = await db.booking.create({
      data: {
        tenantId: T.tenantId,
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        patientId,
        scheduledFor: new Date(Date.now() + 3 * DAY),
        durationMin: 45,
        status: "PENDING",
        paymentStatus: "UNPAID",
        idempotencyKey: `pub:${T.tenantId}:${randomUUID()}`,
      },
      select: { id: true },
    });
    const c = await db.onlineCharge.create({
      data: {
        tenantId: T.tenantId,
        origin: "TURNERO",
        kind: "FULL",
        mpAccountId: acc.accountId,
        practitionerId: T.practitionerId,
        patientId,
        bookingId: b.id,
        amountCents: 5_000_00,
        copagoBasisCents: 5_000_00,
        expiresAt: new Date(Date.now() + 15 * 60_000),
        idempotencyKey: `turnero:${b.id}`,
      },
      select: { id: true },
    });
    return { bookingId: b.id, chargeId: c.id };
  }

  const prefCalls = () => fake!.calls.filter((u) => u.includes("/checkout/preferences")).length;
  const paymentCalls = () => fake!.calls.filter((u) => /\/v1\/payments\//.test(u)).length;

  // ── ZA-4 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF4-ZF1-4] cobro EXPIRED o CANCELLED: /ok no consulta a MP", async () => {
    for (const status of ["EXPIRED", "CANCELLED"] as const) {
      const h = await holdWithoutPreference();
      await db.onlineCharge.update({
        where: { id: h.chargeId },
        data: status === "CANCELLED" ? { status, cancelledAt: new Date(), cancelReason: "preference_failed" } : { status },
      });
      const before = fake!.calls.length;
      expect(await confirmReturnedPayment(h.bookingId, "123456789")).toBe("skipped");
      expect(fake!.calls.length).toBe(before);
    }
  });

  it("[CF4-ZF1-4] tope por reserva: la 6.ª carga de /ok con ids inventados en 10 min ya no consulta a MP", async () => {
    const h = await holdWithoutPreference();
    const results: string[] = [];
    for (let i = 0; i < 6; i++) results.push(await confirmReturnedPayment(h.bookingId, String(900_000_000 + i)));
    expect(results.slice(0, 5).every((r) => r !== "skipped")).toBe(true);
    expect(results[5]).toBe("skipped");
    expect(paymentCalls()).toBe(5);
    expect([...rlHits.keys()]).toContain(`pub:return:b:${h.bookingId}`);
  });

  // ── ZA-5 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF4-ZF1-5] dos cargas a la vez sin preferencia piden UNA a MP; la siguiente reusa la guardada", async () => {
    const h = await holdWithoutPreference();
    const [a, b] = await Promise.all([loadPublicPayRetry(h.bookingId), loadPublicPayRetry(h.bookingId)]);
    expect(a).toMatchObject({ kind: "retry" });
    const urlOf = (v: typeof a) => (v?.kind === "retry" ? v.url : null);
    expect(urlOf(b)).toBe(urlOf(a));
    expect(prefCalls()).toBe(1);
    const stored = await db.onlineCharge.findUniqueOrThrow({ where: { id: h.chargeId }, select: { checkoutUrl: true } });
    expect(urlOf(a)).toBe(stored.checkoutUrl);

    const again = await loadPublicPayRetry(h.bookingId);
    expect(urlOf(again)).toBe(urlOf(a));
    expect(prefCalls()).toBe(1);
  });

  it("[CF4-ZF1-5] crear la preferencia desde la página anónima lleva el tope por reserva", async () => {
    const h = await holdWithoutPreference();
    // Agota el tope de la reserva (como si /ok hubiera consultado 5 veces).
    rlHits.set(`pub:return:b:${h.bookingId}`, 5);
    expect(await loadPublicPayRetry(h.bookingId)).toBeNull();
    expect(prefCalls()).toBe(0);
  });
});
