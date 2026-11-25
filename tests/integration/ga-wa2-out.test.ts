/**
 * GA · WA2 · [GA-WA2-OUT] La cola de WhatsApp con varias cuentas por consultorio y los avisos de cancelación
 * (`wip-20/ga-wa2-design.md` §B «Cancelación (B3)», D-WA2-14 y «Webhook y respuestas»).
 *
 * Símbolos REALES de `lib/whatsapp/outbox-internal.ts` contra Postgres; lo único reemplazado es la red (el simulador de
 * Meta, `installFakeGraph`). Lo que fija:
 *   - OUT1/OUT2: los kinds de cancelación salen con SOLO nombre, consultorio, fecha y hora (el lote, además, la cantidad);
 *   - OUT3: el re-chequeo de `dispatch` es el espejo del de los otros avisos: reactivado → SKIPPED `reactivated`, movido
 *     → `rescheduled`, consentimiento revocado → `revoked` (como hoy);
 *   - OUT4: el envío usa la cuenta de la FILA (su número y su credencial), no «la del consultorio»;
 *   - OUT5: el tope de pruebas del día es por cuenta;
 *   - OUT6: `cancelQueued({ tenantId, toHash })` (la BAJA) cancela en TODAS las cuentas del consultorio y solo ahí;
 *   - OUT7: un problema de la cuenta (pago) se marca en la cuenta que falló (D-WA2-14), no en otra del consultorio.
 *
 * Fixture de dos cuentas: el helper del fake todavía no sabe de profesionales (WA2-FAKE, W1b), así que la primera se
 * conecta y se pasa al profesional con un UPDATE (los parciales de M42c: una viva de consultorio y una por profesional).
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { cancelQueued, dispatch, enqueue, sendTest, type WaEnqueueRow } from "@/lib/whatsapp/outbox-internal";
import { phoneHash, maskPhone } from "@/lib/whatsapp/crypto";
import { TEMPLATE_SPECS, formatWaDateAR, formatWaTimeAR } from "@/lib/whatsapp/templates";
import { WA_CONSENT_VERSION } from "@/lib/whatsapp/types";
import { WA_TEST_DAILY_LIMIT } from "@/lib/whatsapp/account-types";
import { ownerClient, createEphemeralTenant, addPatient, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import {
  installFakeGraph,
  connectFakeWhatsApp,
  fakeGraphMessages,
  fakeGraphMessageByCallback,
  FAKE_WA_PHONES,
  type FakeWhatsAppAccount,
  type InstalledFakeGraph,
} from "@/tests/helpers/whatsapp-fake";

const RUN = process.env.INTEGRATION === "1";
const DAY = 86_400_000;

function uniquePhone(): string {
  const n = String(Math.floor(Math.random() * 1e6)).padStart(6, "0");
  return `+54911${n}9${String(Math.floor(Math.random() * 9))}`;
}

describe.skipIf(!RUN)("[GA-WA2-OUT] cola con varias cuentas y avisos de cancelación", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let other: EphemeralTenant;
  let fake: InstalledFakeGraph;
  let clinic: FakeWhatsAppAccount;
  let prac: FakeWhatsAppAccount;
  let slot = 0;
  let clinicName = "";

  async function wipe(tenantId: string) {
    await db.whatsAppMessage.deleteMany({ where: { tenantId } });
    await db.whatsAppTemplate.deleteMany({ where: { tenantId } });
    await db.whatsAppCredential.deleteMany({ where: { tenantId } });
    await db.whatsAppAccount.deleteMany({ where: { tenantId } });
    await db.notification.deleteMany({ where: { tenantId, kind: "WHATSAPP_ACCOUNT" } });
  }

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
    other = await createEphemeralTenant(db);
    clinicName = (await db.tenant.findUniqueOrThrow({ where: { id: T.tenantId }, select: { name: true } })).name;
  });
  afterAll(async () => {
    for (const t of [T, other]) if (t) await wipe(t.tenantId);
    await T?.cleanup();
    await other?.cleanup();
    await db?.$disconnect();
  });
  beforeEach(async () => {
    fake = installFakeGraph();
    await wipe(T.tenantId);
    await wipe(other.tenantId);
    prac = await connectFakeWhatsApp(db, T);
    await db.whatsAppAccount.update({ where: { id: prac.accountId }, data: { practitionerId: T.practitionerId } });
    clinic = await connectFakeWhatsApp(db, T);
  });
  afterEach(() => {
    fake.uninstall();
    vi.unstubAllEnvs();
  });

  /** Paciente con consentimiento + turno ya CANCELLED (por el equipo) dentro de `inMs`. */
  async function fixture(o: { phone?: string; firstName?: string; status?: "CANCELLED" | "CONFIRMED"; tenant?: EphemeralTenant } = {}) {
    const t = o.tenant ?? T;
    const phone = o.phone ?? uniquePhone();
    const patientId = await addPatient(db, t, { firstName: o.firstName ?? "Martina", lastName: "Gómez", phone });
    await db.patient.update({
      where: { id: patientId },
      data: { waConsent: "GRANTED", waConsentAt: new Date(), waConsentSource: "STAFF", waConsentVersion: WA_CONSENT_VERSION, waPhoneE164: phone },
    });
    slot += 1;
    const booking = await db.booking.create({
      data: {
        tenantId: t.tenantId,
        practitionerId: t.practitionerId,
        serviceId: t.serviceId,
        patientId,
        scheduledFor: new Date(Date.now() + 3 * DAY + slot * 3_600_000),
        durationMin: 45,
        status: o.status ?? "CANCELLED",
        idempotencyKey: `test-${randomUUID()}`,
        notes: "Dolor lumbar crónico (PHI que nunca sale)",
        title: "Lumbalgia",
      },
    });
    return { phone, patientId, booking };
  }

  type Fx = Awaited<ReturnType<typeof fixture>>;

  function cancelRow(f: Fx, o: { accountId?: string; lot?: number; tenantId?: string } = {}): WaEnqueueRow {
    const at = f.booking.scheduledFor;
    const kind = o.lot ? "BOOKINGS_CANCELLED" : "BOOKING_CANCELLED";
    return {
      tenantId: o.tenantId ?? T.tenantId,
      accountId: o.accountId ?? clinic.accountId,
      kind,
      trigger: "AUTO",
      idempotencyKey: o.lot ? `bxs:${randomUUID()}:${at.getTime()}` : `bx:${f.booking.id}:${at.getTime()}`,
      patientId: f.patientId,
      bookingId: f.booking.id,
      bookingScheduledFor: at,
      seriesCount: o.lot ?? null,
      templateName: TEMPLATE_SPECS[kind].name,
      toHash: phoneHash(f.phone),
      toMasked: maskPhone(f.phone),
      expiresAt: at,
    };
  }

  const msg = (id: string) => db.whatsAppMessage.findUniqueOrThrow({ where: { id } });

  /** Lo que tiene que viajar, en el orden que declara la plantilla (y nada más). */
  function expectedParams(kind: "BOOKING_CANCELLED" | "BOOKINGS_CANCELLED", at: Date, count?: number): string[] {
    const v = { firstName: "Martina", clinicName, date: formatWaDateAR(at), time: formatWaTimeAR(at), count: String(count) };
    return TEMPLATE_SPECS[kind].params.map((p) => v[p]);
  }

  it("[GA-WA2-OUT1] BOOKING_CANCELLED sale con nombre, consultorio, fecha y hora (sin PHI)", async () => {
    expect([...TEMPLATE_SPECS.BOOKING_CANCELLED.params].sort()).toEqual(["clinicName", "date", "firstName", "time"]);
    const f = await fixture();
    const [id] = await enqueue([cancelRow(f)]);
    expect(await dispatch(id, { tenantId: T.tenantId, budgetMs: 5_000 })).toMatchObject({ outcome: "sent" });
    expect(await msg(id)).toMatchObject({ status: "SENT", kind: "BOOKING_CANCELLED" });
    const sent = fakeGraphMessageByCallback(id)!;
    expect(sent).toMatchObject({ templateName: TEMPLATE_SPECS.BOOKING_CANCELLED.name, to: f.phone.slice(1), buttonPayloads: [] });
    expect(sent.bodyParams).toEqual(expectedParams("BOOKING_CANCELLED", f.booking.scheduledFor));
    expect(JSON.stringify(sent)).not.toMatch(/lumb|Gómez/i);
  });

  it("[GA-WA2-OUT2] BOOKINGS_CANCELLED (lote) suma la cantidad; fecha y hora son las del primer turno", async () => {
    expect([...TEMPLATE_SPECS.BOOKINGS_CANCELLED.params].sort()).toEqual(["clinicName", "count", "date", "firstName", "time"]);
    const f = await fixture();
    const [id] = await enqueue([cancelRow(f, { lot: 4 })]);
    expect(await dispatch(id, { tenantId: T.tenantId, budgetMs: 5_000 })).toMatchObject({ outcome: "sent" });
    const sent = fakeGraphMessageByCallback(id)!;
    expect(sent.templateName).toBe(TEMPLATE_SPECS.BOOKINGS_CANCELLED.name);
    expect(sent.bodyParams).toEqual(expectedParams("BOOKINGS_CANCELLED", f.booking.scheduledFor, 4));
  });

  it("[GA-WA2-OUT3] re-chequeo: reactivado → reactivated, movido → rescheduled, revocado → revoked; sin llamar a Graph", async () => {
    const back = await fixture();
    const moved = await fixture();
    const revoked = await fixture();
    const [idBack, idMoved, idRevoked] = await enqueue([cancelRow(back), cancelRow(moved), cancelRow(revoked)]);
    await db.booking.update({ where: { id: back.booking.id }, data: { status: "CONFIRMED" } });
    await db.booking.update({ where: { id: moved.booking.id }, data: { scheduledFor: new Date(moved.booking.scheduledFor.getTime() + DAY) } });
    await db.patient.update({ where: { id: revoked.patientId }, data: { waConsent: "REVOKED", waConsentAt: new Date(), waConsentSource: "WHATSAPP" } });
    expect(await dispatch(idBack, { tenantId: T.tenantId })).toMatchObject({ outcome: "skipped", reason: "reactivated" });
    expect(await dispatch(idMoved, { tenantId: T.tenantId })).toMatchObject({ outcome: "skipped", reason: "rescheduled" });
    expect(await dispatch(idRevoked, { tenantId: T.tenantId })).toMatchObject({ outcome: "skipped", reason: "revoked" });
    expect(await msg(idBack)).toMatchObject({ status: "SKIPPED", skipReason: "reactivated" });
    expect(await msg(idMoved)).toMatchObject({ status: "SKIPPED", skipReason: "rescheduled" });
    expect(await msg(idRevoked)).toMatchObject({ status: "SKIPPED", skipReason: "revoked" });
    expect(fakeGraphMessages()).toHaveLength(0);
  });

  it("[GA-WA2-OUT4] el envío sale por la cuenta de la fila (número y credencial del profesional), no por la del consultorio", async () => {
    const f = await fixture();
    const g = await fixture();
    const [idPrac, idClinic] = await enqueue([cancelRow(f, { accountId: prac.accountId }), cancelRow(g, { accountId: clinic.accountId })]);
    expect(await dispatch(idPrac, { tenantId: T.tenantId })).toMatchObject({ outcome: "sent" });
    expect(await dispatch(idClinic, { tenantId: T.tenantId })).toMatchObject({ outcome: "sent" });
    expect(fakeGraphMessageByCallback(idPrac)).toMatchObject({ phoneNumberId: prac.phoneNumberId, wabaId: prac.wabaId });
    expect(fakeGraphMessageByCallback(idClinic)).toMatchObject({ phoneNumberId: clinic.phoneNumberId, wabaId: clinic.wabaId });
    // Cuenta de la fila caída → no cae a la otra: SKIPPED `no_account` (D-WA2-1, sin segunda caída).
    const h = await fixture();
    const [idDown] = await enqueue([cancelRow(h, { accountId: prac.accountId })]);
    await db.whatsAppAccount.update({ where: { id: prac.accountId }, data: { status: "REAUTH_REQUIRED", reauthRequiredAt: new Date() } });
    expect(await dispatch(idDown, { tenantId: T.tenantId })).toMatchObject({ outcome: "skipped", reason: "no_account" });
    expect(fakeGraphMessages()).toHaveLength(2);
  });

  it("[GA-WA2-OUT5] el tope de pruebas del día es por cuenta", async () => {
    for (let i = 0; i < WA_TEST_DAILY_LIMIT; i++) {
      expect(await sendTest({ tenantId: T.tenantId, accountId: clinic.accountId, userId: T.userId, phoneE164: FAKE_WA_PHONES.ok })).toMatchObject({ ok: true });
    }
    expect(await sendTest({ tenantId: T.tenantId, accountId: clinic.accountId, userId: T.userId, phoneE164: FAKE_WA_PHONES.ok })).toEqual({ ok: false, error: "limit" });
    const r = await sendTest({ tenantId: T.tenantId, accountId: prac.accountId, userId: T.userId, phoneE164: FAKE_WA_PHONES.ok });
    expect(r).toMatchObject({ ok: true, used: 1, result: { outcome: "sent" } });
    if (r.ok) expect(fakeGraphMessageByCallback(r.id)?.phoneNumberId).toBe(prac.phoneNumberId);
  });

  it("[GA-WA2-OUT6] cancelQueued({ tenantId, toHash }) cancela lo QUEUED a ese número en todas las cuentas del consultorio y solo ahí", async () => {
    const f = await fixture();
    const g = await fixture();
    const o = await connectFakeWhatsApp(db, other);
    const fo = await fixture({ tenant: other, phone: f.phone });
    const [a, b, keep, foreign] = await enqueue([
      cancelRow(f, { accountId: clinic.accountId }),
      { ...cancelRow(f, { accountId: prac.accountId }), idempotencyKey: `bx:${f.booking.id}:p` },
      cancelRow(g, { accountId: prac.accountId }),
      cancelRow(fo, { accountId: o.accountId, tenantId: other.tenantId }),
    ]);
    expect(await cancelQueued({ tenantId: T.tenantId, toHash: phoneHash(f.phone) }, "opt_out")).toBe(2);
    expect(await msg(a)).toMatchObject({ status: "CANCELLED" });
    expect(await msg(b)).toMatchObject({ status: "CANCELLED" });
    expect(await msg(keep)).toMatchObject({ status: "QUEUED" });
    expect(await msg(foreign)).toMatchObject({ status: "QUEUED" });
  });

  // `it.fails` hasta que WA2-ACC publique `markAccountProblemFor({ accountId, tenantId }, …)` y la cola lo use (handoff
  // de WA2-OUT): el wrapper viejo `markAccountProblem(tenantId)` toma UNA cuenta viva cualquiera del consultorio
  // (`SELECT … WHERE tenantId … FOR UPDATE` → `[acc]`), así que en uno de los dos sentidos marca la que no falló.
  it("[GA-WA2-OUT7] un problema de pago se marca en la cuenta que falló, en los dos sentidos (D-WA2-14)", async () => {
    for (const [bad, good] of [
      [prac, clinic],
      [clinic, prac],
    ] as const) {
      await db.whatsAppAccount.updateMany({ where: { tenantId: T.tenantId }, data: { paymentIssueAt: null } });
      await db.notification.deleteMany({ where: { tenantId: T.tenantId, kind: "WHATSAPP_ACCOUNT" } });
      const f = await fixture({ phone: FAKE_WA_PHONES.payment });
      const [id] = await enqueue([cancelRow(f, { accountId: bad.accountId })]);
      // Se reescribe la fila de la cuenta que falla JUSTO antes: en Postgres la versión nueva queda después en el heap, así
      // que un «primera cuenta viva del consultorio» (el bug) agarra la otra de forma determinística. Con el marcado por
      // cuenta el orden físico no importa.
      await db.whatsAppAccount.update({ where: { id: bad.accountId }, data: { lastErrorAt: null } });
      expect(await dispatch(id, { tenantId: T.tenantId })).toMatchObject({ outcome: "failed", errorClass: "payment" });
      const [b, g] = await Promise.all([
        db.whatsAppAccount.findUniqueOrThrow({ where: { id: bad.accountId } }),
        db.whatsAppAccount.findUniqueOrThrow({ where: { id: good.accountId } }),
      ]);
      expect(b.paymentIssueAt).not.toBeNull();
      expect(g.paymentIssueAt).toBeNull();
      // El paciente de pago es el mismo número mágico: se libera para la segunda vuelta (UNIQUE (tenantId, phone)).
      await db.patient.update({ where: { id: f.patientId }, data: { phone: uniquePhone() } });
    }
  });
});
