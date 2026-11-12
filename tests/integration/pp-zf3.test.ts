/**
 * [PP-ZF3] Fixer de cierre de PP (12-nov), lo de server del turnero y de Pagos del portal.
 *
 * [PP-ZF3-1] ZB-1: `getPublicBookingStatus` y la página de «no disponibles» (`loadPublicBookingPage`, estado `closed`)
 * traen `Tenant.palette` en la MISMA lectura, para que el resultado del turnero vaya con la paleta del consultorio.
 *
 * [PP-ZF3-11] ZB-11 (PP-Z): «Te falta pagar» de Pagos vs «Falta pagar» de la tarjeta del plan. Paridad del server.
 *
 * ZB vio «Te falta pagar $ 12.000 · Por lo que ya te atendieron» (solo un turno suelto) con 2 sesiones del plan
 * «atendidas» e impagas y la tarjeta del plan en «Falta pagar $ 54.000». La causa fue el armado de datos de la captura:
 * los turnos del plan se insertaron COMPLETED sin cerrar la sesión (`Session.completedAt`), y P7 devenga por sesión
 * cerrada. Por el camino real («Atendido», `setBookingStatus` → `syncPlanSessionAfterBookingWriteInTx`) la sesión se
 * cierra y el total SÍ las cuenta. Las dos cifras miden cosas distintas a propósito (plan §33 P3, `pp-design-planpay.md`
 * §10.3):
 *   - arriba, «Te falta pagar» = lo ya atendido y sin pagar (`totals.pendingCents` = Σ devengado − cobrado de cada plan
 *     + turnos sueltos realizados impagos);
 *   - en la tarjeta, «Falta pagar» = contra lo PACTADO (`dueCents` = pactado − pagado − en proceso).
 * Lo que este test fija: el total incluye las sesiones atendidas del plan, la suma cierra (paridad) y lo atendido del
 * plan nunca supera lo que falta del plan (la tarjeta nunca contradice al total). El rótulo que aclara la diferencia es
 * copy de UI-PAY (handoff a ZG en `wip-20/pp-handoffs.md` § PP-ZF3).
 *
 * Símbolos reales contra Postgres en los tres roles: `setBookingStatus` (staff) y `loadPortalAccount` (canal service).
 */
import { vi, describe, it, expect, beforeAll, afterAll } from "vitest";

vi.mock("@/lib/rate-limit", async (orig) => ({
  ...(await orig<typeof import("@/lib/rate-limit")>()),
  rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }),
}));

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { getPublicBookingStatus } from "@/lib/public-booking-read-internal";
import { loadPublicBookingPage } from "@/lib/public-booking-internal";
import { setBookingStatus } from "@/lib/bookings";
import { loadPortalAccount, loosePendingCents } from "@/lib/portal-account-internal";
import { ownerClient, createEphemeralTenant, addPatient, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { createPlan, addPlanBooking } from "@/tests/helpers/plan-factory";
import { asUser } from "@/tests/helpers/actor";

const RUN = process.env.INTEGRATION === "1";
const DAY = 86_400_000;
/** Cuota de `createPlan` (PER_SESSION, 6 sesiones de $ 5.000 → pactado $ 30.000). */
const CUOTA = 500_000;
const LOOSE = 1_200_000;

describe.skipIf(!RUN)("[PP-ZF3-11] Pagos del portal: «Te falta pagar» y «Falta pagar» del plan", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
  });
  afterAll(async () => {
    await T?.cleanup();
    await db?.$disconnect();
  });

  it("2 sesiones atendidas por el camino real + 1 turno suelto: el total las cuenta y no contradice a la tarjeta", async () => {
    const plan = await createPlan(db, T, { sessions: 6, bookings: 3 });
    asUser(T.userId);
    for (const id of plan.bookingIds.slice(0, 2)) {
      const b = await db.booking.findUniqueOrThrow({ where: { id }, select: { updatedAt: true } });
      expect((await setBookingStatus(id, "COMPLETED", b.updatedAt.toISOString())).ok).toBe(true);
    }
    // «Atendido» cierra la sesión (lo que la captura de ZB no hizo): es lo que devenga P7.
    expect(await db.session.count({ where: { programId: plan.programId, completedAt: { not: null } } })).toBe(2);
    const looseId = await addPlanBooking(db, T, {
      patientId: plan.patientId,
      scheduledFor: new Date(Date.now() - 6 * DAY),
      copagoCents: LOOSE,
      status: "COMPLETED",
    });

    const tenant = await db.tenant.findUniqueOrThrow({
      where: { id: T.tenantId },
      select: { id: true, slug: true, name: true, vertical: true, publicEmail: true },
    });
    const acct = await loadPortalAccount({ tenantId: T.tenantId, patientId: plan.patientId, tenant, modules: new Set(["planes"]) });
    const p = acct.plans.find((x) => x.programId === plan.programId)!;

    // Tarjeta (P3): Pactado $ 30.000 / Pagado $ 0 / Falta pagar $ 30.000; lo atendido del plan, 2 cuotas.
    expect(p).toMatchObject({ agreed: { kind: "amount", cents: 6 * CUOTA }, collectedCents: 0, pendingCents: 2 * CUOTA, dueCents: 6 * CUOTA });
    // Arriba: el suelto + las 2 sesiones atendidas del plan (antes, en la captura, solo el suelto).
    expect(acct.totals.pendingCents).toBe(LOOSE + 2 * CUOTA);
    expect(acct.looseBookings.find((b) => b.id === looseId)).toMatchObject({ pending: true });

    // Paridad: el total es exactamente lo atendido de cada plan + los sueltos realizados impagos, y lo atendido de un
    // plan nunca supera lo que falta de ese plan (contra lo pactado, con lo que está en proceso).
    const looseRows = await db.booking.findMany({
      where: { tenantId: T.tenantId, patientId: plan.patientId, programId: null },
      select: { status: true, paymentStatus: true, copagoCents: true, onlineDepositCents: true, payment: { select: { status: true } } },
    });
    const loosePending = looseRows.reduce((a, b) => a + loosePendingCents(b), 0);
    expect(acct.totals.pendingCents).toBe(acct.plans.reduce((a, x) => a + x.pendingCents, 0) + loosePending);
    for (const x of acct.plans) {
      if (x.dueCents != null) expect(x.pendingCents).toBeLessThanOrEqual(x.dueCents + x.inProcessCents);
    }
  });
});

describe.skipIf(!RUN)("[PP-ZF3-1] ZB-1: la paleta del consultorio en el resultado y en «no disponibles»", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
    await db.tenant.update({ where: { id: T.tenantId }, data: { palette: "coral" } });
  });
  afterAll(async () => {
    await T?.cleanup();
    await db?.$disconnect();
  });

  it("`getPublicBookingStatus` de una reserva del turnero trae `palette`", async () => {
    const patientId = await addPatient(db, T, {});
    const { id } = await db.booking.create({
      data: {
        tenantId: T.tenantId,
        patientId,
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        durationMin: 45,
        status: "CONFIRMED",
        scheduledFor: new Date(Date.now() + 8 * DAY),
        idempotencyKey: `pub:${T.tenantId}:${randomUUID()}`,
      },
      select: { id: true },
    });
    expect(await getPublicBookingStatus(id)).toMatchObject({ bookingId: id, tenantSlug: T.slug, palette: "coral" });
  });

  it("turnero cerrado: el contacto de «Turnos online no disponibles» trae `palette`", async () => {
    await db.tenant.update({ where: { id: T.tenantId }, data: { publicBookingEnabled: false } });
    const page = await loadPublicBookingPage(T.slug);
    expect(page).toMatchObject({ state: "closed", contact: { palette: "coral" } });
  });
});
