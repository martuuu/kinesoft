/**
 * [AUS-FEE1..12] · BC3 W2, núcleo y acciones del cargo por ausencia (AUS-FEE: `lib/booking-fees-internal.ts` y
 * `lib/booking-fees.ts`). Tests propios de la sesión (INT-W1-H2: §F no le dio IDs). Diseño: `wip-20/bc-design-aus.md`
 * C-AUS1 (regla), C-AUS2 (la mayor; lo pagado de antemano sin asignaciones del plan ni cobros con reintegro: AUS-K-H6),
 * C-AUS5 (nunca toca el copago), C-AUS6 (locks), C-AUS7 (perdonar / generar ≤ 30 días / reactivar), C-AUS8 (link, mail sin
 * PHI) y C-AUS9 («Debe $X» en 1 sentencia, ≤ 200).
 *
 * Símbolos reales contra Postgres en los 3 roles; se reemplazan la red de MP (fake), el rate limit, la sesión y, para
 * leer el mail, `sendEmail` se envuelve (llama al real: el EmailLog se escribe igual).
 */
import { vi, describe, it, expect, beforeAll, afterAll } from "vitest";

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }),
}));
vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});
const sentMail = vi.hoisted(() => [] as { kind: string; subject: string; html?: string; text?: string; entityId?: string | null }[]);
vi.mock("@/lib/email", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/email")>();
  return {
    ...actual,
    sendEmail: async (input: Parameters<typeof actual.sendEmail>[0]) => {
      sentMail.push({ kind: input.kind, subject: input.subject, html: input.html, text: input.text, entityId: input.entityId });
      return actual.sendEmail(input);
    },
  };
});

import { randomBytes, randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { runWithRls } from "@/lib/rls";
import {
  afterFeeCommitted,
  createFeeInTx,
  generateBookingFeeInTx,
  quoteFeeInTx,
  waiveOnReactivateInTx,
} from "@/lib/booking-fees-internal";
import {
  collectBookingFee,
  generateBookingFee,
  getBookingFees,
  getPatientFeeDues,
  getPatientFeesToCollect,
  resendBookingFeeLink,
  uncollectBookingFee,
  waiveBookingFee,
} from "@/lib/booking-fees";
import { bookingFeeConcept } from "@/lib/booking-fee-message-logic";
import { measure } from "@/tests/helpers/query-counter";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import { connectFakeAccount, installFakeMp, type FakeAccount, type InstalledFakeMp } from "@/tests/helpers/mp-connect-fake";
import { addPlanBooking, createPlan } from "@/tests/helpers/plan-factory";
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
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const FEE = 5000_00;
const NOW_SQL = `(now() AT TIME ZONE 'UTC')`;
const T_OUT = 120_000;

describe.skipIf(!RUN)("[AUS-FEE] núcleo y acciones del cargo por ausencia (C-AUS1/2/5/6/7/8/9)", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let acc: FakeAccount;
  let fake: InstalledFakeMp | null = null;
  let assistant: { userId: string; practitionerId: string };
  let pro2: { userId: string; practitionerId: string };
  let ruleId: string;
  let slot = 0;

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    T = await createEphemeralTenant(db);
    fake = installFakeMp({});
    acc = await connectFakeAccount(db, T, {});
    assistant = await addPractitioner(db, T, "ASSISTANT");
    pro2 = await addPractitioner(db, T, "PRACTITIONER");
    await db.tenant.update({ where: { id: T.tenantId }, data: { portalCancelMinMinutes: 24 * 60 } });
    ruleId = `ausfee-rule-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "AbsenceFeeRule" (id, "tenantId", "practitionerId", active, "amountKind", "fixedCents", "percentBps",
         "onNoShow", "onLateCancel", "chargeViaMp", "effectiveFrom", "effectiveTo", "createdByUserId")
       VALUES ($1, $2, NULL, true, 'FIXED', $3, NULL, true, true, true, '2026-01-01 00:00:00'::timestamp, NULL, $4)`,
      ruleId,
      T.tenantId,
      FEE,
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

  const patient = () => addPatient(db, T, { firstName: "Ana", lastName: "Pérez", email: `ana-${randomUUID().slice(0, 8)}@test.local` });

  async function booking(o: { inMs?: number; patientId?: string; practitionerId?: string; status?: "CONFIRMED" | "NO_SHOW" } = {}) {
    slot += 1;
    const patientId = o.patientId ?? (await patient());
    const b = await db.booking.create({
      data: {
        tenantId: T.tenantId,
        patientId,
        practitionerId: o.practitionerId ?? T.practitionerId,
        serviceId: T.serviceId,
        scheduledFor: new Date(Date.now() + (o.inMs ?? -2 * HOUR) + slot * MIN),
        durationMin: 45,
        status: o.status ?? "CONFIRMED",
        idempotencyKey: randomUUID(),
      },
      select: { id: true, scheduledFor: true, patientId: true, practitionerId: true },
    });
    return { ...b, patientId };
  }
  /** Cierra con un UPDATE (el trigger estampa la hora). `source` = la fuente que dejaría el camino. */
  async function close(id: string, status: "NO_SHOW" | "CANCELLED", source: string | null = null) {
    if (status === "CANCELLED") {
      await db.$executeRawUnsafe(
        `UPDATE "Booking" SET status = 'CANCELLED', "cancelSource" = COALESCE($2, 'UNKNOWN'), "cancelledByUserId" = $3 WHERE id = $1`,
        id,
        source,
        source === "STAFF" ? T.userId : null
      );
    } else {
      await db.$executeRawUnsafe(`UPDATE "Booking" SET status = 'NO_SHOW', "noShowByUserId" = $2 WHERE id = $1`, id, T.userId);
    }
  }
  /** Cobro del turno ya PAID (LINK ACTIVE → PAID por SQL, como `aus-mig`). */
  async function paid(o: { bookingId: string; patientId: string; kind?: "DEPOSIT" | "FULL"; amount: number; refundRequested?: boolean }) {
    const id = `ausfee-oc-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId", "bookingId",
         "amountCents", currency, concept, "publicToken", "createdByUserId", "expiresAt", "idempotencyKey", "createdAt", "updatedAt")
       VALUES ($1, $2, 'LINK', $3::"OnlineChargeKind", 'ACTIVE', $4, $5, $6, $7, $8, 'ARS', 'Seña', $9, $10,
               ${NOW_SQL} + interval '1 day', $11, ${NOW_SQL}, ${NOW_SQL})`,
      id,
      T.tenantId,
      o.kind ?? "DEPOSIT",
      acc.accountId,
      T.practitionerId,
      o.patientId,
      o.bookingId,
      o.amount,
      randomBytes(16).toString("base64url"),
      T.userId,
      `link:${randomUUID()}`
    );
    await db.$executeRawUnsafe(
      `UPDATE "OnlineCharge" SET status = 'PAID', "mpPaymentId" = $2, "paidAmountCents" = "amountCents", "approvedAt" = ${NOW_SQL},
         "settledAt" = ${NOW_SQL}, "paymentMethodId" = 'account_money', "paymentTypeId" = 'account_money', installments = 1,
         "mpStatus" = 'approved', "rawPayload" = $3::jsonb, "updatedAt" = ${NOW_SQL} WHERE id = $1`,
      id,
      String(Math.floor(Math.random() * 1e9)),
      JSON.stringify(o.refundRequested ? { refund: { state: "requested" } } : {})
    );
    return id;
  }
  /** Cargo directo por SQL (como `aus-bk`): PENDING, o ya cobrado (MANUAL / ONLINE / DEPOSIT). */
  async function insertFee(b: { id: string; patientId: string }, o: { via?: "MANUAL" | "ONLINE" | "DEPOSIT"; chargeId?: string } = {}) {
    const id = `ausfee-fee-${uniqueSuffix()}`;
    const deposit = o.via === "DEPOSIT";
    await db.$executeRawUnsafe(
      `INSERT INTO "BookingFee" (id, "tenantId", "bookingId", "patientId", "practitionerId", kind, "ruleId", "amountCents",
         "depositAppliedCents", status, origin, "idempotencyKey", "createdByUserId", "paidAt", "paidVia", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, 'NO_SHOW', $6, $7, $8, $9, 'STAFF', $10, $11,
               CASE WHEN $12 THEN ${NOW_SQL} ELSE NULL END, CASE WHEN $12 THEN 'DEPOSIT' ELSE NULL END, ${NOW_SQL})`,
      id,
      T.tenantId,
      b.id,
      b.patientId,
      T.practitionerId,
      ruleId,
      FEE,
      deposit ? FEE : 0,
      deposit ? "PAID" : "PENDING",
      `fee:${randomUUID()}`,
      T.userId,
      deposit
    );
    if (o.via === "MANUAL") {
      await db.$executeRawUnsafe(
        `UPDATE "BookingFee" SET status = 'PAID', "paidAt" = ${NOW_SQL}, "paidVia" = 'MANUAL', "paymentMethod" = 'CASH',
           "collectedById" = $2, "updatedAt" = ${NOW_SQL} WHERE id = $1`,
        id,
        T.userId
      );
    } else if (o.via === "ONLINE") {
      await db.$executeRawUnsafe(
        `UPDATE "BookingFee" SET status = 'PAID', "paidAt" = ${NOW_SQL}, "paidVia" = 'ONLINE', "paidChargeId" = $2,
           "updatedAt" = ${NOW_SQL} WHERE id = $1`,
        id,
        o.chargeId ?? `ausfee-oc-${uniqueSuffix()}`
      );
    }
    return id;
  }
  /** Link ACTIVE del cargo (como lo deja `createFeeLinkInTx`, sin preferencia). */
  async function feeLink(feeId: string, patientId: string, amount = FEE) {
    const c = await db.onlineCharge.create({
      data: {
        tenantId: T.tenantId,
        origin: "LINK",
        kind: "FREE",
        mpAccountId: acc.accountId,
        practitionerId: T.practitionerId,
        patientId,
        feeId,
        amountCents: amount,
        concept: "Cargo por ausencia",
        publicToken: randomBytes(16).toString("base64url"),
        createdByUserId: T.userId,
        expiresAt: new Date(Date.now() + 7 * DAY),
        idempotencyKey: `fee:${feeId}:auto`,
      },
      select: { id: true },
    });
    return c.id;
  }
  const feeRow = (id: string) => db.bookingFee.findUniqueOrThrow({ where: { id } });
  const version = async (id: string) => (await feeRow(id)).updatedAt.toISOString();
  /** El turno tomado como lo deja el caller (C-AUS6) y lo que corre adentro. */
  const lockedTx = <X,>(bookingId: string, fn: (tx: Prisma.TransactionClient) => Promise<X>) =>
    runWithRls(T.tenantId, async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Booking" WHERE "id" = ${bookingId} AND "tenantId" = ${T.tenantId} FOR UPDATE`;
      return fn(tx);
    });

  // ── cotizar (C-AUS1/2) ──────────────────────────────────────────────────────────────────────────────────────────

  it("[AUS-FEE1] cotizar: lo pagado de antemano suma DEPOSIT y FULL y saca el cobro con reintegro pedido (AUS-K-H6); plan, invitado y a tiempo no cotizan", async () => {
    const b = await booking();
    await paid({ bookingId: b.id, patientId: b.patientId, kind: "DEPOSIT", amount: 1000_00 });
    await paid({ bookingId: b.id, patientId: b.patientId, kind: "FULL", amount: 1500_00 });
    await paid({ bookingId: b.id, patientId: b.patientId, kind: "DEPOSIT", amount: 700_00, refundRequested: true });
    const now = new Date();
    const m = await measure(() =>
      runWithRls(T.tenantId, (tx) => quoteFeeInTx(tx, { tenantId: T.tenantId, bookingId: b.id, kind: "NO_SHOW", fromStatus: "CONFIRMED", now }))
    );
    const q = m.result;
    expect(q.facts?.prepaidCents).toBe(2500_00);
    expect(q.quote).toMatchObject({ kind: "fee", feeKind: "NO_SHOW", ruleId, quoteCents: FEE, prepaidCents: 2500_00, depositAppliedCents: 2500_00, owedCents: 2500_00, status: "PENDING", chargeViaMp: true });
    expect(m.m.statements).toBe(2); // turno + plata + plazo + precio en 1, la regla en 1

    // Invitado: sin regla (0 lecturas de la regla).
    slot += 1;
    const guest = await db.booking.create({
      data: { tenantId: T.tenantId, guestName: "Invitada", practitionerId: T.practitionerId, serviceId: T.serviceId, scheduledFor: new Date(Date.now() - HOUR - slot * MIN), durationMin: 45, status: "CONFIRMED", idempotencyKey: randomUUID() },
    });
    const g = await measure(() =>
      runWithRls(T.tenantId, (tx) => quoteFeeInTx(tx, { tenantId: T.tenantId, bookingId: guest.id, kind: "NO_SHOW", fromStatus: "CONFIRMED", now }))
    );
    expect(g.result.quote).toEqual({ kind: "none", reason: "guest" });
    expect(g.m.statements).toBe(1);

    // Plan (CF6b, P0-17: cambia de signo). SIN foto (`planRuleId` NULL, los planes de antes de M38) nunca cotiza, aunque el
    // consultorio tenga multa por turno; 1 sentencia (la foto viene en los hechos, C-PSM15).
    const pp = await patient();
    const plan = await createPlan(db, T, { patientId: pp, sessions: 1 });
    const pb = await addPlanBooking(db, T, { patientId: pp, programId: plan.programId, sessionId: plan.sessionIds[0], scheduledFor: new Date(Date.now() - 3 * HOUR) });
    const pm = await measure(() =>
      runWithRls(T.tenantId, (tx) => quoteFeeInTx(tx, { tenantId: T.tenantId, bookingId: pb, kind: "NO_SHOW", fromStatus: "CONFIRMED", now }))
    );
    expect(pm.result.quote).toEqual({ kind: "none", reason: "plan" });
    expect(pm.m.statements).toBe(1);
    // CON foto: cotiza SOLO por la regla del plan (C-PSM8 / D-CF6-B8): 50 % de la cuota ($5.000) = $2.500, no la multa por
    // turno ($5.000) ni lo pagado de antemano (D-CF6-B9: `prepaidCents` 0 aunque el turno tenga una seña PAID). 1 sentencia.
    const planRule = `ausfee-prule-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "PlanPolicyRule" (id, "tenantId", "practitionerId", "depositKind", "depositFixedCents", "depositPercentBps",
         "feeKind", "feeFixedCents", "feePercentBps", "feeOnNoShow", "feeOnLateCancel", "chargeViaMp", "effectiveFrom", "createdByUserId")
       VALUES ($1, $2, $3, 'NONE', NULL, NULL, 'PERCENT', NULL, 5000, true, false, false, '2026-01-01 00:00:00'::timestamp, $4)`,
      planRule,
      T.tenantId,
      pro2.practitionerId, // de OTRO profesional: la foto manda aunque no sea la regla vigente del responsable
      T.userId
    );
    const pf = await patient();
    const fplan = await createPlan(db, T, { patientId: pf, sessions: 1, data: { planRuleId: planRule } });
    const fb = await addPlanBooking(db, T, { patientId: pf, programId: fplan.programId, sessionId: fplan.sessionIds[0], scheduledFor: new Date(Date.now() - 3 * HOUR) });
    await paid({ bookingId: fb, patientId: pf, kind: "DEPOSIT", amount: 1000_00 });
    const fm = await measure(() =>
      runWithRls(T.tenantId, (tx) => quoteFeeInTx(tx, { tenantId: T.tenantId, bookingId: fb, kind: "NO_SHOW", fromStatus: "CONFIRMED", now }))
    );
    expect(fm.result.quote).toEqual({
      kind: "fee",
      scope: "plan",
      feeKind: "NO_SHOW",
      ruleId: null,
      planRuleId: planRule,
      quoteCents: 2500_00,
      prepaidCents: 0,
      depositAppliedCents: 0,
      owedCents: 2500_00,
      status: "PENDING",
      paidVia: null,
      chargeViaMp: false,
    });
    expect(fm.result.facts).toMatchObject({ prepaidCents: 1000_00, sessionPaid: false, planFeeBase: { planHasPrice: true, sessionPriceCents: 500_000 } });
    expect(fm.m.statements).toBe(1);
    // La foto no cobra la tardía → sin cargo; invitado / no CONFIRMED siguen afuera.
    const fl = await runWithRls(T.tenantId, (tx) => quoteFeeInTx(tx, { tenantId: T.tenantId, bookingId: fb, kind: "LATE_CANCEL", fromStatus: "CONFIRMED", now }));
    expect(fl.quote).toEqual({ kind: "none", reason: "kind-off" });
    const fp = await runWithRls(T.tenantId, (tx) => quoteFeeInTx(tx, { tenantId: T.tenantId, bookingId: fb, kind: "NO_SHOW", fromStatus: "PENDING", now }));
    expect(fp.quote).toEqual({ kind: "none", reason: "not-confirmed" });

    // Tardía: a 5 días es a tiempo; a 3 h, tarde; `assume` saltea el chequeo (A1 del portal).
    const far = await booking({ inMs: 5 * DAY });
    const onTime = await runWithRls(T.tenantId, (tx) => quoteFeeInTx(tx, { tenantId: T.tenantId, bookingId: far.id, kind: "LATE_CANCEL", fromStatus: "CONFIRMED", now }));
    expect(onTime.quote).toEqual({ kind: "none", reason: "on-time" });
    expect(onTime.facts?.cancelMinMinutes).toBe(24 * 60);
    const assumed = await runWithRls(T.tenantId, (tx) => quoteFeeInTx(tx, { tenantId: T.tenantId, bookingId: far.id, kind: "LATE_CANCEL", fromStatus: "CONFIRMED", now, late: "assume" }));
    expect(assumed.quote).toMatchObject({ kind: "fee", feeKind: "LATE_CANCEL", quoteCents: FEE });
    const near = await booking({ inMs: 3 * HOUR });
    const late = await runWithRls(T.tenantId, (tx) => quoteFeeInTx(tx, { tenantId: T.tenantId, bookingId: near.id, kind: "LATE_CANCEL", fromStatus: "CONFIRMED", now }));
    expect(late.quote).toMatchObject({ kind: "fee", feeKind: "LATE_CANCEL", owedCents: FEE });

    // Otro consultorio: no existe.
    const nf = await runWithRls(T.tenantId, (tx) => quoteFeeInTx(tx, { tenantId: T.tenantId, bookingId: "no-existe", kind: "NO_SHOW", fromStatus: "CONFIRMED", now }));
    expect(nf).toEqual({ quote: { kind: "none", reason: "not-found" }, facts: null });
  }, T_OUT);

  // ── crear (C-AUS2/8) ────────────────────────────────────────────────────────────────────────────────────────────

  it("[AUS-FEE2] crear: PENDING + link FREE de 7 días con clave `fee:<id>:auto` y concepto sin PHI + audit solo ids; el mismo nonce es replay; el copago no se toca", async () => {
    const b = await booking();
    await close(b.id, "NO_SHOW");
    const now = new Date();
    const nonce = randomUUID();
    const run = () =>
      lockedTx(b.id, async (tx) => {
        const q = await quoteFeeInTx(tx, { tenantId: T.tenantId, bookingId: b.id, kind: "NO_SHOW", fromStatus: "CONFIRMED", now });
        if (q.quote.kind !== "fee") throw new Error(`sin cotización: ${JSON.stringify(q.quote)}`);
        return createFeeInTx(tx, { tenantId: T.tenantId, bookingId: b.id, quote: q.quote, origin: "STAFF", createdByUserId: assistant.userId, actorUserId: assistant.userId, idempotencyNonce: nonce, now });
      });
    const r = await run();
    expect(r.kind).toBe("created");
    expect(r.fee).toMatchObject({ status: "PENDING", amountCents: FEE, depositAppliedCents: 0, owedCents: FEE });
    expect(await feeRow(r.fee.id)).toMatchObject({ origin: "STAFF", createdByUserId: assistant.userId, ruleId, patientId: b.patientId, practitionerId: T.practitionerId });
    const link = await db.onlineCharge.findFirstOrThrow({ where: { tenantId: T.tenantId, feeId: r.fee.id } });
    expect(r.linkChargeId).toBe(link.id);
    expect(link).toMatchObject({ origin: "LINK", kind: "FREE", status: "ACTIVE", bookingId: null, amountCents: FEE, idempotencyKey: `fee:${r.fee.id}:auto`, concept: bookingFeeConcept(b.scheduledFor), createdByUserId: assistant.userId, mpAccountId: acc.accountId });
    const days = (+link.expiresAt! - now.getTime()) / DAY;
    expect(days).toBeCloseTo(7, 3);
    const audits = await db.auditEvent.findMany({ where: { tenantId: T.tenantId, entityId: r.fee.id, action: "booking_fee.generate" } });
    expect(audits).toHaveLength(1);
    expect(audits[0].actorId).toBe(assistant.userId);
    expect(JSON.stringify(audits[0].payload)).not.toMatch(/Ana|Pérez|Kine|Sesi/);
    const svc = await db.service.findUniqueOrThrow({ where: { id: T.serviceId }, select: { name: true } });
    expect(link.concept).not.toContain(svc.name);
    // Replay: el mismo nonce no crea otro cargo ni otro link.
    const again = await run();
    expect(again).toMatchObject({ kind: "replay", fee: { id: r.fee.id } });
    expect(await db.bookingFee.count({ where: { tenantId: T.tenantId, bookingId: b.id } })).toBe(1);
    expect(await db.onlineCharge.count({ where: { tenantId: T.tenantId, feeId: r.fee.id } })).toBe(1);
    // C-AUS5: el turno no cambió de plata.
    expect(await db.booking.findUniqueOrThrow({ where: { id: b.id }, select: { copagoCents: true, paymentStatus: true, copagoPaidAt: true } })).toEqual({ copagoCents: null, paymentStatus: "UNPAID", copagoPaidAt: null });
  }, T_OUT);

  it("[AUS-FEE3] crear cubierto por lo pagado: nace PAID(DEPOSIT) sin link; `afterFeeCommitted` manda el mail sin PHI; con link abre la preferencia y el mail lleva el pago", async () => {
    const b = await booking();
    await paid({ bookingId: b.id, patientId: b.patientId, amount: 6000_00 });
    await close(b.id, "NO_SHOW");
    const now = new Date();
    const r = await lockedTx(b.id, async (tx) => {
      const q = await quoteFeeInTx(tx, { tenantId: T.tenantId, bookingId: b.id, kind: "NO_SHOW", fromStatus: "CONFIRMED", now });
      if (q.quote.kind !== "fee") throw new Error("sin cotización");
      return createFeeInTx(tx, { tenantId: T.tenantId, bookingId: b.id, quote: q.quote, origin: "STAFF", createdByUserId: T.userId, actorUserId: T.userId, idempotencyNonce: randomUUID(), now });
    });
    expect(r.fee).toMatchObject({ status: "PAID", depositAppliedCents: FEE, owedCents: 0 });
    expect(await feeRow(r.fee.id)).toMatchObject({ paidVia: "DEPOSIT" });
    expect(r.linkChargeId).toBeNull();
    sentMail.length = 0;
    await afterFeeCommitted(r.after);
    const covered = sentMail.filter((x) => x.kind === "booking_fee_patient" && x.entityId === r.fee.id);
    expect(covered).toHaveLength(1);
    expect(await db.emailLog.count({ where: { tenantId: T.tenantId, kind: "booking_fee_patient", entity: "BookingFee", entityId: r.fee.id } })).toBe(1);

    // Con link: la preferencia se abre después del commit y el mail lleva el link.
    const b2 = await booking();
    await close(b2.id, "NO_SHOW");
    const r2 = await lockedTx(b2.id, async (tx) => {
      const q = await quoteFeeInTx(tx, { tenantId: T.tenantId, bookingId: b2.id, kind: "NO_SHOW", fromStatus: "CONFIRMED", now });
      if (q.quote.kind !== "fee") throw new Error("sin cotización");
      return createFeeInTx(tx, { tenantId: T.tenantId, bookingId: b2.id, quote: q.quote, origin: "STAFF", createdByUserId: T.userId, actorUserId: T.userId, idempotencyNonce: randomUUID(), now });
    });
    if (!r2.linkChargeId) throw new Error("sin link");
    expect((await db.onlineCharge.findUniqueOrThrow({ where: { id: r2.linkChargeId } })).preferenceId).toBeNull();
    sentMail.length = 0;
    await afterFeeCommitted(r2.after);
    const c = await db.onlineCharge.findUniqueOrThrow({ where: { id: r2.linkChargeId } });
    expect(c.status).toBe("ACTIVE");
    expect(c.preferenceId).toBeTruthy();
    const mail = sentMail.find((x) => x.entityId === r2.fee.id);
    expect(mail?.html).toContain(`/pagar/${c.publicToken}`);
    const [svc, pro] = await Promise.all([
      db.service.findUniqueOrThrow({ where: { id: T.serviceId }, select: { name: true } }),
      db.userProfile.findUniqueOrThrow({ where: { id: T.userId }, select: { fullName: true } }),
    ]);
    // El nombre del consultorio SÍ va (marca); en la factory el titular se llama igual que el consultorio, así que se
    // compara solo lo que no es la marca.
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: T.tenantId }, select: { name: true } });
    const forbidden = [svc.name, pro.fullName, "Ana", "Pérez"].filter((x): x is string => !!x && x.length > 2 && x !== tenant.name);
    for (const m of [...covered, mail!]) {
      const all = `${m.subject}\n${m.html}\n${m.text}`;
      for (const w of forbidden) expect(all).not.toContain(w);
    }
  }, T_OUT);

  // ── cobrar, anular el cobro y perdonar (C-AUS5/7) ───────────────────────────────────────────────────────────────

  it("[AUS-FEE4] cobrar a mano (la Secretaria): PAID(MANUAL) con medio y quién, link anulado `collected`, audit; versión vieja → stale sin escribir", async () => {
    const b = await booking();
    await close(b.id, "NO_SHOW");
    const feeId = await insertFee(b);
    const linkId = await feeLink(feeId, b.patientId);
    const v = await version(feeId);
    asUser(assistant.userId);
    const stale = await collectBookingFee({ feeId, method: "CASH", expectedUpdatedAt: new Date(Date.parse(v) - 1000).toISOString() });
    expect(stale).toMatchObject({ ok: false, code: "stale" });
    expect((await feeRow(feeId)).status).toBe("PENDING");
    const r = await collectBookingFee({ feeId, method: "TRANSFER", expectedUpdatedAt: v });
    asAnonymous();
    expect(r).toMatchObject({ ok: true });
    expect(await feeRow(feeId)).toMatchObject({ status: "PAID", paidVia: "MANUAL", paymentMethod: "TRANSFER", collectedById: assistant.userId });
    expect(await db.onlineCharge.findUniqueOrThrow({ where: { id: linkId } })).toMatchObject({ status: "CANCELLED", cancelReason: "collected" });
    expect(await db.auditEvent.count({ where: { tenantId: T.tenantId, entityId: feeId, action: "booking_fee.collect" } })).toBe(1);
    expect(await db.booking.findUniqueOrThrow({ where: { id: b.id }, select: { paymentStatus: true, copagoPaidAt: true } })).toEqual({ paymentStatus: "UNPAID", copagoPaidAt: null });
    // Cobrar otra vez → ya no está pendiente.
    asUser(assistant.userId);
    const twice = await collectBookingFee({ feeId, method: "CASH", expectedUpdatedAt: await version(feeId) });
    asAnonymous();
    expect(twice).toMatchObject({ ok: false, code: "notPending" });
  }, T_OUT);

  it("[AUS-FEE5] anular el cobro: PAID(MANUAL) → PENDING limpio + audit; sobre un PENDING → notPending; un profesional ajeno no cobra ni anula", async () => {
    const b = await booking();
    await close(b.id, "NO_SHOW");
    const feeId = await insertFee(b, { via: "MANUAL" });
    asUser(pro2.userId);
    expect(await uncollectBookingFee({ feeId, expectedUpdatedAt: await version(feeId) })).toMatchObject({ ok: false, code: "forbidden" });
    asUser(T.userId);
    const r = await uncollectBookingFee({ feeId, expectedUpdatedAt: await version(feeId) });
    expect(r).toMatchObject({ ok: true });
    expect(await feeRow(feeId)).toMatchObject({ status: "PENDING", paidAt: null, paidVia: null, paymentMethod: null, collectedById: null });
    expect(await db.auditEvent.count({ where: { tenantId: T.tenantId, entityId: feeId, action: "booking_fee.uncollect" } })).toBe(1);
    expect(await uncollectBookingFee({ feeId, expectedUpdatedAt: await version(feeId) })).toMatchObject({ ok: false, code: "notPending" });
    asUser(pro2.userId);
    expect(await collectBookingFee({ feeId, method: "CASH", expectedUpdatedAt: await version(feeId) })).toMatchObject({ ok: false, code: "forbidden" });
    asAnonymous();
  }, T_OUT);

  it("[AUS-FEE6] perdonar: solo el profesional del cargo o el Titular; escribe solo el perdón; cobrado a mano o por MP se rechaza; PAID(DEPOSIT) conserva el rastro", async () => {
    const b = await booking();
    await close(b.id, "NO_SHOW");
    const feeId = await insertFee(b);
    const linkId = await feeLink(feeId, b.patientId);
    asUser(assistant.userId);
    expect(await waiveBookingFee({ feeId, expectedUpdatedAt: await version(feeId) })).toMatchObject({ ok: false, code: "forbidden" });
    asUser(T.userId); // el Titular (y además el profesional del turno)
    const r = await waiveBookingFee({ feeId, expectedUpdatedAt: await version(feeId) });
    expect(r).toMatchObject({ ok: true });
    expect(await feeRow(feeId)).toMatchObject({ status: "WAIVED", waiveReason: "manual", waivedByUserId: T.userId, paidAt: null, paidVia: null });
    expect(await db.onlineCharge.findUniqueOrThrow({ where: { id: linkId } })).toMatchObject({ status: "CANCELLED", cancelReason: "manual" });
    expect(await db.auditEvent.count({ where: { tenantId: T.tenantId, entityId: feeId, action: "booking_fee.waive" } })).toBe(1);
    expect(await waiveBookingFee({ feeId, expectedUpdatedAt: await version(feeId) })).toMatchObject({ ok: false, code: "alreadyWaived" });

    const b2 = await booking();
    await close(b2.id, "NO_SHOW");
    const manual = await insertFee(b2, { via: "MANUAL" });
    expect(await waiveBookingFee({ feeId: manual, expectedUpdatedAt: await version(manual) })).toMatchObject({ ok: false, code: "uncollectFirst" });
    const b3 = await booking();
    await close(b3.id, "NO_SHOW");
    const online = await insertFee(b3, { via: "ONLINE" });
    expect(await waiveBookingFee({ feeId: online, expectedUpdatedAt: await version(online) })).toMatchObject({ ok: false, code: "refundInCobros" });
    const b4 = await booking();
    await close(b4.id, "NO_SHOW");
    const dep = await insertFee(b4, { via: "DEPOSIT" });
    const before = await feeRow(dep);
    expect(await waiveBookingFee({ feeId: dep, expectedUpdatedAt: before.updatedAt.toISOString() })).toMatchObject({ ok: true });
    expect(await feeRow(dep)).toMatchObject({ status: "WAIVED", paidVia: "DEPOSIT", paidAt: before.paidAt });

    // El profesional del cargo (sin `account.manage`) también perdona.
    const b5 = await booking({ practitionerId: pro2.practitionerId });
    await close(b5.id, "NO_SHOW");
    const id5 = `ausfee-fee-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "BookingFee" (id, "tenantId", "bookingId", "patientId", "practitionerId", kind, "ruleId", "amountCents",
         "depositAppliedCents", status, origin, "idempotencyKey", "createdByUserId", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, 'NO_SHOW', $6, $7, 0, 'PENDING', 'STAFF', $8, $9, ${NOW_SQL})`,
      id5, T.tenantId, b5.id, b5.patientId, pro2.practitionerId, ruleId, FEE, `fee:${randomUUID()}`, T.userId
    );
    asUser(pro2.userId);
    expect(await waiveBookingFee({ feeId: id5, expectedUpdatedAt: await version(id5) })).toMatchObject({ ok: true });
    asAnonymous();
  }, T_OUT);

  // ── generar después (C-AUS7, ≤ 30 días) ─────────────────────────────────────────────────────────────────────────

  it("[AUS-FEE7] generar: STAFF_LATER con la cotización; replay por clave; cotización vieja → quoteChanged + quote; ya vivo → alreadyLive; Secretaria → forbidden", async () => {
    const b = await booking();
    await close(b.id, "NO_SHOW");
    const key = randomUUID();
    asUser(assistant.userId);
    expect(await generateBookingFee({ bookingId: b.id, quoteCents: FEE, idempotencyKey: key })).toMatchObject({ ok: false, code: "forbidden" });
    asUser(T.userId);
    const old = await generateBookingFee({ bookingId: b.id, quoteCents: FEE - 100_00, idempotencyKey: key });
    expect(old).toMatchObject({ ok: false, code: "quoteChanged", quote: { quoteCents: FEE } });
    const r = await generateBookingFee({ bookingId: b.id, quoteCents: FEE, idempotencyKey: key });
    expect(r).toMatchObject({ ok: true });
    const fees = await db.bookingFee.findMany({ where: { tenantId: T.tenantId, bookingId: b.id } });
    expect(fees).toHaveLength(1);
    expect(fees[0]).toMatchObject({ origin: "STAFF_LATER", status: "PENDING", createdByUserId: T.userId, kind: "NO_SHOW" });
    expect(await generateBookingFee({ bookingId: b.id, quoteCents: FEE, idempotencyKey: key })).toMatchObject({ ok: true, data: { feeId: fees[0].id, replay: true } });
    expect(await generateBookingFee({ bookingId: b.id, quoteCents: FEE, idempotencyKey: randomUUID() })).toMatchObject({ ok: false, code: "alreadyLive" });
    asAnonymous();
  }, T_OUT);

  it("[AUS-FEE8] generar: borde de 30 días, sin rastro, cancelación del sistema o a tiempo → sin cargo", async () => {
    const b = await booking();
    await close(b.id, "NO_SHOW");
    const row = await db.booking.findUniqueOrThrow({ where: { id: b.id }, select: { noShowAt: true } });
    const actor = { userId: T.userId, tenantId: T.tenantId, practitionerId: T.practitionerId };
    const gen = (bookingId: string, now: Date) =>
      lockedTx(bookingId, (tx) => generateBookingFeeInTx(tx, actor, { bookingId, quoteCents: FEE, idempotencyKey: randomUUID() }, now));
    const at30 = new Date(row.noShowAt!.getTime() + 30 * DAY);
    const after30 = new Date(at30.getTime() + 1);
    expect(await gen(b.id, after30)).toMatchObject({ kind: "error", code: "generateExpired" });
    expect(await gen(b.id, at30)).toMatchObject({ kind: "created" });

    // Sin rastro (cerrado antes de M33: un INSERT ya cerrado no pasa por el trigger).
    const nt = await booking({ status: "NO_SHOW" });
    expect(await gen(nt.id, new Date())).toMatchObject({ kind: "error", code: "noTrail" });
    // Cancelación del sistema (candado) y cancelación del staff a tiempo.
    const blk = await booking({ inMs: 2 * HOUR });
    await close(blk.id, "CANCELLED", "BLOCK");
    expect(await gen(blk.id, new Date())).toMatchObject({ kind: "error", code: "noFee" });
    const far = await booking({ inMs: 5 * DAY });
    await close(far.id, "CANCELLED", "STAFF");
    expect(await gen(far.id, new Date())).toMatchObject({ kind: "error", code: "noFee" });
    // Cancelación tardía del staff: sí.
    const near = await booking({ inMs: 2 * HOUR });
    await close(near.id, "CANCELLED", "STAFF");
    expect(await gen(near.id, new Date())).toMatchObject({ kind: "created" });
    expect(await db.bookingFee.findFirstOrThrow({ where: { bookingId: near.id } })).toMatchObject({ kind: "LATE_CANCEL", origin: "STAFF_LATER" });
  }, T_OUT);

  // ── reenviar link (D-AUS-16) ────────────────────────────────────────────────────────────────────────────────────

  it("[AUS-FEE9] reenviar link: anula el vivo (`manual`), crea `fee:<id>:<uuid>` con preferencia; la misma clave es replay; un cargo cobrado no reenvía", async () => {
    const b = await booking();
    await close(b.id, "NO_SHOW");
    const feeId = await insertFee(b);
    const oldLink = await feeLink(feeId, b.patientId);
    const key = randomUUID();
    asUser(assistant.userId);
    sentMail.length = 0;
    const r = await resendBookingFeeLink({ feeId, idempotencyKey: key });
    expect(r).toMatchObject({ ok: true });
    const links = await db.onlineCharge.findMany({ where: { tenantId: T.tenantId, feeId }, orderBy: { createdAt: "asc" } });
    expect(links).toHaveLength(2);
    expect(links[0]).toMatchObject({ id: oldLink, status: "CANCELLED", cancelReason: "manual" });
    expect(links[1]).toMatchObject({ status: "ACTIVE", idempotencyKey: `fee:${feeId}:${key}`, concept: bookingFeeConcept(b.scheduledFor) });
    expect(links[1].preferenceId).toBeTruthy();
    expect(sentMail.filter((x) => x.entityId === feeId)).toHaveLength(1);
    const again = await resendBookingFeeLink({ feeId, idempotencyKey: key });
    expect(again).toMatchObject({ ok: true, data: { chargeId: links[1].id } });
    expect(await db.onlineCharge.count({ where: { tenantId: T.tenantId, feeId } })).toBe(2);
    const b2 = await booking();
    await close(b2.id, "NO_SHOW");
    const paidFee = await insertFee(b2, { via: "MANUAL" });
    expect(await resendBookingFeeLink({ feeId: paidFee, idempotencyKey: randomUUID() })).toMatchObject({ ok: false, code: "notPending" });
    asAnonymous();
  }, T_OUT);

  // ── «Debe $X» y vistas (C-AUS9) ─────────────────────────────────────────────────────────────────────────────────

  it("[AUS-FEE10] «Debe $X»: lo que se debe por paciente en sentencias fijas (1 o 50 pacientes), > 200 inválido; el profesional ve solo lo suyo", async () => {
    const pA = await patient();
    const bA1 = await booking({ patientId: pA });
    await close(bA1.id, "NO_SHOW");
    await insertFee({ id: bA1.id, patientId: pA });
    const bA2 = await booking({ patientId: pA });
    await close(bA2.id, "NO_SHOW");
    await paid({ bookingId: bA2.id, patientId: pA, amount: 0 + 1000_00 });
    // Uno con lo pagado aplicado: debe la diferencia.
    const id2 = `ausfee-fee-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "BookingFee" (id, "tenantId", "bookingId", "patientId", "practitionerId", kind, "ruleId", "amountCents",
         "depositAppliedCents", status, origin, "idempotencyKey", "createdByUserId", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, 'NO_SHOW', $6, $7, 100000, 'PENDING', 'STAFF', $8, $9, ${NOW_SQL})`,
      id2, T.tenantId, bA2.id, pA, T.practitionerId, ruleId, FEE, `fee:${randomUUID()}`, T.userId
    );
    const pB = await patient();
    const bB = await booking({ patientId: pB, practitionerId: pro2.practitionerId });
    await close(bB.id, "NO_SHOW");
    const idB = `ausfee-fee-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "BookingFee" (id, "tenantId", "bookingId", "patientId", "practitionerId", kind, "ruleId", "amountCents",
         "depositAppliedCents", status, origin, "idempotencyKey", "createdByUserId", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, 'NO_SHOW', $6, $7, 0, 'PENDING', 'STAFF', $8, $9, ${NOW_SQL})`,
      idB, T.tenantId, bB.id, pB, pro2.practitionerId, ruleId, 3000_00, `fee:${randomUUID()}`, T.userId
    );
    const pC = await patient();

    asUser(assistant.userId);
    const one = await measure(() => getPatientFeeDues([pA]));
    const many = await measure(() => getPatientFeeDues([pA, pB, pC, ...Array.from({ length: 47 }, () => `x-${randomUUID()}`)]));
    expect(many.m.statements).toBe(one.m.statements);
    expect(many.result).toMatchObject({ ok: true });
    if (!many.result.ok) return;
    const byP = new Map(many.result.data.map((d) => [d.patientId, d]));
    expect(byP.get(pA)).toEqual({ patientId: pA, owedCents: FEE + (FEE - 1000_00), count: 2 });
    expect(byP.get(pB)).toEqual({ patientId: pB, owedCents: 3000_00, count: 1 });
    expect(byP.has(pC)).toBe(false);
    expect(await getPatientFeeDues(Array.from({ length: 201 }, (_, i) => `p-${i}`))).toMatchObject({ ok: false });

    asUser(pro2.userId);
    const own = await getPatientFeeDues([pA, pB]);
    expect(own).toMatchObject({ ok: true, data: [{ patientId: pB, owedCents: 3000_00, count: 1 }] });
    asAnonymous();
  }, T_OUT);

  it("[AUS-FEE11] vistas: la sección del turno trae el cargo (concepto, versión, permisos) o la cotización para generar; el modal de cobro trae los PENDING del paciente (≤ 10)", async () => {
    const b = await booking();
    await close(b.id, "NO_SHOW");
    asUser(T.userId);
    const empty = await getBookingFees(b.id);
    expect(empty).toMatchObject({ ok: true, data: { fees: [], generate: { kind: "NO_SHOW", quoteCents: FEE, owedCents: FEE } } });
    const feeId = await insertFee(b);
    await feeLink(feeId, b.patientId);
    const v = await getBookingFees(b.id);
    expect(v).toMatchObject({ ok: true, data: { generate: null } });
    if (!v.ok) return;
    expect(v.data.fees).toHaveLength(1);
    expect(v.data.fees[0]).toMatchObject({
      id: feeId,
      status: "PENDING",
      owedCents: FEE,
      concept: bookingFeeConcept(b.scheduledFor),
      updatedAt: await version(feeId),
      link: { status: "ACTIVE" },
      can: { collect: true, uncollect: false, waive: true, resend: true },
    });
    asUser(assistant.userId);
    const sec = await getBookingFees(b.id);
    expect(sec).toMatchObject({ ok: true, data: { fees: [{ can: { collect: true, waive: false } }] } });
    const modal = await getPatientFeesToCollect(b.patientId);
    expect(modal).toMatchObject({ ok: true, data: { fees: [{ id: feeId, owedCents: FEE }] } });
    asUser(pro2.userId);
    expect(await getBookingFees(b.id)).toMatchObject({ ok: false, code: "forbidden" });
    asAnonymous();
  }, T_OUT);

  // ── reactivar y locks (C-AUS6/7) ────────────────────────────────────────────────────────────────────────────────

  it("[AUS-FEE12] reactivar: PENDING y PAID(DEPOSIT) se perdonan `reactivated` (links anulados); cobrado a mano o por MP → bloqueado; sin cargo → none", async () => {
    const now = new Date();
    const react = (bookingId: string) => lockedTx(bookingId, (tx) => waiveOnReactivateInTx(tx, { tenantId: T.tenantId, bookingId, actorUserId: T.userId, now, mayWaive: async () => true }));
    const b1 = await booking();
    await close(b1.id, "NO_SHOW");
    const f1 = await insertFee(b1);
    const l1 = await feeLink(f1, b1.patientId);
    expect(await react(b1.id)).toMatchObject({ kind: "waived", feeId: f1 });
    expect(await feeRow(f1)).toMatchObject({ status: "WAIVED", waiveReason: "reactivated", waivedByUserId: T.userId, paidVia: null });
    expect(await db.onlineCharge.findUniqueOrThrow({ where: { id: l1 } })).toMatchObject({ status: "CANCELLED", cancelReason: "manual" });
    expect(await db.auditEvent.findFirstOrThrow({ where: { tenantId: T.tenantId, entityId: f1, action: "booking_fee.waive" } })).toMatchObject({ payload: { reason: "reactivated" } });
    const b2 = await booking();
    await close(b2.id, "NO_SHOW");
    await insertFee(b2, { via: "DEPOSIT" });
    expect(await react(b2.id)).toMatchObject({ kind: "waived" });
    const b3 = await booking();
    await close(b3.id, "NO_SHOW");
    await insertFee(b3, { via: "MANUAL" });
    const blocked = await react(b3.id);
    expect(blocked).toMatchObject({ kind: "blocked", code: "reactivateUncollectFirst" });
    if (blocked.kind === "blocked") expect(blocked.error).toMatch(/Anulá el cobro del cargo antes de reactivar/);
    const b4 = await booking();
    await close(b4.id, "NO_SHOW");
    await insertFee(b4, { via: "ONLINE" });
    expect(await react(b4.id)).toMatchObject({ kind: "blocked" });
    const b5 = await booking();
    expect(await react(b5.id)).toEqual({ kind: "none" });
  }, T_OUT);

  it("[AUS-FEE13] locks (C-AUS6): cobrar espera detrás del turno tomado (Booking primero, después el cargo)", async () => {
    const b = await booking();
    await close(b.id, "NO_SHOW");
    const feeId = await insertFee(b);
    const v = await version(feeId);
    let release!: () => void;
    const free = new Promise<void>((r) => (release = r));
    let gatePid = 0;
    const ready = new Promise<void>((resolve) => {
      void db.$transaction(
        async (tx: Prisma.TransactionClient) => {
          await tx.$queryRaw`SELECT "id" FROM "Booking" WHERE "id" = ${b.id} FOR UPDATE`;
          gatePid = (await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`)[0].pid;
          resolve();
          await free;
        },
        { timeout: 60_000, maxWait: 10_000 }
      );
    });
    await ready;
    asUser(assistant.userId);
    let done = false;
    const pending = collectBookingFee({ feeId, method: "CASH", expectedUpdatedAt: v }).finally(() => (done = true));
    let blocked = false;
    for (let i = 0; i < 200 && !done && !blocked; i++) {
      const [{ n }] = await db.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity a WHERE ${gatePid}::int = ANY (pg_blocking_pids(a.pid))`;
      blocked = n > 0;
      if (!blocked) await new Promise((r) => setTimeout(r, 25));
    }
    release();
    const r = await pending;
    asAnonymous();
    expect(blocked).toBe(true);
    expect(r).toMatchObject({ ok: true });
  }, T_OUT);
});
