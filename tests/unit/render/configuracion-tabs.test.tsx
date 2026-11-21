import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [EV0-fix] Pestañas de Configuración por módulo y nombre accesible del Switch.
 * Componentes reales con props; sin mocks. GA SET-1B: la barra es `ConfigNav` (C-SET5) con el registro real
 * (`CONFIG_TAB_GROUPS`) y la visibilidad real (`visibleConfigTabs`); los rótulos, los de SET-1 (Anexo C).
 */
import type { Role } from "@prisma/client";
import { Switch, legacyConfigAccess, visibleConfigTabs } from "@/components/configuracion/controls";
import { ConfigNav } from "@/components/configuracion/config-nav";
import { CONFIG_TAB_GROUPS, CONFIG_TAB_LABEL } from "@/lib/path-hints";
import { modulesFor, type TenantModule } from "@/lib/tenant-modules";

const GENERAL = Array.from(modulesFor({ vertical: "GENERAL", plan: "INDIVIDUAL", publicBookingEnabled: false, moduleGrants: [], moduleRevokes: [] }));
const KINE = Array.from(modulesFor({ vertical: "KINESIOLOGY", plan: "INDIVIDUAL", publicBookingEnabled: false, moduleGrants: [], moduleRevokes: [] }));

const bar = (role: Role, modules: readonly TenantModule[]) => {
  const visible = visibleConfigTabs(legacyConfigAccess(role), modules);
  return renderToStaticMarkup(
    <ConfigNav groups={CONFIG_TAB_GROUPS} visible={visible} labels={CONFIG_TAB_LABEL} tab={visible[0] ?? "soporte"} onSelect={() => {}} />
  );
};
const tabs = (html: string) =>
  Array.from(html.matchAll(/data-config-tab="[^"]+"[^>]*>(?:<span[^>]*>){2}([^<]+)</g), (m) => m[1]);

describe("[EV0-fix] barra de Configuración por módulo y rol", () => {
  it("con el módulo diagnostico muestra Diagnósticos (Titular, sin los flags del loader)", () => {
    expect(tabs(bar("OWNER", KINE))).toEqual([
      "Datos del consultorio",
      "Sedes y salas",
      "Sitio web", // CF3 (D-CF3-10): `tenant.sensitive`
      "Diagnósticos",
      "Horarios y reglas", // SET-1: lo operativo que era «General»
      "Servicios",
      "Obras sociales",
      "Profesionales",
      "Turnero y portal",
      "Cancelaciones, seña y ausencias",
      "Usuarios y permisos",
      "Acceso a la historia clínica",
      "Plan y uso",
      "Facturación", // PL-3a (PL-D21)
      "Respaldo y exportación",
      "Mensajes con soporte", // PL-2d
    ]);
  });

  it("sin el módulo diagnostico (consultorio General) no hay pestaña Diagnósticos", () => {
    expect(GENERAL).not.toContain("diagnostico");
    expect(tabs(bar("OWNER", GENERAL))).not.toContain("Diagnósticos");
    expect(tabs(bar("OWNER", GENERAL))).toContain("Servicios");
  });

  it("[IAM-D3] Usuarios para OWNER y ADMIN, no para el resto", () => {
    for (const role of ["OWNER", "ADMIN"] as const) expect(tabs(bar(role, KINE))).toContain("Usuarios y permisos");
    for (const role of ["PRACTITIONER", "ASSISTANT", "BILLING"] as const) expect(tabs(bar(role, KINE))).not.toContain("Usuarios y permisos");
  });

  it("[BO5-C] «Respaldo y exportación» solo para el OWNER (ADMIN tampoco: la route también lo rechaza)", () => {
    expect(tabs(bar("OWNER", KINE))).toContain("Respaldo y exportación");
    for (const role of ["ADMIN", "PRACTITIONER", "ASSISTANT", "BILLING"] as const) {
      expect(tabs(bar(role, KINE))).not.toContain("Respaldo y exportación");
    }
  });
});

describe("[EV0-fix] Switch", () => {
  it("lleva nombre accesible cuando se le pasa aria-label", () => {
    const html = renderToStaticMarkup(<Switch on onChange={() => {}} aria-label="Turnos online" />);
    expect(html).toMatch(/role="switch"/);
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain('aria-label="Turnos online"');
  });
});
