/**
 * [GA-LOAD-BX1] First load de /agenda: los módulos «gordos» que la sesión LOAD-BX sacó no vuelven a entrar.
 *
 * Por qué existe: `/agenda` estaba en 179,9/180 kB gz (presupuesto del grupo workspace) y el bloque LOAD le suma ~0,2.
 * El `--explain /agenda` del build aislado (19-nov) mostró dos módulos enteros que viajaban por UN import cada uno:
 *   - `lib/preferences-constants` (~0,8 kB gz): la agenda usa el default de `agendaPrefs` y el toggle de favoritos,
 *     pero webpack no separa un módulo por export (el tree-shaking es global al build, no por ruta) y venían con él
 *     `sanitizeCatalogPrefs`, los defaults del catálogo de Plataforma y `DEFAULT_PREFERENCES`;
 *   - `lib/reception-state` (~1,5 kB gz): la card solo necesita `receptionState` y
 *     `waitingMinutes`, y venían las transiciones, el copy de errores y el orden de la Recepción.
 * Ahora la agenda importa `lib/agenda-view-prefs` y `lib/reception-state-core` (sin imports de valor), y los módulos
 * completos los re-exportan para el resto. Los completos solo bajan con los chunks diferidos (drawer, Recepción).
 *
 * Método: clausura ESTÁTICA de imports de valor desde la frontera cliente de /agenda (`agenda-from-wire.tsx`, que es lo
 * que importa la página server), sin seguir `import()` (son chunks aparte) ni entrar a archivos `"use server"` (el
 * cliente recibe solo la referencia de la action). Es lo que webpack pone en el first load de la página. El número
 * real lo mide `npm run perf:bundle` sobre el build aislado.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { abs, rel, resolveLocal } from "@/tests/helpers/import-graph";

const ENTRY = "app/(app)/agenda/agenda-from-wire.tsx";

/** Fuera del first load de /agenda (los completos; sus núcleos livianos sí pueden estar). */
// `lib/booking-capacity` NO va: ya entra por `lib/agenda-filters` (la card pinta «Pendiente de pago»).
const DEFERRED = ["lib/preferences-constants.ts", "lib/reception-state.ts"] as const;

const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
const isUseServer = (src: string) => /^\s*["']use server["'];?/.test(stripComments(src).trimStart());

/**
 * Specifiers ESTÁTICOS de valor (sin `import type` / `export type`, sin `import()`); incluye `export … from`.
 *
 * La cláusula se ancla a UNA sentencia: no cruza `;` ni `=` (que nunca aparecen en la cláusula de un `import`/`export
 * … from`) ni el comienzo de otro `import`/`export` en una línea nueva. Antes era `[\s\S]*?` y un `export type X = …`
 * se tragaba el `export { c } from "…"` siguiente: lo tomaba como de tipo y el re-export de VALOR no se seguía
 * (revisor de la corrida 3, B1).
 */
function staticSpecifiers(src: string): string[] {
  const code = stripComments(src);
  const out: string[] = [];
  const clause = /((?:(?!\n\s*(?:import|export)\b)[^;=])*?)/.source;
  const re = new RegExp(`^\\s*(import|export)\\s+(type\\s+)?${clause}\\s*from\\s*["']([^"']+)["']`, "gm");
  for (const m of code.matchAll(re)) {
    if (!m[2]) out.push(m[4]);
  }
  for (const m of code.matchAll(/^\s*import\s*["']([^"']+)["']/gm)) out.push(m[1]);
  return out;
}

/** Clausura estática desde `entry` con la cadena de cada archivo; no entra a `"use server"`. */
function closure(entry: string): Map<string, string[]> {
  const start = abs(entry);
  const parent = new Map<string, string | null>([[start, null]]);
  const queue = [start];
  while (queue.length) {
    const file = queue.shift()!;
    const src = readFileSync(file, "utf8");
    if (file !== start && isUseServer(src)) continue;
    for (const spec of staticSpecifiers(src)) {
      const local = resolveLocal(spec, file);
      if (!local || parent.has(local)) continue;
      parent.set(local, file);
      queue.push(local);
    }
  }
  const out = new Map<string, string[]>();
  for (const file of parent.keys()) {
    const chain: string[] = [];
    for (let cur: string | null = file; cur; cur = parent.get(cur) ?? null) chain.unshift(rel(cur));
    out.set(rel(file), chain);
  }
  return out;
}

describe("[GA-LOAD-BX1] /agenda: los módulos completos de prefs y recepción no están en el first load", () => {
  const reach = closure(ENTRY);

  it("la clausura llega a la agenda y a los núcleos livianos (el guard no pasa en vacío)", () => {
    expect(reach.has("components/agenda/agenda-client.tsx")).toBe(true);
    expect(reach.has("lib/agenda-client-state.ts")).toBe(true);
    expect(reach.has("lib/agenda-view-prefs.ts")).toBe(true);
    expect(reach.has("lib/reception-state-core.ts")).toBe(true);
  });

  for (const mod of DEFERRED) {
    it(`${mod} no se alcanza por import estático`, () => {
      expect(reach.get(mod) ?? null, (reach.get(mod) ?? []).join(" → ")).toBeNull();
    });
  }

  it("el detector distingue tipo de valor y no sigue `import()` (anti-false-green)", () => {
    const specs = staticSpecifiers(
      [
        'import type { A } from "@/lib/preferences-constants";',
        'import { type B } from "@/lib/x";',
        'export { c } from "@/lib/reception-state";',
        'const d = () => import("@/lib/booking-capacity");',
        "// import { e } from \"@/lib/comentado\";",
      ].join("\n")
    );
    expect(specs).toEqual(["@/lib/x", "@/lib/reception-state"]);
  });

  it("[GA-LOAD-BX1] un `export type X = …` no se traga el `import`/`export … from` siguiente (B1 del revisor)", () => {
    const specs = staticSpecifiers(
      [
        "export type Prefs = { view: string };",
        'export { receptionState } from "@/lib/reception-state-core";',
        "export type Alias = Other",
        'import { toggleFavoritePractitioner } from "@/lib/agenda-view-prefs";',
        "export interface Shape { a: string }",
        'export * from "@/lib/a";',
        "import type {",
        "  T,",
        '} from "@/lib/solo-tipos";',
        "import {",
        "  v,",
        '} from "@/lib/multilinea";',
      ].join("\n")
    );
    expect(specs).toEqual(["@/lib/reception-state-core", "@/lib/agenda-view-prefs", "@/lib/a", "@/lib/multilinea"]);
  });

  it("los completos re-exportan el núcleo: es la MISMA función (no una copia que diverja)", async () => {
    const [full, core, prefs, light] = await Promise.all([
      import("@/lib/reception-state"),
      import("@/lib/reception-state-core"),
      import("@/lib/preferences-constants"),
      import("@/lib/agenda-view-prefs"),
    ]);
    expect(full.receptionState).toBe(core.receptionState);
    expect(full.waitingMinutes).toBe(core.waitingMinutes);
    expect(full.LATE_AFTER_MIN).toBe(core.LATE_AFTER_MIN);
    expect(prefs.DEFAULT_AGENDA_VIEW_PREFS).toBe(light.DEFAULT_AGENDA_VIEW_PREFS);
    expect(prefs.DEFAULT_PREFERENCES.agendaView).toBe(light.DEFAULT_AGENDA_VIEW_PREFS);
    expect(prefs.toggleFavoritePractitioner).toBe(light.toggleFavoritePractitioner);
    expect(prefs.AGENDA_MAX_FAVORITES).toBe(light.AGENDA_MAX_FAVORITES);
  });
});
