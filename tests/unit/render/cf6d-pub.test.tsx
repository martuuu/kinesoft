import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/public-booking", () => ({
  listPublicSlots: vi.fn(async () => []),
  listPublicSlotWindow: vi.fn(async () => ({ days: [], nextFrom: null, reachedEnd: true, skippedFrom: null })),
  findFirstPublicSlot: vi.fn(async () => null),
  submitPublicBooking: vi.fn(),
}));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { SedePage } from "@/components/sede/sede-page";
import { PublicBookingWizard } from "@/components/booking/public-booking-wizard";
import { PractitionerStep } from "@/components/booking/wizard/practitioner-step";
import type { ClinicSite, ClinicSitePractitioner } from "@/lib/clinic-site-types";
import type { PublicClinic } from "@/lib/public-booking-types";

/**
 * CF6d (QF-PUB, contrato C-QF-PUB del §37.3) · superficies públicas en celular. Feedback del cliente del 18-nov
 * (`error.jpeg`, TMP a 390 px): en el turnero el encabezado en cápsula (`border-radius: 999px` + `flex-wrap`) se hacía
 * una cápsula gigante con el horario y «Iniciar sesión» abajo; arriba del título se repetía el nombre del consultorio;
 * el stepper cortaba «4 Tus datos» a una segunda línea; y los profesionales iban de a uno por fila (sede y turnero).
 *
 * Solo CSS y markup (0 kB de JS nuevo). La capa unit no tiene layout: el contrato es el CSS que sirve Next (se lee como
 * texto, sin comentarios) más el markup real (`renderToStaticMarkup`, sin mocks del componente). La verificación visual
 * a 390 y 1366 la hace QF-E2E-B en W4.
 */
const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const noComments = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, "");
const SEDE_CSS = noComments(read("components/sede/sede.module.css"));
const BOOKING_CSS = noComments(read("components/booking/public-booking.module.css"));
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Contenido de cada `@media <query> { … }` (con llaves anidadas), concatenado. */
function media(css: string, query: string): string {
  const head = `@media ${query} {`;
  let out = "";
  let from = 0;
  for (;;) {
    const i = css.indexOf(head, from);
    if (i < 0) break;
    let depth = 1;
    let j = i + head.length;
    while (depth > 0 && j < css.length) {
      if (css[j] === "{") depth++;
      else if (css[j] === "}") depth--;
      j++;
    }
    out += css.slice(i + head.length, j - 1) + "\n";
    from = j;
  }
  return out;
}
/** El CSS sin ningún bloque `@media` (las reglas que valen en todo ancho). */
function topLevel(css: string): string {
  let out = "";
  let i = 0;
  while (i < css.length) {
    const m = css.indexOf("@media", i);
    if (m < 0) return out + css.slice(i);
    out += css.slice(i, m);
    let j = css.indexOf("{", m) + 1;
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
/** Cuerpo de la regla cuyo selector es EXACTAMENTE `selector` (al principio de línea o después de `{`/`}`). */
function rule(css: string, selector: string): string {
  const m = css.match(new RegExp(`(?:^|[\\n{}])\\s*${esc(selector)}\\s*\\{([^}]*)\\}`));
  expect(m, `no hay regla «${selector}»`).not.toBeNull();
  return m![1];
}
const hasRule = (css: string, selector: string) => new RegExp(`(?:^|[\\n{}])\\s*${esc(selector)}\\s*\\{`).test(css);
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

const PHONE = "(max-width: 767px)";
const TURNERO_PHONE = "(max-width: 560px)";

// ── Sede ────────────────────────────────────────────────────────────────────────────────────────────────────────────
const svc = (id: string, name: string) => ({ id, name, durationMin: 45, priceCents: null, description: null });
function pro(id: string, name: string, n: number): ClinicSitePractitioner {
  return {
    id,
    name,
    specialty: "Osteopatía",
    license: "MN 12345",
    bookingUrl: `/c/tmp/booking?pro=${id}`,
    services: Array.from({ length: n }, (_, i) => svc(`${id}-s${i}`, `Servicio ${i + 1} de ${id}`)),
    hours: [],
    photoUrl: null,
    bio: null,
  };
}
function site(practitioners: ClinicSitePractitioner[]): ClinicSite {
  return {
    slug: "tmp",
    name: "TMP",
    palette: "tmp",
    tagline: null,
    description: null,
    logoUrl: null,
    contact: { phone: null, whatsapp: null },
    locations: [],
    openingSummary: null,
    coverages: [],
    bookingUrl: "/c/tmp/booking",
    practitioners,
    online: { bookingOpen: true },
    // GA SIT-K: campos del DTO por niveles (Sitio clásico = la sede de antes de los niveles).
    tier: "sitio",
    baseLayout: "partida",
    template: "clasica",
    instagram: null,
    visitNote: null,
    logoBoxed: false,
    images: { baseSide: null, cover: null, gallery: [] },
  };
}
function prosOf(html: string): string {
  const start = html.indexOf('id="profesionales"');
  expect(start).toBeGreaterThan(0);
  return html.slice(start, html.indexOf("</section>", start));
}
const articles = (html: string): string[] => html.match(/<article[\s\S]*?<\/article>/g) ?? [];

describe("[CF6D-PUB] sede `/<slug>` · profesionales de 2 en 2 / 4 en 4", () => {
  it("[CF6D-PUB1] .pros: 2 columnas en < 768, 3 en 768-1023 y 4 desde 1024 (nunca 1 columna)", () => {
    expect(rule(topLevel(SEDE_CSS), ".pros")).toMatch(/grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
    expect(rule(media(SEDE_CSS, "(min-width: 768px)"), ".pros")).toMatch(/grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
    expect(rule(media(SEDE_CSS, "(--k-desktop)"), ".pros")).toMatch(/grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/);
    // El «1 columna en celular» de antes no vuelve por ningún lado.
    expect(media(SEDE_CSS, PHONE)).not.toMatch(/\.pros\s*\{[^}]*grid-template-columns:\s*1fr/);
    // Orden: el de antes (createdAt asc, lo arma el server); sin destacados.
    const html = prosOf(renderToStaticMarkup(<SedePage site={site([pro("b", "Beto Gómez", 1), pro("a", "Ana Pérez", 1)])} />));
    expect(html.indexOf("Beto Gómez")).toBeLessThan(html.indexOf("Ana Pérez"));
    expect(html).not.toMatch(/destacad/i);
  });

  it("[CF6D-PUB2] tarjeta vertical: foto arriba (tercio superior, HF-WEB2), nombre, especialidad, matrícula, hasta 3 servicios + «y N más» y el botón al pie", () => {
    const html = prosOf(renderToStaticMarkup(<SedePage site={site([pro("a", "Ana Pérez", 5), pro("b", "Beto Gómez", 3)])} />));
    const [ana, beto] = articles(html);
    // Orden de lectura: foto → h3 → especialidad → matrícula → servicios → botón.
    const at = (s: string, needle: string | RegExp) => (typeof needle === "string" ? s.indexOf(needle) : s.search(needle));
    // [HF-WEB2] (29-nov) la foto ya no es el marco de 96 de `PractitionerPhoto`: es el tercio de arriba (`.proMedia`).
    expect(at(ana, /class="[^"]*_proMedia_/)).toBeGreaterThan(-1);
    expect(at(ana, /class="[^"]*_proMedia_/)).toBeLessThan(at(ana, "Ana Pérez</h3>"));
    expect(at(ana, "Ana Pérez</h3>")).toBeLessThan(at(ana, "Osteopatía"));
    expect(at(ana, "Osteopatía")).toBeLessThan(at(ana, "Matrícula"));
    expect(at(ana, "Matrícula")).toBeLessThan(at(ana, "Servicio 1 de a"));
    expect(at(ana, "Servicio 1 de a")).toBeLessThan(at(ana, "Sacar turno con"));
    // Recorte: 5 servicios → 3 + «y 2 más»; 3 servicios → los 3, sin «más».
    expect(ana).toContain("Servicio 3 de a");
    expect(ana).not.toContain("Servicio 4 de a");
    expect(text(ana)).toContain("y 2 más");
    expect(beto).toContain("Servicio 3 de b");
    expect(text(beto)).not.toMatch(/y \d+ más/);

    const top = topLevel(SEDE_CSS);
    // Vertical: la cabeza en columna (foto arriba) y el botón al pie, alineado entre tarjetas de la misma fila
    // (la grilla estira las tarjetas al alto de la fila y `margin-top: auto` empuja el botón abajo).
    expect(rule(top, ".pro")).toMatch(/display:\s*flex/);
    expect(rule(top, ".pro")).toMatch(/flex-direction:\s*column/);
    expect(rule(top, ".proBody")).toMatch(/flex-direction:\s*column/);
    expect(rule(top, ".proCta")).toMatch(/margin-top:\s*auto/);
    // [HF-WEB2] La foto sigue al ancho de la tarjeta (3:2): sin el `zoom` del marco de 96.
    expect(rule(top, ".proMedia")).toMatch(/aspect-ratio:\s*3\s*\/\s*2/);
    // Tokens: sin hex de TMP (PH-U2-5b) y sin el `justify-self: start` del botón de la tarjeta horizontal.
    expect(read("components/sede/sede.module.css")).not.toMatch(/1a436c|53a0aa/i);
    expect(SEDE_CSS).not.toMatch(/\.pro \.proCta\s*\{\s*justify-self:\s*start/);
  });
});

// ── Turnero ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const tpro = (id: string, extra: object = {}) => ({ id, name: `Lic. ${id}`, specialty: null, licenseNumber: null, yearsExp: null, ...extra });
const SUMMARY = "Lun 8 a 16 · Mar 9 a 14 y 17 a 20 · Mié y jue 9 a 20 · Vie 9 a 15";
function clinic(nPros = 2, locs = 1): PublicClinic {
  const locations = [
    { id: "L1", name: "Centro", address: "Av. Pellegrini 1200", addressLine2: null, city: "Rosario", province: null, isPrimary: true },
    { id: "L2", name: "Fisherton", address: "Eva Perón 8000", addressLine2: null, city: "Rosario", province: null, isPrimary: false },
  ].slice(0, locs);
  return {
    slug: "tmp",
    name: "Consultorio TMP",
    legalName: null,
    palette: "tmp",
    openingSummary: SUMMARY,
    practitioners: ["Ana", "Beto", "Caro"].slice(0, nPros).map((id) => tpro(id, { locationIds: ["L1"], acceptedInsurerIds: ["P"] })),
    services: [{ id: "S", name: "Sesión", description: null, durationMin: 45, priceCents: 1500000, practitionerId: null, practitionerIds: ["Ana", "Beto", "Caro"] }],
    locations,
    insurers: [{ id: "P", name: "Particular", isParticular: true }],
  };
}
const wizard = (c: PublicClinic) => renderToStaticMarkup(<PublicBookingWizard clinic={c} session={null} prefill={null} />);
/** El `<header>` del turnero (la cápsula). */
const navOf = (html: string) => html.slice(html.indexOf("<header"), html.indexOf("</header>"));

describe("[CF6D-PUB] turnero en celular (< 561 px)", () => {
  it("[CF6D-PUB3] header compacto: radio --r-lg, marca + nombre (elipsis) + «Iniciar sesión» en una fila, horario en una línea con elipsis", () => {
    const phone = media(BOOKING_CSS, TURNERO_PHONE);
    // Sin cápsula en celular; desde 561, la de hoy (la regla base no cambia).
    expect(rule(phone, ".nav")).toMatch(/border-radius:\s*var\(--r-lg\)/);
    expect(rule(topLevel(BOOKING_CSS), ".nav")).toMatch(/border-radius:\s*999px/);
    // Fila 1: la marca se achica (base 0: no empuja «Iniciar sesión» a otra línea) y el link no se parte.
    expect(rule(phone, ".navBrand")).toMatch(/flex:\s*1 1 0/);
    expect(rule(phone, ".navLogin")).toMatch(/flex:\s*none/);
    expect(rule(phone, ".navLogin")).toMatch(/white-space:\s*nowrap/);
    // Fila 2: el horario va después del link y ocupa toda la fila; el texto en una línea con elipsis.
    expect(rule(phone, ".navHours")).toMatch(/order:\s*1/);
    expect(rule(phone, ".navHours")).toMatch(/flex:\s*1 1 100%/);
    const hoursText = rule(phone, ".navHoursText");
    for (const d of [/white-space:\s*nowrap/, /overflow:\s*hidden/, /text-overflow:\s*ellipsis/]) expect(hoursText).toMatch(d);
    expect(rule(topLevel(BOOKING_CSS), ".navClinic")).toMatch(/text-overflow:\s*ellipsis/);
    // 44 px del link (VX-Z) siguen.
    expect(rule(topLevel(BOOKING_CSS), ".navLink")).toMatch(/min-height:\s*44px/);

    const nav = navOf(wizard(clinic()));
    // El texto completo queda en el DOM (lector de pantalla) y en `title` (puntero).
    expect(nav).toContain(`title="${SUMMARY}"`);
    expect(text(nav)).toContain(`Horario de atención: ${SUMMARY}`);
    expect(nav).toMatch(/class="[^"]*_navHoursText_[^"]*">[^<]*Lun 8 a 16/);
    expect(nav).toMatch(/<a[^>]*class="[^"]*_navLogin_[^"]*"[^>]*href="\/portal"[^>]*>Iniciar sesión<\/a>|<a[^>]*href="\/portal"[^>]*class="[^"]*_navLogin_[^"]*"[^>]*>Iniciar sesión<\/a>/);
  });

  it("[CF6D-PUB4] sin el eyebrow que repetía el nombre del consultorio arriba del título", () => {
    const html = wizard(clinic());
    const head = html.slice(html.indexOf('class="_head_'), html.indexOf("</h1>"));
    expect(head.length).toBeGreaterThan(0);
    expect(head).not.toContain("Consultorio TMP");
    expect(html).not.toMatch(/class="[^"]*_eyebrow_/);
    expect(hasRule(BOOKING_CSS, ".eyebrow")).toBe(false);
    // El nombre sigue en el header (marca) y en el resumen («Consultorio»).
    expect(navOf(html)).toContain("Consultorio TMP");
  });

  it("[CF6D-PUB5] stepper de una línea: «Paso 1 de 4 · Profesional» + 4 puntos; desde 561, el de hoy", () => {
    const html = wizard(clinic());
    expect(html).toMatch(/<p class="[^"]*_stepsNow_[^"]*" aria-hidden="true">Paso 1 de 4 · Profesional<\/p>/);
    // 4 pasos en la lista (los puntos), con su etiqueta para el lector de pantalla.
    const ol = html.slice(html.indexOf('aria-label="Pasos de la reserva"'), html.indexOf("</ol>"));
    expect(ol.match(/<li\b/g)).toHaveLength(4);
    expect(ol.match(/class="[^"]*_stepLabel_/g)).toHaveLength(4);
    expect(ol).toContain('aria-current="step"');
    // Con un solo profesional el paso «Profesional» no existe: 3 pasos y arranca en Servicio.
    expect(wizard(clinic(1))).toMatch(/>Paso 1 de 3 · Servicio<\/p>/);

    const phone = media(BOOKING_CSS, TURNERO_PHONE);
    expect(rule(phone, ".stepsBar")).toMatch(/display:\s*flex/);
    expect(rule(phone, ".stepsNow")).toMatch(/white-space:\s*nowrap/);
    expect(rule(phone, ".stepsNow")).toMatch(/text-overflow:\s*ellipsis/);
    expect(rule(phone, ".steps")).toMatch(/flex-wrap:\s*nowrap/);
    // La etiqueta de cada punto queda solo para el lector (recorte visual, no `display: none`).
    expect(rule(phone, ".stepLabel")).toMatch(/clip-path:\s*inset\(50%\)/);
    expect(rule(phone, ".stepLabel")).not.toMatch(/display:\s*none/);
    // Desde 561 px: la línea compacta no se ve y la lista es la de hoy (puntos de 26 px con número y etiqueta).
    expect(rule(topLevel(BOOKING_CSS), ".stepsNow")).toMatch(/display:\s*none/);
    expect(rule(topLevel(BOOKING_CSS), ".stepDot")).toMatch(/width:\s*26px/);
    expect(rule(topLevel(BOOKING_CSS), ".steps")).toMatch(/flex-wrap:\s*wrap/);
  });

  it("[CF6D-PUB6] paso 1 con .proGrid (2 columnas en celular, foto 64 arriba, «Primer turno» a todo el ancho); .grid2 intacto", () => {
    const c = clinic(3, 2);
    const html = renderToStaticMarkup(
      <PractitionerStep clinic={c} filters={{ insurerId: null, locationId: null }} onFiltersChange={() => {}} mode="pick" value={null} onPick={() => {}} onAny={() => {}} />
    );
    // El filtro de sedes sigue en .grid2; la grilla de profesionales es la clase nueva.
    const sedes = html.slice(html.indexOf("¿En qué sede?"), html.indexOf("Me da igual"));
    expect(sedes).toMatch(/class="[^"]*_grid2_/);
    // El contenedor que abre justo antes del botón «Primer turno disponible».
    const anyBtn = html.lastIndexOf("<button", html.indexOf("Primer turno disponible"));
    const grid = html.slice(html.lastIndexOf("<div", anyBtn));
    expect(grid).toMatch(/^<div class="[^"]*_proGrid_[^"]*">/);
    expect(grid).not.toMatch(/^<div class="[^"]*_grid2_/);
    expect(html.match(/class="[^"]*_proGrid_/g)).toHaveLength(1);
    // «Primer turno disponible» primero y a todo el ancho; después, cada profesional con su foto de 64.
    expect(grid.indexOf("Primer turno disponible")).toBeLessThan(grid.indexOf("Lic. Ana"));
    expect(grid).toMatch(/<button[^>]*class="[^"]*_wide_[^"]*"[^>]*>[\s\S]*?Primer turno disponible/);
    expect(grid.match(/style="width:64px;height:64px"/g)).toHaveLength(3);

    const top = topLevel(BOOKING_CSS);
    expect(rule(top, ".proGrid")).toMatch(/grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
    // En celular la tarjeta es vertical (foto arriba); desde 561, la fila de hoy (foto a la izquierda).
    expect(rule(media(BOOKING_CSS, TURNERO_PHONE), ".proChoice")).toMatch(/flex-direction:\s*column/);
    expect(rule(top, ".proChoice")).not.toMatch(/flex-direction/);
    // .grid2 sin tocar: 1 columna y 2 desde 561 (lo usan «Tus datos» y el filtro de sedes).
    // HF-TRN (29-nov, a propósito): `.grid2` suma `align-items: start` para que el input del Email no baje al lado del
    // Celular (que tiene la ayuda «Se guarda como …»). Columnas y gap siguen iguales; el comentario (y la línea vacía que deja) se saca antes de comparar.
    expect(rule(top, ".grid2").replace(/\s*\/\*[\s\S]*?\*\//g, "").replace(/\n[ \t]*(?=\n)/g, "")).toBe(
      "\n  display: grid;\n  grid-template-columns: minmax(0, 1fr);\n  gap: var(--space-3);\n  align-items: start;\n"
    );
    expect(rule(media(BOOKING_CSS, "(min-width: 561px)"), ".grid2")).toMatch(/^\s*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);\s*$/);
    expect(media(BOOKING_CSS, TURNERO_PHONE)).not.toMatch(/\.grid2/);
    // Tokens: sin hex de TMP ni rgba celeste nuevo (el conteo de [CF3-ZF4b1] sigue en 11).
    expect(read("components/booking/public-booking.module.css")).not.toMatch(/1a436c|53a0aa/i);
    expect(BOOKING_CSS.replace(/\s+/g, "").match(/rgba\(31,79,190/g)).toHaveLength(11);
  });

  it("[CF6D-PUB7] ZB-3: «MN» y el número de matrícula nunca se separan (espacio duro), con la especialidad delante", () => {
    const c = clinic(1);
    c.practitioners = [tpro("Ana", { locationIds: ["L1"], acceptedInsurerIds: ["P"], specialty: "Kinesiología", licenseNumber: "12345" })];
    const html = renderToStaticMarkup(
      <PractitionerStep clinic={c} filters={{ insurerId: null, locationId: null }} onFiltersChange={() => {}} mode="pick" value={null} onPick={() => {}} onAny={() => {}} />
    );
    expect(html).toContain("Kinesiología · MN\u00a012345");
    expect(html).not.toContain("MN 12345");
  });
});
