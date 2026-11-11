/**
 * [PP-UIK] Marco del portal: contenedor de las container queries (PP0-g) y portador de la paleta del consultorio.
 *
 * - `container-type: inline-size`: la barra pasa a riel, la hoja a tarjeta centrada y el header se ensancha cuando el
 *   MARCO mide ≥ 900 px, no la ventana (así también funciona en una vista previa angosta o en un iframe).
 * - `palette` → `data-palette` (`[data-palette="mint"]` de app/globals.css reasigna `--sky-*`): «entrar» a un
 *   consultorio cambia el color de todo el portal sin tocar un componente. Sin paleta = la de la plataforma (hub).
 * - Orden en el DOM: header → main → barra. La barra va al final porque es `sticky` abajo (ver tab-bar.module.css) y
 *   porque el lector de pantalla llega primero al contenido; en escritorio la grilla la pone en la columna 1.
 *
 * Uso (W4, layout del consultorio): `<PortalShell palette={tenant.palette} header={<PortalHeader … />}
 * nav={<PortalTabBar … />}>{children}</PortalShell>`; en `template.tsx`: `<PageEnter>{children}</PageEnter>`.
 */
import type { ReactNode } from "react";
import s from "./shell.module.css";

export type PortalShellProps = {
  children: ReactNode;
  header?: ReactNode;
  /** La `PortalTabBar` (o nada, en flujos sin pestañas: ingreso, pagar). */
  nav?: ReactNode;
  /** `Tenant.palette` del consultorio (sin valor = plataforma). */
  palette?: string | null;
  /** id del `<main>` (destino del «Saltar al contenido»). */
  mainId?: string;
};

export function PortalShell({ children, header, nav, palette, mainId = "main" }: PortalShellProps) {
  return (
    <div className={s.shell} data-palette={palette || undefined}>
      <div className={s.frame}>
        <div className={s.content}>
          {header}
          <main id={mainId} className={s.main}>
            {children}
          </main>
        </div>
        {nav}
      </div>
    </div>
  );
}
