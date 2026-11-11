import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { ownerClient } from "../helpers/tenant-factory";
import { E2E_BASE_URL } from "./support/e2e-constants.mjs";
import { blockExternal } from "./support/plans";
import { pvLoginAs, readPvFixture } from "./support/pv";
import {
  createMb2Tenant,
  deleteMb2Tenant,
  documentOverflow,
  gotoSettled,
  ksUi,
  MB2_TABLET,
  mb2Page,
  type Mb2Tenant,
  type Mb2Viewport,
} from "./support/mb2";

/**
 * MB2-E2E (cierre de MB2-W3) · smoke de las pantallas que tocó W3 (DASH: Inicio, Caja y menú de perfil; CFG:
 * Configuración; HC: perfil › Evoluciones; PLAT: Plataforma › Usuarios y Catálogo) a 390, 768, 1024×695 de escritorio y
 * 1024×695 con el modo tablet forzado:
 *  - la página carga sin errores de JS (`pageerror`) ni errores de consola;
 *  - nada scrollea a lo ancho;
 *  - el título del `PageHeader` se lee entero (en tablet una descripción larga lo dejaba en «C…» / «Us…» / «Catálo…»:
 *    el arreglo único de `components/ui/page-header.module.css`, [MB2-E2E1] en `mb2-chrome.test.tsx`).
 * Sin tags de viewport: corre una vez en `chromium` y cada caso abre su contexto (`mb2Page`).
 */

let fx: Mb2Tenant | null = null;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  const db = ownerClient();
  try {
    fx = await createMb2Tenant(db);
  } finally {
    await db.$disconnect();
  }
});

test.afterAll(async () => {
  const db = ownerClient();
  try {
    await deleteMb2Tenant(db, fx);
  } finally {
    await db.$disconnect();
  }
});

type Size = { id: string; vp: Mb2Viewport; tablet?: boolean };
const SIZES: Size[] = [
  { id: "390", vp: { width: 390, height: 844 } },
  { id: "768", vp: { width: 768, height: 1024 } },
  { id: "1024×695", vp: { width: 1024, height: 695 } },
  { id: "1024×695 tablet", vp: { width: 1024, height: 695 }, tablet: true },
];

/** Errores de la página. `blockExternal` corta fuentes y terceros a propósito: esos `Failed to load resource` no cuentan. */
function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message.slice(0, 200)}`));
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const text = m.text();
    if (/Failed to load resource/.test(text)) return;
    errors.push(`console: ${text.slice(0, 200)}`);
  });
  return errors;
}

async function checkPage(page: Page, path: string, errors: string[], label: string): Promise<void> {
  await gotoSettled(page, path);
  await expect(page.locator("main h1").first(), `${label} ${path}: sin h1`).toBeVisible();
  const over = await documentOverflow(page);
  expect(over.x, `${label} ${path}: scroll horizontal`).toBe(0);
  const titles = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('main h1[class*="page-header_title"]'))
      .filter((h) => h.getBoundingClientRect().width > 0)
      .map((h) => ({ text: h.textContent ?? "", cut: h.scrollWidth > h.clientWidth + 1 }))
  );
  // Anti-false-green: en las pantallas con `PageHeader` el selector tiene que encontrar el título (si la clase del CSS
  // Module cambiara de nombre, el chequeo de «cortado» pasaría sin mirar nada).
  if (/^\/(caja|configuracion|plataforma\/)/.test(path)) expect(titles.length, `${label} ${path}: sin título de PageHeader`).toBeGreaterThan(0);
  for (const t of titles) expect(t.cut, `${label} ${path}: el título «${t.text}» queda cortado`).toBe(false);
  expect(errors, `${label} ${path}`).toEqual([]);
}

for (const size of SIZES) {
  test(`[MB2-E2E-S1] smoke del consultorio a ${size.id}: Inicio, Caja, Configuración y Evoluciones`, async ({ browser }) => {
    test.setTimeout(90_000);
    const s = await mb2Page(browser, fx!.owner, size.vp, { ui: size.tablet ? MB2_TABLET : undefined });
    const errors = collectErrors(s.page);
    try {
      for (const path of [
        "/dashboard",
        "/caja",
        "/configuracion",
        "/configuracion?tab=mi-agenda",
        "/configuracion?tab=avisos",
        `/pacientes/${fx!.chartPatient.id}?tab=evoluciones`,
      ]) {
        await checkPage(s.page, path, errors, size.id);
      }
    } finally {
      await s.ctx.close();
    }
  });
}

async function platformContext(browser: Browser, size: Size): Promise<{ ctx: BrowserContext; page: Page }> {
  const pv = readPvFixture();
  const login = await pvLoginAs(browser, pv.superadmin, "/plataforma/usuarios");
  const state = await login.ctx.storageState();
  await login.ctx.close();
  const mobile = size.vp.width < 1024;
  const ctx = await browser.newContext({
    baseURL: E2E_BASE_URL,
    storageState: state,
    locale: "es-AR",
    timezoneId: "America/Argentina/Buenos_Aires",
    viewport: size.vp,
    isMobile: mobile,
    hasTouch: mobile,
  });
  await blockExternal(ctx);
  // Plataforma no lee `ks_ui` (hallazgo 38, decisión: no); la cookie va igual para probar que no rompe nada.
  if (size.tablet) await ctx.addCookies([{ name: "ks_ui", value: ksUi(MB2_TABLET), url: E2E_BASE_URL }]);
  return { ctx, page: await ctx.newPage() };
}

for (const size of SIZES) {
  test(`[MB2-E2E-S2] smoke de Plataforma a ${size.id}: Usuarios y Catálogo`, async ({ browser }) => {
    test.setTimeout(90_000);
    const s = await platformContext(browser, size);
    const errors = collectErrors(s.page);
    try {
      for (const path of ["/plataforma/usuarios", "/plataforma/catalogo"]) await checkPage(s.page, path, errors, size.id);
    } finally {
      await s.ctx.close();
    }
  });
}
