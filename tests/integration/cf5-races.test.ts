/**
 * [CF5-RACE] Carreras de plata de CF5 (MON-W3, sesión RACE; diseño `wip-20/cf5-design-mon.md` §4 «orden de locks por
 * acción, enmienda C2 (1e)», §6 RACE1..7 y §7 riesgos 3/5/11).
 *
 * Por qué existe: cada flujo de CF5 se probó solo (IMP, MPW, BLK, EXC, PUB, BK, ACT). Lo que no se ve en esos tests es
 * qué pasa cuando DOS escritores de la misma plata entran a la vez: la imputación y el webhook del reintegro, el
 * reintegro pedido desde la app y el webhook de MP, un bloqueo / candado / día cerrado y la confirmación de una reserva
 * en pasarela, el reintento del paciente (`/pagar`) y el webhook del primer pago, y la imputación contra el cobro a
 * mano. El orden de locks de §4 dice que se serializan; acá se fuerza la carrera de verdad y se afirma el invariante.
 *
 * Cómo se fuerza la carrera (sin `sleep` fijos):
 *   - Un «portón» (`openGate`): una tx del test toma EL lock que los dos escritores necesitan (la fila del turno, o la
 *     clave de cupo `kinesoft:cap:` que toman el webhook de una reserva y los flujos de bloqueo). Se larga el escritor A,
 *     se espera a que quede bloqueado detrás del portón (`pg_blocking_pids` encadenado, o `pg_locks` por la clave exacta
 *     con `countAdvisoryWaiters`), se larga B, se espera a que también quede bloqueado, y se abre el portón. La cola de
 *     Postgres es FIFO: rondas pares A primero, impares B primero. Un escritor que nunca llega al portón hace fallar la
 *     ronda por timeout (un test de carrera que no se bloqueó no probó nada).
 *   - Promesas controladas del MP FALSO: un interceptor de `fetch` delante del fake demora (o vacía, para simular el
 *     atraso de la búsqueda de MP, riesgo 3) la búsqueda y la reapertura de la preferencia, y el webhook que el fake
 *     manda al reintegrar se puede diferir para soltarlo en el momento justo.
 *   - Cada test exige ver los DOS órdenes en sus 10 rondas: si no, no probó la carrera.
 *
 * Símbolos REALES contra Postgres (en los tres roles: `test:integration`, `:owner`, `:service`): la ruta del webhook
 * (`POST` de `app/api/webhooks/mercadopago/route.ts` → `consumeConnectWebhook`), `imputeChargeInTx` dentro de
 * `runWithRls` (como la action), `refundOnlineCharge` (action de ACT), `applyDayLock`/`previewDayLock`/`createTimeBlock`,
 * `upsertException`, `confirmReturnedPayment` (`/ok`), `startPublicPayRetry` (`/pagar`) y `setBookingCopagoPaid`
 * (`toggleBilling`). Se reemplaza solo lo externo: la red de Mercado Pago (fake local), el rate limit y la sesión.
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }),
}));

import { randomBytes, randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { POST } from "@/app/api/webhooks/mercadopago/route";
import { runWithRls } from "@/lib/rls";
import { capacityLockKey } from "@/lib/booking-cap-lock";
import { imputeChargeInTx, type ImputeChargeResult } from "@/lib/online-charge-imputation-internal";
import { refundOnlineCharge } from "@/lib/online-charge-actions";
import { applyDayLock, createTimeBlock, previewDayLock } from "@/lib/time-blocks";
import { upsertException } from "@/lib/practitioner-schedule";
import { confirmReturnedPayment } from "@/lib/public-booking-return-internal";
import { startPublicPayRetry, type PublicPayRetryResult } from "@/lib/public-booking-retry-internal";
import { setBookingCopagoPaid } from "@/lib/bookings";
import { mpFetch } from "@/lib/mp-connect/http";
import { buildChargePreference, connectNotificationUrl } from "@/lib/mp-connect/preference";
import { signMpNotification } from "@/lib/mp-connect/signature";
import { ONLINE_PAYMENT_NOTIFICATION_COPY as N } from "@/lib/online-payments-copy";
import { ONLINE_PAYMENTS_AUDIT } from "@/lib/online-payments-types";
import { formatARS } from "@/lib/format";
import { toARDateKey } from "@/lib/datetime-ar";
import { countAdvisoryWaiters } from "@/tests/helpers/advisory-wait";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import {
  connectFakeAccount,
  fakeMpGetPayment,
  fakeMpGetPreference,
  fakeMpRefunds,
  FAKE_APP_URL,
  FAKE_HOOK_SECRET,
  installFakeMp,
  payFake,
  type FakeAccount,
  type InstalledFakeMp,
} from "@/tests/helpers/mp-connect-fake";
import { addPatient, createEphemeralTenant, ownerClient, sweepOrphanTestTenants, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const ROUNDS = 10;
const MIN = 60_000;
const AMOUNT = 5000;
const HOOK_URL = `${FAKE_APP_URL}/api/webhooks/mercadopago`;
const RACE_TIMEOUT = 240_000;

type Settled<T> = { v: T; e?: undefined } | { v?: undefined; e: unknown };
const settle = <T,>(p: Promise<T>): Promise<Settled<T>> => p.then((v) => ({ v }), (e: unknown) => ({ e }));
function valueOf<T>(s: Settled<T>, what: string): T {
  if (s.e !== undefined) throw new Error(`${what} tiró: ${s.e instanceof Error ? `${s.e.name}: ${s.e.message}` : String(s.e)}`);
  return s.v as T;
}

/** Una promesa que el test resuelve a mano (para soltar el MP falso en el momento justo). */
function deferred<T = void>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe.skipIf(!RUN)("[CF5-RACE] carreras de plata (10 rondas, los dos órdenes)", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let acc: FakeAccount;
  let fake: InstalledFakeMp | null = null;
  let innerFetch: typeof fetch | null = null;
  let slot = 0;
  /** El webhook que el fake POSTea (pagos simulados, reintegros) entra acá; por default la ruta real. */
  let routeImpl: (req: Request) => Promise<Response> = POST;
  /** Interceptor de la red delante del fake: `null` = pasa al fake. */
  let intercept: ((url: string, init?: RequestInit) => Promise<Response | null>) | null = null;

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
  });
  afterAll(async () => {
    await db?.$disconnect();
  });
  beforeEach(async () => {
    routeImpl = POST;
    intercept = null;
    T = await createEphemeralTenant(db);
    // El fake primero (vacía su store): `connectFakeAccount` emite los tokens en él.
    fake = installFakeMp({ webhook: (req) => routeImpl(req) });
    acc = await connectFakeAccount(db, T, {});
    innerFetch = globalThis.fetch;
    const inner = innerFetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (intercept) {
        const r = await intercept(url, init);
        if (r) return r;
      }
      return inner(input, init);
    }) as typeof fetch;
    asUser(T.userId);
  });
  afterEach(async () => {
    intercept = null;
    routeImpl = POST;
    if (innerFetch) globalThis.fetch = innerFetch;
    innerFetch = null;
    fake?.uninstall();
    fake = null;
    asAnonymous();
    await T?.cleanup();
  });

  // ── Portones ─────────────────────────────────────────────────────────────────────────────────────────────────────

  type Gate = { pid: number; release: () => Promise<void> };

  /** Abre una tx del test que toma `lock` y lo retiene hasta `release()` (COMMIT). */
  async function openGate(lock: (tx: Prisma.TransactionClient) => Promise<unknown>): Promise<Gate> {
    const free = deferred();
    let ready!: (pid: number) => void;
    let failed!: (e: unknown) => void;
    const readyP = new Promise<number>((res, rej) => {
      ready = res;
      failed = rej;
    });
    const done = db.$transaction(
      async (tx) => {
        await lock(tx);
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
  const rowGate = (bookingId: string) =>
    openGate((tx) => tx.$queryRaw`SELECT "id" FROM "Booking" WHERE "id" = ${bookingId} FOR UPDATE`);
  const capKey = (dayKey: string) =>
    capacityLockKey({ tenantId: T.tenantId, practitionerId: T.practitionerId, serviceId: T.serviceId, dayKey });
  const advisoryGate = (key: string) => openGate((tx) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`);

  /**
   * Sesiones bloqueadas DETRÁS de `pid`, directa o indirectamente (la segunda que espera una fila espera el tuple lock
   * de la primera, no al portón: `pg_blocking_pids` la reporta bloqueada por la primera). Filtrado por la cadena, no un
   * conteo global: la base la comparten otras sesiones.
   */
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
  /** Lo que hacen las sesiones activas de esta base (para que un timeout del portón diga POR QUÉ, no solo que pasó). */
  async function activityDiag(): Promise<string> {
    const rows = await db.$queryRaw<{ pid: number; state: string | null; w: string | null; by: number[]; q: string | null }[]>`
      SELECT pid, state, concat_ws(':', wait_event_type, wait_event) AS w, pg_blocking_pids(pid) AS by, left(query, 90) AS q
      FROM pg_stat_activity
      WHERE datname = current_database() AND pid <> pg_backend_pid() AND state IS DISTINCT FROM 'idle'
      ORDER BY pid LIMIT 15`;
    return rows.map((r) => `[${r.pid} ${r.state} ${r.w ?? "-"} by=${r.by.join(",")}] ${r.q ?? ""}`).join(" | ");
  }

  /**
   * Polling (25 ms, sin `sleep` fijos) hasta que `count()` llegue a `n`. Corta antes si un escritor ya terminó sin
   * bloquearse (`early`): ese test no probó la carrera y el mensaje dice cuál fue.
   */
  async function waitCount(
    label: string,
    count: () => Promise<number>,
    n: number,
    early: () => string | null,
    timeoutMs = 20_000
  ): Promise<void> {
    const until = Date.now() + timeoutMs;
    let last = 0;
    for (;;) {
      last = await count();
      if (last >= n) return;
      const why = early();
      if (why) throw new Error(`portón ${label}: ${why} sin quedar bloqueado (${last}/${n})`);
      if (Date.now() >= until) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`portón ${label}: ${last}/${n} bloqueados después de ${timeoutMs} ms · ${await activityDiag()}`);
  }
  type WaitN = (n: number, early: () => string | null) => Promise<void>;
  const behindRow = (gate: Gate): WaitN => (n, early) => waitCount(`fila (pid ${gate.pid})`, () => blockedBehind(gate.pid), n, early);
  const behindKey = (key: string): WaitN => (n, early) => waitCount(key, () => countAdvisoryWaiters(db, key), n, early);

  /**
   * Corre A y B contra el portón: el primero se larga, se espera que quede bloqueado, después el segundo, y recién
   * ahí se abre. `aFirst` decide quién queda primero en la cola (FIFO de Postgres).
   */
  async function raceAtGate<A, B>(
    gate: Gate,
    waitN: WaitN,
    a: () => Promise<A>,
    b: () => Promise<B>,
    aFirst: boolean
  ): Promise<{ a: Settled<A>; b: Settled<B> }> {
    const finished: string[] = [];
    const track = <T,>(label: string, p: Promise<T>) =>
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
        await waitN(1, early);
        pb = track("B", b());
      } else {
        pb = track("B", b());
        await waitN(1, early);
        pa = track("A", a());
      }
      await waitN(2, early);
    } finally {
      await gate.release();
    }
    const [ra, rb] = await Promise.all([pa, pb]);
    return { a: ra!, b: rb! };
  }

  // ── Fixtures ────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Un día distinto por llamada (sin choques entre rondas del mismo tenant), 13:00 UTC = 10:00 AR. */
  function nextSlot(): Date {
    slot += 1;
    const d = new Date(Date.now() + (3 + slot) * 86_400_000);
    d.setUTCHours(13, 0, 0, 0);
    return d;
  }

  const newPatient = () => addPatient(db, T, { firstName: "Ana", lastName: "Pérez" });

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

  type Hold = { chargeId: string; bookingId: string; patientId: string; prefId: string; scheduledFor: Date; dayKey: string };

  /** Reserva del turnero en pasarela: PENDING (`pub:`, creada hace 2'), cobro TURNERO FULL ACTIVE y su preferencia. */
  async function makeHold(): Promise<Hold> {
    const patientId = await newPatient();
    const scheduledFor = nextSlot();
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
        createdAt: new Date(Date.now() - 2 * MIN),
      },
    });
    const charge = await db.onlineCharge.create({
      data: {
        tenantId: T.tenantId,
        origin: "TURNERO",
        kind: "FULL",
        mpAccountId: acc.accountId,
        practitionerId: T.practitionerId,
        patientId,
        bookingId: b.id,
        amountCents: AMOUNT,
        copagoBasisCents: AMOUNT,
        expiresAt: new Date(Date.now() + 86_400_000),
        idempotencyKey: `turnero:${b.id}`,
      },
    });
    const prefId = await preferenceFor(charge.id, AMOUNT, scheduledFor, "REQUIRED");
    return { chargeId: charge.id, bookingId: b.id, patientId, prefId, scheduledFor, dayKey: toARDateKey(scheduledFor) };
  }

  async function makeBooking(patientId: string, status: "CONFIRMED" | "CANCELLED" = "CONFIRMED") {
    return db.booking.create({
      data: {
        tenantId: T.tenantId,
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        patientId,
        scheduledFor: nextSlot(),
        durationMin: 45,
        status,
        copagoCents: AMOUNT,
        idempotencyKey: `test-${randomUUID()}`,
      },
      select: { id: true, updatedAt: true },
    });
  }

  /** Link de pago de un turno (origen: `bookingId`) con su preferencia en el fake. */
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

  /**
   * Pago acreditado por la ruta real (link sobre un turno CONFIRMED) y después el turno cancelado: el cobro queda PAID
   * sin turno vivo, imputable a `target` (otro turno impago del mismo paciente y profesional).
   */
  async function orphanPaid(kind: "FULL" | "DEPOSIT") {
    const patientId = await newPatient();
    const source = await makeBooking(patientId);
    const target = await makeBooking(patientId);
    const link = await makeLink({ patientId, bookingId: source.id, kind, amountCents: kind === "FULL" ? AMOUNT : 2000 });
    const pay = await payFake(link.prefId, "approved");
    expect(pay.webhookResult).toBe("applied");
    await db.booking.update({ where: { id: source.id }, data: { status: "CANCELLED" } });
    const t = await db.booking.findUniqueOrThrow({ where: { id: target.id }, select: { updatedAt: true } });
    return { patientId, sourceId: source.id, targetId: target.id, targetUpdatedAt: t.updatedAt, chargeId: link.chargeId, paymentId: pay.paymentId, prefId: link.prefId };
  }

  /** Paga en el fake SIN notificar (el webhook llega aparte, cuando el test lo larga). */
  async function payQuietly(prefId: string): Promise<string> {
    const prev = routeImpl;
    routeImpl = async () => new Response(JSON.stringify({ result: "applied" }), { status: 200 });
    try {
      return (await payFake(prefId, "approved")).paymentId;
    } finally {
      routeImpl = prev;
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

  const bookingRow = (id: string) =>
    db.booking.findUniqueOrThrow({
      where: { id },
      select: { status: true, paymentStatus: true, copagoPaymentMethod: true, onlineDepositCents: true },
    });
  const chargeRow = (id: string) =>
    db.onlineCharge.findUniqueOrThrow({
      where: { id },
      select: { status: true, cancelReason: true, imputedBookingId: true, mpPaymentId: true, rawPayload: true },
    });
  /** Filas de la campana de UN aviso para el paciente de la ronda (una por destinatario). */
  const noticeRows = (patientId: string, title: string) =>
    db.notification.count({ where: { tenantId: T.tenantId, kind: "PAYMENT_RECEIVED", link: `/pacientes/${patientId}`, title } });
  const appliedAttempts = (raw: unknown, mpStatus: string) =>
    ((raw as { attempts?: { status?: string; applied?: boolean }[] } | null)?.attempts ?? []).filter((a) => a.applied && a.status === mpStatus).length;
  const flagsOf = (raw: unknown) => ((raw as { flags?: Record<string, unknown> } | null)?.flags ?? {}) as Record<string, unknown>;

  // ── RACE1 ───────────────────────────────────────────────────────────────────────────────────────────────────────

  it(
    "[CF5-RACE1] imputación ∥ webhook del reintegro: el efecto cae en el turno efectivo del commit; nunca un destino PAID con el cobro REFUNDED",
    async () => {
      const seen = new Set<string>();
      for (let i = 0; i < ROUNDS; i++) {
        const f = await orphanPaid("FULL");
        // Reintegrado en el panel de MP; el webhook todavía no llegó.
        const p = fakeMpGetPayment(f.paymentId)!;
        p.status = "refunded";
        p.refundedCents = AMOUNT;

        // Los dos toman el turno de ORIGEN primero (la imputación: origen y destino por id; el webhook: el efectivo).
        const gate = await rowGate(f.sourceId);
        const r = await raceAtGate(
          gate,
          behindRow(gate),
          () =>
            runWithRls(T.tenantId, (tx) =>
              imputeChargeInTx(tx, {
                tenantId: T.tenantId,
                chargeId: f.chargeId,
                targetBookingId: f.targetId,
                expectedTargetUpdatedAt: f.targetUpdatedAt,
                actorUserId: T.userId,
                now: new Date(),
              })
            ),
          () => hook(f.paymentId),
          i % 2 === 0
        );
        const imp: ImputeChargeResult = valueOf(r.a, "imputeChargeInTx");
        expect(valueOf(r.b, "webhook")).toEqual({ status: 200, result: "applied" });

        const c = await chargeRow(f.chargeId);
        const src = await bookingRow(f.sourceId);
        const tgt = await bookingRow(f.targetId);
        expect(c.status).toBe("REFUNDED");
        // El invariante: nunca el destino figura pagado con la plata ya devuelta.
        expect(tgt.paymentStatus === "PAID" && c.status === "REFUNDED").toBe(false);
        if (imp.kind === "ok") {
          // La imputación entró primero: el reintegro se aplicó sobre el DESTINO (relock del consumidor).
          seen.add("impute-first");
          expect(c.imputedBookingId).toBe(f.targetId);
          expect(tgt).toMatchObject({ paymentStatus: "REFUNDED", copagoPaymentMethod: "MERCADO_PAGO" });
          expect(src).toMatchObject({ status: "CANCELLED", paymentStatus: "UNPAID", copagoPaymentMethod: null });
        } else {
          // El webhook entró primero: el reintegro cayó en el ORIGEN y la imputación ya no encontró plata.
          seen.add("webhook-first");
          expect(imp.kind).toBe("blocked");
          expect(c.imputedBookingId).toBeNull();
          expect(src).toMatchObject({ status: "CANCELLED", paymentStatus: "REFUNDED" });
          expect(tgt).toMatchObject({ paymentStatus: "UNPAID", copagoPaymentMethod: null });
        }
        expect(appliedAttempts(c.rawPayload, "refunded")).toBe(1);
      }
      expect([...seen].sort()).toEqual(["impute-first", "webhook-first"]);
    },
    RACE_TIMEOUT
  );

  // ── RACE2 ───────────────────────────────────────────────────────────────────────────────────────────────────────

  it(
    "[CF5-RACE2] refundOnlineCharge ∥ webhook refunded: una transición, un aviso, un audit",
    async () => {
      const seen = new Set<string>();
      for (let i = 0; i < ROUNDS; i++) {
        const patientId = await newPatient();
        const b = await makeBooking(patientId);
        const link = await makeLink({ patientId, bookingId: b.id, kind: "FULL", amountCents: AMOUNT });
        const pay = await payFake(link.prefId, "approved");
        expect(pay.webhookResult).toBe("applied");
        expect(await bookingRow(b.id)).toMatchObject({ paymentStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO" });
        // Destinatarios de UN aviso (los del pago): el del reintegro tiene que dar las mismas filas, ni una más.
        const perNotice = await noticeRows(patientId, N.paymentTitle(formatARS(AMOUNT)));
        expect(perNotice).toBeGreaterThan(0);
        const refundsBefore = fakeMpRefunds().filter((x) => x.paymentId === pay.paymentId).length;

        const variant = i % 4;
        let action: Settled<Awaited<ReturnType<typeof refundOnlineCharge>>>;
        let other: Settled<{ status: number; result: string }>;
        if (variant < 2) {
          // A: alguien reintegra en el panel de MP y el webhook llega MIENTRAS la action marca el pedido
          // (`beginChargeRefundInTx`: Booking → OnlineCharge). El portón es la fila del turno.
          const p = fakeMpGetPayment(pay.paymentId)!;
          p.status = "refunded";
          p.refundedCents = AMOUNT;
          const gate = await rowGate(b.id);
          const r = await raceAtGate(
            gate,
            behindRow(gate),
            () => refundOnlineCharge({ chargeId: link.chargeId }),
            () => hook(pay.paymentId),
            variant === 0
          );
          action = r.a;
          other = r.b;
          seen.add(variant === 0 ? "panel:action-first" : "panel:webhook-first");
        } else {
          // B: la action reintegra; el fake manda el webhook `payment.updated` y la action consume por su cuenta
          // (`source: request`). Los dos consumidores a la vez, detrás de la fila del turno.
          const webhookFirst = variant === 2;
          const gateP = deferred<Gate>();
          // En un objeto: TS no sigue asignaciones hechas dentro de un closure.
          const box: { captured: Request | null; bg: Promise<Settled<Response>> | null; done: string[] } = {
            captured: null,
            bg: null,
            done: [],
          };
          const early = () => (box.done.length > 0 ? box.done.join("; ") : null);
          const startWebhook = (req: Request) => {
            box.bg = settle(POST(req)).then((r) => {
              box.done.push("el webhook terminó");
              return r;
            });
          };
          routeImpl = async (req) => {
            const gate = await rowGate(b.id);
            gateP.resolve(gate);
            if (webhookFirst) {
              startWebhook(req);
              await behindRow(gate)(1, early);
            } else {
              box.captured = req;
            }
            return new Response(JSON.stringify({ result: "applied" }), { status: 200 });
          };
          const actionP = settle(refundOnlineCharge({ chargeId: link.chargeId })).then((r) => {
            box.done.push(r.e !== undefined ? `la action tiró (${String(r.e)})` : `la action terminó (${JSON.stringify(r.v)})`);
            return r;
          });
          // Si la action termina sin llegar a MP (no hubo webhook del fake), no hay portón que esperar.
          const gate = await Promise.race([
            gateP.promise,
            actionP.then((r): never => {
              throw new Error(`la action terminó sin reintegrar en MP: ${JSON.stringify(r)}`);
            }),
          ]);
          try {
            if (!webhookFirst) {
              await behindRow(gate)(1, early);
              startWebhook(box.captured!);
            }
            await behindRow(gate)(2, early);
          } finally {
            await gate.release();
          }
          routeImpl = POST;
          action = await actionP;
          const res = valueOf(await box.bg!, "webhook del fake");
          other = { v: { status: res.status, result: ((await res.json()) as { result: string }).result } };
          seen.add(webhookFirst ? "app:webhook-first" : "app:consume-first");
        }

        const a = valueOf(action, "refundOnlineCharge");
        const w = valueOf(other, "webhook");
        expect(w.status).toBe(200);
        expect(["applied", "replay"]).toContain(w.result);
        const c = await chargeRow(link.chargeId);
        expect(c.status).toBe("REFUNDED");
        expect(await bookingRow(b.id)).toMatchObject({ paymentStatus: "REFUNDED" });
        // Una transición (un intento aplicado), un aviso (las mismas filas que el del pago), un audit (si la action
        // llegó a pedirlo), y a lo sumo un reintegro en MP.
        expect(appliedAttempts(c.rawPayload, "refunded")).toBe(1);
        expect(await noticeRows(patientId, N.refundTitle(formatARS(AMOUNT)))).toBe(perNotice);
        const audits = await db.auditEvent.count({
          where: { tenantId: T.tenantId, action: ONLINE_PAYMENTS_AUDIT.onlineChargeRefundRequested, entityId: link.chargeId },
        });
        const refunds = fakeMpRefunds().filter((x) => x.paymentId === pay.paymentId).length - refundsBefore;
        if (variant === 1) {
          // El webhook ganó: la action ve el cobro ya reintegrado y no pide nada.
          expect(a.ok).toBe(false);
          expect(audits).toBe(0);
          expect(refunds).toBe(0);
        } else {
          expect(a).toMatchObject({ ok: true, data: { state: "refunded", amountCents: AMOUNT } });
          expect(audits).toBe(1);
          // Panel (A): MP ya lo tenía reintegrado → `already_refunded`, sin otro POST efectivo. App (B): uno.
          expect(refunds).toBe(variant === 0 ? 0 : 1);
        }
      }
      expect(seen.size).toBe(4);
    },
    RACE_TIMEOUT
  );

  // ── RACE3 / RACE4 / RACE5: bloqueos frente a la confirmación de una reserva en pasarela ─────────────────────────

  /**
   * Lo común de los tres: la reserva terminó CONFIRMED (el pago entró antes que el bloqueo, y el bloqueo lo reporta
   * como un turno ya pagado) o CANCELLED con el cobro anulado por el bloqueo (`slot_blocked`) y el pago igual registrado
   * con el aviso «horario bloqueado». Nunca un CONFIRMED que el bloqueo no vio.
   */
  async function expectHoldOutcome(h: Hold, o: { blockCancelled: number; reportedConfirmed: boolean }): Promise<"block-first" | "payment-first"> {
    const b = await bookingRow(h.bookingId);
    const c = await chargeRow(h.chargeId);
    expect(c.status).toBe("PAID");
    if (b.status === "CONFIRMED") {
      expect(b.paymentStatus).toBe("PAID");
      expect(o.reportedConfirmed).toBe(true);
      expect(o.blockCancelled).toBe(0);
      expect(c.cancelReason).toBeNull();
      expect(flagsOf(c.rawPayload).lapsed).toBeUndefined();
      return "payment-first";
    }
    expect(b).toMatchObject({ status: "CANCELLED", paymentStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO" });
    expect(o.reportedConfirmed).toBe(false);
    expect(o.blockCancelled).toBe(1);
    expect(c.cancelReason).toBe("slot_blocked");
    expect(await noticeRows(h.patientId, N.blockedHoldTitle(formatARS(AMOUNT)))).toBeGreaterThan(0);
    expect(await noticeRows(h.patientId, N.paymentTitle(formatARS(AMOUNT)))).toBe(0);
    return "block-first";
  }

  it(
    "[CF5-RACE3] applyDayLock ∥ aprobación: nunca un CONFIRMED dentro del candado salvo que el resultado lo reporte confirmado con pago",
    async () => {
      const seen = new Set<string>();
      for (let i = 0; i < ROUNDS; i++) {
        const h = await makeHold();
        const pid = await payQuietly(h.prefId);
        const decision = i % 4 < 2 ? "keep" : "cancel";
        const p = await previewDayLock({ dayKey: h.dayKey, practitionerIds: [T.practitionerId], allDay: true });
        if (!p.ok) throw new Error(p.error);
        expect(p.data.affected.map((a) => [a.id, a.paymentHold])).toEqual([[h.bookingId, "cancellable"]]);

        const key = capKey(h.dayKey);
        const gate = await advisoryGate(key);
        const r = await raceAtGate(
          gate,
          behindKey(key),
          () =>
            applyDayLock({
              dayKey: h.dayKey,
              practitionerIds: [T.practitionerId],
              allDay: true,
              bookingsDecision: decision,
              expectedAffectedIds: [h.bookingId],
            }),
          () => hook(pid),
          i % 2 === 0
        );
        const lock = valueOf(r.a, "applyDayLock");
        expect(valueOf(r.b, "webhook")).toEqual({ status: 200, result: "applied" });
        if (!lock.ok) throw new Error(`applyDayLock: ${lock.error}`);
        const reported = [...lock.data.kept, ...lock.data.skipped.map((s) => s.booking)].find((x) => x.id === h.bookingId);
        const reportedConfirmed = reported?.status === "CONFIRMED" && reported.hasPayment === true && reported.paymentHold == null;
        if (!reportedConfirmed) expect(lock.data.cancelled.map((x) => x.id)).toEqual([h.bookingId]);
        seen.add(
          `${decision}:${await expectHoldOutcome(h, { blockCancelled: lock.data.paymentHolds?.cancelled ?? -1, reportedConfirmed })}`
        );
        expect(await db.timeBlock.count({ where: { tenantId: T.tenantId, deletedAt: null, id: { in: lock.data.ids } } })).toBe(1);
      }
      expect([...seen].sort()).toEqual(["cancel:block-first", "cancel:payment-first", "keep:block-first", "keep:payment-first"]);
    },
    RACE_TIMEOUT
  );

  it(
    "[CF5-RACE4] createTimeBlock ∥ /ok (confirmReturnedPayment): nunca un CONFIRMED debajo del bloqueo que el bloqueo no reporte",
    async () => {
      const seen = new Set<string>();
      for (let i = 0; i < ROUNDS; i++) {
        const h = await makeHold();
        const pid = await payQuietly(h.prefId);
        // Mitad con el aviso ya confirmado («Bloquear igual»), mitad sin el flag (bundle viejo, D-CF5-13): los dos anulan.
        const flag = i % 4 < 2 ? { cancelPaymentHolds: true as const } : {};
        const key = capKey(h.dayKey);
        const gate = await advisoryGate(key);
        const r = await raceAtGate(
          gate,
          behindKey(key),
          () =>
            createTimeBlock({
              practitionerId: T.practitionerId,
              startsAt: new Date(h.scheduledFor.getTime() - 60 * MIN).toISOString(),
              endsAt: new Date(h.scheduledFor.getTime() + 120 * MIN).toISOString(),
              ...flag,
            }),
          () => confirmReturnedPayment(h.bookingId, pid),
          i % 2 === 0
        );
        const block = valueOf(r.a, "createTimeBlock");
        // /ok ya leyó el cobro ACTIVE antes del portón: consume siempre (el consumidor decide con los locks).
        expect(valueOf(r.b, "confirmReturnedPayment")).toBe("applied");
        if (!block.ok) throw new Error(`createTimeBlock: ${block.error}`);
        // El webhook de MP llega igual después: no cambia nada (replay).
        expect(await hook(pid)).toEqual({ status: 200, result: "replay" });
        const reportedConfirmed = block.data.affected.bookings.some((x) => x.id === h.bookingId);
        seen.add(await expectHoldOutcome(h, { blockCancelled: block.data.paymentHolds?.cancelled ?? -1, reportedConfirmed }));
      }
      expect([...seen].sort()).toEqual(["block-first", "payment-first"]);
    },
    RACE_TIMEOUT
  );

  it(
    "[CF5-RACE5] upsertException CERRADO ∥ webhook: o la excepción anula la reserva, o el pago la confirmó antes; nunca las dos cosas ni ninguna",
    async () => {
      const seen = new Set<string>();
      for (let i = 0; i < ROUNDS; i++) {
        const h = await makeHold();
        const pid = await payQuietly(h.prefId);
        const key = capKey(h.dayKey);
        const gate = await advisoryGate(key);
        const r = await raceAtGate(
          gate,
          behindKey(key),
          () => upsertException({ practitionerId: T.practitionerId, date: h.dayKey, kind: "CLOSED", cancelPaymentHolds: true }),
          () => hook(pid),
          i % 2 === 0
        );
        const exc = valueOf(r.a, "upsertException");
        expect(valueOf(r.b, "webhook")).toEqual({ status: 200, result: "applied" });
        if (!exc.ok) throw new Error(`upsertException: ${exc.error}`);
        const cancelled = exc.data.paymentHolds?.cancelled ?? -1;
        // La excepción no lista turnos confirmados: «reportado» = no vio la reserva en pasarela (no anuló nada).
        seen.add(await expectHoldOutcome(h, { blockCancelled: cancelled, reportedConfirmed: cancelled === 0 }));
        expect(await db.scheduleException.count({ where: { tenantId: T.tenantId, id: exc.data.id, kind: "CLOSED" } })).toBe(1);
      }
      expect([...seen].sort()).toEqual(["block-first", "payment-first"]);
    },
    RACE_TIMEOUT
  );

  // ── RACE6: /pagar ∥ aprobación del primer pago ─────────────────────────────────────────────────────────────────

  const isSearch = (url: string) => url.includes("/v1/payments/search");
  const emptySearch = () =>
    new Response(JSON.stringify({ paging: { total: 0, limit: 30, offset: 0 }, results: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  /** PUT de la preferencia con vencimiento FUTURO = reabrirla (vencer es el mismo PUT con fecha pasada). */
  const isReopen = (url: string, init: RequestInit | undefined, prefId: string) => {
    if (init?.method !== "PUT" || !url.includes(`/checkout/preferences/${encodeURIComponent(prefId)}`)) return false;
    const body = JSON.parse(String(init.body ?? "{}")) as { expiration_date_to?: string };
    return !!body.expiration_date_to && Date.parse(body.expiration_date_to) > Date.now();
  };
  const prefOpen = (prefId: string) => fakeMpGetPreference(prefId)!.expired === false;

  /** Invariante de RACE6: con el cobro PAID la preferencia queda vencida (nadie puede pagar otra vez). */
  async function expectPaidAndClosed(h: Hold, paymentId: string, r: PublicPayRetryResult) {
    const c = await chargeRow(h.chargeId);
    expect(c).toMatchObject({ status: "PAID", mpPaymentId: paymentId });
    expect((await bookingRow(h.bookingId)).status).toBe("CONFIRMED");
    expect(r.kind).toBe("status");
    expect(prefOpen(h.prefId)).toBe(false);
    // El paciente no puede pagar de nuevo esa preferencia.
    await expect(payFake(h.prefId, "approved")).rejects.toThrow();
  }

  it(
    "[CF5-RACE6] /pagar ∥ aprobación del primer pago: nunca dos aprobados sin el segundo reintegrado",
    async () => {
      const seen = new Set<string>();
      for (let i = 0; i < ROUNDS; i++) {
        const h = await makeHold();
        const pid = await payQuietly(h.prefId);
        const variant = i % 3;
        if (variant === 0) {
          // Sin atraso de MP: /pagar encuentra el pago y lo consume a la vez que llega el webhook (los dos consumidores).
          const [r, w] = await Promise.all([settle(startPublicPayRetry(h.bookingId)), settle(hook(pid))]);
          const res = valueOf(r, "startPublicPayRetry");
          expect(valueOf(w, "webhook").status).toBe(200);
          expect(res).toMatchObject({ kind: "status", path: `/booking/${h.bookingId}/ok` });
          await expectPaidAndClosed(h, pid, res);
          seen.add("concurrent");
        } else if (variant === 1) {
          // La búsqueda de MP se atrasa (todavía no ve el pago, riesgo 3) y el webhook se aplica MIENTRAS se busca.
          const arrived = deferred();
          const free = deferred();
          intercept = async (url) => {
            if (!isSearch(url)) return null;
            arrived.resolve();
            await free.promise;
            return emptySearch();
          };
          const p = settle(startPublicPayRetry(h.bookingId));
          await arrived.promise;
          expect(await hook(pid)).toEqual({ status: 200, result: "applied" });
          free.resolve();
          const res = valueOf(await p, "startPublicPayRetry");
          intercept = null;
          // Relee la base antes de reabrir: el cobro ya está PAID → no reabre.
          expect(res).toMatchObject({ kind: "status", path: `/booking/${h.bookingId}/ok` });
          await expectPaidAndClosed(h, pid, res);
          seen.add("webhook-during-search");
        } else {
          // Búsqueda atrasada y el webhook todavía no llegó: /pagar reabre (correcto: el cobro sigue ACTIVE). El paciente
          // paga OTRA vez y los dos webhooks llegan juntos: uno queda, el otro se reintegra solo (D-CF5-8).
          intercept = async (url) => (isSearch(url) ? emptySearch() : null);
          const res = await startPublicPayRetry(h.bookingId);
          intercept = null;
          expect(res.kind).toBe("checkout");
          expect(prefOpen(h.prefId)).toBe(true);
          const pid2 = await payQuietly(h.prefId);
          const [w1, w2] = await Promise.all([settle(hook(pid)), settle(hook(pid2))]);
          expect(valueOf(w1, "webhook 1").status).toBe(200);
          expect(valueOf(w2, "webhook 2").status).toBe(200);
          const c = await chargeRow(h.chargeId);
          expect(c.status).toBe("PAID");
          const kept = c.mpPaymentId!;
          const dup = kept === pid ? pid2 : pid;
          expect([pid, pid2]).toContain(kept);
          expect(fakeMpGetPayment(kept)!.status).toBe("approved");
          expect(fakeMpGetPayment(dup)!.status).toBe("refunded");
          expect(fakeMpRefunds().filter((x) => x.paymentId === dup)).toHaveLength(1);
          expect(fakeMpRefunds().filter((x) => x.paymentId === kept)).toHaveLength(0);
          expect(flagsOf(c.rawPayload).duplicate).toBe(true);
          expect((await bookingRow(h.bookingId)).status).toBe("CONFIRMED");
          expect(prefOpen(h.prefId)).toBe(false);
          seen.add("reopened-then-two-payments");
        }
      }
      expect(seen.size).toBe(3);
    },
    RACE_TIMEOUT
  );

  it(
    "[CF5-RACE6] /pagar ∥ aprobación del primer pago: nunca se reabre después de PAID (webhook entre la relectura y la reapertura)",
    async () => {
      for (let i = 0; i < ROUNDS; i++) {
        const h = await makeHold();
        const pid = await payQuietly(h.prefId);
        // Búsqueda atrasada (riesgo 3) y la reapertura demorada hasta que el webhook del primer pago se aplicó.
        const atReopen = deferred();
        const free = deferred();
        intercept = async (url, init) => {
          if (isSearch(url)) return emptySearch();
          if (isReopen(url, init, h.prefId)) {
            atReopen.resolve();
            await free.promise;
          }
          return null;
        };
        const p = settle(startPublicPayRetry(h.bookingId));
        await atReopen.promise;
        // El cobro queda PAID (y el consumidor vence la preferencia) ANTES de que llegue la reapertura de /pagar.
        expect(await hook(pid)).toEqual({ status: 200, result: "applied" });
        expect(prefOpen(h.prefId)).toBe(false);
        free.resolve();
        const res = valueOf(await p, "startPublicPayRetry");
        intercept = null;
        // Comportamiento correcto: /pagar relee el cobro DESPUÉS de reabrir y, si ya no está ACTIVE, la vuelve a vencer
        // y manda a /ok. Hoy reabre a ciegas: la preferencia queda abierta con el cobro PAID y el paciente va al checkout.
        await expectPaidAndClosed(h, pid, res);
      }
    },
    RACE_TIMEOUT
  );

  // ── RACE7 ───────────────────────────────────────────────────────────────────────────────────────────────────────

  it(
    "[CF5-RACE7] imputeChargeInTx ∥ toggleBilling (cobro a mano) sobre el destino: gana exactamente uno",
    async () => {
      const seen = new Set<string>();
      for (let i = 0; i < ROUNDS; i++) {
        const kind = i % 4 < 2 ? "FULL" : "DEPOSIT";
        const f = await orphanPaid(kind);
        const gate = await rowGate(f.targetId);
        const r = await raceAtGate(
          gate,
          behindRow(gate),
          () =>
            runWithRls(T.tenantId, (tx) =>
              imputeChargeInTx(tx, {
                tenantId: T.tenantId,
                chargeId: f.chargeId,
                targetBookingId: f.targetId,
                expectedTargetUpdatedAt: f.targetUpdatedAt,
                actorUserId: T.userId,
                now: new Date(),
              })
            ),
          () => setBookingCopagoPaid(f.targetId, { paid: true, method: "CASH" }, f.targetUpdatedAt.toISOString()),
          i % 2 === 0
        );
        const imp = valueOf(r.a, "imputeChargeInTx");
        const tog = valueOf(r.b, "setBookingCopagoPaid");
        // Exactamente uno: o la plata de MP quedó en el turno, o el cobro a mano. Nunca los dos (cobrar dos veces) ni
        // ninguno.
        expect(imp.kind === "ok").not.toBe(tog.ok);
        const c = await chargeRow(f.chargeId);
        const tgt = await bookingRow(f.targetId);
        if (imp.kind === "ok") {
          seen.add(`${kind}:impute`);
          expect(c.imputedBookingId).toBe(f.targetId);
          if (kind === "FULL") expect(tgt).toMatchObject({ paymentStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO" });
          else expect(tgt).toMatchObject({ paymentStatus: "UNPAID", onlineDepositCents: 2000 });
        } else {
          seen.add(`${kind}:toggle`);
          expect(c.imputedBookingId).toBeNull();
          expect(tgt).toMatchObject({ paymentStatus: "PAID", copagoPaymentMethod: "CASH", onlineDepositCents: 0 });
        }
      }
      expect([...seen].sort()).toEqual(["DEPOSIT:impute", "DEPOSIT:toggle", "FULL:impute", "FULL:toggle"]);
    },
    RACE_TIMEOUT
  );
});
