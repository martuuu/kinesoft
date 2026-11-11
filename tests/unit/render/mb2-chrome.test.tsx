/**
 * [MB2-CHROME] (§33 §4.1, C-MB2-T + E5 y C-MB2-D): el chrome del workspace en tablet y en escritorio chico.
 *
 * - Tablet (768-1023 natural, ≥ 1024 con `html[data-ui-tier="tablet"]`): riel de 64 px pegado, con rótulos de 10,5 px
 *   bajo los íconos, logo arriba y ⌘K / campana / avatar abajo; sin TopBar, sin MobileBar, sin barra inferior;
 *   `--k-topbar-h: 0`. Lo decide el CSS (`shell.module.css`), así que se lee el CSS REAL pasado por el plugin REAL
 *   (`scripts/postcss-ui-tier.cjs`, el primero de `postcss.config.js`), como `mb2-prim-bottom-nav-css.test.ts`: si una
 *   regla nueva rompe el plugin, el build también.
 * - El AppShell renderiza Sidebar y TopBar siempre (el server no sabe el ancho; `useUiTier` no decide markup) y el CSS
 *   elige con `html[data-k-chrome]` y el tier.
 * - La campana deja `window.matchMedia` y usa `useUiTier()` + el evento `k:ui-prefs`.
 * - Escritorio chico (zb-M7): el topbar no se parte en dos filas; lo que no entra va a «Más ▾» (`topbarFit`).
 * Las medidas en vivo (1024/1366 × 625/695) las toma la sesión con Playwright ad hoc; acá va el contrato.
 */
import { createRequire } from "node:module";
import path from "node:path";
import { readFileSync } from "node:fs";
import postcss from "postcss";
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

vi.mock("next/navigation", () => ({
  usePathname: () => "/agenda",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }),
}));
vi.mock("@/lib/notifications", () => ({
  listNotifications: async () => ({ rows: [], unread: 0 }),
  countUnreadNotifications: async () => 0,
  markAllNotificationsRead: async () => ({ ok: true }),
  markNotificationRead: async () => ({ ok: true }),
}));
vi.mock("@/components/providers/arrival-alerts", () => ({ ArrivalAlerts: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock("@/components/providers/realtime-provider", () => ({
  RealtimeProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  useRealtime: () => ({ subscribe: () => () => {} }),
}));
vi.mock("@/components/global/command-palette", () => ({ CommandPalette: () => null }));
vi.mock("@/lib/preferences", () => ({
  updateUserPreferences: async () => ({ ok: true, data: undefined }),
  updateAgendaViewPrefs: async () => ({ ok: true, data: undefined }),
}));
vi.mock("@/lib/practitioner-public", () => ({ setPractitionerPublicBooking: async () => ({ ok: true, data: undefined }) }));

import { renderToStaticMarkup } from "react-dom/server";
import { AppShell } from "@/components/layout/app-shell";
import { OnlinePaymentsProvider, Sidebar } from "@/components/layout/sidebar";
import { TopBar, topbarFit } from "@/components/layout/topbar";
import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import { TenantBrandProvider } from "@/components/layout/tenant-brand-context";
import { TweaksProvider } from "@/components/layout/tweaks-context";
import { UiPrefsProvider } from "@/components/layout/ui-prefs-context";
import { bellSideAnchor } from "@/components/dashboard/notifications-bell";
import { parseUiCookie } from "@/lib/ui-tier";
import { capabilitiesFor } from "@/lib/capabilities";
import { modulesFor } from "@/lib/tenant-modules";

const ROOT = path.resolve(__dirname, "../../..");
const src = (f: string) => readFileSync(path.join(ROOT, f), "utf8");
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

const RAW = src("components/layout/shell.module.css");
const CSS = strip(RAW);
const uiTier = createRequire(import.meta.url)(
  createRequire(import.meta.url).resolve("./scripts/postcss-ui-tier.cjs", { paths: [ROOT] })
) as postcss.PluginCreator<unknown>;
const OUT = strip(postcss([uiTier()]).process(RAW, { from: path.join(ROOT, "components/layout/shell.module.css") }).css);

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
const NATURAL = () => blocks(OUT, "(min-width:768px) and (max-width:1023px)");
const FORCED = () => blocks(OUT, "(min-width:1024px)");
const T = ':where(html[data-ui-tier="tablet"])';

const KINE = Array.from(modulesFor({ vertical: "KINESIOLOGY", plan: "CLINICA", publicBookingEnabled: false, moduleGrants: [], moduleRevokes: [] }));
const KINE_SET = new Set(KINE);
const OWNER = Array.from(capabilitiesFor("OWNER"));

function shell(cookie: string) {
  return renderToStaticMarkup(
    <UiPrefsProvider initial={parseUiCookie(cookie)} hasCookie>
      <TweaksProvider>
        <AppShell
          modules={KINE}
          caps={OWNER}
          realtime={{ driver: "off", tenantId: "t1" }}
          alertViewer={{ practitionerId: null, canOperateAll: true }}
          initialAlertPrefs={{ arrivalAlert: "off", callAlert: "off" } as never}
          userName="Ana Pérez"
        >
          <p>contenido</p>
        </AppShell>
      </TweaksProvider>
    </UiPrefsProvider>
  );
}

describe("[MB2-CHROME] tablet: el CSS compilado por el plugin elige el chrome", () => {
  it("[MB2-CHROME1] sin TopBar, sin MobileBar, sin barra inferior en tablet natural y forzado", () => {
    expect(OUT).not.toMatch(/@media \(--k-/);
    // TopBar: oculto en las dos copias del tier.
    expect(rule(NATURAL(), ".topbarSlot")).toContain("display: none");
    expect(rule(FORCED(), `${T} .topbarSlot`)).toContain("display: none");
    // MobileBar y barra inferior: ocultas por defecto y visibles SOLO bajo 768 (nada las prende en tablet).
    expect(rule(CSS, ".mobileBar")).toContain("display: none");
    expect(rule(blocks(CSS, "(max-width: 767px)"), ".mobileBar")).toContain("display: flex");
    for (const css of [NATURAL(), FORCED()]) expect(css).not.toMatch(/\.mobileBar\s*\{[^}]*display:\s*flex/);
    // Barra inferior (archivo de NAV): `.bar` oculta por defecto; la única regla que la muestra está bajo 768.
    const bnav = strip(src("components/layout/bottom-nav.module.css"));
    expect(rule(bnav, ".bar")).toContain("display: none");
    const shows = Array.from(bnav.matchAll(/(^|[}\s,])\.bar\s*\{[^}]*display:\s*(?!none)[a-z-]+/g)).length;
    expect(shows).toBe(Array.from(blocks(bnav, "(max-width: 767px)").matchAll(/(^|[}\s,])\.bar\s*\{[^}]*display:\s*(?!none)[a-z-]+/g)).length);
    expect(shows).toBeGreaterThan(0);
    expect(bnav).not.toMatch(/--k-tablet|--k-desktop|min-width: 768px/);
  });

  it("[MB2-CHROME2] riel de 64 px pegado (alto completo, sin margen flotante) con rótulos de 10,5 px bajo los íconos", () => {
    for (const [css, p] of [
      [NATURAL(), ""],
      [FORCED(), `${T} `],
    ] as const) {
      const rail = rule(css, `${p}.sidebar`);
      expect(rail).toContain("width: 64px !important");
      expect(rail).toContain("top: 0");
      expect(rail).toContain("margin: 0");
      expect(rail).toContain("border-radius: 0");
      expect(rail).toContain("height: 100dvh");
      // El rótulo va abajo del ícono.
      expect(rule(css, `${p}.sidebar .navItemInner`)).toContain("flex-direction: column");
      const label = rule(css, `${p}.sidebar .navLabel`);
      expect(label).toContain("display: block");
      expect(label).toContain("font-size: 10.5px");
      // Apariencia y Cerrar sesión van al menú de cuenta; ⌘K y el avatar aparecen abajo, con la campana en el medio.
      // [MB2-ZF1] (ZA-M3) en el orden del DOM (la campana del pie es `.railBell`), sin `order:`.
      expect(rule(css, `${p}.sidebar .railHide`)).toContain("display: none !important");
      expect(rule(css, `${p}.sidebar .railSearch`)).toContain("flex: none");
      expect(rule(css, `${p}.sidebar .railBell`)).toContain("flex: none");
      expect(rule(css, `${p}.sidebar .railAccount`)).toContain("flex: none");
      expect(css).not.toMatch(/\border:/);
    }
    // Escritorio contraído: el rótulo no se ve (el nombre lo da el aria-label + tooltip).
    expect(rule(CSS, ".navItemCollapsed .navLabel")).toContain("display: none");
    expect(rule(CSS, ".railOnly")).toContain("display: none");
  });

  it("[MB2-CHROME3] --k-topbar-h: 0 en tablet y el relleno de main suma 18 (lo que descuentan agenda y sala)", () => {
    for (const [css, p] of [
      [NATURAL(), ""],
      [FORCED(), `${T} `],
    ] as const) {
      expect(rule(css, `${p}.shell`)).toContain("--k-topbar-h: 0px");
      expect(rule(css, `${p}.main`)).toContain("padding: 10px 16px 8px");
    }
  });

  it("[MB2-CHROME4] escritorio: el chrome lo elige html[data-k-chrome], solo fuera del tablet forzado", () => {
    const desk = blocks(CSS, "(--k-desktop)");
    expect(rule(desk, 'html[data-k-chrome="topbar"] .sidebar')).toContain("display: none");
    expect(rule(desk, 'html:not([data-k-chrome="topbar"]) .topbarSlot')).toContain("display: none");
    expect(rule(desk, 'html[data-k-chrome="topbar"] .main')).toContain("padding: 0 18px 18px");
    // La copia compilada excluye el tablet forzado (si no, chrome=topbar escondería el riel).
    expect(FORCED()).toMatch(/html:where\(:not\(\[data-ui-tier="tablet"\]\)\)\[data-k-chrome="topbar"\] \.sidebar/);
    expect(rule(CSS, ".shell")).toContain("display: flex");
  });
});

describe("[MB2-CHROME] render: AppShell monta los dos chromes y el riel trae lo suyo", () => {
  it("[MB2-CHROME5] con chrome=topbar o sidebar, el HTML trae el <aside> y la barra superior (decide el CSS)", () => {
    for (const cookie of ["v1:chrome=topbar&rail=1", "v1:chrome=sidebar&rail=1", "v1:tier=tablet&chrome=topbar&rail=0"]) {
      const html = shell(cookie);
      expect(html, cookie).toMatch(/<aside[^>]*aria-label="Navegación principal"/);
      expect(html, cookie).toMatch(/<div class="[^"]*topbarSlot[^"]*">\s*<header/);
      // `main` sin relleno inline: lo pone el CSS según el chrome y el tier.
      expect(html, cookie).not.toMatch(/<main[^>]*style="[^"]*padding/);
    }
    const aside = shell("v1:chrome=sidebar&rail=1").match(/<aside[\s\S]*?<\/aside>/)?.[0] ?? "";
    expect(aside).toMatch(/railSearch[^"]*"><button type="button" class="[^"]*railIconButton[^"]*" aria-label="Abrir búsqueda rápida"/);
    expect(aside).toMatch(/railAccount[^"]*">[\s\S]*aria-label="Menú de cuenta de Ana Pérez"/);
    const app = src("components/layout/app-shell.tsx");
    expect(app).not.toMatch(/useSidebar &&/);
    expect(app).not.toMatch(/!useSidebar &&/);
  });

  it("[MB2-CHROME6] riel: rótulo por ítem (cortos «Sala» y «Config»), ⌘K y menú de cuenta en el <aside>", () => {
    const html = renderToStaticMarkup(
      <TenantModulesProvider modules={KINE_SET}>
        <OnlinePaymentsProvider value>
          <Sidebar
            collapsed
            caps={OWNER}
            onOpenAppearance={() => {}}
            search={<button type="button" data-probe-search />}
            account={<span data-probe-account />}
          />
        </OnlinePaymentsProvider>
      </TenantModulesProvider>
    );
    // Contraído: cada ítem lleva su rótulo (oculto en escritorio, visible en el riel).
    expect(html).toMatch(/<a [^>]*aria-label="Agenda"[\s\S]*?<span class="[^"]*navLabel[^"]*">Agenda<\/span>/);
    expect(html).toMatch(/<span class="[^"]*navShort[^"]*">Sala<\/span>/);
    expect(html).toMatch(/<span class="[^"]*navShort[^"]*">Config<\/span>/);
    // Abajo: ⌘K y la cuenta (solo en el riel).
    expect(html).toMatch(/class="[^"]*railSearch[^"]*"[^>]*><button type="button" data-probe-search/);
    expect(html).toMatch(/class="[^"]*railAccount[^"]*"[^>]*><span data-probe-account/);
    // Apariencia y Cerrar sesión se esconden en el riel (están en el menú de cuenta).
    expect(html).toMatch(/<button(?=[^>]*class="[^"]*railHide)[^>]*aria-label="Apariencia"/);
    expect(html).toMatch(/<form(?=[^>]*class="[^"]*railHide)[^>]*action="\/api\/auth\/sign-out"/);
  });

  it("[MB2-CHROME6] expandido: el texto visible sigue siendo el nombre (sin aria-label duplicado) y el logo del riel está aparte", () => {
    const html = renderToStaticMarkup(
      <TenantModulesProvider modules={KINE_SET}>
        <Sidebar collapsed={false} caps={OWNER} />
      </TenantModulesProvider>
    );
    expect(html).not.toMatch(/<a [^>]*aria-label="Agenda"/);
    expect(html).toContain(">Agenda<");
    expect(html).toMatch(/class="[^"]*brandRail[^"]*"/);
    // Con logo del consultorio: UNA sola imagen (el riel la encaja en 40×40 por CSS, `.brandFit`).
    const logo = renderToStaticMarkup(
      <TenantBrandProvider value={{ name: "Kinesio Palermo", logoUrl: "/api/tenant-logo/t1?v=1", palette: "sky" }}>
        <TenantModulesProvider modules={KINE_SET}>
          <Sidebar collapsed={false} caps={OWNER} />
        </TenantModulesProvider>
      </TenantBrandProvider>
    );
    expect(logo.match(/<img /g)).toHaveLength(1);
    expect(logo).toMatch(/class="[^"]*brandFit[^"]*"><span data-shell-brand/);
    expect(rule(NATURAL(), ".sidebar .brandFit [data-shell-brand] img")).toContain("width: 40px !important");
  });
});

describe("[MB2-CHROME] campana", () => {
  it("[MB2-CHROME7] sin window.matchMedia: usa useUiTier y re-chequea con k:ui-prefs", () => {
    const bell = src("components/dashboard/notifications-bell.tsx").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    expect(bell).not.toMatch(/matchMedia\(/);
    expect(bell).toMatch(/const tier = useUiTier\(\);/);
    expect(bell).toMatch(/addEventListener\(UI_PREFS_EVENT/);
  });

  it("[MB2-CHROME8] en el riel la campana queda abajo: el panel abre hacia arriba y no se sale de la ventana", () => {
    // Arriba (sidebar de escritorio): como siempre, desde el tope del botón.
    expect(bellSideAnchor({ top: 120, bottom: 156, right: 52 }, 625)).toEqual({ top: 120, left: 64 });
    // Abajo (riel): anclado por abajo, con el alto que hay hasta el tope.
    expect(bellSideAnchor({ top: 520, bottom: 564, right: 54 }, 625)).toEqual({ bottom: 61, left: 66 });
  });
});

describe("[MB2-CHROME] escritorio chico (C-MB2-D, zb-M7): el topbar no se parte", () => {
  it("[MB2-CHROME9] topbarFit: todo si entra; si no, los que entran dejando lugar a «Más»", () => {
    expect(topbarFit([80, 90, 100], 300, 4, 70)).toBe(3);
    // 80+4+90 = 174; con «Más» (70+4): 174+74 = 248 ≤ 260; el tercero ya no.
    expect(topbarFit([80, 90, 100], 260, 4, 70)).toBe(2);
    expect(topbarFit([80, 90, 100], 60, 4, 70)).toBe(0);
    expect(topbarFit([], 100, 4, 70)).toBe(0);
  });

  it("[MB2-CHROME10] pastillas en una línea, nav que recorta y «Más ▾» (oculto mientras todo entra)", () => {
    const html = renderToStaticMarkup(
      <TenantModulesProvider modules={KINE_SET}>
        <TopBar caps={OWNER} userName="Ana Pérez" />
      </TenantModulesProvider>
    );
    expect(html).toMatch(/<nav[^>]*class="[^"]*topNav[^"]*"/);
    expect(html).toMatch(/<button[^>]*aria-haspopup="true"[^>]*hidden=""[^>]*>Más/);
    expect(rule(CSS, ".topLink")).toContain("white-space: nowrap");
    expect(rule(CSS, ".topNav")).toContain("overflow: hidden");
    // < 1280: logo en caja de 40×40 (hallazgo 1), buscador solo ícono y selector más angosto.
    const narrow = blocks(CSS, "(max-width: 1279px)");
    expect(rule(narrow, ".topBrandWide")).toContain("display: none");
    expect(rule(narrow, ".topBrandMark")).toContain("display: inline-flex");
    expect(rule(narrow, ".topSearchText")).toContain("display: none");
  });

  it("[MB2-CHROME11] sidebar flotante en pantallas bajas (≤ 720 px de alto): ítems de 36 px para que entren los 13", () => {
    const short = blocks(blocks(CSS, "(--k-desktop)"), "(max-height: 720px)");
    expect(rule(short, ".navItemCollapsed")).toContain("height: 36px");
  });

  it("[MB2-CHROME12] PageHeader en tablet (natural y forzado): una fila ≤ 56 px y sin eyebrow", () => {
    // Handoff de CHROME aplicado por el integrador de W2: el CSS REAL de `page-header.module.css` por el plugin REAL.
    const PH_FILE = "components/ui/page-header.module.css";
    const ph = strip(postcss([uiTier()]).process(src(PH_FILE), { from: path.join(ROOT, PH_FILE) }).css);
    expect(ph).not.toMatch(/@media \(--k-/);
    for (const [css, p] of [
      [blocks(ph, "(min-width:768px) and (max-width:1023px)"), ""],
      [blocks(ph, "(min-width:1024px)"), `${T} `],
    ] as const) {
      expect(rule(css, `${p}.eyebrow`)).toContain("display: none");
      const root = rule(css, `${p}.root`);
      expect(root).toContain("flex-wrap: nowrap");
      expect(root).toContain("max-height: 56px");
    }
  });

  it("[MB2-E2E1] PageHeader en tablet: el título no cede ante una descripción larga (handoffs DASH + PLAT)", () => {
    // Medido a 768 en W3: «C…» en /caja, «Us…» en Usuarios, «Catálo…» en Catálogo. Con título y descripción en
    // `flex: 0 1 auto` el encogimiento se reparte por base y la descripción en `nowrap` se llevaba todo. Un solo arreglo
    // en la primitiva (reemplaza el local de Caja): el título no encoge y la descripción toma solo lo que sobra.
    const PH_FILE = "components/ui/page-header.module.css";
    const ph = strip(postcss([uiTier()]).process(src(PH_FILE), { from: path.join(ROOT, PH_FILE) }).css);
    for (const [css, p] of [
      [blocks(ph, "(min-width:768px) and (max-width:1023px)"), ""],
      [blocks(ph, "(min-width:1024px)"), `${T} `],
    ] as const) {
      const title = rule(css, `${p}.title`);
      expect(title).toContain("flex: 0 0 auto");
      expect(title).toContain("max-width: 100%");
      expect(title).toContain("text-overflow: ellipsis");
      const desc = rule(css, `${p}.description`);
      expect(desc).toContain("flex: 1 1 0");
      expect(desc).toContain("min-width: 0");
    }
    // El parche local de Caja ya no hace falta (y no debe volver: dos fuentes de verdad para el mismo encabezado).
    expect(src("components/caja/caja.module.css")).not.toMatch(/\.page > header h1/);
  });
});
