/**
 * CF5-P (§32, CF5b A-W1) · los archivos de pacientes (`components/patients/**`, salvo `evoluciones-view.tsx`, de CF5-H)
 * quedan en cero para los dos ratchets del guardado (`unguardedTransitions`, `primaryActionWithoutBusy`): toda escritura
 * pasa por `useSaveAction` y cada botón principal que se deshabilita mientras guarda lleva `busy`.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { formatOffenders, loadScanFiles, saveOffenders } from "../helpers/save-scan";
import { abs, rel, resolveLocal } from "../helpers/import-graph";

const ROOT = process.cwd();
const EXCLUDED = new Set(["components/patients/profile/views/evoluciones-view.tsx"]);

function walk(dir: string, out: string[]) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(name)) out.push(relative(ROOT, full).split(sep).join("/"));
  }
}

const P_FILES: string[] = [];
walk(join(ROOT, "components/patients"), P_FILES);

describe("[CF5-P4] ratchets del guardado en cero", () => {
  it("components/patients/** (salvo evoluciones-view, de CF5-H)", () => {
    const files = P_FILES.filter((f) => !EXCLUDED.has(f));
    expect(files.length).toBeGreaterThan(20);
    const off = saveOffenders(loadScanFiles(files));
    expect(off, formatOffenders(off)).toEqual([]);
  });
});

/**
 * `/pacientes/[id]` está en 178,9 de 180 kB de first load. `useSaveAction` arrastra el step-up, la red y el reporte
 * (~20 módulos): en los archivos de pacientes que entran ESTÁTICOS a esa página (hero, compartir con un profesional)
 * va un try/catch explícito en lugar del hook, y la lógica nueva de Turnos vive en la pestaña diferida. Clausura
 * estática (como `cf5-uim-first-load`): `import`/`export … from` de valor, sin `import()` ni entrar a "use server".
 */
describe("[CF5-P4] /pacientes/[id] no suma first load", () => {
  it("ni el hook del guardado ni la lógica de Turnos entran estáticos a la página", () => {
    const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
    const isUseServer = (src: string) => /^\s*["']use server["'];?/.test(strip(src).trimStart());
    const specs = (src: string) => {
      const code = strip(src);
      const out: string[] = [];
      for (const m of code.matchAll(/^\s*(import|export)\s+(type\s+)?([\s\S]*?)\s*from\s*["']([^"']+)["']/gm)) if (!m[2]) out.push(m[4]);
      for (const m of code.matchAll(/^\s*import\s*["']([^"']+)["']/gm)) out.push(m[1]);
      return out;
    };
    const start = abs("app/(app)/pacientes/[id]/page.tsx");
    const seen = new Set([start]);
    const queue = [start];
    while (queue.length) {
      const file = queue.shift()!;
      const src = readFileSync(file, "utf8");
      if (file !== start && isUseServer(src)) continue;
      for (const s of specs(src)) {
        const local = resolveLocal(s, file);
        if (!local || seen.has(local)) continue;
        seen.add(local);
        queue.push(local);
      }
    }
    const stat = new Set([...seen].map(rel));
    expect(stat.has("components/patients/profile/hero.tsx")).toBe(true); // control: la clausura llega al hero
    expect(stat.has("hooks/use-save-action.ts")).toBe(false);
    expect(stat.has("components/patients/profile/views/turnos-view-logic.ts")).toBe(false);
    expect(stat.has("components/agenda/booking-drawer/status-actions.tsx")).toBe(false);
  });
});
