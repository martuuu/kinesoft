import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import { createEphemeralTenant, deleteTenantDeep, ownerClient, uniqueSuffix, type EphemeralTenant } from "../helpers/tenant-factory";
import { arAt, arDay } from "./support/cf";
import { blockExternal } from "./support/plans";
import { e2eManageLink } from "./support/pp-rsc";
import { E2E_BASE_URL } from "./support/e2e-constants.mjs";

/**
 * [PP-UI-RSC-E2E] Gestión del invitado de punta a punta (plan §33 C-PP4, R3, R7, R9; prototipo
 * `design_source/pp0/turnero.html#gestionar`, `#g-reprogramar`, `#gestionar~cancelado`, `#gestionar~vencido`):
 * el link del mail → canje (cookie, 303 sin `t`) → «Tu turno» → «Cambiar día y horario» → «Cancelar turno», y el link
 * viejo después de reprogramar. Capturas a 390 y 1024 para comparar con el prototipo.
 *
 * Datos: consultorio propio de la factory (nunca seeds; lo barre `sweepOrphanTestTenants` si la corrida se corta) con
 * plazos de autogestión (cancelar 24 h, reprogramar 60'), un servicio público y una ficha creada por el turnero, SIN
 * cuenta (el invitado), con dos turnos CONFIRMED a 7+ días. Sin cobro online: cancelar es la variante `cancel`.
 *
 * El link: `e2eManageLink` (`support/pp-rsc.ts`) = el que trae el mail de confirmación, firmado con la clave del server
 * del E2E; la paridad byte a byte con `signBookingManageToken` la fija `[PP-UI-RSC-U1]` (el GoTrue falso no manda
 * mails y `EMAIL_TRANSPORT=log` no los guarda).
 *
 * Capturas: `PP_UI_RSC_SHOTS=<dir>` (default `tests/e2e/.results/pp-ui-rsc`).
 */
const SHOTS = process.env.PP_UI_RSC_SHOTS ?? resolve("tests/e2e/.results/pp-ui-rsc");
const CLINIC = "Kine Palermo Invitado E2E";

function weekdays(n: number): string[] {
  const out: string[] = [];
  for (let d = 7; out.length < n && d < 40; d++) {
    const day = arDay(d);
    if (new Date(`${day}T12:00:00-03:00`).getUTCDay() !== 0) out.push(day);
  }
  return out;
}

let db: PrismaClient;
let t: EphemeralTenant;
let patientId: string;
let moveId: string;
let moveAt: Date;
let deskId: string;
let deskAt: Date;

test.beforeAll(async () => {
  db = ownerClient();
  t = await createEphemeralTenant(db);
  await db.tenant.update({
    where: { id: t.tenantId },
    data: {
      name: CLINIC,
      portalCancelMinMinutes: 24 * 60,
      portalRescheduleMinMinutes: 60,
      businessHoursStart: 8,
      businessHoursEnd: 20,
      publicSlotStepMin: 30,
      whatsapp: "+5491122223333",
      phone: "011 4444-5555",
    },
  });
  const svc = await db.service.create({
    data: { tenantId: t.tenantId, practitionerId: null, name: "Consulta de osteopatía", durationMin: 45, priceCents: 0, maxConcurrent: 1 },
    select: { id: true },
  });
  const s = uniqueSuffix();
  patientId = (
    await db.patient.create({
      data: {
        tenantId: t.tenantId,
        firstName: "Lucía",
        lastName: `Invitada ${s}`,
        documentId: `DNI-E2E-${s}`,
        phone: "1155554444",
        selfCreatedAt: new Date(),
      },
      select: { id: true },
    })
  ).id;
  const [d1, d2] = weekdays(2);
  moveAt = arAt(d1!, 10);
  deskAt = arAt(d2!, 11);
  const mk = (at: Date, key: string) =>
    db.booking.create({
      data: {
        tenantId: t.tenantId,
        patientId,
        practitionerId: t.practitionerId,
        serviceId: svc.id,
        scheduledFor: at,
        durationMin: 45,
        status: "CONFIRMED",
        idempotencyKey: `pub:e2e-pprsc-${key}-${t.tenantId}`,
      },
      select: { id: true },
    });
  moveId = (await mk(moveAt, "move")).id;
  deskId = (await mk(deskAt, "desk")).id;
  mkdirSync(SHOTS, { recursive: true });
});

test.afterAll(async () => {
  if (t && process.env.E2E_KEEP_DATA !== "1") await deleteTenantDeep(db, t.tenantId);
  await db?.$disconnect();
});

async function guestContext(browser: Browser, width: 390 | 1024): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({
    baseURL: E2E_BASE_URL,
    storageState: { cookies: [], origins: [] },
    locale: "es-AR",
    timezoneId: "America/Argentina/Buenos_Aires",
    viewport: width === 390 ? { width: 390, height: 844 } : { width: 1024, height: 768 },
    hasTouch: width === 390,
  });
  await blockExternal(ctx);
  return { ctx, page: await ctx.newPage() };
}

const shot = (page: Page, name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
const link = (bookingId: string, scheduledFor: Date) => e2eManageLink({ bookingId, patientId, tenantId: t.tenantId, scheduledFor });

test("[PP-UI-RSC-E2E] invitado: link del mail → gestionar → cambiar día y horario → cancelar (390 y 1024)", async ({ browser }) => {
  test.setTimeout(180_000);
  const { ctx, page } = await guestContext(browser, 390);
  const mailLink = link(moveId, moveAt);

  // ── Canje: 303 a la misma ruta sin `t`, cookie httpOnly/Lax de ESTE turno ──
  const responses: { url: string; status: number; location: string | null; referrer: string | null }[] = [];
  page.on("response", (r) => {
    if (r.url().includes(`/booking/${moveId}/gestionar`)) {
      responses.push({ url: r.url(), status: r.status(), location: r.headers()["location"] ?? null, referrer: r.headers()["referrer-policy"] ?? null });
    }
  });
  await page.goto(mailLink);
  await expect(page).toHaveURL(new RegExp(`/booking/${moveId}/gestionar$`));
  const exchange = responses.find((r) => r.status === 303);
  expect(exchange?.location).toBe(`/booking/${moveId}/gestionar`);
  // H-RSC-UI-2 (integrador de W4): un solo valor, el de `next.config.mjs` (antes salían el global y el de la route).
  // Con H-RSC-UI-1 el 303 sale del MISMO GET de `gestionar?t=` (rewrite del middleware al canje), sin 307 previo.
  expect(exchange?.referrer).toBe("no-referrer");
  expect(exchange?.url).toContain(`/booking/${moveId}/gestionar?t=`);
  expect(responses.some((r) => r.status === 307)).toBe(false);
  const cookie = (await ctx.cookies()).find((c) => c.name === "ks_bm");
  expect(cookie).toBeTruthy();
  expect(cookie!.path).toBe(`/booking/${moveId}`);
  expect(cookie!.httpOnly).toBe(true);
  expect(cookie!.sameSite).toBe("Lax");
  expect(cookie!.expires - Date.now() / 1000).toBeLessThanOrEqual(3600);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute("content", "no-referrer");

  // ── «Tu turno» (390): lo de C-PP4 y nada de la ficha ──
  await expect(page.getByRole("heading", { name: "Tu turno", level: 1 })).toBeVisible();
  await expect(page.getByText(CLINIC).first()).toBeVisible();
  await expect(page.getByText("Consulta de osteopatía · 45 min")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Guardá este link" })).toBeVisible();
  const body = await page.locator("body").innerText();
  for (const phi of ["1155554444", "DNI-E2E", "Invitada"]) expect(body).not.toContain(phi);
  await shot(page, "390-gestionar");

  // ── Cambiar día y horario ──
  await page.getByRole("link", { name: "Cambiar día y horario" }).click();
  await expect(page.locator('[data-reschedule-step="pick"]')).toBeVisible();
  await expect(page.getByRole("link", { name: "Tu turno" })).toBeVisible();
  await shot(page, "390-reprogramar-elegir");
  // El último día abierto de la ventana (≥ 2 días): el primero puede ser mañana temprano, y ahí ya pasó el plazo de
  // cancelar (24 h) y el paso de «Cancelar turno» de abajo sería «Avisar que no puedo ir» (correcto, pero otro flujo).
  await page.getByRole("group", { name: "Días" }).getByRole("button", { disabled: false }).last().click();
  await page.getByRole("group", { name: "Elegí un horario" }).getByRole("button").first().click();
  await page.getByRole("button", { name: "Continuar" }).click();
  await expect(page.locator('[data-reschedule-step="confirm"]')).toBeVisible();
  await shot(page, "390-reprogramar-confirmar");
  await page.getByRole("button", { name: "Confirmar cambio" }).click();
  await expect(page.getByRole("heading", { name: "Listo, cambiamos tu turno" })).toBeVisible();
  // H-RSC-UI-3 (integrador de W4): el invitado no tiene «Ver mis turnos»; vuelve a SU turno.
  // HF-TRN: vuelve con `?reprogramado=1` (tarjeta «Turno reprogramado»).
  await expect(page.getByRole("link", { name: "Volver a tu turno" })).toHaveAttribute("href", `/booking/${moveId}/gestionar?reprogramado=1`);
  await expect(page.getByRole("link", { name: "Ver mis turnos" })).toHaveCount(0);
  await shot(page, "390-reprogramar-listo");
  const moved = await db.booking.findUniqueOrThrow({ where: { id: moveId }, select: { scheduledFor: true, status: true } });
  expect(moved.status).toBe("CONFIRMED");
  expect(moved.scheduledFor.getTime()).not.toBe(moveAt.getTime());
  // R3: la action re-escribió la cookie atada al horario NUEVO; la página de gestión sigue andando.
  await page.getByRole("link", { name: "Agregar al calendario" }).click();
  await expect(page.locator('[data-guest-booking="CONFIRMED"]')).toBeVisible();
  await expect(page.locator("[data-save-link] code")).toContainText(`/booking/${moveId}/gestionar?t=`);
  await shot(page, "390-gestionar-nuevo");

  // ── Cancelar (sin plata) ──
  await page.getByRole("button", { name: "Cancelar turno" }).click();
  const sheet = page.getByRole("dialog", { name: "¿Cancelar tu turno?" });
  await expect(sheet).toBeVisible();
  await shot(page, "390-cancelar-hoja");
  await sheet.getByRole("button", { name: "Sí, cancelar turno" }).click();
  await expect(page.locator('[data-guest-booking="CANCELLED"]')).toBeVisible();
  await shot(page, "390-cancelado");
  expect((await db.booking.findUniqueOrThrow({ where: { id: moveId }, select: { status: true } })).status).toBe("CANCELLED");

  // ── El link del mail VIEJO (antes de reprogramar): «Este link ya no sirve», con el consultorio ──
  await page.goto(mailLink);
  await expect(page.locator("[data-guest-expired]")).toBeVisible();
  await expect(page.getByText(CLINIC).first()).toBeVisible();
  await shot(page, "390-vencido-con-consultorio");
  await ctx.close();

  // ── Sin cookie ni link: genérica ──
  const fresh = await guestContext(browser, 390);
  await fresh.page.goto(`/booking/${moveId}/gestionar`);
  await expect(fresh.page.locator("[data-guest-expired]")).toBeVisible();
  await expect(fresh.page.getByText(CLINIC)).toHaveCount(0);
  await shot(fresh.page, "390-vencido-generico");
  await fresh.ctx.close();

  // ── Escritorio (1024): una columna centrada, sin riel ──
  const desk = await guestContext(browser, 1024);
  await desk.page.goto(link(deskId, deskAt));
  await expect(desk.page.locator('[data-guest-booking="CONFIRMED"]')).toBeVisible();
  await shot(desk.page, "1024-gestionar");
  await desk.page.getByRole("link", { name: "Cambiar día y horario" }).click();
  await expect(desk.page.locator('[data-reschedule-step="pick"]')).toBeVisible();
  await shot(desk.page, "1024-reprogramar");
  await desk.page.goto(`/booking/${moveId}/gestionar`);
  await expect(desk.page.locator("[data-guest-expired]")).toBeVisible();
  await shot(desk.page, "1024-vencido");
  // `.ics` desde la página (cookie de ESTE turno): text/calendar directo, nunca un blob.
  const ics = await desk.page.request.get(`/booking/${deskId}/ics`);
  expect(ics.status()).toBe(200);
  expect(ics.headers()["content-type"]).toBe("text/calendar; charset=utf-8");
  expect(await ics.text()).toContain(`UID:${deskId}@kinesoft`);
  await desk.ctx.close();
});
