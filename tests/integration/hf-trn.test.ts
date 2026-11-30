/**
 * HF-TRN (hotfix del 29-nov, pedido de Martin): pasaporte OPCIONAL en el turnero público (M42e `hf_pasaporte`).
 *
 * `submitPublicBooking` y `findPatientByEmailForPrefill` REALES contra Postgres, en el canal de servicio (sin Actor, como en
 * prod). Se mockea solo el rate-limit (el bucket in-memory por IP «unknown» cortaría a los 5 submits).
 *
 * Contrato:
 *   - Ficha NUEVA: el pasaporte tipeado se guarda en `Patient.passport` recortado y en mayúsculas (`normalizePassport`);
 *     vacío o ausente → NULL. Inválido (fuera del CHECK de M42e) → «Datos inválidos» con `fieldErrors.passport` y nada
 *     escrito (antes de abrir la tx: el CHECK de la base no llega a dispararse).
 *   - Ficha EXISTENTE (matcheó por DNI): el turnero no escribe la ficha (criterio H4, el mismo de la obra social y el
 *     contacto de emergencia): un pasaporte distinto del de la ficha, o una ficha sin pasaporte, va a la nota del turno
 *     («Pasaporte declarado online: …») para que el consultorio lo revise; el mismo pasaporte no agrega nota.
 *   - Prefill de «Para mí»: trae el pasaporte de la ficha.
 */
import { vi, describe, it, expect, beforeAll, afterAll } from "vitest";

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }),
}));

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { submitPublicBooking, listPublicSlots } from "@/lib/public-booking";
import { findPatientByEmailForPrefill } from "@/lib/public-booking-internal";
import type { SubmitPublicBookingInput } from "@/lib/public-booking-types";
import { PASSPORT_INVALID_COPY } from "@/lib/passport";
import { localToARIso, toARDateKey, toARDow } from "@/lib/datetime-ar";
import {
  ownerClient,
  createEphemeralTenant,
  addPatient,
  addService,
  sweepOrphanTestTenants,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";

function futureWeekday(): string {
  for (let d = 7; ; d++) {
    const key = toARDateKey(new Date(Date.now() + d * 86_400_000));
    if (toARDow(new Date(localToARIso(`${key}T12:00:00`))) !== 0) return key;
  }
}

describe.skipIf(!RUN)("HF-TRN · pasaporte en el turnero", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let svc: string;
  const DAY = futureWeekday();

  /** El paciente del request; `passport` viaja como lo manda el wizard (string, `""` = no lo dio). */
  type PatientIn = Partial<SubmitPublicBookingInput["patient"]> & { passport?: string };
  function input(slot: string, patient: PatientIn): SubmitPublicBookingInput {
    return {
      tenantSlug: T.slug,
      idempotencyKey: randomUUID(),
      practitionerId: T.practitionerId,
      serviceId: svc,
      scheduledFor: slot,
      patient: {
        firstName: "Ana",
        lastName: "Pérez",
        email: `ana-${randomUUID().slice(0, 8)}@test.local`,
        documentId: `4${Math.floor(Math.random() * 1e7).toString().padStart(7, "0")}`,
        title: "Lumbalgia",
        ...patient,
      } as SubmitPublicBookingInput["patient"],
    };
  }
  async function freeSlot(nth = 0): Promise<string> {
    const slots = await listPublicSlots({ tenantSlug: T.slug, practitionerId: T.practitionerId, serviceId: svc, date: DAY });
    const free = slots.filter((x) => x.available)[nth];
    if (!free) throw new Error("sin horarios libres en el día de prueba");
    return free.iso;
  }
  async function bookedPatient(bookingId: string) {
    return db.booking.findUniqueOrThrow({
      where: { id: bookingId },
      select: { notes: true, patient: { select: { id: true, passport: true } } },
    });
  }

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    T = await createEphemeralTenant(db);
    // Cupo alto: todos los casos reservan el mismo horario (el test no prueba la grilla).
    svc = await addService(db, T, { name: "Evaluación", durationMin: 60, priceCents: 0, maxConcurrent: 20 });
  });
  afterAll(async () => {
    await T?.cleanup();
    await db?.$disconnect();
  });

  it("[HF-TRN1] ficha nueva con pasaporte → Patient.passport recortado y en mayúsculas", async () => {
    const r = await submitPublicBooking(input(await freeSlot(), { passport: "  ab 123456 " }));
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) return;
    const b = await bookedPatient(r.data.bookingId);
    expect(b.patient?.passport).toBe("AB 123456");
    expect(b.notes ?? "").not.toContain("Pasaporte");
  });

  it("[HF-TRN2] sin pasaporte (ausente, \"\" o solo espacios) → NULL", async () => {
    const slot = await freeSlot();
    for (const passport of [undefined, "", "   "] as const) {
      const req = input(slot, passport === undefined ? {} : { passport });
      const r = await submitPublicBooking(req);
      expect(r.ok, JSON.stringify(r)).toBe(true);
      if (!r.ok) return;
      expect((await bookedPatient(r.data.bookingId)).patient?.passport).toBeNull();
    }
  });

  it("[HF-TRN3] pasaporte inválido → fieldErrors.passport y nada escrito", async () => {
    const slot = await freeSlot();
    const before = await db.patient.count({ where: { tenantId: T.tenantId } });
    for (const bad of ["A1", "AB*123", "-AB123", "A".repeat(31)]) {
      const r = await submitPublicBooking(input(slot, { passport: bad }));
      expect(r.ok, bad).toBe(false);
      if (r.ok) return;
      expect(r.error).toBe("Datos inválidos");
      // `flatten()` del SubmitSchema: el error del paciente viaja bajo `patient` (como la fecha de [CF-D1]).
      expect(JSON.stringify(r.fieldErrors)).toContain(PASSPORT_INVALID_COPY);
    }
    expect(await db.patient.count({ where: { tenantId: T.tenantId } })).toBe(before);
  });

  it("[HF-TRN4] DNI de una ficha CON pasaporte distinto → la ficha no se pisa y el tipeado va a la nota", async () => {
    const dni = `3${Math.floor(Math.random() * 1e7).toString().padStart(7, "0")}`;
    const id = await addPatient(db, T, { firstName: "Ana", lastName: "Pérez", documentId: dni });
    await db.patient.update({ where: { id }, data: { passport: "X1234567" } });
    const r = await submitPublicBooking(input(await freeSlot(), { documentId: dni, passport: "z999888" }));
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) return;
    const b = await bookedPatient(r.data.bookingId);
    expect(b.patient?.id).toBe(id);
    expect(b.patient?.passport).toBe("X1234567");
    expect(b.notes).toContain("Pasaporte declarado online: Z999888");
  });

  it("[HF-TRN5] DNI de una ficha SIN pasaporte → no se escribe (H4) y va a la nota; el mismo pasaporte no agrega nota", async () => {
    const dni = `3${Math.floor(Math.random() * 1e7).toString().padStart(7, "0")}`;
    const id = await addPatient(db, T, { firstName: "Ana", lastName: "Pérez", documentId: dni });
    const slot = await freeSlot();
    const r = await submitPublicBooking(input(slot, { documentId: dni, passport: "AB123456" }));
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) return;
    const b = await bookedPatient(r.data.bookingId);
    expect(b.patient?.id).toBe(id);
    expect(b.patient?.passport).toBeNull();
    expect(b.notes).toContain("Pasaporte declarado online: AB123456");

    await db.patient.update({ where: { id }, data: { passport: "AB123456" } });
    // Otro horario: el mismo paciente no puede tener dos turnos en el mismo instante.
    const same = await submitPublicBooking(input(await freeSlot(1), { documentId: dni, passport: " ab123456" }));
    expect(same.ok, JSON.stringify(same)).toBe(true);
    if (!same.ok) return;
    expect((await bookedPatient(same.data.bookingId)).notes ?? "").not.toContain("Pasaporte");
  });

  it("[HF-TRN6] el prefill de «Para mí» trae el pasaporte de la ficha («» sin pasaporte)", async () => {
    const email = `pref-${randomUUID().slice(0, 8)}@test.local`;
    const id = await addPatient(db, T, { email });
    await db.patient.update({ where: { id }, data: { passport: "AA-12.34" } });
    const pre = await findPatientByEmailForPrefill(email, { tenantId: T.tenantId });
    expect((pre as { passport?: string } | null)?.passport).toBe("AA-12.34");

    const email2 = `pref-${randomUUID().slice(0, 8)}@test.local`;
    await addPatient(db, T, { email: email2 });
    const pre2 = await findPatientByEmailForPrefill(email2, { tenantId: T.tenantId });
    expect((pre2 as { passport?: string } | null)?.passport).toBe("");
  });
});
