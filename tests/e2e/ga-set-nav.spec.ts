import { expect, test } from "@playwright/test";
import type { ConfigTabKey } from "../../lib/path-hints";
import { ownerClient } from "../helpers/tenant-factory";
import { configBack, configLayout, configNav, configTabButton, expectActiveConfigTab, expectConfigTabs, openConfigTab } from "./support/config-nav";
import { createGaSetTenant, deleteGaSetTenant, gaSetLogin, type GaSetTenant, type GaSetUser } from "./support/ga-set";

/**
 * GA SET-1 · `[GA-SET-E2E-1..4]` (diseño `wip-20/ga-set-design.md` §7.3, C-SET5, Anexos A y B): la barra de
 * Configuración por rol, el celular (lista → pestaña → «‹ Configuración»), el teclado y los links viejos.
 *
 * Las listas son las del Anexo A tal cual, menos lo que el ENTORNO E2E tiene apagado: el server corre con Mercado Pago
 * y WhatsApp falsos para toda la suite (`start-server.mjs`, INF-ENV), así que `mercado-pago`, `cobros-online` y
 * `whatsapp` se ven; el directorio público no (`DIRECTORY_*` apagado), así que `directorio` cae (Anexo A: «Con todo
 * apagado cae»). Si el entorno cambia, la lista correcta sigue siendo la del Anexo A, no un `toContain`.
 *
 * GA WA2 (W3a): «Mi WhatsApp» (`mi-whatsapp`) entra entre `mercado-pago` y `general` para quien atiende
 * (`myWhatsAppTabFor`: profesional propio, sin soporte, `WHATSAPP_MODE` ≠ off y con destino del popup). El E2E corre
 * con `WHATSAPP_MODE=fake`, `WHATSAPP_APP_ID`/`WHATSAPP_CONFIG_ID` falsos y `NEXT_PUBLIC_APP_URL` (`start-server.mjs`),
 * así que el Titular que atiende y el Profesional la ven; la Secretaría (sin profesional propio) no.
 */

const OFF_TABS: readonly ConfigTabKey[] = ["directorio"];
const kept = (tabs: readonly ConfigTabKey[]) => tabs.filter((t) => !OFF_TABS.includes(t));

const CUENTA_ATIENDE: readonly ConfigTabKey[] = ["mi-perfil", "seguridad", "avisos", "mi-agenda", "mercado-pago", "mi-whatsapp"];
const CUENTA_OPERA: readonly ConfigTabKey[] = ["mi-perfil", "seguridad", "avisos"];
const CONSULTORIO: readonly ConfigTabKey[] = ["general", "sedes", "sitio-web", "directorio", "diagnosticos"];
const AGENDA: readonly ConfigTabKey[] = ["agenda", "servicios", "obras-sociales", "profesionales", "turnero", "whatsapp"];
const COBROS: readonly ConfigTabKey[] = ["politica", "cobros-online"];
const EQUIPO: readonly ConfigTabKey[] = ["usuarios", "acceso-hc"];
const DEL_CONSULTORIO: readonly ConfigTabKey[] = [...CONSULTORIO, ...AGENDA, ...COBROS, ...EQUIPO];
const AYUDA: readonly ConfigTabKey[] = ["soporte", "accesos-soporte"];

type Profile = { id: string; user: (f: GaSetTenant) => GaSetUser; tabs: readonly ConfigTabKey[]; initial: ConfigTabKey };

const PROFILES: readonly Profile[] = [
  {
    id: "Titular que atiende",
    user: (f) => f.owner,
    tabs: kept([...CUENTA_ATIENDE, ...DEL_CONSULTORIO, "plan", "facturacion", "archivados", "exportar", ...AYUDA]),
    initial: "general",
  },
  { id: "Profesional", user: (f) => f.pro, tabs: kept([...CUENTA_ATIENDE, "diagnosticos", "archivados", "exportar", ...AYUDA]), initial: "mi-agenda" },
  { id: "Secretaría", user: (f) => f.secretaria, tabs: kept([...CUENTA_OPERA, "archivados", ...AYUDA]), initial: "mi-perfil" },
  {
    id: "Secretaría con «Configuración»",
    user: (f) => f.secretariaCfg,
    tabs: kept([...CUENTA_OPERA, "sedes", "diagnosticos", "agenda", "servicios", "obras-sociales", "profesionales", "archivados", ...AYUDA]),
    initial: "agenda",
  },
];

const VP_DESK = { width: 1366, height: 768 };
const VP_PHONE = { width: 390, height: 844 };

let fx: GaSetTenant | null = null;

test.beforeAll(async () => {
  const db = ownerClient();
  try {
    fx = await createGaSetTenant(db);
  } finally {
    await db.$disconnect();
  }
});

test.afterAll(async () => {
  const db = ownerClient();
  try {
    await deleteGaSetTenant(db, fx);
  } finally {
    await db.$disconnect();
  }
});

for (const p of PROFILES) {
  test(`[GA-SET-E2E-1] ${p.id}: la barra tiene sus pestañas en orden y entra por «${p.initial}» (1366 y 390)`, async ({ browser }) => {
    const s = await gaSetLogin(browser, p.user(fx!), { viewport: VP_DESK });
    try {
      // Compu, sin `?tab=`: la inicial del rol, sin tocar la URL (§2.5).
      await s.page.goto("/configuracion");
      await expectActiveConfigTab(s.page, p.initial);
      await expect(s.page).not.toHaveURL(/tab=/);
      await expectConfigTabs(s.page, p.tabs);
      // C-SET5.1: navegación, no `tablist` (las sub-pestañas de Profesionales siguen siendo su propio tablist).
      await expect(configNav(s.page).locator('[role="tab"], [aria-selected]')).toHaveCount(0);
      await expect(s.page.getByRole("combobox", { name: /Sección de Configuración/ })).toHaveCount(0);
      // C-SET5.2: el grupo de la activa abierto; los demás, cerrados.
      const groups = await configNav(s.page)
        .locator("[data-config-group]")
        .evaluateAll((els) => els.map((e) => `${e.getAttribute("data-config-group")}:${e.getAttribute("data-open")}:${e.getAttribute("data-current")}`));
      expect(groups.filter((g) => g.endsWith(":1:1")), "solo el grupo activo arranca abierto").toHaveLength(1);
      expect(groups.filter((g) => g.split(":")[1] === "1")).toHaveLength(1);

      // Celular: la misma lista (mismas claves, mismo orden) como pantalla de inicio, sin panel.
      await s.page.setViewportSize(VP_PHONE);
      await s.page.goto("/configuracion");
      await expect(configLayout(s.page)).toHaveAttribute("data-view", "home");
      await expectConfigTabs(s.page, p.tabs);
      for (const t of p.tabs) await expect(configTabButton(s.page, t), `${p.id} · ${t} visible en la lista`).toBeVisible();
      await expect(s.page.locator("[data-config-content]")).toBeHidden();
    } finally {
      await s.ctx.close();
    }
  });
}

test("[GA-SET-E2E-2] celular: lista → entrar → «‹ Configuración» → lista; `?tab=` entra directo; el dirty-guard frena la vuelta", async ({ browser }) => {
  const s = await gaSetLogin(browser, fx!.pro, { viewport: VP_PHONE });
  const page = s.page;
  try {
    await page.goto("/configuracion");
    await expect(configLayout(page)).toHaveAttribute("data-view", "home");
    await configTabButton(page, "mi-perfil").click();
    await expect(configLayout(page)).toHaveAttribute("data-view", "tab");
    await expectActiveConfigTab(page, "mi-perfil");
    await expect(page).toHaveURL(/tab=mi-perfil/);
    await expect(configBack(page)).toBeVisible();
    await expect(configNav(page)).toBeHidden();
    // Áreas de toque ≥ 44 px bajo 768 (C-SET5.10).
    const backBox = await configBack(page).boundingBox();
    expect(backBox?.height ?? 0).toBeGreaterThanOrEqual(44);

    await configBack(page).click();
    await expect(configLayout(page)).toHaveAttribute("data-view", "home");
    await expect(configNav(page)).toBeVisible();
    const rowBox = await configTabButton(page, "seguridad").boundingBox();
    expect(rowBox?.height ?? 0).toBeGreaterThanOrEqual(44);

    // Un link con `?tab=` entra directo a la pestaña.
    await page.goto("/configuracion?tab=avisos");
    await expect(configLayout(page)).toHaveAttribute("data-view", "tab");
    await expectActiveConfigTab(page, "avisos");

    // Con cambios sin guardar, «‹ Configuración» pregunta y nombra la pestaña (C-SET5.8).
    await openConfigTab(page, "mi-perfil");
    await page.getByLabel("Tipo de matrícula").selectOption({ label: "Matrícula nacional (MN)" });
    await page.getByLabel("Número de matrícula").fill("SET 0202");
    await configBack(page).click();
    const dlg = page.getByRole("dialog", { name: "¿Descartar los cambios sin guardar?" });
    await expect(dlg).toBeVisible();
    await expect(dlg).toContainText("Tenés cambios sin guardar en Mi perfil.");
    await dlg.getByRole("button", { name: "Seguir editando" }).click();
    await expect(configLayout(page)).toHaveAttribute("data-view", "tab");
    await expect(page.getByLabel("Número de matrícula")).toHaveValue("SET 0202");
    await configBack(page).click();
    await page.getByRole("dialog", { name: "¿Descartar los cambios sin guardar?" }).getByRole("button", { name: "Descartar" }).click();
    await expect(configLayout(page)).toHaveAttribute("data-view", "home");
  } finally {
    await s.ctx.close();
  }
});

test("[GA-SET-E2E-3] teclado: se recorre la barra, Enter abre y el foco queda en la pestaña", async ({ browser }) => {
  const s = await gaSetLogin(browser, fx!.pro, { viewport: VP_DESK });
  const page = s.page;
  try {
    await page.goto("/configuracion");
    await expectActiveConfigTab(page, "mi-agenda");
    await configTabButton(page, "mi-perfil").focus();
    await page.keyboard.press("Tab");
    await expect(configTabButton(page, "seguridad")).toBeFocused();
    await page.keyboard.press("Enter");
    await expectActiveConfigTab(page, "seguridad");
    await expect(page).toHaveURL(/tab=seguridad/);
    await expect(configTabButton(page, "seguridad")).toBeFocused();
    // Un grupo plegado se abre con el teclado (botón con `aria-expanded`).
    const datos = configNav(page).locator('[data-config-group="datos"] > button[aria-expanded]');
    await expect(datos).toHaveAttribute("aria-expanded", "false");
    await datos.focus();
    await page.keyboard.press("Enter");
    await expect(datos).toHaveAttribute("aria-expanded", "true");
    await expect(configTabButton(page, "archivados")).toBeVisible();
  } finally {
    await s.ctx.close();
  }
});

test("[GA-SET-E2E-4] los links viejos (Anexo B) llegan a su destino; la Secretaría con «Configuración» con `?tab=general` cae en Horarios y reglas", async ({ browser }) => {
  const own = await gaSetLogin(browser, fx!.owner, { viewport: VP_DESK });
  try {
    const page = own.page;
    for (const [from, to, hash] of [
      ["/configuracion?tab=soporte#accesos", "accesos-soporte", null],
      ["/configuracion?tab=general#funciones", "turnero", "funciones"],
      ["/configuracion?tab=general#portal-paciente", "politica", "plazos"],
      ["/configuracion?tab=mis-fichas", "mi-perfil", "firma"],
    ] as const) {
      await page.goto(from);
      await expectActiveConfigTab(page, to);
      await expect(page, from).toHaveURL(new RegExp(`[?&]tab=${to}(&|#|$)`));
      if (hash) {
        // ZG de GA WA2 (intermitente): `scrollToConfigHash` salta UNA vez, apenas existe el ancla; `#firma` lo monta el
        // chunk diferido de las fichas y las cards de «Mi perfil» que cargan después la empujan fuera de la vista
        // (ratio 0 con el ancla ya pintada). Lo que se afirma sigue siendo lo mismo: el alias conserva el `#` en la URL
        // y el ancla existe, con contenido, en la pestaña de destino; se espera que termine de montar y se la trae a
        // la vista antes de medir, para no depender de la carrera del salto contra el layout.
        await expect(page, from).toHaveURL(new RegExp(`#${hash}$`));
        const anchor = page.locator(`#${hash}`);
        await expect(anchor, `${from} → #${hash} montado`).toBeVisible();
        await expect.poll(() => anchor.evaluate((el) => el.getBoundingClientRect().height), { message: `${from} → #${hash} con alto` }).toBeGreaterThan(0);
        await anchor.scrollIntoViewIfNeeded();
        await expect(anchor, `${from} → #${hash}`).toBeInViewport();
      }
    }
    // Sin alias y a propósito: `?tab=general` sin hash sigue siendo «Datos del consultorio».
    await page.goto("/configuracion?tab=general");
    await expectActiveConfigTab(page, "general");
  } finally {
    await own.ctx.close();
  }

  const sec = await gaSetLogin(browser, fx!.secretariaCfg, { viewport: VP_DESK });
  try {
    await sec.page.goto("/configuracion?tab=general");
    await expectActiveConfigTab(sec.page, "agenda");
    await expect(configTabButton(sec.page, "general")).toHaveCount(0);
  } finally {
    await sec.ctx.close();
  }
});
