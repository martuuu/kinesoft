import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * GA SET-2B (D-SET-5): render del buscador «¿Dónde cambio…?» y su montaje en el cliente de Configuración.
 *
 * [GA-SET-2B-R1] marcado de combobox (APG): `role="combobox"` en el campo, `aria-expanded`, `aria-controls` hacia un
 *                listbox que siempre está en el DOM (escondido sin resultados), `aria-autocomplete="list"` y una región
 *                viva. Cerrado no pinta opciones (el índice todavía no se pidió: se pide al enfocar).
 * [GA-SET-2B-R2] el cliente lo monta en el encabezado de la página, arriba de la barra, en compu y en celular (el
 *                encabezado está fuera de `data-view`).
 */
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/configuracion",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T,>(fn: T) => fn };
});

import { CONFIG_SEARCH_LIST_ID, CONFIG_SEARCH_SHELL_COPY as CONFIG_SEARCH_COPY, ConfigSearch } from "@/components/configuracion/config-search";
import { ConfiguracionClient } from "@/components/configuracion/configuracion-client";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import type { TenantModule } from "@/lib/tenant-modules";

describe("[GA-SET-2B-R1] marcado del combobox", () => {
  const html = renderToStaticMarkup(<ConfigSearch visible={["general", "soporte"]} flags={[]} onSelect={() => {}} />);

  it("el campo es un combobox con su listbox", () => {
    const input = html.match(/<input[^>]*>/)?.[0] ?? "";
    expect(input).toContain('role="combobox"');
    expect(input).toContain('aria-expanded="false"');
    expect(input).toContain(`aria-controls="${CONFIG_SEARCH_LIST_ID}"`);
    expect(input).toContain('aria-autocomplete="list"');
    expect(input).toContain(`aria-label="${CONFIG_SEARCH_COPY.label}"`);
    expect(input).toContain(`placeholder="${CONFIG_SEARCH_COPY.placeholder}"`);
    expect(input).not.toContain("aria-activedescendant");
  });

  it("el listbox existe (escondido) y cerrado no hay opciones; hay región viva", () => {
    expect(html).toMatch(new RegExp(`<ul[^>]*id="${CONFIG_SEARCH_LIST_ID}"[^>]*role="listbox"[^>]*hidden`));
    expect(html).not.toContain('role="option"');
    expect(html).toContain('role="status"');
    expect(html).not.toContain('role="tab"');
  });
});

describe("[GA-SET-2B-R2] montaje en Configuración", () => {
  it("va en el encabezado, antes de la barra", () => {
    const html = renderToStaticMarkup(
      <ToastProvider>
        <ConfirmProvider>
          <ConfiguracionClient
            role="OWNER"
            access={{ tenantAdmin: true, billing: true, team: true, sensitive: true, archives: true }}
            modules={["diagnostico", "evoluciones"] as TenantModule[]}
            tenant={null}
            insurers={[]}
            services={[]}
            team={[]}
            pending={[]}
            practitioners={[]}
            customConditions={[]}
            locations={[]}
            rooms={[]}
            scheduleSummary={[]}
            planUsage={null}
            supportSessions={[]}
            initialTab="soporte"
          />
        </ConfirmProvider>
      </ToastProvider>
    );
    const search = html.indexOf("data-config-search");
    expect(search).toBeGreaterThan(-1);
    expect(search).toBeLessThan(html.indexOf("data-config-nav"));
    expect(html.slice(0, search)).toContain("Configuración");
  });
});
