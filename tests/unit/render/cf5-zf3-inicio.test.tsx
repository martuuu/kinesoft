/**
 * [CF5-ZF3] Inicio después del revisor ZB (wip-20/cf5-zb.md): título según de quién son los números (ZB-8), «Próximos
 * turnos» con el texto decidido (ZB-7), `seesPlans` hasta «Ajustes» (ZB-11 + handoff CF5-D 4), el recordatorio que
 * avisa si falla (ZB-10) y el ítem del menú rápido sin `disabled` nativo (ZB-5).
 *
 * `DashboardScreen` REAL con `renderToStaticMarkup` (sin jsdom en el repo, no hay clicks): se mockean solo las server
 * actions (red), el router, Tweaks y el menú de perfil (guarda sus props). Lo que pasa al tocar (toast de error, foco)
 * se fija en el código que lo hace; lo puro va en `cf5-d-dashboard-logic.test.ts`.
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@/lib/dashboard", () => ({ getSessionsChart: vi.fn(), getMonthBookingDays: vi.fn(), getRevenue: vi.fn() }));
vi.mock("@/lib/preferences", () => ({ updateUserPreferences: vi.fn(), updateDashboardPrefs: vi.fn() }));
vi.mock("@/lib/notifications", () => ({
  dismissReminder: vi.fn(),
  restoreReminder: vi.fn(),
  listNotifications: vi.fn(),
  markAllNotificationsRead: vi.fn(),
  markNotificationRead: vi.fn(),
}));
vi.mock("@/lib/bookings", () => ({ setBookingStatus: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  usePathname: () => "/dashboard",
  useSearchParams: () => new URLSearchParams(),
}));
const tweaks = vi.hoisted(() => ({ chrome: "sidebar" as "sidebar" | "topbar" }));
vi.mock("@/components/layout/tweaks-context", () => ({
  useTweaks: () => ({ t: { dashChrome: tweaks.chrome, palette: "sky" }, set: () => {} }),
}));
const { profileMenuProps } = vi.hoisted(() => ({ profileMenuProps: [] as Record<string, unknown>[] }));
const { settingsProps } = vi.hoisted(() => ({ settingsProps: [] as Record<string, unknown>[] }));
vi.mock("@/components/global/profile-menu", () => ({
  ProfileMenu: (p: Record<string, unknown>) => {
    profileMenuProps.push(p);
    return null;
  },
  SettingsModalLazy: (p: Record<string, unknown>) => {
    settingsProps.push(p);
    return null;
  },
  preloadSettingsModal: () => {},
}));

import { DashboardScreen } from "@/components/screens/dashboard-screen";
import { QuickMenu } from "@/components/dashboard/recent-patient-menu";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { DEFAULT_PREFERENCES } from "@/lib/preferences-constants";
import type { DashboardData } from "@/lib/dashboard";

const base: DashboardData = {
  greetingName: "María",
  todayCount: 23,
  weeklyBars: ["L", "M", "M", "J", "V", "S", "D"].map((d) => ({ d, c: 0, a: 0 })),
  pinned: { activePatients: 0, weekSessions: 0, activePrograms: 0, adherencePct: null, newPatientsMonth: 0, nearingDischarge: 0 },
  pinnedKpis: DEFAULT_PREFERENCES.pinnedKpis,
  recent: [],
  next: [
    { id: "b1", time: "18:30", name: "Ana Pérez", tag: "Consulta" },
    { id: "b2", time: "Mañana 09:00", name: "Beto Díaz", tag: "Consulta" },
    { id: "b3", time: "jue 12/11 10:15", name: "Carla Ruiz", tag: "Consulta" },
  ],
  monthRevenue: null,
  revenue: null,
  revenueScope: "none",
  reminderDismissed: false,
  reminderKey: "near-discharge:2026-W46",
  ownPublicBooking: null,
};

const render = (d: Partial<DashboardData>) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>
        <DashboardScreen data={{ ...base, ...d }} preferences={DEFAULT_PREFERENCES} initialBookingDays={[]} />
      </ConfirmProvider>
    </ToastProvider>
  );
const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");

describe("[CF5-ZF3-8] título: «Hoy hay» con números de todo el consultorio", () => {
  it("countsScope all → «Hoy hay 23 sesiones agendadas»; own o ausente → «Hoy tenés»", () => {
    expect(text(render({ countsScope: "all" }))).toContain("Hoy hay 23 sesiones agendadas");
    expect(text(render({ countsScope: "own" }))).toContain("Hoy tenés 23 sesiones agendadas");
    expect(text(render({}))).toContain("Hoy tenés 23 sesiones agendadas");
    expect(text(render({ countsScope: "all" }))).not.toContain("Hoy tenés");
  });
});

describe("[CF5-ZF3-7] «Próximos turnos» con el texto decidido", () => {
  it("subtítulo «Desde ahora», la hora con el día cuando no es hoy y sin el chip «N turnos»", () => {
    const html = render({});
    const t = text(html);
    expect(t).toContain("Próximos turnos");
    expect(t).toContain("Desde ahora");
    expect(t).not.toMatch(/Próximos turnos\s*Hoy/);
    expect(t).not.toContain("3 turnos");
    expect(t).toContain("18:30");
    // El día va en su renglón, con el espacio adentro: se lee «Mañana 09:00», no «Mañana09:00».
    expect(t).toContain("Mañana 09:00");
    expect(t).toContain("jue 12/11 10:15");
    expect(html).toMatch(/<span class="[^"]*nextDay[^"]*">Mañana <\/span>09:00/);
  });
  it("vacío: «No hay turnos próximos.» (sirve para el profesional y para la Secretaria)", () => {
    const t = text(render({ next: [] }));
    expect(t).toContain("No hay turnos próximos.");
    expect(t).not.toContain("No te quedan turnos por hoy.");
  });
});

describe("[CF5-ZF3-11] `seesPlans` llega a «Ajustes» (handoff CF5-D punto 4)", () => {
  it("barra lateral: el ProfileMenu recibe seesPlans; barra superior: el botón «Ajustes» lo pasa al modal", () => {
    profileMenuProps.length = 0;
    tweaks.chrome = "sidebar";
    render({ seesPlans: false });
    expect(profileMenuProps.at(-1)?.seesPlans).toBe(false);
    render({});
    expect(profileMenuProps.at(-1)?.seesPlans).toBe(true);
    // Con la barra superior el modal se monta recién al abrir: se afirma el hilo en el código del botón.
    const src = readFileSync("components/screens/dashboard-screen.tsx", "utf8");
    expect(src).toContain("<DashSettingsButton preferences={preferences} revenueScope={data.revenueScope} seesPlans={seesPlans} />");
    expect(src).toMatch(/<SettingsModalLazy[\s\S]*?seesPlans=\{seesPlans\}/);
    const menu = readFileSync("components/global/profile-menu.tsx", "utf8");
    expect(menu).toMatch(/<SettingsModalLazy[\s\S]*?seesPlans=\{seesPlans\}/);
  });
  it("sin plans.manage en Kine: ni «Pacientes con plan en curso» en la fila (la default sin planes)", () => {
    tweaks.chrome = "sidebar";
    const t = text(render({ seesPlans: false }));
    expect(t).not.toContain("Pacientes con plan en curso");
    expect(t).not.toContain("Planes en curso");
    // La default sin planes (`NO_PLANS_DEFAULT_PINNED_KPIS`): hoy, semana y nuevos; antes quedaba solo «Sesiones…».
    expect(t).toMatch(/Turnos hoy.*Sesiones esta semana.*Pacientes nuevos/);
  });
});

describe("[CF5-ZF3-10] recordatorio: si «Más tarde» / «Mostrar» falla, vuelve atrás CON aviso", () => {
  it("las dos ramas (`!ok` y throw) llaman a onFail con el porqué y el slot muestra el toast de error", () => {
    const src = readFileSync("components/screens/dashboard-screen.tsx", "utf8");
    expect(src).toMatch(/toast\.error\(SAVE_COPY\.errorTitle, \{ description, id: "dash-reminder" \}\)/);
    expect(src.match(/if \(!r\.ok\) onFail\(r\.error\);/g)).toHaveLength(2);
    expect(src.match(/onFail\(thrownText\(err\)\);/g)).toHaveLength(2);
  });
});

describe("[CF5-ZF3-5] menú rápido de recientes: los ítems no usan `disabled` nativo", () => {
  it("«Marcar realizado» / «Marcar ausente» sin atributo disabled (el foco no se cae al body); el corte va en el clic", () => {
    const patient = {
      ...{ id: "p1", name: "Ana Pérez", cond: "", sessionsDone: 0, sessionsTotal: 0, access: "full" as const },
      nextBookingId: "b1",
      nextBookingAt: new Date("2026-11-11T12:00:00Z"),
      nextBookingUpdatedAt: new Date("2026-11-10T12:00:00Z"),
    };
    const html = renderToStaticMarkup(
      <ToastProvider>
        <ConfirmProvider>
          <QuickMenu patient={patient} onClose={() => {}} />
        </ConfirmProvider>
      </ToastProvider>
    );
    const items = [...html.matchAll(/<button[^>]*role="menuitem"[^>]*>/g)].map((m) => m[0]);
    expect(items).toHaveLength(2);
    for (const b of items) expect(b).not.toMatch(/\sdisabled(=|\s|>)/);
    const src = readFileSync("components/dashboard/recent-patient-menu.tsx", "utf8");
    expect(src).toContain("aria-disabled={off || undefined}");
    expect(src).not.toMatch(/disabled=\{disabled \|\| busy\}/);
  });
});
