/**
 * [GA-INT5-*] Integrador de la corrida 5 de GA (INT-5, 21-nov): lo que cerró de WEB-Z sin sesión propia.
 *
 *  - [GA-INT5-1] El margen lateral del sitio de la marca es un token (`--k-gutter-x` en globals.css) y ninguna hoja lo
 *    vuelve a escribir a mano: antes iba `clamp(16px, 4.2vw, 64px)` repetido en una docena de reglas de seis hojas.
 *  - [GA-INT5-2] `@property --a` registrada (número, hereda, 305) con su respaldo en `:root`, y los dos cierres que
 *    dibujan el Sello C (A1) la animan SOLO bajo `prefers-reduced-motion: no-preference`: el reposo es la C entera.
 *  - [GA-INT5-3] El kit común (`components/marketing/kit/`): las cuatro familias de páginas importan de ahí `cx` y los
 *    íconos, y nadie vuelve a declarar su propio `cx` ni su copia de los patrones.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const ROOT = process.cwd();
const read = (f: string) => readFileSync(join(ROOT, f), "utf8");
const walk = (dir: string): string[] =>
  readdirSync(join(ROOT, dir)).flatMap((n) => {
    const p = join(ROOT, dir, n);
    return statSync(p).isDirectory() ? walk(relative(ROOT, p)) : [relative(ROOT, p).split(sep).join("/")];
  });
const noCssComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");
const GLOBALS = read("app/globals.css");

describe("[GA-INT5-1] margen lateral como token", () => {
  it("globals.css define `--k-gutter-x` con el valor del kit", () => {
    expect(GLOBALS).toMatch(/--k-gutter-x:\s*clamp\(16px, 4\.2vw, 64px\);/);
  });

  it("ninguna hoja de components/ escribe el margen a mano", () => {
    const css = [...walk("components"), ...walk("app")].filter((f) => f.endsWith(".css") && f !== "app/globals.css");
    const hits = css.filter((f) => /clamp\(16px,\s*4\.2vw,\s*64px\)/.test(noCssComments(read(f))));
    expect(hits).toEqual([]);
    // Y las páginas del sitio de la marca lo usan (sin falso verde).
    const users = css.filter((f) => f.startsWith("components/marketing/") && read(f).includes("var(--k-gutter-x)"));
    expect(users.length).toBeGreaterThanOrEqual(6);
  });
});

describe("[GA-INT5-2] `@property --a` y el Sello C que se dibuja (A1)", () => {
  it("registrada como número que hereda, inicial 305, con el respaldo en :root", () => {
    expect(GLOBALS).toMatch(/@property --a \{ syntax: "<number>"; inherits: true; initial-value: 305; \}/);
    expect(GLOBALS).toMatch(/:root \{[^}]*--a: 305;/);
  });

  for (const f of ["components/marketing/segments/kit.module.css", "components/marketing/features/features.module.css"]) {
    it(`${f}: la C se dibuja con --a y la animación vive solo con movimiento`, () => {
      const css = noCssComments(read(f));
      expect(css).toMatch(/\.endLogoC \{\s*stroke-dasharray: 52\.36 200;\s*stroke-dashoffset: max\(0px, calc\(54\.36px - var\(--a\) \* 0\.20944px\)\);/);
      expect(css).toMatch(/@keyframes endPen \{[\s\S]*?100% \{\s*--a: 305;/);
      // Toda regla que pone `animation: endPen` está dentro del bloque de movimiento permitido.
      const motion = css.match(/@media \(prefers-reduced-motion: no-preference\) \{([\s\S]*?)\n\}/g) ?? [];
      const inMotion = motion.join("\n");
      expect(inMotion).toMatch(/animation: endPen 1\.6s var\(--e-trazo\) 0\.3s both paused;/);
      expect(motion.reduce((rest, block) => rest.replace(block, ""), css)).not.toMatch(/animation:\s*endPen/);
      // Con 305 (reposo) el trazo está entero: 54.36 − 305 × 0.20944 < 0.
      expect(54.36 - 305 * 0.20944).toBeLessThan(0);
    });
  }
});

describe("[GA-INT5-3] kit común del sitio de la marca", () => {
  it("las cuatro familias importan el kit y ninguna declara su propio `cx`", () => {
    const families = ["features", "home", "segments", "pricing"];
    for (const fam of families) {
      const files = walk(`components/marketing/${fam}`).filter((f) => /\.tsx?$/.test(f));
      expect(files.some((f) => read(f).includes("@/components/marketing/kit/")), fam).toBe(true);
      for (const f of files) expect(read(f), f).not.toMatch(/const cx = \(\.\.\.parts/);
    }
  });

  it("los patrones viven una sola vez en el kit (home, segmentos y seguridad los importan de ahí)", () => {
    expect(walk("components/marketing/segments").some((f) => f.includes("patterns"))).toBe(false);
    for (const f of ["components/marketing/home/hero.tsx", "components/marketing/home/security.tsx", "components/marketing/security/security-page.tsx", "components/marketing/segments/kit.tsx"])
      expect(read(f), f).toContain('from "@/components/marketing/kit/patterns"');
  });
});
