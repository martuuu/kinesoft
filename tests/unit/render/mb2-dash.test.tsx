/**
 * [MB2-DASH] (§33 §4, W3) Inicio, menú de perfil y Caja en celular y tablet.
 *
 *   [MB2-DASH1] R-MB-14 (handoff BRAND→DASH): el `ProfileMenu` es opaco (sin vidrio) y sus ítems miden ≥ 44 px.
 *   [MB2-DASH2] Handoff PWA→DASH: «Instalar la app» en el `ProfileMenu`, bajada con `import()` (nunca estática: el menú
 *               está en el first load de `/dashboard`, E10).
 *   [MB2-DASH3] R-MB-22 / C-MB2-T: bajo 1024 y en tablet forzado el Inicio no repite el avatar (la «burbuja suelta») ni
 *               el buscador del shell; en tablet, los 44 px que el celular ya tenía y el calendario con celdas de 44.
 *   [MB2-DASH4] R-MB-22: «Ver todos» sin «→» de texto (la flecha es un ícono oculto al lector).
 *   [MB2-DASH5] R-MB-11 / C-MB2-T: Caja en cards en tablet (nombre + Neto arriba, montos con rótulo debajo) y controles
 *               del período a 44.
 *   [MB2-DASH6] El calendario lleva padding, grilla y forma de celda en el CSS Module (inline no se puede pisar en
 *               tablet) y en escritorio queda igual.
 *
 * Markup real por SSR y CSS real pasado por el plugin REAL de tier (`scripts/postcss-ui-tier.cjs`), como
 * `mb2-chrome.test.tsx`. Las medidas en vivo (360-1366) las tomó la sesión con Playwright ad hoc.
 */
import { createRequire } from "node:module";
import path from "node:path";
import { readFileSync } from "node:fs";
import postcss from "postcss";
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  usePathname: () => "/dashboard",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/dashboard", () => ({
  getSessionsChart: vi.fn(),
  getMonthBookingDays: vi.fn(async () => []),
  getRevenue: vi.fn(),
}));
vi.mock("@/lib/preferences", () => ({ updateUserPreferences: vi.fn(), updateDashboardPrefs: vi.fn() }));
vi.mock("@/lib/practitioner-public", () => ({ setPractitionerPublicBooking: vi.fn() }));
vi.mock("@/lib/notifications", () => ({
  dismissReminder: vi.fn(),
  restoreReminder: vi.fn(),
  listNotifications: vi.fn(async () => []),
  markAllNotificationsRead: vi.fn(),
  markNotificationRead: vi.fn(),
}));
vi.mock("@/lib/bookings", () => ({ setBookingStatus: vi.fn() }));
const tweaks = vi.hoisted(() => ({ chrome: "sidebar" as "sidebar" | "topbar" }));
vi.mock("@/components/layout/tweaks-context", () => ({
  useTweaks: () => ({ t: { dashChrome: tweaks.chrome, palette: "sky" }, set: () => {} }),
}));
// La entrada real no pinta nada en el SSR (no se sabe si la app está instalada): este doble sí, para ver DÓNDE la monta
// el menú una vez que el `import()` resolvió. `vi.mock` aplica también a los `import()` dinámicos.
vi.mock("@/components/layout/install-entry", () => ({
  InstallEntry: ({ variant }: { variant: string }) => (
    <button type="button" role="menuitem" data-install-entry={variant}>
      Instalar la app
    </button>
  ),
}));

import { ProfileMenu, loadInstallEntry } from "@/components/global/profile-menu";
import { DashboardScreen } from "@/components/screens/dashboard-screen";
import { RecentPatients } from "@/components/dashboard/recent-patients";
import { MiniCalendar } from "@/components/dashboard/mini-calendar";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { DEFAULT_PREFERENCES } from "@/lib/preferences-constants";
import type { DashboardData } from "@/lib/dashboard";

const ROOT = path.resolve(__dirname, "../../..");
const src = (f: string) => readFileSync(path.join(ROOT, f), "utf8");
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const uiTier = createRequire(import.meta.url)(
  createRequire(import.meta.url).resolve("./scripts/postcss-ui-tier.cjs", { paths: [ROOT] })
) as postcss.PluginCreator<unknown>;
const tiered = (f: string) => strip(postcss([uiTier()]).process(src(f), { from: path.join(ROOT, f) }).css);

/** Cuerpos de todos los `@media <query> { … }` (con llaves anidadas). */
function blocks(css: string, query: string): string {
  const esc = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const out: string[] = [];
  for (const b of css.matchAll(new RegExp(`@media ${esc}\\s*\\{`, "g"))) {
    let depth = 0;
    const start = b.index! + b[0].length - 1;
    for (let i = start; i < css.length; i++) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}" && --depth === 0) {
        out.push(css.slice(start + 1, i));
        break;
      }
    }
  }
  return out.join("\n");
}
/** Cuerpo de la PRIMERA regla cuyo selector (o lista) incluye `selector` exacto. */
function rule(scope: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = scope.match(new RegExp(`(?:^|[}\\s,])${esc}\\s*(?:,[^{}]*)?\\{([^}]*)\\}`, "m"));
  if (!m) throw new Error(`falta la regla ${selector}`);
  return m[1].replace(/\s+/g, " ");
}
const T = ':where(html[data-ui-tier="tablet"])';
const TABLET_DOWN = "(max-width:1023px)";
const TABLET = "(min-width:768px) and (max-width:1023px)";
const FORCED = "(min-width:1024px)";

const zeroWeek = ["L", "M", "M", "J", "V", "S", "D"].map((d) => ({ d, c: 0, a: 0 }));
const base: DashboardData = {
  greetingName: "Laura",
  greetingHonorific: "Lic.",
  todayCount: 3,
  weeklyBars: zeroWeek,
  pinned: { activePatients: 0, weekSessions: 0, activePrograms: 0, adherencePct: 100, newPatientsMonth: 0, nearingDischarge: 0 },
  pinnedKpis: ["activePatients", "weekSessions", "todayCount"],
  recent: [],
  next: [],
  monthRevenue: null,
  revenue: null,
  revenueScope: "none",
  reminderDismissed: false,
  reminderKey: "near-discharge:2026-W46",
  ownPublicBooking: null,
};
function dashboard(): string {
  const tree: ReactNode = (
    <ToastProvider>
      <ConfirmProvider>
        <DashboardScreen data={base} preferences={DEFAULT_PREFERENCES} initialBookingDays={[]} />
      </ConfirmProvider>
    </ToastProvider>
  );
  return renderToStaticMarkup(tree);
}
const menu = (own: { practitionerId: string; enabled: boolean; myMp?: boolean } | null = null) =>
  renderToStaticMarkup(<ProfileMenu name="Laura Pérez" preferences={DEFAULT_PREFERENCES} ownPublicBooking={own} defaultOpen />);

describe("[MB2-DASH] Inicio, menú de perfil y Caja (celular y tablet)", () => {
  it("[MB2-DASH1] R-MB-14: el menú de perfil es opaco y cada ítem mide ≥ 44 px", () => {
    const html = menu({ practitionerId: "pr1", enabled: true, myMp: true });
    const panel = html.match(/<div role="menu"[^>]*>/)?.[0] ?? "";
    expect(panel).not.toBe("");
    expect(panel).not.toContain("k-glass");
    expect(panel).toContain("background:var(--card-bg)");
    const items = [...html.matchAll(/<(?:a|button)[^>]*role="menuitem"[^>]*>/g)].map((m) => m[0]);
    // Indicadores de Inicio, Seguridad, Mi agenda, Ayuda, Mi Mercado Pago, Turnero online, Cerrar sesión (la entrada de
    // instalar todavía no bajó). GA SET-2M: «Ajustes» pasó a «Indicadores de Inicio» y el turnero propio es un menuitem.
    expect(items.length).toBeGreaterThanOrEqual(6);
    for (const it of items) expect(it).toContain("min-height:44px");
  });

  it("[MB2-DASH2] «Instalar la app» en el menú de perfil, bajada con import() y no estática", async () => {
    const code = strip(src("components/global/profile-menu.tsx")).replace(/\/\/.*$/gm, "");
    // Solo `import type` estático (se borra al compilar); el módulo real llega por `import()`.
    expect(code).not.toMatch(/^import\s+\{[^}]*\}\s+from\s+"@\/components\/layout\/install-entry"/m);
    expect(code).toMatch(/^import type \{ InstallEntryVariant \} from "@\/components\/layout\/install-entry";/m);
    expect(code).toContain('import("@/components/layout/install-entry")');
    expect(code).not.toContain("components/pwa/install-guide-launcher");

    // Antes de bajar: el menú no pinta la entrada (ni un hueco).
    expect(menu()).not.toContain("data-install-entry");
    await loadInstallEntry();
    const html = menu();
    expect(html).toContain('data-install-entry="account-menu"');
    // Va después de «Indicadores de Inicio» (antes «Ajustes», GA SET-2M) y antes de «Seguridad de la cuenta», como en el
    // menú del topbar (después de Apariencia).
    const i = (s: string) => html.indexOf(s);
    expect(i("Indicadores de Inicio")).toBeGreaterThan(-1);
    expect(i("Indicadores de Inicio")).toBeLessThan(i('data-install-entry="account-menu"'));
    expect(i('data-install-entry="account-menu"')).toBeLessThan(i("Seguridad de la cuenta"));
  });

  // GA SET-2M (D-SET-8): el switch «Aparece en el turnero online» salió del menú (su hogar es Mi agenda, sección
  // Turnero): queda «Turnero online · Aparecés / No aparecés» como enlace, sin `import()` del switch (E10 ya no aplica).
  it("[MB2-DASH2b] el menú no baja el switch del turnero: estado con enlace, sin esqueleto", () => {
    const code = strip(src("components/global/profile-menu.tsx")).replace(/\/\/.*$/gm, "");
    expect(code).not.toContain("public-booking-switch");
    const html = menu({ practitionerId: "pr1", enabled: true });
    expect(html).not.toContain("data-own-public-booking");
    expect(html).not.toContain('role="switch"');
    expect(html).toMatch(/<a[^>]*role="menuitem"[^>]*data-set-link="turnero.propio"/);
  });

  it("[MB2-DASH3] bajo 1024 y en tablet forzado el Inicio no repite avatar ni buscador; en tablet, 44 px y calendario de 44", () => {
    tweaks.chrome = "sidebar";
    const withMenu = dashboard();
    expect(withMenu).toMatch(/<div class="[^"]*accountMenuRow[^"]*"><div style="position:relative"><button[^>]*aria-label="Menú de perfil"/);
    expect(withMenu).toContain('aria-label="Abrir búsqueda rápida"');
    tweaks.chrome = "topbar";
    // Con la barra superior la fila tiene «Indicadores de Inicio» (antes «Ajustes»; no un avatar): esa no se oculta.
    expect(dashboard()).not.toContain("accountMenuRow");
    tweaks.chrome = "sidebar";

    const css = tiered("components/dashboard/dashboard.module.css");
    expect(css).not.toMatch(/@media \(--k-/);
    for (const [scope, p] of [
      [blocks(css, TABLET_DOWN), ""],
      [blocks(css, FORCED), `${T} `],
    ] as const) {
      expect(rule(scope, `${p}.accountMenuRow`)).toContain("display: none");
      expect(rule(scope, `${p}.search`)).toContain("display: none");
      expect(rule(scope, `${p}.oNext > :global(.k-btn-block)`)).toContain("min-height: 44px");
      expect(rule(scope, `${p}.rangeBtn`)).toMatch(/min-width: 44px; min-height: 44px/);
    }
    for (const [scope, p] of [
      [blocks(css, TABLET), ""],
      [blocks(css, FORCED), `${T} `],
    ] as const) {
      expect(rule(scope, `${p}.tap`)).toMatch(/min-width: 44px; min-height: 44px/);
      expect(rule(scope, `${p}.hit44::after`)).toMatch(/top: calc\(50% - 22px\); bottom: calc\(50% - 22px\)/);
      // Aside de 340 y padding 12: 7 celdas de ~43,4 + 1 px por lado de pseudo = ~45.
      expect(rule(scope, `${p}.aside`)).toContain("width: 340px");
      expect(rule(scope, `${p}.calCard`)).toContain("padding: 12px");
      expect(rule(scope, `${p}.calCell::before`)).toMatch(/position: absolute; inset: -1px/);
    }
    // 768-899: una columna con el calendario a lo ancho y celdas de 44 de alto (solo en la copia natural).
    const narrow = blocks(blocks(css, TABLET), "(max-width: 899px)");
    expect(rule(narrow, ".root")).toContain("flex-direction: column");
    expect(rule(narrow, ".main")).toContain("display: contents");
    expect(rule(narrow, ".calCell")).toMatch(/aspect-ratio: auto; height: 44px/);
  });

  it("[MB2-DASH4] «Ver todos» sin «→» de texto: la flecha es un ícono oculto al lector", () => {
    const html = renderToStaticMarkup(<RecentPatients items={[]} />);
    const link = html.match(/<a[^>]*href="\/pacientes"[^>]*>[\s\S]*?<\/a>/)?.[0] ?? "";
    expect(link).toContain("Ver todos");
    expect(link).not.toContain("→");
    expect(link).toMatch(/<span aria-hidden="true"[^>]*><svg/);
    expect(link).toMatch(/class="[^"]*hit44/);
  });

  it("[MB2-DASH5] Caja en tablet: cards con nombre + Neto arriba y montos con rótulo; período a 44", () => {
    const css = tiered("components/caja/caja.module.css");
    expect(css).not.toMatch(/@media \(--k-/);
    for (const [scope, p] of [
      [blocks(css, TABLET), ""],
      [blocks(css, FORCED), `${T} `],
    ] as const) {
      expect(rule(scope, `${p}.table thead`)).toMatch(/position: absolute; width: 1px; height: 1px/);
      expect(rule(scope, `${p}.table tr`)).toMatch(/display: grid; grid-template-columns: repeat\(auto-fill, minmax\(88px, 1fr\)\)/);
      expect(rule(scope, `${p}.table .cellName`)).toMatch(/grid-column: 1 \/ -2; grid-row: 1/);
      expect(rule(scope, `${p}.table td.cellNet`)).toMatch(/grid-column: -2 \/ -1; grid-row: 1/);
      expect(rule(scope, `${p}.table td.num::before`)).toContain("content: attr(data-label)");
      // El «título no se achica» de Caja pasó a la primitiva `PageHeader` (integrador de W3): lo fija [MB2-E2E1].
      expect(rule(scope, `${p}.step`)).toMatch(/width: 44px; height: 44px/);
      expect(rule(scope, `${p}.segment`)).toContain("min-height: 44px");
      expect(rule(scope, `${p}.jumpInput`)).toContain("height: 44px");
    }
    // El celular sigue con su tarjeta de un monto por renglón (CF2-PU2-4).
    expect(rule(blocks(css, "(max-width: 767.98px)"), ".table tr")).toMatch(/grid-template-columns: minmax\(0, 1fr\) auto/);
  });

  it("[MB2-DASH6] calendario: padding, grilla y celda cuadrada en el CSS Module; en escritorio, igual que antes", () => {
    const html = renderToStaticMarkup(<MiniCalendar initialBookingDays={[3]} />);
    expect(html).toMatch(/^<div class="k-glass [^"]*calCard/);
    expect(html).not.toMatch(/^<div[^>]*style="[^"]*padding:18px/);
    expect(html).toMatch(/<div class="[^"]*calGrid[^"]*">/);
    const cells = [...html.matchAll(/<button[^>]*aria-label="Ver agenda del \d+[^"]*"[^>]*>/g)].map((m) => m[0]);
    expect(cells.length).toBeGreaterThanOrEqual(28);
    for (const c of cells) expect(c).not.toContain("aspect-ratio");
    const desk = strip(src("components/dashboard/dashboard.module.css"));
    expect(rule(desk, ".calCard")).toContain("padding: 18px");
    expect(rule(desk, ".calGrid")).toMatch(/grid-template-columns: repeat\(7, 1fr\); gap: 2px; font-size: 11px/);
    expect(rule(desk, ".calCell")).toContain("aspect-ratio: 1");
  });
});
