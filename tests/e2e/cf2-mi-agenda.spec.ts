import { expect, test } from "@playwright/test";
import { ownerClient } from "../helpers/tenant-factory";
import { createCf2Tenant, deleteCf2Tenant, type Cf2Tenant } from "./support/cf2";
import { blockExternal, loginAs } from "./support/plans";
import { expectActiveConfigTab, openConfigTab } from "./support/config-nav";

/**
 * CF2-E2E (§29.3 T «Mi agenda»; D-CF2-8, D-CF2-11) · el profesional (PRACTITIONER, sin «Configuración» delegada)
 * abre Configuración → «Mi agenda», guarda SU anticipación del turnero (prioridad servicio > profesional > consultorio)
 * y prende/apaga el aviso por mail de los turnos online. El push no se prueba acá: el E2E corre sin claves VAPID (el
 * interruptor ni se dibuja) y el permiso del navegador no se automatiza; lo cubre el QA manual (§29.7).
 *
 * CF4 (handoffs BTN-2 y PNU-2, §31.2 y §31.5):
 *  - después de guardar, el editor en línea muestra «Guardado ✓» y el botón pasa a «Sin cambios» (deshabilitado, sin
 *    `aria-busy`): era el «se cuelga» del profesional;
 *  - el mail de turnos online se mudó a Configuración › «Avisos» (`?tab=avisos`, tarjeta `turnos-online`); en «Mi agenda»
 *    queda una línea con el link;
 *  - orden nuevo de «Mi agenda»: servicios, horarios, excepciones, turnero, avisos, perfil.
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
    await deleteCf2Tenant(db, fx);
  } finally {
    await db.$disconnect();
  }
});

test.beforeEach(async ({ context }) => {
  await blockExternal(context);
});

test("[CF2-E2E] profesional: «Mi agenda» guarda su anticipación propia y prende/apaga el aviso por mail", async ({ browser }) => {
  const f = fx!;
  const s = await loginAs(browser, f.pro);
  const db = ownerClient();
  const prac = () =>
    db.practitioner.findUniqueOrThrow({
      where: { id: f.pro.practitionerId },
      select: { publicMinLeadMinutes: true, notifyBookingEmail: true },
    });
  try {
    expect(await prac()).toEqual({ publicMinLeadMinutes: null, notifyBookingEmail: false });

    await s.page.goto("/configuracion");
    // GA SET-1 (C-SET5): la barra ya no es un `tablist`; se abre por el helper de la barra nueva.
    await openConfigTab(s.page, "mi-agenda");
    // GA SET-2 (C-SET7): la sección se llama como la sub-pestaña de la ficha («Turnero»).
    await expect(s.page.getByRole("heading", { name: "Turnero", exact: true })).toBeVisible();

    // Anticipación propia: 3 horas (180').
    const lead = s.page.getByRole("radiogroup", { name: "Tu anticipación del turnero" });
    await expect(lead).toBeVisible();
    await expect(lead.getByRole("radio", { name: /^Usar la del consultorio/ })).toBeChecked();
    await lead.getByRole("radio", { name: /^Propia/ }).check();
    await s.page.getByLabel("Tu anticipación mínima").fill("3");
    await s.page.getByLabel("Unidad de tu anticipación").selectOption("hours");
    const leadBox = s.page.locator("fieldset").filter({ has: lead });
    await leadBox.getByRole("button", { name: "Guardar anticipación" }).click();
    // CF5-R (§1d): editor en línea → «Guardado ✓» y sin toast de éxito («Guardaste tu anticipación» ya no sale).
    // CF4 BTN-2: «Guardado ✓» junto al botón, que queda «Sin cambios» (deshabilitado, sin cursor de carga).
    await expect(leadBox.getByRole("status")).toHaveText("Guardado ✓");
    const noChanges = leadBox.getByRole("button", { name: "Sin cambios" });
    await expect(noChanges).toBeDisabled();
    await expect(noChanges).not.toHaveAttribute("aria-busy", /.*/);
    await expect.poll(async () => (await prac()).publicMinLeadMinutes).toBe(180);

    // CF4 PNU-2: orden de las secciones de «Mi agenda». BC3 (AUS-U3, W3) suma «Cancelaciones, seña y cargo por
    // ausencia» (`cancelaciones`) entre «Turnero» y «Avisos» (ZG: este spec fijaba el orden de antes de BC3). CF6d
    // (C-QF-PRF): la tarjeta «Tu perfil» (foto y matrícula) se mudó a la pestaña «Mi perfil»; al final queda su línea.
    const order = await s.page
      .locator("[data-mi-agenda-section]")
      .evaluateAll((els) => els.map((e) => e.getAttribute("data-mi-agenda-section")));
    // GA SET-2 (C-SET7): las mismas secciones y en el mismo orden que la ficha de Profesionales; las líneas «Avisos» y
    // «Mi perfil» se fueron (cada una es una pestaña de Mi cuenta, a la vista en la barra).
    expect(order).toEqual(["servicios", "horarios", "excepciones", "turnero", "cancelaciones"]);
    await expect(s.page.getByRole("switch", { name: "Avisarme por mail" })).toHaveCount(0);

    // Aviso por mail: vive en Configuración › «Avisos» (desde SET-2, por la barra: Mi agenda ya no tiene la línea).
    // Nace apagado; se guarda al tocar.
    await openConfigTab(s.page, "avisos");
    await expectActiveConfigTab(s.page, "avisos");
    const online = s.page.locator('[data-avisos-section="turnos-online"]');
    const email = online.getByRole("switch", { name: "Avisarme por mail" });
    await expect(email).toHaveAttribute("aria-checked", "false");
    await email.click();
    await expect(email).toHaveAttribute("aria-checked", "true");
    await expect.poll(async () => (await prac()).notifyBookingEmail).toBe(true);

    // Lo guardado es lo que vuelve al recargar.
    await s.page.goto("/configuracion?tab=mi-agenda");
    await expect(s.page.getByLabel("Tu anticipación mínima")).toHaveValue("3");
    await s.page.goto("/configuracion?tab=avisos");
    await expect(email).toHaveAttribute("aria-checked", "true");

    await email.click();
    await expect(email).toHaveAttribute("aria-checked", "false");
    await expect.poll(async () => (await prac()).notifyBookingEmail).toBe(false);
  } finally {
    await db.$disconnect();
    await s.ctx.close();
  }
});
