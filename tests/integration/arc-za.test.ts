/**
 * [ARC-ZA1..4] · BC4 cierre Z, revisor ZA (datos y seguridad): tests de ataque sobre lo que dejó W0-W4. NACEN `it.fails`
 * (cada uno documenta un defecto CONFIRMADO en `wip-20/bc4-hallazgos.md` «## ZA»); ZF1 los dio vuelta a `it` (14-nov).
 *
 *   [ARC-ZA1] (ZA-1) quitar un ejercicio de sesión SIN registro mientras otro lo marca Hecho: la lectura de `hasRecord`
 *             (`sessionExerciseForWrite`) no toma lock y el `delete({ where: { id } })` no lleva la precondición, así que
 *             el DELETE espera el lock del UPDATE y borra igual la fila que ya tiene registro (se pierde HC, §A-1/D-ARC-3).
 *   [ARC-ZA2] (ZA-2) confirmar el pago de la OS (4B, `confirmInsurerPaidAmount`) sobre un turno ARCHIVADO escribe plata en un
 *             turno que no se ve en ningún lado (C-ARC4 (d): toda escritura sobre un archivado se rechaza; `toggleBilling`
 *             sí lo rechaza).
 *   [ARC-ZA3] (ZA-3) `resolveInsurerName` (alta/edición de paciente con OS por texto, pedido del portal) vincula la
 *             cobertura a una obra social ARCHIVADA (no filtra `archivedAt`).
 *   [ARC-ZA4] (ZA-4) «Usar plantilla» (`getTemplatePrefill`) pre-carga un servicio ARCHIVADO (el alta del plan después lo
 *             rechaza con `serviceArchived`: el editor arranca con un valor que no se puede guardar).
 *
 * Actions y lectores reales contra Postgres (3 roles). Solo se mockean la sesión y `next/cache` (integration-setup).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { getActor } from "@/lib/session";
import { removeSessionExercise } from "@/lib/sessions";
import { confirmInsurerPaidAmount } from "@/lib/booking-insurer-paid";
import { resolveInsurerName } from "@/lib/insurers-internal";
import { getTemplatePrefill } from "@/lib/plan-templates";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import {
  addPatient,
  addService,
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const DAY = 86_400_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!RUN)("[ARC-ZA] ataques de datos y seguridad sobre Archivados (BC4 Z)", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let exA: string;

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    // CLINICA: módulos `ejercicios` y `plantillas`.
    T = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    exA = (await db.exercise.create({ data: { slug: `arcza-${uniqueSuffix()}`, name: "Puente ZA", tenantId: T.tenantId } })).id;
  });

  afterAll(async () => {
    if (!db) return;
    await T?.cleanup();
    await db.$disconnect();
  });

  afterEach(() => asAnonymous());

  it("[ARC-ZA1] quitar un ejercicio mientras otro lo marca Hecho no borra la fila con registro (TOCTOU)", async () => {
    const patientId = await addPatient(db, T);
    const program = await db.treatmentProgram.create({
      data: {
        tenantId: T.tenantId,
        patientId,
        title: `Plan ZA ${uniqueSuffix()}`,
        totalSessions: 1,
        frequency: 2,
        startDate: new Date(Date.now() + 5 * DAY),
        practitionerId: T.practitionerId,
        status: "ACTIVE",
      },
    });
    const session = await db.session.create({
      data: { programId: program.id, practitionerId: T.practitionerId, index: 1, scheduledFor: new Date(Date.now() + 5 * DAY) },
    });
    const sx = await db.sessionExercise.create({
      data: { sessionId: session.id, exerciseId: exA, order: 1, sets: 3, reps: 10, status: "PENDING" },
    });
    asUser(T.userId);
    let removal: Promise<unknown> | null = null;
    // Otra pestaña marca el ejercicio Hecho y todavía no confirmó: tiene el lock de la fila.
    await db.$transaction(
      async (tx) => {
        await tx.sessionExercise.update({ where: { id: sx.id }, data: { status: "DONE" } });
        removal = removeSessionExercise(sx.id);
        // Espera a que el DELETE de la action quede bloqueado por este lock (lee PENDING: el UPDATE no se ve todavía).
        for (let i = 0; i < 50; i++) {
          const [w] = await db.$queryRaw<{ n: number }[]>`
            SELECT count(*)::int AS n FROM pg_stat_activity
             WHERE wait_event_type = 'Lock' AND query ILIKE '%DELETE%SessionExercise%'`;
          if (w && w.n > 0) break;
          await sleep(100);
        }
      },
      { timeout: 15_000 }
    );
    const r = await removal;
    // Lo correcto: el ejercicio ya tiene registro → rechazo con copy y la fila queda.
    expect(r).toMatchObject({ ok: false });
    expect(await db.sessionExercise.findUnique({ where: { id: sx.id } })).not.toBeNull();
  });

  it("[ARC-ZA2] confirmar el pago de la OS sobre un turno archivado se rechaza (C-ARC4 (d))", async () => {
    const patientId = await addPatient(db, T);
    const b = await db.booking.create({
      data: {
        tenantId: T.tenantId,
        patientId,
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        scheduledFor: new Date(Date.now() - 3 * DAY),
        durationMin: 60,
        status: "CANCELLED",
        idempotencyKey: randomUUID(),
        archivedAt: new Date(),
        archivedByUserId: T.userId,
      },
      select: { id: true, updatedAt: true },
    });
    asUser(T.userId);
    const actor = await getActor();
    const r = await confirmInsurerPaidAmount(actor, {
      id: b.id,
      input: { paidCents: 150_000, collectDifferenceCents: null },
      expectedUpdatedAt: b.updatedAt,
      idempotencyKey: randomUUID(),
    });
    expect(r.ok).toBe(false);
    const row = await db.booking.findUniqueOrThrow({ where: { id: b.id }, select: { insurerPaidAt: true, insurerPaidCents: true } });
    expect(row.insurerPaidAt).toBeNull();
    expect(row.insurerPaidCents).toBeNull();
  });

  it("[ARC-ZA3] resolveInsurerName no vincula una obra social archivada", async () => {
    const name = `OS ZA ${uniqueSuffix()}`;
    const archived = await db.insurer.create({
      data: { tenantId: T.tenantId, name, active: false, archivedAt: new Date(), archivedByUserId: T.userId },
      select: { id: true },
    });
    const r = await resolveInsurerName(T.tenantId, name.toUpperCase());
    expect(r.insurerId).not.toBe(archived.id);
    expect(r.insurerId).toBeNull();
  });

  it("[ARC-ZA4] «Usar plantilla» no pre-carga un servicio archivado", async () => {
    const svc = await addService(db, T, { name: `Servicio ZA ${uniqueSuffix()}` });
    await db.service.update({ where: { id: svc }, data: { archivedAt: new Date(), archivedByUserId: T.userId } });
    const t = await db.planTemplate.create({
      data: { tenantId: T.tenantId, authorId: T.practitionerId, name: `Plantilla ZA ${uniqueSuffix()}`, exerciseIds: [], serviceId: svc },
      select: { id: true },
    });
    asUser(T.userId);
    const r = await getTemplatePrefill(t.id);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.prefill.serviceId).toBeUndefined();
  });
});
