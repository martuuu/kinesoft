"use client";

/**
 * CF6b W3 · PSM-U-CFG (M38, ADR-052; `wip-20/cf6-design-psm.md` §B.3 C-PSM1/C-PSM15, §B.4 B3/B18) · la REGLA DEL PLAN
 * (seña del plan y cargo por ausencia de las sesiones del plan, juntas) en Configuración y «Mi agenda».
 *
 *   - `PlanPolicyEditor`: el editor de UNA regla vigente, del consultorio (`practitionerId` null) o de un profesional, con
 *     «Usar la del consultorio» / «Propia» (la propia manda EN BLOQUE: seña y multa juntas, D-CF6-B3). Seña NONE / FIXED /
 *     PERCENT del total pactado; multa NONE / FIXED / PERCENT del precio de la sesión, por ausente y/o cancelación tardía;
 *     «Cobrar por Mercado Pago» solo con cobros online. Guardar = `setPlanPolicyRule` (cerrar + abrir bajo el lock
 *     `kinesoft:planpol`, CAS por `expectedOpenId` = la vigente que se vio); volver a heredar = `inheritPlanPolicyRule`.
 *     Un conflicto del CAS sale abajo del botón y pide recargar: nunca pisa en silencio.
 *   - `PlanPolicyCard`: la tarjeta del consultorio (General, debajo de «Cargo por ausencia», `tenant.sensitive`).
 *
 * Bytes (B.0.5): este módulo se monta SIEMPRE con `dynamic()` (`portal-settings-card.tsx` y
 * `practitioner-policy-editor.tsx`): no suma al first load de Configuración ni toca `components/ui`, `lib/format` ni los
 * hooks comunes. El loader ya trae la regla en el tercer `json_agg` (C-PSM15, +0 sentencias): acá no se pide nada.
 * El borrador y qué guardar son puros (`plan-policy-logic.ts`). Guardado en línea (`InlineSave`, sin toast) por
 * `useSaveAction` y dirty-guard por `onDirtyChange`, como el cargo por ausencia.
 */
import { useEffect, useId, useState } from "react";
import { Card } from "@/components/ui/card";
import { EyebrowLabel } from "@/components/ui/eyebrow";
import { MoneyInput } from "@/components/ui/money-input";
import { Switch } from "@/components/ui/switch";
import { useSaveAction } from "@/hooks/use-save-action";
import type {
  InheritPlanPolicyRuleInput,
  PlanDepositKind,
  PlanFeeKind,
  PlanPolicyRuleInput,
  PlanPolicyRuleView,
} from "@/lib/plan-policy-types";
import type { ConfiguracionClinicBookingPolicy } from "@/lib/configuracion-page-loader";
import { InlineSave } from "./practitioners/inline-save";
import { ScopeTag } from "../scope-tag";
import {
  PLAN_POLICY_UI_COPY as COPY,
  planLateCancelLabel,
  planPolicyDraftOf,
  planPolicySaveOf,
  planPolicyServerErrors,
  planPolicySummary,
  type PlanPolicyDraft,
  type PlanPolicyDraftErrors,
} from "./plan-policy-logic";
import styles from "../configuracion.module.css";

const SAVE_KEY = "plan-policy";

// Las actions se traen AL GUARDAR (`import()`, el patrón de `use-refund-charge.tsx` y del panel del plan): el chunk de la
// tarjeta no arrastra la referencia de `lib/plan-policy` hasta que alguien guarda, y montar la tarjeta (o el chunk, en
// los render tests que resuelven `dynamic()` al importar) no evalúa el módulo de las actions.
const setRuleAction = async (i: PlanPolicyRuleInput) => (await import("@/lib/plan-policy")).setPlanPolicyRule(i);
const inheritRuleAction = async (i: InheritPlanPolicyRuleInput) => (await import("@/lib/plan-policy")).inheritPlanPolicyRule(i);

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
// Mismo criterio que ZB-16 del cargo por ausencia: sin wrap, el texto largo parte adentro del span (390 px).
const radioRow: React.CSSProperties = { display: "flex", alignItems: "center", gap: 8, flexWrap: "nowrap", fontSize: 13, minHeight: 44 };
const errStyle: React.CSSProperties = { fontSize: 12, color: "var(--danger-fg)" };
const subTitle: React.CSSProperties = { fontSize: 13, fontWeight: 600, color: "var(--navy-900)" };

type Kind = "NONE" | "FIXED" | "PERCENT";

/** Un bloque «Sin … / Monto fijo / Porcentaje …» (la seña y la multa usan el mismo). */
function AmountChoice({
  name,
  label,
  kind,
  labels,
  fixedCents,
  percentText,
  fixedErr,
  pctErr,
  disabled,
  onKind,
  onFixed,
  onPercent,
  field,
}: {
  name: string;
  label: string;
  kind: Kind;
  labels: Record<Kind, string>;
  fixedCents: number | null;
  percentText: string;
  fixedErr: string | null;
  pctErr: string | null;
  disabled: boolean;
  onKind: (k: Kind) => void;
  onFixed: (c: number | null) => void;
  onPercent: (t: string) => void;
  field: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} style={{ display: "grid", gap: 2 }} data-plan-policy-field={field}>
      <div style={subTitle}>{label}</div>
      {(["NONE", "FIXED", "PERCENT"] as const).map((k) => (
        <label key={k} style={radioRow}>
          <input type="radio" name={name} checked={kind === k} onChange={() => onKind(k)} disabled={disabled} />
          <span>{labels[k]}</span>
          {k === "FIXED" && kind === "FIXED" && (
            <MoneyInput
              variant="compact"
              value={fixedCents}
              onChange={onFixed}
              ariaLabel={`${label}: ${labels.FIXED}`}
              error={fixedErr ?? undefined}
              disabled={disabled}
              width={140}
            />
          )}
          {k === "PERCENT" && kind === "PERCENT" && (
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <input
                className={styles.select}
                inputMode="decimal"
                value={percentText}
                onChange={(e) => onPercent(e.target.value)}
                disabled={disabled}
                aria-label={`${label}: ${labels.PERCENT}`}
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
      {/* ZB-10 (CF6b ZF2): el error del monto fijo lo pinta `MoneyInput` compact (con `role="alert"`); repetirlo acá lo
          mostraba dos veces y el lector de pantalla lo anunciaba dos veces (`AbsenceFeeCard` tampoco lo repite). */}
    </div>
  );
}

export function PlanPolicyEditor({
  practitionerId,
  own,
  clinicRule,
  cancelMinMinutes,
  mpEnabled,
  accountReady = null,
  self = false,
  readOnly = false,
  onDirtyChange,
}: {
  /** null = la del consultorio. */
  practitionerId: string | null;
  /** La versión vigente propia del alcance (null = no hay). */
  own: PlanPolicyRuleView | null;
  /** La vigente del consultorio (para «Usar la del consultorio (…)» de un profesional). */
  clinicRule: PlanPolicyRuleView | null;
  /** Plazo efectivo para cancelar (para «si cancela con menos de …»; null = sin plazo, no hay tardías). */
  cancelMinMinutes: number | null;
  /** Cobros online prendidos: se ofrece «Cobrar por Mercado Pago». */
  mpEnabled: boolean;
  /**
   * ZB-11: el profesional tiene con qué cobrar online (su cuenta o la que presta el consultorio; `depositAccountReady`
   * del loader). `false` + «Cobrar por Mercado Pago» → aviso de que el portal va a decir «Se paga en el consultorio».
   * null / sin pasar (consultorio) = no se avisa.
   */
  accountReady?: boolean | null;
  /** «Mi agenda» (segunda persona). */
  self?: boolean;
  readOnly?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const scope = practitionerId === null ? "clinic" : "practitioner";
  const save = useSaveAction({ errorTo: "none" });
  const pending = save.busy || readOnly;
  const initial = () => planPolicyDraftOf(own, { scope, clinic: clinicRule, mpEnabled });
  const [draft, setDraft] = useState<PlanPolicyDraft>(initial);
  const [errors, setErrors] = useState<PlanPolicyDraftErrors>({});
  // La action revalida `/configuracion`: cuando llega la versión nueva (otro id), el borrador vuelve a lo guardado.
  const savedKey = `${own?.id ?? "none"}|${clinicRule?.id ?? "none"}`;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { setDraft(initial()); setErrors({}); }, [savedKey]);

  const ctx = { practitionerId, own, clinic: clinicRule };
  const plan = planPolicySaveOf(draft, ctx);
  const dirty = plan.kind !== "none";
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const set = (p: Partial<PlanPolicyDraft>) => {
    setDraft((d) => ({ ...d, ...p }));
    setErrors({});
    save.markEdited(SAVE_KEY);
  };

  const submit = async () => {
    if (save.busy || readOnly) return;
    const p = planPolicySaveOf(draft, ctx);
    if (p.kind === "none") return;
    if (p.kind === "invalid") {
      setErrors(p.errors);
      return;
    }
    const r =
      p.kind === "inherit"
        ? await save.run(() => inheritRuleAction(p.input), { key: SAVE_KEY })
        : await save.run(() => setRuleAction(p.input), { key: SAVE_KEY });
    // Conflicto del CAS, permiso o solo lectura → abajo del botón; un error de zod → al lado del campo.
    if (r.kind === "rejected") setErrors(planPolicyServerErrors(r));
    else if (r.kind === "thrown") setErrors({ form: r.error });
  };

  const group = useId();
  const showForm = scope === "clinic" || !draft.inherit;
  const off = draft.depositKind === "NONE" && draft.feeKind === "NONE";
  const saveLabel = plan.kind === "inherit" ? COPY.saveInherit : COPY.save;
  // ZB-11: vale también heredando (la del consultorio con MP rige para este profesional igual).
  const noAccount = mpEnabled && !off && draft.chargeViaMp && accountReady === false;

  return (
    <fieldset style={box} data-plan-policy-editor={scope} data-plan-policy-off={showForm && off ? "on" : "off"}>
      <legend style={{ fontSize: 13, fontWeight: 700, padding: "0 4px" }}>{COPY.title}</legend>
      {scope === "practitioner" && (
        <div role="radiogroup" aria-label={COPY.title} style={{ display: "grid", gap: 4 }}>
          <label style={radioRow}>
            <input
              type="radio"
              name={`${group}-scope`}
              checked={draft.inherit}
              onChange={() => set({ inherit: true })}
              disabled={pending}
            />
            <span>
              {COPY.inheritPrefix} ({planPolicySummary(clinicRule)})
            </span>
          </label>
          <label style={radioRow}>
            <input
              type="radio"
              name={`${group}-scope`}
              checked={!draft.inherit}
              onChange={() => set({ inherit: false })}
              disabled={pending}
            />
            <span>{COPY.own}</span>
          </label>
        </div>
      )}

      {showForm && (
        <div style={{ display: "grid", gap: 12 }} data-plan-policy-form>
          <AmountChoice
            name={`${group}-deposit`}
            label={COPY.depositTitle}
            kind={draft.depositKind}
            labels={{ NONE: COPY.depositNone, FIXED: COPY.depositFixed, PERCENT: COPY.depositPercent }}
            fixedCents={draft.depositFixedCents}
            percentText={draft.depositPercentText}
            fixedErr={errors.depositFixedCents ?? null}
            pctErr={errors.depositPercentBps ?? null}
            disabled={pending}
            onKind={(k) => set({ depositKind: k as PlanDepositKind })}
            onFixed={(c) => set({ depositFixedCents: c })}
            onPercent={(t) => set({ depositPercentText: t })}
            field="deposit"
          />
          {draft.depositKind !== "NONE" && <div style={hint}>{COPY.depositHint}</div>}

          <AmountChoice
            name={`${group}-fee`}
            label={COPY.feeTitle}
            kind={draft.feeKind}
            labels={{ NONE: COPY.feeNone, FIXED: COPY.feeFixed, PERCENT: COPY.feePercent }}
            fixedCents={draft.feeFixedCents}
            percentText={draft.feePercentText}
            fixedErr={errors.feeFixedCents ?? null}
            pctErr={errors.feePercentBps ?? null}
            disabled={pending}
            onKind={(k) => set({ feeKind: k as PlanFeeKind })}
            onFixed={(c) => set({ feeFixedCents: c })}
            onPercent={(t) => set({ feePercentText: t })}
            field="fee"
          />
          {draft.feeKind !== "NONE" && (
            <>
              <div role="group" aria-label={COPY.feeWhen} style={{ display: "grid", gap: 2 }} data-plan-policy-field="triggers">
                <label style={radioRow}>
                  <input
                    type="checkbox"
                    checked={draft.feeOnNoShow}
                    onChange={() => set({ feeOnNoShow: !draft.feeOnNoShow })}
                    disabled={pending}
                  />
                  <span>{COPY.feeOnNoShow}</span>
                </label>
                <label style={radioRow}>
                  <input
                    type="checkbox"
                    checked={draft.feeOnLateCancel}
                    onChange={() => set({ feeOnLateCancel: !draft.feeOnLateCancel })}
                    disabled={pending}
                  />
                  <span>{planLateCancelLabel(cancelMinMinutes)}</span>
                </label>
                {draft.feeOnLateCancel && cancelMinMinutes == null && <div style={hint}>{COPY.feeLateNeedsWindow}</div>}
                {errors.feeOnNoShow && (
                  <span role="alert" style={errStyle}>
                    {errors.feeOnNoShow}
                  </span>
                )}
              </div>
              <div style={hint}>{COPY.feeHint}</div>
            </>
          )}

          {mpEnabled && !off && (
            <label style={{ display: "flex", alignItems: "flex-start", gap: 10, cursor: pending ? "default" : "pointer" }}>
              <Switch
                on={draft.chargeViaMp}
                onChange={() => set({ chargeViaMp: !draft.chargeViaMp })}
                disabled={pending}
                aria-label={COPY.viaMp}
              />
              <span style={{ display: "grid", gap: 2 }}>
                <span style={subTitle}>{COPY.viaMp}</span>
                <span style={hint}>{COPY.viaMpHint}</span>
              </span>
            </label>
          )}
          {off && scope === "practitioner" && <div style={hint}>{self ? COPY.offSelf : COPY.offOther}</div>}
        </div>
      )}
      {noAccount && (
        <div role="note" data-plan-policy-no-account="" style={{ ...hint, color: "var(--warn-fg)" }}>
          {self ? COPY.noAccountSelf : COPY.noAccountOther}
        </div>
      )}

      <InlineSave
        dirty={dirty}
        busy={save.isBusy(SAVE_KEY)}
        justSaved={save.justSaved(SAVE_KEY)}
        label={saveLabel}
        onSave={() => void submit()}
        error={errors.form ?? null}
      />
    </fieldset>
  );
}

/**
 * «Planes: seña y multa» del consultorio (B18). GA SET-2C (§2.2): en «Cancelaciones, seña y ausencias» va `embedded`,
 * como segunda pieza de la tarjeta «Planes» (la primera es «Cobro de planes»): sin tarjeta propia, con un subtítulo, y
 * el alcance lo dice la tarjeta de afuera. Sin `embedded`, la tarjeta suelta de siempre, con su alcance. Es el hogar
 * único de la regla del plan del consultorio (C-SET6, `planes.regla`); el editor y su guardado no cambian.
 */
const EMBEDDED_TITLE = "Seña y multa de los planes";

export function PlanPolicyCard({
  clinic,
  readOnly = false,
  onDirtyChange,
  embedded = false,
}: {
  clinic: ConfiguracionClinicBookingPolicy;
  readOnly?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  embedded?: boolean;
}) {
  const content = (
    <div style={{ display: "grid", gap: 12, minWidth: 0 }} data-set-home="planes.regla">
      {embedded ? (
        <div>
          <h3 style={{ margin: 0, fontSize: 14, fontWeight: 700, color: "var(--navy-900)" }}>{EMBEDDED_TITLE}</h3>
          <div style={{ ...hint, fontSize: 13, marginTop: 4 }}>{COPY.clinicIntro}</div>
        </div>
      ) : (
        <div>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
            <EyebrowLabel>{COPY.title}</EyebrowLabel>
            <ScopeTag scope="consultorio" />
          </div>
          <div style={{ ...hint, fontSize: 13, marginTop: 4 }}>{COPY.clinicIntro}</div>
        </div>
      )}
      <div role="note" style={{ ...hint, color: "var(--navy-700)" }}>
        {COPY.clinicNote}
      </div>
      <PlanPolicyEditor
        practitionerId={null}
        own={clinic.planRule ?? null}
        clinicRule={clinic.planRule ?? null}
        cancelMinMinutes={clinic.cancelMinMinutes}
        mpEnabled={clinic.deposit !== null}
        readOnly={readOnly}
        onDirtyChange={onDirtyChange}
      />
    </div>
  );
  if (embedded) {
    return (
      <section style={{ minWidth: 0 }} data-plan-policy-card data-embedded="">
        {content}
      </section>
    );
  }
  return (
    <Card style={{ padding: 20, minWidth: 0 }} data-plan-policy-card>
      {content}
    </Card>
  );
}
