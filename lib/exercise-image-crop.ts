/**
 * F1 EJ-K (W1; `wip-20/bc-design-f1.md` C-EJ2, D-EJ-2): recorte guiado 4:5 de las imágenes de un ejercicio propio, en
 * el CLIENTE, con canvas y sin librerías (precedente: `lib/photo-resize.ts`). PURO salvo `browserDeps`: el editor de
 * EJ-UI (`components/biblioteca/image-cropper.tsx`) maneja el marco CSS con arrastre + slider de zoom usando estas
 * funciones, y al confirmar llama a `prepareExerciseImage`.
 *
 * Por qué así:
 *   - **4:5 vertical** (Martin, 12-nov: «que carguen formato 4:5 y quede prolijo»): es el formato de un paso de
 *     ejercicio en el celular (una persona de pie entra entera) y el de la galería; todas las imágenes iguales hacen
 *     que el carrusel no salte de alto entre una y otra.
 *   - **Salida JPEG 1080×1350 q0,85** (≈ 250-600 kB): nítida en un celular de 3x a ancho completo y lejos del tope del
 *     server (1,5 MB, `EXERCISE_IMAGE_LIMITS.maxBytes`). Si el recorte tiene menos de 1080 px de ancho, sale de ese
 *     tamaño: **no se agranda** (solo sumaría bytes, no detalle). Mínimo 480×600: menos se ve pixelado en el portal.
 *   - Ancho de salida **múltiplo de 4** → alto = ancho·5/4 exacto, así el server (`isExerciseImageAspectOk`) nunca
 *     rechaza por redondeo.
 *   - Siempre JPEG: el bucket guarda JPEG (la base admite PNG por si acaso) y una foto de ejercicio no necesita alfa.
 *     Lo transparente de un PNG/WEBP se aplana sobre BLANCO (sin eso sale negro).
 *   - Entrada PNG/JPEG/WEBP ≤ 20 MB, sin HEIC en `accept` (iOS convierte a JPEG solo si el `accept` no lo incluye):
 *     las mismas reglas que la foto del profesional (`PHOTO_INPUT_TYPES`, `PHOTO_ACCEPT`).
 *
 * Modelo del recorte: `CropState = { zoom, cx, cy }`, con el centro del recorte como FRACCIÓN de la imagen (0..1) para
 * que «entra centrada» sea `{ zoom: 1, cx: 0.5, cy: 0.5 }` sin conocer el tamaño. `zoom = 1` es el 4:5 más grande que
 * entra (como `object-fit: cover` sobre el marco); `zoom = 2` muestra la mitad de ancho. Toda función que recibe un
 * estado lo acota (`clampCropState`): el recorte nunca sale de la imagen, así que el marco nunca muestra vacío.
 *
 * DEC-OGU (decisión 6 de Martin, 13-nov): del MISMO canvas sale además la tarjeta de la vista previa (OG) 1200×630
 * (`renderOgThumb`, contrato en `EXERCISE_IMAGE_OG`). Va en el mismo `FormData` como `og`. Nunca frena la foto: si el
 * navegador no puede armarla o no entra en 200 KiB, sale `og: null` y la OG del link cae al «mockup».
 */
import {
  PHOTO_ACCEPT,
  PHOTO_INPUT_MAX_BYTES,
  PHOTO_INPUT_TYPES,
  type CanvasLike,
  type DecodedPhoto,
  type PhotoInputType,
  type PhotoResizeDeps,
} from "@/lib/photo-resize";
import { EXERCISE_IMAGE_LIMITS, EXERCISE_IMAGE_OG } from "@/lib/exercise-images-types";

export const CROP_OUTPUT = { width: 1080, height: 1350 } as const;
export const CROP_MIN_OUTPUT = { width: 480, height: 600 } as const;
/** Tope del slider. Además, nunca tanto como para que el recorte quede bajo 480 px de ancho (`maxZoomFor`). */
export const CROP_MAX_ZOOM = 4;
export const CROP_JPEG_QUALITY = 0.85;
export const CROP_INPUT_MAX_BYTES = PHOTO_INPUT_MAX_BYTES;
export const CROP_INPUT_TYPES = PHOTO_INPUT_TYPES;
/** `accept` del `<input type="file" multiple>`. */
export const CROP_ACCEPT = PHOTO_ACCEPT;

export const CROP_COPY = {
  badType: "La imagen tiene que ser PNG, JPEG o WEBP.",
  empty: "El archivo está vacío. Elegí otra imagen.",
  inputTooBig: "La imagen pesa más de 20 MB. Elegí una más liviana.",
  unreadable: "No pudimos abrir la imagen. Probá con otra en PNG, JPEG o WEBP.",
  tooSmall: "La imagen es muy chica: tiene que medir al menos 480 × 600 px.",
  noCanvas: "Este navegador no puede preparar la imagen. Probá desde otro navegador.",
  tooBig: "Aun achicada, la imagen pesa más de 1,5 MB. Probá con otra.",
  encodeFailed: "No pudimos preparar la imagen. Probá de nuevo o con otra.",
} as const;

export type ImageSize = { width: number; height: number };
export type CropState = { zoom: number; cx: number; cy: number };
/** Rectángulo de origen en píxeles de la imagen (puede tener decimales: el preview lo usa tal cual). */
export type CropRect = { x: number; y: number; width: number; height: number };

export const INITIAL_CROP: CropState = { zoom: 1, cx: 0.5, cy: 0.5 };

const clamp = (v: number, lo: number, hi: number) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo);

// ─── Entrada ───────────────────────────────────────────────────────────────────────────────────────────────────────

const EXT_TYPE: Record<string, PhotoInputType> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" };

export type CropInputCheck = { ok: true; type: PhotoInputType } | { ok: false; error: string };

/** Tipo y tamaño de lo elegido. Algunos selectores de Android mandan `type` vacío: cae a la extensión. */
export function checkCropInput(file: { type: string; size: number; name?: string }): CropInputCheck {
  const mime = file.type.toLowerCase();
  const ext = (file.name ?? "").toLowerCase().split(".").pop() ?? "";
  const type = (CROP_INPUT_TYPES as readonly string[]).includes(mime)
    ? (mime as PhotoInputType)
    : mime === ""
      ? EXT_TYPE[ext]
      : undefined;
  if (!type) return { ok: false, error: CROP_COPY.badType };
  if (file.size === 0) return { ok: false, error: CROP_COPY.empty };
  if (file.size > CROP_INPUT_MAX_BYTES) return { ok: false, error: CROP_COPY.inputTooBig };
  return { ok: true, type };
}

// ─── Geometría ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** El 4:5 más grande que entra (zoom 1), centrado. */
export function baseCropSize(size: ImageSize): { width: number; height: number } {
  const { width: w, height: h } = size;
  // Más ancha que 4:5 → manda el alto; si no, manda el ancho.
  return w * 5 > h * 4 ? { width: (h * 4) / 5, height: h } : { width: w, height: (w * 5) / 4 };
}

/** ¿Se puede sacar un 4:5 de al menos 480×600 de esta imagen? */
export function canCrop(size: ImageSize): boolean {
  return Math.floor(baseCropSize(size).width) >= CROP_MIN_OUTPUT.width;
}

/** Zoom máximo: `CROP_MAX_ZOOM`, o menos para que el recorte no baje de 480 px de ancho (se vería pixelado). */
export function maxZoomFor(size: ImageSize): number {
  const base = baseCropSize(size).width;
  return clamp(base / CROP_MIN_OUTPUT.width, 1, CROP_MAX_ZOOM);
}

/** Estado acotado: zoom entre 1 y `maxZoomFor`, centro tal que el recorte quede adentro de la imagen. */
export function clampCropState(size: ImageSize, state: CropState): CropState {
  const zoom = clamp(state.zoom, 1, maxZoomFor(size));
  const base = baseCropSize(size);
  const halfW = base.width / zoom / 2 / size.width;
  const halfH = base.height / zoom / 2 / size.height;
  return { zoom, cx: clamp(state.cx, halfW, 1 - halfW), cy: clamp(state.cy, halfH, 1 - halfH) };
}

/** Rectángulo de origen del estado (ya acotado). */
export function cropRect(size: ImageSize, state: CropState): CropRect {
  const s = clampCropState(size, state);
  const base = baseCropSize(size);
  const width = base.width / s.zoom;
  const height = base.height / s.zoom;
  return { x: s.cx * size.width - width / 2, y: s.cy * size.height - height / 2, width, height };
}

/**
 * Arrastre en el marco: mover el dedo `dx` px a la derecha mueve la IMAGEN a la derecha, o sea el recorte a la
 * izquierda. `frameWidthPx` = ancho del marco en pantalla (convierte px de pantalla a px de la imagen).
 */
export function panBy(size: ImageSize, state: CropState, dxFrame: number, dyFrame: number, frameWidthPx: number): CropState {
  const rect = cropRect(size, state);
  const k = frameWidthPx > 0 ? rect.width / frameWidthPx : 0;
  const cx = (rect.x + rect.width / 2 - dxFrame * k) / size.width;
  const cy = (rect.y + rect.height / 2 - dyFrame * k) / size.height;
  return clampCropState(size, { zoom: clampCropState(size, state).zoom, cx, cy });
}

/**
 * Zoom con un punto fijo del marco (`anchor` en fracción del marco, 0..1; por defecto el centro): el punto de la imagen
 * que está bajo el ancla sigue ahí después del zoom (rueda / pellizco). El slider usa el centro.
 */
export function zoomTo(
  size: ImageSize,
  state: CropState,
  nextZoom: number,
  anchor: { fx: number; fy: number } = { fx: 0.5, fy: 0.5 }
): CropState {
  const rect = cropRect(size, state);
  const zoom = clamp(nextZoom, 1, maxZoomFor(size));
  const base = baseCropSize(size);
  const fx = clamp(anchor.fx, 0, 1);
  const fy = clamp(anchor.fy, 0, 1);
  const px = rect.x + fx * rect.width;
  const py = rect.y + fy * rect.height;
  const w = base.width / zoom;
  const h = base.height / zoom;
  return clampCropState(size, { zoom, cx: (px - fx * w + w / 2) / size.width, cy: (py - fy * h + h / 2) / size.height });
}

/**
 * Cómo pintar la imagen dentro del marco (preview): `<img>` a su tamaño natural con `transform-origin: 0 0` y
 * `transform: translate(x px, y px) scale(scale)`. Sale del mismo `cropRect` que el canvas: lo que se ve es lo que se
 * sube.
 */
export function previewTransform(size: ImageSize, state: CropState, frameWidthPx: number): { scale: number; x: number; y: number } {
  const rect = cropRect(size, state);
  const scale = frameWidthPx / rect.width;
  return { scale, x: -rect.x * scale, y: -rect.y * scale };
}

/** Tamaño de salida: ≤ 1080 de ancho, sin agrandar, múltiplo de 4 (alto exacto); null si queda bajo 480×600. */
export function outputSizeFor(rect: CropRect): ImageSize | null {
  const w = Math.floor(Math.min(CROP_OUTPUT.width, Math.floor(rect.width + 1e-6)) / 4) * 4;
  if (w < CROP_MIN_OUTPUT.width) return null;
  return { width: w, height: (w * 5) / 4 };
}

/**
 * Rectángulo de origen en enteros y adentro de la imagen (un borde fuera haría que el suavizado mezcle transparente y
 * el JPEG saque una línea gris). El desvío de ±1 px de origen no se ve: el canvas lo escala al tamaño exacto de salida.
 */
export function integerSourceRect(size: ImageSize, rect: CropRect): CropRect {
  const W = Math.floor(size.width);
  const H = Math.floor(size.height);
  const x = clamp(Math.round(rect.x), 0, W - 1);
  const y = clamp(Math.round(rect.y), 0, H - 1);
  return { x, y, width: Math.max(1, Math.min(Math.round(rect.width), W - x)), height: Math.max(1, Math.min(Math.round(rect.height), H - y)) };
}

/** Calidades en orden hasta entrar en 1,5 MB (una foto con mucho detalle a 0,85 puede pasarse). */
export function cropEncodePlan(): number[] {
  return [CROP_JPEG_QUALITY, 0.78, 0.7, 0.6];
}

// ─── Ejecución con canvas ──────────────────────────────────────────────────────────────────────────────────────────

export type ExerciseCropDeps = PhotoResizeDeps;

export type PreparedExerciseImage =
  /** `og` = la tarjeta JPEG 1200×630 de la vista previa (DEC-OGU), o null si no se pudo armar (la foto sube igual). */
  | { ok: true; file: File; width: number; height: number; quality: number; og: File | null }
  | { ok: false; error: string };

/**
 * Igual que `lib/photo-resize.ts` (no exporta el suyo): `<img>` y no `createImageBitmap`, porque el `<img>` respeta la
 * orientación EXIF en todos los navegadores actuales y `drawImage` la hereda (una foto vertical de iPhone no sube
 * acostada). El editor puede inyectar un `decode` que devuelva el `<img>` que ya cargó para el preview.
 */
function browserDeps(): ExerciseCropDeps {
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

function toBlob(canvas: CanvasLike, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((b) => resolve(b), "image/jpeg", quality);
    } catch {
      resolve(null);
    }
  });
}

// ─── Tarjeta de la vista previa (OG) · DEC-OGU ─────────────────────────────────────────────────────────────────────

/** Calidades de la tarjeta OG hasta entrar en `EXERCISE_IMAGE_OG.maxBytes` (a 0,82 casi siempre entra: ~60-150 kB). */
export const OG_THUMB_QUALITIES = [0.82, 0.74, 0.66, 0.56] as const;
/** Lado chico del desenfoque: achicar a 24×30 y volver a agrandar con suavizado da un fondo difuso en TODOS los
 *  navegadores (`ctx.filter = "blur()"` no existe en Safari) y, liso como queda, casi no pesa en el JPEG. */
const OG_BLUR = { width: 24, height: 30 } as const;
/** Fondo por si el desenfoque no cubre algún borde por redondeo (navy de la marca) y velo para que la foto resalte. */
const OG_BG = "#0f1e33";
const OG_VEIL = "rgba(15, 30, 51, 0.42)";

/**
 * La tarjeta OG (contrato en `EXERCISE_IMAGE_OG`): fondo = la foto en «cover» desenfocada + velo; la foto 4:5 nítida
 * al centro a alto completo. `photo` es el canvas de la foto YA recortada (lo que se ve es lo que se sube). null si el
 * navegador no da contexto, no codifica o no entra en el tope: la foto se sube igual.
 */
async function renderOgThumb(photo: CanvasImageSource, size: ImageSize, deps: ExerciseCropDeps): Promise<File | null> {
  const { width: W, height: H, photo: slot, maxBytes, mime } = EXERCISE_IMAGE_OG;
  const blur = deps.createCanvas();
  blur.width = OG_BLUR.width;
  blur.height = OG_BLUR.height;
  const bctx = blur.getContext("2d");
  if (!bctx) return null;
  bctx.imageSmoothingEnabled = true;
  bctx.imageSmoothingQuality = "high";
  bctx.drawImage(photo, 0, 0, size.width, size.height, 0, 0, OG_BLUR.width, OG_BLUR.height);

  const card = deps.createCanvas();
  card.width = W;
  card.height = H;
  const ctx = card.getContext("2d");
  if (!ctx) return null;
  ctx.globalCompositeOperation = "source-over";
  ctx.fillStyle = OG_BG;
  ctx.fillRect(0, 0, W, H);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  // «cover» del 4:5 chico sobre 1200×630: todo el ancho y la franja central del alto.
  const sh = (OG_BLUR.width * H) / W;
  ctx.drawImage(blur as unknown as CanvasImageSource, 0, (OG_BLUR.height - sh) / 2, OG_BLUR.width, sh, 0, 0, W, H);
  ctx.fillStyle = OG_VEIL;
  ctx.fillRect(0, 0, W, H);
  ctx.drawImage(photo, 0, 0, size.width, size.height, slot.x, slot.y, slot.width, slot.height);

  for (const quality of OG_THUMB_QUALITIES) {
    const blob = await toBlob(card, quality);
    if (!blob) return null;
    if (blob.size <= maxBytes) return new File([blob], "og.jpg", { type: mime });
  }
  return null;
}

/**
 * La imagen recortada lista para el `FormData` (`file`) de `uploadExerciseImage`, o el error a mostrar. Nunca tira.
 * Sin `state` → centrada (así entra cada una de una selección múltiple; después se ajusta tocándola).
 */
export async function prepareExerciseImage(
  file: File,
  state: CropState = INITIAL_CROP,
  deps: ExerciseCropDeps = browserDeps()
): Promise<PreparedExerciseImage> {
  const check = checkCropInput(file);
  if (!check.ok) return check;
  let decoded: DecodedPhoto;
  try {
    decoded = await deps.decode(file);
  } catch {
    return { ok: false, error: CROP_COPY.unreadable };
  }
  try {
    if (!(decoded.width >= 1 && decoded.height >= 1)) return { ok: false, error: CROP_COPY.unreadable };
    const size = { width: decoded.width, height: decoded.height };
    if (!canCrop(size)) return { ok: false, error: CROP_COPY.tooSmall };
    const rect = cropRect(size, state);
    const out = outputSizeFor(rect);
    if (!out) return { ok: false, error: CROP_COPY.tooSmall };
    const src = integerSourceRect(size, rect);

    const canvas = deps.createCanvas();
    canvas.width = out.width;
    canvas.height = out.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return { ok: false, error: CROP_COPY.noCanvas };
    // Blanco DEBAJO: JPEG no tiene alfa y lo transparente de un PNG/WEBP saldría negro.
    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(decoded.image, src.x, src.y, src.width, src.height, 0, 0, out.width, out.height);

    let encoded = false;
    for (const quality of cropEncodePlan()) {
      const blob = await toBlob(canvas, quality);
      if (!blob) continue;
      encoded = true;
      if (blob.size > EXERCISE_IMAGE_LIMITS.maxBytes) continue;
      const file = new File([blob], "imagen.jpg", { type: "image/jpeg" });
      // DEC-OGU: la tarjeta sale del canvas de la foto (ya recortada y sobre blanco). Nunca tira ni frena la foto.
      let og: File | null = null;
      try {
        og = await renderOgThumb(canvas as unknown as CanvasImageSource, out, deps);
      } catch {
        og = null;
      }
      return { ok: true, file, width: out.width, height: out.height, quality, og };
    }
    return { ok: false, error: encoded ? CROP_COPY.tooBig : CROP_COPY.encodeFailed };
  } finally {
    decoded.release();
  }
}
