/**
 * [CF6-RC-U] CF6a W3 · cargos por ausencia por profesional en `/reportes` (C-RC2, C-RC3, default B20; handoff
 * «RC-S → RC-U»). Antes los cargos se veían solo como total del período: con varios profesionales no se sabía de quién
 * eran. Ahora:
 *   - (b) «Turnos y ausentismo» → «Por profesional» suma la columna «Cargos» con `feeCountsSentence`
 *     («3 generados · 2 cobrados»); la columna no aparece si nadie tiene cargos y en celular es una fila más de la
 *     tarjeta apilada (`data-label="Cargos"`);
 *   - (a) «Ingresos y caja» → «Por profesional» suma UNA columna «Cargos cobrados» (a mano + Mercado Pago, B20), que es
 *     desglose de «Cobrado» (no se suma otra vez); sin cargos cobrados, sin columna.
 *   - La Secretaria ve los conteos de (b) y nunca montos: el bloque (a) no le llega (lo garantiza el server) y la UI de
 *     (b) no inventa un «$».
 *
 * Render estático real (`renderToStaticMarkup`) de las vistas server de `components/reportes/report-blocks.tsx`, con el
 * DTO tal como lo proyecta el loader. Molde: `tests/unit/rep-plus-u-blocks.test.tsx`.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { BookingsBlockView, MoneyBlockView } from "@/components/reportes/report-blocks";
import { compareValues } from "@/lib/reports/report-logic";
import type {
  ReportBookingsBlock,
  ReportBookingsPractitionerRow,
  ReportFeeMoney,
  ReportMoneyBlock,
  ReportMoneyPractitionerRow,
} from "@/lib/reports/report-types";

const VS = "vs. octubre 2026";
const html = (el: JSX.Element) => renderToStaticMarkup(el);
const text = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const counts = (done: number, missed: number, upcoming = 0, cancelled = 0) => ({ done, missed, upcoming, cancelled });

const proRow = (
  id: string,
  name: string,
  fees: ReportBookingsPractitionerRow["fees"]
): ReportBookingsPractitionerRow => ({
  practitionerId: id,
  practitionerName: name,
  counts: counts(20, 3),
  absencePct: 13,
  occupancyPct: 60,
  lateCancels: { total: 0, byPatient: 0, byClinic: 0 },
  fees,
});

const noFees = { generated: 0, paid: 0, waived: 0 };

const bookings = (over: Partial<ReportBookingsBlock> = {}): ReportBookingsBlock => ({
  totals: counts(40, 6, 0, 2),
  previousTotals: counts(30, 6),
  absencePct: 13,
  previousAbsencePct: 17,
  occupancyPct: 64,
  byWeekday: [{ dow: 1, counts: counts(10, 2), occupancyPct: 70 }],
  byPractitioner: [
    proRow("p1", "Ana Pérez", { generated: 3, paid: 2, waived: 0 }),
    proRow("p2", "Bruno Gómez", noFees),
    // Un profesional con cargos y sin turnos también tiene fila (`bookings-internal.ts:316`).
    { ...proRow("p3", "Carla Díaz", { generated: 1, paid: 0, waived: 1 }), counts: counts(0, 0), absencePct: null, occupancyPct: null },
  ],
  mine: null,
  absenceRanking: [],
  series: [{ key: "2026-11-01", value: 5 }],
  granularity: "day",
  fees: { generated: 4, paid: 2, waived: 1 },
  ...over,
});

const zero = { count: 0, cents: 0 };

const moneyRow = (id: string, name: string, grossCents: number, feesCollectedCents: number): ReportMoneyPractitionerRow => ({
  practitionerId: id,
  practitionerName: name,
  bySource: { manual: grossCents, online: 0, insurer: 0 },
  grossCents,
  givenCents: 0,
  receivedCents: 0,
  netCents: grossCents,
  count: 3,
  feesCollectedCents,
});

const feeMoney = (over: Partial<ReportFeeMoney> = {}): ReportFeeMoney => ({
  generated: { count: 3, cents: 30_000_00 },
  collectedManual: { count: 1, cents: 6_000_00 },
  collectedOnline: { count: 1, cents: 8_000_00 },
  collectedDeposit: { count: 1, cents: 4_000_00 },
  waived: zero,
  byPractitioner: [],
  ...over,
});

const money = (over: Partial<ReportMoneyBlock> = {}): ReportMoneyBlock => ({
  scope: "tenant",
  lines: { onlineDeposits: 0, onlinePayments: 20_000_00, inClinic: 60_000_00, insurer: 0 },
  total: compareValues(80_000_00, 0),
  methods: [{ method: "CASH", cents: 60_000_00, count: 4 }],
  byPractitioner: [moneyRow("p1", "Ana Pérez", 50_000_00, 6_000_00), moneyRow("p2", "Bruno Gómez", 30_000_00, 8_000_00)],
  series: [{ key: "2026-11-02", value: 80_000_00 }],
  granularity: "day",
  fees: feeMoney(),
  ...over,
});

/** La tabla «Por profesional» (la última del bloque): su `<table>` completo. */
const proTable = (out: string, caption: string): string => {
  const at = out.indexOf(caption);
  expect(at).toBeGreaterThan(-1);
  const start = out.lastIndexOf("<table", at);
  return out.slice(start, out.indexOf("</table>", at) + "</table>".length);
};

describe("[CF6-RC-U1] columna de cargos por profesional: presente con cargos, ausente sin ellos", () => {
  it("[CF6-RC-U1a] (b) «Cargos» con la frase de cada fila; la fila sin cargos queda con la celda vacía", () => {
    const table = proTable(html(<BookingsBlockView data={bookings()} level={2} vs={VS} clinic={false} />), "Turnos por profesional");
    expect(table).toMatch(/<th scope="col"[^>]*>Cargos<\/th>/);
    const t = text(table);
    expect(t).toContain("Ana Pérez");
    expect(t).toContain("3 generados · 2 cobrados");
    expect(t).toContain("1 generado · 1 perdonado");
    // Bruno no tuvo cargos: su celda va vacía (nunca «0 generados»).
    expect(table).toMatch(/data-label="Cargos"[^>]*><\/td>/);
    expect(t).not.toContain("0 generados");
  });

  it("[CF6-RC-U1b] (b) sin cargos de nadie (o DTO sin el dato) no hay columna", () => {
    const none = bookings({ byPractitioner: [proRow("p1", "Ana Pérez", noFees), proRow("p2", "Bruno Gómez", noFees)] });
    const table = proTable(html(<BookingsBlockView data={none} level={2} vs={VS} clinic={false} />), "Turnos por profesional");
    expect(table).not.toContain(">Cargos<");
    expect(table).not.toContain('data-label="Cargos"');
  });

  it("[CF6-RC-U1c] (a) «Cargos cobrados» = a mano + MP de cada fila, con su total; desglose: «Total cobrado» no cambia", () => {
    const out = html(<MoneyBlockView data={money()} level={2} vs={VS} />);
    const table = proTable(out, "Cobrado por profesional");
    expect(table).toMatch(/<th scope="col"[^>]*>Cargos cobrados<\/th>/);
    const t = text(table);
    expect(t).toMatch(/Ana Pérez(?: \$\s?[\d.]+){4} 3 \$\s?6\.000/);
    expect(t).toMatch(/Bruno Gómez(?: \$\s?[\d.]+){4} 3 \$\s?8\.000/);
    expect(t).toMatch(/Total(?: \$\s?[\d.]+){4} 6 \$\s?14\.000/);
    // El hero sigue siendo Σ líneas: los cargos ya están adentro de «Cobrado».
    expect(text(out)).toMatch(/Total cobrado \$\s?80\.000/);
    expect(text(out)).toContain("ya están dentro de «Cobrado»");
  });

  it("[CF6-RC-U1d] (a) nadie cobró cargos (aunque haya generados) → sin columna ni aclaración", () => {
    const data = money({
      byPractitioner: [moneyRow("p1", "Ana Pérez", 50_000_00, 0), moneyRow("p2", "Bruno Gómez", 30_000_00, 0)],
      fees: feeMoney({ collectedManual: zero, collectedOnline: zero, collectedDeposit: zero }),
    });
    const out = html(<MoneyBlockView data={data} level={2} vs={VS} />);
    const table = proTable(out, "Cobrado por profesional");
    expect(table).not.toContain("Cargos cobrados");
    expect(text(out)).not.toContain("ya están dentro de «Cobrado»");
  });

  it("[CF6-RC-U1e] (a) con `?pro` (una sola fila): la columna sin fila de totales", () => {
    const one = money({ byPractitioner: [moneyRow("p1", "Ana Pérez", 50_000_00, 6_000_00)] });
    const table = proTable(html(<MoneyBlockView data={one} level={2} vs={VS} />), "Cobrado por profesional");
    expect(table).toContain("Cargos cobrados");
    expect(table).not.toContain("<tfoot");
  });
});

describe("[CF6-RC-U2] en celular es una fila más de la tarjeta apilada", () => {
  it("[CF6-RC-U2a] (b) cada celda de cargos lleva `data-label=\"Cargos\"` y la clase de las cifras rotuladas", () => {
    const table = proTable(html(<BookingsBlockView data={bookings()} level={2} vs={VS} clinic={false} />), "Turnos por profesional");
    const cells = table.match(/<td[^>]*data-label="Cargos"[^>]*>/g) ?? [];
    expect(cells).toHaveLength(3); // una por fila, también la vacía
    // `.stackable td.num::before { content: attr(data-label) }`: sin la clase `num` el rótulo no se pinta a 390 px.
    const numClass = /<td class="([^"]+)" data-label="Realizados"/.exec(table)?.[1];
    expect(numClass).toBeTruthy();
    for (const c of cells) expect(c).toContain(`class="${numClass}`);
  });

  it("[CF6-RC-U2b] (a) cada celda (y la del total) lleva `data-label=\"Cargos cobrados\"`", () => {
    const table = proTable(html(<MoneyBlockView data={money()} level={2} vs={VS} />), "Cobrado por profesional");
    expect(table.match(/<td[^>]*data-label="Cargos cobrados"[^>]*>/g) ?? []).toHaveLength(3);
  });
});

describe("[CF6-RC-U3] la Secretaria ve conteos de (b) y nunca montos de (a)", () => {
  it("[CF6-RC-U3a] (b) del equipo (lo que recibe la Secretaria): conteos por profesional y ni un «$»", () => {
    const t = text(html(<BookingsBlockView data={bookings()} level={2} vs={VS} clinic={false} />));
    expect(t).toContain("3 generados · 2 cobrados");
    expect(t).not.toContain("$");
  });

  it("[CF6-RC-U3b] el Profesional («Consultorio») no tiene filas de colegas: sin tabla ni columna, lo suyo en «Tus turnos»", () => {
    const mine = proRow("p1", "Ana Pérez", { generated: 3, paid: 2, waived: 0 });
    const t = text(html(<BookingsBlockView data={bookings({ byPractitioner: [], mine })} level={3} vs={VS} clinic />));
    expect(t).not.toContain("Por profesional");
    expect(t).toContain("Cargos por ausencia: 3 generados · 2 cobrados");
    expect(t).not.toContain("Carla");
  });

  it("[CF6-RC-U3c] la vista de (b) no lee centavos ni importa nada de cliente (render server; bundle de /reportes)", () => {
    const src = readFileSync(join(process.cwd(), "components/reportes/report-blocks.tsx"), "utf8");
    expect(src).not.toMatch(/^["']use client["']/m);
    const fn = src.slice(src.indexOf("function BookingsByPractitioner"), src.indexOf("// ─── (c) Pacientes"));
    expect(fn).toContain("feeCountsSentence");
    expect(fn).not.toMatch(/cents|formatARS/i);
  });
});
