/**
 * [EJ-UI1..5] Lógica pura del gestor de fotos 4:5 (`components/biblioteca/image-queue.ts`, F1 W2 EJ-UI; C-EJ2,
 * D-EJ-11). Sin DOM: la capa unit corre en node. Se testea el símbolo real que usa `ImageManager`.
 *
 * - [EJ-UI1] selección múltiple con tope de 10 (subidas + bandeja), sin HEIC ni > 20 MB, con aviso por archivo;
 * - [EJ-UI2] cola EN SERIE: una subida a la vez y en el orden de la bandeja; un error común sigue con la próxima,
 *   uno que se repetiría (lleno, rate limit, sin permiso) corta y deja las que esperaban para reintentar;
 * - [EJ-UI3] reorden con el conjunto completo: mover por botones/teclado, slot más cercano al arrastrar, respuesta del
 *   server que no pisa un orden local más nuevo, vuelta atrás al último confirmado;
 * - [EJ-UI4] teclado del recorte y del asa;
 * - [EJ-UI5] la miniatura de la bandeja muestra exactamente el mismo recorte que el marco y el canvas.
 */
import { describe, expect, it } from "vitest";
import {
  adoptServerImages,
  appendImage,
  cropKeyAction,
  haltQueue,
  IMAGE_MANAGER_COPY,
  idsOf,
  imagesSignature,
  isAdjustable,
  isHaltingUploadError,
  isQueueRunning,
  moveById,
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
  roomLeft,
  runSerialQueue,
  thumbStyle,
  uploadableCount,
  type PendingItem,
  type UploadStep,
} from "@/components/biblioteca/image-queue";
import { EXERCISE_IMAGE_COPY, type ExerciseImageDTO } from "@/lib/exercise-images-types";
import { CROP_COPY, cropRect, previewTransform, type CropState } from "@/lib/exercise-image-crop";

const MB = 1024 * 1024;
const file = (name: string, type = "image/jpeg", size = 2 * MB) => ({ name, type, size });
const img = (id: string, position: number, over: Partial<ExerciseImageDTO> = {}): ExerciseImageDTO => ({
  id,
  url: `https://x.supabase.co/sign/${id}.jpg?token=t`,
  width: 1080,
  height: 1350,
  caption: null,
  position,
  ...over,
});
const ready = (key: string, over: Partial<PendingItem> = {}): PendingItem => ({
  ...newPendingItem(key, `${key}.jpg`),
  status: "ready",
  size: { width: 3000, height: 4000 },
  ...over,
});

describe("[EJ-UI1] selección múltiple con tope de 10", () => {
  it("entran las que faltan para 10, en el orden elegido, y avisa cuántas más entraban", () => {
    expect(roomLeft(7, 1)).toBe(2);
    const plan = planSelection([file("a.jpg"), file("b.png", "image/png"), file("c.webp", "image/webp"), file("d.jpg")], 2);
    expect(plan.accept).toEqual([0, 1]);
    expect(plan.notes).toEqual([IMAGE_MANAGER_COPY.roomLeft(2)]);
  });

  it("descarta HEIC, > 20 MB y vacíos con el copy del recorte, sin gastar lugar", () => {
    const plan = planSelection(
      [file("foto.heic", "image/heic"), file("grande.jpg", "image/jpeg", 21 * MB), file("vacia.png", "image/png", 0), file("ok.jpg")],
      1
    );
    expect(plan.accept).toEqual([3]);
    expect(plan.notes).toEqual([
      IMAGE_MANAGER_COPY.skipped("foto.heic", CROP_COPY.badType),
      IMAGE_MANAGER_COPY.skipped("grande.jpg", CROP_COPY.inputTooBig),
      IMAGE_MANAGER_COPY.skipped("vacia.png", CROP_COPY.empty),
    ]);
  });

  it("Android con `type` vacío: decide la extensión", () => {
    expect(planSelection([file("paso.webp", "")], 3).accept).toEqual([0]);
  });

  it("sin lugar: ninguna entra y el aviso es el de «lleno» del server", () => {
    expect(roomLeft(9, 3)).toBe(0);
    const plan = planSelection([file("a.jpg"), file("b.jpg")], 0);
    expect(plan.accept).toEqual([]);
    expect(plan.notes).toEqual([EXERCISE_IMAGE_COPY.full]);
  });

  it("las que no se pudieron abrir no ocupan lugar", () => {
    const items = [ready("a"), { ...ready("b"), status: "invalid" as const, size: null, error: CROP_COPY.tooSmall }];
    expect(items.filter(occupiesSlot)).toHaveLength(1);
  });
});

describe("[EJ-UI2] cola en serie", () => {
  it("encola listas y fallidas (no las que se están abriendo ni las inservibles)", () => {
    const items: PendingItem[] = [
      ready("a"),
      newPendingItem("b", "b.jpg"),
      { ...ready("c"), status: "error", error: EXERCISE_IMAGE_COPY.storageFailed },
      { ...ready("d"), status: "invalid", size: null, error: CROP_COPY.unreadable },
    ];
    expect(uploadableCount(items)).toBe(2);
    const q = queueUploadable(items);
    expect(q.map((i) => i.status)).toEqual(["queued", "reading", "queued", "invalid"]);
    expect(q[2].error).toBeNull();
    expect(isQueueRunning(q)).toBe(true);
    expect(nextQueued(q)?.key).toBe("a");
  });

  it("sube de a una (nunca dos a la vez) y en el orden de la bandeja", async () => {
    let items = queueUploadable([ready("a"), ready("b"), ready("c")]);
    let inFlight = 0;
    let maxInFlight = 0;
    const order: string[] = [];
    const out = await runSerialQueue({
      next: () => nextQueued(items),
      upload: async (it) => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        order.push(it.key);
        await new Promise((r) => setTimeout(r, 2));
        inFlight--;
        items = items.filter((x) => x.key !== it.key); // subida: sale de la bandeja
        return { kind: "ok" };
      },
    });
    expect(maxInFlight).toBe(1);
    expect(order).toEqual(["a", "b", "c"]);
    expect(out).toEqual({ done: 3, failed: 0, haltedBy: null });
  });

  it("un error común marca esa foto y sigue con la próxima", async () => {
    let items = queueUploadable([ready("a"), ready("b"), ready("c")]);
    const out = await runSerialQueue({
      next: () => nextQueued(items),
      upload: async (it): Promise<UploadStep> => {
        if (it.key === "b") {
          items = patchItem(items, "b", { status: "error", error: EXERCISE_IMAGE_COPY.storageFailed });
          return { kind: "error", error: EXERCISE_IMAGE_COPY.storageFailed };
        }
        items = items.filter((x) => x.key !== it.key);
        return { kind: "ok" };
      },
    });
    expect(out).toEqual({ done: 2, failed: 1, haltedBy: null });
    expect(items.map((i) => [i.key, i.status])).toEqual([["b", "error"]]);
  });

  it.each([EXERCISE_IMAGE_COPY.full, EXERCISE_IMAGE_COPY.rateLimited, EXERCISE_IMAGE_COPY.notOwn])(
    "«%s» corta la cola y las que esperaban quedan para reintentar con el mismo motivo",
    async (error) => {
      let items = queueUploadable([ready("a"), ready("b"), ready("c")]);
      let calls = 0;
      const out = await runSerialQueue({
        next: () => nextQueued(items),
        upload: async (it) => {
          calls++;
          items = patchItem(items, it.key, { status: "error", error });
          return { kind: "error", error };
        },
      });
      expect(isHaltingUploadError(error)).toBe(true);
      expect(calls).toBe(1);
      expect(out.haltedBy).toBe(error);
      items = haltQueue(items, error);
      expect(items.map((i) => i.status)).toEqual(["error", "error", "error"]);
      expect(items.every((i) => i.error === error)).toBe(true);
      expect(uploadableCount(items)).toBe(3); // «Reintentar 3 fotos»
    }
  );

  it("no queda en bucle si el que llama no saca la foto de «en cola»", async () => {
    const items = queueUploadable([ready("a")]);
    let calls = 0;
    const out = await runSerialQueue({ next: () => nextQueued(items), upload: async () => (calls++, { kind: "ok" }) });
    expect(calls).toBe(1);
    expect(out.done).toBe(1);
  });

  it("al quitar la activa, el recorte pasa a la próxima ajustable", () => {
    const items = [ready("a"), newPendingItem("b", "b.jpg"), ready("c")];
    expect(isAdjustable(items[1])).toBe(false);
    expect(nextActiveKey(items, "a")).toBe("c");
    expect(nextActiveKey([ready("a")], "a")).toBeNull();
  });

  it("resumen para el lector de pantalla", () => {
    expect(IMAGE_MANAGER_COPY.uploadSummary(3, 0)).toBe("Se subieron 3 fotos.");
    expect(IMAGE_MANAGER_COPY.uploadSummary(1, 1)).toBe("Se subió 1 foto. 1 no se subió: reintentala desde la bandeja.");
    expect(IMAGE_MANAGER_COPY.uploadSummary(0, 2)).toBe("2 no se subieron: reintentalas desde la bandeja.");
  });
});

describe("[EJ-UI3] reorden con el conjunto completo", () => {
  const list = [img("a", 0), img("b", 1), img("c", 2), img("d", 3)];

  it("antes/después con tope en los extremos y posiciones 0..n-1", () => {
    const next = moveById(list, "c", -1);
    expect(idsOf(next)).toEqual(["a", "c", "b", "d"]);
    expect(next.map((i) => i.position)).toEqual([0, 1, 2, 3]);
    expect(idsOf(moveById(list, "a", -1))).toEqual(["a", "b", "c", "d"]);
    expect(idsOf(moveById(list, "c", 99))).toEqual(["a", "b", "d", "c"]);
  });

  it("arrastre: el slot más cercano al puntero (la grilla no cambia de forma)", () => {
    // 2 columnas × 2 filas de 100×125.
    const rects = [
      { left: 0, top: 0, width: 100, height: 125 },
      { left: 110, top: 0, width: 100, height: 125 },
      { left: 0, top: 135, width: 100, height: 125 },
      { left: 110, top: 135, width: 100, height: 125 },
    ];
    expect(nearestSlot(rects, 160, 200)).toBe(3);
    expect(nearestSlot(rects, -40, 10)).toBe(0);
    expect(nearestSlot([], 1, 1)).toBe(-1);
  });

  it("la respuesta del server no pisa un orden local más nuevo (toma URLs y epígrafes frescos)", () => {
    const local = [img("b", 0), img("a", 1), img("c", 2)];
    const server = [img("a", 0, { url: "fresh-a", caption: "Paso 1" }), img("b", 1, { url: "fresh-b" }), img("c", 2)];
    const merged = adoptServerImages(local, server);
    expect(idsOf(merged)).toEqual(["b", "a", "c"]);
    expect(merged.find((i) => i.id === "a")?.url).toBe("fresh-a");
    expect(merged.find((i) => i.id === "a")?.caption).toBe("Paso 1");
    // Mismo orden: se adopta tal cual.
    expect(adoptServerImages(server, server)).toEqual(server);
  });

  it("vuelta atrás al último orden confirmado", () => {
    const moved = moveById(list, "d", -3);
    expect(idsOf(orderByIds(moved, ["a", "b", "c", "d"]))).toEqual(["a", "b", "c", "d"]);
  });

  it("subir agrega al final y borrar compacta (como el server)", () => {
    expect(idsOf(appendImage(list, img("e", 4)))).toEqual(["a", "b", "c", "d", "e"]);
    const after = removeImage(list, "b");
    expect(after.map((i) => [i.id, i.position])).toEqual([["a", 0], ["c", 1], ["d", 2]]);
  });

  it("la firma ignora la URL (cada lectura firma de nuevo) y ve epígrafe, orden y las no firmables", () => {
    expect(imagesSignature([img("a", 0, { url: "u1" })])).toBe(imagesSignature([img("a", 0, { url: "u2" })]));
    expect(imagesSignature([img("a", 0)])).not.toBe(imagesSignature([img("a", 0, { url: "" })]));
    expect(imagesSignature([img("a", 0)])).not.toBe(imagesSignature([img("a", 0, { caption: "Paso 1" })]));
  });
});

describe("[EJ-UI4] teclado", () => {
  it("recorte: flechas mueven (Shift más), + y − acercan/alejan, 0 centra; el resto no se toma", () => {
    expect(cropKeyAction("ArrowLeft", false)).toEqual({ type: "pan", dx: -8, dy: 0 });
    expect(cropKeyAction("ArrowDown", true)).toEqual({ type: "pan", dx: 0, dy: 32 });
    expect(cropKeyAction("+", false)).toEqual({ type: "zoom", delta: 0.1 });
    expect(cropKeyAction("=", false)).toEqual({ type: "zoom", delta: 0.1 });
    expect(cropKeyAction("-", false)).toEqual({ type: "zoom", delta: -0.1 });
    expect(cropKeyAction("0", false)).toEqual({ type: "reset" });
    expect(cropKeyAction("Tab", false)).toBeNull();
    expect(cropKeyAction("Enter", false)).toBeNull();
  });

  it("asa: ←/↑ antes, →/↓ después, Inicio/Fin a los extremos; en el borde no hace nada", () => {
    expect(reorderKeyDelta("ArrowLeft", 2, 5)).toBe(-1);
    expect(reorderKeyDelta("ArrowDown", 2, 5)).toBe(1);
    expect(reorderKeyDelta("Home", 3, 5)).toBe(-3);
    expect(reorderKeyDelta("End", 1, 5)).toBe(3);
    expect(reorderKeyDelta("ArrowUp", 0, 5)).toBeNull();
    expect(reorderKeyDelta("ArrowRight", 4, 5)).toBeNull();
    expect(reorderKeyDelta("a", 1, 5)).toBeNull();
  });
});

describe("[EJ-UI5] la miniatura muestra el mismo recorte que el marco y el canvas", () => {
  const size = { width: 3024, height: 4032 };
  const states: CropState[] = [
    { zoom: 1, cx: 0.5, cy: 0.5 },
    { zoom: 2.2, cx: 0.3, cy: 0.7 },
    { zoom: 1.4, cx: 0.9, cy: 0.1 }, // se acota adentro de la imagen
  ];
  it.each(states)("estado %o", (state) => {
    const t = thumbStyle(size, state);
    const W = 300; // marco del recorte
    const p = previewTransform(size, state, W);
    const pct = (s: string) => Number(s.replace("%", "")) / 100;
    // Misma posición y escala que el <img> del marco, expresadas en fracción de la caja.
    expect(pct(t.left) * W).toBeCloseTo(p.x, 1);
    expect(pct(t.top) * W * 1.25).toBeCloseTo(p.y, 1);
    expect(pct(t.width) * W).toBeCloseTo(size.width * p.scale, 1);
    // Y el rectángulo es el de `cropRect` (el que dibuja el canvas de `prepareExerciseImage`).
    const r = cropRect(size, state);
    expect(pct(t.width)).toBeCloseTo(size.width / r.width, 4);
    expect(pct(t.height)).toBeCloseTo(size.height / r.height, 4);
  });
});
