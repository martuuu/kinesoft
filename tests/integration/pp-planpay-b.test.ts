/**
 * [PP-PLANPAY-b] Consumidores del pago del plan (C-PP-M5 del plan §33 §5.3; diseño `pp-design-planpay.md` §3 y §10, P5,
 * P7, H-MIG2-5, fila 79): Caja, Ingresos del Inicio, Reparto con «A transferir», cancelar el plan y el estado de cuenta.
 *
 * Símbolos REALES: `collectedLedgerInTx` y `loadCajaPage` (`lib/caja-internal.ts`), `getRevenue` (`lib/dashboard.ts`),
 * `changePlanStatus` (`lib/plans-lifecycle.ts`), `removeBookingFromPlan`, `loadPortalAccount` y el pago por la RUTA REAL
 * del webhook contra el MP FALSO (guard y triggers de M18/M26/M28 reales). Lo que se arma por SQL es solo el estado de
 * partida que no tiene action propia en este test (marcar «Atendido», reasignar un turno, una regla de reparto).
 *
 * Los tres roles: `test:integration` (kinesoft_app, RLS), `:owner` (BYPASSRLS, prod) y `:service` (el webhook va por
 * service). TZ=UTC.
 *
 *   [PP-PLANPAY-b1] Caja cuenta el pago del plan UNA vez (cuenta del responsable), sin regla; el Reparto atribuye cada
 *                   asignación realizada a quien ATENDIÓ (turno reasignado → profesional actual) y arma «A transferir».
 *   [PP-PLANPAY-b2] P5-e: la regla del que atendió sobre `online` (no la del responsable sobre el pago entero).
 *   [PP-PLANPAY-b3] P5-a/P5-b: cuenta del consultorio → fila «Consultorio», sin «A transferir»; Ingresos del
 *                   responsable (scope own) no lo cuenta (paridad por profesional) y el del consultorio sí (tenant).
 *   [PP-PLANPAY-b4] Paridad Caja = Ingresos con asignación PARCIAL + resto en efectivo (helper único «cobrado de antemano»).
 *   [PP-PLANPAY-b5] P7: cancelar el plan cancela los futuros (también los pagados), libera lo asignado al crédito y
 *                   cancela el que tiene plata propia («Plata a resolver», P7-a); pausar no libera nada.
 *   [PP-PLANPAY-b6] H-MIG2-5: turno muerto pagado entero → se reparte al completarse el reemplazo de su sesión.
 *   [PP-PLANPAY-b7] Fila 79: un turno con asignación parcial no se puede sacar del plan (la plata no se va con él).
 *   [PP-PLANPAY-b8] Estado de cuenta del portal (P3 + H-PPA-4): «Falta pagar» y «Pagado» con el crédito, una vez.
 *   [PP-W3F1]       (M1 del revisor de W3) P7 anula los links ACTIVE de los turnos que cancela (el REST de un turno con
 *                   seña PAID y el de un turno sin plata) con `booking_cancelled` y vence sus preferencias en MP.
 *   [PP-W3F7]       (M5) archivar al paciente con «cancelar planes»: el aviso nombra la plata a resolver y las preferencias
 *                   de los links anulados se vencen después del commit (como cancelar el plan).
 *   [PP-W3F8]       (M4, opción mínima) desmarcar el cobro a mano de un turno CANCELLED con una asignación parcial viva
 *                   la libera en la misma tx (`released`): vuelve al crédito del plan y el saldo cuenta el pago UNA vez.
 *   [PP-INT-W3-1]   (H-PPB-4, hallazgo 124) Facturación del paciente: una asignación vista al cobrar y revertida
 *                   DESPUÉS del cobro a mano sigue restando (percibido = lo cobrado a mano), igual que Caja.
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }),
  rateLimitedMessage: () => "Demasiados intentos.",
}));

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { POST } from "@/app/api/webhooks/mercadopago/route";
import { createPlan, previewPlan } from "@/lib/plans";
import { balanceOf, loadPlansInTx } from "@/lib/plans-read-internal";
import { repricePlan } from "@/lib/plans-edit";
import { removeBookingFromPlan } from "@/lib/plans-adopt";
import { changePlanStatus } from "@/lib/plans-lifecycle";
import { PLAN_CANCEL_MONEY_COPY } from "@/lib/plans-lifecycle-internal";
import type { PlanCreateInput, PlanPreview, PlanRowResolution } from "@/lib/plans-types";
import { setBookingCopagoPaid } from "@/lib/bookings";
import { getPatientBookingsAll, setPatientArchived } from "@/lib/patients";
import { billingSummary } from "@/components/planes/plan-booking-groups";
import { createPlanPaymentLink } from "@/lib/plan-payments";
import { planMoneyByProgramInTx } from "@/lib/plan-payments-internal";
import { collectedLedgerInTx, loadCajaPage, type CollectedLedger } from "@/lib/caja-internal";
import { settleRevenueShares } from "@/lib/caja-logic";
import { CAJA_CLINIC_ROW_ID } from "@/lib/caja-types";
import { getRevenue } from "@/lib/dashboard";
import { shareOfCents } from "@/lib/revenue-share-logic";
import { loadPortalAccount } from "@/lib/portal-account-internal";
import { runWithRls } from "@/lib/rls";
import { getActor } from "@/lib/session";
import { memberCapabilitiesForActor } from "@/lib/authz";
import { toARDateKey } from "@/lib/datetime-ar";
import { addPlanBooking } from "@/tests/helpers/plan-factory";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import {
  connectFakeAccount,
  fakeMpGetPreference,
  installFakeMp,
  payFake,
  resetFakeMp,
  setPaymentPolicy,
  type InstalledFakeMp,
} from "@/tests/helpers/mp-connect-fake";
import { createPaymentLink } from "@/lib/payment-links";
import {
  addPatient,
  addPractitioner,
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const CUOTA = 500_000;
const CASH = { paid: true as const, method: "CASH" as const };
const LUN_10 = { v: 1 as const, frequency: "weekly" as const, slots: [{ dow: 1 as const, startMin: 600 }] };
/** Rango que cubre el pago (hoy) y los turnos (2030+): Caja y Reparto del período entero. */
const WIDE = { start: new Date("2026-01-01T03:00:00Z"), end: new Date("2040-01-01T03:00:00Z") };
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

describe.skipIf(!RUN)("[PP-PLANPAY-b] Caja, Ingresos, Reparto, P7 y estado de cuenta con el pago del plan", { timeout: 180_000 }, () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let fake: InstalledFakeMp | null = null;

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db).catch(() => 0);
  }, 300_000);
  afterAll(async () => {
    await db?.$disconnect();
  });
  beforeEach(async () => {
    resetFakeMp();
    T = await createEphemeralTenant(db, { vertical: "KINESIOLOGY", plan: "PRO" });
    fake = installFakeMp({ webhook: POST, reset: false });
    asUser(T.userId);
  });
  afterEach(async () => {
    fake?.uninstall();
    fake = null;
    asAnonymous();
    await T?.cleanup();
  });

  // ── fixtures ────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Plan PER_SESSION de $ 5.000 por la action real, con turnos para todas las sesiones (2030+, futuros). */
  async function newPlan(o: { sessions: number; practitionerId?: string }) {
    const patientId = await addPatient(db, T);
    weekSeq += o.sessions + 1;
    const start = new Date(Date.UTC(2031, 0, 6) + weekSeq * 7 * 86_400_000);
    const input: PlanCreateInput = {
      idempotencyKey: randomUUID(),
      patientId,
      discipline: "KINESIOLOGY",
      practitionerId: o.practitionerId ?? T.practitionerId,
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
    const r = await createPlan({ ...input, stateToken: p.preview.stateToken, rows: acceptDefaults(p.preview) });
    if (!r.ok) throw new Error(`createPlan: ${JSON.stringify(r)}`);
    const bookings = await db.booking.findMany({ where: { programId: r.programId }, orderBy: { scheduledFor: "asc" } });
    expect(bookings).toHaveLength(o.sessions);
    return { programId: r.programId, patientId, bookingIds: bookings.map((b) => b.id) };
  }

  /** «Link de pago del plan» del staff + pago aprobado por el webhook real. */
  async function payPlan(programId: string) {
    const r = await createPlanPaymentLink({ programId, idempotencyKey: randomUUID() });
    if (!r.ok) throw new Error(`createPlanPaymentLink: ${r.error}`);
    const c = await db.onlineCharge.findUniqueOrThrow({ where: { id: r.data.chargeId } });
    const paid = await payFake(c.preferenceId!, "approved");
    expect(paid.webhookStatus).toBe(200);
    return db.onlineCharge.findUniqueOrThrow({ where: { id: r.data.chargeId } });
  }

  /** «Atendido» (estado de partida; el realtime y la sesión no son lo que se prueba acá). */
  const complete = (ids: string[]) => db.booking.updateMany({ where: { id: { in: ids } }, data: { status: "COMPLETED" } });
  const bookingRow = (id: string) => db.booking.findUniqueOrThrow({ where: { id } });
  /**
   * CF6b (C-PSM7, PSM-PAYR-H3): corre `fn` con el turno de plan suelto un instante (sin plan, sesión ni precio del plan;
   * `Booking_plan_link_check` / `Booking_priced_by_plan_check` piden los tres juntos) y lo vuelve a atar al plan. Sirve
   * para fabricar un link DEPOSIT del equipo «de antes de M38» sobre un turno de plan: hoy la action lo rechaza, y los
   * links existentes no se migran. Lo demás del turno (estado, plata) no se toca.
   */
  async function asLegacyLooseBooking<T>(bookingId: string, fn: () => Promise<T>): Promise<T> {
    const b = await bookingRow(bookingId);
    await db.$executeRaw`UPDATE "Booking" SET "programId" = NULL, "sessionId" = NULL, "pricedByPlan" = false WHERE "id" = ${bookingId}`;
    try {
      return await fn();
    } finally {
      await db.$executeRaw`UPDATE "Booking" SET "programId" = ${b.programId}, "sessionId" = ${b.sessionId}, "pricedByPlan" = ${b.pricedByPlan}
                             WHERE "id" = ${bookingId}`;
    }
  }
  const ledger = (range: { start: Date; end: Date } = WIDE, practitionerId: string | null = null): Promise<CollectedLedger> =>
    runWithRls(T.tenantId, (tx) => collectedLedgerInTx(tx, T.tenantId, range, { includeInsurer: true, practitionerId }));
  const creditOf = async (programId: string) =>
    (await planMoneyByProgramInTx(db, T.tenantId, [programId])).get(programId)?.creditCents ?? 0;
  const sumCash = (l: CollectedLedger, source: "manual" | "online", pid?: string) =>
    l.groups.filter((g) => g.source === source && (pid == null || g.practitionerId === pid)).reduce((a, g) => a + g.amountCents, 0);
  const realizedOf = (l: CollectedLedger) =>
    l.plan.realized.map((g) => [g.practitionerId, g.accountRowId, g.amountCents]).sort((a, b) => String(a).localeCompare(String(b)));

  async function pageAs(userId: string, sp: Record<string, string>) {
    asUser(userId);
    const actor = await getActor();
    return loadCajaPage(actor, await memberCapabilitiesForActor(actor), sp);
  }

  // ── Caja y Reparto ──────────────────────────────────────────────────────────────────────────────────────────────

  it("[PP-PLANPAY-b1] Caja una vez en la cuenta del responsable; Reparto a quien atendió (reasignado → actual) con «A transferir»", async () => {
    await connectFakeAccount(db, T, {});
    const B = await addPractitioner(db, T);
    const plan = await newPlan({ sessions: 3 });
    // Reasignado ANTES de atenderse: el reparto va al profesional actual (ADR-033).
    await db.booking.update({ where: { id: plan.bookingIds[1] }, data: { practitionerId: B.practitionerId } });
    const charge = await payPlan(plan.programId);
    expect(charge).toMatchObject({ status: "PAID", amountCents: 3 * CUOTA, practitionerId: T.practitionerId });

    // Antes de atender nada: la caja tiene el cobro una vez y todo está «por realizar».
    let l = await ledger();
    expect(l.groups.filter((g) => g.source === "online")).toEqual([
      expect.objectContaining({ practitionerId: T.practitionerId, amountCents: 3 * CUOTA, count: 1, planPayment: true, ruleId: null }),
    ]);
    expect(l.plan.realized).toEqual([]);
    expect(l.plan.pending).toEqual([expect.objectContaining({ accountRowId: T.practitionerId, startCents: 0, endCents: 3 * CUOTA })]);

    await complete([plan.bookingIds[0], plan.bookingIds[1]]);
    l = await ledger();
    // Las asignaciones NO son plata nueva: la caja no cambió.
    expect(sumCash(l, "online")).toBe(3 * CUOTA);
    expect(sumCash(l, "manual")).toBe(0);
    expect(realizedOf(l)).toEqual(
      [
        [B.practitionerId, T.practitionerId, CUOTA],
        [T.practitionerId, T.practitionerId, CUOTA],
      ].sort((a, b) => String(a).localeCompare(String(b)))
    );
    expect(l.plan.pending).toEqual([expect.objectContaining({ accountRowId: T.practitionerId, endCents: CUOTA })]);

    const s = settleRevenueShares(l.groups, [], l.plan);
    const a = s.rows.find((r) => r.practitionerId === T.practitionerId)!;
    const b = s.rows.find((r) => r.practitionerId === B.practitionerId)!;
    expect(a).toMatchObject({ gross: 3 * CUOTA, given: CUOTA, planCollectedCents: 3 * CUOTA, planRealizedCents: CUOTA, planPendingCents: CUOTA });
    expect(a.givenTo).toEqual([expect.objectContaining({ practitionerId: B.practitionerId, cents: CUOTA, plan: { cents: CUOTA, account: "practitioner" } })]);
    expect(b).toMatchObject({ gross: 0, received: CUOTA, net: CUOTA, planRealizedCents: CUOTA });
    // Identidad del período (ZA): caja del plan = realizado + Δ «por realizar»; Σ neto = Σ bruto.
    expect(s.totals.planCollectedCents).toBe((s.totals.planRealizedCents ?? 0) + (s.totals.planPendingCents ?? 0) - (s.totals.planPendingStartCents ?? 0));
    expect(s.totals.net).toBe(s.totals.gross);

    // Por la página: el mes del pago (hoy) tiene la caja; el mes del turno de B, la transferencia.
    const today = await pageAs(T.userId, { vista: "mes" });
    expect(today!.settlement.rows.find((r) => r.practitionerId === T.practitionerId)).toMatchObject({
      bySource: { online: 3 * CUOTA },
      planCollectedCents: 3 * CUOTA,
      planPendingCents: 3 * CUOTA,
    });
    const bMonth = toARDateKey((await bookingRow(plan.bookingIds[1])).scheduledFor).slice(0, 7);
    const later = await pageAs(T.userId, { vista: "mes", mes: bMonth });
    const bRow = later!.settlement.rows.find((r) => r.practitionerId === B.practitionerId)!;
    expect(bRow.receivedFrom).toEqual([expect.objectContaining({ practitionerId: T.practitionerId, plan: { cents: CUOTA, account: "practitioner" } })]);
    // B (scope own) ve lo suyo y nunca el bruto de A.
    const own = await pageAs(B.userId, { vista: "mes", mes: bMonth });
    expect(own!.settlement.rows.map((r) => r.practitionerId)).toEqual([B.practitionerId]);
    expect(own!.settlement.rows[0]).toMatchObject({ gross: 0, received: CUOTA });
  });

  it("[PP-PLANPAY-b2] P5-e: el pago del plan no se reparte por `online`; cada sesión, con la regla de quien la atendió", async () => {
    await connectFakeAccount(db, T, {});
    const B = await addPractitioner(db, T);
    // A destina 10 % de lo online a B desde 2020.
    await db.practitionerRevenueShare.create({
      data: {
        tenantId: T.tenantId,
        giverPractitionerId: T.practitionerId,
        receiverPractitionerId: B.practitionerId,
        shareBps: 1000,
        appliesManual: false,
        appliesOnline: true,
        appliesInsurer: false,
        effectiveFrom: new Date("2020-01-01T03:00:00Z"),
        createdById: T.userId,
      },
    });
    const plan = await newPlan({ sessions: 2 });
    await db.booking.update({ where: { id: plan.bookingIds[1] }, data: { practitionerId: B.practitionerId } });
    await payPlan(plan.programId);
    await complete(plan.bookingIds);
    const l = await ledger();
    // El cobro del plan no trae regla (si no, A destinaría el 10 % de las DOS sesiones, también la que atendió B).
    expect(l.groups.find((g) => g.planPayment)).toMatchObject({ ruleId: null, shareBps: null });
    const s = settleRevenueShares(l.groups, [], l.plan);
    const a = s.rows.find((r) => r.practitionerId === T.practitionerId)!;
    expect(a.givenTo).toEqual([
      expect.objectContaining({
        practitionerId: B.practitionerId,
        // 10 % de SU sesión + la sesión de B que cobró su cuenta.
        cents: shareOfCents(CUOTA, 1000) + CUOTA,
        bySource: { manual: 0, online: shareOfCents(CUOTA, 1000), insurer: 0 },
        plan: { cents: CUOTA, account: "practitioner" },
      }),
    ]);
    expect(s.totals.net).toBe(s.totals.gross);
  });

  it("[PP-PLANPAY-b3] cuenta del consultorio: fila «Consultorio», sin «A transferir»; Ingresos por profesional = Caja por fila", async () => {
    await connectFakeAccount(db, T, { kind: "CLINIC", seller: 2 });
    await setPaymentPolicy(db, T.tenantId, { useClinicAccount: true });
    const B = await addPractitioner(db, T);
    // B atiende el servicio del plan (si no, `previewPlan` lo rechaza).
    await db.practitionerService.create({ data: { tenantId: T.tenantId, practitionerId: B.practitionerId, serviceId: T.serviceId, enabled: true } });
    // Responsable B, sin cuenta propia: cobra la del consultorio.
    const plan = await newPlan({ sessions: 2, practitionerId: B.practitionerId });
    const charge = await payPlan(plan.programId);
    expect(charge.practitionerId).toBe(B.practitionerId);
    await complete([plan.bookingIds[0]]);

    const l = await ledger();
    expect(l.groups.filter((g) => g.source === "online")).toEqual([
      expect.objectContaining({ practitionerId: CAJA_CLINIC_ROW_ID, practitionerName: "Consultorio", amountCents: 2 * CUOTA, planPayment: true }),
    ]);
    expect(realizedOf(l)).toEqual([[B.practitionerId, CAJA_CLINIC_ROW_ID, CUOTA]]);
    const s = settleRevenueShares(l.groups, [], l.plan);
    const k = s.rows.find((r) => r.practitionerId === CAJA_CLINIC_ROW_ID)!;
    expect(k).toMatchObject({ gross: 2 * CUOTA, given: CUOTA, planPendingCents: CUOTA });
    expect(k.givenTo).toEqual([expect.objectContaining({ practitionerId: B.practitionerId, plan: { cents: CUOTA, account: "clinic" } })]);
    expect(s.rows.find((r) => r.practitionerId === B.practitionerId)).toMatchObject({ gross: 0, received: CUOTA });

    // Ingresos del mes: el consultorio lo cuenta; el responsable (scope own), no (la plata no entró a SU cuenta).
    const month = await runWithRls(T.tenantId, (tx) =>
      collectedLedgerInTx(tx, T.tenantId, { start: new Date(Date.now() - 40 * 86_400_000), end: new Date(Date.now() + 86_400_000) }, { includeInsurer: true })
    );
    asUser(T.userId);
    const all = await getRevenue("month");
    if (!all.ok) throw new Error(all.error);
    expect(all.data.mpCents).toBe(2 * CUOTA);
    asUser(B.userId);
    const mine = await getRevenue("month");
    if (!mine.ok) throw new Error(mine.error);
    expect([mine.data.mpCents, mine.data.manualCents]).toEqual([sumCash(month, "online", B.practitionerId), sumCash(month, "manual", B.practitionerId)]);
    expect(mine.data.mpCents).toBe(0);
  });

  it("[PP-PLANPAY-b4] paridad Caja = Ingresos: asignación PARCIAL + resto en efectivo → manual = cuota − asignado, una vez", async () => {
    await connectFakeAccount(db, T, {});
    const plan = await newPlan({ sessions: 2 });
    // Link de $ 10.000 y después la cuota sube a $ 7.500: el pago cubre el turno 1 entero y el 2 en parte ($ 2.500).
    const r = await createPlanPaymentLink({ programId: plan.programId, idempotencyKey: randomUUID() });
    if (!r.ok) throw new Error(r.error);
    const prog = await db.treatmentProgram.findUniqueOrThrow({ where: { id: plan.programId } });
    expect(
      await repricePlan({ programId: plan.programId, expectedUpdatedAt: prog.updatedAt.toISOString(), pricing: { mode: "PER_SESSION", pricePerSessionCents: 750_000 } })
    ).toMatchObject({ ok: true });
    const c = await db.onlineCharge.findUniqueOrThrow({ where: { id: r.data.chargeId } });
    await payFake(c.preferenceId!, "approved");
    const b2 = await bookingRow(plan.bookingIds[1]);
    expect(b2).toMatchObject({ paymentStatus: "UNPAID", copagoCents: 750_000, onlineDepositCents: 250_000 });
    // Resto en efectivo en el mostrador.
    expect(await setBookingCopagoPaid(b2.id, CASH, b2.updatedAt.toISOString())).toMatchObject({ ok: true });

    const month = { start: new Date(Date.now() - 40 * 86_400_000), end: new Date(Date.now() + 86_400_000) };
    const l = await ledger(month);
    expect(sumCash(l, "online")).toBe(2 * CUOTA); // el pago del plan, una vez
    expect(sumCash(l, "manual")).toBe(500_000); //  $ 7.500 − $ 2.500 ya cobrados por el plan
    asUser(T.userId);
    const rev = await getRevenue("month");
    if (!rev.ok) throw new Error(rev.error);
    expect({ online: sumCash(l, "online"), manual: sumCash(l, "manual") }).toEqual({ online: rev.data.mpCents, manual: rev.data.manualCents });
  });

  it("[PP-INT-W3-1] H-PPB-4: asignación revertida después del cobro a mano → Facturación sigue diciendo lo cobrado (= Caja)", async () => {
    await connectFakeAccount(db, T, {});
    const plan = await newPlan({ sessions: 2 });
    // Mismo arranque que b4: el pago del plan cubre el turno 2 en parte ($ 2.500 de $ 7.500) y el resto va en efectivo.
    const r = await createPlanPaymentLink({ programId: plan.programId, idempotencyKey: randomUUID() });
    if (!r.ok) throw new Error(r.error);
    const prog = await db.treatmentProgram.findUniqueOrThrow({ where: { id: plan.programId } });
    expect(
      await repricePlan({ programId: plan.programId, expectedUpdatedAt: prog.updatedAt.toISOString(), pricing: { mode: "PER_SESSION", pricePerSessionCents: 750_000 } })
    ).toMatchObject({ ok: true });
    const c = await db.onlineCharge.findUniqueOrThrow({ where: { id: r.data.chargeId } });
    await payFake(c.preferenceId!, "approved");
    const b2 = await bookingRow(plan.bookingIds[1]);
    expect(b2).toMatchObject({ onlineDepositCents: 250_000 });
    expect(await setBookingCopagoPaid(b2.id, CASH, b2.updatedAt.toISOString())).toMatchObject({ ok: true });

    const facturacion = async () => {
      asUser(T.userId);
      const rows = await getPatientBookingsAll(plan.patientId);
      const row = rows.rows.find((x) => x.id === b2.id)!;
      return { refundedAfter: row.refundedDepositAfterCollectCents, paid: billingSummary([row], { grouped: false }).copagoPaidCents };
    };
    // Control: con la asignación viva, percibido = $ 7.500 (2.500 del plan + 5.000 a mano) y nada «después».
    expect(await facturacion()).toEqual({ refundedAfter: 0, paid: 750_000 });

    // El pago del plan se reintegra DESPUÉS del cobro a mano (estado de partida por SQL: el reintegro de MP no es lo que
    // se prueba). El trigger de M28 saca la asignación de `onlineDepositCents`.
    await db.$executeRaw`UPDATE "OnlineChargeAllocation" SET "reversedAt" = (now() AT TIME ZONE 'UTC') + interval '1 second',
      "reverseReason" = 'refunded' WHERE "tenantId" = ${T.tenantId} AND "bookingId" = ${b2.id} AND "reversedAt" IS NULL`;
    expect((await bookingRow(b2.id)).onlineDepositCents).toBe(0);
    // Sin H-PPB-4 el percibido volvía a $ 7.500 (el copago entero); la recepción cobró $ 5.000.
    expect(await facturacion()).toEqual({ refundedAfter: 250_000, paid: 500_000 });
    // Caja dice lo mismo (helper único «cobrado de antemano»).
    const month = { start: new Date(Date.now() - 40 * 86_400_000), end: new Date(Date.now() + 86_400_000) };
    expect(sumCash(await ledger(month), "manual")).toBe(500_000);
  });

  // ── P7 ──────────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[PP-PLANPAY-b5] P7: cancelar libera lo asignado de los futuros al crédito y cancela también el que tiene plata propia; pausar no libera", async () => {
    await connectFakeAccount(db, T, {});
    const plan = await newPlan({ sessions: 5 });
    // El 5.º cobrado a mano por adelantado (plata PROPIA, P7-a); el link cubre los otros 4.
    const b5 = await bookingRow(plan.bookingIds[4]);
    expect(await setBookingCopagoPaid(b5.id, CASH, b5.updatedAt.toISOString())).toMatchObject({ ok: true });
    await payPlan(plan.programId);
    await complete([plan.bookingIds[0], plan.bookingIds[1]]);
    expect(await creditOf(plan.programId)).toBe(0);

    const prog = await db.treatmentProgram.findUniqueOrThrow({ where: { id: plan.programId } });
    const r = await changePlanStatus({ programId: plan.programId, expectedUpdatedAt: prog.updatedAt.toISOString(), to: "CANCELLED" });
    expect(r).toMatchObject({ ok: true, data: { status: "CANCELLED", bookings: { cancelled: 3, kept: 0, withPayment: 0 } } });
    if (r.ok) {
      expect(r.notice).toContain(PLAN_CANCEL_MONEY_COPY.releasedToCredit(2 * CUOTA));
      expect(r.notice).toContain(PLAN_CANCEL_MONEY_COPY.moneyToResolve(1));
    }
    const rows = await db.booking.findMany({ where: { id: { in: plan.bookingIds } } });
    const by = new Map(rows.map((b) => [b.id, b]));
    const ids = plan.bookingIds;
    expect([0, 1].map((i) => by.get(ids[i])!)).toEqual([
      expect.objectContaining({ status: "COMPLETED", paymentStatus: "PAID", onlineDepositCents: CUOTA }),
      expect.objectContaining({ status: "COMPLETED", paymentStatus: "PAID", onlineDepositCents: CUOTA }),
    ]);
    // Los futuros cubiertos por el plan: cancelados, impagos, sin asignación viva.
    for (const i of [2, 3]) expect(by.get(ids[i])).toMatchObject({ status: "CANCELLED", paymentStatus: "UNPAID", onlineDepositCents: 0 });
    // P7-a: el cobrado a mano también se cancela y su plata queda en el turno («Plata a resolver»).
    expect(by.get(ids[4])).toMatchObject({ status: "CANCELLED", paymentStatus: "PAID", copagoPaymentMethod: "CASH" });
    const allocs = await db.onlineChargeAllocation.findMany({ where: { programId: plan.programId }, orderBy: { bookingId: "asc" } });
    expect(allocs.filter((a) => a.reversedAt == null).map((a) => a.bookingId).sort()).toEqual([ids[0], ids[1]].sort());
    expect(allocs.filter((a) => a.reversedAt != null).every((a) => a.reverseReason === "released")).toBe(true);
    expect(await creditOf(plan.programId)).toBe(2 * CUOTA);
    const audit = await db.auditEvent.findFirst({ where: { tenantId: T.tenantId, action: "program.status", entityId: plan.programId } });
    expect(audit?.payload).toMatchObject({ planReleased: 2, planReleasedCents: 2 * CUOTA, planCreditAfterCents: 2 * CUOTA, moneyToResolve: 1 });

    // Pausar no es cancelar: no libera nada ni toca los pagados.
    const other = await newPlan({ sessions: 2 });
    await payPlan(other.programId);
    const op = await db.treatmentProgram.findUniqueOrThrow({ where: { id: other.programId } });
    expect(await changePlanStatus({ programId: other.programId, expectedUpdatedAt: op.updatedAt.toISOString(), to: "PAUSED" })).toMatchObject({ ok: true });
    expect(await db.onlineChargeAllocation.count({ where: { programId: other.programId, reversedAt: null } })).toBe(2);
    for (const id of other.bookingIds) expect(await bookingRow(id)).toMatchObject({ status: "CONFIRMED", paymentStatus: "PAID" });
  });

  it("[PP-W3F1] M1: cancelar el plan anula el link REST vivo del turno con seña PAID y el del turno sin plata, y vence sus preferencias", async () => {
    await connectFakeAccount(db, T, {});
    const plan = await newPlan({ sessions: 2 });
    const [b1, b2] = plan.bookingIds;
    const link = async (bookingId: string, purpose: "DEPOSIT" | "REST", amountCents?: number) => {
      // CF6b (C-PSM7, PSM-PAYR-H3): la action ya no crea una seña por turno en un turno de plan; el test quiere un link
      // DEPOSIT vivo «de antes» (lo existente no se migra), así que se crea con el turno suelto un instante.
      const create = () => createPaymentLink({
        patientId: plan.patientId,
        bookingId,
        practitionerId: T.practitionerId,
        purpose,
        ...(amountCents ? { amountCents } : {}),
        concept: "Sesión",
        idempotencyKey: randomUUID(),
      });
      const r = purpose === "DEPOSIT" ? await asLegacyLooseBooking(bookingId, create) : await create();
      if (!r.ok) throw new Error(`createPaymentLink ${purpose}: ${r.error}`);
      return db.onlineCharge.findUniqueOrThrow({ where: { id: r.data.chargeId } });
    };
    // Turno 2: seña PAID (link DEPOSIT del staff pagado por el webhook real) + link REST vivo por lo que falta.
    const dep = await link(b2, "DEPOSIT", 100_000);
    expect((await payFake(dep.preferenceId!, "approved")).webhookStatus).toBe(200);
    expect(await bookingRow(b2)).toMatchObject({ onlineDepositCents: 100_000, status: "CONFIRMED" });
    const rest2 = await link(b2, "REST");
    // Turno 1: sin plata, con un link REST vivo.
    const rest1 = await link(b1, "REST");
    for (const c of [rest1, rest2]) expect(fakeMpGetPreference(c.preferenceId!)?.expired).toBe(false);

    const prog = await db.treatmentProgram.findUniqueOrThrow({ where: { id: plan.programId } });
    const r = await changePlanStatus({ programId: plan.programId, expectedUpdatedAt: prog.updatedAt.toISOString(), to: "CANCELLED" });
    expect(r).toMatchObject({ ok: true, data: { status: "CANCELLED", bookings: { cancelled: 2 } } });
    for (const id of [b1, b2]) expect(await bookingRow(id)).toMatchObject({ status: "CANCELLED" });

    // Los dos links: anulados con el motivo y la forma de la agenda, y su preferencia vencida en MP (después del commit).
    for (const c of [rest1, rest2]) {
      expect(await db.onlineCharge.findUniqueOrThrow({ where: { id: c.id } })).toMatchObject({
        status: "CANCELLED",
        cancelReason: "booking_cancelled",
        cancelledByUserId: T.userId,
      });
      expect(fakeMpGetPreference(c.preferenceId!)?.expired).toBe(true);
    }
    // La seña PAID no se toca: queda «Plata a resolver» en el turno cancelado (P7-a).
    expect(await db.onlineCharge.findUniqueOrThrow({ where: { id: dep.id } })).toMatchObject({ status: "PAID" });
    expect(await bookingRow(b2)).toMatchObject({ onlineDepositCents: 100_000 });
  });

  it("[PP-W3F7] M5: archivar al paciente con «cancelar planes» avisa la plata a resolver y vence los links anulados", async () => {
    await connectFakeAccount(db, T, {});
    const plan = await newPlan({ sessions: 2 });
    const [b1, b2] = plan.bookingIds;
    const link = async (bookingId: string, purpose: "DEPOSIT" | "REST", amountCents?: number) => {
      // CF6b (C-PSM7, PSM-PAYR-H3): la action ya no crea una seña por turno en un turno de plan; el test quiere un link
      // DEPOSIT vivo «de antes» (lo existente no se migra), así que se crea con el turno suelto un instante.
      const create = () => createPaymentLink({
        patientId: plan.patientId,
        bookingId,
        practitionerId: T.practitionerId,
        purpose,
        ...(amountCents ? { amountCents } : {}),
        concept: "Sesión",
        idempotencyKey: randomUUID(),
      });
      const r = purpose === "DEPOSIT" ? await asLegacyLooseBooking(bookingId, create) : await create();
      if (!r.ok) throw new Error(`createPaymentLink ${purpose}: ${r.error}`);
      return db.onlineCharge.findUniqueOrThrow({ where: { id: r.data.chargeId } });
    };
    const dep = await link(b2, "DEPOSIT", 100_000);
    await payFake(dep.preferenceId!, "approved");
    const rest1 = await link(b1, "REST");

    const r = await setPatientArchived({ id: plan.patientId, archived: true, plansAction: "cancel" });
    expect(r).toMatchObject({ ok: true });
    expect((r as { notice?: string }).notice).toContain(PLAN_CANCEL_MONEY_COPY.moneyToResolve(1));
    for (const id of [b1, b2]) expect(await bookingRow(id)).toMatchObject({ status: "CANCELLED" });
    expect(await db.onlineCharge.findUniqueOrThrow({ where: { id: rest1.id } })).toMatchObject({ status: "CANCELLED", cancelReason: "booking_cancelled" });
    // Sin M5 la preferencia quedaba abierta en MP (el link anulado se podía pagar hasta vencer).
    expect(fakeMpGetPreference(rest1.preferenceId!)?.expired).toBe(true);
  });

  it("[PP-W3F8] M4: desmarcar el cobro de un turno cancelado libera la asignación parcial al crédito, sin contar nada dos veces", async () => {
    await connectFakeAccount(db, T, {});
    const plan = await newPlan({ sessions: 2 });
    const [b1, b2] = plan.bookingIds;
    // Arranque de b4: el pago del plan ($ 10.000) cubre el turno 1 entero ($ 7.500) y el 2 en parte ($ 2.500); el resto del
    // turno 2 se cobra en efectivo.
    const r = await createPlanPaymentLink({ programId: plan.programId, idempotencyKey: randomUUID() });
    if (!r.ok) throw new Error(r.error);
    const prog = await db.treatmentProgram.findUniqueOrThrow({ where: { id: plan.programId } });
    expect(
      await repricePlan({ programId: plan.programId, expectedUpdatedAt: prog.updatedAt.toISOString(), pricing: { mode: "PER_SESSION", pricePerSessionCents: 750_000 } })
    ).toMatchObject({ ok: true });
    const c = await db.onlineCharge.findUniqueOrThrow({ where: { id: r.data.chargeId } });
    await payFake(c.preferenceId!, "approved");
    const cash = await bookingRow(b2);
    expect(await setBookingCopagoPaid(b2, CASH, cash.updatedAt.toISOString())).toMatchObject({ ok: true });
    await complete([b1]);

    // Cancelar el plan: el turno 2 tiene plata propia (efectivo) → P7 no libera su asignación (fila 36: contaría dos
    // veces) y lo cancela igual (P7-a).
    const p2 = await db.treatmentProgram.findUniqueOrThrow({ where: { id: plan.programId } });
    expect(await changePlanStatus({ programId: plan.programId, expectedUpdatedAt: p2.updatedAt.toISOString(), to: "CANCELLED" })).toMatchObject({ ok: true });
    const dead = await bookingRow(b2);
    expect(dead).toMatchObject({ status: "CANCELLED", paymentStatus: "PAID", onlineDepositCents: 250_000 });
    expect(await db.onlineChargeAllocation.count({ where: { bookingId: b2, reversedAt: null } })).toBe(1);
    const creditBefore = await creditOf(plan.programId);

    // La recepción devuelve el efectivo y desmarca el cobro: la asignación del plan se libera en la MISMA tx.
    expect(await setBookingCopagoPaid(b2, { paid: false }, dead.updatedAt.toISOString())).toMatchObject({ ok: true });
    const allocs = await db.onlineChargeAllocation.findMany({ where: { bookingId: b2 } });
    expect(allocs).toHaveLength(1);
    expect(allocs[0]).toMatchObject({ reverseReason: "released", reversedByUserId: T.userId });
    expect(allocs[0]!.reversedAt).toBeInstanceOf(Date);
    expect(await bookingRow(b2)).toMatchObject({ status: "CANCELLED", paymentStatus: "UNPAID", onlineDepositCents: 0 });
    expect(await creditOf(plan.programId)).toBe(creditBefore + 250_000);

    // Saldo del plan: el pago del plan cuenta UNA vez (turno 1 pagado + crédito); el turno 2 ya no suma nada.
    const [raw] = await runWithRls(T.tenantId, (tx) => loadPlansInTx(tx, T.tenantId, { id: plan.programId }, { money: true }));
    expect(balanceOf(raw!).collectedCents).toBe(2 * CUOTA);
    // Caja: el pago del plan una vez (online) y nada a mano del turno 2.
    const month = { start: new Date(Date.now() - 40 * 86_400_000), end: new Date(Date.now() + 86_400_000) };
    const l = await ledger(month);
    expect(sumCash(l, "online")).toBe(2 * CUOTA);
    expect(sumCash(l, "manual")).toBe(0);
  });

  // ── H-MIG2-5 y fila 79 ──────────────────────────────────────────────────────────────────────────────────────────

  it("[PP-PLANPAY-b6] H-MIG2-5: el turno muerto pagado entero se reparte cuando se completa el reemplazo de su sesión", async () => {
    await connectFakeAccount(db, T, {});
    const B = await addPractitioner(db, T);
    const plan = await newPlan({ sessions: 1 });
    await payPlan(plan.programId);
    const dead = await bookingRow(plan.bookingIds[0]);
    // Ausente: queda PAID por el plan (no se libera, §2.4) y el reemplazo va en $ 0 (`priorPaidStamp`).
    await db.booking.update({ where: { id: dead.id }, data: { status: "NO_SHOW" } });
    const replacement = await addPlanBooking(db, T, {
      patientId: plan.patientId,
      programId: plan.programId,
      sessionId: dead.sessionId,
      copagoCents: 0,
      pricedByPlan: true,
      scheduledFor: new Date(dead.scheduledFor.getTime() + 7 * 86_400_000),
    });
    await db.booking.update({ where: { id: replacement }, data: { practitionerId: B.practitionerId } });
    let l = await ledger();
    expect(l.plan.realized).toEqual([]);
    expect(l.plan.pending).toEqual([expect.objectContaining({ accountRowId: T.practitionerId, endCents: CUOTA })]);

    await complete([replacement]);
    l = await ledger();
    expect(realizedOf(l)).toEqual([[B.practitionerId, T.practitionerId, CUOTA]]);
    expect(l.plan.realized[0].dayKey).toBe(toARDateKey((await bookingRow(replacement)).scheduledFor));
    expect(l.plan.pending).toEqual([]);
  });

  it("[PP-PLANPAY-b7] fila 79: un turno con asignación parcial no se saca del plan (la plata no se va con él) y el saldo no cambia", async () => {
    await connectFakeAccount(db, T, {});
    const plan = await newPlan({ sessions: 2 });
    const r = await createPlanPaymentLink({ programId: plan.programId, idempotencyKey: randomUUID() });
    if (!r.ok) throw new Error(r.error);
    const prog = await db.treatmentProgram.findUniqueOrThrow({ where: { id: plan.programId } });
    await repricePlan({ programId: plan.programId, expectedUpdatedAt: prog.updatedAt.toISOString(), pricing: { mode: "PER_SESSION", pricePerSessionCents: 750_000 } });
    const c = await db.onlineCharge.findUniqueOrThrow({ where: { id: r.data.chargeId } });
    await payFake(c.preferenceId!, "approved");
    const partial = await bookingRow(plan.bookingIds[1]);
    expect(partial).toMatchObject({ paymentStatus: "UNPAID", onlineDepositCents: 250_000 });
    const before = await creditOf(plan.programId);

    const out = await removeBookingFromPlan({ bookingId: partial.id, expectedUpdatedAt: partial.updatedAt.toISOString() });
    expect(out).toMatchObject({ ok: false });
    expect(await bookingRow(partial.id)).toMatchObject({ programId: plan.programId, onlineDepositCents: 250_000 });
    expect(await db.onlineChargeAllocation.count({ where: { bookingId: partial.id, reversedAt: null } })).toBe(1);
    expect(await creditOf(plan.programId)).toBe(before);
  });

  // ── Estado de cuenta ────────────────────────────────────────────────────────────────────────────────────────────

  it("[PP-PLANPAY-b8] estado de cuenta (P3): Pactado / Pagado / Falta pagar con el crédito del plan, sin contarlo dos veces", async () => {
    await connectFakeAccount(db, T, {});
    const plan = await newPlan({ sessions: 3 });
    await payPlan(plan.programId);
    // Se cancela un turno cubierto y su asignación se libera: 1 cuota vuelve al crédito (P7 en chico, por la regla real).
    const prog = await db.treatmentProgram.findUniqueOrThrow({ where: { id: plan.programId } });
    expect(await changePlanStatus({ programId: plan.programId, expectedUpdatedAt: prog.updatedAt.toISOString(), to: "CANCELLED" })).toMatchObject({ ok: true });
    expect(await creditOf(plan.programId)).toBe(3 * CUOTA);

    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: T.tenantId }, select: { id: true, slug: true, name: true, vertical: true, publicEmail: true } });
    const acct = await loadPortalAccount({ tenantId: T.tenantId, patientId: plan.patientId, tenant, modules: new Set(["planes"]) });
    const p = acct.plans.find((x) => x.programId === plan.programId)!;
    // CANCELLED sin sesiones realizadas: pactado = devengado = 0; lo pagado (crédito) se ve UNA vez y es «a favor».
    expect(p).toMatchObject({ status: "CANCELLED", collectedCents: 3 * CUOTA, dueCents: 0, overpaidCents: 3 * CUOTA });
    expect(acct.totals.overpaidCents).toBe(3 * CUOTA);

    // Un plan ACTIVO pagado por adelantado: «Falta pagar» 0, sin «saldo a favor» (P3: un prepago no es «a favor»).
    const active = await newPlan({ sessions: 2 });
    await payPlan(active.programId);
    const acct2 = await loadPortalAccount({ tenantId: T.tenantId, patientId: active.patientId, tenant, modules: new Set(["planes"]) });
    expect(acct2.plans.find((x) => x.programId === active.programId)).toMatchObject({
      status: "ACTIVE",
      agreed: { kind: "amount", cents: 2 * CUOTA },
      collectedCents: 2 * CUOTA,
      dueCents: 0,
      overpaidCents: 0,
    });
  });
});
