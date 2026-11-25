/**
 * GA · WA2-REM (W2a; diseño `wip-20/ga-wa2-design.md` §B «Recordatorio único (B4)», D-WA2-1, D-WA2-8, D-WA2-9,
 * «ensureTemplates»).
 *
 * `[GA-WA2-REM1..8]` · el cron de WhatsApp de las 18:00 (`runWhatsAppCron`):
 *   - el remitente de cada turno es el de `resolveWaSender` (cuenta del consultorio ACTIVE → si no, la del profesional
 *     del turno), con las llaves y la plantilla de ESA cuenta (sin segunda caída);
 *   - la predicción (`waReminderCoverage`) da exactamente el conjunto que el cron encola;
 *   - el sync llama `ensureTemplates` en las cuentas con menos plantillas que `WA_TEMPLATE_KEYS` y un error de Graph
 *     marca ESA cuenta (`markAccountProblemFor`), no la del consultorio; la calidad se sincroniza por cuenta.
 * `[GA-WA2-PUSH1..4]` · el recordatorio de 24 h de las 08:00 (`runPatientReminders24h`, D-WA2-8): el turno cubierto
 * por WhatsApp no recibe mail ni push y no se reserva; el no cubierto sigue igual; con `off`, la predicción ni se llama.
 *
 * Símbolos REALES contra Postgres en los dos roles (`test:integration` y `:owner`); lo único reemplazado es la red (el
 * simulador de Meta, `web-push` y el transporte de mail).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const net = vi.hoisted(() => ({ calls: [] as { endpoint: string; body: string }[], coverageCalls: 0 }));
vi.mock("web-push", () => {
  const sendNotification = (sub: { endpoint: string }, body: string) => {
    net.calls.push({ endpoint: sub.endpoint, body });
    return Promise.resolve({ statusCode: 201, body: "", headers: {} });
  };
  return { default: { sendNotification }, sendNotification };
});
// El símbolo real, envuelto para contar sus llamadas (PUSH3: con `off` no se llama).
vi.mock("@/lib/whatsapp/coverage-internal", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/whatsapp/coverage-internal")>();
  return {
    ...actual,
    waReminderCoverage: (...a: Parameters<typeof actual.waReminderCoverage>) => {
      net.coverageCalls += 1;
      return actual.waReminderCoverage(...a);
    },
  };
});

import { createECDH, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { prismaService } from "@/lib/db";
import { __setEmailTransportForTests, type SendEmailInput, type SendEmailResult } from "@/lib/email";
import { runWhatsAppCron } from "@/lib/whatsapp/reminders-internal";
import { waReminderCoverage } from "@/lib/whatsapp/coverage-internal";
import { runPatientReminders24h } from "@/lib/patient-push-events-internal";
import { tomorrowWindowAR } from "@/lib/whatsapp/logic";
import { WA_CONSENT_VERSION, WA_TEMPLATE_KEYS } from "@/lib/whatsapp/types";
import { localToARIso } from "@/lib/datetime-ar";
import { addPractitioner, addPatient, createEphemeralTenant, ownerClient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { installFakeGraph, connectFakeWhatsApp, fakeGraphQuality, type InstalledFakeGraph } from "@/tests/helpers/whatsapp-fake";

const RUN = process.env.INTEGRATION === "1";
const MIN = 60_000;
const HOUR = 60 * MIN;

function uniquePhone(): string {
  const n = String(Math.floor(Math.random() * 1e6)).padStart(6, "0");
  return `+54911${n}9${String(Math.floor(Math.random() * 9))}`;
}

function b64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
let ecdh = createECDH("prime256v1");
do {
  ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
} while (ecdh.getPrivateKey().length !== 32);
const VAPID = { publicKey: b64url(ecdh.getPublicKey()), privateKey: b64url(ecdh.getPrivateKey()), subject: "mailto:avisos@consultorio.online" };
const P256DH = b64url(Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 9)]));
const AUTH = b64url(Buffer.alloc(16, 3));

const mail = {
  sent: [] as SendEmailInput[],
  transport: async (i: SendEmailInput): Promise<SendEmailResult> => {
    mail.sent.push(i);
    return { ok: true, transport: "resend", providerId: `re_${mail.sent.length}` };
  },
};

/** Revoca en el simulador el token de un WABA (sin webhook): la próxima llamada de esa cuenta da 190 (auth). */
function revokeFakeToken(wabaId: string) {
  const st = (globalThis as unknown as Record<string, { tokens: Map<string, { wabaId: string; revoked: boolean }> }>)["__waFakeGraphStore"];
  for (const t of st.tokens.values()) if (t.wabaId === wabaId) t.revoked = true;
}

describe.skipIf(!RUN)("[GA-WA2-REM] recordatorio único por remitente", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let fake: InstalledFakeGraph;
  /** P1 = el titular de la factory (sin cuenta propia); P2 y P3 profesionales con número propio posible. */
  let P1: string;
  let P2: { practitionerId: string; userId: string };
  let P3: { practitionerId: string; userId: string };

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
    P1 = T.practitionerId;
    P2 = await addPractitioner(db, T);
    P3 = await addPractitioner(db, T);
  });
  afterAll(async () => {
    await T?.cleanup();
    await db?.$disconnect();
  });
  beforeEach(async () => {
    fake = installFakeGraph();
    await db.whatsAppMessage.deleteMany({ where: { tenantId: T.tenantId } });
    await db.whatsAppTemplate.deleteMany({ where: { tenantId: T.tenantId } });
    await db.whatsAppCredential.deleteMany({ where: { tenantId: T.tenantId } });
    await db.whatsAppAccount.deleteMany({ where: { tenantId: T.tenantId } });
    await db.booking.deleteMany({ where: { tenantId: T.tenantId } });
    await db.membership.updateMany({ where: { tenantId: T.tenantId }, data: { disabledAt: null, disabledReason: null } });
  });
  afterEach(() => {
    fake.uninstall();
    vi.unstubAllEnvs();
  });

  async function bookingFor(practitionerId: string, at: Date) {
    const phone = uniquePhone();
    const patientId = await addPatient(db, T, { firstName: "Martina", lastName: "Gómez", phone });
    await db.patient.update({
      where: { id: patientId },
      data: { waConsent: "GRANTED", waConsentAt: new Date(), waConsentSource: "STAFF", waConsentVersion: WA_CONSENT_VERSION, waPhoneE164: phone },
    });
    return db.booking.create({
      data: {
        tenantId: T.tenantId,
        practitionerId,
        serviceId: T.serviceId,
        patientId,
        scheduledFor: at,
        durationMin: 45,
        status: "CONFIRMED",
        idempotencyKey: `test-${randomUUID()}`,
      },
      select: { id: true },
    });
  }

  /** Un turno de mañana por profesional (P1, P2, P3), a horas distintas. */
  async function tomorrowBookings(now: Date) {
    const win = tomorrowWindowAR(now);
    return {
      b1: await bookingFor(P1, new Date(win.from.getTime() + 10 * HOUR)),
      b2: await bookingFor(P2.practitionerId, new Date(win.from.getTime() + 11 * HOUR)),
      b3: await bookingFor(P3.practitionerId, new Date(win.from.getTime() + 12 * HOUR)),
    };
  }

  /** bookingId → accountId de los recordatorios encolados del consultorio. */
  async function queued(): Promise<Record<string, string>> {
    const rows = await db.whatsAppMessage.findMany({
      where: { tenantId: T.tenantId, kind: "BOOKING_REMINDER" },
      select: { bookingId: true, accountId: true },
    });
    return Object.fromEntries(rows.map((r) => [r.bookingId!, r.accountId]));
  }

  async function expectCoverageMatches(ids: string[], now: Date) {
    const cov = await waReminderCoverage(T.tenantId, ids.map((id) => ({ id })), now);
    expect([...cov].sort()).toEqual(Object.keys(await queued()).sort());
  }

  it("[GA-WA2-REM1] consultorio ACTIVE: todos los turnos salen por el número del consultorio (aunque el profesional tenga el suyo)", async () => {
    const now = new Date();
    const clinic = await connectFakeWhatsApp(db, T);
    await connectFakeWhatsApp(db, T, { practitionerId: P2.practitionerId });
    const { b1, b2, b3 } = await tomorrowBookings(now);

    const r = await runWhatsAppCron(now);
    expect(r.reminders).toMatchObject({ tenants: 1, enqueued: 3, ineligible: 0 });
    expect(await queued()).toEqual({ [b1.id]: clinic.accountId, [b2.id]: clinic.accountId, [b3.id]: clinic.accountId });
    await expectCoverageMatches([b1.id, b2.id, b3.id], now);
  });

  it("[GA-WA2-REM2] sin cuenta del consultorio: cada turno por el número de SU profesional; sin cuenta, ninguno", async () => {
    const now = new Date();
    const a2 = await connectFakeWhatsApp(db, T, { practitionerId: P2.practitionerId });
    const a3 = await connectFakeWhatsApp(db, T, { practitionerId: P3.practitionerId });
    const { b1, b2, b3 } = await tomorrowBookings(now);

    const r = await runWhatsAppCron(now);
    expect(r.reminders).toMatchObject({ accounts: 2, tenants: 1, enqueued: 2, ineligible: 1 });
    expect(await queued()).toEqual({ [b2.id]: a2.accountId, [b3.id]: a3.accountId });
    await expectCoverageMatches([b1.id, b2.id, b3.id], now);
  });

  it("[GA-WA2-REM3] consultorio ACTIVE con el recordatorio apagado → ninguno, sin caída al número del profesional", async () => {
    const now = new Date();
    await connectFakeWhatsApp(db, T, { autoReminder: false });
    await connectFakeWhatsApp(db, T, { practitionerId: P2.practitionerId });
    const { b1, b2, b3 } = await tomorrowBookings(now);

    const r = await runWhatsAppCron(now);
    expect(r.reminders.enqueued).toBe(0);
    expect(await queued()).toEqual({});
    await expectCoverageMatches([b1.id, b2.id, b3.id], now);
  });

  it("[GA-WA2-REM4] consultorio en REAUTH_REQUIRED cae al profesional (el paciente no se queda sin aviso)", async () => {
    const now = new Date();
    await connectFakeWhatsApp(db, T, { status: "REAUTH_REQUIRED" });
    const a2 = await connectFakeWhatsApp(db, T, { practitionerId: P2.practitionerId });
    const { b1, b2, b3 } = await tomorrowBookings(now);

    await runWhatsAppCron(now);
    expect(await queued()).toEqual({ [b2.id]: a2.accountId });
    await expectCoverageMatches([b1.id, b2.id, b3.id], now);
  });

  it("[GA-WA2-REM5] llaves por cuenta: recordatorio apagado, plantilla PENDING o profesional suspendido → no sale por esa cuenta", async () => {
    const now = new Date();
    const a1 = await connectFakeWhatsApp(db, T, { practitionerId: P1 });
    await connectFakeWhatsApp(db, T, { practitionerId: P2.practitionerId, autoReminder: false });
    await connectFakeWhatsApp(db, T, { practitionerId: P3.practitionerId, templateStatus: "PENDING" });
    const { b1, b2, b3 } = await tomorrowBookings(now);

    await runWhatsAppCron(now);
    expect(await queued()).toEqual({ [b1.id]: a1.accountId });
    await expectCoverageMatches([b1.id, b2.id, b3.id], now);

    // P1 suspendido en el consultorio: su número deja de ser remitente (D-WA2-1, membresía sin `disabledAt`).
    await db.whatsAppMessage.deleteMany({ where: { tenantId: T.tenantId } });
    await db.membership.updateMany({ where: { tenantId: T.tenantId, userId: T.userId }, data: { disabledAt: new Date(), disabledReason: "MANUAL" } });
    await runWhatsAppCron(now);
    expect(await queued()).toEqual({});
    await expectCoverageMatches([b1.id, b2.id, b3.id], now);
  });

  it("[GA-WA2-REM6] el sync da de alta las plantillas que le faltan a una cuenta ACTIVE (ensureTemplates)", async () => {
    const now = new Date();
    const clinic = await connectFakeWhatsApp(db, T);
    // Una cuenta conectada antes de las plantillas de cancelación: tiene 5 filas de 7.
    await db.whatsAppTemplate.deleteMany({
      where: { accountId: clinic.accountId, key: { in: ["BOOKING_CANCELLED", "BOOKINGS_CANCELLED"] } },
    });
    expect(await db.whatsAppTemplate.count({ where: { accountId: clinic.accountId } })).toBe(WA_TEMPLATE_KEYS.length - 2);

    const r = await runWhatsAppCron(now);
    expect(r.sync).toMatchObject({ accounts: 1, templatesEnsured: 1, errors: 0 });
    expect(await db.whatsAppTemplate.count({ where: { accountId: clinic.accountId } })).toBe(WA_TEMPLATE_KEYS.length);

    // Completa: la corrida siguiente no lo vuelve a intentar.
    const again = await runWhatsAppCron(now);
    expect(again.sync.templatesEnsured).toBe(0);
  });

  it("[GA-WA2-REM7] un error de Graph al completar plantillas marca ESA cuenta (la del profesional), no la del consultorio", async () => {
    const now = new Date();
    const clinic = await connectFakeWhatsApp(db, T);
    const a2 = await connectFakeWhatsApp(db, T, { practitionerId: P2.practitionerId });
    await db.whatsAppTemplate.deleteMany({ where: { accountId: a2.accountId, key: { in: ["BOOKING_CANCELLED", "BOOKINGS_CANCELLED"] } } });
    revokeFakeToken(a2.wabaId);

    const r = await runWhatsAppCron(now);
    expect(r.sync.accounts).toBe(2);
    expect(r.sync.templatesEnsured).toBe(0);
    expect(r.sync.errors).toBeGreaterThanOrEqual(1);
    const st = await db.whatsAppAccount.findMany({ where: { tenantId: T.tenantId }, select: { id: true, status: true } });
    expect(Object.fromEntries(st.map((a) => [a.id, a.status]))).toEqual({
      [clinic.accountId]: "ACTIVE",
      [a2.accountId]: "REAUTH_REQUIRED",
    });
  });

  it("[GA-WA2-REM8] sync por cuenta: la calidad se lee del número de cada cuenta", async () => {
    const now = new Date();
    const clinic = await connectFakeWhatsApp(db, T);
    const a2 = await connectFakeWhatsApp(db, T, { practitionerId: P2.practitionerId });
    await fakeGraphQuality(a2.phoneNumberId, "FLAGGED");

    const r = await runWhatsAppCron(now);
    expect(r.sync).toMatchObject({ accounts: 2, qualityUpdated: 1, errors: 0 });
    const q = await db.whatsAppAccount.findMany({ where: { tenantId: T.tenantId }, select: { id: true, qualityRating: true } });
    expect(Object.fromEntries(q.map((a) => [a.id, a.qualityRating]))).toEqual({ [clinic.accountId]: "GREEN", [a2.accountId]: "YELLOW" });
  });
});

// ── 08:00: mail y push del de 24 h ────────────────────────────────────────────────────────────────────────────────

const ar = (day: string, hhmm: string) => new Date(localToARIso(`${day}T${hhmm}:00`));
const DAY = "2033-03-15"; // martes (fecha propia: no choca con pp-push, que usa 2032)
const NEXT = "2033-03-16";
const AT = (hhmm: string) => ar(DAY, hhmm);

describe.skipIf(!RUN)("[GA-WA2-PUSH] el recordatorio de 24 h no duplica al de WhatsApp", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let fake: InstalledFakeGraph | null = null;
  const users: string[] = [];

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
  });
  afterAll(async () => {
    __setEmailTransportForTests(null);
    if (users.length) await prismaService.pushSubscription.deleteMany({ where: { userId: { in: users } } });
    await T?.cleanup();
    if (users.length) await db.userProfile.deleteMany({ where: { id: { in: users } } });
    await db?.$disconnect();
  }, 120_000);
  beforeEach(async () => {
    net.calls.length = 0;
    net.coverageCalls = 0;
    mail.sent.length = 0;
    __setEmailTransportForTests(mail.transport);
    vi.stubEnv("WEB_PUSH_VAPID_PUBLIC_KEY", VAPID.publicKey);
    vi.stubEnv("WEB_PUSH_VAPID_PRIVATE_KEY", VAPID.privateKey);
    vi.stubEnv("WEB_PUSH_VAPID_SUBJECT", VAPID.subject);
    await db.whatsAppMessage.deleteMany({ where: { tenantId: T.tenantId } });
    await db.whatsAppTemplate.deleteMany({ where: { tenantId: T.tenantId } });
    await db.whatsAppCredential.deleteMany({ where: { tenantId: T.tenantId } });
    await db.whatsAppAccount.deleteMany({ where: { tenantId: T.tenantId } });
    await db.booking.deleteMany({ where: { tenantId: T.tenantId } });
  });
  afterEach(() => {
    fake?.uninstall();
    fake = null;
    vi.unstubAllEnvs();
  });

  /**
   * Turno de mañana de la audiencia digital: invitado del turnero (`pub:`, mail a la ficha) o cuenta del portal con
   * dispositivo (push). `wa` = consentimiento de WhatsApp GRANTED anclado a su celular.
   */
  async function mk(o: { wa: boolean; portal?: boolean; at: string }) {
    const s = uniqueSuffix();
    const phone = uniquePhone();
    let userId: string | null = null;
    if (o.portal) {
      userId = `wa2-rem-user-${s}`;
      await db.userProfile.create({ data: { id: userId, email: `${userId}@test.local`, fullName: "Paciente portal" } });
      users.push(userId);
      await prismaService.pushSubscription.create({
        data: { userId, endpoint: `https://fcm.googleapis.com/fcm/send/wa2-rem-${s}`, p256dh: P256DH, auth: AUTH, label: "Chrome en Android" },
      });
    }
    const p = await db.patient.create({
      data: {
        tenantId: T.tenantId,
        firstName: "Paciente",
        lastName: `Prueba${s}`,
        documentId: `DNI-${s}`,
        email: `ficha-${s}@test.local`,
        phone,
        userId,
        ...(o.wa ? { waConsent: "GRANTED", waConsentAt: new Date(), waConsentSource: "STAFF", waConsentVersion: WA_CONSENT_VERSION, waPhoneE164: phone } : {}),
      },
      select: { id: true, email: true },
    });
    const b = await db.booking.create({
      data: {
        tenantId: T.tenantId,
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        patientId: p.id,
        scheduledFor: ar(NEXT, o.at),
        durationMin: 45,
        status: "CONFIRMED",
        idempotencyKey: o.portal ? randomUUID() : `pub:${randomUUID()}:${p.id}`,
      },
      select: { id: true },
    });
    return { id: b.id, email: p.email!, userId };
  }

  const mark = async (id: string) =>
    (await db.booking.findUniqueOrThrow({ where: { id }, select: { patientReminder24hSentAt: true } })).patientReminder24hSentAt;
  const mineMails = (emails: string[]) => mail.sent.filter((m) => emails.includes(m.to as string)).map((m) => m.to);

  it("[GA-WA2-PUSH1] a las 08:00 el turno cubierto por WhatsApp no recibe mail ni se reserva; el no cubierto, sí", async () => {
    fake = installFakeGraph();
    await connectFakeWhatsApp(db, T);
    const covered = await mk({ wa: true, at: "10:00" });
    const plain = await mk({ wa: false, at: "11:00" });

    const r = await runPatientReminders24h(AT("08:00"));
    expect(r.waCovered).toBeGreaterThanOrEqual(1);
    expect(net.coverageCalls).toBeGreaterThanOrEqual(1);
    expect(mineMails([covered.email, plain.email])).toEqual([plain.email]);
    expect(await mark(covered.id)).toBeNull();
    expect(await mark(plain.id)).not.toBeNull();
    // Y el cron de las 18:00 lo manda por WhatsApp: la predicción y el cron son la misma decisión.
    expect((await waReminderCoverage(T.tenantId, [{ id: covered.id }, { id: plain.id }], AT("18:00"))).has(covered.id)).toBe(true);
  });

  it("[GA-WA2-PUSH2] cuenta del portal con dispositivo y cubierta por WhatsApp → sin push", async () => {
    fake = installFakeGraph();
    await connectFakeWhatsApp(db, T);
    const covered = await mk({ wa: true, portal: true, at: "09:00" });
    const plain = await mk({ wa: false, portal: true, at: "12:00" });

    const r = await runPatientReminders24h(AT("08:00"));
    expect(r.waCovered).toBeGreaterThanOrEqual(1);
    expect(net.calls.filter((c) => c.endpoint.includes("wa2-rem-"))).toHaveLength(1);
    expect(await mark(covered.id)).toBeNull();
    expect(await mark(plain.id)).not.toBeNull();
  });

  it("[GA-WA2-PUSH3] WHATSAPP_MODE=off: la predicción ni se llama y todos siguen por mail", async () => {
    vi.stubEnv("WHATSAPP_MODE", "off");
    const a = await mk({ wa: true, at: "10:00" });
    const b = await mk({ wa: false, at: "11:00" });

    const r = await runPatientReminders24h(AT("08:00"));
    expect(r.waCovered).toBe(0);
    expect(net.coverageCalls).toBe(0);
    expect(mineMails([a.email, b.email]).sort()).toEqual([a.email, b.email].sort());
    expect(await mark(a.id)).not.toBeNull();
  });

  it("[GA-WA2-PUSH4] consultorio con el recordatorio de WhatsApp apagado: no está cubierto y sale el mail", async () => {
    fake = installFakeGraph();
    await connectFakeWhatsApp(db, T, { autoReminder: false });
    const a = await mk({ wa: true, at: "10:00" });

    await runPatientReminders24h(AT("08:00"));
    expect(mineMails([a.email])).toEqual([a.email]);
    expect(await mark(a.id)).not.toBeNull();
    expect((await waReminderCoverage(T.tenantId, [{ id: a.id }], AT("18:00"))).size).toBe(0);
  });
});
