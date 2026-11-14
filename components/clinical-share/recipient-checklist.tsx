"use client";

/**
 * BC2 W3 · U-VIS · casillas de profesionales (interno: lo usan el selector y el panel). Inputs nativos con `<label
 * for>`: teclado y lectores de pantalla sin trucos. Quien ya lo ve sale marcado y deshabilitado con «Ya la ve».
 */
import type { ClinicalGrantPerson, ClinicalShareSubject } from "./types";
import { CLINICAL_SHARE_COPY } from "./logic";

export function RecipientChecklist({
  idPrefix,
  people,
  selected,
  alreadySeeing,
  subject,
  disabled,
  onToggle,
  describedBy,
  firstRef,
}: {
  idPrefix: string;
  people: readonly ClinicalGrantPerson[];
  selected: ReadonlySet<string>;
  alreadySeeing: ReadonlySet<string>;
  subject: ClinicalShareSubject;
  disabled?: boolean;
  onToggle: (practitionerId: string) => void;
  describedBy?: string;
  /** Para llevar el foco a la primera casilla habilitada cuando se abre la lista. */
  firstRef?: (el: HTMLInputElement | null) => void;
}) {
  let firstAssigned = false;
  return (
    <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 2, maxHeight: 220, overflowY: "auto" }}>
      {people.map((p) => {
        const sees = alreadySeeing.has(p.practitionerId);
        const on = sees || selected.has(p.practitionerId);
        const inputId = `${idPrefix}-r-${p.practitionerId}`;
        const isFirst = !sees && !disabled && !firstAssigned;
        if (isFirst) firstAssigned = true;
        return (
          <li key={p.practitionerId}>
            <label
              htmlFor={inputId}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                minHeight: 36,
                padding: "6px 8px",
                borderRadius: 8,
                cursor: sees || disabled ? "default" : "pointer",
                background: on && !sees ? "rgba(200,245,100,0.15)" : "transparent",
                color: sees ? "var(--navy-500)" : "var(--navy-900)",
                fontSize: 13,
              }}
            >
              <input
                id={inputId}
                ref={isFirst ? firstRef : undefined}
                type="checkbox"
                value={p.practitionerId}
                checked={on}
                disabled={sees || disabled}
                aria-describedby={describedBy}
                onChange={() => onToggle(p.practitionerId)}
                style={{ width: 16, height: 16, accentColor: "var(--sky-700)", flexShrink: 0 }}
              />
              <span style={{ flex: 1 }}>{p.name}</span>
              {sees && <span style={{ fontSize: 11.5, color: "var(--navy-500)" }}>{CLINICAL_SHARE_COPY.alreadySees(subject)}</span>}
            </label>
          </li>
        );
      })}
    </ul>
  );
}
