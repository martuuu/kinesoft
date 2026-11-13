/**
 * F1 EJ-K (W1; `wip-20/bc-design-f1.md` C-EJ1, C-EJ2, C-EJ4, C-EJ11): contrato PURO de las imágenes 4:5 de los
 * ejercicios PROPIOS (`ExerciseImage`, M31). Lo consumen las actions de EJ-IMG (`lib/exercise-images.ts`), el firmador
 * (`lib/exercise-images-internal.ts`), la lectura de EJ-EX, el portal (EJ-PORT), el link público (EJ-PUB) y la galería
 * (`components/exercise-gallery/`, EJ-GAL). Sin I/O ni server-only: también lo importa el cliente (editor y galería).
 *
 * Por qué una tabla aparte y no `ExerciseMedia` (C-EJ1): la policy de `ExerciseMedia` es `FOR SELECT USING (true)`
 * (catálogo global): una imagen propia ahí la leería cualquier consultorio. `ExerciseImage` es una tabla de tenant
 * normal (RLS ENABLE + FORCE) con FK compuesta `(exerciseId, tenantId)` → `Exercise(id, tenantId)`: una imagen de un
 * global o de otro consultorio da 23503 aunque la conexión sea BYPASSRLS.
 *
 * Las reglas del server (`isExerciseImageAspectOk`, `EXERCISE_IMAGE_LIMITS`) son MÁS estrictas que los CHECK de M31
 * (`width`/`height` 320..4096, `sizeBytes` ≤ 2 MiB): el CHECK es la red, esto es la regla de producto. El cliente
 * (`lib/exercise-image-crop.ts`) produce siempre algo que pasa estas reglas; el server las repite igual (el cliente
 * es del usuario).
 */
import { z } from "zod";
import type { ActionResult } from "@/lib/validation";

// ─── Límites (C-EJ2, D-EJ-11) ──────────────────────────────────────────────────────────────────────────────────────

export const EXERCISE_IMAGE_LIMITS = {
  /** Por ejercicio (D-EJ-11: sin tope por consultorio). = `ExerciseImage_position_check` 0..9. */
  maxPerExercise: 10,
  /**
   * Lo que acepta el server por imagen (C-EJ2). El cliente apunta a 1080×1350 JPEG 0,85 (~250-600 kB) y baja la
   * calidad hasta entrar. 1,5 MB y no los 2 MiB del CHECK: margen para el multipart dentro del body de 4,5 MB de Vercel.
   */
  maxBytes: 1_572_864,
  /** Ancho aceptado por el server (alto = ancho·5/4 ± 5). 480 = el mínimo del recorte; 2160 = el doble del objetivo. */
  minWidth: 480,
  maxWidth: 2160,
  /** `|w·5 − h·4| ≤ 5`: tolera el redondeo de un recorte con ancho no múltiplo de 4. */
  aspectTolerance: 5,
  /** = `ExerciseImage_caption_check`. */
  captionMax: 140,
} as const;

/** MIME que guarda la base (`ExerciseImage_mime_check`). El cliente siempre sube JPEG y el server rechaza PNG (ZA-2);
 *  PNG queda solo porque el CHECK de M31 lo admite (no se toca: aditivo). */
export const EXERCISE_IMAGE_STORED_MIMES = ["image/jpeg", "image/png"] as const;
export type ExerciseImageStoredMime = (typeof EXERCISE_IMAGE_STORED_MIMES)[number];

/** Bucket privado (EXTERNAL-CONFIG, EJ-MIG-H3): el de `ExerciseMedia`, con el prefijo `tenants/` para los propios. */
export const EXERCISE_IMAGE_BUCKET = "exercise-media";

/** TTL de la URL firmada (C-EJ4). El portal y el link público son superficies más expuestas: 10 minutos. */
export const EXERCISE_IMAGE_SIGN_TTL = { staff: 3600, portal: 600, public: 600 } as const;
export type ExerciseImageSignSurface = keyof typeof EXERCISE_IMAGE_SIGN_TTL;

/** Rate limit de subidas (C-EJ2): 60 cada 10 minutos por usuario. */
export const EXERCISE_IMAGE_UPLOAD_RATE = { max: 60, windowSeconds: 600 } as const;

/** Prefijo del advisory lock de la ingesta: `pg_advisory_xact_lock(hashtextextended('kinesoft:eximg:'||exerciseId,0))`. */
export const EXERCISE_IMAGE_LOCK_PREFIX = "kinesoft:eximg:";

/** ¿El ancho/alto que leyó el server (`readImageInfo`) es un 4:5 aceptable? (C-EJ2, en este orden de chequeo.) */
export function isExerciseImageAspectOk(width: number, height: number): boolean {
  if (!Number.isInteger(width) || !Number.isInteger(height)) return false;
  if (width < EXERCISE_IMAGE_LIMITS.minWidth || width > EXERCISE_IMAGE_LIMITS.maxWidth) return false;
  return Math.abs(width * 5 - height * 4) <= EXERCISE_IMAGE_LIMITS.aspectTolerance;
}

/**
 * La clave la arma SIEMPRE el server (C-EJ2): `tenants/<t>/exercises/<e>/<imageId>.jpg`. Cumple
 * `ExerciseImage_storageKey_check` (prefijo exacto, ≤ 200, sin `..`) con ids cuid (≤ 30). Un id con `/` o `..` es un
 * bug del caller: tira en vez de armar una clave que escape del prefijo.
 */
export function exerciseImageStorageKey(tenantId: string, exerciseId: string, imageId: string): string {
  for (const part of [tenantId, exerciseId, imageId]) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(part)) throw new Error("exerciseImageStorageKey: id inválido");
  }
  return `tenants/${tenantId}/exercises/${exerciseId}/${imageId}.jpg`;
}

/** Prefijo de un ejercicio (para listar/borrar huérfanos y para el test de paridad con el CHECK). */
export function exerciseImageStoragePrefix(tenantId: string, exerciseId: string): string {
  return `tenants/${tenantId}/exercises/${exerciseId}/`;
}

// ─── DTO ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Imagen tal como la ve el staff (editor y detalle de la biblioteca). `url` firmada por id (C-EJ4), nunca la clave.
 * `position` 0..9 (el orden de la galería).
 */
export type ExerciseImageDTO = {
  id: string;
  url: string;
  width: number;
  height: number;
  caption: string | null;
  position: number;
};
export const EXERCISE_IMAGE_DTO_KEYS = ["id", "url", "width", "height", "caption", "position"] as const;

/**
 * Lo que pinta `ExerciseGallery` (staff, portal y link público). Sin id: en el portal y el link no sale ningún id
 * (C-EJ7). `alt` opcional: si falta, la galería usa `galleryAlt` (epígrafe o «{ejercicio}, paso n»; C-EJ11).
 */
export type GalleryImage = {
  url: string;
  width: number;
  height: number;
  caption: string | null;
  alt?: string;
};

/** Fila como la lee el server (`select` explícito: `storageKey` NUNCA sale de acá). */
export type ExerciseImageRowLike = {
  id: string;
  position: number;
  width: number;
  height: number;
  caption: string | null;
};

export function toExerciseImageDTO(row: ExerciseImageRowLike, url: string): ExerciseImageDTO {
  return { id: row.id, url, width: row.width, height: row.height, caption: row.caption, position: row.position };
}

export function toGalleryImage(img: { url: string; width: number; height: number; caption: string | null }): GalleryImage {
  return { url: img.url, width: img.width, height: img.height, caption: img.caption };
}

/** C-EJ11: `alt` = epígrafe, o «{ejercicio}, paso n» (n desde 1). */
export function galleryAlt(caption: string | null | undefined, exerciseName: string, index: number): string {
  const c = (caption ?? "").replace(/\s+/g, " ").trim();
  if (c) return c;
  const name = exerciseName.replace(/\s+/g, " ").trim() || "Ejercicio";
  return `${name}, paso ${index + 1}`;
}

/** C-EJ11: `aria-label` de cada slide y el contador visible. */
export function gallerySlideLabel(index: number, total: number): string {
  return `Paso ${index + 1} de ${total}`;
}

// ─── Inputs de las actions de EJ-IMG ───────────────────────────────────────────────────────────────────────────────

const Id = z.string().trim().min(1).max(64);

/** Epígrafe opcional: `""`/espacios → null (= CHECK `caption IS NULL OR (≤ 140 AND btrim <> '')`). Una sola línea. */
export const ExerciseImageCaption = z.preprocess(
  (v) => (v == null ? null : typeof v === "string" ? v.replace(/\s+/g, " ").trim() || null : v),
  z
    .string()
    .max(EXERCISE_IMAGE_LIMITS.captionMax, `El epígrafe puede tener hasta ${EXERCISE_IMAGE_LIMITS.captionMax} caracteres.`)
    .nullable()
);

/**
 * Campos del `FormData` de `uploadExerciseImage` (además de `file`, que se valida por bytes en el server). La
 * posición NO la manda el cliente: el server inserta en la primera libre bajo el advisory lock (C-EJ2).
 */
export const UploadExerciseImageFields = z
  .object({ exerciseId: Id, caption: ExerciseImageCaption.optional() })
  .strict();
export type UploadExerciseImageFieldsRaw = z.input<typeof UploadExerciseImageFields>;

/** Reorden (C-EJ2): `orderedIds` = exactamente el conjunto actual (sin repetidos), si no «Actualizá la página». */
export const ReorderExerciseImagesInput = z
  .object({
    exerciseId: Id,
    orderedIds: z
      .array(Id)
      .min(1)
      .max(EXERCISE_IMAGE_LIMITS.maxPerExercise)
      .refine((ids) => new Set(ids).size === ids.length, "Hay imágenes repetidas en el orden."),
  })
  .strict();
export type ReorderExerciseImagesInputRaw = z.input<typeof ReorderExerciseImagesInput>;

export const UpdateExerciseImageCaptionInput = z.object({ id: Id, caption: ExerciseImageCaption }).strict();
export type UpdateExerciseImageCaptionInputRaw = z.input<typeof UpdateExerciseImageCaptionInput>;

export const DeleteExerciseImageInput = z.object({ id: Id }).strict();
export type DeleteExerciseImageInputRaw = z.input<typeof DeleteExerciseImageInput>;

/** Mismo conjunto, sin repetidos (el server lo compara contra lo que hay bajo el lock). */
export function isSameImageSet(currentIds: readonly string[], orderedIds: readonly string[]): boolean {
  if (currentIds.length !== orderedIds.length) return false;
  const cur = new Set(currentIds);
  if (cur.size !== currentIds.length) return false;
  const next = new Set(orderedIds);
  if (next.size !== orderedIds.length) return false;
  for (const id of next) if (!cur.has(id)) return false;
  return true;
}

/** Primera posición libre 0..9, o null si está lleno (C-EJ2: INSERT en la primera libre bajo el lock). */
export function firstFreeImagePosition(taken: readonly number[]): number | null {
  const used = new Set(taken);
  for (let p = 0; p < EXERCISE_IMAGE_LIMITS.maxPerExercise; p++) if (!used.has(p)) return p;
  return null;
}

// ─── Copy ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export const EXERCISE_IMAGE_COPY = {
  full: `El ejercicio ya tiene ${EXERCISE_IMAGE_LIMITS.maxPerExercise} imágenes. Borrá una para sumar otra.`,
  tooBig: "La imagen pesa más de 1,5 MB. Volvé a recortarla.",
  // ZA-2: el server acepta solo JPEG (el recorte del editor siempre lo produce; esto solo lo ve una subida por RPC).
  badType: "La imagen tiene que ser JPEG. Volvé a recortarla.",
  badAspect: "La imagen tiene que tener formato 4:5 (vertical). Volvé a recortarla.",
  stale: "Las imágenes cambiaron mientras editabas. Actualizá la página.",
  notFound: "Esa imagen ya no está. Actualizá la página.",
  notOwn: "Solo se pueden cargar imágenes en los ejercicios propios del consultorio.",
  rateLimited: "Subiste muchas imágenes seguidas. Esperá unos minutos y probá de nuevo.",
  storageFailed: "No pudimos guardar la imagen. Probá de nuevo en un momento.",
  deleteFailed: "No pudimos borrar la imagen. Probá de nuevo en un momento.",
} as const;

// ─── Firmas de EJ-IMG (solo tipos; `satisfies` en el módulo) ───────────────────────────────────────────────────────

/** `FormData` con `exerciseId`, `caption?` y `file` (JPEG ≤ 1,5 MB, 4:5; un PNG se rechaza: ZA-2). */
export type UploadExerciseImageAction = (form: FormData) => Promise<ActionResult<ExerciseImageDTO>>;
export type ReorderExerciseImagesAction = (input: ReorderExerciseImagesInputRaw) => Promise<ActionResult<ExerciseImageDTO[]>>;
export type UpdateExerciseImageCaptionAction = (
  input: UpdateExerciseImageCaptionInputRaw
) => Promise<ActionResult<ExerciseImageDTO>>;
export type DeleteExerciseImageAction = (input: DeleteExerciseImageInputRaw) => Promise<ActionResult<{ id: string }>>;
