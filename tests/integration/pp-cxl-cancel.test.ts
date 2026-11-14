/**
 * [PP-CXL] Cancelar desde el portal con reintegro automático (C-PP-M2), «Avisar que no puedo ir» (C-PP-M4) y el cron
 * `retryPendingPatientRefunds` (plan §33 §5.3, §6; decisión 2, R4/R5, D-PP-6/7; PP-W1-FIX A1/B5).
 *
 * Símbolos REALES contra Postgres en los tres roles (`test:integration`, `:owner`, `:service`): `cancelPortalBooking`,
 * `notifyPortalCannotAttend`, `runMpConnectMaintenance` (el cron diario de MP, que llama a la etapa nueva), la ruta del
 * webhook (`POST` de `app/api/webhooks/mercadopago/route.ts`), `refundOnlineCharge` (la action «Reintegrar» del staff),
 * `setBookingCopagoPaid` (cobrar a mano) e `imputeChargeInTx`. Se reemplaza solo lo externo: la red de Mercado Pago
 * (fake local), el rate limit y la sesión del staff.
 *
 * «Fail-closed sin escribir»: cada bloqueo compara una foto de las filas (turno con `updatedAt`, cobros con su
 * `rawPayload`, audits del turno) antes y después, y que el fake no recibió ningún reintegro.
 *
 * Carreras: «portón» sobre la fila del turno (una tx del test la toma `FOR UPDATE`), los dos escritores quedan detrás
 * (`pg_blocking_pids` encadenado) y se abre; la cola de Postgres es FIFO, así que se alterna quién va primero y cada
 * test exige ver los dos órdenes (molde de `tests/integration/cf5-races.test.ts`).
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }),
}));

import { randomBytes, randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { POST } from "@/app/api/webhooks/mercadopago/route";
import { runWithRls } from "@/lib/rls";
import {
  PORTAL_CANCEL_AUDIT,
  PORTAL_RESCHEDULE_AUDIT,
  cancelPortalBooking,
  notifyPortalCannotAttend,
  readPortalCancelDecision,
  type PortalCancelInput,
  type PortalCancelResult,
} from "@/lib/portal-booking-cancel-internal";
import {
  PATIENT_REFUND_EXHAUSTED_AUDIT,
  portalRefundPatientStatus,
  refundKey,
  retryPendingPatientRefunds,
} from "@/lib/online-charge-refund-internal";
import { getGuestBookingDetail } from "@/lib/portal-bookings-internal";
import { runMpConnectMaintenance } from "@/lib/mp-connect/cron-internal";
import type { PortalPatientRef } from "@/lib/portal-identity-internal";
import { chargeFlagsOf } from "@/lib/online-charges-view";
import { imputeChargeInTx } from "@/lib/online-charge-imputation-internal";
import { refundOnlineCharge } from "@/lib/online-charge-actions";
import { setBookingCopagoPaid } from "@/lib/bookings";
import { makeBookingManageCookie } from "@/lib/booking-manage-token";
import { mpFetch } from "@/lib/mp-connect/http";
import { buildChargePreference, connectNotificationUrl } from "@/lib/mp-connect/preference";
import { signMpNotification } from "@/lib/mp-connect/signature";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import {
  connectFakeAccount,
  fakeMpFailNext,
  fakeMpGetPayment,
  fakeMpRefunds,
  FAKE_APP_URL,
  FAKE_HOOK_SECRET,
  installFakeMp,
  payFake,
  type FakeAccount,
  type InstalledFakeMp,
} from "@/tests/helpers/mp-connect-fake";
import { addPlanBooking, createPlan } from "@/tests/helpers/plan-factory";
import { addPatient, createEphemeralTenant, ownerClient, sweepOrphanTestTenants, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const COPAGO = 5000;
const DEPOSIT = 2000;
const CANCEL_WINDOW_MIN = 24 * 60;
const HOOK_URL = `${FAKE_APP_URL}/api/webhooks/mercadopago`;
const RACE_TIMEOUT = 240_000;
/**
 * Cada test arma varios consultorios de fixtures (cuenta de MP, pagos por el webhook real): con la base local compartida
 * por otras sesiones, el default de 30 s no alcanza. El techo es del test, no de las tx (esas tienen el suyo).
 */
const TEST_TIMEOUT = 180_000;
const HOOK_TIMEOUT = 120_000;
const ROUNDS = 10;

type Settled<T> = { v: T; e?: undefined } | { v?: undefined; e: unknown };
const settle = <T,>(p: Promise<T>): Promise<Settled<T>> => p.then((v) => ({ v }), (e: unknown) => ({ e }));
function valueOf<T>(s: Settled<T>, what: string): T {
  if (s.e !== undefined) throw new Error(`${what} tiró: ${s.e instanceof Error ? `${s.e.name}: ${s.e.message}` : String(s.e)}`);
  return s.v as T;
}
function deferred<T = void>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe.skipIf(!RUN)("[PP-CXL] cancelar desde el portal (C-PP-M2 / C-PP-M4) y el cron de reintegros", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let acc: FakeAccount;
  let fake: InstalledFakeMp | null = null;
  let slot = 0;
  /** El webhook que el fake POSTea entra acá; por default la ruta real (`payQuietly` lo cambia un momento). */
  let routeImpl: (req: Request) => Promise<Response> = POST;
  const extraUsers: string[] = [];

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
  }, HOOK_TIMEOUT);
  afterAll(async () => {
    await db?.$disconnect();
  });
  beforeEach(async () => {
    T = await createEphemeralTenant(db);
    routeImpl = POST;
    fake = installFakeMp({ webhook: (req) => routeImpl(req) });
    acc = await connectFakeAccount(db, T, {});
    await db.tenant.update({ where: { id: T.tenantId }, data: { portalCancelMinMinutes: CANCEL_WINDOW_MIN } });
    asAnonymous();
  }, HOOK_TIMEOUT);
  afterEach(async () => {
    fake?.uninstall();
    fake = null;
    asAnonymous();
    await T?.cleanup();
    for (const id of extraUsers.splice(0)) await db.userProfile.deleteMany({ where: { id } });
  }, HOOK_TIMEOUT);

  // ── Fixtures ────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Un día distinto por llamada, 13:00 UTC = 10:00 AR, a 3+ días (en plazo con 24 h). */
  function nextSlot(): Date {
    slot += 1;
    const d = new Date(Date.now() + (3 + slot) * DAY);
    d.setUTCHours(13, 0, 0, 0);
    return d;
  }

  async function makeBooking(
    patientId: string,
    o: { scheduledFor?: Date; status?: "CONFIRMED" | "PENDING" | "CANCELLED"; attendingAt?: Date | null } = {}
  ) {
    return db.booking.create({
      data: {
        tenantId: T.tenantId,
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        patientId,
        scheduledFor: o.scheduledFor ?? nextSlot(),
        durationMin: 45,
        status: o.status ?? "CONFIRMED",
        copagoCents: COPAGO,
        attendingAt: o.attendingAt ?? null,
        idempotencyKey: `test-${randomUUID()}`,
      },
      select: { id: true, scheduledFor: true, updatedAt: true },
    });
  }

  async function preferenceFor(chargeId: string, amountCents: number) {
    const body = buildChargePreference({
      charge: { id: chargeId, amountCents, scheduledFor: new Date() },
      tenantName: "Consultorio de prueba",
      mode: "LINK",
      notificationUrl: connectNotificationUrl(FAKE_APP_URL, acc.webhookRef),
      backUrls: { success: `${FAKE_APP_URL}/ok`, failure: `${FAKE_APP_URL}/ko`, pending: `${FAKE_APP_URL}/pend` },
      expiresAt: new Date(Date.now() + DAY),
    });
    const r = await mpFetch("/checkout/preferences", { token: acc.accessToken, method: "POST", body });
    if (!r.ok) throw new Error("no se creó la preferencia en el fake");
    const pref = r.json as { id: string; init_point: string };
    await db.onlineCharge.update({ where: { id: chargeId }, data: { preferenceId: pref.id, checkoutUrl: pref.init_point } });
    return pref.id;
  }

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
        concept: "Seña del turno",
        publicToken: randomBytes(16).toString("base64url"),
        createdByUserId: T.userId,
        expiresAt: new Date(Date.now() + DAY),
        idempotencyKey: `link:${randomUUID()}`,
      },
    });
    const prefId = await preferenceFor(charge.id, o.amountCents);
    return { chargeId: charge.id, prefId };
  }

  /** Paciente con email + turno CONFIRMED en plazo + seña PAID por la ruta real del webhook. */
  async function paidDeposit(o: { scheduledFor?: Date; kind?: "FULL" | "DEPOSIT" } = {}) {
    const patientId = await addPatient(db, T, { firstName: "Ana", lastName: "Pérez", email: `ana-${randomUUID().slice(0, 8)}@test.local` });
    const b = await makeBooking(patientId, { scheduledFor: o.scheduledFor });
    const kind = o.kind ?? "DEPOSIT";
    const amount = kind === "FULL" ? COPAGO : DEPOSIT;
    const link = await makeLink({ patientId, bookingId: b.id, kind, amountCents: amount });
    const pay = await payFake(link.prefId, "approved");
    expect(pay.webhookResult).toBe("applied");
    const c = await db.onlineCharge.findUniqueOrThrow({ where: { id: link.chargeId }, select: { status: true } });
    expect(c.status).toBe("PAID");
    return { patientId, bookingId: b.id, scheduledFor: b.scheduledFor, chargeId: link.chargeId, prefId: link.prefId, paymentId: pay.paymentId, amount };
  }

  async function plainBooking(o: { scheduledFor?: Date; attendingAt?: Date | null; status?: "CONFIRMED" | "PENDING" } = {}) {
    const patientId = await addPatient(db, T, { firstName: "Bea", lastName: "Gómez", email: `bea-${randomUUID().slice(0, 8)}@test.local` });
    const b = await makeBooking(patientId, o);
    return { patientId, bookingId: b.id, scheduledFor: b.scheduledFor };
  }

  /** Cookie de gestión del invitado (C-PP4) de ESE turno. */
  function guestCookie(f: { bookingId: string; patientId: string; scheduledFor: Date }, tenantId = T.tenantId): string {
    const c = makeBookingManageCookie({ bookingId: f.bookingId, patientId: f.patientId, tenantId, scheduledFor: f.scheduledFor });
    if (!c) throw new Error("no se pudo emitir la cookie");
    return c.value;
  }

  function cancelInput(
    f: { bookingId: string; patientId: string; scheduledFor: Date },
    expected: PortalCancelInput["expected"],
    o: Partial<PortalCancelInput> = {}
  ): PortalCancelInput {
    return {
      principal: { kind: "guest", manageCookie: guestCookie(f) },
      bookingId: f.bookingId,
      expectedScheduledFor: f.scheduledFor.toISOString(),
      expected,
      idempotencyKey: randomUUID(),
      ...o,
    };
  }

  /**
   * M1 (fixer de PP-W2): la sesión ya resuelta es lo que devuelve `requirePortalPatient` (acá armado para el test: el
   * server solo usa `tenantId`, `patientId` y `userId`, y la tx vuelve a exigir el vínculo).
   */
  function portalRef(patientId: string, userId: string): PortalPatientRef {
    return {
      userId,
      tenantId: T.tenantId,
      patientId,
      tenant: { id: T.tenantId, slug: T.slug, name: "Consultorio de prueba", vertical: "GENERAL", publicEmail: null },
      modules: new Set(),
      surfacesOpen: true,
      patient: { firstName: "Bea", lastName: "Gómez", assignedPractitionerId: null },
    };
  }

  /** Foto de todo lo que una cancelación podría escribir (para «fail-closed sin escribir»). */
  async function snapshot(bookingId: string) {
    const [booking, charges, audits, links] = await Promise.all([
      db.booking.findUniqueOrThrow({
        where: { id: bookingId },
        select: {
          status: true,
          updatedAt: true,
          paymentStatus: true,
          onlineDepositCents: true,
          patientCancelRequestedAt: true,
          patientReplyFor: true,
        },
      }),
      db.onlineCharge.findMany({
        where: { tenantId: T.tenantId, OR: [{ bookingId }, { imputedBookingId: bookingId }] },
        select: { id: true, status: true, rawPayload: true, cancelReason: true, updatedAt: true },
        orderBy: { id: "asc" },
      }),
      db.auditEvent.count({ where: { tenantId: T.tenantId, entityId: bookingId } }),
      db.auditEvent.count({ where: { tenantId: T.tenantId, action: "onlineCharge.refund_requested" } }),
    ]);
    return { booking, charges, audits, links, refunds: fakeMpRefunds().length };
  }

  async function expectBlocked(
    f: { bookingId: string; patientId: string; scheduledFor: Date },
    input: PortalCancelInput,
    error: string
  ) {
    const before = await snapshot(f.bookingId);
    const r = await cancelPortalBooking(input);
    expect(r).toEqual({ ok: false, error });
    expect(await snapshot(f.bookingId)).toEqual(before);
  }

  const portalAudits = (bookingId: string) => db.auditEvent.count({ where: { tenantId: T.tenantId, entityId: bookingId, action: PORTAL_CANCEL_AUDIT } });
  const refundsFor = (paymentId: string) => fakeMpRefunds().filter((r) => r.paymentId === paymentId);

  async function waitFor<T>(what: string, read: () => Promise<T>, ok: (v: T) => boolean, ms = 5_000): Promise<T> {
    const until = Date.now() + ms;
    for (;;) {
      const v = await read();
      if (ok(v)) return v;
      if (Date.now() > until) throw new Error(`timeout esperando ${what}: ${JSON.stringify(v)}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  async function hook(paymentId: string): Promise<{ status: number; result: string }> {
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
    return { status: res.status, result: ((await res.json()) as { result: string }).result };
  }

  // ── Portón (molde de cf5-races) ──────────────────────────────────────────────────────────────────────────────────

  type Gate = { pid: number; release: () => Promise<void> };
  async function rowGate(bookingId: string): Promise<Gate> {
    const free = deferred();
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
        await free.promise;
      },
      { timeout: 90_000, maxWait: 10_000 }
    );
    done.catch((e: unknown) => failed(e));
    const pid = await readyP;
    return {
      pid,
      release: async () => {
        free.resolve();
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
  async function waitBehind(gate: Gate, n: number, early: () => string | null, timeoutMs = 20_000) {
    const until = Date.now() + timeoutMs;
    let last = 0;
    for (;;) {
      last = await blockedBehind(gate.pid);
      if (last >= n) return;
      const why = early();
      if (why) throw new Error(`portón: ${why} sin quedar bloqueado (${last}/${n})`);
      if (Date.now() >= until) throw new Error(`portón: ${last}/${n} bloqueados después de ${timeoutMs} ms`);
      await new Promise((r) => setTimeout(r, 25));
    }
  }
  async function raceAtGate<A, B>(gate: Gate, a: () => Promise<A>, b: () => Promise<B>, aFirst: boolean) {
    const finished: string[] = [];
    const track = <X,>(label: string, p: Promise<X>) =>
      settle(p).then((r) => {
        finished.push(r.e !== undefined ? `${label} tiró (${r.e instanceof Error ? r.e.message : String(r.e)})` : `${label} terminó`);
        return r;
      });
    const early = () => (finished.length > 0 ? finished.join("; ") : null);
    let pa: Promise<Settled<A>> | null = null;
    let pb: Promise<Settled<B>> | null = null;
    try {
      if (aFirst) {
        pa = track("A", a());
        await waitBehind(gate, 1, early);
        pb = track("B", b());
      } else {
        pb = track("B", b());
        await waitBehind(gate, 1, early);
        pa = track("A", a());
      }
      await waitBehind(gate, 2, early);
    } finally {
      await gate.release();
    }
    const [ra, rb] = await Promise.all([pa, pb]);
    return { a: ra!, b: rb! };
  }

  // ── Bloqueos: fail-closed sin escribir ────────────────────────────────────────────────────────────────────────────

  it("[PP-CXL1] cada bloqueo de C-PP-M2 rechaza y deja las filas intactas (ni un POST a Mercado Pago)", async () => {
    // Copago cobrado a mano en el mostrador.
    {
      const f = await plainBooking();
      await db.booking.update({
        where: { id: f.bookingId },
        data: { paymentStatus: "PAID", copagoPaymentMethod: "CASH", copagoCollectedById: T.userId, copagoPaidAt: new Date() },
      });
      await expectBlocked(f, cancelInput(f, { mode: "cancel", refundCents: 0 }), "stale");
    }
    // La obra social ya liquidó el turno.
    {
      const f = await plainBooking();
      await db.booking.update({ where: { id: f.bookingId }, data: { insurerPaidAt: new Date() } });
      await expectBlocked(f, cancelInput(f, { mode: "cancel", refundCents: 0 }), "stale");
    }
    // `Payment` legado con plata.
    {
      const f = await plainBooking();
      await db.payment.create({ data: { bookingId: f.bookingId, status: "PAID", amountCents: COPAGO } });
      await expectBlocked(f, cancelInput(f, { mode: "cancel", refundCents: 0 }), "stale");
    }
    // Reintegro en curso (pedido hace 2 min desde Cobros).
    {
      const f = await paidDeposit();
      const c = await db.onlineCharge.findUniqueOrThrow({ where: { id: f.chargeId }, select: { rawPayload: true } });
      await db.onlineCharge.update({
        where: { id: f.chargeId },
        data: {
          rawPayload: {
            ...((c.rawPayload as Record<string, unknown>) ?? {}),
            refund: { state: "requested", key: refundKey(f.chargeId), requestedAt: new Date(Date.now() - 2 * MIN).toISOString(), byUserId: T.userId },
          } as Prisma.InputJsonValue,
        },
      });
      await expectBlocked(f, cancelInput(f, { mode: "refund", refundCents: DEPOSIT }), "stale");
    }
    // Cobro retenido (AUTHORIZED) con este turno efectivo.
    {
      const f = await plainBooking();
      const link = await makeLink({ patientId: f.patientId, bookingId: f.bookingId, kind: "DEPOSIT", amountCents: DEPOSIT });
      await payFake(link.prefId, "pending");
      const st = (await db.onlineCharge.findUniqueOrThrow({ where: { id: link.chargeId }, select: { status: true } })).status;
      expect(st).toBe("AUTHORIZED");
      await expectBlocked(f, cancelInput(f, { mode: "cancel", refundCents: 0 }), "stale");
    }
    // Cuenta de Mercado Pago que cobró, a reconectar.
    {
      const f = await paidDeposit();
      await db.mpAccount.update({ where: { id: acc.accountId }, data: { status: "REAUTH_REQUIRED", reauthRequiredAt: new Date() } });
      try {
        await expectBlocked(f, cancelInput(f, { mode: "refund", refundCents: DEPOSIT }), "stale");
      } finally {
        await db.mpAccount.update({ where: { id: acc.accountId }, data: { status: "ACTIVE", reauthRequiredAt: null } });
      }
    }
    // Mercado Pago apagado con plata para reintegrar.
    {
      const f = await paidDeposit();
      const prev = process.env.MP_CONNECT_MODE;
      process.env.MP_CONNECT_MODE = "off";
      try {
        await expectBlocked(f, cancelInput(f, { mode: "refund", refundCents: DEPOSIT }), "stale");
      } finally {
        process.env.MP_CONNECT_MODE = prev;
      }
    }
    // Fuera de plazo (a 3 h con plazo de 24 h).
    {
      const f = await paidDeposit({ scheduledFor: new Date(Date.now() + 3 * HOUR) });
      await expectBlocked(f, cancelInput(f, { mode: "refund", refundCents: DEPOSIT }), "windowClosed");
    }
    // Plazo apagado (R10).
    {
      const f = await plainBooking();
      await db.tenant.update({ where: { id: T.tenantId }, data: { portalCancelMinMinutes: null } });
      try {
        await expectBlocked(f, cancelInput(f, { mode: "cancel", refundCents: 0 }), "stale");
      } finally {
        await db.tenant.update({ where: { id: T.tenantId }, data: { portalCancelMinMinutes: CANCEL_WINDOW_MIN } });
      }
    }
    // PENDING (reserva del turnero sin confirmar).
    {
      const f = await plainBooking({ status: "PENDING" });
      await expectBlocked(f, cancelInput(f, { mode: "cancel", refundCents: 0 }), "stale");
    }
    // El horario cambió (lo que vio el paciente es viejo).
    {
      const f = await paidDeposit();
      const other = new Date(f.scheduledFor.getTime() + HOUR);
      await expectBlocked(f, cancelInput(f, { mode: "refund", refundCents: DEPOSIT }, { expectedScheduledFor: other.toISOString() }), "stale");
    }
    // El monto que vio no es el que se reintegraría (R5).
    {
      const f = await paidDeposit();
      await expectBlocked(f, cancelInput(f, { mode: "refund", refundCents: DEPOSIT - 1 }), "stale");
    }
    // Turno de plan (decisión 7): no se cancela, se avisa.
    {
      const patientId = await addPatient(db, T, { firstName: "Dora", lastName: "Paz" });
      const plan = await createPlan(db, T, { patientId, sessions: 1 });
      const scheduledFor = nextSlot();
      const bookingId = await addPlanBooking(db, T, { patientId, programId: plan.programId, sessionId: plan.sessionIds[0], scheduledFor, copagoCents: COPAGO });
      const f = { bookingId, patientId, scheduledFor };
      await expectBlocked(f, cancelInput(f, { mode: "cancel", refundCents: 0 }), "stale");
    }
    // Cookie de otro turno / de otro consultorio / sin cookie / paciente que no es el del turno.
    {
      const f = await paidDeposit();
      const g = await plainBooking();
      await expectBlocked(f, cancelInput(f, { mode: "refund", refundCents: DEPOSIT }, { principal: { kind: "guest", manageCookie: guestCookie(g) } }), "notAllowed");
      await expectBlocked(
        f,
        cancelInput(f, { mode: "refund", refundCents: DEPOSIT }, { principal: { kind: "guest", manageCookie: guestCookie(f, "otro-tenant") } }),
        "notAllowed"
      );
      await expectBlocked(f, cancelInput(f, { mode: "refund", refundCents: DEPOSIT }, { principal: { kind: "guest", manageCookie: null } }), "notAllowed");
      // Firmada para este turno pero con el paciente de otro (no debería existir: igual el turno se busca por los dos).
      const forged = makeBookingManageCookie({ bookingId: f.bookingId, patientId: g.patientId, tenantId: T.tenantId, scheduledFor: f.scheduledFor })!;
      await expectBlocked(f, cancelInput(f, { mode: "refund", refundCents: DEPOSIT }, { principal: { kind: "guest", manageCookie: forged.value } }), "notAllowed");
    }
  });

  it("[PP-CXL2] reprogramado fuera del plazo de cancelar (A1) → no reintegra: `rescheduledLate` y nada escrito", async () => {
    const f = await paidDeposit();
    // RSC lo movió cuando al horario viejo le faltaban 20 h (plazo de cancelar: 24 h).
    await db.auditEvent.create({
      data: {
        tenantId: T.tenantId,
        action: PORTAL_RESCHEDULE_AUDIT,
        entity: "Booking",
        entityId: f.bookingId,
        payload: { fromScheduledFor: new Date(Date.now() + 20 * HOUR).toISOString(), toScheduledFor: f.scheduledFor.toISOString() },
      },
    });
    await expectBlocked(f, cancelInput(f, { mode: "refund", refundCents: DEPOSIT }), "rescheduledLate");
    expect(refundsFor(f.paymentId)).toHaveLength(0);
  });

  it("[PP-CXL3] «Llegó» (attendingAt) → no se autogestiona aunque el horario no haya llegado", async () => {
    const f = await paidDeposit();
    await db.booking.update({ where: { id: f.bookingId }, data: { arrivedAt: new Date(), attendingAt: new Date() } });
    await expectBlocked(f, cancelInput(f, { mode: "refund", refundCents: DEPOSIT }), "notAllowed");
  });

  it("[PP-INT-W2-4] H-RSC-1: «Llegó» es `arrivedAt` → con plazo 0 un turno marcado «Llegó» (sin «En atención») no se cancela ni se reintegra", async () => {
    // Plazo 0: el horario «todavía no llegó» siempre. Sin mirar `arrivedAt` (K-SELF solo pasaba `attendingAt`), el
    // paciente sentado en la sala cancelaba con reintegro desde el celular.
    await db.tenant.update({ where: { id: T.tenantId }, data: { portalCancelMinMinutes: 0 } });
    const f = await paidDeposit();
    const who = { tenantId: T.tenantId, patientId: f.patientId, userId: null, via: "guest" as const, cookieScheduledForMs: f.scheduledFor.getTime() };
    const decide = () => runWithRls(T.tenantId, (tx) => readPortalCancelDecision(tx, { tenantId: T.tenantId, bookingId: f.bookingId, who }));
    // Control positivo: sin marca de Recepción el mismo turno se reintegra (si no, el bloqueo de abajo no probaría nada).
    expect(await decide()).toMatchObject({ mode: "refund", refundCents: DEPOSIT });
    await db.booking.update({ where: { id: f.bookingId }, data: { arrivedAt: new Date() } });
    expect(await decide()).toMatchObject({ mode: null });
    await expectBlocked(f, cancelInput(f, { mode: "refund", refundCents: DEPOSIT }), "notAllowed");
    expect(refundsFor(f.paymentId)).toHaveLength(0);
  });

  // ── Camino feliz ──────────────────────────────────────────────────────────────────────────────────────────────────

  it("[PP-CXL4] en plazo con seña PAID: cancela, reintegra la seña entera con `kinesoft-refund-<id>`, anula los links, audit, campana y mail", async () => {
    const f = await paidDeposit();
    // Un link vivo por lo que falta: un turno cancelado no se paga.
    const rest = await makeLink({ patientId: f.patientId, bookingId: f.bookingId, kind: "FULL", amountCents: COPAGO - DEPOSIT });
    const r = await cancelPortalBooking(cancelInput(f, { mode: "refund", refundCents: DEPOSIT }));
    expect(r).toMatchObject({ ok: true, replay: false, refund: { cents: DEPOSIT } });
    if (!r.ok) throw new Error("no canceló");
    expect(["requested", "done"]).toContain(r.refund!.status);

    const b = await db.booking.findUniqueOrThrow({ where: { id: f.bookingId }, select: { status: true } });
    expect(b.status).toBe("CANCELLED");
    const c = await db.onlineCharge.findUniqueOrThrow({ where: { id: f.chargeId }, select: { status: true, rawPayload: true } });
    expect(c.status).toBe("REFUNDED");
    expect((c.rawPayload as { refund?: { via?: string } }).refund?.via).toBe("portal");
    expect(portalRefundPatientStatus(c)).toBe("done");
    const posts = refundsFor(f.paymentId);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ amountCents: DEPOSIT, idempotencyKey: refundKey(f.chargeId) });
    const live = await db.onlineCharge.findUniqueOrThrow({ where: { id: rest.chargeId }, select: { status: true, cancelReason: true } });
    expect(live).toEqual({ status: "CANCELLED", cancelReason: "booking_cancelled" });

    expect(await portalAudits(f.bookingId)).toBe(1);
    const bell = await db.notification.count({ where: { tenantId: T.tenantId, kind: "BOOKING_CANCELLED", link: { startsWith: "/agenda?date=" } } });
    expect(bell).toBeGreaterThan(0);
    await waitFor(
      "el mail al paciente",
      () => db.emailLog.count({ where: { tenantId: T.tenantId, kind: "booking_cancelled_patient", entityId: f.bookingId } }),
      (n) => n === 1
    );

    // FULL pagado por Mercado Pago (la excepción de «copago cobrado»): se reintegra entero y el copago queda REFUNDED.
    const g = await paidDeposit({ kind: "FULL" });
    expect(await db.booking.findUniqueOrThrow({ where: { id: g.bookingId }, select: { paymentStatus: true } })).toEqual({ paymentStatus: "PAID" });
    const rg = await cancelPortalBooking(cancelInput(g, { mode: "refund", refundCents: COPAGO }));
    expect(rg).toMatchObject({ ok: true, replay: false, refund: { cents: COPAGO } });
    expect(refundsFor(g.paymentId)).toHaveLength(1);
    expect(await db.booking.findUniqueOrThrow({ where: { id: g.bookingId }, select: { status: true, paymentStatus: true } })).toEqual({
      status: "CANCELLED",
      paymentStatus: "REFUNDED",
    });
  });

  it("[PP-CXL5] sin plata: cancela sin tocar Mercado Pago; con sesión del portal autoriza por (tenantId, userId)", async () => {
    const f = await plainBooking();
    const userId = randomUUID();
    extraUsers.push(userId);
    await db.userProfile.create({ data: { id: userId, email: `${userId}@test.local` } });
    await db.patient.update({ where: { id: f.patientId }, data: { userId } });
    // Otra cuenta (no vinculada a esta ficha) no puede.
    const intruder = randomUUID();
    extraUsers.push(intruder);
    await db.userProfile.create({ data: { id: intruder, email: `${intruder}@test.local` } });
    await expectBlocked(
      f,
      cancelInput(f, { mode: "cancel", refundCents: 0 }, { principal: { kind: "ref", ref: portalRef(f.patientId, intruder) } }),
      "notAllowed"
    );
    const before = fakeMpRefunds().length;
    const r = await cancelPortalBooking(
      cancelInput(f, { mode: "cancel", refundCents: 0 }, { principal: { kind: "ref", ref: portalRef(f.patientId, userId) } })
    );
    expect(r).toEqual({ ok: true, replay: false, refund: null });
    expect((await db.booking.findUniqueOrThrow({ where: { id: f.bookingId }, select: { status: true } })).status).toBe("CANCELLED");
    expect(fakeMpRefunds().length).toBe(before);
    const a = await db.auditEvent.findFirstOrThrow({ where: { tenantId: T.tenantId, entityId: f.bookingId, action: PORTAL_CANCEL_AUDIT } });
    expect(a.actorId).toBe(userId);
  });

  it("[PP-CXL6] 3 replays (en serie y a la vez) = 1 cancelación, 1 POST, mismo resultado sin escribir", async () => {
    // En serie, con la misma hoja.
    {
      const f = await paidDeposit();
      const input = cancelInput(f, { mode: "refund", refundCents: DEPOSIT });
      const r1 = await cancelPortalBooking(input);
      expect(r1).toMatchObject({ ok: true, replay: false });
      const after = await snapshot(f.bookingId);
      const r2 = await cancelPortalBooking(input);
      const r3 = await cancelPortalBooking({ ...input, idempotencyKey: randomUUID() });
      for (const r of [r2, r3]) expect(r).toMatchObject({ ok: true, replay: true, refund: { cents: DEPOSIT } });
      expect(await snapshot(f.bookingId)).toEqual(after);
      expect(refundsFor(f.paymentId)).toHaveLength(1);
      expect(await portalAudits(f.bookingId)).toBe(1);
    }
    // A la vez (tres pestañas): el lock del turno las serializa.
    {
      const f = await paidDeposit();
      const input = cancelInput(f, { mode: "refund", refundCents: DEPOSIT });
      const rs: PortalCancelResult[] = await Promise.all([cancelPortalBooking(input), cancelPortalBooking(input), cancelPortalBooking(input)]);
      expect(rs.every((r) => r.ok)).toBe(true);
      expect(rs.filter((r) => r.ok && !r.replay)).toHaveLength(1);
      expect(refundsFor(f.paymentId)).toHaveLength(1);
      expect(await portalAudits(f.bookingId)).toBe(1);
    }
  });

  it("[PP-CXL7] decisión 37: lo imputado A este turno se reintegra; lo imputado DESDE él a otro no se toca", async () => {
    // A: pago de un turno cancelado imputado a B (seña). Cancelar B reintegra ese pago.
    const patientId = await addPatient(db, T, { firstName: "Carla", lastName: "Ruiz" });
    const a = await makeBooking(patientId);
    const b = await makeBooking(patientId);
    const linkA = await makeLink({ patientId, bookingId: a.id, kind: "DEPOSIT", amountCents: DEPOSIT });
    const payA = await payFake(linkA.prefId, "approved");
    await db.booking.update({ where: { id: a.id }, data: { status: "CANCELLED" } });
    const bNow = await db.booking.findUniqueOrThrow({ where: { id: b.id }, select: { updatedAt: true } });
    const imp = await runWithRls(T.tenantId, (tx) =>
      imputeChargeInTx(tx, { tenantId: T.tenantId, chargeId: linkA.chargeId, targetBookingId: b.id, expectedTargetUpdatedAt: bNow.updatedAt, actorUserId: T.userId, now: new Date() })
    );
    expect(imp).toMatchObject({ kind: "ok" });
    const fb = { bookingId: b.id, patientId, scheduledFor: b.scheduledFor };
    const r = await cancelPortalBooking(cancelInput(fb, { mode: "refund", refundCents: DEPOSIT }));
    expect(r).toMatchObject({ ok: true, replay: false, refund: { cents: DEPOSIT } });
    expect(refundsFor(payA.paymentId)).toHaveLength(1);
    expect((await db.onlineCharge.findUniqueOrThrow({ where: { id: linkA.chargeId }, select: { status: true } })).status).toBe("REFUNDED");

    // B2: su seña se imputó a C cuando estaba cancelado; el staff lo reactivó. Cancelarlo no toca esa seña.
    const b2 = await makeBooking(patientId);
    const c = await makeBooking(patientId);
    const linkB2 = await makeLink({ patientId, bookingId: b2.id, kind: "DEPOSIT", amountCents: DEPOSIT });
    const payB2 = await payFake(linkB2.prefId, "approved");
    await db.booking.update({ where: { id: b2.id }, data: { status: "CANCELLED" } });
    const cNow = await db.booking.findUniqueOrThrow({ where: { id: c.id }, select: { updatedAt: true } });
    const imp2 = await runWithRls(T.tenantId, (tx) =>
      imputeChargeInTx(tx, { tenantId: T.tenantId, chargeId: linkB2.chargeId, targetBookingId: c.id, expectedTargetUpdatedAt: cNow.updatedAt, actorUserId: T.userId, now: new Date() })
    );
    expect(imp2).toMatchObject({ kind: "ok" });
    await db.booking.update({ where: { id: b2.id }, data: { status: "CONFIRMED" } });
    const cBefore = await db.booking.findUniqueOrThrow({ where: { id: c.id }, select: { status: true, onlineDepositCents: true, updatedAt: true } });
    const fb2 = { bookingId: b2.id, patientId, scheduledFor: b2.scheduledFor };
    const r2 = await cancelPortalBooking(cancelInput(fb2, { mode: "cancel", refundCents: 0 }));
    expect(r2).toEqual({ ok: true, replay: false, refund: null });
    expect(refundsFor(payB2.paymentId)).toHaveLength(0);
    expect(await db.onlineCharge.findUniqueOrThrow({ where: { id: linkB2.chargeId }, select: { status: true, imputedBookingId: true } })).toEqual({
      status: "PAID",
      imputedBookingId: c.id,
    });
    expect(await db.booking.findUniqueOrThrow({ where: { id: c.id }, select: { status: true, onlineDepositCents: true, updatedAt: true } })).toEqual(cBefore);
  });

  // ── «Avisar que no puedo ir» (C-PP-M4) ───────────────────────────────────────────────────────────────────────────

  it("[PP-CXL8] turno de plan fuera de plazo: «Avisar» marca el turno como WhatsApp (sin mover updatedAt), suena la campana una vez, no cancela ni reintegra", async () => {
    // BC3 C-AUS4 (E14): «Avisar que no puedo ir» queda SOLO para los turnos de plan. Un suelto tarde (con seña: `forfeit`)
    // ya no se avisa por acá → `stale`, nada escrito.
    {
      const s = await paidDeposit({ scheduledFor: new Date(Date.now() + 3 * HOUR) });
      const sb = await snapshot(s.bookingId);
      expect(
        await notifyPortalCannotAttend({ principal: { kind: "guest", manageCookie: guestCookie(s) }, bookingId: s.bookingId, expectedScheduledFor: s.scheduledFor })
      ).toEqual({ ok: false, error: "stale" });
      expect(await snapshot(s.bookingId)).toEqual(sb);
    }
    const patientId = await addPatient(db, T, { firstName: "Dora", lastName: "Paz" });
    const plan = await createPlan(db, T, { patientId, sessions: 1 });
    const scheduledFor = new Date(Date.now() + 3 * HOUR);
    const bookingId = await addPlanBooking(db, T, { patientId, programId: plan.programId, sessionId: plan.sessionIds[0], scheduledFor, copagoCents: COPAGO });
    const f = { bookingId, patientId, scheduledFor };
    const before = await snapshot(f.bookingId);
    const input = { principal: { kind: "guest" as const, manageCookie: guestCookie(f) }, bookingId: f.bookingId, expectedScheduledFor: f.scheduledFor };
    const r = await notifyPortalCannotAttend(input);
    expect(r).toMatchObject({ ok: true, replay: false });
    const b = await db.booking.findUniqueOrThrow({
      where: { id: f.bookingId },
      select: { status: true, updatedAt: true, patientCancelRequestedAt: true, patientReplyFor: true },
    });
    expect(b.status).toBe("CONFIRMED");
    expect(b.updatedAt).toEqual(before.booking.updatedAt);
    expect(b.patientCancelRequestedAt).not.toBeNull();
    expect(b.patientReplyFor?.getTime()).toBe(f.scheduledFor.getTime());
    const after = await snapshot(f.bookingId);
    expect(after.charges).toEqual(before.charges);
    expect(after.refunds).toBe(before.refunds);
    const bells = () => db.notification.count({ where: { tenantId: T.tenantId, kind: "BOOKING_PATIENT_REPLY" } });
    const n = await bells();
    expect(n).toBeGreaterThan(0);
    // Avisar otra vez el mismo horario: replay, ni otra campana ni otra escritura.
    expect(await notifyPortalCannotAttend(input)).toMatchObject({ ok: true, replay: true });
    expect(await bells()).toBe(n);
    // Con la hoja de «Avisar» pero en plazo (la variante cambió) → stale, nada escrito.
    const g = await paidDeposit();
    const gb = await snapshot(g.bookingId);
    expect(
      await notifyPortalCannotAttend({ principal: { kind: "guest", manageCookie: guestCookie(g) }, bookingId: g.bookingId, expectedScheduledFor: g.scheduledFor })
    ).toEqual({ ok: false, error: "stale" });
    expect(await snapshot(g.bookingId)).toEqual(gb);
  });

  // ── Cron ────────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[PP-CXL9] cron: reintenta el reintegro del paciente (failed reintentable, requested > 15 min), no toca los del staff y agota a los 7 días con un aviso", async () => {
    const cron = (now = new Date()) => runMpConnectMaintenance(now, 15_000, { tenantIds: [T.tenantId] });

    // (a) El POST falló por la red: queda `failed` reintentable; el paciente sigue viendo «pedido».
    const f = await paidDeposit();
    fakeMpFailNext("refund", 500);
    const r = await cancelPortalBooking(cancelInput(f, { mode: "refund", refundCents: DEPOSIT }));
    expect(r).toMatchObject({ ok: true, refund: { status: "requested", cents: DEPOSIT } });
    let c = await db.onlineCharge.findUniqueOrThrow({ where: { id: f.chargeId }, select: { status: true, rawPayload: true } });
    expect(c.status).toBe("PAID");
    expect(portalRefundPatientStatus(c)).toBe("requested");
    await cron();
    c = await db.onlineCharge.findUniqueOrThrow({ where: { id: f.chargeId }, select: { status: true, rawPayload: true } });
    expect(c.status).toBe("REFUNDED");
    expect(refundsFor(f.paymentId)).toHaveLength(1);

    // (b) `requested` hace 5 min: espera; hace 20 min: lo vuelve a pedir con la MISMA clave.
    const g = await paidDeposit();
    const setRefund = async (chargeId: string, refund: Record<string, unknown>) => {
      const row = await db.onlineCharge.findUniqueOrThrow({ where: { id: chargeId }, select: { rawPayload: true } });
      await db.onlineCharge.update({
        where: { id: chargeId },
        data: { rawPayload: { ...((row.rawPayload as Record<string, unknown>) ?? {}), refund } as Prisma.InputJsonValue },
      });
    };
    await setRefund(g.chargeId, { state: "requested", key: refundKey(g.chargeId), requestedAt: new Date(Date.now() - 5 * MIN).toISOString(), byUserId: null, via: "portal", effectiveBookingId: g.bookingId });
    await cron();
    expect(refundsFor(g.paymentId)).toHaveLength(0);
    await setRefund(g.chargeId, { state: "requested", key: refundKey(g.chargeId), requestedAt: new Date(Date.now() - 20 * MIN).toISOString(), byUserId: null, via: "portal", effectiveBookingId: g.bookingId });
    await cron();
    expect(refundsFor(g.paymentId)).toHaveLength(1);
    expect(refundsFor(g.paymentId)[0].idempotencyKey).toBe(refundKey(g.chargeId));
    expect((await db.onlineCharge.findUniqueOrThrow({ where: { id: g.chargeId }, select: { status: true } })).status).toBe("REFUNDED");

    // (c) Del staff (sin `via`): el cron no lo toca.
    const h = await paidDeposit();
    await setRefund(h.chargeId, { state: "failed", key: refundKey(h.chargeId), requestedAt: new Date(Date.now() - HOUR).toISOString(), byUserId: T.userId, error: "network" });
    await cron();
    expect(refundsFor(h.paymentId)).toHaveLength(0);

    // (d) Agotado (pedido hace 8 días): sin POST, aviso «Reintegro sin hacer» al dueño de la cuenta UNA vez, el
    //     paciente ve «lo devuelve el consultorio» y Cobros «Reintegro sin hacer» (failed).
    const k = await paidDeposit();
    await setRefund(k.chargeId, { state: "requested", key: refundKey(k.chargeId), requestedAt: new Date(Date.now() - 8 * DAY).toISOString(), byUserId: null, via: "portal", effectiveBookingId: k.bookingId });
    await cron();
    await cron();
    expect(refundsFor(k.paymentId)).toHaveLength(0);
    const kc = await db.onlineCharge.findUniqueOrThrow({ where: { id: k.chargeId }, select: { status: true, rawPayload: true } });
    expect(kc.status).toBe("PAID");
    expect((kc.rawPayload as { refund: { state: string } }).refund.state).toBe("failed");
    expect(portalRefundPatientStatus(kc)).toBe("pending");
    const exhaustedNotices = await db.notification.findMany({
      where: { tenantId: T.tenantId, title: { startsWith: "Reintegro sin hacer" } },
      select: { userId: true },
    });
    expect(exhaustedNotices.map((n) => n.userId)).toEqual([T.userId]);
    expect(await db.auditEvent.count({ where: { tenantId: T.tenantId, action: PATIENT_REFUND_EXHAUSTED_AUDIT, entityId: k.chargeId } })).toBe(1);

    // (e) Rechazado por MP de una forma que reintentar no arregla: agotado enseguida.
    const m = await paidDeposit();
    await setRefund(m.chargeId, { state: "failed", key: refundKey(m.chargeId), requestedAt: new Date(Date.now() - HOUR).toISOString(), byUserId: null, via: "portal", effectiveBookingId: m.bookingId, error: "rejected" });
    await cron();
    expect(refundsFor(m.paymentId)).toHaveLength(0);
    expect(
      portalRefundPatientStatus(await db.onlineCharge.findUniqueOrThrow({ where: { id: m.chargeId }, select: { status: true, rawPayload: true } }))
    ).toBe("pending");
  });

  // A1 (ALTO, revisor de W2): el cron re-posteaba el reintegro de una seña que el staff ya había imputado a OTRO turno
  // (ese turno quedaba pagado con plata que volvía al paciente). (b) el reintegro del portal sin agotar bloquea la
  // imputación; (a) si igual se imputó (dato forzado, o anterior a (b)), el cron lo agota sin POST.
  it("[PP-CXL13] [PP-W2F12] cancelar con el POST fallido → imputar bloqueado → imputación forzada → cron: cero POST", async () => {
    const cron = (now = new Date()) => runMpConnectMaintenance(now, 15_000, { tenantIds: [T.tenantId] });
    const f = await paidDeposit();
    fakeMpFailNext("refund", 500);
    expect(await cancelPortalBooking(cancelInput(f, { mode: "refund", refundCents: DEPOSIT }))).toMatchObject({
      ok: true,
      refund: { status: "requested", cents: DEPOSIT },
    });
    const posts = refundsFor(f.paymentId).length;
    let c = await db.onlineCharge.findUniqueOrThrow({ where: { id: f.chargeId }, select: { status: true, rawPayload: true } });
    expect(c.status).toBe("PAID");
    expect((c.rawPayload as { refund: Record<string, unknown> }).refund).toMatchObject({ state: "failed", via: "portal", effectiveBookingId: f.bookingId });

    // (b) El staff intenta imputar la seña a otro turno del mismo paciente: bloqueado (`refund-pending`), nada escrito.
    const target = await makeBooking(f.patientId);
    const imp = await runWithRls(T.tenantId, (tx) =>
      imputeChargeInTx(tx, { tenantId: T.tenantId, chargeId: f.chargeId, targetBookingId: target.id, expectedTargetUpdatedAt: target.updatedAt, actorUserId: T.userId, now: new Date() })
    );
    expect(imp).toEqual({ kind: "blocked", reason: "refund-pending" });
    expect(await db.onlineCharge.findUniqueOrThrow({ where: { id: f.chargeId }, select: { imputedBookingId: true } })).toEqual({ imputedBookingId: null });

    // (a) Imputación forzada por fuera de la regla (como un dato anterior a (b)): el cron NO re-postea.
    await db.onlineCharge.update({
      where: { id: f.chargeId },
      data: { imputedBookingId: target.id, imputedKind: "DEPOSIT", imputedAt: new Date(), imputedByUserId: T.userId },
    });
    const bellsBefore = await db.notification.count({ where: { tenantId: T.tenantId, title: { startsWith: "Reintegro sin hacer" } } });
    await cron();
    await cron();
    expect(refundsFor(f.paymentId)).toHaveLength(posts);
    c = await db.onlineCharge.findUniqueOrThrow({ where: { id: f.chargeId }, select: { status: true, rawPayload: true } });
    expect(c.status).toBe("PAID");
    const refund = (c.rawPayload as { refund: Record<string, unknown> }).refund;
    expect(refund).toMatchObject({ state: "superseded", exhaustedReason: "imputed" });
    expect(typeof refund.exhaustedAt).toBe("string");
    // Ya no cuenta como reintegro abierto: ni para el paciente, ni para la imputación, ni como «Reintegro sin hacer».
    expect(portalRefundPatientStatus(c)).toBeNull();
    expect(chargeFlagsOf(c.rawPayload)).toMatchObject({ refundState: null, portalRefundOpen: false });
    expect(await db.notification.count({ where: { tenantId: T.tenantId, title: { startsWith: "Reintegro sin hacer" } } })).toBe(bellsBefore);
    const audits = await db.auditEvent.findMany({ where: { tenantId: T.tenantId, action: PATIENT_REFUND_EXHAUSTED_AUDIT, entityId: f.chargeId } });
    expect(audits).toHaveLength(1);
    expect(audits[0].payload).toMatchObject({ via: "portal", reason: "imputed" });
    // El turno destino sigue con la seña imputada.
    expect((await db.booking.findUniqueOrThrow({ where: { id: target.id }, select: { onlineDepositCents: true } })).onlineDepositCents).toBe(DEPOSIT);
  });

  // PP-ZF3 (ZA-5): después de que el cron cerró el pedido como `superseded` (la seña ahora paga otro turno), repetir la
  // cancelación respondía «Ya pedimos el reintegro» (`[null]` → `requested`) mientras el detalle del turno no mostraba
  // ningún reintegro: le prometía al paciente una devolución que no va a llegar.
  it("[PP-ZF3-5] ZA-5: replay de la cancelación después de un `superseded` → sin reintegro, igual que el detalle", async () => {
    const cron = (now = new Date()) => runMpConnectMaintenance(now, 15_000, { tenantIds: [T.tenantId] });
    const f = await paidDeposit();
    fakeMpFailNext("refund", 500);
    const input = cancelInput(f, { mode: "refund", refundCents: DEPOSIT });
    expect(await cancelPortalBooking(input)).toMatchObject({ ok: true, replay: false, refund: { status: "requested", cents: DEPOSIT } });
    const target = await makeBooking(f.patientId);
    await db.onlineCharge.update({
      where: { id: f.chargeId },
      data: { imputedBookingId: target.id, imputedKind: "DEPOSIT", imputedAt: new Date(), imputedByUserId: T.userId },
    });
    await cron();
    const c = await db.onlineCharge.findUniqueOrThrow({ where: { id: f.chargeId }, select: { status: true, rawPayload: true } });
    expect((c.rawPayload as { refund: { state: string } }).refund.state).toBe("superseded");

    const replay = await cancelPortalBooking({ ...input, idempotencyKey: randomUUID() });
    expect(replay).toEqual({ ok: true, replay: true, refund: null });
    // Lo mismo que muestra el detalle del turno cancelado (`refundOf`): ningún reintegro.
    const detail = await getGuestBookingDetail(f.bookingId, guestCookie(f));
    expect(detail?.booking.status).toBe("CANCELLED");
    expect(detail?.booking.refund ?? null).toBeNull();
  });

  // PP-ZF3 (ZA-4): el barrido tomaba los 50 más viejos por `updatedAt` y salteaba SIN escribir los de una cuenta no
  // ACTIVE (y los `requested` de menos de 15 min): 50 trabados de una cuenta desconectada dejaban a las demás cuentas
  // sin reintentar hasta que esos 50 cumplían 7 días.
  it(
    "[PP-ZF3-4] ZA-4: 55 reintegros trabados de una cuenta a reconectar no frenan el de otra cuenta; los vencidos se agotan igual",
    async () => {
      // El bueno: cuenta ACTIVE de T, POST fallido por red hace 20 min (`requested`).
      const f = await paidDeposit();
      fakeMpFailNext("refund", 500);
      expect(await cancelPortalBooking(cancelInput(f, { mode: "refund", refundCents: DEPOSIT }))).toMatchObject({ ok: true });
      const prior = await db.onlineCharge.findUniqueOrThrow({ where: { id: f.chargeId }, select: { rawPayload: true } });
      const priorRefund = (prior.rawPayload as { refund: Record<string, unknown> }).refund;
      await db.onlineCharge.update({
        where: { id: f.chargeId },
        data: {
          rawPayload: {
            ...(prior.rawPayload as Record<string, unknown>),
            refund: { ...priorRefund, state: "requested", error: null, requestedAt: new Date(Date.now() - 20 * MIN).toISOString() },
          } as Prisma.InputJsonValue,
        },
      });
      const postsBefore = refundsFor(f.paymentId).length;

      // Los trabados: otro consultorio con la cuenta a reconectar, 55 pedidos del portal de hace 1 h (más viejos por
      // `updatedAt` que el bueno) y 1 de hace 8 días (vencido: se agota aunque la cuenta no sirva).
      const T2 = await createEphemeralTenant(db);
      try {
        // ACTIVE para poder cobrar (guard de M18); al final pasa a «reconectar», como cuando MP revoca el token.
        const acc2 = await connectFakeAccount(db, T2, {});
        const p2 = await addPatient(db, T2, { firstName: "Caro", lastName: "Díaz" });
        // Nacen ACTIVE (guard de M18: nada de recibo ni reintegro en el INSERT) y pasan a PAID con su pedido del portal,
        // como los deja el webhook + `beginChargeRefundInTx`.
        const born = await db.onlineCharge.createManyAndReturn({
          data: Array.from({ length: 56 }, () => ({
            tenantId: T2.tenantId,
            origin: "LINK" as const,
            kind: "FREE" as const,
            mpAccountId: acc2.accountId,
            practitionerId: T2.practitionerId,
            patientId: p2,
            amountCents: 1000,
            concept: "Seña del turno",
            publicToken: randomBytes(16).toString("base64url"),
            createdByUserId: T2.userId,
            expiresAt: new Date(Date.now() + DAY),
            idempotencyKey: `zf3-blk-${randomUUID()}`,
          })),
          select: { id: true },
        });
        const pay = (id: string, i: number, requestedAt: Date) =>
          db.onlineCharge.update({
            where: { id },
            data: {
              status: "PAID",
              mpPaymentId: String(9_000_000_000 + i),
              paidAmountCents: 1000,
              approvedAt: new Date(),
              settledAt: new Date(),
              mpStatus: "approved",
              rawPayload: {
                refund: { state: "requested", key: refundKey(id), requestedAt: requestedAt.toISOString(), byUserId: null, via: "portal", effectiveBookingId: null },
              },
            },
          });
        const expired = born[55]!;
        for (const [i, b] of born.slice(0, 55).entries()) await pay(b.id, i, new Date(Date.now() - HOUR));
        await pay(expired.id, 99, new Date(Date.now() - 8 * DAY));
        await db.mpAccount.update({ where: { id: acc2.accountId }, data: { status: "REAUTH_REQUIRED", reauthRequiredAt: new Date() } });
        await db.$executeRaw`UPDATE "OnlineCharge" SET "updatedAt" = now() - interval '1 day' WHERE "tenantId" = ${T2.tenantId}`;
        const blockedBefore = await db.onlineCharge.findMany({
          where: { tenantId: T2.tenantId, id: { not: expired.id } },
          select: { id: true, rawPayload: true, updatedAt: true },
          orderBy: { id: "asc" },
        });

        const out = await retryPendingPatientRefunds(new Date(), 15_000, { tenantIds: [T2.tenantId, T.tenantId] });

        // El de la cuenta ACTIVE se reintentó con la MISMA clave y quedó REFUNDED.
        expect(refundsFor(f.paymentId)).toHaveLength(postsBefore + 1);
        expect(refundsFor(f.paymentId).at(-1)!.idempotencyKey).toBe(refundKey(f.chargeId));
        expect((await db.onlineCharge.findUniqueOrThrow({ where: { id: f.chargeId }, select: { status: true } })).status).toBe("REFUNDED");
        // El vencido de la cuenta a reconectar se agotó (aviso «Reintegro sin hacer»), sin POST.
        const e = await db.onlineCharge.findUniqueOrThrow({ where: { id: expired.id }, select: { status: true, rawPayload: true } });
        expect(e.status).toBe("PAID");
        expect(portalRefundPatientStatus(e)).toBe("pending");
        expect(out).toMatchObject({ retried: 1, exhausted: 1 });
        // Los 55 en plazo de la cuenta a reconectar: intactos (esperan a que se reconecte, dentro de los 7 días).
        expect(
          await db.onlineCharge.findMany({
            where: { tenantId: T2.tenantId, id: { not: expired.id } },
            select: { id: true, rawPayload: true, updatedAt: true },
            orderBy: { id: "asc" },
          })
        ).toEqual(blockedBefore);
      } finally {
        await T2.cleanup();
      }
    },
    RACE_TIMEOUT
  );

  // ── Carreras ────────────────────────────────────────────────────────────────────────────────────────────────────

  it(
    "[PP-CXL10] portal ∥ «Reintegrar» del staff: un solo reintegro (y el turno cancelado solo si ganó el portal)",
    async () => {
      const seen = new Set<string>();
      for (let i = 0; i < 4; i++) {
        const f = await paidDeposit();
        asUser(T.userId);
        const gate = await rowGate(f.bookingId);
        const r = await raceAtGate(
          gate,
          () => cancelPortalBooking(cancelInput(f, { mode: "refund", refundCents: DEPOSIT })),
          () => refundOnlineCharge({ chargeId: f.chargeId }),
          i % 2 === 0
        );
        asAnonymous();
        const portal = valueOf(r.a, "cancelPortalBooking");
        const staff = valueOf(r.b, "refundOnlineCharge");
        const b = await db.booking.findUniqueOrThrow({ where: { id: f.bookingId }, select: { status: true } });
        if (portal.ok) {
          expect(staff.ok).toBe(false);
          expect(b.status).toBe("CANCELLED");
          seen.add("portal-first");
        } else {
          expect(portal).toEqual({ ok: false, error: "stale" });
          expect(staff.ok).toBe(true);
          expect(b.status).toBe("CONFIRMED");
          expect(await portalAudits(f.bookingId)).toBe(0);
          seen.add("staff-first");
        }
        await waitFor("el reintegro", () => db.onlineCharge.findUniqueOrThrow({ where: { id: f.chargeId }, select: { status: true } }), (c) => c.status === "REFUNDED");
        expect(refundsFor(f.paymentId)).toHaveLength(1);
      }
      expect([...seen].sort()).toEqual(["portal-first", "staff-first"]);
    },
    RACE_TIMEOUT
  );

  it(
    "[PP-CXL11] cancelar ∥ webhook (pago de la seña y reintegro desde el panel), 10 rondas: nunca un reintegro doble ni un monto distinto del que vio el paciente",
    async () => {
      const seen = new Set<string>();
      for (let i = 0; i < ROUNDS; i++) {
        const variant = i % 4;
        const cancelFirst = variant % 2 === 0;
        if (variant < 2) {
          // La seña se paga en MP mientras el paciente cancela (vio «sin seña»).
          const f = await plainBooking();
          const link = await makeLink({ patientId: f.patientId, bookingId: f.bookingId, kind: "DEPOSIT", amountCents: DEPOSIT });
          // Pago silencioso: el webhook lo larga el test detrás del portón.
          routeImpl = async () => new Response(JSON.stringify({ result: "applied" }), { status: 200 });
          let paymentId: string;
          try {
            paymentId = (await payFake(link.prefId, "approved")).paymentId;
          } finally {
            routeImpl = POST;
          }
          const gate = await rowGate(f.bookingId);
          const r = await raceAtGate(gate, () => cancelPortalBooking(cancelInput(f, { mode: "cancel", refundCents: 0 })), () => hook(paymentId), cancelFirst);
          const portal = valueOf(r.a, "cancelPortalBooking");
          expect(valueOf(r.b, "webhook").status).toBe(200);
          const b = await db.booking.findUniqueOrThrow({ where: { id: f.bookingId }, select: { status: true } });
          const c = await db.onlineCharge.findUniqueOrThrow({ where: { id: link.chargeId }, select: { status: true } });
          // Un pago aprobado siempre se registra (PAID); nunca se reintegra solo.
          expect(c.status).toBe("PAID");
          expect(refundsFor(paymentId)).toHaveLength(0);
          if (portal.ok) {
            expect(b.status).toBe("CANCELLED");
            seen.add("pay:cancel-first");
          } else {
            expect(portal).toEqual({ ok: false, error: "stale" });
            expect(b.status).toBe("CONFIRMED");
            seen.add("pay:webhook-first");
          }
        } else {
          // El consultorio reintegró desde el panel de MP; el webhook llega mientras el paciente cancela con reintegro.
          const f = await paidDeposit();
          const p = fakeMpGetPayment(f.paymentId)!;
          p.status = "refunded";
          p.refundedCents = DEPOSIT;
          const gate = await rowGate(f.bookingId);
          const r = await raceAtGate(
            gate,
            () => cancelPortalBooking(cancelInput(f, { mode: "refund", refundCents: DEPOSIT })),
            () => hook(f.paymentId),
            cancelFirst
          );
          const portal = valueOf(r.a, "cancelPortalBooking");
          expect(valueOf(r.b, "webhook").status).toBe(200);
          const b = await db.booking.findUniqueOrThrow({ where: { id: f.bookingId }, select: { status: true } });
          const c = await waitFor(
            "el cobro reintegrado",
            () => db.onlineCharge.findUniqueOrThrow({ where: { id: f.chargeId }, select: { status: true } }),
            (x) => x.status === "REFUNDED"
          );
          expect(c.status).toBe("REFUNDED");
          // El panel ya lo había hecho: ningún POST efectivo nuevo (la clave da `already_refunded`).
          expect(refundsFor(f.paymentId)).toHaveLength(0);
          if (portal.ok) {
            expect(b.status).toBe("CANCELLED");
            seen.add("refund:cancel-first");
          } else {
            expect(portal).toEqual({ ok: false, error: "stale" });
            expect(b.status).toBe("CONFIRMED");
            seen.add("refund:webhook-first");
          }
        }
      }
      expect([...seen].sort()).toEqual(["pay:cancel-first", "pay:webhook-first", "refund:cancel-first", "refund:webhook-first"]);
    },
    RACE_TIMEOUT
  );

  it(
    "[PP-CXL12] cancelar ∥ cobrar a mano: o cancela el portal (sin copago cobrado antes) o cobra el mostrador y el portal da stale sin escribir",
    async () => {
      const seen = new Set<string>();
      for (let i = 0; i < 4; i++) {
        const f = await plainBooking();
        asUser(T.userId);
        const gate = await rowGate(f.bookingId);
        const r = await raceAtGate(
          gate,
          () => cancelPortalBooking(cancelInput(f, { mode: "cancel", refundCents: 0 })),
          () => setBookingCopagoPaid(f.bookingId, { paid: true, method: "CASH" }),
          i % 2 === 0
        );
        asAnonymous();
        const portal = valueOf(r.a, "cancelPortalBooking");
        valueOf(r.b, "setBookingCopagoPaid");
        const b = await db.booking.findUniqueOrThrow({ where: { id: f.bookingId }, select: { status: true, paymentStatus: true } });
        if (portal.ok) {
          expect(b.status).toBe("CANCELLED");
          expect(await portalAudits(f.bookingId)).toBe(1);
          seen.add("portal-first");
        } else {
          expect(portal).toEqual({ ok: false, error: "stale" });
          expect(b).toEqual({ status: "CONFIRMED", paymentStatus: "PAID" });
          expect(await portalAudits(f.bookingId)).toBe(0);
          seen.add("collect-first");
        }
      }
      expect([...seen].sort()).toEqual(["collect-first", "portal-first"]);
    },
    RACE_TIMEOUT
  );
}, TEST_TIMEOUT);
