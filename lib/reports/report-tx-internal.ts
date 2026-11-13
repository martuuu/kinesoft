import "server-only";
/**
 * BC1 · Reportes · el envoltorio de transacción de los cuatro bloques (C-REP7). Hasta el integrador de W2 cada sesión
 * (REP-Q1, REP-Q2, REP-Q3) había escrito el suyo, con tres nombres de log distintos y dos criterios de timeout
 * (hallazgos REP-Q1-4 y REP-Q2-3): uno solo, para que «un bloque roto no tumba la página» signifique lo mismo en los
 * cuatro.
 *
 * - `SET LOCAL statement_timeout = '5s'`: local a la tx, la conexión vuelve al pool sin él.
 * - Tope de la tx `{ timeout: 15 s, maxWait: 5 s }`: el default de Prisma (5 s para TODA la tx) llegaba antes que el
 *   `statement_timeout` de una sentencia en el bloque (b), que reusa el motor de disponibilidad (≤ 11 sentencias), y el
 *   error salía como P2028 en vez de un `timeout` limpio. Los otros bloques (3-4 sentencias) no cambian en la práctica.
 * - Un 57014 (`isReportStatementTimeout`) o un P2028 → `{ ok: false, reason: "timeout" }`; otra falla → `"error"`. Nunca
 *   tira: la página muestra el aviso en ese bloque y el resto sigue.
 * - Log con el tenant, el nombre del bloque y la clase del error; PHI fuera (ni la consulta ni sus parámetros).
 */
import { runWithRls, type DbClient } from "@/lib/rls";
import { logger } from "@/lib/logger";
import { REPORT_STATEMENT_TIMEOUT_SQL, isReportStatementTimeout } from "@/lib/reports/report-sql";
import type { ReportBlockResult } from "@/lib/reports/report-types";

export const REPORT_BLOCK_TX_OPTS = { timeout: 15_000, maxWait: 5_000 } as const;

export type ReportBlockName = "money" | "bookings" | "patients" | "receivables";

/** P2028 de Prisma: venció la tx interactiva antes que la sentencia. Para la UI es lo mismo que el 57014. */
function isReportBlockTimeout(err: unknown): boolean {
  if (isReportStatementTimeout(err)) return true;
  return !!err && typeof err === "object" && (err as { code?: unknown }).code === "P2028";
}

export async function runReportBlockTx<T>(
  tenantId: string,
  block: ReportBlockName,
  fn: (tx: DbClient) => Promise<T>
): Promise<ReportBlockResult<T>> {
  try {
    const data = await runWithRls(
      tenantId,
      async (tx) => {
        await tx.$executeRaw(REPORT_STATEMENT_TIMEOUT_SQL);
        return fn(tx);
      },
      REPORT_BLOCK_TX_OPTS
    );
    return { ok: true, data };
  } catch (err) {
    const reason = isReportBlockTimeout(err) ? "timeout" : "error";
    logger.error("reports.block_failed", {
      tenantId,
      block,
      reason,
      error: err instanceof Error ? err.name : "unknown",
    });
    return { ok: false, reason };
  }
}
