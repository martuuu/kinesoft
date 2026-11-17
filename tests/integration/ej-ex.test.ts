/**
 * F1 · EJ-EX (W1, REQ3 mínimo §A.5; C-EJ1, C-EJ3, C-EJ5, C-EJ12) · editar y archivar ejercicios PROPIOS, alta con
 * YouTube y defaults de peso/descanso, y la lectura con imágenes.
 *
 * Símbolos REALES: `createExercise`, `updateOwnExercise`, `archiveOwnExercise`, `getExercise` y `listExercises` de
 * `lib/exercises.ts` con el `getActor()` real (solo se mockea la sesión de Supabase con `asUser`) y la firma real de
 * `lib/exercise-images-internal.ts` sobre el Storage fake (se reemplaza SOLO el admin client de supabase-js). Corre en
 * los 3 roles (`test:integration` = kinesoft_app con RLS; `:owner` = BYPASSRLS como prod; `:service`).
 *
 *   [EJ-EX1] editar: CAS ok (campos, video canónico, defaults, slug fijo, `version` nueva, audit solo con NOMBRES de
 *            campo), `version` vieja → stale sin cambios, rango/video inválido → error sin escribir, etiquetas.
 *   [EJ-EX2] archivar: `archivedAt`, audit, sale de la lista y del detalle; dos veces → «ya estaba archivado»; editar
 *            un archivado → «archivado».
 *   [EJ-EX3] permisos y aislamiento (C-EJ3): Titular, Profesional y co-titular sí; Secretaria, Facturación y
 *            Administrador/a no; un global o un propio de OTRO consultorio → «no encontrado» e intacto; sin el módulo
 *            → copy del módulo; consultorio en solo lectura → READ_ONLY_MESSAGE. Nada escribe ni audita.
 *   [EJ-EX4] alta con `videoUrl` (canónico) y defaults; video que no es de YouTube, una lista o defaults fuera de
 *            rango → error y sin fila.
 *   [DEC-MIN1] alta con el gate de rol C-EJ3 (decisión 3, 13-nov): Titular, Profesional y co-titular crean;
 *            Secretaria, Facturación y Administrador/a → copy genérico, sin fila y sin tag global; y
 *            `canCreateOwnExercises()` (lo que usa la UI para ofrecer «Nuevo ejercicio») dice lo mismo.
 *   [DEC-REV1] `ensureTag` (tabla GLOBAL `Tag`) con el mismo gate de rol: los tres de afuera tiran sin crear el tag.
 *   [EJ-EX5] lectura: el detalle de un propio trae sus imágenes en orden con la allow-list exacta del DTO y la URL
 *            firmada (TTL staff 3600), `canEdit` por rol y `version` = updatedAt; la lista trae `imageCount` y los
 *            defaults; un global no trae imágenes ni se puede editar.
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
  canCreateOwnExercises,
  createExercise,
  ensureTag,
  getExercise,
  listExercises,
  updateOwnExercise,
} from "@/lib/exercises";
import { EXERCISE_EDIT_COPY, EXERCISE_VIDEO_COPY } from "@/lib/exercises-types";
import { EXERCISE_IMAGE_DTO_KEYS } from "@/lib/exercise-images-types";
import { MODULE_DENIED_COPY } from "@/lib/tenant-modules";
import { READ_ONLY_MESSAGE } from "@/lib/tenant-access";
import { ForbiddenError, getActor } from "@/lib/session";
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
const YT = "dQw4w9WgXcQ";
const CANON = `https://www.youtube.com/watch?v=${YT}`;
const BUCKET = "exercise-media";

describe.skipIf(!RUN)("EJ-EX · ejercicios propios: editar, archivar, alta con video y lectura con imágenes", () => {
  let db: PrismaClient;
  let K: EphemeralTenant; // Kine Consultorio (ejercicios + catálogo global)
  let B: EphemeralTenant; // otro consultorio Kine
  let G: EphemeralTenant; // Clínica general: sin `ejercicios`
  let R: EphemeralTenant; // Kine que pasa a solo lectura
  let pro: string; // Profesional de K
  let coOwner: string; // co-titular de K
  let sec: string; // Secretaria de K
  let bil: string; // Facturación de K
  let adm: string; // Administrador/a de K
  let exGlobal: string;
  const globals: string[] = [];
  const tagSlugs: string[] = [];
  const s = uniqueSuffix().replace(/[^a-z0-9]/gi, "").toLowerCase();

  const own = async (t: EphemeralTenant, data: Record<string, unknown> = {}) => {
    const ex = await db.exercise.create({
      data: { slug: `ejex-${uniqueSuffix()}`, name: `Propio ${uniqueSuffix()}`, tenantId: t.tenantId, ...data },
    });
    return ex;
  };

  const audits = (tenantId: string, entityId: string) =>
    db.auditEvent.findMany({ where: { tenantId, entityId }, orderBy: { createdAt: "asc" } });

  const snapshot = (id: string) =>
    db.exercise.findUniqueOrThrow({
      where: { id },
      select: {
        name: true,
        slug: true,
        description: true,
        videoUrl: true,
        instructions: true,
        defaultWeightGrams: true,
        defaultRestSeconds: true,
        archivedAt: true,
        updatedAt: true,
        tags: { select: { tag: { select: { slug: true } } } },
      },
    });

  beforeAll(async () => {
    db = ownerClient();
    storageFake.installFetch();
    K = await createEphemeralTenant(db, { saasPlan: "CONSULTORIO" });
    B = await createEphemeralTenant(db, { saasPlan: "CONSULTORIO" });
    G = await createEphemeralTenant(db, { vertical: "GENERAL" });
    R = await createEphemeralTenant(db, { saasPlan: "CONSULTORIO" });
    pro = (await addPractitioner(db, K)).userId;
    coOwner = (await addPractitioner(db, K)).userId;
    await db.membership.update({
      where: { userId_tenantId: { userId: coOwner, tenantId: K.tenantId } },
      data: { grantCoOwner: true },
    });
    sec = (await addStaff(db, K, "ASSISTANT")).userId;
    bil = (await addStaff(db, K, "BILLING", { grantBilling: true })).userId;
    adm = (await addStaff(db, K, "ADMIN", { grantSettings: true, grantBilling: true })).userId;
    const g = await db.exercise.create({ data: { slug: `ejex-g-${uniqueSuffix()}`, name: `Global EX ${s}`, tenantId: null } });
    exGlobal = g.id;
    globals.push(g.id);
  });

  afterEach(() => {
    asUser(K.userId);
    delete process.env.TENANT_ACCESS_ENFORCEMENT;
  });

  afterAll(async () => {
    storageFake.uninstallFetch();
    storageFake.reset();
    if (!db) return;
    await K?.cleanup();
    await B?.cleanup();
    await G?.cleanup();
    await R?.cleanup();
    if (globals.length) await db.exercise.deleteMany({ where: { id: { in: globals } } });
    if (tagSlugs.length) {
      await db.exerciseTag.deleteMany({ where: { tag: { slug: { in: tagSlugs } } } });
      await db.tag.deleteMany({ where: { slug: { in: tagSlugs } } });
    }
    await db.$disconnect();
  });

  // ── [EJ-EX1] editar con CAS ──────────────────────────────────────────────────────────────────────────────────────

  it("[EJ-EX1] editar un propio: CAS ok, video canónico, defaults, slug fijo, audit sin valores; stale y rangos no escriben", async () => {
    asUser(K.userId);
    const muscle = `Gluteo ${s}`;
    const goal = `Objetivo ${s}`;
    const muscleSlug = `gluteo-${s}`;
    const goalSlug = `objetivo-${s}`;
    tagSlugs.push(muscleSlug, goalSlug, `isquios-${s}`);
    await db.tag.create({ data: { slug: goalSlug, label: goal, kind: "GOAL" } });
    const created = await createExercise({ name: `Puente ${s}`, muscleGroups: muscle, tagSlugs: [goalSlug] });
    if (!created.ok) throw new Error(created.error);
    const id = created.data.id;
    const before = await snapshot(id);
    expect(before.tags.map((t) => t.tag.slug).sort()).toEqual([goalSlug, muscleSlug].sort());

    const read = await getExercise(created.data.slug);
    expect(read?.version).toBe(before.updatedAt.toISOString());

    const r = await updateOwnExercise({
      id,
      expectedUpdatedAt: read!.version,
      name: `Puente unilateral ${s}`,
      description: "  ",
      videoUrl: `https://youtu.be/${YT}?t=10`,
      defaultWeightGrams: 2500,
      defaultRestSeconds: 90,
      instructions: "Subí la cadera",
    });
    expect(r).toMatchObject({ ok: true });
    if (!r.ok) return;
    const after = await snapshot(id);
    expect(after).toMatchObject({
      name: `Puente unilateral ${s}`,
      slug: created.data.slug, // el slug es la URL del detalle: no cambia al renombrar
      description: null,
      videoUrl: CANON,
      defaultWeightGrams: 2500,
      defaultRestSeconds: 90,
      instructions: "Subí la cadera",
    });
    expect(after.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
    expect(r.data).toEqual({ id, slug: created.data.slug, version: after.updatedAt.toISOString() });
    // Sin `tagSlugs` las etiquetas quedan como estaban.
    expect(after.tags.map((t) => t.tag.slug).sort()).toEqual([goalSlug, muscleSlug].sort());

    const ev = (await audits(K.tenantId, id)).filter((a) => a.action === "exercise.update");
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ entity: "Exercise", actorId: K.userId });
    const payload = ev[0].payload as { fields: string[] };
    expect(payload.fields.sort()).toEqual(
      // Solo lo que cambió de verdad: `description` "  " → null ya era null.
      ["defaultRestSeconds", "defaultWeightGrams", "instructions", "name", "videoUrl"].sort()
    );
    // Solo ids y nombres de campo (C-EJ12): ni el nombre nuevo ni la indicación.
    expect(JSON.stringify(ev[0].payload)).not.toContain("Puente");
    expect(JSON.stringify(ev[0].payload)).not.toContain("cadera");

    // Stale: la `version` vieja no pisa nada ni audita.
    const stale = await updateOwnExercise({ id, expectedUpdatedAt: read!.version, name: "Pisado" });
    expect(stale).toEqual({ ok: false, error: EXERCISE_EDIT_COPY.stale });
    expect(await snapshot(id)).toEqual(after);

    // Rangos (CHECK de M31) y video inválido: zod corta antes de escribir.
    for (const bad of [
      { defaultWeightGrams: 0 },
      { defaultWeightGrams: 300_001 },
      { defaultRestSeconds: 901 },
      { defaultRestSeconds: 1.5 },
      { name: "   " },
    ]) {
      const x = await updateOwnExercise({ id, expectedUpdatedAt: r.data.version, ...bad });
      expect(x.ok, JSON.stringify(bad)).toBe(false);
    }
    const playlist = await updateOwnExercise({
      id,
      expectedUpdatedAt: r.data.version,
      videoUrl: "https://www.youtube.com/playlist?list=PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG",
    });
    expect(playlist).toMatchObject({ ok: false, error: EXERCISE_VIDEO_COPY.notVideo });
    const evil = await updateOwnExercise({ id, expectedUpdatedAt: r.data.version, videoUrl: "javascript:alert(1)" });
    expect(evil.ok).toBe(false);
    expect(await snapshot(id)).toEqual(after);
    expect((await audits(K.tenantId, id)).filter((a) => a.action === "exercise.update")).toHaveLength(1);

    // Etiquetas: `tagSlugs` reemplaza el conjunto elegido; las automáticas salen del texto (el nuevo).
    const t = await updateOwnExercise({
      id,
      expectedUpdatedAt: r.data.version,
      tagSlugs: [],
      muscleGroups: `Isquios ${s}`,
      videoUrl: "",
    });
    expect(t).toMatchObject({ ok: true });
    const tagged = await snapshot(id);
    expect(tagged.tags.map((x) => x.tag.slug)).toEqual([`isquios-${s}`]);
    expect(tagged.videoUrl).toBeNull(); // "" borra el video
  });

  // ── [EJ-EX2] archivar ────────────────────────────────────────────────────────────────────────────────────────────

  it("[EJ-EX2] archivar un propio: sale de la lista y del detalle, audita; dos veces o editar un archivado → copy", async () => {
    asUser(pro);
    // CF6a (C-EJP5, D-CF6-A24): archiva el AUTOR. Antes la fila no tenía autor y la archivaba cualquier Profesional;
    // desde CF6a un propio sin autor lo administran solo Titular y Co-titular ([CF6-EJP-EX4] / [CF6-EJP-EX6]).
    const ex = await own(K, { name: `Archivable ${s}`, createdById: pro });
    const r = await archiveOwnExercise({ id: ex.id });
    expect(r).toEqual({ ok: true, data: { id: ex.id } });
    const row = await snapshot(ex.id);
    expect(row.archivedAt).not.toBeNull();
    const ev = (await audits(K.tenantId, ex.id)).filter((a) => a.action === "exercise.archive");
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ entity: "Exercise", actorId: pro });

    expect((await listExercises({ privateOnly: true, kind: "all" })).map((e) => e.id)).not.toContain(ex.id);
    expect(await getExercise(ex.slug)).toBeNull();

    expect(await archiveOwnExercise({ id: ex.id })).toEqual({ ok: false, error: EXERCISE_EDIT_COPY.alreadyArchived });
    expect(
      await updateOwnExercise({ id: ex.id, expectedUpdatedAt: row.updatedAt.toISOString(), name: "Revivido" })
    ).toEqual({ ok: false, error: EXERCISE_EDIT_COPY.archived });
    expect((await snapshot(ex.id)).name).toBe(`Archivable ${s}`);
    expect((await audits(K.tenantId, ex.id)).filter((a) => a.action === "exercise.archive")).toHaveLength(1);
  });

  // ── [EJ-EX3] permisos y aislamiento ──────────────────────────────────────────────────────────────────────────────

  it("[EJ-EX3] permisos: Titular, Profesional y co-titular sí; Secretaria, Facturación y Administrador/a no", async () => {
    // CF6a (C-EJP5, D-CF6-A24): el gate de ROL sigue igual, pero desde CF6a cada uno edita lo que CREÓ (el veredicto de
    // autoría lo prueba `cf6-ejp-ex`). Antes los tres editaban la MISMA fila sin autor; hoy un Profesional ya no
    // administra un propio ajeno, así que cada rol permitido edita el suyo (3 filas, 1 audit cada una).
    const editable: { id: string; version: string }[] = [];
    for (const [who, uid] of [
      ["Titular", K.userId],
      ["Profesional", pro],
      ["Co-titular", coOwner],
    ] as const) {
      const mine = await own(K, { name: `Permisos ${who} ${s}`, createdById: uid });
      asUser(uid);
      const r = await updateOwnExercise({ id: mine.id, expectedUpdatedAt: mine.updatedAt.toISOString(), cues: `Por ${who}` });
      expect(r.ok, who).toBe(true);
      if (r.ok) editable.push({ id: mine.id, version: r.data.version });
      expect((await audits(K.tenantId, mine.id)).filter((a) => a.action === "exercise.update"), who).toHaveLength(1);
    }
    expect(editable).toHaveLength(3);
    // Los roles que no crean rebotan por ROL (antes que la autoría) en la fila del Titular, que es de su consultorio.
    const ex = { id: editable[0].id };
    const version = editable[0].version;
    const okRow = await snapshot(ex.id);
    expect(okRow.archivedAt).toBeNull();
    const auditCount = (await audits(K.tenantId, ex.id)).length;
    expect(auditCount).toBe(1);

    for (const [who, uid] of [
      ["Secretaria", sec],
      ["Facturación", bil],
      ["Administrador/a", adm],
    ] as const) {
      asUser(uid);
      expect(await updateOwnExercise({ id: ex.id, expectedUpdatedAt: version, cues: who }), who).toEqual({
        ok: false,
        error: EXERCISE_EDIT_COPY.forbidden,
      });
      expect(await archiveOwnExercise({ id: ex.id }), who).toEqual({ ok: false, error: EXERCISE_EDIT_COPY.forbidden });
    }
    expect(await snapshot(ex.id)).toEqual(okRow);
    expect((await audits(K.tenantId, ex.id)).length).toBe(auditCount);
  });

  it("[EJ-EX3] aislamiento: un global y un propio de otro consultorio no se tocan; sin módulo; solo lectura", async () => {
    asUser(K.userId);
    const g = await snapshot(exGlobal);
    const exB = await own(B, { name: `Ajeno ${s}` });
    const bRow = await snapshot(exB.id);
    for (const id of [exGlobal, exB.id]) {
      const before = await snapshot(id);
      expect(
        await updateOwnExercise({ id, expectedUpdatedAt: before.updatedAt.toISOString(), name: "Pisado" })
      ).toEqual({ ok: false, error: EXERCISE_EDIT_COPY.notFound });
      expect(await archiveOwnExercise({ id })).toEqual({ ok: false, error: EXERCISE_EDIT_COPY.notFound });
    }
    expect(await snapshot(exGlobal)).toEqual(g);
    expect(await snapshot(exB.id)).toEqual(bRow);
    expect(await db.auditEvent.count({ where: { entityId: { in: [exGlobal, exB.id] } } })).toBe(0);

    // Sin el módulo `ejercicios` (Clínica general): copy del módulo, aunque la fila sea suya.
    asUser(G.userId);
    const exG = await own(G);
    const gBefore = await snapshot(exG.id);
    expect(
      await updateOwnExercise({ id: exG.id, expectedUpdatedAt: gBefore.updatedAt.toISOString(), name: "X" })
    ).toEqual({ ok: false, error: MODULE_DENIED_COPY.ejercicios });
    expect(await archiveOwnExercise({ id: exG.id })).toEqual({ ok: false, error: MODULE_DENIED_COPY.ejercicios });
    expect(await snapshot(exG.id)).toEqual(gBefore);

    // Solo lectura (suscripción cancelada + enforce): ni editar ni archivar.
    const exR = await own(R);
    const rBefore = await snapshot(exR.id);
    await db.tenant.update({ where: { id: R.tenantId }, data: { subscriptionStatus: "CANCELLED" } });
    process.env.TENANT_ACCESS_ENFORCEMENT = "enforce";
    asUser(R.userId);
    expect((await getActor()).access.mode).toBe("read_only");
    expect(
      await updateOwnExercise({ id: exR.id, expectedUpdatedAt: rBefore.updatedAt.toISOString(), name: "X" })
    ).toEqual({ ok: false, error: READ_ONLY_MESSAGE });
    expect(await archiveOwnExercise({ id: exR.id })).toEqual({ ok: false, error: READ_ONLY_MESSAGE });
    expect(await snapshot(exR.id)).toEqual(rBefore);
    expect(await db.auditEvent.count({ where: { entityId: { in: [exG.id, exR.id] } } })).toBe(0);
  });

  // ── [EJ-EX4] alta con video y defaults ───────────────────────────────────────────────────────────────────────────

  it("[EJ-EX4] alta con YouTube (canónico) y defaults; video o rangos inválidos → error sin fila", async () => {
    asUser(K.userId);
    const r = await createExercise({
      name: `Con video ${s}`,
      videoUrl: `youtube.com/shorts/${YT}`,
      defaultWeightGrams: 500,
      defaultRestSeconds: 45,
    });
    expect(r).toMatchObject({ ok: true });
    if (!r.ok) return;
    const row = await db.exercise.findUniqueOrThrow({ where: { id: r.data.id } });
    expect(row).toMatchObject({ tenantId: K.tenantId, videoUrl: CANON, defaultWeightGrams: 500, defaultRestSeconds: 45 });

    const bare = await createExercise({ name: `Sin video ${s}` });
    expect(bare.ok).toBe(true);
    if (bare.ok) {
      expect(await db.exercise.findUniqueOrThrow({ where: { id: bare.data.id } })).toMatchObject({
        videoUrl: null,
        defaultWeightGrams: null,
        defaultRestSeconds: null,
      });
    }

    const count = () => db.exercise.count({ where: { tenantId: K.tenantId, name: { startsWith: `Malo ${s}` } } });
    for (const bad of [
      { videoUrl: "https://vimeo.com/123" },
      { videoUrl: "https://www.youtube.com/playlist?list=PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG" },
      { defaultWeightGrams: 0 },
      { defaultRestSeconds: 1000 },
    ]) {
      const x = await createExercise({ name: `Malo ${s} ${Object.keys(bad)[0]}`, ...bad });
      expect(x.ok, JSON.stringify(bad)).toBe(false);
    }
    expect(await count()).toBe(0);
  });

  // ── [DEC-MIN1] alta con el gate de rol (decisión 3 de Martin, 13-nov: la Secretaria NO crea ejercicios) ─────────

  it("[DEC-MIN1] alta: Titular, Profesional y co-titular sí; Secretaria, Facturación y Administrador/a no (sin fila ni tag global)", async () => {
    for (const [who, uid] of [
      ["Titular", K.userId],
      ["Profesional", pro],
      ["Co-titular", coOwner],
    ] as const) {
      asUser(uid);
      expect(await canCreateOwnExercises(), who).toBe(true);
      const r = await createExercise({ name: `Alta ${who} ${s}` });
      expect(r.ok, who).toBe(true);
    }
    expect(await db.exercise.count({ where: { tenantId: K.tenantId, name: { startsWith: "Alta " } } })).toBe(3);

    // El texto libre de músculo crearía un `Tag` GLOBAL (tabla sin RLS) antes de la tx: el corte va antes.
    const muscle = `decmin${s}`;
    for (const [who, uid] of [
      ["Secretaria", sec],
      ["Facturación", bil],
      ["Administrador/a", adm],
    ] as const) {
      asUser(uid);
      expect(await canCreateOwnExercises(), who).toBe(false);
      const r = await createExercise({ name: `Prohibido ${who} ${s}`, muscleGroups: muscle });
      expect(r, who).toEqual({ ok: false, error: expect.stringMatching(/Titular o un profesional/) });
    }
    expect(await db.exercise.count({ where: { tenantId: K.tenantId, name: { startsWith: "Prohibido " } } })).toBe(0);
    expect(await db.tag.count({ where: { slug: { contains: muscle } } })).toBe(0);
  });

  // DEC-REV: `ensureTag` (el «crear etiqueta» del combo del alta/edición) escribe en la tabla GLOBAL `Tag` y solo tenía
  // el corte de módulo: por RPC la Secretaria seguía creando etiquetas globales aunque ya no puede crear ni editar
  // ejercicios. Mismo gate de rol C-EJ3, tirando (contrato C-EV4).
  it("[DEC-REV1] ensureTag: Titular, Profesional y co-titular sí; Secretaria, Facturación y Administrador/a tiran sin crear el tag", async () => {
    for (const [who, uid] of [
      ["Titular", K.userId],
      ["Profesional", pro],
      ["Co-titular", coOwner],
    ] as const) {
      asUser(uid);
      const r = await ensureTag(`decrev ok ${who} ${s}`);
      expect(r.slug, who).toBeTruthy();
    }
    const label = `decrev no ${s}`;
    for (const [who, uid] of [
      ["Secretaria", sec],
      ["Facturación", bil],
      ["Administrador/a", adm],
    ] as const) {
      asUser(uid);
      await expect(ensureTag(label), who).rejects.toBeInstanceOf(ForbiddenError);
    }
    expect(await db.tag.count({ where: { label } })).toBe(0);
  });

  // ── [EJ-EX5] lectura con imágenes ────────────────────────────────────────────────────────────────────────────────

  it("[EJ-EX5] detalle con imágenes ordenadas y firmadas, `canEdit` por rol, `imageCount` en la lista", async () => {
    asUser(K.userId);
    const ex = await own(K, { name: `Con fotos ${s}`, defaultWeightGrams: 1500, defaultRestSeconds: 60 });
    const ids: string[] = [];
    for (const [position, caption] of [
      [2, "Paso 3"],
      [0, null],
      [1, "Paso 2"],
    ] as const) {
      const id = `ejex${uniqueSuffix().replace(/[^a-z0-9]/gi, "")}`.slice(0, 25);
      const storageKey = `tenants/${K.tenantId}/exercises/${ex.id}/${id}.jpg`;
      storageFake.put(BUCKET, storageKey, new Uint8Array([0xff, 0xd8, 0xff]), "image/jpeg");
      await db.exerciseImage.create({
        data: {
          id,
          tenantId: K.tenantId,
          exerciseId: ex.id,
          position,
          storageKey,
          mime: "image/jpeg",
          width: 1080,
          height: 1350,
          sizeBytes: 3,
          caption,
          createdByUserId: K.userId,
        },
      });
      ids[position] = id;
    }

    const d = await getExercise(ex.slug);
    expect(d).not.toBeNull();
    expect(d!.isPrivate).toBe(true);
    expect(d!.canEdit).toBe(true);
    expect(d!.version).toBe(ex.updatedAt.toISOString());
    expect(d!.images.map((i) => i.id)).toEqual(ids);
    expect(d!.images.map((i) => i.position)).toEqual([0, 1, 2]);
    expect(d!.images.map((i) => i.caption)).toEqual([null, "Paso 2", "Paso 3"]);
    for (const img of d!.images) {
      expect(Object.keys(img).sort()).toEqual([...EXERCISE_IMAGE_DTO_KEYS].sort());
      expect(img).toMatchObject({ width: 1080, height: 1350 });
      expect(img.url).toMatch(/^https:\/\/storage\.fake\/object\/exercise-media\/.+\?ttl=3600$/);
    }

    // La Secretaria lee el detalle pero no ve «Editar».
    asUser(sec);
    const dSec = await getExercise(ex.slug);
    expect(dSec?.canEdit).toBe(false);
    expect(dSec?.images).toHaveLength(3);
    // [F1-INT2] (W1-REV-5) Sin «Editar» no hay conjunto del editor.
    expect(dSec?.editorImages).toEqual([]);

    // [F1-INT2] Objeto perdido en Storage: la galería lo omite, el editor lo recibe con `url: ""` para poder borrarlo
    // (y el reorden sigue teniendo el conjunto exacto).
    asUser(K.userId);
    const lost = await db.exerciseImage.findUniqueOrThrow({ where: { id: ids[1] } });
    storageFake.objects.delete(storageFake.id(BUCKET, lost.storageKey));
    const dLost = await getExercise(ex.slug);
    expect(dLost!.images.map((i) => i.id)).toEqual([ids[0], ids[2]]);
    expect(dLost!.editorImages.map((i) => [i.id, i.url === ""])).toEqual([
      [ids[0], false],
      [ids[1], true],
      [ids[2], false],
    ]);

    // Lista: insignia «N fotos» y los defaults.
    asUser(K.userId);
    const rows = await listExercises({ privateOnly: true, kind: "all" });
    const mine = rows.find((r) => r.id === ex.id);
    expect(mine).toMatchObject({ imageCount: 3, defaultWeightGrams: 1500, defaultRestSeconds: 60, isPrivate: true });
    const all = await listExercises({ kind: "all", q: `Global EX ${s}` });
    expect(all.find((r) => r.id === exGlobal)).toMatchObject({ imageCount: 0, isPrivate: false });

    // Un global: sin imágenes de tenant y sin «Editar» (es de Plataforma).
    const g = await db.exercise.findUniqueOrThrow({ where: { id: exGlobal } });
    const dg = await getExercise(g.slug);
    expect(dg).toMatchObject({ isPrivate: false, canEdit: false, images: [] });

    // B no ve las imágenes de K ni por el detalle (el ejercicio no es suyo).
    asUser(B.userId);
    expect(await getExercise(ex.slug)).toBeNull();
  });
});
