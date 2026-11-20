import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  clockAt,
  dayMode,
  deckProgress,
  hzFrame,
  hzProgress,
  hzSectionHeight,
  hzUnits,
} from "@/components/marketing/home/day-scroll-logic";

/**
 * [GA-HOME-R] «Un día en tu consultorio» atado al scroll (WEB-HOME-R, 20-nov). La lógica pura de la isla
 * (`day-scroll-logic.ts`) es la del script del prototipo aprobado (`brand-kit/prototipos/lab-4-sistema/landing-home.html`):
 * acá se fija el modo según la ventana, el reparto del scroll y que la isla no entre al JS inicial de `/`.
 */

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

describe("[GA-HOME-R] modo según la ventana", () => {
  it("[GA-HOME-R1] escritorio ≥ 1024 × 620 → tira horizontal; más bajo, apilado", () => {
    expect(dayMode(1728, 1000, true)).toBe("hz");
    expect(dayMode(1440, 900, true)).toBe("hz");
    expect(dayMode(1366, 768, true)).toBe("hz");
    expect(dayMode(1024, 620, true)).toBe("hz");
    expect(dayMode(1440, 619, true)).toBe("");
  });

  it("[GA-HOME-R2] celular / tablet con alto ≥ 600 → mazo; más bajo, apilado", () => {
    expect(dayMode(390, 844, true)).toBe("deck");
    expect(dayMode(1023, 768, true)).toBe("deck");
    expect(dayMode(390, 599, true)).toBe("");
  });

  it("[GA-HOME-R3] con movimiento reducido no hay modo: paneles apilados y todo visible", () => {
    for (const [w, h] of [
      [1728, 1000],
      [390, 844],
    ]) {
      expect(dayMode(w, h, false)).toBe("");
    }
  });
});

describe("[GA-HOME-R] progreso según el scroll (modo hz)", () => {
  it("[GA-HOME-R4] alto de la sección: (unidades × 0,62 + 1) pantallas, como el prototipo", () => {
    expect(hzUnits(4)).toBeCloseTo(9.1, 5);
    expect(hzSectionHeight(4, 1000)).toBeCloseTo(6642, 0);
    expect(hzSectionHeight(4, 768)).toBeCloseTo(5101.06, 1);
  });

  it("[GA-HOME-R5] el avance va de 0 (la sección recién llega arriba) a 1 (su final toca el pie de la ventana)", () => {
    const H = hzSectionHeight(4, 1000);
    expect(hzProgress(200, H, 1000)).toBe(0);
    expect(hzProgress(0, H, 1000)).toBe(0);
    expect(hzProgress(-(H - 1000) / 2, H, 1000)).toBeCloseTo(0.5, 5);
    expect(hzProgress(-(H - 1000), H, 1000)).toBe(1);
    expect(hzProgress(-H * 2, H, 1000)).toBe(1);
  });

  it("[GA-HOME-R6] al empezar se ve la portada; al terminar, el último panel entero con su escena completa", () => {
    const a = hzFrame(0, 4);
    expect(a.x).toBe(0);
    expect(a.panels.every((p) => p.e === 0 && p.p === 0)).toBe(true);
    const z = hzFrame(1, 4);
    expect(z.x).toBeCloseTo(4, 5);
    expect(z.panels.every((p) => p.e === 1 && p.p === 1)).toBe(true);
  });

  it("[GA-HOME-R7] los paneles entran de a uno y en orden; la escena arranca a mitad del viaje", () => {
    let prevX = -1;
    for (let q = 0; q <= 1.0001; q += 0.01) {
      const f = hzFrame(q, 4);
      expect(f.x).toBeGreaterThanOrEqual(prevX - 1e-9);
      prevX = f.x;
      // Nunca entra un panel antes de que el anterior haya llegado.
      for (let i = 1; i < 4; i++) if (f.panels[i].e > 0) expect(f.panels[i - 1].e).toBe(1);
      // La escena de un panel no corre mientras el panel todavía no llegó a la mitad del viaje.
      for (const p of f.panels) if (p.e < 0.1) expect(p.p).toBe(0);
    }
  });

  it("[GA-HOME-R8] mazo: la escena corre mientras el separador sube y termina antes de que el panel se vaya", () => {
    expect(deckProgress(844, 523, 844)).toBe(0);
    expect(deckProgress(-600, 523, 844)).toBe(1);
    const mid = deckProgress(0, 523, 844);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1);
  });

  it("[GA-HOME-R9] el reloj corre los 3 minutos previos y termina en la hora del panel", () => {
    expect(clockAt("08:10", 0)).toBe("08:07");
    expect(clockAt("08:10", 1)).toBe("08:10");
    expect(clockAt("10:00", 0)).toBe("09:57");
    expect(clockAt("19:40", 0.5)).toBe("19:38");
  });
});

describe("[GA-HOME-R] la isla no suma al JS inicial y no esconde nada", () => {
  it("[GA-HOME-R10] el cargador trae la isla con import() diferido; ningún server component la importa", () => {
    const loader = strip(read("components/marketing/home/day-scroll-loader.tsx"));
    expect(loader).toMatch(/^"use client";/);
    expect(loader).toMatch(/import\("\.\/day-scroll"\)/);
    expect(loader).not.toMatch(/from "\.\/day-scroll"/);
    expect(loader).toMatch(/requestIdleCallback/);
    for (const f of ["home-page.tsx", "day.tsx"]) {
      expect(strip(read(`components/marketing/home/${f}`))).not.toMatch(/from "\.\/day-scroll"/);
    }
  });

  it("[GA-HOME-R11] sin matchMedia (ratchet de MB2) y sin librerías", () => {
    for (const f of ["day-scroll.tsx", "day-scroll-loader.tsx", "day-scroll-logic.ts"]) {
      const code = strip(read(`components/marketing/home/${f}`));
      expect(code).not.toMatch(/matchMedia/);
      for (const m of code.matchAll(/from "([^"]+)"/g)) expect(m[1]).toMatch(/^(react|\.\/day-scroll-logic)$/);
    }
  });

  it("[GA-HOME-R12] lo que fija y mueve vive bajo la clase de la isla y sin movimiento reducido", () => {
    const css = read("components/marketing/home/home.module.css");
    // Ninguna regla con `day-hz` / `day-deck` fuera de `prefers-reduced-motion: no-preference`.
    const blocks = css.split("@media (prefers-reduced-motion: no-preference)");
    expect(blocks[0]).not.toMatch(/html\.day-(hz|deck)/);
    expect(css).toMatch(/:global\(html\.day-hz\) \.dayPin \{\s*position: sticky;/);
    expect(css).toMatch(/:global\(html\.day-deck\) \.pn:not\(\.pnIntro\) \{\s*position: sticky;/);
    // El sensor que la isla lee en vez de `matchMedia`.
    expect(css).toMatch(/@media \(prefers-reduced-motion: no-preference\) \{\s*\.day \{\s*scroll-margin-bottom: 1px;/);
  });
});
