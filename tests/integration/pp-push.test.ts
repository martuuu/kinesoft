/**
 * [PP-PUSH-I*] Avisos al PACIENTE contra Postgres real, en los 3 roles (`test:integration`, `:owner`, `:service`).
 * Se corre el código REAL (cron, actions del portal, writer del staff); se reemplaza solo lo externo: `web-push` (la
 * red), el transporte del mail (`__setEmailTransportForTests`: el sink a EmailLog sigue corriendo), la sesión de
 * Supabase y `next/headers` (los mockea el setup).
 *
 * Fecha lógica fija y lejana (feb-2032) con `now` explícito: así el barrido del cron sobre la base compartida solo ve
 * los turnos de ESTE archivo, y la hora AR se prueba con el proceso en UTC.
 *
 *   I1  aviso del mismo día a las 08:30 AR (consultorio de las 8): push agrupado (D-PP-16) a la cuenta con dispositivo,
 *       mail a la cuenta sin dispositivo y al invitado del turnero; nada a la ficha cargada por el consultorio (sin
 *       cuenta) ni a quien lo apagó; marcas escritas SIN mover `updatedAt`; payload sin PHI.
 *   I2  idempotencia: dos corridas seguidas = un aviso; dos corridas EN PARALELO = un aviso por turno.
 *   I3  la hora: 05:30 y 07:59 AR no mandan nada (el consultorio es el de las 8); con el host en UTC.
 *   I4  el apagado del paciente con la action real (`setPortalDayReminder`), sin pisar la rama del staff; y el alta de
 *       un dispositivo desde el portal (staff rechazado).
 *   I5  el turno reprogramado por el staff vuelve a avisar (H-RSC-2: la marca se limpia en el mismo UPDATE).
 *   I6  recordatorio de 24 h (etapa del cron diario): mañana entero, el apagado del mismo día no lo frena; idempotente.
 *   I7  `/api/cron/hourly`: sin header o con un secret inválido → 401 y nada escrito; con el secret → 200 `hourly`.
 *   I8  cambios del consultorio: cancelado → push o mail «cancelado por el consultorio»; lo que hace el paciente → nada.
 *   I9  documento y pago: sin documento vivo / sin cobro PAID de este consultorio → nada (no tira).
 *   PP-W3F2/3 (M2 del revisor de W3) una corrida atrasada (09:10 con el consultorio de las 8) todavía avisa; dos corridas
 *       (08:30 y 09:30) siguen dando un solo aviso (la marca por turno).
 *   PP-W3F4/5/6 (M3) mails de respaldo con Resend en 429: se reintentan respetando `retryAfterSec` dentro del presupuesto
 *       (cron y paso 5); lo reservado que no salió se des-reserva y la próxima corrida lo manda.
 *   PP-W3F12 (B4) con el WhatsApp del cambio ya encolado (paso 3), el paso 5 no manda el mail; el push sí sale.
 *   I10 la Secretaria cancela con el writer REAL → el paciente recibe el push (paso 5 de `afterBookingsCommitted`,
 *       H-PUSH-1; fue `it.fails` hasta que el integrador de W3 lo sumó).
 */
import { createECDH, randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const net = vi.hoisted(() => ({
  calls: [] as { endpoint: string; body: string; options: Record<string, unknown> }[],
}));
vi.mock("web-push", () => {
  const sendNotification = (sub: { endpoint: string }, body: string, options: Record<string, unknown>) => {
    net.calls.push({ endpoint: sub.endpoint, body, options });
    return Promise.resolve({ statusCode: 201, body: "", headers: {} });
  };
  return { default: { sendNotification }, sendNotification };
});

import type { PrismaClient } from "@prisma/client";
import { prismaService } from "@/lib/db";
import { __setEmailTransportForTests, type SendEmailInput, type SendEmailResult } from "@/lib/email";
import { GET as hourlyRoute } from "@/app/api/cron/hourly/route";
import {
  notifyPatientDocumentShared,
  notifyPatientPaymentCredited,
  notifyPatientsOfClinicBookingChanges,
  runPatientDayReminders,
  runPatientReminders24h,
} from "@/lib/patient-push-events-internal";
import { getPortalPushSettings, savePortalPushSubscription, setPortalDayReminder } from "@/lib/portal-push";
import { setBookingStatus, updateBooking } from "@/lib/bookings";
import { localToARIso } from "@/lib/datetime-ar";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import { addPractitioner, createEphemeralTenant, ownerClient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const SECRET = `pp-push-${randomBytes(12).toString("hex")}`;

function b64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
// La privada de P-256 sale con 31 bytes 1 de cada 256 veces (cero adelante) y no pasa `VAPID_PRIVATE_SHAPE` (43
// caracteres): `webPushVapid()` daría null y el test fallaría al azar (medido en cf2-push-subscriptions). Se regenera.
let ecdh = createECDH("prime256v1");
do {
  ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
} while (ecdh.getPrivateKey().length !== 32);
const VAPID = { publicKey: b64url(ecdh.getPublicKey()), privateKey: b64url(ecdh.getPrivateKey()), subject: "mailto:avisos@consultorio.online" };
function stubVapid(on: boolean) {
  vi.stubEnv("WEB_PUSH_VAPID_PUBLIC_KEY", on ? VAPID.publicKey : undefined);
  vi.stubEnv("WEB_PUSH_VAPID_PRIVATE_KEY", on ? VAPID.privateKey : undefined);
  vi.stubEnv("WEB_PUSH_VAPID_SUBJECT", on ? VAPID.subject : undefined);
}
const P256DH = b64url(Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 9)]));
const AUTH = b64url(Buffer.alloc(16, 3));

const ar = (day: string, hhmm: string) => new Date(localToARIso(`${day}T${hhmm}:00`));
const DAY = "2032-02-17"; // martes
const NEXT = "2032-02-18";
const AT = (hhmm: string) => ar(DAY, hhmm);

const SERVICE_NAME = "Rehabilitación de rodilla trampa";
const PRACT_NAME = "Lic. Profesional Trampa";

const mail = {
  sent: [] as SendEmailInput[],
  /** PP-W3F4..6: cuántos 429 de Resend devolver ANTES de aceptar (por llamada, en orden); `Infinity` = siempre. */
  rateLimited: 0,
  attempts: 0,
  transport: async (i: SendEmailInput): Promise<SendEmailResult> => {
    mail.attempts += 1;
    if (mail.rateLimited > 0) {
      mail.rateLimited -= 1;
      return { ok: false, transport: "resend", skipped: false, reason: "rate_limited", status: 429, retryAfterSec: 0 };
    }
    mail.sent.push(i);
    return { ok: true, transport: "resend", providerId: `re_${mail.sent.length}` };
  },
};

type Body = { title: string; body: string; url: string; tag?: string; icon?: string; audience?: string };

describe.skipIf(!RUN)("[PP-PUSH] avisos al paciente", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let svc: string;
  let practitionerId: string;
  const accounts: string[] = [];
  /** Fichas: A cuenta + dispositivo; B cuenta sin dispositivo; C invitado del turnero (sin cuenta, `pub:`); D ficha del
   * consultorio sin cuenta (key de la agenda); E cuenta que apaga el aviso del mismo día. */
  const P: Record<"A" | "B" | "C" | "D" | "E", { patientId: string; userId: string | null; email: string }> = {} as never;
  let endpointA = "";

  const bodies = () => net.calls.map((c) => JSON.parse(c.body) as Body);

  async function mkPatient(key: keyof typeof P, account: boolean) {
    const s = uniqueSuffix();
    let userId: string | null = null;
    if (account) {
      userId = `pp-push-user-${key}-${s}`;
      await db.userProfile.create({ data: { id: userId, email: `${userId}@test.local`, fullName: `Paciente ${key}` } });
      accounts.push(userId);
    }
    const p = await db.patient.create({
      data: { tenantId: T.tenantId, firstName: `Rigoberta${key}`, lastName: `Zapiola${key}`, documentId: `DNI-${s}`, email: `ficha-${key}-${s}@test.local`, userId },
      select: { id: true, email: true },
    });
    P[key] = { patientId: p.id, userId, email: p.email! };
  }

  async function mkBooking(key: keyof typeof P, when: Date, o: { pub?: boolean; status?: "CONFIRMED" | "PENDING" | "CANCELLED" } = {}) {
    const b = await db.booking.create({
      data: {
        tenantId: T.tenantId,
        practitionerId,
        serviceId: svc,
        patientId: P[key].patientId,
        scheduledFor: when,
        durationMin: 45,
        status: o.status ?? "CONFIRMED",
        idempotencyKey: o.pub ? `pub:${randomUUID()}:${P[key].patientId}` : randomUUID(),
      },
      select: { id: true, updatedAt: true },
    });
    return b;
  }

  async function marks(ids: string[]) {
    return db.booking.findMany({
      where: { id: { in: ids } },
      select: { id: true, updatedAt: true, patientDayReminderSentAt: true, patientReminder24hSentAt: true },
    });
  }

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
    const pr = await addPractitioner(db, T);
    practitionerId = pr.practitionerId;
    await db.userProfile.update({ where: { id: pr.userId }, data: { fullName: PRACT_NAME } });
    svc = (await db.service.create({ data: { tenantId: T.tenantId, practitionerId: null, name: SERVICE_NAME, durationMin: 45, priceCents: 0 }, select: { id: true } })).id;
    await db.tenant.update({ where: { id: T.tenantId }, data: { patientDayReminderHour: 8, name: "Kinesio Push Sur" } });
    await mkPatient("A", true);
    await mkPatient("B", true);
    await mkPatient("C", false);
    await mkPatient("D", false);
    await mkPatient("E", true);
  });

  afterAll(async () => {
    __setEmailTransportForTests(null);
    if (accounts.length) {
      await prismaService.pushSubscription.deleteMany({ where: { userId: { in: accounts } } });
      await prismaService.userPreferences.deleteMany({ where: { userId: { in: accounts } } });
    }
    await T?.cleanup();
    if (accounts.length) await db.userProfile.deleteMany({ where: { id: { in: accounts } } });
    await db?.$disconnect();
  }, 120_000);

  beforeEach(async () => {
    net.calls.length = 0;
    mail.sent.length = 0;
    mail.rateLimited = 0;
    mail.attempts = 0;
    __setEmailTransportForTests(mail.transport);
    stubVapid(true);
    await prismaService.pushSubscription.deleteMany({ where: { userId: { in: accounts } } });
    endpointA = `https://fcm.googleapis.com/fcm/send/pp-push-${uniqueSuffix()}`;
    await prismaService.pushSubscription.create({ data: { userId: P.A.userId!, endpoint: endpointA, p256dh: P256DH, auth: AUTH, label: "Chrome en Android" } });
    await db.booking.deleteMany({ where: { tenantId: T.tenantId } });
    await prismaService.userPreferences.deleteMany({ where: { userId: { in: accounts } } });
    asAnonymous();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function expectNoPhi() {
    const all = JSON.stringify(net.calls.map((c) => c.body));
    for (const k of ["A", "B", "C", "D", "E"]) {
      expect(all).not.toContain(`Rigoberta${k}`);
      expect(all).not.toContain(`Zapiola${k}`);
    }
    expect(all).not.toContain(SERVICE_NAME);
    expect(all).not.toContain("Trampa");
  }

  it("[PP-PUSH-I1] mismo día 08:30 AR: push agrupado, mail a la cuenta sin dispositivo y al invitado; nada a D ni a E", async () => {
    await db.userPreferences.create({ data: { userId: P.E.userId!, notificationPrefs: { patient: { dayReminder: false } } } });
    const a1 = await mkBooking("A", AT("10:00"));
    const a2 = await mkBooking("A", AT("11:00"));
    const aPast = await mkBooking("A", AT("08:00")); // ya empezó: no se avisa
    const b = await mkBooking("B", AT("12:00"));
    const c = await mkBooking("C", AT("13:00"), { pub: true });
    const d = await mkBooking("D", AT("14:00"));
    const e = await mkBooking("E", AT("15:00"));
    const pending = await mkBooking("B", AT("16:00"), { status: "PENDING" });

    const r = await runPatientDayReminders(AT("08:30"));
    expect(r).toMatchObject({ kind: "same_day", arHour: 8, claimed: 4, pushes: 1, pushedBookings: 2, mails: 2, optedOut: 1, errors: 0 });

    // Un push a A con los 2 turnos (D-PP-16), sin PHI, con la marca del consultorio.
    expect(net.calls.map((x) => x.endpoint)).toEqual([endpointA]);
    const [push] = bodies();
    expect(push).toMatchObject({ title: "Kinesio Push Sur", body: "Hoy tenés 2 turnos, el primero a las 10:00.", audience: "patient" });
    expect(push!.url).toBe(`/portal/c/${encodeURIComponent(T.slug)}/turnos`);
    expectNoPhi();

    // Mails: B a su cuenta, C a la ficha; ninguno a D (ficha del consultorio sin cuenta) ni a E (lo apagó).
    const to = mail.sent.map((m) => [m.to, m.kind]).sort();
    expect(to).toEqual(
      [
        [`${P.B.userId}@test.local`, "booking_day_reminder_patient"],
        [P.C.email, "booking_day_reminder_patient"],
      ].sort(),
    );
    expect(mail.sent.every((m) => !m.html.includes(SERVICE_NAME))).toBe(true);

    const rows = new Map((await marks([a1.id, a2.id, aPast.id, b.id, c.id, d.id, e.id, pending.id])).map((x) => [x.id, x]));
    for (const x of [a1, a2, b, c]) {
      expect(rows.get(x.id)!.patientDayReminderSentAt).not.toBeNull();
      // H-MIG: la marca NO mueve `updatedAt` (el drawer abierto del staff no queda «stale»).
      expect(rows.get(x.id)!.updatedAt.getTime()).toBe(x.updatedAt.getTime());
    }
    for (const x of [aPast, d, e, pending]) expect(rows.get(x.id)!.patientDayReminderSentAt).toBeNull();
  });

  it("[PP-PUSH-I2] idempotencia: dos corridas = un aviso; dos corridas en paralelo = un aviso por turno", async () => {
    const a1 = await mkBooking("A", AT("10:00"));
    const b = await mkBooking("B", AT("12:00"));
    await runPatientDayReminders(AT("08:30"));
    expect(net.calls).toHaveLength(1);
    expect(mail.sent).toHaveLength(1);
    const again = await runPatientDayReminders(AT("08:45"));
    expect(again).toMatchObject({ claimed: 0, pushes: 0, mails: 0 });
    expect(net.calls).toHaveLength(1);
    expect(mail.sent).toHaveLength(1);

    // En paralelo (reintento de GitHub + disparo a mano): la reserva condicional deja pasar una sola.
    await db.$executeRaw`UPDATE "Booking" SET "patientDayReminderSentAt" = NULL WHERE "id" IN (${a1.id}, ${b.id})`;
    net.calls.length = 0;
    mail.sent.length = 0;
    const [x, y] = await Promise.all([runPatientDayReminders(AT("08:30")), runPatientDayReminders(AT("08:31"))]);
    expect(x.claimed + y.claimed).toBe(2);
    expect(net.calls).toHaveLength(1);
    expect(mail.sent).toHaveLength(1);
  });

  // PP-W3F2 (M2): antes 09:00 y 12:10 tampoco mandaban (hora EXACTA); ahora la hora ya llegada recupera una corrida
  // atrasada (lo prueba [PP-W3F2]), así que acá quedan los que todavía no llegaron.
  it("[PP-PUSH-I3] la hora (host en UTC): 05:30 y 07:59 AR no mandan nada; 08:00 sí", async () => {
    expect(new Date(AT("08:00")).getUTCHours()).toBe(11);
    await mkBooking("A", AT("10:00"));
    await mkBooking("B", AT("12:00"));
    for (const hhmm of ["07:59", "05:30"]) {
      const r = await runPatientDayReminders(AT(hhmm));
      expect(r.claimed, hhmm).toBe(0);
    }
    expect(net.calls).toHaveLength(0);
    expect(mail.sent).toHaveLength(0);
    const ok = await runPatientDayReminders(AT("08:00"));
    expect(ok.claimed).toBe(2);
    // Consultorio sin hora (NULL = apagado): nunca.
    await db.tenant.update({ where: { id: T.tenantId }, data: { patientDayReminderHour: null } });
    try {
      await db.$executeRaw`UPDATE "Booking" SET "patientDayReminderSentAt" = NULL WHERE "tenantId" = ${T.tenantId}`;
      const off = await runPatientDayReminders(AT("08:10"));
      expect(off.claimed).toBe(0);
    } finally {
      await db.tenant.update({ where: { id: T.tenantId }, data: { patientDayReminderHour: 8 } });
    }
  });

  it("[PP-PUSH-I4] el paciente lo apaga desde el portal (action real) sin pisar la rama del staff; alta de dispositivo", async () => {
    await db.userPreferences.create({ data: { userId: P.A.userId!, notificationPrefs: { push: { bookingForMe: false } } } });
    asUser(P.A.userId!);
    const s0 = await getPortalPushSettings();
    expect(s0).toEqual({ ok: true, data: { vapidPublicKey: VAPID.publicKey, dayReminder: true } });
    expect(await setPortalDayReminder({ enabled: false })).toEqual({ ok: true, data: { dayReminder: false } });
    const row = await db.userPreferences.findUniqueOrThrow({ where: { userId: P.A.userId! }, select: { notificationPrefs: true } });
    expect(row.notificationPrefs).toEqual({ push: { bookingForMe: false }, patient: { dayReminder: false } });

    const a1 = await mkBooking("A", AT("10:00"));
    const r = await runPatientDayReminders(AT("08:30"));
    expect(r).toMatchObject({ optedOut: 1, claimed: 0 });
    expect(net.calls).toHaveLength(0);
    expect(mail.sent).toHaveLength(0);
    expect((await marks([a1.id]))[0]!.patientDayReminderSentAt).toBeNull();

    // Lo vuelve a prender: el aviso sale.
    expect(await setPortalDayReminder({ enabled: true })).toMatchObject({ ok: true });
    expect((await runPatientDayReminders(AT("08:40"))).pushes).toBe(1);

    // Alta de un dispositivo desde el portal: queda a nombre de la cuenta de la sesión (nunca del input).
    const endpoint = `https://fcm.googleapis.com/fcm/send/pp-push-new-${uniqueSuffix()}`;
    const saved = await savePortalPushSubscription({ endpoint, keys: { p256dh: P256DH, auth: AUTH }, userId: "otra-cuenta" } as never);
    expect(saved).toMatchObject({ ok: true });
    expect((await prismaService.pushSubscription.findUniqueOrThrow({ where: { endpoint } })).userId).toBe(P.A.userId);
    // Endpoint fuera de la lista de push services (SSRF) → rechazado sin escribir.
    expect(await savePortalPushSubscription({ endpoint: "https://10.0.0.5/x", keys: { p256dh: P256DH, auth: AUTH } })).toMatchObject({ ok: false });

    // Una cuenta del equipo no registra nada desde el portal (C-PP1); sin sesión tampoco.
    asUser(T.userId);
    expect(await setPortalDayReminder({ enabled: false })).toMatchObject({ ok: false });
    asAnonymous();
    expect(await getPortalPushSettings()).toMatchObject({ ok: false });
  });

  it("[PP-PUSH-I5] el turno reprogramado por el staff vuelve a avisar (la marca se limpia en el mismo UPDATE)", async () => {
    const a1 = await mkBooking("A", AT("10:00"));
    await runPatientDayReminders(AT("08:30"));
    expect(net.calls).toHaveLength(1);
    const [marked] = await marks([a1.id]);
    expect(marked!.patientDayReminderSentAt).not.toBeNull();

    asUser(T.userId);
    const moved = await updateBooking({
      id: a1.id,
      scheduledFor: AT("12:30").toISOString(),
      expectedUpdatedAt: marked!.updatedAt.toISOString(),
      allowOverbooking: true,
      allowPatientOverlap: true,
      allowOutOfHours: true,
      allowBlocked: true,
      allowRoomConflict: true,
      allowIntervalCap: true,
      allowOtherService: true,
    });
    expect(moved).toMatchObject({ ok: true });
    const [after] = await marks([a1.id]);
    expect(after!.patientDayReminderSentAt).toBeNull();

    net.calls.length = 0;
    const again = await runPatientDayReminders(AT("08:50"));
    expect(again.pushes).toBe(1);
    expect(bodies()[0]!.body).toBe("Hoy te esperamos a las 12:30.");
  });

  it("[PP-PUSH-I6] 24 h (cron diario): mañana entero; el apagado del mismo día no lo frena; idempotente", async () => {
    await db.userPreferences.create({ data: { userId: P.E.userId!, notificationPrefs: { patient: { dayReminder: false } } } });
    const a = await mkBooking("A", ar(NEXT, "09:00"));
    const c = await mkBooking("C", ar(NEXT, "18:00"), { pub: true });
    const d = await mkBooking("D", ar(NEXT, "10:00"));
    const e = await mkBooking("E", ar(NEXT, "23:30"));
    const today = await mkBooking("B", AT("20:00"));

    const r = await runPatientReminders24h(AT("08:00"));
    expect(r).toMatchObject({ kind: "24h", claimed: 3, pushes: 1, mails: 2, errors: 0 });
    expect(bodies()[0]!.body).toBe("Recordatorio: tu turno es el mié 18/2 a las 09:00.");
    expectNoPhi();
    expect(mail.sent.map((m) => [m.to, m.kind]).sort()).toEqual(
      [
        [P.C.email, "booking_reminder_patient"],
        [`${P.E.userId}@test.local`, "booking_reminder_patient"],
      ].sort(),
    );
    const rows = new Map((await marks([a.id, c.id, d.id, e.id, today.id])).map((x) => [x.id, x]));
    for (const x of [a, c, e]) {
      expect(rows.get(x.id)!.patientReminder24hSentAt).not.toBeNull();
      expect(rows.get(x.id)!.updatedAt.getTime()).toBe(x.updatedAt.getTime());
    }
    expect(rows.get(d.id)!.patientReminder24hSentAt).toBeNull();
    expect(rows.get(today.id)!.patientReminder24hSentAt).toBeNull();

    const again = await runPatientReminders24h(AT("08:05"));
    expect(again).toMatchObject({ claimed: 0, pushes: 0, mails: 0 });
    expect(net.calls).toHaveLength(1);
    expect(mail.sent).toHaveLength(2);
  });

  it("[PP-PUSH-I7] /api/cron/hourly: secret inválido o ausente → 401 y nada escrito; con el secret → 200", async () => {
    vi.stubEnv("CRON_SECRET", SECRET);
    const a1 = await mkBooking("A", AT("10:00"));
    const req = (auth?: string) => new Request("http://localhost:3000/api/cron/hourly", { headers: auth ? { authorization: auth } : {} });
    for (const auth of [undefined, "Bearer otro-secreto", `Basic ${SECRET}`, SECRET]) {
      const res = await hourlyRoute(req(auth));
      expect(res.status, String(auth)).toBe(401);
      expect(await res.json()).toEqual({ ok: false });
    }
    expect((await marks([a1.id]))[0]!.patientDayReminderSentAt).toBeNull();
    expect(net.calls).toHaveLength(0);

    const ok = await hourlyRoute(req(`Bearer ${SECRET}`));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ok: true, job: "hourly", dayReminders: { kind: "same_day" } });
  });

  it("[PP-PUSH-I8] cancelado por el consultorio → push (cuenta con dispositivo) o mail (invitado); por el paciente → nada", async () => {
    const a1 = await mkBooking("A", ar(NEXT, "10:00"), { status: "CANCELLED" });
    const c1 = await mkBooking("C", ar(NEXT, "11:00"), { pub: true, status: "CANCELLED" });
    const d1 = await mkBooking("D", ar(NEXT, "12:00"), { status: "CANCELLED" });
    const refs = [a1, c1, d1].map((b, i) => ({
      bookingId: b.id,
      practitionerId,
      scheduledFor: ar(NEXT, `1${i}:00`),
      notify: "cancelled" as const,
    }));
    const now = AT("09:00");

    const byPatient = await notifyPatientsOfClinicBookingChanges(T.tenantId, refs, { userId: null, practitionerId: null }, now);
    expect(byPatient.status).toBe("skipped");
    expect(net.calls).toHaveLength(0);
    expect(mail.sent).toHaveLength(0);

    const r = await notifyPatientsOfClinicBookingChanges(T.tenantId, refs, { userId: T.userId, practitionerId: null }, now);
    expect(r).toMatchObject({ status: "done", pushes: 1, mails: 1 });
    expect(bodies()[0]).toMatchObject({ title: "Kinesio Push Sur", body: "Se canceló tu turno del mié 18/2 a las 10:00." });
    expectNoPhi();
    expect(mail.sent.map((m) => [m.to, m.kind])).toEqual([[P.C.email, "booking_cancelled_patient"]]);

    // Otro consultorio en el ref (tenantId a mano): no se lee nada ajeno.
    net.calls.length = 0;
    mail.sent.length = 0;
    const foreign = await notifyPatientsOfClinicBookingChanges("otro-consultorio", refs, { userId: T.userId, practitionerId: null }, now);
    expect(foreign.status).toBe("skipped");
    expect(net.calls).toHaveLength(0);
  });

  it("[PP-W3F2] M2: una corrida atrasada (09:10, consultorio de las 8) todavía avisa; antes de las 8, nada", async () => {
    const a1 = await mkBooking("A", AT("10:00"));
    const b = await mkBooking("B", AT("12:00"));
    expect((await runPatientDayReminders(AT("07:59"))).claimed).toBe(0);
    const late = await runPatientDayReminders(AT("09:10"));
    expect(late).toMatchObject({ arHour: 9, claimed: 2, pushes: 1, mails: 1 });
    expect(net.calls.map((c) => c.endpoint)).toEqual([endpointA]);
    expect(mail.sent.map((m) => m.to)).toEqual([`${P.B.userId}@test.local`]);
    for (const x of await marks([a1.id, b.id])) expect(x.patientDayReminderSentAt).not.toBeNull();
  });

  it("[PP-W3F3] M2: la corrida de las 8 y la de las 9 dan UN aviso por turno (la marca por turno)", async () => {
    await mkBooking("A", AT("10:00"));
    await mkBooking("C", AT("13:00"), { pub: true });
    const first = await runPatientDayReminders(AT("08:30"));
    expect(first).toMatchObject({ claimed: 2, pushes: 1, mails: 1 });
    const second = await runPatientDayReminders(AT("09:30"));
    expect(second).toMatchObject({ arHour: 9, claimed: 0, pushes: 0, mails: 0 });
    expect(net.calls).toHaveLength(1);
    expect(mail.sent).toHaveLength(1);
  });

  it("[PP-W3F4] M3: el cron reintenta el mail cuando Resend devuelve 429 (respeta retryAfterSec) y sale", async () => {
    await mkBooking("B", AT("12:00"));
    await mkBooking("C", AT("13:00"), { pub: true });
    mail.rateLimited = 2; // el primer intento de cada uno (pool de 2 en paralelo) vuelve 429
    const r = await runPatientDayReminders(AT("08:30"));
    expect(r).toMatchObject({ claimed: 2, mails: 2, notSent: 0 });
    expect(mail.sent.map((m) => m.to).sort()).toEqual([`${P.B.userId}@test.local`, P.C.email].sort());
    expect(mail.attempts).toBe(4);
  });

  it("[PP-W3F5] M3: lo reservado que no salió (429 hasta agotar) se des-reserva y la corrida siguiente lo manda", async () => {
    const b = await mkBooking("B", AT("12:00"));
    const a1 = await mkBooking("A", AT("10:00"));
    mail.rateLimited = Infinity;
    const r = await runPatientDayReminders(AT("08:30"));
    expect(r).toMatchObject({ claimed: 2, pushes: 1, mails: 0, notSent: 1 });
    const rows = new Map((await marks([a1.id, b.id])).map((x) => [x.id, x]));
    // El push salió: su marca queda. El mail no: la marca vuelve a NULL (sin mover `updatedAt`).
    expect(rows.get(a1.id)!.patientDayReminderSentAt).not.toBeNull();
    expect(rows.get(b.id)!.patientDayReminderSentAt).toBeNull();
    expect(rows.get(b.id)!.updatedAt.getTime()).toBe(b.updatedAt.getTime());

    mail.rateLimited = 0;
    const next = await runPatientDayReminders(AT("09:10"));
    expect(next).toMatchObject({ claimed: 1, pushes: 0, mails: 1 });
    expect(mail.sent.map((m) => m.to)).toEqual([`${P.B.userId}@test.local`]);
    expect((await marks([b.id]))[0]!.patientDayReminderSentAt).not.toBeNull();
  });

  it("[PP-W3F6] M3: el paso 5 (cambio del consultorio) reintenta el mail con 429 dentro de su tope", async () => {
    const c1 = await mkBooking("C", ar(NEXT, "11:00"), { pub: true, status: "CANCELLED" });
    mail.rateLimited = 1;
    const r = await notifyPatientsOfClinicBookingChanges(
      T.tenantId,
      [{ bookingId: c1.id, practitionerId, scheduledFor: ar(NEXT, "11:00"), notify: "cancelled" as const }],
      { userId: T.userId, practitionerId: null },
      AT("09:00"),
    );
    expect(r).toMatchObject({ status: "done", mails: 1 });
    expect(mail.sent.map((m) => [m.to, m.kind])).toEqual([[P.C.email, "booking_cancelled_patient"]]);
    expect(mail.attempts).toBe(2);
  });

  it("[PP-W3F12] B4: con el WhatsApp del cambio ya encolado, el paso 5 no manda el mail; el push sí", async () => {
    const a1 = await mkBooking("A", ar(NEXT, "12:00"));
    const c1 = await mkBooking("C", ar(NEXT, "13:00"), { pub: true });
    const refs = [a1, c1].map((b, i) => ({
      bookingId: b.id,
      practitionerId,
      scheduledFor: ar(NEXT, `1${i + 2}:00`),
      prev: { practitionerId, scheduledFor: ar(NEXT, `0${i + 8}:00`) },
      notify: "moved" as const,
    }));
    const by = { userId: T.userId, practitionerId: null };
    // WhatsApp avisó los dos (A tiene además dispositivo; C solo tendría el mail).
    const r = await notifyPatientsOfClinicBookingChanges(T.tenantId, refs, by, AT("09:00"), {
      waNoticed: Promise.resolve(new Set([a1.id, c1.id])),
    });
    expect(r).toMatchObject({ status: "done", pushes: 1, mails: 0 });
    expect(net.calls.map((c) => c.endpoint)).toEqual([endpointA]);
    expect(mail.sent).toHaveLength(0);
    // Control: sin el WhatsApp, C recibe el mail.
    net.calls.length = 0;
    const r2 = await notifyPatientsOfClinicBookingChanges(T.tenantId, refs, by, AT("09:00"), { waNoticed: Promise.resolve(new Set<string>()) });
    expect(r2).toMatchObject({ status: "done", pushes: 1, mails: 1 });
    expect(mail.sent.map((m) => [m.to, m.kind])).toEqual([[P.C.email, "booking_rescheduled_patient"]]);
  });

  // H-PUSH-1 (aplicado por INT-W3): el paso 5 de `afterBookingsCommitted` avisa al paciente cuando el staff cancela
  // con el writer REAL. Antes del handoff fallaba por la razón correcta (`expected [] to deeply equal [ Array(1) ]`).
  it("[PP-PUSH-I10] (H-PUSH-1) cancelar con `setBookingStatus` (staff) → push al paciente del turno", async () => {
    const a1 = await mkBooking("A", ar(NEXT, "10:00"));
    asUser(T.userId);
    const r = await setBookingStatus(a1.id, "CANCELLED", a1.updatedAt.toISOString());
    expect(r).toMatchObject({ ok: true });
    expect(net.calls.map((c) => c.endpoint)).toEqual([endpointA]);
    expect(bodies()[0]).toMatchObject({ title: "Kinesio Push Sur", body: "Se canceló tu turno del mié 18/2 a las 10:00.", audience: "patient" });
    // H-PWA-4 (INT-W3): el ícono es el de la app del consultorio (mismo origen, con la versión vigente), no el logo crudo.
    expect(bodies()[0]!.icon).toMatch(/^\/portal\/c\/[a-z0-9-]+\/icons\/icon-192\.png\?v=[a-z0-9]+$/);
    expectNoPhi();
  });

  it("[PP-PUSH-I9] documento / pago inexistentes o de otro consultorio → nada, sin tirar", async () => {
    expect((await notifyPatientDocumentShared({ tenantId: T.tenantId, documentId: "no-existe" })).status).toBe("skipped");
    expect((await notifyPatientPaymentCredited({ tenantId: T.tenantId, chargeId: "no-existe" })).status).toBe("skipped");
    expect((await notifyPatientPaymentCredited({ tenantId: "", chargeId: "x" })).status).toBe("skipped");
    expect(net.calls).toHaveLength(0);
  });
});
