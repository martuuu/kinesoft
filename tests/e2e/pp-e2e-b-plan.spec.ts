import { expect, test } from "@playwright/test";
import { uniqueSuffix } from "../helpers/tenant-factory";
import { LEGAL_VERSION } from "../../lib/legal";
import { addPlanBooking, addPlanSession } from "../helpers/plan-factory";
import { arAt, arDay, createCfTenant, deleteCfTenant, type CfTenant } from "./support/cf";
import { loginAs } from "./support/plans";
import { simulateOnFakeCheckout } from "./support/mp";
import { E2E_PASSWORD } from "./support/e2e-constants.mjs";
import { addFakeUser, centsOf, connectSellerViaUi, e2eIp, portalPasswordLogin, removeFakeUser, withDb } from "./support/pp-e2e-b";

/**
 * [PP-E2E-b2] Turno de plan reprogramado desde el portal y pago del plan con su asignación, contada UNA vez en Caja
 * (plan §33 §11.4, C-PP-M3 y C-PP-M5 con las enmiendas del gate P2-P7; ADR-033), contra el server de la suite (GoTrue
 * falso, Mercado Pago FALSO del mismo proceso, Docker local; nada contra prod, nada de seeds):
 *
 *   paciente con cuenta → turno del plan → «Cambiar día y horario» → la `Session` del plan se mueve con el turno (misma
 *   fila, mismo `sessionId`, misma cuota) → Pagos → «Pagar el plan» (TOTAL) → simulador aprueba → `OnlineCharge` FREE
 *   con `programId` + 2 `OnlineChargeAllocation` (una por turno, en orden de fecha) → /caja del día: el pago del plan
 *   UNA vez (Total = $ 10.000, 1 cobro), con la sesión ya atendida en «Sesiones del plan atendidas» y la otra en «por
 *   realizar», sin sumarlas al total.
 *
 * Por qué una sesión ya atendida (COMPLETED) antes de pagar: es el caso en que la asignación cae sobre un turno que la
 * Caja también mira (reparto de lo realizado). Si el ingreso se contara por asignación además de por cobro, el Total
 * del día daría $ 15.000. El estado se escribe en la base como dato de la corrida (marcar «Realizado» lo cubren las
 * specs de agenda y sala).
 *
 * Corre en los dos modos del server (link y código): el ingreso es con contraseña por /login.
 */
const CLINIC = "Kine Plan Plata E2E";
const SENA = 300_000; // $ 3.000 (política del consultorio; el plan no la usa)
const CUOTA = 500_000; // $ 5.000 por sesión

type User = { id: string; email: string; password: string; fullName: string };

let fx: CfTenant | null = null;
let user: User | null = null;
let programId = "";
let attendedId = "";
let moveId = "";
let moveSessionId = "";
let moveAt: Date;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await withDb(async (db) => {
    fx = await createCfTenant(db, { saasPlan: "CLINICA", vertical: "KINESIOLOGY" });
    await db.tenant.update({
      where: { id: fx.tenantId },
      data: { name: CLINIC, portalCancelMinMinutes: 120, portalRescheduleMinMinutes: 60, whatsapp: "+5491122223333", phone: "011 4444-5555" },
    });
    await db.bookingPaymentPolicy.upsert({
      where: { tenantId: fx.tenantId },
      create: { tenantId: fx.tenantId, mode: "OPTIONAL", chargeKind: "FIXED", fixedCents: SENA, useClinicAccount: false, updatedByUserId: fx.owner.id, planPaymentMode: "TOTAL" },
      update: { mode: "OPTIONAL", chargeKind: "FIXED", fixedCents: SENA, useClinicAccount: false, planPaymentMode: "TOTAL" },
    });
    const id = `test-user-ppe2eb-${uniqueSuffix()}`;
    user = { id, email: `${id}@test.local`, password: E2E_PASSWORD, fullName: "Sofía Plan" };
    await db.userProfile.create({ data: { id, email: user.email, fullName: user.fullName } });
    await db.patientUserProfile.create({ data: { userId: id, firstName: "Sofía", lastName: "Plan", termsVersion: LEGAL_VERSION, termsAcceptedAt: new Date() } });
    const p = await db.patient.create({
      data: { tenantId: fx.tenantId, firstName: "Sofía", lastName: "Plan", email: user.email, userId: id },
      select: { id: true },
    });
    const t = { tenantId: fx.tenantId, practitionerId: fx.practitionerId, serviceId: fx.serviceA.id } as Parameters<typeof addPlanBooking>[1];
    programId = (
      await db.treatmentProgram.create({
        data: {
          tenantId: fx.tenantId,
          patientId: p.id,
          practitionerId: fx.practitionerId,
          serviceId: fx.serviceA.id,
          discipline: "KINESIOLOGY",
          title: "Rehabilitación de hombro",
          totalSessions: 2,
          startDate: new Date(),
          pricingMode: "PER_SESSION",
          pricePerSessionCents: CUOTA,
        },
        select: { id: true },
      })
    ).id;
    // Sesión 1: HOY 08:00 AR, ya atendida y sin pagar. Sesión 2: en 8 días, la que se reprograma.
    const attendedAt = arAt(arDay(0), 8);
    const s1 = await addPlanSession(db, programId, { index: 1, practitionerId: fx.practitionerId, scheduledFor: attendedAt, priceCents: CUOTA });
    attendedId = await addPlanBooking(db, t, { programId, sessionId: s1, patientId: p.id, scheduledFor: attendedAt, copagoCents: CUOTA, pricedByPlan: true, status: "COMPLETED" });
    moveAt = arAt(arDay(8), 11);
    moveSessionId = await addPlanSession(db, programId, { index: 2, practitionerId: fx.practitionerId, scheduledFor: moveAt, priceCents: CUOTA });
    moveId = await addPlanBooking(db, t, { programId, sessionId: moveSessionId, patientId: p.id, scheduledFor: moveAt, copagoCents: CUOTA, pricedByPlan: true });
    await db.booking.updateMany({ where: { id: { in: [attendedId, moveId] } }, data: { locationId: fx.locationId } });
  });
  addFakeUser(user!);
});

test.afterAll(async () => {
  await withDb(async (db) => {
    if (fx) await db.patient.updateMany({ where: { tenantId: fx.tenantId }, data: { userId: null } });
    await deleteCfTenant(db, fx);
    if (user) {
      await db.patientUserProfile.deleteMany({ where: { userId: user.id } }).catch(() => {});
      await db.userProfile.deleteMany({ where: { id: user.id } }).catch(() => {});
    }
  });
  if (user) removeFakeUser(user.id);
});

test("[PP-E2E-b2] turno de plan reprogramado (Session sincronizada) → pagar el plan → asignación → Caja una sola vez @390", async ({ browser }) => {
  test.setTimeout(240_000);
  const f = fx!;
  const staff = await loginAs(browser, f.owner);
  try {
    await connectSellerViaUi(staff.page, f);

    const { ctx, page } = await portalPasswordLogin(browser, user!, e2eIp(32));
    const home = `/portal/c/${encodeURIComponent(f.slug)}`;
    try {
      // ── 1. Reprogramar el turno del plan desde el portal (C-PP-M3; decisión 7) ────────────────────────────────────
      await page.goto(`${home}/turnos/${moveId}`);
      await expect(page.locator("[data-booking-detail]")).toBeVisible();
      await page.getByRole("link", { name: "Cambiar día y horario" }).click();
      await expect(page.locator('[data-reschedule-step="pick"]')).toBeVisible();
      await page.getByRole("group", { name: "Días" }).getByRole("button", { disabled: false }).last().click();
      await page.getByRole("group", { name: "Elegí un horario" }).getByRole("button").first().click();
      await page.getByRole("button", { name: "Continuar" }).click();
      await page.getByRole("button", { name: "Confirmar cambio" }).click();
      await expect(page.getByRole("heading", { name: "Listo, cambiamos tu turno" })).toBeVisible();

      const moved = await withDb((db) =>
        db.booking.findUniqueOrThrow({
          where: { id: moveId },
          select: { scheduledFor: true, status: true, programId: true, sessionId: true, copagoCents: true, pricedByPlan: true, practitionerId: true, serviceId: true },
        })
      );
      expect(moved.scheduledFor.getTime()).not.toBe(moveAt.getTime());
      expect(moved).toMatchObject({
        status: "CONFIRMED",
        programId,
        sessionId: moveSessionId,
        copagoCents: CUOTA,
        pricedByPlan: true,
        practitionerId: f.practitionerId,
        serviceId: f.serviceA.id,
      });
      // La sesión del plan se movió en la MISMA tx (la regla de `lib/bookings-core.ts`), con su cuota intacta.
      const session = await withDb((db) => db.session.findUniqueOrThrow({ where: { id: moveSessionId }, select: { scheduledFor: true, priceCents: true } }));
      expect(session.scheduledFor.toISOString()).toBe(moved.scheduledFor.toISOString());
      expect(session.priceCents).toBe(CUOTA);
      expect(await withDb((db) => db.booking.count({ where: { tenantId: f.tenantId, programId } }))).toBe(2);

      // ── 2. Pagos → «Pagar el plan» (TOTAL) → Mercado Pago falso ──────────────────────────────────────────────────
      await page.goto(`${home}/pagos`);
      const card = page.locator(`[data-plan-card="${programId}"]`);
      await expect(card.locator('[data-p3="due"]')).toContainText(/\$\s*10\.000/);
      await card.getByRole("button", { name: "Pagar el plan" }).click();
      const planSheet = page.getByRole("dialog", { name: "Pagar el plan" });
      await expect(planSheet).toBeVisible();
      await planSheet.getByRole("button", { name: "Ir a Mercado Pago" }).click();
      await simulateOnFakeCheckout(page, "Simular pago aprobado");
      await page.waitForURL(/\/pagar\/[^/?]+/);
      await expect(page.getByRole("heading", { level: 1, name: "¡Pago recibido!" })).toBeVisible({ timeout: 30_000 });

      const charge = await withDb((db) =>
        db.onlineCharge.findFirstOrThrow({
          where: { tenantId: f.tenantId, programId },
          select: { id: true, status: true, kind: true, origin: true, amountCents: true, bookingId: true, createdByUserId: true, concept: true, approvedAt: true },
        })
      );
      expect(charge).toMatchObject({ status: "PAID", kind: "FREE", origin: "LINK", amountCents: 2 * CUOTA, bookingId: null, createdByUserId: user!.id });
      expect(charge.concept).toBe("Saldo del plan");
      expect(charge.approvedAt).not.toBeNull();

      // Asignación (webhook, misma tx): en orden de fecha, una por turno, hasta su cuota; sin crédito suelto.
      const allocs = await withDb((db) =>
        db.onlineChargeAllocation.findMany({
          where: { tenantId: f.tenantId, chargeId: charge.id },
          select: { bookingId: true, cents: true, reversedAt: true, programId: true },
          orderBy: { createdAt: "asc" },
        })
      );
      expect(allocs).toHaveLength(2);
      expect(new Set(allocs.map((a) => a.bookingId))).toEqual(new Set([attendedId, moveId]));
      for (const a of allocs) expect(a).toMatchObject({ cents: CUOTA, reversedAt: null, programId });
      const paid = await withDb((db) =>
        db.booking.findMany({ where: { id: { in: [attendedId, moveId] } }, select: { paymentStatus: true, copagoPaidAt: true } })
      );
      for (const b of paid) expect(b.paymentStatus).toBe("PAID");
      // Las asignaciones no son plata nueva: un solo cobro PAID en el consultorio y ningún cobro a mano.
      expect(await withDb((db) => db.onlineCharge.count({ where: { tenantId: f.tenantId, status: "PAID" } }))).toBe(1);
      expect(paid.every((b) => b.copagoPaidAt === null)).toBe(true);

      await page.goto(`${home}/pagos`);
      await expect(card.locator('[data-p3="due"]')).toContainText(/\$\s*0/);
      await expect(card.getByRole("button", { name: "Pagar el plan" })).toHaveCount(0);
    } finally {
      await ctx.close();
    }

    // ── 3. Caja del día (staff): el pago del plan UNA vez ──────────────────────────────────────────────────────────
    const caja = staff.page;
    await caja.goto("/caja");
    const table = caja.locator("table").first();
    await expect(table).toBeVisible({ timeout: 30_000 });
    const totals = table.locator("tfoot tr");
    await expect(totals.locator('td[data-label="Total"]')).toHaveText(/\$\s*10\.000/);
    expect(centsOf((await totals.locator('td[data-label="Total"]').textContent()) ?? "")).toBe(2 * CUOTA);
    await expect(totals).toContainText("1 cobro");
    await expect(totals).toContainText(/Pagos de planes cobrados \$\s*10\.000/);
    await expect(totals).toContainText(/Sesiones del plan atendidas \$\s*5\.000/);
    await expect(totals).toContainText(/Pagos de planes por realizar \$\s*5\.000/);
    // Una sola fila de profesional (la cuenta que cobró = la del profesional del plan), con el mismo total.
    const rows = table.locator("tbody tr");
    await expect(rows).toHaveCount(1);
    expect(centsOf((await rows.first().locator('td[data-label="Total"]').textContent()) ?? "")).toBe(2 * CUOTA);
  } finally {
    await staff.ctx.close();
  }
});
