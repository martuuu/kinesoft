/**
 * [CF6-PSM-PAYR1..6] CF6b · PSM-PAYR (W2b) · lecturas y link del plan con la seña y los cargos (ADR-052; diseño
 * `wip-20/cf6-design-psm.md` P0-12, C-PSM5, C-PSM6, C-PSM9, C-PSM13, C-PSM15; PAY6 de §B.6).
 *
 * C-PSM5 (extracto literal): «Es un pago del plan de M28 (`OnlineCharge.programId`) por `min(seña, falta pagar)`, con concepto
 * «Seña del plan» (sin título ni servicio). … El equipo genera el link siempre.»
 * C-PSM6 (extracto literal): «`planMoneyByProgramInTx` (única fuente) suma la seña PAID a mano como fuente acreditable y devuelve
 * además `deposit` (estado, monto, vía) y `feesOwedCents` en la misma sentencia. `planBalance` y `planPaymentView` no suman
 * ningún término por la seña.»
 * C-PSM9 (extracto literal): «Suma al saldo como `feesOwedCents` (Σ de los PENDING de turnos del plan). «Debe del plan» = «Falta
 * pagar» + cargos pendientes. Un cargo cobrado no es «Pagado» del plan.»
 * C-PSM15 (extracto literal): «Los rótulos «Pagado con el plan» y «Parte paga con el plan $X» los arma el server en lecturas
 * diferidas.»
 *
 *   [CF6-PSM-PAYR1] la action del equipo (`createPlanPaymentLink({ purpose: "deposit" })`): concepto «Seña del plan» por la
 *                   seña; audit `paymentLink.create` con `purpose: "deposit"` y sin concepto, título ni servicio; con falta
 *                   pagar menor que la seña, pide lo que falta.
 *   [CF6-PSM-PAYR2] rechazos de la action con copy: sin seña PENDING → `PLAN_DEPOSIT_COPY.block["not-pending"]` y 0 cobros;
 *                   `purpose` desconocido → «inválido» (zod estricto); sin `purpose`, el link del saldo de siempre.
 *   [CF6-PSM-PAYR3] `balanceOf` (lectura del plan): la seña PENDING con lo pedido = min(seña, falta), los cargos PENDING en
 *                   `feesOwedCents`, «Debe del plan» = falta + cargos; un cargo COBRADO no suma a «Pagado» ni a «Debe».
 *   [CF6-PSM-PAYR4] panel «Pagos del plan»: la seña (estado, monto, vía, lo pedido, `updatedAt` de la fila, rótulo del server,
 *                   banderas) y `feesOwedCents`; cobrada a mano y aplicada → turnos con el rótulo del server «Pagado con el
 *                   plan» (la seña es crédito del plan) y «Anular cobro» disponible.
 *   [CF6-PSM-PAYR5] panel con falta pagar menor que la seña: pide lo que falta y NO ofrece «Cobrar seña» (D-INT-W1-1:
 *                   `collectCovered`), pero sí el link por lo que falta.
 *   [CF6-PSM-PAYR6] «Perdonar seña» solo el responsable o el Titular (D-CF6-B11): la Secretaría cobra pero no perdona; un
 *                   plan sin seña da `deposit: null` en el panel y en el saldo.
 *
 * Por qué una suite aparte: `cf6-psm-pay.test.ts` es de PSM-PAY (W2a). `[CF6-PSM-PAY6]` de esa suite queda verde con este
 * código (handoff PSM-PAYR → INT-W2 para darlo vuelta).
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }),
  rateLimitedMessage: () => "Demasiados intentos.",
}));

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { POST } from "@/app/api/webhooks/mercadopago/route";
import { setBookingCopagoPaid } from "@/lib/bookings";
import { applyPlanCredit, createPlanPaymentLink } from "@/lib/plan-payments";
import { getPlanPaymentPanel } from "@/lib/plan-payments-staff";
import { PLAN_DEPOSIT_COPY } from "@/lib/plan-deposit-types";
import { PLAN_DEPOSIT_PANEL_COPY } from "@/lib/plan-payments-staff-types";
import { PAYMENT_LINK_EXTRA_COPY } from "@/lib/payment-links-logic";
import { ONLINE_PAYMENTS_AUDIT } from "@/lib/online-payments-types";
import { balanceOf, loadPlansInTx } from "@/lib/plans-read-internal";
import { formatARS } from "@/lib/format";
import { runWithRls } from "@/lib/rls";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import { connectFakeAccount, installFakeMp, resetFakeMp, type InstalledFakeMp } from "@/tests/helpers/mp-connect-fake";
import { addPlanSession } from "@/tests/helpers/plan-factory";
import {
  addPatient,
  addStaff,
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const T_OUT = 240_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW_SQL = `(now() AT TIME ZONE 'UTC')`;
const CUOTA = 10_000_00;
const SENA = 20_000_00; // 20 % de 10 × $10.000

describe.skipIf(!RUN)("[CF6-PSM-PAYR] lecturas y link del plan con la seña y los cargos (P0-12, C-PSM5/6/9/15)", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let fake: InstalledFakeMp | null = null;
  let clinicRule: string;
  let seq = 0;

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db).catch(() => 0);
  }, T_OUT);
  afterAll(async () => {
    await db?.$disconnect();
  });
  beforeEach(async () => {
    resetFakeMp();
    T = await createEphemeralTenant(db, { vertical: "KINESIOLOGY", plan: "PRO" });
    await connectFakeAccount(db, T, {});
    fake = installFakeMp({ webhook: POST, reset: false });
    clinicRule = await rule({ deposit: { kind: "PERCENT", bps: 2000 } });
    asUser(T.userId);
  }, T_OUT);
  afterEach(async () => {
    asAnonymous();
    fake?.uninstall();
    fake = null;
    await T?.cleanup();
  }, T_OUT);

  // ── fixtures (molde de `cf6-psm-pay.test.ts`) ───────────────────────────────────────────────────────────────────

  async function rule(o: { deposit: { kind: "PERCENT"; bps: number } | { kind: "FIXED"; cents: number }; closed?: boolean }): Promise<string> {
    const id = `psmr-rule-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "PlanPolicyRule" (id, "tenantId", "practitionerId", "depositKind", "depositFixedCents", "depositPercentBps",
         "feeKind", "feeFixedCents", "feePercentBps", "feeOnNoShow", "feeOnLateCancel", "chargeViaMp", "effectiveFrom", "effectiveTo", "createdByUserId")
       VALUES ($1, $2, NULL, $3, $4, $5, 'PERCENT', NULL, 10000, true, true, true, '2026-01-01 00:00:00'::timestamp, $6::timestamp, $7)`,
      id,
      T.tenantId,
      o.deposit.kind,
      o.deposit.kind === "FIXED" ? o.deposit.cents : null,
      o.deposit.kind === "PERCENT" ? o.deposit.bps : null,
      o.closed ? "2026-02-01 00:00:00" : null,
      T.userId
    );
    return id;
  }
  /** Plan PER_SESSION de `sessions` × $10.000 con la foto; `bookings` turnos futuros CONFIRMED. */
  async function plan(o: { sessions?: number; bookings?: number; planRuleId?: string | null } = {}) {
    const n = o.sessions ?? 10;
    const patientId = await addPatient(db, T);
    const p = await db.treatmentProgram.create({
      data: {
        tenantId: T.tenantId, patientId, title: `Plan PSMR secreto ${uniqueSuffix()}`, totalSessions: n, frequency: 1, startDate: new Date(),
        discipline: "KINESIOLOGY", practitionerId: T.practitionerId, serviceId: T.serviceId, pricingMode: "PER_SESSION",
        pricePerSessionCents: CUOTA, planRuleId: o.planRuleId === undefined ? clinicRule : o.planRuleId,
      },
      select: { id: true },
    });
    const bookingIds: string[] = [];
    for (let i = 1; i <= n; i++) {
      seq += 1;
      const when = new Date(Date.now() + (i + 1) * DAY + seq * 60_000);
      const sessionId = await addPlanSession(db, p.id, { index: i, practitionerId: T.practitionerId, scheduledFor: when, priceCents: CUOTA });
      if (i > (o.bookings ?? 0)) continue;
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
  async function deposit(p: { programId: string; patientId: string }, o: { paid?: boolean; amount?: number; planRuleId?: string } = {}) {
    const live = await db.planDeposit.findFirst({ where: { programId: p.programId, status: { in: ["PENDING", "PAID"] } }, select: { id: true } });
    const id = live?.id ?? `psmr-dep-${uniqueSuffix()}`;
    if (!live) {
      await db.$executeRawUnsafe(
        `INSERT INTO "PlanDeposit" (id, "tenantId", "programId", "patientId", "practitionerId", "planRuleId", "amountCents",
           "idempotencyKey", "createdByUserId", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, ${NOW_SQL})`,
        id, T.tenantId, p.programId, p.patientId, T.practitionerId, o.planRuleId ?? clinicRule, o.amount ?? SENA, `plandep:${p.programId}`, T.userId
      );
    }
    if (o.paid) {
      await db.$executeRawUnsafe(
        `UPDATE "PlanDeposit" SET status = 'PAID', "paidAt" = ${NOW_SQL}, "paidVia" = 'MANUAL', "paymentMethod" = 'CASH',
           "collectedById" = $2, "updatedAt" = ${NOW_SQL} WHERE id = $1 AND status = 'PENDING'`,
        id, T.userId
      );
    }
    return id;
  }
  /** Un turno de plan ausente (pasado) con su cargo de plan (`status`), como lo deja PSM-FEE. */
  async function planFee(p: { programId: string; patientId: string }, index: number, status: "PENDING" | "PAID") {
    const s = await db.session.findFirstOrThrow({ where: { programId: p.programId, index } });
    const b = await db.booking.create({
      data: {
        tenantId: T.tenantId, patientId: p.patientId, practitionerId: T.practitionerId, serviceId: T.serviceId,
        scheduledFor: new Date(Date.now() - (2 + index) * HOUR), durationMin: 45, status: "CONFIRMED", copagoCents: CUOTA, pricedByPlan: true,
        programId: p.programId, sessionId: s.id, idempotencyKey: randomUUID(),
      },
      select: { id: true },
    });
    await db.$executeRawUnsafe(`UPDATE "Booking" SET status = 'NO_SHOW', "noShowByUserId" = $2 WHERE id = $1`, b.id, T.userId);
    const id = `psmr-fee-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "BookingFee" (id, "tenantId", "bookingId", "patientId", "practitionerId", kind, "ruleId", "planRuleId", "amountCents",
         "depositAppliedCents", status, origin, "idempotencyKey", "createdByUserId", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, 'NO_SHOW', NULL, $6, $7, 0, 'PENDING', 'STAFF', $8, $9, ${NOW_SQL})`,
      id, T.tenantId, b.id, p.patientId, T.practitionerId, clinicRule, CUOTA, `fee:${randomUUID()}`, T.userId
    );
    if (status === "PAID") {
      await db.$executeRawUnsafe(
        `UPDATE "BookingFee" SET status = 'PAID', "paidAt" = ${NOW_SQL}, "paidVia" = 'MANUAL', "paymentMethod" = 'CASH',
           "collectedById" = $2, "updatedAt" = ${NOW_SQL} WHERE id = $1`,
        id, T.userId
      );
    }
    return id;
  }
  const loadBalance = async (programId: string) => {
    const [raw] = await runWithRls(T.tenantId, (tx) => loadPlansInTx(tx, T.tenantId, { id: programId }, { money: true }));
    return balanceOf(raw);
  };
  const panelOf = async (programId: string) => {
    const r = await getPlanPaymentPanel({ programId });
    if (!r.ok) throw new Error(`getPlanPaymentPanel: ${r.error}`);
    return r.data;
  };
  /** «Falta pagar» < seña: plan de 2 × $10.000, seña fija de $20.000 y la primera sesión cobrada a mano. */
  async function almostPaidPlan() {
    const r20 = await rule({ deposit: { kind: "FIXED", cents: SENA }, closed: true });
    const small = await plan({ sessions: 2, bookings: 1, planRuleId: r20 });
    const depId = await deposit(small, { planRuleId: r20, amount: SENA });
    const b = await db.booking.findUniqueOrThrow({ where: { id: small.bookingIds[0] } });
    expect(await setBookingCopagoPaid(b.id, { paid: true, method: "CASH" }, b.updatedAt.toISOString())).toMatchObject({ ok: true });
    return { ...small, depId };
  }

  // ── link «Seña del plan» por la action del equipo (C-PSM5) ──────────────────────────────────────────────────────

  it("[CF6-PSM-PAYR1] la action del equipo genera el link «Seña del plan» por `min(seña, falta)`; audit con `purpose: deposit` y sin PHI", async () => {
    const p = await plan({ bookings: 0 });
    await deposit(p);
    const r = await createPlanPaymentLink({ programId: p.programId, idempotencyKey: randomUUID(), purpose: "deposit" });
    if (!r.ok) throw new Error(r.error);
    expect(r.data).toMatchObject({ amountCents: SENA, capped: false, reused: false });
    const c = await db.onlineCharge.findUniqueOrThrow({ where: { id: r.data.chargeId } });
    expect(c).toMatchObject({ concept: "Seña del plan", programId: p.programId, bookingId: null, amountCents: SENA, status: "ACTIVE", kind: "FREE" });
    const prog = await db.treatmentProgram.findUniqueOrThrow({ where: { id: p.programId }, select: { title: true } });
    const svc = await db.service.findUniqueOrThrow({ where: { id: T.serviceId }, select: { name: true } });
    const audits = await db.auditEvent.findMany({ where: { tenantId: T.tenantId, action: ONLINE_PAYMENTS_AUDIT.paymentLinkCreate, entityId: c.id } });
    expect(audits).toHaveLength(1);
    expect(audits[0].payload).toMatchObject({ purpose: "deposit", programId: p.programId, amountCents: SENA });
    const json = JSON.stringify(audits[0].payload);
    for (const phi of [prog.title, svc.name, "Seña del plan"]) expect(json).not.toContain(phi);

    // Falta pagar ($10.000) menos que la seña ($20.000): el link pide lo que falta.
    const small = await almostPaidPlan();
    const r2 = await createPlanPaymentLink({ programId: small.programId, idempotencyKey: randomUUID(), purpose: "deposit" });
    if (!r2.ok) throw new Error(r2.error);
    expect(await db.onlineCharge.findUniqueOrThrow({ where: { id: r2.data.chargeId } })).toMatchObject({ concept: "Seña del plan", amountCents: CUOTA });
  }, T_OUT);

  it("[CF6-PSM-PAYR2] rechazos: sin seña PENDING → copy de la seña y 0 cobros; `purpose` desconocido → inválido; sin `purpose`, el saldo", async () => {
    const p = await plan({ bookings: 0 });
    const before = await db.onlineCharge.count({ where: { tenantId: T.tenantId } });
    expect(await createPlanPaymentLink({ programId: p.programId, idempotencyKey: randomUUID(), purpose: "deposit" })).toEqual({
      ok: false,
      error: PLAN_DEPOSIT_COPY.block["not-pending"],
    });
    const raw = createPlanPaymentLink as unknown as (x: Record<string, unknown>) => ReturnType<typeof createPlanPaymentLink>;
    expect(await raw({ programId: p.programId, idempotencyKey: randomUUID(), purpose: "seña" })).toEqual({ ok: false, error: PAYMENT_LINK_EXTRA_COPY.invalid });
    expect(await db.onlineCharge.count({ where: { tenantId: T.tenantId } })).toBe(before);

    // Sin `purpose`: el link del saldo de siempre (M28), aunque haya seña PENDING.
    await deposit(p);
    const r = await createPlanPaymentLink({ programId: p.programId, idempotencyKey: randomUUID() });
    if (!r.ok) throw new Error(r.error);
    expect(await db.onlineCharge.findUniqueOrThrow({ where: { id: r.data.chargeId } })).toMatchObject({ concept: "Saldo del plan", amountCents: 10 * CUOTA });
    const a = await db.auditEvent.findFirstOrThrow({ where: { tenantId: T.tenantId, action: ONLINE_PAYMENTS_AUDIT.paymentLinkCreate, entityId: r.data.chargeId } });
    expect(a.payload).toMatchObject({ purpose: "plan" });
  }, T_OUT);

  // ── lectura del plan: seña y cargos (C-PSM6, C-PSM9) ────────────────────────────────────────────────────────────

  it("[CF6-PSM-PAYR3] `balanceOf`: seña PENDING con lo pedido, cargos PENDING aparte, «Debe del plan» = falta + cargos; el cargo cobrado no es «Pagado»", async () => {
    const p = await plan({ bookings: 0 });
    await deposit(p);
    await planFee(p, 1, "PENDING");
    await planFee(p, 2, "PAID");
    const b = await loadBalance(p.programId);
    // La seña PENDING no es plata del plan: Pagado 0, Falta $100.000; el cargo cobrado tampoco suma a «Pagado».
    expect(b).toMatchObject({ agreedCents: 10 * CUOTA, collectedCents: 0, dueCents: 10 * CUOTA, creditCents: 0 });
    expect(b.deposit).toEqual({ status: "PENDING", amountCents: SENA, paidVia: null, requestedCents: SENA });
    expect(b.feesOwedCents).toBe(CUOTA);
    expect(b.owedCents).toBe(10 * CUOTA + CUOTA);

    // Cobrada a mano: entra una vez (por el crédito), lo pedido es 0 y «Debe del plan» baja en la seña.
    await deposit(p, { paid: true });
    const b2 = await loadBalance(p.programId);
    expect(b2).toMatchObject({ collectedCents: SENA, dueCents: 10 * CUOTA - SENA });
    expect(b2.deposit).toEqual({ status: "PAID", amountCents: SENA, paidVia: "MANUAL", requestedCents: 0 });
    expect(b2.owedCents).toBe(10 * CUOTA - SENA + CUOTA);

    // Falta pagar < seña: lo pedido es lo que falta.
    const small = await almostPaidPlan();
    const b3 = await loadBalance(small.programId);
    expect(b3).toMatchObject({ dueCents: CUOTA, feesOwedCents: 0, owedCents: CUOTA });
    expect(b3.deposit).toMatchObject({ status: "PENDING", amountCents: SENA, requestedCents: CUOTA });
  }, T_OUT);

  // ── panel «Pagos del plan» (P0-12, C-PSM15) ─────────────────────────────────────────────────────────────────────

  it("[CF6-PSM-PAYR4] panel: la seña con lo pedido, la fila y las banderas; cobrada y aplicada, rótulos del server en los turnos", async () => {
    const p = await plan({ bookings: 3 });
    const depId = await deposit(p);
    await planFee(p, 4, "PENDING");
    const d0 = await panelOf(p.programId);
    const row = await db.planDeposit.findUniqueOrThrow({ where: { id: depId } });
    expect(d0.feesOwedCents).toBe(CUOTA);
    expect(d0.deposit).toEqual({
      id: depId,
      status: "PENDING",
      amountCents: SENA,
      paidVia: null,
      requestedCents: SENA,
      updatedAt: row.updatedAt.toISOString(),
      paidAt: null,
      paymentMethod: null,
      waiveReason: null,
      label: PLAN_DEPOSIT_PANEL_COPY.status.pending(formatARS(SENA), formatARS(SENA)),
      canCollect: true,
      collectBlocked: null,
      canUncollect: false,
      canWaive: true,
      canLink: true,
    });
    expect(d0.allocations).toEqual([]);

    // Cobrada a mano y aplicada («Aplicar crédito»): los 2 primeros turnos quedan «Pagado con el plan» con la plata de la seña.
    await deposit(p, { paid: true });
    expect(await applyPlanCredit({ programId: p.programId })).toMatchObject({ ok: true, data: { markedPaid: 2, coveredBookings: 2, creditAfterCents: 0 } });
    const d1 = await panelOf(p.programId);
    expect(d1.creditCents).toBe(0);
    expect(d1.paidCents).toBe(SENA);
    expect(d1.deposit).toMatchObject({
      status: "PAID",
      paidVia: "MANUAL",
      paymentMethod: "CASH",
      requestedCents: 0,
      label: PLAN_DEPOSIT_PANEL_COPY.status.paidManual(formatARS(SENA)),
      canCollect: false,
      canUncollect: true,
      canWaive: false,
      canLink: false,
    });
    expect(d1.allocations.map((a) => [a.bookingId, a.cents, a.covered, a.label])).toEqual(
      p.bookingIds.slice(0, 2).map((id) => [id, CUOTA, true, "Pagado con el plan"])
    );
    const viaDeposit = await db.onlineChargeAllocation.count({ where: { programId: p.programId, depositId: depId, chargeId: null, reversedAt: null } });
    expect(viaDeposit).toBe(2);
  }, T_OUT);

  it("[CF6-PSM-PAYR5] panel con falta pagar menor que la seña: pide lo que falta, no ofrece «Cobrar seña» (D-INT-W1-1) y sí el link", async () => {
    const small = await almostPaidPlan();
    const d = await panelOf(small.programId);
    expect(d.deposit).toMatchObject({
      id: small.depId,
      status: "PENDING",
      amountCents: SENA,
      requestedCents: CUOTA,
      label: PLAN_DEPOSIT_PANEL_COPY.status.pending(formatARS(CUOTA), formatARS(SENA)),
      canCollect: false,
      collectBlocked: PLAN_DEPOSIT_COPY.collectCovered,
      canLink: true,
    });
  }, T_OUT);

  it("[CF6-PSM-PAYR6] «Perdonar seña» solo el responsable o el Titular; un plan sin seña da `deposit: null`", async () => {
    const p = await plan({ bookings: 0 });
    await deposit(p);
    const sec = await addStaff(db, T, "ASSISTANT");
    asUser(sec.userId);
    const ds = await panelOf(p.programId);
    expect(ds.deposit).toMatchObject({ status: "PENDING", canCollect: true, canWaive: false, canLink: true });

    asUser(T.userId);
    const none = await plan({ bookings: 0, planRuleId: null });
    expect((await panelOf(none.programId)).deposit).toBeNull();
    expect((await panelOf(none.programId)).feesOwedCents).toBe(0);
    const b = await loadBalance(none.programId);
    expect(b.deposit).toBeNull();
    expect(b).toMatchObject({ feesOwedCents: 0, owedCents: 10 * CUOTA });
  }, T_OUT);

  // ── cierre Z (ZF1) ──────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-PSM-ZF1-8] panel: el link vivo dice de qué es (ZB-5) y «Aplicar la regla» solo para el responsable o el Titular (ZB-13)", async () => {
    const p = await plan({ bookings: 0 });
    await deposit(p);
    expect((await panelOf(p.programId)).liveLink).toBeNull();
    const dep = await createPlanPaymentLink({ programId: p.programId, idempotencyKey: randomUUID(), purpose: "deposit" });
    if (!dep.ok) throw new Error(dep.error);
    expect((await panelOf(p.programId)).liveLink).toMatchObject({ chargeId: dep.data.chargeId, purpose: "deposit" });
    // M28: un link vivo por plan. Generar el del saldo reemplaza al de la seña, y el panel lo dice.
    const sal = await createPlanPaymentLink({ programId: p.programId, idempotencyKey: randomUUID() });
    if (!sal.ok) throw new Error(sal.error);
    expect((await panelOf(p.programId)).liveLink).toMatchObject({ chargeId: sal.data.chargeId, purpose: "plan" });

    // ZB-13: el mismo gate que `applyPlanPolicyRuleInTx` (responsable o `account.manage`); la Secretaría ve el panel, no el botón.
    expect((await panelOf(p.programId)).canApplyRule).toBe(true);
    const sec = await addStaff(db, T, "ASSISTANT");
    asUser(sec.userId);
    expect((await panelOf(p.programId)).canApplyRule).toBe(false);
    asUser(T.userId);
  }, T_OUT);
});
