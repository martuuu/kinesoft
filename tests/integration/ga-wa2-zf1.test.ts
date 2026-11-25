/**
 * GA · WA2 · ZF1 (fixer de server del cierre, hallazgos del revisor ZA, AUDIT «Ronda GA · WA2»).
 *
 *   - [GA-WA2-ZF1-1] (ZA-1): una serie (o plan) creada y cancelada dentro de las 2 h. El «tenés N turnos» (`bs:`) cuelga
 *     solo del PRIMER turno; antes, `noticeSent` era por turno y los demás caían en `unknown_to_patient`: el paciente
 *     recibía «tenés 4 turnos» y después «se canceló tu turno del <primero>». Ahora el aviso de la serie cuenta para
 *     todos sus turnos y sale UN `bxs:` con los 4.
 *   - [GA-WA2-ZF1-2] (ZA-3): un commit que cancela y crea (re-planificar) encola y despacha las cancelaciones ANTES que
 *     los avisos nuevos: «se cancelaron N» y después «tenés N», no al revés.
 *   - [GA-WA2-ZF1-3] (ZA-2): la cola re-chequea al despachar que el profesional dueño de la cuenta siga activo
 *     (`bookablePractitionerWhere` con `disabledAt`): membresía suspendida o cuenta de usuario deshabilitada → SKIPPED
 *     `no_account`, nada sale por su número. La cuenta NO se desconecta (lo decide Martin).
 *   - [GA-WA2-ZF1-4] (ZA-2): suspender o archivar a alguien del equipo revalida el cache de cuentas vivas: su cuenta
 *     sale de `byPractitioner` en el acto, no al vencer el TTL.
 *   - [GA-WA2-ZF1-5] (ZA-4): una plantilla NOT_SUBMITTED (error definitivo del alta) vuelve a intentarse en el sync del
 *     cron aunque la cuenta tenga las 7 filas, con tope de una vez por día.
 *
 * Símbolos REALES (hook, cola, cron, `changePlanStatus`, `suspendMember`, `archiveMember`) contra Postgres; reemplazados:
 * la red (simulador de Meta), el rate limit in-memory y la sesión (`asUser`). Corre en los dos roles.
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }),
}));

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { changePlanStatus } from "@/lib/plans-lifecycle";
import { archiveMember, suspendMember } from "@/lib/invitations";
import type { BookingChangeRef } from "@/lib/booking-events-internal";
import { __resetWaHookBreakerForTests, runWhatsAppBookingHook } from "@/lib/whatsapp/booking-hook-internal";
import { getLiveAccountsCached } from "@/lib/whatsapp/account-internal";
import { dispatch, enqueue, type WaEnqueueRow } from "@/lib/whatsapp/outbox-internal";
import { runWhatsAppCron } from "@/lib/whatsapp/reminders-internal";
import { phoneHash, maskPhone } from "@/lib/whatsapp/crypto";
import { TEMPLATE_SPECS } from "@/lib/whatsapp/templates";
import { WA_CONSENT_VERSION } from "@/lib/whatsapp/types";
import { localToARIso } from "@/lib/datetime-ar";
import { ownerClient, createEphemeralTenant, addPatient, addPractitioner, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { createPlan, addPlanBooking } from "@/tests/helpers/plan-factory";
import { asUser } from "@/tests/helpers/actor";
import { useRealUnstableCache, usePassthroughUnstableCache } from "@/tests/helpers/integration-setup";
import { installFakeGraph, connectFakeWhatsApp, fakeGraphMessages, type InstalledFakeGraph } from "@/tests/helpers/whatsapp-fake";

const RUN = process.env.INTEGRATION === "1";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const epoch = (d: Date) => Math.floor(d.getTime() / 1000);

function uniquePhone(): string {
  const n = String(Math.floor(Math.random() * 1e6)).padStart(6, "0");
  return `+54911${n}9${String(Math.floor(Math.random() * 9))}`;
}

let slot = 0;
function future(days = 5): Date {
  slot += 1;
  const d = new Date(Date.now() + (days + slot) * DAY);
  return new Date(localToARIso(`${d.toISOString().slice(0, 10)}T10:00:00`));
}

describe.skipIf(!RUN)("[GA-WA2-ZF1] fixer de server del cierre de WA2", () => {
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
    await db.whatsAppMessage.deleteMany({ where: { tenantId: T.tenantId } });
    await db.whatsAppTemplate.deleteMany({ where: { tenantId: T.tenantId } });
    await db.whatsAppCredential.deleteMany({ where: { tenantId: T.tenantId } });
    await db.whatsAppAccount.deleteMany({ where: { tenantId: T.tenantId } });
  });
  afterEach(() => {
    fake.uninstall();
    usePassthroughUnstableCache();
    vi.unstubAllEnvs();
  });

  async function consentedPatient() {
    const phone = uniquePhone();
    const patientId = await addPatient(db, T, { firstName: "Martina", lastName: "Gómez", phone });
    await db.patient.update({
      where: { id: patientId },
      data: { waConsent: "GRANTED", waConsentAt: new Date(), waConsentSource: "STAFF", waConsentVersion: WA_CONSENT_VERSION, waPhoneE164: phone },
    });
    return { patientId, phone };
  }

  const messages = () => db.whatsAppMessage.findMany({ where: { tenantId: T.tenantId }, orderBy: { createdAt: "asc" } });
  const STAFF = () => ({ userId: T.userId, practitionerId: T.practitionerId });
  const createdRef = (b: { id: string; practitionerId: string; scheduledFor: Date }): BookingChangeRef => ({
    bookingId: b.id,
    practitionerId: b.practitionerId,
    scheduledFor: b.scheduledFor,
    prev: null,
    kind: "booking",
    notify: "created",
  });
  const cancelRef = (b: { id: string; practitionerId: string; scheduledFor: Date }): BookingChangeRef => ({
    bookingId: b.id,
    practitionerId: b.practitionerId,
    scheduledFor: b.scheduledFor,
    prev: null,
    kind: "booking",
    notify: "cancelled",
  });

  /** Plan con `n` turnos recién creados (después de conectar la cuenta: «recién creados» para `classifyRef`). */
  async function planWithBookings(patientId: string, n: number, base: Date) {
    const p = await createPlan(db, T, { patientId, sessions: n });
    const ids: string[] = [];
    for (const [i, sessionId] of p.sessionIds.entries()) {
      const when = new Date(base.getTime() + i * DAY);
      await db.session.update({ where: { id: sessionId }, data: { scheduledFor: when } });
      ids.push(await addPlanBooking(db, T, { programId: p.programId, sessionId, patientId, scheduledFor: when }));
    }
    const bookings = await db.booking.findMany({ where: { id: { in: ids } }, orderBy: { scheduledFor: "asc" } });
    return { programId: p.programId, bookings };
  }

  // ── ZA-1 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[GA-WA2-ZF1-1] plan de 4 creado y cancelado en < 2 h con el «tenés 4 turnos» enviado → UN bxs: con seriesCount 4", async () => {
    const acc = await connectFakeWhatsApp(db, T);
    const { patientId } = await consentedPatient();
    const base = future(10);
    const { programId, bookings } = await planWithBookings(patientId, 4, base);

    const hook = await runWhatsAppBookingHook(T.tenantId, bookings.map(createdRef), { by: STAFF() });
    expect(hook.enqueued).toHaveLength(1);
    expect((await messages()).map((m) => [m.kind, m.seriesCount, m.status, m.bookingId])).toEqual([
      ["BOOKINGS_UPDATED", 4, "SENT", bookings[0].id],
    ]);

    const prog = await db.treatmentProgram.findUniqueOrThrow({ where: { id: programId } });
    const r = await changePlanStatus({ programId, expectedUpdatedAt: prog.updatedAt.toISOString(), to: "CANCELLED" });
    expect(r).toMatchObject({ ok: true, data: { bookings: { cancelled: 4 } } });

    const x = (await messages()).filter((m) => m.kind !== "BOOKINGS_UPDATED");
    expect(x.map((m) => [m.kind, m.idempotencyKey, m.seriesCount, m.accountId])).toEqual([
      ["BOOKINGS_CANCELLED", `bxs:p.${programId}:${epoch(base)}`, 4, acc.accountId],
    ]);
  });

  it("[GA-WA2-ZF1-1b] control: un plan creado y cancelado sin que le haya llegado ningún aviso sigue sin avisar (unknown_to_patient)", async () => {
    await connectFakeWhatsApp(db, T);
    const { patientId } = await consentedPatient();
    const { programId } = await planWithBookings(patientId, 3, future(10));
    const prog = await db.treatmentProgram.findUniqueOrThrow({ where: { id: programId } });
    const r = await changePlanStatus({ programId, expectedUpdatedAt: prog.updatedAt.toISOString(), to: "CANCELLED" });
    expect(r).toMatchObject({ ok: true });
    expect(await messages()).toEqual([]);
  });

  // ── ZA-3 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[GA-WA2-ZF1-2] re-planificar (cancela + crea en el mismo commit) → primero «se cancelaron N», después «tenés N»", async () => {
    await connectFakeWhatsApp(db, T);
    const { patientId } = await consentedPatient();
    const p = await createPlan(db, T, { patientId, sessions: 4 });
    const base = future(10);
    const old: string[] = [];
    const fresh: string[] = [];
    for (const [i, sessionId] of p.sessionIds.entries()) {
      const when = new Date(base.getTime() + i * DAY);
      if (i < 2) old.push(await addPlanBooking(db, T, { programId: p.programId, sessionId, patientId, scheduledFor: when }));
      else fresh.push(await addPlanBooking(db, T, { programId: p.programId, sessionId, patientId, scheduledFor: when }));
    }
    // Los viejos: conocidos (creados hace días) y cancelados por el plan, como los deja `replanPlanInTx`.
    await db.booking.updateMany({
      where: { id: { in: old } },
      data: { createdAt: new Date(Date.now() - 3 * DAY), status: "CANCELLED", cancelSource: "PLAN" },
    });
    // Los nuevos: otros dos turnos del plan, más adelante.
    const nuevos: string[] = [];
    for (const [i, id] of fresh.entries()) {
      await db.booking.update({ where: { id }, data: { scheduledFor: new Date(base.getTime() + (10 + i) * DAY) } });
      nuevos.push(id);
    }
    const oldRows = await db.booking.findMany({ where: { id: { in: old } } });
    const newRows = await db.booking.findMany({ where: { id: { in: nuevos } } });

    // El orden de los refs de `replanPlanInTx`: cancelados primero, después los creados.
    const r = await runWhatsAppBookingHook(T.tenantId, [...oldRows.map(cancelRef), ...newRows.map(createdRef)], { by: STAFF() });
    expect(r.enqueued).toHaveLength(2);
    const byId = new Map((await messages()).map((m) => [m.id, m.kind]));
    expect(r.enqueued.map((id) => byId.get(id))).toEqual(["BOOKINGS_CANCELLED", "BOOKINGS_UPDATED"]);
    expect(fakeGraphMessages().map((m) => m.templateName)).toEqual(["cs_turnos_cancelados_v1", "cs_turnos_actualizados_v1"]);
  });

  // ── ZA-2 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  describe("profesional con número propio que deja de estar activo", () => {
    let P: { userId: string; practitionerId: string };
    let membershipId: string;

    beforeEach(async () => {
      P = await addPractitioner(db, T);
      membershipId = (await db.membership.findFirstOrThrow({ where: { tenantId: T.tenantId, userId: P.userId }, select: { id: true } })).id;
    });

    async function reminderRow(accountId: string): Promise<string> {
      const { patientId, phone } = await consentedPatient();
      const at = future(3);
      const b = await db.booking.create({
        data: {
          tenantId: T.tenantId,
          practitionerId: P.practitionerId,
          serviceId: T.serviceId,
          patientId,
          scheduledFor: at,
          durationMin: 45,
          status: "CONFIRMED",
          idempotencyKey: `test-${randomUUID()}`,
        },
      });
      const row: WaEnqueueRow = {
        tenantId: T.tenantId,
        accountId,
        kind: "BOOKING_REMINDER",
        trigger: "AUTO",
        idempotencyKey: `br:${b.id}:${epoch(at)}`,
        patientId,
        bookingId: b.id,
        bookingScheduledFor: at,
        templateName: TEMPLATE_SPECS.BOOKING_REMINDER.name,
        toHash: phoneHash(phone),
        toMasked: maskPhone(phone),
        expiresAt: new Date(at.getTime() - HOUR),
      };
      const [id] = await enqueue([row]);
      return id;
    }

    it("[GA-WA2-ZF1-3] membresía suspendida o usuario deshabilitado → la cola SALTEA (no_account) lo ya encolado; control: activo, sale", async () => {
      const acc = await connectFakeWhatsApp(db, T, { practitionerId: P.practitionerId });
      const ok = await reminderRow(acc.accountId);
      expect(await dispatch(ok, { tenantId: T.tenantId })).toMatchObject({ outcome: "sent" });

      // Suspendido (lo ya encolado: recordatorios de las 18:00, reintentos).
      const queued = await reminderRow(acc.accountId);
      await db.membership.update({ where: { id: membershipId }, data: { disabledAt: new Date() } });
      expect(await dispatch(queued, { tenantId: T.tenantId })).toMatchObject({ outcome: "skipped", reason: "no_account" });

      // Usuario deshabilitado (Plataforma), con la membresía habilitada.
      await db.membership.update({ where: { id: membershipId }, data: { disabledAt: null } });
      await db.userProfile.update({ where: { id: P.userId }, data: { disabledAt: new Date() } });
      const queued2 = await reminderRow(acc.accountId);
      expect(await dispatch(queued2, { tenantId: T.tenantId })).toMatchObject({ outcome: "skipped", reason: "no_account" });

      expect(fakeGraphMessages()).toHaveLength(1);
      // La cuenta NO se desconecta sola.
      expect((await db.whatsAppAccount.findUniqueOrThrow({ where: { id: acc.accountId } })).status).toBe("ACTIVE");
      await db.userProfile.update({ where: { id: P.userId }, data: { disabledAt: null } });
    });

    it("[GA-WA2-ZF1-4] suspender y archivar al miembro revalidan el cache de cuentas vivas (sale de byPractitioner en el acto)", async () => {
      useRealUnstableCache();
      await connectFakeWhatsApp(db, T, { practitionerId: P.practitionerId });
      expect(Object.keys((await getLiveAccountsCached(T.tenantId)).byPractitioner)).toContain(P.practitionerId);
      expect(await suspendMember(membershipId)).toMatchObject({ ok: true });
      expect(Object.keys((await getLiveAccountsCached(T.tenantId)).byPractitioner)).not.toContain(P.practitionerId);

      // Archivar (otro miembro, sin turnos: las guardas de BC4 lo dejan).
      const Q = await addPractitioner(db, T);
      await connectFakeWhatsApp(db, T, { practitionerId: Q.practitionerId });
      // El fixture del fake escribe directo (sin revalidar): cache nuevo para que arranque viéndolo.
      useRealUnstableCache();
      const qm = await db.membership.findFirstOrThrow({ where: { tenantId: T.tenantId, userId: Q.userId }, select: { id: true } });
      expect(Object.keys((await getLiveAccountsCached(T.tenantId)).byPractitioner)).toContain(Q.practitionerId);
      expect(await archiveMember(qm.id)).toMatchObject({ ok: true });
      expect(Object.keys((await getLiveAccountsCached(T.tenantId)).byPractitioner)).not.toContain(Q.practitionerId);
    });
  });

  // ── ZA-4 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[GA-WA2-ZF1-5] una plantilla NOT_SUBMITTED se reintenta en el sync aunque haya 7 filas, una vez por día", async () => {
    const acc = await connectFakeWhatsApp(db, T);
    const where = { accountId: acc.accountId, key: "BOOKING_CANCELLED" as const };
    // Falló definitivo hace dos días (el alta de Meta la rechazó): fila NOT_SUBMITTED, sin id de Meta.
    await db.whatsAppTemplate.updateMany({ where, data: { status: "NOT_SUBMITTED", metaTemplateId: null, submittedAt: null, statusAt: new Date(Date.now() - 2 * DAY) } });

    const r = await runWhatsAppCron(new Date());
    expect(r.sync).toMatchObject({ templatesEnsured: 1, errors: 0 });
    expect((await db.whatsAppTemplate.findFirstOrThrow({ where })).status).not.toBe("NOT_SUBMITTED");

    // Reintentada hace una hora y sigue NOT_SUBMITTED: hoy no se vuelve a intentar (tope diario).
    await db.whatsAppTemplate.updateMany({ where, data: { status: "NOT_SUBMITTED", metaTemplateId: null, statusAt: new Date(Date.now() - HOUR) } });
    const again = await runWhatsAppCron(new Date());
    expect(again.sync.templatesEnsured).toBe(0);
    expect((await db.whatsAppTemplate.findFirstOrThrow({ where })).status).toBe("NOT_SUBMITTED");
  });
});
