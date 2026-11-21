import { rmSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { ownerClient } from "../helpers/tenant-factory";
import { PRACTITIONER_SERVICE_STALE } from "../../lib/practitioner-config-schemas";
import { createCf2Tenant, deleteCf2Tenant, type Cf2Tenant } from "./support/cf2";
import { E2E_STATE_DIR } from "./support/e2e-constants.mjs";
import { configTabButton, expectActiveConfigTab } from "./support/config-nav";
import { pvLoginAs } from "./support/pv";

/**
 * CF4-E (ola W4, plan §31.2-31.5 y §31.10) · lo que cambió CF4, de punta a punta contra el server de la suite (GoTrue
 * falso, Mercado Pago falso, Docker local):
 *  (a) [CF4-E1] EL BUG (§31.2): un Profesional sin «Configuración» entra por el menú → cae en «Mi agenda» → guarda «Tu
 *      anticipación del turnero» → «Guardado ✓» y el botón «Sin cambios» (deshabilitado, sin `aria-busy`, que es lo
 *      único que lleva el cursor de carga). Antes el botón quedaba con el mismo texto y el cursor de «cargando»: parecía
 *      colgado.
 *  (b) [CF4-E2] servicios sin pisarse (M2/M3, sesión LU): dos pestañas del mismo profesional editan el mismo servicio en
 *      «Mi agenda»; la segunda en guardar recibe «Alguien más cambió este servicio…» y la fila queda como la dejó la
 *      primera.
 *  (c) [CF4-E3] estado público (M1, sesión PUB): `/api/booking/<id>/status` de un turno del staff → 404, igual que uno
 *      inexistente o con forma inválida.
 *  (d) [CF4-E4] pasarela de 15 min: vive en `turnero-pasarela.spec.ts` (tiene que correr DESPUÉS de `mp-connect.spec.ts`,
 *      que exige arrancar sin cuenta de MP conectada; los E2E van en orden alfabético con `workers: 1`).
 *  (e) [CF4-E5] pestaña «Avisos» (§31.5, D-CF4-5): la Secretaria no la ve; el Profesional sí. El E2E corre SIN claves
 *      VAPID (`start-server.mjs` no las pone y `.env.local` no las tiene): «Este dispositivo» muestra «Los avisos en
 *      el celular y la compu todavía no están disponibles.», la tarjeta de los 4 eventos NO se dibuja (serían
 *      switches sin efecto, regla del panel) y el pie tampoco (ZF2/ZB-2). Los 4 interruptores los cubre el render test de PNU y el QA manual.
 *  (f) [CF4-E6] Diagnóstico (NAV): `/diagnostico` → /dashboard y fuera del menú, también para el Profesional (el
 *      Titular del consultorio de siempre lo cubre `[CF4-NAV1]` en `cf-misc.spec.ts`).
 *  (g) [CF4-E7] «Profesional» (PRO): la columna de Pacientes del Titular dice «Profesional», nunca «Kinesiólogo» (la de
 *      la Secretaria la cubre `cf2-pacientes.spec.ts`).
 *
 * Todo en un consultorio propio CLÍNICA · Kine (`support/cf2.ts`: Titular, Profesional y Secretaria), creado y borrado
 * acá. Logins por `pvLoginAs`: IP propia por contexto, así los logins de esta spec no se suman al rate limit por IP
 * (10/min) que comparten las demás.
 */
let fx: Cf2Tenant | null = null;

test.beforeAll(async () => {
  const db = ownerClient();
  try {
    fx = await createCf2Tenant(db);
  } finally {
    await db.$disconnect();
  }
});

test.afterAll(async () => {
  const db = ownerClient();
  try {
    const f = fx;
    await deleteCf2Tenant(db, f);
    if (f) for (const u of [f.owner, f.pro, f.assistant]) rmSync(resolve(E2E_STATE_DIR, `pv-session-${u.id}.json`), { force: true });
  } finally {
    await db.$disconnect();
  }
});


test("[CF4-E1] el bug: el Profesional entra por «Configuración», guarda su anticipación y ve «Guardado ✓» / «Sin cambios»", async ({ browser }) => {
  const f = fx!;
  const s = await pvLoginAs(browser, f.pro, "/dashboard");
  const db = ownerClient();
  try {
    await s.page.goto("/dashboard");
    // Por el menú, no por la URL: era lo que le faltaba (la entrada pedía `tenant.admin`).
    const aside = s.page.getByRole("complementary", { name: "Navegación principal" });
    await aside.getByRole("link", { name: "Configuración" }).click();
    await s.page.waitForURL(/\/configuracion/);
    // GA SET-1 (C-SET5): la barra es `nav[data-config-nav]`; «General» pasó a ser «Datos del consultorio» (`general`).
    await expectActiveConfigTab(s.page, "mi-agenda");
    await expect(configTabButton(s.page, "general")).toHaveCount(0);

    const lead = s.page.getByRole("radiogroup", { name: "Tu anticipación del turnero" });
    const box = s.page.locator("fieldset").filter({ has: lead });
    await expect(lead).toBeVisible();
    // Sin cambios todavía: el botón ya lo dice (no un «Guardar anticipación» deshabilitado que parece normal).
    await expect(box.getByRole("button", { name: "Sin cambios" })).toBeDisabled();

    await lead.getByRole("radio", { name: /^Propia/ }).check();
    await s.page.getByLabel("Tu anticipación mínima").fill("2");
    await s.page.getByLabel("Unidad de tu anticipación").selectOption("days");
    const save = box.getByRole("button", { name: "Guardar anticipación" });
    await expect(save).toBeEnabled();
    await save.click();

    await expect(box.getByRole("status")).toHaveText("Guardado ✓");
    const done = box.getByRole("button", { name: "Sin cambios" });
    await expect(done).toBeDisabled();
    await expect(done).not.toHaveAttribute("aria-busy", /.*/);
    // Deshabilitado = `not-allowed` (nunca el cursor de «cargando», que es solo de `aria-busy`).
    expect(await done.evaluate((el) => getComputedStyle(el).cursor)).toBe("not-allowed");
    await expect
      .poll(async () => (await db.practitioner.findUniqueOrThrow({ where: { id: f.pro.practitionerId }, select: { publicMinLeadMinutes: true } })).publicMinLeadMinutes)
      .toBe(2 * 24 * 60);

    // Persiste al recargar.
    await s.page.reload();
    await expectActiveConfigTab(s.page, "mi-agenda");
    await expect(s.page.getByLabel("Tu anticipación mínima")).toHaveValue("2");
    await expect(s.page.getByLabel("Unidad de tu anticipación")).toHaveValue("days");
    await expect(s.page.getByRole("radiogroup", { name: "Tu anticipación del turnero" }).getByRole("radio", { name: /^Propia/ })).toBeChecked();
  } finally {
    await db.$disconnect();
    await s.ctx.close();
  }
});

test("[CF4-E2] servicios sin pisarse: la segunda pestaña recibe «Alguien más cambió este servicio…» y no pisa a la primera", async ({ browser }) => {
  const f = fx!;
  const svc = "Kinesio CF2";
  const a = await pvLoginAs(browser, f.pro, "/dashboard");
  const b = await pvLoginAs(browser, f.pro, "/dashboard");
  const db = ownerClient();
  const row = (p: Page) => p.locator("li.pse-row").filter({ has: p.getByText(svc, { exact: true }) });
  const ps = () =>
    db.practitionerService.findUnique({
      where: { practitionerId_serviceId: { practitionerId: f.pro.practitionerId, serviceId: svcId } },
      select: { enabled: true, visibility: true },
    });
  const svcId = (await db.service.findFirstOrThrow({ where: { tenantId: f.tenantId, name: svc }, select: { id: true } })).id;
  try {
    // Las dos pestañas cargan la MISMA versión del servicio antes de que nadie guarde.
    for (const p of [a.page, b.page]) {
      await p.goto("/configuracion?tab=mi-agenda#servicios");
      await expect(row(p)).toBeVisible();
    }

    // A: Privada → Guardar.
    await row(a.page).getByLabel(`Visibilidad de ${svc}`).selectOption("PRIVATE");
    await row(a.page).getByRole("button", { name: `Guardar ${svc}` }).click();
    await expect(row(a.page).getByText("Guardado", { exact: true })).toBeVisible();
    await expect.poll(async () => (await ps())?.visibility).toBe("PRIVATE");

    // B (con la versión vieja): deja de atenderlo → Guardar → rebota como «stale».
    await row(b.page).getByRole("switch", { name: `Atiende ${svc}` }).click();
    await row(b.page).getByRole("button", { name: `Guardar ${svc}` }).click();
    await expect(row(b.page).getByRole("alert")).toHaveText(PRACTITIONER_SERVICE_STALE);
    expect(PRACTITIONER_SERVICE_STALE).toMatch(/^Alguien más cambió este servicio/);
    // La fila de B se recargó con lo del server (lo de A), y la base conserva lo de A.
    await expect(row(b.page).getByLabel(`Visibilidad de ${svc}`)).toHaveValue("PRIVATE");
    await expect(row(b.page).getByRole("switch", { name: `Atiende ${svc}` })).toHaveAttribute("aria-checked", "true");
    expect(await ps()).toEqual({ enabled: true, visibility: "PRIVATE" });
  } finally {
    await db.$disconnect();
    await a.ctx.close();
    await b.ctx.close();
  }
});

test("[CF4-E3] /api/booking/<id>/status: un turno del staff da 404, igual que uno inexistente o con forma inválida", async ({ request }) => {
  const f = fx!;
  for (const id of [f.owed.bookingId, f.paid.bookingId, "c".repeat(25), "no-es-un-id!"]) {
    const r = await request.get(`/api/booking/${encodeURIComponent(id)}/status`);
    expect(r.status(), id).toBe(404);
    expect(await r.json(), id).toEqual({ error: "not_found" });
  }
});

// GA SET-1 (D-SET-11, Anexo A): la Secretaria GANA «Avisos», pero solo con la tarjeta de la sala de espera (opera la
// agenda de todos); las secciones de push y de turnos online siguen siendo de quien atiende. Antes de SET-1 este test
// afirmaba que no veía la pestaña: el cambio de mapa es del diseño, no de este spec.
test("[CF4-E5] «Avisos»: la Secretaria ve solo la sala de espera; el Profesional, sus dispositivos (sin VAPID: «todavía no habilitados»)", async ({ browser }) => {
  const f = fx!;
  const sec = await pvLoginAs(browser, f.assistant, "/dashboard");
  try {
    await sec.page.goto("/configuracion?tab=avisos");
    await expectActiveConfigTab(sec.page, "avisos");
    await expect(sec.page.locator('[data-avisos-section="sala"]')).toBeVisible();
    await expect(sec.page.locator('[data-avisos-section]:not([data-avisos-section="sala"])')).toHaveCount(0);
  } finally {
    await sec.ctx.close();
  }

  const pro = await pvLoginAs(browser, f.pro, "/dashboard");
  try {
    await pro.page.goto("/configuracion?tab=avisos");
    await expectActiveConfigTab(pro.page, "avisos");
    const devices = pro.page.locator('[data-avisos-section="dispositivos"]');
    await expect(devices).toBeVisible();
    await expect(devices.locator('[data-push-state="no-vapid"]')).toHaveText("Los avisos en el celular y la compu todavía no están disponibles.");
    // Sin VAPID la tarjeta de los 4 eventos no se dibuja (switches sin efecto). Con VAPID serían los 4 de §31.5.
    await expect(pro.page.locator('[data-avisos-section="eventos"]')).toHaveCount(0);
    // Turnos online: el mail sí (no depende del push); la notificación no.
    const online = pro.page.locator('[data-avisos-section="turnos-online"]');
    await expect(online.getByRole("switch", { name: "Avisarme por mail" })).toBeVisible();
    await expect(online.getByRole("switch")).toHaveCount(1);
    // CF4 ZF2 (ZB-2): sin VAPID el pie no se dibuja (no llega ningún aviso al dispositivo).
    await expect(pro.page.locator("[data-avisos-footer]")).toHaveCount(0);
  } finally {
    await pro.ctx.close();
  }
});

test("[CF4-E6] Diagnóstico: el Profesional no lo ve en el menú y /diagnostico lo manda a /dashboard", async ({ browser }) => {
  const f = fx!;
  const s = await pvLoginAs(browser, f.pro, "/dashboard");
  try {
    await s.page.goto("/dashboard");
    const aside = s.page.getByRole("complementary", { name: "Navegación principal" });
    await expect(aside.getByRole("navigation", { name: "Secciones" })).toBeVisible();
    await expect(aside.locator('a[href="/diagnostico"]')).toHaveCount(0);
    await expect(aside.getByRole("link", { name: "Configuración" })).toBeVisible();
    await s.page.goto("/diagnostico");
    await expect(s.page).toHaveURL(/\/dashboard$/);
  } finally {
    await s.ctx.close();
  }
});

test("[CF4-E7] Pacientes (Titular): la columna dice «Profesional», nunca «Kinesiólogo»", async ({ browser }) => {
  const f = fx!;
  const s = await pvLoginAs(browser, f.owner, "/dashboard");
  try {
    await s.page.goto("/pacientes");
    const head = s.page.getByText("Nombre y apellido", { exact: true }).locator("xpath=..");
    await expect(head).toBeVisible();
    const cols = (await head.locator(":scope > span").allTextContents()).map((t) => t.trim()).filter(Boolean);
    expect(cols).toContain("Profesional");
    expect(cols).not.toContain("Kinesiólogo");
    await expect(s.page.getByText(/Kinesi[oó]logo/)).toHaveCount(0);
  } finally {
    await s.ctx.close();
  }
});
