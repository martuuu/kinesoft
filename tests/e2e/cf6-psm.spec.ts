import { expect, test, type Locator, type Page } from "@playwright/test";
import { BOOKING_FEE_COPY } from "../../lib/booking-fees-types";
import { PLAN_DEPOSIT_COPY } from "../../lib/plan-deposit-types";
import { PLAN_DEPOSIT_PANEL_COPY as DC } from "../../lib/plan-payments-staff-types";
import { formatARS } from "../../lib/format";
import { simulateOnFakeCheckout } from "./support/mp";
import {
  addAusBooking,
  addAusPatient,
  arAt,
  arDay,
  arsRe,
  confirmDialog,
  connectSellerViaUi,
  createAusTenant,
  createPortalUser,
  deleteAusTenant,
  openDrawer,
  portalLogin,
  setDeposit,
  staffLogin,
  withDb,
  type AusTenant,
  type User,
} from "./support/aus";
import {
  PSM_CENTS,
  centsOfText,
  depositOf,
  openPlanCard,
  planBookingsMoney,
  seedPlan,
  seedPlanFee,
  seedPlanPolicyRule,
} from "./support/cf6-psm";

/**
 * CF6b · W4 (sesión PSM-E2E) · la seña y la multa PROPIAS del plan (M38, ADR-052, contratos C-PSM1..16 de
 * `wip-20/cf6-design-psm.md` §B.3) de punta a punta, contra el server de la suite (GoTrue falso, Mercado Pago FALSO del
 * mismo proceso, Docker local; nada contra prod, nada de seeds):
 *
 *   [CF6-PSM-E2E1] el Titular configura «Planes: seña y multa» en Configuración › General (seña 20 %, multa fija de
 *                  $ 5.000 solo por ausente) → crea un plan de 5 × $ 10.000 desde la ficha (la línea del alta dice la
 *                  regla) → la foto y la seña PENDING de $ 10.000 → chip «Seña pendiente» y fila «Seña del plan» →
 *                  «Cobrar seña» (sin medio: «Elegí cómo pagó.»; Efectivo) → el turno 1 «Pagado con el plan» y el 2 no
 *                  → Caja suma $ 10.000 UNA vez → «Anular cobro» (useConfirm) → los turnos vuelven a «por cobrar» y la
 *                  Caja no la suma → «Perdonar seña» (useConfirm) → WAIVED `manual`.
 *   [CF6-PSM-E2E2] Ausente en un turno de plan desde el drawer de la agenda → la pregunta con el monto de la foto y la
 *                  línea del plan (C-PSM8) → «Cobrar» → cargo PENDING con `planRuleId` (copago y cuota intactos) → la
 *                  sección del cargo se monta en el drawer (C-PSM9, INT-W3) → «Debe del plan» aparece = Falta pagar +
 *                  el cargo. Control: un plan viejo (sin foto) no pregunta y no crea cargo (QA 7).
 *   [CF6-PSM-E2E3] «Aplicar la regla vigente» en un plan sin regla (C-PSM16): «Volver» no escribe; la regla cambia
 *                  mientras se confirma → rechazo `rule-changed` sin escribir; de nuevo con el monto nuevo → la foto queda
 *                  y NO se crea seña («No se le pide seña»).
 *   [CF6-PSM-E2E4] portal a 390: Inicio con «Tenés que pagar la seña de tu plan: $X.», Pagos con la fila «Seña del plan»
 *                  y «Pagar la seña», el cargo del turno de plan UNA vez en «Cargos», un turno de plan no ofrece seña por
 *                  turno (control: el suelto sí) → «Pagar la seña» con el MP falso → la seña queda PAID(ONLINE) y el
 *                  portal deja de pedirla.
 *   [CF6-PSM-E2E5] portal a 390: el detalle de un turno de plan muestra el aviso DEL PLAN (C-PSM13), no el del turno.
 *                  `test.fixme` por PSM-E2E-H1 (el aviso no se pinta; handoff a ZF2).
 *
 * Fuera (documentado en `wip-20/cf6b-hallazgos.md` § PSM-E2E): el mail B14 (Resend apagado en la suite, lo cubre
 * `[CF6-PSM-MAIL4]`), el link «Seña del plan» del equipo (lo cubre la integración `[CF6-PSM-PAY*]`) y la Secretaria (QA 14).
 *
 * Un consultorio PROPIO por test (`createAusTenant`: plan Clínica con Secretaria y 24 h para cancelar): la regla es del
 * consultorio y versionada (append-only), así que cada escenario arranca con la suya. Realtime está apagado en la suite:
 * lo que el drawer recibe por realtime se mira reabriéndolo.
 */
// Sin `serial`: cada test arma y borra su consultorio, así un rojo no saltea a los demás (`workers: 1` igual los corre en fila).

const CUOTA = PSM_CENTS.cuota; // $ 10.000
const FEE = PSM_CENTS.fee; // $ 5.000
const SENA = 1_000_000; // 20 % de 5 × $ 10.000

/**
 * Copy de la UI de PSM copiado y no importado: `plan-payments-panel.tsx` es "use client" e importa actions
 * (`lib/plan-payments`, server-only) y `plan-policy-logic.ts` (de Configuración) arrastra el grafo de «Mi agenda». Si el
 * copy cambia, el E2E se pone rojo con el texto viejo a la vista (molde `aus-staff.spec.ts`).
 */
const UI = {
  cardTitle: "Planes: seña y multa",
  save: "Guardar seña y multa",
  depositGroup: "Seña del plan",
  feeGroup: "Cargo por ausencia en los planes",
  collectTitle: "Cobrar la seña del plan",
  collectConfirm: (cents: number) => `Cobrar ${formatARS(cents)}`,
  methodRequired: "Elegí cómo pagó.",
  collected: (cents: number) => `Seña cobrada · ${formatARS(cents)} · Efectivo`,
  uncollectTitle: "¿Anular el cobro de la seña?",
  uncollected: "Listo: anulamos el cobro de la seña",
  waiveTitle: "¿Perdonar la seña?",
  waived: "Listo: la seña quedó perdonada",
  covered: "Pagado con el plan",
  debt: "Debe del plan",
  applyButton: "Aplicar la regla vigente",
  applyTitle: "¿Aplicar la regla vigente?",
  applyMessage: (cents: number) =>
    `Desde ahora, si el paciente falta o se cancela tarde una sesión de este plan, se puede cobrar un cargo de ${formatARS(cents)}. No se le pide seña.`,
  applyDone: "Listo: el plan ya tiene el cargo por ausencia",
  /** `PLAN_ENGINE_COPY.applyRuleChanged` (`lib/plans-engine-internal.ts`, server-only). */
  applyChanged: "La regla de los planes cambió mientras confirmabas. Revisá el monto y volvé a aplicarla.",
  /** `planPolicyNotice` (`lib/booking-policy-logic.ts`) con la multa fija solo por ausente. */
  portalNotice: (cents: number) => `Si no venís, se cobra un cargo de ${formatARS(cents)}, que se suma a lo que debés del plan.`,
} as const;

/** Valores del `<input name="choice">` de la hoja abierta (uno oculto con una opción, radios con varias). */
async function sheetChoices(sheet: Locator): Promise<string[]> {
  return sheet.locator('input[name="choice"]').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
}

/** Abre la hoja «Pagar» de un turno en Pagos y devuelve sus opciones (cierra con «Ahora no»). */
async function turnChoices(page: Page, bookingId: string): Promise<string[]> {
  await page.locator(`[data-pay-sheet="turno-${bookingId}"]`).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet).toBeVisible();
  const values = await sheetChoices(sheet);
  await sheet.getByRole("button", { name: "Ahora no" }).click();
  await expect(sheet).toBeHidden();
  return values;
}

test("[CF6-PSM-E2E1] configurar la regla → crear el plan con precio → cobrar la seña en efectivo → Caja una vez → anular → perdonar", async ({ browser }) => {
  test.setTimeout(300_000);
  let fx: AusTenant | null = null;
  try {
    fx = await withDb((db) => createAusTenant(db, "Sena"));
    const f = fx;
    const patient = await withDb((db) => addAusPatient(db, f, { firstName: "Pía", lastName: "Seña PSM" }));
    const s = await staffLogin(browser, f.owner);
    const page = s.page;
    try {
      // ── Configuración › General › «Planes: seña y multa» (nace sin regla) ──
      await page.goto("/configuracion?tab=general");
      const card = page.locator("[data-plan-policy-card]");
      await expect(card).toBeVisible({ timeout: 20_000 });
      await expect(card).toContainText(UI.cardTitle);
      await expect(card.locator('[data-plan-policy-editor="clinic"]')).toHaveAttribute("data-plan-policy-off", "on");
      const dep = card.getByRole("radiogroup", { name: UI.depositGroup });
      await dep.getByRole("radio", { name: /^Porcentaje del total del plan/ }).check();
      await card.getByRole("textbox", { name: `${UI.depositGroup}: Porcentaje del total del plan` }).fill("20");
      const fee = card.getByRole("radiogroup", { name: UI.feeGroup });
      await fee.getByRole("radio", { name: /^Monto fijo/ }).check();
      await card.getByRole("textbox", { name: `${UI.feeGroup}: Monto fijo` }).fill("5000");
      // Por ausente sí, por cancelación tardía no (los dos arrancan marcados al prender la multa).
      await expect(card.getByRole("checkbox", { name: "Si no viene (Ausente)" })).toBeChecked();
      await card.getByRole("checkbox", { name: /^Si cancela tarde/ }).uncheck();
      // Con los cobros online del consultorio disponibles (MP falso), «Cobrar por Mercado Pago» arranca prendido
      // (`planPolicyDraftOf`: `chargeViaMp = mpEnabled`). Este escenario cobra en el consultorio: se apaga.
      const viaMp = card.getByRole("switch", { name: "Cobrar por Mercado Pago" });
      await expect(viaMp).toHaveAttribute("aria-checked", "true");
      await viaMp.click();
      await expect(viaMp).toHaveAttribute("aria-checked", "false");
      await card.getByRole("button", { name: UI.save }).click();
      const rule = () =>
        withDb((db) =>
          db.planPolicyRule.findFirst({
            where: { tenantId: f.tenantId, practitionerId: null, effectiveTo: null },
            select: {
              id: true,
              depositKind: true,
              depositPercentBps: true,
              depositFixedCents: true,
              feeKind: true,
              feeFixedCents: true,
              feeOnNoShow: true,
              feeOnLateCancel: true,
              chargeViaMp: true,
            },
          })
        );
      await expect
        .poll(async () => {
          const r = await rule();
          return r && { ...r, id: undefined };
        })
        .toEqual({
          id: undefined,
          depositKind: "PERCENT",
          depositPercentBps: 2_000,
          depositFixedCents: null,
          feeKind: "FIXED",
          feeFixedCents: FEE,
          feeOnNoShow: true,
          feeOnLateCancel: false,
          chargeViaMp: false,
        });
      const ruleId = (await rule())!.id;

      // ── Ficha › Planes › «Plan nuevo» con precio: la línea del alta dice la regla (P0-14) ──
      await page.goto(`/pacientes/${patient.id}`);
      await page.getByRole("navigation", { name: "Secciones del perfil del paciente" }).getByRole("button", { name: /^Planes/ }).click();
      await page.getByRole("button", { name: "Plan nuevo" }).click();
      const drawer = page.getByRole("dialog", { name: "Nuevo plan" });
      await expect(drawer).toBeVisible();
      await drawer.getByRole("radio", { name: "Kinesiología" }).check();
      await drawer.getByLabel("Servicio", { exact: true }).selectOption(f.serviceA.id);
      await drawer.getByLabel("Profesional responsable", { exact: true }).selectOption(f.practitionerId);
      await drawer.getByLabel("Inicio", { exact: true }).fill(arDay(1));
      await drawer.getByLabel("Cantidad de sesiones", { exact: true }).fill("5");
      await drawer.getByRole("button", { name: "Lunes", exact: true }).click();
      await drawer.getByLabel("Lunes: hora", { exact: true }).selectOption("10");
      await drawer.getByLabel("Lunes: minutos", { exact: true }).selectOption("00");
      await drawer.locator("label").filter({ hasText: /^Por sesión$/ }).click();
      await drawer.getByLabel("Precio por sesión", { exact: true }).fill("10000");
      const policyNote = drawer.locator("[data-plan-policy]");
      await expect(policyNote).toBeVisible({ timeout: 20_000 });
      await expect(policyNote).toContainText(/Seña del plan: el 20\s?% del total\./);
      await expect(policyNote).toContainText(/Si el paciente falta, se cobra un cargo de \$\s*5\.000, que se suma a lo que debe del plan\./);
      await drawer.getByRole("button", { name: "Ver turnos" }).click();
      await expect(drawer.getByText("Revisá los turnos")).toBeVisible();
      await drawer.getByRole("button", { name: /^Crear plan/ }).click();
      await expect(page.getByText("Plan creado")).toBeVisible();
      await expect(drawer).toBeHidden();

      // La foto y la seña del alta (C-PSM2, C-PSM3): 20 % de $ 50.000, PENDING, con la misma regla.
      const program = await withDb((db) =>
        db.treatmentProgram.findFirstOrThrow({ where: { tenantId: f.tenantId, patientId: patient.id }, select: { id: true, planRuleId: true } })
      );
      expect(program.planRuleId).toBe(ruleId);
      expect(await withDb((db) => depositOf(db, program.id))).toMatchObject({ status: "PENDING", amountCents: SENA, planRuleId: ruleId });
      const before = await withDb((db) => planBookingsMoney(db, program.id));
      expect(before).toHaveLength(5);
      for (const b of before) expect(b).toMatchObject({ paymentStatus: "UNPAID", onlineDepositCents: 0, copagoCents: CUOTA });

      // ── Card del plan: chip «Seña pendiente» y fila «Seña del plan» ──
      let planCard = await openPlanCard(page, patient.id);
      await expect(planCard.locator('header [data-plan-deposit="pending"]')).toHaveText(PLAN_DEPOSIT_COPY.pendingChip);
      const depRow = planCard.getByTestId("plan-deposit");
      await expect(depRow).toHaveAttribute("data-deposit-status", "PENDING");
      await expect(depRow).toContainText(DC.status.pending(formatARS(SENA), formatARS(SENA)));

      // ── «Cobrar seña»: medio obligatorio y sin preselección (C-AS2) → Efectivo ──
      await depRow.getByRole("button", { name: DC.collect, exact: true }).click();
      const collect = page.getByRole("dialog", { name: UI.collectTitle });
      await expect(collect).toBeVisible();
      await expect(collect.getByRole("radio", { checked: true })).toHaveCount(0);
      const confirmBtn = collect.getByRole("button", { name: UI.collectConfirm(SENA) });
      await confirmBtn.click();
      await expect(collect.getByText(UI.methodRequired)).toBeVisible();
      await collect.getByRole("radio", { name: /Efectivo/ }).check();
      await confirmBtn.click();
      await expect(page.getByText(UI.collected(SENA))).toBeVisible();
      await expect(collect).toBeHidden();
      await expect
        .poll(() => withDb((db) => depositOf(db, program.id)))
        .toMatchObject({ status: "PAID", paidVia: "MANUAL", paymentMethod: "CASH", collectedById: f.owner.id, amountCents: SENA });
      // D-CF6-B5: cubre la primera sesión entera (cuota = seña) y nada más.
      const after = await withDb((db) => planBookingsMoney(db, program.id));
      expect(after[0]).toMatchObject({ paymentStatus: "PAID", onlineDepositCents: CUOTA });
      for (const b of after.slice(1)) expect(b).toMatchObject({ paymentStatus: "UNPAID", onlineDepositCents: 0 });

      await expect(depRow).toHaveAttribute("data-deposit-status", "PAID");
      await expect(depRow).toContainText(DC.status.paidManual(formatARS(SENA)));
      await expect(planCard.locator('header [data-plan-deposit="pending"]')).toHaveCount(0);
      const allocations = planCard.locator('[data-testid="plan-allocations"] li');
      await expect(allocations).toHaveCount(1);
      await expect(allocations.first()).toHaveAttribute("data-booking", after[0].id);
      await expect(allocations.first()).toContainText(UI.covered);

      // ── Caja del día: la seña UNA vez (las asignaciones no son plata nueva, C-PSM10) ──
      await page.goto("/caja");
      await expect(page.getByRole("heading", { level: 1, name: "Caja" })).toBeVisible();
      const rows = page.locator("tbody tr");
      await expect(rows).toHaveCount(1);
      await expect(rows.first()).toContainText("1 cobro");
      const rowTotal = rows.first().locator('td[data-label="Total"]');
      await expect(rowTotal).toHaveText(arsRe(SENA));
      expect(centsOfText((await rowTotal.textContent()) ?? "")).toBe(SENA);

      // ── «Anular cobro» (useConfirm ANTES de escribir): los turnos vuelven a «por cobrar» ──
      planCard = await openPlanCard(page, patient.id);
      const depRow2 = planCard.getByTestId("plan-deposit");
      await depRow2.getByRole("button", { name: DC.uncollect, exact: true }).click();
      const uncollect = confirmDialog(page, UI.uncollectTitle);
      await expect(uncollect).toBeVisible();
      await uncollect.getByRole("button", { name: DC.uncollect, exact: true }).click();
      await expect(page.getByText(UI.uncollected)).toBeVisible();
      await expect.poll(async () => (await withDb((db) => depositOf(db, program.id)))?.status).toBe("PENDING");
      for (const b of await withDb((db) => planBookingsMoney(db, program.id))) expect(b).toMatchObject({ paymentStatus: "UNPAID", onlineDepositCents: 0 });
      await expect(depRow2).toHaveAttribute("data-deposit-status", "PENDING");
      await expect(planCard.locator('header [data-plan-deposit="pending"]')).toHaveText(PLAN_DEPOSIT_COPY.pendingChip);

      await page.goto("/caja");
      await expect(page.getByRole("heading", { level: 1, name: "Caja" })).toBeVisible();
      await expect(page.locator('tbody td[data-label="Total"]').filter({ hasText: arsRe(SENA) })).toHaveCount(0);

      // ── «Perdonar seña» (useConfirm) → WAIVED `manual`, sin botones ──
      planCard = await openPlanCard(page, patient.id);
      const depRow3 = planCard.getByTestId("plan-deposit");
      await depRow3.getByRole("button", { name: DC.waive, exact: true }).click();
      const waive = confirmDialog(page, UI.waiveTitle);
      await expect(waive).toBeVisible();
      await waive.getByRole("button", { name: DC.waive, exact: true }).click();
      await expect(page.getByText(UI.waived)).toBeVisible();
      await expect.poll(() => withDb((db) => depositOf(db, program.id))).toMatchObject({ status: "WAIVED", waiveReason: "manual" });
      await expect(depRow3).toHaveAttribute("data-deposit-status", "WAIVED");
      await expect(depRow3).toContainText(DC.status.waived.manual(formatARS(SENA)));
      await expect(depRow3.getByRole("button")).toHaveCount(0);
      await expect(planCard.locator('header [data-plan-deposit="pending"]')).toHaveCount(0);
    } finally {
      await s.ctx.close();
    }
  } finally {
    await withDb((db) => deleteAusTenant(db, fx));
  }
});

test("[CF6-PSM-E2E2] Ausente en un turno de plan desde el drawer → pregunta con la línea del plan → «Cobrar» → sección del cargo y «Debe del plan»", async ({ browser }) => {
  test.setTimeout(240_000);
  let fx: AusTenant | null = null;
  try {
    fx = await withDb((db) => createAusTenant(db, "Multa"));
    const f = fx;
    const seeded = await withDb(async (db) => {
      const ruleId = await seedPlanPolicyRule(db, f, { depositKind: "NONE", feeKind: "FIXED", feeFixedCents: FEE, feeOnNoShow: true, chargeViaMp: false });
      const p1 = await addAusPatient(db, f, { firstName: "Leo", lastName: "Ausente Plan PSM" });
      const plan = await seedPlan(db, f, { patientId: p1.id, title: "Plan con multa", sessions: 4, past: 1, pastHour: 9, planRuleId: ruleId });
      const p2 = await addAusPatient(db, f, { firstName: "Ema", lastName: "Viejo Plan PSM" });
      const old = await seedPlan(db, f, { patientId: p2.id, title: "Plan viejo", sessions: 2, past: 1, pastHour: 11, futureHour: 12, planRuleId: null });
      return { ruleId, p1, plan, p2, old };
    });
    const { ruleId, p1, plan, p2, old } = seeded;
    const s = await staffLogin(browser, f.owner);
    const page = s.page;
    try {
      // Antes: sin cargos, no hay «Debe del plan» (sería igual a «Falta pagar»).
      let card = await openPlanCard(page, p1.id);
      await expect(card.locator('[data-balance="owed"]')).toHaveCount(0);
      const dueCents = centsOfText((await card.locator('[data-p3="due"] dd').textContent()) ?? "");
      expect(dueCents).toBe(4 * CUOTA);

      // ── Drawer › Ausente → la pregunta con la foto del plan y la línea de C-PSM8 → «Cobrar» ──
      const drawer = await openDrawer(page, plan.at[0], p1.lastName);
      await drawer.getByRole("button", { name: "Ausente", exact: true }).click();
      const ask = confirmDialog(page, BOOKING_FEE_COPY.promptTitle(FEE));
      await expect(ask).toBeVisible();
      await expect(ask).toContainText(BOOKING_FEE_COPY.promptPlanDebt(false));
      await ask.getByRole("button", { name: BOOKING_FEE_COPY.charge, exact: true }).click();
      await expect(ask).toBeHidden();
      await expect
        .poll(() =>
          withDb((db) =>
            db.bookingFee.findMany({
              where: { bookingId: plan.bookingIds[0] },
              select: { status: true, kind: true, amountCents: true, planRuleId: true, ruleId: true, depositAppliedCents: true, origin: true },
            })
          )
        )
        .toEqual([{ status: "PENDING", kind: "NO_SHOW", amountCents: FEE, planRuleId: ruleId, ruleId: null, depositAppliedCents: 0, origin: "STAFF" }]);
      // La ausencia no toca la cuota del turno ni la sesión (D-CF6-B10).
      expect(
        await withDb((db) =>
          db.booking.findUniqueOrThrow({ where: { id: plan.bookingIds[0] }, select: { status: true, paymentStatus: true, copagoCents: true, programId: true, sessionId: true } })
        )
      ).toMatchObject({ status: "NO_SHOW", paymentStatus: "UNPAID", copagoCents: CUOTA, programId: plan.programId });

      // ── Reabrir: la sección del cargo se monta en un turno de plan (INT-W3, C-PSM9) ──
      const drawer2 = await openDrawer(page, plan.at[0], p1.lastName);
      const feeRow = drawer2.locator('[data-fee-section] [data-fee-status="PENDING"]');
      await expect(feeRow).toBeVisible({ timeout: 20_000 });
      await expect(feeRow).toContainText(`${BOOKING_FEE_COPY.kindLabel.NO_SHOW} ·`);
      await expect(feeRow).toContainText(arsRe(FEE));
      await expect(feeRow.locator('[data-fee-action="collect"]')).toBeVisible();

      // ── «Debe del plan» = Falta pagar + el cargo; el panel dice la parte de los cargos ──
      card = await openPlanCard(page, p1.id);
      const owed = card.locator('[data-balance="owed"]');
      await expect(owed).toBeVisible();
      await expect(owed).toContainText(UI.debt);
      expect(centsOfText((await owed.locator("dd").textContent()) ?? "")).toBe(dueCents + FEE);
      await expect(card.getByTestId("plan-fees-owed")).toHaveText(DC.feesOwed(formatARS(FEE)));
      // El cargo no es «Pagado» del plan: Falta pagar sigue igual.
      expect(centsOfText((await card.locator('[data-p3="due"] dd').textContent()) ?? "")).toBe(dueCents);

      // ── Control (QA 7): un plan viejo, sin foto, no pregunta ni crea cargo ──
      const drawer3 = await openDrawer(page, old.at[0], p2.lastName);
      await drawer3.getByRole("button", { name: "Ausente", exact: true }).click();
      await expect
        .poll(() => withDb((db) => db.booking.findUniqueOrThrow({ where: { id: old.bookingIds[0] }, select: { status: true } })))
        .toEqual({ status: "NO_SHOW" });
      await expect(page.getByRole("dialog", { name: /^¿Cobrar cargo por ausencia/ })).toHaveCount(0);
      expect(await withDb((db) => db.bookingFee.count({ where: { bookingId: old.bookingIds[0] } }))).toBe(0);
    } finally {
      await s.ctx.close();
    }
  } finally {
    await withDb((db) => deleteAusTenant(db, fx));
  }
});

test("[CF6-PSM-E2E3] «Aplicar la regla vigente» en un plan sin regla: Volver no escribe, rule-changed rechaza, aplicar deja la foto sin seña", async ({ browser }) => {
  test.setTimeout(240_000);
  let fx: AusTenant | null = null;
  try {
    fx = await withDb((db) => createAusTenant(db, "Aplicar"));
    const f = fx;
    const { patient, old } = await withDb(async (db) => {
      const patient = await addAusPatient(db, f, { firstName: "Iris", lastName: "Sin Regla PSM" });
      // El plan se crea ANTES de la regla: queda sin foto (`planRuleId` NULL).
      const old = await seedPlan(db, f, { patientId: patient.id, title: "Plan anterior", sessions: 3, planRuleId: null });
      return { patient, old };
    });
    await withDb((db) =>
      seedPlanPolicyRule(db, f, { depositKind: "PERCENT", depositPercentBps: 2_000, feeKind: "FIXED", feeFixedCents: FEE, feeOnNoShow: true, feeOnLateCancel: true })
    );
    const programRule = () => withDb((db) => db.treatmentProgram.findUniqueOrThrow({ where: { id: old.programId }, select: { planRuleId: true } }));
    const s = await staffLogin(browser, f.owner);
    const page = s.page;
    try {
      const card = await openPlanCard(page, patient.id);
      const apply = card.getByTestId("plan-apply-rule");
      await expect(apply).toBeVisible({ timeout: 20_000 });
      // Sin foto no hay seña que pedir (C-PSM16 no la crea).
      await expect(card.getByTestId("plan-deposit")).toHaveCount(0);

      // «Volver»: nada.
      await apply.getByRole("button", { name: UI.applyButton }).click();
      let dlg = confirmDialog(page, UI.applyTitle);
      await expect(dlg).toBeVisible();
      await expect(dlg).toContainText(UI.applyMessage(FEE));
      await dlg.getByRole("button", { name: "Volver" }).click();
      await expect(dlg).toBeHidden();
      expect((await programRule()).planRuleId).toBeNull();

      // La regla cambia MIENTRAS se confirma → `rule-changed`, sin escribir.
      await apply.getByRole("button", { name: UI.applyButton }).click();
      dlg = confirmDialog(page, UI.applyTitle);
      await expect(dlg).toContainText(UI.applyMessage(FEE));
      const newRuleId = await withDb((db) =>
        seedPlanPolicyRule(db, f, { depositKind: "PERCENT", depositPercentBps: 2_000, feeKind: "FIXED", feeFixedCents: PSM_CENTS.feeNew, feeOnNoShow: true, feeOnLateCancel: true })
      );
      await dlg.getByRole("button", { name: "Aplicar", exact: true }).click();
      await expect(page.getByText(UI.applyChanged).first()).toBeVisible();
      expect((await programRule()).planRuleId).toBeNull();

      // Otra vez, con el monto nuevo (el panel volvió a leer la regla).
      await apply.getByRole("button", { name: UI.applyButton }).click();
      dlg = confirmDialog(page, UI.applyTitle);
      await expect(dlg).toContainText(UI.applyMessage(PSM_CENTS.feeNew));
      await dlg.getByRole("button", { name: "Aplicar", exact: true }).click();
      await expect(page.getByText(UI.applyDone)).toBeVisible();
      await expect.poll(async () => (await programRule()).planRuleId).toBe(newRuleId);
      expect(await withDb((db) => db.planDeposit.count({ where: { programId: old.programId } }))).toBe(0);
      await expect(card.getByTestId("plan-apply-rule")).toHaveCount(0);
    } finally {
      await s.ctx.close();
    }
  } finally {
    await withDb((db) => deleteAusTenant(db, fx));
  }
});

test("[CF6-PSM-E2E4] portal: Inicio y Pagos con la seña del plan, cargo una vez, sin seña por turno de plan → «Pagar la seña» con el MP falso @390", async ({ browser }) => {
  test.setTimeout(300_000);
  let fx: AusTenant | null = null;
  let user: User | null = null;
  try {
    fx = await withDb((db) => createAusTenant(db, "Portal Sena"));
    const f = fx;
    const staff = await staffLogin(browser, f.owner);
    try {
      await connectSellerViaUi(staff.page, f);
    } finally {
      await staff.ctx.close();
    }
    const seeded = await withDb(async (db) => {
      // Seña por turno del consultorio (para los turnos sueltos) y la regla del plan con Mercado Pago.
      await setDeposit(db, f, { mode: "OPTIONAL", percentBps: 3_000 });
      const ruleId = await seedPlanPolicyRule(db, f, {
        depositKind: "PERCENT",
        depositPercentBps: 2_000,
        feeKind: "FIXED",
        feeFixedCents: FEE,
        feeOnNoShow: true,
        chargeViaMp: true,
      });
      user = await createPortalUser(db, "Nora", "Portal PSM");
      const p = await addAusPatient(db, f, { firstName: "Nora", lastName: "Portal PSM", userId: user.id, email: user.email });
      const plan = await seedPlan(db, f, { patientId: p.id, title: "Plan de rodilla", sessions: 5, past: 1, planRuleId: ruleId, depositCents: SENA });
      // El turno de ayer quedó Ausente con su cargo de plan PENDING (como lo deja «Cobrar» del staff).
      const feeId = await seedPlanFee(db, f, { bookingId: plan.bookingIds[0], patientId: p.id, planRuleId: ruleId, cents: FEE });
      const looseId = await addAusBooking(db, f, { patientId: p.id, at: arAt(arDay(2), 15), copagoCents: CUOTA });
      return { ruleId, plan, feeId, looseId };
    });
    const { plan, feeId, looseId } = seeded;
    const home = `/portal/c/${encodeURIComponent(f.slug)}`;

    const { ctx, page } = await portalLogin(browser, user!);
    try {
      // ── Inicio: la seña en fila aparte (C-PSM13) ──
      await page.goto(home);
      const homeDeposit = page.locator("[data-home-deposit]");
      await expect(homeDeposit).toBeVisible();
      await expect(homeDeposit).toHaveText(PLAN_DEPOSIT_COPY.homePending(SENA));

      // ── Pagos: «Seña del plan» con «Pagar la seña», el cargo UNA vez, sin seña por turno de plan ──
      await page.goto(`${home}/pagos`);
      const planCard = page.locator(`[data-plan-card="${plan.programId}"]`);
      await expect(planCard).toBeVisible();
      const depBlock = planCard.locator('[data-plan-deposit="online"]');
      await expect(depBlock).toBeVisible();
      await expect(depBlock).toContainText(PLAN_DEPOSIT_COPY.row);
      await expect(depBlock).toContainText(arsRe(SENA));
      await expect(depBlock.getByRole("button", { name: PLAN_DEPOSIT_COPY.pay })).toBeVisible();
      // El cargo del turno de plan sale en «Cargos», una vez, y no dentro de la tarjeta del plan.
      await expect(page.locator("[data-fees] [data-fee]")).toHaveCount(1);
      await expect(page.locator(`[data-fees] [data-fee="${feeId}"]`)).toContainText(arsRe(FEE));
      await expect(planCard).not.toContainText(arsRe(FEE));
      // Control positivo: el turno suelto ofrece la seña por turno.
      expect(await turnChoices(page, looseId)).toContain(`turno:${looseId}:DEPOSIT`);
      // Un turno de plan (PER_BOOKING) se paga por su cuota, nunca con seña por turno (C-PSM6).
      const nextPlanBooking = plan.bookingIds[1];
      await expect(page.locator(`[data-pay-sheet="turno-${nextPlanBooking}"]`)).toBeVisible();
      const planChoices = await turnChoices(page, nextPlanBooking);
      expect(planChoices.length).toBeGreaterThan(0);
      expect(planChoices.filter((v) => v.endsWith(":DEPOSIT"))).toEqual([]);

      // ── «Pagar la seña» → MP falso → aprobado ──
      await depBlock.getByRole("button", { name: PLAN_DEPOSIT_COPY.pay }).click();
      const sheet = page.getByRole("dialog", { name: PLAN_DEPOSIT_COPY.pay });
      await expect(sheet).toBeVisible();
      expect(await sheetChoices(sheet)).toEqual([`sena:${plan.programId}`]);
      await sheet.getByRole("button", { name: "Ir a Mercado Pago" }).click();
      await simulateOnFakeCheckout(page, "Simular pago aprobado");
      await page.waitForURL(/\/pagar\/[^/?]+/);
      await expect(page.getByRole("heading", { level: 1, name: "¡Pago recibido!" })).toBeVisible({ timeout: 30_000 });

      // El webhook salda la seña con ESE pago del plan (C-PSM5).
      await expect.poll(() => withDb((db) => depositOf(db, plan.programId)), { timeout: 20_000 }).toMatchObject({ status: "PAID", paidVia: "ONLINE" });
      const dep = (await withDb((db) => depositOf(db, plan.programId)))!;
      const charge = await withDb((db) =>
        db.onlineCharge.findUniqueOrThrow({ where: { id: dep.paidChargeId! }, select: { status: true, amountCents: true, programId: true, bookingId: true, concept: true } })
      );
      expect(charge).toMatchObject({ status: "PAID", amountCents: SENA, programId: plan.programId, bookingId: null });
      // PHI: el concepto no nombra el plan ni el servicio.
      expect(charge.concept).not.toContain("rodilla");
      expect(charge.concept).not.toContain(f.serviceA.name);

      // El portal deja de pedirla.
      await page.goto(home);
      await expect(page.locator("[data-home-deposit]")).toHaveCount(0);
      await page.goto(`${home}/pagos`);
      await expect(page.locator(`[data-plan-card="${plan.programId}"]`)).toBeVisible();
      await expect(page.locator(`[data-plan-card="${plan.programId}"] [data-plan-deposit]`)).toHaveCount(0);
    } finally {
      await ctx.close();
    }
  } finally {
    await withDb((db) => deleteAusTenant(db, fx, [user]));
  }
});

// PSM-E2E-H1 (handoff «PSM-E2E → ZF2»): el server arma el aviso del plan (`policyNotice = [«Si no venís…»]`, una sola
// línea, `[CF6-PSM-PORT2]` verde) pero `PolicyNotice` del detalle (`app/(portal)/portal/c/[slug]/turnos/[id]/page.tsx:178`)
// saltea SIEMPRE la línea 0 (la de los plazos de `bookingPolicyNotice`): en un turno de plan no se ve nada. Corrida
// del 18-nov: el control del turno suelto pasa y `[data-policy-notice]` del turno de plan no existe. Afirma lo correcto;
// ZF2 lo da vuelta a `test(` con el arreglo.
test.fixme("[CF6-PSM-E2E5] portal: el detalle de un turno de plan muestra el aviso del plan, no el del turno @390", async ({ browser }) => {
  test.setTimeout(180_000);
  let fx: AusTenant | null = null;
  let user: User | null = null;
  try {
    fx = await withDb((db) => createAusTenant(db, "Aviso Plan"));
    const f = fx;
    const { plan, looseId } = await withDb(async (db) => {
      // La política por turno del consultorio dice «seña» y «multa» por turno: un turno de plan no la tiene que mostrar.
      await setDeposit(db, f, { mode: "OPTIONAL", percentBps: 3_000 });
      const ruleId = await seedPlanPolicyRule(db, f, { depositKind: "NONE", feeKind: "FIXED", feeFixedCents: FEE, feeOnNoShow: true });
      user = await createPortalUser(db, "Olga", "Aviso PSM");
      const p = await addAusPatient(db, f, { firstName: "Olga", lastName: "Aviso PSM", userId: user.id, email: user.email });
      const plan = await seedPlan(db, f, { patientId: p.id, title: "Plan de hombro", sessions: 2, planRuleId: ruleId });
      const looseId = await addAusBooking(db, f, { patientId: p.id, at: arAt(arDay(3), 15), copagoCents: CUOTA });
      return { plan, looseId };
    });
    const { ctx, page } = await portalLogin(browser, user!);
    try {
      const detail = (id: string) => `/portal/c/${encodeURIComponent(f.slug)}/turnos/${id}`;
      // Control: el turno suelto muestra la política del turno (seña).
      await page.goto(detail(looseId));
      await expect(page.locator("[data-booking-detail]")).toBeVisible();
      await expect(page.locator("[data-policy-notice]")).toContainText(/seña/i);

      await page.goto(detail(plan.bookingIds[0]));
      await expect(page.locator("[data-booking-detail]")).toBeVisible();
      const notice = page.locator("[data-policy-notice]");
      await expect(notice).toHaveText(UI.portalNotice(FEE));
      await expect(notice).not.toContainText(/seña/i);
    } finally {
      await ctx.close();
    }
  } finally {
    await withDb((db) => deleteAusTenant(db, fx, [user]));
  }
});
