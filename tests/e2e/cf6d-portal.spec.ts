import { expect, test, type Page } from "@playwright/test";
import { ownerClient, uniqueSuffix } from "../helpers/tenant-factory";
import { LEGAL_VERSION } from "../../lib/legal";
import { cleanupPp, createPpClinic, type PpClinic } from "./support/pp-e2e-a";
import {
  cf6dInviteToken,
  cf6dPortalContext,
  cf6dPortalLogin,
  cf6dSentinel,
  countActions,
  createCf6dPortalUser,
  expectNoHorizontalScroll,
  type AlertReport,
} from "./support/cf6d";

/**
 * CF6d · QF-E2E-A (W4) · `[CF6D-E2E3]` / `[CF6D-E2E4]`: el alta del portal (C-QF-PORT, §37.1 ítems 6a y 6b; §37.7 QA 7)
 * contra `next build && next start` + el Docker local y el GoTrue falso (modo link: se entra con contraseña).
 *
 *   ficha cargada por el consultorio (nombre, apellido, DNI, celular) + invitación (`/portal/vincular` → «Aceptar
 *   invitación») → `/portal/incorporacion` con los cuatro datos PRECARGADOS y editables → «Crear mi cuenta» → bienvenida
 *   SIN ningún `role="alert"` entre el clic y la bienvenida (el «error de 1 segundo»: la action que redirige resolvía
 *   `undefined` y el form leía `r.ok`).
 *
 * Además: una cuenta del MISMO email que una ficha pero SIN vínculo no ve los datos de la ficha (solo el nombre de
 * Google); y la re-aceptación de legales (`LegalUpdateForm`, cuenta con otra `termsVersion`) tampoco muestra alerta.
 * La «Nota del consultorio» de la ficha vinculada no aparece en ninguna pantalla del alta ni del portal.
 *
 * `[CF6D-E2E4]` es el mismo flujo a 390 (proyecto `mobile-390`, tag `@390`). Cada test arma y borra lo suyo
 * (consultorio de la factory + cuentas por email): nunca seeds.
 */

const VIEWPORTS = [
  { id: "CF6D-E2E3", tag: "", vp: { width: 1366, height: 768 } },
  { id: "CF6D-E2E4", tag: " @390", vp: { width: 390, height: 844 } },
] as const;

/** Lo que el vigía vio entre `arm()` y `disarm()`, legible en el mensaje de un fallo. */
const show = (r: AlertReport[]) => r.map((x) => `${x.path}: «${x.text}»`);

/**
 * Los `role="alert"` con texto de la página, sin el anunciador de rutas de Next (`#__next-route-announcer__`, adentro de
 * un shadow root: `getByRole` lo atraviesa y lo cuenta siempre; el vigía, que mira el documento, no lo ve).
 */
const visibleAlerts = (page: Page) => page.locator('[role="alert"]:not(#__next-route-announcer__)').filter({ hasText: /\S/ });

/**
 * Control positivo del vigía (anti-verde-falso): enviar SIN la casilla tiene que pintar el `role="alert"` de la casilla y
 * el vigía tiene que verlo. Si no lo ve, «ningún alert» después no probaría nada. Después se limpia lo visto.
 */
async function proveWatchSeesAlerts(page: Page, watch: Awaited<ReturnType<typeof cf6dPortalContext>>["watch"], button: string): Promise<void> {
  watch.reset();
  watch.arm();
  await page.getByRole("button", { name: button }).click();
  await expect
    .poll(() => watch.alerts().some((a) => a.text.includes("aceptá los Términos")), { timeout: 10_000, message: "el vigía ve el aviso de la casilla" })
    .toBe(true);
  watch.disarm();
  watch.reset();
}

/**
 * Clic en el botón de enviar + un segundo clic «nervioso» (el `click()` del DOM no espera a que el botón se habilite, a
 * diferencia del de Playwright) → espera la ruta de destino → deja pasar 400 ms más (lo que llegue tarde también cuenta).
 */
async function submitWatched(
  page: Page,
  watch: Awaited<ReturnType<typeof cf6dPortalContext>>["watch"],
  button: string,
  dest: (url: URL) => boolean
): Promise<void> {
  const btn = page.getByRole("button", { name: button });
  await expect(btn).toBeVisible();
  watch.arm();
  await btn.click();
  await page
    .evaluate((name) => {
      const b = [...document.querySelectorAll<HTMLButtonElement>('button[type="submit"]')].find((x) => (x.textContent ?? "").includes(name) || x.textContent?.includes("Guardando…"));
      b?.click();
    }, button)
    .catch(() => {
      /* ya navegó: el documento cambió; el segundo clic no llegó a salir y no hay nada que contar */
    });
  await page.waitForURL(dest, { timeout: 30_000 });
  await page.waitForTimeout(400);
  watch.disarm();
}

for (const v of VIEWPORTS) {
  test(`[${v.id}] alta del portal de una ficha cargada e invitada: datos precargados y editables, confirmar sin ningún error intermedio; sin vínculo no precarga; la re-aceptación tampoco${v.tag}`, async ({ browser }) => {
    test.setTimeout(180_000);
    const db = ownerClient();
    let clinic: PpClinic | undefined;
    const sfx = uniqueSuffix().replace(/[^a-z0-9]/gi, "");
    const email = `cf6d-port-${sfx}@test.local`.toLowerCase();
    const emailNoLink = `cf6d-port-nolink-${sfx}@test.local`.toLowerCase();
    const emailOld = `cf6d-port-old-${sfx}@test.local`.toLowerCase();
    const note = cf6dSentinel("PORTAL");
    try {
      clinic = await createPpClinic(db, `Consultorio Cfseisd ${v.id}`);
      const slug = (await db.tenant.findUniqueOrThrow({ where: { id: clinic.tenantId }, select: { slug: true } })).slug;
      // La ficha la cargó el consultorio: nombre, apellido, DNI y celular. La «Nota del consultorio» va directo a la base
      // (con su sello: CHECK de M40) para buscarla después en el portal: el paciente no la ve nunca (C-QF-NOTE2).
      const patient = await db.patient.create({
        data: {
          tenantId: clinic.tenantId,
          firstName: "Lucía",
          lastName: "Cfseisd Precarga",
          documentId: "34567890",
          phone: "+5491150234417",
          email,
          assignedPractitionerId: clinic.practitionerId,
          officeNote: note,
          officeNoteUpdatedAt: new Date(),
          officeNoteUpdatedByUserId: clinic.userId,
        },
        select: { id: true },
      });
      // Otra ficha con el email de OTRA cuenta, sin vínculo: esa cuenta no tiene que ver sus datos (C-QF-PORT: nunca por email).
      await db.patient.create({
        data: {
          tenantId: clinic.tenantId,
          firstName: "Gonzalo",
          lastName: "Cfseisd Fichado",
          documentId: "30111222",
          phone: "+5491160001111",
          email: emailNoLink,
          assignedPractitionerId: clinic.practitionerId,
        },
      });
      const user = await createCf6dPortalUser(db, { email, fullName: "Lu Google", terms: "none" });
      const noLink = await createCf6dPortalUser(db, { email: emailNoLink, fullName: "Gonzalo Googleado", terms: "none" });
      const old = await createCf6dPortalUser(db, { email: emailOld, fullName: "Olga Vieja", terms: "outdated", firstName: "Olga", lastName: "Vieja" });

      // ── 1 · invitación → «Aceptar invitación» → incorporación precargada ─────────────────────────────────────────
      const s = await cf6dPortalContext(browser, v.vp);
      try {
        await cf6dPortalLogin(s.page, user);
        // Cuenta nueva sin incorporar: el hub la manda a la incorporación (todavía sin vínculo: sin precarga de la ficha).
        await s.page.waitForURL(/\/portal\/incorporacion/);
        await s.page.goto(`/portal/vincular?t=${cf6dInviteToken({ patientId: patient.id, tenantId: clinic.tenantId, email })}`);
        await s.page.getByRole("button", { name: "Aceptar invitación" }).click();
        // El POST vincula y va al consultorio, cuyo layout la manda a completar los datos con el `next` del consultorio.
        await s.page.waitForURL(/\/portal\/incorporacion/, { timeout: 20_000 });
        expect((await db.patient.findUniqueOrThrow({ where: { id: patient.id }, select: { userId: true } })).userId, "la ficha quedó vinculada").toBe(user.id);
        await expect(s.page.getByRole("heading", { name: "Completá tus datos" })).toBeVisible();

        const first = s.page.locator("#ob-firstName");
        const last = s.page.locator("#ob-lastName");
        const dni = s.page.locator("#ob-documentId");
        const phone = s.page.locator("#ob-phone");
        await expect(first).toHaveValue("Lucía");
        await expect(last).toHaveValue("Cfseisd Precarga");
        await expect(dni).toHaveValue("34567890");
        await expect(phone).toHaveValue("11 5023-4417");
        for (const f of [first, last, dni, phone]) await expect(f).toBeEditable();
        // Editable de verdad: se cambia el apellido y vuelve (lo que se guarda es lo del form, no la ficha).
        await last.fill("Cfseisd Precarga Editada");
        await expect(last).toHaveValue("Cfseisd Precarga Editada");
        await last.fill("Cfseisd Precarga");
        expect(await s.page.content(), "la nota del consultorio no llega a la incorporación").not.toContain(note);
        if (v.vp.width < 640) await expectNoHorizontalScroll(s.page, "incorporación a 390");

        // ── 2 · confirmar: ningún role="alert" entre el clic y la bienvenida; un solo POST ─────────────────────────
        await proveWatchSeesAlerts(s.page, s.watch, "Crear mi cuenta");
        await s.page.getByRole("checkbox").check();
        // Marcar la casilla saca el aviso del control positivo: si quedara, el envío real lo contaría.
        await expect(visibleAlerts(s.page)).toHaveCount(0);
        const posts = countActions(s.page, "/portal/incorporacion");
        await submitWatched(s.page, s.watch, "Crear mi cuenta", (u) => u.pathname.startsWith("/portal/bienvenida"));
        posts.stop();
        expect(show(s.watch.alerts()), "[QF-PORT] ningún role=alert entre «Crear mi cuenta» y la bienvenida").toEqual([]);
        expect(posts.count(), `un solo envío de la incorporación (${posts.paths().join(", ")})`).toBe(1);
        // Mientras navega: «Guardando…» siempre con aria-disabled (si se vio; el viaje puede ser más rápido que un barrido).
        for (const b of s.watch.busy()) expect(b.ariaDisabled, "«Guardando…» con aria-disabled").toBe("true");
        console.log(`[cf6d] incorporación: ${s.watch.busy().length} barridos con «Guardando…» (todos con aria-disabled)`);
        await expect(s.page.getByRole("heading", { name: /¡Listo, Lucía!/ })).toBeVisible();

        const acc = await db.patientUserProfile.findUniqueOrThrow({
          where: { userId: user.id },
          select: { firstName: true, lastName: true, documentId: true, phone: true, termsVersion: true },
        });
        expect(acc).toMatchObject({ firstName: "Lucía", lastName: "Cfseisd Precarga", documentId: "34567890", termsVersion: LEGAL_VERSION });
        expect(acc.phone, "celular guardado").toBeTruthy();

        // ── 3 · el portal nunca muestra la nota del consultorio ────────────────────────────────────────────────────
        for (const path of ["/portal/bienvenida", `/portal/c/${slug}`, `/portal/c/${slug}/perfil`, "/portal/perfil/datos"]) {
          if (path !== "/portal/bienvenida") await s.page.goto(path);
          await s.page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {});
          expect(await s.page.content(), `la nota del consultorio en ${path}`).not.toContain(note);
        }
        if (v.vp.width < 640) await expectNoHorizontalScroll(s.page, "perfil del portal a 390");
      } finally {
        await s.ctx.close();
      }

      // ── 4 · misma ficha por email, SIN vínculo: solo el nombre de Google, DNI y celular vacíos ───────────────────
      const n = await cf6dPortalContext(browser, v.vp);
      try {
        await cf6dPortalLogin(n.page, noLink);
        await n.page.waitForURL(/\/portal\/incorporacion/);
        await expect(n.page.getByRole("heading", { name: "Completá tus datos" })).toBeVisible();
        await expect(n.page.locator("#ob-firstName")).toHaveValue("Gonzalo");
        await expect(n.page.locator("#ob-lastName")).toHaveValue("Googleado");
        await expect(n.page.locator("#ob-documentId")).toHaveValue("");
        await expect(n.page.locator("#ob-phone")).toHaveValue("");
      } finally {
        await n.ctx.close();
      }

      // ── 5 · re-aceptación de legales (otra versión aceptada): tampoco ningún role="alert" ───────────────────────
      const o = await cf6dPortalContext(browser, v.vp);
      try {
        await cf6dPortalLogin(o.page, old);
        await o.page.waitForURL(/\/portal\/incorporacion/);
        await expect(o.page.getByRole("heading", { name: "Actualizamos los Términos y la Política de privacidad" })).toBeVisible();
        await proveWatchSeesAlerts(o.page, o.watch, "Aceptar y seguir");
        await o.page.getByRole("checkbox").first().check();
        await expect(visibleAlerts(o.page)).toHaveCount(0);
        const posts = countActions(o.page, "/portal/incorporacion");
        await submitWatched(o.page, o.watch, "Aceptar y seguir", (u) => !u.pathname.startsWith("/portal/incorporacion"));
        posts.stop();
        expect(show(o.watch.alerts()), "[QF-PORT] ningún role=alert entre «Aceptar y seguir» y el destino").toEqual([]);
        expect(posts.count(), "un solo envío de la re-aceptación").toBe(1);
        for (const b of o.watch.busy()) expect(b.ariaDisabled, "«Guardando…» con aria-disabled").toBe("true");
        expect(new URL(o.page.url()).pathname.startsWith("/portal")).toBe(true);
        const row = await db.patientUserProfile.findUniqueOrThrow({ where: { userId: old.id }, select: { termsVersion: true } });
        expect(row.termsVersion).toBe(LEGAL_VERSION);
      } finally {
        await o.ctx.close();
      }
    } finally {
      await cleanupPp(db, [clinic], [email, emailNoLink, emailOld]);
      await db.$disconnect();
    }
  });
}
