"use client";

/**
 * F1 EJ-UI (W2; `wip-20/bc-design-f1.md` §A.1, C-EJ2, C-EJ3, D-EJ-2, D-EJ-11) — gestor de las fotos 4:5 de un ejercicio
 * PROPIO, dentro del Drawer de edición (sección «Fotos», la monta EJ-UE con `next/dynamic` y le pasa
 * `getExercise().editorImages`). Pedido de Martin (12-nov): «que los Profesionales carguen formato 4:5 y quede
 * prolijo, con carousel y unas animaciones buenas».
 *
 * Contrato (literal, bloque de dueños de W2):
 *   `export function ImageManager(props: { exerciseId: string; exerciseName: string; images: ExerciseImageDTO[]
 *   /* editorImages *\/; onChange?: (images: ExerciseImageDTO[]) => void })`
 *
 * Una sola grilla 4:5, en el orden del carrusel:
 *   - Las subidas primero; detrás, las de la BANDEJA (elegidas, todavía sin subir). «Agregar fotos» acepta varias a la
 *     vez (PNG/JPEG/WEBP ≤ 20 MB, sin HEIC: iOS convierte a JPEG solo si el `accept` no lo incluye) hasta completar
 *     10. Cada una entra CENTRADA; tocándola se abre el recorte (`ImageCropper`) arriba de la grilla, inline en el
 *     Drawer, con su epígrafe opcional. Si se elige una sola, el recorte se abre solo.
 *   - «Subir N fotos» corre una COLA EN SERIE (una action por vez): el orden final es el de la bandeja, cada miniatura
 *     muestra su progreso (Preparando → Subiendo) y la que falla queda con «Reintentar». Un error que se repetiría con
 *     todas (lleno, rate limit, sin permiso) frena la cola. Al terminar, la miniatura de la bandeja SE CONVIERTE en la
 *     subida (misma `key` de React: no hay parpadeo ni salto, y la foto local queda debajo hasta que pinta la remota).
 *   - Reorden: arrastrando el asa (o la foto entera con el mouse) — framer `m` + `layout` + `drag` con `dragControls`,
 *     dentro del `LazyMotion` estricto de UIProviders (sin `Reorder`, que usa `motion` y es de un solo eje) — o con
 *     «Antes»/«Después» y las flechas del teclado en el asa. Siempre se manda el conjunto COMPLETO (C-EJ2); si el
 *     server contesta `stale` se recarga (`router.refresh()`) en vez de reintentar el mismo orden.
 *   - Tocar una subida abre su panel: epígrafe («Paso 1…», ≤ 140), Antes/Después y Borrar (`useConfirm` ANTES del
 *     primer await; ratchet `cf5-confirm-before-await`).
 *   - `url === ""` (la imagen existe pero no se pudo firmar): placeholder con «Borrar». Nunca se saca de la lista: el
 *     reorden exige estos ids exactos (W1-REV-5).
 *
 * Escrituras: todas por `useSaveAction` (AGENTS §5), con tres hooks separados para que la cola no trabe el epígrafe ni
 * el reorden (cada hook tiene su compuerta de doble clic): `uploadSave` (sin toast: el estado se ve en la miniatura),
 * `orderSave` (sin toast de éxito; error = toast y vuelta atrás) y `editSave` (epígrafe con «Guardado ✓» inline; borrar
 * con toast). Mientras sube la cola, reordenar y borrar quedan frenados: el conjunto de ids está cambiando.
 *
 * Sin `<form>` propio (puede vivir dentro del formulario del Drawer: no se anidan forms). Todos los botones son
 * `type="button"` y Enter en un epígrafe guarda ESE epígrafe sin mandar el formulario de afuera.
 * Dirty-guard: las fotos subidas ya están guardadas; lo que se pierde al cerrar es la bandeja. El root expone
 * `data-image-manager` y `data-pending="<n>"` para que el Drawer lo sume a su `dirty` (handoff a EJ-UE).
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AnimatePresence, LayoutGroup, m, useDragControls, type PanInfo } from "framer-motion";
import { Button } from "@/components/ui/button";
import { SaveButton } from "@/components/ui/save-button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useSaveAction } from "@/hooks/use-save-action";
import { DUR, EASE_IN_OUT, EASE_OUT, springSoft } from "@/lib/motion";
import { addExerciseImage, deleteExerciseImage, reorderExerciseImages, setExerciseImageCaption } from "@/lib/exercise-images";
import { EXERCISE_IMAGE_COPY, EXERCISE_IMAGE_OG, type ExerciseImageDTO } from "@/lib/exercise-images-types";
import { canCrop, CROP_ACCEPT, CROP_COPY, prepareExerciseImage, type CropState } from "@/lib/exercise-image-crop";
import { ImageCropper } from "./image-cropper";
import {
  adoptServerImages,
  appendImage,
  CAPTION_MAX,
  haltQueue,
  IMAGE_MANAGER_COPY as COPY,
  idsOf,
  imagesSignature,
  isAdjustable,
  isQueueRunning,
  moveById,
  moveIndex,
  nearestSlot,
  newPendingItem,
  nextActiveKey,
  nextQueued,
  occupiesSlot,
  orderByIds,
  patchItem,
  planSelection,
  queueUploadable,
  removeImage,
  reorderKeyDelta,
  replaceImage,
  roomLeft,
  runSerialQueue,
  sameOrder,
  sortByPosition,
  thumbStyle,
  uploadableCount,
  withPositions,
  type PendingItem,
} from "./image-queue";
import styles from "./image-manager.module.css";

type Selected = { kind: "saved"; id: string } | { kind: "pending"; key: string } | null;
type LocalFile = { file: File; src: string };
/** Lo que queda de la foto local después de subirla: la miniatura sigue igual hasta que pinta la remota. */
type Origin = { key: string; src: string; size: { width: number; height: number }; crop: CropState };

const tileEnter = { opacity: 0, scale: 0.92 };
const tileShown = { opacity: 1, scale: 1 };
const tileExit = { opacity: 0, scale: 0.9, transition: { duration: DUR.fast, ease: EASE_IN_OUT } };
const tileTransition = { layout: springSoft, default: { duration: DUR.base, ease: EASE_OUT } };
const panelEnter = { opacity: 0, y: -6 };
const panelShown = { opacity: 1, y: 0, transition: { duration: DUR.base, ease: EASE_OUT } };
const panelExit = { opacity: 0, y: -4, transition: { duration: DUR.fast, ease: EASE_IN_OUT } };

export function ImageManager({
  exerciseId,
  exerciseName,
  images: initialImages,
  onChange,
}: {
  exerciseId: string;
  exerciseName: string;
  images: ExerciseImageDTO[] /* editorImages */;
  onChange?: (images: ExerciseImageDTO[]) => void;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const uploadSave = useSaveAction({ errorTo: "none" });
  const orderSave = useSaveAction();
  const editSave = useSaveAction({ errorTo: "inline" });
  const inputId = useId();
  const formatsId = useId();
  const captionId = useId();
  const pendingCaptionId = useId();

  // ── Estado (con su espejo en un ref: la cola y el arrastre leen el último valor entre dos renders) ──
  const [images, setImagesState] = useState<ExerciseImageDTO[]>(() => sortByPosition(initialImages));
  const imagesRef = useRef(images);
  const setImages = useCallback((next: ExerciseImageDTO[] | ((prev: ExerciseImageDTO[]) => ExerciseImageDTO[])) => {
    const value = typeof next === "function" ? next(imagesRef.current) : next;
    imagesRef.current = value;
    setImagesState(value);
  }, []);

  const [pending, setPendingState] = useState<PendingItem[]>([]);
  const pendingRef = useRef(pending);
  const setPending = useCallback((fn: (prev: PendingItem[]) => PendingItem[]) => {
    const value = fn(pendingRef.current);
    pendingRef.current = value;
    setPendingState(value);
  }, []);

  const files = useRef(new Map<string, LocalFile>());
  const origins = useRef(new Map<string, Origin>());
  const seq = useRef(0);
  const running = useRef(false);
  const serverOrder = useRef<string[]>(idsOf(images));
  const orderInFlight = useRef(false);
  const dragRects = useRef<DOMRect[]>([]);
  const dragging = useRef(false);
  const gridRef = useRef<HTMLUListElement>(null);

  const [selected, setSelected] = useState<Selected>(null);
  const [captionDraft, setCaptionDraft] = useState("");
  const [notes, setNotes] = useState<string[]>([]);
  const [announce, setAnnounce] = useState("");
  const [batch, setBatch] = useState<{ total: number; current: number } | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropActive, setDropActive] = useState(false);

  // ── Re-render (useSaveAction, regla (b)): la copia sigue a la prop cuando llega el árbol revalidado ──
  const propImages = useRef(initialImages);
  propImages.current = initialImages;
  const propSig = imagesSignature(initialImages);
  useEffect(() => {
    // Mientras sube la cola, viaja un reorden o se arrastra, lo local es más nuevo que la prop (que llega por cada revalidación).
    if (running.current || orderInFlight.current || dragging.current) return;
    const next = sortByPosition(propImages.current);
    setImages(next);
    serverOrder.current = idsOf(next);
  }, [propSig, setImages]);

  // `onChange` del padre (EJ-UE: la galería del detalle, el contador) cuando cambia el conjunto, el orden o un epígrafe.
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const sig = imagesSignature(images);
  const lastSig = useRef(sig);
  useEffect(() => {
    if (sig === lastSig.current) return;
    lastSig.current = sig;
    onChangeRef.current?.(imagesRef.current);
  }, [sig]);

  // Los `blob:` se liberan al desmontar (cerrar el Drawer con fotos en la bandeja).
  useEffect(() => {
    const f = files.current;
    const o = origins.current;
    return () => {
      f.forEach((x) => URL.revokeObjectURL(x.src));
      o.forEach((x) => URL.revokeObjectURL(x.src));
      f.clear();
      o.clear();
    };
  }, []);

  const queueRunning = isQueueRunning(pending);
  const locked = queueRunning || editSave.isBusy("delete");
  const pendingSlots = pending.filter(occupiesSlot).length;
  const room = roomLeft(images.length, pendingSlots);
  const toUpload = uploadableCount(pending);
  const hasErrors = pending.some((p) => p.status === "error");
  // Los motivos de las que no se subieron, sin repetir (la miniatura solo dice «No se subió»: no entra más texto).
  const trayErrors = Array.from(new Set(pending.filter((p) => p.status === "error" && p.error).map((p) => p.error!)));

  // ── Bandeja ──────────────────────────────────────────────────────────────────────────────────────────────────

  const decode = useCallback(
    async (key: string, src: string) => {
      try {
        const img = new Image();
        img.decoding = "async";
        img.src = src;
        await img.decode();
        const size = { width: img.naturalWidth, height: img.naturalHeight };
        if (!(size.width > 0 && size.height > 0)) throw new Error("empty");
        if (!canCrop(size)) setPending((p) => patchItem(p, key, { status: "invalid", size, error: CROP_COPY.tooSmall }));
        else setPending((p) => patchItem(p, key, { status: "ready", size }));
      } catch {
        setPending((p) => patchItem(p, key, { status: "invalid", error: CROP_COPY.unreadable }));
      }
    },
    [setPending]
  );

  const addFiles = useCallback(
    (list: File[]) => {
      if (running.current || list.length === 0) return;
      const free = roomLeft(imagesRef.current.length, pendingRef.current.filter(occupiesSlot).length);
      // Sin lugar: un solo aviso (no uno por archivo).
      const plan =
        free === 0
          ? { accept: [] as number[], notes: [EXERCISE_IMAGE_COPY.full] }
          : planSelection(list.map((f) => ({ name: f.name, type: f.type, size: f.size })), free);
      setNotes(plan.notes);
      const added = plan.accept.map((i) => {
        const file = list[i];
        seq.current += 1;
        const key = `p${seq.current}`;
        const src = URL.createObjectURL(file);
        files.current.set(key, { file, src });
        return newPendingItem(key, file.name || "imagen");
      });
      if (added.length === 0) return;
      setPending((p) => [...p, ...added]);
      // Una sola: el recorte se abre solo. Varias: entran centradas y se ajusta la que se toque.
      if (added.length === 1) setSelected({ kind: "pending", key: added[0].key });
      setAnnounce(COPY.trayTitle(pendingRef.current.filter(occupiesSlot).length));
      added.forEach((it) => void decode(it.key, files.current.get(it.key)!.src));
    },
    [decode, setPending]
  );

  const onPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const list = Array.from(e.target.files ?? []);
    // Vaciar: elegir los MISMOS archivos otra vez (después de quitarlos) tiene que volver a disparar `change`.
    e.target.value = "";
    addFiles(list);
  };

  const removePending = (key: string) => {
    if (running.current) return;
    const f = files.current.get(key);
    if (f) URL.revokeObjectURL(f.src);
    files.current.delete(key);
    const nextKey = nextActiveKey(pendingRef.current, key);
    setPending((p) => p.filter((it) => it.key !== key));
    setSelected((s) => (s?.kind === "pending" && s.key === key ? (nextKey ? { kind: "pending", key: nextKey } : null) : s));
  };

  const discardAll = async () => {
    if (running.current || pendingRef.current.length === 0) return;
    const n = pendingRef.current.filter(occupiesSlot).length;
    if (n > 0) {
      const ok = await confirm({ title: COPY.discardTitle(n), message: COPY.discardMessage, confirmLabel: COPY.discard, tone: "danger" });
      if (!ok) return;
    }
    pendingRef.current.forEach((it) => {
      const f = files.current.get(it.key);
      if (f) URL.revokeObjectURL(f.src);
      files.current.delete(it.key);
    });
    setPending(() => []);
    setNotes([]);
    setSelected((s) => (s?.kind === "pending" ? null : s));
  };

  const setCrop = useCallback((key: string, crop: CropState) => setPending((p) => patchItem(p, key, { crop })), [setPending]);

  // ── Cola en serie ────────────────────────────────────────────────────────────────────────────────────────────

  const startUpload = async () => {
    if (running.current) return;
    const queued = queueUploadable(pendingRef.current);
    const total = queued.filter((it) => it.status === "queued").length;
    if (total === 0) return;
    running.current = true;
    setPending(() => queued);
    setSelected((s) => (s?.kind === "pending" ? null : s));
    setNotes([]);
    let result = { done: 0, failed: 0, haltedBy: null as string | null };
    try {
      result = await runSerialQueue({
        next: () => nextQueued(pendingRef.current),
        upload: async (it, ordinal) => {
          const local = files.current.get(it.key);
          if (!local || !it.size) {
            setPending((p) => patchItem(p, it.key, { status: "invalid", error: CROP_COPY.unreadable }));
            return { kind: "error", error: CROP_COPY.unreadable };
          }
          setBatch({ total, current: ordinal });
          setPending((p) => patchItem(p, it.key, { status: "preparing" }));
          const out = await uploadSave.run(
            async () => {
              // Canvas real (C-EJ2): JPEG 4:5 1080×1350 del recorte elegido (o centrado si no se tocó).
              const prepared = await prepareExerciseImage(local.file, it.crop);
              if (!prepared.ok) return { ok: false as const, error: prepared.error };
              setPending((p) => patchItem(p, it.key, { status: "uploading" }));
              const form = new FormData();
              form.append("exerciseId", exerciseId);
              const caption = it.caption.replace(/\s+/g, " ").trim();
              if (caption) form.append("caption", caption);
              form.append("file", prepared.file);
              // DEC-OGU: la tarjeta de la vista previa del link (1200×630) sale del mismo recorte. Si el navegador no
              // pudo armarla no va, y la OG del link cae al «mockup»: nunca frena la foto.
              if (prepared.og) form.append(EXERCISE_IMAGE_OG.formField, prepared.og);
              return addExerciseImage(form);
            },
            { key: "upload" }
          );
          if (out.kind === "ok") {
            // La miniatura de la bandeja pasa a ser la subida: misma key de React y la foto local debajo de la remota.
            origins.current.set(out.data.id, { key: it.key, src: local.src, size: it.size, crop: it.crop });
            files.current.delete(it.key);
            setImages((prev) => appendImage(prev, out.data));
            serverOrder.current = [...serverOrder.current.filter((id) => id !== out.data.id), out.data.id];
            setPending((p) => p.filter((x) => x.key !== it.key));
            return { kind: "ok" };
          }
          // `skipped`/`cancelled` no deberían pasar (un solo `run` por vez): quedan como un fallo común, para reintentar.
          const error = out.kind === "rejected" || out.kind === "thrown" ? out.error : EXERCISE_IMAGE_COPY.storageFailed;
          setPending((p) => patchItem(p, it.key, { status: "error", error }));
          return { kind: "error", error };
        },
      });
      if (result.haltedBy) {
        const halted = result.haltedBy;
        setPending((p) => haltQueue(p, halted));
      }
    } finally {
      running.current = false;
      setBatch(null);
    }
    setAnnounce(COPY.uploadSummary(result.done, result.failed));
  };

  // ── Orden ────────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * Manda el orden local si difiere del confirmado. Un solo pedido en vuelo: si la persona sigue moviendo mientras
   * viaja, al volver se manda de nuevo el último orden (nunca dos reorder cruzados).
   */
  const commitOrder = useCallback(async (): Promise<void> => {
    if (orderInFlight.current) return;
    const ids = idsOf(imagesRef.current);
    if (ids.length === 0 || sameOrder(ids, serverOrder.current)) return;
    orderInFlight.current = true;
    const out = await orderSave.run(() => reorderExerciseImages({ exerciseId, orderedIds: ids }), { key: "order" });
    orderInFlight.current = false;
    if (out.kind === "ok") {
      serverOrder.current = idsOf(sortByPosition(out.data));
      setImages((prev) => adoptServerImages(prev, out.data));
      return commitOrder();
    }
    if (out.kind === "skipped") return;
    // Error: vuelve al último orden confirmado. `stale` (otro cambió las fotos) → se recarga la lista.
    setImages((prev) => orderByIds(prev, serverOrder.current));
    if (out.kind === "rejected" && out.error === EXERCISE_IMAGE_COPY.stale) router.refresh(); // refresh-ok: `stale` = otro cambió las fotos y el reorden fallido no revalida (handoff EJ-IMG)
  }, [exerciseId, orderSave, router, setImages]);

  const move = (id: string, delta: number) => {
    if (locked) return;
    const next = moveById(imagesRef.current, id, delta);
    if (sameOrder(idsOf(next), idsOf(imagesRef.current))) return;
    setImages(next);
    const i = next.findIndex((x) => x.id === id);
    setAnnounce(COPY.moved(i + 1, next.length));
    void commitOrder();
  };

  const onTileDragStart = (id: string) => {
    const grid = gridRef.current;
    dragRects.current = grid ? Array.from(grid.querySelectorAll<HTMLElement>("[data-slot]")).map((el) => el.getBoundingClientRect()) : [];
    dragging.current = true;
    setDraggingId(id);
  };
  const onTileDrag = (id: string, x: number, y: number) => {
    const slot = nearestSlot(dragRects.current, x, y);
    const from = imagesRef.current.findIndex((i) => i.id === id);
    if (slot < 0 || from < 0 || slot === from) return;
    setImages(withPositions(moveIndex(imagesRef.current, from, slot)));
  };
  const onTileDragEnd = (id: string) => {
    dragging.current = false;
    setDraggingId(null);
    const i = imagesRef.current.findIndex((x) => x.id === id);
    if (i >= 0 && !sameOrder(idsOf(imagesRef.current), serverOrder.current)) setAnnounce(COPY.moved(i + 1, imagesRef.current.length));
    void commitOrder();
  };

  // ── Panel de una subida: epígrafe y borrar ───────────────────────────────────────────────────────────────────

  const selectSaved = (img: ExerciseImageDTO) => {
    editSave.clearError();
    setSelected((s) => (s?.kind === "saved" && s.id === img.id ? null : { kind: "saved", id: img.id }));
    setCaptionDraft(img.caption ?? "");
  };

  const saveCaption = async (img: ExerciseImageDTO) => {
    const caption = captionDraft.replace(/\s+/g, " ").trim();
    if (caption === (img.caption ?? "")) return;
    const out = await editSave.run(() => setExerciseImageCaption({ id: img.id, caption: caption || null }), { key: "caption" });
    if (out.kind !== "ok") return;
    setImages((prev) => replaceImage(prev, { ...out.data, position: prev.find((x) => x.id === img.id)?.position ?? out.data.position }));
    setCaptionDraft(out.data.caption ?? "");
  };

  const remove = async (img: ExerciseImageDTO) => {
    // W2-REV-9: con un reorden en vuelo, borrar hacía volver el reorden como `stale` (el conjunto de ids ya no coincide)
    // y la página se recargaba entera. Solo «Borrar» espera; el resto del panel sigue usable.
    if (locked || orderSave.isBusy("order")) return;
    // Confirmar ANTES de `run` (CF5-E2E2): adentro de la transition el diálogo no llegaría a pintarse.
    const ok = await confirm({ title: COPY.deleteTitle, message: COPY.deleteMessage, confirmLabel: COPY.delete, tone: "danger" });
    if (!ok) return;
    const out = await editSave.run(() => deleteExerciseImage({ id: img.id }), { key: "delete", success: COPY.deleted, errorTo: "toast" });
    if (out.kind !== "ok") return;
    const o = origins.current.get(img.id);
    if (o) URL.revokeObjectURL(o.src);
    origins.current.delete(img.id);
    serverOrder.current = serverOrder.current.filter((id) => id !== img.id);
    setImages((prev) => removeImage(prev, img.id));
    setSelected((s) => (s?.kind === "saved" && s.id === img.id ? null : s));
  };

  // ── Render ───────────────────────────────────────────────────────────────────────────────────────────────────

  const selectedSaved = selected?.kind === "saved" ? images.find((i) => i.id === selected.id) ?? null : null;
  const selectedPending = selected?.kind === "pending" ? pending.find((p) => p.key === selected.key) ?? null : null;
  const selectedIndex = selectedSaved ? images.findIndex((i) => i.id === selectedSaved.id) : -1;
  const empty = images.length === 0 && pending.length === 0;
  const canAdd = room > 0 && !queueRunning;

  const onDrop = (e: React.DragEvent) => {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    setDropActive(false);
    if (canAdd) addFiles(Array.from(e.dataTransfer.files));
  };
  const onDragOver = (e: React.DragEvent) => {
    if (!Array.from(e.dataTransfer?.types ?? []).includes("Files")) return;
    e.preventDefault();
    if (!dropActive) setDropActive(true);
  };

  return (
    <div
      className={styles.root}
      data-image-manager
      data-pending={pendingSlots}
      data-drop={dropActive ? "true" : undefined}
      onDragOver={onDragOver}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDropActive(false);
      }}
      onDrop={onDrop}
    >
      <div className={styles.head}>
        <div className={styles.headText}>
          <span className={styles.count} data-full={room === 0 && pendingSlots === 0 ? "true" : undefined}>
            {COPY.count(images.length)}
          </span>
          <p id={formatsId} className={styles.formats}>
            {COPY.formats}
          </p>
        </div>
        {!empty && (
          <span className={styles.addWrap}>
            <input
              id={inputId}
              type="file"
              multiple
              accept={CROP_ACCEPT}
              className={styles.input}
              aria-describedby={formatsId}
              disabled={!canAdd}
              onChange={onPick}
            />
            <label htmlFor={inputId} className={`k-btn k-btn-ghost k-btn-sm ${styles.addLabel}`}>
              <PlusGlyph />
              {COPY.addMore}
            </label>
          </span>
        )}
      </div>

      {notes.length > 0 && (
        <div className={styles.notes} role="status">
          <ul>
            {notes.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
          <button type="button" className={styles.notesClose} onClick={() => setNotes([])} aria-label="Cerrar el aviso">
            <XGlyph />
          </button>
        </div>
      )}

      {empty && (
        <span className={styles.emptyWrap}>
          <input
            id={inputId}
            type="file"
            multiple
            accept={CROP_ACCEPT}
            className={styles.input}
            aria-describedby={formatsId}
            disabled={!canAdd}
            onChange={onPick}
          />
          <label htmlFor={inputId} className={styles.empty}>
            <span className={styles.emptyFrames} aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
            <span className={styles.emptyCta}>
              <PlusGlyph />
              {COPY.add}
            </span>
            <span className={styles.emptyText}>{COPY.empty}</span>
          </label>
        </span>
      )}

      <AnimatePresence initial={false} mode="wait">
        {selectedPending && (
          <m.section
            key={`crop:${selectedPending.key}`}
            className={styles.panel}
            aria-label={COPY.adjust(selectedPending.name)}
            initial={panelEnter}
            animate={panelShown}
            exit={panelExit}
          >
            <div className={styles.panelHead}>
              <span className={styles.panelTitle}>{selectedPending.name}</span>
              <button type="button" className={styles.iconBtn} onClick={() => setSelected(null)} aria-label="Cerrar el recorte">
                <XGlyph />
              </button>
            </div>
            {isAdjustable(selectedPending) && selectedPending.size ? (
              <>
                <ImageCropper
                  src={files.current.get(selectedPending.key)?.src ?? ""}
                  size={selectedPending.size}
                  state={selectedPending.crop}
                  onChange={(c) => setCrop(selectedPending.key, c)}
                  name={selectedPending.name}
                />
                <CaptionField
                  id={pendingCaptionId}
                  value={selectedPending.caption}
                  onChange={(v) => setPending((p) => patchItem(p, selectedPending.key, { caption: v }))}
                />
              </>
            ) : selectedPending.status === "reading" ? (
              <div className={styles.cropSkeleton} aria-busy="true">
                {COPY.status.reading}
              </div>
            ) : (
              <p className={styles.panelError} role="alert">
                {selectedPending.error ?? CROP_COPY.unreadable}
              </p>
            )}
          </m.section>
        )}
        {selectedSaved && (
          <m.section
            key={`saved:${selectedSaved.id}`}
            className={styles.panel}
            aria-label={COPY.photoN(selectedIndex + 1, images.length)}
            initial={panelEnter}
            animate={panelShown}
            exit={panelExit}
          >
            <div className={styles.panelHead}>
              <span className={styles.panelTitle}>{COPY.photoN(selectedIndex + 1, images.length)}</span>
              <button type="button" className={styles.iconBtn} onClick={() => setSelected(null)} aria-label="Cerrar">
                <XGlyph />
              </button>
            </div>
            <CaptionField
              id={captionId}
              value={captionDraft}
              disabled={editSave.isBusy("caption")}
              onChange={(v) => {
                setCaptionDraft(v);
                editSave.markEdited("caption");
              }}
              onEnter={() => void saveCaption(selectedSaved)}
            />
            {editSave.error && (
              <p className={styles.panelError} role="alert">
                {editSave.error}
              </p>
            )}
            <div className={styles.panelActions}>
              <SaveButton
                size="sm"
                dirty={captionDraft.replace(/\s+/g, " ").trim() !== (selectedSaved.caption ?? "")}
                busy={editSave.isBusy("caption")}
                justSaved={editSave.justSaved("caption")}
                label={COPY.captionSave}
                onSave={() => void saveCaption(selectedSaved)}
              />
              <span className={styles.spacer} />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => move(selectedSaved.id, -1)}
                disabled={locked || selectedIndex <= 0}
                aria-label={COPY.moveBeforeLabel(selectedIndex + 1)}
              >
                <ChevGlyph dir="left" />
                {COPY.moveBefore}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => move(selectedSaved.id, 1)}
                disabled={locked || selectedIndex >= images.length - 1}
                aria-label={COPY.moveAfterLabel(selectedIndex + 1)}
              >
                {COPY.moveAfter}
                <ChevGlyph dir="right" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className={styles.danger}
                onClick={() => void remove(selectedSaved)}
                disabled={locked || orderSave.isBusy("order")}
                busy={editSave.isBusy("delete")}
                busyText={COPY.deleting}
              >
                {COPY.delete}
              </Button>
            </div>
            {queueRunning && <p className={styles.panelHint}>{COPY.busyUploading}</p>}
          </m.section>
        )}
      </AnimatePresence>

      {pending.length > 0 && (
        <div className={styles.tray} data-running={queueRunning ? "true" : undefined}>
          <div className={styles.trayText}>
            <strong>{batch ? COPY.uploadingOf(batch.current, batch.total) : COPY.trayTitle(pendingSlots)}</strong>
            {!batch && <span>{COPY.trayHint}</span>}
            {trayErrors.map((err) => (
              <span key={err} className={styles.trayError} role="alert">
                {err}
              </span>
            ))}
          </div>
          <div className={styles.trayActions}>
            <Button type="button" variant="ghost" size="sm" onClick={() => void discardAll()} disabled={queueRunning}>
              {COPY.discard}
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => void startUpload()}
              disabled={!queueRunning && toUpload === 0}
              busy={queueRunning}
              busyText={batch ? COPY.uploadingOf(batch.current, batch.total) : COPY.status.uploading}
            >
              {hasErrors && toUpload === pending.filter((p) => p.status === "error").length ? COPY.retryAll(toUpload) : COPY.upload(toUpload)}
            </Button>
          </div>
        </div>
      )}

      {!empty && (
        <LayoutGroup id={`eximg-${exerciseId}`}>
          <ul ref={gridRef} className={styles.grid} aria-label={`Fotos de ${exerciseName}`} data-dragging={draggingId ? "true" : undefined}>
            <AnimatePresence initial={false}>
              {images.map((img, index) => {
                const origin = origins.current.get(img.id);
                return (
                  <SavedTile
                    key={origin?.key ?? img.id}
                    img={img}
                    index={index}
                    total={images.length}
                    exerciseName={exerciseName}
                    origin={origin ?? null}
                    selected={selectedSaved?.id === img.id}
                    dragging={draggingId === img.id}
                    locked={locked}
                    onSelect={() => selectSaved(img)}
                    onDelete={() => void remove(img)}
                    onKeyMove={(delta) => move(img.id, delta)}
                    onDragStart={() => onTileDragStart(img.id)}
                    onDrag={(x, y) => onTileDrag(img.id, x, y)}
                    onDragEnd={() => onTileDragEnd(img.id)}
                  />
                );
              })}
              {pending.map((it) => (
                <PendingTile
                  key={it.key}
                  item={it}
                  src={files.current.get(it.key)?.src ?? null}
                  selected={selectedPending?.key === it.key}
                  locked={queueRunning}
                  onSelect={() => setSelected((s) => (s?.kind === "pending" && s.key === it.key ? null : { kind: "pending", key: it.key }))}
                  onRemove={() => removePending(it.key)}
                />
              ))}
            </AnimatePresence>
          </ul>
        </LayoutGroup>
      )}

      <p className="k-sr-only" aria-live="polite">
        {announce}
      </p>
    </div>
  );
}

// ─── Piezas ────────────────────────────────────────────────────────────────────────────────────────────────────────

function CaptionField({
  id,
  value,
  onChange,
  onEnter,
  disabled,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  onEnter?: () => void;
  disabled?: boolean;
}) {
  const hintId = `${id}-hint`;
  return (
    <div className={`k-field ${styles.caption}`}>
      <label htmlFor={id} className="k-label">
        {COPY.captionLabel}
      </label>
      <input
        id={id}
        className="k-input"
        type="text"
        value={value}
        maxLength={CAPTION_MAX}
        placeholder={COPY.captionPlaceholder}
        aria-describedby={hintId}
        disabled={disabled}
        enterKeyHint="done"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          // Enter no manda el formulario del Drawer (el epígrafe se guarda solo, o viaja con la foto).
          if (e.key === "Enter") {
            e.preventDefault();
            onEnter?.();
          }
        }}
      />
      <span id={hintId} className={styles.captionHint}>
        <span>{COPY.captionHint}</span>
        <span className={styles.captionCount} aria-hidden="true">
          {value.length}/{CAPTION_MAX}
        </span>
      </span>
    </div>
  );
}

function SavedTile({
  img,
  index,
  total,
  exerciseName,
  origin,
  selected,
  dragging,
  locked,
  onSelect,
  onDelete,
  onKeyMove,
  onDragStart,
  onDrag,
  onDragEnd,
}: {
  img: ExerciseImageDTO;
  index: number;
  total: number;
  exerciseName: string;
  origin: Origin | null;
  selected: boolean;
  dragging: boolean;
  locked: boolean;
  onSelect: () => void;
  onDelete: () => void;
  onKeyMove: (delta: number) => void;
  onDragStart: () => void;
  onDrag: (x: number, y: number) => void;
  onDragEnd: () => void;
}) {
  const controls = useDragControls();
  const missing = img.url === "";
  const n = index + 1;
  // W2-REV: mover con el teclado reordena los `<li>` y React mueve en el DOM el nodo que se corre (al ir «Después» es
  // ESTE): el navegador le saca el foco y la persona pierde el asa a mitad del reorden. Se lo devuelve cuando cambia
  // `index` y el movimiento salió del teclado.
  const handleRef = useRef<HTMLButtonElement>(null);
  const keyMoved = useRef(false);
  useEffect(() => {
    if (!keyMoved.current) return;
    keyMoved.current = false;
    if (document.activeElement !== handleRef.current) handleRef.current?.focus({ preventScroll: true });
  }, [index]);
  const point = (event: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) => {
    if ("clientX" in event) return { x: event.clientX, y: event.clientY };
    const t = "touches" in event ? event.touches[0] ?? event.changedTouches[0] : undefined;
    if (t) return { x: t.clientX, y: t.clientY };
    return { x: info.point.x - window.scrollX, y: info.point.y - window.scrollY };
  };

  return (
    <m.li
      layout
      data-slot={index}
      className={styles.tile}
      data-selected={selected ? "true" : undefined}
      data-dragging={dragging ? "true" : undefined}
      data-missing={missing ? "true" : undefined}
      initial={tileEnter}
      animate={tileShown}
      exit={tileExit}
      transition={tileTransition}
      drag={!locked}
      dragListener={false}
      dragControls={controls}
      dragSnapToOrigin
      dragMomentum={false}
      dragElastic={0}
      whileDrag={{ scale: 1.06 }}
      onDragStart={onDragStart}
      onDrag={(e, info) => {
        const p = point(e, info);
        onDrag(p.x, p.y);
      }}
      onDragEnd={onDragEnd}
      onPointerDown={(e) => {
        // Con el mouse se arrastra la foto entera (framer arranca recién pasado su umbral: un clic sigue siendo clic).
        // Con el dedo, solo el asa: arrastrar la foto tiene que seguir scrolleando el Drawer.
        if (!locked && e.pointerType === "mouse" && e.button === 0) controls.start(e);
      }}
    >
      <button
        type="button"
        className={styles.tileBody}
        onClick={onSelect}
        aria-pressed={selected}
        aria-label={`${COPY.select(n)}${img.caption ? `. ${img.caption}` : ""}`}
      >
        {origin && <span className={styles.thumbBox} aria-hidden="true"><LocalThumb origin={origin} /></span>}
        {missing ? (
          <span className={styles.missing}>
            <AlertGlyph />
            <span>{COPY.missing}</span>
          </span>
        ) : (
          // eslint-disable-next-line @next/next/no-img-element -- URL firmada de Storage (TTL 1 h): next/image la re-firmaría por su cuenta
          <img className={styles.thumb} src={img.url} alt={img.caption ?? `${exerciseName}, paso ${n}`} width={img.width} height={img.height} loading="lazy" decoding="async" draggable={false} />
        )}
        <span className={styles.badge} aria-hidden="true">
          {n}
        </span>
        {img.caption && !missing && (
          <span className={styles.tileCaption} aria-hidden="true">
            {img.caption}
          </span>
        )}
      </button>
      {missing ? (
        <button type="button" className={styles.missingDelete} onClick={onDelete} disabled={locked} aria-label={COPY.deleteLabel(n)}>
          {COPY.delete}
        </button>
      ) : null}
      {total > 1 && (
        <button
          ref={handleRef}
          type="button"
          className={styles.handle}
          aria-label={COPY.dragHandle(n)}
          aria-disabled={locked || undefined}
          title={locked ? COPY.busyUploading : undefined}
          onPointerDown={(e) => {
            if (locked) return;
            e.stopPropagation();
            controls.start(e);
          }}
          onKeyDown={(e) => {
            if (locked) return;
            const delta = reorderKeyDelta(e.key, index, total);
            if (delta === null) return;
            e.preventDefault();
            keyMoved.current = true;
            onKeyMove(delta);
          }}
        >
          <GripGlyph />
        </button>
      )}
    </m.li>
  );
}

function PendingTile({
  item,
  src,
  selected,
  locked,
  onSelect,
  onRemove,
}: {
  item: PendingItem;
  src: string | null;
  selected: boolean;
  locked: boolean;
  onSelect: () => void;
  onRemove: () => void;
}) {
  const adjustable = isAdjustable(item) && !locked;
  const showThumb = src && item.size && item.status !== "invalid";
  return (
    <m.li
      layout
      className={`${styles.tile} ${styles.pendingTile}`}
      data-status={item.status}
      data-selected={selected ? "true" : undefined}
      initial={tileEnter}
      animate={tileShown}
      exit={tileExit}
      transition={tileTransition}
    >
      <button
        type="button"
        className={styles.tileBody}
        onClick={onSelect}
        disabled={!adjustable && item.status !== "invalid"}
        aria-pressed={selected}
        aria-label={`${COPY.adjust(item.name)}. ${COPY.status[item.status]}${item.error ? `: ${item.error}` : ""}`}
      >
        {showThumb ? (
          <span className={styles.thumbBox} aria-hidden="true">
            <LocalThumb origin={{ key: item.key, src: src!, size: item.size!, crop: item.crop }} />
          </span>
        ) : item.status === "invalid" ? (
          <span className={styles.missing}>
            <AlertGlyph />
            <strong className={styles.missingName}>{item.name}</strong>
            <span>{item.error ?? COPY.status.invalid}</span>
          </span>
        ) : (
          <span className={styles.reading} aria-hidden="true" />
        )}
        <span className={styles.statusPill} aria-hidden="true">
          {item.status === "error" || item.status === "invalid" ? <AlertGlyph /> : null}
          {COPY.status[item.status]}
        </span>
        <span className={styles.progress} data-phase={item.status} aria-hidden="true">
          <span />
        </span>
      </button>
      {!locked && (
        <button type="button" className={styles.remove} onClick={onRemove} aria-label={COPY.removeFromTray(item.name)}>
          <XGlyph />
        </button>
      )}
    </m.li>
  );
}

/** Miniatura del recorte local (porcentajes de la caja: sin medir, sale igual a cualquier tamaño). */
function LocalThumb({ origin }: { origin: Origin }) {
  // eslint-disable-next-line @next/next/no-img-element -- `blob:` local
  return <img className={styles.localThumb} src={origin.src} alt="" draggable={false} style={thumbStyle(origin.size, origin.crop)} />;
}

// ─── Íconos (trazo del set de components/ui/icons, sin sumar exports allá) ─────────────────────────────────────────

function Glyph({ children, size = 16 }: { children: React.ReactNode; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}
const PlusGlyph = () => (
  <Glyph>
    <path d="M12 5v14M5 12h14" />
  </Glyph>
);
const XGlyph = () => (
  <Glyph size={14}>
    <path d="M6 6l12 12M18 6L6 18" />
  </Glyph>
);
const AlertGlyph = () => (
  <Glyph size={14}>
    <path d="M12 9v4M12 17h.01" />
    <path d="M10.3 3.9L1.8 18a2 2 0 001.7 3h17a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z" />
  </Glyph>
);
const GripGlyph = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <circle cx="9" cy="6" r="1.6" />
    <circle cx="15" cy="6" r="1.6" />
    <circle cx="9" cy="12" r="1.6" />
    <circle cx="15" cy="12" r="1.6" />
    <circle cx="9" cy="18" r="1.6" />
    <circle cx="15" cy="18" r="1.6" />
  </svg>
);
const ChevGlyph = ({ dir }: { dir: "left" | "right" }) => (
  <Glyph size={14}>
    <path d={dir === "left" ? "M15 6l-6 6 6 6" : "M9 6l6 6-6 6"} />
  </Glyph>
);
