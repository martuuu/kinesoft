import { readdirSync, readFileSync, statSync } from "fs";
import { join, relative, resolve } from "path";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import WorkspaceTemplate from "@/app/(app)/template";
import PlatformTemplate from "@/app/(platform)/plataforma/template";
import { SalaBoardSkeleton } from "@/components/sala/sala-skeleton";

/**
 * [GA-TRX-A1..A6] Transiciones entre páginas de la app y de Plataforma (plan GA §5.6; prototipo
 * `brand-kit/prototipos/trx-0-transiciones/`, elección de Martin del 19-nov: «A · Sutil» con el esqueleto «suave»).
 * Contrato: solo opacidad, `animation-fill-mode: backwards`, cero JS, sin librerías, todo apagado con reduce motion.
 * Se afirma sobre el CSS real que sirve Next (`app/globals.css`) y el render real de los templates y los `loading.tsx`.
 */
const ROOT = resolve(process.cwd());
const src = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const CSS = src("app/globals.css");

/** Cuerpos de los bloques `@media (prefers-reduced-motion: reduce)` (cierran con `}` en la columna 0). */
const reduceBlocks = () =>
  Array.from(CSS.matchAll(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/g), (m) => m[1]).join("\n");
/** El CSS sin esos bloques (lo que corre con movimiento). */
const motionCss = () => CSS.replace(/@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\n\}/g, "");
/** Reglas planas `selector { cuerpo }`, con la lista de selectores separada (ningún selector de acá lleva coma adentro). */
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
const rule = (css: string, sel: string) => rules(css).find((r) => r.selectors.includes(sel));
const keyframes = (name: string) => CSS.match(new RegExp(`@keyframes ${name}\\s*\\{([\\s\\S]*?)\\n\\}`))?.[1];

const SKEL = ".k-route > [data-skeleton]";
const CONTENT = ".k-route > :not([data-skeleton])";
// Sin valor: atenúa con `"loading"` (la barra) y con `"own"` (el control ya muestra su A4, LOAD-MNT).
const SWAP_DIM = "html[data-nav] .k-swap";
// Integrador W1 (handoff 2 de LOAD-MNT): la barra sigue visible con CUALQUIER esqueleto, no solo bajo `.k-route`
// (cuenta, pagar y vincular usan `PageSkeleton` sin template de ruta).
const NAVPROG_SKEL = "html:has([data-skeleton]) .k-navprog";

/** Todos los `loading.tsx` que cuelgan de un template con `.k-route`. */
function loadingFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(ROOT, dir))) {
    const rel = join(dir, name);
    if (statSync(join(ROOT, rel)).isDirectory()) out.push(...loadingFiles(rel));
    else if (name === "loading.tsx") out.push(relative(ROOT, join(ROOT, rel)));
  }
  return out.sort();
}
const LOADINGS = [...loadingFiles("app/(app)"), ...loadingFiles("app/(platform)/plataforma")];
// Los dos pendientes de TRX-A (`/sala` y `/biblioteca/[slug]`) ya llevan `data-skeleton` en la raíz (integrador W1).

describe("[GA-TRX-A1] .k-route en los dos templates y su CSS", () => {
  it("[GA-TRX-A1] el template de (app) es un server component con .k-route (y el alto del shell)", () => {
    const code = src("app/(app)/template.tsx");
    expect(code).not.toMatch(/^\s*["']use client["']/m);
    expect(code).not.toMatch(/framer-motion|use(State|Effect|Ref)\b/);
    const html = renderToStaticMarkup(createElement(WorkspaceTemplate, null, createElement("p", null, "hola")));
    expect(html).toBe('<div class="k-route" style="height:100%"><p>hola</p></div>');
  });

  it("[GA-TRX-A1] Plataforma tiene su template nuevo, server component, con .k-route", () => {
    const code = src("app/(platform)/plataforma/template.tsx");
    expect(code).not.toMatch(/^\s*["']use client["']/m);
    expect(code).not.toMatch(/framer-motion|use(State|Effect|Ref)\b/);
    const html = renderToStaticMarkup(createElement(PlatformTemplate, null, createElement("p", null, "hola")));
    expect(html).toBe('<div class="k-route"><p>hola</p></div>');
  });

  it("[GA-TRX-A1] esqueleto «suave»: 80 ms de espera y 260 ms ease-in; contenido 160 ms con --ease-out", () => {
    const motion = motionCss();
    expect(rule(motion, SKEL)!.body).toMatch(/animation:\s*k-route-in 260ms ease-in 80ms backwards;/);
    expect(rule(motion, CONTENT)!.body).toMatch(/animation:\s*k-route-in 160ms var\(--ease-out\) backwards;/);
    expect(rule(motion, ".k-swap")!.body).toMatch(/animation:\s*k-swap-in 160ms var\(--ease-out\) backwards;/);
    expect(rule(motion, SWAP_DIM)!.body).toMatch(/opacity:\s*0\.5;/);
    expect(keyframes("k-route-in")).toMatch(/from\s*\{\s*opacity:\s*0;\s*\}/);
    expect(keyframes("k-swap-in")).toMatch(/from\s*\{\s*opacity:\s*0\.5;\s*\}/);
  });

  it.each(LOADINGS)(
    "[GA-TRX-A1] %s: la raíz del esqueleto lleva data-skeleton (lo toma .k-route > [data-skeleton])",
    async (file) => {
      const Comp = (await import(join(ROOT, file))).default as ComponentType;
      const html = renderToStaticMarkup(createElement(Comp));
      expect(html).toMatch(/^<[a-z]+ [^>]*data-skeleton=""/);
    }
  );


  it("[GA-TRX-A1] sin falso verde: el escáner encuentra los esqueletos de las dos superficies", () => {
    expect(LOADINGS).toEqual(
      expect.arrayContaining([
        "app/(app)/agenda/loading.tsx",
        "app/(app)/caja/loading.tsx",
        "app/(app)/pacientes/[id]/loading.tsx",
        "app/(platform)/plataforma/loading.tsx",
        "app/(platform)/plataforma/consultorios/loading.tsx",
      ])
    );
  });
});

describe("[GA-TRX-A2] solo opacidad y backwards", () => {
  const TRX_SELECTORS = [SKEL, CONTENT, ".k-swap", SWAP_DIM, NAVPROG_SKEL];

  it("[GA-TRX-A2] ninguna regla ni keyframe de TRX lleva transform o translate", () => {
    for (const k of ["k-route-in", "k-swap-in"]) {
      const kf = keyframes(k);
      expect(kf, k).toBeDefined();
      expect(kf, k).toContain("opacity");
      expect(kf, k).not.toMatch(/transform|translate|scale|rotate/);
    }
    const all = rules(CSS).filter((r) => r.selectors.some((s) => TRX_SELECTORS.includes(s)));
    // Sin falso verde: con y sin movimiento.
    expect(all.length).toBeGreaterThanOrEqual(TRX_SELECTORS.length + 3);
    for (const r of all) expect(r.body, r.selectors.join(", ")).not.toMatch(/transform|translate|scale|rotate/);
  });

  it("[GA-TRX-A2] fill-mode backwards (nunca both ni forwards: al terminar no queda opacidad pisada)", () => {
    const animated = rules(motionCss()).filter((r) => /animation:\s*k-(route|swap)-in\b/.test(r.body));
    expect(animated.flatMap((r) => r.selectors)).toEqual(expect.arrayContaining([SKEL, CONTENT, ".k-swap"]));
    for (const r of animated) {
      expect(r.body).toMatch(/\bbackwards\b/);
      expect(r.body).not.toMatch(/\b(both|forwards)\b/);
    }
  });

  it("[GA-TRX-A2] .k-route no tiene reglas propias (el wrapper no se anima: sería el containing block de los fixed)", () => {
    expect(rules(CSS).some((r) => r.selectors.includes(".k-route"))).toBe(false);
  });
});

describe("[GA-TRX-A3] .k-page-in intacta", () => {
  it("[GA-TRX-A3] sigue igual: opacidad, 120 ms ease-out, y la usan los remontes con key de la agenda y del perfil", () => {
    expect(CSS).toMatch(/\.k-page-in\s*\{\s*animation:\s*k-page-in 120ms ease-out both;\s*\}/);
    const kf = keyframes("k-page-in")!;
    expect(kf).toContain("opacity");
    expect(kf).not.toContain("transform");
    expect(rule(reduceBlocks(), ".k-page-in")!.body).toMatch(/animation:\s*none/);
    // GA · LOAD-AG aplicó el handoff de TRX-A: Semana usa `.k-swap`; las otras vistas siguen con `.k-page-in`.
    expect(src("components/agenda/agenda-client.tsx")).toContain('className={view === "week" ? "k-swap" : "k-page-in"}');
    expect(src("components/patients/patient-profile.tsx")).toMatch(/className="k-page-in"/);
  });
});

describe("[GA-TRX-A4] reduce motion sin animación", () => {
  it("[GA-TRX-A4] el contenido y la capa de la semana no animan ni transicionan", () => {
    const reduce = reduceBlocks();
    for (const sel of [CONTENT, ".k-swap"]) {
      const r = rule(reduce, sel);
      expect(r, sel).toBeDefined();
      expect(r!.body).toMatch(/animation:\s*none/);
      expect(r!.body).toMatch(/transition:\s*none/);
    }
    // Sin atenuar mientras carga: nada cambia de opacidad.
    expect(rule(reduce, SWAP_DIM)!.body).toMatch(/opacity:\s*1;/);
    expect(rule(reduce, SWAP_DIM)!.body).toMatch(/transition:\s*none/);
  });

  it("[GA-TRX-A4] el esqueleto conserva la espera de 80 ms sin fundido (1 ms)", () => {
    const r = rule(reduceBlocks(), SKEL)!;
    expect(r.body).toMatch(/animation-duration:\s*1ms/);
    expect(r.body).not.toMatch(/animation-delay/); // la espera de 80 ms sale de la regla base
  });

  it("[GA-TRX-A4] ninguna regla de TRX con reduce motion transiciona opacity", () => {
    const trx = rules(reduceBlocks()).filter((r) => r.selectors.some((s) => /k-route|k-swap|\[data-skeleton\]\) \.k-navprog/.test(s)));
    expect(trx.length).toBeGreaterThanOrEqual(4);
    for (const r of trx) expect(r.body, r.selectors.join(", ")).not.toMatch(/transition:[^;]*\bopacity\b/);
  });
});

describe("[GA-TRX-A5] layouts de sección de (app)", () => {
  // `.k-route >` alcanza al esqueleto y a la página de /caja, /sala, /planes… porque estos layouts devuelven un
  // fragmento: en el DOM no hay nada entre el template y el `loading.tsx` o la página (las fronteras de Next tampoco
  // pintan DOM). Envolverlos en otro `.k-route` fundiría dos veces la primera entrada y cortaría el `height: 100%`.
  // Si un layout nuevo envolviera su `{children}` en un elemento, el fundido se perdería: este test lo frena.
  const SECTION_LAYOUTS = [
    "biblioteca",
    "caja",
    "diagnostico",
    "planes",
    "reportes",
    "sala",
    "seguimiento",
    "terapia-manual",
  ];

  it("[GA-TRX-A5] los únicos layout.tsx de (app) son el del shell y los ocho de sección", () => {
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(join(ROOT, dir))) {
        const rel = join(dir, name);
        if (statSync(join(ROOT, rel)).isDirectory()) walk(rel);
        else if (name === "layout.tsx") found.push(rel);
      }
    };
    walk("app/(app)");
    expect(found.sort()).toEqual(
      ["app/(app)/layout.tsx", ...SECTION_LAYOUTS.map((s) => `app/(app)/${s}/layout.tsx`)].sort()
    );
  });

  it.each(SECTION_LAYOUTS)("[GA-TRX-A5] %s/layout.tsx devuelve {children} en un fragmento (sin envolver en DOM)", (s) => {
    const code = src(`app/(app)/${s}/layout.tsx`);
    expect(code).toMatch(/return <>\{children\}<\/>;/);
    // Ninguna otra salida con children adentro de un elemento.
    expect(code.match(/\{children\}/g)).toHaveLength(1);
  });
});

describe("[GA-TRX-A6] barra de navegación mientras hay un esqueleto (handoff de LOAD-MNT)", () => {
  it("[GA-TRX-A6] con movimiento: la barra se muestra con un esqueleto montado, en una regla sola", () => {
    const r = rule(motionCss(), NAVPROG_SKEL);
    expect(r).toBeDefined();
    expect(r!.selectors).toEqual([NAVPROG_SKEL]); // sin `:has()`, el navegador descarta la regla entera: va sola
    expect(r!.body).toMatch(/display:\s*block/);
    expect(r!.body).not.toMatch(/animation|transition/); // el llenado sigue el de `.k-navprog-bar`, sin reiniciarse
  });

  it("[GA-TRX-A6] con reduce motion: la barra quieta se ve con el mismo retardo de 100 ms", () => {
    const r = rule(reduceBlocks(), NAVPROG_SKEL)!;
    expect(r.selectors).toEqual([NAVPROG_SKEL]);
    expect(r.body).toMatch(/visibility:\s*visible/);
    expect(r.body).toMatch(/transition:\s*visibility\s+0s\b[^;]*\s100ms\b/);
    expect(r.body).not.toMatch(/animation:(?!\s*none)/);
  });
});

describe("[GA-LOAD-ZF4-1] el esqueleto del Tablero como `loading` de un dynamic no es un esqueleto de ruta (revisor 4a, B3)", () => {
  it("[GA-LOAD-ZF4-1] por defecto (loading.tsx de /sala) lleva data-skeleton; con asRoute={false}, no", () => {
    expect(renderToStaticMarkup(createElement(SalaBoardSkeleton))).toMatch(/^<div [^>]*data-skeleton=""/);
    const face = renderToStaticMarkup(createElement(SalaBoardSkeleton, { asRoute: false }));
    expect(face).not.toMatch(/data-skeleton/);
    // Sigue siendo un esqueleto para el lector de pantalla.
    expect(face).toMatch(/aria-busy="true"/);
  });

  it("[GA-LOAD-ZF4-1] SalaClient lo usa con asRoute={false} (cambiar de cara desde Apariencia no prende la barra)", () => {
    const code = src("components/sala/sala-client.tsx");
    expect(code).toMatch(/loading: \(\) => <SalaBoardSkeleton asRoute=\{false\} \/>/);
    expect(code).not.toMatch(/<SalaBoardSkeleton \/>/);
  });
});
