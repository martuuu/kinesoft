/**
 * [PP-W2F17] PAY · P2002 del pago de un turno desde el portal (fixer de PP-W2, bajo del revisor).
 *
 * Por qué: `startPortalBookingPayment` decidía qué hacer con un P2002 leyendo `e.meta.target`. Con el rol `kinesoft_app`
 * (y el adapter) `meta.target` llega null, así que TODO P2002 caía en «Hay otro pago de este turno en marcha»: también el
 * doble envío de la MISMA hoja, que tenía que devolver el mismo cobro. Ahora se re-lee por la key de la hoja: si la fila
 * está (misma ficha, turno y creador) es el replay; si no, `busy`.
 *
 * El P2002 no se puede provocar de verdad (el `FOR UPDATE` del turno serializa las dos hojas y la segunda ve la fila en
 * el replay de la tx), así que se simula lo único externo: `runWithRls` corre la tx REAL y, con la bandera puesta, tira
 * un P2002 sin `meta` (como lo ve `kinesoft_app`) después del commit (la fila quedó) o antes de correrla (no quedó nada).
 * Símbolo real contra Postgres en los 3 roles; la red de Mercado Pago es el fake.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";

const flag = vi.hoisted(() => ({ mode: null as null | "after" | "before" }));
vi.mock("@/lib/rls", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rls")>();
  const p2002 = () =>
    new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "test" });
  return {
    ...actual,
    runWithRls: (async (...args: Parameters<typeof actual.runWithRls>) => {
      const mode = flag.mode;
      flag.mode = null; // una sola vez: la re-lectura posterior va por el camino real
      if (mode === "before") throw p2002();
      const out = await actual.runWithRls(...args);
      if (mode === "after") throw p2002();
      return out;
    }) as typeof actual.runWithRls,
  };
});

import { startPortalBookingPayment, PORTAL_GUEST_CREATOR } from "@/lib/portal-payments-internal";
import { makeBookingManageCookie } from "@/lib/booking-manage-token";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { ownerClient, createEphemeralTenant, addPatient, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { connectFakeAccount, installFakeMp, setPaymentPolicy, type InstalledFakeMp } from "@/tests/helpers/mp-connect-fake";

const RUN = process.env.INTEGRATION === "1";
const DAY = 86_400_000;

describe.skipIf(!RUN)("[PP-W2F17] PAY: un P2002 se resuelve re-leyendo por la key de la hoja", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let fake: InstalledFakeMp;
  let patientId = "";
  let slot = 0;

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
    patientId = await addPatient(db, T, { assignedPractitionerId: T.practitionerId });
    fake = installFakeMp();
    await connectFakeAccount(db, T, { practitionerId: T.practitionerId });
  }, 60_000);
  afterAll(async () => {
    fake?.uninstall();
    await T?.cleanup();
    await db?.$disconnect();
  });
  beforeEach(async () => {
    flag.mode = null;
    __rateLimitInternals.reset();
    process.env.MP_CONNECT_MODE = "fake";
    await setPaymentPolicy(db, T.tenantId, { mode: "OPTIONAL", chargeKind: "FIXED", fixedCents: 500_000, useClinicAccount: false });
  });

  async function guestBooking() {
    slot += 1;
    const b = await db.booking.create({
      data: {
        tenantId: T.tenantId,
        patientId,
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        scheduledFor: new Date(Date.now() + 3 * DAY + slot * 3_600_000),
        durationMin: 45,
        status: "CONFIRMED",
        paymentStatus: "UNPAID",
        copagoCents: 2_000_000,
        idempotencyKey: randomUUID(),
      },
      select: { id: true, scheduledFor: true },
    });
    const c = makeBookingManageCookie({ bookingId: b.id, patientId, tenantId: T.tenantId, scheduledFor: b.scheduledFor })!;
    return { id: b.id, who: { kind: "guest" as const, cookie: c.value } };
  }

  it("P2002 con la fila de ESTA hoja ya escrita → replay: el mismo cobro, una sola fila", async () => {
    const b = await guestBooking();
    const sheetUuid = randomUUID();
    flag.mode = "after";
    const r = await startPortalBookingPayment(b.who, { bookingId: b.id, purpose: "DEPOSIT", sheetUuid });
    expect(r).toMatchObject({ ok: true });
    const rows = await db.onlineCharge.findMany({ where: { tenantId: T.tenantId, bookingId: b.id, origin: "LINK" } });
    expect(rows).toHaveLength(1);
    expect(rows[0].createdByUserId).toBe(PORTAL_GUEST_CREATOR);
    if (r.ok) expect(r.chargeId).toBe(rows[0].id);
  });

  it("P2002 sin fila de esta hoja (otro índice) → «busy», sin filas", async () => {
    const b = await guestBooking();
    flag.mode = "before";
    expect(await startPortalBookingPayment(b.who, { bookingId: b.id, purpose: "DEPOSIT", sheetUuid: randomUUID() })).toMatchObject({
      ok: false,
      reason: "busy",
    });
    expect(await db.onlineCharge.count({ where: { tenantId: T.tenantId, bookingId: b.id } })).toBe(0);
  });
});
