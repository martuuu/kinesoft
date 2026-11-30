/**
 * [HF-ARC1..7] · Hotfix del 29-nov (reporte de Martin en prod: «No encuentro, como admin/Secretaría, cómo eliminar un
 * turno o eliminar un paciente»). Quién archiva un turno y un paciente, con las actions reales.
 *
 * Causa (relevada en el código, 29-nov):
 *  - Turno: el server YA deja a la Secretaría (`archiveScopeFor("booking")` = `agenda.operateAll`, C-ARC2 / ARC-BK-H3,
 *    confirmado el 15-nov como decisión 12) y el drawer ya le muestra el botón; se llamaba «Archivar turno» (BC4 lo
 *    renombró desde «Eliminar») y quedaba abajo de todo. Estos tests son CONTROL: custodian que siga así.
 *  - Paciente: el server la frenaba. `setPatientArchived` / `bulkArchivePatients` exigían `full` (A2b-S-vis, 30-sep:
 *    «OWNER/ADMIN siempre tienen `full`, así que la parte administrativa queda cubierta»). Desde PD-13 la Secretaría es
 *    `admin` y desde PL-1b también el Titular que no atiende, así que la premisa dejó de ser cierta y ninguno de los dos
 *    podía archivar. No hay decisión documentada que lo prohíba a propósito. Gate nuevo (`canArchivePatient`,
 *    lib/capabilities.ts): `full`, o `admin` con `patients.editAdmin` (Titular sin agenda, Administrador/a,
 *    Secretaría). Facturación (`admin` sin `editAdmin`) sigue sin archivar; el profesional, como hoy (`full`).
 *
 * Nada se borra en duro (ADR-050): cada caso afirma que la fila sigue y se restaura. El rastro del paciente archivado es
 * `archivedByUserId` (PL-A sacó el audit `patient.archive`; la fila lleva quién); el del turno, el audit `booking.archive`.
 *
 *   [HF-ARC1] la Secretaría archiva un turno de otro profesional → CANCELLED + ARCHIVE, audit, restaurable (control).
 *   [HF-ARC2] la Secretaría archiva y reactiva un paciente (single) → rastro con su userId; restaurar limpia los dos.
 *   [HF-ARC3] la Secretaría archiva en lote.
 *   [HF-ARC4] Facturación no archiva turno ni paciente (single, lote ni reactivar) y no toca nada.
 *   [HF-ARC5] el Titular sin agenda archiva un paciente; el co-titular también (ya podía: `full`).
 *   [HF-ARC6] el profesional, como hoy: su paciente sí; uno sin relación (`basic`) no.
 *   [HF-ARC7] archivar un paciente con un plan vivo (Secretaría) pausa el plan (L9 default), no borra nada.
 *
 * Corre con los dos roles (`kinesoft_app` con RLS y owner BYPASSRLS). Se mockea solo la sesión (integration-setup).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { archiveBooking } from "@/lib/bookings";
import { bulkArchivePatients, setPatientArchived } from "@/lib/patients";
import { restoreArchived } from "@/lib/archive";
import { addPlanBooking, createPlan } from "@/tests/helpers/plan-factory";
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

describe.skipIf(!RUN)("[HF-ARC] archivar turno y paciente por rol", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  /** Segundo consultorio: su Titular NO atiende (`clinical = false`), para no cambiarle el rol al de T. */
  let N: EphemeralTenant;
  let sec: { userId: string };
  let billing: { userId: string };
  let kine: { userId: string; practitionerId: string };
  let coOwner: { userId: string; practitionerId: string };
  let slot = 0;

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
    N = await createEphemeralTenant(db);
    await db.membership.update({
      where: { userId_tenantId: { userId: N.userId, tenantId: N.tenantId } },
      data: { clinical: false },
    });
    sec = await addStaff(db, T, "ASSISTANT");
    billing = await addStaff(db, T, "BILLING");
    kine = await addPractitioner(db, T, "PRACTITIONER");
    coOwner = await addPractitioner(db, T, "PRACTITIONER");
    await db.membership.update({
      where: { userId_tenantId: { userId: coOwner.userId, tenantId: T.tenantId } },
      data: { grantCoOwner: true },
    });
  });

  afterAll(async () => {
    await T?.cleanup();
    await N?.cleanup();
    await db?.$disconnect();
  });

  async function seedBooking(o: { patientId: string; practitionerId?: string }) {
    slot += 1;
    return db.booking.create({
      data: {
        tenantId: T.tenantId,
        patientId: o.patientId,
        practitionerId: o.practitionerId ?? T.practitionerId,
        serviceId: T.serviceId,
        scheduledFor: new Date(Date.now() + 3 * DAY + slot * 2 * HOUR),
        durationMin: 45,
        status: "CONFIRMED",
        idempotencyKey: randomUUID(),
      },
    });
  }
  const patientRow = (id: string) =>
    db.patient.findUniqueOrThrow({ where: { id }, select: { archivedAt: true, archivedByUserId: true } });

  it("[HF-ARC1] la Secretaría archiva un turno de otro profesional: cancelado, auditado y restaurable", async () => {
    const pat = await addPatient(db, T);
    const b = await seedBooking({ patientId: pat });
    asUser(sec.userId);
    const r = await archiveBooking(b.id, b.updatedAt.toISOString());
    expect(r).toMatchObject({ ok: true, data: { kind: "booking", id: b.id } });
    const after = await db.booking.findUniqueOrThrow({ where: { id: b.id } });
    expect(after).toMatchObject({ status: "CANCELLED", cancelSource: "ARCHIVE", archivedByUserId: sec.userId });
    expect(after.archivedAt).toBeInstanceOf(Date);
    const audit = await db.auditEvent.findMany({
      where: { tenantId: T.tenantId, entityId: b.id, action: "booking.archive" },
      select: { actorId: true },
    });
    expect(audit).toEqual([{ actorId: sec.userId }]);
    // Restaurable desde Configuración › Archivados por la misma Secretaría; vuelve cancelado (C-ARC4).
    const back = await restoreArchived({ kind: "booking", id: b.id, expectedArchivedAt: after.archivedAt!.toISOString() });
    expect(back.ok).toBe(true);
    expect(await db.booking.findUniqueOrThrow({ where: { id: b.id } })).toMatchObject({
      archivedAt: null,
      archivedByUserId: null,
      status: "CANCELLED",
    });
  });

  it("[HF-ARC2] la Secretaría archiva un paciente y lo reactiva", async () => {
    const pat = await addPatient(db, T);
    asUser(sec.userId);
    const r = await setPatientArchived({ id: pat, archived: true });
    expect(r).toMatchObject({ ok: true });
    const after = await patientRow(pat);
    expect(after.archivedAt).toBeInstanceOf(Date);
    expect(after.archivedByUserId).toBe(sec.userId);
    // Nada se borra: la ficha sigue y se reactiva (restaurar limpia los dos campos en el mismo UPDATE).
    expect((await setPatientArchived({ id: pat, archived: false })).ok).toBe(true);
    expect(await patientRow(pat)).toEqual({ archivedAt: null, archivedByUserId: null });
  });

  it("[HF-ARC3] la Secretaría archiva en lote", async () => {
    const a = await addPatient(db, T);
    const b = await addPatient(db, T, { assignedPractitionerId: kine.practitionerId });
    asUser(sec.userId);
    const r = await bulkArchivePatients({ ids: [a, b], archived: true });
    expect(r).toMatchObject({ ok: true, data: { updated: 2 } });
    expect(await db.patient.count({ where: { id: { in: [a, b] }, archivedAt: { not: null }, archivedByUserId: sec.userId } })).toBe(2);
    expect((await bulkArchivePatients({ ids: [a, b], archived: false })).ok).toBe(true);
    expect(await db.patient.count({ where: { id: { in: [a, b] }, archivedAt: null } })).toBe(2);
  });

  it("[HF-ARC4] Facturación no archiva turnos ni pacientes y no toca nada", async () => {
    const pat = await addPatient(db, T);
    const b = await seedBooking({ patientId: pat });
    asUser(billing.userId);
    const rb = await archiveBooking(b.id, b.updatedAt.toISOString());
    expect(rb.ok).toBe(false);
    expect(await db.booking.findUniqueOrThrow({ where: { id: b.id } })).toMatchObject({ status: "CONFIRMED", archivedAt: null });

    const rp = await setPatientArchived({ id: pat, archived: true });
    expect(rp).toEqual({ ok: false, error: "Tu rol no archiva pacientes." });
    const rl = await bulkArchivePatients({ ids: [pat], archived: true });
    expect(rl.ok).toBe(false);
    expect((await patientRow(pat)).archivedAt).toBeNull();

    // Tampoco reactiva uno archivado por otro.
    await db.patient.update({ where: { id: pat }, data: { archivedAt: new Date(), archivedByUserId: T.userId } });
    expect((await setPatientArchived({ id: pat, archived: false })).ok).toBe(false);
    expect((await patientRow(pat)).archivedByUserId).toBe(T.userId);
  });

  it("[HF-ARC5] el Titular sin agenda archiva un paciente; el co-titular también", async () => {
    const patN = await addPatient(db, N);
    asUser(N.userId);
    expect(await setPatientArchived({ id: patN, archived: true })).toMatchObject({ ok: true });
    expect(
      await db.patient.findUniqueOrThrow({ where: { id: patN }, select: { archivedByUserId: true } })
    ).toEqual({ archivedByUserId: N.userId });

    const pat = await addPatient(db, T, { assignedPractitionerId: kine.practitionerId });
    asUser(coOwner.userId);
    expect(await setPatientArchived({ id: pat, archived: true })).toMatchObject({ ok: true });
    expect((await patientRow(pat)).archivedByUserId).toBe(coOwner.userId);
  });

  it("[HF-ARC6] el profesional, como hoy: su paciente sí, uno sin relación no", async () => {
    const mine = await addPatient(db, T, { assignedPractitionerId: kine.practitionerId });
    const other = await addPatient(db, T);
    asUser(kine.userId);
    expect(await setPatientArchived({ id: mine, archived: true })).toMatchObject({ ok: true });
    expect((await patientRow(mine)).archivedByUserId).toBe(kine.userId);
    expect(await setPatientArchived({ id: other, archived: true })).toEqual({
      ok: false,
      error: "No tenés acceso completo a este paciente.",
    });
    expect((await patientRow(other)).archivedAt).toBeNull();
    // Y un turno de otro profesional tampoco (C-ARC2: sin operateAll, solo los propios).
    const b = await seedBooking({ patientId: other });
    expect((await archiveBooking(b.id, b.updatedAt.toISOString())).ok).toBe(false);
    expect((await db.booking.findUniqueOrThrow({ where: { id: b.id } })).archivedAt).toBeNull();
  });

  it("[HF-ARC7] la Secretaría archiva un paciente con un plan vivo: el plan queda en pausa (L9), nada se borra", async () => {
    // Molde de `linkedPlan` (plans-lifecycle.test.ts): sesión con fecha futura y su turno de plan.
    const plan = await createPlan(db, T, { sessions: 2 });
    const at = new Date(Date.now() + 5 * DAY);
    await db.session.update({ where: { id: plan.sessionIds[0]! }, data: { scheduledFor: at } });
    const bookingId = await addPlanBooking(db, T, {
      programId: plan.programId,
      sessionId: plan.sessionIds[0]!,
      patientId: plan.patientId,
      scheduledFor: at,
    });
    asUser(sec.userId);
    expect(await setPatientArchived({ id: plan.patientId, archived: true })).toMatchObject({ ok: true });
    expect(await db.treatmentProgram.findUniqueOrThrow({ where: { id: plan.programId }, select: { status: true } })).toEqual({
      status: "PAUSED",
    });
    // Pausar no toca los turnos (default `pause`) y la ficha queda archivada con su rastro.
    expect(await db.booking.findUniqueOrThrow({ where: { id: bookingId }, select: { status: true } })).toEqual({ status: "CONFIRMED" });
    expect((await patientRow(plan.patientId)).archivedByUserId).toBe(sec.userId);
  });
});
