"use client";

/**
 * [PP-UIK] Disparador + hoja, sin estado del lado de quien lo usa: así una page server (W4) abre una hoja sin tener que
 * escribir su propio client component. El contenido (`children`, `footer`) puede traer un `<form action={…}>` server;
 * para un «Volver» que cierre sin enviar: `<form method="dialog"><button>Volver</button></form>`.
 *
 * Si hay que cerrar la hoja desde código (p. ej. después de que la action respondió), W4 usa `PortalSheet` controlado.
 */
import { useState, type ReactNode } from "react";
import { PortalSheet, type PortalSheetProps } from "./sheet";

export type PortalSheetButtonProps = Omit<PortalSheetProps, "open" | "onClose"> & {
  /** Contenido del botón disparador. */
  label: ReactNode;
  /** Clase del disparador (W4 le pone la de su botón o la de una fila). */
  buttonClassName?: string;
  /** `aria-label` del disparador si `label` no es texto (p. ej. un ícono o la marca del consultorio). */
  buttonAriaLabel?: string;
};

export function PortalSheetButton({ label, buttonClassName, buttonAriaLabel, ...sheet }: PortalSheetButtonProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className={buttonClassName}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={buttonAriaLabel}
        onClick={() => setOpen(true)}
      >
        {label}
      </button>
      <PortalSheet {...sheet} open={open} onClose={() => setOpen(false)} />
    </>
  );
}
