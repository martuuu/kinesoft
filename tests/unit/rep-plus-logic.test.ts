/**
 * [REP+2k] [REP+4k] · BC3 Reportes+ (C-REP+, ADR-048) · proyección PURA de REP+K (`lib/reports/report-logic.ts`):
 * leyenda «Se registran desde» y cobertura del período, conteos de tardías y de cargos, plata de los cargos desde la
 * columna `json`, antigüedad de los cargos pendientes por alcance y «Pendiente de la OS» con 4B. Los IDs `[REP+nk]` son
 * la parte de REP+K de `[REP+n]` (§F); la de los loaders y la página es de AUS-T / REP+S / REP+U.
 * CF6a · RC-S: la columna `json` de (a) pasó a ser un array por profesional (C-RC1); `[CF6-RC-S1]` / `[CF6-RC-S3]` fijan
 * acá la parte pura (Σ filas = total, alcance, nombres y orden); la de la base está en `tests/integration/cf6-rc.test.ts`.
 */
import { describe, expect, it } from "vitest";
import {
  addFeeEvent,
  addLateCancels,
  emptyFeeCounts,
  emptyLateCancelCounts,
  feeAgingRows,
  feeCollectedCents,
  feeMoneyFromJson,
  insurerPendingCents,
  projectFeeMoney,
  sumFeeMoney,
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
  const zero = { count: 0, cents: 0 };
  const zeros = { generated: zero, collectedManual: zero, collectedOnline: zero, collectedDeposit: zero, waived: zero };

  it("[REP+4k] feeMoneyFromJson: números o strings de bigint → centavos enteros; sin columna → todo 0", () => {
    // CF6a · RC-S (C-RC1): la columna es un array con una fila por profesional; el total es Σ filas.
    const m = feeMoneyFromJson([
      {
        pid: "p1",
        name: "  Ana Pérez ",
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
      },
    ]);
    const entries = {
      generated: { count: 4, cents: 1_150_000 },
      collectedManual: { count: 1, cents: 300_000 },
      collectedOnline: { count: 1, cents: 250_000 },
      collectedDeposit: { count: 2, cents: 300_000 },
      waived: { count: 1, cents: 100_000 },
    };
    expect(m).toEqual({ ...entries, byPractitioner: [{ practitionerId: "p1", practitionerName: "Ana Pérez", ...entries }] });
    expect(feeMoneyFromJson(null)).toEqual({ ...zeros, byPractitioner: [] });
    expect(feeMoneyFromJson("[]")).toEqual({ ...zeros, byPractitioner: [] });
    // Un string JSON (driver que no parsea json) también.
    expect(feeMoneyFromJson(JSON.stringify([{ pid: "p1", manualCents: 5, manualCount: 1 }])).collectedManual).toEqual({ count: 1, cents: 5 });
    expect(feeMoneyFromJson([{ pid: "p1", manualCents: "x", manualCount: -1 }]).collectedManual).toEqual(zero);
    // Otra forma (el objeto suelto de BC3, texto roto, filas sin pid) → 0 y sin filas: nunca un total sin sus filas.
    expect(feeMoneyFromJson({ manualCents: 5, manualCount: 1 })).toEqual({ ...zeros, byPractitioner: [] });
    expect(feeMoneyFromJson("{roto")).toEqual({ ...zeros, byPractitioner: [] });
    expect(feeMoneyFromJson([{ manualCents: 5, manualCount: 1 }, null, 3])).toEqual({ ...zeros, byPractitioner: [] });
    // Sin nombre → el de la app; la fila de la cuenta del consultorio → «Consultorio».
    const names = feeMoneyFromJson([{ pid: "p9", name: null }, { pid: "consultorio" }]).byPractitioner?.map((r) => r.practitionerName);
    expect(names).toEqual(["Profesional sin nombre", "Consultorio"]);
  });
});

describe("[CF6-RC-S1] [CF6-RC-S3] desglose de (a) por profesional (C-RC1, C-RC3; proyección pura)", () => {
  const e = (count: number, cents: number) => ({ count, cents });
  const json = [
    { pid: "p1", name: "Ana", generatedCount: 2, generatedCents: 800_000, manualCount: 1, manualCents: 300_000, onlineCount: 1, onlineCents: 250_000, depositCount: 1, depositCents: 50_000, waivedCount: 0, waivedCents: 0 },
    { pid: "p2", name: "Bruno", generatedCount: 1, generatedCents: 500_000, manualCount: 0, manualCents: 0, onlineCount: 0, onlineCents: 0, depositCount: 0, depositCents: 0, waivedCount: 1, waivedCents: 500_000 },
    { pid: "p3", name: "Carla", generatedCount: 1, generatedCents: 200_000, manualCount: 1, manualCents: 200_000, onlineCount: 0, onlineCents: 0, depositCount: 0, depositCents: 0, waivedCount: 0, waivedCents: 0 },
  ];
  const keys = ["generated", "collectedManual", "collectedOnline", "collectedDeposit", "waived"] as const;
  const sumOf = (m: ReturnType<typeof feeMoneyFromJson>) =>
    Object.fromEntries(keys.map((k) => [k, (m.byPractitioner ?? []).reduce((a, r) => ({ count: a.count + r[k].count, cents: a.cents + r[k].cents }), e(0, 0))]));

  it("[CF6-RC-S1] Σ por profesional = total, en el parseo y después de proyectar", () => {
    const all = feeMoneyFromJson(json);
    expect(all.byPractitioner).toHaveLength(3);
    expect(Object.fromEntries(keys.map((k) => [k, all[k]]))).toEqual(sumOf(all));
    expect(all.generated).toEqual(e(4, 1_500_000));
    expect(all.collectedManual).toEqual(e(2, 500_000));
    const projected = projectFeeMoney(all, { kind: "tenant" }, null);
    expect(Object.fromEntries(keys.map((k) => [k, projected[k]]))).toEqual(sumOf(projected));
    // sumFeeMoney: el total sale SIEMPRE de las filas.
    expect(sumFeeMoney([]).generated).toEqual(e(0, 0));
  });

  it("[CF6-RC-S3] el Profesional ve solo su fila (y su total); con ?pro, esa fila; none → nada", () => {
    const all = feeMoneyFromJson(json);
    const own = projectFeeMoney(all, { kind: "own", practitionerId: "p2" }, null);
    expect(own.byPractitioner?.map((r) => r.practitionerId)).toEqual(["p2"]);
    expect(own.generated).toEqual(e(1, 500_000));
    expect(own.collectedManual).toEqual(e(0, 0)); // lo de Ana no se cuela en el total
    // `?pro` en el alcance `own` no abre la fila de un colega.
    expect(projectFeeMoney(all, { kind: "own", practitionerId: "p2" }, "p1").byPractitioner?.map((r) => r.practitionerId)).toEqual(["p2"]);
    const pro = projectFeeMoney(all, { kind: "tenant" }, "p3");
    expect(pro.byPractitioner?.map((r) => r.practitionerId)).toEqual(["p3"]);
    expect(pro.collectedManual).toEqual(e(1, 200_000));
    expect(projectFeeMoney(all, { kind: "none" }, null)).toEqual(sumFeeMoney([]));
  });

  it("[CF6-RC-S1] nombres y orden de la tabla de (a); el resto por nombre; «Cargos cobrados» = a mano + MP", () => {
    const all = feeMoneyFromJson(json);
    const out = projectFeeMoney(all, { kind: "tenant" }, null, new Map([["p3", "Carla R."]]), ["p3", "p1"]);
    expect(out.byPractitioner?.map((r) => [r.practitionerId, r.practitionerName])).toEqual([
      ["p3", "Carla R."],
      ["p1", "Ana"],
      ["p2", "Bruno"],
    ]);
    // Default B20: la columna suma a mano + MP; lo cubierto por la seña no es plata nueva.
    expect(feeCollectedCents(out.byPractitioner![1])).toBe(550_000);
    expect(feeCollectedCents(out)).toBe(750_000);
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
