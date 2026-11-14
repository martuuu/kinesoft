/**
 * [AUS-PORT1..4] · BC3 AUS-PORT (W2): el portal y el link de gestión con la política EFECTIVA del profesional del turno
 * (C-AUS1, decisión 33, D-AUS-5/13) y el aviso de C-AUS10. Lo de cancelar tarde (whatsapp / «Cancelar igual» / cargo) es
 * `[AUS-PT1..10]` (`aus-pt.test.ts`); acá: plazos de cancelar y reprogramar por profesional en la decisión y en el
 * detalle, «¿hay cobro online?» del consultorio con la seña por profesional (`loadPortalClinicContext`, ≤ 3 sentencias) y
 * `policyNotice` en el detalle del invitado.
 *
 * Símbolos reales contra Postgres en los 3 roles (sin red: sin cobros ni Mercado Pago).
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { runWithRls } from "@/lib/rls";
import { readPortalCancelDecision } from "@/lib/portal-booking-cancel-internal";
import { getGuestBookingDetail } from "@/lib/portal-bookings-internal";
import { loadPortalClinicContext } from "@/lib/portal-identity-internal";
import { makeBookingManageCookie } from "@/lib/booking-manage-token";
import { measure } from "@/tests/helpers/query-counter";
import { asAnonymous } from "@/tests/helpers/actor";
import {
  addPatient,
  addPractitioner,
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const MIN = 60_000;
const HOUR = 60 * MIN;
const T_OUT = 120_000;

describe.skipIf(!RUN)("[AUS-PORT] portal y link de gestión con la política del profesional (C-AUS1 / C-AUS10)", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let slot = 0;

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
  }, T_OUT);
  afterAll(async () => {
    await db?.$disconnect();
  });
  beforeEach(async () => {
    T = await createEphemeralTenant(db);
    asAnonymous();
  }, T_OUT);
  afterEach(async () => {
    await T?.cleanup();
  }, T_OUT);

  async function override(practitionerId: string, o: { cancel?: number | null; reschedule?: number | null; depositMode?: string | null }) {
    await db.$executeRawUnsafe(
      `INSERT INTO "PractitionerBookingPolicy" ("practitionerId", "tenantId", "cancelMinMinutes", "rescheduleMinMinutes",
         "depositMode", "depositKind", "depositFixedCents", "depositPercentBps", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, NULL, now())`,
      practitionerId,
      T.tenantId,
      o.cancel ?? null,
      o.reschedule ?? null,
      o.depositMode ?? null,
      // CHECK de M33: con modo, el tipo va siempre (OFF = COPAGO sin monto); sin modo, nada.
      o.depositMode ? (o.depositMode === "OFF" ? "COPAGO" : "FIXED") : null,
      o.depositMode && o.depositMode !== "OFF" ? 1000_00 : null
    );
  }
  async function booking(practitionerId: string, inMs: number) {
    slot += 1;
    const patientId = await addPatient(db, T);
    const b = await db.booking.create({
      data: {
        tenantId: T.tenantId,
        practitionerId,
        serviceId: T.serviceId,
        patientId,
        scheduledFor: new Date(Date.now() + inMs + slot * MIN),
        durationMin: 45,
        status: "CONFIRMED",
        idempotencyKey: `test-${randomUUID()}`,
      },
      select: { id: true, scheduledFor: true },
    });
    return { bookingId: b.id, patientId, scheduledFor: b.scheduledFor };
  }
  const decide = (f: { bookingId: string; patientId: string; scheduledFor: Date }) =>
    runWithRls(T.tenantId, (tx) =>
      readPortalCancelDecision(tx, {
        tenantId: T.tenantId,
        bookingId: f.bookingId,
        who: { tenantId: T.tenantId, patientId: f.patientId, userId: null, via: "guest", cookieScheduledForMs: f.scheduledFor.getTime() },
      })
    );
  const guestDetail = (f: { bookingId: string; patientId: string; scheduledFor: Date }) => {
    const c = makeBookingManageCookie({ bookingId: f.bookingId, patientId: f.patientId, tenantId: T.tenantId, scheduledFor: f.scheduledFor });
    if (!c) throw new Error("sin cookie");
    return getGuestBookingDetail(f.bookingId, c.value);
  };

  it("[AUS-PORT1] cancelar con el plazo del profesional: el que achica el plazo deja cancelar a 5 h, el que hereda no; el detalle lo dice", async () => {
    await db.tenant.update({ where: { id: T.tenantId }, data: { portalCancelMinMinutes: 24 * 60, portalRescheduleMinMinutes: 12 * 60 } });
    const other = await addPractitioner(db, T);
    await override(other.practitionerId, { cancel: 2 * 60, reschedule: 60 });
    const inherits = await booking(T.practitionerId, 5 * HOUR);
    const own = await booking(other.practitionerId, 5 * HOUR);
    expect(await decide(inherits)).toMatchObject({ mode: "whatsapp", reason: "late" });
    expect(await decide(own)).toMatchObject({ mode: "cancel", reason: "in-window" });
    const d = await guestDetail(own);
    expect(d?.clinic.windows).toEqual({ cancelMinMinutes: 120, rescheduleMinMinutes: 60 });
    expect(d?.booking.selfService.reschedule).toMatchObject({ kind: "allowed" });
    const di = await guestDetail(inherits);
    expect(di?.clinic.windows).toEqual({ cancelMinMinutes: 24 * 60, rescheduleMinMinutes: 12 * 60 });
    // Reprogramar con el plazo heredado (12 h) a 5 h: fuera de plazo.
    expect(di?.booking.selfService.reschedule).toMatchObject({ kind: "contact", reason: "out-of-window" });
  }, T_OUT);

  it("[AUS-PORT2] D-AUS-13: con el consultorio en NULL, el plazo del profesional prende su autogestión (y solo la suya)", async () => {
    const other = await addPractitioner(db, T);
    await override(other.practitionerId, { cancel: 24 * 60, reschedule: 12 * 60 });
    const off = await booking(T.practitionerId, 3 * 24 * HOUR);
    const on = await booking(other.practitionerId, 3 * 24 * HOUR);
    expect(await decide(off)).toEqual({ mode: "contact", reason: "window-off", blockers: [] });
    expect(await decide(on)).toMatchObject({ mode: "cancel", reason: "in-window" });
    const d = await guestDetail(on);
    expect(d?.booking.selfService.reschedule).toMatchObject({ kind: "allowed" });
    expect((await guestDetail(off))?.booking.selfService.reschedule).toMatchObject({ kind: "contact", reason: "window-off" });
  }, T_OUT);

  it("[AUS-PORT3] «¿hay cobro online?» con la seña por profesional: consultorio OFF + uno REQUIRED cobra; todos en OFF propio no; ≤ 3 sentencias", async () => {
    const other = await addPractitioner(db, T);
    const ctx0 = await loadPortalClinicContext(T.tenantId);
    expect(ctx0?.payments.policyMode).toBe("OFF");
    await override(other.practitionerId, { depositMode: "REQUIRED" });
    const m = await measure(() => loadPortalClinicContext(T.tenantId));
    expect(m.result?.payments.policyMode).toBe("REQUIRED");
    expect(m.m.statements).toBeLessThanOrEqual(3);
    // El consultorio cobra (OPTIONAL) pero cada profesional se lo apagó: nadie cobra.
    await db.bookingPaymentPolicy.upsert({
      where: { tenantId: T.tenantId },
      create: { tenantId: T.tenantId, mode: "OPTIONAL", chargeKind: "FIXED", fixedCents: 1000_00, updatedByUserId: T.userId },
      update: { mode: "OPTIONAL", chargeKind: "FIXED", fixedCents: 1000_00 },
    });
    await db.practitionerBookingPolicy.update({ where: { practitionerId: other.practitionerId }, data: { depositMode: "OFF", depositKind: "COPAGO", depositFixedCents: null } });
    await override(T.practitionerId, { depositMode: "OFF" });
    expect((await loadPortalClinicContext(T.tenantId))?.payments.policyMode).toBe("OFF");
    // Uno vuelve a heredar: cobra con el modo del consultorio.
    await db.practitionerBookingPolicy.delete({ where: { practitionerId: T.practitionerId } });
    expect((await loadPortalClinicContext(T.tenantId))?.payments.policyMode).toBe("OPTIONAL");
  }, T_OUT);

  it("[AUS-PORT4] C-AUS10: el detalle (y el link de gestión) trae la política del profesional en el copy único; cerrado → null", async () => {
    await db.tenant.update({ where: { id: T.tenantId }, data: { portalCancelMinMinutes: 24 * 60 } });
    const other = await addPractitioner(db, T);
    await override(other.practitionerId, { cancel: 48 * 60 });
    const f = await booking(other.practitionerId, 5 * 24 * HOUR);
    const d = await guestDetail(f);
    expect(d?.booking.policyNotice?.[0]).toMatch(/48 h/);
    expect(JSON.stringify(d?.booking.policyNotice)).not.toMatch(/24 h/);
    await db.booking.update({ where: { id: f.bookingId }, data: { status: "COMPLETED" } });
    expect((await guestDetail(f))?.booking.policyNotice).toBeNull();
  }, T_OUT);
});
