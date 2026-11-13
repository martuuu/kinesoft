/**
 * F1 EJ-PUB (W1; `wip-20/bc-design-f1.md` C-EJ6, C-EJ7, C-EJ8, C-EJ4) · resolución del link público `/e/<code>`.
 *
 * Símbolos REALES: `resolveExerciseLink` y `resolveExerciseLinkOg` de `lib/public-exercise-link-internal.ts`, que corren
 * por el canal service (`prismaService`) contra el Postgres local, con `storageSign` / `storageDownload` reales. Se
 * reemplaza solo la RED: el admin client de Supabase por `storageFake` (lo que firma y baja queda registrado, con el TTL)
 * y los clientes de Prisma por los mismos clientes con un listener de `query` (`installQueryCounter`), para afirmar que
 * el GET no manda ningún INSERT/UPDATE/DELETE. El rate limit corre real (en memoria; se resetea en cada test).
 *
 * Corre en los 3 roles (`test:integration` = kinesoft_app, `:owner` = BYPASSRLS como prod, `:service`): el resolver
 * siempre usa el canal service, pero la fábrica y los asserts escriben/leen con el owner, y el `:service` cambia el rol
 * del propio resolver.
 *
 *   [EJ-PUB1] vivo, propio, con 2 imágenes + YouTube + prescripción completa → DTO C-EJ7 con los valores esperados.
 *   [EJ-PUB2] allow-list EXACTA de claves (raíz, galería y prescripción) y nada del paciente/profesional/ids/claves.
 *   [EJ-PUB3] firma: una por imagen, bucket `exercise-media`, clave de la FILA, TTL 600; la URL no lleva el código.
 *   [EJ-PUB4] sin oráculo: desconocido, mal formado, revocado (aun con código guardado: EJ-MIG-H1), archivado, maniobra,
 *             sin módulo, suspendido y dado de baja → `null`, idéntico en todos (también la OG). ZA-1: ficha del paciente
 *             archivada (a mano o por «Deshacer import») → el mismo `null` con el mismo costo (1 sentencia).
 *   [EJ-PUB5] rate limit 60/min/IP: el 61.º con un código VÁLIDO da `null` igual que uno desconocido; otra IP sigue.
 *   [EJ-PUB6] el GET no escribe: 0 sentencias de escritura y las filas (compartido, ejercicio, imágenes, auditoría) igual.
 *   [EJ-PUB7] global compartido: la misma galería que el portal (IMAGE/GIF del catálogo, 4:5 nominal, TTL 600) y YouTube
 *             aparte (media YOUTUBE o `videoUrl`); un `videoUrl` que no es YouTube → null; firma caída → la imagen no sale.
 *   [EJ-PUB8] OG: propio → la MINIATURA de la foto de posición 0 (`ogKeyFor`, DEC-OGU; nunca la foto grande); global →
 *             la primera IMAGE del catálogo; re-leídas por magic bytes; sin imagen/miniatura, no JPEG/PNG, una «tarjeta»
 *             que no es JPEG 1200×630 o Storage caído → `image: null` (la OG va al «mockup»).
 *   [DEC-PUB1] paleta del consultorio (decisión 6, enmienda de C-EJ7): `palette` en el DTO y en la OG, validada contra
 *             `ALL_PALETTES` (desconocida → sky), sin sentencias de más ni datos nuevos.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";

vi.mock("@/lib/supabase/admin", async () => {
  const { storageFake } = await import("@/tests/helpers/storage-fake");
  return { getSupabaseAdminClient: () => storageFake.client() };
});
vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

import {
  resolveExerciseLink,
  resolveExerciseLinkOg,
  exerciseOgImageDataUri,
  EXERCISE_LINK_PUBLIC_RATE,
} from "@/lib/public-exercise-link-internal";
import { EXERCISE_PUBLIC_VIEW_KEYS } from "@/lib/exercise-share-types";
import { EXERCISE_IMAGE_SIGN_TTL, ogKeyFor } from "@/lib/exercise-images-types";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { storageFake } from "@/tests/helpers/storage-fake";
import { measure, type QueryEvent } from "@/tests/helpers/query-counter";
import { jpeg, pngFile } from "@/tests/helpers/image-bytes";
import {
  ownerClient,
  createEphemeralTenant,
  addPatient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const IP = "203.0.113.7";
const BUCKET = "exercise-media";

/** base58 (sin 0, O, I, l), 12 caracteres = `PatientExerciseShare_public_code_check`. */
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function code(): string {
  let s = "";
  for (let i = 0; i < 12; i++) s += B58[Math.floor(Math.random() * B58.length)];
  return s;
}

const recorder = () => (globalThis as unknown as { __kineQueryRecorder: { events: QueryEvent[] } }).__kineQueryRecorder;
const WRITE_SQL = /^\s*(INSERT|UPDATE|DELETE|MERGE|TRUNCATE|CREATE|ALTER|DROP|COPY|SELECT\s+pg_advisory)/i;

describe.skipIf(!RUN)("EJ-PUB · link público del ejercicio compartido (/e/<code>)", () => {
  let db: PrismaClient;
  let K: EphemeralTenant; // Kine: módulo `ejercicios`
  let K2: EphemeralTenant; // otro Kine (para «sin módulo», «suspendido», «baja»)
  const globals: string[] = [];
  // Nombre del paciente: no puede aparecer en ninguna respuesta.
  const FIRST = `Zenobio${uniqueSuffix()}`;
  const LAST = `Quiroga${uniqueSuffix()}`;
  const PRO_NAME = `Lic. Eulalia Ferreyra ${uniqueSuffix()}`;
  let pK: string;
  let pK2: string;

  const exercise = async (data: {
    name: string;
    tenantId: string | null;
    kind?: "EXERCISE" | "MANUAL_THERAPY";
    videoUrl?: string | null;
    instructions?: string | null;
    defaultSets?: number;
    defaultReps?: number;
    durationSeconds?: number;
  }) => {
    const ex = await db.exercise.create({ data: { slug: `ejpub-${uniqueSuffix()}`, ...data } });
    if (data.tenantId === null) globals.push(ex.id);
    return ex.id;
  };

  /** Imagen propia: fila + objeto en el Storage falso (la clave con el prefijo del CHECK de M31). */
  const image = async (T: EphemeralTenant, exerciseId: string, position: number, caption: string | null) => {
    const id = `img${uniqueSuffix().replace(/[^A-Za-z0-9]/g, "")}`;
    const storageKey = `tenants/${T.tenantId}/exercises/${exerciseId}/${id}.jpg`;
    const bytes = jpeg(1080, 1350);
    await db.exerciseImage.create({
      data: {
        id,
        tenantId: T.tenantId,
        exerciseId,
        position,
        storageKey,
        mime: "image/jpeg",
        width: 1080,
        height: 1350,
        sizeBytes: bytes.length,
        caption,
        createdByUserId: T.userId,
      },
    });
    storageFake.put(BUCKET, storageKey, bytes, "image/jpeg");
    return { id, storageKey, bytes };
  };

  const share = async (
    T: EphemeralTenant,
    patientId: string,
    exerciseId: string,
    data: Partial<{
      sets: number;
      reps: number;
      durationSeconds: number;
      weightGrams: number;
      restSeconds: number;
      frequency: string;
      instructions: string;
      sharedAt: Date;
    }> = {},
    withCode = true
  ) => {
    const c = withCode ? code() : null;
    const row = await db.patientExerciseShare.create({
      data: {
        tenantId: T.tenantId,
        patientId,
        exerciseId,
        sharedByUserId: T.userId,
        ...data,
        publicCode: c,
        publicCodeIssuedAt: c ? new Date() : null,
      },
    });
    return { id: row.id, code: c as string };
  };

  beforeAll(async () => {
    db = ownerClient();
    K = await createEphemeralTenant(db, { saasPlan: "CONSULTORIO" });
    K2 = await createEphemeralTenant(db, { saasPlan: "CONSULTORIO" });
    pK = await addPatient(db, K, { firstName: FIRST, lastName: LAST, email: `${FIRST.toLowerCase()}@test.local` });
    pK2 = await addPatient(db, K2);
    // La factory nombra al Titular igual que al consultorio: un nombre propio para poder buscarlo en la respuesta.
    await db.userProfile.update({ where: { id: K.userId }, data: { fullName: PRO_NAME } });
  });

  afterAll(async () => {
    if (!db) return;
    // Compartidos e imágenes caen con el tenant; los globales después (RESTRICT mientras haya un compartido).
    await K?.cleanup();
    await K2?.cleanup();
    if (globals.length) await db.exercise.deleteMany({ where: { id: { in: globals } } });
    await db.$disconnect();
  });

  beforeEach(() => {
    __rateLimitInternals.reset();
    storageFake.reset();
  });

  // ─── Fixture común de los casos positivos ────────────────────────────────────────────────────────────────────────
  async function liveOwn() {
    const exId = await exercise({
      name: "Puente de glúteos",
      tenantId: K.tenantId,
      videoUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      instructions: "Apoyá la espalda y subí la cadera.",
      defaultSets: 3,
      defaultReps: 12,
    });
    // Se cargan al revés de la posición: la galería tiene que salir por `position`, no por alta.
    const second = await image(K, exId, 1, "Paso 2: subí la cadera");
    const first = await image(K, exId, 0, "Paso 1: acostate boca arriba");
    const sharedAt = new Date("2026-11-13T02:30:00.000Z"); // 12-nov 23:30 AR: `sharedOn` es el día AR
    const s = await share(K, pK, exId, {
      sets: 4,
      reps: 10,
      durationSeconds: 30,
      weightGrams: 2500,
      restSeconds: 90,
      frequency: "3 veces por semana",
      instructions: "Despacio, sin dolor.",
      sharedAt,
    });
    return { exId, first, second, ...s };
  }

  it("[EJ-PUB1] vivo y propio: DTO C-EJ7 con galería en orden, YouTube nocookie, prescripción y consultorio", async () => {
    const f = await liveOwn();
    const view = await resolveExerciseLink(f.code, IP);
    expect(view).not.toBeNull();
    const clinic = await db.tenant.findUniqueOrThrow({ where: { id: K.tenantId }, select: { name: true } });
    expect(view!.clinicName).toBe(clinic.name);
    expect(view!.exerciseName).toBe("Puente de glúteos");
    expect(view!.exerciseInstructions).toBe("Apoyá la espalda y subí la cadera.");
    expect(view!.youtubeEmbed).toBe("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
    expect(view!.sharedOn).toBe("2026-11-12");
    expect(view!.prescription).toEqual({
      sets: 4,
      reps: 10,
      durationSeconds: 30,
      weightGrams: 2500,
      restSeconds: 90,
      frequency: "3 veces por semana",
      instructions: "Despacio, sin dolor.",
    });
    expect(view!.gallery.map((g) => g.caption)).toEqual(["Paso 1: acostate boca arriba", "Paso 2: subí la cadera"]);
    expect(view!.gallery.every((g) => g.width === 1080 && g.height === 1350)).toBe(true);
    expect(view!.gallery[0].url).toContain(encodeURIComponent(f.first.storageKey));
  });

  it("[EJ-PUB1] sin series/repeticiones/tiempo usa los del catálogo; peso y descanso NO caen a los defaults", async () => {
    const exId = await exercise({ name: "Plancha", tenantId: K.tenantId, defaultSets: 3, defaultReps: 8, durationSeconds: 45 });
    await db.exercise.update({ where: { id: exId }, data: { defaultWeightGrams: 1000, defaultRestSeconds: 60 } });
    const s = await share(K, pK, exId);
    const view = await resolveExerciseLink(s.code, IP);
    expect(view!.prescription).toEqual({
      sets: 3,
      reps: 8,
      durationSeconds: 45,
      // Los defaults del ejercicio se PRECARGAN al compartir (C-EJ5): si el profesional los borró, quedan borrados.
      weightGrams: null,
      restSeconds: null,
      frequency: null,
      instructions: null,
    });
    expect(view!.gallery).toEqual([]);
    expect(view!.youtubeEmbed).toBeNull();
  });

  it("[EJ-PUB2] allow-list exacta y sin datos del paciente, del profesional, ids ni claves de Storage", async () => {
    const f = await liveOwn();
    const view = (await resolveExerciseLink(f.code, IP))!;
    expect(Object.keys(view).sort()).toEqual([...EXERCISE_PUBLIC_VIEW_KEYS].sort());
    // DEC-PUB (enmienda de C-EJ7): + `palette` (solo la key, validada).
    expect(Object.keys(view).sort()).toEqual(
      ["clinicName", "palette", "exerciseName", "gallery", "youtubeEmbed", "exerciseInstructions", "prescription", "sharedOn"].sort()
    );
    expect(view.palette).toBe("sky"); // el default de `Tenant.palette`
    for (const g of view.gallery) expect(Object.keys(g).sort()).toEqual(["caption", "height", "url", "width"]);
    expect(Object.keys(view.prescription).sort()).toEqual(
      ["sets", "reps", "durationSeconds", "weightGrams", "restSeconds", "frequency", "instructions"].sort()
    );
    // Lo que NUNCA sale (C-EJ7). La URL firmada lleva la clave del objeto (es como funciona Storage), así que los ids
    // que la clave contiene se buscan FUERA de las URLs de la galería.
    const withoutUrls = JSON.stringify({ ...view, gallery: view.gallery.map((g) => ({ ...g, url: "" })) });
    const json = JSON.stringify(view);
    const pro = await db.userProfile.findUniqueOrThrow({ where: { id: K.userId }, select: { email: true } });
    for (const leak of [FIRST, LAST, pK, f.id, f.code, pro.email, PRO_NAME]) expect(json).not.toContain(leak);
    for (const leak of [K.tenantId, f.exId, f.first.id, f.second.id, "tenants/"]) expect(withoutUrls).not.toContain(leak);
  });

  it("[EJ-PUB3] firma por imagen: bucket exercise-media, clave de la fila, TTL 600", async () => {
    expect(EXERCISE_IMAGE_SIGN_TTL.public).toBe(600);
    const f = await liveOwn();
    const view = (await resolveExerciseLink(f.code, IP))!;
    const signs = storageFake.calls.filter((c) => c.op === "sign");
    expect(signs.map((c) => c.bucket)).toEqual([BUCKET, BUCKET]);
    // En paralelo: el conjunto (el orden de la galería lo fija [EJ-PUB1]).
    expect(signs.map((c) => c.args).sort()).toEqual(
      [
        [f.first.storageKey, 600],
        [f.second.storageKey, 600],
      ].sort()
    );
    for (const g of view.gallery) {
      expect(g.url).toMatch(/\?ttl=600$/);
      expect(g.url).not.toContain(f.code);
    }
  });

  it("[EJ-PUB4] sin oráculo: todos los casos negativos dan exactamente la misma respuesta (null), también la OG", async () => {
    const mk = async (T: EphemeralTenant, p: string, extra: Parameters<typeof exercise>[0] = { name: "X", tenantId: T.tenantId }) => {
      const exId = await exercise(extra);
      await image(T, exId, 0, null);
      return { exId, ...(await share(T, p, exId)) };
    };

    // Revocado (como XS: limpia el código en el mismo UPDATE). Desde M32 la base exige «revocado ⇒ sin link»
    // (PatientExerciseShare_revoked_no_code_check, EJ-MIG-H1): un revocado que conserve el código ya no puede existir, así
    // que el código viejo queda como uno «que existió» y tiene que dar lo mismo que uno desconocido.
    const revoked = await mk(K, pK);
    await db.$executeRaw`UPDATE "PatientExerciseShare" SET "revokedAt" = GREATEST(now(), "sharedAt"),
      "revokedByUserId" = ${K.userId}, "updatedAt" = GREATEST(now(), "sharedAt"), "publicCode" = NULL, "publicCodeIssuedAt" = NULL
      WHERE id = ${revoked.id}`;
    expect((await db.patientExerciseShare.findUniqueOrThrow({ where: { id: revoked.id } })).publicCode).toBeNull();

    // Archivado después de compartir (el guard de M27 no mira el ejercicio en un UPDATE de él).
    const archived = await mk(K, pK);
    await db.exercise.update({ where: { id: archived.exId }, data: { archivedAt: new Date() } });

    // Pasó a maniobra después de compartir.
    const manual = await mk(K, pK);
    await db.exercise.update({ where: { id: manual.exId }, data: { kind: "MANUAL_THERAPY" } });

    // Sin módulo `ejercicios` (el consultorio pasó a General), suspendido y dado de baja: tenants aparte.
    const T3 = await createEphemeralTenant(db, { saasPlan: "CONSULTORIO" });
    const T4 = await createEphemeralTenant(db, { saasPlan: "CONSULTORIO" });
    try {
      const noModule = await mk(K2, pK2);
      await db.tenant.update({ where: { id: K2.tenantId }, data: { vertical: "GENERAL" } });
      const suspended = await mk(T3, await addPatient(db, T3));
      await db.tenant.update({ where: { id: T3.tenantId }, data: { status: "SUSPENDED", statusChangedAt: new Date() } });
      const closed = await mk(T4, await addPatient(db, T4));
      await db.tenant.update({ where: { id: T4.tenantId }, data: { status: "CLOSED", statusChangedAt: new Date() } });

      const negatives: unknown[] = [
        code(), // desconocido con forma válida
        "", // vacíos y mal formados: no llegan a la base
        "abc",
        `${revoked.code}x`,
        revoked.code.slice(0, 11) + "0", // 0 no es base58
        "OOOOOOOOOOOO",
        "llllllllllll",
        "' OR 1=1 --x",
        `${code()}/../`,
        null,
        undefined,
        123456789012,
        { publicCode: revoked.code },
        revoked.code,
        archived.code,
        manual.code,
        noModule.code,
        suspended.code,
        closed.code,
      ];
      const views = [];
      const ogs = [];
      for (const c of negatives) {
        views.push(await resolveExerciseLink(c as string, IP));
        ogs.push(await resolveExerciseLinkOg(c as string, IP));
      }
      for (const v of [...views, ...ogs]) expect(v).toStrictEqual(null);
      // Ningún negativo firmó ni bajó nada del Storage (no hay trabajo distinto según el caso).
      expect(storageFake.calls.filter((c) => c.op === "sign" || c.op === "download")).toEqual([]);

      // EJ-PUB-H3: desconocido, revocado, archivado y maniobra cuestan LO MISMO en la base (una sentencia, sin fila):
      // el tiempo no dice «este código existió».
      __rateLimitInternals.reset();
      const cost = async (c: string) => (await measure(() => resolveExerciseLink(c, IP))).m.statements;
      const costs = [await cost(code()), await cost(revoked.code), await cost(archived.code), await cost(manual.code)];
      expect(costs).toEqual([1, 1, 1, 1]);
    } finally {
      await db.tenant.update({ where: { id: K2.tenantId }, data: { vertical: "KINESIOLOGY" } });
      await T3.cleanup();
      await T4.cleanup();
    }
  });

  it("[EJ-PUB4] ZA-1: ficha archivada (a mano o por «Deshacer import») → el mismo null y el mismo costo que un desconocido", async () => {
    // W1-REV-4 / EJ-XS-H5 / ZA-1: archivar la ficha no apaga sus links y desde el cajón ya no se puede «Regenerar»;
    // el link en el WhatsApp del paciente seguía mostrando la indicación (texto libre) a cualquiera, sin vencimiento.
    const mkArchived = async (reason: string | null) => {
      const p = await addPatient(db, K);
      const exId = await exercise({ name: "Y", tenantId: K.tenantId });
      await image(K, exId, 0, null);
      const s = await share(K, p, exId);
      // Vivo ANTES de archivar: el caso es el link que ya estaba en el chat.
      expect(await resolveExerciseLink(s.code, IP)).not.toBeNull();
      await db.patient.update({ where: { id: p }, data: { archivedAt: new Date(), archivedReason: reason } });
      return s;
    };
    const manual = await mkArchived(null);
    const undone = await mkArchived("import_undo");

    __rateLimitInternals.reset();
    storageFake.reset();
    for (const c of [manual.code, undone.code]) {
      expect(await resolveExerciseLink(c, IP)).toStrictEqual(null);
      expect(await resolveExerciseLinkOg(c, IP)).toStrictEqual(null);
    }
    expect(storageFake.calls.filter((c) => c.op === "sign" || c.op === "download")).toEqual([]);

    // EJ-PUB-H3: el filtro de la ficha va en el MISMO SELECT, así que cuesta lo mismo que un código desconocido.
    __rateLimitInternals.reset();
    const cost = async (c: string) => (await measure(() => resolveExerciseLink(c, IP))).m.statements;
    expect([await cost(code()), await cost(manual.code), await cost(undone.code)]).toEqual([1, 1, 1]);
  });

  it("[EJ-PUB5] rate limit 60/min/IP: el 61.º con un código vivo da lo mismo que uno desconocido; otra IP sigue", async () => {
    expect(EXERCISE_LINK_PUBLIC_RATE).toEqual({ limit: 60, windowMs: 60_000 });
    const exId = await exercise({ name: "Sentadilla", tenantId: K.tenantId });
    const s = await share(K, pK, exId);
    // Los mal formados también consumen el cupo: 59 basura + 1 válido = 60.
    for (let i = 0; i < 59; i++) expect(await resolveExerciseLink("basura", IP)).toBeNull();
    expect(await resolveExerciseLink(s.code, IP)).not.toBeNull();
    expect(await resolveExerciseLink(s.code, IP)).toStrictEqual(null);
    expect(await resolveExerciseLinkOg(s.code, IP)).toStrictEqual(null);
    expect(await resolveExerciseLink(s.code, "198.51.100.9")).not.toBeNull();
  });

  it("[EJ-PUB6] el GET no escribe: ni una sentencia de escritura y las filas quedan iguales", async () => {
    const f = await liveOwn();
    const snapshot = async () => {
      const [shareRow, ex, images, audits, tenant] = await Promise.all([
        db.patientExerciseShare.findUniqueOrThrow({ where: { id: f.id } }),
        db.exercise.findUniqueOrThrow({ where: { id: f.exId } }),
        db.exerciseImage.findMany({ where: { exerciseId: f.exId }, orderBy: { position: "asc" } }),
        db.auditEvent.count({ where: { tenantId: K.tenantId } }),
        db.tenant.findUniqueOrThrow({ where: { id: K.tenantId } }),
      ]);
      return { shareRow, ex, images, audits, tenant };
    };
    const before = await snapshot();
    const { result, m } = await measure(async () => {
      const v = await resolveExerciseLink(f.code, IP);
      const og = await resolveExerciseLinkOg(f.code, IP);
      const miss = await resolveExerciseLink(code(), IP);
      return { v, og, miss };
    });
    const events = recorder().events;
    expect(result.v).not.toBeNull();
    expect(result.og).not.toBeNull();
    expect(result.miss).toBeNull();
    expect(m.statements).toBeGreaterThan(0);
    expect(events.filter((e) => WRITE_SQL.test(e.query)).map((e) => e.query)).toEqual([]);
    // Sin transacciones: una lectura pública no abre una tx (ni de solo lectura).
    expect(m.transactions).toBe(0);
    // El código nunca viaja como texto de la sentencia (va como parámetro).
    expect(events.some((e) => e.query.includes(f.code))).toBe(false);
    expect(await snapshot()).toEqual(before);
    expect(storageFake.calls.filter((c) => !["sign", "download"].includes(c.op))).toEqual([]);
  });

  it("[EJ-PUB7] global compartido: misma galería que el portal (imágenes del catálogo, 4:5 nominal, TTL 600), YouTube aparte", async () => {
    const g = await exercise({
      name: `Global PUB ${uniqueSuffix()}`,
      tenantId: null,
      videoUrl: "https://youtu.be/AAAAAAAAAAA",
      instructions: "Del catálogo global",
    });
    // = `visualsFor` del portal (EJ-PORT): IMAGE/GIF por orden a la galería; el VIDEO subido no tiene lugar en el DTO
    // (C-EJ7 solo trae YouTube); la primera media YOUTUBE gana sobre el `videoUrl`.
    const keyA = `global/${g}/a.jpg`;
    const keyB = `global/${g}/b.gif`;
    await db.exerciseMedia.createMany({
      data: [
        { exerciseId: g, type: "VIDEO", url: `global/${g}/v.mp4`, order: 0 },
        { exerciseId: g, type: "IMAGE", url: keyA, caption: "Inicio", order: 1 },
        { exerciseId: g, type: "YOUTUBE", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", order: 2 },
        { exerciseId: g, type: "GIF", url: keyB, order: 3 },
      ],
    });
    storageFake.put(BUCKET, keyA, jpeg(800, 600), "image/jpeg");
    storageFake.put(BUCKET, keyB, new Uint8Array([0x47, 0x49, 0x46, 0x38]), "image/gif");
    const s = await share(K, pK, g);
    const view = (await resolveExerciseLink(s.code, IP))!;
    expect(view.gallery.map((x) => ({ ...x, url: x.url.replace(/^.*\/object\/exercise-media\//, "") }))).toEqual([
      { url: `${encodeURIComponent(keyA)}?ttl=600`, width: 1080, height: 1350, caption: "Inicio" },
      { url: `${encodeURIComponent(keyB)}?ttl=600`, width: 1080, height: 1350, caption: null },
    ]);
    expect(view.youtubeEmbed).toBe("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
    expect(view.exerciseInstructions).toBe("Del catálogo global");
    // El video subido no se firmó: no hay a dónde mandarlo.
    // Las firmas van en paralelo (cada una lee su fila antes): se compara el conjunto, no el orden de llegada.
    expect(storageFake.calls.filter((c) => c.op === "sign").map((c) => (c.args as unknown[])[0]).sort()).toEqual([keyA, keyB].sort());
    storageFake.reset();

    // Global sin YOUTUBE en la media → el `videoUrl` del ejercicio.
    const g2 = await exercise({ name: `Global PUB2 ${uniqueSuffix()}`, tenantId: null, videoUrl: "https://youtu.be/AAAAAAAAAAA" });
    const s4 = await share(K, pK, g2);
    const v4 = (await resolveExerciseLink(s4.code, IP))!;
    expect(v4.gallery).toEqual([]);
    expect(v4.youtubeEmbed).toBe("https://www.youtube-nocookie.com/embed/AAAAAAAAAAA");

    const other = await exercise({ name: "Con link raro", tenantId: K.tenantId, videoUrl: "https://videos.example.com/x.mp4" });
    const s2 = await share(K, pK, other);
    expect((await resolveExerciseLink(s2.code, IP))!.youtubeEmbed).toBeNull();

    // Firma caída (Storage devuelve error) → esa imagen no sale; el resto del ejercicio sí.
    const withImgs = await exercise({ name: "Con fotos", tenantId: K.tenantId });
    await image(K, withImgs, 0, "uno");
    await image(K, withImgs, 1, "dos");
    const s3 = await share(K, pK, withImgs);
    storageFake.failOps.add("sign");
    const broken = (await resolveExerciseLink(s3.code, IP))!;
    expect(broken.gallery).toEqual([]);
    expect(broken.exerciseName).toBe("Con fotos");
  });

  it("[EJ-PUB8] OG: la miniatura de la primera foto (posición 0) por storageDownload, nunca la foto grande; sin miniatura → image null", async () => {
    const f = await liveOwn();
    const clinic = await db.tenant.findUniqueOrThrow({ where: { id: K.tenantId }, select: { name: true } });
    const cardKey = ogKeyFor(f.first.storageKey);
    expect(cardKey.startsWith(`tenants/${K.tenantId}/exercises/${f.exId}/`)).toBe(true);
    const downloads = () => storageFake.calls.filter((c) => c.op === "download");

    // Foto subida sin miniatura (cliente viejo, navegador que no pudo armarla): «mockup», y la foto grande NO se baja.
    expect(await resolveExerciseLinkOg(f.code, IP)).toEqual({
      exerciseName: "Puente de glúteos",
      clinicName: clinic.name,
      palette: "sky",
      image: null,
    });
    expect(downloads()).toEqual([{ op: "download", bucket: BUCKET, args: [cardKey] }]);

    // Con la tarjeta de DEC-OGU (JPEG 1200×630): sus bytes tal cual, marcados `card` (la ruta la puede servir directo).
    const card = jpeg(1200, 630);
    storageFake.put(BUCKET, cardKey, card, "image/jpeg");
    const og = (await resolveExerciseLinkOg(f.code, IP))!;
    expect(og.exerciseName).toBe("Puente de glúteos");
    expect(og.clinicName).toBe(clinic.name);
    expect(og.image).toEqual({ bytes: card, mime: "image/jpeg", width: 1200, height: 630, source: "card" });
    expect(downloads().every((d) => d.args[0] === cardKey)).toBe(true);
    expect(storageFake.calls.filter((c) => c.op === "sign")).toEqual([]);
    expect(Object.keys(og).sort()).toEqual(["clinicName", "exerciseName", "image", "palette"]);

    // Lo que no es la tarjeta (otra medida, PNG) no se compone ni se sirve: «mockup».
    storageFake.put(BUCKET, cardKey, jpeg(1080, 1350), "image/jpeg");
    expect((await resolveExerciseLinkOg(f.code, IP))!.image).toBeNull();
    storageFake.put(BUCKET, cardKey, pngFile(1200, 630), "image/jpeg");
    expect((await resolveExerciseLinkOg(f.code, IP))!.image).toBeNull();
    storageFake.put(BUCKET, cardKey, card, "image/jpeg");

    const bare = await exercise({ name: "Sin fotos", tenantId: K.tenantId });
    const s = await share(K, pK, bare);
    expect(await resolveExerciseLinkOg(s.code, IP)).toEqual({ exerciseName: "Sin fotos", clinicName: clinic.name, palette: "sky", image: null });

    // Global: la primera media IMAGE del catálogo (la que es JPEG/PNG por magic bytes).
    const g = await exercise({ name: `Global OG ${uniqueSuffix()}`, tenantId: null });
    const gKey = `global/${g}/og.png`;
    await db.exerciseMedia.createMany({
      data: [
        { exerciseId: g, type: "YOUTUBE", url: "https://youtu.be/dQw4w9WgXcQ", order: 0 },
        { exerciseId: g, type: "IMAGE", url: gKey, order: 1 },
      ],
    });
    const gBytes = pngFile(600, 750);
    storageFake.put(BUCKET, gKey, gBytes, "image/png");
    const gs = await share(K, pK, g);
    const gOg = (await resolveExerciseLinkOg(gs.code, IP))!;
    expect(gOg.image).toEqual({ bytes: gBytes, mime: "image/png", width: 600, height: 750, source: "catalog" });
    expect(exerciseOgImageDataUri(gOg.image!)).toBe(`data:image/png;base64,${Buffer.from(gBytes).toString("base64")}`);

    // Lo que no es JPEG/PNG por magic bytes (satori no lo lee) → sin imagen.
    storageFake.put(BUCKET, gKey, new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]), "image/png");
    expect((await resolveExerciseLinkOg(gs.code, IP))!.image).toBeNull();

    // Storage caído al bajar → sin imagen (la OG genérica con los nombres), nunca un throw.
    storageFake.failOps.add("download");
    expect((await resolveExerciseLinkOg(f.code, IP))!.image).toBeNull();
  });

  it("[DEC-PUB1] paleta del consultorio: en el DTO y en la OG, validada (desconocida → sky), con el mismo costo", async () => {
    const f = await liveOwn();
    const setPalette = (palette: string) => db.tenant.update({ where: { id: K.tenantId }, data: { palette } });
    try {
      for (const p of ["coral", "tmp", "violet", "mint"] as const) {
        await setPalette(p);
        __rateLimitInternals.reset();
        expect((await resolveExerciseLink(f.code, IP))!.palette, p).toBe(p);
        expect((await resolveExerciseLinkOg(f.code, IP))!.palette, p).toBe(p);
      }
      // Un valor viejo o inventado no viaja crudo al HTML (`data-palette`) ni a la OG: sale la de siempre.
      for (const raw of ["neon", "", "sky\"><script>", "TMP"]) {
        await setPalette(raw);
        __rateLimitInternals.reset();
        expect((await resolveExerciseLink(f.code, IP))!.palette, raw).toBe("sky");
        expect((await resolveExerciseLinkOg(f.code, IP))!.palette, raw).toBe("sky");
      }
      // La paleta va en la MISMA lectura del consultorio: un código vivo sigue costando lo mismo que antes y un
      // desconocido, una sentencia (sin oráculo por tiempo, [EJ-PUB4]).
      await setPalette("coral");
      __rateLimitInternals.reset();
      const miss = await measure(() => resolveExerciseLink(code(), IP));
      expect(miss.result).toBeNull();
      expect(miss.m.statements).toBe(1);
      // Un negativo no trae paleta (es el mismo `null` de siempre).
      expect(await resolveExerciseLinkOg(code(), IP)).toBeNull();
    } finally {
      await setPalette("sky");
    }
  });
});
