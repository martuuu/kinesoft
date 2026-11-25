import { expect, test, type Page } from "@playwright/test";
import { ownerClient } from "../helpers/tenant-factory";
import {
  box,
  createMb2Tenant,
  deleteMb2Tenant,
  documentOverflow,
  gotoSettled,
  MB2_TABLET,
  mb2Page,
  measured,
  type Mb2Tenant,
} from "./support/mb2";

/**
 * MB2-E2E (§33 §6, tests `@tablet`) · la PC de recepción con monitor chico en el modo tablet FORZADO: 1024×695 con la
 * cookie `ks_ui` `tier=tablet` (C-MB2-TIER / C-MB2-T). Corre solo en el proyecto `tablet-1024`.
 *
 *  - riel de 64 px, sin topbar ni barra inferior;
 *  - Recepción (la de la Secretaria, que es la que la usa todo el día) sin scroll horizontal y con ≥ 6 turnos a la vista;
 *  - encabezado de la agenda ≤ 120 px;
 *  - el bootScript corre ANTES de que exista `.k-app` (el server ya manda el chrome elegido: sin salto);
 *  - CLS < 0,01 al cargar (el salto de chrome que la cookie vino a sacar).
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

const T1024 = { width: 1024, height: 695 };
const RAIL = 'aside[aria-label="Navegación principal"]';
const AGENDA_HEADER = 'main header[class*="agenda-toolbar_header"]';

/** Elementos que entran ENTEROS en el viewport (ni cortados arriba ni abajo). */
async function fullyVisible(page: Page, selector: string): Promise<number> {
  return page.evaluate((sel) => {
    return Array.from(document.querySelectorAll(sel)).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.height > 0 && r.top >= 0 && r.bottom <= window.innerHeight + 0.5 && r.left >= 0 && r.right <= window.innerWidth + 0.5;
    }).length;
  }, selector);
}

test("@tablet [MB2-E2E-T1] riel de 64 px, sin topbar ni barra inferior", async ({ browser }) => {
  const s = await mb2Page(browser, fx!.owner, T1024, { ui: MB2_TABLET });
  try {
    for (const path of ["/dashboard", `/agenda?view=timeline&date=${fx!.today}`]) {
      await gotoSettled(s.page, path);
      expect(await s.page.evaluate(() => document.documentElement.getAttribute("data-ui-tier"))).toBe("tablet");
      const rail = await box(s.page, RAIL);
      expect(rail, `${path}: sin riel`).not.toBeNull();
      expect(Math.round(rail!.width), `${path}: el riel mide ${rail!.width}`).toBe(64);
      expect(await box(s.page, 'header[class*="shell_topbar"]'), `${path}: topbar visible`).toBeNull();
      expect(await box(s.page, "[data-mobile-bar]"), `${path}: barra del celular visible`).toBeNull();
      expect(await box(s.page, "[data-k-bottom-nav]"), `${path}: barra inferior visible`).toBeNull();
      // El contenido arranca a la derecha del riel (nada debajo).
      const main = (await box(s.page, "main"))!;
      expect(main.left).toBeGreaterThanOrEqual(rail!.right - 0.5);
    }
  } finally {
    await s.ctx.close();
  }
  // [MB2-ZF2] fila 55: control positivo de los tres asserts negativos de arriba. Si una clase se renombra o el selector
  // se rompe, `box(...)` da null en cualquier tier y el «sin topbar / sin barra» pasaría en verde sin medir nada: los
  // MISMOS selectores tienen que encontrar su elemento donde existe.
  const phone = await mb2Page(browser, fx!.owner, { width: 390, height: 844 });
  try {
    await gotoSettled(phone.page, "/dashboard");
    expect(await box(phone.page, "[data-mobile-bar]"), "control positivo: sin barra del celular a 390").not.toBeNull();
    expect(await box(phone.page, "[data-k-bottom-nav]"), "control positivo: sin barra inferior a 390").not.toBeNull();
  } finally {
    await phone.ctx.close();
  }
  const top = await mb2Page(browser, fx!.owner, { width: 1366, height: 768 }, { ui: { chrome: "topbar" } });
  try {
    await gotoSettled(top.page, "/dashboard");
    expect(await box(top.page, 'header[class*="shell_topbar"]'), "control positivo: sin topbar a 1366 con «Barra superior»").not.toBeNull();
  } finally {
    await top.ctx.close();
  }
});

test("@tablet [MB2-E2E-T2] Recepción de la Secretaria: sin scroll horizontal y ≥ 6 turnos a la vista", async ({ browser }) => {
  const s = await mb2Page(browser, fx!.assistant, T1024, { ui: MB2_TABLET });
  try {
    await gotoSettled(s.page, `/agenda?view=reception&date=${fx!.today}`);
    await expect(s.page.locator(".rcp-card").first()).toBeVisible();
    const over = await documentOverflow(s.page);
    expect(over.x, "la página scrollea a lo ancho").toBe(0);
    // Ningún contenedor de Recepción corta a lo ancho (las cards no se salen de su sección).
    const clipped = await s.page.evaluate(() =>
      Array.from(document.querySelectorAll(".rcp-card")).filter((c) => c.getBoundingClientRect().right > window.innerWidth + 0.5).length
    );
    expect(clipped).toBe(0);
    const n = await fullyVisible(s.page, ".rcp-card");
    measured(`Recepción tablet 1024×695 (Secretaria): ${n} cards enteras a la vista`);
    expect(n).toBeGreaterThanOrEqual(6);
  } finally {
    await s.ctx.close();
  }
});

test("@tablet [MB2-E2E-T3] encabezado de la agenda ≤ 120 px", async ({ browser }) => {
  const s = await mb2Page(browser, fx!.assistant, T1024, { ui: MB2_TABLET });
  try {
    for (const view of ["timeline", "week", "reception"]) {
      await gotoSettled(s.page, `/agenda?view=${view}&date=${fx!.today}`);
      const h = (await box(s.page, AGENDA_HEADER))!;
      measured(`header de agenda tablet 1024×695 (${view}): ${h.height} px`);
      expect(h.height, view).toBeLessThanOrEqual(120);
    }
  } finally {
    await s.ctx.close();
  }
});

test("@tablet [MB2-E2E-T4] el bootScript marca el `<html>` antes de que exista `.k-app`", async ({ browser }) => {
  const s = await mb2Page(browser, fx!.owner, T1024, { ui: MB2_TABLET });
  try {
    // 1) En el HTML del server: el script va antes que el shell y trae la preferencia de la cookie.
    const res = await s.ctx.request.get(`/agenda?view=timeline&date=${fx!.today}`);
    expect(res.ok()).toBe(true);
    const html = await res.text();
    const script = html.indexOf("(function(){var d=document.documentElement");
    const app = html.indexOf('class="k-app');
    expect(script, "sin bootScript en el HTML").toBeGreaterThan(-1);
    expect(app, "sin .k-app en el HTML").toBeGreaterThan(-1);
    expect(script).toBeLessThan(app);
    expect(html.slice(script, app)).toContain('"tier":"tablet"');

    // 2) En el navegador: cuando el parser crea `.k-app`, el atributo ya está (nunca se pintó el chrome de escritorio).
    await s.page.addInitScript(() => {
      const w = window as unknown as { __mb2TierAtApp?: string | null };
      const mo = new MutationObserver(() => {
        if (w.__mb2TierAtApp !== undefined) return;
        if (document.querySelector(".k-app")) {
          w.__mb2TierAtApp = document.documentElement.getAttribute("data-ui-tier");
          mo.disconnect();
        }
      });
      mo.observe(document, { childList: true, subtree: true });
    });
    await gotoSettled(s.page, `/agenda?view=timeline&date=${fx!.today}`);
    expect(await s.page.evaluate(() => (window as unknown as { __mb2TierAtApp?: string | null }).__mb2TierAtApp)).toBe("tablet");
  } finally {
    await s.ctx.close();
  }
});

/** Suma de layout shifts sin input reciente desde el primer byte de cada documento (se reinicia en cada `goto`). */
async function clsOf(page: Page, path: string): Promise<{ cls: number; shifts: string[] }> {
  await gotoSettled(page, path);
  await page.waitForTimeout(800);
  return page.evaluate(() => {
    const w = window as unknown as { __mb2Cls: number; __mb2Shifts: string[] };
    return { cls: w.__mb2Cls, shifts: w.__mb2Shifts };
  });
}

async function watchCls(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __mb2Cls: number; __mb2Shifts: string[] };
    w.__mb2Cls = 0;
    w.__mb2Shifts = [];
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries() as unknown as { value: number; hadRecentInput: boolean; sources?: { node?: Node }[] }[]) {
          if (e.hadRecentInput) continue;
          w.__mb2Cls += e.value;
          const n = e.sources?.[0]?.node as Element | undefined;
          w.__mb2Shifts.push(`${e.value.toFixed(4)} ${n?.tagName ?? "?"}.${String(n?.getAttribute?.("class") ?? "").slice(0, 60)}`);
        }
      }).observe({ type: "layout-shift", buffered: true });
    } catch {
      w.__mb2Cls = Number.NaN; // sin la API el assert falla en vez de dar un 0 falso
    }
  });
}

test("@tablet [MB2-E2E-T5] CLS < 0,01 al cargar: Inicio, Día, Semana, Mes, sala y pacientes", async ({ browser }) => {
  test.setTimeout(90_000);
  const s = await mb2Page(browser, fx!.assistant, T1024, { ui: MB2_TABLET });
  try {
    await watchCls(s.page);
    for (const path of [
      "/dashboard",
      `/agenda?view=timeline&date=${fx!.today}`,
      `/agenda?view=week&date=${fx!.today}`,
      `/agenda?view=month&date=${fx!.today}`,
      "/sala",
      "/pacientes",
    ]) {
      const { cls, shifts } = await clsOf(s.page, path);
      measured(`CLS tablet 1024×695 ${path}: ${cls.toFixed(4)}`);
      expect(cls, `${path}: ${shifts.join(" | ")}`).toBeLessThan(0.01);
    }
  } finally {
    await s.ctx.close();
  }
});

test("@tablet [MB2-E2E-T6] CLS < 0,01 al cargar Recepción y Lista (hallazgo 47 cerrado)", async ({ browser }) => {
  // BUG CONOCIDO, previo a MB2 (medido el 10-nov sobre 2ac0635: Recepción 0,12-0,25 y Lista 0,06-0,07 en 1024/1366;
  // con MB2 quedan en ~0,024 y ~0,05). Al hidratar /agenda la frontera de Suspense de la página se vuelve a pintar en
  // el cliente (el `.agendaRoot` del server se quita y se vuelve a montar, en Día también), y como Recepción y Lista son
  // `next/dynamic`, `SsrHold` las muestra vacías hasta que baja su chunk: la leyenda de abajo sube y vuelve a bajar. En
  // Día no se nota (import estático) y en el celular tampoco (sin leyenda al pie). Ver el reporte de MB2-E2E.
  // [MB2-W3 revisor M3] Sin `test.fail()` (aceptaba cualquier falla: login caído, `goto` roto o NaN como «esperado»):
  // se afirmaba el bug con piso y techo, para invertirlo cuando se arreglara.
  // ZG de GA WA2 (25-nov, sobre efcc4be5): INVERTIDO. Las dos corridas del gate midieron Recepción 0,0000 y Lista
  // 0,0000 a 1024×695 (lo mismo que Inicio/Día/Semana/Mes en T5), así que el piso «≥ 0,01» fallaba por el arreglo, no
  // por una regresión. Ahora afirma el umbral bueno de T5 (< 0,01) por vista: si el salto vuelve, falla acá.
  const s = await mb2Page(browser, fx!.assistant, T1024, { ui: MB2_TABLET });
  try {
    await watchCls(s.page);
    for (const view of ["reception", "list"]) {
      const { cls, shifts } = await clsOf(s.page, `/agenda?view=${view}&date=${fx!.today}`);
      measured(`CLS tablet 1024×695 ${view}: ${cls.toFixed(4)}`);
      // Medición rota (NaN) y salto real fallan con mensajes distintos.
      expect(Number.isFinite(cls), `${view}: CLS medido`).toBe(true);
      expect(cls, `${view} (hallazgo 47 volvió): ${shifts.join(" | ")}`).toBeLessThan(0.01);
    }
  } finally {
    await s.ctx.close();
  }
});
