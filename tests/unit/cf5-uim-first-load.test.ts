/**
 * [CF5-UIM] El drawer de imputar y el hook de reintegro NO suman al first load (brief de UIM: «`/pacientes/[id]` está
 * en ~178,5 de 180 kB: el drawer de imputar y el hook de reintegro van con `next/dynamic` o import diferido»).
 *
 * Mismo método que los guards de T5/CF2 (`online-payments-first-load-guard`, `cf2-first-load-guard`): `check-bundle-budget`
 * mide recién con `next build` (y no cuenta los chunks de `next/dynamic`), así que un import estático «cómodo» se vería
 * tarde. Clausura ESTÁTICA (first load: `import`/`export … from` de valor; no sigue `import()` ni entra a `"use server"`)
 * contra clausura COMPLETA (también `import()` / `next/dynamic`). «Diferido» = en la completa y no en la estática.
 *
 * - `/pacientes/[id]` y `/agenda`: ni el drawer ni el hook en el first load (Facturación y la sección de plata del turno
 *   ya bajan por `import()`; el hook entra estático a ESOS chunks, que es diferido).
 * - `/cobros`: el hook sí es estático (las filas lo usan y la página es chica, techo ≤165 kB de §25.11); el drawer, no.
 * El número oficial sale de `next build` + `perf:bundle` en el gate de la ola.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { abs, rel, resolveLocal, valueSpecifiers } from "@/tests/helpers/import-graph";

const DRAWER = "components/payments/impute-charge-drawer.tsx";
const HOOK = "components/payments/use-refund-charge.tsx";

const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
const isUseServer = (src: string) => /^\s*["']use server["'];?/.test(stripComments(src).trimStart());

/** Specifiers ESTÁTICOS de valor (sin `import type`, sin `import()`). */
function staticSpecifiers(src: string): string[] {
  const code = stripComments(src);
  const out: string[] = [];
  for (const m of code.matchAll(/^\s*(import|export)\s+(type\s+)?([\s\S]*?)\s*from\s*["']([^"']+)["']/gm)) if (!m[2]) out.push(m[4]);
  for (const m of code.matchAll(/^\s*import\s*["']([^"']+)["']/gm)) out.push(m[1]);
  return out;
}

function closure(entry: string, full: boolean): Set<string> {
  const start = abs(entry);
  const seen = new Set<string>([start]);
  const queue = [start];
  while (queue.length) {
    const file = queue.shift()!;
    const src = readFileSync(file, "utf8");
    if (file !== start && isUseServer(src)) continue;
    for (const spec of full ? valueSpecifiers(src) : staticSpecifiers(src)) {
      const local = resolveLocal(spec, file);
      if (!local || seen.has(local)) continue;
      seen.add(local);
      queue.push(local);
    }
  }
  return new Set([...seen].map(rel));
}

describe("[CF5-UIM] first load", () => {
  it("[CF5-UIM12] /pacientes/[id]: el drawer de imputar y el hook de reintegro bajan diferidos", () => {
    const entry = "app/(app)/pacientes/[id]/page.tsx";
    const stat = closure(entry, false);
    const all = closure(entry, true);
    expect(stat.has(DRAWER)).toBe(false);
    expect(stat.has(HOOK)).toBe(false);
    expect(all.has(DRAWER)).toBe(true);
    expect(all.has(HOOK)).toBe(true);
  });

  it("[CF5-UIM12] /agenda: ídem (la sección de plata del turno ya es diferida)", () => {
    const entry = "app/(app)/agenda/page.tsx";
    const stat = closure(entry, false);
    expect(stat.has(DRAWER)).toBe(false);
    expect(stat.has(HOOK)).toBe(false);
    expect(closure(entry, true).has(DRAWER)).toBe(true);
  });

  it("[CF5-UIM12] /cobros: el drawer de imputar baja recién al tocar «Imputar a un turno»", () => {
    const entry = "app/(app)/cobros/page.tsx";
    expect(closure(entry, false).has(DRAWER)).toBe(false);
    expect(closure(entry, true).has(DRAWER)).toBe(true);
  });
});
