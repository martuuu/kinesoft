/**
 * [HCR-NODEL] BC2 W1 · K-GRANT · guard estático (ADR-046, M32; C-HCR5 «los grants se revocan y nunca se borran»).
 *
 * La base ya lo frena (el trigger `clinical_access_grant_guard` rechaza DELETE/TRUNCATE también al owner, P0001), pero
 * un `deleteMany` en una action solo explotaría en runtime y en el camino feliz de nadie. Esto lo corta en el CI:
 *   1. Nadie llama `clinicalAccessGrant.delete*` ni escribe `DELETE FROM "ClinicalAccessGrant"` / `TRUNCATE` en `lib/`
 *      ni `app/`.
 *   2. Nadie borra un resumen por autor (`patientClinicalSummary.delete*`, `DELETE FROM "PatientClinicalSummary"`): es
 *      HC del autor (C-HCR2) y la FK RESTRICT no lo frena desde el resumen.
 *   3. W0-REV-1 (default elegido por el orquestador, M32 no se edita): el autor de un archivo y de un resumen se fija
 *      SOLO en el alta (INT-W1: lo verifica `hcr-author-immutable.test.ts` [HCR-AUT2]; acá ya no se repite). Un `patientFile.update*` / `patientClinicalSummary.update*|upsert` cuyo `data`/`update` toque
 *      `authorPractitionerId` movería la visibilidad sin `hc.grant` ni custodia. (Un `upsert` de resumen puede llevar
 *      `authorPractitionerId` en `create` y en el `where` de la clave única; nunca en `update`.)
 *   4. Desde W2 (R-PAT da vuelta `setPatientShares` a grants AUTHOR, PA-9): nadie escribe `PatientShare`
 *      (congelada desde M32). Arranca como `it.fails` y lo da vuelta el integrador de W2.
 *   5. Las escrituras de `ClinicalAccessGrant` viven en un solo lugar (`lib/clinical-grants-internal.ts`): `create*` y
 *      `update*` fuera de ahí (y de la allowlist de abajo) son un segundo camino sin el audit `hc.grant`/`hc.revoke`.
 *
 * Mira el código sin comentarios (un comentario que explica la regla no es una violación).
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
    else if (/\.(ts|tsx|mjs|js)$/.test(name)) acc.push(p);
  }
  return acc;
}

/** Saca comentarios de bloque y de línea (sin parsear strings: alcanza para estos patrones). */
function code(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((l) => l.replace(/(^|[^:"'`])\/\/.*$/, "$1"))
    .join("\n");
}

const SOURCES = [...walk(join(ROOT, "lib")), ...walk(join(ROOT, "app")), ...walk(join(ROOT, "components"))].map((f) => ({
  rel: relative(ROOT, f),
  src: code(readFileSync(f, "utf8")),
}));

function offenders(re: RegExp, allow: ReadonlySet<string> = new Set()): string[] {
  return SOURCES.filter((f) => !allow.has(f.rel) && re.test(f.src)).map((f) => f.rel);
}

/** Texto entre la llave que abre en `open` y su cierre balanceado. */
function balanced(src: string, open: number): string {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{" || src[i] === "(") depth++;
    else if (src[i] === "}" || src[i] === ")") {
      depth--;
      if (depth === 0) return src.slice(open, i + 1);
    }
  }
  return src.slice(open);
}

/** Cuerpos de las llamadas `<model>.<op>(…)` de un fuente. */
function calls(src: string, re: RegExp): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(re)) {
    const open = src.indexOf("(", m.index! + m[0].length - 1);
    if (open >= 0) out.push(balanced(src, open));
  }
  return out;
}

/** Bloque `<key>: { … }` dentro del cuerpo de una llamada (null si no está). */
function block(body: string, key: string): string | null {
  const m = new RegExp(`\\b${key}\\s*:\\s*\\{`).exec(body);
  if (!m) return null;
  return balanced(body, m.index + m[0].length - 1);
}

describe("[HCR-NODEL] ClinicalAccessGrant / PatientClinicalSummary no se borran; el autor no se reasigna", () => {
  it("[HCR-NODEL1] nadie borra ni trunca un grant (Prisma ni SQL)", () => {
    expect(offenders(/\.clinicalAccessGrant\s*\.\s*delete(Many)?\s*\(/)).toEqual([]);
    expect(offenders(/DELETE\s+FROM\s+"?ClinicalAccessGrant"?/i)).toEqual([]);
    expect(offenders(/TRUNCATE\s+(TABLE\s+)?"?ClinicalAccessGrant"?/i)).toEqual([]);
  });

  it("[HCR-NODEL2] nadie borra un resumen por autor", () => {
    expect(offenders(/\.patientClinicalSummary\s*\.\s*delete(Many)?\s*\(/)).toEqual([]);
    expect(offenders(/DELETE\s+FROM\s+"?PatientClinicalSummary"?/i)).toEqual([]);
  });

  // [HCR-NODEL3] (W0-REV-1, el autor de un archivo o de un resumen no se reasigna) vive en UN solo lugar:
  // `tests/unit/hcr-author-immutable.test.ts` `[HCR-AUT1..2]` (INT-W1, handoff de K-SCOPE: misma regla, pero escanea
  // además `scripts/` y tiene self-test del escáner). Dos escáneres de la misma regla divergen con el tiempo.

  it("[HCR-NODEL4] las escrituras de grants viven solo en el núcleo de K-GRANT (con su audit)", () => {
    const allow = new Set(["lib/clinical-grants-internal.ts"]);
    expect(offenders(/\.clinicalAccessGrant\s*\.\s*(create|createMany|update|updateMany|upsert)\s*\(/, allow)).toEqual([]);
    expect(offenders(/(INSERT\s+INTO|UPDATE)\s+"ClinicalAccessGrant"/i, allow)).toEqual([]);
  });

  // PA-9: PatientShare queda congelada desde M32; `setPatientShares` pasó a grants AUTHOR en W2 (R-PAT, dado vuelta con
  // su ID): nadie la escribe.
  // [CZ-SEC4] INT-W3-H2 (decisión 7 del 15-nov): `setPatientShares` / `getPatientShareList` (y su lector
  // `listPatientShares`, su zod `PatientSharesInput`) se borraron. Reemplazaban la lista ENTERA de compartidos y, con una
  // lista vieja, revocaban sin confirmar: el atajo vive en `shareAuthorClinicalRecord` / `revokeAllClinicalGrants`. Que
  // no vuelvan por la ventana (ni como export ni como llamada en lib/, app/ ni components/; los comentarios no cuentan).
  it("[HCR-NODEL5][CZ-SEC4] nadie escribe PatientShare (desde W2) ni vuelven las actions que reemplazaban la lista", () => {
    expect(offenders(/\.patientShare\s*\.\s*(create|createMany|update|updateMany|upsert|delete|deleteMany)\s*\(/)).toEqual([]);
    expect(offenders(/\b(setPatientShares|getPatientShareList|listPatientShares|PatientSharesInput)\b/)).toEqual([]);
  });
});
