"use client";

import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { buttonClassName, type ButtonSize, type ButtonVariant } from "@/components/ui/button";

/**
 * [GA · LOAD-SUB] Botón de envío de un `<form>` con estado «enviando», sin que la pantalla tenga que llevar el estado.
 * Generaliza `AuthSubmit` (VX2-a), que queda como envoltorio fino (relevamiento LOAD-0 §4.5). Lo adoptan en W2 los
 * ~8 forms con server action de los server components (`elegir-consultorio`, `aceptar-terminos`, MFA, `vincular`…),
 * que hoy no muestran nada mientras el server trabaja (ratchet `serverFormWithoutPending`).
 *
 * De dónde sale el «enviando», en este orden:
 * 1. `pending` (controlado): quien llama ya lo sabe (p. ej. `useFormState` en un client component).
 * 2. `useFormStatus()`: el form que lo contiene tiene una server action (`<form action={fn}>`).
 * 3. El `submit` NATIVO del form (POST/GET a una ruta, como el login a `/api/auth/sign-in`): el documento se va y no
 *    hay `pending` de React. Se escucha en `window` y no en el form (`watchNativeSubmit`).
 *
 * El indicador es la A4 que dibuja el CSS en `.k-btn[aria-busy="true"]::before` (LOAD-K): acá solo va `aria-busy`.
 * Nada de `.k-spinner` propio (hallazgo M5 del revisor de W0: con los dos se veían dos indicadores).
 *
 * `aria-disabled` y no `disabled` mientras envía (criterio de `AuthSubmit`): un botón `disabled` pierde el foco en
 * medio del envío y el lector de pantalla no anuncia el cambio de texto. El segundo clic se frena en `onClick` (en el
 * login, el rate limit es por IP+email: un doble POST gasta un intento). Por eso no se reusa `<Button busy>`, que pone
 * `disabled`.
 *
 * El orden del markup (`type` y después `class`) es el de `AuthSubmit`: hay tests de auth que lo afirman.
 */
export type SubmitButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  block?: boolean;
  /** Texto mientras envía («Ingresando…», «Guardando…»). Sin él se conserva `children` y la A4 dice que trabaja. */
  busyText?: ReactNode;
  /** Controlado: si viene, manda sobre `useFormStatus` y sobre el submit nativo. */
  pending?: boolean;
};

export function SubmitButton(props: SubmitButtonProps) {
  const { pending } = useFormStatus();
  return <SubmitButtonBase {...props} formPending={pending} />;
}

/**
 * `SubmitButton` sin `useFormStatus`: para un form NATIVO (o con `pending` controlado), como el login. Separado para
 * que esos forms no dependan del hook (VX-Z FX-auth): el react-dom estable de `node_modules`, el de los tests unit, no
 * lo trae (en la app lo da el React canary de Next).
 */
export function SubmitButtonBase({
  variant = "primary",
  size,
  block,
  className,
  children,
  busyText,
  pending,
  formPending = false,
  onClick,
  ...rest
}: SubmitButtonProps & { formPending?: boolean }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [submitted, setSubmitted] = useState(false);
  const controlled = pending !== undefined;

  useEffect(() => {
    if (controlled) return;
    const form = ref.current?.form;
    if (!form) return;
    return watchNativeSubmit(form, window, setSubmitted);
  }, [controlled]);

  const busy = controlled ? pending : formPending || submitted;
  return (
    <button
      ref={ref}
      type="submit"
      className={buttonClassName({ variant, size, block, className })}
      aria-busy={busy || undefined}
      aria-disabled={busy || undefined}
      {...rest}
      onClick={(e) => {
        if (busy) {
          e.preventDefault();
          return;
        }
        onClick?.(e);
      }}
    >
      {busy && busyText !== undefined ? busyText : children}
    </button>
  );
}

type WindowLike = Pick<Window, "addEventListener" | "removeEventListener">;

/**
 * Marca «enviando» cuando `form` hace un submit NATIVO, y lo apaga al volver con el bfcache (`pageshow` persistido:
 * el documento vuelve congelado en «Ingresando…»). Devuelve la limpieza.
 *
 * Por qué en `window` (burbuja) y no en el form: con un `<form action={fn}>` o un `onSubmit` que hace
 * `preventDefault`, React lo hace en su listener de `document` (Next 14 hidrata con `hydrateRoot(document, …)`). Un
 * listener en el form corre ANTES, ve `defaultPrevented = false` y dejaba el «enviando» pegado para siempre (lo que
 * obligó a separar `AuthSubmitStatus` en VX-Z). En `window` corre después de React: si React lo frenó, no es nativo y
 * el estado sale de `useFormStatus` o del que llama. Mismo criterio que el script de navegación (`ga-load-k-nav-script`).
 */
export function watchNativeSubmit(form: EventTarget, win: WindowLike, set: (busy: boolean) => void): () => void {
  const onSubmit = (e: Event) => {
    if (e.target === form && !e.defaultPrevented) set(true);
  };
  const onShow = (e: Event) => {
    if ((e as PageTransitionEvent).persisted) set(false);
  };
  win.addEventListener("submit", onSubmit);
  win.addEventListener("pageshow", onShow);
  return () => {
    win.removeEventListener("submit", onSubmit);
    win.removeEventListener("pageshow", onShow);
  };
}
