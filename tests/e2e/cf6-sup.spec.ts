import { expect, test, type Page, type Request } from "@playwright/test";
import { DELETE_COPY } from "../../components/portal/profile/profile-copy";
import {
  AUTH_PENDING_COPY,
  CONSTANCY_PENDING_COPY,
  RECORDS_OFF_NOTE,
  REASON_TEXT,
  REPLY_TEMPLATES,
  SCOPE_CHANGED_COPY,
  STAGE_LABEL,
  TEMPLATE_LABEL,
  erasureLegalDeadline,
  legalDeadlineText,
} from "../../components/plataforma/inbox/privacy-erasure-logic";
import { ERASURE_SENTINEL_LEAD_NAME, ERASURE_THREAD_SUBJECT } from "../../lib/patient-erasure-types";
import { PRIVACY_COPY } from "../../lib/platform-privacy-types";
import { PORTAL_ACCOUNT_COPY } from "../../lib/patient-user-profile-types";
import { anonPage, confirmDialog, portalLogin, withDb } from "./support/aus";
import { createArcSuperadmin, expectNoPageScrollX, platformLogin, type User } from "./support/arc";
import type { PpClinic } from "./support/pp-e2e-a";
import {
  addAttendedBooking,
  addSupPatient,
  cleanupSup,
  createPrivacyThread,
  createSupAccount,
  createSupClinic,
  emailHash,
  expectNoPhi,
  newConfirmToken,
  privacyCard,
  recordActionPosts,
  requestRow,
  seedErasureRequest,
  type SupPatient,
  type SupUser,
} from "./support/cf6-sup";

/**
 * CF6c · SUP-E2E (W4) · supresión a pedido de punta a punta (ADR-054, Ley 25.326 art. 16; `wip-20/cf6-design-sup-leg.md`
 * C-SUP1..12 y el QA «cómo intentar romperlo» de §C.7). Con `TENANT_RECORD_ERASURE_ENABLED = false` (C-SUP12): se suprime
 * la CUENTA y todas las fichas «Se conservan» (desvinculadas del portal).
 *
 *   [CF6-SUP-E2E1]  Plataforma › ticket LEAD/PRIVACY con el email de la cuenta: tarjeta, plazo legal de 5 días hábiles,
 *                   «Buscar la cuenta» con el email del ticket, «Pedir confirmación al titular» → el mail sale a la casilla
 *                   de la CUENTA (EmailLog por `toHash`); sin «Suprimir» mientras espera.
 *   [CF6-SUP-E2E2]  QA SUP (1): ticket cuyo email NO es el de la cuenta → «Sin cuenta» + plantilla; buscada por el email de
 *                   la cuenta, el link va a ESA casilla y nunca a la del ticket; sin confirmación no hay «Suprimir».
 *   [CF6-SUP-E2E3]  QA SUP (2)-(3): `/privacidad/confirmar?r=&t=` con los headers reales (SUP-PUB-H6); un previsualizador
 *                   (GET sin tocar el botón) no cambia el pedido; el botón lo pasa a CONFIRMED; el mismo link otra vez o
 *                   con el `r` de otro pedido → la MISMA respuesta neutra.
 *   [CF6-SUP-E2E4]  «Ver alcance» (dos fichas: sin nada / con HC, las dos «Se conservan» con el flag apagado; sin nombre ni
 *                   DNI en el HTML) → «Suprimir» (deshabilitado hasta tipear el email, `useConfirm`, step-up) con el
 *                   `expectedScopeHash` de la vista previa y el email TIPEADO (W3-REV-10) → EXECUTED, audit, cuenta
 *                   borrada, fichas sin vínculo; QA SUP (8)/(6): volver a entrar con el mismo email = cuenta vacía.
 *   [CF6-SUP-E2E5]  QA SUP (5): el alcance cambia entre la vista previa y «Suprimir» → «El alcance cambió…» y 0 cambios.
 *   [CF6-SUP-E2E6]  @390 portal /portal/ajustes: «Además quiero que supriman mis datos» → baja + pedido `requested`.
 *   [CF6-SUP-E2E7]  @390 W2-REV-1: con un pedido OPEN de Plataforma → «already», el pedido pasa a CONFIRMED /
 *                   PORTAL_SESSION (sin duplicar) y la tarjeta lo cuenta así.
 *   [CF6-SUP-E2E8]  @390 W3-REV-1: cuenta con historial de profesional (`staff_history`) → `eraseRefusedStaff` y 0
 *                   escrituras; destildando, la baja de BC4 pasa.
 *   [CF6-SUP-E2E9]  @390 W2-REV-2: la salida «¿No estás de acuerdo…?» de la re-aceptación (`/portal/incorporacion`) monta la
 *                   misma hoja con la casilla.
 *   [CF6-SUP-E2E10] QA C.7 (11): Plataforma › Usuarios «Archivar cuenta del portal» → «Cuenta archivada · Restaurar cuenta» →
 *                   restaurar (ida y vuelta).
 *
 * Step-up: «Suprimir» (`privacy.erase`) y «Archivar cuenta» (`user.disable`) son riesgo `high`. Sin
 * `PLATFORM_MFA_ENFORCEMENT=enforce` (el E2E no lo pone) piden el step-up de la 2FA por usuario; el GoTrue falso no hace
 * TOTP, así que el superadmin propio entra con un código de recuperación (molde `support/arc.ts`, `[ARC-E2E6]`), que deja la
 * cookie de step-up de 10 min. Sin esa cookie la action rebota con «Verificá…» (lo fijan `[CF6-PLAT2]` y `cf6-sup-ui`).
 *
 * Un consultorio, una cuenta y un superadmin PROPIOS por test (`support/cf6-sup.ts`), borrados en el `finally`. Realtime
 * está apagado en la suite: lo que cambia en la base se mira recargando.
 */
// Sin `serial`: cada test arma y borra lo suyo (`workers: 1` igual los corre en fila).

/** Copy de la página pública (`ERASURE_CONFIRM_PUBLIC_COPY`, de un módulo `server-only`): COPIADO, no importado. */
const PUBLIC = {
  prompt: "Confirmo que quiero suprimir mi cuenta y mis datos",
  confirmed:
    "Listo: confirmaste el pedido. Nuestro equipo lo revisa y hace la supresión; te avisamos por mail cuando esté hecha.",
  invalid:
    "Este link no sirve: puede haber vencido o ya se usó. Si todavía querés suprimir tu cuenta, escribinos de nuevo desde el formulario de privacidad.",
} as const;

/**
 * Copy de Plataforma › Usuarios (`users-logic.ts` arrastra `@/lib/email/templates`; `user-actions.tsx` es "use client"
 * con actions): COPIADO. Si cambia, la spec cae con el texto viejo a la vista.
 */
const USERS = {
  blockTitle: "Archivar cuenta del portal",
  archive: "Archivar cuenta",
  archiveConfirmTitle: "¿Archivar la cuenta del portal?",
  archivedToastBody: "Se desvinculó 1 ficha del portal.",
  archivedTag: "Cuenta archivada",
  restore: "Restaurar cuenta",
  restoreConfirmTitle: "¿Restaurar la cuenta?",
  restoredToast: "Cuenta restaurada",
  restoredBody: "Se volvió a vincular 1 ficha.",
} as const;

const SUPPRESS_CONFIRM_TITLE = "¿Suprimir los datos del titular?";
const CONFIRM_FIELD = "Para confirmar, escribí el email de la cuenta";
const toastText = (page: Page, text: string) => page.getByText(text, { exact: true }).last();

/** El input de una server action (`[input]` JSON del body). */
function actionInput(r: Request): Record<string, unknown> | null {
  try {
    const v = JSON.parse(r.postData() ?? "null");
    return Array.isArray(v) && v[0] && typeof v[0] === "object" ? (v[0] as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const privacyAudits = (userId: string) =>
  withDb((db) =>
    db.platformAuditEvent.findMany({
      where: { targetUserId: userId, action: { startsWith: "platform.privacy." } },
      select: { action: true, actorId: true },
      orderBy: { createdAt: "asc" },
    })
  );

type Ctx = { clinics: PpClinic[]; users: SupUser[]; threads: string[]; sas: User[] };
const newCtx = (): Ctx => ({ clinics: [], users: [], threads: [], sas: [] });
const cleanup = (c: Ctx) =>
  withDb((db) => cleanupSup(db, { clinics: c.clinics, users: c.users, threadIds: c.threads, superadmins: c.sas }));

// ── Plataforma › ticket ─────────────────────────────────────────────────────────────────────────────────────────────

test("[CF6-SUP-E2E1] Plataforma › ticket de privacidad: plazo legal, «Buscar la cuenta» con el email del ticket y el link a la casilla de la cuenta", async ({ browser }) => {
  test.setTimeout(120_000);
  const c = newCtx();
  try {
    const fx = await withDb(async (db) => {
      const u = await createSupAccount(db, "Ticket");
      c.users.push(u);
      const a = await createSupClinic(db, "A");
      c.clinics.push(a);
      const p = await addSupPatient(db, a, u, { futureBooking: true });
      const threadId = await createPrivacyThread(db, u.email);
      c.threads.push(threadId);
      const createdAt = (await db.supportThread.findUniqueOrThrow({ where: { id: threadId }, select: { createdAt: true } })).createdAt;
      const sa = await createArcSuperadmin(db);
      c.sas.push(sa);
      return { u, p, threadId, createdAt, sa };
    });

    const plat = await platformLogin(browser, fx.sa, `/plataforma/mensajes/${fx.threadId}`);
    try {
      const page = plat.page;
      const card = privacyCard(page);
      await expect(card.getByRole("heading", { name: "Supresión de datos" })).toBeVisible();
      await expect(card.getByText(STAGE_LABEL.none, { exact: true })).toBeVisible();
      // C-SUP11: plazo legal visible, 5 días hábiles desde que entró (día AR; hoy → quedan 5).
      const deadline = erasureLegalDeadline(fx.createdAt, new Date());
      await expect(card.locator("[data-legal-deadline]")).toHaveAttribute("data-legal-deadline", deadline.dueKey);
      await expect(card.locator("[data-legal-deadline]")).toHaveText(legalDeadlineText(deadline));
      expect(deadline.daysLeft).toBe(5);

      // «Buscar la cuenta» arranca con el email del ticket.
      const emailField = card.getByLabel("Email de la cuenta del portal");
      await expect(emailField).toHaveValue(fx.u.email);
      await card.getByRole("button", { name: "Buscar la cuenta", exact: true }).click();
      await expect(toastText(page, "Cuenta encontrada: pedido abierto")).toBeVisible();
      await expect(card.getByText(STAGE_LABEL.open, { exact: true })).toBeVisible();
      await expect(card.getByText(/El link de confirmación va a la casilla de la cuenta:/)).toContainText(fx.u.email);
      const req = await withDb((db) =>
        db.patientErasureRequest.findFirstOrThrow({ where: { userId: fx.u.id }, select: { id: true, status: true, openedByUserId: true, threadId: true } })
      );
      expect(req).toMatchObject({ status: "OPEN", openedByUserId: fx.sa.id, threadId: fx.threadId });
      // Sin confirmación no hay «Suprimir» (ni el campo del email tipeado).
      await expect(card.getByRole("button", { name: "Suprimir", exact: true })).toHaveCount(0);
      await expect(card.getByLabel(CONFIRM_FIELD)).toHaveCount(0);

      // «Pedir confirmación al titular»: el link sale a `UserProfile.email` (con `log`, el envío cuenta y el mail no sale).
      await card.getByRole("button", { name: "Pedir confirmación al titular", exact: true }).click();
      await expect(card.getByText(STAGE_LABEL.awaiting, { exact: true })).toBeVisible();
      await expect(card.getByText(/Enviado el .+, vence el .+\. Quedan 2 reenvíos \(máximo 3 envíos\)\./)).toBeVisible();
      await expect(card.getByRole("button", { name: "Reenviar el link", exact: true })).toBeVisible();
      await expect(card.getByRole("button", { name: "Suprimir", exact: true })).toHaveCount(0);

      const row = await withDb((db) => requestRow(db, req.id));
      expect(row).toMatchObject({ status: "AWAITING", confirmSends: 1, confirmAttempts: 0 });
      expect(row.confirmTokenHash).toMatch(/^[0-9a-f]{64}$/);
      const mails = await withDb((db) =>
        db.emailLog.findMany({ where: { entity: "PatientErasureRequest", entityId: req.id }, select: { kind: true, toHash: true } })
      );
      expect(mails).toEqual([{ kind: "privacy_erasure_confirm", toHash: emailHash(fx.u.email) }]);
      expect((await privacyAudits(fx.u.id)).map((a) => [a.action, a.actorId])).toEqual([
        ["platform.privacy.link", fx.sa.id],
        ["platform.privacy.confirm_sent", fx.sa.id],
      ]);

      // C-SUP8: ni nombre ni DNI de la ficha en la tarjeta ni en la página.
      expectNoPhi(await card.innerHTML(), [fx.p], "tarjeta");
      expectNoPhi(await page.content(), [fx.p], "página del ticket");
    } finally {
      await plat.ctx.close();
    }
  } finally {
    await cleanup(c);
  }
});

test("[CF6-SUP-E2E2] QA SUP (1): ticket con un email que no es el de la cuenta → «Sin cuenta»; con el de la cuenta, el link va a SU casilla y sin confirmación no hay «Suprimir»", async ({ browser }) => {
  test.setTimeout(120_000);
  const c = newCtx();
  try {
    const fx = await withDb(async (db) => {
      const u = await createSupAccount(db, "Otra");
      c.users.push(u);
      const a = await createSupClinic(db, "A");
      c.clinics.push(a);
      await addSupPatient(db, a, u, { futureBooking: true });
      // Quien escribió puso OTRO email (un tercero, o la persona con una casilla que no es la de su cuenta).
      const leadEmail = `otra.persona.${u.id.slice(-8)}@example.com`;
      const threadId = await createPrivacyThread(db, leadEmail);
      c.threads.push(threadId);
      const sa = await createArcSuperadmin(db);
      c.sas.push(sa);
      return { u, leadEmail, threadId, sa };
    });

    const plat = await platformLogin(browser, fx.sa, `/plataforma/mensajes/${fx.threadId}`);
    try {
      const page = plat.page;
      const card = privacyCard(page);
      const emailField = card.getByLabel("Email de la cuenta del portal");
      await expect(emailField).toHaveValue(fx.leadEmail);
      await card.getByRole("button", { name: "Buscar la cuenta", exact: true }).click();
      await expect(card.getByText(PRIVACY_COPY.noAccount)).toBeVisible();
      await card.getByRole("button", { name: `Usar plantilla «${TEMPLATE_LABEL.noAccount}»` }).click();
      await expect(page.locator("textarea").first()).toHaveValue(REPLY_TEMPLATES.noAccount);
      expect(await withDb((db) => db.patientErasureRequest.count({ where: { threadId: fx.threadId } }))).toBe(0);

      // Por el email de la cuenta: el pedido se ata a la CUENTA y el link va a su casilla.
      await emailField.fill(fx.u.email);
      await card.getByRole("button", { name: "Buscar la cuenta", exact: true }).click();
      await expect(card.getByText(STAGE_LABEL.open, { exact: true })).toBeVisible();
      await expect(card.getByText(/El link de confirmación va a la casilla de la cuenta:/)).toContainText(fx.u.email);
      await card.getByRole("button", { name: "Pedir confirmación al titular", exact: true }).click();
      await expect(card.getByText(STAGE_LABEL.awaiting, { exact: true })).toBeVisible();

      const req = await withDb((db) => db.patientErasureRequest.findFirstOrThrow({ where: { threadId: fx.threadId }, select: { id: true, userId: true } }));
      expect(req.userId).toBe(fx.u.id);
      const mails = await withDb((db) =>
        db.emailLog.findMany({ where: { kind: "privacy_erasure_confirm", toHash: { in: [emailHash(fx.u.email), emailHash(fx.leadEmail)] } }, select: { toHash: true, entityId: true } })
      );
      expect(mails).toEqual([{ toHash: emailHash(fx.u.email), entityId: req.id }]);
      // Sin la confirmación del titular no hay «Suprimir».
      await expect(card.getByRole("button", { name: "Suprimir", exact: true })).toHaveCount(0);
      await page.reload();
      await expect(privacyCard(page).getByText(STAGE_LABEL.awaiting, { exact: true })).toBeVisible();
      await expect(privacyCard(page).getByRole("button", { name: "Suprimir", exact: true })).toHaveCount(0);
    } finally {
      await plat.ctx.close();
    }
  } finally {
    await cleanup(c);
  }
});

// ── Link público ───────────────────────────────────────────────────────────────────────────────────────────────────

test("[CF6-SUP-E2E3] /privacidad/confirmar: headers reales, un previsualizador no confirma, el botón sí; el link usado o con el r de otro pedido da la misma respuesta neutra", async ({ browser }) => {
  test.setTimeout(120_000);
  const c = newCtx();
  try {
    const t1 = newConfirmToken();
    const t2 = newConfirmToken();
    const fx = await withDb(async (db) => {
      const u1 = await createSupAccount(db, "Link");
      const u2 = await createSupAccount(db, "Ajeno");
      c.users.push(u1, u2);
      const th1 = await createPrivacyThread(db, u1.email);
      const th2 = await createPrivacyThread(db, u2.email);
      c.threads.push(th1, th2);
      // Precondición: Plataforma ya pidió la confirmación (AWAITING); el token es el de la spec (ver `support/cf6-sup.ts`).
      const r1 = await seedErasureRequest(db, { threadId: th1, userId: u1.id, status: "AWAITING", openedByUserId: "test-sa-supe2e", tokenHash: t1.hash });
      const r2 = await seedErasureRequest(db, { threadId: th2, userId: u2.id, status: "AWAITING", openedByUserId: "test-sa-supe2e", tokenHash: t2.hash });
      return { u1, r1, r2 };
    });
    const link = `/privacidad/confirmar?r=${encodeURIComponent(fx.r1)}&t=${encodeURIComponent(t1.token)}`;
    const before = await withDb((db) => requestRow(db, fx.r1));

    const anon = await anonPage(browser, 390);
    try {
      // SUP-PUB-H6: los headers REALES de la respuesta (next.config.mjs, path exacto).
      const res = await anon.ctx.request.get(link);
      expect(res.status()).toBe(200);
      expect(res.headers()["referrer-policy"]).toBe("no-referrer");
      expect(res.headers()["x-robots-tag"]).toBe("noindex, nofollow");
      const priv = await anon.ctx.request.get("/privacidad");
      expect(priv.headers()["x-robots-tag"]).toBeUndefined();
      expect(priv.headers()["referrer-policy"]).not.toBe("no-referrer");

      // QA SUP (2): un previsualizador (Safe Links, WhatsApp) hace GET y no toca el botón → el pedido no cambia.
      const preview = await anon.ctx.request.get(link, { headers: { "user-agent": "Mozilla/5.0 (compatible; SafeLinks preview; E2E)" } });
      expect(preview.status()).toBe(200);
      expect(await preview.text()).toContain(PUBLIC.prompt);
      await anon.page.goto(link);
      await expect(anon.page.getByRole("button", { name: PUBLIC.prompt })).toBeVisible();
      expect(await withDb((db) => requestRow(db, fx.r1))).toEqual(before);
      await expectNoPageScrollX(anon.page);

      // El POST del botón (la action desde la isla de cliente) → CONFIRMED por EMAIL_LINK.
      await anon.page.getByRole("button", { name: PUBLIC.prompt }).click();
      await expect(anon.page.getByRole("status").filter({ hasText: PUBLIC.confirmed })).toBeVisible();
      const after = await withDb((db) => requestRow(db, fx.r1));
      expect(after).toMatchObject({ status: "CONFIRMED", identityVia: "EMAIL_LINK", confirmTokenHash: null, confirmAttempts: 1 });
      expect(after.confirmedAt).not.toBeNull();
      const ev = await withDb((db) =>
        db.userSecurityEvent.findMany({ where: { userId: fx.u1.id, kind: "privacy.erasure.confirmed" }, select: { payload: true } })
      );
      expect(ev).toEqual([{ payload: { via: "EMAIL_LINK", requestId: fx.r1 } }]);

      // QA SUP (3): el MISMO link otra vez → respuesta neutra (no dice «ya usado»).
      const invalidTexts: string[] = [];
      for (const url of [link, `/privacidad/confirmar?r=${encodeURIComponent(fx.r2)}&t=${encodeURIComponent(t1.token)}`]) {
        await anon.page.goto(url);
        await anon.page.getByRole("button", { name: PUBLIC.prompt }).click();
        const alert = anon.page.getByRole("alert").filter({ hasText: PUBLIC.invalid });
        await expect(alert).toBeVisible();
        invalidTexts.push((await alert.innerText()).trim());
        await expect(anon.page.getByRole("link", { name: "Escribinos desde el formulario de privacidad" })).toHaveAttribute("href", "/contacto?motivo=privacidad");
      }
      // Link roto (forma inválida): la misma respuesta, sin consultar la base y sin botón.
      await anon.page.goto(`/privacidad/confirmar?r=${encodeURIComponent(fx.r1)}&t=corto`);
      const broken = anon.page.getByRole("alert").filter({ hasText: PUBLIC.invalid });
      await expect(broken).toBeVisible();
      await expect(anon.page.getByRole("button", { name: PUBLIC.prompt })).toHaveCount(0);
      invalidTexts.push((await broken.innerText()).trim());
      expect(new Set(invalidTexts).size, "la misma respuesta para usado, ajeno y roto").toBe(1);

      // El pedido confirmado no cambió con el reuso; el ajeno sigue esperando (el intento fallido solo suma el contador).
      expect(await withDb((db) => requestRow(db, fx.r1))).toEqual(after);
      expect(await withDb((db) => requestRow(db, fx.r2))).toMatchObject({ status: "AWAITING", identityVia: null, confirmTokenHash: t2.hash, confirmAttempts: 1 });
    } finally {
      await anon.ctx.close();
    }
  } finally {
    await cleanup(c);
  }
});

// ── Alcance y «Suprimir» ───────────────────────────────────────────────────────────────────────────────────────────

/** Consultorio A con una ficha SIN HC ni cobros (turno futuro) y B con una ficha CON HC (evolución); pedido CONFIRMED. */
async function confirmedFixture(c: Ctx, tag: string, withB: boolean) {
  return withDb(async (db) => {
    const u = await createSupAccount(db, tag);
    c.users.push(u);
    const a = await createSupClinic(db, "A");
    c.clinics.push(a);
    const pa = await addSupPatient(db, a, u, { futureBooking: true });
    let b: PpClinic | null = null;
    let pb: SupPatient | null = null;
    if (withB) {
      b = await createSupClinic(db, "B");
      c.clinics.push(b);
      pb = await addSupPatient(db, b, u, { note: true });
    }
    const threadId = await createPrivacyThread(db, u.email);
    c.threads.push(threadId);
    const sa = await createArcSuperadmin(db);
    c.sas.push(sa);
    const reqId = await seedErasureRequest(db, { threadId, userId: u.id, status: "CONFIRMED", openedByUserId: sa.id });
    return { u, a, pa, b, pb, threadId, sa, reqId };
  });
}

/**
 * «Ver alcance» y el `scopeHash` que devolvió `getErasureScope` (del flight de la respuesta de la action). Por
 * `page.route` + `route.fetch()` y no por `waitForResponse`: Chromium descarta el body de la respuesta de una action
 * («No data found for resource…», la trata como navegación), así que se lee al pasar y se devuelve tal cual.
 */
async function loadScope(page: Page): Promise<string> {
  const card = privacyCard(page);
  let body: string | null = null;
  const handler = async (route: import("@playwright/test").Route) => {
    const req = route.request();
    const input = req.method() === "POST" && req.headers()["next-action"] ? actionInput(req) : null;
    if (!input || Object.keys(input).join(",") !== "requestId") return route.fallback();
    const res = await route.fetch();
    body = await res.text();
    await route.fulfill({ response: res, body });
  };
  await page.route("**/plataforma/mensajes/**", handler);
  try {
    await card.getByRole("button", { name: /^(Ver alcance|Volver a cargar el alcance)$/ }).click();
    await expect(card.getByRole("table")).toBeVisible();
  } finally {
    await page.unroute("**/plataforma/mensajes/**", handler);
  }
  const m = (body ?? "").match(/"scopeHash":"([^"]+)"/);
  expect(m, "la respuesta de getErasureScope trae scopeHash").not.toBeNull();
  return m![1];
}

test("[CF6-SUP-E2E4] «Ver alcance» (flag apagado: todo «Se conserva», sin nombre ni DNI) → «Suprimir» con el hash de la vista previa y el email tipeado → EXECUTED; después, el mismo email entra a una cuenta vacía", async ({ browser }) => {
  test.setTimeout(180_000);
  const c = newCtx();
  try {
    const fx = await confirmedFixture(c, "Suprimir", true);
    const plat = await platformLogin(browser, fx.sa, `/plataforma/mensajes/${fx.threadId}`);
    try {
      const page = plat.page;
      const posts = recordActionPosts(page);
      const card = privacyCard(page);
      await expect(card.getByText(STAGE_LABEL.confirmed, { exact: true })).toBeVisible();
      await expect(card.getByText("El titular confirmó desde el link que le mandamos a la casilla de la cuenta.")).toBeVisible();
      // SUP-UI-D3: en CONFIRMED el email de la cuenta no se muestra (se tipea).
      expect(await card.innerText()).not.toContain(fx.u.email);
      // Sin vista previa no hay «Suprimir».
      await expect(card.getByLabel(CONFIRM_FIELD)).toHaveCount(0);

      const scopeHash = await loadScope(page);
      await expect(card.getByText(RECORDS_OFF_NOTE)).toBeVisible();
      const rowA = card.getByRole("row").filter({ hasText: fx.a.name });
      const rowB = card.getByRole("row").filter({ hasText: fx.b!.name });
      await expect(rowA).toContainText("Se conserva");
      await expect(rowA).toContainText(REASON_TEXT.TERMS_PENDING);
      await expect(rowA).toContainText("1 (1 por venir)");
      await expect(rowB).toContainText("Se conserva");
      await expect(rowB).toContainText(REASON_TEXT.CLINICAL_NOTE);
      await expect(rowB).not.toContainText(REASON_TEXT.TERMS_PENDING);
      await expect(card.getByText("Se borra", { exact: true })).toHaveCount(0);
      expectNoPhi(await card.innerHTML(), [fx.pa, fx.pb!], "tarjeta con el alcance");
      expectNoPhi(await page.content(), [fx.pa, fx.pb!], "página con el alcance");

      // «Suprimir»: deshabilitado hasta que lo tipeado es el email de la cuenta (vacío, a medias).
      const field = card.getByLabel(CONFIRM_FIELD);
      const suppress = card.getByRole("button", { name: "Suprimir", exact: true });
      await expect(field).toHaveValue("");
      await expect(suppress).toBeDisabled();
      await field.fill(fx.u.email.slice(0, 12));
      await expect(suppress).toBeDisabled();
      const typed = fx.u.email.toUpperCase(); // mismo criterio que `confirmEmailMatches` (trim + minúsculas)
      await field.fill(typed);
      await expect(suppress).toBeEnabled();

      // `useConfirm`: «Volver» no ejecuta nada.
      await suppress.click();
      let dlg = confirmDialog(page, SUPPRESS_CONFIRM_TITLE);
      await expect(dlg).toContainText("Las 2 fichas se conservan y se desvinculan del portal.");
      await dlg.getByRole("button", { name: "Volver", exact: true }).click();
      await expect(dlg).toHaveCount(0);
      expect(posts.filter((r) => actionInput(r)?.expectedScopeHash !== undefined)).toHaveLength(0);
      expect((await withDb((db) => requestRow(db, fx.reqId))).status).toBe("CONFIRMED");

      await suppress.click();
      dlg = confirmDialog(page, SUPPRESS_CONFIRM_TITLE);
      await dlg.getByRole("button", { name: "Suprimir", exact: true }).click();
      await expect(toastText(page, "Supresión ejecutada")).toBeVisible();
      await expect(card.getByText(STAGE_LABEL.executed, { exact: true })).toBeVisible();
      await expect(card.getByText("Fichas borradas: 0 · fichas conservadas: 2")).toBeVisible();
      // CF6c ZG (ZA-3 (3), ZG-2): el acceso se borró (el GoTrue falso responde 200 al borrado), pero con
      // `EMAIL_TRANSPORT: "log"` ningún mail queda en `sent` (sale `skipped`), así que la constancia a la bandeja de prueba
      // queda PENDIENTE: la tarjeta lo dice y ofrece «Reintentar limpieza», sin el aviso del acceso.
      await expect(card.getByText(CONSTANCY_PENDING_COPY)).toBeVisible();
      await expect(card.getByText(AUTH_PENDING_COPY)).toHaveCount(0);
      await expect(card.getByRole("button", { name: "Reintentar limpieza" })).toBeVisible();

      // W3-REV-10: `executeErasure` salió UNA vez, con el hash de ESTA vista previa y el email tal como se tipeó.
      const execs = posts.map(actionInput).filter((i) => i?.expectedScopeHash !== undefined);
      expect(execs).toEqual([{ requestId: fx.reqId, expectedScopeHash: scopeHash, confirmEmail: typed }]);
    } finally {
      await plat.ctx.close();
    }

    const after = await withDb(async (db) => ({
      req: await requestRow(db, fx.reqId),
      profile: await db.userProfile.findUnique({ where: { id: fx.u.id }, select: { id: true } }),
      pup: await db.patientUserProfile.findUnique({ where: { userId: fx.u.id }, select: { userId: true } }),
      patients: await db.patient.findMany({
        where: { id: { in: [fx.pa.id, fx.pb!.id] } },
        select: { id: true, userId: true, portalUnlinkedUserId: true, portalUnlinkedAt: true },
      }),
      notes: await db.clinicalNote.count({ where: { patientId: fx.pb!.id } }),
      futureBookings: await db.booking.count({ where: { patientId: fx.pa.id } }),
      thread: await db.supportThread.findUniqueOrThrow({ where: { id: fx.threadId }, select: { leadName: true, leadEmail: true } }),
      constancy: await db.emailLog.findMany({
        where: { tenantId: null, kind: "privacy_erasure_platform", entity: "PatientErasureRequest", entityId: fx.reqId },
        select: { status: true, toHash: true },
      }),
    }));
    expect(after.req).toMatchObject({ status: "EXECUTED", executedByUserId: fx.sa.id });
    // ZG-2: la constancia se INTENTÓ una vez, a la bandeja de prueba de `start-server.mjs`, y quedó `skipped` (transporte log).
    expect(after.constancy).toEqual([{ status: "skipped", toHash: emailHash("plataforma-e2e@test.local") }]);
    expect(after.req.executedAt).not.toBeNull();
    expect(after.profile).toBeNull();
    expect(after.pup).toBeNull();
    // Las conservadas quedan en su consultorio, SIN ningún vínculo a la cuenta (ni el rastro de BC4).
    const byId = (x: { id: string }, y: { id: string }) => (x.id < y.id ? -1 : 1);
    expect([...after.patients].sort(byId)).toEqual(
      [fx.pa.id, fx.pb!.id].map((id) => ({ id, userId: null, portalUnlinkedUserId: null, portalUnlinkedAt: null })).sort(byId)
    );
    expect(after.notes).toBe(1);
    expect(after.futureBookings).toBe(1);
    expect(after.thread.leadName).toBe(ERASURE_SENTINEL_LEAD_NAME);
    expect(after.thread.leadEmail).not.toBe(fx.u.email);
    const audits = (await privacyAudits(fx.u.id)).map((a) => a.action);
    expect(audits).toContain("platform.privacy.scope_view");
    expect(audits).toContain("platform.privacy.erase");
    expect((await privacyAudits(fx.u.id)).find((a) => a.action === "platform.privacy.erase")?.actorId).toBe(fx.sa.id);

    // QA SUP (8) / (6): el mismo email vuelve a entrar y la cuenta está vacía (sin perfil del portal ni fichas).
    // El GoTrue falso ignora el ban y el borrado de Auth y conserva el id: en Supabase real el ingreso crea un id NUEVO.
    // Acá se afirma lo que la app hace con esa sesión: ninguna ficha vinculada y a «Completá tus datos».
    const again = await portalLogin(browser, fx.u);
    try {
      await again.page.goto("/portal");
      await expect(again.page.locator("a[data-hub-booking]")).toHaveCount(0);
      await again.page.goto("/portal/incorporacion");
      await expect(again.page.getByRole("heading", { level: 1, name: "Completá tus datos" })).toBeVisible();
    } finally {
      await again.ctx.close();
    }
    expect(await withDb((db) => db.patient.count({ where: { userId: fx.u.id } }))).toBe(0);
  } finally {
    await cleanup(c);
  }
});

test("[CF6-SUP-E2E5] QA SUP (5): el alcance cambia entre la vista previa y «Suprimir» → «El alcance cambió…» y 0 cambios", async ({ browser }) => {
  test.setTimeout(150_000);
  const c = newCtx();
  try {
    const fx = await confirmedFixture(c, "Carrera", false);
    const plat = await platformLogin(browser, fx.sa, `/plataforma/mensajes/${fx.threadId}`);
    try {
      const page = plat.page;
      const card = privacyCard(page);
      await loadScope(page);
      await expect(card.getByRole("row").filter({ hasText: fx.a.name })).toContainText(REASON_TEXT.TERMS_PENDING);

      // Mientras la vista previa está abierta, el consultorio atiende a la ficha «sin nada» (un turno pasado atendido).
      await withDb((db) => addAttendedBooking(db, fx.a, fx.pa.id));

      await card.getByLabel(CONFIRM_FIELD).fill(fx.u.email);
      await card.getByRole("button", { name: "Suprimir", exact: true }).click();
      await confirmDialog(page, SUPPRESS_CONFIRM_TITLE).getByRole("button", { name: "Suprimir", exact: true }).click();
      await expect(card.getByText(SCOPE_CHANGED_COPY)).toBeVisible();
      // La vista previa vieja se descarta: hay que volver a cargarla.
      await expect(card.getByLabel(CONFIRM_FIELD)).toHaveCount(0);
      await expect(card.getByRole("button", { name: "Ver alcance", exact: true })).toBeVisible();

      // 0 cambios: el pedido sigue CONFIRMED, la cuenta ni archivada ni deshabilitada, la ficha sigue vinculada.
      const db0 = await withDb(async (db) => ({
        req: await requestRow(db, fx.reqId),
        profile: await db.userProfile.findUniqueOrThrow({ where: { id: fx.u.id }, select: { archivedAt: true, disabledAt: true } }),
        patient: await db.patient.findUniqueOrThrow({ where: { id: fx.pa.id }, select: { userId: true } }),
        userAudits: await db.platformAuditEvent.count({ where: { targetUserId: fx.u.id, action: { startsWith: "platform.user." } } }),
      }));
      expect(db0.req).toMatchObject({ status: "CONFIRMED", executedAt: null });
      expect(db0.profile).toEqual({ archivedAt: null, disabledAt: null });
      expect(db0.patient.userId).toBe(fx.u.id);
      expect(db0.userAudits).toBe(0);
      expect((await privacyAudits(fx.u.id)).map((a) => a.action)).not.toContain("platform.privacy.erase");

      // La vista previa nueva ya muestra el turno atendido (HC).
      await loadScope(page);
      await expect(card.getByRole("row").filter({ hasText: fx.a.name })).toContainText(REASON_TEXT.ATTENDED);
    } finally {
      await plat.ctx.close();
    }
  } finally {
    await cleanup(c);
  }
});

// ── Portal ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Abre «Eliminar mi cuenta», tilda la supresión y «Entiendo…», y manda. Devuelve la hoja. */
async function sendErasureFromSheet(page: Page) {
  await page.getByRole("button", { name: DELETE_COPY.row }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet).toBeVisible();
  await sheet.getByRole("checkbox", { name: DELETE_COPY.eraseCheck }).check();
  // Al tildarla, «Entiendo…» cambia de texto y queda destildada; el botón dice lo que hace.
  const ok = sheet.getByRole("checkbox", { name: DELETE_COPY.checkErase });
  await expect(ok).not.toBeChecked();
  await expect(sheet).toContainText(DELETE_COPY.eraseAccount);
  const send = sheet.getByRole("button", { name: DELETE_COPY.sendErase, exact: true });
  await expect(send).toBeDisabled();
  await ok.check();
  await send.click();
  return sheet;
}

const portalRequests = (userId: string) =>
  withDb((db) =>
    db.patientErasureRequest.findMany({
      where: { userId },
      select: { id: true, status: true, identityVia: true, openedByUserId: true, threadId: true },
    })
  );

test("[CF6-SUP-E2E6] @390 portal › «Eliminar mi cuenta» con «Además quiero que supriman mis datos» → baja + pedido CONFIRMED por la sesión", async ({ browser }) => {
  test.setTimeout(120_000);
  const c = newCtx();
  try {
    const fx = await withDb(async (db) => {
      const u = await createSupAccount(db, "Portal");
      c.users.push(u);
      const a = await createSupClinic(db, "A");
      c.clinics.push(a);
      const p = await addSupPatient(db, a, u, { futureBooking: true });
      return { u, p };
    });
    const portal = await portalLogin(browser, fx.u);
    try {
      const page = portal.page;
      await page.goto("/portal/ajustes");
      await sendErasureFromSheet(page);
      await expect(page.locator('[data-deletion="archived"]')).toHaveText(DELETE_COPY.done);
      await expect(page.locator('[data-erasure="requested"]')).toHaveText(DELETE_COPY.doneErase);
      await expectNoPageScrollX(page);
    } finally {
      await portal.ctx.close();
    }
    const reqs = await portalRequests(fx.u.id);
    expect(reqs).toHaveLength(1);
    expect(reqs[0]).toMatchObject({ status: "CONFIRMED", identityVia: "PORTAL_SESSION", openedByUserId: null });
    const db0 = await withDb(async (db) => ({
      thread: await db.supportThread.findUniqueOrThrow({
        where: { id: reqs[0].threadId },
        select: { kind: true, source: true, subject: true, createdById: true, leadEmail: true },
      }),
      ev: await db.userSecurityEvent.findMany({ where: { userId: fx.u.id, kind: "privacy.erasure.confirmed" }, select: { payload: true } }),
      profile: await db.userProfile.findUniqueOrThrow({ where: { id: fx.u.id }, select: { archivedReason: true, disabledAt: true } }),
      patient: await db.patient.findUniqueOrThrow({ where: { id: fx.p.id }, select: { userId: true, portalUnlinkedUserId: true } }),
    }));
    c.threads.push(reqs[0].threadId);
    expect(db0.thread).toEqual({ kind: "LEAD", source: "PRIVACY", subject: ERASURE_THREAD_SUBJECT, createdById: fx.u.id, leadEmail: fx.u.email });
    expect(db0.ev).toEqual([{ payload: { via: "PORTAL_SESSION", requestId: reqs[0].id } }]);
    expect(db0.profile.archivedReason).toBe("portal_self");
    expect(db0.profile.disabledAt).not.toBeNull();
    expect(db0.patient).toEqual({ userId: null, portalUnlinkedUserId: fx.u.id });
  } finally {
    await cleanup(c);
  }
});

test("[CF6-SUP-E2E7] @390 W2-REV-1: con un pedido OPEN de Plataforma, la casilla responde «already» y el pedido pasa a CONFIRMED / PORTAL_SESSION sin duplicarse", async ({ browser }) => {
  test.setTimeout(150_000);
  const c = newCtx();
  try {
    const fx = await withDb(async (db) => {
      const u = await createSupAccount(db, "Previo");
      c.users.push(u);
      const a = await createSupClinic(db, "A");
      c.clinics.push(a);
      await addSupPatient(db, a, u, { futureBooking: true });
      const threadId = await createPrivacyThread(db, u.email);
      c.threads.push(threadId);
      const sa = await createArcSuperadmin(db);
      c.sas.push(sa);
      const reqId = await seedErasureRequest(db, { threadId, userId: u.id, status: "OPEN", openedByUserId: sa.id });
      return { u, threadId, sa, reqId };
    });
    const portal = await portalLogin(browser, fx.u);
    try {
      const page = portal.page;
      await page.goto("/portal/ajustes");
      await sendErasureFromSheet(page);
      await expect(page.locator('[data-deletion="archived"]')).toHaveText(DELETE_COPY.done);
      await expect(page.locator('[data-erasure="already"]')).toHaveText(DELETE_COPY.doneEraseAlready);
    } finally {
      await portal.ctx.close();
    }
    const reqs = await portalRequests(fx.u.id);
    expect(reqs).toEqual([{ id: fx.reqId, status: "CONFIRMED", identityVia: "PORTAL_SESSION", openedByUserId: fx.sa.id, threadId: fx.threadId }]);
    expect(
      await withDb((db) => db.userSecurityEvent.findMany({ where: { userId: fx.u.id, kind: "privacy.erasure.confirmed" }, select: { payload: true } }))
    ).toEqual([{ payload: { via: "PORTAL_SESSION", requestId: fx.reqId } }]);

    // La tarjeta lo cuenta por `identityVia`, no por quién lo abrió.
    const plat = await platformLogin(browser, fx.sa, `/plataforma/mensajes/${fx.threadId}`);
    try {
      const card = privacyCard(plat.page);
      await expect(card.getByText(STAGE_LABEL.confirmed, { exact: true })).toBeVisible();
      await expect(card.getByText("Lo abrió Plataforma y el titular lo confirmó desde su sesión del portal («Eliminar mi cuenta»).")).toBeVisible();
    } finally {
      await plat.ctx.close();
    }
  } finally {
    await cleanup(c);
  }
});

test("[CF6-SUP-E2E8] @390 W3-REV-1: cuenta con historial de profesional → no se suprime desde el portal (copy propio, 0 escrituras); destildando, la baja pasa", async ({ browser }) => {
  test.setTimeout(120_000);
  const c = newCtx();
  try {
    const fx = await withDb(async (db) => {
      const u = await createSupAccount(db, "Historial");
      c.users.push(u);
      const a = await createSupClinic(db, "A");
      c.clinics.push(a);
      await addSupPatient(db, a, u, { futureBooking: true });
      // C-SUP1 (c): fue profesional de un consultorio y ya no tiene membresía (el portal la deja entrar como paciente).
      await db.practitioner.create({ data: { tenantId: a.tenantId, userId: u.id } });
      return { u };
    });
    const portal = await portalLogin(browser, fx.u);
    try {
      const page = portal.page;
      await page.goto("/portal/ajustes");
      const sheet = await sendErasureFromSheet(page);
      const alert = sheet.getByRole("alert");
      await expect(alert).toHaveText(DELETE_COPY.eraseRefusedStaff);
      await expect(alert.getByRole("link", { name: "el formulario de privacidad" })).toHaveAttribute("href", "/contacto?motivo=privacidad");
      await expect(sheet.getByText(PORTAL_ACCOUNT_COPY.staff)).toHaveCount(0);
      expect(await portalRequests(fx.u.id)).toEqual([]);
      expect((await withDb((db) => db.userProfile.findUniqueOrThrow({ where: { id: fx.u.id }, select: { archivedAt: true } }))).archivedAt).toBeNull();

      // Destildar la supresión limpia el error y «Entiendo…»; la baja de BC4 sí acepta esta cuenta.
      await sheet.getByRole("checkbox", { name: DELETE_COPY.eraseCheck }).uncheck();
      await expect(sheet.getByRole("alert")).toHaveCount(0);
      const ok = sheet.getByRole("checkbox", { name: DELETE_COPY.check });
      await expect(ok).not.toBeChecked();
      await ok.check();
      await sheet.getByRole("button", { name: DELETE_COPY.send, exact: true }).click();
      await expect(page.locator('[data-deletion="archived"]')).toHaveText(DELETE_COPY.done);
      await expect(page.locator("[data-erasure]")).toHaveCount(0);
    } finally {
      await portal.ctx.close();
    }
    expect(await portalRequests(fx.u.id)).toEqual([]);
    expect((await withDb((db) => db.userProfile.findUniqueOrThrow({ where: { id: fx.u.id }, select: { archivedReason: true } }))).archivedReason).toBe(
      "portal_self"
    );
  } finally {
    await cleanup(c);
  }
});

test("[CF6-SUP-E2E9] @390 W2-REV-2: la re-aceptación de /portal/incorporacion ofrece la misma hoja con la casilla de supresión", async ({ browser }) => {
  test.setTimeout(120_000);
  const c = newCtx();
  try {
    const fx = await withDb(async (db) => {
      const u = await createSupAccount(db, "Version", { termsVersion: "2025-01-01" });
      c.users.push(u);
      const a = await createSupClinic(db, "A");
      c.clinics.push(a);
      await addSupPatient(db, a, u, { futureBooking: true });
      return { u };
    });
    const portal = await portalLogin(browser, fx.u);
    try {
      const page = portal.page;
      await page.goto("/portal/incorporacion");
      await expect(page.getByRole("heading", { level: 1, name: "Actualizamos los Términos y la Política de privacidad" })).toBeVisible();
      await expect(page.getByText("¿No estás de acuerdo con la versión nueva?")).toBeVisible();
      await sendErasureFromSheet(page);
      await expect(page.locator('[data-deletion="archived"]')).toHaveText(DELETE_COPY.done);
      await expect(page.locator('[data-erasure="requested"]')).toHaveText(DELETE_COPY.doneErase);
      await expectNoPageScrollX(page);
    } finally {
      await portal.ctx.close();
    }
    const reqs = await portalRequests(fx.u.id);
    expect(reqs).toHaveLength(1);
    c.threads.push(reqs[0].threadId);
    expect(reqs[0]).toMatchObject({ status: "CONFIRMED", identityVia: "PORTAL_SESSION", openedByUserId: null });
    // Se fue sin aceptar nada: la versión aceptada sigue siendo la vieja.
    expect(
      await withDb((db) => db.patientUserProfile.findUniqueOrThrow({ where: { userId: fx.u.id }, select: { termsVersion: true } }))
    ).toEqual({ termsVersion: "2025-01-01" });
  } finally {
    await cleanup(c);
  }
});

// ── Plataforma › Usuarios ──────────────────────────────────────────────────────────────────────────────────────────

test("[CF6-SUP-E2E10] QA C.7 (11): Plataforma › Usuarios «Archivar cuenta del portal» → «Cuenta archivada · Restaurar cuenta» → restaurar", async ({ browser }) => {
  test.setTimeout(150_000);
  const c = newCtx();
  try {
    const fx = await withDb(async (db) => {
      const u = await createSupAccount(db, "Usuarios");
      c.users.push(u);
      const a = await createSupClinic(db, "A");
      c.clinics.push(a);
      const p = await addSupPatient(db, a, u, { futureBooking: true });
      const sa = await createArcSuperadmin(db);
      c.sas.push(sa);
      return { u, p, sa };
    });
    const state = () =>
      withDb(async (db) => ({
        profile: await db.userProfile.findUniqueOrThrow({
          where: { id: fx.u.id },
          select: { archivedAt: true, archivedReason: true, disabledAt: true },
        }),
        patient: await db.patient.findUniqueOrThrow({ where: { id: fx.p.id }, select: { userId: true, portalUnlinkedUserId: true } }),
      }));

    const plat = await platformLogin(browser, fx.sa, `/plataforma/usuarios/${fx.u.id}`);
    try {
      const page = plat.page;
      await expect(page.getByText(USERS.blockTitle, { exact: true })).toBeVisible();
      await page.getByRole("button", { name: USERS.archive, exact: true }).click();
      let dlg = confirmDialog(page, USERS.archiveConfirmTitle);
      await dlg.getByRole("button", { name: USERS.archive, exact: true }).click();
      await expect(toastText(page, USERS.archivedTag)).toBeVisible();
      await expect(page.getByText(USERS.archivedToastBody)).toBeVisible();
      await expect(page.getByRole("button", { name: USERS.restore, exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: USERS.archive, exact: true })).toHaveCount(0);

      const archived = await state();
      expect(archived.profile.archivedReason).toBe("platform");
      expect(archived.profile.archivedAt).not.toBeNull();
      expect(archived.profile.disabledAt).not.toBeNull();
      expect(archived.patient).toEqual({ userId: null, portalUnlinkedUserId: fx.u.id });
      expect(
        await withDb((db) => db.platformAuditEvent.count({ where: { targetUserId: fx.u.id, action: "platform.user.portal_archive", actorId: fx.sa.id } }))
      ).toBe(1);

      await page.getByRole("button", { name: USERS.restore, exact: true }).click();
      dlg = confirmDialog(page, USERS.restoreConfirmTitle);
      await dlg.getByRole("button", { name: USERS.restore, exact: true }).click();
      await expect(toastText(page, USERS.restoredToast)).toBeVisible();
      await expect(page.getByText(USERS.restoredBody)).toBeVisible();
      await expect(page.getByRole("button", { name: USERS.archive, exact: true })).toBeVisible();
      await expect(page.getByText(USERS.archivedTag, { exact: true })).toHaveCount(0);
    } finally {
      await plat.ctx.close();
    }
    expect(await state()).toEqual({
      profile: { archivedAt: null, archivedReason: null, disabledAt: null },
      patient: { userId: fx.u.id, portalUnlinkedUserId: null },
    });
  } finally {
    await cleanup(c);
  }
});
