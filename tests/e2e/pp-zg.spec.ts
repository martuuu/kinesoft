import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import { ownerClient, uniqueSuffix } from "../helpers/tenant-factory";
import { LEGAL_VERSION } from "../../lib/legal";
import { addPlanBooking, addPlanSession } from "../helpers/plan-factory";
import { arAt, arDay, createCfTenant, deleteCfTenant, type CfTenant } from "./support/cf";
import { blockExternal } from "./support/plans";
import { E2E_BASE_URL, E2E_PASSWORD, E2E_STATE_DIR, E2E_USERS_FILE } from "./support/e2e-constants.mjs";

/**
 * [PP-ZG] Gate de cierre de PP (12-nov): lo que los fixers de PP-Z dejaron para verificar en el build real.
 *
 *  - ZB-4 (PP-ZF2): una URL desconocida bajo `/portal/**` cae en el 404 DEL PORTAL (hub o consultorio, con su marca),
 *    no en el 404 del staff (`app/not-found.tsx`, que lleva a la landing). El del hub responde 404; el del consultorio,
 *    200 + `noindex` como cualquier `notFound()` de una page del consultorio (hallazgo 153). Y los catch-all no se comen los segmentos
 *    estáticos: Inicio, los manifests y el alias `cuenta` (308) siguen respondiendo lo suyo.
 *  - ZB-10 / ZB-5 / ZB-6 / ZB-17 (PP-ZF2): Inicio con «Tu tratamiento» y «Te falta pagar»; el detalle de un turno sin
 *    cobro online muestra «Valor del turno · Lo pagás en el consultorio.» y la sede sin dirección no repite el nombre.
 *  - ZB-1 (PP-ZF3): el resultado del turnero (`/booking/<id>/ok`) lleva la paleta del consultorio (`data-palette`).
 *
 * Datos: consultorio propio de la factory (nunca seeds), paleta coral, sede «Principal» SIN dirección, política de cobro
 * sin crear (sin cobro online). La paciente tiene cuenta del portal (Términos aceptados) y: un plan por sesión con una
 * sesión ya atendida y cerrada (`Session.completedAt`) y otra futura; un turno suelto atendido e impago ($ 12.000) y uno
 * suelto futuro ($ 8.000). Un turno del turnero (`pub:` en la key) para el resultado. Todo se borra al final.
 *
 * Capturas: `PP_ZG_SHOTS=<dir>` (si no está, no se escriben).
 */
type User = { id: string; email: string; password: string; fullName: string };

const SHOTS = process.env.PP_ZG_SHOTS ?? "";
const CUOTA = 500_000; // $ 5.000 por sesión
const SUELTO_ATENDIDO = 1_200_000; // $ 12.000
const SUELTO_FUTURO = 800_000; // $ 8.000

let fx: CfTenant | null = null;
let user: User | null = null;
let futureId = "";
let publicId = "";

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
    await db.tenant.update({
      where: { id: fx.tenantId },
      data: { name: "Kine Coral ZG", palette: "coral", whatsapp: "+5491122223333", phone: "011 4444-5555" },
    });
    const id = `test-user-ppzg-${uniqueSuffix()}`;
    user = { id, email: `${id}@test.local`, password: E2E_PASSWORD, fullName: "Valentina Ruiz" };
    await db.userProfile.create({ data: { id, email: user.email, fullName: user.fullName } });
    await db.patientUserProfile.create({
      data: { userId: id, firstName: "Valentina", lastName: "Ruiz", termsVersion: LEGAL_VERSION, termsAcceptedAt: new Date() },
    });
    const p = await db.patient.create({
      data: { tenantId: fx.tenantId, firstName: "Valentina", lastName: "Ruiz", email: user.email, userId: id },
      select: { id: true },
    });
    const t = { tenantId: fx.tenantId, practitionerId: fx.practitionerId, serviceId: fx.serviceA.id } as Parameters<typeof addPlanBooking>[1];

    // Plan por sesión: la 1 ya atendida y CERRADA (cuenta en «Te falta pagar», [PP-ZF3-11]), la 2 futura.
    const program = await db.treatmentProgram.create({
      data: {
        tenantId: fx.tenantId,
        patientId: p.id,
        practitionerId: fx.practitionerId,
        serviceId: fx.serviceA.id,
        discipline: "KINESIOLOGY",
        title: "Rehabilitación de hombro",
        totalSessions: 2,
        startDate: new Date(Date.now() - 7 * 86_400_000),
        pricingMode: "PER_SESSION",
        pricePerSessionCents: CUOTA,
      },
      select: { id: true },
    });
    const pastAt = arAt(arDay(-2), 10);
    const s1 = await addPlanSession(db, program.id, { index: 1, practitionerId: fx.practitionerId, scheduledFor: pastAt, priceCents: CUOTA });
    await db.session.update({ where: { id: s1 }, data: { completedAt: new Date(pastAt.getTime() + 45 * 60_000) } });
    await addPlanBooking(db, t, { programId: program.id, sessionId: s1, patientId: p.id, scheduledFor: pastAt, copagoCents: CUOTA, pricedByPlan: true, status: "COMPLETED" });
    const futAt = arAt(arDay(9), 11);
    const s2 = await addPlanSession(db, program.id, { index: 2, practitionerId: fx.practitionerId, scheduledFor: futAt, priceCents: CUOTA });
    await addPlanBooking(db, t, { programId: program.id, sessionId: s2, patientId: p.id, scheduledFor: futAt, copagoCents: CUOTA, pricedByPlan: true });

    // Sueltos: uno atendido e impago, uno futuro en la sede sin dirección (detalle sin cobro online).
    await addPlanBooking(db, t, { patientId: p.id, scheduledFor: arAt(arDay(-3), 9), copagoCents: SUELTO_ATENDIDO, status: "COMPLETED" });
    futureId = await addPlanBooking(db, t, { patientId: p.id, scheduledFor: arAt(arDay(6), 10), copagoCents: SUELTO_FUTURO });
    await db.booking.update({ where: { id: futureId }, data: { locationId: fx.locationId } });

    // Un turno del turnero (key `pub:`; `isPublicReservation`) para `/booking/<id>/ok`.
    const pub = await db.booking.create({
      data: {
        tenantId: fx.tenantId,
        patientId: p.id,
        practitionerId: fx.practitionerId,
        serviceId: fx.serviceA.id,
        locationId: fx.locationId,
        scheduledFor: arAt(arDay(8), 15),
        durationMin: 60,
        status: "CONFIRMED",
        copagoCents: 0,
        idempotencyKey: `pub:${fx.tenantId}:${randomUUID()}`,
      },
      select: { id: true },
    });
    publicId = pub.id;
  });
  writeFileSync(E2E_USERS_FILE, JSON.stringify([...readUsers(), user!], null, 2));
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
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

/** IP propia (rango privado) por el rate limit del /login en memoria del server de la suite (fila 174). */
function ctxOpts(width: number, height: number, ipOctet: number) {
  return {
    baseURL: E2E_BASE_URL,
    storageState: { cookies: [], origins: [] },
    locale: "es-AR",
    timezoneId: "America/Argentina/Buenos_Aires",
    viewport: { width, height },
    hasTouch: width < 640,
    extraHTTPHeaders: { "x-forwarded-for": `10.31.${(process.pid % 250) + 1}.${ipOctet}` },
  };
}

async function portalLogin(browser: Browser, width: number, height: number): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext(ctxOpts(width, height, width === 390 ? 1 : 2));
  await blockExternal(ctx);
  const page = await ctx.newPage();
  await page.goto("/login?next=/portal");
  await page.getByLabel("Email").fill(user!.email);
  await page.getByLabel("Contraseña", { exact: true }).fill(user!.password);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await page.waitForURL((u) => u.pathname.startsWith("/portal"));
  return { ctx, page };
}

const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
};

test("[PP-ZG-4] ZB-4: URL desconocida bajo /portal → 404 del portal (hub y consultorio); los segmentos estáticos siguen", async ({ browser }) => {
  test.setTimeout(120_000);
  const { ctx, page } = await portalLogin(browser, 390, 844);
  const clinic = `/portal/c/${encodeURIComponent(fx!.slug)}`;
  try {
    const hub404 = await page.goto("/portal/xyz");
    expect(hub404?.status()).toBe(404);
    await expect(page.locator('[data-portal-not-found="hub"]')).toBeVisible();
    await shot(page, "390-404-portal-hub");

    // Dentro del consultorio el `notFound()` es de una PAGE (el catch-all) y `c/[slug]/loading.tsx` ya empezó a
    // transmitir: sale 200 + `noindex` con la pantalla del portal (Next 14 no cambia el status en streaming; hallazgo
    // 153, «Dejarlo»). Se fija lo mismo que `[PP-UI-TRT-E2E]`: el MISMO status que un turno inexistente y `noindex`.
    const clinic404 = await page.goto(`${clinic}/xyz`);
    await expect(page.locator('[data-portal-not-found="clinic"]')).toBeVisible();
    await expect(page.locator('meta[name="robots"][content*="noindex"]').first()).toBeAttached();
    const ref404 = await page.goto(`${clinic}/turnos/no-existe-${uniqueSuffix()}`);
    await expect(page.locator('[data-portal-not-found="clinic"]')).toBeVisible();
    expect(clinic404?.status()).toBe(ref404?.status());
    await page.goto(`${clinic}/xyz`);
    await expect(page.locator('[data-portal-not-found="clinic"]')).toBeVisible();
    // Con la marca del consultorio, no la del staff.
    await expect(page.locator('[data-palette="coral"]').first()).toBeAttached();
    await shot(page, "390-404-portal-consultorio");

    // Más de un segmento también (el catch-all no es opcional, pero sí atrapa profundidad).
    const deep = await page.goto(`${clinic}/xyz/abc`);
    expect(deep?.status()).toBe(ref404?.status());
    await expect(page.locator('[data-portal-not-found="clinic"]')).toBeVisible();

    // Los segmentos estáticos responden lo suyo (el catch-all no se los come).
    const req = page.request;
    expect((await req.get("/portal", { maxRedirects: 0 })).status()).toBe(200);
    expect((await req.get(clinic, { maxRedirects: 0 })).status()).toBe(200);
    expect((await req.get(`${clinic}/turnos`, { maxRedirects: 0 })).status()).toBe(200);
    expect((await req.get(`${clinic}/pagos`, { maxRedirects: 0 })).status()).toBe(200);
    const hubManifest = await req.get("/portal/manifest.webmanifest", { maxRedirects: 0 });
    expect(hubManifest.status()).toBe(200);
    expect(hubManifest.headers()["content-type"]).toMatch(/manifest\+json|application\/json/);
    const clinicManifest = await req.get(`${clinic}/manifest.webmanifest`, { maxRedirects: 0 });
    expect(clinicManifest.status()).toBe(200);
    expect(clinicManifest.headers()["content-type"]).toMatch(/manifest\+json|application\/json/);
    expect((await req.get(`${clinic}/cuenta`, { maxRedirects: 0 })).status()).toBe(308);
  } finally {
    await ctx.close();
  }
});

for (const [w, h] of [
  [390, 844],
  [1024, 695],
] as const) {
  test(`[PP-ZG-10] ${w}: Inicio con «Tu tratamiento» y «Te falta pagar» (ZB-10); detalle con «Valor del turno» y la sede sin repetir (ZB-5/6/17)`, async ({ browser }) => {
    test.setTimeout(120_000);
    const { ctx, page } = await portalLogin(browser, w, h);
    const clinic = `/portal/c/${encodeURIComponent(fx!.slug)}`;
    try {
      await page.goto(clinic);
      await expect(page.locator("[data-home-plan]")).toBeVisible();
      await expect(page.locator("[data-home-plan]")).toContainText("Rehabilitación de hombro");
      const due = page.locator("[data-home-due]");
      await expect(due).toBeVisible();
      // $ 12.000 del suelto + $ 5.000 de la sesión del plan ya atendida y cerrada ([PP-ZF3-11]).
      await expect(due).toContainText(/\$\s*17\.000/);
      await shot(page, `${w}-inicio`);

      await page.goto(`${clinic}/turnos/${futureId}`);
      const detail = page.locator("[data-booking-detail]");
      await expect(detail).toBeVisible();
      await expect(detail).toContainText("Valor del turno");
      await expect(detail).toContainText(/\$\s*8\.000/);
      await expect(detail).toContainText("Lo pagás en el consultorio.");
      // ZB-6: sede sin dirección → rótulo «Consultorio» y el nombre una sola vez.
      await expect(detail.getByText("Principal", { exact: true })).toHaveCount(1);
      await shot(page, `${w}-detalle`);
    } finally {
      await ctx.close();
    }
  });
}

test("[PP-ZG-1] ZB-1: el resultado del turnero lleva la paleta del consultorio (390 y 1024)", async ({ browser }) => {
  test.setTimeout(90_000);
  for (const [w, h] of [
    [390, 844],
    [1024, 695],
  ] as const) {
    const ctx = await browser.newContext(ctxOpts(w, h, w === 390 ? 3 : 4));
    await blockExternal(ctx);
    const page = await ctx.newPage();
    try {
      const res = await page.goto(`/booking/${publicId}/ok`);
      expect(res?.status()).toBe(200);
      await expect(page.locator('[data-palette="coral"]').first()).toBeAttached();
      await expect(page.getByText("Kine Coral ZG").first()).toBeVisible();
      await shot(page, `${w}-turnero-resultado`);
    } finally {
      await ctx.close();
    }
  }
});
