"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Modal, ModalActions } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { MoneyInput } from "@/components/ui/money-input";
import { useToast } from "@/components/ui/toast";
import { useSaveAction } from "@/hooks/use-save-action";
import { setBookingCopagoPaid } from "@/lib/bookings";
import { COPAGO_PAYER_COPY } from "@/lib/booking-insurer-defer-logic";
import type { CopagoPayerInput, CopagoPayerOk } from "@/lib/booking-insurer-defer-types";
import { COLLECT_COPY, collectImputationLine, collectModalDescription } from "@/lib/booking-collect";
import { formatARS } from "@/lib/format";
import { PAYMENT_METHOD_LABEL, type PaymentMethod } from "@/lib/payment-method";
import { isStaleError } from "@/lib/reception-view-state";
import { rememberPaymentMethod } from "@/components/billing/payment-method-picker";
import type { DrawerBooking } from "./types";
import { copagoPayerArgs, copagoPayerUiFor, createPayerKeySlot, payerFactsFromAgendaRow, type AgendaPayerRow } from "./copago-payer";
import {
  CollectForm,
  collectAmountFor,
  payerSuggestion,
  setPayer,
  useCopagoPayerChoice,
  validateCollect,
  withInsurerToggle,
  type CollectResult,
  type PayerTarget,
} from "./collect-form";
import styles from "./collect-modal.module.css";

// El cuerpo y lo puro viven en `collect-form.tsx` (F2-U); se re-exportan para los imports de siempre.
export {
  CollectForm,
  CopagoPayerBlockNote,
  collectAmountFor,
  useCopagoPayerChoice,
  useGuardedSaver,
  validateCollect,
  withInsurerToggle,
  type CollectInsurer,
  type CollectResult,
  type PayerSaver,
  type PayerTarget,
} from "./collect-form";

/**
 * Modal «Registrar cobro» del drawer del turno (T3d-1r, C-AS2; plan §23.4). Va en su propio chunk (`next/dynamic`
 * desde `billing-rows.tsx`): el picker y este modal solo bajan cuando alguien toca «Cobrar», así el first-load de
 * /agenda no crece (estaba en 172,2 de 180 kB).
 *
 * - El monto es `collectAmountFor` (copago − seña pagada por Mercado Pago, `onlineDepositCents`; sin seña = el copago
 *   entero), el mismo que valida el server.
 * - Medio OBLIGATORIO y sin preselección (`PaymentMethodPicker`); cada apertura arranca vacía: el medio del turno
 *   anterior no se arrastra a otro paciente.
 * - Lock optimista: manda el `updatedAt` que tiene la fila. Stale → toast y cierra (el turno cambió en otra sesión);
 *   Mercado Pago o permiso → toast con el error del server y el modal queda abierto (no hay nada que corregir acá,
 *   pero cerrar en silencio ocultaría el porqué).
 * - El Modal hace portal a `document.body` (PF1.0-b): montado desde el drawer queda arriba del panel.
 */
export function CollectModal({
  booking,
  practitionerName = null,
  onClose,
  onSaved,
  onStale,
  canSetPayer = false,
  onPayerSaved,
}: {
  /** null = cerrado (el Modal queda montado para la animación de salida). */
  booking: DrawerBooking | null;
  /**
   * Nombre público del profesional del turno para «Se imputa a …» (T3-Y: siempre, aunque haya uno solo). null = no
   * está en la lista de la agenda (dado de baja): la línea dice «al profesional del turno».
   */
  practitionerName?: string | null;
  onClose: () => void;
  onSaved: (r: CollectResult) => void;
  /**
   * CF2 (A-RC): quien lo monta fuera del drawer (Recepción) muestra su propio aviso y refresca la lista; sin esto sale
   * el copy del drawer («Cerrá el turno y abrilo…»), que en una lista no aplica.
   */
  onStale?: () => void;
  /**
   * F2-U: ¿el viewer puede pasar ESTE turno a la obra social? (`canSetCopagoPayer` en el drawer; en Recepción
   * `payerGateFromCollect`). false/ausente = sin la opción.
   */
  canSetPayer?: boolean;
  /**
   * F2-U: el cobro pasó a la OS (copago del turno en $ 0, `updatedAt` nuevo). Quien lo monta parchea su fila con
   * `withCopagoPayer`. Sin esto la opción no se ofrece (falla cerrado: un caller que no sabe aplicar el cambio dejaría la
   * fila en «Por cobrar» hasta recargar).
   */
  onPayerSaved?: (r: CopagoPayerOk) => void;
}) {
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  const [method, setMethod] = useState<PaymentMethod | null>(null);
  const [error, setError] = useState<string | null>(null);
  const openId = booking?.id ?? null;
  useEffect(() => {
    setMethod(null);
    setError(null);
  }, [openId]);
  // F2-U: la agenda le pasa al drawer el `BookingDTO` entero (con `insurerKey`), aunque el tipo del drawer no lo nombre.
  const payerUi =
    booking && onPayerSaved ? copagoPayerUiFor(payerFactsFromAgendaRow(booking as DrawerBooking & AgendaPayerRow), canSetPayer === true) : null;
  const payer = useCopagoPayerChoice(openId, payerUi, useSaveAction());
  const busy = saving || payer.busy;

  const close = useCallback(() => {
    if (!busy) onClose();
  }, [busy, onClose]);

  const { amountCents, depositCents } = booking ? collectAmountFor(booking) : { amountCents: 0, depositCents: 0 };

  const stale = () => {
    if (onStale) onStale();
    else toast.warning("El turno cambió en otra sesión", { description: "Cerrá el turno y abrilo de nuevo para ver lo último." });
    onClose();
  };

  async function confirm() {
    if (!booking || busy) return;
    if (payer.selected && onPayerSaved) {
      await payer.submitInsurer(booking, {
        onOk: (d) => {
          onPayerSaved(d);
          onClose();
        },
        onStale: stale,
      });
      return;
    }
    const v = validateCollect(method);
    if (!v.ok) {
      setError(v.error);
      return;
    }
    setSaving(true);
    let res: Awaited<ReturnType<typeof setBookingCopagoPaid>>;
    try {
      res = await setBookingCopagoPaid(booking.id, { paid: true, method: v.method }, booking.updatedAt);
    } catch {
      res = { ok: false, error: "Revisá la conexión y reintentá." };
    }
    setSaving(false);
    if (res.ok) {
      rememberPaymentMethod(v.method);
      onSaved({ updatedAt: res.data.updatedAt, method: res.data.method });
      toast.success(
        `Cobro registrado · ${formatARS(amountCents)} · ${PAYMENT_METHOD_LABEL[v.method]}`,
        res.data.notice ? { description: res.data.notice } : undefined
      );
      onClose();
      return;
    }
    if (isStaleError(res.error)) {
      stale();
      return;
    }
    toast.error(COLLECT_COPY.collectFailed, { description: res.error });
  }

  return (
    <Modal
      open={booking != null}
      onClose={close}
      title="Registrar cobro"
      description={booking ? collectModalDescription(booking) : undefined}
      width={460}
    >
      {booking && (
        <CollectForm
          amountCents={amountCents}
          depositCents={depositCents}
          imputation={collectImputationLine({ practitionerId: booking.practitionerId, practitionerName })}
          method={method}
          onMethod={(m) => {
            setMethod(m);
            setError(null);
            payer.setSelected(false);
          }}
          error={error}
          saving={busy}
          onCancel={close}
          onConfirm={() => void confirm()}
          insurer={withInsurerToggle(payer.insurer, () => {
            setMethod(null);
            setError(null);
          })}
        />
      )}
    </Modal>
  );
}

/**
 * F2-U · cuerpo de «Cobrar al paciente» (exportado para el render test: el `Modal` monta por portal recién hidratado).
 * El monto arranca con la sugerencia del server (`getCopagoPayerSuggestion`: el copago que regía al pasarlo a la OS o
 * la escalera de `lib/copago.ts`) y se edita con `MoneyInput` (el control único de montos: `parseMoneyInput`, centavos
 * exactos, nunca `Number()*100`). P3 = a: la diferencia contra lo que pagó la OS la carga la recepción.
 */
export function CopagoPatientForm({
  amountCents,
  onAmount,
  loading,
  error,
  saving,
  onCancel,
  onConfirm,
}: {
  /** null = vacío (o la sugerencia todavía no llegó). */
  amountCents: number | null;
  onAmount: (c: number | null) => void;
  /** La sugerencia está en camino: el campo espera y el botón no manda. */
  loading: boolean;
  error: string | null;
  saving: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const [invalid, setInvalid] = useState(false);
  const amount = amountCents ?? 0;
  return (
    <div style={{ display: "grid", gap: 16 }} data-testid="copago-patient-form">
      <p className={styles.note}>
        Lo cubría la obra social. Si pagó menos o no pagó, cargá lo que le toca al paciente: el turno vuelve a «Por cobrar»
        con ese monto.
      </p>
      <MoneyInput
        label="Monto a cobrarle al paciente"
        value={amountCents}
        onChange={onAmount}
        onInvalidChange={setInvalid}
        disabled={saving || loading}
        placeholder={loading ? "Buscando el copago…" : "0"}
        error={error ?? undefined}
      />
      <ModalActions>
        <Button type="button" variant="ghost" onClick={onCancel} disabled={saving}>
          Cancelar
        </Button>
        <Button
          type="button"
          variant="primary"
          onClick={onConfirm}
          disabled={saving || loading || invalid}
          busy={saving}
          busyText="Guardando…"
        >
          {COPAGO_PAYER_COPY.patientConfirm(formatARS(amount))}
        </Button>
      </ModalActions>
    </div>
  );
}

/** Monto válido para el reverso: centavos enteros > 0 (el tope lo valida el server con el mismo zod). */
export function validatePatientAmount(cents: number | null): { ok: true; cents: number } | { ok: false; error: string } {
  return cents != null && Number.isInteger(cents) && cents > 0 ? { ok: true, cents } : { ok: false, error: COPAGO_PAYER_COPY.amountInvalid };
}

/**
 * F2-U · modal «Cobrar al paciente $X»: el reverso de «Lo paga la obra social» (copago del turno = X > 0). Lo abren la
 * fila Copago del drawer y la columna Copago de Facturación cuando el turno está «Lo cubre la obra social».
 *
 * - Escritura con `useSaveAction` y `errorTo: "none"` (el stale lo avisa quien lo monta), una `idempotencyKey` por
 *   apertura (`createPayerKeySlot`) y el `updatedAt` de la fila (`copagoPayerArgs`).
 * - Sin `useConfirm`: no es destructivo (lo contrario se hace con «Cobrar» → «Obra social»).
 * - La sugerencia es una LECTURA: si falla, el campo queda vacío y se puede cargar a mano.
 */
export function CopagoPatientModal({
  target,
  description,
  onClose,
  onSaved,
  onStale,
}: {
  /** null = cerrado (el Modal queda montado para la animación de salida). */
  target: PayerTarget | null;
  description?: string;
  onClose: () => void;
  onSaved: (r: CopagoPayerOk) => void;
  onStale?: () => void;
}) {
  const toast = useToast();
  const save = useSaveAction();
  const [amount, setAmount] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const slot = useRef(createPayerKeySlot()).current;
  const openId = target?.id ?? null;
  useEffect(() => {
    slot.reset();
    setAmount(null);
    setError(null);
    if (!openId) return;
    let live = true;
    setLoading(true);
    payerSuggestion(openId)
      .then((r) => {
        if (live && r.ok && r.data.suggestedCents > 0) setAmount((cur) => cur ?? r.data.suggestedCents);
      })
      .catch(() => {
        // Lectura: sin sugerencia, el campo queda vacío y la recepción carga el monto.
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [openId, slot]);

  const close = () => {
    if (!save.busy) onClose();
  };

  async function confirm() {
    if (!target || save.busy) return;
    const v = validatePatientAmount(amount);
    if (!v.ok) {
      setError(v.error);
      return;
    }
    const input: CopagoPayerInput = { to: "patient", amountCents: v.cents };
    const out = await save.run(() => setPayer(...copagoPayerArgs(target, input, slot.keyFor(target.id))), {
      key: "payer-patient",
      errorTo: "none",
    });
    if (out.kind === "ok") {
      toast.success(COPAGO_PAYER_COPY.patientDone);
      onSaved(out.data);
      onClose();
      return;
    }
    if (out.kind !== "rejected" && out.kind !== "thrown") return;
    if (isStaleError(out.error)) {
      if (onStale) onStale();
      else toast.warning("El turno cambió en otra sesión", { description: "Cerrá el turno y abrilo de nuevo para ver lo último." });
      onClose();
      return;
    }
    toast.error(COPAGO_PAYER_COPY.patientFailed, { description: out.error });
  }

  return (
    <Modal open={target != null} onClose={close} title={COPAGO_PAYER_COPY.patientOption} description={description} width={420}>
      {target && (
        <CopagoPatientForm
          amountCents={amount}
          onAmount={(c) => {
            setAmount(c);
            setError(null);
          }}
          loading={loading}
          error={error}
          saving={save.busy}
          onCancel={close}
          onConfirm={() => void confirm()}
        />
      )}
    </Modal>
  );
}

