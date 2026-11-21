import { expect, type Locator, type Page } from "@playwright/test";
import { CONFIG_TAB_LABEL, type ConfigTabKey } from "../../../lib/path-hints";

/**
 * GA SET-1 (C-SET5): la barra de Configuración ya no es un `tablist` con `role="tab"` ni tiene el `<select>` del celular.
 * Es `<nav data-config-nav>` con grupos plegables (`[data-config-group]`, botón con `aria-expanded`) y botones
 * `[data-config-tab="<clave>"]`; la activa lleva `aria-current="page"`. En el celular (< 768) la misma barra es la lista
 * de inicio (`[data-config-layout][data-view="home"]`) y adentro de una pestaña aparece «‹ Configuración»
 * (`[data-config-back]`). Los selectores son contrato del diseño: este helper es el único lugar de los E2E que los
 * conoce, para que un cambio de marcado se arregle en un solo archivo.
 */

export const configNav = (page: Page): Locator => page.locator("nav[data-config-nav]");

/** El botón de una pestaña en la barra (exista o no para el rol: un `toHaveCount(0)` es la forma de decir «no la ve»). */
export const configTabButton = (page: Page, key: ConfigTabKey): Locator => configNav(page).locator(`[data-config-tab="${key}"]`);

/** El contenedor de dos columnas; `data-view` = `home` (lista, celular) o `tab`. */
export const configLayout = (page: Page): Locator => page.locator("[data-config-layout]");

export const configBack = (page: Page): Locator => page.locator("[data-config-back]");

/** Las claves de la barra, en el orden en que se dibujan (lo que el rol ve; no depende del ancho). */
export async function configTabKeys(page: Page): Promise<string[]> {
  await expect(configNav(page)).toBeAttached();
  return configNav(page)
    .locator("[data-config-tab]")
    .evaluateAll((els) => els.map((e) => e.getAttribute("data-config-tab") ?? ""));
}

/** La barra tiene exactamente estas pestañas, en este orden (Anexo A del diseño SET). */
export async function expectConfigTabs(page: Page, keys: readonly ConfigTabKey[]): Promise<void> {
  await expect(configNav(page)).toBeAttached();
  await expect.poll(() => configTabKeys(page), { message: "pestañas de la barra de Configuración" }).toEqual([...keys]);
}

/** La pestaña activa es `key` (`aria-current="page"` en la barra y, en la URL, `?tab=<key>`). */
export async function expectActiveConfigTab(page: Page, key: ConfigTabKey): Promise<void> {
  await expect(configTabButton(page, key)).toHaveAttribute("aria-current", "page");
  await expect(configNav(page).locator('[data-config-tab][aria-current="page"]')).toHaveCount(1);
  // El encabezado que pinta el cliente (C-SET5.5) dice el rótulo de la pestaña.
  await expect(page.locator("[data-config-tab-header]").getByRole("heading", { level: 2, name: CONFIG_TAB_LABEL[key], exact: true })).toBeAttached();
}

/** Entra por URL a una pestaña (`?tab=` siempre, C-SET §2.5) y espera a que sea la activa. */
export async function gotoConfigTab(page: Page, key: ConfigTabKey, hash?: string): Promise<void> {
  await page.goto(`/configuracion?tab=${key}${hash ? `#${hash}` : ""}`);
  await expectActiveConfigTab(page, key);
}

/**
 * Abre una pestaña desde la barra como lo haría una persona: en el celular, si está adentro de otra pestaña, vuelve a
 * la lista con «‹ Configuración»; en la compu, si el grupo está plegado, lo despliega. Si la página no es
 * /configuracion, entra por URL.
 */
export async function openConfigTab(page: Page, key: ConfigTabKey): Promise<void> {
  if (new URL(page.url()).pathname !== "/configuracion") {
    await gotoConfigTab(page, key);
    return;
  }
  await expect(configNav(page)).toBeAttached();
  const btn = configTabButton(page, key);
  await expect(btn, `la barra no tiene la pestaña ${key}`).toHaveCount(1);
  const back = configBack(page);
  if (!(await btn.isVisible()) && (await back.isVisible())) await back.click();
  if (!(await btn.isVisible())) {
    const toggle = configNav(page).locator(`[data-config-group]:has([data-config-tab="${key}"]) button[aria-expanded="false"]`);
    if (await toggle.count()) await toggle.first().click();
  }
  await btn.click();
  await expectActiveConfigTab(page, key);
}
