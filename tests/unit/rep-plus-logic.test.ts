/**
 * [REP+2k] [REP+4k] · BC3 Reportes+ (C-REP+, ADR-048) · proyección PURA de REP+K (`lib/reports/report-logic.ts`):
 * leyenda «Se registran desde» y cobertura del período, conteos de tardías y de cargos, plata de los cargos desde la
 * columna `json`, antigüedad de los cargos pendientes por alcance y «Pendiente de la OS» con 4B. Los IDs `[REP+nk]` son
 * la parte de REP+K de `[REP+n]` (§F); la de los loaders y la página es de AUS-T / REP+S / REP+U.
 */
import { describe, expect, it } from "vitest";
import {
  addFeeEvent,
  addLateCancels,
  emptyFeeCounts,
  emptyLateCancelCounts,
  feeAgingRows,
  feeMoneyFromJson,
  insurerPendingCents,
  lateCancelCoverage,
  lateCancelSinceKey,
  lateCancelSinceLabel,
} from "@/lib/reports/report-logic";
import type { DayKey } from "@/lib/availability/types";
import { FEE_CAPABLE_CANCEL_SOURCES, SYSTEM_CANCEL_SOURCES } from "@/lib/booking-close-logic";
import { REPORT_LATE_CANCEL_EXCLUDED_SOURCES, REPORT_PATIENT_CANCEL_SOURCES } from "@/lib/reports/report-types";
import type { ReportReceivablesScope } from "@/lib/reports/report-types";

const TODAY = "2026-11-20" as DayKey;

describe("[REP+2k] leyenda «Se registran desde» y cobertura", () => {
  it("[REP+2k] sinceKey: el primer día con rastro, o hoy si no hay ninguno (o si viene del futuro)", () => {
    expect(lateCancelSinceKey("2026-11-15", TODAY)).toBe("2026-11-15");
    expect(lateCancelSinceKey(null, TODAY)).toBe(TODAY);
    expect(lateCancelSinceKey("2026-12-01", TODAY)).toBe(TODAY);
    expect(lateCancelSinceKey("basura", TODAY)).toBe(TODAY);
  });

  it("[REP+2k] la leyenda es dd/mm/aaaa (sin toLocale ni TZ del proceso) y voseo neutro", () => {
    expect(lateCancelSinceLabel("2026-11-05" as DayKey)).toBe("Se registran desde 05/11/2026");
  });

  it("[REP+2k] cobertura: full si el período arranca el día del rastro o después; partial si arranca antes; none si termina antes", () => {
    const since = "2026-11-15" as DayKey;
    expect(lateCancelCoverage(since, { fromKey: "2026-11-15", toKey: "2026-11-30" })).toBe("full");
    expect(lateCancelCoverage(since, { fromKey: "2026-12-01", toKey: "2026-12-31" })).toBe("full");
    expect(lateCancelCoverage(since, { fromKey: "2026-11-01", toKey: "2026-11-30" })).toBe("partial");
    expect(lateCancelCoverage(since, { fromKey: "2026-11-01", toKey: "2026-11-15" })).toBe("partial");
    expect(lateCancelCoverage(since, { fromKey: "2026-10-01", toKey: "2026-10-31" })).toBe("none");
    expect(lateCancelCoverage(since, { fromKey: "2026-10-01", toKey: "2026-11-14" })).toBe("none");
  });
});

describe("[REP+4k] conteos de tardías y de cargos", () => {
  it("[REP+4k] addLateCancels: byClinic = total − byPatient (UNKNOWN y STAFF son del consultorio), objeto nuevo", () => {
    const z = emptyLateCancelCounts();
    const a = addLateCancels(z, 3, 1);
    expect(a).toEqual({ total: 3, byPatient: 1, byClinic: 2 });
    expect(z).toEqual({ total: 0, byPatient: 0, byClinic: 0 });
    expect(addLateCancels(a, 2, 2)).toEqual({ total: 5, byPatient: 3, byClinic: 2 });
    // Dato roto (más del paciente que el total): se recorta, nunca un negativo.
    expect(addLateCancels(z, 1, 4)).toEqual({ total: 1, byPatient: 1, byClinic: 0 });
  });

  it("[REP+4k] addFeeEvent suma los eventos conocidos e ignora otros (la rama del UNION trae texto)", () => {
    let c = emptyFeeCounts();
    c = addFeeEvent(c, "generated", 3);
    c = addFeeEvent(c, "paid", 2);
    c = addFeeEvent(c, "waived", 1);
    c = addFeeEvent(c, "otro", 9);
    c = addFeeEvent(c, null, 9);
    expect(c).toEqual({ generated: 3, paid: 2, waived: 1 });
  });
});

describe("[REP+4k] plata de los cargos (columna json de la sentencia de señas)", () => {
  it("[REP+4k] feeMoneyFromJson: números o strings de bigint → centavos enteros; sin columna → todo 0", () => {
    const m = feeMoneyFromJson({
      generatedCount: 4,
      generatedCents: 1_150_000,
      manualCount: 1,
      manualCents: "300000",
      onlineCount: 1,
      onlineCents: 250_000,
      depositCount: 2,
      depositCents: 300_000,
      waivedCount: 1,
      waivedCents: 100_000,
    });
    expect(m).toEqual({
      generated: { count: 4, cents: 1_150_000 },
      collectedManual: { count: 1, cents: 300_000 },
      collectedOnline: { count: 1, cents: 250_000 },
      collectedDeposit: { count: 2, cents: 300_000 },
      waived: { count: 1, cents: 100_000 },
    });
    const zero = { count: 0, cents: 0 };
    expect(feeMoneyFromJson(null)).toEqual({
      generated: zero,
      collectedManual: zero,
      collectedOnline: zero,
      collectedDeposit: zero,
      waived: zero,
    });
    // Un string JSON (driver que no parsea json) también.
    expect(feeMoneyFromJson(JSON.stringify({ manualCents: 5, manualCount: 1 })).collectedManual).toEqual({ count: 1, cents: 5 });
    expect(feeMoneyFromJson({ manualCents: "x", manualCount: -1 }).collectedManual).toEqual(zero);
  });
});

describe("[REP+4k] (d) cargos pendientes por antigüedad", () => {
  const tenant: ReportReceivablesScope = { kind: "tenant", practitionerId: null, amounts: true };
  const desk: ReportReceivablesScope = { kind: "tenant", practitionerId: null, amounts: false };
  const rows = [
    { dayKey: "2026-11-20", n: 2, cents: 600_000 }, // hoy → 0-30
    { dayKey: "2026-10-10", n: 1, cents: 150_000 }, // 41 días → 31-60
    { dayKey: "2026-08-01", n: 1, cents: "100000" }, // 111 días → 90+
    { dayKey: "2025-01-01", n: 5, cents: 9_999_999 }, // más de 12 meses → fuera (como los copagos)
    { dayKey: "2026-11-25", n: 1, cents: 1 }, // futuro (dato roto) → fuera
  ];

  it("[REP+4k] los 4 tramos siempre, en orden, con conteo y centavos; total = Σ tramos", () => {
    const out = feeAgingRows(rows, TODAY, tenant);
    expect(out.rows).toEqual([
      { bucket: "0-30", count: 2, cents: 600_000 },
      { bucket: "31-60", count: 1, cents: 150_000 },
      { bucket: "61-90", count: 0, cents: 0 },
      { bucket: "90+", count: 1, cents: 100_000 },
    ]);
    expect(out.total).toEqual({ count: 4, cents: 850_000 });
  });

  it("[REP+4k] la Secretaria ve SOLO conteos: todos los centavos null, nunca «$ 0»", () => {
    const out = feeAgingRows(rows, TODAY, desk);
    expect(out.rows.map((r) => r.cents)).toEqual([null, null, null, null]);
    expect(out.total).toEqual({ count: 4, cents: null });
    expect(feeAgingRows([], TODAY, { kind: "none" }).total).toEqual({ count: 0, cents: null });
  });
});

describe("[REP+4k] 4B: «Pendiente de la OS» suma el copago que tomó la OS", () => {
  it("[REP+4k] sesiones × arancel + copagoInsurerCents; sin arancel cargado → null (no se inventa un monto)", () => {
    expect(insurerPendingCents(3, 200_000, 0)).toBe(600_000);
    expect(insurerPendingCents(3, 200_000, 150_000)).toBe(750_000);
    expect(insurerPendingCents(2, 0, 150_000)).toBeNull();
    expect(insurerPendingCents(2, 200_000, null)).toBe(400_000);
  });
});

// INT-W1: las fuentes de Reportes+ son las mismas de AUS-K (una sola regla de «qué es cancelación» y «del paciente»).
describe("[REP+5k] fuentes de cierre de Reportes+ = las de AUS-K (`lib/booking-close-logic.ts`)", () => {
  it("excluidas = SYSTEM_CANCEL_SOURCES; del paciente = las PATIENT_* de FEE_CAPABLE_CANCEL_SOURCES", () => {
    expect([...REPORT_LATE_CANCEL_EXCLUDED_SOURCES].sort()).toEqual([...SYSTEM_CANCEL_SOURCES].sort());
    expect([...REPORT_PATIENT_CANCEL_SOURCES].sort()).toEqual(FEE_CAPABLE_CANCEL_SOURCES.filter((s) => s.startsWith("PATIENT_")).sort());
  });
});
