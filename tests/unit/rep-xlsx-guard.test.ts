/**
 * [REP-X-G] Guard de C-REP7 / C-REP5: ExcelJS y los módulos de consulta de Reportes son SOLO del server.
 *
 * Por qué existe: ExcelJS pesa ~1 MB minificado (trae jszip, saxes, fast-csv, archiver) y la decisión 13 de Martin es
 * «0 kB al navegador»: el .xlsx se arma en `app/api/reportes/export/route.ts`. Los `lib/reports/*-internal.ts` leen
 * plata y listas de pacientes con `prismaService`/`runWithRls`: si un componente cliente los alcanzara, Next los
 * metería en el bundle (y con ellos Prisma) o el build se rompería tarde por `server-only`. `check-bundle-budget` no
 * cuenta los chunks de `next/dynamic` (hallazgo 4 de §24.2), así que un `import()` «cómodo» desde un cliente tampoco
 * se vería en el presupuesto: por eso acá SÍ se siguen los `import()`.
 *
 * Qué es «cliente»: todo archivo con `"use client"` (en cualquier carpeta) y todo `components/**` (aunque hoy sea un
 * server component, puede volverse cliente o importarse desde uno sin que nadie revise la cadena). Desde cada uno se
 * recorre el grafo REAL de imports de valor (`tests/helpers/import-graph.ts`: sin `import type`, sin comentarios),
 * sin entrar a archivos `"use server"`: desde el cliente son una referencia RPC y su cuerpo nunca viaja (es justamente
 * por donde la action/route legítima llega a `*-internal`).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { abs, packageName, rel, resolveLocal, valueSpecifiers, walk } from "@/tests/helpers/import-graph";

const FORBIDDEN_PACKAGES = ["exceljs"];
// REV-W1 (handoff REP-X → IMP-UP aplicado): el lector XLSX de Importar vive en `lib/patient-import/*-internal`.
const isForbiddenFile = (relPath: string) => /^lib\/(reports|patient-import)\/.+-internal\.tsx?$/.test(relPath);

const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
const directive = (src: string, d: string) => new RegExp(`^\\s*["']${d}["'];?`).test(stripComments(src).trimStart());

const SOURCE_DIRS = ["app", "components", "lib", "hooks"];

/** Entradas «cliente»: `"use client"` en cualquier lado + todo `components/**`. */
function clientEntries(): string[] {
  const out = new Set<string>();
  for (const dir of SOURCE_DIRS) {
    for (const file of walk(abs(dir))) {
      const r = rel(file);
      if (r.startsWith("components/") || directive(readFileSync(file, "utf8"), "use client")) out.add(r);
    }
  }
  return [...out].sort();
}

type Hit = { target: string; chain: string[] };

/** BFS multi-origen; no entra a `"use server"`. Devuelve cada objetivo prohibido con la cadena desde su entrada. */
function forbiddenFromClients(entries: string[]): Hit[] {
  const parent = new Map<string, string | null>();
  const queue: string[] = [];
  const hits: Hit[] = [];
  const chainTo = (file: string) => {
    const chain: string[] = [];
    for (let cur: string | null = file; cur; cur = parent.get(cur) ?? null) chain.unshift(rel(cur));
    return chain;
  };
  for (const e of entries) {
    const a = abs(e);
    if (isForbiddenFile(e)) hits.push({ target: e, chain: [e] });
    else if (!parent.has(a)) {
      parent.set(a, null);
      queue.push(a);
    }
  }
  while (queue.length) {
    const file = queue.shift()!;
    const src = readFileSync(file, "utf8");
    if (parent.get(file) !== null && directive(src, "use server")) continue;
    for (const spec of valueSpecifiers(src)) {
      const local = resolveLocal(spec, file);
      if (!local) {
        if (!spec.startsWith(".") && !spec.startsWith("@/") && FORBIDDEN_PACKAGES.includes(packageName(spec))) {
          hits.push({ target: spec, chain: chainTo(file) });
        }
        continue;
      }
      if (parent.has(local)) continue;
      parent.set(local, file);
      if (isForbiddenFile(rel(local))) {
        hits.push({ target: rel(local), chain: chainTo(local) });
        continue;
      }
      queue.push(local);
    }
  }
  return hits;
}

const fmt = (hits: Hit[]) => hits.map((h) => `${h.target}\n    ${h.chain.join("\n    → ")}`).join("\n");

describe("[REP-X-G] ExcelJS y lib/reports/*-internal solo en el server (C-REP7)", () => {
  it("[REP-X-G1] ningún módulo cliente (\"use client\" o components/**) alcanza exceljs ni lib/reports/*-internal", () => {
    const entries = clientEntries();
    expect(entries.length).toBeGreaterThan(100); // sanity: el recorrido encontró los clientes del repo
    expect(fmt(forbiddenFromClients(entries))).toBe("");
  });

  it("[REP-X-G2] el guard detecta las dos violaciones (autotest: un guard que nunca falla no protege)", () => {
    expect(isForbiddenFile("lib/reports/money-internal.ts")).toBe(true);
    expect(isForbiddenFile("lib/reports/report-logic.ts")).toBe(false);
    expect(isForbiddenFile("lib/patient-import/xlsx-internal.ts")).toBe(true);
    expect(isForbiddenFile("lib/patient-import/normalize.ts")).toBe(false);
    expect(valueSpecifiers('import ExcelJS from "exceljs";').map(packageName)).toContain("exceljs");
    expect(valueSpecifiers('const m = await import("exceljs");').map(packageName)).toContain("exceljs");
    expect(valueSpecifiers('import type { Workbook } from "exceljs";')).toEqual([]);
  });

  it("[REP-X-G3] solo `lib/reports/*-internal` (server-only) importa exceljs en el código de la app", () => {
    const offenders: string[] = [];
    for (const dir of SOURCE_DIRS) {
      for (const file of walk(abs(dir))) {
        const r = rel(file);
        const src = readFileSync(file, "utf8");
        if (!valueSpecifiers(src).some((s) => packageName(s) === "exceljs")) continue;
        const ok = isForbiddenFile(r) && /^\s*import\s+["']server-only["']/m.test(stripComments(src));
        if (!ok) offenders.push(r);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("[REP-X-G4] lib/reports/xlsx-internal.ts es server-only", () => {
    const src = stripComments(readFileSync(abs("lib/reports/xlsx-internal.ts"), "utf8"));
    expect(src.trimStart().startsWith('import "server-only";')).toBe(true);
  });

  it("[REP-X-G5] exceljs pineado exacto y externo en la capa RSC (no se bundlea en el server)", async () => {
    const pkg = JSON.parse(readFileSync(abs("package.json"), "utf8")) as { dependencies: Record<string, string> };
    expect(pkg.dependencies.exceljs).toMatch(/^\d+\.\d+\.\d+$/);
    const mod = (await import("../../next.config.mjs")) as {
      default: { experimental: { serverComponentsExternalPackages?: string[] } };
    };
    expect(mod.default.experimental.serverComponentsExternalPackages ?? []).toContain("exceljs");
  });
});
