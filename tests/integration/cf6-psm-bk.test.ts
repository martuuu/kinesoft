/**
 * [CF6-PSM-BK1..4] CF6b · PSM-T (W1) → PSM-BK (W2b, única dueña de `lib/bookings.ts`, `lib/bookings-core.ts` y
 * `lib/payment-links.ts`) · el cobro a mano y el link del equipo de un turno de plan con la seña del plan (ADR-052). Diseño:
 * `wip-20/cf6-design-psm.md` §B.3 C-PSM6, C-PSM7, C-PSM14, C-PSM15, §B.6 y enmiendas P0-8 / P0-17 (literales abajo).
 *
 * C-PSM14 (extracto literal): «Las que hoy lo hacen y tienen que ver las dos fuentes: `planMoneyByProgramInTx`, el cobro a mano
 * (`lib/bookings.ts:2365-2375`) y `planCovered` del webhook». P0-8: «`bookings.ts:2377` (`planAllocatedCents`) y `:2384`
 * (`planCreditCents`, que además suma la seña PAID a mano como fuente acreditable)».
 * C-PSM7 (literal): «Con `programId != null` no se ofrece DEPOSIT: ni en `decidePortalBookingPayment`, ni en el link del equipo
 * (`purpose: DEPOSIT` se rechaza con copy). Vale para todos los planes, con foto o sin ella. El pago del turno entero
 * (REST/FULL) sigue según `planPaymentMode`. …»
 * C-PSM15 (extracto): «`toggleBilling` (marcar a mano): ≤ 11 + 1 (`as1c-cobros:272`); C-PSM14 en `bookings.ts:2367-2389` es la
 * MISMA sentencia (+0)» (B.0.5).
 *
 *   [CF6-PSM-BK1] cobrar a mano un turno de plan con la seña cobrada y sin asignar (crédito) → «El plan tiene $X a favor:
 *                 aplicalo antes de cobrar.» (`PLAN_COLLECT_COPY.creditAvailable`) y el turno sigue UNPAID.
 *   [CF6-PSM-BK2] desmarcar (o cambiar el medio de) un turno «Pagado con el plan» por la seña → rechazo con copy NEUTRO (no
 *                 dice «Mercado Pago»: la plata entró en el consultorio) y el turno sigue PAID.
 *   [CF6-PSM-BK3] link DEPOSIT del equipo para un turno de plan → rechazo y 0 cobros; el mismo pedido para un turno suelto sí
 *                 crea el link (control: el rechazo es por el plan, no por la cuenta).
 *   [CF6-PSM-BK4] presupuesto: marcar a mano un turno de plan (sin crédito) sigue en ≤ 11 + 1 sentencias. GUARDA (`it`).
 *
 * PSM-BK (W2b): BK1 y BK3 dados vuelta; BK1b nuevo (el crédito resta lo asignado de la seña). BK2 lo dio vuelta INT-W2
 * con el copy neutro de `PLAN_COLLECT_COPY.coveredByPlan` (`lib/plan-payments-internal.ts`, handoff «PSM-BK → INT-W2»),
 * sin tocar aserciones.
 *
 * Símbolos REALES (`setBookingCopagoPaid`, `createPaymentLink`) con `getActor()` real y el MP falso; seña y asignaciones por
 * el owner. `PSM_T_SHOW=1` corre los `it.fails` como `it` para leer el motivo.
 */
import { vi, describe, it, expect, beforeAll, afterAll } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});
vi.mock("@/lib/rate-limit", () => ({
  rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }),
  rateLimitedMessage: () => "Demasiados intentos.",
}));

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { runWithRls } from "@/lib/rls";
import { setBookingCopagoPaid } from "@/lib/bookings";
import { createPaymentLink, getPaymentLinkSuggestions } from "@/lib/payment-links";
import { applyOnlineChargeToBookingInTx } from "@/lib/booking-copago-internal";
import { PLAN_COLLECT_COPY } from "@/lib/plan-payments-internal";
import { PLAN_BOOKING_NO_DEPOSIT_COPY } from "@/lib/portal-payments-logic";
import { measure } from "@/tests/helpers/query-counter";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import { connectFakeAccount, installFakeMp, type InstalledFakeMp } from "@/tests/helpers/mp-connect-fake";
import { addPlanSession } from "@/tests/helpers/plan-factory";
import {
  addPatient,
  addPractitioner,
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const itFails = process.env.PSM_T_SHOW === "1" ? it : it.fails;
const T_OUT = 180_000;
const DAY = 86_400_000;
const NOW_SQL = `(now() AT TIME ZONE 'UTC')`;
const CUOTA = 10_000_00;
const SENA = 20_000_00; // 20 % de 10 × $10.000
/** `as1c-cobros.test.ts` `BASELINE_MARK_STATEMENTS` (11) + 1 (el FOR UPDATE de T3-Z B3). */
const MARK_BUDGET = 12;

describe.skipIf(!RUN)("[CF6-PSM-BK] cobro a mano y link del equipo con la seña del plan (C-PSM7 / C-PSM14)", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let fake: InstalledFakeMp | null = null;
  let clinicRule: string;
  let seq = 0;

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db).catch(() => 0);
    T = await createEphemeralTenant(db, { vertical: "KINESIOLOGY", plan: "PRO" });
    await addPractitioner(db, T, "ASSISTANT");
    fake = installFakeMp({});
    await connectFakeAccount(db, T, {});
    clinicRule = `psmt-rule-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "PlanPolicyRule" (id, "tenantId", "practitionerId", "depositKind", "depositFixedCents", "depositPercentBps",
         "feeKind", "feeFixedCents", "feePercentBps", "feeOnNoShow", "feeOnLateCancel", "chargeViaMp", "effectiveFrom", "createdByUserId")
       VALUES ($1, $2, NULL, 'PERCENT', NULL, 2000, 'PERCENT', NULL, 10000, true, true, true, '2026-01-01 00:00:00'::timestamp, $3)`,
      clinicRule,
      T.tenantId,
      T.userId
    );
  }, T_OUT);
  afterAll(async () => {
    asAnonymous();
    fake?.uninstall();
    await T?.cleanup();
    await db?.$disconnect();
  }, T_OUT);

  // ── fixtures ────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Plan 10 × $10.000 con la foto y `bookings` turnos futuros (pasado mañana en adelante), en orden de fecha. */
  async function plan(bookings: number) {
    const patientId = await addPatient(db, T);
    const p = await db.treatmentProgram.create({
      data: {
        tenantId: T.tenantId,
        patientId,
        title: `Plan PSM-T ${uniqueSuffix()}`,
        totalSessions: 10,
        frequency: 1,
        startDate: new Date(),
        discipline: "KINESIOLOGY",
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        pricingMode: "PER_SESSION",
        pricePerSessionCents: CUOTA,
        planRuleId: clinicRule,
      },
      select: { id: true },
    });
    const bookingIds: string[] = [];
    for (let i = 1; i <= 10; i++) {
      seq += 1;
      const when = new Date(Date.now() + (i + 1) * DAY + seq * 60_000);
      const sessionId = await addPlanSession(db, p.id, { index: i, practitionerId: T.practitionerId, scheduledFor: when, priceCents: CUOTA });
      if (i > bookings) continue;
      const b = await db.booking.create({
        data: {
          tenantId: T.tenantId, patientId, practitionerId: T.practitionerId, serviceId: T.serviceId, scheduledFor: when, durationMin: 45,
          status: "CONFIRMED", copagoCents: CUOTA, pricedByPlan: true, programId: p.id, sessionId, idempotencyKey: randomUUID(),
        },
        select: { id: true },
      });
      bookingIds.push(b.id);
    }
    return { programId: p.id, patientId, bookingIds };
  }
  /** La seña del plan: PENDING, o cobrada a mano (efectivo). */
  async function deposit(p: { programId: string; patientId: string }, paid: boolean) {
    const id = `psmt-dep-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "PlanDeposit" (id, "tenantId", "programId", "patientId", "practitionerId", "planRuleId", "amountCents",
         "idempotencyKey", "createdByUserId", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, ${NOW_SQL})`,
      id, T.tenantId, p.programId, p.patientId, T.practitionerId, clinicRule, SENA, `plandep:${p.programId}`, T.userId
    );
    if (paid) {
      await db.$executeRawUnsafe(
        `UPDATE "PlanDeposit" SET status = 'PAID', "paidAt" = ${NOW_SQL}, "paidVia" = 'MANUAL', "paymentMethod" = 'CASH',
           "collectedById" = $2, "updatedAt" = ${NOW_SQL} WHERE id = $1`,
        id, T.userId
      );
    }
    return id;
  }
  async function allocPaid(p: { programId: string; patientId: string }, depositId: string, bookingId: string) {
    await db.$executeRawUnsafe(
      `INSERT INTO "OnlineChargeAllocation" (id, "tenantId", "depositId", "programId", "patientId", "bookingId", cents, "createdByUserId")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      `psmt-al-${uniqueSuffix()}`, T.tenantId, depositId, p.programId, p.patientId, bookingId, CUOTA, T.userId
    );
    await runWithRls(T.tenantId, (tx) => applyOnlineChargeToBookingInTx(tx, { tenantId: T.tenantId, bookingId, effect: "mark-paid", copagoBasisCents: null }));
  }
  const row = (id: string) => db.booking.findUniqueOrThrow({ where: { id } });
  const v = async (id: string) => (await row(id)).updatedAt.toISOString();

  // ── casos ───────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-PSM-BK1] cobrar a mano con la seña cobrada sin asignar → «El plan tiene $20.000 a favor: aplicalo antes de cobrar.»", async () => {
    const p = await plan(2);
    await deposit(p, true);
    asUser(T.userId);
    const r = await setBookingCopagoPaid(p.bookingIds[0], { paid: true, method: "CASH" }, await v(p.bookingIds[0]));
    asAnonymous();
    expect(r).toEqual({ ok: false, error: PLAN_COLLECT_COPY.creditAvailable(SENA) });
    expect(await row(p.bookingIds[0])).toMatchObject({ paymentStatus: "UNPAID", copagoCollectedById: null });
  }, T_OUT);

  it("[CF6-PSM-BK1b] PSM-BK: el crédito RESTA lo ya asignado de la seña (LEFT JOIN a las dos fuentes): $20.000 − $10.000 = $10.000 a favor", async () => {
    // Sin la resta por la fuente seña (el JOIN interno de antes), el crédito diría $20.000 con una cuota ya cubierta.
    const p = await plan(2);
    const d = await deposit(p, true);
    await allocPaid(p, d, p.bookingIds[0]);
    asUser(T.userId);
    const r = await setBookingCopagoPaid(p.bookingIds[1], { paid: true, method: "CASH" }, await v(p.bookingIds[1]));
    asAnonymous();
    expect(r).toEqual({ ok: false, error: PLAN_COLLECT_COPY.creditAvailable(SENA - CUOTA) });
    expect(await row(p.bookingIds[1])).toMatchObject({ paymentStatus: "UNPAID", copagoCollectedById: null });
  }, T_OUT);

  it("[CF6-PSM-BK2] desmarcar o cambiar el medio de un turno «Pagado con el plan» por la seña → rechazo con copy neutro", async () => {
    const p = await plan(2);
    const d = await deposit(p, true);
    await allocPaid(p, d, p.bookingIds[0]);
    const before = await row(p.bookingIds[0]);
    expect(before.paymentStatus).toBe("PAID");
    asUser(T.userId);
    const unmark = await setBookingCopagoPaid(p.bookingIds[0], { paid: false }, before.updatedAt.toISOString());
    const change = await setBookingCopagoPaid(p.bookingIds[0], { paid: true, method: "TRANSFER" }, before.updatedAt.toISOString());
    asAnonymous();
    for (const r of [unmark, change]) {
      expect(r).toMatchObject({ ok: false });
      const error = (r as { error?: string }).error ?? "";
      expect(error).toMatch(/plan/i);
      expect(error).not.toMatch(/Mercado Pago/);
    }
    expect(await row(p.bookingIds[0])).toMatchObject({ paymentStatus: "PAID", copagoPaymentMethod: before.copagoPaymentMethod, onlineDepositCents: CUOTA });
  }, T_OUT);

  it("[CF6-PSM-BK3] link DEPOSIT del equipo para un turno de plan → rechazo y 0 cobros (un turno suelto sí lo crea)", async () => {
    const p = await plan(1);
    const loose = await db.booking.create({
      data: {
        tenantId: T.tenantId, patientId: p.patientId, practitionerId: T.practitionerId, serviceId: T.serviceId,
        scheduledFor: new Date(Date.now() + 20 * DAY + ++seq * 60_000), durationMin: 45, status: "CONFIRMED", copagoCents: CUOTA,
        idempotencyKey: randomUUID(),
      },
      select: { id: true },
    });
    const link = (bookingId: string) =>
      createPaymentLink({
        patientId: p.patientId,
        bookingId,
        practitionerId: T.practitionerId,
        purpose: "DEPOSIT",
        amountCents: 3_000_00,
        concept: "Seña del turno",
        idempotencyKey: randomUUID(),
      });
    asUser(T.userId);
    const control = await link(loose.id);
    const r = await link(p.bookingIds[0]);
    asAnonymous();
    expect(control).toMatchObject({ ok: true });
    expect(r).toMatchObject({ ok: false });
    expect((r as { error?: string }).error ?? "").not.toBe("");
    // PSM-BK: el copy es el de K2 (C-PSM7 no fija el texto; default de PSM-K2).
    expect(r).toEqual({ ok: false, error: PLAN_BOOKING_NO_DEPOSIT_COPY });
    expect(await db.onlineCharge.count({ where: { tenantId: T.tenantId, bookingId: p.bookingIds[0] } })).toBe(0);
  }, T_OUT);

  it("[CF6-PSM-ZF1-12] ZB-7: «¿Cuánto?» del link sabe si el turno admite «Otro monto» (`canDeposit`): un turno de plan no", async () => {
    const p = await plan(1);
    const loose = await db.booking.create({
      data: {
        tenantId: T.tenantId, patientId: p.patientId, practitionerId: T.practitionerId, serviceId: T.serviceId,
        scheduledFor: new Date(Date.now() + 21 * DAY + ++seq * 60_000), durationMin: 45, status: "CONFIRMED", copagoCents: CUOTA,
        idempotencyKey: randomUUID(),
      },
      select: { id: true },
    });
    asUser(T.userId);
    const ofPlan = await getPaymentLinkSuggestions({ bookingId: p.bookingIds[0] });
    const ofLoose = await getPaymentLinkSuggestions({ bookingId: loose.id });
    asAnonymous();
    expect(ofPlan).toMatchObject({ ok: true, data: { canDeposit: false } });
    expect(ofLoose).toMatchObject({ ok: true, data: { canDeposit: true } });
  }, T_OUT);

  it("[CF6-PSM-BK4] presupuesto: marcar a mano un turno de plan sin crédito sigue en ≤ 11 + 1 sentencias. GUARDA", async () => {
    const p = await plan(1);
    await deposit(p, false); // seña PENDING: no es crédito
    asUser(T.userId);
    const { result, m } = await measure(() => setBookingCopagoPaid(p.bookingIds[0], { paid: true, method: "CASH" }, undefined));
    asAnonymous();
    console.log(`[CF6-PSM-BK4] setBookingCopagoPaid (marcar, turno de plan, seña PENDING): ${m.statements} sentencias, ${m.transactions} tx`);
    expect(result).toMatchObject({ ok: true });
    expect(m.statements).toBeLessThanOrEqual(MARK_BUDGET);
    expect(m.transactions).toBe(1);
  }, T_OUT);
});
