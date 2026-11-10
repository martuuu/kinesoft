/**
 * CF4 PUB (M6) · `[CF4-PUB3]` las lecturas públicas del turnero no son server actions.
 *
 * Por qué: `getPublicClinic` y `getPublicBookingStatus` vivían en `lib/public-booking.ts` (`"use server"`), y todo export
 * async de un módulo así es un endpoint POST que un extraño invoca con el action id, salteando la página (gate,
 * `notFound`) y la ruta. Ningún client component las llama: se mudaron a `lib/public-booking-read-internal.ts`
 * (`import "server-only"`). Este guard estático fija que ningún `"use server"` las vuelva a exportar (ni las re-exporte)
 * y que el módulo nuevo siga siendo server-only y no una action.
 *
 * Análisis con el AST de `typescript` (sin type-check), como `server-surface-guard.test.ts`. Para no dar verde falso,
 * el primer bloque prueba el detector con fuentes sintéticas.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

const MOVED = ["getPublicClinic", "getPublicBookingStatus", "publicPractitionerWhere"] as const;
const ROOT = process.cwd();
const SOURCE_DIRS = ["app", "components", "lib", "scripts"];
const SKIP_DIRS = new Set(["node_modules", ".next", ".git"]);

function parse(path: string, text: string): ts.SourceFile {
  return ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
}

/** Directiva `"use server"` como PRIMER statement (la regla de Next para un módulo de actions). */
function isUseServer(sf: ts.SourceFile): boolean {
  const first = sf.statements[0];
  return (
    !!first &&
    ts.isExpressionStatement(first) &&
    ts.isStringLiteral(first.expression) &&
    first.expression.text === "use server"
  );
}

/** Nombres exportados en runtime: declaraciones con `export` y `export { a, b as c }` / `export { x } from "…"`. */
function exportedNames(sf: ts.SourceFile): string[] {
  const out: string[] = [];
  for (const st of sf.statements) {
    const mods = ts.canHaveModifiers(st) ? ts.getModifiers(st) : undefined;
    const exported = mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (exported && (ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name) out.push(st.name.text);
    if (exported && ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name)) out.push(d.name.text);
    }
    if (ts.isExportDeclaration(st) && !st.isTypeOnly) {
      if (st.exportClause && ts.isNamedExports(st.exportClause)) {
        for (const e of st.exportClause.elements) if (!e.isTypeOnly) out.push(e.name.text);
      } else if (!st.exportClause) {
        out.push("*"); // `export * from "…"`: puede arrastrar cualquier cosa
      }
    }
  }
  return out;
}

function offenders(path: string, text: string): string[] {
  const sf = parse(path, text);
  if (!isUseServer(sf)) return [];
  const names = exportedNames(sf);
  return names.filter((n) => n === "*" || (MOVED as readonly string[]).includes(n)).map((n) => `${path}#${n}`);
}

function walk(dir: string, acc: string[]) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, acc);
    else if (/\.(ts|tsx)$/.test(name) && !name.endsWith(".d.ts")) acc.push(p);
  }
}

describe("[CF4-PUB3] detector (fuentes sintéticas)", () => {
  it("marca exports directos, renombrados y re-exports desde un \"use server\"", () => {
    expect(offenders("a.ts", `"use server";\nexport async function getPublicClinic() {}`)).toEqual(["a.ts#getPublicClinic"]);
    expect(offenders("b.ts", `"use server";\nconst x = 1;\nexport { x as getPublicBookingStatus };`)).toEqual([
      "b.ts#getPublicBookingStatus",
    ]);
    expect(offenders("c.ts", `"use server";\nexport { getPublicClinic } from "@/lib/public-booking-read-internal";`)).toEqual([
      "c.ts#getPublicClinic",
    ]);
    expect(offenders("d.ts", `"use server";\nexport * from "@/lib/public-booking-read-internal";`)).toEqual(["d.ts#*"]);
  });
  it("no marca un módulo sin la directiva ni un export de tipo", () => {
    expect(offenders("e.ts", `import "server-only";\nexport async function getPublicClinic() {}`)).toEqual([]);
    expect(offenders("f.ts", `"use server";\nexport type { getPublicClinic } from "./x";`)).toEqual([]);
    // La directiva tiene que ser el PRIMER statement.
    expect(offenders("g.ts", `import x from "y";\n"use server";\nexport async function getPublicClinic() {}`)).toEqual([]);
  });
});

describe("[CF4-PUB3] árbol real", () => {
  const files: string[] = [];
  for (const d of SOURCE_DIRS) walk(join(ROOT, d), files);
  files.push(join(ROOT, "middleware.ts"));

  it("ningún módulo \"use server\" exporta getPublicClinic / getPublicBookingStatus / publicPractitionerWhere", () => {
    let useServer = 0;
    const bad: string[] = [];
    for (const f of files) {
      let text: string;
      try {
        text = readFileSync(f, "utf8");
      } catch {
        continue;
      }
      // Atajo: sin el texto de la directiva no puede ser un módulo de actions (evita parsear ~todo el árbol).
      if (!text.includes("use server")) continue;
      const rel = relative(ROOT, f);
      if (isUseServer(parse(rel, text))) useServer++;
      bad.push(...offenders(rel, text));
    }
    // Anti verde falso: el recorrido encontró los módulos de actions (hay decenas; public-booking.ts es uno).
    expect(useServer).toBeGreaterThan(20);
    expect(bad).toEqual([]);
  });

  it("el módulo nuevo es server-only, no es \"use server\" y exporta las tres lecturas", () => {
    const rel = "lib/public-booking-read-internal.ts";
    const text = readFileSync(join(ROOT, rel), "utf8");
    const sf = parse(rel, text);
    expect(isUseServer(sf)).toBe(false);
    expect(text).toMatch(/^import "server-only";$/m);
    expect(exportedNames(sf)).toEqual(expect.arrayContaining([...MOVED]));
    // Y el "use server" del turnero sigue siéndolo (si perdiera la directiva, el wizard dejaría de poder llamarlo).
    expect(isUseServer(parse("lib/public-booking.ts", readFileSync(join(ROOT, "lib/public-booking.ts"), "utf8")))).toBe(true);
  });
});
