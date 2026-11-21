/**
 * GA SET-2X (corrida 7, ola 2; §0.4 y Anexo B del diseño) · los emisores que llevaban a un ancla VIEJA de Configuración
 * pasan a la clave nueva. Los alias de URL (`CONFIG_TAB_ALIASES`) quedan para los mails y avisos ya enviados; esto
 * afirma que lo NUEVO sale directo:
 *  - el mail «Soporte entró a tu consultorio» → `?tab=accesos-soporte` (antes `?tab=soporte#accesos`);
 *  - el aviso de Inicio «Configurá los plazos del portal» → `?tab=politica#plazos` (antes `?tab=general#portal-paciente`);
 *  - el mail del export nombra el lugar con un solo rótulo, el del registro («Respaldo y exportación»).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { supportAccessEmail, tenantExportRequestEmail } from "@/lib/email/templates";
import { PATH_HINTS, pathHintText, pathHintUrl } from "@/lib/path-hints";
import { PortalWindowsNotice, PORTAL_WINDOWS_NOTICE_HREF } from "@/components/dashboard/portal-windows-notice";
import { ToastProvider } from "@/components/ui/toast";
import { linksOf, stripComments } from "../helpers/single-home";

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
}));
// La única red del aviso: descartarlo (`useSaveAction` → `dismissReminder`).
vi.mock("@/lib/notifications", () => ({ dismissReminder: async () => ({ ok: true, data: undefined }) }));

const APP = "https://app.example.com";
const src = (p: string) => stripComments(readFileSync(join(process.cwd(), p), "utf8"));

describe("[GA-SET-2X] emisores a la clave nueva", () => {
  it("[GA-SET-2X-1] el mail de soporte lleva a «Accesos de soporte» (pestaña propia), armado desde el registro", () => {
    const code = src("lib/support-session-internal.ts");
    expect(code).not.toContain("soporte#accesos");
    expect(code).not.toContain("/configuracion?tab=");
    expect(code).toContain('PATH_HINTS["accesos-soporte"]');
    expect(pathHintUrl(PATH_HINTS["accesos-soporte"], `${APP}/`)).toBe(`${APP}/configuracion?tab=accesos-soporte`);
  });

  it("[GA-SET-2X-2] el aviso de Inicio lleva a los plazos de «Cancelaciones, seña y ausencias» y es un enlace al hogar `plazos`", () => {
    expect(PORTAL_WINDOWS_NOTICE_HREF).toBe("/configuracion?tab=politica#plazos");
    expect(PORTAL_WINDOWS_NOTICE_HREF).toBe(PATH_HINTS["politica#plazos"].href);
    const h = renderToStaticMarkup(createElement(ToastProvider, null, createElement(PortalWindowsNotice)));
    expect(h).toContain(`href="${PORTAL_WINDOWS_NOTICE_HREF}"`);
    expect(h).toContain('data-set-link="plazos"');
    expect(linksOf("plazos").some((l) => l.startsWith("components/dashboard/portal-windows-notice.tsx:"))).toBe(true);
  });

  it("[GA-SET-2X-3] el mail de soporte nombra «Accesos de soporte, en Configuración» y el botón lleva ahí", () => {
    // `PATH_HINTS` tipa `href: string | null`: el overload devuelve `string | null` aunque la pestaña siempre tiene href.
    const url = pathHintUrl(PATH_HINTS["accesos-soporte"], APP) ?? "";
    expect(url).toBe(`${APP}/configuracion?tab=accesos-soporte`);
    const m = supportAccessEmail({ tenantName: "Kine Sur", superadminEmail: "s@x.com", startedAt: new Date(), url });
    expect(pathHintText(PATH_HINTS["accesos-soporte"])).toBe("Accesos de soporte, en Configuración");
    expect(m.text).toContain("Accesos de soporte, en Configuración");
    expect(m.text).toContain(`\n${url}\n`);
    expect(src("lib/email/templates.ts")).not.toMatch(/PATH_HINTS\["(soporte#accesos|general#funciones)"\]/);
  });

  it("[GA-SET-2X-4] el mail del export usa un solo nombre para el lugar (sin «Exportar datos»)", () => {
    const m = tenantExportRequestEmail({ tenantName: "Kine Sur", url: `${APP}/configuracion?tab=exportar&tenant=t1` });
    for (const part of [m.subject, m.text, m.html]) expect(part).not.toContain("Exportar datos");
    expect(m.text).toContain(`también lo encontrás en ${pathHintText(PATH_HINTS.exportar)}`);
    expect(m.text).toContain(`Ir a ${PATH_HINTS.exportar.label}`);
  });
});
