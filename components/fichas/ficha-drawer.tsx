"use client";

/**
 * [FC-3c] `FichaDrawer`: el mismo `FichaForm` adentro de un `Drawer` (composer abajo de 640 px, agenda, toast
 * «Atendido», Seguimiento, editar y enmendar). DIFERIDO: quien lo use lo carga por `next/dynamic` (el Drawer y su
 * motion no van en el first load de /pacientes/[id]; lo frena `hc-first-load-guard.test.ts`).
 *
 * - Alto completo: el `Drawer` ya es un panel de arriba abajo; abajo de 640 px `.k-drawer-panel` pasa a `inset: 0`
 *   (pantalla entera, encabezado sticky), que es el «Drawer de alto completo» de FC-UI-D9. No se toca la primitiva.
 * - Dirty-guard: cerrar con cambios pide confirmación, SALVO que haya borrador en memoria (`draftScope` en crear): ahí
 *   cerrar no pierde nada (FC-UI-D2), el borrador queda y el punto de la pestaña lo recuerda.
 * - Pasó la ventana de 24 h mientras editaba: el mismo drawer pasa a enmendar con el texto escrito (EV2-Z M5).
 * - [MB2-HC · C-MB2-HC] En el teléfono (`useUiTier`, solo comportamiento: el Drawer nunca sale en el HTML del server)
 *   crear abre la ficha RÁPIDA: el mismo `FichaForm` con `variant="quick"` (textarea plano, Tiptap no baja hasta «Dar
 *   formato»). Editar y enmendar siguen con el form completo. Lo decide `fichaDrawerVariant` (puro, con test).
 * - [BC2 W3 · U-FICHA] Editar una ficha propia muestra «Quién la ve» arriba del form (fuera del `<form>`: el panel de
 *   U-VIS comparte o deja de compartir en el acto y sus botones no pueden enviar la ficha).
 * - [MB2-HC · C-MB2-T] En tablet el panel mide `min(580px, 100vw − 64px)` (regla de `ficha-form.module.css`).
 */
import { useCallback, useState } from "react";
import { Drawer } from "@/components/ui/drawer";
import { FichaForm } from "@/components/fichas/ficha-form";
import { useUiTier } from "@/components/layout/ui-prefs-context";
import { fichaDrawerVariant } from "@/components/fichas/ficha-quick-logic";
import { FICHA_FORM_COPY as COPY } from "@/components/fichas/fichas-copy";
import { FichaEditShare } from "@/components/fichas/ficha-visibility-field";
import { canManageFichaShare } from "@/components/fichas/ficha-visibility-logic";
import type { FichaCarry, FichaDrawerProps, FichaFormMode } from "@/components/fichas/fichas-ui-types";

export const FICHA_DRAWER_WIDTH = 560;

export function fichaDrawerTitle(mode: FichaFormMode): string {
  if (mode.type === "edit") return COPY.editTitle;
  if (mode.type === "amend") return COPY.amendTitle;
  return COPY.newTitle;
}

export function FichaDrawer({ open, onClose, mode, onSaved, onDirtyChange, onSwitchToAmend, variant, ...rest }: FichaDrawerProps) {
  const [dirty, setDirty] = useState(false);
  const [override, setOverride] = useState<FichaFormMode | null>(null);
  const [carry, setCarry] = useState<FichaCarry | null>(null);
  const active = override ?? mode;
  const tier = useUiTier();
  // Si el teléfono gira (tier cambia) el form NO se re-monta (misma `key`): pasa de rápida a completa con el mismo
  // borrador; de completa a rápida, si ya tiene formato, la rápida sigue con el editor (`isPlainDoc` en el form).
  const quick = fichaDrawerVariant({ requested: variant, tier, mode: active.type }) === "quick";
  const keepsDraft = active.type === "create" && Boolean(rest.draftScope);

  // Estable: el form llama `onDirtyChange` en un effect con esta función de dependencia.
  const handleDirty = useCallback(
    (d: boolean) => {
      setDirty(d);
      onDirtyChange?.(d);
    },
    [onDirtyChange]
  );

  const close = (saved = false) => {
    setOverride(null);
    setCarry(null);
    setDirty(false);
    // Con borrador en memoria, cerrar no lo descarta: el «sucio» del caller (punto de la pestaña) sigue en pie.
    // Guardar sí lo limpia (el store ya lo borró).
    if (saved || !keepsDraft) onDirtyChange?.(false);
    onClose();
  };

  return (
    <Drawer
      open={open}
      onClose={() => close()}
      title={fichaDrawerTitle(active)}
      width={FICHA_DRAWER_WIDTH}
      dirty={dirty && !keepsDraft}
      dirtyMessage={COPY.dirtyMessage}
    >
      {active.type === "edit" && canManageFichaShare(active.note, rest.viewerPractitionerId) && <FichaEditShare note={active.note} />}
      <FichaForm
        key={active.type}
        {...rest}
        mode={active}
        variant={quick ? "quick" : "drawer"}
        carry={override ? carry : null}
        onDirtyChange={handleDirty}
        onCancel={() => close()}
        onSaved={(note, info) => {
          onSaved(note, info);
          close(true);
        }}
        onSwitchToAmend={
          // Solo una raíz se enmienda (EV2-D14). Si el caller maneja el pase él mismo, manda el suyo.
          active.type === "edit" && active.note.amendsNoteId == null
            ? (onSwitchToAmend ??
              ((c) => {
                setCarry(c.text.trim() === "" ? null : c);
                setOverride({ type: "amend", note: active.note });
              }))
            : undefined
        }
      />
    </Drawer>
  );
}
