"use client";

/**
 * [PP-UIK] Hoja del portal: `<dialog>` nativo + `@starting-style` (plan §33 §5.1, prototipo «dialog.sheet»).
 *
 * Por qué así y no `Drawer`/`Modal`/`useConfirm`: esos traen framer y los providers del workspace, prohibidos en las
 * superficies públicas (C-F3, `public-surface-imports`). `showModal()` da gratis lo que el Drawer hace a mano:
 * - foco atrapado (el resto de la página queda inerte) y devuelto al disparador al cerrar;
 * - Escape (evento `cancel`; con `dismissible={false}` se bloquea);
 * - capa superior, sin pelear z-index con la barra ni el header.
 * El cierre al tocar el fondo es un clic cuyo target es el `<dialog>` mismo: el padding vive en `.body`, así que un clic
 * adentro nunca tiene como target al dialog. La animación es CSS (220 ms entrada / 160 salida; 0 con reduced motion).
 * Isla ≤ 2 kB gz (lo mide `pp-ui-k.test.tsx`).
 *
 * El botón «Cerrar» va PRIMERO en el DOM: `showModal()` enfoca el primer foco posible, y en una confirmación
 * («Avisar que no puedo ir») no puede ser la acción. Para un «Volver» dentro del contenido: `<form method="dialog">`.
 *
 * Uso controlado (W4, desde un client component): `<PortalSheet open={o} onClose={() => setO(false)} title=… />`.
 * Desde una page server: `PortalSheetButton` (sheet-button.tsx).
 */
import { useEffect, useId, useRef, type ReactNode } from "react";
import { CloseIcon } from "./icons";
import s from "./sheet.module.css";

export type PortalSheetProps = {
  open: boolean;
  /** Se llama al cerrarse por cualquier vía (Escape, fondo, «Cerrar», `form method="dialog"`). */
  onClose: () => void;
  /** Título (h2): es el `aria-labelledby` del dialog. */
  title: ReactNode;
  /** Bajada (p): `aria-describedby`. */
  description?: ReactNode;
  children?: ReactNode;
  /** Acciones al pie (botones o un form). */
  footer?: ReactNode;
  /** `aria-label` de la X. */
  closeLabel?: string;
  /** false = sin X, sin Escape y sin cierre por el fondo (p. ej. mientras se guarda). Default true. */
  dismissible?: boolean;
};

export function PortalSheet({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  closeLabel = "Cerrar",
  dismissible = true,
}: PortalSheetProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className={s.sheet}
      aria-labelledby={`${id}t`}
      aria-describedby={description ? `${id}d` : undefined}
      onClose={onClose}
      onCancel={dismissible ? undefined : (e) => e.preventDefault()}
      onClick={dismissible ? (e) => e.target === e.currentTarget && e.currentTarget.close() : undefined}
    >
      <div className={s.body}>
        {dismissible ? (
          <button type="button" className={s.close} aria-label={closeLabel} onClick={() => ref.current?.close()}>
            <CloseIcon />
          </button>
        ) : null}
        <span className={s.grab} aria-hidden="true" />
        <h2 id={`${id}t`} className={s.title}>
          {title}
        </h2>
        {description ? (
          <p id={`${id}d`} className={s.description}>
            {description}
          </p>
        ) : null}
        {children ? <div className={s.content}>{children}</div> : null}
        {footer ? <div className={s.footer}>{footer}</div> : null}
      </div>
    </dialog>
  );
}
