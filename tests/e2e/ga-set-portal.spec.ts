import { expect, test, type Page } from "@playwright/test";
import { LEGAL_VERSION } from "../../lib/legal";
import { ownerClient } from "../helpers/tenant-factory";
import { readFixture } from "./support/fixture";
import { ppOwnIp } from "./support/pp-e2e-a";

/**
 * GA SET-3 · `[GA-SET-E2E-8]` (C-SET23 y C-SET24): el portal del paciente con la paciente del global-setup.
 *  - Hub: Inicio · Consultorios · Mi cuenta; `/portal/perfil` junta Perfil y Ajustes en Mis datos · Avisos · App ·
 *    Legales · Cuenta, con sus anclas; `/portal/ajustes` redirige a `#cuenta`.
 *  - Dentro del consultorio: la pestaña «Mis datos», título «Mis datos en <consultorio>», `#contacto` y el enlace a
 *    Mi cuenta; «Cerrar sesión» se queda.
 */
test.use({ storageState: { cookies: [], origins: [] }, extraHTTPHeaders: { "x-forwarded-for": ppOwnIp() } });

let slug = "";
let clinicName = "";

test.beforeAll(async () => {
  const fx = readFixture();
  const db = ownerClient();
  try {
    await db.patientUserProfile.upsert({
      where: { userId: fx.portal.userId },
      create: { userId: fx.portal.userId, firstName: "Ana", lastName: "Portal E2E", termsVersion: LEGAL_VERSION, termsAcceptedAt: new Date() },
      update: { termsVersion: LEGAL_VERSION, termsAcceptedAt: new Date() },
    });
    const p = await db.patient.findUniqueOrThrow({ where: { id: fx.portal.patientId }, select: { tenant: { select: { slug: true, name: true } } } });
    slug = p.tenant.slug;
    clinicName = p.tenant.name;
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

for (const [w, h] of [
  [390, 844],
  [1024, 768],
] as const) {
  test(`[GA-SET-E2E-8] Mi cuenta y Mis datos del portal a ${w}`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await signIn(page);
    const nav = page.getByRole("navigation", { name: "Secciones del portal" });
    // Las tres pestañas del hub (a 1024 la barra suma el link de la marca a la izquierda: no es una pestaña).
    for (const name of ["Inicio", "Consultorios", "Mi cuenta"]) await expect(nav.getByRole("link", { name, exact: true })).toHaveCount(1);
    await expect(nav.getByRole("link", { name: /^(Perfil|Ajustes)$/ })).toHaveCount(0);

    await nav.getByRole("link", { name: "Mi cuenta", exact: true }).click();
    await page.waitForURL((u) => u.pathname === "/portal/perfil");
    await expect(page).toHaveTitle(/Mi cuenta/);
    await expect(nav.getByRole("link", { name: "Mi cuenta", exact: true })).toHaveAttribute("aria-current", "page");
    // Las cinco secciones, en este orden y con sus anclas.
    await expect(page.locator('[data-my-account-section="cuenta"]')).toBeAttached();
    const sections = () => page.locator("[data-my-account-section]").evaluateAll((els) => els.map((e) => `${e.getAttribute("data-my-account-section")}#${e.id}`));
    await expect.poll(sections).toEqual(["datos#datos", "avisos#avisos", "app#app", "legales#legales", "cuenta#cuenta"]);
    // Lo que era de Perfil…
    const datos = page.locator('[data-my-account-section="datos"]');
    await expect(datos.getByRole("heading", { name: "Datos personales" })).toBeVisible();
    await expect(datos.getByRole("heading", { name: "Domicilios" })).toBeVisible();
    await expect(datos.getByRole("heading", { name: "Datos de facturación" })).toBeVisible();
    // …y lo que era de Ajustes.
    await expect(page.getByRole("link", { name: "Política de privacidad" })).toBeVisible();
    const cuenta = page.locator('[data-my-account-section="cuenta"]');
    await expect(cuenta.getByRole("button", { name: "Eliminar mi cuenta" })).toBeVisible();
    await expect(cuenta.getByText(readFixture().portal.email)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

    // `/portal/ajustes` redirige a la sección Cuenta.
    await page.goto("/portal/ajustes");
    await page.waitForURL((u) => u.pathname === "/portal/perfil");
    await expect(cuenta).toBeInViewport();

    // Dentro del consultorio: «Mis datos».
    await page.goto(`/portal/c/${slug}/perfil`);
    await expect(page.getByRole("heading", { level: 1, name: `Mis datos en ${clinicName}` })).toBeVisible();
    const clinicNav = page.getByRole("navigation", { name: `Secciones de ${clinicName}` });
    await expect(clinicNav.getByRole("link", { name: "Mis datos", exact: true })).toHaveAttribute("aria-current", "page");
    await expect(page.locator("#contacto")).toBeVisible();
    await expect(page.getByRole("link", { name: /^Mi cuenta/ }).filter({ hasText: "Tus datos personales" })).toHaveAttribute("href", "/portal/perfil");
    await expect(page.getByRole("button", { name: "Cerrar sesión" }).or(page.getByRole("link", { name: "Cerrar sesión" })).first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  });
}
