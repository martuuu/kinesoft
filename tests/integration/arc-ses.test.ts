/**
 * [ARC-SES1..6] · BC4 «Archivados», ejercicios de sesión y ejercicios compartidos (§A-1, §A-2, D-ARC-3, D-ARC-19, C-ARC6).
 * Suite escrita en W1 por ARC-T para que la implemente ARC-SES en W2 (`lib/sessions.ts`, `lib/patient-exercise-shares.ts`,
 * `lib/patient-exercise-shares-internal.ts`, `lib/exercises-admin.ts`).
 *
 * NACEN `it.fails` (salvo [ARC-SES3], el control de la edición sin registro, que nace `it`): hoy quitar o sustituir un
 * `SessionExercise` con registro lo BORRA (con nota pasa por el gate clínico, sin nota ni eso), «Volver a compartir» no
 * existe y `hardDeleteGlobalExercise` sigue exportado. El integrador de W2 los da vuelta; nunca se borran. La razón de la
 * falla es «PENDIENTE: <símbolo>» o el expect del contrato, nunca un fixture (los fixtures corren con el owner).
 *
 * Firmas que la suite fija (handoff «ARC-T (W1) → ARC-SES» en wip-20/bc4-handoffs.md):
 *   - `removeSessionExercise(id)` y `substituteSessionExercise({ sessionExerciseId, newExerciseId })` (las de hoy) rechazan
 *     una fila con registro (notas no vacías o `status ≠ PENDING`) con el copy literal de §A-1, sin tocar nada;
 *   - `reshareExercise({ id })` en `lib/patient-exercise-shares.ts` (id = el compartido REVOCADO): INSERT de una copia viva
 *     con la misma prescripción (sin link público), la revocada queda igual (el guard de M27 la congela). Mismo gate que
 *     `shareExercise` (full + módulo `ejercicios`) y el mismo rechazo si el ejercicio ya no se puede compartir;
 *   - `lib/exercises-admin.ts` sin el export `hardDeleteGlobalExercise` (D-ARC-19; [ARC-G5] lo exige desde ZF1).
 *
 *   [ARC-SES1] quitar un ejercicio de sesión con nota, o con estado ≠ PENDING → rechazo con copy; la fila queda.
 *   [ARC-SES2] sustituir uno con nota, o con estado ≠ PENDING → rechazo con copy; ni fila nueva ni borrada.
 *   [ARC-SES3] sin registro (PENDING y sin nota), quitar y sustituir siguen siendo edición del plan (control, nace `it`).
 *   [ARC-SES4] «Volver a compartir» = fila nueva viva con la misma prescripción; la revocada queda intacta; el historial
 *              (`includeRevoked`) trae las dos.
 *   [ARC-SES5] el ejercicio archivado no se vuelve a compartir (`notShareable`), sin fila nueva.
 *   [ARC-SES6] Plataforma: sin `hardDeleteGlobalExercise`; un global en uso se archiva y sus compartidos quedan.
 *
 * Actions reales contra Postgres en los 3 roles (`test:integration`, `:owner`, `:service`). Se mockea solo la sesión.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import type { PrismaClient, SessionExerciseStatus } from "@prisma/client";
import { removeSessionExercise, substituteSessionExercise } from "@/lib/sessions";
import { listPatientExerciseShares, revokeExerciseShare, shareExercise } from "@/lib/patient-exercise-shares";
import { EXERCISE_SHARE_COPY, type StaffExerciseShareDTO } from "@/lib/exercise-share-types";
import type { ActionResult } from "@/lib/validation";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import { addPatient, createEphemeralTenant, ownerClient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const DAY = 86_400_000;
/** §A-1 (literal): quitar o sustituir un ejercicio con contenido clínico. */
const HAS_RECORD_COPY = "Este ejercicio tiene registro: marcalo como Salteado y agregá el nuevo";

// ── símbolos de W2 (todavía no existen: la falla es «PENDIENTE», la razón correcta) ────────────────────────────────
type Reshare = (raw: { id: string }) => Promise<ActionResult<StaffExerciseShareDTO>>;

async function load(spec: string): Promise<Record<string, unknown>> {
  try {
    return (await import(/* @vite-ignore */ spec)) as Record<string, unknown>;
  } catch (e) {
    throw new Error(`PENDIENTE: el módulo ${spec} no existe todavía (${String((e as Error).message).slice(0, 80)})`);
  }
}
async function need<F>(spec: string, name: string): Promise<F> {
  const f = (await load(spec))[name];
  if (typeof f !== "function") throw new Error(`PENDIENTE: ${spec} todavía no exporta ${name}`);
  return f as F;
}
const reshareExercise: Reshare = async (r) => (await need<Reshare>("@/lib/patient-exercise-shares", "reshareExercise"))(r);

describe.skipIf(!RUN)("[ARC-SES] ejercicios de sesión con registro y volver a compartir", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let exA: string;
  let exB: string;
  let superId: string;
  const globals: string[] = [];

  beforeAll(async () => {
    db = ownerClient();
    // CONSULTORIO: módulo `ejercicios` + catálogo global (como PP-XS).
    T = await createEphemeralTenant(db, { saasPlan: "CONSULTORIO" });
    exA = (await db.exercise.create({ data: { slug: `arcses-${uniqueSuffix()}`, name: "Puente de glúteo", tenantId: T.tenantId } })).id;
    exB = (await db.exercise.create({ data: { slug: `arcses-${uniqueSuffix()}`, name: "Plancha", tenantId: T.tenantId } })).id;
    superId = `test-user-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id: superId, email: `${superId}@test.local`, fullName: "Super SES", isPlatformAdmin: true } });
  });

  afterAll(async () => {
    if (!db) return;
    await T?.cleanup();
    if (globals.length) await db.exercise.deleteMany({ where: { id: { in: globals } } });
    await db.$transaction([
      db.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
      db.$executeRaw`DELETE FROM "PlatformAuditEvent" WHERE "actorId" = ${superId}`,
    ]);
    await db.userProfile.deleteMany({ where: { id: superId } });
    await db.$disconnect();
  });

  afterEach(() => asAnonymous());

  // ── fixtures (owner) ────────────────────────────────────────────────────────────────────────────────────────────

  /** Sesión de un plan activo (del OWNER, autor clínico) con un ejercicio en el orden 1. */
  async function sessionWith(o: { notes?: string | null; status?: SessionExerciseStatus } = {}) {
    const patientId = await addPatient(db, T);
    const program = await db.treatmentProgram.create({
      data: {
        tenantId: T.tenantId,
        patientId,
        title: `Plan ${uniqueSuffix()}`,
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
      data: { sessionId: session.id, exerciseId: exA, order: 1, sets: 3, reps: 10, notes: o.notes ?? null, status: o.status ?? "PENDING" },
    });
    return { patientId, sessionId: session.id, sx };
  }
  const rowsOf = (sessionId: string) => db.sessionExercise.findMany({ where: { sessionId }, orderBy: { order: "asc" } });

  /** Compartido REVOCADO con una prescripción completa (por las actions de hoy: no depende de W2). */
  async function revokedShare(exerciseId = exA) {
    const patientId = await addPatient(db, T);
    asUser(T.userId);
    const s = await shareExercise({
      patientId,
      exerciseId,
      prescription: { sets: 4, reps: 8, frequency: "3 veces por semana", instructions: "Despacio", weightGrams: 2000, restSeconds: 60 },
    });
    if (!s.ok) throw new Error(`fixture: shareExercise rechazó: ${s.error}`);
    const r = await revokeExerciseShare({ id: s.data.id });
    if (!r.ok) throw new Error(`fixture: revokeExerciseShare rechazó: ${r.error}`);
    return { patientId, revoked: await db.patientExerciseShare.findUniqueOrThrow({ where: { id: s.data.id } }) };
  }

  // ── [ARC-SES1] [ARC-SES2] con registro ──────────────────────────────────────────────────────────────────────────

  it.fails("[ARC-SES1] quitar un ejercicio con nota o con estado ≠ PENDING → rechazo con copy y la fila queda", async () => {
    asUser(T.userId);
    for (const rec of [{ notes: "Dolor 3/10 al final" }, { status: "DONE" as const }, { status: "SKIPPED" as const }]) {
      const { sessionId, sx } = await sessionWith(rec);
      const before = await rowsOf(sessionId);
      const r = await removeSessionExercise(sx.id);
      expect(r, JSON.stringify(rec)).toEqual({ ok: false, error: HAS_RECORD_COPY });
      expect(await rowsOf(sessionId)).toEqual(before);
    }
  });

  it.fails("[ARC-SES2] sustituir un ejercicio con nota o con estado ≠ PENDING → rechazo con copy; nada cambia", async () => {
    asUser(T.userId);
    for (const rec of [{ notes: "Hizo 2 series" }, { status: "DONE" as const }]) {
      const { sessionId, sx } = await sessionWith(rec);
      const before = await rowsOf(sessionId);
      const r = await substituteSessionExercise({ sessionExerciseId: sx.id, newExerciseId: exB });
      expect(r, JSON.stringify(rec)).toEqual({ ok: false, error: HAS_RECORD_COPY });
      expect(await rowsOf(sessionId)).toEqual(before);
    }
  });

  // ── [ARC-SES3] control: sin registro sigue siendo edición ──────────────────────────────────────────────────────

  it("[ARC-SES3] sin registro (PENDING y sin nota): quitar y sustituir siguen andando", async () => {
    asUser(T.userId);
    const a = await sessionWith();
    expect(await removeSessionExercise(a.sx.id)).toEqual({ ok: true, data: undefined });
    expect(await rowsOf(a.sessionId)).toEqual([]);
    const b = await sessionWith({ notes: "" });
    const r = await substituteSessionExercise({ sessionExerciseId: b.sx.id, newExerciseId: exB });
    expect(r.ok).toBe(true);
    const after = await rowsOf(b.sessionId);
    expect(after.map((x) => [x.exerciseId, x.order])).toEqual([[exB, 1]]);
  });

  // ── [ARC-SES4] [ARC-SES5] volver a compartir ────────────────────────────────────────────────────────────────────

  it.fails("[ARC-SES4] «Volver a compartir» = fila nueva con la misma prescripción; la revocada queda intacta", async () => {
    const { patientId, revoked } = await revokedShare();
    asUser(T.userId);
    const r = await reshareExercise({ id: revoked.id });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.id).not.toBe(revoked.id);
    const fresh = await db.patientExerciseShare.findUniqueOrThrow({ where: { id: r.data.id } });
    const pick = (x: typeof fresh) => ({
      tenantId: x.tenantId,
      patientId: x.patientId,
      exerciseId: x.exerciseId,
      sets: x.sets,
      reps: x.reps,
      durationSeconds: x.durationSeconds,
      weightGrams: x.weightGrams,
      restSeconds: x.restSeconds,
      frequency: x.frequency,
      instructions: x.instructions,
    });
    expect(pick(fresh)).toEqual(pick(revoked));
    expect(fresh).toMatchObject({ revokedAt: null, publicCode: null, sharedByUserId: T.userId });
    // La revocada no cambia (el guard de M27 la congela; tampoco se intenta).
    expect(await db.patientExerciseShare.findUniqueOrThrow({ where: { id: revoked.id } })).toEqual(revoked);
    const hist = await listPatientExerciseShares({ patientId, includeRevoked: true });
    expect(hist.ok && hist.data.map((x) => x.id).sort()).toEqual([revoked.id, fresh.id].sort());
    expect(await db.auditEvent.count({ where: { tenantId: T.tenantId, entityId: fresh.id } })).toBeGreaterThan(0);
  });

  it.fails("[ARC-SES5] el ejercicio archivado no se vuelve a compartir", async () => {
    const ex = (await db.exercise.create({ data: { slug: `arcses-${uniqueSuffix()}`, name: "Se archiva", tenantId: T.tenantId } })).id;
    const { patientId, revoked } = await revokedShare(ex);
    await db.exercise.update({ where: { id: ex }, data: { archivedAt: new Date() } });
    asUser(T.userId);
    const r = await reshareExercise({ id: revoked.id });
    expect(r).toEqual({ ok: false, error: EXERCISE_SHARE_COPY.notShareable });
    expect(await db.patientExerciseShare.count({ where: { patientId } })).toBe(1);
  });

  // ── [ARC-SES6] Plataforma sin borrado duro ──────────────────────────────────────────────────────────────────────

  it.fails("[ARC-SES6] Plataforma: sin `hardDeleteGlobalExercise`; un global en uso se archiva y sus compartidos quedan", async () => {
    const mod = await import("@/lib/exercises-admin");
    const gid = (await db.exercise.create({ data: { slug: `arcses-g-${uniqueSuffix()}`, name: `Global SES ${uniqueSuffix()}`, tenantId: null } })).id;
    globals.push(gid);
    const patientId = await addPatient(db, T);
    asUser(T.userId);
    const s = await shareExercise({ patientId, exerciseId: gid });
    expect(s.ok).toBe(true);
    asUser(superId);
    expect((await mod.archiveGlobalExercise(gid)).ok).toBe(true);
    expect((await db.exercise.findUniqueOrThrow({ where: { id: gid } })).archivedAt).toBeInstanceOf(Date);
    expect(await db.patientExerciseShare.count({ where: { exerciseId: gid } })).toBe(1);
    // D-ARC-19: el export desaparece (la UI de Plataforma deja de ofrecer «Borrar»).
    expect(Object.keys(mod)).not.toContain("hardDeleteGlobalExercise");
  });
});
