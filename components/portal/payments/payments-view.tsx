/**
 * [PP-UI-PAY] Pestaña «Pagos» del consultorio (prototipo `design_source/pp0/consultorio.html#pagos`; plan §33 §5.1,
 * P3, P2, D-PP-14, D-PP-18; H-PPB-5). Server component sin estado: la única isla es la hoja `PaySheet`.
 *
 * Qué se ve:
 *   - **Estado de cuenta**: «Te falta pagar» (lo ya atendido y sin pagar, `totals.pendingCents`) o «Estás al día», y el
 *     «Saldo a favor» del paciente SOLO si pagó de más (`totals.overpaidCents`, P3). El «a favor contra lo devengado»
 *     (`creditCents`) NO se muestra: un plan prepago no es «a favor» (H-PPB-5).
 *   - **Tu plan** (P3): «Pactado / Pagado / Falta pagar», «En proceso» si hay, «Saldo a favor» solo si > 0, y «Pagar el
 *     plan» solo si el server lo ofrece (`PortalPlanPayOffer.pay.kind === "payable"`: modo TOTAL o BOTH, plan ACTIVE o
 *     COMPLETED con deuda, cuenta ACTIVE, nada en proceso; P2). Con BOTH, la hoja trae las dos opciones (D-PP-18).
 *   - **Seña del plan** (CF6b, C-PSM13 / C-PSM5): fila aparte en la tarjeta del plan con «Pagar la seña» (`sena:<id>`) o
 *     «Se paga en el consultorio», solo si el server manda `offer.deposit`. No se suma a «Te falta pagar» ni a «Falta
 *     pagar» del plan. Los cargos por ausencia de turnos de plan salen UNA vez, en «Cargos» (no en la tarjeta del plan).
 *   - **Para pagar**: los turnos que el server aceptaría cobrar AHORA (`payable`), cada uno con sus opciones («Pagar la
 *     seña» / «Pagar lo que falta»).
 *   - **Turnos atendidos sin pagar**: los del estado de cuenta con monto que NO están en «Para pagar» (pagos online
 *     apagados, o un turno «a confirmar»). Hallazgo 61: un turno nunca aparece en las dos listas con montos distintos.
 *   - **Cargos** (BC3, C-AUS8): los cargos por ausencia, con «Pagar» (la misma hoja, `cargo:<feeId>`) si el server lo
 *     ofrece. Lo que se debe de cargos suma a «Te falta pagar» con su desglose (AUS-P-H5).
 *   - **Pagos y reintegros** (historial de Mercado Pago, hallazgo 62: lo pagado en el consultorio no está) con el
 *     comprobante.
 *   - Consultorio suspendido, Mercado Pago apagado o sin cobro online: no se ofrece nada y, si hay algo para pagar, el
 *     contacto del consultorio (E4).
 *
 * Montos: TODOS del server, con `formatARS`. Ninguna resta acá (la del detalle de la hoja son filas del server).
 */
import type { ReactNode } from "react";
import { formatARS } from "@/lib/format";
import type { PortalAccountDTO, PortalMoney } from "@/lib/portal-account-types";
import type { PortalPaymentsDTO } from "@/lib/portal-payments-internal";
import type { PortalPlanPayOffer } from "@/lib/portal-payments-page-internal";
import type { ClinicContactAccess } from "@/lib/portal-self-service-types";
import { PLAN_PAY_COPY } from "@/lib/plan-payment-logic";
import { PLAN_DEPOSIT_COPY } from "@/lib/plan-deposit-types";
import { PortalList, PortalListRow } from "@/components/portal/ui/list";
import { ContactButtons, Note, Tag } from "@/components/portal/clinic/booking-blocks";
import c from "@/components/portal/clinic/clinic.module.css";
import { PaySheet, type PaySheetChoice } from "./pay-sheet";
import { PAY_SHEET_TEXT } from "./pay-sheet-copy";
import {
  depositDueTotal,
  dueWithFees,
  encodePayChoice,
  feeRow,
  historyRows,
  type FeeInput,
  type FeeRow,
  PAYMENTS_COPY as C,
  payableRow,
  paymentReceiptHref,
  planProgressPct,
  planStatusTag,
  shortWhen,
  turnPhrase,
} from "./payments-logic";
import s from "./payments.module.css";

/** «A confirmar en el consultorio» (ES4): un monto sin cifra explícita nunca se muestra como $ 0. */
export const TO_CONFIRM_COPY = "A confirmar en el consultorio";

function money(m: PortalMoney | null): string {
  return m && m.kind === "amount" ? formatARS(m.cents) : TO_CONFIRM_COPY;
}

function Row({ label, value, total, p3, neg }: { label: string; value: string; total?: boolean; p3?: string; neg?: boolean }) {
  return (
    <div className={total ? `${c.payRow} ${s.total}` : c.payRow} data-p3={p3}>
      <span>{label}</span>
      <b className={neg ? s.neg : undefined}>{value}</b>
    </div>
  );
}

const IconReceipt = () => (
  <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M5 2.5h14v19l-2.5-1.6L14 21.5l-2-1.6-2 1.6-2.5-1.6L5 21.5z" />
    <path d="M8.5 7.5h7M8.5 11.5h7M8.5 15.5h4" />
  </svg>
);
const IconRefund = () => (
  <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
    <path d="M3 3v5h5" />
  </svg>
);

// ── Estado de cuenta ────────────────────────────────────────────────────────────────────────────────────────────────

export function PaymentsSummary({
  account,
  onlineOpen,
  feesOwedCents,
}: {
  account: PortalAccountDTO;
  onlineOpen: boolean;
  /** BC3 (AUS-P-H5): lo que se debe de cargos por ausencia (`PortalPaymentsDTO.feesOwedCents`); suma a «Te falta pagar». */
  feesOwedCents?: number;
}) {
  const { totals } = account;
  // Sin deuda con cifra, pero con turnos «a confirmar» sin cobrar: «Estás al día» sería una promesa que el consultorio
  // todavía no hizo (ES4).
  const hasToConfirm = account.looseBookings.some((b) => b.amount.kind === "to_confirm" && !b.paid && !b.cancelled && !b.inProcess);
  const due = dueWithFees(totals.pendingCents, feesOwedCents);
  const owes = due.totalCents > 0;
  const withPlan = account.plans.some((p) => p.dueCents != null && p.dueCents > 0);
  // W3-REV-5 (CF6b): con SOLO la seña del plan pendiente, «Estás al día» y «Pagar la seña $X» abajo se contradecían. La
  // seña no se suma a «Te falta pagar» (C-PSM13): el estado dice «Seña pendiente» con el literal de Inicio (C-PSM13).
  const depositDue = !owes && !hasToConfirm ? depositDueTotal(account.plans) : 0;
  return (
    <section className={`${c.card} ${c.cardPad}`} data-payments-summary={owes ? "due" : depositDue > 0 ? "deposit" : "ok"}>
      <span className={c.cardH}>{owes ? C.due : C.statement}</span>
      <span className={c.amount} data-p3="pending">
        {owes ? formatARS(due.totalCents) : hasToConfirm ? C.noFixedDebt : depositDue > 0 ? PLAN_DEPOSIT_COPY.pendingChip : C.upToDate}
      </span>
      {due.split ? (
        <div className={s.rows} data-fees-split="">
          {totals.pendingCents > 0 ? <Row label={C.bookingsDueRow} value={formatARS(totals.pendingCents)} p3="pending-bookings" /> : null}
          <Row label={C.feeDueRow} value={formatARS(feesOwedCents ?? 0)} p3="pending-fees" />
        </div>
      ) : null}
      {totals.overpaidCents > 0 ? <Row label={PLAN_PAY_COPY.overpaid} value={formatARS(totals.overpaidCents)} p3="overpaid-total" neg /> : null}
      <span className={c.tiny}>
        {owes
          ? due.split
            ? C.dueSubWithFees
            : due.feesOnly
              ? C.dueSubFeesOnly
              : withPlan
              ? C.dueSubWithPlan
              : C.dueSub
          : hasToConfirm
            ? C.toConfirmSub
            : depositDue > 0
              ? PLAN_DEPOSIT_COPY.homePending(depositDue)
              : onlineOpen
              ? C.onlineSub
              : C.offlineSub}
      </span>
    </section>
  );
}

// ── Cargos (BC3, C-AUS8) ────────────────────────────────────────────────────────────────────────────────────────────

/**
 * «Cargos» del estado de cuenta: los cargos por ausencia de la ficha (PENDING y PAID de 12 meses, del server). «Pagar» va
 * por la MISMA hoja (form POST, `cargo:<feeId>`) solo si el server lo ofrece (`pay.kind === "payable"`): esa decisión ya
 * mira Mercado Pago, la cuenta y la regla del cargo, así que no depende de `onlineOpen` (la política de la seña). Sin
 * servicio, profesional ni diagnóstico: el título es el concepto del server.
 */
export function FeesList({ fees, action }: { fees: readonly FeeInput[]; action: string }) {
  const rows = fees.map(feeRow).filter((r): r is FeeRow => r != null);
  if (rows.length === 0) return null;
  return (
    <section data-fees="">
      <h2 className={s.listH}>{C.fees}</h2>
      <ul className={s.payList} role="list">
        {rows.map((r) => (
          <li key={r.key} className={s.payItem} data-fee={r.key} data-fee-tone={r.tone}>
            <div className={s.payRow}>
              <span className={s.payMain}>
                <span className={s.payTitle}>{r.title}</span>
                <span className={s.paySub}>{r.sub}</span>
              </span>
              <b className={s.amountSm}>{r.amount}</b>
              {r.pay ? (
                <PaySheet
                  action={action}
                  testId={`fee-${r.key}`}
                  triggerLabel={C.pay}
                  triggerAriaLabel={`${C.pay} el ${r.title.charAt(0).toLocaleLowerCase("es-AR")}${r.title.slice(1)}`}
                  triggerSize="sm"
                  title={C.feeSheetTitle}
                  description={r.title}
                  choices={[{ value: r.pay.choice, title: r.pay.label, amount: r.pay.amount }]}
                />
              ) : null}
            </div>
            {r.note ? <p className={c.tiny}>{r.note}</p> : null}
          </li>
        ))}
      </ul>
      <p className={c.tiny}>{C.feesNote}</p>
    </section>
  );
}

// ── Tu plan (P3) ────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * [CF6-PSM-U-PORT2] CF6b (C-PSM13 / C-PSM5): «Seña del plan» dentro de la tarjeta del plan, en un bloque APARTE de
 * «Pactado / Pagado / Falta pagar» (la seña no es un término del saldo, C-PSM6: cuando se paga entra como crédito del plan,
 * así que no se suma a nada). Sale SOLO si el server la manda (`offer.deposit`, PSM-PORT-D1: ausente = nada que pedir).
 *  - `pay === "online"` y hay POST → «Pagar la seña» por la MISMA hoja que «Pagar el plan» (form POST + 303 a Mercado
 *    Pago, `sena:<programId>`; la isla cumple lo de `useLightSave`, ver `pay-sheet.tsx`). El monto lo vuelve a decidir el
 *    server bajo lock (`createPlanDepositLinkInTx`): acá solo viaja el plan.
 *  - `pay === "clinic"` (o sin POST: política OFF, MP apagado, consultorio cerrado) → «Se paga en el consultorio».
 * El concepto de la hoja es «Seña del plan»: sin título del plan, servicio ni profesional (C-PSM13).
 */
/** ZB-14: la seña con un pago del plan en proceso en Mercado Pago (exportada para el render test). */
export const PLAN_DEPOSIT_FLIGHT = "Tenés un pago del plan en proceso en Mercado Pago: cuando se acredite, cubre la seña.";

function PlanDepositBlock({
  programId,
  deposit,
  action,
}: {
  programId: string;
  deposit: PortalPlanPayOffer["deposit"];
  action: string | null;
}) {
  if (!deposit || !Number.isSafeInteger(deposit.amountCents) || deposit.amountCents <= 0) return null;
  const amount = formatARS(deposit.amountCents);
  const online = deposit.pay === "online" && !!action;
  // ZB-14 / PSM-PORT-D2 (CF6b ZF2): con un pago del plan en proceso, «Se paga en el consultorio» no es cierto: si ese pago
  // se acredita, salda la seña (C-PSM5).
  const inFlight = deposit.pay === "in-flight";
  return (
    <div className={s.rows} data-plan-deposit={online ? "online" : inFlight ? "in-flight" : "clinic"}>
      <Row label={PLAN_DEPOSIT_COPY.row} value={amount} p3="deposit" />
      {online ? (
        <PaySheet
          action={action}
          testId={`sena-${programId}`}
          triggerLabel={PLAN_DEPOSIT_COPY.pay}
          title={PLAN_DEPOSIT_COPY.pay}
          description={PLAN_DEPOSIT_COPY.row}
          choices={[{ value: encodePayChoice({ kind: "deposit", programId }), title: PLAN_DEPOSIT_COPY.row, amount }]}
          note={`${C.planAhead} ${PAY_SHEET_TEXT.how}`}
        />
      ) : inFlight ? (
        <p className={c.tiny} data-plan-deposit-flight="">
          {PLAN_DEPOSIT_FLIGHT}
        </p>
      ) : (
        <p className={c.tiny} data-plan-deposit-clinic="">
          {PLAN_DEPOSIT_COPY.payAtClinic}
        </p>
      )}
    </div>
  );
}

export type PlanBookingChoice = { bookingId: string; scheduledFor: string; purpose: "DEPOSIT" | "REST"; amountCents: number; label: string };

export function PlanStatementCard({
  plan,
  offer,
  action,
  bookingChoices,
}: {
  plan: PortalAccountDTO["plans"][number];
  /** Sin oferta (sin módulo de cobro, tests): solo el estado de cuenta. */
  offer?: PortalPlanPayOffer | null;
  /** URL del POST de la hoja; sin ella no se ofrece pagar. */
  action?: string | null;
  /** D-PP-18: con modo BOTH, los turnos de ESTE plan que se pueden pagar sueltos (opciones del server). */
  bookingChoices?: readonly PlanBookingChoice[];
}) {
  const tag = planStatusTag(plan.status);
  const agreedCents = plan.agreed && plan.agreed.kind === "amount" ? plan.agreed.cents : null;
  const pct = planProgressPct(plan.collectedCents, agreedCents);
  const pay = offer?.pay ?? { kind: "none" as const };
  const due = plan.dueCents;

  let action_: ReactNode = null;
  if (action && pay.kind === "payable") {
    const amount = formatARS(pay.amountCents);
    const planChoice: PaySheetChoice = {
      value: encodePayChoice({ kind: "plan", programId: plan.programId }),
      title: C.allDue,
      sub: C.allDueSub,
      amount,
    };
    const both = offer?.mode === "BOTH" ? (bookingChoices ?? []) : [];
    const choices: PaySheetChoice[] = [
      planChoice,
      ...both.map((b) => ({
        value: encodePayChoice({ kind: "booking", bookingId: b.bookingId, purpose: b.purpose }),
        title: C.onlyBooking(shortWhen(b.scheduledFor)),
        sub: b.label,
        amount: formatARS(b.amountCents),
      })),
    ];
    action_ = (
      <PaySheet
        action={action}
        testId="plan"
        triggerLabel={PLAN_PAY_COPY.payPlan}
        triggerVariant="primary"
        title={PLAN_PAY_COPY.payPlan}
        description={plan.title}
        choices={choices.length === 1 ? [{ ...planChoice, title: PLAN_PAY_COPY.payPlan }] : choices}
        details={
          choices.length === 1 ? (
            <div className={s.rows}>
              <Row label={PLAN_PAY_COPY.agreed} value={money(plan.agreed)} />
              <Row
                label={PLAN_PAY_COPY.paid}
                value={plan.collectedCents > 0 ? C.paidMinus(formatARS(plan.collectedCents)) : formatARS(0)}
                neg={plan.collectedCents > 0}
              />
              {plan.inProcessCents > 0 ? <Row label={C.inProcess} value={C.paidMinus(formatARS(plan.inProcessCents))} /> : null}
              <Row label={C.willPay} value={amount} total />
            </div>
          ) : null
        }
        note={`${pay.capped && due != null ? `${PLAN_PAY_COPY.capped(due)} ` : ""}${C.planAhead} ${PAY_SHEET_TEXT.how}`}
      />
    );
  } else if (pay.kind === "blocked") {
    action_ = <p className={c.tiny}>{pay.message}</p>;
  } else if (offer && offer.mode === "PER_BOOKING" && due != null && due > 0 && (plan.status === "ACTIVE" || plan.status === "COMPLETED")) {
    action_ = <p className={c.tiny}>{C.perBooking(plan.sessionWord)}</p>;
  }

  return (
    <section className={`${c.card} ${s.planCard}`} data-plan-card={plan.programId} aria-labelledby={`plan-${plan.programId}`}>
      <div className={s.planHead}>
        <span className={c.cardH}>{C.planEyebrow}</span>
        <Tag tone={tag.tone}>{tag.label}</Tag>
      </div>
      <h2 className={s.planTitle} id={`plan-${plan.programId}`}>
        {plan.title}
      </h2>
      <div className={s.rows}>
        <Row label={PLAN_PAY_COPY.agreed} value={money(plan.agreed)} p3="agreed" />
        <Row label={PLAN_PAY_COPY.paid} value={formatARS(plan.collectedCents)} p3="paid" />
        {plan.inProcessCents > 0 ? <Row label={C.inProcess} value={formatARS(plan.inProcessCents)} p3="in-process" /> : null}
        <Row label={PLAN_PAY_COPY.due} value={due == null ? TO_CONFIRM_COPY : formatARS(due)} p3="due" total />
        {plan.overpaidCents > 0 ? <Row label={PLAN_PAY_COPY.overpaid} value={formatARS(plan.overpaidCents)} p3="overpaid" neg /> : null}
      </div>
      {pct != null ? (
        <div className={s.progress} aria-hidden="true">
          <i style={{ width: `${pct}%` }} />
        </div>
      ) : null}
      <PlanDepositBlock programId={plan.programId} deposit={offer?.deposit} action={action ?? null} />
      {action_}
    </section>
  );
}

// ── Para pagar ──────────────────────────────────────────────────────────────────────────────────────────────────────

function ToPayList({ items, action, now }: { items: PortalPaymentsDTO["payable"]; action: string; now: Date }) {
  return (
    <section data-to-pay="">
      <h2 className={s.listH}>{C.toPay}</h2>
      <ul className={s.payList} role="list">
        {items.map((p) => {
          const row = payableRow(p, now);
          const single = p.options.length === 1 ? p.options[0]! : null;
          const deposit = p.options.some((o) => o.purpose === "DEPOSIT");
          return (
            <li key={p.bookingId} className={s.payItem} data-payable={p.bookingId}>
              <div className={s.payRow}>
                <span className={s.payMain}>
                  <span className={s.payTitle}>{row.title}</span>
                  <span className={s.paySub}>{row.sub}</span>
                </span>
                <b className={s.amountSm}>{row.amount}</b>
                <PaySheet
                  action={action}
                  testId={`turno-${p.bookingId}`}
                  triggerLabel={C.pay}
                  triggerAriaLabel={`${C.pay} el ${row.title.toLowerCase()}`}
                  triggerSize="sm"
                  title={single ? single.label : C.payTurn}
                  description={turnPhrase(p.scheduledFor, now)}
                  choices={p.options.map((o) => ({
                    value: encodePayChoice({ kind: "booking", bookingId: p.bookingId, purpose: o.purpose }),
                    title: o.label,
                    amount: formatARS(o.amountCents),
                  }))}
                  note={deposit ? `${C.depositNote} ${PAY_SHEET_TEXT.how}` : undefined}
                />
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ── Historial ───────────────────────────────────────────────────────────────────────────────────────────────────────

function HistoryList({ slug, history, now }: { slug: string; history: PortalPaymentsDTO["history"]; now: Date }) {
  const rows = historyRows(history, now);
  if (rows.length === 0) {
    return (
      <section data-history="empty">
        <h2 className={s.listH}>{C.history}</h2>
        <p className={`${c.card} ${c.cardPad} ${c.tiny}`}>{C.historyEmpty}</p>
      </section>
    );
  }
  return (
    <PortalList title={C.history} footer={C.historyNote}>
      {rows.map((r) =>
        r.kind === "payment" ? (
          <PortalListRow
            key={r.key}
            href={paymentReceiptHref(slug, r.chargeId)}
            icon={<IconReceipt />}
            title={r.title}
            subtitle={r.sub}
            trailing={<b className={s.amountSm}>{r.amount}</b>}
            chevron={false}
          />
        ) : (
          <PortalListRow
            key={r.key}
            icon={<IconRefund />}
            iconTone="neutral"
            title={r.title}
            subtitle={r.sub}
            trailing={<b className={`${s.amountSm} ${s.neg}`}>{r.amount}</b>}
          />
        )
      )}
    </PortalList>
  );
}

// ── Pantalla ────────────────────────────────────────────────────────────────────────────────────────────────────────

export type PaymentsViewProps = {
  slug: string;
  payments: PortalPaymentsDTO;
  offers: Record<string, PortalPlanPayOffer>;
  planOfBooking: Record<string, string>;
  /** Cobro online del portal posible HOY: consultorio abierto, Mercado Pago conectado y política ≠ OFF. */
  onlineOpen: boolean;
  contact: ClinicContactAccess | null;
  /** URL del POST de la hoja (`paymentStartHref(slug)`). */
  action: string;
  /** Copy del `?error=` de vuelta del POST (ya traducido por el server; null = nada). */
  error: string | null;
  now: Date;
};

export function PaymentsView({ slug, payments, offers, planOfBooking, onlineOpen, contact, action, error, now }: PaymentsViewProps) {
  const { account, payable, history, inProcessCents } = payments;
  // BC3 (C-AUS8): opcionales en el tipo por los DTO sintéticos previos a BC3; `loadPortalPayments` los manda siempre.
  const fees = payments.fees ?? [];
  const feesOwedCents = payments.feesOwedCents ?? 0;
  const toPay = onlineOpen ? payable : [];
  const payableIds = new Set(toPay.map((p) => p.bookingId));
  // Hallazgo 61: lo que ya está en «Para pagar» no se repite (con el monto del estado de cuenta, que puede diferir).
  // También los ya pasados «a confirmar» (copago sin cifra explícita, ES4): el paciente sabe que algo se debe aunque el
  // consultorio todavía no dijo cuánto. Un futuro todavía no se debe.
  const unpaid = account.looseBookings.filter(
    (b) =>
      !payableIds.has(b.id) &&
      (b.pending || (b.amount.kind === "to_confirm" && !b.paid && !b.inProcess && !b.cancelled && new Date(b.date).getTime() <= now.getTime()))
  );
  const planBookings = (programId: string): PlanBookingChoice[] =>
    toPay
      .filter((p) => planOfBooking[p.bookingId] === programId)
      .flatMap((p) => p.options.map((o) => ({ bookingId: p.bookingId, scheduledFor: p.scheduledFor, purpose: o.purpose, amountCents: o.amountCents, label: o.label })));
  // CF6b: una seña pendiente (aunque el plan esté en pausa) también es algo para pagar en el consultorio (contacto).
  const owesSomething =
    account.totals.pendingCents > 0 ||
    account.plans.some(
      (p) => (p.dueCents != null && p.dueCents > 0 && (p.status === "ACTIVE" || p.status === "COMPLETED")) || (p.depositDueCents ?? 0) > 0
    );

  return (
    <div className={c.page} data-payments-online={onlineOpen ? "on" : "off"}>
      <h1 className={c.title}>{C.title}</h1>
      {error ? (
        <Note tone="danger" role="alert">
          {error}
        </Note>
      ) : null}
      {inProcessCents > 0 ? (
        <Note tone="info" role="status">
          <b>{C.processing(formatARS(inProcessCents))}</b> {C.processingSub}
        </Note>
      ) : null}
      <div className={s.grid}>
        <div className={s.col}>
          <PaymentsSummary account={account} onlineOpen={onlineOpen} feesOwedCents={feesOwedCents} />
          {account.plans.map((p) => (
            <PlanStatementCard
              key={p.programId}
              plan={p}
              offer={offers[p.programId] ?? null}
              action={onlineOpen ? action : null}
              bookingChoices={planBookings(p.programId)}
            />
          ))}
          {!onlineOpen && (owesSomething || fees.some((f) => f.status === "PENDING" && f.pay.kind !== "payable")) ? (
            <div className={c.actions} data-pay-contact="">
              <p className={c.tiny}>{C.contactLead}</p>
              <ContactButtons contact={contact} />
            </div>
          ) : null}
        </div>
        <div className={s.col}>
          {fees.length > 0 ? <FeesList fees={fees} action={action} /> : null}
          {toPay.length > 0 ? <ToPayList items={toPay} action={action} now={now} /> : null}
          {unpaid.length > 0 ? (
            <PortalList title={C.unpaidDone}>
              {unpaid.map((b) => (
                <PortalListRow
                  key={b.id}
                  title={`Turno del ${shortWhen(b.date)}`}
                  subtitle={b.serviceName}
                  trailing={<b className={s.amountSm}>{money(b.amount)}</b>}
                />
              ))}
            </PortalList>
          ) : null}
          <HistoryList slug={slug} history={history} now={now} />
        </div>
      </div>
    </div>
  );
}
