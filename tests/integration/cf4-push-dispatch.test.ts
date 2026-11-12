/**
 * [CF4-PNK10..16] Avisos push por evento (plan §31, diseño A.3/A.5/A.7) contra la base real: el paso 4 de
 * `afterBookingsCommitted` (lib/booking-events-internal.ts → lib/push-events-internal.ts) y `notifyPatientPush`.
 *
 * Se mockea SOLO lo externo: `web-push` (la red: el POST cifrado al push service, con un contador de cargas del módulo)
 * y los clientes de `@/lib/db` se cambian por los que cuentan sentencias (tests/helpers/query-counter.ts: el código bajo
 * test es el real, solo se le cuelga un listener). Publisher realtime y `next/cache` los mockea el setup. Corre igual
 * en `test:integration` y en `:owner`: todo el paso escribe y lee por el canal service.
 *
 * En W1 nadie etiqueta refs ni llama a `notifyPatientPush` todavía (eso es W2): acá se llama al hook con refs armados
 * como los va a armar cada writer, y a `notifyPatientPush` directo.
 *
 *   [CF4-PNK10] VAPID apagado: 0 sentencias, `web-push` ni se carga (hook y `notifyPatientPush`).
 *   [CF4-PNK11] VAPID prendido, cambio hecho por el mismo profesional / refs sin etiqueta / sin `by`: 0 sentencias.
 *   [CF4-PNK12] Profesional sin dispositivo: 1 sentencia y `web-push` sigue sin cargarse.
 *   [CF4-PNK13] La Secretaria le da un turno a P (2 dispositivos): un push «Turno nuevo para vos» a cada uno, sin
 *               nombres; «Llegó» sale con TTL 900; 20 altas en un commit → un solo push por dispositivo.
 *   [CF4-PNK14] Preferencia apagada, membresía suspendida, usuario deshabilitado u otro consultorio: no sale nada.
 *   [CF4-PNK15] Push service colgado: el hook vuelve en ~3 s y no tira.
 *   [CF4-PNK16] `notifyPatientPush`: staff → asignado + Titular(es) sin el actor ni el ADMIN; turnero → solo Titular(es)
 *               sin el asignado; reasignación → solo el nuevo; el único Titular que se carga a sí mismo → nadie.
 */
import { createECDH } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

type Behaviour = { kind: "ok" } | { kind: "hang" };
const net = vi.hoisted(() => ({
  loads: 0,
  calls: [] as { endpoint: string; body: string; options: Record<string, unknown> }[],
  byEndpoint: new Map<string, { kind: "ok" } | { kind: "hang" }>(),
}));
vi.mock("web-push", () => {
  net.loads += 1;
  const sendNotification = (sub: { endpoint: string }, body: string, options: Record<string, unknown>) => {
    net.calls.push({ endpoint: sub.endpoint, body, options });
    const b = net.byEndpoint.get(sub.endpoint) ?? { kind: "ok" };
    if (b.kind === "hang") return new Promise(() => {});
    return Promise.resolve({ statusCode: 201, body: "", headers: {} });
  };
  return { default: { sendNotification }, sendNotification };
});

import type { PrismaClient } from "@prisma/client";
import { prismaService } from "@/lib/db";
import { afterBookingsCommitted, type BookingChangeRef } from "@/lib/booking-events-internal";
import { notifyPatientPush } from "@/lib/push-events-internal";
import { measure } from "@/tests/helpers/query-counter";
import {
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

// Futuro (2030): el filtro de «más de 1 h en el pasado» no interviene. lun 4/11/2030 10:30 AR = 13:30Z.
const WHEN = new Date("2030-11-04T13:30:00.000Z");
const plusDays = (n: number) => new Date(WHEN.getTime() + n * 86_400_000);

describe.skipIf(!RUN)("[CF4-PNK] avisos push por evento", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let B: EphemeralTenant;
  let P: { userId: string; practitionerId: string };
  let Q: { userId: string; practitionerId: string };
  let CO: { userId: string; practitionerId: string };
  let SEC: { userId: string };
  let ADM: { userId: string };
  let users: string[] = [];

  const bySec = () => ({ userId: SEC.userId, practitionerId: null });
  const refFor = (practitionerId: string, over: Partial<BookingChangeRef> = {}): BookingChangeRef => ({
    bookingId: `bk-${uniqueSuffix()}`,
    practitionerId,
    scheduledFor: WHEN,
    ...over,
  });
  async function addDevice(userId: string, behaviour?: Behaviour) {
    const endpoint = `https://fcm.googleapis.com/fcm/send/cf4pnk-${uniqueSuffix()}`;
    await prismaService.pushSubscription.create({ data: { userId, endpoint, p256dh: P256DH, auth: AUTH, label: "Chrome en Android" } });
    if (behaviour) net.byEndpoint.set(endpoint, behaviour);
    return endpoint;
  }
  const bodies = () => net.calls.map((c) => JSON.parse(c.body) as { title: string; body: string; url: string; tag?: string });

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    B = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    P = await addPractitioner(db, A);
    Q = await addPractitioner(db, A);
    CO = await addPractitioner(db, A);
    await db.membership.update({ where: { userId_tenantId: { userId: CO.userId, tenantId: A.tenantId } }, data: { grantCoOwner: true } });
    SEC = await addStaff(db, A, "ASSISTANT");
    ADM = await addStaff(db, A, "ADMIN", { grantSettings: true });
    users = [A.userId, B.userId, P.userId, Q.userId, CO.userId, SEC.userId, ADM.userId];
  });
  afterAll(async () => {
    if (users.length) {
      await prismaService.pushSubscription.deleteMany({ where: { userId: { in: users } } });
      await db.userPreferences.deleteMany({ where: { userId: { in: users } } });
    }
    await A?.cleanup();
    await B?.cleanup();
    await db?.$disconnect();
  });
  beforeEach(() => {
    net.calls.length = 0;
    net.byEndpoint.clear();
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await prismaService.pushSubscription.deleteMany({ where: { userId: { in: users } } });
    await db.userPreferences.deleteMany({ where: { userId: { in: users } } });
  });

  // Los tres primeros, en este orden a propósito: después del primer envío `web-push` queda en el cache de imports.
  it("[CF4-PNK10] VAPID apagado: 0 sentencias y web-push ni se carga", async () => {
    stubVapid(false);
    await addDevice(P.userId);
    const { m } = await measure(() =>
      afterBookingsCommitted(A.tenantId, [refFor(P.practitionerId, { notify: "created" })], { by: bySec() })
    );
    expect(m.statements).toBe(0);
    const { result, m: m2 } = await measure(() =>
      notifyPatientPush(A.tenantId, bySec(), { kind: "new", patientId: "pat-x", assignedPractitionerId: P.practitionerId, source: "staff" })
    );
    expect(result.status).toBe("off");
    expect(m2.statements).toBe(0);
    expect(net.loads).toBe(0);
    expect(net.calls).toHaveLength(0);
  });

  it("[CF4-PNK11] VAPID prendido y hecho por el mismo profesional, sin etiqueta o sin `by`: 0 sentencias", async () => {
    stubVapid(true);
    await addDevice(P.userId);
    const self = { userId: P.userId, practitionerId: P.practitionerId };
    for (const [refs, opts] of [
      [[refFor(P.practitionerId, { notify: "created" })], { by: self }],
      [[refFor(P.practitionerId), refFor(Q.practitionerId, { kind: "reception" })], { by: bySec() }],
      [[refFor(P.practitionerId, { notify: "cancelled" })], {}],
      // Un turno de hace 2 h (D-CF4-3).
      [[refFor(P.practitionerId, { notify: "cancelled", scheduledFor: new Date(Date.now() - 2 * 3_600_000) })], { by: bySec() }],
    ] as const) {
      const { m } = await measure(() => afterBookingsCommitted(A.tenantId, refs, opts));
      expect(m.statements).toBe(0);
    }
    expect(net.loads).toBe(0);
    expect(net.calls).toHaveLength(0);
  });

  it("[CF4-PNK12] profesional sin dispositivo: 1 sentencia y web-push sigue sin cargarse", async () => {
    stubVapid(true);
    const { m } = await measure(() =>
      afterBookingsCommitted(A.tenantId, [refFor(P.practitionerId, { notify: "created" })], { by: bySec() })
    );
    expect(m.statements).toBe(1);
    expect(net.loads).toBe(0);
    expect(net.calls).toHaveLength(0);
  });

  it("[CF4-PNK13] la Secretaria le da turnos a P: un push por dispositivo, sin nombres; «Llegó» con TTL 900", async () => {
    stubVapid(true);
    const d1 = await addDevice(P.userId);
    const d2 = await addDevice(P.userId);
    // Q también tiene dispositivo pero el turno no es suyo: no le llega nada.
    await addDevice(Q.userId);

    const r = refFor(P.practitionerId, { notify: "created" });
    const { m } = await measure(() => afterBookingsCommitted(A.tenantId, [r], { by: bySec() }));
    expect(net.calls.map((c) => c.endpoint).sort()).toEqual([d1, d2].sort());
    for (const b of bodies()) {
      expect(b).toEqual({
        title: "Turno nuevo para vos",
        body: `lun 4/11 · 10:30 · ${A.slug.replace("test-", "Test ")}`,
        url: "/agenda?date=2030-11-04&view=timeline",
        tag: `bk-new-${r.bookingId}`,
      });
    }
    for (const c of net.calls) expect(c.options.TTL).toBe(3600);
    // 1 destinatarios + 1 dispositivos de P + 1 update por dispositivo.
    expect(m.statements).toBe(4);
    // Ni el nombre de nadie del consultorio (la factory los llama «Kine …» / «Staff …»).
    expect(JSON.stringify(net.calls)).not.toMatch(/Kine |Staff /);

    net.calls.length = 0;
    await afterBookingsCommitted(A.tenantId, [refFor(P.practitionerId, { kind: "reception", notify: "arrived" })], { by: bySec() });
    expect(net.calls).toHaveLength(2);
    for (const c of net.calls) {
      expect(c.options.TTL).toBe(900);
      expect(JSON.parse(c.body).title).toBe("Llegó tu paciente");
    }

    net.calls.length = 0;
    const batch = Array.from({ length: 20 }, (_, i) => refFor(P.practitionerId, { notify: "created", scheduledFor: plusDays(i) }));
    await afterBookingsCommitted(A.tenantId, batch, { by: bySec() });
    expect(net.calls).toHaveLength(2);
    expect(bodies()[0]).toMatchObject({ title: "Te agendaron 20 turnos", tag: `bk-agg-${batch[0].bookingId}` });

    // El paciente / sistema (`userId: null`) también avisa al profesional.
    net.calls.length = 0;
    await afterBookingsCommitted(A.tenantId, [refFor(P.practitionerId, { notify: "cancelled" })], { by: { userId: null, practitionerId: null } });
    expect(bodies().map((b) => b.title)).toEqual(["Se canceló un turno tuyo", "Se canceló un turno tuyo"]);
  });

  it("[CF4-PNK14] preferencia apagada, suspendido, deshabilitado u otro consultorio: no sale nada", async () => {
    stubVapid(true);
    await addDevice(P.userId);
    const send = (practitionerId: string, notify: BookingChangeRef["notify"] = "created", tenantId = A.tenantId) =>
      afterBookingsCommitted(tenantId, [refFor(practitionerId, { notify })], { by: bySec() });

    // Preferencia: apaga «Turno nuevo para vos» pero no «cancelado».
    await db.userPreferences.create({ data: { userId: P.userId, notificationPrefs: { push: { bookingForMe: false } } } });
    await send(P.practitionerId, "created");
    expect(net.calls).toHaveLength(0);
    await send(P.practitionerId, "cancelled");
    expect(net.calls).toHaveLength(1);
    await db.userPreferences.deleteMany({ where: { userId: P.userId } });
    net.calls.length = 0;

    // Membresía suspendida.
    const key = { userId_tenantId: { userId: P.userId, tenantId: A.tenantId } };
    await db.membership.update({ where: key, data: { disabledAt: new Date() } });
    try {
      await send(P.practitionerId);
      expect(net.calls).toHaveLength(0);
    } finally {
      await db.membership.update({ where: key, data: { disabledAt: null } });
    }
    // Usuario deshabilitado en Plataforma.
    await db.userProfile.update({ where: { id: P.userId }, data: { disabledAt: new Date(), disabledReason: "test" } });
    try {
      await send(P.practitionerId);
      expect(net.calls).toHaveLength(0);
    } finally {
      await db.userProfile.update({ where: { id: P.userId }, data: { disabledAt: null, disabledReason: null } });
    }
    // Otro consultorio: el profesional de A en un hook de B (`tenantId` a mano: en :owner es la única barrera).
    await send(P.practitionerId, "created", B.tenantId);
    expect(net.calls).toHaveLength(0);

    // Control: de vuelta todo normal, sale.
    await send(P.practitionerId);
    expect(net.calls).toHaveLength(1);
  });

  it("[CF4-PNK15] push service colgado: el hook vuelve en ~3 s y no tira", async () => {
    stubVapid(true);
    await addDevice(P.userId, { kind: "hang" });
    const t0 = Date.now();
    await expect(
      afterBookingsCommitted(A.tenantId, [refFor(P.practitionerId, { notify: "created" })], { by: bySec() })
    ).resolves.toBeUndefined();
    const ms = Date.now() - t0;
    // Tope de 3 s + margen por carga de la máquina (el timer corta; lo que sobra es el event loop).
    expect(ms).toBeLessThan(4000);
    expect(net.calls).toHaveLength(1);

    // «Llegó»: tope de 2 s.
    const t1 = Date.now();
    await afterBookingsCommitted(A.tenantId, [refFor(P.practitionerId, { kind: "reception", notify: "arrived" })], { by: bySec() });
    expect(Date.now() - t1).toBeLessThan(2500);
  }, 15_000);

  it("[CF4-PNK16] notifyPatientPush: staff, turnero, reasignación y el Titular que se carga a sí mismo", async () => {
    stubVapid(true);
    for (const u of [A.userId, P.userId, Q.userId, CO.userId, SEC.userId, ADM.userId]) await addDevice(u);
    const byEndpointUser = new Map(
      (await prismaService.pushSubscription.findMany({ where: { userId: { in: users } }, select: { endpoint: true, userId: true } })).map(
        (r) => [r.endpoint, r.userId]
      )
    );
    const delivered = () =>
      net.calls.map((c) => ({ userId: byEndpointUser.get(c.endpoint), title: (JSON.parse(c.body) as { title: string }).title }));
    const sortU = (xs: { userId?: string; title: string }[]) => [...xs].sort((a, b) => String(a.userId).localeCompare(String(b.userId)));

    // Staff: la Secretaria carga un paciente para P → P «a tu cargo» + Titular y co-titular «Paciente nuevo»; ni ella,
    // ni Q, ni el ADMIN.
    const { result, m } = await measure(() =>
      notifyPatientPush(A.tenantId, bySec(), { kind: "new", patientId: "pat1", assignedPractitionerId: P.practitionerId, source: "staff" })
    );
    expect(sortU(delivered())).toEqual(
      sortU([
        { userId: P.userId, title: "Paciente nuevo a tu cargo" },
        { userId: A.userId, title: "Paciente nuevo" },
        { userId: CO.userId, title: "Paciente nuevo" },
      ])
    );
    expect(result).toMatchObject({ status: "done", recipients: 3, sent: 3, failed: 0 });
    // 1 destinatarios + por destinatario (1 dispositivos + 1 update).
    expect(m.statements).toBe(1 + 3 * 2);
    expect(net.calls.map((c) => JSON.parse(c.body).url)).toEqual(Array(3).fill("/pacientes/pat1"));

    // El co-titular asignado y el Titular que carga: recibe solo el co-titular, con «a tu cargo» (uno solo).
    net.calls.length = 0;
    await notifyPatientPush(A.tenantId, { userId: A.userId, practitionerId: A.practitionerId }, {
      kind: "new", patientId: "pat2", assignedPractitionerId: CO.practitionerId, source: "staff",
    });
    expect(delivered()).toEqual([{ userId: CO.userId, title: "Paciente nuevo a tu cargo" }]);

    // Turnero: solo Titular(es), menos el asignado (a CO ya le llega el aviso del turno online de CF2).
    net.calls.length = 0;
    await notifyPatientPush(A.tenantId, { userId: null, practitionerId: null }, {
      kind: "new", patientId: "pat3", assignedPractitionerId: CO.practitionerId, source: "turnero",
    });
    expect(delivered()).toEqual([{ userId: A.userId, title: "Paciente nuevo" }]);

    // Reasignación: solo el nuevo asignado.
    net.calls.length = 0;
    await notifyPatientPush(A.tenantId, bySec(), { kind: "assigned", patientId: "pat4", assignedPractitionerId: Q.practitionerId, source: "staff" });
    expect(delivered()).toEqual([{ userId: Q.userId, title: "Te asignaron un paciente" }]);

    // Preferencia «Paciente nuevo» apagada en Q: no le llega la reasignación.
    await db.userPreferences.create({ data: { userId: Q.userId, notificationPrefs: { push: { patientNew: false } } } });
    net.calls.length = 0;
    await notifyPatientPush(A.tenantId, bySec(), { kind: "assigned", patientId: "pat4", assignedPractitionerId: Q.practitionerId, source: "staff" });
    expect(net.calls).toHaveLength(0);

    // Otro consultorio: el profesional de A como asignado en B no aparece; el Titular de B sin dispositivo → nadie.
    await notifyPatientPush(B.tenantId, bySec(), { kind: "assigned", patientId: "pat5", assignedPractitionerId: P.practitionerId, source: "staff" });
    expect(net.calls).toHaveLength(0);

    // El único Titular de B se carga un paciente a sí mismo: nadie.
    await addDevice(B.userId);
    await notifyPatientPush(B.tenantId, { userId: B.userId, practitionerId: B.practitionerId }, {
      kind: "new", patientId: "pat6", assignedPractitionerId: B.practitionerId, source: "staff",
    });
    expect(net.calls).toHaveLength(0);
  });
});
