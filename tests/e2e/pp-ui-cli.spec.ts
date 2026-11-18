import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import { createEphemeralTenant, deleteTenantDeep, ownerClient, uniqueSuffix, type EphemeralTenant } from "../helpers/tenant-factory";
import { LEGAL_VERSION } from "../../lib/legal";
import { arAt, arDay } from "./support/cf";
import { blockExternal } from "./support/plans";
import { E2E_BASE_URL, E2E_PASSWORD, E2E_STATE_DIR, E2E_USERS_FILE } from "./support/e2e-constants.mjs";

/**
 * [PP-UI-CLI] E2E del consultorio en el portal del paciente (W4): ingreso con una cuenta de prueba, Inicio, Turnos
 * (Próximos / Historial), detalle, «Cambiar día y horario» de punta a punta y «Cancelar turno» sin plata, con capturas
 * a 390 y 1024 para comparar con el prototipo (`design_source/pp0/consultorio.html`).
 *
 * Datos: consultorio propio de la factory (nunca seeds; lo barre `sweepOrphanTestTenants` si la corrida se corta) con
 * plazos de autogestión (cancelar 24 h, reprogramar 60'), un servicio público y una paciente con cuenta del portal
 * (sin Membership) vinculada por `Patient.userId`, con dos turnos CONFIRMED a 7+ días. Sin cobro online (política OFF):
 * cancelar es la variante `cancel` (sin reintegro). El efecto se afirma en la fila.
 *
 * Ingreso: el GoTrue falso no manda mails; la sesión sale del form de /login con contraseña (la misma cookie `sb-…` que
 * deja el ingreso del portal), como `portal.spec.ts`.
 *
 * Capturas: `PP_UI_CLI_SHOTS=<dir>` (default `tests/e2e/.results/pp-ui-cli`).
 */
type User = { id: string; email: string; password: string; fullName: string };

const SHOTS = process.env.PP_UI_CLI_SHOTS ?? resolve("tests/e2e/.results/pp-ui-cli");

/** Días AR de 7 en adelante que no son domingo (lejos de cualquier plazo, con la agenda abierta). */
function weekdays(n: number): string[] {
  const out: string[] = [];
  for (let d = 7; out.length < n && d < 40; d++) {
    const day = arDay(d);
    if (new Date(`${day}T12:00:00-03:00`).getUTCDay() !== 0) out.push(day);
  }
  return out;
}

function readUsers(): User[] {
  try {
    return JSON.parse(readFileSync(E2E_USERS_FILE, "utf8")) as User[];
  } catch {
    return [];
  }
}

let db: PrismaClient;
let t: EphemeralTenant;
let user: User;
let moveId: string;
let cancelId: string;
let moveAt: Date;

test.beforeAll(async () => {
  db = ownerClient();
  t = await createEphemeralTenant(db);
  await db.tenant.update({
    where: { id: t.tenantId },
    data: {
      name: "Kine Palermo E2E",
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
  const id = `test-user-ppcli-${uniqueSuffix()}`;
  user = { id, email: `${id}@test.local`, password: E2E_PASSWORD, fullName: "Ana Portal" };
  await db.userProfile.create({ data: { id, email: user.email, fullName: user.fullName } });
  // Ya pasó la incorporación (Términos del portal aceptados): si no, el layout del consultorio la manda ahí (H-AUTH-1).
  await db.patientUserProfile.create({
    data: { userId: id, firstName: "Ana", lastName: "Portal", termsVersion: LEGAL_VERSION, termsAcceptedAt: new Date() },
  });
  const p = await db.patient.create({
    data: { tenantId: t.tenantId, firstName: "Ana", lastName: "Portal", email: user.email, userId: id },
    select: { id: true },
  });
  const [d1, d2] = weekdays(2);
  moveAt = arAt(d1!, 10);
  const mk = (at: Date, key: string) =>
    db.booking.create({
      data: {
        tenantId: t.tenantId,
        patientId: p.id,
        practitionerId: t.practitionerId,
        serviceId: svc.id,
        scheduledFor: at,
        durationMin: 45,
        status: "CONFIRMED",
        idempotencyKey: `e2e-ppcli-${key}-${t.tenantId}`,
      },
      select: { id: true },
    });
  moveId = (await mk(moveAt, "move")).id;
  cancelId = (await mk(arAt(d2!, 11), "cancel")).id;
  writeFileSync(E2E_USERS_FILE, JSON.stringify([...readUsers(), user], null, 2));
  mkdirSync(SHOTS, { recursive: true });
});

test.afterAll(async () => {
  if (t && process.env.E2E_KEEP_DATA !== "1") await deleteTenantDeep(db, t.tenantId);
  if (user) {
    await db.patientUserProfile.deleteMany({ where: { userId: user.id } }).catch(() => {});
    await db.userProfile.deleteMany({ where: { id: user.id } }).catch(() => {});
    if (existsSync(E2E_USERS_FILE)) writeFileSync(E2E_USERS_FILE, JSON.stringify(readUsers().filter((u) => u.id !== user.id), null, 2));
    rmSync(resolve(E2E_STATE_DIR, `qa-session-${user.id}.json`), { force: true });
  }
  await db?.$disconnect();
});

async function portalLogin(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({
    baseURL: E2E_BASE_URL,
    storageState: { cookies: [], origins: [] },
    locale: "es-AR",
    timezoneId: "America/Argentina/Buenos_Aires",
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  });
  await blockExternal(ctx);
  const page = await ctx.newPage();
  await page.goto("/login?next=/portal");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Contraseña", { exact: true }).fill(user.password);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await page.waitForURL((u) => u.pathname.startsWith("/portal"));
  return { ctx, page };
}

const shot = (page: Page, name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });

test("[PP-UI-CLI-E2E] consultorio: Inicio, Turnos, Cambiar día y horario y Cancelar sin plata (390 y 1024)", async ({ browser }) => {
  test.setTimeout(180_000);
  const { ctx, page } = await portalLogin(browser);
  const home = `/portal/c/${encodeURIComponent(t.slug)}`;

  // ── Inicio (390) ──
  await page.goto(home);
  await expect(page.getByRole("heading", { name: "Hola, Ana" })).toBeVisible();
  await expect(page.getByText("Tu próximo turno")).toBeVisible();
  await expect(page.getByText("Podés cambiar tu turno hasta 1 h antes y cancelarlo hasta 24 h antes.")).toBeVisible();
  // Marca del consultorio, sin la de la plataforma (§5.1).
  await expect(page.getByText("Kine Palermo E2E").first()).toBeVisible();
  await expect(page.locator("[data-palette]").first()).toBeAttached();
  await shot(page, "390-inicio");

  // ── Turnos: Próximos / Historial ──
  await page.getByRole("navigation", { name: /Secciones de/ }).getByRole("link", { name: "Turnos" }).click();
  await expect(page.getByRole("heading", { name: "Turnos", level: 1 })).toBeVisible();
  await expect(page.locator("[data-booking-row]")).toHaveCount(2);
  await shot(page, "390-turnos");
  await page.getByRole("link", { name: "Historial" }).click();
  await expect(page.getByText("Todavía no tenés turnos anteriores")).toBeVisible();
  await shot(page, "390-historial");

  // ── Cambiar día y horario de punta a punta ──
  await page.goto(`${home}/turnos/${moveId}`);
  await expect(page.locator("[data-booking-detail]")).toBeVisible();
  await shot(page, "390-detalle");
  await page.getByRole("link", { name: "Cambiar día y horario" }).click();
  await expect(page.locator('[data-reschedule-step="pick"]')).toBeVisible();
  await expect(page.getByText(/Te quedan 2 cambios para este turno\./)).toBeVisible();
  await shot(page, "390-reprogramar-elegir");
  const slots = page.getByRole("group", { name: "Elegí un horario" }).getByRole("button");
  await slots.first().click();
  await page.getByRole("button", { name: "Continuar" }).click();
  await expect(page.locator('[data-reschedule-step="confirm"]')).toBeVisible();
  await shot(page, "390-reprogramar-confirmar");
  await page.getByRole("button", { name: "Confirmar cambio" }).click();
  await expect(page.getByRole("heading", { name: "Listo, cambiamos tu turno" })).toBeVisible();
  await shot(page, "390-reprogramar-listo");
  const moved = await db.booking.findUniqueOrThrow({ where: { id: moveId }, select: { scheduledFor: true, status: true } });
  expect(moved.status).toBe("CONFIRMED");
  expect(moved.scheduledFor.getTime()).not.toBe(moveAt.getTime());
  const audits = await db.auditEvent.count({ where: { tenantId: t.tenantId, entityId: moveId, action: "booking.portal.reschedule" } });
  expect(audits).toBe(1);

  // El detalle ya muestra el horario nuevo y queda 1 cambio (D-PP-5).
  await page.getByRole("link", { name: "Agregar al calendario" }).click();
  await expect(page.locator("[data-booking-detail]")).toBeVisible();
  await page.getByRole("link", { name: "Cambiar día y horario" }).click();
  await expect(page.getByText(/Te queda 1 cambio para este turno\./)).toBeVisible();

  // ── Cancelar sin plata ──
  await page.goto(`${home}/turnos/${cancelId}`);
  await page.getByRole("button", { name: "Cancelar turno" }).click();
  const sheet = page.getByRole("dialog", { name: "¿Cancelar tu turno?" });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText("No pagaste seña, así que no hay nada para devolver.")).toBeVisible();
  await shot(page, "390-cancelar-hoja");
  await sheet.getByRole("button", { name: "Sí, cancelar turno" }).click();
  await expect(page.getByText("Cancelaste el turno. Le avisamos al consultorio.").first()).toBeVisible();
  await expect(page.locator('[data-booking-detail="CANCELLED"]')).toBeVisible();
  await shot(page, "390-cancelado");
  const cancelled = await db.booking.findUniqueOrThrow({ where: { id: cancelId }, select: { status: true } });
  expect(cancelled.status).toBe("CANCELLED");

  // ── Escritorio (1024): riel lateral por container query (PP0-g) ──
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto(home);
  await expect(page.getByRole("heading", { name: "Hola, Ana" })).toBeVisible();
  await shot(page, "1024-inicio");
  await page.goto(`${home}/turnos`);
  await expect(page.locator("[data-booking-row]")).toHaveCount(1);
  await shot(page, "1024-turnos");
  await page.goto(`${home}/turnos?ver=historial`);
  await expect(page.locator("[data-booking-row]")).toHaveCount(1);
  await shot(page, "1024-historial");
  await page.goto(`${home}/turnos/${moveId}`);
  await shot(page, "1024-detalle");
  await page.goto(`${home}/turnos/${moveId}/reprogramar`);
  await expect(page.locator('[data-reschedule-step="pick"]')).toBeVisible();
  await shot(page, "1024-reprogramar");
  await page.goto(`${home}/turnos/${cancelId}`);
  await shot(page, "1024-cancelado");

  await ctx.close();
});
