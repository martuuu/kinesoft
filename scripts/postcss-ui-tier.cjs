/**
 * MB2 (§33, C-MB2-TIER): custom media `--k-tablet-down` / `--k-tablet` / `--k-desktop` → media queries reales + copia
 * «forzada» para el modo tablet por dispositivo (`<html data-ui-tier="tablet">`).
 *
 * El problema: una notebook chica (1280-1366 px, puntero fino) entra por ancho en el diseño desktop, pero a la
 * Secretaría le sirve más el tablet (riel de 64 px, sin topbar, toolbar de una fila). Ese modo lo elige cada
 * dispositivo (cookie `ks_ui`), así que el CSS tiene que aplicar las reglas de tablet en dos casos: viewport
 * 768-1023 (natural) O viewport ≥ 1024 con el atributo puesto (forzado). Una media query no puede preguntar por un
 * atributo del DOM, y `@custom-media` (postcss-preset-env) solo renombra queries: ninguna de las dos expresa ese «o».
 * Por eso este plugin duplica el bloque: la copia natural va con su media query y la forzada con `(min-width:1024px)`
 * más un `:where(html[data-ui-tier="tablet"])` delante de cada selector.
 *
 * Por qué no con JS (`matchMedia` / `useUiTier()` decidiendo markup): el server no sabe el ancho ni el modo, así que
 * el primer render saldría en desktop y saltaría al hidratar (el «salto de chrome» de hoy), además de un mismatch de
 * hidratación. Con CSS el primer paint ya es el correcto; `useUiTier()` queda solo para comportamiento, nunca markup.
 *
 * Por qué cookie + atributo y no el root layout: leer `cookies()` en `app/layout.tsx` haría dinámicas TODAS las
 * páginas públicas (landing, turnero, sede, portal) que hoy son estáticas o cacheables. El atributo lo pone el
 * `bootScript` inline de `app/(app)/layout.tsx` antes de pintar (como ya hace con `data-palette`); y es por dispositivo,
 * no `UserPreferences`, porque la misma Secretaría usa la notebook del mostrador y el teléfono.
 *
 * Por qué `:where()`: tiene especificidad 0, así que la copia forzada compite exactamente igual que la natural contra
 * el resto del CSS (mismo orden de fuente, misma especificidad). Con `html[data-ui-tier] .x` a secas la copia forzada
 * le ganaría a reglas posteriores que en el modo natural le ganan a ella, y el tablet forzado se vería distinto del
 * natural.
 *
 * Por qué primer plugin (como string en `postcss.config.js`; Next 14.2 lo resuelve con
 * `require.resolve(name, { paths: [dir] })`): corre antes que tailwind y autoprefixer, así el `@apply` y los prefijos
 * se aplican a las dos copias. Corre antes que el css-loader (CSS Modules): `html`, el atributo y `:where` no son
 * clases y no se hashean, y cada selector conserva la clase local que tenía (modo `pure` de Next).
 *
 * Por qué rompe el build en vez de dejar pasar: un `@media (--k-algo)` que nadie expande es una query inválida que el
 * browser descarta en silencio — las reglas desaparecen sin error. Todo lo que el plugin no sabe expandir bien
 * (combinaciones, nombres desconocidos, @keyframes duplicados, selectores que con el prefijo no matchean) es error.
 *
 * Garantías: sin ningún `@media (--k-*)` el archivo sale byte a byte idéntico (no se toca el AST); es idempotente (la
 * salida ya no tiene `--k-*`); las reglas de teléfono (`max-width:767px`) no se tocan.
 */
"use strict";

const selectorParser = require("postcss-selector-parser");

const PLUGIN = "postcss-ui-tier";
const ATTR = '[data-ui-tier="tablet"]';
const FORCED_MEDIA = "(min-width:1024px)";

// natural: la media query del modo por ancho; forced: cómo se marca la copia ≥ 1024 (null = no hay copia forzada).
const TIERS = {
  "--k-tablet-down": { natural: "(max-width:1023px)", forced: "tablet" },
  "--k-tablet": { natural: "(min-width:768px) and (max-width:1023px)", forced: "tablet" },
  // Desktop = ≥ 1024 SIN el atributo: una sola regla, «natural» ya es la condicionada.
  "--k-desktop": { natural: null, forced: "desktop" },
};

// Lo que se agrega al selector, siempre adentro de `:where()` (especificidad 0).
const PREFIX = { tablet: `:where(html${ATTR})`, desktop: `:where(html:not(${ATTR}))` };
const ON_ROOT = { tablet: `:where(${ATTR})`, desktop: `:where(:not(${ATTR}))` };

// Atributos que viven en `<html>` (bootScript, tweaks, drawer). Un selector que EMPIEZA con uno de ellos sin `html` ni
// `:root` apunta al propio `<html>`: con el prefijo descendiente `:where(html[…]) [data-palette]` no matchearía nunca
// en el modo forzado. No hay forma segura de adivinar (`[data-palette]` también va en divs del turnero y la sede), así
// que es error y se pide escribir `html[data-palette…]` / `:root[…]`.
const ROOT_ATTRS = /^data-(palette|waiting-cue|ui-tier|k-chrome|k-bnav|k-bnav-autohide|k-bnav-hidden|k-keyboard|k-drawer-open|k-toaster)$/;

const BLOCK_AT_RULES = new Set(["supports", "media", "container"]);
const CUSTOM_RE = /--k-/;
const SOLO_RE = /^\(\s*(--k-[A-Za-z0-9_-]+)\s*\)$/;

const fail = (node, msg) => node.error(`[ui-tier] ${msg}`, { plugin: PLUGIN });

const isTierMedia = (n) => n.type === "atrule" && n.name.toLowerCase() === "media" && CUSTOM_RE.test(n.params);
const isRootNode = (n) =>
  (n.type === "tag" && n.value.toLowerCase() === "html") || (n.type === "pseudo" && n.value.toLowerCase() === ":root");
const isModePseudo = (n) => n && n.type === "pseudo" && /^:(global|local)$/i.test(n.value);

function compoundOf(nodes, from) {
  const out = [];
  for (let i = from; i < nodes.length && nodes[i].type !== "combinator"; i++) out.push(nodes[i]);
  return out;
}

/**
 * Agrega el marcador del tier a UN selector (de una lista con coma). Devuelve nada: muta `sel`.
 * - Si el primer compuesto es `html` / `:root` (o `:global(html)`), el marcador va en ese compuesto (`html:where(…)`),
 *   nunca `:where(html…) html`, que no matchea.
 * - Si no, va como ancestro: `:where(html[…]) <selector>`.
 */
function markSelector(sel, mode, rule) {
  const nodes = sel.nodes;
  let start = 0;
  while (start < nodes.length && nodes[start].type === "comment") start++;
  // `:global .x` / `:global html .x` (modo bare de CSS Modules): el primer compuesto real es el que sigue.
  let compoundStart = start;
  if (isModePseudo(nodes[start]) && nodes[start].nodes.length === 0 && nodes[start + 1] && nodes[start + 1].type === "combinator") {
    compoundStart = start + 2;
  }
  const compound = compoundOf(nodes, compoundStart);

  let anchor = null; // nodo después del cual va `:where(<attr>)`
  let rootAttr = null;
  for (const n of compound) {
    if (isRootNode(n)) anchor = anchor || n;
    else if (n.type === "attribute" && ROOT_ATTRS.test(n.attribute)) rootAttr = rootAttr || n.attribute;
    else if (isModePseudo(n) && n.nodes.length > 0) {
      // `:global(html)` / `:global([data-palette])`: mirar el primer compuesto de adentro.
      const inner = n.nodes;
      const innerHasRoot = inner.some((s) => compoundOf(s.nodes, 0).some(isRootNode));
      const innerRootAttr = inner
        .flatMap((s) => compoundOf(s.nodes, 0))
        .find((x) => x.type === "attribute" && ROOT_ATTRS.test(x.attribute));
      if (innerHasRoot) {
        if (inner.length !== 1 || inner[0].nodes.some((x) => x.type === "combinator")) {
          throw fail(
            rule,
            `«${String(n).trim()}» en «${String(sel).trim()}»: un ${n.value}(…) con html/:root tiene que ser solo ese ` +
              `compuesto. Separalo: ${n.value}(html) ${n.value}(…), así el atributo del modo tablet va al compuesto de html.`,
          );
        }
        anchor = anchor || n;
      } else if (innerRootAttr) rootAttr = rootAttr || innerRootAttr.attribute;
    }
  }

  if (!anchor && rootAttr) {
    throw fail(
      rule,
      `el selector «${String(sel).trim()}» empieza con [${rootAttr}], que vive en <html>. Escribilo ` +
        `html[${rootAttr}…] o :root[${rootAttr}…]: con el prefijo del modo tablet forzado (:where(html${ATTR}) …) ` +
        `no matchearía nunca.`,
    );
  }

  if (anchor) {
    const marker = selectorParser().astSync(ON_ROOT[mode]).first.first;
    sel.insertAfter(anchor, marker);
    return;
  }

  const first = nodes[start] || nodes[0];
  const prefix = selectorParser().astSync(PREFIX[mode]).first.first;
  // El espacio/salto de línea que traía el selector en la lista (`.a,\n  .b`) pasa al prefijo.
  const lead = first.rawSpaceBefore;
  first.rawSpaceBefore = "";
  first.spaces.before = "";
  prefix.spaces.before = lead;
  sel.insertBefore(first, prefix);
  sel.insertBefore(first, selectorParser.combinator({ value: " " }));
}

function markRules(container, mode) {
  container.each((child) => {
    if (child.type === "rule") {
      child.selector = selectorParser((selectors) => {
        selectors.each((sel) => markSelector(sel, mode, child));
      }).processSync(child.selector, { lossless: true });
    } else if (child.type === "atrule") {
      markRules(child, mode);
    }
  });
}

// Valida TODO el contenido antes de generar nada: lo que no se sepa duplicar bien, rompe el build.
function validateBody(container) {
  container.each((child) => {
    if (child.type === "decl") {
      throw fail(child, `declaración suelta «${child.prop}» adentro de @media (--k-…): tiene que ir dentro de una regla.`);
    }
    if (child.type !== "atrule") return;
    const name = child.name.toLowerCase();
    if (/(^|-)keyframes$/.test(name) || name === "font-face") {
      throw fail(
        child,
        `@${child.name} no puede ir adentro de @media (--k-…): la copia forzada lo duplicaría. Definilo afuera, a nivel raíz.`,
      );
    }
    if (isTierMedia(child)) {
      throw fail(child, `@media (--k-…) no se anida dentro de otro @media (--k-…).`);
    }
    if (!BLOCK_AT_RULES.has(name) || !child.nodes) {
      throw fail(
        child,
        `@${child.name} no está soportado adentro de @media (--k-…): solo reglas, @supports, @media y @container.`,
      );
    }
    validateBody(child);
  });
}

function expand(at) {
  for (let p = at.parent; p && p.type !== "root"; p = p.parent) {
    if (p.type === "rule") {
      throw fail(
        at,
        `@media ${at.params} no puede ir adentro de una regla (CSS nesting): sacalo a nivel raíz con el selector completo.`,
      );
    }
    if (isTierMedia(p)) throw fail(at, `@media (--k-…) no se anida dentro de otro @media (--k-…).`);
  }

  const m = SOLO_RE.exec(at.params.trim());
  if (!m) {
    throw fail(
      at,
      `@media ${at.params}: el custom media --k-* va solo, entre paréntesis; no se combina con and, not, screen ni ` +
        `con otras queries en una lista. Escribí un bloque aparte: @media (--k-tablet) { … }.`,
    );
  }
  const tier = TIERS[m[1]];
  if (!tier) {
    throw fail(
      at,
      `custom media desconocido ${m[1]}: los soportados son ${Object.keys(TIERS).join(", ")} ` +
        `(el teléfono sigue con @media (max-width:767px)).`,
    );
  }
  if (!at.nodes) throw fail(at, `@media ${at.params} sin bloque.`);
  validateBody(at);

  const out = [];
  if (tier.natural) out.push(at.clone({ params: tier.natural }));
  const forced = at.clone({ params: FORCED_MEDIA });
  markRules(forced, tier.forced);
  out.push(forced);
  at.replaceWith(out);
}

const plugin = () => ({
  postcssPlugin: PLUGIN,
  Once(root) {
    const found = [];
    root.walkAtRules((at) => {
      if (isTierMedia(at)) found.push(at);
    });
    // Sin custom media: no se toca el AST → salida byte a byte idéntica.
    for (const at of found) expand(at);
  },
});
plugin.postcss = true;

module.exports = plugin;
module.exports.TIERS = TIERS;
module.exports.ROOT_ATTRS = ROOT_ATTRS;
