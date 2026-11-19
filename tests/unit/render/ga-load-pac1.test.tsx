import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";

/**
 * GA · LOAD-PAC1 (W2 del bloque LOAD, relevamiento `.docs/plannings-claude/ga-load0-relevamiento.md` §2) · lo que se
 * ve distinto en Pacientes al adoptar las primitivas de carga:
 *  - [GA-LOAD-PAC1-2] «Exportar CSV» de la barra masiva es un `DownloadButton` (botón, no `window.open`) con el look de
 *    píldora de la barra navy; mismo endpoint con `ids`.
 *  - [GA-LOAD-PAC1-3] «Exportar CSV» del encabezado: `DownloadButton` al mismo endpoint (con `archived=only` en
 *    «Archivados»), sin `<a target=_blank>`.
 *  - [GA-LOAD-PAC1-4] los dos filtros (obra social y «Filtros avanzados») son `NavForm`: sin `method="get"`, la región
 *    de estado montada, los mismos nombres de campo y `action="/pacientes"`.
 *  - [GA-LOAD-PAC1-5] «Cargar paciente» navega con `navigateTo` (el «Creando…» sigue hasta la ficha), sin
 *    `router.push` ni `onClose()` antes de navegar.
 *
 * SSR sin jsdom: se mockean el router y las server actions, nunca los componentes bajo test.
 */
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/pacientes",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/lib/patients", () => ({ setPatientArchived: vi.fn(), bulkArchivePatients: vi.fn() }));
vi.mock("@/lib/patients-bulk-assign", () => ({ bulkAssignPatients: vi.fn() }));

import { BulkActionBar, BulkSelectProvider } from "@/components/patients/bulk-select";
import { AdvancedPatientFilters } from "@/components/patients/advanced-filters";
import { InsurerFilterSelect } from "@/components/patients/insurer-filter-select";
import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import { ToastProvider } from "@/components/ui/toast";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { modulesFor } from "@/lib/tenant-modules";
import { maskComments } from "../../helpers/load-scan";

const KINE = modulesFor({ vertical: "KINESIOLOGY", plan: "CLINICA", publicBookingEnabled: false, moduleGrants: [], moduleRevokes: [] });
const ROOT = join(__dirname, "..", "..", "..");
const src = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
/** Sin comentarios: los «antes era `window.open`» de los porqués no son código. */
const code = (rel: string) => maskComments(src(rel));

function wrap(node: ReactNode, selected?: string[]) {
  return renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>
        <TenantModulesProvider modules={Array.from(KINE)} vertical="KINESIOLOGY">
          <BulkSelectProvider initialSelected={selected}>{node}</BulkSelectProvider>
        </TenantModulesProvider>
      </ConfirmProvider>
    </ToastProvider>,
  );
}

describe("[GA-LOAD-PAC1] Pacientes adopta el estado de carga", () => {
  it("[GA-LOAD-PAC1-2] barra masiva: «Exportar CSV» es un botón de descarga con look de píldora, sin window.open", () => {
    const html = wrap(<BulkActionBar />, ["p1", "p2"]);
    const btn = html.match(/<button[^>]*>Exportar CSV<\/button>/)?.[0];
    expect(btn).toBeDefined();
    expect(btn).toMatch(/class="k-btn k-btn-ghost [^"]*bulkPill/);
    expect(btn).not.toMatch(/aria-busy/);
    const s = code("components/patients/bulk-select.tsx");
    expect(s).not.toMatch(/window\.open/);
    expect(s).toMatch(/<DownloadButton\s+href=\{exportHref\}/);
    expect(s).toMatch(/new URLSearchParams\(\{ ids: ids\.join\(","\) \}\)/);
    expect(src("components/patients/patients-directory.module.css")).toMatch(/\.bulkPill\.bulkPill \{[^}]*background: transparent;[^}]*color: #fff;/);
  });

  it("[GA-LOAD-PAC1-3] encabezado: `DownloadButton` al mismo export (archivados incluidos), sin `<a target=_blank>`", () => {
    const page = code("app/(app)/pacientes/page.tsx");
    expect(page).toMatch(/<DownloadButton\s+href=\{`\/api\/pacientes\/export\$\{filter === "archived" \? "\?archived=only" : ""\}`\}\s+filename="pacientes\.csv"/);
    expect(page).not.toMatch(/target="_blank"/);
  });

  it("[GA-LOAD-PAC1-4] filtros: `NavForm` (sin GET nativo), mismos campos y la región de estado montada", () => {
    const os = renderToStaticMarkup(<InsurerFilterSelect value="" insurers={[{ id: "os_1", name: "OSDE" }]} preserved={{ q: "ana" }} />);
    expect(os).toMatch(/<form[^>]*action="\/pacientes"/);
    expect(os).not.toMatch(/method=/);
    expect(os).toMatch(/<select[^>]*name="os"[^>]*data-autosubmit=""/);
    expect(os).toContain('name="q" value="ana"');
    expect(os).toContain('role="status"');

    const adv = wrap(<AdvancedPatientFilters conditions={[]} preservedParams={{ sort: "lastName.asc" }} current={{ ageMin: "20" }} clinicalRead />);
    expect(adv).toMatch(/<form class="[^"]*filtersForm[^"]*"[^>]*action="\/pacientes"/);
    expect(adv).not.toMatch(/method="get"/);
    for (const name of ["ageMin", "ageMax", "lastVisitFrom", "lastVisitTo", "dni", "asignado", "origen"]) {
      expect(adv).toContain(`name="${name}"`);
    }
    expect(adv).toContain('name="sort" value="lastName.asc"');
    expect(adv).toContain('role="status"');
    expect(adv).toMatch(/type="submit"[^>]*>Aplicar filtros/);
  });

  it("[GA-LOAD-PAC1-5] «Cargar paciente» navega con `navigateTo`, sin `router.push` ni cerrar antes", () => {
    const s = code("components/patients/new-patient-drawer.tsx");
    expect(s).toMatch(/navigateTo: \(d\) => `\/pacientes\/\$\{d\.id\}`/);
    expect(s).not.toMatch(/router\.push|useRouter/);
    expect(s).not.toMatch(/\.then\(\(outcome\)/);
  });
});
