import { describe, it, expect } from "vitest";
import {
  SITE_CROP_COPY,
  SITE_CROP_INITIAL,
  canCropSite,
  clampSiteCrop,
  panSiteCrop,
  prepareSiteImage,
  siteBaseCrop,
  siteCropRect,
  siteMaxZoom,
  siteOutputSizes,
} from "@/lib/site-image-crop";
import { checkSiteImageDims } from "@/lib/site-image-logic";
import type { CanvasLike, PhotoResizeDeps } from "@/lib/photo-resize";

/**
 * [GA-SIT-UI] Recorte de las fotos del sitio en el navegador (`lib/site-image-crop.ts`). Lo que sale de acá tiene que
 * pasar la MISMA compuerta del server (`checkSiteImageDims`): se afirma con la función real, no con números copiados.
 */

/** Canvas falso: registra el `drawImage` y devuelve un blob del tamaño que diga `sizeFor(quality, width)`. */
function fakeDeps(width: number, height: number, sizeFor: (q: number, w: number) => number = () => 50_000) {
  const draws: number[][] = [];
  const deps: PhotoResizeDeps = {
    decode: async () => ({ image: {} as CanvasImageSource, width, height, release: () => {} }),
    createCanvas: () => {
      const c = {
        width: 0,
        height: 0,
        getContext: () =>
          ({
            fillRect: () => {},
            drawImage: (...a: unknown[]) => draws.push((a.slice(1) as number[]).concat()),
            set fillStyle(_: string) {},
            set globalCompositeOperation(_: string) {},
            set imageSmoothingEnabled(_: boolean) {},
            set imageSmoothingQuality(_: string) {},
          }) as unknown,
        toBlob: (cb: (b: Blob | null) => void, _t?: string, q?: number) => cb(new Blob([new Uint8Array(sizeFor(q ?? 1, c.width))], { type: "image/jpeg" })),
      };
      return c as unknown as CanvasLike;
    },
  };
  return { deps, draws };
}

const file = (type = "image/jpeg") => new File([new Uint8Array(10)], "foto.jpg", { type });

describe("[GA-SIT-UI] recorte de la imagen lateral", () => {
  it("[GA-SIT-UI1] el recorte produce las dos variantes con sus medidas y el server las aceptaría", async () => {
    const { deps, draws } = fakeDeps(3000, 2000);
    const r = await prepareSiteImage(file(), "BASE_SIDE", SITE_CROP_INITIAL, deps);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect([r.width, r.height]).toEqual([1600, 1600]);
    expect(r.large.type).toBe("image/jpeg");
    expect(r.small.type).toBe("image/jpeg");
    expect(checkSiteImageDims("BASE_SIDE", { w: 1600, h: 1600 }, { w: 800, h: 800 })).toEqual({ ok: true });
    // Centrado: el cuadrado de 2000 sale de x = 500 (la franja del medio de una foto horizontal).
    expect(draws[0].slice(0, 4)).toEqual([500, 0, 2000, 2000]);
    expect(draws[0].slice(6)).toEqual([1600, 1600]);
    expect(draws[1].slice(6)).toEqual([800, 800]);
  });

  it("[GA-SIT-UI1b] un recorte entre el mínimo y el objetivo no se agranda; 4:3 queda en enteros", () => {
    expect(siteOutputSizes("BASE_SIDE", { width: 1301, height: 1301 })).toEqual({ large: { width: 1300, height: 1300 }, small: { width: 650, height: 650 } });
    expect(siteOutputSizes("BASE_SIDE", { width: 1100, height: 1100 })).toBeNull();
    const cover = siteOutputSizes("COVER", { width: 1500, height: 1125 });
    expect(cover).not.toBeNull();
    const { large, small } = cover!;
    expect(large.width % 8).toBe(0);
    expect(checkSiteImageDims("COVER", { w: large.width, h: large.height }, { w: small.width, h: small.height })).toEqual({ ok: true });
    expect(checkSiteImageDims("GALLERY", ...(() => {
      const g = siteOutputSizes("GALLERY", { width: 5000, height: 3750 })!;
      return [{ w: g.large.width, h: g.large.height }, { w: g.small.width, h: g.small.height }] as const;
    })())).toEqual({ ok: true });
  });

  it("[GA-SIT-UI2] un original más chico que el mínimo se rechaza antes de subir", async () => {
    expect(canCropSite("BASE_SIDE", { width: 1200, height: 1200 })).toBe(true);
    expect(canCropSite("BASE_SIDE", { width: 4000, height: 1199 })).toBe(false);
    const { deps } = fakeDeps(1000, 1000);
    const r = await prepareSiteImage(file(), "BASE_SIDE", SITE_CROP_INITIAL, deps);
    expect(r).toEqual({ ok: false, error: "La imagen es muy chica: tiene que medir al menos 1200 × 1200 px." });
    expect(SITE_CROP_COPY.tooSmall("COVER")).toBe("La imagen es muy chica: tiene que medir al menos 1200 × 900 px.");
    const bad = await prepareSiteImage(file("image/heic"), "BASE_SIDE", SITE_CROP_INITIAL, deps);
    expect(bad.ok).toBe(false);
  });

  it("[GA-SIT-UI2b] zoom y arrastre nunca sacan el recorte de la imagen ni lo bajan del mínimo", () => {
    const size = { width: 2400, height: 1800 };
    expect(siteBaseCrop("BASE_SIDE", size)).toEqual({ width: 1800, height: 1800 });
    expect(siteMaxZoom("BASE_SIDE", size)).toBeCloseTo(1.5);
    const z = clampSiteCrop("BASE_SIDE", size, { zoom: 9, cx: 0.5, cy: 0.5 });
    expect(z.zoom).toBeCloseTo(1.5);
    const far = panSiteCrop("BASE_SIDE", size, z, -100_000, -100_000, 300);
    const rect = siteCropRect("BASE_SIDE", size, far);
    expect(rect.x + rect.width).toBeLessThanOrEqual(size.width + 1e-6);
    expect(rect.y + rect.height).toBeLessThanOrEqual(size.height + 1e-6);
    expect(Math.round(rect.width)).toBe(1200);
  });

  it("[GA-SIT-UI2c] baja la calidad hasta entrar; si a la mínima no entra en 1 MiB, error claro", async () => {
    const ok = fakeDeps(3000, 3000, (q) => (q > 0.7 ? 900_000 : 600_000));
    const r = await prepareSiteImage(file(), "BASE_SIDE", SITE_CROP_INITIAL, ok.deps);
    expect(r.ok).toBe(true);
    const heavy = fakeDeps(3000, 3000, () => 2_000_000);
    expect(await prepareSiteImage(file(), "BASE_SIDE", SITE_CROP_INITIAL, heavy.deps)).toEqual({ ok: false, error: SITE_CROP_COPY.tooHeavy });
  });
});
