/**
 * [CF5-K] DTOs de imputar y reintegrar cobros online (CF5, `cf5-design-mon.md` §3.1, literales). Contrato CONGELADO
 * entre las actions (`lib/online-charge-actions.ts`, ACT en W3), los internos (IMP, MPW en W2), las lecturas (RD) y la UI
 * (UIM): cambiar una forma acá es cambiar un contrato.
 *
 * Client-safe: solo tipos. Fechas en ISO y `*Label` ya en hora AR desde el server (cruzan el borde server → cliente).
 */
import type { ChargeKind, ImputedKind } from "@/lib/online-charge-logic";
import type { RefundPermission } from "@/lib/online-charge-imputation-logic";
import type { ActionResult } from "@/lib/validation";

/** Un turno impago del mismo paciente y profesional al que se puede imputar el pago (drawer «Imputar»). */
export type ImputationTargetView = {
  bookingId: string;
  scheduledFor: string;
  whenLabel: string;
  serviceName: string;
  status: "CONFIRMED" | "COMPLETED";
  /** Para el optimistic lock (`expectedTargetUpdatedAt`): si cambió, «Ese turno cambió. Recargamos la lista.». */
  updatedAt: string;
  copagoCents: number;
  depositCents: number;
  remainingCents: number;
  fit: "exact" | "partial" | "excess";
  afterCents: number;
  inPlan: boolean;
};

export type ImputationTargetsView = {
  charge: {
    id: string;
    amountCents: number;
    kind: ChargeKind;
    approvedAtLabel: string | null;
    practitionerName: string | null;
    sourceLabel: string;
  };
  targets: ImputationTargetView[];
  truncated: boolean;
};

export type ImputeOnlineChargeInput = { chargeId: string; targetBookingId: string; expectedTargetUpdatedAt: string };
export type ImputeOnlineChargeResult = {
  imputedKind: ImputedKind;
  targetBookingId: string;
  remainingCents: number;
  cancelledLinks: number;
  replay: boolean;
};
/** `stale: true` = el destino cambió (optimistic lock): la UI recarga la lista. */
export type ImputeActionResult = ActionResult<ImputeOnlineChargeResult> | { ok: false; error: string; stale: true };

export type RefundOnlineChargeInput = { chargeId: string };
export type RefundOnlineChargeResult = { state: "refunded" | "requested"; amountCents: number; imputedTargetReopened: boolean };

/** Qué puede hacer el viewer con un cobro (lo arma `chargeViewOf`; `OnlineChargeView.actions`). */
export type ChargeActionsView = {
  impute: boolean;
  refund: RefundPermission;
  refundPending: boolean;
  /**
   * [PP-STAFF3] Hallazgo 107: el viewer PODRÍA reintegrar (`refund` ≠ null) pero la regla del pago del plan lo impide
   * (`plan-consumed`: hay sesiones realizadas, P1). La UI pinta el botón DESHABILITADO con `REFUND_COPY.planConsumed`
   * antes de pedir la verificación en dos pasos. Opcional: los fixtures previos a PP no lo traen (= sin bloqueo).
   */
  refundBlocked?: "plan-consumed" | null;
};

/**
 * La imputación vista desde el cobro (`out`: «Imputado al turno del …») o desde el turno destino (`in`: «Pago del turno
 * del …» / de un link sin turno). `null` = sin imputar.
 */
export type ChargeImputationView =
  | { direction: "out"; bookingId: string; whenLabel: string; kind: ImputedKind }
  | { direction: "in"; fromBookingId: string | null; fromLabel: string; kind: ImputedKind }
  | null;
