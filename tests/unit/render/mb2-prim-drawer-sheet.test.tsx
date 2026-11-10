/**
 * [MB2-PRIM] `Drawer side="bottom"` (C-MB2-NAV: Apariencia y «Más» en el celular) y `sheetVariants`.
 *
 * Mismo criterio que `primitives-pf.test.tsx` / `primitives-mb.test.tsx`: vitest en `node` (sin jsdom). El markup es
 * el real (SSR del componente, sin mocks del Drawer) y lo que corre en los listeners vivos (Esc, pila, dirty-guard) se
 * prueba en la función pura que el Drawer llama adentro: `drawerHandlesEscape`, `drawerOwnsEscape`, `initialFocusTarget`
 * y `drawerRequestClose`. Las medidas a 390 las mide el revisor con Playwright.
 */
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@/components/ui/confirm-dialog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui/confirm-dialog")>();
  return { ...actual, useConfirm: () => vi.fn(async () => true) };
});

import { Drawer, drawerHandlesEscape, drawerOwnsEscape, drawerRequestClose } from "@/components/ui/drawer";
import type { ConfirmOptions } from "@/components/ui/confirm-dialog";
import { initialFocusTarget } from "@/hooks/use-focus-trap";
import { DUR, EASE_IN, EASE_OUT, drawerVariants, sheetVariants } from "@/lib/motion";

const noop = () => {};
const GLOBALS = readFileSync(resolve(process.cwd(), "app/globals.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** Cuerpos (unidos) de los bloques `@media (<query>)`; con `null`, el archivo entero. */
function scopeOf(query: string | null): string {
  if (!query) return GLOBALS;
  const esc = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const out: string[] = [];
  for (const b of GLOBALS.matchAll(new RegExp(`@media \\(${esc}\\)\\s*\\{`, "g"))) {
    let depth = 0;
    const start = b.index! + b[0].length - 1;
    for (let i = start; i < GLOBALS.length; i++) {
      if (GLOBALS[i] === "{") depth++;
      else if (GLOBALS[i] === "}" && --depth === 0) {
        out.push(GLOBALS.slice(start + 1, i));
        break;
      }
    }
  }
  return out.join("\n");
}
function ruleIn(query: string | null, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = scopeOf(query).match(new RegExp(`(?:^|[}\\s,])${esc}\\s*\\{([^}]*)\\}`, "m"));
  if (!m) throw new Error(`falta la regla ${selector}${query ? ` en @media (${query})` : ""}`);
  return m[1].replace(/\s+/g, " ");
}

const sheet = renderToStaticMarkup(
  <Drawer open onClose={noop} title="Apariencia" side="bottom">
    <button type="button" className="k-sheet-row">
      Estilo de la barra
    </button>
  </Drawer>
);

describe("[MB2-PRIM] Drawer side=\"bottom\": hoja inferior", () => {
  it("[MB2-PRIM1] mismo diálogo modal, con clase de hoja (no la del panel lateral) y el asa visual arriba", () => {
    expect(sheet).toMatch(/<aside[^>]*tabindex="-1"[^>]*role="dialog"[^>]*aria-modal="true"[^>]*aria-label="Apariencia"/);
    expect(sheet).toMatch(/<aside[^>]*class="[^"]*k-sheet-panel/);
    expect(sheet).not.toContain("k-drawer-panel");
    // El ancho del panel lateral no aplica (la hoja mide el ancho de la pantalla, hasta 560).
    expect(sheet).not.toContain("--k-drawer-width");
    // Asa: decorativa (fuera del árbol de accesibilidad), antes del encabezado.
    expect(sheet).toMatch(/<div class="k-sheet-grab" aria-hidden="true"><\/div>\s*<div class="k-sheet-head"/);
    expect(sheet).toContain('<h2 class="k-display k-sheet-title">Apariencia</h2>');
    // Contenido en el cuerpo con scroll propio (el encabezado queda quieto).
    expect(sheet).toMatch(/<div class="k-sheet-body">[\s\S]*Estilo de la barra/);
  });

  it("[MB2-PRIM2] cierre de 44×44 y primer focuseable del trap (antes del título y del contenido)", () => {
    const head = sheet.match(/<div class="k-sheet-head"[^>]*>([\s\S]*?)<\/div>/)![1];
    expect(head).toMatch(/^<button type="button" class="k-sheet-close"[^>]*aria-label="Cerrar"/);
    expect(sheet.indexOf("k-sheet-close")).toBeLessThan(sheet.indexOf("Estilo de la barra"));
    const close = ruleIn(null, ".k-sheet-close");
    expect(close).toContain("width: 44px");
    expect(close).toContain("height: 44px");
    // Visualmente a la derecha del título; en el DOM sigue primero.
    expect(close).toContain("order: 2");
    // Sin título el encabezado (y el cierre) igual existen.
    const bare = renderToStaticMarkup(
      <Drawer open onClose={noop} side="bottom">
        <p>x</p>
      </Drawer>
    );
    expect(bare).toMatch(/<div class="k-sheet-head"[^>]*>\s*<button[^>]*k-sheet-close/);
    expect(bare).not.toContain("<h2");
  });

  it("[MB2-PRIM3] foco atrapado y Esc: la hoja usa el mismo trap y la misma pila que el Drawer lateral", () => {
    // Contenedor enfocable (el trap lo enfoca si no hay focuseables) y foco inicial al primer focuseable (el cierre).
    const node = { contains: () => false };
    expect(initialFocusTarget(node, null, "close")).toBe("close");
    // Esc: cierra solo el de arriba y solo si nadie lo consumió antes (ConfirmDialog, Modal).
    expect(drawerHandlesEscape({ key: "Escape", defaultPrevented: false })).toBe(true);
    expect(drawerHandlesEscape({ key: "Escape", defaultPrevented: true })).toBe(false);
    expect(drawerOwnsEscape([1, 2], 2)).toBe(true);
    expect(drawerOwnsEscape([1, 2], 1)).toBe(false);
    // El backdrop de la hoja es el mismo (click afuera = pedir cierre) y tapa la barra inferior (z ≥ 45).
    expect(sheet).toContain("z-index:var(--z-drawer-backdrop)");
    expect(sheet).toMatch(/<aside[^>]*style="[^"]*z-index:var\(--z-drawer\)/);
  });

  it("[MB2-PRIM4] dirty-guard: con cambios pide confirmación y solo cierra si se acepta; sin cambios cierra directo", async () => {
    const asking = { current: false };
    const onClose = vi.fn();
    const no = vi.fn(async (_o: ConfirmOptions) => false);
    await drawerRequestClose({ dirty: true, onClose, confirm: no, asking });
    expect(no).toHaveBeenCalledTimes(1);
    expect(no.mock.calls[0][0]).toMatchObject({ title: "¿Descartar los cambios?", confirmLabel: "Descartar", tone: "danger" });
    expect(onClose).not.toHaveBeenCalled();
    expect(asking.current).toBe(false);

    const yes = vi.fn(async (_o: ConfirmOptions) => true);
    await drawerRequestClose({ dirty: true, dirtyMessage: "Se pierde la paleta.", onClose, confirm: yes, asking });
    expect(yes.mock.calls[0][0]).toMatchObject({ message: "Se pierde la paleta." });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Esc + click en el fondo seguidos: una sola confirmación.
    let release!: (v: boolean) => void;
    const slow = vi.fn((_o: ConfirmOptions) => new Promise<boolean>((r) => (release = r)));
    const first = drawerRequestClose({ dirty: true, onClose, confirm: slow, asking });
    await drawerRequestClose({ dirty: true, onClose, confirm: slow, asking });
    expect(slow).toHaveBeenCalledTimes(1);
    release(false);
    await first;

    const clean = vi.fn(async (_o: ConfirmOptions) => true);
    await drawerRequestClose({ dirty: false, onClose, confirm: clean, asking });
    expect(clean).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("[MB2-PRIM5] CSS de la hoja: abajo, máx. 85dvh (85vh de respaldo), radio arriba, safe-area abajo, filas ≥ 44", () => {
    const panel = ruleIn(null, ".k-sheet-panel");
    for (const d of ["left: 0", "right: 0", "bottom: 0", "max-width: 560px", "margin-inline: auto", "border-radius: 28px 28px 0 0"]) {
      expect(panel).toContain(d);
    }
    expect(panel.indexOf("max-height: 85vh")).toBeGreaterThanOrEqual(0);
    expect(panel.indexOf("max-height: 85dvh")).toBeGreaterThan(panel.indexOf("max-height: 85vh"));
    expect(ruleIn(null, ".k-sheet-body")).toMatch(/padding: [^;]*var\(--safe-bottom\)/);
    expect(ruleIn(null, ".k-sheet-panel [data-drawer-footer]")).toContain("padding-bottom: max(16px, var(--safe-bottom))");
    const row = ruleIn(null, ".k-sheet-row");
    expect(Number(row.match(/min-height: (\d+)px/)![1])).toBeGreaterThanOrEqual(44);
    expect(ruleIn(null, ".k-sheet-grab::before")).toContain("width: 40px");
  });
});

describe("[MB2-PRIM] sin `side` el Drawer no cambia", () => {
  it("[MB2-PRIM6] default y side=\"right\": panel lateral con su ancho, cierre de siempre y sin nada de la hoja", () => {
    for (const html of [
      renderToStaticMarkup(
        <Drawer open onClose={noop} title="Nuevo turno">
          <p>x</p>
        </Drawer>
      ),
      renderToStaticMarkup(
        <Drawer open onClose={noop} title="Nuevo turno" side="right">
          <p>x</p>
        </Drawer>
      ),
    ]) {
      expect(html).toMatch(/<aside[^>]*class="k-glass-strong k-scroll k-overlay-panel k-drawer-panel"/);
      expect(html).toContain("--k-drawer-width:480px");
      expect(html).toMatch(/<div class="k-drawer-head" data-titled="">\s*<button type="button" class="k-drawer-close[^"]*" aria-label="Cerrar"/);
      expect(html).not.toContain("k-sheet");
    }
    // Las variantes del panel lateral siguen siendo las de siempre (entra desde la derecha con `custom` = ancho + 24).
    expect((drawerVariants.initial as (o: number) => { x: number })(504)).toMatchObject({ x: 504 });
  });
});

describe("[MB2-PRIM] sheetVariants", () => {
  type V = { y?: number | string; opacity?: number; transition?: { duration?: number; ease?: unknown } };
  const at = (k: "initial" | "animate" | "exit", reduced: boolean) =>
    (sheetVariants[k] as (r: boolean) => V)(reduced);

  it("[MB2-PRIM7] entra desde abajo en 300 ms (ease-out) y sale en 220 (ease-in), solo con transform", () => {
    expect(at("initial", false)).toEqual({ y: "100%" });
    expect(at("animate", false)).toEqual({ y: 0, transition: { duration: DUR.slow, ease: EASE_OUT } });
    expect(at("exit", false)).toEqual({ y: "100%", transition: { duration: DUR.base, ease: EASE_IN } });
    expect(DUR.slow).toBe(0.3);
    expect(DUR.base).toBe(0.22);
    // Solo transform (y) en todos los estados: nada de height/top que haga layout.
    for (const k of ["initial", "animate", "exit"] as const) {
      for (const r of [false, true]) {
        expect(Object.keys(at(k, r)).filter((p) => p !== "transition")).toEqual(["y"]);
      }
    }
  });

  it("[MB2-PRIM8] con reduced motion: el estado final de una (sin desplazamiento ni duración)", () => {
    expect(at("initial", true)).toEqual({ y: 0 });
    expect(at("animate", true)).toEqual({ y: 0, transition: { duration: 0 } });
    expect(at("exit", true)).toEqual({ y: 0, transition: { duration: 0 } });
  });
});
