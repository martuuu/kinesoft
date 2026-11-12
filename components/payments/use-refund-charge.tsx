"use client";

/**
 * [CF5-UIM] «Reintegrar» un cobro online desde la app (CF5, `cf5-design-mon.md` §3.1; D-CF5-7/8, decisión de Martin del
 * 10-nov: lo hace el DUEÑO de la cuenta de Mercado Pago, siempre por el total).
 *
 * Lo comparten el drawer del turno, Facturación del paciente y /cobros: la confirmación, el step-up y los textos son uno
 * solo, así un reintegro se pide igual en las tres superficies.
 *
 * - **Quién**: lo decide el server (`OnlineChargeView.actions.refund`, `refundPermission`). «allowed» = el botón;
 *   «owner-only» = el botón DESHABILITADO con la explicación de quién lo hace (`REFUND_COPY.ownerPractitioner` /
 *   `ownerClinic`): esconderlo dejaba a la Secretaría buscando dónde se reintegraba; null = nada.
 * - **Cuenta del consultorio**: el Titular pasa la verificación en dos pasos (`useSaveAction({ stepUp: true })`, que
 *   envuelve la action con `useStepUpAction`: el server corta con `requireStepUp` ANTES de la tx, se abre el modal y se
 *   reintenta una vez). El modal solo se abre si hay un `<StepUpProvider>` arriba: lo montan las tres superficies
 *   (`CobrosClient`, `BookingMoneySection`, `FacturacionView`; CF5-ZF2, ZB-1). Sin provider corre el fallback, que
 *   devuelve «Esta acción pide confirmar que sos vos» sin modal (así estuvo hasta ZF2: el reintegro con la cuenta del
 *   consultorio no andaba nunca). Con la cuenta del profesional no hay step-up (la cuenta ya es suya).
 * - **Confirmación** (`useConfirm`, nunca `window.confirm`): `REFUND_COPY.confirmTitle/Body`, más dos avisos:
 *   - el pago está imputado: el turno al que se imputó vuelve a quedar por cobrar (`REFUND_COPY.imputedWarning`);
 *   - hallazgo 20 de CF5 (MPW): con el reintegro AUTOMÁTICO de un duplicado fallido, «Reintegrar» no devuelve el
 *     duplicado: devuelve el pago de ESTE cobro (el que cubre el turno). Sin el aviso, quien quería devolver el
 *     duplicado le devolvía al paciente el pago bueno y el turno quedaba impago (doble reintegro si después también
 *     reintegraba el duplicado en Mercado Pago).
 * - **Feedback** (diseño UX §1d): toast con el resultado (`REFUND_COPY.done` / `requested`); el error, también en toast
 *   (la fila no tiene dónde pintarlo). El estado nuevo lo pinta cada superficie con `onRefunded` (parche o relectura).
 *
 * Costo: este módulo solo lo importan superficies que ya bajan diferidas (sección de plata del drawer y Facturación,
 * por `import()`) y /cobros. La action baja por `import()` al confirmar (`refundAction`); `useSaveAction`, `useConfirm`
 * y el step-up ya están en el shell. Lo fija `tests/unit/cf5-uim-first-load.test.ts` (clausura de /pacientes/[id]).
 */
import { useCallback, useId, useRef, type CSSProperties } from "react";
import { Button } from "@/components/ui/button";
import { useConfirm, type ConfirmOptions } from "@/components/ui/confirm-dialog";
import { useSaveAction, type SaveOptions, type SaveOutcome, type Saveable, type ToastSpec } from "@/hooks/use-save-action";
import { formatARS } from "@/lib/format";
import type { RefundOnlineChargeInput, RefundOnlineChargeResult } from "@/lib/online-charge-actions-types";
import type { ActionResult } from "@/lib/validation";
import type { RefundPermission } from "@/lib/online-charge-imputation-logic";
import { REFUND_COPY } from "@/lib/online-payments-copy";
import type { OnlineChargeView } from "@/lib/online-payments-types";

/** Textos de la UI que no están en `REFUND_COPY` (ese es el contrato de K; estos son de la pantalla). */
export const REFUND_UI_COPY = {
  busy: "Reintegrando…",
  pending: "Reintegro en curso",
  errorTitle: "No se hizo el reintegro",
  /** El pago está imputado a ESTE turno (la vista «in» del drawer del turno destino). */
  imputedHereWarning: "Este pago cubre este turno: si lo reintegrás, vuelve a quedar por cobrar.",
  /** Imputado, pero el lector no trajo la fecha del destino. */
  imputedElsewhereWarning: "Este pago cubre otro turno: si lo reintegrás, ese turno vuelve a quedar por cobrar.",
  /** Hallazgo 20 (MPW): el reintegro automático del duplicado falló. */
  duplicateFailedWarning: (amount: string) =>
    `Atención: el reintegro automático del pago duplicado no se hizo. «Reintegrar» devuelve este pago (${amount}), no el duplicado. Si querés devolver solo el duplicado, hacelo desde Mercado Pago.`,
  reopened: "El turno al que estaba imputado volvió a quedar por cobrar.",
} as const;

/** Lo que hace falta de un cobro para pedir su reintegro (sale de `OnlineChargeView` con `refundTargetOf`). */
export type RefundTarget = {
  chargeId: string;
  amountCents: number;
  permission: RefundPermission;
  /** Ya se pidió y Mercado Pago no lo confirmó todavía: no se ofrece de nuevo. */
  pending: boolean;
  /** Para «owner-only»: quién lo reintegra. */
  ownerHint: string | null;
  /** Aviso de imputación para la confirmación (null = el pago no está imputado). */
  imputedWarning: string | null;
  /** Hallazgo 20: el reintegro automático de un duplicado de este cobro falló. */
  duplicateRefundFailed: boolean;
  /**
   * [PP-STAFF3] Hallazgo 107: el viewer podría reintegrar, pero la regla lo impide (`plan-consumed`: el pago del plan ya
   * cubrió sesiones realizadas, P1). El botón sale DESHABILITADO con esta explicación, ANTES de la verificación en dos
   * pasos. Opcional: ausente = sin bloqueo.
   */
  blockedHint?: string | null;
};

/**
 * `OnlineChargeView` → `RefundTarget`. El duplicado fallido se reconoce por los avisos que arma el server
 * (`chargeNoticesOf`): «duplicate» + «refund-failed». Si el «refund-failed» fuera de un reintegro pedido desde la app
 * (no del duplicado), el aviso igual es cierto: dice que «Reintegrar» devuelve ESTE pago.
 */
export function refundTargetOf(v: Pick<OnlineChargeView, "id" | "amountCents" | "actions" | "notices" | "imputation" | "practitionerName">): RefundTarget {
  const permission = v.actions?.refund ?? null;
  const imp = v.imputation ?? null;
  const imputedWarning = !imp
    ? null
    : imp.direction === "in"
      ? REFUND_UI_COPY.imputedHereWarning
      : imp.whenLabel
        ? REFUND_COPY.imputedWarning(imp.whenLabel)
        : REFUND_UI_COPY.imputedElsewhereWarning;
  return {
    chargeId: v.id,
    amountCents: v.amountCents,
    permission,
    pending: Boolean(v.actions?.refundPending),
    ownerHint:
      permission?.kind === "owner-only"
        ? permission.owner === "clinic-owner"
          ? REFUND_COPY.ownerClinic
          : REFUND_COPY.ownerPractitioner(v.practitionerName ?? "el profesional")
        : null,
    imputedWarning,
    duplicateRefundFailed: v.notices.includes("duplicate") && v.notices.includes("refund-failed"),
    blockedHint: permission && v.actions?.refundBlocked === "plan-consumed" ? REFUND_COPY.planConsumed : null,
  };
}

/** La confirmación (pura, para el test): primero lo que puede salir mal, después lo que hace. */
export function refundConfirmOptions(t: RefundTarget): ConfirmOptions {
  const amount = formatARS(t.amountCents);
  const message = [
    t.duplicateRefundFailed ? REFUND_UI_COPY.duplicateFailedWarning(amount) : null,
    t.imputedWarning,
    REFUND_COPY.confirmBody,
  ]
    .filter(Boolean)
    .join(" ");
  return { title: REFUND_COPY.confirmTitle(amount), message, confirmLabel: REFUND_COPY.confirmLabel, tone: "danger" };
}

/** Toast del éxito: hecho (MP ya devolvió) o pedido (MP lo confirma por webhook). */
export function refundSuccessToast(r: RefundOnlineChargeResult): ToastSpec {
  const title = r.state === "refunded" ? REFUND_COPY.done(formatARS(r.amountCents)) : REFUND_COPY.requested;
  return r.imputedTargetReopened ? { title, description: REFUND_UI_COPY.reopened } : title;
}

export type RefundControlState =
  | { kind: "none" }
  | { kind: "pending" }
  | { kind: "owner-only"; hint: string }
  | { kind: "blocked"; hint: string }
  | { kind: "allowed"; stepUp: boolean };

/** Qué se pinta (puro). En curso manda: aunque el viewer pueda, no se pide dos veces. */
export function refundControlState(t: RefundTarget): RefundControlState {
  if (t.pending) return { kind: "pending" };
  const p = t.permission;
  if (!p) return { kind: "none" };
  if (p.kind === "owner-only") return { kind: "owner-only", hint: t.ownerHint ?? REFUND_COPY.ownerClinic };
  // [PP-STAFF3] 107: «no se puede» manda sobre «podés»: nunca se llega a pedir la verificación en dos pasos.
  if (t.blockedHint) return { kind: "blocked", hint: t.blockedHint };
  return { kind: "allowed", stepUp: p.stepUp };
}

const refundKey = (chargeId: string) => `refund:${chargeId}`;

/**
 * La action por `import()` recién al confirmar (como `setPatientWhatsAppConsent` en el alta de paciente): este hook lo
 * importan estático Facturación, la sección de plata del turno y /cobros, y un import estático del `"use server"` hacía
 * que cualquier render test de esas superficies evaluara la action con su sesión, RLS y Mercado Pago (los mocks
 * parciales de `@/lib/session` de esos tests rompían al cargar el módulo). En el navegador es una referencia de server
 * action de unos bytes: el costo es el mismo.
 */
const refundAction = async (input: RefundOnlineChargeInput) => (await import("@/lib/online-charge-actions")).refundOnlineCharge(input);

/**
 * El «Reintegrar» entero, sin React (exportado para el test: vitest no corre transitions ni clics). `run` es el de
 * `useSaveAction`: con `stepUp` (cuenta del consultorio) lo envuelve con el step-up de la 2FA. La confirmación va
 * ANTES del `run`: adentro, el botón diría «Reintegrando…» con el diálogo abierto.
 */
export async function performRefund(o: {
  target: RefundTarget;
  confirm: (opts: ConfirmOptions) => Promise<boolean>;
  run: (fn: () => Promise<Saveable<RefundOnlineChargeResult> | null>, opts: SaveOptions<RefundOnlineChargeResult>) => Promise<SaveOutcome<RefundOnlineChargeResult>>;
  refund: (input: RefundOnlineChargeInput) => Promise<ActionResult<RefundOnlineChargeResult>>;
}): Promise<SaveOutcome<RefundOnlineChargeResult>> {
  const st = refundControlState(o.target);
  if (st.kind !== "allowed") return { kind: "skipped" };
  if (!(await o.confirm(refundConfirmOptions(o.target)))) return { kind: "cancelled" };
  return o.run(() => o.refund({ chargeId: o.target.chargeId }), {
    key: refundKey(o.target.chargeId),
    stepUp: st.stepUp,
    success: refundSuccessToast,
    errorTitle: REFUND_UI_COPY.errorTitle,
  });
}

export type UseRefundCharge = {
  /** Confirma y pide el reintegro. `cancelled` = el usuario no confirmó; `skipped` = no corresponde o ya hay uno en vuelo. */
  refund(t: RefundTarget): Promise<SaveOutcome<RefundOnlineChargeResult>>;
  isBusy(chargeId: string): boolean;
  busy: boolean;
};

export function useRefundCharge(o: { onRefunded?: (chargeId: string, r: RefundOnlineChargeResult) => void } = {}): UseRefundCharge {
  const confirm = useConfirm();
  const save = useSaveAction();
  const onRefunded = useRef(o.onRefunded);
  onRefunded.current = o.onRefunded;
  const { run } = save;

  const refund = useCallback(
    async (t: RefundTarget): Promise<SaveOutcome<RefundOnlineChargeResult>> => {
      const out = await performRefund({ target: t, confirm, run, refund: refundAction });
      if (out.kind === "ok") onRefunded.current?.(t.chargeId, out.data);
      return out;
    },
    [confirm, run]
  );

  const { isBusy: isBusyKey } = save;
  const isBusy = useCallback((chargeId: string) => isBusyKey(refundKey(chargeId)), [isBusyKey]);
  return { refund, isBusy, busy: save.busy };
}

const hintStyle: CSSProperties = { margin: 0, fontSize: 12, color: "var(--navy-500)", flexBasis: "100%" };

/**
 * El control de «Reintegrar» (presentacional, para las tres superficies). Owner-only: el botón deshabilitado y, debajo,
 * quién lo hace (`aria-describedby`, así el lector de pantalla también lo dice). Bloqueado (PP-STAFF3, 107): igual, con
 * por qué no se puede. En curso: el texto, sin botón.
 */
export function RefundControl({
  target,
  busy,
  onRefund,
  ariaLabel,
  className,
  hintClassName,
}: {
  target: RefundTarget;
  busy: boolean;
  onRefund: () => void;
  /** Nombre accesible cuando hay varios «Reintegrar» en la pantalla (de qué cobro es). */
  ariaLabel?: string;
  className?: string;
  hintClassName?: string;
}) {
  const hintId = useId();
  const st = refundControlState(target);
  if (st.kind === "none") return null;
  if (st.kind === "pending") {
    return (
      <span role="status" data-refund="pending" className={hintClassName} style={hintClassName ? undefined : { ...hintStyle, flexBasis: "auto" }}>
        {REFUND_UI_COPY.pending}
      </span>
    );
  }
  if (st.kind === "owner-only" || st.kind === "blocked") {
    return (
      <>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={className}
          disabled
          aria-label={ariaLabel}
          aria-describedby={hintId}
          data-refund={st.kind}
        >
          {REFUND_COPY.action}
        </Button>
        <span id={hintId} className={hintClassName} style={hintClassName ? undefined : hintStyle}>
          {st.hint}
        </span>
      </>
    );
  }
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className={className}
      busy={busy}
      busyText={REFUND_UI_COPY.busy}
      aria-label={ariaLabel}
      data-refund="allowed"
      data-step-up={st.stepUp ? "" : undefined}
      onClick={onRefund}
    >
      {REFUND_COPY.action}
    </Button>
  );
}
