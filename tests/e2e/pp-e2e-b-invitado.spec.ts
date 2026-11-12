import { expect, test, type Page } from "@playwright/test";
import { uniqueSuffix } from "../helpers/tenant-factory";
import { createCfTenant, deleteCfTenant, type CfTenant } from "./support/cf";
import { loginAs } from "./support/plans";
import { simulateOnFakeCheckout } from "./support/mp";
import { e2eManageLink } from "./support/pp-rsc";
import { connectSellerViaUi, e2eIp, phoneContext, readPortalCode, withDb } from "./support/pp-e2e-b";

/**
 * [PP-E2E-b1] La plata del portal de punta a punta, como invitado y después con cuenta (plan §33 §11.4, C-PP3, C-PP4,
 * C-PP-M1, C-PP-M2, C-PP-M3), contra el server de la suite (GoTrue falso, Mercado Pago FALSO del mismo proceso, Docker
 * local; nada contra prod, nada de seeds):
 *
 *   turnero SIN cuenta («Reservar y pagar en el consultorio») → «Guardá este link» (el mismo link del mail) → gestión
 *   del invitado → «Cambiar día y horario» (misma fila; el link viejo muere) → el invitado paga la seña (MP falso) →
 *   «Crear mi cuenta» → código (6 a 8 números) → reclamo de la ficha con `ks_claim` → incorporación → en el portal, «Pagar
 *   lo que falta» (MP falso) → «Cancelar turno» en plazo → reintegro automático de los DOS cobros.
 *
 * Cada paso afirma el efecto en la base además de la pantalla: la fila del turno (mismo id, horario, estado), los
 * `OnlineCharge` (clave `portal:`, creador, concepto sin servicio, estado), el vínculo de la ficha y el reintegro
 * (`REFUNDED` con la clave `kinesoft-refund-<cobro>`, la misma que «Reintegrar» del staff).
 *
 * Corre SOLO con el server en modo código: el ingreso con link no tiene código que leer. Como `pp-ui-auth.spec.ts`
 * (fila 156 de PP): Playwright en Node 20 y el server en Node ≥ 22 (supabase-js del canje):
 *   PATH=<node22>/bin:$PATH E2E_PORTAL_AUTH_MODE=otp dotenv -e .env.local -- <node20> node_modules/playwright/cli.js \
 *     test tests/e2e/pp-e2e-b-invitado.spec.ts
 *
 * Datos: consultorio PROPIO (`support/cf.ts`, Clínica · Kinesiología) con su vendedor del simulador, política OPTIONAL
 * con seña fija de $ 3.000, «Particular» en $ 10.000 y plazos de autogestión (cancelar 2 h, reprogramar 60'). Se borra
 * al final (y lo barre `sweepOrphanTestTenants` si la corrida se corta).
 */
const OTP = process.env.E2E_PORTAL_AUTH_MODE === "otp";
const CLINIC = "Kine Invitado Plata E2E";
const SENA = 300_000; // $ 3.000
const COPAGO = 1_000_000; // $ 10.000

test.describe.configure({ mode: "serial" });

test.describe("PP-E2E-b · invitado → cuenta → plata", () => {
  test.skip(!OTP, "Solo con E2E_PORTAL_AUTH_MODE=otp (el server de la suite entra con link).");

  let fx: CfTenant | null = null;
  const email = `pp-e2e-b-${uniqueSuffix()}@test.local`.toLowerCase();

  test.beforeAll(async () => {
    await withDb(async (db) => {
      fx = await createCfTenant(db, { saasPlan: "CLINICA", vertical: "KINESIOLOGY" });
      await db.tenant.update({
        where: { id: fx.tenantId },
        data: { name: CLINIC, portalCancelMinMinutes: 120, portalRescheduleMinMinutes: 60, whatsapp: "+5491122223333", phone: "011 4444-5555" },
      });
      await db.service.update({ where: { id: fx.serviceA.id }, data: { priceCents: COPAGO } });
      // Con el «Particular» de fábrica ($ 0) la precedencia de la agenda resuelve copago $ 0 y no hay nada que pagar.
      await db.insurer.updateMany({ where: { tenantId: fx.tenantId, isParticular: true }, data: { copagoCents: COPAGO } });
      await db.bookingPaymentPolicy.upsert({
        where: { tenantId: fx.tenantId },
        create: { tenantId: fx.tenantId, mode: "OPTIONAL", chargeKind: "FIXED", fixedCents: SENA, useClinicAccount: false, updatedByUserId: fx.owner.id },
        update: { mode: "OPTIONAL", chargeKind: "FIXED", fixedCents: SENA, useClinicAccount: false },
      });
    });
  });

  test.afterAll(async () => {
    await withDb(async (db) => {
      const users = await db.userProfile.findMany({ where: { email }, select: { id: true } });
      // La ficha queda vinculada a la cuenta nueva: se desvincula antes de borrar el consultorio (FK a UserProfile).
      if (fx) await db.patient.updateMany({ where: { tenantId: fx.tenantId }, data: { userId: null } });
      await deleteCfTenant(db, fx);
      const ids = users.map((u) => u.id);
      if (ids.length) {
        await db.patientUserProfile.deleteMany({ where: { userId: { in: ids } } }).catch(() => {});
        await db.userProfile.deleteMany({ where: { id: { in: ids } } }).catch(() => {});
      }
    });
  });

  test("[PP-E2E-b1] turnero sin cuenta → gestionar → reprogramar → seña → cuenta con código y reclamo → pagar el resto → cancelar con reintegro @390", async ({ browser }) => {
    test.setTimeout(300_000);
    const f = fx!;

    // ── Staff: conecta su Mercado Pago (simulador) ───────────────────────────────────────────────────────────────
    const staff = await loginAs(browser, f.owner);
    try {
      await connectSellerViaUi(staff.page, f);
    } finally {
      await staff.ctx.close();
    }

    const { ctx, page } = await phoneContext(browser, e2eIp(31));
    try {
      // ── 1. Turnero sin cuenta: «Reservar y pagar en el consultorio» ────────────────────────────────────────────
      await page.goto(`/c/${f.slug}/booking`);
      await expect(page.getByRole("heading", { level: 1, name: "Reservá tu turno" })).toBeVisible();
      await page.getByRole("button", { name: new RegExp(f.serviceA.name) }).click();
      await page.getByRole("button", { name: "Continuar" }).click();
      // El ÚLTIMO horario visible (lejos del plazo de cancelar) y no el primero de un día: así el «Cambiar día y
      // horario» de abajo (primer horario del último día) cae siempre en otro instante.
      const slots = page.locator("button[data-slot-iso]");
      await expect(slots.first()).toBeVisible({ timeout: 20_000 });
      const pickedIso = (await slots.last().getAttribute("data-slot-iso"))!;
      await slots.last().click();
      await page.getByRole("button", { name: "Continuar" }).click();
      const dni = `E2E${Date.now().toString().slice(-7)}`;
      await page.locator("#booking-firstName").fill("Lucía");
      await page.locator("#booking-lastName").fill("Invitada Plata");
      await page.locator("#booking-email").fill(email);
      await page.locator("#booking-phone").fill("1155554444");
      await page.locator("#booking-documentId").fill(dni);
      if (await page.locator("#booking-title").count()) await page.locator("#booking-title").fill("Lumbalgia");
      else await page.locator("#booking-notes").fill("Control");
      await page.getByRole("radio", { name: /Reservar y pagar en el consultorio/ }).check();
      await page.getByRole("button", { name: "Confirmar turno" }).click();
      await page.waitForURL(/\/booking\/[^/]+\/ok/);
      await expect(page.getByRole("heading", { level: 1, name: "¡Turno reservado!" })).toBeVisible();

      const booked = await withDb((db) =>
        db.booking.findFirstOrThrow({
          where: { tenantId: f.tenantId, patient: { email } },
          select: {
            id: true,
            scheduledFor: true,
            status: true,
            idempotencyKey: true,
            copagoCents: true,
            patient: { select: { id: true, userId: true, selfCreatedAt: true } },
          },
        })
      );
      const bookingId = booked.id;
      const patientId = booked.patient!.id;
      expect(booked.scheduledFor.toISOString()).toBe(new Date(pickedIso).toISOString());
      expect(booked.status).toBe("CONFIRMED");
      expect(booked.idempotencyKey.startsWith("pub:")).toBe(true);
      // El turnero deja `copagoCents` NULL (precedencia de la agenda al cobrar, `lib/copago.ts`): el monto lo resuelve
      // el server en cada cobro (`resolveLinkCopagoInTx`). Lo que se fija es que reprogramar no lo toca.
      expect(booked.patient!.userId).toBeNull();
      expect(booked.patient!.selfCreatedAt).not.toBeNull();
      expect(await withDb((db) => db.onlineCharge.count({ where: { tenantId: f.tenantId, bookingId } }))).toBe(0);
      // C-PP3: el submit dejó la prueba de reclamo (creó la ficha).
      expect((await ctx.cookies()).some((c) => c.name === "ks_claim")).toBe(true);

      // «Guardá este link» = el link del mail (misma firma; `EMAIL_TRANSPORT=log` no guarda el cuerpo del mail).
      const mailLink = e2eManageLink({ bookingId, patientId, tenantId: f.tenantId, scheduledFor: booked.scheduledFor });
      const save = page.locator("[data-manage-link]");
      await expect(save).toBeVisible();
      const manage = save.getByRole("link", { name: /Gestionar turno/ });
      expect(await manage.getAttribute("href")).toBe(mailLink);

      // ── 2. Gestión del invitado (canje → cookie → «Tu turno»), sin datos de la ficha ─────────────────────────────
      await manage.click();
      await expect(page).toHaveURL(new RegExp(`/booking/${bookingId}/gestionar$`));
      await expect(page.locator('[data-guest-booking="CONFIRMED"]')).toBeVisible();
      await expect(page.getByText(CLINIC).first()).toBeVisible();
      const guestBody = await page.locator("body").innerText();
      for (const phi of ["1155554444", dni, "Invitada Plata"]) expect(guestBody).not.toContain(phi);

      // ── 3. «Cambiar día y horario» (C-PP-M3: misma fila, solo el horario) ─────────────────────────────────────────
      await page.getByRole("link", { name: "Cambiar día y horario" }).click();
      await expect(page.locator('[data-reschedule-step="pick"]')).toBeVisible();
      await page.getByRole("group", { name: "Días" }).getByRole("button", { disabled: false }).last().click();
      await page.getByRole("group", { name: "Elegí un horario" }).getByRole("button").first().click();
      await page.getByRole("button", { name: "Continuar" }).click();
      await page.getByRole("button", { name: "Confirmar cambio" }).click();
      await expect(page.getByRole("heading", { name: "Listo, cambiamos tu turno" })).toBeVisible();
      const moved = await withDb((db) =>
        db.booking.findUniqueOrThrow({
          where: { id: bookingId },
          select: { scheduledFor: true, status: true, copagoCents: true, practitionerId: true, serviceId: true, patientId: true },
        })
      );
      expect(moved.status).toBe("CONFIRMED");
      expect(moved.scheduledFor.getTime()).not.toBe(booked.scheduledFor.getTime());
      expect(moved).toMatchObject({ copagoCents: booked.copagoCents, practitionerId: f.practitionerId, serviceId: f.serviceA.id, patientId });
      expect(await withDb((db) => db.booking.count({ where: { tenantId: f.tenantId, patientId } }))).toBe(1);
      expect(
        await withDb((db) => db.auditEvent.count({ where: { tenantId: f.tenantId, entityId: bookingId, action: "booking.portal.reschedule" } }))
      ).toBe(1);
      // El link del mail VIEJO murió (C-PP4: `s` = el horario anterior). En otro contexto: no pisa la cookie de este.
      const other = await phoneContext(browser, e2eIp(31));
      try {
        await other.page.goto(mailLink);
        await expect(other.page.locator("[data-guest-expired]")).toBeVisible();
      } finally {
        await other.ctx.close();
      }

      // ── 4. El invitado paga la seña (C-PP-M1) ────────────────────────────────────────────────────────────────────
      await page.getByRole("link", { name: "Volver a tu turno" }).click();
      await expect(page.locator('[data-guest-booking="CONFIRMED"]')).toBeVisible();
      await payFromSheet(page, "DEPOSIT", "Pagar la seña");
      const deposit = await withDb((db) =>
        db.onlineCharge.findFirstOrThrow({
          where: { tenantId: f.tenantId, bookingId, kind: "DEPOSIT" },
          select: { id: true, status: true, origin: true, amountCents: true, idempotencyKey: true, createdByUserId: true, concept: true, mpPaymentId: true },
        })
      );
      expect(deposit).toMatchObject({ status: "PAID", origin: "LINK", amountCents: SENA, createdByUserId: "portal-guest" });
      expect(deposit.idempotencyKey).toMatch(new RegExp(`^portal:${bookingId}:DEPOSIT:`));
      // C-PP6: el concepto dice fecha y hora, nunca el servicio.
      expect(deposit.concept).toMatch(/^Seña del turno del /);
      expect(deposit.concept).not.toContain(f.serviceA.name);
      expect(deposit.mpPaymentId).toBeTruthy();

      // ── 5. «Crear mi cuenta» → código → reclamo (C-PP3) → incorporación ─────────────────────────────────────────
      await page.goto(`/booking/${bookingId}/gestionar`);
      await page.locator("[data-account-cta]").getByRole("link").click();
      await page.waitForURL((u) => u.pathname === "/portal");
      await page.getByLabel("Tu email").fill(email);
      await page.getByRole("button", { name: "Ingresar con código" }).click();
      await expect(page.getByRole("heading", { name: "Revisá tu email" })).toBeVisible();
      const code = await readPortalCode(page, email);
      await page.getByLabel("Código").fill(code);
      await expect(page.getByRole("heading", { name: "Revisá tu email" })).toHaveCount(0, { timeout: 20_000 });
      if (!new URL(page.url()).pathname.startsWith("/portal/incorporacion")) await page.goto("/portal/incorporacion");
      await expect(page.getByRole("heading", { name: "Completá tus datos" })).toBeVisible();
      await page.getByLabel("Nombre").fill("Lucía");
      await page.getByLabel("Apellido").fill("Invitada Plata");
      await page.getByLabel("DNI").fill("34.567.890");
      await page.getByLabel("Celular").fill("11 5555-4444");
      await page.getByRole("checkbox").check();
      await page.getByRole("button", { name: "Crear mi cuenta" }).click();
      await page.waitForURL(/\/portal\/bienvenida/);

      const account = await withDb((db) => db.userProfile.findFirstOrThrow({ where: { email }, select: { id: true } }));
      const claimed = await withDb((db) =>
        db.patient.findUniqueOrThrow({ where: { id: patientId }, select: { userId: true, tenantId: true } })
      );
      expect(claimed).toEqual({ userId: account.id, tenantId: f.tenantId });
      // Vínculo directo (no un pedido al consultorio) y la prueba se consumió.
      expect(await withDb((db) => db.portalLinkRequest.count({ where: { tenantId: f.tenantId, patientId } }))).toBe(0);
      expect((await ctx.cookies()).some((c) => c.name === "ks_claim" && c.value !== "")).toBe(false);

      // ── 6. En el portal: «Pagar lo que falta» (C-PP-M1, REST) ───────────────────────────────────────────────────
      const detail = `/portal/c/${encodeURIComponent(f.slug)}/turnos/${bookingId}`;
      await page.goto(detail);
      await expect(page.locator("[data-booking-detail]")).toBeVisible();
      await expect(page.locator('button[data-pay="REST"]')).toContainText(/\$\s*7\.000/);
      await payFromSheet(page, "REST", "Pagar lo que falta");
      const rest = await withDb((db) =>
        db.onlineCharge.findFirstOrThrow({
          where: { tenantId: f.tenantId, bookingId, NOT: { id: deposit.id } },
          select: { id: true, status: true, origin: true, kind: true, amountCents: true, idempotencyKey: true, createdByUserId: true, concept: true },
        })
      );
      expect(rest).toMatchObject({ status: "PAID", origin: "LINK", amountCents: COPAGO - SENA, createdByUserId: account.id });
      expect(rest.idempotencyKey).toMatch(new RegExp(`^portal:${bookingId}:REST:`));
      expect(rest.concept).not.toContain(f.serviceA.name);
      expect((await withDb((db) => db.booking.findUniqueOrThrow({ where: { id: bookingId }, select: { paymentStatus: true } }))).paymentStatus).toBe("PAID");

      // ── 7. «Cancelar turno» en plazo → reintegro automático de los dos cobros (C-PP-M2) ─────────────────────────
      await page.goto(detail);
      await page.getByRole("button", { name: "Cancelar turno" }).click();
      const sheet = page.getByRole("dialog", { name: "¿Cancelar tu turno?" });
      await expect(sheet).toBeVisible();
      // El monto que la hoja muestra es el que se reintegra (R5): seña + resto.
      await expect(sheet.getByText(/Te devolvemos .* de \$\s*10\.000 por Mercado Pago/)).toBeVisible();
      await sheet.getByRole("button", { name: "Sí, cancelar turno" }).click();
      // El detalle se revalida con el turno cancelado: la tarjeta del reintegro reemplaza a las acciones (la isla que
      // tenía el aviso «Ya pedimos el reintegro» se desmonta; hallazgo W5-EB-1).
      await expect(page.locator('[data-booking-detail="CANCELLED"]')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByRole("region", { name: /Reintegro/ })).toContainText(/\$\s*10\.000/);

      expect((await withDb((db) => db.booking.findUniqueOrThrow({ where: { id: bookingId }, select: { status: true } }))).status).toBe("CANCELLED");
      expect(
        await withDb((db) => db.auditEvent.count({ where: { tenantId: f.tenantId, entityId: bookingId, action: "booking.portal.cancel" } }))
      ).toBe(1);
      await expect
        .poll(
          () =>
            withDb((db) =>
              db.onlineCharge.findMany({ where: { tenantId: f.tenantId, bookingId }, select: { status: true }, orderBy: { createdAt: "asc" } })
            ).then((rows) => rows.map((r) => r.status)),
          { timeout: 30_000 }
        )
        .toEqual(["REFUNDED", "REFUNDED"]);
      const refunded = await withDb((db) =>
        db.onlineCharge.findMany({ where: { tenantId: f.tenantId, bookingId }, select: { id: true, refundedAt: true, rawPayload: true } })
      );
      for (const c of refunded) {
        expect(c.refundedAt).not.toBeNull();
        const r = (c.rawPayload as { refund?: { key?: string; via?: string } } | null)?.refund;
        // Misma clave que «Reintegrar» del staff: portal y staff a la vez = un reintegro.
        expect(r?.key).toBe(`kinesoft-refund-${c.id}`);
        expect(r?.via).toBe("portal");
      }
      // Con los dos cobros REFUNDED el paciente ve «Reintegro hecho» por el total.
      await page.reload();
      await expect(page.getByRole("region", { name: "Reintegro hecho" })).toContainText(/\$\s*10\.000/);
      // Nada de cobros nuevos ni links vivos colgando del turno cancelado.
      expect(await withDb((db) => db.onlineCharge.count({ where: { tenantId: f.tenantId, bookingId, status: { in: ["ACTIVE", "AUTHORIZED"] } } }))).toBe(0);
    } finally {
      await ctx.close();
    }
  });
});

/**
 * «Pagar …» del detalle (portal o invitado) → hoja → «Ir a Mercado Pago» → el simulador aprueba → `/pagar/<token>`
 * «¡Pago recibido!» (el webhook firmado ya entró por la ruta real).
 */
async function payFromSheet(page: Page, purpose: "DEPOSIT" | "REST", title: string): Promise<void> {
  await page.locator(`button[data-pay="${purpose}"]`).click();
  const sheet = page.getByRole("dialog", { name: title });
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: "Ir a Mercado Pago" }).click();
  await simulateOnFakeCheckout(page, "Simular pago aprobado");
  await page.waitForURL(/\/pagar\/[^/?]+/);
  await expect(page.getByRole("heading", { level: 1, name: "¡Pago recibido!" })).toBeVisible({ timeout: 30_000 });
}
