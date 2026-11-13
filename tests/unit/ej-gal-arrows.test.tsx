/**
 * [DEC-GAL] Flechas de la galería y del lightbox en los extremos (decisión 6 de Martin, 13-nov; ZF2-H2 / ZB-13).
 *
 * Antes: en el lightbox, en la primera foto «anterior» y en la última «siguiente» se veían pero no hacían nada; en la
 * tira, la flecha del extremo desaparecía de golpe (`disabled` + `visibility: hidden`) y, si tenía el foco, el foco se
 * perdía en el <body>.
 *
 * Criterio elegido (DEC-GAL-D1, mismo en la tira y en el lightbox): la flecha del extremo QUEDA en su lugar, atenuada,
 * con `aria-disabled="true"` y `tabindex="-1"`; el click no hace nada. Por qué así y no ocultarla:
 * - se ve dónde termina el recorrido (la flecha apagada dice «no hay más para este lado») y el layout no salta;
 * - `aria-disabled` y no `disabled`: un botón `disabled` con foco lo pierde (vuelve al <body>) cuando se llega al
 *   extremo con el teclado; con `aria-disabled` el foco se queda y el lector anuncia «no disponible»;
 * - `tabindex="-1"` saca la flecha apagada del orden de Tab (sin foco inútil) sin quitarle el foco si ya lo tenía.
 * Con una sola foto no hay flechas (ni en la tira ni en el lightbox). Sin JS siguen naciendo `hidden` ([EJ-GAL2]).
 * El estado del extremo sale de `arrowOff` (pura, gallery-logic.ts): el SSR solo puede mostrar el índice 0, así que la
 * última foto se fija contra la función que usa el componente.
 */
import { describe, expect, it } from "vitest";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const DIR = join(process.cwd(), "components/exercise-gallery");
const IMGS = [
  { url: "https://x.supabase.co/a.jpg", width: 1080, height: 1350, caption: null },
  { url: "https://x.supabase.co/b.jpg", width: 1080, height: 1350, caption: null },
  { url: "https://x.supabase.co/c.jpg", width: 1080, height: 1350, caption: null },
];

async function render(images: typeof IMGS) {
  const { ExerciseGallery } = await import("@/components/exercise-gallery/gallery");
  return renderToStaticMarkup(h(ExerciseGallery as never, { images, exerciseName: "Puente" } as never));
}
const tags = (html: string, name: string) => Array.from(html.matchAll(new RegExp(`<${name}\\b[^>]*>`, "g")), (m) => m[0]);
const attr = (tag: string, a: string) => tag.match(new RegExp(`\\s${a}="([^"]*)"`))?.[1];
const arrowsOf = (html: string) => tags(html, "button").filter((t) => /aria-label="Paso (anterior|siguiente)"/.test(t));
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

describe("[DEC-GAL] flechas en los extremos", () => {
  it("[DEC-GAL1] arrowOff: en la primera foto «anterior» y en la última «siguiente» quedan apagadas; en el medio, ninguna", async () => {
    const { arrowOff } = await import("@/components/exercise-gallery/gallery-logic");
    expect(arrowOff(0, -1, 3)).toBe(true);
    expect(arrowOff(0, 1, 3)).toBe(false);
    expect(arrowOff(1, -1, 3)).toBe(false);
    expect(arrowOff(1, 1, 3)).toBe(false);
    expect(arrowOff(2, -1, 3)).toBe(false);
    expect(arrowOff(2, 1, 3)).toBe(true);
    // Dos fotos: cada extremo apaga la suya.
    expect([arrowOff(0, -1, 2), arrowOff(0, 1, 2), arrowOff(1, -1, 2), arrowOff(1, 1, 2)]).toEqual([true, false, false, true]);
  });

  it("[DEC-GAL2] ARIA en la primera foto: «anterior» aria-disabled + fuera del Tab, «siguiente» activa; igual en la tira y en el lightbox", async () => {
    const html = await render(IMGS);
    const cut = html.indexOf("<dialog");
    for (const part of [html.slice(0, cut), html.slice(cut)]) {
      const [prev, next] = arrowsOf(part);
      expect(attr(prev, "aria-label")).toBe("Paso anterior");
      expect(attr(prev, "aria-disabled")).toBe("true");
      expect(attr(prev, "tabindex")).toBe("-1");
      // `aria-disabled` y no `disabled`: el foco no se pierde al llegar al extremo.
      expect(prev).not.toMatch(/\sdisabled=""/);
      expect(attr(next, "aria-label")).toBe("Paso siguiente");
      expect(attr(next, "aria-disabled") ?? "false").toBe("false");
      expect(attr(next, "tabindex")).toBeUndefined();
      // Sin JS siguen naciendo ocultas ([EJ-GAL2]).
      for (const a of [prev, next]) expect(a).toMatch(/\shidden=""/);
    }
  });

  it("[DEC-GAL3] una sola foto: sin flechas en la tira ni en el lightbox", async () => {
    expect(arrowsOf(await render([IMGS[0]]))).toEqual([]);
  });

  it("[DEC-GAL4] el componente usa arrowOff en los dos juegos de flechas y el click de una apagada no hace nada", () => {
    const src = readFileSync(join(DIR, "gallery.tsx"), "utf8");
    expect(src).toMatch(/arrowOff\(/);
    // Ya no hay `disabled` nativo en las flechas (perdía el foco).
    expect(src).not.toMatch(/\sdisabled=\{/);
    // El lightbox lleva su propio índice (antes era un ref que no re-renderizaba: las flechas no podían apagarse).
    expect(src).toMatch(/useState\(0\)[\s\S]*useState\(0\)/);
  });

  it("[DEC-GAL5] CSS: la apagada se atenúa (no se oculta), sin hover/escala, y el cambio solo se anima con no-preference", () => {
    const css = strip(readFileSync(join(DIR, "gallery.module.css"), "utf8"));
    // Ya no se esconde con visibility (el layout no salta y se ve dónde termina).
    expect(css).not.toMatch(/\.arrow:disabled/);
    const off = css.match(/\.arrow\[aria-disabled="true"\][^{]*\{([^}]*)\}/);
    expect(off?.[1]).toMatch(/opacity:\s*0?\.\d+/);
    expect(off?.[1]).toMatch(/cursor:\s*default/);
    // El hover/active con escala no aplica a la apagada.
    expect(css).toMatch(/\.arrow:not\(\[hidden\]\):not\(\[aria-disabled="true"\]\):hover/);
    expect(css).not.toMatch(/\.arrow:not\(\[hidden\]\):hover/);
    // La transición de opacidad vive bajo no-preference (con reduced motion el cambio es instantáneo): [EJ-GAL3] lo
    // fija para todo el archivo; acá se pide que exista.
    const np = css.slice(css.indexOf("@media (prefers-reduced-motion: no-preference)"));
    expect(np).toMatch(/\.arrow:not\(\[hidden\]\)\s*\{[^}]*transition:[^}]*opacity/);
  });
});
