import "server-only";
import type { DbClient } from "@/lib/rls";
import { auditInTx } from "@/lib/audit";
import { planDepositSettlesOnPlanChargePaid, planDepositWaivedByRefund } from "@/lib/plan-deposit-logic";
import type { PlanDepositPaidVia, PlanDepositStatus } from "@/lib/plan-deposit-types";

/**
 * [CF6-PSM-PAY] La seña del plan en el webhook de un pago del plan (C-PSM5) y el paso 3 de la invariante de locks
 * (C-PSM12). Server-only. Diseño: `wip-20/cf6-design-psm.md` §B.3 y la enmienda P0-12.
 *
 * Por qué es un módulo aparte y NO importa `lib/plan-payments-internal.ts`: ese módulo lo importa a éste (el paso 3 de
 * `lockPlanMoneyInTx`) y `lib/mp-connect/consume.ts` importa los dos; PSM-DEP (cobrar/anular/perdonar a mano) importa
 * los dos también. Si éste importara aquél habría un ciclo con evaluación en el top-level (los `const` de copy de
 * `plan-payments-internal` los lee `consume.ts` al cargar). Acá solo hay SQL de `PlanDeposit` y reglas puras de K2.
 *
 * Plata: la seña saldada por Mercado Pago NO es fuente de asignaciones ni crédito propio (su plata es la del pago del
 * plan que la saldó, `AllocCharge`). Cambiar su estado no mueve ni un peso del saldo: solo deja el rastro de que la
 * seña se pagó (o, si ese pago se reintegró, de que ya no se pide).
 */

type Tx = DbClient;

/**
 * La seña VIVA de un plan (PENDING o PAID; el único parcial `PlanDeposit_programId_live_key` deja a lo sumo una), leída
 * con `FOR UPDATE` en el paso 3 de C-PSM12: es la última versión commiteada (si esperó detrás de otro escritor, ve lo de
 * él). La usan el webhook (este módulo) y PSM-DEP (cobrar, anular, perdonar a mano) sin volver a leerla.
 */
export type PlanDepositLockRow = {
  id: string;
  status: PlanDepositStatus;
  amountCents: number;
  paidVia: PlanDepositPaidVia | null;
  paidChargeId: string | null;
  practitionerId: string;
  updatedAt: Date;
};

/** Audits del webhook (sin PHI: ids y centavos). Los de la seña a mano (`plan_deposit.collect`, …) son de PSM-DEP. */
export const PLAN_DEPOSIT_SETTLE_AUDIT = {
  paidOnline: "plan_deposit.paid_online",
  refunded: "plan_deposit.refunded",
} as const;

/**
 * C-PSM12 paso 3: `PlanDeposit FOR UPDATE` de las señas vivas del plan, DESPUÉS de `Booking FOR UPDATE` y ANTES de
 * `OnlineCharge FOR UPDATE` (lo llama `lockPlanMoneyInTx`; nadie más lo tiene que llamar suelto). 1 sentencia.
 *
 * Por qué este lugar del orden: el guard de M38 (`online_charge_allocation_guard`, rama `depositId`) toma turno → seña
 * FOR UPDATE al insertar una asignación; el webhook toma la seña antes que el cobro. Con la seña entre los dos, los
 * tres caminos (asignar, saldar por MP, cobrar a mano) piden las filas en el mismo orden y no se cruzan (40P01).
 */
export async function lockPlanDepositsInTx(tx: Tx, o: { tenantId: string; programId: string }): Promise<PlanDepositLockRow[]> {
  return tx.$queryRaw<PlanDepositLockRow[]>`
    SELECT d."id", d."status", d."amountCents", d."paidVia", d."paidChargeId", d."practitionerId", d."updatedAt"
      FROM "PlanDeposit" d
     WHERE d."tenantId" = ${o.tenantId} AND d."programId" = ${o.programId} AND d."status" IN ('PENDING', 'PAID')
     ORDER BY d."id"
     FOR UPDATE`;
}

export type PlanDepositSettled = { depositId: string; effect: "paid-online" | "waived-refunded"; amountCents: number };

/**
 * C-PSM5, en la tx del webhook de un pago del plan, con la invariante de C-PSM12 YA tomada (`lockPlanMoneyInTx` con el
 * cobro) y DESPUÉS de escribir el estado del cobro (el `approvedAt` del comprobante se escribe en ese mismo UPDATE):
 *   - el pago ENTRA a PAID desde ACTIVE o AUTHORIZED y la seña está PENDING → PAID(ONLINE, `paidChargeId` = el cobro,
 *     `paidAt` = `approvedAt`). «Cualquier» pago VIGENTE del plan, también uno por menos que la seña (P0B-H19: es la letra
 *     del contrato); uno anulado que igual se paga, no (CF6d, ZA-3 de CF6b: ver `enters`);
 *   - el pago que la saldó pasa a REFUNDED (reintegro de la app, uno hecho en MP o un contracargo) → WAIVED `refunded`,
 *     conservando el rastro del cobro (el guard de M38 rechaza borrarlo).
 * Cualquier otra transición (o sin seña viva) → null, 0 sentencias. Si escribe: 1 UPDATE + 1 audit.
 *
 * `paidAt` sale del cobro en la MISMA sentencia (subconsulta) y no de un `Date` de Node: así es `approvedAt` al
 * milisegundo (las dos columnas son `timestamp(3)`), sin pasar por el reloj del host. El COALESCE con `now` es solo la
 * red del CHECK `PlanDeposit_paid_via_check` (un PAID de MP sin `approvedAt` no existe: comprobante de M18).
 *
 * El UPDATE lleva el estado esperado en el WHERE: con el lock no puede cambiar, y si cambiara no se escribe sobre otro
 * estado (molde del cargo en `consume.ts`).
 */
export async function settlePlanDepositForPlanChargeInTx(
  tx: Tx,
  o: {
    tenantId: string;
    programId: string;
    chargeId: string;
    from: string;
    to: string;
    /** Las señas vivas que devolvió el paso 3 de `lockPlanMoneyInTx` en ESTA tx. */
    deposits: readonly PlanDepositLockRow[];
    now: Date;
  }
): Promise<PlanDepositSettled | null> {
  // CF6d (ZA-3 de CF6b, decisión de Martin del 18-nov): solo un pago VIGENTE del plan (ACTIVE, o AUTHORIZED que MP terminó
  // de aprobar) salda la seña. Un pago anulado que igual se paga (`CANCELLED → PAID`: el duplicado de un link reemplazado o
  // anulado `collected`, que el webhook marca «Reintegrar») entra como crédito del plan y NO salda la seña, que se sigue
  // pidiendo. Antes (`from !== "PAID"`) la saldaba con ese duplicado; si después se lo reintegraba, la seña quedaba WAIVED
  // `refunded` para siempre y el plan perdía el pedido de la seña (D-CF6-B17: una seña perdonada no se regenera).
  // CF6d (ZA-4, decisión de Martin del 18-nov: «si cobró, se saldó»): `EXPIRED → PAID` también salda. «Vencido» es nuestro
  // estado interno del link (lo pone el cron), no algo que MP sepa: un paciente que abrió el pago antes del vencimiento, o
  // que pagó con un medio diferido (efectivo en Rapipago o Pago Fácil, acreditado días después), queda aprobado con el link
  // ya vencido. No es un duplicado (`collectedLink` exige `from === "CANCELLED"`), así que es el pago de la seña.
  const enters = o.to === "PAID" && (o.from === "ACTIVE" || o.from === "AUTHORIZED" || o.from === "EXPIRED");
  const refunded = o.from === "PAID" && o.to === "REFUNDED";
  if (!enters && !refunded) return null;
  const nowIso = o.now.toISOString();

  if (enters) {
    const d = o.deposits.find((x) => planDepositSettlesOnPlanChargePaid(x));
    if (!d) return null;
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE "PlanDeposit"
         SET "status" = 'PAID', "paidVia" = 'ONLINE', "paidChargeId" = ${o.chargeId},
             "paidAt" = COALESCE((SELECT c."approvedAt" FROM "OnlineCharge" c
                                   WHERE c."id" = ${o.chargeId} AND c."tenantId" = ${o.tenantId}),
                                 (${nowIso}::timestamptz AT TIME ZONE 'UTC')),
             "updatedAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC')
       WHERE "id" = ${d.id} AND "tenantId" = ${o.tenantId} AND "programId" = ${o.programId} AND "status" = 'PENDING'
      RETURNING "id"`;
    if (rows.length === 0) return null;
    await auditInTx(tx, {
      tenantId: o.tenantId,
      action: PLAN_DEPOSIT_SETTLE_AUDIT.paidOnline,
      entity: "PlanDeposit",
      entityId: d.id,
      payload: { depositId: d.id, programId: o.programId, chargeId: o.chargeId, amountCents: d.amountCents },
    });
    return { depositId: d.id, effect: "paid-online", amountCents: d.amountCents };
  }

  const d = o.deposits.find((x) => planDepositWaivedByRefund(x, o.chargeId));
  if (!d) return null;
  const rows = await tx.$queryRaw<{ id: string }[]>`
    UPDATE "PlanDeposit"
       SET "status" = 'WAIVED', "waiveReason" = 'refunded', "waivedByUserId" = NULL,
           "waivedAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC'),
           "updatedAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC')
     WHERE "id" = ${d.id} AND "tenantId" = ${o.tenantId} AND "programId" = ${o.programId}
       AND "status" = 'PAID' AND "paidVia" = 'ONLINE' AND "paidChargeId" = ${o.chargeId}
    RETURNING "id"`;
  if (rows.length === 0) return null;
  await auditInTx(tx, {
    tenantId: o.tenantId,
    action: PLAN_DEPOSIT_SETTLE_AUDIT.refunded,
    entity: "PlanDeposit",
    entityId: d.id,
    payload: { depositId: d.id, programId: o.programId, chargeId: o.chargeId, amountCents: d.amountCents, reason: "refunded" },
  });
  return { depositId: d.id, effect: "waived-refunded", amountCents: d.amountCents };
}
