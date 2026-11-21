"use client";

import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { CONFIG_TAB_DESC, CONFIG_TAB_GROUPS, CONFIG_TAB_LABEL, type ConfigTabKey } from "@/lib/path-hints";
import { IconChevL, IconChevR, IconPalette } from "@/components/ui/icons";
import styles from "./configuracion.module.css";
import {
  APPEARANCE_GROUP_ID,
  CONFIG_NAV_COPY,
  activeConfigGroupId,
  configGroupDomId,
  configTabDescId,
  isConfigGroupOpen,
  navGroupsFor,
  navScrollTopFor,
  type ConfigNavGroupDef,
  type ConfigView,
} from "./config-nav-logic";

/**
 * GA SET-1B (C-SET5, D-SET-1): la barra de Configuración. Reemplaza a `TabsBar` (`controls.tsx`, borrada en INT-1):
 * con 26 pestañas la píldora horizontal ya no se podía recorrer y el `select` del celular era una lista plana sin
 * secciones. En compu, columna lateral agrupada (acordeón); en el celular, la misma lista como pantalla de inicio con
 * «entrar y volver». Un solo marcado para los dos (el CSS elige, sin `matchMedia`): los selectores de los E2E
 * (`[data-config-tab="…"]`) valen en cualquier ancho.
 *
 * No es un `tablist` (C-SET5.1): es navegación. La activa lleva `aria-current="page"`; ningún `role="tab"` ni
 * `aria-selected`. Las sub-pestañas de Profesionales siguen siendo su propio `tablist`.
 *
 * ── Props (contrato con 1-C, `configuracion-client.tsx`) ──
 *  - `groups`, `labels`, `descriptions`: por default el registro único (`CONFIG_TAB_GROUPS`, `CONFIG_TAB_LABEL`,
 *    `CONFIG_TAB_DESC` de `lib/path-hints.ts`, C-SET1): la lista NO se duplica acá. Se pueden pasar para un test.
 *    La barra filtra los grupos por `visible`. `descriptions` = la línea de cada fila en el celular y la descripción
 *    accesible en compu.
 *  - `visible`: `visibleConfigTabs(access, modules)`, lo que el lector ve.
 *  - `tab`: la pestaña activa.
 *  - `onSelect(t)`: se llama SIEMPRE al tocar una pestaña, también la activa (en el celular, tocar la fila de la
 *    pestaña en la que ya estaba tiene que pasar a `data-view="tab"`). El dirty-guard y el cambio de vista son del
 *    cliente.
 *  - `onPreload(t)`: precarga del chunk en hover y foco (C-PF2, C-SET5.7).
 *  - `onAppearance()`: abre el panel de Apariencia (C-SET5.6). El cliente pasa
 *    `tweaks ? () => tweaks.set("minimised", false) : undefined` con `useTweaksOptional()`. Sin él, la entrada no se
 *    dibuja (un botón que no hace nada es peor que no tenerlo). No se llama al hook acá: `tweaks-context` importa
 *    `lib/preferences` → `lib/session` (`cache` de React), y la barra entraría en el grafo de todo render test que monta
 *    Configuración sin mockear la sesión.
 */
export type ConfigNavProps = {
  groups?: readonly ConfigNavGroupDef[];
  visible: readonly ConfigTabKey[];
  labels?: Readonly<Record<ConfigTabKey, string>>;
  descriptions?: Readonly<Partial<Record<ConfigTabKey, string>>>;
  tab: ConfigTabKey;
  onSelect: (t: ConfigTabKey) => void;
  onPreload?: (t: ConfigTabKey) => void;
  onAppearance?: () => void;
};

export function ConfigNav({
  groups = CONFIG_TAB_GROUPS,
  visible,
  labels = CONFIG_TAB_LABEL,
  descriptions = CONFIG_TAB_DESC,
  tab,
  onSelect,
  onPreload,
  onAppearance,
}: ConfigNavProps) {
  const shown = navGroupsFor(groups, visible);
  const activeGroup = activeConfigGroupId(shown, tab);
  // De memoria (C-SET5.2): lo que el usuario abrió o cerró; lo que no tocó sigue la regla «abierto el activo».
  const [open, setOpen] = useState<Record<string, boolean | undefined>>({});
  const navRef = useRef<HTMLElement>(null);

  // Un link a otra pestaña (PathHintLink, mail con `?tab=`) cambia de grupo: si el usuario había cerrado ese grupo, se
  // vuelve a abrir, porque la activa no puede quedar escondida en un grupo cerrado.
  useEffect(() => {
    if (!activeGroup) return;
    setOpen((o) => (o[activeGroup] === false ? { ...o, [activeGroup]: undefined } : o));
  }, [activeGroup]);

  // La activa a la vista dentro del scroll propio de la barra (no el de la página: ver `navScrollTopFor`). Con la barra
  // escondida (celular en `data-view="tab"`) no hay layout y no se hace nada.
  useEffect(() => {
    const nav = navRef.current;
    const el = nav?.querySelector<HTMLElement>('[data-config-tab][aria-current="page"]');
    if (!nav || !el || nav.scrollHeight <= nav.clientHeight) return;
    const top = navScrollTopFor({ top: el.offsetTop, height: el.offsetHeight }, nav);
    if (top !== null) nav.scrollTop = top;
  }, [tab, open]);

  const firstPinned = shown.findIndex((g) => g.pinned);

  return (
    <nav ref={navRef} aria-label={CONFIG_NAV_COPY.navLabel} data-config-nav="" className={`k-glass ${styles.cfgNav}`}>
      {shown.map((g, gi) => {
        const isOpen = isConfigGroupOpen(open, g.id, activeGroup);
        const listId = configGroupDomId(g.id);
        return (
          <Fragment key={g.id}>
            {gi === firstPinned && gi > 0 && <hr className={styles.cfgNavSep} />}
            <div
              className={styles.cfgGroup}
              data-config-group={g.id}
              data-open={isOpen ? "1" : "0"}
              data-current={g.id === activeGroup ? "1" : "0"}
            >
              {/* Celular: el rótulo de la sección como encabezado de la lista (ahí no se colapsa: se ve todo). En compu
                  no se dibuja (`display:none`, fuera del árbol accesible): lo nombra el botón. */}
              <p className={styles.cfgGroupHeading}>{g.label}</p>
              <button
                type="button"
                className={styles.cfgGroupBtn}
                aria-expanded={isOpen}
                aria-controls={listId}
                onClick={() => setOpen((o) => ({ ...o, [g.id]: !isOpen }))}
              >
                {g.label} <span className={styles.cfgCount}>{g.tabs.length}</span>
                <span className={styles.cfgChev} aria-hidden="true">
                  <IconChevR size={14} />
                </span>
              </button>
              <ul id={listId} className={styles.cfgGroupList}>
                {g.tabs.map((t) => {
                  const desc = descriptions?.[t];
                  return (
                    <li key={t}>
                      <button
                        type="button"
                        className={styles.cfgItem}
                        data-config-tab={t}
                        aria-current={t === tab ? "page" : undefined}
                        aria-describedby={desc ? configTabDescId(t) : undefined}
                        onClick={() => onSelect(t)}
                        onPointerEnter={onPreload ? () => onPreload(t) : undefined}
                        onFocus={onPreload ? () => onPreload(t) : undefined}
                      >
                        <span className={styles.cfgItemText}>
                          <span className={styles.cfgItemLabel}>{labels[t]}</span>
                          {desc && (
                            <span id={configTabDescId(t)} className={styles.cfgItemDesc} aria-hidden="true">
                              {desc}
                            </span>
                          )}
                        </span>
                        <span className={styles.cfgItemIcon} aria-hidden="true">
                          <IconChevR size={16} />
                        </span>
                      </button>
                    </li>
                  );
                })}
                {g.id === APPEARANCE_GROUP_ID && onAppearance && (
                  // No es una pestaña (§2.2): sin `data-config-tab`, sin `aria-current`, no cambia la URL. Abre el
                  // panel de Apariencia de siempre, que se ve encima de la página para mirar el cambio en vivo.
                  <li>
                    <button
                      type="button"
                      className={styles.cfgItem}
                      data-config-launcher="apariencia"
                      aria-describedby="cfg-d-apariencia"
                      onClick={onAppearance}
                    >
                      <span className={styles.cfgItemText}>
                        <span className={styles.cfgItemLabel}>{CONFIG_NAV_COPY.appearance}</span>
                        <span id="cfg-d-apariencia" className={styles.cfgItemDesc} aria-hidden="true">
                          {CONFIG_NAV_COPY.appearanceHint}
                        </span>
                      </span>
                      <span className={styles.cfgLauncherIcon} aria-hidden="true">
                        <IconPalette size={15} />
                      </span>
                    </button>
                  </li>
                )}
              </ul>
            </div>
          </Fragment>
        );
      })}
    </nav>
  );
}

/**
 * El contenedor de dos columnas (C-SET5.3/4): la barra (hija directa de la grilla, pegada arriba) y el contenido.
 * `view` = `data-view`: en el celular `home` muestra la barra como lista y esconde el contenido; `tab`, al revés. En
 * compu no cambia nada. El estado lo maneja el cliente (valor inicial: `initialConfigView(searchParams.tab)`; `tab` al
 * elegir una pestaña, `home` con «‹ Configuración»). Mismas clases y atributos que arma `configuracion-client.tsx`
 * (`.layout` / `data-config-layout`, `.content` / `data-config-content`): el cliente puede usar esto o escribirlo a mano.
 */
export function ConfigShell({
  view,
  entered = true,
  nav,
  children,
}: {
  view: ConfigView;
  /** C7-QA-6: false = todavía no se entró a ninguna pestaña en esta visita (la lista del celular no marca ninguna). */
  entered?: boolean;
  nav: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={styles.layout} data-config-layout="" data-view={view} data-entered={entered ? "1" : "0"}>
      {nav}
      <section className={styles.content} data-config-content="">
        {children}
      </section>
    </div>
  );
}

/**
 * Encabezado de la pestaña (C-SET5.5): lo pinta el cliente, no cada panel. Miga «Configuración › <Sección>» (el
 * separador es un ícono, no texto), `<h2>` con el rótulo y la descripción. En el celular, arriba, el botón para
 * volver a la lista (`data-config-back`, uno de los destinos de foco de `ACTIVE_CONFIG_TAB_SELECTORS`); `onBack`
 * pasa por el dirty-guard del cliente (C-SET5.8). En compu el botón no se dibuja.
 */
export function ConfigTabHeader({
  section,
  title,
  description,
  onBack,
}: {
  section: string | null;
  title: string;
  description?: string | null;
  onBack: () => void;
}) {
  return (
    <header className={styles.tabHeader} data-config-tab-header="">
      <button type="button" className={styles.back} data-config-back="" onClick={onBack}>
        <span aria-hidden="true" className={styles.backIcon}>
          <IconChevL size={18} />
        </span>
        {CONFIG_NAV_COPY.back}
      </button>
      {section && (
        <p className={styles.crumb}>
          {CONFIG_NAV_COPY.root}{" "}
          <span aria-hidden="true" className={styles.crumbSep}>
            <IconChevR size={12} />
          </span>{" "}
          {section}
        </p>
      )}
      <h2 className={styles.tabTitle}>{title}</h2>
      {description && <p className={styles.tabDesc}>{description}</p>}
    </header>
  );
}
