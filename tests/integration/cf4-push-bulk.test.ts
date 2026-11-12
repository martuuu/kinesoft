/**
 * [CF4-PNW1..3] Avisos push de los write-paths EN LOTE (plan §31, diseño A.4/A.7 bloque PNW): el candado del día, el
 * alta de un plan y «este y los siguientes». Un commit = UN push por destinatario (lo agrega el despachador de PNK,
 * `bookingEventsPushPayload`); acá se prueba que cada writer ETIQUETA sus refs y le pasa `by` al hook.
 *
 * Se mockea SOLO lo externo: `web-push` (el POST cifrado al push service). Las actions son las reales (`getActor` con
 * la sesión de Supabase mockeada, `tests/helpers/actor.ts`); publisher realtime y `next/cache` los mockea el setup.
 * VAPID de test como en `cf4-push-dispatch.test.ts`. Corre igual en `test:integration` y en `:owner`.
 *
 *   [CF4-PNW1] El Titular pone el candado sobre el día de P y cancela sus 5 turnos → 1 push «Se cancelaron 5 turnos
 *              tuyos» con «Del …»; si el candado lo pone el propio P sobre su agenda → nada.
 *   [CF4-PNW2] El Titular crea un plan de 12 sesiones para P → 1 push «Te agendaron 12 turnos»; un plan propio → nada.
 *   [CF4-PNW3] El Titular mueve «este y los siguientes» (4 turnos de P) → 1 push «Se movieron 4 turnos tuyos». Los
 *              refs salen del core (`applyBookingUpdateInTx`, etiquetado `moved` por PNB): el plan no los re-etiqueta.
 */
import { createECDH, randomUUID } from "node:crypto";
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
import { applyDayLock, previewDayLock } from "@/lib/time-blocks";
import { createPlan, previewPlan } from "@/lib/plans";
import { movePlanSeries, previewMovePlanSeries } from "@/lib/plans-move";
import type { PlanCreateInput, PlanPreview, PlanRowResolution } from "@/lib/plans-types";
import {
  addPatient,
  addPractitioner,
  createEphemeralTenant,
  ownerClient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";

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
function stubVapid() {
  vi.stubEnv("WEB_PUSH_VAPID_PUBLIC_KEY", VAPID.publicKey);
  vi.stubEnv("WEB_PUSH_VAPID_PRIVATE_KEY", VAPID.privateKey);
  vi.stubEnv("WEB_PUSH_VAPID_SUBJECT", VAPID.subject);
}
const P256DH = b64url(Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 9)]));
const AUTH = b64url(Buffer.alloc(16, 3));

/** Lunes 10:00 AR. */
const LUN_10 = { v: 1 as const, frequency: "weekly" as const, slots: [{ dow: 1 as const, startMin: 600 }] };

function acceptDefaults(p: PlanPreview): PlanRowResolution[] {
  return p.rows.map((r) => {
    switch (r.defaultResolution) {
      case "move":
        return { index: r.index, kind: "move", at: r.suggestion };
      case "adopt":
        return { index: r.index, kind: "adopt", bookingId: r.flags.duplicate!.bookingId, expectedUpdatedAt: r.flags.duplicate!.updatedAt };
      default:
        return { index: r.index, kind: r.defaultResolution };
    }
  });
}

describe.skipIf(!RUN)("[CF4-PNW] avisos push de los writers en lote", () => {
  let db: PrismaClient;
  let K: EphemeralTenant;
  let P: { userId: string; practitionerId: string };
  let tenantName: string;
  let users: string[] = [];

  const bodies = () => net.calls.map((c) => JSON.parse(c.body) as { title: string; body: string; url: string; tag?: string });

  async function addDevice(userId: string) {
    const endpoint = `https://fcm.googleapis.com/fcm/send/cf4pnw-${uniqueSuffix()}`;
    await prismaService.pushSubscription.create({ data: { userId, endpoint, p256dh: P256DH, auth: AUTH, label: "Chrome en Android" } });
    return endpoint;
  }

  async function newPlan(practitionerId: string, totalSessions: number, startDayKey: string) {
    const patientId = await addPatient(db, K);
    const input: PlanCreateInput = {
      idempotencyKey: randomUUID(),
      patientId,
      discipline: "KINESIOLOGY",
      practitionerId,
      serviceId: K.serviceId,
      locationId: null,
      schedule: LUN_10,
      startDayKey,
      totalSessions,
      pricing: null,
      rows: [],
      stateToken: "x",
    };
    const p = await previewPlan(input);
    if (!p.ok) throw new Error(p.error);
    return createPlan({ ...input, stateToken: p.preview.stateToken, rows: acceptDefaults(p.preview) });
  }

  beforeAll(async () => {
    db = ownerClient();
    K = await createEphemeralTenant(db, { vertical: "KINESIOLOGY", plan: "PRO" });
    P = await addPractitioner(db, K, "PRACTITIONER");
    // El servicio del tenant no está habilitado por defecto para un profesional agregado: sin la fila, el motor de
    // planes rechaza («no está habilitado para el profesional responsable»).
    await db.practitionerService.create({ data: { tenantId: K.tenantId, practitionerId: P.practitionerId, serviceId: K.serviceId } });
    tenantName = (await db.tenant.findUniqueOrThrow({ where: { id: K.tenantId }, select: { name: true } })).name;
    users = [K.userId, P.userId];
  });
  afterAll(async () => {
    if (users.length) await prismaService.pushSubscription.deleteMany({ where: { userId: { in: users } } });
    await K?.cleanup();
    await db?.$disconnect();
  });
  beforeEach(async () => {
    net.calls.length = 0;
    stubVapid();
    await addDevice(P.userId);
    // El Titular también tiene dispositivo: nunca le llega lo que hizo él mismo.
    await addDevice(K.userId);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await prismaService.pushSubscription.deleteMany({ where: { userId: { in: users } } });
  });

  async function fiveBookingsOf(practitionerId: string, day: string) {
    const ids: string[] = [];
    for (const hh of ["09", "10", "11", "12", "13"]) {
      const patientId = await addPatient(db, K);
      const b = await db.booking.create({
        data: {
          tenantId: K.tenantId,
          patientId,
          practitionerId,
          serviceId: K.serviceId,
          scheduledFor: new Date(`${day}T${hh}:00:00-03:00`),
          durationMin: 45,
          status: "CONFIRMED",
          idempotencyKey: `pnw-${uniqueSuffix()}`,
        },
      });
      ids.push(b.id);
    }
    return ids;
  }

  async function lockDay(day: string) {
    const prev = await previewDayLock({ dayKey: day, practitionerIds: [P.practitionerId], allDay: true });
    if (!prev.ok) throw new Error(prev.error);
    return applyDayLock({
      dayKey: day,
      practitionerIds: [P.practitionerId],
      allDay: true,
      reason: "Congreso",
      bookingsDecision: "cancel",
      expectedAffectedIds: prev.data.affected.map((a) => a.id),
    });
  }

  it("[CF4-PNW1] candado del Titular que cancela 5 turnos de P → 1 push «Se cancelaron 5 turnos tuyos»; el de P mismo → nada", async () => {
    const DAY = "2030-03-12"; // martes
    await fiveBookingsOf(P.practitionerId, DAY);
    asUser(K.userId);
    const r = await lockDay(DAY);
    expect(r).toMatchObject({ ok: true });
    expect(await db.booking.count({ where: { tenantId: K.tenantId, practitionerId: P.practitionerId, status: "CANCELLED" } })).toBe(5);
    // Un solo push (al único dispositivo de P), nada al Titular.
    expect(net.calls).toHaveLength(1);
    expect(bodies()[0]).toMatchObject({
      title: "Se cancelaron 5 turnos tuyos",
      body: `Del mar 12/3 · ${tenantName}`,
      url: "/agenda?date=2030-03-12&view=timeline",
    });
    // Sin nombres de pacientes (la factory los llama con nombre y apellido; ningún nombre de persona viaja).
    expect(JSON.stringify(net.calls)).not.toMatch(/Kine |Staff /);

    // El propio P pone el candado sobre su agenda: no se avisa a sí mismo.
    net.calls.length = 0;
    const DAY2 = "2030-03-13";
    await fiveBookingsOf(P.practitionerId, DAY2);
    asUser(P.userId);
    expect(await lockDay(DAY2)).toMatchObject({ ok: true });
    expect(net.calls).toHaveLength(0);
  });

  it("[CF4-PNW2] el Titular crea un plan de 12 sesiones para P → 1 push «Te agendaron 12 turnos»; su propio plan → nada", async () => {
    asUser(K.userId);
    const r = await newPlan(P.practitionerId, 12, "2030-04-01");
    expect(r).toMatchObject({ ok: true, idempotent: false });
    expect(net.calls).toHaveLength(1);
    expect(bodies()[0]).toMatchObject({
      title: "Te agendaron 12 turnos",
      body: `Desde el lun 1/4 · ${tenantName}`,
      url: "/agenda?date=2030-04-01&view=timeline",
    });

    net.calls.length = 0;
    const own = await newPlan(K.practitionerId, 3, "2030-04-01");
    expect(own).toMatchObject({ ok: true, idempotent: false });
    expect(net.calls).toHaveLength(0);
  });

  it("[CF4-PNW3] mover «este y los siguientes» (4 turnos de P) → 1 push «Se movieron 4 turnos tuyos»", async () => {
    asUser(K.userId);
    const created = await newPlan(P.practitionerId, 5, "2030-06-03");
    if (!created.ok) throw new Error(JSON.stringify(created));
    const sessions = await db.session.findMany({ where: { programId: created.programId }, orderBy: { index: "asc" } });
    net.calls.length = 0;

    const at = "2030-06-10T14:00:00.000Z"; // 11:00 AR (era 10:00)
    const p = await previewMovePlanSeries({ programId: created.programId, fromSessionId: sessions[1].id, at });
    if (!p.ok) throw new Error(p.error);
    const r = await movePlanSeries({
      programId: created.programId,
      fromSessionId: sessions[1].id,
      at,
      rows: acceptDefaults(p.preview),
      stateToken: p.preview.stateToken,
    });
    expect(r).toMatchObject({ ok: true, data: { movedBookings: 4 } });
    expect(net.calls).toHaveLength(1);
    expect(bodies()[0]).toMatchObject({ title: "Se movieron 4 turnos tuyos", body: `Desde el lun 10/6 · ${tenantName}` });

    // Lo mueve el propio P (paciente a su cargo, para que pueda agendar el plan): nada.
    const program = await db.treatmentProgram.findUniqueOrThrow({ where: { id: created.programId }, select: { patientId: true } });
    await db.patient.update({ where: { id: program.patientId }, data: { assignedPractitionerId: P.practitionerId } });
    net.calls.length = 0;
    asUser(P.userId);
    const p2 = await previewMovePlanSeries({ programId: created.programId, fromSessionId: sessions[1].id, at: "2030-06-10T15:00:00.000Z" });
    if (!p2.ok) throw new Error(p2.error);
    const r2 = await movePlanSeries({
      programId: created.programId,
      fromSessionId: sessions[1].id,
      at: "2030-06-10T15:00:00.000Z",
      rows: acceptDefaults(p2.preview),
      stateToken: p2.preview.stateToken,
    });
    expect(r2).toMatchObject({ ok: true });
    expect(net.calls).toHaveLength(0);
  });
});
