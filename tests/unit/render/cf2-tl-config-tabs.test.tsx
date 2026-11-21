import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [CF2-TL] Pestaña personal «Mi agenda» (brief CF2 T.C) en la barra de Configuración: el símbolo real
 * (`visibleConfigTabs`, `ConfigNav`), sin mocks. Qué recibe el flag lo decide el loader (lo fija
 * tests/integration/cf2-config-mi-agenda.test.ts); acá, que el flag la muestre en su lugar y que sin él no exista.
 * GA SET-1B: la barra es `ConfigNav` (C-SET5) y «Mi agenda» vive en la sección «Mi cuenta» (§2.2); «Mis fichas» se
 * repartió (D-SET-3) y la inicial sigue D-SET-25.
 */
import {
  CONFIG_TABS,
  initialConfigTab,
  legacyConfigAccess,
  parseConfigTab,
  visibleConfigTabs,
  type ConfigTabAccess,
} from "@/components/configuracion/controls";
import { ConfigNav } from "@/components/configuracion/config-nav";
import { CONFIG_TAB_GROUPS, CONFIG_TAB_LABEL, type ConfigTabKey } from "@/lib/path-hints";
import { modulesFor } from "@/lib/tenant-modules";

const KINE = Array.from(
  modulesFor({ vertical: "KINESIOLOGY", plan: "CLINICA", publicBookingEnabled: false, moduleGrants: [], moduleRevokes: [] })
);
const GENERAL = Array.from(
  modulesFor({ vertical: "GENERAL", plan: "CLINICA", publicBookingEnabled: false, moduleGrants: [], moduleRevokes: [] })
);
const bar = (access: ConfigTabAccess, tab: ConfigTabKey) =>
  renderToStaticMarkup(
    <ConfigNav groups={CONFIG_TAB_GROUPS} visible={visibleConfigTabs(access, KINE)} labels={CONFIG_TAB_LABEL} tab={tab} onSelect={() => {}} />
  );
const tabs = (html: string) =>
  Array.from(html.matchAll(/data-config-tab="[^"]+"[^>]*>(?:<span[^>]*>){2}([^<]+)</g), (m) => m[1]);

const NONE: ConfigTabAccess = { tenantAdmin: false, billing: false, team: false, canExport: false };
const PRO: ConfigTabAccess = { ...NONE, fichas: true, miAgenda: true };

describe("[CF2-TL] pestaña «Mi agenda»", () => {
  it("[CF2-TL5] se abre por URL (`?tab=mi-agenda`) y es una pestaña conocida", () => {
    expect(CONFIG_TABS).toContain("mi-agenda");
    expect(parseConfigTab("mi-agenda")).toBe("mi-agenda");
  });

  it("[CF2-TL6] un Profesional sin delegaciones la ve primera y entra directo ahí", () => {
    expect(visibleConfigTabs(PRO, KINE)).toEqual(["mi-agenda", "diagnosticos", "exportar", "soporte"]);
    expect(tabs(bar(PRO, "mi-agenda"))).toEqual([
      CONFIG_TAB_LABEL["mi-agenda"],
      CONFIG_TAB_LABEL.diagnosticos,
      CONFIG_TAB_LABEL.exportar,
      CONFIG_TAB_LABEL.soporte,
    ]);
    expect(initialConfigTab(undefined, visibleConfigTabs(PRO, KINE))).toBe("mi-agenda");
  });

  it("[CF2-TL7] no depende de un módulo: un consultorio General (sin evoluciones) también la ve", () => {
    expect(visibleConfigTabs(PRO, GENERAL)).toContain("mi-agenda");
  });

  it("[CF2-TL8] sin el flag (Secretaria, Facturación, soporte, tests viejos) no existe, ni por URL", () => {
    expect(visibleConfigTabs({ ...PRO, miAgenda: false }, KINE)).not.toContain("mi-agenda");
    expect(visibleConfigTabs({ ...NONE, tenantAdmin: true, sensitive: true }, KINE)).not.toContain("mi-agenda");
    for (const role of ["OWNER", "ADMIN", "PRACTITIONER", "ASSISTANT", "BILLING"] as const) {
      expect(visibleConfigTabs(legacyConfigAccess(role), KINE)).not.toContain("mi-agenda");
    }
    // SET-1 (D-SET-25, §10 P7): la Secretaria con «Configuración» entra por «Horarios y reglas».
    const secretaria = visibleConfigTabs({ ...NONE, tenantAdmin: true }, KINE);
    expect(initialConfigTab("mi-agenda", secretaria)).toBe("agenda");
  });

  it("[CF2-TL9] Titular con todo: «Mi agenda» en la sección «Mi cuenta», después de «Mi perfil»", () => {
    const owner: ConfigTabAccess = { tenantAdmin: true, billing: true, team: true, canExport: true, sensitive: true, fichas: true, miAgenda: true, miPerfil: true };
    const v = visibleConfigTabs(owner, KINE);
    expect(v.indexOf("mi-agenda")).toBeGreaterThan(v.indexOf("mi-perfil"));
    const html = bar(owner, "general");
    const cuenta = html.slice(html.indexOf('<ul id="cfg-g-cuenta"'), html.indexOf("</ul>", html.indexOf('<ul id="cfg-g-cuenta"')));
    expect(cuenta).toContain('data-config-tab="mi-agenda"');
    expect(initialConfigTab(undefined, v)).toBe("general");
  });
});
