/**
 * [CF6-PSM-K2] Seña del plan, pura (M38 `PlanDeposit`, ADR-052; contratos C-PSM3, C-PSM4, C-PSM5 y C-PSM11 del Anexo B,
 * `wip-20/cf6-design-psm.md` §B.3). Sin DB, sin red, sin reloj propio (`now` entra por parámetro).
 *
 * Lo consumen:
 *   - PSM-PLAN (W2): el alta (`createPlanInTx`: monto e idempotencyKey de la fila) y el cierre del plan;
 *   - PSM-DEP (W2): cobrar, anular y perdonar a mano (los gates de estado; los permisos los mira el server con caps);
 *   - PSM-PAY / PSM-PORT (W2): el link «Seña del plan» del equipo y «Pagar la seña» del portal (`canPayPlanDeposit`).
 *
 * Por qué vive aparte y puro: el monto de la seña lo escribe el server UNA vez (inmutable en la base) y lo muestran el
 * panel, el portal y el mail; si cada uno lo calculara, un redondeo distinto prometería una seña que no es la de la fila.
 * Plata 100 % en centavos `Int`; un float o un negativo tira `RangeError` (bug del caller, molde `plan-payment-logic`).
 */
import { percentOfCentsHalfUpPesos } from "@/lib/absence-fee-logic";
import {
  planNotPayableDetail,
  planRefundBlocker,
  type PlanNotPayableDetail,
  type PlanProgramStatus,
  type PlanRefundBookingFacts,
} from "@/lib/plan-payment-logic";
import {
  PLAN_DEPOSIT_MAX_CENTS,
  PLAN_DEPOSIT_MIN_CENTS,
  type PlanDepositPaidVia,
  type PlanDepositPayBlock,
  type PlanDepositRuleFacts,
  type PlanDepositStatus,
} from "@/lib/plan-deposit-types";

const isCents = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
function cents(n: unknown, what: string): number {
  if (!isCents(n)) throw new RangeError(`plan-deposit-logic: ${what} inválido (${String(n)})`);
  return n;
}

// ── C-PSM3 · nacimiento y monto ─────────────────────────────────────────────────────────────────────────────────────

const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

/**
 * C-PSM3, literal: `plandep:<programId>`. Una por plan: un replay del alta no crea otra (y el único parcial
 * `PlanDeposit_programId_live_key` deja una viva). 8 + 40 = 48 ≤ 120 (CHECK `PlanDeposit_idempotencyKey_check`, 8..120).
 */
export function planDepositIdempotencyKey(programId: string): string {
  if (!ID_RE.test(programId)) throw new RangeError("planDepositIdempotencyKey: programId inválido");
  return `plandep:${programId}`;
}

/**
 * C-PSM3: el monto de la seña al crear el plan, o `null` = sin fila.
 *   - NONE (la foto no pide seña) → null.
 *   - Plan sin precio (`agreedCents` null o 0) → null (D-CF6-B7).
 *   - FIXED → tal cual. PERCENT → bps del pactado al crear (paquete, o precio × sesiones: `planAgreedCents`), half-up a
 *     PESOS con `percentOfCentsHalfUpPesos` (el mismo redondeo que la multa, D-AUS-11).
 *   - En los dos casos el tope es el pactado (una seña mayor que el plan sería un pago de más disfrazado).
 *   - Menos de $1 → null (C-PSM3; mismo piso que el CHECK `PlanDeposit_amount_check`).
 *   - Default de PSM-K2 (PSM-K2-H1): más de $1.000.000 (techo del CHECK, y de un pago de Mercado Pago) → el techo. Sin
 *     esto, un 50 % de un paquete de $3.000.000 abortaba el alta del plan con 23514.
 * El monto no cambia nunca (D-CF6-B4): este cálculo corre una sola vez, en la tx del alta.
 */
export function planDepositAmountCents(i: { rule: PlanDepositRuleFacts; agreedCents: number | null }): number | null {
  const r = i.rule;
  if (r.depositKind === "NONE") return null;
  if (i.agreedCents == null) return null;
  const agreed = cents(i.agreedCents, "agreedCents");
  if (agreed === 0) return null;
  let amount: number;
  if (r.depositKind === "FIXED") {
    amount = cents(r.depositFixedCents, "depositFixedCents");
  } else if (r.depositKind === "PERCENT") {
    const bps = r.depositPercentBps;
    if (!Number.isSafeInteger(bps) || (bps as number) < 1 || (bps as number) > 10_000) {
      throw new RangeError(`plan-deposit-logic: depositPercentBps inválido (${String(bps)})`);
    }
    amount = percentOfCentsHalfUpPesos(agreed, bps as number);
  } else {
    throw new RangeError(`plan-deposit-logic: depositKind inválido (${String(r.depositKind)})`);
  }
  amount = Math.min(amount, agreed, PLAN_DEPOSIT_MAX_CENTS);
  return amount < PLAN_DEPOSIT_MIN_CENTS ? null : amount;
}

/**
 * C-PSM3 / C-PSM5: lo que se le PIDE al paciente = min(monto de la seña, falta pagar del plan). El monto de la fila no
 * cambia; si el plan ya está casi pago, se pide menos (y nunca algo que deje «a favor»). Sin precio (`dueCents` null) →
 * 0: no hay seña en un plan sin precio.
 */
export function planDepositRequestedCents(i: { amountCents: number; dueCents: number | null }): number {
  const amount = cents(i.amountCents, "amountCents");
  if (i.dueCents == null) return 0;
  return Math.min(amount, cents(i.dueCents, "dueCents"));
}

// ── C-PSM5 · seña por Mercado Pago ──────────────────────────────────────────────────────────────────────────────────

/** Mismo criterio que `decideOnlineCharge` (fail-closed: un modo desconocido es «apagado»). */
const CONNECT_MODES_ON: ReadonlySet<string> = new Set(["fake", "sandbox", "live"]);

export type PlanDepositPayDecision =
  | { ok: true; amountCents: number }
  | { ok: false; reason: Exclude<PlanDepositPayBlock, "not-payable"> }
  | { ok: false; reason: "not-payable"; detail: PlanNotPayableDetail };

/**
 * C-PSM5: ¿se puede generar (o reusar) el link de la seña, y por cuánto? Es un pago del plan de M28 (`OnlineCharge.
 * programId`) por `min(seña, falta pagar)` con concepto «Seña del plan». `dueCents` lo calcula el server DENTRO de la tx
 * con los locks de C-PSM12 (`planPaymentView`); acá solo se decide.
 *
 * - **El equipo genera el link siempre** (`via: "staff"`): sin mirar la política ni `chargeViaMp` (como P6 para el plan).
 * - **El portal** ofrece «Pagar la seña» con MP prendido, cuenta ACTIVE, política de cobros distinta de OFF y
 *   `chargeViaMp` de la foto. **Sin mirar `planPaymentMode`** (D-CF6-B15): por eso el modo no es ni siquiera una entrada.
 * - Plan pagable como cualquier pago del plan (`planNotPayableDetail`: responsable, sin archivar, ACTIVE o COMPLETED, con
 *   precio): `online_charge_guard` de M33 exige lo mismo.
 * - Un pago del plan AUTHORIZED (o un cobro de un turno del plan) → `in-flight`.
 *
 * Orden: lo de la seña primero (solo una PENDING se paga), después lo definitivo (MP, plan), lo que resuelve el consultorio
 * (política, foto, cuenta) y al final lo que se resuelve solo (en proceso) o no hace falta (nada que pagar).
 */
export function canPayPlanDeposit(i: {
  via: "staff" | "portal";
  /** `mpConnectMode()` normalizado. */
  connectMode: string;
  /** La cuenta que cobraría el pago del plan (la del responsable o la del consultorio) está ACTIVE. */
  accountActive: boolean;
  /** `BookingPaymentPolicy.mode` del consultorio; null = sin fila (= OFF, como `decideOnlineCharge`). */
  policyMode: string | null;
  /** `PlanPolicyRule.chargeViaMp` de la foto del plan (`TreatmentProgram.planRuleId`). */
  ruleChargeViaMp: boolean;
  program: { status: PlanProgramStatus; archived: boolean; hasPrice: boolean; practitionerId: string | null };
  /** La seña viva del plan (null = no tiene). */
  deposit: { status: PlanDepositStatus; amountCents: number } | null;
  /** Falta pagar del plan (`planPaymentView`), null sin precio. */
  dueCents: number | null;
  inFlight: boolean;
}): PlanDepositPayDecision {
  if (!i.deposit || i.deposit.status !== "PENDING") return { ok: false, reason: "not-pending" };
  if (!CONNECT_MODES_ON.has(i.connectMode)) return { ok: false, reason: "mp-off" };
  const detail = planNotPayableDetail(i.program, i.dueCents);
  if (detail) return { ok: false, reason: "not-payable", detail };
  if (i.via === "portal") {
    if (i.policyMode !== "OPTIONAL" && i.policyMode !== "REQUIRED") return { ok: false, reason: "policy-off" };
    if (!i.ruleChargeViaMp) return { ok: false, reason: "no-online" };
  }
  if (!i.accountActive) return { ok: false, reason: "no-account" };
  if (i.inFlight) return { ok: false, reason: "in-flight" };
  const amount = planDepositRequestedCents({ amountCents: i.deposit.amountCents, dueCents: i.dueCents });
  if (amount === 0) return { ok: false, reason: "nothing-due" };
  if (amount < PLAN_DEPOSIT_MIN_CENTS) return { ok: false, reason: "below-min" };
  // ≤ $1.000.000 siempre (CHECK de la seña = CHECK del cobro); el `min` es la defensa ante una fila que no salió de la base.
  return { ok: true, amountCents: Math.min(amount, PLAN_DEPOSIT_MAX_CENTS) };
}

/**
 * C-PSM5: un pago del plan que entra a PAID con la seña PENDING la deja PAID(ONLINE, `paidChargeId`, `paidAt =
 * approvedAt`) en la misma tx del webhook. «Cualquier» pago del plan, también uno por un monto menor que la seña
 * (P0B-H19: es la letra del contrato).
 */
export function planDepositSettlesOnPlanChargePaid(deposit: { status: PlanDepositStatus } | null): boolean {
  return deposit?.status === "PENDING";
}

/**
 * C-PSM5: si el pago del plan que saldó la seña pasa a REFUNDED, la seña queda WAIVED `refunded` conservando el rastro
 * (el guard de M38 rechaza borrarlo). Solo la que saldó ESE cobro.
 */
export function planDepositWaivedByRefund(
  deposit: { status: PlanDepositStatus; paidVia: PlanDepositPaidVia | null; paidChargeId: string | null } | null,
  refundedChargeId: string
): boolean {
  return deposit?.status === "PAID" && deposit.paidVia === "ONLINE" && deposit.paidChargeId === refundedChargeId;
}

// ── C-PSM4 · a mano: cobrar, anular, perdonar (gates de estado; los permisos los mira el server) ───────────────────────

export type PlanDepositCollectBlock = "not-pending" | "in-flight" | "covered";

/**
 * Cobrar a mano: solo una PENDING, nunca con un pago del plan AUTHORIZED (MP podría saldarla también) y nunca si lo que
 * falta pagar del plan es MENOS que la seña (`covered`).
 *
 * `covered` (INT-W1, W1-REV-2 = PSM-K2-H6; default hasta que decida Martin): C-PSM3 dice «lo que se le pide al paciente
 * es `min(monto, falta pagar)`», pero cobrarla a mano la deja PAID por su `amountCents` ENTERO (la base no tiene «monto
 * cobrado», el monto es inmutable y el guard de M38 lo usa como tope de la fuente). Plan de $100.000 con $90.000 pagos y
 * seña de $20.000: se cobraban $20.000 y quedaban $10.000 «a favor», o sea, se le cobraba de más al paciente. Ahora se
 * rechaza con `PLAN_DEPOSIT_COPY.collectCovered` (perdonar la seña y cobrar lo que falta como pago del plan). Un
 * `dueCents` null (plan sin precio: no debería tener seña PENDING, C-PSM11) también es `covered`. Alternativa descartada
 * por ahora: aceptar el «a favor» y avisarlo en el `useConfirm`.
 */
export function planDepositCollectBlock(i: {
  status: PlanDepositStatus;
  planChargeInFlight: boolean;
  amountCents: number;
  /** «Falta pagar» del plan (≥ 0; el mismo que recibe `planDepositRequestedCents`), null = plan sin precio. */
  dueCents: number | null;
}): PlanDepositCollectBlock | null {
  if (i.status !== "PENDING") return "not-pending";
  if (i.planChargeInFlight) return "in-flight";
  if (planDepositRequestedCents({ amountCents: i.amountCents, dueCents: i.dueCents }) < i.amountCents) return "covered";
  return null;
}

/** Perdonar (PENDING → WAIVED `manual`): solo una PENDING. Una perdonada no se regenera (D-CF6-B17). */
export function planDepositWaiveBlock(i: { status: PlanDepositStatus }): "not-pending" | null {
  return i.status === "PENDING" ? null : "not-pending";
}

export type PlanDepositUncollect =
  | { ok: true; revertAllocationIds: string[]; recheckBookingIds: string[] }
  | { ok: false; reason: "not-collected-by-hand" | "used" };

/**
 * «Anular cobro» de la seña a mano (C-PSM4): solo una PAID(MANUAL), y solo si TODAS sus asignaciones vivas son
 * reversibles según `planRefundBlocker` (el mismo criterio que el reintegro total de un pago del plan). Si alguna cubre
 * una sesión realizada, pasada, en sala o cobrada en parte a mano → `used` («La seña ya se usó en sesiones realizadas: no
 * se puede anular»). Si no: revertir esas filas con `refunded` (antes de volver a PENDING: el guard de M38 lo exige),
 * `recheckPlanCoverageInTx` por turno y la seña vuelve a PENDING.
 */
export function planDepositUncollect(i: {
  deposit: { status: PlanDepositStatus; paidVia: PlanDepositPaidVia | null };
  /** Las asignaciones VIVAS de esta seña, con los hechos de su turno. */
  allocations: readonly { allocationId: string; bookingId: string; booking: PlanRefundBookingFacts }[];
  now: Date;
}): PlanDepositUncollect {
  if (i.deposit.status !== "PAID" || i.deposit.paidVia !== "MANUAL") return { ok: false, reason: "not-collected-by-hand" };
  if (planRefundBlocker(i.allocations.map((a) => a.booking), i.now)) return { ok: false, reason: "used" };
  return {
    ok: true,
    revertAllocationIds: i.allocations.map((a) => a.allocationId).sort(),
    recheckBookingIds: [...new Set(i.allocations.map((a) => a.bookingId))].sort(),
  };
}

// ── C-PSM11 · repreciar a «sin precio» ──────────────────────────────────────────────────────────────────────────────

/**
 * C-PSM11: repreciar a «sin precio» se rechaza con una seña PAID (`planHasPaymentsInTx` la cuenta como pago); con una
 * PENDING, la seña queda WAIVED `plan_closed`. Cancelar o archivar el plan: `releaseOnPlanCancel(...).waiveDepositIds`.
 */
export function planDepositOnUnprice(deposit: { status: PlanDepositStatus } | null): "none" | "waive" | "reject" {
  if (!deposit) return "none";
  if (deposit.status === "PAID") return "reject";
  return deposit.status === "PENDING" ? "waive" : "none";
}
