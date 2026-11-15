/**
 * CZ W1 · CZ-EXP · `[CZ-EXP-U1..6]` — la UI del export completo con step-up (ZA-8 de BC2, decisión 4 del 15-nov).
 *
 * Antes el botón era un `<a href="/api/consultorio/export" download>`: una navegación del navegador, sin dónde enganchar
 * el modal del código. Desde CZ la ruta pide la 2FA y el código fresco (403 si falta), así que el link pasa a ser un botón
 * que primero confirma con `confirmTenantExportStepUp` y recién después navega. Lo que se fija acá: que no quede ningún
 * link directo a la ruta en Configuración ni en /suspendido, el aviso «por seguridad clínica» y que /suspendido (superficie
 * pública, C-F7: sin Modal ni framer) use la variante en línea y no la del modal.
 *
 * Render real sin DOM (renderToStaticMarkup). `next/dynamic` se apaga (el challenge y el modal se cargan al pedir el
 * código, nunca en el primer render).
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";

vi.mock("next/dynamic", () => ({ default: () => () => null }));

import { ExportPanel } from "@/components/configuracion/panels/export-panel";
import { ExportButton } from "@/components/configuracion/panels/export-button";
import {
  EXPORT_COPY,
  EXPORT_ROUTE,
  ExportButtonInline,
  exportHref,
} from "@/components/configuracion/panels/export-download";
import { STEP_UP_SETUP_REQUIRED } from "@/components/account/step-up-modal";

const ROOT = process.cwd();
const src = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

describe("[CZ-EXP] export completo: botón con step-up, sin link directo", () => {
  it("[CZ-EXP-U1] Configuración: botones (no `<a download>`), ninguno con href a la ruta, y el aviso por seguridad clínica", () => {
    const html = renderToStaticMarkup(
      <ExportPanel
        tenantId="t1"
        blocked={[{ tenantId: "t-s", tenantName: "Suspendido SA", kind: "suspended" }]}
        requestedTenantId={null}
      />
    );
    expect(html).not.toContain(`href="${EXPORT_ROUTE}`);
    expect(html).not.toMatch(/<a[^>]*download/);
    expect(html).toMatch(/<button[^>]*data-export-download="t-s"/);
    expect(html).toMatch(/<button[^>]*data-export-download=""/);
    expect(html).toContain("Descargar el export de Suspendido SA (suspendido)");
    expect(html).toContain("Descargar el export de este consultorio");
    expect(html).toContain(EXPORT_COPY.stepUpReason);
  });

  it("[CZ-EXP-U2] el copy del aviso es el literal del contrato (35.4 nota a)", () => {
    expect(EXPORT_COPY.stepUpReason).toBe(
      "Te pedimos el código por seguridad clínica: el export incluye la historia clínica de todo el consultorio."
    );
  });

  it("[CZ-EXP-U3] sin 2FA, la variante en línea dice lo mismo que el modal («configurala» que ya existía)", () => {
    expect(EXPORT_COPY.setup).toBe(STEP_UP_SETUP_REQUIRED);
  });

  it("[CZ-EXP-U4] el botón suelto y el en línea renderizan un `<button>` sin href (la URL se arma recién al confirmar)", () => {
    const a = renderToStaticMarkup(<ExportButton tenantId="abc 1" primary label="Descargar export" />);
    const b = renderToStaticMarkup(<ExportButtonInline tenantId="abc 1" label="Descargar el export de mis datos" />);
    for (const html of [a, b]) {
      expect(html).toMatch(/^<span[^>]*><button/);
      expect(html).not.toContain("href=");
    }
    expect(exportHref("abc 1")).toBe("/api/consultorio/export?tenant=abc%201");
    expect(exportHref(null)).toBe(EXPORT_ROUTE);
  });

  it("[CZ-EXP-U5] /suspendido usa la variante en línea: ni `<a download>`, ni export-panel, ni el modal de step-up", () => {
    const page = src("app/suspendido/page.tsx");
    expect(page).toContain("ExportButtonInline");
    // El `<a … download>` de antes tenía `href={exportHref(…)}` y `download` en su propia línea (los comentarios lo nombran).
    expect(page).not.toContain("exportHref(");
    expect(page).not.toMatch(/^\s*download\s*$/m);
    expect(page).not.toContain("panels/export-panel");
    expect(page).not.toContain("panels/export-button");
    // La variante en línea no puede traer el modal (Modal → framer): /suspendido es superficie pública (C-F7). El guard
    // del grafo completo es public-surface-imports; esto lo dice en una línea.
    const light = src("components/configuracion/panels/export-download.tsx");
    expect(light).not.toMatch(/from "@\/components\/account\/step-up-modal"/);
    expect(light).not.toMatch(/from "@\/components\/ui\/(modal|toast|drawer)"/);
  });

  it("[CZ-EXP-U6] la action se importa ESTÁTICA (Next 14.2 no registra las de `import()`, AUDIT:2333) y carga lib/session recién al llamarla", () => {
    // INT-W1 dio vuelta este caso: CZ-EXP la cargaba con `import()` y `check:actions` (post-build) la habría marcado como
    // id que el server no conoce («Failed to find Server Action», el bug de CF-RT). Molde: `lib/realtime-token-action.ts`.
    const light = src("components/configuracion/panels/export-download.tsx");
    expect(light).toMatch(/^import \{ confirmTenantExportStepUp \} from "@\/lib\/tenant-export-stepup";$/m);
    expect(light).not.toMatch(/import\("@\/lib\/tenant-export-stepup"\)/);
    const action = src("lib/tenant-export-stepup.ts");
    expect(action).not.toMatch(/^import [^t][^\n]*@\/lib\/(session|two-factor-step-up)"/m);
    expect(action).toMatch(/import\("@\/lib\/session"\)/);
  });

  it("[CZ-EXP-U7] el modal del código repite el porqué del export (handoff CZ-EXP-H2 aplicado por INT)", () => {
    // El modal es compartido: la prop es opcional y sin ella queda la descripción genérica. Fuente, porque el modal solo
    // se abre en el cliente (estado `ask`) y renderToStaticMarkup no lo pinta.
    expect(src("components/configuracion/panels/export-panel.tsx")).toContain("stepUpReason={EXPORT_COPY.stepUpReason}");
    const modal = src("components/account/step-up-modal.tsx");
    expect(modal).toMatch(/stepUpReason\?: string/);
    expect(modal).toContain("`${stepUpReason} Después no te lo vamos a pedir por 10 minutos.`");
    expect(modal).toContain('"Esta acción pide un código. Después no te lo vamos a pedir por 10 minutos."');
  });
});
