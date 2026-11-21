"use client";

/**
 * [PP-STAFF1] Configuración › General › «Portal del paciente» (plan §33: R10/E9, G2; §5.5 W3).
 *
 * Al lado de «Funciones del consultorio» (donde vive el switch «Turnos online») y con el mismo permiso
 * (`tenant.sensitive`: sin él la tarjeta no se monta, el server lo exige igual). Tres valores de `Tenant` (M27):
 *  - Cancelar un turno: `portalCancelMinMinutes` (presets 2/12/24/48/72 h; «Apagado» = NULL);
 *  - Cambiar día y horario: `portalRescheduleMinMinutes` (mismos presets);
 *  - Aviso el día del turno: `patientDayReminderHour` (7, 8 o 9 h; «Apagado» = NULL).
 *
 * Cada fila dice qué ve el PACIENTE con el valor elegido (el copy cambia con el borrador, antes de guardar): el plazo es
 * una regla de plata (el reintegro de la seña sale solo dentro del plazo) y se tiene que entender sin ir al portal.
 *
 * R10: al deploy los dos plazos están en NULL. Mientras sigan así, la tarjeta abre con el aviso «Configurá los plazos del
 * portal» (el mismo texto que el aviso descartable de Inicio, `portal-windows-notice.tsx`). Acá no se descarta: es el
 * lugar donde se resuelve, y desaparece solo al prender uno de los dos.
 *
 * Inline (sin Drawer), como «Reglas de la agenda»: tres `<select>` y un botón; `useSaveAction` con su key (`portal`),
 * «Guardado ✓» en el botón, sin toast. Dirty-guard del shell por `onDirtyChange` (CF-ZF4 · B18).
 *
 * BC3 AUS-U3 (C-AUS1, decisiones 15 y 33; D-AUS-15/22): con `bookingPolicy` (el loader lo manda con el mismo gate que
 * esta tarjeta) se montan debajo, en un chunk diferido, «Cargo por ausencia» del consultorio (`AbsenceFeeCard`, nace
 * apagado) y «Por profesional» (`PractitionerPoliciesCard`: plazos, seña y cargo de cada uno con «Usar la del
 * consultorio»). Los plazos de ESTA tarjeta son los que hereda cada profesional sin override. El dirty-guard sube el OR.
 *
 * CF6b PSM-U-CFG (C-PSM1, B18): debajo de «Cargo por ausencia», también diferida, «Planes: seña y multa» del consultorio
 * (`PlanPolicyCard`). La regla viene en `bookingPolicy.clinic.planRule` (tercer `json_agg` del loader, C-PSM15 +0);
 * `undefined` = un loader/fixture sin la regla → sin tarjeta (null = sin regla: la tarjeta se monta, apagada).
 *
 * GA SET-1D1 (C-SET9, §2.2): con la barra nueva esto se reparte en dos pestañas por `part` (sin `part`, todo junto,
 * como siempre):
 *  - `plazos` → «Cancelaciones, seña y ausencias» (`id="plazos"`): cancelar y cambiar día y horario;
 *  - `aviso` → «Turnero y portal» (`id="aviso"`): el aviso el día del turno;
 *  - `cargos` → «Cancelaciones, seña y ausencias»: cargo por ausencia (`id="cargo"`), regla del plan y «Por
 *    profesional» (`id="por-profesional"`).
 * `savePortalSettings` no cambia: cada parte manda lo guardado de los campos que no muestra (`portal-settings-parts.ts`).
 *
 * GA SET-2C (§2.2 orden final, §2.4, D-SET-6): «Cancelaciones, seña y ausencias» va en el orden en que pasan las cosas
 * (plazos · seña online · cargo · planes · por profesional), así que el cargo y la regla del plan se montan por separado:
 *  - `cargo` → solo «Cargo por ausencia» (`id="cargo"`);
 *  - `plan-regla` → solo «Seña y multa de los planes», como pieza de la tarjeta «Planes» (la arma
 *    `online-payments-panel.tsx`, junto al cobro de planes);
 *  - `por-profesional` → solo el resumen «Por profesional» (`id="por-profesional"`; sin controles desde 2-F, C-SET7).
 * Siguen diferidas: ningún `dynamic(` nuevo (C-SET10.1). `cargos` y la tarjeta sin parte quedan como estaban para quien
 * los monte. Cada tarjeta de acá dice su alcance («Del consultorio»).
 */
import { useEffect, useId, useState } from "react";
import dynamic from "next/dynamic";
import { Card } from "@/components/ui/card";
import { EyebrowLabel } from "@/components/ui/eyebrow";
import { SaveButton } from "@/components/ui/save-button";
import { useSaveAction } from "@/hooks/use-save-action";
import { savePortalSettings } from "@/lib/portal-settings";
import {
  PORTAL_SETTINGS_COPY as COPY,
  PortalSettingsSchema,
  cancelHint,
  dayReminderHint,
  dayReminderOptions,
  portalSettingsDraft,
  portalWindowsNeedSetup,
  rescheduleHint,
  windowOptions,
  type PortalSettingsDraft,
  type PortalSettingsView,
  type SelectOption,
} from "@/lib/portal-settings-logic";
import type { ConfiguracionBookingPolicyData } from "@/lib/configuracion-page-loader";
import { portalPartDirty, portalPartFields, portalPartInput, type PortalSettingsPart } from "./portal-settings-parts";
import { ScopeTag } from "../scope-tag";
import styles from "../configuracion.module.css";

// BC3 AUS-U3: diferidos (el primer render de General no los necesita; opciones literales, el transform de Next lo pide).
const AbsenceFeeCard = dynamic(() => import("./absence-fee-card").then((m) => m.AbsenceFeeCard));
const PractitionerPoliciesCard = dynamic(() => import("./practitioner-policy-editor").then((m) => m.PractitionerPoliciesCard));
// CF6b PSM-U-CFG (B.0.5): la tarjeta de la regla del plan en su propio chunk (0 bytes al first load de Configuración).
const PlanPolicyCard = dynamic(() => import("./plan-policy-card").then((m) => m.PlanPolicyCard));

/** Ancla de la tarjeta: el aviso de Inicio lleva a `/configuracion?tab=general#portal-paciente`. */
export const PORTAL_SETTINGS_ANCHOR = "portal-paciente";

/** GA SET-1D1: títulos y botones de cada parte (sin parte, los de siempre: `PORTAL_SETTINGS_COPY`). */
export const PORTAL_PART_COPY = {
  plazosTitle: "Cancelar y cambiar turnos",
  plazosSave: "Guardar plazos",
  avisoSave: "Guardar aviso",
} as const;

const anchorBox = { scrollMarginTop: 80, minWidth: 0 } as const;

export function PortalSettingsCard({
  part,
  portal = null,
  bookingPolicy = null,
  readOnly = false,
  onDirtyChange,
}: {
  /** GA SET-1D1 (C-SET9): qué parte se monta; sin ella, todo (la tarjeta de General de siempre). */
  part?: PortalSettingsPart;
  /** Los tres valores de la fila; null = sin la tarjeta de plazos y aviso (la página no los leyó). */
  portal?: PortalSettingsView | null;
  /** BC3 AUS-U3: plazos, seña y cargo por ausencia del consultorio y por profesional (null = sin esas tarjetas). */
  bookingPolicy?: ConfiguracionBookingPolicyData | null;
  /** Consultorio en solo lectura / soporte: se ve, no se guarda (las actions lo rechazan igual). */
  readOnly?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  // BC3 AUS-U3: el dirty de esta tarjeta y el de las dos de abajo suben juntos (OR) al shell.
  const [portalDirty, setPortalDirty] = useState(false);
  const [feeDirty, setFeeDirty] = useState(false);
  const [practitionersDirty, setPractitionersDirty] = useState(false);
  const [planDirty, setPlanDirty] = useState(false);
  const anyDirty = portalDirty || feeDirty || practitionersDirty || planDirty;
  useEffect(() => { onDirtyChange?.(anyDirty); }, [anyDirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  const fields = portalPartFields(part);
  const windowsCard = portal && (fields.windows || fields.dayReminder) ? (
    <PortalWindowsCard part={part} portal={portal} onDirtyChange={setPortalDirty} />
  ) : null;
  // Las anclas van literales (`[CF5-B1]` busca `id="plazos"` en este archivo): un wrapper por parte. Cada uno es el
  // hogar único de su opción (C-SET6, §2.4): los plazos y el aviso del día solo se cambian acá.
  if (part === "plazos") {
    return (
      windowsCard && (
        <div id="plazos" style={anchorBox} data-set-home="plazos">
          {windowsCard}
        </div>
      )
    );
  }
  if (part === "aviso") {
    return (
      windowsCard && (
        <div id="aviso" style={anchorBox} data-set-home="aviso-dia">
          {windowsCard}
        </div>
      )
    );
  }
  if (!bookingPolicy) return windowsCard;
  if (part === "cargo") {
    return (
      <div id="cargo" style={anchorBox}>
        <AbsenceFeeCard clinic={bookingPolicy.clinic} readOnly={readOnly} onDirtyChange={setFeeDirty} />
      </div>
    );
  }
  if (part === "plan-regla") {
    // `undefined` = un loader / fixture sin la regla: sin pieza (null = sin regla: se monta, apagada).
    if (bookingPolicy.clinic.planRule === undefined) return null;
    return <PlanPolicyCard clinic={bookingPolicy.clinic} readOnly={readOnly} onDirtyChange={setPlanDirty} embedded />;
  }
  if (part === "por-profesional") {
    return (
      <div id="por-profesional" style={anchorBox}>
        <PractitionerPoliciesCard data={bookingPolicy} readOnly={readOnly} onDirtyChange={setPractitionersDirty} />
      </div>
    );
  }
  if (part === "cargos") {
    return (
      <>
        <div id="cargo" style={anchorBox}>
          <AbsenceFeeCard clinic={bookingPolicy.clinic} readOnly={readOnly} onDirtyChange={setFeeDirty} />
        </div>
        {bookingPolicy.clinic.planRule !== undefined && (
          <PlanPolicyCard clinic={bookingPolicy.clinic} readOnly={readOnly} onDirtyChange={setPlanDirty} />
        )}
        <div id="por-profesional" style={anchorBox}>
          <PractitionerPoliciesCard data={bookingPolicy} readOnly={readOnly} onDirtyChange={setPractitionersDirty} />
        </div>
      </>
    );
  }
  return (
    <>
      {windowsCard}
      <AbsenceFeeCard clinic={bookingPolicy.clinic} readOnly={readOnly} onDirtyChange={setFeeDirty} />
      {bookingPolicy.clinic.planRule !== undefined && (
        <PlanPolicyCard clinic={bookingPolicy.clinic} readOnly={readOnly} onDirtyChange={setPlanDirty} />
      )}
      <PractitionerPoliciesCard data={bookingPolicy} readOnly={readOnly} onDirtyChange={setPractitionersDirty} />
    </>
  );
}

/** La tarjeta «Portal del paciente» de siempre (plazos del consultorio y aviso del mismo día). */
function PortalWindowsCard({
  part,
  portal,
  onDirtyChange,
}: {
  part?: PortalSettingsPart;
  portal: PortalSettingsView;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const fields = portalPartFields(part);
  const save = useSaveAction();
  const savedKey = `${portal.cancelMinMinutes}|${portal.rescheduleMinMinutes}|${portal.dayReminderHour}`;
  const [draft, setDraft] = useState<PortalSettingsDraft>(() => portalSettingsDraft(portal));
  const [msg, setMsg] = useState<string | null>(null);
  // Sync cuando la action revalida y llega la fila nueva (mismo criterio que «Reglas de la agenda»).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { setDraft(portalSettingsDraft(portal)); }, [savedKey]);

  // C-SET9: borrador de los campos de esta parte, lo guardado de los otros (el dirty solo cuenta los propios).
  const next = portalPartInput(part, draft, portal);
  const dirty = portalPartDirty(part, draft, portal);
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const set = (p: Partial<PortalSettingsDraft>) => {
    setDraft((d) => ({ ...d, ...p }));
    setMsg(null);
    save.markEdited("portal");
  };

  const onSave = () => {
    if (save.busy || !dirty) return;
    setMsg(null);
    // Mismo schema que la action: un valor que el server rechazaría no sale (las opciones ya están dentro del rango).
    const parsed = PortalSettingsSchema.safeParse(next);
    if (!parsed.success) {
      setMsg("Revisá los plazos del portal.");
      return;
    }
    // [PF1.1-config · C-PF4] Sin `router.refresh()`: la action revalida `/configuracion` y el form vuelve por props.
    void save.run(() => savePortalSettings(parsed.data), { key: "portal", errorTo: "none" }).then((r) => {
      if (r.kind === "rejected" || r.kind === "thrown") setMsg(r.error);
    });
  };

  const pending = save.busy;
  // El aviso R10 habla de los plazos: va donde se configuran.
  const needsSetup = fields.windows && portalWindowsNeedSetup(portal);
  // Con `part`, el ancla la pone el wrapper de `PortalSettingsCard` (`#plazos` / `#aviso`); sin ella, la de siempre.
  const anchor = part === undefined ? PORTAL_SETTINGS_ANCHOR : undefined;
  const title = part === "plazos" ? PORTAL_PART_COPY.plazosTitle : COPY.title;
  const saveLabel = part === "plazos" ? PORTAL_PART_COPY.plazosSave : part === "aviso" ? PORTAL_PART_COPY.avisoSave : COPY.save;

  return (
    <Card id={anchor} style={{ padding: 20, scrollMarginTop: 80 }} data-portal-settings-card data-portal-part={part}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <EyebrowLabel>{title}</EyebrowLabel>
        <ScopeTag scope="consultorio" />
      </div>
      {/* La intro habla de los plazos (y de «Por profesional»): el aviso del día se explica solo en su fila. */}
      {fields.windows ? (
        <div style={{ fontSize: 13, color: "var(--navy-500)", marginTop: 4, marginBottom: 12, lineHeight: 1.45 }}>
          {COPY.intro}
        </div>
      ) : (
        <div style={{ marginBottom: 8 }} />
      )}
      {needsSetup && (
        <div
          role="note"
          data-portal-setup-notice
          style={{
            marginBottom: 12,
            padding: "10px 12px",
            borderRadius: "var(--r-sm)",
            background: "var(--warn-bg)",
            border: "1px solid var(--warn-border)",
            color: "var(--warn-fg)",
            fontSize: 13,
            lineHeight: 1.45,
          }}
        >
          <strong style={{ display: "block", marginBottom: 2 }}>{COPY.setupTitle}</strong>
          {COPY.setupBody}
        </div>
      )}
      {fields.windows && (
      <>
      <SettingRow
        label={COPY.cancelLabel}
        hint={cancelHint(next.cancelMinMinutes)}
        value={draft.cancel}
        options={windowOptions(portal.cancelMinMinutes)}
        onChange={(v) => set({ cancel: v })}
        disabled={pending}
        field="cancel"
      />
      <SettingRow
        label={COPY.rescheduleLabel}
        hint={rescheduleHint(next.rescheduleMinMinutes)}
        value={draft.reschedule}
        options={windowOptions(portal.rescheduleMinMinutes)}
        onChange={(v) => set({ reschedule: v })}
        disabled={pending}
        field="reschedule"
      />
      </>
      )}
      {fields.dayReminder && (
      <SettingRow
        label={COPY.dayReminderLabel}
        hint={dayReminderHint(next.dayReminderHour)}
        value={draft.dayHour}
        options={dayReminderOptions(portal.dayReminderHour)}
        onChange={(v) => set({ dayHour: v })}
        disabled={pending}
        field="day-reminder"
      />
      )}
      <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 8 }}>
        <span data-save-key="portal">
          <SaveButton
            dirty={dirty}
            busy={save.isBusy("portal")}
            justSaved={save.justSaved("portal")}
            label={saveLabel}
            onSave={onSave}
          />
        </span>
      </div>
      {msg && (
        <div role="alert" style={{ marginTop: 8, fontSize: 12.5, color: "var(--danger-fg)" }}>
          {msg}
        </div>
      )}
    </Card>
  );
}

/** Fila «etiqueta + qué ve el paciente» con el `<select>` a la derecha (baja abajo cuando no entra, `data-wide`). */
function SettingRow({
  label,
  hint,
  value,
  options,
  onChange,
  disabled,
  field,
}: {
  label: string;
  hint: string;
  value: string;
  options: SelectOption[];
  onChange: (v: string) => void;
  disabled: boolean;
  field: string;
}) {
  const hintId = useId();
  return (
    <div className={styles.prefRow} data-wide="" data-portal-field={field}>
      <div className={styles.prefText}>
        <div style={{ fontSize: 14, fontWeight: 600, color: "var(--navy-900)" }}>{label}</div>
        <div id={hintId} aria-live="polite" style={{ fontSize: 12.5, color: "var(--navy-500)", marginTop: 2, lineHeight: 1.4 }}>
          {hint}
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
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}
