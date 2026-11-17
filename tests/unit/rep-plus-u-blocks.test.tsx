import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { BookingsBlockView, MoneyBlockView, ReceivablesBlockView } from "@/components/reportes/report-blocks";
import { lateCancelsView, feeCountsSentence } from "@/components/reportes/report-view-logic";
import { compareValues } from "@/lib/reports/report-logic";
import type {
  ReportBookingsBlock,
  ReportFeeMoney,
  ReportLateCancels,
  ReportMoneyBlock,
  ReportReceivablesBlock,
} from "@/lib/reports/report-types";

/**
 * BC3 · REP+U (W3) · lo que se VE de Reportes+ en `/reportes` (C-REP+, C-REP1, handoff «REP+K → REP+U»). Las vistas
 * siguen siendo puras y server: reciben el DTO ya proyectado al alcance y solo deciden cómo mostrarlo.
 *
 *   [REP+U1] (b) Tardías: «—» y la leyenda con `coverage = none`; número + leyenda con `partial`; solo el número con
 *            `full`; del paciente / del consultorio; comparación solo con los dos tramos completos; columna por profesional.
 *   [REP+U2] (b) Cargos: conteos (también la Secretaria); el Profesional («Consultorio») ve SOLO los suyos, nunca los del
 *            consultorio, y sus tardías en «Tus turnos».
 *   [REP+U3] (a) Cargos en plata: generados / cobrados (a mano · por Mercado Pago · con la seña) / perdonados, aclarando
 *            que lo cobrado ya está en las líneas; sin cargos no se pinta.
 *   [REP+U4] (d) Cargos pendientes por antigüedad: monto para quien ve plata, conteos y ningún «$» para la Secretaria.
 *   [REP+U5] (d) 4B: «Pendiente de la OS» aclara cuánto es copago que tomó la OS (fila y total); sin montos, nada de «$».
 */
const VS = "vs. octubre 2026";
const html = (el: JSX.Element) => renderToStaticMarkup(el);
const text = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const counts = (done: number, missed: number, upcoming = 0, cancelled = 0) => ({ done, missed, upcoming, cancelled });

const late = (over: Partial<ReportLateCancels> = {}): ReportLateCancels => ({
  current: { total: 5, byPatient: 3, byClinic: 2 },
  previous: { total: 2, byPatient: 1, byClinic: 1 },
  sinceKey: "2026-11-15",
  coverage: "full",
  previousCoverage: "full",
  ...over,
});

const bookings = (over: Partial<ReportBookingsBlock> = {}): ReportBookingsBlock => ({
  totals: counts(40, 6, 3, 7),
  previousTotals: counts(30, 6),
  absencePct: 13,
  previousAbsencePct: 17,
  occupancyPct: 64,
  byWeekday: [{ dow: 1, counts: counts(10, 2), occupancyPct: 70 }],
  byPractitioner: [
    {
      practitionerId: "p1",
      practitionerName: "Ana Pérez",
      counts: counts(25, 4),
      absencePct: 14,
      occupancyPct: 71,
      lateCancels: { total: 4, byPatient: 3, byClinic: 1 },
      fees: { generated: 2, paid: 1, waived: 0 },
    },
    {
      practitionerId: "p2",
      practitionerName: "Bruno Gómez",
      counts: counts(15, 2),
      absencePct: 12,
      occupancyPct: 55,
      lateCancels: { total: 1, byPatient: 0, byClinic: 1 },
      fees: { generated: 1, paid: 0, waived: 1 },
    },
  ],
  mine: null,
  absenceRanking: [],
  series: [{ key: "2026-11-01", value: 5 }],
  granularity: "day",
  lateCancels: late(),
  fees: { generated: 3, paid: 1, waived: 1 },
  ...over,
});

const feeMoney = (over: Partial<ReportFeeMoney> = {}): ReportFeeMoney => ({
  generated: { count: 3, cents: 30_000_00 },
  collectedManual: { count: 1, cents: 6_000_00 },
  collectedOnline: { count: 1, cents: 8_000_00 },
  collectedDeposit: { count: 1, cents: 4_000_00 },
  waived: { count: 1, cents: 10_000_00 },
  byPractitioner: [],
  ...over,
});

const money = (over: Partial<ReportMoneyBlock> = {}): ReportMoneyBlock => ({
  scope: "tenant",
  lines: { onlineDeposits: 1_000_00, onlinePayments: 2_000_00, inClinic: 5_000_00, insurer: 2_000_00 },
  total: compareValues(10_000_00, 8_000_00),
  methods: [{ method: "CASH", cents: 3_000_00, count: 4 }],
  byPractitioner: [],
  series: [{ key: "2026-11-02", value: 10_000_00 }],
  granularity: "day",
  fees: feeMoney(),
  ...over,
});

const receivables = (amounts: boolean, over: Partial<ReportReceivablesBlock> = {}): ReportReceivablesBlock => ({
  amounts,
  copagos: [{ bucket: "0-30", count: 4, cents: amounts ? 8_000_00 : null }],
  copagosTotal: { count: 4, cents: amounts ? 8_000_00 : null },
  insurer: [
    {
      insurerId: "os1",
      insurerName: "OSDE",
      monthKey: "2026-10",
      sessions: 12,
      cents: amounts ? 37_500_00 : null,
      copagoInsurerCents: amounts ? 1_500_00 : null,
    },
    { insurerId: "os2", insurerName: "IOMA", monthKey: "2026-10", sessions: 3, cents: null, copagoInsurerCents: null },
  ],
  insurerTotal: { sessions: 15, cents: amounts ? 37_500_00 : null },
  fees: {
    rows: [
      { bucket: "0-30", count: 2, cents: amounts ? 12_000_00 : null },
      { bucket: "31-60", count: 0, cents: amounts ? 0 : null },
      { bucket: "61-90", count: 1, cents: amounts ? 5_000_00 : null },
      { bucket: "90+", count: 0, cents: amounts ? 0 : null },
    ],
    total: { count: 3, cents: amounts ? 17_000_00 : null },
  },
  ...over,
});

describe("[REP+U1] (b) cancelaciones tardías", () => {
  it("[REP+U1a] lógica: none → «—» con leyenda; partial → número + leyenda; full → solo el número", () => {
    expect(lateCancelsView(late({ coverage: "none", sinceKey: "2026-11-15" }), VS)).toMatchObject({
      value: "—",
      since: "Se registran desde 15/11/2026",
      delta: null,
    });
    const partial = lateCancelsView(late({ coverage: "partial", previousCoverage: "none" }), VS);
    expect(partial.value).toBe("5");
    expect(partial.since).toBe("Se registran desde 15/11/2026");
    expect(partial.delta).toBeNull();
    const full = lateCancelsView(late(), VS);
    expect(full.value).toBe("5");
    expect(full.since).toBeNull();
    expect(full.split).toBe("3 del paciente · 2 del consultorio");
    expect(full.delta?.tone).toBe("bad");
  });

  it("[REP+U1b] la vista: tile con quién canceló y la leyenda; nunca «0» sin rastro", () => {
    const t = text(html(<BookingsBlockView data={bookings()} level={2} vs={VS} clinic={false} />));
    expect(t).toContain("Cancelaciones tardías");
    expect(t).toContain("3 del paciente · 2 del consultorio");
    expect(t).not.toContain("Se registran desde");

    const none = text(
      html(
        <BookingsBlockView
          data={bookings({ lateCancels: late({ coverage: "none", previousCoverage: "none", current: { total: 0, byPatient: 0, byClinic: 0 } }) })}
          level={2}
          vs={VS}
          clinic={false}
        />
      )
    );
    expect(none).toMatch(/Cancelaciones tardías —/);
    expect(none).toContain("Se registran desde 15/11/2026");
    expect(none).not.toContain("del paciente");
  });

  it("[REP+U1c] por profesional: columna «Tardías» con «—» si no hay rastro", () => {
    const t = text(html(<BookingsBlockView data={bookings()} level={2} vs={VS} clinic={false} />));
    expect(t).toContain("Tardías");
    const none = html(
      <BookingsBlockView data={bookings({ lateCancels: late({ coverage: "none" }) })} level={2} vs={VS} clinic={false} />
    );
    expect(none).toMatch(/data-label="Tardías"[^>]*>—</);
  });

  it("[REP+U1d] sin el dato (DTO viejo) no se pinta nada de tardías", () => {
    const t = text(
      html(<BookingsBlockView data={bookings({ lateCancels: undefined, fees: undefined })} level={2} vs={VS} clinic={false} />)
    );
    expect(t).not.toContain("tardías");
    expect(t).not.toContain("Tardías");
  });
});

describe("[REP+U2] (b) cargos por ausencia en conteos", () => {
  it("[REP+U2a] lógica de la frase: plural, singular y nada sin cargos", () => {
    expect(feeCountsSentence({ generated: 3, paid: 1, waived: 1 })).toBe("3 generados · 1 cobrado · 1 perdonado");
    expect(feeCountsSentence({ generated: 0, paid: 0, waived: 0 })).toBeNull();
  });

  it("[REP+U2b] equipo (y Secretaria): conteos del período, sin «$»", () => {
    const t = text(html(<BookingsBlockView data={bookings()} level={2} vs={VS} clinic={false} />));
    expect(t).toContain("Cargos por ausencia");
    expect(t).toContain("3 generados · 1 cobrado · 1 perdonado");
    expect(t).not.toContain("$");
  });

  it("[REP+U2c] Profesional («Consultorio»): solo SUS cargos y sus tardías en «Tus turnos»", () => {
    const mine = {
      practitionerId: "p1",
      practitionerName: "Ana Pérez",
      counts: counts(25, 4),
      absencePct: 14,
      occupancyPct: 71,
      lateCancels: { total: 4, byPatient: 3, byClinic: 1 },
      fees: { generated: 2, paid: 1, waived: 0 },
    };
    const t = text(
      html(<BookingsBlockView data={bookings({ byPractitioner: [], mine })} level={3} vs={VS} clinic />)
    );
    expect(t).toContain("4 cancelaciones tardías");
    expect(t).toContain("2 generados · 1 cobrado");
    // Los del consultorio (3 generados) nunca se muestran al Profesional.
    expect(t).not.toContain("3 generados");
    expect(t).not.toContain("Bruno");
  });
});

describe("[REP+U3] (a) cargos en plata", () => {
  it("[REP+U3a] generados, cobrados con su desglose y perdonados; aclara que lo cobrado ya está en las líneas", () => {
    const t = text(html(<MoneyBlockView data={money()} level={2} vs={VS} />));
    expect(t).toContain("Cargos por ausencia");
    expect(t).toContain("Generados");
    expect(t).toMatch(/\$\s?30\.000/);
    expect(t).toContain("Cobrados");
    expect(t).toMatch(/\$\s?18\.000/);
    expect(t).toContain("A mano");
    expect(t).toContain("Por Mercado Pago");
    expect(t).toContain("Con la seña");
    expect(t).toContain("Perdonados");
    expect(t).toContain("ya está sumado");
    // El total del bloque no cambia: el desglose no se suma otra vez.
    expect(t).toMatch(/Total cobrado \$\s?10\.000/);
  });

  it("[REP+U3b] sin cargos en el período (o DTO viejo) no se pinta la sección", () => {
    const zero = { count: 0, cents: 0 };
    const empty = feeMoney({ generated: zero, collectedManual: zero, collectedOnline: zero, collectedDeposit: zero, waived: zero });
    expect(text(html(<MoneyBlockView data={money({ fees: empty })} level={2} vs={VS} />))).not.toContain("Cargos por ausencia");
    expect(text(html(<MoneyBlockView data={money({ fees: undefined })} level={2} vs={VS} />))).not.toContain("Cargos por ausencia");
  });

  it("[REP+U3c] con cargos y sin cobros en el período, la sección igual se ve", () => {
    const t = text(html(<MoneyBlockView data={money({ total: compareValues(0, 0) })} level={2} vs={VS} />));
    expect(t).toContain("No hay cobros registrados");
    expect(t).toContain("Cargos por ausencia");
  });
});

describe("[REP+U4] (d) cargos pendientes", () => {
  it("[REP+U4a] con montos: total, tramos con monto y cantidad", () => {
    const t = text(html(<ReceivablesBlockView data={receivables(true)} level={2} />));
    expect(t).toContain("Cargos por ausencia pendientes");
    expect(t).toMatch(/\$\s?17\.000/);
    expect(t).toContain("3 cargos");
    expect(t).toContain("61 a 90 días");
  });

  it("[REP+U4b] Secretaria: conteos y ni un «$»", () => {
    const t = text(html(<ReceivablesBlockView data={receivables(false)} level={2} />));
    expect(t).toContain("Cargos por ausencia pendientes");
    expect(t).toContain("3 cargos");
    expect(t).not.toContain("$");
  });

  it("[REP+U4c] sin pendientes (o DTO viejo): no se pinta", () => {
    const none = { rows: [], total: { count: 0, cents: 0 } };
    expect(text(html(<ReceivablesBlockView data={receivables(true, { fees: none })} level={2} />))).not.toContain(
      "Cargos por ausencia"
    );
    expect(text(html(<ReceivablesBlockView data={receivables(true, { fees: undefined })} level={2} />))).not.toContain(
      "Cargos por ausencia"
    );
  });
});

describe("[REP+U5] (d) 4B: copagos a cargo de la obra social", () => {
  it("[REP+U5a] con montos: la fila y el total aclaran el copago que tomó la OS", () => {
    const t = text(html(<ReceivablesBlockView data={receivables(true)} level={2} />));
    expect(t).toMatch(/incluye \$\s?1\.500 de copagos/i);
  });

  it("[REP+U5b] sin copagos de la OS no aparece la aclaración; sin montos, nunca", () => {
    const plain = receivables(true, {
      insurer: [{ insurerId: "os1", insurerName: "OSDE", monthKey: "2026-10", sessions: 12, cents: 36_000_00, copagoInsurerCents: 0 }],
      insurerTotal: { sessions: 12, cents: 36_000_00 },
    });
    expect(text(html(<ReceivablesBlockView data={plain} level={2} />))).not.toMatch(/de copagos/i);
    expect(text(html(<ReceivablesBlockView data={receivables(false)} level={2} />))).not.toMatch(/de copagos/i);
  });
});
