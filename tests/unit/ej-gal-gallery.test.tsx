/**
 * [EJ-GAL] Galería de imágenes 4:5 de un ejercicio (`components/exercise-gallery/*`, F1 §A.2, C-EJ10, C-EJ11).
 *
 * Por qué existe: la misma galería la usan el staff (biblioteca), el portal del paciente y el link público `/e/<code>`.
 * Las dos últimas son superficies públicas (C-F7, `public-surface-imports`): ni framer, ni `lib/motion*`, ni Drawer,
 * Modal, Toast o confirm del workspace, y la galería suma ≤ 2 kB gz (C-EJ10). Todo el movimiento es CSS (scroll-snap,
 * `@starting-style`, `animation-timeline: view(inline)` bajo `@supports`, `<dialog>` + `::backdrop`), y con
 * `prefers-reduced-motion` no queda ningún transform ni scroll suave (C-EJ11). Este archivo fija:
 * - [EJ-GAL1] la semántica (región «carrusel», «Paso n de N», alt = epígrafe o «{ejercicio}, paso n», track enfocable);
 * - [EJ-GAL2] que sin JS se usa igual (scroll-snap nativo, puntos como anclas, cada foto abre la imagen, nada oculto
 *   esperando a la hidratación, sin saltos de layout: width/height + aspect-ratio 4/5);
 * - [EJ-GAL3] reduced motion: todo el movimiento vive bajo `@media (prefers-reduced-motion: no-preference)` y la isla
 *   nunca pide `behavior: "smooth"` (deja que lo decida el CSS);
 * - [EJ-GAL4] el guard público (grafo de imports real, sin colores literales, isla ≤ 2112 B gz medida con esbuild; era
 *   2048 = C-EJ10, +64 B por DEC-GAL).
 *
 * Los componentes se importan con `import()` dentro de cada test: así el archivo carga aunque el módulo todavía no
 * exista (tests primero, `it.fails`).
 */
import { describe, expect, it } from "vitest";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import {
  forbiddenReach,
  fmtViolations,
  rel,
  walk,
  type SpecCache,
} from "@/tests/helpers/import-graph";

const ROOT = process.cwd();
const DIR = join(ROOT, "components/exercise-gallery");
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const cssOf = (name: string) => strip(readFileSync(join(DIR, name), "utf8"));

const IMGS = [
  { url: "https://x.supabase.co/storage/v1/object/sign/exercise-media/a.jpg?token=1", width: 1080, height: 1350, caption: "Acostate boca arriba" },
  { url: "https://x.supabase.co/storage/v1/object/sign/exercise-media/b.jpg?token=2", width: 1080, height: 1350, caption: null },
  { url: "https://x.supabase.co/storage/v1/object/sign/exercise-media/c.jpg?token=3", width: 960, height: 1200, caption: "Subí la cadera", alt: "Puente de glúteos, cadera arriba" },
];

async function render(props: Record<string, unknown>) {
  const { ExerciseGallery } = await import("@/components/exercise-gallery/gallery");
  return renderToStaticMarkup(h(ExerciseGallery as never, props as never));
}

/** Atributos de la primera etiqueta que matchea. */
const tags = (html: string, name: string) => Array.from(html.matchAll(new RegExp(`<${name}\\b[^>]*>`, "g")), (m) => m[0]);
const attr = (tag: string, a: string) => tag.match(new RegExp(`\\s${a}="([^"]*)"`))?.[1];

// ── Parser mínimo de CSS (como [PP-UIK]): reglas con su contexto de at-rules; los @keyframes aparte. ──
type Rule = { selectors: string[]; body: string; ctx: string[] };
function parseRules(css: string, ctx: string[] = [], out: Rule[] = []): Rule[] {
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf("{", i);
    if (open < 0) break;
    const prelude = css.slice(i, open).trim();
    let depth = 1;
    let j = open + 1;
    while (j < css.length && depth > 0) {
      if (css[j] === "{") depth++;
      else if (css[j] === "}") depth--;
      j++;
    }
    const inner = css.slice(open + 1, j - 1);
    if (prelude.startsWith("@keyframes")) {
      out.push({ selectors: [prelude], body: inner, ctx: [...ctx, "@keyframes"] });
    } else if (prelude.startsWith("@")) {
      parseRules(inner, [...ctx, prelude.replace(/\s+/g, " ")], out);
    } else {
      out.push({ selectors: prelude.split(",").map((s) => s.replace(/\s+/g, " ").trim()), body: inner, ctx });
    }
    i = j;
  }
  return out;
}
const NO_PREF = "@media (prefers-reduced-motion: no-preference)";

describe("[EJ-GAL] ExerciseGallery", () => {
  it("[EJ-GAL1] ARIA: región «carrusel» con el nombre del ejercicio, cada slide «Paso n de N», alt = epígrafe o «{ejercicio}, paso n», track enfocable", async () => {
    const html = await render({ images: IMGS, exerciseName: "Puente de glúteos" });
    const region = tags(html, "section")[0] ?? "";
    expect(attr(region, "role") ?? "region").toBe("region");
    expect(attr(region, "aria-roledescription")).toBe("carrusel");
    expect(attr(region, "aria-label")).toBe("Fotos de Puente de glúteos");

    const slides = tags(html, "div").filter((t) => /aria-label="Paso \d+ de \d+"/.test(t));
    expect(slides.map((t) => attr(t, "aria-label"))).toEqual(["Paso 1 de 3", "Paso 2 de 3", "Paso 3 de 3"]);
    for (const s of slides) expect(attr(s, "role")).toBe("group");

    // alt: el `alt` explícito gana; si no, el epígrafe; si no, «{ejercicio}, paso n» (C-EJ11).
    const alts = tags(html, "img")
      .filter((t) => (attr(t, "class") ?? "").length > 0 && !/data-lb/.test(t))
      .map((t) => attr(t, "alt"));
    expect(alts).toEqual(["Acostate boca arriba", "Puente de glúteos, paso 2", "Puente de glúteos, cadera arriba"]);

    // El track es enfocable (flechas del teclado) y tiene nombre.
    const track = tags(html, "div").find((t) => attr(t, "tabindex") === "0");
    expect(track).toBeDefined();
    expect(attr(track!, "aria-label")).toBeTruthy();

    // Anuncio para lectores de pantalla: vacío en el SSR (no habla al cargar), lo llena la isla al cambiar de paso.
    expect(html).toMatch(/<p[^>]*aria-live="polite"[^>]*><\/p>/);

    // El lightbox es un <dialog> cerrado, con nombre.
    const dialog = tags(html, "dialog")[0];
    expect(dialog).toBeDefined();
    expect(dialog).not.toMatch(/\sopen/);
    expect(attr(dialog!, "aria-label")).toBe("Puente de glúteos");

    // Puntos: tantos como pasos, el primero marcado como el paso actual.
    const dots = tags(html, "a").filter((t) => /aria-label="Ver paso \d+"/.test(t));
    expect(dots).toHaveLength(3);
    expect(attr(dots[0], "aria-current")).toBe("step");
    expect(dots.slice(1).every((t) => !/aria-current/.test(t))).toBe(true);
  });

  it("[EJ-GAL1] una sola foto no es un carrusel (sin puntos, flechas ni «Paso 1 de 1»); sin fotos no renderiza nada", async () => {
    const one = await render({ images: [IMGS[1]], exerciseName: "Plancha" });
    expect(one).not.toContain("carrusel");
    expect(one).not.toMatch(/Paso 1 de 1/);
    expect(one).not.toMatch(/aria-label="Ver paso/);
    // C-EJ11 literal: sin epígrafe, «{ejercicio}, paso n» también con una sola foto.
    expect(one).toMatch(/<img[^>]*alt="Plancha, paso 1"/);
    expect(one).toContain("<dialog");
    expect(await render({ images: [], exerciseName: "Plancha" })).toBe("");
  });

  it("[EJ-GAL1] el epígrafe se ve debajo de la foto por defecto y se puede ocultar (showCaptions=false)", async () => {
    const withCap = await render({ images: IMGS, exerciseName: "Puente" });
    expect(withCap).toMatch(/<figcaption[^>]*>Acostate boca arriba<\/figcaption>/);
    const noCap = await render({ images: IMGS, exerciseName: "Puente", showCaptions: false });
    // Sin epígrafe visible en la tira (el lightbox lo sigue mostrando: ahí se lee con calma).
    const strip = noCap.slice(0, noCap.indexOf("<dialog"));
    expect(strip).not.toContain("<figcaption");
    expect(strip).toMatch(/alt="Acostate boca arriba"/);
  });

  it("[EJ-GAL2] usable sin JS: cada foto es un link a la imagen, los puntos son anclas a slides reales, las flechas nacen ocultas, sin saltos de layout", async () => {
    const html = await render({ images: IMGS, exerciseName: "Puente" });
    const strip = html.slice(0, html.indexOf("<dialog"));
    // Cada slide envuelve su foto en un <a href=url>: sin JS abre la imagen (zoom nativo del navegador).
    for (const img of IMGS) expect(strip).toContain(`href="${img.url.replace(/&/g, "&amp;")}"`);
    // Puntos → #id de un slide que existe.
    const dots = tags(html, "a").filter((t) => /aria-label="Ver paso \d+"/.test(t));
    for (const d of dots) {
      const href = attr(d, "href")!;
      expect(href.startsWith("#")).toBe(true);
      expect(html).toContain(`id="${href.slice(1)}"`);
    }
    // Flechas: `hidden` hasta que la isla hidrata (sin JS no harían nada).
    // 2 en la tira y 2 en el lightbox (pasan de pantalla en escritorio).
    const arrows = tags(html, "button").filter((t) => /aria-label="(Paso anterior|Paso siguiente)"/.test(t));
    expect(arrows).toHaveLength(4);
    expect(tags(strip, "button").filter((t) => /aria-label="(Paso anterior|Paso siguiente)"/.test(t))).toHaveLength(2);
    for (const a of arrows) expect(a).toMatch(/\shidden=""/);
    // Sin saltos de layout: cada <img> trae width/height reales; la primera eager, el resto lazy.
    const imgs = tags(strip, "img");
    expect(imgs.map((t) => [attr(t, "width"), attr(t, "height")])).toEqual([
      ["1080", "1350"],
      ["1080", "1350"],
      ["960", "1200"],
    ]);
    expect(attr(imgs[0], "loading")).toBe("eager");
    expect(imgs.slice(1).every((t) => attr(t, "loading") === "lazy")).toBe(true);
    for (const t of imgs) expect(attr(t, "decoding")).toBe("async");
    // Las del lightbox no se bajan hasta abrirlo.
    const lb = tags(html.slice(html.indexOf("<dialog")), "img");
    expect(lb).toHaveLength(3);
    expect(lb.every((t) => attr(t, "loading") === "lazy")).toBe(true);

    // CSS: el carrusel es scroll nativo con snap; la caja de la foto es 4:5; nada visible depende de JS.
    const rules = parseRules(cssOf("gallery.module.css"));
    const base = rules.filter((r) => r.ctx.length === 0);
    const track = base.find((r) => r.selectors.includes(".track"))!;
    expect(track.body).toMatch(/overflow-x:\s*auto/);
    expect(track.body).toMatch(/scroll-snap-type:\s*x mandatory/);
    expect(base.find((r) => r.selectors.includes(".slide"))?.body).toMatch(/scroll-snap-align:\s*center/);
    expect(base.find((r) => r.selectors.includes(".media"))?.body).toMatch(/aspect-ratio:\s*4\s*\/\s*5/);
    // Fuera de @starting-style y de los keyframes ningún estado base queda en opacidad 0 (el SSR sin JS se ve entero).
    const zero = rules.filter((r) => !r.ctx.some((c) => c.startsWith("@starting-style") || c === "@keyframes"))
      .filter((r) => !r.selectors.some((s) => s.includes("::backdrop") || s.includes(".lightbox")))
      .filter((r) => /(^|;|\s)opacity\s*:\s*0(\s*;|\s*$)/.test(r.body));
    expect(zero.map((r) => r.selectors.join(","))).toEqual([]);
  });

  it("[EJ-GAL3] reduced motion: transform, animación, transición y scroll suave solo bajo prefers-reduced-motion: no-preference", () => {
    const css = cssOf("gallery.module.css") + "\n" + (existsSync(join(DIR, "gallery-dots.module.css")) ? cssOf("gallery-dots.module.css") : "");
    const rules = parseRules(css);
    const MOTION = /(^|;|\s)(transition[\w-]*|animation[\w-]*|transform|translate|scale|rotate)\s*:|scroll-behavior\s*:\s*smooth/;
    const outside = rules
      .filter((r) => !r.ctx.includes("@keyframes"))
      .filter((r) => !r.ctx.includes(NO_PREF))
      .filter((r) => {
        // `transition: none` / `animation: none` / `transform: none` no mueven nada.
        const decls = r.body.split(";").map((d) => d.trim()).filter(Boolean);
        return decls.some((d) => MOTION.test(d) && !/:\s*none\s*$/.test(d));
      })
      .map((r) => `${r.ctx.join(" > ")} ${r.selectors.join(",")}`);
    expect(outside).toEqual([]);
    // Las mejoras progresivas existen (y dentro de no-preference): starting-style, view timeline bajo @supports, backdrop.
    const motion = rules.filter((r) => r.ctx.includes(NO_PREF));
    expect(motion.some((r) => r.ctx.some((c) => c.startsWith("@starting-style")))).toBe(true);
    const timeline = motion.find((r) => /animation-timeline:\s*view\(inline\)/.test(r.body));
    expect(timeline?.ctx.some((c) => /^@supports \(animation-timeline: view\(\)\)/.test(c))).toBe(true);
    expect(motion.some((r) => r.selectors.some((s) => s.includes("::backdrop")) && /transition/.test(r.body))).toBe(true);
    expect(motion.some((r) => /scroll-behavior:\s*smooth/.test(r.body))).toBe(true);
    // La isla nunca fuerza el scroll suave: el CSS decide (y con reduced motion es instantáneo).
    for (const f of readdirSync(DIR).filter((x) => /\.tsx?$/.test(x))) {
      expect(readFileSync(join(DIR, f), "utf8"), f).not.toMatch(/behavior:\s*["']smooth["']/);
    }
  });

  it("[EJ-GAL4] guard público: sin framer, lib/motion*, Drawer, Modal, Toast ni confirm (grafo real), sin colores literales e isla ≤ 2112 B gz", async () => {
    const cache: SpecCache = new Map();
    const files = walk(DIR).map(rel);
    expect(files).toEqual(expect.arrayContaining(["components/exercise-gallery/gallery.tsx", "components/exercise-gallery/gallery-dots.tsx"]));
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
    const violations = files
      .filter((f) => /\.tsx?$/.test(f))
      .flatMap((f) => forbiddenReach(f, { isForbiddenFile: (x) => FORBIDDEN.includes(x), forbiddenPackages: ["framer-motion"] }, cache));
    expect(violations, fmtViolations(violations)).toEqual([]);
    // Tampoco nada de components/ui (las primitivas del workspace traen sus providers) ni estilos inline con color.
    for (const f of files.filter((x) => /\.tsx?$/.test(x))) {
      const src = readFileSync(join(ROOT, f), "utf8");
      expect(src, f).not.toMatch(/from\s+["']@\/components\/ui\//);
      expect(src, f).not.toMatch(/#[0-9a-f]{6}\b|rgba\(/i);
    }
    // Solo tokens de app/globals.css (la paleta del consultorio llega por data-palette).
    const literals: string[] = [];
    for (const f of readdirSync(DIR).filter((x) => x.endsWith(".module.css")))
      for (const m of cssOf(f).matchAll(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(|(?<![\w-])(?:white|black)(?![\w-])/gi))
        literals.push(`${f}: ${m[0]}`);
    expect(literals).toEqual([]);

    // Peso real (esbuild, minificado; react y next afuera: ya están en el chunk del framework). C-EJ10: ≤ 2 kB gz (+64 B, DEC-GAL).
    const { build } = await import("esbuild");
    const res = await build({
      entryPoints: [join(DIR, "gallery.tsx")],
      bundle: true,
      minify: true,
      write: false,
      format: "esm",
      outdir: "/tmp/ej-gal-island",
      platform: "browser",
      jsx: "automatic",
      loader: { ".css": "local-css" },
      external: ["react", "react/*", "react-dom", "next", "next/*"],
      alias: { "@": ROOT },
      logLevel: "silent",
    });
    const js = res.outputFiles.find((o) => o.path.endsWith(".js"))!;
    const gz = gzipSync(Buffer.from(js.contents)).length;
    console.log(`[EJ-GAL4] galería ${gz} B gz`);
    // DEC-GAL (decisión 6 de Martin, 13-nov): el tope sube de 2048 a 2112 B (+64, lo justo). Las flechas del lightbox se
    // apagan en los extremos ([DEC-GAL]): eso pide el índice del lightbox como estado (antes un ref) y `aria-disabled` +
    // `tabIndex` por flecha. Medido: 2038 → 2060 B gz; quedan ~50 B de margen para el ruido del minificador. Cualquier
    // otra suma a la isla primero recorta (ZF2-H1).
    expect(gz).toBeLessThanOrEqual(2112);
  });
});

describe("[EJ-GAL] lógica pura de la galería", () => {
  it("[EJ-GAL1] altFor / stepLabel (mismas reglas que galleryAlt / gallerySlideLabel de EJ-K)", async () => {
    const { altFor, stepLabel } = await import("@/components/exercise-gallery/gallery-logic");
    expect(altFor({ caption: "  Paso uno  ", alt: undefined }, "Sentadilla", 0)).toBe("Paso uno");
    expect(altFor({ caption: null, alt: "Explícito" }, "Sentadilla", 0)).toBe("Explícito");
    expect(altFor({ caption: "   ", alt: null }, "Sentadilla", 2)).toBe("Sentadilla, paso 3");
    expect(altFor({ caption: null, alt: "  " }, "Sentadilla", 0)).toBe("Sentadilla, paso 1");
    expect(stepLabel(0, 4)).toBe("Paso 1 de 4");
    // Paridad con el contrato de EJ-K (sin `alt` explícito): si alguno cambia la regla, este test lo marca.
    const k = await import("@/lib/exercise-images-types");
    for (const [cap, i] of [["Acostate", 0], [null, 1], ["  ", 4]] as const) {
      expect(altFor({ caption: cap }, "Puente", i)).toBe(k.galleryAlt(cap, "Puente", i));
      expect(stepLabel(i, 5)).toBe(k.gallerySlideLabel(i, 5));
    }
  });
});
