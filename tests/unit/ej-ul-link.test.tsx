import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import type { ExercisePublicView } from "@/lib/exercise-share-types";
import type { ExerciseLinkOg } from "@/lib/public-exercise-link-internal";
import { ROOT, forbiddenReach, fmtViolations, type SpecCache } from "@/tests/helpers/import-graph";

/**
 * F1 EJ-UL · link público `/e/<code>` (C-EJ6, C-EJ7, C-EJ8, C-EJ10). Render sin jsdom de la página, el 404 y la imagen
 * OG REALES (`app/(booking)/e/[code]/*`) con la vista `components/exercise-link/*`.
 *
 * Se mockea solo la frontera de datos (`getExerciseLinkView` / `getExerciseLinkOg`: base, firmas y rate limit, que
 * cubre `tests/integration/ej-pub.test.ts` con los símbolos reales), `headers()` de Next (la IP), `notFound()` (que en
 * Next tira un error especial) y `ImageResponse` (el PNG lo pinta satori con wasm: se afirma el árbol y los headers que
 * recibe). El módulo del resolver no se puede importar entero en la capa 1 (`React.cache` solo existe con la condición
 * `react-server`): `exerciseOgImageDataUri` va con su misma línea (la real la fija `ej-pub` [integración]).
 */
const state = vi.hoisted(() => ({
  view: null as ExercisePublicView | null,
  og: null as ExerciseLinkOg | null,
  viewCalls: [] as [string, string][],
  ogCalls: [] as [string, string][],
  ip: "203.0.113.7",
  images: [] as { element: unknown; options: Record<string, unknown> }[],
  /** Bytes del PNG que «pinta» el `ImageResponse` mockeado (EJ-E2E-2: la ruta re-renderiza sin foto si pasa 280 kB). */
  pngBytes: 1000,
  /** DEC-PUB: satori no pudo pintar la composición (bytes raros que pasaron el sniff). */
  pngThrows: false,
}));

vi.mock("@/lib/public-exercise-link-internal", () => {
  return {
    exerciseOgImageDataUri: (img: { bytes: Uint8Array; mime: string }) =>
      `data:${img.mime};base64,${Buffer.from(img.bytes).toString("base64")}`,
    getExerciseLinkView: async (code: string, ip: string) => {
      state.viewCalls.push([code, ip]);
      return state.view;
    },
    getExerciseLinkOg: async (code: string, ip: string) => {
      state.ogCalls.push([code, ip]);
      return state.og;
    },
  };
});
vi.mock("next/headers", () => ({
  headers: () => new Headers({ "x-forwarded-for": `${state.ip}, 10.0.0.1` }),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("next/og", () => ({
  ImageResponse: class {
    constructor(element: unknown, options: Record<string, unknown>) {
      state.images.push({ element, options });
    }
    async arrayBuffer() {
      if (state.pngThrows) throw new Error("satori");
      return new ArrayBuffer(state.pngBytes);
    }
  },
}));

import ExerciseLinkPage, * as pageModule from "@/app/(booking)/e/[code]/page";
import ExerciseLinkNotFound, * as notFoundModule from "@/app/(booking)/e/[code]/not-found";
import ExerciseLinkOpengraphImage, * as ogModule from "@/app/(booking)/e/[code]/opengraph-image";
import {
  EXERCISE_LINK_OG_CTA,
  EXERCISE_OG_HEADERS,
  EXERCISE_OG_PHOTO,
  EXERCISE_OG_SIZE,
  exerciseOgElement,
} from "@/components/exercise-link/og";
import { SEDE_OG_PALETTES } from "@/components/sede/sede-og";
import { ALL_PALETTES } from "@/lib/brand-palettes";
import { BRAND_NAME } from "@/lib/brand";
import { exerciseLinkPalette } from "@/lib/exercise-share-types";
import {
  exerciseLinkDose,
  exerciseLinkMetadata,
  exerciseLinkSummary,
  printColumns,
  sharedOnLabel,
  youtubeWatchUrl,
} from "@/components/exercise-link/view-logic";
import { EXERCISE_PUBLIC_COPY } from "@/lib/exercise-share-types";
import { env } from "@/lib/env";
import { groupFor } from "../../scripts/bundle-groups.mjs";

const CODE = "Ab3dEfGh7jKm";
const OTHER = "Zz9yXw8vUt7s";

const VIEW: ExercisePublicView = {
  clinicName: "Consultorio Norte",
  palette: "sky",
  exerciseName: "Puente de glúteos",
  gallery: [
    { url: "https://x.supabase.co/storage/v1/object/sign/exercise-media/a.jpg?token=t1", width: 1080, height: 1350, caption: "Paso 1: acostate boca arriba" },
    { url: "https://x.supabase.co/storage/v1/object/sign/exercise-media/b.jpg?token=t2", width: 1080, height: 1350, caption: null },
  ],
  youtubeEmbed: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
  exerciseInstructions: "1. Acostate boca arriba\n2. Subí la cadera\n3. Bajá despacio",
  prescription: {
    sets: 3,
    reps: 12,
    durationSeconds: null,
    weightGrams: 2500,
    restSeconds: 60,
    frequency: "todos los días",
    instructions: "Sin dolor. Si molesta la rodilla, frená.\nAvisame cómo te fue.",
  },
  sharedOn: "2026-11-12",
};

const page = async (code = CODE) => renderToStaticMarkup(await ExerciseLinkPage({ params: { code } }));
const ogMarkup = (el: unknown) => renderToStaticMarkup(el as React.ReactElement);

beforeEach(() => {
  state.view = null;
  state.og = null;
  state.viewCalls = [];
  state.ogCalls = [];
  state.images = [];
  state.pngBytes = 1000;
  state.pngThrows = false;
});

describe("[EJ-UL1] ruta, metadata y presupuesto de /e/<code>", () => {
  it("[EJ-UL1] /e/[code] cae en el grupo public (≤120 kB, bloqueante); /e pelado, /ejercicios y la sede no se confunden", () => {
    expect(groupFor("/e/[code]")).toMatchObject({ id: "public", budget: 120, blocking: true });
    expect(groupFor("/e")?.id).toBe("workspace");
    expect(groupFor("/ejercicios")?.id).toBe("workspace");
    expect(groupFor("/[slug]")?.id).toBe("public");
  });

  it("[EJ-UL1] dinámica y sin caché (el compartido se revoca): force-dynamic, revalidate 0, force-no-store", () => {
    expect(pageModule.dynamic).toBe("force-dynamic");
    expect(pageModule.revalidate).toBe(0);
    expect(pageModule.fetchCache).toBe("force-no-store");
    expect(ogModule.dynamic).toBe("force-dynamic");
  });

  it("[EJ-UL1] metadata con el ejercicio: «{ejercicio} · {consultorio}», noindex, metadataBase y resumen SIN el texto libre", async () => {
    state.view = VIEW;
    const md = await pageModule.generateMetadata({ params: { code: CODE } });
    expect(md.title).toEqual({ absolute: "Puente de glúteos · Consultorio Norte" });
    expect(md.robots).toEqual({ index: false, follow: false });
    expect(md.metadataBase?.toString()).toBe(new URL(env.NEXT_PUBLIC_APP_URL).toString());
    expect(md.openGraph?.title).toBe("Puente de glúteos · Consultorio Norte");
    // ZA-6: la frecuencia también es texto libre (hasta 80 caracteres): no va a la vista previa (la página sí la muestra).
    expect(md.openGraph?.description).toBe("3 series · 12 repeticiones · 2,5 kg · descanso 60 s");
    expect(JSON.stringify(md)).not.toContain("todos los días");
    // La indicación libre puede traer datos clínicos y la vista previa queda en el chat aunque se revoque (§G).
    expect(JSON.stringify(md)).not.toContain("rodilla");
    // Sin og:url: el código no va en ningún atributo fuera de la URL (C-EJ6).
    expect(JSON.stringify(md)).not.toContain(CODE);
    expect(md.referrer).toBeUndefined(); // el global: `no-referrer` rompe el embed de YouTube (C-EJ6)
  });

  it("[EJ-UL1] metadata con null: la MISMA para cualquier código, noindex y sin nombres (sin oráculo)", async () => {
    const a = await pageModule.generateMetadata({ params: { code: CODE } });
    const b = await pageModule.generateMetadata({ params: { code: "basura" } });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a.robots).toEqual({ index: false, follow: false });
    expect(JSON.stringify(a)).not.toMatch(/Consultorio Norte|Puente/);
    expect(notFoundModule.metadata.robots).toEqual({ index: false, follow: false });
    expect(notFoundModule.metadata.title).toEqual(a.title);
  });

  it("[EJ-UL1] una lectura por request: generateMetadata y la página llaman con los MISMOS (código, IP) (React.cache)", async () => {
    state.view = VIEW;
    await pageModule.generateMetadata({ params: { code: CODE } });
    await page();
    expect(state.viewCalls).toEqual([
      [CODE, "203.0.113.7"],
      [CODE, "203.0.113.7"],
    ]);
  });

  it("[EJ-UL1] la ruta no loguea (ni el código) ni importa nada de escritura", () => {
    for (const f of ["page.tsx", "not-found.tsx", "opengraph-image.tsx"]) {
      const src = readFileSync(join(ROOT, "app/(booking)/e/[code]", f), "utf8");
      expect(src, f).not.toMatch(/console\.|logger|captureException/);
      expect(src, f).not.toMatch(/from "@\/lib\/(db|patient-exercise-shares)"/);
    }
  });

  it("[EJ-UL1] piezas puras: dosis con rótulos, fecha AR, link del video solo de YouTube, ≤ 2 filas impresas", () => {
    expect(exerciseLinkDose(VIEW.prescription)).toEqual([
      { key: "sets", label: "Series", value: "3" },
      { key: "reps", label: "Repeticiones", value: "12" },
      { key: "weight", label: "Peso", value: "2,5 kg" },
      { key: "rest", label: "Descanso", value: "60 s" },
    ]);
    expect(exerciseLinkDose({ ...VIEW.prescription, sets: 1, reps: null, durationSeconds: 90, weightGrams: null, restSeconds: 0 })).toEqual([
      { key: "sets", label: "Serie", value: "1" },
      { key: "duration", label: "Duración", value: "1 min 30 s" },
    ]);
    expect(exerciseLinkSummary({ clinicName: "C", prescription: { ...VIEW.prescription, sets: null, reps: null, weightGrams: null, restSeconds: null, frequency: null } })).toBe(
      "Ejercicio compartido por C"
    );
    // `sharedOn` es el día AR: con TZ=UTC no se corre al día anterior.
    expect(sharedOnLabel("2026-11-12")).toBe("12 de noviembre de 2026");
    expect(sharedOnLabel("2026-01-01")).toBe("1 de enero de 2026");
    expect(sharedOnLabel("12/11/2026")).toBe("");
    expect(youtubeWatchUrl("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ")).toBe("youtube.com/watch?v=dQw4w9WgXcQ");
    expect(youtubeWatchUrl("https://evil.example/embed/dQw4w9WgXcQ")).toBeNull();
    expect(youtubeWatchUrl(null)).toBeNull();
    for (let n = 1; n <= 10; n++) expect(Math.ceil(n / printColumns(n)), `n=${n}`).toBeLessThanOrEqual(2);
    expect(exerciseLinkMetadata(null, "https://app.example").metadataBase?.toString()).toBe("https://app.example/");
  });
});

describe("[EJ-UL2] página y 404 único", () => {
  it("[EJ-UL2] con el compartido: consultorio arriba, nombre, galería, video DEBAJO, prescripción, indicaciones y fecha", async () => {
    state.view = VIEW;
    const html = await page();
    const at = (needle: string) => {
      const i = html.indexOf(needle);
      expect(i, needle).toBeGreaterThanOrEqual(0);
      return i;
    };
    const order = [
      at(">Consultorio Norte</p>"),
      at(">Puente de glúteos</h1>"),
      at('aria-roledescription="carrusel"'),
      at('src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"'),
      at(">Cuánto hacer</h2>"),
      at(">Indicaciones</h2>"),
      at(">Cómo se hace</h2>"),
      at("Compartido el 12 de noviembre de 2026"),
    ];
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // Una sola h1: el ejercicio (el consultorio es un <p>).
    expect(html.match(/<h1/g)).toHaveLength(1);
    // Galería con sus dos fotos firmadas y el alt del epígrafe.
    expect(html).toContain('alt="Paso 1: acostate boca arriba"');
    expect(html).toContain("token=t2");
    expect(html).toContain('data-cols="3"'); // hoja impresa: 2 fotos en una fila de 3 (printColumns)
    // Dosis con rótulos (dt) y valores (dd), frecuencia con mayúscula, indicación libre tal cual (pre-line).
    for (const t of ["<dt", ">Series</dt>", ">3</dd>", ">Repeticiones</dt>", ">12</dd>", ">2,5 kg</dd>", ">Descanso</dt>", ">60 s</dd>", "Todos los días"])
      expect(html, t).toContain(t);
    expect(html).toContain("Sin dolor. Si molesta la rodilla, frená.\nAvisame cómo te fue.");
    // «Cómo se hace» en pasos sin el «1.» que escribió el profesional.
    expect(html).toMatch(/<ol[^>]*>.*Acostate boca arriba.*Subí la cadera.*Bajá despacio.*<\/ol>/s);
    // Video: iframe nocookie con título y, para la hoja impresa, el link en texto.
    expect(html).toContain('title="Video de Puente de glúteos"');
    expect(html).toContain("youtube.com/watch?v=dQw4w9WgXcQ");
    // Imprimir: nace oculto (sin JS no haría nada; el CSS de impresión lo saca de la hoja).
    expect(html).toMatch(/<button[^>]*hidden=""[^>]*>.*Imprimir<\/button>/s);
    // Nada que identifique quién compartió ni el código.
    expect(html).not.toContain(CODE);
  });

  it("[EJ-UL2] secciones vacías no se pintan (sin video, sin dosis, sin indicaciones, sin fotos)", async () => {
    state.view = {
      ...VIEW,
      gallery: [],
      youtubeEmbed: null,
      exerciseInstructions: null,
      prescription: { sets: null, reps: null, durationSeconds: null, weightGrams: null, restSeconds: null, frequency: "  ", instructions: " " },
    };
    const html = await page();
    expect(html).toContain(">Puente de glúteos</h1>");
    for (const t of ["carrusel", "<iframe", "Cuánto hacer", "Indicaciones", "Cómo se hace", "<figure"]) expect(html, t).not.toContain(t);
    expect(html).toContain("Compartido el 12 de noviembre de 2026");
  });

  it("[EJ-UL2] null → notFound() → el MISMO 404 para todo caso negativo, sin consultorio ni ejercicio", async () => {
    for (const code of [CODE, OTHER, "mal-formado", ""]) await expect(page(code)).rejects.toThrow("NEXT_NOT_FOUND");
    const a = renderToStaticMarkup(<ExerciseLinkNotFound />);
    const b = renderToStaticMarkup(<ExerciseLinkNotFound />);
    expect(a).toBe(b);
    expect(a).toContain(`>${EXERCISE_PUBLIC_COPY.unavailable}</h1>`);
    expect(a).toContain(EXERCISE_PUBLIC_COPY.unavailableDetail);
    expect(a).not.toMatch(/Consultorio Norte|Puente/);
    // El 404 es estático: no lee headers ni cookies (no gasta cupo ni depende del request).
    expect(readFileSync(join(ROOT, "app/(booking)/e/[code]/not-found.tsx"), "utf8")).not.toMatch(/from "next\/headers"|cookies\(|from "@\/lib\/public-exercise-link-internal"/);
  });

  it("[EJ-UL2] superficie pública (C-EJ10): sin framer, lib/motion*, Drawer, Modal, Toast ni confirm (grafo real)", () => {
    const FORBIDDEN = [
      "lib/motion.ts",
      "lib/motion-features.ts",
      "components/providers/ui-providers.tsx",
      "components/ui/toast.tsx",
      "components/ui/confirm-dialog.tsx",
      "components/ui/confirm-dialog-panel.tsx",
      "components/ui/drawer.tsx",
      "components/ui/modal.tsx",
    ];
    const cache: SpecCache = new Map();
    const entries = [
      "app/(booking)/e/[code]/page.tsx",
      "app/(booking)/e/[code]/not-found.tsx",
      "app/(booking)/e/[code]/opengraph-image.tsx",
      "components/exercise-link/view.tsx",
      "components/exercise-link/print-button.tsx",
      "components/exercise-link/og.tsx",
    ];
    const violations = entries.flatMap((f) =>
      forbiddenReach(f, { isForbiddenFile: (x) => FORBIDDEN.includes(x), forbiddenPackages: ["framer-motion"] }, cache)
    );
    expect(violations, fmtViolations(violations)).toEqual([]);
  });

  it("[EJ-UL2] CSS: impresión sin botones ni pie, video fuera, galería a ≤ 2 filas; movimiento solo con no-preference", () => {
    const css = readFileSync(join(ROOT, "components/exercise-link/view.module.css"), "utf8");
    const print = css.slice(css.indexOf("@media print"));
    expect(print).toMatch(/\.print,\s*\.foot\s*\{\s*display:\s*none/);
    expect(print).toMatch(/\.video\s*\{\s*display:\s*none/);
    for (const c of [4, 5]) expect(print).toContain(`.gallery[data-cols="${c}"] > section > [role="group"]`);
    // Toda `animation:` con nombre propio vive dentro de `prefers-reduced-motion: no-preference` (o es `none`).
    const motion = css.slice(css.indexOf("@media (prefers-reduced-motion: no-preference)"));
    const outside = css.replace(motion.slice(0, motion.indexOf("@keyframes")), "");
    expect(outside.match(/animation:\s*(?!none\b)[^\s;][^;]*;/g) ?? []).toEqual([]);
  });
});

describe("[EJ-UL3] imagen para compartir (OG)", () => {
  it("[EJ-UL3] código inválido / null → imagen GENÉRICA idéntica para todos, sin nombres, con headers privados", async () => {
    await ExerciseLinkOpengraphImage({ params: { code: CODE } });
    await ExerciseLinkOpengraphImage({ params: { code: "basura" } });
    expect(state.images).toHaveLength(2);
    const [a, b] = state.images.map((i) => ogMarkup(i.element));
    expect(a).toBe(b);
    expect(a).toBe(ogMarkup(exerciseOgElement(null)));
    expect(a).toContain("Ejercicio compartido");
    expect(a).not.toContain("<img");
    for (const img of state.images) {
      expect(img.options).toMatchObject({ width: 1200, height: 630 });
      // `ImageResponse` mandaría `public, immutable, max-age=31536000`: la CDN guardaría un año un compartido revocado.
      expect(img.options.headers).toEqual({ "cache-control": "private, no-store", "x-robots-tag": "noindex, nofollow" });
    }
    expect(state.ogCalls).toEqual([
      [CODE, "203.0.113.7"],
      ["basura", "203.0.113.7"],
    ]);
  });

  it("[EJ-UL3] con foto: data URI (JPEG/PNG re-leído) en la tarjeta, ejercicio y consultorio; sin foto, sin <img>", async () => {
    state.og = {
      exerciseName: "Puente de glúteos",
      clinicName: "Consultorio Norte",
      palette: "sky",
      image: { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), mime: "image/jpeg", width: 1200, height: 630, source: "card" },
    };
    await ExerciseLinkOpengraphImage({ params: { code: CODE } });
    const html = ogMarkup(state.images[0].element);
    expect(html).toContain('src="data:image/jpeg;base64,/9j/4AECAw=="');
    expect(html).toContain("Puente de glúteos");
    expect(html).toContain("Consultorio Norte");
    expect(html).toContain(">CN<");

    state.og = { ...state.og, image: null };
    await ExerciseLinkOpengraphImage({ params: { code: CODE } });
    const noPhoto = ogMarkup(state.images[1].element);
    expect(noPhoto).not.toContain("<img");
    expect(noPhoto).toContain("Puente de glúteos");
  });

  it("[EJ-UL3] EJ-E2E-2 + DEC-PUB: compuesta ≤ 280 kB sale ese PNG; si pasa, la MINIATURA JPEG tal cual (foto siempre), sin re-render", async () => {
    const card = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    state.og = {
      exerciseName: "Puente de glúteos",
      clinicName: "Consultorio Norte",
      palette: "coral",
      image: { bytes: card, mime: "image/jpeg", width: 1200, height: 630, source: "card" },
    };
    state.pngBytes = 280 * 1024;
    const ok = (await ExerciseLinkOpengraphImage({ params: { code: CODE } })) as Response;
    expect(ok).toBeInstanceOf(Response);
    expect((await ok.arrayBuffer()).byteLength).toBe(280 * 1024);
    expect(ok.headers.get("Content-Type")).toBe("image/png");
    expect(ok.headers.get("Cache-Control")).toBe("private, no-store");
    expect(ok.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
    expect(state.images).toHaveLength(1);

    state.images = [];
    state.pngBytes = 280 * 1024 + 1;
    const jpeg = (await ExerciseLinkOpengraphImage({ params: { code: CODE } })) as Response;
    // Un solo render (el compuesto, que pasó el tope): la miniatura sale tal cual, con los MISMOS headers privados.
    expect(state.images).toHaveLength(1);
    expect(ogMarkup(state.images[0].element)).toContain("<img");
    expect(jpeg.headers.get("Content-Type")).toBe("image/jpeg");
    expect(jpeg.headers.get("Cache-Control")).toBe("private, no-store");
    expect(jpeg.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
    expect(new Uint8Array(await jpeg.arrayBuffer())).toEqual(card);
  });

  it("[EJ-UL3] imagen del catálogo global que pasa el tope → la MISMA composición con el «mockup» (no hay miniatura que servir)", async () => {
    state.og = {
      exerciseName: "Puente de glúteos",
      clinicName: "Consultorio Norte",
      palette: "sky",
      image: { bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2]), mime: "image/png", width: 600, height: 750, source: "catalog" },
    };
    state.pngBytes = 280 * 1024 + 1;
    await ExerciseLinkOpengraphImage({ params: { code: CODE } });
    expect(state.images).toHaveLength(2);
    expect(ogMarkup(state.images[0].element)).toContain("<img");
    const fallback = ogMarkup(state.images[1].element);
    expect(fallback).not.toContain("<img");
    expect(fallback).toContain("Puente de glúteos");
    expect(fallback).toContain("Consultorio Norte");
    expect(state.images[1].options.headers).toEqual({ "cache-control": "private, no-store", "x-robots-tag": "noindex, nofollow" });
  });

  it("[EJ-UL3] metadata de la imagen: 1200×630 PNG, alt genérico (no delata el ejercicio)", () => {
    expect(ogModule.size).toEqual(EXERCISE_OG_SIZE);
    expect(ogModule.contentType).toBe("image/png");
    expect(ogModule.alt).toBe("Ejercicio compartido");
    expect(EXERCISE_OG_HEADERS["cache-control"]).toBe("private, no-store");
    // DEC-ZG-1: `ImageResponse` hace `{ "cache-control": "public, immutable, …", ...options.headers }`; con la clave en
    // otra caja quedaban las dos y la respuesta salía `public, immutable, …, private, no-store`. Así la pisa.
    const ogDefaults: Record<string, string> = { "cache-control": "public, immutable, no-transform, max-age=31536000" };
    const merged = new Headers({ ...ogDefaults, ...EXERCISE_OG_HEADERS });
    expect(merged.get("cache-control")).toBe("private, no-store");
  });
});

// ─── DEC-PUB (decisión 6 de Martin, 13-nov): OG con foto siempre / «mockup», y la paleta del consultorio ─────────────

/** Contraste WCAG entre dos hex `#rrggbb`. */
function contrast(a: string, b: string): number {
  const lum = (h: string) => {
    const [r, g, bl] = [1, 3, 5]
      .map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** Tokens --sky-* de una paleta, leídos de globals.css (`:root` = sky; las demás, su bloque `[data-palette]`). */
function paletteTokens(p: string): Record<string, string> {
  const css = readFileSync(join(ROOT, "app/globals.css"), "utf8");
  const start = p === "sky" ? css.indexOf(":root {") : css.indexOf(`[data-palette="${p}"] {`);
  expect(start, p).toBeGreaterThanOrEqual(0);
  const block = css.slice(start, css.indexOf("}", start));
  const out: Record<string, string> = {};
  for (const m of block.matchAll(/--(sky-\d+):\s*(#[0-9a-fA-F]{6})/g)) out[m[1]] = m[2].toLowerCase();
  return out;
}

const OG_BASE = { exerciseName: "Puente de glúteos", clinicName: "Consultorio Norte" } as const;
const JPEG_URI = "data:image/jpeg;base64,/9j/4AECAw==";

describe("[DEC-PUB] vista previa con foto siempre y colores del consultorio", () => {
  it("[DEC-PUB2] con foto: la miniatura en una caja 4:5 (cover), los dos nombres y los colores de SU paleta; sin dosis ni frecuencia", () => {
    const html = ogMarkup(exerciseOgElement({ ...OG_BASE, palette: "coral", imageDataUri: JPEG_URI }));
    expect(html).toContain(`src="${JPEG_URI}"`);
    expect(html).toMatch(new RegExp(`<img[^>]*width="${EXERCISE_OG_PHOTO.width}"[^>]*height="${EXERCISE_OG_PHOTO.height}"`));
    expect(html).toContain("object-fit:cover");
    expect(EXERCISE_OG_PHOTO.width * 5).toBe(EXERCISE_OG_PHOTO.height * 4);
    for (const t of ["Puente de glúteos", "Consultorio Norte", ">CN<", EXERCISE_LINK_OG_CTA]) expect(html, t).toContain(t);
    const coral = SEDE_OG_PALETTES.coral!;
    for (const hex of [coral.s800, coral.lime300]) expect(html.toLowerCase(), hex).toContain(hex);
    expect(html.toLowerCase()).not.toContain(SEDE_OG_PALETTES.sky.s800);
    // ZA-6: la OG no recibe la prescripción (el tipo no la tiene) y no aparece nada de eso.
    expect(html).not.toMatch(/series|repeticiones|descanso|frecuencia/i);
  });

  it("[DEC-PUB2] sin foto: «mockup» de diseño (tarjeta dibujada con la mancuerna), nombres y paleta; sin <img>", () => {
    for (const p of ALL_PALETTES) {
      const html = ogMarkup(exerciseOgElement({ ...OG_BASE, palette: p, imageDataUri: null }));
      expect(html, p).not.toContain("<img");
      expect(html, p).toContain("<svg");
      expect(html, p).toContain("Puente de glúteos");
      expect(html, p).toContain("Consultorio Norte");
      expect(html.toLowerCase(), p).toContain(SEDE_OG_PALETTES[p]!.s800);
    }
    // Nombre larguísimo: se corta (90) y baja de tamaño en vez de tapar el pie.
    const long = ogMarkup(exerciseOgElement({ ...OG_BASE, exerciseName: "x".repeat(140), palette: "sky", imageDataUri: null }));
    expect(long).toContain(`${"x".repeat(89)}…`);
    expect(long).toContain("font-size:42px");
  });

  it("[DEC-PUB2] genérica (null): idéntica para todos, con la paleta de la plataforma, sin nombres; una paleta inventada cae a sky", () => {
    const g = ogMarkup(exerciseOgElement(null));
    expect(g).toBe(ogMarkup(exerciseOgElement(null)));
    expect(g).toContain(BRAND_NAME);
    expect(g).toContain("Ejercicio compartido");
    expect(g).not.toMatch(/Consultorio Norte|Puente/);
    expect(g.toLowerCase()).toContain(SEDE_OG_PALETTES.sky.s800);
    const odd = ogMarkup(exerciseOgElement({ ...OG_BASE, palette: "neon" as never, imageDataUri: null }));
    expect(odd.toLowerCase()).toContain(SEDE_OG_PALETTES.sky.s800);
  });

  it("[DEC-PUB3] la ruta pasa la paleta; si satori no puede pintar la composición → miniatura (propio) o «mockup» (catálogo), nunca un 500", async () => {
    const card = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 9]);
    state.og = { ...OG_BASE, palette: "violet", image: { bytes: card, mime: "image/jpeg", width: 1200, height: 630, source: "card" } };
    await ExerciseLinkOpengraphImage({ params: { code: CODE } });
    expect(ogMarkup(state.images[0].element).toLowerCase()).toContain(SEDE_OG_PALETTES.violet!.s800);

    state.images = [];
    state.pngThrows = true;
    const r = (await ExerciseLinkOpengraphImage({ params: { code: CODE } })) as Response;
    expect(r.headers.get("Content-Type")).toBe("image/jpeg");
    expect(r.headers.get("Cache-Control")).toBe("private, no-store");
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(card);

    state.images = [];
    state.og = { ...OG_BASE, palette: "violet", image: { bytes: card, mime: "image/png", width: 600, height: 750, source: "catalog" } };
    await ExerciseLinkOpengraphImage({ params: { code: CODE } });
    expect(state.images).toHaveLength(2);
    expect(ogMarkup(state.images[1].element)).not.toContain("<img");
    expect(state.images[1].options.headers).toEqual({ "cache-control": "private, no-store", "x-robots-tag": "noindex, nofollow" });

    // Sin imagen: un solo render, el «mockup» (no hay nada que medir).
    state.images = [];
    state.pngThrows = false;
    state.og = { ...OG_BASE, palette: "mint", image: null };
    await ExerciseLinkOpengraphImage({ params: { code: CODE } });
    expect(state.images).toHaveLength(1);
    expect(ogMarkup(state.images[0].element)).not.toContain("<img");
  });

  it("[DEC-PUB4] /e/<code> con la paleta del consultorio: data-palette en la raíz (sky = sin atributo, como la sede); el 404 sin paleta", async () => {
    for (const p of ["coral", "tmp", "violet", "mint"] as const) {
      state.view = { ...VIEW, palette: p };
      const html = await page();
      expect(html.startsWith(`<div class="`), p).toBe(true);
      expect(html.slice(0, html.indexOf(">")), p).toContain(`data-palette="${p}"`);
      expect(html.match(/data-palette=/g), p).toHaveLength(1);
    }
    state.view = VIEW; // sky
    expect(await page()).not.toContain("data-palette");
    expect(renderToStaticMarkup(<ExerciseLinkNotFound />)).not.toContain("data-palette");
    // El fondo propio de la paleta sale de SUS tokens (sin hex de un consultorio en el CSS de la vista).
    const css = readFileSync(join(ROOT, "components/exercise-link/view.module.css"), "utf8");
    const rule = css.slice(css.indexOf(".page[data-palette]"), css.indexOf("}", css.indexOf(".page[data-palette]")));
    expect(rule).toMatch(/var\(--sky-/);
    expect(rule.replace("#f7fafd", "")).not.toMatch(/#[0-9a-f]{3,6}\b/i);
  });

  it("[DEC-PUB5] AA en las cinco paletas: la vista (--sky-700 sobre blanco, --sky-50 y --sky-100; blanco sobre --sky-700) y la OG", () => {
    for (const p of ALL_PALETTES) {
      const t = paletteTokens(p);
      expect(Object.keys(t), p).toEqual(expect.arrayContaining(["sky-50", "sky-100", "sky-700"]));
      for (const [fg, bg] of [
        [t["sky-700"], "#ffffff"], // «Ejercicio», links, «Imprimir»; y el monograma (blanco sobre --sky-700)
        [t["sky-700"], t["sky-50"]], // «Indicaciones» sobre la nota
        [t["sky-700"], t["sky-100"]], // número del paso
      ])
        expect(contrast(fg, bg), `${p} ${fg}/${bg}`).toBeGreaterThanOrEqual(4.5);
      // OG: el degradé va de --sky-800 a --sky-700; se mide contra el más claro de los dos.
      const c = SEDE_OG_PALETTES[p]!;
      for (const [fg, bg] of [
        ["#ffffff", c.s700], // nombre del ejercicio
        [c.s200, c.s700], // consultorio
        [c.lime300, c.s700], // «EJERCICIO»
        ["#0f1e33", c.lime300], // llamada del pie
      ])
        expect(contrast(fg, bg), `OG ${p} ${fg}/${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("[DEC-PUB6] la paleta del DTO es una key conocida o sky (nada crudo llega a data-palette)", () => {
    for (const p of ALL_PALETTES) expect(exerciseLinkPalette(p)).toBe(p);
    for (const raw of [null, undefined, "", "neon", "TMP", 'sky"><script>', 42]) expect(exerciseLinkPalette(raw)).toBe("sky");
  });
});

