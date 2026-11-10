/**
 * S14 · Dashboard sobre Planes (`lib/dashboard.ts`, ES2b P2.0).
 *
 *   - `[P2-S14] dashboard muestra s.index crudo`: "Pacientes recientes" mostraba
 *     `Session.index` / `totalSessions`; con sesiones archivadas (index fijo,
 *     M13) eso da "2 / 3" donde el chip de la agenda dice "1/2". Ahora: ordinal
 *     por fecha entre las vivas / sesiones vivas (C13b).
 *   - `liveProgramWhere`: un plan archivado no cuenta como activo ni aparece
 *     en recientes.
 *   - Título y condición vacíos sin `clinical.read` (la Secretaria).
 *   - Enmiendas EV0 (literal): "sin `planes`, `getDashboardData` no consulta
 *     planes/sesiones y devuelve 0" y "`getSessionsChart` sin `sesiones`
 *     devuelve 0 sin consultar". El "no consulta" se mide con el contador de
 *     queries (`tests/helpers/query-counter.ts`), no se supone: el tenant
 *     General TIENE un plan y un turno sembrados por insert directo, así que
 *     si el gate faltara los números no darían 0 (anti-falso-verde).
 *   - EV1-A: el gate de `getSessionsChart` se SACA (contradecía la carga
 *     inicial, que siempre contó turnos): en General el gráfico es "Turnos" y
 *     por rango devuelve lo mismo que `weeklyBars`. "Pacientes activos" (0 sin
 *     planes) pasa a ser "Pacientes atendidos": distintos con turno COMPLETED
 *     en los últimos 30 días. Y el gráfico por rango respeta el scope del
 *     profesional, como la carga inicial.
 *
 * Corre con `kinesoft_app` y con el owner BYPASSRLS.
 */
import { vi, describe, it, expect, beforeAll, afterAll } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { getDashboardData, getSessionsChart } from "@/lib/dashboard";
import { measure, type QueryEvent } from "@/tests/helpers/query-counter";
import {
  ownerClient,
  createEphemeralTenant,
  addPatient,
  addPractitioner,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { addPlanSession } from "@/tests/helpers/plan-factory";
import { asUser, asAnonymous } from "@/tests/helpers/actor";
import { arIsoWeekKey } from "@/lib/datetime-ar";

const RUN = process.env.INTEGRATION === "1";
const DAY = 86_400_000;

/** Todas las sentencias que registró el contador en la última `measure`. */
function recorded(): QueryEvent[] {
  return (globalThis as unknown as { __kineQueryRecorder: { events: QueryEvent[] } }).__kineQueryRecorder.events;
}
const touches = (table: string) => recorded().filter((e) => e.query.includes(`"${table}"`));

describe.skipIf(!RUN)("S14 · dashboard sobre Planes", () => {
  let db: PrismaClient;
  let K: EphemeralTenant;
  let G: EphemeralTenant;
  let assistantUserId: string;
  let ownPractitionerUserId: string;
  let patientId: string;
  let archivedPatientId: string;

  /** Un plan con N sesiones; `done` = index de la sesión cerrada (la "reciente"). */
  async function plan(
    t: EphemeralTenant,
    o: { patientId: string; title: string; archived?: boolean; completedAt: Date }
  ): Promise<{ programId: string; sessionIds: string[] }> {
    const p = await db.treatmentProgram.create({
      data: {
        tenantId: t.tenantId,
        patientId: o.patientId,
        title: o.title,
        totalSessions: 3,
        startDate: new Date(Date.now() - 10 * DAY),
        status: "ACTIVE",
        archivedAt: o.archived ? new Date() : null,
      },
    });
    const ids: string[] = [];
    for (const index of [1, 2, 3]) {
      ids.push(
        await addPlanSession(db, p.id, {
          index,
          practitionerId: t.practitionerId,
          scheduledFor: new Date(Date.now() - (5 - index) * DAY),
        })
      );
    }
    // index 1 archivada; index 2 cerrada (la reciente); index 3 pendiente.
    await db.session.update({ where: { id: ids[0] }, data: { archivedAt: new Date() } });
    await db.session.update({ where: { id: ids[1] }, data: { completedAt: o.completedAt } });
    return { programId: p.id, sessionIds: ids };
  }

  beforeAll(async () => {
    db = ownerClient();
    K = await createEphemeralTenant(db, { vertical: "KINESIOLOGY", plan: "FREE" });
    G = await createEphemeralTenant(db, { vertical: "GENERAL", plan: "PRO", publicBookingEnabled: false });
    assistantUserId = (await addPractitioner(db, K, "ASSISTANT")).userId;
    // PRACTITIONER sin `sharedPatientView`: ve solo sus turnos (no "ver todo").
    ownPractitionerUserId = (await addPractitioner(db, K, "PRACTITIONER")).userId;

    patientId = await addPatient(db, K, { firstName: "Reciente", lastName: "Ordinal" });
    await plan(K, { patientId, title: "Cervicalgia S14", completedAt: new Date(Date.now() - DAY) });
    // Plan ARCHIVADO (aunque diga ACTIVE): no cuenta ni aparece, aunque su sesión sea la más reciente.
    archivedPatientId = await addPatient(db, K, { firstName: "Archivado", lastName: "Plan" });
    await plan(K, { patientId: archivedPatientId, title: "Archivado S14", archived: true, completedAt: new Date() });

    // General: un plan y un turno de esta semana por insert directo (datos que
    // un dashboard sin gate SÍ contaría).
    const gPatient = await addPatient(db, G);
    await plan(G, { patientId: gPatient, title: "No debería verse", completedAt: new Date() });
    await db.booking.create({
      data: {
        tenantId: G.tenantId,
        patientId: gPatient,
        practitionerId: G.practitionerId,
        serviceId: G.serviceId,
        scheduledFor: new Date(),
        durationMin: 45,
        idempotencyKey: randomUUID(),
        status: "CONFIRMED",
      },
    });
    // EV1-A · "Pacientes atendidos": gPatient con DOS turnos COMPLETED en los
    // últimos 30 días (cuenta 1: distintos) y otro paciente con uno de hace 40
    // días (fuera de la ventana). Antes de ayer: no cambia `todayCount`.
    const old = await addPatient(db, G, { firstName: "Viejo", lastName: "Atendido" });
    for (const [pid, daysAgo] of [
      [gPatient, 2],
      [gPatient, 9],
      [old, 40],
    ] as const) {
      await db.booking.create({
        data: {
          tenantId: G.tenantId,
          patientId: pid,
          practitionerId: G.practitionerId,
          serviceId: G.serviceId,
          scheduledFor: new Date(Date.now() - daysAgo * DAY),
          durationMin: 45,
          idempotencyKey: randomUUID(),
          status: "COMPLETED",
        },
      });
    }
  });

  afterAll(async () => {
    asAnonymous();
    await K?.cleanup();
    await G?.cleanup();
    await db?.$disconnect();
  });

  it("[P2-S14] dashboard muestra s.index crudo", async () => {
    asUser(K.userId);
    const d = await getDashboardData();
    const row = d.recent.find((r) => r.id === patientId);
    expect(row).toBeDefined();
    // Vivas: index 2 (cerrada) e index 3. Ordinal de la cerrada = 1 de 2 (antes: 2 / 3).
    // [PF2-a] D6: `cond` es el diagnóstico, nunca el título del plan; este plan no tiene caso → vacío (el caso con
    // diagnóstico lo cubre `pf2-dashboard-budget.test.ts`).
    expect(row).toMatchObject({ access: "full", cond: "", sessionsDone: 1, sessionsTotal: 2 });
    expect(JSON.stringify(row)).not.toContain("Cervicalgia S14");
  });

  it("liveProgramWhere: el plan archivado no cuenta como activo ni aparece en recientes", async () => {
    asUser(K.userId);
    const d = await getDashboardData();
    expect(d.recent.some((r) => r.id === archivedPatientId)).toBe(false);
    expect(d.pinned.activePrograms).toBe(1);
    expect(d.pinned.activePatients).toBe(1);
    // CF5-D (decisión 10): «cerca del alta» = la última sesión viva del plan es esta semana (antes: cualquier plan
    // activo con una sesión cerrada, y este daba 1 siempre). La última viva es la de index 3 (hace 2 días): cuenta solo
    // si cae en la semana AR de hoy. El caso completo (semana que viene, archivadas, plan no activo) está en
    // `cf5-d-dashboard.test.ts` [CF5-D7].
    const lastLive = new Date(Date.now() - 2 * DAY);
    expect(d.pinned.nearingDischarge).toBe(arIsoWeekKey(lastLive) === arIsoWeekKey(new Date()) ? 1 : 0);
  });

  it("la Secretaria (sin clinical.read) ve la fila sin condición ni progreso", async () => {
    asUser(assistantUserId);
    const d = await getDashboardData();
    const row = d.recent.find((r) => r.id === patientId);
    expect(row).toMatchObject({ access: "basic", cond: "", sessionsDone: 0, sessionsTotal: 0, nextBookingId: null });
    expect(JSON.stringify(d.recent)).not.toContain("Cervicalgia S14");
  });

  it("GENERAL (sin `planes`): getDashboardData no consulta planes/sesiones y devuelve 0", async () => {
    asUser(G.userId);
    const { result: d } = await measure(() => getDashboardData());
    // [EV1-A] activePatients = "Pacientes atendidos" (turnos COMPLETED en 30 días, distintos): 1, no 0.
    expect(d.pinned).toMatchObject({ activePatients: 1, activePrograms: 0, nearingDischarge: 0 });
    expect(d.recent).toEqual([]);
    expect(touches("TreatmentProgram")).toEqual([]);
    expect(touches("Session")).toEqual([]);
    // Lo que no es de planes sigue: el turno de hoy cuenta.
    expect(d.todayCount).toBe(1);
  });

  it("[EV1-A] GENERAL: getSessionsChart cuenta turnos por rango, igual que la carga inicial", async () => {
    asUser(G.userId);
    const d = await getDashboardData();
    const initial = d.weeklyBars.map((b) => ({ label: b.d, done: b.c, missed: b.a }));
    // Anti-falso-verde: la carga inicial TIENE turnos (el de hoy, CONFIRMED).
    expect(initial.reduce((a, b) => a + b.done, 0)).toBeGreaterThanOrEqual(1);

    const { result: week } = await measure(() => getSessionsChart("week"));
    expect(touches("Booking").length).toBeGreaterThan(0);
    expect(week).toEqual(initial);

    // Mes y 3 meses contienen hoy: el turno de hoy cuenta en los dos. 3 meses
    // contiene al mes, así que nunca cuenta menos.
    const month = await getSessionsChart("month");
    const threeM = await getSessionsChart("3m");
    const done = (bars: { done: number }[]) => bars.reduce((a, b) => a + b.done, 0);
    expect(done(month)).toBeGreaterThanOrEqual(1);
    expect(done(threeM)).toBeGreaterThanOrEqual(done(month));
    // Los 3 COMPLETED (2, 9 y 40 días) + el de hoy caen dentro de los 3 meses.
    expect(done(threeM)).toBe(4);
  });

  it("control: con `sesiones`, getSessionsChart sí cuenta (el gate no apaga todo)", async () => {
    asUser(K.userId);
    await db.booking.create({
      data: {
        tenantId: K.tenantId,
        patientId,
        practitionerId: K.practitionerId,
        serviceId: K.serviceId,
        scheduledFor: new Date(),
        durationMin: 45,
        idempotencyKey: randomUUID(),
        status: "CONFIRMED",
      },
    });
    const bars = await getSessionsChart("week");
    expect(bars.reduce((a, b) => a + b.done, 0)).toBe(1);
  });

  it("[EV1-A] el gráfico por rango respeta el scope del profesional (como la carga inicial)", async () => {
    // El turno de esta semana de K es de `K.practitionerId`, no de este profesional.
    asUser(ownPractitionerUserId);
    const d = await getDashboardData();
    const initial = d.weeklyBars.map((b) => ({ label: b.d, done: b.c, missed: b.a }));
    const week = await getSessionsChart("week");
    expect(week).toEqual(initial);
    expect(week.reduce((a, b) => a + b.done, 0)).toBe(0);
    // Control: el OWNER sí lo ve (la diferencia es el scope, no la falta de datos).
    asUser(K.userId);
    expect((await getSessionsChart("week")).reduce((a, b) => a + b.done, 0)).toBe(1);
  });
});
