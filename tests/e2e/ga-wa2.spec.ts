import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { ownerClient } from "../helpers/tenant-factory";
import { WA_COPY, WA_CONSENT_DEFAULT_COPY, WA_COEXISTENCE_COPY } from "../../lib/whatsapp/copy";
import { WA_TEMPLATE_KEYS } from "../../lib/whatsapp/types";
import { PHONE_COPY } from "../../lib/phone-copy";
import { E2E_BASE_URL, E2E_STATE_DIR } from "./support/e2e-constants.mjs";
import { readFixture } from "./support/fixture";
import { uid } from "./support/fichas";
import { RECOVERY_CODES, enableRecoveryOnlyTwoFactor, passTwoFactorWithRecovery, restoreTwoFactor } from "./support/subscription";
import { INSTALL_GUIDE_KEY_E2E, TIER_SUGGEST_KEY_E2E } from "./support/mb2";
import { SIM_PANEL, openBookingDrawer, simulatorReply, waitForSentMessage, wipeWhatsApp } from "./support/wa";

/**
 * GA WA2 · WA2-E2E (W4; plan GA §13.5, diseño `wip-20/ga-wa2-design.md` §A y §B) · WhatsApp v2 contra el Meta FALSO
 * (`WHATSAPP_MODE=fake`, `WHATSAPP_SIGNUP_FEATURE=whatsapp_business_app_onboarding` en `start-server.mjs`), por la UI, en el
 * consultorio del fixture. El Titular es también el profesional del fixture: conecta SU número desde «Mi WhatsApp».
 *
 *   [GA-WA2-E2E1] «Mi WhatsApp» → casilla de coexistencia → popup del simulador con `?feature=whatsapp_business_app_onboarding`
 *                 → cuenta ACTIVE del profesional con `coexistence`, respuesta automática apagada (D-WA2-6) y las 7 plantillas;
 *   [GA-WA2-E2E2] Configuración › WhatsApp: «Avisos por WhatsApp activados por defecto» (declaración + «Activar por defecto»);
 *   [GA-WA2-E2E3] `PhoneInput` del alta de paciente: `011 15 2345-6789` → al salir, «Se guarda como +54 9 11 2345-6789» y
 *                 «WhatsApp ✓»; la casilla arranca tildada (default del consultorio) → consentimiento GRANTED a ese número;
 *   [GA-WA2-E2E4] turnero público: la casilla de WhatsApp arranca TILDADA con el texto a la vista; un fijo en «Celular» da error;
 *   [GA-WA2-E2E5] recordatorio desde el número del profesional → «Confirmo» en el simulador → badge «Confirmó» (ruteo por cuenta);
 *   [GA-WA2-E2E6] el equipo cancela un turno que el paciente conocía → se encola «Turno cancelado» (`cs_turno_cancelado_v1`)
 *                 por la cuenta del profesional y sale al simulador (aparece en su panel);
 *   [GA-WA2-E2E7] el Titular desconecta el número del profesional desde «Números de los profesionales» → DISCONNECTED.
 *
 * El step-up se pasa con un código de recuperación, como `whatsapp.spec.ts`. `afterAll` deja el consultorio sin WhatsApp,
 * el default apagado y el Titular sin 2FA. `whatsapp.spec.ts` corre DESPUÉS (orden alfabético) y empieza con `wipeWhatsApp`.
 */

// Copy duplicado A PROPÓSITO (vive en `.tsx` de cliente con CSS modules, que Playwright no importa).
const MY_WA_CONNECT = "Conectar mi WhatsApp"; // my-whatsapp-panel.tsx MY_WA_COPY.connect
const COEXISTENCE_OPTION = "Usar el número que ya tengo en la app WhatsApp Business"; // whatsapp-panel-logic.ts WA2_PANEL_COPY
const TURNERO_WA_LABEL = "Quiero recibir avisos de mis turnos por WhatsApp"; // data-step.tsx TURNERO_WA_CONSENT_LABEL
const SEND_REMINDER = "Enviar recordatorio por WhatsApp"; // WA_COPY.sendReminder
const COEXISTENCE_FEATURE = "whatsapp_business_app_onboarding";

let ctx: BrowserContext;
let page: Page;
let twoFactorBefore: { twoFactorEmail: boolean; twoFactorTotp: boolean } | null = null;
let accountId = "";
let patientId = "";
const bookingIds: string[] = [];
const person = { firstName: "Teo", lastName: `Wa Dos E2E ${uid().slice(-4)}` };
const TYPED = "011 15 2345-6789";
const E164 = "+5491123456789";

/** Instante de `day` a las `hh:mm` de Argentina (UTC−3 fijo). */
const arAt = (day: string, hh: number) => new Date(`${day}T${String(hh + 3).padStart(2, "0")}:00:00.000Z`);

async function withDb<T>(fn: (db: ReturnType<typeof ownerClient>) => Promise<T>): Promise<T> {
  const db = ownerClient();
  try {
    return await fn(db);
  } finally {
    await db.$disconnect();
  }
}

/** Turno de mañana del paciente de la corrida, creado hace 3 h (así «el paciente lo conocía», regla de B3). */
async function seedBooking(hh: number): Promise<string> {
  const fx = readFixture();
  const id = await withDb(async (db) => {
    const b = await db.booking.create({
      data: {
        tenantId: fx.tenantId,
        patientId,
        practitionerId: fx.practitionerId,
        serviceId: fx.serviceId,
        locationId: fx.locationId,
        scheduledFor: arAt(fx.moveDay, hh),
        durationMin: 45,
        status: "CONFIRMED",
        idempotencyKey: `e2e-ga-wa2-${hh}-${uid()}`,
        createdAt: new Date(Date.now() - 3 * 3600_000),
      },
      select: { id: true },
    });
    return b.id;
  });
  bookingIds.push(id);
  return id;
}

/** Sin la guía «Instalá Consultorio Online» ni la sugerencia de vista: se abren a los pocos segundos y tapan los clics
 * (mismo molde que `support/aus.ts` y `mb2Page`). */
async function quiet(c: BrowserContext): Promise<void> {
  await c.addInitScript(
    ([a, b]) => {
      try {
        if (localStorage.getItem(a) === null) localStorage.setItem(a, "shown");
        localStorage.setItem(b, "1");
      } catch {
        /* sin storage: la guía podría abrirse */
      }
    },
    [INSTALL_GUIDE_KEY_E2E, TIER_SUGGEST_KEY_E2E] as const
  );
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  await wipeWhatsApp();
  twoFactorBefore = await enableRecoveryOnlyTwoFactor();
  ctx = await browser.newContext({
    baseURL: E2E_BASE_URL,
    storageState: `${E2E_STATE_DIR}/owner.json`,
    locale: "es-AR",
    timezoneId: "America/Argentina/Buenos_Aires",
    viewport: { width: 1366, height: 900 },
  });
  await ctx.route(
    (url) => url.origin !== new URL(E2E_BASE_URL).origin,
    (route) => route.abort()
  );
  await quiet(ctx);
  page = await ctx.newPage();
});

test.afterAll(async () => {
  await ctx?.close();
  if (twoFactorBefore) await restoreTwoFactor(twoFactorBefore);
  await wipeWhatsApp();
  const fx = readFixture();
  await withDb(async (db) => {
    await db.tenant.update({
      where: { id: fx.tenantId },
      data: { waConsentDefault: false, waConsentDefaultAt: null, waConsentDefaultByUserId: null, waConsentDefaultVersion: null },
    });
    if (bookingIds.length) await db.booking.deleteMany({ where: { tenantId: fx.tenantId, id: { in: bookingIds } } });
  });
});

test("[GA-WA2-E2E1] «Mi WhatsApp» con coexistencia: popup con `feature` → número propio ACTIVE en la app, respuesta automática apagada", async () => {
  await page.goto("/configuracion?tab=mi-whatsapp");
  await passTwoFactorWithRecovery(page, RECOVERY_CODES[1]);
  await expect(page).toHaveURL(/tab=mi-whatsapp/);
  const panel = page.locator("[data-my-wa-panel]");
  await expect(panel).toHaveAttribute("data-wa-state", "connect", { timeout: 20_000 });

  const option = panel.getByRole("checkbox", { name: COEXISTENCE_OPTION });
  await expect(option).not.toBeChecked(); // se elige, no viene puesta
  await option.check();

  const popupP = page.waitForEvent("popup", { timeout: 15_000 }).catch(() => null);
  await panel.getByRole("button", { name: MY_WA_CONNECT, exact: true }).click();
  let popup = await popupP;
  if (!popup) {
    const again = page.waitForEvent("popup");
    await page.getByRole("button", { name: "Abrir el simulador de Meta" }).click();
    popup = await again;
  }
  await popup.waitForLoadState();
  expect(new URL(popup.url()).searchParams.get("feature")).toBe(COEXISTENCE_FEATURE);
  await expect(popup.getByText(WA_COPY.simulatorTitle)).toBeVisible();
  await popup.getByRole("button", { name: "Conectar número de prueba" }).click();

  await expect(panel).toHaveAttribute("data-wa-state", "connected", { timeout: 30_000 });
  await expect(panel.getByText(WA_COEXISTENCE_COPY.badge, { exact: true })).toBeVisible();

  const fx = readFixture();
  const acc = await withDb((db) =>
    db.whatsAppAccount.findFirstOrThrow({
      where: { tenantId: fx.tenantId, status: "ACTIVE" },
      select: { id: true, practitionerId: true, coexistence: true, autoReplyText: true, mode: true, setupStep: true },
    })
  );
  expect(acc).toMatchObject({ practitionerId: fx.practitionerId, coexistence: true, autoReplyText: false, mode: "fake", setupStep: "DONE" });
  accountId = acc.id;
  // Las 7 plantillas (con las de cancelación) aprobadas por el simulador a los 1,5 s.
  await expect
    .poll(() => withDb((db) => db.whatsAppTemplate.count({ where: { tenantId: fx.tenantId, accountId, status: "APPROVED" } })), {
      timeout: 30_000,
    })
    .toBe(WA_TEMPLATE_KEYS.length);
});

test("[GA-WA2-E2E2] Configuración › WhatsApp: el Titular prende los avisos por defecto aceptando la declaración", async () => {
  await page.goto("/configuracion?tab=whatsapp");
  const card = page.locator("[data-wa-consent-default]");
  await expect(card).toHaveAttribute("data-wa-consent-default", "off", { timeout: 20_000 });
  await card.getByRole("checkbox", { name: WA_CONSENT_DEFAULT_COPY.acceptLabel }).check();
  await card.getByRole("button", { name: WA_CONSENT_DEFAULT_COPY.turnOn }).click();
  await expect(card).toHaveAttribute("data-wa-consent-default", "on", { timeout: 15_000 });

  const fx = readFixture();
  const t = await withDb((db) =>
    db.tenant.findUniqueOrThrow({ where: { id: fx.tenantId }, select: { waConsentDefault: true, waConsentDefaultVersion: true, waConsentDefaultByUserId: true } })
  );
  expect(t).toEqual({ waConsentDefault: true, waConsentDefaultVersion: "wa-default-2026-11-v1", waConsentDefaultByUserId: fx.owner.id });
});

test("[GA-WA2-E2E3] alta de paciente: `PhoneInput` normaliza el celular y la casilla de WhatsApp arranca tildada", async () => {
  const dni = String(31_000_000 + (Date.now() % 9_000_000));
  await page.goto("/pacientes");
  await page.getByRole("button", { name: "Nuevo paciente" }).first().click();
  const drawer = page.getByRole("dialog");
  await expect(drawer.getByRole("heading", { name: "Cargar paciente" })).toBeVisible();
  await drawer.getByLabel("Nombre").fill(person.firstName);
  await drawer.getByLabel("Apellido").fill(person.lastName);
  await drawer.getByLabel("DNI").fill(dni);
  const phone = drawer.getByLabel("Teléfono", { exact: true });
  await phone.fill(TYPED);
  await phone.blur();
  await expect(drawer.getByText("Se guarda como +54 9 11 2345-6789")).toBeVisible();
  await expect(drawer.getByText("WhatsApp ✓", { exact: true })).toBeVisible();

  const consent = drawer.getByRole("checkbox", { name: WA_COPY.consentCheckbox });
  await expect(consent).toBeChecked(); // D-WA2-10: el consultorio prendió el default
  await drawer.getByRole("button", { name: "Crear paciente" }).click();
  await expect(page).toHaveURL(/\/pacientes\/[^/?]+/);
  patientId = new URL(page.url()).pathname.split("/")[2];

  const p = await withDb((db) =>
    db.patient.findUniqueOrThrow({ where: { id: patientId }, select: { phone: true, waConsent: true, waPhoneE164: true } })
  );
  expect(p).toEqual({ phone: E164, waConsent: "GRANTED", waPhoneE164: E164 });
});

test("[GA-WA2-E2E4] turnero público: casilla de WhatsApp tildada de entrada y un fijo en «Celular» da error", async ({ browser }) => {
  const fx = readFixture();
  const pub = await browser.newContext({
    baseURL: E2E_BASE_URL,
    storageState: { cookies: [], origins: [] },
    locale: "es-AR",
    timezoneId: "America/Argentina/Buenos_Aires",
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  });
  await pub.route(
    (url) => url.origin !== new URL(E2E_BASE_URL).origin,
    (route) => route.abort()
  );
  try {
    const p = await pub.newPage();
    await p.goto(`/c/${fx.slug}/booking`);
    await expect(p.getByRole("heading", { level: 1, name: "Reservá tu turno" })).toBeVisible();
    await p.getByRole("button", { name: /Consulta/ }).click();
    await p.getByRole("button", { name: "Continuar" }).click();
    const slot = p.locator("button[data-slot-iso]").first();
    await expect(slot).toBeVisible({ timeout: 20_000 });
    await slot.click();
    await p.getByRole("button", { name: "Continuar" }).click();

    const cel = p.locator("#booking-phone");
    await expect(cel).toBeVisible();
    const box = p.getByRole("checkbox", { name: TURNERO_WA_LABEL });
    await expect(box).toBeChecked();
    // Texto legal a la vista (fuera del `<details>`) cuando arranca tildada.
    await expect(p.getByText(/Podés darte de baja cuando quieras respondiendo BAJA/).first()).toBeVisible();

    await cel.fill("011 4321-5678");
    await cel.blur();
    await expect(p.getByText(PHONE_COPY.landlineForWa)).toBeVisible();
    await expect(cel).toHaveAttribute("aria-invalid", "true");

    await cel.fill(TYPED);
    await cel.blur();
    await expect(p.getByText(PHONE_COPY.landlineForWa)).toHaveCount(0);
    await expect(p.getByText("WhatsApp ✓", { exact: true })).toBeVisible();
    expect(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  } finally {
    await pub.close();
  }
});

test("[GA-WA2-E2E5] recordatorio desde el número del profesional → «Confirmo» en el simulador → badge «Confirmó»", async () => {
  const fx = readFixture();
  const bookingId = await seedBooking(16);
  const drawer = await openBookingDrawer(page, fx.moveDay, person.lastName, "16:00");
  await drawer.getByRole("region", { name: "WhatsApp" }).getByRole("button", { name: SEND_REMINDER }).click();
  const reminder = await waitForSentMessage(bookingId, "BOOKING_REMINDER");
  const sentBy = await withDb((db) => db.whatsAppMessage.findUniqueOrThrow({ where: { id: reminder.id }, select: { accountId: true } }));
  expect(sentBy.accountId).toBe(accountId);

  const flash = await simulatorReply(ctx, reminder.wamid, "Confirmo");
  expect(flash).toContain("respuesta 200");
  expect(flash).toContain("confirmed");
  await page.goto(`/agenda?view=timeline&date=${fx.moveDay}`);
  await expect(page.getByRole("img", { name: "El paciente confirmó el turno por WhatsApp" })).toBeVisible();
  const b = await withDb((db) => db.booking.findUniqueOrThrow({ where: { id: bookingId }, select: { patientConfirmedAt: true } }));
  expect(b.patientConfirmedAt).not.toBeNull();
});

test("[GA-WA2-E2E6] el equipo cancela un turno que el paciente conocía → «Turno cancelado» encolado y enviado por la cuenta del profesional", async () => {
  const bookingId = await seedBooking(17);
  await page.goto(`/pacientes/${patientId}`);
  const sections = page.getByRole("navigation", { name: "Secciones del perfil del paciente" });
  await sections.getByRole("button", { name: /^Turnos/ }).click();
  // La fila del turno de las 17:00 (el de las 16:00 de E2E5 está arriba): el botón es hermano de la celda de la fecha.
  const menuBtn = page.getByText(/, 17:00$/).locator("xpath=..").getByRole("button", { name: "Acciones del turno" });
  await expect(menuBtn).toBeVisible();
  await menuBtn.click();
  await page.getByRole("menu", { name: "Acciones del turno" }).getByRole("menuitem", { name: "Cancelar turno" }).click();
  await expect
    .poll(() => withDb((db) => db.booking.findUniqueOrThrow({ where: { id: bookingId }, select: { status: true, cancelSource: true } })))
    .toEqual({ status: "CANCELLED", cancelSource: "STAFF" });

  const msg = await waitForSentMessage(bookingId, "BOOKING_CANCELLED", { timeoutMs: 20_000 });
  const row = await withDb((db) =>
    db.whatsAppMessage.findUniqueOrThrow({ where: { id: msg.id }, select: { accountId: true, templateName: true, patientId: true } })
  );
  expect(row).toEqual({ accountId, templateName: "cs_turno_cancelado_v1", patientId });

  // Salió al simulador: su panel lo lista por `wamid`.
  const sim = await ctx.newPage();
  try {
    await sim.goto(SIM_PANEL);
    await expect(sim.locator(`input[name="wamid"][value="${msg.wamid}"]`).first()).toBeAttached();
  } finally {
    await sim.close();
  }
});

test("[GA-WA2-E2E7] el Titular desconecta el número del profesional desde «Números de los profesionales»", async () => {
  await page.goto("/configuracion?tab=whatsapp");
  const list = page.locator("[data-wa-practitioner-accounts]");
  await expect(list).toHaveAttribute("data-wa-practitioner-accounts", "1", { timeout: 20_000 });
  const row = list.locator(`[data-wa-practitioner-account="${accountId}"]`);
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: /^Desconectar el número de este profesional: / }).click();
  const confirm = page.getByRole("dialog", { name: /^¿Desconectar el número de / });
  await expect(confirm).toBeVisible();
  // Coexistencia: la confirmación dice cómo cortarlo también en la app.
  await expect(confirm).toContainText(WA_COEXISTENCE_COPY.disconnectNote);
  await confirm.getByRole("button", { name: "Desconectar", exact: true }).click();

  await expect
    .poll(() => withDb((db) => db.whatsAppAccount.findUniqueOrThrow({ where: { id: accountId }, select: { status: true } })), { timeout: 20_000 })
    .toEqual({ status: "DISCONNECTED" });
  const creds = await withDb((db) => db.whatsAppCredential.count({ where: { accountId } }));
  expect(creds).toBe(0);
  await expect(page.locator("[data-wa-practitioner-accounts]")).toHaveCount(0, { timeout: 15_000 }).catch(async () => {
    await expect(page.locator("[data-wa-practitioner-accounts]")).toHaveAttribute("data-wa-practitioner-accounts", "0");
  });
});
