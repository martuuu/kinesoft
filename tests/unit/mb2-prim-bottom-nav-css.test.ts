/**
 * [MB2-PRIM] Reglas globales de la barra inferior (C-MB2-NAV), del FAB y del toast, la utilidad `.k-hit44` (E4) y
 * las reglas de tier de `app/globals.css` (E7).
 *
 * Lee el CSS real de `app/globals.css` (sin comentarios) y, para el tier, lo pasa por el plugin real de PostCSS
 * (`scripts/postcss-ui-tier.cjs`, el primero de `postcss.config.js`): si una regla nueva rompe el plugin, el build
 * también se rompe. Las medidas en vivo (390 × 844 con safe-area) las mide el revisor con Playwright.
 *
 * Atributos de `<html>` que publica la barra (NAV, W2) y que consume este CSS:
 * - `data-k-bnav="fixed" | "floating"`: estilo (lo pone el bootScript de TIER desde la cookie `ks_ui`).
 * - `data-k-bnav-autohide`: comportamiento «Ocultar al scrollear» (bootScript); el CSS global no lo necesita.
 * - `data-k-bnav-hidden`: la barra está oculta por scroll (NAV). La variable NO cambia; FAB y toast se trasladan.
 * - `data-k-keyboard`: teclado virtual abierto (NAV). El FAB se oculta y la franja vuelve a 0.
 */
import { createRequire } from "node:module";
import path from "node:path";
import { readFileSync } from "node:fs";
import postcss from "postcss";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const RAW = readFileSync(path.join(ROOT, "app/globals.css"), "utf8");
const CSS = RAW.replace(/\/\*[\s\S]*?\*\//g, "");

function blocks(query: string): string {
  const esc = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const out: string[] = [];
  for (const b of CSS.matchAll(new RegExp(`@media \\(${esc}\\)\\s*\\{`, "g"))) {
    let depth = 0;
    const start = b.index! + b[0].length - 1;
    for (let i = start; i < CSS.length; i++) {
      if (CSS[i] === "{") depth++;
      else if (CSS[i] === "}" && --depth === 0) {
        out.push(CSS.slice(start + 1, i));
        break;
      }
    }
  }
  return out.join("\n");
}
/** Cuerpo de la PRIMERA regla cuyo selector (o lista de selectores) incluye `selector`. */
function rule(scope: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = scope.match(new RegExp(`(?:^|[}\\s,])${esc}\\s*(?:,[^{}]*)?\\{([^}]*)\\}`, "m"));
  if (!m) throw new Error(`falta la regla ${selector}`);
  return m[1].replace(/\s+/g, " ");
}
const PHONE = () => blocks("max-width: 767px");

describe("[MB2-PRIM] --k-bottom-nav-h: las tres reglas", () => {
  it("[MB2-PRIM9] 0 por defecto; fija = 56 + safe (como hoy); flotante = 60 + max(10, safe) + 10 (toda la franja)", () => {
    expect(rule(CSS, ":root")).toContain("--k-bottom-nav-h: 0px");
    const phone = PHONE();
    // Fija (y sin atributo, el respaldo si el bootScript no corrió): solo con la barra montada y visible.
    expect(rule(phone, ":root:has([data-k-bottom-nav]:not([hidden]))")).toContain(
      "--k-bottom-nav-h: calc(56px + env(safe-area-inset-bottom, 0px))"
    );
    // Flotante: misma condición de montada, y gana por especificidad (html + atributo) y por orden.
    const floating = 'html[data-k-bnav="floating"]:has([data-k-bottom-nav]:not([hidden]))';
    expect(rule(phone, floating)).toContain(
      "--k-bottom-nav-h: calc(60px + max(10px, env(safe-area-inset-bottom, 0px)) + 10px)"
    );
    expect(phone.indexOf(floating)).toBeGreaterThan(phone.indexOf(":root:has([data-k-bottom-nav]:not([hidden]))"));
  });

  it("[MB2-PRIM10] ocultarse al scrollear no cambia la variable (main, toast y FAB no saltan)", () => {
    for (const m of CSS.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
      if (m[1].includes("data-k-bnav-hidden")) expect(m[2], m[1].trim()).not.toContain("--k-bottom-nav-h:");
    }
  });

  it("[MB2-PRIM11] con el teclado abierto la franja vuelve a 0 y el FAB se va", () => {
    const phone = PHONE();
    expect(rule(phone, "html[data-k-keyboard]:has([data-k-bottom-nav]:not([hidden]))")).toContain("--k-bottom-nav-h: 0px");
    expect(rule(phone, "html[data-k-keyboard] .k-fab")).toContain("display: none");
  });
});

describe("[MB2-PRIM] FAB y toast con la barra oculta", () => {
  it("[MB2-PRIM12] se trasladan a la par de la barra: baja en 160 ms (ease-in), vuelve en 200 (ease-out)", () => {
    const phone = PHONE();
    const base = rule(phone, ".k-fab");
    expect(base).toContain("transition: transform 200ms var(--ease-out)");
    expect(rule(phone, ".k-toaster")).toBeTruthy();
    const hiddenFab = rule(phone, "html[data-k-bnav-hidden] .k-fab");
    expect(hiddenFab).toContain("transform: translateY(calc(var(--k-bottom-nav-h) - var(--safe-bottom)))");
    expect(hiddenFab).toContain("transition: transform 160ms var(--ease-in)");
    // El toast baja con la barra, salvo con un Drawer abierto (ahí va sobre el pie del drawer).
    expect(phone).toMatch(/html\[data-k-bnav-hidden\]:not\(\[data-k-drawer-open\]\) \.k-toaster\s*[,{]/);
    expect(CSS).toMatch(/--ease-in:\s*cubic-bezier\(0\.4, 0, 1, 1\);/);
  });

  it("[MB2-PRIM13] el FAB sube sobre un toast abierto (también con la barra oculta)", () => {
    const phone = PHONE();
    const lifted = rule(phone, "html:has(.k-toaster > *):not([data-k-drawer-open]) .k-fab");
    expect(lifted).toContain("transform: translateY(calc(-1 * var(--k-toast-lift, 64px)))");
    const both = rule(phone, "html[data-k-bnav-hidden]:has(.k-toaster > *):not([data-k-drawer-open]) .k-fab");
    expect(both).toContain(
      "transform: translateY(calc(var(--k-bottom-nav-h) - var(--safe-bottom) - var(--k-toast-lift, 64px)))"
    );
    // Va DESPUÉS de la regla de «oculta» sola (misma propiedad, la combinada tiene que ganar).
    expect(phone.indexOf("html[data-k-bnav-hidden]:has(.k-toaster > *)")).toBeGreaterThan(
      phone.indexOf("html[data-k-bnav-hidden] .k-fab")
    );
  });

  it("[MB2-PRIM14] main reserva la franja + 72 con FAB; drawers y modales tapan la barra; reduced motion sin traslado animado", () => {
    expect(rule(PHONE(), ".k-app main:has(.k-fab)")).toContain("calc(8px + var(--k-bottom-nav-h, 0px) + 72px)");
    const z = (n: string) => Number(CSS.match(new RegExp(`--${n}:\\s*(\\d+)\\s*;`))![1]);
    expect(z("z-bottom-nav")).toBe(30);
    expect(z("z-drawer-backdrop")).toBeGreaterThanOrEqual(45);
    expect(z("z-modal")).toBeGreaterThan(z("z-bottom-nav"));
    const reduced = blocks("prefers-reduced-motion: reduce");
    expect(rule(reduced, ".k-fab")).toContain("transition: none");
  });
});

describe("[MB2-PRIM] .k-hit44 (E4: 44 px de área tocable sin cambiar lo visual)", () => {
  it("[MB2-PRIM15] pseudo-elemento absoluto, centrado, de al menos 44×44, en teléfono y tablet (natural y forzado)", () => {
    const tablet = blocks("--k-tablet-down");
    const after = rule(tablet, ".k-hit44::after");
    expect(after).toContain('content: ""');
    expect(after).toContain("position: absolute");
    expect(after).toContain("top: min(0px, calc(50% - 22px))");
    expect(after).toContain("bottom: min(0px, calc(50% - 22px))");
    expect(after).toContain("left: min(0px, calc(50% - 22px))");
    expect(after).toContain("right: min(0px, calc(50% - 22px))");
    // `position: relative` con especificidad 0: un componente que ya es absolute/fixed (la X del Drawer) no se mueve.
    expect(rule(tablet, ":where(.k-hit44)")).toContain("position: relative");
  });
});

describe("[MB2-PRIM] tier (E7): reglas globales en tablet forzado", () => {
  const uiTier = createRequire(import.meta.url)(
    createRequire(import.meta.url).resolve("./scripts/postcss-ui-tier.cjs", { paths: [ROOT] })
  ) as postcss.PluginCreator<unknown>;
  const out = postcss([uiTier()]).process(RAW, { from: path.join(ROOT, "app/globals.css") }).css;

  it("[MB2-PRIM16] globals.css pasa por el plugin real sin errores y no quedan custom media sin expandir", () => {
    expect(out).not.toMatch(/@media \(--k-/);
  });

  it("[MB2-PRIM17] rótulos a la izquierda (`.k-field-inline`) solo en escritorio: en tablet forzado se apilan como en tablet", () => {
    expect(CSS).toMatch(/@media \(--k-desktop\)\s*\{\s*\.k-field-inline \{[^}]*grid-template-columns/);
    expect(out).toMatch(
      /@media \(min-width:1024px\)\s*\{\s*:where\(html:not\(\[data-ui-tier="tablet"\]\)\) \.k-field-inline \{[^}]*grid-template-columns/
    );
    expect(CSS).not.toMatch(/@media \(min-width: 1024px\)\s*\{\s*\.k-field-inline/);
  });

  it("[MB2-PRIM18] drawers en tablet: hasta min(580, 100vw − 64); el área de 44 llega a la copia forzada", () => {
    expect(rule(blocks("--k-tablet"), ".k-drawer-panel")).toContain("max-width: min(580px, calc(100vw - 64px))");
    expect(out).toMatch(/:where\(html\[data-ui-tier="tablet"\]\) \.k-drawer-panel \{[^}]*max-width: min\(580px/);
    expect(out).toMatch(/:where\(html\[data-ui-tier="tablet"\]\) \.k-hit44::after/);
    // La X del Drawer (32 desde 640) se toca en 44; < 640 ya mide 44 y es `static`: ahí el pseudo se apaga.
    expect(rule(blocks("--k-tablet-down"), ".k-drawer-close::after")).toContain("inset: -6px");
    expect(rule(blocks("max-width: 639px"), ".k-drawer-close::after")).toContain("content: none");
  });
});
