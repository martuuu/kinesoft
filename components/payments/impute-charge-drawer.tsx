"use client";

/**
 * [CF5-UIM] Drawer «Imputar el pago a otro turno» (CF5, `cf5-design-mon.md` §3.1; D-CF5-2..6, decisión de Martin del
 * 10-nov: imputación exacta **y parcial**, siempre al **mismo profesional**).
 *
 * Para qué: un pago de Mercado Pago que quedó sin turno vivo (llegó fuera de término, el turno se canceló o fue ausente,
 * o un link de pago sin turno) se asigna a un turno impago del mismo paciente y profesional, en vez de reintegrarlo y
 * cobrar de nuevo.
 *
 * - **La lista** sale de `listImputationTargets` (el server ya filtra paciente, profesional, turnos CONFIRMED/COMPLETED
 *   impagos sin pago en proceso y arma `fit`/`afterCents` con la MISMA regla que la action, `imputationFit`). Se ordena
 *   exacto primero (lo más probable: el turno que el paciente quería pagar), después los parciales y al final los
 *   excedidos, que se ven DESHABILITADOS con «El pago supera lo que falta ($X)»: esconderlos dejaba a la Secretaría
 *   sin entender por qué no aparecía el turno (D-CF5-2: el excedente no se imputa, se reintegra).
 * - **Confirmación** con `useConfirm` (`IMPUTE_COPY.confirmBody`, que termina en «No se puede deshacer», D-CF5-5).
 * - **Optimistic lock**: se manda el `updatedAt` del turno elegido. Si cambió (`stale`), el error dice «Ese turno cambió.
 *   Recargamos la lista.» y la lista se vuelve a pedir (el turno puede haberse cobrado a mano mientras tanto).
 * - **Vacío**: `IMPUTE_COPY.empty` y la salida natural, reintegrar (si el viewer puede, el botón; si no, el texto).
 * - **Guardado** con `useSaveAction` (diseño UX §1a/§1d): «Imputando…» al instante, sin doble clic, el error inline en
 *   el drawer (queda abierto) y, al imputar, toast `IMPUTE_COPY.done` y se cierra. Elegir un turno y cerrar sin
 *   imputar pide confirmación (dirty-guard del Drawer, AGENTS §5).
 *
 * Costo: baja por `next/dynamic` desde cada superficie (sección de plata del turno, Facturación, /cobros): es un chunk
 * solo, recién al tocar «Imputar a un turno» (`/pacientes/[id]` está en ~178,5 de 180 kB).
 */
import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { Button } from "@/components/ui/button";
import { useConfirm, type ConfirmOptions } from "@/components/ui/confirm-dialog";
import { DRAWER_FOOTER_ATTR, Drawer } from "@/components/ui/drawer";
import { useSaveAction, type SaveOptions, type SaveOutcome, type Saveable } from "@/hooks/use-save-action";
import { formatARS } from "@/lib/format";
import { imputeOnlineCharge, listImputationTargets } from "@/lib/online-charge-actions";
import type {
  ImputationTargetView,
  ImputationTargetsView,
  ImputeActionResult,
  ImputeOnlineChargeInput,
  ImputeOnlineChargeResult,
} from "@/lib/online-charge-actions-types";
import { IMPUTE_COPY } from "@/lib/online-payments-copy";

/** Textos de la pantalla que no están en `IMPUTE_COPY` (ese es el contrato de K). */
export const IMPUTE_DRAWER_COPY = {
  loading: "Buscando turnos impagos…",
  loadFailed: "No pudimos traer los turnos. Revisá la conexión y reintentá.",
  retry: "Reintentar",
  listLabel: "Turnos impagos",
  owes: (amount: string) => `Falta cobrar ${amount}`,
  deposit: (amount: string) => `ya tiene seña de ${amount}`,
  inPlan: "Del plan",
  // CF5-ZF2 (ZB-12): «Realizado», como el resto de la app (toast de estado, KPI «Realizadas»); decía «Atendido».
  status: { CONFIRMED: "Confirmado", COMPLETED: "Realizado" } as const,
  paidOn: (when: string) => `Acreditado el ${when}`,
  truncated: "Te mostramos los 30 turnos más cercanos.",
  emptyHint: "Si el pago no corresponde a ningún turno de este profesional, reintegralo.",
  // CF5-ZF2 (ZB-12): sin «Reintegrar» (Secretaría, o la cuenta es de otro) el «reintegralo» era una orden que esa persona
  // no puede cumplir. Dice quién lo hace y dónde.
  emptyHintNoRefund:
    "Si el pago no corresponde a ningún turno de este profesional, hay que reintegrarlo: lo hace quien tiene la cuenta de Mercado Pago, desde Cobros.",
  refundInstead: "Reintegrar",
  cancel: "Cancelar",
  busy: "Imputando…",
  dirty: "Elegiste un turno pero todavía no imputaste el pago. ¿Cerrar igual?",
} as const;

const FIT_ORDER: Record<ImputationTargetView["fit"], number> = { exact: 0, partial: 1, excess: 2 };

/** Exacto primero, después parcial, al final los excedidos (estable: dentro de cada grupo, el orden del server). */
export function sortImputationTargets(targets: readonly ImputationTargetView[]): ImputationTargetView[] {
  return targets
    .map((t, i) => ({ t, i }))
    .sort((a, b) => FIT_ORDER[a.t.fit] - FIT_ORDER[b.t.fit] || a.i - b.i)
    .map((x) => x.t);
}

/** «Lo cubre entero» / «Queda $X por cobrar» / «El pago supera lo que falta ($X)». */
export function imputationFitLabel(t: Pick<ImputationTargetView, "fit" | "afterCents" | "remainingCents">): string {
  if (t.fit === "exact") return IMPUTE_COPY.fitExact;
  if (t.fit === "partial") return IMPUTE_COPY.fitPartial(formatARS(t.afterCents));
  return IMPUTE_COPY.fitExcess(formatARS(t.remainingCents));
}

/** La confirmación (pura, para el test): `IMPUTE_COPY.confirmBody` termina en «No se puede deshacer». */
export function imputeConfirmOptions(amountCents: number, t: Pick<ImputationTargetView, "fit" | "afterCents" | "whenLabel">): ConfirmOptions {
  return {
    title: IMPUTE_COPY.confirmTitle,
    message: IMPUTE_COPY.confirmBody(formatARS(amountCents), t.whenLabel, t.fit === "partial" ? formatARS(t.afterCents) : null),
    confirmLabel: IMPUTE_COPY.confirmLabel,
  };
}

/** Qué hace el drawer después de intentar imputar. */
export type ImputeSubmitNext =
  | { next: "close"; result: ImputeOnlineChargeResult }
  /** El turno cambió (optimistic lock): se vuelve a pedir la lista (el error ya quedó inline). */
  | { next: "reload" }
  /** Canceló la confirmación, no corresponde o el server rechazó por otra cosa (el error ya quedó inline). */
  | { next: "stay" };

/**
 * El «Imputar» entero, sin React (exportado para el test: vitest no corre transitions ni clics). `run` es el de
 * `useSaveAction`; `impute`, la action. Confirmación ANTES del `run` (adentro, el botón diría «Imputando…» con el
 * diálogo abierto). El `stale` no sobrevive al `SaveOutcome` (solo trae el texto): se anota al volver la action.
 */
export async function submitImputation(o: {
  chargeId: string;
  amountCents: number;
  target: ImputationTargetView | null;
  confirm: (opts: ConfirmOptions) => Promise<boolean>;
  run: (fn: () => Promise<Saveable<ImputeOnlineChargeResult> | null>, opts: SaveOptions<ImputeOnlineChargeResult>) => Promise<SaveOutcome<ImputeOnlineChargeResult>>;
  impute: (input: ImputeOnlineChargeInput) => Promise<ImputeActionResult>;
}): Promise<ImputeSubmitNext> {
  const t = o.target;
  if (!t || t.fit === "excess") return { next: "stay" };
  if (!(await o.confirm(imputeConfirmOptions(o.amountCents, t)))) return { next: "stay" };
  const flag = { stale: false };
  const out = await o.run(
    async () => {
      const r = await o.impute({ chargeId: o.chargeId, targetBookingId: t.bookingId, expectedTargetUpdatedAt: t.updatedAt });
      if (!r.ok && "stale" in r && r.stale) flag.stale = true;
      return r;
    },
    { key: "impute", success: () => IMPUTE_COPY.done(t.whenLabel) }
  );
  if (out.kind === "ok") return { next: "close", result: out.data };
  return flag.stale ? { next: "reload" } : { next: "stay" };
}

export type ImputeTargetsState =
  | { status: "loading" }
  | { status: "error"; error: string }
  | { status: "ready"; view: ImputationTargetsView };

const noteStyle: CSSProperties = { margin: 0, fontSize: 13, color: "var(--navy-500)" };

const optionStyle = (on: boolean, disabled: boolean): CSSProperties => ({
  display: "flex",
  alignItems: "flex-start",
  gap: 10,
  minHeight: 44,
  padding: "10px 14px",
  borderRadius: 12,
  border: `1px solid ${on ? "var(--sky-700)" : "rgba(15, 30, 51, 0.14)"}`,
  background: on ? "var(--sky-50, rgba(31, 79, 190, 0.06))" : "var(--card-bg)",
  color: "var(--navy-900)",
  cursor: disabled ? "not-allowed" : "pointer",
  opacity: disabled ? 0.6 : 1,
});

export type ImputeChargeBodyProps = {
  state: ImputeTargetsState;
  selectedId: string | null;
  onSelect: (bookingId: string) => void;
  /** Error de la última imputación (inline: el drawer queda abierto). */
  error: string | null;
  busy: boolean;
  onRetry: () => void;
  /** Sin turnos: ofrecer reintegrar (null = el viewer no puede: solo el texto). */
  onRefundInstead: (() => void) | null;
};

/** Lo que se ve, sin estado ni red (exportado para el render test: los efectos no corren en el render de servidor). */
export function ImputeChargeBody({ state, selectedId, onSelect, error, busy, onRetry, onRefundInstead }: ImputeChargeBodyProps) {
  const uid = useId();
  if (state.status === "loading") {
    return (
      <p role="status" style={noteStyle} data-impute="loading">
        {IMPUTE_DRAWER_COPY.loading}
      </p>
    );
  }
  if (state.status === "error") {
    return (
      <div style={{ display: "grid", gap: 10, justifyItems: "start" }}>
        <p className="k-alert" role="alert" style={{ margin: 0 }} data-impute="load-error">
          {state.error}
        </p>
        <Button type="button" variant="ghost" size="sm" onClick={onRetry}>
          {IMPUTE_DRAWER_COPY.retry}
        </Button>
      </div>
    );
  }
  const { charge, truncated } = state.view;
  const targets = sortImputationTargets(state.view.targets);
  return (
    <div style={{ display: "grid", gap: 16 }} data-impute="ready">
      <div style={{ display: "grid", gap: 4 }}>
        <p style={{ margin: 0, fontSize: 14, color: "var(--navy-900)", fontWeight: 600 }} data-impute="lead">
          {IMPUTE_COPY.lead(formatARS(charge.amountCents), charge.practitionerName ?? "el profesional")}
        </p>
        <p style={noteStyle}>
          {[charge.sourceLabel, charge.approvedAtLabel ? IMPUTE_DRAWER_COPY.paidOn(charge.approvedAtLabel) : null].filter(Boolean).join(" · ")}
        </p>
      </div>

      {targets.length === 0 ? (
        <div style={{ display: "grid", gap: 10, justifyItems: "start" }} data-impute="empty">
          <p style={{ ...noteStyle, color: "var(--navy-700)" }}>{IMPUTE_COPY.empty}</p>
          <p style={noteStyle}>{onRefundInstead ? IMPUTE_DRAWER_COPY.emptyHint : IMPUTE_DRAWER_COPY.emptyHintNoRefund}</p>
          {onRefundInstead && (
            <Button type="button" variant="ghost" size="sm" onClick={onRefundInstead} data-impute="refund-instead">
              {IMPUTE_DRAWER_COPY.refundInstead}
            </Button>
          )}
        </div>
      ) : (
        <fieldset style={{ margin: 0, padding: 0, border: 0, minWidth: 0, display: "grid", gap: 8 }} disabled={busy}>
          <legend className="k-label" style={{ padding: 0, marginBottom: 8 }}>
            {IMPUTE_DRAWER_COPY.listLabel}
          </legend>
          {targets.map((t) => {
            const excess = t.fit === "excess";
            const on = selectedId === t.bookingId;
            const fitId = `${uid}-${t.bookingId}-fit`;
            return (
              <label key={t.bookingId} style={optionStyle(on, excess)} data-target={t.bookingId} data-fit={t.fit}>
                <input
                  type="radio"
                  name={`${uid}-target`}
                  value={t.bookingId}
                  checked={on}
                  disabled={excess}
                  aria-describedby={fitId}
                  onChange={() => onSelect(t.bookingId)}
                  style={{ width: 18, height: 18, margin: "2px 0 0", accentColor: "var(--sky-700)", flexShrink: 0 }}
                />
                <span style={{ display: "grid", gap: 2, minWidth: 0, flex: 1 }}>
                  <span style={{ fontSize: 14, fontWeight: 600 }}>
                    {t.whenLabel} · {t.serviceName}
                  </span>
                  <span style={{ fontSize: 12, color: "var(--navy-500)" }}>
                    {[
                      IMPUTE_DRAWER_COPY.status[t.status],
                      t.inPlan ? IMPUTE_DRAWER_COPY.inPlan : null,
                      IMPUTE_DRAWER_COPY.owes(formatARS(t.remainingCents)) +
                        (t.depositCents > 0 ? ` (${IMPUTE_DRAWER_COPY.deposit(formatARS(t.depositCents))})` : ""),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  <span
                    id={fitId}
                    style={{ fontSize: 12, fontWeight: 700, color: excess ? "var(--danger-fg)" : t.fit === "exact" ? "var(--success-fg)" : "var(--navy-700)" }}
                  >
                    {imputationFitLabel(t)}
                  </span>
                </span>
              </label>
            );
          })}
          {truncated && <p style={noteStyle}>{IMPUTE_DRAWER_COPY.truncated}</p>}
        </fieldset>
      )}

      <div aria-live="polite">
        {error && (
          <p className="k-alert" role="alert" style={{ margin: 0 }} data-impute="error">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

export type ImputeChargeDrawerProps = {
  /** null = cerrado. Una instancia por apertura (el caller la monta recién al tocar «Imputar a un turno»). */
  chargeId: string | null;
  onClose: () => void;
  /** Se imputó: el caller pinta el valor nuevo (parche o relectura, diseño UX §1d). */
  onImputed?: (r: ImputeOnlineChargeResult, target: ImputationTargetView) => void;
  /** Sin turnos para imputar: reintegrar en su lugar (null/omitido = el viewer no reintegra este cobro). */
  onRefundInstead?: (() => void) | null;
};

export function ImputeChargeDrawer({ chargeId, onClose, onImputed, onRefundInstead }: ImputeChargeDrawerProps) {
  const confirm = useConfirm();
  const save = useSaveAction({ errorTo: "inline" });
  const [state, setState] = useState<ImputeTargetsState>({ status: "loading" });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const onImputedRef = useRef(onImputed);
  onImputedRef.current = onImputed;

  useEffect(() => {
    if (!chargeId) return;
    let alive = true;
    setState({ status: "loading" });
    listImputationTargets({ chargeId })
      .then((r) => alive && setState(r.ok ? { status: "ready", view: r.data } : { status: "error", error: r.error }))
      .catch(() => alive && setState({ status: "error", error: IMPUTE_DRAWER_COPY.loadFailed }));
    return () => {
      alive = false;
    };
  }, [chargeId, reload]);

  const view = state.status === "ready" ? state.view : null;
  const target = view?.targets.find((t) => t.bookingId === selectedId) ?? null;
  const canSubmit = Boolean(view && target && target.fit !== "excess");

  async function submit() {
    if (!view || !target || save.busy) return;
    const res = await submitImputation({
      chargeId: view.charge.id,
      amountCents: view.charge.amountCents,
      target,
      confirm,
      run: save.run,
      impute: imputeOnlineCharge,
    });
    if (res.next === "close") {
      onImputedRef.current?.(res.result, target);
      onClose();
    } else if (res.next === "reload") {
      // «Ese turno cambió. Recargamos la lista.» queda visible (inline) mientras llega la lista nueva.
      setSelectedId(null);
      setReload((n) => n + 1);
    }
  }

  const busy = save.isBusy("impute");
  return (
    <Drawer
      open={chargeId != null}
      onClose={onClose}
      title={IMPUTE_COPY.title}
      dirty={selectedId != null && !busy}
      dirtyMessage={IMPUTE_DRAWER_COPY.dirty}
    >
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          // Enter no respeta `aria-disabled` (diseño UX §1b): el submit chequea igual.
          if (!save.busy && canSubmit) void submit();
        }}
        style={{ display: "grid", gap: 18 }}
        data-testid="impute-charge-form"
      >
        <ImputeChargeBody
          state={state}
          selectedId={selectedId}
          onSelect={(id) => {
            setSelectedId(id);
            save.clearError();
          }}
          error={save.error}
          busy={save.busy}
          onRetry={() => setReload((n) => n + 1)}
          onRefundInstead={
            onRefundInstead
              ? () => {
                  onClose();
                  onRefundInstead();
                }
              : null
          }
        />
        <div
          {...{ [DRAWER_FOOTER_ATTR]: "" }}
          style={{ position: "sticky", bottom: 0, display: "flex", justifyContent: "flex-end", gap: 8, paddingTop: 12, background: "var(--card-bg)" }}
        >
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            {IMPUTE_DRAWER_COPY.cancel}
          </Button>
          <Button type="submit" disabled={!canSubmit} busy={busy} busyText={IMPUTE_DRAWER_COPY.busy} data-impute="submit">
            {IMPUTE_COPY.confirmLabel}
          </Button>
        </div>
      </form>
    </Drawer>
  );
}
