"use client";

/**
 * BC3 W3 · AUS-U3 (C-AUS1, decisión 33; D-AUS-5/13/14/15; C-AUS10; TP-D8) · plazos y seña POR PROFESIONAL.
 *
 *   - `PractitionerPolicyEditor`: plazo para cancelar, plazo para reprogramar (cada uno «Usar el del consultorio» o
 *     propio) y la seña EN BLOQUE (D-AUS-14: «Usar la del consultorio» o propia completa: modo, tipo y monto). Una sola
 *     action, el form entero (`setPractitionerBookingPolicy`, CAS por `updatedAt`). La seña solo con cobros online; sin
 *     ellos la guardada viaja tal cual. TP-D8: seña con modo ≠ apagado y sin cuenta con la que cobrar → aviso (la action
 *     no lo frena, igual que la del consultorio: el turnero reserva sin cobrar).
 *   - `PractitionerPolicySection`: el editor de plazos y seña + el del cargo (`AbsenceFeeEditor`) + «Así lo ve el
 *     paciente» (C-AUS10, `policyPreviewLines` = resolver único + copy único, sobre los borradores). Lo monta «Mi agenda»
 *     (el propio profesional, `self`) y la lista de Configuración.
 *   - `PractitionerPoliciesCard`: Cancelaciones, seña y ausencias › «Por profesional» (`tenant.sensitive`, D-AUS-15): una
 *     fila por profesional que atiende con el resumen de lo que personalizó. GA SET-2F (C-SET7): **ya no edita**. Antes
 *     «Personalizar» abría la sección en línea y la misma regla tenía dos hogares (esta tarjeta y Mi agenda); ahora cada
 *     fila lleva a la ficha de esa persona (`profesionales#cancelaciones:<id>`), donde se monta el MISMO
 *     `PractitionerPolicySection`. Las actions y su permiso (`tenant.sensitive` para la fila de otro) no cambian.
 *
 * CF6b PSM-U-CFG (C-PSM1, B18): la sección suma, en su propio chunk (`dynamic()`), «Planes: seña y multa» del
 * profesional (`PlanPolicyEditor`, «Usar la del consultorio» o propia EN BLOQUE). La regla viene del loader
 * (`row.planRule` y `clinic.planRule`, C-PSM15 +0); `clinic.planRule === undefined` = loader/fixture sin la regla → no se
 * monta. No entra en «Así lo ve el paciente»: esa vista es la del turno suelto.
 *
 * Permisos: la UI se monta con el gate del loader (General: `tenant.sensitive`; «Mi agenda»: el propio profesional); las
 * actions lo vuelven a exigir. Copy en voseo, sin servicio ni diagnóstico, montos con `formatARS`.
 */
import { useCallback, useEffect, useId, useState } from "react";
import dynamic from "next/dynamic";
import { Card } from "@/components/ui/card";
import { EyebrowLabel } from "@/components/ui/eyebrow";
import { MoneyInput } from "@/components/ui/money-input";
import { PathHintLink } from "@/components/ui/path-hint-link";
import { PATH_HINTS, configTabHref } from "@/lib/path-hints";
import { useSaveAction } from "@/hooks/use-save-action";
import { setPractitionerBookingPolicy } from "@/lib/practitioner-booking-policy";
import type { BookingChargeKind, BookingPaymentMode } from "@/lib/booking-payment-policy-types";
import type {
  ConfiguracionBookingPolicyData,
  ConfiguracionClinicBookingPolicy,
  ConfiguracionPractitionerBookingPolicy,
} from "@/lib/configuracion-page-loader";
import { InlineSave } from "./practitioners/inline-save";
import { FICHA_COPY, fichaHash } from "./practitioners/practitioner-panel-logic";
import { AbsenceFeeEditor } from "./absence-fee-card";
import {
  BOOKING_POLICY_UI_COPY as COPY,
  depositAccountWarning,
  depositSummary,
  feeDraftOf,
  policyFormDirty,
  policyFormDraftOf,
  policyFormInput,
  policyPreviewLines,
  policyWindowMinutes,
  policyWindowOptions,
  practitionerPolicySummary,
  type DepositDraft,
  type DepositDraftErrors,
  type FeeDraft,
  type PolicyFormDraft,
} from "./mi-agenda-logic";
import styles from "../configuracion.module.css";

const SAVE_KEY = "practitioner-policy";

// CF6b PSM-U-CFG (B.0.5): diferido (opciones literales, el transform de Next lo pide).
const PlanPolicyEditor = dynamic(() => import("./plan-policy-card").then((m) => m.PlanPolicyEditor));

const box: React.CSSProperties = {
  border: "1px solid rgba(15,30,51,0.08)",
  borderRadius: "var(--r-sm)",
  padding: 14,
  margin: 0,
  display: "grid",
  gap: 10,
  minWidth: 0,
};
const hint: React.CSSProperties = { fontSize: 12.5, color: "var(--navy-500)", lineHeight: 1.45 };
// ZB-16: sin wrap: a 390 el radio quedaba solo en un renglón y el rótulo caía abajo (el texto largo parte adentro del span).
const radioRow: React.CSSProperties = { display: "flex", alignItems: "center", gap: 8, flexWrap: "nowrap", fontSize: 13, minHeight: 44 };
const errStyle: React.CSSProperties = { fontSize: 12, color: "var(--danger-fg)" };
const warnStyle: React.CSSProperties = {
  padding: "10px 12px",
  borderRadius: "var(--r-sm)",
  background: "var(--warn-bg)",
  border: "1px solid var(--warn-border)",
  color: "var(--warn-fg)",
  fontSize: 13,
  lineHeight: 1.45,
};

const MODES: { value: BookingPaymentMode; label: string }[] = [
  { value: "OFF", label: COPY.depositModeOff },
  { value: "OPTIONAL", label: COPY.depositModeOptional },
  { value: "REQUIRED", label: COPY.depositModeRequired },
];
const KINDS: { value: BookingChargeKind; label: string }[] = [
  { value: "COPAGO", label: COPY.depositKindCopago },
  { value: "FIXED", label: COPY.depositKindFixed },
  { value: "PERCENT", label: COPY.depositKindPercent },
];

export function PractitionerPolicyEditor({
  row,
  clinic,
  self = false,
  readOnly = false,
  onDirtyChange,
  onDraftChange,
}: {
  row: ConfiguracionPractitionerBookingPolicy;
  clinic: ConfiguracionClinicBookingPolicy;
  self?: boolean;
  readOnly?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  onDraftChange?: (d: PolicyFormDraft) => void;
}) {
  const save = useSaveAction({ errorTo: "inline" });
  const pending = save.busy || readOnly;
  const initial = () => policyFormDraftOf(row.policy, clinic.deposit);
  const [draft, setDraft] = useState<PolicyFormDraft>(initial);
  const [errors, setErrors] = useState<DepositDraftErrors>({});
  // La action revalida `/configuracion`: el `updatedAt` nuevo trae la fila guardada.
  const savedKey = row.policy?.updatedAt ?? "none";
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { setDraft(initial()); setErrors({}); }, [savedKey]);

  const ctx = { policy: row.policy, clinicDeposit: clinic.deposit };
  const dirty = policyFormDirty(draft, ctx);
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  useEffect(() => { onDraftChange?.(draft); }, [draft, onDraftChange]);

  const set = (p: Partial<PolicyFormDraft>) => {
    setDraft((d) => ({ ...d, ...p }));
    setErrors({});
    save.clearError();
    save.markEdited(SAVE_KEY);
  };
  const setDeposit = (p: Partial<DepositDraft>) => set({ deposit: { ...draft.deposit, ...p } });

  const submit = async () => {
    if (save.busy || readOnly || !dirty) return;
    const r = policyFormInput(draft, { ...ctx, practitionerId: row.practitionerId });
    if (!r.ok) {
      setErrors(r.errors);
      return;
    }
    await save.run(() => setPractitionerBookingPolicy(r.input), { key: SAVE_KEY });
  };

  const group = useId();
  const serverField = (k: string) => save.fieldErrors?.[k]?.[0] ?? null;
  const fixedErr = errors.fixedCents ?? serverField("deposit.fixedCents");
  const pctErr = errors.percentBps ?? serverField("deposit.percentBps");
  const formErr = fixedErr || pctErr ? null : save.error;
  const d = draft.deposit;
  const effectiveMode: BookingPaymentMode = d.inherit ? (clinic.deposit?.mode ?? "OFF") : d.mode;
  const warning = clinic.deposit ? depositAccountWarning(effectiveMode, row.depositAccountReady, { self }) : null;
  const clinicDepositLabel = clinic.deposit
    ? depositSummary({
        mode: clinic.deposit.mode,
        kind: clinic.deposit.chargeKind,
        fixedCents: clinic.deposit.fixedCents,
        percentBps: clinic.deposit.percentBps,
      })
    : "";

  return (
    <div style={{ display: "grid", gap: 12, minWidth: 0 }} data-practitioner-policy-editor={row.practitionerId}>
      <WindowRow
        label={COPY.cancelLabel}
        hintText={COPY.cancelHint}
        value={draft.cancel}
        clinicMinutes={clinic.cancelMinMinutes}
        own={row.policy?.cancelMinMinutes ?? null}
        onChange={(v) => set({ cancel: v })}
        disabled={pending}
        field="cancel"
      />
      <WindowRow
        label={COPY.rescheduleLabel}
        hintText={COPY.rescheduleHint}
        value={draft.reschedule}
        clinicMinutes={clinic.rescheduleMinMinutes}
        own={row.policy?.rescheduleMinMinutes ?? null}
        onChange={(v) => set({ reschedule: v })}
        disabled={pending}
        field="reschedule"
      />

      {clinic.deposit && (
        <fieldset style={box} data-deposit-editor>
          <legend style={{ fontSize: 13, fontWeight: 700, padding: "0 4px" }}>{COPY.depositTitle}</legend>
          <div role="radiogroup" aria-label={COPY.depositTitle} style={{ display: "grid", gap: 4 }}>
            <label style={radioRow}>
              <input
                type="radio"
                name={`${group}-deposit`}
                checked={d.inherit}
                onChange={() => setDeposit({ inherit: true })}
                disabled={pending}
              />
              <span>
                {COPY.depositInheritPrefix} ({clinicDepositLabel.charAt(0).toLowerCase() + clinicDepositLabel.slice(1)})
              </span>
            </label>
            <label style={radioRow}>
              <input
                type="radio"
                name={`${group}-deposit`}
                checked={!d.inherit}
                onChange={() => setDeposit({ inherit: false })}
                disabled={pending}
              />
              <span>{COPY.depositOwn}</span>
            </label>
          </div>
          {!d.inherit && (
            <div style={{ display: "grid", gap: 10 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                <span style={{ fontWeight: 600 }}>{COPY.depositModeLabel}</span>
                <select
                  className={styles.select}
                  value={d.mode}
                  onChange={(e) => setDeposit({ mode: e.target.value as BookingPaymentMode })}
                  disabled={pending}
                >
                  {MODES.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
                {d.mode !== "OFF" && (
                  <span style={hint} data-deposit-mode-hint>
                    {d.mode === "OPTIONAL" ? COPY.depositModeOptionalHint : COPY.depositModeRequiredHint}
                  </span>
                )}
              </label>
              {d.mode !== "OFF" && (
                <div role="radiogroup" aria-label={COPY.depositKindLabel} style={{ display: "grid", gap: 2 }}>
                  {KINDS.map((k) => (
                    <label key={k.value} style={radioRow}>
                      <input
                        type="radio"
                        name={`${group}-kind`}
                        checked={d.kind === k.value}
                        onChange={() => setDeposit({ kind: k.value })}
                        disabled={pending}
                      />
                      <span>{k.label}</span>
                      {k.value === "FIXED" && d.kind === "FIXED" && (
                        <MoneyInput
                          variant="compact"
                          value={d.fixedCents}
                          onChange={(c) => setDeposit({ fixedCents: c })}
                          ariaLabel={COPY.depositKindFixed}
                          error={fixedErr ?? undefined}
                          disabled={pending}
                          width={140}
                        />
                      )}
                      {k.value === "PERCENT" && d.kind === "PERCENT" && (
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                          <input
                            className={styles.select}
                            inputMode="decimal"
                            value={d.percentText}
                            onChange={(e) => setDeposit({ percentText: e.target.value })}
                            disabled={pending}
                            aria-label={COPY.depositKindPercent}
                            aria-invalid={!!pctErr || undefined}
                            style={{ width: 80, cursor: "text" }}
                          />
                          <span aria-hidden>%</span>
                        </span>
                      )}
                    </label>
                  ))}
                  {pctErr && (
                    <span role="alert" style={errStyle}>
                      {pctErr}
                    </span>
                  )}
                </div>
              )}
              <div style={hint}>{COPY.depositAccountHint}</div>
            </div>
          )}
          {warning && (
            <div role="note" style={warnStyle} data-deposit-account-warning>
              {warning}
            </div>
          )}
        </fieldset>
      )}

      <InlineSave
        dirty={dirty}
        busy={save.isBusy(SAVE_KEY)}
        justSaved={save.justSaved(SAVE_KEY)}
        label={COPY.savePolicy}
        onSave={() => void submit()}
        error={formErr}
      />
    </div>
  );
}

function WindowRow({
  label,
  hintText,
  value,
  clinicMinutes,
  own,
  onChange,
  disabled,
  field,
}: {
  label: string;
  hintText: string;
  value: string;
  clinicMinutes: number | null;
  own: number | null;
  onChange: (v: string) => void;
  disabled: boolean;
  field: string;
}) {
  const hintId = useId();
  return (
    <div className={styles.prefRow} data-wide="" data-policy-field={field}>
      <div className={styles.prefText}>
        <div style={{ fontSize: 14, fontWeight: 600, color: "var(--navy-900)" }}>{label}</div>
        <div id={hintId} style={{ ...hint, marginTop: 2 }}>
          {hintText}
        </div>
      </div>
      <select
        className={styles.select}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        aria-label={label}
        aria-describedby={hintId}
      >
        {policyWindowOptions(clinicMinutes, own).map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/** Plazos y seña + cargo + «Así lo ve el paciente» de UN profesional. */
export function PractitionerPolicySection({
  row,
  clinic,
  self = false,
  readOnly = false,
  onDirtyChange,
}: {
  row: ConfiguracionPractitionerBookingPolicy;
  clinic: ConfiguracionClinicBookingPolicy;
  self?: boolean;
  readOnly?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [policyDraft, setPolicyDraft] = useState<PolicyFormDraft>(() => policyFormDraftOf(row.policy, clinic.deposit));
  const [feeDraft, setFeeDraft] = useState<FeeDraft>(() =>
    feeDraftOf(row.feeRule, { scope: "practitioner", clinic: clinic.feeRule, mpEnabled: clinic.deposit !== null })
  );
  const [policyDirty, setPolicyDirty] = useState(false);
  const [feeDirty, setFeeDirty] = useState(false);
  const [planDirty, setPlanDirty] = useState(false);
  const dirty = policyDirty || feeDirty || planDirty;
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  const onPolicyDraft = useCallback((d: PolicyFormDraft) => setPolicyDraft(d), []);
  const onFeeDraft = useCallback((d: FeeDraft) => setFeeDraft(d), []);

  const cancelEffective = policyWindowMinutes(policyDraft.cancel) ?? clinic.cancelMinMinutes;
  const preview = policyPreviewLines({ practitionerId: row.practitionerId, form: policyDraft, fee: feeDraft, clinic });

  return (
    // C-SET6 / §2.4 `politica.profesional`: el hogar de las reglas de UN profesional es esta sección, la misma por las dos
    // puertas de su ficha (Mi agenda › Cancelaciones y cobros, Profesionales › Cancelaciones y cobros).
    <div
      style={{ display: "grid", gap: 14, minWidth: 0 }}
      data-practitioner-policy-section={row.practitionerId}
      data-set-home="politica.profesional"
    >
      <PractitionerPolicyEditor
        row={row}
        clinic={clinic}
        self={self}
        readOnly={readOnly}
        onDirtyChange={setPolicyDirty}
        onDraftChange={onPolicyDraft}
      />
      <AbsenceFeeEditor
        practitionerId={row.practitionerId}
        own={row.feeRule}
        clinicRule={clinic.feeRule}
        cancelMinMinutes={cancelEffective}
        mpEnabled={clinic.deposit !== null}
        self={self}
        readOnly={readOnly}
        onDirtyChange={setFeeDirty}
        onDraftChange={onFeeDraft}
      />
      <div style={{ ...box, background: "rgba(15,30,51,0.03)" }} data-policy-preview>
        <div style={{ fontSize: 13, fontWeight: 700, color: "var(--navy-900)" }}>{COPY.previewTitle}</div>
        <ul style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 4 }}>
          {preview.map((l) => (
            <li key={l} style={{ fontSize: 13, color: "var(--navy-700)", lineHeight: 1.45 }}>
              {l}
            </li>
          ))}
        </ul>
      </div>
      {clinic.planRule !== undefined && (
        <PlanPolicyEditor
          practitionerId={row.practitionerId}
          own={row.planRule ?? null}
          clinicRule={clinic.planRule}
          cancelMinMinutes={cancelEffective}
          mpEnabled={clinic.deposit !== null}
          accountReady={row.depositAccountReady}
          self={self}
          readOnly={readOnly}
          onDirtyChange={setPlanDirty}
        />
      )}
    </div>
  );
}

/**
 * Cancelaciones, seña y ausencias › «Por profesional»: RESUMEN de cada uno, sin controles (GA SET-2F, C-SET7). Cada fila
 * lleva a la sub-pestaña «Cancelaciones y cobros» de su ficha en Profesionales. `readOnly` y `onDirtyChange` quedan en la
 * firma porque la tarjeta del portal (`portal-settings-card.tsx`) los pasa; un resumen nunca queda con cambios.
 */
export function PractitionerPoliciesCard({
  data,
  onDirtyChange,
}: {
  data: ConfiguracionBookingPolicyData;
  readOnly?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  useEffect(() => { onDirtyChange?.(false); }, [onDirtyChange]);
  const depositEnabled = data.clinic.deposit !== null;

  return (
    <Card style={{ padding: 20, display: "grid", gap: 12, minWidth: 0 }} data-practitioner-policies>
      <div>
        <EyebrowLabel>{COPY.practitionersTitle}</EyebrowLabel>
        <div style={{ ...hint, fontSize: 13, marginTop: 4 }}>{FICHA_COPY.summaryIntro}</div>
      </div>
      {data.practitioners.length === 0 && <div style={hint}>{COPY.practitionersEmpty}</div>}
      <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 8 }}>
        {data.practitioners.map((p) => {
          const effectiveMode: BookingPaymentMode = p.policy?.deposit?.mode ?? data.clinic.deposit?.mode ?? "OFF";
          const warning = depositEnabled ? depositAccountWarning(effectiveMode, p.depositAccountReady, { self: false }) : null;
          return (
            <li key={p.practitionerId} style={{ ...box, gap: 8 }} data-policy-row={p.practitionerId}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 14, fontWeight: 600, color: "var(--navy-900)" }}>{p.name}</div>
                  <div style={hint}>{practitionerPolicySummary(p, depositEnabled)}</div>
                </div>
                {/* C-SET6: enlace al hogar (la ficha), sin controles propios. Dentro de Configuración el click cambia
                    de pestaña con el dirty-guard (`goTo`) y la ficha elige a esta persona por el `#`. */}
                <span data-set-link="politica.profesional" style={{ fontSize: 13, display: "inline-flex", alignItems: "center", minHeight: 44 }}>
                  <PathHintLink
                    hint={{
                      label: FICHA_COPY.summaryLink(p.name),
                      within: PATH_HINTS.profesionales.within,
                      href: configTabHref("profesionales", fichaHash("cancelaciones", p.practitionerId)),
                    }}
                  />
                </span>
              </div>
              {warning && (
                <div role="note" style={warnStyle}>
                  {p.name}: {warning}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
