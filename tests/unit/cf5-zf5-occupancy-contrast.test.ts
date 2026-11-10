/**
 * [CF5-ZF5-8] Hallazgo 70: contraste AA del mapa de calor de Agenda → Ocupación en las 5 paletas, con el mismo método
 * que el Mes ([CF5-MES41f]). Lee los tokens de `app/globals.css` y los overrides `:global([data-palette=…])` de
 * `occupancy.module.css`: si alguien cambia un tono de paleta o saca un override, el par texto/fondo que deja de pasar
 * sale en el mensaje.
 *
 * Qué se mide (texto ≥ 4,5:1):
 *   - niveles 1..5 de la tabla (`.table td`, navy-900) y de la lista de mobile (`.day li.lN`, que ahora también va en
 *     navy-900: antes era navy-700 y no llegaba sobre --sky-500 ni en la paleta base);
 *   - «en el tope» (`.cap`: --sky-700 con texto blanco).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const css = src("app/globals.css");
const mod = src("components/agenda/occupancy/occupancy.module.css");

const block = (sel: string) => {
  const at = css.indexOf(sel);
  return at < 0 ? "" : css.slice(at, css.indexOf("}", at));
};
const tok = (b: string, name: string) => new RegExp(`${name}:\\s*(#[0-9a-f]{6})`, "i").exec(b)?.[1] ?? null;
const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const f = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const contrast = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
const esc = (s: string) => s.replace(/[[\]().*+?^$|\\]/g, "\\$&");

describe("[CF5-ZF5-8] Ocupación: contraste AA de los niveles en las 5 paletas (hallazgo 70)", () => {
  const root = block(":root {");
  const navy900 = tok(root, "--navy-900")!;

  it("la lista de mobile escribe en navy-900 sobre los niveles (no navy-700)", () => {
    expect(mod).toMatch(/\.day li\.l1,\s*\.day li\.l2,\s*\.day li\.l3,\s*\.day li\.l4,\s*\.day li\.l5 \{ color: var\(--navy-900\); \}/);
    expect(mod).toMatch(/\.table td \{[^}]*color: var\(--navy-900\);/);
  });

  it("niveles 1..5 y «en el tope» ≥ 4,5:1 en base, mint, coral, violet y tmp", () => {
    const rows: string[] = [];
    for (const palette of [null, "mint", "coral", "violet", "tmp"]) {
      const b = palette ? block(`[data-palette="${palette}"] {`) : root;
      const pal = palette ? esc(`:global([data-palette="${palette}"]) `) : "^$";
      for (let n = 1; n <= 5; n++) {
        const bgOverride = new RegExp(`${pal}\\.l${n} \\{ background: (#[0-9a-f]{6}); \\}`, "im").exec(mod)?.[1];
        const whiteText = palette ? new RegExp(`${pal}\\.l${n},\\s*${pal}\\.day li\\.l${n} \\{ color: #fff; \\}`).test(mod) : false;
        const bg = bgOverride ?? tok(b, `--sky-${n}00`) ?? tok(root, `--sky-${n}00`)!;
        const fg = whiteText ? "#ffffff" : navy900;
        const c = contrast(bg, fg);
        rows.push(`${palette ?? "base"} l${n} ${bg}/${fg} ${c.toFixed(2)}`);
        expect(c, rows.join("\n")).toBeGreaterThanOrEqual(4.5);
      }
      const cap = tok(b, "--sky-700") ?? tok(root, "--sky-700")!;
      const c = contrast(cap, "#ffffff");
      rows.push(`${palette ?? "base"} tope ${cap}/#fff ${c.toFixed(2)}`);
      expect(c, rows.join("\n")).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("mismos literales que el Mes (una sola fuente de tono por paleta)", () => {
    const mes = src("components/agenda/views/month-view.module.css");
    expect(mes).toMatch(/:global\(\[data-palette="violet"\]\) \.cell\.l4,[^{]*\{\s*background-color: #937ae4;/);
    expect(mes).toMatch(/:global\(\[data-palette="coral"\]\) \.cell\.l5,[^{]*\{\s*background-color: #d1794d;/);
    expect(mod).toContain(':global([data-palette="violet"]) .l4 { background: #937ae4; }');
    expect(mod).toContain(':global([data-palette="coral"]) .l5 { background: #d1794d; }');
  });
});
