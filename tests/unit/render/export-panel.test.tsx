import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ExportPanel, exportHref } from "@/components/configuracion/panels/export-panel";

/** [BO5-C] Configuración → «Exportar datos»: qué incluye, qué no (binarios), botón de descarga y aviso de demora. */
describe("[BO5-C] ExportPanel", () => {
  // [CZ-EXP] Desde CZ (ZA-8 de BC2) la descarga es un botón que confirma el código (step-up) y recién después navega:
  // el link directo a la ruta salió (la ruta da 403 sin el código). El flujo y el aviso se prueban en cz-exp-ui.
  it("[CZ-EXP] botón de descarga (sin tenant: el consultorio activo), sin link directo a la ruta", () => {
    const html = renderToStaticMarkup(<ExportPanel />);
    expect(html).toMatch(/<button[^>]*data-export-download=""[^>]*>Descargar export<\/button>/);
    expect(html).not.toContain('href="/api/consultorio/export');
  });

  it("con tenantId lo manda en ?tenant= codificado (la URL se arma al confirmar el código)", () => {
    expect(exportHref("abc 1")).toBe("/api/consultorio/export?tenant=abc%201");
    expect(renderToStaticMarkup(<ExportPanel tenantId="t1" />)).not.toContain("href=");
  });

  it("dice que los archivos adjuntos no van y que puede tardar", () => {
    const html = renderToStaticMarkup(<ExportPanel />);
    expect(html).toContain("Los archivos adjuntos");
    expect(html).toContain("puede tardar");
    // ZB-19: la HC la nombra el ítem «Toda la historia clínica, de todos los profesionales».
    expect(html).toContain("Toda la historia clínica");
  });

  it("[CF-L] sin claims de EVA (salió de la app, decisión de Martin 30-oct)", () => {
    // Las filas de `EvaScore` siguen en el archivo (`lib/tenant-export-logic.ts`, «los datos quedan»), pero el panel ya
    // no la nombra: es una pantalla de la app y la app ya no tiene EVA.
    const html = renderToStaticMarkup(<ExportPanel />);
    expect(html).not.toMatch(/\bEVA\b/);
    // ZB-19 (BC2): la línea genérica de la HC salió (repetía el ítem «Toda la historia clínica…»); la HC sigue nombrada.
    expect(html).toContain("Toda la historia clínica, de todos los profesionales");
  });
});
