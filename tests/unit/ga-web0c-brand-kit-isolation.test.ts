/**
 * [GA-WEB-0C] `brand-kit/` queda fuera de la app (plan «GA» §5.4, sesión WEB-0 C).
 *
 * Por qué: `brand-kit/` (prototipos de LAB, guías, y después plantillas y video de MKT) tiene su propio `package.json` y no
 * es código de la app. Con el `include: ["**\/*.ts", "**\/*.tsx"]` del tsconfig raíz, un `.tsx` suelto ahí (una plantilla de
 * MKT, una composición de Remotion) entraba al type-check de `next build` y rompía el build de Vercel por dependencias que
 * la app no tiene. Este test fija las cinco barreras: `exclude` del tsconfig, `.vercelignore`, `ignorePatterns` de eslint,
 * `.gitignore` de lo generado y que ningún archivo de la app lo importe (`exclude` no frena un archivo importado: tsc lo
 * compila igual si alguien lo trae por `import`).
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, rel, walk } from "@/tests/helpers/import-graph";

const read = (f: string) => readFileSync(join(ROOT, f), "utf8");
const lines = (f: string) => read(f).split("\n").map((l) => l.trim());

describe("[GA-WEB-0C] brand-kit/ aislado de la app", () => {
  it("[GA-WEB-0C-1] tsconfig.json excluye brand-kit (sin tocar lo que ya excluía)", () => {
    const ts = JSON.parse(read("tsconfig.json")) as { exclude: string[] };
    expect(ts.exclude).toEqual(expect.arrayContaining(["node_modules", "design_source", "scripts", "brand-kit"]));
  });

  it("[GA-WEB-0C-2] .vercelignore saca brand-kit/ del deploy", () => {
    expect(existsSync(join(ROOT, ".vercelignore"))).toBe(true);
    expect(lines(".vercelignore")).toContain("/brand-kit/");
  });

  it("[GA-WEB-0C-3] eslint ignora brand-kit/", () => {
    const es = JSON.parse(read(".eslintrc.json")) as { ignorePatterns?: string[]; extends: string[] };
    expect(es.ignorePatterns).toContain("brand-kit/");
    expect(es.extends).toEqual(["next/core-web-vitals"]);
  });

  it("[GA-WEB-0C-4] .gitignore ignora lo generado de brand-kit (out/ y node_modules/)", () => {
    const gi = lines(".gitignore");
    expect(gi).toContain("brand-kit/out/");
    expect(gi).toContain("brand-kit/**/node_modules/");
  });

  // WEB-0 ZF (B5): antes exigía que brand-kit/package.json no tuviera dependencias, y el README dice que ahí van Playwright
  // y Remotion. Lo que importa es que esas dependencias NO lleguen a la raíz: un `workspaces` o un `file:brand-kit` en el
  // package.json de la app haría que `npm ci` de Vercel las instale (minutos de build y, con Remotion, binarios de
  // Chromium) y las hoistee al `node_modules` de la app, donde un import las encontraría. Las del kit están permitidas.
  it("[GA-WEB-0C-5] la raíz no declara workspaces ni depende de brand-kit; brand-kit/package.json es privado (sus dependencias propias valen)", () => {
    const kit = JSON.parse(read("brand-kit/package.json")) as Record<string, unknown>;
    expect(kit).toMatchObject({ name: "consultorio-online-brand-kit", private: true });

    const root = JSON.parse(read("package.json")) as Record<string, unknown>;
    expect(root.workspaces, "workspaces en la raíz").toBeUndefined();
    const deps = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"].flatMap((k) =>
      Object.entries((root[k] ?? {}) as Record<string, string>).map(([name, spec]) => ({ k, name, spec }))
    );
    expect(deps.length).toBeGreaterThan(20); // anti-false-green: leyó las dependencias de la app
    // Ni por nombre (`consultorio-online-brand-kit`) ni por ruta (`file:brand-kit`, `link:./brand-kit/…`, `workspace:`).
    const REFS_KIT = (d: { name: string; spec: string }) =>
      d.name === kit.name || /brand-kit/.test(d.spec) || /^workspace:/.test(d.spec);
    expect(deps.filter(REFS_KIT)).toEqual([]);
    for (const spec of ["file:brand-kit", "link:./brand-kit/tools", "workspace:*"])
      expect(REFS_KIT({ name: "x", spec }), spec).toBe(true);
  });

  it("[GA-WEB-0C-6] ningún archivo de la app importa de brand-kit/ (ni de valor ni de tipo)", () => {
    const SELF = "tests/unit/ga-web0c-brand-kit-isolation.test.ts"; // sus ejemplos de abajo son imports a propósito
    const files = [
      ...["app", "components", "lib", "hooks", "scripts", "tests"].flatMap((d) => walk(join(ROOT, d))),
      ...["middleware.ts", "instrumentation.ts", "next.config.mjs", "tailwind.config.ts", "sentry.server.config.ts", "sentry.edge.config.ts"]
        .map((f) => join(ROOT, f))
        .filter(existsSync),
    ].filter((f) => rel(f) !== SELF);
    expect(files.length).toBeGreaterThan(500);
    // `from "…brand-kit/…"`, `import("…brand-kit/…")`, `require("…brand-kit/…")` e `import "…brand-kit/…"`.
    const IMPORT_BRAND_KIT = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["'`][^"'`]*brand-kit\//;
    const hits = files.filter((f) => IMPORT_BRAND_KIT.test(readFileSync(f, "utf8"))).map(rel);
    expect(hits).toEqual([]);
    // Anti-false-green: la regex agarra las formas de import.
    for (const src of [
      `import x from "../brand-kit/a";`,
      `import type { T } from "@/brand-kit/b";`,
      `const m = await import("../../brand-kit/c");`,
      `require("./brand-kit/d")`,
      `import "../brand-kit/e.css";`,
    ])
      expect(IMPORT_BRAND_KIT.test(src), src).toBe(true);
  });
});
