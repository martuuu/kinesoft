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
 * catálogo ni sugerencias, y el chequeo de repetidos es por clave de teléfono (`phoneKey`), no por slug.
 *
 * GA WA2 · TEL-U-PAT2 (C-TEL-3, «Adopción» fila 3): el campo para agregar un teléfono es el `PhoneInput` (modo `any`,
 * compacto, controlado): la persona ve «Se guarda como …» antes de sumarlo y el chip queda en E.164, mostrado con
 * `formatPhone` (un crudo viejo de la lista se muestra tal cual). El `PhoneInput` no expone `onKeyDown`: el Enter se
 * agarra en el contenedor (el evento burbujea), y para vaciarlo después de agregar se remonta con `resetKey` (un
 * `value` nuevo con el foco adentro no pisa lo que se escribe, a propósito) y se le devuelve el foco.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { IconPlus, IconX } from "@/components/ui/icons";
import { PhoneInput } from "@/components/ui/phone-input";
import { formatPhone } from "@/lib/phone";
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
  /** Sube con cada «Agregar» que sumó: remonta el campo para dejarlo vacío. */
  resetKey: number;
};

/**
 * Estado de una lista de contactos. `main` = el teléfono/email principal de la ficha al abrir el formulario: sumarlo
 * como «otro» es un error de carga (quedaría dos veces), así que se avisa en el momento.
 */
export function useContactList(kind: ContactKind, initial: readonly string[] | undefined, main?: string | null): ContactListState {
  const [items, setItems] = useState<string[]>(() => [...(initial ?? [])]);
  const [draft, setDraftRaw] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);
  return {
    items,
    draft,
    error,
    resetKey,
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
      setResetKey((k) => k + 1);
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
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    // Enter agrega el contacto; sin esto enviaría el formulario entero con el dato a medio cargar. En el teléfono llega
    // burbujeando desde el `PhoneInput` (solo desde un input: Enter sobre el interruptor Celular / Fijo es un clic).
    if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") {
      e.preventDefault();
      state.add();
    }
  };
  // Después de «Agregar», el campo nuevo (remontado) recibe el foco para cargar el siguiente.
  const addRowRef = useRef<HTMLDivElement>(null);
  const firstReset = useRef(true);
  useEffect(() => {
    if (firstReset.current) {
      firstReset.current = false;
      return;
    }
    addRowRef.current?.querySelector<HTMLInputElement>("input:not([type=hidden])")?.focus();
  }, [state.resetKey]);
  return (
    <div className="k-field" style={{ minWidth: 0 }} data-testid={`other-${kind}s`}>
      <label htmlFor={inputId} className="k-label">
        {copy.label}
      </label>
      {state.items.length > 0 && (
        <ul className={styles.chips} aria-label={copy.label}>
          {state.items.map((v, i) => (
            <li key={`${v}-${i}`} className={styles.chip}>
              <span className={styles.chipText}>{kind === "phone" ? formatPhone(v) : v}</span>
              <button
                type="button"
                className={styles.chipRemove}
                onClick={() => state.remove(i)}
                disabled={disabled}
                aria-label={`Quitar ${kind === "phone" ? formatPhone(v) : v}`}
              >
                <IconX size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {!full && (
        <div className={styles.addRow} ref={addRowRef} onKeyDown={onKeyDown}>
          {kind === "phone" ? (
            <div style={{ flex: 1, minWidth: 0 }}>
              {/* Sin `name` a propósito: la lista no viaja en el FormData (ver el encabezado). El borrador es el E.164
                  si ya sirve (respeta el interruptor Celular / Fijo) o el texto tal cual (`addContact` dice qué falta). */}
              <PhoneInput
                key={state.resetKey}
                id={inputId}
                variant="compact"
                mode="any"
                optional
                autoComplete="off"
                ariaLabel={copy.label}
                placeholder={copy.placeholder}
                value={state.draft}
                onChange={(e164, meta) => state.setDraft(e164 ?? meta.raw)}
                disabled={disabled}
                error={error ?? undefined}
              />
            </div>
          ) : (
            <input
              id={inputId}
              className="k-input"
              // Sin `name` a propósito: la lista no viaja en el FormData (ver el encabezado).
              type="email"
              inputMode="email"
              autoComplete="off"
              value={state.draft}
              onChange={(e) => state.setDraft(e.target.value)}
              placeholder={copy.placeholder}
              disabled={disabled}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : hintId}
            />
          )}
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
      {/* En el teléfono el error ya lo muestra el `PhoneInput` debajo del campo (con su `aria-describedby`). */}
      {error && kind === "phone" && !full ? null : error ? (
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
