/**
 * [EJ-UE2] F1 W2 · render de los Drawers del ejercicio propio (sin jsdom, como `tests/unit/render`):
 * - «Editar ejercicio»: la sección «Fotos» monta `<ImageManager>` con el contrato literal de W2 (exerciseId,
 *   exerciseName, images = `editorImages` COMPLETO —con la que no se pudo firmar— y onChange), FUERA del `<form>`;
 *   los campos llegan precargados (peso en kg con coma, descanso con su chip marcado, video), «Archivar» está y el
 *   pie va marcado para el Drawer.
 * - Una maniobra no ofrece peso ni descanso (no se comparte con peso).
 * - «Nuevo ejercicio» suma video, peso y descanso (chips 30/45/60/90).
 *
 * Se mockean el framework (`next/dynamic`, `next/navigation`), el marco del Drawer (portal + motion: acá solo
 * importan sus hijos) y las actions (red). Nunca los componentes bajo test.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";

const { dynamicProps } = vi.hoisted(() => ({ dynamicProps: [] as Record<string, unknown>[] }));

vi.mock("next/dynamic", () => ({
  default: () =>
    function DynamicStub(props: Record<string, unknown>) {
      dynamicProps.push(props);
      return <div data-dynamic-stub="" />;
    },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }) }));
vi.mock("@/lib/exercises", () => ({
  updateOwnExercise: async () => ({ ok: true, data: {} }),
  archiveOwnExercise: async () => ({ ok: true, data: {} }),
  createExercise: async () => ({ ok: true, data: {} }),
  ensureTag: async () => ({ slug: "x", label: "x" }),
}));
vi.mock("@/components/ui/drawer", () => ({
  DRAWER_FOOTER_ATTR: "data-drawer-footer",
  Drawer: ({ title, children }: { title?: string; children: React.ReactNode }) => <div data-drawer={title}>{children}</div>,
}));

import { renderToStaticMarkup } from "react-dom/server";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { ExerciseEditorDrawer, type ExerciseEditorExercise } from "@/components/biblioteca/exercise-editor-drawer";
import { CreateExerciseDrawer } from "@/components/biblioteca/create-exercise-drawer";
import type { ExerciseImageDTO } from "@/lib/exercise-images-types";

const exercise = (over: Partial<ExerciseEditorExercise> = {}): ExerciseEditorExercise => ({
  id: "ex1",
  slug: "puente-gluteo",
  kind: "EXERCISE",
  version: "2026-11-13T10:00:00.000Z",
  name: "Puente de glúteo",
  description: "Boca arriba.",
  difficulty: 2,
  defaultSets: 3,
  defaultReps: 12,
  equipment: null,
  muscleGroups: "Glúteo",
  cues: null,
  instructions: null,
  videoUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  defaultWeightGrams: 2500,
  defaultRestSeconds: 60,
  tags: [{ slug: "fuerza", label: "Fuerza" }],
  audience: "TENANT",
  isMine: true,
  ...over,
});

const images: ExerciseImageDTO[] = [
  { id: "img1", url: "https://storage.test/signed/1", width: 1080, height: 1350, caption: "Paso 1", position: 0 },
  // Sin firmar (objeto perdido): el editor la tiene que recibir igual (el reorden exige el conjunto exacto).
  { id: "img2", url: "", width: 1080, height: 1350, caption: null, position: 1 },
];

const wrap = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>{node}</ConfirmProvider>
    </ToastProvider>
  );

describe("[EJ-UE2] Drawer «Editar ejercicio»", () => {
  it("«Fotos» monta ImageManager con el contrato literal (editorImages completo) y fuera del <form>", () => {
    dynamicProps.length = 0;
    const html = wrap(<ExerciseEditorDrawer exercise={exercise()} images={images} tagSuggestions={[]} onClose={() => {}} />);
    expect(html).toContain('data-drawer="Editar ejercicio"');
    expect(dynamicProps).toHaveLength(1);
    const p = dynamicProps[0];
    expect(Object.keys(p).sort()).toEqual(["exerciseId", "exerciseName", "images"]);
    expect(p.exerciseId).toBe("ex1");
    expect(p.exerciseName).toBe("Puente de glúteo");
    expect(p.images).toBe(images);
    // El cargador va ANTES del <form> (sus botones no pueden ser submit del formulario).
    expect(html.indexOf("data-dynamic-stub")).toBeGreaterThan(-1);
    expect(html.indexOf("data-dynamic-stub")).toBeLessThan(html.indexOf("<form"));
    // ZB-7: sin el contador duplicado («2 fotos» + el «2 de 10» del ImageManager).
    expect(html).not.toContain("2 fotos");
  });

  it("precarga los campos: peso en kg con coma, descanso con su chip marcado, video válido", () => {
    const html = wrap(<ExerciseEditorDrawer exercise={exercise()} images={[]} tagSuggestions={[]} onClose={() => {}} />);
    expect(html).toMatch(/name="weight"[^>]*value="2,5"/);
    expect(html).toMatch(/name="rest"[^>]*value="60"/);
    expect(html).toMatch(/<button type="button" class="[^"]*chip[^"]*" aria-pressed="true">60 s<\/button>/);
    for (const sec of [30, 45, 90]) {
      expect(html).toMatch(new RegExp(`aria-pressed="false">${sec} s</button>`));
    }
    expect(html).toMatch(/name="videoUrl"[^>]*value="https:\/\/www.youtube.com\/watch\?v=dQw4w9WgXcQ"/);
    expect(html).toContain("Video de YouTube listo.");
    expect(html).not.toContain("Sin fotos todavía");
  });

  it("«Archivar ejercicio», «Guardar cambios» en el pie marcado para el Drawer y sin «Actualizar» de entrada", () => {
    const html = wrap(<ExerciseEditorDrawer exercise={exercise()} images={[]} tagSuggestions={[]} onClose={() => {}} />);
    expect(html).toContain("Archivar ejercicio");
    expect(html).toMatch(/data-drawer-footer=""[\s\S]*Guardar cambios/);
    expect(html).not.toContain("Actualizar la página");
  });

  it("una maniobra no ofrece peso ni descanso", () => {
    const html = wrap(
      <ExerciseEditorDrawer exercise={exercise({ kind: "MANUAL_THERAPY" })} images={[]} tagSuggestions={[]} onClose={() => {}} />
    );
    expect(html).toContain('data-drawer="Editar maniobra"');
    expect(html).not.toContain('name="weight"');
    expect(html).not.toContain('name="rest"');
    expect(html).toContain("Archivar maniobra");
  });
});

describe("[EJ-UE2] Drawer «Nuevo ejercicio»", () => {
  it("suma video de YouTube, peso y descanso con los chips rápidos", () => {
    const html = wrap(<CreateExerciseDrawer tags={[]} onClose={() => {}} />);
    expect(html).toContain('name="videoUrl"');
    expect(html).toContain('name="weight"');
    expect(html).toContain('name="rest"');
    for (const sec of [30, 45, 60, 90]) expect(html).toContain(`>${sec} s</button>`);
    expect(html).toContain("Crear ejercicio");
  });

  it("una maniobra nueva tiene video pero no peso ni descanso", () => {
    const html = wrap(<CreateExerciseDrawer tags={[]} onClose={() => {}} kind="MANUAL_THERAPY" />);
    expect(html).toContain('name="videoUrl"');
    expect(html).not.toContain('name="weight"');
  });
});
