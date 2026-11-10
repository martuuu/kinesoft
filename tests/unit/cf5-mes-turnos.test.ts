/**
 * CF5-MES · MES-T (cf5-design-mes §7, tests 11-15): las piezas puras del modo «Turnos» del Mes
 * (`lib/agenda-month-turnos.ts`). Corren en TZ=UTC y en AR: el día y el minuto salen de `lib/datetime-ar.ts`, así que
 * un turno de las 23:30 AR (02:30 UTC del día siguiente) cae en su día AR en cualquier host.
 *
 * Decisión de Martin (10-nov, E4): «10:30 Martina G.» para quien ve la Semana; el apellido completo NUNCA sale del
 * server. Por eso [CF5-MES12] afirma sobre `JSON.stringify` del resultado entero, no sobre un campo.
 */
import { describe, expect, it } from "vitest";
import {
  buildMonthDayList,
  buildMonthTurnos,
  monthTurnoFlags,
  monthTurnoName,
  pickMonthTurnos,
  type MonthPatientNames,
  type MonthTurnoRow,
} from "@/lib/agenda-month-turnos";
import {
  MONTH_DAY_LIST_MAX,
  MONTH_TURNO_NO_SHOW,
  MONTH_TURNO_OVERBOOKED,
  MONTH_TURNO_PENDING,
} from "@/lib/agenda-month-types";

/** Instante de pared AR (UTC-3, sin horario de verano). */
const at = (dayKey: string, hhmm: string) => new Date(`${dayKey}T${hhmm}:00-03:00`);

let seq = 0;
function row(over: Partial<MonthTurnoRow> & { scheduledFor: Date }): MonthTurnoRow {
  seq++;
  return {
    id: `b${String(seq).padStart(3, "0")}`,
    practitionerId: "pA",
    status: "CONFIRMED",
    isOverbooked: false,
    patientId: null,
    guestName: null,
    paymentStatus: "UNPAID",
    idempotencyKey: `agenda-key-${seq}`,
    ...over,
  };
}

const names: MonthPatientNames = new Map([
  ["pat1", { firstName: "María", lastName: "González" }],
  ["pat2", { firstName: "Juan", lastName: "de la Fuente" }],
  ["pat3", { firstName: "Martina", lastName: "Gutiérrez Pereyra" }],
]);

const Q = { from: "2026-11-09", to: "2026-11-15", pros: [] as string[], noShow: true };

describe("[CF5-MES11] pickMonthTurnos: los 3 primeros por día de la selección, por (hora AR, id)", () => {
  it("[CF5-MES11] ordena por hora AR y desempata por id; corta en perDay", () => {
    const rows = [
      row({ id: "z9", scheduledFor: at("2026-11-10", "11:00") }),
      row({ id: "b2", scheduledFor: at("2026-11-10", "09:00") }),
      row({ id: "a1", scheduledFor: at("2026-11-10", "09:00") }),
      row({ id: "c3", scheduledFor: at("2026-11-10", "10:00") }),
      row({ id: "d4", scheduledFor: at("2026-11-10", "08:30") }),
    ];
    const { picked } = pickMonthTurnos(rows, Q, 3);
    expect(picked).toHaveLength(7); // alineado con los días de from..to
    expect(picked[1].map((r) => r.id)).toEqual(["d4", "a1", "b2"]);
    expect(picked[0]).toEqual([]);
  });

  it("[CF5-MES11] día AR: 23:30 AR cae en su día aunque en UTC ya sea el siguiente; fuera del rango no entra", () => {
    const rows = [
      row({ id: "late", scheduledFor: at("2026-11-09", "23:30") }),
      row({ id: "out", scheduledFor: at("2026-11-16", "00:10") }),
      row({ id: "before", scheduledFor: at("2026-11-08", "23:59") }),
    ];
    const { picked } = pickMonthTurnos(rows, Q, 3);
    expect(picked[0].map((r) => r.id)).toEqual(["late"]);
    expect(picked.flat().map((r) => r.id)).toEqual(["late"]);
  });

  it("[CF5-MES11] `pros: []` = Todos, incluidos profesionales que no están en ninguna lista; con pros filtra", () => {
    const rows = [
      row({ id: "a", practitionerId: "pA", scheduledFor: at("2026-11-11", "09:00") }),
      row({ id: "b", practitionerId: "pB", scheduledFor: at("2026-11-11", "09:30") }),
      row({ id: "c", practitionerId: "pSuspendido", scheduledFor: at("2026-11-11", "10:00") }),
    ];
    expect(pickMonthTurnos(rows, Q, 3).picked[2].map((r) => r.id)).toEqual(["a", "b", "c"]);
    expect(pickMonthTurnos(rows, { ...Q, pros: ["pB"] }, 3).picked[2].map((r) => r.id)).toEqual(["b"]);
    // Los no elegidos no le roban lugar a los elegidos: el tope se aplica DESPUÉS de filtrar.
    const many = [
      ...[1, 2, 3, 4].map((i) => row({ id: `a${i}`, practitionerId: "pA", scheduledFor: at("2026-11-12", "08:00") })),
      row({ id: "b1", practitionerId: "pB", scheduledFor: at("2026-11-12", "12:00") }),
    ];
    expect(pickMonthTurnos(many, { ...Q, pros: ["pB"] }, 3).picked[3].map((r) => r.id)).toEqual(["b1"]);
  });

  it("[CF5-MES11] `noShow: false` saca a los ausentes (y no ocupan lugar); cancelados nunca", () => {
    const rows = [
      row({ id: "ns", status: "NO_SHOW", scheduledFor: at("2026-11-13", "08:00") }),
      row({ id: "cx", status: "CANCELLED", scheduledFor: at("2026-11-13", "08:10") }),
      row({ id: "ok1", status: "COMPLETED", scheduledFor: at("2026-11-13", "09:00") }),
      row({ id: "ok2", scheduledFor: at("2026-11-13", "10:00") }),
      row({ id: "ok3", status: "PENDING", scheduledFor: at("2026-11-13", "11:00") }),
    ];
    expect(pickMonthTurnos(rows, Q, 3).picked[4].map((r) => r.id)).toEqual(["ns", "ok1", "ok2"]);
    expect(pickMonthTurnos(rows, { ...Q, noShow: false }, 3).picked[4].map((r) => r.id)).toEqual([
      "ok1",
      "ok2",
      "ok3",
    ]);
  });
});

describe("[CF5-MES12] nombre corto: el apellido completo nunca sale", () => {
  it("[CF5-MES12] «María González» → «María G.»; la partícula «de» no da inicial; invitado; «Sin asignar»", () => {
    expect(monthTurnoName({ patientId: "pat1", guestName: null }, names)).toBe("María G.");
    expect(monthTurnoName({ patientId: "pat2", guestName: null }, names)).toBe("Juan F.");
    expect(monthTurnoName({ patientId: null, guestName: "Pedro Ramírez" }, names)).toBe("Pedro R.");
    expect(monthTurnoName({ patientId: null, guestName: null }, names)).toBe("Sin asignar");
    expect(monthTurnoName({ patientId: null, guestName: "   " }, names)).toBe("Sin asignar");
    // Paciente que no vino en `names` (no debería pasar): no se inventa nombre.
    expect(monthTurnoName({ patientId: "ajeno", guestName: null }, names)).toBe("Sin asignar");
    // Sin nombre de pila: solo la inicial del apellido (nunca el apellido entero).
    const odd: MonthPatientNames = new Map([["p", { firstName: " ", lastName: "Zabaleta" }]]);
    expect(monthTurnoName({ patientId: "p", guestName: null }, odd)).toBe("Z.");
  });

  it("[CF5-ZF5-1] invitado «Apellido, Nombre» se da vuelta: «Pérez, Juan» → «Juan P.» (el apellido no viaja entero)", () => {
    expect(monthTurnoName({ patientId: null, guestName: "Pérez, Juan" }, names)).toBe("Juan P.");
    expect(monthTurnoName({ patientId: null, guestName: "  González ,  María " }, names)).toBe("María G.");
    // Una sola palabra no se distingue de un nombre de pila: queda (default documentado, decide Martin).
    expect(monthTurnoName({ patientId: null, guestName: "Pérez" }, names)).toBe("Pérez");
    // Coma sin nada después: no se inventa un orden.
    expect(monthTurnoName({ patientId: null, guestName: "Pérez," }, names)).toBe("Pérez,");
  });

  it("[CF5-MES12] ningún `lastName` aparece en JSON.stringify de buildMonthTurnos ni de buildMonthDayList", () => {
    const rows = [
      row({ patientId: "pat1", scheduledFor: at("2026-11-10", "10:30") }),
      row({ patientId: "pat2", scheduledFor: at("2026-11-10", "11:00") }),
      row({ patientId: "pat3", scheduledFor: at("2026-11-10", "12:00") }),
    ];
    const { picked } = pickMonthTurnos(rows, Q, 3);
    const t = buildMonthTurnos(picked, names, Q);
    const list = buildMonthDayList(rows, names, { dayKey: "2026-11-10", locationId: null, pros: [], noShow: true });
    for (const out of [JSON.stringify(t), JSON.stringify(list)]) {
      for (const n of names.values()) {
        for (const part of n.lastName.split(/\s+/)) {
          if (part.length > 2) expect(out).not.toContain(part);
        }
      }
      expect(out).not.toContain("pat1"); // tampoco el patientId
    }
    expect(t.d[1]).toEqual([
      [630, "María G.", 0],
      [660, "Juan F.", 0],
      [720, "Martina G.", 0],
    ]);
  });
});

describe("[CF5-MES13] monthTurnoFlags: 1 ausente, 2 pendiente, 4 sobreturno; 0 se omite", () => {
  it("[CF5-MES13] bits", () => {
    const base = row({ scheduledFor: at("2026-11-10", "09:00") });
    expect(monthTurnoFlags(base)).toBe(0);
    expect(monthTurnoFlags({ ...base, status: "NO_SHOW" })).toBe(MONTH_TURNO_NO_SHOW);
    const pub = { ...base, status: "PENDING" as const, patientId: "pat1", idempotencyKey: "pub:t1:6f1c2d" };
    expect(monthTurnoFlags(pub)).toBe(MONTH_TURNO_PENDING);
    expect(monthTurnoFlags({ ...pub, paymentStatus: "FAILED" })).toBe(MONTH_TURNO_PENDING);
    expect(monthTurnoFlags({ ...pub, isOverbooked: true })).toBe(MONTH_TURNO_PENDING | MONTH_TURNO_OVERBOOKED);
    expect(monthTurnoFlags({ ...base, status: "NO_SHOW", isOverbooked: true })).toBe(
      MONTH_TURNO_NO_SHOW | MONTH_TURNO_OVERBOOKED
    );
  });

  it("[CF5-MES13] «pendiente» = reserva online impaga, no cualquier PENDING", () => {
    const base = row({ scheduledFor: at("2026-11-10", "09:00") });
    // Turno de recepción (invitado) que nace PENDING/UNPAID: no es la pasarela.
    expect(monthTurnoFlags({ ...base, status: "PENDING", guestName: "Ana" })).toBe(0);
    // Reserva online ya pagada (o autorizada): no está pendiente.
    const pub = { ...base, status: "PENDING" as const, patientId: "pat1", idempotencyKey: "pub:t1:6f1c2d" };
    expect(monthTurnoFlags({ ...pub, paymentStatus: "PAID" })).toBe(0);
    expect(monthTurnoFlags({ ...pub, paymentStatus: "AUTHORIZED" })).toBe(0);
    expect(monthTurnoFlags({ ...pub, status: "CONFIRMED" })).toBe(0);
  });

  it("[CF5-MES13] en el cable, flags 0 se omite en MonthTurno y viaja en MonthDayTurno", () => {
    const rows = [
      row({ id: "x1", scheduledFor: at("2026-11-10", "09:00") }),
      row({ id: "x2", status: "NO_SHOW", isOverbooked: true, scheduledFor: at("2026-11-10", "09:15") }),
    ];
    const t = buildMonthTurnos(pickMonthTurnos(rows, Q, 3).picked, names, Q);
    expect(t.d[1]).toEqual([
      [540, "Sin asignar", 0],
      [555, "Sin asignar", 0, 5],
    ]);
    expect((t.d[1] as ReadonlyArray<readonly unknown[]>)[0]).toHaveLength(3);
    const list = buildMonthDayList(rows, names, { dayKey: "2026-11-10", locationId: null, pros: [], noShow: true });
    expect(list.items).toEqual([
      [540, "Sin asignar", 0, 0, "x1"],
      [555, "Sin asignar", 0, 5, "x2"],
    ]);
  });

  it("[CF5-MES13] buildMonthTurnos: eco de pros ordenado, ns, `p` indexado y días vacíos en 0", () => {
    const rows = [
      row({ practitionerId: "pB", scheduledFor: at("2026-11-11", "09:00") }),
      row({ practitionerId: "pA", scheduledFor: at("2026-11-11", "10:00") }),
      row({ practitionerId: "pB", scheduledFor: at("2026-11-12", "09:00") }),
    ];
    const q = { ...Q, pros: ["pB", "pA"], noShow: false };
    const t = buildMonthTurnos(pickMonthTurnos(rows, q, 3).picked, names, q);
    expect(t.pros).toEqual(["pA", "pB"]);
    expect(t.ns).toBe(false);
    expect(t.p).toEqual(["pB", "pA"]);
    expect(t.d).toEqual([0, 0, [[540, "Sin asignar", 0], [600, "Sin asignar", 1]], [[540, "Sin asignar", 0]], 0, 0, 0]);
  });
});

describe("[CF5-MES14] buildMonthDayList: ≤ 60 por hora, `more` correcto, ids incluidos", () => {
  const day = "2026-11-10";
  const dq = { dayKey: day, locationId: "loc1", pros: [] as string[], noShow: true };

  it("[CF5-MES14] 73 turnos → 60 por (hora, id) y more = 13", () => {
    const rows: MonthTurnoRow[] = [];
    for (let i = 72; i >= 0; i--) {
      const min = 7 * 60 + i * 10;
      const hh = String(Math.floor(min / 60)).padStart(2, "0");
      const mm = String(min % 60).padStart(2, "0");
      rows.push(row({ id: `t${String(i).padStart(2, "0")}`, scheduledFor: at(day, `${hh}:${mm}`) }));
    }
    // Ruido: otro día y un cancelado no cuentan en `more`.
    rows.push(row({ scheduledFor: at("2026-11-11", "09:00") }));
    rows.push(row({ status: "CANCELLED", scheduledFor: at(day, "09:00") }));
    const list = buildMonthDayList(rows, names, dq);
    expect(list.items).toHaveLength(MONTH_DAY_LIST_MAX);
    expect(list.more).toBe(13);
    expect(list.items[0]).toEqual([420, "Sin asignar", 0, 0, "t00"]);
    expect(list.items[59][4]).toBe("t59");
    expect(list.items.map((it) => it[0])).toEqual([...list.items.map((it) => it[0])].sort((a, b) => a - b));
    expect(list.k).toBe(day);
    expect(list.locationId).toBe("loc1");
  });

  it("[CF5-MES14] respeta pros y noShow; sin sobrante more = 0; eco de la selección", () => {
    const rows = [
      row({ id: "a", practitionerId: "pA", scheduledFor: at(day, "09:00") }),
      row({ id: "b", practitionerId: "pB", status: "NO_SHOW", scheduledFor: at(day, "09:30") }),
      row({ id: "c", practitionerId: "pB", patientId: "pat1", scheduledFor: at(day, "23:30") }),
    ];
    const list = buildMonthDayList(rows, names, { ...dq, pros: ["pB"], noShow: false });
    expect(list.items).toEqual([[1410, "María G.", 0, 0, "c"]]);
    expect(list.more).toBe(0);
    expect(list.p).toEqual(["pB"]);
    expect(list.pros).toEqual(["pB"]);
    expect(list.ns).toBe(false);
  });
});

describe("[CF5-MES15] patientIds = solo los de los turnos elegidos", () => {
  it("[CF5-MES15] sin repetidos, sin invitados, sin los que no entraron en el tope ni los filtrados", () => {
    const rows = [
      row({ patientId: "p1", scheduledFor: at("2026-11-10", "08:00") }),
      row({ patientId: "p1", scheduledFor: at("2026-11-10", "09:00") }),
      row({ guestName: "Invitada Uno", scheduledFor: at("2026-11-10", "10:00") }),
      row({ patientId: "p4-fuera-del-tope", scheduledFor: at("2026-11-10", "11:00") }),
      row({ patientId: "p5", practitionerId: "pB", scheduledFor: at("2026-11-11", "08:00") }),
      row({ patientId: "p6-ausente", status: "NO_SHOW", scheduledFor: at("2026-11-11", "09:00") }),
      row({ patientId: "p7-otro-pro", practitionerId: "pZ", scheduledFor: at("2026-11-11", "09:30") }),
    ];
    const { patientIds } = pickMonthTurnos(rows, { ...Q, pros: ["pA", "pB"], noShow: false }, 3);
    expect([...patientIds].sort()).toEqual(["p1", "p5"]);
    expect(pickMonthTurnos([], Q, 3).patientIds).toEqual([]);
  });

  it("[CF5-MES15] el día de la lista usa el mismo pick con perDay = 60 (lo que necesita el server para los nombres)", () => {
    const rows = Array.from({ length: 65 }, (_, i) =>
      row({ id: `r${String(i).padStart(2, "0")}`, patientId: `pp${i}`, scheduledFor: at("2026-11-10", "09:00") })
    );
    const { patientIds } = pickMonthTurnos(
      rows,
      { from: "2026-11-10", to: "2026-11-10", pros: [], noShow: true },
      MONTH_DAY_LIST_MAX
    );
    expect(patientIds).toHaveLength(60);
    expect(patientIds).not.toContain("pp64");
  });
});
