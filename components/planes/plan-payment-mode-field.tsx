"use client";

/**
 * [PP-STAFF3] «Cobro desde el portal» de un plan (`TreatmentProgram.paymentMode`, C-PP-M5 «Configuración»): «Como el
 * consultorio» (NULL, hereda) o uno de los tres modos de Configuración › «Cobro de planes». Lo usan el alta del plan
 * (`PlanEditorDrawer`) y el drawer «Cambiar» del panel de pagos del plan.
 *
 * Radio y no `<select>`, como la tarjeta de Configuración: cada opción se lee entera (qué ve el paciente) antes de
 * elegir. Controlado y sin efectos. La fila entera es el área tocable, 44 px de alto en todos los tamaños (no solo bajo
 * 768: en tablet el profesional carga el plan con el dedo).
 */
import { useId, type CSSProperties } from "react";
import {
  PLAN_MODE_COPY,
  STAFF_PLAN_MODE_LABEL,
  STAFF_PLAN_PAYMENT_MODES,
  type StaffPlanPaymentMode,
} from "@/lib/plan-payments-staff-types";

/** Valor del campo: null = «Como el consultorio». */
export type PlanPaymentModeValue = StaffPlanPaymentMode | null;

/** Opciones en orden (puro): primero heredar, después los tres modos. */
export function planPaymentModeOptions(clinic: StaffPlanPaymentMode | null): { value: PlanPaymentModeValue; label: string; hint: string }[] {
  return [
    {
      value: null,
      label: PLAN_MODE_COPY.inheritLabel,
      hint: clinic ? PLAN_MODE_COPY.inheritHint(clinic) : PLAN_MODE_COPY.inheritHintUnknown,
    },
    ...STAFF_PLAN_PAYMENT_MODES.map((m) => ({ value: m, label: STAFF_PLAN_MODE_LABEL[m].label, hint: STAFF_PLAN_MODE_LABEL[m].hint })),
  ];
}

const row = (checked: boolean): CSSProperties => ({
  display: "flex",
  gap: 10,
  alignItems: "flex-start",
  minHeight: 44,
  padding: "10px 12px",
  borderRadius: "var(--r-sm)",
  border: `1px solid ${checked ? "var(--sky-400)" : "var(--navy-100)"}`,
  background: checked ? "var(--sky-50)" : "transparent",
  cursor: "pointer",
});

export function PlanPaymentModeField({
  value,
  onChange,
  clinic,
  disabled,
  showIntro = true,
}: {
  value: PlanPaymentModeValue;
  onChange: (next: PlanPaymentModeValue) => void;
  /** El modo del consultorio, si se conoce (el alta no lo lee: dice «lo que eligió el consultorio» sin nombrarlo). */
  clinic: StaffPlanPaymentMode | null;
  disabled?: boolean;
  showIntro?: boolean;
}) {
  const name = useId();
  const introId = useId();
  return (
    <fieldset style={{ border: "none", margin: 0, padding: 0, display: "grid", gap: 8, minWidth: 0 }} aria-describedby={showIntro ? introId : undefined}>
      <legend style={{ fontSize: 13, fontWeight: 700, color: "var(--navy-900)", marginBottom: 4 }}>{PLAN_MODE_COPY.title}</legend>
      {showIntro && (
        <p id={introId} style={{ margin: 0, fontSize: 12.5, color: "var(--navy-500)", lineHeight: 1.45 }}>
          {PLAN_MODE_COPY.intro}
        </p>
      )}
      {planPaymentModeOptions(clinic).map((o) => {
        const checked = value === o.value;
        return (
          <label key={o.value ?? "inherit"} data-plan-mode-option={o.value ?? "inherit"} data-checked={checked ? "" : undefined} style={row(checked)}>
            <input
              type="radio"
              name={name}
              checked={checked}
              disabled={disabled}
              onChange={() => onChange(o.value)}
              style={{ marginTop: 3, flexShrink: 0 }}
            />
            <span style={{ display: "grid", gap: 2, minWidth: 0 }}>
              <span style={{ fontSize: 13.5, fontWeight: 600, color: "var(--navy-900)" }}>{o.label}</span>
              <span style={{ fontSize: 12, color: "var(--navy-500)", lineHeight: 1.4 }}>{o.hint}</span>
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}
