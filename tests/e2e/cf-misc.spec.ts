import { expect, test } from "@playwright/test";

/**
 * CF-E2E (§28): sueltos de pantalla de la tanda CF, con el Titular del consultorio de siempre (Individual · Kine).
 *  - `/diagnostico` → CF4-NAV (§31.4, Martin 09-nov): ya no muestra «Próximamente»; redirige a /dashboard y no está en
 *    el menú.
 *  - [CF-F] la campana vive en la barra lateral (Apariencia «Barra lateral», el default): se ve fuera del dashboard
 *    (antes solo estaba en el dashboard) y en el dashboard no aparece dos veces.
 *  - `/favicon.ico` responde 200 (antes 404: el manifest y los navegadores lo piden igual).
 */
test("[CF4-NAV1] /diagnostico redirige a /dashboard y no está en el menú", async ({ page }) => {
  await page.goto("/diagnostico");
  await expect(page).toHaveURL(/\/dashboard$/);
  const aside = page.getByRole("complementary", { name: "Navegación principal" });
  await expect(aside).toBeVisible();
  await expect(aside.locator('a[href="/diagnostico"]')).toHaveCount(0);
  await expect(aside.getByRole("link", { name: "Configuración" })).toBeVisible();
});

test("[CF-E2E] la campana de notificaciones está en la barra lateral, también fuera del dashboard", async ({ page }) => {
  const aside = page.getByRole("complementary", { name: "Navegación principal" });
  for (const path of ["/agenda", "/pacientes", "/dashboard"]) {
    await page.goto(path);
    await expect(aside, path).toBeVisible();
    await expect(aside.getByRole("button", { name: "Notificaciones" }), path).toBeVisible();
    // Una sola campana en la página (el dashboard tenía la suya: CF-NOT la sacó).
    await expect(page.getByRole("button", { name: "Notificaciones" }), path).toHaveCount(1);
  }
  // Abre su panel.
  await aside.getByRole("button", { name: "Notificaciones" }).click();
  await expect(page.getByRole("dialog", { name: "Notificaciones" })).toBeVisible();
});

test("[CF-E2E] /favicon.ico responde 200", async ({ request }) => {
  const r = await request.get("/favicon.ico");
  expect(r.status()).toBe(200);
  expect((await r.body()).length).toBeGreaterThan(0);
});
