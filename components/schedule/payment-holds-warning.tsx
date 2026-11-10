"use client";

/**
 * CF5-UIB (§32, D-CF5-9) · el aviso PREVIO a bloquear cuando debajo hay reservas online que se están pagando. Decisión
 * de Martin (10-nov): «enviar un mensaje Toast o de aviso PREVIO a la confirmación» y anularlas. Lo usan «Bloquear
 * horario» del modal de turno y el drawer de excepciones (al guardar); borrar una excepción usa `useConfirm` con el
 * mismo texto (`holdPromptText`), porque ahí no hay un formulario abierto donde pintarlo.
 *
 * Reemplaza los botones del formulario mientras está abierto: la acción sigue «en vuelo» esperando la respuesta
 * (`confirmPaymentHolds` adentro de un `useSaveAction.run`), así que el «Bloquear» de abajo diría «Bloqueando…» sin
 * estar haciendo nada. «Volver» no escribe (la primera llamada tampoco escribió); «Bloquear igual» reenvía el mismo
 * payload con `cancelPaymentHolds: true`.
 *
 * Cada fila lleva el estado en texto, en un chip (canal no cromático, AGENTS §5): «Pagándose online · se anula» /
 * «Pago en proceso · no se puede anular». Sin animación: el estado final se ve completo con `reducedMotion`.
 */
import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { HOLDS_COPY, PAYMENT_HOLD_HINT, type HoldPrompt } from "@/lib/payment-holds-confirm";

const boxStyle: React.CSSProperties = {
  display: "grid",
  gap: 10,
  padding: "12px 14px",
  borderRadius: 12,
  background: "var(--warn-bg)",
  border: "1px solid var(--warn-border)",
};

const listStyle: React.CSSProperties = {
  listStyle: "none",
  margin: 0,
  padding: 0,
  display: "grid",
  gap: 4,
  maxHeight: 200,
  overflowY: "auto",
};

const rowStyle: React.CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  gap: 10,
  alignItems: "baseline",
  fontSize: 13,
  padding: "6px 10px",
  borderRadius: 10,
  background: "var(--card-bg)",
};

/**
 * CF5-ZF2 (ZB-5, a11y): el aviso REEMPLAZA los botones del formulario, así que el «Bloquear horario» / «Guardar» que
 * tenía el foco se desmonta y el foco caía al `<body>`: con teclado o lector había que tabular todo el modal otra vez
 * para llegar a la decisión. Al montar se enfoca «Volver» (la opción segura: no escribe). `Button` no reenvía `ref`,
 * por eso se busca por `data-holds-back` dentro de la sección; si no está, se enfoca la sección (`tabIndex=-1`).
 * Pura para el test (vitest corre sin DOM).
 */
export function focusHoldsBack(section: Pick<HTMLElement, "querySelector" | "focus"> | null | undefined): boolean {
  if (!section) return false;
  const back = section.querySelector<HTMLElement>("[data-holds-back]");
  (back ?? section).focus();
  return !!back;
}

export function PaymentHoldsWarning({
  prompt,
  onConfirm,
  onBack,
  confirming = false,
  confirmLabel = HOLDS_COPY.confirm,
  confirmingText = "Bloqueando…",
}: {
  prompt: HoldPrompt;
  onConfirm: () => void;
  onBack: () => void;
  /** Se tocó «Bloquear igual» y se está guardando. */
  confirming?: boolean;
  confirmLabel?: string;
  confirmingText?: string;
}) {
  const sectionRef = useRef<HTMLElement>(null);
  // Solo al montar: si el foco se moviera en cada render, «Bloquear igual» → error devolvería el foco a «Volver».
  useEffect(() => {
    focusHoldsBack(sectionRef.current);
  }, []);
  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      role="alert"
      aria-labelledby="payment-holds-title"
      data-testid="payment-holds-warning"
      style={boxStyle}
    >
      <div id="payment-holds-title" style={{ fontSize: 14, fontWeight: 700, color: "var(--navy-900)" }}>
        {prompt.title}
      </div>
      <div style={{ fontSize: 13, color: "var(--warn-fg)" }}>{prompt.message}</div>
      {prompt.lines.length > 0 && (
        <ul style={listStyle} aria-label="Reservas online en ese horario">
          {prompt.lines.map((l) => (
            <li key={l.id} style={rowStyle} data-hold-kind={l.kind}>
              <span style={{ fontVariantNumeric: "tabular-nums", fontWeight: 600, minWidth: 44 }}>{l.when}</span>
              {l.patient && <span style={{ color: "var(--navy-700)", flex: "1 1 120px", minWidth: 0 }}>{l.patient}</span>}
              <span className="k-tag k-tag-soft" title={PAYMENT_HOLD_HINT[l.kind]} style={{ fontSize: 11, marginLeft: "auto" }}>
                {l.label}
              </span>
            </li>
          ))}
        </ul>
      )}
      {prompt.overflow > 0 && (
        <div style={{ fontSize: 12, color: "var(--navy-500)" }}>
          y {prompt.overflow} {prompt.overflow === 1 ? "reserva más" : "reservas más"}.
        </div>
      )}
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
        <Button type="button" variant="ghost" onClick={onBack} disabled={confirming} data-holds-back="">
          Volver
        </Button>
        <Button type="button" onClick={onConfirm} disabled={confirming} busy={confirming} busyText={confirmingText}>
          {confirmLabel}
        </Button>
      </div>
    </section>
  );
}
