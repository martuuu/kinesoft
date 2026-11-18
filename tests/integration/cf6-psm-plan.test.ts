/**
 * [CF6-PSM-PLAN1..8] CF6b · PSM-T (W1) → PSM-PLAN (W2c: `lib/plans-engine-internal.ts`, `lib/plans-lifecycle-internal.ts`,
 * `lib/plans-edit{,-internal}.ts`, `lib/plans-adopt-internal.ts`) · la foto, la seña al crear y el ciclo de vida del plan con
 * seña y multa (ADR-052). Diseño: `wip-20/cf6-design-psm.md` §B.3 C-PSM2, C-PSM3, C-PSM9, C-PSM11, C-PSM16 (literales abajo),
 * §B.4 D-CF6-B2/B3/B4/B7, §B.6 y enmiendas P0-9 / P0-10.
 *
 * C-PSM2 (literal): «`createPlanInTx` resuelve en una sentencia la versión vigente del responsable (o la del consultorio) y
 * escribe `TreatmentProgram.planRuleId` en el mismo INSERT, solo si la versión tiene seña o multa distinta de NONE. …
 * NULL = el plan no tiene seña ni multa del plan. Los planes existentes no se tocan.»
 * C-PSM3 (literal): «En la misma tx del alta, si la foto tiene seña y el plan tiene precio, se inserta `PlanDeposit` PENDING
 * con clave `plandep:<programId>`. Monto: FIXED tal cual; PERCENT = bps del pactado al crear (paquete, o precio × sesiones),
 * half-up a pesos con `percentOfCentsHalfUpPesos`. En los dos casos el tope es el pactado. Menos de $1 o plan sin precio = sin
 * fila. El monto no cambia nunca. …»
 * C-PSM9 (extracto): «`removeBookingFromPlanInTx` y la adopción rechazan un turno con cargo vivo.»
 * C-PSM11 (literal): «**Cancelar o archivar el plan:** la seña PENDING pasa a WAIVED `plan_closed` en la misma tx. La seña
 * pagada sigue las reglas de `releaseOnPlanCancel`: lo asignado a turnos futuros vuelve al crédito, el crédito cubre
 * realizados impagos, y lo que sobra queda «a favor». … **Repreciar a «sin precio»:** se rechaza con una seña pagada
 * (`planHasPaymentsInTx` la cuenta); con una pendiente, queda WAIVED `plan_closed`. **Traspaso de responsable:** la seña
 * conserva su `practitionerId`.»
 * C-PSM16 (literal): «Acción por plan (responsable del plan o Titular): escribe `planRuleId` con la versión vigente **solo si
 * está NULL** y la versión tiene la multa prendida; vale solo para la multa (no genera `PlanDeposit`), con `useConfirm` (…) y
 * audit `plan_policy_rule.apply { programId, planRuleId }`. … Tests `[CF6-PSM-PLAN7]` (escribe solo si NULL; segundo intento =
 * sin cambios; plan archivado o sin responsable → rechazo) y `[CF6-PSM-PLAN8]` (después, un ausente pregunta por el cargo con
 * la regla aplicada).»
 *
 *   [CF6-PSM-PLAN1] el alta (action real) deja la foto = la regla vigente del consultorio y una seña PENDING de $20.000 (20 %
 *                   de 10 × $10.000) con clave `plandep:<programId>`, del responsable y con la foto.
 *   [CF6-PSM-PLAN2] sin seña: plan sin precio → foto (la multa está prendida) y sin fila; el profesional con su regla propia
 *                   apagada (herencia en bloque, D-CF6-B3) → foto NULL y sin fila.
 *   [CF6-PSM-PLAN3] cancelar o archivar el plan con la seña PENDING → WAIVED `plan_closed` en la misma tx.
 *   [CF6-PSM-PLAN4] cancelar con la seña pagada a mano y puesta en turnos futuros → esas asignaciones `released`, la seña
 *                   sigue PAID y su plata vuelve al crédito del plan (a favor).
 *   [CF6-PSM-PLAN5] repreciar a «sin precio»: con la seña pagada → rechazo (`hasPlanPayments`); con la seña pendiente →
 *                   permitido y la seña queda WAIVED `plan_closed`.
 *   [CF6-PSM-PLAN6] sacar del plan un turno con un cargo vivo → rechazo (y el mismo turno sin cargo sí sale: control).
 *   [CF6-PSM-PLAN7] «Aplicar la regla vigente» (C-PSM16): escribe la foto solo si es NULL, sin seña, con audit; el segundo
 *                   intento no cambia nada; plan archivado, sin responsable, regla sin multa o la Secretaria → rechazo.
 *   [CF6-PSM-PLAN8] después de aplicarla, marcar Ausente un turno del plan pregunta por el cargo de la regla aplicada.
 *   [CF6D-PSM1]     CF6d · QF-PSM (W2-REV-7, decisión de Martin del 18-nov): pasar el plan a Finalizado (COMPLETED) perdona la
 *                   seña PENDING (WAIVED `plan_closed`, misma tx, con y sin «cancelar los turnos»), como cancelar y archivar;
 *                   reactivarlo no la regenera (D-CF6-B17) y el portal deja de pedirla. Pausar no la toca (control). Nació
 *                   `it.fails` (la seña quedaba PENDING) y QF-PSM la dio vuelta en `applyProgramTransitionInTx`.
 *
 * API que la suite fija para C-PSM16 (P0-10, handoff PSM-T → PSM-PLAN; un solo input desde INT-W1, W1-REV-1):
 * `applyPlanPolicyRule({ programId, expectedUpdatedAt, expectedPlanRuleId })`
 * en `lib/plans-edit.ts`, con `ActionResult`. Acciones reales (`createPlan`, `changePlanStatus`, `archivePlan`, `repricePlan`,
 * `removeBookingFromPlan`, `setBookingStatus`) con `getActor()` real; reglas, seña y asignaciones por el owner.
 *
 * PSM-PLAN (W2c) dio vuelta los 8 (`it.fails` → `it`) sin tocar aserciones: el alta escribe la foto y la seña
 * (`lib/plans-engine-internal.ts`), cancelar/archivar/«sin precio» perdonan la PENDING (`lib/plans-lifecycle-internal.ts`,
 * `lib/plans-edit-internal.ts`), sacar del plan rechaza el cargo vivo (`lib/plans-adopt-internal.ts`) y C-PSM16 es
 * `applyPlanPolicyRule` (`lib/plans-edit.ts`, import estático desde que existe). `[CF6-PSM-PLAN9]` suma presupuestos y bordes.
 */
import { vi, describe, it, expect, beforeAll, afterAll } from "vitest";

// [CF6-PSM-PLAN9] el cliente real con un listener de `query` (no reemplaza nada del código bajo test).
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
import { createPlan, previewPlan } from "@/lib/plans";
import { changePlanStatus, archivePlan } from "@/lib/plans-lifecycle";
import { applyPlanPolicyRule, repricePlan } from "@/lib/plans-edit";
import { removeBookingFromPlan } from "@/lib/plans-adopt";
import type { PlanCreateInput, PlanPreview, PlanRowResolution } from "@/lib/plans-types";
import { setBookingStatus } from "@/lib/bookings";
import { PLAN_PAY_COPY } from "@/lib/plan-payment-logic";
import { PLAN_ENGINE_COPY } from "@/lib/plans-engine-internal";
import { planMoneyByProgramInTx } from "@/lib/plan-payments-internal";
import { applyOnlineChargeToBookingInTx } from "@/lib/booking-copago-internal";
import { loadPortalAccount } from "@/lib/portal-account-internal";
import type { TenantModule } from "@/lib/tenant-modules";
import { runWithRls } from "@/lib/rls";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import { measure, type Measurement } from "@/tests/helpers/query-counter";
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
const T_OUT = 240_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW_SQL = `(now() AT TIME ZONE 'UTC')`;
const CUOTA = 10_000_00;
const SENA = 20_000_00; // 20 % de 10 × $10.000
/** [CF6-PSM-ZF1-10] techo de «Aplicar la regla vigente» con `getActor` (medido en ZF1, ya sin la relectura de W2-REV-5). */
const ZF1_APPLY_RULE_BUDGET = 6; // 7 medidas antes del arreglo (con la relectura), −1
const LUN_10 = { v: 1 as const, frequency: "weekly" as const, slots: [{ dow: 1 as const, startMin: 600 }] };
let weekSeq = 80;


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

describe.skipIf(!RUN)("[CF6-PSM-PLAN] foto, seña al crear y ciclo de vida del plan (C-PSM2/3/9/11/16)", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let pro2: { userId: string; practitionerId: string };
  let sec: { userId: string; practitionerId: string };
  let clinicRule: string;
  let pro2Rule: string;
  let seq = 0;

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db).catch(() => 0);
    T = await createEphemeralTenant(db, { vertical: "KINESIOLOGY", plan: "PRO" });
    pro2 = await addPractitioner(db, T);
    sec = await addPractitioner(db, T, "ASSISTANT");
    // PSM-PLAN (fixture, W2c): el servicio del tenant efímero es del profesional base; sin esta fila el alta de pro2
    // (PLAN2, PLAN9) caía en «… no está habilitado para el profesional responsable» antes de llegar a la foto. Molde:
    // `plans-engine-fixes.test.ts:141`.
    await db.practitionerService.create({
      data: { tenantId: T.tenantId, practitionerId: pro2.practitionerId, serviceId: T.serviceId, enabled: true },
    });
    // Consultorio: seña 20 % y multa 100 % (por ausente y tardía, con MP). pro2: regla propia APAGADA (manda en bloque).
    clinicRule = await rule({ practitionerId: null, on: true });
    pro2Rule = await rule({ practitionerId: pro2.practitionerId, on: false });
  }, T_OUT);
  afterAll(async () => {
    asAnonymous();
    await T?.cleanup();
    await db?.$disconnect();
  }, T_OUT);

  // ── fixtures ────────────────────────────────────────────────────────────────────────────────────────────────────

  async function rule(o: { practitionerId: string | null; on: boolean }): Promise<string> {
    const id = `psmt-rule-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "PlanPolicyRule" (id, "tenantId", "practitionerId", "depositKind", "depositFixedCents", "depositPercentBps",
         "feeKind", "feeFixedCents", "feePercentBps", "feeOnNoShow", "feeOnLateCancel", "chargeViaMp", "effectiveFrom", "createdByUserId")
       VALUES ($1, $2, $3, $4, NULL, $5, $6, NULL, $7, $8, $8, true, '2026-01-01 00:00:00'::timestamp, $9)`,
      id,
      T.tenantId,
      o.practitionerId,
      o.on ? "PERCENT" : "NONE",
      o.on ? 2000 : null,
      o.on ? "PERCENT" : "NONE",
      o.on ? 10_000 : null,
      o.on,
      T.userId
    );
    return id;
  }

  /** Alta por las actions reales (preview + commit), como Titular. `booked` = turnos para todas las sesiones. */
  async function newPlan(o: { practitionerId?: string; sessions?: number; priced?: boolean; booked?: boolean } = {}): Promise<{
    programId: string;
    patientId: string;
    bookingIds: string[];
    m: Measurement;
  }> {
    const patientId = await addPatient(db, T, { firstName: "Ana", lastName: "Pérez" });
    const n = o.sessions ?? 10;
    weekSeq += n + 1;
    const start = new Date(Date.UTC(2031, 0, 6) + weekSeq * 7 * DAY);
    const input: PlanCreateInput = {
      idempotencyKey: randomUUID(),
      patientId,
      discipline: "KINESIOLOGY",
      practitionerId: o.practitionerId ?? T.practitionerId,
      serviceId: T.serviceId,
      locationId: null,
      schedule: LUN_10,
      startDayKey: start.toISOString().slice(0, 10),
      totalSessions: n,
      pricing: o.priced === false ? null : { mode: "PER_SESSION", pricePerSessionCents: CUOTA },
      rows: [],
      stateToken: "x",
    };
    asUser(T.userId);
    const pv = await previewPlan(input);
    if (!pv.ok) throw new Error(pv.error);
    const { result: r, m } = await measure(() =>
      createPlan({ ...input, stateToken: pv.preview.stateToken, rows: (o.booked ? acceptDefaults : allNone)(pv.preview) })
    );
    if (!r.ok) throw new Error(`createPlan: ${JSON.stringify(r)}`);
    const bookings = await db.booking.findMany({ where: { programId: r.programId }, orderBy: { scheduledFor: "asc" } });
    return { programId: r.programId, patientId, bookingIds: bookings.map((b) => b.id), m };
  }
  /**
   * La foto y la seña como las deja el alta de C-PSM2/3. Tolerante: si el alta (PSM-PLAN) ya las escribió, usa esas; si no,
   * las pone por SQL (así el caso prueba el CICLO DE VIDA aunque el alta todavía no exista).
   */
  async function ensureDeposit(p: { programId: string; patientId: string }, o: { paid?: boolean } = {}) {
    await db.$executeRawUnsafe(`UPDATE "TreatmentProgram" SET "planRuleId" = $2 WHERE id = $1 AND "planRuleId" IS NULL`, p.programId, clinicRule);
    const live = await db.planDeposit.findFirst({ where: { programId: p.programId, status: { in: ["PENDING", "PAID"] } }, select: { id: true } });
    const id = live?.id ?? `psmt-dep-${uniqueSuffix()}`;
    if (!live) {
      await db.$executeRawUnsafe(
        `INSERT INTO "PlanDeposit" (id, "tenantId", "programId", "patientId", "practitionerId", "planRuleId", "amountCents",
           "idempotencyKey", "createdByUserId", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, ${NOW_SQL})`,
        id, T.tenantId, p.programId, p.patientId, T.practitionerId, clinicRule, SENA, `plandep:${p.programId}`, T.userId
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
  async function allocPaid(p: { programId: string; patientId: string }, depositId: string, bookingId: string) {
    await db.$executeRawUnsafe(
      `INSERT INTO "OnlineChargeAllocation" (id, "tenantId", "depositId", "programId", "patientId", "bookingId", cents, "createdByUserId")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      `psmt-al-${uniqueSuffix()}`, T.tenantId, depositId, p.programId, p.patientId, bookingId, CUOTA, T.userId
    );
    await runWithRls(T.tenantId, (tx) => applyOnlineChargeToBookingInTx(tx, { tenantId: T.tenantId, bookingId, effect: "mark-paid", copagoBasisCents: null }));
  }
  /** Plan «viejo» por SQL (sin foto), con un turno pasado CONFIRMED: el caso de C-PSM16. */
  async function oldPlan(o: { practitionerId?: string | null; archived?: boolean } = {}) {
    seq += 1;
    const resp = o.practitionerId === undefined ? T.practitionerId : o.practitionerId;
    const patientId = await addPatient(db, T);
    const p = await db.treatmentProgram.create({
      data: {
        tenantId: T.tenantId, patientId, title: `Plan viejo ${uniqueSuffix()}`, totalSessions: 10, frequency: 1, startDate: new Date(),
        discipline: "KINESIOLOGY", practitionerId: resp, serviceId: T.serviceId, pricingMode: "PER_SESSION", pricePerSessionCents: CUOTA,
        archivedAt: o.archived ? new Date() : null,
      },
      select: { id: true },
    });
    const when = new Date(Date.now() - 2 * HOUR - seq * 60_000);
    const sessionId = await addPlanSession(db, p.id, { index: 1, practitionerId: resp ?? T.practitionerId, scheduledFor: when, priceCents: CUOTA });
    const b = await db.booking.create({
      data: {
        tenantId: T.tenantId, patientId, practitionerId: resp ?? T.practitionerId, serviceId: T.serviceId, scheduledFor: when, durationMin: 45,
        status: "CONFIRMED", copagoCents: CUOTA, pricedByPlan: true, programId: p.id, sessionId, idempotencyKey: randomUUID(),
      },
    });
    return { programId: p.id, patientId, booking: b };
  }
  const program = (id: string) => db.treatmentProgram.findUniqueOrThrow({ where: { id } });
  const deposits = (programId: string) => db.planDeposit.findMany({ where: { programId }, orderBy: { createdAt: "asc" } });

  // ── alta (C-PSM2 / C-PSM3) ──────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-PSM-PLAN1] el alta deja la foto vigente y la seña PENDING de $20.000 con clave `plandep:<programId>`", async () => {
    const p = await newPlan();
    asAnonymous();
    expect((await program(p.programId)).planRuleId).toBe(clinicRule);
    const ds = await deposits(p.programId);
    expect(ds).toHaveLength(1);
    expect(ds[0]).toMatchObject({
      status: "PENDING",
      amountCents: SENA,
      idempotencyKey: `plandep:${p.programId}`,
      practitionerId: T.practitionerId,
      patientId: p.patientId,
      planRuleId: clinicRule,
      createdByUserId: T.userId,
      paidAt: null,
    });
  }, T_OUT);

  it("[CF6-PSM-PLAN2] plan sin precio → foto y sin seña; profesional con regla propia apagada → sin foto y sin seña", async () => {
    const free = await newPlan({ priced: false, sessions: 3 });
    expect((await program(free.programId)).planRuleId).toBe(clinicRule);
    expect(await deposits(free.programId)).toEqual([]);
    const off = await newPlan({ practitionerId: pro2.practitionerId, sessions: 3 });
    asAnonymous();
    expect((await program(off.programId)).planRuleId).toBeNull();
    expect(await deposits(off.programId)).toEqual([]);
  }, T_OUT);

  // ── ciclo de vida (C-PSM11, P0-9) ───────────────────────────────────────────────────────────────────────────────

  it("[CF6-PSM-PLAN3] cancelar o archivar el plan con la seña PENDING → WAIVED `plan_closed` en la misma tx", async () => {
    const a = await newPlan({ sessions: 3 });
    const da = await ensureDeposit(a);
    const pa = await program(a.programId);
    expect(await changePlanStatus({ programId: a.programId, expectedUpdatedAt: pa.updatedAt.toISOString(), to: "CANCELLED" })).toMatchObject({ ok: true });
    const wa = await db.planDeposit.findUniqueOrThrow({ where: { id: da } });
    expect(wa).toMatchObject({ status: "WAIVED", waiveReason: "plan_closed", paidVia: null });
    expect(wa.waivedAt).not.toBeNull();

    const b = await newPlan({ sessions: 3 });
    const dbb = await ensureDeposit(b);
    const pb = await program(b.programId);
    expect(await archivePlan({ programId: b.programId, expectedUpdatedAt: pb.updatedAt.toISOString(), cancelOpen: true })).toMatchObject({ ok: true });
    asAnonymous();
    expect(await db.planDeposit.findUniqueOrThrow({ where: { id: dbb } })).toMatchObject({ status: "WAIVED", waiveReason: "plan_closed" });
  }, T_OUT);

  it("[CF6-PSM-PLAN4] cancelar con la seña pagada en turnos futuros → asignaciones `released`, seña PAID, su plata a favor", async () => {
    // PSM-PLAN (fixture, W2c): 10 sesiones para que la seña que ahora nace en el alta sea la de $20.000 (`SENA`, 20 % de
    // 10 × $10.000). Con 3 sesiones el alta la crea de $6.000 y las dos asignaciones de $10.000 de abajo superan la fuente
    // (P0001 del guard de M38): el caso se escribió cuando la seña la insertaba `ensureDeposit` por SQL.
    const p = await newPlan({ sessions: 10, booked: true });
    expect(p.bookingIds).toHaveLength(10);
    const d = await ensureDeposit(p, { paid: true });
    expect(await db.planDeposit.findUniqueOrThrow({ where: { id: d } })).toMatchObject({ amountCents: SENA });
    await allocPaid(p, d, p.bookingIds[0]);
    await allocPaid(p, d, p.bookingIds[1]);
    const pr = await program(p.programId);
    expect(await changePlanStatus({ programId: p.programId, expectedUpdatedAt: pr.updatedAt.toISOString(), to: "CANCELLED" })).toMatchObject({ ok: true });
    asAnonymous();
    const allocs = await db.onlineChargeAllocation.findMany({ where: { depositId: d } });
    expect(allocs).toHaveLength(2);
    for (const a of allocs) expect(a).toMatchObject({ reverseReason: "released" });
    expect(await db.planDeposit.findUniqueOrThrow({ where: { id: d } })).toMatchObject({ status: "PAID", paidVia: "MANUAL" });
    const money = (await runWithRls(T.tenantId, (tx) => planMoneyByProgramInTx(tx, T.tenantId, [p.programId]))).get(p.programId);
    expect(money).toMatchObject({ creditCents: SENA });
  }, T_OUT);

  it("[CF6-PSM-PLAN5] «sin precio»: con la seña pagada se rechaza; con la seña pendiente se permite y la seña queda WAIVED `plan_closed`", async () => {
    const paid = await newPlan({ sessions: 3 });
    const dPaid = await ensureDeposit(paid, { paid: true });
    const pp = await program(paid.programId);
    expect(await repricePlan({ programId: paid.programId, expectedUpdatedAt: pp.updatedAt.toISOString(), pricing: null })).toMatchObject({
      ok: false,
      error: PLAN_PAY_COPY.hasPlanPayments,
    });
    expect(await program(paid.programId)).toMatchObject({ pricingMode: "PER_SESSION", pricePerSessionCents: CUOTA });
    expect(await db.planDeposit.findUniqueOrThrow({ where: { id: dPaid } })).toMatchObject({ status: "PAID" });

    const pend = await newPlan({ sessions: 3 });
    const dPend = await ensureDeposit(pend);
    const pq = await program(pend.programId);
    expect(await repricePlan({ programId: pend.programId, expectedUpdatedAt: pq.updatedAt.toISOString(), pricing: null })).toMatchObject({ ok: true });
    asAnonymous();
    expect(await db.planDeposit.findUniqueOrThrow({ where: { id: dPend } })).toMatchObject({ status: "WAIVED", waiveReason: "plan_closed" });
  }, T_OUT);

  it("[CF6-PSM-PLAN6] sacar del plan un turno con un cargo vivo → rechazo; sin cargo sale (control)", async () => {
    const p = await newPlan({ sessions: 3, booked: true });
    await db.$executeRawUnsafe(`UPDATE "TreatmentProgram" SET "planRuleId" = $2 WHERE id = $1 AND "planRuleId" IS NULL`, p.programId, clinicRule);
    const [withFee, control] = p.bookingIds;
    for (const id of [withFee, control]) {
      await db.$executeRawUnsafe(`UPDATE "Booking" SET status = 'NO_SHOW', "noShowByUserId" = $2 WHERE id = $1`, id, T.userId);
    }
    await db.$executeRawUnsafe(
      `INSERT INTO "BookingFee" (id, "tenantId", "bookingId", "patientId", "practitionerId", kind, "ruleId", "planRuleId", "amountCents",
         "depositAppliedCents", status, origin, "idempotencyKey", "createdByUserId", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, 'NO_SHOW', NULL, $6, $7, 0, 'PENDING', 'STAFF', $8, $9, ${NOW_SQL})`,
      `psmt-fee-${uniqueSuffix()}`, T.tenantId, withFee, p.patientId, T.practitionerId, clinicRule, CUOTA, `fee:${randomUUID()}`, T.userId
    );
    asUser(T.userId);
    const c = await db.booking.findUniqueOrThrow({ where: { id: control } });
    const ok = await removeBookingFromPlan({ bookingId: control, expectedUpdatedAt: c.updatedAt.toISOString() });
    const f = await db.booking.findUniqueOrThrow({ where: { id: withFee } });
    const r = await removeBookingFromPlan({ bookingId: withFee, expectedUpdatedAt: f.updatedAt.toISOString() });
    asAnonymous();
    expect(ok).toMatchObject({ ok: true });
    expect(r).toMatchObject({ ok: false });
    expect((await db.booking.findUniqueOrThrow({ where: { id: withFee } })).programId).toBe(p.programId);
  }, T_OUT);

  // ── «Aplicar la regla vigente» (C-PSM16) ────────────────────────────────────────────────────────────────────────

  it("[CF6-PSM-PLAN7] «Aplicar la regla vigente»: solo si es NULL, sin seña, con audit; segundo intento sin cambios; rechazos", async () => {
    const p = await oldPlan();
    const archived = await oldPlan({ archived: true });
    const orphan = await oldPlan({ practitionerId: null });
    const ofPro2 = await oldPlan({ practitionerId: pro2.practitionerId }); // su regla vigente no tiene multa
    const apply = applyPlanPolicyRule;
    const at = async (id: string) => (await program(id)).updatedAt.toISOString();

    asUser(sec.userId);
    expect(await apply({ programId: p.programId, expectedUpdatedAt: await at(p.programId), expectedPlanRuleId: clinicRule })).toMatchObject({ ok: false });
    expect((await program(p.programId)).planRuleId).toBeNull();

    asUser(T.userId);
    // CAS de la versión (W1-REV-1): si la vigente no es la que mostró el `useConfirm`, no escribe (se vuelve a preguntar).
    expect(await apply({ programId: p.programId, expectedUpdatedAt: await at(p.programId), expectedPlanRuleId: pro2Rule })).toMatchObject({ ok: false });
    expect((await program(p.programId)).planRuleId).toBeNull();
    expect(await apply({ programId: p.programId, expectedUpdatedAt: await at(p.programId), expectedPlanRuleId: clinicRule })).toMatchObject({ ok: true });
    expect((await program(p.programId)).planRuleId).toBe(clinicRule);
    expect(await deposits(p.programId)).toEqual([]);
    const audits = await db.auditEvent.findMany({ where: { tenantId: T.tenantId, action: "plan_policy_rule.apply" } });
    expect(audits).toHaveLength(1);
    expect(audits[0].payload).toMatchObject({ programId: p.programId, planRuleId: clinicRule });

    const after = await program(p.programId);
    await apply({ programId: p.programId, expectedUpdatedAt: after.updatedAt.toISOString(), expectedPlanRuleId: clinicRule });
    expect(await program(p.programId)).toMatchObject({ planRuleId: clinicRule, updatedAt: after.updatedAt });
    expect(await db.auditEvent.count({ where: { tenantId: T.tenantId, action: "plan_policy_rule.apply" } })).toBe(1);

    for (const [x, expectedPlanRuleId] of [[archived, clinicRule], [orphan, clinicRule], [ofPro2, pro2Rule]] as const) {
      expect(await apply({ programId: x.programId, expectedUpdatedAt: await at(x.programId), expectedPlanRuleId })).toMatchObject({ ok: false });
      expect((await program(x.programId)).planRuleId).toBeNull();
    }
    // W2-REV-2 (INT-W2, default hasta que decida Martin): un plan cancelado o terminado tampoco (la foto rige solo con el
    // plan vivo: `loadFeeFactsInTx` la ignora en uno cerrado). Sin foto ni audit nuevos.
    for (const status of ["CANCELLED", "COMPLETED"] as const) {
      const x = await oldPlan();
      await db.treatmentProgram.update({ where: { id: x.programId }, data: { status } });
      expect(await apply({ programId: x.programId, expectedUpdatedAt: await at(x.programId), expectedPlanRuleId: clinicRule })).toMatchObject({
        ok: false,
        error: PLAN_ENGINE_COPY.applyRuleClosed,
      });
      expect((await program(x.programId)).planRuleId).toBeNull();
    }
    expect(await db.auditEvent.count({ where: { tenantId: T.tenantId, action: "plan_policy_rule.apply" } })).toBe(1);
    asAnonymous();
  }, T_OUT);

  it("[CF6-PSM-PLAN8] después de aplicar la regla, marcar Ausente un turno del plan pregunta por el cargo (100 % de la cuota)", async () => {
    const p = await oldPlan();
    asUser(T.userId);
    const before = await setBookingStatus(p.booking.id, "NO_SHOW", p.booking.updatedAt.toISOString());
    expect(before).not.toHaveProperty("feePrompt"); // sin foto, no pregunta (sigue siendo un plan viejo)
    // El intento de arriba cerró el turno: se vuelve a CONFIRMED por SQL para repetir con la regla aplicada.
    await db.$executeRawUnsafe(`UPDATE "Booking" SET status = 'CONFIRMED', "noShowAt" = NULL, "noShowByUserId" = NULL WHERE id = $1`, p.booking.id);
    const apply = applyPlanPolicyRule;
    expect(
      await apply({ programId: p.programId, expectedUpdatedAt: (await program(p.programId)).updatedAt.toISOString(), expectedPlanRuleId: clinicRule })
    ).toMatchObject({ ok: true });
    const b = await db.booking.findUniqueOrThrow({ where: { id: p.booking.id } });
    const r = await setBookingStatus(b.id, "NO_SHOW", b.updatedAt.toISOString());
    asAnonymous();
    expect(r).toMatchObject({ ok: false, feePrompt: { kind: "NO_SHOW", quoteCents: CUOTA, prepaidCents: 0, owedCents: CUOTA } });
    expect(await db.bookingFee.count({ where: { bookingId: b.id } })).toBe(0);
  }, T_OUT);

  it("[CF6-PSM-ZF1-10] W2-REV-5: «Aplicar la regla vigente» escribe y lee la versión nueva en UNA sentencia (UPDATE … RETURNING)", async () => {
    const p = await oldPlan();
    const before = await program(p.programId);
    asUser(T.userId);
    const { result: r, m } = await measure(() =>
      applyPlanPolicyRule({ programId: p.programId, expectedUpdatedAt: before.updatedAt.toISOString(), expectedPlanRuleId: clinicRule })
    );
    asAnonymous();
    expect(r).toMatchObject({ ok: true });
    const after = await program(p.programId);
    expect(after.planRuleId).toBe(clinicRule);
    // El `updatedAt` que devuelve la action es el de la fila (el próximo CAS del panel lo manda tal cual) y se movió.
    expect(+after.updatedAt).toBeGreaterThan(+before.updatedAt);
    if (r.ok) expect(r.data.updatedAt).toBe(after.updatedAt.toISOString());
    console.info("[CF6-PSM-ZF1-10] sentencias de aplicar la regla", m.statements);
    expect(m.transactions).toBe(1);
    expect(m.statements).toBeLessThanOrEqual(ZF1_APPLY_RULE_BUDGET);
  }, T_OUT);

  // ── PSM-PLAN (W2c): presupuesto del alta y los otros caminos del cierre ──────────────────────────────────────────

  it("[CF6-PSM-PLAN9] alta: la seña cuesta +1 sentencia (la regla ya se lee siempre) y el total sigue ≤ 60; cerrar el plan por P7 o archivar uno ya cancelado perdona la seña PENDING", async () => {
    // (a) Mismo alta y mismo responsable (3 sesiones, sin turnos), con la regla del consultorio: con precio nace la seña;
    //     sin precio hay foto pero no seña. La única diferencia es el INSERT de la seña (C-PSM15: +1 regla siempre, +1 si
    //     nace la seña). No se compara con pro2: el aviso post-commit al responsable que no es quien crea suma lo suyo.
    const withDep = await newPlan({ sessions: 3 });
    const noDep = await newPlan({ sessions: 3, priced: false });
    const noRule = await newPlan({ practitionerId: pro2.practitionerId, sessions: 3 });
    asAnonymous();
    console.info("[CF6-PSM-PLAN9] sentencias del alta", {
      withDeposit: withDep.m.statements,
      ruleWithoutDeposit: noDep.m.statements,
      noRuleOtherPractitioner: noRule.m.statements,
    });
    expect(await deposits(withDep.programId)).toHaveLength(1);
    expect(await deposits(noDep.programId)).toEqual([]);
    expect((await program(noDep.programId)).planRuleId).toBe(clinicRule);
    expect(withDep.m.transactions).toBe(1);
    expect(withDep.m.statements - noDep.m.statements).toBe(1);
    expect(withDep.m.statements).toBeLessThanOrEqual(60);

    // (b) Cancelar cancelando los turnos (P7, `cancelPlanFutureWithMoneyInTx`): la seña PENDING sola ya entra por la plata
    //     (P0-9) y se perdona con los ids de `releaseOnPlanCancel`, sin `waivedByUserId` (la perdona el cierre); el audit
    //     del plan lo cuenta.
    const booked = await newPlan({ sessions: 2, booked: true });
    expect(booked.bookingIds).toHaveLength(2);
    const [dep] = await deposits(booked.programId);
    expect(dep).toMatchObject({ status: "PENDING" });
    asUser(T.userId);
    const pr = await program(booked.programId);
    const r = await changePlanStatus({
      programId: booked.programId,
      expectedUpdatedAt: pr.updatedAt.toISOString(),
      to: "CANCELLED",
      futureBookings: "cancel",
      confirm: true,
    });
    asAnonymous();
    expect(r).toMatchObject({ ok: true });
    expect(await db.planDeposit.findUniqueOrThrow({ where: { id: dep.id } })).toMatchObject({
      status: "WAIVED",
      waiveReason: "plan_closed",
      waivedByUserId: null,
      paidVia: null,
    });
    expect(await db.booking.count({ where: { programId: booked.programId, status: "CANCELLED" } })).toBe(2);
    const audit = await db.auditEvent.findFirst({
      where: { tenantId: T.tenantId, action: "program.status", entityId: booked.programId },
      orderBy: { createdAt: "desc" },
    });
    expect(audit?.payload).toMatchObject({ to: "CANCELLED", planDepositsWaived: 1 });

    // (c) Archivar directo un plan que ya estaba CANCELLED con la seña todavía PENDING (dato de antes de M38): la perdona.
    const legacy = await newPlan({ sessions: 2 });
    const [ld] = await deposits(legacy.programId);
    await db.$executeRawUnsafe(`UPDATE "TreatmentProgram" SET status = 'CANCELLED' WHERE id = $1`, legacy.programId);
    asUser(T.userId);
    const lp = await program(legacy.programId);
    expect(await archivePlan({ programId: legacy.programId, expectedUpdatedAt: lp.updatedAt.toISOString() })).toMatchObject({ ok: true });
    asAnonymous();
    expect(await db.planDeposit.findUniqueOrThrow({ where: { id: ld.id } })).toMatchObject({ status: "WAIVED", waiveReason: "plan_closed" });
    expect((await program(legacy.programId)).archivedAt).not.toBeNull();
  }, T_OUT);

  // ── CF6d · QF-PSM (decisión de Martin del 18-nov sobre W2-REV-7) ────────────────────────────────────────────────

  /** Lo que el portal le pide de la seña a ese plan (`depositDueCents` del estado de cuenta: la oferta «Pagar la seña» de
   *  Pagos sale de este mismo campo, `wantsDeposit` en `lib/portal-payments-page-internal.ts`). */
  async function portalDepositDue(p: { programId: string; patientId: string }): Promise<number | undefined> {
    const t = await db.tenant.findUniqueOrThrow({ where: { id: T.tenantId }, select: { id: true, slug: true, name: true, vertical: true, publicEmail: true } });
    const account = await loadPortalAccount({ tenantId: T.tenantId, patientId: p.patientId, tenant: t, modules: new Set<TenantModule>(["planes" as TenantModule]) });
    return account.plans.find((x) => x.programId === p.programId)?.depositDueCents;
  }

  it("[CF6D-PSM1] W2-REV-7: pasar el plan a Finalizado perdona la seña PENDING (WAIVED `plan_closed`, misma tx); reactivarlo no la regenera y el portal deja de pedirla", async () => {
    // (a) Con turnos futuros y «cancelarlos» (la rama de `applyFutureBookingsInTx` que NO es P7: el lock del turno va antes
    //     que el de la seña, paso 2 → 3 de C-PSM12).
    const a = await newPlan({ sessions: 3, booked: true });
    expect(a.bookingIds).toHaveLength(3);
    const [da] = await deposits(a.programId);
    expect(da).toMatchObject({ status: "PENDING", amountCents: 6_000_00 }); // 20 % de 3 × $10.000
    expect(await portalDepositDue(a)).toBe(6_000_00); // control: antes de finalizar, el portal la pide
    asUser(T.userId);
    const pa = await program(a.programId);
    const ra = await changePlanStatus({ programId: a.programId, expectedUpdatedAt: pa.updatedAt.toISOString(), to: "COMPLETED", futureBookings: "cancel" });
    asAnonymous();
    expect(ra).toMatchObject({ ok: true, data: { status: "COMPLETED" } });
    const wa = await db.planDeposit.findUniqueOrThrow({ where: { id: da.id } });
    expect(wa).toMatchObject({ status: "WAIVED", waiveReason: "plan_closed", waivedByUserId: null, paidVia: null, paidAt: null });
    expect(wa.waivedAt).not.toBeNull();
    expect(await db.booking.count({ where: { programId: a.programId, status: "CANCELLED" } })).toBe(3);
    const audit = await db.auditEvent.findFirst({
      where: { tenantId: T.tenantId, action: "program.status", entityId: a.programId },
      orderBy: { createdAt: "desc" },
    });
    expect(audit?.payload).toMatchObject({ from: "ACTIVE", to: "COMPLETED", planDepositsWaived: 1 });
    expect(await portalDepositDue(a)).toBeUndefined();

    // (b) Sin turnos y «dejarlos» (la otra rama: una sola sentencia, el UPDATE toma el lock de la seña).
    const b = await newPlan({ sessions: 3 });
    const [dbb] = await deposits(b.programId);
    expect(dbb).toMatchObject({ status: "PENDING" });
    asUser(T.userId);
    const pb = await program(b.programId);
    expect(await changePlanStatus({ programId: b.programId, expectedUpdatedAt: pb.updatedAt.toISOString(), to: "COMPLETED", futureBookings: "keep" })).toMatchObject({ ok: true });
    asAnonymous();
    expect(await db.planDeposit.findUniqueOrThrow({ where: { id: dbb.id } })).toMatchObject({ status: "WAIVED", waiveReason: "plan_closed" });

    // (c) D-CF6-B17: reactivar el plan finalizado NO regenera la seña (sigue la misma fila WAIVED, ninguna PENDING nueva) y el
    //     portal no la vuelve a pedir.
    asUser(T.userId);
    const pc = await program(b.programId);
    expect(
      await changePlanStatus({ programId: b.programId, expectedUpdatedAt: pc.updatedAt.toISOString(), to: "ACTIVE", confirm: true })
    ).toMatchObject({ ok: true, data: { status: "ACTIVE" } });
    asAnonymous();
    const after = await deposits(b.programId);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: dbb.id, status: "WAIVED", waiveReason: "plan_closed" });
    expect(await portalDepositDue(b)).toBeUndefined();

    // (d) Control: pausar NO es cerrar; la seña sigue PENDING (la letra de C-PSM11 + W2-REV-7: cancelar, archivar, finalizar).
    const c = await newPlan({ sessions: 3 });
    const [dc] = await deposits(c.programId);
    asUser(T.userId);
    const pp = await program(c.programId);
    expect(await changePlanStatus({ programId: c.programId, expectedUpdatedAt: pp.updatedAt.toISOString(), to: "PAUSED", futureBookings: "keep" })).toMatchObject({ ok: true });
    asAnonymous();
    expect(await db.planDeposit.findUniqueOrThrow({ where: { id: dc.id } })).toMatchObject({ status: "PENDING" });
  }, T_OUT);
});
