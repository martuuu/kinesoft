"use server";

/**
 * Exercise library — global catalog with practitioner-create support.
 *
 * Reads (`listExercises`, `getExercise`, `loadFilterFacets`) plus
 * mutations: `createExercise` for new custom exercises and `ensureTag`
 * for the tag-combobox create-on-the-fly flow.
 */
import { revalidatePath, revalidateTag, unstable_cache } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { runWithRls } from "@/lib/rls";
import { readOnlyFailure, withReadOnlyResult } from "@/lib/read-only-result";
import { escapeLike } from "@/lib/email-match";
import { rateLimit, rateLimitedMessage } from "@/lib/rate-limit";
import { Prisma, TagKind } from "@prisma/client";
import { getActor, ForbiddenError, assertWritable, writableError } from "@/lib/session";
import { modulesFor, moduleDeniedCopy, MODULE_DENIED_COPY } from "@/lib/tenant-modules";
import { gatingForActor } from "@/lib/plan-gating";
import { tags as cacheTags, ttl } from "@/lib/cache-tags";
import type { ActionResult } from "@/lib/validation";
import { auditInTx } from "@/lib/audit";
import { archiveStamp, auditArchiveInTx, restoreArchivedFor } from "@/lib/archive-internal";
import { getMemberAccess } from "@/lib/authz";
import { listSignedExerciseImages } from "@/lib/exercise-images-internal";
import type { ExerciseImageDTO } from "@/lib/exercise-images-types";

import type {
  ArchiveOwnExerciseInput,
  ExerciseRow,
  ExerciseFilters,
  FilterFacets,
  UpdateOwnExerciseInput,
  UpdateOwnExerciseResult,
} from "@/lib/exercises-types";
import {
  EXERCISE_DEFAULT_REST_SECONDS_MAX,
  EXERCISE_DEFAULT_WEIGHT_GRAMS_MAX,
  EXERCISE_EDIT_COPY,
  TENANT_CREATABLE_TAG_KINDS,
  canEditOwnExercises,
  isReservedTagSlug,
  normalizeExerciseVideoUrl,
} from "@/lib/exercises-types";
import { DISCIPLINE_TAG_SLUGS } from "@/lib/plans-constants";

// ──────────────────────────────────────────────────────────────────────
// PV · HD-3: schemas de entrada (const NO exportadas: este archivo es "use server").
//
// Next expone todo export de un "use server" como RPC: lo que llega no es lo que manda la UI, es lo que
// quiera mandar un cliente. Sin topes, `createExercise` creaba un `Tag` GLOBAL (tabla compartida por todos
// los consultorios, sin RLS) por cada etiqueta separada por coma del texto libre — miles por llamada —,
// `listExercises` devolvía la tabla entera sin `take` y cualquier string podía pesar hasta el límite de
// body de 4.5mb. Un tipo inesperado (`q` como array) tiraba la action en `q.trim`.
// ──────────────────────────────────────────────────────────────────────

/** Tope de filas de `listExercises` (hoy el catálogo global + propios está muy por debajo). */
const EXERCISE_LIST_MAX = 1000;
/** Auto-tags del texto libre (grupo muscular / equipamiento): como mucho 10 por campo, de ≤40 caracteres. */
const AUTO_TAGS_PER_FIELD = 10;
const AUTO_TAG_LABEL_MAX = 40;

const ShortFilter = z.string().max(64).optional();

/** `ensureTag` (PV-Z, ZA B3): string, sin espacios en los bordes, 1..AUTO_TAG_LABEL_MAX. */
const EnsureTagLabel = z.string().trim().min(1).max(AUTO_TAG_LABEL_MAX);

const ListExercisesInput = z.object({
  q: z.string().max(100).optional(),
  difficulty: z.number().int().min(1).max(5).optional(),
  muscleGroup: ShortFilter,
  equipment: ShortFilter,
  conditionSlug: ShortFilter,
  favouritesOnly: z.boolean().optional(),
  privateOnly: z.boolean().optional(),
  kind: z.enum(["EXERCISE", "MANUAL_THERAPY", "all"]).optional(),
  disciplineSlug: ShortFilter,
});

/** Los números se clampean abajo como siempre; acá solo se exige que sean finitos (NaN/Infinity → rechazo). */
const FiniteNumber = z.number().finite().optional();

/**
 * F1 (C-EJ5): defaults de peso (g) y descanso (s) de un propio. Mismos rangos que el CHECK `Exercise_f1_defaults_check`
 * de M31: zod corta antes con copy en vez de un 23514. Enteros (la UI convierte kg con coma a gramos). `null` = sin.
 */
const DefaultWeightGrams = z
  .number()
  .int("El peso tiene que ser un número entero de gramos.")
  .min(1, "El peso tiene que ser mayor que 0.")
  .max(EXERCISE_DEFAULT_WEIGHT_GRAMS_MAX, "El peso puede ser hasta 300 kg.")
  .nullable()
  .optional();
const DefaultRestSeconds = z
  .number()
  .int("El descanso tiene que ser un número entero de segundos.")
  .min(1, "El descanso tiene que ser mayor que 0.")
  .max(EXERCISE_DEFAULT_REST_SECONDS_MAX, "El descanso puede ser hasta 15 minutos.")
  .nullable()
  .optional();
/** El link crudo (se normaliza con `normalizeExerciseVideoUrl` después de zod); el tope es el del parser. */
const VideoUrlRaw = z.string().max(2048, "El link es demasiado largo.").nullable().optional();

const CreateExerciseInput = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Nombre requerido.")
    .max(120, "El nombre puede tener hasta 120 caracteres."),
  description: z.string().max(2000, "La descripción puede tener hasta 2000 caracteres.").optional(),
  difficulty: FiniteNumber,
  defaultSets: FiniteNumber,
  defaultReps: FiniteNumber,
  equipment: z.string().max(200, "El equipamiento puede tener hasta 200 caracteres.").optional(),
  muscleGroups: z.string().max(200, "El grupo muscular puede tener hasta 200 caracteres.").optional(),
  cues: z.string().max(2000, "Las indicaciones pueden tener hasta 2000 caracteres.").optional(),
  instructions: z.string().max(4000, "Las instrucciones pueden tener hasta 4000 caracteres.").optional(),
  tagSlugs: z.array(z.string().min(1).max(64)).max(20, "Podés elegir hasta 20 etiquetas.").optional(),
  kind: z.enum(["EXERCISE", "MANUAL_THERAPY"]).optional(),
  visibility: z.literal("private").optional(),
  // F1 (EJ-EX): YouTube (C-EJ1) y defaults de peso/descanso (C-EJ5).
  videoUrl: VideoUrlRaw,
  defaultWeightGrams: DefaultWeightGrams,
  defaultRestSeconds: DefaultRestSeconds,
});

/**
 * F1 (EJ-EX, REQ3 mínimo §A.5): editar un propio. Parche: lo ausente no se toca. A diferencia del alta, los números
 * NO se clampean: un valor fuera de rango es un error (en una edición, cambiar en silencio lo que el profesional
 * escribió es peor que avisarle). `.strict()`: una clave de más por RPC (`tenantId`, `kind`, `slug`) se rechaza.
 */
const UpdateOwnExerciseSchema = z
  .object({
    id: z.string().min(1).max(64),
    expectedUpdatedAt: z.string().datetime(),
    name: z
      .string()
      .trim()
      .min(1, "Nombre requerido.")
      .max(120, "El nombre puede tener hasta 120 caracteres.")
      .optional(),
    description: z.string().max(2000, "La descripción puede tener hasta 2000 caracteres.").nullable().optional(),
    difficulty: z.number().int().min(1).max(5).optional(),
    defaultSets: z.number().int().min(1).max(10).nullable().optional(),
    defaultReps: z.number().int().min(1).max(100).nullable().optional(),
    equipment: z.string().max(200, "El equipamiento puede tener hasta 200 caracteres.").nullable().optional(),
    muscleGroups: z.string().max(200, "El grupo muscular puede tener hasta 200 caracteres.").nullable().optional(),
    cues: z.string().max(2000, "Las indicaciones pueden tener hasta 2000 caracteres.").nullable().optional(),
    instructions: z.string().max(4000, "Las instrucciones pueden tener hasta 4000 caracteres.").nullable().optional(),
    videoUrl: VideoUrlRaw,
    defaultWeightGrams: DefaultWeightGrams,
    defaultRestSeconds: DefaultRestSeconds,
    tagSlugs: z.array(z.string().min(1).max(64)).max(20, "Podés elegir hasta 20 etiquetas.").optional(),
  })
  .strict();

const ArchiveOwnExerciseSchema = z.object({ id: z.string().min(1).max(64) }).strict();

/**
 * Planes P2 (S13x): fragmento `where` del filtro por disciplina. Con ese tag
 * **o** sin ninguno de los dos tags DISCIPLINE (un ejercicio genérico sirve
 * para kine y para osteo). Si el slug no es un tag DISCIPLINE existente (M1 no
 * aplicada, slug inventado o de otro kind) no filtra: mejor la biblioteca
 * completa que una vacía por un parámetro roto.
 */
async function disciplineWhere(
  tenantId: string,
  disciplineSlug: string | undefined,
): Promise<Prisma.ExerciseWhereInput> {
  if (!disciplineSlug) return {};
  const all = Object.values(DISCIPLINE_TAG_SLUGS) as string[];
  if (!all.includes(disciplineSlug)) return {};
  const tag = await runWithRls(tenantId, (tx) =>
    tx.tag.findFirst({ where: { slug: disciplineSlug, kind: "DISCIPLINE" }, select: { id: true } }),
  );
  if (!tag) return {};
  return {
    OR: [
      { tags: { some: { tagId: tag.id } } },
      { tags: { none: { tag: { slug: { in: all }, kind: "DISCIPLINE" } } } },
    ],
  };
}

export async function listExercises(input: ExerciseFilters = {}): Promise<ExerciseRow[]> {
  const actor = await getActor();
  // HD-3: una lectura con filtros inválidos devuelve vacío (no tira): mismo contrato que un filtro sin resultados.
  const parsed = ListExercisesInput.safeParse(input ?? {});
  if (!parsed.success) return [];
  const f: ExerciseFilters = parsed.data;
  const gate = await gatingForActor();
  const q = f.q?.trim();
  const qLike = q ? escapeLike(q) : q;
  const discipline = await disciplineWhere(actor.tenantId, f.disciplineSlug);

  // Default to EXERCISE-only so existing callers (Biblioteca) don't
  // suddenly start seeing manual-therapy maneuvers mixed in. The unified
  // picker in session modals passes `kind: "all"` to opt out.
  const kindFilter: Prisma.ExerciseWhereInput =
    f.kind === "all"
      ? {}
      : f.kind === "MANUAL_THERAPY"
        ? { kind: "MANUAL_THERAPY" }
        : { kind: "EXERCISE" };

  const where: Prisma.ExerciseWhereInput = {
    AND: [
      gate.visibility,
      kindFilter,
      discipline,
      // EV1-E1: Prisma pasa el valor de `contains` tal cual al ILIKE (`'%' || q || '%'`, verificado contra
      // Postgres): sin escapar, buscar «_» o «%» matcheaba cualquier cosa. `escapeLike` (lib/email-match.ts).
      qLike
        ? {
            OR: [
              { name: { contains: qLike, mode: "insensitive" } },
              { description: { contains: qLike, mode: "insensitive" } },
              { muscleGroups: { contains: qLike, mode: "insensitive" } },
              { tags: { some: { tag: { label: { contains: qLike, mode: "insensitive" } } } } },
            ],
          }
        : {},
      { archivedAt: null },
      f.difficulty != null ? { difficulty: f.difficulty } : {},
      f.muscleGroup ? { tags: { some: { tag: { kind: "MUSCLE_GROUP", label: f.muscleGroup } } } } : {},
      f.equipment ? { tags: { some: { tag: { kind: "EQUIPMENT", label: f.equipment } } } } : {},
      f.conditionSlug
        ? { conditions: { some: { condition: { slug: f.conditionSlug } } } }
        : {},
      f.privateOnly ? { tenantId: actor.tenantId } : {},
      f.favouritesOnly && actor.userId
        ? { favorites: { some: { userId: actor.userId, tenantId: actor.tenantId } } }
        : {},
    ],
  };

  const rows = await runWithRls(actor.tenantId, (tx) => tx.exercise.findMany({
    where,
    orderBy: [{ difficulty: "asc" }, { name: "asc" }],
    // HD-3: antes sin `take` (la tabla entera por RPC).
    take: EXERCISE_LIST_MAX,
    include: {
      conditions: {
        include: { condition: { select: { slug: true, name: true } } },
        take: 5,
      },
      // F1 (EJ-EX): `images` = insignia «N fotos» (solo propios tienen filas en ExerciseImage; un global da 0). La FK
      // compuesta de M31 ata cada imagen a un ejercicio de SU consultorio, así que el conteo no cruza tenants aunque
      // la conexión sea BYPASSRLS.
      _count: { select: { conditions: true, images: true } },
      favorites: actor.userId
        ? { where: { userId: actor.userId }, select: { id: true }, take: 1 }
        : false,
    },
  }));
  return rows.map((e) => ({
    id: e.id,
    slug: e.slug,
    name: e.name,
    description: e.description,
    difficulty: e.difficulty,
    defaultSets: e.defaultSets,
    defaultReps: e.defaultReps,
    durationSeconds: e.durationSeconds,
    equipment: e.equipment,
    muscleGroups: e.muscleGroups,
    cues: e.cues,
    instructions: e.instructions,
    videoUrl: e.videoUrl,
    kind: e.kind,
    isPrivate: e.tenantId === actor.tenantId,
    isBasic: e.isBasic,
    isFavourite: Array.isArray(e.favorites) ? e.favorites.length > 0 : false,
    conditionsCount: e._count.conditions,
    conditions: e.conditions.map((c) => ({
      slug: c.condition.slug,
      name: c.condition.name,
      relation: c.relation,
    })),
    imageCount: e._count.images,
    defaultWeightGrams: e.defaultWeightGrams,
    defaultRestSeconds: e.defaultRestSeconds,
  }));
}

/**
 * Detalle de un ejercicio (lector de la biblioteca y editor). La fila sale del cache por slug como siempre; F1 (EJ-EX)
 * le suma, FUERA del cache:
 *   - `images`: las imágenes 4:5 de un PROPIO, en orden y firmadas por id (C-EJ4, TTL staff 3600 s). No pueden ir en
 *     el cache: la URL firmada vence en 1 h y el slot vive `ttl.long`; además una imagen nueva no invalida el slot.
 *     Las que no se pudieron firmar se omiten (la galería no pinta un hueco).
 *   - `editorImages`: el conjunto COMPLETO para el editor (solo con `canEdit`; si no, `[]`), con `url: ""` en las que
 *     no se pudieron firmar. Integrador F1 W1 (W1-REV-5): con la lista filtrada, una imagen cuyo objeto se perdió no
 *     se podía borrar desde la UI y cada reorden daba «Actualizá la página» (el reorden exige el conjunto exacto).
 *     Las firmas van FUERA de `runWithRls` (W1-REV-6): son hasta 10 llamadas HTTP a Storage y dentro de la tx
 *     retenían una conexión del pool; la lectura va por el firmador con `where: { tenantId }` a mano, como el portal.
 *   - `version`: `Exercise.updatedAt` leído AHORA, no del cache: es el token del CAS de `updateOwnExercise` y uno
 *     cacheado daría «Alguien lo cambió» falso después de que otro editara (o el cache JSON lo devuelve como string).
 *   - `isPrivate` / `canEdit`: propio del consultorio y quién lo puede editar (C-EJ3, `canEditOwnExercises`).
 * Un propio archivado entre el cache y la lectura fresca → null (como si no existiera).
 */
export async function getExercise(slug: string) {
  const actor = await getActor();
  const row = await getExerciseCached(actor, slug);
  if (!row) return null;
  const isPrivate = row.tenantId === actor.tenantId;
  let version = new Date(row.updatedAt).toISOString();
  let images: ExerciseImageDTO[] = [];
  let editorImages: ExerciseImageDTO[] = [];
  if (isPrivate) {
    const cur = await runWithRls(actor.tenantId, (tx) =>
      tx.exercise.findFirst({
        where: { id: row.id, tenantId: actor.tenantId, archivedAt: null },
        select: { updatedAt: true },
      })
    );
    if (!cur) return null;
    version = cur.updatedAt.toISOString();
  }
  // Mismo gate que `updateOwnExercise` (C-EJ3), para que la UI no ofrezca «Editar» a quien después rebotaría
  // (también en solo lectura).
  const canEdit =
    isPrivate &&
    !writableError(actor) &&
    modulesFor(actor.entitlements).has("ejercicios") &&
    canEditOwnExercises(await getMemberAccess(actor));
  if (isPrivate) {
    const all = await listSignedExerciseImages(actor.tenantId, row.id, "staff", { keepUnsigned: true });
    images = all.filter((i) => i.url !== "");
    if (canEdit) editorImages = all;
  }
  return { ...row, isPrivate, canEdit, version, images, editorImages };
}

async function getExerciseCached(actor: Awaited<ReturnType<typeof getActor>>, slug: string) {
  const gate = await gatingForActor();
  const fetcher = unstable_cache(
    async (s: string) =>
      runWithRls(actor.tenantId, (tx) => tx.exercise.findFirst({
        where: { AND: [{ slug: s }, { archivedAt: null }, gate.visibility] },
        include: {
          conditions: {
            include: { condition: true },
            orderBy: { weight: "desc" },
          },
          tags: { include: { tag: true } },
          media: { orderBy: { order: "asc" } },
          article: true,
        },
      })),
    // Enmienda EV0 (S13x): el alcance de 3 valores. Con `full ? "full" :
    // "basic"`, "none" (General) y "own" (Kine base) compartían slot y tras un
    // cambio de vertical desde /plataforma se servía el del otro alcance.
    ["exercise:slug", slug, actor.tenantId, gate.catalogScope],
    {
      tags: [cacheTags.exercises(actor.tenantId), cacheTags.catalog()],
      revalidate: ttl.long,
    }
  );
  return fetcher(slug);
}

export async function loadFilterFacets(): Promise<FilterFacets> {
  const actor = await getActor();
  const gate = await gatingForActor();
  // The visibility filter (`gate.visibility`) is a Prisma where fragment
  // that can include the tenantId for private exercises. We pass it as
  // a stringified key part so different gate states get distinct cache
  // slots, then re-hand the actual where object via a closure.
  // EV0 V.Z (P1): el combo de condiciones es del módulo `diagnostico`; va en la
  // clave para que un cambio de vertical desde /plataforma no sirva el slot viejo.
  const hasDiagnostico = modulesFor(actor.entitlements).has("diagnostico");
  // S13x: `catalogScope` (none/own/full) en lugar de `hasFullCatalog`, mismo
  // motivo que en `getExercise`.
  const gateKey = JSON.stringify({ p: actor.tenantId, scope: gate.catalogScope, dx: hasDiagnostico });
  const fetcher = unstable_cache(
    async (): Promise<FilterFacets> => {
      // Facets come from the structured MUSCLE_GROUP / EQUIPMENT tags (the
      // free-text columns are deprecated). Difficulty stays a bounded scale.
      const exercises = await runWithRls(actor.tenantId, (tx) => tx.exercise.findMany({
        where: { AND: [gate.visibility, { archivedAt: null }] },
        select: {
          difficulty: true,
          tags: { select: { tag: { select: { kind: true, label: true } } } },
        },
      }));
      const muscle = new Set<string>();
      const equip = new Set<string>();
      const diff = new Set<number>();
      for (const e of exercises) {
        for (const link of e.tags) {
          if (link.tag.kind === "MUSCLE_GROUP") muscle.add(link.tag.label);
          else if (link.tag.kind === "EQUIPMENT") equip.add(link.tag.label);
        }
        diff.add(e.difficulty);
      }
      // EV0 V.Z (P1, preexistente del bloque A): antes era `findMany` sin
      // where y la única barrera era RLS. En prod la conexión tiene BYPASSRLS,
      // así que el filtro de la biblioteca listaba las condiciones custom de
      // TODOS los consultorios (nombre = dato clínico de otro tenant). Ahora:
      // globales + las propias, a mano. Sin `diagnostico` (General), ninguna:
      // es una lectura compartida → vacío (C-EV4).
      const conditions = !hasDiagnostico
        ? []
        : await runWithRls(actor.tenantId, (tx) => tx.condition.findMany({
            // BC4: sin las custom archivadas (el filtro no ofrece lo que el selector ya no muestra).
            where: { archivedAt: null, OR: [{ tenantId: null }, { tenantId: actor.tenantId }] },
            select: { slug: true, name: true },
            orderBy: { name: "asc" },
          }));
      return {
        muscleGroups: Array.from(muscle).sort(),
        equipment: Array.from(equip).sort(),
        difficulties: Array.from(diff).sort(),
        conditions,
      };
    },
    ["exercise-facets", gateKey],
    {
      tags: [cacheTags.exerciseFacets(actor.tenantId), cacheTags.catalog()],
      revalidate: ttl.long,
    }
  );
  return fetcher();
}

// ──────────────────────────────────────────────────────────────────────
// Practitioner CRUD — custom exercises + on-the-fly tags
// ──────────────────────────────────────────────────────────────────────

function slugify(s: string) {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")
    .slice(0, 60);
}

/**
 * Etiquetas automáticas del texto libre de grupo muscular / equipamiento: label y slug de cada ítem separado por coma.
 * HD-3: como mucho AUTO_TAGS_PER_FIELD etiquetas por campo y de ≤AUTO_TAG_LABEL_MAX caracteres; el resto queda solo
 * en el texto libre (que se guarda completo). Sin esto, "a,b,c,…" creaba un Tag global por ítem. S13x: "Kinesiología"
 * escrito como grupo muscular no crea ni vincula el tag de disciplina (mismo motivo que en `ensureTag`).
 */
function autoTagItems(text: string | null | undefined): { slug: string; label: string }[] {
  const out: { slug: string; label: string }[] = [];
  const labels = (text ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((l) => l && l.length <= AUTO_TAG_LABEL_MAX)
    .slice(0, AUTO_TAGS_PER_FIELD);
  for (const label of labels) {
    const s = slugify(label);
    if (!s || isReservedTagSlug(s) || out.some((o) => o.slug === s)) continue;
    out.push({ slug: s, label });
  }
  return out;
}

/**
 * Crea (si faltan) los tags automáticos en la tabla GLOBAL `Tag` (sin RLS: el cliente app puede upsertear) y devuelve
 * sus slugs. Va FUERA de `runWithRls` y después de todos los cortes (solo lectura, módulo, rol, zod): una entrada
 * rechazada no deja filas globales. Lo usan el alta y la edición (F1, EJ-EX: antes vivía inline en el alta).
 */
async function upsertAutoTags(
  muscleGroups: string | null | undefined,
  equipment: string | null | undefined,
): Promise<string[]> {
  const slugs: string[] = [];
  for (const [text, kind] of [
    [muscleGroups, "MUSCLE_GROUP"],
    [equipment, "EQUIPMENT"],
  ] as const) {
    for (const { slug, label } of autoTagItems(text)) {
      await prisma.tag.upsert({ where: { slug }, create: { slug, label, kind }, update: {} });
      if (!slugs.includes(slug)) slugs.push(slug);
    }
  }
  return slugs;
}

/**
 * Ensure a tag exists by label; returns the canonical slug + label.
 * Used by the TagCombobox's "create new" affordance.
 *
 * Requires an authenticated actor — the global `Tag` table is shared
 * across tenants, so anonymous callers could otherwise pre-empt arbitrary
 * slugs and pollute the catalog.
 */
export async function ensureTag(
  label: string,
  kind: TagKind = "GOAL"
): Promise<{ slug: string; label: string }> {
  const actor = await getActor(); // auth gate — throws if no session
  // BO1-A (C-BO3): el upsert de `Tag` (global, sin RLS) va fuera de `runWithRls` → corte explícito.
  assertWritable(actor);
  // EV0 V.Z (N2): crear tags es parte de cargar ejercicios propios (módulo
  // `ejercicios`, `gate.canCreate`). Sin el gate, un consultorio General podía
  // escribir en la tabla GLOBAL de tags por RPC. Escritura → tira (C-EV4).
  const gate = await gatingForActor();
  if (!gate.canCreate) throw new ForbiddenError(MODULE_DENIED_COPY.ejercicios);
  // DEC-REV (decisión 3 de Martin, 13-nov): el combo que llama a esto solo vive en el alta y la edición de un propio,
  // que ya son de Titular/Profesional (C-EJ3). Sin el mismo gate de rol la Secretaria seguía escribiendo en la tabla
  // GLOBAL `Tag` por RPC ([DEC-REV1]). Tira (contrato C-EV4); `getMemberAccess` da null en soporte: falla cerrado.
  if (!canEditOwnExercises(await getMemberAccess(actor))) throw new ForbiddenError(EXERCISE_CREATE_FORBIDDEN);
  // Planes P2 (S13x): `Tag` es GLOBAL. Solo los kinds que usa la UI de la
  // biblioteca; DISCIPLINE (filtra la biblioteca de todos) y los de
  // diagnóstico los cura Plataforma (`lib/catalog-tags.ts`).
  if (!(TENANT_CREATABLE_TAG_KINDS as readonly TagKind[]).includes(kind)) {
    throw new Error("No se pueden crear etiquetas de ese tipo.");
  }
  // PV-Z (ZA B3): el `label` llega por RPC tal cual lo mande el cliente. Antes no tenía tipo ni tope: un no-string
  // tiraba en `.trim` y un string de megas quedaba guardado en la tabla GLOBAL de todos los consultorios. Mismo tope
  // que los auto-tags del texto libre (`AUTO_TAG_LABEL_MAX`, HD-3). Sigue tirando (contrato C-EV4), no `ActionResult`.
  const parsed = EnsureTagLabel.safeParse(label);
  if (!parsed.success) {
    throw new Error(`La etiqueta tiene que tener entre 1 y ${AUTO_TAG_LABEL_MAX} caracteres.`);
  }
  const trimmed = parsed.data;
  const slug = slugify(trimmed);
  if (!slug) throw new Error("La etiqueta tiene que tener al menos una letra o un número.");
  // Slugs de disciplina reservados: el upsert sin `update` devolvería el tag
  // DISCIPLINE y la UI lo vincularía como si fuera un objetivo.
  if (isReservedTagSlug(slug)) {
    throw new Error("Ese nombre está reservado para las disciplinas.");
  }
  // PV-Z (ZA B3): rate limit por usuario ANTES de escribir. Con el tope de largo, un script igual podía crear miles de
  // tags globales por minuto; 30/h sobra para el combo (se crea una etiqueta cada tanto, a mano). Va después de las
  // validaciones: un intento inválido no escribe y no gasta cupo.
  const rl = await rateLimit(`exercises:ensure-tag:${actor.userId}`, { limit: 30, windowMs: 3_600_000 });
  if (!rl.ok) throw new Error(rateLimitedMessage(rl.retryAfterMs));
  const row = await prisma.tag.upsert({
    where: { slug },
    create: { slug, label: trimmed, kind },
    update: {},
    select: { slug: true, label: true, kind: true },
  });
  // Un DISCIPLINE ajeno a los 2 de M1 (no debería existir; el post-check (11)
  // del runbook lo busca) tampoco se entrega como tag creable.
  if (row.kind === "DISCIPLINE") {
    throw new Error("Ese nombre está reservado para las disciplinas.");
  }
  return { slug: row.slug, label: row.label };
}

/**
 * Tags para el combo de la biblioteca / terapia manual (y el editor de
 * /plataforma).
 *
 * P2-Z · B-L1: antes era `tag.findMany()` sin where ni gate. `Tag` es GLOBAL
 * (no tiene `tenantId`) y `ensureTag` lo crea desde texto libre de cualquier
 * consultorio: la lista exponía a todos lo que escribió cada uno. Ahora:
 *   - Plataforma (`isPlatformAdmin`): todos — es la superficie de curado.
 *   - Sin el módulo `ejercicios` (consultorio General): `[]`.
 *   - Si no: solo los tags USADOS por contenido que el consultorio puede
 *     tener a la vista — ejercicios globales (curados por la plataforma) o
 *     propios, y condiciones globales o propias. Un tag de texto libre de otro
 *     consultorio solo cuelga de SUS ejercicios privados: no aparece. Un tag
 *     creado y nunca vinculado tampoco (ni siquiera el propio: `ensureTag` ya
 *     se lo devuelve a la UI al crearlo, y al vincularlo pasa a "usado").
 *   Se descartó filtrar por kind (los "no creables" como curados): antes de
 *   S13x `ensureTag` aceptaba cualquier kind, así que el kind no prueba quién
 *   lo creó. Los globales se muestran aunque el scope sea "own" (sin el
 *   catálogo de la plataforma): el label de un tag curado no es contenido
 *   pago ni dato de nadie, y da el vocabulario común para los propios.
 * `tenantId` a mano en cada rama (en prod la conexión es BYPASSRLS).
 */
export async function listAllTags(): Promise<{ slug: string; label: string }[]> {
  const actor = await getActor();
  if (actor.isPlatformAdmin) {
    return prisma.tag.findMany({
      orderBy: [{ kind: "asc" }, { label: "asc" }],
      select: { slug: true, label: true },
    });
  }
  if (!modulesFor(actor.entitlements).has("ejercicios")) return [];
  const mineOrGlobal = { OR: [{ tenantId: null }, { tenantId: actor.tenantId }] };
  return runWithRls(actor.tenantId, (tx) =>
    tx.tag.findMany({
      where: {
        OR: [
          { exercises: { some: { exercise: mineOrGlobal } } },
          { conditions: { some: { condition: mineOrGlobal } } },
        ],
      },
      orderBy: [{ kind: "asc" }, { label: "asc" }],
      select: { slug: true, label: true },
    })
  );
}

// EV1-E1 (readonly-residual-actions): el cuerpo va en `createExerciseImpl`; el wrapper convierte el ReadOnlyModeError
// (modo lectura / soporte) en `{ ok:false, error }` para que en prod Next no redacte el mensaje
// (lib/read-only-result.ts, mismo patrón que BO3-F).
export async function createExercise(...args: Parameters<typeof createExerciseImpl>): ReturnType<typeof createExerciseImpl> {
  return withReadOnlyResult(() => createExerciseImpl(...args));
}

/** DEC-MIN: copy del rechazo por rol en el alta (no exportado: este archivo es "use server"). */
const EXERCISE_CREATE_FORBIDDEN = "Solo el Titular o un profesional pueden crear ejercicios del consultorio.";

/**
 * DEC-MIN (decisión 3): ¿el actor puede crear ejercicios propios? Mismo veredicto que el corte de `createExercise`
 * (solo lectura → módulo `ejercicios` → rol C-EJ3) y que `canEdit` de `getExercise`, para que /biblioteca y
 * /terapia-manual no ofrezcan «Nuevo ejercicio» a quien después rebotaría. Solo devuelve un booleano del propio actor.
 */
export async function canCreateOwnExercises(): Promise<boolean> {
  const actor = await getActor();
  return (
    !writableError(actor) &&
    modulesFor(actor.entitlements).has("ejercicios") &&
    canEditOwnExercises(await getMemberAccess(actor))
  );
}

async function createExerciseImpl(raw: {
  name: string;
  description?: string;
  difficulty?: number;
  defaultSets?: number;
  defaultReps?: number;
  equipment?: string;
  muscleGroups?: string;
  cues?: string;
  instructions?: string;
  tagSlugs?: string[];
  /** EXERCISE (default) or MANUAL_THERAPY. Controls which catalogue
   * page the new row shows up in. */
  kind?: "EXERCISE" | "MANUAL_THERAPY";
  /** `private` = visible only to this tenant. Custom-created exercises
   * default to `private`. */
  visibility?: "private";
  /** F1 (C-EJ1): link de YouTube de un video; se guarda canónico. */
  videoUrl?: string | null;
  /** F1 (C-EJ5): defaults de peso (g) y descanso (s); se precargan al compartir. */
  defaultWeightGrams?: number | null;
  defaultRestSeconds?: number | null;
}): Promise<ActionResult<{ id: string; slug: string }>> {
  const actor = await getActor();
  // EV0 V.Z (N2): sin el módulo `ejercicios` (consultorio General) no se crean
  // ejercicios propios. Va ANTES de los upserts de tags de abajo, que escriben
  // en la tabla global. Devuelve `ActionResult` (no tira) porque el form de alta
  // ya muestra `error`; el copy es el del módulo.
  const gate = await gatingForActor();
  if (!gate.canCreate) return { ok: false, error: MODULE_DENIED_COPY.ejercicios };
  // BO1-A (C-BO3): los upserts de `Tag` de abajo van fuera de `runWithRls`; sin este corte un consultorio en solo
  // lectura escribiría tags globales antes de que la tx del ejercicio falle.
  const readOnly = writableError(actor);
  if (readOnly) return { ok: false, error: readOnly };
  // DEC-MIN (decisión 3 de Martin, 13-nov; ZA-5): el alta usa el MISMO gate de rol que editar/archivar (C-EJ3): la
  // Secretaria, Facturación y el Administrador/a no crean ejercicios. Antes de zod y de los upserts de `Tag` (tabla
  // global) para que un rechazo no deje nada escrito. `getMemberAccess` da null en soporte: falla cerrado.
  if (!canEditOwnExercises(await getMemberAccess(actor))) return { ok: false, error: EXERCISE_CREATE_FORBIDDEN };
  // HD-3: zod ANTES de los upserts de `Tag` (tabla global): una entrada fuera de tope no deja ninguna fila.
  const parsed = CreateExerciseInput.safeParse(raw);
  if (!parsed.success) {
    const fieldErrors = parsed.error.flatten().fieldErrors;
    const first = Object.values(fieldErrors).flat().find(Boolean);
    return { ok: false, error: first ?? "Datos inválidos.", fieldErrors };
  }
  const input = parsed.data;
  const name = input.name;
  // F1 (C-EJ1): el video se valida y se canoniza ANTES de los upserts de `Tag` (tabla global), igual que zod.
  const video = normalizeExerciseVideoUrl(input.videoUrl);
  if (!video.ok) return { ok: false, error: video.error, fieldErrors: { videoUrl: [video.error] } };

  const baseSlug = slugify(name);
  // Append a short suffix until unique.
  let slug = baseSlug;
  for (let i = 1; i < 50; i++) {
    const taken = await runWithRls(actor.tenantId, (tx) => tx.exercise.findUnique({ where: { slug }, select: { id: true } }));
    if (!taken) break;
    slug = `${baseSlug}-${i}`;
  }

  // Auto-tag from the free-text muscle/equipment inputs so the new exercise
  // shows up in the (tag-based) biblioteca facets. Tag is a global, non-RLS
  // table, so the app-role client may upsert into it.
  const autoTagSlugs = await upsertAutoTags(input.muscleGroups, input.equipment);
  // HD-3: los slugs elegidos tampoco pueden vincular un tag de disciplina (el combo nunca los ofrece; por RPC sí
  // llegaban y el ejercicio quedaba filtrado como Kine/Osteo).
  const pickedTagSlugs = (input.tagSlugs ?? []).filter((s) => !isReservedTagSlug(s));
  const allTagSlugs = [...new Set([...pickedTagSlugs, ...autoTagSlugs])];

  try {
    const ex = await runWithRls(actor.tenantId, (tx) => tx.exercise.create({
      data: {
        slug,
        name,
        description: input.description?.trim() || null,
        difficulty: Math.min(5, Math.max(1, input.difficulty ?? 1)),
        defaultSets: Math.min(10, Math.max(1, input.defaultSets ?? 3)),
        defaultReps: Math.min(100, Math.max(1, input.defaultReps ?? 12)),
        equipment: input.equipment?.trim() || null,
        muscleGroups: input.muscleGroups?.trim() || null,
        cues: input.cues?.trim() || null,
        instructions: input.instructions?.trim() || null,
        videoUrl: video.url,
        defaultWeightGrams: input.defaultWeightGrams ?? null,
        defaultRestSeconds: input.defaultRestSeconds ?? null,
        kind: input.kind ?? "EXERCISE",
        // Practitioner-authored exercises always belong to their tenant
        // — the global catalog is curated centrally.
        tenantId: actor.tenantId,
        createdById: actor.userId ?? null,
        tags: allTagSlugs.length
          ? {
              create: allTagSlugs.map((slug) => ({
                tag: { connect: { slug } },
              })),
            }
          : undefined,
      },
    }));
    revalidatePath("/biblioteca");
    revalidatePath("/terapia-manual");
    revalidateTag(cacheTags.exercises(actor.tenantId));
    revalidateTag(cacheTags.exerciseFacets(actor.tenantId));
    return { ok: true, data: { id: ex.id, slug: ex.slug } };
  } catch (e) {
    // EV1-E1: este catch tapaba el ReadOnlyModeError con el copy genérico; el del modo lectura/soporte va primero.
    const ro = readOnlyFailure(e);
    if (ro) return ro;
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      return { ok: false, error: "Ya existe un ejercicio con ese nombre." };
    }
    return { ok: false, error: "No pudimos crear el ejercicio." };
  }
}

// ──────────────────────────────────────────────────────────────────────
// F1 · REQ3 mínimo (EJ-EX, §A.5; C-EJ1, C-EJ3, C-EJ5, C-EJ12): editar y archivar los ejercicios PROPIOS.
//
// Cadena (C-EJ3): `getActor` → `writableError` → módulo `ejercicios` → rol (`canEditOwnExercises`: Titular o
// Profesional, el co-titular entra como Profesional; D-EJ-1) → zod → `runWithRls` con `where: { tenantId }` a mano
// (en prod la conexión es BYPASSRLS: el `tenantId` del WHERE es la única barrera, y es lo que deja a los globales
// —`tenantId` NULL, de Plataforma— fuera de alcance). Un global o un propio de otro consultorio dan «no encontrado»:
// no se distingue «existe pero no es tuyo» de «no existe». Audit en la tx, solo ids y NOMBRES de campo (C-EJ12).
// ──────────────────────────────────────────────────────────────────────

type EditFail = { ok: false; error: string; fieldErrors?: Record<string, string[]> };
const editFail = (error: string): EditFail => ({ ok: false, error });

/** Los cortes previos a zod, en el orden de C-EJ3. `null` = puede seguir. */
async function ownExerciseGateError(actor: Awaited<ReturnType<typeof getActor>>): Promise<string | null> {
  const ro = writableError(actor);
  if (ro) return ro;
  if (!modulesFor(actor.entitlements).has("ejercicios")) return moduleDeniedCopy(actor.entitlements, "ejercicios");
  // `getMemberAccess` da null en soporte de Plataforma (no es miembro): falla cerrado.
  if (!canEditOwnExercises(await getMemberAccess(actor))) return EXERCISE_EDIT_COPY.forbidden;
  return null;
}

function revalidateExercise(tenantId: string, slug: string) {
  revalidatePath("/biblioteca");
  revalidatePath(`/biblioteca/${slug}`);
  revalidatePath("/terapia-manual");
  revalidateTag(cacheTags.exercises(tenantId));
  revalidateTag(cacheTags.exerciseFacets(tenantId));
}

/** `""` / solo espacios → null (como el alta); los textos se guardan recortados. */
const textOrNull = (v: string | null | undefined) => (v == null ? null : v.trim() || null);

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));

export async function updateOwnExercise(
  input: UpdateOwnExerciseInput
): Promise<ActionResult<UpdateOwnExerciseResult>> {
  return withReadOnlyResult(() => updateOwnExerciseImpl(input));
}

async function updateOwnExerciseImpl(input: UpdateOwnExerciseInput): Promise<ActionResult<UpdateOwnExerciseResult>> {
  const actor = await getActor();
  const gateErr = await ownExerciseGateError(actor);
  if (gateErr) return editFail(gateErr);
  const parsed = UpdateOwnExerciseSchema.safeParse(input);
  if (!parsed.success) {
    const fieldErrors = parsed.error.flatten().fieldErrors as Record<string, string[]>;
    const first = Object.values(fieldErrors).flat().find(Boolean);
    return { ok: false, error: first ?? EXERCISE_EDIT_COPY.invalid, fieldErrors };
  }
  const p = parsed.data;
  const video = p.videoUrl === undefined ? null : normalizeExerciseVideoUrl(p.videoUrl);
  if (video && !video.ok) return { ok: false, error: video.error, fieldErrors: { videoUrl: [video.error] } };
  const tenantId = actor.tenantId;

  // Lectura previa (sin lock): decide «no encontrado» / «archivado» / stale ANTES de escribir tags globales, y da los
  // valores actuales para auditar solo lo que cambia de verdad. El CAS de abajo vuelve a exigir todo en el UPDATE.
  const current = await runWithRls(tenantId, (tx) =>
    tx.exercise.findFirst({
      where: { id: p.id, tenantId },
      select: {
        slug: true,
        name: true,
        description: true,
        difficulty: true,
        defaultSets: true,
        defaultReps: true,
        equipment: true,
        muscleGroups: true,
        cues: true,
        instructions: true,
        videoUrl: true,
        defaultWeightGrams: true,
        defaultRestSeconds: true,
        archivedAt: true,
        updatedAt: true,
        tags: { select: { tag: { select: { slug: true, kind: true } } } },
      },
    })
  );
  if (!current) return editFail(EXERCISE_EDIT_COPY.notFound);
  if (current.archivedAt) return editFail(EXERCISE_EDIT_COPY.archived);
  if (current.updatedAt.getTime() !== new Date(p.expectedUpdatedAt).getTime()) return editFail(EXERCISE_EDIT_COPY.stale);

  // Solo lo que cambia (el audit lista estos nombres; un campo reenviado igual no es un cambio).
  const next = {
    name: p.name,
    description: p.description === undefined ? undefined : textOrNull(p.description),
    difficulty: p.difficulty,
    defaultSets: p.defaultSets,
    defaultReps: p.defaultReps,
    equipment: p.equipment === undefined ? undefined : textOrNull(p.equipment),
    muscleGroups: p.muscleGroups === undefined ? undefined : textOrNull(p.muscleGroups),
    cues: p.cues === undefined ? undefined : textOrNull(p.cues),
    instructions: p.instructions === undefined ? undefined : textOrNull(p.instructions),
    videoUrl: video?.ok ? video.url : undefined,
    defaultWeightGrams: p.defaultWeightGrams,
    defaultRestSeconds: p.defaultRestSeconds,
  };
  const data: Prisma.ExerciseUpdateManyMutationInput = {};
  const fields: string[] = [];
  for (const [k, v] of Object.entries(next) as [keyof typeof next, unknown][]) {
    if (v === undefined || v === current[k]) continue;
    (data as Record<string, unknown>)[k] = v;
    fields.push(k);
  }

  // Etiquetas (misma regla que el alta): `tagSlugs` presente = conjunto elegido COMPLETO ∪ automáticas del texto
  // (el nuevo si vino, si no el actual); ausente = quedan, y si cambió el texto se SUMAN las automáticas nuevas.
  // Los tags DISCIPLINE no se tocan nunca (los cura Plataforma; un propio no debería tenerlos).
  const textChanged = fields.includes("muscleGroups") || fields.includes("equipment");
  const currentSlugs = current.tags.filter((t) => t.tag.kind !== "DISCIPLINE").map((t) => t.tag.slug);
  let desiredSlugs: string[] | null = null;
  if (p.tagSlugs !== undefined || textChanged) {
    // Global y fuera de la tx (ver `upsertAutoTags`): solo el texto NUEVO crea tags; los del texto actual ya existen
    // desde el alta (y si no, se vinculan solo los que existan).
    await upsertAutoTags(
      fields.includes("muscleGroups") ? next.muscleGroups : null,
      fields.includes("equipment") ? next.equipment : null,
    );
    const auto = [
      ...autoTagItems(next.muscleGroups !== undefined ? next.muscleGroups : current.muscleGroups),
      ...autoTagItems(next.equipment !== undefined ? next.equipment : current.equipment),
    ].map((t) => t.slug);
    const picked = p.tagSlugs !== undefined ? p.tagSlugs.filter((x) => !isReservedTagSlug(x)) : currentSlugs;
    desiredSlugs = [...new Set([...picked, ...auto])];
  }

  try {
    const out = await runWithRls(tenantId, async (tx): Promise<ActionResult<UpdateOwnExerciseResult>> => {
      let tagsChanged = false;
      let resolved: { id: string; slug: string }[] = [];
      if (desiredSlugs) {
        resolved = desiredSlugs.length
          ? await tx.tag.findMany({ where: { slug: { in: desiredSlugs }, kind: { not: "DISCIPLINE" } }, select: { id: true, slug: true } })
          : [];
        tagsChanged = !sameSet(currentSlugs, resolved.map((r) => r.slug));
      }
      if (fields.length === 0 && !tagsChanged) {
        // Nada para guardar: no se mueve la versión ni se audita (un «Guardar» sin cambios no es un evento).
        return { ok: true, data: { id: p.id, slug: current.slug, version: current.updatedAt.toISOString() } };
      }
      // CAS (REQ3): el WHERE repite todo lo que se chequeó afuera; 0 filas = alguien lo cambió/archivó en el medio.
      // `updatedAt` explícito: con solo etiquetas cambiadas `data` quedaría vacío y la versión no se movería.
      const cas = await tx.exercise.updateMany({
        where: { id: p.id, tenantId, archivedAt: null, updatedAt: new Date(p.expectedUpdatedAt) },
        data: { ...data, updatedAt: new Date() },
      });
      if (cas.count !== 1) {
        const now = await tx.exercise.findFirst({ where: { id: p.id, tenantId }, select: { archivedAt: true } });
        return editFail(!now ? EXERCISE_EDIT_COPY.notFound : now.archivedAt ? EXERCISE_EDIT_COPY.archived : EXERCISE_EDIT_COPY.stale);
      }
      if (tagsChanged) {
        // `ExerciseTag` no tiene RLS: se toca SOLO después del CAS, que probó que el ejercicio es de este consultorio.
        const keep = resolved.map((r) => r.id);
        await tx.exerciseTag.deleteMany({
          where: { exerciseId: p.id, tagId: { notIn: keep }, tag: { kind: { not: "DISCIPLINE" } } },
        });
        if (keep.length) {
          await tx.exerciseTag.createMany({
            data: keep.map((tagId) => ({ exerciseId: p.id, tagId })),
            skipDuplicates: true,
          });
        }
        fields.push("tags");
      }
      const row = await tx.exercise.findFirstOrThrow({ where: { id: p.id, tenantId }, select: { updatedAt: true } });
      await auditInTx(tx, {
        tenantId,
        actorId: actor.userId,
        action: "exercise.update",
        entity: "Exercise",
        entityId: p.id,
        payload: { fields },
      });
      return { ok: true, data: { id: p.id, slug: current.slug, version: row.updatedAt.toISOString() } };
    });
    if (out.ok) revalidateExercise(tenantId, current.slug);
    return out;
  } catch (e) {
    const ro = readOnlyFailure(e);
    if (ro) return ro;
    // 23514 = CHECK `Exercise_f1_defaults_check` de M31 (no debería llegar: zod usa los mismos rangos). Prisma lo
    // devuelve como error desconocido con el SQLSTATE en el texto, que nunca se muestra.
    if (e instanceof Error && /23514|check constraint/i.test(e.message)) return editFail(EXERCISE_EDIT_COPY.outOfRange);
    return editFail(EXERCISE_EDIT_COPY.generic);
  }
}

/**
 * Archivar un propio (soft delete, D-PP-20: un ejercicio compartido o usado en planes no se borra). Sale de la
 * biblioteca, del portal y del link público (los dos exigen `archivedAt` NULL); los planes y compartidos viejos lo
 * siguen referenciando. Sin CAS: archivar no pisa ningún contenido, y «ya estaba archivado» es el único choque.
 */
export async function archiveOwnExercise(input: ArchiveOwnExerciseInput): Promise<ActionResult<{ id: string }>> {
  return withReadOnlyResult(() => archiveOwnExerciseImpl(input));
}

async function archiveOwnExerciseImpl(input: ArchiveOwnExerciseInput): Promise<ActionResult<{ id: string }>> {
  const actor = await getActor();
  const gateErr = await ownExerciseGateError(actor);
  if (gateErr) return editFail(gateErr);
  const parsed = ArchiveOwnExerciseSchema.safeParse(input);
  if (!parsed.success) return editFail(EXERCISE_EDIT_COPY.invalid);
  const { id } = parsed.data;
  const tenantId = actor.tenantId;
  try {
    const out = await runWithRls(tenantId, async (tx): Promise<ActionResult<{ id: string }> & { slug?: string }> => {
      // BC4 (C-ARC1/C-ARC7): `archiveStamp` (quién y cuándo) y el audit del núcleo (`exercise.archive`, solo ids). Se
      // restaura con `restoreOwnExercise` o desde Archivados (`lib/archived/own-exercise.ts`).
      const res = await tx.exercise.updateMany({
        where: { id, tenantId, archivedAt: null },
        data: archiveStamp(actor),
      });
      const row = await tx.exercise.findFirst({ where: { id, tenantId }, select: { slug: true } });
      if (!row) return editFail(EXERCISE_EDIT_COPY.notFound);
      if (res.count !== 1) return editFail(EXERCISE_EDIT_COPY.alreadyArchived);
      await auditArchiveInTx(tx, { tenantId, actorId: actor.userId, kind: "ownExercise", id, action: "archive" });
      return { ok: true, data: { id }, slug: row.slug };
    });
    if (!out.ok) return out;
    if (out.slug) revalidateExercise(tenantId, out.slug);
    return { ok: true, data: out.data };
  } catch (e) {
    const ro = readOnlyFailure(e);
    if (ro) return ro;
    return editFail(EXERCISE_EDIT_COPY.generic);
  }
}

/**
 * BC4 (ARC-CAT, §0.2: «No hay restaurar»): devuelve a la biblioteca un propio archivado. Mismo gate que
 * `archiveOwnExercise` (C-ARC2: `ownExerciseGateError`, con su copy) y después el MISMO camino que «Restaurar» en
 * Archivados (`restoreArchivedFor` → `ownExerciseArea.restore`): CAS sobre `archivedAt`, `restoreStamp` y
 * `exercise.restore` en la misma tx. Así hay un solo restaurar, no dos que puedan divergir.
 */
export async function restoreOwnExercise(input: ArchiveOwnExerciseInput): Promise<ActionResult<{ id: string }>> {
  return withReadOnlyResult(() => restoreOwnExerciseImpl(input));
}

async function restoreOwnExerciseImpl(input: ArchiveOwnExerciseInput): Promise<ActionResult<{ id: string }>> {
  const actor = await getActor();
  const gateErr = await ownExerciseGateError(actor);
  if (gateErr) return editFail(gateErr);
  const parsed = ArchiveOwnExerciseSchema.safeParse(input);
  if (!parsed.success) return editFail(EXERCISE_EDIT_COPY.invalid);
  const { id } = parsed.data;
  try {
    const r = await restoreArchivedFor(actor, { kind: "ownExercise", id });
    return r.ok ? { ok: true, data: { id } } : editFail(r.error);
  } catch (e) {
    const ro = readOnlyFailure(e);
    if (ro) return ro;
    return editFail(EXERCISE_EDIT_COPY.generic);
  }
}
