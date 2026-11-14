/**
 * [AUS-BK1..12] · BC3 (cargos por ausencia), suite escrita en W1 por AUS-T para que la implemente AUS-BK en W2
 * (`lib/bookings.ts`, `lib/bookings-core.ts`, `lib/booking-force-flags.ts`, `lib/bookings-types.ts`) con el núcleo de
 * AUS-FEE (`lib/booking-fees-internal.ts`). Diseño: `wip-20/bc-design-aus.md` C-AUS3 (pregunta del staff), C-AUS7
 * (reactivar), C-AUS9 (`toggleBilling` / `deleteBooking`, +0 sentencias) y el rastro de cierre de M33.
 *
 * NACEN `it.fails`: hoy el drawer y Recepción marcan Ausente / cancelan sin preguntar, no estampan el rastro STAFF,
 * reactivar no toca el cargo y `deleteBooking` choca con la FK RESTRICT del cargo (23503 → 500). El integrador de W2 los
 * da vuelta (`it.fails` → `it`) cuando AUS-BK y AUS-FEE estén; nunca se borran.
 *
 * Firmas que la suite fija (handoff «AUS-T (W1) → AUS-BK / AUS-FEE»):
 *   - `setBookingStatus(id, status, expectedUpdatedAt, { fee })` y `markReceptionAction(id, "ausente", expected, { fee })`
 *     con `fee = { decision: "charge" | "skip", quoteCents }` (sin `fee` y con multa aplicable → `feePrompt`);
 *   - `UpdateBookingResult.feePrompt = { kind: "NO_SHOW" | "LATE_CANCEL", quoteCents, depositAppliedCents, owedCents }`
 *     con `ok: false` y 0 filas tocadas (patrón `intervalCap`);
 *   - audits `booking_fee.generate` (entityId = cargo) y `booking_fee.skip` (entityId = turno), solo ids y centavos.
 *
 * Actions reales contra Postgres en los 3 roles (`test:integration`, `:owner`, `:service`). Se mockean la sesión de
 * Supabase y `next/cache` (integration-setup) y, para contar sentencias, el cliente de `@/lib/db` (query-counter).
 * Reglas, cargos y cobros se siembran por SQL con el owner (molde `aus-mig`); el `cleanup()` de la factory los limpia.
 */
import { vi, describe, it, expect, beforeAll, afterAll } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

import { randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { deleteBooking, markReceptionAction, setBookingCopagoPaid, setBookingStatus } from "@/lib/bookings";
import type { ForceFlags } from "@/lib/booking-force-flags";
import { measure } from "@/tests/helpers/query-counter";
import { addPatient, addPractitioner, createEphemeralTenant, ownerClient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";

const RUN = process.env.INTEGRATION === "1";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const FEE = 5_000_00;
const CANCEL_WINDOW_MIN = 24 * 60;
const NOW_SQL = `(now() AT TIME ZONE 'UTC')`;
/** C-AUS7 literal. */
const REACTIVATE_PAID = /Anulá el cobro del cargo antes de reactivar/;

type FeeDecision = { decision: "charge" | "skip"; quoteCents: number };
/** `ForceFlags` todavía no tiene `fee` (lo suma AUS-BK): el cast se va cuando el tipo exista. */
const withFee = (fee: FeeDecision) => ({ fee }) as unknown as ForceFlags;
/** Lo mismo para el 4.º argumento de `markReceptionAction` (hoy no existe y se ignora). */
type ReceptionWithFee = (id: string, action: "ausente", expected: string, extra?: { fee: FeeDecision }) => ReturnType<typeof markReceptionAction>;
const markReception = markReceptionAction as unknown as ReceptionWithFee;

describe.skipIf(!RUN)("[AUS-BK] la pregunta del cargo al marcar Ausente o cancelar tarde (C-AUS3/7/9)", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let assistant: { userId: string; practitionerId: string };
  let pat: string;
  let ruleId: string;
  let acc: string;
  let slot = 0;

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
    assistant = await addPractitioner(db, T, "ASSISTANT");
    pat = await addPatient(db, T, { firstName: "Ana", lastName: "Pérez" });
    await db.tenant.update({ where: { id: T.tenantId }, data: { portalCancelMinMinutes: CANCEL_WINDOW_MIN } });
    // Multa del consultorio: $5.000 fija, por ausente y por tardía, sin MP (sin link: la suite mira el turno y el cargo).
    ruleId = `ausbk-rule-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "AbsenceFeeRule" (id, "tenantId", "practitionerId", active, "amountKind", "fixedCents", "percentBps",
         "onNoShow", "onLateCancel", "chargeViaMp", "effectiveFrom", "effectiveTo", "createdByUserId")
       VALUES ($1, $2, NULL, true, 'FIXED', $3, NULL, true, true, false, '2026-01-01 00:00:00'::timestamp, NULL, $4)`,
      ruleId,
      T.tenantId,
      FEE,
      T.userId
    );
    acc = `ausbk-acc-${uniqueSuffix()}`;
    await db.$executeRaw`
      INSERT INTO "MpAccount" (id, "tenantId", "practitionerId", kind, "mpUserId", "liveMode", "webhookRef", "linksDelegated",
        status, "connectedByUserId", "connectedAt", "updatedAt")
      VALUES (${acc}, ${T.tenantId}, ${T.practitionerId}, 'PRACTITIONER'::"MpAccountKind", '123456789', false,
        ${randomBytes(16).toString("base64url")}, true, 'ACTIVE'::"MpAccountStatus", ${T.userId},
        now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
  });

  afterAll(async () => {
    await T?.cleanup();
    await db?.$disconnect();
  });

  // ── fixtures ────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Turno CONFIRMED (por default de hace 1 h: se puede marcar Ausente). `in` = desde ahora (negativo = pasado). */
  async function seed(o: { inMs?: number; patientId?: string | null } = {}) {
    slot += 1;
    return db.booking.create({
      data: {
        tenantId: T.tenantId,
        patientId: o.patientId === undefined ? pat : o.patientId,
        guestName: o.patientId === null ? "Invitada" : undefined,
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        scheduledFor: new Date(Date.now() + (o.inMs ?? -HOUR) + slot * 60_000),
        durationMin: 45,
        status: "CONFIRMED",
        idempotencyKey: randomUUID(),
      },
    });
  }
  /** Turno ya cerrado (NO_SHOW) por un UPDATE como el viejo (el trigger estampa la hora; fuente UNKNOWN). */
  async function closedNoShow() {
    const b = await seed();
    await db.$executeRawUnsafe(`UPDATE "Booking" SET status = 'NO_SHOW' WHERE id = $1`, b.id);
    return db.booking.findUniqueOrThrow({ where: { id: b.id } });
  }
  /** Cargo como lo deja `createFeeInTx` (PENDING) o ya cobrado a mano. */
  async function insertFee(bookingId: string, o: { paid?: boolean } = {}) {
    const id = `ausbk-fee-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "BookingFee" (id, "tenantId", "bookingId", "patientId", "practitionerId", kind, "ruleId", "amountCents",
         "depositAppliedCents", status, origin, "idempotencyKey", "createdByUserId", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, 'NO_SHOW', $6, $7, 0, 'PENDING', 'STAFF', $8, $9, ${NOW_SQL})`,
      id,
      T.tenantId,
      bookingId,
      pat,
      T.practitionerId,
      ruleId,
      FEE,
      `fee:${randomUUID()}`,
      T.userId
    );
    if (o.paid) {
      await db.$executeRawUnsafe(
        `UPDATE "BookingFee" SET status = 'PAID', "paidAt" = ${NOW_SQL}, "paidVia" = 'MANUAL', "paymentMethod" = 'CASH',
           "collectedById" = $2, "updatedAt" = ${NOW_SQL} WHERE id = $1`,
        id,
        T.userId
      );
    }
    return id;
  }
  const row = (id: string) => db.booking.findUniqueOrThrow({ where: { id } });
  const fees = (bookingId: string) => db.bookingFee.findMany({ where: { tenantId: T.tenantId, bookingId } });
  const audits = (entityId: string, action: string) => db.auditEvent.findMany({ where: { tenantId: T.tenantId, entityId, action } });
  const v = (d: Date) => d.toISOString();
  /** Foto de todo lo que una pregunta sin decisión NO puede escribir. */
  async function untouched(id: string) {
    const b = await row(id);
    return {
      status: b.status,
      updatedAt: +b.updatedAt,
      fees: (await fees(id)).length,
      audits: await db.auditEvent.count({ where: { tenantId: T.tenantId, entityId: id } }),
    };
  }

  // ── la pregunta (feePrompt) ─────────────────────────────────────────────────────────────────────────────────────

  it.fails("[AUS-BK1] marcar Ausente con multa y sin decisión → `feePrompt` con la cotización, 0 filas tocadas", async () => {
    const b = await seed();
    const before = await untouched(b.id);
    asUser(T.userId);
    const r = await setBookingStatus(b.id, "NO_SHOW", v(b.updatedAt));
    expect(r).toMatchObject({ ok: false, feePrompt: { kind: "NO_SHOW", quoteCents: FEE, depositAppliedCents: 0, owedCents: FEE } });
    expect(await untouched(b.id)).toEqual(before);
  });

  it.fails("[AUS-BK2] cancelar TARDE (dentro de las 24 h del plazo efectivo) → `feePrompt` LATE_CANCEL, sin escribir", async () => {
    const b = await seed({ inMs: 2 * HOUR });
    const before = await untouched(b.id);
    asUser(T.userId);
    const r = await setBookingStatus(b.id, "CANCELLED", v(b.updatedAt));
    expect(r).toMatchObject({ ok: false, feePrompt: { kind: "LATE_CANCEL", quoteCents: FEE } });
    expect(await untouched(b.id)).toEqual(before);
  });

  it.fails("[AUS-BK3] la Secretaria contesta «Cobrar»: NO_SHOW + cargo PENDING de origen STAFF + audit sin PHI", async () => {
    const b = await seed();
    asUser(assistant.userId);
    const r = await setBookingStatus(b.id, "NO_SHOW", v(b.updatedAt), withFee({ decision: "charge", quoteCents: FEE }));
    expect(r).toMatchObject({ ok: true });
    const after = await row(b.id);
    expect(after.status).toBe("NO_SHOW");
    const [fee, ...rest] = await fees(b.id);
    expect(rest).toHaveLength(0);
    expect(fee).toMatchObject({
      kind: "NO_SHOW",
      status: "PENDING",
      origin: "STAFF",
      amountCents: FEE,
      depositAppliedCents: 0,
      patientId: pat,
      practitionerId: T.practitionerId,
      ruleId,
      createdByUserId: assistant.userId,
    });
    const a = await audits(fee.id, "booking_fee.generate");
    expect(a).toHaveLength(1);
    expect(a[0].actorId).toBe(assistant.userId);
    // C-AUS8: solo ids y centavos (ni nombre, ni servicio, ni profesional).
    expect(JSON.stringify(a[0].payload)).not.toMatch(/Ana|Pérez|Kine|Sesión/);
  });

  it.fails("[AUS-BK4] «No cobrar» (o cerrar el diálogo): NO_SHOW sin cargo + audit `booking_fee.skip`", async () => {
    const b = await seed();
    asUser(T.userId);
    const r = await setBookingStatus(b.id, "NO_SHOW", v(b.updatedAt), withFee({ decision: "skip", quoteCents: FEE }));
    expect(r).toMatchObject({ ok: true });
    expect((await row(b.id)).status).toBe("NO_SHOW");
    expect(await fees(b.id)).toHaveLength(0);
    expect(await audits(b.id, "booking_fee.skip")).toHaveLength(1);
  });

  it.fails("[AUS-BK5] la cotización cambió entre la pregunta y la respuesta → vuelve a preguntar, sin escribir", async () => {
    const b = await seed();
    const before = await untouched(b.id);
    asUser(T.userId);
    const r = await setBookingStatus(b.id, "NO_SHOW", v(b.updatedAt), withFee({ decision: "charge", quoteCents: FEE - 1_000_00 }));
    expect(r).toMatchObject({ ok: false, feePrompt: { kind: "NO_SHOW", quoteCents: FEE } });
    expect(await untouched(b.id)).toEqual(before);
  });

  it.fails("[AUS-BK6] cancelar a tiempo y el invitado no preguntan; el rastro queda STAFF + quién canceló", async () => {
    asUser(T.userId);
    const onTime = await seed({ inMs: 5 * DAY });
    const r = await setBookingStatus(onTime.id, "CANCELLED", v(onTime.updatedAt));
    expect(r).toMatchObject({ ok: true });
    expect(r).not.toHaveProperty("feePrompt");
    const guest = await seed({ patientId: null });
    const g = await setBookingStatus(guest.id, "NO_SHOW", v(guest.updatedAt));
    expect(g).toMatchObject({ ok: true });
    expect(g).not.toHaveProperty("feePrompt");
    expect(await fees(onTime.id)).toHaveLength(0);
    expect(await row(onTime.id)).toMatchObject({ status: "CANCELLED", cancelSource: "STAFF", cancelledByUserId: T.userId });
  });

  // ── reactivar (C-AUS7) ──────────────────────────────────────────────────────────────────────────────────────────

  it.fails("[AUS-BK7] reactivar un turno con cargo PENDING lo perdona (`reactivated`) y limpia el rastro", async () => {
    const b = await closedNoShow();
    const feeId = await insertFee(b.id);
    asUser(T.userId);
    const r = await setBookingStatus(b.id, "COMPLETED", v(b.updatedAt));
    expect(r).toMatchObject({ ok: true });
    expect(await row(b.id)).toMatchObject({ status: "COMPLETED", noShowAt: null, noShowByUserId: null, cancelSource: null });
    const fee = await db.bookingFee.findUniqueOrThrow({ where: { id: feeId } });
    expect(fee).toMatchObject({ status: "WAIVED", waiveReason: "reactivated", waivedByUserId: T.userId, paidVia: null, paidAt: null });
  });

  it.fails("[AUS-BK8] reactivar con el cargo cobrado a mano → «Anulá el cobro del cargo antes de reactivar», nada cambia", async () => {
    const b = await closedNoShow();
    const feeId = await insertFee(b.id, { paid: true });
    asUser(T.userId);
    const r = await setBookingStatus(b.id, "COMPLETED", v(b.updatedAt));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatch(REACTIVATE_PAID);
    expect((await row(b.id)).status).toBe("NO_SHOW");
    expect((await db.bookingFee.findUniqueOrThrow({ where: { id: feeId } })).status).toBe("PAID");
  });

  // ── toggleBilling y deleteBooking (C-AUS9, +0 sentencias) ───────────────────────────────────────────────────────

  it.fails("[AUS-BK9] `toggleBilling` rechaza el copago de un turno con cargo vivo (misma sentencia, +0)", async () => {
    const b = await closedNoShow();
    await insertFee(b.id);
    asUser(T.userId);
    const r = await setBookingCopagoPaid(b.id, { paid: true, method: "CASH" }, v(b.updatedAt));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatch(/cargo/i);
    expect((await row(b.id)).paymentStatus).toBe("UNPAID");
  });

  it.fails("[AUS-BK10] `deleteBooking` con cargo → `has-fee` legible (no 500), en la MISMA sentencia que los cobros (+0)", async () => {
    asUser(T.userId);
    // Control: un turno con un cobro online sale por `has-online-charge` con N sentencias.
    const ctl = await closedNoShow();
    await db.$executeRaw`
      INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId", "bookingId",
        "amountCents", currency, concept, "publicToken", "createdByUserId", "expiresAt", "idempotencyKey", "createdAt", "updatedAt")
      VALUES (${`ausbk-oc-${uniqueSuffix()}`}, ${T.tenantId}, 'LINK'::"OnlineChargeOrigin", 'DEPOSIT'::"OnlineChargeKind",
        'ACTIVE'::"OnlineChargeStatus", ${acc}, ${T.practitionerId}, ${pat}, ${ctl.id}, 100000, 'ARS', 'Seña',
        ${randomBytes(16).toString("base64url")}, ${T.userId}, (now() AT TIME ZONE 'UTC') + interval '1 day',
        ${`ausbk:${randomUUID()}`}, now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
    const m0 = await measure(() => deleteBooking(ctl.id, v(ctl.updatedAt)));
    expect(m0.result.ok).toBe(false);

    const b = await closedNoShow();
    await insertFee(b.id);
    const m1 = await measure(() => deleteBooking(b.id, v(b.updatedAt)));
    expect(m1.result.ok).toBe(false);
    if (m1.result.ok) return;
    expect(m1.result.error).toMatch(/cargo/i);
    expect(m1.m.statements).toBe(m0.m.statements);
    expect(await db.booking.count({ where: { id: b.id } })).toBe(1);
  });

  // ── rastro STAFF y Recepción ────────────────────────────────────────────────────────────────────────────────────

  it.fails("[AUS-BK11] rastro STAFF: NO_SHOW deja `noShowByUserId` (hora de la base); CANCELLED deja STAFF + quién", async () => {
    asUser(assistant.userId);
    const b = await seed();
    const r = await setBookingStatus(b.id, "NO_SHOW", v(b.updatedAt), withFee({ decision: "skip", quoteCents: FEE }));
    expect(r).toMatchObject({ ok: true });
    const ns = await row(b.id);
    expect(ns).toMatchObject({ status: "NO_SHOW", noShowByUserId: assistant.userId, cancelSource: null });
    expect(ns.noShowAt).toBeInstanceOf(Date);
    const c = await seed({ inMs: 5 * DAY });
    const rc = await setBookingStatus(c.id, "CANCELLED", v(c.updatedAt));
    expect(rc).toMatchObject({ ok: true });
    const cx = await row(c.id);
    expect(cx).toMatchObject({ status: "CANCELLED", cancelSource: "STAFF", cancelledByUserId: assistant.userId });
    expect(cx.cancelledAt).toBeInstanceOf(Date);
  });

  it.fails("[AUS-BK12] Recepción «Ausente» sigue el mismo flujo: pregunta, «Cobrar» crea el cargo y estampa quién", async () => {
    const b = await seed();
    const before = await untouched(b.id);
    asUser(assistant.userId);
    const q = await markReception(b.id, "ausente", v(b.updatedAt));
    expect(q).toMatchObject({ ok: false, feePrompt: { kind: "NO_SHOW", quoteCents: FEE } });
    expect(await untouched(b.id)).toEqual(before);
    const r = await markReception(b.id, "ausente", v(b.updatedAt), { fee: { decision: "charge", quoteCents: FEE } });
    expect(r).toMatchObject({ ok: true });
    expect(await row(b.id)).toMatchObject({ status: "NO_SHOW", noShowByUserId: assistant.userId });
    expect(await fees(b.id)).toMatchObject([{ status: "PENDING", origin: "STAFF", createdByUserId: assistant.userId }]);
  });
});
