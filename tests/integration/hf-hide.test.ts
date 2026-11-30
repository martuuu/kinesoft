/**
 * [HF-HIDE1..8] · Hotfix del 29-nov (pedido de Martin): la X «No mostrar» de un turno CANCELADO en la agenda.
 *
 * Un turno cancelado sigue en la agenda como «Cancelado»; la X lo esconde de la agenda (todas las vistas leen
 * `listAgendaBookings`). No es borrar ni archivar: la ficha del paciente lo sigue mostrando y, si se reactiva desde ahí,
 * vuelve solo. Escritura: `hideCancelledBookingFromAgenda` (`lib/agenda-hide-actions.ts`, M42e
 * `Booking.agendaHiddenAt/ByUserId`). Regla de lectura: `agendaNotHiddenWhere` (`lib/agenda-hidden.ts`).
 *
 *   [HF-HIDE1] la Secretaría esconde un cancelado de otro profesional: estampa cuándo y quién (hora de la base, ≥ el
 *              `cancelledAt`), audita `booking.agenda_hidden`, el predicado de la agenda lo saca y la ficha del paciente
 *              lo sigue listando (nada se borra ni se archiva).
 *   [HF-HIDE2] un turno no cancelado → «Solo se puede ocultar…», sin tocar la fila ni auditar.
 *   [HF-HIDE3] un turno de otro consultorio → «No encontramos ese turno.» (sin revelar nada) y la fila intacta.
 *   [HF-HIDE4] reactivarlo con la action real (`setBookingStatus` → CONFIRMED) lo vuelve a mostrar sin limpiar las
 *              columnas; cancelarlo OTRA VEZ también lo muestra (cancelación nueva = decisión nueva); se puede volver a
 *              esconder.
 *   [HF-HIDE5] Facturación y un profesional sin relación con el paciente (`basic`) → rechazo, nada escrito.
 *   [HF-HIDE6] idempotente (la segunda vez ok, mismo rastro, un solo audit) y CAS: una versión vieja → «cambió en otra
 *              sesión» sin escribir.
 *   [HF-HIDE7] un cancelado de antes de M33 (`cancelledAt` NULL, sin rastro de cierre) también se esconde.
 *   [HF-HIDE8] (handoff H-HIDE-1, `lib/bookings.ts` es serial) `listAgendaBookings` no lista el escondido y lo vuelve a
 *              listar al reactivarlo. `it.fails` hasta que el integrador aplique el handoff y lo dé vuelta.
 *
 * Corre con los dos roles (`kinesoft_app` con RLS y owner BYPASSRLS). Se mockea solo la sesión (integration-setup).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { hideCancelledBookingFromAgenda } from "@/lib/agenda-hide-actions";
import { agendaNotHiddenWhere, isHiddenFromAgenda } from "@/lib/agenda-hidden";
import { listAgendaBookings, setBookingStatus } from "@/lib/bookings";
import { getPatientBookingsAll } from "@/lib/patients";
import { BASIC_ACCESS_ERROR, STALE_ERROR } from "@/lib/bookings-constants";
import { asUser } from "@/tests/helpers/actor";
import {
  addPatient,
  addPractitioner,
  addStaff,
  createEphemeralTenant,
  ownerClient,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOT_CANCELLED = "Solo se puede ocultar de la agenda un turno cancelado.";
const NOT_FOUND = "No encontramos ese turno.";

describe.skipIf(!RUN)("[HF-HIDE] la X «No mostrar» de un turno cancelado en la agenda", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let O: EphemeralTenant;
  let sec: { userId: string };
  let billing: { userId: string };
  let kine: { userId: string; practitionerId: string };
  let slot = 0;

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
    O = await createEphemeralTenant(db);
    sec = await addStaff(db, T, "ASSISTANT");
    billing = await addStaff(db, T, "BILLING");
    kine = await addPractitioner(db, T, "PRACTITIONER");
  }, 60_000);

  afterAll(async () => {
    await T?.cleanup();
    await O?.cleanup();
    await db?.$disconnect();
  });

  /** Un turno CONFIRMED a futuro (sin plata ni plan), en un horario propio para no chocar. */
  async function seedBooking(t: EphemeralTenant, o: { patientId: string; status?: "CONFIRMED" | "CANCELLED" }) {
    slot += 1;
    return db.booking.create({
      data: {
        tenantId: t.tenantId,
        patientId: o.patientId,
        practitionerId: t.practitionerId,
        serviceId: t.serviceId,
        scheduledFor: new Date(Date.now() + 5 * DAY + slot * 2 * HOUR),
        durationMin: 45,
        status: o.status ?? "CONFIRMED",
        idempotencyKey: randomUUID(),
      },
    });
  }
  /** Cancelado por el camino real (el trigger de M33 estampa `cancelledAt`). */
  async function seedCancelled(t: EphemeralTenant = T) {
    const pat = await addPatient(db, t);
    const b = await seedBooking(t, { patientId: pat });
    asUser(t.userId);
    const r = await setBookingStatus(b.id, "CANCELLED", b.updatedAt.toISOString());
    expect(r.ok, JSON.stringify(r)).toBe(true);
    return { pat, row: await db.booking.findUniqueOrThrow({ where: { id: b.id } }) };
  }
  const rowOf = (id: string) =>
    db.booking.findUniqueOrThrow({
      where: { id },
      select: { status: true, updatedAt: true, cancelledAt: true, agendaHiddenAt: true, agendaHiddenByUserId: true, archivedAt: true },
    });
  /** El predicado de la agenda, tal cual, sobre la base (lo que `listAgendaBookings` suma a su `AND`). */
  async function agendaShows(id: string): Promise<boolean> {
    const n = await db.booking.count({ where: { id, AND: [agendaNotHiddenWhere(db.booking.fields.cancelledAt)] } });
    return n === 1;
  }
  const audits = (id: string) =>
    db.auditEvent.findMany({ where: { entityId: id, action: "booking.agenda_hidden" }, select: { actorId: true, tenantId: true } });

  it("[HF-HIDE1] la Secretaría esconde un cancelado: rastro, audit, fuera de la agenda y sigue en la ficha", async () => {
    const { pat, row } = await seedCancelled();
    expect(await agendaShows(row.id)).toBe(true);
    asUser(sec.userId);
    const r = await hideCancelledBookingFromAgenda({ bookingId: row.id, expectedUpdatedAt: row.updatedAt.toISOString() });
    expect(r).toMatchObject({ ok: true, data: { alreadyHidden: false } });
    const after = await rowOf(row.id);
    expect(after).toMatchObject({ status: "CANCELLED", agendaHiddenByUserId: sec.userId, archivedAt: null });
    expect(after.agendaHiddenAt).toBeInstanceOf(Date);
    expect(after.agendaHiddenAt!.getTime()).toBeGreaterThanOrEqual(after.cancelledAt!.getTime());
    // La versión nueva viaja de vuelta (el próximo click la manda) y es la de la base.
    expect(r.ok && r.data.updatedAt).toBe(after.updatedAt.toISOString());
    expect(after.updatedAt.getTime()).toBeGreaterThan(row.updatedAt.getTime());
    expect(isHiddenFromAgenda(after)).toBe(true);
    expect(await agendaShows(row.id)).toBe(false);
    expect(await audits(row.id)).toEqual([{ actorId: sec.userId, tenantId: T.tenantId }]);
    // La ficha del paciente (pestaña Turnos) lo sigue mostrando, cancelado.
    asUser(T.userId);
    const profile = await getPatientBookingsAll(pat);
    expect(profile.rows.map((b) => [b.id, b.status])).toContainEqual([row.id, "CANCELLED"]);
  });

  it("[HF-HIDE2] un turno no cancelado no se esconde (error claro) y la fila no cambia", async () => {
    const pat = await addPatient(db, T);
    const b = await seedBooking(T, { patientId: pat });
    asUser(sec.userId);
    const r = await hideCancelledBookingFromAgenda({ bookingId: b.id });
    expect(r).toEqual({ ok: false, error: NOT_CANCELLED });
    expect(await rowOf(b.id)).toMatchObject({ status: "CONFIRMED", agendaHiddenAt: null, agendaHiddenByUserId: null, updatedAt: b.updatedAt });
    expect(await audits(b.id)).toEqual([]);
  });

  it("[HF-HIDE3] un turno de otro consultorio: «No encontramos ese turno.» y la fila intacta", async () => {
    const { row } = await seedCancelled(O);
    asUser(sec.userId);
    const r = await hideCancelledBookingFromAgenda({ bookingId: row.id, expectedUpdatedAt: row.updatedAt.toISOString() });
    expect(r).toEqual({ ok: false, error: NOT_FOUND });
    expect(await rowOf(row.id)).toMatchObject({ agendaHiddenAt: null, agendaHiddenByUserId: null, updatedAt: row.updatedAt });
    expect(await audits(row.id)).toEqual([]);
  });

  it("[HF-HIDE4] reactivarlo lo vuelve a mostrar; cancelarlo otra vez también; se puede volver a esconder", async () => {
    const { row } = await seedCancelled();
    asUser(sec.userId);
    const hid = await hideCancelledBookingFromAgenda({ bookingId: row.id, expectedUpdatedAt: row.updatedAt.toISOString() });
    expect(hid.ok).toBe(true);
    expect(await agendaShows(row.id)).toBe(false);
    // Reactivar con la action real (la que usa la ficha del paciente y el drawer).
    const v1 = await rowOf(row.id);
    const re = await setBookingStatus(row.id, "CONFIRMED", v1.updatedAt.toISOString());
    expect(re.ok, JSON.stringify(re)).toBe(true);
    const live = await rowOf(row.id);
    // Las columnas quedan (no se toca el núcleo de turnos): el estado alcanza para que vuelva.
    expect(live).toMatchObject({ status: "CONFIRMED", cancelledAt: null, agendaHiddenByUserId: sec.userId });
    expect(await agendaShows(row.id)).toBe(true);
    // Cancelado OTRA VEZ: `cancelledAt` nuevo, posterior al escondido → se ve (no desaparece solo).
    const again = await setBookingStatus(row.id, "CANCELLED", live.updatedAt.toISOString());
    expect(again.ok, JSON.stringify(again)).toBe(true);
    const recancelled = await rowOf(row.id);
    expect(recancelled.cancelledAt!.getTime()).toBeGreaterThan(recancelled.agendaHiddenAt!.getTime());
    expect(isHiddenFromAgenda(recancelled)).toBe(false);
    expect(await agendaShows(row.id)).toBe(true);
    // Y se vuelve a esconder con la X (re-estampa: el escondido viejo no vale para esta cancelación).
    const hid2 = await hideCancelledBookingFromAgenda({ bookingId: row.id, expectedUpdatedAt: recancelled.updatedAt.toISOString() });
    expect(hid2).toMatchObject({ ok: true, data: { alreadyHidden: false } });
    expect(await agendaShows(row.id)).toBe(false);
    expect((await audits(row.id)).length).toBe(2);
  });

  it("[HF-HIDE5] Facturación y un profesional sin relación con el paciente: rechazo, nada escrito", async () => {
    const { row } = await seedCancelled();
    for (const who of [billing.userId, kine.userId]) {
      asUser(who);
      const r = await hideCancelledBookingFromAgenda({ bookingId: row.id, expectedUpdatedAt: row.updatedAt.toISOString() });
      expect(r, who).toEqual({ ok: false, error: BASIC_ACCESS_ERROR });
    }
    expect(await rowOf(row.id)).toMatchObject({ agendaHiddenAt: null, agendaHiddenByUserId: null, updatedAt: row.updatedAt });
    expect(await audits(row.id)).toEqual([]);
    // El profesional del turno (el Titular, con `full`) sí.
    asUser(T.userId);
    expect((await hideCancelledBookingFromAgenda({ bookingId: row.id })).ok).toBe(true);
  });

  it("[HF-HIDE6] idempotente (mismo rastro, un solo audit) y CAS con la versión vieja", async () => {
    const { row } = await seedCancelled();
    asUser(sec.userId);
    // Versión vieja ANTES de esconder → «cambió en otra sesión», sin escribir.
    const stale = await hideCancelledBookingFromAgenda({
      bookingId: row.id,
      expectedUpdatedAt: new Date(row.updatedAt.getTime() - 1000).toISOString(),
    });
    expect(stale).toEqual({ ok: false, error: STALE_ERROR });
    expect(await rowOf(row.id)).toMatchObject({ agendaHiddenAt: null, updatedAt: row.updatedAt });
    const first = await hideCancelledBookingFromAgenda({ bookingId: row.id, expectedUpdatedAt: row.updatedAt.toISOString() });
    expect(first.ok).toBe(true);
    const stamped = await rowOf(row.id);
    // La segunda (con la versión de antes de esconder: otra pestaña, un doble toque) ya tiene lo que pidió.
    asUser(T.userId);
    const second = await hideCancelledBookingFromAgenda({ bookingId: row.id, expectedUpdatedAt: row.updatedAt.toISOString() });
    expect(second).toEqual({ ok: true, data: { updatedAt: stamped.updatedAt.toISOString(), alreadyHidden: true } });
    expect(await rowOf(row.id)).toEqual(stamped);
    expect(await audits(row.id)).toEqual([{ actorId: sec.userId, tenantId: T.tenantId }]);
    // Datos inválidos: sin id.
    expect(await hideCancelledBookingFromAgenda({ bookingId: "" })).toEqual({ ok: false, error: "Datos inválidos" });
  });

  it("[HF-HIDE7] un cancelado sin rastro de cierre (anterior a M33, `cancelledAt` NULL) también se esconde", async () => {
    const pat = await addPatient(db, T);
    const b = await seedBooking(T, { patientId: pat, status: "CANCELLED" });
    expect(b.cancelledAt).toBeNull();
    asUser(sec.userId);
    expect((await hideCancelledBookingFromAgenda({ bookingId: b.id, expectedUpdatedAt: b.updatedAt.toISOString() })).ok).toBe(true);
    expect(await agendaShows(b.id)).toBe(false);
  });

  // Handoff H-HIDE-1 (`lib/bookings.ts` es serial: esta sesión no lo toca). El integrador suma
  // `agendaNotHiddenWhere(tx.booking.fields.cancelledAt)` al `AND` de `listAgendaBookings` y da vuelta este `it.fails`.
  it("[HF-HIDE8] listAgendaBookings no lista el escondido y lo vuelve a listar al reactivarlo", async () => {
    const { row } = await seedCancelled();
    const range = { from: new Date(row.scheduledFor.getTime() - HOUR), to: new Date(row.scheduledFor.getTime() + HOUR) };
    asUser(sec.userId);
    expect((await listAgendaBookings(range)).map((b) => b.id)).toContain(row.id);
    expect((await hideCancelledBookingFromAgenda({ bookingId: row.id, expectedUpdatedAt: row.updatedAt.toISOString() })).ok).toBe(true);
    expect((await listAgendaBookings(range)).map((b) => b.id)).not.toContain(row.id);
    const v = await rowOf(row.id);
    expect((await setBookingStatus(row.id, "CONFIRMED", v.updatedAt.toISOString())).ok).toBe(true);
    expect((await listAgendaBookings(range)).map((b) => b.id)).toContain(row.id);
  });
});
