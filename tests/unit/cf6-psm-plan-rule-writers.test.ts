/**
 * [CF6-PSM-RW] CF6b W1 · PSM-T · guard estático de C-PSM2 + C-PSM16 (ADR-052, M38). Diseño: `wip-20/cf6-design-psm.md`
 * §B.3 y enmiendas P0-10 / P0-15. Molde: `tests/unit/cf6-exercise-read-guard.test.ts` (sin comentarios, `lib/` y `app/`).
 *
 * C-PSM2 (literal): «`createPlanInTx` resuelve en una sentencia la versión vigente del responsable (o la del consultorio) y
 * escribe `TreatmentProgram.planRuleId` en el mismo INSERT, solo si la versión tiene seña o multa distinta de NONE. Ningún
 * otro camino escribe `planRuleId` (lo custodia un test estático), salvo la acción explícita de C-PSM16 si se aprueba.»
 * C-PSM16 (aprobada el 17-nov): «Aplicar la regla vigente» escribe `planRuleId` solo si está NULL. P0-10: la action va en
 * `lib/plans-edit.ts` (`"use server"`) y su `*InTx` en `lib/plans-edit-internal.ts` (PSM-PLAN).
 *
 * Qué es «escribir `planRuleId`» de un plan:
 *   - SQL: un `INSERT INTO "TreatmentProgram"` o un `UPDATE "TreatmentProgram"` cuya sentencia nombra `"planRuleId"`;
 *   - Prisma: `.treatmentProgram.(create|createMany|update|updateMany|upsert)(` con `planRuleId` en su argumento.
 * Leer (`select`, `json_agg`, la allowlist del export de P0-18) no es escribir. `BookingFee.planRuleId` y
 * `PlanDeposit.planRuleId` no son la foto del plan: no cuentan.
 *
 *   [CF6-PSM-RW1] (guarda) todo escritor de la foto está en la allowlist de lo que va a existir: `createPlanInTx` y la
 *                 action de C-PSM16 (`plans-edit.ts` / `plans-edit-internal.ts`). Verde hoy (nadie escribe).
 *   [CF6-PSM-RW2] (PSM-PLAN, dado vuelta en W2c) `createPlanInTx` escribe `planRuleId` en el INSERT del plan.
 *   [CF6-PSM-RW3] (PSM-PLAN, dado vuelta en W2c) la acción de C-PSM16 existe y escribe `planRuleId` solo si está NULL
 *                 (`"planRuleId" IS NULL` en el WHERE del UPDATE, o `planRuleId: null` DENTRO del `where` de Prisma:
 *                 W1-REV-4; `[CF6-PSM-RW4]` prueba que el detector no acepta el null en `data`).
 */
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(__dirname, "..", "..");

function walk(dir: string, acc: string[] = []): string[] {
  if (!existsSync(dir)) return acc;
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, acc);
    else if (/\.(ts|tsx)$/.test(name)) acc.push(p);
  }
  return acc;
}

/** Comentarios fuera, strings y templates intactos (copia de `cf6-exercise-read-guard.test.ts`). */
function stripComments(src: string): string {
  let out = "";
  let mode: "code" | "sq" | "dq" | "tpl" | "line" | "block" = "code";
  const tplBraces: number[] = [];
  let braces = 0;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    const d = src[i + 1];
    if (mode === "line") {
      if (c === "\n") {
        mode = "code";
        out += c;
      }
      continue;
    }
    if (mode === "block") {
      if (c === "*" && d === "/") {
        mode = "code";
        i++;
      } else if (c === "\n") out += c;
      continue;
    }
    if (mode === "sq" || mode === "dq") {
      out += c;
      if (c === "\\") {
        out += d ?? "";
        i++;
      } else if (c === "\n" || (mode === "sq" ? c === "'" : c === '"')) mode = "code";
      continue;
    }
    if (mode === "tpl") {
      out += c;
      if (c === "\\") {
        out += d ?? "";
        i++;
      } else if (c === "`") mode = "code";
      else if (c === "$" && d === "{") {
        out += d;
        i++;
        braces++;
        tplBraces.push(braces);
        mode = "code";
      }
      continue;
    }
    if (c === "/" && d === "/") {
      mode = "line";
      i++;
      continue;
    }
    if (c === "/" && d === "*") {
      mode = "block";
      i++;
      continue;
    }
    out += c;
    if (c === "\\") {
      out += d ?? "";
      i++;
    } else if (c === "'") mode = "sq";
    else if (c === '"') mode = "dq";
    else if (c === "`") mode = "tpl";
    else if (c === "{") braces++;
    else if (c === "}") {
      if (tplBraces.length > 0 && tplBraces[tplBraces.length - 1] === braces) {
        tplBraces.pop();
        mode = "tpl";
      }
      braces--;
    }
  }
  return out;
}

type Src = { rel: string; code: string };
const SOURCES: Src[] = [...walk(join(ROOT, "lib")), ...walk(join(ROOT, "app"))].map((f) => ({
  rel: relative(ROOT, f).split("\\").join("/"),
  code: stripComments(readFileSync(f, "utf8")),
}));

function enclosingFn(code: string, at: number): string {
  const head = code.slice(0, at);
  // Solo declaraciones `function` (las arrow internas, p. ej. `runTx`, cambiarían de nombre sin cambiar de dueño).
  const re = /function\s+([A-Za-z0-9_$]+)/g;
  let name = "<módulo>";
  for (let m = re.exec(head); m; m = re.exec(head)) name = m[1];
  return name;
}

/** El argumento de la llamada que abre en `open` (paréntesis balanceados). */
function callArgs(code: string, open: number): string {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if (code[i] === "(") depth++;
    else if (code[i] === ")" && --depth === 0) return code.slice(open, i + 1);
  }
  return code.slice(open);
}

type Writer = { file: string; fn: string; text: string };

function planRuleWriters(): Writer[] {
  const out: Writer[] = [];
  for (const s of SOURCES) {
    // SQL: la sentencia es el template que rodea al INSERT/UPDATE.
    const sql = /(INSERT\s+INTO|UPDATE)\s+"TreatmentProgram"/g;
    for (let m = sql.exec(s.code); m; m = sql.exec(s.code)) {
      const end = s.code.indexOf("`", m.index);
      const stmt = s.code.slice(m.index, end < 0 ? undefined : end);
      if (/"planRuleId"/.test(stmt)) out.push({ file: s.rel, fn: enclosingFn(s.code, m.index), text: stmt });
    }
    // Prisma.
    const orm = /\.treatmentProgram\.(create|createMany|update|updateMany|upsert)\s*\(/g;
    for (let m = orm.exec(s.code); m; m = orm.exec(s.code)) {
      const args = callArgs(s.code, m.index + m[0].length - 1);
      if (/\bplanRuleId\b/.test(args)) out.push({ file: s.rel, fn: enclosingFn(s.code, m.index), text: args });
    }
  }
  return out;
}

/** Lo que VA a existir (C-PSM2 + C-PSM16). Una fila nueva es una decisión de diseño, no un default. */
function allowed(w: Writer): boolean {
  if (w.file === "lib/plans-engine-internal.ts" && w.fn === "createPlanInTx") return true;
  // C-PSM16 (P0-10): la action en plans-edit.ts y su *InTx en plans-edit-internal.ts; el nombre lo pone PSM-PLAN, pero
  // tiene que decir lo que hace («aplicar la regla»).
  if ((w.file === "lib/plans-edit-internal.ts" || w.file === "lib/plans-edit.ts") && /apply/i.test(w.fn) && /rule/i.test(w.fn)) return true;
  return false;
}

describe("[CF6-PSM-RW] C-PSM2 + C-PSM16: quién escribe la foto del plan (`TreatmentProgram.planRuleId`)", () => {
  it("[CF6-PSM-RW0] el escaneo ve los escritores de TreatmentProgram (si no, el resto pasa en vacío)", () => {
    const engine = SOURCES.find((s) => s.rel === "lib/plans-engine-internal.ts");
    expect(engine?.code).toMatch(/INSERT\s+INTO\s+"TreatmentProgram"|\.treatmentProgram\.create\s*\(/);
    // El detector reconoce una escritura de la foto (fixture sintético, sin tocar el repo).
    const fake = stripComments('async function x(tx) { await tx.$executeRaw`UPDATE "TreatmentProgram" SET "planRuleId" = ${r}`; }');
    expect(/(INSERT\s+INTO|UPDATE)\s+"TreatmentProgram"[^`]*"planRuleId"/.test(fake)).toBe(true);
  });

  it("[CF6-PSM-RW1] solo `createPlanInTx` y la acción de C-PSM16 escriben `planRuleId`", () => {
    const bad = planRuleWriters()
      .filter((w) => !allowed(w))
      .map((w) => `${w.file}#${w.fn}`);
    expect(bad).toEqual([]);
  });

  it("[CF6-PSM-RW2] PSM-PLAN: `createPlanInTx` escribe la foto en el INSERT del plan", () => {
    const w = planRuleWriters().filter((x) => x.file === "lib/plans-engine-internal.ts" && x.fn === "createPlanInTx");
    expect(w.length).toBeGreaterThan(0);
  });

  it("[CF6-PSM-RW3] PSM-PLAN: «Aplicar la regla vigente» (C-PSM16) escribe la foto solo si está NULL", () => {
    const w = planRuleWriters().filter((x) => x.file === "lib/plans-edit-internal.ts" || x.file === "lib/plans-edit.ts");
    expect(w.length).toBeGreaterThan(0);
    for (const x of w) {
      expect(allowed(x), `${x.file}#${x.fn}`).toBe(true);
      // W1-REV-4: el null tiene que estar en el FILTRO (el `where` de Prisma o el WHERE del SQL). Antes bastaba
      // `planRuleId: null` en cualquier lugar del argumento, y eso aceptaba un `data: { planRuleId: null }` (borrar la foto).
      expect(x.text, `${x.file}#${x.fn}`).toMatch(/\bwhere:\s*\{[^}]*\bplanRuleId:\s*null\b|\bWHERE\b[\s\S]*"planRuleId"\s+IS\s+NULL/);
    }
  });

  it("[CF6-PSM-RW4] (W1-REV-4) el detector de RW3 exige el null en el filtro, no en `data`", () => {
    const re = /\bwhere:\s*\{[^}]*\bplanRuleId:\s*null\b|\bWHERE\b[\s\S]*"planRuleId"\s+IS\s+NULL/;
    expect(re.test("({ where: { planRuleId: null, id: p.id }, data: { planRuleId: r } })")).toBe(true);
    expect(re.test('UPDATE "TreatmentProgram" SET "planRuleId" = $1 WHERE "id" = $2 AND "planRuleId" IS NULL')).toBe(true);
    expect(re.test("({ where: { id: p.id }, data: { planRuleId: null } })")).toBe(false);
    expect(re.test('UPDATE "TreatmentProgram" SET "planRuleId" = $1 WHERE "id" = $2')).toBe(false);
  });
});
