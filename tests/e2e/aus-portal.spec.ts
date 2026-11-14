import { expect, test, type Page } from "@playwright/test";
import { BOOKING_FEE_COPY } from "../../lib/booking-fees-types";
import { lateCancelWhatsAppMessage } from "../../lib/booking-fee-message-logic";
import { SELF_SERVICE_COPY } from "../../lib/portal-self-service-copy";
import { simulateOnFakeCheckout } from "./support/mp";
import { e2eManageLink } from "./support/pp-rsc";
import {
  addAusBooking,
  addAusPatient,
  anonPage,
  arAt,
  arDay,
  arsRe,
  connectSellerViaUi,
  createAusTenant,
  createPortalUser,
  deleteAusTenant,
  hoursFromNow,
  openDrawer,
  portalLogin,
  setAbsenceFeeRule,
  setDeposit,
  staffLogin,
  withDb,
  type AusTenant,
  type User,
} from "./support/aus";

/**
 * BC3 · AUS-E2E (W4) · la regla del portal (C-AUS4) a 390 (el portal es mobile primero), contra el MP FALSO:
 *
 *   [AUS-E2E2] el paciente paga la seña (30 %) con el MP falso desde Pagos; el día del turno, a menos de 24 h, el detalle
 *              ofrece «Cancelar igual» → hoja «¿Cancelar igual?» con la pérdida del server (seña retenida + diferencia)
 *              → confirmar → «Cancelaste el turno. Le avisamos al consultorio.» → el cargo LATE_CANCEL se crea solo
 *              (multa $ 5.000, $ 3.000 de la seña aplicados, $ 2.000 por cobrar) → Pagos › «Cargos» con «Pagar» →
 *              el staff lo ve en el drawer del turno cancelado; la Caja no suma plata nueva por lo que cubrió la seña.
 *   [AUS-E2E3] tarde SIN seña ni multa: sin botón de cancelar ni hoja; «Escribile al consultorio» con el mensaje,
 *              «Copiar mensaje», el WhatsApp (`wa.me/…?text=` con el mensaje) y el teléfono; UN solo WhatsApp en la
 *              página; lo mismo por el link de gestión del invitado (`/booking/[id]/gestionar`).
 *
 * Consultorio propio por test (plazo para cancelar 24 h, WhatsApp y teléfono). Los tests llevan `@390`: corren solo en
 * el proyecto `mobile-390`; el staff mira en un contexto propio a 1366.
 */
test.describe.configure({ mode: "serial" });

const FEE = 500_000; // $ 5.000
const COPAGO = 1_000_000; // $ 10.000
const DEPOSIT_BPS = 3_000; // 30 %

const detailPath = (fx: AusTenant, bookingId: string) => `/portal/c/${encodeURIComponent(fx.slug)}/turnos/${bookingId}`;

/** El bloque «Escribile al consultorio» (modo `whatsapp`) en la página que esté abierta. */
async function expectLateContact(page: Page, at: Date): Promise<void> {
  const message = lateCancelWhatsAppMessage(at);
  const block = page.locator("[data-late-contact]");
  await expect(block).toBeVisible();
  await expect(block.getByRole("heading", { name: SELF_SERVICE_COPY.lateContact.title })).toBeVisible();
  await expect(block).toContainText(message);
  await expect(block.getByRole("button", { name: SELF_SERVICE_COPY.lateContact.copyMessage })).toBeVisible();
  const chat = block.locator("[data-late-contact-chat]");
  await expect(chat).toHaveAttribute("href", /^https:\/\/wa\.me\/\d+\?text=/);
  const href = new URL((await chat.getAttribute("href"))!);
  expect(href.searchParams.get("text")).toBe(message);
  await expect(block.locator("[data-late-contact-phone]")).toHaveAttribute("href", /^tel:/);
  // Sin botón de cancelar ni hoja (C-AUS4): el modo `whatsapp` no escribe nada.
  await expect(page.getByRole("button", { name: SELF_SERVICE_COPY.actions.cancel })).toHaveCount(0);
  await expect(page.locator("[data-cancel-forfeit]")).toHaveCount(0);
  await expect(page.locator("[data-confirm-cancel]")).toHaveCount(0);
  // UN solo WhatsApp en la página (`showClinicContact`, [AUS-UP2b]).
  await expect(page.locator('a[href^="https://wa.me/"]')).toHaveCount(1);
  // PHI: el mensaje no nombra servicio ni profesional (solo día y hora).
  expect(message).toMatch(/^Hola, necesito cancelar mi turno del /);
}

test("[AUS-E2E3] tarde sin seña ni multa: «Escribile al consultorio» con WhatsApp armado y teléfono, sin botón (portal e invitado) @390", async ({ browser }) => {
  test.setTimeout(180_000);
  let fx: AusTenant | null = null;
  let user: User | null = null;
  try {
    fx = await withDb((db) => createAusTenant(db, "WhatsApp"));
    const f = fx;
    const at = hoursFromNow(3);
    const { bookingId, guestBookingId, guestPatientId } = await withDb(async (db) => {
      user = await createPortalUser(db, "Rosa", "Tarde AUS");
      const p = await addAusPatient(db, f, { firstName: "Rosa", lastName: "Tarde AUS", userId: user.id, email: user.email });
      const g = await db.patient.create({
        data: { tenantId: f.tenantId, firstName: "Lía", lastName: "Invitada AUS", phone: "1155554444", documentId: `DNI-AUS-G-${Date.now()}`, selfCreatedAt: new Date() },
        select: { id: true },
      });
      return {
        bookingId: await addAusBooking(db, f, { patientId: p.id, at }),
        guestBookingId: await addAusBooking(db, f, { patientId: g.id, at, key: `pub:e2e-aus-guest-${g.id}` }),
        guestPatientId: g.id,
      };
    });

    // ── Paciente con cuenta ──
    const portal = await portalLogin(browser, user!);
    try {
      await portal.page.goto(detailPath(f, bookingId));
      await expect(portal.page.locator("[data-booking-detail]")).toBeVisible();
      await expectLateContact(portal.page, at);
    } finally {
      await portal.ctx.close();
    }

    // ── Invitado por el link de gestión ──
    const guest = await anonPage(browser);
    try {
      await guest.page.goto(e2eManageLink({ bookingId: guestBookingId, patientId: guestPatientId, tenantId: f.tenantId, scheduledFor: at }));
      await expect(guest.page).toHaveURL(new RegExp(`/booking/${guestBookingId}/gestionar$`));
      await expectLateContact(guest.page, at);
    } finally {
      await guest.ctx.close();
    }

    // Nada se escribió (ni cancelación ni cargo).
    const rows = await withDb((db) =>
      db.booking.findMany({ where: { id: { in: [bookingId, guestBookingId] } }, select: { status: true, fees: { select: { id: true } } } })
    );
    expect(rows.map((r) => [r.status, r.fees.length])).toEqual([
      ["CONFIRMED", 0],
      ["CONFIRMED", 0],
    ]);
  } finally {
    await withDb((db) => deleteAusTenant(db, fx, [user]));
  }
});

test("[AUS-E2E2] el paciente cancela tarde con seña y con multa: «Cancelar igual», pérdida explícita y cargo automático @390", async ({ browser }) => {
  test.setTimeout(240_000);
  let fx: AusTenant | null = null;
  let user: User | null = null;
  try {
    fx = await withDb((db) => createAusTenant(db, "Tardia"));
    const f = fx;
    const { patientId, bookingId } = await withDb(async (db) => {
      await setDeposit(db, f, { mode: "OPTIONAL", percentBps: DEPOSIT_BPS });
      await setAbsenceFeeRule(db, f, { fixedCents: FEE, onNoShow: true, onLateCancel: true, chargeViaMp: true });
      user = await createPortalUser(db, "Inés", "Seña AUS");
      const p = await addAusPatient(db, f, { firstName: "Inés", lastName: "Seña AUS", userId: user.id, email: user.email });
      return { patientId: p.id, bookingId: await addAusBooking(db, f, { patientId: p.id, at: arAt(arDay(3), 10), copagoCents: COPAGO }) };
    });

    const staff = await staffLogin(browser, f.owner);
    try {
      await connectSellerViaUi(staff.page, f);
    } finally {
      await staff.ctx.close();
    }

    const portal = await portalLogin(browser, user!);
    const pagos = `/portal/c/${encodeURIComponent(f.slug)}/pagos`;
    try {
      // ── La seña con el MP falso (Pagos › «Para pagar» › «Pagar la seña») ──
      await portal.page.goto(pagos);
      const payable = portal.page.locator(`[data-payable="${bookingId}"]`);
      await expect(payable).toBeVisible();
      await payable.getByRole("button", { name: /^Pagar el turno del/ }).click();
      const sheet = portal.page.getByRole("dialog", { name: "Pagar el turno" });
      await expect(sheet).toBeVisible();
      await sheet.locator(`[data-pay-choice="turno:${bookingId}:DEPOSIT"]`).click();
      await sheet.getByRole("button", { name: "Ir a Mercado Pago" }).click();
      await simulateOnFakeCheckout(portal.page, "Simular pago aprobado");
      await portal.page.waitForURL(/\/pagar\/[^/?]+/);
      await expect(portal.page.getByRole("heading", { level: 1, name: "¡Pago recibido!" })).toBeVisible({ timeout: 30_000 });
      const deposit = await withDb((db) =>
        db.onlineCharge.findFirstOrThrow({ where: { tenantId: f.tenantId, bookingId, kind: "DEPOSIT" }, select: { id: true, status: true, amountCents: true } })
      );
      expect(deposit.status).toBe("PAID");
      const SENA = deposit.amountCents;
      expect(SENA).toBe((COPAGO * DEPOSIT_BPS) / 10_000);
      const OWED = FEE - SENA;

      // Llega el día: el turno queda a 3 h (dentro del plazo de 24 h). Se corre el horario en la base (como el paso del
      // tiempo): la reprogramación por el portal dejaría su propio rastro (A1, «reprogramado tarde»).
      const at = hoursFromNow(3);
      await withDb((db) => db.booking.update({ where: { id: bookingId }, data: { scheduledFor: at } }));

      // ── Detalle: «Cancelar igual» → hoja con la pérdida del server ──
      await portal.page.goto(detailPath(f, bookingId));
      await expect(portal.page.locator("[data-booking-detail]")).toBeVisible();
      await expect(portal.page.locator("[data-late-contact]")).toHaveCount(0);
      const forfeitBtn = portal.page.locator("[data-cancel-forfeit]");
      await expect(forfeitBtn).toHaveText(BOOKING_FEE_COPY.cancelAnyway);
      await forfeitBtn.click();
      const forfeit = portal.page.getByRole("dialog", { name: SELF_SERVICE_COPY.forfeitSheet.title });
      await expect(forfeit).toBeVisible();
      for (const line of BOOKING_FEE_COPY.patientPenaltyLines({ forfeitCents: SENA, feeOwedCents: OWED })) {
        await expect(forfeit).toContainText(line);
      }
      await expect(forfeit).toContainText(SELF_SERVICE_COPY.forfeitSheet.lead);
      await expect(forfeit.getByRole("button", { name: SELF_SERVICE_COPY.forfeitSheet.dismiss })).toBeVisible();
      await forfeit.locator("[data-confirm-cancel]").click();
      // ZB-4 (ZF2): dice que quedó un cargo y lleva a Pagos.
      // «Cancelaste el turno…» lo dice el bloque del cancelado; la isla suma lo que quedó y sigue a la vista.
      await expect(portal.page.getByText(SELF_SERVICE_COPY.cancelled.noMoney).first()).toBeVisible({ timeout: 20_000 });
      const done = portal.page.locator("[data-cancel-outcome]");
      await expect(done).toContainText(/Te quedó un cargo de\s*\$\s*2\.000: lo podés pagar en Pagos\./);
      await expect(portal.page.locator("[data-cancelled-pay]")).toHaveAttribute("href", /\/pagos$/);

      // Efecto: cancelado por el paciente, SIN reintegro (la seña queda retenida), cargo LATE_CANCEL automático.
      const after = await withDb((db) =>
        db.booking.findUniqueOrThrow({
          where: { id: bookingId },
          select: { status: true, cancelSource: true, cancelledAt: true, fees: { select: { kind: true, status: true, amountCents: true, depositAppliedCents: true, origin: true } } },
        })
      );
      expect(after.status).toBe("CANCELLED");
      expect(after.cancelSource).toBe("PATIENT_PORTAL");
      expect(after.cancelledAt).not.toBeNull();
      expect(after.fees).toEqual([{ kind: "LATE_CANCEL", status: "PENDING", amountCents: FEE, depositAppliedCents: SENA, origin: "PATIENT_PORTAL" }]);
      const depositAfter = await withDb((db) => db.onlineCharge.findUniqueOrThrow({ where: { id: deposit.id }, select: { status: true } }));
      expect(depositAfter.status).toBe("PAID");

      // ── Pagos › «Cargos»: lo que falta, con «Pagar» (el link del cargo sale con MP prendido y la regla con link) ──
      await portal.page.goto(pagos);
      const fees = portal.page.locator("[data-fees]");
      await expect(fees).toBeVisible();
      const feeRow = fees.locator("[data-fee]").first();
      await expect(feeRow).toContainText(arsRe(OWED));
      await expect(feeRow.getByRole("button", { name: /^Pagar/ })).toBeVisible();
    } finally {
      await portal.ctx.close();
    }

    // ── Staff: el drawer del turno cancelado trae el cargo; la Caja no suma plata nueva por la parte de la seña ──
    const s2 = await staffLogin(browser, f.owner);
    try {
      const b = await withDb((db) => db.booking.findUniqueOrThrow({ where: { id: bookingId }, select: { scheduledFor: true } }));
      const lastName = (await withDb((db) => db.patient.findUniqueOrThrow({ where: { id: patientId }, select: { lastName: true } }))).lastName;
      const drawer = await openDrawer(s2.page, b.scheduledFor, lastName);
      const row = drawer.locator('[data-fee-section] [data-fee-status="PENDING"]');
      await expect(row).toBeVisible();
      await expect(row).toContainText(`${BOOKING_FEE_COPY.kindLabel.LATE_CANCEL} ·`);
      await expect(row).toContainText(/Se descontó la seña de\s*\$\s*3\.000/);
      await expect(row).toContainText(/Falta cobrar\s*\$\s*2\.000/);

      await s2.page.goto("/caja");
      await expect(s2.page.getByRole("heading", { level: 1, name: "Caja" })).toBeVisible();
      // Solo la seña cobrada hoy por Mercado Pago ($ 3.000): el cargo no suma nada por lo que ya cubrió la seña (C-AUS5).
      await expect(s2.page.locator('tbody td[data-label="Online"]').first()).toHaveText(arsRe(300_000));
    } finally {
      await s2.ctx.close();
    }
  } finally {
    await withDb((db) => deleteAusTenant(db, fx, [user]));
  }
});
