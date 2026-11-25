import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * GA SET-1, sesión 1-C: el cliente de Configuración (`components/configuracion/configuracion-client.tsx`) con la barra
 * nueva (C-SET5) y la tabla de montajes del Anexo D (C-SET10.1).
 *
 * [GA-SET-1C-1] cada clave monta su panel con las props del Anexo D (los paneles son stubs que registran sus props: lo
 *               que se prueba es el cableado del cliente, no los paneles, que tienen sus propios tests en 1-D1/1-D2).
 * [GA-SET-1C-2] el alias por hash se resuelve con la URL de montaje (`mountAliasTarget`, lo que corre el
 *               `useLayoutEffect` antes del primer pintado; sin DOM en vitest, el efecto real lo cubre `[GA-SET-E2E-4]`).
 * [GA-SET-1C-3] el alias no abre lo que el rol no ve.
 * [GA-SET-1C-4] el dirty-guard nombra la pestaña activa con su rótulo nuevo.
 * Más: `data-view` inicial, encabezado de la pestaña y la barra montada.
 */
const { dynamicLoads, CALLS } = vi.hoisted(() => ({
  dynamicLoads: [] as Promise<unknown>[],
  CALLS: [] as { name: string; props: Record<string, unknown> }[],
}));
vi.mock("next/dynamic", () => ({
  default: (loader: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
    let Loaded: React.ComponentType<Record<string, unknown>> | null = null;
    dynamicLoads.push(loader().then((C) => (Loaded = C)));
    return function DynamicMock(props: Record<string, unknown>) {
      return Loaded ? <Loaded {...props} /> : null;
    };
  },
}));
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

/** Un stub por export: registra las props y deja una marca en el HTML. */
function stub(name: string) {
  return function Stub(props: Record<string, unknown>) {
    CALLS.push({ name, props });
    const which = (props.view ?? props.tab ?? "") as string;
    return <div data-stub={name} data-stub-which={which} />;
  };
}
vi.mock(`@/components/configuracion/panels/general-panel`, () => ({ GeneralPanel: stub("GeneralPanel") }));
vi.mock(`@/components/configuracion/panels/online-payments-panel`, () => ({ MercadoPagoTab: stub("MercadoPagoTab") }));
vi.mock(`@/components/configuracion/panels/fichas-panel`, () => ({ FichasPanel: stub("FichasPanel") }));
vi.mock(`@/components/configuracion/panels/mi-perfil-panel`, () => ({ MiPerfilPanel: stub("MiPerfilPanel") }));
vi.mock(`@/components/configuracion/panels/mi-agenda-panel`, () => ({ MiAgendaPanel: stub("MiAgendaPanel") }));
vi.mock(`@/components/configuracion/panels/avisos-panel`, () => ({ AvisosPanel: stub("AvisosPanel") }));
vi.mock(`@/components/configuracion/panels/users-panel`, () => ({ UsersPanel: stub("UsersPanel") }));
vi.mock(`@/components/configuracion/panels/export-panel`, () => ({ ExportPanel: stub("ExportPanel") }));
vi.mock(`@/components/configuracion/panels/practitioners/practitioner-panel`, () => ({ PractitionerPanel: stub("PractitionerPanel") }));
vi.mock(`@/components/configuracion/panels/support-access-panel`, () => ({ SupportAccessPanel: stub("SupportAccessPanel") }));
vi.mock(`@/components/configuracion/panels/support-messages-panel`, () => ({ SupportMessagesPanel: stub("SupportMessagesPanel") }));
vi.mock(`@/components/configuracion/panels/diagnosticos-panel`, () => ({ DiagnosticosPanel: stub("DiagnosticosPanel") }));
vi.mock(`@/components/configuracion/panels/locations-panel`, () => ({ LocationsPanel: stub("LocationsPanel") }));
vi.mock(`@/components/configuracion/panels/services-panel`, () => ({ ServicesPanel: stub("ServicesPanel") }));
vi.mock(`@/components/configuracion/panels/insurers-panel`, () => ({ InsurersPanel: stub("InsurersPanel") }));
vi.mock(`@/components/configuracion/panels/directory-panel`, () => ({ DirectoryPanel: stub("DirectoryPanel") }));
vi.mock(`@/components/configuracion/panels/site-panel`, () => ({ SitePanel: stub("SitePanel") }));
vi.mock(`@/components/configuracion/panels/plan-tab`, () => ({ PlanTab: stub("PlanTab") }));
vi.mock(`@/components/configuracion/panels/billing-panel`, () => ({ BillingPanel: stub("BillingPanel") }));
vi.mock(`@/components/configuracion/panels/whatsapp-panel`, () => ({ WhatsAppPanel: stub("WhatsAppPanel") }));
// GA WA2 (WA2-U-MINE): «Mi WhatsApp».
vi.mock(`@/components/configuracion/panels/my-whatsapp-panel`, () => ({ MyWhatsAppPanel: stub("MyWhatsAppPanel") }));
vi.mock(`@/components/configuracion/panels/archivados-panel`, () => ({ ArchivadosPanel: stub("ArchivadosPanel") }));
vi.mock("@/components/configuracion/panels/security-panel", () => ({ SecurityPanel: stub("SecurityPanel") }));

beforeAll(async () => {
  await Promise.all(dynamicLoads);
});
beforeEach(() => {
  CALLS.length = 0;
});

import { ConfiguracionClient, discardChangesMessage, mountAliasTarget } from "@/components/configuracion/configuracion-client";
import { visibleConfigTabs, type Tab } from "@/components/configuracion/controls";
import { CONFIG_TAB_KEYS, CONFIG_TAB_LABEL } from "@/lib/path-hints";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import type { TenantSettings } from "@/lib/tenant-settings";
import type { TenantModule } from "@/lib/tenant-modules";

const KINE: TenantModule[] = ["diagnostico", "evoluciones", "turneroPublico"] as TenantModule[];
const TENANT = { id: "t1", name: "Centro Movare", slug: "movare", updatedAt: "2026-11-20T12:00:00.000Z" } as unknown as TenantSettings;
const FICHAS = { me: { practitionerId: "p1" }, backupScope: { tenantId: "t1", userId: "u1" } } as unknown as { me: never; backupScope: never };
const PORTAL = { cancelWindowHours: 24 } as never;
const POLICY = { clinic: {} } as never;
const SETTINGS = { policy: {} } as never;
const SUMMARY = [{ practitionerId: "p1", name: "Ana" }] as never;
const TEAM = [{ isYou: true, practitionerId: "p_me" }] as never;

type Extra = Partial<Parameters<typeof ConfiguracionClient>[0]>;
function page(initialTab: string | undefined, extra: Extra = {}) {
  return renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>
        <ConfiguracionClient
          role="OWNER"
          access={{ tenantAdmin: true, billing: true, team: true, sensitive: true, archives: true }}
          modules={KINE}
          tenant={TENANT}
          insurers={[]}
          services={[]}
          team={TEAM}
          pending={[]}
          practitioners={[]}
          customConditions={[]}
          locations={[]}
          rooms={[]}
          scheduleSummary={SUMMARY}
          planUsage={null}
          billingOverview={{} as never}
          supportSessions={[]}
          exportActive
          fichas={FICHAS}
          logo={null}
          portal={PORTAL}
          bookingPolicy={POLICY}
          onlinePayments={SETTINGS}
          previewServicePriceCents={1000}
          myMp={{} as never}
          whatsapp={{} as never}
          myWhatsApp={{} as never}
          miAgenda={{ practitionerId: "p_me" } as never}
          miPerfil={{} as never}
          avisos={{ events: [] } as never}
          directory={{ specialtyCatalog: [], specialtiesByPractitioner: {} } as never}
          custodyManager
          initialTab={initialTab}
          {...extra}
        />
      </ConfirmProvider>
    </ToastProvider>
  );
}
const calls = (name: string) => CALLS.filter((c) => c.name === name).map((c) => c.props);

describe("[GA-SET-1C-1] cada clave monta su panel (Anexo D)", () => {
  it("con todo visible, las 27 claves pintan algo y ninguna queda sin panel", () => {
    for (const t of CONFIG_TAB_KEYS) {
      CALLS.length = 0;
      const html = page(t);
      expect(html, t).toContain(`data-config-panel="${t}"`);
      expect(CALLS.length, t).toBeGreaterThan(0);
    }
  });

  it.each([
    // GA SET-2GE: sin la fila «Plan», `seesPlan` ya no llega a General (se borró la prop).
    ["general", "GeneralPanel", { view: "datos" }],
    ["agenda", "GeneralPanel", { view: "agenda" }],
    ["turnero", "GeneralPanel", { view: "turnero", portal: PORTAL, practitioners: SUMMARY }],
    ["acceso-hc", "GeneralPanel", { view: "acceso-hc", selfPractitionerId: "p_me", canTransferCustody: true }],
    ["politica", "MercadoPagoTab", { tab: "politica", portal: PORTAL, bookingPolicy: POLICY, settings: SETTINGS, previewServicePriceCents: 1000 }],
    ["cobros-online", "MercadoPagoTab", { tab: "cobros-online", settings: SETTINGS }],
    ["mercado-pago", "MercadoPagoTab", { tab: "mercado-pago" }],
    // GA WA2 (WA2-U-MINE): sin datos del loader (pide `getMyWhatsAppPanel()` al montar).
    ["mi-whatsapp", "MyWhatsAppPanel", { readOnly: false }],
    // GA SET-2E: la prop `showCustody` se borró (Usuarios nunca monta la custodia); se afirma solo el montaje.
    ["usuarios", "UsersPanel", {}],
    ["profesionales", "PractitionerPanel", { bookingPolicy: POLICY }],
    ["mi-perfil", "MiPerfilPanel", { fichas: FICHAS.me }],
    ["exportar", "ExportPanel", { canImport: true, showActive: true, showExport: true }],
    ["accesos-soporte", "SupportAccessPanel", { sessions: [], canEnd: true }],
  ] as const)("%s → %s con %j", (t, name, props) => {
    page(t);
    const c = calls(name);
    expect(c.length, `${t}: ${name}`).toBe(1);
    expect(c[0]).toEqual(expect.objectContaining(props));
  });

  it("las tres vistas de lo que era «Mis fichas»: firma en Mi perfil, diagnósticos propios y respaldo", () => {
    for (const [t, view] of [["mi-perfil", "firma"], ["diagnosticos", "diagnosticos"], ["exportar", "respaldo"]] as const) {
      CALLS.length = 0;
      page(t);
      expect(calls("FichasPanel").map((p) => p.view), t).toEqual([view]);
    }
    // Sin el módulo Evoluciones, ninguna.
    CALLS.length = 0;
    page("mi-perfil", { modules: ["diagnostico"] as TenantModule[] });
    expect(calls("FichasPanel")).toEqual([]);
  });

  it("«Avisos» monta solo su panel (SET-2A: la sala es su sección `#sala`) y le pasa `support`", () => {
    page("avisos");
    expect(calls("AvisosPanel")).toEqual([expect.objectContaining({ support: false })]);
    expect(calls("GeneralPanel")).toEqual([]);
  });

  it("«Diagnósticos»: el catálogo del consultorio con «Configuración» y el módulo; los propios si atiende", () => {
    page("diagnosticos");
    expect(calls("DiagnosticosPanel")).toHaveLength(1);
    expect(calls("FichasPanel")).toHaveLength(1);
    CALLS.length = 0;
    // Profesional sin «Configuración»: solo sus diagnósticos propios.
    page("diagnosticos", { access: { tenantAdmin: false, billing: false, team: false } });
    expect(calls("DiagnosticosPanel")).toEqual([]);
    expect(calls("FichasPanel")).toHaveLength(1);
  });

  it("«Mensajes con soporte» ya no monta los accesos (son su propia pestaña)", () => {
    page("soporte");
    expect(calls("SupportMessagesPanel")).toHaveLength(1);
    expect(calls("SupportAccessPanel")).toEqual([]);
  });

  it("sin lo delicado, la ficha del profesional no recibe la política (precableado de 2-F)", () => {
    page("profesionales", { access: { tenantAdmin: true, billing: false, team: true, sensitive: false } });
    expect(calls("PractitionerPanel")[0]).toEqual(expect.objectContaining({ bookingPolicy: null }));
  });

  it("el soporte no ve la tarjeta de custodia aunque llegue `custodyManager`", () => {
    page("acceso-hc", { support: true });
    expect(calls("GeneralPanel")[0]).toEqual(expect.objectContaining({ canTransferCustody: false }));
  });
});

describe("[GA-SET-1C-2/3] alias por hash con la URL de montaje", () => {
  const ALL = [...CONFIG_TAB_KEYS] as Tab[];
  it("los tres alias que dependen del `#`", () => {
    expect(mountAliasTarget("https://x.test/configuracion?tab=soporte#accesos", ALL)).toEqual({ tab: "accesos-soporte", hash: null });
    expect(mountAliasTarget("https://x.test/configuracion?tab=general#funciones", ALL)).toEqual({ tab: "turnero", hash: "funciones" });
    expect(mountAliasTarget("https://x.test/configuracion?tab=general#portal-paciente", ALL)).toEqual({ tab: "politica", hash: "plazos" });
    expect(mountAliasTarget("https://x.test/configuracion?tab=general#contacto", ALL)).toBeNull();
    expect(mountAliasTarget("https://x.test/configuracion?tab=soporte", ALL)).toBeNull();
    expect(mountAliasTarget("no es una url", ALL)).toBeNull();
  });

  it("[GA-SET-1C-3] no abre lo que el rol no ve: se queda en su inicial", () => {
    const sec = visibleConfigTabs({ tenantAdmin: true, billing: false, team: false, canExport: false, supportAccess: true }, KINE);
    expect(sec).not.toContain("turnero");
    expect(mountAliasTarget("https://x.test/configuracion?tab=general#funciones", sec)).toBeNull();
    expect(mountAliasTarget("https://x.test/configuracion?tab=soporte#accesos", sec)).toEqual({ tab: "accesos-soporte", hash: null });
  });

  it("el `useLayoutEffect` de montaje usa `mountAliasTarget` y `setTab` (antes del primer pintado)", () => {
    const src = readFileSync("components/configuracion/configuracion-client.tsx", "utf8");
    expect(src).toMatch(/useLayoutEffect\(\(\) => \{\s*const alias = mountAliasTarget\(window\.location\.href/);
  });
});

describe("[GA-SET-1C-4] dirty-guard", () => {
  it("nombra la pestaña activa con su rótulo de la barra", () => {
    expect(discardChangesMessage("general")).toBe("Tenés cambios sin guardar en Datos del consultorio. Si cambiás de pestaña, se pierden.");
    expect(discardChangesMessage("politica")).toContain("Cancelaciones, seña y ausencias");
    const src = readFileSync("components/configuracion/configuracion-client.tsx", "utf8");
    // Se fueron los literales viejos (`configuracion-client.tsx:335-349` de antes de SET-1).
    expect(src).not.toMatch(/\? "General"|"Mis fichas"|: "Cobros online"/);
    for (const t of CONFIG_TAB_KEYS) expect(discardChangesMessage(t)).toContain(CONFIG_TAB_LABEL[t]);
  });
});

describe("[GA-SET-1C] barra, `data-view` y encabezado (C-SET5)", () => {
  it("con `?tab=` entra a la pestaña (`data-view=\"tab\"`); sin, la lista del celular (`home`)", () => {
    expect(page("plan")).toMatch(/data-config-layout=""[^>]*data-view="tab"|data-view="tab"[^>]*data-config-layout=""/);
    expect(page(undefined)).toMatch(/data-config-layout=""[^>]*data-view="home"|data-view="home"[^>]*data-config-layout=""/);
  });

  it("monta `ConfigNav` (no el `tablist` viejo) y el encabezado con la sección, el rótulo y la descripción", () => {
    const html = page("politica");
    expect(html).toContain('aria-label="Secciones de Configuración"');
    expect(html).toMatch(/data-config-tab="politica"[^>]*aria-current="page"|aria-current="page"[^>]*data-config-tab="politica"/);
    expect(html).not.toContain('role="tablist"');
    expect(html).toMatch(/<h2[^>]*>Cancelaciones, seña y ausencias<\/h2>/);
    expect(html).toContain("Cobros");
    expect(html).toContain("data-config-back");
  });

  it("sin `?tab=`, la inicial del rol (Titular: Datos del consultorio)", () => {
    page(undefined);
    expect(calls("GeneralPanel")[0]).toEqual(expect.objectContaining({ view: "datos" }));
  });
});
