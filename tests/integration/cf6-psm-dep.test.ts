/**
 * [CF6-PSM-DEP1..9] CF6b · PSM-T (W1) → PSM-DEP (W2b) · la seña del plan a mano: cobrar, anular el cobro y perdonar (ADR-052).
 * Diseño: `wip-20/cf6-design-psm.md` §B.3 C-PSM4 (literal abajo), C-PSM3, C-PSM6, C-PSM12, §B.6 y enmiendas P0-12 / P0-19.
 *
 * C-PSM4 · Seña a mano (literal): «**Cobrar** (`canCollectCopago` sobre el responsable, con medio de pago, C-AS2): lock del plan
 * (C-PSM12) → la seña PENDING pasa a PAID(MANUAL, medio, quién, `paidAt`) → `applyPlanCreditInTx({ locked: true })` en la misma
 * tx → audit `plan_deposit.collect`. Con un pago del plan AUTHORIZED se rechaza. El link ACTIVE del plan se anula con
 * `collected`. **Anular cobro:** solo si todas sus asignaciones vivas son reversibles según `planRefundBlocker`; se revierten
 * con `refunded`, se corre `recheckPlanCoverageInTx` por turno y la seña vuelve a PENDING. Si hay sesiones realizadas
 * cubiertas, se rechaza con «La seña ya se usó en sesiones realizadas: no se puede anular». **Perdonar** (PENDING → WAIVED
 * `manual`): el responsable del plan o el Titular (`account.manage`). Nada se borra.»
 * D-CF6-B5: la seña cubre las primeras sesiones (motor de M28, por fecha). D-CF6-B11: perdona la seña el responsable o el
 * Titular.
 *
 *   [CF6-PSM-DEP1] cobrar a mano (la Secretaria, efectivo): fila PAID(MANUAL, medio, quién); el primer turno queda PAID «con
 *                  el plan» y el segundo con `onlineDepositCents` parcial (seña $15.000, cuota $10.000); Σ asignaciones =
 *                  la seña; audit `plan_deposit.collect` sin PHI.
 *   [CF6-PSM-DEP2] anular el cobro: asignaciones `refunded`, turnos de vuelta a UNPAID con 0 de antemano, seña PENDING limpia.
 *   [CF6-PSM-DEP3] anular con una sesión realizada cubierta → rechazo con el copy literal y 0 filas tocadas.
 *   [CF6-PSM-DEP4] perdonar por rol: la Secretaria y un profesional ajeno no; el Titular y el responsable sí (WAIVED
 *                  `manual`, sin rastro de cobro); dos veces → rechazo.
 *   [CF6-PSM-DEP5] replay: el mismo pedido otra vez no cobra dos veces (una fila PAID, un audit, las mismas asignaciones).
 *   [CF6-PSM-DEP6] dos cobros a la vez (misma versión) → uno solo.
 *   [CF6-PSM-DEP7] con un pago del plan AUTHORIZED se rechaza; con el link del plan ACTIVE, cobrar lo anula `collected`.
 *   [CF6-PSM-DEP8] permisos y medio: un profesional ajeno (sin `billing.collect`) no cobra; sin medio de pago no cobra; el
 *                  Titular cobra con transferencia.
 *   [CF6-PSM-DEP9] (INT-W1, W1-REV-2; default hasta que decida Martin) falta pagar del plan < la seña → cobrar a mano se
 *                  rechaza con `PLAN_DEPOSIT_COPY.collectCovered` (`planDepositCollectBlock` = `covered`), 0 filas; perdonar sí.
 *
 *   [CF6-PSM-DEP10] (PSM-DEP) idempotencia por `idempotencyKey`: el reintento de la misma apertura vuelve `ok` con `replayed`
 *                  (cobrar, anular y perdonar), sin segundo efecto; otra apertura con la versión vieja → `stale`, 0 filas.
 *   [CF6-PSM-DEP11] (PSM-DEP) perdonar anula el link «Seña del plan» ACTIVE (`manual`) y no toca el del saldo; un id de seña
 *                  de OTRO consultorio da «no encontrada» y no cambia nada (`tenantId` a mano: prod es BYPASSRLS).
 *   [CF6-PSM-DEP12] (PSM-DEP) presupuesto de sentencias medido (`measure`, incluye `getActor`): cobrar con 3 turnos, anular y
 *                  perdonar. Techos = lo medido el 20-nov; subirlos exige medir y explicar.
 *
 * PSM-DEP (W2b) dio vuelta DEP1..DEP9 (`itFails` → `it`, aserciones intactas) y sumó DEP10..DEP12.
 *
 * API que la suite fija para PSM-DEP (`lib/plan-deposits.ts`, `"use server"`; handoff PSM-T → PSM-DEP):
 *   `collectPlanDeposit({ depositId, method, expectedUpdatedAt })`, `uncollectPlanDeposit({ depositId, expectedUpdatedAt })` y
 *   `waivePlanDeposit({ depositId, expectedUpdatedAt })`, con `ActionResult` (`{ ok: true, … } | { ok: false, error, code? }`).
 * Mientras no existan, cada caso cae en «[PSM-T] falta …» DESPUÉS de armar su fixture (`PSM_T_SHOW=1` lo muestra).
 *
 * Fixtures por el owner (SQL / Prisma directo: la seña, la regla y las asignaciones como las dejaría W2); acciones reales con
 * `getActor()` real (`asUser`). Corre en `test:integration` (rol app), `:owner` y `:service`.
 */
import { vi, describe, it, expect, beforeAll, afterAll } from "vitest";

// [CF6-PSM-DEP12] el cliente real con un listener de `query` (no reemplaza nada del código bajo test).
vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }),
  rateLimitedMessage: () => "Demasiados intentos.",
}));

import { randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { runWithRls } from "@/lib/rls";
import { applyOnlineChargeToBookingInTx } from "@/lib/booking-copago-internal";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import { measure } from "@/tests/helpers/query-counter";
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
/** `PSM_T_SHOW=1` corre los `it.fails` como `it` para leer POR QUÉ fallan hoy (PSM-T lo usó para verificar cada uno). */
const itFails = process.env.PSM_T_SHOW === "1" ? it : it.fails;
const T_OUT = 180_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW_SQL = `(now() AT TIME ZONE 'UTC')`;
const CUOTA = 10_000_00;
const SENA15 = 15_000_00;
const UNDO_USED = "La seña ya se usó en sesiones realizadas: no se puede anular";
/**
 * [CF6-PSM-DEP12] techos MEDIDOS el 20-nov (sentencias reales, sin BEGIN/COMMIT ni set_config; incluyen `getActor` = 1).
 *   - cobrar (seña $15.000, 3 turnos de $10.000 → 2 asignaciones, 1 mark-paid) = 20: seña 1 + `lockPlanMoneyInTx` 4
 *     (advisory, turnos, seña, cobros) + plan 1 + permisos 1 + «falta pagar» 3 (sesiones, turnos, plata del plan) +
 *     UPDATE … RETURNING 1 + `applyPlanCreditInTx` 3 lecturas + 2 INSERT + 1 mark-paid + link del plan 1 + audit 1.
 *     Crece +1 por asignación y +1 por turno que queda PAID: la seña cubre a lo sumo las sesiones que paga.
 *   - anular (las mismas 2 asignaciones, 1 turno a desmarcar) = 17: seña 1 + lock 4 + plan 1 + permisos 1 + estado de la
 *     asignación 3 + reversión 1 + `recheckPlanCoverageInTx` por turno (2 lecturas + 1 unmark) + UPDATE 1 + audit 1.
 *   - perdonar = 9: seña 1 + advisory 1 + seña FOR UPDATE 1 + plan 1 + permisos 1 + UPDATE 1 + link «Seña del plan» 1 + audit 1.
 */
const BUDGET = { collect: 20, uncollect: 17, waive: 9 } as const;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyFn = (...args: any[]) => Promise<any>;
/** Un símbolo de W2 que hoy puede no existir. Se llama DESPUÉS del fixture: si falla, falla por esto y con nombre. */
async function w2(mod: string, name: string): Promise<AnyFn> {
  let m: Record<string, unknown>;
  try {
    m = (await import(/* @vite-ignore */ mod)) as Record<string, unknown>;
  } catch (e) {
    throw new Error(`[PSM-T] falta el módulo ${mod} (${(e as Error).message.split("\n")[0]})`);
  }
  if (typeof m[name] !== "function") throw new Error(`[PSM-T] falta el export ${name} de ${mod}`);
  return m[name] as AnyFn;
}
const dep = (name: "collectPlanDeposit" | "uncollectPlanDeposit" | "waivePlanDeposit") => w2("@/lib/plan-deposits", name);

describe.skipIf(!RUN)("[CF6-PSM-DEP] la seña del plan a mano: cobrar, anular y perdonar (C-PSM4)", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let pro2: { userId: string; practitionerId: string };
  let sec: { userId: string; practitionerId: string };
  let clinicRule: string; // vigente: seña 20 %, multa 100 %
  let rule15: string; // versión cerrada: seña fija $15.000 (la foto de los planes de esta suite)
  let accountId: string;
  let seq = 0;

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db).catch(() => 0);
    T = await createEphemeralTenant(db, { vertical: "KINESIOLOGY", plan: "PRO" });
    pro2 = await addPractitioner(db, T);
    sec = await addPractitioner(db, T, "ASSISTANT");
    clinicRule = await rule({ depositKind: "PERCENT", depositPct: 2000, feeKind: "PERCENT", feePct: 10_000 });
    await rule({ practitionerId: pro2.practitionerId, depositKind: "NONE", feeKind: "NONE" });
    rule15 = await rule({ depositKind: "FIXED", depositFixed: SENA15, feeKind: "FIXED", feeFixed: 5_000_00, closed: true });
    accountId = `psmt-acc-${uniqueSuffix()}`;
    await db.$executeRaw`
      INSERT INTO "MpAccount" (id, "tenantId", "practitionerId", kind, "mpUserId", "liveMode", "webhookRef", "linksDelegated",
        status, "connectedByUserId", "connectedAt", "updatedAt")
      VALUES (${accountId}, ${T.tenantId}, NULL, 'CLINIC'::"MpAccountKind", '123456789', false,
        ${randomBytes(16).toString("base64url")}, false, 'ACTIVE'::"MpAccountStatus", ${T.userId},
        now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
  }, T_OUT);
  afterAll(async () => {
    asAnonymous();
    await T?.cleanup();
    await db?.$disconnect();
  }, T_OUT);

  // ── fixtures ────────────────────────────────────────────────────────────────────────────────────────────────────

  type RuleOpts = {
    practitionerId?: string | null;
    depositKind: "NONE" | "FIXED" | "PERCENT";
    depositFixed?: number;
    depositPct?: number;
    feeKind: "NONE" | "FIXED" | "PERCENT";
    feeFixed?: number;
    feePct?: number;
    closed?: boolean;
  };
  /** Una versión de `PlanPolicyRule` (vigente salvo `closed`). Multa por ausente y tardía cuando está prendida. */
  async function rule(o: RuleOpts): Promise<string> {
    const id = `psmt-rule-${uniqueSuffix()}`;
    const on = o.feeKind !== "NONE";
    await db.$executeRawUnsafe(
      `INSERT INTO "PlanPolicyRule" (id, "tenantId", "practitionerId", "depositKind", "depositFixedCents", "depositPercentBps",
         "feeKind", "feeFixedCents", "feePercentBps", "feeOnNoShow", "feeOnLateCancel", "chargeViaMp", "effectiveFrom",
         "effectiveTo", "createdByUserId")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10, true, '2026-01-01 00:00:00'::timestamp, $11::timestamp, $12)`,
      id,
      T.tenantId,
      o.practitionerId ?? null,
      o.depositKind,
      o.depositKind === "FIXED" ? o.depositFixed : null,
      o.depositKind === "PERCENT" ? o.depositPct : null,
      o.feeKind,
      o.feeKind === "FIXED" ? o.feeFixed : null,
      o.feeKind === "PERCENT" ? o.feePct : null,
      on,
      o.closed ? "2026-02-01 00:00:00" : null,
      T.userId
    );
    return id;
  }

  type Plan = { programId: string; patientId: string; bookingIds: string[] };
  /**
   * Plan PER_SESSION de 10 × $10.000 con la foto `planRuleId`, responsable `practitionerId` y `bookings` turnos (los
   * primeros `past` en el pasado y `completedPast` de esos COMPLETED; el resto futuros, en orden de fecha).
   */
  async function plan(o: { planRuleId: string; practitionerId?: string; bookings?: number; past?: number; completedPast?: number }): Promise<Plan> {
    const resp = o.practitionerId ?? T.practitionerId;
    const patientId = await addPatient(db, T, { firstName: "Ana", lastName: "Pérez" });
    const p = await db.treatmentProgram.create({
      data: {
        tenantId: T.tenantId,
        patientId,
        title: `Plan PSM-T ${uniqueSuffix()}`,
        totalSessions: 10,
        frequency: 1,
        startDate: new Date(),
        discipline: "KINESIOLOGY",
        practitionerId: resp,
        serviceId: T.serviceId,
        pricingMode: "PER_SESSION",
        pricePerSessionCents: CUOTA,
        planRuleId: o.planRuleId,
      },
      select: { id: true },
    });
    const n = o.bookings ?? 0;
    const past = o.past ?? 0;
    const bookingIds: string[] = [];
    for (let i = 1; i <= 10; i++) {
      seq += 1;
      const when = i <= past ? new Date(Date.now() - (past - i + 1) * DAY - seq * 60_000) : new Date(Date.now() + i * DAY + seq * 60_000);
      const sessionId = await addPlanSession(db, p.id, { index: i, practitionerId: resp, scheduledFor: when, priceCents: CUOTA });
      if (i > n) continue;
      const b = await db.booking.create({
        data: {
          tenantId: T.tenantId,
          patientId,
          practitionerId: resp,
          serviceId: T.serviceId,
          scheduledFor: when,
          durationMin: 45,
          status: i <= (o.completedPast ?? 0) ? "COMPLETED" : "CONFIRMED",
          copagoCents: CUOTA,
          pricedByPlan: true,
          programId: p.id,
          sessionId,
          idempotencyKey: randomUUID(),
        },
        select: { id: true },
      });
      bookingIds.push(b.id);
    }
    return { programId: p.id, patientId, bookingIds };
  }

  /** La seña PENDING del plan (como la deja el alta de C-PSM3), o ya cobrada a mano. */
  async function deposit(p: Plan, o: { amount?: number; practitionerId?: string; planRuleId?: string; paid?: boolean } = {}): Promise<string> {
    const id = `psmt-dep-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "PlanDeposit" (id, "tenantId", "programId", "patientId", "practitionerId", "planRuleId", "amountCents",
         "idempotencyKey", "createdByUserId", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, ${NOW_SQL})`,
      id,
      T.tenantId,
      p.programId,
      p.patientId,
      o.practitionerId ?? T.practitionerId,
      o.planRuleId ?? rule15,
      o.amount ?? SENA15,
      `plandep:${p.programId}`,
      T.userId
    );
    if (o.paid) {
      await db.$executeRawUnsafe(
        `UPDATE "PlanDeposit" SET status = 'PAID', "paidAt" = ${NOW_SQL}, "paidVia" = 'MANUAL', "paymentMethod" = 'CASH',
           "collectedById" = $2, "updatedAt" = ${NOW_SQL} WHERE id = $1`,
        id,
        T.userId
      );
    }
    return id;
  }
  /** Una asignación viva de la seña a un turno (fuente `depositId`); `markPaid` = el turno queda «Pagado con el plan». */
  async function alloc(p: Plan, depositId: string, bookingId: string, cents: number, markPaid = false) {
    await db.$executeRawUnsafe(
      `INSERT INTO "OnlineChargeAllocation" (id, "tenantId", "depositId", "programId", "patientId", "bookingId", cents, "createdByUserId")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      `psmt-al-${uniqueSuffix()}`,
      T.tenantId,
      depositId,
      p.programId,
      p.patientId,
      bookingId,
      cents,
      T.userId
    );
    if (markPaid) {
      await runWithRls(T.tenantId, (tx) =>
        applyOnlineChargeToBookingInTx(tx, { tenantId: T.tenantId, bookingId, effect: "mark-paid", copagoBasisCents: null })
      );
    }
  }
  /** Un pago del plan (LINK FREE con `programId`), ACTIVE o llevado a AUTHORIZED. */
  async function planCharge(p: Plan, status: "ACTIVE" | "AUTHORIZED", amount = SENA15, concept = "Pago del plan"): Promise<string> {
    const id = `psmt-oc-${uniqueSuffix()}`;
    await db.$executeRaw`
      INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId", "programId",
        "amountCents", currency, concept, "publicToken", "createdByUserId", "expiresAt", "idempotencyKey", "createdAt", "updatedAt")
      VALUES (${id}, ${T.tenantId}, 'LINK'::"OnlineChargeOrigin", 'FREE'::"OnlineChargeKind", 'ACTIVE'::"OnlineChargeStatus",
        ${accountId}, ${T.practitionerId}, ${p.patientId}, ${p.programId}, ${amount}, 'ARS', ${concept},
        ${randomBytes(16).toString("base64url")}, ${T.userId}, now() AT TIME ZONE 'UTC' + interval '7 days',
        ${`plan:${p.programId}:${randomUUID()}`}, now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
    if (status === "AUTHORIZED") {
      await db.$executeRaw`UPDATE "OnlineCharge" SET status = 'AUTHORIZED'::"OnlineChargeStatus", "updatedAt" = now() AT TIME ZONE 'UTC' WHERE id = ${id}`;
    }
    return id;
  }

  const depRow = (id: string) => db.planDeposit.findUniqueOrThrow({ where: { id } });
  const version = async (id: string) => (await depRow(id)).updatedAt.toISOString();
  const liveAllocs = (depositId: string) =>
    db.onlineChargeAllocation.findMany({ where: { tenantId: T.tenantId, depositId, reversedAt: null }, orderBy: { createdAt: "asc" } });
  const bookingMoney = (id: string) =>
    db.booking.findUniqueOrThrow({
      where: { id },
      select: { paymentStatus: true, onlineDepositCents: true, copagoCollectedById: true, updatedAt: true },
    });
  const audits = (entityId: string, action?: string) =>
    db.auditEvent.findMany({ where: { tenantId: T.tenantId, entityId, ...(action ? { action } : {}) } });

  // ── cobrar (C-PSM4) ─────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-PSM-DEP1] cobrar a mano: PAID(MANUAL) con medio y quién; turno 1 PAID con el plan, turno 2 cubierto en parte; audit sin PHI", async () => {
    const p = await plan({ planRuleId: rule15, bookings: 3 });
    const d = await deposit(p);
    const v = await version(d);
    const collect = await dep("collectPlanDeposit");
    asUser(sec.userId);
    const r = await collect({ depositId: d, method: "CASH", expectedUpdatedAt: v });
    asAnonymous();
    expect(r).toMatchObject({ ok: true });
    const row = await depRow(d);
    expect(row).toMatchObject({ status: "PAID", paidVia: "MANUAL", paymentMethod: "CASH", collectedById: sec.userId, amountCents: SENA15 });
    expect(row.paidAt).not.toBeNull();
    // D-CF6-B5: cubre las primeras sesiones, por fecha.
    const live = await liveAllocs(d);
    expect(live.map((a) => [a.bookingId, a.cents, a.chargeId])).toEqual([
      [p.bookingIds[0], CUOTA, null],
      [p.bookingIds[1], SENA15 - CUOTA, null],
    ]);
    expect(await bookingMoney(p.bookingIds[0])).toMatchObject({ paymentStatus: "PAID", onlineDepositCents: CUOTA, copagoCollectedById: null });
    expect(await bookingMoney(p.bookingIds[1])).toMatchObject({ paymentStatus: "UNPAID", onlineDepositCents: SENA15 - CUOTA });
    expect(await bookingMoney(p.bookingIds[2])).toMatchObject({ paymentStatus: "UNPAID", onlineDepositCents: 0 });
    const a = await audits(d, "plan_deposit.collect");
    expect(a).toHaveLength(1);
    expect(a[0].actorId).toBe(sec.userId);
    expect(JSON.stringify(a[0].payload)).not.toMatch(/Ana|Pérez|Plan PSM-T|Kine/);
  }, T_OUT);

  // ── anular el cobro (C-PSM4) ────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-PSM-DEP2] anular el cobro: asignaciones `refunded`, turnos de vuelta a UNPAID, seña PENDING limpia", async () => {
    const p = await plan({ planRuleId: rule15, bookings: 3 });
    const d = await deposit(p, { paid: true });
    await alloc(p, d, p.bookingIds[0], CUOTA, true);
    await alloc(p, d, p.bookingIds[1], SENA15 - CUOTA);
    expect(await bookingMoney(p.bookingIds[0])).toMatchObject({ paymentStatus: "PAID", onlineDepositCents: CUOTA });
    const uncollect = await dep("uncollectPlanDeposit");
    asUser(T.userId);
    const r = await uncollect({ depositId: d, expectedUpdatedAt: await version(d) });
    asAnonymous();
    expect(r).toMatchObject({ ok: true });
    expect(await liveAllocs(d)).toEqual([]);
    const reversed = await db.onlineChargeAllocation.findMany({ where: { depositId: d } });
    expect(reversed).toHaveLength(2);
    for (const x of reversed) expect(x).toMatchObject({ reverseReason: "refunded" });
    expect(await bookingMoney(p.bookingIds[0])).toMatchObject({ paymentStatus: "UNPAID", onlineDepositCents: 0 });
    expect(await bookingMoney(p.bookingIds[1])).toMatchObject({ paymentStatus: "UNPAID", onlineDepositCents: 0 });
    expect(await depRow(d)).toMatchObject({ status: "PENDING", paidAt: null, paidVia: null, paymentMethod: null, collectedById: null });
  }, T_OUT);

  it("[CF6-PSM-DEP3] anular con una sesión realizada cubierta → «La seña ya se usó en sesiones realizadas: no se puede anular», 0 filas", async () => {
    const p = await plan({ planRuleId: rule15, bookings: 3, past: 1, completedPast: 1 });
    const d = await deposit(p, { paid: true });
    await alloc(p, d, p.bookingIds[0], CUOTA, true);
    await alloc(p, d, p.bookingIds[1], SENA15 - CUOTA);
    const snap = async () => ({
      dep: await depRow(d),
      live: (await liveAllocs(d)).map((a) => a.id),
      b0: await bookingMoney(p.bookingIds[0]),
      b1: await bookingMoney(p.bookingIds[1]),
      audits: (await audits(d)).length,
    });
    const before = await snap();
    const uncollect = await dep("uncollectPlanDeposit");
    asUser(T.userId);
    const r = await uncollect({ depositId: d, expectedUpdatedAt: before.dep.updatedAt.toISOString() });
    asAnonymous();
    expect(r).toMatchObject({ ok: false, error: UNDO_USED });
    expect(await snap()).toEqual(before);
  }, T_OUT);

  // ── perdonar (C-PSM4, D-CF6-B11) ────────────────────────────────────────────────────────────────────────────────

  it("[CF6-PSM-DEP4] perdonar por rol: Secretaria y profesional ajeno no; el Titular y el responsable sí (WAIVED `manual`)", async () => {
    const mine = await plan({ planRuleId: rule15 });
    const dMine = await deposit(mine);
    const ofPro2 = await plan({ planRuleId: clinicRule, practitionerId: pro2.practitionerId });
    const dPro2 = await deposit(ofPro2, { practitionerId: pro2.practitionerId, planRuleId: clinicRule, amount: 20_000_00 });
    const waive = await dep("waivePlanDeposit");

    asUser(sec.userId);
    expect(await waive({ depositId: dMine, expectedUpdatedAt: await version(dMine) })).toMatchObject({ ok: false });
    asUser(pro2.userId); // no es el responsable de este plan ni Titular
    expect(await waive({ depositId: dMine, expectedUpdatedAt: await version(dMine) })).toMatchObject({ ok: false });
    expect(await depRow(dMine)).toMatchObject({ status: "PENDING", waivedAt: null });

    asUser(T.userId); // Titular
    expect(await waive({ depositId: dMine, expectedUpdatedAt: await version(dMine) })).toMatchObject({ ok: true });
    const w = await depRow(dMine);
    expect(w).toMatchObject({ status: "WAIVED", waiveReason: "manual", waivedByUserId: T.userId, paidAt: null, paidVia: null });
    expect(w.waivedAt).not.toBeNull();
    expect(await waive({ depositId: dMine, expectedUpdatedAt: await version(dMine) })).toMatchObject({ ok: false });

    asUser(pro2.userId); // responsable de su plan
    expect(await waive({ depositId: dPro2, expectedUpdatedAt: await version(dPro2) })).toMatchObject({ ok: true });
    asAnonymous();
    expect(await depRow(dPro2)).toMatchObject({ status: "WAIVED", waiveReason: "manual", waivedByUserId: pro2.userId });
    // Nada se borra.
    expect(await db.planDeposit.count({ where: { id: { in: [dMine, dPro2] } } })).toBe(2);
  }, T_OUT);

  // ── replay y carrera ────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-PSM-DEP5] replay: el mismo cobro otra vez no cobra dos veces (una fila PAID, un audit, las mismas asignaciones)", async () => {
    const p = await plan({ planRuleId: rule15, bookings: 3 });
    const d = await deposit(p);
    const input = { depositId: d, method: "CASH", expectedUpdatedAt: await version(d) };
    const collect = await dep("collectPlanDeposit");
    asUser(T.userId);
    expect(await collect(input)).toMatchObject({ ok: true });
    const after1 = { dep: await depRow(d), live: (await liveAllocs(d)).map((a) => [a.id, a.cents]) };
    const again = await collect(input);
    asAnonymous();
    expect(again).toHaveProperty("ok");
    expect(await depRow(d)).toEqual(after1.dep);
    expect((await liveAllocs(d)).map((a) => [a.id, a.cents])).toEqual(after1.live);
    expect(await audits(d, "plan_deposit.collect")).toHaveLength(1);
  }, T_OUT);

  it("[CF6-PSM-DEP6] dos cobros a la vez con la misma versión → uno solo (Σ asignaciones = la seña, un audit)", async () => {
    const p = await plan({ planRuleId: rule15, bookings: 3 });
    const d = await deposit(p);
    const v = await version(d);
    const collect = await dep("collectPlanDeposit");
    asUser(T.userId);
    const rs = await Promise.all([
      collect({ depositId: d, method: "CASH", expectedUpdatedAt: v }),
      collect({ depositId: d, method: "TRANSFER", expectedUpdatedAt: v }),
    ]);
    asAnonymous();
    expect(rs.filter((r) => r?.ok === true)).toHaveLength(1);
    expect((await depRow(d)).status).toBe("PAID");
    expect((await liveAllocs(d)).reduce((t, a) => t + a.cents, 0)).toBe(SENA15);
    expect(await audits(d, "plan_deposit.collect")).toHaveLength(1);
  }, T_OUT);

  // ── el pago del plan en vuelo y el link vivo ────────────────────────────────────────────────────────────────────

  it("[CF6-PSM-DEP7] con un pago del plan AUTHORIZED no se cobra a mano; con el link ACTIVE, cobrar lo anula `collected`", async () => {
    const inFlight = await plan({ planRuleId: rule15, bookings: 2 });
    const dIn = await deposit(inFlight);
    await planCharge(inFlight, "AUTHORIZED");
    const live = await plan({ planRuleId: rule15, bookings: 2 });
    const dLive = await deposit(live);
    const link = await planCharge(live, "ACTIVE");
    const collect = await dep("collectPlanDeposit");
    asUser(T.userId);
    expect(await collect({ depositId: dIn, method: "CASH", expectedUpdatedAt: await version(dIn) })).toMatchObject({ ok: false });
    expect(await depRow(dIn)).toMatchObject({ status: "PENDING" });
    expect(await liveAllocs(dIn)).toEqual([]);
    expect(await collect({ depositId: dLive, method: "CASH", expectedUpdatedAt: await version(dLive) })).toMatchObject({ ok: true });
    asAnonymous();
    expect(await db.onlineCharge.findUniqueOrThrow({ where: { id: link } })).toMatchObject({ status: "CANCELLED", cancelReason: "collected" });
  }, T_OUT);

  it("[CF6-PSM-DEP8] permisos y medio: profesional ajeno no cobra; sin medio no cobra; el Titular cobra con transferencia", async () => {
    const p = await plan({ planRuleId: rule15, bookings: 1 });
    const d = await deposit(p);
    const collect = await dep("collectPlanDeposit");
    asUser(pro2.userId);
    expect(await collect({ depositId: d, method: "CASH", expectedUpdatedAt: await version(d) })).toMatchObject({ ok: false });
    asUser(T.userId);
    expect(await collect({ depositId: d, expectedUpdatedAt: await version(d) })).toMatchObject({ ok: false });
    expect(await depRow(d)).toMatchObject({ status: "PENDING" });
    expect(await collect({ depositId: d, method: "TRANSFER", expectedUpdatedAt: await version(d) })).toMatchObject({ ok: true });
    asAnonymous();
    expect(await depRow(d)).toMatchObject({ status: "PAID", paidVia: "MANUAL", paymentMethod: "TRANSFER", collectedById: T.userId });
    // Seña $15.000 con un solo turno de $10.000: el resto queda como crédito del plan, sin asignar.
    expect((await liveAllocs(d)).map((a) => a.cents)).toEqual([CUOTA]);
  }, T_OUT);

  // ── W1-REV-2 (INT-W1): falta pagar menos que la seña → no se cobra entera (dejaría plata «a favor») ───────────────────

  it("[CF6-PSM-DEP9] falta pagar $10.000 y la seña es $15.000: cobrar a mano se rechaza con `collectCovered`; perdonarla sí", async () => {
    const p = await plan({ planRuleId: rule15, bookings: 10 });
    // 9 cuotas de $10.000 cobradas a mano: del pactado de $100.000 falta $10.000 (< la seña de $15.000).
    for (const id of p.bookingIds.slice(0, 9)) {
      await db.$executeRawUnsafe(
        `UPDATE "Booking" SET "paymentStatus" = 'PAID', "copagoPaymentMethod" = 'CASH', "copagoCollectedById" = $2,
           "copagoPaidAt" = ${NOW_SQL} WHERE id = $1`,
        id,
        T.userId
      );
    }
    const d = await deposit(p);
    const { PLAN_DEPOSIT_COPY } = await import("@/lib/plan-deposit-types");
    const collect = await dep("collectPlanDeposit");
    const waive = await dep("waivePlanDeposit");
    asUser(T.userId);
    expect(await collect({ depositId: d, method: "CASH", expectedUpdatedAt: await version(d) })).toMatchObject({
      ok: false,
      error: PLAN_DEPOSIT_COPY.collectCovered,
    });
    expect(await depRow(d)).toMatchObject({ status: "PENDING", paidAt: null, paidVia: null, collectedById: null });
    expect(await liveAllocs(d)).toEqual([]);
    expect(await audits(d, "plan_deposit.collect")).toHaveLength(0);
    // La salida que propone el copy: perdonar la seña (y cobrar lo que falta como pago del plan).
    expect(await waive({ depositId: d, expectedUpdatedAt: await version(d) })).toMatchObject({ ok: true });
    asAnonymous();
    expect(await depRow(d)).toMatchObject({ status: "WAIVED", waiveReason: "manual" });
  }, T_OUT);
  // ── PSM-DEP: idempotencia por clave, el link de la seña al perdonar, otro consultorio y presupuesto ─────────────────

  it("[CF6-PSM-DEP10] `idempotencyKey`: el reintento de la misma apertura vuelve `ok` (replayed) sin segundo efecto; otra apertura vieja → stale", async () => {
    const p = await plan({ planRuleId: rule15, bookings: 3 });
    const d = await deposit(p);
    const collect = await dep("collectPlanDeposit");
    const uncollect = await dep("uncollectPlanDeposit");
    const waive = await dep("waivePlanDeposit");
    const key = randomUUID();
    const v0 = await version(d);
    asUser(T.userId);
    const first = await collect({ depositId: d, method: "CASH", expectedUpdatedAt: v0, idempotencyKey: key });
    expect(first).toMatchObject({ ok: true, data: { status: "PAID", replayed: false, coveredBookings: 2, markedPaid: 1 } });
    const after1 = { dep: await depRow(d), live: (await liveAllocs(d)).map((a) => [a.id, a.cents]) };
    expect(first.data.updatedAt).toBe(after1.dep.updatedAt.toISOString());
    // Misma apertura (misma clave, versión vieja): éxito leído, nada escrito.
    expect(await collect({ depositId: d, method: "CASH", expectedUpdatedAt: v0, idempotencyKey: key })).toMatchObject({
      ok: true,
      data: { status: "PAID", replayed: true },
    });
    // Otra apertura con la versión vieja: «cambió», nada escrito.
    expect(await collect({ depositId: d, method: "CASH", expectedUpdatedAt: v0, idempotencyKey: randomUUID() })).toMatchObject({
      ok: false,
      code: "stale",
    });
    expect(await depRow(d)).toEqual(after1.dep);
    expect((await liveAllocs(d)).map((a) => [a.id, a.cents])).toEqual(after1.live);
    expect(await audits(d, "plan_deposit.collect")).toHaveLength(1);

    const k2 = randomUUID();
    const v1 = await version(d);
    expect(await uncollect({ depositId: d, expectedUpdatedAt: v1, idempotencyKey: k2 })).toMatchObject({ ok: true, data: { status: "PENDING", replayed: false } });
    expect(await uncollect({ depositId: d, expectedUpdatedAt: v1, idempotencyKey: k2 })).toMatchObject({ ok: true, data: { replayed: true } });
    expect(await audits(d, "plan_deposit.uncollect")).toHaveLength(1);
    expect(await liveAllocs(d)).toEqual([]);

    const k3 = randomUUID();
    const v2 = await version(d);
    expect(await waive({ depositId: d, expectedUpdatedAt: v2, idempotencyKey: k3 })).toMatchObject({ ok: true, data: { status: "WAIVED", replayed: false } });
    expect(await waive({ depositId: d, expectedUpdatedAt: v2, idempotencyKey: k3 })).toMatchObject({ ok: true, data: { status: "WAIVED", replayed: true } });
    expect(await waive({ depositId: d, expectedUpdatedAt: v2 })).toMatchObject({ ok: false, code: "notPending" });
    asAnonymous();
    expect(await audits(d, "plan_deposit.waive")).toHaveLength(1);
    // Los payloads llevan la clave (es lo que hace el replay) y nada de PHI.
    for (const a of await audits(d)) expect(JSON.stringify(a.payload)).not.toMatch(/Ana|Pérez|Plan PSM-T|Kine/);
  }, T_OUT);

  it("[CF6-PSM-DEP11] perdonar anula el link «Seña del plan» ACTIVE y no el del saldo; un id de otro consultorio → no encontrada", async () => {
    const p = await plan({ planRuleId: rule15, bookings: 1 });
    const d = await deposit(p);
    const depLink = await planCharge(p, "ACTIVE", SENA15, "Seña del plan");
    const other = await plan({ planRuleId: rule15, bookings: 1 });
    const dOther = await deposit(other);
    const balanceLink = await planCharge(other, "ACTIVE", 50_000_00, "Saldo del plan");
    const waive = await dep("waivePlanDeposit");
    const collect = await dep("collectPlanDeposit");

    // Otro consultorio: el id de la seña no existe para él (y nada cambia).
    const B = await createEphemeralTenant(db, { vertical: "KINESIOLOGY", plan: "PRO" });
    try {
      asUser(B.userId);
      expect(await waive({ depositId: d, expectedUpdatedAt: await version(d) })).toMatchObject({ ok: false, code: "notFound" });
      expect(await collect({ depositId: d, method: "CASH", expectedUpdatedAt: await version(d) })).toMatchObject({ ok: false, code: "notFound" });
      expect(await depRow(d)).toMatchObject({ status: "PENDING" });
    } finally {
      asAnonymous();
      await B.cleanup();
    }

    asUser(T.userId);
    expect(await waive({ depositId: d, expectedUpdatedAt: await version(d) })).toMatchObject({ ok: true });
    expect(await waive({ depositId: dOther, expectedUpdatedAt: await version(dOther) })).toMatchObject({ ok: true });
    asAnonymous();
    expect(await db.onlineCharge.findUniqueOrThrow({ where: { id: depLink } })).toMatchObject({ status: "CANCELLED", cancelReason: "manual" });
    expect(await db.onlineCharge.findUniqueOrThrow({ where: { id: balanceLink } })).toMatchObject({ status: "ACTIVE" });
    expect((await audits(d, "plan_deposit.waive"))[0].payload).toMatchObject({ cancelledLinks: 1, reason: "manual" });
  }, T_OUT);

  it("[CF6-PSM-DEP12] presupuesto de sentencias (con getActor): cobrar con 3 turnos, anular y perdonar", async () => {
    const p = await plan({ planRuleId: rule15, bookings: 3 });
    const d = await deposit(p);
    const collect = await dep("collectPlanDeposit");
    const uncollect = await dep("uncollectPlanDeposit");
    const waive = await dep("waivePlanDeposit");
    asUser(T.userId);
    const v0 = await version(d);
    const c = await measure(() => collect({ depositId: d, method: "CASH", expectedUpdatedAt: v0 }));
    expect(c.result).toMatchObject({ ok: true, data: { coveredBookings: 2, markedPaid: 1 } });
    const v1 = await version(d);
    const u = await measure(() => uncollect({ depositId: d, expectedUpdatedAt: v1 }));
    expect(u.result).toMatchObject({ ok: true, data: { unmarked: 1 } });
    const v2 = await version(d);
    const w = await measure(() => waive({ depositId: d, expectedUpdatedAt: v2 }));
    expect(w.result).toMatchObject({ ok: true });
    asAnonymous();
    console.info("[CF6-PSM-DEP12] sentencias", { collect: c.m.statements, uncollect: u.m.statements, waive: w.m.statements });
    expect(c.m.transactions).toBe(1);
    expect(c.m.statements).toBeLessThanOrEqual(BUDGET.collect);
    expect(u.m.statements).toBeLessThanOrEqual(BUDGET.uncollect);
    expect(w.m.statements).toBeLessThanOrEqual(BUDGET.waive);
  }, T_OUT);

  // ── cierre Z (ZF1) ──────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-PSM-ZF1-9] W2-REV-3: en un plan SIN responsable, el profesional de la seña no la perdona (como el panel); el Titular sí", async () => {
    const p = await plan({ planRuleId: clinicRule, practitionerId: pro2.practitionerId });
    const d = await deposit(p, { practitionerId: pro2.practitionerId, planRuleId: clinicRule, amount: 20_000_00 });
    await db.$executeRawUnsafe(`UPDATE "TreatmentProgram" SET "practitionerId" = NULL WHERE id = $1`, p.programId);
    const waive = await dep("waivePlanDeposit");

    asUser(pro2.userId); // era el responsable (la seña lo guarda), ya no lo es
    expect(await waive({ depositId: d, expectedUpdatedAt: await version(d) })).toMatchObject({
      ok: false,
      error: "Solo el profesional responsable del plan o el Titular pueden perdonar la seña.",
    });
    expect(await depRow(d)).toMatchObject({ status: "PENDING", waivedAt: null });

    asUser(T.userId); // Titular
    expect(await waive({ depositId: d, expectedUpdatedAt: await version(d) })).toMatchObject({ ok: true });
    asAnonymous();
    expect(await depRow(d)).toMatchObject({ status: "WAIVED", waiveReason: "manual", waivedByUserId: T.userId });
  }, T_OUT);
});
