import "server-only";
/**
 * CF4 OPS (plan §31.6, hueco 1) · con qué rol de Postgres entra cada conexión, para la tarjeta «Base de datos» de
 * `/plataforma/sistema`. Es la verificación del cambio de roles en prod sin leer ninguna variable: después de cargar
 * `DATABASE_URL_SERVICE` / `DATABASE_URL` en Vercel y redeployar, Sistema tiene que decir `kinesoft_service · BYPASSRLS`
 * y `kinesoft_app · RLS aplicada`.
 *
 * - `pg_roles` (no `pg_authid`): la lee cualquier rol, también `kinesoft_app` sin privilegios extra. No toca tablas
 *   de dominio, así que no depende de RLS ni del tenant.
 * - Solo sale `current_user` y `rolbypassrls`; el error va al log por NOMBRE (el mensaje puede traer el host).
 * - Timeout de 2 s como `pingDb`: con un pool colgado la página no espera el `connect_timeout`.
 * - Fuera de `lib/platform-*` a propósito: no exporta una action; quien la llama (`platform-system-read.ts`) ya pasó
 *   por `requirePlatformAdmin`.
 */
import type { PrismaClient } from "@prisma/client";
import { logger } from "@/lib/logger";
import type { DbRoleProbe } from "@/lib/platform-system-logic";

export const DB_ROLE_PROBE_TIMEOUT_MS = 2_000;

export async function probeDbRole(client: Pick<PrismaClient, "$queryRaw">, channel: "app" | "service"): Promise<DbRoleProbe> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("db_timeout")), DB_ROLE_PROBE_TIMEOUT_MS);
  });
  try {
    const rows = await Promise.race([
      client.$queryRaw<Array<{ current_user: unknown; rolbypassrls: unknown }>>`
        SELECT current_user::text AS current_user, r.rolbypassrls
        FROM pg_roles r
        WHERE r.rolname = current_user`,
      timeout,
    ]);
    const row = Array.isArray(rows) ? rows[0] : undefined;
    if (!row || typeof row.current_user !== "string" || typeof row.rolbypassrls !== "boolean") return { available: false };
    return { available: true, user: row.current_user, bypassRls: row.rolbypassrls };
  } catch (err) {
    logger.warn("platform.system.db_role_unavailable", { channel, error: err instanceof Error ? err.name : "unknown" });
    return { available: false };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
