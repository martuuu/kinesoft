/**
 * MB2-SPIKE (§33 Ola 0, C-MB2-TIER): plugin de PostCSS `scripts/postcss-ui-tier.cjs`.
 *
 * Testea el símbolo real que corre en el build: el mismo módulo que `postcss.config.js` referencia como string y que
 * Next 14.2 resuelve con `require.resolve(name, { paths: [dir] })`
 * (`node_modules/next/dist/build/webpack/config/blocks/css/plugins.js`, `loadPlugin`). El caso de CSS Modules pasa la
 * salida por los mismos plugins que aplica el `css-loader` de Next en modo `pure`
 * (`next/dist/build/webpack/loaders/css-loader/src/utils.js`, `getModulesPlugins`), en el mismo orden: el
 * `postcss-loader` (nuestro plugin) corre ANTES que el `css-loader` (los loaders de webpack van de derecha a izquierda).
 */
import { createRequire } from "node:module";
import path from "node:path";
import postcss from "postcss";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");

// Mismo algoritmo de resolución que `loadPlugin` de Next 14.2 con el nombre tal cual va en `postcss.config.js`.
const PLUGIN_SPEC = "./scripts/postcss-ui-tier.cjs";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const uiTier = require(require.resolve(PLUGIN_SPEC, { paths: [ROOT] })) as postcss.PluginCreator<unknown>;

const run = (css: string, from = "/virtual/test.css") => postcss([uiTier()]).process(css, { from }).css;
const runAsync = (css: string, from = "/virtual/test.css") => postcss([uiTier()]).process(css, { from }).async();
// Normaliza espacios para comparar estructura sin depender del formato exacto de la salida.
const squash = (s: string) => s.replace(/\s+/g, " ").replace(/\s*([{}:;,])\s*/g, "$1").trim();

const T = '[data-ui-tier="tablet"]';

describe("[MB2-SPIKE] expansiones de los custom media --k-*", () => {
  it("[MB2-SPIKE1] --k-tablet-down: ≤1023 natural + copia forzada ≥1024 con :where(html[tier])", () => {
    const out = run("@media (--k-tablet-down) { .a { color: red; } }");
    expect(squash(out)).toBe(
      squash(
        `@media (max-width:1023px) { .a { color: red; } }
         @media (min-width:1024px) { :where(html${T}) .a { color: red; } }`,
      ),
    );
  });

  it("[MB2-SPIKE2] --k-tablet: 768-1023 natural + copia forzada ≥1024", () => {
    const out = run("@media (--k-tablet) { .a { color: red; } }");
    expect(squash(out)).toBe(
      squash(
        `@media (min-width:768px) and (max-width:1023px) { .a { color: red; } }
         @media (min-width:1024px) { :where(html${T}) .a { color: red; } }`,
      ),
    );
  });

  it("[MB2-SPIKE3] --k-desktop: ≥1024 solo sin el atributo", () => {
    const out = run("@media (--k-desktop) { .a { color: red; } }");
    expect(squash(out)).toBe(squash(`@media (min-width:1024px) { :where(html:not(${T})) .a { color: red; } }`));
  });

  it("[MB2-SPIKE4] html / :root reciben el atributo en el mismo compuesto (sin `html html`)", () => {
    const out = run(
      `@media (--k-tablet-down) {
        html { --k-topbar-h: 0px; }
        :root { --x: 1; }
        html[data-k-drawer-open] .k-toaster { left: 16px; }
        :root:has(.k-fab) main { padding: 0; }
      }
      @media (--k-desktop) { html .b { color: red; } }`,
    );
    expect(out).toContain(`html:where(${T}) {`);
    expect(out).toContain(`:root:where(${T}) {`);
    expect(out).toContain(`html:where(${T})[data-k-drawer-open] .k-toaster`);
    expect(out).toContain(`:root:where(${T}):has(.k-fab) main`);
    expect(out).toContain(`html:where(:not(${T})) .b`);
    expect(out).not.toMatch(/html\S*\)\s+html/);
    expect(out).not.toMatch(/\)\s+:root/);
  });

  it("[MB2-SPIKE5] la especificidad no cambia: lo agregado va siempre dentro de :where()", () => {
    const out = run("@media (--k-tablet) { .a .b, html .c, #d { color: red; } }");
    const forced = out.slice(out.indexOf("min-width:1024px"));
    // Todo lo que el plugin agrega (atributo, html, :not) vive dentro de un :where(...).
    const stripped = forced.replace(/:where\((?:[^()]|\([^()]*\))*\)/g, "");
    expect(stripped).not.toContain("data-ui-tier");
    expect(squash(stripped)).toContain(squash(".a .b, html .c, #d"));
  });

  it("[MB2-SPIKE6] listas con coma: cada selector por separado, conservando :global/:local", () => {
    const out = run(
      `@media (--k-tablet-down) {
        .a, :global(.k-btn) .b,
        :local(.c) { color: red; }
      }`,
    );
    const forced = out.slice(out.indexOf("min-width:1024px"));
    expect(forced).toContain(`:where(html${T}) .a`);
    expect(forced).toContain(`:where(html${T}) :global(.k-btn) .b`);
    expect(forced).toContain(`:where(html${T}) :local(.c)`);
    expect(forced.match(/:where\(html/g)).toHaveLength(3);
  });

  it("[MB2-SPIKE7] :global(html) y :global bare: el atributo va al compuesto de html", () => {
    const out = run(
      `@media (--k-tablet-down) {
        :global(html) .a { color: red; }
        :global html .b { color: red; }
        :global .c { color: red; }
      }`,
    );
    const forced = out.slice(out.indexOf("min-width:1024px"));
    expect(forced).toContain(`:global(html):where(${T}) .a`);
    expect(forced).toContain(`:global html:where(${T}) .b`);
    expect(forced).toContain(`:where(html${T}) :global .c`);
  });

  it("[MB2-SPIKE8] @supports y @media anidados se conservan; la copia forzada envuelve igual", () => {
    const out = run(
      `@media (--k-tablet) {
        @supports (display: grid) { .g { display: grid; } }
        @media (prefers-reduced-motion: reduce) { .m { transition: none; } }
        .a { color: red; }
      }`,
    );
    expect(squash(out)).toBe(
      squash(
        `@media (min-width:768px) and (max-width:1023px) {
          @supports (display: grid) { .g { display: grid; } }
          @media (prefers-reduced-motion: reduce) { .m { transition: none; } }
          .a { color: red; }
        }
        @media (min-width:1024px) {
          @supports (display: grid) { :where(html${T}) .g { display: grid; } }
          @media (prefers-reduced-motion: reduce) { :where(html${T}) .m { transition: none; } }
          :where(html${T}) .a { color: red; }
        }`,
      ),
    );
  });

  it("[MB2-SPIKE9] un custom media adentro de @supports/@media se expande en su lugar", () => {
    const out = run("@supports (display: grid) { @media (--k-desktop) { .a { color: red; } } }");
    expect(squash(out)).toBe(
      squash(`@supports (display: grid) { @media (min-width:1024px) { :where(html:not(${T})) .a { color: red; } } }`),
    );
  });

  it("[MB2-SPIKE10] las reglas de teléfono y el resto del archivo no se tocan", () => {
    const phone = "@media (max-width: 767px) {\n  .p { color: blue; }\n}\n";
    const out = run(`${phone}@media (--k-tablet) { .a { color: red; } }\n.z{}`);
    expect(out.startsWith(phone)).toBe(true);
    expect(out.endsWith("\n.z{}")).toBe(true);
    expect(out).toContain(`:where(html${T}) .a`);
  });
});

describe("[MB2-SPIKE] errores que rompen el build", () => {
  const cases: Array<[string, string, RegExp]> = [
    ["[MB2-SPIKE11] combinado con and", "@media (--k-tablet) and (orientation: landscape) { .a{} }", /no se combina/],
    ["[MB2-SPIKE12] combinado con screen", "@media screen and (--k-tablet) { .a{} }", /no se combina/],
    ["[MB2-SPIKE13] en una lista de queries", "@media (--k-tablet), print { .a{} }", /no se combina/],
    ["[MB2-SPIKE14] con not", "@media not (--k-desktop) { .a{} }", /no se combina/],
    ["[MB2-SPIKE15] --k-* desconocido", "@media (--k-phone) { .a{} }", /desconocido.*--k-phone/],
    ["[MB2-SPIKE16] @keyframes adentro", "@media (--k-tablet) { @keyframes x { to { opacity: 1; } } }", /@keyframes/],
    ["[MB2-SPIKE17] @font-face adentro", "@media (--k-tablet) { @font-face { font-family: x; } }", /@font-face/],
    ["[MB2-SPIKE18] otro at-rule de bloque (@layer)", "@media (--k-tablet) { @layer base { .a{} } }", /@layer/],
    ["[MB2-SPIKE19] anidado en otro --k-*", "@media (--k-tablet) { @media (--k-desktop) { .a{} } }", /anida/],
    ["[MB2-SPIKE20] anidado en una regla (CSS nesting)", ".a { @media (--k-tablet) { color: red; } }", /regla/],
    ["[MB2-SPIKE21] declaración suelta", "@media (--k-tablet) { color: red; }", /declaraci/],
    [
      "[MB2-SPIKE22] atributo de <html> sin html/:root",
      '@media (--k-tablet) { [data-palette="violet"] .a { color: red; } }',
      /data-palette/,
    ],
    [
      "[MB2-SPIKE23] :global con atributo de <html>",
      '@media (--k-tablet) { :global([data-palette="coral"]) .l5 { color: red; } }',
      /data-palette/,
    ],
    ["[MB2-SPIKE24] :global(html .x) con combinador", "@media (--k-tablet) { :global(html .x) .a { color: red; } }", /:global/],
  ];
  for (const [name, css, msg] of cases) {
    it(name, async () => {
      const err = await runAsync(css).then(
        () => null,
        (e: unknown) => e as { name?: string; message?: string; plugin?: string; line?: number },
      );
      expect(err).not.toBeNull();
      expect(err?.name).toBe("CssSyntaxError");
      expect(err?.plugin).toBe("postcss-ui-tier");
      expect(err?.message).toMatch(msg);
      expect(err?.line).toBeGreaterThan(0);
    });
  }
});

describe("[MB2-SPIKE] identidad e idempotencia", () => {
  // Estas dos valen desde el stub no-op (no hay bug que dar vuelta): son el contrato de «no tocar nada» del spike.
  it("[MB2-SPIKE25] sin custom media --k-* la salida es byte a byte idéntica (aunque use var(--k-*))", () => {
    const css = `/* c */\n:root{--k-topbar-h:56px}\n@media (max-width:767px){ .a { padding: var(--k-topbar-h) } }\n@media (--x-other) { .b{} }\n  .c  ,  .d{color:red}  \n`;
    expect(run(css)).toBe(css);
  });

  it("[MB2-SPIKE26] idempotente: correrlo dos veces no duplica", () => {
    const css = "@media (--k-tablet-down) { html { --x: 1; } .a { color: red; } }";
    const once = run(css);
    expect(run(once)).toBe(once);
    const twice = postcss([uiTier(), uiTier()]).process(css, { from: undefined }).css;
    expect(twice).toBe(once);
  });
});

describe("[MB2-SPIKE] CSS Modules (pipeline del css-loader de Next, modo pure)", () => {
  // Los mismos plugins y opciones que `getModulesPlugins` del css-loader de Next 14.2 (copiado de
  // `next/dist/build/webpack/loaders/css-loader/src/utils.js`): values → local-by-default({mode}) → extract-imports →
  // scope({generateScopedName}).
  const values = require("next/dist/compiled/postcss-modules-values");
  const localByDefault = require("next/dist/compiled/postcss-modules-local-by-default");
  const extractImports = require("next/dist/compiled/postcss-modules-extract-imports");
  const scope = require("next/dist/compiled/postcss-modules-scope");
  const modulesPipeline = () => [
    values,
    localByDefault({ mode: "pure" }),
    extractImports(),
    scope({ generateScopedName: (name: string) => `x_${name}__h` }),
  ];
  const compile = (css: string, withTier: boolean) =>
    postcss([...(withTier ? [uiTier()] : []), ...modulesPipeline()]).process(css, { from: "/virtual/a.module.css" })
      .css;

  it("[MB2-SPIKE27] la salida expandida pasa por local-by-default en modo pure y se hashea igual", () => {
    const css = `.card { padding: 8px; }
@media (--k-tablet-down) {
  .card, .row > .cell { padding: 4px; }
  html[data-k-drawer-open] .card { left: 0; }
  :global(.k-btn) .card { min-height: 44px; }
  :global(html) .row { gap: 0; }
  @supports (display: grid) { .grid { display: grid; } }
}
@media (--k-desktop) { .card:hover { color: red; } }`;
    const out = compile(css, true);
    expect(out).not.toContain(":global");
    expect(out).not.toContain(":local");
    expect(out).toContain(`:where(html${T}) .x_card__h, :where(html${T}) .x_row__h > .x_cell__h`);
    expect(out).toContain(`html:where(${T})[data-k-drawer-open] .x_card__h`);
    expect(out).toContain(`:where(html${T}) .k-btn .x_card__h`);
    expect(out).toContain(`html:where(${T}) .x_row__h`);
    expect(out).toContain(`:where(html${T}) .x_grid__h`);
    expect(out).toContain(`:where(html:not(${T})) .x_card__h:hover`);
    // El atributo y `html` no son clases: no se hashean.
    expect(out).not.toMatch(/x_html|x_data-ui-tier|x_where/);
  });

  it("[MB2-SPIKE28] sin custom media, el módulo compila idéntico con y sin el plugin", () => {
    const css = `.a { color: red; }\n:global(.k-btn) .a { gap: 1px; }\n@media (max-width: 767px) { .a { color: blue; } }\n`;
    expect(compile(css, true)).toBe(compile(css, false));
  });
});

describe("[MB2-SPIKE] cableado en postcss.config.js (como lo carga Next 14.2)", () => {
  it("[MB2-SPIKE29] getPostCssPlugins de Next resuelve el plugin como PRIMERO, antes de tailwind y autoprefixer", async () => {
    // El mismo cargador que usa `next build` (`findConfig` + `loadPlugin` con `require.resolve(name, {paths:[dir]})`).
    const { getPostCssPlugins } = require("next/dist/build/webpack/config/blocks/css/plugins.js");
    const plugins: postcss.AcceptedPlugin[] = await getPostCssPlugins(ROOT, undefined);
    expect(plugins).toHaveLength(3);
    const config = require(path.join(ROOT, "postcss.config.js"));
    expect(Object.keys(config.plugins)).toEqual([PLUGIN_SPEC, "tailwindcss", "autoprefixer"]);
    const out = (await postcss([plugins[0]]).process("@media (--k-desktop) { .a { color: red; } }", { from: undefined }))
      .css;
    expect(squash(out)).toBe(squash(`@media (min-width:1024px) { :where(html:not(${T})) .a { color: red; } }`));
  });
});
