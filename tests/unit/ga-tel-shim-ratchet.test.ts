/**
 * [GA-TEL-RM*] GA WA2 · TEL-UI · Ratchet de imports de los shims `@deprecated` de teléfonos (wa2-design §A «Ratchets»).
 * `lib/phone-e164.ts` (WA-0, solo celulares AR) y `lib/phone-format.ts` (CZ) quedaron como shims de `lib/phone.ts`
 * (C-TEL-1) con el mismo comportamiento; los llamadores pasan a `lib/phone.ts` a medida que W2/W3 los adoptan. Solo baja.
 *
 * Qué cuenta: cada archivo de `app/**`, `components/**`, `lib/**`, `hooks/**` y `scripts/**` (`.ts`/`.tsx`/`.mjs`) que
 * importa (o re-exporta) cualquiera de los dos shims, con `@/lib/…` o ruta relativa; un archivo que importa los dos
 * cuenta 2. No cuentan los shims mismos ni `tests/**` (`tests/unit/phone-e164.test.ts` custodia el shim sin cambios y
 * tiene que seguir importándolo).
 *
 * Baseline (`ga-tel-shim-ratchet.baseline.json`): lo regraba el INTEGRADOR de cada ola con
 * `GA_TEL_RATCHET_WRITE=1 TZ=UTC npx vitest run tests/unit/ga-tel-shim-ratchet.test.ts` (reescribe conteos y deja
 * `measuredAt`, que se actualiza a mano).
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import baseline from "./ga-tel-shim-ratchet.baseline.json";

const ROOT = process.cwd();
const BASELINE_PATH = join(ROOT, "tests/unit/ga-tel-shim-ratchet.baseline.json");
const SHIMS = ["lib/phone-e164.ts", "lib/phone-format.ts"];
const DIRS = ["app", "components", "lib", "hooks", "scripts"];

function walk(dir: string, out: string[]) {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const n of entries) {
    const f = join(dir, n);
    if (statSync(f).isDirectory()) walk(f, out);
    else if (/\.(tsx?|mjs)$/.test(n)) out.push(f);
  }
}

/** Cuántos de los dos shims importa este texto (`import … from "…/phone-e164"`, `export … from`, `import("…")`). */
export function countShimImports(text: string): number {
  let n = 0;
  for (const shim of ["phone-e164", "phone-format"]) {
    const re = new RegExp(`(?:from\\s*|import\\s*\\(\\s*|import\\s+)["'](?:@/lib/|(?:\\.{1,2}/)+(?:lib/)?)${shim}(?:\\.ts)?["']`);
    if (re.test(text)) n++;
  }
  return n;
}

function measure(): Record<string, number> {
  const files: string[] = [];
  for (const d of DIRS) walk(join(ROOT, d), files);
  const out: Record<string, number> = {};
  for (const f of files.sort()) {
    const rel = relative(ROOT, f).split(sep).join("/");
    if (SHIMS.includes(rel)) continue;
    const n = countShimImports(readFileSync(f, "utf8"));
    if (n) out[rel] = n;
  }
  return out;
}

type Baseline = { measuredAt: string; count: number; files: Record<string, number> };
const base = baseline as Baseline;

describe("[GA-TEL-RM] ratchet de imports de los shims de teléfono (solo baja)", () => {
  const now = measure();
  const total = Object.values(now).reduce((a, b) => a + b, 0);

  it("[GA-TEL-RM1] ningún archivo sube ni aparece uno nuevo; el total no sube", () => {
    if (process.env.GA_TEL_RATCHET_WRITE === "1") {
      writeFileSync(BASELINE_PATH, `${JSON.stringify({ measuredAt: base.measuredAt, count: total, files: now }, null, 2)}\n`);
      return;
    }
    for (const [rel, n] of Object.entries(now)) {
      expect(n, `${rel}: ${n} > ${base.files[rel] ?? 0} (importá de lib/phone.ts)`).toBeLessThanOrEqual(base.files[rel] ?? 0);
    }
    expect(total).toBeLessThanOrEqual(base.count);
    if (total < base.count) console.info(`[GA-TEL-RM] bajó: ${base.count} → ${total}. Regrabar con GA_TEL_RATCHET_WRITE=1.`);
  });

  it("[GA-TEL-RM2] el contador detecta lo que dice (sin falso verde)", () => {
    expect(countShimImports(`import { normalizeArMobile } from "@/lib/phone-e164";`)).toBe(1);
    expect(countShimImports(`import { a } from "@/lib/phone-e164";\nimport { formatArPhone } from "../../lib/phone-format";`)).toBe(2);
    expect(countShimImports(`export { toArMobileE164 } from "./phone-e164";`)).toBe(1);
    expect(countShimImports(`const m = await import("@/lib/phone-format");`)).toBe(1);
    expect(countShimImports(`import { parsePhone } from "@/lib/phone";`)).toBe(0);
    expect(countShimImports(`// antes: lib/phone-e164.ts`)).toBe(0);
  });
});
