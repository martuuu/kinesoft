"use client";

/**
 * [PP-STAFF1] Configuración › «Cobros online» › «Cobro de planes» (C-PP-M5 «Configuración», plan §33 §5.3).
 *
 * `BookingPaymentPolicy.planPaymentMode` (M28): «Por turno» (default, lo de siempre), «Total del plan» o «Las dos».
 * Decide SOLO los botones del portal (D-PLANPAY-1): desde el consultorio el link de pago del plan se genera siempre
 * (P6), y cada plan puede pisar el modo (`TreatmentProgram.paymentMode`, lo elige el profesional al crear o editar).
 *
 * Radio y no `<select>`: las tres opciones se leen enteras (con qué ve el paciente) antes de elegir, como «¿Quién ve la
 * historia clínica?». Se aplica al elegir (optimista, vuelve atrás si el server rechaza): no hay nada que «armar» antes
 * de guardar, y así no compite con el «Guardar cambios» de la política de arriba ni con su dirty-guard.
 *
 * Recomendación (P5): con más de un profesional y sin la cuenta del consultorio en uso, sugerimos cobrar con la del
 * consultorio: el pago del plan cubre turnos de cualquier profesional del plan y con cuentas separadas la plata entra
 * en la del responsable del plan.
 *
 * GA SET-2C (§2.2): en «Cancelaciones, seña y ausencias» va `embedded`, primera pieza de la tarjeta «Planes» (la otra es
 * «Seña y multa de los planes»): sin tarjeta propia, con subtítulo; el alcance lo dice la tarjeta de afuera. Es el hogar
 * único del cobro de planes (C-SET6, `planes.cobro`). `choose` y su action no cambian (`[GA-SET-2C-5]`).
 */
import { useEffect, useState } from "react";
import { Card } from "@/components/ui/card";
import { EyebrowLabel } from "@/components/ui/eyebrow";
import { useSaveAction } from "@/hooks/use-save-action";
import { savePlanPaymentMode } from "@/lib/portal-settings";
import { PLAN_PAYMENT_MODES, type PlanPaymentMode } from "@/lib/plan-payment-logic";
import { PLAN_PAYMENT_COPY, PLAN_PAYMENT_MODE_COPY, recommendClinicAccount } from "@/lib/portal-settings-logic";
import { ErrorBox } from "../controls";
import { ScopeTag } from "../scope-tag";

export function PlanPaymentModeCard({
  mode,
  practitionerCount,
  usesClinicAccount,
  readOnly,
  embedded = false,
}: {
  mode: PlanPaymentMode;
  practitionerCount: number;
  usesClinicAccount: boolean;
  /** Soporte: ve el valor, no lo cambia (la action lo rechaza igual). */
  readOnly: boolean;
  /** GA SET-2C: pieza de la tarjeta «Planes» (sin tarjeta propia). */
  embedded?: boolean;
}) {
  const save = useSaveAction({ errorTo: "inline" });
  const [value, setValue] = useState<PlanPaymentMode>(mode);
  // Copia sincronizada con su prop (§1d (b)): otro usuario que lo cambia, o la revalidación, se ve sin recargar.
  useEffect(() => { setValue(mode); }, [mode]);

  const choose = async (next: PlanPaymentMode) => {
    if (save.busy || readOnly || next === value) return;
    const prev = value;
    setValue(next);
    // Sin `router.refresh()`: la action revalida `/configuracion` (C-PF4); si creó la fila de la política, el form de
    // arriba toma el `updatedAt` nuevo por props.
    const out = await save.run(() => savePlanPaymentMode(next), { key: "planMode" });
    if (out.kind === "rejected" || out.kind === "thrown") setValue(prev);
  };

  const showTip = recommendClinicAccount({ practitionerCount, usesClinicAccount });

  const content = (
    <div style={{ display: "grid", gap: 12, minWidth: 0 }} data-set-home="planes.cobro">
      <div>
        {embedded ? (
          <h3 style={{ margin: 0, fontSize: 14, fontWeight: 700, color: "var(--navy-900)" }}>{PLAN_PAYMENT_COPY.title}</h3>
        ) : (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
            <EyebrowLabel>{PLAN_PAYMENT_COPY.title}</EyebrowLabel>
            <ScopeTag scope="consultorio" />
          </div>
        )}
        <p style={{ fontSize: 12.5, color: "var(--navy-500)", margin: "4px 0 0", lineHeight: 1.45 }}>
          {PLAN_PAYMENT_COPY.intro}
        </p>
      </div>
      <div role="radiogroup" aria-label={PLAN_PAYMENT_COPY.title} style={{ display: "grid", gap: 8 }}>
        {PLAN_PAYMENT_MODES.map((m) => {
          const checked = value === m;
          return (
            <label
              key={m}
              data-plan-mode={m}
              data-checked={checked ? "" : undefined}
              style={{
                display: "flex",
                gap: 10,
                alignItems: "flex-start",
                // 44 de alto mínimo en todos los tiers: la fila entera es el target (MB2, `--k-tablet-down`).
                minHeight: 44,
                padding: "10px 12px",
                borderRadius: "var(--r-sm)",
                border: `1px solid ${checked ? "var(--sky-400)" : "var(--navy-100)"}`,
                background: checked ? "var(--sky-50)" : "transparent",
                cursor: readOnly || save.busy ? "default" : "pointer",
              }}
            >
              <input
                type="radio"
                name="plan-payment-mode"
                value={m}
                checked={checked}
                onChange={() => void choose(m)}
                disabled={readOnly || save.busy}
                style={{ marginTop: 3, accentColor: "var(--sky-600)" }}
              />
              <span>
                <span style={{ display: "block", fontSize: 14, fontWeight: 600, color: "var(--navy-900)" }}>
                  {PLAN_PAYMENT_MODE_COPY[m].label}
                  {save.isBusy("planMode") && checked ? " · Guardando…" : save.justSaved("planMode") && checked ? " · Guardado ✓" : ""}
                </span>
                <span style={{ display: "block", fontSize: 12.5, color: "var(--navy-500)", marginTop: 2, lineHeight: 1.4 }}>
                  {PLAN_PAYMENT_MODE_COPY[m].hint}
                </span>
              </span>
            </label>
          );
        })}
      </div>
      {showTip && (
        <div
          role="note"
          data-plan-clinic-tip=""
          style={{
            padding: "10px 12px",
            borderRadius: "var(--r-sm)",
            fontSize: 12.5,
            lineHeight: 1.45,
            background: "var(--sky-50)",
            border: "1px solid var(--sky-200)",
            color: "var(--navy-700)",
          }}
        >
          {PLAN_PAYMENT_COPY.clinicAccountTip}
        </div>
      )}
      {save.error && <ErrorBox>{save.error}</ErrorBox>}
    </div>
  );
  if (embedded) {
    return (
      <section style={{ minWidth: 0 }} data-plan-payment-card="" data-embedded="">
        {content}
      </section>
    );
  }
  return (
    <Card style={{ padding: 18 }} data-plan-payment-card="">
      {content}
    </Card>
  );
}
