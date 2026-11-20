import { expect, test, type Page } from "@playwright/test";
import { createArcSuperadmin, deleteArcSuperadmin, platformLogin } from "./support/arc";
import { freshContext } from "./support/pv";
import { E2E_CRON_SECRET } from "./support/e2e-constants.mjs";
import { arDayKey, moveOfferChangesToPast, platformSession, restoreOffer, snapshotOffer, withDb, type OfferSnapshot } from "./support/ga-c6";

/**
 * GA · corrida 6 · W3 · C6-E2E-OFE (`wip-20/ga-c6-design.md` §8 «W3 — E2E»): la oferta editada desde Plataforma › Precios
 * por la UI real (superadmin con 2FA por código de recuperación: `billing.price` es riesgo alto y pide step-up) y lo
 * que ve la cara pública.
 *  - `[GA-OFE-E2E2]` prender la etapa → `/precios` y la home pasan a «anual» (el Sitio con precio); apagarla → vuelven.
 *  - `[GA-OFE-E2E1]` con «anual», cambiar el precio del Sitio → `/precios` y la home lo muestran.
 *  - `[GA-OFE-E2E3]` programar el descuento para mañana → hoy no cambia y Plataforma lo muestra «Programado»; «pasa el
 *    día» y corre el cron → cambia. El cron solo corre con `E2E_RUN_DAILY_CRON=1` (el server ya trae `CRON_SECRET` local; el diario corre TODAS
 *    sus etapas sobre la base local entera: cobros, recordatorios; por eso no va por defecto).
 *  - `[GA-OFE-E2E4]` 7 días de prueba en Individual → `/signup` dice 7. (El alta completa con el GoTrue falso no está:
 *    el falso no implementa `signUp`; lo de «nace con 7» queda en `[GA-OFE-S*]` de integración.)
 * Todo lo global (fila vigente, días de prueba, historial) se fotografía antes y se restaura en el `afterAll`.
 */

type Sa = Awaited<ReturnType<typeof createArcSuperadmin>>;
let sa: Sa | null = null;
let snap: OfferSnapshot | null = null;

/** Abre el Drawer del renglón y devuelve el `form` de adentro. */
async function openRow(page: Page, row: string) {
  await page.goto("/plataforma/precios");
  const li = page.locator(`[data-offer-row="${row}"]`);
  await expect(li).toBeVisible();
  await li.getByRole("button", { name: "Cambiar" }).click();
  const form = page.locator(`form[data-offer-form="${row.split(":")[0]}"]`);
  await expect(form).toBeVisible();
  return form;
}

/** Guardar → confirmación «Cambiar» → toast. */
async function submitOffer(page: Page, expected: "Cambio aplicado" | "Cambio programado") {
  await page.getByRole("button", { name: "Guardar", exact: true }).last().click();
  await page.getByRole("button", { name: "Cambiar", exact: true }).last().click();
  await expect(page.getByText(expected).first()).toBeVisible();
}

async function publicText(browser: import("@playwright/test").Browser, path: string): Promise<string> {
  const ctx = await freshContext(browser);
  try {
    const p = await ctx.newPage();
    const res = await p.goto(path);
    expect(res?.status(), path).toBe(200);
    return (await p.locator("main").first().innerText()).replace(/\s+/g, " ");
  } finally {
    await ctx.close();
  }
}

test.describe.configure({ mode: "serial" });

test.describe("GA · OFE · oferta desde Plataforma › Precios", () => {
  test.beforeAll(async () => {
    await withDb(async (db) => {
      snap = await snapshotOffer(db);
      // Punto de partida conocido: «lista», sin pendientes de corridas cortadas.
      await db.saasOfferConfig.update({ where: { id: "default" }, data: { annualPublic: false } });
      sa = await createArcSuperadmin(db);
    });
  });

  test.afterAll(async () => {
    await withDb(async (db) => {
      if (snap) await restoreOffer(db, snap, sa?.id ?? null);
      await deleteArcSuperadmin(db, sa);
    });
  });

  test("[GA-OFE-E2E2] prender la etapa → /precios y la home pasan a «anual»", async ({ browser }) => {
    // Sin afirmar el «antes» en /precios: es ISR de 1 h y una corrida anterior (o el `afterAll`, que restaura por la base)
    // puede haberla dejado en «anual» hasta que algo la revalide. El «después» sí es firme: la action revalida.

    const { ctx, page } = await platformSession(browser, sa!, "/plataforma/precios", platformLogin);
    try {
      const form = await openRow(page, "ANNUAL_PUBLIC");
      await form.getByRole("checkbox", { name: /Mostrar pago anual y oferta en el sitio/ }).check();
      await submitOffer(page, "Cambio aplicado");
    } finally {
      await ctx.close();
    }
    await expect.poll(async () => (await withDb((db) => db.saasOfferConfig.findUniqueOrThrow({ where: { id: "default" } }))).annualPublic).toBe(true);

    const precios = await publicText(browser, "/precios");
    expect(precios).toMatch(/Sitio web: \$\s?[\d.]+ por única vez/);
    const home = await publicText(browser, "/");
    expect(home).toMatch(/\$\s?[\d.]+ por única vez/);
  });

  test("[GA-OFE-E2E1] cambiar el precio del Sitio → /precios y la home lo muestran", async ({ browser }) => {
    const { ctx, page } = await platformSession(browser, sa!, "/plataforma/precios", platformLogin);
    try {
      const form = await openRow(page, "SITE_PRICE");
      await form.getByLabel(/Precio del Sitio, por única vez/).fill("187.500");
      await submitOffer(page, "Cambio aplicado");
      await expect(page.locator('[data-offer-row="SITE_PRICE"]')).toContainText("187.500");
    } finally {
      await ctx.close();
    }
    const row = await withDb((db) => db.saasOfferConfig.findUniqueOrThrow({ where: { id: "default" } }));
    expect(row.sitePriceCents).toBe(18_750_000);
    expect(await publicText(browser, "/precios")).toContain("187.500 por única vez");
    expect(await publicText(browser, "/")).toContain("187.500");
  });

  test("[GA-OFE-E2E2] apagar la etapa → /precios vuelve a «lista»", async ({ browser }) => {
    const { ctx, page } = await platformSession(browser, sa!, "/plataforma/precios", platformLogin);
    try {
      const form = await openRow(page, "ANNUAL_PUBLIC");
      await form.getByRole("checkbox", { name: /Mostrar pago anual y oferta en el sitio/ }).uncheck();
      await submitOffer(page, "Cambio aplicado");
    } finally {
      await ctx.close();
    }
    const precios = await publicText(browser, "/precios");
    expect(precios).not.toMatch(/Sitio web: \$\s?[\d.]+ por única vez/);
    expect(precios).not.toContain("187.500");
  });

  test("[GA-OFE-E2E3] el descuento programado para mañana no cambia hoy; pasado el día, el cron lo aplica", async ({ browser }) => {
    const current = (await withDb((db) => db.saasOfferConfig.findUniqueOrThrow({ where: { id: "default" } }))).annualDiscountPct;
    const next = current === 20 ? 25 : 20;
    const { ctx, page } = await platformSession(browser, sa!, "/plataforma/precios", platformLogin);
    try {
      const form = await openRow(page, "ANNUAL_DISCOUNT");
      await form.getByLabel(/Descuento por pagar el año/).fill(String(next));
      await form.getByLabel("Rige desde").fill(arDayKey(1));
      await submitOffer(page, "Cambio programado");
      await expect(page.locator('[data-offer-pending="ANNUAL_DISCOUNT"]')).toContainText("Programado");
    } finally {
      await ctx.close();
    }
    const today = await withDb((db) => db.saasOfferConfig.findUniqueOrThrow({ where: { id: "default" } }));
    expect(today.annualDiscountPct, "hoy no cambia").toBe(current);
    const pending = await withDb((db) => db.saasOfferChange.findMany({ where: { createdById: sa!.id, kind: "ANNUAL_DISCOUNT", appliedAt: null } }));
    expect(pending).toHaveLength(1);
    expect(pending[0].annualDiscountPct).toBe(next);

    // C6-QA-2: el server del E2E ya tiene `CRON_SECRET` (literal local de `e2e-constants.mjs`). Igual queda opt-in: el
    // diario corre TODAS sus etapas (cobros de la suscripción, avisos, limpiezas) sobre la base local ENTERA, no solo
    // sobre el fixture, y no hay una ruta que corra solo la etapa `offer`. El efecto del cron sobre la oferta lo prueban
    // `[GA-OFE-S2]`/`[GA-C6-ZF-1]` (integración, símbolo real `runOfferChanges`).
    test.skip(
      process.env.E2E_RUN_DAILY_CRON !== "1",
      "El cron diario corre todas sus etapas (cobros incluidos) sobre la base local entera: solo con E2E_RUN_DAILY_CRON=1"
    );
    expect(await withDb((db) => moveOfferChangesToPast(db, sa!.id))).toBe(1);
    const ctx2 = await freshContext(browser);
    try {
      const r = await ctx2.request.get("/api/cron/daily", { headers: { authorization: `Bearer ${E2E_CRON_SECRET}` } });
      expect(r.status()).toBe(200);
    } finally {
      await ctx2.close();
    }
    const after = await withDb((db) => db.saasOfferConfig.findUniqueOrThrow({ where: { id: "default" } }));
    expect(after.annualDiscountPct).toBe(next);
  });

  test("[GA-OFE-E2E4] 7 días de prueba en Individual → /signup dice 7", async ({ browser }) => {
    const { ctx, page } = await platformSession(browser, sa!, "/plataforma/precios", platformLogin);
    try {
      const form = await openRow(page, "TRIAL_DAYS:INDIVIDUAL");
      await form.getByLabel(/Días de prueba de Individual/).fill("7");
      await submitOffer(page, "Cambio aplicado");
    } finally {
      await ctx.close();
    }
    const cfg = await withDb((db) => db.saasPlanConfig.findUniqueOrThrow({ where: { plan: "INDIVIDUAL" } }));
    expect(cfg.trialDays).toBe(7);
    const signup = await publicText(browser, "/signup");
    expect(signup).toMatch(/\b7 días\b/);
    expect(signup).not.toMatch(/\b30 días\b/);
  });
});
