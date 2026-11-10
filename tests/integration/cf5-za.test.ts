/**
 * [CF5-ZA] Correcciones de plata del revisor ZA (CF5 · cierre de CF5a, sesión ZF1; informe `wip-20/cf5-za.md`).
 *
 *   [CF5-ZA1] Un reintegro pedido desde la app que quedó `requested` (la función murió entre el commit y el POST a MP,
 *             o MP lo hizo y se perdió el webhook con el consumidor en 503) quedaba «en curso» para siempre: sin botón
 *             «Reintegrar», con la imputación trabada y sin ningún proceso que lo destrabara. Ahora, pasados 15 min, se
 *             reintenta con la MISMA clave (`kinesoft-refund-<id>`): en el MP falso queda UN solo reintegro, haya salido
 *             o no el POST la primera vez. Uno reciente sigue bloqueado.
 *   [CF5-ZA2] Un link FULL que la imputación PARCIAL de una seña anuló (`collected`) y que igual se paga (MP no llegó a
 *             vencer la preferencia) entraba como «Pago de un link anulado», sin marcarse duplicado: el turno quedaba
 *             pagado con plata de más y nadie lo veía. Ahora queda `flags.duplicate` y el aviso es el de duplicado.
 *
 * Símbolos REALES: las actions (`getActor` real con la sesión mockeada por el setup), los internos de IMP y MPW, el
 * consumidor (`POST` real de la ruta del webhook, que el MP FALSO llama firmado) y Postgres (guard y trigger de
 * M18/M26). Se reemplaza lo externo: la red (MP falso), el rate limit y, para simular «se perdió el webhook», la
 * respuesta de la ruta (503 sin llamarla).
 *
 * Los tres roles: `test:integration` (kinesoft_app, RLS), `:owner` (BYPASSRLS, como prod) y `:service`.
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }),
  rateLimitedMessage: () => "Demasiados intentos.",
}));

import { randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { POST } from "@/app/api/webhooks/mercadopago/route";
import { imputeOnlineCharge, refundOnlineCharge } from "@/lib/online-charge-actions";
import { refundKey } from "@/lib/online-charge-refund-internal";
import { chargeFlagsOf } from "@/lib/online-charges-view";
import { mpFetch } from "@/lib/mp-connect/http";
import { buildChargePreference, connectNotificationUrl } from "@/lib/mp-connect/preference";
import { IMPUTE_COPY, ONLINE_PAYMENT_NOTIFICATION_COPY as N } from "@/lib/online-payments-copy";
import { ONLINE_PAYMENTS_AUDIT } from "@/lib/online-payments-types";
import { formatARS } from "@/lib/format";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import {
  connectFakeAccount,
  fakeMpFailNext,
  fakeMpGetPayment,
  fakeMpGetPreference,
  fakeMpRefunds,
  FAKE_APP_URL,
  installFakeMp,
  payFake,
  type FakeAccount,
  type InstalledFakeMp,
} from "@/tests/helpers/mp-connect-fake";
import { addPatient, addPractitioner, createEphemeralTenant, ownerClient, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const MIN = 60_000;

describe.skipIf(!RUN)("[CF5-ZA] correcciones de plata del revisor ZA", () => {
  let db: PrismaClient;
  let fake: InstalledFakeMp | null = null;
  /** true = la ruta del webhook responde 503 sin correr (MP lo mandó y se perdió). */
  let dropHooks = false;
  const tenants: EphemeralTenant[] = [];
  let slot = 0;

  type World = { T: EphemeralTenant; kine: { userId: string; practitionerId: string }; patientId: string; acc: FakeAccount };

  async function world(): Promise<World> {
    const T = await createEphemeralTenant(db);
    tenants.push(T);
    const kine = await addPractitioner(db, T, "PRACTITIONER");
    const patientId = await addPatient(db, T, { firstName: "Ana", lastName: "Pérez" });
    const acc = await connectFakeAccount(db, T, { seller: 1, practitionerId: kine.practitionerId });
    return { T, kine, patientId, acc };
  }

  /** Un día distinto por llamada, 13:00 UTC = 10:00 AR. */
  function nextSlot(): Date {
    slot += 1;
    const d = new Date(Date.now() + (3 + slot) * 86_400_000);
    d.setUTCHours(13, 0, 0, 0);
    return d;
  }

  async function booking(W: World, o: { status: "CONFIRMED" | "CANCELLED"; copagoCents: number }) {
    const b = await db.booking.create({
      data: {
        tenantId: W.T.tenantId,
        practitionerId: W.kine.practitionerId,
        serviceId: W.T.serviceId,
        patientId: W.patientId,
        scheduledFor: nextSlot(),
        durationMin: 45,
        status: o.status,
        copagoCents: o.copagoCents,
        idempotencyKey: `test-${randomUUID()}`,
      },
      select: { id: true },
    });
    return b.id;
  }

  /** Link de pago ACTIVE sobre un turno, con su preferencia en el MP falso (como lo deja `createPaymentLink`). */
  async function link(W: World, o: { bookingId: string; kind: "FULL" | "DEPOSIT"; amountCents: number }) {
    const charge = await db.onlineCharge.create({
      data: {
        tenantId: W.T.tenantId,
        origin: "LINK",
        kind: o.kind,
        mpAccountId: W.acc.accountId,
        practitionerId: W.kine.practitionerId,
        patientId: W.patientId,
        bookingId: o.bookingId,
        amountCents: o.amountCents,
        copagoBasisCents: o.kind === "FULL" ? o.amountCents : null,
        concept: "Sesión de kinesiología",
        publicToken: randomBytes(16).toString("base64url"),
        createdByUserId: W.T.userId,
        expiresAt: new Date(Date.now() + 86_400_000),
        idempotencyKey: `link:${randomUUID()}`,
      },
      select: { id: true },
    });
    const body = buildChargePreference({
      charge: { id: charge.id, amountCents: o.amountCents, scheduledFor: new Date() },
      tenantName: "Consultorio de prueba",
      mode: "LINK",
      notificationUrl: connectNotificationUrl(FAKE_APP_URL, W.acc.webhookRef),
      backUrls: { success: `${FAKE_APP_URL}/ok`, failure: `${FAKE_APP_URL}/ko`, pending: `${FAKE_APP_URL}/pend` },
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    const r = await mpFetch("/checkout/preferences", { token: W.acc.accessToken, method: "POST", body });
    if (!r.ok) throw new Error("no se creó la preferencia en el fake");
    const pref = r.json as { id: string; init_point: string };
    await db.onlineCharge.update({ where: { id: charge.id }, data: { preferenceId: pref.id, checkoutUrl: pref.init_point } });
    return { chargeId: charge.id, prefId: pref.id };
  }

  /** Pago acreditado por el webhook REAL sobre un turno cancelado (origen de una imputación o de un reintegro). */
  async function orphanPaid(W: World, o: { kind?: "FULL" | "DEPOSIT"; amountCents?: number } = {}) {
    const amountCents = o.amountCents ?? 5000;
    const source = await booking(W, { status: "CANCELLED", copagoCents: amountCents });
    const l = await link(W, { bookingId: source, kind: o.kind ?? "FULL", amountCents });
    const pay = await payFake(l.prefId, "approved");
    expect(pay.webhookResult).toBe("applied");
    expect((await db.onlineCharge.findUniqueOrThrow({ where: { id: l.chargeId } })).status).toBe("PAID");
    return { source, chargeId: l.chargeId, paymentId: pay.paymentId };
  }

  /** Deja el cobro como lo dejaría `beginChargeRefundInTx` hace `agoMs` (marca `requested` commiteada, sin POST). */
  async function markRequested(W: World, chargeId: string, agoMs: number) {
    const c = await db.onlineCharge.findUniqueOrThrow({ where: { id: chargeId }, select: { rawPayload: true } });
    const prior = (c.rawPayload ?? {}) as Record<string, unknown>;
    const refund = { state: "requested", key: refundKey(chargeId), requestedAt: new Date(Date.now() - agoMs).toISOString(), byUserId: W.kine.userId };
    await db.onlineCharge.update({ where: { id: chargeId }, data: { rawPayload: { ...prior, refund } } });
  }

  const chargeRow = (id: string) =>
    db.onlineCharge.findUniqueOrThrow({
      where: { id },
      select: { status: true, cancelReason: true, imputedBookingId: true, imputedKind: true, mpPaymentId: true, rawPayload: true },
    });
  const audits = (W: World, action: string, entityId: string) => db.auditEvent.count({ where: { tenantId: W.T.tenantId, action, entityId } });
  const updatedAtOf = async (id: string) =>
    (await db.booking.findUniqueOrThrow({ where: { id }, select: { updatedAt: true } })).updatedAt.toISOString();

  beforeAll(async () => {
    db = ownerClient();
  });
  beforeEach(() => {
    dropHooks = false;
    fake = installFakeMp({
      webhook: (req) => (dropHooks ? Promise.resolve(new Response(JSON.stringify({ ok: false }), { status: 503 })) : POST(req)),
    });
  });
  afterEach(() => {
    fake?.uninstall();
    fake = null;
    asAnonymous();
  });
  afterAll(async () => {
    if (!db) return;
    for (const t of tenants) await t.cleanup();
    await db.$disconnect();
  });

  // ── ZA1 · reintegro trabado en «en curso» ───────────────────────────────────────────────────────────────────────

  it("[CF5-ZA1] `requested` de hace 20 min sin POST (la función murió) → se reintenta con la misma clave: REFUNDED y un solo reintegro", async () => {
    const W = await world();
    const src = await orphanPaid(W);
    await markRequested(W, src.chargeId, 20 * MIN);
    // La imputación sigue trabada aunque el pedido sea viejo: la plata pudo haber vuelto.
    asUser(W.kine.userId);
    const target = await booking(W, { status: "CONFIRMED", copagoCents: 5000 });
    const imp = await imputeOnlineCharge({ chargeId: src.chargeId, targetBookingId: target, expectedTargetUpdatedAt: await updatedAtOf(target) });
    expect(imp).toEqual({ ok: false, error: IMPUTE_COPY.refundPending });

    const r = await refundOnlineCharge({ chargeId: src.chargeId });
    expect(r).toEqual({ ok: true, data: { state: "refunded", amountCents: 5000, imputedTargetReopened: false } });
    expect((await chargeRow(src.chargeId)).status).toBe("REFUNDED");
    expect(fakeMpRefunds().map((x) => x.idempotencyKey)).toEqual([refundKey(src.chargeId)]);
    expect(fakeMpGetPayment(src.paymentId)?.status).toBe("refunded");
    expect(await audits(W, ONLINE_PAYMENTS_AUDIT.onlineChargeRefundRequested, src.chargeId)).toBe(1);
  });

  it("[CF5-ZA1] MP ya lo había hecho y se perdió el webhook → el reintento con la misma clave NO reintegra de nuevo y cierra el cobro", async () => {
    const W = await world();
    const src = await orphanPaid(W);
    await markRequested(W, src.chargeId, 20 * MIN);
    // El POST original llegó a MP (misma clave) y el aviso del reintegro se perdió (la ruta respondió 503).
    dropHooks = true;
    const first = await mpFetch(`/v1/payments/${src.paymentId}/refunds`, {
      token: W.acc.accessToken,
      method: "POST",
      body: {},
      idempotencyKey: refundKey(src.chargeId),
    });
    expect(first.ok).toBe(true);
    dropHooks = false;
    expect(fakeMpGetPayment(src.paymentId)?.status).toBe("refunded");
    expect((await chargeRow(src.chargeId)).status).toBe("PAID");

    asUser(W.kine.userId);
    const r = await refundOnlineCharge({ chargeId: src.chargeId });
    expect(r).toEqual({ ok: true, data: { state: "refunded", amountCents: 5000, imputedTargetReopened: false } });
    expect((await chargeRow(src.chargeId)).status).toBe("REFUNDED");
    // Un solo reintegro en MP: el segundo POST fue el replay idempotente de la misma clave.
    expect(fakeMpRefunds()).toHaveLength(1);
    expect(fakeMpRefunds()[0].idempotencyKey).toBe(refundKey(src.chargeId));
    expect(fake!.calls.filter((u) => u.includes(`/v1/payments/${src.paymentId}/refunds`))).toHaveLength(2);
  });

  it("[CF5-ZA1] `requested` de hace 5 min → sigue en curso: no sale ningún POST y el cobro queda como estaba", async () => {
    const W = await world();
    const src = await orphanPaid(W);
    await markRequested(W, src.chargeId, 5 * MIN);
    const before = await chargeRow(src.chargeId);
    asUser(W.kine.userId);

    expect(await refundOnlineCharge({ chargeId: src.chargeId })).toEqual({ ok: false, error: IMPUTE_COPY.refundPending });
    const after = await chargeRow(src.chargeId);
    expect(after.status).toBe("PAID");
    expect(after.rawPayload).toEqual(before.rawPayload);
    expect(fakeMpRefunds()).toHaveLength(0);
    expect(fake!.calls.filter((u) => u.includes("/refunds"))).toHaveLength(0);
    expect(await audits(W, ONLINE_PAYMENTS_AUDIT.onlineChargeRefundRequested, src.chargeId)).toBe(0);
  });

  // ── ZA2 · link anulado por una imputación parcial que igual se paga ─────────────────────────────────────────────

  it("[CF5-ZA2] link FULL anulado por imputar una seña en parte y pagado igual → duplicado, con el aviso de duplicado", async () => {
    const W = await world();
    // Turno T (copago $10.000) con un link FULL vivo por $10.000.
    const target = await booking(W, { status: "CONFIRMED", copagoCents: 10_000 });
    const live = await link(W, { bookingId: target, kind: "FULL", amountCents: 10_000 });
    // Seña de $3.000 pagada en un turno que se canceló.
    const src = await orphanPaid(W, { kind: "DEPOSIT", amountCents: 3000 });

    // Imputación PARCIAL: T sigue UNPAID con la seña, el link vivo se anula (`collected`) y vencer la preferencia en MP
    // falla (best effort, después del commit): el paciente todavía puede pagarlo.
    asUser(W.kine.userId);
    fakeMpFailNext("preference.update", 500);
    const imp = await imputeOnlineCharge({ chargeId: src.chargeId, targetBookingId: target, expectedTargetUpdatedAt: await updatedAtOf(target) });
    expect(imp).toMatchObject({ ok: true, data: { imputedKind: "DEPOSIT", remainingCents: 7000, cancelledLinks: 1 } });
    expect(await chargeRow(live.chargeId)).toMatchObject({ status: "CANCELLED", cancelReason: "collected" });
    expect(fakeMpGetPreference(live.prefId)?.expired).not.toBe(true);
    const tBefore = await db.booking.findUniqueOrThrow({ where: { id: target }, select: { paymentStatus: true, onlineDepositCents: true } });
    expect(tBefore).toEqual({ paymentStatus: "UNPAID", onlineDepositCents: 3000 });

    const pay = await payFake(live.prefId, "approved");
    expect(pay.webhookResult).toBe("applied");

    const c = await chargeRow(live.chargeId);
    expect(c.status).toBe("PAID");
    expect(chargeFlagsOf(c.rawPayload, { mpPaymentId: c.mpPaymentId }).duplicate).toBe(true);
    // El copago quedó cubierto (`mark-paid` se mantiene); lo de más es la seña imputada, que se devuelve con «Reintegrar».
    expect((await db.booking.findUniqueOrThrow({ where: { id: target }, select: { paymentStatus: true } })).paymentStatus).toBe("PAID");
    // Sin reintegro automático: no es otro pago del MISMO cobro (D-CF5-8).
    expect(fakeMpRefunds()).toHaveLength(0);

    const notes = await db.notification.findMany({
      where: { tenantId: W.T.tenantId, kind: "PAYMENT_RECEIVED", title: { contains: formatARS(10_000) } },
      select: { title: true, body: true },
    });
    expect(notes.length).toBeGreaterThan(0);
    for (const n of notes) {
      expect(n.title).toBe(N.duplicateTitle(formatARS(10_000)));
      expect(n.body?.endsWith(N.duplicateBody)).toBe(true);
    }
    expect(notes.some((n) => n.title === N.cancelledLinkTitle(formatARS(10_000)))).toBe(false);
  });
});
