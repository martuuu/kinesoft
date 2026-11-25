import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { BRAND_NAME, BRAND_SHORT_NAME } from "../../lib/brand";
import { UI_COOKIE, type UiPrefs } from "../../lib/ui-tier";
import { E2E_BASE_URL } from "./support/e2e-constants.mjs";
import { ksUi } from "./support/mb2";

/**
 * PV Q5 · BR-Z: la marca nueva por la UI real (server de E2E = `next build && next start`).
 *  - landing y login: la pestaña dice la marca (una sola vez: el template del root más un título que ya la traía la
 *    duplicaba, ver [BR-6]) y se ve el wordmark;
 *  - `/manifest.webmanifest`: `short_name` corto (lo que el SO pone debajo del ícono);
 *  - el wordmark nuevo es ~2× el viejo: a 360 px la barra móvil no desborda; en escritorio el sidebar expandido
 *    tampoco; la topbar lleva solo la baldosa.
 *
 * [MB2-ZF3] Desde MB2 (C-MB2-TIER) el chrome y el riel salen de la cookie `ks_ui`, no de `kinesoft:tweaks`. El
 * `storageState` del proyecto (auth.setup → /dashboard) ya trae la cookie con los defaults (la escribió la migración
 * del primer load), así que poner solo el localStorage no cambiaba nada: el sidebar quedaba en el riel de 64 px y la
 * topbar oculta. Ahora: (a) los tests de marca fijan la cookie, que es la fuente de verdad; (b) uno aparte prueba la
 * migración que importa en prod — un navegador SIN cookie con lo viejo en localStorage abre con lo que había elegido.
 * Y «Más» del celular dejó de ser el Drawer lateral con el cuerpo del sidebar (decisión 9 de Martin: hoja inferior,
 * C-MB2-NAV/C-MB2-BRAND): ya no repite la marca, así que se prueba que no la repite y que no desborda.
 */

const LOGO_PATH = 'path[d="M30.88 14.17 A12 12 0 1 0 30.88 33.83"]';
const OLD_BRAND = /KineSoft|Kinesoft/;

/** Mide el logo (raíz de `KineLogo` = abuelo del path) contra su contenedor y el viewport. */
async function logoFits(scope: Locator) {
  const path = scope.locator(LOGO_PATH).first();
  await expect(path).toBeVisible();
  return path.evaluate((el) => {
    const logo = el.closest("svg")!.parentElement!.parentElement!;
    const box = logo.parentElement!;
    const r = logo.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    return {
      text: (logo.textContent ?? "").trim(),
      boxScroll: box.scrollWidth,
      boxClient: box.clientWidth,
      logoRight: Math.round(r.right),
      boxRight: Math.round(b.right),
      vw: window.innerWidth,
      docScroll: document.documentElement.scrollWidth,
    };
  });
}

function expectNoOverflow(m: Awaited<ReturnType<typeof logoFits>>) {
  expect(m.boxScroll, JSON.stringify(m)).toBeLessThanOrEqual(m.boxClient);
  expect(m.logoRight, JSON.stringify(m)).toBeLessThanOrEqual(m.boxRight + 1);
  expect(m.logoRight, JSON.stringify(m)).toBeLessThanOrEqual(m.vw);
  expect(m.docScroll, JSON.stringify(m)).toBeLessThanOrEqual(m.vw);
}

/** Chrome del escritorio por la cookie `ks_ui` (la lee el SSR y el bootScript: tiene que estar antes del `goto`). */
async function setChrome(ctx: BrowserContext, ui: Partial<UiPrefs>) {
  await ctx.addCookies([{ name: UI_COOKIE, value: ksUi(ui), url: E2E_BASE_URL }]);
}

/** Usuario de antes de MB2: lo de Apariencia en `kinesoft:tweaks` y TODAVÍA sin cookie `ks_ui` en este navegador. */
async function setLegacyTweaks(page: Page, tweaks: Record<string, unknown>) {
  await page.context().clearCookies({ name: UI_COOKIE });
  await page.addInitScript((t) => {
    try {
      window.localStorage.setItem("kinesoft:tweaks", JSON.stringify(t));
    } catch {
      /* sin storage: queda el default */
    }
  }, tweaks);
}

async function uiCookie(ctx: BrowserContext): Promise<string | null> {
  return (await ctx.cookies()).find((c) => c.name === UI_COOKIE)?.value ?? null;
}

test.describe("marca pública", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("landing: pestaña y wordmark con la marca, nada de la vieja", async ({ page }) => {
    await page.goto("/");
    // GA corrida 5 (SEO): la home lleva la marca adelante con dos puntos (`formatPageTitle(title, brandFirst)` de
    // `lib/seo/metadata.ts` sobre el `title` de «/» en `lib/marketing/routes.ts`), ya no «<marca> — …». Literal y no
    // importado: esos módulos usan los alias `@/` y leen el env, y el spec tiene que fallar si el título cambia.
    await expect(page).toHaveTitle(`${BRAND_NAME}: sistema de turnos para tu consultorio`);
    const logo = page.getByRole("link", { name: `${BRAND_NAME}, inicio` }).first();
    await expect(logo).toBeVisible();
    await expect(logo).toContainText(BRAND_NAME);
    await expect(page.locator("body")).not.toContainText(OLD_BRAND);
  });

  test("login: pestaña «Ingresá a <marca>» (sin la marca repetida) y wordmark en dos palabras", async ({ page }) => {
    await page.goto("/login");
    await expect(page).toHaveTitle(`Ingresá a ${BRAND_NAME}`);
    const logo = page.getByRole("link", { name: `${BRAND_NAME}, inicio` }).first();
    await expect(logo).toBeVisible();
    await expect(logo).toHaveText(BRAND_NAME);
    await expect(page.locator("body")).not.toContainText(OLD_BRAND);
  });

  test("una página con template: «Recuperar contraseña · <marca>», una sola vez", async ({ page }) => {
    await page.goto("/forgot");
    await expect(page).toHaveTitle(`Recuperar contraseña · ${BRAND_NAME}`);
  });

  test("manifest: name = marca, short_name corto", async ({ request }) => {
    const res = await request.get("/manifest.webmanifest");
    expect(res.ok()).toBe(true);
    const m = (await res.json()) as { name: string; short_name: string };
    expect(m.name).toBe(BRAND_NAME);
    expect(m.short_name).toBe(BRAND_SHORT_NAME);
    expect(m.short_name.length).toBeLessThanOrEqual(12);
  });
});

test.describe("marca en el workspace", () => {
  test("escritorio, sidebar expandido: wordmark completo y sin desborde", async ({ page, context }) => {
    await setChrome(context, { chrome: "sidebar", rail: false });
    await page.goto("/dashboard");
    const aside = page.locator('aside[aria-label="Navegación principal"]');
    await expect(aside).toBeVisible();
    // Con la cookie el ancho expandido ya viene del server (antes se hidrataba de localStorage después del montaje).
    await expect(aside).toHaveAttribute("style", /width: ?232px/);
    const m = await logoFits(aside);
    expect(m.text).toBe(BRAND_NAME);
    expectNoOverflow(m);
    await expect(page).toHaveTitle(new RegExp(`· ${BRAND_NAME}$`));
    expect((await page.title()).split(BRAND_NAME).length - 1).toBe(1);
  });

  test("escritorio, topbar: solo la baldosa (markOnly, sin texto)", async ({ page, context }) => {
    await setChrome(context, { chrome: "topbar" });
    await page.goto("/dashboard");
    const header = page.locator("header.k-glass").filter({ has: page.locator('nav a[href="/agenda"]') }).first();
    await expect(header).toBeVisible();
    const m = await logoFits(header);
    expect(m.text).toBe("");
  });

  // [MB2-ZF3] La migración silenciosa (`UiPrefsProvider` + bootScript, lib/ui-tier.ts): quien tenía el sidebar
  // expandido o la barra superior guardados en localStorage no los pierde con MB2. La cookie queda escrita con eso.
  test("migración: sin cookie `ks_ui`, el sidebar expandido de `kinesoft:tweaks` se respeta y pasa a la cookie", async ({ page, context }) => {
    await setLegacyTweaks(page, { dashChrome: "sidebar", sidebarCollapsed: false });
    expect(await uiCookie(context)).toBeNull();
    await page.goto("/dashboard");
    const aside = page.locator('aside[aria-label="Navegación principal"]');
    await expect(aside).toBeVisible();
    // Sin cookie el SSR pinta el default (riel); la migración lo expande en una transición después del montaje.
    await expect(aside).toHaveAttribute("style", /width: ?232px/);
    await expect.poll(() => uiCookie(context)).toMatch(/&chrome=sidebar&rail=0$/);
  });

  test("migración: sin cookie `ks_ui`, la barra superior de `kinesoft:tweaks` se respeta y pasa a la cookie", async ({ page, context }) => {
    await setLegacyTweaks(page, { dashChrome: "topbar" });
    await page.goto("/dashboard");
    // El bootScript pone `data-k-chrome` antes del primer pintado (sin el salto de sidebar a topbar de antes de MB2).
    await expect(page.locator("html")).toHaveAttribute("data-k-chrome", "topbar");
    const header = page.locator("header.k-glass").filter({ has: page.locator('nav a[href="/agenda"]') }).first();
    await expect(header).toBeVisible();
    await expect(page.locator('aside[aria-label="Navegación principal"]')).toBeHidden();
    await expect.poll(() => uiCookie(context)).toMatch(/&chrome=topbar&/);
  });

  test.describe("a 360 px", () => {
    test.use({ viewport: { width: 360, height: 760 }, hasTouch: true });

    test("MobileBar: wordmark entero y sin overflow horizontal", async ({ page }) => {
      await page.goto("/dashboard");
      const bar = page.locator("header[data-mobile-bar]");
      await expect(bar).toBeVisible();
      const m = await logoFits(bar);
      expect(m.text).toBe(BRAND_NAME);
      expectNoOverflow(m);
      const barBox = await bar.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
      expect(barBox.scroll).toBeLessThanOrEqual(barBox.client);
    });

    // [MB2-ZF3] «Más» es la hoja inferior de MB2-NAV (decisión 9; título «Más», antes Drawer lateral «Menú» con el
    // cuerpo del sidebar). C-MB2-BRAND: la marca vive en la barra móvil (test de arriba) y la hoja no la repite; lo que
    // se mantiene de este test es que a 360 nada desborda y que la marca vieja no aparece.
    test("menú «Más» (hoja inferior): sin desborde, sin repetir la marca ni la vieja", async ({ page }) => {
      await page.goto("/dashboard");
      await page.locator("nav[data-k-bottom-nav]").getByRole("button", { name: "Más" }).click();
      const dialog = page.getByRole("dialog", { name: "Más" });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("link", { name: "Ayuda y soporte" })).toBeVisible();
      // La hoja sube desde abajo: se mide cuando terminó de entrar (su borde de abajo dentro de la pantalla).
      await expect.poll(() => dialog.evaluate((el) => Math.round(el.getBoundingClientRect().bottom))).toBeLessThanOrEqual(760);
      await expect(dialog.locator(LOGO_PATH)).toHaveCount(0);
      await expect(dialog).not.toContainText(OLD_BRAND);
      const box = await dialog.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return {
          left: Math.round(r.left),
          right: Math.round(r.right),
          scroll: el.scrollWidth,
          client: el.clientWidth,
          docScroll: document.documentElement.scrollWidth,
          vw: window.innerWidth,
        };
      });
      expect(box.left, JSON.stringify(box)).toBeGreaterThanOrEqual(0);
      expect(box.right, JSON.stringify(box)).toBeLessThanOrEqual(box.vw);
      expect(box.scroll, JSON.stringify(box)).toBeLessThanOrEqual(box.client);
      expect(box.docScroll, JSON.stringify(box)).toBeLessThanOrEqual(box.vw);
    });
  });
});
