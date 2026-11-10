/**
 * [CF5-MES4..10] CF5c (cf5-design-mes §1 D-CF5-MES3..6, §7) — «Carga» del Mes, parte pura (`lib/agenda-month-load.ts`).
 *
 * Corre en TZ=UTC (`npm test`) y en TZ=America/Argentina/Buenos_Aires (`npm run test:tz-ar`): el día y el minuto de
 * pared salen de `lib/availability/day.ts`, nunca del host. En UTC un turno de las 23:30 AR ya es las 02:30 del día
 * siguiente: [CF5-MES8] lo fija.
 *
 * Todo con los símbolos reales: `aggregateMonthLoad` llama al `workingRanges` real (plantilla, red de seguridad,
 * excepción, bloqueos y sede), así que estos casos también cuidan que la Carga no se desalinee del motor.
 */
import { describe, it, expect } from "vitest";
import type { AvailabilityInput, ScheduleTemplateRange } from "@/lib/availability/types";
import type { IntervalCap } from "@/lib/availability/interval-cap";
import {
  aggregateMonthLoad,
  practitionerDayLoad,
  type MonthLoadBooking,
  type MonthLoadInput,
} from "@/lib/agenda-month-load";
import type { AgendaMonthCarga, MonthLoadCell } from "@/lib/agenda-month-types";
import { addDays, dayKeyRange } from "@/lib/availability/day";

const MAIN = "loc-main";
const NORTH = "loc-north";
const P1 = "prac-1";
const P2 = "prac-2";
const GHOST = "prac-suspendido";
const FROM = "2027-11-01"; // lunes
const TO = "2027-12-12"; // domingo: 6 semanas = 42 días
const ar = (local: string) => new Date(`${local}:00-03:00`);
const h = (hh: number, mm = 0) => hh * 60 + mm;

function tpl(dow: ScheduleTemplateRange["dow"], start: number, end: number, loc = MAIN): ScheduleTemplateRange {
  return { dow, startMin: start, endMin: end, locationId: loc, validFrom: null, validUntil: null };
}

/** P1: lun-vie 9-13 en la principal. P2: lun-mié 14-18 en la principal. Plantillas propias (no red de seguridad). */
function input(over: Partial<AvailabilityInput> = {}): MonthLoadInput {
  return {
    primaryLocationId: MAIN,
    tenantHours: { startMin: h(8), endMin: h(19) },
    templates: [
      { practitionerId: P1, isFallback: false, ranges: [1, 2, 3, 4, 5].map((d) => tpl(d as 1, h(9), h(13))) },
      { practitionerId: P2, isFallback: false, ranges: [1, 2, 3].map((d) => tpl(d as 1, h(14), h(18))) },
    ],
    exceptions: [],
    blocks: [],
    intervalCaps: {},
    ...over,
  };
}

const bk = (
  practitionerId: string,
  local: string,
  durationMin = 60,
  status = "CONFIRMED",
  isOverbooked = false
): MonthLoadBooking => ({ practitionerId, scheduledFor: ar(local), durationMin, status, isOverbooked });

const Q = { from: FROM, to: TO, locationId: null };
const KEYS = dayKeyRange(FROM, TO);

/** Celda de un profesional en un día (0 = vacío). */
function cell(m: AgendaMonthCarga, k: string, pid: string): MonthLoadCell | 0 {
  const i = KEYS.indexOf(k);
  const day = m.d[i];
  const pi = m.p.indexOf(pid);
  if (pi < 0) throw new Error(`${pid} no está en p`);
  return day === 0 ? 0 : day[pi];
}
const avail = (c: MonthLoadCell | 0) => (c === 0 ? 0 : c[0]);
const busy = (c: MonthLoadCell | 0) => (c === 0 ? 0 : c[1]);
const over = (c: MonthLoadCell | 0) => (c === 0 ? 0 : (c[2] ?? 0));

const CAP_2_30: IntervalCap = { count: 2, intervalMin: 30 };

describe("[CF5-MES] Carga del Mes (puro)", () => {
  it("[CF5-MES4] disponible: plantilla, bloqueo, CUSTOM_HOURS, CLOSED, red de seguridad y sede", () => {
    const m = aggregateMonthLoad(
      input({
        blocks: [
          // Martes 2: P1 bloqueado 10-11.
          { id: "b1", practitionerId: P1, locationId: null, startsAt: ar("2027-11-02T10:00"), endsAt: ar("2027-11-02T11:00"), allDay: false, reason: "Trámite", groupId: null },
        ],
        exceptions: [
          // Miércoles 3: P1 atiende 14-16 (reemplaza la plantilla 9-13).
          { id: "e1", practitionerId: P1, date: "2027-11-03", kind: "CUSTOM_HOURS", ranges: [{ startMin: h(14), endMin: h(16), locationId: MAIN }], reason: null },
          // Jueves 4: P1 cerrado.
          { id: "e2", practitionerId: P1, date: "2027-11-04", kind: "CLOSED", ranges: null, reason: "Congreso" },
        ],
      }),
      [],
      Q,
      []
    );
    expect(m.p).toEqual([P1, P2]);
    expect(m.d).toHaveLength(42);
    expect(cell(m, "2027-11-01", P1)).toEqual([240, 0]); // plantilla 9-13
    expect(avail(cell(m, "2027-11-02", P1))).toBe(180); // − bloqueo 10-11
    expect(avail(cell(m, "2027-11-03", P1))).toBe(120); // CUSTOM_HOURS 14-16 reemplaza
    expect(cell(m, "2027-11-04", P1)).toBe(0); // CLOSED → 0 (sin turnos: vacío)
    expect(avail(cell(m, "2027-11-01", P2))).toBe(240); // P2 14-18

    // Red de seguridad: lun a sáb con el horario del consultorio (8-19 = 660), domingo cerrado.
    const fb = aggregateMonthLoad(
      input({ templates: [{ practitionerId: P1, isFallback: true, ranges: [] }] }),
      [],
      Q,
      []
    );
    expect(avail(cell(fb, "2027-11-01", P1))).toBe(660); // lunes
    expect(avail(cell(fb, "2027-11-06", P1))).toBe(660); // sábado
    expect(cell(fb, "2027-11-07", P1)).toBe(0); // domingo

    // Sede Norte: quien atiende en la principal no tiene nada disponible; quien atiende en Norte, sí.
    const north = aggregateMonthLoad(
      input({
        templates: [
          { practitionerId: P1, isFallback: false, ranges: [tpl(1, h(9), h(13), MAIN)] },
          { practitionerId: P2, isFallback: false, ranges: [tpl(1, h(9), h(12), NORTH)] },
        ],
      }),
      [],
      { ...Q, locationId: NORTH },
      []
    );
    expect(cell(north, "2027-11-01", P1)).toBe(0);
    expect(avail(cell(north, "2027-11-01", P2))).toBe(180);
  });

  it("[CF5-MES5] sin tope: tiempo cubierto por al menos un turno, dentro de las franjas; fuera de franja → over", () => {
    const m = aggregateMonthLoad(
      input(),
      [
        // Lunes 1: dos turnos de 60 que se pisan a las 9 → 60.
        bk(P1, "2027-11-01T09:00"),
        bk(P1, "2027-11-01T09:00"),
        // Martes 2: 12:30-13:30 con la franja hasta las 13 → 30.
        bk(P1, "2027-11-02T12:30"),
        // Miércoles 3: uno fuera de franja (14:00, P1 atiende 9-13) → 0 ocupado y 1 sobreturno.
        bk(P1, "2027-11-03T14:00"),
        // Jueves 4: 9:00 y 9:30 de 60 → unión 9:00-10:30 = 90.
        bk(P1, "2027-11-04T09:00"),
        bk(P1, "2027-11-04T09:30"),
        // Viernes 5: un sobreturno marcado (`isOverbooked`) va al contador y no ocupa.
        bk(P1, "2027-11-05T09:00"),
        bk(P1, "2027-11-05T11:00", 60, "CONFIRMED", true),
      ],
      Q,
      []
    );
    expect(cell(m, "2027-11-01", P1)).toEqual([240, 60]);
    expect(cell(m, "2027-11-02", P1)).toEqual([240, 30]);
    expect(cell(m, "2027-11-03", P1)).toEqual([240, 0, 1]);
    expect(cell(m, "2027-11-04", P1)).toEqual([240, 90]);
    expect(cell(m, "2027-11-05", P1)).toEqual([240, 60, 1]);
  });

  it("[CF5-MES6] tope 2/30: cada intervalo aporta min(1, empiezan / N) × su parte dentro de las franjas", () => {
    const caps = { [P1]: CAP_2_30 };
    const m = aggregateMonthLoad(
      input({
        intervalCaps: caps,
        exceptions: [
          // Martes 9: P1 atiende 9:15-12:45 → los intervalos 9:00-9:30 y 12:30-13:00 quedan cortados a 15 min.
          { id: "e1", practitionerId: P1, date: "2027-11-09", kind: "CUSTOM_HOURS", ranges: [{ startMin: h(9, 15), endMin: h(12, 45), locationId: MAIN }], reason: null },
        ],
      }),
      [
        // Lunes 1: 3 turnos que empiezan entre 9:00 y 9:29 → el intervalo lleno (30) y 1 sobreturno.
        bk(P1, "2027-11-01T09:00", 45),
        bk(P1, "2027-11-01T09:10", 45),
        bk(P1, "2027-11-01T09:29", 45),
        // Martes 2: 1 turno → medio intervalo = 15 (la duración del turno no importa con tope).
        bk(P1, "2027-11-02T10:00", 120),
        // Martes 9: 2 turnos a las 12:30 → solo la parte de adentro (15); 2 a las 9:20 → 15.
        bk(P1, "2027-11-09T12:30"),
        bk(P1, "2027-11-09T12:40"),
        bk(P1, "2027-11-09T09:20"),
        bk(P1, "2027-11-09T09:25"),
      ],
      Q,
      []
    );
    expect(cell(m, "2027-11-01", P1)).toEqual([240, 30, 1]);
    expect(cell(m, "2027-11-02", P1)).toEqual([240, 15]);
    expect(cell(m, "2027-11-09", P1)).toEqual([210, 30]);

    // La pieza por profesional, directa: 1 de 2 en un intervalo de 60 → 30.
    expect(practitionerDayLoad([{ startMin: h(9), endMin: h(13) }], [[h(10), h(10, 30)]], { count: 2, intervalMin: 60 })).toEqual([240, 30]);
  });

  it("[CF5-MES7] universo: cancelados fuera; ausentes y atendidos cuentan; busy ≤ avail siempre", () => {
    const m = aggregateMonthLoad(
      input(),
      [
        bk(P1, "2027-11-01T09:00", 60, "CANCELLED"),
        bk(P1, "2027-11-01T10:00", 60, "NO_SHOW"),
        bk(P1, "2027-11-01T11:00", 60, "COMPLETED"),
        bk(P1, "2027-11-01T12:00", 60, "PENDING"),
        // Solo cancelados → como si no hubiera nada.
        bk(P2, "2027-11-02T14:00", 60, "CANCELLED"),
      ],
      Q,
      []
    );
    expect(cell(m, "2027-11-01", P1)).toEqual([240, 180]);
    expect(cell(m, "2027-11-02", P2)).toEqual([240, 0]);

    // Propiedad: con turnos al azar (largos, pisados, fuera de franja, sobreturnos), con y sin tope, nunca
    // busy > avail ni minutos fraccionarios. PRNG fijo para que la corrida sea reproducible.
    let seed = 42;
    const rnd = () => ((seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31);
    const rows: MonthLoadBooking[] = [];
    for (let i = 0; i < 600; i++) {
      const day = addDays(FROM, Math.floor(rnd() * 42));
      const min = Math.floor(rnd() * 1440);
      const hh = String(Math.floor(min / 60)).padStart(2, "0");
      const mm = String(min % 60).padStart(2, "0");
      rows.push(bk(rnd() < 0.5 ? P1 : P2, `${day}T${hh}:${mm}`, 15 + Math.floor(rnd() * 240), "CONFIRMED", rnd() < 0.1));
    }
    const capSets: Array<Record<string, IntervalCap | null>> = [{}, { [P1]: CAP_2_30, [P2]: { count: 1, intervalMin: 15 } }];
    for (const caps of capSets) {
      const r = aggregateMonthLoad(input({ intervalCaps: caps }), rows, Q, []);
      for (const day of r.d) {
        if (day === 0) continue;
        for (const c of day) {
          if (c === 0) continue;
          expect(c[1]).toBeLessThanOrEqual(c[0]);
          expect(Number.isInteger(c[0]) && Number.isInteger(c[1])).toBe(true);
          expect(c[1]).toBeGreaterThanOrEqual(0);
        }
      }
    }
  });

  it("[CF5-MES8] día AR: 23:30 AR cae en su día; un turno que cruza la medianoche se recorta a 1440", () => {
    const m = aggregateMonthLoad(
      input({
        exceptions: [
          // Martes 2 y miércoles 3: P1 atiende 20:00-24:00.
          { id: "e1", practitionerId: P1, date: "2027-11-02", kind: "CUSTOM_HOURS", ranges: [{ startMin: h(20), endMin: 1440, locationId: MAIN }], reason: null },
          { id: "e2", practitionerId: P1, date: "2027-11-03", kind: "CUSTOM_HOURS", ranges: [{ startMin: h(20), endMin: 1440, locationId: MAIN }], reason: null },
        ],
      }),
      // 23:30 AR de 90 min: en UTC ya es el miércoles 02:30. Ocupa 23:30-24:00 del martes y nada del miércoles.
      [bk(P1, "2027-11-02T23:30", 90)],
      Q,
      []
    );
    expect(cell(m, "2027-11-02", P1)).toEqual([240, 30]);
    expect(cell(m, "2027-11-03", P1)).toEqual([240, 0]);

    // La pieza directa: un tramo que pasa de 1440 se recorta.
    expect(practitionerDayLoad([{ startMin: h(23), endMin: 1440 }], [[h(23, 30), h(25)]], null)).toEqual([60, 30]);
  });

  it("[CF5-MES9] cable: p = templates y después extras; día vacío = 0; con turnos y sin franjas = [0,0,n]", () => {
    const m = aggregateMonthLoad(
      input(),
      [
        // Domingo 7: nadie atiende y no hay turnos → el día entero es 0.
        // Sábado 6: P1 no atiende y tiene 3 turnos → [0, 0, 3] («▲ 3 fuera de horario»).
        bk(P1, "2027-11-06T09:00"),
        bk(P1, "2027-11-06T10:00"),
        bk(P1, "2027-11-06T11:00"),
        // Profesionales fuera de `templates` (suspendidos): van después, en el orden de `order` y si no por id.
        bk("prac-z", "2027-11-01T09:00"),
        bk(GHOST, "2027-11-01T09:00"),
        bk("prac-a", "2027-11-01T10:00"),
        // Fuera del rango pedido: no cuenta ni suma profesionales.
        bk("prac-fuera", "2027-12-13T10:00"),
      ],
      Q,
      [GHOST]
    );
    expect(m.p).toEqual([P1, P2, GHOST, "prac-a", "prac-z"]);
    expect(m.d[KEYS.indexOf("2027-11-07")]).toBe(0);
    expect(cell(m, "2027-11-06", P1)).toEqual([0, 0, 3]);
    expect(cell(m, "2027-11-06", P2)).toBe(0);
    // Un profesional fuera de `templates` no tiene franjas (no se le aplica la red de seguridad): todo a over.
    expect(cell(m, "2027-11-01", GHOST)).toEqual([0, 0, 1]);
    expect(cell(m, "2027-11-02", GHOST)).toBe(0);
    // Cada día alineado con `p`.
    for (const day of m.d) if (day !== 0) expect(day).toHaveLength(m.p.length);
    // Un día con datos es un arreglo; la red mínima del cable: sin `over` cuando es 0.
    expect(JSON.stringify(cell(m, "2027-11-01", P1))).toBe("[240,0]");
  });

  it("[CF5-MES10] CPU: 8 profesionales × 42 días × 10 turnos ≤ 16 ms (mediana)", () => {
    const pros = Array.from({ length: 8 }, (_, i) => `prac-${i}`);
    const inp = input({
      templates: pros.map((pid, i) => ({
        practitionerId: pid,
        isFallback: i === 7,
        ranges: [1, 2, 3, 4, 5, 6].flatMap((d) => [tpl(d as 1, h(8), h(13)), tpl(d as 1, h(14), h(20))]),
      })),
      intervalCaps: Object.fromEntries(pros.map((pid, i) => [pid, i % 2 === 0 ? CAP_2_30 : null])),
      exceptions: [
        { id: "e1", practitionerId: null, date: "2027-11-15", kind: "CLOSED", ranges: null, reason: "Feriado" },
        { id: "e2", practitionerId: pros[1], date: "2027-11-10", kind: "CUSTOM_HOURS", ranges: [{ startMin: h(10), endMin: h(14), locationId: MAIN }], reason: null },
      ],
      blocks: pros.slice(0, 4).map((pid, i) => ({
        id: `b${i}`,
        practitionerId: pid,
        locationId: null,
        startsAt: ar(`2027-11-1${i}T10:00`),
        endsAt: ar(`2027-11-1${i}T12:00`),
        allDay: false,
        reason: null,
        groupId: null,
      })),
    });
    const rows: MonthLoadBooking[] = [];
    for (const k of KEYS) {
      for (const pid of pros) {
        for (let j = 0; j < 10; j++) {
          const min = h(8) + j * 45;
          rows.push(bk(pid, `${k}T${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`, 45, j === 3 ? "NO_SHOW" : "CONFIRMED"));
        }
      }
    }
    expect(rows).toHaveLength(8 * 42 * 10);
    for (let i = 0; i < 3; i++) aggregateMonthLoad(inp, rows, Q, []); // calentar el JIT
    const times: number[] = [];
    for (let i = 0; i < 15; i++) {
      const t0 = performance.now();
      aggregateMonthLoad(inp, rows, Q, []);
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)];
    expect(median).toBeLessThanOrEqual(16);
  });
});
