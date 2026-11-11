/**
 * [MB2-PLAT] Plataforma en el celular, el tablet y el escritorio chico (plan §33, C-MB2-T; R-MB-15 y R-MB-29).
 *
 * - R-MB-29: a 360/390 el encabezado se partía en 2 filas y «Cerrar sesión» medía 40×32 → una fila (bajo 640 se van el
 *   rótulo «Plataforma» y «Volver a mi consultorio», que pasa al menú; el chip de soporte va a su propia fila) y
 *   controles tocables en 44.
 * - R-MB-15: en `/plataforma/usuarios` «Estado» quedaba fuera de la tabla cortada a 768 y 1024, y el nombre de cada fila
 *   era un target de ~18 px → cards en tablet (768-1023), columnas que entran a 1024 y nombre tocable en 44.
 *
 * Vitest en `node`: markup real por SSR y el CSS Module real; las reglas de tier (`@media (--k-tablet)`) pasan por el
 * plugin real (`scripts/postcss-ui-tier.cjs`), como `mb2-pac.test.tsx`. Las medidas en vivo (una fila, overflow X,
 * áreas de 44) las tomó la sesión con Playwright sobre un build aislado.
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import postcss from "postcss";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

// Solo la red: las server actions que cuelgan del árbol (Auth-only card → `lib/platform-users`, step-up de 2FA).
vi.mock("@/lib/two-factor", () => ({ getStepUpOptions: async () => ({ ok: false, error: "x" }) }));
vi.mock("@/lib/platform-users", () => ({}));
let pathname = "/plataforma/usuarios";
vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));

import { PlatformShell, PlatformTopBar, type PlatformShellSupport } from "@/components/plataforma/platform-shell";
import { UIProviders } from "@/components/providers/ui-providers";
import { UserList } from "@/components/plataforma/users/user-list";
import { CatalogTabs } from "@/components/plataforma/catalog/catalog-tabs";
import { TenantTabs } from "@/components/plataforma/tenants/tenant-tabs";

const ROOT = join(__dirname, "../../..");
const raw = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const req = createRequire(import.meta.url);
const uiTier = req(req.resolve("./scripts/postcss-ui-tier.cjs", { paths: [ROOT] })) as postcss.PluginCreator<unknown>;
const tiered = (rel: string) => strip(postcss([uiTier()]).process(raw(rel), { from: join(ROOT, rel) }).css);

/** Cuerpos de todos los `@media <query> { … }` (llaves balanceadas), juntos. */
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
/** CSS fuera de cualquier `@media`. */
function outsideMedia(css: string): string {
  let out = "";
  let i = 0;
  while (i < css.length) {
    const at = css.indexOf("@media", i);
    if (at < 0) {
      out += css.slice(i);
      break;
    }
    out += css.slice(i, at);
    let j = css.indexOf("{", at) + 1;
    let depth = 1;
    while (depth > 0 && j < css.length) {
      if (css[j] === "{") depth++;
      else if (css[j] === "}") depth--;
      j++;
    }
    i = j;
  }
  return out;
}
/** Cuerpo de la primera regla cuyo selector (o lista) incluye `selector` exacto. */
function rule(scope: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = scope.match(new RegExp(`(?:^|[}\\s,])${esc}\\s*(?:,[^{}]*)?\\{([^}]*)\\}`, "m"));
  if (!m) throw new Error(`falta la regla ${selector}`);
  return m[1].replace(/\s+/g, " ").trim();
}
/** Área tocable de 44 centrada: los cuatro lados con `min(0px, calc(50% - 22px))`. */
const HIT44 = /top: min\(0px, calc\(50% - 22px\)\);.*bottom: min\(0px, calc\(50% - 22px\)\);.*left: min\(0px, calc\(50% - 22px\)\);.*right: min\(0px, calc\(50% - 22px\)\)/;

const TABLET_NATURAL = "(min-width:768px) and (max-width:1023px)";

function topBar(p: { hasHome: boolean; support?: PlatformShellSupport }): string {
  return renderToStaticMarkup(
    <PlatformTopBar
      name="Marta Admin"
      email="admin@kinesoft.app"
      hasHome={p.hasHome}
      support={p.support ?? null}
      endSupportAction={async () => ({ ok: true as const, data: { redirectTo: "/plataforma" } })}
    />
  );
}
/** Clases (sin hash) del primer elemento que matchea `re` (el `class="…"` va en el match). */
function classesOf(html: string, re: RegExp): string[] {
  const m = re.exec(html);
  if (!m) throw new Error(`no está ${re}`);
  const cls = /class="([^"]*)"/.exec(m[0]);
  return (cls?.[1] ?? "").split(/\s+/).map((c) => c.replace(/^_([A-Za-z0-9]+)_.*$/, "$1"));
}

describe("[MB2-PLAT] R-MB-29: el encabezado de Plataforma en una fila y con áreas de 44", () => {
  const CSS = tiered("components/plataforma/platform-shell.module.css");
  const PHONE = blocks(CSS, "(max-width: 640px)");

  it("[MB2-PLAT1] bajo 640 se van el rótulo y «Volver a mi consultorio», y el chip de soporte baja a su fila", () => {
    expect(rule(PHONE, ".label")).toMatch(/display: none/);
    // [MB2-ZF2] fila 53: clase duplicada (0,2,0): el `display: none` le gana a `.k-btn` sin depender del orden de carga.
    expect(rule(PHONE, ".homeLink.homeLink")).toMatch(/display: none/);
    const chip = rule(PHONE, ".chip");
    expect(chip).toMatch(/order: 10/);
    expect(chip).toMatch(/flex-basis: 100%/);
    // Arriba de 640 la fila es la de siempre: nada fuera de la media query esconde el rótulo ni el link.
    const base = outsideMedia(CSS);
    expect(rule(base, ".label")).not.toMatch(/display: none/);
    expect(base).not.toMatch(/\.homeLink\s*\{/);
  });

  it("[MB2-PLAT2] el área tocable de 44 vale en TODOS los anchos (Plataforma no tiene modo tablet forzado)", () => {
    const HIT = strip(raw("components/plataforma/hit.module.css"));
    expect(HIT).not.toMatch(/@media/);
    expect(rule(HIT, ".hit")).toMatch(/position: relative/);
    expect(rule(HIT, ".hit::after")).toMatch(HIT44);
    // Los `.k-btn` del contenido (main del shell) también: la base global mide 40-42.
    expect(rule(HIT, ".scope :global(.k-btn)::after")).toMatch(HIT44);
    // [MB2-ZF2] fila 53: el `position` con especificidad 0 (`:where`), así no pisa a una clase que posicione su botón.
    expect(rule(HIT, ":where(.scope :global(.k-btn))")).toMatch(/position: relative/);
    expect(HIT).not.toMatch(/(^|\})\s*\.scope :global\(\.k-btn\)\s*\{/);
    // Y `.pill` le gana a la base `.k-btn` (que también fija `padding`) por especificidad, no por orden de carga.
    expect(rule(outsideMedia(CSS), ".pill.pill")).toMatch(/padding: 8px 14px/);
    expect(rule(outsideMedia(CSS), ".bar :global(.k-plat-menu-btn)::after")).toMatch(HIT44);
    // Sin breakpoints crudos 1023/1024 (E7) en el módulo.
    expect(raw("components/plataforma/platform-shell.module.css")).not.toMatch(/10(23|24)px/);
  });

  it("[MB2-PLAT3] el markup: «Seguridad», salir, «Volver» e «Ir al consultorio» llevan el área; «Volver» se esconde bajo 640", () => {
    const html = topBar({ hasHome: true });
    const shellHtml = renderToStaticMarkup(
      <UIProviders>
        <PlatformShell name="M" email="m@x.com" hasHome={false} support={null} endSupportAction={null}>
          <p>c</p>
        </PlatformShell>
      </UIProviders>
    );
    expect(classesOf(shellHtml, /<main[^>]*>/)).toEqual(expect.arrayContaining(["k-plat-main", "scope"]));
    expect(classesOf(html, /<header[^>]*>/)).toEqual(expect.arrayContaining(["k-glass", "bar"]));
    expect(classesOf(html, /<span class="[^"]*"[^>]*>Plataforma<\/span>/)).toContain("label");
    expect(classesOf(html, /<a href="\/cuenta\/seguridad"[^>]*>/)).toEqual(expect.arrayContaining(["k-btn", "hit"]));
    expect(classesOf(html, /<button type="submit"[^>]*aria-label="Cerrar sesión"[^>]*>/)).toContain("hit");
    expect(classesOf(html, /<a [^>]*href="\/dashboard"[^>]*>Volver a mi consultorio/)).toEqual(expect.arrayContaining(["hit", "homeLink"]));
    // El botón de menú conserva su clase global EXACTA (globals.css maneja su display; lo fija [BO3-A]).
    expect(html).toMatch(/<button type="button" class="k-plat-menu-btn"[^>]*aria-label="Abrir menú de Plataforma"/);

    const support = topBar({ hasHome: true, support: { tenantName: "Kine Centro" } });
    expect(classesOf(support, /<div[^>]*data-testid="support-chip"[^>]*>/)).toContain("chip");
    expect(classesOf(support, /<a [^>]*href="\/dashboard"[^>]*>Ir al consultorio/)).toContain("hit");
    expect(classesOf(support, /<button[^>]*>Salir de soporte/)).toContain("hit");
    expect(support).not.toContain("Volver a mi consultorio");
  });

  it("[MB2-PLAT4] el menú (Drawer) ofrece «Volver a mi consultorio» con consultorio propio y sin soporte; los links del nav a 44", () => {
    const shell = (hasHome: boolean, support: PlatformShellSupport = null) =>
      renderToStaticMarkup(
        <UIProviders>
          <PlatformShell name="Marta Admin" email="admin@kinesoft.app" hasHome={hasHome} support={support} endSupportAction={null}>
            <p>contenido</p>
          </PlatformShell>
        </UIProviders>
      );
    // El Drawer cerrado no se monta: el link del menú existe en el componente, se prueba por el CSS y por la fuente.
    const src = raw("components/plataforma/platform-shell.tsx");
    expect(src).toMatch(/\{hasHome && !support && <PlatformHomeLink onNavigate=\{\(\) => setMenuOpen\(false\)\} \/>\}/);
    expect(rule(outsideMedia(CSS), ".drawerHome")).toMatch(/min-height: 44px/);
    // Links del sidebar (y del menú): 44 de alto.
    const html = shell(false);
    // Todos los links a /plataforma del shell: los 14 del nav y el logo del sidebar (medía 36).
    const links = [...html.matchAll(/<a [^>]*style="([^"]*)" href="\/plataforma[^"]*"/g)].map((m) => m[1]);
    expect(links.length).toBeGreaterThanOrEqual(15);
    for (const st of links) expect(st).toContain("min-height:44px");
  });
});

describe("[MB2-PLAT] R-MB-15: Plataforma › Usuarios en cards en tablet; la tabla entra a 1024", () => {
  const CSS = tiered("components/plataforma/responsive-table.module.css");
  const row = (over: Record<string, unknown> = {}) => ({
    id: "u1",
    email: "ana@x.com",
    fullName: "Ana Pérez",
    kind: "team",
    membershipCount: 1,
    portalLinkCount: 0,
    isPlatformAdmin: false,
    disabled: false,
    tenants: [],
    ...over,
  });
  const list = () =>
    renderToStaticMarkup(
      <UserList
        page={{ rows: [row(), row({ id: "u2", fullName: "Bo", disabled: true })], total: 120, page: 1, pageSize: 50, authOnly: null } as never}
        query={{ q: "", kind: "all", page: 1 } as never}
      />
    );

  it("[MB2-PLAT5] 768-1023: encabezado oculto, usuario a lo ancho y las 4 celdas con su rótulo; solo la tabla de usuarios", () => {
    const tab = blocks(CSS, TABLET_NATURAL);
    expect(rule(tab, ".cardsTablet .head")).toMatch(/display: none/);
    expect(rule(tab, ".cardsTablet .inner")).toMatch(/min-width: 0/);
    expect(rule(tab, ".cardsTablet")).toMatch(/overflow-x: visible/);
    expect(rule(tab, ".cardsTablet .row")).toMatch(/grid-template-columns: repeat\(4, minmax\(0, 1fr\)\)/);
    expect(rule(tab, ".cardsTablet .row > :first-child")).toMatch(/grid-column: 1 \/ -1/);
    expect(rule(tab, ".cardsTablet .row > [data-label]::before")).toMatch(/content: attr\(data-label\)/);
    // Escritorio (fuera de media): la tabla de siempre.
    expect(rule(outsideMedia(CSS), ".head")).toMatch(/grid-template-columns: var\(--pt-cols\)/);

    const html = list();
    expect(classesOf(html, /<div class="[^"]*_scroller_[^"]*"[^>]*>/)).toEqual(expect.arrayContaining(["scroller", "cardsTablet"]));
    for (const l of ["Tipo", "Consultorios", "Plataforma", "Estado"]) expect(html.match(new RegExp(`data-label="${l}"`, "g"))).toHaveLength(2);
  });

  it("[MB2-PLAT6] escritorio: el mínimo de la tabla entra a 1024 con el sidebar (≤ 733 px útiles), así «Estado» se ve", () => {
    const html = list();
    const minW = Number(/--pt-min-w:(\d+)px/.exec(html)![1]);
    // 1024 − 17 (scroll de Windows) − 246 (sidebar + margen) − 28 (padding del main) = 733.
    expect(minW).toBeLessThanOrEqual(733);
    const cols = /--pt-cols:([^;"]+)/.exec(html)![1];
    const mins = [...cols.matchAll(/(?:minmax\()?(\d+)px/g)].map((m) => Number(m[1]));
    expect(mins).toHaveLength(5);
    // El mínimo declarado cuadra con las columnas: suma + 4 gaps de 12 + padding 32.
    expect(mins.reduce((a, b) => a + b, 0) + 4 * 12 + 32).toBe(minW);
  });

  it("[MB2-PLAT7] el nombre de cada fila y la paginación se tocan en 44 en todos los anchos (sin cambiar lo que se ve)", () => {
    const base = outsideMedia(CSS);
    expect(base).toMatch(/\.hitLink\s*\{[^}]*display: inline-block/);
    expect(rule(base, ".chip::after")).toMatch(HIT44);
    expect(base).toMatch(/\.chip,\s*\.hitLink\s*\{\s*position: relative/);
    const html = list();
    const names = [...html.matchAll(/<a [^>]*href="\/plataforma\/usuarios\/u\d"[^>]*>/g)].map((m) => classesOf(m[0], /<a[^>]*>/));
    expect(names).toHaveLength(2);
    for (const c of names) expect(c).toContain("hitLink");
    expect(classesOf(html, /<a [^>]*href="[^"]*page=2[^"]*"[^>]*>/)).toContain("chip");
    // Filtros a 44 también desde 768 (bajo 768 ya lo daba MB-1f).
    expect(blocks(CSS, "(min-width: 768px)")).toMatch(/\.tapScope :is\(button, select, input[^)]*\)[^{]*\{\s*min-height: 44px/);
  });
});

describe("[MB2-PLAT] el resto de /plataforma/*: targets de 44 (área) a 360, 768 y 1024", () => {
  it("[MB2-PLAT8] pestañas del catálogo y del consultorio: 40 visibles + área de 44 (medían 35 y, con gap 4, se pisaban)", () => {
    for (const html of [renderToStaticMarkup(<CatalogTabs />), renderToStaticMarkup(<TenantTabs tenantId="t-1" />)]) {
      const tabs = [...html.matchAll(/<a [^>]*>/g)].map((m) => m[0]);
      expect(tabs.length).toBeGreaterThanOrEqual(5);
      for (const t of tabs) {
        expect(classesOf(t, /<a[^>]*>/)).toContain("hit");
        expect(t).toContain("min-height:40px");
      }
    }
  });

  it("[MB2-PLAT9] los componentes que tenían targets chicos llevan el área (la medida en vivo la tomó la sesión)", () => {
    // Fuente real: cada uno usa `h.hit` / `table.hitLink` donde R-MB y la medida de MB2-PLAT encontraron < 44.
    const uses: Record<string, RegExp[]> = {
      "components/plataforma/tag-admin-panel.tsx": [/onClick=\{onEdit\} className=\{h\.hit\}/, /aria-busy=\{pending \|\| undefined\}\s*className=\{h\.hit\}/],
      "components/plataforma/tenants/tenant-header.tsx": [/href="\/plataforma\/consultorios" className=\{h\.hit\}/],
      "components/plataforma/users/user-detail.tsx": [/href=\{USERS_PATH\} className=\{h\.hit\}/],
      "components/plataforma/health/health-board.tsx": [/href=\{action\.href\}\s+className=\{h\.hit\}/],
      "components/plataforma/tenants/tenant-overview.tsx": [/href=\{tenantHref\(t\.id\)\} className=\{h\.hit\}[\s\S]*href=\{tenantHref\(t\.id\)\} className=\{h\.hit\}/],
      "components/plataforma/directory/directory-lists.tsx": [/className=\{h\.hit\}\s*style=\{\{\s*textDecoration: "none",\s*display: "inline-flex",\s*alignItems: "center",\s*minHeight: 40/],
      "components/plataforma/audit/audit-view.tsx": [/className=\{table\.hitLink\}/, /minHeight: 32/],
      "components/plataforma/tenants/tenant-list.tsx": [/className=\{table\.hitLink\}/],
      "components/plataforma/tenants/tenant-detail.tsx": [/className=\{h\.hit\}\s*style=\{\{ \.\.\.linkStyle, justifySelf: "start" \}\}/, /actividad"\)\}\s+className=\{h\.hit\}/],
      "components/plataforma/billing/accounts-list.tsx": [/className=\{table\.hitLink\}/],
    };
    for (const [file, res] of Object.entries(uses)) for (const re of res) expect(raw(file), file).toMatch(re);
    // Auditoría: entre links de la celda «Consultorio / usuario» hay ≥ 12 px (las áreas de 44 sobre 32 crecen 6 por lado).
    const audit = raw("components/plataforma/audit/audit-view.tsx");
    expect(audit).toMatch(/columnGap: 16, rowGap: 12/);
    expect((audit.match(/alignItems: "center", gap: 12/g) ?? []).length).toBe(2);
  });
});
