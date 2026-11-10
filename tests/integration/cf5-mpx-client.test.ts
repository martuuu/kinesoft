/**
 * CF5 · [CF5-MPX] Cliente de Mercado Pago con la cuenta del vendedor: reintegro, búsqueda, reapertura y aviso de
 * reconectar (cf5-design-mon §3.2 «account-client.ts (MPX)», D-CF5-7/12/15, F5/F6).
 *
 * Por qué: el reintegro desde la app (MPW/ACT), el reintento del paciente que primero busca el pago (PUB, D-CF5-12) y la
 * reapertura de la preferencia pasan por este cliente. Antes no existían, y un 401 con el token vigente (la app revocada
 * desde MP) no marcaba la cuenta: quedaba muda hasta la ventana de 30 días del cron, que era el único que avisaba
 * «Reconectá tu Mercado Pago» (F5). Ahora cualquier pedido o webhook que marque REAUTH avisa UNA vez (el cron, con su
 * propio aviso).
 *
 * Contra Postgres (los dos roles) y el MP FALSO (`installFakeMp`: solo se reemplaza la red). Nunca MP real.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import {
  mpCreatePreference,
  mpExpirePreference,
  mpGetPayment,
  mpRefundPayment,
  mpReopenPreference,
  mpSearchPaymentsByReference,
  refreshAccountToken,
  withAccountToken,
  type MpAccountRef,
} from "@/lib/mp-connect/account-client";
import { mpFetch } from "@/lib/mp-connect/http";
import { buildChargePreference, connectNotificationUrl } from "@/lib/mp-connect/preference";
import { MY_MP_TAB, ONLINE_PAYMENTS_TAB } from "@/lib/mp-connect-types";
import { MP_CONNECT_COPY } from "@/lib/online-payments-copy";
import { ownerClient, createEphemeralTenant, addPractitioner, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import {
  FAKE_APP_URL,
  connectFakeAccount,
  fakeMpFailNext,
  fakeMpForceReauth,
  fakeMpGetPayment,
  fakeMpRefunds,
  fakeMpRevokeApp,
  installFakeMp,
  payFake,
  type FakeAccount,
  type InstalledFakeMp,
} from "@/tests/helpers/mp-connect-fake";

const RUN = process.env.INTEGRATION === "1";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!RUN)("[CF5-MPX] cliente de Mercado Pago: reintegro, búsqueda, reapertura y aviso de reconectar", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let fake: InstalledFakeMp | null = null;
  let current: EphemeralTenant | null = null;

  beforeAll(async () => {
    db = ownerClient();
  });

  afterEach(async () => {
    fake?.uninstall();
    fake = null;
    await current?.cleanup();
    current = null;
  });

  afterAll(async () => {
    await db?.$disconnect();
  });

  async function freshTenant() {
    T = await createEphemeralTenant(db);
    current = T;
    fake = installFakeMp();
  }

  async function refOf(accountId: string): Promise<MpAccountRef> {
    const a = await db.mpAccount.findUniqueOrThrow({ where: { id: accountId } });
    return { id: a.id, tenantId: a.tenantId, kind: a.kind, status: a.status, mpUserId: a.mpUserId, webhookRef: a.webhookRef };
  }

  const callsTo = (re: RegExp) => (fake?.calls ?? []).filter((u) => re.test(u)).length;
  const tokenCalls = () => callsTo(/\/oauth\/token$/);

  /** Una preferencia de la cuenta (`oc:<chargeId>`) y su id; `chargeId` sirve de `external_reference`. */
  async function preference(acc: FakeAccount, ref: MpAccountRef, amountCents = 12_000_00, chargeId = `cf5mpx${randomUUID().slice(0, 12)}`) {
    const body = buildChargePreference({
      charge: { id: chargeId, amountCents },
      tenantName: "Consultorio de prueba",
      mode: "LINK",
      notificationUrl: connectNotificationUrl(FAKE_APP_URL, acc.webhookRef),
      backUrls: { success: `${FAKE_APP_URL}/a`, failure: `${FAKE_APP_URL}/b`, pending: `${FAKE_APP_URL}/c` },
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    const p = await mpCreatePreference(ref, body as unknown as Record<string, unknown>);
    if (!p.ok) throw new Error(`preferencia: ${p.error}`);
    return { preferenceId: p.preferenceId, externalReference: `oc:${chargeId}` };
  }

  async function approvedPayment(acc: FakeAccount, ref: MpAccountRef, amountCents = 12_000_00) {
    const pref = await preference(acc, ref, amountCents);
    const { paymentId } = await payFake(pref.preferenceId, "approved");
    return { ...pref, paymentId };
  }

  const reauthNotices = () =>
    db.notification.findMany({
      where: { tenantId: T.tenantId, kind: "SYSTEM", title: MP_CONNECT_COPY.reauthTitle },
      select: { userId: true, link: true, body: true },
    });
  const reauthAudits = (accountId: string) =>
    db.auditEvent.findMany({ where: { tenantId: T.tenantId, action: "mpAccount.reauth_required", entityId: accountId } });
  const accountStatus = async (accountId: string) => (await db.mpAccount.findUniqueOrThrow({ where: { id: accountId } })).status;

  // ── MPX1 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF5-MPX1] reintegro total: el pago queda refunded; la misma clave da UN reintegro; el webhook payment.updated sale firmado", async () => {
    await freshTenant();
    const acc = await connectFakeAccount(db, T);
    const ref = await refOf(acc.accountId);
    const pay = await approvedPayment(acc, ref, 12_000_00);
    const hooksBefore = fake!.hooks.length;

    const r1 = await mpRefundPayment(ref, pay.paymentId, { idempotencyKey: "kinesoft-refund-mpx1" });
    expect(r1).toMatchObject({ ok: true, amountCents: 12_000_00, status: "approved" });
    expect(fakeMpGetPayment(pay.paymentId)).toMatchObject({ status: "refunded", statusDetail: "refunded", refundedCents: 12_000_00 });

    const r2 = await mpRefundPayment(ref, pay.paymentId, { idempotencyKey: "kinesoft-refund-mpx1" });
    expect(r2).toEqual(r1);
    expect(fakeMpRefunds().filter((x) => x.paymentId === pay.paymentId)).toHaveLength(1);

    // El aviso del reintegro (uno solo: el replay de la clave no vuelve a notificar), firmado y con el id del pago.
    const hooks = fake!.hooks.slice(hooksBefore);
    expect(hooks).toHaveLength(1);
    expect(hooks[0].body).toMatchObject({ action: "payment.updated", data: { id: pay.paymentId } });
    expect(hooks[0].headers["x-signature"]).toMatch(/^ts=\d+,v1=[0-9a-f]{64}$/);
    expect(new URL(hooks[0].url).searchParams.get("acct")).toBe(acc.webhookRef);

    // Lo que ve el consumidor después: el pago reintegrado entero.
    const got = await mpGetPayment(ref, pay.paymentId);
    expect(got.ok && got.payment).toMatchObject({ status: "refunded", transaction_amount_refunded: 12_000 });
  });

  it("[CF5-MPX1] reintegro parcial → approved + partially_refunded con transaction_amount_refunded", async () => {
    await freshTenant();
    const acc = await connectFakeAccount(db, T);
    const ref = await refOf(acc.accountId);
    const pay = await approvedPayment(acc, ref, 10_000_00);

    const r = await mpRefundPayment(ref, pay.paymentId, { idempotencyKey: "kinesoft-refund-mpx1p", amountCents: 4_000_50 });
    expect(r).toMatchObject({ ok: true, amountCents: 4_000_50 });
    const got = await mpGetPayment(ref, pay.paymentId);
    expect(got.ok && got.payment).toMatchObject({ status: "approved", status_detail: "partially_refunded", transaction_amount_refunded: 4000.5 });

    // El resto, en total (`{}`): ahora sí refunded.
    const rest = await mpRefundPayment(ref, pay.paymentId, { idempotencyKey: "kinesoft-refund-mpx1p-rest" });
    expect(rest).toMatchObject({ ok: true, amountCents: 5_999_50 });
    expect(fakeMpGetPayment(pay.paymentId)).toMatchObject({ status: "refunded", refundedCents: 10_000_00 });
  });

  // ── MPX2 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF5-MPX2] mapeo de errores: not_found, already_refunded, rejected, insufficient_funds, network, reauth, bad_response", async () => {
    await freshTenant();
    const acc = await connectFakeAccount(db, T);
    const other = await connectFakeAccount(db, T, { seller: 2, kind: "CLINIC" });
    const ref = await refOf(acc.accountId);
    const refOther = await refOf(other.accountId);
    const pay = await approvedPayment(acc, ref, 5_000_00);
    const key = () => `kinesoft-refund-${randomUUID()}`;

    // Pago de OTRO vendedor (MP responde 404, no 403) y un id que no es de MP (no sale a la red).
    expect(await mpRefundPayment(refOther, pay.paymentId, { idempotencyKey: key() })).toEqual({ ok: false, error: "not_found" });
    const before = fake!.calls.length;
    expect(await mpRefundPayment(ref, "../users/me", { idempotencyKey: key() })).toEqual({ ok: false, error: "not_found" });
    expect(fake!.calls.length).toBe(before);

    // Más que lo cobrado: rechazado (no se toca el pago).
    expect(await mpRefundPayment(ref, pay.paymentId, { idempotencyKey: key(), amountCents: 5_000_01 })).toEqual({ ok: false, error: "rejected" });
    expect(fakeMpGetPayment(pay.paymentId)?.refundedCents).toBe(0);

    // MP sin saldo del vendedor (forma de error de MP, inyectada).
    fakeMpFailNext("refund", 400, { error: "bad_request", message: "Insufficient funds", status: 400 });
    expect(await mpRefundPayment(ref, pay.paymentId, { idempotencyKey: key() })).toEqual({ ok: false, error: "insufficient_funds" });

    // 5xx y 429: red (se reintenta después con la MISMA clave).
    fakeMpFailNext("refund", 500);
    expect(await mpRefundPayment(ref, pay.paymentId, { idempotencyKey: key() })).toEqual({ ok: false, error: "network" });
    fakeMpFailNext("refund", 429);
    expect(await mpRefundPayment(ref, pay.paymentId, { idempotencyKey: key() })).toEqual({ ok: false, error: "network" });

    // 403 (p. ej. el token sin el scope `write`, S16): reconectar. No fuerza refresh (eso es solo el 401, D-CF5-15).
    const tokens = tokenCalls();
    fakeMpFailNext("refund", 403);
    expect(await mpRefundPayment(ref, pay.paymentId, { idempotencyKey: key() })).toEqual({ ok: false, error: "reauth" });
    expect(tokenCalls()).toBe(tokens);

    // 2xx sin forma de reintegro.
    fakeMpFailNext("refund", 200, { nada: true });
    expect(await mpRefundPayment(ref, pay.paymentId, { idempotencyKey: key() })).toEqual({ ok: false, error: "bad_response" });

    // Total → después, otro pedido con otra clave: ya reintegrado.
    expect(await mpRefundPayment(ref, pay.paymentId, { idempotencyKey: key() })).toMatchObject({ ok: true, amountCents: 5_000_00 });
    expect(await mpRefundPayment(ref, pay.paymentId, { idempotencyKey: key() })).toEqual({ ok: false, error: "already_refunded" });
    expect(fakeMpRefunds().filter((x) => x.paymentId === pay.paymentId)).toHaveLength(1);
  });

  it("[CF5-MPX2] `X-Idempotency-Key` va SIEMPRE; sin clave no se llama a MP; el body es `{}` (total) o `{ amount }`", async () => {
    await freshTenant();
    const acc = await connectFakeAccount(db, T);
    const ref = await refOf(acc.accountId);
    const pay = await approvedPayment(acc, ref, 3_000_00);
    const seen: { key: string | null; body: unknown }[] = [];
    const inner = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (/\/refunds$/.test(url)) seen.push({ key: new Headers(init?.headers).get("x-idempotency-key"), body: JSON.parse(String(init?.body ?? "null")) });
      return inner(input, init);
    }) as typeof fetch;

    const before = fake!.calls.length;
    expect(await mpRefundPayment(ref, pay.paymentId, { idempotencyKey: "" })).toEqual({ ok: false, error: "bad_response" });
    expect(await mpRefundPayment(ref, pay.paymentId, { idempotencyKey: "con espacios y ñ" })).toEqual({ ok: false, error: "bad_response" });
    expect(await mpRefundPayment(ref, pay.paymentId, { idempotencyKey: "kinesoft-x", amountCents: 0 })).toEqual({ ok: false, error: "bad_response" });
    expect(fake!.calls.length).toBe(before);

    await mpRefundPayment(ref, pay.paymentId, { idempotencyKey: "kinesoft-refund-p", amountCents: 1_000_00 });
    await mpRefundPayment(ref, pay.paymentId, { idempotencyKey: "kinesoft-refund-t" });
    expect(seen).toEqual([
      { key: "kinesoft-refund-p", body: { amount: 1000 } },
      { key: "kinesoft-refund-t", body: {} },
    ]);

    // El fake hace cumplir lo mismo que MP: un POST sin clave es 400.
    const raw = await mpFetch(`/v1/payments/${pay.paymentId}/refunds`, { method: "POST", token: acc.accessToken, body: {} });
    expect(raw).toMatchObject({ ok: false, kind: "http", status: 400 });
  });

  // ── MPX3 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF5-MPX3] la búsqueda por external_reference devuelve solo los pagos de ESTE vendedor, más nuevos primero, con tope 30", async () => {
    await freshTenant();
    const acc = await connectFakeAccount(db, T);
    const other = await connectFakeAccount(db, T, { seller: 2, kind: "CLINIC" });
    const ref = await refOf(acc.accountId);
    const refOther = await refOf(other.accountId);
    const chargeId = `cf5mpx3${randomUUID().slice(0, 10)}`;

    const prefA = await preference(acc, ref, 1_000_00, chargeId);
    const p1 = await payFake(prefA.preferenceId, "rejected");
    await sleep(5); // `date_created` distinto (el orden lo pone MP por fecha)
    const p2 = await payFake(prefA.preferenceId, "approved");
    // Otra referencia del mismo vendedor y la MISMA referencia en otro vendedor: ninguna aparece.
    await approvedPayment(acc, ref, 2_000_00);
    const prefOther = await preference(other, refOther, 1_000_00, chargeId);
    const pOther = await payFake(prefOther.preferenceId, "approved");

    const r = await mpSearchPaymentsByReference(ref, prefA.externalReference);
    expect(r.ok).toBe(true);
    const ids = r.ok ? r.payments.map((p) => String(p.id)) : [];
    expect(ids).toEqual([p2.paymentId, p1.paymentId]);
    expect(r.ok && r.payments[0]).toMatchObject({ status: "approved", external_reference: prefA.externalReference });

    const rOther = await mpSearchPaymentsByReference(refOther, prefA.externalReference);
    expect(rOther.ok && rOther.payments.map((p) => String(p.id))).toEqual([pOther.paymentId]);

    // Tope: `limit` ≤ 30 aunque pidan más; el pedido va ordenado por fecha, descendente.
    const one = await mpSearchPaymentsByReference(ref, prefA.externalReference, { limit: 1 });
    expect(one.ok && one.payments.map((p) => String(p.id))).toEqual([p2.paymentId]);
    await mpSearchPaymentsByReference(ref, prefA.externalReference, { limit: 500 });
    const last = new URL(fake!.calls.filter((u) => u.includes("/v1/payments/search")).pop()!);
    expect(Object.fromEntries(last.searchParams)).toEqual({
      external_reference: prefA.externalReference,
      sort: "date_created",
      criteria: "desc",
      limit: "30",
    });

    // Referencia inválida: no sale a la red. 5xx: red (D-CF5-12: quien llama NO reabre).
    const before = fake!.calls.length;
    expect(await mpSearchPaymentsByReference(ref, "oc:x&limit=1000")).toEqual({ ok: false, error: "bad_response" });
    expect(fake!.calls.length).toBe(before);
    fakeMpFailNext("search", 503);
    expect(await mpSearchPaymentsByReference(ref, prefA.externalReference)).toEqual({ ok: false, error: "network" });
    fakeMpFailNext("search", 200, { results: "nada" });
    expect(await mpSearchPaymentsByReference(ref, prefA.externalReference)).toEqual({ ok: false, error: "bad_response" });
  });

  // ── MPX4 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF5-MPX4] reabrir una preferencia vencida deja pagar otra vez; con fecha pasada no se llama a MP", async () => {
    await freshTenant();
    const acc = await connectFakeAccount(db, T);
    const ref = await refOf(acc.accountId);
    const pref = await preference(acc, ref, 1_500_00);

    expect(await mpExpirePreference(ref, pref.preferenceId)).toEqual({ ok: true });
    await expect(payFake(pref.preferenceId, "approved")).rejects.toMatchObject({ code: "preference_expired" });

    const before = fake!.calls.length;
    expect(await mpReopenPreference(ref, pref.preferenceId, new Date(Date.now() - 1_000))).toEqual({ ok: false, error: "bad_response" });
    expect(await mpReopenPreference(ref, "a/b", new Date(Date.now() + 60_000))).toEqual({ ok: false, error: "bad_response" });
    expect(fake!.calls.length).toBe(before);

    const until = new Date(Date.now() + 15 * 60_000);
    expect(await mpReopenPreference(ref, pref.preferenceId, until)).toEqual({ ok: true });
    const paid = await payFake(pref.preferenceId, "approved");
    expect(fakeMpGetPayment(paid.paymentId)?.status).toBe("approved");

    // Preferencia de OTRO vendedor: el error de MP llega como «http» (no se reabre nada).
    const other = await connectFakeAccount(db, T, { seller: 2, kind: "CLINIC" });
    expect(await mpReopenPreference(await refOf(other.accountId), pref.preferenceId, until)).toEqual({ ok: false, error: "http" });
  });

  // ── MPX5 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF5-MPX5] un pedido que marca REAUTH avisa UNA vez al profesional dueño, aunque sean dos pedidos a la vez", async () => {
    await freshTenant();
    const kine = await addPractitioner(db, T);
    const acc = await connectFakeAccount(db, T, { practitionerId: kine.practitionerId, accessExpiresAt: new Date(Date.now() + 60_000) });
    const ref = await refOf(acc.accountId);
    fakeMpForceReauth(acc.mpUserId);

    const [a, b] = await Promise.all([
      withAccountToken(ref, async (t) => t, { source: "request" }),
      withAccountToken(ref, async (t) => t, { source: "request" }),
    ]);
    // Uno marcó; el otro vio REAUTH después del lock (y el token viejo todavía vale un minuto).
    expect([a, b].filter((x) => typeof x === "object" && x !== null && "marked" in x && x.marked === true)).toHaveLength(1);
    expect(await accountStatus(acc.accountId)).toBe("REAUTH_REQUIRED");
    expect(await reauthAudits(acc.accountId)).toHaveLength(1);
    expect(await reauthNotices()).toEqual([
      { userId: kine.userId, link: `/configuracion?tab=${MY_MP_TAB}`, body: MP_CONNECT_COPY.reauthBody },
    ]);
  });

  it("[CF5-MPX5] el webhook que marca la cuenta del consultorio avisa al Titular principal; el audit dice `webhook`", async () => {
    await freshTenant();
    const clinic = await connectFakeAccount(db, T, { seller: 2, kind: "CLINIC", accessExpiresAt: new Date(Date.now() + 60_000) });
    const ref = await refOf(clinic.accountId);
    fakeMpForceReauth(clinic.mpUserId);

    // El pago no existe (404 → not_found): lo que importa es que el refresh marcó REAUTH con source webhook.
    await mpGetPayment(ref, "123456789", { source: "webhook" });
    expect(await accountStatus(clinic.accountId)).toBe("REAUTH_REQUIRED");
    const audits = await reauthAudits(clinic.accountId);
    expect(audits).toHaveLength(1);
    expect(audits[0].payload).toMatchObject({ source: "webhook" });
    expect(await reauthNotices()).toEqual([
      { userId: T.userId, link: `/configuracion?tab=${ONLINE_PAYMENTS_TAB}`, body: MP_CONNECT_COPY.reauthBody },
    ]);
  });

  it("[CF5-MPX5] con source `cron` el cliente NO avisa (el aviso del cron es suyo)", async () => {
    await freshTenant();
    const acc = await connectFakeAccount(db, T, { accessExpiresAt: new Date(Date.now() + 60_000) });
    const ref = await refOf(acc.accountId);
    fakeMpForceReauth(acc.mpUserId);
    expect(await refreshAccountToken(ref, 30 * 86_400_000, { source: "cron" })).toEqual({ error: "reauth", marked: true });
    expect(await reauthAudits(acc.accountId)).toHaveLength(1);
    expect(await reauthNotices()).toEqual([]);
  });

  // ── MPX6 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF5-MPX6] 401 con el token vigente → UN refresh forzado bajo el lock y reintento que sale bien (sin REAUTH ni aviso)", async () => {
    await freshTenant();
    const acc = await connectFakeAccount(db, T); // vence en 180 días: el camino normal no refrescaría
    const ref = await refOf(acc.accountId);
    const pay = await approvedPayment(acc, ref, 1_000_00);
    const payCalls = () => callsTo(new RegExp(`/v1/payments/${pay.paymentId}$`));

    fakeMpFailNext("payment", 401);
    const got = await mpGetPayment(ref, pay.paymentId);
    expect(got).toMatchObject({ ok: true, payment: { status: "approved" } });
    expect(tokenCalls()).toBe(1);
    expect(payCalls()).toBe(2);
    expect((await db.mpCredential.findUniqueOrThrow({ where: { mpAccountId: acc.accountId } })).version).toBe(2);
    expect(await accountStatus(acc.accountId)).toBe("ACTIVE");
    expect(await reauthNotices()).toEqual([]);

    // Sin el predicado (`withAccountToken` pelado), un 401 no fuerza nada: el caller decide.
    fakeMpFailNext("payment", 401);
    const raw = await withAccountToken(ref, (token) => mpFetch(`/v1/payments/${pay.paymentId}`, { token }));
    expect(raw).toMatchObject({ ok: false, status: 401 });
    expect(tokenCalls()).toBe(1);
  });

  it("[CF5-MPX6] app revocada en Mercado Pago (401 + invalid_grant) → REAUTH y UN aviso, también con dos pedidos a la vez", async () => {
    await freshTenant();
    const acc = await connectFakeAccount(db, T);
    const ref = await refOf(acc.accountId);
    const pay = await approvedPayment(acc, ref, 1_000_00);
    fakeMpRevokeApp(acc.mpUserId);

    const [a, b] = await Promise.all([mpGetPayment(ref, pay.paymentId), mpRefundPayment(ref, pay.paymentId, { idempotencyKey: "kinesoft-refund-mpx6" })]);
    expect(a).toEqual({ ok: false, error: "reauth" });
    expect(b).toEqual({ ok: false, error: "reauth" });
    // Un solo canje (el segundo vio REAUTH bajo el lock y no fue a MP), una marca, un aviso.
    expect(tokenCalls()).toBe(1);
    expect(await accountStatus(acc.accountId)).toBe("REAUTH_REQUIRED");
    expect(await reauthAudits(acc.accountId)).toHaveLength(1);
    expect(await reauthNotices()).toEqual([
      { userId: T.userId, link: `/configuracion?tab=${MY_MP_TAB}`, body: MP_CONNECT_COPY.reauthBody },
    ]);
    expect(fakeMpRefunds()).toEqual([]);
  });
});
