"use client";

/**
 * [AUS-U4] Sección «Cargo por ausencia» del drawer del turno (BC3, C-AUS7 / C-AUS8 / D-AUS-16). La monta
 * `booking-drawer/index.tsx` por `next/dynamic` (chunk aparte, §G-4: `/agenda` está en 179/180 kB) SOLO para un turno
 * ausente o cancelado, con paciente y un viewer que cobra o decide sobre ese turno (`feeSectionWanted`, repetida en el
 * drawer para no volver estático este módulo). CF6b (C-PSM9): también un turno de plan con foto de la multa; su cargo es
 * la misma fila (`depositAppliedCents` 0) con las mismas acciones, y «Generar cargo» pregunta con la línea del server.
 *
 * Qué muestra (todo del server, `getBookingFees`): los cargos del turno (vivo y perdonados, más nuevos primero) con su
 * estado, lo descontado de la seña, lo que falta y cómo se cobró; y los botones que el server habilitó para ESTE viewer
 * (`can.*`, C-AUS7: no se recalculan permisos acá):
 *   - «Cobrar» (medio de pago obligatorio), «Anular cobro» (PAID a mano → PENDING), «Perdonar» (profesional del cargo o
 *     Titular), «Reenviar link» (un link nuevo de 7 días: el vencido se reemplaza, D-AUS-16) y «Copiar link» si hay uno vivo;
 *   - «Generar cargo» (hasta 30 días después del cierre, `generate` != null) con la MISMA pregunta que el cierre
 *     (`BOOKING_FEE_COPY.promptTitle` + la línea de la seña). Si la cotización cambió, se vuelve a preguntar con la nueva.
 *
 * Reglas de UI del brief: `useConfirm` se abre ANTES de `save.run` y nunca adentro de la transition; voseo, `formatARS`,
 * sin «→»; fechas en hora AR (`lib/datetime-ar.ts`). Sin PHI: el concepto es el del server (fecha y hora del turno).
 * Las acciones emiten realtime del turno (AUS-FEE): el drawer se entera solo; `onChanged` es para el que quiera más.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useConfirm, type ConfirmOptions } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { useSaveAction } from "@/hooks/use-save-action";
import { PaymentMethodPicker, rememberPaymentMethod } from "@/components/billing/payment-method-picker";
import {
  collectBookingFee,
  generateBookingFee,
  getBookingFees,
  resendBookingFeeLink,
  uncollectBookingFee,
  waiveBookingFee,
} from "@/lib/booking-fees";
import type { BookingFeeView, BookingFeesData, FeeGenerateQuote } from "@/lib/booking-fees-internal";
import { BOOKING_FEE_COPY } from "@/lib/booking-fees-types";
import { toARDateKey, toARMinutes } from "@/lib/datetime-ar";
import { formatARS } from "@/lib/format";
import { PAYMENT_METHOD_LABEL, type PaymentMethod } from "@/lib/payment-method";
import { sectionCard } from "./styles";

const NETWORK_ERROR = "Revisá la conexión y reintentá.";

/** Copy propio de la sección (lo del cargo en sí es `BOOKING_FEE_COPY`, de AUS-K). */
export const FEE_SECTION_COPY = {
  title: "Cargo por ausencia",
  loading: "Cargando el cargo…",
  copyLink: "Copiar link",
  collectConfirm: "Registrar cobro",
  collectCancel: "Cancelar",
  pickMethod: "Elegí cómo pagó.",
  linkCopied: "Link copiado",
  linkCopyFailed: "No pudimos copiar el link",
  owed: (amount: string) => `Falta cobrar ${amount}`,
  discounted: (amount: string) => `Se descontó la seña de ${amount}`,
  linkUntil: (when: string) => `Link de pago vigente hasta el ${when}`,
  linkExpired: "El link de pago venció: podés reenviar uno nuevo.",
  /**
   * [CZ-$U4] ZA-3 (BC3, AUS-MP-H6): la seña que el cargo consumió se reintegró desde el panel de Mercado Pago (fuera de la
   * app). D-AUS-18: el cargo NO se recalcula; antes solo lo decía la campana y en el turno seguía «Se descontó la seña».
   */
  depositRefunded: (amount: string, when: string) => `La seña de ${amount} se reintegró desde Mercado Pago el ${when}: el cargo no cambió.`,
  paidOn: (when: string) => `el ${when}`,
  waivedOn: (when: string) => `el ${when}`,
  /** ZB-9: sin cargo (nunca hubo) vs. después de perdonar: no vuelve a preguntar «¿Cobrar…?» como estado suelto. */
  generateNone: (amount: string, when: string) => `Sin cargo. Podés generar uno de ${amount} hasta el ${when}.`,
  generateAgain: (amount: string, when: string) => `Si lo perdonaste por error, podés generar otro cargo de ${amount} hasta el ${when}.`,
  /**
   * ZB-3 / W3-REV-7 (CF6b ZF2): un cargo de turno de PLAN no tiene seña por turno (C-PSM7) y su `depositAppliedCents` es
   * 0 (C-PSM9); en un suelto es > 0 justo cuando hubo seña. Sin seña, la frase de la seña no va.
   */
  waiveConfirm: (amount: string, withDeposit = true): ConfirmOptions => ({
    title: `¿Perdonar el cargo de ${amount}?`,
    message: withDeposit
      ? "El paciente ya no lo debe. Si había pagado una seña, queda como antes: la podés reintegrar o imputar desde Cobros."
      : "El paciente ya no lo debe.",
    confirmLabel: BOOKING_FEE_COPY.waive,
    tone: "danger",
  }),
  uncollectConfirm: (amount: string): ConfirmOptions => ({
    title: `¿Anular el cobro de ${amount}?`,
    message: "El cargo vuelve a quedar por cobrar y sale de la caja.",
    confirmLabel: BOOKING_FEE_COPY.uncollect,
    tone: "danger",
  }),
  done: {
    collect: "Cargo cobrado",
    uncollect: "Cobro del cargo anulado",
    waive: "Cargo perdonado",
    generate: "Cargo generado",
    resend: "Link del cargo reenviado",
  },
  failed: {
    collect: "No pudimos cobrar el cargo",
    uncollect: "No pudimos anular el cobro",
    waive: "No pudimos perdonar el cargo",
    generate: "No pudimos generar el cargo",
    resend: "No pudimos reenviar el link",
  },
} as const;

// ── Lógica pura (exportada para el test) ────────────────────────────────────────────────────────────────────────────

/** `dd/mm hh:mm` en hora AR (un turno de las 23:30 AR es de ese día aunque en UTC ya sea el siguiente). */
export function arShortDateTime(iso: string): string {
  const [, mm, dd] = toARDateKey(iso).split("-");
  const min = toARMinutes(iso);
  const hh = String(Math.floor(min / 60)).padStart(2, "0");
  const mi = String(min % 60).padStart(2, "0");
  return `${dd}/${mm} ${hh}:${mi}`;
}

/** `dd/mm` en hora AR. */
export function arShortDate(iso: string): string {
  const [, mm, dd] = toARDateKey(iso).split("-");
  return `${dd}/${mm}`;
}

export type FeeActionKey = "collect" | "uncollect" | "waive" | "resend" | "copy";

export type FeeRowView = {
  id: string;
  /** «Ausente · $ 5.000» / «Cancelación tardía · $ 5.000». */
  title: string;
  /** Las dos partes del título (ZB-18d: mono solo en el monto). */
  label: string;
  amount: string;
  /** «Por cobrar» / «Cobrado» / «Perdonado» / «Turno reactivado»… */
  status: string;
  tone: "pending" | "paid" | "waived";
  /** El concepto del server (sin PHI), sin repetir el título de la sección (ZB-18a): «Del turno del lun 10/11 10:30». */
  concept: string;
  details: string[];
  /** Solo lo que el server habilitó (`can.*`) + «Copiar link» con un link vivo. */
  actions: FeeActionKey[];
};

/** [CZ-$U4] La seña del cargo vivo reintegrada por fuera (`depositRefundedAt` / `depositRefundedCents` del lector, CZ-$). */
export type FeeDepositRefund = { at: string; cents: number };

/** [CZ-$U4] El reintegro de la seña se dice SOLO en el cargo vivo (PENDING o PAID): uno perdonado ya no retiene nada. */
export function depositRefundOf(d: BookingFeesData, f: BookingFeeView): FeeDepositRefund | null {
  if (f.status === "WAIVED" || f.depositAppliedCents <= 0 || !d.depositRefundedAt) return null;
  const cents = d.depositRefundedCents ?? 0;
  return cents > 0 ? { at: d.depositRefundedAt, cents } : null;
}

/** Una fila de la sección (puro). Montos y permisos del server; el texto, acá. */
export function feeRowView(f: BookingFeeView, now: Date = new Date(), refund: FeeDepositRefund | null = null): FeeRowView {
  const C = BOOKING_FEE_COPY;
  const details: string[] = [];
  if (f.depositAppliedCents > 0) {
    // [CZ-$U4] Con la seña ya devuelta, «Se descontó la seña» mentiría: se dice que volvió (monto reintegrado, día en
    // hora AR) y que el cargo quedó igual (D-AUS-18).
    details.push(
      refund
        ? FEE_SECTION_COPY.depositRefunded(formatARS(refund.cents), arShortDate(refund.at))
        : FEE_SECTION_COPY.discounted(formatARS(f.depositAppliedCents))
    );
  }
  let status: string = C.statusLabel[f.status];
  let tone: FeeRowView["tone"] = "pending";
  if (f.status === "PENDING") {
    // ZB-18b: «Falta cobrar» solo cuando la seña descontó algo (sin seña es el mismo número que el título).
    if (f.owedCents > 0 && f.depositAppliedCents > 0) details.push(FEE_SECTION_COPY.owed(formatARS(f.owedCents)));
    if (f.link?.expiresAt) {
      const live = f.link.status === "ACTIVE" && new Date(f.link.expiresAt).getTime() > now.getTime();
      details.push(live ? FEE_SECTION_COPY.linkUntil(arShortDateTime(f.link.expiresAt)) : FEE_SECTION_COPY.linkExpired);
    }
  } else if (f.status === "PAID") {
    tone = "paid";
    const via = f.paidVia ? C.paidViaLabel[f.paidVia] : null;
    const method = f.paidVia === "MANUAL" && f.paymentMethod ? PAYMENT_METHOD_LABEL[f.paymentMethod] : null;
    const on = f.paidAt ? FEE_SECTION_COPY.paidOn(arShortDate(f.paidAt)) : null;
    const line = [via, method].filter(Boolean).join(" · ");
    if (line) details.push(on ? `${line}, ${on}` : line);
  } else {
    tone = "waived";
    status = f.waiveReason ? C.waiveReasonLabel[f.waiveReason] : C.statusLabel.WAIVED;
    if (f.waivedAt) details.push(`${C.statusLabel.WAIVED} ${FEE_SECTION_COPY.waivedOn(arShortDate(f.waivedAt))}`);
  }
  const actions: FeeActionKey[] = [];
  if (f.can.collect) actions.push("collect");
  if (f.can.uncollect) actions.push("uncollect");
  if (f.can.waive) actions.push("waive");
  if (f.can.resend) actions.push("resend");
  if (f.status === "PENDING" && f.link?.url) actions.push("copy");
  const label = C.kindLabel[f.kind];
  const amount = formatARS(f.amountCents);
  return { id: f.id, title: `${label} · ${amount}`, label, amount, status, tone, concept: shortConcept(f.concept), details, actions };
}

/** ZB-18a: el concepto literal del link (C-AUS8) empieza con el título de la sección; acá alcanza con «Del turno del…». */
export function shortConcept(concept: string): string {
  return concept.replace(/^Cargo por ausencia del /, "Del ");
}

/** ZB-9: el texto de «Generar cargo» según haya o no cargos (perdonados) en el turno. */
export function generateLineOf(d: BookingFeesData): string | null {
  if (!d.generate) return null;
  const amount = formatARS(d.generate.quoteCents);
  const when = arShortDate(d.generate.deadline);
  return d.fees.length > 0 ? FEE_SECTION_COPY.generateAgain(amount, when) : FEE_SECTION_COPY.generateNone(amount, when);
}

/**
 * La pregunta de «Generar cargo»: la MISMA que el cierre (C-AUS3, `feePromptOf` de AUS-K): título con la multa y la línea
 * de lo pagado («La seña de $Y queda retenida» / «Se descuenta la seña de $Y: quedan $Z»).
 * [CZ-$U3] ZA-5 (decisión 9 del 15-nov): con el copago ya cobrado a mano (`copagoCollected` del lector, CZ-$) suma
 * `BOOKING_FEE_COPY.promptCopago`, como el cierre: sin esa línea se generaba la multa sin ver que el paciente ya había
 * pagado el turno.
 * [CF6-PSM-U-AG1] CF6b (C-PSM8, B.0.5): en un turno de PLAN (`scope === "plan"`) la línea es la del server (`q.line`, la
 * misma `feePromptOf` del cierre): «Se suma a lo que debe del plan: …» (+ «La sesión ya está paga: …», que ya cubre el
 * copago cobrado). Armarla acá hablaría de la seña por turno (el cargo de plan no descuenta nada, D-CF6-B9) y sumaría
 * bytes al drawer; sin línea del server, ninguna (no se inventa).
 */
export function generatePromptOf(q: FeeGenerateQuote, copagoCollected = false): ConfirmOptions {
  const C = BOOKING_FEE_COPY;
  if (q.scope === "plan") return { title: C.promptTitle(q.quoteCents), message: q.line || undefined, confirmLabel: C.generate };
  const line = q.prepaidCents <= 0 ? undefined : q.owedCents === 0 ? C.promptRetained(q.prepaidCents) : C.promptDiscount(q.prepaidCents, q.owedCents);
  const message = [line, copagoCollected ? C.promptCopago : undefined].filter((l): l is string => !!l).join(" ") || undefined;
  return { title: C.promptTitle(q.quoteCents), message, confirmLabel: C.generate };
}

/** ¿Hay algo para mostrar? Sin cargos ni «Generar cargo», la sección no ocupa lugar. */
export function feeSectionHasContent(d: BookingFeesData | null): boolean {
  return d != null && (d.fees.length > 0 || d.generate != null);
}

// ── Vista (sin estado; exportada para el render test) ───────────────────────────────────────────────────────────────

const tag = (tone: FeeRowView["tone"]) =>
  ({
    fontSize: 10.5,
    fontWeight: 700,
    padding: "2px 8px",
    borderRadius: 999,
    // ZB-18c: «Por cobrar» en warn, como el chip «Debe» y el «Por cobrar» del copago.
    background: tone === "paid" ? "var(--success-bg)" : tone === "pending" ? "var(--warn-bg)" : "rgba(15,30,51,0.06)",
    color: tone === "paid" ? "var(--success-fg)" : tone === "pending" ? "var(--warn-fg)" : "var(--navy-500)",
  }) as const;

export type FeeSectionBodyProps = {
  data: BookingFeesData;
  now?: Date;
  busyKey: string | null;
  /** El cargo cuyo «Cobrar» está abierto (picker de medio de pago). */
  collecting: string | null;
  method: PaymentMethod | null;
  methodError: string | null;
  onAction: (fee: BookingFeeView, action: FeeActionKey) => void;
  onMethod: (m: PaymentMethod) => void;
  onCollectConfirm: (fee: BookingFeeView) => void;
  onCollectCancel: () => void;
  onGenerate: () => void;
};

const ACTION_LABEL: Record<FeeActionKey, string> = {
  // ZB-8: «Cobrar» es el botón del diálogo que CREA la deuda; acá se registra que pagó.
  collect: FEE_SECTION_COPY.collectConfirm,
  uncollect: BOOKING_FEE_COPY.uncollect,
  waive: BOOKING_FEE_COPY.waive,
  resend: BOOKING_FEE_COPY.resendLink,
  copy: FEE_SECTION_COPY.copyLink,
};

export function FeeSectionBody({
  data,
  now,
  busyKey,
  collecting,
  method,
  methodError,
  onAction,
  onMethod,
  onCollectConfirm,
  onCollectCancel,
  onGenerate,
}: FeeSectionBodyProps) {
  const busy = busyKey != null;
  return (
    <section data-fee-section="" aria-label={FEE_SECTION_COPY.title} style={{ ...sectionCard, display: "grid", gap: 10, fontSize: 12.5 }}>
      <h3 style={{ margin: 0, fontSize: 13, fontWeight: 700, color: "var(--navy-900)" }}>{FEE_SECTION_COPY.title}</h3>
      {data.fees.map((f) => {
        const v = feeRowView(f, now, depositRefundOf(data, f));
        const open = collecting === f.id;
        return (
          <div key={f.id} data-fee={f.id} data-fee-status={f.status} style={{ display: "grid", gap: 6 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
              <span style={{ fontWeight: 700, color: "var(--navy-900)" }}>
                {v.label} · <span className="k-mono">{v.amount}</span>
              </span>
              <span style={tag(v.tone)}>{v.status}</span>
            </div>
            <span style={{ fontSize: 12, color: "var(--navy-500)" }}>{v.concept}</span>
            {v.details.map((d) => (
              <span key={d} style={{ fontSize: 12, color: "var(--navy-700)" }}>
                {d}
              </span>
            ))}
            {v.actions.length > 0 && !open && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }} data-fee-actions="">
                {v.actions.map((a) => (
                  <Button
                    key={a}
                    type="button"
                    variant={a === "collect" ? "primary" : "ghost"}
                    size="sm"
                    className="k-tap-m"
                    data-fee-action={a}
                    disabled={busy}
                    aria-busy={busyKey === `${a}:${f.id}` || undefined}
                    aria-label={`${ACTION_LABEL[a]} · ${formatARS(a === "collect" ? f.owedCents : f.amountCents)}`}
                    onClick={() => onAction(f, a)}
                  >
                    {ACTION_LABEL[a]}
                  </Button>
                ))}
              </div>
            )}
            {open && (
              <div style={{ display: "grid", gap: 8 }} data-fee-collect={f.id}>
                <PaymentMethodPicker value={method} onChange={onMethod} disabled={busy} error={methodError} />
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  <Button type="button" size="sm" className="k-tap-m" disabled={busy} busy={busyKey === `collect:${f.id}`} onClick={() => onCollectConfirm(f)}>
                    {`${FEE_SECTION_COPY.collectConfirm} · ${formatARS(f.owedCents)}`}
                  </Button>
                  <Button type="button" variant="ghost" size="sm" className="k-tap-m" disabled={busy} onClick={onCollectCancel}>
                    {FEE_SECTION_COPY.collectCancel}
                  </Button>
                </div>
              </div>
            )}
          </div>
        );
      })}
      {data.generate && (
        <div style={{ display: "grid", gap: 6 }} data-fee-generate="">
          <span style={{ fontSize: 12, color: "var(--navy-700)" }}>{generateLineOf(data)}</span>
          <div>
            <Button type="button" variant="ghost" size="sm" className="k-tap-m" disabled={busy} aria-busy={busyKey === "generate" || undefined} onClick={onGenerate}>
              {BOOKING_FEE_COPY.generate}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

// ── Componente ──────────────────────────────────────────────────────────────────────────────────────────────────────

export type FeeSectionProps = {
  bookingId: string;
  /**
   * Cambia cuando el turno cambió (p. ej. su `updatedAt`): se vuelve a leer la sección (un cierre con «Cobrar» o una
   * reactivación desde el mismo drawer crean o perdonan el cargo en el server).
   */
  version?: string | number;
  /** Después de cada acción OK (el server ya emitió el realtime del turno). */
  onChanged?: () => void;
};

type Loaded = { status: "loading" } | { status: "hidden" } | { status: "error"; error: string } | { status: "ready"; data: BookingFeesData };

export function FeeSection({ bookingId, version, onChanged }: FeeSectionProps) {
  const toast = useToast();
  const confirm = useConfirm();
  const save = useSaveAction();
  const [state, setState] = useState<Loaded>({ status: "loading" });
  const [reload, setReload] = useState(0);
  const [collecting, setCollecting] = useState<string | null>(null);
  const [method, setMethod] = useState<PaymentMethod | null>(null);
  const [methodError, setMethodError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const live = useRef({ onChanged });
  live.current = { onChanged };

  useEffect(() => {
    let alive = true;
    getBookingFees(bookingId)
      .then((r) => {
        if (!alive) return;
        if (r.ok) setState(feeSectionHasContent(r.data) ? { status: "ready", data: r.data } : { status: "hidden" });
        // Sin permiso sobre el turno (el server decide): la sección no se muestra.
        else if (r.code === "forbidden" || r.code === "notFound") setState({ status: "hidden" });
        else setState({ status: "error", error: r.error });
      })
      .catch(() => alive && setState({ status: "error", error: NETWORK_ERROR }));
    return () => {
      alive = false;
    };
  }, [bookingId, version, reload]);

  const after = useCallback(() => {
    setReload((n) => n + 1);
    live.current.onChanged?.();
  }, []);

  /** Corre una acción del cargo con su toast. `stale` / `notPending` → se relee la sección. */
  const runAction = useCallback(
    async (
      key: string,
      kind: keyof typeof FEE_SECTION_COPY.done,
      fn: () => Promise<{ ok: true; data: unknown } | { ok: false; error: string; code?: string }>
    ): Promise<{ ok: true; data: unknown } | { ok: false; code?: string; quote?: FeeGenerateQuote } | null> => {
      setBusyKey(key);
      try {
        let raw: { ok: true; data: unknown } | { ok: false; error: string; code?: string; quote?: FeeGenerateQuote } | null = null;
        const out = await save.run(
          async () => {
            raw = await fn();
            return raw;
          },
          { key, errorTo: "none" }
        );
        if (out.kind === "ok") {
          toast.success(FEE_SECTION_COPY.done[kind]);
          after();
          return { ok: true, data: out.data };
        }
        if (out.kind === "skipped" || out.kind === "cancelled") return null;
        const r = raw as { ok: false; error: string; code?: string; quote?: FeeGenerateQuote } | null;
        if (r?.code === "quoteChanged") return { ok: false, code: r.code, quote: r.quote };
        toast.error(FEE_SECTION_COPY.failed[kind], { description: out.error });
        if (r?.code === "stale" || r?.code === "notPending" || r?.code === "alreadyWaived" || r?.code === "notFound") setReload((n) => n + 1);
        return { ok: false, code: r?.code };
      } finally {
        setBusyKey(null);
      }
    },
    [save, toast, after]
  );

  if (state.status === "hidden") return null;
  if (state.status === "loading") {
    return (
      <p role="status" style={{ margin: 0, fontSize: 12, color: "var(--navy-500)" }}>
        {FEE_SECTION_COPY.loading}
      </p>
    );
  }
  if (state.status === "error") {
    return (
      <p role="alert" style={{ margin: 0, fontSize: 12, color: "var(--danger-fg)" }}>
        {state.error}
      </p>
    );
  }
  const data = state.data;

  const onAction = async (f: BookingFeeView, a: FeeActionKey) => {
    if (busyKey) return;
    const amount = formatARS(f.amountCents);
    if (a === "copy") {
      if (!f.link?.url) return;
      try {
        await navigator.clipboard.writeText(f.link.url);
        toast.success(FEE_SECTION_COPY.linkCopied);
      } catch {
        toast.error(FEE_SECTION_COPY.linkCopyFailed, { description: f.link.url });
      }
      return;
    }
    if (a === "collect") {
      setMethod(null);
      setMethodError(null);
      setCollecting(f.id);
      return;
    }
    if (a === "uncollect") {
      // El confirm va ANTES de `save.run` (nunca adentro de la transition).
      if (!(await confirm(FEE_SECTION_COPY.uncollectConfirm(amount)))) return;
      await runAction(`uncollect:${f.id}`, "uncollect", () => uncollectBookingFee({ feeId: f.id, expectedUpdatedAt: f.updatedAt }));
      return;
    }
    if (a === "waive") {
      if (!(await confirm(FEE_SECTION_COPY.waiveConfirm(amount, f.depositAppliedCents > 0)))) return;
      await runAction(`waive:${f.id}`, "waive", () => waiveBookingFee({ feeId: f.id, expectedUpdatedAt: f.updatedAt }));
      return;
    }
    // Reenviar: un uuid por toque (clave `fee:<id>:<uuid>`); el server reemplaza el vencido.
    await runAction(`resend:${f.id}`, "resend", () => resendBookingFeeLink({ feeId: f.id, idempotencyKey: crypto.randomUUID() }));
  };

  const onCollectConfirm = async (f: BookingFeeView) => {
    if (busyKey) return;
    if (!method) {
      setMethodError(FEE_SECTION_COPY.pickMethod);
      return;
    }
    const m = method;
    const r = await runAction(`collect:${f.id}`, "collect", () => collectBookingFee({ feeId: f.id, method: m, expectedUpdatedAt: f.updatedAt }));
    if (r?.ok) {
      rememberPaymentMethod(m);
      setCollecting(null);
    }
  };

  const onGenerate = async () => {
    if (busyKey || !data.generate) return;
    // Un uuid por APERTURA del diálogo: reintentar la misma pregunta es un replay, no un segundo cargo.
    const idempotencyKey = crypto.randomUUID();
    let quote: FeeGenerateQuote = data.generate;
    // Si la multa cambió mientras se preguntaba, se vuelve a preguntar con la nueva (C-AUS3), a lo sumo 3 veces.
    for (let i = 0; i < 3; i++) {
      if (!(await confirm(generatePromptOf(quote, data.copagoCollected)))) return;
      const q = quote;
      const r = await runAction("generate", "generate", () => generateBookingFee({ bookingId, quoteCents: q.quoteCents, idempotencyKey }));
      if (!r || r.ok || r.code !== "quoteChanged" || !r.quote) {
        if (r && !r.ok && r.code !== "quoteChanged") setReload((n) => n + 1);
        return;
      }
      quote = r.quote;
    }
    setReload((n) => n + 1);
  };

  return (
    <FeeSectionBody
      data={data}
      busyKey={busyKey}
      collecting={collecting}
      method={method}
      methodError={methodError}
      onAction={(f, a) => void onAction(f, a)}
      onMethod={(m) => {
        setMethod(m);
        setMethodError(null);
      }}
      onCollectConfirm={(f) => void onCollectConfirm(f)}
      onCollectCancel={() => setCollecting(null)}
      onGenerate={() => void onGenerate()}
    />
  );
}

export default FeeSection;
