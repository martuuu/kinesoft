/**
 * CF5-D · Inicio (dashboard): scope de quien no atiende, «Próximos» con el reloj real, `nearingDischarge` y saludo.
 * Diseño: `wip-20/cf5-design-ux.md` §3 y decisiones 1, 2, 3 y 10 de §8 (aprobadas por Martin el 10-nov).
 *
 *   [CF5-D6] La Secretaria, Facturación y el Titular que no atiende veían CEROS en Inicio: `countsScopeTokenFor`
 *            les daba el token «propio» y, sin profesional, `bookingScopeWhere` armaba una condición imposible
 *            (`lib/dashboard.ts`, antes de CF5). Ahora ven los números de TODO el consultorio (decisión 2); los
 *            post-filtros clínicos por actor no cambian (la Secretaria sigue sin diagnóstico ni OS/copago). El
 *            profesional sin vista compartida, igual que antes (control). Los KPIs de planes y el recordatorio
 *            solo con `plans.manage` (`seesPlans`).
 *   [CF5-D5] «Próximos turnos» y el próximo turno de «Recientes» tenían el piso en las 12:00 AR del día: antes del
 *            mediodía un turno de las 10:00 no aparecía, y después del mediodía aparecía uno que ya pasó. Ahora el
 *            piso es el reloj real. Con los turnos a ±30 min del momento del test, el código viejo falla salvo entre
 *            las 11:30 y las 12:30 AR.
 *   [CF5-D7] `nearingDischarge` contaba cualquier plan activo con una sesión cerrada; el recordatorio dice «terminan
 *            su plan esta semana». Ahora = plan activo vivo con una sesión viva esta semana (lunes→domingo AR) y
 *            ninguna viva desde el lunes que viene (decisión 10).
 *   [CF5-D4] El saludo usa `Practitioner.honorific` (Klga., Dr., …); sin cargarlo, «Lic.» solo para quien atiende en
 *            Kine; la Secretaria y el Titular que no atiende van sin honorífico (decisión 3).
 *
 * Símbolos REALES (`getDashboardData`, `getSessionsChart`) contra Postgres; con `kinesoft_app`, owner y service.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { randomUUID } from "node:crypto";
import type { BookingStatus, PrismaClient } from "@prisma/client";
import { getDashboardData, getSessionsChart } from "@/lib/dashboard";
import { localToARIso, toARDateKey, toARDow } from "@/lib/datetime-ar";
import { asUser, asAnonymous } from "@/tests/helpers/actor";
import { addPlanSession } from "@/tests/helpers/plan-factory";
import {
  ownerClient,
  createEphemeralTenant,
  addPatient,
  addPractitioner,
  addStaff,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const DAY = 86_400_000;
const MIN = 60_000;

const done = (bars: { c: number }[]) => bars.reduce((s, b) => s + b.c, 0);
const missed = (bars: { a: number }[]) => bars.reduce((s, b) => s + b.a, 0);

/** Lunes 00:00 AR de la semana de `now` (la misma cuenta que usa el loader, hecha acá a mano: AR no tiene DST). */
function arWeekStart(now: Date): Date {
  const today = new Date(localToARIso(`${toARDateKey(now)}T00:00:00`));
  return new Date(today.getTime() - ((toARDow(today) + 6) % 7) * DAY);
}

describe.skipIf(!RUN)("[CF5-D] Inicio: scope, próximos con reloj real, cerca del alta, saludo", () => {
  let db: PrismaClient;
  /** Consultorio con Titular que NO atiende, dos profesionales y la Secretaria. */
  let N: EphemeralTenant;
  let kineA: { userId: string; practitionerId: string };
  let kineB: { userId: string; practitionerId: string };
  let secretaria: string;
  let billing: string;
  let patientA: string;
  let patientB: string;
  /** Turnos sembrados: para afirmar «hoy» con la fecha AR real del momento del test, sin depender de la hora. */
  const seeded: { practitionerId: string; scheduledFor: Date; status: BookingStatus; id: string }[] = [];
  let pastHalfHour: string;
  let nextHalfHour: string;

  async function booking(practitionerId: string, patientId: string, scheduledFor: Date, status: BookingStatus) {
    const b = await db.booking.create({
      data: {
        tenantId: N.tenantId,
        patientId,
        practitionerId,
        serviceId: N.serviceId,
        scheduledFor,
        durationMin: 45,
        status,
        idempotencyKey: randomUUID(),
      },
      select: { id: true },
    });
    seeded.push({ practitionerId, scheduledFor, status, id: b.id });
    return b.id;
  }

  beforeAll(async () => {
    db = ownerClient();
    N = await createEphemeralTenant(db, { vertical: "KINESIOLOGY", plan: "PRO" });
    // Titular que no atiende (decisión 2): misma membresía OWNER, `clinical = false`.
    await db.membership.updateMany({ where: { tenantId: N.tenantId, userId: N.userId }, data: { clinical: false } });
    kineA = await addPractitioner(db, N, "PRACTITIONER");
    kineB = await addPractitioner(db, N, "PRACTITIONER");
    await db.practitioner.update({ where: { id: kineA.practitionerId }, data: { honorific: "KLGA" } });
    secretaria = (await addStaff(db, N, "ASSISTANT")).userId;
    billing = (await addStaff(db, N, "BILLING")).userId;
    patientA = await addPatient(db, N, { firstName: "Ana", lastName: "DeA", assignedPractitionerId: kineA.practitionerId });
    patientB = await addPatient(db, N, { firstName: "Beto", lastName: "DeB", assignedPractitionerId: kineB.practitionerId });
    await addPatient(db, N, { firstName: "Sin", lastName: "Asignar", assignedPractitionerId: null });

    const now = Date.now();
    // Un CONFIRMED «ahora» por profesional: siempre es hoy y esta semana, y al leer ya pasó (= realizado, decisión 1).
    await booking(kineA.practitionerId, patientA, new Date(now), "CONFIRMED");
    await booking(kineB.practitionerId, patientB, new Date(now), "CONFIRMED");
    // ±30 min (CF5-D5) y futuros para «Próximos».
    pastHalfHour = await booking(kineA.practitionerId, patientA, new Date(now - 30 * MIN), "CONFIRMED");
    nextHalfHour = await booking(kineA.practitionerId, patientA, new Date(now + 30 * MIN), "CONFIRMED");
    await booking(kineB.practitionerId, patientB, new Date(now + 2 * 3_600_000), "CONFIRMED");

    // Plan vivo de A con diagnóstico (para «Recientes» y para afirmar que la Secretaria no lo ve).
    const cond = await db.condition.create({ data: { slug: `cf5d-${randomUUID()}`, name: "Lumbalgia CF5-D", tenantId: N.tenantId } });
    const c = await db.clinicalCase.create({
      data: {
        tenantId: N.tenantId,
        authorId: kineA.practitionerId,
        patientId: patientA,
        selectedZones: [],
        refinements: {},
        diagnoses: { create: [{ conditionId: cond.id, matchScore: 0.9, rank: 1 }] },
      },
    });
    const p = await db.treatmentProgram.create({
      data: {
        tenantId: N.tenantId,
        patientId: patientA,
        caseId: c.id,
        title: "Plan CF5-D título",
        totalSessions: 2,
        startDate: new Date(now - 10 * DAY),
        status: "ACTIVE",
      },
    });
    const s = await addPlanSession(db, p.id, { index: 1, practitionerId: kineA.practitionerId, scheduledFor: new Date(now - DAY) });
    await db.session.update({ where: { id: s }, data: { completedAt: new Date(now - DAY) } });
  });

  afterEach(() => asAnonymous());

  afterAll(async () => {
    await N?.cleanup();
    await db?.$disconnect();
  });

  const todayOf = (pid?: string) =>
    seeded.filter(
      (b) => (!pid || b.practitionerId === pid) && b.status !== "CANCELLED" && toARDateKey(b.scheduledFor) === toARDateKey(new Date())
    ).length;

  it("[CF5-D6] control: cada profesional (sin vista compartida) ve solo lo suyo, igual que antes", async () => {
    asUser(kineA.userId);
    const a = await getDashboardData();
    expect(a.todayCount).toBe(todayOf(kineA.practitionerId));
    expect(a.todayCount).toBeGreaterThanOrEqual(1);
    // Propios + sin asignar.
    expect(a.pinned.newPatientsMonth).toBe(2);
    expect(a.seesPlans).toBe(true);
    expect(a.pinned.activePrograms).toBe(1);
    // [CF5-ZF3-8] números propios → «Hoy tenés N …».
    expect(a.countsScope).toBe("own");
    asUser(kineB.userId);
    const b = await getDashboardData();
    expect(b.todayCount).toBe(todayOf(kineB.practitionerId));
    expect(b.next.every((n) => n.name === "Beto DeB")).toBe(true);
  });

  it("[CF5-D6] Secretaria, Facturación y Titular que no atiende: números de todo el consultorio", async () => {
    asUser(kineA.userId);
    const a = await getDashboardData();
    asUser(kineB.userId);
    const b = await getDashboardData();
    for (const [label, userId] of [
      ["Secretaria", secretaria],
      ["Facturación", billing],
      ["Titular que no atiende", N.userId],
    ] as const) {
      asUser(userId);
      const d = await getDashboardData();
      // Antes: 0 en todo (condición imposible sin profesional).
      expect(d.todayCount, label).toBe(todayOf());
      expect(d.todayCount, label).toBe(a.todayCount + b.todayCount);
      expect(done(d.weeklyBars), label).toBe(done(a.weeklyBars) + done(b.weeklyBars));
      expect(done(d.weeklyBars), label).toBeGreaterThanOrEqual(2);
      expect(missed(d.weeklyBars), label).toBe(0);
      expect(d.pinned.weekSessions, label).toBe(done(d.weeklyBars));
      expect(d.pinned.adherencePct, label).toBe(100);
      expect(d.pinned.newPatientsMonth, label).toBe(3);
      // Decisión 2: los KPIs de planes solo con `plans.manage` (ninguno de los tres lo tiene); ni el número viaja.
      expect(d.seesPlans, label).toBe(false);
      expect(d.pinned.activePrograms, label).toBe(0);
      expect(d.pinned.nearingDischarge, label).toBe(0);
      // [CF5-ZF3-11] «Pacientes con plan en curso» también es de planes (decisión: ocultar): viaja en 0.
      expect(d.pinned.activePatients, label).toBe(0);
      // [CF5-ZF3-8] números de todo el consultorio → «Hoy hay N …».
      expect(d.countsScope, label).toBe("all");
      // El gráfico por rango, el mismo universo que la carga inicial (antes también en 0).
      const week = await getSessionsChart("week");
      expect(week, label).toEqual(d.weeklyBars.map((x) => ({ label: x.d, done: x.c, missed: x.a })));
    }
  });

  it("[CF5-D6] los post-filtros clínicos por actor siguen: la Secretaria no ve diagnóstico ni OS/copago", async () => {
    asUser(secretaria);
    const d = await getDashboardData();
    const row = d.recent.find((r) => r.id === patientA);
    expect(row).toMatchObject({ access: "basic", cond: "", sessionsDone: 0, sessionsTotal: 0, nextBookingId: null });
    expect(JSON.stringify(d)).not.toContain("Lumbalgia CF5-D");
    expect(JSON.stringify(d)).not.toContain("Plan CF5-D título");
    // «Próximos» de todo el consultorio, con el nombre y solo el servicio (sin OS ni copago).
    expect(d.next.length).toBeGreaterThanOrEqual(2);
    expect(d.next.every((n) => n.tag === "Consulta")).toBe(true);
    // Control: el profesional dueño del paciente sí ve el diagnóstico.
    asUser(kineA.userId);
    expect((await getDashboardData()).recent.find((r) => r.id === patientA)).toMatchObject({ access: "full", cond: "Lumbalgia CF5-D" });
  });

  it("[CF5-D5] «Próximos turnos» y el próximo de «Recientes» arrancan en el reloj real, no a las 12:00", async () => {
    asUser(kineA.userId);
    const d = await getDashboardData();
    const ids = d.next.map((n) => n.id);
    expect(ids).toContain(nextHalfHour);
    expect(ids).not.toContain(pastHalfHour);
    // [CF5-ZF3-7] la hora lleva el día cuando no es hoy (AR): «HH:MM», «Mañana HH:MM» o «jue 12/11 HH:MM».
    for (const n of d.next) expect(n.time).toMatch(/^(\d\d:\d\d|Mañana \d\d:\d\d|(lun|mar|mié|jue|vie|sáb|dom) \d\d\/\d\d \d\d:\d\d)$/);
    const row = d.recent.find((r) => r.id === patientA);
    expect(row?.nextBookingId).toBe(nextHalfHour);
  });

  it("[CF5-D4] saludo: honorífico cargado, «Lic.» de respaldo solo para quien atiende en Kine, nada para el resto", async () => {
    asUser(kineA.userId);
    expect((await getDashboardData()).greetingHonorific).toBe("Klga.");
    asUser(kineB.userId);
    expect((await getDashboardData()).greetingHonorific).toBe("Lic.");
    for (const u of [secretaria, N.userId]) {
      asUser(u);
      const d = await getDashboardData();
      expect(d.greetingHonorific).toBeNull();
    }
    asUser(secretaria);
    expect((await getDashboardData()).greetingName).toBe("Staff");
  });
});

describe.skipIf(!RUN)("[CF5-D7] nearingDischarge = la última sesión viva del plan es esta semana", () => {
  let db: PrismaClient;
  let K: EphemeralTenant;

  async function planWith(
    o: { status?: "ACTIVE" | "COMPLETED"; archived?: boolean },
    sessions: { at: Date; completed?: boolean; archived?: boolean }[]
  ) {
    const patientId = await addPatient(db, K);
    const p = await db.treatmentProgram.create({
      data: {
        tenantId: K.tenantId,
        patientId,
        title: "Plan D7",
        totalSessions: sessions.length,
        startDate: new Date(Date.now() - 20 * DAY),
        status: o.status ?? "ACTIVE",
        archivedAt: o.archived ? new Date() : null,
      },
    });
    for (const [i, s] of sessions.entries()) {
      const id = await addPlanSession(db, p.id, {
        index: i + 1,
        practitionerId: K.practitionerId,
        scheduledFor: s.at,
        archivedAt: s.archived ? new Date() : null,
      });
      if (s.completed) await db.session.update({ where: { id }, data: { completedAt: s.at } });
    }
  }

  beforeAll(async () => {
    db = ownerClient();
    K = await createEphemeralTenant(db, { vertical: "KINESIOLOGY" });
    const weekStart = arWeekStart(new Date());
    const thisWeek = new Date(weekStart.getTime() + 3_600_000); // lunes 01:00 AR
    const lastWeek = new Date(weekStart.getTime() - 3 * DAY);
    const nextWeek = new Date(weekStart.getTime() + 8 * DAY);
    // Cuentan (2):
    await planWith({}, [{ at: lastWeek, completed: true }, { at: thisWeek }]); // termina esta semana
    await planWith({}, [{ at: thisWeek }, { at: nextWeek, archived: true }]); // la de la semana que viene está archivada
    // No cuentan:
    await planWith({}, [{ at: thisWeek }, { at: nextWeek }]); // sigue la semana que viene
    await planWith({}, [{ at: lastWeek, completed: true }]); // antes contaba (tenía una cerrada); terminó la semana pasada
    await planWith({ archived: true }, [{ at: thisWeek }]); // plan archivado
    await planWith({ status: "COMPLETED" }, [{ at: thisWeek }]); // plan no activo
    await planWith({}, [{ at: thisWeek, archived: true }]); // la única sesión de esta semana está archivada
  });

  afterAll(async () => {
    asAnonymous();
    await K?.cleanup();
    await db?.$disconnect();
  });

  it("[CF5-D7] cuenta solo los planes cuya última sesión viva es esta semana", async () => {
    asUser(K.userId);
    const d = await getDashboardData();
    expect(d.pinned.nearingDischarge).toBe(2);
    // Activos vivos: los 5 primeros (el archivado y el COMPLETED no).
    expect(d.pinned.activePrograms).toBe(5);
    expect(d.seesPlans).toBe(true);
  });
});
