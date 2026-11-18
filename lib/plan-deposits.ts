"use server";

/**
 * [CF6-PSM-DEP] CF6b W2b · PSM-DEP · actions de la SEÑA DEL PLAN A MANO (C-PSM4; M38 `PlanDeposit`, ADR-052). El cuerpo
 * vive en `lib/plan-deposits-internal.ts` (server-only); acá solo el contrato de una action (AGENTS.md §4): `getActor()`
 * → `writableError` (soporte / solo lectura, sin query) → zod → `runWithRls(tenantId, …)` con `tenantId` a mano adentro
 * (en prod la conexión es BYPASSRLS: es la única barrera; el id de la seña se valida contra el consultorio antes de
 * tocar nada) → error de la base mapeado a copy → lo de red y realtime DESPUÉS del commit. `"use server"`: solo exporta
 * funciones async.
 *
 * - `collectPlanDeposit({ depositId, method, expectedUpdatedAt, idempotencyKey? })`: «Cobrar seña» (con medio, C-AS2).
 * - `uncollectPlanDeposit({ depositId, expectedUpdatedAt, idempotencyKey? })`: «Anular cobro».
 * - `waivePlanDeposit({ depositId, expectedUpdatedAt, idempotencyKey? })`: «Perdonar seña».
 *
 * `expectedUpdatedAt` = `PlanDeposit.updatedAt` que vio la pantalla (CAS: doble clic y dos pestañas = una sola fila);
 * `idempotencyKey` = UUID por apertura del diálogo (opcional: el reintento de esa apertura vuelve `ok` con `replayed`).
 * `withTxConflictRetry`: un 40P01 / P2034 se reintenta una vez desde cero (todo lo escrito vive en la tx revertida).
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getActor, writableError } from "@/lib/session";
import { runWithRls } from "@/lib/rls";
import { logger } from "@/lib/logger";
import { readOnlyFailure } from "@/lib/read-only-result";
import { afterBookingsCommitted } from "@/lib/booking-events-internal";
import { expirePreferencesBestEffort } from "@/lib/mp-connect/account-client";
import { PAYMENT_METHODS } from "@/lib/payment-method";
import { withTxConflictRetry } from "@/lib/plan-lock";
import {
  PLAN_DEPOSIT_ACTION_COPY,
  collectPlanDepositInTx,
  planDepositWriteErrorOf,
  uncollectPlanDepositInTx,
  waivePlanDepositInTx,
  type PlanDepositAfterCommit,
  type PlanDepositErrorCode,
  type PlanDepositOutcome,
} from "@/lib/plan-deposits-internal";
import type { PlanDepositStatus } from "@/lib/plan-deposit-types";

const Id = z.string().trim().min(1).max(64);
const ExpectedUpdatedAt = z.string().datetime({ offset: true });
const Key = z.string().uuid().optional();

const CollectSchema = z.object({ depositId: Id, method: z.enum(PAYMENT_METHODS), expectedUpdatedAt: ExpectedUpdatedAt, idempotencyKey: Key }).strict();
const TransitionSchema = z.object({ depositId: Id, expectedUpdatedAt: ExpectedUpdatedAt, idempotencyKey: Key }).strict();

type DepositData = { depositId: string; status: PlanDepositStatus; updatedAt: string; replayed: boolean; coveredBookings: number; markedPaid: number; unmarked: number };
type DepositResult = { ok: true; data: DepositData } | { ok: false; error: string; code?: PlanDepositErrorCode };

/** Después del commit: realtime de los turnos tocados (nunca tira) y vencer las preferencias anuladas (best effort). */
async function afterCommitted(after: PlanDepositAfterCommit): Promise<void> {
  if (after.refs.length > 0) await afterBookingsCommitted(after.tenantId, after.refs);
  if (after.cancelledChargeIds.length > 0) {
    await expirePreferencesBestEffort(after.tenantId, after.cancelledChargeIds).catch((err: unknown) =>
      logger.warn("plan_deposit.expire_failed", { tenantId: after.tenantId, err: err instanceof Error ? err.name : "unknown" })
    );
  }
  revalidatePath(`/pacientes/${after.patientId}`);
}

async function run(
  raw: unknown,
  schema: typeof CollectSchema | typeof TransitionSchema,
  body: (tx: Parameters<Parameters<typeof runWithRls>[1]>[0], actor: Awaited<ReturnType<typeof getActor>>, input: never, now: Date) => Promise<PlanDepositOutcome>
): Promise<DepositResult> {
  const actor = await getActor();
  const ro = writableError(actor);
  if (ro) return { ok: false, error: ro };
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "invalid", error: PLAN_DEPOSIT_ACTION_COPY.invalid };
  let r: PlanDepositOutcome;
  try {
    r = await withTxConflictRetry(() => runWithRls(actor.tenantId, (tx) => body(tx, actor, parsed.data as never, new Date())));
  } catch (e) {
    const roFail = readOnlyFailure(e);
    if (roFail) return roFail;
    const mapped = planDepositWriteErrorOf(e);
    if (mapped) return { ok: false, ...mapped };
    throw e;
  }
  if (r.kind === "error") return { ok: false, code: r.code, error: r.error };
  await afterCommitted(r.after);
  const d = r.done;
  return {
    ok: true,
    data: {
      depositId: d.depositId,
      status: d.status,
      updatedAt: d.updatedAt.toISOString(),
      replayed: d.replayed,
      coveredBookings: d.coveredBookings,
      markedPaid: d.markedPaid,
      unmarked: d.unmarked,
    },
  };
}

/** «Cobrar seña» a mano con medio (C-PSM4 / C-AS2): `canCollectCopago` sobre el responsable del plan. */
export async function collectPlanDeposit(raw: { depositId: string; method: string; expectedUpdatedAt: string; idempotencyKey?: string }): Promise<DepositResult> {
  return run(raw, CollectSchema, collectPlanDepositInTx);
}

/** «Anular cobro» (PAID a mano → PENDING): solo si la seña no cubre ninguna sesión realizada. Mismo permiso que cobrar. */
export async function uncollectPlanDeposit(raw: { depositId: string; expectedUpdatedAt: string; idempotencyKey?: string }): Promise<DepositResult> {
  return run(raw, TransitionSchema, uncollectPlanDepositInTx);
}

/** «Perdonar seña» (PENDING → WAIVED `manual`): el responsable del plan o el Titular (D-CF6-B11). */
export async function waivePlanDeposit(raw: { depositId: string; expectedUpdatedAt: string; idempotencyKey?: string }): Promise<DepositResult> {
  return run(raw, TransitionSchema, waivePlanDepositInTx);
}
