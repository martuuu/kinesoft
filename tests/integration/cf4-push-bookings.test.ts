/**
 * [CF4-PNB] Avisos push por evento desde los writers de turnos (plan §31, diseño A.4 «PNB», A.7): las actions REALES de
 * `lib/bookings.ts` (y el core `applyBookingUpdateInTx` de `lib/bookings-core.ts`) etiquetan los refs con `notify` y le
 * pasan `by` a `afterBookingsCommitted`; el paso 4 del hook manda el push.
 *
 * Se mockea SOLO lo externo: `web-push` (la red) y los clientes de `@/lib/db` con el contador de sentencias (el código
 * bajo test es el real). Sesión de Supabase, publisher realtime y `next/cache` los mockea el setup. Corre en los dos
 * roles (`test:integration` = kinesoft_app, `:owner` = BYPASSRLS).
 *
 *   [CF4-PNB1] Cancelar (la Secretaria, `setBookingStatus`) y borrar (el Titular, `deleteBooking`) un turno de P →
 *              «Se canceló un turno tuyo», sin el nombre del paciente. «Ausente» y reactivar → nada.
 *   [CF4-PNB2] Mover de horario (`updateBooking`) → «Se movió un turno tuyo» con el horario viejo y el nuevo. El
 *              profesional de un turno no cambia por edición (hallazgo 15: no hay camino en este writer).
 *   [CF4-PNB3] Editar notas → ni push ni sentencias extra (mismo conteo con VAPID prendido que apagado). Lo que hace
 *              el propio P sobre su turno → nada.
 *   [CF4-PNB4] Alta (`createBooking`) por la Secretaria → «Turno nuevo para vos»; el replay idempotente no repite.
 *              Lote de 20 (`createBookingsBatch`) → UN push por dispositivo, «Te agendaron 20 turnos».
 *   [CF4-PNB5] Recepción: «Llegó» → «Llegó tu paciente» con TTL 900; «Llamar» y «En atención» → nada.
 */
import { createECDH, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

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

import type { BookingStatus, PrismaClient } from "@prisma/client";
import { prismaService } from "@/lib/db";
import {
  createBooking,
  createBookingsBatch,
  archiveBooking,
  markReceptionAction,
  setBookingStatus,
  updateBooking,
} from "@/lib/bookings";
import { localToARIso } from "@/lib/datetime-ar";
import { asUser } from "@/tests/helpers/actor";
import { measure } from "@/tests/helpers/query-counter";
import {
  addPatient,
  addPractitioner,
  addStaff,
  createEphemeralTenant,
  ownerClient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";

function b64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
// La privada de P-256 sale con 31 bytes 1 de cada 256 veces (cero adelante) y no pasa `VAPID_PRIVATE_SHAPE`
// (43 caracteres): `webPushVapid()` daría null y el test fallaría al azar. Lo vio PP-PUSH en cf2-push-subscriptions;
// INT-W3 regenera en todos los pares VAPID de prueba hasta que la privada tenga 32 bytes.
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
/** Lo que el drawer manda cuando la Secretaria confirma todo: el test mira el aviso, no la disponibilidad. */
const FORCE = {
  allowOverbooking: true,
  allowPatientOverlap: true,
  allowOutOfHours: true,
  allowBlocked: true,
  allowRoomConflict: true,
  allowIntervalCap: true,
  allowOtherService: true,
} as const;
const PATIENT_FIRST = "Rigoberta";
const PATIENT_LAST = "Zapiola";

type Body = { title: string; body: string; url: string; tag?: string };

describe.skipIf(!RUN)("[CF4-PNB] push desde los writers de turnos", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let P: { userId: string; practitionerId: string };
  let SEC: { userId: string };
  let pat: string;
  /** Servicio de todo el consultorio: el default de la factory es del Titular y P no lo tiene habilitado. */
  let svc: string;
  let users: string[] = [];
  let devices: string[] = [];

  const bodies = () => net.calls.map((c) => JSON.parse(c.body) as Body);
  const titles = () => bodies().map((b) => b.title);

  async function addDevice(userId: string) {
    const endpoint = `https://fcm.googleapis.com/fcm/send/cf4pnb-${uniqueSuffix()}`;
    await prismaService.pushSubscription.create({ data: { userId, endpoint, p256dh: P256DH, auth: AUTH, label: "Chrome en Android" } });
    return endpoint;
  }

  /** Turno sembrado con el owner client (no pasa por ningún writer → no avisa). */
  async function seed(o: { when: Date; status?: BookingStatus; practitionerId?: string }) {
    return db.booking.create({
      data: {
        tenantId: T.tenantId,
        practitionerId: o.practitionerId ?? P.practitionerId,
        serviceId: svc,
        patientId: pat,
        scheduledFor: o.when,
        durationMin: 45,
        status: o.status ?? "CONFIRMED",
        idempotencyKey: randomUUID(),
      },
    });
  }

  function expectNoPhi() {
    const all = JSON.stringify(net.calls);
    expect(all).not.toContain(PATIENT_FIRST);
    expect(all).not.toContain(PATIENT_LAST);
  }

  beforeAll(async () => {
    db = ownerClient();
    // Clínica: «Llamar» (Sala de Espera) es del plan Clínica / Libre (PL-2f).
    T = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    P = await addPractitioner(db, T);
    SEC = await addStaff(db, T, "ASSISTANT");
    pat = await addPatient(db, T, { firstName: PATIENT_FIRST, lastName: PATIENT_LAST, assignedPractitionerId: P.practitionerId });
    svc = (
      await db.service.create({
        data: { tenantId: T.tenantId, practitionerId: null, name: "Consulta general", durationMin: 45, priceCents: 0 },
        select: { id: true },
      })
    ).id;
    users = [T.userId, P.userId, SEC.userId];
  });
  afterAll(async () => {
    if (users.length) await prismaService.pushSubscription.deleteMany({ where: { userId: { in: users } } });
    await T?.cleanup();
    await db?.$disconnect();
  });
  beforeEach(async () => {
    net.calls.length = 0;
    stubVapid(true);
    // Dos dispositivos de P: cada aviso sale una vez a cada uno.
    devices = [await addDevice(P.userId), await addDevice(P.userId)];
    // La Secretaria y el Titular también tienen dispositivo: nunca les llega lo que hacen ellos.
    await addDevice(SEC.userId);
    await addDevice(T.userId);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await prismaService.pushSubscription.deleteMany({ where: { userId: { in: users } } });
  });

  /** Exactamente un aviso a cada dispositivo de P, con este título. */
  function expectOnePushToP(title: string): Body {
    expect(net.calls.map((c) => c.endpoint).sort()).toEqual([...devices].sort());
    expect(new Set(titles())).toEqual(new Set([title]));
    expectNoPhi();
    return bodies()[0];
  }

  it("[CF4-PNB1] cancelar (Secretaria) o borrar (Titular) un turno de P → «Se canceló un turno tuyo»; ausente/reactivar → nada", async () => {
    const b = await seed({ when: ar("2031-04-07", "10:30") });
    asUser(SEC.userId);
    const r = await setBookingStatus(b.id, "CANCELLED", b.updatedAt.toISOString());
    expect(r).toMatchObject({ ok: true });
    const body = expectOnePushToP("Se canceló un turno tuyo");
    expect(body).toMatchObject({ tag: `bk-cxl-${b.id}`, url: "/agenda?date=2031-04-07&view=timeline" });
    expect(body.body).toMatch(/^lun 7\/4 · 10:30 · /);

    // Reactivar (CANCELLED → CONFIRMED) no avisa (D-CF4-3).
    net.calls.length = 0;
    const re = await setBookingStatus(b.id, "CONFIRMED", r.ok ? r.data.updatedAt.toISOString() : "", FORCE);
    expect(re).toMatchObject({ ok: true });
    expect(net.calls).toHaveLength(0);

    // «Ausente» tampoco.
    const ns = await setBookingStatus(b.id, "NO_SHOW", re.ok ? re.data.updatedAt.toISOString() : "");
    expect(ns).toMatchObject({ ok: true });
    expect(net.calls).toHaveLength(0);

    // Borrar (el Titular: `deleteBooking` exige acceso full) un turno vivo de P → cancelado.
    const d = await seed({ when: ar("2031-04-08", "09:00") });
    asUser(T.userId);
    expect(await archiveBooking(d.id, d.updatedAt.toISOString())).toMatchObject({ ok: true });
    expect(expectOnePushToP("Se canceló un turno tuyo").tag).toBe(`bk-cxl-${d.id}`);

    // Borrar uno ya cancelado no avisa de nuevo.
    net.calls.length = 0;
    const dc = await seed({ when: ar("2031-04-08", "11:00"), status: "CANCELLED" });
    expect(await archiveBooking(dc.id, dc.updatedAt.toISOString())).toMatchObject({ ok: true });
    expect(net.calls).toHaveLength(0);
  });

  it("[CF4-PNB2] mover de horario → «Se movió un turno tuyo» (viejo → nuevo); el profesional no cambia por edición", async () => {
    const b = await seed({ when: ar("2031-04-09", "10:30") });
    asUser(SEC.userId);
    const r = await updateBooking({ id: b.id, scheduledFor: ar("2031-04-10", "09:00").toISOString(), expectedUpdatedAt: b.updatedAt.toISOString(), ...FORCE });
    expect(r).toMatchObject({ ok: true });
    const body = expectOnePushToP("Se movió un turno tuyo");
    expect(body.body).toMatch(/^mié 9\/4 10:30 → jue 10\/4 09:00 · /);
    expect(body.tag).toBe(`bk-mv-${b.id}-${ar("2031-04-10", "09:00").getTime()}`);
    expect(body.url).toBe("/agenda?date=2031-04-10&view=timeline");

    // Hallazgo 15: `BookingUpdate` no trae `practitionerId` (zod lo descarta): un turno no cambia de profesional por
    // este camino, así que no hay «nuevo para el otro / cancelado para P» que armar acá. Si algún día lo trae, este
    // test se rompe y obliga a decidir el aviso.
    net.calls.length = 0;
    const Q = await addPractitioner(db, T);
    users.push(Q.userId);
    await addDevice(Q.userId);
    const cur = await db.booking.findUniqueOrThrow({ where: { id: b.id } });
    const moved = await updateBooking({
      id: b.id,
      scheduledFor: ar("2031-04-10", "11:00").toISOString(),
      expectedUpdatedAt: cur.updatedAt.toISOString(),
      ...FORCE,
      ...({ practitionerId: Q.practitionerId } as object),
    });
    expect(moved).toMatchObject({ ok: true });
    expect((await db.booking.findUniqueOrThrow({ where: { id: b.id } })).practitionerId).toBe(P.practitionerId);
    expectOnePushToP("Se movió un turno tuyo");
  });

  it("[CF4-PNB3] editar notas → sin push y sin sentencias extra; lo que hace el propio P → nada", async () => {
    asUser(SEC.userId);
    const a = await seed({ when: ar("2031-04-11", "10:30") });
    const c = await seed({ when: ar("2031-04-11", "12:30") });

    stubVapid(false);
    const off = await measure(() => updateBooking({ id: a.id, notes: "nota", expectedUpdatedAt: a.updatedAt.toISOString() }));
    expect(off.result).toMatchObject({ ok: true });
    stubVapid(true);
    const on = await measure(() => updateBooking({ id: c.id, notes: "nota", expectedUpdatedAt: c.updatedAt.toISOString() }));
    expect(on.result).toMatchObject({ ok: true });
    expect(on.m.statements).toBe(off.m.statements);
    expect(net.calls).toHaveLength(0);

    // P cancela y mueve su propio turno: no se avisa a sí mismo (ni por profesional ni por usuario).
    asUser(P.userId);
    const own = await seed({ when: ar("2031-04-11", "15:00") });
    const mv = await updateBooking({ id: own.id, scheduledFor: ar("2031-04-11", "16:00").toISOString(), expectedUpdatedAt: own.updatedAt.toISOString(), ...FORCE });
    expect(mv).toMatchObject({ ok: true });
    const cx = await setBookingStatus(own.id, "CANCELLED", mv.ok ? mv.data.updatedAt.toISOString() : "");
    expect(cx).toMatchObject({ ok: true });
    expect(net.calls).toHaveLength(0);
  });

  it("[CF4-PNB4] alta de la Secretaria → «Turno nuevo para vos» (el replay no repite); lote de 20 → un push", async () => {
    asUser(SEC.userId);
    const key = randomUUID();
    const input = {
      patientId: pat,
      serviceId: svc,
      practitionerId: P.practitionerId,
      scheduledFor: ar("2031-04-14", "10:30").toISOString(),
      durationMin: 45,
      idempotencyKey: key,
      ...FORCE,
    };
    const r = await createBooking(input);
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
    const body = expectOnePushToP("Turno nuevo para vos");
    expect(body.tag).toBe(`bk-new-${r.ok ? r.data.id : ""}`);

    net.calls.length = 0;
    const again = await createBooking(input);
    expect(again).toMatchObject({ ok: true });
    expect(net.calls).toHaveLength(0);

    const pat2 = await addPatient(db, T, { firstName: PATIENT_FIRST, lastName: PATIENT_LAST, assignedPractitionerId: P.practitionerId });
    const batch = await createBookingsBatch({
      patientId: pat2,
      serviceId: svc,
      practitionerId: P.practitionerId,
      scheduledFor: ar("2031-05-05", "10:00").toISOString(),
      count: 20,
      idempotencyKey: randomUUID(),
      ...FORCE,
    } as Parameters<typeof createBookingsBatch>[0]);
    expect(batch).toMatchObject({ ok: true, data: { created: 20 } });
    expect(expectOnePushToP("Te agendaron 20 turnos").tag).toMatch(/^bk-agg-/);
  });

  it("[CF4-PNB5] «Llegó» → «Llegó tu paciente» con TTL 900; «Llamar» y «En atención» → nada", async () => {
    asUser(SEC.userId);
    const b = await seed({ when: new Date() });
    const r1 = await markReceptionAction(b.id, "llego", b.updatedAt.toISOString());
    expect(r1).toMatchObject({ ok: true });
    expect(expectOnePushToP("Llegó tu paciente").tag).toBe(`bk-arr-${b.id}`);
    for (const c of net.calls) expect(c.options.TTL).toBe(900);

    net.calls.length = 0;
    const r2 = await markReceptionAction(b.id, "llamar", r1.ok ? r1.data.updatedAt : "");
    expect(r2).toMatchObject({ ok: true });
    const r3 = await markReceptionAction(b.id, "en-atencion", r2.ok ? r2.data.updatedAt : "");
    expect(r3).toMatchObject({ ok: true });
    // «Deshacer» tampoco avisa.
    const r4 = await markReceptionAction(b.id, "deshacer", r3.ok ? r3.data.updatedAt : "");
    expect(r4).toMatchObject({ ok: true });
    expect(net.calls).toHaveLength(0);
  });
});
