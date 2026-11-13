"use client";

/**
 * BC1 M30 (IMP-UI4): campos nuevos de la ficha que comparten «Cargar paciente» y «Editar paciente / Editar datos».
 *
 *  - `PatientSexField`: «Sexo» opcional (Femenino / Masculino / X / Prefiero no decir; `lib/patient-sex.ts`). Radios
 *    con `name="sex"`: viaja en el FormData como el resto de los datos personales. La primera opción («Sin
 *    especificar») es `""`, que en la edición BORRA el sexo y en el alta es «sin dato».
 *  - `ContactListField` + `useContactList`: «Otros teléfonos» / «Otros emails» (≤ 5) como chips con «Quitar» y un campo
 *    para agregar. No son inputs con `name` (el FormData no sabe de listas): el formulario los lee del hook al guardar
 *    (`contactsToSubmit`) y los pasa al dirty-guard como estado extra.
 *
 * Por qué no `TagCombobox` (components/ui): es un buscador de etiquetas con sugerencias y alta remota; acá no hay
 * catálogo ni sugerencias, y el chequeo de repetidos es por clave de teléfono (últimos 8 dígitos), no por slug.
 */
import { useId, useState, type KeyboardEvent } from "react";
import { IconPlus, IconX } from "@/components/ui/icons";
import { PATIENT_SEX_LABELS, PATIENT_SEX_VALUES } from "@/lib/patient-sex";
import {
  CONTACT_LIST_COPY,
  PATIENT_OTHER_CONTACTS_MAX,
  addContact,
  contactsToSubmit,
  removeContact,
  type ContactKind,
} from "./contact-list-logic";
import styles from "./patient-extra-fields.module.css";

/** Opciones de «Sexo» (puro; lo usa el test). `""` primero: no obliga a elegir. */
export function patientSexOptions(): { value: string; label: string }[] {
  return [{ value: "", label: "Sin especificar" }, ...PATIENT_SEX_VALUES.map((v) => ({ value: v, label: PATIENT_SEX_LABELS[v] }))];
}

/**
 * «Sexo» como opciones a la vista (radios con forma de chip) y no como `select`: son cinco cortas, se eligen con un toque
 * en el celular y se ve lo cargado sin abrir nada. Radios nativos (ocultos a la vista, no al teclado ni al lector): las
 * flechas cambian la opción y el valor viaja en el FormData como `sex`. «Sin especificar» arranca marcada si la ficha no
 * tiene dato, así el campo siempre manda algo: `""` en la edición borra y en el alta es «sin dato».
 */
export function PatientSexField({ defaultValue, error }: { defaultValue?: string | null; error?: string }) {
  const id = useId();
  const current = defaultValue ?? "";
  return (
    <fieldset className={styles.sexField} aria-describedby={error ? `${id}-error` : undefined} data-testid="patient-sex-field">
      <legend className="k-label">Sexo (opcional)</legend>
      <div className={styles.sexOptions}>
        {patientSexOptions().map((o) => (
          <label key={o.value || "none"} className={styles.sexOption}>
            <input type="radio" name="sex" value={o.value} defaultChecked={o.value === current} className="k-sr-only" />
            <span>{o.label}</span>
          </label>
        ))}
      </div>
      {error && (
        <div id={`${id}-error`} className="k-field-error" role="alert">
          {error}
        </div>
      )}
    </fieldset>
  );
}

export type ContactListState = {
  items: string[];
  draft: string;
  error: string | null;
  setDraft: (v: string) => void;
  add: () => void;
  remove: (index: number) => void;
  /** La lista a guardar (incluye lo escrito y no agregado: el server lo valida). */
  toSubmit: () => string[];
};

/**
 * Estado de una lista de contactos. `main` = el teléfono/email principal de la ficha al abrir el formulario: sumarlo
 * como «otro» es un error de carga (quedaría dos veces), así que se avisa en el momento.
 */
export function useContactList(kind: ContactKind, initial: readonly string[] | undefined, main?: string | null): ContactListState {
  const [items, setItems] = useState<string[]>(() => [...(initial ?? [])]);
  const [draft, setDraftRaw] = useState("");
  const [error, setError] = useState<string | null>(null);
  return {
    items,
    draft,
    error,
    setDraft: (v) => {
      setDraftRaw(v);
      if (error) setError(null);
    },
    add: () => {
      const r = addContact(kind, items, draft, main);
      if (r.kind === "noop") return;
      if (r.kind === "error") {
        setError(r.message);
        return;
      }
      setItems(r.list);
      setDraftRaw("");
      setError(null);
    },
    remove: (index) => {
      setItems((list) => removeContact(list, index));
      setError(null);
    },
    toSubmit: () => contactsToSubmit(items, draft),
  };
}

export function ContactListField({
  kind,
  state,
  disabled = false,
  serverError,
}: {
  kind: ContactKind;
  state: ContactListState;
  disabled?: boolean;
  /** Error del server para esta lista (`fieldErrors.otherPhones` / `otherEmails`), si lo hubo. */
  serverError?: string;
}) {
  const copy = CONTACT_LIST_COPY[kind];
  const id = useId();
  const inputId = `${id}-input`;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const full = state.items.length >= PATIENT_OTHER_CONTACTS_MAX;
  const error = state.error ?? serverError ?? null;
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    // Enter agrega el contacto; sin esto enviaría el formulario entero con el dato a medio cargar.
    if (e.key === "Enter") {
      e.preventDefault();
      state.add();
    }
  };
  return (
    <div className="k-field" style={{ minWidth: 0 }} data-testid={`other-${kind}s`}>
      <label htmlFor={inputId} className="k-label">
        {copy.label}
      </label>
      {state.items.length > 0 && (
        <ul className={styles.chips} aria-label={copy.label}>
          {state.items.map((v, i) => (
            <li key={`${v}-${i}`} className={styles.chip}>
              <span className={styles.chipText}>{v}</span>
              <button
                type="button"
                className={styles.chipRemove}
                onClick={() => state.remove(i)}
                disabled={disabled}
                aria-label={`Quitar ${v}`}
              >
                <IconX size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {!full && (
        <div className={styles.addRow}>
          <input
            id={inputId}
            className="k-input"
            // Sin `name` a propósito: la lista no viaja en el FormData (ver el encabezado).
            type={kind === "email" ? "email" : "tel"}
            inputMode={kind === "email" ? "email" : "tel"}
            autoComplete="off"
            value={state.draft}
            onChange={(e) => state.setDraft(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={copy.placeholder}
            disabled={disabled}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : hintId}
          />
          <button
            type="button"
            className={`k-btn k-btn-ghost ${styles.addButton}`}
            onClick={state.add}
            disabled={disabled || state.draft.trim() === ""}
            // El rótulo visible se esconde en el celular (queda el «+»): el nombre accesible no depende de él.
            aria-label={copy.add}
          >
            <IconPlus size={12} />
            <span className={styles.addLabel} aria-hidden>
              Agregar
            </span>
          </button>
        </div>
      )}
      {error ? (
        <div id={errorId} className="k-field-error" role="alert">
          {error}
        </div>
      ) : (
        <div id={hintId} className="k-hint">
          {full ? CONTACT_LIST_COPY.full(PATIENT_OTHER_CONTACTS_MAX) : CONTACT_LIST_COPY.hint(PATIENT_OTHER_CONTACTS_MAX)}
        </div>
      )}
    </div>
  );
}
