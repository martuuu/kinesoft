import { expect, test } from "@playwright/test";

/**
 * [CF5-ZF4] la red global de escrituras (`components/layout/write-rejection-net.tsx`) sigue andando con el listener
 * DIFERIDO. CF5-ZF4 (ZB-4) sacó el listener del first-load de `(app)` (un `import()` en un efecto, ver
 * `write-rejection-listener.tsx`) para que `/agenda` vuelva a entrar en su presupuesto de bundle; los unit tests cubren
 * los matchers puros, pero que el chunk baje y se monte en el build real solo se ve acá.
 *
 * Un `void action()` sin catch que falla por red = `unhandledrejection` con «Failed to fetch» → Toast «No pudimos
 * completar la acción». `toPass` reintenta mientras el chunk del listener todavía no bajó (sin sleeps fijos); el Toast
 * tiene `id` de dedupe, así que reintentar no apila.
 */
test("[CF5-ZF4] red global: un rechazo de red no atrapado en /agenda muestra el Toast", async ({ page }) => {
  await page.goto("/agenda");
  await expect(page).toHaveURL(/\/agenda/);
  const toast = page.getByText("No pudimos completar la acción");
  await expect(async () => {
    await page.evaluate(() => {
      void Promise.reject(new TypeError("Failed to fetch"));
    });
    await expect(toast).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
  // Y la pantalla sigue en pie (nada de «Algo salió mal»).
  await expect(page.getByText("Algo salió mal")).toHaveCount(0);
});
