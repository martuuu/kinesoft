/**
 * [PP-MGA] Turnos del paciente en el portal y gestión del invitado (plan §33 §5.1 «Turnos», §5.2 C-PP4 / C-PP5, contrato
 * PP-W2-FIX de identidad, B4 del revisor de W1).
 *
 * Símbolos REALES contra Postgres en los tres roles (`test:integration` = kinesoft_app, `:owner` = BYPASSRLS,
 * `:service` = kinesoft_service): las lecturas de `lib/portal-bookings-internal.ts` (`getPortalBookings`,
 * `getPortalBookingDetail`, `getGuestBookingDetail`) y las actions `"use server"` de `lib/portal-booking-manage.ts`, que
 * llaman a los núcleos reales de CXL, RSC y PAY. Se mockea solo lo externo: la sesión de Supabase (`asUser`), la cookie
 * (el jar de `next/headers` de integration-setup), `next/cache`, el despacho del mail y la red de Mercado Pago (fake).
 *
 * ⛔ = se rechaza **y** las filas quedan intactas: cada intento compara una foto del turno (con `updatedAt`), de sus
 * cobros y de sus audits antes y después.
 *
 *   [PP-MGA1] Próximos / Historial: solo los turnos de la ficha de la sesión, en orden, por allow-list; staff → null.
 *   [PP-MGA2] Detalle del paciente: allow-list, sin PHI de más, veredictos de CXL/RSC, calendario sin PHI en el título.
 *   [PP-MGA3] Matriz ⛔ (C-PP5): turno de otro paciente, de otro consultorio (en los dos sentidos), otra cuenta, staff
 *             (aunque tenga una ficha vinculada), sin sesión, invitado sin cookie o con la de otro turno → las 5
 *             actions rechazan y nada cambia. Control positivo: el dueño cancela.
 *   [PP-MGA4] Invitado con su cookie: ve el detalle mínimo y cancela SOLO ese turno.
 *   [PP-MGA5] Cookie vieja: vencida, firmada sobre otro horario, y la de un turno que el invitado ya reprogramó (la action
 *             re-escribe la cookie nueva; la vieja queda ⛔).
 *   [PP-MGA6] B4: el invitado no recibe nada del plan (ni `isPlanBooking`, ni el «turno de plan», ni lo asignado por un
 *             pago del plan, ni «pagalo desde el plan»); el paciente con sesión sí.
 *   [PP-W3F11] (B3 del revisor de W3) el invitado no se entera de la obra social (`insurer-paid` → «escribile al
 *             consultorio» sin motivo) ni de que el plan pagó el turno (`paid` solo por asignaciones → `nothing-due`); el
 *             paciente con sesión sí ve los motivos reales.
 *   [PP-MGA7] `now`, `tenantId`, `patientId`, `userId` o un `ref` en el input → rechazo entero (schemas `strict`), sin
 *             escribir; el plazo vencido no se saltea con un reloj del cliente.
 *   [PP-MGA8] La lista de horarios usa el bucket del turnero `pub:slots:<ip>` (60/min).
 *   [PP-MGA9] Pagar: el paciente inicia el pago de su turno (checkout de Mercado Pago fake); ajeno → ⛔ sin cobro nuevo.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { cookies } from "next/headers";
import {
  PORTAL_BOOKING_DETAIL_KEYS,
  PORTAL_BOOKING_LIST_KEYS,
  getGuestBookingDetail,
  getPortalBookingDetail,
  getPortalBookings,
} from "@/lib/portal-bookings-internal";
import {
  cancelPortalBookingAction,
  listPortalRescheduleSlots,
  notifyPortalCannotAttendAction,
  reschedulePortalBookingAction,
  startPortalBookingPaymentAction,
} from "@/lib/portal-booking-manage";
import { BOOKING_MANAGE_COOKIE, makeBookingManageCookie, verifyBookingManageCookie } from "@/lib/booking-manage-token";
import { PORTAL_CANCEL_AUDIT } from "@/lib/portal-booking-cancel-internal";
import { __rateLimitInternals, rateLimit } from "@/lib/rate-limit";
import { __setEmailTransportForTests } from "@/lib/email";
import { localToARIso, toARDateKey, toARDow } from "@/lib/datetime-ar";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import { connectFakeAccount, installFakeMp, setPaymentPolicy, type InstalledFakeMp } from "@/tests/helpers/mp-connect-fake";
import { createPlan } from "@/tests/helpers/plan-factory";
import {
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const DAY = 86_400_000;
const HOUR = 3_600_000;
const SECRET = { dni: "DNI-SECRETO-7781", phone: "1155554444", notes: "nota-secreta-del-kine", title: "titulo-secreto-del-turno" };

/** Pared AR → instante. */
const at = (day: string, hhmm: string) => new Date(localToARIso(`${day}T${hhmm}:00`));
/** Días AR no domingo de 7 a 40 días adelante (horizonte del turnero, lejos de cualquier plazo). */
function weekdays(): string[] {
  const out: string[] = [];
  for (let d = 7; d <= 40; d++) {
    const key = toARDateKey(new Date(Date.now() + d * DAY));
    if (toARDow(new Date(localToARIso(`${key}T12:00:00`))) !== 0) out.push(key);
  }
  return out;
}

describe.skipIf(!RUN)("[PP-MGA] turnos del portal y gestión del invitado (C-PP4 / C-PP5)", { timeout: 180_000 }, () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let B: EphemeralTenant;
  /** Servicio público de A (sin dueño), 60', cupo 1: el que se reprograma por la grilla pública. */
  let SVC: string;
  let DAYS: string[];
  let dayIdx = 0;
  const users: string[] = [];
  /** Cuenta del portal `me`: ficha en A (con PHI de más para el barrido) y ficha en B. */
  let me: string;
  let mineA: string;
  let mineB: string;
  /** Otra cuenta con su ficha en A. */
  let other: string;
  let theirsA: string;
  /** El titular de A con una ficha de paciente vinculada a su usuario de staff (C-PP1: igual se rechaza). */
  let staffPatient: string;

  async function portalUser(): Promise<string> {
    const id = `pp-mga-user-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id, email: `${id}@test.local`, fullName: "Paciente Portal" } });
    users.push(id);
    return id;
  }

  async function patient(t: EphemeralTenant, userId: string | null, extra: { phone?: string; notes?: string; documentId?: string } = {}) {
    const s = uniqueSuffix();
    const p = await db.patient.create({
      data: {
        tenantId: t.tenantId,
        firstName: "Ana",
        lastName: `Mga ${s}`,
        documentId: extra.documentId ?? `DNI-${s}`,
        email: `ficha-${s}@test.local`,
        phone: extra.phone ?? null,
        notes: extra.notes ?? null,
        userId,
      },
      select: { id: true },
    });
    return p.id;
  }

  /** Un turno CONFIRMED a 7+ días (en plazo de cancelar 24 h y de reprogramar 60'), cada uno en su día. */
  async function booking(
    t: EphemeralTenant,
    patientId: string,
    o: { when?: Date; status?: "CONFIRMED" | "PENDING" | "CANCELLED" | "COMPLETED"; programId?: string; sessionId?: string; copagoCents?: number } = {}
  ): Promise<{ id: string; scheduledFor: Date }> {
    const when = o.when ?? at(DAYS[dayIdx++ % DAYS.length], "10:00");
    const b = await db.booking.create({
      data: {
        tenantId: t.tenantId,
        patientId,
        practitionerId: t.practitionerId,
        serviceId: t === A ? SVC : t.serviceId,
        scheduledFor: when,
        durationMin: 60,
        status: o.status ?? "CONFIRMED",
        idempotencyKey: `pub:${t.tenantId}:${randomUUID()}`,
        title: SECRET.title,
        notes: SECRET.notes,
        copagoCents: o.copagoCents ?? null,
        programId: o.programId ?? null,
        sessionId: o.sessionId ?? null,
      },
      select: { id: true, scheduledFor: true },
    });
    return b;
  }

  const guestCookieFor = (t: EphemeralTenant, patientId: string, b: { id: string; scheduledFor: Date }, now?: number) =>
    makeBookingManageCookie({ bookingId: b.id, patientId, tenantId: t.tenantId, scheduledFor: b.scheduledFor, now })!.value;
  const setGuestCookie = (value: string | null) =>
    value == null ? cookies().delete(BOOKING_MANAGE_COOKIE) : cookies().set(BOOKING_MANAGE_COOKIE, value);

  /** Foto de lo que una action podría tocar: el turno entero, sus cobros y sus audits. */
  async function snap(bookingId: string) {
    const [b, charges, audits] = await Promise.all([
      db.booking.findUniqueOrThrow({ where: { id: bookingId } }),
      db.onlineCharge.findMany({ where: { bookingId }, orderBy: { id: "asc" } }),
      db.auditEvent.findMany({ where: { entityId: bookingId }, orderBy: { id: "asc" } }),
    ]);
    return { b, charges, audits };
  }

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    A = await createEphemeralTenant(db);
    B = await createEphemeralTenant(db);
    for (const t of [A, B]) {
      await db.tenant.update({
        where: { id: t.tenantId },
        data: {
          portalCancelMinMinutes: 24 * 60,
          portalRescheduleMinMinutes: 60,
          businessHoursStart: 8,
          businessHoursEnd: 23,
          publicSlotStepMin: 30,
          whatsapp: "+5491122223333",
          phone: "011 4444-5555",
        },
      });
    }
    SVC = (
      await db.service.create({
        data: { tenantId: A.tenantId, practitionerId: null, name: "Kine 60", durationMin: 60, priceCents: 0, maxConcurrent: 1 },
      })
    ).id;
    DAYS = weekdays();
    me = await portalUser();
    other = await portalUser();
    mineA = await patient(A, me, { documentId: SECRET.dni, phone: SECRET.phone, notes: SECRET.notes });
    mineB = await patient(B, me);
    theirsA = await patient(A, other);
    staffPatient = await patient(A, A.userId);
  }, 180_000);

  beforeEach(() => {
    __rateLimitInternals.reset();
    setGuestCookie(null);
    asAnonymous();
    __setEmailTransportForTests(async () => ({ ok: true, transport: "resend", providerId: `re_${randomUUID()}` }));
  });
  afterEach(() => {
    __setEmailTransportForTests(null);
    setGuestCookie(null);
    asAnonymous();
  });

  afterAll(async () => {
    await A?.cleanup();
    await B?.cleanup();
    if (users.length) await db.userProfile.deleteMany({ where: { id: { in: users } } }).catch(() => {});
    await db?.$disconnect();
  }, 180_000);

  // ───────────────────────────────────────────────────────────────────────────
  it("[PP-MGA1] Próximos / Historial: solo la ficha de la sesión, en orden y por allow-list; staff y sin ficha → null", async () => {
    const soon = await booking(A, mineA, { when: new Date(Date.now() + 2 * DAY) });
    const later = await booking(A, mineA, { when: new Date(Date.now() + 9 * DAY) });
    const cancelledFuture = await booking(A, mineA, { when: new Date(Date.now() + 5 * DAY), status: "CANCELLED" });
    const past = await booking(A, mineA, { when: new Date(Date.now() - 3 * DAY), status: "COMPLETED" });
    const theirs = await booking(A, theirsA, { when: new Date(Date.now() + 3 * DAY) });
    const inB = await booking(B, mineB, { when: new Date(Date.now() + 3 * DAY) });

    asUser(me);
    const up = (await getPortalBookings(A.slug, "proximos"))!;
    const ids = up.map((r) => r.bookingId);
    expect(ids.indexOf(soon.id)).toBeGreaterThanOrEqual(0);
    expect(ids.indexOf(soon.id)).toBeLessThan(ids.indexOf(later.id));
    for (const x of [cancelledFuture, past, theirs, inB]) expect(ids).not.toContain(x.id);
    const hist = (await getPortalBookings(A.slug, "historial"))!;
    const hids = hist.map((r) => r.bookingId);
    expect(hids).toEqual(expect.arrayContaining([cancelledFuture.id, past.id]));
    for (const x of [soon, later, theirs, inB]) expect(hids).not.toContain(x.id);
    // Historial: el más nuevo primero (el cancelado a futuro va antes que el atendido hace 3 días).
    expect(hids.indexOf(cancelledFuture.id)).toBeLessThan(hids.indexOf(past.id));
    for (const r of [...up, ...hist]) expect(Object.keys(r).sort()).toEqual([...PORTAL_BOOKING_LIST_KEYS].sort());
    const json = JSON.stringify([up, hist]);
    for (const s of Object.values(SECRET)) expect(json).not.toContain(s);

    // La cuenta en B ve los suyos de B, nunca los de A.
    const upB = (await getPortalBookings(B.slug, "proximos"))!;
    expect(upB.map((r) => r.bookingId)).toEqual([inB.id]);

    asUser(A.userId); // staff con ficha vinculada: C-PP1
    expect(await getPortalBookings(A.slug, "proximos")).toBeNull();
    asUser(other);
    expect(await getPortalBookings(B.slug, "proximos")).toBeNull(); // sin ficha en B
    asAnonymous();
    expect(await getPortalBookings(A.slug, "proximos")).toBeNull();
  });

  it("[PP-MGA2] detalle del paciente: allow-list, sin PHI, veredictos del server y calendario sin PHI en el título", async () => {
    const b = await booking(A, mineA);
    asUser(me);
    const d = (await getPortalBookingDetail(A.slug, b.id))!;
    expect(d).not.toBeNull();
    expect(d.viewer).toBe("patient");
    expect(Object.keys(d).sort()).toEqual(["booking", "clinic", "viewer"]);
    expect(Object.keys(d.booking).sort()).toEqual([...PORTAL_BOOKING_DETAIL_KEYS].sort());
    expect(d.clinic).not.toHaveProperty("contact");
    expect(d.booking).toMatchObject({
      bookingId: b.id,
      scheduledForIso: b.scheduledFor.toISOString(),
      status: "CONFIRMED",
      serviceName: "Kine 60",
      isPlanBooking: false,
      paidOnlineCents: 0,
      cancelledBy: null,
      refund: null,
      // En plazo y sin plata: «cancel»; reprogramar con 2 cambios; nada manda al consultorio → sin contacto.
      selfService: { cancel: { mode: "cancel" }, reschedule: { kind: "allowed", remaining: 2 }, needsClinicContact: false },
      clinicContact: null,
    });
    expect(d.booking.calendar?.googleUrl).toContain(encodeURIComponent(`Turno en `));
    expect(d.booking.calendar?.googleUrl).not.toContain(encodeURIComponent("Kine 60"));
    expect(d.booking.calendar?.icsUrl).toMatch(new RegExp(`/booking/${b.id}/ics\\?t=`));
    const json = JSON.stringify(d);
    for (const s of Object.values(SECRET)) expect(json).not.toContain(s);
    expect(json).not.toMatch(/tenantId|patientId|userId|programId|documentId|insur|coverage/i);

    // Ajeno: de otra ficha, de otro consultorio (con la sesión del otro slug también) → null.
    const theirs = await booking(A, theirsA);
    const inB = await booking(B, mineB);
    expect(await getPortalBookingDetail(A.slug, theirs.id)).toBeNull();
    expect(await getPortalBookingDetail(A.slug, inB.id)).toBeNull();
    expect(await getPortalBookingDetail(B.slug, b.id)).toBeNull();
    // Un turno que manda al consultorio trae el contacto (E4): plazo de cancelar vencido → BC3 C-AUS4: sin seña ni multa
    // es `whatsapp` (antes «Avisar», que quedó solo para los turnos de plan), con el mensaje armado.
    const near = await booking(A, mineA, { when: new Date(Date.now() + 3 * HOUR) });
    const dn = (await getPortalBookingDetail(A.slug, near.id))!;
    expect(dn.booking.selfService.cancel).toMatchObject({ mode: "whatsapp", reason: "late", rescheduledLate: false });
    expect(dn.booking.clinicContact).toEqual({ whatsapp: "+5491122223333", phone: "011 4444-5555" });
  });

  it("[PP-MGA3] matriz ⛔: ajeno, otro consultorio, otra cuenta, staff, sin sesión e invitado sin su cookie no tocan nada", async () => {
    const victim = await booking(A, theirsA); // turno de `other` en A
    const mineInB = await booking(B, mineB);
    const staffOwn = await booking(A, staffPatient);
    const anotherOfMine = await booking(A, mineA);
    const cookieOfMine = guestCookieFor(A, mineA, anotherOfMine);

    type Attempt = { label: string; target: { id: string; scheduledFor: Date }; scope: object; who: () => void };
    const attempts: Attempt[] = [
      { label: "paciente con id de otro paciente", target: victim, scope: { kind: "patient", slug: A.slug }, who: () => asUser(me) },
      { label: "paciente en A con id de B", target: mineInB, scope: { kind: "patient", slug: A.slug }, who: () => asUser(me) },
      { label: "paciente en B con id de A", target: victim, scope: { kind: "patient", slug: B.slug }, who: () => asUser(me) },
      { label: "otra cuenta sobre mi turno", target: anotherOfMine, scope: { kind: "patient", slug: A.slug }, who: () => asUser(other) },
      { label: "staff con ficha vinculada", target: staffOwn, scope: { kind: "patient", slug: A.slug }, who: () => asUser(A.userId) },
      { label: "sin sesión", target: anotherOfMine, scope: { kind: "patient", slug: A.slug }, who: () => asAnonymous() },
      { label: "invitado sin cookie", target: victim, scope: { kind: "guest" }, who: () => setGuestCookie(null) },
      { label: "invitado con la cookie de otro turno", target: victim, scope: { kind: "guest" }, who: () => setGuestCookie(cookieOfMine) },
      { label: "staff como invitado (sin cookie)", target: staffOwn, scope: { kind: "guest" }, who: () => asUser(A.userId) },
    ];
    for (const a of attempts) {
      const before = await snap(a.target.id);
      a.who();
      const base = { scope: a.scope, bookingId: a.target.id };
      const iso = a.target.scheduledFor.toISOString();
      const results = [
        await cancelPortalBookingAction({ ...base, expectedScheduledFor: iso, expected: { mode: "cancel", refundCents: 0 }, sheetUuid: randomUUID() }),
        await notifyPortalCannotAttendAction({ ...base, expectedScheduledFor: iso }),
        await reschedulePortalBookingAction({ ...base, expectedScheduledFor: iso, toScheduledFor: new Date(a.target.scheduledFor.getTime() + DAY).toISOString() }),
        await listPortalRescheduleSlots({ ...base }),
        await startPortalBookingPaymentAction({ ...base, purpose: "REST", sheetUuid: randomUUID() }),
      ];
      for (const r of results) expect(r.ok, `${a.label}: ${JSON.stringify(r)}`).toBe(false);
      // Ninguna dice nada del turno ajeno: el mismo rechazo que uno inexistente.
      expect(results.map((r) => (r.ok ? "ok" : r.code)), a.label).toEqual(["notAllowed", "notAllowed", "notAllowed", "notAllowed", "not-found"]);
      expect(await snap(a.target.id), a.label).toEqual(before);
      if (a.scope && (a.scope as { kind: string }).kind === "patient") {
        expect(await getPortalBookingDetail((a.scope as { slug: string }).slug, a.target.id), a.label).toBeNull();
      } else {
        expect(await getGuestBookingDetail(a.target.id), a.label).toBeNull();
      }
      setGuestCookie(null);
      asAnonymous();
    }

    // Control positivo (sin él, la matriz podía estar verde porque nada funciona): el dueño cancela el suyo.
    asUser(other);
    const ok = await cancelPortalBookingAction({
      scope: { kind: "patient", slug: A.slug },
      bookingId: victim.id,
      expectedScheduledFor: victim.scheduledFor.toISOString(),
      expected: { mode: "cancel", refundCents: 0 },
      sheetUuid: randomUUID(),
    });
    expect(ok).toEqual({ ok: true, data: { replay: false, refund: null } });
    expect((await db.booking.findUniqueOrThrow({ where: { id: victim.id } })).status).toBe("CANCELLED");
    const d = (await getPortalBookingDetail(A.slug, victim.id))!;
    expect(d.booking).toMatchObject({ status: "CANCELLED", cancelledBy: "patient", calendar: null });
  });

  it("[PP-MGA4] invitado con su cookie: detalle mínimo y cancela solo ese turno", async () => {
    const mine = await booking(A, mineA);
    const sibling = await booking(A, mineA); // otro turno de la MISMA ficha: la cookie es de UN turno
    setGuestCookie(guestCookieFor(A, mineA, mine));
    const d = (await getGuestBookingDetail(mine.id))!;
    expect(d.viewer).toBe("guest");
    expect(Object.keys(d.booking).sort()).toEqual([...PORTAL_BOOKING_DETAIL_KEYS].sort());
    expect(d.booking.selfService.cancel.mode).toBe("cancel");
    const json = JSON.stringify(d);
    for (const s of Object.values(SECRET)) expect(json).not.toContain(s);
    expect(json).not.toContain("@test.local");
    expect(await getGuestBookingDetail(sibling.id)).toBeNull();

    const beforeSibling = await snap(sibling.id);
    const onSibling = await cancelPortalBookingAction({
      scope: { kind: "guest" },
      bookingId: sibling.id,
      expectedScheduledFor: sibling.scheduledFor.toISOString(),
      expected: { mode: "cancel", refundCents: 0 },
      sheetUuid: randomUUID(),
    });
    expect(onSibling).toMatchObject({ ok: false, code: "notAllowed" });
    expect(await snap(sibling.id)).toEqual(beforeSibling);

    const r = await cancelPortalBookingAction({
      scope: { kind: "guest" },
      bookingId: mine.id,
      expectedScheduledFor: mine.scheduledFor.toISOString(),
      expected: { mode: "cancel", refundCents: 0 },
      sheetUuid: randomUUID(),
    });
    expect(r).toEqual({ ok: true, data: { replay: false, refund: null } });
    const row = await db.booking.findUniqueOrThrow({ where: { id: mine.id } });
    expect(row.status).toBe("CANCELLED");
    const audit = await db.auditEvent.findFirst({ where: { entityId: mine.id, action: PORTAL_CANCEL_AUDIT } });
    expect(audit?.actorId ?? null).toBeNull(); // el invitado no tiene usuario
  });

  it("[PP-MGA5] cookie vencida, de otro horario o de un turno ya reprogramado → ⛔ sin escribir", async () => {
    const b = await booking(A, mineA, { when: at(DAYS[2], "10:00") });
    // Vencida: emitida hace 2 h (vive ≤ 1 h).
    const expired = guestCookieFor(A, mineA, b, Date.now() - 2 * HOUR);
    // Firmada sobre otro horario (el turno ya no está ahí).
    const otherTime = guestCookieFor(A, mineA, { id: b.id, scheduledFor: new Date(b.scheduledFor.getTime() + HOUR) });
    for (const [label, value] of [["vencida", expired], ["otro horario", otherTime]] as const) {
      setGuestCookie(value);
      const before = await snap(b.id);
      expect(await getGuestBookingDetail(b.id), label).toBeNull();
      const r = await cancelPortalBookingAction({
        scope: { kind: "guest" },
        bookingId: b.id,
        expectedScheduledFor: b.scheduledFor.toISOString(),
        expected: { mode: "cancel", refundCents: 0 },
        sheetUuid: randomUUID(),
      });
      expect(r.ok, label).toBe(false);
      const rs = await listPortalRescheduleSlots({ scope: { kind: "guest" }, bookingId: b.id });
      expect(rs, label).toMatchObject({ ok: false, code: "notAllowed" });
      expect(await snap(b.id), label).toEqual(before);
    }

    // Reprogramar como invitado: la action re-escribe la cookie atada al horario nuevo; la vieja ya no sirve.
    const old = guestCookieFor(A, mineA, b);
    setGuestCookie(old);
    const day = DAYS[3];
    const slots = await listPortalRescheduleSlots({ scope: { kind: "guest" }, bookingId: b.id, day });
    expect(slots.ok && slots.data.kind).toBe("day");
    if (!slots.ok || slots.data.kind !== "day") return;
    const to = slots.data.slots.find((s) => s.available && s.iso === at(day, "15:00").toISOString());
    expect(to).toBeTruthy();
    const r = await reschedulePortalBookingAction({
      scope: { kind: "guest" },
      bookingId: b.id,
      expectedScheduledFor: b.scheduledFor.toISOString(),
      toScheduledFor: to!.iso,
    });
    expect(r).toMatchObject({ ok: true, data: { scheduledForIso: to!.iso, remaining: 1, replay: false } });
    const fresh = cookies().get(BOOKING_MANAGE_COOKIE)?.value;
    expect(fresh).toBeTruthy();
    expect(fresh).not.toBe(old);
    const v = verifyBookingManageCookie(fresh, { expectedBookingId: b.id });
    expect(v.status === "ok" && v.claims.scheduledForMs).toBe(new Date(to!.iso).getTime());
    expect(JSON.stringify(r)).not.toContain(fresh!); // httpOnly: el valor no vuelve al cliente
    expect((await getGuestBookingDetail(b.id))?.booking.scheduledForIso).toBe(to!.iso);

    setGuestCookie(old);
    const moved = { id: b.id, scheduledFor: new Date(to!.iso) };
    const before = await snap(b.id);
    expect(await getGuestBookingDetail(b.id)).toBeNull();
    const again = await cancelPortalBookingAction({
      scope: { kind: "guest" },
      bookingId: b.id,
      expectedScheduledFor: moved.scheduledFor.toISOString(),
      expected: { mode: "cancel", refundCents: 0 },
      sheetUuid: randomUUID(),
    });
    expect(again.ok).toBe(false);
    expect(await notifyPortalCannotAttendAction({ scope: { kind: "guest" }, bookingId: b.id, expectedScheduledFor: moved.scheduledFor.toISOString() })).toMatchObject({ ok: false });
    expect(await snap(b.id)).toEqual(before);
  });

  it("[PP-MGA6] B4: el invitado no recibe nada del plan; el paciente con sesión sí", async () => {
    let fake: InstalledFakeMp | null = null;
    const prevMode = process.env.MP_CONNECT_MODE;
    try {
      fake = installFakeMp();
      process.env.MP_CONNECT_MODE = "fake";
      const acc = await connectFakeAccount(db, A, { practitionerId: A.practitionerId });
      await setPaymentPolicy(db, A.tenantId, { mode: "OPTIONAL", chargeKind: "FIXED", fixedCents: 100_000, useClinicAccount: false });
      // Plan cobrado TOTAL: el turno no se paga suelto («pagalo desde el plan»).
      await db.bookingPaymentPolicy.update({ where: { tenantId: A.tenantId }, data: { planPaymentMode: "TOTAL" } });
      const plan = await createPlan(db, A, { patientId: mineA, sessions: 1 });
      const b = await booking(A, mineA, { programId: plan.programId, sessionId: plan.sessionIds[0], copagoCents: 500_000 });
      // Un pago del plan PAID asignado a este turno (como lo escribe PLANPAY-a): suma a `onlineDepositCents` por el trigger.
      const chargeId = `pp-mga-oc-${uniqueSuffix()}`;
      await db.$executeRawUnsafe(
        `INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId",
           "bookingId", "programId", "amountCents", currency, concept, "publicToken", "createdByUserId", "expiresAt",
           "idempotencyKey", "createdAt", "updatedAt")
         VALUES ($1, $2, 'LINK'::"OnlineChargeOrigin", 'FREE'::"OnlineChargeKind", 'ACTIVE'::"OnlineChargeStatus", $3, $4, $5,
           NULL, $6, 300000, 'ARS', 'Saldo del plan', $7, 'test-user', (now() AT TIME ZONE 'UTC') + interval '1 day', $8,
           now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`,
        chargeId,
        A.tenantId,
        acc.accountId,
        A.practitionerId,
        mineA,
        plan.programId,
        randomBytes(16).toString("base64url"),
        `plan:${plan.programId}:${randomUUID()}`
      );
      await db.$executeRawUnsafe(
        `UPDATE "OnlineCharge" SET status = 'PAID', "mpStatus" = 'approved', "mpPaymentId" = $2, "paidAmountCents" = "amountCents",
           "approvedAt" = now() AT TIME ZONE 'UTC', "settledAt" = now() AT TIME ZONE 'UTC', "paymentMethodId" = 'account_money',
           "paymentTypeId" = 'account_money', installments = 1, "updatedAt" = now() AT TIME ZONE 'UTC' WHERE id = $1`,
        chargeId,
        String(Math.floor(Math.random() * 1e9))
      );
      await db.$executeRawUnsafe(
        `INSERT INTO "OnlineChargeAllocation" (id, "tenantId", "chargeId", "programId", "patientId", "bookingId", cents)
         VALUES ($1, $2, $3, $4, $5, $6, 200000)`,
        `pp-mga-al-${uniqueSuffix()}`,
        A.tenantId,
        chargeId,
        plan.programId,
        mineA,
        b.id
      );
      const fresh = await db.booking.findUniqueOrThrow({ where: { id: b.id }, select: { onlineDepositCents: true } });
      expect(fresh.onlineDepositCents).toBe(200_000); // no vacuo: el plan cubrió parte del turno

      asUser(me);
      const pd = (await getPortalBookingDetail(A.slug, b.id))!;
      expect(pd.booking).toMatchObject({ isPlanBooking: true, paidOnlineCents: 200_000 });
      expect(pd.booking.selfService.cancel).toMatchObject({ mode: "notify", reason: "plan-booking" });
      expect(pd.booking.pay).toMatchObject({ kind: "unavailable", reason: "plan-total" });

      asAnonymous();
      setGuestCookie(guestCookieFor(A, mineA, b));
      const gd = (await getGuestBookingDetail(b.id))!;
      expect(gd.booking).toMatchObject({ isPlanBooking: false, paidOnlineCents: 0 });
      expect(gd.booking.selfService.cancel).toEqual({ mode: "contact", reason: "blocked", blockers: [] });
      expect(gd.booking.pay).toMatchObject({ kind: "unavailable", reason: "no-account" });
      // Barrido de VALORES del turno (las claves son las de la allow-list, `isPlanBooking` incluida): ningún texto ni
      // motivo habla del plan, ni aparece su id, ni lo que asignó.
      const values: string[] = [];
      const walk = (v: unknown): void => {
        if (v == null) return;
        if (typeof v === "object") Object.values(v as object).forEach(walk);
        else values.push(String(v));
      };
      walk(gd.booking);
      expect(values.filter((v) => /plan/i.test(v))).toEqual([]);
      const json = JSON.stringify(gd);
      expect(json).not.toContain(plan.programId);
      expect(values).not.toContain("200000");
      for (const s of Object.values(SECRET)) expect(json).not.toContain(s);
    } finally {
      fake?.uninstall();
      if (prevMode === undefined) delete process.env.MP_CONNECT_MODE;
      else process.env.MP_CONNECT_MODE = prevMode;
      await db.bookingPaymentPolicy.deleteMany({ where: { tenantId: A.tenantId } });
    }
  });

  it("[PP-W3F11] B3: el invitado no ve «tu obra social ya pagó» ni «ya está pagado» por el plan; el paciente sí", async () => {
    // (a) La obra social liquidó el turno: el paciente ve el motivo; el invitado, «escribile al consultorio» sin motivo.
    const os = await booking(A, mineA);
    await db.booking.update({ where: { id: os.id }, data: { insurerPaidAt: new Date() } });
    asUser(me);
    const pa = (await getPortalBookingDetail(A.slug, os.id))!;
    expect(pa.booking.selfService.cancel).toEqual({ mode: "contact", reason: "blocked", blockers: ["insurer-paid"] });
    asAnonymous();
    setGuestCookie(guestCookieFor(A, mineA, os));
    const ga = (await getGuestBookingDetail(os.id))!;
    expect(ga.booking.selfService.cancel).toEqual({ mode: "contact", reason: "blocked", blockers: [] });

    // (b) Turno de plan pagado ENTERO por un pago del plan (asignación = copago): «Pagado con el plan».
    let fake: InstalledFakeMp | null = null;
    const prevMode = process.env.MP_CONNECT_MODE;
    try {
      fake = installFakeMp();
      process.env.MP_CONNECT_MODE = "fake";
      // La cuenta del profesional puede venir de [PP-MGA6] (una por profesional): se reusa si ya está.
      const existing = await db.mpAccount.findFirst({ where: { tenantId: A.tenantId, practitionerId: A.practitionerId }, select: { id: true } });
      const acc = existing ? { accountId: existing.id } : await connectFakeAccount(db, A, { practitionerId: A.practitionerId });
      await setPaymentPolicy(db, A.tenantId, { mode: "OPTIONAL", chargeKind: "FIXED", fixedCents: 100_000, useClinicAccount: false });
      // «Por turno o el plan»: el turno de plan se puede pagar suelto, así el motivo que se ve es el del pago.
      await db.bookingPaymentPolicy.update({ where: { tenantId: A.tenantId }, data: { planPaymentMode: "BOTH" } });
      const plan = await createPlan(db, A, { patientId: mineA, sessions: 1 });
      const b = await booking(A, mineA, { programId: plan.programId, sessionId: plan.sessionIds[0], copagoCents: 500_000 });
      const chargeId = `pp-w3f11-oc-${uniqueSuffix()}`;
      await db.$executeRawUnsafe(
        `INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId",
           "bookingId", "programId", "amountCents", currency, concept, "publicToken", "createdByUserId", "expiresAt",
           "idempotencyKey", "createdAt", "updatedAt")
         VALUES ($1, $2, 'LINK'::"OnlineChargeOrigin", 'FREE'::"OnlineChargeKind", 'ACTIVE'::"OnlineChargeStatus", $3, $4, $5,
           NULL, $6, 500000, 'ARS', 'Saldo del plan', $7, 'test-user', (now() AT TIME ZONE 'UTC') + interval '1 day', $8,
           now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`,
        chargeId,
        A.tenantId,
        acc.accountId,
        A.practitionerId,
        mineA,
        plan.programId,
        randomBytes(16).toString("base64url"),
        `plan:${plan.programId}:${randomUUID()}`
      );
      await db.$executeRawUnsafe(
        `UPDATE "OnlineCharge" SET status = 'PAID', "mpStatus" = 'approved', "mpPaymentId" = $2, "paidAmountCents" = "amountCents",
           "approvedAt" = now() AT TIME ZONE 'UTC', "settledAt" = now() AT TIME ZONE 'UTC', "paymentMethodId" = 'account_money',
           "paymentTypeId" = 'account_money', installments = 1, "updatedAt" = now() AT TIME ZONE 'UTC' WHERE id = $1`,
        chargeId,
        String(Math.floor(Math.random() * 1e9))
      );
      await db.$executeRawUnsafe(
        `INSERT INTO "OnlineChargeAllocation" (id, "tenantId", "chargeId", "programId", "patientId", "bookingId", cents)
         VALUES ($1, $2, $3, $4, $5, $6, 500000)`,
        `pp-w3f11-al-${uniqueSuffix()}`,
        A.tenantId,
        chargeId,
        plan.programId,
        mineA,
        b.id
      );
      // «Pagado con el plan» (lo que escribe `mark-paid` de PLANPAY-a): PAID por Mercado Pago, sin cobrador.
      await db.$executeRawUnsafe(
        `UPDATE "Booking" SET "paymentStatus" = 'PAID', "copagoPaymentMethod" = 'MERCADO_PAGO', "copagoCollectedById" = NULL,
           "copagoPaidAt" = now() AT TIME ZONE 'UTC' WHERE id = $1`,
        b.id
      );
      expect((await db.booking.findUniqueOrThrow({ where: { id: b.id } })).onlineDepositCents).toBe(500_000);

      asUser(me);
      const pd = (await getPortalBookingDetail(A.slug, b.id))!;
      expect(pd.booking.pay).toMatchObject({ kind: "unavailable", reason: "paid" });
      asAnonymous();
      setGuestCookie(guestCookieFor(A, mineA, b));
      const gd = (await getGuestBookingDetail(b.id))!;
      expect(gd.booking.pay).toMatchObject({ kind: "unavailable", reason: "nothing-due" });
      expect(gd.booking.paidOnlineCents).toBe(0);

      // Control: pagado a mano en el mostrador NO es «del plan» → el invitado ve «ya está pagado» (no revela nada).
      const cash = await booking(A, mineA, { copagoCents: 500_000 });
      await db.booking.update({
        where: { id: cash.id },
        data: { paymentStatus: "PAID", copagoPaymentMethod: "CASH", copagoCollectedById: A.userId, copagoPaidAt: new Date() },
      });
      setGuestCookie(guestCookieFor(A, mineA, cash));
      expect((await getGuestBookingDetail(cash.id))!.booking.pay).toMatchObject({ kind: "unavailable", reason: "paid" });
    } finally {
      fake?.uninstall();
      if (prevMode === undefined) delete process.env.MP_CONNECT_MODE;
      else process.env.MP_CONNECT_MODE = prevMode;
      await db.bookingPaymentPolicy.deleteMany({ where: { tenantId: A.tenantId } });
    }
  });

  it("[PP-MGA7] `now`, ids o un `ref` en el input se rechazan enteros; el plazo vencido no se saltea", async () => {
    // A 3 h: fuera del plazo de cancelar (24 h). Con un `now` de hace 2 días, un núcleo que lo aceptara cancelaría.
    const near = await booking(A, mineA, { when: new Date(Date.now() + 3 * HOUR) });
    const theirs = await booking(A, theirsA);
    asUser(me);
    const before = await snap(near.id);
    const beforeTheirs = await snap(theirs.id);
    const iso = near.scheduledFor.toISOString();
    const cancelBase = {
      scope: { kind: "patient", slug: A.slug },
      bookingId: near.id,
      expectedScheduledFor: iso,
      expected: { mode: "cancel", refundCents: 0 },
      sheetUuid: randomUUID(),
    };
    const injected = [
      { ...cancelBase, now: new Date(Date.now() - 2 * DAY).toISOString() },
      { ...cancelBase, tenantId: B.tenantId },
      { ...cancelBase, patientId: theirsA, bookingId: theirs.id },
      { ...cancelBase, userId: other },
      { ...cancelBase, scope: { kind: "patient", slug: A.slug, tenantId: A.tenantId, patientId: theirsA } },
      { ...cancelBase, scope: { kind: "ref", ref: { tenantId: A.tenantId, patientId: theirsA, userId: other } } },
      { ...cancelBase, principal: { kind: "ref", ref: { tenantId: A.tenantId, patientId: theirsA, userId: other } } },
    ];
    for (const raw of injected) {
      const r = await cancelPortalBookingAction(raw);
      expect(r, JSON.stringify(Object.keys(raw))).toMatchObject({ ok: false, code: "invalid" });
    }
    expect(await notifyPortalCannotAttendAction({ scope: { kind: "patient", slug: A.slug }, bookingId: near.id, expectedScheduledFor: iso, now: iso })).toMatchObject({ ok: false, code: "invalid" });
    expect(await reschedulePortalBookingAction({ scope: { kind: "guest" }, bookingId: near.id, expectedScheduledFor: iso, toScheduledFor: iso, claims: {} })).toMatchObject({ ok: false, code: "invalid" });
    expect(await listPortalRescheduleSlots({ scope: { kind: "patient", slug: A.slug }, bookingId: near.id, tenantId: B.tenantId })).toMatchObject({ ok: false, code: "invalid" });
    expect(await startPortalBookingPaymentAction({ scope: { kind: "patient", slug: A.slug }, bookingId: near.id, purpose: "REST", sheetUuid: randomUUID(), amountCents: 1 })).toMatchObject({ ok: false, code: "invalid" });
    expect(await snap(near.id)).toEqual(before);
    expect(await snap(theirs.id)).toEqual(beforeTheirs);

    // Sin las claves de más, el reloj es el del server: fuera de plazo → `stale` (la hoja que «vio» cancel ya no vale).
    const honest = await cancelPortalBookingAction(cancelBase);
    expect(honest).toMatchObject({ ok: false });
    expect(await snap(near.id)).toEqual(before);
  });

  it("[PP-MGA8] la lista de horarios usa el bucket del turnero `pub:slots:<ip>` (60/min)", async () => {
    const b = await booking(A, mineA);
    asUser(me);
    const ok = await listPortalRescheduleSlots({ scope: { kind: "patient", slug: A.slug }, bookingId: b.id });
    expect(ok.ok && ok.data.kind).toBe("window");
    // Se agota el MISMO bucket que el turnero (sin IP en los headers del test → «unknown», como `clientIp`).
    for (let i = 0; i < 60; i++) await rateLimit("pub:slots:unknown", { limit: 60, windowMs: 60_000 });
    const limited = await listPortalRescheduleSlots({ scope: { kind: "patient", slug: A.slug }, bookingId: b.id });
    expect(limited).toMatchObject({ ok: false, code: "rateLimited" });
  });

  it("[PP-MGA9] pagar: el paciente abre el checkout de su turno; un turno ajeno → ⛔ sin cobro nuevo", async () => {
    let fake: InstalledFakeMp | null = null;
    const prevMode = process.env.MP_CONNECT_MODE;
    try {
      fake = installFakeMp();
      process.env.MP_CONNECT_MODE = "fake";
      await connectFakeAccount(db, B, { practitionerId: B.practitionerId });
      await setPaymentPolicy(db, B.tenantId, { mode: "OPTIONAL", chargeKind: "FIXED", fixedCents: 100_000, useClinicAccount: false });
      const mine = await booking(B, mineB, { copagoCents: 500_000 });
      const otherPatientB = await patient(B, other);
      const theirs = await booking(B, otherPatientB, { copagoCents: 500_000 });

      asUser(me);
      const before = await snap(theirs.id);
      const bad = await startPortalBookingPaymentAction({ scope: { kind: "patient", slug: B.slug }, bookingId: theirs.id, purpose: "REST", sheetUuid: randomUUID() });
      expect(bad).toMatchObject({ ok: false, code: "not-found" });
      expect(await snap(theirs.id)).toEqual(before);

      const d = (await getPortalBookingDetail(B.slug, mine.id))!;
      expect(d.booking.pay.kind).toBe("payable");
      const r = await startPortalBookingPaymentAction({ scope: { kind: "patient", slug: B.slug }, bookingId: mine.id, purpose: "REST", sheetUuid: randomUUID() });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.data.checkoutUrl).toMatch(/^https?:\/\//);
      expect(r.data.payUrl).toMatch(/\/pagar\//);
      const links = await db.onlineCharge.findMany({ where: { bookingId: mine.id, origin: "LINK" } });
      expect(links).toHaveLength(1);
      expect(links[0]).toMatchObject({ patientId: mineB, createdByUserId: me, amountCents: 500_000, status: "ACTIVE" });
    } finally {
      fake?.uninstall();
      if (prevMode === undefined) delete process.env.MP_CONNECT_MODE;
      else process.env.MP_CONNECT_MODE = prevMode;
    }
  });
});
