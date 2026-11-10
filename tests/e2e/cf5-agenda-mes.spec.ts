import { expect, test, type Page } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import { ownerClient } from "../helpers/tenant-factory";
import { arAt, arDay, createCfTenant, deleteCfTenant, type CfTenant } from "./support/cf";
import { loginAs } from "./support/plans";

/**
 * CF5-MES-E2E (tanda CF5c, `wip-20/cf5-design-mes.md` §7 tests 48-50) · el Mes con dos modos «Turnos | Carga» contra el
 * build real (server en UTC, browser en hora de Argentina). Nada contra prod, nada de seeds.
 *
 *  - [CF5-MES48] 1366×768: Turnos con «10:30 Martina G.» y «+N más»; «Carga» muestra % y «sem NN»; recargar conserva
 *    «Carga» (se guarda en las preferencias de la vista).
 *  - [CF5-MES49] 390×844: tocar un día muestra su lista abajo; tocar un turno abre el Día con el drawer de ese turno.
 *  - [CF5-MES50] 360: sin scroll horizontal; 1024×768: sin solapes (captura en `tests/e2e/.results`).
 *
 * Consultorio PROPIO (`support/cf.ts`): 5 turnos HOY (10:30 a 14:30, uno por hora) para que la celda tenga 3 líneas y
 * «+2 más»; en el de siempre otras specs suman y mueven turnos de hoy y mañana.
 */

let fx: CfTenant | null = null;
let day = "";
let bookingIds: string[] = [];

const PATIENTS = [
  { firstName: "Martina", lastName: "Grande" },
  { firstName: "Nicolás", lastName: "Herrera" },
  { firstName: "Olga", lastName: "Ibáñez" },
  { firstName: "Pedro", lastName: "Juárez" },
  { firstName: "Quimey", lastName: "Kraus" },
];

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
    fx = await createCfTenant(db, { saasPlan: "CONSULTORIO", vertical: "GENERAL", patients: PATIENTS });
    day = arDay(0);
    const f = fx;
    bookingIds = [];
    for (const [i, p] of f.patients.entries()) {
      const patientId = p.id;
      const b = await db.booking.create({
        data: {
          tenantId: f.tenantId,
          patientId,
          practitionerId: f.practitionerId,
          serviceId: f.serviceA.id,
          locationId: f.locationId,
          scheduledFor: arAt(day, 10 + i, 30),
          durationMin: 60,
          status: "CONFIRMED",
          idempotencyKey: `e2e-cf5-mes-${i}-${f.tenantId}`,
        },
        select: { id: true },
      });
      bookingIds.push(b.id);
    }
  });
});

test.afterAll(async () => {
  await withDb((db) => deleteCfTenant(db, fx));
});

const monthUrl = () => `/agenda?view=month&date=${day}`;

async function openMonth(page: Page): Promise<void> {
  await page.goto(monthUrl());
  await expect(page.locator("[data-month-grid]")).toBeVisible({ timeout: 20_000 });
}

/** Elige el modo y espera a que la preferencia se guarde (la server action de `updateAgendaViewPrefs`). */
async function pickMode(page: Page, mode: "Turnos" | "Carga"): Promise<void> {
  const radio = page.getByRole("radiogroup", { name: "Qué ver en el mes" }).getByRole("radio", { name: mode, exact: true });
  if ((await radio.getAttribute("aria-checked")) === "true") return;
  const saved = page.waitForResponse((r) => r.request().method() === "POST" && typeof r.request().headers()["next-action"] === "string");
  await radio.click();
  await expect(radio).toHaveAttribute("aria-checked", "true");
  expect((await saved).ok()).toBe(true);
}

const cellOf = (page: Page) => page.locator(`[data-month-grid] button[data-day-key="${day}"]`);

test("[CF5-MES48] 1366×768: Turnos con «10:30 Martina G.» y «+2 más»; Carga con % y «sem NN»; recargar conserva Carga", async ({ browser }) => {
  const s = await loginAs(browser, fx!.owner);
  try {
    const page = s.page;
    await openMonth(page);
    await pickMode(page, "Turnos");
    const cell = cellOf(page);
    await expect(cell.locator("[data-month-count]")).toHaveAttribute("data-month-count", "5");
    const lines = cell.locator("[data-month-turno]");
    await expect(lines).toHaveCount(3);
    await expect(lines.first()).toHaveText(/^10:30\s*Martina G\./);
    await expect(cell.locator("[data-month-more]")).toHaveText("+2 más");
    // Lo visual es aria-hidden: el aria-label del botón lo dice entero.
    await expect(cell).toHaveAttribute("aria-label", /5 turnos \(10:30 Martina G\..*y 2 más\)/);

    await pickMode(page, "Carga");
    await expect(page.locator("[data-month-grid]")).toHaveAttribute("data-month-grid-mode", "carga");
    await expect(cell.locator("[data-month-pct]")).toHaveText(/^\d{1,3} %$/);
    await expect(cell.locator("[data-month-turno]")).toHaveCount(0);
    const week = page.locator("[data-month-grid] [data-month-week]").first();
    await expect(week).toBeVisible();
    await expect(week).toContainText(/sem \d{1,2}/);
    await expect(page.locator("[data-month-total]")).toContainText(/% ocupado/);

    await page.reload();
    await expect(page.locator("[data-month-grid]")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("radiogroup", { name: "Qué ver en el mes" }).getByRole("radio", { name: "Carga", exact: true })).toHaveAttribute(
      "aria-checked",
      "true"
    );
    await expect(page.locator("[data-month-grid]")).toHaveAttribute("data-month-grid-mode", "carga");
    await expect(cellOf(page).locator("[data-month-pct]")).toHaveText(/^\d{1,3} %$/);
  } finally {
    await s.ctx.close();
  }
});

test("[CF5-MES49] 390×844: tocar un día muestra su lista; tocar un turno abre el Día con el drawer de ese turno", async ({ browser }) => {
  const s = await loginAs(browser, fx!.owner);
  try {
    const page = s.page;
    await page.setViewportSize({ width: 390, height: 844 });
    await openMonth(page);
    await pickMode(page, "Turnos");
    // Otro día primero (el elegido por defecto es el del ancla = hoy): así el toque cambia algo de verdad.
    const other = page.locator(`[data-month-grid] button[data-in-month="true"]:not([data-day-key="${day}"])`).first();
    await other.click();
    await expect(other).toHaveAttribute("aria-pressed", "true");
    const cell = cellOf(page);
    await cell.click();
    await expect(cell).toHaveAttribute("aria-pressed", "true");
    const panel = page.locator(`[data-month-day-panel="${day}"]`);
    await expect(panel).toBeVisible();
    const rows = panel.locator("[data-month-day-list] button[data-booking-id]");
    await expect(rows).toHaveCount(5);
    await expect(rows.first()).toContainText("10:30");
    await expect(rows.first()).toContainText("Martina G.");

    const target = bookingIds[1];
    await panel.locator(`button[data-booking-id="${target}"]`).click();
    await expect(page).toHaveURL(new RegExp(`view=timeline.*date=${day}|date=${day}.*view=timeline`));
    // El Día abre el drawer de ESE turno (el de las 11:30) y después saca `?open=` de la URL (agenda-client.tsx: un
    // refresh no lo vuelve a abrir), así que se afirma el drawer y no el parámetro.
    const drawer = page.getByRole("dialog", { name: "Turno" });
    await expect(drawer).toBeVisible({ timeout: 20_000 });
    await expect(drawer).toContainText("Nicolás Herrera");
    await expect(drawer).toContainText("11:30");
    await expect(page.locator("[data-month-grid]")).toHaveCount(0);
  } finally {
    await s.ctx.close();
  }
});

/** Rectángulos de las celdas y de su contenido visible (líneas, «+N más», %): para afirmar que nada se pisa ni se sale. */
async function layoutOf(page: Page) {
  return page.locator("[data-month-grid]").evaluate((grid) => {
    const r = (el: Element) => {
      const b = el.getBoundingClientRect();
      return { l: b.left, t: b.top, r: b.right, b: b.bottom };
    };
    const cells = Array.from(grid.querySelectorAll<HTMLElement>("button[data-day-key]"))
      .filter((c) => c.offsetParent !== null)
      .map((c) => ({
        key: c.getAttribute("data-day-key")!,
        box: r(c),
        parts: Array.from(c.querySelectorAll("[data-month-turno], [data-month-more], [data-month-pct], [data-month-count]"))
          .filter((p) => (p as HTMLElement).offsetParent !== null)
          .map((p) => ({ sel: p.getAttribute("data-month-turno") !== null ? "turno" : p.className, box: r(p) })),
      }));
    return { cells, docScroll: document.documentElement.scrollWidth, vw: window.innerWidth };
  });
}

function expectNoOverlap(m: Awaited<ReturnType<typeof layoutOf>>) {
  const eps = 0.5;
  for (let i = 0; i < m.cells.length; i++) {
    const a = m.cells[i];
    for (const p of a.parts) {
      // El contenido queda dentro de su celda (recortado con «…», nunca afuera).
      expect(p.box.l, `${a.key} ${p.sel}`).toBeGreaterThanOrEqual(a.box.l - eps);
      expect(p.box.r, `${a.key} ${p.sel}`).toBeLessThanOrEqual(a.box.r + eps);
      expect(p.box.t, `${a.key} ${p.sel}`).toBeGreaterThanOrEqual(a.box.t - eps);
      expect(p.box.b, `${a.key} ${p.sel}`).toBeLessThanOrEqual(a.box.b + eps);
    }
    for (let j = i + 1; j < m.cells.length; j++) {
      const b = m.cells[j];
      const overlap = a.box.l < b.box.r - eps && b.box.l < a.box.r - eps && a.box.t < b.box.b - eps && b.box.t < a.box.b - eps;
      expect(overlap, `${a.key} pisa ${b.key}`).toBe(false);
    }
  }
  expect(m.docScroll).toBeLessThanOrEqual(m.vw);
}

test("[CF5-MES50] 360 sin scroll horizontal; 1024×768 sin solapes (con captura)", async ({ browser }, testInfo) => {
  const s = await loginAs(browser, fx!.owner);
  try {
    const page = s.page;
    // 360: en los dos modos, 7 columnas y la página no se corre de costado.
    await page.setViewportSize({ width: 360, height: 740 });
    await openMonth(page);
    for (const mode of ["Turnos", "Carga"] as const) {
      await pickMode(page, mode);
      await expect(cellOf(page)).toBeVisible();
      const w = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, vw: window.innerWidth }));
      expect(w.doc, `${mode} a 360: ${JSON.stringify(w)}`).toBeLessThanOrEqual(w.vw);
      expect(w.body, `${mode} a 360: ${JSON.stringify(w)}`).toBeLessThanOrEqual(w.vw);
      const grid = await page.locator("[data-month-grid]").evaluate((g) => ({ scroll: g.scrollWidth, client: g.clientWidth }));
      expect(grid.scroll, `${mode} a 360: grilla`).toBeLessThanOrEqual(grid.client);
    }

    // 1024×768: sin badge, celdas de ~113 px en Carga; nada se pisa ni se sale de su celda.
    await page.setViewportSize({ width: 1024, height: 768 });
    for (const mode of ["Turnos", "Carga"] as const) {
      await pickMode(page, mode);
      await expect(cellOf(page)).toBeVisible();
      if (mode === "Turnos") await expect(cellOf(page).locator("[data-month-turno]")).toHaveCount(3);
      const m = await layoutOf(page);
      expect(m.cells.length).toBeGreaterThanOrEqual(28);
      expectNoOverlap(m);
      const shot = testInfo.outputPath(`cf5-mes-1024-${mode.toLowerCase()}.png`);
      await page.locator("[data-month-view]").screenshot({ path: shot });
      await testInfo.attach(`mes-1024-${mode.toLowerCase()}`, { path: shot, contentType: "image/png" });
    }
  } finally {
    await s.ctx.close();
  }
});
