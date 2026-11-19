import type { ButtonHTMLAttributes, ComponentProps, ReactNode } from "react";
import Link from "next/link";
import { cn } from "@/lib/cn";

/**
 * Botón del design system (C-F5). Server-safe: sin "use client", así lo pueden montar las superficies públicas
 * server (landing, sin-acceso, suspendido…) sin sumar JS.
 *
 * `size` y `block` son modificadores de C-F2 (`.k-btn-sm/md/lg`, `.k-btn-block`): la base `.k-btn` no cambia porque es
 * la densidad del workspace (PF1 migra por área). Sin `size` el botón se ve exactamente como antes de VX.
 */
export type ButtonVariant = "primary" | "lime" | "ghost" | "dark";
export type ButtonSize = "sm" | "md" | "lg";

type ButtonLookProps = { variant?: ButtonVariant; size?: ButtonSize; block?: boolean };

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  primary: "k-btn-primary",
  lime: "k-btn-lime",
  ghost: "k-btn-ghost",
  dark: "k-btn-dark",
};

const SIZE_CLASS: Record<ButtonSize, string> = { sm: "k-btn-sm", md: "k-btn-md", lg: "k-btn-lg" };

export function buttonClassName(o?: ButtonLookProps & { className?: string }): string {
  const variant = o?.variant ?? "primary";
  return cn("k-btn", VARIANT_CLASS[variant], o?.size && SIZE_CLASS[o.size], o?.block && "k-btn-block", o?.className);
}

/**
 * `busy` (CF4 BTN, §31.2): «está guardando/enviando». Deshabilita y pone `aria-busy`, que es lo ÚNICO que lleva
 * `cursor: progress` en `globals.css`. Antes todo `:disabled` tenía ese cursor y un botón «sin cambios» parecía colgado.
 * Deshabilitado sin `busy` = no se puede (cursor `not-allowed`, opacidad 0,5).
 *
 * `busyText` (CF5-A, §32): el texto mientras `busy` («Guardando…», «Eliminando…»). Reemplaza `children` SOLO con
 * `busy` y si se pasó: sin `busyText` el botón se ve exactamente como antes (los usos existentes ponen el texto ellos).
 * Así el botón cambia de texto en el mismo render en que `useSaveAction` marca su `key`, sin ternarios en cada pantalla.
 *
 * [GA LOAD-K] La A4 «Órbita» (el indicador de carga) la dibuja el CSS en `.k-btn[aria-busy="true"]::before`, no este
 * JSX: así la ganan sin cambios los 252 `busy` existentes, el `SaveButton` y los `<a class="k-btn">` que marca el script
 * de navegación, y el HTML queda igual (hay tests que afirman el markup exacto). Por eso `busy` sin `busyText` alcanza:
 * el texto se conserva y la A4 dice que está trabajando (antes esos 12 casos solo bajaban la opacidad).
 */
export function Button({
  variant = "primary",
  size,
  block,
  className,
  children,
  busy,
  busyText,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & ButtonLookProps & { busy?: boolean; busyText?: ReactNode }) {
  // `disabled` NO se desestructura: queda en la posición en que lo pasó el que llama, así el HTML conserva el orden de
  // atributos de antes de CF4 (hay tests que lo afirman). Con `busy` se reasigna la misma clave (no cambia de lugar).
  const props: ButtonHTMLAttributes<HTMLButtonElement> = { ...rest };
  if (busy) {
    props.disabled = true;
    props["aria-busy"] = true;
  }
  return (
    <button className={buttonClassName({ variant, size, block, className })} {...props}>
      {busy && busyText !== undefined ? busyText : children}
    </button>
  );
}

/**
 * Link con aspecto de botón: un solo `<a>`. Reemplaza `<Link><Button/></Link>`, que anida un `<button>` dentro de un
 * `<a>` (HTML inválido: dos paradas de tab, y el lector de pantalla anuncia «enlace, botón»). El ratchet
 * `tests/unit/ui-ratchets.test.ts` congela los que quedan para que solo bajen.
 */
export function ButtonLink({
  variant = "primary",
  size,
  block,
  className,
  ...rest
}: ComponentProps<typeof Link> & ButtonLookProps) {
  return <Link className={buttonClassName({ variant, size, block, className })} {...rest} />;
}
