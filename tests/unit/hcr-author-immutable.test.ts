/**
 * BC2 · HC por registro (M32, ADR-046) · K-SCOPE (W1). Test ESTÁTICO de W0-REV-1 (default del orquestador, 13-nov: M32
 * no se edita): ningún código cambia `PatientFile.authorPractitionerId` ni `PatientClinicalSummary.authorPractitionerId`
 * una vez puesto. El autor se fija en el ALTA (create / la rama `create` de un upsert) o en el backfill de M32 (SQL de
 * `prisma/migrations`, que no se escanea).
 *
 * Por qué: el trigger de M32 valida «FILE solo del mismo autor» solo en el INSERT del grant; reasignar el autor de un
 * archivo con un grant FILE vivo pasaría la visibilidad en silencio, sin `hc.grant` ni custodia (C-HCR5: «Nunca se
 * comparte lo de otro autor»; C-HCR7: la custodia es por grant, no por reasignación). Segunda barrera en el resolver:
 * `loadClinicalScope` resuelve un grant FILE/NOTE por el registro + autor ACTUAL (`[HCR-SC4]` de hcr-scope). Un guard en
 * la base queda para M33 si Martin lo decide. `Session.clinicalAuthorPractitionerId` queda afuera a propósito (R-SES
 * decide si quien reescribe una sesión pasa a ser su autor).
 *
 * Escanea `lib/**`, `app/**` y `scripts/**` sin comentarios:
 *   - Prisma: `.patientFile|patientClinicalSummary.(update|updateMany|upsert)(…)` cuyo `data:` (o el `update:` de un
 *     upsert) nombra `authorPractitionerId` — el `where` y el `create` sí pueden;
 *   - SQL: `UPDATE "PatientFile"|"PatientClinicalSummary" … SET … "authorPractitionerId"`.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
}

/** Texto balanceado desde `open` (que es `(` o `{`) hasta su cierre; ignora lo que está entre comillas simples o dobles. */
function balanced(src: string, open: number): string {
  const pairs: Record<string, string> = { "(": ")", "{": "}", "[": "]" };
  const stack: string[] = [];
  let quote: string | null = null;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c in pairs) stack.push(pairs[c]);
    else if (c === stack[stack.length - 1]) {
      stack.pop();
      if (stack.length === 0) return src.slice(open, i + 1);
    }
  }
  return src.slice(open);
}

/** Valores de las claves `keys` del PRIMER nivel del objeto de argumentos (`{ where, data, … }`). */
function topLevelValues(args: string, keys: readonly string[]): string[] {
  const obj = args.indexOf("{");
  if (obj < 0) return [];
  const body = balanced(args, obj);
  const out: string[] = [];
  let depth = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === "{" || c === "(" || c === "[") depth++;
    else if (c === "}" || c === ")" || c === "]") depth--;
    else if (depth === 1) {
      for (const k of keys) {
        const m = new RegExp(`^${k}\\s*:\\s*`).exec(body.slice(i));
        if (m && /[\s,{]/.test(body[i - 1] ?? " ")) {
          const start = i + m[0].length;
          const v = body[start] === "{" || body[start] === "(" ? balanced(body, start) : body.slice(start, body.indexOf(",", start) >>> 0);
          out.push(v);
        }
      }
    }
  }
  return out;
}

export type AuthorWrite = { rel: string; line: number; what: string };

export function authorRewrites(files: ReadonlyArray<{ rel: string; text: string }>): AuthorWrite[] {
  const out: AuthorWrite[] = [];
  const call = /\.(patientFile|patientClinicalSummary)\.(update|updateMany|upsert)\s*\(/g;
  const sql = /UPDATE\s+(?:public\.)?"(PatientFile|PatientClinicalSummary)"[\s\S]{0,300}?\bSET\b([\s\S]{0,600}?)(?:\bWHERE\b|`|;|$)/g;
  for (const f of files) {
    const code = stripComments(f.text);
    const lineOf = (idx: number) => code.slice(0, idx).split("\n").length;
    for (const m of code.matchAll(call)) {
      const args = balanced(code, m.index! + m[0].length - 1);
      const keys = m[2] === "upsert" ? ["update"] : ["data"];
      // Un `data` que no es un literal (una variable armada antes) también cuenta si la llamada nombra la columna.
      const vals = topLevelValues(args, keys);
      const touches = vals.length === 0 ? /authorPractitionerId/.test(args) : vals.some((v) => /authorPractitionerId/.test(v));
      if (touches) out.push({ rel: f.rel, line: lineOf(m.index!), what: `${m[1]}.${m[2]}` });
    }
    for (const m of code.matchAll(sql)) {
      if (/authorPractitionerId/.test(m[2])) out.push({ rel: f.rel, line: lineOf(m.index!), what: `UPDATE "${m[1]}"` });
    }
  }
  return out;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(path.join(ROOT, dir))) {
    const rel = `${dir}/${e}`;
    const st = statSync(path.join(ROOT, rel));
    if (st.isDirectory()) {
      if (e !== "node_modules") walk(rel, out);
    } else if (/\.(ts|tsx|mjs)$/.test(e)) out.push(rel);
  }
  return out;
}

describe("[HCR-AUT1] escáner: self-test", () => {
  const f = (text: string) => [{ rel: "lib/x.ts", text }];

  it("cuenta el data de un update y el update de un upsert; no el where ni el create", () => {
    expect(authorRewrites(f(`tx.patientFile.update({ where: { id }, data: { authorPractitionerId: pid } })`))).toHaveLength(1);
    expect(authorRewrites(f(`tx.patientFile.updateMany({ where: { authorPractitionerId: a }, data: { description: d } })`))).toHaveLength(0);
    expect(
      authorRewrites(
        f(`tx.patientClinicalSummary.upsert({ where: { PatientClinicalSummary_patient_author_key: { tenantId, patientId, authorPractitionerId: pid } },
            create: { tenantId, patientId, authorPractitionerId: pid, notes }, update: { notes } })`)
      )
    ).toHaveLength(0);
    expect(authorRewrites(f(`tx.patientClinicalSummary.upsert({ where: w, create: c, update: { authorPractitionerId: x, notes } })`))).toHaveLength(1);
    expect(authorRewrites(f(`tx.patientFile.update({ where: { id }, data })\n// authorPractitionerId`))).toHaveLength(0);
    expect(authorRewrites(f(`tx.patientFile.create({ data: { authorPractitionerId: pid } })`))).toHaveLength(0);
  });

  it("cuenta el SQL que pone el autor y no el que solo lo filtra", () => {
    expect(authorRewrites(f('tx.$executeRaw`UPDATE "PatientFile" SET "authorPractitionerId" = ${p} WHERE id = ${id}`'))).toHaveLength(1);
    expect(authorRewrites(f('tx.$executeRaw`UPDATE "PatientFile" SET description = ${d} WHERE "authorPractitionerId" = ${p}`'))).toHaveLength(0);
    expect(authorRewrites(f('tx.$executeRaw`UPDATE public."PatientClinicalSummary" SET notes = null, "authorPractitionerId" = ${p}`'))).toHaveLength(1);
  });
});

describe("[HCR-AUT2] nadie reescribe el autor de un archivo ni de un resumen (W0-REV-1)", () => {
  it("lib/, app/ y scripts/ en cero", () => {
    const files = [...walk("lib"), ...walk("app"), ...walk("scripts")].map((rel) => ({ rel, text: readFileSync(path.join(ROOT, rel), "utf8") }));
    const found = authorRewrites(files);
    expect(found.map((w) => `${w.rel}:${w.line} ${w.what}`)).toEqual([]);
  });
});
