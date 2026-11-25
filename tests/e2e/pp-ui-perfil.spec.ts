import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { ownerClient } from "../helpers/tenant-factory";
import { LEGAL_VERSION } from "../../lib/legal";
import { readFixture } from "./support/fixture";
import { ppOwnIp } from "./support/pp-e2e-a";

/**
 * [PP-UI-PERFIL-E] Perfil y Ajustes del hub + Perfil del consultorio (W4), con sesión de paciente, a 390 y 1024,
 * contra el prototipo aprobado (`design_source/pp0/hub.html` «Perfil», «Datos personales», «Domicilio», «Datos de
 * facturación», «Ajustes»; `consultorio.html` «Perfil»). Usa la paciente del global-setup (vinculada, un turno
 * mañana) con los Términos aceptados (si no, el hub la manda a la incorporación). Escribe de verdad por las actions de
 * ACC (datos con pedido de cambio al consultorio, un domicilio, facturación) y la cookie `ks_ui` desde Ajustes.
 * Las capturas van a `PP_PERFIL_SHOTS` (fuera del repo) si está.
 */
// W5 INT (fila 155 de pp-hallazgos): IP propia. El /login cuenta 10 por minuto por IP en la memoria del único server y,
// en la suite completa, las specs del portal que entran desde 127.0.0.1 una detrás de otra lo agotaban
// (`/login?error=rate_limited`; le pasó a esta el 12-nov).
test.use({ storageState: { cookies: [], origins: [] }, extraHTTPHeaders: { "x-forwarded-for": ppOwnIp() } });

const SHOTS = process.env.PP_PERFIL_SHOTS ?? "";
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
    const p = await db.patient.findUniqueOrThrow({
      where: { id: fx.portal.patientId },
      select: { tenant: { select: { slug: true, name: true } } },
    });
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

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

async function noHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

for (const [w, h] of [
  [390, 844],
  [1024, 768],
] as const) {
  test(`perfil y ajustes del portal a ${w}`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await signIn(page);
    const nav = page.getByRole("navigation", { name: "Secciones del portal" });

    // ── Mi cuenta (GA SET-3, C-SET23: la pestaña «Perfil» del hub se llama «Mi cuenta»; clave y ruta iguales) ──
    await nav.getByRole("link", { name: "Mi cuenta", exact: true }).click();
    await page.waitForURL(/\/portal\/perfil$/);
    await expect(nav.getByRole("link", { name: "Mi cuenta", exact: true })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("heading", { name: "Datos personales" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Domicilios" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Datos de facturación" })).toBeVisible();
    await expect(page.getByText(/Tus tarjetas no se guardan acá/)).toBeVisible();
    await noHorizontalScroll(page);
    await shot(page, `perfil-${w}`);

    // ── Datos personales: guardar y mandar el cambio al consultorio (D-PP-12, opt-in) ──
    await page.getByRole("link", { name: /Nombre y apellido/ }).click();
    await page.waitForURL(/\/portal\/perfil\/datos$/);
    await page.getByLabel("DNI").fill("30111222");
    await page.getByLabel("Celular").fill(w === 390 ? "11 6144-0298" : "11 6144-0299");
    const sw = page.getByRole("checkbox", { name: `Mandar a ${clinicName}` });
    await expect(sw).not.toBeChecked();
    await sw.check();
    await page.getByRole("button", { name: "Guardar" }).click();
    // `#k-nav-status` (la barra de navegación de LOAD) también es un `role="status"`: se apunta al aviso del guardado.
    const saved = page.getByRole("status").filter({ hasText: "Guardamos tus datos." });
    await expect(saved).toContainText("Guardamos tus datos. Le mandamos el cambio de celular");
    await expect(saved).toContainText(clinicName);
    await noHorizontalScroll(page);
    await shot(page, `perfil-datos-guardado-${w}`);

    // ── Domicilio nuevo ──
    await page.goto("/portal/perfil/domicilios");
    await expect(page.getByRole("heading", { level: 1, name: "Nuevo domicilio" })).toBeVisible();
    await page.getByLabel("Calle y número").fill(`Thames ${w}`);
    await page.getByLabel("Localidad").fill("Palermo");
    await page.getByLabel("Provincia").selectOption("C");
    await shot(page, `perfil-domicilio-${w}`);
    await page.getByRole("button", { name: "Guardar domicilio" }).click();
    await page.waitForURL(/\/portal\/perfil$/);
    await expect(page.getByText(`Thames ${w}`)).toBeVisible();

    // ── Facturación ──
    await page.getByRole("link", { name: /Nombre o razón social/ }).click();
    await page.waitForURL(/\/portal\/perfil\/facturacion$/);
    await expect(page.getByText("Los usa el consultorio si te hace una factura.")).toBeVisible();
    await page.getByLabel("Nombre o razón social").fill("Ana Portal");
    await page.getByLabel("Número").fill("20-12345678-6");
    await page.getByLabel("Condición frente al IVA").selectOption("CONSUMIDOR_FINAL");
    await shot(page, `perfil-facturacion-${w}`);
    await page.getByRole("button", { name: "Guardar" }).click();
    await page.waitForURL(/\/portal\/perfil$/);
    await expect(page.getByText("20-12345678-6")).toBeVisible();

    // ── Ajustes → Mi cuenta (C-SET23: `/portal/ajustes` redirige a `/portal/perfil#cuenta`; la barra ya no lo ofrece) ──
    await expect(nav.getByRole("link", { name: "Ajustes", exact: true })).toHaveCount(0);
    await page.goto("/portal/ajustes");
    await page.waitForURL((u) => u.pathname === "/portal/perfil");
    await expect(page.locator('[data-my-account-section="cuenta"]')).toBeVisible();
    await expect(page.getByRole("link", { name: "Política de privacidad" })).toBeVisible();
    await noHorizontalScroll(page);
    await shot(page, `ajustes-${w}`);
    // PP0-a: la barra pasa a fija y la cookie la mantiene después de recargar.
    await page.getByText("Fija", { exact: true }).click();
    await expect(page.locator('nav[data-variant="fixed"]')).toHaveCount(1);
    await page.reload();
    await expect(page.locator('nav[data-variant="fixed"]')).toHaveCount(1);
    await page.getByText("Flotante", { exact: true }).click();
    await expect(page.locator('nav[data-variant="floating"]')).toHaveCount(1);
    // BC4 (C-ARC8): la hoja explica la baja inmediata y el archivado; el link a las instrucciones públicas.
    await page.getByRole("button", { name: "Eliminar mi cuenta" }).click();
    const sheet = page.getByRole("dialog");
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole("link", { name: "Cómo se elimina y se recupera una cuenta" })).toHaveAttribute("href", "/privacidad#eliminar-cuenta");
    await expect(sheet.getByRole("button", { name: "Dar de baja mi cuenta" })).toBeDisabled();
    await shot(page, `ajustes-eliminar-${w}`);
    await page.keyboard.press("Escape");

    // ── «Mis datos» dentro del consultorio (C-SET24): el pedido que mandó desde la cuenta ──
    await page.goto(`/portal/c/${slug}/perfil`);
    await expect(page.getByRole("heading", { level: 1, name: `Mis datos en ${clinicName}` })).toBeVisible();
    // GA WA2 (PhoneInput, W3b): el celular se guarda en E.164 y el pedido pendiente lo mostraba crudo
    // («+5491161440298»). El fixer de la app lo pasa por `formatPhone` («+54 9 11 6144-0298») o `formatPhoneNational`
    // («11 6144-0298») de `lib/phone.ts`: se aceptan los dos formatos legibles del MISMO número, nunca el E.164 crudo.
    const pendingPhone = w === 390 ? "0298" : "0299";
    const pending = page.locator("[data-pending-change]");
    await expect(pending).toContainText(new RegExp(`Pediste cambiar tu celular a (\\+54 9 )?11 6144-${pendingPhone}\\b`));
    await expect(pending).not.toContainText("+549116144");
    await noHorizontalScroll(page);
    await shot(page, `consultorio-perfil-${w}`);
    await page.getByRole("button", { name: "Pedir un cambio" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await shot(page, `consultorio-pedir-cambio-${w}`);
    await page.keyboard.press("Escape");

    // ── `/portal/me` viejo → Mi cuenta ──
    await page.goto("/portal/me");
    await page.waitForURL(/\/portal\/perfil$/);
  });
}
