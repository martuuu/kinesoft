import { expect, test, type Page } from "@playwright/test";
import { ownerClient } from "../helpers/tenant-factory";
import { BRAND_NAME } from "../../lib/brand";
import { INSTALL_COPY } from "../../lib/pwa-install";
import { box, createMb2Tenant, deleteMb2Tenant, gotoSettled, INSTALL_GUIDE_KEY_E2E, mb2Page, measured, type Mb2Tenant } from "./support/mb2";
import type { UiPrefs } from "../../lib/ui-tier";

/**
 * MB2-E2E (§33 §6, tests `@390` de MB2) · el celular, medido en el navegador real contra el build E2E y el consultorio
 * denso de `support/mb2.ts` (3 profesionales, gente en la sala). Corre solo en el proyecto `mobile-390`
 * (`playwright.config.ts`); cada test fija su viewport y su cookie `ks_ui` porque `isMobile`/`hasTouch` y la cookie se
 * eligen al crear el contexto (`mb2Page`).
 *
 * Lo que fija cada test (contratos de `wip-20/plan-33-mb2-pp.md` §4.1 y la enmienda E2/E3/E4 de `brief-mb2.md`):
 *  - C-MB2-NAV en sus 3 combinaciones: la última fila se alcanza (nada queda debajo de la barra ni del FAB), la flotante
 *    se oculta al scrollear y vuelve, y con reduced motion NUNCA se oculta;
 *  - Apariencia cambia la barra al instante (cookie + atributo del `<html>`, sin recargar);
 *  - C-MB2-SCR: agenda en una sola fila de controles y primer turno a y ≤ 180 en 360×740, «Nuevo turno» a pantalla
 *    completa a 360, hero del perfil ≤ 200;
 *  - C-MB2-HC: la ficha rápida guarda con la misma action y Tiptap (`.ProseMirror`) no se monta;
 *  - C-MB2-INSTALL: la guía se abre sola UNA vez por dispositivo.
 * Se afirma el efecto observable (la caja en pantalla, la fila en la base), no la clase que lo produce.
 */

let fx: Mb2Tenant | null = null;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  const db = ownerClient();
  try {
    fx = await createMb2Tenant(db);
  } finally {
    await db.$disconnect();
  }
});

test.afterAll(async () => {
  const db = ownerClient();
  try {
    await deleteMb2Tenant(db, fx);
  } finally {
    await db.$disconnect();
  }
});

const P390 = { width: 390, height: 844 };
const P360 = { width: 360, height: 740 };
const NAV = "[data-k-bottom-nav]";
/** Fila de la línea de tiempo del Día (una por franja). La clase del CSS Module lleva el hash al final. */
const DAY_ROW = '[class*="views_dayRow"]';
const DAY_CARD = '[class*="views_dayCard"]';

const agendaDay = (f: Mb2Tenant) => `/agenda?view=timeline&date=${f.today}`;

/**
 * Scroll del documento en pasos chicos (como un pulgar): el autohide ACUMULA desplazamiento por evento
 * (`lib/bottom-nav-autohide.ts`), así que un solo salto de 400 px no es lo que vive la barra.
 */
async function scrollSteps(page: Page, dy: number, steps: number): Promise<void> {
  for (let i = 0; i < steps; i++) {
    await page.evaluate((d) => window.scrollBy(0, d), dy);
    await page.waitForTimeout(40);
  }
  // La barra se desliza en 160-200 ms (C-MB2-NAV).
  await page.waitForTimeout(350);
}

async function scrollToEnd(page: Page): Promise<void> {
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.waitForTimeout(450);
}

/**
 * Para el autohide hace falta una página que scrollee bastante más que la pantalla: a 24 px del final la barra vuelve
 * sí o sí (`endZone`), y la agenda de la Titular a 390 (5 turnos) mide apenas ~1,3 pantallas. El Inicio es largo.
 */
const LONG_PAGE = "/dashboard";
async function expectLongPage(page: Page): Promise<void> {
  const extra = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
  expect(extra, "la página no scrollea lo suficiente para probar el autohide").toBeGreaterThan(500);
}

const isHidden = (page: Page) => page.evaluate(() => document.documentElement.hasAttribute("data-k-bnav-hidden"));

const BAR_COMBOS: { name: string; ui: Partial<UiPrefs> }[] = [
  { name: "fija", ui: { bar: "fixed", hide: false } },
  { name: "flotante", ui: { bar: "floating", hide: false } },
  { name: "flotante + oculta al scrollear", ui: { bar: "floating", hide: true } },
];

for (const combo of BAR_COMBOS) {
  test(`@390 [MB2-E2E-N1] barra ${combo.name}: la última fila de la agenda queda arriba de la barra y del FAB`, async ({ browser }) => {
    const s = await mb2Page(browser, fx!.owner, P390, { ui: combo.ui });
    try {
      await gotoSettled(s.page, agendaDay(fx!));
      expect(await s.page.evaluate(() => document.documentElement.getAttribute("data-k-bnav"))).toBe(combo.ui.bar);
      const nav0 = (await box(s.page, NAV))!;
      if (combo.ui.bar === "fixed") {
        // Fija = la de MB-0c: pegada al borde, a lo ancho.
        expect(nav0.bottom).toBeGreaterThanOrEqual(P390.height - 1);
        expect(nav0.width).toBeGreaterThanOrEqual(P390.width - 1);
      } else {
        // Flotante = píldora: despegada del borde (≥ 10 px) y con laterales (≥ 12 px).
        expect(nav0.bottom).toBeLessThanOrEqual(P390.height - 10);
        expect(nav0.left).toBeGreaterThanOrEqual(12);
      }

      await scrollToEnd(s.page);
      // Cerca del final la barra vuelve siempre (endZone), así que la reserva de `main` tiene que alcanzar.
      expect(await isHidden(s.page)).toBe(false);
      const nav = (await box(s.page, NAV))!;
      const fab = await box(s.page, ".k-fab");
      const lastRow = await s.page.evaluate((sel) => {
        const rows = Array.from(document.querySelectorAll(sel));
        const r = rows[rows.length - 1]?.getBoundingClientRect();
        return r ? { top: r.top, bottom: r.bottom } : null;
      }, DAY_ROW);
      expect(lastRow, "la agenda del día no pintó filas").not.toBeNull();
      expect(lastRow!.bottom, `última fila (${lastRow!.bottom}) debajo de la barra (${nav.top})`).toBeLessThanOrEqual(nav.top + 0.5);
      // [MB2-W3 revisor B6] El FAB «Nuevo turno» siempre está en la agenda del celular: si falta, es un bug, no un skip.
      expect(fab, "no hay FAB en la agenda a 390").not.toBeNull();
      expect(lastRow!.bottom, `última fila (${lastRow!.bottom}) debajo del FAB (${fab!.top})`).toBeLessThanOrEqual(fab!.top + 0.5);
    } finally {
      await s.ctx.close();
    }
  });
}

test("@390 [MB2-E2E-N2] flotante + oculta: se oculta al bajar y vuelve al subir", async ({ browser }) => {
  const s = await mb2Page(browser, fx!.owner, P390, { ui: { bar: "floating", hide: true } });
  try {
    await gotoSettled(s.page, LONG_PAGE);
    await expectLongPage(s.page);
    expect(await isHidden(s.page)).toBe(false);
    // Pasado y=56 y 24 px seguidos hacia abajo.
    await scrollSteps(s.page, 30, 8);
    expect(await isHidden(s.page)).toBe(true);
    const nav = (await box(s.page, NAV))!;
    // Oculta = trasladada fuera de la pantalla (sigue en el árbol de accesibilidad: no `display:none`).
    expect(nav.top).toBeGreaterThanOrEqual(P390.height - 2);
    await expect(s.page.locator(NAV)).toHaveCount(1);
    // 8 px hacia arriba la traen de vuelta.
    await scrollSteps(s.page, -12, 2);
    expect(await isHidden(s.page)).toBe(false);
    expect((await box(s.page, NAV))!.bottom).toBeLessThanOrEqual(P390.height);
  } finally {
    await s.ctx.close();
  }
});

test("@390 [MB2-E2E-N3] sin «ocultar al scrollear» y con reduced motion la barra nunca se oculta", async ({ browser }) => {
  for (const [ui, reducedMotion] of [
    [{ bar: "floating", hide: false }, false],
    [{ bar: "floating", hide: true }, true],
  ] as const) {
    const s = await mb2Page(browser, fx!.owner, P390, { ui, reducedMotion });
    try {
      await gotoSettled(s.page, LONG_PAGE);
      await expectLongPage(s.page);
      await scrollSteps(s.page, 30, 10);
      expect(await isHidden(s.page), `hide=${ui.hide} reducedMotion=${reducedMotion}`).toBe(false);
      const nav = (await box(s.page, NAV))!;
      expect(nav.bottom).toBeLessThanOrEqual(P390.height);
    } finally {
      await s.ctx.close();
    }
  }
});

test("@390 [MB2-E2E-N4] Apariencia cambia la barra al instante, sin recargar", async ({ browser }) => {
  const s = await mb2Page(browser, fx!.owner, P390);
  try {
    await gotoSettled(s.page, "/pacientes");
    expect(await s.page.evaluate(() => document.documentElement.getAttribute("data-k-bnav"))).toBe("floating");
    // Marca en `window`: si la página recarga, se pierde.
    await s.page.evaluate(() => ((window as unknown as { __mb2NoReload: number }).__mb2NoReload = 1));

    await s.page.locator(NAV).getByRole("button", { name: "Más" }).click();
    await s.page.getByRole("dialog", { name: "Más" }).getByRole("button", { name: /^Apariencia/ }).click();
    const style = s.page.getByRole("group", { name: "Estilo de la barra inferior" });
    await expect(style).toBeVisible();
    await style.getByRole("button", { name: "Fija" }).click();
    await expect(style.getByRole("button", { name: "Fija" })).toHaveAttribute("aria-pressed", "true");
    await s.page.getByRole("group", { name: "Ocultar la barra inferior al scrollear" }).getByRole("button", { name: "No" }).click();

    await expect.poll(() => s.page.evaluate(() => document.documentElement.getAttribute("data-k-bnav"))).toBe("fixed");
    expect(await s.page.evaluate(() => document.documentElement.hasAttribute("data-k-bnav-autohide"))).toBe(false);
    const cookie = (await s.ctx.cookies()).find((c) => c.name === "ks_ui");
    expect(cookie?.value).toContain("bar=fixed");
    expect(cookie?.value).toContain("hide=0");
    expect(await s.page.evaluate(() => (window as unknown as { __mb2NoReload?: number }).__mb2NoReload)).toBe(1);

    // Cerrada la hoja, la barra ya es la fija: pegada abajo y a lo ancho.
    await s.page.keyboard.press("Escape");
    await expect(s.page.getByRole("group", { name: "Estilo de la barra inferior" })).toHaveCount(0);
    await s.page.waitForTimeout(300);
    const nav = (await box(s.page, NAV))!;
    expect(nav.bottom).toBeGreaterThanOrEqual(P390.height - 1);
    expect(nav.width).toBeGreaterThanOrEqual(P390.width - 1);
  } finally {
    await s.ctx.close();
  }
});

test("@390 [MB2-E2E-A1] agenda a 360×740: una fila de controles, sin tira de días y el primer turno a y ≤ 180", async ({ browser }) => {
  const s = await mb2Page(browser, fx!.assistant, P360);
  try {
    await gotoSettled(s.page, agendaDay(fx!));
    const controls = await s.page.evaluate(() => {
      const pick = (el: Element | null) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 ? { top: r.top, bottom: r.bottom, h: r.height } : null;
      };
      const header = document.querySelector('main header[class*="agenda-toolbar_header"]');
      const today = Array.from(header?.querySelectorAll("button") ?? []).find(
        (b) => b.textContent?.trim() === "Hoy" && b.getBoundingClientRect().width > 0
      );
      return {
        today: pick(today ?? null),
        day: pick(document.querySelector("[data-agenda-day-picker]")),
        pros: pick(document.querySelector("[data-agenda-pros]")),
        more: pick(document.querySelector("[data-agenda-more]")),
      };
    });
    for (const [k, v] of Object.entries(controls)) expect(v, `falta el control «${k}» a 360`).not.toBeNull();
    const centers = Object.values(controls).map((v) => (v!.top + v!.bottom) / 2);
    expect(Math.max(...centers) - Math.min(...centers), "los 4 controles no están en una sola fila").toBeLessThanOrEqual(4);
    // E3: sin tira de días bajo 768.
    const STRIP = '[class*="views_stripWrap"] button';
    expect(await box(s.page, STRIP)).toBeNull();
    // [MB2-ZF2] fila 55: control positivo. Un assert negativo por clase pasa igual si la clase se renombra (o el
    // selector se rompe): el MISMO selector tiene que encontrar la tira donde existe (escritorio alto, ≥ 1024 × 900).
    const desk = await mb2Page(browser, fx!.assistant, { width: 1366, height: 900 });
    try {
      await gotoSettled(desk.page, agendaDay(fx!));
      expect(await box(desk.page, STRIP), `control positivo: «${STRIP}» no encuentra la tira a 1366×900`).not.toBeNull();
    } finally {
      await desk.ctx.close();
    }

    const first = await box(s.page, DAY_CARD);
    expect(first, "la agenda del día no pintó turnos").not.toBeNull();
    measured(`primer turno a 360×740: y=${first!.top}`);
    expect(first!.top).toBeLessThanOrEqual(180);

    // El FAB no se pisa con la barra.
    const fab = (await box(s.page, ".k-fab"))!;
    const nav = (await box(s.page, NAV))!;
    expect(fab.bottom).toBeLessThanOrEqual(nav.top);
  } finally {
    await s.ctx.close();
  }
});

test("@390 [MB2-E2E-A2] «Nuevo turno» a 360: pantalla completa, segmentado parejo y «Crear turno» a la vista", async ({ browser }) => {
  const s = await mb2Page(browser, fx!.assistant, P360);
  try {
    await gotoSettled(s.page, agendaDay(fx!));
    await s.page.locator(".k-fab").filter({ visible: true }).first().click();
    const dialog = s.page.getByRole("dialog", { name: "Nuevo turno" });
    await expect(dialog).toBeVisible();
    await s.page.waitForTimeout(400);
    const d = (await dialog.boundingBox())!;
    expect(d.x).toBeLessThanOrEqual(0.5);
    expect(d.width).toBeGreaterThanOrEqual(P360.width - 1);
    expect(d.height).toBeGreaterThanOrEqual(P360.height - 1);

    // Radios con nombre accesible largo y rótulo corto a 360 («Sesiones», «Bloqueo»).
    const segs = await Promise.all(
      ["Turno", "Varias sesiones", "Bloquear horario"].map(async (n) => (await dialog.getByRole("radio", { name: n, exact: true }).boundingBox())!)
    );
    const widths = segs.map((b) => b.width);
    expect(Math.max(...widths) - Math.min(...widths), `segmentado desparejo: ${widths.join(" / ")}`).toBeLessThanOrEqual(2);
    for (const b of segs) expect(b.height).toBeGreaterThanOrEqual(44);

    const create = (await dialog.getByRole("button", { name: /^Crear turno/ }).boundingBox())!;
    expect(create.y + create.height).toBeLessThanOrEqual(P360.height);
    expect(create.height).toBeGreaterThanOrEqual(44);
    // Nada se sale a lo ancho (selects nativos, fecha + hora en una fila).
    expect(await s.page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(P360.width);
  } finally {
    await s.ctx.close();
  }
});

test("@390 [MB2-E2E-P1] perfil del paciente: el hero mide ≤ 200 px (sin la fila «Nota del consultorio» de CF6d)", async ({ browser }) => {
  const s = await mb2Page(browser, fx!.owner, P390);
  try {
    await gotoSettled(s.page, `/pacientes/${fx!.chartPatient.id}`);
    const hero = (await box(s.page, '[data-testid="patient-hero"]'))!;
    // CF6d (C-QF-NOTE5, ADR-055) sumó a propósito la «Nota del consultorio» como fila entera al final del hero en el
    // celular (el ZG de GA WA2 midió el hero en 240 px contra el tope de 200). El tope de MB2 es del hero que existía
    // (identidad, datos y acciones): se descuenta esa fila (su alto más el gap de la grilla que la separa) en vez de
    // subir el tope, así un crecimiento de lo demás sigue fallando acá.
    // HF-NOTE (29-nov): sin nota, la fila es el botón «Agregar nota» (`office-note-add`, al lado de «Agregar turno» en
    // escritorio y fila entera al final en el celular); con nota, el recuadro (`office-note`). Nunca los dos a la vez.
    // El gap es el de la grilla del hero: `.info` / `.actionRow` son `display: contents` y no tienen gap propio.
    const noteSpace = await s.page.evaluate(() => {
      const hero = document.querySelector('[data-testid="patient-hero"]');
      const note = hero?.querySelector('[data-testid="office-note"], [data-testid="office-note-add"]');
      if (!(note instanceof HTMLElement) || note.getBoundingClientRect().height === 0) return 0;
      const cs = getComputedStyle(note);
      const grid = hero instanceof HTMLElement ? getComputedStyle(hero) : null;
      const gap = grid && /grid/.test(grid.display) ? parseFloat(grid.rowGap) || 0 : 0;
      return note.getBoundingClientRect().height + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0) + gap;
    });
    measured(`hero a 390: ${hero.height} px (nota del consultorio: ${noteSpace} px)`);
    expect(hero.height - noteSpace).toBeLessThanOrEqual(200);
  } finally {
    await s.ctx.close();
  }
});

test("@390 [MB2-E2E-H1] ficha rápida: guarda con la misma action y Tiptap no se monta", async ({ browser }) => {
  const s = await mb2Page(browser, fx!.owner, P390);
  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const text = `Rápida ${tag}: dolor lumbar 4/10, se trabajó control motor.`;
  try {
    await gotoSettled(s.page, `/pacientes/${fx!.chartPatient.id}`);
    await s.page.getByRole("button", { name: "Nueva ficha" }).filter({ visible: true }).click();
    const form = s.page.getByRole("dialog", { name: "Nueva ficha" });
    const quick = form.locator("[data-ficha-quick-text]");
    await expect(quick).toBeVisible();
    await quick.fill(text);
    await expect(form.locator(".ProseMirror")).toHaveCount(0);
    await form.getByRole("button", { name: "Guardar ficha" }).click();
    await expect(s.page.getByText("Ficha guardada")).toBeVisible();
    await expect(s.page.locator("article[data-note-id]").filter({ hasText: `Rápida ${tag}` })).toBeVisible();
    // En toda la página: ni el Drawer ni la lista montaron el editor.
    await expect(s.page.locator(".ProseMirror")).toHaveCount(0);

    const db = ownerClient();
    try {
      const note = await db.clinicalNote.findFirstOrThrow({
        where: { tenantId: fx!.tenantId, patientId: fx!.chartPatient.id, body: { contains: `Rápida ${tag}` } },
        select: { body: true, bodyDoc: true, authorPractitionerId: true },
      });
      expect(note.authorPractitionerId).toBe(fx!.owner.practitionerId);
      expect(note.body).toBe(text);
      // `plainTextToHcDoc`: un párrafo con el texto tal cual, sin marcas.
      expect(note.bodyDoc).toEqual({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
    } finally {
      await db.$disconnect();
    }
  } finally {
    await s.ctx.close();
  }
});

test("@390 [MB2-E2E-I1] la guía de instalación se abre sola una sola vez por dispositivo", async ({ browser }) => {
  test.setTimeout(60_000);
  const s = await mb2Page(browser, fx!.owner, P390, { quiet: false });
  try {
    await gotoSettled(s.page, "/dashboard");
    const guide = s.page.getByRole("dialog", { name: `Instalá ${BRAND_NAME}` });
    // Se abre a los 3 s quieto (D-MB2-6).
    await expect(guide).toBeVisible({ timeout: 10_000 });
    await guide.getByRole("button", { name: INSTALL_COPY.later }).click();
    await expect(guide).toHaveCount(0);
    expect(await s.page.evaluate((k) => localStorage.getItem(k), INSTALL_GUIDE_KEY_E2E)).toBe("later");

    for (const path of ["/dashboard", agendaDay(fx!)]) {
      await gotoSettled(s.page, path);
      await s.page.waitForTimeout(4_500);
      await expect(s.page.getByRole("dialog", { name: `Instalá ${BRAND_NAME}` }), `${path}: la guía volvió a abrirse`).toHaveCount(0);
    }
  } finally {
    await s.ctx.close();
  }
});
