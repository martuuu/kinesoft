/**
 * [CF5-ACT] Actions de imputar y reintegrar cobros online (CF5 · MON-W3, sesión ACT; diseño `wip-20/cf5-design-mon.md`
 * §3.2 «Actions», §4 y §6; D-CF5-2..7; contratos de IMP y MPW en `wip-20/cf5-handoffs.md`).
 *
 *   [CF5-ACT1] Imputar: compuertas (collectOwn sobre el cobro de otro profesional, soporte, modo lectura, zod, `stale`,
 *              excedente, el guard de M26 atrapado afuera de la tx) y lo de después del commit (refs publicados, link
 *              del destino anulado y su preferencia vencida en MP, revalidación; un replay no repite nada).
 *   [CF5-ACT2] Reintegrar: el profesional dueño de la cuenta → REFUNDED por el consumidor con UN aviso por persona; la
 *              Secretaría, el Titular sobre la cuenta de otro y otro profesional no; la cuenta del consultorio sin
 *              step-up tira `StepUpRequiredError` sin escribir nada y con step-up anda; cuenta a reconectar o
 *              desconectada (RD-1) y un 403 de MP → copy propio.
 *   [CF5-ACT3] Reintegrar un pago imputado reabre el destino (FULL → REFUNDED; seña → vuelve a deber).
 *   [CF5-ACT4] Un reintegro que falla (5xx) y el reintento con la misma clave → UN solo reintegro en MP.
 *
 * Símbolos REALES: las tres actions (`getActor` real con la sesión de Supabase mockeada), los internos de IMP y MPW, el
 * consumidor del webhook (`POST` real de la ruta, que el MP FALSO llama con el webhook firmado) y Postgres (guard y
 * trigger de M18/M26). Se reemplaza lo externo: la red (MP falso), la sesión, `next/cache` (spies del setup), el rate
 * limit y, SOLO en un caso de ACT1, un envoltorio de `imputeChargeInTx` que tira el error del guard (no se puede
 * provocar el P0001 sin un camino que escriba sin lock; IMP lo prueba contra el guard real).
 *
 * Los tres roles: `test:integration` (kinesoft_app, RLS), `:owner` (BYPASSRLS, como prod) y `:service`.
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";

// La sesión con `getSession` (claims con `session_id`): `requireStepUp` ata la prueba de 2FA a la sesión (molde de
// tp2o-mp-connect).
const tok = vi.hoisted(() => ({ claims: null as null | { session_id: string; aal: string } }));
vi.mock("@/lib/supabase/server", async () => {
  const { currentTestUser } = await import("@/tests/helpers/actor");
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const token = (): string | null => {
    const u = currentTestUser();
    if (!u || !tok.claims) return null;
    const payload = { sub: u.id, email: u.email, role: "authenticated", aud: "authenticated", exp: Math.floor(Date.now() / 1000) + 3600, ...tok.claims };
    return `${b64({ alg: "HS256", typ: "JWT" })}.${b64(payload)}.firma-que-verifica-gotrue`;
  };
  return {
    getSupabaseServerClient: () => ({
      auth: {
        getSession: async () => {
          const t = token();
          if (!t) throw new Error("sin getSession");
          return { data: { session: { access_token: t } }, error: null };
        },
        getUser: async () => ({ data: { user: currentTestUser() }, error: null }),
        getClaims: async () => ({ data: null, error: { message: "sin JWKS" } }),
      },
    }),
  };
});
vi.mock("@/lib/rate-limit", () => ({
  rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }),
  rateLimitedMessage: () => "Demasiados intentos.",
}));
const spies = vi.hoisted(() => ({ guardReason: null as null | string }));
vi.mock("@/lib/online-charge-imputation-internal", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/online-charge-imputation-internal")>();
  return {
    ...actual,
    imputeChargeInTx: (...args: Parameters<typeof actual.imputeChargeInTx>) => {
      const reason = spies.guardReason;
      spies.guardReason = null;
      if (reason) throw new actual.ImputationGuardError(reason as ConstructorParameters<typeof actual.ImputationGuardError>[0]);
      return actual.imputeChargeInTx(...args);
    },
  };
});

import { randomBytes, randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import type { PrismaClient } from "@prisma/client";
import { POST } from "@/app/api/webhooks/mercadopago/route";
import { imputeOnlineCharge, listImputationTargets, refundOnlineCharge } from "@/lib/online-charge-actions";
import { refundKey } from "@/lib/online-charge-refund-internal";
import { mpFetch } from "@/lib/mp-connect/http";
import { buildChargePreference, connectNotificationUrl } from "@/lib/mp-connect/preference";
import { IMPUTE_COPY, ONLINE_PAYMENT_NOTIFICATION_COPY as N, REFUND_COPY } from "@/lib/online-payments-copy";
import { ONLINE_PAYMENTS_AUDIT } from "@/lib/online-payments-types";
import { displayMemberName } from "@/lib/display-name";
import { formatARS } from "@/lib/format";
import { READ_ONLY_MESSAGE } from "@/lib/tenant-access";
import { StepUpRequiredError } from "@/lib/two-factor-step-up";
import { setStepUpCookie, STEP_UP_COOKIE, TWO_FACTOR_COOKIE } from "@/lib/two-factor-cookie";
import { SUPPORT_COOKIE, makeSupportCookieValue } from "@/lib/support-session-internal";
import { revalidatePathSpy } from "@/tests/helpers/integration-setup";
import { realtimeFake } from "@/tests/helpers/realtime-fake";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import {
  connectFakeAccount,
  fakeMpFailNext,
  fakeMpGetPreference,
  fakeMpRefunds,
  FAKE_APP_URL,
  installFakeMp,
  payFake,
  type FakeAccount,
  type InstalledFakeMp,
} from "@/tests/helpers/mp-connect-fake";
import {
  addPatient,
  addPractitioner,
  addStaff,
  createEphemeralTenant,
  ownerClient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const FORBIDDEN = "No tenés permiso para cobrar los turnos de ese profesional.";
const SUPPORT = "Desde una sesión de soporte no se imputan ni se reintegran pagos.";
const INVALID = "Pedido inválido.";

describe.skipIf(!RUN)("[CF5-ACT] actions de imputar y reintegrar", () => {
  let db: PrismaClient;
  let fake: InstalledFakeMp | null = null;
  const tenants: EphemeralTenant[] = [];
  const twoFactorUsers: string[] = [];
  let slot = 0;

  type World = {
    T: EphemeralTenant;
    kine: { userId: string; practitionerId: string };
    kine2: { userId: string; practitionerId: string };
    sec: { userId: string };
    patientId: string;
    acc: FakeAccount;
  };

  /** Consultorio nuevo por test: Titular (con agenda), dos profesionales, Secretaría, paciente y la cuenta del 1.er kine. */
  async function world(): Promise<World> {
    const T = await createEphemeralTenant(db);
    tenants.push(T);
    const kine = await addPractitioner(db, T, "PRACTITIONER");
    const kine2 = await addPractitioner(db, T, "PRACTITIONER");
    const sec = await addStaff(db, T, "ASSISTANT");
    const patientId = await addPatient(db, T, { firstName: "Ana", lastName: "Pérez" });
    const acc = await connectFakeAccount(db, T, { seller: 1, practitionerId: kine.practitionerId });
    return { T, kine, kine2, sec, patientId, acc };
  }

  /** Un día distinto por llamada, 13:00 UTC = 10:00 AR. */
  function nextSlot(): Date {
    slot += 1;
    const d = new Date(Date.now() + (3 + slot) * 86_400_000);
    d.setUTCHours(13, 0, 0, 0);
    return d;
  }

  async function booking(W: World, o: { status: "CONFIRMED" | "CANCELLED"; copagoCents?: number; practitionerId?: string }) {
    const b = await db.booking.create({
      data: {
        tenantId: W.T.tenantId,
        practitionerId: o.practitionerId ?? W.kine.practitionerId,
        serviceId: W.T.serviceId,
        patientId: W.patientId,
        scheduledFor: nextSlot(),
        durationMin: 45,
        status: o.status,
        copagoCents: o.copagoCents ?? 5000,
        idempotencyKey: `test-${randomUUID()}`,
      },
      select: { id: true },
    });
    return b.id;
  }

  /** Link de pago ACTIVE sobre un turno, con su preferencia en el MP falso (como lo deja `createPaymentLink`). */
  async function link(
    W: World,
    o: { bookingId: string; kind: "FULL" | "DEPOSIT"; amountCents: number; acc?: FakeAccount; practitionerId?: string }
  ) {
    const acc = o.acc ?? W.acc;
    const charge = await db.onlineCharge.create({
      data: {
        tenantId: W.T.tenantId,
        origin: "LINK",
        kind: o.kind,
        mpAccountId: acc.accountId,
        practitionerId: o.practitionerId ?? W.kine.practitionerId,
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
      notificationUrl: connectNotificationUrl(FAKE_APP_URL, acc.webhookRef),
      backUrls: { success: `${FAKE_APP_URL}/ok`, failure: `${FAKE_APP_URL}/ko`, pending: `${FAKE_APP_URL}/pend` },
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    const r = await mpFetch("/checkout/preferences", { token: acc.accessToken, method: "POST", body });
    if (!r.ok) throw new Error("no se creó la preferencia en el fake");
    const pref = r.json as { id: string; init_point: string };
    await db.onlineCharge.update({ where: { id: charge.id }, data: { preferenceId: pref.id, checkoutUrl: pref.init_point } });
    return { chargeId: charge.id, prefId: pref.id };
  }

  /** Pago acreditado por el webhook REAL sobre un turno cancelado (el origen típico de una imputación o un reintegro). */
  async function orphanPaid(W: World, o: { kind?: "FULL" | "DEPOSIT"; amountCents?: number; acc?: FakeAccount; practitionerId?: string } = {}) {
    const source = await booking(W, { status: "CANCELLED", practitionerId: o.practitionerId });
    const l = await link(W, { bookingId: source, kind: o.kind ?? "FULL", amountCents: o.amountCents ?? 5000, acc: o.acc, practitionerId: o.practitionerId });
    const pay = await payFake(l.prefId, "approved");
    expect(pay.webhookResult).toBe("applied");
    expect((await db.onlineCharge.findUniqueOrThrow({ where: { id: l.chargeId } })).status).toBe("PAID");
    return { source, chargeId: l.chargeId, paymentId: pay.paymentId };
  }

  const money = (id: string) =>
    db.booking.findUniqueOrThrow({
      where: { id },
      select: { status: true, paymentStatus: true, copagoPaymentMethod: true, copagoCollectedById: true, onlineDepositCents: true, updatedAt: true },
    });
  const chargeRow = (id: string) =>
    db.onlineCharge.findUniqueOrThrow({
      where: { id },
      select: { status: true, cancelReason: true, imputedBookingId: true, imputedKind: true, imputedByUserId: true, rawPayload: true },
    });
  const refundState = async (id: string) => ((await chargeRow(id)).rawPayload as { refund?: { state?: string } } | null)?.refund?.state ?? null;
  const audits = (W: World, action: string, entityId: string) => db.auditEvent.count({ where: { tenantId: W.T.tenantId, action, entityId } });
  const updatedAtOf = async (id: string) => (await money(id)).updatedAt.toISOString();
  const revalidated = () => revalidatePathSpy.mock.calls.map((c) => c[0]);

  beforeAll(async () => {
    db = ownerClient();
  });
  beforeEach(() => {
    fake = installFakeMp({ webhook: POST });
    tok.claims = { session_id: `sess-${uniqueSuffix()}`, aal: "aal2" };
    for (const c of [STEP_UP_COOKIE, TWO_FACTOR_COOKIE, SUPPORT_COOKIE]) cookies().delete(c);
    realtimeFake.reset();
    revalidatePathSpy.mockClear();
    spies.guardReason = null;
  });
  afterEach(() => {
    fake?.uninstall();
    fake = null;
    asAnonymous();
  });
  afterAll(async () => {
    if (!db) return;
    if (twoFactorUsers.length) await db.userProfile.updateMany({ where: { id: { in: twoFactorUsers } }, data: { twoFactorTotp: false } });
    for (const t of tenants) await t.cleanup();
    await db.$disconnect();
  });

  // ── ACT1 · imputar ────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF5-ACT1] la Secretaría imputa un FULL exacto: destino PAID por Mercado Pago, link del destino anulado y vencido, refs publicados y revalidación; el replay no repite nada", async () => {
    const W = await world();
    const src = await orphanPaid(W);
    const target = await booking(W, { status: "CONFIRMED" });
    const live = await link(W, { bookingId: target, kind: "FULL", amountCents: 5000 });

    asUser(W.sec.userId);
    const list = await listImputationTargets({ chargeId: src.chargeId });
    if (!list.ok) throw new Error(list.error);
    const t = list.data.targets.find((x) => x.bookingId === target);
    expect(t).toMatchObject({ fit: "exact", remainingCents: 5000, afterCents: 0 });
    expect(list.data.charge).toMatchObject({ id: src.chargeId, amountCents: 5000 });

    realtimeFake.reset();
    revalidatePathSpy.mockClear();
    const r = await imputeOnlineCharge({ chargeId: src.chargeId, targetBookingId: target, expectedTargetUpdatedAt: t!.updatedAt });
    expect(r).toEqual({ ok: true, data: { imputedKind: "FULL", targetBookingId: target, remainingCents: 0, cancelledLinks: 1, replay: false } });

    expect(await money(target)).toMatchObject({ paymentStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO", copagoCollectedById: null });
    expect(await money(src.source)).toMatchObject({ status: "CANCELLED", paymentStatus: "UNPAID", copagoPaymentMethod: null });
    expect(await chargeRow(src.chargeId)).toMatchObject({ status: "PAID", imputedBookingId: target, imputedKind: "FULL", imputedByUserId: W.sec.userId });
    expect(await chargeRow(live.chargeId)).toMatchObject({ status: "CANCELLED", cancelReason: "collected" });
    // Post-commit: la preferencia del link anulado quedó vencida en Mercado Pago.
    expect(fakeMpGetPreference(live.prefId)?.expired).toBe(true);
    expect(await audits(W, ONLINE_PAYMENTS_AUDIT.onlineChargeImputed, src.chargeId)).toBe(1);
    const published = realtimeFake.calls.filter((c) => c.tenantId === W.T.tenantId && c.refs);
    expect(published).toHaveLength(1);
    expect(published[0].refs!.map((x) => x.bookingId).sort()).toEqual([src.source, target].sort());
    expect(revalidated()).toEqual(expect.arrayContaining([`/pacientes/${W.patientId}`, "/cobros"]));

    // Replay (doble click): ok sin escribir, sin publicar ni revalidar.
    realtimeFake.reset();
    revalidatePathSpy.mockClear();
    const again = await imputeOnlineCharge({ chargeId: src.chargeId, targetBookingId: target, expectedTargetUpdatedAt: t!.updatedAt });
    expect(again).toEqual({ ok: true, data: { imputedKind: "FULL", targetBookingId: target, remainingCents: 0, cancelledLinks: 0, replay: true } });
    expect(realtimeFake.calls).toHaveLength(0);
    expect(revalidatePathSpy).not.toHaveBeenCalled();
    expect(await audits(W, ONLINE_PAYMENTS_AUDIT.onlineChargeImputed, src.chargeId)).toBe(1);
  });

  it("[CF5-ACT1] compuertas: collectOwn sobre el cobro de otro profesional, zod, `stale`, excedente y el guard de M26 → nada escrito", async () => {
    const W = await world();
    const src = await orphanPaid(W);
    const target = await booking(W, { status: "CONFIRMED" });
    const small = await booking(W, { status: "CONFIRMED", copagoCents: 3000 });
    const before = await chargeRow(src.chargeId);
    realtimeFake.reset(); // el webhook del pago (fixture) ya publicó lo suyo

    // Otro profesional (solo cobra lo suyo): ni la lista ni la imputación.
    asUser(W.kine2.userId);
    expect(await listImputationTargets({ chargeId: src.chargeId })).toEqual({ ok: false, error: FORBIDDEN });
    expect(await imputeOnlineCharge({ chargeId: src.chargeId, targetBookingId: target, expectedTargetUpdatedAt: await updatedAtOf(target) })).toEqual({
      ok: false,
      error: FORBIDDEN,
    });

    // El profesional dueño (collectOwn sobre su propio cobro) pasa el permiso; zod frena lo mal formado.
    asUser(W.kine.userId);
    expect(await imputeOnlineCharge({ chargeId: src.chargeId, targetBookingId: target, expectedTargetUpdatedAt: "ayer" })).toEqual({ ok: false, error: INVALID });
    expect(
      await imputeOnlineCharge({ chargeId: src.chargeId, targetBookingId: target, expectedTargetUpdatedAt: new Date().toISOString(), extra: 1 } as never)
    ).toEqual({ ok: false, error: INVALID });
    expect(await listImputationTargets({ chargeId: "" })).toEqual({ ok: false, error: INVALID });
    // Ids de otro consultorio o inexistentes: no se confirma nada.
    expect(await listImputationTargets({ chargeId: `no-existe-${randomUUID()}` })).toEqual({ ok: false, error: "No encontramos ese pago." });

    // `stale`: el destino cambió desde que se listó → la UI recarga.
    expect(
      await imputeOnlineCharge({ chargeId: src.chargeId, targetBookingId: target, expectedTargetUpdatedAt: new Date(Date.now() - 86_400_000).toISOString() })
    ).toEqual({ ok: false, error: IMPUTE_COPY.stale, stale: true });

    // Excedente (D-CF5-2): $50 contra $30 que se deben.
    expect(await imputeOnlineCharge({ chargeId: src.chargeId, targetBookingId: small, expectedTargetUpdatedAt: await updatedAtOf(small) })).toEqual({
      ok: false,
      error: IMPUTE_COPY.excess,
    });

    // El guard de M26 (P0001) aborta la tx: la action lo atrapa AFUERA de `runWithRls` y muestra su copy.
    spies.guardReason = "not-live";
    expect(await imputeOnlineCharge({ chargeId: src.chargeId, targetBookingId: target, expectedTargetUpdatedAt: await updatedAtOf(target) })).toEqual({
      ok: false,
      error: IMPUTE_COPY.notLive,
    });

    expect(await chargeRow(src.chargeId)).toEqual(before);
    expect(await money(target)).toMatchObject({ paymentStatus: "UNPAID", onlineDepositCents: 0 });
    expect(await audits(W, ONLINE_PAYMENTS_AUDIT.onlineChargeImputed, src.chargeId)).toBe(0);
    expect(realtimeFake.calls.filter((c) => c.refs)).toHaveLength(0);
  });

  it("[CF5-ACT1] soporte nunca imputa ni reintegra; en modo lectura tampoco (copy del modo lectura, nada escrito, nada a MP)", async () => {
    const W = await world();
    const src = await orphanPaid(W);
    const target = await booking(W, { status: "CONFIRMED" });
    const expected = await updatedAtOf(target);

    const superadmin = `test-user-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id: superadmin, email: `${superadmin}@test.local`, fullName: "Super ACT", isPlatformAdmin: true } });
    const session = await db.supportSession.create({ data: { tenantId: W.T.tenantId, superadminId: superadmin, reason: "CF5-ACT: soporte y cobros" } });
    try {
      asUser(superadmin);
      cookies().set(SUPPORT_COOKIE, makeSupportCookieValue(session.id, superadmin));
      expect(await listImputationTargets({ chargeId: src.chargeId })).toEqual({ ok: false, error: SUPPORT });
      expect(await imputeOnlineCharge({ chargeId: src.chargeId, targetBookingId: target, expectedTargetUpdatedAt: expected })).toEqual({ ok: false, error: SUPPORT });
      expect(await refundOnlineCharge({ chargeId: src.chargeId })).toEqual({ ok: false, error: SUPPORT });
    } finally {
      cookies().delete(SUPPORT_COOKIE);
      await db.supportSession.deleteMany({ where: { superadminId: superadmin } });
      await db.userProfile.deleteMany({ where: { id: superadmin } });
    }

    const prev = process.env.TENANT_ACCESS_ENFORCEMENT;
    await db.tenant.update({ where: { id: W.T.tenantId }, data: { subscriptionStatus: "CANCELLED" } });
    process.env.TENANT_ACCESS_ENFORCEMENT = "enforce";
    try {
      asUser(W.kine.userId);
      expect(await imputeOnlineCharge({ chargeId: src.chargeId, targetBookingId: target, expectedTargetUpdatedAt: expected })).toEqual({
        ok: false,
        error: READ_ONLY_MESSAGE,
      });
      expect(await refundOnlineCharge({ chargeId: src.chargeId })).toEqual({ ok: false, error: READ_ONLY_MESSAGE });
    } finally {
      if (prev === undefined) delete process.env.TENANT_ACCESS_ENFORCEMENT;
      else process.env.TENANT_ACCESS_ENFORCEMENT = prev;
    }
    expect(await chargeRow(src.chargeId)).toMatchObject({ status: "PAID", imputedBookingId: null });
    expect(await refundState(src.chargeId)).toBeNull();
    expect(fakeMpRefunds()).toHaveLength(0);
  });

  // ── ACT2 · reintegrar ─────────────────────────────────────────────────────────────────────────────────────────

  it("[CF5-ACT2] el profesional dueño de la cuenta reintegra: REFUNDED por el consumidor, un aviso por persona, una clave, audit; nadie más puede", async () => {
    const W = await world();
    const src = await orphanPaid(W);
    const kineName = displayMemberName((await db.userProfile.findUniqueOrThrow({ where: { id: W.kine.userId } })).fullName);

    // Secretaría y Titular (cobran todo, pero la plata sale de la cuenta del profesional) → «Lo reintegra …».
    for (const userId of [W.sec.userId, W.T.userId]) {
      asUser(userId);
      expect(await refundOnlineCharge({ chargeId: src.chargeId })).toEqual({ ok: false, error: REFUND_COPY.ownerPractitioner(kineName) });
    }
    // Otro profesional: ni siquiera cobra ese turno.
    asUser(W.kine2.userId);
    expect(await refundOnlineCharge({ chargeId: src.chargeId })).toEqual({ ok: false, error: FORBIDDEN });
    expect(fakeMpRefunds()).toHaveLength(0);
    expect(await refundState(src.chargeId)).toBeNull();

    asUser(W.kine.userId);
    revalidatePathSpy.mockClear();
    const r = await refundOnlineCharge({ chargeId: src.chargeId });
    expect(r).toEqual({ ok: true, data: { state: "refunded", amountCents: 5000, imputedTargetReopened: false } });
    expect((await chargeRow(src.chargeId)).status).toBe("REFUNDED");
    expect((await money(src.source)).paymentStatus).toBe("REFUNDED");
    expect(fakeMpRefunds().map((x) => ({ paymentId: x.paymentId, key: x.idempotencyKey, amountCents: x.amountCents }))).toEqual([
      { paymentId: src.paymentId, key: refundKey(src.chargeId), amountCents: 5000 },
    ]);
    // El webhook del reintegro (que el fake manda antes de responder) y el consumo de la action: UN aviso por persona.
    const notes = await db.notification.findMany({ where: { tenantId: W.T.tenantId, title: N.refundTitle(formatARS(5000)) }, select: { userId: true } });
    expect(notes.length).toBeGreaterThan(0);
    expect(new Set(notes.map((n) => n.userId)).size).toBe(notes.length);
    expect(await audits(W, ONLINE_PAYMENTS_AUDIT.onlineChargeRefundRequested, src.chargeId)).toBe(1);
    expect(revalidated()).toEqual(expect.arrayContaining([`/pacientes/${W.patientId}`, "/cobros"]));

    // Otra vez: ya está reintegrado (no se vuelve a pedir a MP).
    expect(await refundOnlineCharge({ chargeId: src.chargeId })).toEqual({ ok: false, error: REFUND_COPY.alreadyRefunded });
    expect(fakeMpRefunds()).toHaveLength(1);
  });

  it("[CF5-ACT2] cuenta del consultorio: el Titular sin step-up → StepUpRequiredError sin escribir nada; con step-up anda; la Secretaría no", async () => {
    const W = await world();
    const clinic = await connectFakeAccount(db, W.T, { seller: 2, kind: "CLINIC" });
    const src = await orphanPaid(W, { acc: clinic, practitionerId: W.T.practitionerId });

    asUser(W.sec.userId);
    expect(await refundOnlineCharge({ chargeId: src.chargeId })).toEqual({ ok: false, error: REFUND_COPY.ownerClinic });

    asUser(W.T.userId);
    await db.userProfile.update({ where: { id: W.T.userId }, data: { twoFactorTotp: true } });
    twoFactorUsers.push(W.T.userId);
    await expect(refundOnlineCharge({ chargeId: src.chargeId })).rejects.toBeInstanceOf(StepUpRequiredError);
    expect(fakeMpRefunds()).toHaveLength(0);
    expect(await refundState(src.chargeId)).toBeNull();
    expect(await audits(W, ONLINE_PAYMENTS_AUDIT.onlineChargeRefundRequested, src.chargeId)).toBe(0);

    setStepUpCookie(W.T.userId, tok.claims!.session_id);
    expect(await refundOnlineCharge({ chargeId: src.chargeId })).toEqual({
      ok: true,
      data: { state: "refunded", amountCents: 5000, imputedTargetReopened: false },
    });
    expect((await chargeRow(src.chargeId)).status).toBe("REFUNDED");
    expect(fakeMpRefunds().map((x) => x.idempotencyKey)).toEqual([refundKey(src.chargeId)]);
  });

  it("[CF5-ACT2] cuenta a reconectar o desconectada (RD-1) y un 403 de Mercado Pago (sin scope `write`) → copy propio, el cobro sigue PAID", async () => {
    const W = await world();
    const src = await orphanPaid(W);
    asUser(W.kine.userId);

    // 403 = el token no tiene el scope `write` (S16): se registra `refund = failed` y se pide reconectar.
    fakeMpFailNext("refund", 403, { message: "forbidden" });
    expect(await refundOnlineCharge({ chargeId: src.chargeId })).toEqual({ ok: false, error: REFUND_COPY.reauth });
    expect((await chargeRow(src.chargeId)).status).toBe("PAID");
    expect(await refundState(src.chargeId)).toBe("failed");
    expect(fakeMpRefunds()).toHaveLength(0);

    await db.mpAccount.update({ where: { id: W.acc.accountId }, data: { status: "REAUTH_REQUIRED", reauthRequiredAt: new Date() } });
    expect(await refundOnlineCharge({ chargeId: src.chargeId })).toEqual({ ok: false, error: REFUND_COPY.reauth });
    await db.mpAccount.update({
      where: { id: W.acc.accountId },
      data: { status: "DISCONNECTED", disconnectedAt: new Date(), disconnectedByUserId: W.T.userId, linksDelegated: false },
    });
    expect(await refundOnlineCharge({ chargeId: src.chargeId })).toEqual({ ok: false, error: REFUND_COPY.disconnected });
    expect(fakeMpRefunds()).toHaveLength(0);
    // Solo el intento del 403 llegó a pedir el reintegro (la cuenta caída se corta antes de escribir).
    expect(await audits(W, ONLINE_PAYMENTS_AUDIT.onlineChargeRefundRequested, src.chargeId)).toBe(1);
  });

  // ── ACT3 · reintegrar lo imputado ─────────────────────────────────────────────────────────────────────────────

  it("[CF5-ACT3] reintegrar un FULL imputado reabre el destino (REFUNDED) y no toca el origen", async () => {
    const W = await world();
    const src = await orphanPaid(W);
    const target = await booking(W, { status: "CONFIRMED" });
    asUser(W.kine.userId);
    const imp = await imputeOnlineCharge({ chargeId: src.chargeId, targetBookingId: target, expectedTargetUpdatedAt: await updatedAtOf(target) });
    expect(imp).toMatchObject({ ok: true, data: { imputedKind: "FULL" } });
    const srcBefore = await money(src.source);

    const r = await refundOnlineCharge({ chargeId: src.chargeId });
    expect(r).toEqual({ ok: true, data: { state: "refunded", amountCents: 5000, imputedTargetReopened: true } });
    expect(await money(target)).toMatchObject({ paymentStatus: "REFUNDED", copagoPaymentMethod: "MERCADO_PAGO" });
    const srcAfter = await money(src.source);
    expect(srcAfter).toMatchObject({ status: "CANCELLED", paymentStatus: "UNPAID", copagoPaymentMethod: null });
    expect(srcAfter.updatedAt.getTime()).toBe(srcBefore.updatedAt.getTime());
  });

  it("[CF5-ACT3] reintegrar una seña imputada en parte → el destino vuelve a deberla", async () => {
    const W = await world();
    const src = await orphanPaid(W, { kind: "DEPOSIT", amountCents: 2000 });
    const target = await booking(W, { status: "CONFIRMED", copagoCents: 5000 });
    asUser(W.kine.userId);
    const imp = await imputeOnlineCharge({ chargeId: src.chargeId, targetBookingId: target, expectedTargetUpdatedAt: await updatedAtOf(target) });
    expect(imp).toEqual({ ok: true, data: { imputedKind: "DEPOSIT", targetBookingId: target, remainingCents: 3000, cancelledLinks: 0, replay: false } });
    expect((await money(target)).onlineDepositCents).toBe(2000);
    expect((await money(src.source)).onlineDepositCents).toBe(0);

    expect(await refundOnlineCharge({ chargeId: src.chargeId })).toEqual({
      ok: true,
      data: { state: "refunded", amountCents: 2000, imputedTargetReopened: true },
    });
    expect(await money(target)).toMatchObject({ paymentStatus: "UNPAID", onlineDepositCents: 0 });
    expect((await money(src.source)).onlineDepositCents).toBe(0);
  });

  // ── ACT4 · reintento ──────────────────────────────────────────────────────────────────────────────────────────

  it("[CF5-ACT4] un reintegro que falla (5xx) y el reintento con la misma clave → un solo reintegro en Mercado Pago", async () => {
    const W = await world();
    const src = await orphanPaid(W);
    asUser(W.kine.userId);

    fakeMpFailNext("refund", 502);
    expect(await refundOnlineCharge({ chargeId: src.chargeId })).toEqual({ ok: false, error: REFUND_COPY.failed("no respondió a tiempo") });
    expect((await chargeRow(src.chargeId)).status).toBe("PAID");
    expect(await refundState(src.chargeId)).toBe("failed");
    expect(fakeMpRefunds()).toHaveLength(0);

    expect(await refundOnlineCharge({ chargeId: src.chargeId })).toEqual({
      ok: true,
      data: { state: "refunded", amountCents: 5000, imputedTargetReopened: false },
    });
    expect(fakeMpRefunds().map((x) => x.idempotencyKey)).toEqual([refundKey(src.chargeId)]);
    const posts = fake!.calls.filter((u) => u.includes(`/v1/payments/${src.paymentId}/refunds`));
    expect(posts).toHaveLength(2);
    expect(await audits(W, ONLINE_PAYMENTS_AUDIT.onlineChargeRefundRequested, src.chargeId)).toBe(2);
  });
});
