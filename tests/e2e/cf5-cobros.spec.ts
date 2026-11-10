import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import { ownerClient } from "../helpers/tenant-factory";
import { arAt, arDay, createCfTenant, deleteCfTenant, type CfTenant } from "./support/cf";
import { arsRe } from "./support/cf2";
import { E2E_BASE_URL } from "./support/e2e-constants.mjs";
import { blockExternal, loginAs } from "./support/plans";

/**
 * CF5-E2E (tanda CF5a, ola MON-W4; `wip-20/cf5-design-mon.md` §5 fila W4, `cf5-design-ux.md` §5 [CF5-E6]) · lo que
 * cambió CF5 en la plata de Mercado Pago, de punta a punta contra el server de la suite (GoTrue falso, Mercado Pago
 * FALSO del mismo proceso, Docker local). Nada contra prod, nada de seeds:
 *
 *  1. [CF5-E2E1] pago TARDÍO (D-CF5-1): la pasarela de 15 min ya venció cuando el pago se aprueba → el turno queda
 *     cancelado y PAGADO por Mercado Pago, visible en Facturación → «Imputar o reintegrar» → imputar (exacto) a otro
 *     turno impago del mismo paciente y profesional → el destino queda pagado y la Caja lo cuenta UNA vez.
 *  2. [CF5-E2E2] reintegrar desde /cobros como el profesional dueño de la cuenta (D-CF5-7) → «Reintegrado», un aviso.
 *  3. [CF5-E2E3] bloqueo durante la pasarela (D-CF5-9): el paciente está en el checkout, el staff bloquea ese horario →
 *     ve el aviso previo y «Bloquear igual» → el paciente ve «El profesional bloqueó ese horario».
 *  4. [CF5-E2E4] reintento con doble pago (D-CF5-8/12): rechazado → /failed; entran DOS pagos aprobados (otra pestaña)
 *     → el segundo se reintegra solo; «Intentar de nuevo» (POST a `/booking/<id>/pagar`) va a /ok sin abrir otro checkout.
 *  5. [CF5-E6] la Secretaria ve «Hola, <nombre>» en el Inicio y los turnos del consultorio (no ceros).
 *  6. [CF5-E2E5] reconexión forzada (D-CF5-15, F5) → «Reconectá tu Mercado Pago» en la campana. Va ÚLTIMO: deja la
 *     cuenta a reconectar.
 *
 * Consultorio PROPIO (`support/cf.ts`, Consultorio · General, con Secretaria): `mp-connect.spec.ts` exige arrancar sin
 * cuenta conectada en el consultorio de siempre, y este archivo corre antes (orden alfabético, `workers: 1`). La cuenta
 * se conecta por el OAuth del simulador (los tokens viven en el proceso del server, ver `support/mp.ts`) con el
 * «Vendedor de prueba 2»: el 1 lo usan `mp-connect`/`turnero-cobro`/`payment-link`/`turnero-pasarela`, y «Forzar
 * reconexión» (paso 6) es por vendedor.
 *
 * Por qué el paso 6 no usa `fakeMpRevokeApp`: vive en memoria del proceso del server (`lib/mp-connect/fake-mp.ts`) y el
 * panel del simulador solo expone «Forzar reconexión» (invalida el refresh). Se combina con el vencimiento del access
 * token en la base (la credencial «por vencer» que sugiere el contrato de MPX): el siguiente pedido refresca, MP responde
 * `invalid_grant` y la cuenta pasa a REAUTH con el aviso. Es el mismo camino de marca + aviso que la app revocada (el
 * 401 con token vigente solo agrega el refresh forzado antes, cubierto por `[CF5-MPX6]`).
 */

const SELLER_LABEL = "Vendedor de prueba 2";
const COPAGO_CENTS = 5000;

let fx: CfTenant | null = null;
/** Turno impago del paciente del paso 1 (destino de la imputación) y el cobro tardío. Los usa el paso 2. */
let late: { chargeId: string; sourceBookingId: string; targetBookingId: string; patientId: string } | null = null;

test.describe.configure({ mode: "serial" });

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
    fx = await createCfTenant(db, { saasPlan: "CONSULTORIO", vertical: "GENERAL", withAssistant: true, patients: [{ firstName: "Inés", lastName: "Inicio CF5" }] });
    // Nombre de la Secretaria para el saludo ([CF5-E6]): la factory la crea con un nombre genérico.
    await db.userProfile.update({ where: { id: fx.assistant!.id }, data: { fullName: "Sofía Secretaria CF5" } });
    fx.assistant!.fullName = "Sofía Secretaria CF5";
    // Dos turnos de HOY a las 07:00 y 07:30 (fuera de la franja del turnero, 08-19: no le cambian la grilla) para que el
    // Inicio de la Secretaria tenga números del consultorio.
    for (const [i, mm] of [0, 30].entries()) {
      await db.booking.create({
        data: {
          tenantId: fx.tenantId,
          patientId: fx.patients[0].id,
          practitionerId: fx.practitionerId,
          serviceId: fx.serviceB.id,
          locationId: fx.locationId,
          scheduledFor: arAt(arDay(0), 7, mm),
          durationMin: 30,
          status: "CONFIRMED",
          idempotencyKey: `e2e-cf5-today-${i}-${fx.tenantId}`,
        },
      });
    }
    // Con «Particular» en $ 0 el turnero no cobra (PEND-a): $ 50, como `turnero-pasarela`. Cobro obligatorio = pasarela.
    await db.insurer.updateMany({ where: { tenantId: fx.tenantId, isParticular: true }, data: { copagoCents: COPAGO_CENTS } });
    const policy = {
      mode: "REQUIRED" as const,
      chargeKind: "COPAGO" as const,
      fixedCents: null,
      percentBps: null,
      useClinicAccount: false,
      cancellationNote: null,
      updatedByUserId: fx.owner.id,
    };
    await db.bookingPaymentPolicy.upsert({ where: { tenantId: fx.tenantId }, create: { tenantId: fx.tenantId, ...policy }, update: policy });
  });
});

test.afterAll(async () => {
  await withDb((db) => deleteCfTenant(db, fx));
});

/** Sesión del Titular (profesional dueño de la cuenta de Mercado Pago). */
async function ownerSession(browser: Browser) {
  return loginAs(browser, fx!.owner);
}

/** Contexto público del paciente, con IP propia: `pub:submit` limita a 5 reservas cada 5' por IP. */
async function patientContext(browser: Browser, ipTail: number): Promise<BrowserContext> {
  const ctx = await browser.newContext({
    baseURL: E2E_BASE_URL,
    locale: "es-AR",
    timezoneId: "America/Argentina/Buenos_Aires",
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    extraHTTPHeaders: { "x-forwarded-for": `10.55.${(process.pid % 250) + 1}.${ipTail}` },
  });
  await blockExternal(ctx);
  return ctx;
}

/** Conecta el Mercado Pago del Titular con el vendedor 2 del simulador, por la UI (como `support/mp.ts`). */
async function connectSellerViaUi(page: Page): Promise<void> {
  const active = await withDb((db) =>
    db.mpAccount.findFirst({ where: { tenantId: fx!.tenantId, practitionerId: fx!.practitionerId, status: "ACTIVE" }, select: { id: true } })
  );
  if (active) return;
  await page.goto("/configuracion?tab=mercado-pago");
  const panel = page.locator("[data-my-mp-panel]");
  await expect(panel.getByText("Sin conectar", { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "Conectar Mercado Pago" }).click();
  await page.waitForURL(/\/api\/mp\/fake\/authorization/);
  await page.getByRole("button", { name: `Autorizar como ${SELLER_LABEL}` }).click();
  await page.waitForURL(/\/configuracion/);
  await expect(page.getByText("Listo: tu Mercado Pago quedó conectado.")).toBeVisible();
}

type Hold = { bookingId: string; patientId: string; checkoutUrl: string; slotIso: string };

/**
 * Turnero → servicio A → el horario `slotIndex` de la grilla (de a 30', el servicio dura 60': 0, 2, 4… no se pisan) →
 * datos → «Pagar y reservar» → queda en el checkout del simulador SIN pagar (la reserva retiene el horario).
 */
async function reserveToCheckout(page: Page, slotIndex: number, who: string): Promise<Hold> {
  const f = fx!;
  await page.goto(`/c/${f.slug}/booking`);
  await expect(page.getByRole("heading", { level: 1, name: "Reservá tu turno" })).toBeVisible();
  await page.getByRole("button", { name: new RegExp(f.serviceA.name) }).click();
  await page.getByRole("button", { name: "Continuar" }).click();
  const slot = page.locator("button[data-slot-iso]").nth(slotIndex);
  await expect(slot).toBeVisible({ timeout: 20_000 });
  const slotIso = (await slot.getAttribute("data-slot-iso"))!;
  await slot.click();
  await page.getByRole("button", { name: "Continuar" }).click();
  const dni = `3${Date.now().toString().slice(-7)}`;
  await page.locator("#booking-firstName").fill(who);
  await page.locator("#booking-lastName").fill("Cobros CF5 E2E");
  await page.locator("#booking-email").fill(`cf5.${dni}@example.com`);
  await page.locator("#booking-phone").fill(`11555${dni.slice(-5)}`);
  await page.locator("#booking-documentId").fill(dni);
  if (await page.locator("#booking-title").count()) await page.locator("#booking-title").fill("Control");
  else if (await page.locator("#booking-notes").count()) await page.locator("#booking-notes").fill("Control");
  await expect(page.getByText(/Para confirmar el turno se paga con Mercado Pago: \$\s*50/)).toBeVisible();
  await page.getByRole("button", { name: "Pagar y reservar" }).click();
  await page.waitForURL(/\/api\/mp\/fake\/checkout\//);
  const checkoutUrl = page.url();
  const b = await withDb((db) =>
    db.booking.findFirstOrThrow({
      where: { tenantId: f.tenantId, scheduledFor: new Date(slotIso), patient: { documentId: { contains: dni.slice(1) } } },
      select: { id: true, status: true, patientId: true },
    })
  );
  expect(b.status).toBe("PENDING");
  return { bookingId: b.id, patientId: b.patientId!, checkoutUrl, slotIso };
}

/** El único cobro online de un turno (el del turnero). */
async function chargeOf(bookingId: string) {
  return withDb((db) =>
    db.onlineCharge.findFirstOrThrow({
      where: { tenantId: fx!.tenantId, bookingId },
      select: { id: true, status: true, amountCents: true, cancelReason: true, imputedBookingId: true, imputedKind: true, rawPayload: true },
    })
  );
}

test("[CF5-E2E1] pago tardío → pagado por Mercado Pago en Facturación → imputar a otro turno impago (exacto) → la Caja lo cuenta una vez", async ({ browser }) => {
  const f = fx!;
  const staff = await ownerSession(browser);
  const pctx = await patientContext(browser, 11);
  try {
    await connectSellerViaUi(staff.page);
    const page = await pctx.newPage();
    const hold = await reserveToCheckout(page, 0, "Tardía");

    // La pasarela venció: el alta de la reserva queda 20' atrás (15' de pasarela + 2' de tolerancia de reloj). La
    // preferencia del simulador sigue abierta (vence con el reloj real): es el pago que MP aprueba tarde.
    await withDb((db) => db.booking.update({ where: { id: hold.bookingId }, data: { createdAt: new Date(Date.now() - 20 * 60_000) } }));
    await page.getByRole("button", { name: "Simular pago aprobado" }).click();
    await page.waitForURL(new RegExp(`/booking/${hold.bookingId}/`));

    // D-CF5-1: cancelado por la pasarela vencida, pero PAGADO por Mercado Pago (antes quedaba impago e invisible).
    await expect
      .poll(() => withDb((db) => db.booking.findUniqueOrThrow({ where: { id: hold.bookingId }, select: { status: true, paymentStatus: true, copagoPaymentMethod: true } })))
      .toEqual({ status: "CANCELLED", paymentStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO" });
    const charge = await chargeOf(hold.bookingId);
    expect(charge).toMatchObject({ status: "PAID", amountCents: COPAGO_CENTS, imputedBookingId: null });

    // El turno impago del MISMO paciente y profesional al que corresponde el pago (mañana 16:00, copago $ 50).
    const target = await withDb((db) =>
      db.booking.create({
        data: {
          tenantId: f.tenantId,
          patientId: hold.patientId,
          practitionerId: f.practitionerId,
          serviceId: f.serviceA.id,
          locationId: f.locationId,
          scheduledFor: arAt(arDay(1), 16),
          durationMin: 60,
          status: "CONFIRMED",
          copagoCents: COPAGO_CENTS,
          idempotencyKey: `e2e-cf5-target-${hold.bookingId}`,
        },
        select: { id: true },
      })
    );
    late = { chargeId: charge.id, sourceBookingId: hold.bookingId, targetBookingId: target.id, patientId: hold.patientId };

    // Facturación del paciente: la fila del cancelado ofrece «Imputar o reintegrar».
    const s = staff.page;
    await s.goto(`/pacientes/${hold.patientId}`);
    await s.getByRole("navigation", { name: "Secciones del perfil del paciente" }).getByRole("button", { name: /^Facturación/ }).click();
    const money = s.getByRole("button", { name: "Imputar o reintegrar" });
    await expect(money).toHaveCount(1);
    await money.click();
    const modal = s.getByRole("dialog", { name: "Pago de Mercado Pago" });
    await expect(modal).toBeVisible();
    await modal.getByRole("button", { name: /^Imputar a un turno/ }).click();

    const drawer = s.getByRole("dialog", { name: "Imputar el pago a otro turno" });
    await expect(drawer.locator('[data-impute="ready"]')).toBeVisible();
    const option = drawer.locator(`[data-target="${target.id}"]`);
    await expect(option).toHaveAttribute("data-fit", "exact");
    await expect(option).toContainText("Lo cubre entero");
    await option.getByRole("radio").check();
    await drawer.getByRole("button", { name: "Imputar", exact: true }).click();
    const confirm = s.getByRole("dialog", { name: "¿Imputar el pago?" });
    await expect(confirm).toContainText("El turno queda pagado. No se puede deshacer.");
    await confirm.getByRole("button", { name: "Imputar", exact: true }).click();
    await expect(s.getByText(/^Pago imputado al turno del /)).toBeVisible();

    // Efecto: el destino quedó pagado por Mercado Pago; el cobro, imputado (FULL) a él.
    await expect
      .poll(() => withDb((db) => db.booking.findUniqueOrThrow({ where: { id: target.id }, select: { paymentStatus: true, copagoPaymentMethod: true } })))
      .toEqual({ paymentStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO" });
    expect(await chargeOf(hold.bookingId)).toMatchObject({ status: "PAID", imputedBookingId: target.id, imputedKind: "FULL" });

    // Caja de hoy: $ 50 UNA vez (el pago, no el pago + el destino «pagado»).
    await s.goto("/caja");
    const table = s.getByRole("table", { name: "Cobrado por profesional" });
    await expect(table).toBeVisible();
    await expect(table.locator("tfoot")).toContainText(arsRe(COPAGO_CENTS));
    await expect(table.locator("tfoot")).not.toContainText(arsRe(2 * COPAGO_CENTS));
  } finally {
    await pctx.close();
    await staff.ctx.close();
  }
});

test("[CF5-E2E2] reintegrar desde /cobros como el profesional dueño de la cuenta → «Reintegrado» y un aviso", async ({ browser }) => {
  const f = fx!;
  const l = late!;
  test.skip(!l, "depende del pago tardío de [CF5-E2E1]");
  const staff = await ownerSession(browser);
  try {
    const s = staff.page;
    await s.goto("/cobros");
    const row = s.locator(`tr[data-charge="${l.chargeId}"]`);
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: /^Reintegrar/ }).click();
    const confirm = s.getByRole("dialog", { name: /^¿Reintegrar \$\s*50\?$/ });
    await expect(confirm).toBeVisible();
    // El pago está imputado: la confirmación avisa que el destino vuelve a quedar por cobrar.
    await expect(confirm).toContainText(/Este pago cubre el turno del .+: si lo reintegrás, ese turno vuelve a quedar por cobrar\./);
    await confirm.getByRole("button", { name: "Reintegrar", exact: true }).click();
    await expect(s.getByText(/^(Reintegro hecho: Mercado Pago ya le devolvió \$\s*50\.|Pedimos el reintegro: Mercado Pago lo confirma en unos minutos\.)$/)).toBeVisible();

    await expect.poll(async () => (await chargeOf(l.sourceBookingId)).status).toBe("REFUNDED");
    await expect(row).toContainText("Reintegrado");
    // El destino de la imputación vuelve a quedar por cobrar (ACT3): ya no está PAID.
    const target = await withDb((db) => db.booking.findUniqueOrThrow({ where: { id: l.targetBookingId }, select: { paymentStatus: true } }));
    expect(target.paymentStatus).not.toBe("PAID");
    // UN aviso por destinatario (el Titular y la Secretaria, `notifyTenantOwners`), no uno por cada camino que ve el
    // reintegro (la action y el webhook `payment.updated` que el simulador manda antes de responder).
    const refundNotices = () =>
      withDb((db) => db.notification.findMany({ where: { tenantId: f.tenantId, title: { startsWith: "Reintegro registrado" } }, select: { userId: true } }));
    await expect.poll(async () => (await refundNotices()).some((n) => n.userId === f.owner.id)).toBe(true);
    const perUser = new Map<string, number>();
    for (const n of await refundNotices()) perUser.set(n.userId, (perUser.get(n.userId) ?? 0) + 1);
    expect(perUser.get(f.owner.id)).toBe(1);
    expect([...perUser.values()].every((c) => c === 1)).toBe(true);
  } finally {
    await staff.ctx.close();
  }
});

test("[CF5-E2E3] bloqueo durante la pasarela: aviso previo + «Bloquear igual» → el paciente ve «El profesional bloqueó ese horario»", async ({ browser }) => {
  const f = fx!;
  const staff = await ownerSession(browser);
  const pctx = await patientContext(browser, 12);
  try {
    await connectSellerViaUi(staff.page);
    const page = await pctx.newPage();
    const hold = await reserveToCheckout(page, 4, "Bloqueada");

    // El horario en Argentina (UTC−3 fijo): día, desde y hasta (el servicio dura 60').
    const ar = new Date(new Date(hold.slotIso).getTime() - 3 * 3600_000);
    const day = ar.toISOString().slice(0, 10);
    const [hh, mm] = [ar.getUTCHours(), ar.getUTCMinutes()];
    const s = staff.page;
    await s.goto(`/agenda?view=timeline&date=${day}`);
    await s.getByRole("button", { name: "Nuevo turno", exact: true }).first().click();
    const dialog = s.getByRole("dialog", { name: "Nuevo turno" });
    await expect(dialog).toBeVisible();
    await dialog.locator('[data-mode="block"]').click();
    const blk = s.getByRole("dialog", { name: "Bloquear horario" });
    const proSelect = blk.locator('select[name="blockPractitionerId"]');
    if (await proSelect.count()) await proSelect.selectOption(f.practitionerId);
    await blk.locator('input[name="blockDay"]').fill(day);
    await blk.getByLabel("Desde: hora").selectOption(String(hh));
    await blk.getByLabel("Desde: minutos").selectOption(String(mm));
    await blk.getByLabel("Hasta: hora").selectOption(String(hh + 1));
    await blk.getByLabel("Hasta: minutos").selectOption(String(mm));
    await blk.getByRole("button", { name: "Bloquear horario" }).click();

    // Aviso PREVIO (D-CF5-9): todavía no se escribió nada.
    const warn = blk.getByTestId("payment-holds-warning");
    await expect(warn).toBeVisible();
    await expect(warn).toContainText("Hay 1 reserva online pagándose en ese horario");
    expect(await withDb((db) => db.timeBlock.count({ where: { tenantId: f.tenantId, deletedAt: null } }))).toBe(0);
    expect((await withDb((db) => db.booking.findUniqueOrThrow({ where: { id: hold.bookingId }, select: { status: true } }))).status).toBe("PENDING");
    await warn.getByRole("button", { name: "Bloquear igual" }).click();

    // Efecto: bloqueo creado, reserva anulada con el motivo `slot_blocked`.
    await expect
      .poll(() => withDb((db) => db.booking.findUniqueOrThrow({ where: { id: hold.bookingId }, select: { status: true } })))
      .toEqual({ status: "CANCELLED" });
    expect(await chargeOf(hold.bookingId)).toMatchObject({ status: "CANCELLED", cancelReason: "slot_blocked" });
    expect(await withDb((db) => db.timeBlock.count({ where: { tenantId: f.tenantId, deletedAt: null } }))).toBe(1);

    // El paciente: el link de pago venció y, al volver al sitio, la pantalla dice por qué.
    await page.reload();
    await expect(page.getByText("Este link de pago venció: Mercado Pago no deja pagarlo.")).toBeVisible();
    await page.getByRole("link", { name: "Volver al sitio" }).click();
    await page.waitForURL(new RegExp(`/booking/${hold.bookingId}/failed`));
    await expect(page.getByRole("heading", { level: 1, name: "El turno no quedó reservado" })).toBeVisible();
    await expect(page.getByText("El profesional bloqueó ese horario. Elegí otro.")).toBeVisible();
    await expect(page.getByRole("link", { name: /Elegir otro horario/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /Intentar de nuevo/ })).toHaveCount(0);
  } finally {
    await pctx.close();
    await staff.ctx.close();
  }
});

test("[CF5-E2E4] reintento con doble pago: el segundo se reintegra solo e «Intentar de nuevo» va a /ok sin otro checkout", async ({ browser }) => {
  const pctx = await patientContext(browser, 13);
  try {
    const page = await pctx.newPage();
    const hold = await reserveToCheckout(page, 8, "Doble");
    const prefPath = new URL(hold.checkoutUrl).pathname;

    // 1.er intento rechazado → /failed con «Intentar de nuevo» (form POST a /booking/<id>/pagar).
    await page.getByRole("button", { name: "Simular pago rechazado" }).click();
    await page.waitForURL(new RegExp(`/booking/${hold.bookingId}/failed`));
    const retry = page.getByRole("button", { name: /Intentar de nuevo/ });
    await expect(retry).toBeVisible();
    await expect(page.locator(`form[method="post"][action="/booking/${hold.bookingId}/pagar"]`)).toHaveCount(1);
    // Esta pestaña NO se entera sola (el poller de /failed consulta cada 10 s): es la que vuelve tarde.
    await page.route("**/api/booking/*/status", (r) => r.abort());

    // Mientras tanto, en otra pestaña entran DOS pagos aprobados del mismo link (doble toque / dos pestañas).
    const [a, b] = await Promise.all(
      [0, 1].map(() => pctx.request.post(`${prefPath}/simulate`, { form: { outcome: "approved" }, maxRedirects: 0 }))
    );
    // 303 a la back_url = el pago entró y está aprobado. 200 = la página de resultado del simulador: el pago entró pero
    // ya no está aprobado cuando el simulador responde (el duplicado, reintegrado DENTRO del webhook). Un 410 sería «la
    // preferencia ya venció» (el primero se aplicó antes de que llegara el segundo): el caso no se habría probado.
    const statuses = [a.status(), b.status()].sort();
    expect(statuses, "los dos pagos tienen que entrar").toEqual([200, 303]);

    // El turno quedó confirmado y pagado UNA vez; el segundo pago es un duplicado reintegrado solo (D-CF5-8).
    await expect
      .poll(() => withDb((db) => db.booking.findUniqueOrThrow({ where: { id: hold.bookingId }, select: { status: true, paymentStatus: true } })))
      .toEqual({ status: "CONFIRMED", paymentStatus: "PAID" });
    await expect
      .poll(async () => {
        const raw = (await chargeOf(hold.bookingId)).rawPayload as { duplicates?: { refund?: { state?: string } }[]; flags?: { duplicate?: boolean } } | null;
        return { dups: raw?.duplicates?.map((d) => d.refund?.state) ?? [], flag: raw?.flags?.duplicate ?? false };
      }, { timeout: 20_000 })
      .toEqual({ dups: ["done"], flag: true });
    expect((await chargeOf(hold.bookingId)).status).toBe("PAID");

    // «Intentar de nuevo» con el pago ya aprobado → /ok, sin abrir otro checkout.
    await page.unroute("**/api/booking/*/status");
    const checkoutHits: string[] = [];
    page.on("request", (r) => {
      if (r.url().includes("/api/mp/fake/checkout/")) checkoutHits.push(r.url());
    });
    await retry.click();
    await page.waitForURL(new RegExp(`/booking/${hold.bookingId}/ok`));
    await expect(page.getByRole("heading", { level: 1, name: "¡Turno confirmado!" })).toBeVisible();
    expect(checkoutHits).toEqual([]);
    const charges = await withDb((db) => db.onlineCharge.findMany({ where: { bookingId: hold.bookingId }, select: { status: true } }));
    expect(charges).toEqual([{ status: "PAID" }]);
  } finally {
    await pctx.close();
  }
});

test("[CF5-E6] la Secretaria ve «Hola, <nombre>» en el Inicio y los turnos del consultorio (no ceros)", async ({ browser }) => {
  const f = fx!;
  const s = await loginAs(browser, f.assistant!);
  try {
    await s.page.goto("/dashboard");
    await expect(s.page.getByText("Hola, Sofía", { exact: true })).toBeVisible();
    // Antes de CF5-D el Inicio de quien no atiende contaba con un scope imposible: «Hoy tenés 0 turnos agendados».
    const h1 = s.page.getByRole("heading", { level: 1 });
    // CF5-ZF3 (ZB-8): con números de todo el consultorio el título dice «Hoy hay N …» (no «Hoy tenés»).
    await expect(h1).toContainText(/Hoy hay \d+ turnos? agendados?/);
    const n = Number((await h1.textContent())!.match(/Hoy hay (\d+)/)![1]);
    expect(n).toBeGreaterThanOrEqual(2);
  } finally {
    await s.ctx.close();
  }
});

test("[CF5-E2E5] reconexión forzada: «Reconectá tu Mercado Pago» en la campana", async ({ browser }) => {
  const f = fx!;
  const staff = await ownerSession(browser);
  const pctx = await patientContext(browser, 14);
  try {
    await connectSellerViaUi(staff.page);
    const acc = await withDb((db) =>
      db.mpAccount.findFirstOrThrow({ where: { tenantId: f.tenantId, practitionerId: f.practitionerId, status: "ACTIVE" }, select: { id: true, mpUserId: true } })
    );
    // «Forzar reconexión» del panel del simulador (el refresh responde invalid_grant) + el access token vencido: el
    // próximo pedido a Mercado Pago refresca y la app se entera.
    const forced = await pctx.request.post("/api/mp/fake/panel/reconectar", { form: { seller: acc.mpUserId }, maxRedirects: 0 });
    expect([302, 303, 307]).toContain(forced.status());
    await withDb((db) => db.mpCredential.update({ where: { mpAccountId: acc.id }, data: { accessExpiresAt: new Date(Date.now() - 60_000) } }));

    // El pedido: una reserva del turnero con cobro (crear el link de pago necesita el token).
    const page = await pctx.newPage();
    const f2 = fx!;
    await page.goto(`/c/${f2.slug}/booking`);
    await page.getByRole("button", { name: new RegExp(f2.serviceA.name) }).click();
    await page.getByRole("button", { name: "Continuar" }).click();
    const slot = page.locator("button[data-slot-iso]").nth(12);
    await expect(slot).toBeVisible({ timeout: 20_000 });
    await slot.click();
    await page.getByRole("button", { name: "Continuar" }).click();
    const dni = `4${Date.now().toString().slice(-7)}`;
    await page.locator("#booking-firstName").fill("Reconexión");
    await page.locator("#booking-lastName").fill("Cobros CF5 E2E");
    await page.locator("#booking-email").fill(`cf5.${dni}@example.com`);
    await page.locator("#booking-phone").fill(`11555${dni.slice(-5)}`);
    await page.locator("#booking-documentId").fill(dni);
    if (await page.locator("#booking-notes").count()) await page.locator("#booking-notes").fill("Control");
    await page.getByRole("button", { name: /^(Pagar y reservar|Confirmar turno)$/ }).click();

    await expect
      .poll(() => withDb(async (db) => (await db.mpAccount.findUniqueOrThrow({ where: { id: acc.id }, select: { status: true } })).status), { timeout: 20_000 })
      .toBe("REAUTH_REQUIRED");
    // UN aviso (F5: antes solo avisaba el cron, a los 30 días).
    await expect
      .poll(() => withDb((db) => db.notification.count({ where: { tenantId: f.tenantId, title: "Reconectá tu Mercado Pago" } })))
      .toBe(1);

    const s = staff.page;
    await s.goto("/dashboard");
    await s.getByRole("button", { name: "Notificaciones" }).first().click();
    await expect(s.getByRole("dialog", { name: "Notificaciones" }).getByText("Reconectá tu Mercado Pago")).toBeVisible();
  } finally {
    await pctx.close();
    await staff.ctx.close();
  }
});
