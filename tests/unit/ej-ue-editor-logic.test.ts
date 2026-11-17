/**
 * [EJ-UE1] F1 W2 · lógica pura del editor del ejercicio propio (C-EJ1, C-EJ5): el PARCHE de `updateOwnExercise` lleva
 * solo lo que cambió, el peso viaja en gramos desde «kg con coma», el descanso en segundos 1..900, el video canónico y
 * los errores que piden recargar se reconocen por el copy del server (no por un string suelto).
 *
 * Se testean los símbolos reales que usa el Drawer (`components/biblioteca/exercise-editor-drawer.tsx`); se mockean
 * solo las actions (red) y `next/dynamic`, que el módulo importa al cargarse.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }) }));
vi.mock("@/lib/exercises", () => ({
  updateOwnExercise: async () => ({ ok: true, data: {} }),
  archiveOwnExercise: async () => ({ ok: true, data: {} }),
  ensureTag: async () => ({ slug: "x", label: "x" }),
}));

import {
  buildExercisePatch,
  needsReload,
  parseRestSeconds,
  readExerciseDefaults,
  videoFieldState,
  type ExerciseEditorDraft,
  type ExerciseEditorExercise,
} from "@/components/biblioteca/exercise-editor-drawer";
import { EXERCISE_EDIT_COPY, EXERCISE_VIDEO_COPY } from "@/lib/exercises-types";
import { WEIGHT_COPY } from "@/lib/exercise-link-logic";

const initial: ExerciseEditorExercise = {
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
};

/** El formulario tal como lo pinta el Drawer al abrir (sin tocar nada). */
const untouched = (): ExerciseEditorDraft => ({
  name: "Puente de glúteo",
  description: "Boca arriba.",
  difficulty: "2",
  defaultSets: "3",
  defaultReps: "12",
  equipment: "",
  muscleGroups: "Glúteo",
  cues: "",
  instructions: "",
  videoUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  weight: "2,5",
  rest: "60",
  tagSlugs: ["fuerza"],
});

describe("[EJ-UE1] parche del editor (solo lo que cambió)", () => {
  it("sin tocar nada: parche vacío y `changed: false` (no se llama al server)", () => {
    expect(buildExercisePatch(initial, untouched())).toEqual({ ok: true, patch: {}, changed: false });
  });

  it("un texto vaciado viaja como null (borra); los demás campos no viajan", () => {
    const r = buildExercisePatch(initial, { ...untouched(), description: "   ", cues: "Apretá la cola arriba." });
    expect(r).toEqual({ ok: true, changed: true, patch: { description: null, cues: "Apretá la cola arriba." } });
  });

  it("nombre recortado; vacío es error de campo y no hay parche", () => {
    expect(buildExercisePatch(initial, { ...untouched(), name: "  Puente a una pierna " })).toMatchObject({
      ok: true,
      patch: { name: "Puente a una pierna" },
    });
    expect(buildExercisePatch(initial, { ...untouched(), name: " " })).toEqual({
      ok: false,
      fieldErrors: { name: "Poné un nombre." },
    });
  });

  it("peso «3» kg → 3000 g y descanso 90 s; vaciarlos → null", () => {
    expect(buildExercisePatch(initial, { ...untouched(), weight: "3", rest: "90" })).toMatchObject({
      ok: true,
      patch: { defaultWeightGrams: 3000, defaultRestSeconds: 90 },
    });
    expect(buildExercisePatch(initial, { ...untouched(), weight: "", rest: "" })).toMatchObject({
      ok: true,
      patch: { defaultWeightGrams: null, defaultRestSeconds: null },
    });
  });

  it("peso fuera del paso de 0,5 o descanso > 900: error por campo con el copy de las reglas", () => {
    const r = buildExercisePatch(initial, { ...untouched(), weight: "2,3", rest: "901" });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.fieldErrors.defaultWeightGrams).toBe(WEIGHT_COPY.step);
    expect(r.fieldErrors.defaultRestSeconds).toMatch(/de 1 a 900/);
  });

  it("video: un link corto de YouTube se canoniza y si es el mismo video no viaja; vaciarlo lo saca; una lista es error", () => {
    expect(buildExercisePatch(initial, { ...untouched(), videoUrl: "https://youtu.be/dQw4w9WgXcQ" })).toMatchObject({
      ok: true,
      changed: false,
    });
    expect(buildExercisePatch(initial, { ...untouched(), videoUrl: "" })).toMatchObject({ patch: { videoUrl: null } });
    const list = buildExercisePatch(initial, {
      ...untouched(),
      videoUrl: "https://www.youtube.com/playlist?list=PL0123456789abcdef",
    });
    expect(list.ok).toBe(false);
  });

  it("etiquetas: solo viajan si cambió el conjunto, y entonces van completas", () => {
    expect(buildExercisePatch(initial, { ...untouched(), tagSlugs: ["fuerza"] })).toMatchObject({ changed: false });
    expect(buildExercisePatch(initial, { ...untouched(), tagSlugs: ["fuerza", "gluteo"] })).toMatchObject({
      patch: { tagSlugs: ["fuerza", "gluteo"] },
    });
    expect(buildExercisePatch(initial, { ...untouched(), tagSlugs: [] })).toMatchObject({ patch: { tagSlugs: [] } });
  });

  it("series vacías → null; texto no numérico → error", () => {
    expect(buildExercisePatch(initial, { ...untouched(), defaultSets: "" })).toMatchObject({ patch: { defaultSets: null } });
    expect(buildExercisePatch(initial, { ...untouched(), defaultReps: "doce" })).toMatchObject({ ok: false });
  });
});

describe("[EJ-UE1] piezas de los campos", () => {
  it("parseRestSeconds acepta «60», «60 s», «60s»; rechaza 0, 901 y decimales", () => {
    expect(parseRestSeconds("60")).toEqual({ ok: true, seconds: 60 });
    expect(parseRestSeconds("60 s")).toEqual({ ok: true, seconds: 60 });
    expect(parseRestSeconds("45s")).toEqual({ ok: true, seconds: 45 });
    expect(parseRestSeconds("")).toEqual({ ok: true, seconds: null });
    for (const bad of ["0", "901", "1,5", "-3", "abc"]) expect(parseRestSeconds(bad).ok).toBe(false);
  });

  it("readExerciseDefaults: kg con coma → gramos; junta los dos errores", () => {
    expect(readExerciseDefaults({ weight: "2,5 kg", rest: "30" })).toEqual({
      ok: true,
      defaultWeightGrams: 2500,
      defaultRestSeconds: 30,
    });
    const bad = readExerciseDefaults({ weight: "x", rest: "0" });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(Object.keys(bad.fieldErrors).sort()).toEqual(["defaultRestSeconds", "defaultWeightGrams"]);
  });

  it("videoFieldState: vacío = invitación, válido = canónico, canal = error del contrato", () => {
    expect(videoFieldState("").tone).toBe("idle");
    expect(videoFieldState("https://youtu.be/dQw4w9WgXcQ")).toMatchObject({
      tone: "ok",
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    });
    const channel = videoFieldState("https://www.youtube.com/@canal/live");
    expect(channel.tone).toBe("error");
    expect([EXERCISE_VIDEO_COPY.notVideo, channel.message]).toContain(channel.message);
  });

  it("needsReload reconoce stale / archivado por el copy del server; un error genérico no", () => {
    expect(needsReload(EXERCISE_EDIT_COPY.stale)).toBe(true);
    expect(needsReload(EXERCISE_EDIT_COPY.archived)).toBe(true);
    expect(needsReload(EXERCISE_EDIT_COPY.alreadyArchived)).toBe(true);
    expect(needsReload(EXERCISE_EDIT_COPY.generic)).toBe(false);
    expect(needsReload(null)).toBe(false);
  });
});
