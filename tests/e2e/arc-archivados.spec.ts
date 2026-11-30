import { expect, test, type Page } from "@playwright/test";
import { ARCHIVE_COPY } from "../../lib/archive-copy";
import { serviceFutureBookingsLine } from "../../components/configuracion/panels/catalog-save-copy";
import { ARCHIVED_ADDRESSES_COPY, DELETE_COPY } from "../../components/portal/profile/profile-copy";
import { PORTAL_AUTH_COPY } from "../../components/portal/auth/auth-copy";
import { confirmDialog, openDrawer, portalLogin, staffLogin, withDb, deleteAusTenant } from "./support/aus";
import { arAt, arDay } from "./support/cf";
import { addPortalPatientWithBooking, cleanupPp, createPortalPasswordUser, createPpClinic, type PpClinic } from "./support/pp-e2e-a";
import {
  addArcBooking,
  addArcPatient,
  addArcPatientFile,
  addCoOwner,
  archivadosChip,
  archivadosRow,
  createArcSuperadmin,
  createArcTenant,
  deleteArcSuperadmin,
  expectNoPageScrollX,
  openArchivados,
  platformLogin,
  type ArcTenant,
  type User,
} from "./support/arc";

/**
 * BC4 · ARC-E2E (W4) · Archivados de punta a punta (`wip-20/bc-design-arc.md` §A, C-ARC1..12, §F; ADR-050): en la app
 * nada se borra en duro; lo que se archiva desde cada pantalla aparece en Configuración › «Archivados» y se restaura.
 *
 *   [ARC-E2E1] turno: drawer de /agenda › «Eliminar turno» (HF-ARC; era «Archivar turno») de uno CONFIRMED (ZB-1: el confirm avisa que se cancela;
 *              toast SIN [Deshacer], D-ARC-22) → sale de la agenda, queda
 *              CANCELLED con `cancelSource = ARCHIVE` (C-ARC10) → Archivados › Turnos › [Restaurar] → sigue CANCELLED.
 *              Perfil › Turnos › «Archivar» de uno vivo → se cancela, toast SIN [Deshacer] (ZB-1); de uno ya cancelado →
 *              toast CON [Deshacer] → vuelve, con su rastro de cancelación de antes.
 *   [ARC-E2E2] archivo del paciente: Archivos › «Archivar» (texto, no «×») → pie «Archivados (1)» → también en
 *              Configuración › Archivados › Archivos (autor) → [Restaurar] del pie → vuelve a la lista.
 *   [ARC-E2E3] servicio en uso: el confirm avisa los turnos futuros (D-ARC-7) → el turno viejo lo sigue mostrando, el
 *              alta de turno no lo ofrece (C-ARC4 (c)) → Archivados › Servicios › [Restaurar].
 *   [ARC-E2E4] obra social: alta con el nombre de una archivada → «Ya existe en Archivados: restaurala.» + [Restaurar]
 *              (C-ARC5); con una homónima VIVA (renombre en otra pestaña) el [Restaurar] de Archivados choca → copy de
 *              C-ARC5 debajo de la fila, y al volver a abrir la fila sale bloqueada con el motivo (nunca 500).
 *   [ARC-E2E5] equipo: «Archivar» a un co-titular → Archivados › Equipo › [Restaurar] (con confirm, ZB-9) → vuelve SIN
 *              «Co-titular» (C-ARC11)
 *              y puede entrar.
 *   [ARC-E2E6] @390 portal: «Domicilios quitados» › Restaurar → «Eliminar mi cuenta» → «Diste de baja tu cuenta…»
 *              (verifica ARC-U-PORT-H2) → la cuenta queda archivada y desvinculada con rastro (C-ARC8) → Plataforma ›
 *              «Restaurar cuenta» re-vincula 1 ficha y saltea la que el consultorio archivó → el portal vuelve.
 *   [ARC-E2E6b] @390 el aviso «Diste de baja tu cuenta…» y el cierre de sesión de «Ir al inicio» (ARC-E2E-H1 =
 *              ARC-U-PORT-H2, arreglado en ZF1/ZF2).
 *   [ARC-E2E7] @390 Archivados a 390: chips, fila y [Restaurar] sin scroll horizontal.
 *
 * Un consultorio PROPIO por test (`support/arc.ts`), borrado en el `finally`. Realtime está apagado en la suite
 * (`REALTIME_DRIVER=off`): lo que cambia en otra pestaña se mira recargando.
 */
// Sin `serial`: cada test arma y borra lo suyo, así un rojo no saltea a los demás (`workers: 1` igual los corre en fila).

/**
 * Copy de componentes "use client" que importan actions (`server-only`) y no cargan en el runner de Playwright: COPIADO
 * y no importado. Si cambia, el E2E se pone rojo con el texto viejo a la vista.
 *  - drawer de la agenda: `ARCHIVE_BOOKING_COPY` (`components/agenda/booking-drawer/status-actions.tsx`);
 *  - perfil › Turnos: `TURNO_ARCHIVE_COPY` (`components/patients/profile/views/turnos-view.tsx`);
 *  - perfil › Archivos: `ARCHIVO_ARCHIVE_COPY` (`components/patients/archivos-view.tsx`);
 *  - Plataforma: `RESTORE_ACCOUNT_CONFIRM` y `restoreAccountToast` (`components/plataforma/users/user-actions.tsx`).
 */
// HF-ARC (29-nov): el disparador, el título y el botón del confirm de los turnos dicen «Eliminar» (lo que se busca).
const DRAWER = { button: "Eliminar turno", confirmTitle: "¿Eliminar este turno?", confirmLabel: "Eliminar" } as const;
/** ZB-1: `ARCHIVE_BOOKING_COPY.confirmMessageLive` / `.successLive` (drawer y perfil, `archiveBookingCopyFor`). */
const LIVE = {
  confirm: "Se cancela, con los mismos avisos que al cancelarlo.",
  success: "Turno cancelado y movido a Archivados.",
} as const;
/** ZB-9: confirm de restaurar a alguien del Equipo (`restoreMemberConfirm`, `archivados-logic.ts`). */
const RESTORE_MEMBER = { confirmLabel: "Restaurar", message: "ocupa un lugar del plan" } as const;
const TURNO = { confirmTitle: "¿Eliminar este turno?", menu: "Acciones del turno", action: "Eliminar" } as const;
const ARCHIVO = { confirmTitle: "¿Archivar este archivo?" } as const;
const PLAT = {
  confirmTitle: "¿Restaurar la cuenta?",
  confirmLabel: "Restaurar cuenta",
  toastTitle: "Cuenta restaurada",
  toastBody:
    "Se volvió a vincular 1 ficha. 1 no se pudo vincular: en ese consultorio ya tiene otra ficha vinculada o la ficha está archivada.",
} as const;

/** El toast (o el texto) visible; los toasts se apilan, así que se toma el último que coincide. */
const toastText = (page: Page, text: string) => page.getByText(text, { exact: true }).last();

async function cleanup(fx: ArcTenant | null, extra: Array<User | null | undefined> = []): Promise<void> {
  await withDb((db) => deleteAusTenant(db, fx, extra));
}

test("[ARC-E2E1] turno: archivar desde la agenda (sin Deshacer) → Archivados › Restaurar queda cancelado; desde el perfil, Deshacer solo si ya estaba cancelado", async ({ browser }) => {
  test.setTimeout(180_000);
  let fx: ArcTenant | null = null;
  try {
    const at = arAt(arDay(2), 10);
    const atProfile = arAt(arDay(3), 11);
    const atProfileLive = arAt(arDay(4), 12);
    const setup = await withDb(async (db) => {
      const f = await createArcTenant(db, "Turno");
      const p = await addArcPatient(db, f, { firstName: "Tobías", lastName: "Agenda Arc" });
      const q = await addArcPatient(db, f, { firstName: "Paula", lastName: "Perfil Arc" });
      const agendaId = await addArcBooking(db, f, { patientId: p.id, at });
      // ZB-1: el [Deshacer] del perfil es para uno YA cancelado (archivar no le cambia el estado); el vivo se cancela.
      const profileId = await addArcBooking(db, f, { patientId: q.id, at: atProfile, cancelled: true });
      const profileLiveId = await addArcBooking(db, f, { patientId: q.id, at: atProfileLive });
      return { f, p, q, agendaId, profileId, profileLiveId };
    });
    fx = setup.f;
    const { p, q, agendaId, profileId, profileLiveId } = setup;
    const s = await staffLogin(browser, fx.owner);
    try {
      const page = s.page;
      // ── /agenda › drawer › «Eliminar turno» ──
      const drawer = await openDrawer(page, at, p.lastName);
      await drawer.getByRole("button", { name: DRAWER.button, exact: true }).click();
      const dlg = confirmDialog(page, DRAWER.confirmTitle);
      // ZB-1: CONFIRMED → el confirm dice que se cancela (con avisos) y que vuelve cancelado.
      await expect(dlg).toContainText(LIVE.confirm);
      await dlg.getByRole("button", { name: DRAWER.confirmLabel, exact: true }).click();
      await expect(toastText(page, LIVE.success)).toBeVisible();
      // D-ARC-22 / §H-12: en /agenda el toast no trae [Deshacer] (bundle); se restaura desde Archivados.
      await expect(page.getByRole("button", { name: ARCHIVE_COPY.undo })).toHaveCount(0);
      const row = () =>
        withDb((db) =>
          db.booking.findUniqueOrThrow({
            where: { id: agendaId },
            select: { status: true, cancelSource: true, archivedAt: true, archivedByUserId: true },
          })
        );
      await expect.poll(async () => (await row()).archivedAt !== null).toBe(true);
      expect(await row()).toMatchObject({ status: "CANCELLED", cancelSource: "ARCHIVE", archivedByUserId: fx.owner.id });
      // C-ARC4 (a): el archivado sale de la agenda.
      await page.reload();
      await expect(page.getByRole("button", { name: new RegExp(p.lastName) })).toHaveCount(0);

      // ── Configuración › Archivados › Turnos › [Restaurar] ──
      await openArchivados(page);
      await expect(archivadosChip(page, "Turnos")).toHaveAttribute("aria-pressed", "true");
      const arch = archivadosRow(page, `${p.firstName} ${p.lastName}`);
      await expect(arch).toContainText("Turno del");
      await expect(arch).toContainText(fx.serviceA.name);
      await arch.getByRole("button", { name: ARCHIVE_COPY.restoreAction, exact: true }).click();
      await expect(toastText(page, ARCHIVE_COPY.restored)).toBeVisible();
      await expect(arch).toHaveCount(0);
      // C-ARC10: restaurar limpia el archivo en el MISMO UPDATE y deja el turno CANCELLED (reactivarlo es aparte).
      await expect.poll(async () => (await row()).archivedAt).toBeNull();
      expect(await row()).toMatchObject({ status: "CANCELLED", archivedByUserId: null });

      // ── Perfil › Turnos › «Archivar» de uno VIVO → se cancela, toast SIN [Deshacer] (ZB-1) ──
      await page.goto(`/pacientes/${q.id}?tab=turnos`);
      const rows = page.getByTestId("turno-row");
      await expect(rows).toHaveCount(2);
      await rows.filter({ hasNotText: /cancelad/i }).getByRole("button", { name: TURNO.menu }).click();
      await page.getByRole("menuitem", { name: TURNO.action, exact: true }).click();
      const dlgLive = confirmDialog(page, TURNO.confirmTitle);
      await expect(dlgLive).toContainText(LIVE.confirm);
      await dlgLive.getByRole("button", { name: TURNO.action, exact: true }).click();
      await expect(toastText(page, LIVE.success)).toBeVisible();
      await expect(page.getByRole("button", { name: new RegExp(`^${ARCHIVE_COPY.undo}`) })).toHaveCount(0);
      const live = () =>
        withDb((db) => db.booking.findUniqueOrThrow({ where: { id: profileLiveId }, select: { status: true, cancelSource: true, archivedAt: true } }));
      await expect.poll(async () => (await live()).archivedAt !== null).toBe(true);
      expect(await live()).toMatchObject({ status: "CANCELLED", cancelSource: "ARCHIVE" });
      await expect(rows).toHaveCount(1);

      // ── Perfil › Turnos › «Archivar» de uno YA cancelado → toast con [Deshacer] ──
      await rows.getByRole("button", { name: TURNO.menu }).click();
      await page.getByRole("menuitem", { name: TURNO.action, exact: true }).click();
      const dlg2 = confirmDialog(page, TURNO.confirmTitle);
      await expect(dlg2).toContainText(ARCHIVE_COPY.confirmArchive);
      await dlg2.getByRole("button", { name: TURNO.action, exact: true }).click();
      await expect(toastText(page, ARCHIVE_COPY.archivedToast)).toBeVisible();
      // [Deshacer] en el acto: el toast se va solo a los pocos segundos (esperar la base antes del clic lo dejaba ir y el
      // clic colgaba hasta el timeout). Que se archivó Y se restauró lo
      // dicen los dos eventos de audit en la tx (C-ARC7), con payload sin PHI.
      // El botón del toast se nombra «Deshacer: Movido a Archivados.» (`components/ui/toast.tsx`, `aria-label`).
      await page.getByRole("button", { name: `${ARCHIVE_COPY.undo}: ${ARCHIVE_COPY.archivedToast}`, exact: true }).last().click({ timeout: 5_000 });
      await expect(toastText(page, ARCHIVE_COPY.restored)).toBeVisible();
      const prof = () =>
        withDb((db) => db.booking.findUniqueOrThrow({ where: { id: profileId }, select: { status: true, cancelSource: true, archivedAt: true } }));
      await expect.poll(async () => (await prof()).archivedAt).toBeNull();
      // Ya estaba cancelado: archivar no toca su rastro de cierre (C-ARC10), y restaurar tampoco.
      expect(await prof()).toMatchObject({ status: "CANCELLED", cancelSource: "STAFF" });
      const audit = await withDb((db) =>
        db.auditEvent.findMany({
          where: { tenantId: setup.f.tenantId, entityId: profileId, action: { in: ["booking.archive", "booking.restore"] } },
          orderBy: { createdAt: "asc" },
          select: { action: true, payload: true },
        })
      );
      expect(audit.map((a) => a.action)).toEqual(["booking.archive", "booking.restore"]);
      expect(JSON.stringify(audit.map((a) => a.payload))).not.toContain(q.lastName);
      // Después del [Deshacer] la lista se recarga (`onBookingsStale`) y el turno vuelve a estar.
      await expect(page.getByRole("button", { name: TURNO.menu })).toHaveCount(1);
    } finally {
      await s.ctx.close();
    }
  } finally {
    await cleanup(fx);
  }
});

test("[ARC-E2E2] archivo del paciente: Archivar → pie «Archivados (1)» y Configuración › Archivados → Restaurar", async ({ browser }) => {
  test.setTimeout(150_000);
  let fx: ArcTenant | null = null;
  try {
    const fileName = "Resonancia lumbar Arc.pdf";
    const setup = await withDb(async (db) => {
      const f = await createArcTenant(db, "Archivo");
      const p = await addArcPatient(db, f, { firstName: "Iara", lastName: "Archivo Arc" });
      const fileId = await addArcPatientFile(db, f, p.id, fileName);
      return { f, p, fileId };
    });
    fx = setup.f;
    const { p, fileId } = setup;
    const file = () => withDb((db) => db.patientFile.findUniqueOrThrow({ where: { id: fileId }, select: { archivedAt: true, archivedByUserId: true } }));
    const s = await staffLogin(browser, fx.owner);
    try {
      const page = s.page;
      await page.goto(`/pacientes/${p.id}?tab=archivos`);
      // BC4 (ARC-U-PAT): el botón de la fila es texto «Archivar» (nombre accesible con el archivo), ya no la «×».
      await page.getByRole("button", { name: `${ARCHIVE_COPY.archiveAction} ${fileName}`, exact: true }).click();
      const dlg = confirmDialog(page, ARCHIVO.confirmTitle);
      await expect(dlg).toContainText(ARCHIVE_COPY.confirmArchive);
      await dlg.getByRole("button", { name: ARCHIVE_COPY.archiveAction, exact: true }).click();
      await expect(toastText(page, ARCHIVE_COPY.archivedToast)).toBeVisible();
      await expect(page.getByRole("button", { name: `${ARCHIVE_COPY.archiveAction} ${fileName}`, exact: true })).toHaveCount(0);
      await expect.poll(async () => (await file()).archivedAt !== null).toBe(true);
      expect((await file()).archivedByUserId).toBe(fx.owner.id);

      // Configuración › Archivados › Archivos: lo ve su autor (C-ARC2, el mismo predicado que `fileManageable`).
      await openArchivados(page);
      await expect(archivadosChip(page, "Archivos")).toBeVisible();
      await archivadosChip(page, "Archivos").click();
      const arch = archivadosRow(page, fileName);
      await expect(arch).toContainText(`${p.firstName} ${p.lastName}`);
      await expect(arch.getByRole("button", { name: ARCHIVE_COPY.restoreAction, exact: true })).toBeVisible();

      // Pie «Archivados (n)» de la pestaña Archivos: carga al abrir y restaura desde ahí.
      await page.goto(`/pacientes/${p.id}?tab=archivos`);
      const footer = page.getByTestId("archived-files-footer");
      await footer.getByRole("button", { name: ARCHIVE_COPY.tabLabel, exact: true }).click();
      await expect(footer.getByRole("button", { name: `${ARCHIVE_COPY.tabLabel} (1)`, exact: true })).toBeVisible();
      await expect(footer).toContainText(fileName);
      await expect(footer).toContainText("Archivado el");
      await footer.getByRole("button", { name: `${ARCHIVE_COPY.restoreAction} ${fileName}`, exact: true }).click();
      await expect(toastText(page, ARCHIVE_COPY.restored)).toBeVisible();
      await expect(page.getByRole("button", { name: `${ARCHIVE_COPY.archiveAction} ${fileName}`, exact: true })).toBeVisible();
      await expect.poll(async () => (await file()).archivedAt).toBeNull();
      expect((await file()).archivedByUserId).toBeNull();
    } finally {
      await s.ctx.close();
    }
  } finally {
    await cleanup(fx);
  }
});

test("[ARC-E2E3] servicio en uso: el confirm avisa los turnos futuros, el turno lo sigue mostrando, el alta no lo ofrece → Restaurar", async ({ browser }) => {
  test.setTimeout(150_000);
  let fx: ArcTenant | null = null;
  try {
    const at = arAt(arDay(2), 12);
    const setup = await withDb(async (db) => {
      const f = await createArcTenant(db, "Servicio");
      const p = await addArcPatient(db, f, { firstName: "Bruno", lastName: "Servicio Arc" });
      const bookingId = await addArcBooking(db, f, { patientId: p.id, at, serviceId: f.serviceB.id });
      return { f, p, bookingId };
    });
    fx = setup.f;
    const { p, bookingId } = setup;
    const svc = fx.serviceB;
    const svcRow = () => withDb((db) => db.service.findUniqueOrThrow({ where: { id: svc.id }, select: { archivedAt: true, archivedByUserId: true } }));
    const s = await staffLogin(browser, fx.owner);
    try {
      const page = s.page;
      await page.goto("/configuracion?tab=servicios");
      await page.getByRole("button", { name: `Editar ${svc.name}`, exact: true }).click();
      const drawer = page.getByRole("dialog", { name: "Editar servicio" });
      await expect(drawer).toBeVisible();
      await drawer.getByRole("button", { name: ARCHIVE_COPY.archiveAction, exact: true }).click();
      // D-ARC-7: se archiva aunque esté en uso; el confirm cuenta los turnos futuros vivos.
      const dlg = confirmDialog(page, `¿Archivar el servicio «${svc.name}»?`);
      await expect(dlg).toContainText(serviceFutureBookingsLine(1) ?? "");
      await expect(dlg).toContainText(ARCHIVE_COPY.confirmArchive);
      await dlg.getByRole("button", { name: ARCHIVE_COPY.archiveAction, exact: true }).click();
      await expect(toastText(page, ARCHIVE_COPY.archivedToast)).toBeVisible();
      await expect(page.getByRole("button", { name: `Editar ${svc.name}`, exact: true })).toHaveCount(0);
      await expect.poll(async () => (await svcRow()).archivedAt !== null).toBe(true);
      // El turno existente sigue vivo y con su servicio (C-ARC4 (c): la agenda carga todos los servicios).
      expect(await withDb((db) => db.booking.findUniqueOrThrow({ where: { id: bookingId }, select: { status: true, archivedAt: true } }))).toEqual({
        status: "CONFIRMED",
        archivedAt: null,
      });
      const bd = await openDrawer(page, at, p.lastName);
      await expect(bd).toContainText(svc.name);
      await page.keyboard.press("Escape");
      // El alta de turno no lo ofrece.
      await page.getByRole("button", { name: "Nuevo turno", exact: true }).first().click();
      const modal = page.getByRole("dialog", { name: "Nuevo turno" });
      await expect(modal).toBeVisible();
      await modal.getByLabel("Profesional").selectOption(fx.practitionerId);
      await expect(modal.getByLabel("Servicio").locator(`option[value="${fx.serviceA.id}"]`)).toHaveCount(1);
      await expect(modal.getByLabel("Servicio").locator(`option[value="${svc.id}"]`)).toHaveCount(0);
      await page.keyboard.press("Escape");

      // Configuración › Archivados › Servicios › [Restaurar] → vuelve al catálogo.
      await openArchivados(page);
      await archivadosChip(page, "Servicios").click();
      const arch = archivadosRow(page, svc.name);
      await arch.getByRole("button", { name: ARCHIVE_COPY.restoreAction, exact: true }).click();
      await expect(toastText(page, ARCHIVE_COPY.restored)).toBeVisible();
      await expect.poll(async () => (await svcRow()).archivedAt).toBeNull();
      expect((await svcRow()).archivedByUserId).toBeNull();
      await page.goto("/configuracion?tab=servicios");
      await expect(page.getByRole("button", { name: `Editar ${svc.name}`, exact: true })).toBeVisible();
    } finally {
      await s.ctx.close();
    }
  } finally {
    await cleanup(fx);
  }
});

test("[ARC-E2E4] obra social: alta con el nombre de una archivada → Restaurar; homónima viva → choque con copy y fila bloqueada", async ({ browser }) => {
  test.setTimeout(180_000);
  let fx: ArcTenant | null = null;
  try {
    const name = "Obra Arc E2E";
    const other = "Obra Otra Arc E2E";
    const setup = await withDb(async (db) => {
      const f = await createArcTenant(db, "OS");
      const a = await db.insurer.create({ data: { tenantId: f.tenantId, name, copagoCents: 100_000 }, select: { id: true } });
      const b = await db.insurer.create({ data: { tenantId: f.tenantId, name: other }, select: { id: true } });
      return { f, a: a.id, b: b.id };
    });
    fx = setup.f;
    const ins = (id: string) =>
      withDb((db) => db.insurer.findUniqueOrThrow({ where: { id }, select: { name: true, active: true, archivedAt: true, archivedByUserId: true } }));
    const s = await staffLogin(browser, fx.owner);
    try {
      const page = s.page;
      const archiveFromModal = async () => {
        await page.goto("/configuracion?tab=obras-sociales");
        await page.getByRole("button", { name, exact: true }).click();
        const modal = page.getByRole("dialog", { name: "Editar obra social" });
        await modal.getByRole("button", { name: ARCHIVE_COPY.archiveAction, exact: true }).click();
        const dlg = confirmDialog(page, `¿Archivar «${name}»?`);
        await expect(dlg).toContainText(ARCHIVE_COPY.confirmArchive);
        await dlg.getByRole("button", { name: ARCHIVE_COPY.archiveAction, exact: true }).click();
        await expect(toastText(page, ARCHIVE_COPY.archivedToast)).toBeVisible();
        await expect.poll(async () => (await ins(setup.a)).archivedAt !== null).toBe(true);
        // D-ARC-8: archivada ⇒ inactiva (CHECK `Insurer_archived_check`).
        expect((await ins(setup.a)).active).toBe(false);
      };

      // ── Archivar y dar de alta otra con el mismo nombre → «Ya existe en Archivados: restaurala.» + [Restaurar] ──
      await archiveFromModal();
      await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
      await page.getByRole("button", { name: "Nueva obra social" }).click();
      const create = page.getByRole("dialog", { name: "Nueva obra social" });
      await create.getByLabel("Nombre").fill(name);
      await create.getByRole("button", { name: "Guardar", exact: true }).click();
      await expect(create).toContainText(`${ARCHIVE_COPY.insurerExistsArchived}.`);
      await create.getByRole("button", { name: ARCHIVE_COPY.restoreAction, exact: true }).click();
      await expect(toastText(page, ARCHIVE_COPY.restored)).toBeVisible();
      await expect(create).toBeHidden();
      await expect.poll(async () => (await ins(setup.a)).archivedAt).toBeNull();
      expect(await ins(setup.a)).toMatchObject({ active: true, archivedByUserId: null });
      // Nunca se creó una segunda «Obra Arc E2E».
      expect(await withDb((db) => db.insurer.count({ where: { tenantId: setup.f.tenantId, name } }))).toBe(1);

      // ── Choque al restaurar: con la fila ya en pantalla, otra pestaña renombra otra obra social a ese nombre ──
      await archiveFromModal();
      await openArchivados(page);
      await expect(archivadosChip(page, "Obras sociales")).toHaveAttribute("aria-pressed", "true");
      const arch = archivadosRow(page, name);
      const restoreBtn = arch.getByRole("button", { name: ARCHIVE_COPY.restoreAction, exact: true });
      await expect(restoreBtn).toBeVisible();

      const tab2 = await s.ctx.newPage();
      await tab2.goto("/configuracion?tab=obras-sociales");
      await tab2.getByRole("button", { name: other, exact: true }).click();
      const edit = tab2.getByRole("dialog", { name: "Editar obra social" });
      await edit.getByLabel("Nombre").fill(name);
      await edit.getByRole("button", { name: "Guardar", exact: true }).click();
      await expect(edit).toBeHidden();
      await expect.poll(async () => (await ins(setup.b)).name).toBe(name);
      await tab2.close();

      // C-ARC5: el 23505 del único parcial `Insurer_tenantId_name_live_key` llega como copy, debajo de SU fila.
      await restoreBtn.click();
      await expect(arch.getByRole("alert")).toHaveText(ARCHIVE_COPY.conflictInsurerName);
      expect((await ins(setup.a)).archivedAt).not.toBeNull();
      // Al volver a abrir Archivados la fila ya viene bloqueada con el motivo (sin [Restaurar]).
      await openArchivados(page);
      const again = archivadosRow(page, name);
      await expect(again).toContainText(ARCHIVE_COPY.conflictInsurerName);
      await expect(again.getByRole("button", { name: ARCHIVE_COPY.restoreAction })).toHaveCount(0);
    } finally {
      await s.ctx.close();
    }
  } finally {
    await cleanup(fx);
  }
});

test("[ARC-E2E5] equipo: archivar a un co-titular → Archivados › Equipo › Restaurar vuelve sin «Co-titular» y entra", async ({ browser }) => {
  test.setTimeout(180_000);
  let fx: ArcTenant | null = null;
  let co: (User & { membershipId: string }) | null = null;
  try {
    fx = await withDb((db) => createArcTenant(db, "Equipo"));
    const f = fx;
    co = await withDb((db) => addCoOwner(db, f, "Camila Cotitular Arc"));
    const member = co;
    const mem = () =>
      withDb((db) =>
        db.membership.findUniqueOrThrow({
          where: { id: member.membershipId },
          select: { archivedAt: true, archivedByUserId: true, disabledAt: true, disabledReason: true, grantCoOwner: true },
        })
      );
    const s = await staffLogin(browser, f.owner);
    try {
      const page = s.page;
      await page.goto("/configuracion?tab=usuarios");
      const row = page.locator(`li[data-member="${member.membershipId}"]`);
      await expect(row.locator("[data-co-owner-badge]")).toBeVisible();
      await row.getByRole("button", { name: /^Acciones para / }).click();
      await row.getByRole("menuitem", { name: ARCHIVE_COPY.archiveAction, exact: true }).click();
      const dlg = confirmDialog(page, /^¿Archivar a /);
      await expect(dlg).toContainText(ARCHIVE_COPY.confirmArchive);
      await dlg.getByRole("button", { name: ARCHIVE_COPY.archiveAction, exact: true }).click();
      await expect(toastText(page, ARCHIVE_COPY.archivedToast)).toBeVisible();
      await expect(row).toHaveCount(0);
      // C-ARC11: archivada + deshabilitada MANUAL (subir de plan no la reactiva) + sin «Co-titular».
      await expect.poll(async () => (await mem()).archivedAt !== null).toBe(true);
      const archived = await mem();
      expect(archived).toMatchObject({ archivedByUserId: f.owner.id, disabledReason: "MANUAL", grantCoOwner: false });
      expect(archived.disabledAt).not.toBeNull();

      await openArchivados(page);
      await archivadosChip(page, "Equipo").click();
      const arch = archivadosRow(page, member.email);
      await arch.getByRole("button", { name: ARCHIVE_COPY.restoreAction, exact: true }).click();
      // ZB-9: restaurar a alguien del Equipo le devuelve el acceso y ocupa un lugar: pasa por confirm.
      const dlgRestore = confirmDialog(page, /^¿Restaurar a /);
      await expect(dlgRestore).toContainText(RESTORE_MEMBER.message);
      await dlgRestore.getByRole("button", { name: RESTORE_MEMBER.confirmLabel, exact: true }).click();
      await expect(toastText(page, ARCHIVE_COPY.restored)).toBeVisible();
      await expect.poll(async () => (await mem()).archivedAt).toBeNull();
      expect(await mem()).toEqual({ archivedAt: null, archivedByUserId: null, disabledAt: null, disabledReason: null, grantCoOwner: false });

      await page.goto("/configuracion?tab=usuarios");
      await expect(row).toBeVisible();
      await expect(row.locator("[data-co-owner-badge]")).toHaveCount(0);
    } finally {
      await s.ctx.close();
    }
    // Restaurada, la persona vuelve a entrar (form real de /login, IP propia).
    const back = await staffLogin(browser, member);
    await back.ctx.close();
  } finally {
    await cleanup(fx, [co]);
  }
});

test("[ARC-E2E6] @390 portal: «Eliminar mi cuenta» archiva y desvincula → Plataforma restaura y re-vincula", async ({ browser }) => {
  test.setTimeout(240_000);
  let clinics: PpClinic[] = [];
  let email = "";
  let sa: User | null = null;
  try {
    const setup = await withDb(async (db) => {
      const u = await createPortalPasswordUser(db, "Rocío");
      const a = await createPpClinic(db, "Kine Baja A E2E");
      const b = await createPpClinic(db, "Kine Baja B E2E");
      const pa = await addPortalPatientWithBooking(db, a, { firstName: "Rocío", lastName: "Baja A", email: u.email, day: arDay(3), hour: 10, userId: u.id });
      const pb = await addPortalPatientWithBooking(db, b, { firstName: "Rocío", lastName: "Baja B", email: u.email, day: arDay(4), hour: 11, userId: u.id });
      const live = await db.patientUserAddress.create({
        data: { userId: u.id, label: "Casa", line: "Av. Pellegrini 1200", city: "Rosario", provinceCode: "S", isPrimary: true },
        select: { id: true },
      });
      const quitado = await db.patientUserAddress.create({
        data: {
          userId: u.id,
          label: "Trabajo",
          line: "Córdoba 950",
          city: "Rosario",
          provinceCode: "S",
          archivedAt: new Date(Date.now() - 86_400_000),
          archivedReason: "user",
        },
        select: { id: true },
      });
      return { u, a, b, pa: pa.patientId, pb: pb.patientId, live: live.id, quitado: quitado.id };
    });
    clinics = [setup.a, setup.b];
    email = setup.u.email;
    const { u } = setup;
    const addr = (id: string) => withDb((db) => db.patientUserAddress.findUniqueOrThrow({ where: { id }, select: { archivedAt: true, archivedReason: true } }));
    const patient = (id: string) =>
      withDb((db) => db.patient.findUniqueOrThrow({ where: { id }, select: { userId: true, portalUnlinkedUserId: true, portalUnlinkedAt: true } }));
    const profile = () =>
      withDb((db) =>
        db.userProfile.findUniqueOrThrow({ where: { id: u.id }, select: { archivedAt: true, archivedReason: true, disabledAt: true, disabledReason: true } })
      );

    // ── Portal (390): las dos fichas vinculadas, «Domicilios quitados» y la baja ──
    const portal = await portalLogin(browser, u);
    try {
      const page = portal.page;
      await page.goto("/portal");
      await expect(page.locator("a[data-hub-booking]")).toHaveCount(2);

      await page.goto("/portal/ajustes");
      // GA SET-3 (C-SET23): en Mi cuenta el hint de Domicilios también nombra «Domicilios quitados»: se apunta al título.
      await expect(page.getByRole("heading", { name: ARCHIVED_ADDRESSES_COPY.title })).toBeVisible();
      await page.locator(`[data-restore-address="${setup.quitado}"]`).click();
      await expect(page.getByText(ARCHIVED_ADDRESSES_COPY.restored)).toBeVisible();
      await expect.poll(async () => (await addr(setup.quitado)).archivedAt).toBeNull();
      await expectNoPageScrollX(page);

      await page.getByRole("button", { name: DELETE_COPY.row }).click();
      const sheet = page.getByRole("dialog");
      await expect(sheet).toBeVisible();
      const send = sheet.getByRole("button", { name: DELETE_COPY.send, exact: true });
      await expect(send).toBeDisabled();
      await sheet.getByRole("checkbox", { name: DELETE_COPY.check }).check();
      await send.click();
      // El aviso «Diste de baja tu cuenta…» y el cierre de sesión los fija [ARC-E2E6b] (ARC-E2E-H1 = ARC-U-PORT-H2,
      // arreglado en ZF1/ZF2). Acá se aceptan los dos finales: este escenario mira lo que pasó en la base y la
      // restauración desde Plataforma.
      const done = page.locator('[data-deletion="archived"]');
      const signIn = page.getByRole("heading", { level: 1, name: PORTAL_AUTH_COPY.heroTitle });
      await expect(done.or(signIn)).toBeVisible();
      if (await done.isVisible()) await page.getByRole("button", { name: DELETE_COPY.home, exact: true }).click();
      await page.waitForURL((url) => url.pathname === "/portal");
      // Sesión cerrada: el inicio del portal es el ingreso.
      await expect(signIn).toBeVisible();
    } finally {
      await portal.ctx.close();
    }

    // C-ARC8: perfil archivado y deshabilitado, domicilios con motivo `account`, fichas desvinculadas CON rastro.
    const archived = await profile();
    expect(archived).toMatchObject({ archivedReason: "portal_self", disabledReason: "portal_account_archived" });
    expect(archived.archivedAt).not.toBeNull();
    expect(archived.disabledAt).not.toBeNull();
    const pup = await withDb((db) => db.patientUserProfile.findUniqueOrThrow({ where: { userId: u.id }, select: { archivedAt: true } }));
    expect(pup.archivedAt).not.toBeNull();
    for (const id of [setup.live, setup.quitado]) expect((await addr(id)).archivedReason).toBe("account");
    for (const id of [setup.pa, setup.pb]) {
      const r = await patient(id);
      expect(r).toMatchObject({ userId: null, portalUnlinkedUserId: u.id });
      expect(r.portalUnlinkedAt).not.toBeNull();
    }
    // Mientras tanto el consultorio B archiva su ficha (restaurar la cuenta no la re-vincula, D-ARC-17).
    await withDb((db) => db.patient.update({ where: { id: setup.pb }, data: { archivedAt: new Date() } }));

    // ── Plataforma › usuario › «Restaurar cuenta» (riesgo alto: step-up con un código de recuperación) ──
    sa = await withDb((db) => createArcSuperadmin(db));
    const plat = await platformLogin(browser, sa, `/plataforma/usuarios/${u.id}`);
    try {
      const page = plat.page;
      await expect(page.getByText("Cuenta archivada").first()).toBeVisible();
      // Una archivada no ofrece «Habilitar» (rebotaría con `accountRestoreFirst`).
      await expect(page.getByRole("button", { name: "Habilitar", exact: true })).toHaveCount(0);
      await page.getByRole("button", { name: PLAT.confirmLabel, exact: true }).click();
      const dlg = confirmDialog(page, PLAT.confirmTitle);
      await dlg.getByRole("button", { name: PLAT.confirmLabel, exact: true }).click();
      await expect(toastText(page, PLAT.toastTitle)).toBeVisible();
      await expect(page.getByText(PLAT.toastBody)).toBeVisible();
      await expect(page.getByText("Cuenta archivada")).toHaveCount(0);
    } finally {
      await plat.ctx.close();
    }

    expect(await profile()).toEqual({ archivedAt: null, archivedReason: null, disabledAt: null, disabledReason: null });
    expect(await patient(setup.pa)).toEqual({ userId: u.id, portalUnlinkedUserId: null, portalUnlinkedAt: null });
    expect((await patient(setup.pb)).userId).toBeNull();
    for (const id of [setup.live, setup.quitado]) expect(await addr(id)).toEqual({ archivedAt: null, archivedReason: null });

    // ── El portal vuelve, con la ficha re-vinculada (la de B quedó afuera) ──
    const again = await portalLogin(browser, u);
    try {
      await again.page.goto("/portal");
      await expect(again.page.locator("a[data-hub-booking]")).toHaveCount(1);
    } finally {
      await again.ctx.close();
    }
  } finally {
    await withDb(async (db) => {
      await cleanupPp(db, clinics, email ? [email] : []);
      await deleteArcSuperadmin(db, sa);
    });
  }
});

/**
 * ARC-E2E-H1 (= ARC-U-PORT-H2): la action ya no toca cookies (en Next 14 eso re-renderizaba /portal/ajustes sin sesión
 * y el paciente caía en el ingreso sin ver «Diste de baja tu cuenta…») y «Ir al inicio» cierra la sesión con POST a
 * `/api/auth/sign-out?next=/portal` (ZF1 `lib/patient-user-profile.ts` + ZF2 `delete-account.tsx`).
 */
test("[ARC-E2E6b] @390 portal: «Dar de baja mi cuenta» muestra el aviso y «Ir al inicio» cierra la sesión (ARC-E2E-H1)", async ({ browser }) => {
  test.setTimeout(120_000);
  let clinics: PpClinic[] = [];
  let email = "";
  try {
    const setup = await withDb(async (db) => {
      const u = await createPortalPasswordUser(db, "Lara");
      const a = await createPpClinic(db, "Kine Aviso Baja E2E");
      const pa = await addPortalPatientWithBooking(db, a, { firstName: "Lara", lastName: "Aviso Baja", email: u.email, day: arDay(3), hour: 9, userId: u.id });
      return { u, a, pa: pa.patientId };
    });
    clinics = [setup.a];
    email = setup.u.email;
    const portal = await portalLogin(browser, setup.u);
    try {
      const page = portal.page;
      // GA SET-3 (C-SET23): «Ajustes» se juntó con Perfil en «Mi cuenta»; `/portal/ajustes` redirige a `/portal/perfil#cuenta`.
      await page.goto("/portal/perfil#cuenta");
      await page.getByRole("button", { name: DELETE_COPY.row }).click();
      const sheet = page.getByRole("dialog");
      await sheet.getByRole("checkbox", { name: DELETE_COPY.check }).check();
      await sheet.getByRole("button", { name: DELETE_COPY.send, exact: true }).click();
      await expect(page.locator('[data-deletion="archived"]')).toHaveText(DELETE_COPY.done);
      expect(new URL(page.url()).pathname).toBe("/portal/perfil");
      await page.getByRole("button", { name: DELETE_COPY.home, exact: true }).click();
      await page.waitForURL((url) => url.pathname === "/portal");
      await expect(page.getByRole("heading", { level: 1, name: PORTAL_AUTH_COPY.heroTitle })).toBeVisible();
      // La sesión se cerró de verdad (sin cookies `sb-*`), no solo se navegó.
      expect((await portal.ctx.cookies()).filter((c) => c.name.startsWith("sb-"))).toEqual([]);
    } finally {
      await portal.ctx.close();
    }
    const r = await withDb((db) => db.userProfile.findUniqueOrThrow({ where: { id: setup.u.id }, select: { archivedReason: true } }));
    expect(r.archivedReason).toBe("portal_self");
  } finally {
    await withDb((db) => cleanupPp(db, clinics, email ? [email] : []));
  }
});

test("[ARC-E2E7] @390 Archivados a 390: chips, fila y Restaurar sin scroll horizontal", async ({ browser }) => {
  test.setTimeout(120_000);
  let fx: ArcTenant | null = null;
  try {
    fx = await withDb(async (db) => {
      const f = await createArcTenant(db, "Movil");
      // Precondición: un servicio ya archivado (lo que dejó «Archivar» en Servicios; ver [ARC-E2E3] por la UI).
      await db.service.update({ where: { id: f.serviceB.id }, data: { archivedAt: new Date(), archivedByUserId: f.owner.id } });
      return f;
    });
    const f = fx;
    const s = await staffLogin(browser, f.owner, { width: 390, height: 844 });
    try {
      const page = s.page;
      await openArchivados(page);
      await expect(archivadosChip(page, "Servicios")).toHaveAttribute("aria-pressed", "true");
      const arch = archivadosRow(page, f.serviceB.name);
      await expect(arch).toBeVisible();
      await expect(page.getByRole("link", { name: ARCHIVE_COPY.patientsLink })).toHaveAttribute("href", "/pacientes?filter=archived");
      await expectNoPageScrollX(page);
      await arch.getByRole("button", { name: ARCHIVE_COPY.restoreAction, exact: true }).click();
      await expect(toastText(page, ARCHIVE_COPY.restored)).toBeVisible();
      await expect(page.getByText(ARCHIVE_COPY.empty)).toBeVisible();
      await expectNoPageScrollX(page);
      expect(await withDb((db) => db.service.findUniqueOrThrow({ where: { id: f.serviceB.id }, select: { archivedAt: true } }))).toEqual({ archivedAt: null });
    } finally {
      await s.ctx.close();
    }
  } finally {
    await cleanup(fx);
  }
});
