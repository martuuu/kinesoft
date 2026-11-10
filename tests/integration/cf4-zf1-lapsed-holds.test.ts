/**
 * [CF4-ZF1] Cierre de CF4, fixer ZF1 (servidor): la reserva temporal del turnero que venció sin pago
 * (`isLapsedPublicHold`, E2 = decisión 16 de Martin: «sin pago no hay turno») no puede bloquear a nadie ni aparecer en
 * ninguna superficie del staff. Hallazgos del revisor ZA (wip-20/cf4-za.md):
 *
 *   - ZA-1 (M): el paciente reserva online, no paga, vence. Llama al consultorio y la Secretaria le carga el turno en
 *     ESE horario: `checkPatientOverlap` contaba la fila oculta («ya tiene un turno que arranca exactamente a esa
 *     hora») y, si no, el índice parcial `Booking_tenant_patient_slot_active_key` daba P2002. Ahora el alta suelta, el
 *     lote y el motor de planes la cancelan en la MISMA tx (como `releaseOwnExpiredPublicHold` en el turnero) y la
 *     reserva vieja queda CANCELLED con su cobro EXPIRED. Una reserva que todavía retiene el cupo (15 + 10 min) o con
 *     un pago en curso (cobro AUTHORIZED) no se toca.
 *   - ZA-2 (M): Inicio («Turnos de hoy», «Próximos turnos», el próximo turno de «Recientes»), la lista de Pacientes
 *     («Próximo turno», y el orden por él) y ⌘K la mostraban.
 *
 * Símbolos reales contra Postgres (los dos roles): `createBooking`, `createBookingsBatch`, `previewPlan`/`createPlan`,
 * `getDashboardData`, `listPatientsDirectory`, `globalSearch`. Las filas del turnero se insertan con el owner, con la
 * forma que deja `submitPublicBooking` (key `pub:`, PENDING/UNPAID, `createdAt` corrido con los SÍMBOLOS del plazo).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { createBooking, createBookingsBatch } from "@/lib/bookings";
import { createPlan, previewPlan } from "@/lib/plans";
import type { PlanCreateInput, PlanPreview, PlanRowResolution } from "@/lib/plans-types";
import { getDashboardData } from "@/lib/dashboard";
import { listPatientsDirectory } from "@/lib/patients-list-internal";
import { globalSearch } from "@/lib/search";
import { PUBLIC_HOLD_CAPACITY_MS } from "@/lib/booking-capacity";
import { localToARIso, toARDateKey } from "@/lib/datetime-ar";
import { asUser } from "@/tests/helpers/actor";
import { connectFakeAccount, type FakeAccount } from "@/tests/helpers/mp-connect-fake";
import {
  addPatient,
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const MIN = 60_000;
const DAY = 86_400_000;
/** Vencida: un minuto pasado el plazo del cupo (pasarela 15 + margen 10). */
const LAPSED_AGO = PUBLIC_HOLD_CAPACITY_MS + MIN;
/** Todavía retiene el cupo (minuto 20: ya no se puede pagar, pero el horario sigue tomado). */
const HOLDING_AGO = PUBLIC_HOLD_CAPACITY_MS - 5 * MIN;

/** Lunes 10:00 AR (C6: 0=Dom), como `cf-pl-plans`. 2031: nada depende del reloj. TZ=UTC: 10:00 AR = 13:00Z. */
const LUN_10 = { v: 1 as const, frequency: "weekly" as const, slots: [{ dow: 1 as const, startMin: 600 }] };
const PLAN_DAY0 = new Date("2031-03-03T13:00:00.000Z");

function acceptDefaults(p: PlanPreview): PlanRowResolution[] {
  return p.rows.map((r) =>
    r.defaultResolution === "move"
      ? { index: r.index, kind: "move", at: r.suggestion }
      : r.defaultResolution === "adopt"
        ? { index: r.index, kind: "adopt", bookingId: r.flags.duplicate!.bookingId, expectedUpdatedAt: r.flags.duplicate!.updatedAt }
        : { index: r.index, kind: r.defaultResolution }
  );
}

describe.skipIf(!RUN)("[CF4-ZF1] reserva temporal vencida sin pago: no bloquea ni aparece", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let acc: FakeAccount;

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
  });
  afterAll(async () => {
    await db?.$disconnect();
  });
  beforeEach(async () => {
    T = await createEphemeralTenant(db);
    acc = await connectFakeAccount(db, T, {});
    asUser(T.userId);
  });
  afterEach(async () => {
    await T?.cleanup();
  });

  /** La fila que deja el turnero (REQUIRED): PENDING/UNPAID con key `pub:` y su cobro TURNERO ACTIVE. */
  async function publicHold(o: { patientId: string; at: Date; ago: number; charge?: "ACTIVE" | "AUTHORIZED" | null }) {
    const b = await db.booking.create({
      data: {
        tenantId: T.tenantId,
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        patientId: o.patientId,
        scheduledFor: o.at,
        durationMin: 45,
        status: "PENDING",
        paymentStatus: "UNPAID",
        idempotencyKey: `pub:${T.tenantId}:${randomUUID()}`,
        createdAt: new Date(Date.now() - o.ago),
      },
      select: { id: true },
    });
    let chargeId: string | null = null;
    if (o.charge !== null) {
      const c = await db.onlineCharge.create({
        data: {
          tenantId: T.tenantId,
          origin: "TURNERO",
          kind: "FULL",
          mpAccountId: acc.accountId,
          practitionerId: T.practitionerId,
          patientId: o.patientId,
          bookingId: b.id,
          amountCents: 5_000_00,
          copagoBasisCents: 5_000_00,
          expiresAt: new Date(Date.now() + DAY),
          idempotencyKey: `turnero:${b.id}`,
        },
        select: { id: true },
      });
      chargeId = c.id;
      if (o.charge === "AUTHORIZED") await db.onlineCharge.update({ where: { id: c.id }, data: { status: "AUTHORIZED" } });
    }
    return { id: b.id, chargeId };
  }

  const statusOf = async (id: string) => (await db.booking.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;
  const chargeStatus = async (id: string) =>
    (await db.onlineCharge.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;
  const liveAt = (patientId: string, at: Date) =>
    db.booking.findMany({
      where: { tenantId: T.tenantId, patientId, scheduledFor: at, status: { not: "CANCELLED" } },
      select: { id: true, status: true, idempotencyKey: true },
    });

  const staffCreate = (patientId: string, at: Date, extra: Record<string, unknown> = {}) =>
    createBooking({
      patientId,
      serviceId: T.serviceId,
      practitionerId: T.practitionerId,
      scheduledFor: at.toISOString(),
      durationMin: 45,
      idempotencyKey: randomUUID(),
      allowOutOfHours: true,
      ...extra,
    } as Parameters<typeof createBooking>[0]);

  // ── ZA-1 · alta suelta ───────────────────────────────────────────────────────────────────────────────────────────

  it("[CF4-ZF1-1] la Secretaria carga el turno en el horario de la reserva vencida: ok, la vieja queda CANCELLED y su cobro EXPIRED", async () => {
    const patientId = await addPatient(db, T, { firstName: "Lia", lastName: "Sosa" });
    const at = new Date(Date.now() + 3 * DAY);
    const hold = await publicHold({ patientId, at, ago: LAPSED_AGO });

    const r = await staffCreate(patientId, at);
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
    expect(await statusOf(hold.id)).toBe("CANCELLED");
    expect(await chargeStatus(hold.chargeId!)).toBe("EXPIRED");
    const live = await liveAt(patientId, at);
    expect(live).toHaveLength(1);
    expect(live[0].idempotencyKey.startsWith("pub:")).toBe(false);
    expect(live[0].status).toBe("CONFIRMED");
  });

  it("[CF4-ZF1-1] ídem con los dos avisos del paciente ya confirmados (el guard no corre): igual se libera en la tx", async () => {
    const patientId = await addPatient(db, T);
    const at = new Date(Date.now() + 4 * DAY);
    const hold = await publicHold({ patientId, at, ago: LAPSED_AGO, charge: null });
    const r = await staffCreate(patientId, at, { allowSamePatientDay: true, allowPatientOverlap: true });
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
    expect(await statusOf(hold.id)).toBe("CANCELLED");
    expect(await liveAt(patientId, at)).toHaveLength(1);
  });

  it("[CF4-ZF1-1] la vencida no dispara «ya tiene un turno hoy» ni «se superpone» en otro horario del mismo día", async () => {
    const patientId = await addPatient(db, T);
    const at = new Date(Date.now() + 5 * DAY);
    const hold = await publicHold({ patientId, at, ago: LAPSED_AGO, charge: null });
    const r = await staffCreate(patientId, new Date(at.getTime() + 15 * MIN));
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
    // No estaba en ese instante: no hay nada que liberar (queda como estaba, oculta).
    expect(await statusOf(hold.id)).toBe("PENDING");
  });

  it("[CF4-ZF1-1] una reserva que todavía retiene el cupo (minuto 20) o con un pago en curso NO se toca", async () => {
    const patientId = await addPatient(db, T);
    const at = new Date(Date.now() + 6 * DAY);
    const holding = await publicHold({ patientId, at, ago: HOLDING_AGO });
    const r1 = await staffCreate(patientId, at, { allowSamePatientDay: true, allowPatientOverlap: true });
    expect(r1.ok).toBe(false);
    expect(await statusOf(holding.id)).toBe("PENDING");
    expect(await chargeStatus(holding.chargeId!)).toBe("ACTIVE");

    const other = await addPatient(db, T);
    const at2 = new Date(Date.now() + 7 * DAY);
    const inFlight = await publicHold({ patientId: other, at: at2, ago: LAPSED_AGO, charge: "AUTHORIZED" });
    const r2 = await staffCreate(other, at2);
    expect(r2.ok).toBe(false);
    expect(await statusOf(inFlight.id)).toBe("PENDING");
    expect(await chargeStatus(inFlight.chargeId!)).toBe("AUTHORIZED");
  });

  // ── ZA-1 · lote ──────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF4-ZF1-2] lote: la fecha de la reserva vencida sale «libre» (no «duplicado»), se crea y la vieja queda CANCELLED", async () => {
    const patientId = await addPatient(db, T);
    const at = new Date(Date.now() + 8 * DAY);
    const hold = await publicHold({ patientId, at, ago: LAPSED_AGO });
    const base = {
      patientId,
      serviceId: T.serviceId,
      practitionerId: T.practitionerId,
      scheduledFor: at.toISOString(),
      durationMin: 45,
      count: 2,
    };
    const dry = await createBookingsBatch({ ...base, dryRun: true });
    if (!dry.ok) throw new Error(dry.error);
    expect(dry.data.dates[0]).toMatchObject({ iso: at.toISOString(), status: "libre" });
    expect(dry.data.duplicates).toBe(0);

    const run = await createBookingsBatch({ ...base, idempotencyKey: randomUUID() });
    if (!run.ok) throw new Error(run.error);
    expect(run.data).toMatchObject({ created: 2, duplicates: 0 });
    expect(await statusOf(hold.id)).toBe("CANCELLED");
    expect(await chargeStatus(hold.chargeId!)).toBe("EXPIRED");
    expect(await liveAt(patientId, at)).toHaveLength(1);
  });

  // ── ZA-1 · motor de planes ───────────────────────────────────────────────────────────────────────────────────────

  it("[CF4-ZF1-3] plan: la sesión que cae en la reserva vencida se crea tal cual y la vieja queda CANCELLED", async () => {
    const patientId = await addPatient(db, T);
    const hold = await publicHold({ patientId, at: PLAN_DAY0, ago: LAPSED_AGO });
    const input: PlanCreateInput = {
      idempotencyKey: randomUUID(),
      patientId,
      discipline: "KINESIOLOGY",
      practitionerId: T.practitionerId,
      serviceId: T.serviceId,
      locationId: null,
      schedule: LUN_10,
      startDayKey: "2031-03-03",
      totalSessions: 2,
      pricing: null,
      rows: [],
      stateToken: "x",
    };
    const pv = await previewPlan(input);
    if (!pv.ok) throw new Error(pv.error);
    expect(pv.preview.rows[0].defaultResolution).toBe("create");
    expect(pv.preview.rows[0].flags.duplicate ?? null).toBeNull();
    const r = await createPlan({ ...input, stateToken: pv.preview.stateToken, rows: acceptDefaults(pv.preview) });
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
    expect(await statusOf(hold.id)).toBe("CANCELLED");
    expect(await chargeStatus(hold.chargeId!)).toBe("EXPIRED");
    const live = await liveAt(patientId, PLAN_DAY0);
    expect(live).toHaveLength(1);
    expect(live[0].idempotencyKey.startsWith("pub:")).toBe(false);
  });

  it("[CF4-ZF1-3] plan: una reserva que todavía retiene el cupo sigue siendo «duplicado» (no adoptable) y no se toca", async () => {
    const patientId = await addPatient(db, T);
    const hold = await publicHold({ patientId, at: PLAN_DAY0, ago: HOLDING_AGO });
    const pv = await previewPlan({
      idempotencyKey: randomUUID(),
      patientId,
      discipline: "KINESIOLOGY",
      practitionerId: T.practitionerId,
      serviceId: T.serviceId,
      locationId: null,
      schedule: LUN_10,
      startDayKey: "2031-03-03",
      totalSessions: 1,
      pricing: null,
      rows: [],
      stateToken: "x",
    });
    if (!pv.ok) throw new Error(pv.error);
    expect(pv.preview.rows[0].flags.duplicate?.bookingId).toBe(hold.id);
    expect(await statusOf(hold.id)).toBe("PENDING");
  });

  // ── ZA-2 · superficies ───────────────────────────────────────────────────────────────────────────────────────────

  it("[CF4-ZF1-4] Inicio: la vencida no cuenta en «Turnos de hoy» ni aparece en «Próximos turnos» ni en el próximo de «Recientes»", async () => {
    const lapsedPatient = await addPatient(db, T, { firstName: "Vencida", lastName: "Sinpago" });
    const livePatient = await addPatient(db, T, { firstName: "Vigente", lastName: "Conturno" });
    // «Próximos turnos» corta en el mediodía AR del día (ancla estable del cache), no en el reloj: a la madrugada un
    // turno de dentro de 2 min no entra. Se usa lo que llegue después, así el test no depende de la hora.
    const noonAr = new Date(localToARIso(`${toARDateKey(new Date())}T12:30:00`));
    const soon = new Date(Math.max(Date.now() + 2 * MIN, noonAr.getTime()));
    const hold = await publicHold({ patientId: lapsedPatient, at: soon, ago: LAPSED_AGO, charge: null });
    const ctrl = await db.booking.create({
      data: {
        tenantId: T.tenantId,
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        patientId: livePatient,
        scheduledFor: new Date(soon.getTime() + MIN),
        durationMin: 45,
        status: "CONFIRMED",
        idempotencyKey: randomUUID(),
      },
      select: { id: true, scheduledFor: true },
    });
    const d = await getDashboardData();
    const nextIds = d.next.map((n) => n.id);
    expect(nextIds).toContain(ctrl.id);
    expect(nextIds).not.toContain(hold.id);
    const today = toARDateKey(new Date());
    expect(d.todayCount).toBe(toARDateKey(ctrl.scheduledFor) === today ? 1 : 0);
  });

  it("[CF4-ZF1-5] lista de Pacientes: sin «Próximo turno» por la vencida, también en el orden por próximo turno", async () => {
    const lapsedPatient = await addPatient(db, T, { firstName: "Vencida", lastName: "Aaa" });
    const livePatient = await addPatient(db, T, { firstName: "Vigente", lastName: "Zzz" });
    await publicHold({ patientId: lapsedPatient, at: new Date(Date.now() + DAY), ago: LAPSED_AGO, charge: null });
    const liveAtDate = new Date(Date.now() + 2 * DAY);
    await db.booking.create({
      data: {
        tenantId: T.tenantId,
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        patientId: livePatient,
        scheduledFor: liveAtDate,
        durationMin: 45,
        status: "CONFIRMED",
        idempotencyKey: randomUUID(),
      },
    });
    const page = await listPatientsDirectory({});
    const rowOf = (rows: typeof page.rows, id: string) => rows.find((r) => r.id === id)!;
    expect(rowOf(page.rows, lapsedPatient).upcomingAt).toBeNull();
    expect(rowOf(page.rows, livePatient).upcomingAt?.getTime()).toBe(liveAtDate.getTime());

    const byUpcoming = await listPatientsDirectory({ sort: "upcoming.asc" });
    const ids = byUpcoming.rows.map((r) => r.id);
    expect(ids.indexOf(livePatient)).toBeLessThan(ids.indexOf(lapsedPatient));
    expect(rowOf(byUpcoming.rows, lapsedPatient).upcomingAt).toBeNull();
  });

  it("[CF4-ZF1-6s] ⌘K: la vencida no sale como turno; la vigente del mismo paciente sí", async () => {
    const patientId = await addPatient(db, T, { firstName: "Busqueda", lastName: "Zfunoxyz" });
    const hold = await publicHold({ patientId, at: new Date(Date.now() + DAY), ago: LAPSED_AGO, charge: null });
    const live = await db.booking.create({
      data: {
        tenantId: T.tenantId,
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        patientId,
        scheduledFor: new Date(Date.now() + 2 * DAY),
        durationMin: 45,
        status: "CONFIRMED",
        idempotencyKey: randomUUID(),
      },
      select: { id: true },
    });
    const hits = (await globalSearch("Zfunoxyz")).filter((h) => h.category === "booking").map((h) => h.id);
    expect(hits).toContain(`booking:${live.id}`);
    expect(hits).not.toContain(`booking:${hold.id}`);
  });
});
