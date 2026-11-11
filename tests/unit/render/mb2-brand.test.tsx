import { describe, it, expect, vi, beforeAll } from "vitest";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [MB2-BRAND] C-MB2-BRAND (plan §33 §4.1 + enmienda E5 del brief MB2; D-MB2-8 «el logo del consultorio reemplaza al de
 * la plataforma»). Prototipo aprobado: `design_source/mb2/marca.html`.
 *
 * Render sin jsdom de los componentes REALES del shell (sidebar expandido y contraído, topbar, barra móvil, selector y
 * menú de cuenta) con la marca que publica `TenantBrandProvider`. Se mockea solo lo de afuera: router de Next, server
 * actions (red), `next/dynamic` (corre el mismo loader) y los providers de tiempo real que monta la campana.
 *
 * Lo observable:
 *  - con logo del consultorio no se pinta `KineLogo` (su glifo «Sello C») en sidebar, topbar ni barra móvil;
 *  - sin logo, `KineLogo` como hoy;
 *  - la caja del logo es FIJA (160×32 expandido, 40×40 contraído) con `object-fit: contain` (sin CLS al cargar);
 *  - logo cuadrado (proporción < 2:1) → 32×32 + el nombre del consultorio en texto al lado (E5). La proporción se mide
 *    al cargar (`rememberLogoShape`, la misma función que llama el `onLoad` del `<img>`);
 *  - el selector y el menú de cuenta ya no repiten el logo del consultorio activo (las filas de la lista sí lo llevan);
 *  - R-MB-14: el menú de cuenta es opaco y sus ítems miden ≥ 44 px.
 */
// La campana del topbar arrastra `lib/session` (vía ⌘K/búsqueda), que usa `cache` de React fuera de Next.
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T,>(fn: T) => fn };
});
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
}));
vi.mock("@/lib/preferences", () => ({ updateUserPreferences: async () => ({ ok: true, data: undefined }) }));
vi.mock("@/lib/practitioner-public", () => ({ setPractitionerPublicBooking: async () => ({ ok: true, data: undefined }) }));
vi.mock("@/lib/notifications", () => ({
  listNotifications: async () => ({ rows: [], unread: 0 }),
  markAllNotificationsRead: async () => ({ ok: true }),
  markNotificationRead: async () => ({ ok: true }),
}));
vi.mock("@/components/providers/realtime-provider", () => ({
  RealtimeProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  useRealtime: () => ({ subscribe: () => () => {} }),
}));
const dyn = vi.hoisted(() => ({ pending: [] as Promise<unknown>[] }));
vi.mock("next/dynamic", () => ({
  default: (loader: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
    let Loaded: React.ComponentType<Record<string, unknown>> | null = null;
    dyn.pending.push(loader().then((c) => (Loaded = c)));
    return function Dynamic(props: Record<string, unknown>) {
      return Loaded ? <Loaded {...props} /> : null;
    };
  },
}));

import { Sidebar } from "@/components/layout/sidebar";
import { TopBar } from "@/components/layout/topbar";
import { MobileBar } from "@/components/layout/mobile-bar";
import { TopbarAccountMenu, loadAccountPanel } from "@/components/layout/topbar-account-menu";
import { TenantChoiceProvider, TenantSwitcher } from "@/components/layout/tenant-switcher";
import { TenantBrandProvider, type TenantBrand } from "@/components/layout/tenant-brand-context";
import * as tenantLogoModule from "@/components/layout/tenant-logo";
import { tenantLogoUrl } from "@/lib/tenant-logo";
import type { TenantOption } from "@/lib/tenant-choice";

const { TenantLogo } = tenantLogoModule;
// Llamadas por el módulo (y no destructuradas) para que el `it.fails` previo a la implementación falle en la aserción
// y no al importar.
const mod = tenantLogoModule as unknown as {
  rememberLogoShape?: (src: string, w: number, h: number) => void;
  isSquareLogo?: (w: number, h: number) => boolean;
};

const AT = new Date("2026-11-10T12:00:00.000Z");
const URL_A = tenantLogoUrl("t-a", AT)!;
const URL_SQ = tenantLogoUrl("t-sq", AT)!;
const A: TenantOption = { tenantId: "t-a", name: "Kinesio Palermo", slug: "palermo", role: "OWNER", vertical: "KINESIOLOGY", logoUrl: URL_A };
const B: TenantOption = { tenantId: "t-b", name: "Consultorio Sur", slug: "sur", role: "PRACTITIONER", vertical: "GENERAL", logoUrl: tenantLogoUrl("t-b", AT) };
const fakeSwitch = async () => ({ ok: true as const, data: undefined });
const withLogo: TenantBrand = { name: A.name, logoUrl: URL_A, palette: "sky" };
const noLogo: TenantBrand = { name: A.name, logoUrl: null, palette: "sky" };

function shell(options: TenantOption[], brand: TenantBrand | null, node: ReactNode) {
  const inner = (
    <TenantChoiceProvider options={options} activeTenantId={options[0]?.tenantId ?? null} switchTenant={fakeSwitch}>
      {node}
    </TenantChoiceProvider>
  );
  return renderToStaticMarkup(brand ? <TenantBrandProvider value={brand}>{inner}</TenantBrandProvider> : inner);
}

/** El glifo «Sello C» de `KineLogo` (components/ui/kine-logo.tsx): si está en el HTML, se pintó la marca de la plataforma. */
const KINE_GLYPH = "M30.88 14.17";
const logos = (html: string) => html.match(/<img[^>]*data-tenant-logo[^>]*>/g) ?? [];
const srcOf = (tag: string) => tag.match(/\ssrc="([^"]*)"/)?.[1]?.replace(/&amp;/g, "&") ?? null;
/** La caja de la marca del shell (`data-shell-brand`), con su estilo inline. */
const brandBox = (html: string) => html.match(/<span[^>]*data-shell-brand[^>]*>/)?.[0] ?? "";

beforeAll(async () => {
  // [MB2-ZF1] (ZA-M1) El panel del menú de cuenta baja aparte: sin effects, se espera antes de dibujar el menú abierto.
  await loadAccountPanel();
  await Promise.all(dyn.pending);
});

describe("[MB2-BRAND] el logo del consultorio reemplaza al de la plataforma en el shell", () => {
  it("[MB2-BRAND1] con logo: ni el sidebar (expandido y contraído), ni el topbar, ni la barra móvil pintan KineLogo", () => {
    const cases: [string, ReactNode][] = [
      ["sidebar", <Sidebar key="s" caps={[]} />],
      ["sidebar contraído", <Sidebar key="c" caps={[]} collapsed />],
      ["topbar", <TopBar key="t" userName="Ana Pérez" />],
      ["barra móvil", <MobileBar key="m" userName="Ana Pérez" />],
    ];
    for (const [where, node] of cases) {
      const html = shell([A], withLogo, node);
      expect(html, where).not.toContain(KINE_GLYPH);
      expect(logos(html).map(srcOf), where).toContain(URL_A);
      expect(brandBox(html), where).not.toBe("");
    }
  });

  it("[MB2-BRAND2] sin logo (o sin provider de marca): KineLogo como hoy, sin img del consultorio", () => {
    for (const node of [<Sidebar key="s" caps={[]} />, <Sidebar key="c" caps={[]} collapsed />, <TopBar key="t" userName="Ana" />, <MobileBar key="m" userName="Ana" />]) {
      for (const brand of [noLogo, null]) {
        const html = shell([A], brand, node);
        expect(html).toContain(KINE_GLYPH);
        expect(logos(html)).toEqual([]);
      }
    }
  });

  it("[MB2-BRAND3] caja de tamaño fijo con object-fit contain: 160×32 expandido, 40×40 contraído", () => {
    const wide = brandBox(shell([A], withLogo, <Sidebar caps={[]} />));
    expect(wide).toMatch(/width:160px/);
    expect(wide).toMatch(/height:32px/);
    expect(wide).toMatch(/flex:none/);
    const rail = brandBox(shell([A], withLogo, <Sidebar caps={[]} collapsed />));
    expect(rail).toMatch(/width:40px/);
    expect(rail).toMatch(/height:40px/);
    for (const html of [shell([A], withLogo, <Sidebar caps={[]} />), shell([A], withLogo, <Sidebar caps={[]} collapsed />)]) {
      const [img] = logos(html);
      expect(img).toMatch(/object-fit:contain/);
    }
    // El `<img>` suelto en variante wordmark: mismas medidas que reserva la caja (el alto nunca cambia).
    const solo = renderToStaticMarkup(<TenantLogo src={URL_A} size={32} variant="wordmark" name={A.name} />);
    expect(brandBox(solo)).toMatch(/width:160px;height:32px/);
    // Contraído (riel), el nombre no está escrito: va como alt y title del logo.
    const [railImg] = logos(shell([A], withLogo, <Sidebar caps={[]} collapsed />));
    expect(railImg).toContain(`alt="${A.name}"`);
  });

  it("[MB2-BRAND4] logo cuadrado (< 2:1): 32×32 + el nombre del consultorio en texto; el horizontal, solo el logo", () => {
    expect(mod.isSquareLogo?.(100, 100)).toBe(true);
    expect(mod.isSquareLogo?.(199, 100)).toBe(true);
    expect(mod.isSquareLogo?.(200, 100)).toBe(false);
    expect(mod.isSquareLogo?.(1000, 100)).toBe(false);
    expect(mod.isSquareLogo?.(0, 0)).toBe(false);

    // Lo que hace el onLoad del <img> al medir un logo cuadrado.
    mod.rememberLogoShape!(URL_SQ, 512, 512);
    const sq: TenantBrand = { name: "Kinesio Palermo", logoUrl: URL_SQ, palette: "sky" };
    const html = shell([A], sq, <Sidebar caps={[]} />);
    const box = brandBox(html);
    expect(box).toContain('data-logo-shape="square"');
    // La caja reservada no cambia: sigue 160×32.
    expect(box).toMatch(/width:160px;height:32px/);
    const [img] = logos(html);
    expect(img).toMatch(/width:32px;height:32px/);
    // El nombre ya está escrito al lado: alt vacío para no leerlo dos veces.
    expect(img).toContain('alt=""');
    expect(html).toMatch(/data-shell-brand-name[^>]*>Kinesio Palermo</);

    // Horizontal (o todavía sin medir): solo el logo, con el nombre como alt.
    const wide = shell([A], withLogo, <Sidebar caps={[]} />);
    expect(brandBox(wide)).toContain('data-logo-shape="wide"');
    expect(wide).not.toMatch(/data-shell-brand-name/);
    expect(logos(wide)[0]).toContain(`alt="${A.name}"`);
  });

  it("[MB2-BRAND5] el selector no repite el logo del activo; las filas de la lista conservan el suyo", () => {
    // Un consultorio: el nombre en texto, sin logo al lado (el logo ya está arriba, en la marca del shell).
    expect(logos(shell([A], withLogo, <TenantSwitcher />))).toEqual([]);
    expect(logos(shell([A], withLogo, <TenantSwitcher collapsed />))).toEqual([]);
    // 2+: el botón sin logo (nombre/iniciales); la lista abierta con el logo de cada fila.
    expect(logos(shell([A, B], withLogo, <TenantSwitcher />))).toEqual([]);
    const collapsed = shell([A, B], withLogo, <TenantSwitcher collapsed />);
    expect(logos(collapsed)).toEqual([]);
    expect(collapsed).toMatch(/<span aria-hidden="true">KP<\/span>/);
    const open = shell([A, B], withLogo, <TenantSwitcher defaultOpen />);
    expect(logos(open).map(srcOf)).toEqual([URL_A, B.logoUrl]);
    // En el sidebar entero: un solo logo del activo (el de la marca).
    expect(logos(shell([A, B], withLogo, <Sidebar caps={[]} />)).map(srcOf)).toEqual([URL_A]);
  });

  it("[MB2-BRAND6] el menú de cuenta nombra el consultorio en texto, sin repetir el logo", () => {
    const html = shell([A, B], withLogo, <TopbarAccountMenu name="Ana Pérez" defaultOpen />);
    expect(html).toContain("Kinesio Palermo");
    expect(logos(html)).toEqual([]);
    // En la barra móvil con el menú abierto: un solo logo, el de la marca.
    expect(logos(shell([A, B], withLogo, <MobileBar userName="Ana Pérez" />)).map(srcOf)).toEqual([URL_A]);
  });

  it("[MB2-BRAND7] R-MB-14: el menú de cuenta es opaco (sin vidrio) y sus ítems miden ≥ 44 px", () => {
    const html = shell([A, B], withLogo, <TopbarAccountMenu name="Ana Pérez" defaultOpen />);
    const menu = html.match(/<div[^>]*role="menu"[^>]*>/)?.[0] ?? "";
    expect(menu).not.toBe("");
    expect(menu).not.toMatch(/k-glass/);
    expect(menu).toMatch(/background:var\(--card-bg\)/);
    const items = html.match(/<(a|button)[^>]*role="menuitem"[^>]*>/g) ?? [];
    expect(items.length).toBeGreaterThanOrEqual(3);
    for (const it of items) expect(it).toMatch(/min-height:44px/);
  });
});
