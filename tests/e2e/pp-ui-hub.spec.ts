import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { ownerClient } from "../helpers/tenant-factory";
import { LEGAL_VERSION } from "../../lib/legal";
import { readFixture } from "./support/fixture";
import { ppOwnIp } from "./support/pp-e2e-a";

/**
 * [PP-UI-HUB-E] Hub del portal (W4): Inicio y Consultorios con sesión de paciente, a 390 y 1024, contra el prototipo
 * aprobado (`design_source/pp0/hub.html`). Usa la paciente del global-setup (vinculada por `Patient.userId`, un turno
 * mañana) y le marca los Términos aceptados (`PatientUserProfile.termsAcceptedAt`): sin eso el hub la manda a la
 * incorporación (UI-AUTH), que no es lo que se mira acá. Las capturas van a `PP_HUB_SHOTS` (fuera del repo) si está.
 */
// W5 INT (fila 155 de pp-hallazgos): IP propia. El /login cuenta 10 por minuto por IP en la memoria del único server y,
// en la suite completa, las specs del portal que entran desde 127.0.0.1 una detrás de otra lo agotaban
// (`/login?error=rate_limited`; le pasó a esta el 12-nov).
test.use({ storageState: { cookies: [], origins: [] }, extraHTTPHeaders: { "x-forwarded-for": ppOwnIp() } });

const SHOTS = process.env.PP_HUB_SHOTS ?? "";

test.beforeAll(async () => {
  const fx = readFixture();
  const db = ownerClient();
  try {
    await db.patientUserProfile.upsert({
      where: { userId: fx.portal.userId },
      create: { userId: fx.portal.userId, firstName: "Ana", lastName: "Portal E2E", termsVersion: LEGAL_VERSION, termsAcceptedAt: new Date() },
      update: { termsVersion: LEGAL_VERSION, termsAcceptedAt: new Date() },
    });
  } finally {
    await db.$disconnect();
  }
});

async function signIn(page: Page) {
  const fx = readFixture();
  await page.goto("/login?next=/portal");
  await page.getByLabel("Email").fill(fx.portal.email);
  await page.getByLabel("Contraseña", { exact: true }).fill(fx.portal.password);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await page.waitForURL(/\/portal$/);
}

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

for (const [w, h] of [
  [390, 844],
  [1024, 768],
] as const) {
  test(`hub del portal a ${w}: Inicio y Consultorios`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await signIn(page);

    // Inicio: saludo, el turno de mañana con link a su detalle, la tarjeta «Instalar» y la barra del hub.
    await expect(page.getByRole("heading", { level: 1, name: "Hola, Ana" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Próximos turnos" })).toBeVisible();
    await expect(page.locator("a[data-hub-booking]")).toHaveCount(1);
    await expect(page.locator("a[data-hub-booking]")).toHaveAttribute("href", /\/portal\/c\/[a-z0-9-]+\/turnos\//);
    await expect(page.getByText("Instalá la app")).toBeVisible();
    const nav = page.getByRole("navigation", { name: "Secciones del portal" });
    await expect(nav.getByRole("link", { name: "Inicio", exact: true })).toHaveAttribute("aria-current", "page");
    // GA SET-3 (C-SET23): la barra del hub es Inicio · Consultorios · Mi cuenta (Perfil y Ajustes se juntaron).
    for (const name of ["Inicio", "Consultorios", "Mi cuenta"]) await expect(nav.getByRole("link", { name, exact: true })).toHaveCount(1);
    await expect(nav.getByRole("link", { name: /^(Perfil|Ajustes)$/ })).toHaveCount(0);
    await expect(nav.getByRole("link", { name: "Mi cuenta", exact: true })).toHaveAttribute("href", "/portal/perfil");
    // Un solo manifest y es el que corresponde (1 consultorio → el del consultorio, D-PP-16).
    await expect(page.locator('link[rel="manifest"]')).toHaveCount(1);
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", /\/portal\/c\/[a-z0-9-]+\/manifest\.webmanifest$/);
    // Sin scroll horizontal (mobile primero).
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await shot(page, `hub-inicio-${w}`);

    // «Instalar» baja la guía con import() y la abre en la hoja nativa.
    await page.getByRole("button", { name: "Instalar" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await shot(page, `hub-instalar-${w}`);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // Consultorios.
    await nav.getByRole("link", { name: "Consultorios", exact: true }).click();
    await page.waitForURL(/\/portal\/consultorios$/);
    await expect(page.getByRole("heading", { level: 1, name: "Consultorios" })).toBeVisible();
    await expect(page.locator("[data-hub-clinic]")).toHaveCount(1);
    await expect(page.getByText(/Próximo turno: mañana, /)).toBeVisible();
    await expect(page.getByRole("link", { name: "Entrar" })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Consultorios", exact: true })).toHaveAttribute("aria-current", "page");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await shot(page, `hub-consultorios-${w}`);
  });
}
