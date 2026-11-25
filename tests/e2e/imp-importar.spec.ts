import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import { addInsurer, addPatient, ownerClient } from "../helpers/tenant-factory";
import { generateSynthImport, toDrappCsv } from "../fixtures/patient-import/synth";
import { matchKey } from "../../lib/catalog/normalize";
import { formatDateAR } from "../../lib/format";
import { IMPORT_COPY, IMPORT_ERROR_COPY, IMPORT_INSURER_COPY } from "../../lib/patient-import/copy";
import { COMMIT_COPY } from "../../components/patients/import/commit/commit-copy";
import { REVIEW_COPY } from "../../components/patients/import/review/review-logic";
import { arDay } from "./support/cf";
import { MB2_TABLET, mb2Page } from "./support/mb2";
import {
  IMP_OWNER_NAME,
  addBookingFor,
  confirmDialog,
  createImpTenant,
  csvFile,
  cutAfterActions,
  deleteImpTenant,
  drappCsv,
  freshDnis,
  impLogin,
  syntheticPatients,
  uploadImport,
  type ImpTenant,
  type ImpUser,
} from "./support/imp";

/**
 * BC1 · IMP-E2E (W4, handoff «INT-W3 → Para W4/Z» → IMP-E2E, escenarios 1-8) · «Importar pacientes» punta a punta contra
 * `next build && next start` + el Docker local, con el GoTrue falso. Datos 100% sintéticos: el archivo grande es
 * `generateSynthImport()` (6.231 filas, la forma del export real de drapp sin un dato real) y los chicos se arman en
 * `support/imp.ts`. Nunca `.docs/*.csv`.
 *
 * Consultorio propio (Clínica · Kinesiología: el único plan con los cinco roles que pide el gate) con Titular,
 * co-titular, Administrador/a CON «Configuración», Profesional y Secretaria. Un consultorio tiene UNA importación
 * abierta a la vez (único parcial de M30), así que el flujo es serial y en este orden:
 *   6 gate (antes de subir nada) → 5 planilla genérica (se descarta) → 2 NEEDS_REVIEW (chico, confirma) →
 *   1 archivo sintético completo (confirma) → 3+4+8 archivo mediano: recargar a mitad del confirmar y del deshacer,
 *   deshacer con un turno, listas y «Asignar a…», y el turno a un «Import deshecho» → 7 ficha con el chip real.
 * El 7 de alta/edición (Sexo, Otros teléfonos/emails) va en su propio describe, también a 390 y tablet.
 */

const TABS_LABEL = REVIEW_COPY.tabsLabel;

/** Para armar un RegExp con un dato (apellido sintético) sin que un carácter suyo cambie el patrón. */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function tabsNav(page: Page) {
  return page.getByRole("navigation", { name: TABS_LABEL });
}

async function readDownload(page: Page, click: () => Promise<void>): Promise<{ name: string; text: string }> {
  const wait = page.waitForEvent("download");
  await click();
  const d = await wait;
  const path = await d.path();
  return { name: d.suggestedFilename(), text: readFileSync(path!, "utf8") };
}

test.describe("[IMP-E2E] Importar pacientes", () => {
  // Serial y en este orden: un consultorio tiene UNA importación abierta a la vez y cada escenario usa lo que dejó el
  // anterior (si uno falla, los siguientes se saltean en vez de fallar por arrastre).
  test.describe.configure({ mode: "serial" });
  test.setTimeout(240_000);
  let db: PrismaClient;
  let fx: ImpTenant | null = null;
  let ownerCtx: BrowserContext;
  let page: Page;
  let createdPayerId: string | null = null;
  let payerName = "";
  /** El lote mediano (escenarios 3, 4 y 8) y dos de sus pacientes: X se archiva al deshacer, Y tiene turno. */
  const mid = { batchId: "", x: "", y: "", lastNameTag: "" };

  test.beforeAll(async ({ browser }) => {
    db = ownerClient();
    fx = await createImpTenant(db, { saasPlan: "CLINICA", vertical: "KINESIOLOGY", roles: ["coOwner", "admin", "pro", "assistant"] });
    // §B.4: «Galeno» del catálogo del consultorio → la sugerencia es «Vincular». Copago propio ≠ 0 para que se note.
    await addInsurer(db, { tenantId: fx.tenantId } as Parameters<typeof addInsurer>[1], { name: "Galeno", copagoCents: 150_000 });
    // §B.4: un Payer del catálogo GLOBAL con la matchKey de «Swiss Medical» → «Crear en tu catálogo vinculada a …» con
    // copago $ 0. Si el Docker local ya lo tiene (catálogo cargado), se usa ese y no se borra al final.
    const key = matchKey("Swiss Medical");
    const existing = await db.payer.findFirst({ where: { matchKey: key, archivedAt: null }, select: { id: true, name: true } });
    if (existing) {
      payerName = existing.name;
    } else {
      const p = await db.payer.create({
        data: { slug: `e2e-imp-swiss-${Date.now()}`, name: "Swiss Medical", kind: "PREPAGA", matchKey: key, aliases: [], source: "RNEMP", sourceDate: new Date() },
        select: { id: true, name: true },
      });
      createdPayerId = p.id;
      payerName = p.name;
    }
    ({ ctx: ownerCtx, page } = await impLogin(browser, fx.owner));
  });

  test.afterAll(async () => {
    await ownerCtx?.close();
    await deleteImpTenant(db, fx);
    if (createdPayerId) await db.payer.delete({ where: { id: createdPayerId } }).catch(() => {});
    await db?.$disconnect();
  });

  // ── 6 · gate ─────────────────────────────────────────────────────────────────────────────────────────────────────
  test("[IMP-E2E-6] Titular y co-titular ven «Importar pacientes»; Administrador/a con Configuración, Profesional y Secretaria no", async ({ browser }) => {
    const f = fx!;
    const allowed: ImpUser[] = [f.owner, f.coOwner!];
    const denied: ImpUser[] = [f.admin!, f.pro!, f.assistant!];
    for (const u of allowed) {
      const s = u.id === f.owner.id ? { ctx: null, page } : await impLogin(browser, u);
      await s.page.goto("/pacientes");
      await expect(s.page.getByRole("link", { name: IMPORT_COPY.pageTitle }), u.fullName).toBeVisible();
      await s.page.getByRole("link", { name: IMPORT_COPY.pageTitle }).click();
      await expect(s.page).toHaveURL(/\/pacientes\/importar$/);
      await expect(s.page.getByRole("heading", { level: 1, name: IMPORT_COPY.pageTitle })).toBeVisible();
      await expect(s.page.getByLabel("Archivo de pacientes (CSV o Excel)")).toBeAttached();
      await s.ctx?.close();
    }
    for (const u of denied) {
      const s = await impLogin(browser, u);
      await s.page.goto("/pacientes");
      await expect(s.page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(s.page.getByRole("link", { name: IMPORT_COPY.pageTitle }), u.fullName).toHaveCount(0);
      await s.page.goto("/pacientes/importar");
      await expect(s.page.getByText(IMPORT_ERROR_COPY.forbidden), u.fullName).toBeVisible();
      await expect(s.page.getByLabel("Archivo de pacientes (CSV o Excel)")).toHaveCount(0);
      // La página del lote corta ANTES de leer nada (C-IMP2): un id cualquiera rebota a /pacientes.
      await s.page.goto(`/pacientes/importar/${randomUUID()}`);
      await expect(s.page).toHaveURL(/\/pacientes$/);
      await s.ctx.close();
    }
  });

  // ── 5 · planilla genérica ────────────────────────────────────────────────────────────────────────────────────────
  test("[IMP-E2E-5] planilla genérica «Col1, Col2…»: el paso de columnas muestra ejemplos y lleva a la vista previa", async () => {
    const [d1, d2, d3] = freshDnis(3);
    const csv = ["Col1,Col2,Col3,Col4", `Nilda,Genérica Uno,${d1},1155550001`, `Omar,Genérica Dos,${d2},1155550002`, `Paula,Genérica Tres,${d3},`].join("\n") + "\n";
    await uploadImport(page, csvFile("planilla.csv", csv), { expectPreview: false });
    // Sin columnas reconocibles el server pide el mapeo y la página pinta el paso en la tarjeta de la importación abierta.
    await expect(page.getByRole("heading", { name: "Falta indicar las columnas" })).toBeVisible({ timeout: 30_000 });
    const form = page.locator("form").filter({ has: page.getByRole("heading", { name: IMPORT_COPY.mappingTitle }) });
    await expect(form).toBeVisible();
    // INT-W3 (IMP-UI1-1): ejemplos por columna (≤ 3), para reconocer cada una sin abrir la planilla.
    await expect(form.getByText("Nilda · Omar · Paula")).toBeVisible();
    await expect(form.getByText(`${d1} · ${d2} · ${d3}`)).toBeVisible();
    await expect(form.getByRole("button", { name: "Guardar columnas y revisar" })).toBeDisabled();
    // Por valor (el campo de la ficha): las etiquetas llevan «(obligatorio)» en Nombre y Apellido.
    await form.getByLabel("Col1", { exact: true }).selectOption("firstName");
    await form.getByLabel("Col2", { exact: true }).selectOption("lastName");
    await form.getByLabel("Col3", { exact: true }).selectOption("documentId");
    await form.getByLabel("Col4", { exact: true }).selectOption("phones");
    await form.getByRole("button", { name: "Guardar columnas y revisar" }).click();
    await page.waitForURL(/\/pacientes\/importar\/[^/?]+/, { timeout: 30_000 });
    await expect(page.getByRole("heading", { level: 1, name: "Revisá antes de importar" })).toBeVisible();
    await expect(tabsNav(page).getByRole("link", { name: /Nuevos\s*3/ })).toBeVisible();
    // Se descarta (libera el único lote abierto del consultorio para los escenarios siguientes).
    await page.getByRole("button", { name: IMPORT_COPY.discardCta }).click();
    await confirmDialog(page, IMPORT_COPY.discardCta, IMPORT_COPY.discardCta);
    await page.waitForURL(/\/pacientes\/importar$/);
    await expect(page.getByLabel("Archivo de pacientes (CSV o Excel)")).toBeAttached();
  });

  // ── 2 · NEEDS_REVIEW ─────────────────────────────────────────────────────────────────────────────────────────────
  test("[IMP-E2E-2] alta manual del mismo DNI entre la vista previa y el confirmar: frena, abre la pestaña exacta y «Retomar» cierra", async () => {
    const rows = syntheticPatients(3, "Revision");
    const batchId = await uploadImport(page, csvFile("revision.csv", drappCsv(rows)));
    await expect(tabsNav(page).getByRole("link", { name: /Nuevos\s*3/ })).toBeVisible();

    // Otra pestaña carga a mano un paciente con el DNI de la fila 3 (otra persona) mientras la vista previa está abierta.
    const other = await page.context().newPage();
    await other.goto("/pacientes");
    await other.getByRole("button", { name: "Nuevo paciente" }).first().click();
    const drawer = other.getByRole("dialog");
    await expect(drawer.getByRole("heading", { name: "Cargar paciente" })).toBeVisible();
    await drawer.getByLabel("Nombre").fill("Quique");
    await drawer.getByLabel("Apellido").fill("Manual Revision");
    await drawer.getByLabel("DNI").fill(rows[2].identification!);
    await drawer.getByRole("button", { name: "Crear paciente" }).click();
    await expect(other).toHaveURL(/\/pacientes\/[^/?]+$/);
    await other.close();

    await page.getByRole("button", { name: IMPORT_COPY.confirmCta }).click();
    await confirmDialog(page, COMMIT_COPY.confirmTitle, COMMIT_COPY.confirmCta);
    // El tramo frena esa unidad (NEEDS_REVIEW) y la página vuelve a la pestaña EXACTA de su kind («Nuevos»).
    await expect(page.getByRole("heading", { level: 1, name: "Importación a mitad" })).toBeVisible({ timeout: 60_000 });
    await expect(tabsNav(page).getByRole("link", { name: /Nuevos/ })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("status").filter({ hasText: REVIEW_COPY.needsReviewBanner(1) })).toBeVisible();
    await expect(page.getByText(COMMIT_COPY.needsReviewTitle)).toBeVisible();
    await expect(page.getByText(COMMIT_COPY.needsReviewBody(1))).toBeVisible();

    const choices = page.getByRole("group", { name: /Qué hacemos con el paciente de la fila/ });
    await expect(choices).toHaveCount(1);
    await choices.getByRole("button", { name: "Crear sin DNI" }).click();
    // Decidir saca el banner (cuenta unidades al día con `summary.needsReview`, no `counts` del último tramo).
    await expect(page.getByText(REVIEW_COPY.needsReviewBanner(1))).toHaveCount(0, { timeout: 15_000 });

    await page.getByRole("button", { name: COMMIT_COPY.resumeCta }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Importación completa" })).toBeVisible({ timeout: 60_000 });

    const imported = await db.patient.findMany({ where: { tenantId: fx!.tenantId, importBatchId: batchId! }, select: { documentId: true, lastName: true } });
    expect(imported).toHaveLength(3);
    // La fila frenada entró SIN DNI (el DNI quedó con la ficha cargada a mano); ningún DNI duplicado.
    expect(imported.filter((p) => p.documentId === null)).toHaveLength(1);
    const withDni = await db.patient.count({ where: { tenantId: fx!.tenantId, documentId: rows[2].identification! } });
    expect(withDni).toBe(1);
  });

  // ── 1 · archivo sintético completo ───────────────────────────────────────────────────────────────────────────────
  test("[IMP-E2E-1] punta a punta con el archivo sintético de drapp: vista previa, obras sociales, asignación, progreso, reporte", async () => {
    // ~5.300 unidades en tramos de 250 (≤ 8 s cada uno, C-IMP5): hasta ~3 min de confirmar en una máquina cargada.
    test.setTimeout(480_000);
    const f = fx!;
    const synth = generateSynthImport();
    const batchId = (await uploadImport(page, csvFile("pacientes-drapp.csv", toDrappCsv(synth.rows))))!;
    await expect(page.getByRole("heading", { level: 1, name: "Revisá antes de importar" })).toBeVisible();
    const nav = tabsNav(page);
    await expect(nav.getByRole("link", { name: new RegExp(`Nuevos\\s*${synth.expected.unitsByKind.NEW}`) })).toBeVisible();

    // Pestañas: «Unificados» y «Errores y advertencias» se abren por URL (solo el id del lote, la pestaña y la página).
    await nav.getByRole("link", { name: /Unificados/ }).click();
    await expect(page).toHaveURL(new RegExp(`/pacientes/importar/${batchId}\\?tab=merged`));
    await expect(page.getByText(/Se crea un solo paciente con estas \d+ filas\./).first()).toBeVisible();
    await nav.getByRole("link", { name: /Errores y advertencias/ }).click();
    await expect(page.getByText(new RegExp(`${REVIEW_COPY.willNotImport}|${REVIEW_COPY.withWarning}`)).first()).toBeVisible();

    // Conflictos: uno decidido a mano (una opción que NO es la sugerida) y el resto con «Aceptar sugerencias».
    await nav.getByRole("link", { name: /Conflictos/ }).click();
    await expect(page.getByText(/Faltan decidir \d+ conflictos\./).first()).toBeVisible();
    // «No importar» (CF6d, C-QF-IMP9; era «Descartar») nunca es la sugerencia (KEEP / NO_DNI / CREATE) y vale en todos
    // los conflictos: no deja dos «Quedarme con este» del mismo DNI al aceptar las sugerencias del resto.
    const group = page.getByRole("group", { name: /^Qué hacemos con / }).first();
    const groupName = (await group.getAttribute("aria-label"))!;
    const manual = group.getByRole("button", { name: /^No importar/ });
    await expect(manual).not.toHaveAttribute("data-suggested", "");
    const manualLabel = (await manual.innerText()).trim();
    await manual.click();
    const sameGroup = page.getByRole("group", { name: groupName, exact: true });
    await expect(sameGroup.getByRole("button", { name: manualLabel })).toHaveAttribute("aria-pressed", "true", { timeout: 15_000 });
    await page.getByRole("button", { name: IMPORT_COPY.acceptSuggestions }).click();
    await expect(page.getByText(REVIEW_COPY.noConflictsLeft).first()).toBeVisible({ timeout: 30_000 });
    // «Aceptar sugerencias» completa lo que faltaba: no pisa la decisión a mano.
    await expect(sameGroup.getByRole("button", { name: manualLabel })).toHaveAttribute("aria-pressed", "true");

    // Obras sociales (§B.4): «Galeno» del catálogo → «Vincular»; «Swiss Medical» del catálogo global → «Crear vinculada»
    // con el aviso de copago $ 0.
    const more = page.getByRole("button", { name: /^Ver \d+ obras? sociales? más$/ });
    if (await more.count()) await more.click();
    const galeno = page.getByLabel(/^galeno$/i);
    await expect(galeno.locator("option:checked")).toHaveText(`${IMPORT_INSURER_COPY.link}: Galeno`);
    const swiss = page.getByLabel(/^swiss medical$/i);
    // La sugerencia ya es «Crear vinculada» (hay Payer con esa matchKey): se elige igual por si el default cambiara.
    await swiss.selectOption({ label: IMPORT_INSURER_COPY.createLinked(payerName) });
    await expect(swiss.locator("option:checked")).toHaveText(IMPORT_INSURER_COPY.createLinked(payerName));
    await expect(page.getByText(COMMIT_COPY.insurerCreateHint).first()).toBeVisible({ timeout: 15_000 });

    // Asignación (C-IMP7): «Un profesional» y de vuelta a «Consultorio común» (cada cambio sube la versión del lote).
    // [CZ-ZG1] Anclados al inicio: desde CZ-HCU el hint de «Consultorio común» (que entra en el nombre accesible del radio)
    // termina en «elegí «Un profesional»», así que `/Un profesional/` matcheaba los dos radios (strict mode violation).
    await page.getByRole("radio", { name: new RegExp(`^${COMMIT_COPY.assignOnePractitioner}`) }).check();
    const savedTo = /Los pacientes nuevos quedan asignados a .+\./;
    await expect(page.getByText(savedTo)).toBeVisible({ timeout: 15_000 });
    await page.getByRole("radio", { name: /^Consultorio común/ }).check();
    await expect(page.getByRole("radio", { name: /^Consultorio común/ })).toBeChecked();
    await expect(page.getByText(savedTo)).toHaveCount(0, { timeout: 15_000 });

    // «Importar» con barra de progreso → COMMITTED.
    await page.getByRole("button", { name: IMPORT_COPY.confirmCta }).click();
    await confirmDialog(page, COMMIT_COPY.confirmTitle, COMMIT_COPY.confirmCta);
    await expect(page.getByRole("progressbar", { name: /Importando… \d+ %/ })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("heading", { level: 1, name: "Importación completa" })).toBeVisible({ timeout: 400_000 });
    await expect(page.getByText(IMPORT_INSURER_COPY.createdCopagoZero).first()).toBeVisible();

    const batch = await db.patientImportBatch.findUniqueOrThrow({ where: { id: batchId }, select: { committedAt: true, undoUntil: true, counts: true } });
    expect(batch.undoUntil!.getTime() - batch.committedAt!.getTime()).toBe(7 * 86_400_000);
    await expect(page.getByText(COMMIT_COPY.undoUntil(formatDateAR(batch.undoUntil!.toISOString(), "longDateTime")))).toBeVisible();
    await expect(page.getByText(COMMIT_COPY.committedAt(formatDateAR(batch.committedAt!.toISOString(), "longDateTime")))).toBeVisible();
    const created = await db.patient.count({ where: { tenantId: f.tenantId, importBatchId: batchId } });
    expect(created).toBe((batch.counts as { committed?: { patientsCreated?: number } }).committed?.patientsCreated);
    expect(created).toBeGreaterThan(5000);
    // DTO nuevo: «Pacientes nuevos» exacto (`patientsCreated`), no la cuenta de la vista previa.
    await expect(page.locator("dt", { hasText: COMMIT_COPY.statCreated }).locator("xpath=following-sibling::dd[1]")).toHaveText(
      new Intl.NumberFormat("es-AR").format(created)
    );
    const ins = await db.insurer.findMany({ where: { tenantId: f.tenantId }, select: { name: true, copagoCents: true, payerId: true } });
    const createdIns = ins.find((i) => i.payerId !== null);
    expect(createdIns?.copagoCents).toBe(0);
    expect(ins.find((i) => i.name === "Galeno")?.copagoCents).toBe(150_000);
    // Todos en «Consultorio común» (sin profesional): lo que se eligió al final.
    expect(await db.patient.count({ where: { tenantId: f.tenantId, importBatchId: batchId, assignedPractitionerId: { not: null } } })).toBe(0);

    // Reporte CSV: una fila por fila del archivo y sin PHI (ni nombres ni DNI).
    const rep = await readDownload(page, () => page.getByRole("button", { name: IMPORT_COPY.reportCta }).click());
    expect(rep.name).toMatch(/\.csv$/);
    const lines = rep.text.trim().split(/\r?\n/);
    expect(lines.length).toBeGreaterThanOrEqual(synth.rows.length + 1);
    for (const r of synth.rows.slice(0, 40)) {
      if (r.normalized.documentId) expect(rep.text).not.toContain(r.normalized.documentId);
      expect(rep.text).not.toContain(r.raw.lastName);
    }
  });

  // ── 3 + 4 + 8 · recargar a mitad, deshacer con turno, listas, turno a un «Import deshecho» ───────────────────────
  test("[IMP-E2E-3] recargar a mitad del confirmar y del deshacer: «Retomar» desde /pacientes/importar", async () => {
    const f = fx!;
    mid.lastNameTag = "Tramo";
    const rows = syntheticPatients(600, mid.lastNameTag);
    mid.batchId = (await uploadImport(page, csvFile("tramos.csv", drappCsv(rows))))!;
    await expect(tabsNav(page).getByRole("link", { name: /Nuevos\s*600/ })).toBeVisible();

    // Confirmar: pasa «preparar» y el primer tramo (250); el segundo se corta antes de salir y se recarga.
    const cut = await cutAfterActions(page, 2);
    await page.getByRole("button", { name: IMPORT_COPY.confirmCta }).click();
    await confirmDialog(page, COMMIT_COPY.confirmTitle, COMMIT_COPY.confirmCta);
    await cut.cut;
    await cut.dispose();
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "Importación a mitad" })).toBeVisible();
    expect((await db.patientImportBatch.findUniqueOrThrow({ where: { id: mid.batchId }, select: { status: true } })).status).toBe("COMMITTING");
    await page.goto("/pacientes/importar");
    await expect(page.getByRole("heading", { name: "Hay una importación a mitad de camino" })).toBeVisible();
    await page.getByRole("link", { name: "Retomar", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/pacientes/importar/${mid.batchId}`));
    await page.getByRole("button", { name: COMMIT_COPY.resumeCta }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Importación completa" })).toBeVisible({ timeout: 60_000 });
    const created = await db.patient.findMany({
      where: { tenantId: f.tenantId, importBatchId: mid.batchId },
      orderBy: { lastName: "asc" },
      select: { id: true },
    });
    // Lo que ya se guardó no se duplica: 600 filas → 600 pacientes.
    expect(created).toHaveLength(600);
    mid.x = created[0].id;
    mid.y = created[1].id;
  });

  test("[IMP-E2E-4/8] deshacer con un turno (recargando a mitad), «Se mantuvieron» por motivo, y dar turno a un «Import deshecho»", async () => {
    const f = fx!;
    // Y tiene un turno → se mantiene al deshacer (motivo `booking`).
    await addBookingFor(db, f, mid.y, 10);

    // 8 · otra pestaña deja armado un turno para X ANTES del deshacer (X todavía está activo y se puede elegir).
    const agenda = await page.context().newPage();
    await agenda.goto(`/agenda?new=1&patient=${mid.x}&date=${arDay(1)}`);
    const modal = agenda.getByRole("dialog", { name: "Nuevo turno" });
    await expect(modal).toBeVisible();
    await modal.getByLabel("Profesional").selectOption(f.owner.practitionerId);
    await modal.getByLabel("Servicio").selectOption(f.serviceId);
    // GA WA2 (BK-E2E, D-BK-1): la hora manual va plegada detrás de «¿Otro horario? Cargalo a mano»: se abre antes de cargarla.
    await modal.getByRole("button", { name: "¿Otro horario? Cargalo a mano" }).click();
    await modal.locator('input[type="date"]').first().fill(arDay(1));
    await modal.getByLabel("Hora", { exact: true }).selectOption("15");
    await modal.getByLabel("Minutos", { exact: true }).selectOption("00");
    // ZG-3 de CZ (C-CZP5): 1 de 4 corridas el modal llegó a «Crear turno» SIN el paciente (salió la validación del
    // cliente, «Elegí un paciente…», en vez del rechazo del server) y no quedó trace para saber cuándo lo perdió. Se
    // afirma el paciente en los dos momentos, con un mensaje distinto, para que la próxima falla diga cuál cae:
    //  - «armado»: el deep-link `?patient=` no lo cargó (la agenda no lo encontró en el bootstrap);
    //  - «tras el deshacer»: lo tenía y lo perdió mientras la otra pestaña deshacía (hipótesis de CZ: un refresh de la
    //    agenda recarga el bootstrap, que filtra `archivedAt: null` en `lib/agenda-page-loader.ts`).
    // Nombre visible (el botón «Cambiar paciente (…)» del picker) Y el `patientId` oculto que lee el submit: el form
    // manda lo que dice el input, no lo que se ve.
    const xName = await db.patient.findUniqueOrThrow({ where: { id: mid.x }, select: { lastName: true } });
    const expectModalHasX = async (when: string) => {
      await expect(
        modal.getByRole("button", { name: new RegExp(`^Cambiar paciente \\(.*${escapeRegExp(xName.lastName)}`) }),
        `[ZG-3] el modal muestra al paciente ${when}`
      ).toBeVisible();
      await expect(modal.locator('input[type="hidden"][name="patientId"]'), `[ZG-3] el modal manda al paciente ${when}`).toHaveValue(mid.x);
    };
    await expectModalHasX("armado (antes del deshacer)");

    // Deshacer: el primer tramo (500) pasa, el segundo se corta y se recarga.
    await page.goto(`/pacientes/importar/${mid.batchId}`);
    const cut = await cutAfterActions(page, 1);
    await page.getByRole("button", { name: "Deshacer importación" }).click();
    await confirmDialog(page, "¿Deshacer la importación?", "Deshacer");
    await cut.cut;
    await cut.dispose();
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "Deshaciendo la importación" })).toBeVisible();
    await page.goto("/pacientes/importar");
    await expect(page.getByRole("heading", { name: "Se está deshaciendo una importación" })).toBeVisible();
    await page.getByRole("link", { name: "Retomar", exact: true }).click();
    await page.getByRole("button", { name: COMMIT_COPY.undoResumeCta }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Import deshecho" })).toBeVisible({ timeout: 60_000 });

    // Totales y motivos (DTO `undoTotals` / `keptByReason`).
    const stat = (label: string) => page.locator("dt", { hasText: label }).locator("xpath=following-sibling::dd[1]");
    await expect(stat(COMMIT_COPY.statArchived)).toHaveText("599");
    await expect(stat(COMMIT_COPY.statKept)).toHaveText("1");
    await expect(page.getByRole("heading", { name: COMMIT_COPY.keptTitle })).toBeVisible();
    await expect(page.getByText(COMMIT_COPY.keptReason("Tiene turnos", 1)).first()).toBeVisible();
    const x = await db.patient.findUniqueOrThrow({ where: { id: mid.x }, select: { archivedAt: true, archivedReason: true } });
    expect(x.archivedReason).toBe("import_undo");
    const y = await db.patient.findUniqueOrThrow({ where: { id: mid.y }, select: { archivedAt: true } });
    expect(y.archivedAt).toBeNull();

    // 8 · el turno armado antes del deshacer: el server lo rechaza con el copy del «Import deshecho».
    await expectModalHasX("tras el deshacer (antes de «Crear turno»)");
    await modal.getByRole("button", { name: "Crear turno" }).click();
    await expect(agenda.getByText(/Restauralo antes de darle un turno/).first()).toBeVisible({ timeout: 15_000 });
    expect(await db.booking.count({ where: { tenantId: f.tenantId, patientId: mid.x } })).toBe(0);
    await agenda.close();

    // 4 · listas: «Import deshecho» en Archivados (filtro de origen) y los filtros de importados en la lista activa.
    await page.goto(`/pacientes?filter=archived&origen=importados&q=${encodeURIComponent(xName.lastName)}`);
    const xRow = page.getByTestId("patients-row").filter({ has: page.locator(`a[href="/pacientes/${mid.x}"]`) });
    await expect(xRow).toBeVisible();
    await expect(xRow.getByText("Import deshecho")).toBeVisible();

    await page.goto("/pacientes?dni=falta");
    await expect(page.getByTestId("patients-row").first()).toBeVisible();
    const noDniRows = page.getByTestId("patients-row");
    for (let i = 0; i < Math.min(await noDniRows.count(), 5); i++) await expect(noDniRows.nth(i).getByText("Falta DNI")).toBeVisible();

    await page.goto("/pacientes?origen=importados&asignado=comun");
    const rowsCommon = page.getByTestId("patients-row");
    await expect(rowsCommon.first()).toBeVisible();
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      const href = (await rowsCommon.nth(i).locator('a[href^="/pacientes/"]').first().getAttribute("href"))!;
      ids.push(href.split("/").pop()!);
      await rowsCommon.nth(i).getByRole("checkbox", { name: "Seleccionar paciente" }).check();
    }
    const bar = page.getByRole("region", { name: "Acciones masivas" });
    await bar.getByRole("button", { name: "Asignar a…" }).click();
    await page.getByRole("menu", { name: "Asignar a" }).getByRole("menuitem", { name: new RegExp(IMP_OWNER_NAME) }).click();
    await confirmDialog(page, `¿Asignar 2 pacientes a ${IMP_OWNER_NAME}?`, "Asignar");
    await expect.poll(async () => db.patient.count({ where: { id: { in: ids }, assignedPractitionerId: f.owner.practitionerId } }), { timeout: 15_000 }).toBe(2);
  });

  // ── 7 · el chip real en la ficha (`full` del Titular y `admin` de la Secretaria) ─────────────────────────────────
  test("[IMP-E2E-7a] el «Import deshecho» del deshacer real lleva el chip en el hero full (Titular) y admin (Secretaria)", async ({ browser }) => {
    await page.goto(`/pacientes/${mid.x}`);
    await expect(page.getByTestId("hero-flag-importUndone").first()).toHaveText(/Import deshecho/);
    const sec = await impLogin(browser, fx!.assistant!);
    await sec.page.goto(`/pacientes/${mid.x}`);
    await expect(sec.page.getByTestId("hero-flag-importUndone").first()).toHaveText(/Import deshecho/);
    await sec.ctx.close();
  });
});

// ── 7 · Sexo y otros contactos en alta y edición (Titular y Secretaria), escritorio + 390 + tablet ─────────────────
const VIEWPORTS = [
  { tag: "", vp: { width: 1366, height: 768 }, ui: undefined },
  { tag: " @390", vp: { width: 390, height: 844 }, ui: undefined },
  { tag: " @tablet", vp: { width: 1024, height: 695 }, ui: MB2_TABLET },
] as const;

test.describe("[IMP-E2E-7] ficha: Sexo, otros teléfonos/emails y chip «Import deshecho»", () => {
  test.setTimeout(120_000);
  let db: PrismaClient;
  let fx: ImpTenant | null = null;
  let undoneId = "";

  test.beforeAll(async () => {
    db = ownerClient();
    fx = await createImpTenant(db, { saasPlan: "CLINICA", vertical: "KINESIOLOGY", roles: ["assistant"] });
    // Un «Import deshecho» armado en la base (el camino real lo cubre [IMP-E2E-7a]): acá se mira cómo se ve el chip en
    // cada ancho. `archivedReason` exige `archivedAt` (CHECK de M30).
    undoneId = await addPatient(db, { tenantId: fx.tenantId, practitionerId: fx.owner.practitionerId } as Parameters<typeof addPatient>[1], {
      firstName: "Olivia",
      lastName: "Deshecha Ficha",
      documentId: freshDnis(1)[0],
    });
    await db.patient.update({ where: { id: undoneId }, data: { archivedAt: new Date(), archivedReason: "import_undo" } });
  });

  test.afterAll(async () => {
    await deleteImpTenant(db, fx);
    await db?.$disconnect();
  });

  for (const v of VIEWPORTS) {
    test(`[IMP-E2E-7] alta y edición con Sexo y otros contactos (Titular y Secretaria) + chip${v.tag}`, async ({ browser }) => {
      const f = fx!;
      for (const [who, u] of [
        ["titular", f.owner],
        ["secretaria", f.assistant!],
      ] as const) {
        const key = `${who}${v.tag.trim().replace("@", "-") || "-desk"}`;
        // Sesión por `impLogin` (reintenta si el /login frena por rate limit, 10/min por IP); `mb2Page` la reusa.
        await (await impLogin(browser, u)).ctx.close();
        const s = await mb2Page(browser, u, v.vp, { ui: v.ui });
        try {
          // Alta.
          await s.page.goto("/pacientes");
          await s.page.getByRole("button", { name: "Nuevo paciente" }).first().click();
          const drawer = s.page.getByRole("dialog");
          await expect(drawer.getByRole("heading", { name: "Cargar paciente" })).toBeVisible();
          await drawer.getByLabel("Nombre").fill("Romina");
          await drawer.getByLabel("Apellido").fill(`Extras ${key}`);
          await drawer.getByLabel("DNI").fill(freshDnis(1)[0]);
          const sex = drawer.getByRole("group", { name: "Sexo (opcional)" });
          await sex.getByText("Femenino", { exact: true }).click();
          await drawer.getByRole("textbox", { name: "Otros teléfonos" }).fill("11 4444-0001");
          await drawer.getByRole("button", { name: "Agregar teléfono" }).click();
          await drawer.getByRole("textbox", { name: "Otros emails" }).fill(`familia.${key}@example.org`);
          await drawer.getByRole("button", { name: "Agregar email" }).click();
          // GA WA2 (TEL-U-PAT1, C-TEL-1): el chip muestra el número normalizado (10 dígitos sin 0 ni 15 = celular ambiguo).
          await expect(drawer.getByRole("button", { name: "Quitar +54 9 11 4444-0001" })).toBeVisible();
          // La Secretaria no atiende: elige el profesional a cargo (obligatorio para ella; el Titular queda a cargo solo).
          const lead = drawer.getByLabel(/Profesional a cargo/);
          if (await lead.count()) await lead.selectOption(f.owner.practitionerId);
          await drawer.getByRole("button", { name: "Crear paciente" }).click();
          await expect(s.page).toHaveURL(/\/pacientes\/[^/?]+$/, { timeout: 20_000 });
          const id = new URL(s.page.url()).pathname.split("/").pop()!;
          const p1 = await db.patient.findUniqueOrThrow({ where: { id }, select: { sex: true, otherPhones: true, otherEmails: true, tenantId: true } });
          expect(p1.tenantId).toBe(f.tenantId);
          expect(p1.sex).toBe("FEMALE");
          expect(p1.otherPhones).toHaveLength(1);
          expect(p1.otherEmails).toEqual([`familia.${key}@example.org`]);

          // Edición: cambia el sexo, quita el teléfono extra y suma otro email.
          // En el celular «Editar» puede quedar detrás de «Más acciones del paciente» (HeroSecondary).
          // El hero pinta las acciones de escritorio y las del celular (una de las dos oculta por CSS): solo la visible.
          const editBtn = s.page.getByRole("button", { name: /^Editar( datos)?$/ }).filter({ visible: true }).first();
          const moreBtn = s.page.getByRole("button", { name: "Más acciones del paciente" }).filter({ visible: true }).first();
          await expect(editBtn.or(moreBtn).first()).toBeVisible();
          if (!(await editBtn.isVisible())) await moreBtn.click();
          await editBtn.click();
          // «Editar paciente» (ficha `full` del Titular) o «Editar datos» (`admin` de la Secretaria): mismo formulario de datos.
          const edit = s.page.getByRole("dialog", { name: /^Editar (paciente|datos)$/ });
          await expect(edit).toBeVisible();
          await edit.getByRole("group", { name: "Sexo (opcional)" }).getByText("X", { exact: true }).click();
          await edit.getByRole("button", { name: /^Quitar / }).first().click();
          await edit.getByRole("textbox", { name: "Otros emails" }).fill(`trabajo.${key}@example.org`);
          await edit.getByRole("button", { name: "Agregar email" }).click();
          await edit.getByRole("button", { name: "Guardar cambios" }).click();
          await expect(edit).toBeHidden({ timeout: 20_000 });
          await expect
            .poll(async () => db.patient.findUniqueOrThrow({ where: { id }, select: { sex: true, otherPhones: true, otherEmails: true } }), { timeout: 15_000 })
            .toEqual({ sex: "X", otherPhones: [], otherEmails: [`familia.${key}@example.org`, `trabajo.${key}@example.org`] });

          // Chip «Import deshecho» en el hero (`full` del Titular, `admin` de la Secretaria).
          await s.page.goto(`/pacientes/${undoneId}`);
          await expect(s.page.getByTestId("hero-flag-importUndone").first()).toHaveText(/Import deshecho/);
          const overflow = await s.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
          expect(overflow, "sin scroll horizontal").toBeLessThanOrEqual(1);
        } finally {
          await s.ctx.close();
        }
      }
    });
  }
});
