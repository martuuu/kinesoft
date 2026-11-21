import { expect, test, type Locator, type Page } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import { BOOKING_FEE_COPY } from "../../lib/booking-fees-types";
import { FEE_PROMPT_COPY } from "../../components/agenda/booking-drawer/fee-prompt-copy";
import { formatARS } from "../../lib/format";
import { simulateOnFakeCheckout } from "./support/mp";
import {
  addAusBooking,
  addAusPatient,
  anonPage,
  arAt,
  arDay,
  arsRe,
  confirmDialog,
  connectSellerViaUi,
  createAusTenant,
  deleteAusTenant,
  earlierToday,
  openDrawer,
  setAbsenceFeeRule,
  staffLogin,
  withDb,
  type AusTenant,
} from "./support/aus";
import { gotoConfigTab } from "./support/config-nav";

/**
 * BC3 · AUS-E2E (W4) · el cargo por ausencia del lado del STAFF, contra el Mercado Pago FALSO (`MP_CONNECT_MODE=fake`):
 *
 *   [AUS-E2E1] el Titular prende la multa ($ 5.000, Ausente, link de MP) en Configuración › General → marca Ausente en
 *              el drawer → «¿Cobrar cargo por ausencia de $ 5.000?» → «Cobrar» → toast → sección con el cargo «Por
 *              cobrar» → «Reenviar link» → «Copiar link» → el paciente paga en el checkout del simulador → el webhook
 *              salda el cargo (PAID / ONLINE) → la sección dice «Cobrado · Mercado Pago» → /caja «Online» $ 5.000 →
 *              Reportes «Cargos por ausencia · Por Mercado Pago $ 5.000» → /cobros «Cargo por ausencia».
 *   [AUS-E2E4] la Secretaria (cobra, no decide): Recepción › «Ausente» → «No cobrar» (y Esc = «No cobrar», E7) → sin
 *              cargo; «Generar cargo» lo ve el Titular, no ella; otro turno con «Cobrar» → chip «Debe $ 5.000» en la
 *              fila, en /sala («Lista y panel» y «Flujo») y en la card de tablet (768) → modal con medio obligatorio →
 *              cobrado → el chip se va. Nunca ve «Perdonar» (C-AUS7).
 *   [AUS-E2E5] el Titular perdona un cargo; reactivar un turno con cargo PENDING lo perdona solo (`reactivated`); con el
 *              cargo cobrado a mano, reactivar rechaza con `reactivateUncollectFirst` → «Anular cobro» → reactivar sí.
 *
 * Un consultorio PROPIO por test (`support/aus.ts`, plan Clínica con Secretaria): la multa es del consultorio y versionada
 * (append-only), así que cada escenario arranca con la suya. Realtime está apagado en la suite (`REALTIME_DRIVER=off`):
 * lo que el drawer recibe por realtime se mira reabriendo el drawer.
 */
// Sin `serial`: cada test arma y borra su consultorio, así un rojo no saltea a los demás (`workers: 1` igual los corre en fila).

const FEE = 500_000; // $ 5.000

/**
 * Copy de la sección del cargo (`FEE_SECTION_COPY`, `fee-section.tsx`) y del modal del chip (`FEE_COLLECT_COPY`,
 * `fee-collect-modal.tsx`). Copiado y no importado: esos módulos son "use client" e importan las actions de
 * `lib/booking-fees.ts` (`server-only`), que no cargan en el runner de Playwright. Si el copy cambia, el E2E se pone
 * rojo con el texto viejo a la vista.
 */
const SECTION = {
  resent: "Link del cargo reenviado",
  linkCopied: "Link copiado",
  waived: "Cargo perdonado",
  collected: "Cargo cobrado",
  uncollected: "Cobro del cargo anulado",
  collectConfirm: "Registrar cobro",
} as const;
const MODAL = {
  confirm: (cents: number) => `Cobrar ${formatARS(cents)}`,
  methodRequired: "Elegí cómo pagó.",
  done: (cents: number) => `Cargo cobrado · ${formatARS(cents)} · Efectivo`,
} as const;

/** Marca Ausente desde «Cambiar estado» del drawer y contesta la pregunta del cargo. */
async function markAbsent(page: Page, drawer: Locator, answer: "charge" | "skip" | "escape"): Promise<void> {
  await drawer.getByRole("button", { name: "Ausente", exact: true }).click();
  const dlg = confirmDialog(page, BOOKING_FEE_COPY.promptTitle(FEE));
  await expect(dlg).toBeVisible();
  if (answer === "charge") await dlg.getByRole("button", { name: BOOKING_FEE_COPY.charge, exact: true }).click();
  else if (answer === "skip") await dlg.getByRole("button", { name: BOOKING_FEE_COPY.skip, exact: true }).click();
  else await page.keyboard.press("Escape");
  await expect(dlg).toBeHidden();
}

async function feeOf(db: PrismaClient, bookingId: string) {
  return db.bookingFee.findMany({
    where: { bookingId },
    orderBy: { createdAt: "asc" },
    select: { id: true, status: true, paidVia: true, paymentMethod: true, amountCents: true, origin: true, kind: true, waiveReason: true, collectedById: true },
  });
}

test("[AUS-E2E1] staff marca Ausente → «Cobrar» → link → el paciente paga con el MP falso → Caja, Reportes y Cobros", async ({ browser }) => {
  test.setTimeout(240_000);
  let fx: AusTenant | null = null;
  try {
    fx = await withDb((db) => createAusTenant(db, "Link"));
    const f = fx;
    const staff = await staffLogin(browser, f.owner);
    try {
      await staff.ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(staff.page.url()).origin });
      await connectSellerViaUi(staff.page, f);

      // ── Configuración › «Cancelaciones, seña y ausencias» › «Cargo por ausencia» (nace apagado, D-AUS-22) ──
      // GA SET-1 (§2.2): la tarjeta se mudó de General a `politica#cargo`.
      await gotoConfigTab(staff.page, "politica");
      const card = staff.page.locator("[data-absence-fee-card]");
      await expect(card).toBeVisible();
      await expect(card.locator("[data-fee-editor]")).toHaveAttribute("data-fee-active", "off");
      await card.getByRole("switch", { name: "Cobrar un cargo por ausencia" }).click();
      await card.getByRole("radio", { name: "Monto fijo" }).check();
      await card.getByRole("textbox", { name: "Monto fijo" }).fill("5000");
      // El link de Mercado Pago arranca prendido con los cobros online (`feeDraftOf`).
      await expect(card.getByRole("switch", { name: "Mandar un link de pago de Mercado Pago" })).toHaveAttribute("aria-checked", "true");
      await card.getByRole("button", { name: "Guardar cargo" }).click();
      await expect
        .poll(() =>
          withDb((db) =>
            db.absenceFeeRule.findFirst({
              where: { tenantId: f.tenantId, practitionerId: null, effectiveTo: null },
              select: { active: true, amountKind: true, fixedCents: true, onNoShow: true, chargeViaMp: true },
            })
          )
        )
        .toEqual({ active: true, amountKind: "FIXED", fixedCents: FEE, onNoShow: true, chargeViaMp: true });

      // El turno se crea DESPUÉS de prender la multa: rige la versión que cubre `Booking.createdAt` (C-AUS1).
      const at = arAt(arDay(-1), 11);
      const patient = await withDb((db) => addAusPatient(db, f, { firstName: "Ana", lastName: "Ausente Link" }));
      const bookingId = await withDb((db) => addAusBooking(db, f, { patientId: patient.id, at }));

      // ── Drawer › Ausente → la pregunta → «Cobrar» ──
      const drawer0 = await openDrawer(staff.page, at, patient.lastName);
      await markAbsent(staff.page, drawer0, "charge");
      await expect(staff.page.getByText(FEE_PROMPT_COPY.charged(FEE))).toBeVisible();
      // El drawer se cierra al cambiar el estado (comportamiento de siempre, `onSaved`): la sección se ve al reabrirlo.
      const drawer = await openDrawer(staff.page, at, patient.lastName);
      const section = drawer.locator("[data-fee-section]");
      const pendingRow = section.locator('[data-fee-status="PENDING"]');
      await expect(pendingRow).toBeVisible();
      await expect(pendingRow).toContainText(BOOKING_FEE_COPY.statusLabel.PENDING);
      await expect(pendingRow).toContainText(`${BOOKING_FEE_COPY.kindLabel.NO_SHOW} ·`);
      const [fee] = await withDb((db) => feeOf(db, bookingId));
      expect(fee).toMatchObject({ status: "PENDING", amountCents: FEE, origin: "STAFF", kind: "NO_SHOW" });
      const booking = await withDb((db) => db.booking.findUniqueOrThrow({ where: { id: bookingId }, select: { status: true, noShowAt: true, noShowByUserId: true } }));
      expect(booking.status).toBe("NO_SHOW");
      expect(booking.noShowAt).not.toBeNull();
      expect(booking.noShowByUserId).toBe(f.owner.id);

      // ── «Reenviar link» (un link nuevo de 7 días; el anterior se anula) → «Copiar link» ──
      await pendingRow.locator('[data-fee-action="resend"]').click();
      await expect(staff.page.getByText(SECTION.resent)).toBeVisible();
      const activeLink = () =>
        withDb((db) =>
          db.onlineCharge.findFirst({
            where: { tenantId: f.tenantId, feeId: fee!.id, status: "ACTIVE", checkoutUrl: { not: null } },
            select: { id: true, publicToken: true, checkoutUrl: true, amountCents: true, kind: true, origin: true, concept: true },
          })
        );
      // La preferencia del link nuevo se abre DESPUÉS del commit (`afterFeeCommitted`).
      await expect.poll(activeLink, { timeout: 20_000 }).not.toBeNull();
      const link = (await activeLink())!;
      expect(link).toMatchObject({ amountCents: FEE, kind: "FREE", origin: "LINK" });
      // PHI (C-AUS8): el concepto del link no nombra al paciente ni al servicio.
      expect(link.concept).not.toContain(patient.lastName);
      expect(link.concept).not.toContain(f.serviceA.name);
      const links = await withDb((db) => db.onlineCharge.findMany({ where: { feeId: fee!.id }, select: { status: true } }));
      expect(links.map((l) => l.status).sort()).toEqual(["ACTIVE", "CANCELLED"]);

      // Reabrir: la sección trae el link nuevo (realtime apagado en la suite).
      const drawer2 = await openDrawer(staff.page, at, patient.lastName);
      const row2 = drawer2.locator('[data-fee-section] [data-fee-status="PENDING"]');
      await expect(row2.locator('[data-fee-action="copy"]')).toBeVisible();
      await row2.locator('[data-fee-action="copy"]').click();
      await expect(staff.page.getByText(SECTION.linkCopied)).toBeVisible();
      const copied = await staff.page.evaluate(() => navigator.clipboard.readText());
      expect(copied).toMatch(new RegExp(`/pagar/${link.publicToken}$`));

      // ── El paciente abre el link (anónimo, 390) y paga en el checkout del simulador ──
      const payer = await anonPage(browser);
      try {
        const res = await payer.page.goto(new URL(copied).pathname);
        expect(res?.status()).toBe(200);
        await expect(payer.page.getByText(arsRe(FEE)).first()).toBeVisible();
        const html = await payer.page.content();
        expect(html).not.toContain(patient.lastName);
        await payer.page.getByRole("link", { name: /Pagar con Mercado Pago/ }).click();
        await simulateOnFakeCheckout(payer.page, "Simular pago aprobado");
        await payer.page.waitForURL(/\/pagar\/[^/?]+/);
        await expect(payer.page.getByRole("heading", { level: 1, name: "¡Pago recibido!" })).toBeVisible({ timeout: 30_000 });
      } finally {
        await payer.ctx.close();
      }

      // El webhook salda el cargo (PAID / ONLINE), sin tocar el copago del turno (C-AUS5).
      await expect
        .poll(async () => (await withDb((db) => feeOf(db, bookingId)))[0], { timeout: 20_000 })
        .toMatchObject({ status: "PAID", paidVia: "ONLINE" });
      const paidBooking = await withDb((db) => db.booking.findUniqueOrThrow({ where: { id: bookingId }, select: { paymentStatus: true } }));
      expect(paidBooking.paymentStatus).toBe("UNPAID");

      const drawer3 = await openDrawer(staff.page, at, patient.lastName);
      const paidRow = drawer3.locator('[data-fee-section] [data-fee-status="PAID"]');
      await expect(paidRow).toBeVisible();
      await expect(paidRow).toContainText(BOOKING_FEE_COPY.statusLabel.PAID);
      await expect(paidRow).toContainText(BOOKING_FEE_COPY.paidViaLabel.ONLINE);
      await expect(paidRow.locator("[data-fee-action]")).toHaveCount(0);

      // ── Caja: «Online» $ 5.000 (lo cobrado por el link es plata online, C-AUS5) ──
      await staff.page.goto("/caja");
      await expect(staff.page.getByRole("heading", { level: 1, name: "Caja" })).toBeVisible();
      const online = staff.page.locator('tbody td[data-label="Online"]').first();
      await expect(online).toHaveText(arsRe(FEE));

      // ── Reportes (a): «Cargos por ausencia · Por Mercado Pago $ 5.000», como desglose ──
      await staff.page.goto("/reportes");
      const feesSub = staff.page.getByRole("heading", { name: "Cargos por ausencia", exact: true }).first().locator("..");
      await expect(feesSub).toBeVisible();
      await expect(feesSub).toContainText(/Por Mercado Pago\s*\$\s*5\.000/);
      await expect(feesSub).toContainText("1 cargo");

      // ── Cobros: el link sale rotulado como cargo ──
      await staff.page.goto("/cobros");
      const row = staff.page.locator(`tr[data-charge="${link.id}"]`);
      await expect(row).toBeVisible();
      await expect(row).toContainText("Cargo por ausencia");
      await expect(row).toContainText("Pagado");
    } finally {
      await staff.ctx.close();
    }
  } finally {
    await withDb((db) => deleteAusTenant(db, fx));
  }
});

test("[AUS-E2E4] la Secretaria contesta la pregunta, cobra con el chip «Debe $X» (fila, /sala y tablet) y no perdona", async ({ browser }) => {
  test.setTimeout(240_000);
  let fx: AusTenant | null = null;
  try {
    fx = await withDb((db) => createAusTenant(db, "Recepcion"));
    const f = fx;
    const assistant = f.assistant!;
    const today = arDay(0);
    const at = earlierToday(60);
    const { skip, esc, charge } = await withDb(async (db) => {
      await setAbsenceFeeRule(db, f, { fixedCents: FEE, onNoShow: true, chargeViaMp: false });
      const mk = async (lastName: string) => {
        const p = await addAusPatient(db, f, { firstName: "Paz", lastName });
        return { ...p, bookingId: await addAusBooking(db, f, { patientId: p.id, at }) };
      };
      return { skip: await mk("Omitido AUS"), esc: await mk("Escape AUS"), charge: await mk("Cobrado Chip AUS") };
    });

    const desk = await staffLogin(browser, assistant);
    try {
      await desk.page.goto(`/agenda?view=reception&date=${today}`);
      const rowOf = (lastName: string) => desk.page.locator(".rcp-d tr.rcp-row").filter({ hasText: lastName });
      const markAbsentFromRow = async (lastName: string) => {
        const row = rowOf(lastName);
        await expect(row).toHaveCount(1);
        await row.getByRole("button", { name: /^Más acciones/ }).click();
        await desk.page.getByRole("menuitem", { name: /^Marcar Ausente/ }).click();
        const dlg = confirmDialog(desk.page, BOOKING_FEE_COPY.promptTitle(FEE));
        await expect(dlg).toBeVisible();
        await expect(dlg.getByRole("button", { name: BOOKING_FEE_COPY.charge, exact: true })).toBeVisible();
        await expect(dlg.getByRole("button", { name: BOOKING_FEE_COPY.skip, exact: true })).toBeVisible();
        return dlg;
      };

      // «No cobrar» → NO_SHOW sin cargo.
      const d1 = await markAbsentFromRow(skip.lastName);
      await d1.getByRole("button", { name: BOOKING_FEE_COPY.skip, exact: true }).click();
      await expect(d1).toBeHidden();
      await expect
        .poll(() => withDb((db) => db.booking.findUniqueOrThrow({ where: { id: skip.bookingId }, select: { status: true } })))
        .toEqual({ status: "NO_SHOW" });
      expect(await withDb((db) => feeOf(db, skip.bookingId))).toEqual([]);

      // Esc = «No cobrar» (E7 / D-AUS-9).
      const d2 = await markAbsentFromRow(esc.lastName);
      await desk.page.keyboard.press("Escape");
      await expect(d2).toBeHidden();
      await expect
        .poll(() => withDb((db) => db.booking.findUniqueOrThrow({ where: { id: esc.bookingId }, select: { status: true } })))
        .toEqual({ status: "NO_SHOW" });
      expect(await withDb((db) => feeOf(db, esc.bookingId))).toEqual([]);

      // «Cobrar» → cargo PENDING y chip «Debe $ 5.000» en la fila.
      const d3 = await markAbsentFromRow(charge.lastName);
      await d3.getByRole("button", { name: BOOKING_FEE_COPY.charge, exact: true }).click();
      await expect(d3).toBeHidden();
      await expect(desk.page.getByText(FEE_PROMPT_COPY.charged(FEE))).toBeVisible();
      await expect.poll(async () => (await withDb((db) => feeOf(db, charge.bookingId))).map((x) => x.status)).toEqual(["PENDING"]);
      const chip = rowOf(charge.lastName).locator("[data-fee-due]");
      await expect(chip).toHaveText(BOOKING_FEE_COPY.dueChip(FEE));
      await expect(rowOf(skip.lastName).locator("[data-fee-due]")).toHaveCount(0);

      // La Secretaria NO ve «Perdonar» ni «Generar cargo» (C-AUS7); sí «Cobrar».
      const drawer = await openDrawer(desk.page, at, charge.lastName);
      const feeRow = drawer.locator('[data-fee-section] [data-fee-status="PENDING"]');
      await expect(feeRow.locator('[data-fee-action="collect"]')).toBeVisible();
      await expect(feeRow.locator('[data-fee-action="waive"]')).toHaveCount(0);
      const skipDrawer = await openDrawer(desk.page, at, skip.lastName);
      await expect(skipDrawer.locator("[data-fee-generate]")).toHaveCount(0);

      // /sala: «Lista y panel» y «Flujo» muestran el mismo chip.
      for (const layout of ["list", "flow"] as const) {
        await withDb((db) =>
          db.userPreferences.upsert({
            where: { userId: assistant.id },
            create: { userId: assistant.id, agendaPrefs: { receptionLayout: layout } },
            update: { agendaPrefs: { receptionLayout: layout } },
          })
        );
        await desk.page.goto("/sala");
        const salaChip = desk.page.locator("[data-fee-due].dl-fee").filter({ hasText: BOOKING_FEE_COPY.dueChip(FEE) });
        // ZB-5 (ZF2): la fila del día Y el panel / carril «Por cobrar» (que ahora cuenta los cargos) llevan el chip.
        await expect(salaChip, `chip en /sala (${layout})`).toHaveCount(2);
        await expect(salaChip.first()).toBeVisible();
        const cash = desk.page.locator(layout === "list" ? "[data-card='cash']" : "[data-lane='cash']");
        await expect(cash.locator("[data-fee-due].dl-fee")).toHaveCount(1);
        await expect(cash).toContainText(arsRe(FEE));
      }

      // Tablet (768): la card de Recepción lleva el chip → modal → medio obligatorio → cobrado → el chip se va.
      await desk.page.setViewportSize({ width: 768, height: 1024 });
      await desk.page.goto(`/agenda?view=reception&date=${today}`);
      // En tablet/celular Recepción va por secciones plegables (AS-0d): «Ausentes» arranca plegada.
      const absentSection = desk.page.locator(".rcp-sec-h").getByRole("button", { name: /Ausentes/i });
      await expect(absentSection).toBeVisible();
      if ((await absentSection.getAttribute("aria-expanded")) !== "true") await absentSection.click();
      const cardChip = desk.page.locator("[data-fee-due].rcp-fee:visible");
      await expect(cardChip).toHaveCount(1);
      await expect(cardChip).toHaveText(BOOKING_FEE_COPY.dueChip(FEE));
      const box = await cardChip.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(28);
      await cardChip.click();
      const body = desk.page.getByTestId("fee-collect-body");
      await expect(body).toBeVisible();
      await expect(body).toContainText(arsRe(FEE));
      const confirmBtn = body.getByRole("button", { name: MODAL.confirm(FEE) });
      // Medio de pago obligatorio (si el navegador no recordaba uno).
      const methodChecked = await body.getByRole("radio", { checked: true }).count();
      if (methodChecked === 0) {
        await confirmBtn.click();
        await expect(body.getByText(MODAL.methodRequired)).toBeVisible();
      }
      await body.getByRole("radio", { name: /Efectivo/ }).check();
      await confirmBtn.click();
      await expect(desk.page.getByText(MODAL.done(FEE))).toBeVisible();
      await expect(desk.page.locator("[data-fee-due]:visible")).toHaveCount(0);
      await expect
        .poll(async () => (await withDb((db) => feeOf(db, charge.bookingId)))[0])
        .toMatchObject({ status: "PAID", paidVia: "MANUAL", paymentMethod: "CASH", collectedById: assistant.id });
    } finally {
      await desk.ctx.close();
    }

    // El Titular sí ve «Generar cargo» en el turno que quedó sin cargo (hasta 30 días después del cierre).
    const owner = await staffLogin(browser, f.owner);
    try {
      const drawer = await openDrawer(owner.page, at, skip.lastName);
      const gen = drawer.locator("[data-fee-generate]");
      await expect(gen).toBeVisible();
      // ZB-9 (ZF2): el texto ya no repite la pregunta «¿Cobrar…?» como estado.
      await expect(gen).toContainText(/Sin cargo\. Podés generar uno de\s*\$\s*5\.000/);
      await expect(gen.getByRole("button", { name: BOOKING_FEE_COPY.generate })).toBeVisible();
    } finally {
      await owner.ctx.close();
    }
  } finally {
    await withDb((db) => deleteAusTenant(db, fx));
  }
});

test("[AUS-E2E5] perdonar; reactivar perdona solo; con el cargo cobrado, reactivar pide «Anular cobro» primero", async ({ browser }) => {
  test.setTimeout(240_000);
  let fx: AusTenant | null = null;
  try {
    fx = await withDb((db) => createAusTenant(db, "Perdon"));
    const f = fx;
    const day = arDay(-1);
    const people = await withDb(async (db) => {
      await setAbsenceFeeRule(db, f, { fixedCents: FEE, onNoShow: true, chargeViaMp: false });
      const mk = async (lastName: string, hour: number) => {
        const p = await addAusPatient(db, f, { firstName: "Leo", lastName });
        const at = arAt(day, hour);
        return { ...p, at, bookingId: await addAusBooking(db, f, { patientId: p.id, at }) };
      };
      return { waive: await mk("Perdonado AUS", 9), reactivate: await mk("Reactivado AUS", 10), paid: await mk("Anulado AUS", 11) };
    });
    const s = await staffLogin(browser, f.owner);
    try {
      const page = s.page;
      const absentWithFee = async (p: (typeof people)["waive"]) => {
        await markAbsent(page, await openDrawer(page, p.at, p.lastName), "charge");
        await expect(page.getByText(FEE_PROMPT_COPY.charged(FEE))).toBeVisible();
        const drawer = await openDrawer(page, p.at, p.lastName);
        await expect(drawer.locator('[data-fee-section] [data-fee-status="PENDING"]')).toBeVisible();
        return drawer;
      };
      const reactivate = (drawer: Locator) => drawer.getByRole("button", { name: "Confirmar", exact: true }).click();

      // ── «Perdonar» (confirm) → «Perdonado» ──
      const d1 = await absentWithFee(people.waive);
      await d1.locator('[data-fee-section] [data-fee-action="waive"]').click();
      const waiveDlg = page.getByRole("dialog", { name: /^¿Perdonar el cargo de/ });
      await expect(waiveDlg).toBeVisible();
      await expect(waiveDlg).toContainText(arsRe(FEE));
      await waiveDlg.getByRole("button", { name: BOOKING_FEE_COPY.waive }).click();
      await expect(page.getByText(SECTION.waived, { exact: true })).toBeVisible();
      const waivedRow = d1.locator('[data-fee-section] [data-fee-status="WAIVED"]');
      await expect(waivedRow).toBeVisible();
      await expect(waivedRow).toContainText(BOOKING_FEE_COPY.waiveReasonLabel.manual);
      expect((await withDb((db) => feeOf(db, people.waive.bookingId)))[0]).toMatchObject({ status: "WAIVED", waiveReason: "manual" });

      // ── Reactivar con el cargo PENDING → queda perdonado solo (`reactivated`) ──
      const d2 = await absentWithFee(people.reactivate);
      await reactivate(d2);
      await expect
        .poll(() => withDb((db) => db.booking.findUniqueOrThrow({ where: { id: people.reactivate.bookingId }, select: { status: true } })))
        .toEqual({ status: "CONFIRMED" });
      expect((await withDb((db) => feeOf(db, people.reactivate.bookingId)))[0]).toMatchObject({ status: "WAIVED", waiveReason: "reactivated" });

      // ── Con el cargo COBRADO a mano: reactivar rechaza → «Anular cobro» → reactivar sí ──
      const d3 = await absentWithFee(people.paid);
      await d3.locator('[data-fee-section] [data-fee-action="collect"]').click();
      const collectBox = d3.locator("[data-fee-collect]");
      await expect(collectBox).toBeVisible();
      await collectBox.getByRole("radio", { name: /Efectivo/ }).check();
      await collectBox.getByRole("button", { name: new RegExp(`^${SECTION.collectConfirm}`) }).click();
      await expect(page.getByText(SECTION.collected, { exact: true })).toBeVisible();
      await expect(d3.locator('[data-fee-section] [data-fee-status="PAID"]')).toBeVisible();

      await reactivate(d3);
      await expect(page.getByText(BOOKING_FEE_COPY.reactivateUncollectFirst).first()).toBeVisible();
      expect(await withDb((db) => db.booking.findUniqueOrThrow({ where: { id: people.paid.bookingId }, select: { status: true } }))).toEqual({
        status: "NO_SHOW",
      });
      expect((await withDb((db) => feeOf(db, people.paid.bookingId)))[0]).toMatchObject({ status: "PAID", paidVia: "MANUAL" });

      await d3.locator('[data-fee-section] [data-fee-action="uncollect"]').click();
      const uncollect = page.getByRole("dialog", { name: /^¿Anular el cobro de/ });
      await expect(uncollect).toBeVisible();
      await uncollect.getByRole("button", { name: BOOKING_FEE_COPY.uncollect }).click();
      await expect(page.getByText(SECTION.uncollected, { exact: true })).toBeVisible();
      await expect(d3.locator('[data-fee-section] [data-fee-status="PENDING"]')).toBeVisible();

      await reactivate(d3);
      await expect
        .poll(() => withDb((db) => db.booking.findUniqueOrThrow({ where: { id: people.paid.bookingId }, select: { status: true } })))
        .toEqual({ status: "CONFIRMED" });
      expect((await withDb((db) => feeOf(db, people.paid.bookingId)))[0]).toMatchObject({ status: "WAIVED", waiveReason: "reactivated" });
    } finally {
      await s.ctx.close();
    }
  } finally {
    await withDb((db) => deleteAusTenant(db, fx));
  }
});
