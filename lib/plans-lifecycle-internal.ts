import "server-only";
import { Prisma, type Role } from "@prisma/client";
import type { DbClient } from "@/lib/rls";
import { revalidatePath } from "next/cache";
import { runWithRls } from "@/lib/rls";
import { ForbiddenError, type Actor } from "@/lib/session";
import { capabilitiesForMembership, MEMBER_ACCESS_SELECT, type Capability } from "@/lib/capabilities";
import { isClinicalMember } from "@/lib/roles";
import { auditInTx } from "@/lib/audit";
import { lockPlanPatient, planPatientLockKey, withTxConflictRetry } from "@/lib/plan-lock";
import { assertPlanManageInTx } from "@/lib/plan-authz-internal";
import { planTeamInTx } from "@/lib/clinical-grants-internal";
import { lockTenantLocationsShared } from "@/lib/location-lock";
import { cancelBookingsInTx } from "@/lib/bookings-cancel-internal";
import { closeSourceFor } from "@/lib/booking-close-logic";
import { bookingHasMoney } from "@/lib/plan-pricing";
import { assertProgramInvariantsInTx, ProgramInvariantViolation } from "@/lib/plan-invariants-internal";
import { afterBookingsCommitted, type BookingChangeRef } from "@/lib/booking-events-internal";
import { applyOnlineChargeToBookingInTx } from "@/lib/booking-copago-internal";
import { formatARS } from "@/lib/format";
import { expirePreferencesBestEffort } from "@/lib/mp-connect/account-client";
import { releaseOnPlanCancel } from "@/lib/plan-payment-logic";
import { loadPlanAllocationInTx, lockPlanMoneyInTx, writeAllocationPlanInTx } from "@/lib/plan-payments-internal";
import { PLAN_DEPOSIT_CHARGE_CONCEPT } from "@/lib/plan-deposit-types";
import type { BookingChangeBy } from "@/lib/push-events-logic";
import {
  PLAN_LIFECYCLE_COPY,
  canRestoreProgram,
  decideProgramArchive,
  decideProgramTransition,
  patientArchivePlanTarget,
  programTransition,
  type FutureBookingsAction,
  type PatientArchivePlansAction,
  type ProgramStatusValue,
  type ProgramTransitionRule,
} from "@/lib/plans-lifecycle-state";
import type {
  ArchivePlanResult,
  ChangePlanStatusResult,
  PlanBookingsOutcome,
  PlanFail,
  PlanNeedsConfirmationFail,
  PlanStaleFail,
  PlanStatusChangePreview,
  RestorePlanResult,
  UpdatePlanDetailsResult,
} from "@/lib/plans-edit-types";
import type { z } from "zod";
import type { PlanStatusChangePreviewSchema } from "@/lib/plans-edit-types";

type PlanStatusChangePreviewInputParsed = z.output<typeof PlanStatusChangePreviewSchema>;

/**
 * Ciclo de vida del plan (S15, ES2b · P2.2) — primitivas de tx, server-only.
 * Las consumen `lib/plans-lifecycle.ts` (actions nuevas), los exports legacy
 * de `lib/programs.ts` (que delegan hasta que ES3/S27a los retire) y L9 en
 * `lib/patients.ts` (archivar un paciente pausa sus planes).
 *
 * La TABLA de transiciones es pura (`lib/plans-lifecycle-state.ts`); acá vive
 * lo que necesita datos: qué turnos son futuros, cancelarlos, la
 * re-validación de refs al reactivar, el CAS y el audit.
 *
 * Orden de locks (C2, literal): (0) `lockPlanPatient` PRIMERO → (2)
 * `lockTenantLocationsShared` (solo al reactivar) → (3) filas Booking (`FOR
 * UPDATE` id asc, adentro de `cancelBookingsInTx`) → TreatmentProgram, con el
 * CAS de `updatedAt` AL FINAL. Ninguna de estas funciones toma lock de cupo:
 * cancelar libera cupo, no lo ocupa (C2: "`cancelBookingsInTx` no toma cupo").
 *
 * Plata (PD-08 / P6): un turno con cobro registrado NUNCA se cancela ni se
 * saca del plan acá: `cancelBookingsInTx` lo saltea (`has-payment`) con el
 * mismo criterio que `bookingHasMoney`, y se reporta en `withPayment` ("2
 * tienen un cobro registrado y no se tocan", C13).
 *
 * Realtime (enmienda): estas funciones DEVUELVEN `refs` y nunca emiten; el
 * caller llama `afterBookingsCommitted` una vez, después del commit.
 *
 * Nada de acá gatea: el caller ya corrió `assertPlanManageInTx` (o, en L9, el
 * gate `full` de archivar el paciente).
 */

// ─── Errores que fuerzan rollback ─────────────────────────────────────────────

/**
 * CAS perdido: alguien cambió el plan entre que la UI lo mostró y este write
 * (o entre la lectura y el UPDATE). Se TIRA (no se devuelve) porque para
 * entonces la tx pudo haber cancelado turnos: devolver haría COMMIT de una
 * cancelación sin el cambio de estado que la justificaba.
 */
export class PlanLifecycleStale extends Error {
  constructor() {
    super(PLAN_LIFECYCLE_COPY.stale);
    this.name = "PlanLifecycleStale";
  }
}

/** Rechazo de datos con copy accionable (reactivar con sede archivada, responsable que ya no es miembro). */
export class PlanLifecycleRejected extends Error {
  constructor(
    message: string,
    public readonly field?: string
  ) {
    super(message);
    this.name = "PlanLifecycleRejected";
  }
}

// ─── Lectura ─────────────────────────────────────────────────────────────────

export type LifecycleProgramRow = {
  id: string;
  patientId: string;
  status: ProgramStatusValue;
  archivedAt: Date | null;
  updatedAt: Date;
  practitionerId: string | null;
  locationId: string | null;
};

const PROGRAM_SELECT = {
  id: true,
  patientId: true,
  status: true,
  archivedAt: true,
  updatedAt: true,
  practitionerId: true,
  locationId: true,
} satisfies Prisma.TreatmentProgramSelect;

/** El plan con `tenantId` a mano (prod = BYPASSRLS: es la única barrera). null = no existe o es ajeno. */
export async function loadLifecycleProgramInTx(
  tx: DbClient,
  tenantId: string,
  programId: string
): Promise<LifecycleProgramRow | null> {
  return tx.treatmentProgram.findFirst({ where: { id: programId, tenantId }, select: PROGRAM_SELECT });
}

/** Rol + capabilities del actor leídos en la tx (una query; el rol hace falta para restaurar). */
export async function actorRoleAndCapsInTx(
  tx: DbClient,
  actor: Actor
): Promise<{ role: Role | null; caps: ReadonlySet<Capability> }> {
  const m = await tx.membership.findUnique({
    where: { userId_tenantId: { userId: actor.userId, tenantId: actor.tenantId } },
    // PL-1 (H-PL1): la fila del MIEMBRO (rol + si atiende + delegaciones), no solo el rol.
    select: MEMBER_ACCESS_SELECT,
  });
  return { role: m?.role ?? null, caps: capabilitiesForMembership(m) };
}

/** `expectedUpdatedAt` (ISO de la UI) contra la fila: igualdad al ms. */
export function sameInstant(expectedIso: string, actual: Date): boolean {
  return Date.parse(expectedIso) === actual.getTime();
}

// ─── Turnos futuros (D7) ─────────────────────────────────────────────────────

export type FutureProgramBooking = { id: string; hasMoney: boolean };

/**
 * Turnos FUTUROS ACTIVOS del plan (D7: "¿Qué hacemos con los 6 turnos que
 * quedan?"): `programId` = el plan, PENDING/CONFIRMED, `scheduledFor > now`.
 * Los pasados impagos no son "los que quedan": son de Seguimiento/Recepción
 * (Ausente o Atendido), no del ciclo de vida del plan.
 */
export async function loadFutureProgramBookingsInTx(
  tx: DbClient,
  o: { tenantId: string; programId: string; now: Date }
): Promise<FutureProgramBooking[]> {
  const rows = await tx.booking.findMany({
    where: {
      tenantId: o.tenantId,
      programId: o.programId,
      status: { in: ["PENDING", "CONFIRMED"] },
      scheduledFor: { gt: o.now },
    },
    // T5 (TP-2g/TP-2i): `onlineDepositCents` = seña online cobrada, cuenta como plata (escalar, 0 sentencias).
    select: { id: true, paymentStatus: true, insurerPaidAt: true, onlineDepositCents: true, payment: { select: { status: true } } },
    orderBy: { id: "asc" },
  });
  return rows.map((r) => ({ id: r.id, hasMoney: bookingHasMoney(r) }));
}

export function countFutureBookings(rows: ReadonlyArray<FutureProgramBooking>): { unpaid: number; withPayment: number } {
  const withPayment = rows.filter((r) => r.hasMoney).length;
  return { unpaid: rows.length - withPayment, withPayment };
}

/**
 * D7 adentro de la tx: `cancel` cancela los futuros impagos con
 * `cancelBookingsInTx` (lockea Booking `FOR UPDATE` id asc, re-chequea el cobro
 * bajo lock y audita cada uno en la misma tx); `keep` no toca nada. Los que
 * tienen cobro quedan siempre ("no se tocan").
 *
 * `withPayment` sale de lo que `cancelBookingsInTx` vio BAJO LOCK (no de la
 * lectura previa): si un webhook de MP marcó el pago entre las dos, el turno
 * queda y se cuenta como con cobro.
 */
export async function applyFutureBookingsInTx(
  tx: DbClient,
  actor: Actor,
  o: {
    programId: string;
    action: FutureBookingsAction;
    now: Date;
    reason: string;
    /**
     * [PP-PLANPAY-b] P7: la transición es a CANCELLED. Cancela también los futuros CON plata y libera lo asignado por
     * los pagos del plan (ver `cancelPlanFutureWithMoneyInTx`). Pausar no lo pasa (pausar no es cancelar, §10.7).
     */
    planCancel?: { patientId: string };
  }
): Promise<{ outcome: PlanBookingsOutcome; refs: BookingChangeRef[]; planMoney?: PlanCancelMoney }> {
  if (o.planCancel && o.action === "cancel") {
    return cancelPlanFutureWithMoneyInTx(tx, actor, { programId: o.programId, patientId: o.planCancel.patientId, now: o.now, reason: o.reason });
  }
  const future = await loadFutureProgramBookingsInTx(tx, { tenantId: actor.tenantId, programId: o.programId, now: o.now });
  const counts = countFutureBookings(future);
  if (o.action === "keep" || future.length === 0) {
    return { outcome: { cancelled: 0, kept: counts.unpaid, withPayment: counts.withPayment }, refs: [] };
  }
  const res = await cancelBookingsInTx(tx, {
    tenantId: actor.tenantId,
    bookingIds: future.filter((b) => !b.hasMoney).map((b) => b.id),
    reason: o.reason,
    actorId: actor.userId ?? null,
    cancelSource: closeSourceFor("plan-future"),
    auditAction: "booking.cancel.plan",
  });
  const lateMoney = res.skipped.filter((s) => s.reason === "has-payment").length;
  // `not-active`/`not-found`: otro camino lo canceló o atendió entre la
  // lectura y el lock; ya no es "un turno que queda", no se cuenta.
  return {
    outcome: { cancelled: res.cancelled.length, kept: 0, withPayment: counts.withPayment + lateMoney },
    // FX1a (SV08-gap): la sala viaja en el ref. Sin ella, la vista «Por sala» y
    // la Sala de Espera no se enteraban de que el plan canceló el turno.
    refs: res.cancelled.map((b) => ({
      bookingId: b.id,
      practitionerId: b.practitionerId,
      scheduledFor: b.scheduledFor,
      roomId: b.roomId,
      // CF4 (A.4): cancelar/pausar/archivar el plan (o archivar el paciente) cancela sus turnos futuros impagos →
      // push «Se cancelaron N turnos tuyos» al profesional, uno por commit.
      notify: "cancelled" as const,
    })),
  };
}

// ─── P7: cancelar el plan con plata (PP-PLANPAY-b) ───────────────────────────

/** [PP-PLANPAY-b] Lo que P7 hizo con la plata al cancelar el plan (para el aviso, el audit y STAFF3). */
export type PlanCancelMoney = {
  /** Asignaciones de pagos del plan liberadas (`'released'`): la plata volvió al crédito del plan. */
  released: number;
  releasedCents: number;
  /** Turnos «Pagado con el plan» que volvieron a impagos antes de cancelarse. */
  unmarkedPaid: number;
  /** Fila 18 (M-2, default a): el crédito se aplicó a realizados impagos del mismo plan. */
  coveredBookings: number;
  /** «A favor» del plan después de todo (reintegro total si nada se consumió: P1). */
  creditAfterCents: number;
  /** P7-a: turnos cancelados con plata PROPIA (seña, cobro a mano, OS, legado o un pago en vuelo): «Plata a resolver». */
  moneyToResolve: string[];
  /**
   * Cobros anulados en la tx que hay que vencer en MP después del commit: los links `collected` de la fila 18 y
   * (PP-W3F1, M1) los ACTIVE de los turnos que el plan canceló (`booking_cancelled`).
   */
  expireChargeIds: string[];
  /**
   * CF6b C-PSM11: señas PENDING que pasaron a WAIVED `plan_closed` en esta tx (0 o 1: una viva por plan). Con P7 en
   * curso lo decide `releaseOnPlanCancel(...).waiveDepositIds` con las señas bloqueadas; `applyProgramTransitionInTx`
   * no la vuelve a buscar.
   */
  depositsWaived: number;
};

/**
 * CF6b C-PSM11 (cancelar o archivar el plan, repreciar a «sin precio»; desde CF6d también finalizarlo, W2-REV-7): la seña
 * PENDING del plan → WAIVED `plan_closed`,
 * en UNA sentencia y en la tx del cierre. `ids` = las que ya decidió `releaseOnPlanCancel` bajo `lockPlanMoneyInTx`
 * (vacío → 0 sentencias); sin `ids`, la del plan que siga PENDING (el UPDATE toma el lock de fila: paso 3 de C-PSM12,
 * con `lockPlanPatient` ya tomado por el caller, así que ningún cobro ni webhook de la seña corre en paralelo).
 * Sin `waivedByUserId` (columna NULL = «el sistema», M38): la perdona el cierre del plan, no una persona; quién cerró el
 * plan queda en el audit del plan. El `status = 'PENDING'` del WHERE repite lo decidido (una PAID nunca se perdona acá:
 * `plan_deposit_guard` lo rechazaría igual). Devuelve cuántas perdonó.
 */
export async function waivePlanDepositsOnCloseInTx(
  tx: DbClient,
  o: { tenantId: string; programId: string; now: Date; ids?: readonly string[] }
): Promise<number> {
  if (o.ids && o.ids.length === 0) return 0;
  const res = await tx.planDeposit.updateMany({
    where: {
      tenantId: o.tenantId,
      programId: o.programId,
      status: "PENDING",
      ...(o.ids ? { id: { in: [...o.ids] } } : {}),
    },
    data: { status: "WAIVED", waiveReason: "plan_closed", waivedAt: o.now, waivedByUserId: null },
  });
  return res.count;
}

/**
 * QF-PSM-H1 (decidido en el cierre Z de CF6d): al cerrar el plan (cancelar, archivar o finalizar) se anula el link VIVO
 * de «Seña del plan» (`OnlineCharge` ACTIVE del plan con ese concepto) en la MISMA tx que perdona la seña. Antes quedaba
 * vivo: si el paciente lo pagaba después, entraba ACTIVE → PAID como un pago normal del plan (crédito «a favor», sin aviso)
 * y pagaba una seña que ya no se pedía. Anulado, el webhook lo trata como duplicado (`collectedLink`: un pago del plan
 * CANCELLED) con «Reintegrar». Molde de la anulación del perdón manual (`waivePlanDepositInTx`, `cancelReason = 'manual'`,
 * quién lo hizo en `cancelledByUserId`; `plan_closed` no está en `OnlineCharge_cancel_check` y no hay migración en Z). El
 * link del SALDO no se toca (la decisión es sobre la seña). Un AUTHORIZED tampoco (MP lo está procesando; lo resuelve su
 * webhook). 1 sentencia, después de la seña (orden C-PSM12: paso 3, con `lockPlanPatient` del caller). Devuelve los ids,
 * ordenados: el caller vence sus preferencias DESPUÉS del commit (`expirePreferencesBestEffort`).
 */
export async function cancelPlanDepositLinksOnCloseInTx(
  tx: DbClient,
  o: { tenantId: string; programId: string; byUserId: string | null; now: Date }
): Promise<string[]> {
  const nowIso = o.now.toISOString();
  const rows = await tx.$queryRaw<{ id: string }[]>`
    UPDATE "OnlineCharge"
       SET "status" = 'CANCELLED', "cancelledAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC'), "cancelledByUserId" = ${o.byUserId},
           "cancelReason" = 'manual', "updatedAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC')
     WHERE "tenantId" = ${o.tenantId} AND "programId" = ${o.programId} AND "status" = 'ACTIVE'
       AND "concept" = ${PLAN_DEPOSIT_CHARGE_CONCEPT}
    RETURNING "id"`;
  return rows.map((r) => r.id).sort();
}

/** Copy del aviso de P7 (voseo; sin PHI). */
export const PLAN_CANCEL_MONEY_COPY = {
  releasedToCredit: (cents: number) => `Lo pagado por adelantado de los turnos cancelados (${formatARS(cents)}) quedó a favor del plan.`,
  moneyToResolve: (n: number) =>
    n === 1
      ? "1 turno cancelado tiene plata propia (seña o cobro): resolvela, reintegrando la seña o devolviendo el cobro."
      : `${n} turnos cancelados tienen plata propia (seña o cobro): resolvela, reintegrando la seña o devolviendo el cobro.`,
} as const;

/**
 * P7 (diseño PLANPAY §10.7 + K-PAY-3, literal): cancelar el plan cancela sus turnos FUTUROS (PENDING/CONFIRMED,
 * `scheduledFor > now`), también los pagados, y lo asignado por los pagos del plan vuelve al crédito.
 *
 * Orden, con `lockPlanPatient` YA tomado por el flujo (invariante §6: paciente → Booking FOR UPDATE → cobros FOR UPDATE):
 *   1. Si el plan tiene pagos del plan PAID o asignaciones vivas (1 sentencia; si no, salta a 3): `lockPlanMoneyInTx`
 *      (re-entrante) → `loadPlanAllocationInTx` → `releaseOnPlanCancel` (K-PAY, puro) → `unmark-paid` de los «Pagado
 *      con el plan» → releases (`'released'`, reloj de la base) por `writeAllocationPlanInTx`. Los `kept` (turno PAID por
 *      otra plata o con un pago en vuelo, fila 36) NO se liberan: contarían dos veces.
 *   2. —
 *   3. `cancelBookingsInTx` de todos los futuros: cancela los que quedaron sin plata.
 *   4. P7-a (default de la fila 16): los que `cancelBookingsInTx` salteó por `has-payment` (seña del turnero o del
 *      portal, cobro a mano por adelantado, OS, legado, en vuelo) se cancelan IGUAL y su plata queda en el turno
 *      cancelado («Plata a resolver»: reintegrar la seña o devolver el cobro), como cuando la agenda cancela un turno con
 *      seña (decisión 37 de CF5). No va al crédito del plan: no es un pago del plan.
 *   5. Fila 18 (M-2, default a): el crédito se aplica a los turnos REALIZADOS impagos del mismo plan
 *      (`releaseOnPlanCancel(...).allocation`, mismo orden que `AllocationPlan`). Lo que sobra queda «a favor».
 *
 * `outcome.withPayment` queda en 0 (ya no hay futuros con cobro «que no se tocan»): lo que antes iba ahí ahora es
 * `planMoney.moneyToResolve`, que el aviso nombra.
 */
async function cancelPlanFutureWithMoneyInTx(
  tx: DbClient,
  actor: Actor,
  o: { programId: string; patientId: string; now: Date; reason: string }
): Promise<{ outcome: PlanBookingsOutcome; refs: BookingChangeRef[]; planMoney: PlanCancelMoney }> {
  const tenantId = actor.tenantId;
  const byUserId = actor.userId ?? null;
  const future = await loadFutureProgramBookingsInTx(tx, { tenantId, programId: o.programId, now: o.now });
  const planMoney: PlanCancelMoney = {
    released: 0,
    releasedCents: 0,
    unmarkedPaid: 0,
    coveredBookings: 0,
    creditAfterCents: 0,
    moneyToResolve: [],
    expireChargeIds: [],
    depositsWaived: 0,
  };
  const extraRefs: BookingChangeRef[] = [];

  // 1. Plata del plan. CF6b P0-9 (C-PSM11): también una seña PENDING o PAID. Sin esto, un plan cuya única plata es la seña
  //    (pendiente, o cobrada a mano y todavía sin asignar) no entraba acá: la PENDING no pasaba a WAIVED `plan_closed` y
  //    la PAID no se veía como crédito. Misma sentencia (+0).
  const [hit] = await tx.$queryRaw<{ money: boolean }[]>`
    SELECT (EXISTS (SELECT 1 FROM "OnlineCharge" c
                     WHERE c."tenantId" = ${tenantId} AND c."programId" = ${o.programId} AND c."status" = 'PAID')
         OR EXISTS (SELECT 1 FROM "OnlineChargeAllocation" a
                     WHERE a."tenantId" = ${tenantId} AND a."programId" = ${o.programId} AND a."reversedAt" IS NULL)
         OR EXISTS (SELECT 1 FROM "PlanDeposit" d
                     WHERE d."tenantId" = ${tenantId} AND d."programId" = ${o.programId} AND d."status" IN ('PENDING', 'PAID'))) AS "money"`;
  let allocation: ReturnType<typeof releaseOnPlanCancel>["allocation"] | null = null;
  let refOf: ReadonlyMap<string, BookingChangeRef> = new Map();
  if (hit?.money) {
    await lockPlanMoneyInTx(tx, { tenantId, patientId: o.patientId, programId: o.programId });
    const state = await loadPlanAllocationInTx(tx, { tenantId, programId: o.programId });
    refOf = state.refOf;
    const r = releaseOnPlanCancel({ ...state.input, now: o.now, bookingIds: future.map((b) => b.id) });
    for (const id of r.unmarkPaid) {
      await applyOnlineChargeToBookingInTx(tx, { tenantId, bookingId: id, effect: "unmark-paid", copagoBasisCents: null });
    }
    if (r.releases.length > 0) {
      await writeAllocationPlanInTx(tx, {
        tenantId,
        programId: o.programId,
        patientId: o.patientId,
        byUserId,
        plan: { releases: r.releases, inserts: [], markPaid: [], cancelLinks: [], creditAfterCents: r.creditAfterCents },
        refOf,
      });
    }
    planMoney.released = r.releases.length;
    planMoney.releasedCents = r.releases.reduce((t, x) => t + x.cents, 0);
    planMoney.unmarkedPaid = r.unmarkPaid.length;
    planMoney.creditAfterCents = r.creditAfterCents;
    allocation = r.allocation;
    // CF6b C-PSM11: la seña PENDING → WAIVED `plan_closed` en la misma tx, con las señas ya `FOR UPDATE` (paso 3 de
    // C-PSM12, lo tomó `lockPlanMoneyInTx`). La PAID no se toca: su plata ya siguió las reglas de arriba.
    planMoney.depositsWaived = await waivePlanDepositsOnCloseInTx(tx, { tenantId, programId: o.programId, now: o.now, ids: r.waiveDepositIds });
  }

  // 3. Los que quedaron sin plata. PP-W3F1 (M1 del revisor de W3): con `liveCharges`, como la agenda (TP-ZF1,
  //    `cancelLiveChargesOnCloseInTx` de lib/bookings.ts): sin esto, un link de pago (LINK o TURNERO) ACTIVE de un turno
  //    que el plan canceló quedaba vivo y el paciente podía pagar por Mercado Pago un turno cancelado (el cron recién
  //    lo anulaba en su próxima vuelta y solo los LINK). Los ids van a `expireChargeIds`: se vencen después del commit.
  const res = await cancelBookingsInTx(tx, {
    tenantId,
    bookingIds: future.map((b) => b.id),
    reason: o.reason,
    actorId: byUserId,
    cancelSource: closeSourceFor("plan-future-money"),
    auditAction: "booking.cancel.plan",
    liveCharges: { cancelReason: "booking_cancelled" },
  });
  const cancelled = [...res.cancelled];
  const liveChargeIds = [...res.cancelledChargeIds];

  // 4. P7-a: los que tienen plata propia, igual. Ya están `FOR UPDATE` (lo tomó `cancelBookingsInTx`).
  const withMoney = res.skipped.filter((s) => s.reason === "has-payment").map((s) => s.id);
  if (withMoney.length > 0) {
    const rows = await tx.booking.findMany({
      where: { id: { in: withMoney }, tenantId, status: { in: ["PENDING", "CONFIRMED"] } },
      select: { id: true, status: true, patientId: true, practitionerId: true, scheduledFor: true, roomId: true },
      orderBy: { id: "asc" },
    });
    if (rows.length > 0) {
      const upd = await tx.booking.updateMany({
        where: { id: { in: rows.map((r) => r.id) }, tenantId, status: { in: ["PENDING", "CONFIRMED"] } },
        // Rastro de cierre (M33): fuente y quién en el MISMO UPDATE; la hora la pone `Booking_close_stamp`.
        data: { status: "CANCELLED", cancelSource: closeSourceFor("plan-future-money"), cancelledByUserId: byUserId },
      });
      // Filas bloqueadas: no puede diferir; si difiere, rollback antes que un lote a medias sin reportar.
      if (upd.count !== rows.length) throw new Error(`P7-a: se esperaban ${rows.length} filas y se cancelaron ${upd.count}`);
      await tx.auditEvent.createMany({
        data: rows.map((r) => ({
          tenantId,
          actorId: byUserId ?? undefined,
          action: "booking.cancel.plan",
          entity: "Booking",
          entityId: r.id,
          payload: { reason: o.reason, previousStatus: r.status, moneyToResolve: true },
        })),
      });
      cancelled.push(...rows.map((r) => ({ id: r.id, patientId: r.patientId, practitionerId: r.practitionerId, scheduledFor: r.scheduledFor, roomId: r.roomId })));
      planMoney.moneyToResolve = rows.map((r) => r.id);
      // PP-W3F1 (M1): el turno con seña PAID puede tener además un link ACTIVE por «lo que falta» (REST): se anula
      // igual que en la agenda (`cancelLiveLinksForBookingInTx` con `includeTurnero`: mismo motivo, misma forma y
      // reloj), en UNA sentencia para el lote. Turnos ya `FOR UPDATE`: orden Booking → OnlineCharge (C2 (1e)). Un
      // AUTHORIZED no se toca (el guard de M18 no lo deja; el turno con pago en vuelo igual queda «Plata a resolver»).
      const nowIso = new Date().toISOString();
      const anulled = await tx.$queryRaw<{ id: string }[]>`
        UPDATE "OnlineCharge"
           SET "status" = 'CANCELLED',
               "cancelledAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC'),
               "cancelledByUserId" = ${byUserId},
               "cancelReason" = 'booking_cancelled',
               "updatedAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC')
         WHERE "tenantId" = ${tenantId}
           AND "bookingId" IN (${Prisma.join(rows.map((r) => r.id))})
           AND "origin" IN ('TURNERO', 'LINK')
           AND "status" = 'ACTIVE'
        RETURNING "id"`;
      liveChargeIds.push(...anulled.map((r) => r.id));
    }
  }

  // 5. Fila 18: el crédito a realizados impagos del mismo plan.
  if (allocation && (allocation.inserts.length > 0 || allocation.releases.length > 0)) {
    const w = await writeAllocationPlanInTx(tx, { tenantId, programId: o.programId, patientId: o.patientId, byUserId, plan: allocation, refOf });
    planMoney.coveredBookings = w.coveredBookingIds.length;
    planMoney.creditAfterCents = w.creditAfterCents;
    planMoney.expireChargeIds.push(...w.cancelledLinkIds);
    const cancelledIds = new Set(cancelled.map((b) => b.id));
    extraRefs.push(...w.refs.filter((r) => !cancelledIds.has(r.bookingId)));
  } else if (allocation) {
    planMoney.creditAfterCents = allocation.creditAfterCents;
  }

  // PP-W3F1: los links de los turnos cancelados (pasos 3 y 4) también se vencen en MP después del commit, junto con los
  // `collected` de la fila 18. Sin duplicados (un id no puede salir de los dos, pero el Set no cuesta nada).
  planMoney.expireChargeIds = [...new Set([...planMoney.expireChargeIds, ...liveChargeIds])].sort();

  return {
    outcome: { cancelled: cancelled.length, kept: 0, withPayment: 0 },
    refs: [
      ...cancelled.map((b) => ({
        bookingId: b.id,
        practitionerId: b.practitionerId,
        scheduledFor: b.scheduledFor,
        roomId: b.roomId,
        notify: "cancelled" as const,
      })),
      ...extraRefs,
    ],
    planMoney,
  };
}

/** CF4 (A.4): quién hizo el cambio, para el push al profesional del turno (el despachador descarta lo propio). */
function bookingChangeByOf(actor: Actor): BookingChangeBy {
  return { userId: actor.userId ?? null, practitionerId: actor.practitionerId ?? null };
}

// ─── Reactivar (S13g, literal) ───────────────────────────────────────────────

export const PLAN_REACTIVATE_COPY = {
  location: "La sede del plan está archivada. Re-planificá el plan en otra sede para reactivarlo.",
  practitioner:
    "El profesional responsable ya no gestiona planes en el consultorio. Re-planificá el plan con otro responsable para reactivarlo.",
} as const;

/**
 * S13g (literal): "al reactivar un plan PAUSED → ACTIVE, validar que la sede
 * siga activa y que el responsable siga siendo miembro con `plans.manage`; si
 * no, rechazo accionable". Vale también para COMPLETED → ACTIVE (la tabla
 * marca `revalidatesRefs` en las dos).
 *
 * Sede: `lockTenantLocationsShared` ANTES de validar con `{id, tenantId,
 * active}` (C2 (2)): validar sin el lock deja abierta la carrera con un
 * `archiveLocation` concurrente, que toma el exclusivo. `locationId` null =
 * la sede principal (no hay nada que archivar).
 *
 * Responsable: misma regla que `validatePlanRefsInTx` (miembro ACEPTADO cuyo
 * rol tiene `plans.manage`; no Secretaria ni Facturación). Un legacy sin
 * responsable (`practitionerId` null, R-LEGACY) no tiene a quién re-validar.
 */
export async function revalidateRefsForReactivationInTx(
  tx: DbClient,
  tenantId: string,
  program: Pick<LifecycleProgramRow, "practitionerId" | "locationId">
): Promise<void> {
  if (program.locationId) {
    await lockTenantLocationsShared(tx, tenantId);
    const loc = await tx.location.findFirst({ where: { id: program.locationId, tenantId, active: true }, select: { id: true } });
    if (!loc) throw new PlanLifecycleRejected(PLAN_REACTIVATE_COPY.location, "locationId");
  }
  if (program.practitionerId) {
    const prac = await tx.practitioner.findFirst({
      where: { id: program.practitionerId, tenantId },
      select: {
        user: {
          select: { memberships: { where: { tenantId }, select: { role: true, clinical: true, acceptedAt: true, disabledAt: true } } },
        },
      },
    });
    const m = prac?.user.memberships[0];
    // IAM-4b: un responsable suspendido tampoco (igual que validatePlanRefsInTx). PL-1 (H-PL1): «gestiona planes»
    // = el miembro ATIENDE (`isClinicalMember`), no el rol: un Titular sin agenda no puede ser responsable.
    if (!m || m.acceptedAt == null || m.disabledAt != null || !isClinicalMember(m)) {
      throw new PlanLifecycleRejected(PLAN_REACTIVATE_COPY.practitioner, "practitionerId");
    }
  }
}

// ─── Transición ──────────────────────────────────────────────────────────────

export type ProgramTransitionTxResult = {
  updatedAt: Date;
  bookings: PlanBookingsOutcome | null;
  refs: BookingChangeRef[];
  /** [PP-PLANPAY-b] Solo al cancelar el plan con «cancelar los turnos» (P7). */
  planMoney?: PlanCancelMoney;
  /**
   * Cobros anulados en la tx que hay que vencer en MP después del commit: los de P7 (`planMoney.expireChargeIds`) y,
   * desde CF6d (QF-PSM-H1), el link vivo de «Seña del plan» al cerrar el plan.
   */
  expireChargeIds: string[];
};

/**
 * Aplica una transición YA DECIDIDA por la tabla (`decideProgramTransition` /
 * `decideProgramArchive` / `patientArchivePlanTarget`) sobre un plan leído
 * bajo `lockPlanPatient`. En orden C2: refs (sede compartida) → turnos
 * (Booking) → plan con CAS sobre el `updatedAt` leído → verificador → audit.
 *
 * `archive: true` = además marca `archivedAt` en el MISMO UPDATE (archivar un
 * plan abierto con `cancelOpen`: la transición D7 y el archivado son una sola
 * escritura, nunca un plan archivado ACTIVE, que es I7).
 *
 * Tira `PlanLifecycleStale` si el CAS no matchea y `PlanLifecycleRejected` si
 * la re-validación falla: los dos hacen rollback de los turnos ya cancelados.
 */
export async function applyProgramTransitionInTx(
  tx: DbClient,
  actor: Actor,
  o: {
    program: LifecycleProgramRow;
    to: ProgramStatusValue;
    rule: Pick<ProgramTransitionRule, "revalidatesRefs">;
    futureBookings: FutureBookingsAction | null;
    now: Date;
    /** Motivo del audit de cada turno cancelado (sin PHI). */
    reason: string;
    archive?: boolean;
    /** Extra del audit `program.status` (p. ej. `{ source: 'patient.archive' }`). */
    auditExtra?: Record<string, string | number | boolean>;
  }
): Promise<ProgramTransitionTxResult> {
  const { program } = o;
  if (o.rule.revalidatesRefs) await revalidateRefsForReactivationInTx(tx, actor.tenantId, program);

  let bookings: PlanBookingsOutcome | null = null;
  let refs: BookingChangeRef[] = [];
  let planMoney: PlanCancelMoney | undefined;
  if (o.futureBookings) {
    const r = await applyFutureBookingsInTx(tx, actor, {
      programId: program.id,
      action: o.futureBookings,
      now: o.now,
      reason: o.reason,
      // P7: solo cancelar (pausar sigue con el criterio de siempre: los turnos con plata se saltean).
      ...(o.to === "CANCELLED" ? { planCancel: { patientId: program.patientId } } : {}),
    });
    bookings = r.outcome;
    refs = r.refs;
    planMoney = r.planMoney;
  }

  // CF6b C-PSM11 (P0-9): cancelar o archivar el plan perdona la seña PENDING (`plan_closed`) en la misma tx. Con P7
  // (`planMoney`) ya lo hizo `cancelPlanFutureWithMoneyInTx` bajo sus locks (y si no entró por la plata, no había seña
  // viva: el predicado la cuenta); si no (cancelar sin tocar los turnos, archivar con «dejarlos»), una sentencia acá.
  // CF6d (W2-REV-7 de CF6b, decisión de Martin del 18-nov): pasar a Finalizado (COMPLETED) también la perdona, por la misma
  // sentencia: «lo que el usuario interno finaliza ya supone que la seña se cae». Antes quedaba PENDING y el portal la
  // seguía pidiendo en un plan terminado hasta archivarlo o perdonarla a mano. Finalizar nunca pasa por P7 (`planCancel`
  // es solo de CANCELLED): con «cancelar los turnos», `cancelBookingsInTx` ya bloqueó los turnos (paso 2 de C-PSM12) y el
  // UPDATE de abajo toma la seña (paso 3), bajo el `lockPlanPatient` del flujo (paso 1). Reactivar el plan finalizado
  // (COMPLETED → ACTIVE) no la regenera: una seña perdonada no vuelve (D-CF6-B17).
  const closes = o.to === "CANCELLED" || o.to === "COMPLETED" || !!o.archive;
  const depositsWaived = closes
    ? (planMoney?.depositsWaived ??
      (await waivePlanDepositsOnCloseInTx(tx, { tenantId: actor.tenantId, programId: program.id, now: o.now })))
    : 0;
  // CF6d QF-PSM-H1: y su link vivo, en la misma tx (también por P7: `cancelPlanFutureWithMoneyInTx` no lo anula).
  const depositLinkIds = closes
    ? await cancelPlanDepositLinksOnCloseInTx(tx, {
        tenantId: actor.tenantId,
        programId: program.id,
        byUserId: actor.userId ?? null,
        now: o.now,
      })
    : [];

  const updatedAt = await casProgramUpdateInTx(tx, actor.tenantId, program, {
    status: o.to,
    ...(o.archive ? { archivedAt: o.now } : {}),
  });
  await assertProgramInvariantsInTx(tx, { tenantId: actor.tenantId, programId: program.id });
  await auditInTx(tx, {
    tenantId: actor.tenantId,
    actorId: actor.userId ?? undefined,
    action: "program.status",
    entity: "TreatmentProgram",
    entityId: program.id,
    payload: {
      from: program.status,
      to: o.to,
      ...(o.futureBookings ? { futureBookings: o.futureBookings } : {}),
      ...(bookings ? { cancelled: bookings.cancelled, kept: bookings.kept, withPayment: bookings.withPayment } : {}),
      ...(planMoney
        ? {
            planReleased: planMoney.released,
            planReleasedCents: planMoney.releasedCents,
            planCreditAfterCents: planMoney.creditAfterCents,
            moneyToResolve: planMoney.moneyToResolve.length,
          }
        : {}),
      // CF6b C-PSM11: solo si se perdonó una seña (el payload de un plan sin seña queda igual que antes).
      ...(depositsWaived > 0 ? { planDepositsWaived: depositsWaived } : {}),
      // CF6d QF-PSM-H1: solo si había un link vivo de la seña.
      ...(depositLinkIds.length > 0 ? { planDepositLinksCancelled: depositLinkIds.length } : {}),
      ...(o.auditExtra ?? {}),
    },
  });
  const expireChargeIds = [...new Set([...(planMoney?.expireChargeIds ?? []), ...depositLinkIds])].sort();
  return { updatedAt, bookings, refs, ...(planMoney ? { planMoney } : {}), expireChargeIds };
}

/**
 * CAS del plan AL FINAL (C2 (3)): `updateMany` con el `updatedAt` leído; 0
 * filas = otro write se metió → `PlanLifecycleStale` (rollback). Devuelve el
 * `updatedAt` nuevo para encadenar el próximo CAS de la UI sin recargar.
 */
export async function casProgramUpdateInTx(
  tx: DbClient,
  tenantId: string,
  program: Pick<LifecycleProgramRow, "id" | "updatedAt">,
  data: Prisma.TreatmentProgramUpdateManyMutationInput
): Promise<Date> {
  const res = await tx.treatmentProgram.updateMany({
    where: { id: program.id, tenantId, updatedAt: program.updatedAt },
    data,
  });
  if (res.count !== 1) throw new PlanLifecycleStale();
  const row = await tx.treatmentProgram.findFirst({ where: { id: program.id, tenantId }, select: { updatedAt: true } });
  return row!.updatedAt;
}

// ─── L9 · archivar un paciente ───────────────────────────────────────────────

/**
 * `lockPlanPatient` de VARIOS pacientes en UNA sentencia, con las claves
 * ordenadas en JS (mismo patrón que `lockCapacityMany`, C2 (1)): dos
 * `bulkArchivePatients` con pacientes en común toman los locks en el mismo
 * orden y no se cruzan. Va primero en la tx (C2 (0)).
 */
export async function lockPlanPatientsInTx(tx: DbClient, tenantId: string, patientIds: ReadonlyArray<string>): Promise<void> {
  const keys = Array.from(new Set(patientIds))
    .map((patientId) => planPatientLockKey({ tenantId, patientId }))
    .sort();
  if (keys.length === 0) return;
  await tx.$queryRaw`
    SELECT count(pg_advisory_xact_lock(hashtextextended(k, 0)))::int AS n
    FROM (SELECT k FROM unnest(${keys}::text[]) WITH ORDINALITY u(k, o) ORDER BY o) s`;
}

export type PatientArchivePlansResult = {
  /** Planes que pasaron a PAUSED. */
  paused: number;
  /** Planes que pasaron a CANCELLED. */
  cancelled: number;
  bookings: PlanBookingsOutcome;
  refs: BookingChangeRef[];
  /**
   * PP-W3F7 (M5 del revisor de W3): lo de P7 acumulado entre los planes que se cancelaron. Antes se perdía: el
   * archivado no armaba el aviso «Plata a resolver» y las preferencias de los links anulados quedaban abiertas en MP.
   * `moneyToResolve` = turnos cancelados con plata propia; `expireChargeIds` = cobros a vencer después del commit.
   */
  moneyToResolve: string[];
  expireChargeIds: string[];
};

/**
 * L9 (PD-10): al archivar pacientes, sus planes VIVOS pasan por la MISMA
 * transición que `changePlanStatus` (CAS + verificador + audit), nunca por un
 * `updateMany` ciego. `pause` (default) = ACTIVE → PAUSED **sin cancelar
 * turnos** (literal de S15); `cancel` = ACTIVE/PAUSED → CANCELLED con los
 * futuros impagos cancelados.
 *
 * Sin gate de módulo ni `plans.manage` a propósito: es la consecuencia de
 * archivar al paciente (gate `full` del caller), no una edición del plan. Un
 * consultorio que perdió el módulo `planes` igual no puede quedar con un
 * paciente archivado y un plan ACTIVE (precheck (6) de §16). Misma decisión
 * que S12 con la sincronía turno↔sesión.
 *
 * Locks: candidatos (lectura sin lock) → `lockPlanPatientsInTx` de esos
 * pacientes → re-lectura bajo lock (lo que se escribe es lo releído).
 */
export async function applyPatientArchivePlansInTx(
  tx: DbClient,
  actor: Actor,
  o: { patientIds: ReadonlyArray<string>; action: PatientArchivePlansAction; now: Date }
): Promise<PatientArchivePlansResult> {
  const out: PatientArchivePlansResult = {
    paused: 0,
    cancelled: 0,
    bookings: { cancelled: 0, kept: 0, withPayment: 0 },
    refs: [],
    moneyToResolve: [],
    expireChargeIds: [],
  };
  const statuses: ProgramStatusValue[] = o.action === "pause" ? ["ACTIVE"] : ["ACTIVE", "PAUSED"];
  const where = (patientIds: string[]): Prisma.TreatmentProgramWhereInput => ({
    tenantId: actor.tenantId,
    patientId: { in: patientIds },
    archivedAt: null,
    status: { in: statuses },
  });
  const candidates = await tx.treatmentProgram.findMany({ where: where([...o.patientIds]), select: { patientId: true } });
  if (candidates.length === 0) return out;
  const patientIds = Array.from(new Set(candidates.map((c) => c.patientId)));
  await lockPlanPatientsInTx(tx, actor.tenantId, patientIds);

  const programs = await tx.treatmentProgram.findMany({ where: where(patientIds), select: PROGRAM_SELECT, orderBy: { id: "asc" } });
  for (const program of programs) {
    const target = patientArchivePlanTarget(program.status, o.action);
    if (!target) continue;
    const r = await applyProgramTransitionInTx(tx, actor, {
      program,
      to: target.to,
      rule: { revalidatesRefs: false },
      futureBookings: target.futureBookings,
      now: o.now,
      reason: "patient.archive",
      auditExtra: { source: "patient.archive" },
    });
    if (target.to === "PAUSED") out.paused += 1;
    else out.cancelled += 1;
    if (r.bookings) {
      out.bookings.cancelled += r.bookings.cancelled;
      out.bookings.kept += r.bookings.kept;
      out.bookings.withPayment += r.bookings.withPayment;
    }
    out.refs.push(...r.refs);
    if (r.planMoney) out.moneyToResolve.push(...r.planMoney.moneyToResolve);
    // P7 + el link de la seña (QF-PSM-H1): `applyProgramTransitionInTx` ya los junta.
    out.expireChargeIds.push(...r.expireChargeIds);
  }
  return out;
}

// ─── Flujos completos (una tx) — los comparten las actions y los legacy ──────

/**
 * Lo que devuelve un flujo: el resultado para el cliente + lo que el caller
 * hace DESPUÉS del commit (`afterLifecycleCommit`). Los flujos viven acá (y no
 * en `plans-lifecycle.ts`) porque los exports legacy de `lib/programs.ts`
 * delegan en ellos sin `expectedUpdatedAt` (el Tab Plan de hoy no lo manda;
 * ES3 los retira) y un `"use server"` no puede exportar helpers sync ni tipos.
 */
export type LifecycleFlow<R> = {
  result: R;
  /**
   * CF4: `by` = quién hizo el cambio (para el push al profesional). Lo estampa `runLifecycleFlow` con el actor, así
   * los callers de `afterLifecycleCommit` (`plans-lifecycle.ts`, `programs.ts`) no tienen que armarlo.
   */
  commit: { patientId: string; refs: BookingChangeRef[]; by?: BookingChangeBy; expireChargeIds?: string[] } | null;
};

type FlowFail = PlanFail | PlanStaleFail | PlanNeedsConfirmationFail;

/** `null` = sin CAS (solo los exports legacy, que no conocen el `updatedAt`). */
type ExpectedUpdatedAt = string | null;

const NOT_FOUND = "Plan no encontrado.";
const ARCHIVED = "El plan está archivado: restauralo para editarlo.";
const INCONSISTENT = "El plan tiene datos inconsistentes y no se pudo guardar el cambio. Ya avisamos al equipo técnico.";

const staleFail = (): PlanStaleFail => ({ ok: false, kind: "stale", error: PLAN_LIFECYCLE_COPY.stale });

/** Rechazos esperables → resultado (Next enmascara el mensaje de un throw en prod); lo demás se propaga. */
function lifecycleRejection(e: unknown): FlowFail | null {
  if (e instanceof PlanLifecycleStale) return staleFail();
  if (e instanceof PlanLifecycleRejected) {
    return { ok: false, error: e.message, ...(e.field ? { fieldErrors: { [e.field]: [e.message] } } : {}) };
  }
  if (e instanceof ForbiddenError) return { ok: false, error: e.message };
  // El verificador ya reportó el diff a Sentry; al usuario, un error que no sea un 500.
  if (e instanceof ProgramInvariantViolation) return { ok: false, error: INCONSISTENT };
  return null;
}

type FlowCtx = { program: LifecycleProgramRow; role: Role | null; caps: ReadonlySet<Capability> };

/**
 * Esqueleto común: `runWithRls` con UN reintento ante P2034/40P01 (C2) →
 * capabilities → plan del tenant → `lockPlanPatient` PRIMERO (si la operación
 * es estructural, C2 (0)) → gate `plans.manage` → re-lectura bajo el lock →
 * `body`. Un `body` que devuelve un fail antes de escribir hace COMMIT de
 * nada; uno que ya escribió TIRA (Stale/Rejected) y la tx se revierte entera.
 */
async function runLifecycleFlow<R>(
  actor: Actor,
  programId: string,
  o: { structural: boolean },
  body: (tx: DbClient, ctx: FlowCtx) => Promise<LifecycleFlow<R | FlowFail>>
): Promise<LifecycleFlow<R | FlowFail>> {
  try {
    return await withTxConflictRetry(() =>
      runWithRls(actor.tenantId, async (tx) => {
        const { role, caps } = await actorRoleAndCapsInTx(tx, actor);
        const first = await loadLifecycleProgramInTx(tx, actor.tenantId, programId);
        if (!first) return { result: { ok: false as const, error: NOT_FOUND }, commit: null };
        if (o.structural) await lockPlanPatient(tx, { tenantId: actor.tenantId, patientId: first.patientId });
        await assertPlanManageInTx(tx, actor, caps, first.patientId);
        // Bajo el lock: lo que se decide y se escribe es esta lectura.
        const program = o.structural ? await loadLifecycleProgramInTx(tx, actor.tenantId, programId) : first;
        if (!program) return { result: { ok: false as const, error: NOT_FOUND }, commit: null };
        const out = await body(tx, { program, role, caps });
        // CF4: sin `by`, `afterBookingsCommitted` no manda push (fail-safe); acá queda para todos los flujos.
        return out.commit ? { ...out, commit: { ...out.commit, by: bookingChangeByOf(actor) } } : out;
      })
    );
  } catch (e) {
    const r = lifecycleRejection(e);
    if (r) return { result: r, commit: null };
    throw e;
  }
}

function bookingsNotice(b: PlanBookingsOutcome | null, planMoney?: PlanCancelMoney): string | undefined {
  const parts: string[] = [];
  if (b && b.withPayment > 0) {
    parts.push(
      b.withPayment === 1
        ? "1 turno tiene un cobro registrado y quedó en la agenda."
        : `${b.withPayment} turnos tienen un cobro registrado y quedaron en la agenda.`
    );
  }
  // P7 / P7-a (PP-PLANPAY-b): qué pasó con la plata al cancelar el plan.
  if (planMoney && planMoney.releasedCents > 0) parts.push(PLAN_CANCEL_MONEY_COPY.releasedToCredit(planMoney.releasedCents));
  if (planMoney && planMoney.moneyToResolve.length > 0) parts.push(PLAN_CANCEL_MONEY_COPY.moneyToResolve(planMoney.moneyToResolve.length));
  return parts.length > 0 ? parts.join(" ") : undefined;
}

/** D7: preview del diálogo (solo lectura, sin lock). */
export async function previewProgramStatusChangeFlow(
  actor: Actor,
  input: PlanStatusChangePreviewInputParsed,
  now: Date
): Promise<{ ok: true; preview: PlanStatusChangePreview } | PlanFail> {
  const flow = await runLifecycleFlow<{ ok: true; preview: PlanStatusChangePreview }>(
    actor,
    input.programId,
    { structural: false },
    async (tx, { program }) => {
      const rule = programTransition(program.status, input.to);
      const future = await loadFutureProgramBookingsInTx(tx, { tenantId: actor.tenantId, programId: program.id, now });
      return {
        result: {
          ok: true,
          preview: {
            from: program.status,
            to: input.to,
            allowed: rule != null && program.archivedAt == null,
            asksFutureBookings: rule?.asksFutureBookings ?? false,
            requiresConfirmation: rule?.requiresConfirmation ?? false,
            futureBookings: countFutureBookings(future),
            expectedUpdatedAt: program.updatedAt.toISOString(),
          },
        },
        commit: null,
      };
    }
  );
  return flow.result as { ok: true; preview: PlanStatusChangePreview } | PlanFail;
}

/**
 * Cambio de estado (D7). Orden de chequeos: archivado → mismo estado (no-op
 * idempotente: un doble click no falla ni audita dos veces, aunque traiga el
 * `updatedAt` viejo) → CAS → tabla → escribir.
 */
export async function changeProgramStatusFlow(
  actor: Actor,
  input: {
    programId: string;
    expectedUpdatedAt: ExpectedUpdatedAt;
    to: ProgramStatusValue;
    futureBookings?: FutureBookingsAction;
    confirm?: boolean;
  },
  now: Date
): Promise<LifecycleFlow<ChangePlanStatusResult>> {
  return runLifecycleFlow<ChangePlanStatusResult>(actor, input.programId, { structural: true }, async (tx, { program }) => {
    if (program.archivedAt) return { result: { ok: false, error: ARCHIVED }, commit: null };
    if (program.status === input.to) {
      return {
        result: {
          ok: true,
          data: { status: program.status, updatedAt: program.updatedAt.toISOString(), bookings: null, noop: true },
        },
        commit: null,
      };
    }
    if (input.expectedUpdatedAt && !sameInstant(input.expectedUpdatedAt, program.updatedAt)) {
      return { result: staleFail(), commit: null };
    }
    const d = decideProgramTransition(program.status, input.to, { futureBookings: input.futureBookings, confirm: input.confirm });
    if (!d.ok) {
      return {
        result: d.code === "needs-confirmation" ? { ok: false, kind: "needs-confirmation", error: d.error } : { ok: false, error: d.error },
        commit: null,
      };
    }
    if (d.noop) {
      // Inalcanzable (mismo estado se resolvió arriba); el tipo lo exige.
      return { result: { ok: true, data: { status: program.status, updatedAt: program.updatedAt.toISOString(), bookings: null, noop: true } }, commit: null };
    }
    const r = await applyProgramTransitionInTx(tx, actor, {
      program,
      to: input.to,
      rule: d.rule,
      futureBookings: d.futureBookings,
      now,
      reason: `program.${input.to.toLowerCase()}`,
    });
    const notice = bookingsNotice(r.bookings, r.planMoney);
    return {
      result: {
        ok: true,
        data: { status: input.to, updatedAt: r.updatedAt.toISOString(), bookings: r.bookings, noop: false },
        ...(notice ? { notice } : {}),
      },
      commit: { patientId: program.patientId, refs: r.refs, ...(r.expireChargeIds.length ? { expireChargeIds: r.expireChargeIds } : {}) },
    };
  });
}

/** BC2 (C-HCR6): copy del rechazo de escribir las notas del plan sin ser del equipo. */
export const PLAN_NOTES_TEAM_ONLY = "Las notas del plan las escribe el equipo del plan.";

/**
 * Título y notas (PD-10), con CAS. No es estructural (C2: no toma
 * `lockPlanPatient`) ni toca turnos: no emite nada a la agenda más que el
 * revalidate del perfil.
 */
export async function updateProgramDetailsFlow(
  actor: Actor,
  input: { programId: string; expectedUpdatedAt: ExpectedUpdatedAt; title?: string; notes?: string | null }
): Promise<LifecycleFlow<UpdatePlanDetailsResult>> {
  return runLifecycleFlow<UpdatePlanDetailsResult>(actor, input.programId, { structural: false }, async (tx, { program }) => {
    if (program.archivedAt) return { result: { ok: false, error: ARCHIVED }, commit: null };
    if (input.expectedUpdatedAt && !sameInstant(input.expectedUpdatedAt, program.updatedAt)) {
      return { result: staleFail(), commit: null };
    }
    const current = await tx.treatmentProgram.findFirst({
      where: { id: program.id, tenantId: actor.tenantId },
      select: { title: true, notes: true },
    });
    if (input.notes !== undefined) {
      // BC2 (C-HCR6, W2-REV-2 / HCR-R-PLAN-H4): las notas del plan son clínicas y las escribe solo el EQUIPO
      // (responsable o a cargo legacy ∪ PLAN ∪ custodio). Quien tiene `plans.manage` + datos `full` sin ser del equipo
      // (Titular, co-titular, a cargo de un plan no legacy) las recibe en null: si escribiera, pisaría en silencio lo del
      // equipo. ZA-1 (C-HCR4): el gate va por la PRESENCIA de `notes`, ANTES de compararlas con las actuales. Si solo
      // corriera cuando cambian, un no-equipo distinguiría «sin notas» (ok) de «con notas» (error) mandando `null`, y
      // confirmaría un texto adivinado (ok ⇔ igual). La UI manda `notes` solo si el equipo las cambió, así que editar
      // el título sigue igual para todos.
      const me = actor.practitionerId;
      const team = me ? await planTeamInTx(tx, actor.tenantId, program.id) : null;
      if (!me || !team?.team.has(me)) return { result: { ok: false, error: PLAN_NOTES_TEAM_ONLY }, commit: null };
    }
    const data: { title?: string; notes?: string | null } = {};
    if (input.title !== undefined && input.title !== current?.title) data.title = input.title;
    if (input.notes !== undefined && input.notes !== current?.notes) data.notes = input.notes;
    const fields = Object.keys(data);
    if (fields.length === 0) {
      return { result: { ok: true, data: { updatedAt: program.updatedAt.toISOString(), changed: false } }, commit: null };
    }
    const updatedAt = await casProgramUpdateInTx(tx, actor.tenantId, program, data);
    await auditInTx(tx, {
      tenantId: actor.tenantId,
      actorId: actor.userId ?? undefined,
      action: "program.update",
      entity: "TreatmentProgram",
      entityId: program.id,
      // Solo nombres de campo, nunca valores (AuditParams: sin PHI).
      payload: { fields },
    });
    return {
      result: { ok: true, data: { updatedAt: updatedAt.toISOString(), changed: true } },
      commit: { patientId: program.patientId, refs: [] },
    };
  });
}

/**
 * Archivar (§2.4): directo si está CANCELLED/COMPLETED; ACTIVE/PAUSED solo con
 * `cancelOpen` = la transición D7 a CANCELLED y el `archivedAt` en el MISMO
 * UPDATE (nunca queda un plan archivado abierto, I7). Reemplaza al
 * `deleteProgram` en duro: con turnos o autorizaciones vinculados el DELETE
 * daba P2003 (RESTRICT de M1) → 500.
 */
export async function archiveProgramFlow(
  actor: Actor,
  input: { programId: string; expectedUpdatedAt: ExpectedUpdatedAt; cancelOpen?: boolean; futureBookings?: FutureBookingsAction },
  now: Date
): Promise<LifecycleFlow<ArchivePlanResult>> {
  return runLifecycleFlow<ArchivePlanResult>(actor, input.programId, { structural: true }, async (tx, { program }) => {
    const d = decideProgramArchive(program.status, {
      archived: program.archivedAt != null,
      cancelOpen: input.cancelOpen,
      futureBookings: input.futureBookings,
    });
    if (!d.ok) return { result: { ok: false, error: d.error }, commit: null };
    if (input.expectedUpdatedAt && !sameInstant(input.expectedUpdatedAt, program.updatedAt)) {
      return { result: staleFail(), commit: null };
    }
    let updatedAt: Date;
    let bookings: PlanBookingsOutcome | null = null;
    let refs: BookingChangeRef[] = [];
    let planMoney: PlanCancelMoney | undefined;
    let status: ProgramStatusValue = program.status;
    let depositsWaived = 0;
    let expireChargeIds: string[] = [];
    let depositLinksCancelled = 0;
    if (d.cancelFirst) {
      const r = await applyProgramTransitionInTx(tx, actor, {
        program,
        to: "CANCELLED",
        rule: { revalidatesRefs: false },
        futureBookings: d.cancelFirst.futureBookings,
        now,
        reason: "program.archive",
        archive: true,
      });
      updatedAt = r.updatedAt;
      bookings = r.bookings;
      refs = r.refs;
      planMoney = r.planMoney;
      expireChargeIds = r.expireChargeIds;
      status = "CANCELLED";
    } else {
      // CF6b C-PSM11: archivar un plan COMPLETED (o un CANCELLED de antes de M38) con la seña todavía PENDING la perdona
      // (`plan_closed`) en la misma tx, antes del CAS del plan (orden C-PSM12: seña, después el plan). Con
      // `cancelFirst` lo hace `applyProgramTransitionInTx` (`archive: true`). Desde CF6d finalizar ya la perdona (W2-REV-7):
      // acá solo llega PENDING la de un plan finalizado antes de CF6d (o cancelado antes de M38).
      depositsWaived = await waivePlanDepositsOnCloseInTx(tx, { tenantId: actor.tenantId, programId: program.id, now });
      // CF6d QF-PSM-H1: el link vivo de la seña, en la misma tx (después de la seña, antes del CAS del plan).
      expireChargeIds = await cancelPlanDepositLinksOnCloseInTx(tx, {
        tenantId: actor.tenantId,
        programId: program.id,
        byUserId: actor.userId ?? null,
        now,
      });
      depositLinksCancelled = expireChargeIds.length;
      updatedAt = await casProgramUpdateInTx(tx, actor.tenantId, program, { archivedAt: now });
      await assertProgramInvariantsInTx(tx, { tenantId: actor.tenantId, programId: program.id });
    }
    await auditInTx(tx, {
      tenantId: actor.tenantId,
      actorId: actor.userId ?? undefined,
      action: "program.archive",
      entity: "TreatmentProgram",
      entityId: program.id,
      payload: {
        status,
        cancelledFirst: d.cancelFirst != null,
        ...(depositsWaived > 0 ? { planDepositsWaived: depositsWaived } : {}),
        ...(depositLinksCancelled > 0 ? { planDepositLinksCancelled: depositLinksCancelled } : {}),
      },
    });
    const notice = bookingsNotice(bookings, planMoney);
    return {
      result: { ok: true, data: { updatedAt: updatedAt.toISOString(), status, bookings }, ...(notice ? { notice } : {}) },
      commit: { patientId: program.patientId, refs, ...(expireChargeIds.length ? { expireChargeIds } : {}) },
    };
  });
}

/**
 * Restaurar (PD-10: OWNER/ADMIN): limpia `archivedAt` y el plan "vuelve al
 * estado que tenía" (§2.4) — que por I7 es CANCELLED o COMPLETED; reactivarlo
 * es otro paso, con su re-validación.
 */
export async function restoreProgramFlow(
  actor: Actor,
  input: { programId: string; expectedUpdatedAt: string }
): Promise<LifecycleFlow<RestorePlanResult>> {
  return runLifecycleFlow<RestorePlanResult>(actor, input.programId, { structural: true }, async (tx, { program, caps }) => {
    if (!canRestoreProgram(caps)) return { result: { ok: false, error: PLAN_LIFECYCLE_COPY.restoreForbidden }, commit: null };
    if (!program.archivedAt) return { result: { ok: false, error: PLAN_LIFECYCLE_COPY.notArchived }, commit: null };
    if (!sameInstant(input.expectedUpdatedAt, program.updatedAt)) return { result: staleFail(), commit: null };
    const updatedAt = await casProgramUpdateInTx(tx, actor.tenantId, program, { archivedAt: null });
    await assertProgramInvariantsInTx(tx, { tenantId: actor.tenantId, programId: program.id });
    await auditInTx(tx, {
      tenantId: actor.tenantId,
      actorId: actor.userId ?? undefined,
      action: "program.restore",
      entity: "TreatmentProgram",
      entityId: program.id,
      payload: { status: program.status },
    });
    return {
      result: { ok: true, data: { updatedAt: updatedAt.toISOString(), status: program.status } },
      commit: { patientId: program.patientId, refs: [] },
    };
  });
}

/**
 * Post-commit, UNA vez y fuera de la tx (enmienda Realtime): agenda +
 * dashboard (`afterBookingsCommitted`, también con `refs` vacío: el estado del
 * plan cambia el chip y "Fuera de plan" de la agenda) y el perfil.
 */
export async function afterLifecycleCommit(
  tenantId: string,
  commit: { patientId: string; refs: BookingChangeRef[]; by?: BookingChangeBy; expireChargeIds?: string[] },
  /** CF4: quién hizo el cambio; si falta, el que estampó `runLifecycleFlow`. Sin ninguno, no sale push. */
  by?: BookingChangeBy
): Promise<void> {
  // PP-PLANPAY-b (P7, fila 18): links de turno que el crédito cubrió al cancelar el plan. Best effort (nunca tira).
  if (commit.expireChargeIds?.length) await expirePreferencesBestEffort(tenantId, commit.expireChargeIds);
  await afterBookingsCommitted(tenantId, commit.refs, { by: by ?? commit.by });
  revalidatePath(`/pacientes/${commit.patientId}`);
  revalidatePath("/seguimiento");
}
