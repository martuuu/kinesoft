/**
 * CF6c · LEG-PUB (§36 Anexo C, C-LEG2 y C-LEG5 con P0C-13, W1-REV-5 y LEG-GATE-H3): las dos páginas públicas de la
 * versión que viene y el aviso de la ventana en la casilla de aceptación. Render real con `react-dom/server`.
 *
 * Se mockea solo lo que no es el código bajo test: `next/navigation` (`notFound` tira una señal propia, como en prod
 * corta el render), la red del sitemap (sedes y directorio) y, para SIMULAR `announced` sin tocar `lib/legal.ts`
 * (`LEGAL_NEXT` sigue en `draft` hasta el push A, C-LEG6), el VALOR de `LEGAL_NEXT` con `vi.doMock` + `resetModules`:
 * las páginas, la casilla y la decisión pura se importan de nuevo y leen la constante simulada.
 *
 * - [CF6-LEG-P1] `/terminos/proxima` y `/privacidad/proxima`: con `draft` (hoy) y con `null` → `notFound()`; con
 *   `announced` → el v2 con la versión y el `label` de `LEGAL_NEXT` y el cartel `data-legal-banner` «Entra en vigencia el
 *   <fecha>. Hasta entonces rige la versión actual.» (W1-REV-5: si la página olvida las props, el borrador sale como
 *   vigente). `force-static`, `robots` noindex/nofollow y FUERA del sitemap (P0C-13).
 * - [CF6-LEG-P2] `LegalAcceptCheckbox`: con `draft` no cambia nada; con `announced` suma «El <fecha> entra en vigencia
 *   una versión nueva: leela acá.» con link a `/terminos/proxima` en pestaña nueva, asociado a la casilla.
 * - [CF6-LEG-P3] las constantes de las rutas `/proxima` (LEG-GATE-H3) coinciden con los archivos de las páginas, y la
 *   casilla (bundle público y del turnero) no suma módulos fuera de la decisión liviana.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";

class NotFoundSignal extends Error {}
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new NotFoundSignal("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/lib/clinic-site-internal", () => ({ listEnabledSiteSlugs: async () => [] }));
vi.mock("@/lib/directory-internal", () => ({
  getDirectorySnapshot: async () => ({ professionals: [], clinics: [] }),
}));

import * as legal from "@/lib/legal";
import { LEGAL_NEXT, LEGAL_VERSION_LABEL, PRIVACY_PATH, TERMS_PATH } from "@/lib/legal";

const ROOT = process.cwd();
const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const ANNOUNCED = { ...LEGAL_NEXT!, status: "announced" as const };
const BANNER = "Entra en vigencia el 31 de diciembre de 2026. Hasta entonces rige la versión actual.";

/** Re-importa los módulos bajo test con `LEGAL_NEXT` simulado (`undefined` = el real de `lib/legal.ts`). */
async function load(next?: typeof LEGAL_NEXT) {
  vi.resetModules();
  if (next !== undefined) {
    vi.doMock("@/lib/legal", async (orig) => ({ ...(await orig<typeof legal>()), LEGAL_NEXT: next }));
  }
  const [terms, privacy, accept, route] = await Promise.all([
    import("@/app/(legal)/terminos/proxima/page"),
    import("@/app/(legal)/privacidad/proxima/page"),
    import("@/components/legal/legal-accept"),
    import("@/components/legal/legal-next-route"),
  ]);
  return { terms, privacy, accept, route };
}

afterEach(() => {
  vi.doUnmock("@/lib/legal");
  vi.resetModules();
});

describe("[CF6-LEG-P1] /terminos/proxima y /privacidad/proxima", () => {
  it("hoy (`draft`) las dos dan notFound()", async () => {
    expect(LEGAL_NEXT?.status).toBe("draft");
    const { terms, privacy, route } = await load();
    expect(route.announcedLegalNext(LEGAL_NEXT)).toBeNull();
    expect(() => terms.default()).toThrow(NotFoundSignal);
    expect(() => privacy.default()).toThrow(NotFoundSignal);
  });

  it("sin versión que venga (`null`, después del push B) también notFound()", async () => {
    const { terms, privacy, route } = await load(null);
    expect(route.announcedLegalNext(null)).toBeNull();
    expect(() => terms.default()).toThrow(NotFoundSignal);
    expect(() => privacy.default()).toThrow(NotFoundSignal);
  });

  it("con `announced`: el v2 con la versión y el label de LEGAL_NEXT, y el cartel (W1-REV-5)", async () => {
    const { terms, privacy, route } = await load(ANNOUNCED);
    expect(route.announcedLegalNext(ANNOUNCED)).toEqual(ANNOUNCED);
    for (const [name, Page, title] of [
      ["terminos", terms.default, "Términos y condiciones"],
      ["privacidad", privacy.default, "Política de privacidad"],
    ] as const) {
      const h = renderToStaticMarkup(<Page />);
      expect(h, name).toContain("data-legal-banner");
      expect(h, name).toMatch(new RegExp(`<time dateTime="${ANNOUNCED.version}">${ANNOUNCED.label}</time>`));
      expect(text(h), name).toContain(BANNER);
      expect(text(h), name).toContain(title);
      // Nunca el borrador como vigente ni el cartel de la vista previa.
      expect(text(h), name).not.toContain(LEGAL_VERSION_LABEL);
      expect(text(h), name).not.toContain("Borrador");
    }
  });

  it("force-static, noindex/nofollow y fuera del sitemap (P0C-13)", async () => {
    const { terms, privacy } = await load();
    for (const m of [terms, privacy]) {
      expect(m.dynamic).toBe("force-static");
      expect(m.metadata.robots).toEqual({ index: false, follow: false });
    }
    expect(terms.metadata.title).toBe("Términos y condiciones · próxima versión");
    expect(privacy.metadata.title).toBe("Política de privacidad · próxima versión");
    const sitemap = (await import("@/app/sitemap")).default;
    const urls = (await sitemap()).map((e) => e.url);
    expect(urls.some((u) => u.endsWith(TERMS_PATH))).toBe(true);
    expect(urls.filter((u) => u.includes("/proxima"))).toEqual([]);
  });
});

describe("[CF6-LEG-P2] LegalAcceptCheckbox con la ventana de aviso (C-LEG5)", () => {
  it("hoy (`draft`): sin aviso, sin link a /proxima ni aria-describedby", async () => {
    const { accept, route } = await load();
    expect(route.legalAcceptWindowNotice(LEGAL_NEXT)).toBeNull();
    const h = renderToStaticMarkup(<accept.LegalAcceptCheckbox id="x-legal" />);
    expect(text(h)).not.toContain("entra en vigencia");
    expect(h).not.toContain("/proxima");
    expect(h).not.toContain("aria-describedby");
    expect(h).not.toContain("data-legal-next-notice");
  });

  it("con `announced`: «El <fecha> entra en vigencia una versión nueva: leela acá.» con link en pestaña nueva", async () => {
    const { accept, route } = await load(ANNOUNCED);
    expect(route.legalAcceptWindowNotice(ANNOUNCED)).toEqual({
      date: "31 de diciembre de 2026",
      href: route.TERMS_NEXT_PATH,
    });
    const h = renderToStaticMarkup(<accept.LegalAcceptCheckbox id="x-legal" />);
    expect(text(h)).toContain("El 31 de diciembre de 2026 entra en vigencia una versión nueva: leela acá .");
    const a = h.match(/<a[^>]*href="\/terminos\/proxima"[^>]*>leela acá<\/a>/)?.[0] ?? "";
    expect(a).toContain('target="_blank"');
    expect(a).toContain('rel="noopener noreferrer"');
    // El aviso va FUERA del <label> (un clic en el texto no tilda la casilla) y lo anuncia el lector de pantalla.
    const label = h.slice(h.indexOf("<label"), h.indexOf("</label>"));
    expect(label).not.toContain("/proxima");
    expect(h).toMatch(/<p id="x-legal-next"[^>]*data-legal-next-notice/);
    expect(h.match(/<input[^>]*>/)?.[0]).toContain('aria-describedby="x-legal-next"');
    // La casilla sigue igual: links vigentes, sin tildar, required.
    expect(h).toContain(`href="${TERMS_PATH}"`);
    expect(h).toContain(`href="${PRIVACY_PATH}"`);
  });

  it("con `announced` y error: la casilla describe las dos cosas y el error sigue asociado", async () => {
    const { accept } = await load(ANNOUNCED);
    const h = renderToStaticMarkup(<accept.LegalAcceptCheckbox id="x-legal" error={legal.LEGAL_ACCEPT_ERROR} />);
    const box = h.match(/<input[^>]*>/)?.[0] ?? "";
    expect(box).toContain('aria-describedby="x-legal-next x-legal-error"');
    expect(box).toContain('aria-errormessage="x-legal-error"');
    expect(box).toContain('aria-invalid="true"');
  });
});

describe("[CF6-LEG-P3] rutas /proxima y bytes de la casilla", () => {
  it("las constantes coinciden con las páginas (LEG-GATE-H3)", async () => {
    const { route } = await load();
    expect(route.TERMS_NEXT_PATH).toBe(`${TERMS_PATH}/proxima`);
    expect(route.PRIVACY_NEXT_PATH).toBe(`${PRIVACY_PATH}/proxima`);
    for (const p of [route.TERMS_NEXT_PATH, route.PRIVACY_NEXT_PATH]) {
      expect(existsSync(join(ROOT, "app", "(legal)", ...p.split("/").filter(Boolean), "page.tsx")), p).toBe(true);
    }
  });

  it("la casilla y la decisión no suman módulos al bundle público (solo lib/legal y la fecha del v2)", () => {
    const imports = (f: string) =>
      [...readFileSync(join(ROOT, f), "utf8").matchAll(/^import\s.*from\s+"([^"]+)";?$/gm)].map((m) => m[1]).sort();
    expect(imports("components/legal/legal-accept.tsx")).toEqual(
      ["@/components/legal/legal-next-route", "@/components/ui/icons", "@/lib/legal", "next/link"].sort()
    );
    expect(imports("components/legal/legal-next-route.ts")).toEqual(
      ["@/components/legal/next/legal-next", "@/lib/legal"].sort()
    );
    // `next/legal-next` es puro: sin JSX y solo `import type` (no arrastra el texto del v2 al cliente).
    const nextSrc = readFileSync(join(ROOT, "components/legal/next/legal-next.ts"), "utf8");
    expect(nextSrc.match(/^import\s(?!type\s).*$/gm) ?? []).toEqual([]);
  });
});
