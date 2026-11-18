/**
 * CF6a · CZP-PLAN (C-CZP4 de `wip-20/cf6-design-a.md` §A.3; default D-CF6-A7 de §A.6): el plan NUEVO rechaza a
 * cualquier paciente archivado, con dos copys.
 *
 * Por qué: el trigger de M33b ("Booking_reject_import_undone") solo frena TURNOS. Un plan sin turnos (todas las filas
 * en «sin turno», o fechas pasadas) para un «Import deshecho» pasaba entero: programa + sesiones colgando de una ficha
 * que Pacientes no muestra. Y un archivado a mano (D-CF6-A7) tampoco se miraba. Ahora `createPlanInTx` toma el lock de
 * estructura del paciente con `lockPlanPatientReadingArchive` (lib/plan-lock.ts): el advisory de `lockPlanPatient` y,
 * desde CF6d (QF-LK, ZA-2), la lectura del archivo en una SEGUNDA sentencia `FOR KEY SHARE` (+1 en el alta, 36 → 37
 * con 20 filas, dentro del techo de 60). En CF6a iban juntas con `FOR SHARE`, que abría dos ciclos 40P01
 * (tests/integration/cf6d-lk.test.ts).
 *
 *   [CF6-CZP-PLAN1]  Plan SIN turnos para un «Import deshecho» → rechazo con el copy de la importación; 0 planes,
 *                    0 sesiones, 0 turnos.
 *   [CF6-CZP-PLAN2]  Lo mismo para un archivado a mano, con el otro copy.
 *   [CF6-CZP-PLAN3]  `createPlanFromDiagnosis` responde igual (los dos copys) y no deja caso ni diagnóstico.
 *   [CF6-CZP-PLAN4]  Un paciente vivo crea el plan con turnos dentro de las 60 sentencias; la primitiva sola son DOS
 *                    sentencias (advisory y lectura; CF6d QF-LK) y deja tomado el advisory de `planPatientLockKey`.
 *   [CF6-CZP-PLAN5]  (extra de la sesión) Carrera con el archivado a mano, que toma el MISMO advisory antes del UPDATE
 *                    (`applyPatientArchivePlansInTx`, lib/patients.ts): el alta espera y, al soltarse, ve el archivo.
 *                    Con `FOR KEY SHARE` en la MISMA sentencia que el advisory daba `null` (snapshot de antes del
 *                    commit; CZP-PLAN-H1). Desde CF6d la lectura es otra sentencia, con snapshot posterior al advisory:
 *                    lo ve con `FOR KEY SHARE` (comentario en lib/plan-lock.ts).
 *   [CF6-CZP-PLAN6]  (extra de la sesión) Carrera con el tramo del «Deshacer importación», que tiene la ficha
 *                    `FOR UPDATE` sin tomar el advisory (C-IMP5): el alta espera la fila y, al soltarse, ve `import_undo`.
 *
 * Contra la base real con el `getActor()` real. Corre en los 3 roles (`test:integration`, `:owner`, `:service`): el
 * rechazo sale de la lectura con `"tenantId"` a mano, no de RLS. Las actions comitean (tenant efímero).
 */
import { vi, describe, it, expect, beforeAll, afterAll } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { createPlan, previewPlan } from "@/lib/plans";
import { createPlanFromDiagnosis } from "@/lib/diagnosis";
import type { PlanCreateInput, PlanPreview, PlanRowResolution } from "@/lib/plans-types";
import { lockPlanPatientReadingArchive, planPatientLockKey } from "@/lib/plan-lock";
import { runWithRls } from "@/lib/rls";
import { addPatient, createEphemeralTenant, ownerClient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";
import { measure } from "@/tests/helpers/query-counter";
import { countAdvisoryWaiters } from "@/tests/helpers/advisory-wait";

const RUN = process.env.INTEGRATION === "1";

/** Los copys del contrato C-CZP4, literales. */
const COPY_IMPORT_UNDONE = "Ese paciente está en Archivados (importación deshecha). Restauralo antes de armarle un plan.";
const COPY_ARCHIVED = "Ese paciente está archivado. Restauralo antes de armarle un plan.";
/** Techo del alta (tests/perf/plans.perf.test.ts `BUDGET.createPlanInTx`; C-CZP4: «sigue en 60»; medido 37 desde CF6d). */
const CREATE_PLAN_BUDGET = 60;

const LUN_JUE_10 = {
  v: 1 as const,
  frequency: "weekly" as const,
  slots: [
    { dow: 1 as const, startMin: 600 },
    { dow: 4 as const, startMin: 600 },
  ],
};

function acceptDefaults(p: PlanPreview): PlanRowResolution[] {
  return p.rows.map((r) => {
    switch (r.defaultResolution) {
      case "move":
        return { index: r.index, kind: "move", at: r.suggestion };
      case "adopt":
        return { index: r.index, kind: "adopt", bookingId: r.flags.duplicate!.bookingId, expectedUpdatedAt: r.flags.duplicate!.updatedAt };
      default:
        return { index: r.index, kind: r.defaultResolution };
    }
  });
}

/** Promesa que se resuelve desde afuera (para sostener una tx abierta). */
function deferred<T = void>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

async function until(cond: () => Promise<boolean>, label: string, ms = 10_000): Promise<void> {
  const t0 = Date.now();
  while (!(await cond())) {
    if (Date.now() - t0 > ms) throw new Error(`timeout esperando: ${label}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe.skipIf(!RUN)("[CF6-CZP-PLAN] el plan nuevo rechaza a un paciente archivado (C-CZP4)", () => {
  let db: PrismaClient;
  let K: EphemeralTenant;
  let condSlug: string;
  let exerciseId: string;

  const base = (patientId: string, over: Partial<PlanCreateInput> = {}): PlanCreateInput => ({
    idempotencyKey: randomUUID(),
    patientId,
    discipline: "KINESIOLOGY",
    practitionerId: K.practitionerId,
    serviceId: K.serviceId,
    locationId: null,
    schedule: LUN_JUE_10,
    startDayKey: "2030-05-06",
    totalSessions: 3,
    pricing: { mode: "PER_SESSION", pricePerSessionCents: 500_000 },
    rows: [],
    stateToken: "x",
    ...over,
  });

  /** Paciente de K: vivo, archivado a mano (sin motivo) o «Import deshecho» (archivedAt + motivo). */
  async function patient(kind: "live" | "manual" | "undone"): Promise<string> {
    const id = await addPatient(db, K, { lastName: `CZP ${kind} ${uniqueSuffix()}` });
    if (kind !== "live") {
      await db.patient.update({
        where: { id },
        data: { archivedAt: new Date(), archivedByUserId: K.userId, archivedReason: kind === "undone" ? "import_undo" : null },
      });
    }
    return id;
  }

  /** Borrador SIN turnos: el preview real y todas las filas en «sin turno» (`none`). */
  async function noBookingsDraft(patientId: string): Promise<PlanCreateInput> {
    const input = base(patientId);
    const pv = await previewPlan(input);
    if (!pv.ok) throw new Error(`previewPlan: ${pv.error}`);
    expect(pv.preview.rows.every((r) => r.allowedResolutions.includes("none"))).toBe(true);
    return { ...input, stateToken: pv.preview.stateToken, rows: pv.preview.rows.map((r) => ({ index: r.index, kind: "none" as const })) };
  }

  const footprint = async (patientId: string) => {
    const [programs, sessions, bookings, cases] = await Promise.all([
      db.treatmentProgram.count({ where: { patientId } }),
      db.session.count({ where: { program: { patientId } } }),
      db.booking.count({ where: { patientId } }),
      db.clinicalCase.count({ where: { patientId } }),
    ]);
    return { programs, sessions, bookings, cases };
  };
  const NOTHING = { programs: 0, sessions: 0, bookings: 0, cases: 0 };

  beforeAll(async () => {
    db = ownerClient();
    K = await createEphemeralTenant(db, { vertical: "KINESIOLOGY", plan: "PRO" });
    condSlug = `cond-czp-${uniqueSuffix()}`;
    const cond = await db.condition.create({ data: { slug: condSlug, name: "Lumbalgia CZP", tenantId: K.tenantId } });
    const ex = await db.exercise.create({ data: { tenantId: K.tenantId, slug: `czp-ex-${uniqueSuffix()}`, name: "Activación CZP" } });
    exerciseId = ex.id;
    await db.conditionExerciseLink.create({ data: { conditionId: cond.id, exerciseId: ex.id, relation: "DIRECT", phase: "ACTIVATION" } });
    asUser(K.userId);
  }, 60_000);

  afterAll(async () => {
    await K?.cleanup();
    await db?.$disconnect();
  });

  it("[CF6-CZP-PLAN1] plan sin turnos para un «Import deshecho» → rechazo con el copy; 0 planes y 0 sesiones", async () => {
    asUser(K.userId);
    const p = await patient("undone");
    const draft = await noBookingsDraft(p);
    const res = await createPlan(draft);
    expect(res).toMatchObject({ ok: false, error: COPY_IMPORT_UNDONE });
    expect(await footprint(p)).toEqual(NOTHING);
  });

  it("[CF6-CZP-PLAN2] plan sin turnos para un archivado a mano → rechazo con el otro copy; 0 planes y 0 sesiones", async () => {
    asUser(K.userId);
    const p = await patient("manual");
    const res = await createPlan(await noBookingsDraft(p));
    expect(res).toMatchObject({ ok: false, error: COPY_ARCHIVED });
    expect(await footprint(p)).toEqual(NOTHING);
    // Con turnos también (D-CF6-A7: la agenda acepta turnos de un archivado a mano, el plan no): mismo copy, nada escrito.
    const input = base(p);
    const pv = await previewPlan(input);
    if (!pv.ok) throw new Error(`previewPlan: ${pv.error}`);
    const withBookings = await createPlan({ ...input, stateToken: pv.preview.stateToken, rows: acceptDefaults(pv.preview) });
    expect(withBookings).toMatchObject({ ok: false, error: COPY_ARCHIVED });
    expect(await footprint(p)).toEqual(NOTHING);
  });

  it("[CF6-CZP-PLAN3] createPlanFromDiagnosis responde igual (los dos copys) y no deja caso, plan ni sesiones", async () => {
    asUser(K.userId);
    for (const [kind, copy] of [
      ["undone", COPY_IMPORT_UNDONE],
      ["manual", COPY_ARCHIVED],
    ] as const) {
      const p = await patient(kind);
      const draft = await noBookingsDraft(p);
      const res = await createPlanFromDiagnosis({
        plan: { ...draft, exercises: [{ exerciseId, sets: 3, reps: 12 }] },
        diagnosis: { conditionSlug: condSlug, selection: { regions: [], symptoms: [], triggers: [], phase: null, intensity: 5 } },
      });
      expect(res, kind).toMatchObject({ ok: false, error: copy });
      expect(await footprint(p), kind).toEqual(NOTHING);
    }
  });

  it("[CF6-CZP-PLAN4] paciente vivo: el plan con turnos sale dentro de las 60 sentencias; la primitiva son 2 sentencias y toma el advisory", async () => {
    asUser(K.userId);
    const p = await patient("live");
    const input = base(p, { totalSessions: 20, startDayKey: "2030-06-03" });
    const pv = await previewPlan(input);
    if (!pv.ok) throw new Error(`previewPlan: ${pv.error}`);
    const { result, m } = await measure(() => createPlan({ ...input, stateToken: pv.preview.stateToken, rows: acceptDefaults(pv.preview) }));
    expect(result).toMatchObject({ ok: true, idempotent: false });
    expect(m.statements).toBeLessThanOrEqual(CREATE_PLAN_BUDGET);
    expect(m.transactions).toBe(1);
    expect(await db.session.count({ where: { program: { patientId: p } } })).toBe(20);
    expect(await db.booking.count({ where: { patientId: p, status: { not: "CANCELLED" } } })).toBe(20);

    // La primitiva sola: DOS sentencias (CF6d QF-LK: el advisory y después la lectura `FOR KEY SHARE`, para que su snapshot
    // sea posterior al lock) y el veredicto por paciente.
    const one = await measure(() => runWithRls(K.tenantId, (tx) => lockPlanPatientReadingArchive(tx, { tenantId: K.tenantId, patientId: p })));
    expect(one.result).toBeNull();
    expect(one.m.statements).toBe(2);
    const undone = await patient("undone");
    const manual = await patient("manual");
    const verdicts = await runWithRls(K.tenantId, async (tx) => [
      await lockPlanPatientReadingArchive(tx, { tenantId: K.tenantId, patientId: undone }),
      await lockPlanPatientReadingArchive(tx, { tenantId: K.tenantId, patientId: manual }),
      // Ficha de otro consultorio / inexistente: null (el `where tenantId` a mano; la valida `assertPlanManageInTx`).
      await lockPlanPatientReadingArchive(tx, { tenantId: K.tenantId, patientId: `no-existe-${uniqueSuffix()}` }),
    ]);
    expect(verdicts).toEqual(["import-undone", "archived", null]);

    // El advisory queda tomado hasta el fin de la tx: otra tx que pide la misma clave espera.
    const key = planPatientLockKey({ tenantId: K.tenantId, patientId: p });
    const held = deferred();
    const release = deferred();
    const holder = runWithRls(K.tenantId, async (tx) => {
      await lockPlanPatientReadingArchive(tx, { tenantId: K.tenantId, patientId: p });
      held.resolve();
      await release.promise;
    });
    await held.promise;
    const waiter = db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
    });
    await until(async () => (await countAdvisoryWaiters(db, key)) === 1, "waiter del advisory de plan-patient");
    release.resolve();
    await Promise.all([holder, waiter]);
  });

  it("[CF6-CZP-PLAN5] carrera con el archivado a mano (mismo advisory antes del UPDATE): el alta espera y ve el archivo", async () => {
    const p = await patient("live");
    const key = planPatientLockKey({ tenantId: K.tenantId, patientId: p });
    const archived = deferred();
    const commit = deferred();
    // El molde de `archivePatient` (lib/patients.ts:216): `lockPlanPatient` primero y después el UPDATE de la ficha.
    const archiver = db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
        await tx.patient.update({ where: { id: p }, data: { archivedAt: new Date(), archivedByUserId: K.userId } });
        archived.resolve();
        await commit.promise;
      },
      { timeout: 20_000 }
    );
    await archived.promise;
    const reader = runWithRls(K.tenantId, (tx) => lockPlanPatientReadingArchive(tx, { tenantId: K.tenantId, patientId: p }));
    await until(async () => (await countAdvisoryWaiters(db, key)) === 1, "el alta esperando el advisory del archivado");
    commit.resolve();
    await archiver;
    expect(await reader).toBe("archived");
  });

  it("[CF6-CZP-PLAN6] carrera con el «Deshacer importación» (ficha FOR UPDATE, sin advisory): el alta espera la fila y ve import_undo", async () => {
    const p = await patient("live");
    const locked = deferred<number>();
    const commit = deferred();
    // El molde del tramo (lib/patient-import-undo-internal.ts:331): `FOR UPDATE OF p` y después el UPDATE con el motivo.
    const undo = db.$transaction(
      async (tx) => {
        const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        await tx.$queryRaw`SELECT id FROM "Patient" WHERE id = ${p} FOR UPDATE`;
        await tx.patient.update({ where: { id: p }, data: { archivedAt: new Date(), archivedReason: "import_undo" } });
        locked.resolve(pid);
        await commit.promise;
      },
      { timeout: 20_000 }
    );
    const undoPid = await locked.promise;
    const reader = runWithRls(K.tenantId, (tx) => lockPlanPatientReadingArchive(tx, { tenantId: K.tenantId, patientId: p }));
    await until(async () => {
      const [{ n }] = await db.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity WHERE ${undoPid}::int = ANY (pg_blocking_pids(pid))`;
      return n === 1;
    }, "el alta bloqueada por la ficha del deshacer");
    commit.resolve();
    await undo;
    expect(await reader).toBe("import-undone");
  });
});
