"use client";

/**
 * [MB2-PWA · C-MB2-INSTALL] Entrada «Instalar la app» («Con ícono propio y sin la barra del navegador», prototipo
 * `design_source/mb2/apariencia.html`): abre la guía con `openInstallGuide()` (`install-guide-events.ts`). Firma fijada por MB2-TIER:
 *  - `more`: fila `.k-sheet-row` de la hoja «Más» del celular (NAV la pone dentro de su grupo de ajustes, con el mismo
 *    interior que sus filas: ícono en caja de 36, texto con bajada y chevron);
 *  - `account-menu`: ítem del menú de cuenta del chrome «Barra superior» (`topbar-account-menu.tsx`), 44 px como los
 *    demás ítems;
 *  - `settings`: la misma fila dentro de su propio `.k-sheet-group` (una tarjeta suelta en Configuración › Avisos, CFG
 *    en W3).
 * `onOpen` (opcional): lo llama ANTES de abrir la guía, para que el menú u hoja que la contiene se cierre (si no, la
 * guía queda apilada sobre la hoja «Más»).
 *
 * No se muestra en la app instalada. Eso solo se sabe en el cliente (`display-mode`), así que en el server y al
 * hidratar no pinta nada y aparece recién después: lo contrario (pintarla y sacarla) haría parpadear «Instalar la app»
 * dentro de la app ya instalada. Los menús que la contienen se abren después de hidratar, así que ahí no hay salto.
 */
import { useSyncExternalStore, type CSSProperties } from "react";
import { INSTALL_ENTRY_COPY, isStandalone } from "@/lib/pwa-install-core";
// Del módulo mínimo y no del launcher: el launcher es `next/dynamic` en el AppShell y esta entrada está en el menú de
// cuenta; importarlo de ahí lo volvería a meter estático en el first load (E10).
import { openInstallGuide } from "@/components/pwa/install-guide-events";
import { IconDownload } from "@/components/pwa/icon-download";
import { IconChevR } from "@/components/ui/icons";
import rowStyles from "./bottom-nav.module.css";

export type InstallEntryVariant = "more" | "account-menu" | "settings";

const noopSubscribe = () => () => {};
/** true = mostrar. Server/hidratación: false (no se sabe si está instalada). */
function useShowInstallEntry(): boolean {
  return useSyncExternalStore(noopSubscribe, () => !isStandalone(window), () => false);
}

export function InstallEntry({ variant, onOpen }: { variant: InstallEntryVariant; onOpen?: () => void }) {
  const show = useShowInstallEntry();
  if (!show) return null;
  return (
    <InstallEntryView
      variant={variant}
      onOpen={() => {
        onOpen?.();
        openInstallGuide();
      }}
    />
  );
}

/** La vista sola (exportada para el render test: en `renderToStaticMarkup` `InstallEntry` es vacío por diseño). */
export function InstallEntryView({ variant, onOpen }: { variant: InstallEntryVariant; onOpen: () => void }) {
  if (variant === "account-menu") {
    return (
      <button type="button" role="menuitem" onClick={onOpen} data-install-entry="account-menu" style={menuItemStyle}>
        <IconDownload size={14} /> {INSTALL_ENTRY_COPY.title}
      </button>
    );
  }
  // «Más» y Configuración: la fila de la hoja (52 de alto, ícono en caja de 36, texto + bajada, chevron) con las MISMAS
  // clases que `RowBody` de `mobile-nav-drawer.tsx` (handoff de NAV): CSS que ya está en el shell, sin JS extra.
  const row = (
    <button type="button" className="k-sheet-row" onClick={onOpen} data-install-entry={variant}>
      <span className={rowStyles.rowIco} aria-hidden="true">
        <IconDownload size={19} />
      </span>
      <span className={rowStyles.rowTxt}>
        {INSTALL_ENTRY_COPY.title}
        <span className={rowStyles.rowSub}>{INSTALL_ENTRY_COPY.sub}</span>
      </span>
      <span className={rowStyles.rowEnd} aria-hidden="true">
        <IconChevR size={18} />
      </span>
    </button>
  );
  return variant === "settings" ? <div className="k-sheet-group">{row}</div> : row;
}

/** Igual a `itemStyle` de `topbar-account-menu.tsx` (R-MB-14: 44 px de área tocable). */
const menuItemStyle: CSSProperties = {
  minHeight: 44,
  boxSizing: "border-box",
  width: "100%",
  padding: "10px 12px",
  fontSize: 13,
  fontWeight: 500,
  fontFamily: "inherit",
  color: "var(--navy-700)",
  borderRadius: 10,
  display: "flex",
  alignItems: "center",
  gap: 10,
  textAlign: "left",
  background: "transparent",
  border: "none",
  cursor: "pointer",
};
