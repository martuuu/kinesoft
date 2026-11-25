import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import { addPractitioner, ownerClient, type EphemeralTenant } from "../helpers/tenant-factory";
import { arAt, arDay, createCfTenant, deleteCfTenant, type CfTenant } from "./support/cf";
import { loginAs } from "./support/plans";
import { INSTALL_GUIDE_KEY_E2E, TIER_SUGGEST_KEY_E2E } from "./support/mb2";

/**
 * GA WA2 · BK-E2E (W4; diseño `wip-20/ga-wa2-design.md` §C «Modal Nuevo turno») · el modal «Nuevo turno» de punta a punta,
 * en un consultorio propio (CONSULTORIO, dos profesionales) armado con la factory (nunca seeds):
 *   - Ana (el Titular, P1) atiende «Kinesio A» y NO «Osteo B» (fila `PractitionerService` con `enabled = false`);
 *   - Luis (P2) atiende los dos.
 *
 * [GA-BK-E2E1] elegir el profesional no deja el Servicio vacío (el `<select>` se agrupa «Servicios de Ana» / «De otros
 *   profesionales») y cambiar de profesional no borra el servicio (K3); con el servicio, la tira de días dice «N libres»,
 *   se elige el día, la hora en «Horarios del día» y se guarda: el turno queda en la base con ese profesional y esa hora.
 * [GA-BK-E2E2] el par inválido (Ana + Osteo B) muestra la tarjeta «Ana … no atiende Osteo B» con el selector «cualquiera»
 *   limitado a quien lo atiende; elegir un horario de esa lista fija el profesional (Luis) y el turno se crea con él.
 *
 * Los nombres de los profesionales se leen de la base (`UserProfile.fullName`, que es lo que pinta el select) para no
 * depender del sufijo de la factory.
 */

let fx: CfTenant | null = null;
let p2: { practitionerId: string; name: string } = { practitionerId: "", name: "" };
let p1Name = "";
const day = arDay(1); // mañana (AR): la tira arranca hoy y mañana siempre está en la ventana

const PATIENTS = [
  { firstName: "Berta", lastName: "Modal Uno BK" },
  { firstName: "Ciro", lastName: "Modal Dos BK" },
];

async function withDb<T>(fn: (db: PrismaClient) => Promise<T>): Promise<T> {
  const db = ownerClient();
  try {
    return await fn(db);
  } finally {
    await db.$disconnect();
  }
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

test.beforeAll(async () => {
  await withDb(async (db) => {
    fx = await createCfTenant(db, { saasPlan: "CONSULTORIO", vertical: "GENERAL", patients: PATIENTS });
    const f = fx;
    const added = await addPractitioner(db, { tenantId: f.tenantId } as EphemeralTenant, "PRACTITIONER");
    await db.userProfile.update({ where: { id: f.owner.id }, data: { fullName: "Ana Uno BK" } });
    await db.userProfile.update({ where: { id: added.userId }, data: { fullName: "Luis Dos BK" } });
    p1Name = "Ana Uno BK";
    p2 = { practitionerId: added.practitionerId, name: "Luis Dos BK" };
    await db.practitionerSchedule.createMany({
      data: [0, 1, 2, 3, 4, 5, 6].map((dow) => ({
        tenantId: f.tenantId,
        practitionerId: added.practitionerId,
        locationId: f.locationId,
        dow,
        startMin: 8 * 60,
        endMin: 19 * 60,
      })),
    });
    // Ana NO atiende Osteo B (fila deshabilitada); Luis atiende los dos (sin fila = atiende, más la explícita).
    await db.practitionerService.createMany({
      data: [
        { tenantId: f.tenantId, practitionerId: f.practitionerId, serviceId: f.serviceB.id, enabled: false },
        { tenantId: f.tenantId, practitionerId: added.practitionerId, serviceId: f.serviceB.id, enabled: true },
      ],
    });
  });
});

test.afterAll(async () => {
  await withDb((db) => deleteCfTenant(db, fx));
});

async function openModal(browser: Browser): Promise<{ page: Page; close: () => Promise<void> }> {
  const s = await loginAs(browser, fx!.owner);
  await quiet(s.ctx);
  const page = s.page;
  await page.goto(`/agenda?view=timeline&date=${day}`);
  await page.getByRole("button", { name: "Nuevo turno", exact: true }).first().click();
  await expect(page.getByRole("dialog", { name: "Nuevo turno" })).toBeVisible();
  return { page, close: () => s.ctx.close() };
}

test("[GA-BK-E2E1] profesional → servicio (sin vaciarse) → días con libres → hora → guardar", async ({ browser }) => {
  const f = fx!;
  const { page, close } = await openModal(browser);
  try {
    const dialog = page.getByRole("dialog", { name: "Nuevo turno" });
    // Sin servicio: el bloque de fecha y hora está plegado y lo dice.
    await expect(dialog.locator('[data-schedule-gate="needService"]')).toBeVisible();

    await dialog.getByLabel("Profesional").selectOption(f.practitionerId);
    const service = dialog.getByLabel("Servicio");
    // Elegir el profesional no deja el Servicio sin opciones: el grupo propio tiene «Kinesio A» y el ajeno «Osteo B».
    await expect(service.locator(`optgroup[label="Servicios de ${p1Name}"] option[value="${f.serviceA.id}"]`)).toHaveCount(1);
    await expect(service.locator(`optgroup[label="De otros profesionales"] option[value="${f.serviceB.id}"]`)).toHaveCount(1);
    await service.selectOption(f.serviceA.id);

    // Cambiar de profesional NO borra el servicio (K3) y volver deja todo como estaba.
    await dialog.getByLabel("Profesional").selectOption(p2.practitionerId);
    await expect(service).toHaveValue(f.serviceA.id);
    await dialog.getByLabel("Profesional").selectOption(f.practitionerId);
    await expect(service).toHaveValue(f.serviceA.id);

    // Tira de días con libres: el chip de mañana termina diciendo «N horarios libres».
    const chip = dialog.getByRole("radiogroup", { name: "Día" }).getByRole("radio", { name: /^Mañana, / });
    await expect(chip).toHaveAttribute("aria-label", /\d+ horarios? libres?/, { timeout: 20_000 });
    await chip.click();
    await expect(chip).toHaveAttribute("aria-checked", "true");

    const slot = dialog.getByRole("radiogroup", { name: "Horarios del día" }).getByRole("radio", { name: /^10:00/ });
    await expect(slot).toBeVisible({ timeout: 20_000 });
    await slot.click();
    // La hora manual sigue plegada: el elegido se lee en una línea, sin el campo de fecha y hora.
    await expect(dialog.getByRole("button", { name: "¿Otro horario? Cargalo a mano" })).toHaveAttribute("aria-expanded", "false");

    await dialog.getByRole("combobox", { name: "Buscar paciente" }).fill(f.patients[0].lastName);
    await dialog.getByRole("option", { name: new RegExp(f.patients[0].lastName) }).first().click();
    await dialog.getByRole("button", { name: "Crear turno" }).click();
    await expect(page.getByText("Turno creado")).toBeVisible();

    const b = await withDb((db) =>
      db.booking.findFirstOrThrow({
        where: { tenantId: f.tenantId, patientId: f.patients[0].id },
        select: { practitionerId: true, serviceId: true, scheduledFor: true },
      })
    );
    expect(b).toEqual({ practitionerId: f.practitionerId, serviceId: f.serviceA.id, scheduledFor: arAt(day, 10) });
  } finally {
    await close();
  }
});

test("[GA-BK-E2E2] par inválido → tarjeta y selector «cualquiera»; elegir un horario fija al profesional que lo atiende", async ({ browser }) => {
  const f = fx!;
  const { page, close } = await openModal(browser);
  try {
    const dialog = page.getByRole("dialog", { name: "Nuevo turno" });
    await dialog.getByLabel("Profesional").selectOption(f.practitionerId);
    await dialog.getByLabel("Servicio").selectOption(f.serviceB.id);

    const card = dialog.locator("[data-not-offered]");
    await expect(card).toBeVisible();
    await expect(card).toContainText(`${p1Name} no atiende ${f.serviceB.name}.`);
    await expect(card).toContainText(p2.name);
    await expect(dialog.locator('[data-schedule-gate="notOffered"]')).toBeVisible();

    // El selector «cualquiera» lista solo a quien atiende Osteo B (Luis): su primer horario libre fija el profesional.
    await expect(dialog.getByRole("button", { name: "Ver horarios" })).toHaveCount(1, { timeout: 20_000 });
    const first = dialog.getByRole("button", { name: /^Primer horario libre / }).first();
    await expect(first).toBeVisible({ timeout: 20_000 });
    await first.click();

    await expect(dialog.getByLabel("Profesional")).toHaveValue(p2.practitionerId);
    await expect(dialog.locator("[data-not-offered]")).toHaveCount(0);
    await expect(dialog.getByLabel("Servicio")).toHaveValue(f.serviceB.id);

    await dialog.getByRole("combobox", { name: "Buscar paciente" }).fill(f.patients[1].lastName);
    await dialog.getByRole("option", { name: new RegExp(f.patients[1].lastName) }).first().click();
    await dialog.getByRole("button", { name: "Crear turno" }).click();
    await expect(page.getByText("Turno creado")).toBeVisible();

    const b = await withDb((db) =>
      db.booking.findFirstOrThrow({
        where: { tenantId: f.tenantId, patientId: f.patients[1].id },
        select: { practitionerId: true, serviceId: true },
      })
    );
    expect(b).toEqual({ practitionerId: p2.practitionerId, serviceId: f.serviceB.id });
  } finally {
    await close();
  }
});
