import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [PL-F1c] UI sin funcionalidad (regla de Martin del 16-oct: «todo lo que quede sin funcionalidad, se quita»).
 * Barrido: `wip-20/dead-ui.md`. Componentes reales; se mockean el router, la red (server actions) y, para elegir el
 * chrome del AppShell, el hook de Tweaks y los providers pesados que no son lo que se prueba.
 */
const tweaks = vi.hoisted(() => ({ chrome: "sidebar" as "sidebar" | "topbar" }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }),
  redirect: (to: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${to};307;` });
  },
}));
vi.mock("@/lib/notifications", () => ({
  listNotifications: async () => ({ rows: [], unread: 0 }),
  markAllNotificationsRead: async () => ({ ok: true }),
  markNotificationRead: async () => ({ ok: true }),
}));
vi.mock("@/components/layout/tweaks-context", () => ({
  useTweaks: () => ({
    t: { palette: "sky", dashChrome: tweaks.chrome, sidebarCollapsed: true, minimised: true },
    set: () => {},
    agenda: { agendaShowWeekHeader: true, agendaShowSaturday: true, agendaShowSunday: false },
    setAgenda: () => {},
  }),
}));
vi.mock("@/components/providers/arrival-alerts", () => ({ ArrivalAlerts: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock("@/components/providers/realtime-provider", () => ({
  RealtimeProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  // AS-0c: la campana del topbar se suscribe a la agenda en vivo.
  useRealtime: () => ({ subscribe: () => () => {} }),
}));
vi.mock("@/components/global/command-palette", () => ({ CommandPalette: () => null }));
// PL-F (handoff 8): el menú de cuenta del topbar suma «Ayuda y soporte» (de profile-menu) y el switch del turnero
// propio: sus server actions (red) se mockean; sin esto `lib/session` llama a `cache` de React fuera de Next.
vi.mock("@/lib/preferences", () => ({ updateUserPreferences: async () => ({ ok: true, data: undefined }) }));
vi.mock("@/lib/practitioner-public", () => ({ setPractitionerPublicBooking: async () => ({ ok: true, data: undefined }) }));

import { TopBar } from "@/components/layout/topbar";
import { TopbarAccountMenu, loadSwitch } from "@/components/layout/topbar-account-menu";
import { AppShell } from "@/components/layout/app-shell";
import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import { TenantChoiceProvider } from "@/components/layout/tenant-switcher";
import { MODULE_LABEL, visibleModuleChips } from "@/components/plataforma/tenants/labels";
import { capabilitiesFor } from "@/lib/capabilities";
import { modulesFor } from "@/lib/tenant-modules";
import { USER_NO_NAME } from "@/lib/display-name";

const KINE = Array.from(modulesFor({ vertical: "KINESIOLOGY", plan: "CLINICA", publicBookingEnabled: false, moduleGrants: [], moduleRevokes: [] }));
const CAPS = Array.from(capabilitiesFor("OWNER"));
const src = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

describe("[PL-F1c] /reportes", () => {
  // BC1 (REP-U, C-REP6): /reportes volvió a ser una pantalla real. Ya no redirige siempre a /dashboard (solo sin alcance,
  // `reportScopeFor` → `view: "none"`) y tiene esqueleto de carga. La página la prueban `tests/unit/rep-u-page.test.tsx`.
  it("BC1: /reportes es la página real (corta con el muro, arma el alcance) y tiene esqueleto de carga", () => {
    const page = src("app/(app)/reportes/page.tsx");
    expect(page).toContain("export default async function ReportesPage");
    expect(page).toContain('if ((await moduleWall("reportes")) !== "ok") return null;');
    expect(page).toContain("reportScopeFor(");
    expect(src("app/(app)/reportes/loading.tsx")).toContain("Cargando los reportes");
  });

  it("Plataforma no muestra el chip «Evoluciones» (vuelve con EV2)", () => {
    expect(MODULE_LABEL.evoluciones).toBeNull();
    const chips = visibleModuleChips(["agenda", "evoluciones", "planes"]);
    expect(chips.map((c) => c.label)).toEqual(["Agenda", "Planes de tratamiento"]);
  });

  // BC1 C-REP6: Reportes es una pantalla real desde BC1 → Plataforma vuelve a mostrar su chip (`MODULE_LABEL` de
  // `components/plataforma/tenants/labels.ts`; arrancó como `it.fails` y lo dio vuelta el integrador de W1).
  it("[REP-M9] Plataforma muestra el chip «Reportes»", () => {
    expect(MODULE_LABEL.reportes).toBe("Reportes");
    const chips = visibleModuleChips(["agenda", "evoluciones", "reportes", "planes"]);
    expect(chips.map((c) => c.label)).toEqual(["Agenda", "Reportes", "Planes de tratamiento"]);
  });
});

function topbar(opts: { userName?: string; switchable?: boolean } = {}) {
  const options = opts.switchable
    ? [
        { tenantId: "t1", name: "Uno", role: "OWNER", vertical: "KINESIOLOGY" },
        { tenantId: "t2", name: "Dos", role: "PRACTITIONER", vertical: "GENERAL" },
      ]
    : [];
  return renderToStaticMarkup(
    <TenantChoiceProvider
      // El shape exacto de TenantOption no es lo que se prueba acá.
      options={options as never}
      activeTenantId="t1"
      switchTenant={opts.switchable ? async () => ({ ok: true, data: undefined }) : null}
    >
      <TenantModulesProvider modules={KINE}>
        <TopBar caps={CAPS} userName={opts.userName} onOpenAppearance={() => {}} />
      </TenantModulesProvider>
    </TenantChoiceProvider>
  );
}

describe("[PL-F1c] barra superior (chrome «Barra superior»)", () => {
  it("avatar del usuario real (nunca «Lucía Méndez»), búsqueda que abre ⌘K y campana real", () => {
    const html = topbar({ userName: "Ana Pérez" });
    expect(html).not.toContain("Lucía Méndez");
    expect(html).not.toContain(">LM<");
    expect(html).toContain('aria-label="Menú de cuenta de Ana Pérez"');
    expect(html).toContain(">AP<");
    // Buscador: ahora es un botón (antes un <div> sin handler).
    expect(html).toMatch(/<button[^>]*aria-label="Abrir búsqueda rápida"/);
    // Campana: la de NotificationsBell (botón con dropdown), no un <span> inerte.
    expect(html).toMatch(/<button[^>]*aria-label="Notificaciones/);
    // PF1.0-a: el botón llama a `openCommandPalette`, que despacha el mismo ⌘K que escucha el launcher del shell.
    expect(src("components/layout/topbar.tsx")).toContain("onClick={openCommandPalette}");
    expect(src("components/layout/command-palette-launcher.tsx")).toContain(
      'new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true })'
    );
  });

  it("sin nombre cargado dice «Usuario sin nombre» (decisión 19: nunca el email)", () => {
    expect(topbar()).toContain(`Menú de cuenta de ${USER_NO_NAME}`);
  });

  it("menú de cuenta: Apariencia, Seguridad, Cerrar sesión; «Cambiar de consultorio» solo con 2+", async () => {
    // [MB2-ZF1] (ZA-M1) el panel del menú baja aparte (con el switch adentro): sin effects, se espera antes de dibujar.
    await loadSwitch();
    const render = (switchable: boolean) =>
      renderToStaticMarkup(
        <TenantChoiceProvider
          options={(switchable ? [{ tenantId: "a" }, { tenantId: "b" }] : []) as never}
          activeTenantId="a"
          switchTenant={switchable ? async () => ({ ok: true, data: undefined }) : null}
        >
          <TopbarAccountMenu name="Ana Pérez" onOpenAppearance={() => {}} defaultOpen />
        </TenantChoiceProvider>
      );
    const html = render(false);
    expect(html).toContain('role="menu"');
    expect(html).toContain("Apariencia");
    // SET-3U: «Seguridad de la cuenta» lleva a la pestaña de Mi cuenta (`/cuenta/seguridad` queda para soporte, D-SET-27).
    expect(html).toMatch(/<a href="\/configuracion\?tab=seguridad" role="menuitem"[^>]*>.*Seguridad de la cuenta/);
    expect(html).toMatch(/<form action="\/api\/auth\/sign-out" method="post"><button type="submit" role="menuitem"/);
    expect(html).toContain("Cerrar sesión");
    expect(html).not.toContain("Cambiar de consultorio");
    expect(render(true)).toMatch(/<a href="\/elegir-consultorio" role="menuitem"[^>]*>.*Cambiar de consultorio/);
  });

  it("[PL-F] menú de cuenta: «Ayuda y soporte» para todos y el turnero propio solo si atiende", async () => {
    // [CF2-ZF4] el switch baja aparte (idle / hover / al abrir): sin effects, el test lo espera antes de dibujar.
    await loadSwitch();
    const render = (own: { practitionerId: string; enabled: boolean } | null) =>
      renderToStaticMarkup(
        <TenantModulesProvider modules={KINE}>
          <TenantChoiceProvider options={[]} activeTenantId="a" switchTenant={null}>
            <TopbarAccountMenu name="Ana Pérez" defaultOpen ownPublicBooking={own} />
          </TenantChoiceProvider>
        </TenantModulesProvider>
      );
    const none = render(null);
    expect(none).toMatch(/<a href="\/configuracion\?tab=soporte" role="menuitem"[^>]*>.*Ayuda y soporte/);
    expect(none).not.toContain('data-set-link="turnero.propio"');
    const own = render({ practitionerId: "p1", enabled: true });
    // GA SET-2M (D-SET-8): el switch salió del menú; queda «Turnero online» con el estado y el enlace a Mi agenda. Con el
    // turnero del consultorio apagado (KINE) no aparece, aunque lo propio esté prendido (el motivo se ve en Mi agenda).
    expect(own).toContain('data-set-link="turnero.propio"');
    expect(own).toContain('data-own-turnero="off"');
  });
});

describe("[PL-F1c] AppShell: «Barra lateral / Barra superior» de Apariencia aplica", () => {
  const shell = () =>
    renderToStaticMarkup(
      <AppShell
        modules={KINE}
        caps={CAPS}
        realtime={{ driver: "off", tenantId: "t1" }}
        alertViewer={{ practitionerId: null, canOperateAll: true }}
        initialAlertPrefs={{ arrivalAlert: "off", callAlert: "off" } as never}
        userName="Ana Pérez"
      >
        <p>contenido</p>
      </AppShell>
    );

  // MB2-CHROME (C-MB2-T): el AppShell monta los dos chromes y el CSS elige (`html[data-k-chrome]` en escritorio; en
  // tablet, el riel). Lo que se afirma acá es que cada uno trae lo suyo; qué se ve lo prueba `mb2-chrome.test.tsx`.
  it("barra lateral: el Sidebar trae su «Apariencia» y «Cerrar sesión»; el avatar del <aside> es solo del riel", () => {
    tweaks.chrome = "sidebar";
    const html = shell();
    const aside = html.match(/<aside[\s\S]*?<\/aside>/)?.[0] ?? "";
    expect(aside).toContain('aria-label="Apariencia"');
    expect(aside).toContain('aria-label="Cerrar sesión"');
    expect(aside).toMatch(/class="[^"]*railAccount[^"]*"[^>]*>[\s\S]*Menú de cuenta de Ana Pérez/);
  });

  it("barra superior: el TopBar trae el usuario real (en su ranura, que el CSS muestra con data-k-chrome=topbar)", () => {
    tweaks.chrome = "topbar";
    const html = shell();
    const slot = html.match(/<div class="[^"]*topbarSlot[^"]*">[\s\S]*?<\/header>/)?.[0] ?? "";
    expect(slot).toContain('aria-label="Menú de cuenta de Ana Pérez"');
    expect(slot).not.toContain('aria-label="Apariencia"'); // el del sidebar; acá vive en el menú de cuenta
  });

  it("panel minimizado: no queda ningún engranaje flotante", () => {
    tweaks.chrome = "sidebar";
    expect(shell()).not.toContain("Abrir Tweaks");
  });
});
