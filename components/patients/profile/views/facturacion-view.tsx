"use client";

import { useMemo, useState, type CSSProperties } from "react";
import dynamic from "next/dynamic";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { IconCheck } from "@/components/ui/icons";
import { Modal } from "@/components/ui/modal";
import { useToast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useSaveAction } from "@/hooks/use-save-action";
import { StepUpProvider } from "@/components/account/step-up-modal";
import { rememberPaymentMethod } from "@/components/billing/payment-method-picker";
import {
  CollectForm,
  CopagoPatientModal,
  useCopagoPayerChoice,
  validateCollect,
  withInsurerToggle,
  type CollectInsurer,
} from "@/components/agenda/booking-drawer/collect-modal";
import { copagoPayerUiFor, insurerCoversRow, payerFactsFromFacturacion } from "@/components/agenda/booking-drawer/copago-payer";
import { COPAGO_PAYER_COPY, canSetCopagoPayer } from "@/lib/booking-insurer-defer-logic";
import { setBookingInsurerPaid, setBookingCopagoPaid } from "@/lib/bookings";
import { BOOKING_FEE_COPY } from "@/lib/booking-fees-types";
import { canDecideFee } from "@/lib/absence-fee-logic";
import { insurerCollectedCents, type InsurerPaidOk } from "@/lib/booking-insurer-paid-logic";
import type { PatientBookingFeeView } from "@/lib/patients-profile-internal";
import { isPublicReservation } from "@/lib/booking-capacity";
import {
  COLLECT_COPY,
  UNDO_COLLECT_CONFIRM,
  collectImputationLine,
  collectModalDescription,
  copagoCollectViewFor,
  copagoRemainingCents,
  type CopagoCollectView,
} from "@/lib/booking-collect";
import { canCollectCopago, canConfirmInsurer, hasCapability, type Capability } from "@/lib/capabilities";
import { formatARS } from "@/lib/format";
import { PAYMENT_METHOD_LABEL, type PaymentMethod } from "@/lib/payment-method";
import { isStaleError } from "@/lib/reception-view-state";
import { Summary, BookingStatusTag } from "../ui";
import type { PatientBookingFull } from "@/lib/patients-types";
import type { PatientPlanBalances, PlanDTO } from "@/lib/plans-read-types";
import { DisciplineChip } from "@/components/planes/discipline-chip";
import { PlanBalance, PlanGroupHeader } from "@/components/planes/plan-balance";
import {
  billingSummary,
  bookingPlanOrdinal,
  groupBookingsByPlan,
  isBillingVisible,
  planGroupMetas,
  shouldGroupByPlan,
  type PlanGroupMeta,
} from "@/components/planes/plan-booking-groups";
import {
  ChargeReceiptsModal,
  PatientLinksList,
  linkPractitionerOptions,
  linksCardWanted,
  rowReceiptWanted,
  type ChargeMoneyChange,
} from "@/components/payments/patient-links-list";
import type { PaymentLinkPractitionerOption } from "@/components/payments/payments-ui-types";
import { BOOKING_MONEY_COPY } from "@/lib/online-payments-copy";
import tableStyles from "./profile-table.module.css";

/** Facturación columns: Fecha · Servicio · Obra social · OS · Copago · Turno. */
const FACT_COLS = "92px 1fr 0.9fr 1.25fr 1.25fr 96px";
/**
 * P3.Z (F3b): la grilla superaba los 360 px de un teléfono dentro de una Card
 * con `overflow:hidden` y los toggles de cobro quedaban cortados. Desde 768 la
 * tabla scrollea DENTRO de la card; B4b: bajo 768 cada fila es una card con
 * rótulos (`profile-table.module.css`) y los toggles miden 44 px.
 */
const FACT_MIN_WIDTH = 720;
const FACT_TABLE_VARS = { "--pt-cols": FACT_COLS, "--pt-min-w": `${FACT_MIN_WIDTH}px` } as CSSProperties;

/** Fecha de la fila de Facturación (D8, puro): `dd/mm/aa` en hora AR. */
export function factDateLabel(d: Date | string): string {
  return new Date(d).toLocaleDateString("es-AR", {
    day: "2-digit",
    month: "2-digit",
    year: "2-digit",
    timeZone: "America/Argentina/Buenos_Aires",
  });
}

function TableScroll({ children }: { children: React.ReactNode }) {
  return (
    <div data-testid="profile-table-scroll" className={tableStyles.scroller} style={FACT_TABLE_VARS}>
      <div className={tableStyles.inner}>{children}</div>
    </div>
  );
}

/** Chip «pagado» (OS y copago): el mismo verde en las dos columnas. */
const PAID_CHIP = { display: "inline-flex", alignItems: "center", gap: 4, border: "none", background: "var(--success-bg)", color: "var(--success-fg)", fontSize: 10.5, fontWeight: 700, padding: "3px 8px", borderRadius: 999 } as const;
/** Botón «Confirmar» / «Cobrar». `k-tap-m` lo lleva a 44 px bajo 768 (T3-Z M2: medía ~22 px en el teléfono). */
const ACTION_PILL = { display: "inline-flex", alignItems: "center", justifyContent: "center", border: "1px solid var(--sky-700)", color: "var(--sky-700)", background: "rgba(31,79,190,0.06)", cursor: "pointer", fontSize: 10.5, fontWeight: 700, padding: "3px 8px", borderRadius: 999 } as const;

/**
 * Monto + «Confirmar / Cobrado» de la obra social (lo que la OS le reintegra al consultorio).
 *
 * `canToggle=false` deja solo el estado, sin botón: la Secretaria no confirma pagos de obra social
 * (`canConfirmInsurer`). El server decide igual.
 */
function PaidCell({
  amountCents,
  paid,
  available,
  pending,
  onToggle,
  paidLabel = "Cobrado",
  canToggle = true,
}: {
  amountCents: number;
  paid: boolean;
  available: boolean;
  pending: boolean;
  onToggle: (next: boolean) => void;
  paidLabel?: string;
  canToggle?: boolean;
}) {
  if (!available) return <span style={{ fontSize: 12, color: "var(--navy-500)" }}>—</span>;
  const paidChip = PAID_CHIP;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4, alignItems: "flex-start" }}>
      <span className="k-mono" style={{ fontSize: 13, fontWeight: 700, color: "var(--navy-900)" }}>
        {formatARS(amountCents)}
      </span>
      {!canToggle ? (
        paid ? (
          <span style={paidChip}>
            <IconCheck size={9} stroke={3} /> {paidLabel}
          </span>
        ) : (
          <span style={{ fontSize: 10.5, fontWeight: 700, color: "var(--navy-500)" }}>Pendiente</span>
        )
      ) : paid ? (
        <button
          type="button"
          onClick={() => onToggle(false)}
          disabled={pending}
          className="k-tap-m"
          title={`${paidLabel} · tocá para deshacer`}
          aria-label={`${paidLabel}. Deshacer`}
          style={{ ...paidChip, cursor: "pointer" }}
        >
          <IconCheck size={9} stroke={3} /> {paidLabel}
        </button>
      ) : (
        <button
          type="button"
          onClick={() => onToggle(true)}
          disabled={pending}
          className="k-tap-m"
          style={ACTION_PILL}
        >
          Confirmar
        </button>
      )}
    </div>
  );
}

/** CF5-UIM: textos de imputar / reintegrar en Facturación (los de las acciones son `IMPUTE_COPY` / `REFUND_COPY`). */
export const FACT_MONEY_COPY = {
  /** Fila de un turno cancelado o ausente con un pago de Mercado Pago (D-CF5-1: el pago tardío queda visible). */
  money: "Imputar o reintegrar",
  modalTitle: "Pago de Mercado Pago",
  /** ZB-6 (BC3, C-AUS2): la seña quedó dentro del cargo por ausencia; imputarla o reintegrarla lo rechaza el server. */
  depositHeld: "Seña retenida por el cargo por ausencia",
} as const;

/**
 * CF5-UIM: ¿la fila ofrece «Imputar o reintegrar»? Turno cancelado o ausente con plata de Mercado Pago que todavía no
 * se reintegró (`rowReceiptWanted` sin REFUNDED), y el viewer cobra ese turno. Lo que se puede hacer de verdad lo dice
 * el server adentro del Modal (`actions.impute` / `actions.refund`): esto solo decide el rótulo del acceso.
 */
export function rowMoneyWanted(
  b: Pick<PatientBookingFull, "status" | "paymentStatus" | "onlineDepositCents" | "copagoPaymentMethod" | "copagoCollectedById"> & {
    fee?: Pick<PatientBookingFeeView, "status" | "depositAppliedCents"> | null;
  }
): boolean {
  if (b.status !== "CANCELLED" && b.status !== "NO_SHOW") return false;
  if (b.paymentStatus === "REFUNDED") return false;
  if (depositHeldByFee(b)) return false;
  return rowReceiptWanted(b);
}

/** ZB-6: la seña del turno está retenida por un cargo vivo (o cobrado) que la descontó (`feeApplied`, C-AUS2). */
export function depositHeldByFee(b: { fee?: Pick<PatientBookingFeeView, "status" | "depositAppliedCents"> | null }): boolean {
  return b.fee != null && b.fee.status !== "WAIVED" && b.fee.depositAppliedCents > 0;
}

/**
 * CF5-UIM: el parche de la fila destino cuando el caller no recarga los turnos (`onBookingsChanged` ausente). FULL: el
 * turno quedó pagado por Mercado Pago (sin quién cobró, C-TP10: «Pagado por Mercado Pago», sin deshacer); parcial: la
 * seña del turno sube por el monto imputado (el trigger de M26 la mueve). El origen no se parchea: sus efectos dependen
 * de otros cobros que la fila no trae (lo resuelve la relectura).
 */
export function imputedTargetPatch(
  e: Extract<ChargeMoneyChange, { kind: "imputed" }>,
  target: Pick<PatientBookingFull, "onlineDepositCents"> | undefined
): Partial<PatientBookingFull> {
  if (e.result.imputedKind === "FULL") return { paymentStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO", copagoCollectedById: null };
  return { onlineDepositCents: (target?.onlineDepositCents ?? 0) + e.amountCents };
}

/**
 * Monto + estado/acción del copago (T3-Z, A3/M1). El estado sale de `copagoCollectViewFor`, el mismo del drawer: un
 * cobro AUTHORIZED de Mercado Pago dice «Pago retenido por Mercado Pago» sin botón (antes se ofrecía como
 * pendiente), REFUNDED no tiene botón y una reserva pública pagada por MP sin medio dice «Pagado por Mercado Pago»
 * sin deshacer (antes «Pagado · Sin informar» con deshacer, que el server rechazaba). La acción dice «Cobrar», como el
 * drawer y /sala (antes «Confirmar», el verbo de la obra social).
 */
function CopagoCell({
  amountCents,
  depositCents = 0,
  view,
  pending,
  onCollect,
  onUndo,
  onReceipt,
  onMoney,
  covers = false,
  onToPatient,
  closed = false,
  depositHeld = false,
}: {
  amountCents: number;
  /** ZB-6: turno cancelado o ausente: nadie debe el copago, sin rótulo «Por cobrar» (lo que se debe es el cargo). */
  closed?: boolean;
  /** ZB-6: la seña quedó dentro del cargo por ausencia: una línea gris en vez de «Imputar o reintegrar». */
  depositHeld?: boolean;
  /**
   * F2-U: copago $ 0 con OS real y sin cobrar (`insurerCoversRow`): dice «Lo cubre la obra social». Con
   * `onToPatient` (el viewer puede, `canSetCopagoPayer`), «Cobrar al paciente» lo vuelve a «Por cobrar» con un monto.
   */
  covers?: boolean;
  onToPatient?: () => void;
  /** TP-3f2: Σ de señas PAID (`Booking.onlineDepositCents`). */
  depositCents?: number;
  view: CopagoCollectView;
  pending: boolean;
  onCollect: () => void;
  onUndo: () => void;
  /** TP-3f2: «Comprobante» (Modal) del pago de Mercado Pago del turno; sin esto no se ofrece. */
  onReceipt?: () => void;
  /**
   * CF5-UIM: turno cancelado o ausente con plata de Mercado Pago: «Imputar o reintegrar» abre el mismo Modal con las
   * acciones (D-CF5-1..8). Reemplaza a «Comprobante» en esa fila (el comprobante está adentro igual).
   */
  onMoney?: () => void;
}) {
  const paid = view.label?.startsWith("Pagado") ?? false;
  // TP-3f2: con seña, «Por cobrar» dice lo que FALTA (copago − seña), lo mismo que cobra el modal; si la seña cubre todo
  // no se muestra «Por cobrar · $ 0» (§25.5: nunca $ 0). El botón «Cobrar» queda para cerrar el turno.
  const remaining = copagoRemainingCents({ resolvedCopagoCents: amountCents, onlineDepositCents: depositCents });
  const label =
    view.label === "Por cobrar" && closed
      ? null
      : view.label === "Por cobrar" && depositCents > 0
      ? remaining > 0
        ? BOOKING_MONEY_COPY.remaining(formatARS(remaining))
        : null
      : view.label;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4, alignItems: "flex-start" }}>
      <span className="k-mono" style={{ fontSize: 13, fontWeight: 700, color: "var(--navy-900)" }}>
        {formatARS(amountCents)}
      </span>
      {depositCents > 0 && (
        <span data-testid="fact-deposit" style={{ fontSize: 10.5, fontWeight: 700, color: "var(--lime-700)" }}>
          {BOOKING_MONEY_COPY.depositPaid(formatARS(depositCents))}
        </span>
      )}
      {view.action === "collect" ? (
        <button type="button" onClick={onCollect} disabled={pending} className="k-tap-m" style={ACTION_PILL}>
          Cobrar
        </button>
      ) : view.action === "undo" && view.label ? (
        <button
          type="button"
          onClick={onUndo}
          disabled={pending}
          className="k-tap-m"
          title={`${view.label} · tocá para deshacer`}
          aria-label={`${view.label}. Deshacer cobro`}
          style={{ ...PAID_CHIP, cursor: "pointer" }}
        >
          <IconCheck size={9} stroke={3} /> {view.label}
        </button>
      ) : label && paid ? (
        <span style={PAID_CHIP}>
          <IconCheck size={9} stroke={3} /> {label}
        </span>
      ) : label ? (
        <span style={{ fontSize: 10.5, fontWeight: 700, color: "var(--navy-500)" }}>{label}</span>
      ) : covers ? (
        <span data-testid="fact-insurer-covers" style={{ fontSize: 10.5, fontWeight: 700, color: "var(--navy-500)" }}>
          {COPAGO_PAYER_COPY.insurerCovers}
        </span>
      ) : null}
      {!view.label && covers && onToPatient && (
        <button type="button" onClick={onToPatient} disabled={pending} className="k-tap-m" data-testid="fact-to-patient" style={ACTION_PILL}>
          {COPAGO_PAYER_COPY.patientOption}
        </button>
      )}
      {/* Con seña, junto a «Cobrar» se lee cuánto falta (sin seña el botón solo, como antes de T5). */}
      {view.action === "collect" && depositCents > 0 && label && (
        <span style={{ fontSize: 10.5, fontWeight: 700, color: "var(--navy-500)" }}>{label}</span>
      )}
      {depositHeld && (
        <span data-testid="fact-deposit-held" style={{ fontSize: 10.5, fontWeight: 600, color: "var(--navy-500)" }}>
          {FACT_MONEY_COPY.depositHeld}
        </span>
      )}
      {(onMoney ?? onReceipt) && (
        <button
          type="button"
          onClick={onMoney ?? onReceipt}
          className="k-tap-m"
          data-fact-money={onMoney ? "" : undefined}
          style={{ border: "none", background: "none", padding: 0, cursor: "pointer", fontSize: 10.5, fontWeight: 700, color: "var(--sky-700)", textDecoration: "underline" }}
        >
          {onMoney ? FACT_MONEY_COPY.money : BOOKING_MONEY_COPY.receipt}
        </button>
      )}
    </div>
  );
}

// ── Cargo por ausencia (BC3, AUS-U4: C-AUS5 / C-AUS7) ──────────────────────────────────────────────────────────────

/**
 * Las actions del cargo se cargan al usarlas (`import()` dinámico, molde de `collect-form.tsx` y del modal de 4B): los
 * render tests que montan Facturación no mockean `lib/booking-fees` y el import estático arrastraba `lib/session`. El
 * guard HD-1 (`server-surface-guard`) cuenta el `import()` como llamador.
 */
type FeeActions = typeof import("@/lib/booking-fees");
const collectBookingFee = async (...a: Parameters<FeeActions["collectBookingFee"]>) => (await import("@/lib/booking-fees")).collectBookingFee(...a);
const uncollectBookingFee = async (...a: Parameters<FeeActions["uncollectBookingFee"]>) => (await import("@/lib/booking-fees")).uncollectBookingFee(...a);
const waiveBookingFee = async (...a: Parameters<FeeActions["waiveBookingFee"]>) => (await import("@/lib/booking-fees")).waiveBookingFee(...a);

/**
 * Una fila de Facturación con su cargo por ausencia (`getPatientBookingsAll` lo trae en cada fila: el vivo antes que el
 * último perdonado, AUS-P). Opcional para los callers y fixtures de antes de BC3.
 */
export type FactBooking = PatientBookingFull & { fee?: PatientBookingFeeView | null };

export type FactFeeAction = "collect" | "uncollect" | "waive";

export type FactFeeView = {
  /** «Cargo por ausencia · $ 5.000» / «Cancelación tardía · $ 5.000». */
  label: string;
  status: string;
  tone: "pending" | "paid" | "waived";
  detail: string | null;
  actions: FactFeeAction[];
};

/** Copy del cargo en Facturación (lo del cargo en sí es `BOOKING_FEE_COPY`, de AUS-K). */
export const FACT_FEE_COPY = {
  label: (kind: PatientBookingFeeView["kind"], amount: string) =>
    `${kind === "NO_SHOW" ? "Cargo por ausencia" : "Cargo por cancelación tardía"} · ${amount}`,
  owed: (amount: string) => `Falta cobrar ${amount}`,
  discountedOwed: (deposit: string, owed: string) => `Se descontó la seña de ${deposit} · falta ${owed}`,
  discounted: (deposit: string) => `Se descontó la seña de ${deposit}`,
  onlineRefund: "Se pagó por Mercado Pago: el reintegro va por Cobros.",
  summary: "Cargos percibidos",
  collectTitle: "Cobrar cargo por ausencia",
  waiveConfirm: (amount: string) => ({
    title: `¿Perdonar el cargo de ${amount}?`,
    message: "El paciente ya no lo debe. Lo pagado de antemano vuelve a las reglas de siempre.",
    confirmLabel: BOOKING_FEE_COPY.waive,
    tone: "danger" as const,
  }),
  uncollectConfirm: (amount: string) => ({
    title: `¿Anular el cobro de ${amount}?`,
    message: "El cargo vuelve a quedar por cobrar y sale de la caja.",
    confirmLabel: BOOKING_FEE_COPY.uncollect,
    tone: "danger" as const,
  }),
  done: { collect: "Cargo cobrado", uncollect: "Cobro del cargo anulado", waive: "Cargo perdonado" },
  failed: { collect: "No pudimos cobrar el cargo", uncollect: "No pudimos anular el cobro", waive: "No pudimos perdonar el cargo" },
  insurerUnconfirm: (amount: string) => ({
    title: "¿Desconfirmar el pago de la obra social?",
    message: `Se borra el monto que pagó (${amount}) y el turno vuelve a quedar pendiente de la obra social.`,
    confirmLabel: "Desconfirmar",
    tone: "danger" as const,
  }),
} as const;

/**
 * Qué muestra y qué ofrece la línea del cargo (puro). Los permisos son los del server (C-AUS7): cobrar y anular el cobro
 * con `canCollectCopago` del turno; perdonar con `canDecideFee` (profesional del cargo o Titular). Perdonar un cobrado a
 * mano pide anular el cobro antes, y uno pagado por Mercado Pago se reintegra en Cobros (`feeWaiveDecision`): no se ofrece.
 */
export function factFeeView(fee: PatientBookingFeeView, access: { canCollect: boolean; canDecide: boolean }): FactFeeView {
  const C = BOOKING_FEE_COPY;
  const label = FACT_FEE_COPY.label(fee.kind, formatARS(fee.amountCents));
  if (fee.status === "WAIVED") {
    return { label, status: fee.waiveReason ? C.waiveReasonLabel[fee.waiveReason] : C.statusLabel.WAIVED, tone: "waived", detail: null, actions: [] };
  }
  if (fee.status === "PENDING") {
    const owed = formatARS(fee.owedCents);
    const detail = fee.depositAppliedCents > 0 ? FACT_FEE_COPY.discountedOwed(formatARS(fee.depositAppliedCents), owed) : FACT_FEE_COPY.owed(owed);
    const actions: FactFeeAction[] = [];
    if (access.canCollect && fee.owedCents > 0) actions.push("collect");
    if (access.canDecide) actions.push("waive");
    return { label, status: C.statusLabel.PENDING, tone: "pending", detail, actions };
  }
  const via = fee.paidVia ? C.paidViaLabel[fee.paidVia] : null;
  const method = fee.paidVia === "MANUAL" && fee.paymentMethod ? PAYMENT_METHOD_LABEL[fee.paymentMethod] : null;
  const parts = [via, method, fee.depositAppliedCents > 0 && fee.paidVia !== "DEPOSIT" ? FACT_FEE_COPY.discounted(formatARS(fee.depositAppliedCents)) : null];
  const actions: FactFeeAction[] = [];
  if (fee.paidVia === "MANUAL" && access.canCollect) actions.push("uncollect");
  if (fee.paidVia === "DEPOSIT" && access.canDecide) actions.push("waive");
  return {
    label,
    status: C.statusLabel.PAID,
    tone: "paid",
    detail: fee.paidVia === "ONLINE" ? [parts.filter(Boolean).join(" · "), FACT_FEE_COPY.onlineRefund].filter(Boolean).join(". ") : parts.filter(Boolean).join(" · ") || null,
    actions,
  };
}

/**
 * El cargo después de una acción OK, para parchear la fila cuando el perfil no recarga la lista (`onBookingsChanged`
 * ausente). Solo lo que la acción cambió; los montos no se mueven (el monto del cargo es inmutable, M33).
 */
export function feeAfter(
  fee: PatientBookingFeeView,
  action: FactFeeAction,
  d: { updatedAt: string; method?: PaymentMethod; now?: Date }
): PatientBookingFeeView {
  const now = d.now ?? new Date();
  if (action === "collect") {
    return { ...fee, status: "PAID", paidVia: "MANUAL", paymentMethod: d.method ?? null, paidAt: now, owedCents: 0, updatedAt: d.updatedAt };
  }
  if (action === "uncollect") {
    return {
      ...fee,
      status: "PENDING",
      paidVia: null,
      paymentMethod: null,
      paidAt: null,
      owedCents: Math.max(0, fee.amountCents - fee.depositAppliedCents),
      updatedAt: d.updatedAt,
    };
  }
  return { ...fee, status: "WAIVED", waiveReason: "manual", waivedAt: now, owedCents: 0, updatedAt: d.updatedAt };
}

const FEE_TONE = {
  pending: { color: "var(--sky-700)" },
  paid: { color: "var(--success-fg)" },
  waived: { color: "var(--navy-500)" },
} as const;

const FEE_ACTION_LABEL: Record<FactFeeAction, string> = {
  collect: BOOKING_FEE_COPY.charge,
  uncollect: BOOKING_FEE_COPY.uncollect,
  waive: BOOKING_FEE_COPY.waive,
};

/** La línea del cargo debajo del copago (presentacional). */
export function FeeCell({ view, pending, onAction }: { view: FactFeeView; pending: boolean; onAction: (a: FactFeeAction) => void }) {
  return (
    <div data-testid="fact-fee" data-fee-tone={view.tone} style={{ display: "flex", flexDirection: "column", gap: 3, alignItems: "flex-start", marginTop: 6 }}>
      <span style={{ fontSize: 11.5, fontWeight: 700, color: "var(--navy-900)" }}>{view.label}</span>
      <span style={{ fontSize: 10.5, fontWeight: 700, ...FEE_TONE[view.tone] }}>{view.status}</span>
      {view.detail && <span style={{ fontSize: 10.5, color: "var(--navy-500)" }}>{view.detail}</span>}
      {view.actions.length > 0 && (
        <span style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {view.actions.map((a) => (
            <button
              key={a}
              type="button"
              onClick={() => onAction(a)}
              disabled={pending}
              className="k-tap-m"
              data-fee-action={a}
              style={a === "collect" ? ACTION_PILL : { ...ACTION_PILL, borderColor: "rgba(15,30,51,0.18)", color: "var(--navy-700)", background: "transparent" }}
            >
              {FEE_ACTION_LABEL[a]}
            </button>
          ))}
        </span>
      )}
    </div>
  );
}

// CF5-ZF2 (ZB-1) / BC3 4B: el modal «Confirmar pago de la obra social» (AUS-4BU) baja recién al primer «Confirmar» (trae
// `MoneyInput` y las actions de 4B por `import()`).
const InsurerConfirmModal = dynamic(() => import("@/components/billing/insurer-confirm-modal").then((m) => m.InsurerConfirmModal), { ssr: false });

/**
 * S22f (ES3 P3.1): con el módulo `planes` y algún turno de plan cargado,
 * Facturación se agrupa por plan, cada plan con su saldo P7 DEL SERVER
 * (`PlanBalance`: pactado, realizado, cobrado, en proceso, pendiente / a
 * favor; la OS pagada aparte), más "Turnos sueltos". Sin módulo o sin turnos
 * de plan → lista plana. En los dos modos los cancelados y ausentes CON cobro
 * se muestran y suman en "percibido" (SR-D4F, Martin 08-oct).
 *
 * Los toggles devuelven `notice?` (P2.Z, B-M3: marcar/desmarcar el cobro de
 * un turno previo re-estampa el reemplazo de la sesión) → toast informativo.
 * El saldo del plan no se recalcula en el cliente después de un toggle: el
 * caller (perfil) re-pide `getPatientPlanBalances` con `onBillingChanged`.
 */
export type FacturacionViewProps = {
  /** BC3: cada fila puede traer su cargo por ausencia (`FactBooking.fee`, de `getPatientBookingsAll`). */
  bookings: FactBooking[] | null;
  loading: boolean;
  patchBooking: (id: string, partial: Partial<FactBooking>) => void;
  /** `useTenantModules().has('planes')`. Sin módulo: nunca se agrupa. */
  plansEnabled?: boolean;
  /** `getPatientPlans` (data): disciplina, estado y "Sesión n de N". */
  plans?: readonly PlanDTO[] | null;
  /** `getPatientPlanBalances` (data): saldo P7 por plan y totales. */
  planBalances?: PatientPlanBalances | null;
  /** Acceso full + `clinical.read`. Sin esto el grupo muestra la disciplina, nunca el título. */
  showPlanTitles?: boolean;
  /** Después de un toggle de cobro OK: el perfil vuelve a pedir el saldo al server. */
  onBillingChanged?: () => void;
  /**
   * T3 (C-AS2): capabilities y profesional del VIEWER, para mostrar solo los toggles que el server acepta
   * (`canCollectCopago` por fila; la obra social con `canConfirmInsurer` = `billing.manage`). Sin esto (un caller
   * de antes de T3) se muestran los dos como antes y decide el server.
   */
  billingAccess?: { capabilities: readonly Capability[]; practitionerId: string | null };
  /** Nombre del paciente para la descripción del modal «Registrar cobro» (B2). Sin él, servicio · día y hora. */
  patientName?: string;
  /**
   * TP-3f2: el paciente de la card «Links de pago». Sin él se toma el de los turnos cargados (un paciente sin turnos
   * no tendría card: por eso el perfil lo pasa).
   */
  patientId?: string;
  /**
   * TP-3f2: el consultorio tiene los cobros online prendidos (`mpConnectMode() !== "off"`, lo decide la página). Sin
   * esto no se monta la card «Links de pago» (lo que no funciona no se muestra). Señas y comprobantes de las filas se
   * ven igual: son datos del turno.
   */
  onlinePayments?: boolean;
  /** TP-3f2: profesionales del consultorio para un link sin turno. Sin esto, los de los turnos del paciente. */
  linkPractitioners?: readonly PaymentLinkPractitionerOption[];
  /**
   * CF5-UIM: se imputó o reintegró un pago de Mercado Pago y los turnos del paciente cambiaron en el server (el destino
   * quedó pagado o con seña, el origen salió de Facturación, un reintegro reabrió un turno). El perfil vuelve a pedir la
   * lista (diseño UX §1d (c)). Sin esto, se parchea solo la fila destino de una imputación (`imputedTargetPatch`).
   */
  onBookingsChanged?: () => void;
};

/**
 * CF5-ZF2 (ZB-1): el reintegro con la cuenta del consultorio pide la verificación en dos pasos (`requireStepUp`), y
 * `useStepUpAction()` solo abre «Confirmá que sos vos» si hay un `<StepUpProvider>` arriba. En `(app)` no hay uno global
 * (no va en el shell: sumaría el modal al first-load de /agenda, 179/180 kB), así que sin este wrapper corría el
 * fallback y el Titular veía «Esta acción pide confirmar que sos vos» en cada intento: el reintegro no andaba nunca.
 * El hook (`useRefundCharge` → `useSaveAction`) tiene que quedar DEBAJO del provider: por eso el cuerpo va en `…Inner`.
 *
 * Cubre también `PatientLinksList` y `ChargeReceiptsModal`, que se renderizan adentro.
 */
export function FacturacionView(p: FacturacionViewProps) {
  return (
    <StepUpProvider>
      <FacturacionViewInner {...p} />
    </StepUpProvider>
  );
}

function FacturacionViewInner({
  bookings,
  loading,
  patchBooking,
  plansEnabled = false,
  plans = null,
  planBalances = null,
  showPlanTitles = false,
  onBillingChanged,
  billingAccess,
  patientName,
  patientId,
  onlinePayments = false,
  linkPractitioners,
  onBookingsChanged,
}: FacturacionViewProps) {
  const toast = useToast();
  const confirm = useConfirm();
  // CF5-UIM (E3): los toggles de la OS y el «deshacer cobro» pasan por `useSaveAction`: antes eran transitions async
  // sin try y un throw (sin red, la action redactada en prod) tiraba la pestaña entera a «Algo salió mal» (diseño UX §0).
  // Siguen optimistas (§1d: sin toast de éxito en el toggle; error + volver atrás).
  const save = useSaveAction();
  const pending = save.busy;
  // T3: el turno cuyo cobro se está registrando (modal con el medio de pago, obligatorio) y el medio elegido.
  const [collecting, setCollecting] = useState<PatientBookingFull | null>(null);
  const [method, setMethod] = useState<PaymentMethod | null>(null);
  const [methodError, setMethodError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // TP-3f2: el turno cuyo «Comprobante» está abierto (Modal; los cobros se leen recién al abrirlo). CF5-UIM: `money` =
  // se abrió desde «Imputar o reintegrar» (cambia el título).
  const [receiptFor, setReceiptFor] = useState<{ bookingId: string; money: boolean } | null>(null);
  const caps = useMemo(
    () => (billingAccess ? new Set<Capability>(billingAccess.capabilities) : null),
    [billingAccess]
  );
  const canCollect = (b: PatientBookingFull) =>
    !caps || canCollectCopago(caps, billingAccess?.practitionerId ?? null, b.practitionerId);
  const canInsurer = !caps || canConfirmInsurer(caps);
  // F2-U: «Lo paga la obra social» / «Cobrar al paciente». Falla cerrado sin `billingAccess` (lo pasan los dos
  // callers del perfil): una opción nueva no se ofrece «por las dudas», a diferencia de los toggles de antes de T3.
  const canPayer = (b: PatientBookingFull) => caps != null && canSetCopagoPayer(caps, billingAccess?.practitionerId ?? null, b.practitionerId);
  const payerUi = collecting ? copagoPayerUiFor(payerFactsFromFacturacion(collecting), canPayer(collecting)) : null;
  const payer = useCopagoPayerChoice(collecting?.id ?? null, payerUi, save);
  // F2-U: el turno cuyo «Cobrar al paciente» está abierto.
  const [toPatient, setToPatient] = useState<PatientBookingFull | null>(null);
  // BC3 (AUS-U4): «Cobrar» del cargo por ausencia (modal con el medio de pago, el mismo `CollectForm`).
  const [feeCollecting, setFeeCollecting] = useState<{ b: FactBooking; fee: PatientBookingFeeView } | null>(null);
  const [feeMethod, setFeeMethod] = useState<PaymentMethod | null>(null);
  const [feeMethodError, setFeeMethodError] = useState<string | null>(null);
  const [feeSaving, setFeeSaving] = useState(false);
  // BC3 · 4B (C-4B): el turno cuyo «Confirmar» de la OS está abierto (modal con el monto). `insurerMounted`: el chunk del
  // modal baja recién al primer toque y queda montado para la animación de salida.
  const [insurerFor, setInsurerFor] = useState<FactBooking | null>(null);
  const [insurerMounted, setInsurerMounted] = useState(false);
  const canManageAccount = caps ? hasCapability(caps, "account.manage") : false;
  // C-AUS7: perdonar = profesional del cargo o Titular. Falla cerrado sin `billingAccess` (decide el server igual).
  const canDecide = (fee: PatientBookingFeeView) =>
    caps != null && canDecideFee({ feePractitionerId: fee.practitionerId, actorPractitionerId: billingAccess?.practitionerId ?? null, canManageAccount });

  if (loading || bookings === null) {
    return (
      <Card glass style={{ padding: 24, textAlign: "center", color: "var(--navy-500)", fontSize: 13 }}>
        Cargando movimientos…
      </Card>
    );
  }

  const grouped = shouldGroupByPlan(plansEnabled, bookings);
  // Turnos que facturan + cancelados/ausentes con cobro (SR-D4F).
  const visible = bookings.filter(isBillingVisible);
  const summary = billingSummary(bookings, { grouped, planBalances });

  // Optimistic lock (A2a-S06): each toggle sends the row version it was
  // rendered with and patches back the NEW `updatedAt` the server returns.
  // Without that patch the second toggle in a row (OS, then copago) would carry
  // the old version and bounce as "cambió en otra sesión".
  //
  // BC3 · 4B (C-4B, recomendación de AUS-4BU): «Confirmar» abre SIEMPRE el modal con el monto que pagó la OS (sugerido =
  // arancel + el copago que tomó la OS, P4). «Desconfirmar» sigue con el toggle (D-4B-6: el server limpia el monto) y,
  // si había monto, pregunta antes (el `confirm` va ANTES de `save.run`, nunca adentro).
  const confirmOS = async (b: FactBooking, next: boolean) => {
    if (save.busy) return;
    if (next) {
      setInsurerMounted(true);
      setInsurerFor(b);
      return;
    }
    if (b.insurerPaidCents != null && !(await confirm(FACT_FEE_COPY.insurerUnconfirm(formatARS(b.insurerPaidCents))))) return;
    patchBooking(b.id, { insurerPaidAt: null, insurerPaidCents: null });
    void save
      .run(() => setBookingInsurerPaid(b.id, next, new Date(b.updatedAt).toISOString()), { key: `os:${b.id}`, errorTo: "none" })
      .then((out) => {
        if (out.kind === "ok") {
          patchBooking(b.id, { updatedAt: new Date(out.data.updatedAt) });
          if (out.data.notice) toast.info(out.data.notice);
          onBillingChanged?.();
          return;
        }
        patchBooking(b.id, { insurerPaidAt: b.insurerPaidAt, insurerPaidCents: b.insurerPaidCents });
        // `skipped` = otro guardado en vuelo (doble toque): se vuelve atrás sin ruido.
        if (out.kind === "rejected" || out.kind === "thrown") {
          toast.error("No pudimos actualizar el pago de la obra social", { description: out.error });
        }
      });
  };
  // T3-Z (A2): deshacer pregunta con el MISMO confirm que el drawer (antes un toque al chip lo deshacía sin avisar).
  // Confirmado, va optimista como el toggle de la OS.
  const undoCopago = async (b: PatientBookingFull) => {
    if (pending || saving) return;
    // TP-3f2: con seña, lo que se deshace es lo que se cobró a mano (lo que faltaba), no el copago entero.
    const ok = await confirm(
      UNDO_COLLECT_CONFIRM(formatARS(copagoRemainingCents({ resolvedCopagoCents: b.copagoCents, onlineDepositCents: b.onlineDepositCents })))
    );
    if (!ok) return;
    patchBooking(b.id, { paymentStatus: "UNPAID", copagoPaymentMethod: null });
    const out = await save.run(() => setBookingCopagoPaid(b.id, { paid: false }, new Date(b.updatedAt).toISOString()), {
      key: `undo:${b.id}`,
      errorTo: "none",
    });
    if (out.kind !== "ok") {
      patchBooking(b.id, { paymentStatus: b.paymentStatus, copagoPaymentMethod: b.copagoPaymentMethod });
      if (out.kind === "rejected" || out.kind === "thrown") toast.error(COLLECT_COPY.undoFailed, { description: out.error });
      return;
    }
    patchBooking(b.id, { updatedAt: new Date(out.data.updatedAt), copagoPaymentMethod: null });
    toast.success("Cobro deshecho", out.data.notice ? { description: out.data.notice } : undefined);
    onBillingChanged?.();
  };

  // CF5-UIM: después de imputar o reintegrar, los turnos cambiaron en el server (diseño UX §1d (c)).
  const onMoneyChanged = (e: ChargeMoneyChange) => {
    if (onBookingsChanged) onBookingsChanged();
    else if (e.kind === "imputed") {
      const id = e.result.targetBookingId;
      patchBooking(id, imputedTargetPatch(e, bookings.find((x) => x.id === id)));
    }
    onBillingChanged?.();
  };
  const openCollect = (b: PatientBookingFull) => {
    setMethod(null);
    setMethodError(null);
    setCollecting(b);
  };
  const closeCollect = () => {
    if (!saving && !payer.busy) setCollecting(null);
  };
  /** F2-U: lo que devolvió el server (copago nuevo y versión nueva) en la fila; el saldo se re-pide como tras cobrar. */
  const applyPayer = (b: PatientBookingFull, d: { updatedAt: string; copagoCents: number }) => {
    patchBooking(b.id, { copagoCents: d.copagoCents, updatedAt: new Date(d.updatedAt) });
    onBillingChanged?.();
  };
  const payerStale = () => toast.warning("El turno cambió en otra sesión", { description: "Recargá la página para ver lo último." });
  // Cobrar ya no es optimista (T3-Z M1): el modal espera al server como en el drawer y /sala, y el toast dice el monto
  // y el medio. Antes cerraba al toque y, si el server rechazaba (MP, permiso, stale), el «Pagado» se deshacía solo.
  const submitCollect = async () => {
    if (!collecting || saving || payer.busy) return;
    if (payer.selected) {
      const b = collecting;
      await payer.submitInsurer(b, {
        onOk: (d) => {
          applyPayer(b, d);
          setCollecting(null);
        },
        onStale: () => {
          payerStale();
          setCollecting(null);
        },
      });
      return;
    }
    const v = validateCollect(method);
    if (!v.ok) {
      setMethodError(v.error);
      return;
    }
    const b = collecting;
    // TP-3f2 (handoff TP-P3): con seña se cobra lo que falta; la seña es la que vio Mercado Pago (`onlineDepositCents`).
    const amount = copagoRemainingCents({ resolvedCopagoCents: b.copagoCents, onlineDepositCents: b.onlineDepositCents });
    setSaving(true);
    let r: Awaited<ReturnType<typeof setBookingCopagoPaid>>;
    try {
      r = await setBookingCopagoPaid(b.id, { paid: true, method: v.method }, new Date(b.updatedAt).toISOString());
    } catch {
      r = { ok: false, error: "Revisá la conexión y reintentá." };
    }
    setSaving(false);
    if (r.ok) {
      rememberPaymentMethod(v.method);
      // `copagoCollectedById: undefined`: lo cobró una persona (el server guarda quién) pero el id no vuelve en la
      // respuesta. Dejarlo en el `null` que traía la fila hacía que un cobro a mano con medio «Mercado Pago» se viera
      // como «Pagado por Mercado Pago» sin deshacer hasta recargar; `undefined` = «no se sabe», y la vista no adivina.
      patchBooking(b.id, {
        paymentStatus: "PAID",
        copagoPaymentMethod: r.data.method,
        copagoCollectedById: undefined,
        updatedAt: new Date(r.data.updatedAt),
      });
      toast.success(
        `Cobro registrado · ${formatARS(amount)} · ${PAYMENT_METHOD_LABEL[v.method]}`,
        r.data.notice ? { description: r.data.notice } : undefined
      );
      setCollecting(null);
      onBillingChanged?.();
      return;
    }
    if (isStaleError(r.error)) {
      toast.warning("El turno cambió en otra sesión", { description: "Recargá la página para ver lo último." });
      setCollecting(null);
      return;
    }
    toast.error(COLLECT_COPY.collectFailed, { description: r.error });
  };

  /** 4B: lo que devolvió el server en la fila (confirmación, monto, copago nuevo si se cobró la diferencia, versión). */
  const onInsurerSaved = (b: FactBooking, r: InsurerPaidOk) => {
    patchBooking(b.id, {
      insurerPaidAt: new Date(r.insurerPaidAt),
      insurerPaidCents: r.insurerPaidCents,
      copagoCents: r.copagoCents ?? b.copagoCents,
      updatedAt: new Date(r.updatedAt),
    });
    setInsurerFor(null);
    onBillingChanged?.();
  };

  /** BC3: después de una acción del cargo, la lista (si el perfil recarga) o el parche de la fila; y el saldo. */
  const afterFee = (b: FactBooking, fee: PatientBookingFeeView, action: FactFeeAction, d: { updatedAt: string; method?: PaymentMethod }) => {
    if (onBookingsChanged) onBookingsChanged();
    else patchBooking(b.id, { fee: feeAfter(fee, action, d) });
    onBillingChanged?.();
  };
  const feeStale = (code: string | undefined) =>
    code === "stale" || code === "notPending" || code === "alreadyWaived" || code === "notFound";
  const onFeeAction = async (b: FactBooking, fee: PatientBookingFeeView, a: FactFeeAction) => {
    if (save.busy || feeSaving) return;
    if (a === "collect") {
      setFeeMethod(null);
      setFeeMethodError(null);
      setFeeCollecting({ b, fee });
      return;
    }
    const amount = formatARS(fee.amountCents);
    // El confirm va ANTES de `save.run` (cf5-confirm-before-await).
    if (!(await confirm(a === "waive" ? FACT_FEE_COPY.waiveConfirm(amount) : FACT_FEE_COPY.uncollectConfirm(amount)))) return;
    let code: string | undefined;
    const out = await save.run(
      async () => {
        const r = a === "waive" ? await waiveBookingFee({ feeId: fee.id, expectedUpdatedAt: fee.updatedAt }) : await uncollectBookingFee({ feeId: fee.id, expectedUpdatedAt: fee.updatedAt });
        if (!r.ok) code = (r as { code?: string }).code;
        return r;
      },
      { key: `fee:${fee.id}`, errorTo: "none" }
    );
    if (out.kind === "ok") {
      toast.success(FACT_FEE_COPY.done[a]);
      afterFee(b, fee, a, { updatedAt: out.data.updatedAt });
      return;
    }
    if (out.kind === "rejected" || out.kind === "thrown") {
      toast.error(FACT_FEE_COPY.failed[a], { description: out.error });
      if (feeStale(code)) onBookingsChanged?.();
    }
  };
  const submitFeeCollect = async () => {
    if (!feeCollecting || feeSaving) return;
    const v = validateCollect(feeMethod);
    if (!v.ok) {
      setFeeMethodError(v.error);
      return;
    }
    const { b, fee } = feeCollecting;
    setFeeSaving(true);
    let r: Awaited<ReturnType<typeof collectBookingFee>>;
    try {
      r = await collectBookingFee({ feeId: fee.id, method: v.method, expectedUpdatedAt: fee.updatedAt });
    } catch {
      r = { ok: false, error: "Revisá la conexión y reintentá." };
    }
    setFeeSaving(false);
    if (r.ok) {
      rememberPaymentMethod(v.method);
      toast.success(`${FACT_FEE_COPY.done.collect} · ${formatARS(fee.owedCents)} · ${PAYMENT_METHOD_LABEL[v.method]}`);
      setFeeCollecting(null);
      afterFee(b, fee, "collect", { updatedAt: r.data.updatedAt, method: v.method });
      return;
    }
    toast.error(FACT_FEE_COPY.failed.collect, { description: r.error });
    if (feeStale((r as { code?: string }).code)) {
      setFeeCollecting(null);
      onBookingsChanged?.();
    }
  };

  const columnsHeader = (
    <div className={tableStyles.head} style={{ padding: "12px 18px", gap: 14, fontSize: 10, fontWeight: 700, color: "var(--navy-500)", letterSpacing: "0.06em", textTransform: "uppercase", whiteSpace: "nowrap", borderBottom: "1px solid rgba(15,30,51,0.06)" }}>
      <span>Fecha</span>
      <span>Servicio</span>
      <span>Obra social</span>
      <span>OS (prestadora)</span>
      <span>Copago (paciente)</span>
      <span style={{ textAlign: "right" }}>Turno</span>
    </div>
  );
  const row = (b: FactBooking, plan: PlanGroupMeta | null) => {
    // PF1.1 (D8): la columna «Obra social» dice la cobertura del turno aunque la OS no reintegre nada (monto 0);
    // antes decía «Particular» a un paciente de OSDE con un servicio sin parte de OS. El toggle de la OS sigue
    // existiendo solo con monto.
    const insured = b.obraSocial.toLowerCase() !== "particular";
    const hasOS = insured && b.osAmountCents > 0;
    const ord = plan ? bookingPlanOrdinal(b, plan) : null;
    const offStatus = b.status === "CANCELLED" || b.status === "NO_SHOW";
    return (
      <div
        key={b.id}
        data-testid="fact-row"
        data-plan={b.programId ?? undefined}
        className={tableStyles.row}
        style={{ padding: "14px 18px", gap: 14, alignItems: "center", fontSize: 13, borderBottom: "1px solid rgba(15,30,51,0.04)", opacity: offStatus ? 0.75 : 1 }}
      >
        {/* D8: `dd/mm/aa` en una línea (con `month: "short"` salía «27 de jul de / 26» partido en dos). */}
        <span className="k-mono" style={{ fontSize: 12, color: "var(--navy-700)", whiteSpace: "nowrap" }}>
          {factDateLabel(b.scheduledFor)}
        </span>
        <span data-label="Servicio" className={tableStyles.wide} style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
          {ord && plan && (
            <DisciplineChip discipline={plan.discipline} ordinal={ord.ordinal} totalLive={ord.totalLive} size="xs" />
          )}
          <span style={{ color: "var(--navy-700)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{b.serviceName}</span>
        </span>
        <span data-label="Obra social" className={tableStyles.wide} style={{ color: "var(--navy-500)", fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {insured ? b.obraSocial : "Particular"}
        </span>
        <div data-label="OS (prestadora)">
          {/* 4B (C-4B): confirmada con monto, lo que pagó la OS (`insurerPaidCents`); si no, el arancel resuelto. */}
          <PaidCell
            amountCents={insurerCollectedCents(b.insurerPaidAt ? b.insurerPaidCents : null, b.osAmountCents)}
            paid={!!b.insurerPaidAt}
            available={hasOS}
            pending={pending}
            onToggle={(n) => void confirmOS(b, n)}
            canToggle={canInsurer}
          />
        </div>
        <div data-label="Copago (paciente)">
          <CopagoCell
            amountCents={b.copagoCents}
            depositCents={b.onlineDepositCents}
            view={copagoCollectViewFor(
              {
                ...b,
                // TP-3f2 (handoff TP-P3): explícito, aunque ya viene en `...b` (la fila trae todas las columnas del
                // turno): NULL + medio Mercado Pago = lo pagó un cobro online → «Pagado por Mercado Pago», sin deshacer.
                copagoCollectedById: b.copagoCollectedById,
                publicReservation: isPublicReservation({ idempotencyKey: b.idempotencyKey, patientId: b.patientId }),
              },
              canCollect(b)
            )}
            pending={pending || saving}
            covers={insurerCoversRow(payerFactsFromFacturacion(b))}
            onToPatient={canPayer(b) && copagoPayerUiFor(payerFactsFromFacturacion(b), true)?.kind === "patient" ? () => setToPatient(b) : undefined}
            onCollect={() => openCollect(b)}
            onUndo={() => void undoCopago(b)}
            // Quien no cobra ese turno tampoco ve sus cobros online (`getBookingOnlineCharges`, mismo criterio).
            onReceipt={rowReceiptWanted(b) && canCollect(b) ? () => setReceiptFor({ bookingId: b.id, money: false }) : undefined}
            onMoney={rowMoneyWanted(b) && canCollect(b) ? () => setReceiptFor({ bookingId: b.id, money: true }) : undefined}
            closed={offStatus}
            depositHeld={offStatus && depositHeldByFee(b)}
          />
          {/* BC3 (C-AUS5): el cargo por ausencia es una fila propia del turno, nunca sumado al copago. */}
          {b.fee && (
            <FeeCell
              view={factFeeView(b.fee, { canCollect: canCollect(b), canDecide: canDecide(b.fee) })}
              pending={pending || saving || feeSaving}
              onAction={(a) => void onFeeAction(b, b.fee!, a)}
            />
          )}
        </div>
        {/* B4b: el estado del turno va arriba a la derecha de la card bajo 768, al lado de la fecha. */}
        <div className={tableStyles.actions} style={{ display: "flex", justifyContent: "flex-end" }}>
          <BookingStatusTag status={b.status} />
        </div>
      </div>
    );
  };

  const summaryCard = (
    <Card glass style={{ padding: 18, display: "flex", gap: 24, alignItems: "center", flexWrap: "wrap" }}>
      <Summary label="OS percibido" value={formatARS(summary.osPaidCents)} tone="lime" />
      <span style={{ width: 1, height: 32, background: "rgba(15,30,51,0.08)" }} />
      <Summary label="Copago percibido" value={formatARS(summary.copagoPaidCents)} tone="lime" />
      <span style={{ width: 1, height: 32, background: "rgba(15,30,51,0.08)" }} />
      {summary.feePaidCents > 0 && (
        <>
          <Summary label={FACT_FEE_COPY.summary} value={formatARS(summary.feePaidCents)} tone="lime" />
          <span style={{ width: 1, height: 32, background: "rgba(15,30,51,0.08)" }} />
        </>
      )}
      <Summary label="Pendiente de cobro" value={formatARS(summary.pendingCents)} tone="sky" />
      {summary.creditCents > 0 && (
        <>
          <span style={{ width: 1, height: 32, background: "rgba(15,30,51,0.08)" }} />
          <Summary label="A favor del paciente" value={formatARS(summary.creditCents)} tone="sky" />
        </>
      )}
      <span style={{ width: 1, height: 32, background: "rgba(15,30,51,0.08)" }} />
      <Summary label="Turnos facturados" value={String(summary.billableCount)} />
    </Card>
  );

  const footnote = (
    <div style={{ fontSize: 11, color: "var(--navy-500)", paddingLeft: 4, lineHeight: 1.5 }}>
      <strong>OS</strong> = monto que reintegra la obra social al consultorio · <strong>Copago</strong> = lo que abona el paciente. Tocá «Cobrar» cuando pague el paciente y «Confirmar» cuando pague la obra social.
      {grouped && (
        <> En cada plan, «Pendiente» es lo realizado que falta cobrar; lo que paga la obra social va aparte.</>
      )}
    </div>
  );

  const linksPatientId = patientId ?? bookings[0]?.patientId ?? null;
  const linkTargets = linkPractitionerOptions({
    bookings,
    explicit: linkPractitioners,
    caps,
    viewerPractitionerId: billingAccess?.practitionerId ?? null,
  });
  const linksCard =
    linksPatientId && linksCardWanted({ patientId: linksPatientId, onlinePayments, billingAccess }) ? (
      <PatientLinksList
        patientId={linksPatientId}
        patientName={patientName ?? ""}
        practitioners={linkTargets.options}
        defaultPractitionerId={linkTargets.defaultId}
        onMoneyChanged={onMoneyChanged}
      />
    ) : null;
  const receiptModal = (
    <ChargeReceiptsModal
      source={receiptFor ? { bookingId: receiptFor.bookingId } : null}
      onClose={() => setReceiptFor(null)}
      title={receiptFor?.money ? FACT_MONEY_COPY.modalTitle : undefined}
      onMoneyChanged={onMoneyChanged}
    />
  );

  const collectModal = (
    <FacturacionCollectModal
      collecting={collecting}
      patientName={patientName}
      method={method}
      onMethod={(m) => {
        setMethod(m);
        setMethodError(null);
        payer.setSelected(false);
      }}
      error={methodError}
      saving={saving || payer.busy}
      onClose={closeCollect}
      onConfirm={() => void submitCollect()}
      insurer={withInsurerToggle(payer.insurer, () => {
        setMethod(null);
        setMethodError(null);
      })}
    />
  );
  const feeCollectModal = (
    <Modal
      open={feeCollecting != null}
      onClose={() => {
        if (!feeSaving) setFeeCollecting(null);
      }}
      title={FACT_FEE_COPY.collectTitle}
      description={feeCollecting && patientName ? patientName : undefined}
      width={460}
    >
      {feeCollecting && (
        <CollectForm
          amountCents={feeCollecting.fee.owedCents}
          depositCents={0}
          imputation={collectImputationLine({ practitionerId: feeCollecting.b.practitionerId, practitionerName: feeCollecting.b.practitionerName })}
          method={feeMethod}
          onMethod={(m) => {
            setFeeMethod(m);
            setFeeMethodError(null);
          }}
          error={feeMethodError}
          saving={feeSaving}
          onCancel={() => {
            if (!feeSaving) setFeeCollecting(null);
          }}
          onConfirm={() => void submitFeeCollect()}
        />
      )}
    </Modal>
  );
  const insurerModal = insurerMounted ? (
    <InsurerConfirmModal
      target={insurerFor ? { id: insurerFor.id, updatedAt: insurerFor.updatedAt } : null}
      description={patientName}
      onClose={() => setInsurerFor(null)}
      onSaved={(r) => {
        if (insurerFor) onInsurerSaved(insurerFor, r);
      }}
      onStale={() => {
        setInsurerFor(null);
        payerStale();
      }}
    />
  ) : null;
  const patientModal = (
    <CopagoPatientModal
      target={toPatient}
      description={
        toPatient
          ? collectModalDescription({ patientName: patientName ?? "", serviceName: toPatient.serviceName, scheduledFor: toPatient.scheduledFor })
          : undefined
      }
      onClose={() => setToPatient(null)}
      onSaved={(d) => {
        if (toPatient) applyPayer(toPatient, d);
      }}
      onStale={payerStale}
    />
  );

  if (grouped) {
    const groups = groupBookingsByPlan(visible, planGroupMetas({ plans, planBalances, showPlanTitles }), {
      includeBalanceOnly: true,
    });
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {summaryCard}
        {groups.map((g) => {
          const plan = g.kind === "plan" ? g.plan : null;
          return (
            <Card key={g.key} data-testid="fact-group" style={{ padding: 0, overflow: "hidden" }}>
              <PlanGroupHeader plan={plan} count={g.bookings.length} />
              {plan?.balance && (
                <div style={{ padding: "12px 18px", borderBottom: "1px solid rgba(15,30,51,0.06)" }}>
                  <PlanBalance balance={plan.balance} status={plan.status} />
                </div>
              )}
              {g.bookings.length === 0 ? (
                <div style={{ padding: 16, textAlign: "center", color: "var(--navy-500)", fontSize: 12.5 }}>
                  {plan ? "Sin turnos para facturar entre los cargados." : "Sin turnos sueltos para facturar."}
                </div>
              ) : (
                <TableScroll>
                  {columnsHeader}
                  {g.bookings.map((b) => row(b, plan))}
                </TableScroll>
              )}
            </Card>
          );
        })}
        {linksCard}
        {footnote}
        {collectModal}
        {patientModal}
        {receiptModal}
        {feeCollectModal}
        {insurerModal}
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {summaryCard}
      <Card style={{ padding: 0, overflow: "hidden" }}>
        {visible.length === 0 ? (
          <>
            <div style={FACT_TABLE_VARS}>{columnsHeader}</div>
            <div style={{ padding: 24, textAlign: "center", color: "var(--navy-500)", fontSize: 13 }}>
              Sin turnos confirmados para facturar todavía.
            </div>
          </>
        ) : (
          <TableScroll>
            {columnsHeader}
            {visible.map((b) => row(b, null))}
          </TableScroll>
        )}
      </Card>
      {linksCard}
      {footnote}
      {collectModal}
      {patientModal}
      {receiptModal}
      {feeCollectModal}
      {insurerModal}
    </div>
  );
}

/**
 * Modal «Registrar cobro» de Facturación. El mismo cuerpo que el modal del drawer (`CollectForm`, T3-Z M1): antes
 * Facturación tenía una copia propia sin la nota, sin el estado «Registrando…» y con los botones sin apilar en el
 * teléfono. T3-Y: componente aparte (exportado) para que el render test vea la línea «Se imputa a …» sin depender del
 * estado del view; el nombre público viene en la fila (`PatientBookingFull.practitionerName`).
 */
export function FacturacionCollectModal({
  collecting,
  patientName,
  method,
  onMethod,
  error,
  saving,
  onClose,
  onConfirm,
  insurer = null,
}: {
  /** null = cerrado (el Modal queda montado para la animación de salida). */
  collecting: PatientBookingFull | null;
  /** F2-U: «Lo paga la obra social» (`CollectForm`). */
  insurer?: CollectInsurer | null;
  patientName?: string;
  method: PaymentMethod | null;
  onMethod: (m: PaymentMethod) => void;
  error: string | null;
  saving: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  // TP-3f2 (handoff TP-P3/TP-3c): el modal cobra lo que falta y avisa la seña (`depositCents` de `CollectForm`).
  const depositCents = collecting?.onlineDepositCents ?? 0;
  const amount = collecting ? copagoRemainingCents({ resolvedCopagoCents: collecting.copagoCents, onlineDepositCents: depositCents }) : 0;
  return (
    <Modal
      open={collecting != null}
      onClose={onClose}
      title="Registrar cobro"
      description={
        collecting
          ? collectModalDescription({ patientName: patientName ?? "", serviceName: collecting.serviceName, scheduledFor: collecting.scheduledFor })
          : undefined
      }
      width={460}
    >
      {collecting && (
        <CollectForm
          amountCents={amount}
          depositCents={depositCents}
          imputation={collectImputationLine({ practitionerId: collecting.practitionerId, practitionerName: collecting.practitionerName })}
          method={method}
          onMethod={onMethod}
          error={error}
          saving={saving}
          onCancel={onClose}
          onConfirm={onConfirm}
          insurer={insurer}
        />
      )}
    </Modal>
  );
}
