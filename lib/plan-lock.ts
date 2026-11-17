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
 * `lockPlanPatient` + el archivo de la ficha, en UNA sentencia (CF6a C-CZP4; default D-CF6-A7: el plan nuevo rechaza a
 * CUALQUIER paciente archivado). La usa `createPlanInTx` en lugar de `lockPlanPatient`.
 *
 * Por qué: el trigger de M33b ("Booking_reject_import_undone") solo frena turnos; un plan SIN turnos (filas «sin
 * turno», fechas pasadas) para un «Import deshecho» pasaba entero, y el motor nunca miró un archivado a mano. Molde:
 * `lockAgendaKeysReadingImportUndone` (lib/bookings-core.ts): el `LATERAL` depende del advisory (`l.n >= 0`), así que
 * corre DESPUÉS de tomarlo (C2: advisory → filas) y el techo de 60 sentencias del alta no se mueve (0 sentencias nuevas).
 *
 * `FOR SHARE` y NO `FOR KEY SHARE` (desvío medido del texto de C-CZP4, hallazgo CZP-PLAN-H1). READ COMMITTED toma el
 * snapshot al EMPEZAR la sentencia, antes de esperar el advisory. El archivado a mano (`archivePatient` /
 * `archivePatientsBulk`, lib/patients.ts) toma ESTE advisory y después hace un UPDATE común de la ficha (no toca la
 * clave): con `FOR KEY SHARE` Postgres no re-lee una fila que un UPDATE sin cambio de clave tocó y comiteó después del
 * snapshot (KEY SHARE no choca con NO KEY UPDATE), así que devolvía la versión VIEJA, sin archivo, y el plan se creaba
 * ([CF6-CZP-PLAN5] daba `null`). `FOR SHARE` sí choca con NO KEY UPDATE: Postgres sigue la cadena de versiones y
 * devuelve la vigente (EvalPlanQual). El tramo del «Deshacer importación» (nunca toma el advisory, C-IMP5; tiene la
 * ficha `FOR UPDATE`) se ve con cualquiera de los dos ([CF6-CZP-PLAN6]). Costo: hasta el commit del alta, un UPDATE
 * común de ESA ficha (editar los datos del paciente) espera; sin ciclo nuevo: otro alta del mismo paciente ya espera el
 * advisory, la FK de los INSERT pide KEY SHARE (compatible) y quien la toma `FOR UPDATE` (el deshacer) ya chocaba con
 * el KEY SHARE de la FK. En una tx de SOLO LECTURA va sin `FOR` (Postgres rechaza `SELECT … FOR …` con 25006 aunque no
 * escriba; ver `validateBookingRefsInTx`): ahí no se escribe ningún plan.
 *
 * `"tenantId"` a mano (en prod la conexión tiene BYPASSRLS). Una ficha que no aparece (otro consultorio, borrada) da
 * null: la rechaza `assertPlanManageInTx` (que corre antes) o la FK del INSERT.
 */
export async function lockPlanPatientReadingArchive(
  tx: DbClient,
  o: { tenantId: string; patientId: string }
): Promise<PlanPatientArchive> {
  const rows = await tx.$queryRaw<{ archivedAt: Date | null; archivedReason: string | null }[]>`
    WITH l AS (SELECT count(pg_advisory_xact_lock(hashtextextended(${planPatientLockKey(o)}, 0))) AS n)
    SELECT p."archivedAt", p."archivedReason" FROM l
      LEFT JOIN LATERAL (
        SELECT "archivedAt", "archivedReason" FROM "Patient"
         WHERE "id" = ${o.patientId} AND "tenantId" = ${o.tenantId} AND l.n >= 0
         ${isReadOnlyFor(o.tenantId) ? Prisma.empty : Prisma.sql`FOR SHARE`}
      ) p ON true`;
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
