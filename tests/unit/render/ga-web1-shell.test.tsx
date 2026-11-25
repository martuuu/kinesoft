/**
 * [GA-WEB-1S-1..10] Shell del sitio de la marca (plan «GA» §5.2, sesión WEB-1 «Shell»): encabezado, menú del celular y
 * pie de `components/marketing/`, montados por `app/(marketing)/layout.tsx` y `app/(ayuda)/ayuda/layout.tsx`.
 *
 * Por qué: el shell es lo que comparten todas las páginas públicas de la marca. Este test fija lo que no se ve en una
 * captura y que una sesión posterior puede romper sin darse cuenta:
 *   - los links salen del registro único (`lib/marketing/routes.ts`), en el orden del diseño, y ninguno lleva a una
 *     página que no existe (un item «pendiente» se prende solo cuando aparece su `page.tsx`);
 *   - `aria-current` sigue a la ruta; el CTA y «Ingresar» van a `/signup` y `/login`;
 *   - D-VX9: sin `backdrop-filter` (el header viejo lo violaba), sin hex y sin tokens que no existan;
 *   - C-F7 y bundle: una sola isla, sin framer / toast / modal / drawer / `lib/motion*`, y el registro no viaja a ella.
 * Se renderiza el layout REAL con `renderToStaticMarkup` (entorno node); de `next/navigation` se mockea solo la ruta
 * actual. El comportamiento del menú (abrir, Escape, cierre al navegar, scroll) se verificó con Playwright en la sesión.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

let PATHNAME: string | null = "/precios";
vi.mock("next/navigation", async (orig) => ({
  ...(await orig<typeof import("next/navigation")>()),
  usePathname: () => PATHNAME,
}));

import MarketingLayout from "@/app/(marketing)/layout";
import AyudaLayout from "@/app/(ayuda)/ayuda/layout";
import MarketingNotFound from "@/app/(marketing)/not-found";
import { HEADER_ON_CLARO, MarketingShell } from "@/components/marketing/shell";
import {
  HEADER_NAV_PATHS,
  NAV_PENDING_PATHS,
  SIGNUP_CTA,
  headerNavItems,
} from "@/components/marketing/site-header";
import { footerColumns } from "@/components/marketing/site-footer";
import { SkeletonPage } from "@/components/marketing/skeleton";
import { MARKETING_ROUTES, findMarketingRoute, marketingRoute, segmentRoutes } from "@/lib/marketing/routes";
import { BRAND_NAME } from "@/lib/brand";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const noComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const DIR = "components/marketing";
const SHELL_TSX = ["shell.tsx", "site-header.tsx", "mobile-nav.tsx", "site-footer.tsx"].map((f) => `${DIR}/${f}`);
const SHELL_CSS = ["shell.module.css", "site-header.module.css", "site-footer.module.css"].map((f) => `${DIR}/${f}`);
const LAYOUTS = ["app/(marketing)/layout.tsx", "app/(ayuda)/ayuda/layout.tsx"];

const page = (children: JSX.Element = <p>contenido</p>) => renderToStaticMarkup(<MarketingLayout>{children}</MarketingLayout>);

/** Los `<a>` de un trozo de HTML: destino, texto (sin etiquetas) y atributos crudos. */
function anchors(html: string): { href: string; text: string; attrs: string }[] {
  return Array.from(html.matchAll(/<a\s([^>]*)>([\s\S]*?)<\/a>/g), (m) => ({
    href: m[1].match(/href="([^"]*)"/)?.[1] ?? "",
    text: m[2].replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
    attrs: m[1],
  }));
}
const section = (html: string, re: RegExp) => html.match(re)?.[0] ?? "";
const desktopNav = (html: string) => section(html, /<nav[^>]*aria-label="Principal"[\s\S]*?<\/nav>/);
const mobileMenu = (html: string) => section(html, /<nav[^>]*aria-label="Menú"[\s\S]*?<\/nav>/);
const footer = (html: string) => section(html, /<footer[\s\S]*<\/footer>/);

/**
 * Todas las `page.tsx` de `app/`, como patrón de URL (sin grupos; `[param]` = un segmento). Quedan afuera las que
 * arrancan con un parámetro (`app/(sede)/[slug]`, la sede de un consultorio): `/<lo-que-sea>` «existiría» siempre, y
 * los slugs de la marca están reservados (`RESERVED_SLUGS`), así que ahí no hay sede.
 */
function appPagePatterns(): RegExp[] {
  const out: RegExp[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name === "page.tsx") {
        const segs = relative(join(ROOT, "app"), dir).split(sep).filter((s) => s && !/^\(.*\)$/.test(s));
        if (segs.length > 0 && /^\[.*\]$/.test(segs[0])) continue;
        out.push(new RegExp(`^/${segs.map((s) => (/^\[.*\]$/.test(s) ? "[^/]+" : s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("/")}$`));
      }
    }
  };
  walk(join(ROOT, "app"));
  return out;
}

beforeEach(() => {
  PATHNAME = "/precios";
});

describe("[GA-WEB-1S-1] los items del menú salen del registro, en el orden del diseño", () => {
  it("orden: Funcionalidades, Precios, Seguridad, Consultorios, Ayuda (rótulos del registro)", () => {
    expect(HEADER_NAV_PATHS).toEqual(["/funcionalidades", "/precios", "/seguridad", "/consultorios", "/ayuda"]);
    expect(HEADER_NAV_PATHS.map((p) => marketingRoute(p).label)).toEqual([
      "Funcionalidades",
      "Precios",
      "Seguridad",
      "Consultorios",
      "Ayuda",
    ]);
  });

  it("el encabezado lista los items vivos con el `label` del registro y cierra con «Ingresar»", () => {
    const live = HEADER_NAV_PATHS.filter((p) => !NAV_PENDING_PATHS.includes(p));
    expect(headerNavItems()).toEqual(live.map((p) => ({ href: p, label: marketingRoute(p).label })));
    const links = anchors(desktopNav(page()));
    expect(links.map((a) => [a.href, a.text])).toEqual([
      ...live.map((p) => [p, marketingRoute(p).label]),
      ["/login", marketingRoute("/login").label],
    ]);
    expect(live.length).toBeGreaterThanOrEqual(4);
  });

  it("el menú del celular repite los mismos items, «Ingresar» y el CTA", () => {
    const html = page();
    const menu = anchors(mobileMenu(html));
    const desktop = anchors(desktopNav(html));
    expect(menu.slice(0, -1).map((a) => [a.href, a.text])).toEqual(desktop.map((a) => [a.href, a.text]));
    expect(menu.at(-1)).toMatchObject({ href: "/signup", text: "Creá tu cuenta" });
  });
});

describe("[GA-WEB-1S-2] el pie: todo link es una ruta del registro con su rótulo", () => {
  it("cuatro columnas (Producto, Para tu consultorio, Ayuda, Legales) con rutas registradas", () => {
    const cols = footerColumns();
    expect(cols.map((c) => c.title)).toEqual(["Producto", "Para tu consultorio", "Ayuda", "Legales"]);
    for (const col of cols) {
      expect(col.items.length, col.title).toBeGreaterThan(0);
      for (const it of col.items) {
        const r = findMarketingRoute(it.href);
        expect(r, `${col.title} → ${it.href}`).toBeDefined();
        expect([r!.label, r!.title], it.href).toContain(it.label);
      }
    }
    expect(cols[1].items.map((i) => i.href)).toEqual(segmentRoutes().map((r) => r.path));
    expect(cols[3].items.map((i) => i.label)).toEqual(["Términos y condiciones", "Política de privacidad", "Condiciones de contratación"]);
  });

  it("el HTML del pie no tiene links fuera del registro, y repite todo lo del menú (sin JS el menú no abre)", () => {
    const html = page();
    const foot = anchors(footer(html));
    // GA WA2 LEGC-K: «Botón de arrepentimiento» y «Darme de baja» van a `/contacto?motivo=…`: la ruta es la registrada.
    for (const a of foot) expect(findMarketingRoute(a.href.split("?")[0]), a.href).toBeDefined();
    const footHrefs = foot.map((a) => a.href);
    for (const a of anchors(desktopNav(html))) expect(footHrefs, a.href).toContain(a.href);
    expect(footer(html)).toContain(`aria-label="${BRAND_NAME}, inicio"`);
  });

  it("solo el contacto aprobado: el horario de soporte; sin teléfono, mail ni datos societarios sin cargar", () => {
    const foot = footer(page());
    expect(foot).toContain("Soporte de lunes a viernes, de 8 a 17.");
    expect(foot).not.toMatch(/mailto:|tel:|@|\+54|CUIT|null|undefined/);
    expect(foot).toContain(`© 2026 ${BRAND_NAME}`);
  });
});

describe("[GA-WEB-1S-3] ningún link del shell lleva a una página que no existe", () => {
  const patterns = appPagePatterns();
  const hasPage = (path: string) => patterns.some((re) => re.test(path));

  it("cada link del encabezado, del menú y del pie tiene su page.tsx", () => {
    expect(patterns.length).toBeGreaterThan(20);
    const html = page();
    // GA WA2 LEGC-K: los pedidos del pie llevan `?motivo=`; la página es la del path.
    const hrefs = new Set(anchors(html).map((a) => a.href.split("?")[0]).filter((h) => h.startsWith("/")));
    expect(hrefs.size).toBeGreaterThanOrEqual(12);
    for (const h of hrefs) expect(hasPage(h), `sin página: ${h}`).toBe(true);
  });

  it("los pendientes siguen sin página (cuando exista, sacarla de NAV_PENDING_PATHS: el item aparece solo)", () => {
    for (const p of NAV_PENDING_PATHS) {
      expect(findMarketingRoute(p), p).toBeDefined();
      expect(hasPage(p), `«${p}» ya tiene página: sacala de NAV_PENDING_PATHS (components/marketing/site-header.tsx)`).toBe(false);
      expect(page(), p).not.toContain(`href="${p}"`);
    }
    // Anti verde falso: el detector distingue el índice de la ficha del directorio.
    expect(hasPage("/consultorios/algun-slug")).toBe(existsSync(join(ROOT, "app/(directory)/consultorios/[slug]/page.tsx")));
  });
});

describe("[GA-WEB-1S-4] aria-current sigue a la ruta", () => {
  const current = (html: string) => anchors(html).filter((a) => /aria-current="page"/.test(a.attrs)).map((a) => a.href);

  it("/precios marca «Precios» en el encabezado y en el menú, y nada más", () => {
    PATHNAME = "/precios";
    const html = page();
    expect(current(desktopNav(html))).toEqual(["/precios"]);
    expect(current(mobileMenu(html))).toEqual(["/precios"]);
    expect(current(footer(html))).toEqual([]);
  });

  it("una página de módulo marca a su padre; un segmento o una ruta parecida, a ninguno", () => {
    PATHNAME = "/funcionalidades/agenda";
    expect(current(page())).toEqual(["/funcionalidades", "/funcionalidades"]);
    PATHNAME = "/para/kinesiologia";
    expect(current(page())).toEqual([]);
    PATHNAME = "/ayudas";
    expect(current(page())).toEqual([]);
    PATHNAME = "/ayuda/agenda/crear-un-turno";
    expect(current(page())).toEqual(["/ayuda", "/ayuda"]);
  });

  it("sin ruta (render fuera del router) no marca nada y no rompe", () => {
    PATHNAME = null;
    expect(current(page())).toEqual([]);
  });
});

describe("[GA-WEB-1S-5] D-VX9 y tokens: sin backdrop-filter, sin blur, sin hex, sin variables que no existan", () => {
  it("ningún CSS del shell usa backdrop-filter ni filter: blur", () => {
    for (const f of SHELL_CSS) expect(noComments(read(f)), f).not.toMatch(/backdrop-filter|filter\s*:\s*blur/);
    // La píldora es navy sólido (el prototipo era navy al 92 % con blur).
    expect(noComments(read(`${DIR}/site-header.module.css`))).toMatch(
      /\.header\[data-stuck\] \.inner \{[^}]*background-color: var\(--navy-900\)/
    );
  });

  it("sin hex literales en el CSS ni en los componentes", () => {
    for (const f of [...SHELL_CSS, ...SHELL_TSX]) expect(noComments(read(f)), f).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("toda var(--x) del shell es un token de globals.css", () => {
    const defined = new Set(Array.from(read("app/globals.css").matchAll(/(--[a-z0-9-]+)\s*:/gi), (m) => m[1]));
    const used = SHELL_CSS.flatMap((f) => Array.from(read(f).matchAll(/var\((--[a-z0-9-]+)/gi), (m) => m[1]));
    expect(used.length).toBeGreaterThan(10);
    expect([...new Set(used)].filter((t) => !defined.has(t))).toEqual([]);
  });

  it("movimiento reducido: el encabezado y el pie apagan sus transiciones", () => {
    for (const f of ["site-header.module.css", "site-footer.module.css"])
      expect(read(`${DIR}/${f}`), f).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[^@]*transition: none/);
  });
});

describe("[GA-WEB-1S-6] CTA y destinos", () => {
  // [GA-4B-ZF-5] (M5 del revisor): hasta BIL los días de prueba no son 14 en todos los planes: el CTA no promete días
  // ni «gratis» (ni la versión corta del celular).
  it("[GA-4B-ZF-5] «Creá tu cuenta» → /signup (encabezado y menú), sin días ni «gratis», y la versión corta", () => {
    expect(SIGNUP_CTA).toEqual({ href: "/signup", label: "Creá tu cuenta", shortLabel: "Crear cuenta" });
    const html = page();
    const header = section(html, /<header[\s\S]*?<\/header>/);
    const cta = anchors(header).filter((a) => a.href === "/signup");
    expect(cta).toHaveLength(1);
    expect(cta[0].text).toBe("Creá tu cuenta Crear cuenta");
    expect(anchors(mobileMenu(html)).filter((a) => a.href === "/signup").map((a) => a.text)).toEqual(["Creá tu cuenta"]);
    for (const t of [cta[0].text, SIGNUP_CTA.label, SIGNUP_CTA.shortLabel]) expect(t).not.toMatch(/\d|gratis|prueba/i);
  });

  it("«Ingresar» → /login, en el encabezado, el menú y el pie", () => {
    const html = page();
    for (const part of [desktopNav(html), mobileMenu(html), footer(html)])
      expect(anchors(part).filter((a) => a.href === "/login").map((a) => a.text)).toEqual(["Ingresar"]);
  });

  it("el logo lleva al inicio con el nombre de la marca como nombre accesible", () => {
    const header = section(page(), /<header[\s\S]*?<\/header>/);
    expect(header).toMatch(new RegExp(`<a[^>]*href="/"[^>]*aria-label="${BRAND_NAME}, inicio"|<a[^>]*aria-label="${BRAND_NAME}, inicio"[^>]*href="/"`));
  });
});

describe("[GA-WEB-1S-7] salto al contenido y landmarks", () => {
  it("el primer link es «Saltar al contenido» → #main, y hay un header, un main y un footer", () => {
    const html = page();
    expect(anchors(html)[0]).toMatchObject({ href: "#main", text: "Saltar al contenido" });
    expect(html).toContain('class="k-skip-link"');
    expect(html.match(/<main id="main"/g)).toHaveLength(1);
    expect(html.match(/<header/g)).toHaveLength(1);
    expect(html.match(/<footer/g)).toHaveLength(1);
    expect(html.indexOf("<header")).toBeLessThan(html.indexOf("<main"));
    expect(html.indexOf("</main>")).toBeLessThan(html.indexOf("<footer"));
  });

  it("los tres nav tienen nombre propio y el shell no mete ningún h1 (lo pone la página)", () => {
    const html = page();
    expect(Array.from(html.matchAll(/<nav[^>]*aria-label="([^"]+)"/g), (m) => m[1])).toEqual([
      "Principal",
      "Menú",
      "Pie de página",
    ]);
    expect(html).not.toMatch(/<h1/);
    expect(renderToStaticMarkup(<MarketingLayout><MarketingNotFound /></MarketingLayout>).match(/<h1/g)).toHaveLength(1);
  });

  it("cada layout marca su superficie", () => {
    expect(page()).toContain('data-surface="marketing"');
    expect(renderToStaticMarkup(<AyudaLayout><p>x</p></AyudaLayout>)).toContain('data-surface="ayuda"');
    expect(renderToStaticMarkup(<MarketingShell surface="marketing"><p>x</p></MarketingShell>)).toBe(page(<p>x</p>));
  });
});

describe("[GA-WEB-1S-8] menú del celular: disclosure accesible", () => {
  it("el botón controla el menú por id, arranca cerrado y con nombre", () => {
    const html = page();
    const btn = section(html, /<button[^>]*>/);
    const id = btn.match(/aria-controls="([^"]+)"/)?.[1];
    expect(id).toBeTruthy();
    expect(btn).toContain('aria-expanded="false"');
    expect(btn).toContain('aria-label="Abrir menú"');
    expect(btn).toContain('type="button"');
    expect(mobileMenu(html)).toContain(`id="${id}"`);
    expect(mobileMenu(html)).not.toMatch(/data-open/);
  });

  it("cerrado no se ve ni se tabula (visibility), y el botón y los links cumplen 44 px", () => {
    const css = noComments(read(`${DIR}/site-header.module.css`));
    expect(css).toMatch(/\.menu \{[^}]*visibility: hidden/);
    expect(css).toMatch(/\.menu\[data-open\] \{[^}]*visibility: visible/);
    expect(css).toMatch(/\.toggle \{[^}]*width: 44px;\s*height: 44px/);
    expect(css).toMatch(/\.logo \{[^}]*min-height: 44px/);
    expect(css).toMatch(/\.navList a \{[^}]*height: 44px/);
    expect(noComments(read(`${DIR}/site-footer.module.css`))).toMatch(/\(pointer: coarse\) \{[\s\S]*?min-height: 44px/);
  });

  it("la isla cierra el menú al navegar, con Escape y al salir el foco, y destraba el scroll", () => {
    const src = noComments(read(`${DIR}/mobile-nav.tsx`));
    expect(src).toMatch(/useEffect\(\(\) => setOpen\(false\), \[pathname\]\)/);
    expect(src).toMatch(/e\.key !== "Escape"/);
    expect(src).toMatch(/addEventListener\("focusin"/);
    expect(src).toMatch(/root\.style\.overflow = prevOverflow/);
  });
});

describe("[GA-WEB-1S-9] tono del encabezado: lo declara la página", () => {
  it("HEADER_ON_CLARO es el atributo que lee el CSS, y el esqueleto provisorio (fondo claro) lo lleva", () => {
    expect(HEADER_ON_CLARO).toEqual({ "data-hd": "claro" });
    expect(renderToStaticMarkup(<SkeletonPage title="t" lead="l" />)).toContain('data-hd="claro"');
    const css = noComments(read(`${DIR}/site-header.module.css`));
    expect(css).toMatch(/:global\(\[data-surface\]\):has\(\[data-hd="claro"\]\) \.header:not\(\[data-stuck\]\):not\(\[data-open\]\) \.inner/);
    // Sin `:has()` no se sabe el tono: el encabezado va siempre en la píldora navy.
    expect(css).toMatch(/@supports not selector\(:has\(a\)\) \{[\s\S]*?background-color: var\(--navy-900\)/);
  });

  it("antes de hidratar el encabezado sube con la página; fijo recién con data-live", () => {
    const css = noComments(read(`${DIR}/site-header.module.css`));
    expect(css).toMatch(/\.header \{[^}]*position: absolute/);
    expect(css).toMatch(/\.header\[data-live\] \{[^}]*position: fixed/);
    expect(section(page(), /<header[^>]*>/)).not.toMatch(/data-live|data-stuck|data-open/);
  });
});

describe("[GA-WEB-1S-10] C-F3 / C-F7 y bundle: una sola isla, sin imports prohibidos", () => {
  const FORBIDDEN =
    /framer-motion|lib\/motion|ui-providers|UIProviders|components\/ui\/(toast|modal|drawer|confirm)|matchMedia|next\/headers|cookies\(|headers\(/;

  it("layouts y shell sin imports prohibidos ni lectura del request", () => {
    for (const f of [...LAYOUTS, ...SHELL_TSX, `${DIR}/skeleton.tsx`]) expect(noComments(read(f)), f).not.toMatch(FORBIDDEN);
    for (const f of LAYOUTS) {
      const src = noComments(read(f));
      expect(src, f).toContain('from "@/components/marketing/shell"');
      expect(src, f).not.toMatch(/["']use client["']|SkeletonShell|async function/);
    }
  });

  it("la única isla del shell es mobile-nav.tsx (el resto es de servidor)", () => {
    // `reveal.tsx` y `page-enter.tsx` (WEB-0 D) son las islas de movimiento: el shell no las monta.
    const client = SHELL_TSX.filter((f) => /^\s*["']use client["']/.test(noComments(read(f))));
    expect(client).toEqual([`${DIR}/mobile-nav.tsx`]);
    for (const f of SHELL_TSX.filter((x) => !x.endsWith("mobile-nav.tsx")))
      expect(noComments(read(f)), f).not.toMatch(/useState|useEffect|useRef|usePathname|onClick=/);
  });

  it("la isla no importa el registro (viajaría entero al bundle) ni nada fuera de react, next y su CSS", () => {
    const src = noComments(read(`${DIR}/mobile-nav.tsx`));
    const specs = Array.from(src.matchAll(/from\s+["']([^"']+)["']/g), (m) => m[1]).sort();
    expect(specs).toEqual(["./site-header.module.css", "next/link", "next/navigation", "react"]);
  });

  it("el SkeletonShell provisorio se fue: nadie lo importa y skeleton.tsx solo deja el contenido", () => {
    expect(noComments(read(`${DIR}/skeleton.tsx`))).not.toMatch(/SkeletonShell|<header|<footer|<main/);
    const users: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(join(ROOT, dir))) {
        const rel = `${dir}/${name}`;
        if (statSync(join(ROOT, rel)).isDirectory()) walk(rel);
        else if (/\.tsx?$/.test(name) && /SkeletonShell/.test(noComments(read(rel)))) users.push(rel);
      }
    };
    ["app", "components"].forEach(walk);
    expect(users).toEqual([]);
  });

  it("el registro tiene todo lo que el shell enlaza (anti verde falso del cruce)", () => {
    const paths = new Set(MARKETING_ROUTES.map((r) => r.path));
    for (const p of [...HEADER_NAV_PATHS, "/login", "/signup", "/contacto", "/terminos", "/privacidad"]) expect(paths.has(p as never), p).toBe(true);
  });
});
