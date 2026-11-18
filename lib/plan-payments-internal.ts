import "server-only";
import { randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { DbClient } from "@/lib/rls";
import type { BookingChangeRef } from "@/lib/booking-events-internal";
import { applyOnlineChargeToBookingInTx } from "@/lib/booking-copago-internal";
import { isPublicReservation, isUnpaidPublicPending } from "@/lib/booking-capacity";
import { mpConnectMode } from "@/lib/env";
import { formatARS } from "@/lib/format";
import { resolveChargeAccount } from "@/lib/mp-connect/accounts-internal";
import { effectiveBookingSql, effectiveKindSql, planChargeCreditableSql } from "@/lib/online-charge-effective-sql";
import { chargeFlagsOf } from "@/lib/online-charges-view";
import { cancelLiveLinksForBookingInTx } from "@/lib/payment-links-internal";
import { linkExpiresAt } from "@/lib/payment-links-logic";
import { lockPlanPatient } from "@/lib/plan-lock";
import { canPayPlanDeposit } from "@/lib/plan-deposit-logic";
import { lockPlanDepositsInTx, type PlanDepositLockRow } from "@/lib/plan-deposit-settle-internal";
import {
  PLAN_DEPOSIT_CHARGE_CONCEPT,
  type PlanDepositPaidVia,
  type PlanDepositPayBlock,
  type PlanDepositStatus,
  type PlanDepositSummary,
} from "@/lib/plan-deposit-types";
import type { PlanPricing, PricingBookingStatus, PricingPaymentStatus } from "@/lib/plan-pricing";
import { portalLinkExpiresAt } from "@/lib/portal-payments-logic";
import { publicSurfacesOpenFor } from "@/lib/public-booking-internal";
import { TENANT_ACCESS_SELECT } from "@/lib/tenant-access";
import {
  PLAN_CHARGE_CONCEPT,
  allocatePlanPayment,
  applyPlanCreditToBooking,
  canPayPlan,
  effectivePlanPaymentMode,
  planCoverageLost,
  planLinkAction,
  planPaymentIdempotencyKey,
  planPaymentView,
  planRefundBlocker,
  type AllocBooking,
  type AllocCharge,
  type AllocDeposit,
  type AllocationInput,
  type AllocationPlan,
  type LiveAllocation,
  type PlanNotPayableDetail,
  type PlanPayBlock,
  type PlanProgramStatus,
  type PlanRefundBlocker,
} from "@/lib/plan-payment-logic";

/**
 * [PP-PLANPAY-a] Núcleo del pago del plan (C-PP-M5 del plan §33 §5.3; diseño `wip-20/pp-design-planpay.md` §2, §5, §6 y
 * §8.2, con las enmiendas del gate P1-P7 de su §10, que mandan). Server-only. Lo que decide QUÉ se escribe es puro y vive
 * en `lib/plan-payment-logic.ts` (K-PAY); acá solo se lee bajo los locks, se llama a la regla y se escribe en el orden
 * del contrato. No se duplica ninguna regla de plata: si cambia, cambia allá.
 *
 * Invariante de locks (§6, literal): todo lo que escribe `OnlineChargeAllocation` o cambia el estado de un pago del plan
 * toma, en este orden, `lockPlanPatient(tenantId, patientId)` → `Booking FOR UPDATE` de los turnos del plan (y de los que
 * tienen asignaciones vivas de sus pagos), `ORDER BY id`, una sentencia → `OnlineCharge FOR UPDATE` de los pagos del plan
 * (`ORDER BY id`). Nunca con un lock de cupo tomado DESPUÉS (C2: paciente → cupo → … → filas). El guard de M28 vuelve a
 * tomar turno → cobro `FOR UPDATE` al insertar (M-1 de la revisión): para quien cumple esto es re-entrante.
 *
 * Crédito del plan [E-2]: NO tiene filas. Σ pagos del plan PAID − Σ asignaciones vivas. Se deriva siempre con una
 * sentencia (`planMoneyByProgramInTx`) y nadie lo guarda: así no se puede desincronizar del cobro.
 *
 * Canales: el webhook corre por `prismaService` (BYPASSRLS) y el staff por `runWithRls`; en los dos `tenantId` va a mano
 * en cada WHERE (en prod la conexión de la app también es BYPASSRLS: es la única barrera).
 */

type Tx = DbClient;

// ── Copy (voseo; sin PHI más allá del nombre del paciente, que los avisos de cobro ya llevan; nunca el título del plan) ──

export const PLAN_PAYMENT_NOTICE = {
  paidTitle: (amount: string) => `Pago del plan · ${amount}`,
  paidBody: (who: string, covered: number, creditCents: number) =>
    `${who} · ${covered === 1 ? "1 turno cubierto" : `${covered} turnos cubiertos`}` +
    (creditCents > 0 ? `, ${formatARS(creditCents)} a favor` : ""),
  refundTitle: (amount: string) => `Reintegro del pago del plan · ${amount}`,
  refundBody: (who: string, unmarked: number) =>
    unmarked === 0
      ? `${who} · ningún turno cambió`
      : `${who} · ${unmarked === 1 ? "1 turno vuelve" : `${unmarked} turnos vuelven`} a «por cobrar»`,
} as const;

/** `toggleBilling` (lib/bookings.ts) con un turno que pagó o puede pagar el plan (diseño §3, fila `toggleBilling`). */
export const PLAN_COLLECT_COPY = {
  /**
   * (a) Desmarcar o cambiar el medio de un turno cubierto por el plan. Neutro (CF6b, P0-17): la plata puede ser un pago del
   * plan por Mercado Pago o la seña del plan cobrada en el consultorio (M38).
   */
  coveredByPlan: "Lo pagó el plan: no se puede desmarcar ni cambiar el medio.",
  /** (b) Cobrar a mano un turno de plan con crédito sin aplicar: se cobraría dos veces. */
  creditAvailable: (cents: number) => `El plan tiene ${formatARS(cents)} a favor: aplicalo antes de cobrar.`,
} as const;

// ── Saldo del plan (una sentencia por lote) ─────────────────────────────────────────────────────────────────────────

export type PlanMoney = {
  /**
   * Crédito sin aplicar: Σ fuentes acreditables − Σ sus asignaciones vivas (E-2). Fuentes (C-PSM6): los pagos del plan
   * PAID que aportan crédito y la seña PAID **a mano** (M38). La seña saldada por Mercado Pago no suma acá: su plata es
   * la del pago del plan que la saldó (contarla también sería el doble conteo que C-PSM6 prohíbe).
   */
  creditCents: number;
  /** Σ pagos del plan AUTHORIZED (en proceso; no es Pagado). */
  inProcessCents: number;
  /** Σ plata del plan que entró (asignado + crédito): pagos del plan PAID + la seña PAID a mano (C-PSM6). */
  paidCents: number;
  /** El pago del plan vivo (ACTIVE o AUTHORIZED; el único parcial de M28 deja uno). */
  liveLinkId: string | null;
  /**
   * C-PSM6: la seña del plan (estado, monto, vía). La viva (PENDING o PAID) y, si no hay, la última perdonada (una
   * perdonada no se regenera, D-CF6-B17: el panel puede decir por qué no hay seña). null = el plan nunca tuvo seña.
   */
  deposit: PlanDepositSummary | null;
  /** C-PSM9: Σ de los cargos por ausencia PENDING de los turnos del plan («Debe del plan» = Falta pagar + esto). */
  feesOwedCents: number;
};

const EMPTY_MONEY: PlanMoney = { creditCents: 0, inProcessCents: 0, paidCents: 0, liveLinkId: null, deposit: null, feesOwedCents: 0 };

/**
 * Plata de un lote de planes en UNA sentencia (diseño §2.6: ir por las relaciones de Prisma sumaría dos sentencias por
 * lectura). Es la ÚNICA fuente del crédito, de la seña y de los cargos del plan (C-PSM6): el saldo, el panel, el portal
 * y el link la leen de acá. El crédito se recorta en 0: el guard de M28/M38 impide asignar más de lo cobrado por fuente,
 * así que un negativo solo saldría de una fila rota, y mostrar un «a favor» negativo sería peor que mostrar 0.
 *
 * Fixer de PP-W2 (M4, fail-closed): el crédito cuenta solo los pagos que APORTAN crédito (`planChargeCreditableSql`: sin
 * reintegro pedido ni parcial de MP), y resta solo las asignaciones de ESOS pagos. Antes un pago con un reintegro
 * parcial seguía como «a favor» entero: el staff no podía cobrar a mano («aplicalo antes de cobrar») y el saldo del
 * plan mentía. `paidCents` sigue siendo Σ PAID (lo que entró), como siempre.
 *
 * CF6b (M38, P0-7): la sentencia PARTE DE LOS IDS (`unnest`), no de `"OnlineCharge"`. Antes un plan sin ningún pago
 * online no entraba al mapa: con la seña cobrada en efectivo como única plata, perdía el crédito, la seña y los cargos.
 * Ahora cada id pedido tiene su fila (los ajenos al consultorio dan todo en 0: cada subconsulta filtra `tenantId`).
 * La resta de asignaciones va por LEFT JOIN a las DOS fuentes (C-PSM14): un JOIN interno al cobro dejaba afuera las de
 * la seña y el crédito se inflaba en lo ya asignado.
 */
export async function planMoneyByProgramInTx(tx: Tx, tenantId: string, programIds: readonly string[]): Promise<Map<string, PlanMoney>> {
  const ids = [...new Set(programIds)];
  const out = new Map<string, PlanMoney>();
  if (ids.length === 0) return out;
  const rows = await tx.$queryRaw<
    {
      programId: string;
      paidCents: number;
      inProcessCents: number;
      liveLinkId: string | null;
      creditableCents: number;
      allocatedCents: number;
      depositId: string | null;
      depositStatus: PlanDepositStatus | null;
      depositAmountCents: number | null;
      depositPaidVia: PlanDepositPaidVia | null;
      feesOwedCents: number;
    }[]
  >`
    SELECT x."id" AS "programId",
      (ch."paidCents" + COALESCE(dp."manualPaidCents", 0))::int AS "paidCents",
      ch."inProcessCents",
      ch."liveLinkId",
      (ch."creditableCents" + COALESCE(dp."manualPaidCents", 0))::int AS "creditableCents",
      COALESCE((SELECT sum(a."cents") FROM "OnlineChargeAllocation" a
                  LEFT JOIN "OnlineCharge" p ON p."id" = a."chargeId" AND p."tenantId" = a."tenantId"
                  LEFT JOIN "PlanDeposit" d ON d."id" = a."depositId" AND d."tenantId" = a."tenantId"
                 WHERE a."tenantId" = ${tenantId} AND a."programId" = x."id" AND a."reversedAt" IS NULL
                   AND ((p."status" = 'PAID' AND ${planChargeCreditableSql("p")})
                        OR (d."status" = 'PAID' AND d."paidVia" = 'MANUAL'))), 0)::int AS "allocatedCents",
      dp."id" AS "depositId", dp."status" AS "depositStatus", dp."amountCents" AS "depositAmountCents",
      dp."paidVia" AS "depositPaidVia",
      COALESCE((SELECT sum(f."amountCents" - f."depositAppliedCents") FROM "BookingFee" f
                  JOIN "Booking" b ON b."id" = f."bookingId" AND b."tenantId" = f."tenantId"
                 WHERE f."tenantId" = ${tenantId} AND f."status" = 'PENDING' AND b."programId" = x."id"), 0)::int AS "feesOwedCents"
      FROM unnest(${ids}::text[]) AS x("id")
      CROSS JOIN LATERAL (
        SELECT COALESCE(sum(c."amountCents") FILTER (WHERE c."status" = 'PAID'), 0)::int AS "paidCents",
               COALESCE(sum(c."amountCents") FILTER (WHERE c."status" = 'AUTHORIZED'), 0)::int AS "inProcessCents",
               (array_agg(c."id" ORDER BY c."id") FILTER (WHERE c."status" IN ('ACTIVE', 'AUTHORIZED')))[1] AS "liveLinkId",
               COALESCE(sum(c."amountCents") FILTER (WHERE c."status" = 'PAID' AND ${planChargeCreditableSql("c")}), 0)::int AS "creditableCents"
          FROM "OnlineCharge" c
         WHERE c."tenantId" = ${tenantId} AND c."programId" = x."id" AND c."status" IN ('ACTIVE', 'AUTHORIZED', 'PAID')) ch
      LEFT JOIN LATERAL (
        SELECT d."id", d."status", d."amountCents", d."paidVia",
               CASE WHEN d."status" = 'PAID' AND d."paidVia" = 'MANUAL' THEN d."amountCents" ELSE 0 END AS "manualPaidCents"
          FROM "PlanDeposit" d
         WHERE d."tenantId" = ${tenantId} AND d."programId" = x."id"
         ORDER BY (d."status" IN ('PENDING', 'PAID')) DESC, d."createdAt" DESC, d."id" DESC
         LIMIT 1) dp ON true`;
  for (const r of rows) {
    out.set(r.programId, {
      creditCents: Math.max(0, r.creditableCents - r.allocatedCents),
      inProcessCents: r.inProcessCents,
      paidCents: r.paidCents,
      liveLinkId: r.liveLinkId,
      deposit:
        r.depositId != null && r.depositStatus != null && r.depositAmountCents != null
          ? { id: r.depositId, status: r.depositStatus, amountCents: r.depositAmountCents, paidVia: r.depositPaidVia }
          : null,
      feesOwedCents: r.feesOwedCents,
    });
  }
  return out;
}

export function planMoneyOf(map: ReadonlyMap<string, PlanMoney> | undefined, programId: string): PlanMoney {
  return map?.get(programId) ?? EMPTY_MONEY;
}

// ── Locks (§6) ──────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * La invariante de §6: paciente → turnos del plan (+ los que tienen asignaciones vivas del plan, aunque el turno ya no
 * cuelgue de él) → pagos del plan (+ `chargeIds`, p. ej. el cobro que el webhook está acreditando). Dos sentencias de
 * filas, cada una `ORDER BY id` (Postgres bloquea en el orden del Sort, así dos caminos con la invariante no se cruzan).
 * Los cobros de los TURNOS del plan no se bloquean acá: el que los anula (`cancelLiveLinksForBookingInTx`) ya tiene el
 * turno, y su webhook toma el turno antes que el cobro (M18): mismo orden.
 *
 * CF6b (C-PSM12): el paso 3 es la seña viva del plan (`PlanDeposit FOR UPDATE`, +1 sentencia), entre los turnos y los
 * cobros: el guard de M38 toma turno → seña al insertar una asignación de la seña, y el webhook salda la seña antes de
 * tocar el cobro. La fila bloqueada vuelve en `deposits` (última versión commiteada): el webhook y PSM-DEP deciden con
 * ella sin releerla.
 */
export async function lockPlanMoneyInTx(
  tx: Tx,
  o: { tenantId: string; patientId: string; programId: string; chargeIds?: readonly string[] }
): Promise<{ bookingIds: string[]; deposits: PlanDepositLockRow[]; chargeIds: string[] }> {
  await lockPlanPatient(tx, { tenantId: o.tenantId, patientId: o.patientId });
  const bookings = await tx.$queryRaw<{ id: string }[]>`
    SELECT b."id" FROM "Booking" b
     WHERE b."tenantId" = ${o.tenantId}
       AND (b."programId" = ${o.programId}
            OR b."id" IN (SELECT a."bookingId" FROM "OnlineChargeAllocation" a
                           WHERE a."tenantId" = ${o.tenantId} AND a."programId" = ${o.programId} AND a."reversedAt" IS NULL))
     ORDER BY b."id"
     FOR UPDATE OF b`;
  const deposits = await lockPlanDepositsInTx(tx, { tenantId: o.tenantId, programId: o.programId });
  const extra = [...new Set(o.chargeIds ?? [])];
  const charges = await tx.$queryRaw<{ id: string }[]>`
    SELECT c."id" FROM "OnlineCharge" c
     WHERE c."tenantId" = ${o.tenantId}
       AND ((c."programId" = ${o.programId} AND c."status" IN ('ACTIVE', 'AUTHORIZED', 'PAID')) OR c."id" = ANY(${extra}::text[]))
     ORDER BY c."id"
     FOR UPDATE`;
  return { bookingIds: bookings.map((b) => b.id), deposits, chargeIds: charges.map((c) => c.id) };
}

// ── Estado para la asignación (con los locks tomados) ────────────────────────────────────────────────────────────────

type BookingFactsRow = {
  id: string;
  status: PricingBookingStatus;
  paymentStatus: PricingPaymentStatus;
  copagoCents: number | null;
  onlineDepositCents: number;
  scheduledFor: Date;
  practitionerId: string;
  roomId: string | null;
  attendingAt: Date | null;
  idempotencyKey: string;
  patientId: string | null;
  method: string | null;
  collectedById: string | null;
  legacyMoney: boolean;
  authorized: boolean;
  ownFullPaid: boolean;
  activeChargeIds: string[];
};

export type PlanAllocationState = {
  input: AllocationInput;
  /** Para los refs de realtime de los turnos que se tocan (profesional, horario y sala del turno, FX1a). */
  refOf: Map<string, BookingChangeRef>;
};

const collectedByHandOf = (b: Pick<BookingFactsRow, "paymentStatus" | "method" | "collectedById">) =>
  b.paymentStatus === "PAID" && (b.collectedById != null || (b.method != null && b.method !== "MERCADO_PAGO"));

/**
 * Hechos de los turnos de un plan (todos, también los muertos, + los que tienen asignaciones vivas del plan) en UNA
 * sentencia. `onlineDepositCents` se lee acá, con el turno ya bloqueado: es exactamente el total con el que compara el
 * guard (`booking_online_deposit_total`, M28). Predicados de turno/efecto por el helper efectivo (M26, `[CF5-EFF5]`).
 */
async function bookingFactsInTx(tx: Tx, tenantId: string, where: Prisma.Sql): Promise<BookingFactsRow[]> {
  return tx.$queryRaw<BookingFactsRow[]>`
    SELECT b."id", b."status"::text AS "status", b."paymentStatus"::text AS "paymentStatus", b."copagoCents",
      b."onlineDepositCents", b."scheduledFor", b."practitionerId", b."roomId", b."attendingAt", b."idempotencyKey",
      b."patientId", b."copagoPaymentMethod"::text AS "method", b."copagoCollectedById" AS "collectedById",
      EXISTS (SELECT 1 FROM "Payment" p WHERE p."bookingId" = b."id" AND p."status" IN ('PAID', 'AUTHORIZED')) AS "legacyMoney",
      EXISTS (SELECT 1 FROM "OnlineCharge" c WHERE c."tenantId" = b."tenantId" AND ${effectiveBookingSql("c", Prisma.sql`b."id"`)}
                AND c."status" = 'AUTHORIZED') AS "authorized",
      EXISTS (SELECT 1 FROM "OnlineCharge" c WHERE c."tenantId" = b."tenantId" AND ${effectiveBookingSql("c", Prisma.sql`b."id"`)}
                AND ${effectiveKindSql("c", "FULL")} AND c."status" = 'PAID') AS "ownFullPaid",
      COALESCE((SELECT array_agg(oc."id" ORDER BY oc."id") FROM "OnlineCharge" oc
                 WHERE oc."tenantId" = b."tenantId" AND oc."bookingId" = b."id" AND oc."origin" IN ('LINK', 'TURNERO')
                   AND oc."status" = 'ACTIVE'), ARRAY[]::text[]) AS "activeChargeIds"
      FROM "Booking" b
     WHERE b."tenantId" = ${tenantId} AND ${where}
     ORDER BY b."id"`;
}

function allocBookingOf(b: BookingFactsRow): AllocBooking {
  const inFlight =
    b.authorized ||
    isUnpaidPublicPending({
      status: b.status,
      paymentStatus: b.paymentStatus,
      publicReservation: isPublicReservation({ idempotencyKey: b.idempotencyKey, patientId: b.patientId }),
    });
  return {
    id: b.id,
    status: b.status,
    paymentStatus: b.paymentStatus,
    copagoCents: b.copagoCents,
    onlineDepositCents: b.onlineDepositCents,
    scheduledFor: b.scheduledFor,
    practitionerId: b.practitionerId,
    legacyMoney: b.legacyMoney,
    inFlight,
    activeChargeIds: b.activeChargeIds,
    collectedByHand: collectedByHandOf(b),
    ownFullPaid: b.ownFullPaid,
    attendingAt: b.attendingAt,
  };
}

/**
 * Entrada de `allocatePlanPayment` (K-PAY-2): TODOS los turnos del plan, TODAS las vivas de sus pagos y los pagos PAID
 * con su `refundRequested` (CF5 `requested`: esa plata está por volver y no se consume, §5.2.4). 3 sentencias.
 */
export async function loadPlanAllocationInTx(tx: Tx, o: { tenantId: string; programId: string }): Promise<PlanAllocationState> {
  const { tenantId, programId } = o;
  const facts = await bookingFactsInTx(
    tx,
    tenantId,
    Prisma.sql`(b."programId" = ${programId}
      OR b."id" IN (SELECT a."bookingId" FROM "OnlineChargeAllocation" a
                     WHERE a."tenantId" = ${tenantId} AND a."programId" = ${programId} AND a."reversedAt" IS NULL))`
  );
  // CF6b (M38, C-PSM6): las fuentes van en UNA sentencia (los pagos PAID y la seña viva del plan, `src` las separa) para
  // no sumar una lectura a cada asignación (webhook, E-1, «Aplicar saldo a favor», cancelar el plan). La seña entra
  // PENDING también: `releaseOnPlanCancel` la necesita para `waiveDepositIds` (C-PSM11); fuente es solo PAID a mano, y eso
  // lo decide la regla pura (`allocatePlanPayment`), no este SELECT.
  const sources = await tx.$queryRaw<
    {
      src: "c" | "d";
      id: string;
      amountCents: number;
      at: Date | null;
      createdAt: Date;
      rawPayload: unknown;
      mpPaymentId: string | null;
      status: PlanDepositStatus | null;
      paidVia: PlanDepositPaidVia | null;
    }[]
  >`
    SELECT 'c' AS "src", c."id", c."amountCents", c."approvedAt" AS "at", c."createdAt", c."rawPayload", c."mpPaymentId",
           NULL::text AS "status", NULL::text AS "paidVia"
      FROM "OnlineCharge" c
     WHERE c."tenantId" = ${tenantId} AND c."programId" = ${programId} AND c."status" = 'PAID'
    UNION ALL
    SELECT 'd', d."id", d."amountCents", d."paidAt", d."createdAt", NULL::jsonb, NULL::text, d."status", d."paidVia"
      FROM "PlanDeposit" d
     WHERE d."tenantId" = ${tenantId} AND d."programId" = ${programId} AND d."status" IN ('PENDING', 'PAID')`;
  const charges = sources.filter((s) => s.src === "c");
  const deposits = sources
    .filter((s) => s.src === "d")
    .map((d): AllocDeposit => ({ id: d.id, amountCents: d.amountCents, status: d.status!, paidVia: d.paidVia, paidAt: d.at }));
  // M38: `depositId` también (la regla exige exactamente una fuente por viva: sin él, una asignación de la seña llegaba
  // con `chargeId` NULL y `allocatePlanPayment` tiraba `RangeError`, PSM-T-H2).
  const live = await tx.$queryRaw<LiveAllocation[]>`
    SELECT a."id", a."chargeId", a."depositId", a."bookingId", a."cents" FROM "OnlineChargeAllocation" a
     WHERE a."tenantId" = ${tenantId} AND a."programId" = ${programId} AND a."reversedAt" IS NULL`;
  const refOf = new Map<string, BookingChangeRef>();
  for (const b of facts) {
    refOf.set(b.id, { bookingId: b.id, practitionerId: b.practitionerId, scheduledFor: b.scheduledFor, roomId: b.roomId, kind: "booking" });
  }
  return {
    input: {
      bookings: facts.map(allocBookingOf),
      // `approvedAt` de un PAID nunca es NULL (comprobante de M18); el `createdAt` es solo la red para `validate`.
      charges: charges.map(
        (c): AllocCharge => ({
          id: c.id,
          amountCents: c.amountCents,
          approvedAt: c.at ?? c.createdAt,
          status: "PAID",
          // Fixer de PP-W2 (M4): un reintegro PARCIAL de MP (`refundedCents > 0`) se trata como pedido: no se consume
          // (fail-closed; misma regla que `planChargeCreditableSql` del saldo y de `toggleBilling`).
          refundRequested: ((f) => f.refundState === "requested" || f.refundedCents !== 0)(
            chargeFlagsOf(c.rawPayload, { mpPaymentId: c.mpPaymentId })
          ),
        })
      ),
      deposits,
      live,
    },
    refOf,
  };
}

// ── Escritura de una `AllocationPlan` (orden del contrato de MIG2) ─────────────────────────────────────────────────

export type AppliedAllocation = {
  inserted: number;
  released: number;
  /** Turnos que recibieron alguna asignación (enteros o en parte). */
  coveredBookingIds: string[];
  markedPaid: string[];
  /** Cobros de turno ACTIVE anulados (`collected`, H-MIG2-4): vencer sus preferencias DESPUÉS del commit. */
  cancelledLinkIds: string[];
  creditAfterCents: number;
  /** Turnos escritos (asignación → trigger, mark-paid, links): `afterBookingsCommitted` después del commit. */
  refs: BookingChangeRef[];
  /** Ref de cada turno leído (del plan o con asignaciones): para el realtime de los que tocó OTRA escritura (reversión). */
  allRefs: ReadonlyMap<string, BookingChangeRef>;
};

/**
 * Escribe la salida de la regla pura en el orden de `AllocationPlan` (y de las notas de contrato de MIG2):
 *   1. `releases` → `reversedAt` con el reloj de la BASE (`now()`; sin CHECK `reversedAt ≥ createdAt` a propósito: un
 *      23514 abortaría el webhook) y `'released'`. Antes de insertar: el tope del cobro en el guard cuenta las vivas.
 *   2. `inserts` fila por fila, en orden (el guard suma de a una y toma turno → cobro FOR UPDATE: re-entrante acá).
 *   3. `markPaid` → `mark-paid` del escritor único DESPUÉS de insertar (el guard exige el turno UNPAID/FAILED).
 *   4. `cancelLinks` → los links ACTIVE (FULL o seña, staff o portal, también el TURNERO) de cada turno cubierto, con
 *      `collected` (H-MIG2-4: si no, el plan cubre el turno y el link viejo sigue cobrable → doble pago).
 */
export async function writeAllocationPlanInTx(
  tx: Tx,
  o: { tenantId: string; programId: string; patientId: string; byUserId: string | null; plan: AllocationPlan; refOf: ReadonlyMap<string, BookingChangeRef> }
): Promise<AppliedAllocation> {
  const { tenantId, plan } = o;
  const touched = new Set<string>();
  if (plan.releases.length > 0) {
    const ids = plan.releases.map((r) => r.allocationId);
    await tx.$executeRaw`
      UPDATE "OnlineChargeAllocation"
         SET "reversedAt" = (now() AT TIME ZONE 'UTC'), "reverseReason" = 'released', "reversedByUserId" = ${o.byUserId}
       WHERE "tenantId" = ${tenantId} AND "id" = ANY(${ids}::text[]) AND "reversedAt" IS NULL`;
    for (const r of plan.releases) touched.add(r.bookingId);
  }
  for (const ins of plan.inserts) {
    await tx.onlineChargeAllocation.create({
      data: {
        tenantId,
        // M38: exactamente una fuente (CHECK `OnlineChargeAllocation_source_check`); la regla pura ya la eligió.
        chargeId: ins.chargeId ?? null,
        depositId: ins.depositId ?? null,
        programId: o.programId,
        patientId: o.patientId,
        bookingId: ins.bookingId,
        cents: ins.cents,
        createdByUserId: o.byUserId,
      },
      select: { id: true },
    });
    touched.add(ins.bookingId);
  }
  for (const id of plan.markPaid) {
    // `copagoBasisCents` null: el turno de plan ya tiene su cuota (la asignación lo exige); el COALESCE no la toca.
    await applyOnlineChargeToBookingInTx(tx, { tenantId, bookingId: id, effect: "mark-paid", copagoBasisCents: null });
  }
  const cancelledLinkIds: string[] = [];
  for (const l of plan.cancelLinks) {
    const r = await cancelLiveLinksForBookingInTx(tx, {
      tenantId,
      bookingId: l.bookingId,
      reason: "collected",
      byUserId: o.byUserId,
      includeTurnero: true,
    });
    cancelledLinkIds.push(...r.cancelledChargeIds);
  }
  const refs = [...touched].sort().flatMap((id) => {
    const r = o.refOf.get(id);
    return r ? [r] : [];
  });
  return {
    inserted: plan.inserts.length,
    released: plan.releases.length,
    coveredBookingIds: [...new Set(plan.inserts.map((i) => i.bookingId))],
    markedPaid: plan.markPaid,
    cancelledLinkIds,
    creditAfterCents: plan.creditAfterCents,
    refs,
    allRefs: o.refOf,
  };
}

/**
 * Aplica el crédito del plan a sus turnos (webhook, «Aplicar saldo a favor», E-1 en `commitPlanRowsInTx`, y desde CF6b
 * el cobro a mano de la seña de PSM-DEP). P5: turnos de CUALQUIER profesional del plan. Idempotente (el crédito es
 * derivado: con todo aplicado no escribe nada). M38: reparte de las dos fuentes (pagos PAID y la seña PAID a mano,
 * `depositId`), en el orden de `allocatePlanPayment` (por fecha de cobro; a igual fecha, la seña primero).
 *
 * `locked: true` = el caller YA cumplió la invariante de §6 (el motor, que tomó el paciente; el webhook, que llamó a
 * `lockPlanMoneyInTx`). Sin él, la toma acá (y entonces el caller no puede tener un lock de cupo tomado).
 * `bookingIds` = solo esos turnos reciben (el staff aplicando a UN turno); sin él, greedy por fecha sobre el plan.
 */
export async function applyPlanCreditInTx(
  tx: Tx,
  o: { tenantId: string; programId: string; patientId: string; byUserId: string | null; locked?: true; bookingIds?: readonly string[] }
): Promise<AppliedAllocation> {
  if (!o.locked) await lockPlanMoneyInTx(tx, { tenantId: o.tenantId, patientId: o.patientId, programId: o.programId });
  const state = await loadPlanAllocationInTx(tx, o);
  const plan = o.bookingIds ? applyPlanCreditToBooking({ ...state.input, bookingIds: o.bookingIds }) : allocatePlanPayment(state.input);
  return writeAllocationPlanInTx(tx, { ...o, plan, refOf: state.refOf });
}

/**
 * E-1 (`commitPlanRowsInTx`): el motor ya tiene el lock del paciente y acaba de escribir los turnos. Si el plan nunca
 * cobró nada, UNA sentencia y sale (lo normal: la mayoría de los planes no se pagan por adelantado); si cobró, aplica.
 * El motor no espera a un webhook: el webhook de un pago del plan también toma el paciente primero (§6, carrera 4).
 */
export async function applyPlanCreditAfterCommitRowsInTx(
  tx: Tx,
  o: { tenantId: string; programId: string; patientId: string; byUserId: string | null }
): Promise<AppliedAllocation | null> {
  // CF6b (C-PSM6): la seña cobrada a mano también es plata del plan; misma sentencia (+0). Sin esto, un plan cuya única
  // plata es la seña en efectivo generaba los turnos sin aplicarla ([CF6-PSM-PAY5]).
  const [hit] = await tx.$queryRaw<{ paid: boolean }[]>`
    SELECT (EXISTS (SELECT 1 FROM "OnlineCharge" c
                     WHERE c."tenantId" = ${o.tenantId} AND c."programId" = ${o.programId} AND c."status" = 'PAID')
         OR EXISTS (SELECT 1 FROM "PlanDeposit" d
                     WHERE d."tenantId" = ${o.tenantId} AND d."programId" = ${o.programId}
                       AND d."status" = 'PAID' AND d."paidVia" = 'MANUAL')) AS "paid"`;
  if (!hit?.paid) return null;
  // El paciente ya está tomado (motor); los turnos y los pagos todavía no: se toman acá, DESPUÉS de los locks de agenda
  // del motor y como locks de FILA (orden C2 «… → filas»).
  await lockPlanMoneyInTx(tx, o);
  return applyPlanCreditInTx(tx, { ...o, locked: true });
}

// ── Reversión y cobertura ───────────────────────────────────────────────────────────────────────────────────────────

/**
 * ¿El turno «Pagado con el plan» perdió la cobertura? (§2.4, F15.) Con el turno YA bloqueado por el caller: lee su plata
 * en una sentencia y, si `planCoverageLost`, `unmark-paid` del escritor único (UNPAID sin medio; el copago congelado
 * queda). Lo llaman el consumidor (reintegro de una seña o de un FULL sobre un turno que completó el plan) y
 * `reversePlanChargeInTx`.
 */
export async function recheckPlanCoverageInTx(tx: Tx, o: { tenantId: string; bookingId: string }): Promise<{ unmarked: boolean }> {
  const [b] = await tx.$queryRaw<
    {
      paymentStatus: PricingPaymentStatus;
      copagoCents: number | null;
      onlineDepositCents: number;
      method: string | null;
      collectedById: string | null;
      legacyMoney: boolean;
      ownFullPaid: boolean;
      hasPlanAllocations: boolean;
    }[]
  >`
    SELECT b."paymentStatus"::text AS "paymentStatus", b."copagoCents", b."onlineDepositCents",
      b."copagoPaymentMethod"::text AS "method", b."copagoCollectedById" AS "collectedById",
      EXISTS (SELECT 1 FROM "Payment" p WHERE p."bookingId" = b."id" AND p."status" IN ('PAID', 'AUTHORIZED')) AS "legacyMoney",
      EXISTS (SELECT 1 FROM "OnlineCharge" c WHERE c."tenantId" = b."tenantId" AND ${effectiveBookingSql("c", Prisma.sql`b."id"`)}
                AND ${effectiveKindSql("c", "FULL")} AND c."status" = 'PAID') AS "ownFullPaid",
      EXISTS (SELECT 1 FROM "OnlineChargeAllocation" a WHERE a."tenantId" = b."tenantId" AND a."bookingId" = b."id") AS "hasPlanAllocations"
      FROM "Booking" b
     WHERE b."id" = ${o.bookingId} AND b."tenantId" = ${o.tenantId}`;
  if (!b) return { unmarked: false };
  const lost = planCoverageLost({
    paymentStatus: b.paymentStatus,
    collectedByHand: collectedByHandOf(b),
    ownFullPaid: b.ownFullPaid,
    legacyMoney: b.legacyMoney,
    hasPlanAllocations: b.hasPlanAllocations,
    copagoCents: b.copagoCents,
    onlineDepositCents: b.onlineDepositCents,
  });
  if (!lost) return { unmarked: false };
  const r = await applyOnlineChargeToBookingInTx(tx, { tenantId: o.tenantId, bookingId: o.bookingId, effect: "unmark-paid", copagoBasisCents: null });
  return { unmarked: r.written };
}

/**
 * Pago del plan PAID → REFUNDED (reintegro de la app, uno hecho en MP o un contracargo): TODAS sus asignaciones vivas se
 * revierten con `'refunded'` en la misma tx (D-PLANPAY-5, «gana la realidad»: la plata volvió) y cada turno que pierde
 * la cobertura vuelve a «por cobrar». Revertir es obligatorio acá: si no, la fila sigue «viva» y el crédito derivado la
 * resta. Lo llama solo el consumidor (escritor único del estado del cobro), con la invariante de §6 ya tomada.
 */
export async function reversePlanChargeInTx(
  tx: Tx,
  o: { tenantId: string; chargeId: string }
): Promise<{ reversed: number; bookingIds: string[]; unmarked: string[] }> {
  const rows = await tx.$queryRaw<{ bookingId: string }[]>`
    UPDATE "OnlineChargeAllocation"
       SET "reversedAt" = (now() AT TIME ZONE 'UTC'), "reverseReason" = 'refunded', "reversedByUserId" = NULL
     WHERE "tenantId" = ${o.tenantId} AND "chargeId" = ${o.chargeId} AND "reversedAt" IS NULL
    RETURNING "bookingId"`;
  const bookingIds = [...new Set(rows.map((r) => r.bookingId))].sort();
  const unmarked: string[] = [];
  for (const bookingId of bookingIds) {
    if ((await recheckPlanCoverageInTx(tx, { tenantId: o.tenantId, bookingId })).unmarked) unmarked.push(bookingId);
  }
  return { reversed: rows.length, bookingIds, unmarked };
}

/**
 * Lo que hace el consumidor del webhook con un pago del plan, en su tx, DESPUÉS de escribir el estado del cobro (orden
 * del contrato de MIG2: cobro a PAID primero, porque el guard exige el cobro PAID al insertar):
 *   - sale de PAID (REFUNDED) → `reversePlanChargeInTx`;
 *   - entra a PAID, o salió (lo que quedó de los OTROS pagos del plan puede cubrir lo que se desmarcó) → asignación del
 *     plan entero (`allocatePlanPayment`), que también libera los parciales de turnos muertos y anula los links ACTIVE
 *     de los turnos que cubre (H-MIG2-4);
 *   - entra a PAID → además anula el OTRO pago del plan ACTIVE si lo hay (un link reemplazado que igual se pagó: el vivo
 *     quedó con un monto viejo; si también se paga, entra como duplicado porque su motivo es `collected`).
 * Precondición: `lockPlanMoneyInTx` con el `chargeId` (lo hace el consumidor en lugar del lock del turno).
 */
export async function settlePlanChargeInTx(
  tx: Tx,
  o: { tenantId: string; programId: string; patientId: string; chargeId: string; from: string; to: string }
): Promise<{ applied: AppliedAllocation | null; reversed: { reversed: number; bookingIds: string[]; unmarked: string[] } | null; cancelledPlanLinkIds: string[] }> {
  const enters = o.to === "PAID" && o.from !== "PAID";
  const leaves = o.from === "PAID" && o.to !== "PAID";
  if (!enters && !leaves) return { applied: null, reversed: null, cancelledPlanLinkIds: [] };
  const reversed = leaves ? await reversePlanChargeInTx(tx, { tenantId: o.tenantId, chargeId: o.chargeId }) : null;
  let cancelledPlanLinkIds: string[] = [];
  if (enters) {
    cancelledPlanLinkIds = await cancelLivePlanLinksInTx(tx, {
      tenantId: o.tenantId,
      programId: o.programId,
      exceptChargeId: o.chargeId,
      byUserId: null,
      now: new Date(),
    });
  }
  const applied = await applyPlanCreditInTx(tx, {
    tenantId: o.tenantId,
    programId: o.programId,
    patientId: o.patientId,
    byUserId: null,
    locked: true,
  });
  // Lo que la reversión dejó «por cobrar» y el crédito de otros pagos volvió a cubrir no es «perdido»: el aviso cuenta
  // solo los que siguen sin cubrir.
  if (reversed) {
    const recovered = new Set(applied.markedPaid);
    reversed.unmarked = reversed.unmarked.filter((id) => !recovered.has(id));
  }
  return { applied, reversed, cancelledPlanLinkIds };
}

/**
 * Anula con `collected` el pago del plan ACTIVE (el link vivo; el único parcial de M28 deja uno), menos `exceptChargeId`.
 * 1 sentencia. Devuelve los ids anulados, ordenados: el caller vence sus preferencias DESPUÉS del commit
 * (`expirePreferencesBestEffort`), nunca adentro de la tx.
 *
 * Lo usan el webhook (`settlePlanChargeInTx`: otro pago del plan entró antes, el link vivo quedó con un monto viejo) y,
 * desde CF6b, el cobro a mano de la seña (C-PSM4, PSM-DEP: el link vivo cobraría plata que ya entró por Recepción). Si
 * aun así se paga, el webhook lo trata como duplicado (`collectedLink`) con «Reintegrar». Precondición: la invariante de
 * C-PSM12 tomada (`lockPlanMoneyInTx`: los pagos del plan están bloqueados). Un AUTHORIZED no se toca (MP lo está
 * procesando; lo resuelve su webhook).
 */
export async function cancelLivePlanLinksInTx(
  tx: Tx,
  o: { tenantId: string; programId: string; exceptChargeId?: string | null; byUserId: string | null; now: Date }
): Promise<string[]> {
  const nowIso = o.now.toISOString();
  const except = o.exceptChargeId ?? null;
  const rows = await tx.$queryRaw<{ id: string }[]>`
    UPDATE "OnlineCharge"
       SET "status" = 'CANCELLED', "cancelledAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC'), "cancelledByUserId" = ${o.byUserId},
           "cancelReason" = 'collected', "updatedAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC')
     WHERE "tenantId" = ${o.tenantId} AND "programId" = ${o.programId} AND "status" = 'ACTIVE'
       AND (${except}::text IS NULL OR "id" <> ${except}::text)
    RETURNING "id"`;
  return rows.map((r) => r.id).sort();
}

// ── Link del pago del plan (C-PP-M5, P2, P6, fila 40, B6) ──────────────────────────────────────────────────────────

export type PlanLinkBlocked =
  | { kind: "blocked"; reason: Exclude<PlanPayBlock, "not-payable"> }
  | { kind: "blocked"; reason: "not-payable"; detail: PlanNotPayableDetail }
  | { kind: "blocked"; reason: "not-found" }
  /** La cuenta existe pero quien genera el link no la puede usar (delegación, staff): `error` es el copy. */
  | { kind: "blocked"; reason: "account-gate"; error: string };

export type PlanLinkCreated = {
  kind: "ok";
  chargeId: string;
  publicToken: string;
  amountCents: number;
  /** Un plan que debe más de $ 1.000.000 se cobra en más de un pago (fila 37). */
  capped: boolean;
  /** `reuse` de `planLinkAction`: el link vivo con el mismo monto (no se creó nada). */
  reused: boolean;
  /** Replay de la misma hoja/drawer (misma idempotencyKey): el cobro que ya se creó. */
  replay: boolean;
  expiresAt: Date;
  accountKind: "PRACTITIONER" | "CLINIC";
  /** Anulados en esta tx (el pago del plan reemplazado y los links ACTIVE de los turnos del plan): vencer después. */
  cancelledChargeIds: string[];
};

/**
 * Plata del plan para «Falta pagar», con los turnos YA bloqueados (2 sentencias + la de `planMoneyByProgramInTx`).
 * La cifra sale de `planPaymentView` (K-PAY-2: una sola fórmula). Exportada (INT-W2 de CF6b, PSM-DEP-H2): «Cobrar seña»
 * (`lib/plan-deposits-internal.ts`) usa esta misma lectura en vez de una copia.
 */
export async function planDueInTx(
  tx: Tx,
  o: { tenantId: string; programId: string; status: PlanProgramStatus; pricing: PlanPricing }
): Promise<{ dueCents: number | null; money: PlanMoney }> {
  const sessions = await tx.session.findMany({
    where: { programId: o.programId, archivedAt: null, program: { tenantId: o.tenantId } },
    select: { priceCents: true, completedAt: true },
  });
  const bookings = await tx.booking.findMany({
    where: { tenantId: o.tenantId, programId: o.programId },
    select: { status: true, paymentStatus: true, copagoCents: true, onlineDepositCents: true },
  });
  const money = planMoneyOf(await planMoneyByProgramInTx(tx, o.tenantId, [o.programId]), o.programId);
  const view = planPaymentView({
    pricing: o.pricing,
    sessions: sessions.map((s) => ({ priceCents: s.priceCents, completed: s.completedAt != null })),
    bookings,
    programStatus: o.status,
    planCreditCents: money.creditCents,
    planChargesInProcessCents: money.inProcessCents,
  });
  return { dueCents: view.dueCents, money };
}

export function pricingOfProgram(p: { pricingMode: string | null; pricePerSessionCents: number | null; totalPriceCents: number | null }): PlanPricing {
  if (p.pricingMode === "PER_SESSION" && p.pricePerSessionCents != null) return { mode: "PER_SESSION", pricePerSessionCents: p.pricePerSessionCents };
  if (p.pricingMode === "PACKAGE" && p.totalPriceCents != null) return { mode: "PACKAGE", totalPriceCents: p.totalPriceCents };
  return null;
}

type PlanLinkInput = {
  tenantId: string;
  programId: string;
  via: "staff" | "portal";
  /** Quien lo genera (staff o la cuenta del paciente): el CHECK de forma de M18 exige creador en un LINK. */
  createdByUserId: string;
  /** UUID de la hoja/drawer: replay = el mismo cobro. */
  sheetUuid: string;
  now: Date;
  /** Solo staff: delegación de la cuenta (`linkAccountGate`). null = puede; string = el copy del rechazo. */
  gate?: (account: { kind: "PRACTITIONER" | "CLINIC"; practitionerId: string | null; linksDelegated: boolean }) => string | null;
  /** Solo staff: días de vencimiento del link (default 7, como los links del staff). El portal vence a las 24 h. */
  expiresInDays?: 1 | 3 | 7 | 15 | 30;
};

/**
 * Genera (o reusa) el link del pago del plan, staff o portal, en la tx del caller. El monto lo decide SIEMPRE el server,
 * bajo los locks de §6: lo que falta del pactado (`planPaymentView`), con el tope de $ 1.000.000 (`canPayPlan`).
 *
 *   - P2: plan ACTIVE o COMPLETED con deuda; PAUSED/CANCELLED, archivado, sin precio o sin responsable no.
 *   - P6: `via: "staff"` ignora el modo; `via: "portal"` exige TOTAL o BOTH.
 *   - Fila 40: el staff cobra con la cuenta como los links del staff (sin mirar la política del turnero); el portal
 *     exige la política ≠ OFF, como C-PP-M1 (con OFF no hay cuenta para el paciente: `no-account`).
 *   - Cuenta: la del responsable ACTIVE → la del consultorio con `useClinicAccount` (`resolveChargeAccount`). El guard
 *     de M18/M28 lo vuelve a exigir en el INSERT. `gate` (solo staff) decide la delegación (`linkAccountGate`).
 *   - B6 (`planLinkAction`): un link vivo por plan. Mismo monto y no vencido → `reuse`; si no → anular (`manual`) y crear;
 *     AUTHORIZED → `in-flight`.
 *   - §2.2: los links ACTIVE de los TURNOS del plan se anulan (`manual`): los iba a cubrir el plan.
 *
 * No abre la preferencia ni vence las anuladas: eso va DESPUÉS del commit (`openPaymentLinkPreference`,
 * `expirePreferencesBestEffort`), como en los links del staff.
 */
export async function createPlanPaymentLinkInTx(tx: Tx, o: PlanLinkInput): Promise<PlanLinkCreated | PlanLinkBlocked> {
  const r = await planLinkCoreInTx(tx, o, "plan");
  // `purpose: "plan"` nunca decide con `canPayPlanDeposit`: el rechazo de la seña no puede salir de acá.
  if (r.kind === "blocked" && r.reason === "deposit") throw new Error("createPlanPaymentLinkInTx: rechazo de seña en un pago del plan");
  return r;
}

/** Por qué no sale el link «Seña del plan» (C-PSM5). `deposit` lleva el motivo de `canPayPlanDeposit` (copy: `PLAN_DEPOSIT_COPY.block`). */
export type PlanDepositLinkBlocked =
  | { kind: "blocked"; reason: "deposit"; block: Exclude<PlanDepositPayBlock, "not-payable"> }
  | { kind: "blocked"; reason: "not-payable"; detail: PlanNotPayableDetail }
  | { kind: "blocked"; reason: "not-found" }
  | { kind: "blocked"; reason: "account-gate"; error: string };

/**
 * [CF6-PSM-PAY6] C-PSM5: el link «Seña del plan» (equipo o portal). Es un PAGO DEL PLAN de M28 (`OnlineCharge.programId`,
 * LINK FREE sin turno) por `min(seña, falta pagar)` (`canPayPlanDeposit` → `planDepositRequestedCents`), con concepto
 * `PLAN_DEPOSIT_CHARGE_CONCEPT` = «Seña del plan» (sin título ni servicio, C-PSM13). Mismo núcleo, mismos locks (C-PSM12),
 * misma cuenta, mismo replay e idempotencia que `createPlanPaymentLinkInTx`; cambian la regla, el monto y el concepto:
 *   - el equipo lo genera siempre (sin mirar la política ni `chargeViaMp`); el portal exige MP prendido, política ≠ OFF
 *     y `chargeViaMp` de la foto, sin mirar `planPaymentMode` (D-CF6-B15);
 *   - solo con la seña PENDING (la fila bloqueada en el paso 3: la última versión);
 *   - el link vivo del plan se REUSA solo si es de la seña con el mismo monto; uno del saldo («Saldo del plan») se anula
 *     (`manual`) y se crea el de la seña, como cuando cambia el monto (B6);
 *   - NO anula los links de los turnos del plan (decisión PSM-PAY-D1): la seña cubre las primeras sesiones, no el plan
 *     entero; cuando entra, la asignación anula con `collected` los links de los turnos que cubre (H-MIG2-4), como
 *     cualquier pago del plan.
 * Al pagarse, el webhook salda la seña (`settlePlanDepositForPlanChargeInTx`) y la plata entra al crédito del plan.
 */
export async function createPlanDepositLinkInTx(tx: Tx, o: PlanLinkInput): Promise<PlanLinkCreated | PlanDepositLinkBlocked> {
  const r = await planLinkCoreInTx(tx, o, "deposit");
  if (r.kind === "ok") return r;
  switch (r.reason) {
    case "deposit":
    case "not-payable":
    case "not-found":
    case "account-gate":
      return r;
    default:
      // `canPayPlan` no corre con `purpose: "deposit"`; sus motivos no pueden salir de acá.
      throw new Error(`createPlanDepositLinkInTx: motivo inesperado ${r.reason}`);
  }
}

async function planLinkCoreInTx(
  tx: Tx,
  o: PlanLinkInput,
  purpose: "plan" | "deposit"
): Promise<PlanLinkCreated | PlanLinkBlocked | Extract<PlanDepositLinkBlocked, { reason: "deposit" }>> {
  const { tenantId, programId } = o;
  const program = await tx.treatmentProgram.findFirst({
    where: { id: programId, tenantId },
    select: {
      id: true,
      patientId: true,
      practitionerId: true,
      status: true,
      archivedAt: true,
      pricingMode: true,
      pricePerSessionCents: true,
      totalPriceCents: true,
      paymentMode: true,
      // CF6b: la foto (C-PSM2), para `chargeViaMp` de la seña desde el portal. Columna de la misma lectura.
      planRuleId: true,
    },
  });
  if (!program) return { kind: "blocked", reason: "not-found" };

  // Replay ANTES de las reglas: con el link recién creado, el segundo click vería «hay un link vivo» (el propio).
  const key = planPaymentIdempotencyKey(o.via, programId, o.sheetUuid);
  const replay = await replayPlanLinkByKey(tx, { tenantId, programId, key, userId: o.createdByUserId });
  if (replay) return replay;

  // Fixer de PP-W2: desde el PORTAL, con el consultorio suspendido o cerrado no se genera nada (BO2-D: las superficies
  // sin Actor no escriben), como CXL, RSC y el pago de un turno. Para el paciente es «sin pagos online» (`mp-off`). El
  // staff sigue pudiendo (su acceso lo decide la sesión del panel).
  if (o.via === "portal") {
    const t = await tx.tenant.findFirst({ where: { id: tenantId }, select: TENANT_ACCESS_SELECT });
    if (!t || !publicSurfacesOpenFor(t, o.now)) {
      return purpose === "deposit" ? { kind: "blocked", reason: "deposit", block: "mp-off" } : { kind: "blocked", reason: "mp-off" };
    }
  }

  const locked = await lockPlanMoneyInTx(tx, { tenantId, patientId: program.patientId, programId });
  const pricing = pricingOfProgram(program);
  const { dueCents } = await planDueInTx(tx, { tenantId, programId, status: program.status as PlanProgramStatus, pricing });

  // En proceso (§2.2): un pago del plan o un cobro de un turno del plan AUTHORIZED (MP retiene plata que puede entrar).
  const [flight] = await tx.$queryRaw<{ inFlight: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM "OnlineCharge" c
       WHERE c."tenantId" = ${tenantId} AND c."status" = 'AUTHORIZED'
         AND (c."programId" = ${programId}
              OR EXISTS (SELECT 1 FROM "Booking" b WHERE b."tenantId" = ${tenantId} AND b."programId" = ${programId}
                           AND ${effectiveBookingSql("c", Prisma.sql`b."id"`)}))) AS "inFlight"`;

  const policy = await tx.bookingPaymentPolicy.findUnique({
    where: { tenantId },
    select: { mode: true, useClinicAccount: true, planPaymentMode: true },
  });
  const account = program.practitionerId
    ? await resolveChargeAccount({ tenantId, practitionerId: program.practitionerId, useClinicAccount: policy?.useClinicAccount ?? false })
    : null;
  const programFacts = {
    status: program.status as PlanProgramStatus,
    archived: program.archivedAt != null,
    hasPrice: pricing != null,
    practitionerId: program.practitionerId,
  };
  let decision: { amountCents: number; capped: boolean };
  if (purpose === "deposit") {
    // La seña viva, bloqueada en el paso 3 (C-PSM12). +1 sentencia SOLO desde el portal con foto: `chargeViaMp`.
    const dep = locked.deposits.find((d) => d.status === "PENDING") ?? locked.deposits[0] ?? null;
    const rule =
      o.via === "portal" && program.planRuleId
        ? await tx.planPolicyRule.findFirst({ where: { id: program.planRuleId, tenantId }, select: { chargeViaMp: true } })
        : null;
    const d = canPayPlanDeposit({
      via: o.via,
      connectMode: mpConnectMode(),
      accountActive: !!account && account.status === "ACTIVE",
      policyMode: policy?.mode ?? null,
      ruleChargeViaMp: rule?.chargeViaMp ?? false,
      program: programFacts,
      deposit: dep ? { status: dep.status, amountCents: dep.amountCents } : null,
      dueCents,
      inFlight: !!flight?.inFlight,
    });
    if (!d.ok) {
      return d.reason === "not-payable"
        ? { kind: "blocked", reason: "not-payable", detail: d.detail }
        : { kind: "blocked", reason: "deposit", block: d.reason };
    }
    decision = { amountCents: d.amountCents, capped: false };
  } else {
    // Fila 40: el portal cobra como el turnero (política OFF o sin fila = no se cobra online desde el portal).
    const portalPolicyOff = o.via === "portal" && (!policy || policy.mode === "OFF");
    const d = canPayPlan({
      via: o.via,
      connectMode: mpConnectMode(),
      accountActive: !!account && account.status === "ACTIVE" && !portalPolicyOff,
      program: programFacts,
      mode: effectivePlanPaymentMode(policy?.planPaymentMode, program.paymentMode),
      dueCents,
      inFlight: !!flight?.inFlight,
    });
    if (!d.ok) {
      return d.reason === "not-payable" ? { kind: "blocked", reason: "not-payable", detail: d.detail } : { kind: "blocked", reason: d.reason };
    }
    decision = { amountCents: d.amountCents, capped: d.capped };
  }
  // Las dos reglas dan ok solo con cuenta ACTIVE y responsable (si no, `no-account` / `no-practitioner`).
  const acc = account!;
  if (o.gate) {
    const error = o.gate({ kind: acc.kind, practitionerId: acc.practitionerId, linksDelegated: acc.linksDelegated });
    if (error) return { kind: "blocked", reason: "account-gate", error };
  }

  const concept = purpose === "deposit" ? PLAN_DEPOSIT_CHARGE_CONCEPT : PLAN_CHARGE_CONCEPT;
  const liveRow = await tx.onlineCharge.findFirst({
    where: { tenantId, programId, status: { in: ["ACTIVE", "AUTHORIZED"] } },
    select: {
      id: true,
      status: true,
      amountCents: true,
      expiresAt: true,
      publicToken: true,
      concept: true,
      mpAccount: { select: { kind: true } },
    },
  });
  let action = planLinkAction({
    liveLink: liveRow ? { id: liveRow.id, status: liveRow.status as "ACTIVE" | "AUTHORIZED", amountCents: liveRow.amountCents, expiresAt: liveRow.expiresAt } : null,
    amountCents: decision.amountCents,
    now: o.now,
  });
  // CF6b (C-PSM5): el link vivo se reusa solo si es del MISMO propósito (concepto). Uno del saldo con el mismo monto que
  // la seña (o al revés) se reemplaza: el paciente vería un concepto que no es lo que se le pidió.
  if (action.action === "reuse" && liveRow && liveRow.concept !== concept) action = { action: "create", cancelChargeId: liveRow.id };
  if (action.action === "blocked") {
    return purpose === "deposit" ? { kind: "blocked", reason: "deposit", block: "in-flight" } : { kind: "blocked", reason: "in-flight" };
  }
  if (action.action === "reuse" && liveRow?.publicToken) {
    return {
      kind: "ok",
      chargeId: liveRow.id,
      publicToken: liveRow.publicToken,
      amountCents: liveRow.amountCents,
      capped: decision.capped,
      reused: true,
      replay: false,
      expiresAt: liveRow.expiresAt,
      accountKind: liveRow.mpAccount.kind,
      cancelledChargeIds: [],
    };
  }

  const cancelled: string[] = [];
  const nowIso = o.now.toISOString();
  const replaceId = action.action === "create" ? action.cancelChargeId : liveRow?.id ?? null;
  if (replaceId) {
    // `manual` (como `PORTAL_REPLACED_LINK_REASON`): el link quedó con un monto viejo o vencido por reloj.
    const n = await tx.$executeRaw`
      UPDATE "OnlineCharge"
         SET "status" = 'CANCELLED', "cancelledAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC'),
             "cancelledByUserId" = ${o.createdByUserId}, "cancelReason" = 'manual',
             "updatedAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC')
       WHERE "id" = ${replaceId} AND "tenantId" = ${tenantId} AND "status" = 'ACTIVE'`;
    if (n > 0) cancelled.push(replaceId);
  }
  if (purpose === "plan") {
    // §2.2: los links ACTIVE de los turnos del plan los iba a cubrir este pago (los turnos ya están bloqueados). La seña
    // no (PSM-PAY-D1, ver `createPlanDepositLinkInTx`).
    const bookingLinks = await tx.$queryRaw<{ id: string }[]>`
      UPDATE "OnlineCharge"
         SET "status" = 'CANCELLED', "cancelledAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC'),
             "cancelledByUserId" = ${o.createdByUserId}, "cancelReason" = 'manual',
             "updatedAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC')
       WHERE "tenantId" = ${tenantId} AND "origin" = 'LINK' AND "status" = 'ACTIVE'
         AND "bookingId" IN (SELECT b."id" FROM "Booking" b WHERE b."tenantId" = ${tenantId} AND b."programId" = ${programId})
      RETURNING "id"`;
    cancelled.push(...bookingLinks.map((r) => r.id));
  }

  const token = randomBytes(16).toString("base64url");
  const expiresAt = o.via === "portal" ? portalLinkExpiresAt(o.now) : linkExpiresAt(o.now, o.expiresInDays);
  const created = await tx.onlineCharge.create({
    data: {
      tenantId,
      origin: "LINK",
      kind: "FREE",
      mpAccountId: acc.id,
      // El responsable del plan (guard de M28: Caja le atribuye la plata a la cuenta que cobró).
      practitionerId: program.practitionerId!,
      patientId: program.patientId,
      bookingId: null,
      programId,
      amountCents: decision.amountCents,
      copagoBasisCents: null,
      // C-PP6 / C-PSM13: sin servicio ni título del plan (pueden ser datos clínicos).
      concept,
      publicToken: token,
      expiresAt,
      idempotencyKey: key,
      createdByUserId: o.createdByUserId,
    },
    select: { id: true },
  });
  return {
    kind: "ok",
    chargeId: created.id,
    publicToken: token,
    amountCents: decision.amountCents,
    capped: decision.capped,
    reused: false,
    replay: false,
    expiresAt,
    accountKind: acc.kind,
    cancelledChargeIds: cancelled.sort(),
  };
}

/** El cobro de esta hoja (misma key, mismo plan y mismo creador). Otro usuario con la misma key no recibe el ajeno. */
export async function replayPlanLinkByKey(
  tx: Tx,
  o: { tenantId: string; programId: string; key: string; userId: string }
): Promise<PlanLinkCreated | null> {
  const prev = await tx.onlineCharge.findFirst({
    where: { tenantId: o.tenantId, idempotencyKey: o.key, origin: "LINK" },
    select: {
      id: true,
      programId: true,
      publicToken: true,
      amountCents: true,
      expiresAt: true,
      createdByUserId: true,
      mpAccount: { select: { kind: true } },
    },
  });
  if (!prev || prev.programId !== o.programId || prev.createdByUserId !== o.userId || !prev.publicToken) return null;
  return {
    kind: "ok",
    chargeId: prev.id,
    publicToken: prev.publicToken,
    amountCents: prev.amountCents,
    capped: false,
    reused: true,
    replay: true,
    expiresAt: prev.expiresAt,
    accountKind: prev.mpAccount.kind,
    cancelledChargeIds: [],
  };
}

// ── Reintegro del pago del plan (§5, P1, fila 14) — para la rama del plan de `beginChargeRefundInTx` (CXL) ─────────

/**
 * Chequeo del reintegro TOTAL de un pago del plan (P1: el parcial es M29), con la invariante de §6. CXL lo llama en
 * `beginChargeRefundInTx` ANTES de bloquear el cobro (paciente → turnos → cobro: el mismo orden del webhook). El permiso
 * (dueño de la cuenta, CF5) lo sigue decidiendo `refundBlocker`/`refundPermission`: esto solo agrega `plan-consumed`.
 * P5-d / fila 14: mira las asignaciones de CUALQUIER profesional (una sesión realizada por otro también bloquea).
 * `programId` null = no es un pago del plan (el caller sigue como siempre).
 */
export async function planRefundCheckInTx(
  tx: Tx,
  o: { tenantId: string; chargeId: string; now: Date }
): Promise<{ programId: string | null; blocker: PlanRefundBlocker | null; assignedCents: number; creditCents: number; bookings: number }> {
  const c = await tx.onlineCharge.findFirst({
    where: { id: o.chargeId, tenantId: o.tenantId },
    select: { programId: true, patientId: true, amountCents: true },
  });
  if (!c?.programId) return { programId: null, blocker: null, assignedCents: 0, creditCents: 0, bookings: 0 };
  await lockPlanMoneyInTx(tx, { tenantId: o.tenantId, patientId: c.patientId, programId: c.programId, chargeIds: [o.chargeId] });
  const live = await tx.$queryRaw<{ bookingId: string; cents: number }[]>`
    SELECT a."bookingId", a."cents" FROM "OnlineChargeAllocation" a
     WHERE a."tenantId" = ${o.tenantId} AND a."chargeId" = ${o.chargeId} AND a."reversedAt" IS NULL`;
  const assignedCents = live.reduce((t, a) => t + a.cents, 0);
  const ids = [...new Set(live.map((a) => a.bookingId))];
  const facts = ids.length > 0 ? await bookingFactsInTx(tx, o.tenantId, Prisma.sql`b."id" = ANY(${ids}::text[])`) : [];
  const blocker = planRefundBlocker(
    facts.map((b) => {
      const a = allocBookingOf(b);
      return {
        status: a.status,
        paymentStatus: a.paymentStatus,
        collectedByHand: !!a.collectedByHand,
        scheduledFor: a.scheduledFor,
        attendingAt: b.attendingAt,
        ownFullPaid: a.ownFullPaid,
        legacyMoney: a.legacyMoney,
        inFlight: a.inFlight,
      };
    }),
    o.now
  );
  return { programId: c.programId, blocker, assignedCents, creditCents: Math.max(0, c.amountCents - assignedCents), bookings: ids.length };
}

/**
 * [PP-STAFF3] Hallazgo 107: la LECTURA de «Reintegrar» (Cobros, Facturación del paciente) con la misma regla que
 * `planRefundCheckInTx`, para un lote de pagos del plan y SIN locks (es una vista: la action vuelve a correr la regla
 * bajo la invariante de §6). Sin esto el botón se ofrecía, al Titular con la cuenta del consultorio se le pedía la
 * verificación en dos pasos y recién después el server decía «plan-consumed».
 *
 * Mismos hechos que el chequeo real (`bookingFactsInTx` + `allocBookingOf` + `planRefundBlocker`), así la vista y la
 * action no pueden divergir. 2 sentencias, solo si el lote trae pagos del plan PAID (el caller filtra); 0 si no.
 */
export async function planConsumedChargeIdsInTx(
  tx: Tx,
  tenantId: string,
  chargeIds: readonly string[],
  now: Date
): Promise<Set<string>> {
  const ids = [...new Set(chargeIds)];
  const out = new Set<string>();
  if (ids.length === 0) return out;
  const live = await tx.$queryRaw<{ chargeId: string; bookingId: string }[]>`
    SELECT a."chargeId", a."bookingId" FROM "OnlineChargeAllocation" a
     WHERE a."tenantId" = ${tenantId} AND a."chargeId" = ANY(${ids}::text[]) AND a."reversedAt" IS NULL`;
  if (live.length === 0) return out;
  const bookingIds = [...new Set(live.map((a) => a.bookingId))];
  const facts = new Map(
    (await bookingFactsInTx(tx, tenantId, Prisma.sql`b."id" = ANY(${bookingIds}::text[])`)).map((b) => [b.id, b] as const)
  );
  const byCharge = new Map<string, BookingFactsRow[]>();
  for (const a of live) {
    const b = facts.get(a.bookingId);
    // Un turno que no se leyó (no debería: la FK compuesta lo exige) cuenta como consumido: fail-closed, el botón no sale.
    if (!b) {
      out.add(a.chargeId);
      continue;
    }
    const list = byCharge.get(a.chargeId) ?? [];
    list.push(b);
    byCharge.set(a.chargeId, list);
  }
  for (const [chargeId, rows] of byCharge) {
    const blocker = planRefundBlocker(
      rows.map((b) => {
        const a = allocBookingOf(b);
        return {
          status: a.status,
          paymentStatus: a.paymentStatus,
          collectedByHand: !!a.collectedByHand,
          scheduledFor: a.scheduledFor,
          attendingAt: b.attendingAt,
          ownFullPaid: a.ownFullPaid,
          legacyMoney: a.legacyMoney,
          inFlight: a.inFlight,
        };
      }),
      now
    );
    if (blocker) out.add(chargeId);
  }
  return out;
}

/**
 * [E-4] Reprecio a «sin precio» con pagos del plan → `has-plan-payments` (handoff a `repricePlanInTx`). +1 sentencia.
 * CF6b (C-PSM11): una seña PAID (a mano o por MP) también es un pago del plan: sin precio no habría contra qué
 * imputarla. Misma sentencia (+0). Una seña PENDING no cuenta: el reprecio la perdona (`planDepositOnUnprice`, PSM-PLAN).
 */
export async function planHasPaymentsInTx(tx: Tx, tenantId: string, programId: string): Promise<boolean> {
  const [r] = await tx.$queryRaw<{ paid: boolean }[]>`
    SELECT (EXISTS (SELECT 1 FROM "OnlineCharge" c
                     WHERE c."tenantId" = ${tenantId} AND c."programId" = ${programId} AND c."status" IN ('PAID', 'AUTHORIZED'))
         OR EXISTS (SELECT 1 FROM "PlanDeposit" d
                     WHERE d."tenantId" = ${tenantId} AND d."programId" = ${programId} AND d."status" = 'PAID')) AS "paid"`;
  return !!r?.paid;
}
