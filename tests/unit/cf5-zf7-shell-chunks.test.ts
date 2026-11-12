/**
 * [CF5-ZF7] Chunks de los «shells» (next.config.mjs, `shellCacheGroup` / `withShellChunks`).
 *
 * Por qué existe: /agenda llegó a 184,9 kB gz (tope 180) y /seguimiento/[sessionId] a 180,7 sin que su código propio
 * creciera eso. Los módulos que comparten un layout y su página viajaban DUPLICADOS en el first load (una copia en un
 * chunk del layout y otra en uno de la página): en el App Router son entradas distintas de webpack y el splitChunks de
 * Next descarta el chunk común «layout + páginas» cuando no llega a 20 kB. Cada shell junta en un chunk todo lo JS de
 * su layout, para los chunks de su sección. Este test fija las reglas que lo hacen seguro:
 *   1. solo módulos JS que estén en el chunk del layout del shell;
 *   2. nunca los del root (`main-app`, `app/layout`): ya están en toda ruta y moverlos los duplicaría al revés;
 *   3. solo se separan de chunks de esa sección (otra sección y los chunks async no cambian);
 *   4. `SHELL_LAYOUTS` sigue a los layouts de `app/` (uno nuevo de arriba sin grupo volvería a duplicar);
 * y que el `webpack()` de la config lo suma solo al build de producción del cliente.
 * El número real lo mide `npm run perf:bundle` sobre el build seguro.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

type Group = {
  name: string;
  chunks: (c: { name: string | null }) => boolean;
  test: (
    m: { type: string },
    ctx: { chunkGraph: { getModuleChunksIterable: (m: unknown) => Iterable<{ name: string | null }> } }
  ) => boolean;
  priority: number;
  enforce: boolean;
};
type Mod = {
  SHELL_LAYOUTS: string[];
  SHELL_NESTED_LAYOUTS: string[];
  shellChunkName: (seg: string) => string;
  shellCacheGroup: (seg: string) => Group;
  shellCacheGroups: () => Record<string, Group>;
  withShellChunks: (
    config: unknown,
    opts: { isServer: boolean; dev: boolean }
  ) => { optimization?: { splitChunks?: false | { cacheGroups?: Record<string, unknown> } } };
  default: { webpack?: unknown };
};

const load = async () => (await import("../../next.config.mjs")) as unknown as Mod;

/** Un módulo que está en estos chunks (nombres de entrada de Next: `app/(app)/agenda/page`, etc.). */
function inChunks(names: Array<string | null>, type = "javascript/auto") {
  const chunks = names.map((name) => ({ name }));
  return { module: { type }, ctx: { chunkGraph: { getModuleChunksIterable: () => chunks } } };
}

describe("[CF5-ZF7] shellCacheGroup", () => {
  it("toma un módulo JS del layout (app) que también usa una página de (app)", async () => {
    const g = (await load()).shellCacheGroup("(app)");
    const { module, ctx } = inChunks(["app/(app)/layout", "app/(app)/agenda/page", "app/(app)/sala/page"]);
    expect(g.test(module, ctx)).toBe(true);
  });

  it("si además lo usa otra sección, de esa no se separa (lo decide `chunks`)", async () => {
    const g = (await load()).shellCacheGroup("(app)");
    const { module, ctx } = inChunks(["app/(app)/layout", "app/(auth)/login/page", "app/(platform)/layout"]);
    expect(g.test(module, ctx)).toBe(true);
    expect(g.chunks({ name: "app/(auth)/login/page" })).toBe(false);
    expect(g.chunks({ name: "app/(platform)/layout" })).toBe(false);
    expect(g.chunks({ name: "app/cuenta/layout" })).toBe(false);
    expect(g.chunks({ name: null })).toBe(false); // chunks async (dynamic import): sin nombre, no se tocan
  });

  it("separa solo de chunks de su sección: el layout, layouts anidados y páginas", async () => {
    const g = (await load()).shellCacheGroup("(app)");
    expect(g.chunks({ name: "app/(app)/layout" })).toBe(true);
    expect(g.chunks({ name: "app/(app)/agenda/page" })).toBe(true);
    expect(g.chunks({ name: "app/(app)/seguimiento/layout" })).toBe(true);
    expect(g.chunks({ name: "app/(app)/seguimiento/[sessionId]/page" })).toBe(true);
    const p = (await load()).shellCacheGroup("(platform)");
    expect(p.chunks({ name: "app/(platform)/plataforma/consultorios/[id]/equipo/page" })).toBe(true);
    expect(p.chunks({ name: "app/(app)/agenda/page" })).toBe(false);
  });

  it("no toma lo que solo usan páginas (eso sigue el reparto de Next)", async () => {
    const g = (await load()).shellCacheGroup("(app)");
    const { module, ctx } = inChunks(["app/(app)/agenda/page", "app/(app)/sala/page"]);
    expect(g.test(module, ctx)).toBe(false);
  });

  it("no toma módulos del root (main-app, app/layout): ya están en el first load de toda ruta", async () => {
    const g = (await load()).shellCacheGroup("(app)");
    for (const root of ["main-app", "app/layout"]) {
      const { module, ctx } = inChunks(["app/(app)/layout", root, "app/(app)/agenda/page"]);
      expect(g.test(module, ctx), root).toBe(false);
    }
  });

  it("no toma CSS (lo reparte mini-css-extract como siempre)", async () => {
    const g = (await load()).shellCacheGroup("(app)");
    const { module, ctx } = inChunks(["app/(app)/layout", "app/(app)/agenda/page"], "css/mini-extract");
    expect(g.test(module, ctx)).toBe(false);
  });

  it("un chunk con nombre por shell, forzado y debajo de framework/lib", async () => {
    const mod = await load();
    const groups = mod.shellCacheGroups();
    const n = mod.SHELL_LAYOUTS.length + mod.SHELL_NESTED_LAYOUTS.length;
    expect(Object.keys(groups)).toHaveLength(n);
    expect(new Set(Object.values(groups).map((g) => g.name)).size).toBe(n);
    expect(mod.shellChunkName("(app)")).toBe("shell-app");
    expect(mod.shellChunkName("(sede)/[slug]")).toBe("shell-sede-slug");
    for (const g of Object.values(groups)) {
      expect(g.enforce).toBe(true);
      expect(g.priority).toBeGreaterThan(-10); // default (-20) y defaultVendors (-10)
      expect(g.priority).toBeLessThan(30); // lib (30) y framework (40) de Next
    }
  });
});

// [PP-W5-PERF] Shells anidados: el layout `(portal)/portal` es solo server y el marco (con su JS) lo ponen el hub y el
// consultorio. Sin estos grupos, next/link, la barra y el header viajaban duplicados en layout + página (12-15 kB gz).
describe("[PP-W5-PERF] shells anidados del portal", () => {
  it("el hub y el consultorio son shells anidados debajo de `(portal)/portal`", async () => {
    const mod = await load();
    expect(mod.SHELL_NESTED_LAYOUTS).toEqual(["(portal)/portal/(hub)", "(portal)/portal/c/[slug]"]);
    expect(mod.shellChunkName("(portal)/portal/c/[slug]")).toBe("shell-portal-portal-c-slug");
    expect(mod.shellChunkName("(portal)/portal/(hub)")).toBe("shell-portal-portal-hub");
  });

  it("toma lo del layout del consultorio que también usa una página del consultorio", async () => {
    const g = (await load()).shellCacheGroup("(portal)/portal/c/[slug]");
    const { module, ctx } = inChunks([
      "app/(portal)/portal/c/[slug]/layout",
      "app/(portal)/portal/c/[slug]/turnos/[id]/reprogramar/page",
    ]);
    expect(g.test(module, ctx)).toBe(true);
    expect(g.chunks({ name: "app/(portal)/portal/c/[slug]/perfil/page" })).toBe(true);
    // El hub y el resto del portal no se tocan desde el grupo del consultorio.
    expect(g.chunks({ name: "app/(portal)/portal/(hub)/ajustes/page" })).toBe(false);
    expect(g.chunks({ name: "app/(portal)/portal/vincular/page" })).toBe(false);
  });

  it("lo que ya está en el layout del padre es del shell de arriba (el anidado no lo toma y va debajo)", async () => {
    const mod = await load();
    const nested = mod.shellCacheGroup("(portal)/portal/(hub)");
    const parent = mod.shellCacheGroup("(portal)/portal");
    const { module, ctx } = inChunks([
      "app/(portal)/portal/layout",
      "app/(portal)/portal/(hub)/layout",
      "app/(portal)/portal/(hub)/ajustes/page",
    ]);
    expect(nested.test(module, ctx)).toBe(false);
    expect(parent.test(module, ctx)).toBe(true);
    expect(nested.priority).toBeLessThan(parent.priority);
  });

  it("los anidados son layouts que existen, debajo de un shell de arriba", async () => {
    const mod = await load();
    for (const seg of mod.SHELL_NESTED_LAYOUTS) {
      expect(statSync(join("app", seg, "layout.tsx")).isFile(), seg).toBe(true);
      expect(mod.SHELL_LAYOUTS.some((top) => seg.startsWith(top + "/")), seg).toBe(true);
    }
  });
});

describe("[CF5-ZF7] SHELL_LAYOUTS sigue a los layouts de app/", () => {
  function layoutsUnder(dir: string): string[] {
    const out: string[] = [];
    for (const e of readdirSync(dir)) {
      const p = join(dir, e);
      if (statSync(p).isDirectory()) out.push(...layoutsUnder(p));
      else if (/^layout\.(tsx|ts|jsx|js)$/.test(e)) out.push(relative("app", dir).split(sep).join("/"));
    }
    return out;
  }

  it("cada layout sin otro layout arriba (salvo el root) es un shell, y no hay shells de más", async () => {
    const all = layoutsUnder("app").filter((d) => d !== "");
    const top = all.filter((d) => !all.some((o) => o !== d && d.startsWith(o + "/")));
    expect([...(await load()).SHELL_LAYOUTS].sort()).toEqual(top.sort());
  });
});

describe("[CF5-ZF7] withShellChunks (webpack() de next.config)", () => {
  const cfg = () => ({ optimization: { splitChunks: { cacheGroups: { framework: {}, lib: {} } } } });

  it("lo suma al build de producción del cliente", async () => {
    const mod = await load();
    const out = mod.withShellChunks(cfg(), { isServer: false, dev: false });
    const split = out.optimization?.splitChunks;
    expect(split && Object.keys(split.cacheGroups ?? {})).toEqual([
      "framework",
      "lib",
      ...mod.SHELL_LAYOUTS.concat(mod.SHELL_NESTED_LAYOUTS).map(mod.shellChunkName),
    ]);
  });

  it("no toca el server, el dev ni un splitChunks apagado", async () => {
    const mod = await load();
    for (const opts of [
      { isServer: true, dev: false },
      { isServer: false, dev: true },
    ]) {
      const split = mod.withShellChunks(cfg(), opts).optimization?.splitChunks;
      expect(split && Object.keys(split.cacheGroups ?? {})).toEqual(["framework", "lib"]);
    }
    const off = { optimization: { splitChunks: false as const } };
    expect(mod.withShellChunks(off, { isServer: false, dev: false })).toBe(off);
  });

  it("la config exportada lo usa", async () => {
    const mod = await load();
    expect(mod.default.webpack).toBe(mod.withShellChunks);
  });
});
