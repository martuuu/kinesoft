/**
 * [PP-RSC] «Cambiar día y horario» desde el portal y desde la gestión del invitado (plan §33b, C-PP-M3, decisión 7,
 * D-PP-5, R3, A1 del revisor de W1), contra Postgres real en los tres roles (`test:integration` = kinesoft_app,
 * `:owner` = BYPASSRLS, `:service` = kinesoft_service). El núcleo corre por `prismaService` (superficie sin Actor), así
 * que lo que cambia entre roles es la conexión de las escrituras del staff que compiten con él (`updateBooking`,
 * `applyDayLock`, por `runWithRls`) y del turnero.
 *
 *   [PP-RSC1]  Misma fila: id, profesional, servicio, duración, copago, seña (`onlineDepositCents`) y cobros (PAID y
 *              link ACTIVE) intactos; cambia el horario. Audit con `fromScheduledFor`/`toScheduledFor`. Mail
 *              `booking_rescheduled_patient` con el link de gestión y el `.ics` firmados sobre el horario NUEVO; el
 *              token viejo queda `stale`. Campana a quien atiende.
 *   [PP-RSC2]  Tope de 2 (D-PP-5): el tercero → `limitReached` sin escribir.
 *   [PP-RSC3]  Invitado (R3): la cookie vuelve re-emitida con el horario nuevo; la vieja queda `stale` y no mueve nada.
 *   [PP-RSC4]  Turno de plan (decisión 7): `Session.scheduledFor` sincronizada en la misma tx; plan y sesión intactos.
 *   [PP-RSC5]  Fuera de plazo → `windowClosed`; plazo apagado → `notAllowed`; sin escribir.
 *   [PP-RSC6]  «Llegó» (`arrivedAt`), ficha desvinculada de la cuenta, PENDING → `notAllowed` sin escribir.
 *   [PP-RSC7]  TZ (`TZ=UTC`): 22:00 AR = 01:00Z del día siguiente. La grilla, el lock del día y la sesión usan el día
 *              AR: se ofrece, se toma la clave del día AR (no la del UTC) y se escribe.
 *   [PP-RSC8]  Carrera contra el turnero, 10 rondas: nunca dos turnos en un slot de cupo 1, nunca un «listo» sin fila.
 *   [PP-RSC9]  Carrera contra `updateBooking` del staff (otro turno al mismo slot), 10 rondas.
 *   [PP-RSC10] Carrera contra `updateBooking` del staff sobre EL MISMO turno, 10 rondas: gana uno, el otro `stale`.
 *   [PP-RSC11] Carrera contra el candado del día, 10 rondas: o el candado ve el turno movido (no aplica), o el cambio
 *              ve el bloqueo (no mueve). Nunca un turno movido debajo de un candado que no lo vio.
 *   [PP-RSC12] Doble envío del mismo cambio: mismo resultado, un solo audit, un solo mail.
 *   [PP-RSC13] Destino fuera de la grilla, o el paciente ya tiene otro turno a esa hora (índice paciente-instante) →
 *              `slotTaken` sin escribir.
 *   [PP-RSC14] Horarios para la pantalla: sin el propio turno en el cupo y sin el horario actual; ventana de días.
 *
 * Carreras sin falso verde (molde de `cf-race-two-services.test.ts`): un holder toma la clave de cupo del día destino,
 * las dos escrituras arrancan y se espera a verlas A LAS DOS esperando esa clave exacta (`pg_locks`); recién ahí se
 * suelta. Sin eso, una ronda podía terminar en serie y «pasar» sin haber probado nada.
 *
 * Símbolos reales; se mockea solo lo externo: el rate limit del turnero (red), la sesión del staff (`asUser`), el
 * despacho del mail (`__setEmailTransportForTests`: validación, sink de EmailLog y log siguen siendo los reales),
 * `next/cache` y el publisher realtime (integration-setup).
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rate-limit")>();
  return { ...actual, rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }) };
});

import { randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import {
  PORTAL_RESCHEDULE_AUDIT_ACTION,
  listRescheduleSlotWindow,
  listRescheduleSlots,
  reschedulePortalBooking,
  type PortalRescheduleResult,
  type PortalRescheduleWho,
} from "@/lib/portal-booking-reschedule-internal";
import type { PortalPatientRef } from "@/lib/portal-identity-internal";
import { submitPublicBooking } from "@/lib/public-booking";
import type { SubmitPublicBookingInput } from "@/lib/public-booking-types";
import { updateBooking } from "@/lib/bookings";
import { applyDayLock } from "@/lib/time-blocks";
import {
  isBookingManageStale,
  makeBookingManageCookie,
  signBookingManageToken,
  verifyBookingIcsToken,
  verifyBookingManageCookie,
  verifyBookingManageToken,
} from "@/lib/booking-manage-token";
import { capacityLockKey, practitionerDayLockKey } from "@/lib/booking-cap-lock";
import { localToARIso, toARDateKey, toARDow } from "@/lib/datetime-ar";
import { __setEmailTransportForTests, type SendEmailInput } from "@/lib/email";
import {
  ownerClient,
  createEphemeralTenant,
  addPractitioner,
  sweepOrphanTestTenants,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { createPlan } from "@/tests/helpers/plan-factory";
import { connectFakeAccount } from "@/tests/helpers/mp-connect-fake";
import { asUser } from "@/tests/helpers/actor";
import { countAdvisoryWaiters } from "@/tests/helpers/advisory-wait";

const RUN = process.env.INTEGRATION === "1";

/** Pared AR → instante. */
const at = (day: string, hhmm: string) => new Date(localToARIso(`${day}T${hhmm}:00`));

/** Días AR no domingo de 7 a 40 días adelante (dentro del horizonte del turnero, lejos del plazo de 60'). */
function weekdays(): string[] {
  const out: string[] = [];
  for (let d = 7; d <= 40; d++) {
    const key = toARDateKey(new Date(Date.now() + d * 86_400_000));
    if (toARDow(new Date(localToARIso(`${key}T12:00:00`))) !== 0) out.push(key);
  }
  return out;
}

// 10 rondas por carrera, cada una con su holder; la máquina la comparten otras sesiones: tope por test holgado.
describe.skipIf(!RUN)("[PP-RSC] reprogramar desde el portal (C-PP-M3)", { timeout: 180_000 }, () => {
  let db: PrismaClient;
  /** Holder y sonda de las carreras: UN cliente cada uno para toda la suite (la máquina la comparten otras sesiones;
   *  un cliente nuevo por ronda abría conexiones de más contra el Docker local). */
  let holder: PrismaClient;
  let probe: PrismaClient;
  let T: EphemeralTenant;
  /** Servicio del consultorio (sin dueño: habilitado y PUBLIC para todos), 60', cupo 1. */
  let SVC: string;
  /** Un profesional por grupo de tests: cada grilla es independiente. */
  let P: Record<"basic" | "tur" | "staff" | "same" | "lock" | "tz", string>;
  let DAYS: string[];
  const sent: SendEmailInput[] = [];

  beforeAll(async () => {
    db = ownerClient();
    holder = ownerClient();
    probe = ownerClient();
    await sweepOrphanTestTenants(db);
    T = await createEphemeralTenant(db);
    // Plazo de reprogramar 60' (lo que configura STAFF1); horario del consultorio 8 a 23 para el borde de día AR; paso
    // de la grilla pública de 30' (con 60' de duración, la franja de las 10:30 pisa a un turno de las 10:00: es lo que
    // prueba que el propio turno no ocupa su cupo, [PP-RSC14]).
    await db.tenant.update({
      where: { id: T.tenantId },
      data: {
        portalRescheduleMinMinutes: 60,
        portalCancelMinMinutes: 120,
        businessHoursStart: 8,
        businessHoursEnd: 23,
        publicSlotStepMin: 30,
      },
    });
    SVC = (
      await db.service.create({
        data: { tenantId: T.tenantId, practitionerId: null, name: "Kine 60", durationMin: 60, priceCents: 0, maxConcurrent: 1 },
      })
    ).id;
    P = {
      basic: T.practitionerId,
      tur: (await addPractitioner(db, T)).practitionerId,
      staff: (await addPractitioner(db, T)).practitionerId,
      same: (await addPractitioner(db, T)).practitionerId,
      lock: (await addPractitioner(db, T)).practitionerId,
      tz: (await addPractitioner(db, T)).practitionerId,
    };
    DAYS = weekdays();
    expect(DAYS.length).toBeGreaterThanOrEqual(22);
    // `sweepOrphanTestTenants` + el alta de 6 profesionales: con la máquina compartida el hook de 60 s no alcanzaba.
  }, 180_000);

  beforeEach(() => {
    sent.length = 0;
    __setEmailTransportForTests(async (i) => {
      sent.push(i);
      return { ok: true, transport: "resend", providerId: `re_${sent.length}` };
    });
    asUser(T.userId);
  });
  afterEach(() => __setEmailTransportForTests(null));

  afterAll(async () => {
    await T?.cleanup();
    await db?.$disconnect();
    await holder?.$disconnect();
    await probe?.$disconnect();
  }, 180_000);

  /** Ficha (con cuenta del portal vinculada salvo `account: false`) y su email. */
  async function mkPatient(o: { account?: boolean } = {}) {
    const s = uniqueSuffix();
    let userId: string | null = null;
    if (o.account !== false) {
      userId = `pp-rsc-user-${s}`;
      await db.userProfile.create({ data: { id: userId, email: `${userId}@test.local`, fullName: `Paciente ${s}` } });
    }
    const p = await db.patient.create({
      data: {
        tenantId: T.tenantId,
        firstName: "Ana",
        lastName: `Rsc ${s}`,
        documentId: `DNI-${s}`,
        email: `ficha-${s}@test.local`,
        userId,
      },
      select: { id: true, email: true },
    });
    return { patientId: p.id, userId, fichaEmail: p.email as string };
  }

  async function mkBooking(o: {
    prac: string;
    when: Date;
    patientId: string;
    svc?: string;
    durationMin?: number;
    status?: "CONFIRMED" | "PENDING";
    programId?: string;
    sessionId?: string;
    copagoCents?: number;
  }): Promise<string> {
    const b = await db.booking.create({
      data: {
        tenantId: T.tenantId,
        practitionerId: o.prac,
        serviceId: o.svc ?? SVC,
        patientId: o.patientId,
        scheduledFor: o.when,
        durationMin: o.durationMin ?? 60,
        idempotencyKey: `pub:${T.tenantId}:${randomUUID()}`,
        status: o.status ?? "CONFIRMED",
        copagoCents: o.copagoCents ?? null,
        programId: o.programId ?? null,
        sessionId: o.sessionId ?? null,
      },
      select: { id: true },
    });
    return b.id;
  }

  /** M1 (fixer de PP-W2): lo que devuelve `requirePortalPatient` (el server usa tenantId, patientId y userId). */
  const refOf = (p: { patientId: string; userId: string | null }): PortalPatientRef => ({
    userId: p.userId as string,
    tenantId: T.tenantId,
    patientId: p.patientId,
    tenant: { id: T.tenantId, slug: T.slug, name: "Consultorio de prueba", vertical: "GENERAL", publicEmail: null },
    modules: new Set(),
    surfacesOpen: true,
    patient: { firstName: "Paciente", lastName: "Test", assignedPractitionerId: null },
  });
  const asPatient = (p: { patientId: string; userId: string | null }): PortalRescheduleWho => ({ kind: "ref", ref: refOf(p) });

  const row = (id: string) => db.booking.findUniqueOrThrow({ where: { id } });
  const auditsOf = (id: string) =>
    db.auditEvent.findMany({
      where: { tenantId: T.tenantId, entity: "Booking", entityId: id, action: PORTAL_RESCHEDULE_AUDIT_ACTION },
      orderBy: { createdAt: "asc" },
    });

  /** Horarios libres de un día para el turno, por el símbolo real de la pantalla. */
  async function freeSlots(bookingId: string, patientId: string, day: string): Promise<Date[]> {
    const r = await listRescheduleSlots({ who: asPatient({ patientId, userId: null }), bookingId, day });
    if (r.kind !== "ok") throw new Error(`listRescheduleSlots: ${JSON.stringify(r)}`);
    return r.slots.filter((s) => s.available).map((s) => new Date(s.iso));
  }

  // ───────────────────────────────────────────────────────────────────────────
  it("[PP-RSC1] misma fila, seña y cobros intactos; audit from/to; mail con token nuevo; el viejo stale", async () => {
    const pat = await mkPatient();
    const from = at(DAYS[0], "10:00");
    const id = await mkBooking({ prac: P.basic, when: from, patientId: pat.patientId, copagoCents: 2_000_000 });
    // Seña PAID por Mercado Pago (el trigger de M18 suma `onlineDepositCents`) + un link ACTIVE del resto.
    const acc = await connectFakeAccount(db, { tenantId: T.tenantId, practitionerId: P.basic, userId: T.userId });
    const mkCharge = (kind: "DEPOSIT" | "FULL", amountCents: number) =>
      db.onlineCharge.create({
        data: {
          tenantId: T.tenantId,
          origin: "LINK",
          kind,
          mpAccountId: acc.accountId,
          practitionerId: P.basic,
          patientId: pat.patientId,
          bookingId: id,
          amountCents,
          copagoBasisCents: kind === "FULL" ? amountCents : null,
          concept: "Seña del turno",
          publicToken: randomBytes(16).toString("base64url"),
          createdByUserId: T.userId,
          expiresAt: new Date(Date.now() + 86_400_000),
          idempotencyKey: `link:${randomUUID()}`,
        },
        select: { id: true },
      });
    const paid = await mkCharge("DEPOSIT", 500_000);
    await db.onlineCharge.update({
      where: { id: paid.id },
      data: {
        status: "PAID",
        mpPaymentId: "123456",
        paidAmountCents: 500_000,
        approvedAt: new Date(),
        settledAt: new Date(),
        mpStatus: "approved",
      },
    });
    await mkCharge("DEPOSIT", 300_000); // ACTIVE: «los links ACTIVE siguen valiendo»
    const before = await row(id);
    expect(before.onlineDepositCents).toBe(500_000); // no vacuo: la seña está
    const chargesBefore = await db.onlineCharge.findMany({ where: { bookingId: id }, orderBy: { id: "asc" } });
    const oldToken = signBookingManageToken({ bookingId: id, patientId: pat.patientId, tenantId: T.tenantId, scheduledFor: from });

    const to = (await freeSlots(id, pat.patientId, DAYS[1])).find((d) => d.getTime() === at(DAYS[1], "15:00").getTime())!;
    expect(to).toBeTruthy();
    const r = await reschedulePortalBooking(asPatient(pat), { bookingId: id, expectedScheduledFor: from, toScheduledFor: to });
    expect(r).toMatchObject({ ok: true, replay: false, remaining: 1, manageCookie: null, scheduledForIso: to.toISOString() });

    const after = await row(id);
    expect(after.scheduledFor.getTime()).toBe(to.getTime());
    for (const k of ["id", "practitionerId", "serviceId", "durationMin", "copagoCents", "programId", "sessionId", "patientId", "status", "paymentStatus", "onlineDepositCents", "idempotencyKey"] as const) {
      expect(after[k]).toEqual(before[k]);
    }
    expect(await db.onlineCharge.findMany({ where: { bookingId: id }, orderBy: { id: "asc" } })).toEqual(chargesBefore);

    const audits = await auditsOf(id);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actorId: pat.userId,
      payload: { fromScheduledFor: from.toISOString(), toScheduledFor: to.toISOString(), via: "patient" },
    });

    // Mail al email de la CUENTA, con el link y el .ics del horario nuevo (R3).
    const mails = sent.filter((m) => m.kind === "booking_rescheduled_patient");
    expect(mails).toHaveLength(1);
    expect(mails[0].to).toBe(`${pat.userId}@test.local`);
    const html = mails[0].html ?? "";
    const manage = new RegExp(`/booking/${id}/gestionar\\?t=([A-Za-z0-9_.-]+)`).exec(html)?.[1];
    const ics = new RegExp(`/booking/${id}/ics\\?t=([A-Za-z0-9_.-]+)`).exec(html)?.[1];
    expect(manage && ics).toBeTruthy();
    const v = verifyBookingManageToken(manage, { expectedBookingId: id, currentScheduledFor: after.scheduledFor });
    expect(v.status).toBe("ok");
    expect(verifyBookingIcsToken(ics, { expectedBookingId: id, currentScheduledFor: after.scheduledFor }).status).toBe("ok");
    // El link viejo (firmado sobre `from`) ya no vale.
    expect(verifyBookingManageToken(oldToken, { expectedBookingId: id, currentScheduledFor: after.scheduledFor }).status).toBe("stale");
    // Nada de PHI clínico ni el servicio en el mail (C-PP6).
    expect(html).not.toContain("Kine 60");

    // Campana a quien atiende (el titular de la factory es el profesional `basic`).
    const bell = await db.notification.findMany({ where: { tenantId: T.tenantId, userId: T.userId, kind: "BOOKING_PATIENT_REPLY" } });
    expect(bell.some((n) => n.title.endsWith("cambió su turno") && n.link === `/agenda?date=${DAYS[1]}`)).toBe(true);
  });

  it("[PP-RSC2] tope de 2 cambios por turno (D-PP-5)", async () => {
    const pat = await mkPatient();
    const t0 = at(DAYS[2], "09:00");
    const id = await mkBooking({ prac: P.basic, when: t0, patientId: pat.patientId });
    const t1 = at(DAYS[2], "11:00");
    const t2 = at(DAYS[2], "13:00");
    const t3 = at(DAYS[2], "16:00");
    const r1 = await reschedulePortalBooking(asPatient(pat), { bookingId: id, expectedScheduledFor: t0, toScheduledFor: t1 });
    expect(r1).toMatchObject({ ok: true, remaining: 1 });
    const r2 = await reschedulePortalBooking(asPatient(pat), { bookingId: id, expectedScheduledFor: t1, toScheduledFor: t2 });
    expect(r2).toMatchObject({ ok: true, remaining: 0 });
    const r3 = await reschedulePortalBooking(asPatient(pat), { bookingId: id, expectedScheduledFor: t2, toScheduledFor: t3 });
    expect(r3).toEqual({ ok: false, error: "limitReached" });
    expect((await row(id)).scheduledFor.getTime()).toBe(t2.getTime());
    expect(await auditsOf(id)).toHaveLength(2);
    // La pantalla tampoco ofrece horarios.
    const l = await listRescheduleSlots({ who: asPatient(pat), bookingId: id, day: DAYS[3] });
    expect(l).toMatchObject({ kind: "unavailable", reason: "verdict", verdict: { kind: "contact", reason: "limit-reached" } });
  });

  it("[PP-RSC3] invitado: cookie re-emitida con el horario nuevo; la vieja queda stale", async () => {
    const pat = await mkPatient({ account: false });
    const from = at(DAYS[3], "10:00");
    const id = await mkBooking({ prac: P.basic, when: from, patientId: pat.patientId });
    const old = makeBookingManageCookie({ bookingId: id, patientId: pat.patientId, tenantId: T.tenantId, scheduledFor: from })!;
    const vOld = verifyBookingManageCookie(old.value, { expectedBookingId: id });
    if (vOld.status !== "ok") throw new Error("cookie inválida");
    const guest: PortalRescheduleWho = { kind: "guest", claims: vOld.claims };

    // Una cookie de OTRO turno no mueve este.
    const otherId = await mkBooking({ prac: P.basic, when: at(DAYS[3], "18:00"), patientId: pat.patientId });
    const to = at(DAYS[3], "12:00");
    expect(await reschedulePortalBooking(guest, { bookingId: otherId, expectedScheduledFor: from, toScheduledFor: to })).toEqual({
      ok: false,
      error: "notAllowed",
    });

    const r = await reschedulePortalBooking(guest, { bookingId: id, expectedScheduledFor: from, toScheduledFor: to });
    if (!r.ok) throw new Error(r.error);
    expect(r.manageCookie).not.toBeNull();
    const vNew = verifyBookingManageCookie(r.manageCookie!.value, { expectedBookingId: id, currentScheduledFor: to });
    expect(vNew.status).toBe("ok");
    expect(r.manageCookie!.maxAge).toBeGreaterThan(0);
    expect(isBookingManageStale(vOld.claims, (await row(id)).scheduledFor)).toBe(true);

    // Con la cookie vieja no se mueve más (el horario firmado ya no es el del turno).
    const again = await reschedulePortalBooking(guest, { bookingId: id, expectedScheduledFor: from, toScheduledFor: at(DAYS[3], "14:00") });
    expect(again).toEqual({ ok: false, error: "stale" });
    expect((await row(id)).scheduledFor.getTime()).toBe(to.getTime());

    const audits = await auditsOf(id);
    expect(audits).toHaveLength(1);
    expect(audits[0].actorId).toBeNull();
    expect(audits[0].payload).toMatchObject({ via: "guest" });
    // Mail al email de la ficha (el que dejó en el turnero).
    expect(sent.filter((m) => m.kind === "booking_rescheduled_patient").map((m) => m.to)).toEqual([pat.fichaEmail]);
  });

  it("[PP-RSC4] turno de plan: Session.scheduledFor sincronizada, plan y sesión intactos", async () => {
    const pat = await mkPatient();
    // El servicio y el profesional de la factory (el plan es de esos); 45'.
    const plan = await createPlan(db, T, { patientId: pat.patientId, sessions: 2, bookings: 0 });
    const from = at(DAYS[4], "10:00");
    await db.session.update({ where: { id: plan.sessionIds[0] }, data: { scheduledFor: from } });
    const id = await mkBooking({
      prac: T.practitionerId,
      svc: T.serviceId,
      durationMin: 45,
      when: from,
      patientId: pat.patientId,
      programId: plan.programId,
      sessionId: plan.sessionIds[0],
      copagoCents: 0,
    });
    const slots = await freeSlots(id, pat.patientId, DAYS[5]);
    expect(slots.length).toBeGreaterThan(0);
    const to = slots[Math.floor(slots.length / 2)];
    const r = await reschedulePortalBooking(asPatient(pat), { bookingId: id, expectedScheduledFor: from, toScheduledFor: to });
    expect(r).toMatchObject({ ok: true });
    const b = await row(id);
    expect(b).toMatchObject({ programId: plan.programId, sessionId: plan.sessionIds[0], durationMin: 45, status: "CONFIRMED" });
    expect(b.scheduledFor.getTime()).toBe(to.getTime());
    const s = await db.session.findUniqueOrThrow({ where: { id: plan.sessionIds[0] } });
    expect(s.scheduledFor.getTime()).toBe(to.getTime());
    // La otra sesión no se toca.
    const s2 = await db.session.findUniqueOrThrow({ where: { id: plan.sessionIds[1] } });
    expect(s2.scheduledFor.getTime()).not.toBe(to.getTime());
  });

  it("[PP-RSC5] fuera de plazo → windowClosed; plazo apagado → notAllowed (sin escribir)", async () => {
    const pat = await mkPatient();
    // 30' adelante con un plazo de 60': ya pasó.
    const soon = new Date(Math.ceil((Date.now() + 30 * 60_000) / 60_000) * 60_000);
    const id = await mkBooking({ prac: P.basic, when: soon, patientId: pat.patientId });
    const to = at(DAYS[6], "10:00");
    expect(await reschedulePortalBooking(asPatient(pat), { bookingId: id, expectedScheduledFor: soon, toScheduledFor: to })).toEqual({
      ok: false,
      error: "windowClosed",
    });
    expect((await row(id)).scheduledFor.getTime()).toBe(soon.getTime());

    const far = at(DAYS[6], "09:00");
    const id2 = await mkBooking({ prac: P.basic, when: far, patientId: pat.patientId });
    await db.tenant.update({ where: { id: T.tenantId }, data: { portalRescheduleMinMinutes: null } });
    try {
      expect(await reschedulePortalBooking(asPatient(pat), { bookingId: id2, expectedScheduledFor: far, toScheduledFor: to })).toEqual({
        ok: false,
        error: "notAllowed",
      });
    } finally {
      await db.tenant.update({ where: { id: T.tenantId }, data: { portalRescheduleMinMinutes: 60 } });
    }
    expect((await row(id2)).scheduledFor.getTime()).toBe(far.getTime());
    expect(await auditsOf(id)).toHaveLength(0);
    expect(await auditsOf(id2)).toHaveLength(0);
  });

  it("[PP-RSC6] «Llegó», ficha desvinculada y PENDING → notAllowed sin escribir", async () => {
    const pat = await mkPatient();
    const to = at(DAYS[7], "15:00");
    const a = at(DAYS[7], "09:00");
    const arrived = await mkBooking({ prac: P.basic, when: a, patientId: pat.patientId });
    await db.booking.update({ where: { id: arrived }, data: { arrivedAt: new Date() } });
    expect(await reschedulePortalBooking(asPatient(pat), { bookingId: arrived, expectedScheduledFor: a, toScheduledFor: to })).toEqual({
      ok: false,
      error: "notAllowed",
    });

    const p = at(DAYS[7], "10:00");
    const pending = await mkBooking({ prac: P.basic, when: p, patientId: pat.patientId, status: "PENDING" });
    expect(await reschedulePortalBooking(asPatient(pat), { bookingId: pending, expectedScheduledFor: p, toScheduledFor: to })).toEqual({
      ok: false,
      error: "notAllowed",
    });

    // La cuenta ya no es la de la ficha (el consultorio la desvinculó / otra cuenta con el mismo patientId).
    const u = at(DAYS[7], "11:00");
    const linked = await mkBooking({ prac: P.basic, when: u, patientId: pat.patientId });
    const intruder: PortalRescheduleWho = { kind: "ref", ref: refOf({ patientId: pat.patientId, userId: "otra-cuenta" }) };
    expect(await reschedulePortalBooking(intruder, { bookingId: linked, expectedScheduledFor: u, toScheduledFor: to })).toEqual({
      ok: false,
      error: "notAllowed",
    });

    for (const [id, when] of [[arrived, a], [pending, p], [linked, u]] as const) {
      expect((await row(id)).scheduledFor.getTime()).toBe(when.getTime());
      expect(await auditsOf(id)).toHaveLength(0);
    }
  });

  it("[PP-RSC7] borde de día AR con TZ=UTC: 22:00 AR se ofrece, toma la clave del día AR y se escribe", async () => {
    expect(process.env.TZ).toBe("UTC"); // los scripts de integración lo fijan
    const pat = await mkPatient();
    const from = at(DAYS[8], "09:00");
    const id = await mkBooking({ prac: P.tz, when: from, patientId: pat.patientId });
    const late = at(DAYS[8], "22:00");
    // No vacuo: en UTC ya es el día siguiente.
    expect(late.toISOString().slice(0, 10)).not.toBe(DAYS[8]);
    expect((await freeSlots(id, pat.patientId, DAYS[8])).map((d) => d.getTime())).toContain(late.getTime());

    // El cambio espera la clave del día AR del destino (no la del día UTC).
    const key = practitionerDayLockKey({ tenantId: T.tenantId, practitionerId: P.tz, dayKey: DAYS[8] });
    let release!: () => void;
    const released = new Promise<void>((r) => (release = r));
    let acquired!: () => void;
    const got = new Promise<void>((r) => (acquired = r));
    const held = holder.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
        acquired();
        await released;
      },
      { timeout: 20_000 },
    );
    try {
      await got;
      const p = reschedulePortalBooking(asPatient(pat), { bookingId: id, expectedScheduledFor: from, toScheduledFor: late });
      let waited = false;
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        if ((await countAdvisoryWaiters(probe, key)) >= 1) {
          waited = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      release();
      await held;
      expect(await p).toMatchObject({ ok: true, scheduledForIso: late.toISOString() });
      expect(waited).toBe(true);
    } finally {
      release();
    }
    expect((await row(id)).scheduledFor.getTime()).toBe(late.getTime());
    // Y de vuelta desde las 22:00 AR a la mañana del mismo día AR.
    const back = at(DAYS[8], "08:00");
    expect(await reschedulePortalBooking(asPatient(pat), { bookingId: id, expectedScheduledFor: late, toScheduledFor: back })).toMatchObject({
      ok: true,
    });
  });

  // ── Carreras ──────────────────────────────────────────────────────────────

  /**
   * Toma `key` en un holder y arranca las escrituras DE A UNA: cada una recién cuando la anterior ya quedó esperando esa
   * clave (`pg_locks`, clave exacta). Con las dos esperando se suelta: la segunda cuenta con la fila de la primera ya
   * commiteada (READ COMMITTED). El orden de llegada se alterna por ronda en el caller, así se prueban los dos órdenes.
   * Por qué de a una y no a la vez: con la máquina compartida, la escritura más lenta en llegar al lock (el turnero hace
   * varias lecturas antes de su tx) dejaba a la otra esperando más que el tope de su tx (5 s del default de Prisma en el
   * turnero y el staff): fallaba por timeout y no por la carrera. `sawAllWaiting` = se vio a las dos esperando.
   */
  async function raceOnKey(key: string, starters: ReadonlyArray<() => Promise<unknown>>) {
    let release!: () => void;
    const released = new Promise<void>((r) => (release = r));
    let acquired!: () => void;
    const got = new Promise<void>((r) => (acquired = r));
    const held = holder.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
        acquired();
        await released;
      },
      { timeout: 60_000 },
    );
    const waitFor = async (n: number, settled: Promise<unknown>) => {
      let done = false;
      void settled.then(() => (done = true));
      const deadline = Date.now() + 20_000;
      while (!done && Date.now() < deadline) {
        if ((await countAdvisoryWaiters(probe, key)) >= n) return true;
        await new Promise((r) => setTimeout(r, 20));
      }
      return false;
    };
    try {
      await got;
      const ps: Promise<unknown>[] = [];
      let sawAllWaiting = true;
      for (const start of starters) {
        ps.push(start());
        if (!(await waitFor(ps.length, Promise.allSettled(ps)))) sawAllWaiting = false;
      }
      release();
      await held;
      return { outs: await Promise.allSettled(ps), sawAllWaiting };
    } finally {
      release();
    }
  }


  const capKey = (prac: string, day: string) =>
    capacityLockKey({ tenantId: T.tenantId, practitionerId: prac, serviceId: SVC, dayKey: day });
  const activeAt = (prac: string, when: Date) =>
    db.booking.findMany({
      where: { tenantId: T.tenantId, practitionerId: prac, serviceId: SVC, scheduledFor: when, status: { not: "CANCELLED" } },
      select: { id: true },
    });
  const valueOf = <V,>(s: PromiseSettledResult<unknown>): V => {
    if (s.status === "rejected") throw s.reason;
    return s.value as V;
  };

  /** El cambio del paciente dijo lo que pasó en la base: ok ⇔ la fila se movió y hay UN audit más. */
  async function assertHonest(r: PortalRescheduleResult, id: string, from: Date, to: Date, auditsBefore: number) {
    const b = await row(id);
    const n = (await auditsOf(id)).length;
    if (r.ok) {
      expect(b.scheduledFor.getTime()).toBe(to.getTime());
      expect(n).toBe(auditsBefore + 1);
    } else {
      expect(b.scheduledFor.getTime()).not.toBe(to.getTime());
      expect(n).toBe(auditsBefore);
    }
    return b;
  }

  it("[PP-RSC8] contra el turnero, 10 rondas: un solo turno por slot de cupo 1", async () => {
    const day = DAYS[9];
    const baseDay = DAYS[10];
    for (let i = 0; i < 10; i++) {
      const pat = await mkPatient();
      const from = at(baseDay, `${String(8 + i).padStart(2, "0")}:00`);
      const id = await mkBooking({ prac: P.tur, when: from, patientId: pat.patientId });
      const to = at(day, `${String(8 + i).padStart(2, "0")}:00`);
      const input: SubmitPublicBookingInput = {
        tenantSlug: T.slug,
        idempotencyKey: randomUUID(),
        practitionerId: P.tur,
        serviceId: SVC,
        scheduledFor: to.toISOString(),
        patient: {
          firstName: "Beto",
          lastName: "Turnero",
          email: `pp-rsc-${randomUUID().slice(0, 8)}@test.local`,
          phone: `11${Math.floor(Math.random() * 1e8).toString().padStart(8, "0")}`,
          dateOfBirth: "1990-05-10",
          documentId: `${30_000_000 + Math.floor(Math.random() * 9_000_000)}`,
          title: "Lumbalgia",
          notes: "Dolor lumbar",
        },
      };
      const { outs, sawAllWaiting } = await raceOnKey(
        capKey(P.tur, day),
        i % 2 === 0
          ? [() => reschedulePortalBooking(asPatient(pat), { bookingId: id, expectedScheduledFor: from, toScheduledFor: to }), () => submitPublicBooking(input)]
          : [() => submitPublicBooking(input), () => reschedulePortalBooking(asPatient(pat), { bookingId: id, expectedScheduledFor: from, toScheduledFor: to })],
      );
      const rsc = valueOf<PortalRescheduleResult>(outs[i % 2 === 0 ? 0 : 1]);
      const pub = valueOf<{ ok: boolean }>(outs[i % 2 === 0 ? 1 : 0]);
      expect(await activeAt(P.tur, to)).toHaveLength(1);
      expect(rsc.ok !== pub.ok).toBe(true);
      if (!rsc.ok) expect(rsc.error).toBe("slotTaken");
      await assertHonest(rsc, id, from, to, 0);
      expect(sawAllWaiting).toBe(true);
    }
  });

  it("[PP-RSC9] contra updateBooking del staff (otro turno al mismo slot), 10 rondas", async () => {
    const day = DAYS[11];
    const baseDay = DAYS[12];
    const otherDay = DAYS[13];
    for (let i = 0; i < 10; i++) {
      const pat = await mkPatient();
      const other = await mkPatient();
      const hh = `${String(8 + i).padStart(2, "0")}:00`;
      const from = at(baseDay, hh);
      const id = await mkBooking({ prac: P.staff, when: from, patientId: pat.patientId });
      const y = await mkBooking({ prac: P.staff, when: at(otherDay, hh), patientId: other.patientId });
      const to = at(day, hh);
      const staff = () => updateBooking({ id: y, scheduledFor: to.toISOString() });
      const rscCall = () => reschedulePortalBooking(asPatient(pat), { bookingId: id, expectedScheduledFor: from, toScheduledFor: to });
      const { outs, sawAllWaiting } = await raceOnKey(capKey(P.staff, day), i % 2 === 0 ? [rscCall, staff] : [staff, rscCall]);
      const rsc = valueOf<PortalRescheduleResult>(outs[i % 2 === 0 ? 0 : 1]);
      valueOf(outs[i % 2 === 0 ? 1 : 0]); // el staff no tira
      const there = await activeAt(P.staff, to);
      expect(there).toHaveLength(1);
      expect(there[0].id).toBe(rsc.ok ? id : y);
      await assertHonest(rsc, id, from, to, 0);
      expect(sawAllWaiting).toBe(true);
    }
  });

  it("[PP-RSC10] contra updateBooking del staff sobre el MISMO turno, 10 rondas: gana uno", async () => {
    for (let i = 0; i < 10; i++) {
      // Cada ronda usa 2 h libres del día (la del paciente y la del staff) y deja 1 h de aire: el ganador de una ronda
      // no puede ocupar el cupo del destino de la siguiente (eso sería otra carrera, no ésta). 5 rondas por día.
      const day = i < 5 ? DAYS[14] : DAYS[21];
      const h = 8 + 3 * (i % 5);
      const pat = await mkPatient();
      const from = at(DAYS[15], `${String(8 + i).padStart(2, "0")}:00`);
      const id = await mkBooking({ prac: P.same, when: from, patientId: pat.patientId });
      const { updatedAt } = await row(id);
      const toPatient = at(day, `${String(h).padStart(2, "0")}:00`);
      const toStaff = at(day, `${String(h + 1).padStart(2, "0")}:00`);
      const staff = () => updateBooking({ id, scheduledFor: toStaff.toISOString(), expectedUpdatedAt: updatedAt.toISOString() });
      const rscCall = () =>
        reschedulePortalBooking(asPatient(pat), { bookingId: id, expectedScheduledFor: from, toScheduledFor: toPatient });
      const { outs, sawAllWaiting } = await raceOnKey(capKey(P.same, day), i % 2 === 0 ? [rscCall, staff] : [staff, rscCall]);
      const rsc = valueOf<PortalRescheduleResult>(outs[i % 2 === 0 ? 0 : 1]);
      const st = valueOf<{ ok: boolean }>(outs[i % 2 === 0 ? 1 : 0]);
      const b = await assertHonest(rsc, id, from, toPatient, 0);
      // Exactamente uno escribió: el turno está donde lo dejó el ganador.
      expect(rsc.ok !== st.ok).toBe(true);
      expect(b.scheduledFor.getTime()).toBe(rsc.ok ? toPatient.getTime() : toStaff.getTime());
      if (!rsc.ok) expect(rsc.error).toBe("stale");
      expect(sawAllWaiting).toBe(true);
    }
  });

  it("[PP-RSC11] contra el candado del día, 10 rondas: nunca un turno movido debajo de un candado que no lo vio", async () => {
    const day = DAYS[16];
    for (let i = 0; i < 10; i++) {
      const pat = await mkPatient();
      const hour = 8 + i;
      const hh = `${String(hour).padStart(2, "0")}:00`;
      const from = at(DAYS[17], hh);
      const id = await mkBooking({ prac: P.lock, when: from, patientId: pat.patientId });
      const to = at(day, hh);
      // Franja de UNA hora (la del destino): cada ronda usa su hora y el día sigue sirviendo para la siguiente.
      const lock = () =>
        applyDayLock({
          dayKey: day,
          practitionerIds: [P.lock],
          allDay: false,
          startMin: hour * 60,
          endMin: hour * 60 + 60,
          bookingsDecision: "keep",
          expectedAffectedIds: [],
        });
      const rscCall = () => reschedulePortalBooking(asPatient(pat), { bookingId: id, expectedScheduledFor: from, toScheduledFor: to });
      const { outs, sawAllWaiting } = await raceOnKey(capKey(P.lock, day), i % 2 === 0 ? [rscCall, lock] : [lock, rscCall]);
      const rsc = valueOf<PortalRescheduleResult>(outs[i % 2 === 0 ? 0 : 1]);
      valueOf(outs[i % 2 === 0 ? 1 : 0]);
      const blocks = await db.timeBlock.count({
        where: { tenantId: T.tenantId, practitionerId: P.lock, deletedAt: null, startsAt: to },
      });
      await assertHonest(rsc, id, from, to, 0);
      // O se movió y el candado no se aplicó (vio un afectado que no esperaba), o se aplicó y el cambio vio el bloqueo.
      expect(rsc.ok ? blocks === 0 : blocks === 1).toBe(true);
      if (!rsc.ok) expect(rsc.error).toBe("slotTaken");
      expect(sawAllWaiting).toBe(true);
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  it("[PP-RSC12] doble envío del mismo cambio: mismo resultado, un audit, un mail", async () => {
    const pat = await mkPatient();
    const from = at(DAYS[18], "09:00");
    const id = await mkBooking({ prac: P.basic, when: from, patientId: pat.patientId });
    const to = at(DAYS[18], "17:00");
    const call = () => reschedulePortalBooking(asPatient(pat), { bookingId: id, expectedScheduledFor: from, toScheduledFor: to });
    const [a, b] = await Promise.all([call(), call()]);
    const results = [a, b];
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.filter((r) => r.ok && r.replay)).toHaveLength(1);
    expect(await auditsOf(id)).toHaveLength(1);
    expect(sent.filter((m) => m.kind === "booking_rescheduled_patient")).toHaveLength(1);
    expect((await row(id)).scheduledFor.getTime()).toBe(to.getTime());
  });

  it("[PP-RSC13] fuera de grilla o el paciente ya tiene un turno a esa hora → slotTaken sin escribir", async () => {
    const pat = await mkPatient();
    const from = at(DAYS[19], "09:00");
    const id = await mkBooking({ prac: P.basic, when: from, patientId: pat.patientId });
    // 10:07 no es de la grilla.
    expect(
      await reschedulePortalBooking(asPatient(pat), { bookingId: id, expectedScheduledFor: from, toScheduledFor: at(DAYS[19], "10:07") }),
    ).toEqual({ ok: false, error: "slotTaken" });
    // Otro turno del MISMO paciente con otro profesional a las 15:00: la grilla de `basic` está libre pero el índice
    // paciente-instante no deja dos turnos activos del paciente en el mismo instante.
    const to = at(DAYS[19], "15:00");
    await mkBooking({ prac: P.tz, when: to, patientId: pat.patientId });
    expect(await reschedulePortalBooking(asPatient(pat), { bookingId: id, expectedScheduledFor: from, toScheduledFor: to })).toEqual({
      ok: false,
      error: "slotTaken",
    });
    expect((await row(id)).scheduledFor.getTime()).toBe(from.getTime());
    expect(await auditsOf(id)).toHaveLength(0);
  });

  it("[PP-RSC14] horarios: el propio turno no ocupa el cupo y su horario no se ofrece; ventana de días", async () => {
    const pat = await mkPatient();
    const from = at(DAYS[20], "10:00");
    const id = await mkBooking({ prac: P.basic, when: from, patientId: pat.patientId });
    const r = await listRescheduleSlots({ who: asPatient(pat), bookingId: id, day: DAYS[20] });
    if (r.kind !== "ok") throw new Error(JSON.stringify(r));
    expect(r.remaining).toBe(2);
    expect(r.slots.map((s) => s.iso)).not.toContain(from.toISOString());
    // Cupo 1: sin excluirse, la franja de las 10:30 (pisa la suya, 10:00-11:00) saldría ocupada.
    const half = at(DAYS[20], "10:30").toISOString();
    expect(r.slots.find((s) => s.iso === half)).toMatchObject({ available: true });
    // Y se puede mover ahí (la escritura usa la misma vista).
    expect(
      await reschedulePortalBooking(asPatient(pat), { bookingId: id, expectedScheduledFor: from, toScheduledFor: new Date(half) }),
    ).toMatchObject({ ok: true });

    const w = await listRescheduleSlotWindow({ who: asPatient(pat), bookingId: id });
    if (w.kind !== "ok") throw new Error(JSON.stringify(w));
    expect(w.window.days.length).toBeGreaterThan(0);
    expect(w.window.days.flatMap((d) => d.slots.map((s) => s.iso))).not.toContain(from.toISOString());

    // Otra ficha no ve los horarios de este turno.
    const intruder = await mkPatient();
    expect(await listRescheduleSlots({ who: asPatient(intruder), bookingId: id, day: DAYS[20] })).toEqual({
      kind: "unavailable",
      reason: "not-found",
    });
    // [PP-W2F13] La cookie del invitado de OTRO turno no ve los horarios de éste (la consulta usa la misma identidad).
    const other = await mkBooking({ prac: P.basic, when: at(DAYS[22], "10:00"), patientId: pat.patientId });
    const otherCookie = makeBookingManageCookie({ bookingId: other, patientId: pat.patientId, tenantId: T.tenantId, scheduledFor: at(DAYS[22], "10:00") })!;
    const v = verifyBookingManageCookie(otherCookie.value, { expectedBookingId: other });
    if (v.status !== "ok") throw new Error("cookie");
    expect(await listRescheduleSlots({ who: { kind: "guest", claims: v.claims }, bookingId: id, day: DAYS[20] })).toEqual({
      kind: "unavailable",
      reason: "not-found",
    });
  });

  it("[PP-INT-W2-5] H-RSC-2: el staff que MUEVE un turno limpia las marcas de recordatorio al paciente; editar otra cosa no", async () => {
    // Las marcas eran del horario viejo: sin limpiarlas el cron daba el turno movido por «ya avisado» (la reprogramación
    // del portal ya las limpiaba en su UPDATE; la del staff, `applyBookingUpdateInTx`, no).
    const pat = await mkPatient();
    const from = at(DAYS[21], "15:00");
    const id = await mkBooking({ prac: P.staff, when: from, patientId: pat.patientId });
    const sentAt = new Date(Date.now() - 3_600_000);
    await db.booking.update({ where: { id }, data: { patientReminder24hSentAt: sentAt, patientDayReminderSentAt: sentAt } });

    // Sin mover el horario (solo la nota): las marcas quedan.
    expect(await updateBooking({ id, notes: "Trae los estudios" })).toMatchObject({ ok: true });
    expect(await row(id)).toMatchObject({ patientReminder24hSentAt: sentAt, patientDayReminderSentAt: sentAt });

    // Movido: las dos en NULL en el mismo UPDATE.
    const to = at(DAYS[21], "17:00");
    expect(await updateBooking({ id, scheduledFor: to.toISOString(), allowOverbooking: true, allowOutOfHours: true })).toMatchObject({ ok: true });
    const b = await row(id);
    expect(b.scheduledFor.getTime()).toBe(to.getTime());
    expect(b).toMatchObject({ patientReminder24hSentAt: null, patientDayReminderSentAt: null });
  });
});
