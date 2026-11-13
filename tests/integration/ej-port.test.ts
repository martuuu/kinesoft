/**
 * F1 · EJ-PORT (W1) · galería completa y peso/descanso en «Ejercicios» del portal (C-EJ1, C-EJ4, C-EJ5, C-EJ11).
 *
 * Símbolos REALES: `loadPortalExercises` y `loadPortalSharedExercises` de `lib/portal-exercises-internal.ts` (canal
 * service) con el firmador real de propios (`lib/exercise-images-internal.ts`, firma por id de imagen + tenant) y el de
 * globales (`signExerciseMedia`). Se mockea solo la RED de Storage (`storageSign`): en integración el admin client es
 * null y la firma daría `unconfigured`; el mock deja ver qué clave y con qué TTL se pidió. Corre en los 3 roles.
 *
 *   [EJ-PORT1] plan · ejercicio PROPIO: todas sus `ExerciseImage` en orden de `position`, firmadas a 600 s, con medidas
 *              y epígrafe; el YouTube va aparte (`media`); las imágenes de OTRO ejercicio no se cuelan.
 *   [EJ-PORT2] plan · ejercicio GLOBAL: todas sus `ExerciseMedia` de imagen (IMAGE/GIF) en orden (sin `take: 1`), y
 *              el primer VIDEO/YOUTUBE como `media` aunque haya imágenes antes.
 *   [EJ-PORT3] compartidos: peso y descanso del compartido en el DTO del portal, galería del propio; revocado no sale.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";

vi.mock("@/lib/storage-internal", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/storage-internal")>();
  return {
    ...actual,
    storageSign: vi.fn(async (bucket: string, key: string, ttl: number) => ({
      ok: true as const,
      data: `https://storage.test/${bucket}/${key}?ttl=${ttl}`,
    })),
  };
});

import { loadPortalExercises, loadPortalSharedExercises } from "@/lib/portal-exercises-internal";
import {
  ownerClient,
  createEphemeralTenant,
  addPatient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const YT = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const YT_EMBED = "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ";

describe.skipIf(!RUN)("EJ-PORT · galería y prescripción en el portal", () => {
  let db: PrismaClient;
  let K: EphemeralTenant;
  const globals: string[] = [];

  beforeAll(async () => {
    db = ownerClient();
    K = await createEphemeralTenant(db, { saasPlan: "CONSULTORIO" });
  });
  afterAll(async () => {
    await K?.cleanup();
    if (globals.length) await db.exercise.deleteMany({ where: { id: { in: globals } } });
    await db?.$disconnect();
  });

  const exercise = async (data: { name: string; tenantId: string | null; videoUrl?: string }) => {
    const ex = await db.exercise.create({
      data: { slug: `ejport-${uniqueSuffix()}`, ...data },
    });
    if (data.tenantId === null) globals.push(ex.id);
    return ex.id;
  };
  /** Fila de `ExerciseImage` como la deja EJ-IMG (la clave la arma el server: `tenants/<t>/exercises/<e>/<id>.jpg`). */
  const image = async (exerciseId: string, position: number, caption: string | null, w = 1080, h = 1350) => {
    const id = `img${uniqueSuffix().replace(/[^a-z0-9]/gi, "")}${position}`;
    await db.exerciseImage.create({
      data: {
        id,
        tenantId: K.tenantId,
        exerciseId,
        position,
        storageKey: `tenants/${K.tenantId}/exercises/${exerciseId}/${id}.jpg`,
        mime: "image/jpeg",
        width: w,
        height: h,
        sizeBytes: 123_456,
        caption,
        createdByUserId: K.userId,
      },
    });
    return id;
  };
  const planWith = async (patientId: string, exerciseIds: string[]) => {
    const programId = (
      await db.treatmentProgram.create({
        data: {
          tenantId: K.tenantId,
          patientId,
          title: "Plan F1",
          startDate: new Date(),
          status: "ACTIVE",
          schedule: { v: 1 },
        },
      })
    ).id;
    const s = await db.session.create({
      data: {
        programId,
        practitionerId: K.practitionerId,
        index: 1,
        scheduledFor: new Date(Date.UTC(2026, 10, 14, 13, 0)),
      },
    });
    for (const [order, exerciseId] of exerciseIds.entries()) {
      await db.sessionExercise.create({
        data: { sessionId: s.id, exerciseId, order, sets: 3, reps: 10 },
      });
    }
  };
  const signed = (key: string) => `https://storage.test/exercise-media/${key}?ttl=600`;

  it("[EJ-PORT1] plan · propio: galería completa en orden, firmada a 600 s, video aparte y sin imágenes ajenas", async () => {
    const patientId = await addPatient(db, K);
    const ex = await exercise({
      name: "Sentadilla búlgara",
      tenantId: K.tenantId,
      videoUrl: YT,
    });
    const other = await exercise({ name: "Otro propio", tenantId: K.tenantId });
    // Se insertan desordenadas: el portal ordena por `position`, no por alta.
    const i2 = await image(ex, 2, null);
    const i0 = await image(ex, 0, "Paso 1: pie atrás en el banco");
    const i1 = await image(ex, 1, "Paso 2: bajá", 960, 1200);
    const foreign = await image(other, 0, "No es de este ejercicio");
    await planWith(patientId, [ex]);

    const dto = await loadPortalExercises({ tenantId: K.tenantId, patientId });
    const e = dto?.sessions[0].exercises[0];
    expect(e?.name).toBe("Sentadilla búlgara");
    const key = (id: string) => `tenants/${K.tenantId}/exercises/${ex}/${id}.jpg`;
    expect(e?.gallery).toEqual([
      {
        url: signed(key(i0)),
        width: 1080,
        height: 1350,
        caption: "Paso 1: pie atrás en el banco",
      },
      {
        url: signed(key(i1)),
        width: 960,
        height: 1200,
        caption: "Paso 2: bajá",
      },
      { url: signed(key(i2)), width: 1080, height: 1350, caption: null },
    ]);
    // El video va aparte, debajo de la galería (C-EJ11): `media` es solo el video desde F1.
    expect(e?.media).toEqual({ kind: "youtube", url: YT_EMBED });
    // Nada de la imagen de otro ejercicio, ni ids de imagen fuera de la URL firmada.
    expect(JSON.stringify(dto)).not.toContain(foreign);
    for (const g of e?.gallery ?? []) expect(Object.keys(g).sort()).toEqual(["caption", "height", "url", "width"]);
  });

  it("[EJ-PORT2] plan · global: todas las imágenes de ExerciseMedia en orden y el primer video aparte", async () => {
    const patientId = await addPatient(db, K);
    const g = await exercise({
      name: `Global F1 ${uniqueSuffix()}`,
      tenantId: null,
    });
    await db.exerciseMedia.createMany({
      data: [
        {
          exerciseId: g,
          type: "IMAGE",
          url: "global/f1/b.jpg",
          order: 2,
          caption: "Final",
        },
        { exerciseId: g, type: "VIDEO", url: "global/f1/v.mp4", order: 1 },
        {
          exerciseId: g,
          type: "IMAGE",
          url: "global/f1/a.jpg",
          order: 0,
          caption: "Inicio",
        },
        { exerciseId: g, type: "GIF", url: "global/f1/c.gif", order: 3 },
        { exerciseId: g, type: "YOUTUBE", url: YT, order: 4 },
      ],
    });
    await planWith(patientId, [g]);

    const e = (await loadPortalExercises({ tenantId: K.tenantId, patientId }))?.sessions[0].exercises[0];
    expect(e?.gallery.map((x) => [x.url, x.caption])).toEqual([
      [signed("global/f1/a.jpg"), "Inicio"],
      [signed("global/f1/b.jpg"), "Final"],
      [signed("global/f1/c.gif"), null],
    ]);
    // ExerciseMedia no guarda medidas: el portal las da como el 4:5 nominal del marco (PORTAL_NOMINAL_GALLERY_SIZE).
    for (const x of e?.gallery ?? []) expect([x.width, x.height]).toEqual([1080, 1350]);
    // `media` = el primer VIDEO/YOUTUBE por orden, aunque la primera media sea una imagen (que ya está en la galería).
    expect(e?.media).toEqual({ kind: "video", url: signed("global/f1/v.mp4") });
  });

  it("[EJ-PORT3] compartidos: peso y descanso en el DTO, galería del propio, revocado afuera", async () => {
    const patientId = await addPatient(db, K);
    const ex = await exercise({
      name: "Remo con mancuerna",
      tenantId: K.tenantId,
    });
    const plain = await exercise({
      name: "Sin foto",
      tenantId: K.tenantId,
      videoUrl: YT,
    });
    const gone = await exercise({ name: "Revocado", tenantId: K.tenantId });
    const i0 = await image(ex, 0, null);
    const i1 = await image(ex, 1, "Subí el codo");
    const live = await db.patientExerciseShare.create({
      data: {
        tenantId: K.tenantId,
        patientId,
        exerciseId: ex,
        sharedByUserId: K.userId,
        sets: 3,
        reps: 12,
        weightGrams: 2500,
        restSeconds: 90,
      },
    });
    const noRx = await db.patientExerciseShare.create({
      data: {
        tenantId: K.tenantId,
        patientId,
        exerciseId: plain,
        sharedByUserId: K.userId,
      },
    });
    const revoked = await db.patientExerciseShare.create({
      data: {
        tenantId: K.tenantId,
        patientId,
        exerciseId: gone,
        sharedByUserId: K.userId,
        weightGrams: 1000,
      },
    });
    await db.$executeRaw`UPDATE "PatientExerciseShare" SET "revokedAt" = GREATEST(now(), "sharedAt"),
      "revokedByUserId" = ${K.userId}, "updatedAt" = GREATEST(now(), "sharedAt") WHERE id = ${revoked.id}`;

    const out = await loadPortalSharedExercises({
      tenantId: K.tenantId,
      patientId,
    });
    expect(out.map((x) => x.id).sort()).toEqual([live.id, noRx.id].sort());
    const a = out.find((x) => x.id === live.id)!;
    expect(a).toMatchObject({
      sets: 3,
      reps: 12,
      weightGrams: 2500,
      restSeconds: 90,
    });
    const key = (id: string) => `tenants/${K.tenantId}/exercises/${ex}/${id}.jpg`;
    expect(a.gallery).toEqual([
      { url: signed(key(i0)), width: 1080, height: 1350, caption: null },
      {
        url: signed(key(i1)),
        width: 1080,
        height: 1350,
        caption: "Subí el codo",
      },
    ]);
    expect(a.media).toBeNull();
    const b = out.find((x) => x.id === noRx.id)!;
    expect(b).toMatchObject({
      weightGrams: null,
      restSeconds: null,
      gallery: [],
    });
    expect(b.media).toEqual({ kind: "youtube", url: YT_EMBED });
    // El código del link público (si lo hubiera) no viaja al portal: no está en la allow-list.
    for (const dto of out) expect(Object.keys(dto)).not.toContain("publicCode");
  });
});
