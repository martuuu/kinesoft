import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { clinicSiteSchema, type ClinicSite, type ClinicSitePractitioner } from "@/lib/clinic-site-types";
import { weeklyHoursOf } from "@/lib/clinic-site-logic";
import { publicOpeningRanges } from "@/lib/opening-hours-summary";
import { PrecisaSite } from "@/components/sede/sitio/precisa/precisa-site";
import { precisaWeek, proSchedule } from "@/components/sede/sitio/precisa/precisa-copy";
import { formatARS } from "@/lib/format";

/**
 * GA SIT-RP (corrida 6, W2b; `wip-20/ga-c6-design.md` §4.5 y §8 W2) · el Sitio «Precisa». Render del componente REAL
 * con DTOs validados por `clinicSiteSchema` (el contrato cerrado): nada se mockea.
 */
const ROOT = join(__dirname, "../../..");
const DIR = join(ROOT, "components/sede/sitio/precisa");

const pro = (over: Partial<ClinicSitePractitioner> = {}): ClinicSitePractitioner => ({
  id: "p1",
  name: "Lic. Julieta Arroyo",
  specialty: "Kinesiología deportiva",
  license: "4.812",
  bookingUrl: "/c/alameda-kine/booking?pro=p1",
  services: [{ id: "s1", name: "Kinesiología", durationMin: 45, priceCents: 1800000, description: "Sesión individual." }],
  hours: [
    { dow: 1, startMin: 480, endMin: 840 },
    { dow: 3, startMin: 480, endMin: 840 },
  ],
  photoUrl: null,
  bio: "Acompaña la vuelta a la actividad.",
  ...over,
});

function site(over: Partial<ClinicSite> = {}): ClinicSite {
  const s: ClinicSite = {
    slug: "alameda-kine",
    name: "Alameda Kinesiología",
    palette: "mint",
    tagline: "Kinesiología en Rosario",
    description: "Un equipo que trabaja en conjunto.",
    logoUrl: null,
    contact: { phone: "0341 555-0142", whatsapp: "341 555-0188" },
    locations: [
      { name: "Sede Echesortu", address: "Mendoza 3840", city: "Rosario", province: "Santa Fe", mapsUrl: "https://www.google.com/maps/search/?api=1&query=x", arrivalNote: "Entrada con rampa." },
      { name: "Sede Fisherton", address: "Brassey 8215", city: "Rosario", province: "Santa Fe", mapsUrl: null, arrivalNote: null },
    ],
    openingSummary: "Lunes y miércoles de 8 a 20 h",
    coverages: ["OSDE", "Galeno"],
    bookingUrl: "/c/alameda-kine/booking",
    practitioners: [
      pro(),
      pro({
        id: "p2",
        name: "Lic. Matías Ferreyra",
        bookingUrl: "/c/alameda-kine/booking?pro=p2",
        services: [
          { id: "s1", name: "Kinesiología", durationMin: 45, priceCents: 2000000, description: null },
          { id: "s2", name: "Evaluación inicial", durationMin: 30, priceCents: null, description: null },
        ],
        hours: [{ dow: 2, startMin: 840, endMin: 1200 }],
        bio: null,
      }),
    ],
    online: { bookingOpen: true },
    tier: "sitio",
    baseLayout: "partida",
    template: "precisa",
    instagram: "alameda.kine",
    visitNote: null,
    logoBoxed: false,
    images: { baseSide: null, cover: null, gallery: [] },
    ...over,
  };
  return clinicSiteSchema.parse(s);
}

/** El de pocos datos (prototipo `?c=salvatierra&bare=1` y el pendiente de SIT-R0): 1 profesional, sin OS ni teléfono. */
function bare(over: Partial<ClinicSite> = {}): ClinicSite {
  return site({
    slug: "salvatierra",
    name: "Salvatierra Osteopatía",
    palette: "tmp",
    tagline: null,
    description: null,
    contact: { phone: null, whatsapp: null },
    locations: [{ name: "Consultorio", address: "Obispo Trejo 1180, 3.º A", city: "Córdoba", province: "Córdoba", mapsUrl: "https://www.google.com/maps/search/?api=1&query=y", arrivalNote: null }],
    openingSummary: null,
    coverages: [],
    instagram: null,
    practitioners: [
      pro({
        id: "f1",
        name: "Lic. Federico Salvatierra",
        bookingUrl: "/c/salvatierra/booking?pro=f1",
        license: null,
        bio: null,
        services: [{ id: "o1", name: "Osteopatía", durationMin: 60, priceCents: null, description: null }],
        hours: [1, 3, 5].map((dow) => ({ dow, startMin: 540, endMin: 1080 })),
      }),
    ],
    ...over,
  });
}

const html = (s: ClinicSite) => renderToStaticMarkup(<PrecisaSite site={s} />);
const sections = (h: string) => [...h.matchAll(/<section[^>]*id="([a-z]+)"[^>]*>([\s\S]*?)<\/section>/g)].map((m) => ({ id: m[1], body: m[2] }));

describe("[GA-SIT-RP] Sitio «Precisa»", () => {
  it("[GA-SIT-RP1] con el consultorio de pocos datos no queda ninguna sección vacía ni un link a una que no está", () => {
    const h = html(bare());
    const ids = sections(h).map((x) => x.id);
    expect(ids).toEqual(["profesionales", "servicios", "horarios", "visita"]);
    for (const x of sections(h)) expect(x.body.replace(/<[^>]+>/g, "").trim().length, x.id).toBeGreaterThan(20);
    // Sin OS no hay sección ni la frase «Atendemos de forma particular» (con el interruptor apagado sería falsa).
    expect(h).not.toContain('id="coberturas"');
    expect(h).not.toMatch(/forma particular|Coberturas/);
    expect(h).not.toContain('href="#coberturas"');
    expect(h).not.toContain('href="#contacto"');
    // Sin chat: el botón del encabezado y el del dock son solo «Sacar turno».
    expect(h).not.toMatch(/wa\.me/);
  });

  it("[GA-SIT-RP2] ningún precio con `showPrices` apagado (el DTO lo trae null): ni $, ni columna «Valor», ni la nota de valores", () => {
    const s = site();
    const off = site({ practitioners: s.practitioners.map((p) => ({ ...p, services: p.services.map((x) => ({ ...x, priceCents: null })) })) });
    const h = html(off);
    expect(h).not.toContain("$");
    expect(h).not.toContain(">Valor<");
    expect(h).not.toContain("Valores para atención particular");
    // Prendido: «desde» con el más bajo entre los que lo dan.
    const on = html(s);
    expect(on).toContain(`desde ${formatARS(1800000)}`.replace(/ /g, " "));
    expect(on).toContain(">Valor<");
  });

  it("[GA-SIT-RP3] «Sacar turno con Julieta» lleva `?pro=` y el nombre completo en el aria-label", () => {
    const h = html(site()).replace(/<!-- -->/g, "");
    const tag = h.match(/<a[^>]*href="\/c\/alameda-kine\/booking\?pro=p1"[^>]*>[^<]*/)?.[0] ?? "";
    expect(tag).toContain('aria-label="Sacar turno con Lic. Julieta Arroyo"');
    expect(tag).toMatch(/>Sacar turno con Julieta$/);
  });

  it("[GA-SIT-RP4] sin hex literales ni imports prohibidos en el estilo; sin fotos (ni portada ni galería)", () => {
    for (const f of readdirSync(DIR)) {
      const src = readFileSync(join(DIR, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      expect(src, f).not.toMatch(/#[0-9a-f]{3,8}\b/i);
      expect(src, f).not.toMatch(/framer-motion|components\/ui\/(toast|modal|drawer)|next\/headers|cookies\(/);
    }
    const withPhotos = site({ images: { baseSide: null, cover: { url: "/alameda-kine/foto/abcdefghijklmnopqrstu-l.jpg", thumbUrl: "/x", width: 1600, height: 1200, focusX: 50, focusY: 50, caption: null }, gallery: [] } });
    expect(html(withPhotos)).not.toContain("<img");
  });

  it("[GA-SIT-RP5] contrato de SIT-R0: una h1, main#main, botones del encabezado marcados, dock e isla; turnero cerrado sin botones", () => {
    const h = html(site());
    expect(h.match(/<h1/g)).toHaveLength(1);
    expect(h).toMatch(/<main id="main" tabindex="-1"/);
    expect(h).toContain('data-site-design="precisa"');
    expect(h).toContain('data-palette="mint"');
    expect(h).toMatch(/data-site-hero-ctas=""[^>]*>[\s\S]*?Sacar turno/);
    expect(h).toContain("data-site-dock");
    expect(h).toContain('href="#main"');
    const closed = html(site({ online: { bookingOpen: false }, contact: { phone: null, whatsapp: null } }));
    expect(closed).not.toContain("data-site-dock");
    expect(closed).not.toContain("data-site-hero-ctas");
    expect(closed).not.toContain("/c/alameda-kine/booking\"");
    expect(closed).not.toContain(">Ingresar<");
  });

  it("[GA-SIT-RP6] horarios: lunes, miércoles y viernes de 9 a 18 → lunes a sábado, los demás «cerrado», sin domingo; filas con `data-site-dow`", () => {
    const h = html(bare());
    const rows = [...h.matchAll(/<tr data-site-dow="(\d)">([\s\S]*?)<\/tr>/g)].map((m) => [Number(m[1]), m[2]] as const);
    expect(rows.map((r) => r[0])).toEqual([1, 2, 3, 4, 5, 6]);
    for (const [dow, body] of rows) {
      if ([1, 3, 5].includes(dow)) expect(body, String(dow)).toContain("9–18");
      else expect(body, String(dow)).toContain("cerrado");
    }
    expect(h).toContain("Cada barra va de 9 a 18 h");
    expect(proSchedule(bare().practitioners[0])).toEqual([{ days: "Lun · Mié · Vie", label: "9–18" }]);
    // La barra ocupa la escala entera del consultorio (9 a 18).
    expect(precisaWeek(bare())!.rows[0].cells[0].ranges[0]).toMatchObject({ left: 0, width: 100 });
  });

  it("[GA-SIT-RP7] pendiente de SIT-R0: la tabla «lunes a sábado de 8 a 19» sale de la red de seguridad del turnero cuando el profesional NO tiene franjas en la base, no de las piezas", () => {
    // Con franjas reales (la sede con dirección incluida) se pinta lo cargado.
    const rows = [1, 3, 5].map((dow) => ({ practitionerId: "f1", dow, startMin: 540, endMin: 1080, validFrom: null, validUntil: null, locationActive: true }));
    const tenant = { businessHoursStart: 8, businessHoursEnd: 19 };
    const real = weeklyHoursOf(publicOpeningRanges({ practitionerIds: ["f1"], rows, tenant }), "2026-11-20");
    const h = html(bare({ practitioners: [{ ...bare().practitioners[0], hours: real }] }));
    expect(h).toContain("9–18");
    expect(h).not.toContain("8–19");
    expect(h).toContain('id="visita"');
    expect(h).toContain("Obispo Trejo 1180");
    // Sin ninguna fila (fixture que no las grabó, o snapshot armado antes de grabarlas): lunes a sábado con el horario
    // del consultorio. Es lo que el turnero OFRECE en ese caso (`FALLBACK_WORKING_DOWS`), así que no es falso.
    const fallback = weeklyHoursOf(publicOpeningRanges({ practitionerIds: ["f1"], rows: [], tenant }), "2026-11-20");
    expect([...new Set(fallback.map((r) => r.dow))]).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("[GA-SIT-RP8] servicios con descripción y duración; profesionales con presentación; sedes con indicaciones y mapa; contacto e Instagram", () => {
    const h = html(site());
    expect(h).toContain("Sesión individual.");
    expect(h).toContain("45 min");
    expect(h).toContain("Acompaña la vuelta a la actividad.");
    expect(h).toContain("Entrada con rampa.");
    expect(h).toContain("Ver en el mapa");
    expect(h).toContain("+ 1 sede");
    expect(h).toContain("@alameda.kine");
    expect(h).toContain('href="tel:');
    expect(sections(h).map((x) => x.id)).toEqual(["profesionales", "servicios", "horarios", "visita", "coberturas", "contacto"]);
  });
});
