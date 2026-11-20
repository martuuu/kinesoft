/**
 * GA SIT-UI (SIT-D §1.3 y §6.3): recorte de las fotos del sitio EN EL NAVEGADOR, antes de subirlas con
 * `uploadSiteImage` (`lib/clinic-site-images.ts`).
 *
 * Es la matemática de `lib/exercise-image-crop.ts` (F1, otro dueño: no se toca) generalizada a la proporción de cada
 * tipo (`SITE_IMAGE_SPECS`: 1:1 el lateral de Base «Partida», 4:3 la portada y la galería). Cambia en tres cosas:
 *   • la proporción y los tamaños salen del tipo, no de una constante;
 *   • salen DOS variantes JPEG (grande `l` y chica `s`, exactamente la mitad): el server rechaza cualquier par que no
 *     pase `checkSiteImageDims`, así que las medidas se calculan acá con esa misma función como compuerta;
 *   • el original mínimo es el del tipo (1200 × 1200 para el lateral): una foto más chica se rechaza al elegirla, no
 *     después de subir 2 MB.
 *
 * Por qué JPEG y no WebP: Safari no exporta WebP desde canvas, y `readImageInfo` / `stripImageMetadata` del server solo
 * entienden PNG y JPEG. Lo transparente de un PNG se pinta sobre blanco (JPEG no tiene alfa: saldría negro).
 *
 * Calidad: empieza en 0,82 y baja hasta 0,60 hasta entrar en ~700 kB la grande y ~200 kB la chica (SIT-D §1.3); el tope
 * duro es el del server (`SITE_IMAGE_FILE_MAX_BYTES`, 1 MiB por archivo). Si a 0,60 no entra, error claro (no se sube
 * algo que el server va a rebotar).
 *
 * Puro salvo `prepareSiteImage`, que recibe el canvas y el decodificador inyectables (`PhotoResizeDeps`): los tests lo
 * corren en node con dobles; en la app usa `<img>` (respeta la orientación EXIF) y `document.createElement("canvas")`.
 */
import {
  CROP_COPY,
  CROP_MAX_ZOOM,
  checkCropInput,
  type CropRect,
  type CropState,
  type ImageSize,
} from "@/lib/exercise-image-crop";
import { PHOTO_ACCEPT, type CanvasLike, type DecodedPhoto, type PhotoResizeDeps } from "@/lib/photo-resize";
import {
  SITE_IMAGE_FILE_MAX_BYTES,
  SITE_IMAGE_SPECS,
  checkSiteImageDims,
  type SiteImageKind,
} from "@/lib/site-image-logic";

export type { CropRect, CropState, ImageSize };
export const SITE_CROP_ACCEPT = PHOTO_ACCEPT;
export const SITE_CROP_INITIAL: CropState = { zoom: 1, cx: 0.5, cy: 0.5 };
/** Calidades en orden hasta entrar en el objetivo de peso. */
export const SITE_CROP_QUALITIES = [0.82, 0.76, 0.7, 0.65, 0.6] as const;
/** Objetivo de peso por variante (SIT-D §1.3). El tope duro es `SITE_IMAGE_FILE_MAX_BYTES`. */
export const SITE_CROP_TARGET_BYTES = { l: 700 * 1024, s: 200 * 1024 } as const;

export const SITE_CROP_COPY = {
  ...CROP_COPY,
  tooSmall: (kind: SiteImageKind) => {
    const m = SITE_IMAGE_SPECS[kind].min;
    return `La imagen es muy chica: tiene que medir al menos ${m.w} × ${m.h} px.`;
  },
  tooHeavy: "No pudimos achicar la foto lo suficiente. Probá con otra.",
} as const;

/** Ancho / alto del recorte del tipo. */
export function siteCropAspect(kind: SiteImageKind): number {
  return SITE_IMAGE_SPECS[kind].ratio === "1:1" ? 1 : 4 / 3;
}

/** El recorte más grande de la proporción del tipo que entra en la imagen (zoom 1). */
export function siteBaseCrop(kind: SiteImageKind, size: ImageSize): { width: number; height: number } {
  const r = siteCropAspect(kind);
  return size.width / size.height > r
    ? { width: size.height * r, height: size.height }
    : { width: size.width, height: size.width / r };
}

/** ¿La imagen alcanza el original mínimo del tipo con el recorte más grande? */
export function canCropSite(kind: SiteImageKind, size: ImageSize): boolean {
  const base = siteBaseCrop(kind, size);
  const min = SITE_IMAGE_SPECS[kind].min;
  return Math.floor(base.width) >= min.w && Math.floor(base.height) >= min.h;
}

/** Zoom máximo: el que deja el recorte justo en el mínimo del tipo (y nunca más que el de F1). */
export function siteMaxZoom(kind: SiteImageKind, size: ImageSize): number {
  const base = siteBaseCrop(kind, size);
  const min = SITE_IMAGE_SPECS[kind].min;
  return Math.max(1, Math.min(CROP_MAX_ZOOM, base.width / min.w, base.height / min.h));
}

/** Zoom dentro de [1, máximo] y el centro dentro de la imagen (el recorte nunca se sale). */
export function clampSiteCrop(kind: SiteImageKind, size: ImageSize, s: CropState): CropState {
  const zoom = Math.min(siteMaxZoom(kind, size), Math.max(1, Number.isFinite(s.zoom) ? s.zoom : 1));
  const base = siteBaseCrop(kind, size);
  const hw = base.width / zoom / 2 / size.width;
  const hh = base.height / zoom / 2 / size.height;
  const clamp = (v: number, h: number) => Math.min(1 - h, Math.max(h, Number.isFinite(v) ? v : 0.5));
  return { zoom, cx: clamp(s.cx, hw), cy: clamp(s.cy, hh) };
}

/** El rectángulo de la imagen original que se recorta (en px de la imagen). */
export function siteCropRect(kind: SiteImageKind, size: ImageSize, state: CropState): CropRect {
  const s = clampSiteCrop(kind, size, state);
  const base = siteBaseCrop(kind, size);
  const width = base.width / s.zoom;
  const height = base.height / s.zoom;
  return { x: s.cx * size.width - width / 2, y: s.cy * size.height - height / 2, width, height };
}

/** Arrastrar dentro del marco: `dx/dy` en px del marco, que mide `frameWidthPx` de ancho. */
export function panSiteCrop(
  kind: SiteImageKind,
  size: ImageSize,
  state: CropState,
  dxFrame: number,
  dyFrame: number,
  frameWidthPx: number
): CropState {
  const rect = siteCropRect(kind, size, state);
  const k = rect.width / Math.max(1, frameWidthPx);
  return clampSiteCrop(kind, size, {
    zoom: state.zoom,
    cx: state.cx - (dxFrame * k) / size.width,
    cy: state.cy - (dyFrame * k) / size.height,
  });
}

/** Cómo pintar la imagen dentro del marco para que se vea el recorte: escala y desplazamiento en px del marco. */
export function sitePreviewTransform(
  kind: SiteImageKind,
  size: ImageSize,
  state: CropState,
  frameWidthPx: number
): { scale: number; x: number; y: number } {
  const rect = siteCropRect(kind, size, state);
  const scale = frameWidthPx / rect.width;
  return { scale, x: -rect.x * scale, y: -rect.y * scale };
}

/**
 * Medidas de las dos variantes para un recorte. La grande no agranda (si el recorte es más chico que el objetivo, queda
 * en su tamaño) y la chica es exactamente la mitad. En 4:3 el ancho va en múltiplos de 8 para que alto y mitades sean
 * enteros. null = el recorte quedó por debajo del mínimo del tipo. Pasa por `checkSiteImageDims` (la misma compuerta del
 * server): lo que sale de acá el server lo acepta.
 */
export function siteOutputSizes(
  kind: SiteImageKind,
  rect: Pick<CropRect, "width" | "height">
): { large: ImageSize; small: ImageSize } | null {
  const spec = SITE_IMAGE_SPECS[kind];
  let large: ImageSize;
  if (spec.ratio === "1:1") {
    const side = Math.floor(Math.min(rect.width, rect.height, spec.large.w) / 2) * 2;
    large = { width: side, height: side };
  } else {
    const w = Math.floor(Math.min(rect.width, (rect.height * 4) / 3, spec.large.w) / 8) * 8;
    large = { width: w, height: (w * 3) / 4 };
  }
  const small = { width: large.width / 2, height: large.height / 2 };
  const ok = checkSiteImageDims(kind, { w: large.width, h: large.height }, { w: small.width, h: small.height });
  return ok.ok ? { large, small } : null;
}

export type PreparedSiteImage =
  | { ok: true; large: File; small: File; width: number; height: number }
  | { ok: false; error: string };

function toBlob(canvas: CanvasLike, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((b) => resolve(b), "image/jpeg", quality);
    } catch {
      resolve(null);
    }
  });
}

function browserDeps(): PhotoResizeDeps {
  return {
    decode: async (file) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.decoding = "async";
      img.src = url;
      try {
        await img.decode();
      } catch (err) {
        URL.revokeObjectURL(url);
        throw err;
      }
      return { image: img, width: img.naturalWidth, height: img.naturalHeight, release: () => URL.revokeObjectURL(url) };
    },
    createCanvas: () => document.createElement("canvas") as unknown as CanvasLike,
  };
}

async function encode(
  src: CanvasImageSource,
  rect: CropRect,
  out: ImageSize,
  target: number,
  name: string,
  deps: PhotoResizeDeps
): Promise<File | "canvas" | "heavy"> {
  const canvas = deps.createCanvas();
  canvas.width = out.width;
  canvas.height = out.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "canvas";
  ctx.globalCompositeOperation = "source-over";
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, Math.round(rect.x), Math.round(rect.y), Math.round(rect.width), Math.round(rect.height), 0, 0, out.width, out.height);
  let last: Blob | null = null;
  for (const q of SITE_CROP_QUALITIES) {
    const blob = await toBlob(canvas, q);
    if (!blob) return "canvas";
    last = blob;
    if (blob.size <= target) break;
  }
  if (!last || last.size > SITE_IMAGE_FILE_MAX_BYTES) return "heavy";
  return new File([last], name, { type: "image/jpeg" });
}

/** Las dos variantes listas para el `FormData` de `uploadSiteImage` (`large`, `small`), o el error a mostrar. Nunca tira. */
export async function prepareSiteImage(
  file: File,
  kind: SiteImageKind,
  state: CropState = SITE_CROP_INITIAL,
  deps: PhotoResizeDeps = browserDeps()
): Promise<PreparedSiteImage> {
  const check = checkCropInput(file);
  if (!check.ok) return check;
  let decoded: DecodedPhoto;
  try {
    decoded = await deps.decode(file);
  } catch {
    return { ok: false, error: SITE_CROP_COPY.unreadable };
  }
  try {
    const size = { width: decoded.width, height: decoded.height };
    if (!(size.width >= 1 && size.height >= 1)) return { ok: false, error: SITE_CROP_COPY.unreadable };
    if (!canCropSite(kind, size)) return { ok: false, error: SITE_CROP_COPY.tooSmall(kind) };
    const rect = siteCropRect(kind, size, state);
    const sizes = siteOutputSizes(kind, rect);
    if (!sizes) return { ok: false, error: SITE_CROP_COPY.tooSmall(kind) };
    const large = await encode(decoded.image, rect, sizes.large, SITE_CROP_TARGET_BYTES.l, "l.jpg", deps);
    if (large === "canvas") return { ok: false, error: SITE_CROP_COPY.noCanvas };
    if (large === "heavy") return { ok: false, error: SITE_CROP_COPY.tooHeavy };
    const small = await encode(decoded.image, rect, sizes.small, SITE_CROP_TARGET_BYTES.s, "s.jpg", deps);
    if (small === "canvas") return { ok: false, error: SITE_CROP_COPY.noCanvas };
    if (small === "heavy") return { ok: false, error: SITE_CROP_COPY.tooHeavy };
    return { ok: true, large, small, width: sizes.large.width, height: sizes.large.height };
  } finally {
    decoded.release();
  }
}
