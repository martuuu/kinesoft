/**
 * PP-XS (W3, plan §33 §5.5; D-PP-19, D-PP-20) · ejercicios compartidos con el paciente fuera del plan.
 *
 * Símbolos REALES: las actions de `lib/patient-exercise-shares.ts` con el `getActor()` real (solo se mockea la sesión
 * de Supabase con `asUser`), `loadPortalSharedExercises` de `lib/portal-exercises-internal.ts` (canal service) y
 * `hardDeleteGlobalExercise` de `lib/exercises-admin.ts` con el `requirePlatformAdmin` real. Corre en los 3 roles
 * (`test:integration` = kinesoft_app con RLS; `:owner` = BYPASSRLS como prod; `:service`).
 *
 *   [PP-XS1]  compartir: fila, DTO del staff, audit sin prescripción; global solo con el catálogo global del plan.
 *   [PP-XS2]  ejercicio de otro consultorio, maniobra o archivado → copy «no se puede compartir», sin fila.
 *   [PP-XS3]  dos veces el mismo vivo → «ya está compartido»; revocado y vuelto a compartir → fila nueva.
 *   [PP-XS4]  permiso: acceso básico y Secretaria → rechazo; ficha de otro consultorio → «no encontrado».
 *   [PP-XS5]  sin módulo `ejercicios` (General) → rechazo con el copy del módulo; la lista da vacío.
 *   [PP-XS6]  corregir la prescripción: CAS ok, `updatedAt` viejo → stale, revocado → «ya no está compartido».
 *   [PP-XS7]  revocar: `revokedAt ≥ sharedAt` aunque `sharedAt` quede adelante del reloj de la base; dos veces → error.
 *   [PP-XS8]  portal: solo vivos de ESA ficha, sin archivados, defaults del catálogo, allow-list exacta del DTO.
 *   [PP-XS9]  portal: sin el módulo → [] aunque haya filas.
 *   [PP-XS10] aislamiento: otro consultorio no lista, no edita ni revoca por id.
 *   [PP-XS11] H-MIG-1: borrado duro de un global con un compartido (aunque revocado) → ok:false con copy, sin 23503.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import type { PrismaClient } from "@prisma/client";
import {
  shareExercise,
  updateExerciseSharePrescription,
  revokeExerciseShare,
  listPatientExerciseShares,
} from "@/lib/patient-exercise-shares";
import { loadPortalSharedExercises } from "@/lib/portal-exercises-internal";
import { hardDeleteGlobalExercise } from "@/lib/exercises-admin";
import { EXERCISE_SHARE_COPY, PORTAL_SHARED_EXERCISE_DTO_KEYS } from "@/lib/exercise-share-types";
import { MODULE_DENIED_COPY } from "@/lib/tenant-modules";
import {
  ownerClient,
  createEphemeralTenant,
  addPatient,
  addPractitioner,
  addStaff,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";

const RUN = process.env.INTEGRATION === "1";

describe.skipIf(!RUN)("PP-XS · ejercicios compartidos (staff, portal y borrado duro)", () => {
  let db: PrismaClient;
  let K: EphemeralTenant; // Kine Consultorio: `ejercicios` + `ejerciciosGlobales`
  let I: EphemeralTenant; // Kine Individual: `ejercicios` sin catálogo global
  let B: EphemeralTenant; // otro consultorio Kine
  let G: EphemeralTenant; // Clínica general: sin `ejercicios`
  let pK: string;
  let pK2: string;
  let pI: string;
  let pB: string;
  let pG: string;
  let exK: string; // propio de K
  let exB: string; // propio de B
  let exManual: string; // maniobra de K
  let exArchived: string; // archivado de K
  let exGlobal: string;
  let exI: string; // propio de I
  let superId: string;
  const globals: string[] = [];

  const exercise = async (data: {
    name: string;
    tenantId: string | null;
    kind?: "EXERCISE" | "MANUAL_THERAPY";
    archivedAt?: Date;
    videoUrl?: string;
    defaultSets?: number;
    defaultReps?: number;
    instructions?: string;
  }) => {
    const ex = await db.exercise.create({ data: { slug: `ppxs-${uniqueSuffix()}`, ...data } });
    if (data.tenantId === null) globals.push(ex.id);
    return ex.id;
  };

  beforeAll(async () => {
    db = ownerClient();
    K = await createEphemeralTenant(db, { saasPlan: "CONSULTORIO" });
    I = await createEphemeralTenant(db, { saasPlan: "INDIVIDUAL" });
    B = await createEphemeralTenant(db, { saasPlan: "CONSULTORIO" });
    G = await createEphemeralTenant(db, { vertical: "GENERAL" });
    pK = await addPatient(db, K);
    pK2 = await addPatient(db, K);
    pI = await addPatient(db, I);
    pB = await addPatient(db, B);
    pG = await addPatient(db, G);
    exK = await exercise({
      name: "Puente de glúteos",
      tenantId: K.tenantId,
      defaultSets: 3,
      defaultReps: 12,
      instructions: "Del catálogo",
      videoUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    });
    exB = await exercise({ name: "Ajeno", tenantId: B.tenantId });
    exManual = await exercise({ name: "Movilización", tenantId: K.tenantId, kind: "MANUAL_THERAPY" });
    exArchived = await exercise({ name: "Viejo", tenantId: K.tenantId, archivedAt: new Date() });
    exGlobal = await exercise({ name: `Global XS ${uniqueSuffix()}`, tenantId: null });
    exI = await exercise({ name: "De Individual", tenantId: I.tenantId });
    superId = `test-user-${uniqueSuffix()}`;
    await db.userProfile.create({
      data: { id: superId, email: `${superId}@test.local`, fullName: "Super XS", isPlatformAdmin: true },
    });
  });

  afterEach(() => asUser(K.userId));

  afterAll(async () => {
    if (!db) return;
    // Los compartidos caen con el tenant (cascada de RI: el guard de DELETE deja pasar depth 2); después los globales,
    // que eran RESTRICT mientras hubo un compartido.
    await K?.cleanup();
    await I?.cleanup();
    await B?.cleanup();
    await G?.cleanup();
    if (globals.length) await db.exercise.deleteMany({ where: { id: { in: globals } } });
    await db.$transaction([
      db.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
      db.$executeRaw`DELETE FROM "PlatformAuditEvent" WHERE "actorId" = ${superId}`,
    ]);
    await db.userProfile.deleteMany({ where: { id: superId } });
    await db.$disconnect();
  });

  const liveCount = (patientId: string, exerciseId?: string) =>
    db.patientExerciseShare.count({ where: { patientId, revokedAt: null, ...(exerciseId ? { exerciseId } : {}) } });

  it("[PP-XS1] compartir: fila, DTO, audit sin prescripción; global solo con el catálogo global", async () => {
    asUser(K.userId);
    const r = await shareExercise({
      patientId: pK,
      exerciseId: exK,
      prescription: { sets: "4", reps: 10, frequency: "3 veces por semana", instructions: "Despacio" },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data).toMatchObject({
      exerciseId: exK,
      exerciseName: "Puente de glúteos",
      exerciseArchived: false,
      prescription: { sets: 4, reps: 10, durationSeconds: null, frequency: "3 veces por semana", instructions: "Despacio" },
      revokedAt: null,
    });
    expect(r.data.sharedByName).toMatch(/^Test /);
    const row = await db.patientExerciseShare.findUniqueOrThrow({ where: { id: r.data.id } });
    expect(row).toMatchObject({ tenantId: K.tenantId, patientId: pK, sharedByUserId: K.userId, sets: 4 });
    const audit = await db.auditEvent.findFirstOrThrow({
      where: { tenantId: K.tenantId, action: "patient.exerciseShare.share", entityId: r.data.id },
    });
    expect(audit.payload).toEqual({ patientId: pK, exerciseId: exK });

    // Global: K (Consultorio) sí; I (Individual, sin `ejerciciosGlobales`) no, aunque el guard de la base lo aceptaría.
    const g = await shareExercise({ patientId: pK, exerciseId: exGlobal });
    expect(g.ok).toBe(true);
    asUser(I.userId);
    const gi = await shareExercise({ patientId: pI, exerciseId: exGlobal });
    expect(gi).toEqual({ ok: false, error: EXERCISE_SHARE_COPY.notShareable });
    expect(await liveCount(pI)).toBe(0);
    const own = await shareExercise({ patientId: pI, exerciseId: exI });
    expect(own.ok).toBe(true);
  });

  it("[PP-XS2] ejercicio de otro consultorio, maniobra o archivado → copy, sin fila", async () => {
    asUser(K.userId);
    for (const exerciseId of [exB, exManual, exArchived, "no-existe"]) {
      const r = await shareExercise({ patientId: pK2, exerciseId });
      expect(r).toEqual({ ok: false, error: EXERCISE_SHARE_COPY.notShareable });
    }
    expect(await liveCount(pK2)).toBe(0);
  });

  it("[PP-XS3] dos veces el mismo vivo → «ya está compartido»; revocado y re-compartido → fila nueva", async () => {
    asUser(K.userId);
    const first = await shareExercise({ patientId: pK2, exerciseId: exK });
    expect(first.ok).toBe(true);
    const dup = await shareExercise({ patientId: pK2, exerciseId: exK });
    expect(dup).toEqual({ ok: false, error: EXERCISE_SHARE_COPY.alreadyShared });
    if (!first.ok) return;
    expect((await revokeExerciseShare({ id: first.data.id })).ok).toBe(true);
    const again = await shareExercise({ patientId: pK2, exerciseId: exK });
    expect(again.ok).toBe(true);
    if (again.ok) expect(again.data.id).not.toBe(first.data.id);
    expect(await db.patientExerciseShare.count({ where: { patientId: pK2, exerciseId: exK } })).toBe(2);
    expect(await liveCount(pK2, exK)).toBe(1);
  });

  it("[PP-XS4] acceso básico y Secretaria → rechazo; ficha de otro consultorio → no encontrado", async () => {
    const basic = await addPractitioner(db, K);
    const sec = await addStaff(db, K, "ASSISTANT");
    const shared = await db.patientExerciseShare.findFirstOrThrow({ where: { patientId: pK, exerciseId: exK, revokedAt: null } });
    for (const uid of [basic.userId, sec.userId]) {
      asUser(uid);
      const r = await shareExercise({ patientId: pK, exerciseId: exGlobal });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toMatch(/acceso/i);
      expect((await revokeExerciseShare({ id: shared.id })).ok).toBe(false);
      expect((await listPatientExerciseShares({ patientId: pK })).ok).toBe(false);
    }
    expect(await liveCount(pK, exK)).toBe(1);
    asUser(K.userId);
    const foreign = await shareExercise({ patientId: pB, exerciseId: exK });
    expect(foreign).toEqual({ ok: false, error: "Paciente no encontrado." });
  });

  it("[PP-XS5] sin módulo `ejercicios` → rechazo con el copy del módulo; la lista da vacío", async () => {
    asUser(G.userId);
    const r = await shareExercise({ patientId: pG, exerciseId: exGlobal });
    expect(r).toEqual({ ok: false, error: MODULE_DENIED_COPY.ejercicios });
    expect(await revokeExerciseShare({ id: "cualquiera" })).toEqual({ ok: false, error: MODULE_DENIED_COPY.ejercicios });
    expect(await listPatientExerciseShares({ patientId: pG })).toEqual({ ok: true, data: [] });
    expect(await db.patientExerciseShare.count({ where: { tenantId: G.tenantId } })).toBe(0);
  });

  it("[PP-XS6] corregir la prescripción: CAS ok, `updatedAt` viejo → stale, revocado → error claro", async () => {
    asUser(K.userId);
    const s = await shareExercise({ patientId: pK2, exerciseId: exGlobal, prescription: { sets: 2 } });
    expect(s.ok).toBe(true);
    if (!s.ok) return;
    const u = await updateExerciseSharePrescription({
      id: s.data.id,
      expectedUpdatedAt: s.data.updatedAt,
      prescription: { sets: 5, reps: null, instructions: "Con banda" },
    });
    expect(u.ok).toBe(true);
    if (!u.ok) return;
    expect(u.data.prescription).toMatchObject({ sets: 5, reps: null, instructions: "Con banda" });
    const stale = await updateExerciseSharePrescription({
      id: s.data.id,
      expectedUpdatedAt: s.data.updatedAt,
      prescription: { sets: 9 },
    });
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.error).toMatch(/cambió/);
    expect((await db.patientExerciseShare.findUniqueOrThrow({ where: { id: s.data.id } })).sets).toBe(5);

    expect((await revokeExerciseShare({ id: s.data.id })).ok).toBe(true);
    const onRevoked = await updateExerciseSharePrescription({
      id: s.data.id,
      expectedUpdatedAt: u.data.updatedAt,
      prescription: { sets: 1 },
    });
    expect(onRevoked).toEqual({ ok: false, error: EXERCISE_SHARE_COPY.alreadyRevoked });
  });

  it("[PP-XS7] revocar: `revokedAt ≥ sharedAt` con reloj corrido; dos veces → error claro, sin DELETE", async () => {
    // Fila con `sharedAt` 1 h ADELANTE del reloj de la base (app con el reloj corrido): `now()` pelado daría 23514.
    const future = new Date(Date.now() + 3600_000);
    const ex = await exercise({ name: "Reloj", tenantId: K.tenantId });
    const row = await db.patientExerciseShare.create({
      data: { tenantId: K.tenantId, patientId: pK, exerciseId: ex, sharedByUserId: K.userId, sharedAt: future },
    });
    asUser(K.userId);
    const r = await revokeExerciseShare({ id: row.id });
    expect(r).toEqual({ ok: true, data: { revokedAt: future.toISOString() } });
    const after = await db.patientExerciseShare.findUniqueOrThrow({ where: { id: row.id } });
    expect(after.revokedAt?.toISOString()).toBe(future.toISOString());
    expect(after.revokedByUserId).toBe(K.userId);

    // Uno con `sharedAt` normal: `revokedAt` es el reloj de la base (cerca de ahora), no `sharedAt`.
    const ex2 = await exercise({ name: "Reloj 2", tenantId: K.tenantId });
    const s2 = await shareExercise({ patientId: pK, exerciseId: ex2 });
    expect(s2.ok).toBe(true);
    if (!s2.ok) return;
    const r2 = await revokeExerciseShare({ id: s2.data.id });
    expect(r2.ok).toBe(true);
    if (r2.ok) {
      expect(Date.parse(r2.data.revokedAt)).toBeGreaterThanOrEqual(Date.parse(s2.data.sharedAt));
      expect(Math.abs(Date.parse(r2.data.revokedAt) - Date.now())).toBeLessThan(60_000);
    }

    const twice = await revokeExerciseShare({ id: row.id });
    expect(twice).toEqual({ ok: false, error: EXERCISE_SHARE_COPY.alreadyRevoked });
    expect(await db.patientExerciseShare.count({ where: { id: { in: [row.id, s2.data.id] } } })).toBe(2);
    const audits = await db.auditEvent.count({
      where: { tenantId: K.tenantId, action: "patient.exerciseShare.revoke", entityId: row.id },
    });
    expect(audits).toBe(1);

    // La lista del staff: sin revocados por defecto, con ellos si se piden.
    const live = await listPatientExerciseShares({ patientId: pK });
    const all = await listPatientExerciseShares({ patientId: pK, includeRevoked: true });
    expect(live.ok && all.ok).toBe(true);
    if (live.ok && all.ok) {
      expect(live.data.some((d) => d.id === row.id)).toBe(false);
      expect(all.data.find((d) => d.id === row.id)?.revokedAt).toBe(future.toISOString());
    }
  });

  it("[PP-XS8] portal: solo vivos de ESA ficha, sin archivados, defaults del catálogo, allow-list exacta", async () => {
    asUser(K.userId);
    const p = await addPatient(db, K);
    const exA = await exercise({ name: "Plancha", tenantId: K.tenantId, defaultSets: 2, defaultReps: 8, instructions: "Base" });
    const exGone = await exercise({ name: "Se archiva", tenantId: K.tenantId });
    const live = await shareExercise({ patientId: p, exerciseId: exK, prescription: { reps: 15 } });
    const plain = await shareExercise({ patientId: p, exerciseId: exA });
    const revoked = await shareExercise({ patientId: p, exerciseId: exGlobal });
    const archived = await shareExercise({ patientId: p, exerciseId: exGone });
    expect([live, plain, revoked, archived].every((r) => r.ok)).toBe(true);
    if (!live.ok || !plain.ok || !revoked.ok || !archived.ok) return;
    await revokeExerciseShare({ id: revoked.data.id });
    await db.exercise.update({ where: { id: exGone }, data: { archivedAt: new Date() } });

    const out = await loadPortalSharedExercises({ tenantId: K.tenantId, patientId: p });
    expect(out.map((x) => x.id).sort()).toEqual([live.data.id, plain.data.id].sort());
    for (const dto of out) expect(Object.keys(dto).sort()).toEqual([...PORTAL_SHARED_EXERCISE_DTO_KEYS].sort());
    const a = out.find((x) => x.id === plain.data.id)!;
    expect(a).toMatchObject({ name: "Plancha", sets: 2, reps: 8, instructions: "Base", frequency: null, media: null });
    const k = out.find((x) => x.id === live.data.id)!;
    expect(k).toMatchObject({ sets: 3, reps: 15, instructions: "Del catálogo" });
    expect(k.media).toEqual({ kind: "youtube", url: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ" });

    // Otra ficha del mismo consultorio y el mismo paciente con el tenant equivocado: nada de esta.
    const other = await loadPortalSharedExercises({ tenantId: K.tenantId, patientId: pK2 });
    expect(other.some((x) => x.id === live.data.id || x.id === plain.data.id)).toBe(false);
    expect(await loadPortalSharedExercises({ tenantId: B.tenantId, patientId: p })).toEqual([]);
  });

  it("[PP-XS9] portal sin el módulo `ejercicios` → [] aunque haya filas vivas", async () => {
    // Fila viva en G sembrada por el owner (como si el consultorio hubiera perdido el módulo después de compartir).
    const ex = await exercise({ name: "De General", tenantId: G.tenantId });
    await db.patientExerciseShare.create({
      data: { tenantId: G.tenantId, patientId: pG, exerciseId: ex, sharedByUserId: G.userId },
    });
    expect(await loadPortalSharedExercises({ tenantId: G.tenantId, patientId: pG })).toEqual([]);
    // Con `modules` del ref (el de `requirePortalPatient`) también manda el módulo, no las filas.
    expect(
      await loadPortalSharedExercises({ tenantId: K.tenantId, patientId: pK, modules: new Set(["planes"]) })
    ).toEqual([]);
    expect((await loadPortalSharedExercises({ tenantId: K.tenantId, patientId: pK })).length).toBeGreaterThan(0);
  });

  it("[PP-XS10] aislamiento: otro consultorio no lista, no edita ni revoca por id", async () => {
    asUser(K.userId);
    const s = await shareExercise({ patientId: pK2, exerciseId: (await exercise({ name: "Aislado", tenantId: K.tenantId })) });
    expect(s.ok).toBe(true);
    if (!s.ok) return;
    asUser(B.userId);
    expect(await listPatientExerciseShares({ patientId: pK2 })).toEqual({ ok: false, error: "Paciente no encontrado." });
    const rev = await revokeExerciseShare({ id: s.data.id });
    expect(rev.ok).toBe(false);
    const upd = await updateExerciseSharePrescription({
      id: s.data.id,
      expectedUpdatedAt: s.data.updatedAt,
      prescription: { sets: 1 },
    });
    expect(upd.ok).toBe(false);
    const row = await db.patientExerciseShare.findUniqueOrThrow({ where: { id: s.data.id } });
    expect(row.revokedAt).toBeNull();
    expect(row.sets).toBeNull();
  });

  it("[PP-XS11] H-MIG-1: borrado duro de un global con un compartido revocado → ok:false con copy", async () => {
    const ex = await exercise({ name: `Global borrable ${uniqueSuffix()}`, tenantId: null });
    asUser(K.userId);
    const s = await shareExercise({ patientId: pK2, exerciseId: ex });
    expect(s.ok).toBe(true);
    if (!s.ok) return;
    expect((await revokeExerciseShare({ id: s.data.id })).ok).toBe(true);

    asUser(superId);
    const r = await hardDeleteGlobalExercise(ex);
    expect(r).toEqual({
      ok: false,
      error:
        "No se puede borrar: está usado en planes, diagnósticos o compartido con pacientes. Archivalo en su lugar (queda oculto pero preserva el historial).",
    });
    expect(await db.exercise.count({ where: { id: ex } })).toBe(1);

    // Control positivo: un global sin uso sí se borra (el conteo nuevo no bloquea de más).
    const free = await exercise({ name: `Global libre ${uniqueSuffix()}`, tenantId: null });
    expect(await hardDeleteGlobalExercise(free)).toEqual({ ok: true, data: undefined });
    expect(await db.exercise.count({ where: { id: free } })).toBe(0);
  });
});
