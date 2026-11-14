"use client";

import { useEffect, useState } from "react";
import { Modal, ModalActions } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { PaymentMethodPicker, rememberPaymentMethod } from "@/components/billing/payment-method-picker";
import { collectBookingFee, getPatientFeesToCollect } from "@/lib/booking-fees";
import { BOOKING_FEE_COPY, FEE_COLLECT_MODAL_MAX } from "@/lib/booking-fees-types";
import type { BookingFeeView } from "@/lib/booking-fees-internal";
import { formatARS } from "@/lib/format";
import { PAYMENT_METHOD_LABEL, type PaymentMethod } from "@/lib/payment-method";

/**
 * BC3 W3 · AUS-U2 (C-AUS9, C-AUS5) · modal «Cobrar cargo por ausencia» que abre el chip «Debe $X» de Recepción y Sala.
 * Va SIEMPRE en un chunk diferido (`loadFeeCollectModal` de `components/agenda/reception/fee-due-chip.tsx`): ningún
 * archivo lo importa estático (`[AUS-U2-3]`), así que ni /agenda ni /sala lo pagan en el first load.
 *
 * - Lee `getPatientFeesToCollect(patientId)` (≤ 10 PENDING que el actor puede cobrar; el server ya recortó por rol y
 *   calculó `can.collect`). Solo se ofrecen los que tienen `can.collect` (no se recalculan permisos en el cliente).
 * - Un medio de pago OBLIGATORIO y sin preselección (`PaymentMethodPicker`, C-AS2) para todos los cargos tildados; cada
 *   cargo es un `collectBookingFee({ feeId, method, expectedUpdatedAt: fee.updatedAt })` (los locks C-AUS6 los toma el
 *   server). Se cobran en orden y uno por uno: si uno falla, los anteriores quedan cobrados y se recarga la lista.
 * - `stale` → «El cargo cambió» y se recarga; `linkLive` (pago de MP en proceso) y el resto → el copy del server.
 * - PHI (C-AUS8): solo `concept` (fecha y hora del turno), el tipo y montos. Nunca servicio ni profesional.
 */
export type FeeCollectModalProps = {
  patientId: string;
  patientName: string;
  onClose: () => void;
  /** Se cobró al menos un cargo (la superficie vuelve a pedir «Debe $X»). */
  onCollected: () => void;
};

/** Los cargos que se ofrecen: PENDING, que el server dice que el actor cobra, con algo por cobrar; ≤ 10. */
export function collectableFees(fees: ReadonlyArray<BookingFeeView>): BookingFeeView[] {
  return fees.filter((f) => f.status === "PENDING" && f.can.collect && f.owedCents > 0).slice(0, FEE_COLLECT_MODAL_MAX);
}

/** Total de los tildados (lo que entra a la caja: lo que falta después de lo pagado de antemano). */
export function selectedOwedCents(fees: ReadonlyArray<BookingFeeView>, selected: ReadonlySet<string>): number {
  let total = 0;
  for (const f of fees) if (selected.has(f.id)) total += f.owedCents;
  return total;
}

export const FEE_COLLECT_COPY = {
  title: "Cobrar cargo por ausencia",
  loading: "Buscando los cargos…",
  empty: "No hay cargos por cobrar.",
  loadFailed: "No pudimos traer los cargos. Probá de nuevo.",
  methodRequired: "Elegí cómo pagó.",
  noneSelected: "Elegí al menos un cargo.",
  confirm: (cents: number) => `Cobrar ${formatARS(cents)}`,
  done: (cents: number, method: PaymentMethod) => `Cargo cobrado · ${formatARS(cents)} · ${PAYMENT_METHOD_LABEL[method]}`,
  partial: (n: number) => (n === 1 ? "Se cobró 1 cargo; el resto no." : `Se cobraron ${n} cargos; el resto no.`),
  stale: "El cargo cambió en otra sesión",
  staleHint: "Actualizamos la lista. Revisala y reintentá.",
  failed: "No pudimos cobrar el cargo",
  deposit: (cents: number) => `Se descontó la seña de ${formatARS(cents)}.`,
} as const;

export function FeeCollectModal({ patientId, patientName, onClose, onCollected }: FeeCollectModalProps) {
  const toast = useToast();
  const [fees, setFees] = useState<BookingFeeView[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [method, setMethod] = useState<PaymentMethod | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true;
    setLoadError(null);
    getPatientFeesToCollect(patientId).then(
      (r) => {
        if (!live) return;
        if (!r.ok) {
          setLoadError(r.error);
          setFees([]);
          return;
        }
        const list = collectableFees(r.data.fees);
        setFees(list);
        setSelected(new Set(list.map((f) => f.id)));
      },
      () => {
        if (!live) return;
        setLoadError(FEE_COLLECT_COPY.loadFailed);
        setFees([]);
      }
    );
    return () => {
      live = false;
    };
  }, [patientId, reload]);

  const close = () => {
    if (!saving) onClose();
  };
  const list = fees ?? [];
  const total = selectedOwedCents(list, selected);

  async function confirm() {
    if (saving || list.length === 0) return;
    if (selected.size === 0) {
      setError(FEE_COLLECT_COPY.noneSelected);
      return;
    }
    if (!method) {
      setError(FEE_COLLECT_COPY.methodRequired);
      return;
    }
    setSaving(true);
    let done = 0;
    let doneCents = 0;
    let failure: { error: string; stale: boolean } | null = null;
    for (const f of list) {
      if (!selected.has(f.id)) continue;
      let r: Awaited<ReturnType<typeof collectBookingFee>>;
      try {
        r = await collectBookingFee({ feeId: f.id, method, expectedUpdatedAt: f.updatedAt });
      } catch {
        r = { ok: false, error: "Revisá la conexión y reintentá." };
      }
      if (r.ok) {
        done += 1;
        doneCents += f.owedCents;
        continue;
      }
      failure = { error: r.error, stale: "code" in r && r.code === "stale" };
      break;
    }
    setSaving(false);
    if (done > 0) {
      rememberPaymentMethod(method);
      onCollected();
    }
    if (!failure) {
      toast.success(FEE_COLLECT_COPY.done(doneCents, method));
      onClose();
      return;
    }
    const partial = done > 0 ? FEE_COLLECT_COPY.partial(done) : null;
    if (failure.stale) toast.warning(FEE_COLLECT_COPY.stale, { description: [partial, FEE_COLLECT_COPY.staleHint].filter(Boolean).join(" ") });
    else toast.error(FEE_COLLECT_COPY.failed, { description: [partial, failure.error].filter(Boolean).join(" ") });
    // Lo cobrado ya no está pendiente y lo que cambió vuelve con su versión nueva.
    setFees(null);
    setReload((n) => n + 1);
  }

  return (
    <Modal open onClose={close} title={FEE_COLLECT_COPY.title} description={patientName} width={460}>
      <FeeCollectBody
        fees={fees}
        loadError={loadError}
        selected={selected}
        onToggle={(id) => {
          setError(null);
          setSelected((cur) => {
            const next = new Set(cur);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
          });
        }}
        method={method}
        onMethod={(m) => {
          setMethod(m);
          setError(null);
        }}
        error={error}
        saving={saving}
        totalCents={total}
        onCancel={close}
        onConfirm={() => void confirm()}
      />
    </Modal>
  );
}

/** Cuerpo del modal (exportado para el render test: el `Modal` hace portal y no se ve en `renderToStaticMarkup`). */
export function FeeCollectBody({
  fees,
  loadError,
  selected,
  onToggle,
  method,
  onMethod,
  error,
  saving,
  totalCents,
  onCancel,
  onConfirm,
}: {
  /** null = cargando. */
  fees: ReadonlyArray<BookingFeeView> | null;
  loadError: string | null;
  selected: ReadonlySet<string>;
  onToggle: (id: string) => void;
  method: PaymentMethod | null;
  onMethod: (m: PaymentMethod) => void;
  error: string | null;
  saving: boolean;
  totalCents: number;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  if (fees == null) {
    return (
      <p role="status" style={{ margin: 0, color: "var(--navy-500)", fontSize: 13 }}>
        {FEE_COLLECT_COPY.loading}
      </p>
    );
  }
  if (fees.length === 0) {
    return (
      <div style={{ display: "grid", gap: 16 }}>
        <p role={loadError ? "alert" : "status"} style={{ margin: 0, color: "var(--navy-700)", fontSize: 13 }}>
          {loadError ?? FEE_COLLECT_COPY.empty}
        </p>
        <ModalActions>
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cerrar
          </Button>
        </ModalActions>
      </div>
    );
  }
  return (
    <div style={{ display: "grid", gap: 16 }} data-testid="fee-collect-body">
      <ul role="list" style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 8 }}>
        {fees.map((f) => {
          const id = `fee-${f.id}`;
          return (
            <li key={f.id}>
              <label
                htmlFor={id}
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 10,
                  minHeight: 44,
                  padding: "10px 12px",
                  borderRadius: "var(--r-md)",
                  border: "1px solid rgba(15,30,51,0.12)",
                  cursor: saving ? "default" : "pointer",
                }}
              >
                <input
                  id={id}
                  type="checkbox"
                  checked={selected.has(f.id)}
                  disabled={saving}
                  onChange={() => onToggle(f.id)}
                  style={{ marginTop: 2, width: 18, height: 18, flexShrink: 0 }}
                />
                <span style={{ display: "grid", gap: 2, flex: "1 1 auto", minWidth: 0 }}>
                  <span style={{ fontSize: 13, fontWeight: 600, color: "var(--navy-900)" }}>{f.concept}</span>
                  <span style={{ fontSize: 12, color: "var(--navy-500)" }}>
                    {BOOKING_FEE_COPY.kindLabel[f.kind]}
                    {f.depositAppliedCents > 0 ? ` · ${FEE_COLLECT_COPY.deposit(f.depositAppliedCents)}` : ""}
                  </span>
                </span>
                <span className="k-mono" style={{ fontSize: 13, fontWeight: 700, color: "var(--navy-900)", whiteSpace: "nowrap" }}>
                  {formatARS(f.owedCents)}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      <PaymentMethodPicker value={method} onChange={onMethod} disabled={saving} error={error} />
      <ModalActions>
        <Button type="button" variant="ghost" onClick={onCancel} disabled={saving}>
          Cancelar
        </Button>
        <Button type="button" variant="primary" onClick={onConfirm} disabled={saving || totalCents <= 0} busy={saving} busyText="Cobrando…">
          {FEE_COLLECT_COPY.confirm(totalCents)}
        </Button>
      </ModalActions>
    </div>
  );
}
