/**
 * [EJ-UI6..12] Render y guards del gestor de fotos 4:5 (`components/biblioteca/{image-manager,image-cropper}.tsx`,
 * F1 W2 EJ-UI; C-EJ2, C-EJ3, D-EJ-2). `renderToStaticMarkup` en node (sin jsdom, como el resto de los render tests).
 *
 * Se mockea el framework (navegación) y las server actions (red); nunca `ImageManager` ni `ImageCropper`.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/biblioteca/sentadilla",
}));
vi.mock("@/lib/exercise-images", () => ({
  addExerciseImage: async () => ({ ok: false, error: "x" }),
  deleteExerciseImage: async () => ({ ok: false, error: "x" }),
  reorderExerciseImages: async () => ({ ok: false, error: "x" }),
  setExerciseImageCaption: async () => ({ ok: false, error: "x" }),
}));

import { renderToStaticMarkup } from "react-dom/server";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { ImageManager } from "@/components/biblioteca/image-manager";
import { ImageCropper, CROPPER_COPY } from "@/components/biblioteca/image-cropper";
import { IMAGE_MANAGER_COPY } from "@/components/biblioteca/image-queue";
import { CROP_ACCEPT, INITIAL_CROP, maxZoomFor, previewTransform } from "@/lib/exercise-image-crop";
import type { ExerciseImageDTO } from "@/lib/exercise-images-types";

const ROOT = process.cwd();
const src = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

const img = (id: string, position: number, over: Partial<ExerciseImageDTO> = {}): ExerciseImageDTO => ({
  id,
  url: `https://x.supabase.co/storage/v1/object/sign/exercise-media/${id}.jpg?token=t`,
  width: 1080,
  height: 1350,
  caption: null,
  position,
  ...over,
});

const render = (images: ExerciseImageDTO[]) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>
        <ImageManager exerciseId="ex1" exerciseName="Puente de glúteos" images={images} />
      </ConfirmProvider>
    </ToastProvider>
  );

const tags = (html: string, name: string) => Array.from(html.matchAll(new RegExp(`<${name}\\b[^>]*>`, "g")), (m) => m[0]);
const attr = (tag: string, a: string) => tag.match(new RegExp(`\\s${a}="([^"]*)"`))?.[1];

describe("[EJ-UI6] grilla 4:5 en orden", () => {
  it("una miniatura por foto, en el orden de `position` aunque lleguen desordenadas, con número y asa", () => {
    const html = render([img("c", 2, { caption: "Bajá despacio" }), img("a", 0, { caption: "Paso 1: acostate" }), img("b", 1)]);
    const slots = tags(html, "li").filter((t) => attr(t, "data-slot") !== undefined);
    expect(slots.map((t) => attr(t, "data-slot"))).toEqual(["0", "1", "2"]);
    const srcs = tags(html, "img").map((t) => attr(t, "src") ?? "");
    expect(srcs.map((s) => s.match(/\/(\w)\.jpg/)?.[1])).toEqual(["a", "b", "c"]);
    // alt = epígrafe, o «{ejercicio}, paso n» (C-EJ11).
    expect(tags(html, "img").map((t) => attr(t, "alt"))).toEqual(["Paso 1: acostate", "Puente de glúteos, paso 2", "Bajá despacio"]);
    expect(html).toContain(IMAGE_MANAGER_COPY.count(3));
    const handles = tags(html, "button").filter((t) => attr(t, "aria-label")?.startsWith("Mover la foto"));
    expect(handles.map((t) => attr(t, "aria-label"))).toEqual([1, 2, 3].map((n) => IMAGE_MANAGER_COPY.dragHandle(n)));
  });

  it("«Agregar más fotos»: input múltiple PNG/JPEG/WEBP sin HEIC, con los formatos en aria-describedby", () => {
    const html = render([img("a", 0)]);
    const input = tags(html, "input").find((t) => attr(t, "type") === "file")!;
    expect(input).toBeDefined();
    expect(input).toContain(" multiple");
    expect(attr(input, "accept")).toBe(CROP_ACCEPT);
    expect(CROP_ACCEPT).not.toMatch(/heic|heif/i);
    expect(input).not.toContain("disabled");
    const describedBy = attr(input, "aria-describedby")!;
    expect(html).toContain(`id="${describedBy}"`);
    expect(html).toContain(IMAGE_MANAGER_COPY.formats);
    expect(html).toContain(IMAGE_MANAGER_COPY.addMore);
  });

  it("puede vivir dentro del formulario del Drawer: sin <form> propio y todos los botones type=button", () => {
    const html = render([img("a", 0), img("b", 1)]);
    expect(html).not.toContain("<form");
    const buttons = tags(html, "button");
    expect(buttons.length).toBeGreaterThan(0);
    expect(buttons.every((b) => attr(b, "type") === "button")).toBe(true);
  });

  it("expone la bandeja para el dirty-guard del Drawer (`data-image-manager`, `data-pending`)", () => {
    const html = render([img("a", 0)]);
    const root = tags(html, "div").find((t) => t.includes("data-image-manager"))!;
    expect(attr(root, "data-pending")).toBe("0");
  });
});

describe("[EJ-UI7] url === \"\" → placeholder con «Borrar», sin sacarla de la lista", () => {
  it("la no firmable ocupa su lugar, no pinta un <img> roto y ofrece «Borrar»", () => {
    const html = render([img("a", 0), img("b", 1, { url: "" }), img("c", 2)]);
    expect(tags(html, "li").filter((t) => attr(t, "data-slot") !== undefined)).toHaveLength(3);
    expect(tags(html, "img").every((t) => (attr(t, "src") ?? "") !== "")).toBe(true);
    expect(tags(html, "img")).toHaveLength(2);
    expect(html).toContain(IMAGE_MANAGER_COPY.missing);
    const del = tags(html, "button").find((t) => attr(t, "aria-label") === IMAGE_MANAGER_COPY.deleteLabel(2));
    expect(del).toBeDefined();
    expect(html).toContain(`>${IMAGE_MANAGER_COPY.delete}</button>`);
  });
});

describe("[EJ-UI8] vacío y lleno", () => {
  it("sin fotos: el área entera es el botón para agregar, con el copy del paso a paso", () => {
    const html = render([]);
    const input = tags(html, "input").find((t) => attr(t, "type") === "file")!;
    const id = attr(input, "id")!;
    expect(tags(html, "label").some((t) => attr(t, "for") === id)).toBe(true);
    expect(html).toContain(IMAGE_MANAGER_COPY.add);
    expect(html).toContain(IMAGE_MANAGER_COPY.empty);
    expect(html).not.toContain("<ul");
  });

  it("con 10: no se puede agregar más y el contador lo marca", () => {
    const html = render(Array.from({ length: 10 }, (_, i) => img(`i${i}`, i)));
    const input = tags(html, "input").find((t) => attr(t, "type") === "file")!;
    expect(input).toContain("disabled");
    expect(html).toContain(IMAGE_MANAGER_COPY.count(10));
    expect(html).toMatch(/data-full="true"/);
  });

  it("con una sola foto no hay asa (no hay nada que reordenar)", () => {
    const html = render([img("a", 0)]);
    expect(tags(html, "button").some((t) => attr(t, "aria-label")?.startsWith("Mover la foto"))).toBe(false);
  });
});

describe("[EJ-UI9] recorte 4:5 inline", () => {
  const size = { width: 3024, height: 4032 };
  const html = renderToStaticMarkup(
    <ImageCropper src="blob:x" size={size} state={INITIAL_CROP} onChange={() => {}} name="sentadilla.jpg" />
  );

  it("marco enfocable con nombre y ayuda de teclado; la foto con el mismo transform que el canvas", () => {
    const frame = tags(html, "div").find((t) => attr(t, "role") === "group")!;
    expect(attr(frame, "aria-label")).toBe(CROPPER_COPY.frameLabel("sentadilla.jpg"));
    expect(attr(frame, "tabindex")).toBe("0");
    expect(html).toContain(`id="${attr(frame, "aria-describedby")}"`);
    expect(html).toContain(CROPPER_COPY.help);
    const t = previewTransform(size, INITIAL_CROP, 300); // ancho de arranque, hasta que mide el real
    const image = tags(html, "img")[0];
    expect(image).toContain(`translate3d(${t.x}px, ${t.y}px, 0) scale(${t.scale})`);
    expect(attr(image, "alt")).toBe("");
  });

  it("slider de zoom 1..maxZoomFor con su nombre, − y + y «Centrar» (deshabilitado si ya está centrada)", () => {
    const range = tags(html, "input").find((t) => attr(t, "type") === "range")!;
    expect(attr(range, "min")).toBe("1");
    expect(Number(attr(range, "max"))).toBeCloseTo(maxZoomFor(size), 5);
    expect(attr(range, "aria-valuetext")).toBe("100 %");
    expect(tags(html, "label").some((l) => attr(l, "for") === attr(range, "id"))).toBe(true);
    expect(tags(html, "button").map((b) => attr(b, "aria-label")).filter(Boolean)).toEqual([CROPPER_COPY.zoomOut, CROPPER_COPY.zoomIn]);
    const center = tags(html, "button").find((b) => !attr(b, "aria-label"))!;
    expect(center).toContain("disabled");
  });
});

/** Saca los bloques `@media (prefers-reduced-motion: no-preference) { … }` (con llaves anidadas). */
function withoutMotionBlocks(css: string): string {
  const head = "@media (prefers-reduced-motion: no-preference)";
  let out = css;
  for (let i = out.indexOf(head); i >= 0; i = out.indexOf(head)) {
    let depth = 0;
    let j = out.indexOf("{", i);
    for (; j < out.length; j++) {
      if (out[j] === "{") depth++;
      else if (out[j] === "}" && --depth === 0) break;
    }
    out = out.slice(0, i) + out.slice(j + 1);
  }
  return out;
}
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

describe("[EJ-UI10] CSS: reduced motion y touch-action", () => {
  for (const file of ["components/biblioteca/image-manager.module.css", "components/biblioteca/image-cropper.module.css"]) {
    it(`${file}: toda transición/animación vive bajo prefers-reduced-motion: no-preference`, () => {
      const css = stripComments(src(file));
      expect(css).toContain("@media (prefers-reduced-motion: no-preference)");
      const rest = withoutMotionBlocks(css);
      expect(rest).not.toMatch(/\btransition\s*:/);
      expect(rest).not.toMatch(/\banimation\s*:/);
    });
  }

  it("touch-action: none solo en el asa (gestor) y en el marco (recorte): el Drawer sigue scrolleando", () => {
    const owners = (file: string) =>
      Array.from(stripComments(src(file)).matchAll(/([^{}]+)\{[^{}]*touch-action:\s*none/g), (m) => m[1].trim());
    expect(owners("components/biblioteca/image-manager.module.css")).toEqual([".handle"]);
    expect(owners("components/biblioteca/image-cropper.module.css")).toEqual([".frame"]);
  });
});

describe("[EJ-UI11] guards de código", () => {
  const manager = src("components/biblioteca/image-manager.tsx");
  const cropper = src("components/biblioteca/image-cropper.tsx");

  it("framer solo con `m` (LazyMotion estricto): sin `motion` ni `Reorder`; el recorte sin framer", () => {
    const imp = manager.match(/import\s*\{([^}]*)\}\s*from\s*"framer-motion"/)?.[1] ?? "";
    const names = imp.split(",").map((s) => s.trim().replace(/^type\s+/, ""));
    expect(names).toContain("m");
    expect(names).not.toContain("motion");
    expect(names).not.toContain("Reorder");
    expect(manager).not.toMatch(/<motion\./);
    expect(cropper).not.toContain("framer-motion");
  });

  it("borrar confirma con useConfirm ANTES de la action; nada de window.confirm/alert", () => {
    const body = manager.slice(manager.indexOf("const remove = async"), manager.indexOf("// ── Render"));
    expect(body.indexOf("await confirm(")).toBeGreaterThan(0);
    expect(body.indexOf("await confirm(")).toBeLessThan(body.indexOf("editSave.run("));
    for (const s of [manager, cropper]) {
      expect(s).not.toMatch(/window\.(confirm|alert)\s*\(/);
      expect(s).not.toMatch(/(^|[^.\w])alert\s*\(/m);
    }
  });

  it("las subidas van en serie por `runSerialQueue` y pasan por useSaveAction (sin Promise.all)", () => {
    expect(manager).toContain("runSerialQueue(");
    expect(manager).not.toContain("Promise.all");
    expect(manager).toMatch(/uploadSave\.run\(\s*async \(\) => \{[\s\S]*?prepareExerciseImage\([\s\S]*?addExerciseImage\(form\)/);
  });

  it("el reorden manda el conjunto completo y ante `stale` recarga en vez de reintentar", () => {
    expect(manager).toMatch(/reorderExerciseImages\(\{ exerciseId, orderedIds: ids \}\)/);
    expect(manager).toMatch(/const ids = idsOf\(imagesRef\.current\)/);
    expect(manager).toMatch(/EXERCISE_IMAGE_COPY\.stale\) router\.refresh\(\)/);
  });
});

describe("[EJ-UI12] contrato con EJ-UE", () => {
  it("firma literal de `ImageManager` y export nombrado", () => {
    expect(src("components/biblioteca/image-manager.tsx")).toMatch(
      /export function ImageManager\(\{[\s\S]*?\}: \{\s*exerciseId: string;\s*exerciseName: string;\s*images: ExerciseImageDTO\[\] \/\* editorImages \*\/;\s*onChange\?: \(images: ExerciseImageDTO\[\]\) => void;\s*\}\)/
    );
  });
});
