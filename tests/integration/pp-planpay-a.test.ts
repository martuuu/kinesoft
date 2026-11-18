/**
 * [PP-PLANPAY-a] Pago del plan: link (C-PP-M5, P2, P6, fila 40, B6), webhook (asignación, reversión, H-MIG2-4, regla M2
 * de PAY + fila 57), consumo del crédito en `commitPlanRowsInTx` (E-1), `toggleBilling` (a)(b)(c), `deleteBooking`
 * (H-MIG2-2), las salidas de `allocatePlanPayment` contra el guard REAL de M28 (B8) y la carrera webhook vs cobro a mano.
 *
 * Por la RUTA REAL del webhook (`app/api/webhooks/mercadopago/route.ts` → `consumeConnectWebhook`) contra el MP FALSO,
 * con el guard y los triggers de M18/M26/M28 reales. Lo único reemplazado es lo externo (red de MP, rate limit, sesión
 * de Supabase) y el listener de `query` de `@/lib/db` (para contar sentencias).
 *
 * Los tres roles: `test:integration` (kinesoft_app, RLS), `:owner` (BYPASSRLS, prod) y `:service` (el webhook siempre
 * va por service). B8 además repite cada caso adentro de la tx como owner, `kinesoft_app` y `kinesoft_service`.
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";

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
import { Prisma, type PrismaClient } from "@prisma/client";
import { POST } from "@/app/api/webhooks/mercadopago/route";
import { consumeConnectWebhook } from "@/lib/mp-connect/consume";
import { createPlan, previewPlan } from "@/lib/plans";
import { repricePlan } from "@/lib/plans-edit";
import { generatePlanBookings, linkBookingToSession, previewGeneratePlanBookings } from "@/lib/plans-adopt";
import type { PlanCreateInput, PlanPreview, PlanRowResolution } from "@/lib/plans-types";
import { archiveBooking, setBookingCopagoPaid, updateBooking } from "@/lib/bookings";
import { BOOKING_ONLINE_CHARGE_PATIENT_ERROR } from "@/lib/bookings-types";
import { refundOnlineCharge } from "@/lib/online-charge-actions";
import { beginChargeRefundInTx } from "@/lib/online-charge-refund-internal";
import { applyPlanCredit, createPlanPaymentLink } from "@/lib/plan-payments";
import {
  PLAN_COLLECT_COPY,
  createPlanPaymentLinkInTx,
  loadPlanAllocationInTx,
  planRefundCheckInTx,
  planMoneyByProgramInTx,
  writeAllocationPlanInTx,
} from "@/lib/plan-payments-internal";
import { allocatePlanPayment, PLAN_CHARGE_CONCEPT, PLAN_PAY_COPY } from "@/lib/plan-payment-logic";
import { balanceOf, loadPlansInTx } from "@/lib/plans-read-internal";
import { openPaymentLinkPreference } from "@/lib/payment-links-internal";
import { createPaymentLink } from "@/lib/payment-links";
import { PAYMENT_LINK_COPY } from "@/lib/online-payments-copy";
import { ONLINE_COLLECT_COPY } from "@/lib/online-payments-copy";
import { chargeFlagsOf } from "@/lib/online-charges-view";
import { planChargeCreditableSql } from "@/lib/online-charge-effective-sql";
import { runWithRls } from "@/lib/rls";
import { formatARS } from "@/lib/format";
import { measure } from "@/tests/helpers/query-counter";
import { asApp, attempt } from "@/tests/helpers/migration-sql";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import { __setEmailTransportForTests, type SendEmailInput, type SendEmailResult } from "@/lib/email";
import { listPublicSlots, submitPublicBooking } from "@/lib/public-booking";
import { toARDateKey } from "@/lib/datetime-ar";
import {
  connectFakeAccount,
  fakeMpGetPreference,
  installFakeMp,
  payFake,
  resetFakeMp,
  setPaymentPolicy,
  type FakeAccount,
  type InstalledFakeMp,
} from "@/tests/helpers/mp-connect-fake";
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
type Tx = Prisma.TransactionClient;
const CUOTA = 500_000;
const CASH = { paid: true as const, method: "CASH" as const };

/** Lunes 10:00 AR desde 2030 (turnos futuros). */
const LUN_10 = { v: 1 as const, frequency: "weekly" as const, slots: [{ dow: 1 as const, startMin: 600 }] };
let weekSeq = 0;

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

// Cada caso arma planes por las actions reales y paga por el MP falso (decenas de tx): con la máquina compartida entre
// sesiones el default de 30 s no alcanza. B8 y la carrera, más.
describe.skipIf(!RUN)("[PP-PLANPAY-a] pago del plan: link, webhook, crédito, toggleBilling y deleteBooking", { timeout: 180_000 }, () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let acc: FakeAccount;
  let fake: InstalledFakeMp | null = null;

  beforeAll(async () => {
    db = ownerClient();
    // El barrido de huérfanos es limpieza: con varias sesiones barriendo a la vez en la máquina compartida, dos pueden
    // borrar el mismo consultorio (P2025) o tardar más que el hook. No es lo que se prueba acá: no frena la corrida.
    await sweepOrphanTestTenants(db).catch(() => 0);
  }, 300_000);
  afterAll(async () => {
    await db?.$disconnect();
  });
  beforeEach(async () => {
    resetFakeMp();
    T = await createEphemeralTenant(db, { vertical: "KINESIOLOGY", plan: "PRO" });
    acc = await connectFakeAccount(db, T, {});
    fake = installFakeMp({ webhook: POST, reset: false });
    asUser(T.userId);
  });
  afterEach(async () => {
    fake?.uninstall();
    fake = null;
    await T?.cleanup();
  });

  // ── fixtures ────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Plan PER_SESSION de $ 5.000 por la action real (preview + commit). `booked` = turnos para todas las sesiones. */
  async function newPlan(o: { sessions: number; booked: boolean; patientId?: string }) {
    const patientId = o.patientId ?? (await addPatient(db, T));
    weekSeq += o.sessions + 1;
    const start = new Date(Date.UTC(2030, 0, 7) + weekSeq * 7 * 86_400_000);
    const input: PlanCreateInput = {
      idempotencyKey: randomUUID(),
      patientId,
      discipline: "KINESIOLOGY",
      practitionerId: T.practitionerId,
      serviceId: T.serviceId,
      locationId: null,
      schedule: LUN_10,
      startDayKey: start.toISOString().slice(0, 10),
      totalSessions: o.sessions,
      pricing: { mode: "PER_SESSION", pricePerSessionCents: CUOTA },
      rows: [],
      stateToken: "x",
    };
    const p = await previewPlan(input);
    if (!p.ok) throw new Error(p.error);
    const r = await createPlan({ ...input, stateToken: p.preview.stateToken, rows: (o.booked ? acceptDefaults : allNone)(p.preview) });
    if (!r.ok) throw new Error(`createPlan: ${JSON.stringify(r)}`);
    const bookings = await db.booking.findMany({ where: { programId: r.programId }, orderBy: { scheduledFor: "asc" } });
    return { programId: r.programId, patientId, bookingIds: bookings.map((b) => b.id) };
  }

  /** «Link de pago del plan» por la action del staff; devuelve el cobro y su preferencia en el MP falso. */
  async function planLink(programId: string) {
    const r = await createPlanPaymentLink({ programId, idempotencyKey: randomUUID() });
    if (!r.ok) throw new Error(`createPlanPaymentLink: ${r.error}`);
    const c = await db.onlineCharge.findUniqueOrThrow({ where: { id: r.data.chargeId } });
    return { ...r.data, preferenceId: c.preferenceId! };
  }

  /** Un cobro de TURNO por SQL (molde pp-mig2): ACTIVE, o llevado a AUTHORIZED. Key `link:` salvo que se pase otra. */
  async function bookingCharge(bookingId: string, o: { kind?: "FULL" | "DEPOSIT"; amountCents?: number; key?: string; status?: "ACTIVE" | "AUTHORIZED" } = {}) {
    const b = await db.booking.findUniqueOrThrow({ where: { id: bookingId } });
    const id = `pppa-oc-${uniqueSuffix()}`;
    await db.$executeRaw`
      INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId",
        "bookingId", "amountCents", currency, concept, "publicToken", "createdByUserId", "expiresAt", "idempotencyKey",
        "copagoBasisCents", "createdAt", "updatedAt")
      VALUES (${id}, ${T.tenantId}, 'LINK'::"OnlineChargeOrigin", ${o.kind ?? "FULL"}::"OnlineChargeKind",
        'ACTIVE'::"OnlineChargeStatus", ${acc.accountId}, ${b.practitionerId}, ${b.patientId}, ${bookingId},
        ${o.amountCents ?? CUOTA}, 'ARS', 'Sesión', ${randomBytes(16).toString("base64url")}, ${T.userId},
        (now() AT TIME ZONE 'UTC') + interval '1 day', ${o.key ?? `link:${randomUUID()}`},
        ${(o.kind ?? "FULL") === "FULL" ? (o.amountCents ?? CUOTA) : null}, now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
    if (o.status === "AUTHORIZED") {
      await db.$executeRaw`UPDATE "OnlineCharge" SET status = 'AUTHORIZED'::"OnlineChargeStatus", "updatedAt" = now() AT TIME ZONE 'UTC' WHERE id = ${id}`;
    }
    return id;
  }

  const charge = (id: string) => db.onlineCharge.findUniqueOrThrow({ where: { id } });
  const bookingRow = (id: string) => db.booking.findUniqueOrThrow({ where: { id } });
  const liveAllocs = (programId: string) =>
    db.onlineChargeAllocation.findMany({ where: { programId, reversedAt: null }, orderBy: { createdAt: "asc" } });
  const moneyOf = async (programId: string) =>
    (await planMoneyByProgramInTx(db, T.tenantId, [programId])).get(programId) ?? { creditCents: 0, inProcessCents: 0, paidCents: 0, liveLinkId: null };

  /**
   * Invariantes de plata (diseño §8.3, `assertPlanMoneyInvariants`): Σ vivas por cobro ≤ monto; ninguna viva de un cobro
   * no PAID; `onlineDepositCents` = `booking_online_deposit_total`; ningún turno por encima de su cuota; un PAID-MP sin
   * cobrador con asignaciones está cubierto entero (o por su propio FULL).
   */
  async function assertPlanMoneyInvariants() {
    const overCharge = await db.$queryRaw<{ id: string }[]>`
      SELECT c.id FROM "OnlineCharge" c JOIN "OnlineChargeAllocation" a ON a."chargeId" = c.id AND a."reversedAt" IS NULL
       WHERE c."tenantId" = ${T.tenantId} GROUP BY c.id, c."amountCents" HAVING sum(a.cents) > c."amountCents"`;
    expect(overCharge).toEqual([]);
    const notPaid = await db.$queryRaw<{ id: string }[]>`
      SELECT a.id FROM "OnlineChargeAllocation" a JOIN "OnlineCharge" c ON c.id = a."chargeId"
       WHERE a."tenantId" = ${T.tenantId} AND a."reversedAt" IS NULL AND c.status <> 'PAID'`;
    expect(notPaid).toEqual([]);
    const drift = await db.$queryRaw<{ id: string }[]>`
      SELECT b.id FROM "Booking" b WHERE b."tenantId" = ${T.tenantId}
         AND b."onlineDepositCents" <> booking_online_deposit_total(b."tenantId", b.id)`;
    expect(drift).toEqual([]);
    const over = await db.$queryRaw<{ id: string }[]>`
      SELECT b.id FROM "Booking" b WHERE b."tenantId" = ${T.tenantId} AND b."copagoCents" IS NOT NULL
         AND b."paymentStatus" <> 'PAID' AND b."onlineDepositCents" > b."copagoCents"`;
    expect(over).toEqual([]);
    const uncovered = await db.$queryRaw<{ id: string }[]>`
      SELECT b.id FROM "Booking" b WHERE b."tenantId" = ${T.tenantId} AND b."paymentStatus" = 'PAID'
         AND b."copagoPaymentMethod" = 'MERCADO_PAGO' AND b."copagoCollectedById" IS NULL
         AND EXISTS (SELECT 1 FROM "OnlineChargeAllocation" a WHERE a."bookingId" = b.id AND a."reversedAt" IS NULL)
         AND b."onlineDepositCents" < b."copagoCents"
         AND NOT EXISTS (SELECT 1 FROM "OnlineCharge" c WHERE c.status = 'PAID' AND c.kind = 'FULL'
                          AND COALESCE(c."imputedBookingId", c."bookingId") = b.id)`;
    expect(uncovered).toEqual([]);
  }

  // ── Link del plan ───────────────────────────────────────────────────────────────────────────────────────────────

  it("[PP-PLANPAY-a1] link: monto = falta pagar (server), reuso con el mismo monto, reemplazo si cambió, links de turno anulados; P6", async () => {
    const plan = await newPlan({ sessions: 3, booked: true });
    expect(plan.bookingIds).toHaveLength(3);
    // Un link de turno ACTIVE antes del pago del plan: lo iba a cubrir el plan (§2.2) → `manual`.
    const bookingLink = await bookingCharge(plan.bookingIds[0]);

    // P6: la política no tiene fila (= PER_BOOKING) y el staff igual genera el link.
    const l1 = await planLink(plan.programId);
    expect(l1).toMatchObject({ amountCents: 3 * CUOTA, capped: false, reused: false, accountKind: "PRACTITIONER" });
    const c1 = await charge(l1.chargeId);
    expect(c1).toMatchObject({ origin: "LINK", kind: "FREE", bookingId: null, programId: plan.programId, concept: PLAN_CHARGE_CONCEPT, practitionerId: T.practitionerId, status: "ACTIVE" });
    expect(c1.idempotencyKey.startsWith(`plan:${plan.programId}:`)).toBe(true);
    expect(await charge(bookingLink)).toMatchObject({ status: "CANCELLED", cancelReason: "manual" });

    // Mismo monto → se reusa (B6).
    const again = await planLink(plan.programId);
    expect(again).toMatchObject({ chargeId: l1.chargeId, reused: true });

    // Cobro a mano de un turno (sin crédito todavía: permitido) → cambió lo que falta → se reemplaza.
    const b3 = await bookingRow(plan.bookingIds[2]);
    expect(await setBookingCopagoPaid(b3.id, CASH, b3.updatedAt.toISOString())).toMatchObject({ ok: true });
    const l2 = await planLink(plan.programId);
    expect(l2.chargeId).not.toBe(l1.chargeId);
    expect(l2.amountCents).toBe(2 * CUOTA);
    expect(await charge(l1.chargeId)).toMatchObject({ status: "CANCELLED", cancelReason: "manual" });
    // Un link vivo por plan.
    expect(await db.onlineCharge.count({ where: { programId: plan.programId, status: { in: ["ACTIVE", "AUTHORIZED"] } } })).toBe(1);
  });

  it("[PP-PLANPAY-a2] P2 y el portal: PAUSED/CANCELLED no; COMPLETED con deuda sí; portal exige TOTAL|BOTH y política ≠ OFF (fila 40)", async () => {
    const plan = await newPlan({ sessions: 2, booked: true });
    const viaPortal = () =>
      runWithRls(T.tenantId, (tx) =>
        createPlanPaymentLinkInTx(tx, { tenantId: T.tenantId, programId: plan.programId, via: "portal", createdByUserId: T.userId, sheetUuid: randomUUID(), now: new Date() })
      );
    expect(await viaPortal()).toEqual({ kind: "blocked", reason: "mode" });
    await db.bookingPaymentPolicy.upsert({
      where: { tenantId: T.tenantId },
      create: { tenantId: T.tenantId, mode: "OFF", planPaymentMode: "TOTAL" },
      update: { mode: "OFF", planPaymentMode: "TOTAL" },
    });
    expect(await viaPortal()).toEqual({ kind: "blocked", reason: "no-account" });
    await db.bookingPaymentPolicy.update({ where: { tenantId: T.tenantId }, data: { mode: "OPTIONAL" } });
    const portal = await viaPortal();
    expect(portal).toMatchObject({ kind: "ok", amountCents: 2 * CUOTA, reused: false });
    if (portal.kind !== "ok") throw new Error("portal");
    expect((await charge(portal.chargeId)).idempotencyKey.startsWith(`portal:plan:${plan.programId}:`)).toBe(true);
    // Vence a las 24 h (C-PP-M1).
    expect(+(await charge(portal.chargeId)).expiresAt - Date.now()).toBeLessThanOrEqual(24 * 3_600_000 + 5_000);

    await db.treatmentProgram.update({ where: { id: plan.programId }, data: { status: "PAUSED" } });
    expect(await createPlanPaymentLink({ programId: plan.programId, idempotencyKey: randomUUID() })).toEqual({ ok: false, error: PLAN_PAY_COPY.notPayable.status });
    await db.treatmentProgram.update({ where: { id: plan.programId }, data: { status: "CANCELLED" } });
    expect(await createPlanPaymentLink({ programId: plan.programId, idempotencyKey: randomUUID() })).toEqual({ ok: false, error: PLAN_PAY_COPY.notPayable.status });
    await db.treatmentProgram.update({ where: { id: plan.programId }, data: { status: "COMPLETED" } });
    const done = await planLink(plan.programId);
    expect(done.amountCents).toBe(2 * CUOTA);
  });

  // Fixer de PP-W2: desde el portal, con el consultorio suspendido no se genera el link del plan (BO2-D), como CXL/RSC.
  it("[PP-PLANPAY-a17] [PP-W2F15] consultorio suspendido: el portal no genera el link del plan (mp-off) ni escribe", async () => {
    const plan = await newPlan({ sessions: 2, booked: true });
    await db.bookingPaymentPolicy.upsert({
      where: { tenantId: T.tenantId },
      create: { tenantId: T.tenantId, mode: "OPTIONAL", planPaymentMode: "TOTAL" },
      update: { mode: "OPTIONAL", planPaymentMode: "TOTAL" },
    });
    const viaPortal = () =>
      runWithRls(T.tenantId, (tx) =>
        createPlanPaymentLinkInTx(tx, { tenantId: T.tenantId, programId: plan.programId, via: "portal", createdByUserId: T.userId, sheetUuid: randomUUID(), now: new Date() })
      );
    await db.tenant.update({ where: { id: T.tenantId }, data: { status: "SUSPENDED", statusChangedAt: new Date() } });
    expect(await viaPortal()).toEqual({ kind: "blocked", reason: "mp-off" });
    expect(await db.onlineCharge.count({ where: { tenantId: T.tenantId, programId: plan.programId } })).toBe(0);
    // Control positivo: reactivado, sale.
    await db.tenant.update({ where: { id: T.tenantId }, data: { status: "ACTIVE", statusChangedAt: new Date() } });
    expect(await viaPortal()).toMatchObject({ kind: "ok", amountCents: 2 * CUOTA });
  });

  // ── Webhook ─────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[PP-PLANPAY-a3] webhook PAID: asigna en orden, marca PAID-MP los cubiertos, onlineDepositCents por el trigger; replay ×3 = un solo juego", async () => {
    const plan = await newPlan({ sessions: 3, booked: true });
    const l = await planLink(plan.programId);
    const paid = await payFake(l.preferenceId, "approved");
    expect(paid.webhookStatus).toBe(200);

    const c = await charge(l.chargeId);
    expect(c.status).toBe("PAID");
    const allocs = await liveAllocs(plan.programId);
    expect(allocs.map((a) => [a.bookingId, a.cents, a.chargeId])).toEqual(plan.bookingIds.map((id) => [id, CUOTA, l.chargeId]));
    for (const id of plan.bookingIds) {
      expect(await bookingRow(id)).toMatchObject({ paymentStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO", copagoCollectedById: null, copagoPaidAt: null, onlineDepositCents: CUOTA });
    }
    expect(await moneyOf(plan.programId)).toMatchObject({ paidCents: 3 * CUOTA, creditCents: 0 });

    // Replay: el mismo pago tres veces por el consumidor (y la ruta) → nada nuevo.
    for (let i = 0; i < 3; i++) {
      expect(await consumeConnectWebhook({ acct: acc.webhookRef, paymentId: paid.paymentId })).toMatchObject({ result: "replay" });
    }
    expect(await db.onlineChargeAllocation.count({ where: { programId: plan.programId } })).toBe(3);
    // El aviso del pago del plan, una vez.
    const notes = await db.notification.findMany({ where: { tenantId: T.tenantId, title: { startsWith: "Pago del plan" } } });
    expect(new Set(notes.map((n) => n.title))).toEqual(new Set([`Pago del plan · ${formatARS(3 * CUOTA)}`]));
    await assertPlanMoneyInvariants();
  });

  it("[PP-PLANPAY-a4] H-MIG2-4: un turno con link ACTIVE queda cubierto y su link `collected`; con uno AUTHORIZED no se cubre y queda crédito", async () => {
    const plan = await newPlan({ sessions: 2, booked: true });
    const l = await planLink(plan.programId);
    // Después de crear el link del plan (si no, los anula `manual`): uno ACTIVE en el 1.º y uno AUTHORIZED en el 2.º.
    const active = await bookingCharge(plan.bookingIds[0], { kind: "DEPOSIT", amountCents: 100_000 });
    await bookingCharge(plan.bookingIds[1], { status: "AUTHORIZED" });
    await payFake(l.preferenceId, "approved");

    expect(await charge(active)).toMatchObject({ status: "CANCELLED", cancelReason: "collected" });
    expect(await bookingRow(plan.bookingIds[0])).toMatchObject({ paymentStatus: "PAID", onlineDepositCents: CUOTA });
    expect(await bookingRow(plan.bookingIds[1])).toMatchObject({ paymentStatus: "UNPAID", onlineDepositCents: 0 });
    expect((await liveAllocs(plan.programId)).map((a) => a.bookingId)).toEqual([plan.bookingIds[0]]);
    expect(await moneyOf(plan.programId)).toMatchObject({ creditCents: CUOTA });
    await assertPlanMoneyInvariants();
  });

  it("[PP-PLANPAY-a5] P5: un turno del plan atendido por OTRO profesional también queda cubierto", async () => {
    const other = await addPractitioner(db, T);
    const plan = await newPlan({ sessions: 2, booked: true });
    await db.booking.update({ where: { id: plan.bookingIds[1] }, data: { practitionerId: other.practitionerId } });
    const l = await planLink(plan.programId);
    await payFake(l.preferenceId, "approved");
    expect(await bookingRow(plan.bookingIds[1])).toMatchObject({ practitionerId: other.practitionerId, paymentStatus: "PAID", onlineDepositCents: CUOTA });
    // La plata entró a la cuenta del responsable (Caja: el cobro, una vez, del profesional del cobro).
    expect(await charge(l.chargeId)).toMatchObject({ practitionerId: T.practitionerId, mpAccountId: acc.accountId });
    await assertPlanMoneyInvariants();
  });

  it("[PP-PLANPAY-a6] duplicado: un pago del plan reemplazado (fila 57) y un link del portal anulado (M2 de PAY) que igual se pagan", async () => {
    const plan = await newPlan({ sessions: 3, booked: true });
    const l1 = await planLink(plan.programId); // $ 15.000
    const b3 = await bookingRow(plan.bookingIds[2]);
    expect(await setBookingCopagoPaid(b3.id, CASH, b3.updatedAt.toISOString())).toMatchObject({ ok: true });
    // Reemplazo por el núcleo (sin el vencimiento post-commit de la action: el paciente todavía tiene el checkout viejo).
    const l2 = await runWithRls(T.tenantId, (tx) =>
      createPlanPaymentLinkInTx(tx, { tenantId: T.tenantId, programId: plan.programId, via: "staff", createdByUserId: T.userId, sheetUuid: randomUUID(), now: new Date() })
    );
    if (l2.kind !== "ok") throw new Error("l2");
    expect(await charge(l1.chargeId)).toMatchObject({ status: "CANCELLED", cancelReason: "manual" });

    await payFake(l1.preferenceId, "approved");
    const c1 = await charge(l1.chargeId);
    expect(c1.status).toBe("PAID");
    expect(chargeFlagsOf(c1.rawPayload).duplicate).toBe(true);
    // La plata igual es del plan: cubre los 2 impagos y lo que sobra es crédito; el link vivo (monto viejo) se anula.
    expect((await liveAllocs(plan.programId)).map((a) => a.bookingId).sort()).toEqual(plan.bookingIds.slice(0, 2).sort());
    expect(await moneyOf(plan.programId)).toMatchObject({ creditCents: CUOTA });
    expect(await charge(l2.chargeId)).toMatchObject({ status: "CANCELLED", cancelReason: "collected" });

    // M2 de PAY: un link del portal (key `portal:`) anulado y pagado igual es duplicado.
    const loose = await newPlan({ sessions: 1, booked: true });
    const portalKey = `portal:${loose.bookingIds[0]}:DEPOSIT:${randomUUID()}`;
    const pc = await bookingCharge(loose.bookingIds[0], { kind: "DEPOSIT", amountCents: 100_000, key: portalKey });
    const pref = await openPaymentLinkPreference({ tenantId: T.tenantId, chargeId: pc });
    expect(pref.ok).toBe(true);
    await db.$executeRaw`UPDATE "OnlineCharge" SET status = 'CANCELLED'::"OnlineChargeStatus", "cancelledAt" = now() AT TIME ZONE 'UTC',
      "cancelReason" = 'manual', "updatedAt" = now() AT TIME ZONE 'UTC' WHERE id = ${pc}`;
    const prefId = (await charge(pc)).preferenceId!;
    await payFake(prefId, "approved");
    expect(chargeFlagsOf((await charge(pc)).rawPayload).duplicate).toBe(true);
    await assertPlanMoneyInvariants();
  });

  it("[PP-PLANPAY-a7] reintegro del pago del plan: todas las asignaciones `refunded`, los turnos vuelven a «por cobrar», aviso", async () => {
    const plan = await newPlan({ sessions: 2, booked: true });
    const l = await planLink(plan.programId);
    await payFake(l.preferenceId, "approved");
    expect(await liveAllocs(plan.programId)).toHaveLength(2);
    await payFake(l.preferenceId, "refunded");

    expect(await charge(l.chargeId)).toMatchObject({ status: "REFUNDED" });
    const all = await db.onlineChargeAllocation.findMany({ where: { programId: plan.programId } });
    expect(all.map((a) => a.reverseReason)).toEqual(["refunded", "refunded"]);
    for (const id of plan.bookingIds) {
      expect(await bookingRow(id)).toMatchObject({ paymentStatus: "UNPAID", copagoPaymentMethod: null, onlineDepositCents: 0 });
    }
    expect(await moneyOf(plan.programId)).toMatchObject({ creditCents: 0, paidCents: 0 });
    const n = await db.notification.findFirst({ where: { tenantId: T.tenantId, title: { startsWith: "Reintegro del pago del plan" } } });
    expect(n?.body).toContain("2 turnos vuelven a «por cobrar»");
    await assertPlanMoneyInvariants();
  });

  it("[PP-PLANPAY-a8] seña reintegrada en un turno que completó el plan → vuelve a «por cobrar» (recheck con el turno bloqueado)", async () => {
    const plan = await newPlan({ sessions: 1, booked: true });
    const [b1] = plan.bookingIds;
    const sena = await bookingCharge(b1, { kind: "DEPOSIT", amountCents: 200_000 });
    const senaPref = await openPaymentLinkPreference({ tenantId: T.tenantId, chargeId: sena });
    if (!senaPref.ok) throw new Error("pref");
    await payFake((await charge(sena)).preferenceId!, "approved");
    expect(await bookingRow(b1)).toMatchObject({ paymentStatus: "UNPAID", onlineDepositCents: 200_000 });
    const l = await planLink(plan.programId);
    expect(l.amountCents).toBe(CUOTA - 200_000);
    await payFake(l.preferenceId, "approved");
    expect(await bookingRow(b1)).toMatchObject({ paymentStatus: "PAID", onlineDepositCents: CUOTA });

    await payFake((await charge(sena)).preferenceId!, "refunded");
    expect(await bookingRow(b1)).toMatchObject({ paymentStatus: "UNPAID", copagoPaymentMethod: null, onlineDepositCents: CUOTA - 200_000 });
    await assertPlanMoneyInvariants();
  });

  // ── Consumo del crédito (E-1) ───────────────────────────────────────────────────────────────────────────────────

  it("[PP-PLANPAY-a9] E-1: sesiones pagadas por adelantado sin turno → crédito; generar los turnos lo consume en la misma tx", async () => {
    const plan = await newPlan({ sessions: 3, booked: false });
    expect(plan.bookingIds).toEqual([]);
    const l = await planLink(plan.programId);
    expect(l.amountCents).toBe(3 * CUOTA); // P4: PER_SESSION = precio × sesiones vivas
    await payFake(l.preferenceId, "approved");
    expect(await db.onlineChargeAllocation.count({ where: { programId: plan.programId } })).toBe(0);
    expect(await moneyOf(plan.programId)).toMatchObject({ creditCents: 3 * CUOTA });

    // Saldo del staff con el crédito (opt-in `money`): cobrado = el crédito; «Falta pagar» = 0.
    const [raw] = await runWithRls(T.tenantId, (tx) => loadPlansInTx(tx, T.tenantId, { id: plan.programId }, { money: true }));
    expect(balanceOf(raw)).toMatchObject({ agreedCents: 3 * CUOTA, collectedCents: 3 * CUOTA, dueCents: 0, overpaidCents: 0 });

    const p = await previewGeneratePlanBookings({ programId: plan.programId });
    if (!p.ok) throw new Error(p.error);
    const r = await generatePlanBookings({ programId: plan.programId, rows: acceptDefaults(p.preview), stateToken: p.preview.stateToken });
    expect(r).toMatchObject({ ok: true, data: { createdBookings: 3 } });
    const created = await db.booking.findMany({ where: { programId: plan.programId } });
    expect(created).toHaveLength(3);
    for (const b of created) expect(b).toMatchObject({ paymentStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO", onlineDepositCents: CUOTA });
    expect(await moneyOf(plan.programId)).toMatchObject({ creditCents: 0 });
    await assertPlanMoneyInvariants();
  });

  // ── toggleBilling y deleteBooking ───────────────────────────────────────────────────────────────────────────────

  it("[PP-PLANPAY-a10] toggleBilling: (a) cubierto por el plan no se desmarca ni cambia de medio; (b) con crédito no se cobra a mano; «Aplicar saldo a favor»; (c) parcial ok", async () => {
    // (a)
    const plan = await newPlan({ sessions: 2, booked: false });
    // Un turno creado POR FUERA del motor (carrera 4 del §6: reactivación sin lock del paciente) → queda con crédito.
    const sessions = await db.session.findMany({ where: { programId: plan.programId }, orderBy: { index: "asc" } });
    const l = await planLink(plan.programId);
    await payFake(l.preferenceId, "approved");
    const direct = await db.booking.create({
      data: {
        tenantId: T.tenantId, patientId: plan.patientId, practitionerId: T.practitionerId, serviceId: T.serviceId,
        scheduledFor: new Date(Date.UTC(2031, 5, 2, 13)), durationMin: 45, idempotencyKey: randomUUID(), status: "CONFIRMED",
        copagoCents: CUOTA, pricedByPlan: true, programId: plan.programId, sessionId: sessions[0].id,
      },
    });
    // (b) crédito sin aplicar → no se cobra a mano.
    expect(await setBookingCopagoPaid(direct.id, CASH, direct.updatedAt.toISOString())).toEqual({
      ok: false,
      error: PLAN_COLLECT_COPY.creditAvailable(2 * CUOTA),
    });
    expect(await bookingRow(direct.id)).toMatchObject({ paymentStatus: "UNPAID" });
    // «Aplicar saldo a favor».
    expect(await applyPlanCredit({ programId: plan.programId })).toEqual({ ok: true, data: { markedPaid: 1, coveredBookings: 1, creditAfterCents: CUOTA } });
    const covered = await bookingRow(direct.id);
    expect(covered).toMatchObject({ paymentStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO" });
    // (a) desmarcar o cambiar el medio → «Lo pagó el plan». CF6b (P0-17): el copy pasa a ser NEUTRO (sin «Mercado Pago»),
    // porque la misma rama rechaza también un turno cubierto por la seña del plan cobrada en el consultorio
    // (`[CF6-PSM-BK2]`); se afirma por la constante, así que el literal lo cambia INT-W2 sin tocar este caso.
    expect(await setBookingCopagoPaid(direct.id, { paid: false }, covered.updatedAt.toISOString())).toEqual({ ok: false, error: PLAN_COLLECT_COPY.coveredByPlan });
    expect(await setBookingCopagoPaid(direct.id, CASH, covered.updatedAt.toISOString())).toEqual({ ok: false, error: PLAN_COLLECT_COPY.coveredByPlan });
    expect(await bookingRow(direct.id)).toMatchObject({ paymentStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO" });

    // (c) parcial: el plan cubrió $ 5.000 de una cuota que subió a $ 8.000 → se cobra el resto a mano, mismo techo.
    const p2 = await newPlan({ sessions: 1, booked: true });
    const l2 = await planLink(p2.programId);
    await db.$executeRaw`UPDATE "Booking" SET "copagoCents" = 800000 WHERE id = ${p2.bookingIds[0]}`;
    await payFake(l2.preferenceId, "approved");
    const part = await bookingRow(p2.bookingIds[0]);
    expect(part).toMatchObject({ paymentStatus: "UNPAID", onlineDepositCents: CUOTA });
    const m = await measure(() => setBookingCopagoPaid(part.id, CASH, part.updatedAt.toISOString()));
    expect(m.result).toMatchObject({ ok: true });
    expect(m.m.statements).toBeLessThanOrEqual(12); // techo de as1c-cobros
    expect(m.m.transactions).toBe(1);
    const audit = await db.auditEvent.findFirst({ where: { tenantId: T.tenantId, entityId: part.id, action: "booking.copago_paid" } });
    expect(audit?.payload).toMatchObject({ planAllocatedCents: CUOTA, method: "CASH" });
    await assertPlanMoneyInvariants();
  });

  it("[PP-PLANPAY-a11] deleteBooking con una asignación (viva o revertida) → «tiene cobro online», nunca 500 (H-MIG2-2)", async () => {
    const plan = await newPlan({ sessions: 1, booked: true });
    const l = await planLink(plan.programId);
    await payFake(l.preferenceId, "approved");
    const [id] = plan.bookingIds;
    // Fuera del plan (la FK de la asignación es al turno, no al plan): llega al EXISTS.
    await db.$executeRaw`UPDATE "Booking" SET "programId" = NULL, "sessionId" = NULL, "pricedByPlan" = false WHERE id = ${id}`;
    const del = async () => archiveBooking(id, (await bookingRow(id)).updatedAt.toISOString());
    expect(await del()).toEqual({ ok: false, error: ONLINE_COLLECT_COPY.deleteWithOnlineCharge });
    await payFake(l.preferenceId, "refunded");
    expect(await db.onlineChargeAllocation.count({ where: { bookingId: id, reversedAt: { not: null } } })).toBe(1);
    expect(await del()).toEqual({ ok: false, error: ONLINE_COLLECT_COPY.deleteWithOnlineCharge });
    expect(await db.booking.count({ where: { id } })).toBe(1);
  });

  it("[PP-INT-W2-6] H-PPA-1: cambiar el paciente de un turno con una asignación del plan → «tiene cobro online», nunca 500", async () => {
    const plan = await newPlan({ sessions: 1, booked: true });
    const l = await planLink(plan.programId);
    await payFake(l.preferenceId, "approved");
    const [id] = plan.bookingIds;
    // Fuera del plan (un turno de plan corta antes con «es del paciente del plan»): llega al EXISTS de bookings-core.
    await db.$executeRaw`UPDATE "Booking" SET "programId" = NULL, "sessionId" = NULL, "pricedByPlan" = false WHERE id = ${id}`;
    const other = await addPatient(db, T);
    const before = await bookingRow(id);
    expect(await updateBooking({ id, patientId: other, expectedUpdatedAt: before.updatedAt.toISOString() })).toEqual({
      ok: false,
      error: BOOKING_ONLINE_CHARGE_PATIENT_ERROR,
    });
    expect((await bookingRow(id)).patientId).toBe(plan.patientId);
    // Con la asignación ya revertida (reintegro) sigue atada por la FK: mismo rechazo.
    await payFake(l.preferenceId, "refunded");
    const again = await bookingRow(id);
    expect(await updateBooking({ id, patientId: other, expectedUpdatedAt: again.updatedAt.toISOString() })).toEqual({
      ok: false,
      error: BOOKING_ONLINE_CHARGE_PATIENT_ERROR,
    });
  });

  it("[PP-INT-W2-7] H-PPA-2: un pago del plan con una sesión realizada (de cualquier profesional) NO se reintegra, ni desde el staff ni por la vía del portal/cron; sin consumo, sí y entero", async () => {
    // Bloqueo: el 2.º turno lo atendió OTRO profesional y está realizado (P5-d / fila 14).
    const plan = await newPlan({ sessions: 2, booked: true });
    const l = await planLink(plan.programId);
    await payFake(l.preferenceId, "approved");
    const other = await addPractitioner(db, T);
    await db.booking.update({ where: { id: plan.bookingIds[1] }, data: { practitionerId: other.practitionerId, status: "COMPLETED" } });
    const before = await charge(l.chargeId);
    const allocsBefore = await liveAllocs(plan.programId);

    // Staff («Reintegrar» de Cobros, dueño de la cuenta): copy del bloqueo, sin marca ni POST a MP.
    expect(await refundOnlineCharge({ chargeId: l.chargeId })).toEqual({ ok: false, error: PLAN_PAY_COPY.planConsumed });
    // La vía del portal y del cron entra por la MISMA función (`via: "portal"` es lo que el cron reintenta después).
    expect(
      await runWithRls(T.tenantId, (tx) =>
        beginChargeRefundInTx(tx, { tenantId: T.tenantId, chargeId: l.chargeId, actorUserId: null, now: new Date(), via: "portal" })
      )
    ).toEqual({ kind: "blocked", reason: "plan-consumed" });
    const after = await charge(l.chargeId);
    expect(after).toMatchObject({ status: "PAID", rawPayload: before.rawPayload });
    expect(chargeFlagsOf(after.rawPayload).refundState).toBeNull();
    expect(await liveAllocs(plan.programId)).toEqual(allocsBefore);
    expect(await db.auditEvent.count({ where: { tenantId: T.tenantId, entityId: l.chargeId, action: "onlineCharge.refund_requested" } })).toBe(0);

    // Control: un plan sin consumo (todo reversible) se reintegra ENTERO desde el staff y revierte sus asignaciones.
    const free = await newPlan({ sessions: 2, booked: true });
    const lf = await planLink(free.programId);
    await payFake(lf.preferenceId, "approved");
    expect(await liveAllocs(free.programId)).toHaveLength(2);
    const r = await refundOnlineCharge({ chargeId: lf.chargeId });
    expect(r).toEqual({ ok: true, data: { state: "refunded", amountCents: 2 * CUOTA, imputedTargetReopened: false } });
    expect(await charge(lf.chargeId)).toMatchObject({ status: "REFUNDED" });
    expect(await liveAllocs(free.programId)).toEqual([]);
    await assertPlanMoneyInvariants();
  });

  it("[PP-INT-W2-8] H-PPA-3 [E-4]: un plan con un pago del plan no puede quedar sin precio; sin pagos (o con otro precio) sí", async () => {
    const program = (id: string) => db.treatmentProgram.findUniqueOrThrow({ where: { id } });
    const paid = await newPlan({ sessions: 2, booked: false });
    const l = await planLink(paid.programId);
    await payFake(l.preferenceId, "approved");
    const before = await program(paid.programId);
    expect(await repricePlan({ programId: paid.programId, expectedUpdatedAt: before.updatedAt.toISOString(), pricing: null })).toMatchObject({
      ok: false,
      error: PLAN_PAY_COPY.hasPlanPayments,
    });
    expect(await program(paid.programId)).toMatchObject({ pricingMode: "PER_SESSION", pricePerSessionCents: CUOTA });
    // Con pagos, cambiar el precio (sin dejarlo en blanco) sigue permitido.
    expect(
      await repricePlan({
        programId: paid.programId,
        expectedUpdatedAt: before.updatedAt.toISOString(),
        pricing: { mode: "PER_SESSION", pricePerSessionCents: CUOTA + 100_000 },
      })
    ).toMatchObject({ ok: true });
    // Control: sin pagos del plan, «sin precio» pasa.
    const free = await newPlan({ sessions: 2, booked: false });
    const f = await program(free.programId);
    expect(await repricePlan({ programId: free.programId, expectedUpdatedAt: f.updatedAt.toISOString(), pricing: null })).toMatchObject({ ok: true });
    expect(await program(free.programId)).toMatchObject({ pricingMode: null });
  });

  it("[PP-INT-W2-9] H-PPA-5: vincular a un plan con crédito un turno con link ACTIVE → el crédito lo cubre, el link queda `collected` y su preferencia se vence en MP", async () => {
    const plan = await newPlan({ sessions: 1, booked: false });
    const l = await planLink(plan.programId);
    await payFake(l.preferenceId, "approved");
    expect(await moneyOf(plan.programId)).toMatchObject({ creditCents: CUOTA });
    // Turno suelto del mismo paciente con su link de pago vivo (preferencia abierta en el MP falso).
    weekSeq += 2;
    const { id: bookingId } = await db.booking.create({
      data: {
        tenantId: T.tenantId,
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        patientId: plan.patientId,
        scheduledFor: new Date(Date.UTC(2030, 0, 7, 13) + weekSeq * 7 * 86_400_000),
        durationMin: 45,
        idempotencyKey: randomUUID(),
        status: "CONFIRMED",
      },
      select: { id: true },
    });
    const link = await bookingCharge(bookingId, { kind: "FULL", amountCents: CUOTA });
    const pref = await openPaymentLinkPreference({ tenantId: T.tenantId, chargeId: link });
    if (!pref.ok) throw new Error("pref");
    const prefId = (await charge(link)).preferenceId!;
    expect(fakeMpGetPreference(prefId)?.expired).toBe(false);

    const session = await db.session.findFirstOrThrow({ where: { programId: plan.programId } });
    const program = await db.treatmentProgram.findUniqueOrThrow({ where: { id: plan.programId } });
    const r = await linkBookingToSession({
      programId: plan.programId,
      sessionId: session.id,
      bookingId,
      expectedBookingUpdatedAt: (await bookingRow(bookingId)).updatedAt.toISOString(),
      expectedUpdatedAt: program.updatedAt.toISOString(),
    });
    expect(r).toMatchObject({ ok: true });
    expect(await charge(link)).toMatchObject({ status: "CANCELLED", cancelReason: "collected" });
    // Sin H-PPA-5 la preferencia seguía abierta en MP hasta vencer (cobrable; el consumidor lo tomaba como duplicado).
    expect(fakeMpGetPreference(prefId)?.expired).toBe(true);
    expect(await bookingRow(bookingId)).toMatchObject({ paymentStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO" });
    await assertPlanMoneyInvariants();
  });

  it("[PP-INT-W2-10] §2.2 / fila 80: con el link del plan vivo, el staff no genera un link para un turno del plan; sin él, sí", async () => {
    const plan = await newPlan({ sessions: 2, booked: true });
    const staffLink = (bookingId: string) =>
      createPaymentLink({
        patientId: plan.patientId,
        bookingId,
        practitionerId: T.practitionerId,
        purpose: "REST",
        concept: "Sesión",
        idempotencyKey: randomUUID(),
      });
    // Control: sin pago del plan, el link del turno sale.
    expect(await staffLink(plan.bookingIds[0])).toMatchObject({ ok: true });
    // El link del plan anula los de sus turnos (§2.2) y desde ahí el staff no puede generar otro para un turno del plan.
    const l = await planLink(plan.programId);
    expect(await staffLink(plan.bookingIds[1])).toEqual({ ok: false, error: PAYMENT_LINK_COPY.planLinkLive });
    const before = await db.onlineCharge.count({ where: { tenantId: T.tenantId, bookingId: plan.bookingIds[1] } });
    expect(before).toBe(0);
    // Pagado (ya no vivo): el turno quedó cubierto y el bloqueo es el de siempre («ya está cobrado»), no el del plan.
    await payFake(l.preferenceId, "approved");
    expect(await staffLink(plan.bookingIds[1])).toEqual({ ok: false, error: PAYMENT_LINK_COPY.alreadyPaid });
  });

  // ── Reintegro del pago del plan (§5, P1, fila 14): el chequeo que usa la rama del plan de CXL ────────────────────

  it("[PP-PLANPAY-a14] reintegro: todo reversible → sin bloqueo; una sesión realizada (de cualquier profesional) → plan-consumed; con `requested` el crédito no se consume", async () => {
    const plan = await newPlan({ sessions: 2, booked: true });
    const l = await planLink(plan.programId);
    await payFake(l.preferenceId, "approved");
    const check = () => runWithRls(T.tenantId, (tx) => planRefundCheckInTx(tx, { tenantId: T.tenantId, chargeId: l.chargeId, now: new Date() }));
    expect(await check()).toEqual({ programId: plan.programId, blocker: null, assignedCents: 2 * CUOTA, creditCents: 0, bookings: 2 });
    // P5-d / fila 14: el 2.º turno lo atendió otro profesional y está realizado → no se reintegra entero.
    const other = await addPractitioner(db, T);
    await db.booking.update({ where: { id: plan.bookingIds[1] }, data: { practitionerId: other.practitionerId, status: "COMPLETED" } });
    expect(await check()).toMatchObject({ blocker: "plan-consumed" });
    // Un cobro que no es del plan: la rama no aplica.
    const loose = await bookingCharge(plan.bookingIds[0], { kind: "DEPOSIT", amountCents: 100_000 });
    expect(await runWithRls(T.tenantId, (tx) => planRefundCheckInTx(tx, { tenantId: T.tenantId, chargeId: loose, now: new Date() }))).toMatchObject({ programId: null, blocker: null });

    // §5.2.4: con el reintegro pedido (`requested`) la plata del pago no se consume al generar turnos.
    const pre = await newPlan({ sessions: 2, booked: false });
    const lp = await planLink(pre.programId);
    await payFake(lp.preferenceId, "approved");
    await db.$executeRaw`UPDATE "OnlineCharge" SET "rawPayload" = jsonb_set(COALESCE("rawPayload", '{}'::jsonb), '{refund}',
      jsonb_build_object('state', 'requested', 'key', ${`kinesoft-refund-${lp.chargeId}`}, 'requestedAt', now()::text)) WHERE id = ${lp.chargeId}`;
    const p = await previewGeneratePlanBookings({ programId: pre.programId });
    if (!p.ok) throw new Error(p.error);
    expect(await generatePlanBookings({ programId: pre.programId, rows: acceptDefaults(p.preview), stateToken: p.preview.stateToken })).toMatchObject({ ok: true });
    expect(await db.onlineChargeAllocation.count({ where: { programId: pre.programId } })).toBe(0);
    for (const b of await db.booking.findMany({ where: { programId: pre.programId } })) expect(b.paymentStatus).toBe("UNPAID");
    await assertPlanMoneyInvariants();
  });

  // Fixer de PP-W2 (M4, fail-closed): un pago del plan PAID con un reintegro PARCIAL en Mercado Pago
  // (`chargeFlagsOf(...).refundedCents > 0`, F4: llega como `approved` sin transición) no aporta crédito: ni el saldo del
  // plan (`planMoneyByProgramInTx`), ni el freno de `toggleBilling`, ni lo que consume `allocatePlanPayment`. Se trata
  // como un reintegro pedido: no se sabe cuánto de esa plata sigue siendo del plan.
  it("[PP-PLANPAY-a16] [PP-W2F10] pago del plan con reintegro parcial → sin crédito: saldo 0, se cobra a mano y no se consume", async () => {
    const plan = await newPlan({ sessions: 2, booked: false });
    const sessions = await db.session.findMany({ where: { programId: plan.programId }, orderBy: { index: "asc" } });
    const l = await planLink(plan.programId);
    await payFake(l.preferenceId, "approved");
    expect((await moneyOf(plan.programId)).creditCents).toBe(2 * CUOTA); // control positivo
    const c = await charge(l.chargeId);
    // Parcial de MP sobre ESTE pago (attempts[] con el id del pago y `refundedCents`).
    await db.$executeRaw`UPDATE "OnlineCharge" SET "rawPayload" = jsonb_set(COALESCE("rawPayload", '{}'::jsonb), '{attempts}',
      COALESCE("rawPayload"->'attempts', '[]'::jsonb) || jsonb_build_array(jsonb_build_object('id', ${c.mpPaymentId}::text, 'status', 'approved', 'refundedCents', 1000)))
      WHERE id = ${l.chargeId}`;
    expect(chargeFlagsOf((await charge(l.chargeId)).rawPayload, { mpPaymentId: c.mpPaymentId }).refundedCents).toBe(1000);
    const money = await moneyOf(plan.programId);
    expect(money.creditCents).toBe(0);
    expect(money.paidCents).toBe(2 * CUOTA);

    // toggleBilling: sin crédito, el turno del plan se cobra a mano (no «aplicalo antes de cobrar»).
    const direct = await db.booking.create({
      data: {
        tenantId: T.tenantId, patientId: plan.patientId, practitionerId: T.practitionerId, serviceId: T.serviceId,
        scheduledFor: new Date(Date.UTC(2031, 6, 7, 13)), durationMin: 45, idempotencyKey: randomUUID(), status: "CONFIRMED",
        copagoCents: CUOTA, pricedByPlan: true, programId: plan.programId, sessionId: sessions[0].id,
      },
    });
    expect(await setBookingCopagoPaid(direct.id, CASH, direct.updatedAt.toISOString())).toMatchObject({ ok: true });
    expect(await db.onlineChargeAllocation.count({ where: { programId: plan.programId } })).toBe(0);

    // Otro plan pagado por adelantado con el mismo parcial: generar los turnos no consume ese pago (molde de a14).
    const pre = await newPlan({ sessions: 2, booked: false });
    const lp = await planLink(pre.programId);
    await payFake(lp.preferenceId, "approved");
    const cp = await charge(lp.chargeId);
    await db.$executeRaw`UPDATE "OnlineCharge" SET "rawPayload" = jsonb_set(COALESCE("rawPayload", '{}'::jsonb), '{attempts}',
      COALESCE("rawPayload"->'attempts', '[]'::jsonb) || jsonb_build_array(jsonb_build_object('id', ${cp.mpPaymentId}::text, 'status', 'approved', 'refundedCents', 500)))
      WHERE id = ${lp.chargeId}`;
    const p = await previewGeneratePlanBookings({ programId: pre.programId });
    if (!p.ok) throw new Error(p.error);
    const g = await generatePlanBookings({ programId: pre.programId, rows: acceptDefaults(p.preview), stateToken: p.preview.stateToken });
    expect(g, JSON.stringify(g)).toMatchObject({ ok: true });
    expect(await db.onlineChargeAllocation.count({ where: { programId: pre.programId } })).toBe(0);
    for (const b of await db.booking.findMany({ where: { programId: pre.programId } })) expect(b.paymentStatus).toBe("UNPAID");
    await assertPlanMoneyInvariants();
  });

  // El predicado SQL de M4 (`planChargeCreditableSql`) dice lo mismo que `chargeFlagsOf` (la regla del server en JS).
  it("[PP-W2F11] planChargeCreditableSql = !requested && chargeFlagsOf(...).refundedCents === 0 (paridad)", async () => {
    const cases: Array<[unknown, string | null]> = [
      [null, "111"],
      [{}, "111"],
      [{ attempts: [{ id: 111, refundedCents: 0 }] }, "111"],
      [{ attempts: [{ id: 111, refundedCents: 2500 }] }, "111"],
      [{ attempts: [{ id: "111", refundedCents: 1 }] }, "111"],
      [{ attempts: [{ id: 222, refundedCents: 9000 }] }, "111"], // el duplicado (otro pago): no es parcial de éste
      [{ attempts: [{ id: 222, refundedCents: 9000 }] }, null], // sin id: todos los intentos (fail closed)
      [{ attempts: "x" }, "111"],
      [{ refund: { state: "requested", key: "k" } }, "111"],
      [{ refund: { state: "failed", key: "k" } }, "111"],
    ];
    for (const [raw, mp] of cases) {
      const [row] = await db.$queryRaw<{ ok: boolean }[]>`
        SELECT ${planChargeCreditableSql("c")} AS ok FROM (SELECT ${raw === null ? null : JSON.stringify(raw)}::jsonb AS "rawPayload", ${mp}::text AS "mpPaymentId") c`;
      const f = chargeFlagsOf(raw, { mpPaymentId: mp });
      expect(row.ok, JSON.stringify([raw, mp])).toBe(f.refundState !== "requested" && f.refundedCents === 0);
    }
  });

  // ── B8: las salidas de allocatePlanPayment contra el guard REAL de M28 ─────────────────────────────────────────

  it("[PP-PLANPAY-a12] B8: 24 escenarios sembrados, en los 3 roles: lo que propone allocatePlanPayment pasa el guard real fila por fila", async () => {
    const other = await addPractitioner(db, T);
    const patientId = await addPatient(db, T);
    let seed = 0x5eed;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const pick = <X,>(xs: readonly X[]) => xs[Math.floor(rnd() * xs.length)];

    let total = 0;
    for (const mode of ["owner", "kinesoft_app", "kinesoft_service"] as const) {
      for (let s = 0; s < 8; s++) {
        let inserted = 0;
        // Todo en una tx con ROLLBACK (las filas de plata no se borran nunca).
        await db
          .$transaction(
            async (tx) => {
              const programId = `pppa-tp-${uniqueSuffix()}`;
              await tx.$executeRaw`
                INSERT INTO "TreatmentProgram" (id, "tenantId", "patientId", title, "startDate", "practitionerId", "pricingMode", "pricePerSessionCents")
                VALUES (${programId}, ${T.tenantId}, ${patientId}, 'Plan B8', now(), ${T.practitionerId}, 'PER_SESSION'::"ProgramPricingMode", ${CUOTA})`;
              const n = 2 + Math.floor(rnd() * 5);
              for (let i = 0; i < n; i++) {
                const sid = `pppa-ss-${uniqueSuffix()}`;
                const when = new Date(Date.UTC(2032, 0, 1) + (s * 10 + i) * 86_400_000 + rnd() * 3_600_000);
                await tx.$executeRaw`INSERT INTO "Session" (id, "programId", "practitionerId", index, "scheduledFor", "priceCents")
                  VALUES (${sid}, ${programId}, ${T.practitionerId}, ${i + 1}, ${when}, ${CUOTA})`;
                const status = pick(["CONFIRMED", "CONFIRMED", "COMPLETED", "PENDING", "CANCELLED", "NO_SHOW"] as const);
                const payment = pick(["UNPAID", "UNPAID", "UNPAID", "FAILED", "PAID"] as const);
                const copago = pick([CUOTA, CUOTA, 300_000, 0, null] as const);
                const b = await tx.booking.create({
                  data: {
                    tenantId: T.tenantId, patientId, practitionerId: pick([T.practitionerId, other.practitionerId]), serviceId: T.serviceId,
                    scheduledFor: when, durationMin: 45, status, paymentStatus: payment, copagoCents: copago,
                    ...(payment === "PAID" ? { copagoPaymentMethod: "CASH" as const, copagoPaidAt: new Date(), copagoCollectedById: T.userId } : {}),
                    programId, sessionId: sid, idempotencyKey: randomUUID(),
                  },
                  select: { id: true },
                });
                // A veces una seña PAID del turno (señas + asignaciones ≤ cuota: el guard las suma).
                if (rnd() < 0.3 && copago && copago >= 200_000 && payment !== "PAID") {
                  const sid2 = `pppa-dep-${uniqueSuffix()}`;
                  await tx.$executeRaw`
                    INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId",
                      "bookingId", "amountCents", currency, concept, "publicToken", "createdByUserId", "expiresAt", "idempotencyKey", "createdAt", "updatedAt")
                    SELECT ${sid2}, ${T.tenantId}, 'LINK'::"OnlineChargeOrigin", 'DEPOSIT'::"OnlineChargeKind", 'ACTIVE'::"OnlineChargeStatus",
                      ${acc.accountId}, bk."practitionerId", ${patientId}, bk.id, 200000, 'ARS', 'Seña', ${randomBytes(16).toString("base64url")},
                      ${T.userId}, (now() AT TIME ZONE 'UTC') + interval '1 day', ${`link:${randomUUID()}`}, now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC'
                    FROM "Booking" bk WHERE bk.id = ${b.id} AND bk."practitionerId" = ${T.practitionerId}`;
                  await tx.$executeRaw`UPDATE "OnlineCharge" SET status = 'PAID'::"OnlineChargeStatus", "mpPaymentId" = ${String(Math.floor(rnd() * 1e9))},
                    "paidAmountCents" = "amountCents", "approvedAt" = now() AT TIME ZONE 'UTC', "settledAt" = now() AT TIME ZONE 'UTC',
                    "paymentMethodId" = 'account_money', "paymentTypeId" = 'account_money', installments = 1, "mpStatus" = 'approved',
                    "updatedAt" = now() AT TIME ZONE 'UTC' WHERE id = ${sid2}`;
                }
              }
              // 1-3 pagos del plan PAID con montos variados.
              const k = 1 + Math.floor(rnd() * 3);
              for (let j = 0; j < k; j++) {
                const cid = `pppa-pc-${uniqueSuffix()}`;
                const amount = pick([CUOTA, 2 * CUOTA, 750_000, 3 * CUOTA, 100_000]);
                await tx.$executeRaw`
                  INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId",
                    "programId", "amountCents", currency, concept, "publicToken", "createdByUserId", "expiresAt", "idempotencyKey", "createdAt", "updatedAt")
                  VALUES (${cid}, ${T.tenantId}, 'LINK'::"OnlineChargeOrigin", 'FREE'::"OnlineChargeKind", 'ACTIVE'::"OnlineChargeStatus",
                    ${acc.accountId}, ${T.practitionerId}, ${patientId}, ${programId}, ${amount}, 'ARS', 'Saldo del plan',
                    ${randomBytes(16).toString("base64url")}, ${T.userId}, (now() AT TIME ZONE 'UTC') + interval '1 day',
                    ${`plan:${programId}:${randomUUID()}`}, now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
                await tx.$executeRaw`UPDATE "OnlineCharge" SET status = 'PAID'::"OnlineChargeStatus", "mpPaymentId" = ${String(1e9 + j + s * 10)},
                  "paidAmountCents" = "amountCents", "approvedAt" = (now() AT TIME ZONE 'UTC') + make_interval(secs => ${j}),
                  "settledAt" = now() AT TIME ZONE 'UTC', "paymentMethodId" = 'account_money', "paymentTypeId" = 'account_money',
                  installments = 1, "mpStatus" = 'approved', "updatedAt" = now() AT TIME ZONE 'UTC' WHERE id = ${cid}`;
              }

              if (mode === "kinesoft_app") await asApp(tx, T.tenantId);
              if (mode === "kinesoft_service") await tx.$executeRawUnsafe(`SET LOCAL ROLE kinesoft_service`);
              // Dos pasadas: la primera escribe, la segunda (idempotente) no propone nada.
              for (let pass = 0; pass < 2; pass++) {
                const state = await loadPlanAllocationInTx(tx, { tenantId: T.tenantId, programId });
                const plan = allocatePlanPayment(state.input);
                if (pass === 1) {
                  expect({ ins: plan.inserts, rel: plan.releases, paid: plan.markPaid }).toEqual({ ins: [], rel: [], paid: [] });
                  break;
                }
                const r = await attempt(tx, () =>
                  writeAllocationPlanInTx(tx, { tenantId: T.tenantId, programId, patientId, byUserId: null, plan, refOf: state.refOf })
                );
                expect(r, `escenario ${mode}#${s}: ${r.message}`).toEqual({ code: "OK", message: "" });
                inserted += plan.inserts.length;
              }
              const drift = await tx.$queryRaw<{ id: string }[]>`
                SELECT b.id FROM "Booking" b WHERE b."programId" = ${programId}
                   AND b."onlineDepositCents" <> booking_online_deposit_total(b."tenantId", b.id)`;
              expect(drift).toEqual([]);
              throw new RollbackB8();
            },
            { timeout: 60_000 }
          )
          .catch((e: unknown) => {
            if (!(e instanceof RollbackB8)) throw e;
          });
        total += inserted;
      }
    }
    // Anti-false-green: los escenarios sí ejercitan el guard (no pasan en vacío).
    expect(total).toBeGreaterThan(10);
  });

  // ── Carrera: webhook del plan vs cobro a mano del mismo turno (10 rondas) ──────────────────────────────────────

  it("[PP-PLANPAY-a13] carrera webhook del plan vs cobro a mano, 10 rondas: nunca se cobra dos veces", async () => {
    for (let round = 0; round < 10; round++) {
      const plan = await newPlan({ sessions: 1, booked: true });
      const [id] = plan.bookingIds;
      const l = await planLink(plan.programId);
      const seen = await bookingRow(id);
      const [hook, hand] = await Promise.all([
        payFake(l.preferenceId, "approved"),
        setBookingCopagoPaid(id, CASH, seen.updatedAt.toISOString()),
      ]);
      expect(hook.webhookStatus).toBe(200);
      const b = await bookingRow(id);
      const live = await liveAllocs(plan.programId);
      if (hand.ok) {
        // Ganó el mostrador: el plan lo salteó y la plata quedó de crédito.
        expect(b).toMatchObject({ paymentStatus: "PAID", copagoPaymentMethod: "CASH" });
        expect(live).toEqual([]);
        expect(await moneyOf(plan.programId)).toMatchObject({ creditCents: CUOTA });
      } else {
        // Ganó el plan: el cobro a mano dio stale o «lo pagó el plan».
        expect(b).toMatchObject({ paymentStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO", copagoCollectedById: null });
        expect(live.map((a) => a.cents)).toEqual([CUOTA]);
      }
    }
    await assertPlanMoneyInvariants();
  });

  // ── H-CLAIM-5: el webhook que confirma un REQUIRED manda el mail al paciente ──────────────────────────────────────

  it("[PP-PLANPAY-a15] H-CLAIM-5: turnero REQUIRED → sin mail al paciente al reservar; el pago lo confirma y sale UNO con reclamo; el replay no repite", async () => {
    await db.insurer.update({ where: { id: T.particularInsurerId }, data: { copagoCents: CUOTA } });
    const svc = await db.service.create({
      data: { tenantId: T.tenantId, practitionerId: null, name: "Kinesiología", durationMin: 60, priceCents: CUOTA, maxConcurrent: 1 },
      select: { id: true },
    });
    await setPaymentPolicy(db, T.tenantId, { mode: "REQUIRED", chargeKind: "COPAGO" });
    const sent: SendEmailInput[] = [];
    __setEmailTransportForTests(async (i): Promise<SendEmailResult> => {
      sent.push(i);
      return { ok: true, transport: "resend", providerId: `re_${sent.length}` };
    });
    try {
      asAnonymous();
      let slot: string | null = null;
      for (let d = 3; d <= 25 && !slot; d++) {
        const date = toARDateKey(new Date(Date.now() + d * 86_400_000));
        const slots = await listPublicSlots({ tenantSlug: T.slug, practitionerId: T.practitionerId, serviceId: svc.id, date });
        slot = slots.find((x) => x.available)?.iso ?? null;
      }
      if (!slot) throw new Error("sin horarios libres");
      const email = `pppa-${uniqueSuffix()}@test.local`;
      const n = Math.floor(Math.random() * 1e8);
      const r = await submitPublicBooking({
        tenantSlug: T.slug,
        idempotencyKey: randomUUID(),
        practitionerId: T.practitionerId,
        serviceId: svc.id,
        scheduledFor: slot,
        patient: {
          firstName: "Ana",
          lastName: "Pérez",
          email,
          phone: `11${n.toString().padStart(8, "0")}`,
          documentId: `${30_000_000 + (n % 9_000_000)}`,
          dateOfBirth: "1990-05-10",
          title: "Lumbalgia",
        },
      });
      if (!r.ok) throw new Error(`submit: ${JSON.stringify(r)}`);
      expect(r.data.next).toBe("checkout");
      const patientMails = () => sent.filter((m) => m.kind === "booking_confirmed_patient" && m.entityId === r.data.bookingId);
      // PENDING: el alta no avisa (lo confirma el pago).
      expect(patientMails()).toEqual([]);
      const [c] = await db.onlineCharge.findMany({ where: { bookingId: r.data.bookingId } });
      expect(c.preferenceId).not.toBeNull();

      const paid = await payFake(c.preferenceId!, "approved");
      expect(paid.webhookStatus).toBe(200);
      expect((await bookingRow(r.data.bookingId)).status).toBe("CONFIRMED");
      const mails = patientMails();
      expect(mails).toHaveLength(1);
      expect(mails[0].to).toBe(email);
      // La ficha la creó el turnero (reclamable): el CTA lleva el token de reclamo, no el ingreso común.
      expect(mails[0].html).toContain("/portal/reclamar");
      // C-PP6: ni el DNI ni el diagnóstico.
      expect(mails[0].html).not.toContain("Lumbalgia");

      // El mismo evento reenviado es replay: no confirma de nuevo ni repite el mail.
      const again = await consumeConnectWebhook({ acct: acc.webhookRef, paymentId: paid.paymentId, source: "webhook" });
      expect(again.result).toBe("replay");
      expect(patientMails()).toHaveLength(1);
    } finally {
      __setEmailTransportForTests(null);
      asUser(T.userId);
    }
  });
});

class RollbackB8 extends Error {}
