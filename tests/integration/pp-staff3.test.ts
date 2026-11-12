/**
 * [PP-STAFF3] Pago del plan en el staff (C-PP-M5; plan §33 §5.5 W4): lo que la UI del staff lee y escribe.
 *
 *   I1  `setPlanPaymentMode`: guarda / vuelve a heredar, audit, NO mueve `updatedAt` (CAS de las ediciones del plan),
 *       rechaza archivado, otro consultorio y a quien no edita planes (Secretaría).
 *   I2  `getPlanPaymentPanel`: modo propio / consultorio / efectivo, link vivo con URL solo para quien cobra, después del
 *       pago por el MP falso los turnos cubiertos y el crédito; Secretaría sin cobros → sin acceso.
 *   I3  Hallazgo 107: Cobros (y Facturación del paciente) marcan «Reintegrar» de un pago del plan consumido como
 *       bloqueado ANTES de la action; sin consumo, no. La action sigue diciendo lo mismo (paridad).
 *   I4  `getPlanChargeDetail`: asignaciones del pago del plan; un cobro sin plan u otro consultorio → «no encontrado».
 *   I5  Hallazgo 109: la sugerencia del drawer del link de un TURNO del plan anticipa «anulalo primero».
 *   I6  Flujo: link del plan → pago por el MP FALSO → asignaciones en el panel → Cobros lo lista UNA vez como «Pago del
 *       plan» → la Caja del día lo cuenta UNA vez (el cobro), aunque cubra varios turnos.
 *   I7  [PP-INT-W4-8] H-STAFF3-1: imputar un pago del plan PAID → el copy del bloqueo `plan-charge` desde el server, sin
 *       llegar al UPDATE (antes: 23514 del CHECK `OnlineCharge_program_shape_check` → error genérico); nada escrito.
 *
 * Por las actions reales y el webhook real (`app/api/webhooks/mercadopago/route.ts`) contra el MP falso. Los tres roles:
 * `test:integration` (kinesoft_app, RLS), `:owner` (BYPASSRLS, prod) y `:service`.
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
import type { PlanCreateInput, PlanPreview, PlanRowResolution } from "@/lib/plans-types";
import { createPlanPaymentLink } from "@/lib/plan-payments";
import { getPlanChargeDetail, getPlanPaymentPanel, setPlanPaymentMode } from "@/lib/plan-payments-staff";
import { PLAN_MODE_COPY } from "@/lib/plan-payments-staff-types";
import { listOnlineCharges, listPatientOnlineCharges } from "@/lib/online-charges-read";
import { imputeOnlineCharge, refundOnlineCharge } from "@/lib/online-charge-actions";
import { IMPUTE_COPY, REFUND_COPY, PAYMENT_LINK_COPY } from "@/lib/online-payments-copy";
import { getPaymentLinkSuggestions } from "@/lib/payment-links";
import { collectedLedgerInTx } from "@/lib/caja-internal";
import { runWithRls } from "@/lib/rls";
import { asUser } from "@/tests/helpers/actor";
import { connectFakeAccount, installFakeMp, payFake, resetFakeMp, type FakeAccount, type InstalledFakeMp } from "@/tests/helpers/mp-connect-fake";
import {
  addPatient,
  addPractitioner,
  addStaff,
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const CUOTA = 500_000;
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

describe.skipIf(!RUN)("[PP-STAFF3] pago del plan en el staff", { timeout: 180_000 }, () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let acc: FakeAccount;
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
    acc = await connectFakeAccount(db, T, {});
    fake = installFakeMp({ webhook: POST, reset: false });
    asUser(T.userId);
  });
  afterEach(async () => {
    fake?.uninstall();
    fake = null;
    await T?.cleanup();
  });

  /** Plan PER_SESSION de $ 5.000 por la action real, con turnos para todas las sesiones (2030 en adelante). */
  async function newPlan(sessions: number) {
    const patientId = await addPatient(db, T);
    weekSeq += sessions + 1;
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
      totalSessions: sessions,
      pricing: { mode: "PER_SESSION", pricePerSessionCents: CUOTA },
      rows: [],
      stateToken: "x",
    };
    const p = await previewPlan(input);
    if (!p.ok) throw new Error(p.error);
    const r = await createPlan({ ...input, stateToken: p.preview.stateToken, rows: acceptDefaults(p.preview) });
    if (!r.ok) throw new Error(`createPlan: ${JSON.stringify(r)}`);
    const bookings = await db.booking.findMany({ where: { programId: r.programId }, orderBy: { scheduledFor: "asc" } });
    return { programId: r.programId, patientId, bookingIds: bookings.map((b) => b.id) };
  }

  async function payPlan(programId: string) {
    const l = await createPlanPaymentLink({ programId, idempotencyKey: randomUUID() });
    if (!l.ok) throw new Error(`createPlanPaymentLink: ${l.error}`);
    const c = await db.onlineCharge.findUniqueOrThrow({ where: { id: l.data.chargeId } });
    const paid = await payFake(c.preferenceId!, "approved");
    expect(paid.webhookStatus).toBe(200);
    return l.data;
  }

  it("[PP-STAFF3-I1] modo del plan: guarda y hereda, con audit y SIN mover updatedAt; archivado, otro consultorio y Secretaría no", async () => {
    const plan = await newPlan(1);
    const before = await db.treatmentProgram.findUniqueOrThrow({ where: { id: plan.programId }, select: { updatedAt: true } });

    expect(await setPlanPaymentMode({ programId: plan.programId, mode: "TOTAL" })).toEqual({ ok: true, data: { changed: true } });
    const after = await db.treatmentProgram.findUniqueOrThrow({ where: { id: plan.programId }, select: { paymentMode: true, updatedAt: true } });
    expect(after.paymentMode).toBe("TOTAL");
    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
    const audit = await db.auditEvent.findFirst({ where: { tenantId: T.tenantId, action: "program.paymentMode", entityId: plan.programId } });
    expect(audit?.payload).toMatchObject({ from: "inherit", to: "TOTAL" });

    // Idempotente: el mismo valor no escribe (ni un segundo audit).
    expect(await setPlanPaymentMode({ programId: plan.programId, mode: "TOTAL" })).toEqual({ ok: true, data: { changed: false } });
    expect(await db.auditEvent.count({ where: { tenantId: T.tenantId, action: "program.paymentMode" } })).toBe(1);
    // Volver a «como el consultorio» = NULL.
    expect(await setPlanPaymentMode({ programId: plan.programId, mode: null })).toMatchObject({ ok: true });
    expect((await db.treatmentProgram.findUniqueOrThrow({ where: { id: plan.programId } })).paymentMode).toBeNull();
    // Un valor fuera del CHECK no llega a la base.
    expect(await setPlanPaymentMode({ programId: plan.programId, mode: "total" as never })).toEqual({ ok: false, error: PLAN_MODE_COPY.invalid });

    // Secretaría (sin `plans.manage`): rechazado, sin escribir.
    const sec = await addStaff(db, T, "ASSISTANT");
    asUser(sec.userId);
    const denied = await setPlanPaymentMode({ programId: plan.programId, mode: "BOTH" });
    expect(denied.ok).toBe(false);
    expect((await db.treatmentProgram.findUniqueOrThrow({ where: { id: plan.programId } })).paymentMode).toBeNull();

    // Otro consultorio: «no encontrado» (no confirma que el id existe).
    const other = await createEphemeralTenant(db, { vertical: "KINESIOLOGY", plan: "PRO" });
    try {
      asUser(other.userId);
      expect(await setPlanPaymentMode({ programId: plan.programId, mode: "BOTH" })).toEqual({ ok: false, error: PLAN_MODE_COPY.notFound });
    } finally {
      await other.cleanup();
    }

    // Archivado: no.
    asUser(T.userId);
    await db.treatmentProgram.update({ where: { id: plan.programId }, data: { archivedAt: new Date() } });
    expect(await setPlanPaymentMode({ programId: plan.programId, mode: "BOTH" })).toEqual({ ok: false, error: PLAN_MODE_COPY.archived });
  });

  it("[PP-STAFF3-I2] panel: modo efectivo, link vivo con URL para quien cobra, turnos cubiertos después del pago; Secretaría sin cobros no", async () => {
    const plan = await newPlan(2);
    await db.bookingPaymentPolicy.upsert({
      where: { tenantId: T.tenantId },
      create: { tenantId: T.tenantId, mode: "OPTIONAL", planPaymentMode: "BOTH" },
      update: { planPaymentMode: "BOTH" },
    });
    const p0 = await getPlanPaymentPanel({ programId: plan.programId });
    if (!p0.ok) throw new Error(p0.error);
    expect(p0.data).toMatchObject({
      mode: { own: null, clinic: "BOTH", effective: "BOTH" },
      canEditMode: true,
      canCollect: true,
      creditCents: 0,
      liveLink: null,
      allocations: [],
      linkable: true,
    });

    const l = await createPlanPaymentLink({ programId: plan.programId, idempotencyKey: randomUUID() });
    if (!l.ok) throw new Error(l.error);
    const p1 = await getPlanPaymentPanel({ programId: plan.programId });
    expect(p1.ok && p1.data.liveLink).toMatchObject({ chargeId: l.data.chargeId, status: "ACTIVE", amountCents: 2 * CUOTA, url: l.data.url });

    const c = await db.onlineCharge.findUniqueOrThrow({ where: { id: l.data.chargeId } });
    expect((await payFake(c.preferenceId!, "approved")).webhookStatus).toBe(200);
    const p2 = await getPlanPaymentPanel({ programId: plan.programId });
    if (!p2.ok) throw new Error(p2.error);
    expect(p2.data.liveLink).toBeNull();
    expect(p2.data.paidCents).toBe(2 * CUOTA);
    expect(p2.data.creditCents).toBe(0);
    expect(p2.data.allocations.map((a) => [a.bookingId, a.cents, a.covered])).toEqual(plan.bookingIds.map((id) => [id, CUOTA, true]));

    // Secretaría (`billing.collect`, sin `plans.manage`): cobra (link, crédito) pero NO cambia el modo del plan.
    const sec = await addStaff(db, T, "ASSISTANT");
    asUser(sec.userId);
    const secPanel = await getPlanPaymentPanel({ programId: plan.programId });
    expect(secPanel.ok && { c: secPanel.data.canCollect, e: secPanel.data.canEditMode }).toEqual({ c: true, e: false });
    // Facturación sin `billing.collect` ni planes: el panel no se le muestra.
    const billing = await addStaff(db, T, "BILLING");
    asUser(billing.userId);
    const b = await getPlanPaymentPanel({ programId: plan.programId });
    if (b.ok) expect(b.data.canEditMode).toBe(false);
    else expect(b.error).toMatch(/permiso|no encontrado|Planes/i);
    // [PP-ZF4-3] (hallazgo 160): quien ni cobra ni edita el plan (otro profesional, sin acceso full a la ficha ni ser
    // el responsable) recibe `code: "no-access"`, que es por lo que el panel se oculta (no por el copy del error).
    const otherPro = await addPractitioner(db, T);
    asUser(otherPro.userId);
    expect(await getPlanPaymentPanel({ programId: plan.programId })).toMatchObject({ ok: false, code: "no-access" });
    // «No encontrado» (otro consultorio / sin acceso) NO lleva el código: ese sí es un error a mostrar.
    asUser(T.userId);
    expect(await getPlanPaymentPanel({ programId: "no-existe" })).not.toHaveProperty("code");
  });

  it("[PP-STAFF3-I3] 107: Cobros y Facturación marcan «Reintegrar» bloqueado si el pago del plan ya cubrió una sesión realizada", async () => {
    const plan = await newPlan(2);
    const l = await payPlan(plan.programId);

    // Sin sesiones realizadas: reintegrable (sin bloqueo).
    const list0 = await listOnlineCharges({});
    if (!list0.ok) throw new Error(list0.error);
    const row0 = list0.data.rows.find((r) => r.id === l.chargeId)!;
    expect(row0.actions?.refund).not.toBeNull();
    expect(row0.actions?.refundBlocked).toBeUndefined();

    // Una sesión realizada → `plan-consumed` en la vista, en las dos superficies.
    await db.booking.update({ where: { id: plan.bookingIds[0] }, data: { status: "COMPLETED" } });
    const list1 = await listOnlineCharges({});
    if (!list1.ok) throw new Error(list1.error);
    expect(list1.data.rows.find((r) => r.id === l.chargeId)?.actions?.refundBlocked).toBe("plan-consumed");
    const fact = await listPatientOnlineCharges({ patientId: plan.patientId });
    if (!fact.ok) throw new Error(fact.error);
    expect(fact.data.find((r) => r.id === l.chargeId)?.actions?.refundBlocked).toBe("plan-consumed");

    // Paridad: la action dice exactamente lo mismo y no escribe.
    const r = await refundOnlineCharge({ chargeId: l.chargeId });
    expect(r).toEqual({ ok: false, error: REFUND_COPY.planConsumed });
    expect((await db.onlineCharge.findUniqueOrThrow({ where: { id: l.chargeId } })).status).toBe("PAID");
  });

  it("[PP-INT-W4-8] H-STAFF3-1: imputar un pago del plan → bloqueo `plan-charge` con copy, sin 23514 y sin escribir", async () => {
    const plan = await newPlan(2);
    const l = await payPlan(plan.programId);
    // Un turno impago del mismo paciente y profesional (el del plan sirve: el bloqueo es del ORIGEN y va primero).
    await db.booking.update({ where: { id: plan.bookingIds[1] }, data: { status: "CANCELLED" } });
    const target = await db.booking.findUniqueOrThrow({ where: { id: plan.bookingIds[0] }, select: { id: true, updatedAt: true } });
    const before = await db.onlineCharge.findUniqueOrThrow({ where: { id: l.chargeId } });
    const r = await imputeOnlineCharge({ chargeId: l.chargeId, targetBookingId: target.id, expectedTargetUpdatedAt: target.updatedAt.toISOString() });
    expect(r).toEqual({ ok: false, error: IMPUTE_COPY.planCharge });
    const after = await db.onlineCharge.findUniqueOrThrow({ where: { id: l.chargeId } });
    expect(after.imputedBookingId).toBeNull();
    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
    // La vista sigue sin ofrecer «Imputar» (misma regla, ahora desde `imputationBlocker`).
    const list = await listOnlineCharges({});
    if (!list.ok) throw new Error(list.error);
    expect(list.data.rows.find((x) => x.id === l.chargeId)?.actions?.impute).toBe(false);
  });

  it("[PP-STAFF3-I4] detalle del pago del plan en Cobros: turnos cubiertos; cobro sin plan u otro consultorio → no encontrado", async () => {
    const plan = await newPlan(2);
    const l = await payPlan(plan.programId);
    const d = await getPlanChargeDetail({ chargeId: l.chargeId });
    if (!d.ok) throw new Error(d.error);
    expect(d.data).toMatchObject({ chargeId: l.chargeId, amountCents: 2 * CUOTA, assignedCents: 2 * CUOTA, unassignedCents: 0 });
    expect(d.data.allocations.map((a) => [a.cents, a.reversed])).toEqual([
      [CUOTA, null],
      [CUOTA, null],
    ]);
    expect(d.data.allocations[0].scheduledFor < d.data.allocations[1].scheduledFor).toBe(true);
    expect(d.data.allocations[0].practitionerName).toBeTruthy();

    expect(await getPlanChargeDetail({ chargeId: "nope" })).toMatchObject({ ok: false });
    const other = await createEphemeralTenant(db, { vertical: "KINESIOLOGY", plan: "PRO" });
    try {
      asUser(other.userId);
      expect(await getPlanChargeDetail({ chargeId: l.chargeId })).toMatchObject({ ok: false });
    } finally {
      await other.cleanup();
    }
  });

  it("[PP-STAFF3-I5] 109: la sugerencia del link de un turno del plan anticipa el bloqueo con el pago del plan vivo", async () => {
    const plan = await newPlan(2);
    const s0 = await getPaymentLinkSuggestions({ bookingId: plan.bookingIds[0] });
    expect(s0.ok && s0.data.blocked).toBeNull();
    const l = await createPlanPaymentLink({ programId: plan.programId, idempotencyKey: randomUUID() });
    expect(l.ok).toBe(true);
    const s1 = await getPaymentLinkSuggestions({ bookingId: plan.bookingIds[0] });
    expect(s1.ok && s1.data.blocked).toBe(PAYMENT_LINK_COPY.planLinkLive);
  });

  it("[PP-STAFF3-I6] flujo: link del plan → pago por el MP falso → asignaciones → Cobros una vez → Caja una vez", async () => {
    const plan = await newPlan(3);
    const l = await payPlan(plan.programId);

    const panel = await getPlanPaymentPanel({ programId: plan.programId });
    if (!panel.ok) throw new Error(panel.error);
    expect(panel.data.allocations).toHaveLength(3);
    expect(panel.data.allocations.every((a) => a.covered)).toBe(true);

    const list = await listOnlineCharges({});
    if (!list.ok) throw new Error(list.error);
    const mine = list.data.rows.filter((r) => r.id === l.chargeId);
    expect(mine).toHaveLength(1);
    expect(mine[0].source).toBe("plan");
    // Ningún otro cobro nació por cubrir los turnos (las asignaciones no son cobros).
    expect(list.data.rows.filter((r) => r.status === "PAID")).toHaveLength(1);
    expect(list.data.summary.paidCents).toBe(3 * CUOTA);

    // Caja del día del pago: el cobro cuenta UNA vez (grupo del pago del plan), no por turno.
    const approvedAt = (await db.onlineCharge.findUniqueOrThrow({ where: { id: l.chargeId } })).approvedAt!;
    const range = { start: new Date(approvedAt.getTime() - 86_400_000), end: new Date(approvedAt.getTime() + 86_400_000) };
    const ledger = await runWithRls(T.tenantId, (tx) => collectedLedgerInTx(tx, T.tenantId, range, { includeInsurer: true }));
    const online = ledger.groups.filter((g) => g.source === "online");
    expect(online.reduce((t, g) => t + g.amountCents, 0)).toBe(3 * CUOTA);
    expect(online.every((g) => g.planPayment)).toBe(true);
    // Los turnos están en 2030: nada «realizado» todavía; la plata queda «por realizar» de la cuenta.
    expect(ledger.plan.realized).toEqual([]);
    expect(ledger.plan.pending.reduce((t, p) => t + p.endCents, 0)).toBe(3 * CUOTA);
    expect(acc.accountId).toBeTruthy();
  });
});
