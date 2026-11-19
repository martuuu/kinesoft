import { expect, test, type Page } from "@playwright/test";
import { ownerClient } from "../helpers/tenant-factory";
import { MI_PERFIL_COPY, MI_PERFIL_TAB_HREF } from "../../components/configuracion/panels/mi-perfil-logic";
import {
  createPerfilTenant,
  createSedeTenant,
  deletePerfilTenant,
  deleteSedeTenant,
  horizontalOverflow,
  measured,
  publicPage,
  settle,
  shot,
  solidPng,
  staffPage,
  VP_1366,
  VP_360,
  VP_390,
  type Cf6dUser,
  type PerfilTenant,
  type SedeTenant,
  type Vp,
} from "./support/cf6d-ui";

/**
 * CF6d · W4 · QF-E2E-B (§37.7 ítems 5 y 6; C-QF-PRF, C-QF-GRD «Alcance real a 390 px», C-QF-PUB).
 *
 *  - `[CF6D-E2E5]` «Mi perfil»: la foto «desapareció» para el cliente (§37.1 ítem 4). Para el Titular que NO atiende, el
 *    Profesional, el Titular que atiende y la Secretaria: a 390 (PWA, «Más» de la barra inferior) y a 1366 (menú de
 *    cuenta del topbar) la entrada «Mi perfil» lleva a `/configuracion?tab=mi-perfil` con «Subir foto» a la vista; quien
 *    atiende ve además el switch «Mostrar mi foto…» y la matrícula; «Mi agenda» termina en la línea con el link; subir
 *    una foto cambia el avatar del shell (y la foto se sirve).
 *  - `[CF6D-E2E6]` sede `/<slug>` con 5 profesionales: 2 tarjetas por fila a 390, 4 a 1366, mismas alturas y botones
 *    alineados en cada fila, foto 72 / 96, «y 2 más», sin scroll horizontal.
 *  - `[CF6D-E2E7]` turnero `/c/<slug>/booking` (el `error.jpeg` del 18-nov): a 390 el header no es una cápsula alta,
 *    el nombre no se repite como eyebrow, el stepper va en una línea y el paso 1 muestra 2 profesionales por fila; a
 *    1366 se ve como antes.
 *
 * Sin tag `@390`: cada test fija sus anchos con su propio contexto (molde de `mb2-tap-audit`), así corren en `chromium`
 * y un mismo test compara 390 contra 1366 sobre el mismo consultorio. Las capturas quedan en el directorio del test
 * (`PW_OUTPUT_DIR`) y en `CF6D_SHOTS_DIR` si está.
 */

const PHOTO_SWITCH = "Mostrar mi foto en el turnero y en el sitio del consultorio"; // PHOTO_COPY.publicLabel (mi-agenda-logic)
const PHOTO_UPLOADED = "Listo, tu foto quedó guardada."; // PHOTO_COPY.uploaded
const NAV = "nav[data-k-bottom-nav]";

async function withDb<T>(fn: (db: ReturnType<typeof ownerClient>) => Promise<T>): Promise<T> {
  const db = ownerClient();
  try {
    return await fn(db);
  } finally {
    await db.$disconnect();
  }
}

// ── [CF6D-E2E5] «Mi perfil» ──────────────────────────────────────────────────────────────────────────────────────

/** «Más» de la barra inferior → fila «Mi perfil» (`a[data-my-profile]`). Devuelve la hoja abierta para mirar sus filas. */
async function openMoreSheet(page: Page) {
  await page.locator(NAV).getByRole("button", { name: "Más" }).click();
  const sheet = page.getByRole("dialog", { name: "Más" });
  await expect(sheet).toBeVisible();
  return sheet;
}

/** A 390: desde el Inicio, «Más» → «Mi perfil» → la pestaña elegida en el select y «Subir foto» a la vista. */
async function reachMiPerfilAt390(page: Page, who: string, opts: { attends: boolean }) {
  await settle(page, "/dashboard");
  const sheet = await openMoreSheet(page);
  const entry = sheet.locator("a[data-my-profile]");
  await expect(entry, `${who}: «Mi perfil» en «Más»`).toHaveCount(1);
  await expect(entry).toHaveText(/Mi perfil/);
  await expect(entry).toHaveAttribute("href", MI_PERFIL_TAB_HREF);
  // En el entorno E2E el directorio está apagado: nadie ve «Mi perfil público» (con el directorio prendido iría justo
  // después de «Mi perfil»; el orden por rol lo fija `cf6d-feature-map`).
  await expect(sheet.getByRole("link", { name: "Mi perfil público" })).toHaveCount(0);
  if (!opts.attends) await expect(sheet.getByRole("link", { name: "Mi agenda" }), `${who}: sin «Mi agenda»`).toHaveCount(0);
  await entry.click();
  await page.waitForURL((u) => u.pathname === "/configuracion" && u.searchParams.get("tab") === "mi-perfil");
  await expect(sheet).toBeHidden();
  const select = page.locator('select[aria-label="Sección de Configuración"]');
  await expect(select).toHaveValue("mi-perfil");
  // «Mi agenda» es una pestaña solo de quien atiende (C-QF-PRF): el select no la ofrece al Titular que no atiende.
  await expect(select.locator('option[value="mi-agenda"]')).toHaveCount(opts.attends ? 1 : 0);
  const foto = page.locator('[data-mi-perfil-section="foto"]');
  await expect(foto).toBeVisible();
  const upload = foto.locator("label", { hasText: "Subir foto" });
  // Sin scrollear: el botón está en la primera pantalla (era el «no la encontré ni arriba ni abajo» del cliente).
  await expect(upload, `${who}: «Subir foto» en la primera pantalla`).toBeInViewport();
  const box = await upload.boundingBox();
  measured(`${who} @390: «Subir foto» en y=${Math.round(box!.y)}–${Math.round(box!.y + box!.height)} (viewport 844)`);
  await expect(foto.getByRole("switch", { name: PHOTO_SWITCH })).toHaveCount(opts.attends ? 1 : 0);
  await expect(page.locator('[data-mi-perfil-section="matricula"]')).toHaveCount(opts.attends ? 1 : 0);
  expect(await horizontalOverflow(page), `${who} @390: sin scroll horizontal`).toBe(0);
}

/**
 * Escritorio (1366). Con la barra lateral (el chrome DEFAULT, `UI_DEFAULTS.chrome = "sidebar"`) no hay menú de cuenta
 * fuera del Inicio; el del Inicio («Menú de perfil», `ProfileMenu`) no tenía «Mi perfil» hasta ZF2 de CF6d
 * (QF-E2E-B-H1, `[CF6D-E2E5g]`). El menú de cuenta del topbar («Menú de cuenta de <nombre>», `TopbarAccountMenu`), que es
 * el que tocó C-QF-PRF, solo se monta con la «barra superior» (`ks_ui` chrome=topbar) y quedaba TAPADO por el contenido
 * de la página hasta ZF2 (QF-E2E-B-H2, `[CF6D-E2E5i]`). 5c y 5d prueban además Configuración → pestaña «Mi perfil».
 */
const TOPBAR = { chrome: "topbar" } as const;

/** A 1366: Configuración → pestaña «Mi perfil» elegida y «Subir foto» a la vista. */
async function reachMiPerfilAt1366(page: Page) {
  await settle(page, "/configuracion");
  const tabs = page.getByRole("tablist", { name: "Secciones de Configuración" });
  await tabs.getByRole("tab", { name: "Mi perfil" }).click();
  await expect(tabs.getByRole("tab", { name: "Mi perfil" })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator('[data-mi-perfil-section="foto"]').locator("label", { hasText: "Subir foto" })).toBeInViewport();
  return tabs;
}

/**
 * ¿El centro del ítem recibe el clic? (`elementFromPoint` es el mismo hit-test del navegador: si otro elemento lo tapa,
 * el clic de una persona va a parar a ese otro).
 */
async function hitsItself(page: Page, name: string): Promise<{ ok: boolean; by: string }> {
  return page.getByRole("menuitem", { name, exact: true }).evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    const ok = !!hit && (hit === el || el.contains(hit));
    const by = hit ? `${hit.tagName.toLowerCase()}.${String(hit.className).slice(0, 60)} en ${hit.closest("main") ? "<main>" : "el chrome"}` : "nada";
    return { ok, by };
  });
}

test.describe("[CF6D-E2E5] «Mi perfil» por rol, a 390 y a 1366", () => {
  let fx: PerfilTenant | null = null;

  test.beforeAll(async () => {
    fx = await withDb((db) => createPerfilTenant(db));
  });

  test.afterAll(async () => {
    await withDb((db) => deletePerfilTenant(db, fx));
  });

  test("[CF6D-E2E5a] a 390, Titular que NO atiende: «Más» → «Mi perfil» → «Subir foto» a la vista, sin switch ni matrícula", async ({ browser }) => {
    const s = await staffPage(browser, fx!.owner, VP_390);
    try {
      await reachMiPerfilAt390(s.page, "Titular que no atiende", { attends: false });
      // Quien no atiende ve su avatar con el texto de «es tu avatar en la app» (no el del switch que no tiene).
      await expect(s.page.locator('[data-mi-perfil-section="foto"]')).toContainText(MI_PERFIL_COPY.photoIntroStaff);
      await shot(s.page, "mi-perfil-390-titular-no-atiende");
    } finally {
      await s.ctx.close();
    }
  });

  test("[CF6D-E2E5b] a 390, Profesional: «Más» → «Mi perfil» con el switch y la matrícula", async ({ browser }) => {
    const s = await staffPage(browser, fx!.pro, VP_390);
    try {
      await reachMiPerfilAt390(s.page, "Profesional", { attends: true });
      await shot(s.page, "mi-perfil-390-profesional");
    } finally {
      await s.ctx.close();
    }
  });

  test("[CF6D-E2E5c] a 1366, Titular que NO atiende: Configuración → «Mi perfil» → sube la foto y cambia el avatar (Inicio y PWA)", async ({ browser }) => {
    const owner = fx!.owner;
    const s = await staffPage(browser, owner, VP_1366);
    try {
      await reachMiPerfilAt1366(s.page);
      await expect(s.page.getByRole("switch", { name: PHOTO_SWITCH })).toHaveCount(0);
      await expect(s.page.locator('[data-mi-perfil-section="matricula"]')).toHaveCount(0);
      // Ni «Mi agenda» en las pestañas: el Titular que no atiende no la tiene.
      await expect(s.page.getByRole("tablist", { name: "Secciones de Configuración" }).getByRole("tab", { name: "Mi agenda" })).toHaveCount(0);
      await shot(s.page, "mi-perfil-1366-titular-no-atiende");

      // Antes: iniciales (ningún avatar con foto), ninguna foto en la base.
      await expect(s.page.locator("img[data-user-photo]")).toHaveCount(0);
      expect(await withDb((db) => db.userProfile.findUniqueOrThrow({ where: { id: owner.id }, select: { photoUpdatedAt: true } }))).toEqual({
        photoUpdatedAt: null,
      });

      const foto = s.page.locator('[data-mi-perfil-section="foto"]');
      await foto.locator('input[type="file"]').setInputFiles({ name: "cf6d-foto.png", mimeType: "image/png", buffer: solidPng(48, [30, 140, 90]) });
      await expect(s.page.getByText(PHOTO_UPLOADED)).toBeVisible();
      await expect(foto.locator("[data-photo-section]")).toHaveAttribute("data-photo-section", "with-photo");

      await shot(s.page, "mi-perfil-1366-titular-con-foto");
      // Recargar la conserva (no era solo el estado del cliente): el avatar del «Menú de perfil» del Inicio es la foto.
      await settle(s.page, "/dashboard");
      const avatar = s.page.getByRole("button", { name: "Menú de perfil" }).locator("img[data-user-photo]");
      await expect(avatar).toBeVisible();
      await expect(avatar).toHaveAttribute("src", /^\/api\/me\/photo\?v=/);
      const src = (await avatar.getAttribute("src"))!;
      const res = await s.page.request.get(src);
      expect(res.status(), "la foto se sirve").toBe(200);
      expect(res.headers()["content-type"]).toMatch(/^image\//);
      // El efecto en la base: la persona tiene foto (fecha estampada).
      await expect
        .poll(async () => (await withDb((db) => db.userProfile.findUniqueOrThrow({ where: { id: owner.id }, select: { photoUpdatedAt: true } }))).photoUpdatedAt)
        .not.toBeNull();
    } finally {
      await s.ctx.close();
    }

    // En la PWA (390): la fila «Mi perfil» de «Más» lleva el avatar propio, ahora con la foto.
    const m = await staffPage(browser, owner, VP_390);
    try {
      await settle(m.page, "/dashboard");
      const sheet = await openMoreSheet(m.page);
      await expect(sheet.locator("a[data-my-profile] img[data-user-photo]")).toHaveAttribute("src", /^\/api\/me\/photo\?v=/);
      await shot(m.page, "mi-perfil-390-mas-con-foto");
    } finally {
      await m.ctx.close();
    }
  });

  test("[CF6D-E2E5d] a 1366, Profesional: «Mi perfil» con switch y matrícula; «Mi agenda» lleva a «Mi perfil» sin recargar y el dirty-guard nombra «Mi perfil»", async ({ browser }) => {
    const s = await staffPage(browser, fx!.pro, VP_1366);
    try {
      const tabs = await reachMiPerfilAt1366(s.page);
      await expect(s.page.getByRole("switch", { name: PHOTO_SWITCH })).toBeVisible();
      await expect(s.page.locator('[data-mi-perfil-section="matricula"]')).toBeVisible();
      await shot(s.page, "mi-perfil-1366-profesional");

      // «Mi agenda» termina en la línea «Tu foto y tu matrícula están en Mi perfil» (molde de «Avisos»).
      await tabs.getByRole("tab", { name: "Mi agenda" }).click();
      const line = s.page.locator('[data-mi-agenda-section="mi-perfil"]');
      await expect(line).toContainText(MI_PERFIL_COPY.agendaLine);
      const order = await s.page
        .locator("[data-mi-agenda-section]")
        .evaluateAll((els) => els.map((e) => e.getAttribute("data-mi-agenda-section")));
      expect(order.at(-1), "la línea va al final de «Mi agenda»").toBe("mi-perfil");
      // Sin recargar: una marca en `window` sobrevive al cambio de pestaña.
      await s.page.evaluate(() => ((window as unknown as { __cf6dNoReload?: number }).__cf6dNoReload = 1));
      await line.getByRole("link", { name: MI_PERFIL_COPY.agendaLink }).click();
      await expect(tabs.getByRole("tab", { name: "Mi perfil" })).toHaveAttribute("aria-selected", "true");
      expect(await s.page.evaluate(() => (window as unknown as { __cf6dNoReload?: number }).__cf6dNoReload)).toBe(1);

      // Matrícula editada sin guardar → cambiar de pestaña pregunta y nombra «Mi perfil».
      await s.page.getByLabel("Tipo de matrícula").selectOption({ label: "Matrícula nacional (MN)" });
      await s.page.getByLabel("Número de matrícula").fill("CF6D 4242");
      await tabs.getByRole("tab", { name: "Mi agenda" }).click();
      const dlg = s.page.getByRole("dialog", { name: "¿Descartar los cambios sin guardar?" });
      await expect(dlg).toBeVisible();
      await expect(dlg).toContainText("Tenés cambios sin guardar en Mi perfil.");
      await dlg.getByRole("button", { name: "Seguir editando" }).click();
      await expect(tabs.getByRole("tab", { name: "Mi perfil" })).toHaveAttribute("aria-selected", "true");
      await expect(s.page.getByLabel("Número de matrícula")).toHaveValue("CF6D 4242");
    } finally {
      await s.ctx.close();
    }
  });

  test("[CF6D-E2E5e] Secretaria sin delegaciones: `/configuracion` abre en «Mi perfil» (foto, sin switch)", async ({ browser }) => {
    const s = await staffPage(browser, fx!.secretaria, VP_1366);
    try {
      await settle(s.page, "/configuracion");
      const tabs = s.page.getByRole("tablist", { name: "Secciones de Configuración" });
      await expect(tabs.getByRole("tab", { name: "Mi perfil" })).toHaveAttribute("aria-selected", "true");
      await expect(s.page.locator('[data-mi-perfil-section="foto"]').locator("label", { hasText: "Subir foto" })).toBeInViewport();
      await expect(s.page.getByRole("switch", { name: PHOTO_SWITCH })).toHaveCount(0);
      await expect(s.page.locator('[data-mi-perfil-section="matricula"]')).toHaveCount(0);
    } finally {
      await s.ctx.close();
    }
  });

  /**
   * Barra lateral (el chrome DEFAULT de escritorio): el menú de cuenta es «Menú de perfil» del Inicio (`ProfileMenu`,
   * `components/global/profile-menu.tsx`). Control positivo: el menú abre y tiene sus entradas de siempre; así un rojo de
   * 5g no se explica por un menú que no abre.
   */
  test("[CF6D-E2E5f] a 1366 con barra lateral (default): el «Menú de perfil» del Inicio abre con sus entradas", async ({ browser }) => {
    const s = await staffPage(browser, fx!.owner, VP_1366);
    try {
      await settle(s.page, "/dashboard");
      await expect(s.page.getByRole("button", { name: /^Menú de cuenta de / })).toHaveCount(0);
      await s.page.getByRole("button", { name: "Menú de perfil" }).click();
      await expect(s.page.getByRole("menuitem", { name: "Seguridad de la cuenta" })).toBeVisible();
      await expect(s.page.getByRole("menuitem", { name: "Ayuda y soporte" })).toBeVisible();
      // Este menú sí recibe el clic (a diferencia del del topbar, QF-E2E-B-H2): una entrada nueva acá es alcanzable.
      expect(await hitsItself(s.page, "Seguridad de la cuenta")).toEqual({ ok: true, by: expect.any(String) });
      await shot(s.page, "mi-perfil-1366-barra-lateral-menu-de-perfil");
    } finally {
      await s.ctx.close();
    }
  });

  /**
   * QF-E2E-B-H1 (→ ZF2): C-QF-PRF pidió la entrada «Mi perfil» en el «menú de cuenta de escritorio», y QF-PRF la puso en
   * `topbar-account-menu-panel.tsx`, que solo se monta con la barra superior, en el riel de tablet y en la barra móvil.
   * Con la barra lateral (el default de escritorio) el menú de cuenta es `ProfileMenu` y no la tiene: el Titular que no
   * atiende, en la compu, seguía sin un camino directo a su foto (el ítem 4 de §37.1). ZF2 de CF6d sumó la entrada (entre
   * «Cambiar de consultorio» y «Seguridad de la cuenta») y dio vuelta el `test.fixme`.
   */
  test("[CF6D-E2E5g] QF-E2E-B-H1: a 1366 con barra lateral (default), «Menú de perfil» → «Mi perfil» lleva a la pestaña", async ({ browser }) => {
    const s = await staffPage(browser, fx!.owner, VP_1366);
    try {
      await settle(s.page, "/dashboard");
      await s.page.getByRole("button", { name: "Menú de perfil" }).click();
      const item = s.page.getByRole("menuitem", { name: "Mi perfil", exact: true });
      await expect(item).toBeVisible();
      await expect(item).toHaveAttribute("href", MI_PERFIL_TAB_HREF);
      await expect(item).toHaveAttribute("data-my-profile");
      await item.click();
      await s.page.waitForURL((u) => u.pathname === "/configuracion" && u.searchParams.get("tab") === "mi-perfil");
      const tabs = s.page.getByRole("tablist", { name: "Secciones de Configuración" });
      await expect(tabs.getByRole("tab", { name: "Mi perfil" })).toHaveAttribute("aria-selected", "true");
      await expect(s.page.locator('[data-mi-perfil-section="foto"]').locator("label", { hasText: /^(Subir|Cambiar) foto$/ })).toBeInViewport();
    } finally {
      await s.ctx.close();
    }
  });
  test("[CF6D-E2E5h] a 1366 con barra superior: el menú de cuenta del topbar tiene «Mi perfil» → `/configuracion?tab=mi-perfil`, arriba de «Cerrar sesión»", async ({ browser }) => {
    const s = await staffPage(browser, fx!.owner, VP_1366, { ui: TOPBAR });
    try {
      await settle(s.page, "/pacientes");
      await s.page.getByRole("button", { name: /^Menú de cuenta de / }).click();
      const item = s.page.getByRole("menuitem", { name: "Mi perfil", exact: true });
      await expect(item).toBeVisible();
      await expect(item).toHaveAttribute("href", MI_PERFIL_TAB_HREF);
      await expect(item).toHaveAttribute("data-my-profile");
      const names = await s.page.getByRole("menuitem").evaluateAll((els) => els.map((e) => (e.textContent ?? "").replace(/\s+/g, " ").trim()));
      expect(names.findIndex((n) => n.endsWith("Mi perfil"))).toBeLessThan(names.findIndex((n) => n.endsWith("Cerrar sesión")));
      expect(names.some((n) => n.endsWith("Mi agenda")), "el Titular que no atiende no tiene «Mi agenda»").toBe(false);
      await shot(s.page, "mi-perfil-1366-barra-superior-menu");
    } finally {
      await s.ctx.close();
    }
  });

  /**
   * QF-E2E-B-H2 (→ ZF2; preexistente desde MB2-W2 `737d9b9`, lo destapa CF6d porque «Mi perfil» vive ahí): con la barra
   * superior, el panel del menú de cuenta (z-index 30) queda DEBAJO del contenido de la página. El `<header
   * class="k-glass topbar">` tiene `backdrop-filter` y arma su propio contexto de apilamiento sin `position`/`z-index`, así
   * que todo lo que viene después en `<main>` con otro contexto (`.k-glass`, botones posicionados) se pinta encima: medido
   * en /dashboard, /agenda, /pacientes y /configuracion, los 8 ítems tapados (incluso «Cerrar sesión»). El clic de
   * Playwright reintenta 60 s («subtree intercepts pointer events»); una persona toca la tarjeta de abajo. ZF2 de CF6d le dio
   * a `.topbar` `position: relative; z-index: 40` (`shell.module.css`, debajo de los drawers en 45) y dio vuelta el fixme.
   */
  test("[CF6D-E2E5i] QF-E2E-B-H2: a 1366 con barra superior, «Mi perfil» del menú de cuenta recibe el clic y lleva a la pestaña", async ({ browser }) => {
    const s = await staffPage(browser, fx!.owner, VP_1366, { ui: TOPBAR });
    try {
      await settle(s.page, "/pacientes");
      await s.page.getByRole("button", { name: /^Menú de cuenta de / }).click();
      for (const name of ["Mi perfil", "Ayuda y soporte"]) {
        const hit = await hitsItself(s.page, name);
        expect(hit.ok, `«${name}» tapado por ${hit.by}`).toBe(true);
      }
      await s.page.getByRole("menuitem", { name: "Mi perfil", exact: true }).click({ timeout: 5_000 });
      await s.page.waitForURL((u) => u.pathname === "/configuracion" && u.searchParams.get("tab") === "mi-perfil");
      const tabs = s.page.getByRole("tablist", { name: "Secciones de Configuración" });
      await expect(tabs.getByRole("tab", { name: "Mi perfil" })).toHaveAttribute("aria-selected", "true");
    } finally {
      await s.ctx.close();
    }
  });
});

// ── [CF6D-E2E6] sede y [CF6D-E2E7] turnero ───────────────────────────────────────────────────────────────────────────

type CardBox = { top: number; height: number; ctaTop: number; ctaH: number; photoW: number; photoBottom: number; nameTop: number };

async function sedeCards(page: Page): Promise<CardBox[]> {
  return page.locator("#profesionales article").evaluateAll((els) =>
    els.map((e) => {
      const r = e.getBoundingClientRect();
      const cta = e.querySelector('a[aria-label^="Sacar turno con"]')!.getBoundingClientRect();
      // El marco de `PractitionerPhoto` es el primer `span` con tamaño en línea (en celular el CSS lo achica con `zoom`).
      const photo = e.querySelector('span[style*="width"]')!.getBoundingClientRect();
      const name = e.querySelector("h3")!.getBoundingClientRect();
      const y = window.scrollY;
      return {
        top: r.top + y,
        height: r.height,
        ctaTop: cta.top + y,
        ctaH: cta.height,
        photoW: photo.width,
        photoBottom: photo.bottom + y,
        nameTop: name.top + y,
      };
    })
  );
}

/** Agrupa por fila (mismo `top` redondeado) y devuelve las filas en orden. */
function rowsOf<T extends { top: number }>(items: T[]): T[][] {
  const map = new Map<number, T[]>();
  for (const it of items) {
    const k = [...map.keys()].find((t) => Math.abs(t - it.top) <= 2) ?? it.top;
    map.set(k, [...(map.get(k) ?? []), it]);
  }
  return [...map.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
}

function spread(xs: number[]): number {
  return Math.max(...xs) - Math.min(...xs);
}

async function expectSedeGrid(page: Page, vp: Vp, perRow: number, photoPx: number) {
  const cards = await sedeCards(page);
  expect(cards).toHaveLength(5);
  const rows = rowsOf(cards);
  expect(
    rows.map((r) => r.length),
    `${vp.width}: tarjetas por fila`
  ).toEqual(perRow === 2 ? [2, 2, 1] : [4, 1]);
  for (const [i, row] of rows.entries()) {
    if (row.length < 2) continue;
    expect(spread(row.map((c) => c.height)), `${vp.width} fila ${i + 1}: mismo alto de tarjeta`).toBeLessThanOrEqual(1);
    expect(spread(row.map((c) => c.ctaTop)), `${vp.width} fila ${i + 1}: «Sacar turno con…» a la misma altura`).toBeLessThanOrEqual(1);
    expect(spread(row.map((c) => c.ctaH)), `${vp.width} fila ${i + 1}: botones del mismo alto`).toBeLessThanOrEqual(1);
  }
  for (const c of cards) {
    expect(Math.abs(c.photoW - photoPx), `${vp.width}: foto de ${photoPx}`).toBeLessThanOrEqual(1.5);
    expect(c.photoBottom, `${vp.width}: la foto va arriba del nombre`).toBeLessThanOrEqual(c.nameTop + 0.5);
  }
  measured(
    `sede @${vp.width}: filas ${rows.map((r) => r.length).join("+")}, alto de tarjeta ${rows
      .map((r) => r.map((c) => Math.round(c.height)).join("/"))
      .join(" · ")}, foto ${cards[0].photoW.toFixed(1)} px, botón ${cards[0].ctaH.toFixed(1)} px`
  );
  expect(await horizontalOverflow(page), `sede @${vp.width}: sin scroll horizontal`).toBe(0);
}

type HeaderBox = {
  height: number;
  radius: number;
  rLg: number;
  nameMid: number;
  nameTruncated: boolean;
  nameEllipsis: boolean;
  loginMid: number;
  loginH: number;
  loginTop: number;
  loginRight: number;
  headerRight: number;
  hoursTop: number;
  hoursMid: number;
  hoursH: number;
  hoursLineH: number;
  hoursTruncated: boolean;
  hoursEllipsis: boolean;
  hoursTitle: string | null;
  hoursText: string;
  headText: string;
};

async function turneroHeader(page: Page): Promise<HeaderBox> {
  return page.evaluate(() => {
    const h = document.querySelector("header")!;
    const hr = h.getBoundingClientRect();
    // `--r-lg` resuelto a px en el mismo contexto (puede estar en px o en rem).
    const probe = document.createElement("div");
    probe.style.borderTopLeftRadius = "var(--r-lg)";
    h.appendChild(probe);
    const rLg = parseFloat(getComputedStyle(probe).borderTopLeftRadius);
    probe.remove();
    const name = h.querySelector("p")!;
    const nr = name.getBoundingClientRect();
    const login = h.querySelector('a[href="/portal"]')!.getBoundingClientRect();
    const hours = h.querySelector("[title]") as HTMLElement | null;
    const hoursText = (hours?.lastElementChild as HTMLElement | null) ?? null;
    const ht = hoursText?.getBoundingClientRect();
    const h1 = document.querySelector("h1")!;
    const mid = (r: DOMRect) => r.top + r.height / 2;
    return {
      height: hr.height,
      radius: parseFloat(getComputedStyle(h).borderTopLeftRadius),
      rLg,
      nameMid: mid(nr),
      nameTruncated: name.scrollWidth > name.clientWidth,
      nameEllipsis: getComputedStyle(name).textOverflow === "ellipsis",
      loginMid: mid(login),
      loginH: login.height,
      loginTop: login.top,
      loginRight: login.right,
      headerRight: hr.right,
      hoursTop: ht?.top ?? -1,
      hoursMid: ht ? mid(ht) : -1,
      hoursH: ht?.height ?? -1,
      hoursLineH: hoursText ? parseFloat(getComputedStyle(hoursText).lineHeight) || parseFloat(getComputedStyle(hoursText).fontSize) * 1.5 : -1,
      hoursTruncated: hoursText ? hoursText.scrollWidth > hoursText.clientWidth : false,
      hoursEllipsis: hoursText ? getComputedStyle(hoursText).textOverflow === "ellipsis" : false,
      hoursTitle: hours?.getAttribute("title") ?? null,
      hoursText: hoursText?.textContent ?? "",
      headText: h1.parentElement?.textContent ?? "",
    };
  });
}

type StepsBox = { nowVisible: boolean; nowText: string; nowH: number; nowLineH: number; liTops: number[]; barH: number; labelsVisible: boolean };

async function turneroSteps(page: Page): Promise<StepsBox> {
  return page.evaluate(() => {
    const ol = document.querySelector('ol[aria-label="Pasos de la reserva"]')!;
    const now = ol.previousElementSibling as HTMLElement;
    const ns = getComputedStyle(now);
    const nr = now.getBoundingClientRect();
    const bar = ol.parentElement!.getBoundingClientRect();
    const lis = Array.from(ol.querySelectorAll("li"));
    // Etiqueta visible = caja de más de 1 px (en celular quedan recortadas para el lector de pantalla).
    const labelsVisible = lis.every((li) => {
      const span = Array.from(li.querySelectorAll("span")).find((s) => (s.textContent ?? "").trim().length > 2 && !s.className.includes("sr-only"));
      if (!span) return false;
      const r = span.getBoundingClientRect();
      return r.width > 1 && r.height > 1 && getComputedStyle(span).clipPath !== "inset(50%)";
    });
    return {
      nowVisible: ns.display !== "none" && nr.height > 0,
      nowText: now.textContent ?? "",
      nowH: nr.height,
      nowLineH: parseFloat(ns.lineHeight) || parseFloat(ns.fontSize) * 1.5,
      liTops: lis.map((li) => Math.round(li.getBoundingClientRect().top)),
      barH: bar.height,
      labelsVisible,
    };
  });
}

type ProBox = { top: number; width: number; photoBottom: number; photoRight: number; titleTop: number; titleLeft: number };

async function turneroPros(page: Page, names: string[]): Promise<{ pros: ProBox[]; anyWidth: number; gridWidth: number }> {
  return page.evaluate((ns) => {
    const buttons = Array.from(document.querySelectorAll("button[aria-pressed]")) as HTMLElement[];
    const any = buttons.find((b) => (b.textContent ?? "").includes("Primer turno disponible"))!;
    const pros = ns.map((n) => {
      const b = buttons.find((x) => (x.textContent ?? "").includes(n))!;
      const r = b.getBoundingClientRect();
      const photo = b.querySelector('span[style*="width"]')!.getBoundingClientRect();
      const title = Array.from(b.querySelectorAll("div")).find((d) => d.textContent === n)!.getBoundingClientRect();
      return { top: r.top + window.scrollY, width: r.width, photoBottom: photo.bottom, photoRight: photo.right, titleTop: title.top, titleLeft: title.left };
    });
    return { pros, anyWidth: any.getBoundingClientRect().width, gridWidth: any.parentElement!.getBoundingClientRect().width };
  }, names);
}

test.describe("[CF6D-E2E6..7] sede y turnero a 390 y a 1366", () => {
  test.describe.configure({ mode: "serial" });
  let fx: SedeTenant | null = null;

  test.beforeAll(async () => {
    fx = await withDb((db) => createSedeTenant(db));
  });

  test.afterAll(async () => {
    await withDb((db) => deleteSedeTenant(db, fx));
  });

  test("[CF6D-E2E6a] el Titular (que atiende) publica el sitio; a 390 llega a «Mi perfil» con el switch y la matrícula", async ({ browser }) => {
    const owner: Cf6dUser = fx!.owner;
    const s = await staffPage(browser, owner, VP_1366);
    try {
      await settle(s.page, "/configuracion?tab=sitio-web");
      const sw = s.page.getByRole("switch", { name: "Publicar el sitio del consultorio" });
      await expect(sw).toHaveAttribute("aria-checked", "false");
      await sw.click();
      await expect(s.page.getByText("El sitio del consultorio está publicado")).toBeVisible();
      await expect.poll(async () => (await withDb((db) => db.tenant.findUniqueOrThrow({ where: { id: fx!.tenantId }, select: { siteEnabled: true } }))).siteEnabled).toBe(true);
    } finally {
      await s.ctx.close();
    }
    const m = await staffPage(browser, owner, VP_390);
    try {
      await reachMiPerfilAt390(m.page, "Titular que atiende", { attends: true });
      await shot(m.page, "mi-perfil-390-titular-atiende");
    } finally {
      await m.ctx.close();
    }
  });

  test("[CF6D-E2E6b] sede /<slug>: 2 tarjetas por fila a 390 (foto 72), 4 a 1366 (foto 96), mismos altos, «y 2 más», sin scroll horizontal", async ({ browser }) => {
    const f = fx!;
    for (const [vp, perRow, photo, name] of [
      [VP_390, 2, 72, "sede-390"],
      [VP_1366, 4, 96, "sede-1366"],
    ] as const) {
      const s = await publicPage(browser, vp);
      try {
        await settle(s.page, `/${f.slug}`);
        await expect(s.page.getByRole("heading", { level: 1 })).toContainText(f.name);
        await expect(s.page.locator("#profesionales article")).toHaveCount(5);
        await expectSedeGrid(s.page, vp, perRow, photo);
        // El primero tiene 5 servicios: se ven 3 y «y 2 más».
        const list = s.page.getByRole("list", { name: `Servicios de ${f.pros[0].fullName}` });
        await expect(list.getByRole("listitem")).toHaveCount(4);
        await expect(list.getByRole("listitem").last()).toHaveText("y 2 más");
        // El que no tiene especialidad ni matrícula no muestra líneas vacías.
        const carla = s.page.locator("#profesionales article").nth(2);
        await expect(carla.locator("h3")).toHaveText(f.pros[2].fullName);
        await expect(carla.locator("h3 + p")).toHaveCount(0);
        await s.page.locator("#profesionales").scrollIntoViewIfNeeded();
        await s.page.evaluate(() => document.getElementById("profesionales")!.scrollIntoView({ block: "start" }));
        await s.page.waitForTimeout(200);
        await shot(s.page, name);
        await shot(s.page, `${name}-pagina`, { fullPage: true });
      } finally {
        await s.ctx.close();
      }
    }
  });

  test("[CF6D-E2E7a] turnero a 390 (y 360): header compacto sin cápsula, sin eyebrow, stepper en una línea, profesionales de a 2", async ({ browser }) => {
    const f = fx!;
    const names = f.pros.map((p) => p.fullName);
    const s = await publicPage(browser, VP_390);
    try {
      await settle(s.page, `/c/${f.slug}/booking`);
      await expect(s.page.getByRole("heading", { level: 1, name: "Reservá tu turno" })).toBeVisible();
      await expect(s.page.getByRole("button", { name: /Primer turno disponible/ })).toBeVisible();

      const h = await turneroHeader(s.page);
      measured(
        `turnero @390: header ${h.height.toFixed(1)} px de alto, radio ${h.radius} px (--r-lg ${h.rLg} px), «Iniciar sesión» ${h.loginH.toFixed(1)} px`
      );
      expect(h.radius, "sin cápsula: radio ≤ --r-lg").toBeLessThanOrEqual(h.rLg);
      expect(h.height, "header ≤ 2 líneas (≈ 74-80 px)").toBeLessThanOrEqual(84);
      expect(Math.abs(h.loginMid - h.nameMid), "«Iniciar sesión» en la fila del nombre").toBeLessThanOrEqual(6);
      expect(h.loginH, "«Iniciar sesión» ≥ 44 px").toBeGreaterThanOrEqual(44);
      expect(h.loginRight, "«Iniciar sesión» adentro del header").toBeLessThanOrEqual(h.headerRight + 0.5);
      expect(h.nameEllipsis && h.nameTruncated, "el nombre largo se corta con «…»").toBe(true);
      expect(h.hoursTop, "el horario baja a la segunda fila").toBeGreaterThan(h.loginTop);
      expect(h.hoursH, "el horario en UNA línea").toBeLessThan(h.hoursLineH * 1.5);
      expect(h.hoursEllipsis && h.hoursTruncated, "el horario largo se corta con «…»").toBe(true);
      expect(h.hoursTitle, "el horario completo queda en `title`").toBe(h.hoursText);
      expect(h.hoursText).toMatch(/^Lun 8 a 16 · Mar 9 a 14 y 17 a 20 · Mié y jue 9 a 20 · Vie 9 a 15/);
      expect(h.headText, "sin el eyebrow con el nombre del consultorio").not.toContain(f.name);

      const st = await turneroSteps(s.page);
      measured(`turnero @390: stepper «${st.nowText}», ${st.barH.toFixed(1)} px de alto`);
      expect(st.nowVisible).toBe(true);
      expect(st.nowText).toBe("Paso 1 de 4 · Profesional");
      expect(st.nowH, "la línea compacta no se parte").toBeLessThan(st.nowLineH * 1.5);
      expect(new Set(st.liTops).size, "los 4 puntos en una sola fila").toBe(1);
      expect(st.labelsVisible, "las etiquetas quedan para el lector de pantalla").toBe(false);
      expect(st.barH, "stepper de una línea").toBeLessThanOrEqual(32);

      const p = await turneroPros(s.page, names);
      expect(Math.abs(p.anyWidth - p.gridWidth), "«Primer turno disponible» a todo el ancho").toBeLessThanOrEqual(1);
      expect(rowsOf(p.pros).map((r) => r.length), "profesionales de a 2").toEqual([2, 2, 1]);
      for (const x of p.pros) expect(x.photoBottom, "foto arriba del nombre").toBeLessThanOrEqual(x.titleTop + 0.5);
      expect(await horizontalOverflow(s.page), "turnero @390: sin scroll horizontal").toBe(0);
      await shot(s.page, "turnero-390-paso1");
      await shot(s.page, "turnero-390-paso1-pagina", { fullPage: true });

      // Paso 2: elegir a la primera y «Continuar» → «Paso 2 de 4 · Servicio» y el primer punto «listo».
      await s.page.getByRole("button", { name: new RegExp(names[0]) }).click();
      await s.page.getByRole("button", { name: /^Continuar/ }).click();
      await expect(s.page.getByRole("heading", { name: "¿Qué servicio necesitás?" })).toBeVisible();
      const st2 = await turneroSteps(s.page);
      expect(st2.nowText).toBe("Paso 2 de 4 · Servicio");
      await expect(s.page.locator('ol[aria-label="Pasos de la reserva"] li').first()).toContainText("(listo)");
      await expect(s.page.locator('ol[aria-label="Pasos de la reserva"] li').nth(1)).toHaveAttribute("aria-current", "step");
      await shot(s.page, "turnero-390-paso2");
    } finally {
      await s.ctx.close();
    }

    const n = await publicPage(browser, VP_360);
    try {
      await settle(n.page, `/c/${f.slug}/booking`);
      await expect(n.page.getByRole("heading", { level: 1, name: "Reservá tu turno" })).toBeVisible();
      const h = await turneroHeader(n.page);
      measured(`turnero @360: header ${h.height.toFixed(1)} px de alto`);
      expect(h.height).toBeLessThanOrEqual(84);
      expect(Math.abs(h.loginMid - h.nameMid)).toBeLessThanOrEqual(6);
      expect(await horizontalOverflow(n.page), "turnero @360: sin scroll horizontal").toBe(0);
      expect(new Set((await turneroSteps(n.page)).liTops).size).toBe(1);
      await shot(n.page, "turnero-360-paso1");
    } finally {
      await n.ctx.close();
    }
  });

  test("[CF6D-E2E7b] turnero a 1366: como antes (cápsula en una fila, stepper numerado con etiquetas, foto al costado) y sin eyebrow", async ({ browser }) => {
    const f = fx!;
    const names = f.pros.map((p) => p.fullName);
    const s = await publicPage(browser, VP_1366);
    try {
      await settle(s.page, `/c/${f.slug}/booking`);
      await expect(s.page.getByRole("heading", { level: 1, name: "Reservá tu turno" })).toBeVisible();
      const h = await turneroHeader(s.page);
      measured(`turnero @1366: header ${h.height.toFixed(1)} px de alto, radio ${h.radius} px`);
      expect(h.radius, "la cápsula de siempre").toBeGreaterThan(h.rLg);
      expect(Math.abs(h.loginMid - h.nameMid), "una sola fila").toBeLessThanOrEqual(8);
      expect(Math.abs(h.hoursMid - h.nameMid), "el horario en la misma fila").toBeLessThanOrEqual(8);
      expect(h.headText, "sin el eyebrow con el nombre del consultorio").not.toContain(f.name);

      const st = await turneroSteps(s.page);
      expect(st.nowVisible, "sin la línea compacta").toBe(false);
      expect(st.labelsVisible, "las 4 etiquetas visibles").toBe(true);
      await expect(s.page.locator('ol[aria-label="Pasos de la reserva"]')).toContainText("Profesional");

      const p = await turneroPros(s.page, names);
      expect(Math.abs(p.anyWidth - p.gridWidth)).toBeLessThanOrEqual(1);
      expect(rowsOf(p.pros).map((r) => r.length), "2 columnas, como antes").toEqual([2, 2, 1]);
      for (const x of p.pros) expect(x.photoRight, "foto a la izquierda del nombre").toBeLessThanOrEqual(x.titleLeft + 0.5);
      expect(await horizontalOverflow(s.page)).toBe(0);
      await shot(s.page, "turnero-1366-paso1");
    } finally {
      await s.ctx.close();
    }
  });
});
