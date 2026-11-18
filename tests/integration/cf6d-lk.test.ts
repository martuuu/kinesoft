/**
 * CF6d · QF-LK (§37.2 ZA-2 de CF6a, «redoblar esfuerzo»): el lock de la ficha que toma el alta de un plan
 * (`lockPlanPatientReadingArchive`, lib/plan-lock.ts) contra los dos caminos que toman claves de agenda y DESPUÉS
 * actualizan la ficha. Dos conexiones reales contra el Docker, con barreras (advisory de test y `pg_blocking_pids`),
 * sin sleeps al azar.
 *
 * El ciclo (ZA-2, deducido por lectura en CF6a y reproducido acá):
 *   alta del plan:   advisory plan-patient → fila de la ficha (FOR SHARE antes del arreglo) → claves de agenda (cupo, día)
 *   el otro camino:  claves de agenda (cupo, día, hora) → INSERT del turno → UPDATE común de la ficha (NO KEY UPDATE)
 * FOR SHARE choca con NO KEY UPDATE → el otro camino espera la fila que tiene el plan, y el plan espera la clave que
 * tiene el otro camino → 40P01. Postgres aborta al que lleva más tiempo esperando (el otro camino): `createBooking` y el
 * turnero no reintentan, así que el usuario ve el error genérico. Con FOR KEY SHARE (el arreglo) no chocan: el otro
 * camino termina y el plan sigue.
 *
 *   [CF6D-LK1]  Ciclo (1): `createPlan` ∥ `createBooking` del primer turno de una ficha importada con
 *               `autoAssignOnFirstBooking` (el trigger `Booking_import_autoassign` de M30 hace el UPDATE de la ficha
 *               después de las claves). Más la primitiva sola: un UPDATE común de la ficha no espera su lock.
 *   [CF6D-LK2]  Ciclo (2): `createPlan` ∥ turnero (`submitPublicBooking`) con consentimiento de WhatsApp sobre una ficha
 *               existente por DNI con el mismo celular (`public-booking.ts`, el `updateMany` del consentimiento).
 *   [CF6D-LK3]  Lo que motivó el FOR SHARE sigue valiendo con la primitiva partida en dos sentencias: el archivado a mano
 *               ya comiteado (toma el MISMO advisory antes del UPDATE) se ve y el plan se rechaza; el «Deshacer
 *               importación» (ficha FOR UPDATE, sin advisory, C-IMP5) sigue chocando con el KEY SHARE y se ve.
 *   [CF6D-LK4]  20 rondas de cada carrera: 0 deadlocks en `pg_stat_database` (cuenta también los que absorbe el
 *               reintento de `createPlan`) y los datos sanos (un plan con sus 2 sesiones y 2 turnos, el turno del otro
 *               camino, la ficha asignada una vez o con su consentimiento).
 *
 * Barrera de cada ronda: una tercera conexión (C) toma la clave de CUPO del primer día del plan (D0). El plan ordena sus
 * claves por (servicio, día) → espera en cupo(D0) ya con la ficha tomada y SIN ninguna clave de agenda. Recién entonces
 * corre el otro camino sobre el día D (el segundo del plan; cupo(D) y día(D) los comparten). Antes del arreglo queda
 * bloqueado por el pid del plan (fila); se suelta C enseguida y el plan pide cupo(D) → ciclo. Después del arreglo el
 * otro camino termina mientras el plan sigue esperando a C (eso se afirma: es la intercalación que antes moría).
 *
 * Corre en los 3 roles (`test:integration`, `:owner`, `:service`). Las actions comitean (tenant efímero).
 */
import { vi, describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }),
}));

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { createPlan, previewPlan } from "@/lib/plans";
import { createBooking } from "@/lib/bookings";
import { listPublicSlots, submitPublicBooking } from "@/lib/public-booking";
import type { SubmitPublicBookingInput } from "@/lib/public-booking-types";
import type { PlanCreateInput, PlanPreview, PlanRowResolution } from "@/lib/plans-types";
import type { PlanScheduleSlot } from "@/lib/availability/plan";
import { lockPlanPatientReadingArchive, planPatientLockKey } from "@/lib/plan-lock";
import { capacityLockKey } from "@/lib/booking-cap-lock";
import { runWithRls } from "@/lib/rls";
import { localToARIso, toARDateKey, toARDow } from "@/lib/datetime-ar";
import { addPatient, addService, createEphemeralTenant, ownerClient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";
import { countAdvisoryWaiters } from "@/tests/helpers/advisory-wait";

const RUN = process.env.INTEGRATION === "1";
const ROUNDS = 20;

const COPY_IMPORT_UNDONE = "Ese paciente está en Archivados (importación deshecha). Restauralo antes de armarle un plan.";
const COPY_ARCHIVED = "Ese paciente está archivado. Restauralo antes de armarle un plan.";

const digits8 = () => Math.floor(Math.random() * 1e8).toString().padStart(8, "0");
const metaId = () => String(Math.floor(1e11 + Math.random() * 9e11));
type Dow = PlanScheduleSlot["dow"];
const dowOf = (dayKey: string) => toARDow(new Date(localToARIso(`${dayKey}T12:00:00`)));

/**
 * Dos días hábiles seguidos (D0, D), martes a viernes para D, entre 8 y 30 días adelante: el turnero los ofrece (su
 * ventana, como `[WA-S8]`) y el plan los arma con un horario semanal de dos franjas (10:00 de cada uno).
 */
function twoWeekdays(): { D0: string; D: string } {
  for (let d = 8; d < 30; d++) {
    const D = toARDateKey(new Date(Date.now() + d * 86_400_000));
    const D0 = toARDateKey(new Date(Date.now() + (d - 1) * 86_400_000));
    const dow = dowOf(D);
    if (dow >= 2 && dow <= 5 && dowOf(D0) === dow - 1) return { D0, D };
  }
  throw new Error("sin dos días hábiles seguidos en la ventana");
}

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

function deferred<T = void>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

async function until(cond: () => Promise<boolean>, label: string, ms = 10_000): Promise<void> {
  const t0 = Date.now();
  while (!(await cond())) {
    if (Date.now() - t0 > ms) throw new Error(`timeout esperando: ${label}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

/** SQLSTATE de un error de Prisma (P2010 trae `meta.code`; si no, el texto). */
function sqlState(e: unknown): string | null {
  const meta = (e as { meta?: { code?: unknown } })?.meta;
  if (typeof meta?.code === "string") return meta.code;
  const m = /\b(55P03|40P01)\b/.exec(e instanceof Error ? e.message : String(e));
  return m ? m[1] : null;
}

describe.skipIf(!RUN)("[CF6D-LK] el alta del plan no hace deadlock con los caminos que actualizan la ficha (ZA-2)", () => {
  let db: PrismaClient;
  let K: EphemeralTenant;
  /** Servicio de 30' con cupo amplio: las rondas comparten días y horas sin llenarse. */
  let S: string;
  let batchId: string;
  const { D0, D } = twoWeekdays();

  const deadlocks = async () => {
    await db.$executeRaw`SELECT pg_stat_clear_snapshot()`;
    return Number(
      (await db.$queryRaw<{ d: bigint }[]>`SELECT deadlocks AS d FROM pg_stat_database WHERE datname = current_database()`)[0].d
    );
  };

  /** Borrador del plan: D0 y D a las 10:00, con el preview real y sus resoluciones por defecto. */
  async function planDraft(patientId: string): Promise<PlanCreateInput> {
    const input: PlanCreateInput = {
      idempotencyKey: randomUUID(),
      patientId,
      discipline: "KINESIOLOGY",
      practitionerId: K.practitionerId,
      serviceId: S,
      locationId: null,
      schedule: {
        v: 1,
        frequency: "weekly",
        slots: [
          { dow: dowOf(D0) as Dow, startMin: 600 },
          { dow: dowOf(D) as Dow, startMin: 600 },
        ],
      },
      startDayKey: D0,
      totalSessions: 2,
      pricing: { mode: "PER_SESSION", pricePerSessionCents: 500_000 },
      rows: [],
      stateToken: "x",
    };
    const pv = await previewPlan(input);
    if (!pv.ok) throw new Error(`previewPlan: ${pv.error}`);
    const rows = acceptDefaults(pv.preview);
    // La barrera depende de que el plan tome cupo(D0) y cupo(D): las dos filas tienen que nacer con turno, en su día.
    expect(rows.map((r) => r.kind)).toEqual(["create", "create"]);
    expect(pv.preview.rows.map((r) => r.dayKey)).toEqual([D0, D]);
    return { ...input, stateToken: pv.preview.stateToken, rows };
  }

  /** Ficha importada «Consultorio común»: sin profesional y con la marca (CHECK `Patient_autoassign_check`). */
  async function importedCommonPatient(): Promise<string> {
    const p = await db.patient.create({
      data: {
        tenantId: K.tenantId,
        firstName: "Importado",
        lastName: `LK ${uniqueSuffix()}`,
        documentId: `LK-${uniqueSuffix()}`,
        assignedPractitionerId: null,
        importBatchId: batchId,
        autoAssignOnFirstBooking: true,
        externalSource: "drapp",
        externalId: `lk-${uniqueSuffix()}`,
      },
      select: { id: true },
    });
    return p.id;
  }

  /** Ficha existente por DNI con el celular que después tipea el turnero (ZF2: solo así se guarda el consentimiento). */
  async function turneroPatient(): Promise<{ id: string; dni: string; sub: string }> {
    const dni = `4${digits8()}`;
    const sub = digits8();
    const id = await addPatient(db, K, { documentId: dni, phone: `11${sub}` });
    return { id, dni, sub };
  }

  /** Horario libre del turnero en D que no pisa la sesión de las 10:00 del plan (sin duplicado ni solape del paciente). */
  async function turneroSlot(): Promise<string> {
    const slots = await listPublicSlots({ tenantSlug: K.slug, practitionerId: K.practitionerId, serviceId: S, date: D });
    const ten = new Date(localToARIso(`${D}T10:00:00`)).getTime();
    const free = slots.filter((s) => s.available && Math.abs(new Date(s.iso).getTime() - ten) >= 30 * 60_000);
    const s = free[free.length - 1];
    if (!s) throw new Error("sin horarios libres del turnero en D");
    return s.iso;
  }

  /**
   * Una ronda de la carrera. `other` arranca el otro camino (createBooking o el turnero) y devuelve su promesa.
   * Devuelve los dos resultados y cómo se intercalaron.
   */
  async function race<B>(patientId: string, other: () => Promise<B>) {
    const draft = await planDraft(patientId);
    const barrierKey = capacityLockKey({ tenantId: K.tenantId, practitionerId: K.practitionerId, serviceId: S, dayKey: D0 });
    const held = deferred();
    const release = deferred();
    const barrier = db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${barrierKey}, 0))`;
        held.resolve();
        await release.promise;
      },
      { timeout: 30_000, maxWait: 5_000 }
    );
    await held.promise;
    try {
      asUser(K.userId);
      const plan = createPlan(draft);
      // El plan ya pasó la primitiva (ficha tomada) y espera cupo(D0) sin ninguna clave de agenda.
      await until(async () => (await countAdvisoryWaiters(db, barrierKey)) === 1, "el plan esperando cupo(D0)");
      const [{ pid: planPid }] = await db.$queryRaw<{ pid: number }[]>`
        WITH k AS (SELECT hashtextextended(${barrierKey}, 0) AS v)
        SELECT l.pid FROM pg_locks l, k
         WHERE l.locktype = 'advisory' AND NOT l.granted AND l.objsubid = 1
           AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
           AND l.classid = ((k.v >> 32) & 4294967295)::oid AND l.objid = (k.v & 4294967295)::oid`;

      let otherSettled = false;
      const otherP = other().finally(() => {
        otherSettled = true;
      });
      // Antes del arreglo: el otro camino queda bloqueado por el pid del plan (la fila de la ficha). Después: termina.
      let otherBlockedByPlan = false;
      await until(async () => {
        if (otherSettled) return true;
        const [{ n }] = await db.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM pg_stat_activity WHERE ${planPid}::int = ANY (pg_blocking_pids(pid))`;
        otherBlockedByPlan = n > 0;
        return otherBlockedByPlan;
      }, "el otro camino bloqueado por el plan o terminado");
      // Si terminó: el plan seguía con la ficha tomada y esperando a C (la intercalación que antes moría).
      const planStillWaiting = otherSettled ? (await countAdvisoryWaiters(db, barrierKey)) === 1 : null;
      release.resolve();
      await barrier;
      const [planR, otherR] = await Promise.allSettled([plan, otherP]);
      return { draft, planR, otherR, otherBlockedByPlan, planStillWaiting };
    } finally {
      release.resolve();
      await barrier.catch(() => undefined);
    }
  }

  /** Lo que tiene que quedar después de una ronda, gane quien gane el orden. */
  async function expectPlanSane(patientId: string, label: string) {
    const programs = await db.treatmentProgram.findMany({ where: { patientId }, select: { id: true } });
    expect(programs, label).toHaveLength(1);
    const programId = programs[0].id;
    expect(await db.session.count({ where: { programId, archivedAt: null } }), label).toBe(2);
    const planBookings = await db.booking.findMany({
      where: { programId, status: { not: "CANCELLED" } },
      select: { scheduledFor: true },
      orderBy: { scheduledFor: "asc" },
    });
    expect(planBookings.map((b) => toARDateKey(b.scheduledFor)), label).toEqual([D0, D]);
  }

  // ── Ciclo (1): alta de turno de una ficha importada con autoAssignOnFirstBooking ─────────────────────────────────

  async function roundAutoAssign(label: string) {
    const p = await importedCommonPatient();
    const when = new Date(localToARIso(`${D}T15:00:00`)).toISOString();
    const r = await race(p, () =>
      createBooking({
        patientId: p,
        serviceId: S,
        practitionerId: K.practitionerId,
        scheduledFor: when,
        durationMin: 30,
        idempotencyKey: randomUUID(),
        allowSamePatientDay: true,
        allowPatientOverlap: true,
        allowOutOfHours: true,
      })
    );
    const otherV = r.otherR.status === "fulfilled" ? r.otherR.value : { thrown: String(r.otherR.reason) };
    expect(otherV, `${label}: el primer turno (antes del arreglo: 40P01 → error genérico)`).toMatchObject({ ok: true });
    expect(r.planR.status === "fulfilled" ? r.planR.value : String(r.planR.reason), label).toMatchObject({ ok: true, idempotent: false });
    expect(r.otherBlockedByPlan, `${label}: el turno no espera la fila que tiene el plan`).toBe(false);
    expect(r.planStillWaiting, `${label}: el turno terminó con el plan todavía esperando (la intercalación de ZA-2)`).toBe(true);
    await expectPlanSane(p, label);
    // El turno suelto quedó, y la ficha se asignó UNA vez (el trigger del plan, que corre después, ya no la encuentra).
    expect(await db.booking.count({ where: { patientId: p, programId: null, status: { not: "CANCELLED" } } }), label).toBe(1);
    expect(
      await db.patient.findUniqueOrThrow({ where: { id: p }, select: { assignedPractitionerId: true, autoAssignOnFirstBooking: true } }),
      label
    ).toEqual({ assignedPractitionerId: K.practitionerId, autoAssignOnFirstBooking: false });
    expect(await db.auditEvent.count({ where: { tenantId: K.tenantId, entityId: p, action: "patient.import.autoAssign" } }), label).toBe(1);
  }

  // ── Ciclo (2): turnero con consentimiento de WhatsApp sobre una ficha existente ──────────────────────────────────

  async function roundTurnero(label: string) {
    const fp = await turneroPatient();
    const slot = await turneroSlot();
    const req: SubmitPublicBookingInput = {
      tenantSlug: K.slug,
      idempotencyKey: randomUUID(),
      practitionerId: K.practitionerId,
      serviceId: S,
      scheduledFor: slot,
      patient: {
        firstName: "Ana",
        lastName: "Pérez",
        email: `ana-${randomUUID().slice(0, 8)}@test.local`,
        phone: `+54 9 11 ${fp.sub}`,
        documentId: fp.dni,
        dateOfBirth: "1990-05-10",
        title: "Lumbalgia",
      },
      waConsent: true,
    };
    const r = await race(fp.id, () => submitPublicBooking(req));
    const otherV = r.otherR.status === "fulfilled" ? r.otherR.value : { thrown: String(r.otherR.reason) };
    expect(otherV, `${label}: la reserva (antes del arreglo: 40P01 → «no pudimos…»)`).toMatchObject({ ok: true });
    if (r.otherR.status === "fulfilled" && r.otherR.value.ok) expect(r.otherR.value.data.whatsappConsent, label).toBe("saved");
    expect(r.planR.status === "fulfilled" ? r.planR.value : String(r.planR.reason), label).toMatchObject({ ok: true, idempotent: false });
    expect(r.otherBlockedByPlan, `${label}: la reserva no espera la fila que tiene el plan`).toBe(false);
    expect(r.planStillWaiting, `${label}: la reserva terminó con el plan todavía esperando (la intercalación de ZA-2)`).toBe(true);
    await expectPlanSane(fp.id, label);
    expect(await db.booking.count({ where: { patientId: fp.id, programId: null, status: { not: "CANCELLED" } } }), label).toBe(1);
    expect(
      await db.patient.findUniqueOrThrow({ where: { id: fp.id }, select: { phone: true, waConsent: true, waConsentSource: true, waPhoneE164: true } }),
      label
    ).toEqual({ phone: `11${fp.sub}`, waConsent: "GRANTED", waConsentSource: "TURNERO", waPhoneE164: `+54911${fp.sub}` });
  }

  beforeAll(async () => {
    db = ownerClient();
    K = await createEphemeralTenant(db, { vertical: "KINESIOLOGY", plan: "PRO" });
    S = await addService(db, K, { name: "Kine LK", durationMin: 30, priceCents: 0, maxConcurrent: 60 });
    batchId = `lk-batch-${uniqueSuffix()}`;
    await db.patientImportBatch.create({
      data: {
        id: batchId,
        tenantId: K.tenantId,
        status: "COMMITTED",
        source: "drapp",
        fileKind: "csv",
        fileName: "lk.csv",
        fileSha256: "0".repeat(64),
        rowCount: 1,
        counts: { byKind: { NEW: 1 } },
        createdById: K.userId,
        committedAt: new Date(),
        committedById: K.userId,
        undoUntil: new Date(Date.now() + 7 * 86_400_000),
        purgeAfter: new Date(Date.now() + 7 * 86_400_000),
      },
    });
    // Cuenta de WhatsApp ACTIVE (fake) del consultorio: sin ella el turnero no escribe el consentimiento (ciclo 2).
    await db.whatsAppAccount.create({
      data: {
        tenantId: K.tenantId,
        mode: "fake",
        wabaId: metaId(),
        phoneNumberId: metaId(),
        status: "ACTIVE",
        setupStep: "DONE",
        connectedByUserId: K.userId,
        connectedAt: new Date(),
      },
    });
    asUser(K.userId);
  }, 60_000);

  const fakeWhatsApp = () => {
    vi.stubEnv("VERCEL_ENV", undefined as unknown as string);
    vi.stubEnv("VERCEL", undefined as unknown as string);
    vi.stubEnv("WHATSAPP_MODE", "fake");
  };

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await K?.cleanup();
    await db?.$disconnect();
  });

  it("[CF6D-LK1] ciclo (1): createPlan ∥ primer turno de un importado «Consultorio común» (trigger de M30) → sin 40P01; y la primitiva no frena un UPDATE común de la ficha", async () => {
    await roundAutoAssign("LK1");

    // La primitiva sola (el origen del ciclo): con su lock tomado, un UPDATE común de la ficha (NO KEY UPDATE, el del
    // trigger o el del consentimiento) no espera. `lock_timeout` en vez de un sleep: si esperara, 55P03.
    const p = await addPatient(db, K, { lastName: `LK1 prim ${uniqueSuffix()}` });
    const held = deferred();
    const release = deferred();
    const holder = runWithRls(K.tenantId, async (tx) => {
      expect(await lockPlanPatientReadingArchive(tx, { tenantId: K.tenantId, patientId: p })).toBeNull();
      held.resolve();
      await release.promise;
    });
    await held.promise;
    try {
      await db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '500ms'`);
        await tx.$executeRaw`UPDATE "Patient" SET "updatedAt" = "updatedAt" WHERE "id" = ${p}`;
      });
    } finally {
      release.resolve();
      await holder;
    }
  }, 60_000);

  it("[CF6D-LK2] ciclo (2): createPlan ∥ turnero con consentimiento de WhatsApp sobre la ficha existente → sin 40P01", async () => {
    fakeWhatsApp();
    await roundTurnero("LK2");
  }, 60_000);

  it("[CF6D-LK3] sigue viendo el archivado a mano ya comiteado y el «Deshacer importación» (ficha FOR UPDATE) sigue chocando", async () => {
    asUser(K.userId);
    const footprint = async (patientId: string) => ({
      programs: await db.treatmentProgram.count({ where: { patientId } }),
      bookings: await db.booking.count({ where: { patientId } }),
    });

    // (a) Archivado a mano (molde de `setPatientArchived`, lib/patients.ts): el MISMO advisory y después un UPDATE común.
    //     El alta espera el advisory; la lectura de la ficha es OTRA sentencia, con snapshot posterior → ve el archivo.
    {
      const p = await addPatient(db, K, { lastName: `LK3 manual ${uniqueSuffix()}` });
      const draft = await planDraft(p);
      const key = planPatientLockKey({ tenantId: K.tenantId, patientId: p });
      const archived = deferred();
      const commit = deferred();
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
      const plan = createPlan(draft);
      await until(async () => (await countAdvisoryWaiters(db, key)) === 1, "el alta esperando el advisory del archivado");
      commit.resolve();
      await archiver;
      expect(await plan).toMatchObject({ ok: false, error: COPY_ARCHIVED });
      expect(await footprint(p)).toEqual({ programs: 0, bookings: 0 });
    }

    // (b) Tramo del «Deshacer importación» (lib/patient-import-undo-internal.ts: ficha FOR UPDATE y UPDATE con el motivo,
    //     sin el advisory): el alta queda bloqueada por su pid y, al soltarse, ve `import_undo`.
    {
      const p = await addPatient(db, K, { lastName: `LK3 undo ${uniqueSuffix()}` });
      const draft = await planDraft(p);
      const locked = deferred<number>();
      const commit = deferred();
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
      const plan = createPlan(draft);
      await until(async () => {
        const [{ n }] = await db.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM pg_stat_activity WHERE ${undoPid}::int = ANY (pg_blocking_pids(pid))`;
        return n === 1;
      }, "el alta bloqueada por la ficha del deshacer");
      commit.resolve();
      await undo;
      expect(await plan).toMatchObject({ ok: false, error: COPY_IMPORT_UNDONE });
      expect(await footprint(p)).toEqual({ programs: 0, bookings: 0 });
    }

    // (c) Al revés: con la primitiva tomada, el FOR UPDATE del deshacer espera (KEY SHARE choca con FOR UPDATE). Con
    //     `lock_timeout` → 55P03, sin sleeps; un UPDATE común de la misma ficha, en cambio, pasa ([CF6D-LK1]).
    {
      const p = await addPatient(db, K, { lastName: `LK3 prim ${uniqueSuffix()}` });
      const held = deferred();
      const release = deferred();
      const holder = runWithRls(K.tenantId, async (tx) => {
        await lockPlanPatientReadingArchive(tx, { tenantId: K.tenantId, patientId: p });
        held.resolve();
        await release.promise;
      });
      await held.promise;
      let caught: unknown = null;
      try {
        await db.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '300ms'`);
          await tx.$queryRaw`SELECT id FROM "Patient" WHERE id = ${p} FOR UPDATE`;
        });
      } catch (e) {
        caught = e;
      } finally {
        release.resolve();
        await holder;
      }
      expect(sqlState(caught), String(caught)).toBe("55P03");
    }
  }, 60_000);

  it(`[CF6D-LK4] ${ROUNDS} rondas de cada carrera: 0 deadlocks (también los que absorbe el reintento) y los datos sanos`, async () => {
    fakeWhatsApp();
    // pg_stat_database lo publica el backend que detectó el 40P01 al quedar ocioso (PG ≥ 15: hasta ~10 s después,
    // PGSTAT_IDLE_INTERVAL; molde de plans-soak). La línea de base se toma después de esa espera para que un deadlock
    // de un archivo anterior no caiga adentro; el final, después de la misma espera.
    await new Promise((res) => setTimeout(res, 11_000));
    const before = await deadlocks();
    for (let i = 0; i < ROUNDS; i++) {
      await roundAutoAssign(`LK4 autoassign #${i + 1}`);
      await roundTurnero(`LK4 turnero #${i + 1}`);
    }
    // Ningún turno quedó dos veces en el mismo instante para la misma ficha (el índice parcial lo frena; acá se mira igual).
    const doubled = await db.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM "Booking"
       WHERE "tenantId" = ${K.tenantId} AND status <> 'CANCELLED'
       GROUP BY "patientId", "scheduledFor" HAVING count(*) > 1`;
    expect(doubled).toEqual([]);
    await new Promise((res) => setTimeout(res, 11_000));
    expect(await deadlocks()).toBe(before);
  }, 300_000);
});
