import { describe, expect, it, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { clinicSiteSchema, type ClinicSite, type ClinicSiteLookup } from "@/lib/clinic-site-types";

/**
 * GA SIT-R0 (corrida 6, W2a; `wip-20/ga-c6-design.md` §4.5, C-SIT5/C-SIT6/C-SIT14) · el despachador de la sede
 * `/<slug>`: la página REAL (`app/(sede)/[slug]/page.tsx`) delega en `SiteView`, que elige el diseño en el server.
 *
 * Se mockea solo la red (`getClinicSite`) y, para afirmar QUÉ componente monta cada nivel sin depender de cómo W2b los
 * pinte, los dos de Base y el de «Precisa» (marcadores con el slug). El clásico NO se mockea: se compara contra el
 * `SedePage` real (C-SIT14: con `template` NULL la página se ve igual que antes del deploy).
 */
const state = vi.hoisted(() => ({ lookup: null as ClinicSiteLookup }));
vi.mock("@/lib/clinic-site-internal", () => ({ getClinicSite: async () => state.lookup }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw Object.assign(new Error("NEXT_NOT_FOUND"), { digest: "NEXT_NOT_FOUND" });
  },
  permanentRedirect: (to: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${to};308;` });
  },
}));
vi.mock("@/components/sede/base/base-centered", async () => {
  const { createElement } = await import("react");
  return { BaseCentered: ({ site }: { site: ClinicSite }) => createElement("i", { "data-mock": "base-centrada", "data-slug": site.slug }) };
});
vi.mock("@/components/sede/base/base-split", async () => {
  const { createElement } = await import("react");
  return { BaseSplit: ({ site }: { site: ClinicSite }) => createElement("i", { "data-mock": "base-partida", "data-slug": site.slug }) };
});
vi.mock("@/components/sede/sitio/precisa/precisa-site", async () => {
  const { createElement } = await import("react");
  return { PrecisaSite: ({ site }: { site: ClinicSite }) => createElement("i", { "data-mock": "precisa", "data-slug": site.slug }) };
});

import SedeDigitalPage, * as pageModule from "@/app/(sede)/[slug]/page";
import { SiteView, siteDesignOf } from "@/components/sede/site-view";
import { SedePage } from "@/components/sede/sede-page";
import { siteLoginHref, siteServiceList, servicePriceLabel, SITE_COPY } from "@/components/sede/sede-copy";
import { BookCta, LoginCta } from "@/components/sede/parts/site-ctas";
import { HoursTable } from "@/components/sede/parts/hours-table";
import { ContactChannels } from "@/components/sede/parts/contact-channels";
import { LocationList } from "@/components/sede/parts/location-list";
import { SiteFooter } from "@/components/sede/parts/site-footer";
import { formatARS } from "@/lib/format";

const ROOT = join(__dirname, "../../..");
const src = (p: string) => readFileSync(join(ROOT, p), "utf8");

function site(over: Partial<ClinicSite> = {}): ClinicSite {
  const base: ClinicSite = {
    slug: "alameda-kine",
    name: "Alameda Kinesiología",
    palette: "mint",
    tagline: "Kinesiología en Rosario",
    description: "Rehabilitación y deportología.",
    logoUrl: null,
    contact: { phone: "0341 4200000", whatsapp: "+5493415550000" },
    locations: [
      { name: "Centro", address: "Córdoba 1234", city: "Rosario", province: "Santa Fe", mapsUrl: "https://maps.example/x", arrivalNote: "Tocá el timbre 3 A." },
    ],
    openingSummary: "Lun a vie, 8 a 20",
    coverages: ["OSDE"],
    bookingUrl: "/c/alameda-kine/booking",
    practitioners: [
      {
        id: "p1",
        name: "Lic. Julieta Ríos",
        specialty: "Deportología",
        license: "MP 1234",
        bookingUrl: "/c/alameda-kine/booking?pro=p1",
        services: [
          { id: "s1", name: "Kinesiología", durationMin: 45, priceCents: 1500000, description: null },
          { id: "s2", name: "Drenaje", durationMin: 30, priceCents: null, description: null },
        ],
        hours: [{ dow: 1, startMin: 540, endMin: 780 }],
        photoUrl: null,
        bio: null,
      },
      {
        id: "p2",
        name: "Tomás Paredes",
        specialty: null,
        license: null,
        bookingUrl: "/c/alameda-kine/booking?pro=p2",
        services: [{ id: "s1", name: "Kinesiología", durationMin: 45, priceCents: 1200000, description: "Sesión de 45 minutos." }],
        hours: [{ dow: 3, startMin: 600, endMin: 900 }],
        photoUrl: null,
        bio: null,
      },
    ],
    online: { bookingOpen: true },
    tier: "sitio",
    baseLayout: "partida",
    template: "clasica",
    instagram: "alameda.kine",
    visitNote: null,
    logoBoxed: false,
    images: { baseSide: null, cover: null, gallery: [] },
  };
  return clinicSiteSchema.parse({ ...base, ...over });
}

async function renderPage(lookup: ClinicSiteLookup): Promise<string> {
  state.lookup = lookup;
  return renderToStaticMarkup((await SedeDigitalPage({ params: { slug: "alameda-kine" } })) as ReactElement);
}

beforeEach(() => {
  state.lookup = null;
});

describe("[GA-SIT-R01] cada nivel y estilo monta su componente", () => {
  it("Base «Centrada» y «Partida», Sitio «Precisa»: la página real monta el componente de cada uno", async () => {
    expect(await renderPage(site({ tier: "base", template: null, baseLayout: "centrada" }))).toContain('data-mock="base-centrada"');
    expect(await renderPage(site({ tier: "base", template: null, baseLayout: "partida" }))).toContain('data-mock="base-partida"');
    expect(await renderPage(site({ template: "precisa" }))).toContain('data-mock="precisa"');
  });

  it("matriz pura: Base manda sobre el estilo; los estilos que no existen se pintan con «Precisa» (recorte del 21-nov)", () => {
    expect(siteDesignOf({ tier: "base", baseLayout: "centrada", template: null })).toBe("base-centrada");
    expect(siteDesignOf({ tier: "base", baseLayout: "partida", template: null })).toBe("base-partida");
    // Un DTO de Base con estilo (no debería existir, [GA-SIT-K12]) sigue siendo Base: el nivel manda.
    expect(siteDesignOf({ tier: "base", baseLayout: "partida", template: "precisa" })).toBe("base-partida");
    expect(siteDesignOf({ tier: "sitio", baseLayout: "partida", template: "clasica" })).toBe("clasica");
    expect(siteDesignOf({ tier: "sitio", baseLayout: "partida", template: "precisa" })).toBe("precisa");
    expect(siteDesignOf({ tier: "sitio", baseLayout: "partida", template: "calida" })).toBe("precisa");
    expect(siteDesignOf({ tier: "sitio", baseLayout: "partida", template: "editorial" })).toBe("precisa");
  });
});

describe("[GA-SIT-R02] sin estilo se pinta Base", () => {
  it("Sitio sin `template` (no hay con qué pintarlo) → la variante de Base que eligió el consultorio", async () => {
    expect(siteDesignOf({ tier: "sitio", baseLayout: "centrada", template: null })).toBe("base-centrada");
    const html = renderToStaticMarkup(<SiteView site={site({ template: null, baseLayout: "centrada" })} />);
    expect(html).toContain('data-mock="base-centrada"');
    expect(html).not.toContain('data-surface="sede"'); // no cae al clásico
  });
});

describe("[GA-SIT-R03] la página sigue estática (C-SIT6) y el clásico no cambia (C-SIT14)", () => {
  it("force-static, revalidate 600, sin dynamicParams, sin cookies, headers ni query", () => {
    expect(pageModule.dynamic).toBe("force-static");
    expect(pageModule.revalidate).toBe(600);
    expect(pageModule.generateStaticParams()).toEqual([]);
    expect("dynamicParams" in pageModule).toBe(false);
    for (const f of ["app/(sede)/[slug]/page.tsx", "components/sede/site-view.tsx"]) {
      const code = src(f).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
      expect(code, f).not.toMatch(/\bcookies\s*\(|\bheaders\s*\(|searchParams|next\/headers/);
    }
  });

  it("template NULL (clasica): la página es exactamente el JSON-LD + el `SedePage` de hoy", async () => {
    const legacy = site();
    const html = await renderPage(legacy);
    const sede = renderToStaticMarkup(<SedePage site={legacy} />);
    expect(html.endsWith(sede)).toBe(true);
    expect(html.slice(0, html.length - sede.length)).toMatch(/^<script type="application\/ld\+json">[^<]*<\/script>$/);
  });

  it("404 y alias siguen igual: null → notFound, alias → 308 sin query", async () => {
    await expect(renderPage(null)).rejects.toMatchObject({ digest: "NEXT_NOT_FOUND" });
    await expect(renderPage({ redirectTo: "alameda-kine" })).rejects.toMatchObject({ digest: "NEXT_REDIRECT;replace;/alameda-kine;308;" });
  });
});

describe("[GA-SIT-R04] la isla `sitio-live`", () => {
  const ISLAND = "components/sede/sitio/sitio-live.tsx";
  it("es de cliente, solo importa react y pesa ≤ 1 kB gz (sin comentarios)", () => {
    const code = src(ISLAND);
    expect(code.trimStart().startsWith('"use client"')).toBe(true);
    const imports = [...code.matchAll(/^import[^;]*from\s+"([^"]+)"/gm)].map((m) => m[1]);
    expect(imports.every((i) => i === "react")).toBe(true);
    const stripped = code.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
    expect(gzipSync(stripped).length).toBeLessThanOrEqual(1024);
  });

  it("el día de hoy sale de Argentina con zona explícita, no del host", () => {
    expect(src(ISLAND)).toContain('timeZone: "America/Argentina/Buenos_Aires"');
  });
});

describe("[GA-SIT-R05] servicios del consultorio (lista única con «desde»)", () => {
  it("un servicio por id, con el precio más bajo y «desde» si varía entre profesionales", () => {
    const list = siteServiceList(site());
    expect(list.map((x) => x.id)).toEqual(["s1", "s2"]);
    expect(list[0]).toMatchObject({ priceCents: 1200000, priceFrom: true, description: "Sesión de 45 minutos.", practitionerIds: ["p1", "p2"] });
    expect(servicePriceLabel(list[0])).toBe(`desde ${formatARS(1200000)}`);
    expect(list[1]).toMatchObject({ priceCents: null, priceFrom: false });
    expect(servicePriceLabel(list[1])).toBeNull();
  });
});

describe("[GA-SIT-R06] piezas compartidas", () => {
  it("«Sacar turno» e «Ingresar» solo con el turnero abierto; «Ingresar» va al portal del consultorio", () => {
    const open = renderToStaticMarkup(<><BookCta site={site()} className="b" /><LoginCta site={site()} className="l" /></>);
    expect(open).toContain('href="/c/alameda-kine/booking"');
    expect(open).toContain(`href="${siteLoginHref("alameda-kine")}"`);
    expect(open).toContain(SITE_COPY.login);
    const closed = site({ online: { bookingOpen: false }, practitioners: [] });
    expect(renderToStaticMarkup(<><BookCta site={closed} /><LoginCta site={closed} /></>)).toBe("");
  });

  it("horarios: tabla con th scope y cada fila con su `data-site-dow` (lo usa la isla para «hoy»)", () => {
    const html = renderToStaticMarkup(<HoursTable site={site()} />);
    expect(html).toContain('<th scope="row"');
    expect(html.match(/data-site-dow="\d"/g)).toHaveLength(7);
    expect(renderToStaticMarkup(<HoursTable site={site({ practitioners: [] })} />)).toBe("");
  });

  it("contacto: WhatsApp, teléfono e Instagram del consultorio; los externos avisan la pestaña nueva", () => {
    const html = renderToStaticMarkup(<ContactChannels site={site()} />);
    expect(html).toContain("https://www.instagram.com/alameda.kine/");
    expect(html).toContain('href="tel:');
    expect(html.match(/target="_blank"/g)).toHaveLength(2);
    expect(html.match(/se abre en otra pestaña/g)).toHaveLength(2);
    expect(renderToStaticMarkup(<ContactChannels site={site({ contact: { phone: null, whatsapp: null }, instagram: null })} />)).toBe("");
  });

  it("sedes con indicaciones y mapa; pie con © y el crédito de la plataforma", () => {
    const loc = renderToStaticMarkup(<LocationList site={site()} />);
    expect(loc).toContain("Tocá el timbre 3 A.");
    expect(loc).toContain('href="https://maps.example/x"');
    const foot = renderToStaticMarkup(<SiteFooter site={site()} />);
    expect(foot).toContain("© Alameda Kinesiología");
    expect(foot).toContain("data-platform-credit");
  });
});
