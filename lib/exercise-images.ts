"use server";

/**
 * F1 EJ-IMG (W1; `wip-20/bc-design-f1.md` C-EJ2, C-EJ3, C-EJ4, C-EJ12): actions del staff para las imágenes 4:5 de
 * los ejercicios PROPIOS (`ExerciseImage`, M31; hasta 10 por ejercicio, en el orden elegido). Pedido de Martin del
 * 12-nov: «que los Profesionales carguen formato 4:5 y quede prolijo». Contrato de inputs, DTO y copy:
 * `lib/exercise-images-types.ts` (EJ-K); piezas server-only (permiso, validación de bytes, lock, firma):
 * `lib/exercise-images-internal.ts`. El módulo cumple las firmas de EJ-K con `satisfies` al final.
 *
 * Cadena de cada action (C-EJ3): `getActor()` → `writableError` → módulo `ejercicios` + rol (D-EJ-1: Titular,
 * profesional o co-titular; la Secretaria no) → zod → `runWithRls` con `where: { tenantId }` a mano (en prod la
 * conexión tiene BYPASSRLS: es la única barrera; la FK compuesta de M31 es la red) → audit en la tx, solo ids (C-EJ12).
 *
 * Alta (C-EJ2), en este orden y por qué:
 *   1. gates + zod + rate limit (60 / 10 min por usuario: va ANTES de leer el archivo a memoria, que es lo caro);
 *   2. bytes: ≤ 1,5 MB, magic bytes = MIME, 4:5 con ancho 480-2160, sin metadatos (`checkExerciseImageBytes`);
 *   3. el ejercicio es PROPIO y no está archivado + conteo previo SIN lock: si ya hay 10 no se sube nada;
 *   4. upload por service role FUERA de la tx (Storage no es transaccional y una tx abierta durante un upload de
 *      1,5 MB retiene una conexión del pool y el lock); la clave la arma el server con un id nuevo;
 *   5. tx: `pg_advisory_xact_lock('kinesoft:eximg:'||exerciseId)`, re-chequeo del ejercicio, re-conteo e INSERT en la
 *      primera posición libre. El único (exerciseId, position) es DEFERRABLE (EJ-MIG-H2): falla recién al COMMIT, así
 *      que el árbitro es el lock, no la constraint;
 *   6. si la tx falla, el ejercicio se archivó en el medio o ya está lleno → `storageRemove` compensatorio del objeto
 *      recién subido (nadie lo referencia).
 * DEC-OGU (decisión 6 de Martin, 13-nov): el `FormData` puede traer además `og`, la tarjeta JPEG 1200×630 de la vista
 * previa del link (`EXERCISE_IMAGE_OG`). Es OPCIONAL (cliente viejo → la OG cae al «mockup»), pero si viene se valida
 * igual de estricto ANTES de subir nada (`checkExerciseOgThumbBytes`), se sube junto a la foto en `ogKeyFor(clave)` y
 * corre la misma suerte: si cualquiera de las dos subidas falla o la tx no commitea, se compensan las dos. Así vale el
 * invariante «si el cliente mandó miniatura, la fila existe ⇔ existen los dos objetos». Sin columna (DEC va sin
 * migración): la clave se deriva de la de la fila.
 * Borrar: PRIMERO `storageRemove` (la foto Y su miniatura OG, exista o no: borrar una clave ausente no falla) y después
 * la fila; si Storage falla, la fila queda (el usuario reintenta) y nunca
 * hay una fila que apunte a un objeto que «debería» estar. Al revés quedaría un objeto huérfano sin fila que lo
 * encuentre. Después de borrar se compactan las posiciones (0..n-1) en la misma tx: así la próxima alta va al FINAL
 * (la «primera libre» de un hueco al principio la pondría primera, que no es lo que nadie espera).
 * Reorden: `orderedIds` tiene que ser EXACTAMENTE el conjunto actual bajo el lock; si no, «Actualizá la página».
 *
 * CF6a · EJP-IMG (ADR-053, C-EJP5 de `wip-20/cf6-design-a.md` §A.4): después del gate de rol y módulo, cada action suma
 * el veredicto de autor y audiencia EN LA TX que decide (`exerciseImageManageErrorInTx`): un par que no ve el ejercicio
 * (el «Solo yo» de un colega) recibe lo mismo que un id inexistente; uno que lo ve y no lo administra recibe
 * `EXERCISE_AUDIENCE_COPY.notAuthor`. El Titular y el Co-titular administran solo lo de un autor que ya no está
 * (D-CF6-A24). La firma de imágenes del portal y del link público no cambia (C-EJP10).
 *
 * Las imágenes no tocan `Exercise.updatedAt` (el CAS del editor de EJ-EX): se guardan al instante, aparte del
 * formulario, y si movieran el CAS el «Guardar» del formulario abierto rebotaría por un cambio que hizo el mismo usuario.
 */
import { randomUUID } from "node:crypto";
import { revalidatePath, revalidateTag } from "next/cache";
import { Prisma } from "@prisma/client";
import { runWithRls } from "@/lib/rls";
import { getActor, writableError, type Actor } from "@/lib/session";
import { auditInTx } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { readOnlyFailure } from "@/lib/read-only-result";
import { rateLimit } from "@/lib/rate-limit";
import { tags as cacheTags } from "@/lib/cache-tags";
import { getMemberAccess } from "@/lib/authz";
import { exerciseViewerOf } from "@/lib/plan-gating";
import { EXERCISE_AUDIENCE_COPY, type ExerciseViewer } from "@/lib/exercise-audience";
import { isStorageConfigured, storageRemove, storageUpload } from "@/lib/storage-internal";
import type { ActionResult } from "@/lib/validation";
import {
  DeleteExerciseImageInput,
  EXERCISE_IMAGE_BUCKET,
  EXERCISE_IMAGE_COPY,
  EXERCISE_IMAGE_LIMITS,
  EXERCISE_IMAGE_OG,
  EXERCISE_IMAGE_UPLOAD_RATE,
  ReorderExerciseImagesInput,
  UpdateExerciseImageCaptionInput,
  UploadExerciseImageFields,
  exerciseImageStorageKey,
  firstFreeImagePosition,
  isSameImageSet,
  ogKeyFor,
  toExerciseImageDTO,
  type DeleteExerciseImageAction,
  type DeleteExerciseImageInputRaw,
  type ExerciseImageDTO,
  type ReorderExerciseImagesAction,
  type ReorderExerciseImagesInputRaw,
  type UpdateExerciseImageCaptionAction,
  type UpdateExerciseImageCaptionInputRaw,
  type UploadExerciseImageAction,
} from "@/lib/exercise-images-types";
import {
  EXERCISE_IMAGE_SERVER_COPY as SCOPY,
  checkExerciseImageBytes,
  checkExerciseOgThumbBytes,
  exerciseImageManageErrorInTx,
  listSignedExerciseImages,
  lockExerciseImagesInTx,
  ownExerciseEditorError,
  signExerciseImage,
} from "@/lib/exercise-images-internal";

type Fail = { ok: false; error: string };
const fail = (error: string): Fail => ({ ok: false, error });

/** Gates comunes de toda escritura (C-EJ3). null = puede seguir. */
async function gateError(actor: Actor): Promise<string | null> {
  return writableError(actor) ?? (await ownExerciseEditorError(actor));
}

/**
 * CF6a · EJP-IMG (C-EJP5): quién mira, para el veredicto de autor y audiencia. 0 sentencias (`getMemberAccess` lee la
 * membresía de la foto de `buildActor`). Se arma DESPUÉS de `gateError`, que ya cortó a soporte y a los roles que no crean.
 */
async function viewerOf(actor: Actor): Promise<ExerciseViewer> {
  return exerciseViewerOf(actor, await getMemberAccess(actor));
}

/**
 * C-EJP5: el copy del rechazo por audiencia. `hidden` (un «Solo yo» de un colega) responde lo MISMO que un id que no
 * existe en esa action (`gone`): un par no tiene que poder confirmar que el ejercicio existe.
 */
function audienceFail(deny: "hidden" | "notAuthor", gone: string): Fail {
  return fail(deny === "notAuthor" ? EXERCISE_AUDIENCE_COPY.notAuthor : gone);
}

/** Lo que el veredicto de C-EJP5 necesita del ejercicio (va en la misma lectura). */
const AUDIENCE_SELECT = { tenantId: true, audience: true, createdById: true } as const;

/** El ejercicio PROPIO y vivo (un global tiene `tenantId` NULL: no matchea). Dentro de la tx del caller. */
async function ownLiveExerciseInTx(tx: Prisma.TransactionClient, tenantId: string, exerciseId: string) {
  return tx.exercise.findFirst({
    where: { id: exerciseId, tenantId, archivedAt: null },
    select: { id: true, slug: true, kind: true, ...AUDIENCE_SELECT },
  });
}

/** Error inesperado: el modo lectura con su copy; el resto al log con el código y sin mensaje (puede traer el epígrafe). */
function unexpected(e: unknown, op: string, fallback: string): Fail {
  const ro = readOnlyFailure(e);
  if (ro) return ro;
  // EJ-MIG-H2: dos posiciones iguales fallan recién al COMMIT como P2002. Con el lock no debería pasar; si pasa, el
  // estado que vio el usuario ya no es el de la base.
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return fail(EXERCISE_IMAGE_COPY.stale);
  logger.error("exercise_image.failed", {
    op,
    code: e instanceof Prisma.PrismaClientKnownRequestError ? e.code : e instanceof Error ? e.name : "unknown",
  });
  return fail(fallback);
}

/** Lo que muestra la imagen de un ejercicio propio: su detalle, la grilla («N fotos») y el cache de `getExercise`. */
function revalidateExercise(tenantId: string, ex: { slug: string; kind: string }) {
  const base = ex.kind === "MANUAL_THERAPY" ? "/terapia-manual" : "/biblioteca";
  revalidatePath(base);
  revalidatePath(`${base}/${ex.slug}`);
  revalidateTag(cacheTags.exercises(tenantId));
}

// ─── Alta ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Sube una imagen recortada (FormData: `exerciseId`, `caption?`, `file`). La posición la decide el server (primera
 * libre bajo el lock). Devuelve la imagen con su URL firmada para el staff (1 h).
 */
export async function addExerciseImage(form: FormData): Promise<ActionResult<ExerciseImageDTO>> {
  const actor = await getActor();
  const gate = await gateError(actor);
  if (gate) return fail(gate);
  if (!(form instanceof FormData)) return fail(SCOPY.invalid);
  const rawCaption = form.get("caption");
  const parsed = UploadExerciseImageFields.safeParse({
    exerciseId: form.get("exerciseId"),
    ...(rawCaption != null ? { caption: rawCaption } : {}),
  });
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? SCOPY.invalid, fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]> };
  }
  const { exerciseId } = parsed.data;
  const caption = parsed.data.caption ?? null;
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return fail(SCOPY.missing);
  // Tope antes de leer a memoria (el chequeo lo repite sobre los bytes reales).
  if (file.size > EXERCISE_IMAGE_LIMITS.maxBytes) return fail(EXERCISE_IMAGE_COPY.tooBig);
  // DEC-OGU: ausente = cliente viejo (vale); presente tiene que ser un archivo no vacío dentro del tope.
  const ogRaw = form.get(EXERCISE_IMAGE_OG.formField);
  if (ogRaw !== null && (!(ogRaw instanceof File) || ogRaw.size === 0 || ogRaw.size > EXERCISE_IMAGE_OG.maxBytes)) {
    return fail(EXERCISE_IMAGE_COPY.ogBad);
  }

  const rl = await rateLimit(`exercise-image:upload:${actor.userId}`, {
    limit: EXERCISE_IMAGE_UPLOAD_RATE.max,
    windowMs: EXERCISE_IMAGE_UPLOAD_RATE.windowSeconds * 1000,
  });
  if (!rl.ok) return fail(EXERCISE_IMAGE_COPY.rateLimited);

  const checked = checkExerciseImageBytes(new Uint8Array(await file.arrayBuffer()), file.type);
  if (!checked.ok) return checked;
  let ogBytes: Uint8Array | null = null;
  if (ogRaw instanceof File) {
    const og = checkExerciseOgThumbBytes(new Uint8Array(await ogRaw.arrayBuffer()), ogRaw.type);
    if (!og.ok) return og;
    ogBytes = og.bytes;
  }

  const tenantId = actor.tenantId;
  const viewer = await viewerOf(actor);
  // 3. Pre-chequeo sin lock: un ejercicio ajeno/archivado, que el actor no ve o no administra (C-EJP5), o lleno no
  //    sube nada a Storage. El veredicto se repite en la tx del paso 5 (es el que manda: la audiencia o el equipo
  //    pueden cambiar mientras sube).
  type Pre = { kind: "ok"; count: number } | { kind: "gone" } | { kind: "hidden" } | { kind: "notAuthor" };
  let pre: Pre;
  try {
    pre = await runWithRls(tenantId, async (tx): Promise<Pre> => {
      const ex = await ownLiveExerciseInTx(tx, tenantId, exerciseId);
      if (!ex) return { kind: "gone" };
      const deny = await exerciseImageManageErrorInTx(tx, tenantId, viewer, ex);
      if (deny) return { kind: deny };
      return { kind: "ok", count: await tx.exerciseImage.count({ where: { exerciseId, tenantId } }) };
    });
  } catch (e) {
    return unexpected(e, "add.precheck", EXERCISE_IMAGE_COPY.storageFailed);
  }
  if (pre.kind === "gone") return fail(EXERCISE_IMAGE_COPY.notOwn);
  if (pre.kind !== "ok") return audienceFail(pre.kind, EXERCISE_IMAGE_COPY.notOwn);
  if (pre.count >= EXERCISE_IMAGE_LIMITS.maxPerExercise) return fail(EXERCISE_IMAGE_COPY.full);
  if (!isStorageConfigured()) return fail(SCOPY.noStorage);

  // 4. Upload fuera de la tx, con una clave nueva que arma el server (nunca pisa: `upsert: false`). La miniatura OG
  //    (si vino) en paralelo: si una de las dos falla se borra la que entró y no hay fila (DEC-OGU).
  const imageId = randomUUID().replace(/-/g, "");
  const key = exerciseImageStorageKey(tenantId, exerciseId, imageId);
  const ogKey = ogBytes ? ogKeyFor(key) : null;
  const [up, upOg] = await Promise.all([
    storageUpload(EXERCISE_IMAGE_BUCKET, key, checked.bytes, checked.mime),
    ogKey && ogBytes ? storageUpload(EXERCISE_IMAGE_BUCKET, ogKey, ogBytes, EXERCISE_IMAGE_OG.mime) : null,
  ]);
  /** Lo que hay que compensar si la fila no llega a existir (nunca se loguean las claves). */
  const uploaded = ogKey ? [key, ogKey] : [key];
  if (!up.ok || (upOg && !upOg.ok)) {
    const landed = [up.ok ? key : null, upOg?.ok ? ogKey : null].filter((k): k is string => k !== null);
    await storageRemove(EXERCISE_IMAGE_BUCKET, landed);
    return fail(EXERCISE_IMAGE_COPY.storageFailed);
  }

  // 5. Tx con lock, re-chequeo, re-conteo e INSERT en la primera libre.
  type TxOut =
    | { kind: "ok"; position: number; ex: { slug: string; kind: string } }
    | { kind: "gone" }
    | { kind: "full" }
    | { kind: "hidden" }
    | { kind: "notAuthor" };
  let out: TxOut;
  try {
    out = await runWithRls(tenantId, async (tx): Promise<TxOut> => {
      await lockExerciseImagesInTx(tx, exerciseId);
      const ex = await ownLiveExerciseInTx(tx, tenantId, exerciseId);
      if (!ex) return { kind: "gone" };
      const deny = await exerciseImageManageErrorInTx(tx, tenantId, viewer, ex);
      if (deny) return { kind: deny };
      const taken = await tx.exerciseImage.findMany({ where: { exerciseId, tenantId }, select: { position: true } });
      const position = firstFreeImagePosition(taken.map((t) => t.position));
      if (position === null) return { kind: "full" };
      await tx.exerciseImage.create({
        data: {
          id: imageId,
          tenantId,
          exerciseId,
          position,
          storageKey: key,
          mime: checked.mime,
          width: checked.width,
          height: checked.height,
          sizeBytes: checked.bytes.length,
          caption,
          createdByUserId: actor.userId,
        },
      });
      await auditInTx(tx, {
        tenantId,
        actorId: actor.userId,
        action: "exercise.image.add",
        entity: "ExerciseImage",
        entityId: imageId,
        payload: { exerciseId, position },
      });
      return { kind: "ok", position, ex };
    });
  } catch (e) {
    // 6. La fila no existe: los objetos recién subidos (foto y miniatura) no los referencia nadie.
    await storageRemove(EXERCISE_IMAGE_BUCKET, uploaded);
    return unexpected(e, "add", EXERCISE_IMAGE_COPY.storageFailed);
  }
  if (out.kind !== "ok") {
    await storageRemove(EXERCISE_IMAGE_BUCKET, uploaded);
    if (out.kind === "hidden" || out.kind === "notAuthor") return audienceFail(out.kind, EXERCISE_IMAGE_COPY.notOwn);
    return fail(out.kind === "full" ? EXERCISE_IMAGE_COPY.full : EXERCISE_IMAGE_COPY.notOwn);
  }

  revalidateExercise(tenantId, out.ex);
  const url = (await signExerciseImage(tenantId, imageId, "staff")) ?? "";
  return {
    ok: true,
    data: toExerciseImageDTO({ id: imageId, position: out.position, width: checked.width, height: checked.height, caption }, url),
  };
}

// ─── Borrar ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Borra una imagen: primero el objeto de Storage y, solo si salió bien, la fila (C-EJ2). Compacta las posiciones. */
export async function deleteExerciseImage(input: DeleteExerciseImageInputRaw): Promise<ActionResult<{ id: string }>> {
  const actor = await getActor();
  const gate = await gateError(actor);
  if (gate) return fail(gate);
  const parsed = DeleteExerciseImageInput.safeParse(input);
  if (!parsed.success) return fail(SCOPY.invalid);
  const { id } = parsed.data;
  const tenantId = actor.tenantId;

  // La imagen de un ejercicio PROPIO del consultorio (archivado también: liberar Storage nunca hace daño), que el actor
  // ve y administra (C-EJP5). El veredicto va en ESTA tx, antes del `storageRemove`: después ya no hay vuelta atrás
  // (el objeto no se restaura), así que un par nunca llega a borrar el objeto de un ejercicio ajeno.
  const viewer = await viewerOf(actor);
  type Read = { kind: "ok"; exerciseId: string; storageKey: string } | { kind: "gone" } | { kind: "hidden" } | { kind: "notAuthor" };
  let row: Read;
  try {
    row = await runWithRls(tenantId, async (tx): Promise<Read> => {
      const img = await tx.exerciseImage.findFirst({
        where: { id, tenantId, exercise: { tenantId } },
        select: { exerciseId: true, storageKey: true, exercise: { select: AUDIENCE_SELECT } },
      });
      if (!img) return { kind: "gone" };
      const deny = await exerciseImageManageErrorInTx(tx, tenantId, viewer, img.exercise);
      if (deny) return { kind: deny };
      return { kind: "ok", exerciseId: img.exerciseId, storageKey: img.storageKey };
    });
  } catch (e) {
    return unexpected(e, "delete.read", EXERCISE_IMAGE_COPY.deleteFailed);
  }
  if (row.kind === "gone") return fail(EXERCISE_IMAGE_COPY.notFound);
  if (row.kind !== "ok") return audienceFail(row.kind, EXERCISE_IMAGE_COPY.notFound);
  const { exerciseId } = row;

  // DEC-OGU: la miniatura OG va en la misma llamada (si la foto es de antes de DEC o de un cliente viejo, no existe y
  // Storage no falla por eso). Si Storage falla quedan las dos y la fila: el usuario reintenta.
  const rm = await storageRemove(EXERCISE_IMAGE_BUCKET, [row.storageKey, ogKeyFor(row.storageKey)]);
  if (!rm.ok) return fail(EXERCISE_IMAGE_COPY.deleteFailed);

  let ex: { slug: string; kind: string } | null;
  try {
    ex = await runWithRls(tenantId, async (tx) => {
      await lockExerciseImagesInTx(tx, exerciseId);
      const gone = await tx.exerciseImage.deleteMany({ where: { id, tenantId, exerciseId } });
      if (gone.count === 0) return null; // otra pestaña la borró mientras tanto: el objeto ya no estaba
      // Compactación 0..n-1 en el orden actual (el único es diferido: los UPDATE de a uno no chocan antes del COMMIT).
      const rest = await tx.exerciseImage.findMany({
        where: { exerciseId, tenantId },
        orderBy: { position: "asc" },
        select: { id: true, position: true },
      });
      for (let i = 0; i < rest.length; i++) {
        if (rest[i].position !== i) {
          await tx.exerciseImage.updateMany({ where: { id: rest[i].id, tenantId }, data: { position: i } });
        }
      }
      await auditInTx(tx, {
        tenantId,
        actorId: actor.userId,
        action: "exercise.image.delete",
        entity: "ExerciseImage",
        entityId: id,
        payload: { exerciseId },
      });
      return tx.exercise.findFirst({ where: { id: exerciseId, tenantId }, select: { slug: true, kind: true } });
    });
  } catch (e) {
    // El objeto ya no está y la fila sí: la galería la omite (firma null) y el editor la muestra para reintentar.
    return unexpected(e, "delete", EXERCISE_IMAGE_COPY.deleteFailed);
  }
  if (!ex) return fail(EXERCISE_IMAGE_COPY.notFound);
  revalidateExercise(tenantId, ex);
  return { ok: true, data: { id } };
}

// ─── Reordenar ─────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Nuevo orden: `orderedIds` = exactamente las imágenes actuales del ejercicio (C-EJ2). Devuelve la lista firmada en el
 * orden nuevo (staff, con las que no se pudieron firmar incluidas: el editor necesita el conjunto completo).
 */
export async function reorderExerciseImages(input: ReorderExerciseImagesInputRaw): Promise<ActionResult<ExerciseImageDTO[]>> {
  const actor = await getActor();
  const gate = await gateError(actor);
  if (gate) return fail(gate);
  const parsed = ReorderExerciseImagesInput.safeParse(input);
  if (!parsed.success) return fail(EXERCISE_IMAGE_COPY.stale);
  const { exerciseId, orderedIds } = parsed.data;
  const tenantId = actor.tenantId;
  const viewer = await viewerOf(actor);

  type Out =
    | { kind: "ok"; ex: { slug: string; kind: string } }
    | { kind: "gone" }
    | { kind: "stale" }
    | { kind: "hidden" }
    | { kind: "notAuthor" };
  let out: Out;
  try {
    out = await runWithRls(tenantId, async (tx): Promise<Out> => {
      await lockExerciseImagesInTx(tx, exerciseId);
      const ex = await ownLiveExerciseInTx(tx, tenantId, exerciseId);
      if (!ex) return { kind: "gone" };
      // C-EJP5 antes de mirar los ids: a un par que no ve el ejercicio no se le contesta «cambiaron» (sería oráculo).
      const deny = await exerciseImageManageErrorInTx(tx, tenantId, viewer, ex);
      if (deny) return { kind: deny };
      const current = await tx.exerciseImage.findMany({
        where: { exerciseId, tenantId },
        select: { id: true, position: true },
      });
      if (!isSameImageSet(current.map((c) => c.id), orderedIds)) return { kind: "stale" };
      const pos = new Map(current.map((c) => [c.id, c.position]));
      let changed = 0;
      for (let i = 0; i < orderedIds.length; i++) {
        if (pos.get(orderedIds[i]) === i) continue;
        // De a uno: el único (exerciseId, position) es DEFERRABLE INITIALLY DEFERRED (M31), la permuta pasa al COMMIT.
        await tx.exerciseImage.updateMany({ where: { id: orderedIds[i], tenantId, exerciseId }, data: { position: i } });
        changed++;
      }
      if (changed > 0) {
        await auditInTx(tx, {
          tenantId,
          actorId: actor.userId,
          action: "exercise.image.reorder",
          entity: "Exercise",
          entityId: exerciseId,
          payload: { count: orderedIds.length, moved: changed },
        });
      }
      return { kind: "ok", ex };
    });
  } catch (e) {
    return unexpected(e, "reorder", EXERCISE_IMAGE_COPY.stale);
  }
  if (out.kind === "gone") return fail(EXERCISE_IMAGE_COPY.notOwn);
  if (out.kind === "stale") return fail(EXERCISE_IMAGE_COPY.stale);
  if (out.kind !== "ok") return audienceFail(out.kind, EXERCISE_IMAGE_COPY.notOwn);
  revalidateExercise(tenantId, out.ex);
  return { ok: true, data: await listSignedExerciseImages(tenantId, exerciseId, "staff", { keepUnsigned: true }) };
}

// ─── Epígrafe ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Cambia el epígrafe («Paso 1…»); vacío o solo espacios lo saca (NULL). */
export async function setExerciseImageCaption(
  input: UpdateExerciseImageCaptionInputRaw
): Promise<ActionResult<ExerciseImageDTO>> {
  const actor = await getActor();
  const gate = await gateError(actor);
  if (gate) return fail(gate);
  const parsed = UpdateExerciseImageCaptionInput.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? SCOPY.invalid, fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]> };
  }
  const { id, caption } = parsed.data;
  const tenantId = actor.tenantId;
  const viewer = await viewerOf(actor);

  type Row = { id: string; position: number; width: number; height: number; caption: string | null };
  type Out =
    | { kind: "ok"; row: Row; ex: { slug: string; kind: string } }
    | { kind: "gone" }
    | { kind: "hidden" }
    | { kind: "notAuthor" };
  let out: Out;
  try {
    out = await runWithRls(tenantId, async (tx): Promise<Out> => {
      const img = await tx.exerciseImage.findFirst({
        where: { id, tenantId, exercise: { tenantId, archivedAt: null } },
        select: { exerciseId: true, caption: true, exercise: { select: { slug: true, kind: true, ...AUDIENCE_SELECT } } },
      });
      if (!img) return { kind: "gone" };
      const deny = await exerciseImageManageErrorInTx(tx, tenantId, viewer, img.exercise);
      if (deny) return { kind: deny };
      if (img.caption !== caption) {
        await tx.exerciseImage.updateMany({ where: { id, tenantId }, data: { caption } });
        await auditInTx(tx, {
          tenantId,
          actorId: actor.userId,
          action: "exercise.image.caption",
          entity: "ExerciseImage",
          entityId: id,
          payload: { exerciseId: img.exerciseId },
        });
      }
      const row = await tx.exerciseImage.findFirstOrThrow({
        where: { id, tenantId },
        select: { id: true, position: true, width: true, height: true, caption: true },
      });
      return { kind: "ok", row, ex: { slug: img.exercise.slug, kind: img.exercise.kind } };
    });
  } catch (e) {
    return unexpected(e, "caption", EXERCISE_IMAGE_COPY.storageFailed);
  }
  if (out.kind === "gone") return fail(EXERCISE_IMAGE_COPY.notFound);
  if (out.kind !== "ok") return audienceFail(out.kind, EXERCISE_IMAGE_COPY.notFound);
  revalidateExercise(tenantId, out.ex);
  const url = (await signExerciseImage(tenantId, id, "staff")) ?? "";
  return { ok: true, data: toExerciseImageDTO(out.row, url) };
}

// Las firmas del contrato de EJ-K (`lib/exercise-images-types.ts`): si una cambia, esto no compila.
void (addExerciseImage satisfies UploadExerciseImageAction);
void (deleteExerciseImage satisfies DeleteExerciseImageAction);
void (reorderExerciseImages satisfies ReorderExerciseImagesAction);
void (setExerciseImageCaption satisfies UpdateExerciseImageCaptionAction);
