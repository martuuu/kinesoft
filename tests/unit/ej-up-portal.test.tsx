/**
 * [EJ-UP] Portal del paciente con las piezas de F1 (`wip-20/bc-design-f1.md` §A.2-3, C-EJ5, C-EJ10, C-EJ11).
 *
 * Por qué existe: desde F1 el DTO del portal separa las fotos (`gallery`, 4:5, en el orden del profesional) del video
 * (`media`), y los compartidos suman peso y descanso. Si la UI no los mira, un ejercicio con 4 fotos se ve en la lista
 * con el ícono de video (o sin nada) y el paciente no se entera del peso ni del descanso que le indicaron. Fija:
 *  - [EJ-UP1] las filas (plan y compartido) llevan la galería, el peso y el descanso del DTO; el plan va sin peso ni
 *    descanso (D-EJ-8, F1b);
 *  - [EJ-UP2] los chips del detalle suman «2,5 kg» y «Descanso 60 s» con `formatWeight`/`formatRest` (los del link);
 *  - [EJ-UP3] el renglón de la lista: peso pegado a la dosis, nada de «imagen» si hay galería, «video» si hay video;
 *  - [EJ-UP4] la fila pinta la PRIMERA foto como miniatura 4:5 y la insignia «N fotos» (con 2+), con la cantidad en
 *    texto para lectores; sin galería, lo de antes;
 *  - [EJ-UP5] el detalle: galería arriba, el video como bloque aparte DEBAJO (C-EJ11), chips con peso y descanso; sin
 *    galería, el video arriba como antes;
 *  - [EJ-UP6] el componente viejo `PortalExerciseList` también muestra la miniatura y la insignia;
 *  - [EJ-UP7] presupuesto: la galería (isla de cliente) la importa SOLO la página del detalle, no `treatment-blocks`
 *    (que montan Tratamiento y Ejercicios), y nada de lo del portal toca valores de `lib/exercise-images-types` (zod).
 *
 * Render con `renderToStaticMarkup` de los símbolos reales (server components y la galería real).
 */
import { describe, expect, it } from "vitest";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  exerciseChips,
  exerciseSubtitle,
  photoCountLabel,
  sessionExerciseRows,
  sharedExerciseRow,
  type TreatmentExerciseRow,
} from "@/components/portal/treatment/treatment-format";
import { ExerciseDetail, ExerciseList } from "@/components/portal/treatment/treatment-blocks";
import { ExerciseGallery } from "@/components/exercise-gallery/gallery";
import { PortalExerciseList } from "@/components/portal/exercise-list";
import type { GalleryImage } from "@/lib/exercise-images-types";
import type { PortalSharedExerciseDTO } from "@/lib/exercise-share-types";

const ROOT = process.cwd();
const G = (n: number): GalleryImage[] =>
  Array.from({ length: n }, (_, i) => ({
    url: `https://x.supabase.co/storage/v1/object/sign/exercise-media/p${i}.jpg?token=${i}`,
    width: 1080,
    height: 1350,
    caption: i === 0 ? "Acostate boca arriba" : null,
  }));

const sharedDto = (over: Partial<PortalSharedExerciseDTO> = {}): PortalSharedExerciseDTO => ({
  id: "share123abc",
  name: "Puente de glúteos",
  sets: 3,
  reps: 12,
  durationSeconds: null,
  frequency: "todos los días",
  instructions: "Acostate boca arriba\nSubí la cadera",
  media: null,
  sharedAt: "2026-11-10T13:00:00.000Z",
  weightGrams: 2500,
  restSeconds: 60,
  gallery: G(3),
  ...over,
});

const row = (over: Partial<TreatmentExerciseRow> = {}): TreatmentExerciseRow => ({ ...sharedExerciseRow(sharedDto()), ...over });

describe("[EJ-UP1] filas con galería, peso y descanso", () => {
  it("el compartido lleva la galería en orden, el peso y el descanso", () => {
    const r = sharedExerciseRow(sharedDto());
    expect(r.gallery.map((g) => g.url)).toEqual(G(3).map((g) => g.url));
    expect(r.weightGrams).toBe(2500);
    expect(r.restSeconds).toBe(60);
  });

  it("el del plan lleva la galería y va sin peso ni descanso (D-EJ-8)", () => {
    const [r] = sessionExerciseRows({
      index: 4,
      ordinal: 2,
      date: "2026-11-10T13:00:00.000Z",
      exercises: [{ name: "Plancha", sets: 2, reps: 1, durationSeconds: 30, instructions: null, media: null, gallery: G(2) }],
    });
    expect(r.key).toBe("plan-4-0");
    expect(r.gallery).toHaveLength(2);
    expect(r.weightGrams).toBeNull();
    expect(r.restSeconds).toBeNull();
  });
});

describe("[EJ-UP2] chips del detalle con peso y descanso", () => {
  it("«2,5 kg» y «Descanso 60 s» después de la dosis y antes de la frecuencia", () => {
    expect(exerciseChips({ sets: 3, reps: 12, durationSeconds: null, frequency: "todos los días", weightGrams: 2500, restSeconds: 60 })).toEqual([
      "3 series",
      "12 repeticiones",
      "2,5 kg",
      "Descanso 60 s",
      "Todos los días",
    ]);
  });

  it("descanso largo en minutos y peso entero sin coma; sin valores no suma nada", () => {
    expect(exerciseChips({ sets: 1, reps: 10, durationSeconds: null, frequency: null, weightGrams: 5000, restSeconds: 90 })).toEqual([
      "1 serie",
      "10 repeticiones",
      "5 kg",
      "Descanso 1 min 30 s",
    ]);
    expect(exerciseChips({ sets: 2, reps: 8, durationSeconds: null, frequency: null, weightGrams: null, restSeconds: null })).toEqual([
      "2 series",
      "8 repeticiones",
    ]);
  });
});

describe("[EJ-UP3] renglón de la lista", () => {
  it("peso pegado a la dosis; las fotos no se escriben (se ven en la miniatura)", () => {
    expect(exerciseSubtitle(row())).toBe("3 series × 12 · 2,5 kg · todos los días");
  });

  it("con galería y video: dice «video»; con galería y una `image` vieja no repite «imagen»", () => {
    expect(exerciseSubtitle(row({ media: { kind: "youtube", url: "https://www.youtube-nocookie.com/embed/x" } }))).toBe(
      "3 series × 12 · 2,5 kg · todos los días · video",
    );
    expect(exerciseSubtitle(row({ media: { kind: "image", url: "https://x/y.jpg" } }))).toBe("3 series × 12 · 2,5 kg · todos los días");
  });

  it("«1 foto» / «N fotos»", () => {
    expect(photoCountLabel(1)).toBe("1 foto");
    expect(photoCountLabel(4)).toBe("4 fotos");
  });
});

describe("[EJ-UP4] fila con la primera foto 4:5 y la insignia", () => {
  const html = (rows: TreatmentExerciseRow[]) => renderToStaticMarkup(h(ExerciseList, { slug: "consultorio-x", rows }));

  it("miniatura = la primera foto (con sus medidas) e insignia «3 fotos»; la cantidad también en texto", () => {
    const out = html([row()]);
    expect(out).toContain('data-media="gallery"');
    expect(out).toContain(`src="${G(3)[0].url.replace(/&/g, "&amp;")}"`);
    expect(out).not.toContain(G(3)[1].url);
    expect(out).toMatch(/width="1080" height="1350"/);
    expect(out).toContain("3 fotos");
    expect(out).toMatch(/class="k-sr-only">, 3 fotos</);
    expect(out).toContain('href="/portal/c/consultorio-x/ejercicios/share123abc"');
  });

  it("con una sola foto: miniatura sin insignia (la foto ya lo dice)", () => {
    const out = html([row({ gallery: G(1) })]);
    expect(out).toContain('data-media="gallery"');
    expect(out).not.toMatch(/>1 foto</);
    expect(out).toMatch(/class="k-sr-only">, 1 foto</);
  });

  it("sin galería: el ícono de video o el de ejercicio, como antes", () => {
    expect(html([row({ gallery: [], media: { kind: "youtube", url: "https://www.youtube-nocookie.com/embed/x" } })])).toContain(
      'data-media="video"',
    );
    const none = html([row({ gallery: [], media: null })]);
    expect(none).toContain('data-media="none"');
    expect(none).not.toContain("k-sr-only");
  });
});

describe("[EJ-UP5] detalle: galería arriba, video aparte debajo", () => {
  const YT = "https://www.youtube-nocookie.com/embed/abc";
  const detail = (r: TreatmentExerciseRow) =>
    renderToStaticMarkup(
      h(ExerciseDetail, {
        row: r,
        foot: "Compartido el 10 de noviembre",
        gallery: r.gallery.length > 0 ? h(ExerciseGallery, { images: r.gallery, exerciseName: r.name }) : null,
      }),
    );

  it("orden: galería → título → chips (peso y descanso) → video → «Cómo se hace»", () => {
    const out = detail(row({ media: { kind: "youtube", url: YT } }));
    const at = (needle: string) => {
      const i = out.indexOf(needle);
      expect(i, needle).toBeGreaterThanOrEqual(0);
      return i;
    };
    const gallery = at('aria-roledescription="carrusel"');
    const title = at("<h1");
    const weight = at(">2,5 kg<");
    const rest = at(">Descanso 60 s<");
    const video = at(`src="${YT}"`);
    const how = at("Cómo se hace");
    expect(gallery).toBeLessThan(title);
    expect(title).toBeLessThan(weight);
    expect(weight).toBeLessThan(rest);
    expect(rest).toBeLessThan(video);
    expect(video).toBeLessThan(how);
    expect(out).toContain('aria-label="Paso 3 de 3"');
    expect(out).toContain('alt="Acostate boca arriba"');
    expect(out).toContain("data-gallery");
  });

  it("sin fotos: el video arriba del título, como antes de F1", () => {
    const out = detail(row({ gallery: [], media: { kind: "youtube", url: YT } }));
    expect(out).not.toContain("carrusel");
    expect(out.indexOf(`src="${YT}"`)).toBeLessThan(out.indexOf("<h1"));
    expect(out).not.toContain("data-gallery");
  });

  it("del plan: sin chips de peso ni descanso", () => {
    const [r] = sessionExerciseRows({
      index: 1,
      ordinal: 1,
      date: "2026-11-10T13:00:00.000Z",
      exercises: [{ name: "Plancha", sets: 2, reps: 1, durationSeconds: 30, instructions: null, media: null, gallery: G(2) }],
    });
    const out = detail(r);
    expect(out).toContain("carrusel");
    expect(out).not.toContain(" kg<");
    expect(out).not.toContain("Descanso");
  });
});

describe("[EJ-UP6] PortalExerciseList (componente viejo) al día con la galería", () => {
  it("miniatura de la primera foto e insignia «2 fotos»; sin galería no pinta miniatura", () => {
    const out = renderToStaticMarkup(
      h(PortalExerciseList, {
        vertical: "GENERAL",
        data: {
          programTitle: "Plan rodilla",
          totalSessions: 4,
          sessions: [
            {
              index: 1,
              ordinal: 1,
              date: "2026-11-10T13:00:00.000Z",
              exercises: [
                { name: "Puente", sets: 3, reps: 12, durationSeconds: null, instructions: null, media: null, gallery: G(2) },
                { name: "Plancha", sets: 2, reps: 1, durationSeconds: 30, instructions: null, media: null, gallery: [] },
              ],
            },
          ],
        },
      }),
    );
    expect(out).toContain(G(2)[0].url.replace(/&/g, "&amp;"));
    expect(out).not.toContain(G(2)[1].url);
    expect(out).toContain("2 fotos");
    expect(out.match(/<img /g)).toHaveLength(1);
  });
});

describe("[EJ-UP7] presupuesto del portal", () => {
  const src = (p: string) => readFileSync(join(ROOT, p), "utf8");
  const valueImports = (code: string, mod: string) =>
    code.split("\n").filter((l) => l.includes(`"${mod}"`) && /^\s*import\s/.test(l) && !/^\s*import\s+type\s/.test(l));

  it("la galería la importa solo la página del detalle", () => {
    expect(src("app/(portal)/portal/c/[slug]/ejercicios/[id]/page.tsx")).toContain('from "@/components/exercise-gallery/gallery"');
    for (const f of [
      "components/portal/treatment/treatment-blocks.tsx",
      "components/portal/treatment/treatment-format.ts",
      "components/portal/exercise-list.tsx",
      "app/(portal)/portal/c/[slug]/tratamiento/page.tsx",
      "app/(portal)/portal/c/[slug]/ejercicios/page.tsx",
    ]) {
      expect(src(f), f).not.toContain("exercise-gallery");
    }
  });

  it("nada del portal importa VALORES de lib/exercise-images-types (arrastra zod)", () => {
    for (const f of [
      "app/(portal)/portal/c/[slug]/ejercicios/[id]/page.tsx",
      "components/portal/treatment/treatment-blocks.tsx",
      "components/portal/treatment/treatment-format.ts",
      "components/portal/exercise-list.tsx",
    ]) {
      expect(valueImports(src(f), "@/lib/exercise-images-types"), f).toEqual([]);
    }
  });
});
