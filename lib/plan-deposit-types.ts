/**
 * [CF6-PSM-K2] Seña del plan (M38 `PlanDeposit`, ADR-052): tipos, constantes y copy. Sin lógica, sin DB, client-safe
 * (solo `formatARS`): lo importan la lógica pura (`lib/plan-deposit-logic.ts`), el server (PSM-DEP/PAY/PAYR/PORT) y la UI
 * (PSM-U-PLAN/U-PORT) sin arrastrar el motor de asignación al bundle.
 *
 * Por qué una fila y no algo derivado de los pagos del plan (B.1 #3): la seña tiene quién la cobró, con qué medio y
 * cuándo (Caja la cuenta una vez, por `paidAt`, C-PSM10), y se puede perdonar o anular sin borrar nada (BC4).
 */
import { formatARS } from "@/lib/format";

/** `PlanDeposit.status` (TEXT + CHECK `PlanDeposit_state_check`, sin enum). */
export type PlanDepositStatus = "PENDING" | "PAID" | "WAIVED";
export const PLAN_DEPOSIT_STATUSES = ["PENDING", "PAID", "WAIVED"] as const satisfies readonly PlanDepositStatus[];

/** `PlanDeposit.paidVia`: a mano (medio + quién, C-AS2) o por Mercado Pago (el pago del plan de M28 que la saldó). */
export type PlanDepositPaidVia = "MANUAL" | "ONLINE";

/**
 * `PlanDeposit.waiveReason`: `manual` (la perdonó el responsable o el Titular, C-PSM4), `plan_closed` (se canceló o
 * archivó el plan con la seña PENDING, o se repreció a «sin precio», C-PSM11) y `refunded` (se reintegró el pago de MP
 * que la saldó, C-PSM5; conserva el rastro del cobro).
 */
export type PlanDepositWaiveReason = "manual" | "plan_closed" | "refunded";

/**
 * Rango del CHECK `PlanDeposit_amount_check` ($1..$1.000.000). Mismo rango que `OnlineCharge_amount_check`
 * (`MIN/MAX_ONLINE_CHARGE_CENTS`): una seña siempre se puede cobrar por Mercado Pago en un solo pago.
 */
export const PLAN_DEPOSIT_MIN_CENTS = 100;
export const PLAN_DEPOSIT_MAX_CENTS = 100_000_000;

/** `PlanPolicyRule.depositKind` (TEXT + CHECK `PlanPolicyRule_deposit_check`). */
export type PlanDepositKind = "NONE" | "FIXED" | "PERCENT";

/**
 * Lo que la lógica de la seña lee de la versión de `PlanPolicyRule` (la foto del plan). Estructural a propósito: el tipo
 * completo de la regla es de PSM-K1 (`lib/plan-policy-types.ts`) y cualquier fila suya lo cumple.
 */
export type PlanDepositRuleFacts = {
  depositKind: PlanDepositKind;
  depositFixedCents: number | null;
  depositPercentBps: number | null;
};

/**
 * La seña viva de un plan, como la devuelve `planMoneyByProgramInTx` (`deposit`, C-PSM6) y la leen el panel del plan,
 * el portal y la ficha. A lo sumo una viva por plan (único parcial `PlanDeposit_programId_live_key`); una WAIVED no se
 * regenera (D-CF6-B17).
 */
export type PlanDepositSummary = {
  id: string;
  status: PlanDepositStatus;
  amountCents: number;
  paidVia: PlanDepositPaidVia | null;
};

/** C-PSM5, literal: el concepto del pago del plan que salda la seña (sin título del plan ni servicio: C-PSM13). */
export const PLAN_DEPOSIT_CHARGE_CONCEPT = "Seña del plan";

/** Por qué no se ofrece «Pagar la seña» (portal) o el link de la seña (equipo). */
export type PlanDepositPayBlock =
  | "not-pending"
  | "mp-off"
  | "not-payable"
  | "policy-off"
  | "no-online"
  | "no-account"
  | "in-flight"
  | "nothing-due"
  | "below-min";

/**
 * Copy (voseo; vocabulario de §25.10: «seña», «link de pago», «Mercado Pago»). Los literales de los contratos van tal
 * cual; el resto son defaults de PSM-K2 (anotados en `cf6b-hallazgos.md`).
 */
export const PLAN_DEPOSIT_COPY = {
  /** C-PSM13: fila de Pagos del portal y rótulo del panel del plan. */
  row: "Seña del plan",
  /** C-PSM13: botón del portal. */
  pay: "Pagar la seña",
  /** C-PSM13: la fila sin botón (sin MP, política OFF o la foto no cobra por MP). */
  payAtClinic: "Se paga en el consultorio",
  /** C-PSM13: Inicio del portal, en fila aparte (no se suma a «Te falta pagar»). */
  homePending: (cents: number) => `Tenés que pagar la seña de tu plan: ${formatARS(cents)}.`,
  /** P0-14: chip del plan con la seña PENDING. */
  pendingChip: "Seña pendiente",
  /** C-PSM4, literal: «Anular cobro» con sesiones realizadas cubiertas por la seña. */
  usedInSessions: "La seña ya se usó en sesiones realizadas: no se puede anular",
  /** Defaults de PSM-K2 para el cobro, el perdón y la anulación a mano (C-PSM4). */
  notPending: "Esta seña ya no está pendiente.",
  notCollectedByHand: "Solo se puede anular el cobro de una seña cobrada en el consultorio.",
  planPaymentInFlight: "Hay un pago del plan en proceso con Mercado Pago: esperá a que se acredite o se rechace.",
  /**
   * `planDepositCollectBlock` = `covered` (INT-W1, W1-REV-2; default hasta que decida Martin): lo que falta pagar del plan
   * es menos que la seña, y cobrarla entera dejaría plata «a favor». ZB-2 (cierre Z): un solo literal, cierto también con
   * el plan ya pago (falta 0); antes decía «casi pago… cobrá lo que falta» al lado de «el plan ya está pago».
   */
  collectCovered: "Al plan le falta pagar menos que la seña: perdoná la seña y, si falta algo, cobralo como pago del plan.",
  /** Por qué no sale «Pagar la seña» / el link (defaults de PSM-K2). */
  block: {
    "not-pending": "Esta seña ya no está pendiente.",
    "mp-off": "Los cobros con Mercado Pago no están disponibles en este momento.",
    "not-payable": "Este plan no se puede cobrar online.",
    "policy-off": "Se paga en el consultorio",
    "no-online": "Se paga en el consultorio",
    "no-account": "No hay una cuenta de Mercado Pago conectada para cobrar este plan.",
    "in-flight": "Hay un pago del plan en proceso con Mercado Pago: esperá a que se acredite o se rechace.",
    "nothing-due": "Este plan no tiene nada para pagar.",
    "below-min": "Lo que falta pagar es menos de $ 1: no se puede cobrar con Mercado Pago.",
  },
} as const satisfies { block: Record<PlanDepositPayBlock, string>; [k: string]: unknown };
