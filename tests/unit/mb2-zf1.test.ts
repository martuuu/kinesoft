/**
 * [MB2-ZF1] Fixer del cierre de MB2 (wip-20/mb2-z-findings.md): lo que se prueba sin render.
 *
 * - ZB-A1 (fila 9): «Más» del riel de tablet. `navFit` (pura, la misma del «Más ▾» de la barra superior) y
 *   `measureRailFit` (la medición real del riel, con una `<nav>` falsa): qué entra, qué se muda y que la medición deja la
 *   lista como estaba.
 * - ZA-M3: la campana del riel va en el orden del DOM (sin `order:` en el CSS).
 * - ZA-M1: la campana con su propio CSS Module; el panel del menú de cuenta fuera del first load.
 * - ZB-M1: el autohide ignora el scroll que hace la app (`scrollIntoViewQuietly`).
 * - ZB-B1, ZB-M2, ZB-M4, ZB-M5, ZA-M2: el CSS REAL pasado por el plugin REAL de tier (`scripts/postcss-ui-tier.cjs`).
 */
import { createRequire } from "node:module";
import path from "node:path";
import { readFileSync } from "node:fs";
import postcss from "postcss";
import { describe, expect, it, vi } from "vitest";

// sidebar.tsx / topbar.tsx son módulos cliente: la campana del topbar trae las server actions de notificaciones.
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

import { navFit } from "@/lib/nav";
import { AUTO_SCROLL_ATTR, scrollIntoViewQuietly } from "@/lib/bottom-nav-autohide";
import { attachBottomNavAutohide, type AutohideEnv } from "@/components/layout/bottom-nav-autohide";
import { RAIL_MEASURE_ATTR, measureRailFit, type RailNavLike } from "@/components/layout/sidebar";
import { topbarFit } from "@/components/layout/topbar";

const ROOT = path.resolve(__dirname, "../..");
const src = (f: string) => readFileSync(path.join(ROOT, f), "utf8");
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const code = (f: string) => src(f).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
const uiTier = createRequire(import.meta.url)(
  createRequire(import.meta.url).resolve("./scripts/postcss-ui-tier.cjs", { paths: [ROOT] })
) as postcss.PluginCreator<unknown>;
/** El CSS tal como sale del plugin de tier (el que llega al navegador). */
const compiled = (f: string) => strip(postcss([uiTier()]).process(src(f), { from: path.join(ROOT, f) }).css);

/** Cuerpos de todos los `@media <query> { … }` (llaves balanceadas). */
function blocks(css: string, query: string): string {
  const out: string[] = [];
  let from = 0;
  for (;;) {
    const at = css.indexOf(`@media ${query}`, from);
    if (at < 0) break;
    const open = css.indexOf("{", at);
    let depth = 1;
    let i = open + 1;
    while (depth > 0 && i < css.length) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}") depth--;
      i++;
    }
    out.push(css.slice(open + 1, i - 1));
    from = i;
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
const NATURAL = "(min-width:768px) and (max-width:1023px)";
const FORCED = "(min-width:1024px)";
const T = ':where(html[data-ui-tier="tablet"])';

/** `<nav>` falsa del riel: altos por ítem y qué atributos tenía puestos cuando se leyeron. */
function fakeNav(clientHeight: number, heights: number[]) {
  const attrs = new Set<string>();
  const seenWhileMeasuring: boolean[] = [];
  const nav: RailNavLike = {
    clientHeight,
    setAttribute: (n) => void attrs.add(n),
    removeAttribute: (n) => void attrs.delete(n),
    querySelectorAll: (sel) => {
      expect(sel).toBe("[data-rail-item]");
      seenWhileMeasuring.push(attrs.has(RAIL_MEASURE_ATTR));
      return heights.map((h) => ({ offsetHeight: h }));
    },
  };
  return { nav, attrs, seenWhileMeasuring };
}

describe("[MB2-ZF1] ZB-A1 · «Más» al pie del riel de tablet (hallazgo 9)", () => {
  it("[MB2-ZF1-1] navFit: todo si entra; si no, las primeras dejando lugar a «Más»; topbarFit es la misma", () => {
    expect(navFit([46, 46, 46], 142, 2, 46)).toBe(3);
    // Las tres suman 142 y no entran en 141: «Más» (46) + 2 + 46 = 94 entra, + 2 + 46 = 142 ya no → 1 + «Más».
    expect(navFit([46, 46, 46], 141, 2, 46)).toBe(1);
    expect(navFit([46, 46, 46], 20, 2, 46)).toBe(0);
    expect(topbarFit([80, 90, 100], 260, 4, 70)).toBe(navFit([80, 90, 100], 260, 4, 70));
  });

  it("[MB2-ZF1-2] measureRailFit: Titular de Kinesiología (10 secciones, «Terapia Manual» en dos líneas) a 1024×625 y 695", () => {
    // Altos medidos en el riel (MB2-CHROME): ítems de 46, «Terapia Manual» de 58 por el rótulo en dos líneas; gap 2.
    const kine = [46, 46, 46, 46, 46, 46, 46, 58, 46, 46];
    // 625: lo que queda para la lista con logo, Configuración, ⌘K, campana y avatar (~360 px) → 6 + «Más».
    const a = fakeNav(360, kine);
    expect(measureRailFit(a.nav, 2)).toBe(6);
    // Mientras mide, las cortadas se vuelven a ver (`data-rail-measure`); al terminar el atributo no queda.
    expect(a.seenWhileMeasuring).toEqual([true]);
    expect(a.attrs.has(RAIL_MEASURE_ATTR)).toBe(false);
    // 695: 70 px más → 7 + «Más».
    expect(measureRailFit(fakeNav(430, kine).nav, 2)).toBe(7);
    // Todo entra (escritorio alto en tablet forzado): null = sin «Más».
    expect(measureRailFit(fakeNav(600, kine).nav, 2)).toBeNull();
    // Riel oculto (escritorio, celular): no mide.
    const hidden = fakeNav(0, kine);
    expect(measureRailFit(hidden.nav, 2)).toBeNull();
    expect(hidden.seenWhileMeasuring).toEqual([]);
  });

  it("[MB2-ZF1-3] CSS: `.railCut` se esconde SOLO en el riel (natural y forzado) y vuelve mientras se mide", () => {
    const css = compiled("components/layout/shell.module.css");
    for (const [scope, p] of [
      [blocks(css, NATURAL), ""],
      [blocks(css, FORCED), `${T} `],
    ] as const) {
      expect(rule(scope, `${p}.sidebar .navList:not([data-rail-measure]) .railCut`)).toContain("display: none");
      expect(rule(scope, `${p}.sidebar .navList [data-rail-more]`)).toContain("display: flex");
    }
    // Fuera del tier tablet no hay regla que corte: en escritorio se ven todas.
    const outside = css.replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "");
    expect(outside).not.toMatch(/\.railCut/);
  });
});

describe("[MB2-ZF1] ZA-M3 · orden de tabulación del riel = orden visual", () => {
  it("[MB2-ZF1-4] sin `order:` en el riel: la campana del pie es otra (`railBell`) y la de arriba lleva `railHide`", () => {
    const raw = strip(src("components/layout/shell.module.css"));
    expect(raw).not.toMatch(/\border\s*:/);
    const css = compiled("components/layout/shell.module.css");
    expect(rule(blocks(css, NATURAL), ".sidebar .railBell")).toContain("flex: none");
    const sb = code("components/layout/sidebar.tsx");
    // En el <aside>: ⌘K, campana y cuenta, en ese orden y después del `SidebarBody` (que trae las secciones).
    const order = ["<SidebarBody", "styles.railSearch", "styles.railBell", "styles.railAccount"].map((s) => sb.indexOf(s));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((x, y) => x - y)).toEqual(order);
    expect(sb).toMatch(/styles\.bellSlot, collapsed && styles\.bellSlotCollapsed, styles\.railHide/);
  });
});

describe("[MB2-ZF1] ZA-M1 · bundle de /agenda (filas 26/46/51)", () => {
  it("[MB2-ZF1-5] la campana importa su propio CSS Module (no el del tablero) con los 44 de celular y de tablet", () => {
    const bell = code("components/dashboard/notifications-bell.tsx");
    expect(bell).not.toMatch(/dashboard\.module\.css/);
    expect(bell).toMatch(/import bell from "\.\/notifications-bell\.module\.css"/);
    expect(bell).toMatch(/className=\{`k-glass \$\{bell\.tap\} k-hit44`\}/);
    const css = compiled("components/dashboard/notifications-bell.module.css");
    expect(rule(blocks(css, "(max-width: 767px)"), ".tap")).toMatch(/min-width: 44px; min-height: 44px/);
    expect(rule(blocks(css, NATURAL), ".tap")).toMatch(/min-height: 44px/);
    expect(rule(blocks(css, FORCED), `${T} .tap`)).toMatch(/min-height: 44px/);
  });

  it("[MB2-ZF1-6] el menú de cuenta no importa estático su panel, «Instalar la app» ni el switch del turnero", () => {
    const menu = code("components/layout/topbar-account-menu.tsx");
    expect(menu).not.toMatch(/^import[^;]*topbar-account-menu-panel/m);
    expect(menu).not.toMatch(/^import[^;]*install-entry/m);
    expect(menu).not.toMatch(/^import[^;]*public-booking-switch/m);
    expect(menu).toMatch(/import\("\.\/topbar-account-menu-panel"\)/);
    // El panel sí los trae (baja entero al abrir).
    const panel = code("components/layout/topbar-account-menu-panel.tsx");
    expect(panel).toMatch(/from "\.\/install-entry"/);
    // GA SET-2M (D-SET-8): el switch del turnero salió del menú (su hogar es Mi agenda); queda el enlace con el estado.
    expect(panel).not.toContain("public-booking-switch");
    expect(panel).toMatch(/from "\.\/own-turnero-item"/);
  });
});

describe("[MB2-ZF1] ZB-M1 · el autohide ignora el scroll de la app", () => {
  class FakeRoot {
    attrs = new Map<string, string>();
    setAttribute(n: string, v: string) {
      this.attrs.set(n, v);
    }
    removeAttribute(n: string) {
      this.attrs.delete(n);
    }
    hasAttribute(n: string) {
      return this.attrs.has(n);
    }
  }
  function setup() {
    const root = new FakeRoot();
    const page = { scrollTop: 0, scrollLeft: 0, clientHeight: 700, scrollHeight: 4000, closest: () => null };
    const doc = Object.assign(new EventTarget(), { documentElement: root, scrollingElement: page });
    const ctrl = attachBottomNavAutohide({
      doc,
      win: { innerHeight: 700 },
      nav: new EventTarget(),
      reducedMotion: () => false,
    } as unknown as AutohideEnv);
    const scrollTo = (y: number) => {
      page.scrollTop = y;
      const ev = new Event("scroll");
      Object.defineProperty(ev, "target", { value: doc });
      doc.dispatchEvent(ev);
    };
    return { root, page, ctrl, scrollTo };
  }

  it("[MB2-ZF1-7] scrollIntoViewQuietly: marca el <html>, salta sin animación y desmarca dos cuadros después", () => {
    const root = new FakeRoot();
    const frames: Array<() => void> = [];
    let got: ScrollIntoViewOptions | undefined;
    scrollIntoViewQuietly({ scrollIntoView: (o) => void (got = o) }, { block: "start" }, { root, raf: (cb) => frames.push(cb) });
    expect(got).toEqual({ block: "start", behavior: "instant" });
    expect(root.hasAttribute(AUTO_SCROLL_ATTR)).toBe(true);
    frames.shift()!();
    expect(root.hasAttribute(AUTO_SCROLL_ATTR)).toBe(true);
    frames.shift()!();
    expect(root.hasAttribute(AUTO_SCROLL_ATTR)).toBe(false);
  });

  it("[MB2-ZF1-8] un salto de la app (198 px, la Semana a 390) no oculta la barra; el scroll siguiente cuenta desde ahí", () => {
    const t = setup();
    t.scrollTo(10);
    t.root.setAttribute(AUTO_SCROLL_ATTR, "");
    t.scrollTo(198);
    expect(t.root.hasAttribute("data-k-bnav-hidden")).toBe(false);
    t.root.removeAttribute(AUTO_SCROLL_ATTR);
    // 20 px del usuario desde 198 no llegan a los 24: si el salto hubiera contado, ya estaría oculta.
    t.scrollTo(218);
    expect(t.root.hasAttribute("data-k-bnav-hidden")).toBe(false);
    t.scrollTo(240);
    expect(t.root.hasAttribute("data-k-bnav-hidden")).toBe(true);
    t.ctrl.dispose();
  });

  it("[MB2-ZF1-9] la Semana del celular no scrollea al cargar, sin matchMedia: tier del contexto y salto silencioso", () => {
    const wl = code("components/agenda/views/week-day-list.tsx");
    expect(wl).not.toMatch(/matchMedia/);
    expect(wl).toMatch(/useUiTier\(\) === "phone"/);
    expect(wl).not.toMatch(/\.scrollIntoView\(/);
    expect(wl).toMatch(/scrollIntoViewQuietly\(anchorRef\.current/);
    // El primer ancla (el de la carga) se anota y no mueve nada.
    expect(wl).toMatch(/if \(lastAnchor\.current === anchorDayKey\) return;/);
  });
});

describe("[MB2-ZF1] CSS de agenda, Recepción y FAB (plugin real)", () => {
  it("[MB2-ZF1-10] ZB-B1: el FAB se oculta con un diálogo modal abierto (`visibility`, no `display`)", () => {
    const css = compiled("app/globals.css");
    expect(rule(css, 'html:has([aria-modal="true"]) .k-fab')).toContain("visibility: hidden");
  });

  it("[MB2-ZF1-11] ZB-M4: Lista bajo 480, el servicio en su línea y monto + tags en la 3.ª, a la izquierda", () => {
    const css = compiled("components/agenda/views/views.module.css");
    const narrow = rule(blocks(css, "(max-width: 479px)"), ".listRow");
    expect(narrow).toMatch(/grid-template-areas: "hour patient patient" ". service service" ". copago status"/);
    expect(rule(blocks(css, "(max-width: 479px)"), ".cellStatus")).toMatch(/flex-direction: row !important/);
  });

  it("[MB2-ZF1-12] ZB-M5: sin link a /sala bajo 768; sin él en la vista, los chips ocupan la fila entera", () => {
    const rc = compiled("components/agenda/reception/reception.module.css");
    expect(rule(blocks(rc, "(max-width: 767px)"), ".root :global(.rcp-head)")).toContain("display: none");
    expect(rule(rc, ".root:not(:has(> :global(.rcp-head))) :global(.rcp-filters)")).toContain("grid-column: 1 / -1");
    const tb = compiled("components/agenda/agenda-toolbar.module.css");
    expect(blocks(tb, "(max-width: 767px)")).toMatch(/\.deskSlot,[\s\S]*?\{\s*display: none;/);
  });

  it("[MB2-ZF1-13] ZB-M2: la frase de la tira se esconde bajo 768 en la hoja; ZA-M2: rayado en el día bloqueado", () => {
    const vo = compiled("components/agenda/view-options-panel.module.css");
    expect(rule(blocks(vo, "(max-width: 767px)"), ".tiraNote")).toContain("display: none");
    const sh = compiled("components/agenda/agenda-toolbar-sheets.module.css");
    expect(rule(sh, ".calDay[data-lock]")).toContain("repeating-linear-gradient(135deg");
    // ZA-B2: el estado de la fila va por `aria-pressed`, no `aria-checked`.
    expect(sh).toMatch(/\.row\[aria-pressed="true"\]/);
    expect(sh).not.toMatch(/aria-checked/);
  });
});
