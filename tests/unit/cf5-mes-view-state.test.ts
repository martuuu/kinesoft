import { describe, it, expect } from "vitest";
import {
  formatMinutes,
  isoWeekOfDayKey,
  loadPercentLabel,
  monthCellModel,
  monthGridFocusMove,
  monthGridModel,
  monthLoadCell,
  monthLoadGridModel,
  monthLoadLevel,
  monthTurnosCell,
  monthTurnosGridModel,
  monthTurnosPerCell,
  monthWeekLoad,
  pickMonthData,
  type MonthCellContext,
} from "@/lib/agenda-month-view-state";
import { monthGridRange } from "@/lib/agenda-client-state";
import { dayKeyRange } from "@/lib/availability/day";
import {
  MONTH_TURNO_NO_SHOW,
  MONTH_TURNO_OVERBOOKED,
  MONTH_TURNO_PENDING,
  type AgendaMonthCarga,
  type AgendaMonthDay,
  type AgendaMonthSummary,
  type AgendaMonthTurnos,
  type MonthTurno,
} from "@/lib/agenda-month-types";

/**
 * [CF5-MES16..23] cf5-design-mes §7 (MES-V): modelo PURO de la vista Mes con los modos «Turnos» y «Carga». Todo es
 * aritmética sobre DayKeys y minutos enteros: corre igual en TZ=UTC (Vercel) y en AR.
 */

const PRACS = [
  { id: "p1", name: "Laura Pérez", initials: "LP" },
  { id: "p2", name: "Martín Gómez", initials: "MG" },
  { id: "p3", name: "Ana Ruiz", initials: "AR" },
];

const ctx = (over: Partial<MonthCellContext> = {}): MonthCellContext => ({
  monthKey: "2026-11",
  todayKey: "2026-11-02",
  selectedIds: [],
  practitioners: PRACS,
  hideNoShow: false,
  ...over,
});

// Martes 3 de noviembre de 2026: 12 turnos visibles con «Todos».
const TUE: AgendaMonthDay = { k: "2026-11-03", c: { p1: [5, 0], p2: [4, 0], p3: [3, 0] } };
const TUE_TURNOS: MonthTurno[] = [
  [630, "Martina G.", 0],
  [660, "Juan P.", 1, MONTH_TURNO_PENDING],
  [690, "Sin asignar", 2],
];
const T_P = ["p1", "p2", "p3"];

describe("[CF5-MES16] celda «Turnos»", () => {
  it("[CF5-MES16a] hasta 3 líneas (2 en compacta) y «+N» = cuenta − mostrados", () => {
    expect(monthTurnosPerCell("comfortable")).toBe(3);
    expect(monthTurnosPerCell(undefined)).toBe(3);
    expect(monthTurnosPerCell("compact")).toBe(2);
    const cell = monthCellModel(TUE, ctx());
    const m = monthTurnosCell(cell, TUE_TURNOS, T_P, { ...ctx(), perCell: 3 });
    expect(m.lines.map((l) => `${l.time} ${l.name}`)).toEqual(["10:30 Martina G.", "11:00 Juan P.", "11:30 Sin asignar"]);
    expect(m.more).toBe(9);
    const compact = monthTurnosCell(cell, TUE_TURNOS, T_P, { ...ctx(), perCell: 2 });
    expect(compact.lines).toHaveLength(2);
    expect(compact.more).toBe(10);
  });

  it("[CF5-MES16b] «+N» nunca da negativo: con una cuenta menor que la lista se recorta la lista", () => {
    const one: AgendaMonthDay = { k: "2026-11-03", c: { p1: [1, 0] } };
    const m = monthTurnosCell(monthCellModel(one, ctx()), TUE_TURNOS, T_P, { ...ctx(), perCell: 3 });
    expect(m.lines).toHaveLength(1);
    expect(m.more).toBe(0);
    const none = monthTurnosCell(monthCellModel({ k: "2026-11-03" }, ctx()), TUE_TURNOS, T_P, { ...ctx(), perCell: 3 });
    expect(none.lines).toEqual([]);
    expect(none.more).toBe(0);
    // Día sin turnos en el extra (`0`): todo va a «+N».
    const empty = monthTurnosCell(monthCellModel(TUE, ctx()), 0, T_P, { ...ctx(), perCell: 3 });
    expect(empty.lines).toEqual([]);
    expect(empty.more).toBe(12);
  });

  it("[CF5-MES16c] iniciales del profesional solo con más de uno visible", () => {
    const all = monthTurnosCell(monthCellModel(TUE, ctx()), TUE_TURNOS, T_P, { ...ctx(), perCell: 3 });
    expect(all.lines.map((l) => l.initials)).toEqual(["LP", "MG", "AR"]);
    const two = ctx({ selectedIds: ["p1", "p2"] });
    expect(monthTurnosCell(monthCellModel(TUE, two), TUE_TURNOS.slice(0, 2), T_P, { ...two, perCell: 3 }).lines[0].initials).toBe(
      "LP"
    );
    const solo = ctx({ selectedIds: ["p1"] });
    const s = monthTurnosCell(monthCellModel(TUE, solo), [TUE_TURNOS[0]], T_P, { ...solo, perCell: 3 });
    expect(s.lines[0].initials).toBeNull();
    // «Todos» con un solo profesional en la lista: tampoco.
    const lone = ctx({ practitioners: [PRACS[0]] });
    expect(monthTurnosCell(monthCellModel(TUE, lone), TUE_TURNOS, T_P, { ...lone, perCell: 3 }).lines[0].initials).toBeNull();
  });

  it("[CF5-MES16d] flags y ausentes ocultos (D-CF5-MES9: fuera de la lista y del «+N»)", () => {
    const day: AgendaMonthDay = { k: "2026-11-03", c: { p1: [3, 1] } };
    const ts: MonthTurno[] = [
      [540, "Ana B.", 0, MONTH_TURNO_NO_SHOW],
      [600, "Carla D.", 0, MONTH_TURNO_OVERBOOKED],
      [660, "Eva F.", 0],
    ];
    const shown = monthTurnosCell(monthCellModel(day, ctx()), ts, ["p1"], { ...ctx(), perCell: 3 });
    expect(shown.lines.map((l) => [l.noShow, l.pending, l.overbooked])).toEqual([
      [true, false, false],
      [false, false, true],
      [false, false, false],
    ]);
    const hide = ctx({ hideNoShow: true });
    const hidden = monthTurnosCell(monthCellModel(day, hide), ts, ["p1"], { ...hide, perCell: 3 });
    expect(hidden.lines.map((l) => l.name)).toEqual(["Carla D.", "Eva F."]);
    expect(hidden.more).toBe(0);
  });

  it("[CF5-MES16e] aria literal (design §4)", () => {
    const day: AgendaMonthDay = { ...TUE, l: { p2: "p" }, d: { p2: "Reunión" } };
    const m = monthTurnosCell(monthCellModel(day, ctx()), TUE_TURNOS, T_P, { ...ctx(), perCell: 3 });
    expect(m.ariaLabel).toBe(
      "Martes 3 de noviembre: 12 turnos (10:30 Martina G. (Laura Pérez), 11:00 Juan P. (Martín Gómez, pendiente), " +
        "11:30 Sin asignar (Ana Ruiz), y 9 más), bloqueado en parte: Reunión. Ver el día"
    );
    const solo = ctx({ selectedIds: ["p1"] });
    const one: AgendaMonthDay = { k: "2026-11-03", c: { p1: [1, 0] } };
    expect(monthTurnosCell(monthCellModel(one, solo), [TUE_TURNOS[0]], T_P, { ...solo, perCell: 3 }).ariaLabel).toBe(
      "Martes 3 de noviembre: 1 turno (10:30 Martina G.). Ver el día"
    );
    expect(monthTurnosCell(monthCellModel({ k: "2026-11-02" }, ctx()), 0, T_P, { ...ctx(), perCell: 3 }).ariaLabel).toBe(
      "Hoy, lunes 2 de noviembre: sin turnos. Ver el día"
    );
  });
});

// ── Resumen de prueba: grilla de noviembre de 2026 (26-oct → 6-dic, 42 días) ────────────────────────────────────────
const RANGE = monthGridRange("2026-11-10");
const KEYS = dayKeyRange(RANGE.from, RANGE.to);
const idx = (k: string) => KEYS.indexOf(k);
const summary = (over: Partial<AgendaMonthSummary> = {}, loc: string | null = null): AgendaMonthSummary => ({
  from: RANGE.from,
  to: RANGE.to,
  locationId: loc,
  days: KEYS.map((k) => (k === "2026-11-03" ? TUE : { k })),
  ...over,
});
const turnosExtra = (pros: string[], ns: boolean, d: AgendaMonthTurnos["d"]): AgendaMonthTurnos => ({ pros, ns, p: T_P, d });
const dWith = (k: string, ts: MonthTurno[]): AgendaMonthTurnos["d"] => KEYS.map((key) => (key === k ? ts : 0));

describe("[CF5-MES17] interino de «Turnos»", () => {
  it("[CF5-MES17a] con `pros` distintos filtra por `p[pi]` y marca desactualizado", () => {
    const old = summary({ t: turnosExtra([], true, dWith("2026-11-03", TUE_TURNOS)) });
    const pick = pickMonthData([old], {
      from: RANGE.from,
      to: RANGE.to,
      locationId: null,
      mode: "turnos",
      pros: ["p2"],
      ns: true,
    });
    expect(pick).not.toBeNull();
    expect(pick!.stale).toBe(true);
    expect(pick!.exact).toBe(false);
    expect(pick!.t!.pros).toEqual(["p2"]);
    expect(pick!.t!.d[idx("2026-11-03")]).toEqual([[660, "Juan P.", 1, MONTH_TURNO_PENDING]]);
  });

  it("[CF5-MES17b] con `ns` distinto saca los ausentes y marca desactualizado", () => {
    const ts: MonthTurno[] = [[540, "Ana B.", 0, MONTH_TURNO_NO_SHOW], [600, "Eva F.", 0]];
    const old = summary({ t: turnosExtra([], true, dWith("2026-11-03", ts)) });
    const pick = pickMonthData([old], { from: RANGE.from, to: RANGE.to, locationId: null, mode: "turnos", pros: [], ns: false });
    expect(pick!.stale).toBe(true);
    expect(pick!.t!.ns).toBe(false);
    expect(pick!.t!.d[idx("2026-11-03")]).toEqual([[600, "Eva F.", 0]]);
    // Un día que queda vacío vuelve a `0`.
    const onlyNoShow = summary({ t: turnosExtra([], true, dWith("2026-11-03", [ts[0]])) });
    const p2 = pickMonthData([onlyNoShow], { from: RANGE.from, to: RANGE.to, locationId: null, mode: "turnos", pros: [], ns: false });
    expect(p2!.t!.d[idx("2026-11-03")]).toBe(0);
  });

  it("[CF5-MES17c] el interino nunca sale de otro rango o de otra sede", () => {
    const other = summary({ t: turnosExtra([], true, dWith("2026-11-03", TUE_TURNOS)) }, "loc-norte");
    const base = summary();
    const pick = pickMonthData([other, base], { from: RANGE.from, to: RANGE.to, locationId: null, mode: "turnos", pros: [], ns: true });
    expect(pick!.base).toBe(base);
    expect(pick!.t).toBeNull();
    expect(pick!.stale).toBe(false);
  });
});

describe("[CF5-MES16f] grilla «Turnos»", () => {
  it("[CF5-MES16f] cada celda trae sus líneas alineadas por día; sin `t`, todo va a «+N»", () => {
    const c = { ...ctx(), showSaturday: true, showSunday: true, perCell: 3 };
    const g = monthTurnosGridModel(summary({ t: turnosExtra([], true, dWith("2026-11-03", TUE_TURNOS)) }), c);
    const tue = g.weeks[1][1];
    expect(tue.key).toBe("2026-11-03");
    expect(tue.turnos.lines).toHaveLength(3);
    expect(tue.turnos.more).toBe(9);
    const bare = monthTurnosGridModel(summary(), c).weeks[1][1];
    expect(bare.turnos.lines).toEqual([]);
    expect(bare.turnos.more).toBe(12);
  });
});

describe("[CF5-MES18] celda «Carga»", () => {
  const carga = (cells: AgendaMonthCarga["d"][number]): { p: string[]; loads: AgendaMonthCarga["d"][number] } => ({
    p: T_P,
    loads: cells,
  });

  it("[CF5-MES18a] Σ ocupados / Σ disponibles de los visibles", () => {
    const { p, loads } = carga([[240, 120], [240, 60], [120, 120]]);
    const all = monthLoadCell(monthCellModel(TUE, ctx()), loads, p, ctx());
    expect([all.avail, all.busy]).toEqual([600, 300]);
    expect(all.pctLabel).toBe("50 %");
    const sel = ctx({ selectedIds: ["p1", "p3"] });
    const two = monthLoadCell(monthCellModel(TUE, sel), loads, p, sel);
    expect([two.avail, two.busy, two.pctLabel]).toEqual([360, 240, "67 %"]);
    // Detalle por profesional (panel de mobile), en el orden de los chips.
    expect(two.perPractitioner.map((x) => [x.id, x.pctLabel])).toEqual([
      ["p1", "50 %"],
      ["p3", "100 %"],
    ]);
  });

  it("[CF5-MES18b] «Todos» suma también a quien tiene turnos y no está en la lista", () => {
    const loads: AgendaMonthCarga["d"][number] = [[240, 120], 0, 0, [0, 0, 2]];
    const m = monthLoadCell(monthCellModel(TUE, ctx()), loads, [...T_P, "p-viejo"], ctx());
    expect(m.over).toBe(2);
    expect(m.overLabel).toBe("▲ 2");
  });

  it("[CF5-MES18c] sin disponible → sin % y con su estado (bloqueado / sin atención / sin horario)", () => {
    const locked: AgendaMonthDay = { k: "2026-11-03", l: { p1: "l", p2: "l", p3: "l" }, d: { p1: "Vacaciones" } };
    const lm = monthLoadCell(monthCellModel(locked, ctx()), 0, T_P, ctx());
    expect(lm.pctLabel).toBeNull();
    expect(lm.level).toBeNull();
    expect(lm.state).toBe("locked");
    expect(lm.ariaLabel).toBe("Martes 3 de noviembre: bloqueado: Vacaciones. Ver el día");
    const off: AgendaMonthDay = { k: "2026-11-08", l: { p1: "x", p2: "x", p3: "x" }, c: { p1: [3, 0] } };
    const om = monthLoadCell(monthCellModel(off, ctx()), [[0, 0, 3], 0, 0], T_P, ctx());
    expect(om.state).toBe("off");
    expect(om.overLabel).toBe("▲ 3 fuera de horario");
    expect(om.ariaLabel).toBe("Domingo 8 de noviembre: sin atención, 3 turnos, 3 fuera de horario. Ver el día");
    const none = monthLoadCell(monthCellModel({ k: "2026-11-04" }, ctx()), 0, T_P, ctx());
    expect(none.state).toBe("none");
    expect(none.ariaLabel).toBe("Miércoles 4 de noviembre: sin horario. Ver el día");
  });

  it("[CF5-MES18d] redondeo: «1 %» si 0 < x < 1; «99 %» con 99,6; «100 %» solo lleno; 0 → «0 %»", () => {
    expect(loadPercentLabel(1, 1000)).toBe("1 %");
    expect(loadPercentLabel(996, 1000)).toBe("99 %");
    expect(loadPercentLabel(1000, 1000)).toBe("100 %");
    expect(loadPercentLabel(0, 480)).toBe("0 %");
    expect(loadPercentLabel(0, 0)).toBeNull();
    expect(loadPercentLabel(310, 500)).toBe("62 %");
  });

  it("[CF5-MES18e] niveles 0-5 por quintil fijo del % que se muestra (D-CF5-MES10)", () => {
    expect(monthLoadLevel(0, 480)).toBe(0);
    expect(monthLoadLevel(1, 1000)).toBe(1);
    expect(monthLoadLevel(200, 1000)).toBe(1);
    expect(monthLoadLevel(210, 1000)).toBe(2);
    expect(monthLoadLevel(400, 1000)).toBe(2);
    expect(monthLoadLevel(600, 1000)).toBe(3);
    expect(monthLoadLevel(800, 1000)).toBe(4);
    expect(monthLoadLevel(810, 1000)).toBe(5);
    expect(monthLoadLevel(1000, 1000)).toBe(5);
    expect(monthLoadLevel(0, 0)).toBeNull();
  });

  it("[CF5-MES18f] ▲ sobreturnos y aria literal", () => {
    const day: AgendaMonthDay = { ...TUE, l: { p2: "p" }, d: { p2: "Reunión" } };
    const m = monthLoadCell(monthCellModel(day, ctx()), [[300, 200, 1], [200, 110], 0], T_P, ctx());
    expect(m.pctLabel).toBe("62 %");
    expect(m.level).toBe(4);
    expect(m.over).toBe(1);
    expect(m.overLabel).toBe("▲ 1");
    expect(m.state).toBe("load");
    expect(m.ariaLabel).toBe(
      "Martes 3 de noviembre: 62 % ocupado (5 h 10 min de 8 h 20 min), 12 turnos, 1 sobreturno, bloqueado en parte: Reunión. Ver el día"
    );
  });
});

describe("[CF5-MES19] semana ISO y resumen semanal", () => {
  it("[CF5-MES19a] número de semana ISO", () => {
    expect(isoWeekOfDayKey("2026-11-09")).toBe(46);
    expect(isoWeekOfDayKey("2026-11-15")).toBe(46);
    expect(isoWeekOfDayKey("2026-12-28")).toBe(53);
    expect(isoWeekOfDayKey("2024-12-30")).toBe(1);
    expect(isoWeekOfDayKey("2027-01-03")).toBe(53);
  });

  it("[CF5-MES19b] resumen con los días VISIBLES y aria literal", () => {
    const w = monthWeekLoad([
      { key: "2026-11-09", avail: 600, busy: 300 },
      { key: "2026-11-10", avail: 600, busy: 300 },
      { key: "2026-11-11", avail: 600, busy: 300 },
      { key: "2026-11-12", avail: 600, busy: 600 },
      { key: "2026-11-13", avail: 600, busy: 360 },
      { key: "2026-11-14", avail: 0, busy: 0 },
      { key: "2026-11-15", avail: 0, busy: 0 },
    ]);
    expect(w.week).toBe(46);
    expect(w.shortLabel).toBe("sem 46");
    expect(w.label).toBe("62 % ocupado");
    expect(w.ariaLabel).toBe("Semana 46, del 9 al 15 de noviembre: 62 % ocupado (31 h de 50 h)");
  });

  it("[CF5-MES19c] la grilla pasa solo las columnas visibles: el sábado oculto no suma", () => {
    const loads: AgendaMonthCarga["d"] = KEYS.map((k) => (k === "2026-11-13" ? [[600, 600]] : k === "2026-11-14" ? [[600, 0]] : 0));
    const s = summary({ m: { p: ["p1"], d: loads } });
    const c = { ...ctx(), showSaturday: false, showSunday: false };
    const g = monthLoadGridModel(s, c);
    const week = g.weeks[idx("2026-11-09") / 7];
    expect(week.cells.map((x) => x.key)).toEqual(["2026-11-09", "2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13"]);
    expect(week.summary.label).toBe("100 % ocupado");
    expect(week.summary.ariaLabel).toBe("Semana 46, del 9 al 13 de noviembre: 100 % ocupado (10 h de 10 h)");
    const withSat = monthLoadGridModel(s, { ...c, showSaturday: true });
    expect(withSat.weeks[idx("2026-11-09") / 7].summary.label).toBe("50 % ocupado");
  });

  it("[CF5-MES19d] semana sin horario y semana que cruza de mes", () => {
    const empty = monthWeekLoad([
      { key: "2026-11-30", avail: 0, busy: 0 },
      { key: "2026-12-06", avail: 0, busy: 0 },
    ]);
    expect(empty.label).toBe("sin horario");
    expect(empty.pctLabel).toBeNull();
    expect(empty.ariaLabel).toBe("Semana 49, del 30 de noviembre al 6 de diciembre: sin horario");
  });
});

describe("[CF5-MES20] total del mes", () => {
  it("[CF5-MES20a] solo los días del mes (la semana anterior y la siguiente de la grilla no cuentan)", () => {
    const loads: AgendaMonthCarga["d"] = KEYS.map((k) =>
      k === "2026-10-30" ? [[600, 600]] : k === "2026-11-03" ? [[600, 150]] : k === "2026-12-01" ? [[600, 600]] : 0
    );
    const g = monthLoadGridModel(summary({ m: { p: ["p1"], d: loads } }), { ...ctx(), showSaturday: true, showSunday: true });
    expect(g.total.avail).toBe(600);
    expect(g.total.busy).toBe(150);
    expect(g.total.label).toBe("Noviembre: 25 % ocupado");
    const none = monthLoadGridModel(summary({ m: { p: ["p1"], d: KEYS.map(() => 0) } }), {
      ...ctx(),
      showSaturday: true,
      showSunday: true,
    });
    expect(none.total.label).toBe("Noviembre: sin horario");
  });

  it("[CF5-MES20b] sin `m` todavía: celdas sin carga, sin romper", () => {
    const g = monthLoadGridModel(summary(), { ...ctx(), showSaturday: true, showSunday: true });
    expect(g.weeks).toHaveLength(6);
    expect(g.weeks[0].cells[0].load.state).toBe("none");
  });
});

describe("[CF5-MES21] pickMonthData", () => {
  const W = { from: RANGE.from, to: RANGE.to, locationId: null as string | null };

  it("[CF5-MES21a] base = la más nueva del rango y la sede; sin ninguna → null", () => {
    const a = summary();
    const b = summary();
    expect(pickMonthData([a, b], { ...W, mode: "carga", pros: [], ns: true })!.base).toBe(b);
    expect(pickMonthData([a, null, undefined], { ...W, mode: "carga", pros: [], ns: true })!.base).toBe(a);
    expect(pickMonthData([summary({}, "loc-x")], { ...W, mode: "carga", pros: [], ns: true })).toBeNull();
    expect(pickMonthData([], { ...W, mode: "turnos", pros: [], ns: true })).toBeNull();
  });

  it("[CF5-MES21b] extra exacto: modo, `pros` (sin importar el orden) y `ns`", () => {
    const t = turnosExtra(["p1", "p2"], true, dWith("2026-11-03", TUE_TURNOS));
    const withT = summary({ t });
    const newerBase = summary();
    const pick = pickMonthData([withT, newerBase], { ...W, mode: "turnos", pros: ["p2", "p1"], ns: true });
    expect(pick!.base).toBe(newerBase);
    expect(pick!.t).toBe(t);
    expect(pick!.exact).toBe(true);
    expect(pick!.stale).toBe(false);
    expect(pick!.m).toBeNull();
  });

  it("[CF5-MES21c] Carga: el `m` más nuevo del rango y la sede (no depende de la selección)", () => {
    const m1: AgendaMonthCarga = { p: ["p1"], d: KEYS.map(() => 0) };
    const m2: AgendaMonthCarga = { p: ["p1", "p2"], d: KEYS.map(() => 0) };
    const pick = pickMonthData([summary({ m: m1 }), summary({ m: m2 }), summary()], { ...W, mode: "carga", pros: ["p9"], ns: false });
    expect(pick!.m).toBe(m2);
    expect(pick!.exact).toBe(true);
    expect(pick!.t).toBeNull();
    const missing = pickMonthData([summary()], { ...W, mode: "carga", pros: [], ns: true });
    expect(missing!.m).toBeNull();
    expect(missing!.exact).toBe(false);
  });
});

describe("[CF5-MES22] foco con flechas (roving tabindex)", () => {
  const grid = monthGridModel(summary(), { ...ctx(), showSaturday: false, showSunday: false }).weeks;

  it("[CF5-MES22a] ←/→ por día saltean las columnas ocultas (vie → lun siguiente)", () => {
    expect(monthGridFocusMove(grid, "2026-11-10", "ArrowRight")).toBe("2026-11-11");
    expect(monthGridFocusMove(grid, "2026-11-13", "ArrowRight")).toBe("2026-11-16");
    expect(monthGridFocusMove(grid, "2026-11-16", "ArrowLeft")).toBe("2026-11-13");
  });

  it("[CF5-MES22b] ↑/↓ por semana", () => {
    expect(monthGridFocusMove(grid, "2026-11-11", "ArrowDown")).toBe("2026-11-18");
    expect(monthGridFocusMove(grid, "2026-11-11", "ArrowUp")).toBe("2026-11-04");
  });

  it("[CF5-MES22c] no sale de la grilla", () => {
    expect(monthGridFocusMove(grid, RANGE.from, "ArrowLeft")).toBe(RANGE.from);
    expect(monthGridFocusMove(grid, RANGE.from, "ArrowUp")).toBe(RANGE.from);
    expect(monthGridFocusMove(grid, "2026-12-04", "ArrowRight")).toBe("2026-12-04");
    expect(monthGridFocusMove(grid, "2026-12-02", "ArrowDown")).toBe("2026-12-02");
  });

  it("[CF5-MES22d] Home/End al inicio y al fin de la fila visible; otra tecla o día ajeno → null", () => {
    expect(monthGridFocusMove(grid, "2026-11-11", "Home")).toBe("2026-11-09");
    expect(monthGridFocusMove(grid, "2026-11-11", "End")).toBe("2026-11-13");
    const full = monthGridModel(summary(), { ...ctx(), showSaturday: true, showSunday: true }).weeks;
    expect(monthGridFocusMove(full, "2026-11-11", "End")).toBe("2026-11-15");
    expect(monthGridFocusMove(grid, "2026-11-11", "Enter")).toBeNull();
    expect(monthGridFocusMove(grid, "2026-11-14", "ArrowRight")).toBeNull();
  });
});

describe("[CF5-MES23] formatMinutes", () => {
  it("[CF5-MES23a] horas y minutos en texto", () => {
    expect(formatMinutes(310)).toBe("5 h 10 min");
    expect(formatMinutes(60)).toBe("1 h");
    expect(formatMinutes(45)).toBe("45 min");
    expect(formatMinutes(0)).toBe("0 min");
    expect(formatMinutes(3000)).toBe("50 h");
  });
});
