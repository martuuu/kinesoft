/**
 * [CF6-PSM-PAY1..7] CF6b · PSM-T (W1) → PSM-PAY (W2a: `lib/plan-payments-internal.ts`, `lib/mp-connect/consume.ts`,
 * `lib/plan-deposit-settle-internal.ts`) y PSM-PAYR (W2b: lecturas del panel y del saldo) · la seña en la plata del plan
 * (ADR-052). Diseño: `wip-20/cf6-design-psm.md` §B.3 C-PSM5, C-PSM6, C-PSM12 (literales abajo), §B.6 y enmiendas P0-7 / P0-12.
 *
 * C-PSM5 (literal): «Es un pago del plan de M28 (`OnlineCharge.programId`) por `min(seña, falta pagar)`, con concepto «Seña del
 * plan» (sin título ni servicio). Cualquier pago del plan que entra a PAID con la seña PENDING la deja PAID(ONLINE,
 * `paidChargeId`, `paidAt = approvedAt`) en la misma tx del webhook. Si ese cobro pasa a REFUNDED, la seña queda WAIVED
 * `refunded` conservando el rastro. El equipo genera el link siempre. …»
 * C-PSM6 (literal): «La plata de la seña es crédito del plan. Cada peso está en una sola de tres partes: adentro del copago de
 * un turno PAID cubierto entero, adentro de `onlineDepositCents` de un turno no PAID, o en el crédito sin asignar.
 * `planMoneyByProgramInTx` (única fuente) suma la seña PAID a mano como fuente acreditable y devuelve además `deposit`
 * (estado, monto, vía) y `feesOwedCents` en la misma sentencia. `planBalance` y `planPaymentView` no suman ningún término por
 * la seña. D-CF5-14 (`lib/plan-pricing.ts:448`) queda literal.» P0-7: un plan SIN ningún OnlineCharge (la seña a mano como
 * única plata) tiene que entrar al mapa (la sentencia parte de los ids).
 * C-PSM12 (extracto): «`lockPlanMoneyInTx` suma el paso 3 (`PlanDeposit FOR UPDATE`, +1 sentencia).»
 *
 *   [CF6-PSM-PAY1] `planMoneyByProgramInTx` de un plan sin pagos online con la seña cobrada a mano: entra al mapa con el
 *                  crédito = la seña, `deposit` (PAID, monto, MANUAL) y `feesOwedCents` = Σ cargos PENDING del plan.
 *   [CF6-PSM-PAY2] Pactado, Pagado y Falta pagar iguales en `balanceOf`, el panel del plan y el estado de cuenta del portal:
 *                  $100.000 / $20.000 / $80.000 con la seña a mano sin asignar.
 *   [CF6-PSM-PAY3] el webhook de un pago del plan (link del equipo, MP falso) deja la seña PENDING en PAID(ONLINE,
 *                  `paidChargeId` = el cobro, `paidAt` = `approvedAt`).
 *   [CF6-PSM-PAY4] el reintegro total de ese pago deja la seña WAIVED `refunded` con el rastro del cobro.
 *   [CF6-PSM-PAY5] E-1: generar los turnos de un plan con la seña a mano consume su crédito en la misma tx (las dos primeras
 *                  sesiones quedan PAID con asignaciones de la fuente `depositId`).
 *   [CF6-PSM-PAY6] el link «Seña del plan» del equipo (`createPlanPaymentLink({ …, purpose: "deposit" })`): concepto «Seña del
 *                  plan» y monto `min(seña, falta pagar)` ($20.000; y $10.000 cuando falta menos que la seña).
 *   [CF6-PSM-PAY7] `lockPlanMoneyInTx` toma la seña `FOR UPDATE` (paso 3 de C-PSM12): espera detrás de quien la tiene.
 *   [CF6-PSM-PAY6a] (PSM-PAY, W2a) el núcleo del link de la seña (`createPlanDepositLinkInTx`, el símbolo que llaman la
 *                  action del equipo y el portal) con las mismas aserciones que PAY6, más: reusa el suyo, reemplaza el del
 *                  saldo aunque tenga el mismo monto, y sin seña PENDING no hay link. PAY6 entra por la action
 *                  (`createPlanPaymentLink`, de PSM-PAYR); lo dio vuelta INT-W2 cuando su zod aceptó `purpose`.
 *   [CF6D-PSM2]    CF6d · QF-PSM (ZA-3 de CF6b, decisión de Martin del 18-nov): un pago del plan ANULADO que igual se paga
 *                  (`CANCELLED → PAID`, el link del saldo que reemplazó el de la seña) entra como crédito y NO salda la seña;
 *                  reintegrado, la seña sigue PENDING (antes quedaba WAIVED `refunded` para siempre); un link VIGENTE sí la
 *                  salda (control). Nació `it.fails` y QF-PSM la dio vuelta en `lib/plan-deposit-settle-internal.ts` (`enters`).
 *
 * Dadas vuelta por PSM-PAY (W2a): PAY1, PAY3, PAY4, PAY5 y PAY7. PAY2 (de PSM-PAYR según el handoff de PSM-T) también
 * quedó verde con solo el mapa nuevo (el panel y el portal ya leen `creditCents` de `planMoneyByProgramInTx`): se da
 * vuelta acá y PAYR lo re-verifica.
 *
 * Por la ruta REAL del webhook (`app/api/webhooks/mercadopago/route.ts`) contra el MP falso. `PSM_T_SHOW=1` corre los
 * `it.fails` como `it` para leer el motivo. Contrato de API que la suite fija (handoff PSM-T → PSM-PAY): `purpose: "deposit"`
 * en `createPlanPaymentLink`; `PlanMoney.deposit` (`{ status, amountCents, … }` con la vía) y `PlanMoney.feesOwedCents`.
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }),
  rateLimitedMessage: () => "Demasiados intentos.",
}));

import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { POST } from "@/app/api/webhooks/mercadopago/route";
import { createPlan, previewPlan } from "@/lib/plans";
import { generatePlanBookings, previewGeneratePlanBookings } from "@/lib/plans-adopt";
import type { PlanCreateInput, PlanPreview, PlanRowResolution } from "@/lib/plans-types";
import { setBookingCopagoPaid } from "@/lib/bookings";
import { refundOnlineCharge } from "@/lib/online-charge-actions";
import { createPlanPaymentLink } from "@/lib/plan-payments";
import { archivePlan, changePlanStatus } from "@/lib/plans-lifecycle";
import { repricePlan } from "@/lib/plans-edit";
import { chargeFlagsOf } from "@/lib/online-charges-view";
import { getPlanPaymentPanel } from "@/lib/plan-payments-staff";
import { createPlanDepositLinkInTx, lockPlanMoneyInTx, planMoneyByProgramInTx } from "@/lib/plan-payments-internal";
import { balanceOf, loadPlansInTx } from "@/lib/plans-read-internal";
import { loadPortalAccount } from "@/lib/portal-account-internal";
import type { TenantModule } from "@/lib/tenant-modules";
import { runWithRls } from "@/lib/rls";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import { connectFakeAccount, fakeMpFailNext, fakeMpGetPreference, installFakeMp, payFake, resetFakeMp, type InstalledFakeMp } from "@/tests/helpers/mp-connect-fake";
import { addPlanSession } from "@/tests/helpers/plan-factory";
import {
  addPatient,
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const itFails = process.env.PSM_T_SHOW === "1" ? it : it.fails;
const T_OUT = 240_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW_SQL = `(now() AT TIME ZONE 'UTC')`;
const CUOTA = 10_000_00;
const SENA = 20_000_00; // 20 % de 10 × $10.000
const LUN_10 = { v: 1 as const, frequency: "weekly" as const, slots: [{ dow: 1 as const, startMin: 600 }] };
let weekSeq = 40;

function acceptDefaults(p: PlanPreview): PlanRowResolution[] {
  return p.rows.map((r) => {
    switch (r.defaultResolution) {
      case "move":
        return { index: r.index, kind: "move", at: r.suggestion };
      case "adopt":
        return { index: r.index, kind: "adopt", bookingId: r.flags.duplicate!.bookingId, expectedUpdatedAt: r.flags.duplicate!.updatedAt };
      default:
        return { index: r.index, kind: r.defaultResolution };
    }
  });
}
const allNone = (p: PlanPreview): PlanRowResolution[] => p.rows.map((r) => ({ index: r.index, kind: "none" }));

describe.skipIf(!RUN)("[CF6-PSM-PAY] la seña en la plata del plan: saldo, webhook, reintegro, E-1, link y locks (C-PSM5/6/12)", () => {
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

  // ── fixtures ────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Regla del plan del consultorio: vigente (o cerrada, para usarla solo como foto). Multa 100 % por ausente y tardía. */
  async function rule(o: { deposit: { kind: "PERCENT"; bps: number } | { kind: "FIXED"; cents: number }; closed?: boolean }): Promise<string> {
    const id = `psmt-rule-${uniqueSuffix()}`;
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
  /** Plan PER_SESSION de `sessions` × $10.000 con la foto, sin turnos salvo `bookings` (futuros). */
  async function plan(o: { sessions?: number; bookings?: number; planRuleId?: string } = {}) {
    const n = o.sessions ?? 10;
    const patientId = await addPatient(db, T);
    const p = await db.treatmentProgram.create({
      data: {
        tenantId: T.tenantId, patientId, title: `Plan PSM-T ${uniqueSuffix()}`, totalSessions: n, frequency: 1, startDate: new Date(),
        discipline: "KINESIOLOGY", practitionerId: T.practitionerId, serviceId: T.serviceId, pricingMode: "PER_SESSION",
        pricePerSessionCents: CUOTA, planRuleId: o.planRuleId ?? clinicRule,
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
  /** La seña del plan (si el alta ya la creó —PSM-PLAN—, se usa esa): PENDING o cobrada a mano. */
  async function deposit(p: { programId: string; patientId: string }, o: { paid?: boolean; amount?: number; planRuleId?: string } = {}) {
    const live = await db.planDeposit.findFirst({ where: { programId: p.programId, status: { in: ["PENDING", "PAID"] } }, select: { id: true } });
    const id = live?.id ?? `psmt-dep-${uniqueSuffix()}`;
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
  const depRow = (id: string) => db.planDeposit.findUniqueOrThrow({ where: { id } });
  async function planLink(programId: string, extra: Record<string, unknown> = {}) {
    const r = await (createPlanPaymentLink as unknown as (x: Record<string, unknown>) => ReturnType<typeof createPlanPaymentLink>)({
      programId,
      idempotencyKey: randomUUID(),
      ...extra,
    });
    if (!r.ok) throw new Error(`createPlanPaymentLink: ${r.error}`);
    const c = await db.onlineCharge.findUniqueOrThrow({ where: { id: r.data.chargeId } });
    return { ...r.data, charge: c };
  }

  // ── saldo (C-PSM6) ──────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-PSM-PAY1] `planMoneyByProgramInTx`: la seña a mano es crédito; trae `deposit` y `feesOwedCents` en la misma sentencia", async () => {
    const p = await plan({ bookings: 0 });
    await deposit(p, { paid: true });
    // Un turno de plan ausente con su cargo PENDING (fila de C-PSM9, como la deja PSM-FEE).
    const s = await db.session.findFirstOrThrow({ where: { programId: p.programId, index: 1 } });
    const b = await db.booking.create({
      data: {
        tenantId: T.tenantId, patientId: p.patientId, practitionerId: T.practitionerId, serviceId: T.serviceId,
        scheduledFor: new Date(Date.now() - 2 * HOUR), durationMin: 45, status: "CONFIRMED", copagoCents: CUOTA, pricedByPlan: true,
        programId: p.programId, sessionId: s.id, idempotencyKey: randomUUID(),
      },
      select: { id: true },
    });
    await db.$executeRawUnsafe(`UPDATE "Booking" SET status = 'NO_SHOW', "noShowByUserId" = $2 WHERE id = $1`, b.id, T.userId);
    await db.$executeRawUnsafe(
      `INSERT INTO "BookingFee" (id, "tenantId", "bookingId", "patientId", "practitionerId", kind, "ruleId", "planRuleId", "amountCents",
         "depositAppliedCents", status, origin, "idempotencyKey", "createdByUserId", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, 'NO_SHOW', NULL, $6, $7, 0, 'PENDING', 'STAFF', $8, $9, ${NOW_SQL})`,
      `psmt-fee-${uniqueSuffix()}`, T.tenantId, b.id, p.patientId, T.practitionerId, clinicRule, CUOTA, `fee:${randomUUID()}`, T.userId
    );
    const map = await runWithRls(T.tenantId, (tx) => planMoneyByProgramInTx(tx, T.tenantId, [p.programId]));
    const m = map.get(p.programId) as (Record<string, unknown> & { creditCents: number }) | undefined;
    expect(m).toBeDefined();
    expect(m).toMatchObject({ creditCents: SENA, feesOwedCents: CUOTA });
    expect(m?.deposit).toMatchObject({ status: "PAID", amountCents: SENA });
    expect(JSON.stringify(m?.deposit)).toContain("MANUAL");
  }, T_OUT);

  it("[CF6-PSM-PAY2] Pactado / Pagado / Falta pagar iguales en `balanceOf`, el panel y el portal: $100.000 / $20.000 / $80.000", async () => {
    const p = await plan({ bookings: 0 });
    await deposit(p, { paid: true });
    const [raw] = await runWithRls(T.tenantId, (tx) => loadPlansInTx(tx, T.tenantId, { id: p.programId }, { money: true }));
    expect(balanceOf(raw)).toMatchObject({ agreedCents: 10 * CUOTA, collectedCents: SENA, dueCents: 10 * CUOTA - SENA });
    const panel = await getPlanPaymentPanel({ programId: p.programId });
    expect(panel).toMatchObject({ ok: true, data: { creditCents: SENA } });
    const t = await db.tenant.findUniqueOrThrow({ where: { id: T.tenantId }, select: { id: true, slug: true, name: true, vertical: true, publicEmail: true } });
    const account = await loadPortalAccount({ tenantId: T.tenantId, patientId: p.patientId, tenant: t, modules: new Set<TenantModule>(["planes" as TenantModule]) });
    expect(account.plans.find((x) => x.programId === p.programId)).toMatchObject({ collectedCents: SENA, dueCents: 10 * CUOTA - SENA, overpaidCents: 0 });
  }, T_OUT);

  // ── webhook y reintegro (C-PSM5) ────────────────────────────────────────────────────────────────────────────────

  it("[CF6-PSM-PAY3] el webhook de un pago del plan deja la seña PENDING en PAID(ONLINE, `paidChargeId`, `paidAt` = `approvedAt`)", async () => {
    const p = await plan({ bookings: 0 });
    const d = await deposit(p);
    const l = await planLink(p.programId);
    await payFake(l.charge.preferenceId!, "approved");
    const c = await db.onlineCharge.findUniqueOrThrow({ where: { id: l.chargeId } });
    expect(c.status).toBe("PAID");
    const row = await depRow(d);
    expect(row).toMatchObject({ status: "PAID", paidVia: "ONLINE", paidChargeId: l.chargeId, paymentMethod: null, collectedById: null });
    expect(row.paidAt?.toISOString()).toBe(c.approvedAt?.toISOString());
  }, T_OUT);

  it("[CF6-PSM-PAY4] el reintegro total de ese pago deja la seña WAIVED `refunded` con el rastro del cobro", async () => {
    const p = await plan({ bookings: 0 });
    const d = await deposit(p);
    const l = await planLink(p.programId);
    await payFake(l.charge.preferenceId!, "approved");
    expect((await depRow(d)).status).toBe("PAID");
    const r = await refundOnlineCharge({ chargeId: l.chargeId });
    expect(r).toMatchObject({ ok: true });
    expect(await db.onlineCharge.findUniqueOrThrow({ where: { id: l.chargeId } })).toMatchObject({ status: "REFUNDED" });
    const row = await depRow(d);
    expect(row).toMatchObject({ status: "WAIVED", waiveReason: "refunded", paidVia: "ONLINE", paidChargeId: l.chargeId });
    expect(row.paidAt).not.toBeNull();
    expect(row.waivedAt).not.toBeNull();
  }, T_OUT);

  // ── E-1 (C-PSM6 + motor de M28) ─────────────────────────────────────────────────────────────────────────────────

  it("[CF6-PSM-PAY5] E-1: generar los turnos de un plan con la seña a mano consume su crédito en la misma tx", async () => {
    const patientId = await addPatient(db, T);
    weekSeq += 12;
    const start = new Date(Date.UTC(2031, 0, 6) + weekSeq * 7 * DAY);
    const input: PlanCreateInput = {
      idempotencyKey: randomUUID(),
      patientId,
      discipline: "KINESIOLOGY",
      practitionerId: T.practitionerId,
      serviceId: T.serviceId,
      locationId: null,
      schedule: LUN_10,
      startDayKey: start.toISOString().slice(0, 10),
      totalSessions: 10,
      pricing: { mode: "PER_SESSION", pricePerSessionCents: CUOTA },
      rows: [],
      stateToken: "x",
    };
    const pv = await previewPlan(input);
    if (!pv.ok) throw new Error(pv.error);
    const created = await createPlan({ ...input, stateToken: pv.preview.stateToken, rows: allNone(pv.preview) });
    if (!created.ok) throw new Error(`createPlan: ${JSON.stringify(created)}`);
    const programId = created.programId;
    // La foto y la seña cobrada a mano (si el alta de PSM-PLAN ya las dejó, se usan esas).
    await db.$executeRawUnsafe(`UPDATE "TreatmentProgram" SET "planRuleId" = $2 WHERE id = $1 AND "planRuleId" IS NULL`, programId, clinicRule);
    const d = await deposit({ programId, patientId }, { paid: true });
    expect(await db.booking.count({ where: { programId } })).toBe(0);

    const g = await previewGeneratePlanBookings({ programId });
    if (!g.ok) throw new Error(g.error);
    const r = await generatePlanBookings({ programId, rows: acceptDefaults(g.preview), stateToken: g.preview.stateToken });
    expect(r).toMatchObject({ ok: true });
    const bookings = await db.booking.findMany({ where: { programId }, orderBy: { scheduledFor: "asc" } });
    expect(bookings.length).toBe(10);
    const allocs = await db.onlineChargeAllocation.findMany({ where: { programId, reversedAt: null }, orderBy: { createdAt: "asc" } });
    expect(allocs.map((a) => [a.depositId, a.chargeId, a.cents])).toEqual([
      [d, null, CUOTA],
      [d, null, CUOTA],
    ]);
    expect(new Set(allocs.map((a) => a.bookingId))).toEqual(new Set([bookings[0].id, bookings[1].id]));
    for (const b of bookings.slice(0, 2)) expect(b).toMatchObject({ paymentStatus: "PAID", onlineDepositCents: CUOTA });
    expect(bookings[2]).toMatchObject({ paymentStatus: "UNPAID", onlineDepositCents: 0 });
  }, T_OUT);

  // ── link «Seña del plan» (C-PSM5) ───────────────────────────────────────────────────────────────────────────────

  it("[CF6-PSM-PAY6] link «Seña del plan» del equipo por `min(seña, falta pagar)`, sin título ni servicio", async () => {
    const p = await plan({ bookings: 0 });
    await deposit(p);
    const l = await planLink(p.programId, { purpose: "deposit" });
    expect(l.charge).toMatchObject({ concept: "Seña del plan", programId: p.programId, bookingId: null, amountCents: SENA, status: "ACTIVE" });
    const svc = await db.service.findUniqueOrThrow({ where: { id: T.serviceId }, select: { name: true } });
    expect(l.charge.concept).not.toContain(svc.name);

    // Falta menos que la seña: plan de 2 × $10.000, seña fija de $20.000 (= el pactado) y una sesión ya cobrada.
    const r20 = await rule({ deposit: { kind: "FIXED", cents: SENA }, closed: true });
    const small = await plan({ sessions: 2, bookings: 1, planRuleId: r20 });
    await deposit(small, { planRuleId: r20, amount: SENA });
    const b = await db.booking.findUniqueOrThrow({ where: { id: small.bookingIds[0] } });
    expect(await setBookingCopagoPaid(b.id, { paid: true, method: "CASH" }, b.updatedAt.toISOString())).toMatchObject({ ok: true });
    const l2 = await planLink(small.programId, { purpose: "deposit" });
    expect(l2.charge).toMatchObject({ concept: "Seña del plan", amountCents: CUOTA });
  }, T_OUT);

  it("[CF6-PSM-PAY6a] núcleo del link de la seña: `min(seña, falta)`, concepto «Seña del plan», reuso por propósito y solo con la seña PENDING", async () => {
    const link = (programId: string, sheetUuid: string = randomUUID()) =>
      runWithRls(T.tenantId, (tx) =>
        createPlanDepositLinkInTx(tx, { tenantId: T.tenantId, programId, via: "staff", createdByUserId: T.userId, sheetUuid, now: new Date() })
      );
    const p = await plan({ bookings: 0 });
    // Un link vivo del SALDO del plan ($100.000): el de la seña lo reemplaza (`manual`), no lo reusa.
    const saldo = await planLink(p.programId);
    expect(saldo.charge).toMatchObject({ concept: "Saldo del plan", amountCents: 10 * CUOTA, status: "ACTIVE" });
    // Sin seña PENDING no hay link de la seña.
    expect(await link(p.programId)).toMatchObject({ kind: "blocked", reason: "deposit", block: "not-pending" });
    await deposit(p);
    const r = await link(p.programId);
    if (r.kind !== "ok") throw new Error(`createPlanDepositLinkInTx: ${JSON.stringify(r)}`);
    expect(r).toMatchObject({ amountCents: SENA, reused: false, capped: false, cancelledChargeIds: [saldo.chargeId] });
    const c = await db.onlineCharge.findUniqueOrThrow({ where: { id: r.chargeId } });
    expect(c).toMatchObject({ concept: "Seña del plan", programId: p.programId, bookingId: null, amountCents: SENA, status: "ACTIVE", kind: "FREE" });
    expect(await db.onlineCharge.findUniqueOrThrow({ where: { id: saldo.chargeId } })).toMatchObject({ status: "CANCELLED", cancelReason: "manual" });
    // Otra hoja: reusa el link vivo de la seña (mismo monto y mismo propósito).
    expect(await link(p.programId)).toMatchObject({ kind: "ok", chargeId: r.chargeId, reused: true, replay: false });

    // Falta menos que la seña: plan de 2 × $10.000, seña fija de $20.000 y una sesión ya cobrada → $10.000.
    const r20 = await rule({ deposit: { kind: "FIXED", cents: SENA }, closed: true });
    const small = await plan({ sessions: 2, bookings: 1, planRuleId: r20 });
    await deposit(small, { planRuleId: r20, amount: SENA });
    const b = await db.booking.findUniqueOrThrow({ where: { id: small.bookingIds[0] } });
    expect(await setBookingCopagoPaid(b.id, { paid: true, method: "CASH" }, b.updatedAt.toISOString())).toMatchObject({ ok: true });
    const r2 = await link(small.programId);
    if (r2.kind !== "ok") throw new Error(`createPlanDepositLinkInTx: ${JSON.stringify(r2)}`);
    expect(await db.onlineCharge.findUniqueOrThrow({ where: { id: r2.chargeId } })).toMatchObject({ concept: "Seña del plan", amountCents: CUOTA });
  }, T_OUT);

  // ── CF6d · QF-PSM (decisión de Martin del 18-nov sobre ZA-3 de CF6b) ──────────────────────────────────────────────

  it("[CF6D-PSM2] ZA-3: un pago del plan ANULADO que igual se paga (duplicado de un link reemplazado) entra como crédito y NO salda la seña, que se sigue pidiendo", async () => {
    const p = await plan({ bookings: 0 });
    // El link del SALDO del plan ($100.000) queda vivo; después el de la seña lo reemplaza (anulado `manual`, PAY6a).
    const saldo = await planLink(p.programId);
    const d = await deposit(p);
    // Vencer la preferencia del link reemplazado en MP falla (best effort, después del commit): el paciente todavía puede
    // pagarlo. Es el caso real de ZA-3 (molde de `[CF5-ZA2]`).
    fakeMpFailNext("preference.update", 500);
    const sena = await planLink(p.programId, { purpose: "deposit" });
    expect(await db.onlineCharge.findUniqueOrThrow({ where: { id: saldo.chargeId } })).toMatchObject({ status: "CANCELLED", cancelReason: "manual" });
    expect(sena.charge).toMatchObject({ concept: "Seña del plan", status: "ACTIVE" });

    // El paciente igual paga el link viejo (estaba en el checkout): CANCELLED → PAID.
    const pay = await payFake(saldo.charge.preferenceId!, "approved");
    expect(pay.webhookResult).toBe("applied");
    const c = await db.onlineCharge.findUniqueOrThrow({ where: { id: saldo.chargeId } });
    expect(c.status).toBe("PAID");

    // La seña NO se saldó con ese pago: sigue PENDING, sin rastro de cobro.
    const row = await depRow(d);
    expect(row).toMatchObject({ status: "PENDING", paidVia: null, paidChargeId: null, paidAt: null });
    expect(await db.auditEvent.count({ where: { tenantId: T.tenantId, action: "plan_deposit.paid_online", entityId: d } })).toBe(0);
    // La plata entró como crédito del plan (es plata del plan: el duplicado se asigna igual y se puede reintegrar).
    const m = (await runWithRls(T.tenantId, (tx) => planMoneyByProgramInTx(tx, T.tenantId, [p.programId]))).get(p.programId);
    expect(m).toMatchObject({ creditCents: 10 * CUOTA });
    expect(m?.deposit).toMatchObject({ status: "PENDING" });
    // Reintegrado el duplicado («Reintegrar» de Cobros), la seña sigue PENDING: antes quedaba WAIVED `refunded` para siempre
    // y el plan perdía el pedido de la seña.
    expect(await refundOnlineCharge({ chargeId: saldo.chargeId })).toMatchObject({ ok: true });
    expect(await db.onlineCharge.findUniqueOrThrow({ where: { id: saldo.chargeId } })).toMatchObject({ status: "REFUNDED" });
    expect(await depRow(d)).toMatchObject({ status: "PENDING", waiveReason: null, waivedAt: null });

    // Control: un link VIGENTE de la seña (ACTIVE → PAID) sí la salda. Uno nuevo: el duplicado, al entrar, anuló con
    // `collected` el link vivo del plan (`settlePlanChargeInTx`), que era el de la seña.
    const again = await planLink(p.programId, { purpose: "deposit" });
    expect(again.charge).toMatchObject({ concept: "Seña del plan", amountCents: SENA, status: "ACTIVE" });
    await payFake(again.charge.preferenceId!, "approved");
    expect(await depRow(d)).toMatchObject({ status: "PAID", paidVia: "ONLINE", paidChargeId: again.chargeId });
  }, T_OUT);

  it("[CF6D-PSM3] ZA-4: el link de «Seña del plan» vencido por el cron que MP igual cobra (pago diferido) SALDA la seña: «si cobró, se saldó»", async () => {
    const p = await plan({ bookings: 0 });
    const d = await deposit(p);
    const sena = await planLink(p.programId, { purpose: "deposit" });
    expect(sena.charge).toMatchObject({ concept: "Seña del plan", amountCents: SENA, status: "ACTIVE" });
    // El cron lo marca vencido (molde de [TP-2w]): «vencido» es nuestro estado, MP no lo sabe.
    await db.onlineCharge.update({ where: { id: sena.chargeId }, data: { status: "EXPIRED" } });

    // El paciente había pagado en efectivo (Rapipago) y MP lo aprueba después: EXPIRED → PAID.
    const pay = await payFake(sena.charge.preferenceId!, "approved");
    expect(pay.webhookResult).toBe("applied");
    expect(await db.onlineCharge.findUniqueOrThrow({ where: { id: sena.chargeId } })).toMatchObject({ status: "PAID" });

    // La seña quedó PAID por ese cobro y el portal deja de pedirla.
    expect(await depRow(d)).toMatchObject({ status: "PAID", paidVia: "ONLINE", paidChargeId: sena.chargeId });
    expect(await db.auditEvent.count({ where: { tenantId: T.tenantId, action: "plan_deposit.paid_online", entityId: d } })).toBe(1);
    const m = (await runWithRls(T.tenantId, (tx) => planMoneyByProgramInTx(tx, T.tenantId, [p.programId]))).get(p.programId);
    expect(m?.deposit).toMatchObject({ status: "PAID" });
  }, T_OUT);

  // ── CF6d · ZF1 · QF-PSM-H1 (decidido en el cierre Z) ──────────────────────────────────────────────────────────────

  it("[CF6D-ZF1-10] QF-PSM-H1: finalizar, cancelar o archivar el plan anula en la misma tx el link vivo de «Seña del plan» (y vence su preferencia); el link del saldo no se toca", async () => {
    const at = async (programId: string) =>
      (await db.treatmentProgram.findUniqueOrThrow({ where: { id: programId }, select: { updatedAt: true } })).updatedAt.toISOString();
    const cases: Array<{ label: string; bookings: number; legacyCompleted?: boolean; close: (programId: string) => Promise<{ ok: boolean }> }> = [
      {
        label: "finalizar (dejar los turnos)",
        bookings: 0,
        close: async (id) => changePlanStatus({ programId: id, expectedUpdatedAt: await at(id), to: "COMPLETED", futureBookings: "keep" }),
      },
      {
        // Con la seña PENDING entra por P7 (`cancelPlanFutureWithMoneyInTx`), que perdona la seña con sus locks.
        label: "cancelar (cancelar los turnos, P7)",
        bookings: 1,
        close: async (id) =>
          changePlanStatus({ programId: id, expectedUpdatedAt: await at(id), to: "CANCELLED", futureBookings: "cancel", confirm: true }),
      },
      {
        label: "archivar un plan abierto (cancela primero)",
        bookings: 0,
        close: async (id) => archivePlan({ programId: id, expectedUpdatedAt: await at(id), cancelOpen: true }),
      },
      {
        // Un plan finalizado ANTES de CF6d (la seña quedaba PENDING con su link vivo): archivarlo los cierra.
        label: "archivar un plan ya finalizado",
        bookings: 0,
        legacyCompleted: true,
        close: async (id) => archivePlan({ programId: id, expectedUpdatedAt: await at(id) }),
      },
    ];
    for (const c of cases) {
      const p = await plan({ bookings: c.bookings });
      const d = await deposit(p);
      const sena = await planLink(p.programId, { purpose: "deposit" });
      expect(sena.charge, c.label).toMatchObject({ concept: "Seña del plan", status: "ACTIVE" });
      if (c.legacyCompleted) await db.$executeRawUnsafe(`UPDATE "TreatmentProgram" SET status = 'COMPLETED' WHERE id = $1`, p.programId);
      expect(await c.close(p.programId), c.label).toMatchObject({ ok: true });
      expect(await depRow(d), c.label).toMatchObject({ status: "WAIVED", waiveReason: "plan_closed" });
      const link = await db.onlineCharge.findUniqueOrThrow({ where: { id: sena.chargeId } });
      expect(link, c.label).toMatchObject({ status: "CANCELLED", cancelReason: "manual", cancelledByUserId: T.userId });
      expect(link.cancelledAt, c.label).not.toBeNull();
      // Después del commit se vence su preferencia en MP (best effort), como cualquier link anulado.
      expect(fakeMpGetPreference(sena.charge.preferenceId!)?.expired, c.label).toBe(true);
    }

    // Control: el link del SALDO del plan (otro concepto) no es la seña: cerrar el plan no lo anula acá.
    const p = await plan({ bookings: 0 });
    const saldo = await planLink(p.programId);
    expect(saldo.charge).toMatchObject({ concept: "Saldo del plan", status: "ACTIVE" });
    expect(await changePlanStatus({ programId: p.programId, expectedUpdatedAt: await at(p.programId), to: "COMPLETED", futureBookings: "keep" })).toMatchObject({ ok: true });
    expect(await db.onlineCharge.findUniqueOrThrow({ where: { id: saldo.chargeId } })).toMatchObject({ status: "ACTIVE" });
  }, T_OUT);

  it("[CF6D-ZF1-11] QF-PSM-H1: si el link de la seña anulado al cerrar el plan igual se paga (MP no llegó a vencerlo), es duplicado con «Reintegrar» y la seña sigue perdonada", async () => {
    const p = await plan({ bookings: 0 });
    const d = await deposit(p);
    const sena = await planLink(p.programId, { purpose: "deposit" });
    // Vencer la preferencia falla (best effort después del commit): el paciente todavía puede pagarla.
    fakeMpFailNext("preference.update", 500);
    const pr = await db.treatmentProgram.findUniqueOrThrow({ where: { id: p.programId }, select: { updatedAt: true } });
    expect(
      await changePlanStatus({ programId: p.programId, expectedUpdatedAt: pr.updatedAt.toISOString(), to: "COMPLETED", futureBookings: "keep" })
    ).toMatchObject({ ok: true });
    expect(await db.onlineCharge.findUniqueOrThrow({ where: { id: sena.chargeId } })).toMatchObject({ status: "CANCELLED" });

    const pay = await payFake(sena.charge.preferenceId!, "approved");
    expect(pay.webhookResult).toBe("applied");
    const c = await db.onlineCharge.findUniqueOrThrow({ where: { id: sena.chargeId } });
    expect(c.status).toBe("PAID");
    // Antes: entraba ACTIVE → PAID como un pago normal del plan, sin aviso. Ahora es un link anulado: duplicado.
    expect(chargeFlagsOf(c.rawPayload, { mpPaymentId: c.mpPaymentId }).duplicate).toBe(true);
    expect(await depRow(d)).toMatchObject({ status: "WAIVED", waiveReason: "plan_closed", paidVia: null, paidChargeId: null });
  }, T_OUT);

  it("[CF6D-ZF1-12] ZF1-H1: repreciar a «sin precio» con la seña PENDING la perdona y anula en la misma tx su link vivo (y vence su preferencia)", async () => {
    const p = await plan({ bookings: 0 });
    const d = await deposit(p);
    const sena = await planLink(p.programId, { purpose: "deposit" });
    expect(sena.charge).toMatchObject({ concept: "Seña del plan", status: "ACTIVE" });
    const pr = await db.treatmentProgram.findUniqueOrThrow({ where: { id: p.programId }, select: { updatedAt: true } });
    expect(await repricePlan({ programId: p.programId, expectedUpdatedAt: pr.updatedAt.toISOString(), pricing: null })).toMatchObject({ ok: true });
    expect(await depRow(d)).toMatchObject({ status: "WAIVED", waiveReason: "plan_closed" });
    const link = await db.onlineCharge.findUniqueOrThrow({ where: { id: sena.chargeId } });
    expect(link).toMatchObject({ status: "CANCELLED", cancelReason: "manual", cancelledByUserId: T.userId });
    expect(fakeMpGetPreference(sena.charge.preferenceId!)?.expired).toBe(true);
  }, T_OUT);

  // ── locks (C-PSM12) ─────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-PSM-PAY7] `lockPlanMoneyInTx` toma la seña FOR UPDATE: espera detrás de quien la tiene", async () => {
    const p = await plan({ bookings: 1 });
    const d = await deposit(p);
    let release!: () => void;
    const free = new Promise<void>((r) => (release = r));
    let gatePid = 0;
    const ready = new Promise<void>((resolve) => {
      void db.$transaction(
        async (tx: Prisma.TransactionClient) => {
          await tx.$queryRaw`SELECT "id" FROM "PlanDeposit" WHERE "id" = ${d} FOR UPDATE`;
          gatePid = (await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`)[0].pid;
          resolve();
          await free;
        },
        { timeout: 60_000, maxWait: 10_000 }
      );
    });
    await ready;
    let done = false;
    const pending = runWithRls(T.tenantId, (tx) =>
      lockPlanMoneyInTx(tx, { tenantId: T.tenantId, patientId: p.patientId, programId: p.programId })
    ).finally(() => (done = true));
    let blocked = false;
    for (let i = 0; i < 120 && !done && !blocked; i++) {
      const [{ n }] = await db.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity a WHERE ${gatePid}::int = ANY (pg_blocking_pids(a.pid))`;
      blocked = n > 0;
      if (!blocked) await new Promise((r) => setTimeout(r, 25));
    }
    release();
    await pending;
    expect(blocked).toBe(true);
  }, T_OUT);
});
