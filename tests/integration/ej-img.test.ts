/**
 * F1 EJ-IMG (W1; `wip-20/bc-design-f1.md` C-EJ2, C-EJ3, C-EJ4, C-EJ12): imágenes 4:5 de los ejercicios PROPIOS.
 *
 * Red mockeada (C14): solo el admin client de Supabase (`tests/helpers/storage-fake.ts`). Corren de verdad las actions
 * de `lib/exercise-images.ts` y el firmador de `lib/exercise-images-internal.ts`, con el `getActor()` real contra
 * Postgres. Corre igual en `test:integration` (kinesoft_app, RLS), `:owner` (BYPASSRLS = prod) y `:service`.
 * [EJ-IMG5b] además hace fallar el audit de la tx (dependencia, no la función bajo test) para probar la compensación.
 *
 *   [EJ-IMG1]  magic bytes: un JPEG 4:5 real entra (clave del server, sin EXIF, audit con ids); PNG/SVG/WEBP con
 *              `type` mentido, o > 1,5 MB, se rechazan SIN subir nada. ZA-2: un PNG legítimo también (solo JPEG).
 *   [EJ-IMG2]  proporción: |w·5 − h·4| ≤ 5 y ancho 480-2160; fuera de eso se rechaza sin subir.
 *   [EJ-IMG3]  el 11.º: con 10 imágenes se rechaza ANTES de subir (pre-conteo).
 *   [EJ-IMG4]  dos altas concurrentes sobre 9 dejan 10 exactas: el lock + re-conteo deja entrar una y la otra
 *              compensa su objeto (Storage termina con uno solo nuevo).
 *   [EJ-IMG5]  compensación: si el ejercicio se archiva mientras espera el lock, o la tx falla, el objeto se borra.
 *   [EJ-IMG6]  borrar con Storage caído deja la fila y el objeto; con Storage bien borra los dos y compacta posiciones.
 *   [EJ-IMG7]  reorden: ids de otro ejercicio / otro consultorio / de menos → «Actualizá la página» sin cambios; una
 *              permuta válida commitea (único diferido) y se audita.
 *   [EJ-IMG8]  permisos (D-EJ-1): Secretaria y Administrador/a no; profesional y co-titular sí; ejercicio global, de otro
 *              consultorio o sin el módulo `ejercicios` → rechazo sin subir.
 *   [EJ-IMG9]  solo lectura: las cuatro actions devuelven el copy del modo lectura sin tocar Storage ni la base.
 *   [EJ-IMG10] firma por id (C-EJ4): TTL 3600 staff / 600 portal y link, id de otro consultorio → null, lista en orden
 *              de posición; epígrafe (trim, vacío = NULL, ≤ 140, audit sin texto).
 *   [EJ-IMG11] rate limit: 60 subidas cada 10 min por usuario; la 61.ª se corta antes de leer el archivo.
 *
 * DEC-OGU (decisión 6 de Martin, 13-nov: vista previa con foto siempre; enmienda de C-EJ8): miniatura OG (`og`).
 *   [DEC-OGU4] con `og` válido (JPEG 1200×630 ≤ 200 KiB) se guardan los dos objetos: la miniatura en `ogKeyFor(clave)`,
 *              sin metadatos; sin `og` (cliente viejo) todo sigue como antes (un solo objeto).
 *   [DEC-OGU5] `og` inválido (medida, tipo, magic bytes, peso, vacío o texto) → rechazo SIN subir nada.
 *   [DEC-OGU6] compensación: tx que falla, ejercicio archivado o Storage caído → no queda ninguno de los dos objetos.
 *   [DEC-OGU7] borrar la foto borra también su miniatura (Storage caído: quedan las dos y la fila).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import {
  addPractitioner,
  addStaff,
  createEphemeralTenant,
  ownerClient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";
import { storageFake } from "@/tests/helpers/storage-fake";
import { jpeg, pngFile } from "@/tests/helpers/image-bytes";
import { waitForAdvisoryWaiter } from "@/tests/helpers/advisory-wait";
import { READ_ONLY_MESSAGE } from "@/lib/tenant-access";
import { EXERCISE_IMAGE_COPY, EXERCISE_IMAGE_OG, ogKeyFor } from "@/lib/exercise-images-types";

vi.mock("@/lib/supabase/admin", async () => {
  const { storageFake: fake } = await import("@/tests/helpers/storage-fake");
  return { getSupabaseAdminClient: () => fake.client() };
});

// [EJ-IMG5b]: el audit de la tx falla a pedido (simula cualquier error de la base DESPUÉS del upload). Por defecto
// llama al real.
const auditFault = vi.hoisted(() => ({ on: false }));
vi.mock("@/lib/audit", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/audit")>();
  return {
    ...real,
    auditInTx: async (...args: Parameters<typeof real.auditInTx>) => {
      if (auditFault.on) throw new Error("boom de la base");
      return real.auditInTx(...args);
    },
  };
});

const RUN = process.env.INTEGRATION === "1";
const BUCKET = "exercise-media";
const enc = (s: string) => new TextEncoder().encode(s);
const FORBIDDEN = "Las imágenes de los ejercicios propios las cargan el Titular y los profesionales.";

/** JPEG `jpeg(w,h)` con un APP1 EXIF (GPS de mentira) entre SOI y APP0: el server tiene que sacarlo. */
function jpegWithExif(w: number, h: number): Uint8Array {
  const base = jpeg(w, h);
  const payload = enc("Exif\0\0GPS-LAT=-34.6037");
  const app1 = new Uint8Array(4 + payload.length);
  app1.set([0xff, 0xe1, ((payload.length + 2) >> 8) & 0xff, (payload.length + 2) & 0xff]);
  app1.set(payload, 4);
  const out = new Uint8Array(base.length + app1.length);
  out.set(base.subarray(0, 2), 0);
  out.set(app1, 2);
  out.set(base.subarray(2), 2 + app1.length);
  return out;
}

function form(exerciseId: string, bytes: Uint8Array, type = "image/jpeg", caption?: string): FormData {
  const fd = new FormData();
  fd.set("exerciseId", exerciseId);
  if (caption !== undefined) fd.set("caption", caption);
  fd.set("file", new File([new Uint8Array(bytes)], "paso.jpg", { type }));
  return fd;
}

const uploads = () => storageFake.calls.filter((c) => c.op === "upload");

/** DEC-OGU: el mismo FormData con la miniatura OG (`og`). `og` string = un campo de texto con ese nombre (RPC). */
function formWithOg(exerciseId: string, og: Uint8Array | string, ogType = "image/jpeg"): FormData {
  const fd = form(exerciseId, jpeg(1080, 1350));
  fd.set(EXERCISE_IMAGE_OG.formField, typeof og === "string" ? og : new File([new Uint8Array(og)], "og.jpg", { type: ogType }));
  return fd;
}

describe.skipIf(!RUN)("[EJ-IMG] imágenes 4:5 de ejercicios propios", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let B: EphemeralTenant;
  let G: EphemeralTenant; // vertical General: sin el módulo `ejercicios`
  let pro: { userId: string };
  let coOwner: { userId: string };
  let secretaria: { userId: string };
  let admin: { userId: string };
  let exGlobal: string;
  const created: string[] = [];
  const act = () => import("@/lib/exercise-images");
  const internal = () => import("@/lib/exercise-images-internal");

  async function newExercise(tenantId: string | null, createdById: string | null = null): Promise<string> {
    const s = uniqueSuffix();
    const ex = await db.exercise.create({
      data: { slug: `ej-img-${s}`, name: `Ejercicio EJ-IMG ${s}`, kind: "EXERCISE", tenantId, createdById },
      select: { id: true },
    });
    if (tenantId === null) created.push(ex.id);
    return ex.id;
  }

  /** Imágenes sembradas por el owner (sin pasar por la action) con objetos en el fake. */
  async function seed(t: EphemeralTenant, exerciseId: string, n: number): Promise<string[]> {
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const id = `seed${uniqueSuffix().replace(/[^A-Za-z0-9]/g, "")}${i}`;
      const key = `tenants/${t.tenantId}/exercises/${exerciseId}/${id}.jpg`;
      await db.exerciseImage.create({
        data: {
          id,
          tenantId: t.tenantId,
          exerciseId,
          position: i,
          storageKey: key,
          mime: "image/jpeg",
          width: 1080,
          height: 1350,
          sizeBytes: 100,
          createdByUserId: t.userId,
        },
      });
      storageFake.put(BUCKET, key, jpeg(1080, 1350), "image/jpeg");
      ids.push(id);
    }
    return ids;
  }

  const rows = (exerciseId: string) =>
    db.exerciseImage.findMany({ where: { exerciseId }, orderBy: { position: "asc" } });

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db);
    B = await createEphemeralTenant(db);
    G = await createEphemeralTenant(db, { vertical: "GENERAL" });
    pro = await addPractitioner(db, A, "PRACTITIONER");
    coOwner = await addPractitioner(db, A, "PRACTITIONER");
    await db.membership.update({
      where: { userId_tenantId: { userId: coOwner.userId, tenantId: A.tenantId } },
      data: { grantCoOwner: true },
    });
    secretaria = await addStaff(db, A, "ASSISTANT", { grantSettings: true });
    admin = await addStaff(db, A, "ADMIN", { grantSettings: true });
    exGlobal = await newExercise(null);
  });

  afterAll(async () => {
    await A?.cleanup();
    await B?.cleanup();
    await G?.cleanup();
    if (created.length) await db.exercise.deleteMany({ where: { id: { in: created } } });
    await db?.$disconnect();
  });

  beforeEach(() => {
    auditFault.on = false;
  });
  afterEach(() => storageFake.reset());

  it("[EJ-IMG1] un JPEG 4:5 entra: clave del server, sin EXIF, primera posición y audit solo con ids", async () => {
    const ex = await newExercise(A.tenantId);
    asUser(A.userId);
    const { addExerciseImage } = await act();
    const r = await addExerciseImage(form(ex, jpegWithExif(1080, 1350), "image/jpeg", "  Paso   1: subí  "));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const [row] = await rows(ex);
    expect(row).toMatchObject({
      id: r.data.id,
      tenantId: A.tenantId,
      position: 0,
      mime: "image/jpeg",
      width: 1080,
      height: 1350,
      caption: "Paso 1: subí",
      createdByUserId: A.userId,
    });
    expect(row.storageKey).toBe(`tenants/${A.tenantId}/exercises/${ex}/${row.id}.jpg`);
    const obj = storageFake.get(BUCKET, row.storageKey)!;
    expect(obj.contentType).toBe("image/jpeg");
    expect(new TextDecoder().decode(obj.bytes)).not.toContain("GPS-LAT");
    expect(row.sizeBytes).toBe(obj.bytes.length);
    expect(r.data).toEqual({ id: row.id, url: expect.stringContaining("ttl=3600"), width: 1080, height: 1350, caption: "Paso 1: subí", position: 0 });
    expect(r.data.url).not.toContain("..");
    const evs = await db.auditEvent.findMany({ where: { tenantId: A.tenantId, action: "exercise.image.add", entityId: row.id } });
    expect(evs).toHaveLength(1);
    expect(evs[0].payload).toEqual({ exerciseId: ex, position: 0 });
  });

  it.each([
    ["PNG con type JPEG", pngFile(1080, 1350), "image/jpeg", "El archivo no es lo que dice ser."],
    ["JPEG con type PNG", jpeg(1080, 1350), "image/png", "El archivo no es lo que dice ser."],
    ["SVG con type JPEG", enc('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), "image/jpeg", "El archivo no es lo que dice ser."],
    ["WEBP", (() => { const b = new Uint8Array(40); b.set(enc("RIFF")); b.set(enc("WEBPVP8 "), 8); return b; })(), "image/webp", EXERCISE_IMAGE_COPY.badType],
    ["más de 1,5 MB", (() => { const b = new Uint8Array(1_572_865); b.set(jpeg(1080, 1350)); return b; })(), "image/jpeg", EXERCISE_IMAGE_COPY.tooBig],
    ["JPEG cortado (sin EOI)", jpeg(1080, 1350).subarray(0, 30), "image/jpeg", "El archivo no es lo que dice ser."],
  ])("[EJ-IMG1] %s → rechazo sin subir", async (_n, bytes, type, error) => {
    const ex = await newExercise(A.tenantId);
    asUser(A.userId);
    const { addExerciseImage } = await act();
    expect(await addExerciseImage(form(ex, bytes, type))).toEqual({ ok: false, error });
    expect(storageFake.calls).toEqual([]);
    expect(await rows(ex)).toHaveLength(0);
  });

  it("[EJ-IMG1] ZA-2: un PNG 4:5 declarado como PNG se rechaza (el recorte siempre manda JPEG; la clave es .jpg)", async () => {
    // W1-REV-7 / EJ-IMG-H3: antes entraba y quedaba un `.jpg` con Content-Type PNG (1,5 MB sin pérdida, OG más pesada).
    const ex = await newExercise(A.tenantId);
    asUser(A.userId);
    const { addExerciseImage } = await act();
    expect(await addExerciseImage(form(ex, pngFile(1080, 1350), "image/png"))).toEqual({
      ok: false,
      error: EXERCISE_IMAGE_COPY.badType,
    });
    // Y sin type (algunos navegadores no lo mandan): mandan los bytes, que son PNG.
    expect(await addExerciseImage(form(ex, pngFile(1080, 1350), ""))).toEqual({ ok: false, error: EXERCISE_IMAGE_COPY.badType });
    expect(storageFake.calls).toEqual([]);
    expect(await rows(ex)).toHaveLength(0);
  });

  it.each([
    ["cuadrada 1080×1080", 1080, 1080, false],
    ["vertical 9:16", 1080, 1920, false],
    ["horizontal 5:4", 1350, 1080, false],
    ["más chica que 480", 400, 500, false],
    ["más ancha que 2160", 2400, 3000, false],
    ["fuera de tolerancia 1082×1350", 1082, 1350, false],
    ["en el borde de la tolerancia 1081×1350", 1081, 1350, true],
    ["mínima 480×600", 480, 600, true],
    ["máxima 2160×2700", 2160, 2700, true],
  ])("[EJ-IMG2] proporción: %s", async (_n, w, h, ok) => {
    const ex = await newExercise(A.tenantId);
    asUser(A.userId);
    const { addExerciseImage } = await act();
    const r = await addExerciseImage(form(ex, jpeg(w, h)));
    if (ok) {
      expect(r.ok).toBe(true);
      expect(await rows(ex)).toHaveLength(1);
    } else {
      expect(r).toEqual({ ok: false, error: EXERCISE_IMAGE_COPY.badAspect });
      expect(storageFake.calls).toEqual([]);
      expect(await rows(ex)).toHaveLength(0);
    }
  });

  it("[EJ-IMG3] con 10 imágenes la 11.ª se rechaza ANTES de subir", async () => {
    const ex = await newExercise(A.tenantId);
    await seed(A, ex, 10);
    storageFake.calls = [];
    asUser(A.userId);
    const { addExerciseImage } = await act();
    expect(await addExerciseImage(form(ex, jpeg(1080, 1350)))).toEqual({ ok: false, error: EXERCISE_IMAGE_COPY.full });
    expect(uploads()).toHaveLength(0);
    expect(await rows(ex)).toHaveLength(10);
  });

  it("[EJ-IMG4] dos altas concurrentes sobre 9 dejan exactamente 10; la perdedora borra su objeto", async () => {
    const ex = await newExercise(A.tenantId);
    await seed(A, ex, 9);
    const before = new Set(storageFake.keys(BUCKET));
    storageFake.calls = [];
    asUser(A.userId);
    const { addExerciseImage } = await act();
    const { exerciseImageLockKey } = await internal();
    // Se retiene el lock para que las dos lleguen a esperarlo DESPUÉS de subir (si no, la carrera no se probó).
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const holder = db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${exerciseImageLockKey(ex)}, 0))`;
        await gate;
      },
      { timeout: 20_000 }
    );
    const both = Promise.all([addExerciseImage(form(ex, jpeg(1080, 1350))), addExerciseImage(form(ex, jpeg(1080, 1350)))]);
    try {
      await waitForAdvisoryWaiter(db, exerciseImageLockKey(ex), { minWaiters: 2, timeoutMs: 10_000 });
      expect(uploads()).toHaveLength(2);
    } finally {
      release();
      await holder;
    }
    const res = await both;
    expect(res.filter((r) => r.ok)).toHaveLength(1);
    expect(res.filter((r) => !r.ok)).toEqual([{ ok: false, error: EXERCISE_IMAGE_COPY.full }]);
    const after = await rows(ex);
    expect(after.map((r) => r.position)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const added = storageFake.keys(BUCKET).filter((k) => !before.has(k));
    expect(added).toEqual([after[9].storageKey]);
    expect(storageFake.calls.filter((c) => c.op === "remove")).toHaveLength(1);
  });

  it("[EJ-IMG5] el ejercicio se archiva mientras la subida espera el lock → objeto compensado, sin fila", async () => {
    const ex = await newExercise(A.tenantId);
    asUser(A.userId);
    const { addExerciseImage } = await act();
    const { exerciseImageLockKey } = await internal();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const holder = db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${exerciseImageLockKey(ex)}, 0))`;
        await gate;
        await tx.exercise.update({ where: { id: ex }, data: { archivedAt: new Date() } });
      },
      { timeout: 20_000 }
    );
    const p = addExerciseImage(form(ex, jpeg(1080, 1350)));
    try {
      await waitForAdvisoryWaiter(db, exerciseImageLockKey(ex), { timeoutMs: 10_000 });
      expect(uploads()).toHaveLength(1);
    } finally {
      release();
      await holder;
    }
    expect(await p).toEqual({ ok: false, error: EXERCISE_IMAGE_COPY.notOwn });
    expect(await rows(ex)).toHaveLength(0);
    expect(storageFake.keys(BUCKET)).toEqual([]);
    const up = uploads()[0].args[0];
    expect(storageFake.calls.find((c) => c.op === "remove")?.args).toEqual([[up]]);
  });

  it("[EJ-IMG5] la tx falla después del upload → objeto compensado, sin fila ni audit", async () => {
    const ex = await newExercise(A.tenantId);
    asUser(A.userId);
    const { addExerciseImage } = await act();
    auditFault.on = true;
    expect(await addExerciseImage(form(ex, jpeg(1080, 1350)))).toEqual({ ok: false, error: EXERCISE_IMAGE_COPY.storageFailed });
    auditFault.on = false;
    expect(uploads()).toHaveLength(1);
    expect(storageFake.keys(BUCKET)).toEqual([]);
    expect(await rows(ex)).toHaveLength(0);
  });

  it("[EJ-IMG5] Storage caído al subir → error claro, sin fila", async () => {
    const ex = await newExercise(A.tenantId);
    asUser(A.userId);
    const { addExerciseImage } = await act();
    storageFake.failOps.add("upload");
    expect(await addExerciseImage(form(ex, jpeg(1080, 1350)))).toEqual({ ok: false, error: EXERCISE_IMAGE_COPY.storageFailed });
    expect(await rows(ex)).toHaveLength(0);
  });

  it("[EJ-IMG6] borrar con Storage caído deja fila y objeto; con Storage bien borra los dos y compacta", async () => {
    const ex = await newExercise(A.tenantId, pro.userId);
    const [i0, i1, i2] = await seed(A, ex, 3);
    asUser(pro.userId);
    const { deleteExerciseImage } = await act();
    storageFake.failOps.add("remove");
    expect(await deleteExerciseImage({ id: i0 })).toEqual({ ok: false, error: EXERCISE_IMAGE_COPY.deleteFailed });
    expect((await rows(ex)).map((r) => r.id)).toEqual([i0, i1, i2]);
    expect(storageFake.keys(BUCKET)).toHaveLength(3);
    storageFake.failOps.clear();

    const key0 = (await rows(ex))[0].storageKey;
    expect(await deleteExerciseImage({ id: i0 })).toEqual({ ok: true, data: { id: i0 } });
    const after = await rows(ex);
    expect(after.map((r) => [r.id, r.position])).toEqual([[i1, 0], [i2, 1]]);
    expect(storageFake.get(BUCKET, key0)).toBeUndefined();
    expect(storageFake.keys(BUCKET)).toHaveLength(2);
    const ev = await db.auditEvent.findFirst({ where: { tenantId: A.tenantId, action: "exercise.image.delete", entityId: i0 } });
    expect(ev?.payload).toEqual({ exerciseId: ex });
    // La próxima alta va al FINAL (la primera libre después de compactar).
    const { addExerciseImage } = await act();
    const r = await addExerciseImage(form(ex, jpeg(1080, 1350)));
    expect(r.ok && r.data.position).toBe(2);
    // Una imagen de otro consultorio no se encuentra (ni se toca su objeto).
    const [bImg] = await seed(B, await newExercise(B.tenantId), 1);
    storageFake.calls = [];
    expect(await deleteExerciseImage({ id: bImg })).toEqual({ ok: false, error: EXERCISE_IMAGE_COPY.notFound });
    expect(storageFake.calls).toEqual([]);
    expect(await db.exerciseImage.count({ where: { id: bImg } })).toBe(1);
  });

  it("[EJ-IMG7] reorden: ids ajenos, de menos o de más → «Actualizá la página» sin cambios; la permuta pasa", async () => {
    const ex = await newExercise(A.tenantId);
    const ex2 = await newExercise(A.tenantId);
    const [a, b, c] = await seed(A, ex, 3);
    const [other] = await seed(A, ex2, 1);
    const [foreign] = await seed(B, await newExercise(B.tenantId), 1);
    asUser(A.userId);
    const { reorderExerciseImages } = await act();
    for (const orderedIds of [[c, b, other], [c, b, foreign], [c, b], [c, b, a, other], [a, a, b]]) {
      expect(await reorderExerciseImages({ exerciseId: ex, orderedIds })).toEqual({ ok: false, error: EXERCISE_IMAGE_COPY.stale });
    }
    expect((await rows(ex)).map((r) => r.id)).toEqual([a, b, c]);
    expect(await db.auditEvent.count({ where: { tenantId: A.tenantId, action: "exercise.image.reorder" } })).toBe(0);

    const r = await reorderExerciseImages({ exerciseId: ex, orderedIds: [c, a, b] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.map((d) => [d.id, d.position])).toEqual([[c, 0], [a, 1], [b, 2]]);
    expect(r.data.every((d) => d.url.includes("ttl=3600"))).toBe(true);
    expect((await rows(ex)).map((x) => x.id)).toEqual([c, a, b]);
    const ev = await db.auditEvent.findFirst({ where: { tenantId: A.tenantId, action: "exercise.image.reorder", entityId: ex } });
    expect(ev?.payload).toEqual({ count: 3, moved: 3 });
    // El mismo orden otra vez no escribe ni audita.
    expect((await reorderExerciseImages({ exerciseId: ex, orderedIds: [c, a, b] })).ok).toBe(true);
    expect(await db.auditEvent.count({ where: { tenantId: A.tenantId, action: "exercise.image.reorder", entityId: ex } })).toBe(1);
  });

  it("[EJ-IMG8] Secretaria y Administrador/a no pueden; profesional y co-titular sí", async () => {
    const ex = await newExercise(A.tenantId);
    const [img] = await seed(A, ex, 1);
    storageFake.calls = [];
    const { addExerciseImage, deleteExerciseImage, reorderExerciseImages, setExerciseImageCaption } = await act();
    for (const u of [secretaria.userId, admin.userId]) {
      asUser(u);
      expect(await addExerciseImage(form(ex, jpeg(1080, 1350)))).toEqual({ ok: false, error: FORBIDDEN });
      expect(await deleteExerciseImage({ id: img })).toEqual({ ok: false, error: FORBIDDEN });
      expect(await reorderExerciseImages({ exerciseId: ex, orderedIds: [img] })).toEqual({ ok: false, error: FORBIDDEN });
      expect(await setExerciseImageCaption({ id: img, caption: "x" })).toEqual({ ok: false, error: FORBIDDEN });
    }
    expect(storageFake.calls).toEqual([]);
    expect(await rows(ex)).toHaveLength(1);

    // CF6a (C-EJP5): cada uno sobre lo que administra. El profesional, sobre el suyo; el co-titular, sobre uno sin autor
    // (lo administran el Titular y el Co-titular). Un profesional sobre un ejercicio sin autor ya no puede ([CF6-EJP-IMG4]).
    const exPro = await newExercise(A.tenantId, pro.userId);
    for (const [u, e] of [[pro.userId, exPro], [coOwner.userId, ex]] as const) {
      asUser(u);
      const r = await addExerciseImage(form(e, jpeg(1080, 1350)));
      expect(r.ok).toBe(true);
    }
    expect(await rows(ex)).toHaveLength(2);
    expect(await rows(exPro)).toHaveLength(1);
  });

  it("[EJ-IMG8] ejercicio global, de otro consultorio o sin el módulo `ejercicios` → rechazo sin subir", async () => {
    const exB = await newExercise(B.tenantId);
    const exG = await newExercise(G.tenantId);
    const { addExerciseImage } = await act();
    asUser(A.userId);
    for (const id of [exGlobal, exB, "no-existe"]) {
      expect(await addExerciseImage(form(id, jpeg(1080, 1350)))).toEqual({ ok: false, error: EXERCISE_IMAGE_COPY.notOwn });
    }
    asUser(G.userId);
    const r = await addExerciseImage(form(exG, jpeg(1080, 1350)));
    expect(r.ok).toBe(false);
    expect(r.ok ? "" : r.error).not.toBe(EXERCISE_IMAGE_COPY.notOwn);
    expect(storageFake.calls).toEqual([]);
    expect(await db.exerciseImage.count({ where: { exerciseId: { in: [exGlobal, exB, exG] } } })).toBe(0);
  });

  it("[EJ-IMG9] solo lectura: las cuatro actions cortan con el copy del modo lectura sin tocar nada", async () => {
    const ex = await newExercise(A.tenantId);
    const [img] = await seed(A, ex, 1);
    storageFake.calls = [];
    const prev = process.env.TENANT_ACCESS_ENFORCEMENT;
    const { subscriptionStatus } = await db.tenant.findUniqueOrThrow({ where: { id: A.tenantId }, select: { subscriptionStatus: true } });
    await db.tenant.update({ where: { id: A.tenantId }, data: { subscriptionStatus: "CANCELLED" } });
    process.env.TENANT_ACCESS_ENFORCEMENT = "enforce";
    try {
      asUser(A.userId);
      const { addExerciseImage, deleteExerciseImage, reorderExerciseImages, setExerciseImageCaption } = await act();
      const ro = { ok: false, error: READ_ONLY_MESSAGE };
      expect(await addExerciseImage(form(ex, jpeg(1080, 1350)))).toEqual(ro);
      expect(await deleteExerciseImage({ id: img })).toEqual(ro);
      expect(await reorderExerciseImages({ exerciseId: ex, orderedIds: [img] })).toEqual(ro);
      expect(await setExerciseImageCaption({ id: img, caption: "Nuevo" })).toEqual(ro);
    } finally {
      if (prev === undefined) delete process.env.TENANT_ACCESS_ENFORCEMENT;
      else process.env.TENANT_ACCESS_ENFORCEMENT = prev;
      await db.tenant.update({ where: { id: A.tenantId }, data: { subscriptionStatus } });
    }
    expect(storageFake.calls).toEqual([]);
    const [row] = await rows(ex);
    expect(row).toMatchObject({ id: img, caption: null });
  });

  it("[EJ-IMG10] firma por id: TTL por superficie, otro consultorio → null, lista en orden; epígrafe", async () => {
    const ex = await newExercise(A.tenantId, pro.userId);
    const [a, b] = await seed(A, ex, 2);
    const [foreign] = await seed(B, await newExercise(B.tenantId), 1);
    const { signExerciseImage, listSignedExerciseImages } = await internal();
    expect(await signExerciseImage(A.tenantId, a, "staff")).toContain("ttl=3600");
    expect(await signExerciseImage(A.tenantId, a, "portal")).toContain("ttl=600");
    expect(await signExerciseImage(A.tenantId, a, "public")).toContain("ttl=600");
    storageFake.calls = [];
    expect(await signExerciseImage(A.tenantId, foreign, "staff")).toBeNull();
    expect(await signExerciseImage(A.tenantId, "", "staff")).toBeNull();
    expect(storageFake.calls).toEqual([]);

    await db.exerciseImage.update({ where: { id: a }, data: { position: 5 } });
    const list = await listSignedExerciseImages(A.tenantId, ex, "portal");
    expect(list.map((i) => i.id)).toEqual([b, a]);
    expect(Object.keys(list[0]).sort()).toEqual(["caption", "height", "id", "position", "url", "width"]);
    // Objeto perdido: la galería lo omite; el editor lo recibe con url vacía (el conjunto completo para el reorden).
    storageFake.objects.delete(storageFake.id(BUCKET, (await db.exerciseImage.findUniqueOrThrow({ where: { id: b } })).storageKey));
    expect((await listSignedExerciseImages(A.tenantId, ex, "portal")).map((i) => i.id)).toEqual([a]);
    expect((await listSignedExerciseImages(A.tenantId, ex, "staff", { keepUnsigned: true })).map((i) => [i.id, i.url === ""])).toEqual([
      [b, true],
      [a, false],
    ]);
    expect(await listSignedExerciseImages(B.tenantId, ex, "staff")).toEqual([]);

    asUser(pro.userId);
    const { setExerciseImageCaption } = await act();
    const r = await setExerciseImageCaption({ id: a, caption: "  Paso 2:   bajá  " });
    expect(r).toMatchObject({ ok: true, data: { id: a, caption: "Paso 2: bajá", position: 5 } });
    expect((await setExerciseImageCaption({ id: a, caption: "   " })).ok).toBe(true);
    expect((await db.exerciseImage.findUniqueOrThrow({ where: { id: a } })).caption).toBeNull();
    const long = await setExerciseImageCaption({ id: a, caption: "x".repeat(141) });
    expect(long.ok).toBe(false);
    expect(await setExerciseImageCaption({ id: foreign, caption: "x" })).toEqual({ ok: false, error: EXERCISE_IMAGE_COPY.notFound });
    const evs = await db.auditEvent.findMany({ where: { tenantId: A.tenantId, action: "exercise.image.caption", entityId: a } });
    expect(evs).toHaveLength(2);
    for (const e of evs) expect(e.payload).toEqual({ exerciseId: ex });
    expect((await db.exerciseImage.findUniqueOrThrow({ where: { id: foreign } })).caption).toBeNull();
  });

  it("[EJ-IMG11] rate limit: la subida 61 en 10 minutos se corta antes de leer el archivo", async () => {
    const ex = await newExercise(A.tenantId);
    const u = await addPractitioner(db, A, "PRACTITIONER");
    asUser(u.userId);
    const { addExerciseImage } = await act();
    // Bytes inválidos: el cupo se cuenta igual (va antes del chequeo de bytes) y no se sube nada. JPEG (no PNG): desde
    // ZA-2 un PNG corta antes, por tipo, y lo que se quiere acá es llegar al chequeo de medida.
    for (let i = 0; i < 60; i++) {
      expect(await addExerciseImage(form(ex, jpeg(10, 10)))).toEqual({ ok: false, error: EXERCISE_IMAGE_COPY.badAspect });
    }
    expect(await addExerciseImage(form(ex, jpeg(1080, 1350)))).toEqual({ ok: false, error: EXERCISE_IMAGE_COPY.rateLimited });
    expect(storageFake.calls).toEqual([]);
  });

  // ─── DEC-OGU: miniatura OG ─────────────────────────────────────────────────────────────────────────────────────

  it("[DEC-OGU4] con `og` válido se guardan foto y miniatura (sin EXIF) en la clave derivada; sin `og`, como antes", async () => {
    const ex = await newExercise(A.tenantId, pro.userId);
    asUser(pro.userId);
    const { addExerciseImage } = await act();
    const r = await addExerciseImage(formWithOg(ex, jpegWithExif(1200, 630)));
    expect(r.ok).toBe(true);
    const [row] = await rows(ex);
    const ogObj = storageFake.get(BUCKET, ogKeyFor(row.storageKey))!;
    expect(ogObj).toBeDefined();
    expect(ogObj.contentType).toBe("image/jpeg");
    expect(new TextDecoder().decode(ogObj.bytes)).not.toContain("GPS-LAT");
    expect(storageFake.keys(BUCKET).sort()).toEqual([row.storageKey, ogKeyFor(row.storageKey)].sort());
    // La fila no cambia (sin columna nueva: DEC va sin migración) y el audit sigue solo con ids.
    expect(row.sizeBytes).toBe(storageFake.get(BUCKET, row.storageKey)!.bytes.length);
    const ev = await db.auditEvent.findFirst({ where: { tenantId: A.tenantId, action: "exercise.image.add", entityId: row.id } });
    expect(ev?.payload).toEqual({ exerciseId: ex, position: 0 });

    // Cliente viejo (sin `og`): una sola subida, la OG cae al «mockup».
    storageFake.calls = [];
    const r2 = await addExerciseImage(form(ex, jpeg(1080, 1350)));
    expect(r2.ok).toBe(true);
    expect(uploads()).toHaveLength(1);
    const second = (await rows(ex))[1];
    expect(storageFake.get(BUCKET, ogKeyFor(second.storageKey))).toBeUndefined();
  });

  it("[DEC-OGU4] el tope exacto entra: 200 KiB justos", async () => {
    const ex = await newExercise(A.tenantId);
    asUser(A.userId);
    const { addExerciseImage } = await act();
    // SOI/APP0/SOF + un SOS mínimo + datos de escaneo en cero hasta el EOI: un JPEG bien formado de 204 800 B justos.
    const exact = new Uint8Array(EXERCISE_IMAGE_OG.maxBytes);
    const head = jpeg(1200, 630).subarray(0, -2);
    exact.set(head);
    exact.set([0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0], head.length);
    exact.set([0xff, 0xd9], exact.length - 2);
    const r = await addExerciseImage(formWithOg(ex, exact));
    expect(r.ok).toBe(true);
    expect(uploads()).toHaveLength(2);
  });

  it.each([
    ["4:5 en vez de 1200×630", jpeg(1080, 1350), "image/jpeg"],
    ["1200×631", jpeg(1200, 631), "image/jpeg"],
    ["600×315 (la mitad)", jpeg(600, 315), "image/jpeg"],
    ["PNG 1200×630 declarado PNG", pngFile(1200, 630), "image/png"],
    ["PNG con type JPEG", pngFile(1200, 630), "image/jpeg"],
    ["SVG con type JPEG", enc('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), "image/jpeg"],
    ["JPEG con type PNG", jpeg(1200, 630), "image/png"],
    ["cortado (sin EOI)", jpeg(1200, 630).subarray(0, 30), "image/jpeg"],
    ["más de 200 KiB", (() => { const b = new Uint8Array(EXERCISE_IMAGE_OG.maxBytes + 1); b.set(jpeg(1200, 630)); return b; })(), "image/jpeg"],
    ["vacío", new Uint8Array(0), "image/jpeg"],
    ["un texto en vez de un archivo", "tenants/otro/exercises/x/y.jpg", ""],
  ] as const)("[DEC-OGU5] `og` %s → rechazo sin subir nada", async (_n, og, type) => {
    const ex = await newExercise(A.tenantId);
    asUser(A.userId);
    const { addExerciseImage } = await act();
    expect(await addExerciseImage(formWithOg(ex, og as Uint8Array | string, type))).toEqual({ ok: false, error: EXERCISE_IMAGE_COPY.ogBad });
    expect(storageFake.calls).toEqual([]);
    expect(await rows(ex)).toHaveLength(0);
  });

  it("[DEC-OGU6] la tx falla después de subir → se compensan foto y miniatura", async () => {
    const ex = await newExercise(A.tenantId);
    asUser(A.userId);
    const { addExerciseImage } = await act();
    auditFault.on = true;
    expect(await addExerciseImage(formWithOg(ex, jpeg(1200, 630)))).toEqual({ ok: false, error: EXERCISE_IMAGE_COPY.storageFailed });
    auditFault.on = false;
    expect(uploads()).toHaveLength(2);
    expect(storageFake.keys(BUCKET)).toEqual([]);
    expect(await rows(ex)).toHaveLength(0);
  });

  it("[DEC-OGU6] el ejercicio se archiva mientras espera el lock → no queda ninguno de los dos objetos", async () => {
    const ex = await newExercise(A.tenantId);
    asUser(A.userId);
    const { addExerciseImage } = await act();
    const { exerciseImageLockKey } = await internal();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const holder = db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${exerciseImageLockKey(ex)}, 0))`;
        await gate;
        await tx.exercise.update({ where: { id: ex }, data: { archivedAt: new Date() } });
      },
      { timeout: 20_000 }
    );
    const p = addExerciseImage(formWithOg(ex, jpeg(1200, 630)));
    try {
      await waitForAdvisoryWaiter(db, exerciseImageLockKey(ex), { timeoutMs: 10_000 });
      expect(uploads()).toHaveLength(2);
    } finally {
      release();
      await holder;
    }
    expect(await p).toEqual({ ok: false, error: EXERCISE_IMAGE_COPY.notOwn });
    expect(storageFake.keys(BUCKET)).toEqual([]);
    expect(await rows(ex)).toHaveLength(0);
  });

  it("[DEC-OGU6] Storage caído al subir → error claro, sin fila ni objetos", async () => {
    const ex = await newExercise(A.tenantId);
    asUser(A.userId);
    const { addExerciseImage } = await act();
    storageFake.failOps.add("upload");
    expect(await addExerciseImage(formWithOg(ex, jpeg(1200, 630)))).toEqual({ ok: false, error: EXERCISE_IMAGE_COPY.storageFailed });
    expect(storageFake.keys(BUCKET)).toEqual([]);
    expect(await rows(ex)).toHaveLength(0);
  });

  it("[DEC-OGU7] borrar la foto borra también su miniatura; con Storage caído quedan las dos", async () => {
    const ex = await newExercise(A.tenantId, pro.userId);
    asUser(pro.userId);
    const { addExerciseImage, deleteExerciseImage } = await act();
    const r = await addExerciseImage(formWithOg(ex, jpeg(1200, 630)));
    if (!r.ok) throw new Error(r.error);
    const [row] = await rows(ex);
    storageFake.failOps.add("remove");
    expect(await deleteExerciseImage({ id: row.id })).toEqual({ ok: false, error: EXERCISE_IMAGE_COPY.deleteFailed });
    expect(storageFake.keys(BUCKET)).toHaveLength(2);
    storageFake.failOps.clear();
    expect(await deleteExerciseImage({ id: row.id })).toEqual({ ok: true, data: { id: row.id } });
    expect(storageFake.keys(BUCKET)).toEqual([]);
    expect(await rows(ex)).toHaveLength(0);
  });
});
