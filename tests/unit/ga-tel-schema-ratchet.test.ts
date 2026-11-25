/**
 * [GA-TEL-RS*] GA WA2 · TEL-UI · Ratchet de schemas de teléfono sueltos (wa2-design §A «Ratchets»). Solo baja; meta 0:
 * todo teléfono que entra pasa por `phoneField` / `phonePatchField` (`lib/phone-schema.ts`, C-TEL-2) y se guarda en
 * E.164 (D-TEL-2).
 *
 * Qué cuenta, en `lib/**` `.ts` sin comentarios: cada clave zod `/(phone|whatsapp)\w*\s*:\s*z\.string/i` (el `\s*`
 * cruza saltos de línea: `phone: z\n  .string()` no cuenta como `z.string`, pero `phone:\n  z.string()` sí). Un
 * `phoneField(…)` no matchea por construcción. Escape para un schema que NO es de entrada (un snapshot que se relee con
 * lectura tolerante, por ejemplo): `// phone-schema-ok: <motivo>` en la línea o en la de arriba.
 *
 * Baseline (`ga-tel-schema-ratchet.baseline.json`): lo regraba el INTEGRADOR de cada ola con
 * `GA_TEL_RATCHET_WRITE=1 TZ=UTC npx vitest run tests/unit/ga-tel-schema-ratchet.test.ts` (reescribe conteos y deja
 * `measuredAt`, que se actualiza a mano).
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import baseline from "./ga-tel-schema-ratchet.baseline.json";

const ROOT = process.cwd();
const BASELINE_PATH = join(ROOT, "tests/unit/ga-tel-schema-ratchet.baseline.json");
const KEY = /(phone|whatsapp)\w*\s*:\s*z\.string/gi;
const ESCAPE = /phone-schema-ok:\s*\S/;

function walk(dir: string, out: string[]) {
  for (const n of readdirSync(dir)) {
    const f = join(dir, n);
    if (statSync(f).isDirectory()) walk(f, out);
    else if (/\.ts$/.test(n) && !n.endsWith(".d.ts")) out.push(f);
  }
}

/** Saca los comentarios de bloque y de línea, conservando los saltos (para que las líneas sigan alineadas). */
function stripComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:"'`])\/\/[^\n]*/g, (m, pre: string) => pre + " ".repeat(m.length - pre.length));
}

export function countLooseSchemas(text: string): number {
  const lines = text.split("\n");
  const code = stripComments(text);
  let n = 0;
  for (const m of code.matchAll(KEY)) {
    const line = code.slice(0, m.index ?? 0).split("\n").length - 1;
    if (ESCAPE.test(lines[line] ?? "") || ESCAPE.test(lines[line - 1] ?? "")) continue;
    n++;
  }
  return n;
}

function measure(): Record<string, number> {
  const files: string[] = [];
  walk(join(ROOT, "lib"), files);
  const out: Record<string, number> = {};
  for (const f of files.sort()) {
    const n = countLooseSchemas(readFileSync(f, "utf8"));
    if (n) out[relative(ROOT, f).split(sep).join("/")] = n;
  }
  return out;
}

type Baseline = { measuredAt: string; count: number; files: Record<string, number> };
const base = baseline as Baseline;

describe("[GA-TEL-RS] ratchet de schemas de teléfono sueltos (solo baja)", () => {
  const now = measure();
  const total = Object.values(now).reduce((a, b) => a + b, 0);

  it("[GA-TEL-RS1] ningún archivo sube ni aparece uno nuevo; el total no sube", () => {
    if (process.env.GA_TEL_RATCHET_WRITE === "1") {
      writeFileSync(BASELINE_PATH, `${JSON.stringify({ measuredAt: base.measuredAt, count: total, files: now }, null, 2)}\n`);
      return;
    }
    for (const [rel, n] of Object.entries(now)) {
      expect(n, `${rel}: ${n} > ${base.files[rel] ?? 0} (usá phoneField / phonePatchField de lib/phone-schema.ts)`).toBeLessThanOrEqual(base.files[rel] ?? 0);
    }
    expect(total).toBeLessThanOrEqual(base.count);
    if (total < base.count) console.info(`[GA-TEL-RS] bajó: ${base.count} → ${total}. Regrabar con GA_TEL_RATCHET_WRITE=1.`);
  });

  it("[GA-TEL-RS2] el contador detecta lo que dice (sin falso verde)", () => {
    const sample = [
      `const A = z.object({ phone: z.string().max(40) });`,
      `const B = z.object({ contactWhatsapp:\n  z.string().nullable() });`,
      `const C = z.object({ phone: phoneField({ optional: true }) });`,
      `const D = z.object({ email: z.string() });`,
      `// phone: z.string() en un comentario no cuenta`,
      `/* whatsapp: z.string() */`,
      `// phone-schema-ok: snapshot de lectura tolerante\nconst E = z.object({ phone: z.string() });`,
      `const F = { url: "https://x.test" , whatsappNumber: z.string() };`,
    ].join("\n");
    expect(countLooseSchemas(sample)).toBe(3);
  });
});
