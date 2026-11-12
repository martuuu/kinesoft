/**
 * [PP-UIK] Lista agrupada estilo nativo del portal (prototipo «.list» / «.row»): tarjeta con filas separadas por una
 * línea que arranca después del ícono. Server component sin estado; también se puede usar adentro de un client
 * component (ahí `onClick` funciona).
 *
 * La fila elige su elemento por lo que recibe:
 * - `href` → `<Link>` con chevron (navega);
 * - `type` (`"submit"`/`"button"`) u `onClick` → `<button>` (p. ej. «Cerrar sesión» dentro de un `<form>` POST);
 * - nada → fila estática (dato de solo lectura con `trailing`).
 * Altura mínima 52 px (≥ 44 de target).
 */
import Link from "next/link";
import type { ReactNode } from "react";
import { ChevronRight } from "./icons";
import s from "./list.module.css";

export type PortalListProps = {
  /** Encabezado chico arriba de la tarjeta (h2). */
  title?: ReactNode;
  /** Aclaración chica abajo de la tarjeta (p. ej. «Los usa el consultorio si te hace una factura»). */
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
};

export function PortalList({ title, footer, children, className }: PortalListProps) {
  return (
    <section className={className ? `${s.section} ${className}` : s.section}>
      {title ? <h2 className={s.title}>{title}</h2> : null}
      <ul className={s.list} role="list">
        {children}
      </ul>
      {footer ? <p className={s.footer}>{footer}</p> : null}
    </section>
  );
}

export type PortalListRowProps = {
  title: ReactNode;
  subtitle?: ReactNode;
  /**
   * [PP-ZF2-3] (ZB-5) Fila de DATO: el rótulo (`subtitle`, chico) va ARRIBA y el valor (`title`) abajo, como el
   * prototipo (`#turno`, `#perfil`, «gestionar»: «Servicio» / «Kinesio A · 45 min»). Sin la prop, el orden de las filas
   * de navegación (título arriba, aclaración abajo). Solo cambia el orden en el DOM: lectores de pantalla leen
   * «Servicio, Kinesio A» igual que se ve.
   */
  labelFirst?: boolean;
  /** Valor a la derecha (dato o estado). */
  trailing?: ReactNode;
  /** Ícono de 19 px en una caja de 32 (hereda `currentColor`). */
  icon?: ReactNode;
  iconTone?: "brand" | "danger" | "neutral";
  /** «danger» pinta el título en rojo (p. ej. «Eliminar mi cuenta»). */
  tone?: "default" | "danger";
  href?: string;
  /** Con `href`: chevron (default true). Sin `href`: default false. */
  chevron?: boolean;
  type?: "button" | "submit";
  /** Con `type="submit"` fuera del form: el id del form. */
  form?: string;
  name?: string;
  value?: string;
  disabled?: boolean;
  onClick?: () => void;
};

export function PortalListRow({
  title,
  subtitle,
  labelFirst = false,
  trailing,
  icon,
  iconTone = "brand",
  tone = "default",
  href,
  chevron,
  type,
  form,
  name,
  value,
  disabled,
  onClick,
}: PortalListRowProps) {
  const showChevron = chevron ?? Boolean(href);
  const data = {
    "data-tone": tone === "danger" ? "danger" : undefined,
    "data-icon": icon ? iconTone : undefined,
    "data-chevron": showChevron ? "" : undefined,
  };
  const inner = (
    <>
      {icon ? (
        <span className={s.icon} aria-hidden="true">
          {icon}
        </span>
      ) : null}
      <span className={s.main}>
        {labelFirst && subtitle ? <span className={s.sub}>{subtitle}</span> : null}
        <span className={s.rowTitle}>{title}</span>
        {!labelFirst && subtitle ? <span className={s.sub}>{subtitle}</span> : null}
      </span>
      {trailing ? <span className={s.trailing}>{trailing}</span> : null}
      {showChevron ? <ChevronRight className={s.chev} /> : null}
    </>
  );
  let row: ReactNode;
  if (href) {
    row = (
      <Link href={href} className={s.row} {...data}>
        {inner}
      </Link>
    );
  } else if (type || onClick) {
    row = (
      <button
        type={type ?? "button"}
        className={s.row}
        form={form}
        name={name}
        value={value}
        disabled={disabled}
        onClick={onClick}
        {...data}
      >
        {inner}
      </button>
    );
  } else {
    row = (
      <div className={s.row} {...data}>
        {inner}
      </div>
    );
  }
  return <li className={s.item}>{row}</li>;
}
