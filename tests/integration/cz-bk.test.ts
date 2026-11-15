/**
 * [CZ-BK1..8] · CZ (cierre del Bloque C, W1, sesión CZ-BK). Contrato literal del §35.4 (f):
 *
 *   - **ZA-5:** «suma `paymentStatus` y los campos C-AS2 a las selects que ya existen (`bookings-core.ts:1774`,
 *     `lib/bookings.ts:1976`) y pasa `copagoCollected` a `prepareBookingFeeStepInTx`. +0 sentencias.» El texto de la
 *     línea es de CZ-$ (`BOOKING_FEE_COPY.promptCopago` = «El copago ya está cobrado.», al final de `FeePrompt.line`).
 *   - **Servicio archivado (BC4 ZA-8):** «`listAvailableSlots` y `suggestNextFreeSlot` rechazan un servicio archivado
 *     salvo que venga `bookingId` de un turno del consultorio con ese mismo `serviceId` (reprogramar).»
 *
 * Actions reales contra Postgres en los 3 roles (`test:integration`, `:owner`, `:service`). Se mockean la sesión
 * (integration-setup / `asUser`) y, para contar sentencias, el cliente de `@/lib/db` (query-counter). Fixtures con el
 * owner (molde `aus-bk` / `availability-actions`); la multa se siembra por SQL.
 */
import { vi, describe, it, expect, beforeAll, afterAll } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { markReceptionAction, setBookingStatus } from "@/lib/bookings";
import { suggestNextFreeSlot } from "@/lib/bookings-core";
import { listAvailableSlots } from "@/lib/availability-actions";
import { ARCHIVE_COPY } from "@/lib/archive-types";
import { BOOKING_FEE_COPY } from "@/lib/booking-fees-types";
import { measure } from "@/tests/helpers/query-counter";
import { addPatient, addPractitioner, createEphemeralTenant, ownerClient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";

const RUN = process.env.INTEGRATION === "1";
const HOUR = 3_600_000;
const FEE = 4_000_00;
/** Martes lejos de «hoy»: la grilla y el «próximo libre» no dependen del reloj (horario del consultorio lun-sáb). */
const TUE = "2027-03-09";
const COPAGO_LINE = "El copago ya está cobrado.";

describe.skipIf(!RUN)("[CZ-BK] línea del copago en la pregunta de la multa y servicio archivado solo para reprogramar", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let O: EphemeralTenant; // otro consultorio (IDOR)
  let assistant: { userId: string; practitionerId: string };
  let pat: string;
  let archived: string; // servicio archivado de T
  let live2: string; // otro servicio vivo de T
  let slot = 0;

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
    O = await createEphemeralTenant(db);
    assistant = await addPractitioner(db, T, "ASSISTANT");
    pat = await addPatient(db, T, { firstName: "Ana", lastName: "Pérez" });
    // Multa del consultorio: fija, por ausente, sin MP (la suite mira la pregunta, no el link).
    await db.$executeRawUnsafe(
      `INSERT INTO "AbsenceFeeRule" (id, "tenantId", "practitionerId", active, "amountKind", "fixedCents", "percentBps",
         "onNoShow", "onLateCancel", "chargeViaMp", "effectiveFrom", "effectiveTo", "createdByUserId")
       VALUES ($1, $2, NULL, true, 'FIXED', $3, NULL, true, true, false, '2026-01-01 00:00:00'::timestamp, NULL, $4)`,
      `czbk-rule-${uniqueSuffix()}`,
      T.tenantId,
      FEE,
      T.userId
    );
    archived = (
      await db.service.create({
        data: { tenantId: T.tenantId, practitionerId: null, name: "Drenaje", durationMin: 30, priceCents: 1000 },
      })
    ).id;
    live2 = (
      await db.service.create({
        data: { tenantId: T.tenantId, practitionerId: null, name: "Gimnasio", durationMin: 30, priceCents: 1000 },
      })
    ).id;
  });

  afterAll(async () => {
    await T?.cleanup();
    await O?.cleanup();
    await db?.$disconnect();
  });

  /** Turno CONFIRMED de hace 1 h (se puede marcar Ausente) con el copago en el estado pedido. */
  async function seedClosable(copago: "unpaid" | "manual" | "online") {
    slot += 1;
    return db.booking.create({
      data: {
        tenantId: T.tenantId,
        patientId: pat,
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        scheduledFor: new Date(Date.now() - HOUR + slot * 60_000),
        durationMin: 45,
        status: "CONFIRMED",
        idempotencyKey: randomUUID(),
        copagoCents: 2_000_00,
        ...(copago === "manual"
          ? { paymentStatus: "PAID", copagoPaymentMethod: "CASH", copagoCollectedById: T.userId, copagoPaidAt: new Date() }
          : copago === "online"
            ? // Lo que deja el webhook de un FULL (T5, `mark-paid`): MERCADO_PAGO sin quién cobró.
              { paymentStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO", copagoCollectedById: null, copagoPaidAt: new Date() }
            : {}),
      },
    });
  }
  async function seedOn(serviceId: string, tenant: EphemeralTenant = T) {
    slot += 1;
    return db.booking.create({
      data: {
        tenantId: tenant.tenantId,
        patientId: null,
        guestName: "Invitada",
        practitionerId: tenant.practitionerId,
        serviceId,
        scheduledFor: new Date(`${TUE}T10:00:00-03:00`),
        durationMin: 30,
        status: "CONFIRMED",
        idempotencyKey: randomUUID(),
      },
    });
  }
  const v = (d: Date) => d.toISOString();
  const archive = (id: string) => db.service.update({ where: { id }, data: { archivedAt: new Date(), archivedByUserId: T.userId } });

  // ── ZA-5: la línea del copago ───────────────────────────────────────────────────────────────────────────────────

  it("[CZ-BK1] drawer: Ausente con el copago cobrado A MANO → la pregunta suma «El copago ya está cobrado.»", async () => {
    expect(BOOKING_FEE_COPY.promptCopago).toBe(COPAGO_LINE);
    const b = await seedClosable("manual");
    asUser(T.userId);
    const r = await setBookingStatus(b.id, "NO_SHOW", v(b.updatedAt));
    expect(r).toMatchObject({ ok: false, feePrompt: { kind: "NO_SHOW", quoteCents: FEE } });
    const line = (r as { feePrompt: { line: string } }).feePrompt.line;
    expect(line.endsWith(COPAGO_LINE)).toBe(true);
    // Sin escribir: la pregunta sale antes de la primera escritura (C-AUS3).
    expect(await db.booking.findUniqueOrThrow({ where: { id: b.id } })).toMatchObject({ status: "CONFIRMED", updatedAt: b.updatedAt });
  });

  it("[CZ-BK2] drawer: sin cobrar o pagado ONLINE (FULL de MP, sin quién cobró) → la línea de siempre, sin la del copago", async () => {
    asUser(T.userId);
    for (const kind of ["unpaid", "online"] as const) {
      const b = await seedClosable(kind);
      const r = await setBookingStatus(b.id, "NO_SHOW", v(b.updatedAt));
      expect(r).toMatchObject({ ok: false, feePrompt: { kind: "NO_SHOW" } });
      expect((r as { feePrompt: { line: string } }).feePrompt.line).not.toContain(COPAGO_LINE);
    }
  });

  it("[CZ-BK3] Recepción «Ausente»: misma regla (manual → con la línea; sin cobrar → sin ella)", async () => {
    asUser(assistant.userId);
    const manual = await seedClosable("manual");
    const q1 = await markReceptionAction(manual.id, "ausente", v(manual.updatedAt));
    expect(q1).toMatchObject({ ok: false, feePrompt: { kind: "NO_SHOW" } });
    expect((q1 as { feePrompt: { line: string } }).feePrompt.line.endsWith(COPAGO_LINE)).toBe(true);
    const unpaid = await seedClosable("unpaid");
    const q2 = await markReceptionAction(unpaid.id, "ausente", v(unpaid.updatedAt));
    expect((q2 as { feePrompt: { line: string } }).feePrompt.line).not.toContain(COPAGO_LINE);
  });

  it("[CZ-BK4] +0 sentencias: la pregunta con la línea del copago cuesta lo mismo que sin ella (drawer y Recepción)", async () => {
    asUser(T.userId);
    const a = await seedClosable("unpaid");
    const b = await seedClosable("manual");
    const ma = await measure(() => setBookingStatus(a.id, "NO_SHOW", v(a.updatedAt)));
    const mb = await measure(() => setBookingStatus(b.id, "NO_SHOW", v(b.updatedAt)));
    expect(mb.result).toMatchObject({ ok: false, feePrompt: { kind: "NO_SHOW" } });
    expect(mb.m.statements).toBe(ma.m.statements);
    asUser(assistant.userId);
    const c = await seedClosable("unpaid");
    const d = await seedClosable("manual");
    const mc = await measure(() => markReceptionAction(c.id, "ausente", v(c.updatedAt)));
    const md = await measure(() => markReceptionAction(d.id, "ausente", v(d.updatedAt)));
    expect(md.result).toMatchObject({ ok: false, feePrompt: { kind: "NO_SHOW" } });
    expect(md.m.statements).toBe(mc.m.statements);
  });

  // ── Servicio archivado: solo para reprogramar ───────────────────────────────────────────────────────────────────

  it("[CZ-BK5] listAvailableSlots: servicio archivado sin turno → `serviceArchived` (profesional y «cualquiera»); vivo, igual que antes", async () => {
    const svc = (
      await db.service.create({ data: { tenantId: T.tenantId, practitionerId: null, name: "Masaje", durationMin: 30, priceCents: 1000 } })
    ).id;
    asUser(T.userId);
    const before = await listAvailableSlots({ practitionerId: T.practitionerId, serviceId: svc, dayKey: TUE });
    expect(before.ok).toBe(true);
    await archive(svc);
    expect(await listAvailableSlots({ practitionerId: T.practitionerId, serviceId: svc, dayKey: TUE })).toEqual({
      ok: false,
      error: ARCHIVE_COPY.serviceArchived,
    });
    expect(await listAvailableSlots({ practitionerId: "any", serviceId: svc, dayKey: TUE })).toEqual({
      ok: false,
      error: ARCHIVE_COPY.serviceArchived,
    });
    // "" = sin turno (lo que manda un form vacío): mismo rechazo.
    expect(await listAvailableSlots({ practitionerId: T.practitionerId, serviceId: svc, dayKey: TUE, bookingId: "" })).toEqual({
      ok: false,
      error: ARCHIVE_COPY.serviceArchived,
    });
    // Un vivo no cambia (ni con un `bookingId` de otro servicio: la clave solo importa si el servicio está archivado).
    const other = await seedOn(archived);
    const live = await listAvailableSlots({ practitionerId: T.practitionerId, serviceId: live2, dayKey: TUE, bookingId: other.id });
    expect(live.ok).toBe(true);
  });

  it("[CZ-BK6] listAvailableSlots: con el turno a reprogramar (del consultorio y con ESE servicio) → responde la grilla", async () => {
    await archive(archived);
    const own = await seedOn(archived);
    asUser(T.userId);
    const r = await listAvailableSlots({ practitionerId: T.practitionerId, serviceId: archived, dayKey: TUE, bookingId: own.id });
    expect(r.ok).toBe(true);
    if (r.ok && r.data.mode === "practitioner") {
      expect(r.data.serviceId).toBe(archived);
      expect(r.data.slots.length).toBeGreaterThan(0);
    } else throw new Error("se esperaba la grilla de un profesional");
  });

  it("[CZ-BK7] listAvailableSlots: turno de OTRO servicio, de otro consultorio o inexistente → no abre el archivado", async () => {
    await archive(archived);
    const otherService = await seedOn(live2);
    const foreign = await seedOn(O.serviceId, O);
    asUser(T.userId);
    for (const bookingId of [otherService.id, foreign.id, `nope-${uniqueSuffix()}`]) {
      expect(await listAvailableSlots({ practitionerId: T.practitionerId, serviceId: archived, dayKey: TUE, bookingId })).toEqual({
        ok: false,
        error: ARCHIVE_COPY.serviceArchived,
      });
    }
  });

  it("[CZ-BK8] suggestNextFreeSlot: archivado → null salvo reprogramando un turno propio con ese servicio; vivo, como antes", async () => {
    await archive(archived);
    const own = await seedOn(archived);
    const otherService = await seedOn(live2);
    const foreign = await seedOn(O.serviceId, O);
    const base = {
      practitionerId: T.practitionerId,
      from: new Date(`${TUE}T09:00:00-03:00`),
      durationMin: 30,
      cap: null,
    };
    expect(await suggestNextFreeSlot(T.tenantId, { ...base, serviceId: archived })).toBeNull();
    expect(await suggestNextFreeSlot(T.tenantId, { ...base, serviceId: archived, excludeBookingId: otherService.id })).toBeNull();
    expect(await suggestNextFreeSlot(T.tenantId, { ...base, serviceId: archived, excludeBookingId: foreign.id })).toBeNull();
    expect(typeof (await suggestNextFreeSlot(T.tenantId, { ...base, serviceId: archived, excludeBookingId: own.id }))).toBe("string");
    // Vivo: con y sin turno, sugiere (el alta de un servicio vivo no cambia).
    expect(typeof (await suggestNextFreeSlot(T.tenantId, { ...base, serviceId: live2 }))).toBe("string");
    expect(typeof (await suggestNextFreeSlot(T.tenantId, { ...base, serviceId: live2, excludeBookingId: otherService.id }))).toBe("string");
  });
});
