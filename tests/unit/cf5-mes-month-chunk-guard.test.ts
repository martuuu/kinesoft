/**
 * [CF5-MES-CHUNK] Ratchet del chunk del Mes (cf5-design-mes §5: «lo nuevo ≤ 9 kB gz, medido con esbuild como en
 * `cf2-first-load-guard`; el número final queda como ratchet»).
 *
 * Por qué un guard propio: `/agenda` está a <1 kB del tope de first load y por eso TODO lo de CF5-MES (toggle, panel del
 * día, modelos de Turnos y Carga, formateadores) vive en el chunk lazy `month` ([CF5-MES27] cuida que no se cuele al
 * first load). Pero el chunk también se descarga al entrar a Mes: si crece sin freno, el Mes tarda en pintar en el
 * celular de la Secretaria. `check-bundle-budget` no mide los chunks de `next/dynamic`, así que se mide acá.
 *
 * Método (el mismo de `cf2-first-load-guard`): clausura ESTÁTICA desde `month-view.tsx` menos la clausura estática del
 * first load CLIENTE de `/agenda` (eso ya está descargado: no es costo del Mes), sin entrar a `"use server"` (las actions
 * viajan como referencia). esbuild minificado y tree-shaken con solo `MonthView` exportado, el resto externo, gzip
 * menos los 20 B de un gzip vacío. Es una cota: en webpack el gzip comparte diccionario y pesa algo menos.
 *
 * Línea de base CF2 (sin los modos): medida el 10-nov sobre `b2dd0cc`, antes de MES-UI (la vista de CF2;
 * `lib/agenda-month-view-state` ya traía las funciones de MES-V, pero sin usarlas el tree-shaking las saca).
 *
 * CF5-ZF5 (ZM-7): el first load se mide desde `agenda-client.tsx` (la frontera `"use client"`), no desde `page.tsx`.
 * Desde la página, la clausura seguía los imports del SERVER (`agenda-page-loader` → `agenda-month-schemas` →
 * `agenda-month-types`) y descontaba del chunk módulos que el navegador no bajó (`agenda-client` importa
 * `agenda-month-types` solo como tipo): cualquier módulo nuevo compartido por el loader y la vista quedaba sin medir.
 * Re-medido con este método sobre `b2dd0cc` (extraído con `git archive`): 3.400 B (con `page.tsx` daba 3.401; ahora
 * cuenta también `lib/agenda-month-types.ts`).
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";
import { abs, rel, resolveLocal } from "@/tests/helpers/import-graph";

/** La frontera cliente: lo que el navegador ya bajó con el first load de `/agenda` (ZM-7). */
const FIRST_LOAD_ENTRY = "components/agenda/agenda-client.tsx";
const MONTH_ENTRY = "components/agenda/views/month-view.tsx";

/** Chunk del Mes de CF2 (antes de MES-UI, `b2dd0cc`), medido con este mismo método. */
const CF2_MONTH_CHUNK_BYTES = 3_400;
/** cf5-design-mes §5: techo de lo NUEVO de CF5-MES en el chunk. */
const MES_NEW_MAX_BYTES = 9_000;
/**
 * Ratchet: medido al cerrar MES-UI (10-nov) en 9.557 B gz (nuevo 6.156 B: la vista con los dos modos, el toggle, el
 * panel del día y lo de MES-V que ahora sí se usa) + ~3 % de aire. Se baja, no se sube sin decisión.
 * CF5-ZF5 (10-nov), ya con la frontera cliente y las correcciones ZM-1..6 (línea de estado, aviso de falla del extra,
 * «Pend.»/«▲», etiquetas del adelanto): 9.810 B gz (nuevo 6.410 B). El ratchet NO se subió: quedan 40 B de aire.
 */
const MONTH_CHUNK_RATCHET_BYTES = 9_850;

const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
const isUseServer = (src: string) => /^\s*["']use server["'];?/.test(stripComments(src).trimStart());

/** Specifiers ESTÁTICOS de valor (sin `import type`, sin `import()`); incluye `export … from`. */
function staticSpecifiers(src: string): string[] {
  const code = stripComments(src);
  const out: string[] = [];
  for (const m of code.matchAll(/^\s*(import|export)\s+(type\s+)?([\s\S]*?)\s*from\s*["']([^"']+)["']/gm)) {
    if (!m[2]) out.push(m[4]);
  }
  for (const m of code.matchAll(/^\s*import\s*["']([^"']+)["']/gm)) out.push(m[1]);
  return out;
}

/** Clausura estática desde `entry` (rutas relativas); no entra a `"use server"`. */
function closure(entry: string): Set<string> {
  const start = abs(entry);
  const seen = new Set<string>([start]);
  const queue = [start];
  while (queue.length) {
    const file = queue.shift()!;
    const src = readFileSync(file, "utf8");
    if (file !== start && isUseServer(src)) continue;
    for (const spec of staticSpecifiers(src)) {
      const local = resolveLocal(spec, file);
      if (!local || seen.has(local)) continue;
      seen.add(local);
      queue.push(local);
    }
  }
  return new Set([...seen].map(rel));
}

/** gzip (−20 B fijos) de `entry` con solo `counted` adentro: minificado, tree-shaken, el resto externo. */
async function measure(entry: string, counted: ReadonlySet<string>): Promise<number> {
  const out = await build({
    stdin: { contents: entry, resolveDir: process.cwd(), loader: "ts" },
    bundle: true,
    write: false,
    minify: true,
    treeShaking: true,
    format: "esm",
    platform: "browser",
    jsx: "automatic",
    logLevel: "silent",
    plugins: [
      {
        name: "solo-mes",
        setup(b) {
          b.onResolve({ filter: /.*/ }, (a) => {
            if (a.kind === "entry-point") return undefined;
            const local = a.path.startsWith("/") ? a.path : resolveLocal(a.path, a.importer || abs("x.ts"));
            if (local && existsSync(local) && counted.has(rel(local))) return { path: local };
            return { path: a.path, external: true, sideEffects: false };
          });
        },
      },
    ],
  });
  const code = out.outputFiles[0]?.text ?? "";
  return Math.max(0, gzipSync(code).length - gzipSync("").length);
}

const firstLoad = closure(FIRST_LOAD_ENTRY);
const monthStatics = closure(MONTH_ENTRY);
/** Lo que descarga el chunk del Mes: lo suyo menos lo que el first load ya trajo, sin actions de server. */
const counted = new Set(
  [...monthStatics].filter((f) => !firstLoad.has(f) && !isUseServer(readFileSync(abs(f), "utf8")))
);

describe("[CF5-MES-CHUNK] chunk del Mes: lo nuevo de CF5 ≤ 9 kB gz", () => {
  it("sanidad: el Mes no está en el first load y el chunk trae sus módulos (no pasa en vacío)", () => {
    expect(firstLoad.has("components/agenda/agenda-client.tsx")).toBe(true);
    // [CF5-ZF5-7] ZM-7: el first load es el del CLIENTE: ni el loader ni los schemas del server se descuentan, y
    // `agenda-month-types` (que el cliente importa solo como tipo) se cuenta en el chunk.
    expect(firstLoad.has("lib/agenda-page-loader.ts")).toBe(false);
    expect(counted.has("lib/agenda-month-types.ts")).toBe(true);
    expect(firstLoad.has(MONTH_ENTRY)).toBe(false);
    for (const f of [
      MONTH_ENTRY,
      "components/agenda/views/month-mode-toggle.tsx",
      "components/agenda/views/month-day-panel.tsx",
      "lib/agenda-month-view-state.ts",
    ]) {
      expect(counted.has(f), `${f} debería viajar en el chunk del Mes`).toBe(true);
    }
    // La action es una referencia de server: no se cuenta su código.
    expect(counted.has("lib/agenda-month.ts")).toBe(false);
  });

  it(`lo nuevo (chunk − CF2 ${CF2_MONTH_CHUNK_BYTES} B) ≤ ${MES_NEW_MAX_BYTES} B gz y el chunk ≤ ratchet ${MONTH_CHUNK_RATCHET_BYTES} B`, async () => {
    const bytes = await measure(`export { MonthView } from ${JSON.stringify(abs(MONTH_ENTRY))};`, counted);
    const added = bytes - CF2_MONTH_CHUNK_BYTES;
    const detail = `chunk del Mes: ${bytes} B gz (CF2 ${CF2_MONTH_CHUNK_BYTES}, nuevo ${added}); contados: ${[...counted].join(", ")}`;
    expect(bytes, detail).toBeGreaterThan(CF2_MONTH_CHUNK_BYTES);
    expect(added, detail).toBeLessThanOrEqual(MES_NEW_MAX_BYTES);
    expect(bytes, detail).toBeLessThanOrEqual(MONTH_CHUNK_RATCHET_BYTES);
  });
});
