import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import postcss from "postcss";
import { describe, expect, it } from "vitest";

/**
 * [MB2-ZF2] CSS del cierre de MB2 pasado por el plugin REAL de tier (`scripts/postcss-ui-tier.cjs`, el mismo que corre
 * el build): las reglas `@media (--k-tablet-down)` tienen que salir en la copia natural (< 1024) Y en la forzada
 * (≥ 1024 con `html[data-ui-tier="tablet"]`). Lo medido en vivo (áreas de 44, fecha de la ficha, pestaña centrada) va
 * en el reporte de la sesión, con Playwright sobre un build aislado.
 */
const ROOT = process.cwd();
const req = createRequire(import.meta.url);
const uiTier = req(req.resolve("./scripts/postcss-ui-tier.cjs", { paths: [ROOT] })) as postcss.PluginCreator<unknown>;
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const raw = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const tiered = (rel: string) => strip(postcss([uiTier()]).process(raw(rel), { from: join(ROOT, rel) }).css);
const flat = (s: string) => s.replace(/\s+/g, " ").trim();

const NATURAL_DOWN = "(max-width:1023px)";
const FORCED = '(min-width:1024px)';
const FORCED_PREFIX = ':where(html[data-ui-tier="tablet"])';

/** Cuerpos de todos los `@media <query> { … }` (llaves balanceadas), juntos y en una línea. */
function blocks(css: string, query: string): string {
  const out: string[] = [];
  let from = 0;
  for (;;) {
    const at = css.indexOf(`@media ${query}`, from);
    if (at < 0) break;
    const open = css.indexOf("{", at);
    let depth = 1;
    let i = open + 1;
    while (depth > 0 && i < css.length) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}") depth--;
      i++;
    }
    out.push(css.slice(open + 1, i - 1));
    from = i;
  }
  return flat(out.join("\n"));
}

describe("[MB2-ZF2] ZA-M4 · /sala a 44 en tablet natural y forzado", () => {
  const css = tiered("components/sala/sala.module.css");
  it("[MB2-ZF2-5] `.tap44.tap44 { min-height: 44px }` en < 1024 y en ≥ 1024 forzado; nada fuera de tablet", () => {
    expect(blocks(css, NATURAL_DOWN)).toMatch(/(^|\s)\.tap44\.tap44 \{ min-height: 44px; \}/);
    expect(blocks(css, FORCED)).toContain(`${FORCED_PREFIX} .tap44.tap44 { min-height: 44px; }`);
    // Teléfono incluido (< 768 ya lo tenía el string; acá queda igual) y nada en escritorio sin el modo.
    expect(css).not.toMatch(/:not\(\[data-ui-tier/);
  });

  it("[MB2-ZF2-6] los cuatro controles del string llevan la clase (Llegó/Pasar, segmentado, «n más tarde», vacío)", () => {
    const uses: Array<[string, RegExp]> = [
      ["components/sala/sala-card.tsx", /className=\{`sala-btn \$\{salaStyles\.tap44\}`\}/],
      ["components/sala/sala-header.tsx", /className=\{`sala-seg-btn \$\{salaStyles\.tap44\}`\}/],
      ["components/sala/sala-column.tsx", /className=\{`sala-later \$\{salaStyles\.tap44\}`\}/],
      ["components/sala/sala-board-face.tsx", /sala-empty-btn \$\{salaStyles\.tap44\}/g],
    ];
    for (const [file, re] of uses) {
      const src = raw(file);
      expect(src, file).toMatch(/import salaStyles from "\.\/sala\.module\.css";/);
      expect(src.match(re)?.length ?? 0, file).toBeGreaterThanOrEqual(1);
    }
    // Los dos botones del estado vacío («Ir a la agenda» y «Nuevo turno»).
    expect(raw("components/sala/sala-board-face.tsx").match(/sala-empty-btn \$\{salaStyles\.tap44\}/g)).toHaveLength(2);
    // Ningún `sala-btn`/`sala-seg-btn`/`sala-later`/`sala-empty-btn` quedó sin la clase.
    for (const file of ["sala-card.tsx", "sala-header.tsx", "sala-column.tsx", "sala-board-face.tsx"]) {
      expect(raw(`components/sala/${file}`), file).not.toMatch(/className="[^"]*\bsala-(btn|seg-btn|later|empty-btn)\b[^"]*"/);
    }
  });
});

describe("[MB2-ZF2] fila 41 · barra de TipTap a 44 en tablet aunque el puntero sea fino", () => {
  const css = tiered("components/hc/editor/hc-editor.module.css");
  it("[MB2-ZF2-7] `.btn` 44×44 mín. en < 1024 y en el forzado (además de `pointer: coarse`)", () => {
    expect(blocks(css, NATURAL_DOWN)).toMatch(/(^|\s)\.btn \{ min-width: 44px; height: 44px; \}/);
    expect(blocks(css, FORCED)).toContain(`${FORCED_PREFIX} .btn { min-width: 44px; height: 44px; }`);
    expect(blocks(css, "(pointer: coarse)")).toMatch(/\.btn \{ min-width: 44px; height: 44px; \}/);
  });
});

describe("[MB2-ZF2] fila 42 · «Cerrar» del Drawer y «Editar» de la nota con área de 44", () => {
  it("[MB2-ZF2-8] la X lateral crece 6 por lado (32 → 44) desde 640, también en escritorio; < 640 no (ya mide 44)", () => {
    const css = flat(strip(raw("components/ui/drawer.module.css")));
    expect(css).toMatch(/@media \(min-width: 640px\) \{ \.close::after \{ content: ""; position: absolute; inset: -6px; \} \}/);
    expect(css).not.toMatch(/--k-/); // vale con y sin el modo tablet
    const drawer = raw("components/ui/drawer.tsx");
    expect(drawer).toMatch(/className=\{`k-drawer-close \$\{drawerStyles\.close\}`\}/);
    // La X lateral es absoluta desde 640 (ancla su pseudo) y `static` abajo: la regla de globals que lo apaga < 640 sigue.
    const g = raw("app/globals.css");
    expect(flat(/\.k-drawer-close \{[^}]*\}/.exec(g)?.[0] ?? "")).toMatch(/position: absolute; .*width: 32px; height: 32px;/);
  });

  it("[MB2-ZF2-9] «Editar» de la nota lleva `.k-hit44` (el `.k-btn` base mide 42)", () => {
    expect(raw("components/clinical-notes/note-card.tsx")).toMatch(
      /<Button type="button" variant="ghost" className="k-hit44" onClick=\{\(\) => setEditor\("edit"\)\}>/
    );
  });
});

describe("[MB2-ZF2] fila 52 · Configuración: el 44 con !important no pisa las cards de 64 de Profesionales", () => {
  const css = blocks(tiered("components/configuracion/configuracion.module.css"), NATURAL_DOWN);
  it("[MB2-ZF2-10] el selector del `!important` excluye el mínimo inline de 64 (SSR y cliente)", () => {
    const rule = /([^{}]+)\{ min-height: 44px !important; \}/.exec(css)?.[1] ?? "";
    const buttonSel = rule.split(",").map((x) => x.trim()).find((x) => x.startsWith(".page button"));
    expect(buttonSel).toBe(
      '.page button:not([role="switch"]):not([role="radio"]):not([style*="min-height:64px"]):not([style*="min-height: 64px"])'
    );
    // Y la card sigue teniendo su 64 inline (si cambia, esta exclusión deja de servir).
    expect(raw("components/configuracion/panels/practitioners/practitioner-panel.tsx")).toMatch(/minHeight: 64,/);
  });
});

describe("[MB2-ZF2] ZB-M3 · fecha de la ficha en el composer inline a 1024 de escritorio", () => {
  const css = tiered("components/patients/profile/views/evoluciones-view.module.css");
  const DESK = ':where(html:not([data-ui-tier="tablet"]))';
  it("[MB2-ZF2-11] cede el chip del turno (minmax(0,1fr)) y la fecha tiene piso de 260; < 1280 en dos filas", () => {
    const desk = blocks(css, "(min-width:1024px)");
    expect(desk).toContain(
      `${DESK} .composerInline :global(.k-ficha-meta) { grid-template-columns: auto minmax(0, 1fr) minmax(260px, max-content);`
    );
    expect(desk).not.toMatch(/grid-template-columns: auto auto minmax\(0, 1fr\)/);
    const narrow = blocks(css, "(max-width: 1279.98px)");
    expect(narrow).toContain(`${DESK} .composerInline :global(.k-ficha-meta) { grid-template-columns: minmax(0, 1fr) minmax(260px, max-content);`);
    expect(narrow).toContain(`${DESK} .composerInline :global(.k-ficha-meta) > :first-child { grid-column: 1 / -1; }`);
  });
});

describe("[MB2-ZF2] fila 57 · Plataforma: la flecha de «Ver usuario» y «Ver toda la actividad» es un ícono oculto", () => {
  it("[MB2-ZF2-19] sin «→» de texto en el nombre del link; ícono dentro de `aria-hidden`", () => {
    for (const file of ["components/plataforma/health/health-board.tsx", "components/plataforma/tenants/tenant-detail.tsx"]) {
      const s = raw(file);
      expect(s, file).not.toMatch(/\{action\.label\} →|Ver toda la actividad →/);
      expect(s, file).toMatch(/<span aria-hidden="true" style=\{\{ display: "inline-flex" \}\}>\s*<IconArrow size=\{12\} \/>\s*<\/span>/);
    }
  });
});
