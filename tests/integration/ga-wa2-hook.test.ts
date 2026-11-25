/**
 * GA · WA2-HOOK (W2a, `wip-20/ga-wa2-design.md` §B: C-WA2-1, «Cancelación (B3)», D-WA2-1, D-WA2-7, D-WA2-8) · El hook
 * de WhatsApp de los turnos con remitente POR TURNO y aviso de cancelación.
 *
 *   - Remitente (D-WA2-1): la cuenta del consultorio si está ACTIVE en el modo vigente; si no, la del profesional del
 *     turno; sin segunda caída. La fila de la cola queda con el `accountId` elegido y sale por SU número.
 *   - Cancelación (B3): solo la que hizo el equipo (`by.userId`, `cancelSource` STAFF/BLOCK/PLAN), de un turno futuro que
 *     el paciente conocía (aviso SENT/DELIVERED/READ de ese turno, o creado antes de `max(now − 2 h, connectedAt)`).
 *     `bx:<id>:<epoch>` con `cs_turno_cancelado_v1`; un plan o serie cancelado entero = UN `bxs:` con `seriesCount`.
 *   - B4 (D-WA2-8 para cambios): el turno cancelado con aviso encolado no recibe además el mail del consultorio.
 *   - Camino caliente: con `off`, 0 sentencias; con el modo prendido, una cancelación que no puede avisar (el paciente,
 *     sin `by`) no lee nada y una del equipo que no corresponde lee SOLO el turno.
 *
 * Por las actions REALES (createBooking, setBookingStatus, archiveBooking, changePlanStatus con getActor real) y el
 * simulador de Meta. Reemplazados: la red (Meta falso), el rate limit in-memory, el transporte del mail y el conteo de
 * sentencias (`installQueryCounter`). Corre en los dos roles.
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }),
}));
vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { archiveBooking, createBooking, setBookingStatus } from "@/lib/bookings";
import { changePlanStatus } from "@/lib/plans-lifecycle";
import { afterBookingsCommitted, type BookingChangeRef } from "@/lib/booking-events-internal";
import { __resetWaHookBreakerForTests, runWhatsAppBookingHook } from "@/lib/whatsapp/booking-hook-internal";
import { __setEmailTransportForTests, type SendEmailInput, type SendEmailResult } from "@/lib/email";
import { localToARIso } from "@/lib/datetime-ar";
import { WA_CONSENT_VERSION } from "@/lib/whatsapp/types";
import { measure } from "@/tests/helpers/query-counter";
import { ownerClient, createEphemeralTenant, addPatient, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { createPlan, addPlanBooking } from "@/tests/helpers/plan-factory";
import { asUser } from "@/tests/helpers/actor";
import {
  installFakeGraph,
  connectFakeWhatsApp,
  fakeGraphMessages,
  type FakeWhatsAppAccount,
  type InstalledFakeGraph,
} from "@/tests/helpers/whatsapp-fake";

const RUN = process.env.INTEGRATION === "1";
const DAY = 86_400_000;
const FORCE = { allowOverbooking: true, allowPatientOverlap: true, allowOutOfHours: true, allowBlocked: true, allowRoomConflict: true };
const epoch = (d: Date) => Math.floor(d.getTime() / 1000);

const recorded = () =>
  ((globalThis as unknown as { __kineQueryRecorder: { events: { query: string }[] } }).__kineQueryRecorder.events ?? []).map((e) => e.query);

function uniquePhone(): string {
  const n = String(Math.floor(Math.random() * 1e6)).padStart(6, "0");
  return `+54911${n}9${String(Math.floor(Math.random() * 9))}`;
}

/** Un instante futuro redondo (AR), distinto por llamada. */
let slot = 0;
function future(days = 5): Date {
  slot += 1;
  const d = new Date(Date.now() + (days + slot) * DAY);
  return new Date(localToARIso(`${d.toISOString().slice(0, 10)}T10:00:00`));
}

const mail = {
  sent: [] as SendEmailInput[],
  transport: async (i: SendEmailInput): Promise<SendEmailResult> => {
    mail.sent.push(i);
    return { ok: true, transport: "resend", providerId: `re_${mail.sent.length}` };
  },
};

describe.skipIf(!RUN)("[GA-WA2-HOOK] remitente por turno y aviso de cancelación", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let fake: InstalledFakeGraph;

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
  });
  afterAll(async () => {
    await T?.cleanup();
    await db?.$disconnect();
  });
  beforeEach(async () => {
    __resetWaHookBreakerForTests();
    fake = installFakeGraph();
    asUser(T.userId);
    mail.sent.length = 0;
    __setEmailTransportForTests(mail.transport);
    await db.whatsAppMessage.deleteMany({ where: { tenantId: T.tenantId } });
    await db.whatsAppTemplate.deleteMany({ where: { tenantId: T.tenantId } });
    await db.whatsAppCredential.deleteMany({ where: { tenantId: T.tenantId } });
    await db.whatsAppAccount.deleteMany({ where: { tenantId: T.tenantId } });
  });
  afterEach(() => {
    __setEmailTransportForTests(null);
    fake.uninstall();
    vi.unstubAllEnvs();
  });

  async function consentedPatient(o: { email?: string; consent?: boolean } = {}) {
    const phone = uniquePhone();
    const patientId = await addPatient(db, T, { firstName: "Martina", lastName: "Gómez", phone, ...(o.email ? { email: o.email } : {}) });
    if (o.consent !== false) {
      await db.patient.update({
        where: { id: patientId },
        data: { waConsent: "GRANTED", waConsentAt: new Date(), waConsentSource: "STAFF", waConsentVersion: WA_CONSENT_VERSION, waPhoneE164: phone },
      });
    }
    return { patientId, phone };
  }

  const messages = () => db.whatsAppMessage.findMany({ where: { tenantId: T.tenantId }, orderBy: { createdAt: "asc" } });

  async function book(patientId: string, at: Date) {
    const r = await createBooking({
      patientId,
      serviceId: T.serviceId,
      practitionerId: T.practitionerId,
      scheduledFor: at.toISOString(),
      durationMin: 45,
      idempotencyKey: randomUUID(),
      ...FORCE,
    });
    expect(r).toMatchObject({ ok: true });
    return db.booking.findFirstOrThrow({ where: { tenantId: T.tenantId, patientId, scheduledFor: at } });
  }

  /** Turno viejo (creado hace 3 días, antes de conectar): el paciente lo conocía por otro lado. */
  async function oldBooking(patientId: string, at: Date, o: { idempotencyKey?: string } = {}) {
    return db.booking.create({
      data: {
        tenantId: T.tenantId, practitionerId: T.practitionerId, serviceId: T.serviceId, patientId, scheduledFor: at,
        durationMin: 45, status: "CONFIRMED", idempotencyKey: o.idempotencyKey ?? `test-${randomUUID()}`,
        createdAt: new Date(Date.now() - 3 * DAY),
      },
    });
  }

  const cancelRef = (b: { id: string; practitionerId: string; scheduledFor: Date }): BookingChangeRef => ({
    bookingId: b.id,
    practitionerId: b.practitionerId,
    scheduledFor: b.scheduledFor,
    notify: "cancelled",
  });
  const STAFF = () => ({ userId: T.userId, practitionerId: T.practitionerId });

  // ── Remitente (D-WA2-1) ─────────────────────────────────────────────────────────────────────────────────────────

  it("[GA-WA2-HOOK1] consultorio sin cuenta y profesional con la suya → el «agendado» sale con la cuenta del profesional", async () => {
    const pro = await connectFakeWhatsApp(db, T, { practitionerId: T.practitionerId });
    const { patientId } = await consentedPatient();
    const b = await book(patientId, future());
    const [m] = await messages();
    expect(m).toMatchObject({ kind: "BOOKING_CREATED", idempotencyKey: `bc:${b.id}`, accountId: pro.accountId, status: "SENT" });
    expect(fakeGraphMessages().map((x) => x.phoneNumberId)).toEqual([pro.phoneNumberId]);
  });

  it("[GA-WA2-HOOK2] consultorio ACTIVE y profesional ACTIVE → gana el consultorio", async () => {
    const clinic = await connectFakeWhatsApp(db, T);
    await connectFakeWhatsApp(db, T, { practitionerId: T.practitionerId });
    const { patientId } = await consentedPatient();
    await book(patientId, future());
    const ms = await messages();
    expect(ms.map((m) => [m.kind, m.accountId])).toEqual([["BOOKING_CREATED", clinic.accountId]]);
    expect(fakeGraphMessages().map((x) => x.phoneNumberId)).toEqual([clinic.phoneNumberId]);
  });

  it("[GA-WA2-HOOK3] consultorio en REAUTH_REQUIRED → cae al profesional del turno", async () => {
    await connectFakeWhatsApp(db, T, { status: "REAUTH_REQUIRED" });
    const pro = await connectFakeWhatsApp(db, T, { practitionerId: T.practitionerId });
    const { patientId } = await consentedPatient();
    await book(patientId, future());
    const ms = await messages();
    expect(ms.map((m) => [m.kind, m.accountId])).toEqual([["BOOKING_CREATED", pro.accountId]]);
  });

  // ── Cancelación (B3, D-WA2-7) ───────────────────────────────────────────────────────────────────────────────────

  it("[GA-WA2-HOOK4] el equipo cancela un turno con el «agendado» ya enviado → bx:<id>:<epoch> con cs_turno_cancelado_v1", async () => {
    const acc = await connectFakeWhatsApp(db, T);
    const { patientId, phone } = await consentedPatient();
    const b = await book(patientId, future());
    expect((await messages()).map((m) => [m.kind, m.status])).toEqual([["BOOKING_CREATED", "SENT"]]);

    expect(await setBookingStatus(b.id, "CANCELLED", b.updatedAt.toISOString())).toMatchObject({ ok: true });
    const after = await db.booking.findUniqueOrThrow({ where: { id: b.id } });
    expect(after).toMatchObject({ status: "CANCELLED", cancelSource: "STAFF" });

    const x = (await messages()).filter((m) => m.kind === "BOOKING_CANCELLED");
    expect(x).toHaveLength(1);
    expect(x[0]).toMatchObject({
      idempotencyKey: `bx:${b.id}:${epoch(b.scheduledFor)}`,
      templateName: "cs_turno_cancelado_v1",
      accountId: acc.accountId,
      bookingId: b.id,
      patientId,
      trigger: "AUTO",
      status: "SENT",
    });
    // Sin el mínimo de 60′: vence a la hora del turno.
    expect(x[0].expiresAt.toISOString()).toBe(b.scheduledFor.toISOString());
    expect(fakeGraphMessages().map((m) => [m.templateName, m.to])).toEqual([
      ["cs_turno_agendado_v1", phone.slice(1)],
      ["cs_turno_cancelado_v1", phone.slice(1)],
    ]);
  });

  it("[GA-WA2-HOOK5] cancelación del portal, ARCHIVE y HOLD_LAPSED → nada", async () => {
    await connectFakeWhatsApp(db, T);
    const { patientId } = await consentedPatient();

    // Portal: el paciente canceló (by.userId NULL) — y aun con un `by` del equipo, la fuente manda.
    const portal = await oldBooking(patientId, future());
    await db.booking.update({ where: { id: portal.id }, data: { status: "CANCELLED", cancelSource: "PATIENT_PORTAL" } });
    await afterBookingsCommitted(T.tenantId, [cancelRef(portal)], { by: { userId: null, practitionerId: null } });
    await afterBookingsCommitted(T.tenantId, [cancelRef(portal)], { by: STAFF() });

    // ARCHIVE: archivar el turno desde la agenda (action real) lo cancela con esa fuente.
    const arch = await oldBooking(patientId, future());
    expect(await archiveBooking(arch.id, arch.updatedAt.toISOString())).toMatchObject({ ok: true });
    expect(await db.booking.findUniqueOrThrow({ where: { id: arch.id } })).toMatchObject({ status: "CANCELLED", cancelSource: "ARCHIVE" });

    // HOLD_LAPSED: la reserva del turnero que venció sin pagar.
    const hold = await oldBooking(patientId, future());
    await db.booking.update({ where: { id: hold.id }, data: { status: "CANCELLED", cancelSource: "HOLD_LAPSED" } });
    await afterBookingsCommitted(T.tenantId, [cancelRef(hold)], { by: STAFF() });

    expect(await messages()).toEqual([]);
    expect(fakeGraphMessages()).toEqual([]);

    // Control (anti-false-green): el mismo turno viejo cancelado por el equipo SÍ avisa.
    const staff = await oldBooking(patientId, future());
    await db.booking.update({ where: { id: staff.id }, data: { status: "CANCELLED", cancelSource: "STAFF" } });
    await afterBookingsCommitted(T.tenantId, [cancelRef(staff)], { by: STAFF() });
    expect((await messages()).map((m) => m.idempotencyKey)).toEqual([`bx:${staff.id}:${epoch(staff.scheduledFor)}`]);
  });

  it("[GA-WA2-HOOK6] crear y cancelar en < 2 h con el «agendado» todavía QUEUED → sin aviso de cancelación", async () => {
    await connectFakeWhatsApp(db, T);
    const { patientId } = await consentedPatient();
    // Meta caído al crear: el «agendado» queda en la cola (no le llegó nada al paciente).
    const inner = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/whatsapp/fake")) throw new TypeError("fetch failed");
      return inner(input, init);
    }) as typeof fetch;
    let b;
    try {
      b = await book(patientId, future());
    } finally {
      globalThis.fetch = inner;
    }
    expect((await messages()).map((m) => [m.kind, m.status])).toEqual([["BOOKING_CREATED", "QUEUED"]]);

    expect(await setBookingStatus(b.id, "CANCELLED", b.updatedAt.toISOString())).toMatchObject({ ok: true });
    expect((await messages()).map((m) => m.kind)).toEqual(["BOOKING_CREATED"]);
    expect(fakeGraphMessages()).toEqual([]);
  });

  it("[GA-WA2-HOOK7] cancelar un plan con 6 turnos → UN BOOKINGS_CANCELLED (bxs:p.<plan>:<epoch>) con seriesCount 6", async () => {
    const acc = await connectFakeWhatsApp(db, T);
    const { patientId } = await consentedPatient();
    const p = await createPlan(db, T, { patientId, sessions: 6 });
    const base = future(10);
    const ids: string[] = [];
    for (const [i, sessionId] of p.sessionIds.entries()) {
      const when = new Date(base.getTime() + i * DAY);
      await db.session.update({ where: { id: sessionId }, data: { scheduledFor: when } });
      ids.push(await addPlanBooking(db, T, { programId: p.programId, sessionId, patientId, scheduledFor: when }));
    }
    // Turnos conocidos: creados hace días.
    await db.booking.updateMany({ where: { id: { in: ids } }, data: { createdAt: new Date(Date.now() - 3 * DAY) } });
    const prog = await db.treatmentProgram.findUniqueOrThrow({ where: { id: p.programId } });

    const r = await changePlanStatus({ programId: p.programId, expectedUpdatedAt: prog.updatedAt.toISOString(), to: "CANCELLED" });
    expect(r).toMatchObject({ ok: true, data: { bookings: { cancelled: 6 } } });

    const ms = await messages();
    expect(ms.map((m) => [m.kind, m.idempotencyKey, m.seriesCount, m.accountId, m.templateName])).toEqual([
      ["BOOKINGS_CANCELLED", `bxs:p.${p.programId}:${epoch(base)}`, 6, acc.accountId, "cs_turnos_cancelados_v1"],
    ]);
    expect(ms[0].bookingId).toBe(ids[0]);
    expect(fakeGraphMessages().map((m) => m.templateName)).toEqual(["cs_turnos_cancelados_v1"]);
  });

  it("[GA-WA2-HOOK8] B4: el turno cancelado con aviso de WhatsApp encolado no recibe el mail del consultorio (control: sin consentimiento, sí)", async () => {
    await connectFakeWhatsApp(db, T);
    const sfx = randomUUID().slice(0, 8);
    // Reserva del turnero (`pub:`) con email: audiencia digital del mail «por el consultorio».
    const yes = await consentedPatient({ email: `wa2-hook8-a-${sfx}@test.local` });
    const no = await consentedPatient({ email: `wa2-hook8-b-${sfx}@test.local`, consent: false });
    const a = await oldBooking(yes.patientId, future(), { idempotencyKey: `pub:${randomUUID()}:${yes.patientId}` });
    const c = await oldBooking(no.patientId, future(), { idempotencyKey: `pub:${randomUUID()}:${no.patientId}` });

    // `onNoticed` del hook incluye el cancelado (el paso 5 lo usa para no mandar el mail; el push no mira esto).
    await db.booking.updateMany({ where: { id: { in: [a.id, c.id] } }, data: { status: "CANCELLED", cancelSource: "STAFF" } });
    const seen: string[][] = [];
    const r = await runWhatsAppBookingHook(T.tenantId, [cancelRef(a), cancelRef(c)], {
      by: STAFF(),
      onNoticed: (ids) => seen.push([...ids]),
    });
    expect(r.enqueued).toHaveLength(1);
    expect(seen).toEqual([[a.id]]);

    // De punta a punta con la action real: A (aviso por WhatsApp) sin mail; C (sin consentimiento) con mail.
    await db.whatsAppMessage.deleteMany({ where: { tenantId: T.tenantId } });
    const a2 = await oldBooking(yes.patientId, future(), { idempotencyKey: `pub:${randomUUID()}:${yes.patientId}` });
    const c2 = await oldBooking(no.patientId, future(), { idempotencyKey: `pub:${randomUUID()}:${no.patientId}` });
    mail.sent.length = 0;
    expect(await setBookingStatus(a2.id, "CANCELLED", a2.updatedAt.toISOString())).toMatchObject({ ok: true });
    expect(await setBookingStatus(c2.id, "CANCELLED", c2.updatedAt.toISOString())).toMatchObject({ ok: true });
    expect((await messages()).map((m) => [m.kind, m.bookingId])).toEqual([["BOOKING_CANCELLED", a2.id]]);
    expect(mail.sent.map((m) => m.to)).toEqual([`wa2-hook8-b-${sfx}@test.local`]);
  });

  it("[GA-WA2-HOOK9] sin `by` → no sale el aviso de cancelación", async () => {
    await connectFakeWhatsApp(db, T);
    const { patientId } = await consentedPatient();
    const b = await oldBooking(patientId, future());
    await db.booking.update({ where: { id: b.id }, data: { status: "CANCELLED", cancelSource: "STAFF" } });
    await afterBookingsCommitted(T.tenantId, [cancelRef(b)]);
    expect(await messages()).toEqual([]);
    // Control: con el `by` del equipo, sí.
    await afterBookingsCommitted(T.tenantId, [cancelRef(b)], { by: STAFF() });
    expect((await messages()).map((m) => m.kind)).toEqual(["BOOKING_CANCELLED"]);
  });

  it("[GA-WA2-HOOK10] WHATSAPP_MODE=off → una cancelación del equipo hace 0 sentencias", async () => {
    await connectFakeWhatsApp(db, T);
    const { patientId } = await consentedPatient();
    const b = await oldBooking(patientId, future());
    await db.booking.update({ where: { id: b.id }, data: { status: "CANCELLED", cancelSource: "STAFF" } });
    vi.stubEnv("WHATSAPP_MODE", "off");
    const off = await measure(() => runWhatsAppBookingHook(T.tenantId, [cancelRef(b)], { by: STAFF() }));
    expect(off.m.statements).toBe(0);
    expect(off.result.reason).toBe("off");
    expect(await messages()).toEqual([]);
  });

  it("[GA-WA2-HOOK11] modo prendido: la cancelación del paciente no lee nada; la del equipo que no avisa lee solo el turno", async () => {
    await connectFakeWhatsApp(db, T);
    const { patientId } = await consentedPatient();
    const b = await oldBooking(patientId, future());
    await db.booking.update({ where: { id: b.id }, data: { status: "CANCELLED", cancelSource: "ARCHIVE" } });
    // Cache de cuentas caliente (como en prod): el primer llamado lo llena.
    await runWhatsAppBookingHook(T.tenantId, [cancelRef(b)], { by: STAFF() });

    const patient = await measure(() => runWhatsAppBookingHook(T.tenantId, [cancelRef(b)], { by: { userId: null } }));
    expect(patient.m.statements).toBe(0);

    const staff = await measure(() => runWhatsAppBookingHook(T.tenantId, [cancelRef(b)], { by: STAFF() }));
    const q = recorded();
    expect(q.filter((s) => /"WhatsAppMessage"|"WhatsAppTemplate"/.test(s) && !/FROM "Booking"/.test(s))).toEqual([]);
    expect(q.filter((s) => /FROM "Booking"/.test(s))).toHaveLength(1);
    expect(staff.result.enqueued).toEqual([]);
    expect(await messages()).toEqual([]);
  });
});
