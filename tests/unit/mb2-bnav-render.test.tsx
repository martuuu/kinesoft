import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * [MB2-NAV] Barra inferior y «Más» (C-MB2-NAV, enmendado por E2/E4).
 *
 * - CSS: *fija* = la de hoy (y el respaldo sin atributo); *flotante* = píldora de 60 px, radio 22, máx. 560, centrada,
 *   laterales `max(12px, safe)`, abajo `max(10px, safe-bottom)`, con sombra; *oculta* (`html[data-k-bnav-hidden]`) se
 *   desliza 160 ms `--ease-in` y vuelve en 200 ms `--ease-out` (los tiempos del FAB y del toaster de PRIM); con
 *   reduced motion nunca se ve oculta.
 * - Teclado virtual: el `hidden` de siempre y además `html[data-k-keyboard]` (oculta el FAB, globals.css de PRIM).
 * - «Más» = `Drawer side="bottom"`: hoja con filas `.k-sheet-row` en `.k-sheet-group`; `aria-expanded` en el botón.
 * - El código del autohide va diferido (`import()`), solo en el teléfono y con «Ocultar al scrollear: sí».
 * El efecto en vivo (390 × 844, scroll real) lo mide el E2E de MB2 y el revisor.
 */
const nav = vi.hoisted(() => ({ pathname: "/sala" }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
}));

import { BottomNav, applyKeyboardMark } from "@/components/layout/bottom-nav";
import { MobileNavDrawer } from "@/components/layout/mobile-nav-drawer";
import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import { TenantChoiceProvider } from "@/components/layout/tenant-switcher";
import { TenantBrandProvider } from "@/components/layout/tenant-brand-context";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { capabilitiesFor } from "@/lib/capabilities";
import { modulesFor } from "@/lib/tenant-modules";
import { bottomNavFor, moreNavFor, navFor } from "@/lib/nav";
import type { TenantOption } from "@/lib/tenant-choice";

const ROOT = process.cwd();
const raw = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const CSS = raw("components/layout/bottom-nav.module.css").replace(/\/\*[\s\S]*?\*\//g, "");
const SRC = raw("components/layout/bottom-nav.tsx");
const KINE = modulesFor({ vertical: "KINESIOLOGY", plan: "CLINICA", publicBookingEnabled: false, moduleGrants: [], moduleRevokes: [] });
const OWNER = Array.from(capabilitiesFor("OWNER"));
const SECRETARIA = Array.from(capabilitiesFor("ASSISTANT"));

/** Cuerpo de la PRIMERA regla cuyo selector es exactamente `selector` (dentro de `scope`). */
function rule(scope: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = scope.match(new RegExp(`(?:^|[}\\s,])${esc}\\s*\\{([^}]*)\\}`, "m"));
  if (!m) throw new Error(`falta la regla ${selector}`);
  return m[1].replace(/\s+/g, " ").trim();
}
/** Cuerpo de cada bloque `@media (<query>)` (llaves balanceadas). */
function blocks(query: string): string {
  const out: string[] = [];
  let from = 0;
  for (;;) {
    const at = CSS.indexOf(`@media (${query})`, from);
    if (at < 0) break;
    const open = CSS.indexOf("{", at);
    let depth = 1;
    let i = open + 1;
    while (depth > 0 && i < CSS.length) {
      if (CSS[i] === "{") depth++;
      else if (CSS[i] === "}") depth--;
      i++;
    }
    out.push(CSS.slice(open + 1, i - 1));
    from = i;
  }
  return out.join("\n");
}
const PHONE = () => blocks("max-width: 767px");
/** La etiqueta `<a …>` con ese href (el orden de los atributos lo decide React/next-link: no se asume). */
const linkTag = (html: string, href: string) =>
  Array.from(html.matchAll(/<a [^>]*>/g), (m) => m[0]).find((t) => t.includes(`href="${href}"`)) ?? "";
const isRow = (tag: string) => /class="k-sheet-row[\s"]/.test(tag);

function shell(ui: React.ReactNode, o: { options?: TenantOption[]; switchable?: boolean; publicProfile?: boolean } = {}) {
  return renderToStaticMarkup(
    <TenantModulesProvider modules={Array.from(KINE)}>
      <TenantBrandProvider value={{ name: "Kinesio Palermo", logoUrl: null, palette: "sky" }}>
        <ConfirmProvider>
          <TenantChoiceProvider
            options={o.options ?? []}
            activeTenantId="t-a"
            switchTenant={o.switchable ? async () => ({ ok: true, data: undefined }) : null}
            publicProfile={o.publicProfile}
          >
            {ui}
          </TenantChoiceProvider>
        </ConfirmProvider>
      </TenantBrandProvider>
    </TenantModulesProvider>
  );
}

describe("[MB2-NAV] CSS de la barra: fija y flotante según `html[data-k-bnav]`", () => {
  it("[MB2-NAV20] fija (y sin atributo) = la de hoy: borde de pantalla, 56 + safe-area", () => {
    const bar = rule(PHONE(), ".bar");
    expect(bar).toContain("position: fixed");
    expect(bar).toContain("left: 0");
    expect(bar).toContain("right: 0");
    expect(bar).toContain("bottom: 0");
    expect(bar).toContain("height: calc(56px + env(safe-area-inset-bottom, 0px))");
    expect(bar).toContain("border-radius: 0");
    expect(bar).toContain("z-index: var(--z-bottom-nav, 30)");
  });

  it("[MB2-NAV21] flotante = píldora de 60, radio 22, máx. 560, centrada, laterales max(12, safe), abajo max(10, safe)", () => {
    const f = rule(PHONE(), 'html[data-k-bnav="floating"] .bar');
    expect(f).toContain("height: 60px");
    expect(f).toContain("border-radius: 22px");
    expect(f).toContain("max-width: 560px");
    expect(f).toContain("margin-inline: auto");
    expect(f).toContain("left: max(12px, env(safe-area-inset-left, 0px))");
    expect(f).toContain("right: max(12px, env(safe-area-inset-right, 0px))");
    expect(f).toContain("bottom: max(10px, env(safe-area-inset-bottom, 0px))");
    // Es una tarjeta, no un borde de pantalla: borde en los 4 lados (el del vidrio) y sombra propia.
    expect(f).toMatch(/box-shadow:[^;]*rgba\(15, 30, 51, 0\.16\)/);
    expect(f).not.toContain("border: none");
    // Sigue usando `k-glass-strong` (la clase del markup): el fondo es el mismo vidrio.
    expect(SRC).toMatch(/className=\{`k-glass-strong \$\{styles\.bar\}`\}/);
  });

  it("[MB2-NAV22] oculta: se desliza fuera (160 ms ease-in) y vuelve en 200 ms ease-out, como el FAB y el toaster", () => {
    const phone = PHONE();
    expect(rule(phone, ".bar")).toContain("transition: transform 200ms var(--ease-out)");
    const hidden = rule(phone, "html[data-k-bnav-hidden] .bar");
    expect(hidden).toContain("transform: translateY(calc(100% + 2px))");
    expect(hidden).toContain("transition: transform 160ms var(--ease-in)");
    // La flotante baja además lo que la separa del borde (y su sombra), o asomaría.
    expect(rule(phone, 'html[data-k-bnav="floating"][data-k-bnav-hidden] .bar')).toContain(
      "transform: translateY(calc(100% + max(10px, env(safe-area-inset-bottom, 0px)) + 24px))"
    );
    // Nunca `visibility`/`display`/`opacity` al ocultarse: sigue en el árbol de accesibilidad y el foco la trae.
    expect(hidden).not.toMatch(/visibility|display|opacity/);
    expect(SRC).not.toMatch(/aria-hidden|inert/);
  });

  it("[MB2-NAV23] con reduced motion la barra nunca se ve oculta ni anima", () => {
    const rm = blocks("prefers-reduced-motion: reduce");
    expect(rm).toMatch(/html\[data-k-bnav-hidden\] \.bar[^{]*\{[^}]*transform:\s*none/);
    expect(rule(rm, ".bar")).toContain("transition: none");
  });

  it("[MB2-NAV24] ítems ≥ 48×48 en las dos variantes (44 = área tocable mínima, E4)", () => {
    expect(rule(CSS, ".item")).toMatch(/min-height: 48px/);
    expect(rule(CSS, ".item")).toMatch(/min-width: 48px/);
    // La flotante (60 de alto, 6 de padding) deja 48 de alto útil.
    expect(rule(PHONE(), 'html[data-k-bnav="floating"] .bar')).toContain("padding: 6px");
  });
});

describe("[MB2-NAV] teclado, «Más» y aria-current", () => {
  it("[MB2-NAV25] el teclado pone `html[data-k-keyboard]` (y lo saca); la barra sigue con `hidden`", () => {
    const attrs = new Map<string, string>();
    const root = {
      setAttribute: (n: string, v: string) => void attrs.set(n, v),
      removeAttribute: (n: string) => void attrs.delete(n),
    };
    applyKeyboardMark(root, true);
    expect(attrs.has("data-k-keyboard")).toBe(true);
    applyKeyboardMark(root, false);
    expect(attrs.has("data-k-keyboard")).toBe(false);
    // Lo llama un efecto con el estado del teclado (y lo limpia al desmontar).
    expect(SRC).toMatch(/applyKeyboardMark\(document\.documentElement, keyboardOpen\)/);
    const html = shell(<BottomNav caps={SECRETARIA} isPlatformAdmin={false} defaultKeyboardOpen />);
    expect(html.match(/<nav [^>]*>/)?.[0]).toMatch(/\shidden=""/);
  });

  it("[MB2-NAV26] «Más» abre una hoja inferior: botón con aria-haspopup/aria-expanded y `Drawer side=\"bottom\"`", () => {
    const closed = shell(<BottomNav caps={SECRETARIA} isPlatformAdmin={false} />);
    expect(closed).toMatch(/<button [^>]*aria-haspopup="dialog"[^>]*aria-expanded="false"/);
    expect(closed).not.toContain("k-sheet-panel");
    const open = shell(<BottomNav caps={SECRETARIA} isPlatformAdmin={false} defaultMoreOpen />);
    expect(open).toMatch(/<button [^>]*aria-expanded="true"/);
    // El Drawer es `next/dynamic` (`ssr: false`): en el server no baja. El de la hoja se mira montándolo directo.
    const sheet = shell(<MobileNavDrawer open onClose={() => {}} isPlatformAdmin={false} caps={OWNER} onOpenAppearance={() => {}} />);
    expect(sheet).toMatch(/<aside [^>]*role="dialog"[^>]*aria-label="Más"[^>]*class="[^"]*k-sheet-panel/);
    expect(raw("components/layout/mobile-nav-drawer.tsx")).toMatch(/<Drawer[^>]*side="bottom"/);
  });

  it("[MB2-NAV27] la hoja: filas `.k-sheet-row` en `.k-sheet-group` (secciones, ajustes, cuenta) e «Instalar la app»", () => {
    const opts: TenantOption[] = [
      { tenantId: "t-a", name: "Kinesio Palermo", slug: "kp", role: "OWNER", vertical: "KINESIOLOGY" },
      { tenantId: "t-b", name: "Consultorio Sur", slug: "sur", role: "PRACTITIONER", vertical: "GENERAL" },
    ];
    nav.pathname = "/planes";
    const html = shell(
      <MobileNavDrawer open onClose={() => {}} isPlatformAdmin caps={OWNER} onOpenAppearance={() => {}} userName="Laura Pérez" />,
      { options: opts, switchable: true, publicProfile: true }
    );
    const groups = html.match(/class="k-sheet-group[^"]*"/g) ?? [];
    expect(groups.length).toBeGreaterThanOrEqual(3);
    // Secciones = lo que no está en la barra (Planes, Seguimiento, …) + Plataforma; nada de lo que ya está abajo.
    const more = moreNavFor(KINE, new Set(OWNER));
    expect(more.length).toBeGreaterThan(0);
    for (const it of more) expect(isRow(linkTag(html, it.href)), it.href).toBe(true);
    expect(isRow(linkTag(html, "/plataforma"))).toBe(true);
    expect(linkTag(html, "/agenda")).toBe("");
    // aria-current en la sección activa de la hoja.
    expect(html.match(/<a [^>]*aria-current="page"[^>]*>/g)).toHaveLength(1);
    expect(linkTag(html, "/planes")).toContain('aria-current="page"');
    // Ajustes y cuenta.
    expect(isRow(linkTag(html, "/configuracion"))).toBe(true);
    expect(isRow(linkTag(html, "/configuracion?tab=soporte"))).toBe(true);
    expect(html).toMatch(/<button [^>]*class="k-sheet-row[^"]*"[^>]*>[\s\S]*?Apariencia/);
    // GA SET-2M (D-SET-12): Apariencia es el único hogar de la paleta y de la vista semanal; la bajada lo dice.
    expect(html).toContain("Colores, vista semanal, barra inferior y diseño");
    expect(isRow(linkTag(html, "/elegir-consultorio"))).toBe(true);
    expect(html).toMatch(/Cambiar de consultorio/);
    expect(isRow(linkTag(html, "/cuenta/perfil-publico"))).toBe(true);
    expect(html).toMatch(/<form action="\/api\/auth\/sign-out" method="post"[\s\S]*?<button type="submit" class="k-sheet-row[\s\S]*?Cerrar sesión/);
    // Quién y dónde: el nombre, el rol y el consultorio activo (la marca), arriba de todo.
    expect(html).toContain("Laura Pérez");
    expect(html).toMatch(/Titular · Kinesio Palermo/);
    // «Instalar la app» es la fila de PWA (stub de TIER que PWA completa en W2): se usa por su firma.
    expect(raw("components/layout/mobile-nav-drawer.tsx")).toMatch(/<InstallEntry variant="more" \/>/);
    nav.pathname = "/sala";
  });

  it("[MB2-NAV28] con un solo consultorio no ofrece «Cambiar de consultorio»; la Secretaria no ve «Mi perfil público»", () => {
    const html = shell(
      <MobileNavDrawer open onClose={() => {}} isPlatformAdmin={false} caps={SECRETARIA} onOpenAppearance={() => {}} />,
      { publicProfile: true }
    );
    expect(html).not.toContain("Cambiar de consultorio");
    expect(html).not.toContain("Mi perfil público");
    expect(html).not.toContain('href="/plataforma"');
  });

  it("[MB2-NAV29] aria-current=\"page\" en un solo destino de la barra (subrutas incluidas)", () => {
    for (const [path, href] of [
      ["/sala", "/sala"],
      ["/pacientes/abc", "/pacientes"],
    ] as const) {
      nav.pathname = path;
      const html = shell(<BottomNav caps={SECRETARIA} isPlatformAdmin={false} />);
      expect(html.match(/aria-current="page"/g), path).toHaveLength(1);
      expect(html.match(/<a [^>]*aria-current="page"[^>]*>/)?.[0]).toContain(`href="${href}"`);
    }
    nav.pathname = "/sala";
  });
});

describe("[MB2-NAV] secciones de «Más» y código diferido", () => {
  it("[MB2-NAV30] moreNavFor = navFor − la barra − Configuración (que va en el grupo de ajustes), en el orden de navFor", () => {
    for (const role of ["OWNER", "ASSISTANT", "PRACTITIONER", "BILLING"] as const) {
      const caps = capabilitiesFor(role);
      const bar = bottomNavFor(KINE, caps).flatMap((e) => (e.kind === "link" ? [e.href] : []));
      const more = moreNavFor(KINE, caps).map((it) => it.href);
      const all = navFor(KINE, caps).map((it) => it.href);
      expect(more.some((h) => bar.includes(h)), role).toBe(false);
      expect(more, role).not.toContain("/configuracion");
      expect([...bar, ...more, ...(all.includes("/configuracion") ? ["/configuracion"] : [])].sort(), role).toEqual([...all].sort());
      expect(more, role).toEqual(all.filter((h) => more.includes(h)));
    }
  });

  it("[MB2-NAV31] el autohide baja con `import()` solo en el teléfono con «Ocultar al scrollear» y sin reduced motion", () => {
    expect(SRC).toContain('import("./bottom-nav-autohide")');
    // Solo el tipo (se borra al compilar); ningún import de valor.
    expect(SRC).not.toMatch(/^import (?!type )[^;]*["']\.\/bottom-nav-autohide["']/m);
    expect(SRC).not.toMatch(/^import [^;]*["']@\/lib\/bottom-nav-autohide["']/m);
    expect(SRC).toMatch(/useUiPrefsOptional\(\)/);
    expect(SRC).toMatch(/const autohide = prefs\.hide && tier === "phone" && !reduceMotion/);
    // Vuelve en el cambio de ruta y al cerrar el teclado.
    expect((SRC.match(/ctrlRef\.current\?\.show\(\)/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });
});
