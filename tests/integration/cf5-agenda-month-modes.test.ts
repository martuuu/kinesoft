/**
 * [CF5-MES28..35] CF5-MES · MES-S (cf5-design-mes §2, §7) — los dos modos del Mes («Turnos» y «Carga») y la lista del
 * día, contra Postgres real en los tres roles: `npm run test:integration` (kinesoft_app, RLS),
 * `npm run test:integration:owner` (BYPASSRLS, como prod: la única barrera es el `where: { tenantId }` a mano) y
 * `npm run test:integration:service`.
 *
 * Qué se fija (el «por qué» de cada uno en su `it`):
 *   - Carga = `aggregateMonthLoad` sobre los mismos inputs, lo disponible = las franjas de `getAgendaAvailability`
 *     (la Semana) por día y profesional, y +0 sentencias sobre la base ([CF5-MES28]).
 *   - Turnos = los 3 primeros de `listAgendaBookings` del día con la misma selección, en nombre corto, y ≤ base + 1
 *     sentencias ([CF5-MES29]).
 *   - PHI: ni apellidos completos, ni `patientId`, notas, título o servicio; la base sigue sin nombres ([CF5-MES30]).
 *   - Reservas online vencidas fuera en `t`, `m` y la lista; una de menos de 25 min se ve ([CF5-MES31]).
 *   - Sede: la principal incluye `locationId` null, Norte no, una ajena nada; en los tres modos y la lista ([CF5-MES32]).
 *   - Otro consultorio nunca aparece, ni con sus `pros` ni con su sede ([CF5-MES33]).
 *   - Puerta: Facturación pasa en las dos acciones ([CF5-MES34]; el rechazo sin `agenda.viewAll` lo fija la unit
 *     cf2-agenda-month.test.ts con la matriz real, porque acá `.env.local` puede habilitar el actor demo).
 *   - Lista del día: 1 tx, ≤ 3 sentencias, ≤ 60 + `more`, ≤ 8 kB, y los ids son turnos de la Semana que abren con
 *     `?open=` ([CF5-MES35]).
 * El volumen ([CF5-MES36], fixture MS18) vive en tests/integration/cf2-agenda-month.test.ts.
 */
import { vi, describe, it, expect, beforeAll, afterAll } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

import { randomUUID } from "node:crypto";
import type { BookingStatus, PaymentStatus, PrismaClient } from "@prisma/client";
import { getAgendaMonthDayList, getAgendaMonthSummary } from "@/lib/agenda-month";
import { listAgendaBookings } from "@/lib/bookings";
import type { AgendaBookingRow } from "@/lib/bookings-types";
import { getAgendaAvailability } from "@/lib/availability-actions";
import { loadAvailabilityInputs } from "@/lib/availability-loader";
import { aggregateMonthLoad } from "@/lib/agenda-month-load";
import { notLapsedPublicHoldWhere } from "@/lib/booking-visibility";
import { isUnpaidPublicPending, PUBLIC_HOLD_CAPACITY_MS } from "@/lib/booking-capacity";
import { shortPatientName } from "@/lib/patient-short-name";
import { toARMinutes } from "@/lib/datetime-ar";
import { agendaHref } from "@/lib/agenda-client-state";
import type {
  AgendaMonthDayList,
  AgendaMonthDayQueryInput,
  AgendaMonthQueryInput,
  AgendaMonthSummary,
  MonthLoadCell,
} from "@/lib/agenda-month-types";
import { addDays, dayKeyOf, dayKeyRange, dayWindow } from "@/lib/availability/day";
import {
  ownerClient,
  createEphemeralTenant,
  addPractitioner,
  addPatient,
  addStaff,
  sweepOrphanTestTenants,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";
import { measure } from "@/tests/helpers/query-counter";

const RUN = process.env.INTEGRATION === "1";
const FROM = "2027-11-01"; // lunes
const TO = "2027-12-05"; // domingo: 5 semanas
const D = "2027-11-02"; // martes: el día «mezclado»
const BUSY = "2027-11-04"; // jueves: 65 turnos de P1 (lista del día con `more`)
const ar = (local: string) => new Date(`${local}:00-03:00`);

async function summary(raw: AgendaMonthQueryInput): Promise<AgendaMonthSummary> {
  const r = await getAgendaMonthSummary(raw);
  if (!r.ok) throw new Error(`getAgendaMonthSummary: ${r.error}`);
  return r.data;
}
async function dayList(raw: AgendaMonthDayQueryInput): Promise<AgendaMonthDayList> {
  const r = await getAgendaMonthDayList(raw);
  if (!r.ok) throw new Error(`getAgendaMonthDayList: ${r.error}`);
  return r.data;
}

/** Celda de Carga de `pid` el día `k` (0 = vacío). */
function loadCell(s: AgendaMonthSummary, k: string, pid: string): MonthLoadCell | 0 {
  const di = s.days.findIndex((d) => d.k === k);
  const pi = s.m!.p.indexOf(pid);
  const row = s.m!.d[di];
  if (pi < 0 || row === 0) return 0;
  return row[pi] ?? 0;
}

/** Minutos de la unión de franjas (lo que la Carga llama «disponible»). */
function unionMinutes(ranges: ReadonlyArray<{ startMin: number; endMin: number }>): number {
  const r = [...ranges].map((x) => [Math.max(0, x.startMin), Math.min(1440, x.endMin)] as const).filter(([a, b]) => a < b);
  r.sort((a, b) => a[0] - b[0]);
  let total = 0;
  let cur: [number, number] | null = null;
  for (const [a, b] of r) {
    if (cur && a <= cur[1]) cur[1] = Math.max(cur[1], b);
    else {
      if (cur) total += cur[1] - cur[0];
      cur = [a, b];
    }
  }
  if (cur) total += cur[1] - cur[0];
  return total;
}

/** Sentencias entre BEGIN y COMMIT de la última medición (sin `set_config`): lo que pesa la tx de la acción. */
function inTxStatements(): number {
  const rec = (globalThis as unknown as { __kineQueryRecorder?: { events: { query: string }[] } }).__kineQueryRecorder;
  let inTx = false;
  let n = 0;
  for (const { query } of rec?.events ?? []) {
    const q = query.trim();
    if (/^BEGIN\b/i.test(q)) inTx = true;
    else if (/^(COMMIT|ROLLBACK)\b/i.test(q)) inTx = false;
    else if (inTx && !/set_config\('app\.current_tenant_id'/.test(q)) n++;
  }
  return n;
}

/** Lo que «Turnos» tiene que mostrar, derivado de la Semana (`listAgendaBookings`), con la misma selección. */
function expectedFromWeek(rows: AgendaBookingRow[], pros: string[], noShow: boolean, n: number) {
  return rows
    .filter((r) => r.status !== "CANCELLED" && (pros.length === 0 || pros.includes(r.practitionerId)))
    .filter((r) => noShow || r.status !== "NO_SHOW")
    .map((r) => ({ r, min: toARMinutes(new Date(r.scheduledFor)) }))
    .sort((a, b) => a.min - b.min || (a.r.id < b.r.id ? -1 : a.r.id > b.r.id ? 1 : 0))
    .slice(0, n)
    .map(({ r, min }) => {
      let f = 0;
      if (r.status === "NO_SHOW") f |= 1;
      if (isUnpaidPublicPending({ status: r.status, paymentStatus: r.paymentStatus, publicReservation: r.publicReservation })) f |= 2;
      if (r.isOverbooked) f |= 4;
      return { id: r.id, row: [min, shortPatientName(r.patientName), r.practitionerId, f] as const };
    });
}

describe.skipIf(!RUN)("[CF5-MES] Mes: Turnos, Carga y lista del día (server)", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let U: EphemeralTenant;
  let L1: string; // principal
  let L2: string; // Norte
  let LU: string; // sede del otro consultorio
  let P1: string; // lun-vie 9-13 en la principal
  let P2: string; // lun-mié 14-18 en Norte
  let MARIA: string;
  let JUAN: string;
  let LUCIA: string;
  let AJENO: string;
  let billingUser: string;
  const ids: Record<string, string> = {};

  async function book(
    t: EphemeralTenant,
    practitionerId: string,
    local: string,
    o: {
      key?: string;
      status?: BookingStatus;
      locationId?: string | null;
      patientId?: string | null;
      guestName?: string | null;
      isOverbooked?: boolean;
      paymentStatus?: PaymentStatus;
      idempotencyKey?: string;
      createdAt?: Date;
    } = {}
  ) {
    const b = await db.booking.create({
      data: {
        tenantId: t.tenantId,
        practitionerId,
        serviceId: t.serviceId,
        scheduledFor: ar(local),
        durationMin: 45,
        patientId: o.patientId ?? null,
        guestName: o.patientId ? null : (o.guestName ?? "Invitado"),
        status: o.status ?? "CONFIRMED",
        locationId: o.locationId ?? null,
        isOverbooked: o.isOverbooked ?? false,
        paymentStatus: o.paymentStatus ?? "UNPAID",
        idempotencyKey: o.idempotencyKey ?? randomUUID(),
        // Lo que NUNCA puede viajar en el Mes ([CF5-MES30]).
        notes: "NOTA-DEL-TURNO",
        title: "TITULO-DEL-TURNO",
        ...(o.createdAt ? { createdAt: o.createdAt } : {}),
      },
    });
    if (o.key) ids[o.key] = b.id;
    return b.id;
  }

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    T = await createEphemeralTenant(db);
    U = await createEphemeralTenant(db);
    L1 = (await db.location.create({ data: { tenantId: T.tenantId, name: "Centro", isPrimary: true } })).id;
    L2 = (await db.location.create({ data: { tenantId: T.tenantId, name: "Norte" } })).id;
    LU = (await db.location.create({ data: { tenantId: U.tenantId, name: "Ajena", isPrimary: true } })).id;
    P1 = (await addPractitioner(db, T)).practitionerId;
    P2 = (await addPractitioner(db, T)).practitionerId;
    billingUser = (await addStaff(db, T, "BILLING")).userId;
    MARIA = await addPatient(db, T, { firstName: "María", lastName: "Gonzálezlarga Fernándezlarga", notes: "NOTA-DEL-PACIENTE" });
    JUAN = await addPatient(db, T, { firstName: "Juan", lastName: "de la Torrelarga" });
    LUCIA = await addPatient(db, T, { firstName: "Lucía", lastName: "Pereyralarga" });
    AJENO = await addPatient(db, U, { firstName: "Ajenonombre", lastName: "Ajenoapellido" });

    await db.practitionerSchedule.createMany({
      data: [
        ...[1, 2, 3, 4, 5].map((dow) => ({ tenantId: T.tenantId, practitionerId: P1, locationId: L1, dow, startMin: 540, endMin: 780 })),
        ...[1, 2, 3].map((dow) => ({ tenantId: T.tenantId, practitionerId: P2, locationId: L2, dow, startMin: 840, endMin: 1080 })),
      ],
    });
    const now = Date.now();

    // Martes D, P1 (franja 9-13 en la principal):
    await book(T, P1, `${D}T09:00`, { key: "maria9", patientId: MARIA, locationId: L1 });
    await book(T, P1, `${D}T09:30`, { key: "juan930", patientId: JUAN, isOverbooked: true }); // sin sede = principal
    await book(T, P1, `${D}T10:00`, { key: "lucia10", patientId: LUCIA, status: "NO_SHOW", locationId: L1 });
    await book(T, P1, `${D}T11:00`, { key: "guest11", guestName: "Pedro Invitadolargo", locationId: L1 });
    await book(T, P1, `${D}T12:00`, { key: "cancel12", patientId: MARIA, status: "CANCELLED", locationId: L1 });
    // Reserva online VENCIDA (60 min sin pagar): fuera de todo, aunque es la más temprana del día.
    await book(T, P1, `${D}T08:00`, {
      key: "lapsed",
      patientId: LUCIA,
      status: "PENDING",
      paymentStatus: "UNPAID",
      idempotencyKey: `pub:${T.tenantId}:${randomUUID()}`,
      createdAt: new Date(now - PUBLIC_HOLD_CAPACITY_MS - 35 * 60_000),
      locationId: L1,
    });
    // Martes D, P2 (franja 14-18 en Norte): una reserva online FRESCA (5 min, retiene el cupo y se ve, «Pendiente»).
    await book(T, P2, `${D}T14:00`, {
      key: "fresh",
      patientId: MARIA,
      status: "PENDING",
      paymentStatus: "UNPAID",
      idempotencyKey: `pub:${T.tenantId}:${randomUUID()}`,
      createdAt: new Date(now - 5 * 60_000),
      locationId: L2,
    });
    await book(T, P2, `${D}T15:00`, { key: "juan15", patientId: JUAN, locationId: L2 });

    // Jueves BUSY: 65 turnos de P1 cada 3 min desde las 9 (gimnasio); los dos primeros con paciente.
    for (let i = 0; i < 65; i++) {
      const m = 9 * 60 + i * 3;
      const hh = String(Math.floor(m / 60)).padStart(2, "0");
      const mm = String(m % 60).padStart(2, "0");
      await book(T, P1, `${BUSY}T${hh}:${mm}`, {
        key: `busy${i}`,
        locationId: L1,
        ...(i === 0 ? { patientId: MARIA } : i === 1 ? { patientId: LUCIA } : { guestName: `Invitado ${i}` }),
        isOverbooked: i > 0,
      });
    }

    // Otro consultorio, mismo día.
    await book(U, U.practitionerId, `${D}T09:00`, { patientId: AJENO, locationId: LU });
    await book(U, U.practitionerId, `${D}T10:00`, { guestName: "Ajenoinvitado Zeta" });
  }, 180_000);

  afterAll(async () => {
    await T?.cleanup();
    await U?.cleanup();
    await db?.$disconnect();
  });

  it("[CF5-MES28] Carga = aggregateMonthLoad con los mismos inputs; disponible = franjas de la Semana; +0 sentencias", async () => {
    asUser(T.userId);
    for (const locationId of [null, L1, L2]) {
      const s = await summary({ from: FROM, to: TO, locationId, include: "carga" });
      const base = await summary({ from: FROM, to: TO, locationId });
      // La base de la respuesta con extra es la misma foto que sin extra.
      expect(s.days, `sede ${locationId ?? "todas"}`).toEqual(base.days);
      expect(s.t).toBeUndefined();
      // Mismos inputs, misma función pura (la Carga no se reimplementa en el server).
      const input = await loadAvailabilityInputs(db, {
        tenantId: T.tenantId,
        from: FROM,
        to: TO,
        ...(locationId ? { locationId } : {}),
        rangesOnly: true,
      });
      const locWhere =
        locationId == null ? {} : locationId === L1 ? { OR: [{ locationId }, { locationId: null }] } : { locationId };
      const rows = await db.booking.findMany({
        where: {
          tenantId: T.tenantId,
          scheduledFor: { gte: dayWindow(FROM).start, lt: dayWindow(TO).end },
          status: { not: "CANCELLED" },
          ...locWhere,
          AND: [notLapsedPublicHoldWhere(new Date())],
        },
        select: { practitionerId: true, scheduledFor: true, status: true, durationMin: true, isOverbooked: true },
      });
      expect(s.m).toEqual(aggregateMonthLoad(input, rows, { from: FROM, to: TO, locationId }, []));

      // Disponible = la unión de `workingRanges` que la Semana pinta (getAgendaAvailability), por día y profesional.
      let compared = 0;
      for (let w = 0; w < 5; w++) {
        const from = addDays(FROM, w * 7);
        const av = await getAgendaAvailability({ from, to: addDays(from, 6), locationId });
        if (!av.ok) throw new Error(av.error);
        for (const day of av.data.days) {
          for (const [pid, pd] of Object.entries(day.byPractitioner)) {
            const cell = loadCell(s, day.dayKey, pid);
            const avail = cell === 0 ? 0 : cell[0];
            expect(avail, `${day.dayKey} ${pid} sede ${locationId ?? "todas"}`).toBe(unionMinutes(pd.workingRanges));
            compared++;
          }
        }
      }
      expect(compared).toBeGreaterThan(0);
    }

    // Números a mano, martes D sin sede:
    //   P1 9-13 = 240 disponibles. Ocupan 9:00-9:45 (María), 10:00-10:45 (ausente: ocupó el horario) y 11:00-11:45
    //   (invitado) = 135. El 9:30 marcado sobreturno va al ▲ y no ocupa; la vencida de las 8 (fuera de franja) NO
    //   suma al ▲ porque no está; el cancelado tampoco.
    //   P2 14-18 = 240; la reserva fresca de las 14 y el 15:00 = 90.
    const all = await summary({ from: FROM, to: TO, include: "carga" });
    expect(loadCell(all, D, P1)).toEqual([240, 135, 1]);
    expect(loadCell(all, D, P2)).toEqual([240, 90]);

    // Sentencias: Carga = base (+0), un solo SELECT de Booking (que ahora sí trae `durationMin`).
    for (const locationId of [null, L2]) {
      await getAgendaMonthSummary({ from: FROM, to: TO, locationId });
      const b = await measure(() => getAgendaMonthSummary({ from: FROM, to: TO, locationId }));
      const c = await measure(() => getAgendaMonthSummary({ from: FROM, to: TO, locationId, include: "carga" }));
      expect(c.result.ok).toBe(true);
      expect(c.m.transactions).toBe(1);
      expect(c.m.statements, `sede ${locationId ?? "todas"}`).toBe(b.m.statements);
      const rec = (globalThis as unknown as { __kineQueryRecorder?: { events: { query: string }[] } }).__kineQueryRecorder;
      const bookingSelects = (rec?.events ?? []).map((e) => e.query).filter((q) => /FROM "public"\."Booking"/.test(q));
      expect(bookingSelects).toHaveLength(1);
      expect(bookingSelects[0]).toMatch(/"durationMin"/);
    }
  });

  it("[CF5-MES29] Turnos = los 3 primeros de listAgendaBookings del día con la misma selección, en nombre corto", async () => {
    asUser(T.userId);
    const week = await listAgendaBookings({ from: dayWindow(FROM).start, to: dayWindow(TO).end });
    const byDay = new Map<string, AgendaBookingRow[]>();
    for (const r of week) {
      const k = dayKeyOf(new Date(r.scheduledFor));
      byDay.set(k, [...(byDay.get(k) ?? []), r]);
    }
    let nonEmpty = 0;
    for (const pros of [[], [P1], [P2], [P1, P2]]) {
      for (const noShow of [true, false]) {
        const s = await summary({ from: FROM, to: TO, include: "turnos", pros, noShow });
        expect(s.m).toBeUndefined();
        expect(s.t!.pros).toEqual([...pros].sort());
        expect(s.t!.ns).toBe(noShow);
        expect(s.t!.d).toHaveLength(s.days.length);
        dayKeyRange(FROM, TO).forEach((k, di) => {
          const want = expectedFromWeek(byDay.get(k) ?? [], pros, noShow, 3).map((x) => x.row);
          const cell = s.t!.d[di];
          const got = cell === 0 ? [] : cell.map(([min, name, pi, f]) => [min, name, s.t!.p[pi], f ?? 0] as const);
          expect(got, `${k} pros=${pros.join(",") || "todos"} ns=${noShow}`).toEqual(want);
          // Largo = min(3, cuenta de la celda de la base para esa selección).
          const day = s.days[di];
          let count = 0;
          for (const [pid, c] of Object.entries(day.c ?? {})) {
            if (pros.length > 0 && !(pros as string[]).includes(pid)) continue;
            count += noShow ? c[0] : c[0] - c[1];
          }
          expect(got.length).toBe(Math.min(3, count));
          if (got.length > 0) nonEmpty++;
        });
      }
    }
    expect(nonEmpty).toBeGreaterThan(0);

    // A mano, martes D, todos y con ausentes: la vencida de las 8 no está; 9:00 María G., 9:30 Juan T. (sobreturno),
    // 10:00 Lucía P. (ausente). Sin ausentes, entra el invitado de las 11.
    const di = s0Index(D);
    const all = await summary({ from: FROM, to: TO, include: "turnos" });
    expect(all.t!.d[di]).toEqual([
      [540, "María G.", all.t!.p.indexOf(P1)],
      [570, "Juan T.", all.t!.p.indexOf(P1), 4],
      [600, "Lucía P.", all.t!.p.indexOf(P1), 1],
    ]);
    const noAbs = await summary({ from: FROM, to: TO, include: "turnos", noShow: false });
    expect(noAbs.t!.d[di]).toEqual([
      [540, "María G.", noAbs.t!.p.indexOf(P1)],
      [570, "Juan T.", noAbs.t!.p.indexOf(P1), 4],
      [660, "Pedro I.", noAbs.t!.p.indexOf(P1)],
    ]);
    // Solo P2: la reserva fresca se ve, marcada «Pendiente».
    const p2 = await summary({ from: FROM, to: TO, include: "turnos", pros: [P2] });
    expect(p2.t!.p).toEqual([P2]);
    expect(p2.t!.d[di]).toEqual([
      [840, "María G.", 0, 2],
      [900, "Juan T.", 0],
    ]);

    // Sentencias: ≤ base + 1 (los nombres de los elegidos), en 1 tx.
    for (const locationId of [null, L2]) {
      await getAgendaMonthSummary({ from: FROM, to: TO, locationId });
      const b = await measure(() => getAgendaMonthSummary({ from: FROM, to: TO, locationId }));
      const t = await measure(() => getAgendaMonthSummary({ from: FROM, to: TO, locationId, include: "turnos" }));
      expect(t.result.ok).toBe(true);
      expect(t.m.transactions).toBe(1);
      expect(t.m.statements, `sede ${locationId ?? "todas"}`).toBeLessThanOrEqual(b.m.statements + 1);
      expect(t.m.statements).toBeLessThanOrEqual(12);
    }
  });

  function s0Index(k: string): number {
    return dayKeyRange(FROM, TO).indexOf(k);
  }

  it("[CF5-MES30] PHI: sin apellidos completos, patientId, notas, título ni servicio; la base sigue sin nombres", async () => {
    asUser(T.userId);
    const service = await db.service.findUniqueOrThrow({ where: { id: T.serviceId }, select: { name: true } });
    const payloads = [
      JSON.stringify(await summary({ from: FROM, to: TO, include: "turnos" })),
      JSON.stringify(await summary({ from: FROM, to: TO, include: "turnos", noShow: false })),
      JSON.stringify(await summary({ from: FROM, to: TO, include: "carga" })),
      JSON.stringify(await dayList({ dayKey: D })),
      JSON.stringify(await dayList({ dayKey: BUSY })),
    ];
    const forbidden = [
      "Gonzálezlarga",
      "Fernándezlarga",
      "Torrelarga",
      "Pereyralarga",
      "Invitadolargo",
      MARIA,
      JUAN,
      LUCIA,
      "NOTA-DEL-TURNO",
      "NOTA-DEL-PACIENTE",
      "TITULO-DEL-TURNO",
      service.name,
      T.serviceId,
    ];
    for (const json of payloads) for (const w of forbidden) expect(json, w).not.toContain(w);
    // Los nombres cortos sí viajan en Turnos y en la lista.
    expect(payloads[0]).toContain("María G.");
    expect(payloads[3]).toContain("Pedro I.");
    // La base (sin `include`) y Carga: ningún nombre.
    const base = JSON.stringify(await summary({ from: FROM, to: TO }));
    for (const json of [base, payloads[2]]) {
      for (const w of ["María", "Juan", "Lucía", "Pedro", "Invitado"]) expect(json, w).not.toContain(w);
    }
  });

  it("[CF5-MES31] la reserva online vencida queda fuera de t, m y la lista; una de menos de 25 min se ve", async () => {
    asUser(T.userId);
    const di = s0Index(D);
    const t = await summary({ from: FROM, to: TO, include: "turnos", pros: [P1] });
    expect(t.t!.d[di] === 0 ? [] : t.t!.d[di].map((x) => x[0])).not.toContain(480);
    const m = await summary({ from: FROM, to: TO, include: "carga" });
    // Si contara, sería un sobreturno más (empieza a las 8, fuera de la franja 9-13): el ▲ queda en 1 (el de las 9:30).
    expect(loadCell(m, D, P1)).toEqual([240, 135, 1]);
    expect(m.days[di].c?.[P1]).toEqual([4, 1]);
    const list = await dayList({ dayKey: D });
    expect(list.items.map((x) => x[4])).not.toContain(ids.lapsed);
    // La fresca (5 min) se ve en los tres, «Pendiente» en Turnos y en la lista.
    expect(list.items.find((x) => x[4] === ids.fresh)).toEqual([840, "María G.", list.p.indexOf(P2), 2, ids.fresh]);
    expect(m.days[di].c?.[P2]).toEqual([2, 0]);
    expect(loadCell(m, D, P2)).toEqual([240, 90]);
  });

  it("[CF5-MES32] sede: la principal incluye locationId null, Norte no, una ajena nada (tres modos y lista)", async () => {
    asUser(T.userId);
    const di = s0Index(D);
    const names = (s: AgendaMonthSummary) => (s.t!.d[di] === 0 ? [] : s.t!.d[di].map((x) => `${x[0]} ${s.t!.p[x[2]]}`));

    const mainT = await summary({ from: FROM, to: TO, locationId: L1, include: "turnos" });
    expect(names(mainT)).toEqual([`540 ${P1}`, `570 ${P1}`, `600 ${P1}`]); // 9:30 sin sede = principal
    const northT = await summary({ from: FROM, to: TO, locationId: L2, include: "turnos" });
    expect(names(northT)).toEqual([`840 ${P2}`, `900 ${P2}`]);

    const mainM = await summary({ from: FROM, to: TO, locationId: L1, include: "carga" });
    expect(loadCell(mainM, D, P1)).toEqual([240, 135, 1]);
    expect(loadCell(mainM, D, P2)).toBe(0); // atiende en Norte: sin franjas ni turnos en la principal
    const northM = await summary({ from: FROM, to: TO, locationId: L2, include: "carga" });
    expect(loadCell(northM, D, P2)).toEqual([240, 90]);
    expect(loadCell(northM, D, P1)).toBe(0);

    const mainL = await dayList({ dayKey: D, locationId: L1 });
    expect(mainL.locationId).toBe(L1);
    expect(mainL.items.map((x) => x[4])).toEqual([ids.maria9, ids.juan930, ids.lucia10, ids.guest11]);
    const northL = await dayList({ dayKey: D, locationId: L2 });
    expect(northL.items.map((x) => x[4])).toEqual([ids.fresh, ids.juan15]);
    const allL = await dayList({ dayKey: D, locationId: "" });
    expect(allL.locationId).toBeNull();
    expect(allL.items).toHaveLength(6);

    // Sede ajena: nada en ningún modo.
    for (const include of ["turnos", "carga", null] as const) {
      const s = await summary({ from: FROM, to: TO, locationId: LU, include });
      expect(s.days.some((d) => d.c)).toBe(false);
      if (include === "turnos") expect(s.t!.d.every((d) => d === 0)).toBe(true);
      if (include === "carga") expect(s.m!.d.every((d) => d === 0)).toBe(true);
    }
    const alienL = await dayList({ dayKey: D, locationId: LU });
    expect(alienL.items).toEqual([]);
    expect(alienL.more).toBe(0);
  });

  it("[CF5-MES33] el otro consultorio nunca aparece, ni pidiendo sus pros ni su sede", async () => {
    asUser(T.userId);
    const di = s0Index(D);
    const theirs = await summary({ from: FROM, to: TO, include: "turnos", pros: [U.practitionerId] });
    expect(theirs.t!.d.every((d) => d === 0)).toBe(true);
    expect(theirs.t!.p).toEqual([]);
    const theirsL = await dayList({ dayKey: D, pros: [U.practitionerId] });
    expect(theirsL.items).toEqual([]);
    const payloads = [
      JSON.stringify(await summary({ from: FROM, to: TO, include: "turnos" })),
      JSON.stringify(await summary({ from: FROM, to: TO, include: "carga" })),
      JSON.stringify(await summary({ from: FROM, to: TO, locationId: LU, include: "turnos" })),
      JSON.stringify(await dayList({ dayKey: D })),
      JSON.stringify(await dayList({ dayKey: D, locationId: LU })),
    ];
    for (const json of payloads) {
      // El eco de `pros` devuelve lo que pidió el cliente; acá no se pidió el id ajeno.
      expect(json).not.toContain(U.practitionerId);
      expect(json).not.toContain("Ajenonombre");
      expect(json).not.toContain("Ajenoinvitado");
      expect(json).not.toContain(AJENO);
    }
    // Y U se ve a sí mismo, en nombre corto.
    asUser(U.userId);
    const u = await summary({ from: FROM, to: TO, include: "turnos" });
    expect(u.t!.p).toEqual([U.practitionerId]);
    expect(u.t!.d[di]).toEqual([
      [540, "Ajenonombre A.", 0],
      [600, "Ajenoinvitado Z.", 0],
    ]);
    expect(JSON.stringify(u)).not.toContain(P1);
  });

  it("[CF5-MES34] puerta: Facturación tiene agenda.viewAll y pasa en las dos acciones (y con los modos)", async () => {
    asUser(billingUser);
    const t = await getAgendaMonthSummary({ from: FROM, to: TO, include: "turnos" });
    expect(t.ok).toBe(true);
    expect(t.ok && t.data.t!.d[s0Index(D)]).toHaveLength(3);
    const m = await getAgendaMonthSummary({ from: FROM, to: TO, include: "carga" });
    expect(m.ok && loadCell(m.data, D, P1)).toEqual([240, 135, 1]);
    const l = await getAgendaMonthDayList({ dayKey: D });
    expect(l.ok && l.data.items).toHaveLength(6);
    // zod después de la puerta.
    asUser(T.userId);
    expect((await getAgendaMonthSummary({ from: FROM, to: TO, include: "semana" as never })).ok).toBe(false);
    expect((await getAgendaMonthSummary({ from: FROM, to: TO, pros: [P1, P1] })).ok).toBe(false);
    expect((await getAgendaMonthDayList({ dayKey: "2027-02-30" })).ok).toBe(false);
  });

  it("[CF5-MES35] lista del día: 1 tx, ≤ 3 sentencias, ≤ 60 + more, ≤ 8 kB, y los ids abren el Día con ?open=", async () => {
    asUser(T.userId);
    await getAgendaMonthDayList({ dayKey: BUSY, locationId: L1, pros: [P1] }); // calentamiento (memo del actor)
    const { result, m } = await measure(() => getAgendaMonthDayList({ dayKey: BUSY, locationId: L1, pros: [P1] }));
    if (!result.ok) throw new Error(result.error);
    const list = result.data;
    const bytes = Buffer.byteLength(JSON.stringify(list), "utf8");
    console.log(`[CF5-MES35] ${bytes} B, ${m.statements} sentencias, ${m.transactions} tx, dbMs ${m.dbMs}`);
    expect(m.transactions).toBe(1);
    // ≤ 3 DENTRO de la tx (sede principal + turnos + nombres). Fuera queda solo la resolución del actor (sesión), que
    // en un request real va memoizada con el resto de la página y acá se paga en cada llamada.
    expect(inTxStatements()).toBeLessThanOrEqual(3);
    expect(m.statements).toBeLessThanOrEqual(4);
    expect(bytes).toBeLessThanOrEqual(8 * 1024);
    expect(list.k).toBe(BUSY);
    expect(list.pros).toEqual([P1]);
    expect(list.items).toHaveLength(60);
    expect(list.more).toBe(5);
    // Por hora (y después id): los 60 primeros de la Semana con la misma selección, con el id del turno.
    const week = await listAgendaBookings({
      from: dayWindow(BUSY).start,
      to: dayWindow(BUSY).end,
      practitionerIds: [P1],
      locationId: L1,
    });
    const want = expectedFromWeek(week, [P1], true, 60);
    expect(list.items.map(([min, name, pi, f, id]) => ({ id, row: [min, name, list.p[pi], f] }))).toEqual(want);
    expect(list.items[0]).toEqual([540, "María G.", 0, 0, ids.busy0]);
    expect(list.items[1]).toEqual([543, "Lucía P.", 0, 4, ids.busy1]);
    // El id es un turno que la Semana del Día trae (agenda-client lo busca en sus `bookings`) y viaja en `?open=`.
    const weekIds = new Set(week.map((r) => r.id));
    for (const it of list.items) expect(weekIds.has(it[4])).toBe(true);
    expect(agendaHref({ view: "timeline", dayKey: BUSY, selectedIds: [P1], open: list.items[0][4] })).toContain(
      `open=${ids.busy0}`
    );
    // Sin sede: sin la sentencia de la principal.
    const noLoc = await measure(() => getAgendaMonthDayList({ dayKey: BUSY }));
    expect(inTxStatements()).toBeLessThanOrEqual(2);
    // Un día de solo invitados no lee pacientes.
    const guests = await measure(() => getAgendaMonthDayList({ dayKey: "2027-11-05" }));
    expect(guests.result.ok && guests.result.data.items).toEqual([]);
    expect(inTxStatements()).toBe(1);
  });
});
