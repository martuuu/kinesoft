/**
 * DEC-OGU (decisión 6 de Martin, 13-nov: «vista previa con foto siempre»; enmienda de C-EJ8): lado SUBIDA de la
 * miniatura de la vista previa (OG) de las fotos de ejercicios propios.
 *
 *   [DEC-OGU1] contrato puro de la clave (`ogKeyFor`) y del tamaño (`EXERCISE_IMAGE_OG`) que importa DEC-PUB.
 *   [DEC-OGU2] el recorte genera además la tarjeta JPEG 1200×630: fondo desenfocado de la misma foto, velo, y la foto
 *              4:5 nítida al centro (504×630, 1:1 con el alto de la OG).
 *   [DEC-OGU3] la tarjeta baja de calidad hasta entrar en el tope; si no entra o el navegador no puede, sale `og: null`
 *              y la foto se sube igual (la OG cae al «mockup»).
 */
import { describe, expect, it } from "vitest";
import { prepareExerciseImage, OG_THUMB_QUALITIES, type ExerciseCropDeps } from "@/lib/exercise-image-crop";
import type { CanvasLike } from "@/lib/photo-resize";
import {
  EXERCISE_IMAGE_OG,
  exerciseImageStorageKey,
  exerciseImageStoragePrefix,
  ogKeyFor,
} from "@/lib/exercise-images-types";

type FakeCanvas = CanvasLike & { id: number; ops: string[] };

/** Un canvas nuevo por `createCanvas` (el recorte usa tres: foto, desenfoque y tarjeta). `sizes[i]` = blobs del i-ésimo. */
function fakeDeps(opts: { width: number; height: number; sizes?: number[][]; noCtxFor?: number[] }) {
  const canvases: FakeCanvas[] = [];
  const deps: ExerciseCropDeps = {
    decode: async () => ({ image: { tag: "img" } as unknown as CanvasImageSource, width: opts.width, height: opts.height, release: () => {} }),
    createCanvas: () => {
      const id = canvases.length;
      let attempt = 0;
      const ops: string[] = [];
      const src = (i: unknown) => {
        const c = canvases.find((x) => x === i);
        return c ? `c${c.id}` : "img";
      };
      const c: FakeCanvas = {
        id,
        ops,
        width: 0,
        height: 0,
        getContext: () =>
          opts.noCtxFor?.includes(id)
            ? null
            : {
                imageSmoothingEnabled: false,
                imageSmoothingQuality: "low",
                globalCompositeOperation: "source-over",
                fillStyle: "",
                drawImage: (i: unknown, ...a: number[]) => void ops.push(`draw ${src(i)} ${a.map((n) => +n.toFixed(2)).join(",")}`),
                getImageData: () => ({ data: [] }),
                fillRect(...a: number[]) {
                  ops.push(`fill ${String(this.fillStyle)} ${a.join(",")}`);
                },
              },
        toBlob: (cb, type, quality) => {
          ops.push(`blob ${type} ${quality}`);
          const size = opts.sizes?.[id]?.[attempt++] ?? 100_000;
          cb(new Blob([new Uint8Array(size)], { type: type ?? "image/png" }));
        },
      };
      canvases.push(c);
      return c;
    },
  };
  return { deps, canvases };
}

const pngFile = () => new File([new Uint8Array(1000)], "paso.png", { type: "image/png" });

describe("[DEC-OGU1] contrato de la miniatura OG (clave y tamaño)", () => {
  it("[DEC-OGU1] la clave de la miniatura sale de la de la foto: mismo prefijo, `.og.jpg`, nunca choca con una foto", () => {
    const key = exerciseImageStorageKey("tenantA", "exB", "abc123");
    const og = ogKeyFor(key);
    expect(og).toBe("tenants/tenantA/exercises/exB/abc123.og.jpg");
    expect(og.startsWith(exerciseImageStoragePrefix("tenantA", "exB"))).toBe(true);
    expect(og).not.toContain("..");
    // Una clave de foto es `<id>.jpg` con id [A-Za-z0-9_-]: el punto extra del stem hace imposible el choque.
    expect(/\/[A-Za-z0-9_-]{1,64}\.jpg$/.test(og)).toBe(false);
    // Total y pura: sin `.jpg` también da una clave del mismo prefijo (la lectura de DEC-PUB nunca tira).
    expect(ogKeyFor("tenants/t/exercises/e/x")).toBe("tenants/t/exercises/e/x.og.jpg");
  });

  it("[DEC-OGU1] 1200×630 JPEG, foto 4:5 centrada a alto completo, tope ≤ 200 KiB (meta de Martin ≤ 200 kB)", () => {
    const { width, height, photo, maxBytes, mime, formField } = EXERCISE_IMAGE_OG;
    expect([width, height, mime, formField]).toEqual([1200, 630, "image/jpeg", "og"]);
    expect(photo.height).toBe(height);
    expect(photo.y).toBe(0);
    expect(photo.width * 5).toBe(photo.height * 4);
    expect(photo.x * 2 + photo.width).toBe(width);
    expect(maxBytes).toBeLessThanOrEqual(200 * 1024);
  });
});

describe("[DEC-OGU2] la tarjeta OG sale del mismo recorte", () => {
  it("[DEC-OGU2] fondo desenfocado de la foto, velo y la foto nítida al centro; JPEG og.jpg", async () => {
    const f = fakeDeps({ width: 4000, height: 3000 });
    const r = await prepareExerciseImage(pngFile(), undefined, f.deps);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // La foto principal no cambió (EJ-K2): 1080×1350 en el primer canvas.
    expect([r.width, r.height]).toEqual([1080, 1350]);
    expect(r.file.name).toBe("imagen.jpg");
    const [photo, blur, card] = f.canvases;
    expect([photo.width, photo.height]).toEqual([1080, 1350]);
    // Desenfoque barato y en todos los navegadores (Safari no tiene `ctx.filter`): achicar a 24×30 y volver a agrandar.
    expect([blur.width, blur.height]).toEqual([24, 30]);
    expect(blur.ops).toEqual(["draw c0 0,0,1080,1350,0,0,24,30"]);
    expect([card.width, card.height]).toEqual([1200, 630]);
    expect(card.ops[0]).toMatch(/^fill #[0-9a-f]{6} 0,0,1200,630$/);
    // «cover»: el 24×30 cubre 1200×630 → franja central de 24×12,6.
    expect(card.ops[1]).toBe("draw c1 0,8.7,24,12.6,0,0,1200,630");
    expect(card.ops[2]).toMatch(/^fill rgba\(.+\) 0,0,1200,630$/);
    expect(card.ops[3]).toBe("draw c0 0,0,1080,1350,348,0,504,630");
    expect(card.ops[4]).toBe(`blob image/jpeg ${OG_THUMB_QUALITIES[0]}`);
    expect(r.og).toBeInstanceOf(File);
    expect(r.og?.name).toBe("og.jpg");
    expect(r.og?.type).toBe("image/jpeg");
  });

  it("[DEC-OGU2] un recorte chico (800×1000) se dibuja igual al centro: la tarjeta es siempre 1200×630", async () => {
    const f = fakeDeps({ width: 800, height: 1200 });
    const r = await prepareExerciseImage(pngFile(), undefined, f.deps);
    expect(r).toMatchObject({ ok: true, width: 800, height: 1000 });
    expect(f.canvases[2].ops[3]).toBe("draw c0 0,0,800,1000,348,0,504,630");
    expect([f.canvases[2].width, f.canvases[2].height]).toEqual([1200, 630]);
  });
});

describe("[DEC-OGU3] la tarjeta nunca frena la foto", () => {
  it("[DEC-OGU3] baja la calidad hasta entrar en el tope", async () => {
    const big = EXERCISE_IMAGE_OG.maxBytes + 1;
    const f = fakeDeps({ width: 1080, height: 1350, sizes: [[300_000], [], [big, big, 150_000]] });
    const r = await prepareExerciseImage(pngFile(), undefined, f.deps);
    expect(r.ok && r.og?.size).toBe(150_000);
    expect(f.canvases[2].ops.filter((o) => o.startsWith("blob"))).toEqual(
      OG_THUMB_QUALITIES.slice(0, 3).map((q) => `blob image/jpeg ${q}`)
    );
  });

  it("[DEC-OGU3] si nunca entra, o el navegador no da contexto, `og: null` y la foto sale igual", async () => {
    const big = EXERCISE_IMAGE_OG.maxBytes + 1;
    const never = fakeDeps({ width: 1080, height: 1350, sizes: [[300_000], [], OG_THUMB_QUALITIES.map(() => big)] });
    expect(await prepareExerciseImage(pngFile(), undefined, never.deps)).toMatchObject({ ok: true, og: null, width: 1080 });
    const noCtx = fakeDeps({ width: 1080, height: 1350, noCtxFor: [2] });
    expect(await prepareExerciseImage(pngFile(), undefined, noCtx.deps)).toMatchObject({ ok: true, og: null });
    const noBlurCtx = fakeDeps({ width: 1080, height: 1350, noCtxFor: [1] });
    expect(await prepareExerciseImage(pngFile(), undefined, noBlurCtx.deps)).toMatchObject({ ok: true, og: null });
  });

  it("[DEC-OGU3] si la foto principal falla no se arma la tarjeta", async () => {
    const big = 2_000_000;
    const f = fakeDeps({ width: 1080, height: 1350, sizes: [[big, big, big, big]] });
    expect((await prepareExerciseImage(pngFile(), undefined, f.deps)).ok).toBe(false);
    expect(f.canvases).toHaveLength(1);
  });
});
