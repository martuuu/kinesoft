/**
 * [CF6-PSM-FEE1..6] CF6b · PSM-T (W1) → PSM-FEE (W2a; con PSM-BK en `lib/bookings.ts` / `bookings-core.ts` y PSM-K1 en la
 * lógica) · la multa del plan: cotización, pregunta y cargo de un turno de plan (ADR-052). Diseño: `wip-20/cf6-design-psm.md`
 * §B.3 C-PSM8 y C-PSM9 (literales abajo), §B.4 D-CF6-B8/B9/B10, §B.6 y enmiendas P0-11 / P0-17.
 *
 * C-PSM8 (literal): «En un turno de plan rige solo la foto. Elegible si estaba CONFIRMED, tiene paciente, el motivo está
 * prendido en la foto y, para LATE_CANCEL, es tarde según C-AUS3 (plazo efectivo del profesional del turno, E13). Monto:
 * FIXED tal cual; PERCENT sobre `COALESCE(Session.priceCents, pricePerSessionCents)` si el plan tiene precio, y si no sobre
 * `particularQuoteCents`. Half-up a pesos; menos de $1 = sin cargo. `prepaidCents = 0` y `depositAppliedCents = 0` siempre.
 * La pregunta es la misma (`feePrompt`, antes de escribir, 0 filas). La línea es «Se suma a lo que debe del plan: se lo
 * cobrás en Recepción.», con «…o lo paga por el link.» si hay link. Si la cuota ya está cobrada suma «La sesión ya está
 * paga: queda para el turno que la reemplace.» Lote, candado, cancelación del plan, archivo y reserva vencida nunca preguntan
 * ni generan. El paciente no cancela turnos de plan desde la app (C-AUS4 sigue): el origen del cargo es STAFF o STAFF_LATER.»
 * C-PSM9 (literal): «Es una fila de `BookingFee` con `planRuleId` igual a la foto, `ruleId` NULL, `depositAppliedCents = 0`,
 * PENDING. La base lo exige. Cobrar, anular, perdonar, generar (30 días), reactivar y link valen como C-AUS7 y C-AUS8, sin
 * cambios. No toca `copagoCents`, `paymentStatus`, la sesión ni las asignaciones: la sesión sigue libre (I2). …»
 *
 *   [CF6-PSM-FEE1] Ausente en un turno de plan con foto: `feePrompt` con el monto de la foto (100 % de la cuota), la línea del
 *                  plan y 0 filas; con la cuota ya cobrada suma la línea de «la sesión ya está paga»; con plata de la seña en
 *                  el turno igual `prepaidCents = 0`; cancelar tarde → LATE_CANCEL con el mismo monto.
 *   [CF6-PSM-FEE2] «Cobrar»: fila con `planRuleId` = la foto, `ruleId` NULL, `depositAppliedCents` 0, PENDING, STAFF; copago,
 *                  `paymentStatus`, la sesión y las asignaciones del plan intactos; audit sin PHI.
 *   [CF6-PSM-FEE3] «No cobrar»: NO_SHOW sin cargo + audit `booking_fee.skip`.
 *   [CF6-PSM-FEE4] «Generar cargo» después (≤ 30 días): la vista del turno ofrece la cotización del plan y la acción deja
 *                  STAFF_LATER con `planRuleId`.
 *   [CF6-PSM-FEE5] reactivar el turno perdona el cargo de plan (`reactivated`). Hoy no: `bookings-core.ts:217` exige
 *                  `programId == null` (lo da vuelta PSM-BK, que es dueña de `:217`).
 *   [CF6-PSM-FEE6] plan sin foto (planes viejos, `planRuleId` NULL): sin pregunta ni cargo, aunque el consultorio tenga multa
 *                  por turno. GUARDA (`it`): hoy ningún turno de plan pregunta; el caso cuida que siga así sin foto.
 *   [CF6-PSM-FEE7] PSM-FEE (W2a), núcleo sin pasar por el cierre de PSM-BK: `quoteFeeInTx` de un turno de plan = 1 sentencia
 *                  (la foto y la cuota vienen en los hechos, C-PSM15) y `prepaidCents` 0 con seña del plan en el turno;
 *                  `createFeeInTx` rechaza un origen del paciente (C-PSM8) y una foto ajena (`stale`, `bookingFeeDbError`),
 *                  escribe `planRuleId` / `ruleId` NULL y audita la foto sin `ruleId`; cobrar / anular / perdonar valen
 *                  como C-AUS7 sin tocar la plata del turno; cancelar a tiempo no cotiza; plan sin precio → % del Particular.
 * FEE4 lo dio vuelta PSM-FEE; FEE1..3 y FEE5 los dio vuelta INT-W2 con el handoff «PSM-FEE → PSM-BK» aplicado por PSM-BK
 * (sin tocar aserciones).
 *
 * Símbolos REALES (`setBookingStatus`, `generateBookingFee`, `getBookingFees`) con `getActor()` real; reglas, plan, seña y
 * asignaciones por el owner (SQL directo). `PSM_T_SHOW=1` corre los `it.fails` como `it` para leer el motivo.
 */
import { vi, describe, it, expect, beforeAll, afterAll } from "vitest";

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }),
  rateLimitedMessage: () => "Demasiados intentos.",
}));
// PSM-FEE (W2a): contador de sentencias para el presupuesto de C-PSM15 (la cotización de un turno de plan = 1 sentencia).
vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { setBookingCopagoPaid, setBookingStatus } from "@/lib/bookings";
import type { ForceFlags } from "@/lib/booking-force-flags";
import { collectBookingFee, generateBookingFee, getBookingFees, uncollectBookingFee, waiveBookingFee } from "@/lib/booking-fees";
import { BookingFeeWriteError, createFeeInTx, quoteFeeInTx, type FeeQuote } from "@/lib/booking-fees-internal";
import { runWithRls } from "@/lib/rls";
import { measure } from "@/tests/helpers/query-counter";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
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
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW_SQL = `(now() AT TIME ZONE 'UTC')`;
const CUOTA = 10_000_00;
const LOOSE_FEE = 5_000_00;
/** C-PSM8 literal (el «…o lo paga por el link.» depende de si hay link: se mira el comienzo). */
const PLAN_LINE = /^Se suma a lo que debe del plan: se lo cobrás en Recepción/;
const SESSION_PAID = "La sesión ya está paga: queda para el turno que la reemplace.";

type FeeDecision = { decision: "charge" | "skip"; quoteCents: number };
const withFee = (fee: FeeDecision) => ({ fee }) as unknown as ForceFlags;

describe.skipIf(!RUN)("[CF6-PSM-FEE] la multa del plan en un turno de plan (C-PSM8 / C-PSM9)", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let sec: { userId: string; practitionerId: string };
  let pro2: { userId: string; practitionerId: string };
  let clinicRule: string;
  let seq = 0;

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db).catch(() => 0);
    T = await createEphemeralTenant(db, { vertical: "KINESIOLOGY", plan: "PRO" });
    sec = await addPractitioner(db, T, "ASSISTANT");
    pro2 = await addPractitioner(db, T); // un segundo profesional, sin regla propia
    await db.tenant.update({ where: { id: T.tenantId }, data: { portalCancelMinMinutes: 24 * 60 } });
    // Regla del plan del consultorio (vigente): seña 20 %, multa 100 % de la sesión, por ausente y tardía, con MP.
    clinicRule = `psmt-rule-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "PlanPolicyRule" (id, "tenantId", "practitionerId", "depositKind", "depositFixedCents", "depositPercentBps",
         "feeKind", "feeFixedCents", "feePercentBps", "feeOnNoShow", "feeOnLateCancel", "chargeViaMp", "effectiveFrom", "createdByUserId")
       VALUES ($1, $2, NULL, 'PERCENT', NULL, 2000, 'PERCENT', NULL, 10000, true, true, true, '2026-01-01 00:00:00'::timestamp, $3)`,
      clinicRule,
      T.tenantId,
      T.userId
    );
    // Multa POR TURNO del consultorio (BC3): no rige en un turno de plan (D-CF6-B8).
    await db.$executeRawUnsafe(
      `INSERT INTO "AbsenceFeeRule" (id, "tenantId", "practitionerId", active, "amountKind", "fixedCents", "percentBps",
         "onNoShow", "onLateCancel", "chargeViaMp", "effectiveFrom", "effectiveTo", "createdByUserId")
       VALUES ($1, $2, NULL, true, 'FIXED', $3, NULL, true, true, false, '2026-01-01 00:00:00'::timestamp, NULL, $4)`,
      `psmt-afr-${uniqueSuffix()}`,
      T.tenantId,
      LOOSE_FEE,
      T.userId
    );
  }, T_OUT);
  afterAll(async () => {
    asAnonymous();
    await T?.cleanup();
    await db?.$disconnect();
  }, T_OUT);

  // ── fixtures ────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Plan PER_SESSION de 10 × $10.000 con foto `planRuleId` (o NULL) y UN turno CONFIRMED a `inMs` de ahora. */
  async function planBooking(o: { planRuleId: string | null; inMs?: number; noPrice?: boolean }) {
    seq += 1;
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
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        pricingMode: o.noPrice ? null : "PER_SESSION",
        pricePerSessionCents: o.noPrice ? null : CUOTA,
        planRuleId: o.planRuleId,
      },
      select: { id: true },
    });
    const when = new Date(Date.now() + (o.inMs ?? -2 * HOUR) + seq * 60_000);
    const cuota = o.noPrice ? null : CUOTA;
    const sessionId = await addPlanSession(db, p.id, { index: 1, practitionerId: T.practitionerId, scheduledFor: when, priceCents: cuota });
    for (let i = 2; i <= 10; i++) {
      await addPlanSession(db, p.id, { index: i, practitionerId: T.practitionerId, scheduledFor: new Date(when.getTime() + i * 7 * DAY), priceCents: cuota });
    }
    const b = await db.booking.create({
      data: {
        tenantId: T.tenantId,
        patientId,
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        scheduledFor: when,
        durationMin: 45,
        status: "CONFIRMED",
        copagoCents: o.noPrice ? null : CUOTA,
        pricedByPlan: !o.noPrice,
        programId: p.id,
        sessionId,
        idempotencyKey: randomUUID(),
      },
    });
    return { programId: p.id, patientId, sessionId, booking: b };
  }
  /** La seña del plan cobrada a mano con `cents` puestos en el turno (fuente `depositId`, M38). */
  async function depositOnBooking(f: Awaited<ReturnType<typeof planBooking>>, cents: number) {
    const id = `psmt-dep-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "PlanDeposit" (id, "tenantId", "programId", "patientId", "practitionerId", "planRuleId", "amountCents",
         "idempotencyKey", "createdByUserId", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, 2000000, $7, $8, ${NOW_SQL})`,
      id, T.tenantId, f.programId, f.patientId, T.practitionerId, clinicRule, `plandep:${f.programId}`, T.userId
    );
    await db.$executeRawUnsafe(
      `UPDATE "PlanDeposit" SET status = 'PAID', "paidAt" = ${NOW_SQL}, "paidVia" = 'MANUAL', "paymentMethod" = 'CASH',
         "collectedById" = $2, "updatedAt" = ${NOW_SQL} WHERE id = $1`,
      id, T.userId
    );
    await db.$executeRawUnsafe(
      `INSERT INTO "OnlineChargeAllocation" (id, "tenantId", "depositId", "programId", "patientId", "bookingId", cents, "createdByUserId")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      `psmt-al-${uniqueSuffix()}`, T.tenantId, id, f.programId, f.patientId, f.booking.id, cents, T.userId
    );
    return id;
  }
  const row = (id: string) => db.booking.findUniqueOrThrow({ where: { id } });
  const fees = (bookingId: string) => db.bookingFee.findMany({ where: { tenantId: T.tenantId, bookingId } });
  const v = (d: Date) => d.toISOString();
  async function untouched(id: string) {
    const b = await row(id);
    return { status: b.status, updatedAt: +b.updatedAt, fees: (await fees(id)).length, audits: await db.auditEvent.count({ where: { tenantId: T.tenantId, entityId: id } }) };
  }

  // ── la pregunta ─────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-PSM-FEE1] Ausente / tarde en turno de plan: `feePrompt` de la foto con la línea del plan, `prepaidCents` 0, 0 filas", async () => {
    asUser(T.userId);
    // (a) Ausente, sin plata en el turno: 100 % de la cuota.
    const a = await planBooking({ planRuleId: clinicRule });
    const beforeA = await untouched(a.booking.id);
    const ra = await setBookingStatus(a.booking.id, "NO_SHOW", v(a.booking.updatedAt));
    expect(ra).toMatchObject({ ok: false, feePrompt: { kind: "NO_SHOW", quoteCents: CUOTA, prepaidCents: 0, depositAppliedCents: 0, owedCents: CUOTA } });
    const pa = (ra as { feePrompt?: { line: string | null } }).feePrompt;
    expect(pa?.line).toMatch(PLAN_LINE);
    expect(pa?.line).not.toMatch(/seña|descuenta/i);
    expect(await untouched(a.booking.id)).toEqual(beforeA);

    // (b) Con $5.000 de la seña del plan en el turno: igual prepaid 0 (lo pagado de antemano sigue en el saldo, D-CF6-B9).
    const b = await planBooking({ planRuleId: clinicRule });
    await depositOnBooking(b, 5_000_00);
    const bNow = await row(b.booking.id);
    expect(bNow.onlineDepositCents).toBe(5_000_00);
    const rb = await setBookingStatus(b.booking.id, "NO_SHOW", v(bNow.updatedAt));
    expect(rb).toMatchObject({ ok: false, feePrompt: { quoteCents: CUOTA, prepaidCents: 0, depositAppliedCents: 0, owedCents: CUOTA } });

    // (c) Cuota ya cobrada (efectivo): la línea suma «La sesión ya está paga…».
    const c = await planBooking({ planRuleId: clinicRule });
    expect(await setBookingCopagoPaid(c.booking.id, { paid: true, method: "CASH" }, v(c.booking.updatedAt))).toMatchObject({ ok: true });
    const rc = await setBookingStatus(c.booking.id, "NO_SHOW", v((await row(c.booking.id)).updatedAt));
    expect(rc).toMatchObject({ ok: false, feePrompt: { kind: "NO_SHOW", quoteCents: CUOTA } });
    const pc = (rc as { feePrompt?: { line: string | null } }).feePrompt;
    expect(pc?.line).toMatch(PLAN_LINE);
    expect(pc?.line).toContain(SESSION_PAID);

    // (d) Cancelar tarde (dentro de las 24 h): LATE_CANCEL, mismo monto.
    const d = await planBooking({ planRuleId: clinicRule, inMs: 2 * HOUR });
    const rd = await setBookingStatus(d.booking.id, "CANCELLED", v(d.booking.updatedAt));
    expect(rd).toMatchObject({ ok: false, feePrompt: { kind: "LATE_CANCEL", quoteCents: CUOTA, prepaidCents: 0 } });
    asAnonymous();
  }, T_OUT);

  // ── «Cobrar» / «No cobrar» ──────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-PSM-FEE2] «Cobrar»: cargo con `planRuleId` de la foto y `ruleId` NULL; copago, sesión y asignaciones intactos", async () => {
    const f = await planBooking({ planRuleId: clinicRule });
    const before = await row(f.booking.id);
    const sessionBefore = await db.session.findUniqueOrThrow({ where: { id: f.sessionId } });
    const allocsBefore = await db.onlineChargeAllocation.count({ where: { programId: f.programId } });
    asUser(sec.userId);
    const r = await setBookingStatus(f.booking.id, "NO_SHOW", v(before.updatedAt), withFee({ decision: "charge", quoteCents: CUOTA }));
    asAnonymous();
    expect(r).toMatchObject({ ok: true });
    const [fee, ...rest] = await fees(f.booking.id);
    expect(rest).toHaveLength(0);
    expect(fee).toMatchObject({
      kind: "NO_SHOW",
      status: "PENDING",
      origin: "STAFF",
      amountCents: CUOTA,
      depositAppliedCents: 0,
      planRuleId: clinicRule,
      ruleId: null,
      patientId: f.patientId,
      practitionerId: T.practitionerId,
      createdByUserId: sec.userId,
    });
    const after = await row(f.booking.id);
    expect(after).toMatchObject({ status: "NO_SHOW", copagoCents: before.copagoCents, paymentStatus: before.paymentStatus, onlineDepositCents: before.onlineDepositCents, programId: f.programId, sessionId: f.sessionId });
    const sessionAfter = await db.session.findUniqueOrThrow({ where: { id: f.sessionId } });
    expect({ completedAt: sessionAfter.completedAt, archivedAt: sessionAfter.archivedAt, priceCents: sessionAfter.priceCents }).toEqual({
      completedAt: sessionBefore.completedAt,
      archivedAt: sessionBefore.archivedAt,
      priceCents: sessionBefore.priceCents,
    });
    expect(await db.onlineChargeAllocation.count({ where: { programId: f.programId } })).toBe(allocsBefore);
    const a = await db.auditEvent.findMany({ where: { tenantId: T.tenantId, entityId: fee.id, action: "booking_fee.generate" } });
    expect(a).toHaveLength(1);
    expect(JSON.stringify(a[0].payload)).not.toMatch(/Ana|Pérez|Plan PSM-T/);
  }, T_OUT);

  it("[CF6-PSM-FEE3] «No cobrar»: NO_SHOW sin cargo + audit `booking_fee.skip`", async () => {
    const f = await planBooking({ planRuleId: clinicRule });
    asUser(T.userId);
    // Antes, la pregunta tiene que existir (si no, «skip» no tendría qué saltear).
    const q = await setBookingStatus(f.booking.id, "NO_SHOW", v(f.booking.updatedAt));
    expect(q).toMatchObject({ ok: false, feePrompt: { kind: "NO_SHOW", quoteCents: CUOTA } });
    const r = await setBookingStatus(f.booking.id, "NO_SHOW", v(f.booking.updatedAt), withFee({ decision: "skip", quoteCents: CUOTA }));
    asAnonymous();
    expect(r).toMatchObject({ ok: true });
    expect((await row(f.booking.id)).status).toBe("NO_SHOW");
    expect(await fees(f.booking.id)).toHaveLength(0);
    expect(await db.auditEvent.count({ where: { tenantId: T.tenantId, entityId: f.booking.id, action: "booking_fee.skip" } })).toBe(1);
  }, T_OUT);

  // ── generar después y reactivar (C-PSM9 = C-AUS7) ───────────────────────────────────────────────────────────────

  // PSM-FEE (W2a): dado vuelta. Solo depende de `lib/booking-fees{,-internal}.ts` (hechos con la foto + INSERT).
  it("[CF6-PSM-FEE4] «Generar cargo» después: la vista ofrece la cotización de la foto y deja STAFF_LATER con `planRuleId`", async () => {
    const f = await planBooking({ planRuleId: clinicRule });
    // Cerrado por el staff sin cargo (el trigger estampa la hora; el rastro del staff, como la pregunta con «No cobrar»).
    await db.$executeRawUnsafe(`UPDATE "Booking" SET status = 'NO_SHOW', "noShowByUserId" = $2 WHERE id = $1`, f.booking.id, T.userId);
    asUser(T.userId);
    const view = await getBookingFees(f.booking.id);
    expect(view).toMatchObject({ ok: true, data: { fees: [], generate: { kind: "NO_SHOW", quoteCents: CUOTA, owedCents: CUOTA } } });
    // PSM-FEE: la línea de la pregunta la arma el server (B.0.5): la del plan, nunca la de la seña por turno.
    const gen = (view as { data?: { generate?: { scope?: string; line?: string | null; prepaidCents?: number } } }).data?.generate;
    expect(gen).toMatchObject({ scope: "plan", prepaidCents: 0 });
    expect(gen?.line).toMatch(PLAN_LINE);
    expect(gen?.line).not.toContain(SESSION_PAID);
    const key = randomUUID();
    const r = await generateBookingFee({ bookingId: f.booking.id, quoteCents: CUOTA, idempotencyKey: key });
    asAnonymous();
    expect(r).toMatchObject({ ok: true });
    const all = await fees(f.booking.id);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ origin: "STAFF_LATER", status: "PENDING", kind: "NO_SHOW", amountCents: CUOTA, planRuleId: clinicRule, ruleId: null, depositAppliedCents: 0 });
  }, T_OUT);

  // Hoy falla: `applyBookingFeeStepInTx` (`lib/bookings-core.ts:217`) solo perdona si `row.programId == null` (PSM-BK, P0-11).
  it("[CF6-PSM-FEE5] reactivar el turno perdona el cargo de plan (`reactivated`, sin rastro de cobro)", async () => {
    const f = await planBooking({ planRuleId: clinicRule });
    await db.$executeRawUnsafe(`UPDATE "Booking" SET status = 'NO_SHOW', "noShowByUserId" = $2 WHERE id = $1`, f.booking.id, T.userId);
    const feeId = `psmt-fee-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "BookingFee" (id, "tenantId", "bookingId", "patientId", "practitionerId", kind, "ruleId", "planRuleId", "amountCents",
         "depositAppliedCents", status, origin, "idempotencyKey", "createdByUserId", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, 'NO_SHOW', NULL, $6, $7, 0, 'PENDING', 'STAFF', $8, $9, ${NOW_SQL})`,
      feeId, T.tenantId, f.booking.id, f.patientId, T.practitionerId, clinicRule, CUOTA, `fee:${randomUUID()}`, T.userId
    );
    asUser(T.userId);
    const r = await setBookingStatus(f.booking.id, "CONFIRMED", v((await row(f.booking.id)).updatedAt));
    asAnonymous();
    expect(r).toMatchObject({ ok: true });
    expect(await db.bookingFee.findUniqueOrThrow({ where: { id: feeId } })).toMatchObject({ status: "WAIVED", waiveReason: "reactivated", paidVia: null, planRuleId: clinicRule });
  }, T_OUT);

  it("[CF6-PSM-FEE6] plan sin foto: ni pregunta ni cargo, aunque el consultorio tenga multa por turno. GUARDA", async () => {
    const f = await planBooking({ planRuleId: null });
    asUser(T.userId);
    const r = await setBookingStatus(f.booking.id, "NO_SHOW", v(f.booking.updatedAt));
    expect(r).toMatchObject({ ok: true });
    expect(r).not.toHaveProperty("feePrompt");
    const late = await planBooking({ planRuleId: null, inMs: 2 * HOUR });
    const rl = await setBookingStatus(late.booking.id, "CANCELLED", v(late.booking.updatedAt));
    asAnonymous();
    expect(rl).toMatchObject({ ok: true });
    expect(rl).not.toHaveProperty("feePrompt");
    expect(await fees(f.booking.id)).toHaveLength(0);
    expect(await fees(late.booking.id)).toHaveLength(0);
  }, T_OUT);

  // ── núcleo de PSM-FEE sin pasar por el cierre (que es de PSM-BK) ────────────────────────────────────────────────

  /** El turno tomado como lo deja el caller (C-AUS6 / C-PSM12 paso 2) y lo que corre adentro. */
  const lockedTx = <X,>(bookingId: string, fn: (tx: Prisma.TransactionClient) => Promise<X>) =>
    runWithRls(T.tenantId, async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Booking" WHERE "id" = ${bookingId} AND "tenantId" = ${T.tenantId} FOR UPDATE`;
      return fn(tx);
    });
  const closeNoShow = (id: string) =>
    db.$executeRawUnsafe(`UPDATE "Booking" SET status = 'NO_SHOW', "noShowByUserId" = $2 WHERE id = $1`, id, T.userId);

  it("[CF6-PSM-FEE7] núcleo: la foto viene en los hechos (1 sentencia), INSERT con `planRuleId`, origen del paciente y foto ajena rechazados, cobrar/anular/perdonar sin cambios", async () => {
    const now = new Date();
    // (a) Cotizar: 1 sentencia (hechos + foto + cuota), la regla del plan, `prepaidCents` 0 aunque haya seña del plan.
    const f = await planBooking({ planRuleId: clinicRule });
    await depositOnBooking(f, 3_000_00);
    const m = await measure(() =>
      runWithRls(T.tenantId, (tx) => quoteFeeInTx(tx, { tenantId: T.tenantId, bookingId: f.booking.id, kind: "NO_SHOW", fromStatus: "CONFIRMED", now }))
    );
    expect(m.m.statements).toBe(1);
    expect(m.result.quote).toEqual({
      kind: "fee",
      scope: "plan",
      feeKind: "NO_SHOW",
      ruleId: null,
      planRuleId: clinicRule,
      quoteCents: CUOTA,
      prepaidCents: 0,
      depositAppliedCents: 0,
      owedCents: CUOTA,
      status: "PENDING",
      paidVia: null,
      chargeViaMp: true,
    });
    expect(m.result.facts).toMatchObject({
      sessionPaid: false,
      planRule: { id: clinicRule, feeKind: "PERCENT", feePercentBps: 10_000, feeOnNoShow: true, feeOnLateCancel: true, chargeViaMp: true },
      planFeeBase: { planHasPrice: true, sessionPriceCents: CUOTA },
    });
    const q = m.result.quote as FeeQuote;

    // (b) Un origen del paciente con una cotización de plan no escribe (C-PSM8: STAFF o STAFF_LATER).
    await closeNoShow(f.booking.id);
    const before = await row(f.booking.id);
    await expect(
      lockedTx(f.booking.id, (tx) =>
        createFeeInTx(tx, { tenantId: T.tenantId, bookingId: f.booking.id, quote: q, origin: "PATIENT_PORTAL", createdByUserId: T.userId, actorUserId: T.userId, idempotencyNonce: randomUUID(), now })
      )
    ).rejects.toBeInstanceOf(BookingFeeWriteError);
    // (c) Una foto que no es la del plan: la base la rechaza y vuelve mapeada a `stale` (bookingFeeDbError).
    const other = `psmt-rule-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "PlanPolicyRule" (id, "tenantId", "practitionerId", "depositKind", "depositFixedCents", "depositPercentBps",
         "feeKind", "feeFixedCents", "feePercentBps", "feeOnNoShow", "feeOnLateCancel", "chargeViaMp", "effectiveFrom", "createdByUserId")
       VALUES ($1, $2, $3, 'NONE', NULL, NULL, 'FIXED', 100000, NULL, true, true, false, '2026-01-01 00:00:00'::timestamp, $4)`,
      other, T.tenantId, pro2.practitionerId, T.userId
    );
    const forged = { ...q, planRuleId: other } as FeeQuote;
    const e = await lockedTx(f.booking.id, (tx) =>
      createFeeInTx(tx, { tenantId: T.tenantId, bookingId: f.booking.id, quote: forged, origin: "STAFF", createdByUserId: T.userId, actorUserId: T.userId, idempotencyNonce: randomUUID(), now })
    ).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(BookingFeeWriteError);
    expect((e as BookingFeeWriteError).failure.code).toBe("stale");
    expect(await fees(f.booking.id)).toHaveLength(0);

    // (d) El INSERT bueno: la fila con la foto, el audit con `planRuleId` y sin `ruleId`; el turno y la plata intactos.
    const r = await lockedTx(f.booking.id, (tx) =>
      createFeeInTx(tx, { tenantId: T.tenantId, bookingId: f.booking.id, quote: q, origin: "STAFF", createdByUserId: T.userId, actorUserId: T.userId, idempotencyNonce: "n1", now, booking: { patientId: f.patientId, practitionerId: T.practitionerId, scheduledFor: f.booking.scheduledFor } })
    );
    expect(r).toMatchObject({ kind: "created", fee: { status: "PENDING", amountCents: CUOTA, depositAppliedCents: 0, owedCents: CUOTA } });
    expect(await db.bookingFee.findUniqueOrThrow({ where: { id: r.fee.id } })).toMatchObject({ planRuleId: clinicRule, ruleId: null, origin: "STAFF", status: "PENDING" });
    const [ga] = await db.auditEvent.findMany({ where: { tenantId: T.tenantId, entityId: r.fee.id, action: "booking_fee.generate" } });
    expect(ga.payload).toMatchObject({ planRuleId: clinicRule, amountCents: CUOTA, depositAppliedCents: 0 });
    expect(ga.payload).not.toHaveProperty("ruleId");
    const after = await row(f.booking.id);
    expect({ copagoCents: after.copagoCents, paymentStatus: after.paymentStatus, onlineDepositCents: after.onlineDepositCents }).toEqual({
      copagoCents: before.copagoCents,
      paymentStatus: before.paymentStatus,
      onlineDepositCents: 3_000_00,
    });

    // (e) Cobrar, anular y perdonar valen como C-AUS7 (C-PSM9): la plata del turno no se mueve.
    asUser(T.userId);
    const v1 = (await db.bookingFee.findUniqueOrThrow({ where: { id: r.fee.id } })).updatedAt.toISOString();
    const c = await collectBookingFee({ feeId: r.fee.id, method: "CASH", expectedUpdatedAt: v1 });
    expect(c).toMatchObject({ ok: true, data: { status: "PAID" } });
    const u = await uncollectBookingFee({ feeId: r.fee.id, expectedUpdatedAt: (c as { data: { updatedAt: string } }).data.updatedAt });
    expect(u).toMatchObject({ ok: true, data: { status: "PENDING" } });
    const w = await waiveBookingFee({ feeId: r.fee.id, expectedUpdatedAt: (u as { data: { updatedAt: string } }).data.updatedAt });
    asAnonymous();
    expect(w).toMatchObject({ ok: true, data: { status: "WAIVED" } });
    expect(await db.bookingFee.findUniqueOrThrow({ where: { id: r.fee.id } })).toMatchObject({ status: "WAIVED", waiveReason: "manual", planRuleId: clinicRule });
    const end = await row(f.booking.id);
    expect({ copagoCents: end.copagoCents, paymentStatus: end.paymentStatus, onlineDepositCents: end.onlineDepositCents }).toEqual({
      copagoCents: before.copagoCents,
      paymentStatus: before.paymentStatus,
      onlineDepositCents: 3_000_00,
    });

    // (f) Cancelar con aviso a tiempo (5 días, plazo 24 h): sin cargo, como el turno suelto (C-AUS3 / E13).
    const far = await planBooking({ planRuleId: clinicRule, inMs: 5 * DAY });
    const ot = await runWithRls(T.tenantId, (tx) => quoteFeeInTx(tx, { tenantId: T.tenantId, bookingId: far.booking.id, kind: "LATE_CANCEL", fromStatus: "CONFIRMED", now }));
    expect(ot.quote).toEqual({ kind: "none", reason: "on-time" });

    // (g) Plan sin precio (D-CF6-B7): el % va sobre el precio Particular (escalera de `lib/copago.ts`).
    await db.insurer.updateMany({ where: { tenantId: T.tenantId, isParticular: true }, data: { copagoCents: 7_000_00 } });
    const np = await planBooking({ planRuleId: clinicRule, noPrice: true });
    const nq = await runWithRls(T.tenantId, (tx) => quoteFeeInTx(tx, { tenantId: T.tenantId, bookingId: np.booking.id, kind: "NO_SHOW", fromStatus: "CONFIRMED", now }));
    expect(nq.facts?.planFeeBase).toEqual({ planHasPrice: false, sessionPriceCents: null, particularQuoteCents: 7_000_00 });
    expect(nq.quote).toMatchObject({ kind: "fee", scope: "plan", quoteCents: 7_000_00, prepaidCents: 0 });

    // (h) W2-REV-2 (INT-W2, default hasta que decida Martin): la foto rige solo con el plan VIVO. Un turno que sigue
    // CONFIRMED en un plan cancelado o terminado «dejando los turnos», o archivado, no cotiza (`none/plan`, sin foto en los
    // hechos) y al marcarlo Ausente no pregunta ni escribe; en pausa sí cotiza. Sigue en 1 sentencia.
    const closed = [
      { status: "CANCELLED", archived: false },
      { status: "COMPLETED", archived: false },
      { status: "ACTIVE", archived: true },
    ] as const;
    for (const c of closed) {
      const g = await planBooking({ planRuleId: clinicRule });
      await db.treatmentProgram.update({ where: { id: g.programId }, data: { status: c.status, archivedAt: c.archived ? new Date() : null } });
      const mq = await measure(() =>
        runWithRls(T.tenantId, (tx) => quoteFeeInTx(tx, { tenantId: T.tenantId, bookingId: g.booking.id, kind: "NO_SHOW", fromStatus: "CONFIRMED", now }))
      );
      expect(mq.m.statements, `${c.status}${c.archived ? " archivado" : ""}`).toBe(1);
      expect(mq.result.quote, `${c.status}${c.archived ? " archivado" : ""}`).toEqual({ kind: "none", reason: "plan" });
      expect(mq.result.facts?.planRule).toBeNull();
      if (!c.archived) {
        asUser(T.userId);
        const rs = await setBookingStatus(g.booking.id, "NO_SHOW", v(g.booking.updatedAt));
        asAnonymous();
        expect(rs).toMatchObject({ ok: true });
        expect(rs).not.toHaveProperty("feePrompt");
        expect(await fees(g.booking.id)).toHaveLength(0);
      }
    }
    const paused = await planBooking({ planRuleId: clinicRule });
    await db.treatmentProgram.update({ where: { id: paused.programId }, data: { status: "PAUSED" } });
    const pq = await runWithRls(T.tenantId, (tx) => quoteFeeInTx(tx, { tenantId: T.tenantId, bookingId: paused.booking.id, kind: "NO_SHOW", fromStatus: "CONFIRMED", now }));
    expect(pq.quote).toMatchObject({ kind: "fee", scope: "plan", planRuleId: clinicRule, quoteCents: CUOTA });
  }, T_OUT);
});
