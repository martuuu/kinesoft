import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { clinicSiteSchema, type ClinicSite } from "@/lib/clinic-site-types";
import { BaseCentered } from "@/components/sede/base/base-centered";
import { BaseSplit } from "@/components/sede/base/base-split";
import { SITE_COPY } from "@/components/sede/sede-copy";

/**
 * GA SIT-RB (corrida 6, W2b; `wip-20/ga-c6-design.md` §4.5, §4.6 y §8) · Base «Centrada» y «Partida». Se renderizan
 * los componentes REALES (server, sin mocks): el DTO es lo único que entra (C-SIT3/C-SIT6).
 */
const ROOT = join(__dirname, "../../..");
const src = (p: string) => readFileSync(join(ROOT, p), "utf8");

const PHOTO = {
  url: "/alameda-kine/foto/ck1-l.jpg",
  thumbUrl: "/alameda-kine/foto/ck1-s.jpg",
  width: 1600,
  height: 1600,
  focusX: 30,
  focusY: 70,
  caption: null,
};

/** Un DTO de Base como lo arma el servidor: sin profesionales, coberturas, descripción, galería, portada ni Instagram. */
function base(over: Partial<ClinicSite> = {}): ClinicSite {
  const b: ClinicSite = {
    slug: "alameda-kine",
    name: "Alameda Kinesiología",
    palette: "mint",
    tagline: "Kinesiología en Rosario",
    description: null,
    logoUrl: null,
    contact: { phone: "0341 4200000", whatsapp: "+5493415550000" },
    locations: [
      { name: "Centro", address: "Córdoba 1234", city: "Rosario", province: "Santa Fe", mapsUrl: "https://maps.example/x", arrivalNote: null },
    ],
    openingSummary: null,
    coverages: [],
    bookingUrl: "/c/alameda-kine/booking",
    practitioners: [],
    online: { bookingOpen: true },
    tier: "base",
    baseLayout: "partida",
    template: null,
    instagram: null,
    visitNote: null,
    logoBoxed: false,
    images: { baseSide: null, cover: null, gallery: [] },
  };
  return clinicSiteSchema.parse({ ...b, ...over });
}

const centered = (over: Partial<ClinicSite> = {}) => renderToStaticMarkup(<BaseCentered site={base({ baseLayout: "centrada", ...over })} />);
const split = (over: Partial<ClinicSite> = {}) => renderToStaticMarkup(<BaseSplit site={base(over)} />);
const count = (html: string, re: RegExp) => (html.match(re) ?? []).length;

describe("[GA-SIT-RB1] «Centrada» muestra la dirección y el WhatsApp; «Partida» no", () => {
  it("«Centrada»: dirección de la sede principal y el chat del consultorio", () => {
    const html = centered();
    expect(html).toContain('data-base-info=""');
    expect(html).toContain("Córdoba 1234 · Rosario, Santa Fe");
    expect(html).toMatch(/href="https:\/\/wa\.me\/[^"]+"[^>]*target="_blank"/);
  });

  it("«Centrada» toma la primera sede CON dirección; sin dirección ni celular no pinta la línea", () => {
    const html = centered({
      locations: [
        { name: "Sin datos", address: null, city: null, province: null, mapsUrl: null, arrivalNote: null },
        { name: "Norte", address: "Brassey 8215", city: "Rosario", province: "Santa Fe", mapsUrl: null, arrivalNote: null },
      ],
    });
    expect(html).toContain("Brassey 8215");
    // Un fijo cargado como WhatsApp no abre un chat (`sedeChannels`): no hay link.
    const none = centered({ locations: [], contact: { phone: null, whatsapp: "0341 4200000" } });
    expect(none).not.toContain("data-base-info");
    expect(none).not.toContain("wa.me");
  });

  it("«Partida»: ni dirección ni WhatsApp", () => {
    const html = split();
    expect(html).not.toContain("data-base-info");
    expect(html).not.toContain("Córdoba 1234");
    expect(html).not.toContain("wa.me");
  });
});

describe("[GA-SIT-RB2] sin turnero no hay «Sacar turno» (ni «Ingresar» ni la ayuda)", () => {
  for (const [name, render] of [
    ["Centrada", centered],
    ["Partida", split],
  ] as const) {
    it(`${name}: abierto → los dos botones y la ayuda; cerrado → nada de eso`, () => {
      const open = render();
      expect(open).toContain('href="/c/alameda-kine/booking"');
      expect(open).toContain(">Sacar turno<");
      expect(open).toContain(`>${SITE_COPY.login}<`);
      expect(open).toContain(SITE_COPY.loginHelp);
      const closed = render({ online: { bookingOpen: false } });
      expect(closed).not.toContain("/booking");
      expect(closed).not.toContain("Sacar turno");
      expect(closed).not.toContain(`>${SITE_COPY.login}<`);
      expect(closed).not.toContain(SITE_COPY.loginHelp);
      expect(closed).toContain("Alameda Kinesiología");
    });
  }
});

describe("[GA-SIT-RB3] logo JPG → recuadro; PNG → sin recuadro; sin logo → monograma", () => {
  it("«Partida» con imagen: JPG en recuadro, PNG suelto", () => {
    const jpg = split({ logoUrl: "/alameda-kine/logo?v=1", logoBoxed: true, images: { baseSide: PHOTO, cover: null, gallery: [] } });
    expect(jpg).toContain('data-base-logo="boxed"');
    expect(jpg).toContain('src="/alameda-kine/logo?v=1"');
    const png = split({ logoUrl: "/alameda-kine/logo?v=1", logoBoxed: false, images: { baseSide: PHOTO, cover: null, gallery: [] } });
    expect(png).toContain('data-base-logo="bare"');
    expect(png).not.toContain('data-base-logo="boxed"');
  });

  it("«Centrada» usa el mismo criterio; sin logo, el monograma (sin `<img>`)", () => {
    expect(centered({ logoUrl: "/alameda-kine/logo?v=1", logoBoxed: true })).toContain('data-base-logo="boxed"');
    const mono = centered();
    expect(mono).toContain('data-base-logo="mono"');
    expect(mono).toContain(">AK<");
    expect(mono).not.toContain("<img");
  });

  it("el logo es decorativo (el nombre está en la h1)", () => {
    expect(split({ logoUrl: "/alameda-kine/logo?v=1" })).toMatch(/<img[^>]*alt=""[^>]*src="\/alameda-kine\/logo\?v=1"|<img[^>]*src="\/alameda-kine\/logo\?v=1"[^>]*alt=""/);
  });
});

describe("[GA-SIT-RB4] una sola h1, landmarks, skip link y paleta", () => {
  for (const [name, render, design] of [
    ["Centrada", centered, "base-centrada"],
    ["Partida", split, "base-partida"],
  ] as const) {
    it(`${name}`, () => {
      const html = render({ palette: "coral" });
      expect(count(html, /<h1[\s>]/g)).toBe(1);
      expect(html).toMatch(/<h1[^>]*>Alameda Kinesiología<\/h1>/);
      expect(count(html, /<main[\s>]/g)).toBe(1);
      expect(html).toMatch(/<main id="main" tabindex="-1"/);
      expect(count(html, /<footer[\s>]/g)).toBe(1);
      // El pie no queda dentro de main (sería un footer de sección, no el contentinfo).
      expect(html.indexOf("<footer")).toBeGreaterThan(html.indexOf("</main>"));
      expect(html).toContain('href="#main"');
      expect(html).toContain(`data-site-design="${design}"`);
      expect(html).toContain('data-palette="coral"');
      // sky = sin atributo (como el clásico).
      expect(render({ palette: "sky" })).not.toContain("data-palette");
    });
  }

  it("server components sin JS: ni `use client` ni imports de superficies con JS", () => {
    for (const f of ["components/sede/base/base-centered.tsx", "components/sede/base/base-split.tsx"]) {
      const s = src(f);
      expect(s, f).not.toMatch(/^["']use client["']/m);
      expect(s, f).not.toMatch(/from ["'](framer-motion|@\/components\/ui\/(toast|modal|drawer)|next\/image)["']/);
    }
  });
});

// ── contraste WCAG 2.x ──────────────────────────────────────────────────────────────────────────────────────────
type RGB = [number, number, number];
const hexRgb = (h: string): RGB => [0, 2, 4].map((i) => parseInt(h.replace("#", "").slice(i, i + 2), 16)) as RGB;
const lum = (c: RGB) => {
  const [r, g, b] = c.map((v) => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: RGB, b: RGB) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
const WHITE: RGB = [255, 255, 255];

describe("[GA-SIT-RB5] «Partida»: imagen con medidas y foco, velo AA; sin imagen, el color", () => {
  it("con imagen: `<img>` con ancho, alto, srcSet de las dos variantes y el foco; y el velo encima", () => {
    const html = split({ images: { baseSide: PHOTO, cover: null, gallery: [] } });
    expect(html).toContain('data-base-side="photo"');
    const img = html.match(/<img[^>]*data-base-photo[^>]*>/)?.[0] ?? "";
    expect(img).toContain('src="/alameda-kine/foto/ck1-l.jpg"');
    expect(img).toContain('width="1600"');
    expect(img).toContain('height="1600"');
    expect(img).toContain("/alameda-kine/foto/ck1-s.jpg 800w");
    expect(img).toContain("/alameda-kine/foto/ck1-l.jpg 1600w");
    expect(img).toContain("object-position:30% 70%");
    expect(img).toContain('alt=""');
    expect(img).not.toContain('loading="lazy"');
    expect(html).toMatch(/class="[^"]*veil[^"]*" aria-hidden="true"/);
  });

  it("sin imagen: el color de la paleta y los arcos (sin `<img>` de foto)", () => {
    const html = split();
    expect(html).toContain('data-base-side="color"');
    expect(html).not.toContain("data-base-photo");
    expect(html).toMatch(/<svg[^>]*aria-hidden="true"[^>]*>(<circle[^>]*><\/circle>|<circle[^>]*\/>){4}<\/svg>/);
  });

  it("el velo es ≥ 85 % de --sky-800 donde va el texto, y el blanco da AA aun sobre una foto blanca, en todas las paletas", () => {
    const css = src("components/sede/base/base.module.css");
    const veil = css.slice(css.indexOf(".veil {"));
    expect(veil).toMatch(/var\(--sky-800\) 0%/);
    expect(veil).toMatch(/color-mix\(in srgb, var\(--sky-800\) 85%, transparent\)/);
    const globals = src("app/globals.css");
    const deeps = [...globals.matchAll(/--sky-800:\s*(#[0-9a-f]{6})/gi)].map((m) => m[1]);
    expect(deeps.length).toBeGreaterThanOrEqual(5);
    for (const hex of deeps) {
      const deep = hexRgb(hex);
      // Peor caso: foto blanca debajo del 85 % del velo.
      const mixed = deep.map((v) => Math.round(v * 0.85 + 255 * 0.15)) as RGB;
      expect(contrast(WHITE, mixed), hex).toBeGreaterThanOrEqual(4.5);
    }
  });
});
