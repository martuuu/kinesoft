"use client";

/**
 * CF5-A (§32, diseño UX §1b) · botón «Guardar» con los tres estados por TEXTO. Generaliza el pie `InlineSave` de CF4
 * BTN (`configuracion/panels/practitioners/inline-save.tsx`, que ahora usa estas mismas piezas):
 * - sin cambios → «Sin cambios», deshabilitado, sin `aria-busy`;
 * - guardando → «Guardando…» (o `savingText`), `aria-busy` (el único con cursor de progreso);
 * - recién guardado y sin volver a editar → «Guardado ✓» (o `savedText`).
 *
 * Por qué por texto: el profesional guardaba y «la app se colgaba». No se colgaba: el botón quedaba deshabilitado con
 * el mismo texto, casi la misma opacidad y cursor de carga. En táctil la opacidad y el cursor ni se ven.
 *
 * «Deshabilitado» es `aria-disabled` + el clic cortado acá (CF4 ZF2, ZB-5), NO el `disabled` nativo: con el nativo, al
 * guardar con el teclado el botón pasaba a disabled y el navegador tiraba el foco al `<body>`. El CSS trata igual
 * `.k-btn[aria-disabled="true"]` y `:disabled`, y `aria-busy` les gana.
 *
 * **Regla para `type="submit"`:** el clic cortado acá frena el clic y el submit implícito con Enter que el navegador
 * convierte en clic sobre este botón, pero un form con OTRO botón por defecto, o un `requestSubmit()`, no pasan por acá.
 * El `onSubmit` del form tiene que chequear `save.busy || !dirty` igual.
 *
 * Uso con `useSaveAction`:
 *
 *     const save = useSaveAction();
 *     <SaveButton dirty={dirty} busy={save.isBusy("hours")} justSaved={save.justSaved("hours")}
 *       label="Guardar horarios" onSave={() => save.run(() => setHours(input), { key: "hours" })} />
 *
 * La región `role="status"` (oculta) se monta SIEMPRE: una región viva que aparece junto con su texto no la anuncian
 * todos los lectores de pantalla. Anuncia «Guardado ✓» cuando corresponde.
 */
import type { MouseEvent, ReactNode } from "react";
import { Button, type ButtonSize, type ButtonVariant } from "@/components/ui/button";

export const SAVE_BUTTON_COPY = {
  noChanges: "Sin cambios",
  saving: "Guardando…",
  saved: "Guardado ✓",
} as const;

export type SaveButtonInput = { dirty: boolean; busy: boolean; justSaved: boolean; label: string };
export type SaveButtonState = { text: string; disabled: boolean; busy: boolean; showSaved: boolean };

/** Puro: qué dice y cómo queda el botón. `busy` manda sobre todo (mientras guarda no hay «Sin cambios» ni «Guardado»). */
export function saveButtonState(s: SaveButtonInput): SaveButtonState {
  if (s.busy) return { text: SAVE_BUTTON_COPY.saving, disabled: true, busy: true, showSaved: false };
  if (!s.dirty) return { text: SAVE_BUTTON_COPY.noChanges, disabled: true, busy: false, showSaved: s.justSaved };
  return { text: s.label, disabled: false, busy: false, showSaved: false };
}

/**
 * Las props de accesibilidad y la guardia del clic para el `<Button>` (las comparten `SaveButton` e `InlineSave`).
 * Nunca `disabled` ni `busy` (los dos ponen el nativo). Con `onSave` ausente (un submit) solo se corta el clic
 * deshabilitado; si no, el clic sigue al form.
 */
export function saveButtonGuard(st: SaveButtonState, onSave?: () => void) {
  return {
    onClick: (e?: MouseEvent<HTMLButtonElement>) => {
      if (st.disabled) {
        e?.preventDefault();
        return;
      }
      onSave?.();
    },
    "aria-disabled": st.disabled || undefined,
    "aria-busy": st.busy || undefined,
  } as const;
}

export type SaveButtonProps = {
  /** Default `true`: un alta («Crear paciente») no tiene «Sin cambios». */
  dirty?: boolean;
  busy: boolean;
  justSaved?: boolean;
  /** El texto con cambios («Guardar horarios»). */
  label: ReactNode;
  onSave?: () => void;
  type?: "button" | "submit";
  variant?: ButtonVariant;
  size?: ButtonSize;
  block?: boolean;
  className?: string;
  savingText?: ReactNode;
  noChangesText?: ReactNode;
  savedText?: ReactNode;
  form?: string;
  "data-testid"?: string;
};

export function SaveButton({
  dirty = true,
  busy,
  justSaved = false,
  label,
  onSave,
  type = "button",
  variant = "primary",
  size,
  block,
  className,
  savingText,
  noChangesText,
  savedText,
  form,
  "data-testid": testId,
}: SaveButtonProps) {
  const st = saveButtonState({ dirty, busy, justSaved, label: "" });
  const text: ReactNode = st.busy
    ? (savingText ?? SAVE_BUTTON_COPY.saving)
    : !dirty
      ? st.showSaved
        ? (savedText ?? SAVE_BUTTON_COPY.saved)
        : (noChangesText ?? SAVE_BUTTON_COPY.noChanges)
      : label;
  return (
    <>
      <Button
        type={type}
        variant={variant}
        size={size}
        block={block}
        className={className}
        form={form}
        data-testid={testId}
        data-save-state={st.busy ? "saving" : !dirty ? (st.showSaved ? "saved" : "clean") : "dirty"}
        {...saveButtonGuard(st, onSave)}
      >
        {text}
      </Button>
      <span role="status" className="k-sr-only">
        {st.showSaved ? (typeof savedText === "string" ? savedText : SAVE_BUTTON_COPY.saved) : ""}
      </span>
    </>
  );
}
