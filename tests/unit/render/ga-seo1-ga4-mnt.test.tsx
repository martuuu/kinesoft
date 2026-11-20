/**
 * [GA-SEO-1-4..5] y [GA-GA4-MNT1..6] — corrida 5 del plan «GA» (§5.7 SEO, §5.8 GA4).
 *
 * SEO-1: la metadata REAL de cada página indexable del sitio de la marca (la que Next sirve, no la del registro) tiene
 * título y descripción propios y su canónica es la URL absoluta que lista el sitemap. Dos páginas con el mismo título o
 * la misma descripción compiten entre sí en el buscador; una canónica que no coincide con el sitemap le dice a Google
 * dos cosas distintas.
 *
 * GA4-MNT (decisión de Martin, 21-nov: GA4 mide SOLO el sitio público y el alta):
 *   - MNT1: `/onboarding` fuera de la lista blanca (registro y CSP).
 *   - MNT2: `GaMount` se monta exactamente en `(marketing)/layout`, `(ayuda)/ayuda/layout`, `/signup` y `/contacto` (y
 *     en `app/page.tsx`, que es de la sesión HOME); nunca en el root ni en la app, y cada montaje es una ruta de la lista.
 *   - MNT3: sin id los layouts salen idénticos (nada de banner ni script); con id, un banner y un script.
 *   - MNT4: barrera 4 (§5.8), navegación dura al salir del embudo hacia la app: «Ingresar» del shell y el submit del alta.
 *   - MNT5: en `/contacto`, GA4 solo en la rama del form de lead (sin sesión).
 *   - MNT6: `/contacto?motivo=sitio-pro` abre un ticket «Web · precios», no un contacto común.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { Metadata } from "next";

vi.mock("@/lib/clinic-site-internal", () => ({ listEnabledSiteSlugs: async () => [] }));
vi.mock("@sentry/nextjs/config", () => ({ withSentryConfig: (cfg: object) => cfg }));
import sitemap from "@/app/sitemap";

import MarketingLayout from "@/app/(marketing)/layout";
import AyudaLayout from "@/app/(ayuda)/ayuda/layout";
import * as funcionalidades from "@/app/(marketing)/funcionalidades/page";
import * as modulo from "@/app/(marketing)/funcionalidades/[modulo]/page";
import * as precios from "@/app/(marketing)/precios/page";
import * as seguridad from "@/app/(marketing)/seguridad/page";
import * as para from "@/app/(marketing)/para/[tipo]/page";
import { metadata as terminosMeta } from "@/app/(legal)/terminos/page";
import { metadata as privacidadMeta } from "@/app/(legal)/privacidad/page";
import { MODULE_SLUGS, SEGMENT_SLUGS, ga4Routes, isGa4Path, marketingRoute, type MarketingPath } from "@/lib/marketing/routes";
import { marketingPageMetadata } from "@/lib/seo/metadata";
import { env } from "@/lib/env";
import { BRAND_NAME } from "@/lib/brand";
import { GA_BANNER_ID } from "@/lib/analytics/inline-script";
import {
  TICKET_MOTIVO,
  TICKET_MOTIVO_ALIAS,
  motivoOfSource,
  ticketSourceFromMotivo,
} from "@/lib/support-ticket-sources";
import { SITE_PRO_HREF } from "@/components/marketing/pricing/model";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const noComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const BASE = env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "");
const TEST_GA_ID = "G-TEST12345";

afterEach(() => {
  vi.unstubAllEnvs();
});

/** Las 16 páginas indexables de WEB-2 con su metadata real. */
const WEB2_PAGES: { path: MarketingPath; meta: Metadata }[] = [
  { path: "/funcionalidades", meta: funcionalidades.metadata },
  ...MODULE_SLUGS.map((m) => ({
    path: `/funcionalidades/${m}` as MarketingPath,
    meta: modulo.generateMetadata({ params: { modulo: m } }),
  })),
  ...SEGMENT_SLUGS.map((t) => ({ path: `/para/${t}` as MarketingPath, meta: para.generateMetadata({ params: { tipo: t } }) })),
  { path: "/precios", meta: precios.metadata },
  { path: "/seguridad", meta: seguridad.metadata },
];

/** Título efectivo: `absolute` o el string con el template del root (`%s · <marca>`). */
function effectiveTitle(m: Metadata): string {
  const t = m.title;
  if (typeof t === "string") return `${t} · ${BRAND_NAME}`;
  if (t && typeof t === "object" && "absolute" in t && t.absolute) return t.absolute;
  return String(t);
}

describe("[GA-SEO-1-4] metadata única por página: título y descripción propios", () => {
  it("las 16 de WEB-2 + la home y los legales: títulos y descripciones distintos", () => {
    expect(WEB2_PAGES).toHaveLength(1 + MODULE_SLUGS.length + SEGMENT_SLUGS.length + 2);
    const home = marketingPageMetadata("/");
    const all = [
      ...WEB2_PAGES.map((p) => ({ path: p.path, title: effectiveTitle(p.meta), desc: String(p.meta.description ?? "") })),
      { path: "/", title: effectiveTitle(home), desc: String(home.description) },
      { path: "/terminos", title: effectiveTitle(terminosMeta), desc: String(terminosMeta.description ?? "") },
      { path: "/privacidad", title: effectiveTitle(privacidadMeta), desc: String(privacidadMeta.description ?? "") },
    ];
    for (const x of all) {
      expect(x.title.trim().length, x.path).toBeGreaterThan(0);
      expect(x.desc.trim().length, x.path).toBeGreaterThan(0);
    }
    const titles = all.map((x) => x.title.toLowerCase());
    const descs = all.map((x) => x.desc.toLowerCase());
    expect(titles.filter((t, i) => titles.indexOf(t) !== i), "títulos repetidos").toEqual([]);
    expect(descs.filter((d, i) => descs.indexOf(d) !== i), "descripciones repetidas").toEqual([]);
  });

  it("cada página de WEB-2 sirve el título y la descripción de SU ruta del registro", () => {
    for (const p of WEB2_PAGES) {
      const r = marketingRoute(p.path);
      expect(effectiveTitle(p.meta), p.path).toContain(r.title);
      expect(p.meta.description, p.path).toBe(r.description);
    }
  });
});

describe("[GA-SEO-1-5] canónicas", () => {
  it("canónica absoluta = og:url = la URL del sitemap, en las 16 de WEB-2", async () => {
    const urls = new Set((await sitemap()).map((e) => e.url));
    for (const p of WEB2_PAGES) {
      const canonical = p.meta.alternates?.canonical;
      expect(typeof canonical, p.path).toBe("string");
      expect(canonical, p.path).toBe(`${new URL(BASE).origin}${p.path}`);
      expect((p.meta.openGraph as { url?: string } | undefined)?.url, p.path).toBe(canonical);
      expect(urls.has(`${BASE}${p.path}`), p.path).toBe(true);
    }
  });

  it("los legales declaran su canónica (relativa, resuelta por el origen)", () => {
    expect(terminosMeta.alternates?.canonical).toBe("/terminos");
    expect(privacidadMeta.alternates?.canonical).toBe("/privacidad");
  });
});

describe("[GA-GA4-MNT1] /onboarding fuera de GA4 (registro y CSP)", () => {
  it("ni en ga4Routes() ni en GA4_CSP_ROUTES; /signup sigue adentro", async () => {
    expect(ga4Routes().map((r) => r.path)).not.toContain("/onboarding");
    for (const p of ["/onboarding", "/onboarding/equipo"]) expect(isGa4Path(p), p).toBe(false);
    expect(isGa4Path("/signup")).toBe(true);
    const { GA4_CSP_ROUTES } = (await import("../../../next.config.mjs")) as unknown as {
      GA4_CSP_ROUTES: { path: string }[];
    };
    expect(GA4_CSP_ROUTES.map((r) => r.path)).not.toContain("/onboarding");
    expect(GA4_CSP_ROUTES.map((r) => r.path)).toContain("/signup");
  });
});

/** Archivos de `app/` que importan `GaMount`. */
function gaMountImporters(): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(tsx?|mjs)$/.test(name) && /components\/analytics\/ga-mount/.test(readFileSync(p, "utf8")))
        out.push(relative(ROOT, p).split(sep).join("/"));
    }
  };
  walk(join(ROOT, "app"));
  return out.sort();
}

describe("[GA-GA4-MNT2] dónde se monta GaMount", () => {
  const MOUNTS: Record<string, string> = {
    "app/(marketing)/layout.tsx": "/precios",
    "app/(ayuda)/ayuda/layout.tsx": "/ayuda",
    "app/(auth)/signup/page.tsx": "/signup",
    "app/contacto/page.tsx": "/contacto",
  };

  it("exactamente en los layouts del sitio, /signup y /contacto (más la home, de la sesión HOME)", () => {
    const found = gaMountImporters();
    // `app/page.tsx` (la home) es de la sesión HOME: se acepta, no se exige.
    expect(found.filter((f) => f !== "app/page.tsx")).toEqual(Object.keys(MOUNTS).sort());
  });

  it("nunca en el root, la app, el onboarding, el portal, el login, Plataforma ni el turnero", () => {
    for (const f of gaMountImporters()) {
      expect(f).not.toBe("app/layout.tsx");
      expect(f).not.toMatch(/^app\/\((app|platform|portal|booking|display|sede|directory|legal)\)\//);
      expect(f).not.toMatch(/^app\/(onboarding|plataforma-mfa|invite|cuenta|api)\//);
      expect(f).not.toMatch(/^app\/\(auth\)\/(login|reset|forgot)\//);
    }
  });

  it("cada montaje es una ruta de la lista blanca de GA4", () => {
    for (const [file, url] of Object.entries(MOUNTS)) expect(isGa4Path(url), `${file} → ${url}`).toBe(true);
    // Y `<GaMount />` aparece de verdad en el JSX (no solo el import).
    for (const file of Object.keys(MOUNTS)) expect(noComments(read(file)), file).toMatch(/<GaMount \/>/);
  });
});

describe("[GA-GA4-MNT3] sin id no sale nada; con id, un banner y un script", () => {
  const html = (Layout: typeof MarketingLayout) =>
    renderToStaticMarkup(
      <Layout>
        <p>contenido</p>
      </Layout>
    );

  it("sin NEXT_PUBLIC_GA_ID los dos layouts no tienen banner, script de GA ni nada de Google", () => {
    vi.stubEnv("NEXT_PUBLIC_GA_ID", "");
    for (const L of [MarketingLayout, AyudaLayout]) {
      const h = html(L);
      expect(h).toContain("contenido");
      expect(h).not.toContain(GA_BANNER_ID);
      expect(h).not.toMatch(/googletagmanager|google-analytics|__kGa|data-ga-consent/);
    }
  });

  it("con id: un banner (oculto hasta que el script decida) y un script, después del contenido", () => {
    vi.stubEnv("NEXT_PUBLIC_GA_ID", TEST_GA_ID);
    for (const L of [MarketingLayout, AyudaLayout]) {
      const h = html(L);
      expect(h.match(new RegExp(`id="${GA_BANNER_ID}"`, "g"))).toHaveLength(1);
      expect(h.match(/__kGa/g)?.length ?? 0).toBeGreaterThan(0);
      expect(h.indexOf("contenido")).toBeLessThan(h.indexOf(GA_BANNER_ID));
    }
  });
});

describe("[GA-GA4-MNT4] barrera 4: salir del embudo hacia la app es navegación dura", () => {
  it("«Ingresar» del encabezado (escritorio y celular) y del pie del shell es un <a> plano, no next/link", () => {
    const nav = noComments(read("components/marketing/mobile-nav.tsx"));
    expect(nav.match(/<a href=\{login\.href\}>/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
    expect(nav).not.toMatch(/<Link[^>]*href=\{login\.href\}/);
    const footer = noComments(read("components/marketing/site-footer.tsx"));
    expect(footer).toMatch(/it\.href === "\/login" \? \(\s*<a href=\{it\.href\}>/);
    const header = noComments(read("components/marketing/site-header.tsx"));
    expect(header).not.toMatch(/<Link[^>]*href=["'{][^>]*login/);
  });

  it("el submit del alta no navega a la app: solo redirige con invitación, que este form nunca manda", () => {
    const src = noComments(read("components/auth/auth-form-actions.ts"));
    const fn = src.slice(src.indexOf("export async function signupFormAction"), src.indexOf("export async function forgotFormAction"));
    expect(fn).toMatch(/inviteToken: ""/);
    expect(fn.match(/redirect\(/g)).toHaveLength(1);
    expect(fn).toMatch(/if \(r\.ok && r\.data\.redirectTo\) redirect\(r\.data\.redirectTo\)/);
  });

  // Handoff aplicado por INT-5 (corrida 5): los links a /login de la pantalla del alta eran `next/link` → navegación
  // blanda desde una ruta con GA4 hacia el login y la app. La barrera 1 (ga-disable fuera de la lista) ya los cubría,
  // pero §5.8 pide además la dura. El «Ingresar» del pie de la variante asistida va con `hard: true` (AuthShell).
  it("[GA-GA4-MNT4] los links a /login de la pantalla del alta son <a> planos", () => {
    const src = noComments(read("components/screens/signup-screen.tsx"));
    expect(src).not.toMatch(/<Link[^>]*href="\/login"/);
    expect(src.match(/<a href="\/login" className="k-link">/g)).toHaveLength(3);
    expect(src).toMatch(/footerLinks=\{\[\{ label: "Ingresar", href: "\/login", hard: true \}\]\}/);
    expect(noComments(read("components/auth/auth-shell.tsx"))).toMatch(/l\.hard \? \(\s*<a key=\{l\.href\} href=\{l\.href\}/);
  });
});

describe("[GA-GA4-MNT5] /contacto: GA4 solo en la rama del form de lead", () => {
  it("un solo <GaMount />, dentro del `if (leadForm)` y antes de cualquier rama con sesión", () => {
    const src = noComments(read("app/contacto/page.tsx"));
    expect(src.match(/<GaMount \/>/g)).toHaveLength(1);
    const at = src.indexOf("<GaMount />");
    const lead = src.indexOf("if (leadForm)");
    const sessionBranch = src.indexOf("redirect(`/configuracion");
    expect(lead).toBeGreaterThan(0);
    expect(at).toBeGreaterThan(lead);
    expect(at).toBeLessThan(sessionBranch);
  });

  it("/signup: el montaje va después de los redirects (sesión e invitación no ven nada de Google)", () => {
    const src = noComments(read("app/(auth)/signup/page.tsx"));
    const lastRedirect = src.lastIndexOf("redirect(");
    expect(src.match(/<GaMount \/>/g)).toHaveLength(2);
    expect(src.indexOf("<GaMount />")).toBeGreaterThan(lastRedirect);
  });
});

describe("[GA-GA4-MNT6] /contacto?motivo=sitio-pro", () => {
  it("abre un ticket de precios (PRICING), sin romper la biyección de los slugs propios", () => {
    expect(SITE_PRO_HREF).toBe("/contacto?motivo=sitio-pro");
    const motivo = new URL(SITE_PRO_HREF, "https://x.test").searchParams.get("motivo");
    expect(ticketSourceFromMotivo(motivo)).toBe("PRICING");
    expect(ticketSourceFromMotivo(" Sitio-PRO ")).toBe("PRICING");
    // El alias no es un slug propio: el de PRICING sigue siendo «precio» (filtros de Plataforma, borradores).
    expect(motivoOfSource("PRICING")).toBe("precio");
    expect(Object.keys(TICKET_MOTIVO)).not.toContain("sitio-pro");
    for (const slug of Object.keys(TICKET_MOTIVO_ALIAS)) expect(Object.keys(TICKET_MOTIVO)).not.toContain(slug);
    // Lo desconocido sigue cayendo en LANDING (y `constructor` no resuelve al prototipo).
    expect(ticketSourceFromMotivo("sitio-pro-x")).toBe("LANDING");
    expect(ticketSourceFromMotivo("constructor")).toBe("LANDING");
  });
});
