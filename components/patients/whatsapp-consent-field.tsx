"use client";

/**
 * WA-U3 (T6, brief §26.5 «Consentimiento en el paciente», C-WA9) · Consentimiento de avisos por WhatsApp en el alta y
 * en «Editar paciente».
 *
 * - La casilla arranca DESTILDADA (se consiente un texto, no se presume): el texto legal (`WA_CONSENT_TEXT`, borrador
 *   que revisa Martin) va en un `<details>` «Ver qué acepta» para que el staff se lo pueda leer al paciente sin que el
 *   formulario se haga eterno.
 * - Solo existe si el consultorio tiene WhatsApp activo (`active`, lo calcula el server de quien monta: con
 *   `WHATSAPP_MODE=off` no se lee nada). Sin cuenta, la casilla no promete avisos que no van a salir.
 * - La lógica (texto de la fila, precheck del celular) es pura y está exportada para el render test.
 *
 * Fechas en hora AR (`timeZone` explícito): en Vercel el host es UTC y un consentimiento de las 22:00 caería al día
 * siguiente.
 *
 * GA WA2 · TEL-U-PAT1 (diseño §B «Consentimiento por defecto (B2)», D-WA2-10/11/12):
 *   - `defaultOn`: el consultorio prendió «Avisos por WhatsApp activados por defecto» (`Tenant.waConsentDefault`, lo
 *     prende el Titular aceptando la declaración `wa-default-2026-11-v1`). La casilla arranca TILDADA solo en el alta
 *     (drawer del staff y paciente nuevo del modal de turno) y el texto legal va A LA VISTA, fuera del `<details>`: si
 *     el sistema presume el sí, el staff tiene que estar leyendo lo que el paciente acepta, no un desplegable cerrado.
 *   - `preset` = arrancó tildada y nadie la destildó (`useWaConsentChoice`). Va al audit (`patient.whatsapp_consent`
 *     con `preset: true`): distingue el consentimiento que se tomó por defecto del que el staff marcó a mano. Una vez
 *     destildada, aunque la vuelvan a tildar ya no es preset (fue una decisión).
 *   - `blocked`: el teléfono es un FIJO (`PHONE_COPY.landlineForWa`). La casilla se deshabilita y se lee destildada: un
 *     fijo no tiene WhatsApp y el server rechazaría el consentimiento después de crear la ficha.
 *   - «Editar paciente» nunca pretilda (D-WA2-11): `WhatsAppConsentRow` no sabe del default; la pista «El consultorio
 *     tiene los avisos activados por defecto» la pinta `edit-patient-drawer.tsx` (TEL-U-PAT2).
 *   - El precheck del celular sale de `lib/phone` (C-TEL-1; antes el shim `normalizeArMobile`). Apto para WhatsApp =
 *     celular AR o del exterior (D-TEL-3).
 */
import { useId, useState } from "react";
import { WA_CHANNEL_BLOCK_LABEL, WA_CONSENT_TEXT, WA_COPY } from "@/lib/whatsapp/copy";
import { parsePhone } from "@/lib/phone";
import { PHONE_COPY } from "@/lib/phone-copy";
import { WA_CONSENT_VERSION } from "@/lib/whatsapp/types";
import type { PatientWaConsentState } from "@/lib/whatsapp-patient-ui-types";

export const WA_CONSENT_UI_COPY = {
  sectionTitle: "Avisos por WhatsApp",
  seeText: "Ver qué acepta",
  revoke: "Revocar",
  revoking: "Revocando…",
  loading: "Cargando el estado de WhatsApp…",
  loadFailed: "No pudimos leer el estado de WhatsApp del paciente. Probá de nuevo más tarde.",
  needsMobile: "Para los avisos por WhatsApp hace falta un celular válido en «Teléfono».",
  outdated: "El texto del consentimiento cambió desde que aceptó: leéselo de nuevo y volvé a registrarlo.",
  revokeConfirm: {
    title: "Revocar los avisos por WhatsApp",
    message:
      "El paciente deja de recibir avisos de sus turnos por WhatsApp y se cancelan los que estaban en cola. Lo puede volver a activar desde el portal, respondiendo ALTA o pidiéndoselo al consultorio.",
    confirmLabel: "Revocar",
    tone: "danger" as const,
  },
  revoked: "Listo: el paciente ya no recibe avisos por WhatsApp.",
  /** Alta: el paciente quedó creado, pero el consentimiento no (no se pierde el alta). */
  createdWithoutConsent: "El paciente quedó cargado, pero no se registró el consentimiento de WhatsApp",
  /** Edición: los datos se guardaron, el consentimiento no. */
  savedWithoutConsent: "Los datos se guardaron, pero no se registró el consentimiento de WhatsApp: ",
  /** Alta con el default prendido y sin teléfono: la casilla tildada no registra nada hasta que haya un celular. */
  presetNeedsMobile: "Si cargás un celular, el paciente queda con los avisos por WhatsApp activados.",
  /** Toast cuando falló el import diferido de la action (red): el paciente ya quedó creado. */
  retryFromEdit: "Probá de nuevo desde «Editar paciente».",
} as const;

/** «12/10» en hora AR. */
export function formatConsentDay(iso: string): string {
  return new Date(iso).toLocaleDateString("es-AR", {
    day: "2-digit",
    month: "2-digit",
    timeZone: "America/Argentina/Buenos_Aires",
  });
}

/**
 * ¿Por qué el teléfono no sirve para el consentimiento? null = sirve (celular AR o del exterior, D-TEL-3). Un fijo dice
 * que es un fijo (`PHONE_COPY.landlineForWa`, el mismo copy que el `PhoneInput` en modo `mobile`); vacío o que no
 * parsea, que falta un celular. Acepta el E.164 del hidden del `PhoneInput` o un crudo.
 */
export function waConsentPhoneIssue(phone: string | null | undefined): string | null {
  const r = parsePhone(phone);
  if (!r.ok) return WA_CONSENT_UI_COPY.needsMobile;
  return r.kind === "landline" ? PHONE_COPY.landlineForWa : null;
}

/** El teléfono es un fijo: la casilla se deshabilita (no tiene sentido ofrecerla). Vacío o a medio escribir, no. */
export function waConsentBlockedByPhone(phone: string | null | undefined): string | null {
  const r = parsePhone(phone);
  return r.ok && r.kind === "landline" ? PHONE_COPY.landlineForWa : null;
}

/**
 * Precheck del cliente antes de llamar a la action: con la casilla tildada, el teléfono del formulario tiene que ser
 * apto para WhatsApp (el server lo vuelve a chequear y ancla el consentimiento a ese número, WA-D17).
 */
export function consentPhoneError(checked: boolean, phone: string | null | undefined): string | null {
  if (!checked) return null;
  return waConsentPhoneIssue(phone);
}

/**
 * = `WhatsAppPatientUiFlags` de `lib/whatsapp-patient-ui-internal.ts` (server-only): la forma que el server le pasa a
 * la UI del alta. Copia estructural para no importar un módulo `server-only` desde el cliente.
 */
export type WaConsentUiFlags = { active: boolean; consentDefault: boolean };

/**
 * Qué hace el alta con la casilla al enviar (pura, la usan el drawer y el modal de turno).
 *   - `register`: llamar `setPatientWhatsAppConsent` después de crear, con `preset`.
 *   - `skip`: no se registra nada y no se frena el alta. Es el caso del default prendido y sin teléfono (o con un fijo):
 *     frenar obligaría a destildar a mano en cada paciente sin celular, y el texto ya dice que hace falta uno.
 *   - `error`: el staff la tildó A MANO y el teléfono no sirve: se frena antes de crear (no queda un alta a medias).
 */
export type WaConsentSubmit = { kind: "register"; preset: boolean } | { kind: "skip" } | { kind: "error"; message: string };

export function waConsentOnSubmit(
  c: { active: boolean; checked: boolean; preset: boolean },
  phone: string | null | undefined
): WaConsentSubmit {
  if (!c.active || !c.checked) return { kind: "skip" };
  const issue = waConsentPhoneIssue(phone);
  if (!issue) return { kind: "register", preset: c.preset };
  // Un preset con teléfono vacío o fijo no se registra; con un texto que no parsea, el alta igual falla en el server
  // (`phoneField`), así que tampoco hace falta frenar acá.
  return c.preset ? { kind: "skip" } : { kind: "error", message: issue };
}

/**
 * Estado de la casilla del alta: arranca tildada con `defaultOn` y recuerda si alguien la destildó (`preset`). Es un
 * hook y no estado del padre suelto para que drawer y modal no reimplementen el latch.
 */
export type WaConsentChoice = { checked: boolean; touchedOff: boolean };

/** Paso puro del latch: destildar una vez apaga el `preset` para siempre (volver a tildar ya es una decisión). */
export function waConsentChoiceStep(s: WaConsentChoice, v: boolean): WaConsentChoice {
  return { checked: v, touchedOff: s.touchedOff || !v };
}

export function waConsentPreset(defaultOn: boolean, s: WaConsentChoice): boolean {
  return defaultOn && !s.touchedOff && s.checked;
}

export function useWaConsentChoice(defaultOn: boolean) {
  const [s, setS] = useState<WaConsentChoice>(() => ({ checked: defaultOn, touchedOff: false }));
  const onChange = (v: boolean) => setS((prev) => waConsentChoiceStep(prev, v));
  return { checked: s.checked, preset: waConsentPreset(defaultOn, s), onChange };
}

/**
 * Registra el consentimiento DESPUÉS de crear el paciente (la action ancla al teléfono guardado). Si falla, el paciente
 * ya quedó creado: se avisa con un toast (sobrevive a la navegación) y se sigue. El import es diferido: el drawer y el
 * modal no arrastran la action al chunk hasta que hace falta.
 */
export async function registerWaConsentAfterCreate(
  patientId: string,
  preset: boolean,
  warn: (title: string, description: string) => void
): Promise<void> {
  try {
    const { setPatientWhatsAppConsent } = await import("@/lib/whatsapp-consent-actions");
    const c = await setPatientWhatsAppConsent({
      patientId,
      granted: true,
      version: WA_CONSENT_VERSION,
      // Solo `true` viaja: un consentimiento marcado a mano no lleva la marca (el server la toma como false).
      ...(preset ? { preset: true } : {}),
    });
    if (!c.ok) warn(WA_CONSENT_UI_COPY.createdWithoutConsent, c.error);
  } catch {
    warn(WA_CONSENT_UI_COPY.createdWithoutConsent, WA_CONSENT_UI_COPY.retryFromEdit);
  }
}

export type ConsentRowView = {
  /** La línea de estado («Aceptó avisos por WhatsApp el 12/10»); null = nunca se preguntó. */
  line: string | null;
  canRevoke: boolean;
  /** Se muestra la casilla para (volver a) registrar el consentimiento. */
  offerGrant: boolean;
  /** Aviso extra (número cambiado, texto viejo, sin celular). */
  note: string | null;
};

export function consentRowView(s: PatientWaConsentState): ConsentRowView {
  const day = s.at ? formatConsentDay(s.at) : null;
  if (s.status === "GRANTED") {
    const line = day ? `Aceptó avisos por WhatsApp el ${day}` : "Aceptó avisos por WhatsApp";
    if (s.phoneChanged) return { line, canRevoke: true, offerGrant: true, note: WA_CHANNEL_BLOCK_LABEL.phone_changed };
    if (s.versionOutdated) return { line, canRevoke: true, offerGrant: true, note: WA_CONSENT_UI_COPY.outdated };
    return { line, canRevoke: true, offerGrant: false, note: null };
  }
  const note = s.phoneValid ? null : WA_CONSENT_UI_COPY.needsMobile;
  if (s.status === "REVOKED") {
    // La BAJA por WhatsApp es la del paciente respondiendo BAJA; las otras (equipo, portal) se dicen distinto.
    const base = s.source === "WHATSAPP" ? "Se dio de baja por WhatsApp" : "Dejó de recibir avisos por WhatsApp";
    // El equipo puede volver a registrarlo si el paciente lo pide (H-1: el staff sí revierte un REVOKED).
    return { line: day ? `${base} el ${day}` : base, canRevoke: false, offerGrant: true, note };
  }
  return { line: null, canRevoke: false, offerGrant: true, note };
}

const labelStyle: React.CSSProperties = {
  display: "flex",
  gap: 8,
  alignItems: "flex-start",
  fontSize: 13,
  lineHeight: 1.45,
  minHeight: 44,
  cursor: "pointer",
  color: "var(--navy-700)",
};

/**
 * La casilla de consentimiento + el texto legal. Controlada (el padre arranca en `false`, o en `defaultOn` con
 * `useWaConsentChoice`) para que el dirty-guard y el submit la lean sin tocar el DOM.
 *
 * Con `preset` (tildada por defecto y sin destildar) suma el hidden `waConsentPreset=1`: el modal de turno lee el alta
 * inline del `FormData` y así sabe si fue por defecto sin estado extra en su archivo.
 */
export function WhatsAppConsentField({
  active,
  checked,
  onChange,
  disabled,
  label = WA_COPY.consentCheckbox,
  defaultOn = false,
  preset = false,
  blocked = null,
  note = null,
}: {
  active: boolean;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  label?: string;
  /** El consultorio tiene el consentimiento por defecto: el texto legal va a la vista (D-WA2-10). */
  defaultOn?: boolean;
  /** Arrancó tildada y no la destildaron (`useWaConsentChoice().preset`). */
  preset?: boolean;
  /** Motivo por el que no se puede tildar (teléfono fijo): deshabilitada y destildada a la vista. */
  blocked?: string | null;
  /** Aviso suave debajo (por ejemplo, tildada por defecto y todavía sin celular). */
  note?: string | null;
}) {
  const textId = useId();
  if (!active) return null;
  const shownChecked = checked && !blocked;
  return (
    <div style={{ display: "grid", gap: 4 }} data-wa-consent="" data-wa-consent-default={defaultOn ? "" : undefined}>
      <label style={{ ...labelStyle, ...(blocked ? { cursor: "not-allowed", opacity: 0.7 } : null) }}>
        <input
          type="checkbox"
          name="waConsent"
          checked={shownChecked}
          onChange={(e) => onChange(e.target.checked)}
          disabled={disabled || !!blocked}
          aria-describedby={defaultOn ? textId : undefined}
          style={{ marginTop: 3 }}
        />
        <span>{label}</span>
      </label>
      {shownChecked && preset && <input type="hidden" name="waConsentPreset" value="1" />}
      {blocked && (
        <p role="status" style={{ margin: 0, paddingLeft: 24, fontSize: 12, color: "var(--warn-fg)" }}>
          {blocked}
        </p>
      )}
      {!blocked && note && <p style={{ margin: 0, paddingLeft: 24, fontSize: 12, color: "var(--navy-500)" }}>{note}</p>}
      {defaultOn ? (
        // D-WA2-10: tildada por defecto ⇒ el texto a la vista (y como descripción de la casilla para el lector).
        <p id={textId} data-wa-consent-text="" style={{ margin: 0, paddingLeft: 24, fontSize: 12, lineHeight: 1.5, color: "var(--navy-500)" }}>
          {WA_CONSENT_TEXT}
        </p>
      ) : (
        <details style={{ fontSize: 12, color: "var(--navy-500)", paddingLeft: 24 }}>
          <summary style={{ cursor: "pointer", fontWeight: 600, color: "var(--sky-700)", minHeight: 44, display: "flex", alignItems: "center" }}>{WA_CONSENT_UI_COPY.seeText}</summary>
          <p style={{ margin: "6px 0 0", lineHeight: 1.5 }}>{WA_CONSENT_TEXT}</p>
        </details>
      )}
    </div>
  );
}

/**
 * Fila de «Editar paciente»: estado + «Revocar» (inmediato, con `useConfirm` en el padre) o la casilla para otorgar
 * (se aplica al guardar, DESPUÉS de los datos: el consentimiento se ancla al teléfono que quede guardado).
 */
export function WhatsAppConsentRow({
  state,
  error,
  grantChecked,
  onGrantChange,
  onRevoke,
  revoking = false,
  disabled = false,
}: {
  /** undefined = cargando. */
  state: PatientWaConsentState | undefined;
  error?: string | null;
  grantChecked: boolean;
  onGrantChange: (v: boolean) => void;
  onRevoke: () => void;
  revoking?: boolean;
  disabled?: boolean;
}) {
  if (error) {
    return (
      <p role="alert" style={{ margin: 0, fontSize: 12, color: "var(--danger-fg)" }}>
        {error}
      </p>
    );
  }
  if (!state) {
    return (
      <p role="status" style={{ margin: 0, fontSize: 12, color: "var(--navy-500)" }}>
        {WA_CONSENT_UI_COPY.loading}
      </p>
    );
  }
  const view = consentRowView(state);
  return (
    <div style={{ display: "grid", gap: 6 }} data-wa-consent-row={state.status ?? "none"}>
      {view.line && (
        <p style={{ margin: 0, fontSize: 13, color: "var(--navy-700)", display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
          <span>{view.line}</span>
          {view.canRevoke && (
            <>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                onClick={onRevoke}
                disabled={disabled || revoking}
                aria-busy={revoking || undefined}
                style={{
                  background: "none",
                  border: 0,
                  padding: "4px 2px",
                  // ZF3: 44 px de target (la fila se usa también desde tablet en recepción).
                  minHeight: 44,
                  color: "var(--danger-fg)",
                  fontWeight: 600,
                  fontSize: 13,
                  cursor: "pointer",
                  textDecoration: "underline",
                }}
              >
                {revoking ? WA_CONSENT_UI_COPY.revoking : WA_CONSENT_UI_COPY.revoke}
              </button>
            </>
          )}
        </p>
      )}
      {view.note && <p style={{ margin: 0, fontSize: 12, color: "var(--warn-fg)" }}>{view.note}</p>}
      {view.offerGrant && (
        <WhatsAppConsentField active checked={grantChecked} onChange={onGrantChange} disabled={disabled || revoking} />
      )}
    </div>
  );
}
