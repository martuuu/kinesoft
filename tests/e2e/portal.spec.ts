import { expect, test } from "@playwright/test";
import { ownerClient } from "../helpers/tenant-factory";
import { LEGAL_VERSION } from "../../lib/legal";
import { readFixture } from "./support/fixture";

// La paciente entra con su propia sesión, no con la del staff.
test.use({ storageState: { cookies: [], origins: [] } });

/**
 * Portal del paciente (ES4, adaptado al portal nuevo de PP por el integrador de W4, H-HUB-6). En prod se entra con
 * magic link, código o Google; el GoTrue falso no manda mails, así que la sesión se consigue por el form de /login con
 * `next=/portal` (la misma cookie `sb-…` que deja `/auth/confirm`; el ingreso por código lo cubre `pp-ui-auth.spec.ts`
 * con `E2E_PORTAL_AUTH_MODE=otp`). Lo que se prueba es el camino de una paciente de ANTES de PP, con ficha vinculada
 * por `Patient.userId` y sin los Términos del portal:
 *   1. sin sesión, `/portal` es el ingreso nuevo (UI-AUTH);
 *   2. con sesión, el hub la manda a la incorporación (UI-HUB / H-HUB-1) y sin la casilla no avanza;
 *   3. acepta los Términos → bienvenida con SU consultorio → Inicio nuevo del hub con el turno de mañana.
 * La aceptación queda guardada (la paciente del global-setup sigue con los Términos para los specs que siguen).
 */
test.beforeAll(async () => {
  const fx = readFixture();
  const db = ownerClient();
  try {
    // El global-setup la deja con la incorporación hecha; acá se la saca para recorrerla por la UI (el CHECK de M27
    // exige versión y fecha juntas).
    await db.patientUserProfile.update({ where: { userId: fx.portal.userId }, data: { termsVersion: null, termsAcceptedAt: null } });
  } finally {
    await db.$disconnect();
  }
});

test.afterAll(async () => {
  // Si el test se cortó antes de aceptar, no arrastrar la falta a los specs que siguen.
  const fx = readFixture();
  const db = ownerClient();
  try {
    await db.patientUserProfile.updateMany({
      where: { userId: fx.portal.userId, termsAcceptedAt: null },
      data: { termsVersion: LEGAL_VERSION, termsAcceptedAt: new Date() },
    });
  } finally {
    await db.$disconnect();
  }
});

test("portal: ingreso, incorporación con los Términos y el Inicio nuevo con el turno de mañana", async ({ page }) => {
  const fx = readFixture();

  // 1. Sin sesión, /portal es la pantalla de ingreso nueva.
  await page.goto("/portal");
  await expect(page.getByRole("heading", { level: 1, name: "Tus turnos y tu tratamiento, en un solo lugar" })).toBeVisible();

  await page.goto("/login?next=/portal");
  await page.getByLabel("Email").fill(fx.portal.email);
  await page.getByLabel("Contraseña", { exact: true }).fill(fx.portal.password);
  await page.getByRole("button", { name: "Ingresar" }).click();

  // 2. Cuenta sin los Términos del portal → incorporación (vuelve al Inicio del hub).
  await page.waitForURL(/\/portal\/incorporacion/);
  await expect(page.getByRole("heading", { name: "Completá tus datos" })).toBeVisible();
  await page.getByLabel("Nombre").fill("Ana");
  await page.getByLabel("Apellido").fill("Portal E2E");
  await page.getByLabel("DNI").fill("30.111.222");
  await page.getByLabel("Celular").fill("11 5555-0199");
  await page.getByRole("button", { name: "Crear mi cuenta" }).click();
  await expect(page.getByText("Para seguir, aceptá los Términos y la Política de privacidad.").first()).toBeVisible();
  await expect(page).toHaveURL(/\/portal\/incorporacion/);

  // 3. Acepta → bienvenida con su consultorio → Inicio nuevo.
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Crear mi cuenta" }).click();
  await page.waitForURL(/\/portal\/bienvenida/);
  await expect(page.getByRole("heading", { name: "¡Listo, Ana!" })).toBeVisible();
  await expect(page.getByText(/Próximo turno: mañana, 10:00/)).toBeVisible();
  await page.getByRole("link", { name: "Ir a mis turnos" }).click();

  await page.waitForURL(/\/portal$/);
  await expect(page.getByRole("heading", { level: 1, name: "Hola, Ana" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Próximos turnos" })).toBeVisible();
  await expect(page.locator("a[data-hub-booking]")).toHaveCount(1);
  await expect(page.locator("a[data-hub-booking]")).toHaveAttribute("href", new RegExp(`/portal/c/${fx.slug}/turnos/`));

  // La aceptación quedó guardada con la versión vigente (y la incorporación ya no se pide).
  const db = ownerClient();
  try {
    const row = await db.patientUserProfile.findUniqueOrThrow({ where: { userId: fx.portal.userId } });
    expect(row.termsAcceptedAt).toBeTruthy();
    expect(row.termsVersion).toBe(LEGAL_VERSION);
    expect(row.documentId).toBe("30111222");
  } finally {
    await db.$disconnect();
  }
  await page.goto("/portal/consultorios");
  await expect(page).toHaveURL(/\/portal\/consultorios$/);
});
