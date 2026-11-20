"use client";

import type { ReactNode } from "react";
import { useFormStatus } from "react-dom";

/**
 * GA · LOAD-PUB (relevamiento LOAD-0 §2.d/§2.f) · botón de envío de un `<form action={serverAction}>` del portal, con
 * el look del portal (clases del CSS module que pasa quien lo usa) y no el de `.k-btn` (por eso no es `SubmitButton`).
 * Lo usan las páginas server del portal cuyos forms no daban señal mientras el server trabajaba: «Aceptar invitación»
 * (`/portal/vincular`) y «Buscar mis consultorios» (hub).
 *
 * - `useFormStatus` (el form de afuera tiene la server action) → `aria-busy` y la A4 «Órbita» de `.k-busy` (CSS de
 *   `globals.css`, sin JS de más) y el texto de `busyText`.
 * - `aria-disabled` y no `disabled` (criterio de `SubmitButton`): el foco no salta y el lector anuncia el cambio; el
 *   segundo clic se frena en `onClick` (un doble POST mandaba dos veces).
 *
 * Superficie liviana (C-F7): solo `react-dom`. Nada de toast, modal ni framer.
 */
export function PortalFormSubmit({
  className,
  busyText,
  children,
}: {
  className?: string;
  /** Texto mientras envía. Sin él se conserva `children` y la A4 dice que trabaja. */
  busyText?: ReactNode;
  children: ReactNode;
}) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      className={className ? `${className} k-busy` : "k-busy"}
      aria-busy={pending || undefined}
      aria-disabled={pending || undefined}
      onClick={(e) => {
        if (pending) e.preventDefault();
      }}
    >
      {pending && busyText !== undefined ? busyText : children}
    </button>
  );
}
