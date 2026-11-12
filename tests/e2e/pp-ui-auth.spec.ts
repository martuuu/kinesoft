import { createHash, createHmac } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { addPatient, ownerClient, type EphemeralTenant } from "../helpers/tenant-factory";
import { readFixture } from "./support/fixture";
import { arAt, arDay } from "./support/cf";
import { E2E_AUTH_URL } from "./support/e2e-constants.mjs";

/**
 * PP-UI-AUTH (W4, §33 §5.1, C-PP2, PP0-c/PP0-f) · ingreso al portal con el CÓDIGO (6 a 8 números, PP-ZF1) contra el GoTrue falso
 * (H-OTPP-2: `GET /__e2e/otp?email=` es «leer el mail»), incorporación, bienvenida e invitación del consultorio.
 *
 * Node ≥ 22 para el server (H-OTPP-2: supabase-js tira en Node 20 al crear el cliente del canje).
 * Corre SOLO con el server en modo código: `E2E_PORTAL_AUTH_MODE=otp npm run test:e2e -- pp-ui-auth` (start-server.mjs
 * fija `PORTAL_AUTH_MODE` con esa variable; sin ella la suite sigue con link y esta spec se saltea).
 * Capturas a 390 y 1024 de cada pantalla en `PP_UI_AUTH_SHOTS` (si está definida; van al scratchpad de la sesión).
 *
 * Datos: una ficha NUEVA en el consultorio del fixture con un email que todavía no tiene cuenta (el código la crea en el
 * GoTrue falso [S4]) y un turno de mañana; se borran al final. Nunca seeds.
 */
const OTP = process.env.E2E_PORTAL_AUTH_MODE === "otp";
const SHOTS = process.env.PP_UI_AUTH_SHOTS ?? "";

test.use({ storageState: { cookies: [], origins: [] } });
test.describe.configure({ mode: "serial" });

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  for (const [w, h] of [
    [390, 844],
    [1024, 768],
  ] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.screenshot({ path: `${SHOTS}/${name}-${w}.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 390, height: 844 });
}

/** El código que «llegó por mail» (último emitido para ese email). Nunca se imprime. */
async function readCode(page: Page, email: string): Promise<string> {
  const r = await page.request.get(`${E2E_AUTH_URL}/__e2e/otp?email=${encodeURIComponent(email)}`);
  expect(r.ok()).toBe(true);
  const code = ((await r.json()) as { code: string }).code;
  // PP-ZG (ZA-1): el largo que emite el GoTrue falso es el de `E2E_OTP_LENGTH` (6 por defecto, 8 recomendado). Sin esto
  // la corrida con 8 podía reusar un server de 6 y dar verde sin probar nada. No se imprime el código.
  expect(code.length, "largo del código").toBe(Number(process.env.E2E_OTP_LENGTH) || 6);
  return code;
}

/** Token de invitación firmado como `makePortalInviteToken` con la clave del server del E2E (`e2e-service-key`). */
function inviteToken(o: { patientId: string; tenantId: string; email: string }, expSec: number): string {
  const key = createHmac("sha256", "e2e-service-key").update("kinesoft:portal-invite:v1").digest();
  const e = createHash("sha256").update(o.email.trim().toLowerCase()).digest("hex");
  const payload = Buffer.from(JSON.stringify({ p: o.patientId, t: o.tenantId, e, x: expSec })).toString("base64url");
  return `${payload}.${createHmac("sha256", key).update(payload).digest("base64url")}`;
}

test.describe("PP-UI-AUTH · ingreso con código", () => {
  test.skip(!OTP, "Solo con E2E_PORTAL_AUTH_MODE=otp (el server de la suite entra con link).");

  // El fixture lo escribe el global-setup: se lee en beforeAll, no al recolectar la spec.
  const db = ownerClient();
  let fx: ReturnType<typeof readFixture>;
  const email = `pp-ui-auth-${Date.now().toString(36)}@test.local`;
  let patientId = "";

  test.beforeAll(async () => {
    fx = readFixture();
    const t = { tenantId: fx.tenantId } as unknown as EphemeralTenant;
    patientId = await addPatient(db, t, { firstName: "Lucía", lastName: "Fernández", email });
    await db.booking.create({
      data: {
        tenantId: fx.tenantId,
        patientId,
        practitionerId: fx.practitionerId,
        serviceId: fx.serviceId,
        locationId: fx.locationId,
        scheduledFor: arAt(arDay(1), 11),
        durationMin: 45,
        status: "CONFIRMED",
        idempotencyKey: `e2e-pp-ui-auth-${patientId}`,
      },
    });
  });

  test.afterAll(async () => {
    const users = await db.userProfile.findMany({ where: { email }, select: { id: true } });
    await db.booking.deleteMany({ where: { tenantId: fx.tenantId, patientId } });
    await db.patient.updateMany({ where: { id: patientId }, data: { userId: null } });
    await db.patient.deleteMany({ where: { id: patientId, tenantId: fx.tenantId } });
    if (users.length) await db.userProfile.deleteMany({ where: { id: { in: users.map((u) => u.id) } } });
    await db.$disconnect();
  });

  test("[PP-UI-AUTH-E1] código → incorporación → bienvenida @390", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/portal");
    await expect(page.getByRole("heading", { level: 1, name: "Tus turnos y tu tratamiento, en un solo lugar" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Continuar con Google" })).toBeVisible();
    await shot(page, "01-ingreso");

    await page.getByLabel("Tu email").fill(email);
    await page.getByRole("button", { name: "Ingresar con código" }).click();
    await expect(page.getByRole("heading", { name: "Revisá tu email" })).toBeVisible();
    // PP-ZF1 (ZA-1): el texto no dice el largo (6 a 8 según «Email OTP Length»): es `PORTAL_CODE_SENT` del server.
    await expect(page.getByText(/^Si tu email puede usar el portal, te llega un código\. Vence en \d+ minutos\.$/)).toBeVisible();
    await expect(page.getByRole("button", { name: /Reenviar código en 0:5\d/ })).toHaveAttribute("aria-disabled", "true");
    // Nada de auth en la URL (C-PP6).
    expect(page.url()).not.toContain(encodeURIComponent(email));
    expect(page.url()).not.toContain(email);
    await shot(page, "02-codigo");

    // Un código equivocado: el error único, sin abrir sesión.
    const code = await readCode(page, email);
    const wrong = code === "000000" ? "111111" : "000000";
    await page.getByLabel("Código").fill(wrong);
    await expect(page.getByRole("alert").filter({ hasText: "Código" })).toHaveText("Código incorrecto o vencido");
    await shot(page, "03-codigo-error");

    // El bueno, pegado con espacio (tolera «482 913»): se canjea solo al completar los 6.
    await page.getByLabel("Código").fill(`${code.slice(0, 3)} ${code.slice(3)}`);
    // Sale bien = redirect con la sesión: la pantalla del código desaparece (la URL ya era `/portal`).
    await expect(page.getByRole("heading", { name: "Revisá tu email" })).toHaveCount(0, { timeout: 20_000 });
    expect(page.url()).not.toContain(code);

    // Cuenta nueva: el hub la manda a la incorporación (UI-HUB); si todavía no, se entra directo.
    if (!new URL(page.url()).pathname.startsWith("/portal/incorporacion")) await page.goto("/portal/incorporacion");
    await expect(page.getByRole("heading", { name: "Completá tus datos" })).toBeVisible();
    await page.getByLabel("Nombre").fill("Lucía");
    await page.getByLabel("Apellido").fill("Fernández");
    await page.getByLabel("DNI").fill("34.567.890");
    await page.getByLabel("Celular").fill("11 5023-4417");
    await shot(page, "04-incorporacion");
    // Sin la casilla no avanza.
    await page.getByRole("button", { name: "Crear mi cuenta" }).click();
    await expect(page.getByText("Para seguir, aceptá los Términos y la Política de privacidad.").first()).toBeVisible();
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Crear mi cuenta" }).click();
    await page.waitForURL(/\/portal\/bienvenida/);
    await expect(page.getByRole("heading", { name: "¡Listo, Lucía!" })).toBeVisible();
    await expect(page.getByText(/Próximo turno: mañana, 11:00/)).toBeVisible();
    await shot(page, "05-bienvenida");

    const row = await db.patientUserProfile.findFirst({ where: { user: { email } }, select: { documentId: true, termsAcceptedAt: true } });
    expect(row?.documentId).toBe("34567890");
    expect(row?.termsAcceptedAt).toBeTruthy();
  });

  test("[PP-UI-AUTH-E2] invitación del consultorio con su marca; vencida con WhatsApp @390", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const exp = Math.floor(Date.now() / 1000) + 3 * 86400;
    const t = inviteToken({ patientId, tenantId: fx.tenantId, email }, exp);
    await page.goto(`/portal/vincular?t=${t}`);
    await expect(page.getByRole("heading", { level: 1, name: /te invita a su portal de pacientes/ })).toBeVisible();
    await expect(page.getByText("Entrá con el email al que te llegó la invitación.")).toBeVisible();
    await shot(page, "06-vincular-sin-sesion");

    const old = inviteToken({ patientId, tenantId: fx.tenantId, email }, Math.floor(Date.now() / 1000) - 60);
    await page.goto(`/portal/vincular?t=${old}`);
    await expect(page.getByRole("heading", { name: "Esta invitación ya venció" })).toBeVisible();
    await shot(page, "07-vincular-vencida");
  });
});
