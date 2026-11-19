import { readFileSync } from "fs";
import { join, resolve } from "path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Loading, OrbitMark } from "@/components/ui/orbit-mark";
import { PageSkeleton, Skel } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { NavProgress } from "@/components/layout/nav-progress";
import { NAV_PROGRESS_SCRIPT, NAV_STATUS_ID } from "@/lib/nav-progress-script";

/**
 * [GA-LOAD-K6..K8] Primitivas del estado de carga (relevamiento LOAD-0 §4.1, §4.2, §4.6): A4 «Órbita» como SVG
 * server-safe, el esqueleto con su rótulo a la vista, la barra de navegación (solo la barra: enmienda de Martin a §4.3)
 * y la A4 de los botones hecha solo con CSS. Render real con `renderToStaticMarkup` y el CSS real que sirve Next.
 */
const ROOT = resolve(process.cwd());
const src = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const CSS = src("app/globals.css");

/** Cuerpos de los bloques `@media (prefers-reduced-motion: reduce)` (cierran con `}` en la columna 0). */
const reduceBlocks = () =>
  Array.from(CSS.matchAll(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/g), (m) => m[1]).join("\n");
/** El CSS sin esos bloques (lo que corre con movimiento). */
const motionCss = () => CSS.replace(/@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\n\}/g, "");
/** Reglas planas `selector { cuerpo }` (las de adentro de un @media salen con su selector propio). */
function rules(css: string): Array<{ selectors: string[]; body: string }> {
  return Array.from(css.matchAll(/([^{}]+)\{([^{}]*)\}/g), (m) => ({
    selectors: m[1]
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split(",")
      .map((s) => s.replace(/\s+/g, " ").trim())
      .filter(Boolean),
    body: m[2],
  }));
}

describe("[GA-LOAD-K6] OrbitMark y PageSkeleton", () => {
  it("[GA-LOAD-K6] OrbitMark: SVG del Sello C con aria-hidden, sin foco, tamaño y tono", () => {
    const h = renderToStaticMarkup(<OrbitMark />);
    expect(h).toMatch(/^<svg [^>]*class="k-orbit"/);
    expect(h).toContain('aria-hidden="true"');
    expect(h).toContain('focusable="false"');
    expect(h).toContain('width="16"');
    expect(h).toContain('viewBox="13 13 34 34"');
    // La C (currentColor) y el punto: la geometría del prototipo LAB-1 (`mk-a`).
    expect(h).toContain('class="k-orbit-c" d="M6.88 -9.83A12 12 0 1 0 6.88 9.83"');
    expect(h).toContain('class="k-orbit-dot"');
    expect(h).not.toMatch(/<title|role=/);
    for (const size of [14, 16, 20, 40] as const) {
      expect(renderToStaticMarkup(<OrbitMark size={size} />)).toContain(`height="${size}"`);
    }
    expect(renderToStaticMarkup(<OrbitMark tone="onFill" className="x" />)).toMatch(/class="k-orbit k-orbit-onfill x"/);
  });

  it("[GA-LOAD-K6] Loading: A4 + texto a la vista (por defecto «Cargando…»)", () => {
    const h = renderToStaticMarkup(<Loading />);
    expect(h).toMatch(/^<span class="k-loading"><svg [^>]*aria-hidden="true"[\s\S]*<\/svg>Cargando…<\/span>$/);
    expect(renderToStaticMarkup(<Loading label="Cargando turnos…" />)).toContain("</svg>Cargando turnos…</span>");
  });

  it("[GA-LOAD-K6] PageSkeleton: el rótulo se VE (no solo para lector de pantalla) con la A4 al lado", () => {
    const h = renderToStaticMarkup(
      <PageSkeleton label="Cargando la agenda">
        <Skel />
      </PageSkeleton>
    );
    // Contrato de PF-0c intacto.
    expect(h).toContain('role="status"');
    expect(h).toContain('aria-busy="true"');
    expect(h).toContain('aria-label="Cargando la agenda"');
    // Visible: en `.k-skel-label`, no en el `.k-skel-sr` (sr-only; lo sigue usando el «Cargando el mes…» de la vista Mes).
    expect(h).toMatch(/<p class="k-skel-label"><svg [^>]*class="k-orbit"[^>]*aria-hidden="true"[\s\S]*?<\/svg><span>Cargando la agenda…<\/span><\/p>/);
    expect(h).not.toContain("k-skel-sr");
    // Y el CSS no lo esconde: `.k-skel-label` no es sr-only.
    const label = rules(CSS).find((r) => r.selectors.includes(".k-skel-label"));
    expect(label).toBeDefined();
    expect(label!.body).not.toMatch(/clip:|width:\s*1px/);
  });

  it("[GA-LOAD-K6] orbit-mark y nav-progress son server-safe (sin use client, hooks ni framer)", () => {
    for (const f of ["components/ui/orbit-mark.tsx", "components/layout/nav-progress.tsx", "lib/nav-progress-script.ts"]) {
      const code = src(f);
      expect(code, f).not.toMatch(/^\s*["']use client["']/m);
      expect(code, f).not.toMatch(/framer-motion/);
      expect(code, f).not.toMatch(/\buse(State|Effect|LayoutEffect|Reducer|Context|Ref|Transition)\b/);
    }
  });

  it("[GA-LOAD-K6] NavProgress: la barra aria-hidden y el script real, una vez; sin pastilla (enmienda de Martin)", () => {
    const h = renderToStaticMarkup(<NavProgress />);
    expect(h).toContain('<div class="k-navprog" aria-hidden="true"><span class="k-navprog-bar"></span></div>');
    expect(h.match(/<script>/g)).toHaveLength(1);
    expect(h).toContain(`<script>${NAV_PROGRESS_SCRIPT}</script>`);
    // La región viva la crea el script (fuera del árbol de React: si React la renderizara, el texto que pone el script
    // antes de hidratar rompería la hidratación). Acá no va.
    const markup = h.replace(/<script>[\s\S]*?<\/script>/, "");
    expect(markup).not.toContain(NAV_STATUS_ID);
    expect(markup).not.toMatch(/Cargando|k-navprog-pill|k-orbit/);
  });
});

describe("[GA-LOAD-K7] reducir movimiento", () => {
  it("[GA-LOAD-K7] existen las animaciones A4 y de la barra", () => {
    for (const k of ["k-orbit-spin", "k-orbit-tail", "k-orbit-lead", "k-orbit-arc", "k-navprog-fill"]) {
      expect(CSS, k).toMatch(new RegExp(`@keyframes ${k}\\s*\\{`));
    }
  });

  it("[GA-LOAD-K7] toda regla que anima k-orbit* o k-navprog* tiene su animation: none en el bloque de reduce motion", () => {
    const animated = rules(motionCss()).filter((r) => /animation(-name)?:[^;]*\bk-(orbit|navprog)/.test(r.body));
    const selectors = animated.flatMap((r) => r.selectors);
    // Sin falso verde: el escáner encuentra los que animan (SVG, ::before del botón, barra).
    expect(selectors).toEqual(expect.arrayContaining([".k-orbit-spin", ".k-orbit-c", ".k-orbit-pen", ".k-navprog-bar"]));
    expect(selectors.some((s) => s.includes('[aria-busy="true"]::before'))).toBe(true);
    const off = new Set(rules(reduceBlocks()).filter((r) => /animation:\s*none/.test(r.body)).flatMap((r) => r.selectors));
    for (const s of selectors) expect(off.has(s), `${s} sigue animando con reduce motion`).toBe(true);
  });

  it("[GA-LOAD-K7] con movimiento reducido el estado final dice «Cargando…»: barra llena y quieta, región a la vista", () => {
    const reduce = rules(reduceBlocks());
    const bar = reduce.find((r) => r.selectors.includes(".k-navprog-bar"));
    expect(bar!.body).toMatch(/transform:\s*none/);
    // La región viva (sr-only con movimiento) se ve con reduce motion: sin animación, la barra sola no dice que espera.
    const region = reduce.find((r) => r.selectors.some((s) => s.includes(".k-navprog-status")));
    expect(region).toBeDefined();
    expect(region!.body).toMatch(/clip:\s*auto/);
    expect(region!.body).toMatch(/margin:\s*0;/); // deshace el -1px de la base: se ve entera
    // [GA-LOAD-ZF4-2] Con movimiento es el patrón de `.k-sr-only` (revisor 4a, M3): sin el margen negativo ni el
    // padding/borde en 0, el span al final del body sumaba 1 px de scroll.
    const base = rules(motionCss()).find((r) => r.selectors.includes(".k-navprog-status"));
    expect(base!.body).toMatch(/position:\s*absolute/);
    expect(base!.body).toMatch(/margin:\s*-1px/);
    expect(base!.body).toMatch(/padding:\s*0;/);
    expect(base!.body).toMatch(/border:\s*0;/);
    // El rótulo del esqueleto no se esconde con reduce motion (su entrada demorada se apaga: aparece en el acto).
    const skel = reduce.find((r) => r.selectors.includes(".k-skel-label"));
    expect(skel!.body).toMatch(/animation:\s*none/);
    expect(skel!.body).not.toMatch(/display:\s*none|visibility:\s*hidden|opacity:\s*0\b/);
  });

  it("[GA-LOAD-K7] la barra solo existe con html[data-nav=loading] y entra a los 100 ms (un guard que cancela no la muestra)", () => {
    const all = rules(motionCss());
    const base = all.find((r) => r.selectors.includes(".k-navprog"));
    expect(base!.body).toMatch(/display:\s*none/);
    expect(base!.body).toMatch(/pointer-events:\s*none/);
    expect(all.some((r) => r.selectors.includes('html[data-nav="loading"] .k-navprog') && /display:\s*block/.test(r.body))).toBe(true);
    const bar = all.find((r) => r.selectors.includes(".k-navprog-bar") && /animation:/.test(r.body));
    expect(bar!.body).toMatch(/animation:\s*k-navprog-fill\b[^;]*\s100ms\b/);
    // El punto lima en la punta (sistema.html, «Carga»).
    expect(all.some((r) => r.selectors.includes(".k-navprog-bar::after") && /var\(--lime-500\)/.test(r.body))).toBe(true);
  });

  it("[GA-LOAD-K7] con movimiento reducido la barra conserva el retardo de 100 ms SIN animar (no parpadea en una navegación instantánea)", () => {
    const reduce = rules(reduceBlocks());
    // Sin animación no hay `animation-delay`: el retardo lo da `visibility` con una transición de 0 s (solo retardo).
    const base = reduce.find((r) => r.selectors.includes(".k-navprog"));
    expect(base!.body).toMatch(/display:\s*block/);
    expect(base!.body).toMatch(/visibility:\s*hidden/);
    expect(base!.body).not.toMatch(/transition/); // al apagar se oculta en el acto
    const on = reduce.find((r) => r.selectors.includes('html[data-nav="loading"] .k-navprog'));
    expect(on!.body).toMatch(/visibility:\s*visible/);
    expect(on!.body).toMatch(/transition:\s*visibility\s+0s\b[^;]*\s100ms\b/);
    // Nada que se mueva: ni animación ni transición de transform/opacity en las reglas de la barra.
    for (const r of reduce.filter((x) => x.selectors.some((s) => /\.k-navprog(?!-status)/.test(s)))) {
      expect(r.body, r.selectors.join(", ")).not.toMatch(/animation:(?!\s*none\s*;)/);
      expect(r.body, r.selectors.join(", ")).not.toMatch(/transition:[^;]*\b(transform|opacity|width)\b/);
    }
  });
});

describe("[GA-LOAD-K8] Button busy", () => {
  it("[GA-LOAD-K8] busy sin busyText conserva el texto: la A4 la pone el CSS, no el JSX", () => {
    expect(renderToStaticMarkup(<Button busy>Guardar</Button>)).toBe(
      '<button class="k-btn k-btn-primary" disabled="" aria-busy="true">Guardar</button>'
    );
    expect(renderToStaticMarkup(<Button busy variant="ghost">Exportar</Button>)).toContain(">Exportar</button>");
    expect(renderToStaticMarkup(<Button busy busyText="Guardando…">Guardar</Button>)).toContain(">Guardando…</button>");
  });

  it("[GA-LOAD-K8] .k-btn[aria-busy] (y el opt-in .k-busy) dibuja la A4 en ::before; cargando no es deshabilitado", () => {
    const all = rules(motionCss());
    const before = all.find((r) => r.selectors.includes('.k-btn[aria-busy="true"]::before'));
    expect(before).toBeDefined();
    expect(before!.selectors).toContain('.k-busy[aria-busy="true"]::before');
    expect(before!.body).toMatch(/content:\s*""/);
    expect(before!.body).toMatch(/conic-gradient/);
    expect(before!.body).toMatch(/animation:[^;]*k-orbit-spin/);
    expect(CSS).toMatch(/@property --k-orbit-arc\s*\{/);
    // Revisor corrida 3 (M2): sin `@property` (Safari < 16.4, Firefox < 128) o con `animation: none` (reduce motion) la
    // variable queda sin valor; sin respaldo, el `background` entero es inválido y la A4 desaparece. Todo uso lo lleva.
    const uses = Array.from(CSS.matchAll(/var\(\s*--k-orbit-arc\s*([,)])/g));
    expect(uses.length).toBeGreaterThanOrEqual(2);
    for (const u of uses) expect(u[1], "var(--k-orbit-arc) sin valor por defecto").toBe(",");
    expect(CSS).not.toMatch(/var\(\s*--k-orbit-arc\s*,(?!\s*250deg\s*\))/);
    // 0,85 (antes 0,7): la señal ahora es la A4, no el desvanecido; sigue con cursor: progress (CF4 BTN).
    const busy = all.find((r) => r.selectors.includes('.k-btn[aria-busy="true"]') && /cursor:/.test(r.body));
    expect(busy!.body).toMatch(/cursor:\s*progress/);
    expect(busy!.body).toMatch(/opacity:\s*0\.85/);
    // Punto navy sobre el botón lime (el lima desaparecería).
    expect(all.some((r) => r.selectors.includes(".k-btn-lime") && /--k-orbit-dot:\s*var\(--navy-900\)/.test(r.body))).toBe(true);
  });
});
