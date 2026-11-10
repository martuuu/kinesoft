/**
 * IN-S (§27, IN): `AppShell` monta `IdleLogout` solo con `idle` (sesión «de navegador»). Render real del shell; se
 * mockean el router, Tweaks y los providers pesados (mismo molde que `pl-f1c-dead-ui.test.tsx`).
 *
 * [MB2-W2 integrador · E10] `IdleLogout` baja con `next/dynamic` `ssr: false` (salió del first load de todas las rutas:
 * /agenda estaba en 182,9/180). Desde ahí el form oculto ya no viaja en el HTML del server: aparece al montar en el
 * cliente, que es donde se usa (el POST lo dispara el reloj del cliente). Por eso el contrato del form se afirma sobre
 * `IdleLogout` real, y el del shell (solo con `idle`, y diferido) sobre su render y su fuente.
 */
import { describe, expect, it, vi } from "vitest";
import type { ComponentType, ReactNode } from "react";

// [MB2-W2 revisor M2] `IdleLogout` baja con `next/dynamic` `ssr:false`: en `renderToStaticMarkup` nunca sale, y el test
// «sin idle» pasaba aunque se borrara el guard `idle &&`. Este mock resuelve el loader de `idle-logout` antes de
// renderizar (el resto de los diferidos del shell siguen fuera del HTML, como en el server), así se afirma el efecto
// observable sobre el `AppShell` real: el form está con `idle` y no está sin él.
const dyn = vi.hoisted(() => ({ pending: [] as Promise<unknown>[] }));
vi.mock("next/dynamic", () => ({
  default: (load: () => Promise<unknown>) => {
    if (!String(load).includes("idle-logout")) return () => null;
    let C: ComponentType<Record<string, unknown>> | null = null;
    dyn.pending.push(
      load().then((m) => {
        C = (typeof m === "function" ? m : (m as { default: unknown }).default) as ComponentType<Record<string, unknown>>;
      })
    );
    return (props: Record<string, unknown>) => (C ? <C {...props} /> : null);
  },
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/agenda",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }),
}));
vi.mock("@/lib/notifications", () => ({
  listNotifications: async () => ({ rows: [], unread: 0 }),
  markAllNotificationsRead: async () => ({ ok: true }),
  markNotificationRead: async () => ({ ok: true }),
}));
vi.mock("@/components/layout/tweaks-context", () => ({
  useTweaks: () => ({
    t: { palette: "sky", dashChrome: "sidebar", sidebarCollapsed: true, minimised: true },
    set: () => {},
    agenda: { agendaShowWeekHeader: true, agendaShowSaturday: true, agendaShowSunday: false },
    setAgenda: () => {},
  }),
}));
vi.mock("@/components/providers/arrival-alerts", () => ({ ArrivalAlerts: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock("@/components/providers/realtime-provider", () => ({
  RealtimeProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  useRealtime: () => ({ subscribe: () => () => {} }),
}));
vi.mock("@/components/global/command-palette", () => ({ CommandPalette: () => null }));
vi.mock("@/lib/preferences", () => ({ updateUserPreferences: async () => ({ ok: true, data: undefined }) }));
vi.mock("@/lib/practitioner-public", () => ({ setPractitionerPublicBooking: async () => ({ ok: true, data: undefined }) }));

import { renderToStaticMarkup } from "react-dom/server";
import { AppShell } from "@/components/layout/app-shell";
import { capabilitiesFor } from "@/lib/capabilities";
import { modulesFor } from "@/lib/tenant-modules";
import { idleSignOutAction } from "@/lib/idle-logout";
import { IdleLogout } from "@/components/layout/idle-logout";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const KINE = Array.from(modulesFor({ vertical: "KINESIOLOGY", plan: "CLINICA", publicBookingEnabled: false, moduleGrants: [], moduleRevokes: [] }));
const CAPS = Array.from(capabilitiesFor("OWNER"));

const shell = (idle?: { minutes: number; sessionTag: string; serverNowMs: number } | null) =>
  renderToStaticMarkup(
    <AppShell
      modules={KINE}
      caps={CAPS}
      realtime={{ driver: "off", tenantId: "t1" }}
      alertViewer={{ practitionerId: null, canOperateAll: true }}
      initialAlertPrefs={{ arrivalAlert: "off", callAlert: "off" } as never}
      userName="Ana Pérez"
      idle={idle}
    >
      <p>contenido</p>
    </AppShell>
  );

describe("[IN-6] AppShell e IdleLogout", () => {
  it("IdleLogout: form POST oculto al sign-out por inactividad; sin aviso ni tapa en el primer render", () => {
    const html = renderToStaticMarkup(
      <IdleLogout minutes={15} sessionTag="a1b2c3d4e5f6" serverNowMs={Date.UTC(2026, 9, 27, 15)} />
    );
    const form = html.match(/<form[^>]*data-testid="idle-signout-form"[^>]*>/)?.[0] ?? "";
    expect(form).toContain('method="post"');
    expect(form).toContain("hidden");
    expect(form.replace(/&amp;/g, "&")).toContain(`action="${idleSignOutAction()}"`);
    expect(html).not.toContain('data-testid="idle-warning"');
    expect(html).not.toContain('data-testid="idle-closing"');
  });

  it("con idle: el shell lo monta diferido (ssr:false) y solo con `idle`; el contenido sale igual", async () => {
    await Promise.all(dyn.pending);
    expect(dyn.pending.length).toBe(1);
    const html = shell({ minutes: 15, sessionTag: "a1b2c3d4e5f6", serverNowMs: Date.UTC(2026, 9, 27, 15) });
    expect(html).toContain("<p>contenido</p>");
    expect(html).toContain('data-testid="idle-signout-form"');
    expect(html).not.toContain('data-testid="idle-closing"');
    const app = readFileSync(join(process.cwd(), "components/layout/app-shell.tsx"), "utf8");
    expect(app).toMatch(/const IdleLogout = dynamic\(\(\) => import\("\.\/idle-logout"\)\.then\(\(m\) => m\.IdleLogout\), \{ ssr: false \}\);/);
    expect(app).toMatch(/\{idle && <IdleLogout minutes=\{idle\.minutes\} sessionTag=\{idle\.sessionTag\} serverNowMs=\{idle\.serverNowMs\} \/>\}/);
    expect(app).not.toMatch(/^import[^;]*from "\.\/idle-logout"/m);
  });

  it("sin idle (sesión persistente) o null: no se monta nada", async () => {
    await Promise.all(dyn.pending);
    expect(dyn.pending.length).toBe(1);
    for (const idle of [undefined, null]) {
      const html = shell(idle);
      expect(html).not.toContain("idle-signout-form");
      expect(html).toContain("<p>contenido</p>");
    }
  });
});
