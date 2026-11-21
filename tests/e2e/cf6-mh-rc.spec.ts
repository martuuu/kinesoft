import { expect, test, type Locator, type Page } from "@playwright/test";
import { arsRe } from "./support/aus";
import { cf6Page, createMhrcTenant, deleteMhrcTenant, MHRC_CENTS, MHRC_NAMES, withDb, type MhrcTenant } from "./support/cf6";
import { expectNoHorizontalScroll } from "./support/pp-e2e-a";
import { gotoConfigTab } from "./support/config-nav";

/**
 * [CF6-MHRC-E2E1..3] CF6a · MH + RC (W4) · anexo B §B.7 de `wip-20/cf6-design-psm.md`, de punta a punta contra el server
 * de la suite (GoTrue falso, Docker local; nada contra prod, nada de seeds) en un consultorio PROPIO (`support/cf6.ts`,
 * sobre `createAusTenant`: Clínica con Secretaria, portal y plazo de 24 h, más un Profesional):
 *
 *   - C-MH3 (historial de la multa): «Ver cambios» dentro de `AbsenceFeeEditor`, en Configuración › General. La lista no
 *     existe hasta tocar (chunk diferido, MH-U-D2), muestra las versiones con la VIGENTE arriba («Vigente», por
 *     `rulingId`), montos con `formatARS`, «Creado por / Cerrado por» con `tenant.sensitive`, y NO se edita (ningún
 *     control dentro de la lista). «Ocultar cambios» la cierra.
 *   - C-RC2 (b): columna «Cargos» en «Turnos › Por profesional» con `feeCountsSentence` («2 generados · 1 cobrado»), a
 *     390 px como una fila más de la tarjeta (`data-label="Cargos"`). (a) «Cargos cobrados» en «Ingresos › Por
 *     profesional» de la Titular.
 *   - C-RC3: la Secretaria ve los CONTEOS de (b) y nunca (a) (ni el bloque «Ingresos y caja» ni «Cargos cobrados»); el
 *     Profesional ve solo lo suyo (sin tabla por profesional del consultorio ni filas de colegas).
 *
 * Datos (por la base local, son el «estado anterior»): multa del consultorio $ 3.000 (de hace 3 días a ayer, cerrada) y
 * $ 5.000 (desde ayer, vigente); cargos del mes: la Titular 1 cobrado de $ 4.000; el Profesional 2 de $ 6.500 (1 cobrado,
 * 1 pendiente).
 */

const HISTORY = {
  show: "Ver cambios",
  hide: "Ocultar cambios",
  title: "Cambios del cargo por ausencia",
  note: "Cada turno usa el cargo que regía cuando se dio. El historial no se edita.",
  ruling: "Vigente",
} as const;

/** La tarjeta «Cargo por ausencia» de Configuración › «Cancelaciones, seña y ausencias» (GA SET-1: `politica#cargo`). */
async function openFeeCard(page: Page): Promise<Locator> {
  await gotoConfigTab(page, "politica");
  const card = page.locator("[data-absence-fee-card]");
  await expect(card).toBeVisible({ timeout: 15_000 });
  return card;
}

/** «Ver cambios» → la lista con la vigente arriba, sin controles; «Ocultar cambios» la cierra. */
async function expectHistory(page: Page, card: Locator): Promise<void> {
  // Antes de tocar no hay panel (el chunk y el pedido salen al abrir, C-MH1 / MH-U-D2).
  await expect(card.locator("[data-fee-history]")).toHaveCount(0);
  const toggle = card.getByRole("button", { name: HISTORY.show });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  const panel = card.getByRole("region", { name: HISTORY.title });
  await expect(panel).toBeVisible();
  await expect(card.getByRole("button", { name: HISTORY.hide })).toHaveAttribute("aria-expanded", "true");
  await expect(panel.getByText(HISTORY.note)).toBeVisible();
  const entries = panel.locator("[data-fee-history-list] > li");
  await expect(entries).toHaveCount(2, { timeout: 15_000 });

  // La vigente ARRIBA: «Vigente», $ 5.000, «hasta hoy», creada por la Titular y sin «Cerrado por».
  const first = entries.nth(0);
  await expect(first).toHaveAttribute("data-ruling", "true");
  await expect(first.getByText(HISTORY.ruling, { exact: true })).toBeVisible();
  await expect(first).toContainText(arsRe(MHRC_CENTS.currentRule));
  await expect(first).toContainText("hasta hoy");
  await expect(first.locator("[data-fee-history-who]")).toHaveText(`Creado por ${MHRC_NAMES.titular}`);
  // La vieja debajo: $ 3.000, sin «Vigente», creada y cerrada por la Titular.
  const second = entries.nth(1);
  await expect(second).not.toHaveAttribute("data-ruling", "true");
  await expect(second.getByText(HISTORY.ruling, { exact: true })).toHaveCount(0);
  await expect(second).toContainText(arsRe(MHRC_CENTS.oldRule));
  await expect(second.locator("[data-fee-history-who]")).toHaveText(`Creado por ${MHRC_NAMES.titular} · Cerrado por ${MHRC_NAMES.titular}`);

  // No editable: dentro de la lista no hay ningún control.
  await expect(panel.locator("[data-fee-history-list]").locator("input, button, select, textarea, [contenteditable]")).toHaveCount(0);

  await card.getByRole("button", { name: HISTORY.hide }).click();
  await expect(card.locator("[data-fee-history]")).toHaveCount(0);
  await expect(card.getByRole("button", { name: HISTORY.show })).toHaveAttribute("aria-expanded", "false");
}

/** Fila de una tabla de Reportes por el nombre del profesional (encabezado de fila). */
const rowOf = (table: Locator, name: string) => table.getByRole("row").filter({ has: table.page().getByRole("rowheader", { name }) });

test.describe("[CF6-MHRC-E2E] historial de la multa y cargos por profesional en Reportes", () => {
  let fx: MhrcTenant | null = null;

  test.beforeAll(async () => {
    fx = await withDb((db) => createMhrcTenant(db, `${Date.now() % 100000}`));
  });
  test.afterAll(async () => {
    await withDb((db) => deleteMhrcTenant(db, fx));
  });

  test("[CF6-MHRC-E2E1] «Ver cambios»: versiones con la vigente arriba, nombres y sin edición", async ({ browser }) => {
    test.setTimeout(120_000);
    const t = await cf6Page(browser, fx!.titular);
    try {
      const card = await openFeeCard(t.page);
      await expectHistory(t.page, card);
      // El historial es lectura: abrir y cerrar no escribió ninguna versión.
      expect(await withDb((db) => db.absenceFeeRule.count({ where: { tenantId: fx!.tenantId } }))).toBe(2);
    } finally {
      await t.ctx.close();
    }
  });

  test("[CF6-MHRC-E2E2] a 390: «Ver cambios» y la columna «Cargos» como fila de la tarjeta @390", async ({ browser }) => {
    test.setTimeout(150_000);
    const t = await cf6Page(browser, fx!.titular, { width: 390, height: 844 });
    try {
      const card = await openFeeCard(t.page);
      await expectHistory(t.page, card);
      await expectNoHorizontalScroll(t.page);

      // RC-U-H1: en la tarjeta apilada, «Cargos» es una fila más (el rótulo sale del `data-label`).
      await t.page.goto("/reportes");
      const bookings = t.page.getByRole("table", { name: "Turnos por profesional" });
      await expect(bookings).toBeAttached({ timeout: 20_000 });
      const proCell = rowOf(bookings, MHRC_NAMES.pro).locator('td[data-label="Cargos"]');
      await proCell.scrollIntoViewIfNeeded();
      await expect(proCell).toBeVisible();
      await expect(proCell).toHaveText("2 generados · 1 cobrado");
      const label = await proCell.evaluate((el) => getComputedStyle(el, "::before").content);
      expect(label, "el rótulo de la tarjeta apilada").toContain("Cargos");
      await expectNoHorizontalScroll(t.page);
    } finally {
      await t.ctx.close();
    }
  });

  test("[CF6-MHRC-E2E3] Reportes «Por profesional»: Titular con «Cargos» y «Cargos cobrados»; Secretaria solo conteos; Profesional solo lo suyo", async ({ browser }) => {
    test.setTimeout(180_000);
    const f = fx!;

    // ── Titular: (b) conteos por profesional y (a) «Cargos cobrados» en plata ──
    const t = await cf6Page(browser, f.titular);
    try {
      await t.page.goto("/reportes");
      const bookings = t.page.getByRole("table", { name: "Turnos por profesional" });
      await expect(bookings).toBeVisible({ timeout: 20_000 });
      await expect(bookings.getByRole("columnheader", { name: "Cargos", exact: true })).toBeVisible();
      await expect(rowOf(bookings, MHRC_NAMES.pro).locator('td[data-label="Cargos"]')).toHaveText("2 generados · 1 cobrado");
      await expect(rowOf(bookings, MHRC_NAMES.titular).locator('td[data-label="Cargos"]')).toHaveText("1 generado · 1 cobrado");

      const money = t.page.getByRole("table", { name: "Cobrado por profesional" });
      await expect(money).toBeVisible();
      await expect(money.getByRole("columnheader", { name: "Cargos cobrados", exact: true })).toBeVisible();
      await expect(rowOf(money, MHRC_NAMES.pro).locator('td[data-label="Cargos cobrados"]')).toHaveText(arsRe(MHRC_CENTS.proFee));
      await expect(rowOf(money, MHRC_NAMES.titular).locator('td[data-label="Cargos cobrados"]')).toHaveText(arsRe(MHRC_CENTS.titularFee));
      // RC-U-D1: la aclaración de que ya están dentro de «Cobrado» (no es plata aparte).
      await expect(t.page.getByText("Los cargos cobrados (a mano y por Mercado Pago) ya están dentro de «Cobrado».")).toBeVisible();
    } finally {
      await t.ctx.close();
    }

    // ── Secretaria: los conteos de (b) sí; (a) nunca ──
    const s = await cf6Page(browser, f.secretaria);
    try {
      await s.page.goto("/reportes");
      const bookings = s.page.getByRole("table", { name: "Turnos por profesional" });
      await expect(bookings).toBeVisible({ timeout: 20_000 });
      await expect(bookings.getByRole("columnheader", { name: "Cargos", exact: true })).toBeVisible();
      await expect(rowOf(bookings, MHRC_NAMES.pro).locator('td[data-label="Cargos"]')).toHaveText("2 generados · 1 cobrado");
      await expect(s.page.getByRole("table", { name: "Cobrado por profesional" })).toHaveCount(0);
      await expect(s.page.getByRole("heading", { name: "Ingresos y caja", exact: true })).toHaveCount(0);
      await expect(s.page.getByText("Cargos cobrados")).toHaveCount(0);
      // Los conteos de (b) no traen plata: ninguna celda de la tabla tiene un monto.
      expect(await bookings.innerText()).not.toMatch(/\$\s*\d/);
    } finally {
      await s.ctx.close();
    }

    // ── Profesional: solo lo suyo (sin tabla del consultorio por profesional, sin filas de colegas) ──
    const p = await cf6Page(browser, f.pro);
    try {
      await p.page.goto("/reportes");
      await expect(p.page.getByRole("heading", { name: "Tus números", exact: true })).toBeVisible({ timeout: 20_000 });
      await expect(p.page.getByRole("table", { name: "Turnos por profesional" })).toHaveCount(0);
      for (const table of await p.page.getByRole("table").all()) {
        expect(await table.innerText(), "ninguna tabla del Profesional nombra a la Titular").not.toContain(MHRC_NAMES.titular);
      }
    } finally {
      await p.ctx.close();
    }
  });
});
