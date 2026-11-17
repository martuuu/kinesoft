/**
 * CF6a · EJP-IMG (W2) · imágenes de un ejercicio propio con autor y audiencia (ADR-053; `wip-20/cf6-design-a.md` §A.4).
 *
 * Contrato (literal de C-EJP5): «`updateOwnExercise`, `archiveOwnExercise`, las 4 actions de `lib/exercise-images.ts` y
 * el `restore` de `lib/archived/own-exercise.ts` conservan `ownExerciseGateError` y suman `exerciseManageVerdict` en la
 * tx (+1 sentencia solo si el actor es Titular o Co-titular y no es el autor). Un par que no ve el ejercicio recibe
 * `notFound`; uno que lo ve y no es el autor recibe `EXERCISE_AUDIENCE_COPY.notAuthor`.» La firma de imágenes del portal
 * y del link público no cambia (C-EJP10): no se toca acá.
 *
 *   [CF6-EJP-IMG1] B no agrega, no borra, no reordena ni cambia el epígrafe de las imágenes del «Solo yo» de A: recibe
 *                  EXACTAMENTE lo mismo que con un id que no existe (`notOwn` en alta/reorden, `notFound` en
 *                  borrar/epígrafe; EJP-IMG-D1), sin tocar Storage, la base ni el audit.
 *   [CF6-EJP-IMG2] B sobre un «Todo el consultorio» de A → `notAuthor` en las 4, sin cambios; A (el autor) sí puede.
 *   [CF6-EJP-IMG3] el Titular (y el Co-titular) sobre un ejercicio de A, que sigue en el equipo → `notAuthor` en las 4,
 *                  también sobre el «Solo yo» de A (lo ven, no lo administran: D-CF6-A24).
 *   [CF6-EJP-IMG4] autor que ya no administra (quitado del equipo): el Titular agrega, cambia el epígrafe, reordena y
 *                  borra; un Profesional sigue sin poder (`notAuthor` sobre el «Todo el consultorio», `notOwn` sobre el
 *                  «Solo yo» que no ve). Un ejercicio SIN autor: el Titular sí, un Profesional no (EJP-IMG-D2).
 *
 * Red mockeada: solo el admin client de Supabase (Storage fake). Corren las actions reales con el `getActor()` real.
 * Corre igual en `test:integration` (kinesoft_app, RLS), `:owner` (BYPASSRLS = prod) y `:service`.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import {
  addPractitioner,
  createEphemeralTenant,
  ownerClient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";
import { storageFake } from "@/tests/helpers/storage-fake";
import { jpeg } from "@/tests/helpers/image-bytes";
import { EXERCISE_IMAGE_COPY } from "@/lib/exercise-images-types";
import { EXERCISE_AUDIENCE_COPY } from "@/lib/exercise-audience";

vi.mock("@/lib/supabase/admin", async () => {
  const { storageFake: fake } = await import("@/tests/helpers/storage-fake");
  return { getSupabaseAdminClient: () => fake.client() };
});

const RUN = process.env.INTEGRATION === "1";
const BUCKET = "exercise-media";

function form(exerciseId: string): FormData {
  const fd = new FormData();
  fd.set("exerciseId", exerciseId);
  fd.set("file", new File([new Uint8Array(jpeg(1080, 1350))], "paso.jpg", { type: "image/jpeg" }));
  return fd;
}

describe.skipIf(!RUN)("CF6-EJP-IMG · imágenes de un ejercicio propio con autor y audiencia", () => {
  let db: PrismaClient;
  let K: EphemeralTenant; // Titular principal = K.userId
  let A: { userId: string };
  let B: { userId: string };
  let co: { userId: string }; // Co-titular
  const act = () => import("@/lib/exercise-images");

  type Audience = "AUTHOR" | "TENANT";
  const own = async (by: string | null, audience: Audience = "TENANT") =>
    (
      await db.exercise.create({
        data: {
          slug: `cf6ejpimg-${uniqueSuffix()}`,
          name: `EJP-IMG ${uniqueSuffix()}`,
          kind: "EXERCISE",
          tenantId: K.tenantId,
          createdById: by,
          audience,
        },
        select: { id: true },
      })
    ).id;

  /** Imágenes sembradas por el owner (sin pasar por la action), con su objeto en el fake. */
  async function seed(exerciseId: string, n: number): Promise<string[]> {
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const id = `seed${uniqueSuffix().replace(/[^A-Za-z0-9]/g, "")}${i}`;
      const key = `tenants/${K.tenantId}/exercises/${exerciseId}/${id}.jpg`;
      await db.exerciseImage.create({
        data: {
          id,
          tenantId: K.tenantId,
          exerciseId,
          position: i,
          storageKey: key,
          mime: "image/jpeg",
          width: 1080,
          height: 1350,
          sizeBytes: 100,
          caption: `Paso ${i}`,
          createdByUserId: K.userId,
        },
      });
      storageFake.put(BUCKET, key, jpeg(1080, 1350), "image/jpeg");
      ids.push(id);
    }
    return ids;
  }

  const snapshot = (exerciseId: string) =>
    db.exerciseImage.findMany({
      where: { exerciseId },
      orderBy: { position: "asc" },
      select: { id: true, position: true, caption: true, storageKey: true },
    });
  const imageAudits = () =>
    db.auditEvent.count({ where: { tenantId: K.tenantId, action: { startsWith: "exercise.image." } } });
  const writes = () => storageFake.calls.filter((c) => c.op === "upload" || c.op === "remove");

  /** Las 4 actions sobre `ex` (con sus imágenes `[i0, i1]`) devuelven `expected` y no cambian nada. */
  async function expectAllRejected(
    ex: string,
    [i0, i1]: string[],
    expected: { add: string; del: string; reorder: string; caption: string }
  ) {
    const { addExerciseImage, deleteExerciseImage, reorderExerciseImages, setExerciseImageCaption } = await act();
    const before = await snapshot(ex);
    const audits = await imageAudits();
    storageFake.calls = [];
    expect(await addExerciseImage(form(ex))).toEqual({ ok: false, error: expected.add });
    expect(await deleteExerciseImage({ id: i0 })).toEqual({ ok: false, error: expected.del });
    expect(await reorderExerciseImages({ exerciseId: ex, orderedIds: [i1, i0] })).toEqual({ ok: false, error: expected.reorder });
    // Con ids que no son los actuales tampoco contesta «cambiaron»: el veredicto va antes que el conjunto.
    expect(await reorderExerciseImages({ exerciseId: ex, orderedIds: [i1] })).toEqual({ ok: false, error: expected.reorder });
    expect(await setExerciseImageCaption({ id: i0, caption: "Otro texto" })).toEqual({ ok: false, error: expected.caption });
    expect(writes()).toEqual([]);
    expect(await snapshot(ex)).toEqual(before);
    expect(await imageAudits()).toBe(audits);
  }

  beforeAll(async () => {
    db = ownerClient();
    K = await createEphemeralTenant(db);
    A = await addPractitioner(db, K);
    B = await addPractitioner(db, K);
    co = await addPractitioner(db, K);
    await db.membership.update({
      where: { userId_tenantId: { userId: co.userId, tenantId: K.tenantId } },
      data: { grantCoOwner: true },
    });
  });

  afterEach(() => storageFake.reset());

  afterAll(async () => {
    await K?.cleanup();
    await db?.$disconnect();
  });

  it("[CF6-EJP-IMG1] B no agrega, borra, reordena ni edita imágenes del «Solo yo» de A: igual que un id inexistente", async () => {
    const aPriv = await own(A.userId, "AUTHOR");
    const imgs = await seed(aPriv, 2);
    asUser(B.userId);
    const { addExerciseImage, deleteExerciseImage, reorderExerciseImages, setExerciseImageCaption } = await act();
    // Lo que responde cada action a un id que no existe: el «Solo yo» ajeno tiene que ser indistinguible.
    const missing = {
      add: await addExerciseImage(form("no-existe-ejp-img")),
      del: await deleteExerciseImage({ id: "noexisteejpimg" }),
      reorder: await reorderExerciseImages({ exerciseId: "no-existe-ejp-img", orderedIds: ["noexisteejpimg"] }),
      caption: await setExerciseImageCaption({ id: "noexisteejpimg", caption: "x" }),
    };
    expect(missing).toEqual({
      add: { ok: false, error: EXERCISE_IMAGE_COPY.notOwn },
      del: { ok: false, error: EXERCISE_IMAGE_COPY.notFound },
      reorder: { ok: false, error: EXERCISE_IMAGE_COPY.notOwn },
      caption: { ok: false, error: EXERCISE_IMAGE_COPY.notFound },
    });
    await expectAllRejected(aPriv, imgs, {
      add: EXERCISE_IMAGE_COPY.notOwn,
      del: EXERCISE_IMAGE_COPY.notFound,
      reorder: EXERCISE_IMAGE_COPY.notOwn,
      caption: EXERCISE_IMAGE_COPY.notFound,
    });
    // Los dos objetos de A siguen en Storage (B no llegó al `storageRemove`).
    expect(storageFake.keys(BUCKET)).toHaveLength(2);
  });

  it("[CF6-EJP-IMG2] B sobre un «Todo el consultorio» de A → notAuthor en las 4; A, el autor, sí puede", async () => {
    const aTen = await own(A.userId, "TENANT");
    const imgs = await seed(aTen, 2);
    asUser(B.userId);
    const notAuthor = EXERCISE_AUDIENCE_COPY.notAuthor;
    await expectAllRejected(aTen, imgs, { add: notAuthor, del: notAuthor, reorder: notAuthor, caption: notAuthor });

    asUser(A.userId);
    const { addExerciseImage, setExerciseImageCaption } = await act();
    const r = await addExerciseImage(form(aTen));
    expect(r).toMatchObject({ ok: true, data: { position: 2 } });
    expect(await setExerciseImageCaption({ id: imgs[0], caption: "Del autor" })).toMatchObject({
      ok: true,
      data: { id: imgs[0], caption: "Del autor" },
    });
  });

  it("[CF6-EJP-IMG3] Titular y Co-titular sobre un ejercicio de A (vigente) → notAuthor, también en su «Solo yo»", async () => {
    const aTen = await own(A.userId, "TENANT");
    const aPriv = await own(A.userId, "AUTHOR");
    const ten = await seed(aTen, 2);
    const priv = await seed(aPriv, 2);
    const notAuthor = EXERCISE_AUDIENCE_COPY.notAuthor;
    const all = { add: notAuthor, del: notAuthor, reorder: notAuthor, caption: notAuthor };
    for (const u of [K.userId, co.userId]) {
      asUser(u);
      await expectAllRejected(aTen, ten, all);
      await expectAllRejected(aPriv, priv, all);
    }
  });

  it("[CF6-EJP-IMG4] autor que ya no administra: el Titular gestiona las imágenes; un Profesional sigue sin poder", async () => {
    const X = await addPractitioner(db, K);
    const xTen = await own(X.userId, "TENANT");
    const xPriv = await own(X.userId, "AUTHOR");
    const noAuthor = await own(null, "TENANT");
    const ten = await seed(xTen, 2);
    const priv = await seed(xPriv, 2);
    const orphan = await seed(noAuthor, 2);
    // Quitado del equipo = archivado (CHECK `Membership_archived_check` de M34: archivedAt ⇒ disabledAt).
    const gone = new Date();
    await db.membership.update({
      where: { userId_tenantId: { userId: X.userId, tenantId: K.tenantId } },
      data: { archivedAt: gone, disabledAt: gone },
    });

    // Un Profesional no administra lo «del consultorio» (D-CF6-A12) y no ve el «Solo yo» de X.
    asUser(B.userId);
    const notAuthor = EXERCISE_AUDIENCE_COPY.notAuthor;
    await expectAllRejected(xTen, ten, { add: notAuthor, del: notAuthor, reorder: notAuthor, caption: notAuthor });
    await expectAllRejected(noAuthor, orphan, { add: notAuthor, del: notAuthor, reorder: notAuthor, caption: notAuthor });
    await expectAllRejected(xPriv, priv, {
      add: EXERCISE_IMAGE_COPY.notOwn,
      del: EXERCISE_IMAGE_COPY.notFound,
      reorder: EXERCISE_IMAGE_COPY.notOwn,
      caption: EXERCISE_IMAGE_COPY.notFound,
    });

    // El Titular (y el Co-titular) sí: lo administran ellos.
    const { addExerciseImage, deleteExerciseImage, reorderExerciseImages, setExerciseImageCaption } = await act();
    for (const [u, ex, [i0, i1]] of [
      [K.userId, xTen, ten],
      [K.userId, xPriv, priv],
      [co.userId, noAuthor, orphan],
    ] as const) {
      asUser(u);
      const added = await addExerciseImage(form(ex));
      expect(added).toMatchObject({ ok: true, data: { position: 2 } });
      if (!added.ok) return;
      expect(await setExerciseImageCaption({ id: i0, caption: "Del Titular" })).toMatchObject({ ok: true, data: { caption: "Del Titular" } });
      const order = [added.data.id, i1, i0];
      const r = await reorderExerciseImages({ exerciseId: ex, orderedIds: order });
      expect(r.ok && r.data.map((d) => d.id)).toEqual(order);
      expect(await deleteExerciseImage({ id: i1 })).toEqual({ ok: true, data: { id: i1 } });
      expect((await snapshot(ex)).map((x) => [x.id, x.position])).toEqual([
        [added.data.id, 0],
        [i0, 1],
      ]);
      const ev = await db.auditEvent.findFirst({
        where: { tenantId: K.tenantId, action: "exercise.image.delete", entityId: i1 },
        select: { actorId: true },
      });
      expect(ev?.actorId).toBe(u);
    }
  });
});
