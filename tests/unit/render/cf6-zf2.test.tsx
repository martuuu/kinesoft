import React from "react";
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * [CF6-ZF2] CF6a · cierre Z, fixer de UI.
 *
 *   [CF6-ZF2-1] EJP-E2E-H1: el detalle de la biblioteca con un slug que no existe (o con el «Solo yo» de un colega:
 *               `getExercise` → null) RENDERIZA el 404 del workspace y no tira `notFound()`. Con `notFound()` el error
 *               llegaba en el stream, dentro del Suspense de `biblioteca/loading.tsx`, y en el navegador terminaba en
 *               «Algo salió mal» (React #310 en el Router; el porqué completo está en la página). El HTML es el mismo
 *               que el de `app/(app)/not-found.tsx` (sin oráculo entre inexistente y privado ajeno). El E2E que lo
 *               cubre de punta a punta es `[CF6-EJP-E2E1b]` (`tests/e2e/ej-ejercicios.spec.ts`).
 *   [CF6-ZF2-2] Copy de ZB-2 / ZB-3 («¿Quién lo ve?») fijado literal.
 *   [CF6-ZF2-3] ZB-8: si falla el chunk de «Ver cambios», hay «Probar de nuevo» que reintenta la MISMA carga (sin
 *               cerrar y volver a abrir); sigue sin import estático de la lista (`[CF6-MH-U1]`). Por fuente: los render
 *               tests corren sin DOM, y el `import()` fallido no se puede provocar con `renderToStaticMarkup`.
 *   [CF6-ZF2-4] ZB-1 / ZB-9 (d) / ZB-10: estilos por clase (sin `opacity` en la opción bloqueada entera, `numWrap` en la
 *               celda «Cargos» y escondida vacía en la tarjeta apilada).
 */

const { state, notFoundSpy } = vi.hoisted(() => ({
  state: { ex: null as unknown },
  notFoundSpy: { calls: 0 },
}));

vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    notFoundSpy.calls += 1;
    throw new Error("NEXT_NOT_FOUND");
  },
  useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }),
}));
vi.mock("@/lib/module-wall", () => ({ moduleWall: async () => "ok" }));
vi.mock("@/lib/clinical-wall", () => ({ clinicalSurfaceAllowed: async () => true }));
vi.mock("@/lib/exercises", () => ({
  getExercise: async () => state.ex,
  listAllTags: async () => [],
}));
vi.mock("@/lib/exercise-media-internal", async () => {
  const real = await vi.importActual<typeof import("@/lib/exercise-media-internal")>("@/lib/exercise-media-internal");
  return { youtubeId: real.youtubeId, signExerciseMedia: async () => null };
});

import { renderToStaticMarkup } from "react-dom/server";
import Page from "@/app/(app)/biblioteca/[slug]/page";
import AppNotFound from "@/app/(app)/not-found";
import { AUDIENCE_FIELD_COPY } from "@/components/biblioteca/exercise-editor-drawer";

const src = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
/** El código sin comentarios (los comentarios del porqué nombran `notFound()`). */
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

describe("[CF6-ZF2-1] EJP-E2E-H1: el detalle de un ejercicio que no existe (o privado ajeno) renderiza el 404 del workspace", () => {
  it("devuelve el mismo HTML que `app/(app)/not-found.tsx`, sin tirar `notFound()`", async () => {
    state.ex = null;
    notFoundSpy.calls = 0;
    const el = await Page({ params: { slug: "no-existe" }, searchParams: {} });
    expect(notFoundSpy.calls).toBe(0);
    const html = renderToStaticMarkup(el as React.ReactElement);
    expect(html).toContain("No encontramos lo que buscás");
    expect(html).toMatch(/<h1[^>]*>No encontramos lo que buscás<\/h1>/);
    expect(html).toBe(renderToStaticMarkup(<AppNotFound />));
    // Nada del detalle (ni el «Volver», ni chips): idéntico para el inexistente y el privado ajeno.
    expect(html).not.toContain("Volver a Ejercicios");
    expect(html).not.toContain("Algo salió mal");
  });

  it("la página no vuelve a llamar `notFound()` (lo tiraría dentro del Suspense de `biblioteca/loading.tsx`)", () => {
    const page = code(src("app/(app)/biblioteca/[slug]/page.tsx"));
    expect(page).not.toMatch(/\bnotFound\s*\(/);
    expect(page).not.toMatch(/from\s+["']next\/navigation["']/);
    expect(page).toMatch(/if \(!ex\) return <WorkspaceNotFound \/>;/);
    // El 404 del grupo es el mismo componente (una sola fuente del copy).
    expect(code(src("app/(app)/not-found.tsx"))).toContain("<WorkspaceNotFound />");
  });
});

describe("[CF6-ZF2-2] copy de «¿Quién lo ve?» (ZB-2, ZB-3)", () => {
  it("hints y bloqueo, literales", () => {
    expect(AUDIENCE_FIELD_COPY.hint.TENANT).toBe("Lo ve todo el equipo en la biblioteca y lo puede sumar a sus planes.");
    expect(AUDIENCE_FIELD_COPY.hint.AUTHOR).toBe(
      "El resto del equipo no lo ve en la biblioteca ni lo puede sumar a sus planes. El Titular y el Co-titular lo ven igual."
    );
    expect(AUDIENCE_FIELD_COPY.hintAuthorLocked).toBe(
      "Lo eligió quien lo creó, que ya no está en el consultorio. Podés pasarlo a «Todo el consultorio»; después no vas a poder volver a «Solo yo»."
    );
    for (const t of [AUDIENCE_FIELD_COPY.hint.AUTHOR, AUDIENCE_FIELD_COPY.hintAuthorLocked]) {
      expect(t).not.toMatch(/cerrar|Nadie más/);
    }
  });
});

describe("[CF6-ZF2-3] ZB-8: «Ver cambios» con el chunk caído ofrece «Probar de nuevo»", () => {
  it("una sola función de carga, usada al abrir y por el botón de reintento; sin import estático de la lista", () => {
    const card = code(src("components/configuracion/panels/absence-fee-card.tsx"));
    expect(card).toMatch(/const loadHistory = async \(\) => \{[\s\S]*?import\("\.\/absence-fee-history"\)/);
    expect(card.match(/import\("\.\/absence-fee-history"\)/g)).toHaveLength(1);
    expect(card).toMatch(/onClick=\{\(\) => void loadHistory\(\)\}/);
    expect(card).toMatch(/const HISTORY_RETRY = "Probar de nuevo";/);
    expect(card).toMatch(/role="alert"[^>]*>\s*\{HISTORY_CHUNK_FAILED\}/);
    const staticImports = [...card.matchAll(/^import[\s\S]*?from\s+["']([^"']+)["'];?$/gm)].map((m) => m[1]);
    expect(staticImports).not.toContain("./absence-fee-history");
  });
});

describe("[CF6-ZF2-4] estilos por clase (ZB-1, ZB-9 d, ZB-10)", () => {
  it("ZB-1: la opción bloqueada atenúa radio y label, no su hint; sin borde de hover", () => {
    const css = src("components/biblioteca/exercise-editor-drawer.module.css");
    const locked = css.slice(css.indexOf(".audienceOption[data-locked] {"));
    const block = locked.slice(0, locked.indexOf("}") + 1);
    expect(block).not.toContain("opacity");
    expect(css).toMatch(/\.audienceOption\[data-locked\] input,\s*\.audienceOption\[data-locked\] \.audienceLabel \{\s*opacity: 0\.6;/);
    expect(css).toMatch(/\.audienceOption\[data-locked\]:hover \{\s*border-color: var\(--navy-200\);/);
  });

  it("ZB-9 d / ZB-10: «Cargos» parte línea por clase y, vacía, no muestra el rótulo solo en la tarjeta apilada", () => {
    const blocks = src("components/reportes/report-blocks.tsx");
    expect(blocks).toMatch(/<td className=\{cn\(styles\.num, styles\.numWrap\)\} data-label="Cargos">/);
    expect(blocks).not.toMatch(/data-label="Cargos" style=/);
    const css = src("components/reportes/reportes.module.css");
    expect(css).toMatch(/\.numWrap \{\s*white-space: normal;/);
    // Dentro del @media de la tarjeta apilada (después de `.stackable td.num::before`), no global: en escritorio la
    // celda sigue vacía (RC-U-D2).
    const before = css.indexOf(".stackable td.num::before");
    const empty = css.indexOf(".stackable td.numWrap:empty");
    expect(before).toBeGreaterThan(-1);
    expect(empty).toBeGreaterThan(before);
    expect(css.slice(empty, css.indexOf("}", empty))).toContain("display: none");
  });
});
