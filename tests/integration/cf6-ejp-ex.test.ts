/**
 * CF6a · EJP-T (W1) → EJP-EX (W2) · ejercicios propios con autor y audiencia: alta «Solo yo» / «Todo el consultorio»,
 * lectura por viewer, editar y archivar solo el autor (ADR-053; `wip-20/cf6-design-a.md` §A.4 y §A.8).
 *
 * Contratos que la suite fija (literales de §A.4):
 *   - C-EJP5 · escrituras. `createExercise` acepta `audience?: "AUTHOR" | "TENANT"`, con default `"TENANT"`; `"AUTHOR"`
 *     sin `actor.userId` se rechaza. `updateOwnExercise`, `archiveOwnExercise`, las 4 actions de
 *     `lib/exercise-images.ts` y el `restore` de `lib/archived/own-exercise.ts` conservan `ownExerciseGateError` y suman
 *     `exerciseManageVerdict` en la tx (+1 sentencia solo si el actor es Titular o Co-titular y no es el autor). Un par
 *     que no ve el ejercicio recibe `notFound`; uno que lo ve y no es el autor recibe `EXERCISE_AUDIENCE_COPY.notAuthor`.
 *     `UpdateOwnExerciseInput` suma `audience?`, que entra a `data` y a `fields`; `"AUTHOR"` con `createdById` NULL se
 *     rechaza con `noAuthor`; el 23514 de `Exercise_audience_check` se mapea a ese copy. `createdById` no se actualiza
 *     nunca.
 *   - C-EJP6 · lecturas de `lib/exercises.ts`. `ExerciseRow` suma `audience`, `isMine` y `authorName` (`authorName` se
 *     llena solo cuando hay filas `AUTHOR` ajenas: +1 sentencia condicional, solo para quien ve todo). `ExerciseFilters`
 *     suma `mineOnly`. Las claves de `getExerciseCached` (`:355`) y de `loadFilterFacets` (`:375`) suman
 *     `gate.viewerKey`. `getExercise` devuelve además `audience`, `isMine`, `authorName` y `readOnlyReason`; `canEdit`
 *     exige además el veredicto de C-EJP3.
 *   - C-EJP14 · copy (`EXERCISE_AUDIENCE_COPY` de `lib/exercise-audience.ts`, EJP-K).
 *
 *   [CF6-EJP-EX1] A crea «Solo yo»: la fila nace `AUTHOR` con su autor; sin audiencia nace `TENANT`; un valor ajeno no
 *                 escribe. A se ve a sí mismo con `audience`/`isMine`.
 *   [CF6-EJP-EX2] B no ve el «Solo yo» de A en la lista, la búsqueda, el detalle por slug, las facetas ni sus favoritos.
 *                 GUARDA (`it`, no `it.fails`): la visibilidad por viewer la entrega EJP-K en W1 (C-EJP1/C-EJP2,
 *                 `gatingForActor` con el viewer) y hoy ya está verde con el árbol de W1. Ver EJP-T-D1.
 *   [CF6-EJP-EX3] Titular y Co-titular lo ven (con `audience`, `isMine: false` y `authorName`), con `canEdit` en false y
 *                 `readOnlyReason` = `notAuthor`; editar o archivar → `notAuthor` sin tocar la fila (D-CF6-A24).
 *   [CF6-EJP-EX4] B no edita ni archiva un `TENANT` de A (`notAuthor`; el detalle con `canEdit` false); el «Solo yo» de
 *                 A, que B no ve → `notFound` (no confirma que existe). Nada escribe ni audita.
 *   [CF6-EJP-EX5] el autor cambia la audiencia (ida y vuelta; `audience` en `fields` del audit; `createdById` intacto);
 *                 un propio SIN autor no pasa a «Solo yo» (`noAuthor`).
 *   [CF6-EJP-EX6] autor archivado del equipo: el Titular lo edita (`canEdit` true, `readOnlyReason` null) y el
 *                 Co-titular lo archiva; un Profesional sigue sin poder (`notAuthor`; su detalle dice `clinicOwned`).
 *                 INT-W2 (W2-REV-2): el Titular NO lo cierra (TENANT → AUTHOR → `noAuthor`, sin escribir ni auditar) y
 *                 SÍ abre un «Solo yo» del autor ausente (AUTHOR → TENANT).
 *   [CF6-EJP-EX7] dos usuarios no comparten slot de cache (detalle y facetas con `useRealUnstableCache`): la clave
 *                 lleva `viewerKey` (`"all"` / `"u:<id>"`).
 *   [CF6-EJP-EX8] [DEC-MIN] la Secretaria sigue sin crear, tampoco «Solo yo»; y no ve los «Solo yo». GUARDA (`it`):
 *                 verde desde F1 (rol) y EJP-K (visibilidad).
 *   [CF6-EJP-EX9] «Mis ejercicios» (`mineOnly`, D-CF6-A19): solo los creados por el actor (los dos valores de audiencia),
 *                 ni los del Titular ni los de un colega.
 *   [CF6-ZF1-1]   (ZA-1 = W2-REV-4, cierre Z de CF6a) `diagnosis:catalog` con `useRealUnstableCache`: B llena su slot
 *                 (`u:<B>`) con un TENANT de A sugerido por una condición; A lo pasa a «Solo yo» (o lo archiva) por la
 *                 action → el slot de B se vacía y B deja de recibir slug, nombre y grupo muscular. Antes el catálogo no
 *                 llevaba `cacheTags.exercises(tenantId)` y B lo seguía viendo hasta el TTL de 1 h: la clave separa
 *                 viewers pero no vacía el slot que el otro ya llenó.
 *
 * W2 (EJP-EX, 17-nov): dados vuelta EX1, EX3, EX4, EX5, EX6, EX7 y EX9 (`it.fails` → `it`) con `lib/exercises.ts` de
 * C-EJP5 / C-EJP6; EX2 y EX8 eran guardas `it` desde W1. Ninguna aserción se bajó.
 *
 * Decisiones de sesión (EJP-T):
 *   - EJP-T-D1: lo que ya está verde con el árbol de W1 (la visibilidad de EJP-K) va como `it` de guarda con el mismo ID:
 *     un `it.fails` que pasa es rojo, y el contrato pide que cada `it.fails` falle HOY por la razón correcta.
 *   - EJP-T-D2: `readOnlyReason` = `notAuthor` si el autor administra; `clinicOwned` para quien no administra cuando el
 *     autor ya no está (es el único lugar natural de ese copy; si EJP-EX decide otra cosa, lo cambia con su motivo).
 *
 * Símbolos REALES de `lib/exercises.ts` con el `getActor()` real; solo se mockean la sesión (`asUser`), `next/cache`
 * (integration-setup) y el admin client de Supabase (Storage fake, por las imágenes del detalle). Fixtures por el owner.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";

vi.mock("@/lib/supabase/admin", async () => {
  const { storageFake } = await import("@/tests/helpers/storage-fake");
  return { getSupabaseAdminClient: () => storageFake.client() };
});

import { storageFake } from "@/tests/helpers/storage-fake";
import {
  archiveOwnExercise,
  createExercise,
  getExercise,
  listExercises,
  loadFilterFacets,
  updateOwnExercise,
} from "@/lib/exercises";
import { loadCatalog } from "@/lib/diagnosis";
import {
  EXERCISE_EDIT_COPY,
  type ExerciseFilters,
  type ExerciseRow,
  type UpdateOwnExerciseInput,
} from "@/lib/exercises-types";
import { EXERCISE_AUDIENCE_COPY } from "@/lib/exercise-audience";
import { displayMemberName } from "@/lib/display-name";
import { useRealUnstableCache, usePassthroughUnstableCache } from "@/tests/helpers/integration-setup";
import {
  ownerClient,
  createEphemeralTenant,
  addPractitioner,
  addStaff,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";

const RUN = process.env.INTEGRATION === "1";

// Nació en W1 (EJP-T) antes que el código, con la forma de W2 suelta. Desde W2 (EJP-EX) `createExercise` y
// `UpdateOwnExerciseInput` tipan `audience` y `getExercise` devuelve los campos nuevos; `create` sigue aceptando un
// string cualquiera A PROPÓSITO, para que [CF6-EJP-EX1] mande un valor fuera del CHECK por RPC.
type Audience = "AUTHOR" | "TENANT";
type RowW2 = ExerciseRow & { audience?: string; isMine?: boolean; authorName?: string | null };
type DetailW2 = NonNullable<Awaited<ReturnType<typeof getExercise>>> & {
  audience?: string;
  isMine?: boolean;
  authorName?: string | null;
  readOnlyReason?: string | null;
};
type CreateInput = Parameters<typeof createExercise>[0];
const create = (input: Omit<CreateInput, "name" | "audience"> & { name: string; audience?: string }) =>
  createExercise(input as CreateInput);
const update = (input: Omit<UpdateOwnExerciseInput, "id" | "expectedUpdatedAt"> & {
  id: string;
  expectedUpdatedAt: string;
  audience?: Audience;
}) => updateOwnExercise(input as UpdateOwnExerciseInput);
const list = async (f: ExerciseFilters & { mineOnly?: boolean }) => (await listExercises(f as ExerciseFilters)) as RowW2[];
const detail = async (slug: string) => (await getExercise(slug)) as DetailW2 | null;

describe.skipIf(!RUN)("CF6-EJP-EX · ejercicios propios con autor y audiencia", () => {
  let db: PrismaClient;
  let K: EphemeralTenant; // Kine Consultorio: Titular = K.userId
  let A: { userId: string; practitionerId: string };
  let B: { userId: string; practitionerId: string };
  let co: { userId: string; practitionerId: string }; // Co-titular
  let sec: string; // Secretaria
  let nameA = "";
  const tagSlugs: string[] = [];
  const zf1Conditions: string[] = []; // [CF6-ZF1-1]: los links condición → ejercicio no caen con el tenant.
  const s = uniqueSuffix().replace(/[^a-z0-9]/gi, "").toLowerCase();

  /** Un propio por el owner con autor y audiencia explícitos (M37 ya está aplicada). */
  const own = async (o: { by: string | null; audience?: Audience; name?: string; archived?: boolean }) =>
    db.exercise.create({
      data: {
        slug: `cf6ejpex-${uniqueSuffix()}`,
        name: o.name ?? `EJPEX ${s} ${uniqueSuffix()}`,
        tenantId: K.tenantId,
        createdById: o.by,
        audience: o.audience ?? "TENANT",
        ...(o.archived ? { archivedAt: new Date(), archivedByUserId: o.by } : {}),
      },
    });

  const snapshot = (id: string) =>
    db.exercise.findUniqueOrThrow({
      where: { id },
      select: { name: true, cues: true, audience: true, createdById: true, archivedAt: true, updatedAt: true },
    });
  const auditCount = (id: string) => db.auditEvent.count({ where: { tenantId: K.tenantId, entityId: id } });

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
    sec = (await addStaff(db, K, "ASSISTANT")).userId;
    nameA = displayMemberName(
      (await db.userProfile.findUniqueOrThrow({ where: { id: A.userId }, select: { fullName: true } })).fullName
    );
  });

  afterEach(() => {
    usePassthroughUnstableCache();
    asUser(K.userId);
  });

  afterAll(async () => {
    storageFake.uninstallFetch();
    storageFake.reset();
    if (!db) return;
    if (zf1Conditions.length) {
      await db.conditionExerciseLink.deleteMany({ where: { conditionId: { in: zf1Conditions } } }).catch(() => {});
    }
    await K?.cleanup();
    if (tagSlugs.length) {
      await db.exerciseTag.deleteMany({ where: { tag: { slug: { in: tagSlugs } } } });
      await db.tag.deleteMany({ where: { slug: { in: tagSlugs } } });
    }
    await db.$disconnect();
  });

  // ── [CF6-EJP-EX1] alta con audiencia ────────────────────────────────────────────────────────────────────────────

  it("[CF6-EJP-EX1] A crea «Solo yo»: nace AUTHOR con su autor; sin audiencia nace TENANT; un valor ajeno no escribe", async () => {
    asUser(A.userId);
    const priv = await create({ name: `Solo yo EX1 ${s}`, audience: "AUTHOR" });
    expect(priv.ok).toBe(true);
    if (!priv.ok) return;
    expect(await db.exercise.findUniqueOrThrow({ where: { id: priv.data.id }, select: { audience: true, createdById: true } }))
      .toEqual({ audience: "AUTHOR", createdById: A.userId });

    const pub = await create({ name: `Para todos EX1 ${s}` });
    expect(pub.ok).toBe(true);
    if (pub.ok) {
      expect((await db.exercise.findUniqueOrThrow({ where: { id: pub.data.id } })).audience).toBe("TENANT");
    }

    const before = await db.exercise.count({ where: { tenantId: K.tenantId, name: { startsWith: `Raro EX1 ${s}` } } });
    const bad = await create({ name: `Raro EX1 ${s}`, audience: "OWNER" });
    expect(bad.ok).toBe(false);
    expect(await db.exercise.count({ where: { tenantId: K.tenantId, name: { startsWith: `Raro EX1 ${s}` } } })).toBe(before);

    // A se ve a sí mismo con los campos nuevos de la fila (C-EJP6).
    const mine = (await list({ kind: "all", q: `Solo yo EX1 ${s}` })).find((r) => r.id === priv.data.id);
    expect(mine).toMatchObject({ audience: "AUTHOR", isMine: true });
    const d = await detail(priv.data.slug);
    expect(d).toMatchObject({ audience: "AUTHOR", isMine: true, canEdit: true, readOnlyReason: null });
  });

  // ── [CF6-EJP-EX2] B no lo ve (guarda: verde desde EJP-K) ────────────────────────────────────────────────────────

  it("[CF6-EJP-EX2] B no ve el «Solo yo» de A: lista, búsqueda, detalle por slug, facetas ni favoritos", async () => {
    const tagSlug = `cf6ex2-${s}`;
    const tagLabel = `Musculo EX2 ${s}`;
    tagSlugs.push(tagSlug);
    const tag = await db.tag.create({ data: { slug: tagSlug, label: tagLabel, kind: "MUSCLE_GROUP" } });
    // Nace para todos (B lo marca favorito) y A lo cierra después: «Favorito que pasa a Solo yo: deja de listarse».
    const ex = await own({ by: A.userId, name: `Privado EX2 ${s}` });
    await db.exerciseTag.create({ data: { exerciseId: ex.id, tagId: tag.id } });
    await db.favorite.create({ data: { userId: B.userId, exerciseId: ex.id, tenantId: K.tenantId } });
    asUser(B.userId);
    expect((await list({ favouritesOnly: true, kind: "all" })).map((r) => r.id)).toContain(ex.id);
    await db.exercise.update({ where: { id: ex.id }, data: { audience: "AUTHOR" } });

    expect((await list({ kind: "all" })).map((r) => r.id)).not.toContain(ex.id);
    expect((await list({ kind: "all", q: `Privado EX2 ${s}` })).map((r) => r.id)).not.toContain(ex.id);
    expect((await list({ kind: "all", privateOnly: true })).map((r) => r.id)).not.toContain(ex.id);
    expect((await list({ favouritesOnly: true, kind: "all" })).map((r) => r.id)).not.toContain(ex.id);
    expect(await getExercise(ex.slug)).toBeNull();
    expect((await loadFilterFacets()).muscleGroups).not.toContain(tagLabel);

    // El autor lo sigue viendo (y vuelve a la lista de B si lo reabre).
    asUser(A.userId);
    expect((await list({ kind: "all", q: `Privado EX2 ${s}` })).map((r) => r.id)).toContain(ex.id);
    expect(await getExercise(ex.slug)).not.toBeNull();
    await db.exercise.update({ where: { id: ex.id }, data: { audience: "TENANT" } });
    asUser(B.userId);
    expect((await list({ favouritesOnly: true, kind: "all" })).map((r) => r.id)).toContain(ex.id);
  });

  // ── [CF6-EJP-EX3] Titular y Co-titular: ven todo, en solo lectura lo ajeno ─────────────────────────────────────

  it("[CF6-EJP-EX3] Titular y Co-titular ven el «Solo yo» de A con su autor, `canEdit` false y `notAuthor`", async () => {
    const ex = await own({ by: A.userId, audience: "AUTHOR", name: `Ajeno EX3 ${s}` });
    const before = await snapshot(ex.id);
    for (const [who, uid] of [
      ["Titular", K.userId],
      ["Co-titular", co.userId],
    ] as const) {
      asUser(uid);
      const row = (await list({ kind: "all", q: `Ajeno EX3 ${s}` })).find((r) => r.id === ex.id);
      expect(row, who).toMatchObject({ audience: "AUTHOR", isMine: false, authorName: nameA });
      const d = await detail(ex.slug);
      expect(d, who).toMatchObject({
        audience: "AUTHOR",
        isMine: false,
        authorName: nameA,
        canEdit: false,
        readOnlyReason: EXERCISE_AUDIENCE_COPY.notAuthor,
      });
      expect(await update({ id: ex.id, expectedUpdatedAt: before.updatedAt.toISOString(), cues: who }), who).toEqual({
        ok: false,
        error: EXERCISE_AUDIENCE_COPY.notAuthor,
      });
      expect(await archiveOwnExercise({ id: ex.id }), who).toEqual({ ok: false, error: EXERCISE_AUDIENCE_COPY.notAuthor });
    }
    expect(await snapshot(ex.id)).toEqual(before);
    expect(await auditCount(ex.id)).toBe(0);
  });

  // ── [CF6-EJP-EX4] un Profesional no administra lo ajeno ─────────────────────────────────────────────────────────

  it("[CF6-EJP-EX4] B no edita ni archiva un TENANT de A (`notAuthor`); el «Solo yo» de A → `notFound`", async () => {
    const tenantEx = await own({ by: A.userId, name: `Comun EX4 ${s}` });
    const privEx = await own({ by: A.userId, audience: "AUTHOR", name: `Privado EX4 ${s}` });
    const t0 = await snapshot(tenantEx.id);
    const p0 = await snapshot(privEx.id);
    asUser(B.userId);

    const d = await detail(tenantEx.slug);
    expect(d).toMatchObject({ audience: "TENANT", isMine: false, canEdit: false, readOnlyReason: EXERCISE_AUDIENCE_COPY.notAuthor });
    expect(await update({ id: tenantEx.id, expectedUpdatedAt: t0.updatedAt.toISOString(), name: "Pisado" })).toEqual({
      ok: false,
      error: EXERCISE_AUDIENCE_COPY.notAuthor,
    });
    expect(await archiveOwnExercise({ id: tenantEx.id })).toEqual({ ok: false, error: EXERCISE_AUDIENCE_COPY.notAuthor });

    // El que no lo ve no se entera de que existe (mismo copy que un id inventado).
    const pr = await update({ id: privEx.id, expectedUpdatedAt: p0.updatedAt.toISOString(), name: "Pisado" });
    expect(pr).toEqual({ ok: false, error: EXERCISE_EDIT_COPY.notFound });
    expect(await archiveOwnExercise({ id: privEx.id })).toEqual({ ok: false, error: EXERCISE_EDIT_COPY.notFound });
    expect(JSON.stringify(pr)).not.toContain(nameA);

    expect(await snapshot(tenantEx.id)).toEqual(t0);
    expect(await snapshot(privEx.id)).toEqual(p0);
    expect(await auditCount(tenantEx.id)).toBe(0);
    expect(await auditCount(privEx.id)).toBe(0);
  });

  // ── [CF6-EJP-EX5] el autor cambia la audiencia ──────────────────────────────────────────────────────────────────

  it("[CF6-EJP-EX5] el autor pasa a «Solo yo» y vuelve; sin autor → `noAuthor`; `createdById` no se toca", async () => {
    const ex = await own({ by: A.userId, name: `Cambia EX5 ${s}` });
    asUser(A.userId);
    const v0 = (await detail(ex.slug))!.version;
    const r1 = await update({ id: ex.id, expectedUpdatedAt: v0, audience: "AUTHOR" });
    expect(r1).toMatchObject({ ok: true });
    if (!r1.ok) return;
    expect(await snapshot(ex.id)).toMatchObject({ audience: "AUTHOR", createdById: A.userId });
    const ev = await db.auditEvent.findMany({ where: { tenantId: K.tenantId, entityId: ex.id, action: "exercise.update" } });
    expect(ev).toHaveLength(1);
    expect((ev[0].payload as { fields: string[] }).fields).toEqual(["audience"]);

    asUser(B.userId);
    expect(await getExercise(ex.slug)).toBeNull();

    asUser(A.userId);
    const r2 = await update({ id: ex.id, expectedUpdatedAt: r1.data.version, audience: "TENANT" });
    expect(r2).toMatchObject({ ok: true });
    expect(await snapshot(ex.id)).toMatchObject({ audience: "TENANT", createdById: A.userId });

    // Un propio SIN autor (los de antes de mayo, D-CF6-A10): lo administra el Titular, pero no puede ser «Solo yo».
    const orphan = await own({ by: null, name: `Sin autor EX5 ${s}` });
    asUser(K.userId);
    const o0 = await snapshot(orphan.id);
    expect(await update({ id: orphan.id, expectedUpdatedAt: o0.updatedAt.toISOString(), audience: "AUTHOR" })).toEqual({
      ok: false,
      error: EXERCISE_AUDIENCE_COPY.noAuthor,
    });
    expect(await snapshot(orphan.id)).toEqual(o0);
  });

  // ── [CF6-EJP-EX6] autor que se fue: lo administran Titular y Co-titular ────────────────────────────────────────

  it("[CF6-EJP-EX6] autor archivado: el Titular edita, el Co-titular archiva; un Profesional sigue sin poder", async () => {
    const A2 = await addPractitioner(db, K);
    const priv = await own({ by: A2.userId, audience: "AUTHOR", name: `Del consultorio EX6 ${s}` });
    const pub = await own({ by: A2.userId, name: `Comun EX6 ${s}` });
    // Quitado del equipo = archivado (CHECK `Membership_archived_check` de M34: archivedAt ⇒ disabledAt).
    const gone = new Date();
    await db.membership.update({
      where: { userId_tenantId: { userId: A2.userId, tenantId: K.tenantId } },
      data: { archivedAt: gone, disabledAt: gone },
    });

    // B no lo administra: «del consultorio» es de Titular y Co-titular (D-CF6-A12).
    asUser(B.userId);
    const b0 = await snapshot(pub.id);
    expect(await detail(pub.slug)).toMatchObject({ canEdit: false, readOnlyReason: EXERCISE_AUDIENCE_COPY.clinicOwned });
    expect(await update({ id: pub.id, expectedUpdatedAt: b0.updatedAt.toISOString(), cues: "B" })).toEqual({
      ok: false,
      error: EXERCISE_AUDIENCE_COPY.notAuthor,
    });
    expect(await snapshot(pub.id)).toEqual(b0);

    asUser(K.userId);
    const d = await detail(priv.slug);
    expect(d).toMatchObject({ canEdit: true, readOnlyReason: null, isMine: false });
    const r = await update({ id: priv.id, expectedUpdatedAt: d!.version, cues: "Por el Titular" });
    expect(r).toMatchObject({ ok: true });
    expect((await snapshot(priv.id)).cues).toBe("Por el Titular");

    // INT-W2 (W2-REV-2 / EJP-EX-H3): solo el autor cierra. El Titular no pasa a «Solo yo» lo de un autor que se fue
    // (quedaría privado de alguien ausente): `noAuthor`, sin tocar la fila ni auditar. Abrirlo sí (Bordes de §A.4).
    const pubAudits = await auditCount(pub.id);
    expect(await update({ id: pub.id, expectedUpdatedAt: b0.updatedAt.toISOString(), audience: "AUTHOR" })).toEqual({
      ok: false,
      error: EXERCISE_AUDIENCE_COPY.noAuthor,
    });
    expect(await snapshot(pub.id)).toEqual(b0);
    expect(await auditCount(pub.id)).toBe(pubAudits);
    if (!r.ok) return;
    expect(await update({ id: priv.id, expectedUpdatedAt: r.data.version, audience: "TENANT" })).toMatchObject({ ok: true });
    expect(await snapshot(priv.id)).toMatchObject({ audience: "TENANT", createdById: A2.userId });

    asUser(co.userId);
    expect(await archiveOwnExercise({ id: pub.id })).toEqual({ ok: true, data: { id: pub.id } });
  });

  // ── [CF6-EJP-EX7] cache por viewer ──────────────────────────────────────────────────────────────────────────────

  it("[CF6-EJP-EX7] dos usuarios no comparten slot de cache: detalle y facetas llevan `viewerKey`", async () => {
    const tagSlug = `cf6ex7-${s}`;
    const tagLabel = `Musculo EX7 ${s}`;
    tagSlugs.push(tagSlug);
    const tag = await db.tag.create({ data: { slug: tagSlug, label: tagLabel, kind: "MUSCLE_GROUP" } });
    const ex = await own({ by: A.userId, audience: "AUTHOR", name: `Cache EX7 ${s}` });
    await db.exerciseTag.create({ data: { exerciseId: ex.id, tagId: tag.id } });

    const { keyParts } = useRealUnstableCache();
    // El Titular llena el slot primero (ve todo).
    asUser(K.userId);
    expect(await getExercise(ex.slug)).not.toBeNull();
    expect((await loadFilterFacets()).muscleGroups).toContain(tagLabel);
    // Mismo slug, otro viewer: no puede salir del slot del Titular.
    asUser(B.userId);
    expect(await getExercise(ex.slug)).toBeNull();
    expect((await loadFilterFacets()).muscleGroups).not.toContain(tagLabel);

    const slugKeys = keyParts.filter((k) => k[0] === "exercise:slug");
    expect(slugKeys.some((k) => k.includes("all"))).toBe(true);
    expect(slugKeys.some((k) => k.includes(`u:${B.userId}`))).toBe(true);
    const facetKeys = keyParts.filter((k) => k[0] === "exercise-facets").map((k) => k.join("|"));
    expect(facetKeys.some((k) => k.includes("all"))).toBe(true);
    expect(facetKeys.some((k) => k.includes(`u:${B.userId}`))).toBe(true);
  });

  // ── [CF6-ZF1-1] diagnosis:catalog se vacía cuando el autor cierra o archiva (ZA-1) ──────────────────────────────

  it("[CF6-ZF1-1] diagnosis:catalog: cerrar o archivar un propio vacía el slot que B ya llenó (cache real)", async () => {
    const mark = `zf1cat${s}`;
    const pub = await db.exercise.create({
      data: {
        slug: `cf6zf1-${uniqueSuffix()}`, name: `${mark} cerrar`, muscleGroups: `${mark}mg`,
        tenantId: K.tenantId, createdById: A.userId, audience: "TENANT",
      },
    });
    const arc = await own({ by: A.userId, name: `${mark} archivar` });
    const cond = await db.condition.create({ data: { slug: `cf6zf1-cond-${uniqueSuffix()}`, name: `ZF1 ${s}`, tenantId: K.tenantId } });
    zf1Conditions.push(cond.id);
    await db.conditionExerciseLink.createMany({
      data: [pub.id, arc.id].map((exerciseId) => ({ conditionId: cond.id, exerciseId, relation: "DIRECT" as const })),
    });

    const { keyParts } = useRealUnstableCache();
    asUser(B.userId);
    const before = JSON.stringify(await loadCatalog());
    // Control: los dos son «Todo el consultorio», B los recibe y llena SU slot.
    expect(before).toContain(`${mark} cerrar`);
    expect(before).toContain(`${mark}mg`);
    expect(before).toContain(`${mark} archivar`);
    expect(keyParts.some((k) => k[0] === "diagnosis:catalog" && k.includes(`u:${B.userId}`))).toBe(true);

    asUser(A.userId);
    const cur = await snapshot(pub.id);
    expect(await update({ id: pub.id, expectedUpdatedAt: cur.updatedAt.toISOString(), audience: "AUTHOR" })).toMatchObject({ ok: true });
    expect(await archiveOwnExercise({ id: arc.id })).toEqual({ ok: true, data: { id: arc.id } });

    asUser(B.userId);
    const after = JSON.stringify(await loadCatalog());
    expect(after).not.toContain(mark);
    // Control: el autor sigue viendo su «Solo yo» por el catálogo (el archivado, no).
    asUser(A.userId);
    const mine = JSON.stringify(await loadCatalog());
    expect(mine).toContain(`${mark} cerrar`);
    expect(mine).not.toContain(`${mark} archivar`);
  });

  // ── [CF6-EJP-EX8] [DEC-MIN] la Secretaria (guarda) ─────────────────────────────────────────────────────────────

  it("[CF6-EJP-EX8] [DEC-MIN] la Secretaria no crea (tampoco «Solo yo») y no ve los «Solo yo»", async () => {
    const ex = await own({ by: A.userId, audience: "AUTHOR", name: `Privado EX8 ${s}` });
    asUser(sec);
    const r = await create({ name: `Secretaria EX8 ${s}`, audience: "AUTHOR" });
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/Titular o un profesional/) });
    expect(await db.exercise.count({ where: { tenantId: K.tenantId, name: `Secretaria EX8 ${s}` } })).toBe(0);
    expect((await list({ kind: "all", q: `Privado EX8 ${s}` })).map((x) => x.id)).not.toContain(ex.id);
    expect(await getExercise(ex.slug)).toBeNull();
  });

  // ── [CF6-EJP-EX9] «Mis ejercicios» ──────────────────────────────────────────────────────────────────────────────

  it("[CF6-EJP-EX9] `mineOnly`: solo los creados por el actor (Solo yo y Todo el consultorio)", async () => {
    const aPriv = await own({ by: A.userId, audience: "AUTHOR", name: `Mio EX9 priv ${s}` });
    const aPub = await own({ by: A.userId, name: `Mio EX9 pub ${s}` });
    const tit = await own({ by: K.userId, name: `Mio EX9 tit ${s}` });
    const none = await own({ by: null, name: `Mio EX9 none ${s}` });

    asUser(A.userId);
    const mineA = (await list({ kind: "all", mineOnly: true, q: `Mio EX9` })).map((r) => r.id);
    expect(mineA.sort()).toEqual([aPriv.id, aPub.id].sort());

    asUser(B.userId);
    expect(await list({ kind: "all", mineOnly: true, q: `Mio EX9` })).toEqual([]);

    // El Titular ve todo, pero «Mis ejercicios» son solo los suyos.
    asUser(K.userId);
    expect((await list({ kind: "all", mineOnly: true, q: `Mio EX9` })).map((r) => r.id)).toEqual([tit.id]);
    // «Del consultorio» (`privateOnly`) sigue trayendo todos los propios que ve.
    expect((await list({ kind: "all", privateOnly: true, q: `Mio EX9` })).map((r) => r.id).sort()).toEqual(
      [aPriv.id, aPub.id, tit.id, none.id].sort()
    );
  });
});
