/**
 * [TP-3g] Una fila de /cobros: `<tr>` de la tabla desde 768 px y card bajo 768 px (mismo markup, lo cambia el CSS;
 * `data-label` le pone el rótulo a cada dato en la card).
 *
 * Sin estado ni red: lo que se ve sale de `cobroRowView` (lib/cobros-view.ts) y las acciones las resuelve
 * `CobrosClient`. El estado va SIEMPRE en texto (Anexo C 3g): el tono del Tag acompaña, no informa solo (AGENTS §5).
 * Las acciones sobre el link (copiar, reenviar, anular) aparecen solo si el server mandó `link` para este viewer
 * (C-TP9: la URL es la llave de pago, solo para quien puede cobrar ese turno).
 *
 * CF5-UIM (contrato de RD): la imputación se lee en el concepto («Imputado al turno del …» / «Viene de: …»,
 * `row.imputationLabel`) y las acciones de PLATA van aparte de las del link (`row.moneyActions`, no `row.actions`, cuya
 * forma fija tp3g): «Imputar a un turno» y «Reintegrar» (owner-only = deshabilitado con quién lo hace; en curso = texto).
 */
import { Button } from "@/components/ui/button";
import { Tag } from "@/components/ui/tag";
import { RefundControl, type RefundTarget } from "@/components/payments/use-refund-charge";
import { COBROS_COPY as C, type CobroRowView, type CobroStatusTone } from "@/lib/cobros-view";
import { PlanChargeDetail } from "./plan-charge-detail";
import styles from "./cobros.module.css";

export type CobrosRowHandlers = {
  onReceipt: (id: string) => void;
  onCopy: (url: string) => void;
  onResend: (id: string) => void;
  onCancel: (id: string) => void;
  /** CF5-UIM: abre el drawer de imputar. Omitido = sin acciones de plata (fixtures previos a CF5). */
  onImpute?: (id: string) => void;
  /** CF5-UIM: confirma y pide el reintegro (lo arma `CobrosClient` con la vista completa del cobro, para los avisos). */
  onRefund?: (id: string) => void;
  isRefunding?: (id: string) => boolean;
};

/**
 * Lo que necesita `RefundControl` para PINTARSE desde la fila (`moneyActions`). Los avisos de la confirmación (imputado,
 * duplicado fallido) los arma `CobrosClient` con la vista completa: acá no hacen falta.
 */
export function rowRefundTarget(row: Pick<CobroRowView, "id" | "moneyActions">): RefundTarget {
  const m = row.moneyActions;
  return {
    chargeId: row.id,
    amountCents: 0,
    permission:
      m.refund === "allowed" || m.refund === "blocked"
        ? { kind: "allowed", stepUp: m.refundStepUp }
        : m.refund === "owner-only"
          ? { kind: "owner-only", owner: "clinic-owner" }
          : null,
    pending: m.refundPending,
    ownerHint: m.refund === "owner-only" ? m.refundHint : null,
    imputedWarning: null,
    duplicateRefundFailed: false,
    // PP-STAFF3 (107): deshabilitado con el porqué, antes de la 2FA.
    blockedHint: m.refund === "blocked" ? m.refundHint : null,
  };
}

const TONE: Record<CobroStatusTone, { tone: "lime" | "sky" | "soft"; variant: "fill" | "outline" }> = {
  live: { tone: "sky", variant: "fill" },
  paid: { tone: "lime", variant: "fill" },
  refunded: { tone: "soft", variant: "outline" },
  closed: { tone: "soft", variant: "outline" },
};

export function CobrosRow({ row, busy, handlers }: { row: CobroRowView; busy: boolean; handlers: CobrosRowHandlers }) {
  const t = TONE[row.statusTone];
  const a = row.actions;
  const m = row.moneyActions;
  const impute = Boolean(handlers.onImpute && m.impute);
  const refund = handlers.onRefund && (m.refund !== null || m.refundPending) ? rowRefundTarget(row) : null;
  const any = a.receipt || a.copyUrl || a.resend || a.cancel || impute || refund;
  // TP-ZF3 (a11y): en la tabla hay un «Copiar»/«Anular» por fila; el lector de pantalla los leía todos iguales. El
  // nombre accesible suma de qué cobro es (el texto visible no cambia: sigue empezando igual, WCAG 2.5.3).
  const named = (action: string) => `${action} · ${row.title}`;
  return (
    <tr data-charge={row.id} data-status-tone={row.statusTone}>
      <td className={styles.cellConcept} data-label={C.colConcept}>
        <span className={styles.title}>{row.title}</span>
        <span className={styles.meta}>
          {row.originLabel} · {row.accountLabel}
        </span>
        {row.imputationLabel && (
          <span className={styles.imputation} data-imputation>
            {row.imputationLabel}
          </span>
        )}
        {row.planDetail && <PlanChargeDetail chargeId={row.id} />}
        {row.noticeLabels.length > 0 && (
          <span className={styles.notices}>
            {row.noticeLabels.map((n) => (
              <span key={n} className={styles.notice}>
                {n}
              </span>
            ))}
          </span>
        )}
      </td>
      <td className={styles.cellPractitioner} data-label={C.colPractitioner}>
        {row.practitionerLabel}
      </td>
      <td className={styles.cellAmount} data-label={C.colAmount}>
        <span className={styles.amount}>{row.amountLabel}</span>
        <span className={styles.meta}>{row.kindLabel}</span>
      </td>
      <td className={styles.cellStatus} data-label={C.colStatus}>
        <Tag tone={t.tone} variant={t.variant}>
          {row.statusLabel}
        </Tag>
        {row.expiresLabel && <span className={styles.meta}>{row.expiresLabel}</span>}
      </td>
      <td className={styles.cellDate} data-label={C.colDate}>
        {row.createdLabel}
      </td>
      <td className={styles.cellActions} data-label={C.colActions}>
        {any ? (
          <span className={styles.actions}>
            {a.receipt && (
              <Button type="button" variant="ghost" size="sm" aria-label={named(C.receipt)} onClick={() => handlers.onReceipt(row.id)}>
                {C.receipt}
              </Button>
            )}
            {a.copyUrl && (
              <Button type="button" variant="ghost" size="sm" aria-label={named(C.copy)} onClick={() => handlers.onCopy(a.copyUrl as string)}>
                {C.copy}
              </Button>
            )}
            {a.resend && (
              <Button type="button" variant="ghost" size="sm" aria-label={named(C.resend)} onClick={() => handlers.onResend(row.id)}>
                {C.resend}
              </Button>
            )}
            {a.cancel && (
              <Button type="button" variant="ghost" size="sm" disabled={busy} aria-label={named(C.cancel)} onClick={() => handlers.onCancel(row.id)}>
                {C.cancel}
              </Button>
            )}
            {impute && (
              <Button type="button" variant="ghost" size="sm" aria-label={named(C.impute)} onClick={() => handlers.onImpute!(row.id)}>
                {C.impute}
              </Button>
            )}
            {refund && (
              <RefundControl
                target={refund}
                busy={handlers.isRefunding?.(row.id) ?? false}
                ariaLabel={named(C.refund)}
                hintClassName={styles.moneyHint}
                onRefund={() => handlers.onRefund!(row.id)}
              />
            )}
          </span>
        ) : null}
      </td>
    </tr>
  );
}
