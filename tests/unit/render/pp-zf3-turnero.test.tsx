/**
 * [PP-ZF3] Fixer de cierre de PP (12-nov), parte turnero. Hallazgos de ZB en `wip-20/pp-z-findings.md`:
 *
 *   [PP-ZF3-1]  ZB-1: el resultado del turnero (`/booking/<id>/ok|pending|failed`) y «Turnos online no disponibles» van
 *               con la paleta del consultorio (`data-palette` en el marco). Antes el wizard se veía coral y el resultado
 *               volvía al Celeste de la plataforma (botón, links, crédito).
 *   [PP-ZF3-12] ZB-12: el resumen del turnero en 24 h. Chrome (y el ICU de Node) formatea es-AR en 12 h:
 *               «lunes, 16 de noviembre, 11:30 a. m.», mientras el resultado y el portal van en 24 h.
 *   [PP-ZF3-14] ZB-14: las reglas de PP de `public-booking.module.css` («Para mí / Para otra persona», identidad bloqueada,
 *               «Más datos», contacto) con tokens de `globals.css`, no `rgba(15,30,51,…)` ni `#fff` literales.
 *
 * Símbolos reales con `renderToStaticMarkup` (sin DOM, sin mocks).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { BookingResult } from "@/components/booking/booking-result";
import { BookingFrame, BookingUnavailable } from "@/components/booking/booking-unavailable";
import { formatWhenAR } from "@/components/booking/wizard/shared";
import type { PublicBookingStatus } from "@/lib/public-booking-types";

const base: PublicBookingStatus = {
  bookingId: "bk_1",
  status: "CONFIRMED",
  paymentStatus: "UNPAID",
  tenantSlug: "palermo",
  tenantName: "Kinesiología Integral Palermo",
  serviceName: "Kinesiología",
  practitionerName: "Ana Pérez",
  scheduledFor: "2026-11-16T14:30:00.000Z",
  durationMin: 45,
  patientInitials: "VR",
  amountCents: 1_200_000,
  onlinePayment: false,
  palette: "coral",
};

/** El `div` raíz del marco (`data-surface="turnero"`) con sus atributos. */
const frameTag = (html: string) => html.match(/<div[^>]*data-surface="turnero"[^>]*>/)?.[0] ?? "";

describe("[PP-ZF3-1] ZB-1: el resultado del turnero con la paleta del consultorio", () => {
  it("ok / pending / failed: `data-palette` del consultorio en el marco", () => {
    for (const variant of ["ok", "pending", "failed"] as const) {
      const html = renderToStaticMarkup(<BookingResult initial={base} variant={variant} />);
      expect(frameTag(html), variant).toContain('data-palette="coral"');
    }
  });

  it("sky o una paleta desconocida: sin atributo (`:root` ya es sky), como el wizard (`paletteAttr`)", () => {
    for (const palette of ["sky", "no-existe", null]) {
      const html = renderToStaticMarkup(<BookingResult initial={{ ...base, palette }} variant="ok" />);
      expect(frameTag(html), String(palette)).not.toContain("data-palette");
    }
  });

  it("«Turnos online no disponibles» con la paleta del consultorio; el error del segmento (sin consultorio) sin paleta", () => {
    const closed = renderToStaticMarkup(
      <BookingUnavailable contact={{ name: "Osteo Sur", phone: null, whatsapp: null, email: null, palette: "mint" }} />,
    );
    expect(frameTag(closed)).toContain('data-palette="mint"');
    expect(frameTag(renderToStaticMarkup(<BookingFrame narrow>x</BookingFrame>))).not.toContain("data-palette");
  });
});

describe("[PP-ZF3-12] ZB-12: el resumen del turnero en 24 h y hora AR", () => {
  it("«lunes, 16 de noviembre, 11:30» (14:30 UTC = 11:30 AR), nunca «a. m.» / «p. m.»", () => {
    const s = formatWhenAR("2026-11-16T14:30:00.000Z");
    expect(s).toMatch(/16 de noviembre, 11:30$/);
    expect(s).not.toMatch(/[ap]\.\s?m\./i);
    // Tarde: 21:05 UTC = 18:05 AR (en 12 h sería «06:05 p. m.»).
    expect(formatWhenAR("2026-11-16T21:05:00.000Z")).toMatch(/18:05$/);
  });
});

describe("[PP-ZF3-14] ZB-14: las reglas de PP del turnero con tokens", () => {
  const CSS = readFileSync(resolve(process.cwd(), "components/booking/public-booking.module.css"), "utf8");
  /** Desde «Para mí / Para otra persona» hasta el hover del contacto (bloque que sumó PP). */
  const start = CSS.indexOf(".forWhomOption {");
  const endRule = CSS.indexOf(".contactLink:hover");
  const block = CSS.slice(start, CSS.indexOf("}", endRule) + 1);

  it("el bloque existe (el test no pasa por vacío)", () => {
    expect(start).toBeGreaterThan(-1);
    expect(endRule).toBeGreaterThan(start);
    expect(block).toContain(".contactLink");
  });

  it("sin `rgba(…)` ni `#fff` literales: `--line`, `--card-bg` y `color-mix` sobre `--navy-900` / `--sky-700`", () => {
    // Única excepción: el respaldo celeste ANTES de su `color-mix` (contrato [CF3-ZF4b1] del archivo, lo cuenta ese test).
    const sinRespaldo = block.replace(
      /background: rgba\(31, 79, 190, 0\.08\);\n\s*background: color-mix\(in srgb, var\(--sky-700\) 8%, transparent\);/,
      "",
    );
    expect(sinRespaldo).not.toMatch(/rgba?\(/);
    expect(sinRespaldo).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(block).toContain("var(--line)");
    expect(block).toContain("var(--card-bg)");
    expect(block).toMatch(/color-mix\(in srgb, var\(--navy-900\) \d+%, transparent\)/);
  });
});
