import { expect, test, type Locator, type Page } from "@playwright/test";
import { ownerClient } from "../helpers/tenant-factory";
import { CLINICAL_SHARE_COPY } from "../../components/clinical-share/logic";
import { FICHA_VISIBILITY_COPY } from "../../components/fichas/ficha-visibility-logic";
import { SHARE_MY_HC_COPY } from "../../components/patients/share-patient-logic";
import {
  CUSTODY_COPY,
  candidateSummary,
  custodyConfirmCopy,
  custodySuccessCopy,
} from "../../components/configuracion/panels/custody-transfer-logic";
import { SESSION_CLINICAL_UI_COPY } from "../../components/seguimiento/session-clinical-model";
import {
  HCR_RECOVERY_CODES,
  createHcrTenant,
  deleteHcrTenant,
  enableRecoveryOnlyTwoFactorFor,
  expectNoLeak,
  formatLeakCounts,
  hcrContext,
  hcrLogin,
  insertNote,
  liveGrants,
  noteIdByBody,
  passTwoFactorWithRecovery,
  sentinel,
  type HcrSession,
  type HcrTenant,
} from "./support/hcr";

/**
 * BC2 W3 · E2E (ADR-046, M32; `wip-20/bc-design-hcr.md` C-HCR1..C-HCR7, decisiones 7, 8 y 10 de Martin) · la historia
 * clínica por registro de punta a punta, con usuarios reales logueados por el /login y la UI de W3 (consultorio propio,
 * `support/hcr.ts`):
 *  - [HCR-E2E1] P1 escribe una ficha «Solo yo» → P2 no la ve → P1 la comparte con P2 → P2 la ve → P1 deja de compartir →
 *    P2 deja de verla. También a 390 (@390: ficha rápida, el selector en «Más datos»).
 *  - [HCR-E2E2] el Titular sin agenda (y la Titular que atiende) no ven el contenido clínico ajeno (decisión 7).
 *  - [HCR-E2E3] «Compartir mi historia clínica con…» (atajo AUTHOR): lo cargado y lo que venga; «Dejar de compartir» lo corta.
 *  - [HCR-E2E4] la suplente carga la sesión → «Pendiente de confirmar» → la responsable confirma (C-HCR6).
 *  - [HCR-E2E5] el Titular transfiere la historia clínica de quien se fue (2FA por código de recuperación + step-up):
 *    ve solo conteos; el destino ve la ficha (C-HCR7).
 *
 * «No la ve» = el centinela no está en pantalla, ni en el DOM, ni en NINGUNA respuesta del server que bajó al navegador
 * (`expectNoLeak`: HTML con el RSC inline, `text/x-component` de actions y navegaciones). Cada «no la ve» va con un
 * control que SÍ se ve en la misma pantalla (anti-false-green) y cada escritura se afirma en la base, no solo el toast.
 *
 * Copy: se importa de los módulos de lógica de W3 (`components/**\/…-logic.ts`, solo tipos de runtime): si la UI cambia
 * un texto, la spec lo sigue sola; si cambia un rol o una estructura, cae en el paso que lo usa.
 */
let fx: HcrTenant | null = null;

test.beforeAll(async () => {
  const db = ownerClient();
  try {
    fx = await createHcrTenant(db);
  } finally {
    await db.$disconnect();
  }
});

test.afterAll(async () => {
  const db = ownerClient();
  try {
    await deleteHcrTenant(db, fx);
  } finally {
    await db.$disconnect();
  }
});

// ── UI ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

const isNarrow = (page: Page) => (page.viewportSize()?.width ?? 1366) < 640;
const card = (page: Page, noteId: string): Locator => page.locator(`article[data-note-id="${noteId}"]`);

/** Perfil del paciente: la historia clínica es la primera pestaña y la que abre (FC-3d). */
async function openHc(page: Page, patientId: string): Promise<void> {
  await page.goto(`/pacientes/${patientId}`);
  await expect(page.getByRole("navigation", { name: "Secciones del perfil del paciente" }).getByRole("button", { name: /^Historia clínica/ })).toBeVisible();
}

/**
 * Compositor de la ficha (inline desde 640 px; abajo, «Nueva ficha» abre la ficha rápida en un Drawer). Escribe `text`
 * y devuelve el formulario sin guardar.
 */
async function composeNote(page: Page, text: string): Promise<Locator> {
  if (isNarrow(page)) {
    await page.getByRole("button", { name: "Nueva ficha" }).filter({ visible: true }).click();
    const form = page.getByRole("dialog", { name: "Nueva ficha" });
    const quick = form.locator("[data-ficha-quick-text]");
    await expect(quick).toBeVisible();
    await quick.fill(text);
    return form;
  }
  const form = page.locator('[data-hc-composer="inline"]');
  await expect(form).toBeVisible();
  // El textarea del SSR se cambia por el editor con formato al enfocarlo (FC-3a).
  await form.getByRole("textbox", { name: "Ficha", exact: true }).click();
  const editor = form.locator('[contenteditable="true"][role="textbox"]');
  await editor.click();
  await page.keyboard.type(text);
  return form;
}

/**
 * Decisión 8: la ficha nueva nace «Solo yo». El selector (`components/clinical-share/visibility-selector.tsx`: radiogroup
 * «Quién la ve») puede estar plegado: en la rápida va en «Más datos» (§E U-FICHA); en el inline, detrás del botón
 * compacto «Quién la ve: Solo yo» o de «Agregar título y diagnósticos». Se abre lo que haga falta, sin elegir nada.
 */
async function expectComposerPrivate(form: Locator): Promise<void> {
  const group = form.getByRole("radiogroup", { name: CLINICAL_SHARE_COPY.legend("NOTE") });
  // Inline: el botón compacto «Quién la ve: Solo yo» (`FichaVisibilityToggle`) dice el valor antes de abrir.
  const toggle = form.getByTestId("ficha-visibility-toggle");
  if ((await toggle.count()) > 0) await expect(toggle).toContainText(`${FICHA_VISIBILITY_COPY.legend}: ${FICHA_VISIBILITY_COPY.onlyMe}`);
  const openers = [
    form.getByTestId("ficha-quick-more"),
    toggle,
    form.getByRole("button", { name: FICHA_VISIBILITY_COPY.change, exact: true }),
    form.getByRole("button", { name: "Agregar título y diagnósticos" }),
  ];
  for (const opener of openers) {
    if (await group.isVisible()) break;
    if ((await opener.count()) === 0 || !(await opener.first().isVisible())) continue;
    // Abre con `aria-expanded`: nunca se re-clickea uno ya abierto (lo cerraría). El selector puede bajar diferido.
    if ((await opener.first().getAttribute("aria-expanded")) === "true") continue;
    await opener.first().click();
    await group.waitFor({ state: "visible", timeout: 5_000 }).catch(() => {});
  }
  await expect(group).toBeVisible();
  await expect(group.getByRole("radio", { name: CLINICAL_SHARE_COPY.private, exact: true })).toBeChecked();
  await expect(group.getByRole("radio", { name: CLINICAL_SHARE_COPY.sharedWith("NOTE"), exact: true })).not.toBeChecked();
}

/**
 * Línea «quién la ve» de una ficha raíz (`FichaVisibilityLine`, `data-testid="ficha-visibility"`): adentro de la tarjeta o
 * pegada después de ella (U-FICHA decide dónde va; las dos formas quedan cubiertas, nunca la de OTRA ficha).
 */
const visibilityLine = (page: Page, noteId: string): Locator =>
  page.locator(
    `article[data-note-id="${noteId}"] [data-testid="ficha-visibility"], article[data-note-id="${noteId}"] + [data-testid="ficha-visibility"]`
  );

/** «Quién la ve» de una ficha guardada → Modal «Quién ve esta ficha» con el panel de U-VIS. */
async function openNoteSharing(page: Page, noteId: string): Promise<Locator> {
  await expect(card(page, noteId)).toBeVisible();
  // ZB-16: el nombre accesible ahora incluye la ficha («Quién ve la ficha «…»»): se busca por testid.
  await visibilityLine(page, noteId).getByTestId("ficha-visibility-manage").click();
  const dialog = page.getByRole("dialog", { name: FICHA_VISIBILITY_COPY.manageTitle });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** `useConfirm` (role dialog con el título como nombre): aceptar. */
async function acceptConfirm(page: Page, title: string, confirmLabel: string): Promise<void> {
  const d = page.getByRole("dialog", { name: title });
  await expect(d).toBeVisible();
  await d.getByRole("button", { name: confirmLabel, exact: true }).click();
  await expect(d).toHaveCount(0);
}

async function closeAll(...sessions: (HcrSession | null)[]): Promise<void> {
  for (const s of sessions) await s?.ctx.close().catch(() => {});
}

// ── [HCR-E2E1] por registro ───────────────────────────────────────────────────────────────────────────────────────

async function perRecordFlow(viewport: { width: number; height: number } | null, browser: import("@playwright/test").Browser): Promise<void> {
  const f = fx!;
  const S = sentinel("note", "p1");
  // Control de P2: una ficha SUYA en el mismo paciente. Si su línea de tiempo no cargó, el «no la ve» sería vacío.
  const control = sentinel("control", "p2");
  const controlId = await insertNote(f, f.p2, { title: "Control de P2", body: `Control ${control}` });

  let a: HcrSession | null = null;
  let b: HcrSession | null = null;
  try {
    // P1 escribe la ficha: nace «Solo yo».
    a = await hcrLogin(browser, f.p1, viewport);
    await openHc(a.page, f.patient.id);
    const form = await composeNote(a.page, `Evolución rodilla: ${S}`);
    await expectComposerPrivate(form);
    await form.getByRole("button", { name: "Guardar ficha" }).click();
    await expect(a.page.getByText("Ficha guardada", { exact: true })).toBeVisible();
    const note = await noteIdByBody(f, S);
    expect(note.authorPractitionerId).toBe(f.p1.practitionerId);
    await expect(card(a.page, note.id)).toContainText(S);
    expect(await liveGrants(f, { scope: "NOTE", granteePractitionerId: f.p2.practitionerId, noteId: note.id })).toEqual([]);

    // P2 (datos `full` por su turno) NO la ve; ve la suya.
    b = await hcrLogin(browser, f.p2, viewport);
    b.leaks.reset();
    await openHc(b.page, f.patient.id);
    await expect(card(b.page, controlId)).toContainText(control);
    await expect(card(b.page, note.id)).toHaveCount(0);
    await expectNoLeak(b, [S, f.departedNote.sentinel]);

    // P1 la comparte con P2 («Compartir con…» → casilla → «Compartir»).
    let dialog = await openNoteSharing(a.page, note.id);
    await dialog.getByRole("button", { name: CLINICAL_SHARE_COPY.shareOpen, exact: true }).click();
    await dialog.getByRole("checkbox", { name: f.p2.fullName }).check();
    await dialog.getByRole("button", { name: CLINICAL_SHARE_COPY.shareSubmit, exact: true }).click();
    await expect(a.page.getByText(CLINICAL_SHARE_COPY.sharedToast(1, "NOTE"), { exact: true })).toBeVisible();
    const grants = await liveGrants(f, { scope: "NOTE", granteePractitionerId: f.p2.practitionerId, noteId: note.id });
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({ authorPractitionerId: f.p1.practitionerId, source: "MANUAL" });
    await expect(dialog.getByRole("list", { name: CLINICAL_SHARE_COPY.sharedWith("NOTE") })).toContainText(f.p2.fullName);

    // P2 la ve, con quién la escribió.
    await openHc(b.page, f.patient.id);
    await expect(card(b.page, note.id)).toContainText(S);
    await expect(visibilityLine(b.page, note.id).getByTestId("ficha-shared-by")).toHaveText(FICHA_VISIBILITY_COPY.sharedBy);
    // Es de otro autor: P2 no la puede compartir.
    await expect(visibilityLine(b.page, note.id).getByTestId("ficha-visibility-manage")).toHaveCount(0);

    // P1 deja de compartir (`useConfirm` ANTES del await).
    await dialog.getByRole("button", { name: CLINICAL_SHARE_COPY.stopSharingWith(f.p2.fullName) }).click();
    const stop = CLINICAL_SHARE_COPY.stopConfirm(f.p2.fullName, "NOTE");
    await acceptConfirm(a.page, stop.title, stop.confirmLabel ?? CLINICAL_SHARE_COPY.stopSharing);
    await expect(a.page.getByText(CLINICAL_SHARE_COPY.stopped(f.p2.fullName), { exact: true })).toBeVisible();
    expect(await liveGrants(f, { scope: "NOTE", granteePractitionerId: f.p2.practitionerId, noteId: note.id })).toEqual([]);
    const db = ownerClient();
    try {
      // Se revoca, nunca se borra (C-HCR5).
      const row = await db.clinicalAccessGrant.findUniqueOrThrow({ where: { id: grants[0].id }, select: { revokedAt: true, revokedByUserId: true } });
      expect(row.revokedAt).not.toBeNull();
      expect(row.revokedByUserId).toBe(f.p1.id);
    } finally {
      await db.$disconnect();
    }
    dialog = a.page.getByRole("dialog", { name: FICHA_VISIBILITY_COPY.manageTitle });
    await expect(dialog.getByText(CLINICAL_SHARE_COPY.empty("NOTE"))).toBeVisible();

    // P2 deja de verla (recarga completa: lo que baja de nuevo tampoco la trae).
    b.leaks.reset();
    await openHc(b.page, f.patient.id);
    await expect(card(b.page, controlId)).toContainText(control);
    await expect(card(b.page, note.id)).toHaveCount(0);
    await expectNoLeak(b, [S]);
  } finally {
    await closeAll(a, b);
  }
}

test("[HCR-E2E1] ficha «Solo yo» → P2 no la ve → compartida con P2 → la ve → dejar de compartir → no la ve", async ({ browser, page }) => {
  test.setTimeout(180_000);
  await perRecordFlow(page.viewportSize(), browser);
});

test("@390 [HCR-E2E1] (ficha rápida) «Solo yo» en «Más datos» → compartir → dejar de compartir", async ({ browser, page }) => {
  test.setTimeout(180_000);
  await perRecordFlow(page.viewportSize(), browser);
});

// ── [HCR-E2E2] el Titular no ve HC ajena ──────────────────────────────────────────────────────────────────────────

test("[HCR-E2E2] el Titular sin agenda y la Titular que atiende ven los datos del paciente, nunca su historia clínica ajena", async ({ browser }) => {
  test.setTimeout(180_000);
  const f = fx!;
  const S = sentinel("note", "p1");
  await insertNote(f, f.p1, { title: "Ficha de Paula", body: `Lumbalgia. ${S}` });
  const fullName = `${f.patient.firstName} ${f.patient.lastName}`;

  let t: HcrSession | null = null;
  let o: HcrSession | null = null;
  try {
    // Titular sin agenda: nivel `admin` (datos administrativos), cero HC (C-HCR10).
    t = await hcrLogin(browser, f.ownerNoAgenda, null);
    t.leaks.reset();
    await t.page.goto(`/pacientes/${f.patient.id}`);
    await expect(t.page.getByText(fullName).first()).toBeVisible();
    await expectNoLeak(t, [S, f.departedNote.sentinel]);

    // Titular que atiende: datos `full` (supervisa), pero la HC es de quien la escribe (decisión 7).
    o = await hcrLogin(browser, f.ownerAttending, null);
    o.leaks.reset();
    await openHc(o.page, f.patient.id);
    await expect(o.page.getByText(fullName).first()).toBeVisible();
    // Ninguna ficha: las dos que hay son de Paula y de quien se fue. (El aviso C-HCR4 «hay historia de otros» depende
    // de `hasHiddenHistory`, handoff de U-FICHA al integrador W3: no se afirma acá; ver HCR-E2E-H2.)
    await expect(o.page.locator("article[data-note-id]")).toHaveCount(0);
    await expectNoLeak(o, [S, f.departedNote.sentinel]);
  } finally {
    await closeAll(t, o);
  }
});

// ── [HCR-E2E3] «Compartir mi historia clínica con…» (atajo AUTHOR) ─────────────────────────────────────────────────

test("[HCR-E2E3] «Compartir mi historia clínica con…»: P2 ve lo cargado y lo que venga; «Dejar de compartir» lo corta", async ({ browser }) => {
  test.setTimeout(180_000);
  const f = fx!;
  const before = sentinel("note", "p1");
  const beforeId = await insertNote(f, f.p1, { title: "Antes del atajo", body: `Cargada antes. ${before}`, hoursAgo: 2 });
  const control = sentinel("control", "p2");
  const controlId = await insertNote(f, f.p2, { title: "Control de P2", body: `Control ${control}` });

  let a: HcrSession | null = null;
  let b: HcrSession | null = null;
  try {
    b = await hcrLogin(browser, f.p2, null);
    b.leaks.reset();
    await openHc(b.page, f.patient.id);
    await expect(card(b.page, controlId)).toContainText(control);
    await expectNoLeak(b, [before]);

    // P1 comparte SU historia clínica de este paciente con P2.
    a = await hcrLogin(browser, f.p1, null);
    await a.page.goto(`/pacientes/${f.patient.id}`);
    await a.page.getByRole("button", { name: SHARE_MY_HC_COPY.trigger, exact: true }).click();
    const panel = a.page.getByRole("dialog", { name: SHARE_MY_HC_COPY.title });
    await expect(panel).toBeVisible();
    await expect(panel.getByText(SHARE_MY_HC_COPY.onlyMe)).toBeVisible();
    await panel.getByRole("group", { name: SHARE_MY_HC_COPY.addLegend }).getByRole("checkbox", { name: f.p2.fullName }).check();
    await panel.getByRole("button", { name: SHARE_MY_HC_COPY.share, exact: true }).click();
    await expect(panel.getByRole("status").filter({ hasText: SHARE_MY_HC_COPY.done })).toBeVisible();
    const author = await liveGrants(f, { scope: "AUTHOR", granteePractitionerId: f.p2.practitionerId });
    expect(author).toHaveLength(1);
    expect(author[0]).toMatchObject({ authorPractitionerId: f.p1.practitionerId, source: "MANUAL" });
    await expect(panel.getByRole("region", { name: SHARE_MY_HC_COPY.sharedWith })).toContainText(f.p2.fullName);

    // «Lo que venga»: una ficha de P1 cargada DESPUÉS de compartir.
    const after = sentinel("note", "p1");
    const afterId = await insertNote(f, f.p1, { title: "Después del atajo", body: `Cargada después. ${after}`, hoursAgo: 0.5 });
    await openHc(b.page, f.patient.id);
    await expect(card(b.page, beforeId)).toContainText(before);
    await expect(card(b.page, afterId)).toContainText(after);

    // P1 deja de compartir con P2 (D-HCR-2: sin registros sueltos, un solo diálogo).
    await panel.getByRole("button", { name: `${SHARE_MY_HC_COPY.revoke} con ${f.p2.fullName}` }).click();
    await acceptConfirm(a.page, `¿Dejar de compartir tu historia clínica con ${f.p2.fullName}?`, SHARE_MY_HC_COPY.revoke);
    await expect(panel.getByText(SHARE_MY_HC_COPY.onlyMe)).toBeVisible();
    expect(await liveGrants(f, { scope: "AUTHOR", granteePractitionerId: f.p2.practitionerId })).toEqual([]);

    b.leaks.reset();
    await openHc(b.page, f.patient.id);
    await expect(card(b.page, controlId)).toContainText(control);
    await expectNoLeak(b, [before, after]);
  } finally {
    await closeAll(a, b);
  }
});

// ── [HCR-E2E4] suplente → «Pendiente de confirmar» → confirma la responsable ───────────────────────────────────────

test("[HCR-E2E4] la suplente carga la sesión → «Pendiente de confirmar» → la responsable del plan la confirma", async ({ browser }) => {
  test.setTimeout(180_000);
  const f = fx!;
  const S = sentinel("session", "sub");
  const url = `/seguimiento/${f.subSessionId}`;
  const notesBox = (page: Page) => page.getByPlaceholder("Cómo respondió, observaciones, próximos pasos…");

  let s: HcrSession | null = null;
  let a: HcrSession | null = null;
  let b: HcrSession | null = null;
  try {
    // La suplente escribe lo de SU sesión.
    s = await hcrLogin(browser, f.sub, null);
    await s.page.goto(url);
    await notesBox(s.page).fill(`Toleró bien la carga. ${S}`);
    await s.page.getByTestId("session-notes-save").click();
    await expect(s.page.getByText("Anotaciones guardadas", { exact: true })).toBeVisible();
    const db = ownerClient();
    try {
      const row = await db.session.findUniqueOrThrow({
        where: { id: f.subSessionId },
        select: { notes: true, clinicalAuthorPractitionerId: true, clinicalConfirmedAt: true },
      });
      expect(row.notes).toContain(S);
      expect(row.clinicalAuthorPractitionerId).toBe(f.sub.practitionerId);
      expect(row.clinicalConfirmedAt).toBeNull();
    } finally {
      await db.$disconnect();
    }
    await s.page.reload();
    await expect(s.page.getByText(SESSION_CLINICAL_UI_COPY.pendingTag, { exact: true }).first()).toBeVisible();
    await expect(s.page.getByText(SESSION_CLINICAL_UI_COPY.pendingHintAuthor)).toBeVisible();
    // Nunca se confirma a sí misma.
    await expect(s.page.getByRole("button", { name: SESSION_CLINICAL_UI_COPY.confirm, exact: true })).toHaveCount(0);

    // P2 (datos del paciente, no es del equipo del plan) abre la sesión: no ve lo clínico.
    b = await hcrLogin(browser, f.p2, null);
    b.leaks.reset();
    await b.page.goto(url);
    await expect(b.page.getByRole("heading", { level: 1 })).toContainText(f.patient.lastName);
    await expectNoLeak(b, [S]);

    // La responsable lo ve y confirma (sin `useConfirm`: no es destructivo).
    a = await hcrLogin(browser, f.p1, null);
    await a.page.goto(url);
    await expect(notesBox(a.page)).toHaveValue(new RegExp(S));
    await expect(a.page.getByText(SESSION_CLINICAL_UI_COPY.pendingTag, { exact: true }).first()).toBeVisible();
    // ZB-9 (ZG): el equipo lee quién la cargó (`clinicalAuthorName`); el genérico queda para cuando el server no lo manda.
    await expect(a.page.getByText(SESSION_CLINICAL_UI_COPY.pendingHintTeamBy(f.sub.fullName))).toBeVisible();
    await a.page.getByRole("button", { name: SESSION_CLINICAL_UI_COPY.confirm, exact: true }).click();
    await expect(a.page.getByText(SESSION_CLINICAL_UI_COPY.confirmed, { exact: true })).toBeVisible();
    const db2 = ownerClient();
    try {
      const row = await db2.session.findUniqueOrThrow({
        where: { id: f.subSessionId },
        select: { clinicalConfirmedAt: true, clinicalConfirmedByPractitionerId: true, clinicalConfirmedByUserId: true },
      });
      expect(row.clinicalConfirmedAt).not.toBeNull();
      expect(row.clinicalConfirmedByPractitionerId).toBe(f.p1.practitionerId);
      expect(row.clinicalConfirmedByUserId).toBe(f.p1.id);
    } finally {
      await db2.$disconnect();
    }
    await a.page.reload();
    await expect(a.page.getByText(SESSION_CLINICAL_UI_COPY.pendingTag, { exact: true })).toHaveCount(0);
  } finally {
    await closeAll(s, a, b);
  }
});

// ── [HCR-E2E5] custodia (último: le da a P2 la historia de quien se fue) ──────────────────────────────────────────

test("[HCR-E2E5] el Titular transfiere la historia clínica de quien se fue (2FA): ve solo conteos; el destino la ve", async ({ browser }) => {
  test.setTimeout(180_000);
  const f = fx!;
  const D = f.departedNote.sentinel;

  let t: HcrSession | null = null;
  let b: HcrSession | null = null;
  try {
    // Antes: nadie la ve en la app (PA-13 / C-HCR7).
    b = await hcrLogin(browser, f.p2, null);
    b.leaks.reset();
    await openHc(b.page, f.patient.id);
    await expect(card(b.page, f.departedNote.id)).toHaveCount(0);
    await expectNoLeak(b, [D]);

    // El Titular con sesión hecha: se le prende la 2FA y la app la pide al entrar (código de recuperación → cookies de
    // sesión y de step-up de 10'; la transferencia pasa `requireStepUp` sin el modal).
    t = await hcrLogin(browser, f.ownerNoAgenda, null);
    await enableRecoveryOnlyTwoFactorFor(f.ownerNoAgenda.id);
    // GA SET-1 (§2.2): «Historia clínica de quien ya no atiende» se mudó de Usuarios a «Acceso a la historia clínica»
    // (`acceso-hc#custodia`).
    await t.page.goto("/configuracion?tab=acceso-hc");
    await passTwoFactorWithRecovery(t.page, HCR_RECOVERY_CODES[0]);
    await expect(t.page).toHaveURL(/tab=acceso-hc/);
    t.leaks.reset();
    await t.page.reload();

    const section = t.page.getByRole("region", { name: CUSTODY_COPY.eyebrow });
    await expect(section).toBeVisible({ timeout: 20_000 });
    const row = section.getByRole("listitem").filter({ hasText: f.departed.fullName });
    await expect(row).toContainText(candidateSummary({ patients: 1 }));
    await row.getByLabel(CUSTODY_COPY.recipientLabel).selectOption({ label: f.p2.fullName });
    await row.getByRole("button", { name: CUSTODY_COPY.transfer, exact: true }).click();
    const confirmCopy = custodyConfirmCopy(
      { practitionerId: f.departed.practitionerId, name: f.departed.fullName, patients: 1, custodians: [] },
      { practitionerId: f.p2.practitionerId, name: f.p2.fullName }
    );
    // C-CZP6 (ZG-4 de CZ): la action de custodia (`transferClinicalCustody`, POST a /configuracion con `next-action`)
    // se espera ENTERA, cuerpo incluido, antes de `expectNoLeak`. Con la máquina cargada su body (resultado + RSC
    // revalidado) seguía bajando cuando `expectNoLeak` miró, y el guard la marcó «sin inspeccionar» sin que hubiera fuga.
    // Se reconoce por los dos ids del payload: otra action de la página (latido, avisos) no los lleva.
    const custodyAction = t.page.waitForResponse(
      (r) => {
        const req = r.request();
        const body = req.postData() ?? "";
        return (
          req.method() === "POST" &&
          req.headers()["next-action"] !== undefined &&
          body.includes(f.departed.practitionerId) &&
          body.includes(f.p2.practitionerId)
        );
      },
      { timeout: 30_000 }
    );
    // Si algo antes falla, que la espera pendiente no salga como rechazo sin manejar; el `await` de abajo igual lo ve.
    custodyAction.catch(() => {});
    await acceptConfirm(t.page, confirmCopy.title, confirmCopy.confirmLabel);
    const custodyResponse = await custodyAction;
    expect(custodyResponse.status(), "action de custodia").toBe(200);
    // ZG-4 de CF6a: acá no se espera el cuerpo desde Chromium (`custodyResponse.finished()` no resolvía nunca y
    // `.text()` tiraba «No data found for resource»). Desde QF-HCR (ZG-5) el harness lee el cuerpo de la action en Node
    // antes de entregarlo (`watchLeaks`: `route.fetch` + `fulfill`), así que `expectNoLeak` lo inspecciona entero. La
    // espera queda en el 200 de arriba más el copy de éxito de abajo, que solo sale con el resultado ya leído por el
    // cliente.
    await expect(t.page.getByText(custodySuccessCopy({ patients: 1, created: 1, superseded: 0 }, f.departed.fullName, f.p2.fullName))).toBeVisible();

    const custody = await liveGrants(f, { scope: "CUSTODY", granteePractitionerId: f.p2.practitionerId });
    expect(custody).toHaveLength(1);
    expect(custody[0]).toMatchObject({ authorPractitionerId: f.departed.practitionerId, source: "CUSTODY_TRANSFER" });
    // El Titular vio nombres y conteos, nunca el contenido (C-HCR7).
    await expectNoLeak(t, [D]);

    // El destino la ve, como suya a cargo.
    b.leaks.reset();
    await openHc(b.page, f.patient.id);
    await expect(card(b.page, f.departedNote.id)).toContainText(D);
    await expect(visibilityLine(b.page, f.departedNote.id).getByTestId("ficha-shared-by")).toHaveText(FICHA_VISIBILITY_COPY.custodyOf(f.departed.fullName));
  } finally {
    await closeAll(t, b);
  }
});

// ── [CF6D-HCR1..2] el propio harness (ZG-5 de CF6a, QF-HCR) ─────────────────────────────────────────────────────────

/**
 * [CF6D-HCR1] Un cuerpo que no se puede leer NO es un cuerpo limpio: con la lectura simulada que falla (lo que Chromium
 * hacía con casi todos los RSC y actions: «No data found for resource») o que no termina, `expectNoLeak` tiene que caer,
 * aunque el centinela no esté en ningún lado. Antes la que fallaba se contaba como «» y daba verde. `/login` es pública:
 * no hace falta sesión.
 */
for (const mode of ["fail", "hang"] as const) {
  test(`[CF6D-HCR1] una lectura que ${mode === "fail" ? "falla" : "no termina"} hace fallar expectNoLeak (no se saltea)`, async ({ browser }) => {
    const s = await hcrContext(browser, null, { simulateUnreadable: mode, guardMs: 1_000 });
    try {
      s.leaks.reset();
      // El documento no se puede leer: el harness corta el pedido y la navegación falla (como fallaría sin el harness).
      await s.page.goto("/login", { timeout: 15_000 }).catch(() => {});
      expect(s.leaks.uninspected().length, "lecturas sin inspeccionar registradas").toBeGreaterThan(0);
      expect(s.leaks.counts().document).toEqual({ inspected: 0, uninspected: expect.any(Number) });
      await expect(expectNoLeak(s, [sentinel("harness", "hcr1")])).rejects.toThrow(/sin inspeccionar/);
    } finally {
      await closeAll(s);
    }
  });
}

/**
 * [CF6D-HCR2] El harness lee de verdad el documento, los RSC y las actions (antes, casi ningún RSC ni action), y lo que
 * lee trae los datos de la página: el centinela de una ficha PROPIA de P1 tiene que aparecer en el RSC de la navegación
 * del cliente y en la action de la búsqueda de la timeline (`getPatientTimeline`). Si el harness no mirara esos cuerpos,
 * un «no la ve» de otra ficha daría verde sin haberlos mirado.
 */
test("[CF6D-HCR2] el harness inspecciona documento, RSC y actions (conteo por tipo) y ve en ellos los datos de la página", async ({ browser }) => {
  test.setTimeout(120_000);
  const f = fx!;
  const S = sentinel("own", "p1");
  const noteId = await insertNote(f, f.p1, { title: "Propia de P1 (harness)", body: `Control del harness ${S}` });
  let a: HcrSession | null = null;
  try {
    a = await hcrLogin(browser, f.p1, null);
    a.leaks.reset();
    // Documento: la lista. RSC: el clic al perfil es una navegación del cliente (`<Link>`).
    await a.page.goto("/pacientes");
    await a.page.locator(`a[href="/pacientes/${f.patient.id}"]`).first().click();
    await a.page.waitForURL(new RegExp(`/pacientes/${f.patient.id}`));
    await expect(card(a.page, noteId)).toContainText(S);
    // Action: la búsqueda de la timeline vuelve a leer la primera página por `getPatientTimeline`.
    const search = a.page.waitForResponse((r) => r.request().headers()["next-action"] !== undefined && (r.request().postData() ?? "").includes(S), {
      timeout: 30_000,
    });
    search.catch(() => {});
    await a.page.getByRole("searchbox", { name: "Buscar en las fichas" }).fill(S);
    expect((await search).status(), "action de la búsqueda").toBe(200);
    await expect(card(a.page, noteId)).toContainText(S);
    await a.page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {});

    const entries = await a.leaks.entries();
    const counts = a.leaks.counts();
    console.log(`[CF6D-HCR2] ${formatLeakCounts(counts)}`);
    expect(a.leaks.uninspected(), "sin inspeccionar").toEqual([]);
    expect(counts.document.inspected, "documentos leídos").toBeGreaterThan(0);
    expect(counts.rsc.inspected, "RSC leídos").toBeGreaterThan(0);
    expect(counts.action.inspected, "actions leídas").toBeGreaterThan(0);
    // Control positivo: lo leído trae la ficha (el chequeo de centinelas mira bytes de verdad, no cuerpos vacíos).
    expect(entries.some((e) => e.kind === "rsc" && e.body.includes(S)), "la ficha en el RSC del perfil").toBe(true);
    expect(entries.some((e) => e.kind === "action" && e.body.includes(S)), "la ficha en la action de la búsqueda").toBe(true);
  } finally {
    await closeAll(a);
  }
});
