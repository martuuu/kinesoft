import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import { ownerClient, uniqueSuffix } from "../helpers/tenant-factory";
import { LEGAL_VERSION } from "../../lib/legal";
import { addPlanBooking, addPlanSession } from "../helpers/plan-factory";
import { arAt, arDay, createCfTenant, deleteCfTenant, type CfTenant } from "./support/cf";
import { blockExternal, loginAs } from "./support/plans";
import { simulateOnFakeCheckout } from "./support/mp";
import { E2E_BASE_URL, E2E_PASSWORD, E2E_STATE_DIR, E2E_USERS_FILE } from "./support/e2e-constants.mjs";

/**
 * [PP-UI-PAY-E] Pestaña «Pagos» del portal de punta a punta contra el server de la suite (GoTrue falso, Mercado Pago
 * FALSO del mismo proceso, Docker local; nada contra prod, nada de seeds):
 *
 *   paciente con cuenta → /portal/c/<slug>/pagos (390) → «Para pagar» → hoja con seña y resto → «Pagar la seña» → Ir a
 *   Mercado Pago (form POST → 303) → simulador aprueba → /pagar/<token> «¡Pago recibido!» → «Volver a <Consultorio>»
 *   (H-PAY-2) → Pagos con el pago en el historial → «Pagar el plan» (modo TOTAL) → simulador → plan con «Falta pagar
 *   $ 0» → comprobante. Capturas a 390 y 1024 para comparar con `design_source/pp0/consultorio.html#pagos`.
 *
 * Consultorio PROPIO (`support/cf.ts`, Kinesiología con Planes) con su vendedor del simulador (el 2, como STAFF3 y
 * cf5-cobros: el 1 lo fuerzan otras specs). La cuenta de Mercado Pago se conecta por la UI del staff (el store del
 * simulador vive en el proceso del server). Efecto afirmado en las filas (`OnlineCharge`).
 *
 * Capturas: `PP_UI_PAY_SHOTS=<dir>` (default `tests/e2e/.results/pp-ui-pay`).
 */
const SHOTS = process.env.PP_UI_PAY_SHOTS ?? resolve("tests/e2e/.results/pp-ui-pay");
const SELLER_LABEL = "Vendedor de prueba 2";
const SENA = 300_000; // $ 3.000
const COPAGO = 1_000_000; // $ 10.000
const CUOTA = 500_000; // $ 5.000 por sesión

type User = { id: string; email: string; password: string; fullName: string };

let fx: CfTenant | null = null;
let user: User | null = null;
let looseId = "";
let programId = "";

test.describe.configure({ mode: "serial" });

async function withDb<T>(fn: (db: PrismaClient) => Promise<T>): Promise<T> {
  const db = ownerClient();
  try {
    return await fn(db);
  } finally {
    await db.$disconnect();
  }
}

function readUsers(): User[] {
  try {
    return JSON.parse(readFileSync(E2E_USERS_FILE, "utf8")) as User[];
  } catch {
    return [];
  }
}

test.beforeAll(async () => {
  await withDb(async (db) => {
    fx = await createCfTenant(db, { saasPlan: "CLINICA", vertical: "KINESIOLOGY" });
    await db.tenant.update({ where: { id: fx.tenantId }, data: { name: "Kine Pagos E2E", whatsapp: "+5491122223333", phone: "011 4444-5555" } });
    await db.bookingPaymentPolicy.upsert({
      where: { tenantId: fx.tenantId },
      create: { tenantId: fx.tenantId, mode: "OPTIONAL", chargeKind: "FIXED", fixedCents: SENA, useClinicAccount: false, updatedByUserId: fx.owner.id, planPaymentMode: "TOTAL" },
      update: { mode: "OPTIONAL", chargeKind: "FIXED", fixedCents: SENA, useClinicAccount: false, planPaymentMode: "TOTAL" },
    });
    const id = `test-user-ppuipay-${uniqueSuffix()}`;
    user = { id, email: `${id}@test.local`, password: E2E_PASSWORD, fullName: "Ana Pagos" };
    await db.userProfile.create({ data: { id, email: user.email, fullName: user.fullName } });
    await db.patientUserProfile.create({ data: { userId: id, firstName: "Ana", lastName: "Pagos", termsVersion: LEGAL_VERSION, termsAcceptedAt: new Date() } });
    const p = await db.patient.create({ data: { tenantId: fx.tenantId, firstName: "Ana", lastName: "Pagos", email: user.email, userId: id }, select: { id: true } });
    const t = { tenantId: fx.tenantId, practitionerId: fx.practitionerId, serviceId: fx.serviceA.id } as Parameters<typeof addPlanBooking>[1];
    looseId = await addPlanBooking(db, t, { patientId: p.id, scheduledFor: arAt(arDay(5), 10), copagoCents: COPAGO });
    const program = await db.treatmentProgram.create({
      data: {
        tenantId: fx.tenantId,
        patientId: p.id,
        practitionerId: fx.practitionerId,
        serviceId: fx.serviceA.id,
        discipline: "KINESIOLOGY",
        title: "Rehabilitación de rodilla",
        totalSessions: 2,
        startDate: new Date(),
        pricingMode: "PER_SESSION",
        pricePerSessionCents: CUOTA,
      },
      select: { id: true },
    });
    programId = program.id;
    for (const [i, days] of [9, 16].entries()) {
      const scheduledFor = arAt(arDay(days), 11);
      const sessionId = await addPlanSession(db, program.id, { index: i + 1, practitionerId: fx.practitionerId, scheduledFor, priceCents: CUOTA });
      await addPlanBooking(db, t, { programId: program.id, sessionId, patientId: p.id, scheduledFor, copagoCents: CUOTA, pricedByPlan: true });
    }
  });
  writeFileSync(E2E_USERS_FILE, JSON.stringify([...readUsers(), user!], null, 2));
  mkdirSync(SHOTS, { recursive: true });
});

test.afterAll(async () => {
  await withDb(async (db) => {
    if (process.env.E2E_KEEP_DATA !== "1") await deleteCfTenant(db, fx);
    if (user) {
      await db.patientUserProfile.deleteMany({ where: { userId: user.id } }).catch(() => {});
      await db.userProfile.deleteMany({ where: { id: user.id } }).catch(() => {});
    }
  });
  if (user) {
    if (existsSync(E2E_USERS_FILE)) writeFileSync(E2E_USERS_FILE, JSON.stringify(readUsers().filter((u) => u.id !== user!.id), null, 2));
    rmSync(resolve(E2E_STATE_DIR, `qa-session-${user.id}.json`), { force: true });
  }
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

async function portalLogin(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({
    baseURL: E2E_BASE_URL,
    storageState: { cookies: [], origins: [] },
    locale: "es-AR",
    timezoneId: "America/Argentina/Buenos_Aires",
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    // Integrador de W4: IP propia (molde de `tests/e2e/support/pv.ts`). El login tiene rate limit por IP (10/min) en
    // memoria del único server de la suite; con las specs de portal de W4 (hub, perfil, CLI, TRT, portal) delante, en la
    // corrida completa este login caía en `/login?error=rate_limited`. Rango privado: nunca una IP real.
    extraHTTPHeaders: { "x-forwarded-for": `10.28.${(process.pid % 250) + 1}.1` },
  });
  await blockExternal(ctx);
  const page = await ctx.newPage();
  await page.goto("/login?next=/portal");
  await page.getByLabel("Email").fill(user!.email);
  await page.getByLabel("Contraseña", { exact: true }).fill(user!.password);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await page.waitForURL((u) => u.pathname.startsWith("/portal"));
  return { ctx, page };
}

const shot = (page: Page, name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });

test("[PP-UI-PAY-E1] pagar una seña desde Pagos y pagar el plan con el MP falso; «Volver a <Consultorio>» (390 y 1024)", async ({ browser }) => {
  test.setTimeout(240_000);
  const staff = await loginAs(browser, fx!.owner);
  try {
    await connectSellerViaUi(staff.page);
  } finally {
    await staff.ctx.close();
  }

  const { ctx, page } = await portalLogin(browser);
  const pagos = `/portal/c/${encodeURIComponent(fx!.slug)}/pagos`;
  try {
    // ── Pagos (390): estado de cuenta P3, plan TOTAL, «Para pagar» con el turno suelto ──
    await page.goto(pagos);
    await expect(page.getByRole("heading", { name: "Pagos", level: 1 })).toBeVisible();
    const card = page.locator(`[data-plan-card="${programId}"]`);
    await expect(card.locator('[data-p3="agreed"]')).toContainText(/\$\s*10\.000/);
    await expect(card.locator('[data-p3="due"]')).toContainText(/\$\s*10\.000/);
    await expect(card.getByRole("button", { name: "Pagar el plan" })).toBeVisible();
    const row = page.locator(`[data-payable="${looseId}"]`);
    await expect(row).toBeVisible();
    await shot(page, "390-pagos");

    // ── Seña: hoja con las dos opciones del server → «Pagar la seña» → Mercado Pago ──
    await row.getByRole("button", { name: /^Pagar el turno del/ }).click();
    const sheet = page.getByRole("dialog", { name: "Pagar el turno" });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByText(/\$\s*3\.000/)).toBeVisible();
    await expect(sheet.getByText(/\$\s*10\.000/)).toBeVisible();
    await sheet.locator(`[data-pay-choice="turno:${looseId}:DEPOSIT"]`).click();
    await shot(page, "390-hoja-sena");
    await sheet.getByRole("button", { name: "Ir a Mercado Pago" }).click();
    await simulateOnFakeCheckout(page, "Simular pago aprobado");
    await page.waitForURL(/\/pagar\/[^/?]+/);
    await expect(page.getByRole("heading", { level: 1, name: "¡Pago recibido!" })).toBeVisible({ timeout: 30_000 });
    await shot(page, "390-pagar-recibido");
    const deposit = await withDb((db) =>
      db.onlineCharge.findFirstOrThrow({ where: { tenantId: fx!.tenantId, bookingId: looseId, kind: "DEPOSIT" }, select: { status: true, amountCents: true, idempotencyKey: true, createdByUserId: true } })
    );
    expect(deposit).toMatchObject({ status: "PAID", amountCents: SENA, createdByUserId: user!.id });
    expect(deposit.idempotencyKey).toMatch(new RegExp(`^portal:${looseId}:DEPOSIT:`));

    // H-PAY-2: «Volver a <Consultorio>» lleva a Pagos, con el pago en el historial.
    await page.getByRole("link", { name: "Volver a Kine Pagos E2E" }).click();
    await page.waitForURL((u) => u.pathname === pagos);
    await expect(page.getByText(/Seña del turno del/).first()).toBeVisible();

    // ── Pagar el plan (TOTAL): una opción, el monto del server ──
    await card.getByRole("button", { name: "Pagar el plan" }).click();
    const planSheet = page.getByRole("dialog", { name: "Pagar el plan" });
    await expect(planSheet).toBeVisible();
    await expect(planSheet.getByText("Vas a pagar")).toBeVisible();
    await shot(page, "390-hoja-plan");
    await planSheet.getByRole("button", { name: "Ir a Mercado Pago" }).click();
    await simulateOnFakeCheckout(page, "Simular pago aprobado");
    await page.waitForURL(/\/pagar\/[^/?]+/);
    await expect(page.getByRole("heading", { level: 1, name: "¡Pago recibido!" })).toBeVisible({ timeout: 30_000 });
    const planCharge = await withDb((db) =>
      db.onlineCharge.findFirstOrThrow({ where: { tenantId: fx!.tenantId, programId }, select: { id: true, status: true, amountCents: true, kind: true, bookingId: true } })
    );
    expect(planCharge).toMatchObject({ status: "PAID", amountCents: 2 * CUOTA, kind: "FREE", bookingId: null });
    await page.getByRole("link", { name: "Volver a Kine Pagos E2E" }).click();
    await page.waitForURL((u) => u.pathname === pagos);
    await expect(card.locator('[data-p3="due"]')).toContainText(/\$\s*0/);
    await expect(card.getByRole("button", { name: "Pagar el plan" })).toHaveCount(0);
    await shot(page, "390-pagos-pagado");

    // ── Comprobante ──
    await page.goto(`${pagos}/${planCharge.id}`);
    await expect(page.locator('[data-receipt="PAID"]')).toBeVisible();
    await shot(page, "390-comprobante");

    // ── Escritorio (1024): dos columnas por container query (PP0-g) ──
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto(pagos);
    await expect(page.getByRole("heading", { name: "Pagos", level: 1 })).toBeVisible();
    await shot(page, "1024-pagos");
    await page.goto(`${pagos}/${planCharge.id}`);
    await shot(page, "1024-comprobante");

    // §5.5: el link viejo del estado de cuenta lleva a Pagos.
    await page.goto(`/portal/c/${encodeURIComponent(fx!.slug)}/cuenta`);
    await page.waitForURL((u) => u.pathname === pagos);
  } finally {
    await ctx.close();
  }
});
