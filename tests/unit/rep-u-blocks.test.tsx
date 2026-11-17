import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

// La isla `ReportFilterForm` usa `useRouter` (navegación suave); en el render estático no hay app router montado.
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }) }));
import {
  BlockFailed,
  BookingsBlockView,
  MoneyBlockView,
  PatientsBlockView,
  REACTIVATE_VISIBLE,
  ReceivablesBlockView,
  mineSentence,
} from "@/components/reportes/report-blocks";
import { MoneySlot, ReceivablesSlot } from "@/components/reportes/report-slots";
import { ReportFilterBar } from "@/components/reportes/report-filter-bar";
import { reportJumpOptions } from "@/components/reportes/report-view-logic";
import { compareValues, emptyFeeCounts, emptyLateCancelCounts, emptyOutcomeCounts } from "@/lib/reports/report-logic";
import type {
  ReportBookingsBlock,
  ReportMoneyBlock,
  ReportPatientsBlock,
  ReportReceivablesBlock,
} from "@/lib/reports/report-types";

/**
 * BC1 · REP-U · vistas de los bloques de `/reportes` montadas con DTOs como los que devuelven los loaders
 * (`lib/reports/*-internal.ts`, ya proyectados al alcance). Lo que se afirma es lo que ve cada rol.
 *
 *   [REP-U2] (a) Ingresos y caja: equipo con tabla por profesional y total; Profesional sin tabla, con su reparto.
 *   [REP-U3] (b) Turnos: vista de equipo con filas por profesional; «Consultorio» del Profesional sin filas de colegas.
 *   [REP-U4] (c) Pacientes: nuevos con comparación, «para reactivar» con teléfono y el resto en «Ver N más».
 *   [REP-U5] (d) Por cobrar: con montos para quien ve plata; la Secretaria ve conteos y ningún «$».
 *   [REP-U6] Bloque roto (`ok: false`) → aviso con «Reintentar»; `null` → no se pinta; la comparación no es solo color.
 */
const VS = "vs. octubre 2026";

// BC3 (integrador W3, punto 6 de REP+S): los campos de Reportes+ son obligatorios en el tipo; en estos fixtures de BC1
// van en cero (sin cargos ni tardías), que es lo que los bloques ocultan (REP+U-H5): lo que afirman los tests no cambia.
const zeroFee = { count: 0, cents: 0 };
const noFeeMoney = { generated: zeroFee, collectedManual: zeroFee, collectedOnline: zeroFee, collectedDeposit: zeroFee, waived: zeroFee, byPractitioner: [] };
const noPlus = () => ({ lateCancels: emptyLateCancelCounts(), fees: emptyFeeCounts() });

const money = (over: Partial<ReportMoneyBlock> = {}): ReportMoneyBlock => ({
  scope: "tenant",
  lines: { onlineDeposits: 1_000_00, onlinePayments: 2_000_00, inClinic: 5_000_00, insurer: 2_000_00 },
  total: compareValues(10_000_00, 8_000_00),
  methods: [
    { method: "CASH", cents: 3_000_00, count: 4 },
    { method: "TRANSFER", cents: 2_000_00, count: 2 },
  ],
  fees: noFeeMoney,
  byPractitioner: [
    {
      practitionerId: "p1",
      practitionerName: "Ana Pérez",
      bySource: { manual: 3_000_00, online: 2_000_00, insurer: 1_000_00 },
      grossCents: 6_000_00,
      givenCents: 600_00,
      receivedCents: 0,
      netCents: 5_400_00,
      count: 5,
      feesCollectedCents: 0,
    },
    {
      practitionerId: "p2",
      practitionerName: "Bruno Gómez",
      bySource: { manual: 2_000_00, online: 1_000_00, insurer: 1_000_00 },
      grossCents: 4_000_00,
      givenCents: 0,
      receivedCents: 600_00,
      netCents: 4_600_00,
      count: 3,
      feesCollectedCents: 0,
    },
  ],
  series: [
    { key: "2026-11-01", value: 0 },
    { key: "2026-11-02", value: 4_000_00 },
    { key: "2026-11-03", value: 6_000_00 },
  ],
  granularity: "day",
  ...over,
});

const counts = (done: number, missed: number, upcoming = 0, cancelled = 0) => ({ done, missed, upcoming, cancelled });

const bookings = (over: Partial<ReportBookingsBlock> = {}): ReportBookingsBlock => ({
  totals: counts(40, 6, 3, 2),
  previousTotals: counts(30, 6),
  absencePct: 13,
  previousAbsencePct: 17,
  occupancyPct: 64,
  byWeekday: [
    { dow: 1, counts: counts(10, 2), occupancyPct: 70 },
    { dow: 3, counts: counts(8, 1), occupancyPct: null },
  ],
  byPractitioner: [
    { practitionerId: "p1", practitionerName: "Ana Pérez", counts: counts(25, 4), absencePct: 14, occupancyPct: 71, ...noPlus() },
    { practitionerId: "p2", practitionerName: "Bruno Gómez", counts: counts(15, 2), absencePct: 12, occupancyPct: 55, ...noPlus() },
  ],
  mine: null,
  absenceRanking: [{ patientId: "pat1", patientShortName: "Laura M.", missed: 3, attended: 7 }],
  series: [
    { key: "2026-11-01", value: 5 },
    { key: "2026-11-02", value: 7 },
  ],
  granularity: "day",
  ...over,
});

const patients = (over: Partial<ReportPatientsBlock> = {}): ReportPatientsBlock => ({
  newByMonth: [{ key: "2026-11", value: 9 }],
  newTotal: compareValues(9, 6),
  active: 120,
  reactivateCount: 12,
  reactivate: Array.from({ length: 12 }, (_, i) => ({
    patientId: `r${i}`,
    patientShortName: `Paciente ${i} X.`,
    phone: `+54 9 11 5555-00${String(i).padStart(2, "0")}`,
    lastVisitKey: "2026-07-15",
  })),
  byCoverage: [
    { insurerId: null, insurerName: "Particular", count: 70 },
    { insurerId: "os1", insurerName: "OSDE", count: 50 },
  ],
  ...over,
});

const receivables = (amounts: boolean): ReportReceivablesBlock => ({
  amounts,
  copagos: [
    { bucket: "0-30", count: 4, cents: amounts ? 8_000_00 : null },
    { bucket: "90+", count: 1, cents: amounts ? 2_000_00 : null },
  ],
  copagosTotal: { count: 5, cents: amounts ? 10_000_00 : null },
  insurer: [
    { insurerId: "os1", insurerName: "OSDE", monthKey: "2026-10", sessions: 12, cents: amounts ? 36_000_00 : null, copagoInsurerCents: amounts ? 0 : null },
    { insurerId: "os2", insurerName: "IOMA", monthKey: "2026-10", sessions: 3, cents: null, copagoInsurerCents: amounts ? 0 : null },
  ],
  insurerTotal: { sessions: 15, cents: amounts ? 36_000_00 : null },
  fees: { rows: [], total: { count: 0, cents: amounts ? 0 : null } },
});

const html = (el: JSX.Element) => renderToStaticMarkup(el);
const text = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("[REP-U2] (a) Ingresos y caja", () => {
  it("[REP-U2a] equipo: total con comparación, las 4 líneas con monto y %, medios y tabla por profesional con total", () => {
    const out = html(<MoneyBlockView data={money()} level={2} vs={VS} />);
    const t = text(out);
    expect(out).toContain("<h2");
    expect(t).toContain("Ingresos y caja");
    expect(t).toContain("Total cobrado");
    expect(t).toMatch(/\$\s?10\.000/);
    expect(t).toContain("+25%");
    expect(t).toContain("25% más que en octubre 2026");
    for (const l of ["Señas online", "Pagos online", "Cobrado en el consultorio", "Obras sociales (aranceles)"]) expect(t).toContain(l);
    expect(t).toContain("50%"); // 5.000 de 10.000 en el consultorio
    expect(t).toContain("Efectivo");
    expect(t).toContain("Por profesional");
    expect(t).toContain("Ana Pérez");
    expect(t).toContain("Bruno Gómez");
    expect(out).toContain('data-label="Neto"');
    expect(t).toMatch(/Total\s+\$\s?10\.000/);
    // Cada barra de la serie con su fecha y monto (el gráfico no depende de ver colores).
    expect(out).toMatch(/aria-label="03\/11\/2026: \$\s?6\.000"/);
  });

  it("[REP-U2b] Profesional: «Lo que cobraste», sin tabla por profesional, con su reparto", () => {
    const own = money({
      scope: "own",
      byPractitioner: [money().byPractitioner[0]],
      total: compareValues(6_000_00, 0),
    });
    const t = text(html(<MoneyBlockView data={own} level={3} vs={VS} />));
    expect(t).toContain("Lo que cobraste");
    expect(t).not.toContain("Por profesional");
    expect(t).not.toContain("Bruno");
    expect(t).toContain("Destinás");
    expect(t).toContain("Te queda");
    expect(t).toContain("Sin datos antes"); // ZB-13
  });

  it("[DEC-REP7] decisión 5: el bloque (a) avisa que no incluye a los archivados (equipo y Profesional)", () => {
    const team = text(html(<MoneyBlockView data={money()} level={2} vs={VS} />));
    expect(team).toContain("No incluye lo cobrado a pacientes archivados (Caja sí lo cuenta).");
    const own = money({ scope: "own", byPractitioner: [money().byPractitioner[0]] });
    const t = text(html(<MoneyBlockView data={own} level={3} vs={VS} />));
    expect(t).toContain("Lo que cobraste vos, con tu parte del reparto. No incluye lo cobrado a pacientes archivados");
  });

  it("[REP-U2c] período sin cobros: lo dice, sin barras ni leyenda", () => {
    const empty = money({
      lines: { onlineDeposits: 0, onlinePayments: 0, inClinic: 0, insurer: 0 },
      total: compareValues(0, 5_000_00),
      byPractitioner: [],
      methods: [],
    });
    const t = text(html(<MoneyBlockView data={empty} level={2} vs={VS} />));
    expect(t).toContain("No hay cobros registrados en este período.");
    expect(t).toContain("−100%");
    expect(t).not.toContain("Señas online");
  });
});

describe("[REP-U3] (b) Turnos y ausentismo", () => {
  it("[REP-U3a] equipo: totales con comparación (ausentismo en puntos), día de semana, por profesional y ranking", () => {
    const out = html(<BookingsBlockView data={bookings()} level={2} vs={VS} clinic={false} />);
    const t = text(out);
    expect(t).toContain("Realizados");
    expect(t).toContain("+33%");
    expect(t).toContain("−4 puntos");
    expect(t).toContain("64%");
    expect(t).toContain("Por venir");
    expect(t).toContain("Lunes");
    expect(t).toContain("Miércoles");
    expect(t).toContain("Por profesional");
    expect(t).toContain("Bruno Gómez");
    expect(t).toContain("Pacientes con más ausencias");
    expect(out).toContain('href="/pacientes/pat1"');
    expect(t).toContain("Laura M.");
  });

  it("[REP-U3b] «Consultorio» del Profesional: sin filas de colegas, con «Tus turnos»", () => {
    const mine = { practitionerId: "p1", practitionerName: "Ana Pérez", counts: counts(25, 4), absencePct: 14, occupancyPct: 71, ...noPlus() };
    const data = bookings({ byPractitioner: [], mine, absenceRanking: [] });
    const t = text(html(<BookingsBlockView data={data} level={3} vs={VS} clinic />));
    expect(t).toContain("Todo el consultorio.");
    expect(t).toContain("Tus turnos");
    expect(t).toContain(mineSentence(mine));
    expect(t).not.toContain("Por profesional");
    expect(t).not.toContain("Bruno");
    expect(mineSentence(mine)).toBe("25 realizados · 4 ausentes · 14% de ausentismo · 71% de ocupación");
  });

  it("[REP-U3c] sin turnos: lo dice y no dibuja gráfico", () => {
    const empty = bookings({
      totals: emptyOutcomeCounts(),
      previousTotals: emptyOutcomeCounts(),
      absencePct: null,
      previousAbsencePct: null,
      occupancyPct: null,
      byWeekday: [],
      byPractitioner: [],
      absenceRanking: [],
    });
    const out = html(<BookingsBlockView data={empty} level={2} vs={VS} clinic={false} />);
    expect(text(out)).toContain("No hay turnos en este período.");
    expect(text(out)).toContain("Sin horarios de atención cargados.");
    expect(out).not.toContain("<figure");
  });
});

describe("[REP-U4] (c) Pacientes", () => {
  it("[REP-U4a] nuevos con comparación, cobertura y «para reactivar» con teléfono; el resto en «Ver N más»", () => {
    const out = html(<PatientsBlockView data={patients()} level={2} vs={VS} clinic={false} />);
    const t = text(out);
    expect(t).toContain("Nuevos");
    expect(t).toContain("+50%");
    expect(t).toContain("Sin contar los importados.");
    expect(t).toContain("Particular");
    expect(t).toContain("Para reactivar");
    expect(out).toContain('href="tel:+5491155550000"');
    expect(t).toContain("Última visita 15/07/2026");
    expect(t).toContain(`Ver ${12 - REACTIVATE_VISIBLE} más`);
    expect(out).toContain("<details");
  });

  it("[REP-U4b] Profesional: la lista es «Tus pacientes para reactivar»; con tope avisa cuántos se muestran", () => {
    const data = patients({ reactivateCount: 700 });
    const t = text(html(<PatientsBlockView data={data} level={3} vs={VS} clinic />));
    expect(t).toContain("Tus pacientes para reactivar");
    expect(t).toContain("Mostramos 12 de 700.");
  });

  it("[REP-U4c] sin lista (soporte: `patientLists.none`): el conteo sí, ningún teléfono", () => {
    const out = html(<PatientsBlockView data={patients({ reactivate: [] })} level={2} vs={VS} clinic={false} />);
    expect(out).not.toContain("tel:");
    expect(text(out)).toContain("12");
  });
});

describe("[REP-U5] (d) Por cobrar y obras sociales", () => {
  it("[REP-U5a] con montos: total de copagos, antigüedad y obras sociales con «Sin arancel» cuando falta", () => {
    const t = text(html(<ReceivablesBlockView data={receivables(true)} level={2} />));
    expect(t).toMatch(/\$\s?10\.000/);
    expect(t).toContain("Hasta 30 días");
    expect(t).toContain("Más de 90 días");
    expect(t).toContain("OSDE");
    expect(t).toContain("oct 2026");
    expect(t).toContain("Sin arancel");
    expect(t).toContain("A liquidar");
    expect(t).toContain("no depende del período");
  });

  it("[REP-U5b] Secretaria (sin montos): conteos y ni un «$»", () => {
    const out = html(<ReceivablesBlockView data={receivables(false)} level={2} />);
    const t = text(out);
    expect(t).not.toContain("$");
    expect(t).not.toContain("A liquidar");
    expect(t).toContain("5 turnos");
    expect(t).toContain("15 sesiones");
    expect(t).toContain("Tu rol ve cantidades, no montos.");
  });
});

describe("[REP-U6] estados del bloque", () => {
  it("[REP-U6a] `ok: false` → aviso con «Reintentar» (link a la misma URL), según el motivo", () => {
    const out = html(<BlockFailed block="bookings" level={2} reason="timeout" retryHref="/reportes?periodo=anio&fecha=2026-01-01" />);
    expect(out).toContain('role="alert"');
    expect(text(out)).toContain("No pudimos armar «Turnos y ausentismo».");
    expect(text(out)).toContain("período más corto");
    expect(out).toContain('href="/reportes?periodo=anio&amp;fecha=2026-01-01"');
    expect(text(out)).toContain("Reintentar");
  });

  it("[REP-U6b] el slot espera la promesa: `null` no pinta nada; `ok:false` pinta el aviso; `ok:true` la vista", async () => {
    const ctx = { level: 2 as const, vs: VS, retryHref: "/reportes" };
    expect(await MoneySlot({ ...ctx, result: Promise.resolve(null) })).toBeNull();
    const failed = await ReceivablesSlot({ ...ctx, result: Promise.resolve({ ok: false, reason: "error" } as const) });
    expect(text(html(failed!))).toContain("Algo falló al calcularlo.");
    // Un loader que tirara (no debería: `runReportBlockTx`) rompe su bloque, no la página.
    const thrown = await MoneySlot({ ...ctx, result: Promise.reject(new Error("boom")) });
    expect(text(html(thrown!))).toContain("No pudimos armar «Ingresos y caja».");
    const ok = await MoneySlot({ ...ctx, result: Promise.resolve({ ok: true, data: money() } as const) });
    expect(text(html(ok!))).toContain("Total cobrado");
  });
});

describe("[ZB-14] [ZB-10] accesibilidad y período", () => {
  it("[ZB-14] la tabla de obras sociales que scrollea se puede enfocar y tiene nombre", () => {
    const out = html(<ReceivablesBlockView data={receivables(true)} level={2} />);
    expect(out).toMatch(/<div[^>]*tabindex="0"[^>]*role="region"[^>]*aria-label="Sesiones de obra social sin liquidar"/);
  });

  it("[ZB-10] el mes se elige con un select (nunca `<input type=month>`), con los meses en rioplatense", () => {
    const out = html(
      <ReportFilterBar
        kind="mes"
        label="Febrero 2026"
        note={null}
        tabs={[]}
        prevHref="/reportes"
        nextHref={null}
        todayHref={null}
        jump={{ kind: "select", value: "2026-02-01", label: "Febrero 2026", options: reportJumpOptions("mes", "2026-02-10") }}
        practitioners={null}
        pro={null}
      />,
    );
    expect(out).not.toContain('type="month"');
    expect(out).toMatch(/<select name="fecha"/);
    expect(out).toContain(">diciembre 2025</option>");
  });
});
