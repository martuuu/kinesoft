/**
 * [EJ-UE3] F1 W2 · detalle de la biblioteca (`app/(app)/biblioteca/[slug]/page.tsx`) con un ejercicio PROPIO:
 * - la galería 4:5 (`ExerciseGallery`, con las `images` firmadas de `getExercise`) va ARRIBA y el video de YouTube es un
 *   bloque aparte DEBAJO (C-EJ11), con el embed nocookie;
 * - peso y descanso por defecto como chips («2,5 kg», «Descanso 1 min 30 s»);
 * - «Editar ejercicio» SOLO con `canEdit` (C-EJ3); sin `canEdit` no hay botón ni invitación a sumar fotos;
 * - un propio editable sin fotos muestra «Agregar fotos».
 *
 * Se renderiza la página real (Server Component async) con `renderToStaticMarkup`. Se mockean las lecturas (DB,
 * Storage), los muros (actor) y `next/dynamic`; la galería y el lanzador son los de verdad.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";

const { state } = vi.hoisted(() => ({ state: { ex: null as unknown } }));

vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }),
}));
vi.mock("@/lib/module-wall", () => ({ moduleWall: async () => "ok" }));
vi.mock("@/lib/clinical-wall", () => ({ clinicalSurfaceAllowed: async () => true }));
vi.mock("@/lib/exercises", () => ({
  getExercise: async () => state.ex,
  listAllTags: async () => [{ slug: "fuerza", label: "Fuerza" }],
}));
vi.mock("@/lib/exercise-media-internal", async () => {
  // `youtubeId` es pura: se usa la real. Lo que firma contra Storage, no.
  const real = await vi.importActual<typeof import("@/lib/exercise-media-internal")>("@/lib/exercise-media-internal");
  return { youtubeId: real.youtubeId, signExerciseMedia: async () => null };
});

import { renderToStaticMarkup } from "react-dom/server";
import Page from "@/app/(app)/biblioteca/[slug]/page";

const img = (id: string, position: number, caption: string | null = null) => ({
  id,
  url: `https://storage.test/signed/${id}`,
  width: 1080,
  height: 1350,
  caption,
  position,
});

function ownExercise(over: Record<string, unknown> = {}) {
  return {
    id: "ex1",
    slug: "puente-gluteo",
    name: "Puente de glúteo",
    description: "Boca arriba.",
    difficulty: 2,
    defaultSets: 3,
    defaultReps: 12,
    durationSeconds: null,
    equipment: null,
    muscleGroups: "Glúteo",
    cues: null,
    instructions: null,
    videoUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    defaultWeightGrams: 2500,
    defaultRestSeconds: 90,
    kind: "EXERCISE",
    tenantId: "t1",
    updatedAt: new Date("2026-11-13T10:00:00Z"),
    conditions: [],
    tags: [
      { tag: { slug: "fuerza", label: "Fuerza", kind: "GOAL" } },
      { tag: { slug: "kinesiologia", label: "Kinesiología", kind: "DISCIPLINE" } },
    ],
    media: [],
    article: null,
    isPrivate: true,
    canEdit: true,
    version: "2026-11-13T10:00:00.000Z",
    images: [img("a", 0, "Paso 1: apoyá los pies"), img("b", 1)],
    editorImages: [img("a", 0, "Paso 1: apoyá los pies"), img("b", 1)],
    ...over,
  };
}

async function render(ex: unknown, searchParams: Record<string, string> = {}) {
  state.ex = ex;
  const el = await Page({ params: { slug: "puente-gluteo" }, searchParams });
  return renderToStaticMarkup(el as React.ReactElement);
}

describe("[EJ-UE3] detalle de un ejercicio propio", () => {
  it("galería arriba con las fotos firmadas y el video de YouTube aparte, debajo (C-EJ11)", async () => {
    const html = await render(ownExercise());
    expect(html).toContain('aria-roledescription="carrusel"');
    expect(html).toContain("https://storage.test/signed/a");
    expect(html).toContain("Paso 1: apoyá los pies");
    const gallery = html.indexOf('aria-roledescription="carrusel"');
    const video = html.indexOf("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
    expect(video).toBeGreaterThan(gallery);
  });

  it("peso y descanso por defecto como chips", async () => {
    const html = await render(ownExercise());
    expect(html).toContain("2,5 kg");
    expect(html).toContain("Descanso 1 min 30 s");
  });

  it("«Editar ejercicio» solo con canEdit; sin canEdit tampoco hay invitación a sumar fotos", async () => {
    expect(await render(ownExercise())).toContain("Editar ejercicio");
    const ro = await render(ownExercise({ canEdit: false, editorImages: [], images: [] }));
    expect(ro).not.toContain("Editar ejercicio");
    expect(ro).not.toContain("Agregar fotos");
  });

  it("propio editable sin fotos: invitación «Agregar fotos» y sin galería", async () => {
    const html = await render(ownExercise({ images: [], editorImages: [], videoUrl: null }));
    expect(html).toContain("Agregar fotos");
    expect(html).not.toContain('aria-roledescription="carrusel"');
    expect(html).not.toContain("youtube-nocookie");
  });

  it("un global (no propio) no muestra galería propia, ni video propio, ni «Editar»", async () => {
    const html = await render(
      ownExercise({ isPrivate: false, canEdit: false, tenantId: null, images: [], editorImages: [], defaultWeightGrams: null })
    );
    expect(html).not.toContain("Editar ejercicio");
    expect(html).not.toContain("youtube-nocookie.com/embed/dQw4w9WgXcQ");
    expect(html).not.toContain("Propio");
  });
});
