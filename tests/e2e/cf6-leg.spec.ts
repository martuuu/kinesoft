import { expect, test, type Page } from "@playwright/test";
import { ownerClient } from "../helpers/tenant-factory";
import { LEGAL_ACCEPT_ERROR, LEGAL_HISTORY, LEGAL_NEXT, LEGAL_VERSION, LEGAL_VERSION_LABEL } from "../../lib/legal";
import { freshContext, pvLoginAs, readPvFixture } from "./support/pv";
import { expectNoHorizontalScroll, signInWithPassword, type PpClinic } from "./support/pp-e2e-a";
import {
  LEG_OLD_VERSION,
  createLegClinic,
  createLegPortalAccount,
  deleteLegFixtures,
  legBookingLink,
  legPortalContext,
  readLegState,
  type LegUser,
} from "./support/cf6-leg";

/**
 * CF6c · W4 · LEG-E2E (§36 Anexo C, C-LEG2 / C-LEG3 / C-LEG4 / C-LEG5; QA LEG de §C.7) · los legales nuevos por la UI
 * real, con `LEGAL_NEXT.status = "draft"` (hoy; la E2E NO cambia constantes):
 *  - `[CF6-LEG-E1]` `/terminos/proxima` y `/privacidad/proxima` → 404 y fuera de `/sitemap.xml`; `/terminos` y
 *    `/privacidad` siguen con la versión vigente (nunca el v2 ni el cartel de borrador).
 *  - `[CF6-LEG-E2]` Plataforma › Legales con el superadmin: «Legales» activo en el nav, el aviso en `draft` sin acciones,
 *    el borrado de fichas apagado (C-SUP12) y el historial.
 *  - `[CF6-LEG-E3]` las dos vistas previas: «Borrador · no vigente», el label de la versión 2 y nunca «Versión 1 ·
 *    vigente», `noindex`.
 *  - `[CF6-LEG-E4]` un usuario que no es superadmin no entra (404 del layout de `(platform)`); sin sesión, al login.
 *  - `[CF6-LEG-E5]` C-LEG5 con `draft`: la casilla del alta (consultorio, invitación) y la incorporación del portal sin
 *    el aviso de la versión nueva.
 *  - `[CF6-LEG-E6]` el gate del portal (L6 / L7 / C-LEG4): aceptación vieja → `/portal/incorporacion` con «Aceptar y
 *    seguir» y la salida «¿No estás de acuerdo…?» (W2-REV-2); un link directo a un turno pasa por la pantalla y VUELVE al
 *    turno con su query; sin casilla no escribe; con casilla, la versión vigente y UN `legal.accepted` via
 *    `portal_reaccept`; el segundo ingreso no pide nada.
 *  - `[CF6-LEG-E7]` un superadmin con aceptación vieja no ve el gate (C-PP1 lo rechaza antes) y no se le escribe nada.
 *  - `[CF6-LEG-E8]` @390: la re-aceptación a 390 sin scroll horizontal, casilla y botón táctiles.
 * El camino `announced` (aviso, `/proxima` 200, el mail `legal_update_notice`) queda en integración (`[CF6-LEG-N*]`,
 * `[CF6-LEG-P*]`, `[CF6-LEG-U*]`).
 */

const NEXT = LEGAL_NEXT!;
const DRAFT_BANNER = "Borrador · no vigente";
const REACCEPT_TITLE = "Actualizamos los Términos y la Política de privacidad";
const DECLINE_TITLE = "¿No estás de acuerdo con la versión nueva?";
const NEXT_NOTICE_TEXT = /entra en vigencia una versión nueva/;

function withDb<T>(fn: (db: ReturnType<typeof ownerClient>) => Promise<T>): Promise<T> {
  const db = ownerClient();
  return fn(db).finally(() => db.$disconnect());
}

/** `content` de `<meta name="robots">`, o "" si la página no tiene (la vigente se indexa: no lleva la meta). */
async function robotsMeta(page: Page): Promise<string> {
  const metas = page.locator('meta[name="robots"]');
  if ((await metas.count()) === 0) return "";
  return (await metas.first().getAttribute("content")) ?? "";
}

/** La casilla de la re-aceptación (LegalUpdateForm): por nombre, la hoja de baja de abajo tiene las suyas. */
const reacceptBox = (page: Page) => page.getByRole("checkbox", { name: /Acepto los Términos y condiciones y la Política de privacidad/ });

test.describe("CF6c · legales nuevos (LEGAL_NEXT en borrador)", () => {
  test.beforeAll(() => {
    // Precondición del spec: si alguien sube la constante, este spec deja de cubrir lo que dice (se reescribe).
    expect(NEXT, "LEGAL_NEXT").not.toBeNull();
    expect(NEXT.status).toBe("draft");
    expect(NEXT.version > LEGAL_VERSION).toBe(true);
  });

  test("[CF6-LEG-E1] /proxima → 404 y fuera del sitemap; /terminos y /privacidad siguen con la vigente", async ({ browser }) => {
    const ctx = await freshContext(browser);
    try {
      const page = await ctx.newPage();
      for (const path of ["/terminos/proxima", "/privacidad/proxima"]) {
        const res = await page.goto(path);
        expect(res?.status(), path).toBe(404);
        await expect(page.locator("body")).not.toContainText(NEXT.label);
        await expect(page.locator("[data-legal-banner]")).toHaveCount(0);
      }

      const sitemap = await page.request.get("/sitemap.xml");
      expect(sitemap.status()).toBe(200);
      const xml = await sitemap.text();
      expect(xml).toContain("/terminos</loc>");
      expect(xml).toContain("/privacidad</loc>");
      expect(xml).not.toContain("/proxima");
      expect(xml).not.toContain("/plataforma");

      for (const [path, h1] of [
        ["/terminos", /Términos y condiciones/],
        ["/privacidad", /Política de privacidad/],
      ] as const) {
        const res = await page.goto(path);
        expect(res?.status(), path).toBe(200);
        await expect(page.getByRole("heading", { level: 1, name: h1 })).toBeVisible();
        const main = page.locator("main");
        await expect(main).toContainText(LEGAL_VERSION_LABEL);
        await expect(main.locator(`time[datetime="${LEGAL_VERSION}"]`).first()).toBeVisible();
        await expect(main).not.toContainText(NEXT.label);
        await expect(main).not.toContainText(DRAFT_BANNER);
        await expect(page.locator("[data-legal-banner]")).toHaveCount(0);
        // La vigente se indexa (LG-P); la próxima no se linkea desde acá mientras sea borrador.
        expect(await robotsMeta(page)).not.toMatch(/noindex/);
        await expect(page.locator('a[href$="/proxima"]')).toHaveCount(0);
      }
    } finally {
      await ctx.close();
    }
  });

  test("[CF6-LEG-E2] Plataforma › Legales: nav activo, aviso en borrador sin acciones, borrado apagado, historial", async ({
    browser,
  }) => {
    const { superadmin } = readPvFixture();
    const { ctx, page } = await pvLoginAs(browser, superadmin, "/plataforma/legales");
    try {
      const res = await page.goto("/plataforma/legales");
      expect(res?.status()).toBe(200);
      await expect(page.getByRole("heading", { level: 1, name: "Legales" })).toBeVisible();

      // Nav: «Legales» es el ÚNICO link activo.
      const nav = page.getByRole("navigation", { name: "Secciones de Plataforma" });
      const active = nav.locator('a[aria-current="page"]');
      await expect(active).toHaveCount(1);
      await expect(active).toHaveText(/Legales/);
      await expect(active).toHaveAttribute("href", "/plataforma/legales");

      // Versión vigente y próxima (Borrador; sin los links públicos /proxima, que darían 404).
      await expect(page.getByTestId("legal-current")).toContainText(LEGAL_VERSION_LABEL);
      const next = page.getByTestId("legal-next");
      await expect(next).toContainText(NEXT.label);
      await expect(next).toContainText(`(${NEXT.version})`);
      await expect(next).toContainText("Borrador");
      await expect(next).not.toContainText("Anunciada");
      await expect(next.getByRole("link", { name: "Vista previa de los Términos" })).toHaveAttribute(
        "href",
        "/plataforma/legales/vista-previa/terminos"
      );
      await expect(next.getByRole("link", { name: "Vista previa de la Política de privacidad" })).toHaveAttribute(
        "href",
        "/plataforma/legales/vista-previa/privacidad"
      );
      await expect(page.locator('a[href="/terminos/proxima"], a[href="/privacidad/proxima"]')).toHaveCount(0);

      // El aviso de 15 días: `draft`, sin acciones (C-LEG3: el botón solo existe con `announced`).
      const notice = page.getByTestId("legal-notice");
      await expect(notice).toHaveAttribute("data-notice-state", "draft");
      await expect(notice).toContainText("La versión nueva está en borrador");
      await expect(page.getByTestId("legal-notice-actions")).toHaveCount(0);
      await expect(page.getByRole("button", { name: /Enviar aviso|Reintentar los fallidos/ })).toHaveCount(0);

      // C-SUP12: el borrado de fichas a pedido sigue apagado hasta la vigencia de la v2.
      const erasure = page.getByTestId("legal-erasure");
      await expect(erasure).toHaveAttribute("data-erasure-enabled", "false");
      await expect(erasure).toContainText("Apagado");
      await expect(erasure).not.toContainText("Habilitado");

      // Historial: exactamente las filas de LEGAL_HISTORY (hoy, la inicial sin aviso previo).
      const rows = page.locator("[data-history-version]");
      await expect(rows).toHaveCount(LEGAL_HISTORY.length);
      for (const h of LEGAL_HISTORY) await expect(page.locator(`[data-history-version="${h.version}"]`)).toBeVisible();
      await expect(page.locator(`[data-history-version="${LEGAL_VERSION}"]`)).toContainText("Versión inicial: sin aviso previo");
      await expect(page.locator(`[data-history-version="${NEXT.version}"]`)).toHaveCount(0);

      expect(await robotsMeta(page)).toMatch(/noindex/);
    } finally {
      await ctx.close();
    }
  });

  test("[CF6-LEG-E3] vistas previas: «Borrador · no vigente» y la versión 2, nunca «Versión 1 · vigente», noindex", async ({
    browser,
  }) => {
    const { superadmin } = readPvFixture();
    const { ctx, page } = await pvLoginAs(browser, superadmin, "/plataforma/legales");
    try {
      for (const doc of ["terminos", "privacidad"] as const) {
        await page.goto("/plataforma/legales");
        const label = doc === "terminos" ? "Vista previa de los Términos" : "Vista previa de la Política de privacidad";
        // Por el link de la página (el camino del superadmin), no por URL.
        await page.getByTestId("legal-next").getByRole("link", { name: label }).click();
        await page.waitForURL((u) => u.pathname === `/plataforma/legales/vista-previa/${doc}`);

        const preview = page.getByTestId(`legal-preview-${doc}`);
        await expect(preview).toBeVisible();
        await expect(preview.locator("[data-legal-banner]")).toHaveText(DRAFT_BANNER);
        await expect(preview.locator(`time[datetime="${NEXT.version}"]`).first()).toHaveText(NEXT.label);
        await expect(preview).not.toContainText("Versión 1 · vigente");
        await expect(preview).not.toContainText(LEGAL_VERSION_LABEL);
        await expect(preview.getByRole("heading", { level: 1 })).toHaveCount(1);
        await expect(preview.getByRole("link", { name: "← Volver a Legales" })).toHaveAttribute("href", "/plataforma/legales");
        expect(await robotsMeta(page)).toMatch(/noindex/);
        // Sigue dentro de Plataforma: «Legales» activo.
        await expect(page.getByRole("navigation", { name: "Secciones de Plataforma" }).locator('a[aria-current="page"]')).toHaveText(
          /Legales/
        );
      }
    } finally {
      await ctx.close();
    }
  });

  test("[CF6-LEG-E4] sin superadmin no se entra: el Titular → 404; sin sesión → login", async ({ page, browser }) => {
    // `page` = sesión del Titular del fixture principal (no es superadmin).
    for (const path of ["/plataforma/legales", "/plataforma/legales/vista-previa/terminos", "/plataforma/legales/vista-previa/privacidad"]) {
      const res = await page.goto(path);
      expect(res?.status(), path).toBe(404);
      await expect(page.getByTestId("legal-notice")).toHaveCount(0);
      await expect(page.locator("[data-legal-banner]")).toHaveCount(0);
      await expect(page.locator("body")).not.toContainText(NEXT.label);
    }

    const ctx = await freshContext(browser);
    try {
      const anon = await ctx.newPage();
      await anon.goto("/plataforma/legales");
      await anon.waitForURL((u) => u.pathname === "/login");
      expect(new URL(anon.url()).searchParams.get("next")).toBe("/plataforma/legales");
      await expect(anon.locator("[data-legal-banner]")).toHaveCount(0);
    } finally {
      await ctx.close();
    }
  });

  test("[CF6-LEG-E5] con borrador, la casilla del alta y la incorporación del portal no avisan de la versión nueva", async ({
    browser,
  }) => {
    const pv = readPvFixture();
    let account: LegUser | null = null;
    const ctx = await freshContext(browser);
    try {
      const page = await ctx.newPage();
      // Alta del consultorio.
      await page.goto("/signup");
      await expect(page.getByRole("heading", { name: "Creá tu consultorio" })).toBeVisible();
      await expect(page.getByRole("checkbox", { name: /Acepto los Términos y condiciones y la Política de privacidad/ })).toBeVisible();
      await expect(page.locator("[data-legal-next-notice]")).toHaveCount(0);
      await expect(page.locator("#signup-legal")).not.toHaveAttribute("aria-describedby", /-next/);
      await expect(page.getByText(NEXT_NOTICE_TEXT)).toHaveCount(0);
      await expect(page.locator('a[href="/terminos/proxima"]')).toHaveCount(0);

      // Activación de una invitación (la otra puerta de alta del equipo).
      await page.goto(`/invite/${pv.idle.invite.token}`);
      await expect(page.getByRole("checkbox", { name: /Acepto los Términos y condiciones y la Política de privacidad/ })).toBeVisible();
      await expect(page.locator("[data-legal-next-notice]")).toHaveCount(0);
      await expect(page.getByText(NEXT_NOTICE_TEXT)).toHaveCount(0);
    } finally {
      await ctx.close();
    }

    // Registro del portal: cuenta sin `PatientUserProfile` → la incorporación completa, sin el aviso de C-LEG5.
    const portal = await legPortalContext(browser);
    try {
      account = await withDb((db) => createLegPortalAccount(db, { tag: "alta", terms: "none" }));
      await signInWithPassword(portal.page, account, "/portal");
      await portal.page.waitForURL((u) => u.pathname === "/portal/incorporacion");
      await expect(portal.page.getByRole("heading", { level: 1, name: "Completá tus datos" })).toBeVisible();
      await expect(portal.page.getByRole("checkbox")).toBeVisible();
      await expect(portal.page.getByText(NEXT_NOTICE_TEXT)).toHaveCount(0);
      await expect(portal.page.locator('a[href="/terminos/proxima"]')).toHaveCount(0);
      // Es la incorporación completa, no la re-aceptación.
      await expect(portal.page.getByRole("heading", { name: REACCEPT_TITLE })).toHaveCount(0);
    } finally {
      await portal.ctx.close();
      if (account) await withDb((db) => deleteLegFixtures(db, undefined, [account!]));
    }
  });

  test.describe("gate de re-aceptación del portal", () => {
    let clinic: PpClinic | undefined;
    const accounts: LegUser[] = [];

    test.beforeAll(async () => {
      clinic = await withDb((db) => createLegClinic(db));
    });

    test.afterAll(async () => {
      await withDb((db) => deleteLegFixtures(db, clinic, accounts));
    });

    test("[CF6-LEG-E6] aceptación vieja → re-aceptación; el link a un turno pasa y vuelve; una sola vez", async ({ browser }) => {
      const acc = await withDb((db) => createLegPortalAccount(db, { tag: "gate", terms: "old", clinic }));
      accounts.push(acc);
      const turno = legBookingLink(clinic!, acc.bookingId!);
      const start = Date.now();

      const { ctx, page } = await legPortalContext(browser);
      try {
        // 1) Ingreso al hub: el gate corta antes de cualquier pestaña.
        await signInWithPassword(page, acc, "/portal");
        await page.waitForURL((u) => u.pathname === "/portal/incorporacion");
        await expect(page.getByRole("heading", { level: 1, name: REACCEPT_TITLE })).toBeVisible();
        await expect(page.getByRole("heading", { name: "Completá tus datos" })).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Aceptar y seguir" })).toBeVisible();
        await expect(page.getByRole("button", { name: "Usar otra cuenta" })).toBeVisible();
        await expect(page.getByText(`Ingresaste como ${acc.email}`)).toBeVisible();
        // W2-REV-2: la salida de quien no acepta, fuera del gate (la misma hoja de baja de BC4).
        await expect(page.getByText(DECLINE_TITLE)).toBeVisible();
        // Con `draft`, sin el aviso de la versión nueva junto a la casilla (C-LEG5).
        await expect(page.getByText(NEXT_NOTICE_TEXT)).toHaveCount(0);
        // Los legales que se aceptan son los VIGENTES.
        const box = reacceptBox(page);
        await expect(box).not.toBeChecked();
        const label = page.locator("label", { has: box });
        await expect(label.locator('a[href="/terminos"]')).toHaveAttribute("target", "_blank");
        await expect(label.locator('a[href="/privacidad"]')).toHaveAttribute("target", "_blank");

        // Perfil y Ajustes también quedan detrás del gate.
        await page.goto("/portal/ajustes");
        await page.waitForURL((u) => u.pathname === "/portal/incorporacion");

        // 2) Link directo a un turno (QA LEG): pasa por la pantalla con el turno como destino, con su query.
        await page.goto(turno);
        await page.waitForURL((u) => u.pathname === "/portal/incorporacion");
        expect(new URL(page.url()).searchParams.get("next")).toBe(turno);
        await expect(page.getByRole("heading", { level: 1, name: REACCEPT_TITLE })).toBeVisible();

        // 3) Sin la casilla: el error junto a la casilla y nada escrito.
        await page.getByRole("button", { name: "Aceptar y seguir" }).click();
        await expect(page.getByRole("alert").filter({ hasText: LEGAL_ACCEPT_ERROR })).toBeVisible();
        await expect(reacceptBox(page)).toHaveAttribute("aria-invalid", "true");
        expect(page.url()).toContain("/portal/incorporacion");
        const before = await withDb((db) => readLegState(db, acc.id));
        expect(before.row?.termsVersion).toBe(LEG_OLD_VERSION);
        expect(before.events).toEqual([]);

        // 4) Con la casilla: vuelve AL TURNO (con `?desde=mail`), no al Inicio.
        await reacceptBox(page).check();
        await page.getByRole("button", { name: "Aceptar y seguir" }).click();
        await page.waitForURL((u) => u.pathname === turno.split("?")[0]);
        expect(new URL(page.url()).searchParams.get("desde")).toBe("mail");
        await expect(page.locator("[data-booking-detail]")).toBeVisible();

        const after = await withDb((db) => readLegState(db, acc.id));
        expect(after.row?.termsVersion).toBe(LEGAL_VERSION);
        expect(after.row!.termsAcceptedAt!.getTime()).toBeGreaterThanOrEqual(start - 5_000);
        expect(after.events).toEqual([{ version: LEGAL_VERSION, via: "portal_reaccept" }]);

        // 5) Ya aceptó: ni el hub, ni Ajustes, ni el turno vuelven a pedir.
        for (const path of ["/portal", "/portal/ajustes", turno]) {
          await page.goto(path);
          await expect(page.getByRole("heading", { name: REACCEPT_TITLE })).toHaveCount(0);
          expect(new URL(page.url()).pathname, path).not.toBe("/portal/incorporacion");
        }
        // A mano en la pantalla: con la vigente aceptada, directo al destino.
        await page.goto("/portal/incorporacion");
        await page.waitForURL((u) => u.pathname !== "/portal/incorporacion");
      } finally {
        await ctx.close();
      }

      // 6) Un segundo ingreso (otra sesión, otro dispositivo) tampoco pide nada ni escribe otra aceptación.
      const again = await legPortalContext(browser);
      try {
        await signInWithPassword(again.page, acc, "/portal");
        await expect(again.page.getByRole("heading", { name: REACCEPT_TITLE })).toHaveCount(0);
        expect(new URL(again.page.url()).pathname).toBe("/portal");
        const final = await withDb((db) => readLegState(db, acc.id));
        expect(final.events).toHaveLength(1);
      } finally {
        await again.ctx.close();
      }
    });

    test("[CF6-LEG-E7] un superadmin con aceptación vieja no ve el gate (el portal lo rechaza antes) y no se le escribe nada", async ({
      browser,
    }) => {
      const sa = await withDb((db) => createLegPortalAccount(db, { tag: "sa", terms: "old", superadmin: true, clinic }));
      accounts.push(sa);
      const turno = legBookingLink(clinic!, sa.bookingId!);
      const { ctx, page } = await legPortalContext(browser);
      try {
        await signInWithPassword(page, sa, "/portal");
        expect(new URL(page.url()).pathname).toBe("/portal");
        await expect(page.getByRole("heading", { name: "Esta cuenta no puede usar el portal de pacientes" })).toBeVisible();
        await expect(page.getByRole("heading", { name: REACCEPT_TITLE })).toHaveCount(0);

        // Ni a mano ni por el link de un turno de su ficha vinculada.
        await page.goto("/portal/incorporacion");
        expect(new URL(page.url()).pathname).toBe("/portal/incorporacion");
        await expect(page.getByRole("heading", { name: "Esta cuenta no puede usar el portal de pacientes" })).toBeVisible();
        await expect(page.getByRole("button", { name: "Aceptar y seguir" })).toHaveCount(0);
        await page.goto(turno);
        await expect(page.getByRole("heading", { name: REACCEPT_TITLE })).toHaveCount(0);
        expect(new URL(page.url()).pathname).not.toBe("/portal/incorporacion");
        await expect(page.locator("[data-booking-detail]")).toHaveCount(0);

        // Plataforma no tiene gate legal: el superadmin entra a Legales igual.
        const res = await page.goto("/plataforma/legales");
        expect(res?.status()).toBe(200);
        await expect(page.getByTestId("legal-notice")).toBeVisible();

        const st = await withDb((db) => readLegState(db, sa.id));
        expect(st.row?.termsVersion).toBe(LEG_OLD_VERSION);
        expect(st.events).toEqual([]);
      } finally {
        await ctx.close();
      }
    });

    test("[CF6-LEG-E8] @390 la re-aceptación a 390: sin scroll horizontal, casilla y botón táctiles", async ({ browser }) => {
      const acc = await withDb((db) => createLegPortalAccount(db, { tag: "m390", terms: "old", clinic }));
      accounts.push(acc);
      const { ctx, page } = await legPortalContext(browser, 390);
      try {
        await signInWithPassword(page, acc, "/portal");
        await page.waitForURL((u) => u.pathname === "/portal/incorporacion");
        await expect(page.getByRole("heading", { level: 1, name: REACCEPT_TITLE })).toBeVisible();
        await expectNoHorizontalScroll(page);

        const label = page.locator("label", { has: reacceptBox(page) });
        const btn = page.getByRole("button", { name: "Aceptar y seguir" });
        await btn.scrollIntoViewIfNeeded();
        const lb = await label.boundingBox();
        const bb = await btn.boundingBox();
        expect(lb!.height).toBeGreaterThanOrEqual(44);
        expect(bb!.height).toBeGreaterThanOrEqual(44);
        expect(bb!.x).toBeGreaterThanOrEqual(0);
        expect(bb!.x + bb!.width).toBeLessThanOrEqual(390);
        await expect(page.getByText(DECLINE_TITLE)).toBeVisible();

        // Tocar la etiqueta (no el cuadrito) tilda: el área táctil es la fila entera.
        await label.locator("span").first().tap({ position: { x: 4, y: 4 } });
        await expect(reacceptBox(page)).toBeChecked();
        await btn.tap();
        await page.waitForURL((u) => u.pathname === "/portal");
        await expectNoHorizontalScroll(page);
        const st = await withDb((db) => readLegState(db, acc.id));
        expect(st.row?.termsVersion).toBe(LEGAL_VERSION);
        expect(st.events).toEqual([{ version: LEGAL_VERSION, via: "portal_reaccept" }]);
      } finally {
        await ctx.close();
      }
    });
  });
});
