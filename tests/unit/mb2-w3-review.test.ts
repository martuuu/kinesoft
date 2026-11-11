/**
 * [MB2-W3 revisor] Regresiones de accesibilidad del radio de Configuración en tablet y celular (M1/M2), sobre el CSS
 * real pasado por el plugin de tier real (el que corre en el build).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import postcss from "postcss";

const ROOT = process.cwd();
const require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-var-requires
const uiTier = require(join(ROOT, "scripts/postcss-ui-tier.cjs")) as postcss.PluginCreator<unknown>;
const rel = "components/configuracion/configuracion.module.css";
const out = postcss([uiTier()]).process(readFileSync(join(ROOT, rel), "utf8"), { from: join(ROOT, rel) }).css;

describe("[MB2-W3-R] radio de Configuración en tablet y celular", () => {
  it("[MB2-W3-R1] con forced-colors vuelve el radio nativo, en la copia natural y en la forzada", () => {
    const blocks = out.split("@media (forced-colors: active)").slice(1).map((b) => b.slice(0, b.indexOf("}") + 1));
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatch(/\.page input\[type="radio"\]\s*\{[^}]*appearance: auto;[^}]*background: none;/);
    expect(blocks[1]).toMatch(/:where\(html\[data-ui-tier="tablet"\]\) \.page input\[type="radio"\]\s*\{[^}]*appearance: auto;/);
  });

  it("[MB2-W3-R2] el aro de foco usa --sky-700 (contraste), nunca --sky-300", () => {
    const focus = out.match(/input\[type="radio"\][^{]*:focus-visible\s*\{[^}]*\}/g) ?? [];
    expect(focus.length).toBeGreaterThanOrEqual(2);
    for (const r of focus) expect(r).not.toContain("--sky-300");
    expect(focus.join("\n")).toContain("var(--sky-700) 11.5px 13.5px");
  });
});
