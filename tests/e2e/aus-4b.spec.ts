import { expect, test } from "@playwright/test";
import { INSURER_PAID_COPY } from "../../lib/booking-insurer-paid-logic";
import { COPAGO_PAYER_COPY } from "../../lib/booking-insurer-defer-logic";
import {
  addAusBooking,
  addAusPatient,
  arDay,
  arsRe,
  confirmDialog,
  createAusTenant,
  deleteAusTenant,
  earlierToday,
  openDrawer,
  staffLogin,
  withDb,
  type AusTenant,
} from "./support/aus";

/**
 * BC3 · AUS-E2E (W4) · [AUS-E2E6] 4B de F2 (C-4B, D-4B-3/4/6): la obra social pagó MENOS de lo esperado y la diferencia
 * vuelve al paciente.
 *
 * Datos: obra social con arancel $ 8.000 y copago $ 2.000; el turno de hoy (atendido) quedó «a cargo de la OS» (la marca
 * de 4B: copago $ 0 y `copagoInsurerCents` = $ 2.000, como lo deja «Lo paga la obra social» de F2). Lo esperado de la OS
 * es arancel + el copago que tomó (P4) = $ 10.000.
 *
 *   Reportes (d) aclara «Incluye $ 2.000 de copagos a cargo de la obra social» mientras la OS no pagó → drawer «Lo cubre
 *   la obra social» › «Confirmar pago de la obra social» → modal con $ 10.000 sugerido → $ 8.000 → «Cobrar la diferencia
 *   al paciente ($ 2.000)» tildado → confirmar → la fila del copago pasa a «Por cobrar» $ 2.000 → se cobra en Recepción
 *   → Caja: Obra social $ 8.000 + Copagos $ 2.000 → Facturación del paciente: «Desconfirmar» pregunta y borra el monto
 *   (D-4B-6) y «Confirmar» abre el mismo modal.
 *
 * Consultorio propio (plan Clínica: Recepción). Titular con `billing.manage`.
 */
test.describe.configure({ mode: "serial" });

const FEE = 800_000; // arancel $ 8.000
const COPAGO = 200_000; // copago $ 2.000 (lo tomó la OS)
const PAID = 800_000; // la OS pagó $ 8.000

test("[AUS-E2E6] 4B: la OS pagó menos → «Cobrar la diferencia al paciente» → Recepción cobra → Caja OS + copago; Desconfirmar borra el monto", async ({ browser }) => {
  test.setTimeout(240_000);
  let fx: AusTenant | null = null;
  try {
    fx = await withDb((db) => createAusTenant(db, "4B"));
    const f = fx;
    const at = earlierToday(90);
    const today = arDay(0);
    const { patient, bookingId } = await withDb(async (db) => {
      const ins = await db.insurer.create({
        data: { tenantId: f.tenantId, name: "OSDE AUS", copagoCents: COPAGO, fixedFeeCents: FEE },
        select: { id: true },
      });
      const p = await addAusPatient(db, f, { firstName: "Olga", lastName: "Obra Social AUS" });
      await db.coverage.create({ data: { patientId: p.id, insurer: "OSDE AUS", insurerId: ins.id } });
      const id = await addAusBooking(db, f, { patientId: p.id, at, status: "COMPLETED", copagoInsurer: { cents: COPAGO, byUserId: f.owner.id } });
      return { patient: p, bookingId: id };
    });
    const who = `${patient.firstName} ${patient.lastName}`;

    const s = await staffLogin(browser, f.owner);
    try {
      const page = s.page;

      // ── Reportes (d): lo pendiente de la OS incluye el copago que tomó ──
      await page.goto("/reportes");
      await expect(page.getByText(/Incluye\s*\$\s*2\.000 de copagos a cargo de la obra social\./).first()).toBeVisible();

      // ── Drawer › «Lo cubre la obra social» › «Confirmar pago de la obra social» ──
      const drawer = await openDrawer(page, at, patient.lastName);
      const covers = drawer.getByTestId("copago-insurer");
      await expect(covers).toContainText(COPAGO_PAYER_COPY.insurerCovers);
      await covers.getByTestId("copago-insurer-confirm").click();
      const modal = page.getByRole("dialog", { name: INSURER_PAID_COPY.title });
      await expect(modal).toBeVisible();
      const form = modal.getByTestId("insurer-confirm-form");
      const amount = form.getByLabel(INSURER_PAID_COPY.amountLabel);
      // Sugerido = arancel + copago que tomó la OS (P4).
      await expect(amount).toHaveValue(/10\.000/);
      // ZB-23 (ZF2): el total esperado adelante.
      await expect(form).toContainText(/Esperado\s*\$\s*10\.000: arancel\s*\$\s*8\.000 \+ copago que tomó la obra social\s*\$\s*2\.000\./);
      await amount.fill("8000");
      const diff = form.getByTestId("insurer-confirm-difference");
      await expect(diff).toHaveText(INSURER_PAID_COPY.collectDifference(COPAGO));
      await expect(diff.getByRole("checkbox")).toBeChecked();
      await form.getByRole("button", { name: INSURER_PAID_COPY.confirm }).click();
      await expect(page.getByText(INSURER_PAID_COPY.doneWithDifference(COPAGO))).toBeVisible();
      await expect(modal).toBeHidden();
      await expect
        .poll(() =>
          withDb((db) =>
            db.booking.findUniqueOrThrow({ where: { id: bookingId }, select: { insurerPaidCents: true, copagoCents: true, paymentStatus: true } })
          )
        )
        .toEqual({ insurerPaidCents: PAID, copagoCents: COPAGO, paymentStatus: "UNPAID" });
      const insurerPaidAt = (await withDb((db) => db.booking.findUniqueOrThrow({ where: { id: bookingId }, select: { insurerPaidAt: true } }))).insurerPaidAt;
      expect(insurerPaidAt).not.toBeNull();
      // La fila del copago vuelve a «Por cobrar» con la diferencia.
      const collectRow = drawer.getByTestId("copago-collect");
      await expect(collectRow).toContainText("Por cobrar");
      await expect(drawer).toContainText(arsRe(COPAGO));

      // ── Recepción: se cobra la diferencia con el «Cobrar» de siempre ──
      await page.goto(`/agenda?view=reception&date=${today}`);
      const row = page.locator(".rcp-d tr.rcp-row").filter({ hasText: patient.lastName });
      await expect(row).toHaveCount(1);
      await row.getByRole("button", { name: new RegExp(`^Cobrar .*: ${who}`) }).click();
      const pay = page.getByRole("dialog", { name: "Registrar cobro" });
      await expect(pay).toBeVisible();
      await expect(pay).toContainText(arsRe(COPAGO));
      await pay.getByRole("radio", { name: /Efectivo/ }).check();
      await pay.getByRole("button", { name: /^Marcar pagado/ }).click();
      await expect(pay).toBeHidden();
      await expect
        .poll(() => withDb((db) => db.booking.findUniqueOrThrow({ where: { id: bookingId }, select: { paymentStatus: true, copagoPaymentMethod: true } })))
        .toEqual({ paymentStatus: "PAID", copagoPaymentMethod: "CASH" });

      // ── Caja: OS $ 8.000 (lo que pagó, no el arancel) + copago $ 2.000 ──
      await page.goto("/caja");
      await expect(page.getByRole("heading", { level: 1, name: "Caja" })).toBeVisible();
      const proRow = page.locator("tbody tr").filter({ has: page.locator('td[data-label="Obra social"]') }).first();
      await expect(proRow.locator('td[data-label="Obra social"]')).toHaveText(arsRe(PAID));
      await expect(proRow.locator('td[data-label="Copagos"]')).toHaveText(arsRe(COPAGO));
      await expect(proRow.locator('td[data-label="Total"]')).toHaveText(arsRe(PAID + COPAGO));

      // ── Facturación del paciente: «Desconfirmar» pregunta y borra el monto; «Confirmar» abre el mismo modal ──
      await page.goto(`/pacientes/${patient.id}`);
      await page.getByRole("navigation", { name: "Secciones del perfil del paciente" }).getByRole("button", { name: /^Facturación/ }).click();
      const osCell = page.locator('[data-label="OS (prestadora)"]').first();
      await expect(osCell).toContainText(arsRe(PAID));
      await osCell.getByRole("button", { name: /Deshacer$/ }).click();
      const unconfirm = confirmDialog(page, "¿Desconfirmar el pago de la obra social?");
      await expect(unconfirm).toBeVisible();
      await expect(unconfirm).toContainText(arsRe(PAID));
      await unconfirm.getByRole("button", { name: "Desconfirmar" }).click();
      await expect
        .poll(() => withDb((db) => db.booking.findUniqueOrThrow({ where: { id: bookingId }, select: { insurerPaidAt: true, insurerPaidCents: true } })))
        .toEqual({ insurerPaidAt: null, insurerPaidCents: null });
      await osCell.getByRole("button", { name: "Confirmar" }).click();
      const again = page.getByRole("dialog", { name: INSURER_PAID_COPY.title });
      await expect(again).toBeVisible();
      await expect(again.getByTestId("insurer-confirm-form")).toBeVisible();
      await again.getByRole("button", { name: "Cancelar" }).click();
      await expect(again).toBeHidden();
    } finally {
      await s.ctx.close();
    }
  } finally {
    await withDb((db) => deleteAusTenant(db, fx));
  }
});
