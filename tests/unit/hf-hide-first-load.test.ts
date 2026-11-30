/**
 * [HF-HIDE-B1..2] First load de /agenda con la X «No mostrar» (hotfix del 29-nov). /agenda está a < 1 kB del tope de
 * 180 kB gz (grupo workspace): al first load entra SOLO `components/agenda/grid/hide-cancelled.tsx` (contexto + botón);
 * la confirmación, `useSaveAction` y la action van en el chunk diferido `hide-cancelled-run.tsx`.
 *
 * Método (el de [GA-LOAD-BX1]): clausura ESTÁTICA de imports de valor desde la frontera cliente de /agenda
 * (`agenda-from-wire.tsx`), sin seguir `import()` (chunks aparte) ni entrar a `"use server"`. El peso real lo mide
 * `npm run perf:bundle` sobre el build aislado; acá se fija un techo del módulo nuevo (esbuild, minificado, gz,
 * todo lo demás externo): medido 454 B el 29-nov; el aporte total a /agenda (card + AgendaClient + este) midió
 * ~0,45 kB gz con el mismo método.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";
import { abs, rel, resolveLocal } from "@/tests/helpers/import-graph";

const ENTRY = "app/(app)/agenda/agenda-from-wire.tsx";
const HIDE_MODULE = "components/agenda/grid/hide-cancelled.tsx";
const HIDE_MODULE_GZ_MAX = 520;
const DEFERRED = [
  "components/agenda/grid/hide-cancelled-run.tsx",
  "lib/agenda-hide-actions.ts",
  "lib/agenda-hide-internal.ts",
  "hooks/use-save-action.ts",
] as const;

const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
const isUseServer = (src: string) => /^\s*["']use server["'];?/.test(strip(src).trimStart());
function staticSpecifiers(src: string): string[] {
  const code = strip(src);
  const out: string[] = [];
  const clause = /((?:(?!\n\s*(?:import|export)\b)[^;=])*?)/.source;
  const re = new RegExp(`^\\s*(import|export)\\s+(type\\s+)?${clause}\\s*from\\s*["']([^"']+)["']`, "gm");
  for (const m of code.matchAll(re)) if (!m[2]) out.push(m[4]);
  for (const m of code.matchAll(/^\s*import\s*["']([^"']+)["']/gm)) out.push(m[1]);
  return out;
}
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
      if (local && !seen.has(local)) {
        seen.add(local);
        queue.push(local);
      }
    }
  }
  return new Set([...seen].map(rel));
}

describe("[HF-HIDE-B] /agenda: la X «No mostrar» entra liviana al first load", () => {
  const reach = closure(ENTRY);

  it("[HF-HIDE-B1] la X está en el first load (el guard no pasa en vacío) y lo pesado no", () => {
    expect(reach.has("components/agenda/agenda-client.tsx")).toBe(true);
    expect(reach.has(HIDE_MODULE)).toBe(true);
    for (const f of DEFERRED) expect(reach.has(f), f).toBe(false);
  });

  it(`[HF-HIDE-B2] el módulo de la X pesa ≤ ${HIDE_MODULE_GZ_MAX} B gz (minificado, el resto externo)`, async () => {
    const out = await build({
      entryPoints: [abs(HIDE_MODULE)],
      bundle: true,
      write: false,
      minify: true,
      format: "esm",
      platform: "browser",
      jsx: "automatic",
      logLevel: "silent",
      plugins: [
        {
          name: "solo-hide",
          setup(b) {
            b.onResolve({ filter: /.*/ }, (a) => (a.kind === "entry-point" ? undefined : { path: a.path, external: true }));
          },
        },
      ],
    });
    const code = out.outputFiles[0]?.text ?? "";
    expect(code).toContain("No mostrar en la agenda");
    const bytes = gzipSync(code).length;
    expect(bytes, `hide-cancelled.tsx: ${bytes} B gz`).toBeLessThanOrEqual(HIDE_MODULE_GZ_MAX);
  });
});
