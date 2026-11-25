import { resolve } from "node:path";
import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import { addInsurer, ownerClient, uniqueSuffix } from "../helpers/tenant-factory";
import { IMPORT_COPY, IMPORT_ERROR_COPY, IMPORT_INSURER_COPY } from "../../lib/patient-import/copy";
import { COMMIT_COPY } from "../../components/patients/import/commit/commit-copy";
import { REVIEW_COPY } from "../../components/patients/import/review/review-logic";
import { arAt, arDay } from "./support/cf";
import { E2E_STATE_DIR } from "./support/e2e-constants.mjs";
import { expectNoLeak, hcrContext, type HcrSession } from "./support/hcr";
import { mb2Page } from "./support/mb2";
import { cleanupPp, ppOwnIp } from "./support/pp-e2e-a";
import {
  confirmDialog,
  createImpTenant,
  csvFile,
  deleteImpTenant,
  drappCsv,
  freshDnis,
  impLogin,
  uploadImport,
  type ImpTenant,
} from "./support/imp";
import {
  arDdMm,
  arDdMmYyyy,
  cf6dPortalLogin,
  cf6dSentinel,
  countActions,
  createCf6dPortalUser,
  expectNoHorizontalScroll,
  readDownload,
  reportRows,
} from "./support/cf6d";

/**
 * CF6d · QF-E2E-A (W4) · «Importar pacientes» con la nota por fila, «No importar», «Aplicar a todas» y «Ya importados»
 * (§37.7 QA 1-4, Anexo D: C-QF-IMP1/2/3/5/7/8/9/10, C-QF-NOTE2/3/5/8) contra `next build && next start` + el Docker
 * local + el GoTrue falso. Datos sintéticos (apellidos «Cfseisd …», DNI fuera del rango del archivo grande).
 *
 *   [CF6D-E2E1] subir → «Aplicar a todas: Dejar como texto» (UN llamado; «Cancelar» no llama; cambiar un grupo después
 *   queda y sobrevive a recargar) → nota en la líder de un NEW y en una fila de un conflicto → «No importar» en 3 NEW (la
 *   barra los descuenta) → confirmar → reporte «Con nota: Sí» sin el texto → perfil «Editada por <Titular> · dd/mm» →
 *   la Secretaria la edita → «Editada por <Secretaria>» → el texto no llega a la agenda, el drawer del turno, Recepción,
 *   Reportes, la lista de Pacientes ni al portal del paciente vinculado (DOM y cuerpos de respuesta, `support/hcr.ts`).
 *   [CF6D-E2E2] subir el MISMO archivo: banner con la fecha AR del lote, pestaña «Ya importados» con «No importar»
 *   precargado, «Completar vacíos» completa sin pisar, una nota sobre una ficha que ya tiene la suya no la reemplaza
 *   (NOTE_KEPT), y la barra cuenta bien en cada paso.
 *   [CF6D-E2E5] la revisión y las obras sociales a 390 sin scroll horizontal (handoffs QF-UC 6 y QF-UR 8).
 *
 * Consultorio propio (Clínica · Kinesiología) con Titular y Secretaria, armado con la factory y borrado al final.
 * Serial: un consultorio tiene UNA importación abierta a la vez y el segundo test usa lo que confirmó el primero.
 */

const TAG = "Cfseisd";

function tabsNav(page: Page): Locator {
  return page.getByRole("navigation", { name: REVIEW_COPY.tabsLabel });
}

async function openTab(page: Page, label: RegExp): Promise<void> {
  const link = tabsNav(page).getByRole("link", { name: label });
  await link.click();
  await expect(link).toHaveAttribute("aria-current", "page");
}

const row = (page: Page, n: number) => page.locator(`tr[data-row="${n}"]`);
const readyBar = (page: Page) => page.locator('[data-state="ready"]');

/** La línea de la barra de confirmar, armada a mano (no con `COMMIT_COPY.readyLine`: el test no copia la lógica). */
async function expectReadyLine(page: Page, line: string): Promise<void> {
  await expect(readyBar(page).locator("strong").first()).toHaveText(line, { timeout: 15_000 });
}

/** Nota de una fila de la revisión: «Nota» → Drawer → escribir → «Guardar» → «Con nota». */
async function writeRowNote(page: Page, n: number, text: string, opts: { expectMatchHasNote?: boolean } = {}): Promise<void> {
  await row(page, n).getByRole("button", { name: REVIEW_COPY.noteAria(n) }).click();
  const drawer = page.getByRole("dialog", { name: "Nota del consultorio" });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByText("Nota interna del equipo: el paciente no la ve. No es historia clínica: lo clínico va en las fichas.")).toBeVisible();
  await expect(drawer.getByText("0 / 2.000")).toBeVisible();
  await expect(drawer.getByRole("button", { name: "Guardar" })).toBeDisabled();
  if (opts.expectMatchHasNote) await expect(drawer.getByText("Ya tiene una nota del consultorio: la tuya no la reemplaza")).toBeVisible();
  await drawer.getByRole("textbox").fill(text);
  await expect(drawer.getByText(`${[...text.trim()].length} / 2.000`)).toBeVisible();
  // Dirty-guard: Esc con texto pregunta; «Seguir editando» deja el Drawer abierto con lo escrito.
  await page.keyboard.press("Escape");
  const ask = page.getByRole("dialog", { name: "¿Descartar los cambios?" });
  await expect(ask).toBeVisible();
  await ask.getByRole("button", { name: "Seguir editando" }).click();
  await expect(drawer.getByRole("textbox")).toHaveValue(text);
  await drawer.getByRole("button", { name: "Guardar" }).click();
  await expect(drawer).toBeHidden({ timeout: 15_000 });
  await expect(row(page, n).getByText(REVIEW_COPY.hasNote)).toBeVisible({ timeout: 15_000 });
}

/** «No importar» en la fila del paciente (C-QF-IMP9) y la pastilla. */
async function discardRow(page: Page, n: number): Promise<void> {
  await row(page, n).getByRole("button", { name: /^No importar · / }).click();
  await expect(row(page, n).getByText(REVIEW_COPY.discarded)).toBeVisible({ timeout: 15_000 });
}

test.describe("[CF6D-E2E] Importar: nota del consultorio, «No importar», «Aplicar a todas» y «Ya importados»", () => {
  test.describe.configure({ mode: "serial" });
  test.setTimeout(300_000);
  let db: PrismaClient;
  let fx: ImpTenant | null = null;
  let ownerCtx: BrowserContext;
  let page: Page;
  const portalEmail = `cf6d-imp-portal-${uniqueSuffix().replace(/[^a-z0-9]/gi, "")}@test.local`.toLowerCase();

  const dnis = freshDnis(6);
  // A, E: NEW con Galeno · B, C, D: NEW con una mutual (los tres «No importar») · F1/F2: mismo DNI, otra persona
  // (conflicto del ARCHIVO) · H: sin nombre (ERROR, nunca lleva «Nota»).
  const FILE_ROWS = [
    { firstName: "Ana", lastName: `${TAG} Alfa`, identification: dnis[0], dob: "1980-05-17", phones: "+5491140000001", financiers: "Galeno", id: "cf6d-a" },
    { firstName: "Bruno", lastName: `${TAG} Bravo`, identification: dnis[1], dob: "1981-06-18", phones: "+5491140000002", financiers: "Mutual Cfseisd Prueba", id: "cf6d-b" },
    { firstName: "Celia", lastName: `${TAG} Charlie`, identification: dnis[2], dob: "1982-07-19", phones: "+5491140000003", financiers: "Mutual Cfseisd Prueba", id: "cf6d-c" },
    { firstName: "Dario", lastName: `${TAG} Delta`, identification: dnis[3], dob: "1983-08-20", phones: "+5491140000004", financiers: "Mutual Cfseisd Prueba", id: "cf6d-d" },
    { firstName: "Elsa", lastName: `${TAG} Eco`, identification: dnis[4], dob: "1980-05-17", phones: "+5491140000005", financiers: "Galeno", id: "cf6d-e" },
    { firstName: "Fabio", lastName: `${TAG} Foxtrot`, identification: dnis[5], dob: "1970-01-02", phones: "+5491140000006", id: "cf6d-f1" },
    { firstName: "Gala", lastName: "Otraperso Golf", identification: dnis[5], dob: "1990-03-04", phones: "+5491140000007", id: "cf6d-f2" },
    { firstName: "", lastName: `${TAG} Hotel`, identification: "", dob: "", phones: "", id: "cf6d-h" },
  ];
  const CSV = drappCsv(FILE_ROWS);

  // Las notas (centinelas: texto que no puede aparecer por casualidad en ninguna pantalla ni respuesta).
  const noteA = cf6dSentinel("A");
  const noteF = cf6dSentinel("F1");
  const noteSec = cf6dSentinel("SECRETARIA");
  const noteKept = cf6dSentinel("KEPT");
  const shared = { batch1: "", committedAt: new Date(0), patientA: "", patientE: "", patientF1: "", ePhone: "" };

  /**
   * Número de fila de cada paciente del archivo, por el id externo (`PatientImportRow.externalId` = columna `id` de
   * drapp; está también en las filas ERROR) y, si faltara, por el apellido normalizado. Devuelve `apellido → fila`.
   */
  async function rowNumbers(batchId: string): Promise<Record<string, number>> {
    const rows = await db.patientImportRow.findMany({ where: { batchId }, select: { rowNumber: true, externalId: true, data: true } });
    const out: Record<string, number> = {};
    for (const fr of FILE_ROWS) {
      const hit =
        rows.find((r) => r.externalId === fr.id) ??
        rows.find((r) => ((r.data ?? {}) as { lastName?: string }).lastName === fr.lastName);
      if (hit) out[fr.lastName] = hit.rowNumber;
    }
    for (const r of FILE_ROWS) expect(out[r.lastName], `fila de «${r.lastName}» en el lote`).toBeGreaterThan(1);
    return out;
  }

  test.beforeAll(async ({ browser }) => {
    db = ownerClient();
    fx = await createImpTenant(db, { saasPlan: "CLINICA", vertical: "KINESIOLOGY", roles: ["assistant"] });
    // «Galeno» del catálogo del consultorio → la sugerencia es «Vincular: Galeno».
    await addInsurer(db, { tenantId: fx.tenantId } as Parameters<typeof addInsurer>[1], { name: "Galeno", copagoCents: 150_000 });
    ({ ctx: ownerCtx, page } = await impLogin(browser, fx.owner));
  });

  test.afterAll(async () => {
    await ownerCtx?.close();
    await deleteImpTenant(db, fx);
    await cleanupPp(db, [], [portalEmail]);
    await db?.$disconnect();
  });

  // ── 1 ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
  test("[CF6D-E2E1] «Aplicar a todas» en un llamado, nota en la líder y en un conflicto, «No importar» ×3, confirmar, «Editada por…» y el centinela fuera de agenda, Recepción, Reportes y portal", async ({ browser }) => {
    const f = fx!;
    const batchId = (await uploadImport(page, csvFile("cf6d-pacientes.csv", CSV)))!;
    shared.batch1 = batchId;
    await expect(page.getByRole("heading", { level: 1, name: "Revisá antes de importar" })).toBeVisible();
    await expect(tabsNav(page).getByRole("link", { name: /^Nuevos\s*5$/ })).toBeVisible();
    await expect(tabsNav(page).getByRole("link", { name: /^Conflictos\s*1/ })).toBeVisible();
    const rn = await rowNumbers(batchId);
    const [A, B, C, D, E, F1, F2, H] = FILE_ROWS.map((r) => rn[r.lastName]);

    // ── Obras sociales: «Aplicar a todas» (C-QF-IMP10) ──
    const batchState = () => db.patientImportBatch.findUniqueOrThrow({ where: { id: batchId }, select: { version: true, insurerMap: true } });
    const galeno = page.getByLabel(/^galeno$/i);
    const mutual = page.getByLabel(/^mutual cfseisd prueba$/i);
    await expect(galeno.locator("option:checked")).toHaveText(`${IMPORT_INSURER_COPY.link}: Galeno`);
    const bulk = page.getByRole("group", { name: COMMIT_COPY.bulkLabel });
    await expect(bulk.getByRole("button")).toHaveText([COMMIT_COPY.bulkSuggested, IMPORT_INSURER_COPY.keepText, IMPORT_INSURER_COPY.particular]);

    // «Cancelar» en el diálogo: ningún llamado, la versión no cambia.
    const v0 = (await batchState()).version;
    const cancelled = countActions(page);
    await bulk.getByRole("button", { name: IMPORT_INSURER_COPY.keepText }).click();
    const dlg = page.getByRole("dialog", { name: COMMIT_COPY.bulkConfirmTitle });
    await expect(dlg).toBeVisible();
    await dlg.getByRole("button", { name: "Cancelar" }).click();
    await expect(dlg).toBeHidden();
    await page.waitForTimeout(500);
    cancelled.stop();
    expect(cancelled.count(), "«Cancelar» no llama a nada").toBe(0);
    expect((await batchState()).version).toBe(v0);

    // Confirmado: UN solo POST de la action, la versión sube exactamente 1 y TODAS las claves quedan en TEXT.
    const once = countActions(page);
    await bulk.getByRole("button", { name: IMPORT_INSURER_COPY.keepText }).click();
    await confirmDialog(page, COMMIT_COPY.bulkConfirmTitle, COMMIT_COPY.bulkConfirmCta);
    await expect(page.getByText(COMMIT_COPY.bulkDone).first()).toBeVisible({ timeout: 15_000 });
    await expect(galeno.locator("option:checked")).toHaveText(IMPORT_INSURER_COPY.keepText);
    await expect(mutual.locator("option:checked")).toHaveText(IMPORT_INSURER_COPY.keepText);
    await page.waitForTimeout(500);
    once.stop();
    expect(once.count(), `«Aplicar a todas» = un solo llamado (${once.paths().join(", ")})`).toBe(1);
    const afterBulk = await batchState();
    expect(afterBulk.version, "un solo llamado → version +1").toBe(v0 + 1);
    const map1 = afterBulk.insurerMap as Record<string, { action: string }>;
    expect(Object.keys(map1)).toHaveLength(2);
    expect(Object.values(map1).map((d) => d.action)).toEqual(["TEXT", "TEXT"]);

    // Después se cambia UN grupo como siempre: queda, la otra sigue en texto y recargar conserva todo (QA 4).
    await galeno.selectOption({ label: `${IMPORT_INSURER_COPY.link}: Galeno` });
    await expect.poll(async () => (await batchState()).version, { timeout: 15_000 }).toBe(v0 + 2);
    const map2 = (await batchState()).insurerMap as Record<string, { action: string }>;
    expect(Object.values(map2).map((d) => d.action).sort()).toEqual(["LINK", "TEXT"]);
    await page.reload();
    await expect(page.getByLabel(/^galeno$/i).locator("option:checked")).toHaveText(`${IMPORT_INSURER_COPY.link}: Galeno`);
    await expect(page.getByLabel(/^mutual cfseisd prueba$/i).locator("option:checked")).toHaveText(IMPORT_INSURER_COPY.keepText);

    // ── Nuevos: nota en la líder de A y «No importar» en B, C y D ──
    await openTab(page, /^Nuevos/);
    await writeRowNote(page, A, `${noteA}\nPrefiere turnos a la mañana.`);
    // Versión compartida (C-QF-IMP3 + review-actions): la decisión que sigue a la nota sale con la versión nueva.
    await discardRow(page, B);
    await discardRow(page, C);
    await discardRow(page, D);
    await expect(page.getByText(IMPORT_ERROR_COPY.stale)).toHaveCount(0);
    await expect(row(page, B).getByRole("button", { name: /^Volver a incluir · / })).toBeVisible();

    // ── Conflictos: nota en F1, F1 «Quedarme con este», F2 «Crear sin DNI» ──
    await openTab(page, /^Conflictos/);
    await writeRowNote(page, F1, `${noteF}`);
    await page.getByRole("group", { name: REVIEW_COPY.decisionFor(F1), exact: true }).getByRole("button", { name: /^Quedarme con este/ }).click();
    await expect(page.getByRole("group", { name: REVIEW_COPY.decisionFor(F1), exact: true }).getByRole("button", { name: /^Quedarme con este/ })).toHaveAttribute("aria-pressed", "true", { timeout: 15_000 });
    await page.getByRole("group", { name: REVIEW_COPY.decisionFor(F2), exact: true }).getByRole("button", { name: /^Crear sin DNI/ }).click();
    await expect(page.getByText(REVIEW_COPY.noConflictsLeft).first()).toBeVisible({ timeout: 15_000 });

    // ── Errores: la fila sin nombre no lleva «Nota» (C-QF-IMP3: «Esa fila no se importa») ──
    await openTab(page, /^Errores y advertencias/);
    // La tabla de errores no lleva `data-row` (es la de filas sueltas): se busca por el apellido y su número de fila.
    const errRow = page.locator("tr[data-error]").filter({ hasText: `${TAG} Hotel` });
    await expect(errRow).toBeVisible();
    await expect(errRow.locator("td").first()).toHaveText(String(H));
    await expect(page.getByRole("button", { name: /^Nota del paciente de la fila/ })).toHaveCount(0);

    // La base: notas en la líder y en el conflicto; «No importar» en B, C y D, decididos por el Titular.
    const staged = await db.patientImportRow.findMany({ where: { batchId }, select: { rowNumber: true, note: true, decision: true, decidedById: true } });
    const byRow = new Map(staged.map((r) => [r.rowNumber, r]));
    expect(byRow.get(A)?.note).toBe(`${noteA}\nPrefiere turnos a la mañana.`);
    expect(byRow.get(F1)?.note).toBe(noteF);
    for (const n of [B, C, D]) expect(byRow.get(n)).toMatchObject({ decision: "DISCARD", decidedById: f.owner.id });

    // ── Barra (C-QF-IMP8): los 3 «No importar» no son «nuevos» ──
    await expectReadyLine(page, "2 nuevos · 1 conflicto decidido · 3 no se importan");

    // ── Confirmar ──
    await page.getByRole("button", { name: IMPORT_COPY.confirmCta }).click();
    await confirmDialog(page, COMMIT_COPY.confirmTitle, COMMIT_COPY.confirmCta);
    await expect(page.getByRole("heading", { level: 1, name: "Importación completa" })).toBeVisible({ timeout: 120_000 });
    const created = await db.patient.findMany({
      where: { tenantId: f.tenantId, importBatchId: batchId },
      select: { id: true, lastName: true, documentId: true, phone: true, officeNote: true, officeNoteUpdatedByUserId: true, officeNoteUpdatedAt: true },
    });
    // A, E, F1 (quedarse) y F2 (sin DNI): B, C y D no entraron.
    expect(created.map((p) => p.lastName).sort()).toEqual([`${TAG} Alfa`, `${TAG} Eco`, `${TAG} Foxtrot`, "Otraperso Golf"].sort());
    await expect(page.locator("dt", { hasText: COMMIT_COPY.statCreated }).locator("xpath=following-sibling::dd[1]")).toHaveText("4");
    const pA = created.find((p) => p.lastName === `${TAG} Alfa`)!;
    const pE = created.find((p) => p.lastName === `${TAG} Eco`)!;
    const pF1 = created.find((p) => p.lastName === `${TAG} Foxtrot`)!;
    // C-QF-IMP5: la nota de la fila es la «Nota del consultorio» de la ficha, con el sello de quien importó.
    expect(pA).toMatchObject({ officeNote: `${noteA}\nPrefiere turnos a la mañana.`, officeNoteUpdatedByUserId: f.owner.id });
    expect(pF1).toMatchObject({ officeNote: noteF, officeNoteUpdatedByUserId: f.owner.id });
    expect(pE.officeNote, "sin nota en la fila → la ficha no la recibe").toBeNull();
    for (const n of [B, C, D]) {
      const lastName = FILE_ROWS.find((r) => rn[r.lastName] === n)!.lastName;
      expect(await db.patient.count({ where: { tenantId: f.tenantId, lastName } }), `«${lastName}» no se importó`).toBe(0);
    }
    const batch = await db.patientImportBatch.findUniqueOrThrow({ where: { id: batchId }, select: { committedAt: true } });
    Object.assign(shared, { committedAt: batch.committedAt!, patientA: pA.id, patientE: pE.id, patientF1: pF1.id, ePhone: pE.phone ?? "" });
    expect(shared.ePhone, "E entró con celular").not.toBe("");

    // ── Reporte (C-QF-IMP7): «Con nota» = «Sí» en A y F1, vacío en el resto; el texto nunca ──
    const rep = await readDownload(page, () => page.getByRole("button", { name: IMPORT_COPY.reportCta }).click());
    const { header, rows } = reportRows(rep.text);
    expect(header).toContain("Con nota");
    const repRow = (n: number) => rows.find((r) => r["Fila"] === String(n))!;
    expect(repRow(A)["Con nota"]).toBe("Sí");
    expect(repRow(F1)["Con nota"]).toBe("Sí");
    for (const n of [B, C, D, E, F2, H]) expect(repRow(n)["Con nota"], `fila ${n} sin nota`).toBe("");
    for (const n of [B, C, D]) expect(repRow(n)["Resultado"]).toBe("Marcado «No importar»");
    for (const s of [noteA, noteF, "Prefiere turnos"]) expect(rep.text, "el reporte no trae el texto de la nota").not.toContain(s);

    // ── Perfil: «Nota del consultorio» con «Editada por <quien importó> · dd/mm» (C-QF-NOTE5) ──
    const today = arDdMm();
    await page.goto(`/pacientes/${pA.id}`);
    const block = page.getByTestId("office-note");
    await expect(block.getByRole("heading", { name: "Nota del consultorio" })).toBeVisible();
    await expect(block.getByTestId("office-note-text")).toContainText(noteA);
    await expect(block.getByTestId("office-note-text")).toContainText("Prefiere turnos a la mañana.");
    await expect(block.getByTestId("office-note-stamp")).toHaveText(`Editada por ${f.owner.fullName} · ${today}`);

    // ── Otro miembro (Secretaria, nivel admin) la edita: el sello pasa a su nombre ──
    const sec = await impLogin(browser, f.assistant!);
    try {
      await sec.page.goto(`/pacientes/${pA.id}`);
      const sBlock = sec.page.getByTestId("office-note");
      await expect(sBlock.getByTestId("office-note-stamp")).toHaveText(`Editada por ${f.owner.fullName} · ${today}`);
      await sBlock.getByRole("button", { name: "Editar", exact: true }).click();
      const drawer = sec.page.getByRole("dialog", { name: "Nota del consultorio" });
      await expect(drawer).toBeVisible();
      await expect(drawer.getByRole("textbox")).toHaveValue(`${noteA}\nPrefiere turnos a la mañana.`);
      await drawer.getByRole("textbox").fill(`${noteSec}\nLlamar antes del turno.`);
      await drawer.getByRole("button", { name: "Guardar" }).click();
      await expect(drawer).toBeHidden({ timeout: 15_000 });
      await expect(sBlock.getByTestId("office-note-text")).toContainText(noteSec);
      await expect(sBlock.getByTestId("office-note-stamp")).toHaveText(`Editada por ${f.assistant!.fullName} · ${today}`);
    } finally {
      await sec.ctx.close();
    }
    const afterSec = await db.patient.findUniqueOrThrow({ where: { id: pA.id }, select: { officeNote: true, officeNoteUpdatedByUserId: true } });
    expect(afterSec).toEqual({ officeNote: `${noteSec}\nLlamar antes del turno.`, officeNoteUpdatedByUserId: f.assistant!.id });

    // ── Centinela (C-QF-NOTE8 b): ni la agenda, ni el drawer del turno, ni Recepción, ni Reportes, ni la lista ──
    const sentinels = [noteA, noteF, noteSec];
    const day = arDay(0);
    await db.booking.create({
      data: {
        tenantId: f.tenantId,
        patientId: pA.id,
        practitionerId: f.owner.practitionerId,
        serviceId: f.serviceId,
        locationId: f.locationId,
        scheduledFor: arAt(day, 10),
        durationMin: 45,
        status: "CONFIRMED",
        idempotencyKey: `e2e-cf6d-${pA.id}`,
      },
    });
    const ownerState = resolve(E2E_STATE_DIR, `qa-session-${f.owner.id}.json`);
    const staff: HcrSession = await hcrContext(browser, null, { storageState: ownerState });
    try {
      staff.leaks.reset();
      await staff.page.goto(`/agenda?view=timeline&date=${day}`);
      await staff.page.getByRole("button", { name: new RegExp(`${TAG} Alfa`) }).first().click();
      await expect(staff.page.getByRole("dialog", { name: "Turno" })).toBeVisible();
      await expectNoLeak(staff, sentinels);
      for (const path of [`/agenda?view=reception&date=${day}`, "/reportes", `/pacientes?q=${encodeURIComponent(TAG)}`]) {
        staff.leaks.reset();
        await staff.page.goto(path);
        expect(new URL(staff.page.url()).pathname, `${path} no rebotó al login`).not.toMatch(/^\/(login|verificar-acceso)/);
        await expectNoLeak(staff, sentinels);
      }
    } finally {
      await staff.ctx.close();
    }

    // ── Portal del paciente vinculado: tampoco (ni DOM ni cuerpos) ──
    const pu = await createCf6dPortalUser(db, { email: portalEmail, fullName: "Ana Portal", terms: "current", firstName: "Ana", lastName: `${TAG} Alfa` });
    await db.patient.update({ where: { id: pA.id }, data: { userId: pu.id } });
    const portal: HcrSession = await hcrContext(browser, { width: 390, height: 844 });
    try {
      await portal.ctx.setExtraHTTPHeaders({ "x-forwarded-for": ppOwnIp() });
      await cf6dPortalLogin(portal.page, pu);
      for (const path of ["/portal", `/portal/c/${f.slug}`, `/portal/c/${f.slug}/turnos`, `/portal/c/${f.slug}/perfil`, "/portal/perfil/datos"]) {
        portal.leaks.reset();
        await portal.page.goto(path);
        expect(new URL(portal.page.url()).pathname, `${path} no rebotó`).toMatch(/^\/portal/);
        await expectNoLeak(portal, sentinels);
      }
    } finally {
      await portal.ctx.close();
    }
  });

  // ── 2 ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
  test("[CF6D-E2E2] el MISMO archivo otra vez: banner con la fecha, «Ya importados» sin importar por default, «Completar vacíos» completa sin pisar y la nota no reemplaza la de la ficha", async () => {
    const f = fx!;
    test.skip(!shared.batch1, "depende de [CF6D-E2E1]");
    // Lo que el consultorio cambió en E después de importarla: sin celular (vacío para completar) y OTRA fecha de
    // nacimiento (dato cargado que el archivo trae distinto: no se pisa).
    const dobManual = new Date("1975-01-01T00:00:00.000Z");
    await db.patient.update({ where: { id: shared.patientE }, data: { phone: null, dateOfBirth: dobManual } });
    const aBefore = await db.patient.findUniqueOrThrow({ where: { id: shared.patientA }, select: { officeNote: true, officeNoteUpdatedByUserId: true } });

    const batchId = (await uploadImport(page, csvFile("cf6d-pacientes.csv", CSV)))!;
    expect(batchId).not.toBe(shared.batch1);
    await expect(page.getByRole("heading", { level: 1, name: "Revisá antes de importar" })).toBeVisible();
    const rn = await rowNumbers(batchId);
    const [A, B, , , E, F1, F2] = FILE_ROWS.map((r) => rn[r.lastName]);

    // Banner literal con la fecha AR del lote anterior (C-QF-IMP2).
    const banner = `2 pacientes de este archivo ya se importaron (el ${arDdMmYyyy(shared.committedAt)}). No se importan de nuevo salvo que elijas «Completar vacíos».`;
    await expect(page.getByRole("status").filter({ hasText: banner })).toBeVisible();
    await expect(tabsNav(page).getByRole("link", { name: /^Ya importados\s*2$/ })).toBeVisible();
    await expect(tabsNav(page).getByRole("link", { name: /^Completar vacíos\s*0$/ })).toBeVisible();
    await expect(tabsNav(page).getByRole("link", { name: /^Nuevos\s*3$/ })).toBeVisible();

    // La base: DISCARD propuesto por el sistema (sin autor) y PREV_IMPORTED en la líder.
    const prevRows = await db.patientImportRow.findMany({ where: { batchId, rowNumber: { in: [A, E] } }, select: { rowNumber: true, decision: true, decidedById: true, warnings: true, matchPatientId: true } });
    for (const r of prevRows) {
      expect(r).toMatchObject({ decision: "DISCARD", decidedById: null });
      expect(r.warnings).toContain("PREV_IMPORTED");
    }

    // Pestaña «Ya importados»: «No se importa» + «Completar vacíos»; «Volver a incluir» no existe ahí.
    await openTab(page, /^Ya importados/);
    for (const n of [A, E]) {
      await expect(row(page, n).getByText(REVIEW_COPY.discarded)).toBeVisible();
      await expect(row(page, n).getByRole("button", { name: /^Completar vacíos · / })).toBeVisible();
    }
    await expect(page.getByRole("button", { name: /^Volver a incluir/ })).toHaveCount(0);

    // Decisiones del resto: B «No importar» (manual) y el conflicto del archivo, las dos filas «No importar».
    await openTab(page, /^Nuevos/);
    await discardRow(page, B);
    await openTab(page, /^Conflictos/);
    for (const n of [F1, F2]) {
      const g = page.getByRole("group", { name: REVIEW_COPY.decisionFor(n), exact: true });
      await g.getByRole("button", { name: /^No importar/ }).click();
      await expect(g.getByRole("button", { name: /^No importar/ })).toHaveAttribute("aria-pressed", "true", { timeout: 15_000 });
    }
    // C y D nuevos; B + F1 + F2 (por fila) + los 2 ya importados = 5 afuera.
    await expectReadyLine(page, "2 nuevos · 5 no se importan");

    // «Completar vacíos» en E: deja de estar descartada, sigue en la pestaña (es por el aviso) y la barra la cuenta.
    await openTab(page, /^Ya importados/);
    await row(page, E).getByRole("button", { name: /^Completar vacíos · / }).click();
    await expect(row(page, E).getByRole("button", { name: /^No importar · / })).toBeVisible({ timeout: 15_000 });
    await expect(row(page, E).getByText(REVIEW_COPY.discarded)).toHaveCount(0);
    await expect(tabsNav(page).getByRole("link", { name: /^Ya importados\s*2$/ })).toBeVisible();
    await expectReadyLine(page, "2 nuevos · 1 completa vacíos · 4 no se importan");

    // A: «Completar vacíos» + nota en su fila: la ficha YA tiene «Nota del consultorio» → aviso y NOTE_KEPT.
    await row(page, A).getByRole("button", { name: /^Completar vacíos · / }).click();
    await expect(row(page, A).getByRole("button", { name: /^No importar · / })).toBeVisible({ timeout: 15_000 });
    await writeRowNote(page, A, noteKept, { expectMatchHasNote: true });
    await expect(page.getByText("Ya tiene una nota del consultorio: la tuya no la reemplaza").first()).toBeVisible();
    await expect(readyBar(page).locator("strong").first()).toContainText("2 nuevos", { timeout: 15_000 });
    await expect(readyBar(page).locator("strong").first()).toContainText("3 no se importan");

    // Confirmar: «Pacientes nuevos» = los 2 NEW vivos (C y D).
    await page.getByRole("button", { name: IMPORT_COPY.confirmCta }).click();
    await confirmDialog(page, COMMIT_COPY.confirmTitle, COMMIT_COPY.confirmCta);
    await expect(page.getByRole("heading", { level: 1, name: "Importación completa" })).toBeVisible({ timeout: 120_000 });
    await expect(page.locator("dt", { hasText: COMMIT_COPY.statCreated }).locator("xpath=following-sibling::dd[1]")).toHaveText("2");
    const newOnes = await db.patient.findMany({ where: { tenantId: f.tenantId, importBatchId: batchId }, select: { lastName: true } });
    expect(newOnes.map((p) => p.lastName).sort()).toEqual([`${TAG} Charlie`, `${TAG} Delta`]);

    // E: completó el celular vacío y NO pisó la fecha de nacimiento cargada.
    const e = await db.patient.findUniqueOrThrow({ where: { id: shared.patientE }, select: { phone: true, dateOfBirth: true } });
    expect(e.phone, "«Completar vacíos» completó el celular").toBe(shared.ePhone);
    expect(e.dateOfBirth?.toISOString(), "no pisó la fecha cargada").toBe(dobManual.toISOString());
    // A: la nota de la ficha queda (la de la Secretaria), con su sello (C-QF-IMP5, COALESCE).
    const a = await db.patient.findUniqueOrThrow({ where: { id: shared.patientA }, select: { officeNote: true, officeNoteUpdatedByUserId: true } });
    expect(a).toEqual({ officeNote: aBefore.officeNote, officeNoteUpdatedByUserId: aBefore.officeNoteUpdatedByUserId });
    // Ninguna otra ficha de la primera importación cambió (B no existe; F1 sigue con su nota).
    expect((await db.patient.findUniqueOrThrow({ where: { id: shared.patientF1 }, select: { officeNote: true } })).officeNote).toBe(noteF);

    // Reporte: A con NOTE_KEPT y «Con nota: Sí», el texto nunca; B «Marcado «No importar»».
    const rep = await readDownload(page, () => page.getByRole("button", { name: IMPORT_COPY.reportCta }).click());
    const { rows } = reportRows(rep.text);
    const repRow = (n: number) => rows.find((r) => r["Fila"] === String(n))!;
    expect(repRow(A)["Motivos"]).toContain("La ficha ya tenía una nota del consultorio: no la cambiamos.");
    expect(repRow(A)["Con nota"]).toBe("Sí");
    expect(repRow(B)["Resultado"]).toBe("Marcado «No importar»");
    expect(rep.text).not.toContain(noteKept);

    // El perfil de A sigue mostrando la nota de la Secretaria.
    await page.goto(`/pacientes/${shared.patientA}`);
    await expect(page.getByTestId("office-note").getByTestId("office-note-text")).toContainText(noteSec);
    await expect(page.getByTestId("office-note").getByTestId("office-note-text")).not.toContainText(noteKept);
    await expect(page.getByTestId("office-note").getByTestId("office-note-stamp")).toHaveText(`Editada por ${f.assistant!.fullName} · ${arDdMm()}`);
  });
});

// ── 390 ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
test.describe("[CF6D-E2E5] la revisión del import a 390", () => {
  test.setTimeout(180_000);
  let db: PrismaClient;
  let fx: ImpTenant | null = null;

  test.beforeAll(async () => {
    db = ownerClient();
    fx = await createImpTenant(db, { saasPlan: "CLINICA", vertical: "KINESIOLOGY", roles: [] });
    await addInsurer(db, { tenantId: fx.tenantId } as Parameters<typeof addInsurer>[1], { name: "Galeno", copagoCents: 150_000 });
  });

  test.afterAll(async () => {
    await deleteImpTenant(db, fx);
    await db?.$disconnect();
  });

  test("[CF6D-E2E5] «Nota», «No importar» y «Aplicar a todas» a 390 sin scroll horizontal @390", async ({ browser }) => {
    const f = fx!;
    const [d1, d2] = freshDnis(2);
    const csv = drappCsv([
      { firstName: "Irma", lastName: `${TAG} India`, identification: d1, dob: "1985-02-03", phones: "+5491140000011", financiers: "Galeno", id: "cf6d-i" },
      { firstName: "Joel", lastName: `${TAG} Juliet`, identification: d2, dob: "1986-03-04", phones: "+5491140000012", financiers: "Mutual Cfseisd Prueba", id: "cf6d-j" },
    ]);
    await (await impLogin(browser, f.owner)).ctx.close();
    const s = await mb2Page(browser, f.owner, { width: 390, height: 844 });
    try {
      const batchId = (await uploadImport(s.page, csvFile("cf6d-390.csv", csv)))!;
      await expect(s.page.getByRole("heading", { level: 1, name: "Revisá antes de importar" })).toBeVisible();
      await openTab(s.page, /^Nuevos/);
      const rows = await db.patientImportRow.findMany({ where: { batchId }, select: { rowNumber: true }, orderBy: { rowNumber: "asc" } });
      const n = rows[0].rowNumber;
      // «Con nota» y «Nota» bajo el nombre, «No importar» en la tarjeta, todo sin desbordar.
      await writeRowNote(s.page, n, cf6dSentinel("390"));
      await discardRow(s.page, rows[1].rowNumber);
      await expectNoHorizontalScroll(s.page, "revisión a 390");
      const bulk = s.page.getByRole("group", { name: COMMIT_COPY.bulkLabel });
      await bulk.scrollIntoViewIfNeeded();
      for (const label of [COMMIT_COPY.bulkSuggested, IMPORT_INSURER_COPY.keepText, IMPORT_INSURER_COPY.particular]) {
        const b = bulk.getByRole("button", { name: label });
        await expect(b).toBeVisible();
        const box = (await b.boundingBox())!;
        expect(box.x + box.width, `«${label}» entra en 390`).toBeLessThanOrEqual(390);
      }
      await expectNoHorizontalScroll(s.page, "obras sociales a 390");
      // El Drawer de la nota también entra en 390.
      await row(s.page, n).getByRole("button", { name: REVIEW_COPY.noteAria(n) }).click();
      const drawer = s.page.getByRole("dialog", { name: "Nota del consultorio" });
      await expect(drawer).toBeVisible();
      const db1 = (await drawer.boundingBox())!;
      expect(db1.width, "el Drawer entra en 390").toBeLessThanOrEqual(390);
      await drawer.getByRole("button", { name: "Cancelar" }).click();
      await expect(drawer).toBeHidden();
      // Se descarta (no se confirma nada).
      await s.page.getByRole("button", { name: IMPORT_COPY.discardCta }).click();
      await confirmDialog(s.page, IMPORT_COPY.discardCta, IMPORT_COPY.discardCta);
      await s.page.waitForURL(/\/pacientes\/importar$/);
    } finally {
      await s.ctx.close();
    }
  });
});
