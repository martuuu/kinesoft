/**
 * [CF6-CZP-BK1..5] · CF6a, ola W1, sesión CZP-BK (§36 Anexo A.3 de wip-20/cf6-design-a.md). Contrato literal:
 *
 *   - **C-CZP1.** «En `applyBookingUpdateInTx`, las dos llamadas a `lockAgendaKeysMany` del bloque `!opts.capLocksHeld`
 *     pasan a `lockAgendaKeysReadingImportUndone(tx, <mismas claves>, { tenantId: actor.tenantId, patientId: reactivating ?
 *     finalPatientId : null })`. Si devuelve `true`, sale `{ kind: "import-undone" }` antes de cualquier escritura. La
 *     cantidad de sentencias no cambia.»
 *   - **C-CZP2.** «En `createBooking`, el `holder` (`lib/bookings.ts:1071-1076`) selecciona además `patientId`. El lock relee
 *     `holder?.patientId ?? data.patientId` (la rama `update` del upsert no cambia el paciente de la fila, `:1273-1287`). 0
 *     sentencias.»
 *   - **C-CZP3.** «El `catch` de `markReceptionAction` (`lib/bookings.ts:2083-2096`) suma, antes del P2002, `if
 *     (importUndoneDbRejection(e)) return { kind: "invalid", error: bookingRefsError({ kind: "import-undone" }) }`.»
 *
 * Por qué (ZA-1 de CZ, §A.0 ítem 6): reabrir un turno cerrado de un «Import deshecho» no lo miraba nadie; M36
 * (`Booking_reject_import_undone_reopen`) lo frena en la base. La app relee SOLO al reactivar un CANCELLED (D-CF6-A6: el
 * único caso que ya toma claves de agenda, así que la lectura va plegada al advisory lock con 0 sentencias); el «Deshacer
 * Ausente» de Recepción (NO_SHOW → activo) queda en el trigger y se mapea al copy.
 *
 * Cómo se distingue «rechaza la app» de «rechaza el trigger» (los dos dan el mismo copy): el registro de sentencias del
 * cliente contado (`tests/helpers/query-counter.ts`). Con la app no se emite ningún `UPDATE`/`INSERT` de "Booking" y la tx
 * termina en COMMIT; con el trigger el UPDATE sale y la tx termina en ROLLBACK.
 *
 * Actions reales contra Postgres en los 3 roles (`test:integration`, `:owner`, `:service`). Se mockean la sesión
 * (integration-setup / `asUser`) y, para contar sentencias, el cliente de `@/lib/db`. Fixtures con el owner; el «Import
 * deshecho» se estampa por SQL DESPUÉS de crear el turno (M33b rechaza el INSERT sobre la ficha ya archivada).
 */
import { vi, describe, it, expect, beforeAll, afterAll } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { createBooking, markReceptionAction, setBookingStatus } from "@/lib/bookings";
import { bookingRefsError } from "@/lib/bookings-core";
import { measure, type QueryEvent } from "@/tests/helpers/query-counter";
import { addPatient, createEphemeralTenant, ownerClient, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";

const RUN = process.env.INTEGRATION === "1";
const COPY = "Ese paciente está en Archivados (importación deshecha). Restauralo antes de darle un turno.";
/** Todos los avisos forzados: la reactivación / el alta llegan a la escritura sin cortar en un aviso. */
const FORCE = {
  allowOverbooking: true,
  allowPatientOverlap: true,
  allowOutOfHours: true,
  allowBlocked: true,
  allowRoomConflict: true,
  allowIntervalCap: true,
  allowOtherService: true,
} as const;
/**
 * [CF6-CZP-BK2] Sentencias de reactivar un CANCELLED de un paciente vivo con `setBookingStatus` (todo forzado, sin sala,
 * sin multa), MEDIDAS con el código de HEAD 13276e4 (antes de C-CZP1) en los 3 roles: 25 sentencias en 1 transacción
 * (17-nov). C-CZP1 no las cambia: la relectura de la ficha va en la MISMA sentencia que los advisory locks
 * (`lockAgendaKeysReadingImportUndone`). Si otra tanda cambia el camino de reactivar, se re-mide y se cambia acá con motivo.
 */
const REACTIVATE_STATEMENTS = 25;

const rec = () => (globalThis as unknown as { __kineQueryRecorder: { events: QueryEvent[] } }).__kineQueryRecorder.events;
const isBookingWrite = (q: string) => /^\s*(UPDATE|INSERT\s+INTO)\s+"public"\."Booking"\s/i.test(q);
const isTxEnd = (q: string, kind: "COMMIT" | "ROLLBACK") => new RegExp(`^\\s*${kind}\\b`, "i").test(q);

describe.skipIf(!RUN)("[CF6-CZP-BK] reabrir o re-usar un turno de un «Import deshecho» → copy de la app, nunca un 500", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let slot = 0;

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
  });

  afterAll(async () => {
    await T?.cleanup();
    await db?.$disconnect();
  });

  /** Martes futuro, 10:00 AR + un corrimiento por turno (fichas distintas: ni solape ni mismo instante). */
  const nextWhen = () => {
    slot += 1;
    return new Date(Date.parse("2027-03-09T13:00:00.000Z") + slot * 7 * 24 * 3_600_000);
  };
  async function seedBooking(patientId: string, status: "CANCELLED" | "NO_SHOW", when = nextWhen()) {
    const b = await db.booking.create({
      data: {
        tenantId: T.tenantId,
        patientId,
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        scheduledFor: when,
        durationMin: 45,
        status: "CONFIRMED",
        idempotencyKey: randomUUID(),
      },
    });
    // El cierre por UPDATE (no en el INSERT): el trigger de M33 estampa el rastro como en la app.
    return db.booking.update({ where: { id: b.id }, data: { status } });
  }
  /** Lo que deja el deshacer de una importación (archivado con motivo `import_undo`). */
  const markUndone = (patientId: string) =>
    db.$executeRaw`UPDATE "Patient" SET "archivedAt" = now(), "updatedAt" = now(), "archivedReason" = 'import_undo' WHERE id = ${patientId}`;
  const row = (id: string) => db.booking.findUniqueOrThrow({ where: { id }, select: { status: true, patientId: true, updatedAt: true } });

  async function waitBlockedBy(pid: number, timeoutMs = 10_000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const r = await db.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))`;
      if ((r[0]?.n ?? 0) > 0) return;
      if (Date.now() > deadline) throw new Error("la reactivación nunca quedó esperando la ficha: la carrera no se probó");
      await new Promise((res) => setTimeout(res, 25));
    }
  }

  it("[CF6-CZP-BK1] reactivar un CANCELLED de un «Import deshecho» → copy, sin emitir ningún UPDATE \"Booking\" (rechaza la app, no el trigger)", async () => {
    expect(bookingRefsError({ kind: "import-undone" })).toBe(COPY);
    const p = await addPatient(db, T);
    const b = await seedBooking(p, "CANCELLED");
    await markUndone(p);
    asUser(T.userId);
    const { result } = await measure(() => setBookingStatus(b.id, "CONFIRMED", b.updatedAt.toISOString(), FORCE));
    expect(result).toEqual({ ok: false, error: COPY });
    const ev = rec();
    expect(ev.filter((e) => isBookingWrite(e.query))).toEqual([]);
    expect(ev.some((e) => isTxEnd(e.query, "ROLLBACK"))).toBe(false);
    expect(await row(b.id)).toMatchObject({ status: "CANCELLED", updatedAt: b.updatedAt });
  });

  it("[CF6-CZP-BK2] misma cantidad de sentencias: reactivar un CANCELLED de un paciente vivo cuesta lo mismo que antes (la ficha va en el advisory lock)", async () => {
    asUser(T.userId);
    const counts: number[] = [];
    for (let i = 0; i < 2; i++) {
      const p = await addPatient(db, T);
      const b = await seedBooking(p, "CANCELLED");
      const { result, m } = await measure(() => setBookingStatus(b.id, "CONFIRMED", b.updatedAt.toISOString(), FORCE));
      expect(result).toMatchObject({ ok: true });
      expect((await row(b.id)).status).toBe("CONFIRMED");
      counts.push(m.statements);
      expect(m.transactions).toBe(1);
      // La relectura de la ficha va PLEGADA a la sentencia de los advisory locks (no una lectura aparte).
      const ev = rec();
      const folded = ev.filter((e) => /pg_advisory_xact_lock/.test(e.query) && /"Patient"/.test(e.query));
      expect(folded).toHaveLength(1);
    }
    expect(counts[1]).toBe(counts[0]);
    expect(counts[0]).toBe(REACTIVATE_STATEMENTS);
  });

  it("[CF6-CZP-BK3] la reactivación espera a una tx que tiene la ficha FOR UPDATE (el tramo del deshacer en vuelo) y después rechaza", async () => {
    const p = await addPatient(db, T);
    const b = await seedBooking(p, "CANCELLED");
    asUser(T.userId);
    let commitUndo!: () => void;
    const undoGate = new Promise<void>((r) => (commitUndo = r));
    let gotPid!: (n: number) => void;
    const pidP = new Promise<number>((r) => (gotPid = r));
    // Lo que hace el tramo del deshacer: la ficha `FOR UPDATE` y archivada `import_undo`, SIN comitear todavía.
    const undoTx = db.$transaction(
      async (tx) => {
        const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        await tx.$queryRaw`SELECT id FROM "Patient" WHERE id = ${p} FOR UPDATE`;
        await tx.$executeRaw`UPDATE "Patient" SET "archivedAt" = now(), "updatedAt" = now(), "archivedReason" = 'import_undo' WHERE id = ${p}`;
        gotPid(pid);
        await undoGate;
      },
      { timeout: 30_000, maxWait: 5_000 },
    );
    const undoPid = await pidP;
    const { result } = await measure(async () => {
      const reactivation = setBookingStatus(b.id, "CONFIRMED", b.updatedAt.toISOString(), FORCE);
      // La reactivación tomó sus claves y quedó esperando la ficha que tiene el tramo.
      await waitBlockedBy(undoPid);
      commitUndo();
      await undoTx;
      return reactivation;
    });
    expect(result).toEqual({ ok: false, error: COPY });
    const ev = rec();
    expect(ev.filter((e) => isBookingWrite(e.query))).toEqual([]);
    expect(ev.some((e) => isTxEnd(e.query, "ROLLBACK"))).toBe(false);
    expect(await row(b.id)).toMatchObject({ status: "CANCELLED", updatedAt: b.updatedAt });
  });

  it("[CF6-CZP-BK4] «Deshacer Ausente» en Recepción sobre un «Import deshecho» → el copy (el P0001 de M36 mapeado), no un 500", async () => {
    const p = await addPatient(db, T);
    const b = await seedBooking(p, "NO_SHOW", new Date(Date.now() - 2 * 3_600_000));
    await markUndone(p);
    asUser(T.userId);
    const r = await markReceptionAction(b.id, "deshacer", b.updatedAt.toISOString());
    expect(r).toEqual({ ok: false, error: COPY });
    expect(await row(b.id)).toMatchObject({ status: "NO_SHOW", updatedAt: b.updatedAt });
  });

  it("[CF6-CZP-BK5] alta con la misma idempotencyKey sobre un CANCELLED de un «Import deshecho» (otro paciente en el alta) → copy y la fila sigue CANCELLED", async () => {
    const undone = await addPatient(db, T);
    const live = await addPatient(db, T);
    const when = nextWhen();
    const key = randomUUID();
    asUser(T.userId);
    const first = await createBooking({
      patientId: undone,
      serviceId: T.serviceId,
      practitionerId: T.practitionerId,
      scheduledFor: when.toISOString(),
      durationMin: 45,
      idempotencyKey: key,
      ...FORCE,
    });
    expect(first).toMatchObject({ ok: true });
    const id = (first as { data: { id: string } }).data.id;
    await db.booking.update({ where: { id }, data: { status: "CANCELLED" } });
    await markUndone(undone);
    const before = await row(id);
    // El mismo modal reintenta con su clave pero con OTRO paciente: la rama `update` del upsert reabriría la fila del
    // «Import deshecho» (no le cambia el paciente).
    const { result } = await measure(() =>
      createBooking({
        patientId: live,
        serviceId: T.serviceId,
        practitionerId: T.practitionerId,
        scheduledFor: when.toISOString(),
        durationMin: 45,
        idempotencyKey: key,
        ...FORCE,
      }),
    );
    expect(result).toEqual({ ok: false, error: COPY });
    const ev = rec();
    expect(ev.filter((e) => isBookingWrite(e.query))).toEqual([]);
    expect(ev.some((e) => isTxEnd(e.query, "ROLLBACK"))).toBe(false);
    expect(await row(id)).toMatchObject({ status: "CANCELLED", patientId: undone, updatedAt: before.updatedAt });
    expect(await db.booking.count({ where: { idempotencyKey: key } })).toBe(1);
    expect(await db.booking.count({ where: { patientId: live } })).toBe(0);
  });
});
