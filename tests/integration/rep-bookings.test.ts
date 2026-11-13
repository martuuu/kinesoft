/**
 * BC1 · REP-Q2 · bloque (b) «Turnos y ausentismo» de Reportes (C-REP3, C-REP4) contra Postgres real, en los tres
 * roles (`kinesoft_app` con RLS, owner BYPASSRLS = prod, y el canal de servicio).
 *
 * Fija, con `now` fijo (miércoles 10-nov-2027 15:00 AR) y el período «octubre 2027» (anterior = septiembre):
 *   - [REP-Q1] bordes de mes y de día de semana en AR con el host en UTC: el domingo 31-oct 23:30 AR (en UTC ya es
 *     lunes 1-nov) es octubre y domingo; el lunes 1-nov 00:30 AR no es octubre; el viernes 1-oct 00:15 AR (jueves en
 *     UTC... no: 03:15Z del viernes) es octubre; el jueves 30-sep 23:45 AR (02:45Z del 1-oct) es del período anterior.
 *     Y el CASE de SQL da lo mismo que `bookingOutcome` (`lib/dashboard-logic.ts`) en la matriz estado × pasado/futuro.
 *   - [REP-Q2] afuera: turnos de pacientes archivados, reservas del turnero vencidas sin pagar, reservas `pub:`
 *     canceladas que nunca tuvieron un cobro, y el otro consultorio. Adentro: la `pub:` cancelada que SÍ se cobró
 *     (reintegro o cobro online PAID) y el invitado PENDING de la recepción (ocupa, sin resultado).
 *   - [REP-Q3] ocupación con `lib/agenda-month-load.ts` reagrupada por día de semana y por profesional.
 *   - [REP-Q4] ranking de ausencias (≥ 2, nombre corto) sin título, descripción ni notas del turno ni del paciente.
 *   - [REP-Q5] el Profesional ve el consultorio AGREGADO (sin filas de colegas) + su detalle; `?pro` del equipo filtra
 *     todo el bloque; una sola transacción.
 *
 * Símbolo real (`loadReportBookingsBlock`, el que llaman la página y el Excel) con el alcance real
 * (`reportScopeFor` sobre las capacidades del Actor de `getActor()`); solo se mockea la sesión de Supabase.
 */
import { vi, describe, it, expect, beforeAll, afterAll } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

import { randomBytes, randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { getActor } from "@/lib/session";
import { capabilitiesForActor } from "@/lib/authz";
import { bookingOutcome } from "@/lib/dashboard-logic";
import { reportPeriodFor } from "@/lib/reports/report-period";
import { reportScopeFor } from "@/lib/reports/report-scope";
import type { ReportBookingsBlock, ReportPeriod, ReportScope } from "@/lib/reports/report-types";
import { loadReportBookingsBlock } from "@/lib/reports/bookings-internal";
import { reportBookingBaseSql, reportBookingOutcomeSql } from "@/lib/reports/report-sql";
import { measure } from "@/tests/helpers/query-counter";
import {
  ownerClient,
  createEphemeralTenant,
  addPatient,
  addPractitioner,
  addStaff,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";

const RUN = process.env.INTEGRATION === "1";
const ar = (local: string) => new Date(`${local}:00-03:00`);
const NOW = ar("2027-11-10T15:00");
const TODAY = "2027-11-10";
const SECRET = "SECRETO-HC-REPQ2";

function octPeriod(): ReportPeriod {
  return reportPeriodFor({ period: "mes", date: "2027-10-01", from: null, to: null, pro: null }, TODAY);
}

describe.skipIf(!RUN)("[REP-Q2] Reportes · Turnos y ausentismo", () => {
  let db: PrismaClient;
  let K: EphemeralTenant;
  let E: EphemeralTenant;
  let P1: string;
  let p2: { userId: string; practitionerId: string };
  let secretaria: string;
  let patA: string;
  let patB: string;
  let patC: string;
  let patD: string;
  const ids: Record<string, string> = {};

  async function book(o: {
    tag?: string;
    t?: EphemeralTenant;
    prac?: string;
    when: string;
    status?: "PENDING" | "CONFIRMED" | "CANCELLED" | "NO_SHOW" | "COMPLETED";
    paymentStatus?: "UNPAID" | "PAID" | "REFUNDED";
    patientId?: string | null;
    pub?: boolean;
    createdAt?: Date;
  }): Promise<string> {
    const t = o.t ?? K;
    const b = await db.booking.create({
      data: {
        tenantId: t.tenantId,
        practitionerId: o.prac ?? P1,
        serviceId: t.serviceId,
        patientId: o.patientId === undefined ? patD : o.patientId,
        scheduledFor: ar(o.when),
        durationMin: 30,
        status: o.status ?? "CONFIRMED",
        paymentStatus: o.paymentStatus ?? "UNPAID",
        idempotencyKey: o.pub ? `pub:${t.tenantId}:${randomUUID()}` : randomUUID(),
        // C-REP3: si el bloque leyera algo de esto, aparecería en el DTO ([REP-Q4]).
        title: `${SECRET} título`,
        description: `${SECRET} descripción`,
        notes: `${SECRET} notas`,
        ...(o.createdAt ? { createdAt: o.createdAt } : {}),
      },
      select: { id: true },
    });
    if (o.tag) ids[o.tag] = b.id;
    return b.id;
  }

  async function scopeFor(userId: string, pro: string | null = null): Promise<ReportScope> {
    asUser(userId);
    const actor = await getActor();
    const caps = await capabilitiesForActor(actor);
    return reportScopeFor(
      { caps, practitionerId: actor.practitionerId, support: !!actor.support },
      { requestedPro: pro, teamPractitionerIds: [P1, p2.practitionerId] }
    );
  }

  async function block(userId: string, o: { pro?: string | null; period?: ReportPeriod } = {}): Promise<ReportBookingsBlock> {
    const scope = await scopeFor(userId, o.pro ?? null);
    const r = await loadReportBookingsBlock({ tenantId: K.tenantId, scope, period: o.period ?? octPeriod(), now: NOW });
    if (!r.ok) throw new Error(`bloque falló: ${r.reason}`);
    return r.data;
  }

  beforeAll(async () => {
    db = ownerClient();
    K = await createEphemeralTenant(db);
    E = await createEphemeralTenant(db);
    P1 = K.practitionerId;
    p2 = await addPractitioner(db, K);
    secretaria = (await addStaff(db, K, "ASSISTANT")).userId;
    patA = await addPatient(db, K, { firstName: "Ana María", lastName: "González Pérez", phone: "1155550001", notes: SECRET });
    patB = await addPatient(db, K, { firstName: "Bruno", lastName: "Archivado", phone: "1155550002" });
    patC = await addPatient(db, K, { firstName: "Carla", lastName: "del Valle", phone: "1155550003" });
    patD = await addPatient(db, K, { firstName: "Diego", lastName: "Suelto" });

    // Franjas propias (sin la red de seguridad lun-sáb 8-19): P1 mar y jue 10-12, P2 mié 9-10, en la sede principal.
    const loc = await db.location.create({ data: { tenantId: K.tenantId, name: "Sede", isPrimary: true }, select: { id: true } });
    await db.practitionerSchedule.createMany({
      data: [
        { tenantId: K.tenantId, practitionerId: P1, locationId: loc.id, dow: 2, startMin: 600, endMin: 720 },
        { tenantId: K.tenantId, practitionerId: P1, locationId: loc.id, dow: 4, startMin: 600, endMin: 720 },
        { tenantId: K.tenantId, practitionerId: p2.practitionerId, locationId: loc.id, dow: 3, startMin: 540, endMin: 600 },
      ],
    });

    // ── Bordes (octubre 2027: vie 1 → dom 31) ──
    await book({ tag: "sun31", when: "2027-10-31T23:30", status: "COMPLETED" }); // dom AR = lun 1-nov 02:30Z
    await book({ when: "2027-11-01T00:30", status: "COMPLETED" }); // lun 1-nov AR: noviembre
    await book({ tag: "fri1", when: "2027-10-01T00:15", status: "NO_SHOW", patientId: patA }); // vie 1-oct AR
    await book({ when: "2027-09-30T23:45", status: "COMPLETED" }); // jue 30-sep AR = 1-oct 02:45Z: septiembre

    // ── Martes de P1 ──
    await book({ when: "2027-10-05T10:00", status: "CONFIRMED" }); // pasado → realizado
    await book({ when: "2027-10-05T11:00", status: "PENDING", patientId: null }); // invitado: sin resultado, ocupa
    await book({ when: "2027-10-12T10:00", status: "CANCELLED" }); // cancelado común
    await book({ when: "2027-10-12T11:00", status: "CANCELLED", pub: true }); // pub: sin cobro → afuera
    await book({ when: "2027-10-12T12:00", status: "CANCELLED", pub: true, paymentStatus: "REFUNDED" }); // se cobró
    await book({ tag: "pubPaidOnline", when: "2027-10-26T12:00", status: "PENDING", pub: true, createdAt: ar("2027-10-20T09:00") });
    await book({ when: "2027-10-19T10:00", status: "PENDING", pub: true, createdAt: ar("2027-10-01T09:00") }); // vencida
    await book({ when: "2027-10-19T11:00", status: "NO_SHOW", patientId: patB }); // archivado
    await book({ when: "2027-10-26T11:00", status: "NO_SHOW", patientId: patB }); // archivado

    // ── Jueves de P1: Carla falta dos veces ──
    await book({ when: "2027-10-07T10:00", status: "NO_SHOW", patientId: patC });
    await book({ when: "2027-10-14T10:00", status: "NO_SHOW", patientId: patC });

    // ── Miércoles de P2: Ana falta dos veces y viene una ──
    await book({ prac: p2.practitionerId, when: "2027-10-06T09:00", status: "NO_SHOW", patientId: patA });
    await book({ prac: p2.practitionerId, when: "2027-10-13T09:00", status: "NO_SHOW", patientId: patA });
    await book({ tag: "wed20", prac: p2.practitionerId, when: "2027-10-20T09:00", status: "COMPLETED", patientId: patA });

    // ── Otro consultorio (mismo mes): nunca suma ──
    const ePat = await addPatient(db, E);
    await book({ t: E, prac: E.practitionerId, when: "2027-10-06T09:00", status: "NO_SHOW", patientId: ePat });
    await book({ t: E, prac: E.practitionerId, when: "2027-10-13T09:00", status: "NO_SHOW", patientId: ePat });

    // Cobro online PAID de la reserva `pub:` del 26-oct y después la reserva se cancela (el webhook la cancela si el
    // pago llegó tarde): «tuvo un cobro» → cuenta como cancelada aunque el turno siga UNPAID.
    const mpAccountId = `repq2-acc-${uniqueSuffix()}`;
    await db.$executeRaw`
      INSERT INTO "MpAccount" (id, "tenantId", "practitionerId", kind, "mpUserId", "liveMode", "webhookRef", "linksDelegated",
        status, "connectedByUserId", "connectedAt", "updatedAt")
      VALUES (${mpAccountId}, ${K.tenantId}, ${P1}, 'PRACTITIONER'::"MpAccountKind", '123456789', false,
        ${randomBytes(16).toString("base64url")}, true, 'ACTIVE'::"MpAccountStatus", ${K.userId}, now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
    const chargeId = `repq2-oc-${uniqueSuffix()}`;
    await db.$executeRaw`
      INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId", "bookingId",
        "amountCents", currency, "expiresAt", "idempotencyKey", "createdAt", "updatedAt")
      VALUES (${chargeId}, ${K.tenantId}, 'TURNERO'::"OnlineChargeOrigin", 'DEPOSIT'::"OnlineChargeKind",
        'ACTIVE'::"OnlineChargeStatus", ${mpAccountId}, ${P1}, ${patD}, ${ids.pubPaidOnline},
        100000, 'ARS', (now() AT TIME ZONE 'UTC') + interval '1 day', ${`turnero:${ids.pubPaidOnline}`},
        now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
    await db.$executeRaw`
      UPDATE "OnlineCharge" SET status = 'PAID'::"OnlineChargeStatus", "mpPaymentId" = ${`${Date.now()}`},
        "mpStatus" = 'approved', "paidAmountCents" = "amountCents",
        "approvedAt" = now() AT TIME ZONE 'UTC', "settledAt" = now() AT TIME ZONE 'UTC',
        "paymentMethodId" = 'account_money', "paymentTypeId" = 'account_money', installments = 1,
        "updatedAt" = now() AT TIME ZONE 'UTC'
      WHERE id = ${chargeId}`;
    await db.booking.update({
      where: { id: ids.pubPaidOnline },
      data: { status: "CANCELLED", paymentStatus: "UNPAID" },
    });

    await db.patient.update({ where: { id: patB }, data: { archivedAt: ar("2027-11-01T09:00") } });
  });

  afterAll(async () => {
    await K?.cleanup();
    await E?.cleanup();
  });

  it("[REP-Q1] bordes de mes y de día de semana AR con el host en UTC", async () => {
    const b = await block(K.userId);
    const dow = (d: number) => b.byWeekday.find((r) => r.dow === d);
    // dom 31-oct 23:30 AR = octubre, domingo (en UTC ya es lunes 1-nov).
    expect(dow(0)?.counts).toEqual({ done: 1, missed: 0, upcoming: 0, cancelled: 0 });
    // vie 1-oct 00:15 AR = octubre, viernes.
    expect(dow(5)?.counts).toEqual({ done: 0, missed: 1, upcoming: 0, cancelled: 0 });
    // lunes: solo tenía el 1-nov 00:30 AR (noviembre) → no hay fila.
    expect(dow(1)).toBeUndefined();
    // jue 30-sep 23:45 AR = septiembre (período anterior), no jueves de octubre.
    expect(b.previousTotals).toEqual({ done: 1, missed: 0, upcoming: 0, cancelled: 0 });
    expect(dow(4)?.counts).toEqual({ done: 0, missed: 2, upcoming: 0, cancelled: 0 });
    // Lunes a domingo.
    expect(b.byWeekday.map((r) => r.dow)).toEqual([2, 3, 4, 5, 0]);
    // Serie por día (31 ≤ 62): realizados, el 31 tiene 1 y no hay clave de noviembre.
    expect(b.granularity).toBe("day");
    expect(b.series).toHaveLength(31);
    expect(b.series[0].key).toBe("2027-10-01");
    expect(b.series.at(-1)).toEqual({ key: "2027-10-31", value: 1 });
    expect(b.series.find((p) => p.key === "2027-10-20")?.value).toBe(1);
  });

  it("[REP-Q1] el CASE de SQL = bookingOutcome en la matriz estado × pasado/futuro (y el período en curso)", async () => {
    const statuses = ["PENDING", "CONFIRMED", "CANCELLED", "NO_SHOW", "COMPLETED"] as const;
    const whens = ["2027-11-10T14:59", "2027-11-10T15:00", "2027-11-10T15:01", "2027-12-01T10:00"];
    const made: { id: string; status: (typeof statuses)[number]; at: Date }[] = [];
    let n = 0;
    for (const status of statuses) {
      for (const when of whens) {
        // Profesional del otro consultorio: no ensucia los conteos de K.
        // Invitado (sin paciente): varios turnos en el mismo instante no chocan con el único parcial del paciente.
        const id = await book({ t: E, prac: E.practitionerId, patientId: null, status, when });
        made.push({ id, status, at: ar(when) });
        n++;
      }
    }
    expect(n).toBe(20);
    const rows = await db.$queryRaw<{ id: string; o: string | null }[]>(Prisma.sql`
      SELECT b."id", ${reportBookingOutcomeSql("b", NOW)} AS o FROM "Booking" b
       WHERE b."id" IN (${Prisma.join(made.map((m) => m.id))})`);
    const got = new Map(rows.map((r) => [r.id, r.o]));
    for (const m of made) {
      const js = m.status === "CANCELLED" ? "cancelled" : bookingOutcome(m.status, m.at, NOW);
      expect(got.get(m.id), `${m.status} ${m.at.toISOString()}`).toBe(js);
    }

    // Período en curso (noviembre): un CONFIRMED que ya empezó es realizado y uno de más tarde, próximo.
    const nov = reportPeriodFor({ period: "mes", date: "2027-11-01", from: null, to: null, pro: null }, TODAY);
    expect(nov.isCurrent).toBe(true);
    const later = await book({ when: "2027-11-10T16:00", status: "CONFIRMED" });
    const started = await book({ when: "2027-11-10T14:00", status: "CONFIRMED" });
    try {
      const b = await block(K.userId, { period: nov });
      // 1-nov 00:30 COMPLETED + 10-nov 14:00 CONFIRMED pasado; 10-nov 16:00 próximo.
      expect(b.totals).toEqual({ done: 2, missed: 0, upcoming: 1, cancelled: 0 });
      // Ausentismo sin base de ausentes = 0 % (2 realizados, 0 ausentes), no null.
      expect(b.absencePct).toBe(0);
    } finally {
      await db.booking.deleteMany({ where: { id: { in: [later, started] } } });
    }
  });

  it("[REP-Q2] afuera archivados, reservas vencidas, `pub:` canceladas sin cobro y el otro consultorio", async () => {
    const b = await block(K.userId);
    // Realizados: dom 31, mar 5 (CONFIRMED pasado), mié 20. Ausentes: vie 1, Carla ×2, Ana ×2 con P2 (sin Bruno).
    // Cancelados: el común del 12 + la `pub:` reintegrada + la `pub:` con cobro online PAID (sin la `pub:` sin cobro).
    expect(b.totals).toEqual({ done: 3, missed: 5, upcoming: 0, cancelled: 3 });
    expect(b.absencePct).toBe(63); // 5 / 8
    expect(b.previousAbsencePct).toBe(0);
    const tue = b.byWeekday.find((r) => r.dow === 2)!;
    expect(tue.counts).toEqual({ done: 1, missed: 0, upcoming: 0, cancelled: 3 });
    expect(b.absenceRanking.map((r) => r.patientId)).not.toContain(patB);

    // El helper solo, sobre las filas de octubre de K: ni la vencida ni las de Bruno ni la `pub:` sin cobro.
    const kept = await db.$queryRaw<{ n: number }[]>(Prisma.sql`
      SELECT COUNT(*)::int AS n FROM "Booking" b
       WHERE b."tenantId" = ${K.tenantId}
         AND b."scheduledFor" >= ${octPeriod().start} AND b."scheduledFor" < ${octPeriod().end}
         AND ${reportBookingBaseSql("b", NOW)}`);
    const all = await db.booking.count({
      where: { tenantId: K.tenantId, scheduledFor: { gte: octPeriod().start, lt: octPeriod().end } },
    });
    expect(all - kept[0].n).toBe(4); // vencida + 2 de Bruno + `pub:` cancelada sin cobro
  });

  it("[REP-Q3] ocupación con agenda-month-load por día de semana y por profesional", async () => {
    const b = await block(K.userId);
    const dow = (d: number) => b.byWeekday.find((r) => r.dow === d)!;
    // Martes: 4 × 120 min de P1; ocupan el CONFIRMED del 5 y el invitado PENDING del 5 (60). Ni cancelados, ni la
    // vencida del 19, ni Bruno (archivado). 60 / 480 = 12,5 % → 13.
    expect(dow(2).occupancyPct).toBe(13);
    // Miércoles: 4 × 60 de P2; Ana tres veces 30 (los ausentes también ocupan). 90 / 240 = 37,5 → 38.
    expect(dow(3).occupancyPct).toBe(38);
    // Jueves: 4 × 120 de P1; Carla 2 × 30. 60 / 480 → 13.
    expect(dow(4).occupancyPct).toBe(13);
    // Domingo y viernes: sin franjas → sin %, aunque haya turnos (fuera de horario).
    expect(dow(0).occupancyPct).toBeNull();
    expect(dow(5).occupancyPct).toBeNull();
    // Consultorio: (60 + 60 + 90) / (480 + 480 + 240) = 17,5 → 18.
    expect(b.occupancyPct).toBe(18);
    const pro = (id: string) => b.byPractitioner.find((r) => r.practitionerId === id)!;
    expect(pro(P1)).toMatchObject({
      counts: { done: 2, missed: 3, upcoming: 0, cancelled: 3 },
      absencePct: 60,
      occupancyPct: 13, // 120 / 960 = 12,5
    });
    expect(pro(p2.practitionerId)).toMatchObject({
      counts: { done: 1, missed: 2, upcoming: 0, cancelled: 0 },
      absencePct: 67,
      occupancyPct: 38,
    });
    expect(pro(P1).practitionerName).toMatch(/^Test /);
    expect(b.byPractitioner).toHaveLength(2);
    expect(b.mine).toBeNull();
  });

  it("[REP-Q4] ranking: ≥ 2 ausencias, nombre corto, sin HC ni contacto en el DTO", async () => {
    const b = await block(secretaria);
    expect(b.absenceRanking).toEqual([
      { patientId: patA, patientShortName: "Ana María G.", missed: 3, attended: 4 },
      { patientId: patC, patientShortName: "Carla V.", missed: 2, attended: 2 },
    ]);
    const json = JSON.stringify(b);
    expect(json).not.toContain(SECRET);
    expect(json).not.toContain("González");
    expect(json).not.toContain("1155550001");
    expect(json).not.toContain(patD); // un paciente sin ausencias no aparece por ningún lado
  });

  it("[REP-Q5] el Profesional ve el consultorio agregado + su detalle, sin filas de colegas", async () => {
    const team = await block(K.userId);
    const mine = await block(p2.userId);
    expect(mine.totals).toEqual(team.totals);
    expect(mine.byWeekday).toEqual(team.byWeekday);
    expect(mine.occupancyPct).toBe(team.occupancyPct);
    expect(mine.byPractitioner).toEqual([]);
    expect(mine.mine).toMatchObject({
      practitionerId: p2.practitionerId,
      counts: { done: 1, missed: 2, upcoming: 0, cancelled: 0 },
      occupancyPct: 38,
    });
    // Sus pacientes: Ana faltó 2 veces CON ÉL (la del 1-oct fue con P1); Carla no es suya.
    expect(mine.absenceRanking).toEqual([{ patientId: patA, patientShortName: "Ana María G.", missed: 2, attended: 3 }]);
    expect(JSON.stringify(mine)).not.toContain(P1);
  });

  it("[REP-Q5] `?pro` del equipo filtra todo el bloque, en una sola transacción", async () => {
    asUser(secretaria);
    const scope = await scopeFor(secretaria, P1);
    const { result: r, m } = await measure(() =>
      loadReportBookingsBlock({ tenantId: K.tenantId, scope, period: octPeriod(), now: NOW })
    );
    if (!r.ok) throw new Error(r.reason);
    const b = r.data;
    expect(b.totals).toEqual({ done: 2, missed: 3, upcoming: 0, cancelled: 3 });
    expect(b.previousTotals).toEqual({ done: 1, missed: 0, upcoming: 0, cancelled: 0 });
    expect(b.byPractitioner.map((x) => x.practitionerId)).toEqual([P1]);
    expect(b.byWeekday.map((x) => x.dow)).toEqual([2, 4, 5, 0]);
    expect(b.occupancyPct).toBe(13);
    // Ana faltó 1 vez con P1: no llega a 2.
    expect(b.absenceRanking.map((x) => x.patientId)).toEqual([patC]);
    expect(m.transactions).toBe(1);
    // SET LOCAL + `loadAvailabilityInputs(rangesOnly)` (6-7: la 7.ª es `Location … IN` porque hay plantillas con sede)
    // + agregado + ranking + nombres (1 sentencia con JOIN; con la relación de Prisma eran 2 y daba 12).
    expect(m.statements).toBeLessThanOrEqual(11);

    // Con el `roster` que pasa la página (`listPractitioners()`, cacheado) los nombres no cuestan sentencias.
    const roster = [{ practitionerId: P1, practitionerName: "Del roster" }];
    const { result: r2, m: m2 } = await measure(() =>
      loadReportBookingsBlock({ tenantId: K.tenantId, scope, period: octPeriod(), now: NOW, roster })
    );
    if (!r2.ok) throw new Error(r2.reason);
    expect(r2.data.byPractitioner.map((x) => x.practitionerName)).toEqual(["Del roster"]);
    expect(m2.transactions).toBe(1);
    expect(m2.statements).toBe(m.statements - 1);
  });
});
