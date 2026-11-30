"use client";

/**
 * GA WA2 · TEL-UI (C-TEL-3) · El único control para cargar un teléfono. Molde: `components/ui/money-input.tsx`.
 *
 * Por qué existe: cada superficie tenía su `<input type="tel">` y guardaba lo que se tipeaba (`011 15…`, `+54 9…`,
 * `11 2345 6789`), así que el mismo número quedaba de tres formas y los links `wa.me` armados con los dígitos crudos
 * abrían «el número no está en WhatsApp». Ahora la persona carga como se dicta en Argentina, ve cómo se va a guardar
 * («Se guarda como +54 9 11 2345-6789» + «WhatsApp ✓») y el formulario recibe el E.164 (D-TEL-2). Lo que decide algo
 * está en `phone-input-logic.ts` (puro y testeado); acá solo se pinta y se cablean los eventos.
 *
 * Dos formas de usarlo:
 *   - Controlado: `value` (E.164 o el crudo viejo) + `onChange(e164 | null, meta)`. Con `name` además lleva el hidden.
 *   - No controlado: `defaultValue` + `name`. El visible NO lleva `name`; el `<input type="hidden" name>` lleva el E.164
 *     (o el crudo si no parsea, para que el server devuelva su error) y, en un efecto posterior al cambio, dispara un
 *     `input` que burbujea: sin eso `useFormDirty` toma la foto con el hidden viejo (C-TEL-3).
 *
 * Accesible: `type="tel"`, `inputMode="tel"`, ayuda y error con `aria-describedby`, el «WhatsApp ✓» es texto (no un
 * ícono solo) y el adorno «+54» es `aria-hidden` (el «Se guarda como …» ya dice el número completo).
 * Liviano a propósito: sin Toast, Modal ni framer-motion (se va a usar en el turnero y el portal, superficies públicas;
 * lo custodia `tests/unit/public-surface-imports.test.ts`).
 */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  PHONE_INPUT_COPY,
  derivePhoneInput,
  initialPhoneInput,
  kindAfterEdit,
  kindKnownAfterEdit,
  notifyHiddenInput,
  phoneHelpText,
  phoneChangeMeta,
  settlePhoneText,
  type PhoneChangeMeta,
  type PhoneInputMode,
  type PhoneKindChoice,
} from "@/components/ui/phone-input-logic";

export type { PhoneChangeMeta, PhoneInputMode } from "@/components/ui/phone-input-logic";

export type PhoneInputProps = {
  /** Controlado: el valor guardado (E.164 o un crudo viejo). Con `value`, va `onChange`. */
  value?: string | null;
  onChange?: (e164: string | null, meta: PhoneChangeMeta) => void;
  /** No controlado: el valor inicial. Va con `name`. */
  defaultValue?: string | null;
  /** Nombre del `<input type="hidden">` que viaja en el `FormData` (el visible no lleva `name`). */
  name?: string;
  /** `any` = celular, fijo o del exterior; `mobile` = tiene que servir para WhatsApp (un fijo es error). */
  mode?: PhoneInputMode;
  /** Solo números de Argentina (por ejemplo, el WhatsApp del profesional: CHECK `^\+549…`). */
  arOnly?: boolean;
  /** Informativo: vacío está permitido (el schema del server es el que decide). */
  optional?: boolean;
  label?: string;
  hint?: string;
  /** Error de afuera (el del server): se muestra si el campo no tiene uno propio. */
  error?: string;
  disabled?: boolean;
  required?: boolean;
  /** Cambia cuando el texto pasa de servir a no servir (para bloquear el envío del padre). */
  onInvalidChange?: (invalid: boolean) => void;
  /** "field" = rótulo + ayuda (look de `FormField`); "compact" = en línea, sin rótulo. */
  variant?: "field" | "compact";
  /** `off` para el teléfono de un tercero (contacto de emergencia): que el navegador no sugiera el propio. */
  autoComplete?: "tel-national" | "off";
  ariaLabel?: string;
  placeholder?: string;
  id?: string;
  width?: number | string;
  /**
   * GA WA2 · ZF2 (ZB-4): la clase del campo en el variant `field` (default `k-input`, 44 px). Para que el teléfono quede
   * parejo con los otros campos de la superficie: el portal pasa su `s.input` (52 px, borde 1.5) y la landing y el
   * ticket `k-input k-input-lg` (48 px). Siempre se le suma `k-mono`.
   */
  inputClassName?: string;
  /**
   * GA WA2 · ZF2 (ZB-5): `false` donde no se guarda nada (la prueba de envío de WhatsApp): el «Se guarda como …» no
   * pisa la `hint` (`phoneHelpText`).
   */
  showSavedAs?: boolean;
  /**
   * HF-TRN (pedido de Martin del 29-nov): el adorno «+54» pasa a ser un BOTÓN que cambia a un número del exterior (pone
   * `+` adelante de lo tipeado, deja el foco y el cursor después del `+` para escribir el código del país). Opt-in: por
   * ahora solo el turnero. Sin efecto con `arOnly`, `disabled` o `compact`. Borrar el `+` vuelve a «+54».
   */
  foreignSwitch?: boolean;
};

export function PhoneInput({
  value,
  onChange,
  defaultValue,
  name,
  mode = "any",
  arOnly,
  optional,
  label,
  hint,
  error,
  disabled,
  required,
  onInvalidChange,
  variant = "field",
  autoComplete = "tel-national",
  ariaLabel,
  placeholder = "11 2345-6789",
  id: idProp,
  width,
  inputClassName,
  showSavedAs = true,
  foreignSwitch = false,
}: PhoneInputProps) {
  const autoId = useId();
  const id = idProp ?? autoId;
  const controlled = value !== undefined;

  const [init] = useState(() => initialPhoneInput(controlled ? value : defaultValue));
  const [text, setText] = useState(init.text);
  const [kindChoice, setKindChoice] = useState<PhoneKindChoice>(init.kindChoice);
  const [legacy, setLegacy] = useState(init.legacy);
  const [kindKnown, setKindKnown] = useState(init.kindKnown);
  const [settled, setSettled] = useState(true);
  const focused = useRef(false);
  /** Lo último que se le mandó al padre: si `value` vuelve igual, es el eco y no se pisa lo que se está escribiendo. */
  const lastEmitted = useRef<string | null | undefined>(controlled ? value : undefined);

  const view = useMemo(
    () => derivePhoneInput(text, { mode, arOnly, kindChoice, settled, legacyUntouched: legacy, kindKnown }),
    [text, mode, arOnly, kindChoice, settled, legacy, kindKnown]
  );

  // Controlado: un `value` nuevo que no es el eco de lo que se emitió (reset del padre, otro paciente) se refleja.
  useEffect(() => {
    if (!controlled) return;
    if (value === lastEmitted.current) return;
    lastEmitted.current = value;
    if (focused.current) return;
    const next = initialPhoneInput(value);
    setText(next.text);
    setKindChoice(next.kindChoice);
    setLegacy(next.legacy);
    setKindKnown(next.kindKnown);
    setSettled(true);
  }, [controlled, value]);

  const invalidRef = useRef(false);
  useEffect(() => {
    if (invalidRef.current === view.invalid) return;
    invalidRef.current = view.invalid;
    onInvalidChange?.(view.invalid);
  }, [view.invalid, onInvalidChange]);

  // El hidden ya tiene el valor nuevo: avisar a `useFormDirty` (no en el primer render: la foto inicial ya lo incluye).
  const hiddenRef = useRef<HTMLInputElement>(null);
  const firstSubmit = useRef(true);
  useEffect(() => {
    if (firstSubmit.current) {
      firstSubmit.current = false;
      return;
    }
    notifyHiddenInput(hiddenRef.current);
  }, [view.submitValue]);

  const emit = (nextText: string, nextKind: PhoneKindChoice, nextSettled: boolean) => {
    if (!onChange) return;
    const v = derivePhoneInput(nextText, { mode, arOnly, kindChoice: nextKind, settled: nextSettled, legacyUntouched: false });
    lastEmitted.current = v.e164;
    onChange(v.e164, phoneChangeMeta(nextText, v));
  };

  const handleChange = (raw: string) => {
    const nextKind = kindAfterEdit(raw, kindChoice);
    setText(raw);
    setKindChoice(nextKind);
    setLegacy(false);
    setKindKnown(kindKnownAfterEdit(raw, nextKind));
    setSettled(false);
    emit(raw, nextKind, false);
  };

  const handleBlur = () => {
    focused.current = false;
    if (legacy) return; // el viejo intacto queda como está, con su aviso
    const s = settlePhoneText(text, kindChoice, kindKnown);
    setText(s.text);
    setKindChoice(s.kindChoice);
    setKindKnown(s.kindKnown);
    setSettled(true);
  };

  const chooseKind = (k: PhoneKindChoice) => {
    if (k === kindChoice) return;
    setKindChoice(k);
    emit(text, k, settled);
  };

  const shownError = view.error ?? error ?? null;
  const hasError = !!shownError;
  const baseId = id.replace(/:/g, "");
  const errorId = `${baseId}-error`;
  const helpId = `${baseId}-help`;
  const helpText = phoneHelpText(view, hint, showSavedAs);
  const describedBy = hasError ? errorId : helpText ? helpId : undefined;
  const compact = variant === "compact";

  const inputRef = useRef<HTMLInputElement>(null);
  const canSwitch = foreignSwitch && !arOnly && !disabled && !compact;
  const switchToForeign = () => {
    const next = `+${text.trimStart()}`;
    handleChange(next);
    const el = inputRef.current;
    if (!el) return;
    focused.current = true;
    el.focus();
    // Después del render con el texto nuevo: el cursor justo después del `+` (el código del país va ahí).
    requestAnimationFrame(() => el.setSelectionRange(1, 1));
  };

  const prefix = view.showPrefix && canSwitch ? (
    <button
      type="button"
      data-phone-prefix
      data-phone-foreign-switch
      aria-label={PHONE_INPUT_COPY.foreignSwitch}
      title={PHONE_INPUT_COPY.foreignSwitch}
      onClick={switchToForeign}
      className="k-mono"
      style={{
        position: "absolute",
        left: 6,
        top: "50%",
        transform: "translateY(-50%)",
        height: 32,
        display: "inline-flex",
        alignItems: "center",
        gap: 2,
        padding: "0 4px 0 8px",
        border: 0,
        borderRadius: "var(--r-sm)",
        background: "var(--bg-panel)",
        fontSize: 16,
        color: "var(--navy-700)",
        cursor: "pointer",
      }}
    >
      {PHONE_INPUT_COPY.prefix}
      <svg aria-hidden width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6">
        <path d="M3 4.5 6 7.5 9 4.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  ) : view.showPrefix ? (
    <span
      aria-hidden
      data-phone-prefix
      className="k-mono"
      style={{
        position: "absolute",
        left: compact ? 11 : 14,
        top: "50%",
        transform: "translateY(-50%)",
        fontSize: compact ? 13 : 16,
        color: "var(--navy-500)",
        pointerEvents: "none",
      }}
    >
      {PHONE_INPUT_COPY.prefix}
    </span>
  ) : null;

  const input = (
    <input
      ref={inputRef}
      id={id}
      type="tel"
      inputMode="tel"
      autoComplete={autoComplete}
      maxLength={24}
      aria-label={label && !compact ? undefined : (ariaLabel ?? label)}
      aria-invalid={hasError || undefined}
      aria-describedby={describedBy}
      aria-errormessage={hasError ? errorId : undefined}
      required={required && !optional}
      disabled={disabled}
      placeholder={placeholder}
      value={text}
      onFocus={() => {
        focused.current = true;
      }}
      onChange={(e) => handleChange(e.target.value)}
      onBlur={handleBlur}
      className={compact ? "k-mono" : `${inputClassName ?? "k-input"} k-mono`}
      style={{
        paddingLeft: view.showPrefix ? (compact ? 40 : canSwitch ? 70 : 48) : undefined,
        ...(compact
          ? {
              width: "100%",
              paddingTop: 8,
              paddingBottom: 8,
              paddingRight: 10,
              borderRadius: "var(--r-sm)",
              background: "var(--bg-panel)",
              border: `1px solid ${hasError ? "var(--danger-border)" : "var(--navy-200)"}`,
              fontSize: 14,
              color: "var(--navy-900)",
            }
          : null),
        ...(disabled ? { opacity: 0.5, cursor: "not-allowed" } : null),
      }}
    />
  );

  const hidden = name ? <input ref={hiddenRef} type="hidden" name={name} value={view.submitValue} /> : null;

  const toggle = view.showKindToggle ? (
    <div role="group" aria-label={PHONE_INPUT_COPY.kindGroup} data-phone-kind style={{ display: "inline-flex", gap: 6 }}>
      {(["mobile", "landline"] as const).map((k) => {
        const on = view.kindChoice === k;
        return (
          <button
            key={k}
            type="button"
            aria-pressed={on}
            disabled={disabled}
            onClick={() => chooseKind(k)}
            style={{
              minHeight: compact ? 32 : 36,
              padding: "0 12px",
              borderRadius: 999,
              border: `1px solid ${on ? "var(--sky-500)" : "var(--navy-200)"}`,
              background: on ? "var(--sky-50)" : "var(--bg-panel)",
              color: on ? "var(--sky-800)" : "var(--navy-700)",
              fontSize: 13,
              fontWeight: on ? 600 : 500,
              cursor: disabled ? "not-allowed" : "pointer",
            }}
          >
            {k === "mobile" ? PHONE_INPUT_COPY.kindMobile : PHONE_INPUT_COPY.kindLandline}
          </button>
        );
      })}
    </div>
  ) : null;

  const below = hasError ? (
    <span id={errorId} role="alert" className="k-field-error">
      {shownError}
    </span>
  ) : helpText ? (
    <span
      id={helpId}
      data-phone-help={helpText.tone}
      className="k-hint"
      style={{
        display: "inline-flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 6,
        color: helpText.tone === "warn" ? "var(--warn-fg)" : undefined,
      }}
    >
      {helpText.text && <span>{helpText.text}</span>}
      {helpText.chip && (
        <span
          data-phone-chip
          style={{
            fontSize: 12,
            fontWeight: 600,
            padding: "1px 8px",
            borderRadius: 999,
            background: "var(--success-bg)",
            color: "var(--success-fg)",
            border: "1px solid var(--success-border)",
          }}
        >
          {helpText.chip}
        </span>
      )}
    </span>
  ) : null;

  return (
    <div className={compact ? undefined : "k-field"} style={{ display: "grid", gap: compact ? 4 : undefined, minWidth: 0, width }}>
      {label && !compact && (
        <label
          htmlFor={id}
          className="k-label"
          style={{ display: "inline-flex", alignItems: "center", gap: 4, whiteSpace: "nowrap" }}
        >
          {label}
          {required && !optional && <span style={{ color: "var(--sky-700)" }}>*</span>}
        </label>
      )}
      <div style={{ position: "relative" }}>
        {prefix}
        {input}
        {hidden}
      </div>
      {toggle}
      {below}
    </div>
  );
}
