"use client";

/**
 * Pie «Guardar» de los editores EN LÍNEA de Mi agenda / Profesionales › Horarios (anticipación, reglas de la agenda y,
 * por handoff, el tope `BookingCapEditor`). CF4 BTN (§31.2).
 *
 * Por qué existe: el profesional guardaba «Tu anticipación del turnero» y la app «se colgaba». No se colgaba: después
 * de guardar bien el botón quedaba deshabilitado (sin cambios) con el mismo texto «Guardar anticipación», casi la misma
 * opacidad y el cursor de «cargando» que `globals.css` le ponía a todo `.k-btn:disabled`. Un botón que parece normal,
 * con cursor de carga, que no hace nada al clic. Los tres estados se distinguen ahora por TEXTO (no solo por cursor u
 * opacidad, que en táctil ni se ven):
 * - sin cambios → «Sin cambios», deshabilitado, sin `aria-busy`;
 * - guardando → «Guardando…», `busy` (deshabilitado + `aria-busy`, el único que lleva cursor de progreso);
 * - recién guardado → «Guardado ✓» al lado (role=status), hasta que se vuelve a editar.
 *
 * CF4 ZF2 (ZB-5): «deshabilitado» es `aria-disabled` + el clic cortado acá, NO el `disabled` nativo. Con el nativo, al
 * guardar con el teclado (Enter/Espacio sobre el botón) el botón pasaba a disabled («Guardando…» y después «Sin
 * cambios») y el navegador tiraba el foco al `<body>`: quien usa teclado o lector perdía dónde estaba. El CSS trata
 * igual `.k-btn[aria-disabled="true"]` y `:disabled` (not-allowed, 0,5) y `aria-busy` le gana con el de progreso. Solo
 * acá: el resto de la app sigue con `disabled`/`busy` de `Button`.
 *
 * El `role="status"` se monta SIEMPRE (vacío cuando no hay nada): una región viva que aparece junto con su texto no la
 * anuncian todos los lectores de pantalla.
 */
import { Button } from "@/components/ui/button";

export const INLINE_SAVE_COPY = {
  noChanges: "Sin cambios",
  saving: "Guardando…",
  saved: "Guardado ✓",
} as const;

export type InlineSaveInput = { dirty: boolean; busy: boolean; justSaved: boolean; label: string };

/** Puro: qué dice y cómo queda el botón. `busy` manda sobre todo (mientras guarda no hay «Sin cambios» ni «Guardado»). */
export function inlineSaveState(s: InlineSaveInput): {
  text: string;
  disabled: boolean;
  busy: boolean;
  showSaved: boolean;
} {
  if (s.busy) return { text: INLINE_SAVE_COPY.saving, disabled: true, busy: true, showSaved: false };
  if (!s.dirty) return { text: INLINE_SAVE_COPY.noChanges, disabled: true, busy: false, showSaved: s.justSaved };
  return { text: s.label, disabled: false, busy: false, showSaved: false };
}

export function InlineSave({
  dirty,
  busy,
  justSaved,
  label,
  onSave,
  error,
}: InlineSaveInput & {
  onSave: () => void;
  /** Error sin campo (permiso, «no encontrado»): va abajo, con role=alert, en lugar del «Guardado ✓». */
  error?: string | null;
}) {
  const st = inlineSaveState({ dirty, busy, justSaved, label });
  return (
    <div
      data-inline-save
      style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 12, flexWrap: "wrap" }}
    >
      {error ? (
        <span role="alert" style={{ fontSize: 12.5, fontWeight: 600, color: "var(--danger-fg)" }}>
          {error}
        </span>
      ) : (
        <span role="status" style={{ fontSize: 12.5, fontWeight: 600, color: "var(--navy-900)" }}>
          {st.showSaved ? INLINE_SAVE_COPY.saved : ""}
        </span>
      )}
      <Button
        type="button"
        variant="primary"
        onClick={() => {
          if (!st.disabled) onSave();
        }}
        aria-disabled={st.disabled || undefined}
        aria-busy={st.busy || undefined}
      >
        {st.text}
      </Button>
    </div>
  );
}
