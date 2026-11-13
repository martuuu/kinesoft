/**
 * [F1-INT-W2] Integrador de F1 W2: lo que aplicó el integrador sobre archivos sin dueño de sesión.
 *
 * - `X-Robots-Tag` de `/e/<code>` (handoff EJ-UL → `next.config.mjs`, C-EJ6): un server component no puede poner headers
 *   de respuesta, así que el `noindex` de la metadata no alcanza para los buscadores que no parsean el HTML. Se afirma
 *   sobre el `headers()` REAL del config (como `pwa-manifest.test.ts` con `/sw.js`) y que robots.txt NO bloquea `/e/`
 *   (un `Disallow` le impediría al crawler de la vista previa de WhatsApp leer la página, y a un buscador leer el noindex).
 * - `app/(booking)/e/[code]/error.tsx` (W2-REV-8): el error del link público no puede hablar de «la reserva» (lo
 *   agarraba el boundary del turnero).
 * - CSS del portal (handoff EJ-UP → `treatment.module.css`): sin la regla `.thumbCount`, «N fotos» salía como texto
 *   suelto encima de la miniatura (W2-REV-6).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

type Rule = { source: string; headers: { key: string; value: string }[] };

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function rules(): Promise<Rule[]> {
  const mod = await import("../../next.config.mjs");
  const cfg = mod.default as { headers: () => Promise<Rule[]> };
  return cfg.headers();
}

describe("[F1-INT-W2] next.config.mjs · /e/<code>", () => {
  it("[F1-INT-W2-1] X-Robots-Tag noindex, nofollow en /e/:code*; la global sigue en el índice 0", async () => {
    vi.stubEnv("SENTRY_DSN", "");
    const r = await rules();
    expect(r[0].source).toBe("/(.*)");
    const e = r.filter((x) => x.source === "/e/:code*");
    expect(e).toHaveLength(1);
    expect(e[0].headers).toEqual([{ key: "X-Robots-Tag", value: "noindex, nofollow" }]);
  });

  it("[F1-INT-W2-2] robots.txt no bloquea /e/ (el crawler de la vista previa tiene que poder leer la página)", async () => {
    const mod = await import("@/app/robots");
    const out = mod.default() as { rules: { disallow?: string | string[] } | { disallow?: string | string[] }[] };
    const all = (Array.isArray(out.rules) ? out.rules : [out.rules]).flatMap((x) =>
      x.disallow == null ? [] : Array.isArray(x.disallow) ? x.disallow : [x.disallow]
    );
    expect(all.some((d) => d === "/e" || d.startsWith("/e/"))).toBe(false);
  });
});

describe("[F1-INT-W2] treatment.module.css · miniatura 4:5 e insignia «N fotos»", () => {
  const css = readFileSync(join(process.cwd(), "components/portal/treatment/treatment.module.css"), "utf8");

  it("[F1-INT-W2-3] la insignia tiene regla propia y la miniatura del ejercicio es 56×70", () => {
    expect(css).toMatch(/\.thumbCount\s*\{[^}]*position:\s*absolute/);
    expect(css).toMatch(/\.row\[data-kind="exercise"\] \.thumb\s*\{[^}]*width:\s*56px;[^}]*height:\s*70px/);
    expect(css).toMatch(/li \+ li > \.row\[data-kind="exercise"\]::before\s*\{\s*left:\s*86px/);
  });

  it("[F1-INT-W2-4] el zoom al pasar el mouse solo con hover real y sin «reducir movimiento»", () => {
    const i = css.indexOf("transform: scale(1.05)");
    expect(i).toBeGreaterThan(0);
    const media = css.lastIndexOf("@media", i);
    expect(css.slice(media, i)).toContain("(hover: hover) and (prefers-reduced-motion: no-preference)");
  });
});

describe("[F1-INT-W2] error del link público /e/<code>", () => {
  it("[F1-INT-W2-5] texto neutro: habla del ejercicio, no de la reserva", async () => {
    const { default: ExerciseLinkError } = await import("@/app/(booking)/e/[code]/error");
    const html = renderToStaticMarkup(
      createElement(ExerciseLinkError, { error: Object.assign(new Error("x"), { digest: "d" }), reset: () => {} })
    );
    expect(html).toContain("No pudimos cargar el ejercicio");
    expect(html).not.toMatch(/reserva/i);
    expect(html).toMatch(/<h1[^>]*>/);
  });
});
