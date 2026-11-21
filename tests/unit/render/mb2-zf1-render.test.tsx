/**
 * [MB2-ZF1] Fixer del cierre de MB2 (wip-20/mb2-z-findings.md): render estático (sin jsdom) de los componentes REALES.
 *
 * - ZB-A1: el riel no trae «Más» en el HTML del server (lo agrega la medición en el cliente) y cada sección es medible;
 *   la hoja «Más» acepta las secciones que no entraron.
 * - ZA-M3: en el `<aside>`, las secciones van antes que la campana del pie.
 * - ZA-M1: el menú de cuenta cerrado no trae el panel; abierto lo dibuja recién con su chunk.
 * - ZA-M2: el calendario del selector de día marca los días bloqueados.
 * - ZA-B2 + ZB-M2: hoja «⋯» con `group` + `aria-pressed`, «Fondo = estado» y las opciones con el estilo de la hoja.
 * - ZB-M5: «Abrir escritorio de Recepción» en la barra de la agenda.
 * - ZB-M6: Apariencia en tablet sin Navegación, barra contraída ni tira de días.
 * - Filas 10/48: la línea de la Semana con el nombre corto.
 * Las medidas en vivo (riel a 1024×625/695, Semana y Lista a 390, Recepción a 1024) las toma la sesión con Playwright.
 */
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

const tierMock = vi.hoisted(() => ({ value: "desktop" as "phone" | "tablet" | "desktop" }));
vi.mock("@/components/layout/ui-prefs-context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/layout/ui-prefs-context")>();
  return { ...actual, useUiTier: () => tierMock.value };
});
vi.mock("next/navigation", () => ({
  usePathname: () => "/caja",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }),
}));
vi.mock("@/lib/notifications", () => ({
  listNotifications: async () => ({ rows: [], unread: 0 }),
  countUnreadNotifications: async () => 0,
  markAllNotificationsRead: async () => ({ ok: true }),
  markNotificationRead: async () => ({ ok: true }),
}));
vi.mock("@/lib/preferences", () => ({
  updateUserPreferences: async (patch: unknown) => ({ ok: true, data: patch }),
  updateAgendaViewPrefs: async (patch: unknown) => ({ ok: true, data: patch }),
}));
vi.mock("@/lib/practitioner-public", () => ({ setPractitionerPublicBooking: async () => ({ ok: true, data: undefined }) }));

import { renderToStaticMarkup } from "react-dom/server";
import { OnlinePaymentsProvider, Sidebar } from "@/components/layout/sidebar";
import { MobileNavDrawer } from "@/components/layout/mobile-nav-drawer";
import { TopbarAccountMenu, loadAccountPanel } from "@/components/layout/topbar-account-menu";
import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import { TenantChoiceProvider } from "@/components/layout/tenant-switcher";
import { TweaksProvider, useTweaks } from "@/components/layout/tweaks-context";
import { TweaksPanel, TABLET_NAV_TEXT } from "@/components/layout/tweaks-panel";
import { UiPrefsProvider } from "@/components/layout/ui-prefs-context";
import { ToastProvider } from "@/components/ui/toast";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { AgendaToolbar } from "@/components/agenda/agenda-toolbar";
import { AgendaDaySheetBody, AgendaMoreSheetBody } from "@/components/agenda/agenda-toolbar-sheets";
import { WeekGridView } from "@/components/agenda/views/week-grid-view";
import { bookingStatusTone } from "@/components/agenda/grid/booking-card";
import type { BookingDTO } from "@/components/agenda/agenda-utils";
import { DEFAULT_AGENDA_VISIBILITY } from "@/lib/agenda-filters";
import { capabilitiesFor } from "@/lib/capabilities";
import { modulesFor } from "@/lib/tenant-modules";
import { navFor } from "@/lib/nav";
import { UI_DEFAULTS } from "@/lib/ui-tier";

const KINE = Array.from(modulesFor({ vertical: "KINESIOLOGY", plan: "CLINICA", publicBookingEnabled: false, moduleGrants: [], moduleRevokes: [] }));
const KINE_SET = new Set(KINE);
const OWNER = Array.from(capabilitiesFor("OWNER"));
const noop = () => {};

const inTenant = (ui: ReactNode) =>
  renderToStaticMarkup(
    <TenantModulesProvider modules={KINE_SET}>
      <OnlinePaymentsProvider value>
        <TenantChoiceProvider options={[]} activeTenantId="t1" switchTenant={null}>
          {ui}
        </TenantChoiceProvider>
      </OnlinePaymentsProvider>
    </TenantModulesProvider>
  );

describe("[MB2-ZF1] ZB-A1 + ZA-M3 · riel de tablet", () => {
  it("[MB2-ZF1-R1] el HTML del server trae todas las secciones (medibles) y NO trae «Más»; la campana del pie va después", () => {
    const html = inTenant(
      <Sidebar
        collapsed
        caps={OWNER}
        onOpenAppearance={noop}
        bell={<button type="button" data-probe-bell />}
        search={<button type="button" data-probe-search />}
        account={<span data-probe-account />}
      />
    );
    // Las 11 secciones de la Titular de Kinesiología (Configuración va al pie), todas con `data-rail-item`. BC1 C-REP6:
    // +1 por «Reportes» (antes 10).
    const main = navFor(KINE_SET, new Set(OWNER), { onlinePayments: true }).filter((it) => it.href !== "/configuracion");
    expect(main.length).toBe(11);
    const tags = Array.from(html.matchAll(/<a [^>]*>/g), (m) => m[0]);
    for (const it of main) expect(tags.find((t) => t.includes(`href="${it.href}"`)), it.href).toContain('data-rail-item="true"');
    expect(html).not.toContain("data-rail-more");
    expect(html).not.toMatch(/railCut/);
    // ZA-M3: dos campanas (escritorio arriba con `railHide`, riel abajo) y en el DOM: secciones → ⌘K → campana → cuenta.
    expect(html.match(/data-probe-bell/g)).toHaveLength(2);
    const nav = html.indexOf('aria-label="Secciones"');
    const search = html.indexOf("data-probe-search");
    const lastBell = html.lastIndexOf("data-probe-bell");
    const account = html.indexOf("data-probe-account");
    expect(nav).toBeGreaterThan(-1);
    expect(nav < search && search < lastBell && lastBell < account).toBe(true);
    expect(html).toMatch(/<div class="[^"]*bellSlot[^"]*railHide[^"]*"><button type="button" data-probe-bell/);
    expect(html).toMatch(/<div class="[^"]*railOnly[^"]*railBell[^"]*"><button type="button" data-probe-bell/);
  });

  it("[MB2-ZF1-R2] la hoja «Más» con las secciones que no entraron en el riel (y sin las que sí)", () => {
    const all = navFor(KINE_SET, new Set(OWNER), { onlinePayments: true });
    const cut = all.filter((it) => it.href === "/caja" || it.href === "/cobros");
    const html = inTenant(
      <ConfirmProvider>
        <MobileNavDrawer open onClose={noop} isPlatformAdmin={false} caps={OWNER} onOpenAppearance={noop} userName="Ana Pérez" sections={cut} />
      </ConfirmProvider>
    );
    const secciones = html.match(/<nav aria-label="Secciones"[\s\S]*?<\/nav>/)?.[0] ?? "";
    expect(secciones).toMatch(/href="\/caja"/);
    expect(secciones).toMatch(/href="\/cobros"/);
    expect(secciones).not.toMatch(/href="\/planes"/);
    // Es la misma hoja: encabezado, ajustes y cuenta.
    expect(html).toMatch(/aria-label="Más"[^>]*class="[^"]*k-sheet-panel/);
    expect(html).toContain("Ana Pérez");
    expect(html).toContain("Cerrar sesión");
    // La pantalla actual (/caja) es una de las mudadas: queda marcada en la hoja.
    expect(secciones).toMatch(/<a [^>]*href="\/caja"[^>]*aria-current="page"|<a [^>]*aria-current="page"[^>]*href="\/caja"/);
  });
});

describe("[MB2-ZF1] ZA-M1 · el panel del menú de cuenta baja aparte", () => {
  it("[MB2-ZF1-R3] cerrado: solo el avatar; abierto sin el chunk: nada; con el chunk: el panel de siempre", async () => {
    const closed = inTenant(<TopbarAccountMenu name="Ana Pérez" onOpenAppearance={noop} />);
    expect(closed).toContain('aria-label="Menú de cuenta de Ana Pérez"');
    expect(closed).not.toContain('role="menu"');
    // Abierto antes de que llegue el chunk (red lenta): ni esqueleto falso ni ítems a medias.
    expect(inTenant(<TopbarAccountMenu name="Ana Pérez" onOpenAppearance={noop} defaultOpen />)).not.toContain('role="menu"');
    await loadAccountPanel();
    const open = inTenant(<TopbarAccountMenu name="Ana Pérez" onOpenAppearance={noop} defaultOpen ownPublicBooking={{ practitionerId: "p1", enabled: true }} />);
    expect(open).toContain('role="menu"');
    for (const t of ["Apariencia", "Mi agenda", "Ayuda y soporte", "Seguridad de la cuenta", "Cerrar sesión"]) expect(open, t).toContain(t);
    // GA SET-2M (D-SET-8): «Turnero online» con el estado y el enlace a Mi agenda, en vez del switch.
    expect(open).toContain('data-set-link="turnero.propio"');
    expect(open).not.toMatch(/role="switch"/);
  });
});

describe("[MB2-ZF1] agenda", () => {
  const DAY = "2026-11-10";
  it("[MB2-ZF1-R4] ZA-M2: el calendario marca los días bloqueados de la semana (rayado + candado + «, bloqueado»)", () => {
    const html = renderToStaticMarkup(
      <AgendaDaySheetBody
        dayKey={DAY}
        todayKey="2026-11-09"
        counts={{ [DAY]: 3, "2026-11-11": 0, "2026-11-12": 2 }}
        dayLocks={{ "2026-11-11": { status: "locked" }, "2026-11-12": { status: "partial" }, [DAY]: { status: "open" } }}
        onPick={noop}
      />
    );
    expect(html).toMatch(/data-lock="locked"[^>]*>[\s\S]*?<svg/);
    expect(html).toContain('aria-label="miércoles 11 de noviembre, bloqueado, sin turnos"');
    expect(html).toContain('aria-label="jueves 12 de noviembre, bloqueado en parte, 2 turnos"');
    // Abierto: sin marca.
    expect(html).toContain('aria-label="martes 10 de noviembre, 3 turnos"');
    expect(html.match(/data-lock=/g)).toHaveLength(2);
  });

  it("[MB2-ZF1-R5] ZA-B2 + ZB-M2: hoja «⋯» con group/aria-pressed, «Fondo = estado» y opciones con el estilo de la hoja", () => {
    const html = renderToStaticMarkup(
      <AgendaMoreSheetBody
        segments={["day", "week", "list"]}
        segment="week"
        onSegmentChange={noop}
        modeState={null}
        viewOptions={{
          density: "comfortable",
          setDensity: noop,
          visibility: DEFAULT_AGENDA_VISIBILITY,
          setVisibility: noop,
          zoom: 30,
          setZoom: noop,
          planScope: "all",
          setPlanScope: noop,
        }}
        exportFromKey={DAY}
        legend={<span data-test-legend />}
        onDone={noop}
      />
    );
    expect(html).not.toMatch(/role="radiogroup"|role="radio"/);
    expect(html).toMatch(/<div role="group" aria-labelledby="ag-more-vista"/);
    expect(html).toMatch(/aria-pressed="true"[^>]*>(<[^>]+>)*Semana/);
    // Fondo = estado: los fondos son los de la card (`bookingStatusTone`), en filas de 44.
    expect(html).toContain("Fondo = estado");
    for (const [label, status] of [
      ["Confirmado o por confirmar", "CONFIRMED"],
      ["Atendido", "COMPLETED"],
      ["Ausente", "NO_SHOW"],
      ["Cancelado", "CANCELLED"],
    ] as const) {
      const bg = bookingStatusTone(status, false).background;
      expect(html, label).toMatch(new RegExp(`background:${bg.replace(/[()]/g, "\\$&")}[^>]*></span>${label}`));
    }
    for (const t of ["En sala", "Llamado", "En atención"]) expect(html, t).toMatch(new RegExp(`data-tone="[a-z]+">${t}</span>`));
    // Opciones de vista: grupos de la hoja, switches de la primitiva y sin checkboxes nativos.
    expect(html).toMatch(/class="k-sheet-group/);
    expect(html).toMatch(/role="switch" aria-checked="(true|false)" aria-label="Mostrar cancelados"/);
    expect(html).not.toMatch(/type="checkbox"/);
    expect(html).toMatch(/class="[^"]*tiraNote[^"]*">El encabezado de días/);
  });

  it("[MB2-ZF1-R6] ZB-M5: «Abrir escritorio de Recepción» en la 2.ª fila de la barra (solo con `deskLink`)", () => {
    const base = {
      anchor: new Date(`${DAY}T12:00:00-03:00`),
      segment: "reception" as const,
      segments: ["day", "reception"] as const,
      onSegmentChange: noop,
      hiddenLabel: null,
      onShowAll: noop,
      onNavigateWeeks: noop,
      onToday: noop,
      practitioners: [],
      practitionerFilterId: null,
      onPractitionerFilterChange: noop,
      density: "comfortable" as const,
      onDensityChange: noop,
      visibility: DEFAULT_AGENDA_VISIBILITY,
      onVisibilityChange: noop,
      exportFromKey: DAY,
      onCreate: noop,
    };
    const on = renderToStaticMarkup(<AgendaToolbar {...base} deskLink />);
    expect(on).toMatch(/class="[^"]*deskSlot[^"]*"><a [^>]*href="\/sala"/);
    expect(on).toMatch(/aria-label="Abrir escritorio de Recepción"/);
    // Después del corte de fila (2.ª fila) y del «⋯» oculto en tablet: al final.
    expect(on.indexOf("deskSlot")).toBeGreaterThan(on.indexOf("rowBreak"));
    expect(renderToStaticMarkup(<AgendaToolbar {...base} />)).not.toContain('href="/sala"');
  });

  it("[MB2-ZF1-R7] filas 10/48: la línea de la Semana dice el nombre corto; el completo queda en el title", () => {
    const iso = new Date(`${DAY}T09:00:00-03:00`).toISOString();
    const b = {
      id: "b1",
      scheduledFor: iso,
      durationMin: 45,
      status: "CONFIRMED",
      serviceId: "s",
      serviceName: "Kinesiología",
      serviceColor: "#3d74b5",
      practitionerId: "p1",
      patientId: "pat",
      patientName: "María José González Etcheverry",
      patientGivenWords: 2,
      patientCondition: null,
      obraSocial: "Particular",
      copagoCents: 0,
      updatedAt: iso,
      notes: null,
      title: null,
      description: null,
      patientAccess: "full",
      arrivedAt: null,
      attendingAt: null,
      isOverbooked: false,
      programId: null,
      sessionId: null,
      pricedByPlan: false,
      plan: null,
      serviceDiscipline: "KINESIOLOGY",
      patientActiveLinkedPlanDisciplines: [],
    } as unknown as BookingDTO;
    const html = renderToStaticMarkup(
      <WeekGridView
        weekDays={["2026-11-09", DAY, "2026-11-11", "2026-11-12", "2026-11-13", "2026-11-14", "2026-11-15"]}
        bookings={[b]}
        onEdit={noop}
        businessHours={{ start: 8, end: 12, slotMinutes: 60 }}
        showHeader
        showSaturday={false}
        showSunday={false}
        highlight={null}
        now={new Date(`${DAY}T15:00:00Z`)}
        onPickDay={noop}
      />
    );
    const line = html.match(/<button[^>]*data-week-line[^>]*>[\s\S]*?<\/button>/)?.[0] ?? "";
    expect(line).toMatch(/title="[^"]*María José González Etcheverry/);
    expect(line).toMatch(/wkName[^>]*>María José G\.<\/span>/);
  });
});

describe("[MB2-ZF1] ZB-M6 · Apariencia en tablet", () => {
  function ForceOpen({ children }: { children: ReactNode }) {
    const { t } = useTweaks();
    (t as { minimised: boolean }).minimised = false;
    return <>{children}</>;
  }
  const panel = (tier: "tablet" | "desktop") => {
    tierMock.value = tier;
    const html = renderToStaticMarkup(
      <ToastProvider>
        <TenantModulesProvider modules={KINE}>
          <UiPrefsProvider initial={UI_DEFAULTS} hasCookie>
            <TweaksProvider>
              <ForceOpen>
                <TweaksPanel />
              </ForceOpen>
            </TweaksProvider>
          </UiPrefsProvider>
        </TenantModulesProvider>
      </ToastProvider>
    );
    tierMock.value = "desktop";
    return html;
  };

  it("[MB2-ZF1-R8] tablet: sin «Barra lateral / superior», «Barra lateral contraída» ni «Tira de días», con la línea", () => {
    const tab = panel("tablet");
    expect(tab).toContain(TABLET_NAV_TEXT);
    for (const t of ["Barra lateral", "Barra superior", "Barra lateral contraída", "Tira de días"]) expect(tab, t).not.toContain(t);
    // Lo demás de la vista semanal sigue.
    expect(tab).toContain("Mostrar sábado");
    const desk = panel("desktop");
    expect(desk).not.toContain(TABLET_NAV_TEXT);
    for (const t of ["Barra lateral", "Barra superior", "Tira de días"]) expect(desk, t).toContain(t);
  });
});
