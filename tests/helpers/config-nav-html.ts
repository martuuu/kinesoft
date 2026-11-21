/**
 * GA C7 INT-1 (C-SET5): lectura de la barra de Configuración en un render estático. `ConfigNav` no es un `tablist`:
 * cada pestaña es un botón con `data-config-tab="<clave>"` y la activa lleva `aria-current="page"`. Los tests viejos
 * buscaban `role="tab"` / `aria-selected` (la píldora de `TabsBar`, borrada en SET-1); este helper los reemplaza sin
 * que cada test arme su propia regex. Los rótulos salen del registro (`CONFIG_TAB_LABEL`), que es lo que pinta la barra.
 */
import { CONFIG_TAB_LABEL, type ConfigTabKey } from "@/lib/path-hints";

/** Las claves de la barra, en el orden en que se pintan. */
export function configNavKeys(html: string): ConfigTabKey[] {
  return Array.from(html.matchAll(/data-config-tab="([^"]+)"/g), (m) => m[1] as ConfigTabKey);
}

/** Los rótulos de la barra, en orden. */
export function configNavLabels(html: string): string[] {
  return configNavKeys(html).map((k) => CONFIG_TAB_LABEL[k]);
}

/** La clave de la pestaña activa (`aria-current="page"`), o `null`. */
export function activeConfigTab(html: string): ConfigTabKey | null {
  const m = html.match(/data-config-tab="([^"]+)"[^>]*aria-current="page"/);
  return (m?.[1] as ConfigTabKey | undefined) ?? null;
}

/** Los rótulos de las claves (para las listas de `visibleConfigTabs`). */
export function configTabLabels(keys: readonly ConfigTabKey[]): string[] {
  return keys.map((k) => CONFIG_TAB_LABEL[k]);
}
