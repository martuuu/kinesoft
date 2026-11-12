import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import { ownerClient, uniqueSuffix } from "../helpers/tenant-factory";
import { E2E_BASE_URL, E2E_STATE_DIR } from "./support/e2e-constants.mjs";
import { blockExternal } from "./support/plans";
import {
  addPortalPatientWithBooking,
  cleanupPp,
  completeOnboarding,
  createPortalPasswordUser,
  createPpClinic,
  expectNoHorizontalScroll,
  portalContext,
  ppOwnIp,
  signInWithCode,
  signInWithPassword,
  weekdaysFrom,
  type PpClinic,
} from "./support/pp-e2e-a";

/**
 * PP-W5 · E2E-a (plan §33 §5.5 fila W5; brief `wip-20/brief-pp-w5.md`) · el paciente de punta a punta del lado de la
 * identidad y la navegación: código leído del GoTrue falso → incorporación → bienvenida → hub → consultorio, a 360 y 390
 * (+ 1024, el riel), cambio de consultorio, vuelta a Documentos desde el mail sin sesión, e instalación (H-HUB-5).
 *
 * Cómo se corre (H-AUTH-4 / fila 156 de `pp-hallazgos.md`): el ingreso por código necesita el server en modo `otp` y en
 * Node ≥ 22 (supabase-js tira al crear el cliente del canje en Node 20, H-OTPP-2), pero Playwright 1.x no carga
 * `playwright.config.ts` en Node 22 («import.meta outside a module»). Por eso: Playwright en Node 20 y el server (que
 * `start-server.mjs` arranca con `npx` del PATH) en Node 22, primero en el PATH:
 *
 *   PATH=<node22>/bin:$PATH E2E_PORTAL_AUTH_MODE=otp \
 *     node_modules/.bin/dotenv -e .env.local -- <node20>/bin/node node_modules/playwright/cli.js test pp-e2e-a
 *
 * Sin `E2E_PORTAL_AUTH_MODE=otp` (la suite de siempre, en `link`) los tests del código se saltean y corre solo el de la
 * instalación, que entra con contraseña. Con el lock `/tmp/kinesoft-e2e.lock` (brief W5).
 *
 * Datos: consultorios propios de la factory (nunca seeds) y fichas con emails nuevos `pp-e2e-a-…@test.local`; la cuenta
 * la crea el código en el GoTrue falso (vive en su memoria). `afterAll` borra consultorios, fichas, turnos y cuentas.
 */
const OTP = process.env.E2E_PORTAL_AUTH_MODE === "otp";
const SHOTS = process.env.PP_E2E_A_SHOTS ?? "";

test.use({ storageState: { cookies: [], origins: [] } });

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
}

const manifestHref = (page: Page) => page.locator('link[rel="manifest"]').getAttribute("href");

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Ingreso con código y dos consultorios
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
test.describe("PP-E2E-A · código → incorporación → hub → consultorio (dos consultorios)", () => {
  test.skip(!OTP, "Solo con E2E_PORTAL_AUTH_MODE=otp y el server en Node ≥ 22 (ver la cabecera).");
  // Serial solo acá: A2/A3 usan la cuenta y la sesión que deja A1. La instalación (abajo) no depende de esto.
  test.describe.configure({ mode: "serial" });

  let db: PrismaClient;
  let norte: PpClinic;
  let sur: PpClinic;
  const run = uniqueSuffix().toLowerCase();
  /** Paciente con ficha en los DOS consultorios (mismo email): el ingreso por el hub vincula las dos. */
  const email = `pp-e2e-a-${run}@test.local`;
  /** Paciente con ficha solo en Norte: entra desde el link de Documentos sin sesión. */
  const emailDocs = `pp-e2e-a-docs-${run}@test.local`;
  const session = resolve(E2E_STATE_DIR, `pp-e2e-a-session-${run}.json`);

  test.beforeAll(async () => {
    db = ownerClient();
    norte = await createPpClinic(db, "Kine Norte E2E-a");
    sur = await createPpClinic(db, "Osteo Sur E2E-a");
    const [d1, d2] = weekdaysFrom(3, 2);
    await addPortalPatientWithBooking(db, norte, { firstName: "Lucía", lastName: "Gómez", email, day: d1!, hour: 10 });
    await addPortalPatientWithBooking(db, sur, { firstName: "Lucía", lastName: "Gómez", email, day: d2!, hour: 16 });
    await addPortalPatientWithBooking(db, norte, { firstName: "Marta", lastName: "Ríos", email: emailDocs, day: d2!, hour: 11 });
  });

  test.afterAll(async () => {
    rmSync(session, { force: true });
    if (db) {
      await cleanupPp(db, [norte, sur], [email, emailDocs]);
      await db.$disconnect();
    }
  });

  test("[PP-E2E-A1] código del mail → incorporación → bienvenida con los dos consultorios → hub (390)", async ({ browser }) => {
    const { ctx, page } = await portalContext(browser, { width: 390, height: 844 });
    try {
      await page.goto("/portal");
      await expect(page.getByRole("heading", { level: 1, name: "Tus turnos y tu tratamiento, en un solo lugar" })).toBeVisible();
      await shot(page, "a1-390-ingreso");
      await signInWithCode(page, email);

      // Cuenta nueva: el hub la manda a la incorporación (H-HUB-3); de ahí a la bienvenida.
      await page.waitForURL(/\/portal\/incorporacion/);
      await shot(page, "a1-390-incorporacion");
      await completeOnboarding(page, { firstName: "Lucía", lastName: "Gómez", dni: "30.123.456", phone: "11 5023-4417" });
      await expect(page.getByRole("heading", { name: "¡Listo, Lucía!" })).toBeVisible();
      await expect(page.getByText("Encontramos tus turnos en estos consultorios. Desde ahora los ves todos acá.")).toBeVisible();
      for (const c of [norte, sur]) {
        await expect(page.getByRole("link", { name: new RegExp(c.name) })).toHaveAttribute("href", `/portal/c/${c.slug}`);
      }
      await expectNoHorizontalScroll(page);
      await shot(page, "a1-390-bienvenida");

      // Efecto en la base: las DOS fichas quedaron vinculadas a la MISMA cuenta, con los Términos del portal.
      const linked = await db.patient.findMany({ where: { email }, select: { userId: true, tenantId: true } });
      expect(linked).toHaveLength(2);
      expect(new Set(linked.map((p) => p.userId)).size).toBe(1);
      expect(linked[0]!.userId).toBeTruthy();
      const profile = await db.patientUserProfile.findUnique({
        where: { userId: linked[0]!.userId! },
        select: { documentId: true, termsAcceptedAt: true },
      });
      expect(profile?.documentId).toBe("30123456");
      expect(profile?.termsAcceptedAt).toBeTruthy();

      await page.getByRole("link", { name: "Ir a mis turnos" }).click();
      await page.waitForURL((u) => u.pathname === "/portal");
      // El nombre del saludo del hub: ver [PP-E2E-A1b] (W5-EA-1).
      await expect(page.getByRole("heading", { level: 1, name: /^Hola/ })).toBeVisible();
      await expect(page.locator("a[data-hub-booking]")).toHaveCount(2);
      await ctx.storageState({ path: session });
    } finally {
      await ctx.close();
    }
  });

  // W5-EA-1 (resuelto por el integrador de W5): el hub saludaba con `UserProfile.fullName` (el `full_name` de GoTrue:
  // vacío en una cuenta creada por código, el de Google si entró con Google) y no con el nombre que el paciente acaba de
  // cargar en la incorporación (`PatientUserProfile.firstName`), que es lo que usa la bienvenida: «¡Listo, Lucía!» y
  // un segundo después «Hola» a secas (en el E2E, «Hola, E2E», el `full_name` del GoTrue falso). Unit: [PP-UI-HUB10].
  test("[PP-E2E-A1b] el hub saluda con el nombre de la incorporación (W5-EA-1)", async ({ browser }) => {
    const { ctx, page } = await portalContext(browser, { width: 390, height: 844, storageState: session });
    try {
      await page.goto("/portal");
      await expect(page.getByRole("heading", { level: 1, name: "Hola, Lucía" })).toBeVisible();
    } finally {
      await ctx.close();
    }
  });

  for (const [w, h] of [
    [360, 740],
    [390, 844],
    [1024, 768],
  ] as const) {
    test(`[PP-E2E-A2] hub → consultorio → cambio de consultorio a ${w}`, async ({ browser }) => {
      const { ctx, page } = await portalContext(browser, { width: w, height: h, storageState: session });
      try {
        // ── Hub: Inicio con los turnos de los dos, manifest del HUB (2+ consultorios = una sola instalación, D-PP-16).
        await page.goto("/portal");
        await expect(page.getByRole("heading", { level: 1, name: /^Hola/ })).toBeVisible();
        await expect(page.locator("a[data-hub-booking]")).toHaveCount(2);
        await expect(page.locator('link[rel="manifest"]')).toHaveCount(1);
        expect(await manifestHref(page)).toBe("/portal/manifest.webmanifest");
        await expectNoHorizontalScroll(page);
        await shot(page, `a2-${w}-hub-inicio`);

        // ── Consultorios → Entrar a Norte.
        const hubNav = page.getByRole("navigation", { name: "Secciones del portal" });
        await hubNav.getByRole("link", { name: "Consultorios", exact: true }).click();
        await page.waitForURL(/\/portal\/consultorios$/);
        await expect(page.locator("[data-hub-clinic]")).toHaveCount(2);
        await expectNoHorizontalScroll(page);
        await shot(page, `a2-${w}-hub-consultorios`);
        await page.locator(`[data-hub-clinic="${norte.slug}"]`).getByRole("link", { name: "Entrar" }).click();
        await page.waitForURL((u) => u.pathname === `/portal/c/${norte.slug}`);

        // ── Consultorio Norte: su marca, su barra, el manifest del hub (2+ consultorios).
        await expect(page.getByRole("heading", { name: "Hola, Lucía" })).toBeVisible();
        await expect(page.getByText("Tu próximo turno")).toBeVisible();
        const clinicNav = page.getByRole("navigation", { name: `Secciones de ${norte.name}` });
        await expect(clinicNav.getByRole("link", { name: "Turnos" })).toBeVisible();
        expect(await manifestHref(page)).toBe("/portal/manifest.webmanifest");
        // La marca de la plataforma no aparece dentro del consultorio (§5.1).
        // Arriba en mobile; en el riel (≥ 900) la marca va al tope de la barra y el header la oculta.
        await expect(w >= 900 ? clinicNav.getByText(norte.name, { exact: true }).first() : page.getByRole("banner").getByText(norte.name).first()).toBeVisible();
        await expectNoHorizontalScroll(page);
        await shot(page, `a2-${w}-norte-inicio`);

        // ── Cambio de consultorio: arriba (mobile) o al pie del riel (escritorio, container ≥ 900).
        const opener =
          w >= 900
            ? clinicNav.getByRole("button", { name: "Cambiar de consultorio" })
            : page.getByRole("button", { name: `${norte.name} · Cambiar de consultorio` });
        await expect(opener).toBeVisible();
        if (w >= 900) {
          // El riel: la barra es vertical a la izquierda, con la marca arriba.
          const box = await clinicNav.boundingBox();
          expect(box).not.toBeNull();
          expect(box!.x).toBeLessThan(10);
          expect(box!.height).toBeGreaterThan(h * 0.8);
        }
        await opener.click();
        const sheet = page.getByRole("dialog", { name: "Tus consultorios" });
        await expect(sheet).toBeVisible();
        await expect(sheet.locator('[aria-current="page"]')).toContainText(norte.name);
        await expect(sheet.locator('[aria-current="page"]')).toContainText("Estás acá");
        await expect(sheet.getByRole("link", { name: "Ver todos mis turnos" })).toHaveAttribute("href", "/portal");
        await shot(page, `a2-${w}-cambiar`);
        await sheet.getByRole("link", { name: new RegExp(sur.name) }).click();
        await page.waitForURL((u) => u.pathname === `/portal/c/${sur.slug}`);

        // ── Consultorio Sur: otra marca, la hoja se cerró, el turno es el de Sur.
        await expect(page.getByRole("navigation", { name: `Secciones de ${sur.name}` })).toBeVisible();
        await expect(page.getByRole("dialog", { name: "Tus consultorios" })).toHaveCount(0);
        await expect(page.getByText("Tu próximo turno")).toBeVisible();
        // La marca de arriba ya es la de Sur (la hoja cerrada no cuenta: un `<dialog>` cerrado no está en el árbol).
        if (w < 900) await expect(page.getByRole("button", { name: `${sur.name} · Cambiar de consultorio` })).toBeVisible();
        await expect(page.getByRole("button", { name: `${norte.name} · Cambiar de consultorio` })).toHaveCount(0);
        await expectNoHorizontalScroll(page);
        await shot(page, `a2-${w}-sur-inicio`);
      } finally {
        await ctx.close();
      }
    });
  }

  test("[PP-E2E-A3] mail «Tenés un documento nuevo» sin sesión → código → incorporación → vuelve a Documentos (390)", async ({ browser }) => {
    const { ctx, page } = await portalContext(browser, { width: 390, height: 844 });
    try {
      // Sin sesión: layout y page redirigen al ingreso con la sección (UI-TRT #2, gane quien gane).
      await page.goto(`/portal/c/${norte.slug}/documentos`);
      await page.waitForURL((u) => u.pathname === "/portal" && u.searchParams.get("c") === norte.slug);
      expect(new URL(page.url()).searchParams.get("n")).toBe("documentos");
      await signInWithCode(page, emailDocs);

      // Cuenta nueva: incorporación con el destino guardado (W4R-2), bienvenida y «Ir a mis turnos» → Documentos.
      await page.waitForURL(/\/portal\/incorporacion/);
      await completeOnboarding(page, { firstName: "Marta", lastName: "Ríos", dni: "28.765.432", phone: "11 4455-6677" });
      await expect(page.getByRole("heading", { name: "¡Listo, Marta!" })).toBeVisible();
      await expect(page.getByText("Encontramos tus turnos en este consultorio. Desde ahora los ves acá.")).toBeVisible();
      await page.getByRole("link", { name: "Ir a mis turnos" }).click();
      await page.waitForURL((u) => u.pathname === `/portal/c/${norte.slug}/documentos`);
      await expect(page.getByRole("navigation", { name: `Secciones de ${norte.name}` })).toBeVisible();

      // Solo Norte quedó vinculado (la ficha de Sur es de otro email): el link de ingreso desde un consultorio vincula
      // ese consultorio.
      const linked = await db.patient.findMany({ where: { email: emailDocs }, select: { userId: true } });
      expect(linked).toHaveLength(1);
      expect(linked[0]!.userId).toBeTruthy();
      await shot(page, "a3-390-documentos");
    } finally {
      await ctx.close();
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Instalación (H-HUB-5 / H-PWA-6): Chrome acepta el manifest que enlaza cada pantalla
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
test.describe("PP-E2E-A · instalar la app del consultorio (H-HUB-5)", () => {
  let db: PrismaClient;
  let clinic: PpClinic;
  let user: { id: string; email: string; password: string; fullName: string };

  test.beforeAll(async () => {
    db = ownerClient();
    clinic = await createPpClinic(db, "Kine Instalar E2E-a");
    user = await createPortalPasswordUser(db, "Inés");
    const [d1] = weekdaysFrom(3, 1);
    await addPortalPatientWithBooking(db, clinic, { firstName: "Inés", lastName: "Portal", email: user.email, day: d1!, hour: 9, userId: user.id });
  });

  test.afterAll(async () => {
    if (db) {
      await cleanupPp(db, [clinic], user ? [user.email] : []);
      await db.$disconnect();
    }
  });

  /**
   * Lo que dice Chrome de la pantalla abierta: errores de instalación y la URL del manifest que leyó. Contexto
   * PERSISTENTE (H-PWA-6): el chequeo de instalabilidad mira el service worker registrado, y en un contexto efímero
   * de Playwright el registro no siempre llega a activarse antes de la consulta.
   */
  async function installability(page: Page): Promise<{ errors: string[]; manifestUrl: string }> {
    // El SW lo registra `SwRegister` en el cliente (solo con sesión): se espera a que esté activo.
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    const cdp = await page.context().newCDPSession(page);
    const errs = (await cdp.send("Page.getInstallabilityErrors")) as { installabilityErrors: Array<{ errorId: string }> };
    const man = (await cdp.send("Page.getAppManifest")) as { url: string };
    await cdp.detach();
    return { errors: errs.installabilityErrors.map((e) => e.errorId), manifestUrl: man.url };
  }

  test("[PP-E2E-A4] un consultorio: /portal y /portal/c/<slug> enlazan el manifest del consultorio y Chrome lo acepta", async () => {
    const dir = join(tmpdir(), `pp-e2e-a-pwa-${process.pid}-${Date.now()}`);
    let ctx: BrowserContext | null = null;
    try {
      ctx = await chromium.launchPersistentContext(dir, {
        baseURL: E2E_BASE_URL,
        locale: "es-AR",
        timezoneId: "America/Argentina/Buenos_Aires",
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        extraHTTPHeaders: { "x-forwarded-for": ppOwnIp() },
      });
      await blockExternal(ctx);
      const page = ctx.pages()[0] ?? (await ctx.newPage());
      await signInWithPassword(page, user);
      const clinicManifest = `/portal/c/${clinic.slug}/manifest.webmanifest`;

      // Consultorio: el manifest es el suyo y está en su scope.
      await page.goto(`/portal/c/${clinic.slug}`);
      await expect(page.getByRole("heading", { name: "Hola, Inés" })).toBeVisible();
      expect(await manifestHref(page)).toBe(clinicManifest);
      const inClinic = await installability(page);
      expect(inClinic.manifestUrl).toBe(`${E2E_BASE_URL}${clinicManifest}`);
      expect(inClinic.errors).toEqual([]);

      // Hub con UN consultorio (D-PP-16): enlaza el manifest DEL CONSULTORIO aunque `/portal` quede fuera de su scope
      // (`/portal/c/<slug>`). Lo que H-HUB-5 pedía verificar: que Chrome lo acepte igual desde acá.
      await page.goto("/portal");
      await expect(page.getByRole("heading", { level: 1, name: "Hola, Inés" })).toBeVisible();
      expect(await manifestHref(page)).toBe(clinicManifest);
      const inHub = await installability(page);
      expect(inHub.manifestUrl).toBe(`${E2E_BASE_URL}${clinicManifest}`);
      expect(inHub.errors).toEqual([]);
    } finally {
      await ctx?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
