/**
 * [HF-MAIL] Hotfix del 29-nov: «saqué un turno en el turnero de TMP sin cuenta, con celular y email, y no me llegó el
 * mail; tampoco al reprogramarlo desde el link de gestión». Este archivo reproduce los dos caminos de punta a punta con
 * los símbolos REALES y un consultorio configurado como TMP (paleta de marca, teléfono y WhatsApp públicos, email
 * público, plazos del portal prendidos, WhatsApp apagado y el aviso por mail al profesional prendido):
 *
 *   turnero: `submitPublicBooking` → `notifyPatientOfOnlineBooking` → `buildPatientBookingMail` → `sendEmail` → EmailLog
 *   gestión: `GET /booking/<id>/gestionar/canje?t=…` (cookie `ks_bm`) → `listPortalRescheduleSlots` →
 *            `reschedulePortalBookingAction` → `afterReschedule` → `sendRescheduledMail` → `sendEmail` → EmailLog
 *
 * Se mockea solo lo externo: el rate limit (red), la sesión de Supabase (`asUser`), las cookies de Next (jar del setup)
 * y el DESPACHO del mail (`__setEmailTransportForTests`): la validación del destinatario, el armado, el log y el sink de
 * EmailLog son los reales, así lo que afirma este test es lo que en prod queda en la tabla y llega a Resend.
 *
 *   [HF-MAIL1] invitado, ficha NUEVA con celular y email → sale «turno confirmado» al email tipeado (EmailLog `sent`) y el
 *              resultado dice «Te mandamos un email» (`confirmationEmailSent`).
 *   [HF-MAIL2] el mismo invitado reprograma desde el link de gestión → sale «turno reprogramado» al mismo email.
 *   [HF-MAIL3] paciente con cuenta («Para mí», ficha vinculada) → confirmado y reprogramado a la casilla de la cuenta.
 *   [HF-MAIL4] el DNI tipeado es de una ficha EXISTENTE sin email (cargada por el consultorio o importada): el turno va a
 *              esa ficha y el email tipeado NO se guarda en ella (H4): queda en el snapshot del turno (`guestEmail`) con la
 *              nota «datos de contacto distintos a la ficha». Era la causa del reclamo de prod (no salía ningún mail).
 *              HF-TRN (decisión de Martin del 29-nov): los mails al paciente (confirmado, reprogramado y cancelado) salen
 *              al `guestEmail`, saludando con el nombre TIPEADO y sin link de reclamo de cuenta; el resultado dice «Te
 *              mandamos un email».
 *   [HF-MAIL5] el DNI es de una ficha existente CON otro email → los dos mails van al email de la ficha, nunca al tipeado.
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rate-limit")>();
  return { ...actual, rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }) };
});

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { cookies } from "next/headers";
import { submitPublicBooking, listPublicSlots } from "@/lib/public-booking";
import type { SubmitPublicBookingInput } from "@/lib/public-booking-types";
import { PUBLIC_CONTACT_MISMATCH_NOTE } from "@/lib/public-booking-internal";
import { cancelPortalBookingAction, listPortalRescheduleSlots, reschedulePortalBookingAction } from "@/lib/portal-booking-manage";
import { reschedulePortalBooking, type PortalRescheduleWho } from "@/lib/portal-booking-reschedule-internal";
import type { PortalPatientRef } from "@/lib/portal-identity-internal";
import { BOOKING_MANAGE_COOKIE } from "@/lib/booking-manage-token";
import { __setEmailTransportForTests, type SendEmailInput, type SendEmailResult } from "@/lib/email";
import { emailToHash } from "@/lib/email/log";
import { GET as canjeGET } from "@/app/(booking)/booking/[id]/gestionar/canje/route";
import { localToARIso, toARDateKey, toARDow } from "@/lib/datetime-ar";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import {
  ownerClient,
  createEphemeralTenant,
  addService,
  addPatient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";

/** Días hábiles AR (no domingo) entre 7 y 30 días adelante: lejos de los plazos del portal. */
function weekdays(): string[] {
  const out: string[] = [];
  for (let d = 7; d <= 30; d++) {
    const key = toARDateKey(new Date(Date.now() + d * 86_400_000));
    if (toARDow(new Date(localToARIso(`${key}T12:00:00`))) !== 0) out.push(key);
  }
  return out;
}

const rnd = (n: number) => Math.floor(Math.random() * 10 ** n).toString().padStart(n, "0");

describe.skipIf(!RUN)("[HF-MAIL] mails al paciente del turnero y de la reprogramación (hotfix 29-nov)", { timeout: 60_000 }, () => {
  let db: PrismaClient;
  let K: EphemeralTenant;
  let svc: string;
  let DAYS: string[];
  /** Horarios libres del primer día, para repartir entre las reservas (el único paciente+instante no deja repetir). */
  let slots: string[] = [];
  let cursor = 0;
  const profiles: string[] = [];
  const sent: SendEmailInput[] = [];

  const jar = () => cookies() as unknown as { get(n: string): { value: string } | undefined; set(n: string, v: string): void; delete(n: string): void };
  const nextSlot = () => slots[cursor++ % slots.length];

  type P = Partial<SubmitPublicBookingInput["patient"]>;
  function input(patient: P, extra: Partial<SubmitPublicBookingInput> = {}): SubmitPublicBookingInput {
    return {
      tenantSlug: K.slug,
      idempotencyKey: randomUUID(),
      practitionerId: K.practitionerId,
      serviceId: svc,
      scheduledFor: nextSlot(),
      ...extra,
      patient: {
        firstName: "Martín",
        lastName: `Prueba ${uniqueSuffix()}`,
        email: `hf-${uniqueSuffix()}@test.local`,
        // Como el reclamo: celular de Bahía Blanca tipeado sin el 9 (se guarda en E.164).
        phone: `291${rnd(7)}`,
        documentId: `2${rnd(7)}`,
        title: "Me duele la rodilla",
        ...patient,
      } as SubmitPublicBookingInput["patient"],
    };
  }

  const mails = (kind: SendEmailInput["kind"], bookingId: string) => sent.filter((m) => m.kind === kind && m.entityId === bookingId);
  const logs = (bookingId: string) =>
    db.emailLog.findMany({ where: { tenantId: K.tenantId, entity: "Booking", entityId: bookingId }, orderBy: { createdAt: "asc" } });

  /** El invitado entra por el link del mail / del resultado: la route canjea `?t=` por la cookie `ks_bm`. */
  async function enterManageLink(bookingId: string, manageLinkPath: string) {
    jar().delete(BOOKING_MANAGE_COOKIE);
    const res = await canjeGET(new Request(`http://localhost${manageLinkPath.replace("/gestionar?", "/gestionar/canje?")}`), {
      params: { id: bookingId },
    });
    expect(res.status).toBe(303);
    const set = res.headers.get("set-cookie") ?? "";
    const m = set.match(new RegExp(`${BOOKING_MANAGE_COOKIE}=([^;]+)`));
    expect(m, "la route no dejó la cookie de gestión").not.toBeNull();
    jar().set(BOOKING_MANAGE_COOKIE, m![1]);
  }

  /** Reprograma como invitado por las actions reales de `/booking/<id>/gestionar` (grilla → confirmar). */
  async function guestReschedule(bookingId: string, fromIso: string) {
    const grid = await listPortalRescheduleSlots({ scope: { kind: "guest" }, bookingId, day: DAYS[2] });
    expect(grid.ok, JSON.stringify(grid)).toBe(true);
    if (!grid.ok || grid.data.kind !== "day") throw new Error("sin grilla");
    const to = grid.data.slots.find((s) => s.available)?.iso;
    if (!to) throw new Error("sin horario libre para reprogramar");
    const r = await reschedulePortalBookingAction({ scope: { kind: "guest" }, bookingId, expectedScheduledFor: fromIso, toScheduledFor: to });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    return to;
  }

  beforeAll(async () => {
    db = ownerClient();
    K = await createEphemeralTenant(db);
    // Como TMP: paleta de marca, contacto público, plazos del portal prendidos (si no, la gestión no ofrece reprogramar).
    await db.tenant.update({
      where: { id: K.tenantId },
      data: {
        palette: "tmp",
        phone: "+5492914000000",
        whatsapp: "+5492914000000",
        publicEmail: `consultorio-${uniqueSuffix()}@test.local`,
        portalRescheduleMinMinutes: 60,
        portalCancelMinMinutes: 120,
      },
    });
    // M21: el aviso por mail AL PROFESIONAL prendido no tiene que tapar el del paciente (son independientes).
    await db.practitioner.update({ where: { id: K.practitionerId }, data: { notifyBookingEmail: true } });
    svc = await addService(db, K, { name: "Osteopatía", durationMin: 60, priceCents: 0, maxConcurrent: 200 });
    DAYS = weekdays();
    const list = await listPublicSlots({ tenantSlug: K.slug, practitionerId: K.practitionerId, serviceId: svc, date: DAYS[0] });
    slots = list.filter((x) => x.available).map((x) => x.iso);
    if (slots.length < 5) throw new Error("sin horarios libres en el día de prueba");
  });
  afterAll(async () => {
    __setEmailTransportForTests(null);
    await K?.cleanup();
    if (profiles.length) await db.userProfile.deleteMany({ where: { id: { in: profiles } } });
    await db?.$disconnect();
  });
  beforeEach(() => {
    // Prod hoy: WhatsApp apagado. El mail no depende de WhatsApp (el recordatorio único de WA2 no toca estos dos).
    vi.stubEnv("WHATSAPP_MODE", "off");
    sent.length = 0;
    __setEmailTransportForTests(async (i): Promise<SendEmailResult> => {
      sent.push(i);
      return { ok: true, transport: "resend", providerId: `re_${sent.length}` };
    });
    asAnonymous();
    jar().delete(BOOKING_MANAGE_COOKIE);
  });
  afterEach(() => vi.restoreAllMocks());

  it("[HF-MAIL1] invitado con ficha nueva: «turno confirmado» al email tipeado, EmailLog sent y «Te mandamos un email»", async () => {
    const email = `nuevo-${uniqueSuffix()}@test.local`;
    const r = await submitPublicBooking(input({ email }));
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) return;
    const id = r.data.bookingId;
    expect(r.data.next).toBe("reserved");
    expect(r.data.confirmationEmailSent).toBe(true);
    const p = await db.booking.findUniqueOrThrow({ where: { id }, select: { patient: { select: { email: true } } } });
    expect(p.patient?.email).toBe(email);
    const m = mails("booking_confirmed_patient", id);
    expect(m.map((x) => x.to)).toEqual([email]);
    expect(m[0].html).toContain("/gestionar?t=");
    const rows = await logs(id);
    expect(rows.filter((x) => x.kind === "booking_confirmed_patient").map((x) => [x.status, x.toHash])).toEqual([["sent", emailToHash(email)]]);
  });

  it("[HF-MAIL2] el invitado reprograma desde el link de gestión: «turno reprogramado» al mismo email", async () => {
    const email = `resched-${uniqueSuffix()}@test.local`;
    const r = await submitPublicBooking(input({ email }));
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) return;
    const id = r.data.bookingId;
    const from = (await db.booking.findUniqueOrThrow({ where: { id }, select: { scheduledFor: true } })).scheduledFor;
    await enterManageLink(id, r.data.manageLinkPath!);
    sent.length = 0;
    const to = await guestReschedule(id, from.toISOString());
    expect((await db.booking.findUniqueOrThrow({ where: { id } })).scheduledFor.toISOString()).toBe(to);
    expect(mails("booking_rescheduled_patient", id).map((x) => x.to)).toEqual([email]);
    const rows = await logs(id);
    expect(rows.filter((x) => x.kind === "booking_rescheduled_patient").map((x) => x.status)).toEqual(["sent"]);
  });

  it("[HF-MAIL3] paciente con cuenta («Para mí»): confirmado y reprogramado a la casilla de la cuenta", async () => {
    const uid = `test-hf-mail-${uniqueSuffix()}`;
    const accountEmail = `${uid}@test.local`;
    await db.userProfile.create({ data: { id: uid, email: accountEmail } });
    profiles.push(uid);
    const pid = await addPatient(db, K, { email: accountEmail, documentId: `3${rnd(7)}` });
    await db.patient.update({ where: { id: pid }, data: { userId: uid } });
    asUser(uid);
    const r = await submitPublicBooking(input({ email: "" }, { forWhom: "self" }));
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) return;
    const id = r.data.bookingId;
    expect(mails("booking_confirmed_patient", id).map((x) => x.to)).toEqual([accountEmail]);

    const from = (await db.booking.findUniqueOrThrow({ where: { id }, select: { scheduledFor: true } })).scheduledFor;
    const ref: PortalPatientRef = {
      userId: uid,
      tenantId: K.tenantId,
      patientId: pid,
      tenant: { id: K.tenantId, slug: K.slug, name: "TMP", vertical: "GENERAL", publicEmail: null },
      modules: new Set(),
      surfacesOpen: true,
      patient: { firstName: "Martín", lastName: "Prueba", assignedPractitionerId: null },
    };
    const who: PortalRescheduleWho = { kind: "ref", ref };
    // Un horario de otro día (cupo 200): el portal usa la misma grilla pública que la gestión del invitado.
    const target = (await listPublicSlots({ tenantSlug: K.slug, practitionerId: K.practitionerId, serviceId: svc, date: DAYS[3] })).find(
      (s) => s.available
    )!.iso;
    const rr = await reschedulePortalBooking(who, { bookingId: id, expectedScheduledFor: from.toISOString(), toScheduledFor: target });
    expect(rr.ok, JSON.stringify(rr)).toBe(true);
    expect(mails("booking_rescheduled_patient", id).map((x) => x.to)).toEqual([accountEmail]);
  });

  it("[HF-MAIL4] DNI de una ficha existente SIN email: la ficha no se toca y los mails salen al email tipeado (guestEmail)", async () => {
    const dni = `4${rnd(7)}`;
    // Ficha cargada por el consultorio (o importada) con DNI y sin email: el caso típico de un paciente que ya atendía.
    const pid = await addPatient(db, K, { documentId: dni, email: undefined, firstName: "Fichado" });
    await db.patient.update({ where: { id: pid }, data: { email: null } });
    const typed = `olimpo-${uniqueSuffix()}@test.local`;
    const r = await submitPublicBooking(input({ documentId: dni, email: typed, firstName: "Olimpo" }));
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) return;
    const id = r.data.bookingId;
    const b = await db.booking.findUniqueOrThrow({
      where: { id },
      select: { patientId: true, guestEmail: true, notes: true, scheduledFor: true, patient: { select: { email: true } } },
    });
    expect(b.patientId).toBe(pid);
    // H4: nunca se parchea una ficha existente; el email tipeado queda solo en el snapshot del turno, con la nota.
    expect(b.patient?.email).toBeNull();
    expect(b.guestEmail).toBe(typed);
    expect(b.notes ?? "").toContain(PUBLIC_CONTACT_MISMATCH_NOTE);
    // HF-TRN: el mail sale al tipeado, saluda con el nombre TIPEADO (no el de la ficha) y sin link de reclamo de cuenta.
    expect(r.data.confirmationEmailSent).toBe(true);
    const conf = mails("booking_confirmed_patient", id);
    expect(conf.map((x) => x.to)).toEqual([typed]);
    expect(conf[0].html).toContain("Olimpo");
    expect(conf[0].html).not.toContain("Fichado");
    expect(conf[0].html).toContain("/gestionar?t=");
    expect(conf[0].html).not.toContain("/portal/reclamar");
    // La gestión funciona y la reprogramación también avisa al tipeado; la ficha sigue sin email.
    await enterManageLink(id, r.data.manageLinkPath!);
    await guestReschedule(id, b.scheduledFor.toISOString());
    expect(mails("booking_rescheduled_patient", id).map((x) => x.to)).toEqual([typed]);
    // …y la cancelación desde la misma gestión (cookie re-emitida por la reprogramación, R3).
    const moved = (await db.booking.findUniqueOrThrow({ where: { id }, select: { scheduledFor: true } })).scheduledFor;
    const cx = await cancelPortalBookingAction({
      scope: { kind: "guest" },
      bookingId: id,
      expectedScheduledFor: moved.toISOString(),
      expected: { mode: "cancel", refundCents: 0 },
      sheetUuid: randomUUID(),
    });
    expect(cx.ok, JSON.stringify(cx)).toBe(true);
    const cancelled = mails("booking_cancelled_patient", id);
    expect(cancelled.map((x) => x.to)).toEqual([typed]);
    // (El mail de cancelado no saluda por nombre; lo que importa es que el de la ficha no aparezca.)
    expect(cancelled[0].html).not.toContain("Fichado");
    expect((await db.patient.findUniqueOrThrow({ where: { id: pid }, select: { email: true } })).email).toBeNull();
    const kinds = (await logs(id)).map((x) => x.kind).filter((k) => k.endsWith("_patient")).sort();
    expect(kinds).toEqual(["booking_cancelled_patient", "booking_confirmed_patient", "booking_rescheduled_patient"]);
  });

  it("[HF-MAIL5] DNI de una ficha existente CON otro email: los dos mails van a la ficha, nunca al tipeado", async () => {
    const dni = `5${rnd(7)}`;
    const fichaEmail = `ficha-${uniqueSuffix()}@test.local`;
    await addPatient(db, K, { documentId: dni, email: fichaEmail });
    const r = await submitPublicBooking(input({ documentId: dni, email: `tipeado-${uniqueSuffix()}@test.local` }));
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) return;
    const id = r.data.bookingId;
    expect(mails("booking_confirmed_patient", id).map((x) => x.to)).toEqual([fichaEmail]);
    const from = (await db.booking.findUniqueOrThrow({ where: { id }, select: { scheduledFor: true } })).scheduledFor;
    await enterManageLink(id, r.data.manageLinkPath!);
    await guestReschedule(id, from.toISOString());
    expect(mails("booking_rescheduled_patient", id).map((x) => x.to)).toEqual([fichaEmail]);
  });
});
