import "server-only";
import { Prisma } from "@prisma/client";
import type { DbClient } from "@/lib/rls";
import type { Actor } from "@/lib/session";
import { auditInTx } from "@/lib/audit";
import { MEMBER_ACCESS_SELECT, canCollectCopago, capabilitiesForMembership, type Capability } from "@/lib/capabilities";
import type { BookingChangeRef } from "@/lib/booking-events-internal";
import { PAYMENT_METHODS, type PaymentMethod } from "@/lib/payment-method";
import type { PlanProgramStatus, PlanRefundBookingFacts } from "@/lib/plan-payment-logic";
import { planDepositCollectBlock, planDepositUncollect, planDepositWaiveBlock } from "@/lib/plan-deposit-logic";
import { lockPlanDepositsInTx, type PlanDepositLockRow } from "@/lib/plan-deposit-settle-internal";
import { PLAN_DEPOSIT_CHARGE_CONCEPT, PLAN_DEPOSIT_COPY, type PlanDepositStatus } from "@/lib/plan-deposit-types";
import { lockPlanPatient } from "@/lib/plan-lock";
import {
  applyPlanCreditInTx,
  cancelLivePlanLinksInTx,
  loadPlanAllocationInTx,
  lockPlanMoneyInTx,
  planDueInTx,
  pricingOfProgram,
  recheckPlanCoverageInTx,
} from "@/lib/plan-payments-internal";
import { isActorPractitioner } from "@/lib/practitioner-scope";
import { patientAccessFor } from "@/lib/visibility";

/**
 * [CF6-PSM-DEP] CF6b W2b · PSM-DEP · la seña del plan A MANO: cobrar, anular el cobro y perdonar (M38 `PlanDeposit`,
 * ADR-052). Server-only; las actions están en `lib/plan-deposits.ts`. Diseño: `wip-20/cf6-design-psm.md` §B.3.
 *
 * C-PSM4 (literal): «**Cobrar** (`canCollectCopago` sobre el responsable, con medio de pago, C-AS2): lock del plan
 * (C-PSM12) → la seña PENDING pasa a PAID(MANUAL, medio, quién, `paidAt`) → `applyPlanCreditInTx({ locked: true })` en la
 * misma tx → audit `plan_deposit.collect`. Con un pago del plan AUTHORIZED se rechaza. El link ACTIVE del plan se anula
 * con `collected`. **Anular cobro:** solo si todas sus asignaciones vivas son reversibles según `planRefundBlocker`; se
 * revierten con `refunded`, se corre `recheckPlanCoverageInTx` por turno y la seña vuelve a PENDING. Si hay sesiones
 * realizadas cubiertas, se rechaza con «La seña ya se usó en sesiones realizadas: no se puede anular». **Perdonar**
 * (PENDING → WAIVED `manual`): el responsable del plan o el Titular (`account.manage`). Nada se borra.»
 *
 * D-INT-W1-1 (default puesto hasta que decida Martin): cobrar a mano se BLOQUEA con `covered` si al plan le falta pagar
 * menos que la seña (cobrarla entera dejaría plata «a favor»: la fila no tiene «monto cobrado» y el monto es inmutable).
 *
 * Locks (C-PSM12, orden único): (1) `lockPlanPatient` → (2) `Booking FOR UPDATE` → (3) `PlanDeposit FOR UPDATE` →
 * (4) `BookingFee` → (5) `OnlineCharge FOR UPDATE` → (6) `OnlineChargeAllocation`. Cobrar y anular toman los pasos 1, 2,
 * 3 y 5 con `lockPlanMoneyInTx` (la seña bloqueada vuelve en `deposits` y se decide con ESA fila, sin releerla); perdonar
 * no mueve asignaciones ni turnos y toma solo 1 y 3 (un subconjunto en el mismo orden no puede cruzarse con nadie). Nada
 * de red adentro de la tx: vencer las preferencias anuladas y el realtime de los turnos van en `afterPlanDepositCommitted`.
 *
 * Idempotencia: la versión (`expectedUpdatedAt` = `PlanDeposit.updatedAt` que vio la pantalla) es el CAS: el doble clic y
 * las dos pestañas llegan con la misma versión y el segundo, ya serializado detrás del primero por el lock del paciente,
 * ve otra versión → `stale`, 0 filas. Con `idempotencyKey` (UUID por apertura del diálogo, opcional) el reintento de la
 * MISMA apertura se lee como éxito (`replayed: true`) en vez de «cambió»: la clave viaja en el payload del audit (molde
 * de `confirmInsurerPaidInTx`, `lib/booking-insurer-paid.ts`), 1 sentencia solo cuando viene.
 */

type Tx = DbClient;

/** Audits de la seña a mano (sin PHI: ids, centavos, medio y conteos). Los del webhook están en `plan-deposit-settle-internal`. */
export const PLAN_DEPOSIT_AUDIT = {
  collect: "plan_deposit.collect",
  uncollect: "plan_deposit.uncollect",
  waive: "plan_deposit.waive",
} as const;

/**
 * Copy de las acciones que no está en `PLAN_DEPOSIT_COPY` (defaults de PSM-DEP, voseo; anotados en `cf6b-hallazgos.md`
 * «PSM-DEP»). Los literales del contrato (`usedInSessions`, `collectCovered`) vienen de K2 tal cual.
 */
export const PLAN_DEPOSIT_ACTION_COPY = {
  invalid: "Datos inválidos.",
  // ZB-16 (c): el panel ya se relee solo con estos dos códigos (`DEPOSIT_RELOAD_CODES`): no se le pide al usuario recargar.
  notFound: "No encontramos esa seña: ya actualizamos el panel.",
  stale: "La seña cambió mientras la mirabas: ya actualizamos el panel.",
  collectForbidden: "No tenés permiso para cobrar la seña de este plan.",
  waiveForbidden: "Solo el profesional responsable del plan o el Titular pueden perdonar la seña.",
  planClosed: "Este plan está cancelado o archivado: la seña ya no se cobra.",
  generic: "No pudimos guardar la seña. Probá de nuevo.",
} as const;

export type PlanDepositErrorCode =
  | "invalid"
  | "notFound"
  | "stale"
  | "forbidden"
  | "notPending"
  | "inFlight"
  | "covered"
  | "planClosed"
  | "used"
  | "notCollectedByHand";

/** El actor de la sesión (`getActor()`): `patientAccessFor` lo necesita entero para el acceso del profesional. */
export type PlanDepositActor = Actor;

export type PlanDepositCollectInput = {
  depositId: string;
  method: PaymentMethod;
  expectedUpdatedAt: string;
  idempotencyKey?: string;
};
export type PlanDepositTransitionInput = { depositId: string; expectedUpdatedAt: string; idempotencyKey?: string };

/** Lo que va DESPUÉS del commit (red y realtime): nunca adentro de la tx. */
export type PlanDepositAfterCommit = {
  tenantId: string;
  patientId: string;
  /** Turnos que cambiaron (asignación, mark-paid / unmark-paid, links): `afterBookingsCommitted`. */
  refs: BookingChangeRef[];
  /** Cobros anulados en esta tx (links del plan y de los turnos cubiertos): vencer sus preferencias. */
  cancelledChargeIds: string[];
};

export type PlanDepositDone = {
  depositId: string;
  programId: string;
  status: PlanDepositStatus;
  updatedAt: Date;
  /** El reintento de la misma apertura (misma `idempotencyKey`): no se escribió nada. */
  replayed: boolean;
  /** Cobrar: turnos cubiertos por la seña y los que quedaron «Pagado con el plan». Anular: los que volvieron a «por cobrar». */
  coveredBookings: number;
  markedPaid: number;
  unmarked: number;
};

export type PlanDepositOutcome =
  | { kind: "ok"; done: PlanDepositDone; after: PlanDepositAfterCommit }
  | { kind: "error"; code: PlanDepositErrorCode; error: string };

const fail = (code: PlanDepositErrorCode, error: string): PlanDepositOutcome => ({ kind: "error", code, error });
const C = PLAN_DEPOSIT_ACTION_COPY;

const sameVersion = (d: Date, iso: string) => d.getTime() === Date.parse(iso);

/**
 * Error de la base durante la escritura → copy (o null = no es de la seña). Bajo los locks de C-PSM12 el guard de M38
 * no debería saltar nunca (la app decide con la fila bloqueada); si salta, alguien cambió algo por fuera del orden y la
 * pantalla quedó vieja: «La seña cambió: recargá.» La tx ya quedó abortada (el caller la recibe después del ROLLBACK).
 */
export function planDepositWriteErrorOf(e: unknown): { code: PlanDepositErrorCode; error: string } | null {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError || e instanceof Prisma.PrismaClientUnknownRequestError)) return null;
  const text = `${e.message} ${e instanceof Prisma.PrismaClientKnownRequestError ? JSON.stringify(e.meta ?? {}) : ""}`;
  // Los RAISE de `plan_deposit_guard` y de `online_charge_allocation_guard` (M38) empiezan con el nombre de la tabla.
  if (/PlanDeposit [^\s]+:|PlanDeposit no se borra|OnlineChargeAllocation [^\s]+:/.test(text)) return { code: "stale", error: C.stale };
  return null;
}

/** Capacidades del actor leídas en la tx (fila de Membership; misma lectura que `actorCapsInTx` de los cargos). 1 sentencia. */
async function actorCapsInTx(tx: Tx, actor: PlanDepositActor): Promise<ReadonlySet<Capability>> {
  const m = await tx.membership.findUnique({
    where: { userId_tenantId: { userId: actor.userId, tenantId: actor.tenantId } },
    select: MEMBER_ACCESS_SELECT,
  });
  return capabilitiesForMembership(m);
}

type DepositHead = { programId: string; patientId: string };

/**
 * La seña por id, con `tenantId` a mano (en prod la conexión es BYPASSRLS: un id de otro consultorio da «no encontrada»).
 * Solo `programId` / `patientId` (inmutables: el guard de M38 lo exige) para tomar el lock del paciente; el estado se
 * decide con la fila bloqueada. 1 sentencia.
 */
async function depositHeadInTx(tx: Tx, tenantId: string, depositId: string): Promise<DepositHead | null> {
  return tx.planDeposit.findFirst({ where: { id: depositId, tenantId }, select: { programId: true, patientId: true } });
}

type ProgramFacts = {
  id: string;
  practitionerId: string | null;
  status: string;
  archivedAt: Date | null;
  pricingMode: string | null;
  pricePerSessionCents: number | null;
  totalPriceCents: number | null;
};

/** El plan, leído DESPUÉS del lock del paciente (el responsable y el precio no cambian por debajo). 1 sentencia. */
async function programFactsInTx(tx: Tx, tenantId: string, programId: string): Promise<ProgramFacts | null> {
  return tx.treatmentProgram.findFirst({
    where: { id: programId, tenantId },
    select: {
      id: true,
      practitionerId: true,
      status: true,
      archivedAt: true,
      pricingMode: true,
      pricePerSessionCents: true,
      totalPriceCents: true,
    },
  });
}

/**
 * C-PSM4 «`canCollectCopago` sobre el responsable» (P6 + C-AS2, molde `gatePlanInTx` de `lib/plan-payments.ts`): cobra
 * quien cobra todo (`billing.collect`: la Secretaria, Facturación, el Titular) o el responsable con `collectOwn`, que
 * además necesita acceso full al paciente, como un link sin turno. Plan sin responsable (no debería tener seña: el guard
 * de M38 exige el responsable al nacer) → el de la seña, que es el que la cobra en Caja.
 */
async function mayCollectInTx(tx: Tx, actor: PlanDepositActor, caps: ReadonlySet<Capability>, responsibleId: string, patientId: string) {
  if (!canCollectCopago(caps, actor.practitionerId, responsibleId)) return false;
  if (caps.has("billing.collect")) return true;
  return (await patientAccessFor(actor, patientId, tx)) === "full";
}

/** El reintento de la MISMA apertura del diálogo: el audit de esta acción sobre esta seña con esa clave. 1 sentencia. */
async function priorByKeyInTx(tx: Tx, tenantId: string, depositId: string, action: string, key: string | undefined) {
  if (!key) return false;
  const prior = await tx.auditEvent.findFirst({
    where: { tenantId, entity: "PlanDeposit", entityId: depositId, action, payload: { path: ["idempotencyKey"], equals: key } },
    select: { id: true },
  });
  return prior != null;
}

/** La seña del lote bloqueado (paso 3). Fuera del lote = no está viva (WAIVED: de ahí no sale nunca). */
const lockedOf = (deposits: readonly PlanDepositLockRow[], id: string) => deposits.find((d) => d.id === id) ?? null;

const doneOf = (o: Omit<PlanDepositDone, "replayed" | "coveredBookings" | "markedPaid" | "unmarked"> & Partial<PlanDepositDone>): PlanDepositDone => ({
  replayed: false,
  coveredBookings: 0,
  markedPaid: 0,
  unmarked: 0,
  ...o,
});

/** Lo que devuelve el UPDATE de la seña (`RETURNING`): la versión nueva sin una lectura más. */
type VersionRow = { status: PlanDepositStatus; updatedAt: Date };

/** Solo el replay de «Perdonar» (la seña ya no está en el lote vivo): su versión actual. 1 sentencia. */
async function currentVersionInTx(tx: Tx, tenantId: string, depositId: string) {
  const r = await tx.planDeposit.findFirst({ where: { id: depositId, tenantId }, select: { status: true, updatedAt: true } });
  return { status: (r?.status ?? "PENDING") as PlanDepositStatus, updatedAt: r?.updatedAt ?? new Date(0) };
}

// ── Cobrar (C-PSM4) ─────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * «Cobrar seña» a mano. Orden: la seña (sin lock) → `lockPlanMoneyInTx` (pasos 1, 2, 3 y 5) → el plan → permiso → replay
 * → versión → estado → plan cancelado/archivado → «falta pagar» y pago en vuelo → `planDepositCollectBlock` → UPDATE
 * PENDING → PAID(MANUAL, medio, quién, `paidAt` = ahora) → `applyPlanCreditInTx({ locked: true })` (la seña cubre las
 * primeras sesiones por fecha, D-CF6-B5; lo que sobra queda como crédito) → el pago del plan ACTIVE anulado con
 * `collected` (P0-12, `cancelLivePlanLinksInTx`) → audit `plan_deposit.collect`.
 *
 * `paidAt` = `now` del server (Prisma lo escribe en UTC, `timestamp(3)` sin zona): es el `at` del fragmento de Caja,
 * Ingresos y Reportes (`manualPlanDepositCollectedItemsSql`, PSM-$), que cuenta la seña UNA vez, en la fila de
 * `PlanDeposit.practitionerId` (no se toca: el guard lo exige).
 */
export async function collectPlanDepositInTx(tx: Tx, actor: PlanDepositActor, input: PlanDepositCollectInput, now: Date): Promise<PlanDepositOutcome> {
  const { tenantId } = actor;
  const method = (PAYMENT_METHODS as readonly string[]).includes(input.method) ? input.method : null;
  if (!method) return fail("invalid", C.invalid);
  const head = await depositHeadInTx(tx, tenantId, input.depositId);
  if (!head) return fail("notFound", C.notFound);
  const locked = await lockPlanMoneyInTx(tx, { tenantId, patientId: head.patientId, programId: head.programId });
  const program = await programFactsInTx(tx, tenantId, head.programId);
  if (!program) return fail("notFound", C.notFound);
  const dep = lockedOf(locked.deposits, input.depositId);
  const caps = await actorCapsInTx(tx, actor);
  const responsible = program.practitionerId ?? dep?.practitionerId ?? null;
  if (!responsible || !(await mayCollectInTx(tx, actor, caps, responsible, head.patientId))) return fail("forbidden", C.collectForbidden);

  if (dep?.status === "PAID" && dep.paidVia === "MANUAL" && (await priorByKeyInTx(tx, tenantId, dep.id, PLAN_DEPOSIT_AUDIT.collect, input.idempotencyKey))) {
    return {
      kind: "ok",
      done: doneOf({ depositId: dep.id, programId: head.programId, status: dep.status, updatedAt: dep.updatedAt, replayed: true }),
      after: { tenantId, patientId: head.patientId, refs: [], cancelledChargeIds: [] },
    };
  }
  if (!dep) return fail("notPending", PLAN_DEPOSIT_COPY.notPending);
  if (!sameVersion(dep.updatedAt, input.expectedUpdatedAt)) return fail("stale", C.stale);
  if (dep.status !== "PENDING") return fail("notPending", PLAN_DEPOSIT_COPY.notPending);
  if (program.archivedAt != null || program.status === "CANCELLED") return fail("planClosed", C.planClosed);

  // «Falta pagar» con los turnos YA bloqueados: la MISMA lectura que el link del plan y la seña por MP (`planDueInTx`,
  // exportada por INT-W2 en lugar de la copia literal que tenía este archivo: PSM-DEP-H2). El crédito NO incluye la seña
  // PENDING (no es plata todavía). 3 sentencias.
  const { dueCents, money } = await planDueInTx(tx, { tenantId, programId: program.id, status: program.status as PlanProgramStatus, pricing: pricingOfProgram(program) });
  const block = planDepositCollectBlock({
    status: dep.status,
    planChargeInFlight: money.inProcessCents > 0,
    amountCents: dep.amountCents,
    dueCents: dueCents == null ? null : Math.max(0, dueCents),
  });
  if (block === "not-pending") return fail("notPending", PLAN_DEPOSIT_COPY.notPending);
  if (block === "in-flight") return fail("inFlight", PLAN_DEPOSIT_COPY.planPaymentInFlight);
  if (block === "covered") return fail("covered", PLAN_DEPOSIT_COPY.collectCovered);

  const nowIso = now.toISOString();
  const [paid] = await tx.$queryRaw<VersionRow[]>`
    UPDATE "PlanDeposit"
       SET "status" = 'PAID', "paidVia" = 'MANUAL', "paymentMethod" = ${method}::"BookingPaymentMethod",
           "collectedById" = ${actor.userId}, "paidAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC'),
           "updatedAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC')
     WHERE "id" = ${dep.id} AND "tenantId" = ${tenantId} AND "programId" = ${head.programId} AND "status" = 'PENDING'
    RETURNING "status", "updatedAt"`;
  if (!paid) return fail("stale", C.stale);

  const applied = await applyPlanCreditInTx(tx, {
    tenantId,
    programId: head.programId,
    patientId: head.patientId,
    byUserId: actor.userId,
    locked: true,
  });
  const planLinks = await cancelLivePlanLinksInTx(tx, { tenantId, programId: head.programId, byUserId: actor.userId, now });
  await auditInTx(tx, {
    tenantId,
    actorId: actor.userId,
    action: PLAN_DEPOSIT_AUDIT.collect,
    entity: "PlanDeposit",
    entityId: dep.id,
    payload: {
      depositId: dep.id,
      programId: head.programId,
      amountCents: dep.amountCents,
      paymentMethod: method,
      coveredBookings: applied.coveredBookingIds.length,
      markedPaid: applied.markedPaid.length,
      cancelledLinks: planLinks.length + applied.cancelledLinkIds.length,
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
    },
  });
  return {
    kind: "ok",
    done: doneOf({
      depositId: dep.id,
      programId: head.programId,
      status: paid.status,
      updatedAt: paid.updatedAt,
      coveredBookings: applied.coveredBookingIds.length,
      markedPaid: applied.markedPaid.length,
    }),
    after: {
      tenantId,
      patientId: head.patientId,
      refs: applied.refs,
      cancelledChargeIds: [...new Set([...planLinks, ...applied.cancelledLinkIds])].sort(),
    },
  };
}

// ── Anular el cobro (C-PSM4) ────────────────────────────────────────────────────────────────────────────────────────

/**
 * «Anular cobro» de la seña a mano: PAID(MANUAL) → PENDING. Bajo `lockPlanMoneyInTx`, lee el estado de la asignación
 * (`loadPlanAllocationInTx`: las vivas con su fuente y los hechos de cada turno, los mismos que usa el reintegro de un
 * pago del plan) y decide con `planDepositUncollect` (K2 → `planRefundBlocker`): una sola asignación sobre una sesión
 * realizada, pasada, en sala o cobrada en parte a mano → «La seña ya se usó en sesiones realizadas: no se puede anular»
 * y 0 filas. Si no: (1) revertir sus asignaciones vivas con `refunded` (ANTES: el guard de M38 no deja volver a PENDING
 * con plata puesta en turnos), (2) `recheckPlanCoverageInTx` por turno (un «Pagado con el plan» que perdió la cobertura
 * vuelve a «por cobrar»), (3) la seña a PENDING limpiando el cobro (sale sola de Caja, Ingresos y Reportes) y (4) audit.
 *
 * No re-aplica el crédito de OTROS pagos del plan a los turnos liberados (C-PSM4 no lo pide): ese crédito queda «a favor»
 * y el staff lo aplica con «Aplicar saldo a favor», como hoy. Permiso: el mismo que cobrar (molde `uncollectFeeInTx`).
 */
export async function uncollectPlanDepositInTx(tx: Tx, actor: PlanDepositActor, input: PlanDepositTransitionInput, now: Date): Promise<PlanDepositOutcome> {
  const { tenantId } = actor;
  const head = await depositHeadInTx(tx, tenantId, input.depositId);
  if (!head) return fail("notFound", C.notFound);
  const locked = await lockPlanMoneyInTx(tx, { tenantId, patientId: head.patientId, programId: head.programId });
  const program = await programFactsInTx(tx, tenantId, head.programId);
  if (!program) return fail("notFound", C.notFound);
  const dep = lockedOf(locked.deposits, input.depositId);
  const caps = await actorCapsInTx(tx, actor);
  const responsible = program.practitionerId ?? dep?.practitionerId ?? null;
  if (!responsible || !(await mayCollectInTx(tx, actor, caps, responsible, head.patientId))) return fail("forbidden", C.collectForbidden);

  if (dep?.status === "PENDING" && (await priorByKeyInTx(tx, tenantId, dep.id, PLAN_DEPOSIT_AUDIT.uncollect, input.idempotencyKey))) {
    return {
      kind: "ok",
      done: doneOf({ depositId: dep.id, programId: head.programId, status: dep.status, updatedAt: dep.updatedAt, replayed: true }),
      after: { tenantId, patientId: head.patientId, refs: [], cancelledChargeIds: [] },
    };
  }
  if (!dep) return fail("notCollectedByHand", PLAN_DEPOSIT_COPY.notCollectedByHand);
  if (!sameVersion(dep.updatedAt, input.expectedUpdatedAt)) return fail("stale", C.stale);
  if (dep.status !== "PAID" || dep.paidVia !== "MANUAL") return fail("notCollectedByHand", PLAN_DEPOSIT_COPY.notCollectedByHand);

  const state = await loadPlanAllocationInTx(tx, { tenantId, programId: head.programId });
  const factsById = new Map(state.input.bookings.map((b) => [b.id, b] as const));
  const mine = state.input.live.filter((a) => a.depositId === dep.id);
  const allocations = mine.map((a) => {
    const b = factsById.get(a.bookingId);
    // Un turno que no se leyó (la FK compuesta lo impide) cuenta como consumido: fail-closed, no se anula.
    const booking: PlanRefundBookingFacts = b
      ? {
          status: b.status,
          paymentStatus: b.paymentStatus,
          collectedByHand: !!b.collectedByHand,
          scheduledFor: b.scheduledFor,
          attendingAt: b.attendingAt ?? null,
          ownFullPaid: b.ownFullPaid,
          legacyMoney: b.legacyMoney,
          inFlight: b.inFlight,
        }
      : { status: "COMPLETED", paymentStatus: "PAID", collectedByHand: true, scheduledFor: new Date(0), attendingAt: null };
    return { allocationId: a.id, bookingId: a.bookingId, booking };
  });
  const decision = planDepositUncollect({ deposit: { status: dep.status, paidVia: dep.paidVia }, allocations, now });
  if (!decision.ok) {
    return decision.reason === "used"
      ? fail("used", PLAN_DEPOSIT_COPY.usedInSessions)
      : fail("notCollectedByHand", PLAN_DEPOSIT_COPY.notCollectedByHand);
  }

  if (decision.revertAllocationIds.length > 0) {
    const reverted = await tx.$executeRaw`
      UPDATE "OnlineChargeAllocation"
         SET "reversedAt" = (now() AT TIME ZONE 'UTC'), "reverseReason" = 'refunded', "reversedByUserId" = ${actor.userId}
       WHERE "tenantId" = ${tenantId} AND "depositId" = ${dep.id} AND "reversedAt" IS NULL
         AND "id" = ANY(${decision.revertAllocationIds}::text[])`;
    // Con el lock del paso 3 nadie más asigna de esta seña: menos filas = el estado leído no es el de la base.
    if (reverted !== decision.revertAllocationIds.length) throw new Error("uncollectPlanDepositInTx: asignaciones de la seña cambiaron bajo el lock");
  }
  const unmarked: string[] = [];
  for (const bookingId of decision.recheckBookingIds) {
    if ((await recheckPlanCoverageInTx(tx, { tenantId, bookingId })).unmarked) unmarked.push(bookingId);
  }
  const nowIso = now.toISOString();
  const [pending] = await tx.$queryRaw<VersionRow[]>`
    UPDATE "PlanDeposit"
       SET "status" = 'PENDING', "paidVia" = NULL, "paymentMethod" = NULL, "collectedById" = NULL, "paidAt" = NULL,
           "updatedAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC')
     WHERE "id" = ${dep.id} AND "tenantId" = ${tenantId} AND "programId" = ${head.programId}
       AND "status" = 'PAID' AND "paidVia" = 'MANUAL'
    RETURNING "status", "updatedAt"`;
  if (!pending) throw new Error("uncollectPlanDepositInTx: la seña cambió bajo el lock");
  await auditInTx(tx, {
    tenantId,
    actorId: actor.userId,
    action: PLAN_DEPOSIT_AUDIT.uncollect,
    entity: "PlanDeposit",
    entityId: dep.id,
    payload: {
      depositId: dep.id,
      programId: head.programId,
      amountCents: dep.amountCents,
      reversedAllocations: decision.revertAllocationIds.length,
      unmarked: unmarked.length,
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
    },
  });
  const refs = decision.recheckBookingIds.flatMap((id) => {
    const r = state.refOf.get(id);
    return r ? [r] : [];
  });
  return {
    kind: "ok",
    done: doneOf({ depositId: dep.id, programId: head.programId, status: pending.status, updatedAt: pending.updatedAt, unmarked: unmarked.length }),
    after: { tenantId, patientId: head.patientId, refs, cancelledChargeIds: [] },
  };
}

// ── Perdonar (C-PSM4, D-CF6-B11) ────────────────────────────────────────────────────────────────────────────────────

/**
 * «Perdonar seña» (PENDING → WAIVED `manual`): el responsable del plan o el Titular (`account.manage`), el mismo
 * criterio que perdonar un cargo (`canDecideFee`): un actor sin profesional nunca es «el responsable». Una
 * perdonada no se regenera (D-CF6-B17). Locks: pasos 1 y 3 (no toca turnos ni asignaciones). El link «Seña del plan»
 * ACTIVE (si el equipo o el portal lo generaron) se anula con `manual` (paso 5, por UPDATE): ya no hay seña que pedir;
 * uno AUTHORIZED no se toca (si entra, es un pago del plan más y va al crédito).
 */
export async function waivePlanDepositInTx(tx: Tx, actor: PlanDepositActor, input: PlanDepositTransitionInput, now: Date): Promise<PlanDepositOutcome> {
  const { tenantId } = actor;
  const head = await depositHeadInTx(tx, tenantId, input.depositId);
  if (!head) return fail("notFound", C.notFound);
  await lockPlanPatient(tx, { tenantId, patientId: head.patientId });
  const deposits = await lockPlanDepositsInTx(tx, { tenantId, programId: head.programId });
  const program = await programFactsInTx(tx, tenantId, head.programId);
  if (!program) return fail("notFound", C.notFound);
  const dep = lockedOf(deposits, input.depositId);
  const caps = await actorCapsInTx(tx, actor);
  // D-CF6-B11 = el criterio de perdonar un cargo (`canDecideFee`): el Titular, o el profesional que ES el responsable (un
  // actor sin profesional, la Secretaria o Facturación, nunca lo es: IAM-4a, `isActorPractitioner`).
  // W2-REV-3 (cierre Z, ZF1): el responsable es SOLO el del plan, como el botón del panel (`canWaive` en
  // `getPlanPaymentPanel`). Antes caía en `dep.practitionerId` con el plan sin responsable: el profesional de la seña
  // perdonaba por la action sin ver el botón. Sin responsable, solo el Titular.
  const mayWaive = caps.has("account.manage") || isActorPractitioner(actor, program.practitionerId);
  if (!mayWaive) return fail("forbidden", C.waiveForbidden);

  if (!dep) {
    // Fuera del lote vivo = WAIVED (de ahí no sale). Con la misma clave es el reintento de esta apertura.
    if (await priorByKeyInTx(tx, tenantId, input.depositId, PLAN_DEPOSIT_AUDIT.waive, input.idempotencyKey)) {
      const v = await currentVersionInTx(tx, tenantId, input.depositId);
      return {
        kind: "ok",
        done: doneOf({ depositId: input.depositId, programId: head.programId, status: v.status, updatedAt: v.updatedAt, replayed: true }),
        after: { tenantId, patientId: head.patientId, refs: [], cancelledChargeIds: [] },
      };
    }
    return fail("notPending", PLAN_DEPOSIT_COPY.notPending);
  }
  if (!sameVersion(dep.updatedAt, input.expectedUpdatedAt)) return fail("stale", C.stale);
  if (planDepositWaiveBlock({ status: dep.status })) return fail("notPending", PLAN_DEPOSIT_COPY.notPending);

  const nowIso = now.toISOString();
  const [waived] = await tx.$queryRaw<VersionRow[]>`
    UPDATE "PlanDeposit"
       SET "status" = 'WAIVED', "waiveReason" = 'manual', "waivedByUserId" = ${actor.userId},
           "waivedAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC'), "updatedAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC')
     WHERE "id" = ${dep.id} AND "tenantId" = ${tenantId} AND "programId" = ${head.programId} AND "status" = 'PENDING'
    RETURNING "status", "updatedAt"`;
  if (!waived) return fail("stale", C.stale);
  const links = await tx.$queryRaw<{ id: string }[]>`
    UPDATE "OnlineCharge"
       SET "status" = 'CANCELLED', "cancelledAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC'), "cancelledByUserId" = ${actor.userId},
           "cancelReason" = 'manual', "updatedAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC')
     WHERE "tenantId" = ${tenantId} AND "programId" = ${head.programId} AND "status" = 'ACTIVE'
       AND "concept" = ${PLAN_DEPOSIT_CHARGE_CONCEPT}
    RETURNING "id"`;
  await auditInTx(tx, {
    tenantId,
    actorId: actor.userId,
    action: PLAN_DEPOSIT_AUDIT.waive,
    entity: "PlanDeposit",
    entityId: dep.id,
    payload: {
      depositId: dep.id,
      programId: head.programId,
      amountCents: dep.amountCents,
      reason: "manual",
      cancelledLinks: links.length,
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
    },
  });
  return {
    kind: "ok",
    done: doneOf({ depositId: dep.id, programId: head.programId, status: waived.status, updatedAt: waived.updatedAt }),
    after: { tenantId, patientId: head.patientId, refs: [], cancelledChargeIds: links.map((l) => l.id).sort() },
  };
}
