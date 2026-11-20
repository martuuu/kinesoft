import "server-only";
/**
 * GA · SIT-IMG (corrida 6, W1b; SIT-D §1.3 y §4.4, C-SIT7, C-SIT8, C-SIT15): piezas server-only de las fotos del sitio
 * del consultorio (`TenantSiteImage`, M42). Las usan las actions (`lib/clinic-site-images.ts`) y la ruta pública
 * (`app/(sede)/[slug]/foto/[file]/route.ts`). Las reglas puras (medidas, claves, qué muestra cada nivel) viven en
 * `lib/site-image-logic.ts` (SIT-K): acá no se repite ninguna.
 *
 * Recorte de Martin del 21-nov: se construye un solo estilo de Sitio, «Precisa», que va SIN portada ni galería. Por eso
 * las actions solo aceptan el lateral de Base «Partida» (`SITE_IMAGE_KINDS_ENABLED`): subir una portada o una foto de
 * galería guardaría algo que ningún diseño pinta. El CHECK de M42 y las reglas de SIT-K ya admiten los tres tipos para
 * cuando se sumen los otros estilos; ese día se agrega el tipo acá y nada más.
 */
import type { Prisma, SaasPlan } from "@prisma/client";
import { unstable_cache } from "next/cache";
// La ruta pública de fotos no tiene Actor (visitante anónimo) → service channel (BYPASSRLS). See lib/db.ts#prismaService.
import { prismaService } from "@/lib/db";
import { CLINIC_SITES_TAG, DIRECTORY_TAG } from "@/lib/cache-tags";
import { readImageInfo } from "@/lib/file-sniff";
import { stripImageMetadata } from "@/lib/user-photo-logic";
import { TENANT_ACCESS_SELECT } from "@/lib/tenant-access";
import { isSiteSlugShape, siteBaseLayoutView, sitePublishable, siteTemplateView } from "@/lib/clinic-site-logic";
import {
  SITE_GRANT_SELECT,
  TENANT_SITE_SETTINGS_SELECT,
  siteTierOfTenant,
  tenantSiteSettingsOf,
} from "@/lib/clinic-site-internal";
import {
  SITE_IMAGE_DIMS_COPY,
  SITE_IMAGE_FILE_MAX_BYTES,
  SITE_IMAGE_LOCK_PREFIX,
  checkSiteImageDims,
  isSiteImageIdShape,
  siteImageStorageKeys,
  visibleSiteImageKinds,
  type SiteImageKind,
} from "@/lib/site-image-logic";
import type { SiteTier } from "@/lib/site-tier";

/** Tipos que las actions aceptan HOY (recorte del 21-nov, ver la cabecera). */
export const SITE_IMAGE_KINDS_ENABLED = ["BASE_SIDE"] as const satisfies readonly SiteImageKind[];

/** Copy de las actions (rioplatense, sin jerga). «No es lo que dice ser» es el mismo texto que el logo y F1. */
export const SITE_IMAGE_COPY = {
  invalid: "Los datos de la foto no son válidos. Recargá la página y probá de nuevo.",
  missing: "Elegí una foto.",
  tooBig: "La foto pesa demasiado. Volvé a recortarla.",
  badType: "La foto tiene que ser JPG. Volvé a recortarla.",
  fake: "El archivo no es lo que dice ser.",
  needsSitio: "Esta foto es del Sitio y tu consultorio hoy tiene el nivel Base.",
  notFound: "La foto no existe o ya la quitaste.",
  rateLimited: "Subiste muchas fotos seguidas. Esperá unos minutos y probá de nuevo.",
  noStorage: "Las imágenes no se pueden guardar en este entorno.",
  storageFailed: "No pudimos guardar la foto. Probá de nuevo.",
  removeFailed: "No pudimos quitar la foto. Probá de nuevo.",
} as const;

/** Lo que devuelven las actions al editor (W2b). `previewUrl` = URL firmada de 60 s de la chica (bucket privado). */
export type SiteImageDTO = {
  id: string;
  kind: SiteImageKind;
  width: number;
  height: number;
  focusX: number;
  focusY: number;
  previewUrl: string | null;
};

// ──────────────────────────────────────────────────────────────────────
// Validación de bytes (pasos 3 a 6 de SIT-D §1.3)
// ──────────────────────────────────────────────────────────────────────

type Variant = { bytes: Uint8Array; width: number; height: number };
export type SiteImagePairCheck = { ok: true; large: Variant; small: Variant } | { ok: false; error: string };

/**
 * Una variante: ≤ 1 MiB, magic bytes = MIME declarado (un PNG/SVG/HEIC con `type: image/jpeg` es «no es lo que dice
 * ser»), solo JPEG (el recorte del navegador siempre manda JPEG y la clave termina en `.jpg`), y sin metadatos
 * (`stripImageMetadata`: EXIF con el GPS de la foto del celular, XMP, comentarios y bytes después del EOI) con una
 * segunda lectura: lo que se guarda es lo que se validó.
 */
function checkVariant(raw: Uint8Array, declaredMime: string): { ok: true; v: Variant } | { ok: false; error: string } {
  if (!raw || raw.length === 0) return { ok: false, error: SITE_IMAGE_COPY.missing };
  if (raw.length > SITE_IMAGE_FILE_MAX_BYTES) return { ok: false, error: SITE_IMAGE_COPY.tooBig };
  const declared = (declaredMime ?? "").trim().toLowerCase();
  const info = readImageInfo(raw);
  if (!info) return { ok: false, error: SITE_IMAGE_COPY.fake };
  if (declared && declared !== info.mime) return { ok: false, error: SITE_IMAGE_COPY.fake };
  if (info.mime !== "image/jpeg") return { ok: false, error: SITE_IMAGE_COPY.badType };
  const bytes = stripImageMetadata(raw, "image/jpeg");
  const again = bytes ? readImageInfo(bytes) : null;
  if (!bytes || !again || again.mime !== "image/jpeg" || again.width !== info.width || again.height !== info.height) {
    return { ok: false, error: SITE_IMAGE_COPY.fake };
  }
  return { ok: true, v: { bytes, width: info.width, height: info.height } };
}

/** Las dos variantes + la forma del tipo (`checkSiteImageDims`: proporción, mínimo, tope y la chica a la mitad). */
export function checkSiteImagePair(
  kind: SiteImageKind,
  large: { raw: Uint8Array; mime: string },
  small: { raw: Uint8Array; mime: string }
): SiteImagePairCheck {
  const l = checkVariant(large.raw, large.mime);
  if (!l.ok) return l;
  const s = checkVariant(small.raw, small.mime);
  if (!s.ok) return s;
  const dims = checkSiteImageDims(kind, { w: l.v.width, h: l.v.height }, { w: s.v.width, h: s.v.height });
  if (!dims.ok) return { ok: false, error: SITE_IMAGE_DIMS_COPY[dims.error] };
  return { ok: true, large: l.v, small: s.v };
}

// ──────────────────────────────────────────────────────────────────────
// Transacción
// ──────────────────────────────────────────────────────────────────────

/** Lock asesor por consultorio (`kinesoft:siteimg:` + tenantId): serializa reemplazos y, el día que vuelva, el tope de galería. */
export async function lockSiteImagesInTx(tx: Prisma.TransactionClient, tenantId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${SITE_IMAGE_LOCK_PREFIX + tenantId}, 0))`;
}

/** Nivel efectivo del consultorio dentro de la tx del caller (con su `tenantId` a mano: la conexión de prod es BYPASSRLS). */
export async function siteTierInTx(tx: Prisma.TransactionClient, tenantId: string, now: Date): Promise<SiteTier> {
  const [t, grants] = await Promise.all([
    tx.tenant.findFirst({ where: { id: tenantId }, select: { saasPlan: true, ...TENANT_ACCESS_SELECT } }),
    tx.tenantSiteGrant.findMany({ where: { tenantId, revokedAt: null }, select: SITE_GRANT_SELECT }),
  ]);
  return t ? siteTierOfTenant(t, grants, now) : "BASE";
}

/**
 * EL ÚNICO borrado de filas de `TenantSiteImage` (allowlist de `tests/unit/arc-no-hard-delete.test.ts`, «reemplazo de
 * asset: foto del sitio»). Por qué se borra y no se archiva (BC4): la fila es el puntero a un objeto de Storage que se
 * reemplaza (como el logo, que se pone en NULL); M42 no tiene `archivedAt` y el único parcial «una sola lateral por
 * consultorio» no distingue vivas de archivadas. La foto no es un dato del paciente ni del consultorio: el
 * consultorio la vuelve a subir cuando quiera. El audit `tenant.site.image.*` deja el rastro.
 */
export async function dropSiteImageRowsInTx(tx: Prisma.TransactionClient, tenantId: string, ids: string[]): Promise<number> {
  if (ids.length === 0) return 0;
  return (await tx.tenantSiteImage.deleteMany({ where: { tenantId, id: { in: ids } } })).count;
}

// ──────────────────────────────────────────────────────────────────────
// Lookup de la ruta pública (C-SIT8)
// ──────────────────────────────────────────────────────────────────────

export type SitePhotoRef = { kind: SiteImageKind; l: string; s: string };
/** imageId → claves, SOLO de lo que el nivel, la variante y el estilo de hoy pintan. */
export type SitePhotoRefs = Record<string, SitePhotoRef>;

/**
 * Arma el lookup SIN caché (lo usan el cache y el test de integración). null = la sede no se publica. Mismo gate que la
 * sede (`sitePublishable`, C-SIT13) y la misma regla de qué se ve que el DTO (`visibleSiteImageKinds`): una foto que
 * el nivel de hoy no pinta (la galería de un Sitio que cayó a Base, la lateral con «Centrada») no está acá y da 404.
 * Las claves salen de la fila pero tienen que ser EXACTAMENTE las que arma `siteImageStorageKeys` (C-SIT7): si no,
 * no se sirven (el CHECK de M42 ya lo garantiza; esto es la red).
 */
export async function buildSitePhotoRefs(slug: string, now: Date = new Date()): Promise<SitePhotoRefs | null> {
  if (typeof slug !== "string" || !isSiteSlugShape(slug)) return null;
  const t = await prismaService.tenant.findFirst({
    where: { slug, siteEnabled: true },
    select: { id: true, slug: true, siteEnabled: true, saasPlan: true, ...TENANT_ACCESS_SELECT },
  });
  if (!t || !sitePublishable(t, now)) return null;
  const [grants, siteRow, rows] = await Promise.all([
    prismaService.tenantSiteGrant.findMany({ where: { tenantId: t.id, revokedAt: null }, select: SITE_GRANT_SELECT }),
    prismaService.tenantSite.findFirst({ where: { tenantId: t.id }, select: TENANT_SITE_SETTINGS_SELECT }),
    prismaService.tenantSiteImage.findMany({
      where: { tenantId: t.id },
      select: { id: true, kind: true, storageKey: true, thumbKey: true },
    }),
  ]);
  const tier = siteTierOfTenant(t as typeof t & { saasPlan: SaasPlan }, grants, now);
  const cfg = tenantSiteSettingsOf(siteRow);
  const template = tier === "SITIO" ? siteTemplateView(cfg.template) : "clasica";
  const visible = visibleSiteImageKinds({
    tier,
    baseLayout: siteBaseLayoutView(cfg.baseLayout) === "centrada" ? "CENTERED" : "SPLIT",
    template,
    showGallery: template !== "clasica" && cfg.showGallery,
  });
  const out: SitePhotoRefs = {};
  for (const r of rows) {
    if (!isSiteImageIdShape(r.id) || !visible.has(r.kind as SiteImageKind)) continue;
    const keys = siteImageStorageKeys(t.id, r.id);
    if (keys.storageKey !== r.storageKey || keys.thumbKey !== r.thumbKey) continue;
    out[r.id] = { kind: r.kind as SiteImageKind, l: r.storageKey, s: r.thumbKey };
  }
  return out;
}

/**
 * `clinic-site:photos:v1` + slug, mismos tags y vida que el índice de la sede. La ruta llega acá solo con una sede
 * publicada (lo chequea antes con `getClinicSite`), así que hay a lo sumo una entrada por sede: la basura no crea
 * entradas. Las claves no salen nunca en una respuesta.
 */
export const getSitePhotoRefs = unstable_cache(
  async (slug: string) => buildSitePhotoRefs(slug),
  ["clinic-site:photos:v1"],
  { tags: [DIRECTORY_TAG, CLINIC_SITES_TAG], revalidate: 600 }
);
