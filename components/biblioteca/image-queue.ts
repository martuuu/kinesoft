/**
 * F1 EJ-UI (W2; `wip-20/bc-design-f1.md` §A.1, C-EJ2): lógica PURA del gestor de fotos de un ejercicio propio
 * (`image-manager.tsx`) y del recorte (`image-cropper.tsx`). Vive fuera de los componentes para testearla sin DOM
 * (la capa unit corre en node, sin jsdom: `tests/unit/ej-ui-queue.test.tsx`).
 *
 * Qué resuelve:
 *   - **Selección múltiple con tope** (D-EJ-11): entran como mucho las que faltan para 10, contando las ya subidas y
 *     las que esperan en la bandeja. Lo que no entra o no sirve (HEIC, > 20 MB, vacío) no se suma: se avisa por nombre.
 *   - **Cola en serie** (handoff EJ-IMG → EJ-UI): una subida a la vez. En paralelo el server las acepta igual (lock +
 *     re-conteo), pero el orden final sería el de llegada al lock y no el de la bandeja; además una cola en serie deja
 *     mostrar «Subiendo 2 de 5» y frenar todo ante un error que se repetiría con cada foto (lleno, rate limit).
 *   - **Reorden**: mover por arrastre (slot más cercano al puntero), por botones (antes/después) o por teclado, siempre
 *     con el conjunto COMPLETO de ids (C-EJ2: si no, el server contesta «Actualizá la página»).
 *   - **Teclado del recorte**: flechas mueven, `+`/`−` acercan y alejan, `0` vuelve a centrar.
 */
import { EXERCISE_IMAGE_COPY, EXERCISE_IMAGE_LIMITS, type ExerciseImageDTO } from "@/lib/exercise-images-types";
import { checkCropInput, cropRect, INITIAL_CROP, type CropState, type ImageSize } from "@/lib/exercise-image-crop";

export const MAX_IMAGES = EXERCISE_IMAGE_LIMITS.maxPerExercise;
export const CAPTION_MAX = EXERCISE_IMAGE_LIMITS.captionMax;

export const IMAGE_MANAGER_COPY = {
  add: "Agregar fotos",
  addMore: "Agregar más fotos",
  formats: "PNG, JPEG o WEBP de hasta 20 MB. Quedan en formato vertical 4:5.",
  empty: "Todavía no hay fotos. Sumá una por paso del ejercicio: el paciente las ve en orden, como un carrusel.",
  count: (n: number) => `${n} de ${MAX_IMAGES}`,
  roomLeft: (n: number) =>
    n === 1 ? `Entra 1 foto más: el ejercicio puede tener hasta ${MAX_IMAGES}.` : `Entran ${n} fotos más: el ejercicio puede tener hasta ${MAX_IMAGES}.`,
  skipped: (name: string, error: string) => `«${name}»: ${error}`,
  trayTitle: (n: number) => (n === 1 ? "1 foto para subir" : `${n} fotos para subir`),
  trayHint: "Cada foto entra centrada. Tocala para ajustar el recorte antes de subirla.",
  upload: (n: number) => (n === 1 ? "Subir la foto" : `Subir ${n} fotos`),
  retryAll: (n: number) => (n === 1 ? "Reintentar la foto" : `Reintentar ${n} fotos`),
  uploadingOf: (i: number, n: number) => `Subiendo ${i} de ${n}…`,
  uploadSummary: (done: number, failed: number) => {
    const ok = done === 0 ? "" : done === 1 ? "Se subió 1 foto." : `Se subieron ${done} fotos.`;
    const ko = failed === 0 ? "" : failed === 1 ? "1 no se subió: reintentala desde la bandeja." : `${failed} no se subieron: reintentalas desde la bandeja.`;
    return [ok, ko].filter(Boolean).join(" ");
  },
  discard: "Descartar",
  discardTitle: (n: number) => (n === 1 ? "¿Descartar la foto sin subir?" : `¿Descartar las ${n} fotos sin subir?`),
  discardMessage: "Se pierde el recorte que ajustaste. Las fotos que ya subiste quedan.",
  remove: "Quitar",
  removeFromTray: (name: string) => `Quitar «${name}» de la bandeja`,
  adjust: (name: string) => `Ajustar el recorte de «${name}»`,
  retry: "Reintentar",
  status: {
    reading: "Abriendo…",
    ready: "Lista",
    queued: "En espera",
    preparing: "Preparando…",
    uploading: "Subiendo…",
    error: "No se subió",
    invalid: "No sirve",
  },
  captionLabel: "Epígrafe (opcional)",
  // ZB-5: sin «Paso 1: …» en el ejemplo: la galería ya numera («Paso 2 de 3») y un número escrito a mano queda mal al
  // reordenar.
  captionPlaceholder: "Acostate boca arriba con las rodillas flexionadas",
  captionHint: `Se ve debajo de la foto. Hasta ${CAPTION_MAX} caracteres. El número del paso lo pone solo.`,
  captionSave: "Guardar epígrafe",
  photoN: (i: number, n: number) => `Foto ${i} de ${n}`,
  select: (i: number) => `Foto ${i}: editar epígrafe, orden o borrar`,
  dragHandle: (i: number) => `Mover la foto ${i}. Arrastrá, o usá las flechas del teclado`,
  moveBefore: "Antes",
  moveAfter: "Después",
  moveBeforeLabel: (i: number) => `Mover la foto ${i} un lugar antes`,
  moveAfterLabel: (i: number) => `Mover la foto ${i} un lugar después`,
  moved: (i: number, n: number) => `La foto quedó en el lugar ${i} de ${n}.`,
  delete: "Borrar",
  deleting: "Borrando…",
  deleteLabel: (i: number) => `Borrar la foto ${i}`,
  deleteTitle: "¿Borrar esta foto?",
  deleteMessage: "Deja de verse en la biblioteca, en el portal y en los links compartidos. No se puede deshacer.",
  deleted: "Foto borrada",
  missing: "No pudimos cargar esta foto",
  missingHint: "Puede que se haya perdido. Borrala y volvé a subirla.",
  busyUploading: "Esperá a que terminen de subir para reordenar o borrar.",
} as const;

// ─── Selección ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** Lugar que queda: 10 − subidas − en la bandeja (las inservibles no ocupan lugar). */
export function roomLeft(savedCount: number, pendingCount: number): number {
  return Math.max(0, MAX_IMAGES - savedCount - pendingCount);
}

export type SelectionPlan = {
  /** Índices (en el orden elegido) de los archivos que entran a la bandeja. */
  accept: number[];
  /** Avisos para mostrar (por archivo que no sirve, más uno si no entraron todas). */
  notes: string[];
};

/**
 * Qué entra de una selección múltiple. Primero se descarta lo que no sirve (tipo, tamaño, vacío: `checkCropInput`, el
 * mismo chequeo que repite `prepareExerciseImage`), después se toman las que entran en el orden elegido.
 */
export function planSelection(files: readonly { name: string; type: string; size: number }[], room: number): SelectionPlan {
  const accept: number[] = [];
  const notes: string[] = [];
  let overflow = 0;
  files.forEach((f, i) => {
    const check = checkCropInput(f);
    if (!check.ok) {
      notes.push(IMAGE_MANAGER_COPY.skipped(f.name || "imagen", check.error));
      return;
    }
    if (accept.length < room) accept.push(i);
    else overflow++;
  });
  if (overflow > 0) notes.push(room === 0 ? EXERCISE_IMAGE_COPY.full : IMAGE_MANAGER_COPY.roomLeft(room));
  return { accept, notes };
}

// ─── Bandeja y cola ────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * - `reading`: decodificando para saber el tamaño (y si da para un 4:5 de 480×600).
 * - `ready`: centrada, se puede ajustar.
 * - `queued` → `preparing` (canvas) → `uploading` (action) → sale de la bandeja y aparece en la grilla.
 * - `error`: falló la subida; se reintenta.
 * - `invalid`: no se puede abrir o es muy chica; solo se quita (no ocupa lugar).
 */
export type PendingStatus = "reading" | "ready" | "queued" | "preparing" | "uploading" | "error" | "invalid";

export type PendingItem = {
  key: string;
  name: string;
  status: PendingStatus;
  size: ImageSize | null;
  crop: CropState;
  caption: string;
  error: string | null;
};

export function newPendingItem(key: string, name: string): PendingItem {
  return { key, name, status: "reading", size: null, crop: INITIAL_CROP, caption: "", error: null };
}

/** Ocupa lugar en el tope de 10 (todo menos lo inservible). */
export function occupiesSlot(item: PendingItem): boolean {
  return item.status !== "invalid";
}

export function patchItem(items: readonly PendingItem[], key: string, patch: Partial<PendingItem>): PendingItem[] {
  return items.map((it) => (it.key === key ? { ...it, ...patch } : it));
}

/** ¿Se puede ajustar el recorte? (No mientras sube ni si no se pudo abrir.) */
export function isAdjustable(item: PendingItem): boolean {
  return item.size !== null && (item.status === "ready" || item.status === "error" || item.status === "queued");
}

/** Lo que se sube al tocar «Subir N fotos» (o «Reintentar»): listas y fallidas. */
export function uploadableCount(items: readonly PendingItem[]): number {
  return items.filter((it) => it.size !== null && (it.status === "ready" || it.status === "error")).length;
}

/** Pone en cola las listas y las fallidas (en el orden de la bandeja). */
export function queueUploadable(items: readonly PendingItem[]): PendingItem[] {
  return items.map((it) =>
    it.size !== null && (it.status === "ready" || it.status === "error") ? { ...it, status: "queued", error: null } : it
  );
}

export function nextQueued(items: readonly PendingItem[]): PendingItem | null {
  return items.find((it) => it.status === "queued") ?? null;
}

export function isQueueRunning(items: readonly PendingItem[]): boolean {
  return items.some((it) => it.status === "queued" || it.status === "preparing" || it.status === "uploading");
}

/**
 * Errores que se repetirían con cada foto que sigue (lleno, rate limit, sin permiso): frenan la cola y las que
 * esperaban quedan con el mismo mensaje para reintentar después. El resto (Storage caído, una imagen que no se pudo
 * preparar) marca solo esa foto y la cola sigue.
 */
const HALTING_ERRORS: readonly string[] = [EXERCISE_IMAGE_COPY.full, EXERCISE_IMAGE_COPY.rateLimited, EXERCISE_IMAGE_COPY.notOwn];
export function isHaltingUploadError(error: string): boolean {
  return HALTING_ERRORS.includes(error);
}

export function haltQueue(items: readonly PendingItem[], error: string): PendingItem[] {
  return items.map((it) => (it.status === "queued" ? { ...it, status: "error", error } : it));
}

export type UploadStep = { kind: "ok" } | { kind: "error"; error: string };

/**
 * La cola EN SERIE: toma la próxima en cola, espera su subida y recién ahí sigue. `next` lee el estado vivo (la persona
 * puede quitar una que espera mientras sube otra). Un error de `isHaltingUploadError` corta la vuelta; el que llama
 * pone las que esperaban en error con `haltQueue`. Si `next` devolviera otra vez una ya procesada (el que llama no la
 * sacó de «en cola»), corta en vez de quedar en un bucle infinito.
 */
export async function runSerialQueue(io: {
  next: () => PendingItem | null;
  upload: (item: PendingItem, ordinal: number) => Promise<UploadStep>;
}): Promise<{ done: number; failed: number; haltedBy: string | null }> {
  const seen = new Set<string>();
  let done = 0;
  let failed = 0;
  for (;;) {
    const item = io.next();
    if (!item || seen.has(item.key)) break;
    seen.add(item.key);
    const step = await io.upload(item, done + failed + 1);
    if (step.kind === "ok") {
      done++;
      continue;
    }
    failed++;
    if (isHaltingUploadError(step.error)) return { done, failed, haltedBy: step.error };
  }
  return { done, failed, haltedBy: null };
}

/** La primera ajustable después de sacar `key` (para que el recorte no quede vacío al quitar o subir la activa). */
export function nextActiveKey(items: readonly PendingItem[], removedKey: string | null): string | null {
  const rest = items.filter((it) => it.key !== removedKey);
  return rest.find(isAdjustable)?.key ?? null;
}

// ─── Fotos subidas: orden ──────────────────────────────────────────────────────────────────────────────────────────

/**
 * Miniatura del recorte en una caja 4:5 de cualquier tamaño, sin medirla: el `<img>` posicionado en PORCENTAJES de la
 * caja (left/width contra el ancho, top/height contra el alto). Sale del mismo `cropRect` que el canvas, así la
 * miniatura de la bandeja muestra exactamente lo que se va a subir.
 */
export function thumbStyle(size: ImageSize, state: CropState): { left: string; top: string; width: string; height: string } {
  const r = cropRect(size, state);
  const pct = (n: number) => `${(n * 100).toFixed(3)}%`;
  return { left: pct(-r.x / r.width), top: pct(-r.y / r.height), width: pct(size.width / r.width), height: pct(size.height / r.height) };
}

/** Las fotos en el orden de `ids` (las que no están en `ids` van al final, en su orden). */
export function orderByIds(images: readonly ExerciseImageDTO[], ids: readonly string[]): ExerciseImageDTO[] {
  const rank = new Map(ids.map((id, i) => [id, i]));
  const sorted = [...images].sort((a, b) => (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9));
  return withPositions(sorted);
}

export function sortByPosition(images: readonly ExerciseImageDTO[]): ExerciseImageDTO[] {
  return [...images].sort((a, b) => a.position - b.position);
}

/** Mueve el elemento de `from` a `to` (índices; fuera de rango = sin cambios). */
export function moveIndex<T>(list: readonly T[], from: number, to: number): T[] {
  if (from === to || from < 0 || from >= list.length || to < 0 || to >= list.length) return [...list];
  const next = [...list];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

/** Mueve la foto `id` `delta` lugares (−1 = antes, +1 = después), con tope en los extremos. */
export function moveById(images: readonly ExerciseImageDTO[], id: string, delta: number): ExerciseImageDTO[] {
  const from = images.findIndex((i) => i.id === id);
  if (from < 0) return [...images];
  const to = Math.max(0, Math.min(images.length - 1, from + delta));
  return withPositions(moveIndex(images, from, to));
}

/** Renumera 0..n-1 según el orden de la lista (lo mismo que hace el server al reordenar o borrar). */
export function withPositions(images: readonly ExerciseImageDTO[]): ExerciseImageDTO[] {
  return images.map((img, position) => (img.position === position ? img : { ...img, position }));
}

export function idsOf(images: readonly ExerciseImageDTO[]): string[] {
  return images.map((i) => i.id);
}

export function sameOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

/** Saca una foto y renumera (el server compacta las posiciones al borrar). */
export function removeImage(images: readonly ExerciseImageDTO[], id: string): ExerciseImageDTO[] {
  return withPositions(images.filter((i) => i.id !== id));
}

/** Suma la que devolvió la subida (va al final: el server inserta en la primera posición libre, que es la última). */
export function appendImage(images: readonly ExerciseImageDTO[], img: ExerciseImageDTO): ExerciseImageDTO[] {
  return sortByPosition([...images.filter((i) => i.id !== img.id), img]);
}

export function replaceImage(images: readonly ExerciseImageDTO[], img: ExerciseImageDTO): ExerciseImageDTO[] {
  return images.map((i) => (i.id === img.id ? img : i));
}

/**
 * Lo que devolvió el reorden, sin pisar un orden local más nuevo: si mientras viajaba el pedido la persona siguió
 * moviendo, se queda el orden local y se toman del server solo las URLs y epígrafes frescos.
 */
export function adoptServerImages(
  local: readonly ExerciseImageDTO[],
  server: readonly ExerciseImageDTO[]
): ExerciseImageDTO[] {
  const byId = new Map(server.map((s) => [s.id, s]));
  if (sameOrder(idsOf(local), idsOf(sortByPosition(server)))) return sortByPosition(server);
  return withPositions(local.map((l) => ({ ...(byId.get(l.id) ?? l), position: l.position })));
}

/**
 * Firma de una lista (para re-sincronizar con la prop cuando llega el árbol revalidado sin re-montar). Sin la URL:
 * cada lectura firma de nuevo y la URL cambia aunque nada haya cambiado.
 */
export function imagesSignature(images: readonly ExerciseImageDTO[]): string {
  return images.map((i) => `${i.id}:${i.position}:${i.url === "" ? "x" : "u"}:${i.caption ?? ""}`).join("|");
}

/**
 * Slot más cercano al puntero mientras se arrastra. Los rectángulos son los de los LUGARES de la grilla medidos al
 * empezar: la grilla no cambia de forma al reordenar (cambia qué foto está en cada lugar), así que no hace falta volver
 * a medir en cada movimiento.
 */
export function nearestSlot(rects: readonly { left: number; top: number; width: number; height: number }[], x: number, y: number): number {
  let best = -1;
  let bestD = Infinity;
  rects.forEach((r, i) => {
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const d = (x - cx) ** 2 + (y - cy) ** 2;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  });
  return best;
}

// ─── Teclado ───────────────────────────────────────────────────────────────────────────────────────────────────────

export type CropKeyAction =
  | { type: "pan"; dx: number; dy: number }
  | { type: "zoom"; delta: number }
  | { type: "reset" };

/** Px de pantalla por flecha (con Shift, cuatro veces más) y paso de zoom por tecla. */
export const CROP_KEY_STEP = 8;
export const CROP_ZOOM_STEP = 0.1;

/**
 * Teclado del marco del recorte. Las flechas mueven la IMAGEN (como arrastrarla con el dedo): → la corre a la derecha.
 * `+`/`=` acercan, `-`/`_` alejan (con y sin Shift: en el teclado en español `+` va sin Shift), `0` vuelve a centrar.
 */
export function cropKeyAction(key: string, shift: boolean): CropKeyAction | null {
  const step = shift ? CROP_KEY_STEP * 4 : CROP_KEY_STEP;
  switch (key) {
    case "ArrowLeft":
      return { type: "pan", dx: -step, dy: 0 };
    case "ArrowRight":
      return { type: "pan", dx: step, dy: 0 };
    case "ArrowUp":
      return { type: "pan", dx: 0, dy: -step };
    case "ArrowDown":
      return { type: "pan", dx: 0, dy: step };
    case "+":
    case "=":
    case "Add":
      return { type: "zoom", delta: CROP_ZOOM_STEP };
    case "-":
    case "_":
    case "Subtract":
      return { type: "zoom", delta: -CROP_ZOOM_STEP };
    case "0":
      return { type: "reset" };
    default:
      return null;
  }
}

/** Teclado del asa de reorden: ←/↑ = antes, →/↓ = después, Inicio/Fin = a los extremos. */
export function reorderKeyDelta(key: string, index: number, total: number): number | null {
  switch (key) {
    case "ArrowLeft":
    case "ArrowUp":
      return index > 0 ? -1 : null;
    case "ArrowRight":
    case "ArrowDown":
      return index < total - 1 ? 1 : null;
    case "Home":
      return index > 0 ? -index : null;
    case "End":
      return index < total - 1 ? total - 1 - index : null;
    default:
      return null;
  }
}

/** Zoom en porcentaje para el slider («150 %»). */
export function zoomPercent(zoom: number): string {
  return `${Math.round(zoom * 100)} %`;
}
