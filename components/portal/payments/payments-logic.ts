/**
 * [PP-UI-PAY] Lógica pura de la pestaña «Pagos» del consultorio (plan §33 §5.1, P3 y D-PP-18): rótulos, filas del
 * historial, la codificación de la elección de la hoja y las URLs propias de la pestaña. Sin React, sin server: lo usan
 * la page (server), el route handler del POST y `tests/unit/pp-ui-pay.test.ts`.
 *
 * Montos: SOLO los que manda el server (`PortalPaymentsDTO`, `PortalPlanPayOffer`), formateados con `formatARS`. Acá no
 * hay ninguna resta ni suma de plata: «Falta pagar» es `dueCents` del server (P3), «Vas a pagar» es el monto que el
 * server aceptaría (`canPayPlan`), y la hoja de un turno lista las opciones de `decidePortalBookingPayment`.
 *
 * Fechas: día y hora AR con `clinic-format` (`lib/datetime-ar.ts` por debajo). En Vercel (UTC) un turno de las 23:30 AR
 * es del día siguiente: nunca `getDate`/`toLocale*` del host.
 */
import { formatARS } from "@/lib/format";
import { PORTAL_FEE_COPY } from "@/lib/portal-payments-logic";
import { clinicPaymentReceipt, clinicPaymentStart, clinicPayments } from "@/lib/portal-paths";
import { arParts, arTime, bookingWhenLabel, MONTHS_SHORT, WEEKDAYS_SHORT } from "@/components/portal/clinic/clinic-format";

// ── URLs propias de la pestaña ──────────────────────────────────────────────────────────────────────────────────────

/**
 * Destino del form POST de la hoja (`app/(portal)/portal/c/[slug]/pagos/pagar/route.ts`). Delega en
 * `lib/portal-paths.ts` (la única fuente de `/portal…`, H-PAY-UI-1 aplicado por el integrador de W4): con subdominios
 * cambia solo la base.
 */
export function paymentStartHref(slug: string): string {
  return clinicPaymentStart(slug);
}

/** Comprobante de un pago (`pagos/<chargeId>`; el header pone «‹ Pagos» solo, `clinicBackTarget`). */
export function paymentReceiptHref(slug: string, chargeId: string): string {
  return clinicPaymentReceipt(slug, chargeId);
}

/** `?error=<código>` de vuelta del POST (sin PHI: solo el motivo). */
export function paymentsErrorHref(slug: string, code: string): string {
  return `${clinicPayments(slug)}?${new URLSearchParams({ error: code }).toString()}`;
}

// ── Elección de la hoja ─────────────────────────────────────────────────────────────────────────────────────────────

export type PayPurpose = "DEPOSIT" | "REST";

/**
 * Lo que el paciente eligió en la hoja. Un solo campo (`choice`) para que el modo «Ambos» (D-PP-18) sea UNA hoja con
 * radios: «Todo lo que falta» del plan o el turno ya hecho, y el POST sabe a qué núcleo ir sin otro campo.
 *   - `plan:<programId>` → `createPlanPaymentLinkInTx` (vía portal);
 *   - `turno:<bookingId>:<DEPOSIT|REST>` → `startPortalBookingPayment`;
 *   - `cargo:<feeId>` → `startPortalFeePayment` (BC3, C-AUS8);
 *   - `sena:<programId>` → `startPortalPlanDepositPayment` (CF6b, C-PSM5: «Pagar la seña» de la fila «Seña del plan»).
 * Los montos NO viajan: el server los vuelve a decidir bajo lock (C-PP-M1, C-PP-M5).
 */
export type PayChoice =
  | { kind: "plan"; programId: string }
  | { kind: "booking"; bookingId: string; purpose: PayPurpose }
  /** BC3 (C-AUS8): «Pagar» un cargo por ausencia de «Cargos» → `startPortalFeePayment` (clave `portal:fee:<feeId>:<uuid>`). */
  | { kind: "fee"; feeId: string }
  /**
   * CF6b (C-PSM5, PSM-PORT-H2): «Pagar la seña» del plan. Es un pago del plan de M28 por min(seña, falta pagar) que
   * decide el server (`createPlanDepositLinkInTx`); acá viaja solo el plan. Prefijo `sena:` (sin «ñ»: ASCII en el form).
   */
  | { kind: "deposit"; programId: string };

const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

export function encodePayChoice(c: PayChoice): string {
  if (c.kind === "plan") {
    if (!ID_RE.test(c.programId)) throw new RangeError("encodePayChoice: programId inválido");
    return `plan:${c.programId}`;
  }
  if (c.kind === "fee") {
    if (!ID_RE.test(c.feeId)) throw new RangeError("encodePayChoice: feeId inválido");
    return `cargo:${c.feeId}`;
  }
  if (c.kind === "deposit") {
    if (!ID_RE.test(c.programId)) throw new RangeError("encodePayChoice: programId inválido");
    return `sena:${c.programId}`;
  }
  if (!ID_RE.test(c.bookingId)) throw new RangeError("encodePayChoice: bookingId inválido");
  if (c.purpose !== "DEPOSIT" && c.purpose !== "REST") throw new RangeError("encodePayChoice: propósito inválido");
  return `turno:${c.bookingId}:${c.purpose}`;
}

/** Inverso estricto: cualquier otra forma (o un `File` del form) → null, y el POST no toca la base. */
export function parsePayChoice(raw: unknown): PayChoice | null {
  if (typeof raw !== "string" || raw.length > 100) return null;
  const parts = raw.split(":");
  if (parts[0] === "plan" && parts.length === 2 && ID_RE.test(parts[1]!)) return { kind: "plan", programId: parts[1]! };
  if (parts[0] === "cargo" && parts.length === 2 && ID_RE.test(parts[1]!)) return { kind: "fee", feeId: parts[1]! };
  if (parts[0] === "sena" && parts.length === 2 && ID_RE.test(parts[1]!)) return { kind: "deposit", programId: parts[1]! };
  if (parts[0] === "turno" && parts.length === 3 && ID_RE.test(parts[1]!) && (parts[2] === "DEPOSIT" || parts[2] === "REST")) {
    return { kind: "booking", bookingId: parts[1]!, purpose: parts[2] };
  }
  return null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isSheetUuid(raw: unknown): raw is string {
  return typeof raw === "string" && UUID_RE.test(raw);
}

// ── Fechas cortas ───────────────────────────────────────────────────────────────────────────────────────────────────

/** «mar 3/11 10:30» (filas de «Para pagar», como el concepto C-PP6 pero con la hora sin cero adelante). */
export function shortWhen(iso: string): string {
  const p = arParts(iso);
  return `${WEEKDAYS_SHORT[p.dow]} ${p.d}/${p.m + 1} ${arTime(iso)}`;
}

/** «8 nov» (subtítulo del historial, prototipo). Con otro año que `now`, «8 nov 2025». */
export function dayMonth(iso: string, now: Date): string {
  const p = arParts(iso);
  const year = p.y !== arParts(now).y ? ` ${p.y}` : "";
  return `${p.d} ${MONTHS_SHORT[p.m]}${year}`;
}

/**
 * «Turno del jueves 12 de noviembre, 10:30.» / «Turno de hoy, 18:00.» / «Turno de mañana, 9:00.» (bajada de la hoja,
 * prototipo `sh-pagar-sena`). Sobre `bookingWhenLabel` de UI-CLI: la misma fecha en palabras que el detalle del turno.
 */
export function turnPhrase(iso: string, now: Date): string {
  const when = bookingWhenLabel(iso, now);
  const rel = /^(Hoy|Mañana),/.test(when);
  const lower = when.charAt(0).toLocaleLowerCase("es-AR") + when.slice(1);
  return `Turno ${rel ? "de" : "del"} ${lower}.`;
}

// ── Copy ────────────────────────────────────────────────────────────────────────────────────────────────────────────

export const PAYMENTS_COPY = {
  title: "Pagos",
  due: "Te falta pagar",
  dueSub: "Por lo que ya te atendieron y todavía no pagaste.",
  /** ZB-11 (PP-ZG): con un plan con precio, el total de arriba es lo ATENDIDO (también del plan) y la tarjeta del plan, lo
   *  que falta del plan entero. Sin esto el paciente veía dos «falta pagar» con números distintos y no entendía qué
   *  debía. El server está bien (`[PP-ZF3-11]`): es solo el rótulo. */
  dueSubWithPlan: "Por lo que ya te atendieron y todavía no pagaste, también del plan. Lo que falta del plan completo está abajo.",
  upToDate: "Estás al día",
  noFixedDebt: "No tenés deuda con monto definido",
  toConfirmSub: "Hay turnos con el monto a confirmar en el consultorio.",
  offlineSub: "Los pagos se hacen en el consultorio. Acá ves lo que pagaste.",
  /** Al día con lo atendido y con cobro online: puede haber turnos o un plan para pagar por adelantado (abajo). */
  onlineSub: "No debés nada de lo que ya te atendieron. Acá ves lo que pagaste y lo que podés pagar online.",
  statement: "Estado de cuenta",
  processing: (amount: string) => `Mercado Pago está procesando tu pago de ${amount}.`,
  processingSub: "Puede tardar unos minutos. Te avisamos cuando se acredite.",
  planEyebrow: "Tu plan",
  perBooking: (word: "sesión" | "turno") =>
    word === "sesión"
      ? "En este consultorio el plan se paga sesión por sesión, desde cada turno."
      : "En este consultorio el plan se paga turno por turno.",
  inProcess: "En proceso",
  toConfirm: "A confirmar",
  toPay: "Para pagar",
  toPayEmpty: "No tenés turnos para pagar online.",
  unpaidDone: "Turnos atendidos sin pagar",
  history: "Pagos y reintegros",
  historyEmpty: "Todavía no hiciste pagos online en este consultorio.",
  historyNote: "Acá ves los pagos con Mercado Pago. Lo que pagaste en el consultorio lo tiene el consultorio.",
  pay: "Pagar",
  payTurn: "Pagar el turno",
  allDue: "Todo lo que falta",
  allDueSub: "Lo que falta del plan",
  onlyBooking: (when: string) => `Solo el turno del ${when}`,
  willPay: "Vas a pagar",
  paidMinus: (amount: string) => `− ${amount}`,
  planAhead: "Lo que pagues por adelantado queda a favor del plan y se usa en tus próximas sesiones.",
  depositNote: "La seña se descuenta del valor del turno.",
  contactLead: "Para pagar, escribile o llamá al consultorio.",
  mp: "Mercado Pago",
  refundOf: (title: string) => `Reintegro · ${title}`,
  done: "hecho",
  /** Comprobante. */
  receipt: "Comprobante",
  receiptConcept: "Concepto",
  receiptStatus: { PAID: "Pagado", REFUNDED: "Reintegrado", AUTHORIZED: "En proceso" },
  receiptRefundedAt: "Reintegrado el",
  receiptPending: "Mercado Pago todavía no confirmó este pago. Cuando se acredite, vas a ver el comprobante acá.",
  receiptMpNote: "Mercado Pago también te manda el comprobante por mail.",
  seeBooking: "Ver el turno",
  /** BC3 (C-AUS8): «Cargos» del estado de cuenta (cargos por ausencia). Sin servicio, profesional ni diagnóstico. */
  fees: "Cargos",
  feesNote: "Los cargos por ausencia o por cancelar tarde, según la política del consultorio.",
  feeKind: { NO_SHOW: "Ausencia", LATE_CANCEL: "Cancelación tardía" },
  feeStatus: { pending: "Pendiente", paidOnline: "Pagado con Mercado Pago", paidClinic: "Pagado en el consultorio" },
  feeDiscounted: (amount: string) => `Se descontaron ${amount} de lo que pagaste`,
  feeDueRow: "Cargos por ausencia",
  bookingsDueRow: "Turnos atendidos",
  dueSubWithFees: "Por lo que ya te atendieron y los cargos por ausencia que todavía no pagaste.",
  dueSubFeesOnly: "Cargos por ausencia o por cancelar tarde que todavía no pagaste.",
  feeSheetTitle: "Pagar el cargo",
} as const;

/** Rótulo del estado del plan en la tarjeta (prototipo `tag-info`). */
export function planStatusTag(status: "ACTIVE" | "PAUSED" | "COMPLETED" | "CANCELLED"): { label: string; tone: "info" | "ok" | "warn" | "neutral" } {
  switch (status) {
    case "ACTIVE":
      return { label: "En curso", tone: "info" };
    case "COMPLETED":
      return { label: "Terminado", tone: "ok" };
    case "PAUSED":
      return { label: "Pausado", tone: "warn" };
    case "CANCELLED":
      return { label: "Cancelado", tone: "neutral" };
  }
}

/**
 * Barra de progreso del plan: pagado / pactado, 0..100, entero. null sin pactado (plan sin precio). Es una proporción
 * para dibujar, no un monto (los montos que se leen son los del server).
 */
export function planProgressPct(collectedCents: number, agreedCents: number | null): number | null {
  if (agreedCents == null || !Number.isFinite(agreedCents) || agreedCents <= 0) return null;
  if (!Number.isFinite(collectedCents) || collectedCents <= 0) return 0;
  return Math.min(100, Math.round((collectedCents / agreedCents) * 100));
}

// ── «Para pagar» ────────────────────────────────────────────────────────────────────────────────────────────────────

export type PayableInput = {
  bookingId: string;
  scheduledFor: string;
  isPlan: boolean;
  options: readonly { purpose: PayPurpose; amountCents: number; label: string }[];
};

/** Fila de «Para pagar»: título con la fecha AR, de qué es y el monto mayor (el del turno entero si se ofrece). */
export function payableRow(p: PayableInput, now: Date): { title: string; sub: string; amount: string } {
  const past = new Date(p.scheduledFor).getTime() <= now.getTime();
  const when = past ? "ya atendido" : "próximo";
  const sub = p.isPlan ? `Turno de tu plan · ${when}` : past ? "Ya atendido" : "Próximo turno";
  const max = p.options.reduce((a, o) => Math.max(a, o.amountCents), 0);
  return { title: `Turno del ${shortWhen(p.scheduledFor)}`, sub, amount: formatARS(max) };
}

// ── Historial ───────────────────────────────────────────────────────────────────────────────────────────────────────

export type HistoryInput = {
  id: string;
  title: string;
  status: "PAID" | "REFUNDED" | "AUTHORIZED";
  amountCents: number;
  at: string;
  refundedAt: string | null;
};

export type HistoryRow = {
  key: string;
  chargeId: string;
  kind: "payment" | "refund";
  title: string;
  sub: string;
  amount: string;
  /** ISO para ordenar (el pago a su fecha; el reintegro a la suya). */
  at: string;
};

/**
 * «Pagos y reintegros» del prototipo: cada cobro es una fila a su fecha y, si se reintegró, el reintegro es OTRA fila
 * a la fecha del reintegro con «+ $ …» (el paciente ve la plata que volvió, no un pago tachado). El reintegro de PP es
 * TOTAL (P1: el parcial es M29), así que su monto es el del cobro. Orden: lo más nuevo primero.
 */
export function historyRows(history: readonly HistoryInput[], now: Date): HistoryRow[] {
  const rows: HistoryRow[] = [];
  for (const h of history) {
    const processing = h.status === "AUTHORIZED";
    rows.push({
      key: `p-${h.id}`,
      chargeId: h.id,
      kind: "payment",
      title: h.title,
      sub: `${dayMonth(h.at, now)} · ${PAYMENTS_COPY.mp}${processing ? ` · ${PAYMENTS_COPY.inProcess.toLowerCase()}` : ""}`,
      amount: formatARS(h.amountCents),
      at: h.at,
    });
    if (h.status === "REFUNDED") {
      const at = h.refundedAt ?? h.at;
      rows.push({
        key: `r-${h.id}`,
        chargeId: h.id,
        kind: "refund",
        title: PAYMENTS_COPY.refundOf(h.title),
        sub: `${dayMonth(at, now)} · ${PAYMENTS_COPY.mp} · ${PAYMENTS_COPY.done}`,
        amount: `+ ${formatARS(h.amountCents)}`,
        at,
      });
    }
  }
  return rows.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.key < b.key ? -1 : 1));
}

// ── «Cargos» (BC3, C-AUS8) ──────────────────────────────────────────────────────────────────────────────────────────

/** Lo que la UI necesita de `PortalFeeDTO` (`lib/portal-payments-internal.ts`, server-only: acá va estructural). */
export type FeeInput = {
  feeId: string;
  title: string;
  kind: "NO_SHOW" | "LATE_CANCEL";
  status: "PENDING" | "PAID" | "WAIVED";
  paidWith: "prepaid" | "online" | "clinic" | null;
  amountCents: number;
  depositAppliedCents: number;
  owedCents: number;
  pay: { kind: "payable"; amountCents: number; label: string } | { kind: "unavailable"; reason: string; message: string };
};

export type FeeRow = {
  key: string;
  title: string;
  sub: string;
  /** PENDING: lo que falta (`owedCents` del server); PAID: el monto del cargo. */
  amount: string;
  tone: "pending" | "paid";
  /** «Pagar»: el monto que el server aceptaría AHORA (`pay.amountCents`) y la elección codificada; null = no se ofrece. */
  pay: { choice: string; amount: string; label: string } | null;
  /** Por qué no se ofrece «Pagar» (solo PENDING; el copy es del server). */
  note: string | null;
};

/**
 * Fila de «Cargos»: concepto del server (`bookingFeeConcept`, sin servicio ni profesional), de qué es, estado y monto.
 * Los perdonados no llegan (AUS-P-H7); si llegara uno, no se pinta. Montos del server, sin restas.
 */
export function feeRow(f: FeeInput): FeeRow | null {
  if (f.status === "WAIVED") return null;
  const kind = PAYMENTS_COPY.feeKind[f.kind] ?? PAYMENTS_COPY.feeKind.NO_SHOW;
  const title = feeRowTitle(f.title);
  if (f.status === "PAID") {
    const how =
      f.paidWith === "prepaid"
        ? PORTAL_FEE_COPY.status.prepaid
        : f.paidWith === "online"
          ? PAYMENTS_COPY.feeStatus.paidOnline
          : PAYMENTS_COPY.feeStatus.paidClinic;
    return { key: f.feeId, title, sub: `${kind} · ${how}`, amount: formatARS(f.amountCents), tone: "paid", pay: null, note: null };
  }
  const discounted = f.depositAppliedCents > 0 ? ` · ${PAYMENTS_COPY.feeDiscounted(formatARS(f.depositAppliedCents))}` : "";
  const pay =
    f.pay.kind === "payable"
      ? { choice: encodePayChoice({ kind: "fee", feeId: f.feeId }), amount: formatARS(f.pay.amountCents), label: f.pay.label }
      : null;
  return {
    key: f.feeId,
    title,
    sub: `${kind} · ${PAYMENTS_COPY.feeStatus.pending}${discounted}`,
    amount: formatARS(f.owedCents),
    tone: "pending",
    pay,
    note: f.pay.kind === "unavailable" ? f.pay.message : null,
  };
}

/**
 * ZB-14 (BC3): el concepto del link es literal (C-AUS8, «Cargo por ausencia del turno del…») y en una cancelación tardía
 * se leía «Cargo por ausencia» arriba y «Cancelación tardía» abajo. En la fila, el título es el turno («Turno del lun
 * 9/11 10:30») y el tipo va en la línea de abajo. Si el concepto no tiene esa forma, queda tal cual.
 */
export function feeRowTitle(concept: string): string {
  const m = /^Cargo por ausencia del (turno del .+)$/.exec(concept);
  return m ? m[1].charAt(0).toLocaleUpperCase("es-AR") + m[1].slice(1) : concept;
}

/**
 * «Te falta pagar» con los cargos (AUS-P-H5, decisión de AUS-U4): lo atendido sin pagar (`totals.pendingCents`) MÁS lo que
 * se debe de cargos (`feesOwedCents`), los dos del server. Con cargos, el desglose dice cuánto es de cada cosa.
 */
export function dueWithFees(
  pendingCents: number,
  feesOwedCents: number | undefined
): { totalCents: number; split: boolean; feesOnly: boolean } {
  const fees = Number.isSafeInteger(feesOwedCents) && (feesOwedCents ?? 0) > 0 ? feesOwedCents! : 0;
  const pending = Number.isSafeInteger(pendingCents) && pendingCents > 0 ? pendingCents : 0;
  // ZB-12: el desglose solo con las dos cosas (con una sola fila repetía el total); solo cargos = su propio subtítulo.
  return { totalCents: pending + fees, split: fees > 0 && pending > 0, feesOnly: fees > 0 && pending === 0 };
}

/**
 * CF6b (W3-REV-5, INT-W3): la seña del plan pedida (`plans[].depositDueCents`, solo viaja con la seña pendiente) sumada
 * entre planes, para el estado de cuenta. NO entra en «Te falta pagar» (C-PSM13: la seña no es deuda de lo atendido); solo
 * evita «Estás al día» cuando lo único que se pide es la seña. Un valor no entero o ≤ 0 (DTO viejo) no cuenta.
 */
export function depositDueTotal(plans: readonly { depositDueCents?: number }[]): number {
  return plans.reduce((acc, p) => acc + (Number.isSafeInteger(p.depositDueCents) && p.depositDueCents! > 0 ? p.depositDueCents! : 0), 0);
}
