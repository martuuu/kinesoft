"use client";

/**
 * BC2 W3 · U-VIS · selector «Solo yo» (default, decisión 8) / «Compartida con…» para formularios (alta de ficha, «Más
 * datos» de la ficha rápida, subir un archivo). Controlado y sin red: el caller guarda el registro y, después, manda
 * `visibilityGranteeIds(value)` a `shareClinicalRecord` en el mismo `save.run`.
 *
 * Accesibilidad: `role="radiogroup"` con nombre (`aria-labelledby` a la leyenda), radios nativos con `<label>`, la
 * lista de profesionales como grupo con su propio nombre y el aviso de «elegí al menos uno» en `aria-live`. Al pasar a
 * «Compartida con…» el foco va a la primera casilla.
 */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { RecipientChecklist } from "./recipient-checklist";
import { CLINICAL_SHARE_COPY, selectableRecipients } from "./logic";
import type { ClinicalVisibilitySelectorProps } from "./types";

export function ClinicalVisibilitySelector({
  value,
  onChange,
  recipients,
  authorPractitionerId,
  alreadySeeingIds,
  subject = "NOTE",
  disabled,
  idPrefix,
  legend,
}: ClinicalVisibilitySelectorProps) {
  const autoId = useId();
  const id = idPrefix ?? `cvs${autoId.replace(/:/g, "")}`;
  const people = useMemo(() => selectableRecipients(recipients, authorPractitionerId), [recipients, authorPractitionerId]);
  const seeing = useMemo(() => new Set(alreadySeeingIds ?? []), [alreadySeeingIds]);
  const selected = useMemo(
    () => new Set(value.mode === "shared" ? value.practitionerIds : []),
    [value]
  );
  const shareable = people.some((p) => !seeing.has(p.practitionerId));
  const shared = value.mode === "shared";
  const pickedCount = people.filter((p) => selected.has(p.practitionerId) && !seeing.has(p.practitionerId)).length;

  // Foco a la primera casilla SOLO cuando el usuario elige «Compartida con…» (no al montar con un valor ya compartido).
  const firstBox = useRef<HTMLInputElement | null>(null);
  const [focusPending, setFocusPending] = useState(false);
  useEffect(() => {
    if (focusPending && shared) {
      firstBox.current?.focus();
      setFocusPending(false);
    }
  }, [focusPending, shared]);

  const setMode = (mode: "private" | "shared") => {
    if (mode === value.mode) return;
    if (mode === "private") onChange({ mode: "private" });
    else {
      setFocusPending(true);
      onChange({ mode: "shared", practitionerIds: [] });
    }
  };
  const toggle = (pid: string) => {
    const ids = value.mode === "shared" ? value.practitionerIds : [];
    onChange({ mode: "shared", practitionerIds: ids.includes(pid) ? ids.filter((x) => x !== pid) : [...ids, pid] });
  };

  const radio = (mode: "private" | "shared", text: string, off?: boolean) => (
    <label
      htmlFor={`${id}-${mode}`}
      style={{ display: "inline-flex", alignItems: "center", gap: 8, minHeight: 36, fontSize: 13, color: off ? "var(--navy-300)" : "var(--navy-900)", cursor: off || disabled ? "default" : "pointer" }}
    >
      <input
        id={`${id}-${mode}`}
        type="radio"
        name={`${id}-mode`}
        value={mode}
        checked={value.mode === mode}
        disabled={disabled || off}
        aria-describedby={`${id}-hint`}
        onChange={() => setMode(mode)}
        style={{ width: 16, height: 16, accentColor: "var(--sky-700)" }}
      />
      {text}
    </label>
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div id={`${id}-legend`} style={{ fontSize: 12, fontWeight: 600, color: "var(--navy-500)" }}>
        {legend ?? CLINICAL_SHARE_COPY.legend(subject)}
      </div>
      <div role="radiogroup" aria-labelledby={`${id}-legend`} style={{ display: "flex", flexWrap: "wrap", gap: "4px 16px" }}>
        {radio("private", CLINICAL_SHARE_COPY.private)}
        {radio("shared", CLINICAL_SHARE_COPY.sharedWith(subject), !shareable && !shared)}
      </div>
      <p id={`${id}-hint`} style={{ margin: 0, fontSize: 11.5, color: "var(--navy-500)", lineHeight: 1.4 }}>
        {!shareable && !shared
          ? CLINICAL_SHARE_COPY.noRecipients
          : shared
            ? CLINICAL_SHARE_COPY.sharedHint(subject)
            : CLINICAL_SHARE_COPY.privateHint(subject)}
      </p>
      {shared && (
        <div role="group" aria-labelledby={`${id}-shared`} style={{ marginTop: 2 }}>
          <span id={`${id}-shared`} className="k-sr-only">
            {CLINICAL_SHARE_COPY.sharedWith(subject)}
          </span>
          <RecipientChecklist
            idPrefix={id}
            people={people}
            selected={selected}
            alreadySeeing={seeing}
            subject={subject}
            disabled={disabled}
            onToggle={toggle}
            firstRef={(el) => {
              firstBox.current = el;
            }}
          />
          <p aria-live="polite" style={{ margin: "4px 0 0", fontSize: 11.5, color: "var(--danger-fg)", minHeight: 0 }}>
            {pickedCount === 0 ? CLINICAL_SHARE_COPY.pickAtLeastOne : ""}
          </p>
        </div>
      )}
    </div>
  );
}
