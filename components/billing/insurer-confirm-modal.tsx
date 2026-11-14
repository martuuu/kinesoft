"use client";

/**
 * BC3 · 4B de F2 (C-4B, D-4B-3/4/5; ADR-048) · modal «Confirmar pago de la obra social» con CUÁNTO pagó.
 *
 * Lo abren la fila Copago del drawer (`billing-rows.tsx`, AUS-4BU) y Facturación del paciente (`facturacion-view.tsx`,
 * AUS-U4), los dos con `next/dynamic` al primer toque: este módulo trae `MoneyInput` y el `import()` de las actions.
 *
 * - Al abrir, `getInsurerPaidProposal` (solo lectura, `billing.manage`): arancel vigente, la marca de 4B y el sugerido
 *   (P4 = arancel + copago que tomó la OS). El campo arranca con el sugerido; si falla, el motivo queda en el modal.
 * - Por cada monto, `insurerDifferenceOffer` (la MISMA función que recalcula el server): si pagó menos y se puede,
 *   el tilde «Cobrar la diferencia al paciente ($D)» arranca tildado (D-4B-3, §H-9) y se puede destildar.
 * - Escritura con `useSaveAction` (`errorTo: "none"`: el copy depende del código), una `idempotencyKey` por apertura
 *   (`createPayerKeySlot`) y el `updatedAt` de la fila (lock optimista). Sin `useConfirm`: no es destructivo
 *   (desconfirmar limpia lo escrito, D-4B-6).
 * - `stale` → `onStale` (o toast) y cierra; `differenceChanged` → recarga la propuesta y lo dice; `alreadyConfirmed` y los
 *   bloqueos → el motivo en el modal; el resto → toast con el error del server y el modal queda abierto.
 * - Copy en voseo de `INSURER_PAID_COPY`, sin servicio, profesional ni diagnóstico.
 */
import { useEffect, useRef, useState } from "react";
import { Modal, ModalActions } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { MoneyInput } from "@/components/ui/money-input";
import { useToast } from "@/components/ui/toast";
import { useSaveAction } from "@/hooks/use-save-action";
import { formatARS } from "@/lib/format";
import { isStaleError } from "@/lib/reception-view-state";
import {
  INSURER_PAID_COPY,
  INSURER_PAID_POLICY,
  insurerDifferenceOffer,
  insurerPendingDifferenceTrim,
  type InsurerPaidErrorCode,
  type InsurerPaidInput,
  type InsurerPaidOk,
  type InsurerPaidProposal,
} from "@/lib/booking-insurer-paid-logic";
import type {
  getInsurerPaidProposal as ProposalAction,
  setBookingInsurerPaidAmount as SetPaidAction,
} from "@/lib/booking-insurer-defer";
import { createPayerKeySlot } from "@/components/agenda/booking-drawer/copago-payer";
import styles from "@/components/agenda/booking-drawer/collect-modal.module.css";

/**
 * Las actions de 4B se cargan al usarlas (`import()` dinámico, molde de `collect-form.tsx`): los render tests que montan
 * el drawer o Facturación no mockean `lib/booking-insurer-defer` y el import estático arrastraba `lib/session`. El
 * guard HD-1 (`server-surface-guard`) cuenta el `import()` como llamador.
 */
export const loadInsurerPaidProposal = async (...args: Parameters<typeof ProposalAction>) =>
  (await import("@/lib/booking-insurer-defer")).getInsurerPaidProposal(...args);
export const submitInsurerPaidAmount = async (...args: Parameters<typeof SetPaidAction>) =>
  (await import("@/lib/booking-insurer-defer")).setBookingInsurerPaidAmount(...args);

/** Lo que el modal necesita de la fila: el turno y la versión que se ve. */
export type InsurerConfirmTarget = { id: string; updatedAt: string | Date };

/**
 * Los argumentos EXACTOS de `setBookingInsurerPaidAmount`: id, input, `expectedUpdatedAt` en ISO (Facturación trae
 * Date) y la clave de la apertura. Puro para que el test fije la firma.
 */
export function insurerConfirmArgs(
  target: InsurerConfirmTarget,
  input: InsurerPaidInput,
  idempotencyKey: string
): [string, InsurerPaidInput, string, string] {
  return [target.id, input, new Date(target.updatedAt).toISOString(), idempotencyKey];
}

/** Lo que pinta el cuerpo para un monto (y lo que se manda). Puro, para el test. */
export type InsurerConfirmView = {
  expectedCents: number;
  differenceCents: number;
  /** El tilde «Cobrar la diferencia al paciente ($D)». */
  offer: boolean;
  /** Estado efectivo del tilde (null del usuario = el default de la política). */
  checked: boolean;
  /** «La OS pagó $D menos. La diferencia se cobra por fuera.» cuando no se puede ofrecer el tilde. */
  outsideNote: string | null;
  /** Lo que se manda; null = monto vacío o inválido (no se manda). */
  input: InsurerPaidInput | null;
  /**
   * ZA-2: sin tilde, el paciente ya debía una diferencia (confirmación anterior desconfirmada o D-4B-9) y el server la
   * recorta contra lo que pagó la OS ahora: «El copago pendiente del paciente pasa a $Y». null = no cambia.
   */
  trimNote: string | null;
};

/**
 * - Monto null/negativo/decimal → `input: null`.
 * - Diferencia < mínimo (`noDifference`) → ni tilde ni nota (un redondeo no vuelve el turno a «Por cobrar»).
 * - Sin tilde posible y diferencia ≥ mínimo → la nota «se cobra por fuera».
 * - `userChecked` null = el usuario no tocó el tilde: vale `offer.checked` (D-4B-3).
 */
export function insurerConfirmView(proposal: InsurerPaidProposal, paidCents: number | null, userChecked: boolean | null): InsurerConfirmView {
  const valid = paidCents != null && Number.isInteger(paidCents) && paidCents >= 0;
  const o = insurerDifferenceOffer(proposal, valid ? paidCents : proposal.expectedCents);
  const checked = o.offer && (userChecked ?? o.checked);
  const outsideNote =
    valid && !o.offer && o.block !== "noDifference" && o.differenceCents >= INSURER_PAID_POLICY.minDifferenceCents
      ? INSURER_PAID_COPY.differenceOutside(o.differenceCents)
      : null;
  const trim = valid && !checked ? insurerPendingDifferenceTrim(proposal, paidCents) : null;
  return {
    expectedCents: o.expectedCents,
    differenceCents: valid ? o.differenceCents : 0,
    offer: valid && o.offer,
    checked: valid && checked,
    outsideNote,
    input: valid ? { paidCents, collectDifferenceCents: checked ? o.differenceCents : null } : null,
    trimNote: trim != null ? INSURER_PAID_COPY.pendingDifferenceTrim(trim) : null,
  };
}

/** Qué hace el modal con un rechazo del server, por código. Puro, para el test. */
export function insurerConfirmErrorRoute(code: InsurerPaidErrorCode | null, error: string): "stale" | "reload" | "inline" | "toast" {
  if (code === "stale" || (code == null && isStaleError(error))) return "stale";
  if (code === "differenceChanged") return "reload";
  if (code === "alreadyConfirmed" || code === "noPatient" || code === "notMarked" || code === "tooLarge" || code === "noDifference") {
    return "inline";
  }
  return "toast";
}

/** El toast de éxito: con diferencia cobrada al paciente, la dice. */
export function insurerConfirmDoneCopy(r: Pick<InsurerPaidOk, "differenceCents">): string {
  return r.differenceCents > 0 ? INSURER_PAID_COPY.doneWithDifference(r.differenceCents) : INSURER_PAID_COPY.done;
}

/**
 * Cuerpo del modal (exportado para el render test: el `Modal` monta por portal recién hidratado y en el render de
 * servidor no pinta nada). `ModalActions` apila los botones a 44 px bajo 640 px; el tilde es un `label` de 44 px.
 */
export function InsurerConfirmForm({
  proposal,
  loading,
  loadError,
  amountCents,
  onAmount,
  userChecked,
  onChecked,
  notice,
  saving,
  onCancel,
  onConfirm,
}: {
  /** null = todavía no llegó (o falló: `loadError`). */
  proposal: InsurerPaidProposal | null;
  loading: boolean;
  loadError: string | null;
  amountCents: number | null;
  onAmount: (c: number | null) => void;
  userChecked: boolean | null;
  onChecked: (v: boolean) => void;
  /** Motivo de un rechazo que se muestra en el modal (`alreadyConfirmed`, `differenceChanged`…). */
  notice: string | null;
  saving: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const [invalid, setInvalid] = useState(false);
  const blocked = proposal?.alreadyConfirmed ? INSURER_PAID_COPY.blocks.alreadyConfirmed : null;
  const view = proposal && !blocked ? insurerConfirmView(proposal, amountCents, userChecked) : null;
  // ZB-23: con copago que tomó la OS, el total esperado adelante («Esperado $X: arancel … + copago …»).
  const hint = proposal
    ? INSURER_PAID_COPY.suggestedHint(
        formatARS(proposal.feeCents),
        proposal.copagoInsurerCents != null && proposal.copagoInsurerCents > 0 ? formatARS(proposal.copagoInsurerCents) : null,
        formatARS(proposal.expectedCents)
      )
    : undefined;
  const reason = loadError ?? blocked;
  const canSend = !!view?.input && !invalid && !loading && !saving && !reason;
  return (
    <div style={{ display: "grid", gap: 16 }} data-testid="insurer-confirm-form">
      {reason ? (
        <p className={styles.blocked} role="note" data-testid="insurer-confirm-blocked">
          {reason}
        </p>
      ) : (
        <>
          <MoneyInput
            label={INSURER_PAID_COPY.amountLabel}
            value={amountCents}
            onChange={onAmount}
            onInvalidChange={setInvalid}
            disabled={saving || loading}
            placeholder={loading ? "Buscando el arancel…" : "0"}
            hint={hint}
          />
          {view?.offer && (
            <label
              data-testid="insurer-confirm-difference"
              style={{ display: "flex", alignItems: "center", gap: 10, minHeight: 44, fontSize: 14, fontWeight: 600, color: "var(--navy-900)", cursor: "pointer" }}
            >
              <input
                type="checkbox"
                checked={view.checked}
                disabled={saving}
                onChange={(e) => onChecked(e.currentTarget.checked)}
                style={{ width: 20, height: 20, accentColor: "var(--sky-700)", flex: "none" }}
              />
              {INSURER_PAID_COPY.collectDifference(view.differenceCents)}
            </label>
          )}
          {view?.outsideNote && (
            <p className={styles.note} data-testid="insurer-confirm-outside">
              {view.outsideNote}
            </p>
          )}
          {view?.trimNote && (
            <p className={styles.note} data-testid="insurer-confirm-trim">
              {view.trimNote}
            </p>
          )}
        </>
      )}
      {notice && !reason && (
        <p className={styles.blocked} role="alert" data-testid="insurer-confirm-notice">
          {notice}
        </p>
      )}
      <ModalActions>
        <Button type="button" variant="ghost" onClick={onCancel} disabled={saving}>
          {reason ? "Cerrar" : "Cancelar"}
        </Button>
        {!reason && (
          <Button type="button" variant="primary" onClick={onConfirm} disabled={!canSend} busy={saving} busyText="Guardando…">
            {INSURER_PAID_COPY.confirm}
          </Button>
        )}
      </ModalActions>
    </div>
  );
}

/** Ver la cabecera del módulo. El contrato para AUS-U4 está en `wip-20/bc3-handoffs.md` «AUS-4BU (W3) → AUS-U4». */
export function InsurerConfirmModal({
  target,
  description,
  onClose,
  onSaved,
  onStale,
}: {
  /** null = cerrado (el Modal queda montado para la animación de salida). */
  target: InsurerConfirmTarget | null;
  description?: string;
  onClose: () => void;
  /** Quien lo monta parchea su fila con `withInsurerPaid(row, r)`. */
  onSaved: (r: InsurerPaidOk) => void;
  onStale?: () => void;
}) {
  const toast = useToast();
  const save = useSaveAction();
  const [proposal, setProposal] = useState<InsurerPaidProposal | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [amount, setAmount] = useState<number | null>(null);
  const [userChecked, setUserChecked] = useState<boolean | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const slot = useRef(createPayerKeySlot()).current;
  const openId = target?.id ?? null;

  // Otra apertura = otra clave y el formulario vacío. Un `differenceChanged` recarga la propuesta con la MISMA clave
  // (el server no escribió nada) y el monto que ya tipeó la persona.
  useEffect(() => {
    slot.reset();
    setAmount(null);
    setUserChecked(null);
    setNotice(null);
  }, [openId, slot]);

  useEffect(() => {
    setProposal(null);
    setLoadError(null);
    if (!openId) return;
    let live = true;
    setLoading(true);
    loadInsurerPaidProposal(openId)
      .then((r) => {
        if (!live) return;
        if (r.ok) {
          setProposal(r.data);
          setAmount((cur) => cur ?? r.data.expectedCents);
        } else setLoadError(r.error);
      })
      .catch(() => {
        if (live) setLoadError(INSURER_PAID_COPY.failed + ". Revisá la conexión y probá de nuevo.");
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [openId, reloadTick]);

  const close = () => {
    if (!save.busy) onClose();
  };

  async function confirm() {
    if (!target || !proposal || save.busy) return;
    const view = insurerConfirmView(proposal, amount, userChecked);
    if (!view.input) {
      setNotice(INSURER_PAID_COPY.amountInvalid);
      return;
    }
    const input = view.input;
    setNotice(null);
    // En un objeto y no en un `let`: TS no ve la asignación adentro del callback (molde de `collect-form.tsx`).
    const seen: { code: InsurerPaidErrorCode | null } = { code: null };
    const out = await save.run(
      async () => {
        const r = await submitInsurerPaidAmount(...insurerConfirmArgs(target, input, slot.keyFor(target.id)));
        if (!r.ok) seen.code = r.code;
        return r;
      },
      { key: "insurer-paid", errorTo: "none" }
    );
    if (out.kind === "ok") {
      toast.success(insurerConfirmDoneCopy(out.data));
      onSaved(out.data);
      onClose();
      return;
    }
    if (out.kind !== "rejected" && out.kind !== "thrown") return;
    const route = out.kind === "thrown" ? "toast" : insurerConfirmErrorRoute(seen.code, out.error);
    if (route === "stale") {
      if (onStale) onStale();
      else toast.warning("El turno cambió en otra sesión", { description: "Cerrá el turno y abrilo de nuevo para ver lo último." });
      onClose();
      return;
    }
    if (route === "reload") {
      setNotice(out.error);
      setUserChecked(null);
      setReloadTick((n) => n + 1);
      return;
    }
    if (route === "inline") {
      setNotice(out.error);
      return;
    }
    toast.error(INSURER_PAID_COPY.failed, { description: out.error });
  }

  return (
    <Modal open={target != null} onClose={close} title={INSURER_PAID_COPY.title} description={description} width={440}>
      {target && (
        <InsurerConfirmForm
          proposal={proposal}
          loading={loading}
          loadError={loadError}
          amountCents={amount}
          onAmount={(c) => {
            setAmount(c);
            setNotice(null);
          }}
          userChecked={userChecked}
          onChecked={setUserChecked}
          notice={notice}
          saving={save.busy}
          onCancel={close}
          onConfirm={() => void confirm()}
        />
      )}
    </Modal>
  );
}
