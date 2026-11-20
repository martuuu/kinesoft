/**
 * GA · SIT-K (corrida 6, W1a; SIT-D §1.3 y §4.4, C-SIT7/C-SIT8/C-SIT15, D-SIT-10/11/12/24): reglas PURAS de las fotos
 * del sitio del consultorio (`TenantSiteImage`, M42).
 *
 * Lo usan el validador del server (W1b, `lib/clinic-site-images-internal.ts`), la ruta pública de fotos
 * (`app/(sede)/[slug]/foto/[file]/route.ts`), el armado del DTO (`lib/clinic-site-logic.ts`) y el recorte del
 * navegador (W2). Sin Prisma, sin `next/*`, sin Storage: si una medida cambia, cambia acá y en ningún otro lado.
 *
 * Por qué las claves las arma esta función y nadie las recibe (C-SIT7): el CHECK `TenantSiteImage_keys_check` exige
 * igualdad EXACTA con `<tenantId>/site/<id>/{l,s}.jpg`. Una clave que viniera del cliente podría apuntar a un logo, una
 * firma o al objeto de otro consultorio.
 */
import type { SiteTier } from "@/lib/site-tier";

/** Dominio del CHECK `TenantSiteImage_kind_check`. */
export const SITE_IMAGE_KINDS = ["BASE_SIDE", "COVER", "GALLERY"] as const;
export type SiteImageKind = (typeof SITE_IMAGE_KINDS)[number];

export type SiteImageVariant = "l" | "s";

type Dims = { w: number; h: number };
export type SiteImageSpec = {
  /** Proporción del recorte: 1:1 (lateral de «Partida») o 4:3 (portada y galería, con punto de foco). */
  ratio: "1:1" | "4:3";
  /** Variante grande objetivo (el navegador no agranda: si el original es más chico, queda entre `min` y esto). */
  large: Dims;
  /** Variante chica objetivo (exactamente la mitad de la grande, ± 1). */
  small: Dims;
  /** Original mínimo (lo que se pide al elegir el archivo). */
  min: Dims;
  /** Cuántas puede tener un consultorio. */
  max: number;
};

/** SIT-D §1.3 (D-SIT-12): tabla de tamaños. Valores cerrados por Martin en parte (el mínimo del lateral). */
export const SITE_IMAGE_SPECS: Record<SiteImageKind, SiteImageSpec> = {
  BASE_SIDE: { ratio: "1:1", large: { w: 1600, h: 1600 }, small: { w: 800, h: 800 }, min: { w: 1200, h: 1200 }, max: 1 },
  COVER: { ratio: "4:3", large: { w: 1600, h: 1200 }, small: { w: 800, h: 600 }, min: { w: 1200, h: 900 }, max: 1 },
  GALLERY: { ratio: "4:3", large: { w: 1200, h: 900 }, small: { w: 600, h: 450 }, min: { w: 800, h: 600 }, max: 6 },
};

export const SITE_GALLERY_MAX = SITE_IMAGE_SPECS.GALLERY.max;
/** Cada variante, ANTES de leerla a memoria (el bucket `practice-assets` tiene tope de 1 MB). */
export const SITE_IMAGE_FILE_MAX_BYTES = 1024 * 1024;
/** Suma de las dos variantes (espejo del CHECK `TenantSiteImage_size_check`). */
export const SITE_IMAGE_TOTAL_MAX_BYTES = 2 * 1024 * 1024;
/** 20 subidas cada 10 minutos por usuario. */
export const SITE_IMAGE_UPLOAD_RATE_LIMIT = { limit: 20, windowMs: 10 * 60_000 } as const;
/** Lock asesor del tope de la galería (molde `kinesoft:eximg:` de F1): `hashtextextended(prefix || tenantId, 0)`. */
export const SITE_IMAGE_LOCK_PREFIX = "kinesoft:siteimg:";
/** Epígrafe de la galería (espejo de `TenantSiteImage_caption_check`). */
export const SITE_IMAGE_CAPTION_MAX = 80;
/** Bucket privado (D-SIT-10). */
export const SITE_IMAGE_BUCKET = "practice-assets";

/** Portada y galería son del nivel Sitio; el lateral de «Partida» es de Base (Base es de todos). */
export function siteImageRequiresSitio(kind: SiteImageKind): boolean {
  return kind !== "BASE_SIDE";
}

export function isSiteImageKind(v: unknown): v is SiteImageKind {
  return typeof v === "string" && (SITE_IMAGE_KINDS as readonly string[]).includes(v);
}

// ──────────────────────────────────────────────────────────────────────
// Claves de Storage y URL pública
// ──────────────────────────────────────────────────────────────────────

/** Id de la fila (cuid que genera el server): forma cerrada, también es parte de la clave y de la URL pública. */
const IMAGE_ID_RE = /^[a-z0-9]{20,32}$/;
/** tenantId sin separadores de ruta (un id con `/` o `..` armaría una clave fuera de su carpeta). */
const TENANT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function isSiteImageIdShape(id: string): boolean {
  return IMAGE_ID_RE.test(id);
}

/** C-SIT7: las dos claves, exactamente como las exige el CHECK de M42. Tira con un id o un tenantId mal formados. */
export function siteImageStorageKeys(tenantId: string, imageId: string): { storageKey: string; thumbKey: string } {
  if (!TENANT_ID_RE.test(tenantId) || !IMAGE_ID_RE.test(imageId)) throw new Error("site-image: id inválido");
  return { storageKey: `${tenantId}/site/${imageId}/l.jpg`, thumbKey: `${tenantId}/site/${imageId}/s.jpg` };
}

/** `/<slug>/foto/<id>-<l|s>.jpg`: la canónica no lleva query (cada subida estrena id). */
export function sitePhotoPath(slug: string, imageId: string, variant: SiteImageVariant): string {
  return `/${encodeURIComponent(slug)}/foto/${imageId}-${variant}.jpg`;
}

/** El segmento `[file]` de la ruta pública → id + variante, o null (= 404 sin tocar nada). */
export function parseSitePhotoFile(file: string): { imageId: string; variant: SiteImageVariant } | null {
  const m = /^([a-z0-9]{20,32})-(l|s)\.jpg$/.exec(file);
  return m ? { imageId: m[1], variant: m[2] as SiteImageVariant } : null;
}

// ──────────────────────────────────────────────────────────────────────
// Medidas (paso 5 de la validación del server)
// ──────────────────────────────────────────────────────────────────────

export type SiteImageDimsError = "ratio" | "too_small" | "too_large" | "thumb";

/**
 * ¿Las dos variantes tienen la forma del tipo? Proporción (`|w·3 − h·4| ≤ 4` en 4:3, `|w − h| ≤ 2` en 1:1), ancho de la
 * grande entre el mínimo y el objetivo (el tope corta la bomba de descompresión) y la chica exactamente la mitad (± 1).
 * Más estricta que el CHECK de la base (que es solo red de seguridad).
 */
export function checkSiteImageDims(kind: SiteImageKind, large: Dims, small: Dims): { ok: true } | { ok: false; error: SiteImageDimsError } {
  const spec = SITE_IMAGE_SPECS[kind];
  const ints = [large.w, large.h, small.w, small.h].every((n) => Number.isInteger(n) && n > 0);
  if (!ints) return { ok: false, error: "ratio" };
  const ratioOk = spec.ratio === "1:1" ? Math.abs(large.w - large.h) <= 2 : Math.abs(large.w * 3 - large.h * 4) <= 4;
  if (!ratioOk) return { ok: false, error: "ratio" };
  if (large.w < spec.min.w || large.h < spec.min.h) return { ok: false, error: "too_small" };
  if (large.w > spec.large.w || large.h > spec.large.h) return { ok: false, error: "too_large" };
  const half = (n: number, of: number) => Math.abs(n * 2 - of) <= 2;
  if (!half(small.w, large.w) || !half(small.h, large.h)) return { ok: false, error: "thumb" };
  return { ok: true };
}

/** Copy de cada rechazo (rioplatense, sin jerga). */
export const SITE_IMAGE_DIMS_COPY: Record<SiteImageDimsError, string> = {
  ratio: "La foto no tiene el recorte que pide este lugar. Volvé a recortarla.",
  too_small: "La foto es muy chica para este lugar. Elegí una más grande.",
  too_large: "La foto es más grande de lo que esperábamos. Volvé a recortarla.",
  thumb: "No pudimos preparar la foto. Volvé a intentarlo.",
};

/** Punto de foco 0..100 (espejo de `TenantSiteImage_focus_check`): basura → centro. */
export function clampFocus(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.min(100, Math.max(0, Math.round(v))) : 50;
}

/** Primera posición libre de la galería (0..5), o null si está llena. */
export function nextGalleryPosition(taken: ReadonlyArray<number>): number | null {
  const used = new Set(taken);
  for (let i = 0; i < SITE_GALLERY_MAX; i++) if (!used.has(i)) return i;
  return null;
}

// ──────────────────────────────────────────────────────────────────────
// Qué fotos muestra el nivel vigente (C-SIT3 / C-SIT8)
// ──────────────────────────────────────────────────────────────────────

/** Vista del estilo del Sitio que usa el DTO (`clinic-site-types.ts`), repetida acá para no importar zod. */
export type SiteTemplateViewName = "clasica" | "calida" | "precisa" | "editorial";

/**
 * Qué estilos pintan fotos: «Cálida» y «Editorial» usan portada y galería; «Precisa» no usa fotos (§4.5) y el clásico
 * es el de antes (sin fotos propias). Lo que un estilo no pinta no viaja (C-SIT3) y su foto da 404 (C-SIT8).
 */
const TEMPLATE_PHOTOS: Record<SiteTemplateViewName, boolean> = { clasica: false, calida: true, precisa: false, editorial: true };

export function templateUsesPhotos(template: SiteTemplateViewName): boolean {
  return TEMPLATE_PHOTOS[template];
}

/**
 * Tipos de foto que la sede publica HOY (la ruta de fotos sirve solo estos; el resto da 404): Base «Partida» → el
 * lateral; Base «Centrada» → ninguno; Sitio → portada (si el estilo usa fotos) y galería (además, con `showGallery`).
 */
export function visibleSiteImageKinds(p: {
  tier: SiteTier;
  baseLayout: "CENTERED" | "SPLIT";
  template: SiteTemplateViewName;
  showGallery: boolean;
}): ReadonlySet<SiteImageKind> {
  if (p.tier === "BASE") return new Set(p.baseLayout === "SPLIT" ? (["BASE_SIDE"] as const) : []);
  if (!templateUsesPhotos(p.template)) return new Set();
  return new Set(p.showGallery ? (["COVER", "GALLERY"] as const) : (["COVER"] as const));
}

/** `alt`: el epígrafe en la galería; «Consultorio <nombre>» en la portada; vacío en el lateral (decorativa). */
export function siteImageAlt(kind: SiteImageKind, clinicName: string, caption: string | null): string {
  if (kind === "GALLERY") return caption?.trim() ?? "";
  if (kind === "COVER") return `Consultorio ${clinicName}`;
  return "";
}

/**
 * Logo sobre la imagen de «Partida» (decisión literal de Martin): un PNG puede tener transparencia y va directo sobre
 * la foto; un JPG no, y va dentro de un recuadro blanco para que no quede un rectángulo cortado.
 */
export function logoNeedsBox(logoStorageKey: string | null): boolean {
  return logoStorageKey !== null && !logoStorageKey.toLowerCase().endsWith(".png");
}
