/**
 * [CF5-PUB] Reintento de pago del paciente sin cobro duplicado (CF5, MON-W2; decisión de Martin del 10-nov: «permitimos
 * un segundo intento. OJO, repasar bien QUE NO SE HAGA UN COBRO DUPLICADO»). Diseño: `wip-20/cf5-design-mon.md` F6,
 * D-CF5-9/12, §3.2 `public-booking-retry-internal.ts`.
 *
 * El bug (F6): «Intentar de nuevo» era un `next/link` al MISMO `checkoutUrl` (con prefetch), `/failed` y `/pending` no
 * le preguntaban nada a Mercado Pago y el replay del wizard devolvía el mismo initPoint. Un pago aprobado cuyo webhook
 * no había llegado quedaba invisible y el paciente podía pagar otra vez.
 *
 * Símbolos REALES contra Postgres (en los tres roles): las páginas `/failed` y `/pending` (el componente de la página,
 * con `BookingResult` reemplazado por un stub para leer sus props), el route handler `/booking/<id>/pagar`,
 * `startPublicPayRetry`, `loadPublicPayRetry`, `submitPublicBooking` (replay), `getPublicBookingStatus` y el consumidor
 * del webhook. Mercado Pago es el FALSO local (`installFakeMp`): solo se reemplaza la red. El rate limit se reemplaza
 * por un contador en memoria con la misma semántica de ventana fija, para afirmar el tope por reserva.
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
// La pantalla del resultado es un client component (UIP, W3): acá solo importan las props que le pasa la página.
vi.mock("@/components/booking/booking-result", () => ({ BookingResult: () => null }));

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { submitPublicBooking, listPublicSlots } from "@/lib/public-booking";
import type { SubmitPublicBookingInput } from "@/lib/public-booking-types";
import FailedPage from "@/app/(booking)/booking/[id]/failed/page";
import PendingPage from "@/app/(booking)/booking/[id]/pending/page";
import { GET as pagarGET, POST as pagarPOST } from "@/app/(booking)/booking/[id]/pagar/route";
import { loadPublicPayRetry } from "@/lib/public-booking-return-internal";
import { startPublicPayRetry } from "@/lib/public-booking-retry-internal";
import { getPublicBookingStatus } from "@/lib/public-booking-read-internal";
import { SLOT_BLOCKED_ERROR } from "@/lib/online-payments-copy";
import { PENDING_PUBLIC_HOLD_MS } from "@/lib/booking-capacity";
import { localToARIso, toARDateKey, toARDow } from "@/lib/datetime-ar";
import { asUser } from "@/tests/helpers/actor";
import {
  connectFakeAccount,
  fakeMpFailNext,
  fakeMpGetPayment,
  fakeMpGetPreference,
  installFakeMp,
  payFake,
  resetFakeMp,
  setPaymentPolicy,
  type FakeAccount,
  type InstalledFakeMp,
} from "@/tests/helpers/mp-connect-fake";
import { addPatient, createEphemeralTenant, ownerClient, sweepOrphanTestTenants, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const PRICE = 5_000_00;

/** Días hábiles (no domingo) de 3 a 25 días adelante, en calendario AR. */
function weekdays(): string[] {
  const out: string[] = [];
  for (let d = 3; d <= 25; d++) {
    const key = toARDateKey(new Date(Date.now() + d * 86_400_000));
    if (toARDow(new Date(localToARIso(`${key}T12:00:00`))) !== 0) out.push(key);
  }
  return out;
}

type PageEl = { props: { retry: unknown; variant: string } };

describe.skipIf(!RUN)("[CF5-PUB] reintento de pago sin cobro duplicado", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let acc: FakeAccount;
  let fake: InstalledFakeMp | null = null;
  let svc: string;
  const DAYS = weekdays();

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
    svc = (
      await db.service.create({
        data: { tenantId: T.tenantId, practitionerId: null, name: "Osteopatía", durationMin: 60, priceCents: PRICE, maxConcurrent: 1 },
        select: { id: true },
      })
    ).id;
    await db.insurer.update({ where: { id: T.particularInsurerId }, data: { copagoCents: PRICE } });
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

  function input(o: { slot: string; key?: string }): SubmitPublicBookingInput {
    const n = Math.floor(Math.random() * 1e8);
    return {
      tenantSlug: T.slug,
      idempotencyKey: o.key ?? randomUUID(),
      practitionerId: T.practitionerId,
      serviceId: svc,
      scheduledFor: o.slot,
      patient: {
        firstName: "Ana",
        lastName: "Pérez",
        email: `ana-${randomUUID().slice(0, 8)}@test.local`,
        phone: `11${n.toString().padStart(8, "0")}`,
        documentId: `${30_000_000 + (n % 9_000_000)}`,
        dateOfBirth: "1990-05-10",
        title: "Lumbalgia",
      },
    };
  }

  async function freeSlot(): Promise<string> {
    for (const date of DAYS) {
      const s = (await listPublicSlots({ tenantSlug: T.slug, practitionerId: T.practitionerId, serviceId: svc, date })).find(
        (x) => x.available
      );
      if (s) return s.iso;
    }
    throw new Error("sin horarios libres en los días de prueba");
  }

  /** Reserva REQUIRED por el submit real: PENDING + cobro ACTIVE + preferencia en el fake. */
  async function reserve(key = randomUUID()) {
    const slot = await freeSlot();
    const r = await submitPublicBooking(input({ slot, key }));
    if (!r.ok || r.data.next !== "checkout") throw new Error(`submit: ${JSON.stringify(r)}`);
    const charge = await db.onlineCharge.findFirstOrThrow({ where: { bookingId: r.data.bookingId, origin: "TURNERO" } });
    return { key, slot, bookingId: r.data.bookingId, initPoint: r.data.initPoint!, charge };
  }

  /** Paga en el fake SIN mandar el webhook (no llegó: es justo el caso de F6). */
  async function payQuietly(prefId: string, outcome: "approved" | "rejected" = "approved") {
    fake!.uninstall();
    fake = installFakeMp({ reset: false, webhook: async () => new Response("{}", { status: 200 }) });
    const p = await payFake(prefId, outcome);
    fake.uninstall();
    fake = installFakeMp({ reset: false });
    return p.paymentId;
  }

  /** Un pago en revisión de MP (`in_process`): el fake no lo simula directo, se reescribe su estado. */
  async function payInProcess(prefId: string) {
    const pid = await payQuietly(prefId, "approved");
    const p = fakeMpGetPayment(pid)!;
    (p as { status: string }).status = "in_process";
    p.statusDetail = "pending_contingency";
    p.approvedAt = null;
    return pid;
  }

  // ── PUB1 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF5-PUB1] /pending con un pago in_process: el cobro queda AUTHORIZED y el reintento no ofrece botón", async () => {
    for (const Page of [PendingPage, FailedPage]) {
      const h = await reserve();
      const pid = await payInProcess(h.charge.preferenceId!);
      const el = (await Page({ params: { id: h.bookingId }, searchParams: { payment_id: pid } } as never)) as unknown as PageEl;
      expect((await db.onlineCharge.findUniqueOrThrow({ where: { id: h.charge.id } })).status).toBe("AUTHORIZED");
      // Sin «Intentar de nuevo»: reintentar sería un segundo pago mientras MP revisa el primero.
      expect(el.props.retry).toBeNull();
    }
  });
  // ── /pagar ───────────────────────────────────────────────────────────────────────────────────────────────────────

  const APP = "http://localhost:3000";
  const pagar = (bookingId: string, method: "POST" | "GET" = "POST", headers: Record<string, string> = {}) => {
    const req = new Request(`${APP}/booking/${bookingId}/pagar`, { method, headers });
    return (method === "POST" ? pagarPOST : pagarGET)(req, { params: { id: bookingId } });
  };
  const location = (r: Response) => r.headers.get("location") ?? "";
  const mpCalls = () => fake!.calls.length;
  const prefExpired = (prefId: string) => fakeMpGetPreference(prefId)!.expired;

  // ── PUB2 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF5-PUB2] aprobado en MP sin webhook: /pagar lo consume, va a /ok y NO reabre el checkout", async () => {
    const h = await reserve();
    const pid = await payQuietly(h.charge.preferenceId!);
    expect((await db.booking.findUniqueOrThrow({ where: { id: h.bookingId } })).status).toBe("PENDING");

    const r = await pagar(h.bookingId);
    expect(r.status).toBe(303);
    expect(location(r)).toBe(`${APP}/booking/${h.bookingId}/ok`);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await db.booking.findUniqueOrThrow({ where: { id: h.bookingId } })).toMatchObject({ status: "CONFIRMED", paymentStatus: "PAID" });
    expect(await db.onlineCharge.findUniqueOrThrow({ where: { id: h.charge.id } })).toMatchObject({ status: "PAID", mpPaymentId: pid });
    // La preferencia quedó VENCIDA: no se reabrió (el paciente no puede pagar otra vez desde el link viejo).
    expect(prefExpired(h.charge.preferenceId!)).toBe(true);
    expect(fake!.calls.some((u) => u.includes("/v1/payments/search"))).toBe(true);

    // Un segundo /pagar (otra pestaña, el botón de atrás) ya no llama a MP: la reserva está confirmada.
    const before = mpCalls();
    const again = await pagar(h.bookingId);
    expect(location(again)).toBe(`${APP}/booking/${h.bookingId}/ok`);
    expect(mpCalls()).toBe(before);
  });

  it("[CF5-PUB2] replay del wizard (misma key) con el pago aprobado sin webhook: no hay otro checkout de MP", async () => {
    const h = await reserve();
    await payQuietly(h.charge.preferenceId!);
    const replay = await submitPublicBooking(input({ slot: h.slot, key: h.key }));
    expect(replay).toMatchObject({ ok: true, data: { bookingId: h.bookingId, initPoint: `/booking/${h.bookingId}/ok` } });
    expect((await db.onlineCharge.findUniqueOrThrow({ where: { id: h.charge.id } })).status).toBe("PAID");
    expect(prefExpired(h.charge.preferenceId!)).toBe(true);
    expect(await db.onlineCharge.count({ where: { tenantId: T.tenantId } })).toBe(1);
  });

  // ── PUB3 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF5-PUB3] sin pago (o solo rechazados): reabre hasta alta + 15 min y va al checkout de la MISMA preferencia", async () => {
    const h = await reserve();
    await payQuietly(h.charge.preferenceId!, "rejected");
    const r = await pagar(h.bookingId);
    expect(r.status).toBe(303);
    expect(location(r)).toBe(h.initPoint);
    const pref = fakeMpGetPreference(h.charge.preferenceId!)!;
    expect(pref.expired).toBe(false);
    const createdAt = (await db.booking.findUniqueOrThrow({ where: { id: h.bookingId } })).createdAt;
    expect(Date.parse(String(pref.body.expiration_date_to))).toBe(createdAt.getTime() + PENDING_PUBLIC_HOLD_MS);
    // Vencer → buscar → reabrir, en ese orden (dos PUT a la preferencia, una búsqueda en el medio).
    const seq = fake!.calls
      .map((u) => (u.includes("/v1/payments/search") ? "search" : u.includes(`/checkout/preferences/${h.charge.preferenceId}`) ? "put" : null))
      .filter(Boolean);
    expect(seq).toEqual(["put", "search", "put"]);
    expect(await db.booking.findUniqueOrThrow({ where: { id: h.bookingId } })).toMatchObject({ status: "PENDING" });
    expect(await db.onlineCharge.count({ where: { tenantId: T.tenantId } })).toBe(1);

    // El replay del wizard hace lo mismo: el mismo checkout, ningún cobro ni turno nuevo.
    const replay = await submitPublicBooking(input({ slot: h.slot, key: h.key }));
    expect(replay).toMatchObject({ ok: true, data: { bookingId: h.bookingId, next: "checkout", initPoint: h.initPoint } });
    expect(await db.booking.count({ where: { tenantId: T.tenantId } })).toBe(1);
  });

  it("[CF5-PUB3] cobro sin preferencia (MP caído al reservar): /pagar la crea para EL MISMO cobro", async () => {
    // Como si MP no hubiera respondido al reservar (TP-D29): reserva PENDING con su cobro vivo, sin preferencia.
    const slot = new Date(await freeSlot());
    const patientId = await addPatient(db, T);
    const b = await db.booking.create({
      data: {
        tenantId: T.tenantId,
        practitionerId: T.practitionerId,
        serviceId: svc,
        patientId,
        scheduledFor: slot,
        durationMin: 60,
        status: "PENDING",
        paymentStatus: "UNPAID",
        idempotencyKey: `pub:${T.tenantId}:${randomUUID()}`,
      },
      select: { id: true, createdAt: true },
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
        amountCents: PRICE,
        copagoBasisCents: PRICE,
        expiresAt: new Date(b.createdAt.getTime() + PENDING_PUBLIC_HOLD_MS),
        idempotencyKey: `turnero:${b.id}`,
      },
      select: { id: true },
    });
    const r = await pagar(b.id);
    expect(r.status).toBe(303);
    const stored = await db.onlineCharge.findUniqueOrThrow({ where: { id: c.id } });
    expect(stored.checkoutUrl).toBeTruthy();
    expect(location(r)).toBe(stored.checkoutUrl);
    // Igual buscó antes de abrir: una preferencia huérfana con un pago no se pisa.
    expect(fake!.calls.some((u) => u.includes("/v1/payments/search"))).toBe(true);
  });

  // ── PUB4 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF5-PUB4] la búsqueda falla: NO se reabre (la preferencia queda vencida) y va a /failed?verify=1", async () => {
    // 500 y 429 = MP caído; dos 401 = el token rechazado aun después del refresh forzado (D-CF5-15).
    for (const fails of [[500], [429], [401, 401]]) {
      const h = await reserve();
      for (const st of fails) fakeMpFailNext("search", st);
      const r = await pagar(h.bookingId);
      expect(r.status).toBe(303);
      expect(location(r)).toBe(`${APP}/booking/${h.bookingId}/failed?verify=1`);
      expect(prefExpired(h.charge.preferenceId!)).toBe(true);
      expect(await db.booking.findUniqueOrThrow({ where: { id: h.bookingId } })).toMatchObject({ status: "PENDING" });
    }
  });

  // ── PUB5 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF5-PUB5] bloqueo sobre la reserva en pasarela: vista `blocked`, /pagar la anula (slot_blocked) y el replay da SLOT_BLOCKED_ERROR", async () => {
    const h = await reserve();
    const start = new Date(h.slot);
    // Un bloqueo que NO anuló la reserva (creado por un camino que no mira reservas): el server lo tiene que ver igual.
    await db.timeBlock.create({
      data: {
        tenantId: T.tenantId,
        practitionerId: T.practitionerId,
        startsAt: new Date(start.getTime() - 30 * 60_000),
        endsAt: new Date(start.getTime() + 2 * 3_600_000),
        reason: "Capacitación",
        createdById: T.userId,
      },
    });
    const bookAgainUrl = `/c/${T.slug}/booking`;
    expect(await loadPublicPayRetry(h.bookingId)).toEqual({ kind: "blocked", bookAgainUrl });

    const before = mpCalls();
    const r = await pagar(h.bookingId);
    expect(location(r)).toBe(`${APP}/booking/${h.bookingId}/failed`);
    expect((await db.booking.findUniqueOrThrow({ where: { id: h.bookingId } })).status).toBe("CANCELLED");
    expect(await db.onlineCharge.findUniqueOrThrow({ where: { id: h.charge.id } })).toMatchObject({
      status: "CANCELLED",
      cancelReason: "slot_blocked",
    });
    expect(
      await db.auditEvent.count({ where: { tenantId: T.tenantId, entityId: h.bookingId, action: "booking.cancel.slotBlocked" } })
    ).toBe(1);
    // Ni búsqueda ni reapertura: solo el vencimiento de la preferencia, después del COMMIT.
    const newCalls = fake!.calls.slice(before);
    expect(newCalls.some((u) => u.includes("/v1/payments/search"))).toBe(false);
    expect(prefExpired(h.charge.preferenceId!)).toBe(true);

    // Ya anulada: la vista sigue diciendo `blocked` y el replay del wizard da el motivo (antes: «fue cancelado»).
    expect(await loadPublicPayRetry(h.bookingId)).toEqual({ kind: "blocked", bookAgainUrl });
    const replay = await submitPublicBooking(input({ slot: h.slot, key: h.key }));
    expect(replay).toEqual({ ok: false, error: SLOT_BLOCKED_ERROR });
    expect(await db.booking.count({ where: { tenantId: T.tenantId } })).toBe(1);
  });

  it("[CF5-PUB5] replay del wizard sobre una reserva PENDING bajo un bloqueo: SLOT_BLOCKED_ERROR sin abrir checkout", async () => {
    const h = await reserve();
    const start = new Date(h.slot);
    await db.timeBlock.create({
      data: {
        tenantId: T.tenantId,
        practitionerId: null,
        startsAt: new Date(start.getTime() - 3_600_000),
        endsAt: new Date(start.getTime() + 3_600_000),
        reason: "Feriado",
        createdById: T.userId,
      },
    });
    const replay = await submitPublicBooking(input({ slot: h.slot, key: h.key }));
    expect(replay).toEqual({ ok: false, error: SLOT_BLOCKED_ERROR });
    expect((await db.booking.findUniqueOrThrow({ where: { id: h.bookingId } })).status).toBe("CANCELLED");
    expect(prefExpired(h.charge.preferenceId!)).toBe(true);
  });

  // ── PUB6 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF5-PUB6] prefetch (Next-Router-Prefetch / RSC / Sec-Purpose) → 204 sin efectos; un GET normal = POST", async () => {
    const h = await reserve();
    const before = mpCalls();
    const prefetches: Record<string, string>[] = [{ "Next-Router-Prefetch": "1" }, { RSC: "1" }, { "Sec-Purpose": "prefetch" }, { Purpose: "prefetch" }];
    for (const headers of prefetches) {
      const r = await pagar(h.bookingId, "GET", headers);
      expect(r.status).toBe(204);
      expect(r.headers.get("cache-control")).toBe("no-store");
    }
    expect(mpCalls()).toBe(before);
    expect(prefExpired(h.charge.preferenceId!)).toBe(false);
    // Ni siquiera gasta el tope de /pagar.
    expect([...rlHits.keys()].some((k) => k.startsWith("pub:pay:"))).toBe(false);

    const g = await pagar(h.bookingId, "GET");
    expect(g.status).toBe(303);
    expect(location(g)).toBe(h.initPoint);
  });

  it("[CF5-PUB6] tope por reserva: el 6.º /pagar en 10 min no llama a MP y no reabre (verify)", async () => {
    const h = await reserve();
    // Las páginas de regreso tienen su propio tope: agotarlo no le quita intentos a /pagar.
    rlHits.set(`pub:return:b:${h.bookingId}`, 99);
    for (let i = 0; i < 5; i++) expect(location(await pagar(h.bookingId))).toBe(h.initPoint);
    expect([...rlHits.keys()]).toContain(`pub:pay:b:${h.bookingId}`);
    const before = mpCalls();
    const sixth = await pagar(h.bookingId);
    expect(location(sixth)).toBe(`${APP}/booking/${h.bookingId}/failed?verify=1`);
    expect(mpCalls()).toBe(before);
  });

  it("[CF5-PUB6] el botón de las páginas apunta a /pagar (no al checkout) y su carga no llama a MP", async () => {
    const h = await reserve();
    const before = mpCalls();
    const retry = await loadPublicPayRetry(h.bookingId);
    expect(retry).toMatchObject({ kind: "retry", url: `/booking/${h.bookingId}/pagar` });
    expect(mpCalls()).toBe(before);
    // Fuera de la pasarela, /pagar no toca MP: «Elegir otro horario».
    await db.booking.update({ where: { id: h.bookingId }, data: { createdAt: new Date(Date.now() - PENDING_PUBLIC_HOLD_MS - 60_000) } });
    const r = await startPublicPayRetry(h.bookingId);
    expect(r).toMatchObject({ kind: "status", path: `/booking/${h.bookingId}/failed` });
    expect(mpCalls()).toBe(before);
  });

  // ── PUB7 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF5-PUB7] el endpoint de estado manda solo `blockedByPractitioner` (ni el motivo ni el payload del cobro)", async () => {
    const h = await reserve();
    const fresh = await getPublicBookingStatus(h.bookingId);
    expect(fresh?.onlineCharge).not.toHaveProperty("blockedByPractitioner");

    // Pago aprobado DESPUÉS de un bloqueo (el consumidor lo marca `flags.lapsed = "blocked"`): «Recibimos tu pago, pero…».
    await db.onlineCharge.update({
      where: { id: h.charge.id },
      data: { rawPayload: { attempts: [], flags: { lapsed: "blocked" }, payment: { payer: { email: "x@test.local" } } } },
    });
    const lapsed = await getPublicBookingStatus(h.bookingId);
    expect(lapsed?.onlineCharge).toMatchObject({ blockedByPractitioner: true });
    const keys = Object.keys(lapsed!.onlineCharge!).sort();
    expect(keys).toEqual(["amountCents", "blockedByPractitioner", "kind", "receipt", "remainingCents", "status"]);
    expect(JSON.stringify(lapsed)).not.toContain("x@test.local");

    // Anulada por el bloqueo (`slot_blocked`).
    const h2 = await reserve();
    await db.onlineCharge.update({
      where: { id: h2.charge.id },
      data: { status: "CANCELLED", cancelledAt: new Date(), cancelReason: "slot_blocked" },
    });
    await db.booking.update({ where: { id: h2.bookingId }, data: { status: "CANCELLED" } });
    const cancelled = await getPublicBookingStatus(h2.bookingId);
    expect(cancelled?.onlineCharge).toMatchObject({ status: "CANCELLED", blockedByPractitioner: true });
    expect(JSON.stringify(cancelled)).not.toContain("slot_blocked");
  });
});
