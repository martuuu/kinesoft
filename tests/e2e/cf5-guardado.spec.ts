import { createHmac, randomBytes } from "node:crypto";
import { deflateSync } from "node:zlib";
import { expect, test, type Page } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import { ownerClient } from "../helpers/tenant-factory";
import { arAt, arDay, createCfTenant, deleteCfTenant, type CfTenant } from "./support/cf";
import { holdNextAction } from "./support/hold-action";
import { E2E_BASE_URL } from "./support/e2e-constants.mjs";
import { expectActiveConfigTab, gotoConfigTab, openConfigTab } from "./support/config-nav";
import { blockExternal, loginAs } from "./support/plans";

/**
 * CF5-E2E2 (tanda CF5b, `wip-20/cf5-design-ux.md` §5 «E2E») · el guardado nuevo (`useSaveAction`, `SaveButton`,
 * `PathHintLink`, red global) de punta a punta contra el server de la suite (GoTrue falso, Mercado Pago falso, Docker
 * local). Nada contra prod, nada de seeds.
 *
 *  - [CF5-E1] General › «Datos del consultorio»: `aria-busy` al instante SOLO en ese botón (el POST retenido con
 *    `holdNextAction`), el doble clic no manda otro POST, y después «Guardado ✓».
 *  - [CF5-E2] Reprogramar desde el drawer del turno → toast «Turno reprogramado».
 *  - [CF5-E3] El bug que pidió Martin: en la ficha, cancelar un turno de un plan desde «Turnos» → «Planes» lo muestra sin
 *    recargar (los planes son una copia en estado que la revalidación no toca: CF5-P los recarga con `onChanged`).
 *  - [CF5-E4] Crear un turno sin red → toast de red; el modal queda abierto con sus datos; nunca «Algo salió mal».
 *  - [CF5-E5] Subir el logo en General → aparece en el chrome (sidebar/topbar) sin recargar.
 *  - [CF5-E7] Un link de un aviso dentro de Configuración cambia de pestaña en el lugar; con cambios sin guardar pide
 *    confirmación (dirty-guard de `setTab`).
 *  - [CF5-ZF2-E1] (H-ZF2-1, ZB-1) «Reintegrar» un cobro de la CUENTA DEL CONSULTORIO como Titular con 2FA → «Confirmá
 *    que sos vos»; cancelar no deja toast de error y el cobro sigue pagado.
 *
 * Consultorio PROPIO (`support/cf.ts`, Consultorio · Kinesiología: Planes y cobros online): cambia nombre, logo, plan y
 * turnos, y el de siempre lo afirman otras specs (`plan.spec.ts` espera UN plan en su paciente).
 *
 * «Sin recargar» se afirma con una marca en `window`: un `location.reload()` o una navegación dura la borra.
 */

let fx: CfTenant | null = null;

async function withDb<T>(fn: (db: PrismaClient) => Promise<T>): Promise<T> {
  const db = ownerClient();
  try {
    return await fn(db);
  } finally {
    await db.$disconnect();
  }
}

test.beforeAll(async () => {
  await withDb(async (db) => {
    fx = await createCfTenant(db, {
      saasPlan: "CONSULTORIO",
      vertical: "KINESIOLOGY",
      patients: [
        { firstName: "Elena", lastName: "Reprograma CF5" },
        { firstName: "Sofía", lastName: "Plan CF5" },
        { firstName: "Bruno", lastName: "Sin Red CF5" },
        { firstName: "Carla", lastName: "Reintegro CF5" },
      ],
    });
  });
});

test.afterAll(async () => {
  await withDb((db) => deleteCfTenant(db, fx));
});

async function markNoReload(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { __cf5NoReload?: number }).__cf5NoReload = 1;
  });
}
async function expectNoReload(page: Page): Promise<void> {
  expect(await page.evaluate(() => (window as unknown as { __cf5NoReload?: number }).__cf5NoReload ?? null)).toBe(1);
}

/** PNG RGB válido de `size`×`size` (magic bytes + IHDR + IDAT + IEND): lo que `checkPracticeAsset` acepta. */
function pngOf(size: number, rgb: [number, number, number]): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array.from({ length: size }, () => Buffer.from(rgb)))]);
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// [CF5-E1] «Datos del consultorio» es un `<form action>` (transition de React): la clave del botón va en un ref del
// hook (H-E2E2-1, `hooks/use-save-action.ts`) para que «Guardando…» se pinte igual.
test("[CF5-E1] General: al guardar «Datos del consultorio» solo ese botón queda ocupado y después dice «Guardado ✓»", async ({ browser }) => {
  const f = fx!;
  const s = await loginAs(browser, f.owner);
  try {
    const page = s.page;
    await page.goto("/configuracion?tab=general");
    const name = page.getByLabel("Nombre del consultorio");
    await expect(name).toBeVisible();
    await name.fill("Consultorio Guardado CF5");
    const save = page.getByRole("button", { name: "Guardar cambios" });

    const held = await holdNextAction(page);
    try {
      await save.click();
      await held.seen;
      // Al instante (el POST sigue retenido): «Guardando…» + aria-busy en ESTE botón y en ningún otro de la pantalla.
      const busyBtn = page.getByRole("button", { name: "Guardando…" });
      await expect(busyBtn).toHaveAttribute("aria-busy", "true");
      await expect(page.locator('main button[aria-busy="true"]')).toHaveCount(1);
      // Un segundo clic (y un Enter) mientras guarda no manda otro POST.
      await busyBtn.click({ force: true });
      await name.press("Enter");
      expect(held.extraWhileHeld()).toBe(0);
      await held.release();
    } finally {
      await held.dispose();
    }
    await expect(page.getByRole("button", { name: "Guardado ✓" })).toBeVisible();
    await expect(page.locator('main button[aria-busy="true"]')).toHaveCount(0);
    await expect
      .poll(() => withDb(async (db) => (await db.tenant.findUniqueOrThrow({ where: { id: f.tenantId }, select: { name: true } })).name))
      .toBe("Consultorio Guardado CF5");
    await expect(page.getByText("Algo salió mal")).toHaveCount(0);
  } finally {
    await s.ctx.close();
  }
});

/**
 * [CF5-E1b] El mismo contrato en la tarjeta de al lado («Horario del consultorio», `SaveButton` con `onClick` → `run`,
 * sin form action): «Guardando…» con `aria-busy` al instante SOLO en ese botón, «Datos del consultorio» intacto, el doble
 * clic no manda otro POST y después «Guardado ✓». Es el camino que sí anda; lo que falla es el de form action (arriba).
 */
// GA SET-1 (§2.2): «Horario del consultorio» se mudó de General a «Horarios y reglas» (`agenda`).
test("[CF5-E1b] Horarios y reglas › Horario: al guardar solo ese botón queda ocupado y después dice «Guardado ✓»", async ({ browser }) => {
  const f = fx!;
  const s = await loginAs(browser, f.owner);
  try {
    const page = s.page;
    await gotoConfigTab(page, "agenda");
    const close = page.getByRole("combobox", { name: "Cierre", exact: true });
    await expect(close).toBeVisible();
    const current = await close.inputValue();
    const next = current === "18" ? "17" : "18";
    await close.selectOption(next);
    const save = page.locator('[data-save-key="hours"] button');
    await expect(save).toHaveText("Guardar horario");

    const held = await holdNextAction(page);
    try {
      await save.click();
      await held.seen;
      await expect(save).toHaveText("Guardando…");
      await expect(save).toHaveAttribute("aria-busy", "true");
      // Solo ESTE: antes de CF5-G «Datos del consultorio» compartía el `pending` y decía «Guardando…» también.
      await expect(page.locator('main button[aria-busy="true"]')).toHaveCount(1);
      // GA SET-1: «Datos del consultorio» ya no está al lado (otra pestaña); la tarjeta vecina es «Reglas de la agenda».
      await expect(page.locator('[data-agenda-rules-card] button[aria-busy="true"]')).toHaveCount(0);
      await save.click({ force: true });
      expect(held.extraWhileHeld()).toBe(0);
      await held.release();
    } finally {
      await held.dispose();
    }
    await expect(save).toHaveText("Guardado ✓");
    await expect(page.locator('main button[aria-busy="true"]')).toHaveCount(0);
    await expect
      .poll(() => withDb(async (db) => (await db.tenant.findUniqueOrThrow({ where: { id: f.tenantId }, select: { businessHoursEnd: true } })).businessHoursEnd))
      .toBe(Number(next));
    await expect(page.getByText("Algo salió mal")).toHaveCount(0);
  } finally {
    await s.ctx.close();
  }
});

test("[CF5-E2] reprogramar un turno desde el drawer → toast «Turno reprogramado»", async ({ browser }) => {
  const f = fx!;
  const patient = f.patients[0];
  const day = arDay(1);
  const booking = await withDb((db) =>
    db.booking.create({
      data: {
        tenantId: f.tenantId,
        patientId: patient.id,
        practitionerId: f.practitionerId,
        serviceId: f.serviceA.id,
        locationId: f.locationId,
        scheduledFor: arAt(day, 9),
        durationMin: 60,
        status: "CONFIRMED",
        idempotencyKey: `e2e-cf5-e2-${f.tenantId}`,
      },
      select: { id: true },
    })
  );
  const s = await loginAs(browser, f.owner);
  try {
    const page = s.page;
    await page.goto(`/agenda?view=timeline&date=${day}`);
    await page.getByRole("button", { name: new RegExp(patient.lastName) }).first().click();
    const drawer = page.getByRole("dialog", { name: "Turno" });
    await expect(drawer).toBeVisible();
    await drawer.getByRole("button", { name: "Reprogramar" }).click();
    await drawer.locator('input[type="date"]').first().fill(day);
    await drawer.getByLabel("Hora", { exact: true }).selectOption("15");
    await drawer.getByLabel("Minutos", { exact: true }).selectOption("00");
    await drawer.getByRole("button", { name: "Guardar nuevo horario" }).click();
    await expect(page.getByText("Turno reprogramado", { exact: true })).toBeVisible();
    await expect
      .poll(async () =>
        (await withDb((db) => db.booking.findUniqueOrThrow({ where: { id: booking.id }, select: { scheduledFor: true } }))).scheduledFor.toISOString()
      )
      .toBe(arAt(day, 15).toISOString());
    await expect(page.getByText("Algo salió mal")).toHaveCount(0);
  } finally {
    await s.ctx.close();
  }
});

test("[CF5-E3] ficha: cancelar un turno de un plan desde «Turnos» → «Planes» se actualiza sin recargar", async ({ browser }) => {
  const f = fx!;
  const patient = f.patients[1];
  const s = await loginAs(browser, f.owner);
  try {
    const page = s.page;
    await page.goto(`/pacientes/${patient.id}`);
    const sections = page.getByRole("navigation", { name: "Secciones del perfil del paciente" });

    // Plan de 2 sesiones los lunes a las 10:00 (el mismo flujo de `plan.spec.ts`): crea el plan y sus 2 turnos.
    await sections.getByRole("button", { name: /^Planes/ }).click();
    await page.getByRole("button", { name: "Plan nuevo" }).click();
    const drawer = page.getByRole("dialog", { name: "Nuevo plan" });
    await expect(drawer).toBeVisible();
    await drawer.getByRole("radio", { name: "Kinesiología" }).check();
    await drawer.getByLabel("Servicio", { exact: true }).selectOption(f.serviceA.id);
    await drawer.getByLabel("Profesional responsable", { exact: true }).selectOption(f.practitionerId);
    await drawer.getByLabel("Inicio", { exact: true }).fill(arDay(1));
    await drawer.getByLabel("Cantidad de sesiones", { exact: true }).fill("2");
    await drawer.getByRole("button", { name: "Lunes", exact: true }).click();
    await drawer.getByLabel("Lunes: hora", { exact: true }).selectOption("10");
    await drawer.getByLabel("Lunes: minutos", { exact: true }).selectOption("00");
    await drawer.getByRole("button", { name: "Ver turnos" }).click();
    await expect(drawer.getByText("Revisá los turnos")).toBeVisible();
    await drawer.getByRole("button", { name: /^Crear plan/ }).click();
    await expect(page.getByText("Plan creado")).toBeVisible();
    await expect(drawer).toBeHidden();

    // Planes ya cargó su copia: las dos sesiones «Con turno».
    const rows = page.getByTestId("plan-session-row");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toHaveAttribute("data-state", "booked");
    await expect(rows.nth(1)).toHaveAttribute("data-state", "booked");
    await markNoReload(page);

    // «Turnos» → cancelar el PRIMER turno del plan (el más próximo arriba).
    await sections.getByRole("button", { name: /^Turnos/ }).click();
    const menuBtn = page.getByRole("button", { name: "Acciones del turno" }).first();
    await expect(menuBtn).toBeVisible();
    await menuBtn.click();
    await page.getByRole("menu", { name: "Acciones del turno" }).getByRole("menuitem", { name: "Cancelar turno" }).click();
    await expect
      .poll(() =>
        withDb((db) => db.booking.count({ where: { tenantId: f.tenantId, patientId: patient.id, status: "CANCELLED" } }))
      )
      .toBe(1);

    // De vuelta en «Planes», SIN recargar: una de las dos sesiones ya no está «Con turno».
    await sections.getByRole("button", { name: /^Planes/ }).click();
    await expect(rows).toHaveCount(2);
    await expect(page.locator('[data-testid="plan-session-row"][data-state="booked"]')).toHaveCount(1);
    await expectNoReload(page);
    await expect(page.getByText("Algo salió mal")).toHaveCount(0);
  } finally {
    await s.ctx.close();
  }
});

test("[CF5-E4] crear un turno sin red → toast de red, el modal queda abierto con sus datos, sin «Algo salió mal»", async ({ browser }) => {
  const f = fx!;
  const patient = f.patients[2];
  const day = arDay(2);
  const s = await loginAs(browser, f.owner);
  try {
    const page = s.page;
    await page.goto(`/agenda?view=timeline&date=${day}`);
    await page.getByRole("button", { name: "Nuevo turno", exact: true }).first().click();
    const dialog = page.getByRole("dialog", { name: "Nuevo turno" });
    await expect(dialog).toBeVisible();
    const pro = dialog.getByLabel("Profesional");
    if (await pro.count()) await pro.selectOption(f.practitionerId);
    await dialog.getByLabel("Servicio").selectOption(f.serviceA.id);
    await dialog.getByRole("combobox", { name: "Buscar paciente" }).fill(patient.lastName);
    await dialog.getByRole("option", { name: new RegExp(patient.lastName) }).first().click();
    // GA WA2 (BK-E2E, D-BK-1): la hora manual va plegada detrás de «¿Otro horario? Cargalo a mano»: se abre antes de cargarla.
    await dialog.getByRole("button", { name: "¿Otro horario? Cargalo a mano" }).click();
    await dialog.locator('input[type="date"]').first().fill(day);
    await dialog.getByLabel("Hora", { exact: true }).selectOption("12");
    await dialog.getByLabel("Minutos", { exact: true }).selectOption("00");

    const held = await holdNextAction(page);
    try {
      await dialog.getByRole("button", { name: "Crear turno" }).click();
      await held.seen;
      await held.failNetwork();
    } finally {
      await held.dispose();
    }
    await expect(page.getByText("No pudimos conectar. Revisá la conexión y probá de nuevo.").first()).toBeVisible();
    // El modal sigue abierto con lo cargado (nada se perdió) y la pantalla en pie.
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(new RegExp(patient.lastName)).first()).toBeVisible();
    await expect(dialog.getByLabel("Servicio")).toHaveValue(f.serviceA.id);
    await expect(dialog.getByLabel("Hora", { exact: true })).toHaveValue("12");
    await expect(page.getByText("Algo salió mal")).toHaveCount(0);
    expect(await withDb((db) => db.booking.count({ where: { tenantId: f.tenantId, patientId: patient.id } }))).toBe(0);

    // Con la red de vuelta, el MISMO modal crea el turno.
    await dialog.getByRole("button", { name: "Crear turno" }).click();
    await expect(page.getByText("Turno creado")).toBeVisible();
    await expect(dialog).toBeHidden();
    expect(await withDb((db) => db.booking.count({ where: { tenantId: f.tenantId, patientId: patient.id } }))).toBe(1);
  } finally {
    await s.ctx.close();
  }
});

test("[CF5-E5] subir el logo en General → aparece en el chrome sin recargar", async ({ browser }) => {
  const f = fx!;
  const s = await loginAs(browser, f.owner);
  try {
    const page = s.page;
    await page.goto("/configuracion?tab=general");
    const chromeLogo = page.locator("aside [data-tenant-logo], header [data-tenant-logo]");
    await expect(page.locator("#practice-asset-logo")).toBeAttached();
    await expect(chromeLogo).toHaveCount(0);
    await markNoReload(page);

    await page.locator("#practice-asset-logo").setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: pngOf(64, [20, 120, 200]) });
    await expect(page.getByText("Imagen guardada.")).toBeVisible();
    // El layout `(app)` re-renderiza con la versión nueva: el logo llega al chrome (la URL lleva `?v=<logoUpdatedAt>`).
    await expect(chromeLogo.first()).toBeVisible();
    await expect(chromeLogo.first()).toHaveAttribute("src", new RegExp(`/api/consultorio/logo\\?t=${f.tenantId}&v=\\d+`));
    await expect
      .poll(() => chromeLogo.first().evaluate((img) => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth))
      .toBe(64);
    await expectNoReload(page);
  } finally {
    await s.ctx.close();
  }
});

// GA SET-1/2: «Funciones del consultorio» ya no existe en General; el interruptor de los turnos online vive en
// «Turnero y portal» (`turnero#funciones`) y Plan y uso lo enlaza con el rótulo de la pestaña. El tope de turnos se fue a
// «Horarios y reglas», que no tiene links a otra pestaña: el dirty-guard se prueba en «Datos del consultorio» (Nombre)
// con el link a «Mensajes con soporte» de la tarjeta Marca. Mismo contrato: el link cambia de pestaña en el lugar y,
// con cambios sin guardar, pregunta nombrando la pestaña (`CONFIG_TAB_LABEL`).
test("[CF5-E7] un link de un aviso en Configuración cambia de pestaña en el lugar y, con cambios sin guardar, pide confirmación", async ({ browser }) => {
  const f = fx!;
  const s = await loginAs(browser, f.owner);
  try {
    const page = s.page;

    // Sin cambios: «Plan y uso» → «Turnero y portal» lleva a `turnero#funciones`, sin navegar.
    await gotoConfigTab(page, "plan");
    await markNoReload(page);
    const funciones = page.locator("main").getByRole("link", { name: "Turnero y portal", exact: true });
    await expect(funciones).toBeVisible();
    await funciones.click();
    await expectActiveConfigTab(page, "turnero");
    await expect(page).not.toHaveURL(/tab=plan/);
    await expect(page).toHaveURL(/\/configuracion\?tab=turnero#funciones$/);
    await expect(page.locator("#funciones")).toBeInViewport();
    await expectNoReload(page);

    // Con cambios sin guardar en «Datos del consultorio» (Contacto, que avisa al dirty-guard; ver C7-QA del Nombre): el
    // link a «Mensajes con soporte» pide confirmación.
    await openConfigTab(page, "general");
    const name = page.locator("#contacto").getByLabel("Teléfono", { exact: true });
    await name.fill("11 5555-0707");
    const supportLink = page.locator("#marca").getByRole("link", { name: "Mensajes con soporte" });
    await supportLink.click();
    const confirm = page.getByRole("dialog", { name: "¿Descartar los cambios sin guardar?" });
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText("Tenés cambios sin guardar en Datos del consultorio.");
    // «Seguir editando»: se queda en Datos del consultorio con lo tipeado.
    await confirm.getByRole("button", { name: "Seguir editando" }).click();
    await expect(confirm).toBeHidden();
    await expectActiveConfigTab(page, "general");
    await expect(name).toHaveValue("11 5555-0707");
    // «Descartar»: cambia a Mensajes con soporte en el lugar.
    await supportLink.click();
    await expect(confirm).toBeVisible();
    await confirm.getByRole("button", { name: "Descartar" }).click();
    await expectActiveConfigTab(page, "soporte");
    await expect(page).toHaveURL(/tab=soporte/);
    await expectNoReload(page);
  } finally {
    await s.ctx.close();
  }
});

/**
 * H-ZF2-1. El Titular con 2FA por email (`UserProfile.twoFactorEmail`) entra por el camino REAL: contraseña → «Verificá
 * que sos vos» → código de recuperación. El código se siembra en la base con el MISMO HMAC que `recoveryHash`
 * (`lib/two-factor-internal.ts`: clave derivada de `SUPABASE_SERVICE_ROLE_KEY`, que en la suite es el literal de
 * `start-server.mjs`). El código de recuperación también deja un step-up fresco (`kine_stepup`): se borra esa cookie
 * para que el reintegro tenga que pedirlo, que es lo que se prueba.
 */
const E2E_SERVICE_ROLE_KEY = "e2e-service-key";
function recoveryHashForTest(userId: string, code: string): string {
  const key = createHmac("sha256", E2E_SERVICE_ROLE_KEY).update("kinesoft:two-factor-codes:v1").digest();
  return createHmac("sha256", key).update(`recovery.${userId}.${code}`).digest("hex");
}

test("[CF5-ZF2-E1] reintegrar un cobro de la cuenta del consultorio pide «Confirmá que sos vos»; cancelar no deja error", async ({ browser }) => {
  const f = fx!;
  const patient = f.patients[3];
  const recovery = "abcdefghjk";
  const chargeId = await withDb(async (db) => {
    await db.userProfile.update({ where: { id: f.owner.id }, data: { twoFactorEmail: true } });
    await db.twoFactorRecoveryCode.create({ data: { userId: f.owner.id, codeHash: recoveryHashForTest(f.owner.id, recovery) } });
    const acc = await db.mpAccount.create({
      data: {
        tenantId: f.tenantId,
        practitionerId: null,
        kind: "CLINIC",
        mpUserId: String(Date.now()).slice(-12),
        mpNickname: "CONSULTORIO_E2E",
        liveMode: false,
        webhookRef: randomBytes(16).toString("base64url"),
        status: "ACTIVE",
        connectedByUserId: f.owner.id,
        connectedAt: new Date(),
      },
      select: { id: true },
    });
    const b = await db.booking.create({
      data: {
        tenantId: f.tenantId,
        patientId: patient.id,
        practitionerId: f.practitionerId,
        serviceId: f.serviceA.id,
        locationId: f.locationId,
        scheduledFor: arAt(arDay(3), 11),
        durationMin: 60,
        status: "CONFIRMED",
        copagoCents: 5000,
        paymentStatus: "PAID",
        copagoPaymentMethod: "MERCADO_PAGO",
        copagoPaidAt: new Date(),
        idempotencyKey: `e2e-cf5-zf2-${f.tenantId}`,
      },
      select: { id: true },
    });
    const now = new Date();
    // El trigger de M18 exige que nazca ACTIVE (sin comprobante) y pase a PAID con un UPDATE: el mismo camino que el
    // webhook de Mercado Pago (`ACTIVE → PAID` con el comprobante completo).
    const c = await db.onlineCharge.create({
      data: {
        tenantId: f.tenantId,
        origin: "TURNERO",
        kind: "FULL",
        mpAccountId: acc.id,
        practitionerId: f.practitionerId,
        patientId: patient.id,
        bookingId: b.id,
        amountCents: 5000,
        copagoBasisCents: 5000,
        expiresAt: new Date(now.getTime() + 3600_000),
        idempotencyKey: `turnero:${b.id}`,
      },
      select: { id: true },
    });
    await db.onlineCharge.update({
      where: { id: c.id },
      data: {
        status: "PAID",
        mpPaymentId: `9${Date.now()}`,
        mpStatus: "approved",
        mpStatusDetail: "accredited",
        paidAmountCents: 5000,
        approvedAt: now,
        settledAt: now,
      },
    });
    return c.id;
  });

  // Login propio (no `loginAs`: con 2FA la sesión pasa por /verificar-acceso).
  const ctx = await browser.newContext({
    baseURL: E2E_BASE_URL,
    storageState: { cookies: [], origins: [] },
    locale: "es-AR",
    timezoneId: "America/Argentina/Buenos_Aires",
    viewport: { width: 1366, height: 768 },
  });
  await blockExternal(ctx);
  try {
    const page = await ctx.newPage();
    await page.goto("/login");
    await page.getByLabel("Email").fill(f.owner.email);
    await page.getByLabel("Contraseña", { exact: true }).fill(f.owner.password);
    await page.getByRole("button", { name: "Ingresar" }).click();
    await page.waitForURL(/\/verificar-acceso/);
    await page.getByRole("button", { name: "Usar un código de recuperación" }).click();
    await page.locator('input[name="recovery"]').fill(recovery);
    await page.getByRole("button", { name: /^(Verificar|Continuar|Entrar)/ }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/verificar-acceso") && !u.pathname.startsWith("/login"));
    await ctx.clearCookies({ name: "kine_stepup" });

    await page.goto("/cobros");
    const row = page.locator(`tr[data-charge="${chargeId}"]`);
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: /^Reintegrar/ }).click();
    const confirm = page.getByRole("dialog", { name: /^¿Reintegrar \$\s*50\?$/ });
    await expect(confirm).toBeVisible();
    await confirm.getByRole("button", { name: "Reintegrar", exact: true }).click();
    const stepUp = page.getByRole("dialog", { name: "Confirmá que sos vos" });
    await expect(stepUp).toBeVisible();
    await stepUp.getByRole("button", { name: "Cancelar" }).click();
    await expect(stepUp).toBeHidden();
    // ZB-9: cancelar el desafío propio no es un error.
    await expect(page.getByText("No se guardó")).toHaveCount(0);
    await expect(page.getByText("Algo salió mal")).toHaveCount(0);
    const c = await withDb((db) => db.onlineCharge.findUniqueOrThrow({ where: { id: chargeId }, select: { status: true, rawPayload: true } }));
    expect(c.status).toBe("PAID");
    expect(c.rawPayload).toBeNull();
  } finally {
    await ctx.close();
    await withDb((db) => db.userProfile.update({ where: { id: f.owner.id }, data: { twoFactorEmail: false } }));
  }
});
