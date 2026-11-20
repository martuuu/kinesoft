import { describe, it, expect, vi, beforeAll } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [CF3-BRL] Logo del consultorio dentro de la app (pedido de Martin del 05-nov: un profesional con el mismo email en
 * varios consultorios tiene que ver de un vistazo en cuál está).
 *
 * Render sin jsdom de los componentes REALES (sidebar, selector y su lista, barra móvil, menú de cuenta,
 * `/elegir-consultorio`) con la marca que publica `TenantBrandProvider` y las opciones de `TenantChoiceProvider`. Se
 * mockea solo lo de afuera: router de Next, server actions (red), `next/dynamic` (corre el mismo loader) y, para la
 * página, la foto de acceso (cookie + base). La URL del logo la arma el helper puro real (`tenantLogoUrl`).
 *
 * Lo observable: el `<img>` con la URL del consultorio, tamaño fijo (sin salto de layout), `alt` vacío donde el nombre
 * ya está escrito y con el nombre donde no; sin logo, lo de hoy (iniciales / nombre / wordmark).
 */
// GA LOAD-PUB: el botón de la server action es una isla con `useFormStatus` (el react-dom de node_modules es el 18
// estable y no lo trae; en la app lo da el React canary de Next).
vi.mock("react-dom", async (orig) => ({
  ...(await orig<typeof import("react-dom")>()),
  useFormStatus: () => ({ pending: false, data: null, method: null, action: null }),
}));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T,>(fn: T) => fn };
});
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));
vi.mock("@/lib/preferences", () => ({ updateUserPreferences: async () => ({ ok: true, data: undefined }) }));
vi.mock("@/lib/practitioner-public", () => ({ setPractitionerPublicBooking: async () => ({ ok: true, data: undefined }) }));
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
const h = vi.hoisted(() => ({
  snapshot: null as unknown,
  choice: { options: [] as unknown[], activeTenantId: null as string | null, needsChoice: true },
}));
vi.mock("@/lib/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/session")>();
  return { ...actual, getAccessSnapshot: vi.fn(async () => h.snapshot) };
});
vi.mock("@/lib/tenant-choice", () => ({
  getTenantChoiceState: vi.fn(async () => h.choice),
  safeChoiceNext: (raw: string | null) => raw ?? "/dashboard",
}));
vi.mock("@/app/elegir-consultorio/choose-action", () => ({ chooseTenantAction: async () => undefined }));

import { Sidebar } from "@/components/layout/sidebar";
import { MobileBar } from "@/components/layout/mobile-bar";
import { TopbarAccountMenu, loadAccountPanel } from "@/components/layout/topbar-account-menu";
import { TenantChoiceProvider, TenantSwitcher } from "@/components/layout/tenant-switcher";
import { DEFAULT_TENANT_BRAND, TenantBrandProvider, useTenantBrand, type TenantBrand } from "@/components/layout/tenant-brand-context";
import { isTenantIdShape, tenantLogoUrl, tenantLogoVersion } from "@/lib/tenant-logo";
import ElegirConsultorioPage from "@/app/elegir-consultorio/page";
import { BRAND_NAME } from "@/lib/brand";
import type { TenantOption } from "@/lib/tenant-choice";

const AT = new Date("2026-11-05T12:00:00.000Z");
const URL_A = tenantLogoUrl("t-a", AT)!;
const URL_B = tenantLogoUrl("t-b", AT)!;
const A: TenantOption = { tenantId: "t-a", name: "Centro Kinésico Movare", slug: "movare", role: "OWNER", vertical: "KINESIOLOGY", logoUrl: URL_A };
const B: TenantOption = { tenantId: "t-b", name: "Consultorio Sur", slug: "sur", role: "PRACTITIONER", vertical: "GENERAL", logoUrl: null };
const fakeSwitch = async () => ({ ok: true as const, data: undefined });
const brandA: TenantBrand = { name: A.name, logoUrl: URL_A, palette: "sky" };
const noLogoA: TenantBrand = { name: A.name, logoUrl: null, palette: "sky" };

function shell(options: TenantOption[], brand: TenantBrand | null, node: React.ReactNode) {
  const inner = (
    <TenantChoiceProvider options={options} activeTenantId={options[0]?.tenantId ?? null} switchTenant={fakeSwitch}>
      {node}
    </TenantChoiceProvider>
  );
  return renderToStaticMarkup(brand ? <TenantBrandProvider value={brand}>{inner}</TenantBrandProvider> : inner);
}

/** Los `<img>` del logo del consultorio (marcados con `data-tenant-logo`). */
function logos(html: string): string[] {
  return html.match(/<img[^>]*data-tenant-logo[^>]*>/g) ?? [];
}
const attr = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1] ?? null;
const unescape = (s: string | null) => s?.replace(/&amp;/g, "&") ?? null;

beforeAll(async () => {
  // [MB2-ZF1] (ZA-M1) El panel del menú de cuenta baja aparte: sin effects, se espera antes de dibujar el menú abierto.
  await loadAccountPanel();
  await Promise.all(dyn.pending);
});

describe("[CF3-BRL] helper puro de la URL", () => {
  it("URL relativa con t y v = logoUpdatedAt en ms; sin fecha (o inválida) → null", () => {
    expect(tenantLogoUrl("ck1abc", AT)).toBe(`/api/consultorio/logo?t=ck1abc&v=${AT.getTime()}`);
    expect(tenantLogoUrl("ck1abc", null)).toBeNull();
    expect(tenantLogoUrl("ck1abc", undefined)).toBeNull();
    expect(tenantLogoUrl("ck1abc", new Date("x"))).toBeNull();
    expect(tenantLogoVersion(AT)).toBe(String(AT.getTime()));
    expect(tenantLogoUrl("a&b", AT)).toBe(`/api/consultorio/logo?t=a%26b&v=${AT.getTime()}`);
  });

  it("forma del id: cuid/slug de 1..64 caracteres seguros; nada más", () => {
    expect(isTenantIdShape("cm3x9y0z00001abcd")).toBe(true);
    for (const bad of ["", "a b", "';--", "x".repeat(65), "../etc", "a/b"]) expect(isTenantIdShape(bad), bad).toBe(false);
  });
});

describe("[CF3-BRL] contrato TenantBrandProvider / useTenantBrand", () => {
  function Probe() {
    const b = useTenantBrand();
    return <i>{JSON.stringify(b)}</i>;
  }
  it("fuera del provider vale el default; dentro, el valor del layout", () => {
    expect(DEFAULT_TENANT_BRAND).toEqual({ name: "", logoUrl: null, palette: "sky" });
    expect(renderToStaticMarkup(<Probe />)).toContain(JSON.stringify(DEFAULT_TENANT_BRAND).replace(/"/g, "&quot;"));
    const html = renderToStaticMarkup(
      <TenantBrandProvider value={{ name: "Kine Sur", logoUrl: "/x", palette: "mint" }}>
        <Probe />
      </TenantBrandProvider>
    );
    expect(html).toContain("&quot;palette&quot;:&quot;mint&quot;");
    expect(html).toContain("&quot;name&quot;:&quot;Kine Sur&quot;");
  });
});

describe("[CF3-BRL] sidebar y selector", () => {
  // MB2-BRAND (C-MB2-BRAND) cambió DÓNDE va el logo del activo: ya no al lado del nombre en el selector, sino como la
  // marca del shell (caja de 160×32, en lugar de `KineLogo`); el nombre sigue escrito debajo. Lo afirmado se mantiene:
  // un solo logo del activo, su URL, tamaño fijo y el nombre en texto.
  it("un consultorio con logo: un solo img (la marca del shell, caja fija de 160×32) y el nombre escrito", () => {
    const html = shell([A], brandA, <Sidebar caps={[]} />);
    const [img, ...rest] = logos(html);
    expect(rest).toEqual([]);
    expect(unescape(attr(img, "src"))).toBe(URL_A);
    expect(attr(img, "alt")).toBe(A.name);
    expect(attr(img, "width")).toBe("160");
    expect(attr(img, "height")).toBe("32");
    expect(html).toContain("Centro Kinésico Movare");
  });

  it("sin logo (o sin provider de marca): lo de hoy, sin img", () => {
    expect(logos(shell([A], noLogoA, <Sidebar caps={[]} />))).toEqual([]);
    expect(logos(shell([A], null, <Sidebar caps={[]} />))).toEqual([]);
  });

  it("contraído con un solo consultorio: el logo con el nombre como alt (no hay nombre escrito)", () => {
    // MB2-BRAND: es la marca del riel (40×40); antes, el del selector a 32.
    const imgs = logos(shell([A], brandA, <Sidebar caps={[]} collapsed />));
    expect(imgs).toHaveLength(1);
    expect(attr(imgs[0], "alt")).toBe(A.name);
    expect(attr(imgs[0], "width")).toBe("40");
  });

  // MB2-BRAND: el botón del selector ya no repite el logo del activo (está justo arriba, como marca del shell).
  it("2+ consultorios: el botón del selector se llama con el nombre y no repite el logo del activo", () => {
    const html = shell([A, B], brandA, <TenantSwitcher />);
    expect(html).toContain('aria-label="Consultorio activo: Centro Kinésico Movare. Cambiar de consultorio"');
    expect(logos(html)).toEqual([]);
    // En el sidebar entero, un solo logo del activo: el de la marca.
    expect(logos(shell([A, B], brandA, <Sidebar caps={[]} />)).map((t) => unescape(attr(t, "src")))).toEqual([URL_A]);
  });

  it("2+ contraído: las iniciales dentro del botón, con o sin logo", () => {
    const html = shell([A, B], brandA, <TenantSwitcher collapsed />);
    expect(logos(html)).toEqual([]);
    expect(html).toMatch(/<span aria-hidden="true">CK<\/span>/);
    expect(shell([A, B], noLogoA, <TenantSwitcher collapsed />)).toMatch(/<span aria-hidden="true">CK<\/span>/);
  });

  it("lista abierta: cada consultorio con su logo; el que no tiene, con sus iniciales", () => {
    const html = shell([A, B], brandA, <TenantSwitcher defaultOpen />);
    const srcs = logos(html).map((t) => unescape(attr(t, "src")));
    // Fila de A en la lista (el botón ya no lo repite, MB2-BRAND); B no tiene logo.
    expect(srcs).toEqual([URL_A]);
    expect(html).toContain(">CS</span>");
    expect(srcs).not.toContain(URL_B);
  });
});

describe("[CF3-BRL] barra móvil y menú de cuenta", () => {
  // MB2-BRAND (D-MB2-8): con logo va SOLO el del consultorio (caja de 160×32), ya no al lado de la baldosa del producto.
  it("barra móvil con logo: solo el logo del consultorio, con su nombre como alt, sin la marca del producto", () => {
    const html = shell([A], brandA, <MobileBar userName="Ana" />);
    const imgs = logos(html);
    expect(imgs).toHaveLength(1);
    expect(attr(imgs[0], "alt")).toBe(A.name);
    expect(attr(imgs[0], "width")).toBe("160");
    expect(html).not.toContain(BRAND_NAME.split(" ").slice(1).join(" "));
    expect(html).not.toContain("M30.88 14.17"); // glifo de KineLogo
  });

  it("barra móvil sin logo: el wordmark de hoy, sin img", () => {
    const html = shell([A], noLogoA, <MobileBar userName="Ana" />);
    expect(logos(html)).toEqual([]);
    expect(html).toContain(BRAND_NAME.split(" ").slice(1).join(" "));
  });

  // MB2-BRAND: el menú nombra el consultorio en texto y ya no repite el logo (es la marca de la barra, al lado).
  it("menú de cuenta abierto: el nombre del consultorio activo debajo del usuario, sin repetir el logo", () => {
    const html = shell([A, B], brandA, <TopbarAccountMenu name="Ana Pérez" defaultOpen />);
    expect(html).toContain("Centro Kinésico Movare");
    expect(logos(html)).toEqual([]);
    expect(html).toContain("Cambiar de consultorio");
    // Sin marca (render suelto) no aparece la fila.
    expect(shell([A, B], null, <TopbarAccountMenu name="Ana Pérez" defaultOpen />)).not.toContain("Centro Kinésico Movare");
  });
});

describe("[CF3-BRL] /elegir-consultorio", () => {
  it("cada consultorio con su logo (40 px, alt vacío: el nombre va al lado); sin logo, las iniciales", async () => {
    h.snapshot = { userId: "u1", profile: { fullName: "Ana Pérez", email: "ana@x.test" }, state: { kind: "needs_choice" } };
    h.choice = { options: [A, B], activeTenantId: null, needsChoice: true };
    const html = renderToStaticMarkup(await ElegirConsultorioPage({ searchParams: {} }));
    const imgs = logos(html);
    expect(imgs.map((t) => unescape(attr(t, "src")))).toEqual([URL_A]);
    expect(attr(imgs[0], "alt")).toBe("");
    expect(attr(imgs[0], "width")).toBe("40");
    expect(html).toContain('aria-label="Entrar a Consultorio Sur"');
    expect(html).toContain(">CS</span>");
  });
});
