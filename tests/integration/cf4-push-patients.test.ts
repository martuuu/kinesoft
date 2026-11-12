/**
 * [CF4-PNP1..4] Avisos push de pacientes (plan §31, diseño A.1 D-CF4-2 / A.4 PNP) por los writers REALES:
 * `createPatient`, `assignPatientToPractitioner` (lib/patients.ts) y `submitPublicBooking` (lib/public-booking.ts),
 * contra Postgres, en los dos roles (`test:integration` = kinesoft_app, `:owner` = BYPASSRLS).
 *
 * Se mockea SOLO lo externo: `web-push` (la red: el POST cifrado al push service), el rate limit del turnero, la sesión
 * de Supabase (integration-setup + `asUser`) y el publisher realtime (integration-setup). VAPID de test como en
 * cf4-push-dispatch.test.ts. Todos los miembros tienen un dispositivo: lo que se afirma es A QUIÉN le llega.
 *
 *   [CF4-PNP1] La Secretaria carga un paciente para P → P «Paciente nuevo a tu cargo» + Titular y co-titular «Paciente
 *              nuevo»; la Secretaria (creadora), el ADMIN y otro profesional, nada.
 *   [CF4-PNP2] Turnero con paciente nuevo → solo Titular(es). El profesional del turno no (ya tiene «Nuevo turno
 *              online» de CF2, apagado acá) y la reserva `pub:` no etiqueta su ref (0 «Turno nuevo para vos»).
 *   [CF4-PNP3] Reasignación (el Titular pasa la ficha de P a Q) → solo Q, «Te asignaron un paciente».
 *   [CF4-PNP4] El único Titular se carga un paciente a sí mismo → nadie. Control positivo: si lo carga a cargo de su
 *              profesional, le llega solo a ese profesional (el Titular es el actor).
 */
import { createECDH, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rate-limit")>();
  return { ...actual, rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }) };
});
const net = vi.hoisted(() => ({ calls: [] as { endpoint: string; body: string }[] }));
vi.mock("web-push", () => {
  const sendNotification = (sub: { endpoint: string }, body: string) => {
    net.calls.push({ endpoint: sub.endpoint, body });
    return Promise.resolve({ statusCode: 201, body: "", headers: {} });
  };
  return { default: { sendNotification }, sendNotification };
});

import type { PrismaClient } from "@prisma/client";
import { prismaService } from "@/lib/db";
import { assignPatientToPractitioner, createPatient } from "@/lib/patients";
import { listPublicSlots, submitPublicBooking } from "@/lib/public-booking";
import type { SubmitPublicBookingInput } from "@/lib/public-booking-types";
import { localToARIso, toARDateKey, toARDow } from "@/lib/datetime-ar";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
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

/** Días hábiles (no domingo) de 7 a 30 días adelante, en calendario AR. */
function weekdays(): string[] {
  const out: string[] = [];
  for (let d = 7; d <= 30; d++) {
    const key = toARDateKey(new Date(Date.now() + d * 86_400_000));
    if (toARDow(new Date(localToARIso(`${key}T12:00:00`))) !== 0) out.push(key);
  }
  return out;
}

type Pushed = { userId: string; title: string; body: string; url: string; tag?: string };

describe.skipIf(!RUN)("[CF4-PNP] avisos push de pacientes", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let B: EphemeralTenant;
  let P: { userId: string; practitionerId: string };
  let Q: { userId: string; practitionerId: string };
  let CO: { userId: string; practitionerId: string };
  let SEC: { userId: string };
  let ADM: { userId: string };
  let BK: { userId: string; practitionerId: string };
  let svc: string;
  let users: string[] = [];
  /** endpoint → usuario dueño del dispositivo, para traducir lo que salió por la red a «a quién le llegó». */
  const owners = new Map<string, string>();
  const DAYS = weekdays();

  async function addDevice(userId: string) {
    const endpoint = `https://fcm.googleapis.com/fcm/send/cf4pnp-${uniqueSuffix()}`;
    await prismaService.pushSubscription.create({ data: { userId, endpoint, p256dh: P256DH, auth: AUTH, label: "Chrome en Android" } });
    owners.set(endpoint, userId);
  }
  const pushed = (): Pushed[] =>
    net.calls.map((c) => ({ userId: owners.get(c.endpoint) ?? "?", ...(JSON.parse(c.body) as Omit<Pushed, "userId">) }));
  const to = (userId: string) => pushed().filter((p) => p.userId === userId);
  const tenantName = async (t: EphemeralTenant) => (await db.tenant.findUniqueOrThrow({ where: { id: t.tenantId }, select: { name: true } })).name;

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    P = await addPractitioner(db, A);
    Q = await addPractitioner(db, A);
    CO = await addPractitioner(db, A);
    await db.membership.update({ where: { userId_tenantId: { userId: CO.userId, tenantId: A.tenantId } }, data: { grantCoOwner: true } });
    SEC = await addStaff(db, A, "ASSISTANT");
    ADM = await addStaff(db, A, "ADMIN", { grantSettings: true });
    // B: un solo Titular (más un profesional que no es titular, para el control positivo de PNP4).
    B = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    BK = await addPractitioner(db, B);
    users = [A.userId, P.userId, Q.userId, CO.userId, SEC.userId, ADM.userId, B.userId, BK.userId];
    svc = (
      await db.service.create({
        data: { tenantId: A.tenantId, practitionerId: null, name: "Rehabilitación", durationMin: 60, priceCents: 8_000_00, maxConcurrent: 1 },
        select: { id: true },
      })
    ).id;
    // El aviso de CF2 del turno online, apagado: así el profesional del turno no recibe NADA y se ve que «Paciente
    // nuevo» no le llega (D-CF4-2).
    await db.practitioner.update({ where: { id: P.practitionerId }, data: { notifyBookingEmail: false, notifyBookingPush: false } });
  });
  afterAll(async () => {
    if (users.length) await prismaService.pushSubscription.deleteMany({ where: { userId: { in: users } } });
    await A?.cleanup();
    await B?.cleanup();
    await db?.$disconnect();
  });
  beforeEach(async () => {
    net.calls.length = 0;
    stubVapid(true);
    for (const u of users) await addDevice(u);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    asAnonymous();
    await prismaService.pushSubscription.deleteMany({ where: { userId: { in: users } } });
    owners.clear();
  });

  it("[CF4-PNP1] la Secretaria carga un paciente para P: P «a tu cargo» + Titular(es) «Paciente nuevo»; la creadora y el ADMIN nada", async () => {
    asUser(SEC.userId);
    const s = uniqueSuffix();
    const r = await createPatient({ firstName: "Pnp", lastName: `Uno ${s}`, documentId: `PNP1-${s}` }, { assignTo: P.practitionerId });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const name = await tenantName(A);

    expect(to(P.userId)).toEqual([
      { userId: P.userId, title: "Paciente nuevo a tu cargo", body: name, url: `/pacientes/${r.data.id}`, tag: `pt-new-${r.data.id}` },
    ]);
    for (const owner of [A.userId, CO.userId]) {
      expect(to(owner)).toEqual([
        { userId: owner, title: "Paciente nuevo", body: `Se cargó en ${name}`, url: `/pacientes/${r.data.id}`, tag: `pt-new-${r.data.id}` },
      ]);
    }
    for (const nobody of [SEC.userId, ADM.userId, Q.userId]) expect(to(nobody)).toEqual([]);
    // Sin PHI en la pantalla bloqueada.
    expect(net.calls.some((c) => c.body.includes("Pnp") || c.body.includes(s))).toBe(false);
  });

  it("[CF4-PNP2] turnero con paciente nuevo: solo Titular(es); ni el profesional del turno ni «Turno nuevo para vos»", async () => {
    asAnonymous();
    let slot: string | null = null;
    for (const date of DAYS) {
      const x = (await listPublicSlots({ tenantSlug: A.slug, practitionerId: P.practitionerId, serviceId: svc, date })).find((y) => y.available);
      if (x) {
        slot = x.iso;
        break;
      }
    }
    if (!slot) throw new Error("sin horarios libres en los días de prueba");
    const n = Math.floor(Math.random() * 1e8);
    const input: SubmitPublicBookingInput = {
      tenantSlug: A.slug,
      idempotencyKey: randomUUID(),
      practitionerId: P.practitionerId,
      serviceId: svc,
      scheduledFor: slot,
      patient: {
        firstName: "Rigoberta",
        lastName: "Zapiola",
        email: `rigo-${randomUUID().slice(0, 8)}@test.local`,
        phone: `11${n.toString().padStart(8, "0")}`,
        documentId: `${30_000_000 + (n % 9_000_000)}`,
        dateOfBirth: "1990-05-10",
        title: "Lumbalgia",
      },
    };
    const r = await submitPublicBooking(input);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const booking = await db.booking.findUniqueOrThrow({ where: { id: r.data.bookingId }, select: { patientId: true } });
    const patientId = booking.patientId!;
    const name = await tenantName(A);

    for (const owner of [A.userId, CO.userId]) {
      expect(to(owner)).toEqual([
        { userId: owner, title: "Paciente nuevo", body: `Se cargó en ${name}`, url: `/pacientes/${patientId}`, tag: `pt-new-${patientId}` },
      ]);
    }
    for (const nobody of [P.userId, Q.userId, SEC.userId, ADM.userId]) expect(to(nobody)).toEqual([]);
    expect(pushed().some((p) => p.title === "Turno nuevo para vos")).toBe(false);
    expect(net.calls.some((c) => c.body.includes("Rigoberta") || c.body.includes("Zapiola"))).toBe(false);

    // Replay del MISMO intento: no crea ficha ni vuelve a avisar.
    net.calls.length = 0;
    const again = await submitPublicBooking(input);
    expect(again.ok).toBe(true);
    expect(net.calls).toEqual([]);
  });

  it("[CF4-PNP3] reasignación: le llega solo al profesional nuevo", async () => {
    const patientId = await addPatient(db, A, { assignedPractitionerId: P.practitionerId });
    asUser(A.userId);
    const r = await assignPatientToPractitioner({ patientId, practitionerId: Q.practitionerId });
    expect(r.ok).toBe(true);
    const name = await tenantName(A);
    expect(to(Q.userId)).toEqual([
      { userId: Q.userId, title: "Te asignaron un paciente", body: name, url: `/pacientes/${patientId}`, tag: `pt-asg-${patientId}` },
    ]);
    expect(pushed()).toHaveLength(1);

    // A «sin asignar» (null): nadie.
    net.calls.length = 0;
    expect((await assignPatientToPractitioner({ patientId, practitionerId: null })).ok).toBe(true);
    expect(net.calls).toEqual([]);
  });

  it("[CF4-PNP4] el único Titular se carga un paciente a sí mismo: nadie (y a cargo de otro, solo ese otro)", async () => {
    asUser(B.userId);
    const s = uniqueSuffix();
    const self = await createPatient({ firstName: "Pnp", lastName: `Cuatro ${s}`, documentId: `PNP4-${s}` });
    expect(self.ok).toBe(true);
    expect(net.calls).toEqual([]);

    // Control positivo (si el alta no avisara nunca, lo de arriba pasaría igual).
    const other = await createPatient(
      { firstName: "Pnp", lastName: `Cuatro b ${s}`, documentId: `PNP4b-${s}` },
      { assignTo: BK.practitionerId }
    );
    expect(other.ok).toBe(true);
    if (!other.ok) return;
    expect(pushed().map((p) => [p.userId, p.title])).toEqual([[BK.userId, "Paciente nuevo a tu cargo"]]);
  });
});
