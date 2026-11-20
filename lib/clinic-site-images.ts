"use server";

/**
 * GA · SIT-IMG (corrida 6, W1b; SIT-D §1.3, C-SIT7, C-SIT11, C-SIT15): actions del editor «Sitio web» para las fotos
 * del sitio del consultorio (`TenantSiteImage`, M42). Hoy: subir, reemplazar y quitar la imagen lateral de Base
 * «Partida» (recorte del 21-nov: «Precisa» va sin portada ni galería; ver `lib/clinic-site-images-internal.ts`). El
 * logo NO pasa por acá: sigue en `lib/practice-assets.ts` (`uploadTenantLogo` / `removeTenantLogo`), que ya revalida la
 * sede.
 *
 * Cadena (AGENTS §4): `requireTenantSensitive()` (C-SIT11: Titular, Co-titular o quien tenga el permiso sensible; la
 * Secretaria con «Configuración» no) → `writableError` (solo lectura y soporte no escriben) → zod → rate limit (20 cada
 * 10 min por usuario, ANTES de leer los archivos a memoria) → `runWithRls` con `where: { tenantId }` a mano (en prod la
 * conexión tiene BYPASSRLS: es la única barrera). Audit en la tx, solo ids y tipo.
 *
 * Alta / reemplazo, en este orden y por qué (SIT-D §1.3, pasos 1-7):
 *   1. cada archivo ≤ 1 MiB ANTES de leerlo; bytes validados (`checkSiteImagePair`: JPEG real, medidas del tipo, sin
 *      metadatos y releído);
 *   2. si el tipo es del Sitio, el nivel vigente (pre-chequeo sin lock: sin Sitio no se sube nada);
 *   3. las dos variantes a Storage FUERA de la tx (Storage no es transaccional y una tx abierta durante dos uploads
 *      retiene una conexión y el lock), con un id nuevo: cada subida estrena URL, nada se pisa;
 *   4. tx con `kinesoft:siteimg:` + tenantId: re-chequeo del nivel, baja de la fila anterior del mismo tipo único e INSERT;
 *   5. si la tx falla → se borran los objetos NUEVOS (nadie los referencia); si commitea → se borran los VIEJOS (ya
 *      nadie los referencia). Si ese borrado falla queda un huérfano privado, logueado sin la clave.
 * Quitar: la fila primero (tx con lock y audit) y después los objetos: al revés, una falla de Storage dejaría una fila
 * que la sede publica apuntando a un objeto que ya no está.
 */
import { randomBytes } from "node:crypto";
import { revalidatePath, revalidateTag } from "next/cache";
import { z } from "zod";
import { runWithRls } from "@/lib/rls";
import { ForbiddenError, writableError, type Actor } from "@/lib/session";
import { requireTenantSensitive } from "@/lib/authz";
import { auditInTx } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { rateLimit } from "@/lib/rate-limit";
import { readOnlyFailure } from "@/lib/read-only-result";
import { CLINIC_SITES_TAG } from "@/lib/cache-tags";
import { isStorageConfigured, storageRemove, storageSign, storageUpload } from "@/lib/storage-internal";
import type { ActionResult } from "@/lib/validation";
import {
  SITE_IMAGE_FILE_MAX_BYTES,
  SITE_IMAGE_UPLOAD_RATE_LIMIT,
  clampFocus,
  isSiteImageIdShape,
  siteImageRequiresSitio,
  siteImageStorageKeys,
} from "@/lib/site-image-logic";
import {
  SITE_IMAGE_COPY,
  SITE_IMAGE_KINDS_ENABLED,
  checkSiteImagePair,
  dropSiteImageRowsInTx,
  lockSiteImagesInTx,
  siteTierInTx,
  type SiteImageDTO,
} from "@/lib/clinic-site-images-internal";

/** Bucket privado de la sede (= `SITE_IMAGE_BUCKET`; literal para que el guard de BC4 resuelva cada `storageRemove`). */
const BUCKET = "practice-assets" as const;
const PREVIEW_TTL_S = 60;

type Fail = { ok: false; error: string };
const fail = (error: string): Fail => ({ ok: false, error });

const UploadFields = z.object({
  kind: z.enum(SITE_IMAGE_KINDS_ENABLED),
  focusX: z.coerce.number().int().min(0).max(100).optional(),
  focusY: z.coerce.number().int().min(0).max(100).optional(),
});
const RemoveInput = z.object({ imageId: z.string().refine(isSiteImageIdShape) }).strict();

/** Permiso + escribible. null = puede seguir. */
async function gate(): Promise<{ actor: Actor } | Fail> {
  let actor: Actor;
  try {
    actor = await requireTenantSensitive();
  } catch (e) {
    if (e instanceof ForbiddenError) return fail(e.message);
    throw e;
  }
  const ro = writableError(actor);
  return ro ? fail(ro) : { actor };
}

function unexpected(e: unknown, op: string, fallback: string): Fail {
  const ro = readOnlyFailure(e);
  if (ro) return ro;
  logger.error("site_image.failed", { op, code: e instanceof Error ? e.name : "unknown" });
  return fail(fallback);
}

/** Lo que pinta la foto: la sede (índice, detalle y lookup de fotos comparten el tag) y el editor. Después del commit. */
function revalidateSite(slug: string): void {
  revalidateTag(CLINIC_SITES_TAG);
  revalidatePath(`/${slug}`);
  revalidatePath("/configuracion");
}

async function removeObjects(keys: string[], op: string): Promise<void> {
  const rm = await storageRemove(BUCKET, keys);
  // Nunca la clave en el log (lleva el tenantId).
  if (!rm.ok) logger.warn("site_image.orphan", { op });
}

/** Sube (o reemplaza) una foto. FormData: `kind`, `large`, `small` y opcionalmente `focusX` / `focusY` (0..100). */
export async function uploadSiteImage(form: FormData): Promise<ActionResult<SiteImageDTO>> {
  const g = await gate();
  if ("ok" in g) return g;
  const { actor } = g;
  if (!(form instanceof FormData)) return fail(SITE_IMAGE_COPY.invalid);
  const opt = (k: string) => {
    const v = form.get(k);
    return v === null || v === "" ? undefined : v;
  };
  const parsed = UploadFields.safeParse({ kind: form.get("kind"), focusX: opt("focusX"), focusY: opt("focusY") });
  if (!parsed.success) return fail(SITE_IMAGE_COPY.invalid);
  const { kind } = parsed.data;
  const focusX = clampFocus(parsed.data.focusX);
  const focusY = clampFocus(parsed.data.focusY);
  const large = form.get("large");
  const small = form.get("small");
  if (!(large instanceof File) || !(small instanceof File) || large.size === 0 || small.size === 0) {
    return fail(SITE_IMAGE_COPY.missing);
  }
  // Tope antes de leer a memoria (el chequeo lo repite sobre los bytes reales).
  if (large.size > SITE_IMAGE_FILE_MAX_BYTES || small.size > SITE_IMAGE_FILE_MAX_BYTES) return fail(SITE_IMAGE_COPY.tooBig);

  const rl = await rateLimit(`site-image:upload:${actor.userId}`, SITE_IMAGE_UPLOAD_RATE_LIMIT);
  if (!rl.ok) return fail(SITE_IMAGE_COPY.rateLimited);

  const checked = checkSiteImagePair(
    kind,
    { raw: new Uint8Array(await large.arrayBuffer()), mime: large.type },
    { raw: new Uint8Array(await small.arrayBuffer()), mime: small.type }
  );
  if (!checked.ok) return checked;

  const tenantId = actor.tenantId;
  const needsSitio = siteImageRequiresSitio(kind);
  if (needsSitio) {
    try {
      const tier = await runWithRls(tenantId, (tx) => siteTierInTx(tx, tenantId, new Date()));
      if (tier !== "SITIO") return fail(SITE_IMAGE_COPY.needsSitio);
    } catch (e) {
      return unexpected(e, "upload.precheck", SITE_IMAGE_COPY.storageFailed);
    }
  }
  if (!isStorageConfigured()) return fail(SITE_IMAGE_COPY.noStorage);

  // 24 hex = la forma de id que exige `isSiteImageIdShape` (y el CHECK de las claves de M42).
  const imageId = randomBytes(12).toString("hex");
  const keys = siteImageStorageKeys(tenantId, imageId);
  const fresh = [keys.storageKey, keys.thumbKey];
  const [upL, upS] = await Promise.all([
    storageUpload(BUCKET, keys.storageKey, checked.large.bytes, "image/jpeg"),
    storageUpload(BUCKET, keys.thumbKey, checked.small.bytes, "image/jpeg"),
  ]);
  if (!upL.ok || !upS.ok) {
    await removeObjects([upL.ok ? keys.storageKey : null, upS.ok ? keys.thumbKey : null].filter((k): k is string => k !== null), "upload.partial");
    return fail(SITE_IMAGE_COPY.storageFailed);
  }

  type TxOut = { kind: "ok"; oldKeys: string[] } | { kind: "needsSitio" };
  let out: TxOut;
  try {
    out = await runWithRls(tenantId, async (tx): Promise<TxOut> => {
      await lockSiteImagesInTx(tx, tenantId);
      if (needsSitio && (await siteTierInTx(tx, tenantId, new Date())) !== "SITIO") return { kind: "needsSitio" };
      // Tipo único (lateral, portada): la anterior sale en la misma tx que entra la nueva (el parcial único de M42 es la
      // red). La galería (hoy apagada) no reemplaza: suma hasta 6 bajo este mismo lock.
      const prev = await tx.tenantSiteImage.findMany({
        where: { tenantId, kind },
        select: { id: true, storageKey: true, thumbKey: true },
      });
      await dropSiteImageRowsInTx(tx, tenantId, prev.map((p) => p.id));
      await tx.tenantSiteImage.create({
        data: {
          id: imageId,
          tenantId,
          kind,
          position: 0,
          storageKey: keys.storageKey,
          thumbKey: keys.thumbKey,
          width: checked.large.width,
          height: checked.large.height,
          thumbWidth: checked.small.width,
          thumbHeight: checked.small.height,
          sizeBytes: checked.large.bytes.length + checked.small.bytes.length,
          focusX,
          focusY,
          createdByUserId: actor.userId,
        },
      });
      await auditInTx(tx, {
        tenantId,
        actorId: actor.userId,
        action: prev.length ? "tenant.site.image.replace" : "tenant.site.image.upload",
        entity: "TenantSiteImage",
        entityId: imageId,
        payload: { kind, replacedIds: prev.map((p) => p.id) },
      });
      return { kind: "ok", oldKeys: prev.flatMap((p) => [p.storageKey, p.thumbKey]) };
    });
  } catch (e) {
    // La fila nueva no existe: sus objetos no los referencia nadie.
    await removeObjects(fresh, "upload.rollback");
    return unexpected(e, "upload", SITE_IMAGE_COPY.storageFailed);
  }
  if (out.kind !== "ok") {
    await removeObjects(fresh, "upload.rollback");
    return fail(SITE_IMAGE_COPY.needsSitio);
  }
  // Después del commit: los objetos de la anterior ya no los referencia ninguna fila.
  if (out.oldKeys.length) await removeObjects(out.oldKeys, "upload.replace");
  revalidateSite(actor.tenantSlug);

  const signed = await storageSign(BUCKET, keys.thumbKey, PREVIEW_TTL_S);
  return {
    ok: true,
    data: {
      id: imageId,
      kind,
      width: checked.large.width,
      height: checked.large.height,
      focusX,
      focusY,
      previewUrl: signed.ok ? signed.data : null,
    },
  };
}

/** Quita una foto del sitio. Un id de otro consultorio responde lo mismo que uno que no existe. */
export async function removeSiteImage(input: { imageId: string }): Promise<ActionResult<{ id: string }>> {
  const g = await gate();
  if ("ok" in g) return g;
  const { actor } = g;
  const parsed = RemoveInput.safeParse(input);
  if (!parsed.success) return fail(SITE_IMAGE_COPY.notFound);
  const { imageId } = parsed.data;
  const tenantId = actor.tenantId;

  let oldKeys: string[] | null;
  try {
    oldKeys = await runWithRls(tenantId, async (tx) => {
      await lockSiteImagesInTx(tx, tenantId);
      const row = await tx.tenantSiteImage.findFirst({
        where: { id: imageId, tenantId },
        select: { kind: true, storageKey: true, thumbKey: true },
      });
      if (!row) return null;
      if ((await dropSiteImageRowsInTx(tx, tenantId, [imageId])) !== 1) return null;
      await auditInTx(tx, {
        tenantId,
        actorId: actor.userId,
        action: "tenant.site.image.remove",
        entity: "TenantSiteImage",
        entityId: imageId,
        payload: { kind: row.kind },
      });
      return [row.storageKey, row.thumbKey];
    });
  } catch (e) {
    return unexpected(e, "remove", SITE_IMAGE_COPY.removeFailed);
  }
  if (!oldKeys) return fail(SITE_IMAGE_COPY.notFound);
  await removeObjects(oldKeys, "remove");
  revalidateSite(actor.tenantSlug);
  return { ok: true, data: { id: imageId } };
}
