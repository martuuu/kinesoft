import { expect, test } from "@playwright/test";
import { ownerClient } from "../helpers/tenant-factory";
import { E2E_STATE_DIR } from "./support/e2e-constants.mjs";
import { readFixture } from "./support/fixture";
import { connectFakeMpViaUi, setParticularCopago, setPaymentPolicy, simulateOnFakeCheckout } from "./support/mp";

/**
 * [CF4-E4] (ola W4, plan §31.3 «MP · (b)», enmienda E2 del brief; sesiones MPW + TPX) · pasarela de 15 min con cobro
 * OBLIGATORIO contra el Mercado Pago FALSO: reservar en el turnero → checkout → rechazado → `/failed` con «Te quedan N min
 * para pagar» + «Intentar de nuevo» → el MISMO checkout (misma reserva, mismo cobro) → aprobado → `/ok` «¡Turno
 * confirmado!» (el server consulta el pago, no confía en la URL).
 *
 * Archivo aparte de `cf4.spec.ts` por el ORDEN (alfabético, `workers: 1`): `mp-connect.spec.ts` exige arrancar sin cuenta
 * de MP conectada en el consultorio de siempre, y esta spec la conecta. Corre después de `turnero-cobro.spec.ts` y antes
 * de `turnero.spec.ts`, que espera el turnero sin cobro: el `afterAll` vuelve la política a OFF y «Particular» a $ 0.
 */
test.describe("[CF4-E4] pasarela de 15 min", () => {
  test.use({
    storageState: { cookies: [], origins: [] },
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    // IP propia: `pub:submit` limita a 5 reservas cada 5' por IP y `turnero-cobro`/`turnero` hacen las suyas después.
    extraHTTPHeaders: { "x-forwarded-for": `10.31.${(process.pid % 250) + 1}.4` },
  });

  test.beforeAll(async ({ browser }) => {
    const ctx = await browser.newContext({
      storageState: `${E2E_STATE_DIR}/owner.json`,
      viewport: { width: 1366, height: 768 },
      locale: "es-AR",
      timezoneId: "America/Argentina/Buenos_Aires",
    });
    try {
      await connectFakeMpViaUi(await ctx.newPage());
    } finally {
      await ctx.close();
    }
    // Con «Particular» en $ 0 el turnero no cobra (PEND-a): $ 50 = el precio de «Consulta», como en `turnero-cobro`.
    await setParticularCopago(5000);
    await setPaymentPolicy({ mode: "REQUIRED", chargeKind: "COPAGO" });
  });

  test.afterAll(async () => {
    await setPaymentPolicy({ mode: "OFF" });
    await setParticularCopago(0);
  });

  test("[CF4-E4] cobro obligatorio: rechazado → «Te quedan N min» + «Intentar de nuevo» → el mismo cobro aprobado → /ok confirma", async ({ page }) => {
    const main = readFixture();
    await page.goto(`/c/${main.slug}/booking`);
    await expect(page.getByRole("heading", { level: 1, name: "Reservá tu turno" })).toBeVisible();
    await page.getByRole("button", { name: /Consulta/ }).click();
    await page.getByRole("button", { name: "Continuar" }).click();
    const slot = page.locator("button[data-slot-iso]").first();
    await expect(slot).toBeVisible({ timeout: 20_000 });
    await slot.click();
    await page.getByRole("button", { name: "Continuar" }).click();
    const dni = `E2E${Date.now().toString().slice(-7)}`;
    await page.locator("#booking-firstName").fill("Lucía");
    await page.locator("#booking-lastName").fill("Pasarela E2E");
    await page.locator("#booking-email").fill(`pasarela.${dni.toLowerCase()}@example.com`);
    await page.locator("#booking-phone").fill("1155550188");
    await page.locator("#booking-documentId").fill(dni);
    // PP0-e (UI-TRN-BR): la fecha de nacimiento es opcional y quedó plegada en «Más datos»: se abre antes de cargarla.
    await page.locator("summary", { hasText: "Más datos" }).click();
    await page.locator("#booking-dateOfBirth").fill("1990-05-20");
    if (await page.locator("#booking-title").count()) await page.locator("#booking-title").fill("Cervicalgia");
    else await page.locator("#booking-notes").fill("Control");

    await expect(page.getByText(/Para confirmar el turno se paga con Mercado Pago: \$\s*50/)).toBeVisible();
    await page.getByRole("button", { name: "Pagar y reservar" }).click();

    // 1.er intento: rechazado → `/failed` con la cuenta regresiva y el reintento.
    await page.waitForURL(/\/api\/mp\/fake\/checkout\//);
    const checkoutUrl = page.url();
    await simulateOnFakeCheckout(page, "Simular pago rechazado");
    await page.waitForURL(/\/booking\/[^/]+\/failed/);
    const bookingId = new URL(page.url()).pathname.split("/")[2];
    await expect(page.getByText(/^Te quedan (1[0-5]|[1-9]) min para pagar$/)).toBeVisible();
    await expect(page.getByText("Tu horario sigue reservado mientras te quede tiempo para pagar.")).toBeVisible();
    const retry = page.getByRole("button", { name: /Intentar de nuevo/ });
    await expect(retry).toBeVisible();
    await expect(page.getByRole("link", { name: /Elegir otro horario/ })).toHaveCount(0);

    const db = ownerClient();
    try {
      const held = await db.booking.findUniqueOrThrow({ where: { id: bookingId }, select: { status: true, idempotencyKey: true } });
      expect(held.status).toBe("PENDING");
      expect(held.idempotencyKey ?? "").toMatch(/^pub:/);
      // Mientras retiene el horario, el estado público SÍ responde (es una reserva del turnero).
      const st = await page.request.get(`/api/booking/${bookingId}/status`);
      expect(st.status()).toBe(200);

      // 2.º intento: el MISMO checkout (mismo cobro, misma reserva) → aprobado → `/ok` confirma consultando el pago.
      await retry.click();
      await page.waitForURL(/\/api\/mp\/fake\/checkout\//);
      expect(page.url()).toBe(checkoutUrl);
      await simulateOnFakeCheckout(page, "Simular pago aprobado");
      await page.waitForURL(new RegExp(`/booking/${bookingId}/ok`));
      await expect(page.getByRole("heading", { level: 1, name: "¡Turno confirmado!" })).toBeVisible();

      const b = await db.booking.findUniqueOrThrow({ where: { id: bookingId }, select: { status: true, paymentStatus: true, isOverbooked: true } });
      expect(b).toEqual({ status: "CONFIRMED", paymentStatus: "PAID", isOverbooked: false });
      const charges = await db.onlineCharge.findMany({ where: { bookingId }, select: { status: true, amountCents: true } });
      expect(charges).toEqual([{ status: "PAID", amountCents: 5000 }]);
    } finally {
      await db.$disconnect();
    }
  });
});
