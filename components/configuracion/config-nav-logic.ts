import type { ConfigTabKey } from "@/lib/path-hints";

/**
 * GA SET-1B (C-SET5): lógica pura de la barra agrupada de Configuración (`config-nav.tsx`). Sin React ni Next, para
 * el test sin DOM. La lista de secciones y pestañas NO vive acá: llega por props desde el registro único
 * (`CONFIG_TAB_GROUPS` / `CONFIG_TAB_LABEL` / `CONFIG_TAB_DESC` de `lib/path-hints.ts`, C-SET1) y lo que el lector ve
 * sale de `visibleConfigTabs` (`controls.tsx`, C-SET3). Duplicarla acá era la forma de que la barra y los links de los
 * mails nombraran distinto una pestaña (lo que CF5-B cerró).
 */

/**
 * Lo mínimo de un grupo del registro que usa la barra. `ConfigTabGroup` de `lib/path-hints.ts` (C-SET1:
 * `{ id; label; hint; pinned?: true; tabs }`) es asignable tal cual: se tipa estructural para no atar la barra a la
 * forma exacta del registro (la escriben sesiones distintas en la misma ola).
 */
export type ConfigNavGroupDef = {
  id: string;
  label: string;
  hint?: string;
  /** Fijo al pie, después del separador (`ayuda`, D-SET-2). */
  pinned?: boolean;
  tabs: readonly ConfigTabKey[];
};

/** Un grupo ya filtrado por lo que el lector ve, en el orden de la barra. */
export type ConfigNavGroup = { id: string; label: string; hint: string; pinned: boolean; tabs: ConfigTabKey[] };

/**
 * `data-view` del contenedor (C-SET5.4): en el celular `home` = la lista de secciones, `tab` = el panel con
 * «‹ Configuración» arriba. En compu no cambia nada (lo decide el CSS, sin `matchMedia`: ratchet `mb2-tier-ratchets`).
 */
export type ConfigView = "home" | "tab";

/** El grupo que lleva la entrada «Apariencia» (Mi cuenta, §2.2). */
export const APPEARANCE_GROUP_ID = "cuenta";

/** Copy de la barra (Anexo C). Sin «›» ni «→» dentro de frases (ratchet `cf5-path-separators`). */
export const CONFIG_NAV_COPY = {
  navLabel: "Secciones de Configuración",
  root: "Configuración",
  back: "Configuración",
  appearance: "Apariencia",
  appearanceHint: "Se abre como panel, para ver el cambio en vivo.",
} as const;

/** `id` del `<ul>` de un grupo (`aria-controls` del botón que lo abre). */
export function configGroupDomId(groupId: string): string {
  return `cfg-g-${groupId}`;
}

/** `id` de la descripción de una pestaña (`aria-describedby`: la descripción no entra en el nombre accesible). */
export function configTabDescId(tab: ConfigTabKey): string {
  return `cfg-d-${tab}`;
}

/**
 * Grupos que se dibujan: cada uno con sus pestañas visibles en el orden del registro; un grupo sin pestañas visibles
 * no se dibuja (C-SET5.2). Los fijos (`pinned`) van al final, en su orden: el separador se dibuja antes del primero.
 * Una pestaña visible que no está en ningún grupo no aparece: el registro garantiza que no pasa (`[GA-SET-1A-1]`).
 */
export function navGroupsFor(groups: readonly ConfigNavGroupDef[], visible: readonly ConfigTabKey[]): ConfigNavGroup[] {
  const seen = new Set(visible);
  const out = groups
    .map((g) => ({ id: g.id, label: g.label, hint: g.hint ?? "", pinned: !!g.pinned, tabs: g.tabs.filter((t) => seen.has(t)) }))
    .filter((g) => g.tabs.length > 0);
  return [...out.filter((g) => !g.pinned), ...out.filter((g) => g.pinned)];
}

/** El grupo de la pestaña activa (null si no está en ninguno de los dibujados). */
export function activeConfigGroupId(groups: readonly ConfigNavGroup[], tab: ConfigTabKey): string | null {
  return groups.find((g) => g.tabs.includes(tab))?.id ?? null;
}

/**
 * ¿El grupo está abierto? Lo que el usuario tocó manda; si no lo tocó, abierto solo el de la pestaña activa (C-SET5.2:
 * el grupo activo arranca abierto, los demás cerrados con el conteo; abrir uno no cierra los otros; de memoria).
 */
export function isConfigGroupOpen(
  overrides: Readonly<Record<string, boolean | undefined>>,
  groupId: string,
  activeGroupId: string | null
): boolean {
  return overrides[groupId] ?? groupId === activeGroupId;
}

/**
 * Valor inicial de `data-view` (C-SET5.4): `tab` si la URL trae `?tab=` (un link de un mail o del menú entra directo
 * a la pestaña), si no `home` (en el celular, la lista; en compu no cambia nada).
 */
export function initialConfigView(rawTab: string | string[] | null | undefined): ConfigView {
  const v = Array.isArray(rawTab) ? rawTab[0] : rawTab;
  return v && v.trim() !== "" ? "tab" : "home";
}

/**
 * Cuánto mover el scroll PROPIO de la barra para que la pestaña activa quede a la vista (entrar por
 * `?tab=accesos-soporte` con la barra más alta que la pantalla la dejaba abajo, fuera de vista). Se calcula a mano y
 * no con `scrollIntoView`, que también scrollea la página: la vista no puede saltar al cambiar de pestaña.
 * Devuelve el `scrollTop` nuevo, o null si ya se ve entera.
 */
export function navScrollTopFor(
  item: { top: number; height: number },
  nav: { scrollTop: number; clientHeight: number },
  margin = 8
): number | null {
  if (item.top - margin < nav.scrollTop) return Math.max(0, item.top - margin);
  const bottom = item.top + item.height + margin;
  if (bottom > nav.scrollTop + nav.clientHeight) return bottom - nav.clientHeight;
  return null;
}
