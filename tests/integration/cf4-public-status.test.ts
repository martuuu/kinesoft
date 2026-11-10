/**
 * CF4 PUB (M1) · `getPublicBookingStatus` solo responde por reservas del turnero.
 *
 * Bug: el estado público (páginas `/booking/:id/{ok,failed,pending}` y `/api/booking/:id/status`) respondía por
 * CUALQUIER id de turno: con el id de un turno cargado por el staff devolvía iniciales, servicio, profesional y horario.
 * Ahora: id con forma de cuid → lectura; si no es una reserva del turnero (`isPublicReservation`: clave `pub:` + ficha),
 * null, igual que un id inexistente. Un id sin forma de cuid ni toca el rate limit ni la base.
 *
 * Función REAL contra Postgres; se mockean el rate limit (espía, para afirmar que no se consume) y el cliente de la
 * base solo para contar sentencias (`installQueryCounter`, mismos clientes con un listener).
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";

const rl = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@/lib/rate-limit", async (orig) => ({
  ...(await orig<typeof import("@/lib/rate-limit")>()),
  rateLimit: async () => {
    rl.calls++;
    return { ok: true, remaining: 99, retryAfterMs: 0 };
  },
}));
vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { getPublicBookingStatus } from "@/lib/public-booking-read-internal";
import { measure } from "@/tests/helpers/query-counter";
import { ownerClient, createEphemeralTenant, addPatient, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";

describe.skipIf(!RUN)("CF4 PUB · estado público solo de reservas del turnero", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let staffId: string;
  let publicId: string;

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
    const patientId = await addPatient(db, T, {});
    const base = {
      tenantId: T.tenantId,
      patientId,
      practitionerId: T.practitionerId,
      serviceId: T.serviceId,
      durationMin: 45,
      status: "CONFIRMED" as const,
    };
    // Turno del staff: clave UUID del modal (C-SV / optimistic lock), con ficha.
    staffId = (
      await db.booking.create({
        data: { ...base, scheduledFor: new Date(Date.now() + 7 * 86_400_000), idempotencyKey: randomUUID() },
        select: { id: true },
      })
    ).id;
    // Reserva del turnero: `pub:<tenant>:<uuid>` (submitPublicBooking), con ficha.
    publicId = (
      await db.booking.create({
        data: {
          ...base,
          scheduledFor: new Date(Date.now() + 8 * 86_400_000),
          idempotencyKey: `pub:${T.tenantId}:${randomUUID()}`,
        },
        select: { id: true },
      })
    ).id;
  });
  afterAll(async () => {
    await T?.cleanup();
    await db?.$disconnect();
  });
  beforeEach(() => {
    rl.calls = 0;
  });

  it("[CF4-PUB1] el id de un turno del staff responde null (como un id inexistente)", async () => {
    expect(staffId).toMatch(/^[a-z0-9]{20,40}$/);
    expect(await getPublicBookingStatus(staffId)).toBeNull();
    // El rate limit se sigue consumiendo con un id con forma válida (no distingue staff de inexistente).
    expect(rl.calls).toBe(1);
  });

  it("[CF4-PUB1b] una reserva del turnero sigue respondiendo (sin el switch del turnero)", async () => {
    const s = await getPublicBookingStatus(publicId);
    expect(s).toMatchObject({ bookingId: publicId, status: "CONFIRMED", tenantSlug: T.slug });
  });

  it("[CF4-PUB2] ids sin forma de cuid → null con 0 sentencias y sin consumir rate limit", async () => {
    for (const bad of ["../x", "a".repeat(200), randomUUID(), "", publicId.toUpperCase()]) {
      const { result, m } = await measure(() => getPublicBookingStatus(bad));
      expect(result, bad).toBeNull();
      expect(m.statements, bad).toBe(0);
    }
    expect(rl.calls).toBe(0);
  });
});
