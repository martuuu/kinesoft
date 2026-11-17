/**
 * CF6a · EJP-T (W1) → EJP-USE (W2) · usar el «Solo yo» de un colega: agregar, sustituir, compartir y «Volver a
 * compartir»; lo que ya se usó se sigue leyendo (ADR-053; `wip-20/cf6-design-a.md` §A.4 y §A.8).
 *
 * Contratos que la suite fija (literales de §A.4):
 *   - C-EJP7 · agregar un privado ajeno. Las 6 escrituras rechazan como hoy. «Volver a compartir»
 *     (`patient-exercise-shares.ts:421-426`), al no encontrar el ejercicio, consulta `privateExerciseBlockersInTx` (+1
 *     sentencia solo en ese rechazo) y responde `privateOf(nombre)` o `privateOrphan`. `addSessionExercise`,
 *     `substituteSessionExercise` y `shareExercise` conservan su copy genérico: reciben un id suelto y no deben ser
 *     oráculo.
 *   - C-EJP10 · lecturas por relación. No cambian: sesiones (`sessions.ts:726`), compartidos
 *     (`patient-exercise-shares.ts:522`), portal (`portal-exercises-internal.ts:189-318`), `/e/<code>` y la firma de
 *     imágenes del portal y del link público.
 *   - C-EJP14 · copy: `privateOf(n)` y `privateOrphan` (`EXERCISE_AUDIENCE_COPY` de `lib/exercise-audience.ts`).
 *
 *   [CF6-EJP-USE1] B no agrega el «Solo yo» de A a su sesión (copy genérico, sin el autor, sin fila). GUARDA.
 *   [CF6-EJP-USE2] B no sustituye un ejercicio de su sesión por el «Solo yo» de A (la fila vieja queda). GUARDA.
 *   [CF6-EJP-USE3] B no comparte el «Solo yo» de A con su paciente (`notShareable`, sin el autor, sin fila). GUARDA.
 *   [CF6-EJP-USE4] «Volver a compartir» un ejercicio que A pasó a «Solo yo» → `privateOf(<A>)`, sin fila nueva.
 *   [CF6-EJP-USE5] lo mismo con el autor ya fuera del equipo → `privateOrphan` (sin nombre).
 *   [CF6-EJP-USE6] lo ya usado se sigue leyendo: B lo ve en su sesión y le cambia la dosis; el portal y `/e/<code>` lo
 *                  muestran. GUARDA de C-EJP10.
 *
 * Decisión de sesión EJP-T-D1: USE1-3 y USE6 ya están verdes con el árbol de W1 (EJP-K mete el viewer en
 * `gatingForActor`, y `assignableExerciseWhere` ya filtra las 6 escrituras; C-EJP10 dice que las lecturas por relación
 * no cambian): van como `it` de guarda con su ID. Un `it.fails` que pasa es rojo, y el contrato pide que cada `it.fails`
 * falle HOY por la razón correcta. Cada guarda trae su control positivo (el mismo actor con un ejercicio «Todo el
 * consultorio» SÍ puede), para que el rechazo no sea por un error del fixture.
 *
 * Símbolos REALES (`lib/sessions.ts`, `lib/patient-exercise-shares.ts`, `lib/portal-exercises-internal.ts`,
 * `lib/public-exercise-link-internal.ts`) con el `getActor()` real; solo se mockean la sesión (`asUser`), `next/cache`
 * (integration-setup) y el admin client de Supabase (Storage fake). Fixtures por el owner.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";

vi.mock("@/lib/supabase/admin", async () => {
  const { storageFake } = await import("@/tests/helpers/storage-fake");
  return { getSupabaseAdminClient: () => storageFake.client() };
});

import { storageFake } from "@/tests/helpers/storage-fake";
import { addSessionExercise, getSessionDetail, substituteSessionExercise, updateSessionExercise } from "@/lib/sessions";
import {
  getOrCreateExerciseShareLink,
  reshareExercise,
  revokeExerciseShare,
  shareExercise,
} from "@/lib/patient-exercise-shares";
import { EXERCISE_SHARE_COPY } from "@/lib/exercise-share-types";
import { loadPortalSharedExercises } from "@/lib/portal-exercises-internal";
import { resolveExerciseLink } from "@/lib/public-exercise-link-internal";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { EXERCISE_AUDIENCE_COPY } from "@/lib/exercise-audience";
import { displayMemberName } from "@/lib/display-name";
import { createPlan } from "@/tests/helpers/plan-factory";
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
const IP = "203.0.113.61";
const NOT_AVAILABLE = "Ejercicio no disponible en este plan."; // copy genérico de `addSessionExercise` (lib/sessions.ts)

describe.skipIf(!RUN)("CF6-EJP-USE · el «Solo yo» de un colega en sesiones y compartidos", () => {
  let db: PrismaClient;
  let K: EphemeralTenant;
  let A: { userId: string; practitionerId: string };
  let B: { userId: string; practitionerId: string };
  let co: { userId: string; practitionerId: string };
  let nameA = "";
  let patient: string; // paciente de B
  let sessionId: string; // sesión de un plan de B
  const s = uniqueSuffix().replace(/[^a-z0-9]/gi, "").toLowerCase();

  const exercise = async (o: { by: string | null; audience?: "AUTHOR" | "TENANT"; name?: string }) =>
    db.exercise.create({
      data: {
        slug: `cf6ejpuse-${uniqueSuffix()}`,
        name: o.name ?? `EJPUSE ${s} ${uniqueSuffix()}`,
        tenantId: K.tenantId,
        createdById: o.by,
        audience: o.audience ?? "TENANT",
      },
    });
  const toAuthor = (id: string) => db.exercise.update({ where: { id }, data: { audience: "AUTHOR" } });
  const liveShares = (exerciseId: string) =>
    db.patientExerciseShare.count({ where: { tenantId: K.tenantId, patientId: patient, exerciseId, revokedAt: null } });

  /** B comparte un «Todo el consultorio» de `author`, lo quita y el autor lo pasa a «Solo yo». */
  const revokedShareOfNowPrivate = async (author: string) => {
    const ex = await exercise({ by: author, name: `Compartido ${s} ${uniqueSuffix()}` });
    asUser(B.userId);
    const shared = await shareExercise({ patientId: patient, exerciseId: ex.id });
    if (!shared.ok) throw new Error(`share: ${shared.error}`);
    const rev = await revokeExerciseShare({ id: shared.data.id });
    if (!rev.ok) throw new Error(`revoke: ${rev.error}`);
    await toAuthor(ex.id);
    return { exerciseId: ex.id, shareId: shared.data.id };
  };

  beforeAll(async () => {
    db = ownerClient();
    storageFake.installFetch();
    K = await createEphemeralTenant(db, { saasPlan: "CONSULTORIO" });
    A = await addPractitioner(db, K);
    B = await addPractitioner(db, K);
    co = await addPractitioner(db, K);
    await db.membership.update({
      where: { userId_tenantId: { userId: co.userId, tenantId: K.tenantId } },
      data: { grantCoOwner: true },
    });
    await addStaff(db, K, "ASSISTANT");
    nameA = displayMemberName(
      (await db.userProfile.findUniqueOrThrow({ where: { id: A.userId }, select: { fullName: true } })).fullName
    );
    patient = await addPatient(db, K, { firstName: "Paciente", lastName: `De B ${s}`, assignedPractitionerId: B.practitionerId });
    const plan = await createPlan(db, K, {
      patientId: patient,
      practitionerId: B.practitionerId,
      sessionPractitionerId: B.practitionerId,
      sessions: 2,
    });
    sessionId = plan.sessionIds[0];
  });

  beforeEach(() => {
    __rateLimitInternals.reset();
  });

  afterEach(() => {
    asUser(K.userId);
  });

  afterAll(async () => {
    storageFake.uninstallFetch();
    storageFake.reset();
    if (!db) return;
    await K?.cleanup();
    await db.$disconnect();
  });

  // ── guardas (verdes desde EJP-K) ─────────────────────────────────────────────────────────────────────────────────

  it("[CF6-EJP-USE1] B no agrega el «Solo yo» de A a su sesión: copy genérico, sin el autor, sin fila", async () => {
    const priv = await exercise({ by: A.userId, audience: "AUTHOR" });
    const pub = await exercise({ by: A.userId });
    asUser(B.userId);
    const r = await addSessionExercise({ sessionId, exerciseId: priv.id });
    expect(r).toMatchObject({ ok: false, error: NOT_AVAILABLE });
    expect(JSON.stringify(r)).not.toContain(nameA);
    expect(await db.sessionExercise.count({ where: { sessionId, exerciseId: priv.id } })).toBe(0);
    // Control: el mismo actor, la misma sesión, un «Todo el consultorio» del mismo autor → entra.
    expect(await addSessionExercise({ sessionId, exerciseId: pub.id })).toMatchObject({ ok: true });
  });

  it("[CF6-EJP-USE2] B no sustituye un ejercicio de su sesión por el «Solo yo» de A", async () => {
    const priv = await exercise({ by: A.userId, audience: "AUTHOR" });
    const pub = await exercise({ by: A.userId });
    const other = await exercise({ by: B.userId });
    asUser(B.userId);
    const added = await addSessionExercise({ sessionId, exerciseId: pub.id });
    if (!added.ok) throw new Error(`add: ${added.error}`);
    const r = await substituteSessionExercise({ sessionExerciseId: added.data.id, newExerciseId: priv.id });
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain(nameA);
    expect(await db.sessionExercise.findUnique({ where: { id: added.data.id }, select: { exerciseId: true } })).toEqual({
      exerciseId: pub.id,
    });
    expect(await db.sessionExercise.count({ where: { sessionId, exerciseId: priv.id } })).toBe(0);
    // Control: sustituir por uno visible sí anda.
    expect(await substituteSessionExercise({ sessionExerciseId: added.data.id, newExerciseId: other.id })).toMatchObject({
      ok: true,
    });
  });

  it("[CF6-EJP-USE3] B no comparte el «Solo yo» de A con su paciente: `notShareable`, sin el autor, sin fila", async () => {
    const priv = await exercise({ by: A.userId, audience: "AUTHOR" });
    const pub = await exercise({ by: A.userId });
    asUser(B.userId);
    const r = await shareExercise({ patientId: patient, exerciseId: priv.id });
    expect(r).toEqual({ ok: false, error: EXERCISE_SHARE_COPY.notShareable });
    expect(await liveShares(priv.id)).toBe(0);
    expect(await shareExercise({ patientId: patient, exerciseId: pub.id })).toMatchObject({ ok: true });
  });

  // ── «Volver a compartir» con el autor (W2) ──────────────────────────────────────────────────────────────────────

  it.fails("[CF6-EJP-USE4] «Volver a compartir» un ejercicio que A pasó a «Solo yo» → `privateOf(<A>)`, sin fila nueva", async () => {
    const { exerciseId, shareId } = await revokedShareOfNowPrivate(A.userId);
    const rows = await db.patientExerciseShare.count({ where: { tenantId: K.tenantId, exerciseId } });
    asUser(B.userId);
    const r = await reshareExercise({ id: shareId });
    expect(r).toEqual({ ok: false, error: EXERCISE_AUDIENCE_COPY.privateOf(nameA) });
    expect(await db.patientExerciseShare.count({ where: { tenantId: K.tenantId, exerciseId } })).toBe(rows);
    expect(await liveShares(exerciseId)).toBe(0);
  });

  it.fails("[CF6-EJP-USE5] «Volver a compartir» con el autor fuera del equipo → `privateOrphan`, sin nombre", async () => {
    const A3 = await addPractitioner(db, K);
    const nameA3 = displayMemberName(
      (await db.userProfile.findUniqueOrThrow({ where: { id: A3.userId }, select: { fullName: true } })).fullName
    );
    const { exerciseId, shareId } = await revokedShareOfNowPrivate(A3.userId);
    // Quitado del equipo = archivado (CHECK `Membership_archived_check` de M34: archivedAt ⇒ disabledAt).
    const gone = new Date();
    await db.membership.update({
      where: { userId_tenantId: { userId: A3.userId, tenantId: K.tenantId } },
      data: { archivedAt: gone, disabledAt: gone },
    });
    asUser(B.userId);
    const r = await reshareExercise({ id: shareId });
    expect(r).toEqual({ ok: false, error: EXERCISE_AUDIENCE_COPY.privateOrphan });
    expect(JSON.stringify(r)).not.toContain(nameA3);
    expect(await liveShares(exerciseId)).toBe(0);
  });

  // ── lo ya usado se sigue leyendo (guarda de C-EJP10) ───────────────────────────────────────────────────────────

  it("[CF6-EJP-USE6] lo ya usado se sigue leyendo: sesión (y su dosis), portal y `/e/<code>`", async () => {
    const used = await exercise({ by: A.userId, name: `Ya usado USE6 ${s}` });
    asUser(B.userId);
    const added = await addSessionExercise({ sessionId, exerciseId: used.id });
    if (!added.ok) throw new Error(`add: ${added.error}`);
    const shared = await shareExercise({ patientId: patient, exerciseId: used.id });
    if (!shared.ok) throw new Error(`share: ${shared.error}`);
    const link = await getOrCreateExerciseShareLink({ id: shared.data.id });
    if (!link.ok) throw new Error(`link: ${link.error}`);
    await toAuthor(used.id);

    // B lo sigue viendo en la sesión y le cambia la dosis (no lo puede agregar de nuevo: USE1).
    const d = await getSessionDetail(sessionId);
    expect(JSON.stringify(d)).toContain(`Ya usado USE6 ${s}`);
    expect(await updateSessionExercise({ sessionExerciseId: added.data.id, sets: 5, reps: 8 })).toMatchObject({ ok: true });
    expect(await db.sessionExercise.findUniqueOrThrow({ where: { id: added.data.id }, select: { sets: true, reps: true } }))
      .toEqual({ sets: 5, reps: 8 });

    // El paciente lo sigue viendo en el portal y por el link público.
    const portal = await loadPortalSharedExercises({ tenantId: K.tenantId, patientId: patient });
    expect(portal.map((x) => x.name)).toContain(`Ya usado USE6 ${s}`);
    const view = await resolveExerciseLink(link.data.code, IP);
    expect(view?.exerciseName).toBe(`Ya usado USE6 ${s}`);
  });
});
