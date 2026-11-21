"use client";

/**
 * BC3 W3 · AUS-U3 (C-AUS1, decisiones 15, 18 y 33; D-AUS-15/22) · el CARGO POR AUSENCIA en Configuración y «Mi agenda».
 *
 *   - `AbsenceFeeEditor`: el editor de UNA multa vigente. Del consultorio (`practitionerId` null) o de un profesional, con
 *     «Usar el del consultorio» / «Propio». Fijo o %, por ausente y/o por cancelación tardía, link de Mercado Pago sí/no.
 *     Cambiar = «Guardar cargo» abre una versión nueva desde ahora (`setAbsenceFeeRule`, cerrar + abrir bajo lock, CAS por
 *     `expectedOpenId`); volver a heredar = `inheritAbsenceFeeRule` (cierra la propia). El historial no se edita: la regla
 *     de un turno es la versión que cubre su `createdAt` (C-AUS1), y eso lo dice la nota de la tarjeta. CF6a MH-U
 *     (C-MH3): «Ver cambios» abre esas versiones (solo lectura) desde un chunk diferido (`absence-fee-history.tsx`).
 *   - `AbsenceFeeCard`: la tarjeta del consultorio (General, debajo de «Portal del paciente», `tenant.sensitive`). Nace
 *     APAGADA (D-AUS-22): sin fila no hay cargo, y apagada sin fila no escribe nada.
 *
 * El borrador y qué guardar son puros (`feeDraftOf` / `feeSaveOf` de `mi-agenda-logic.ts`, mismos zod que las actions).
 * El monto viaja siempre (CHECK de M33): apagado sin monto escrito, el último válido. «Mandar un link de pago» solo se
 * ofrece con cobros online (sin MP no hay link; el cargo se cobra a mano). Sin servicio, profesional ni diagnóstico en el
 * copy (C-AUS8). Guardado en línea (`InlineSave`, sin toast) y dirty-guard por `onDirtyChange`, como la anticipación.
 */
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EyebrowLabel } from "@/components/ui/eyebrow";
import { MoneyInput } from "@/components/ui/money-input";
import { Switch } from "@/components/ui/switch";
import { useSaveAction } from "@/hooks/use-save-action";
import { inheritAbsenceFeeRule, setAbsenceFeeRule } from "@/lib/absence-fee-rules";
import { windowDuration } from "@/lib/window-duration";
import type { AbsenceFeeRuleView } from "@/lib/practitioner-booking-policy-types";
import type { ConfiguracionClinicBookingPolicy } from "@/lib/configuracion-page-loader";
import { InlineSave } from "./practitioners/inline-save";
import { ScopeTag } from "../scope-tag";
import {
  BOOKING_POLICY_UI_COPY as COPY,
  feeDraftOf,
  feeRuleSummary,
  feeSaveOf,
  type FeeDraft,
  type FeeDraftErrors,
} from "./mi-agenda-logic";
import styles from "../configuracion.module.css";

const SAVE_KEY = "absence-fee";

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

// CF6a MH-U (C-MH3): copy del botón del historial. Literales acá (y no importados del chunk de la lista) para que el
// editor no arrastre ese módulo; el de error es el mismo texto que `ABSENCE_FEE_HISTORY_COPY.loadFailed`.
const HISTORY_SHOW = "Ver cambios";
const HISTORY_HIDE = "Ocultar cambios";
const HISTORY_LOADING = "Cargando cambios…";
const HISTORY_CHUNK_FAILED = "No pudimos cargar los cambios. Probá de nuevo.";
/** ZB-8: el mismo «Probar de nuevo» que el error de la lista (`absence-fee-history.tsx`). */
const HISTORY_RETRY = "Probar de nuevo";
type HistoryComponent = React.ComponentType<{ practitionerId: string | null; id?: string }>;

export function AbsenceFeeEditor({
  practitionerId,
  own,
  clinicRule,
  cancelMinMinutes,
  mpEnabled,
  self = false,
  readOnly = false,
  onDirtyChange,
  onDraftChange,
}: {
  /** null = la del consultorio. */
  practitionerId: string | null;
  /** La versión vigente propia del alcance (null = no hay). */
  own: AbsenceFeeRuleView | null;
  /** La vigente del consultorio (para «Usar el del consultorio (…)» de un profesional). */
  clinicRule: AbsenceFeeRuleView | null;
  /** Plazo para cancelar efectivo (para el «si cancela con menos de …»; null = sin plazo, no hay tardías). */
  cancelMinMinutes: number | null;
  /** Cobros online prendidos: se ofrece el link de Mercado Pago. */
  mpEnabled: boolean;
  /** «Mi agenda» (segunda persona). */
  self?: boolean;
  readOnly?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  /** Para la vista previa del aviso al paciente (la arma quien lo monta). */
  onDraftChange?: (d: FeeDraft) => void;
}) {
  const scope = practitionerId === null ? "clinic" : "practitioner";
  const save = useSaveAction({ errorTo: "inline" });
  const pending = save.busy || readOnly;
  const initial = () => feeDraftOf(own, { scope, clinic: clinicRule, mpEnabled });
  const [draft, setDraft] = useState<FeeDraft>(initial);
  const [errors, setErrors] = useState<FeeDraftErrors>({});
  // La action revalida `/configuracion`: cuando llega la versión nueva (otro id), el borrador vuelve a lo guardado.
  const savedKey = `${own?.id ?? "none"}|${clinicRule?.id ?? "none"}`;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { setDraft(initial()); setErrors({}); }, [savedKey]);

  const ctx = { practitionerId, own, clinic: clinicRule };
  const plan = feeSaveOf(draft, ctx);
  const dirty = plan.kind !== "none";
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  useEffect(() => { onDraftChange?.(draft); }, [draft, onDraftChange]);

  const set = (p: Partial<FeeDraft>) => {
    setDraft((d) => ({ ...d, ...p }));
    setErrors({});
    save.clearError();
    save.markEdited(SAVE_KEY);
  };

  const submit = async () => {
    if (save.busy || readOnly) return;
    const p = feeSaveOf(draft, ctx);
    if (p.kind === "none") return;
    if (p.kind === "invalid") {
      setErrors(p.errors);
      return;
    }
    if (p.kind === "inherit") {
      await save.run(() => inheritAbsenceFeeRule(p.input), { key: SAVE_KEY });
      return;
    }
    await save.run(() => setAbsenceFeeRule(p.input), { key: SAVE_KEY });
  };

  const group = useId();
  const serverField = (k: string) => save.fieldErrors?.[k]?.[0] ?? null;
  const fixedErr = errors.fixedCents ?? serverField("fixedCents");
  const pctErr = errors.percentBps ?? serverField("percentBps");
  const triggersErr = errors.onNoShow ?? serverField("onNoShow");
  const formErr = fixedErr || pctErr || triggersErr ? null : save.error;
  const showForm = scope === "clinic" || !draft.inherit;
  const lateLabel =
    cancelMinMinutes == null
      ? COPY.feeOnLateCancel
      : cancelMinMinutes === 0
        ? "Si cancela después del horario del turno"
        : `${COPY.feeOnLateCancel} (con menos de ${windowDuration(cancelMinMinutes)})`;
  const saveLabel = plan.kind === "inherit" ? COPY.saveFeeInherit : COPY.saveFee;

  // CF6a MH-U (C-MH3): «Ver cambios». La lista vive en su propio chunk y se trae con `import()` AL TOCAR el botón: antes
  // no hay JS de la lista ni pedido al server (C-MH1, `[CF6-MH-U1]`). Se monta acá, dentro del editor, así Configuración
  // (consultorio y por profesional) y «Mi agenda» lo tienen con un solo montaje. Es una lectura: no pasa por
  // `useSaveAction` y no depende de `readOnly` (el historial no se edita).
  const historyId = useId();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [History, setHistory] = useState<HistoryComponent | null>(null);
  const [historyChunkFailed, setHistoryChunkFailed] = useState(false);
  // ZB-8 (CF6a; MH-U-H2): la carga del chunk es su propia función para que «Probar de nuevo» la reintente sin cerrar y
  // volver a abrir. Sigue sin pedirse hasta el primer toque (`[CF6-MH-U1]`).
  const loadHistory = async () => {
    setHistoryChunkFailed(false);
    try {
      const m = await import("./absence-fee-history");
      setHistory(() => m.AbsenceFeeHistory);
    } catch {
      // Sin red (o un deploy nuevo que borró el chunk viejo): se avisa con «Probar de nuevo».
      setHistoryChunkFailed(true);
    }
  };
  const toggleHistory = async () => {
    if (historyOpen) {
      setHistoryOpen(false);
      return;
    }
    setHistoryOpen(true);
    if (History) return;
    await loadHistory();
  };

  return (
    <fieldset style={box} data-fee-editor={scope} data-fee-active={draft.active && showForm ? "on" : "off"}>
      <legend style={{ fontSize: 13, fontWeight: 700, padding: "0 4px" }}>{COPY.feeTitle}</legend>
      {scope === "practitioner" && (
        <div role="radiogroup" aria-label={COPY.feeTitle} style={{ display: "grid", gap: 4 }}>
          <label style={radioRow}>
            <input
              type="radio"
              name={`${group}-scope`}
              checked={draft.inherit}
              onChange={() => set({ inherit: true })}
              disabled={pending}
            />
            <span>
              {COPY.feeInheritPrefix} ({feeRuleSummary(clinicRule, cancelMinMinutes).toLowerCase()})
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
            <span>{COPY.feeOwn}</span>
          </label>
        </div>
      )}

      {showForm && (
        <div style={{ display: "grid", gap: 10 }} data-fee-form>
          <label style={{ display: "flex", alignItems: "center", gap: 10, cursor: pending ? "default" : "pointer" }}>
            <Switch on={draft.active} onChange={() => set({ active: !draft.active })} disabled={pending} aria-label={COPY.feeActive} />
            <span style={{ fontSize: 13, fontWeight: 600, color: "var(--navy-900)" }}>{COPY.feeActive}</span>
          </label>

          {draft.active && (
            <>
              <div role="group" aria-label="Cuándo se cobra" style={{ display: "grid", gap: 2 }}>
                <label style={radioRow}>
                  <input type="checkbox" checked={draft.onNoShow} onChange={() => set({ onNoShow: !draft.onNoShow })} disabled={pending} />
                  <span>{COPY.feeOnNoShow}</span>
                </label>
                <label style={radioRow}>
                  <input
                    type="checkbox"
                    checked={draft.onLateCancel}
                    onChange={() => set({ onLateCancel: !draft.onLateCancel })}
                    disabled={pending}
                  />
                  <span>{lateLabel}</span>
                </label>
                {draft.onLateCancel && cancelMinMinutes == null && <div style={hint}>{COPY.feeLateNeedsWindow}</div>}
                {triggersErr && (
                  <span role="alert" style={errStyle}>
                    {triggersErr}
                  </span>
                )}
              </div>

              <div role="radiogroup" aria-label={COPY.feeAmountLabel} style={{ display: "grid", gap: 2 }}>
                <label style={radioRow}>
                  <input
                    type="radio"
                    name={`${group}-kind`}
                    checked={draft.amountKind === "FIXED"}
                    onChange={() => set({ amountKind: "FIXED" })}
                    disabled={pending}
                  />
                  <span>{COPY.feeKindFixed}</span>
                  {draft.amountKind === "FIXED" && (
                    <MoneyInput
                      variant="compact"
                      value={draft.fixedCents}
                      onChange={(c) => set({ fixedCents: c })}
                      ariaLabel={COPY.feeKindFixed}
                      error={fixedErr ?? undefined}
                      disabled={pending}
                      width={140}
                    />
                  )}
                </label>
                <label style={radioRow}>
                  <input
                    type="radio"
                    name={`${group}-kind`}
                    checked={draft.amountKind === "PERCENT"}
                    onChange={() => set({ amountKind: "PERCENT" })}
                    disabled={pending}
                  />
                  <span>{COPY.feeKindPercent}</span>
                  {draft.amountKind === "PERCENT" && (
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <input
                        className={styles.select}
                        inputMode="decimal"
                        value={draft.percentText}
                        onChange={(e) => set({ percentText: e.target.value })}
                        disabled={pending}
                        aria-label={COPY.feeKindPercent}
                        aria-invalid={!!pctErr || undefined}
                        style={{ width: 80, cursor: "text" }}
                      />
                      <span aria-hidden>%</span>
                    </span>
                  )}
                </label>
                {pctErr && (
                  <span role="alert" style={errStyle}>
                    {pctErr}
                  </span>
                )}
              </div>

              {mpEnabled && (
                <label style={{ display: "flex", alignItems: "flex-start", gap: 10, cursor: pending ? "default" : "pointer" }}>
                  <Switch
                    on={draft.chargeViaMp}
                    onChange={() => set({ chargeViaMp: !draft.chargeViaMp })}
                    disabled={pending}
                    aria-label={COPY.feeViaMp}
                  />
                  <span style={{ display: "grid", gap: 2 }}>
                    <span style={{ fontSize: 13, fontWeight: 600, color: "var(--navy-900)" }}>{COPY.feeViaMp}</span>
                    <span style={hint}>{COPY.feeViaMpHint}</span>
                  </span>
                </label>
              )}
              <div style={hint}>{COPY.feeDepositNote}</div>
            </>
          )}
          {!draft.active && scope === "practitioner" && (
            <div style={hint}>{self ? "No se te cobra cargo a tus pacientes." : "No se les cobra cargo a sus pacientes."}</div>
          )}
        </div>
      )}

      <InlineSave
        dirty={dirty}
        busy={save.isBusy(SAVE_KEY)}
        justSaved={save.justSaved(SAVE_KEY)}
        label={saveLabel}
        onSave={() => void submit()}
        error={formErr}
      />

      <div style={{ display: "grid", gap: 8, minWidth: 0 }} data-fee-history-toggle>
        <div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => void toggleHistory()}
            aria-expanded={historyOpen}
            aria-controls={historyOpen ? historyId : undefined}
          >
            {historyOpen ? HISTORY_HIDE : HISTORY_SHOW}
          </Button>
        </div>
        {historyOpen && History && <History practitionerId={practitionerId} id={historyId} />}
        {historyOpen && !History && !historyChunkFailed && (
          <div id={historyId} style={hint} role="status">
            {HISTORY_LOADING}
          </div>
        )}
        {historyOpen && !History && historyChunkFailed && (
          <div id={historyId} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, minWidth: 0 }}>
            <span role="alert" style={errStyle}>
              {HISTORY_CHUNK_FAILED}
            </span>
            <Button type="button" variant="ghost" size="sm" onClick={() => void loadHistory()}>
              {HISTORY_RETRY}
            </Button>
          </div>
        )}
      </div>
    </fieldset>
  );
}

/**
 * «Cargo por ausencia» del consultorio, con su historial. GA SET-2C (§2.2, §2.4): vive en «Cancelaciones, seña y
 * ausencias» (`id="cargo"`, lo pone `PortalSettingsCard`), es el hogar único del cargo del consultorio (C-SET6, `cargo`)
 * y dice su alcance. El editor y su guardado no cambian.
 */
export function AbsenceFeeCard({
  clinic,
  readOnly = false,
  onDirtyChange,
}: {
  clinic: ConfiguracionClinicBookingPolicy;
  readOnly?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  return (
    <Card style={{ padding: 20, display: "grid", gap: 12, minWidth: 0 }} data-absence-fee-card data-set-home="cargo">
      <div>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
          <EyebrowLabel>{COPY.feeTitle}</EyebrowLabel>
          <ScopeTag scope="consultorio" />
        </div>
        <div style={{ ...hint, fontSize: 13, marginTop: 4 }}>{COPY.feeClinicIntro}</div>
      </div>
      <div role="note" style={{ ...hint, color: "var(--navy-700)" }}>
        {COPY.feeClinicNote}
      </div>
      <AbsenceFeeEditor
        practitionerId={null}
        own={clinic.feeRule}
        clinicRule={clinic.feeRule}
        cancelMinMinutes={clinic.cancelMinMinutes}
        mpEnabled={clinic.deposit !== null}
        readOnly={readOnly}
        onDirtyChange={onDirtyChange}
      />
    </Card>
  );
}
