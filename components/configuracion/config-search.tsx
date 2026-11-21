"use client";

import { useId, useState, type KeyboardEvent } from "react";
import type { ConfigTabKey } from "@/lib/path-hints";
import { IconSearch } from "@/components/ui/icons";
import styles from "./configuracion.module.css";
// Solo TIPOS: un import de valor de la lógica o del índice los dejaría enteros en el JS inicial (ver
// `config-search-logic.ts`).
import type { ConfigSearchEntry, ConfigSearchFlag, ConfigSearchView } from "./config-search-logic";

/**
 * GA SET-2B (D-SET-5): el buscador «¿Dónde cambio…?» de Configuración, a la derecha del encabezado (prototipo
 * `brand-kit/prototipos/set-0-configuracion/`, el campo `.search`).
 *
 * - **Índice al enfocar** (D-SET-24): este archivo es lo único que va en el JS inicial (el campo, el popup vacío y el
 *   teclado). Las entradas, la búsqueda, el teclado y las opciones (`config-search-index.ts`, que trae
 *   `config-search-logic.ts`) se piden con `import()` en el primer foco; quien nunca toca el campo no las baja.
 *   `[GA-SET-2B-4]` lo afirma sobre el grafo de imports.
 * - **Combobox con listbox** (patrón de la APG): el foco queda en el campo, `aria-activedescendant` marca la opción
 *   activa, flechas con vuelta, Enter elige, Escape cierra (y con la lista cerrada, borra). Inicio y Fin quedan para el
 *   cursor del campo. Igual en compu y en celular (sin `matchMedia`: lo de cada ancho es CSS).
 * - **Elegir navega como la barra**: `onSelect(tab, hash)` es el `goTo` de `ConfigTabNav` (el mismo `setTab` de la
 *   barra: dirty-guard, `?tab=` y ancla en la URL, foco en la sección). Apariencia abre su panel (no es pestaña).
 * - **Falla cerrado** (§2.1 regla 6): lo que el lector no ve no se ofrece como link; se le dice por qué.
 * - Sin acciones de server: no hay `busy`. Mientras baja el índice, «Buscando…».
 */
export const CONFIG_SEARCH_SHELL_COPY = {
  placeholder: "¿Dónde cambio…?",
  label: "Buscar una opción de Configuración",
  loading: "Buscando…",
  loadError: "No pudimos cargar el buscador. Probá de nuevo.",
} as const;

/** `id` del listbox (`aria-controls`). */
export const CONFIG_SEARCH_LIST_ID = "cfg-search-list";

export type ConfigSearchProps = {
  visible: readonly ConfigTabKey[];
  flags: readonly ConfigSearchFlag[];
  onSelect: (tab: ConfigTabKey, hash: string | null) => void;
  onAppearance?: () => void;
};

type Api = typeof import("./config-search-index");

export function ConfigSearch({ visible, flags, onSelect, onAppearance }: ConfigSearchProps) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  // `undefined` = sin pedir · `null` = bajando · `false` = falló (el próximo foco reintenta) · módulo = listo.
  const [api, setApi] = useState<Api | null | false>();
  const statusId = useId();

  const typed = query.trim().length >= 2;
  // Sin `useMemo`: recorrer ~60 entradas por render no se nota, y el memo pesaba más bytes en el JS inicial que lo
  // que ahorraba.
  const view: ConfigSearchView = !typed
    ? { hits: [], message: "" }
    : api
      ? api.runConfigSearch(query, { visible, flags })
      : { hits: [], message: api === false ? CONFIG_SEARCH_SHELL_COPY.loadError : CONFIG_SEARCH_SHELL_COPY.loading };
  const hits = view.hits;
  const showPopup = open && typed;
  const listOpen = showPopup && hits.length > 0;
  const activeHit = listOpen ? hits[active] : undefined;

  const close = () => {
    setOpen(false);
    setActive(-1);
  };
  const choose = (entry: ConfigSearchEntry) => {
    close();
    setQuery("");
    if (entry.target.kind === "appearance") onAppearance?.();
    else onSelect(entry.target.tab, entry.target.hash ?? null);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    const k = e.key;
    if ((k === "ArrowDown" || k === "ArrowUp") && api) {
      e.preventDefault();
      setOpen(true);
      setActive((cur) => api.nextActiveIndex(cur, k, hits.length));
    } else if (k === "Enter" && listOpen) {
      e.preventDefault();
      choose((activeHit ?? hits[0]).entry);
    } else if (k === "Escape" && (showPopup || query)) {
      e.preventDefault();
      if (showPopup) close();
      else setQuery("");
    }
    // Tab no se maneja: el foco sale del buscador y el `onBlur` del contenedor cierra.
  };

  return (
    <div
      className={styles.search}
      data-config-search
      // Cerrar solo si el foco se fue del buscador (el clic en una opción no lo saca: la opción retiene el `mousedown`).
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) close();
      }}
    >
      <span className={styles.searchIcon} aria-hidden>
        <IconSearch size={18} />
      </span>
      <input
        type="search"
        className={styles.searchInput}
        role="combobox"
        aria-label={CONFIG_SEARCH_SHELL_COPY.label}
        aria-expanded={listOpen}
        aria-controls={CONFIG_SEARCH_LIST_ID}
        aria-autocomplete="list"
        aria-describedby={statusId}
        aria-activedescendant={activeHit && api ? api.configSearchOptionId(activeHit.entry.key) : undefined}
        placeholder={CONFIG_SEARCH_SHELL_COPY.placeholder}
        autoComplete="off"
        enterKeyHint="search"
        value={query}
        onFocus={() => {
          setOpen(true);
          if (api !== undefined && api !== false) return; // listo o bajando
          setApi(null);
          import("./config-search-index").then(setApi, () => setApi(false));
        }}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onKeyDown={onKeyDown}
      />
      {/* La región viva siempre está en el DOM: un lector anuncia el cambio, no la aparición. */}
      <p id={statusId} className="k-sr-only" role="status" aria-live="polite">
        {showPopup ? view.message : ""}
      </p>
      {/* El listbox está siempre en el DOM (`aria-controls` no apunta a la nada); se esconde sin resultados. */}
      <div className={styles.searchPopup} hidden={!showPopup}>
        <ul id={CONFIG_SEARCH_LIST_ID} role="listbox" aria-label={CONFIG_SEARCH_SHELL_COPY.label} className={styles.searchList} hidden={!listOpen}>
          {listOpen && api && api.configSearchOptions(hits, active, choose, setActive)}
        </ul>
        {showPopup && !listOpen && (
          <p className={styles.searchNone} aria-hidden>
            {view.message}
          </p>
        )}
      </div>
    </div>
  );
}
