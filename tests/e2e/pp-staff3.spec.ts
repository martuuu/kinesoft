import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { PrismaClient } from "@prisma/client";
import { ownerClient } from "../helpers/tenant-factory";
import { addPlanBooking, addPlanSession } from "../helpers/plan-factory";
import { arAt, arDay, createCfTenant, deleteCfTenant, type CfTenant } from "./support/cf";
import { blockExternal, loginAs } from "./support/plans";
import { simulateOnFakeCheckout } from "./support/mp";

/**
 * [PP-STAFF3-E] Pago del plan desde el staff (C-PP-M5; plan §33 §5.5 W4), de punta a punta contra el server de la suite
 * (GoTrue falso, Mercado Pago FALSO del mismo proceso, Docker local; nada contra prod, nada de seeds):
 *
 *   perfil del paciente → Planes → card del plan → «Pagos del plan» (P3) → «Link de pago del plan» → «Generar link» →
 *   el paciente lo abre anónimo a 390 y paga con el simulador → la card muestra los 2 turnos «Pagado con el plan» →
 *   /cobros lo lista UNA vez como «Pago del plan» con «Ver turnos cubiertos» (2) → /caja del día lo cuenta UNA vez
 *   («Pagos de planes cobrados $ 10.000»).
 *
 * Consultorio PROPIO (`support/cf.ts`, Clínica · Kinesiología, con módulo Planes) con su propio vendedor del simulador
 * (el 2, como `cf5-cobros`; este archivo no fuerza reconexión). El plan se arma por insert (la factory de planes de la
 * integración): el alta por el editor la cubren `plan.spec` y los tests de render.
 *
 * Capturas a 1024 y 390 en `E2E_SHOTS_DIR` si está definida (la sesión las guarda en su scratchpad): no se escriben en
 * el repo.
 */

const SELLER_LABEL = "Vendedor de prueba 2";
const CUOTA = 500_000; // $ 5.000 por sesión
const SHOTS = process.env.E2E_SHOTS_DIR ?? null;

let fx: CfTenant | null = null;
let plan: { programId: string; bookingIds: string[] } | null = null;

test.describe.configure({ mode: "serial" });

async function withDb<T>(fn: (db: PrismaClient) => Promise<T>): Promise<T> {
  const db = ownerClient();
  try {
    return await fn(db);
  } finally {
    await db.$disconnect();
  }
}

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const [w, h] of [
    [1024, 768],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.screenshot({ path: join(SHOTS, `${name}@${w}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 1366, height: 768 });
}

test.beforeAll(async () => {
  await withDb(async (db) => {
    fx = await createCfTenant(db, { saasPlan: "CLINICA", vertical: "KINESIOLOGY", patients: [{ firstName: "Paula", lastName: "Plan Pago E2E" }] });
    const t = { tenantId: fx.tenantId, practitionerId: fx.practitionerId, serviceId: fx.serviceA.id } as Parameters<typeof addPlanBooking>[1];
    const program = await db.treatmentProgram.create({
      data: {
        tenantId: fx.tenantId,
        patientId: fx.patients[0].id,
        practitionerId: fx.practitionerId,
        serviceId: fx.serviceA.id,
        discipline: "KINESIOLOGY",
        title: "Plan de prueba",
        totalSessions: 2,
        startDate: new Date(),
        pricingMode: "PER_SESSION",
        pricePerSessionCents: CUOTA,
      },
      select: { id: true },
    });
    const bookingIds: string[] = [];
    for (const [i, days] of [3, 10].entries()) {
      const scheduledFor = arAt(arDay(days), 10);
      const sessionId = await addPlanSession(db, program.id, { index: i + 1, practitionerId: fx.practitionerId, scheduledFor, priceCents: CUOTA });
      bookingIds.push(await addPlanBooking(db, t, { programId: program.id, sessionId, patientId: fx.patients[0].id, scheduledFor, copagoCents: CUOTA, pricedByPlan: true }));
    }
    plan = { programId: program.id, bookingIds };
  });
});

test.afterAll(async () => {
  await withDb((db) => deleteCfTenant(db, fx));
});

async function connectSellerViaUi(page: Page): Promise<void> {
  const active = await withDb((db) =>
    db.mpAccount.findFirst({ where: { tenantId: fx!.tenantId, practitionerId: fx!.practitionerId, status: "ACTIVE" }, select: { id: true } })
  );
  if (active) return;
  await page.goto("/configuracion?tab=mercado-pago");
  const panel = page.locator("[data-my-mp-panel]");
  await panel.getByRole("button", { name: "Conectar Mercado Pago" }).click();
  await page.waitForURL(/\/api\/mp\/fake\/authorization/);
  await page.getByRole("button", { name: `Autorizar como ${SELLER_LABEL}` }).click();
  await page.waitForURL(/\/configuracion/);
  await expect(page.getByText("Listo: tu Mercado Pago quedó conectado.")).toBeVisible();
}

async function anonContext(browser: Browser): Promise<BrowserContext> {
  const ctx = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    locale: "es-AR",
    timezoneId: "America/Argentina/Buenos_Aires",
  });
  await blockExternal(ctx);
  return ctx;
}

test("[PP-STAFF3-E1] link del plan → pago con el MP falso → turnos cubiertos en la card → Cobros y Caja una sola vez", async ({ browser }) => {
  test.setTimeout(180_000);
  const f = fx!;
  const p = plan!;
  const staff = await loginAs(browser, f.owner);
  const page = staff.page;
  try {
    await connectSellerViaUi(page);

    // ── Card del plan: P3 y el panel ────────────────────────────────────────────────────────────────────────────
    await page.goto(`/pacientes/${f.patients[0].id}?tab=planes&programa=${p.programId}`);
    const section = page.getByTestId("plan-payments");
    await expect(section).toBeVisible({ timeout: 30_000 });
    await expect(section.locator('[data-p3="agreed"]')).toContainText(/\$\s*10\.000/);
    await expect(section.locator('[data-p3="due"]')).toContainText(/\$\s*10\.000/);
    const panel = section.getByTestId("plan-payments-panel");
    await expect(panel).toBeVisible({ timeout: 30_000 });
    await expect(panel).toContainText("Cobro desde el portal: Por turno (como el consultorio)");
    await shot(page, "01-plan-panel");

    // «Cambiar» el modo → drawer con el radio y dirty-guard → «Total del plan».
    await panel.getByRole("button", { name: "Cambiar" }).click();
    const modeDrawer = page.getByRole("dialog", { name: "Cobro del plan desde el portal" });
    await expect(modeDrawer).toBeVisible();
    await modeDrawer.locator('[data-plan-mode-option="TOTAL"]').click();
    await shot(page, "02-plan-mode-drawer");
    await modeDrawer.getByRole("button", { name: "Guardar" }).click();
    await expect(modeDrawer).toBeHidden();
    await expect(panel).toContainText("Cobro desde el portal: Total del plan");
    expect(await withDb((db) => db.treatmentProgram.findUniqueOrThrow({ where: { id: p.programId }, select: { paymentMode: true } }))).toEqual({ paymentMode: "TOTAL" });

    // «Link de pago del plan» → generar → link listo.
    await panel.getByRole("button", { name: "Link de pago del plan" }).click();
    const linkDrawer = page.getByTestId("plan-link-drawer");
    await expect(linkDrawer).toContainText(/Se cobra lo que falta del plan: \$\s*10\.000/);
    await linkDrawer.getByRole("button", { name: "Generar link" }).click();
    await expect(linkDrawer).toContainText("Link de pago del plan listo.");
    const url = await linkDrawer.getByRole("textbox", { name: "Link de pago del plan" }).inputValue();
    expect(url).toMatch(/\/pagar\/[A-Za-z0-9_-]+$/);
    await shot(page, "03-plan-link-ready");
    await linkDrawer.getByRole("button", { name: "Listo" }).click();

    const charge = await withDb((db) =>
      db.onlineCharge.findFirstOrThrow({ where: { tenantId: f.tenantId, programId: p.programId }, select: { id: true, status: true, amountCents: true, bookingId: true } })
    );
    expect(charge).toMatchObject({ status: "ACTIVE", amountCents: 2 * CUOTA, bookingId: null });
    await expect(panel.getByTestId("plan-live-link")).toBeVisible();

    // ── El paciente paga, anónimo a 390 ─────────────────────────────────────────────────────────────────────────
    const anon = await anonContext(browser);
    try {
      const payer = await anon.newPage();
      const res = await payer.goto(new URL(url).pathname);
      expect(res?.status()).toBe(200);
      await payer.getByRole("link", { name: /Pagar con Mercado Pago/ }).click();
      await simulateOnFakeCheckout(payer, "Simular pago aprobado");
      await payer.waitForURL(/\/pagar\/[^/?]+/);
      await expect(payer.getByRole("heading", { level: 1, name: "¡Pago recibido!" })).toBeVisible({ timeout: 30_000 });
    } finally {
      await anon.close();
    }
    await expect
      .poll(() => withDb(async (db) => (await db.onlineCharge.findUniqueOrThrow({ where: { id: charge.id }, select: { status: true } })).status))
      .toBe("PAID");

    // ── La card: turnos cubiertos, «Falta pagar $ 0» ──────────────────────────────────────────────────────────────
    await page.reload();
    await expect(section.locator('[data-p3="due"]')).toContainText(/\$\s*0/, { timeout: 30_000 });
    const allocs = panel.getByTestId("plan-allocations");
    await expect(allocs.locator("li")).toHaveCount(2);
    await expect(allocs).toContainText("Pagado con el plan");
    await expect(panel.getByRole("button", { name: "Link de pago del plan" })).toHaveCount(0);
    await shot(page, "04-plan-covered");

    // ── /cobros: UNA fila «Pago del plan», con sus turnos ─────────────────────────────────────────────────────────
    await page.goto("/cobros");
    const rows = page.locator(`tr[data-charge="${charge.id}"]`);
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText("Pago del plan");
    await expect(rows).toContainText("Pagado");
    await rows.getByRole("button", { name: "Ver turnos cubiertos" }).click();
    await expect(rows.locator("li")).toHaveCount(2);
    await expect(rows).toContainText(/Cubre turnos por \$\s*10\.000/);
    await shot(page, "05-cobros-plan");

    // ── /caja del día: lo cobrado UNA vez ─────────────────────────────────────────────────────────────────────────
    await page.goto("/caja");
    await expect(page.getByText(/Pagos de planes cobrados \$\s*10\.000/).first()).toBeVisible();
    await expect(page.getByText(/Pagos de planes por realizar \$\s*10\.000/).first()).toBeVisible();
    await shot(page, "06-caja-plan");
  } finally {
    await staff.ctx.close();
  }
});
