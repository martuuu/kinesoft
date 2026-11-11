/**
 * [PP-UIK] Header compacto del portal (prototipo «.bar»): 56 px + safe-area arriba, translúcido y pegado arriba.
 *
 * - `back`: «‹ Volver» (chevron + texto, 44 px) para las pantallas empujadas (detalle de turno, pagar, etc.).
 * - `brand`: SLOT para la marca del consultorio. PP0-b: tocar el nombre abre el cambio de consultorio; acá solo está el
 *   lugar y `PortalHeaderBrand` (presentación). Qué hace el toque (link al hub o una hoja) lo decide W4.
 *   En escritorio la marca vive en el riel (`railHeader` de la barra), así que el slot se oculta salvo
 *   `brandOnDesktop`.
 * - `title`: centrado (no es h1: el título grande de la pantalla lo pone la page).
 * - `actions`: a la derecha (íconos de 44).
 * Server component: sin JS.
 */
import Link from "next/link";
import type { ReactNode } from "react";
import { ChevronDown, ChevronLeft } from "./icons";
import s from "./header.module.css";

export type PortalHeaderProps = {
  back?: { href: string; label?: string };
  brand?: ReactNode;
  title?: ReactNode;
  actions?: ReactNode;
  /** Mostrar `brand` también en escritorio (default false: ahí la marca está en el riel). */
  brandOnDesktop?: boolean;
};

export function PortalHeader({ back, brand, title, actions, brandOnDesktop = false }: PortalHeaderProps) {
  return (
    <header
      className={s.header}
      data-has-title={title ? "" : undefined}
      data-brand-desktop={brandOnDesktop ? "" : undefined}
    >
      <div className={s.start}>
        {back ? (
          <Link href={back.href} className={s.back}>
            <ChevronLeft />
            <span>{back.label ?? "Volver"}</span>
          </Link>
        ) : null}
        {brand ? <div className={s.brandSlot}>{brand}</div> : null}
      </div>
      {title ? <div className={s.title}>{title}</div> : null}
      <div className={s.end}>{actions}</div>
    </header>
  );
}

export type PortalHeaderBrandProps = {
  name: string;
  /** Logo o iniciales del consultorio (lo arma W4 con el logo del tenant). */
  logo?: ReactNode;
  /** Con `href`, la marca es un link con chevron hacia abajo (PP0-b: cambiar de consultorio). */
  href?: string;
  /** Se suma al nombre en el `aria-label` del link. */
  switchLabel?: string;
};

export function PortalHeaderBrand({ name, logo, href, switchLabel = "Cambiar de consultorio" }: PortalHeaderBrandProps) {
  const inner = (
    <>
      {logo ? <span className={s.logo}>{logo}</span> : null}
      <span className={s.brandName}>{name}</span>
      {href ? <ChevronDown className={s.brandChev} /> : null}
    </>
  );
  // Sin href es un <span>: puede ir de `label` de un `PortalSheetButton` (un <div> dentro de <button> no es válido).
  return href ? (
    <Link href={href} className={s.brand} aria-label={`${name} · ${switchLabel}`}>
      {inner}
    </Link>
  ) : (
    <span className={s.brand}>{inner}</span>
  );
}
