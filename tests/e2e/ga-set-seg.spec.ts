import { expect, test, type Page } from "@playwright/test";
import { ACCOUNT_COPY, LOGIN_REASON_COPY } from "../../lib/account-security-types";
import { ownerClient } from "../helpers/tenant-factory";
import { expectActiveConfigTab, gotoConfigTab } from "./support/config-nav";
import {
  createGaSetTenant,
  deleteGaSetTenant,
  emailChangeLinkFromBook,
  gaSetLogin,
  securityEventsOf,
  sessionsValidAfterOf,
  uniqueEmail,
  type GaSetTenant,
} from "./support/ga-set";
import { enableRecoveryOnlyTwoFactorFor, HCR_RECOVERY_CODES, passTwoFactorWithRecovery } from "./support/hcr";
import { freshContext, submitLogin } from "./support/pv";

/**
 * GA SET-3 · `[GA-SET-E2E-5..7]` y lo de C-SET14/15/17/19/22 (diseño §4, §7.3, enmienda de Martin del 21-nov): la
 * pestaña Seguridad con el GoTrue falso y cuentas descartables del fixture.
 *
 * Enmienda del 21-nov: el corte de las OTRAS sesiones es INSTANTÁNEO (`UserProfile.sessionsValidAfter`, M42b): el
 * próximo pedido de la otra sesión ya no entra; la actual sigue viva (se renueva después de estampar).
 */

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

async function openSeguridad(page: Page, hash?: string): Promise<void> {
  await gotoConfigTab(page, "seguridad", hash);
  await expect(page.locator('[data-security-panel="ready"]')).toBeVisible({ timeout: 20_000 });
}

/** La otra sesión, en su próximo pedido, ya no entra: termina en /login (con el aviso de sesión cerrada). */
async function expectCut(page: Page): Promise<void> {
  await page.goto("/dashboard");
  await page.waitForURL((u) => u.pathname === "/login");
  await expect(page).toHaveURL(/reason=session_closed/);
  await expect(page.getByText(LOGIN_REASON_COPY.session_closed)).toBeVisible();
}

test("[GA-SET-E2E-5] cambiar la contraseña: la sesión actual sigue, la otra se corta en el acto y se entra con la nueva", async ({ browser }) => {
  const u = fx!.pw;
  const NEW = "NuevaClave2026";
  const other = await gaSetLogin(browser, u);
  const me = await gaSetLogin(browser, u);
  try {
    await openSeguridad(me.page);
    // Las tres tarjetas de §2.2: Acceso, Verificación en dos pasos, Sesiones y actividad.
    for (const id of ["acceso", "dos-pasos", "sesiones"]) await expect(me.page.locator(`#${id}`)).toBeVisible();

    await me.page.getByRole("button", { name: "Cambiar contraseña" }).click();
    const drawer = me.page.getByRole("dialog", { name: "Cambiar contraseña" });
    await expect(drawer).toBeVisible();
    await expect(drawer.getByLabel("Contraseña actual")).toHaveAttribute("autocomplete", "current-password");
    await expect(drawer.getByLabel("Contraseña nueva")).toHaveAttribute("autocomplete", "new-password");

    // Contraseña actual mal: el error de la action, sin cambiar nada.
    await drawer.getByLabel("Contraseña actual").fill("NoEsLaClave1");
    await drawer.getByLabel("Contraseña nueva").fill(NEW);
    await drawer.getByRole("button", { name: "Guardar contraseña" }).click();
    await expect(drawer.getByText(ACCOUNT_COPY.wrongCurrentPassword)).toBeVisible();
    expect(await sessionsValidAfterOf(u.id)).toBeNull();

    await drawer.getByLabel("Contraseña actual").fill(u.password);
    const before = Date.now();
    await drawer.getByRole("button", { name: "Guardar contraseña" }).click();
    await expect(me.page.getByText("Listo, cambiaste tu contraseña").first()).toBeVisible();
    // El corte quedó estampado en la base y el libro tiene el evento.
    const cutoff = await sessionsValidAfterOf(u.id);
    expect(cutoff, "sessionsValidAfter estampado").not.toBeNull();
    expect(cutoff!.getTime()).toBeGreaterThanOrEqual(before - 2_000);
    expect(await securityEventsOf(u.id)).toContain("account.password_changed");

    // La actual sigue viva (navega sin volver al login).
    await me.page.goto("/dashboard");
    await expect(me.page).toHaveURL(/\/dashboard/);
    // La otra, cortada en el acto: su próximo pedido ya no entra.
    await expectCut(other.page);

  } finally {
    await other.ctx.close().catch(() => {});
    await me.ctx.close().catch(() => {});
  }
});

/**
 * C7-QA-1 (dado vuelta en el cierre): el GoTrue falso del E2E aplica el `PUT /auth/v1/admin/users/:id` y la clave nueva
 * de la sesión a sus usuarios (`overrides` de `start-server.mjs`).
 */
test("[GA-SET-E2E-5b] después de cambiar la contraseña se entra con la nueva y la vieja no entra", async ({ browser }) => {
  const u = fx!.pw;
  const ctx = await freshContext(browser);
  const page = await ctx.newPage();
  try {
    await page.goto("/login");
    await page.getByLabel("Email").fill(u.email);
    await page.getByLabel("Contraseña", { exact: true }).fill(u.password);
    await page.getByRole("button", { name: "Ingresar" }).click();
    await expect(page).toHaveURL(/\/login/);
    await submitLogin(page, { ...u, password: "NuevaClave2026" });
    await expect(page).not.toHaveURL(/\/login/);
  } finally {
    await ctx.close();
  }
});

/** El link usado y el email nuevo de E2E-6, para E2E-6b (la suite es serial: `workers: 1`). */
let usedEmailLink: { link: string; newEmail: string } | null = null;

/**
 * C7-QA-1: el GoTrue falso ya implementa `GET`/`PUT /auth/v1/admin/users/:id` (con `providers: ["email"]`), pero los
 * usuarios del arnés (`tests/helpers/tenant-factory.ts`) tienen ids `test-user-<sufijo>`, no UUID, y supabase-js
 * (`admin.getUserById` / `updateUserById`) los rechaza ANTES de hacer el pedido («Expected parameter to be UUID»): la
 * pestaña dice «No pudimos ver tu cuenta» (C7-ZA-1, `emailLocked: "unknown"`, lo correcto) y no ofrece «Cambiar email».
 * En Supabase los ids son UUID: no es un bug de la app. Se da vuelta cuando el fixture de GA SET cree esta cuenta con un
 * id UUID (toca la factory compartida: fuera del fixer). El cambio de email con sesión lo cubre la integración
 * (`ga-set-3a-email.test.ts`, `[GA-C7-ZF-5]`).
 */
test.fixme("[GA-SET-E2E-6] cambiar el email: pedir, abrir el link, confirmar con sesión y entrar con el nuevo; el viejo no entra", async ({ browser }) => {
  const u = fx!.email;
  const NEW_EMAIL = uniqueEmail("nuevo");
  const s = await gaSetLogin(browser, u);
  try {
    await openSeguridad(s.page, "acceso");
    await s.page.getByRole("button", { name: "Cambiar email" }).click();
    const drawer = s.page.getByRole("dialog", { name: "Cambiar email" });
    await drawer.getByLabel("Email nuevo").fill(NEW_EMAIL);
    await drawer.getByLabel("Tu contraseña actual").fill(u.password);
    await drawer.getByRole("button", { name: "Mandar link" }).click();
    await expect(drawer).toBeHidden();
    await expect(s.page.locator('[data-security-notice="email-pending"]')).toBeVisible();
    expect(await securityEventsOf(u.id)).toContain("account.email_change_requested");

    const link = await emailChangeLinkFromBook(u.id, u.email, NEW_EMAIL);
    usedEmailLink = { link, newEmail: NEW_EMAIL };
    await s.page.goto(link);
    await expect(s.page.getByText(NEW_EMAIL)).toBeVisible();
    await s.page.getByRole("button", { name: "Confirmar el cambio" }).click();
    await s.page.waitForURL(/\/login\?reason=email_changed/);
    await expect(s.page.getByText(LOGIN_REASON_COPY.email_changed)).toBeVisible();
    expect(await securityEventsOf(u.id)).toContain("account.email_changed");

    // El perfil quedó con el email nuevo (C-SET17.9).
    const db = ownerClient();
    try {
      expect((await db.userProfile.findUniqueOrThrow({ where: { id: u.id }, select: { email: true } })).email).toBe(NEW_EMAIL);
    } finally {
      await db.$disconnect();
    }

  } finally {
    await s.ctx.close();
  }
});

/** C7-QA-1 (mismo hueco del GoTrue falso): entrar con el email nuevo, que el viejo no entre y que el link usado ya no sirva. */
/** Mismo hueco que E2E-6 (ids no UUID del arnés). */
test.fixme("[GA-SET-E2E-6b] después de cambiar el email se entra con el nuevo, el viejo no entra y el link usado no sirve", async ({ browser }) => {
  const u = fx!.email;
  expect(usedEmailLink, "corre después de [GA-SET-E2E-6]").not.toBeNull();
  const ctx = await freshContext(browser);
  const page = await ctx.newPage();
  try {
    await page.goto("/login");
    await page.getByLabel("Email").fill(u.email);
    await page.getByLabel("Contraseña", { exact: true }).fill(u.password);
    await page.getByRole("button", { name: "Ingresar" }).click();
    await expect(page).toHaveURL(/\/login/);
    await submitLogin(page, { ...u, email: usedEmailLink!.newEmail });
    await expect(page).not.toHaveURL(/\/login/);
    await page.goto(usedEmailLink!.link);
    await expect(page.getByText(ACCOUNT_COPY.linkInvalid)).toBeVisible();
    await expect(page.getByRole("button", { name: "Confirmar el cambio" })).toHaveCount(0);
  } finally {
    await ctx.close();
  }
});

test("[GA-SET-E2E-7] el link de confirmación sin sesión manda al login y vuelve; un link inválido da el mensaje único", async ({ browser }) => {
  const ctx = await freshContext(browser);
  const page = await ctx.newPage();
  try {
    await page.goto("/cuenta/email/confirmar?t=v1.no-es.un-token");
    await page.waitForURL((u) => u.pathname === "/login");
    const next = new URL(page.url()).searchParams.get("next") ?? "";
    expect(next).toContain("/cuenta/email/confirmar");
    await submitLogin(page, fx!.pro, { next });
    await page.waitForURL((u) => u.pathname === "/cuenta/email/confirmar");
    await expect(page.getByText(ACCOUNT_COPY.linkInvalid)).toBeVisible();
    await expect(page.getByRole("button", { name: "Confirmar el cambio" })).toHaveCount(0);
  } finally {
    await ctx.close();
  }
});

test("[GA-SET-SEG-1] «Cerrar sesión en los otros dispositivos»: confirma, la actual sigue y la otra se corta en el acto", async ({ browser }) => {
  const u = fx!.sessions;
  const other = await gaSetLogin(browser, u);
  const me = await gaSetLogin(browser, u);
  try {
    await openSeguridad(me.page, "sesiones");
    await me.page.getByRole("button", { name: "Cerrar sesión en los otros dispositivos" }).click();
    const dlg = me.page.getByRole("dialog", { name: "¿Cerrar sesión en los otros dispositivos?" });
    await expect(dlg).toBeVisible();
    await dlg.getByRole("button", { name: "Cerrar las otras sesiones" }).click();
    await expect(me.page.getByText(ACCOUNT_COPY.sessionsClosed).first()).toBeVisible();
    expect(await sessionsValidAfterOf(u.id)).not.toBeNull();
    expect(await securityEventsOf(u.id)).toContain("account.sessions_revoked");

    await me.page.goto("/dashboard");
    await expect(me.page).toHaveURL(/\/dashboard/);
    await expectCut(other.page);
  } finally {
    await other.ctx.close();
    await me.ctx.close();
  }
});

// C7-QA-4 (dado vuelta en el cierre): con la 2FA prendida, después de «Guardar contraseña» la sesión actual caía en
// «Confirmá que sos vos». Causa: el refresh del GoTrue FALSO del E2E emitía un `session_id` nuevo (GoTrue conserva el de la
// sesión) y la prueba `kine_2fa`, atada a él, dejaba de valer. La app ya renovaba bien (`[GA-C7-ZF-4]`, integración).
test("[GA-SET-SEG-2] cuenta con 2FA: la pestaña muestra la verificación prendida y el cambio de contraseña pasa por el step-up", async ({ browser }) => {
  const u = fx!.tfa;
  await enableRecoveryOnlyTwoFactorFor(u.id);
  const ctx = await freshContext(browser);
  const page = await ctx.newPage();
  try {
    await page.goto("/login?next=%2Fconfiguracion%3Ftab%3Dseguridad%23dos-pasos");
    await submitLogin(page, u, { next: "/configuracion?tab=seguridad#dos-pasos" });
    await passTwoFactorWithRecovery(page, HCR_RECOVERY_CODES[0]);
    await expectActiveConfigTab(page, "seguridad");
    await expect(page.locator('[data-security-panel="ready"]')).toBeVisible({ timeout: 20_000 });
    // El buscador y los menús llegan a `#dos-pasos`: el ancla aparece después de cargar el panel.
    await expect(page.locator("#dos-pasos")).toBeInViewport();

    await page.getByRole("button", { name: "Cambiar contraseña" }).click();
    const drawer = page.getByRole("dialog", { name: "Cambiar contraseña" });
    await drawer.getByLabel("Contraseña actual").fill(u.password);
    await drawer.getByLabel("Contraseña nueva").fill("DosPasos2026x");
    await drawer.getByRole("button", { name: "Guardar contraseña" }).click();
    // Con el código de recuperación recién usado hay step-up fresco (10'): no hace falta el modal. Si el server lo
    // pidiera, aparece el modal de step-up y se completa con otro código.
    const stepUp = page.getByRole("dialog").filter({ hasText: /código/i });
    if (await stepUp.isVisible().catch(() => false)) {
      await stepUp.getByRole("button", { name: /recuperación/ }).click();
      await stepUp.getByLabel("Código de recuperación").fill(HCR_RECOVERY_CODES[1]);
      await stepUp.getByRole("button", { name: /Confirmar|Seguir|Entrar/ }).click();
    }
    await expect(page.getByText("Listo, cambiaste tu contraseña").first()).toBeVisible();
    expect(await securityEventsOf(u.id)).toContain("account.password_changed");
    // La sesión actual sigue verificada: navegar no pasa por /verificar-acceso.
    await page.goto("/configuracion?tab=seguridad");
    await expect(page).not.toHaveURL(/verificar-acceso|\/login/);
    await expect(page.locator('[data-security-panel="ready"]')).toBeVisible({ timeout: 20_000 });
  } finally {
    await ctx.close();
  }
});

/**
 * C7-QA-2 (dado vuelta en el cierre): el ancla aparece después de cargar el panel (chunk + `getAccountSecurityOverview`);
 * el panel reintenta el salto al `location.hash` al pasar a `ready` (`security-panel.tsx`).
 */
test("[GA-SET-SEG-3] `?tab=seguridad#sesiones` baja hasta «Sesiones y actividad» cuando el panel termina de cargar", async ({ browser }) => {
  const s = await gaSetLogin(browser, fx!.pro);
  try {
    await openSeguridad(s.page, "sesiones");
    await expect(s.page.locator("#sesiones")).toBeInViewport({ timeout: 5_000 });
  } finally {
    await s.ctx.close();
  }
});
