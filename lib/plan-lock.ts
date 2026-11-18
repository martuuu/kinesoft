import "server-only";
import { Prisma } from "@prisma/client";
import { isReadOnlyFor, type DbClient } from "@/lib/rls";

/**
 * Lock de ESTRUCTURA de los planes de un paciente (Planes S07i, contrato C2 (0);
 * ADR-004, enmienda de AUDIT §5.28).
 *
 * Clave `kinesoft:plan-patient:<tenantId>:<patientId>`, advisory EXCLUSIVO con
 * alcance de transacción y el mismo hash que `lib/booking-cap-lock.ts`
 * (`hashtextextended(k, 0)`, la forma de un bigint que lee
 * `tests/helpers/advisory-wait.ts`).
 *
 * Por qué por paciente y no por programa: crear un plan, adoptar turnos o
 * re-planificar compiten por los MISMOS turnos y slots del paciente aunque
 * sean planes distintos (dos drawers abiertos creando el segundo plan, adoptar
 * un turno que otro plan está por generar). Serializar por paciente cierra esas
 * carreras sin frenar al resto del consultorio.
 *
 * Reglas del contrato (literal en C2):
 *   - Solo lo toman las operaciones que cambian la ESTRUCTURA de un plan:
 *     crear, generar, re-planificar, mover en serie, agregar o archivar
 *     sesiones, cambiar de estado, cambiar el precio, adoptar y sacar.
 *   - SIEMPRE se toma primero, antes que cualquier lock de cupo o de día del
 *     profesional (`lockCapacityMany` / `lockAgendaKeysMany`; enmienda C2 (1d),
 *     CF: paciente → cupo → día → hora → sala → sedes → filas), de sedes o de
 *     filas.
 *   - Ninguna función que corra con un lock de cupo tomado lo pide.
 *     `applyBookingUpdateInTx` nunca lo pide: un "solo este" desde la agenda
 *     toma cupo → sedes → Booking → Session, y si además pidiera este lock
 *     invertiría el orden contra un "mover en serie" (paciente → cupos) y
 *     abriría el ciclo de espera que el orden global evita.
 *
 * Alcance de transacción: se suelta solo en COMMIT/ROLLBACK. Fuera de un
 * `runWithRls(...)` no protege nada.
 */
export const planPatientLockKey = (o: { tenantId: string; patientId: string }) =>
  `kinesoft:plan-patient:${o.tenantId}:${o.patientId}`;

/** Lock exclusivo de la estructura de planes del paciente. Va PRIMERO en la tx. */
export async function lockPlanPatient(tx: DbClient, o: { tenantId: string; patientId: string }): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${planPatientLockKey(o)}, 0))`;
}

/** Veredicto de `lockPlanPatientReadingArchive`: null = ficha viva (o que no aparece). */
export type PlanPatientArchive = "import-undone" | "archived" | null;

/**
 * `lockPlanPatient` + el archivo de la ficha, en DOS sentencias (CF6a C-CZP4, enmendado en CF6d QF-LK por ZA-2; default
 * D-CF6-A7: el plan nuevo rechaza a CUALQUIER paciente archivado). La usa `createPlanInTx` en lugar de `lockPlanPatient`.
 *
 * Por qué existe: el trigger de M33b ("Booking_reject_import_undone") solo frena turnos; un plan SIN turnos (filas «sin
 * turno», fechas pasadas) para un «Import deshecho» pasaba entero, y el motor nunca miró un archivado a mano.
 *
 * Por qué `FOR KEY SHARE` y no `FOR SHARE` (CF6d, decisión ZA-2 del 18-nov; `[CF6D-LK1..4]`). La versión de CF6a iba en
 * UNA sentencia con `FOR SHARE` y abría dos ciclos 40P01, reproducidos con dos conexiones en
 * tests/integration/cf6d-lk.test.ts. El alta toma la fila de la ficha y DESPUÉS las claves de agenda (cupo, día). Dos
 * caminos toman las claves y DESPUÉS hacen un UPDATE común de la ficha (NO KEY UPDATE), que choca con SHARE:
 *   (1) el primer turno de una ficha importada con `autoAssignOnFirstBooking` (trigger `Booking_import_autoassign` de M30);
 *   (2) el turnero con consentimiento de WhatsApp (el `updateMany` del consentimiento en lib/public-booking.ts).
 * Postgres abortaba a uno de los dos: el turno o la reserva salían con el error genérico (no reintentan), o el alta
 * absorbía el 40P01 con su único reintento. KEY SHARE no choca con NO KEY UPDATE: ese camino termina y el alta sigue.
 *
 * Por qué DOS sentencias. En CF6a, `FOR SHARE` cubría un problema de snapshot (hallazgo CZP-PLAN-H1): en READ COMMITTED
 * una sentencia toma el snapshot al EMPEZAR, antes de esperar el advisory. El archivado a mano (`setPatientArchived` /
 * el masivo, lib/patients.ts) toma ESTE advisory y después hace un UPDATE común. Con KEY SHARE en la MISMA sentencia,
 * Postgres no re-lee esa fila, devolvía la versión vieja sin archivo y el plan se creaba (`[CF6-CZP-PLAN5]` daba `null`).
 * Partida en dos, la lectura arranca DESPUÉS de tener el advisory, o sea después del commit del archivado: lo ve sin
 * depender de EvalPlanQual. El tramo del «Deshacer importación» nunca toma el advisory (C-IMP5) y tiene la ficha
 * `FOR UPDATE`, que choca con KEY SHARE: el alta espera y ve `import_undo` (`[CF6-CZP-PLAN6]`, `[CF6D-LK3]`). Al revés,
 * un deshacer que llega después espera a que el alta comitee. Costo: +1 sentencia en el alta (`createPlanInTx`, 36 → 37
 * con 20 filas; techo de 60).
 *
 * Una tx de SOLO LECTURA va sin `FOR`: Postgres rechaza `SELECT … FOR …` con 25006 aunque no escriba (ver
 * `validateBookingRefsInTx`), y ahí no se escribe ningún plan.
 *
 * `"tenantId"` a mano (en prod la conexión tiene BYPASSRLS). Una ficha que no aparece (otro consultorio, borrada) da
 * null: la rechaza `assertPlanManageInTx` (que corre antes) o la FK del INSERT.
 */
export async function lockPlanPatientReadingArchive(
  tx: DbClient,
  o: { tenantId: string; patientId: string }
): Promise<PlanPatientArchive> {
  // C2 (0): el advisory primero, solo. La lectura de abajo es otra sentencia a propósito (snapshot posterior al lock).
  await lockPlanPatient(tx, o);
  const rows = await tx.$queryRaw<{ archivedAt: Date | null; archivedReason: string | null }[]>`
    SELECT "archivedAt", "archivedReason" FROM "Patient"
     WHERE "id" = ${o.patientId} AND "tenantId" = ${o.tenantId}
     ${isReadOnlyFor(o.tenantId) ? Prisma.empty : Prisma.sql`FOR KEY SHARE`}`;
  const row = rows[0];
  if (!row?.archivedAt) return null;
  return row.archivedReason === "import_undo" ? "import-undone" : "archived";
}

/**
 * ¿El error es un conflicto de concurrencia que amerita reintentar la tx
 * completa? (C2, "Reintento: P2034/40P01 → un reintento").
 *   - P2034: Prisma lo tira cuando Postgres aborta por write conflict o
 *     deadlock en una tx interactiva.
 *   - 40P01 (deadlock_detected) desde un `$executeRaw`/`$queryRaw`: llega como
 *     P2010 con `meta.code`, o como error desconocido con el SQLSTATE en el
 *     mensaje según la versión del engine; se miran las dos formas.
 * Con el orden global de C2 no debería haber deadlocks entre caminos del repo;
 * el reintento cubre lo que queda (p. ej. un lock de fila implícito de una FK).
 */
export function isRetryableTxConflict(e: unknown): boolean {
  if (e instanceof Prisma.PrismaClientKnownRequestError) {
    if (e.code === "P2034") return true;
    const meta = e.meta as { code?: unknown } | undefined;
    if (meta?.code === "40P01") return true;
    return /40P01|deadlock detected/i.test(e.message);
  }
  if (e instanceof Prisma.PrismaClientUnknownRequestError) {
    return /40P01|deadlock detected/i.test(e.message);
  }
  return false;
}

/**
 * Corre `run` (que abre su propia tx completa, típicamente un `runWithRls`) y,
 * si falla por P2034/40P01, lo corre UNA vez más. Un solo reintento a
 * propósito: un segundo conflicto seguido indica contención real o un bug de
 * orden, y tiene que salir como error, no quedar escondido en un loop.
 * `run` tiene que ser re-ejecutable desde cero (todo lo que escribe vive en la
 * tx que se revirtió; nada de efectos post-commit adentro).
 */
export async function withTxConflictRetry<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (!isRetryableTxConflict(e)) throw e;
    return run();
  }
}
