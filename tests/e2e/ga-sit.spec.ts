import { expect, test, type Browser, type Page } from "@playwright/test";
import { createArcSuperadmin, deleteArcSuperadmin, platformLogin } from "./support/arc";
import { freshContext } from "./support/pv";
import {
  createSiteClinic,
  deleteSiteClinics,
  ownerLogin,
  platformSession,
  saveTagline,
  siteDesignOf,
  withDb,
  type SiteClinic,
} from "./support/ga-c6";

/**
 * GA · corrida 6 · W3 · C6-E2E-SIT (`wip-20/ga-c6-design.md` §8 «W3 — E2E», con los recortes del 21-nov: un solo estilo
 * «Precisa», sin portada ni galería, sin vista previa con link ni demos → `[GA-SIT-E2E5]` no se escribe).
 *  - `[GA-SIT-E2E1]` Base «Centrada» y «Partida» publicadas, a 390 y a 1728, sin scroll horizontal.
 *  - `[GA-SIT-E2E2]` Plataforma otorga (Cortesía) → el Titular ve el editor del Sitio, carga el Instagram y guarda → la
 *    página pasa a «Precisa» con el Instagram.
 *  - `[GA-SIT-E2E3]` Bonificado: pasa a Individual → la página vuelve a Base y el editor dice «tu Sitio está guardado»;
 *    vuelve a Consultorio → igual que antes (mismo estilo y la misma frase).
 *  - `[GA-SIT-E2E4]` Comprado + solo lectura (baja) con `enforce` → la página sigue en «Precisa», sin «Sacar turno».
 *  - `[GA-SIT-E2E6]` Sitio clásico (LEGACY, `template` NULL): se pinta el clásico y guardar la frase no lo cambia.
 *  - `[GA-SIT-E2E7]` `/consultorios`: prender el permiso → aparece; Plataforma lo oculta → desaparece.
 *  - `[GA-SIT-E2E8]` sin JS y con movimiento reducido: Base, Sitio y `/consultorios` se leen y se navega por links.
 * Los cambios que la spec hace DIRECTO en la base (plan, suscripción) no revalidan la sede: después de cada uno, el Titular
 * guarda la frase (`saveTagline`), que revalida `CLINIC_SITES_TAG` como lo haría el cron con su etapa `site_tier`.
 */

let centered: SiteClinic | undefined;
let split: SiteClinic | undefined;
let granted: SiteClinic | undefined;
let bonus: SiteClinic | undefined;
let bought: SiteClinic | undefined;
let classic: SiteClinic | undefined;
let sa: Awaited<ReturnType<typeof createArcSuperadmin>> | null = null;

async function openSede(browser: Browser, slug: string, width = 1366): Promise<{ page: Page; close: () => Promise<void> }> {
  const ctx = await freshContext(browser);
  const page = await ctx.newPage();
  await page.setViewportSize({ width, height: width < 900 ? 844 : 960 });
  const res = await page.goto(`/${slug}`);
  expect(res?.status(), `/${slug}`).toBe(200);
  return { page, close: () => ctx.close() };
}

async function noScrollX(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "sin scroll horizontal").toBeLessThanOrEqual(1);
}

test.describe.configure({ mode: "serial" });

test.describe("GA · SIT · sitio del consultorio en niveles", () => {
  test.beforeAll(async ({ browser }) => {
    await withDb(async (db) => {
      centered = await createSiteClinic(db, { tag: "Centrada", baseLayout: "CENTERED" });
      split = await createSiteClinic(db, { tag: "Partida", baseLayout: "SPLIT" });
      granted = await createSiteClinic(db, { tag: "Otorgado" });
      bonus = await createSiteClinic(db, { tag: "Bonificado", template: "PRECISA", grant: "ANNUAL_BONUS", tagline: "Frase del bonificado" });
      bought = await createSiteClinic(db, { tag: "Comprado", template: "PRECISA", grant: "PURCHASE", subscriptionStatus: "CANCELLED" });
      classic = await createSiteClinic(db, { tag: "Clasico", template: null, grant: "LEGACY" });
      sa = await createArcSuperadmin(db);
    });
    // Los consultorios nacieron en la base: el snapshot global de las sedes no los conoce hasta que algo lo revalida.
    const { ctx, page } = await ownerLogin(browser, centered!, "/configuracion?tab=sitio-web");
    try {
      await saveTagline(page, "Kinesiología de prueba E2E · centrada");
    } finally {
      await ctx.close();
    }
  });

  test.afterAll(async () => {
    await withDb(async (db) => {
      await deleteSiteClinics(db, [centered, split, granted, bonus, bought, classic]);
      await deleteArcSuperadmin(db, sa);
    });
  });

  test("[GA-SIT-E2E1] Base «Centrada» y «Partida» publicadas, a 390 y a 1728", async ({ browser }) => {
    for (const [c, design] of [
      [centered!, "base-centrada"],
      [split!, "base-partida"],
    ] as const) {
      for (const width of [390, 1728]) {
        const { page, close } = await openSede(browser, c.slug, width);
        try {
          expect(await siteDesignOf(page), `${c.slug} @${width}`).toBe(design);
          await expect(page.getByRole("heading", { level: 1 })).toContainText(c.name);
          await expect(page.getByRole("link", { name: /Sacar turno/ }).first()).toBeVisible();
          await noScrollX(page);
        } finally {
          await close();
        }
      }
    }
  });

  test("[GA-SIT-E2E2] Plataforma otorga → el Titular guarda en el editor del Sitio → la página cambia", async ({ browser }) => {
    const before = await openSede(browser, granted!.slug);
    try {
      expect(await siteDesignOf(before.page)).toBe("base-partida");
    } finally {
      await before.close();
    }

    const { ctx, page } = await platformSession(browser, sa!, `/plataforma/consultorios/${granted!.tenantId}/suscripcion`, platformLogin);
    try {
      await page.getByRole("button", { name: "Otorgar el Sitio" }).click();
      const drawer = page.getByRole("dialog", { name: "Otorgar el Sitio" });
      await drawer.getByLabel("Cómo se otorga").selectOption("PLATFORM");
      await drawer.getByLabel("Nota").fill("Cortesía de la suite E2E");
      await drawer.getByRole("button", { name: "Otorgar" }).click();
      await expect(page.getByText("Sitio otorgado").first()).toBeVisible();
    } finally {
      await ctx.close();
    }
    const grants = await withDb((db) => db.tenantSiteGrant.findMany({ where: { tenantId: granted!.tenantId, revokedAt: null } }));
    expect(grants.map((g) => g.source)).toEqual(["PLATFORM"]);

    const owner = await ownerLogin(browser, granted!, "/configuracion?tab=sitio-web");
    try {
      await expect(owner.page.getByTestId("site-tier")).toHaveAttribute("data-panel", "site");
      await owner.page.getByLabel(/Instagram del consultorio/).fill("sitee2e.prueba");
      await owner.page.getByRole("button", { name: "Guardar", exact: true }).first().click();
      await expect(owner.page.getByText("Sin cambios").or(owner.page.getByText(/Guardado/)).first()).toBeVisible();
    } finally {
      await owner.ctx.close();
    }
    const after = await openSede(browser, granted!.slug);
    try {
      expect(await siteDesignOf(after.page)).toBe("precisa");
      await expect(after.page.locator('a[href*="instagram.com/sitee2e.prueba"]').first()).toBeAttached();
    } finally {
      await after.close();
    }
  });

  test("[GA-SIT-E2E3] bonificado: a Individual vuelve a Base con todo guardado; a Consultorio, igual que antes", async ({ browser }) => {
    const first = await openSede(browser, bonus!.slug);
    try {
      expect(await siteDesignOf(first.page)).toBe("precisa");
      await expect(first.page.getByText("Frase del bonificado").first()).toBeVisible();
    } finally {
      await first.close();
    }

    await withDb((db) => db.tenant.update({ where: { id: bonus!.tenantId }, data: { saasPlan: "INDIVIDUAL" } }));
    const owner = await ownerLogin(browser, bonus!, "/configuracion?tab=sitio-web");
    try {
      await expect(owner.page.getByTestId("site-tier")).toContainText("tu Sitio está guardado");
      await expect(owner.page.getByTestId("site-band")).toContainText("porque tu plan es Individual");
      await saveTagline(owner.page, "Frase del bonificado (2)");
    } finally {
      await owner.ctx.close();
    }
    const fallen = await openSede(browser, bonus!.slug);
    try {
      expect(await siteDesignOf(fallen.page)).toMatch(/^base-/);
    } finally {
      await fallen.close();
    }
    const site = await withDb((db) => db.tenantSite.findUniqueOrThrow({ where: { tenantId: bonus!.tenantId } }));
    expect(site.template, "el contenido no se toca").toBe("PRECISA");

    await withDb((db) => db.tenant.update({ where: { id: bonus!.tenantId }, data: { saasPlan: "CONSULTORIO" } }));
    const owner2 = await ownerLogin(browser, bonus!, "/configuracion?tab=sitio-web");
    try {
      await expect(owner2.page.getByTestId("site-tier")).toHaveAttribute("data-panel", "site");
      await saveTagline(owner2.page, "Frase del bonificado (3)");
    } finally {
      await owner2.ctx.close();
    }
    const back = await openSede(browser, bonus!.slug);
    try {
      expect(await siteDesignOf(back.page)).toBe("precisa");
      await expect(back.page.getByText("Frase del bonificado (3)").first()).toBeVisible();
    } finally {
      await back.close();
    }
  });

  test("[GA-SIT-E2E4] comprado + solo lectura con enforce → sigue en su estilo, sin «Sacar turno»", async ({ browser }) => {
    const { page, close } = await openSede(browser, bought!.slug);
    try {
      expect(await siteDesignOf(page)).toBe("precisa");
      await expect(page.getByRole("heading", { level: 1 })).toContainText(bought!.name);
      await expect(page.getByRole("link", { name: /Sacar turno/ })).toHaveCount(0);
      await expect(page.locator(`a[href*="/c/${bought!.slug}/booking"]`)).toHaveCount(0);
    } finally {
      await close();
    }
  });

  test("[GA-SIT-E2E6] sitio clásico: se pinta el clásico y guardar no lo cambia", async ({ browser }) => {
    const first = await openSede(browser, classic!.slug);
    try {
      expect(await siteDesignOf(first.page)).toBe("clasica");
    } finally {
      await first.close();
    }
    const owner = await ownerLogin(browser, classic!, "/configuracion?tab=sitio-web");
    try {
      await expect(owner.page.getByTestId("site-tier")).toHaveAttribute("data-panel", "site");
      await saveTagline(owner.page, "Frase nueva del clásico");
    } finally {
      await owner.ctx.close();
    }
    const after = await openSede(browser, classic!.slug);
    try {
      expect(await siteDesignOf(after.page)).toBe("clasica");
      await expect(after.page.getByText("Frase nueva del clásico").first()).toBeVisible();
    } finally {
      await after.close();
    }
    const site = await withDb((db) => db.tenantSite.findUniqueOrThrow({ where: { tenantId: classic!.tenantId } }));
    expect(site.template).toBeNull();
  });

  test("[GA-SIT-E2E7] /consultorios: prender el permiso → aparece; Plataforma lo oculta → desaparece", async ({ browser }) => {
    const owner = await ownerLogin(browser, centered!, "/configuracion?tab=sitio-web");
    try {
      const sw = owner.page.getByRole("switch", { name: "Aparecer en la página de consultorios" });
      await sw.click();
      await owner.page.getByRole("button", { name: "Aparecer", exact: true }).click();
      await expect(owner.page.getByText("Ya aparecés en la página de consultorios").first()).toBeVisible();
    } finally {
      await owner.ctx.close();
    }
    const listed = await withDb((db) => db.tenantSite.findUniqueOrThrow({ where: { tenantId: centered!.tenantId } }));
    expect(listed.showcaseListed).toBe(true);

    const pub = await freshContext(browser);
    try {
      const p = await pub.newPage();
      await p.goto("/consultorios");
      await expect(p.locator("main")).toContainText(centered!.name);
    } finally {
      await pub.close();
    }

    const { ctx, page } = await platformSession(browser, sa!, "/plataforma/sitios", platformLogin);
    try {
      const row = page.locator(`[data-showcase="${centered!.slug}"]`);
      await expect(row).toBeVisible();
      await row.getByRole("button", { name: "Ocultar" }).click();
      const drawer = page.getByRole("dialog", { name: "Ocultar de la página de consultorios" });
      await drawer.getByLabel("Motivo").fill("Prueba de moderación E2E");
      await drawer.getByRole("button", { name: "Ocultar" }).click();
      await expect(page.getByText("Consultorio oculto de la página").first()).toBeVisible();
    } finally {
      await ctx.close();
    }
    const pub2 = await freshContext(browser);
    try {
      const p = await pub2.newPage();
      await p.goto("/consultorios");
      await expect(p.locator("main")).not.toContainText(centered!.name);
    } finally {
      await pub2.close();
    }
  });

  test("[GA-SIT-E2E8] sin JS y con movimiento reducido: Base, Sitio y /consultorios se leen y se navega", async ({ browser }) => {
    const ctx = await browser.newContext({ javaScriptEnabled: false, reducedMotion: "reduce", locale: "es-AR", baseURL: test.info().project.use.baseURL });
    try {
      const page = await ctx.newPage();
      for (const c of [split!, granted!, classic!]) {
        const res = await page.goto(`/${c.slug}`);
        expect(res?.status()).toBe(200);
        await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
        const book = page.locator(`a[href*="/c/${c.slug}/booking"]`).first();
        await expect(book).toBeVisible();
      }
      // Navegación por link real (sin router de cliente): de la sede al turnero.
      await page.goto(`/${split!.slug}`);
      await page.locator(`a[href*="/c/${split!.slug}/booking"]`).first().click();
      await expect(page).toHaveURL(new RegExp(`/c/${split!.slug}/booking`));
      const res = await page.goto("/consultorios");
      expect(res?.status()).toBe(200);
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
      await noScrollX(page);
    } finally {
      await ctx.close();
    }
  });
});
