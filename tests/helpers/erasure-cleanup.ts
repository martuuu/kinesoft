/**
 * SUP-MIG (CF6c W0, M39 `cf6_supresion`; P0C-7 de `wip-20/cf6-design-sup-leg.md`): limpieza de TEST de los pedidos de
 * supresión y de sus tickets. La reusan las suites de SUP (SCOPE, ERASE, PLAT, PUB, PORT) y la E2E.
 *
 * Por qué un helper aparte y no `deleteTenantDeep` (`tests/helpers/tenant-factory.ts`):
 *  - los pedidos cuelgan de hilos LEAD (`tenantId` NULL), que `deleteTenantDeep` no toca (borra solo los hilos TENANT de
 *    su consultorio), así que tenant-factory NO cambia;
 *  - `PatientErasureRequest` no se borra nunca: `patient_erasure_request_guard()` rechaza DELETE y TRUNCATE también al
 *    owner (P0001), y es RESTRICT hacia el hilo. Se limpia en modo réplica LOCAL a la tx (molde de la réplica de
 *    `deleteTenantDeep`, `tenant-factory.ts:153-175`): los triggers comunes no disparan y las FKs no se chequean, así que
 *    el orden hijo → padre es el que cuenta: pedido → nota / mensaje / marca de leído → hilo.
 *  - Requiere superusuario: el owner del Docker local lo es; en prod no, y esto nunca corre ahí.
 *
 * Se borra POR IDS (los hilos que creó el test, o los de los pedidos de las cuentas que creó): nunca por patrón, para no
 * llevarse los de otra suite que corre en paralelo contra el mismo Docker.
 *
 * NO es un `.test.ts`: la corrida unit nunca lo importa.
 */
import type { PrismaClient } from "@prisma/client";

export type ErasureCleanupTarget = {
  /** Hilos (SupportThread.id) que creó el test: se borran con sus pedidos, notas, mensajes y marcas de leído. */
  threadIds?: readonly string[];
  /** Cuentas (UserProfile.id) de los pedidos que creó el test: suma los hilos de sus pedidos. */
  userIds?: readonly string[];
};

/** Borra los pedidos y sus hilos (en réplica, por ids). Devuelve cuántos pedidos e hilos borró. */
export async function cleanupErasureRequests(
  db: PrismaClient,
  target: ErasureCleanupTarget
): Promise<{ requests: number; threads: number }> {
  const threadIds = new Set(target.threadIds ?? []);
  const userIds = [...new Set(target.userIds ?? [])];
  if (userIds.length) {
    const own = await db.$queryRaw<{ t: string }[]>`
      SELECT DISTINCT "threadId" AS t FROM "PatientErasureRequest" WHERE "userId" = ANY(${userIds}::text[])`;
    for (const r of own) threadIds.add(r.t);
  }
  const ids = [...threadIds];
  if (ids.length === 0 && userIds.length === 0) return { requests: 0, threads: 0 };
  const [, requests, , , , threads] = await db.$transaction([
    db.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
    db.$executeRaw`DELETE FROM "PatientErasureRequest" WHERE "threadId" = ANY(${ids}::text[]) OR "userId" = ANY(${userIds}::text[])`,
    db.$executeRaw`DELETE FROM "SupportTicketNote" WHERE "threadId" = ANY(${ids}::text[])`,
    db.$executeRaw`DELETE FROM "SupportMessage" WHERE "threadId" = ANY(${ids}::text[])`,
    db.$executeRaw`DELETE FROM "SupportThreadRead" WHERE "threadId" = ANY(${ids}::text[])`,
    db.$executeRaw`DELETE FROM "SupportThread" WHERE id = ANY(${ids}::text[])`,
  ]);
  return { requests: Number(requests), threads: Number(threads) };
}
