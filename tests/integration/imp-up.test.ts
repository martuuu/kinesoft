/**
 * BC1 W2 · IMP-UP — «Importar pacientes»: subida, staging y vista previa (`lib/patient-import.ts`).
 *
 * Contratos (literales de `wip-20/bc-design-imp.md`):
 *  - C-IMP2: «Importan solo `tenant.sensitive` (Titular y co-titular). Chequeo con
 *    `memberCapabilitiesForActor(actor).has("tenant.sensitive")` (o el helper vigente equivalente) y `!actor.support`,
 *    en TODA action, página y ruta de importación (incluye ver la vista previa). Logs solo con ids y conteos; nunca
 *    nombre, DNI ni contacto. Página separada que muestra TODAS las coincidencias y conflictos en tablas ANTES de
 *    confirmar.»
 *  - C-IMP4: clasificación (archivados siempre mirados; DNI repetido; mismo DNI + otro nombre → conflicto).
 *  - §B.1 topes (4 MB, 10.000 filas, 40 columnas, 500 caracteres por celda), §B.6 vista previa de a 50 armada en el
 *    server, §B.11 rate limits (subida 6/h, decisiones 120/min, tenant+usuario).
 *
 *   [IMP-UP1] cada rol que no es Titular/co-titular y SOPORTE → rechazo en TODA action y lectura, SIN escribir
 *             (CF6d, QF-ACT: también `setImportRowNote`, C-QF-IMP3).
 *   [IMP-UP1b] IMP-UP-1: `tenant.sensitive` por «Configuración» (Administrador/a, Profesional) tampoco alcanza.
 *   [IMP-UP2] un lote abierto por consultorio (también en carrera); descartar lo libera.
 *   [IMP-UP3] topes del archivo → rechazo sin escribir; la celda larga se corta con aviso.
 *   [IMP-UP4] rate limits: 7.ª subida en la hora y 121.ª decisión en el minuto → rechazo sin escribir; por usuario.
 *   [IMP-UP5] staging de 6.231 filas sintéticas en < 10 s con los conteos del generador; logs y audit sin PHI.
 *   [IMP-UP6] XLSX en castellano (ExcelJS en el test) con la hoja «Control duplicados» que NO se importa.
 *   [IMP-UP7] decisiones, mapeo, obras sociales y asignación con `expectedVersion`; NEEDS_REVIEW en COMMITTING.
 *   [IMP-UP8] vista previa paginada de a 50 (unidades con sus filas, coincidencia de la base, errores) y aislada.
 *
 * Símbolos reales contra la DB; solo se mockea la sesión de Supabase (integration-setup). Tres roles:
 * `npm run test:integration -- imp-up` (kinesoft_app, RLS), `:owner` (BYPASSRLS = prod) y `:service`.
 * Datos 100% sintéticos (nunca `.docs/*.csv` ni `.docs/*.xlsx`).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import ExcelJS from "exceljs";
import { cookies } from "next/headers";
import {
  createPatientImport,
  discardPatientImport,
  getOpenPatientImport,
  getPatientImportBatch,
  listPatientImportRows,
  setImportAssignment,
  setImportDecisions,
  setImportInsurerMap,
  setImportMapping,
  setImportRowNote,
} from "@/lib/patient-import";
import { commitPatientImportChunk } from "@/lib/patient-import-commit";
import { undoPatientImportChunk } from "@/lib/patient-import-undo";
import { ACCEPT_SUGGESTIONS, IMPORT_PAGE_SIZE } from "@/lib/patient-import-types";
import { IMPORT_ERROR_COPY } from "@/lib/patient-import/copy";
import { matchKey } from "@/lib/catalog/normalize";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { logger } from "@/lib/logger";
import { SUPPORT_COOKIE, makeSupportCookieValue } from "@/lib/support-session-internal";
import { generateSynthImport, toDrappCsv, DRAPP_HEADER } from "@/tests/fixtures/patient-import/synth";
import {
  ownerClient,
  createEphemeralTenant,
  addPractitioner,
  addStaff,
  addInsurer,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";

const RUN = process.env.INTEGRATION === "1";

type Drapp = Partial<Record<(typeof DRAPP_HEADER)[number], string>>;

const cell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
/** CSV con el encabezado de drapp (las columnas que no vienen, vacías). */
function drappCsv(rows: Drapp[]): string {
  return [DRAPP_HEADER.join(","), ...rows.map((r) => DRAPP_HEADER.map((h) => cell(r[h] ?? "")).join(","))].join("\n") + "\n";
}
function fileForm(content: string | Uint8Array, name = "pacientes.csv"): FormData {
  const fd = new FormData();
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  fd.set("file", new File([bytes as Uint8Array<ArrayBuffer>], name));
  return fd;
}
const ok = <T,>(r: { ok: true; data: T } | { ok: false; error: string }): T => {
  if (!r.ok) throw new Error(`esperaba ok, vino: ${r.error}`);
  return r.data;
};

describe.skipIf(!RUN)("[IMP-UP] Importar pacientes: subida, staging y vista previa", () => {
  let db: PrismaClient;
  const tenants: EphemeralTenant[] = [];
  const extraUsers: string[] = [];

  async function tenant(): Promise<EphemeralTenant> {
    const t = await createEphemeralTenant(db);
    tenants.push(t);
    return t;
  }
  async function coOwner(t: EphemeralTenant): Promise<string> {
    const k = await addPractitioner(db, t, "PRACTITIONER");
    await db.membership.update({
      where: { userId_tenantId: { userId: k.userId, tenantId: t.tenantId } },
      data: { grantCoOwner: true },
    });
    return k.userId;
  }
  const batchesOf = (tenantId: string) =>
    db.patientImportBatch.findMany({ where: { tenantId }, orderBy: { createdAt: "asc" } });
  const rowsOf = (batchId: string) => db.patientImportRow.findMany({ where: { batchId }, orderBy: { rowNumber: "asc" } });
  const importAudits = (tenantId: string) =>
    db.auditEvent.findMany({ where: { tenantId, action: { startsWith: "patientImport." } }, orderBy: { createdAt: "asc" } });

  const SMALL = drappCsv([
    { firstName: "Ana", lastName: "Gómez", identification: "30111222", id: "ext-1" },
    { firstName: "Bruno", lastName: "Paz", identification: "30111333", id: "ext-2" },
  ]);

  beforeAll(async () => {
    db = ownerClient();
  });

  afterAll(async () => {
    if (!db) return;
    await db.supportSession.deleteMany({ where: { superadminId: { in: extraUsers } } });
    for (const t of tenants) await t.cleanup();
    await db.userProfile.deleteMany({ where: { id: { in: extraUsers } } });
    await db.$disconnect();
  });

  beforeEach(() => {
    __rateLimitInternals.reset();
    cookies().delete(SUPPORT_COOKIE);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ── [IMP-UP1] ────────────────────────────────────────────────────────────────────────────────────────────────

  it("[IMP-UP1] sin `tenant.sensitive` (Administrador/a y Profesional sin «Configuración», Secretaria y Facturación aun con ella) y soporte: rechazo en TODA action y lectura, sin escribir; titular y co-titular sí", async () => {
    const A = await tenant();
    const co = await coOwner(A);
    const admin = (await addStaff(db, A, "ADMIN", { grantSettings: false, grantBilling: true })).userId;
    // Corte de staff (T3, C-AS1): con «Configuración» y «Planes y pagos» igual no reciben lo delicado.
    const sec = (await addStaff(db, A, "ASSISTANT", { grantSettings: true, grantBilling: true })).userId;
    const kine = (await addPractitioner(db, A, "PRACTITIONER")).userId;
    const billing = (await addStaff(db, A, "BILLING", { grantSettings: true, grantBilling: true })).userId;
    const superadmin = `test-user-${uniqueSuffix()}`;
    extraUsers.push(superadmin);
    await db.userProfile.create({
      data: { id: superadmin, email: `${superadmin}@test.local`, fullName: "Soporte", isPlatformAdmin: true },
    });
    const session = await db.supportSession.create({
      data: { tenantId: A.tenantId, superadminId: superadmin, reason: "Ayuda con la importación de pacientes" },
    });

    const denied: { who: string; as: () => void; error: string }[] = [
      { who: "ADMIN", as: () => asUser(admin), error: IMPORT_ERROR_COPY.forbidden },
      { who: "ASSISTANT", as: () => asUser(sec), error: IMPORT_ERROR_COPY.forbidden },
      { who: "PRACTITIONER", as: () => asUser(kine), error: IMPORT_ERROR_COPY.forbidden },
      { who: "BILLING", as: () => asUser(billing), error: IMPORT_ERROR_COPY.forbidden },
      {
        who: "soporte",
        as: () => {
          asUser(superadmin);
          cookies().set(SUPPORT_COOKIE, makeSupportCookieValue(session.id, superadmin));
        },
        error: IMPORT_ERROR_COPY.support,
      },
    ];

    // Sin lote: ninguno puede subir.
    for (const d of denied) {
      d.as();
      const r = await createPatientImport(fileForm(SMALL));
      expect(r, d.who).toEqual({ ok: false, error: d.error });
      cookies().delete(SUPPORT_COOKIE);
    }
    expect(await batchesOf(A.tenantId)).toHaveLength(0);
    expect(await db.patientImportRow.count({ where: { tenantId: A.tenantId } })).toBe(0);

    // El titular sube; los demás no pueden ni mirarlo ni tocarlo.
    asUser(A.userId);
    const { batchId } = ok(await createPatientImport(fileForm(SMALL)));
    const before = (await batchesOf(A.tenantId))[0];
    const mapping = before.mapping;
    for (const d of denied) {
      d.as();
      const calls = {
        create: await createPatientImport(fileForm(SMALL)),
        mapping: await setImportMapping(batchId, mapping, 0),
        insurers: await setImportInsurerMap(batchId, {}, 0),
        assign: await setImportAssignment(batchId, A.practitionerId, 0),
        decide: await setImportDecisions(batchId, ACCEPT_SUGGESTIONS, 0),
        decideRows: await setImportDecisions(batchId, [{ rowNumber: 2, decision: "DISCARD" }], 0),
        // CF6d (C-QF-IMP3): la nota de una fila pasa por el mismo `importGate` (Secretaria incluida: el import es del Titular).
        rowNote: await setImportRowNote(batchId, 2, "Nota de prueba", 0),
        discard: await discardPatientImport(batchId),
        open: await getOpenPatientImport(),
        summary: await getPatientImportBatch(batchId),
        list: await listPatientImportRows(batchId, "new", 1),
        errors: await listPatientImportRows(batchId, "errors", 1),
      };
      for (const [name, r] of Object.entries(calls)) expect(r, `${d.who} · ${name}`).toEqual({ ok: false, error: d.error });
      cookies().delete(SUPPORT_COOKIE);
    }
    const after = await batchesOf(A.tenantId);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ status: "DRAFT", version: 0, assignPractitionerId: null });
    expect(after[0].updatedAt).toEqual(before.updatedAt);
    expect((await rowsOf(batchId)).every((r) => r.decision === null && r.note === null)).toBe(true);
    expect((await importAudits(A.tenantId)).map((a) => a.action)).toEqual(["patientImport.create"]);

    // El co-titular (CF3b) sí: ve la vista previa y descarta.
    asUser(co);
    expect(ok(await getOpenPatientImport())).toMatchObject({ batchId, status: "DRAFT" });
    expect(ok(await getPatientImportBatch(batchId)).rowCount).toBe(2);
    expect(ok(await discardPatientImport(batchId))).toEqual({ status: "DISCARDED" });
    expect((await importAudits(A.tenantId)).map((a) => [a.action, a.actorId])).toEqual([
      ["patientImport.create", A.userId],
      ["patientImport.discard", co],
    ]);
  });

  it("[IMP-UP1b] IMP-UP-1 (default de INT-W3, revertible): `tenant.sensitive` NO alcanza; el Administrador/a y el Profesional CON «Configuración» no importan, ni leen, ni confirman, ni deshacen (solo Titular y co-titular, `account.export`)", async () => {
    // La decisión 24 de Martin dice «solo Titular y co-titular». Desde T3 (C-AS1) `tenant.sensitive` también llega por
    // «Configuración» al Administrador/a y al Profesional: el corte es `tenant.sensitive` + `account.export` (el mismo
    // predicado que el export del consultorio, `lib/patient-import/access.ts`). Antes de INT-W3 este test fijaba que sí
    // importaban; revertir el default = volver a `tenant.sensitive` en `canImportPatients` y dar vuelta esto.
    const A = await tenant();
    asUser(A.userId);
    const { batchId } = ok(await createPatientImport(fileForm(SMALL)));
    const before = (await batchesOf(A.tenantId))[0];
    const admin = (await addStaff(db, A, "ADMIN", { grantSettings: true })).userId;
    const kine = await addPractitioner(db, A, "PRACTITIONER");
    await db.membership.update({
      where: { userId_tenantId: { userId: kine.userId, tenantId: A.tenantId } },
      data: { grantSettings: true },
    });
    const forbidden = { ok: false, error: IMPORT_ERROR_COPY.forbidden };
    for (const [who, uid] of [["ADMIN", admin], ["PRACTITIONER", kine.userId]] as const) {
      asUser(uid);
      expect(await createPatientImport(fileForm(SMALL)), who).toEqual(forbidden);
      expect(await getOpenPatientImport(), who).toEqual(forbidden);
      expect(await getPatientImportBatch(batchId), who).toEqual(forbidden);
      expect(await listPatientImportRows(batchId, "new", 1), who).toEqual(forbidden);
      expect(await setImportAssignment(batchId, null, 0), who).toEqual(forbidden);
      expect(await discardPatientImport(batchId), who).toEqual(forbidden);
      expect(await commitPatientImportChunk(batchId, 0), who).toEqual(forbidden);
      expect(await undoPatientImportChunk(batchId), who).toEqual(forbidden);
    }
    // Nada se escribió: el borrador sigue igual y el único audit es la subida del Titular.
    const after = await batchesOf(A.tenantId);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ status: "DRAFT", version: 0 });
    expect(after[0].updatedAt).toEqual(before.updatedAt);
    expect((await importAudits(A.tenantId)).map((x) => x.action)).toEqual(["patientImport.create"]);
  });

  // ── [IMP-UP2] ────────────────────────────────────────────────────────────────────────────────────────────────

  it("[IMP-UP2] un lote abierto por consultorio: la segunda subida no escribe; en carrera gana una; descartar libera", async () => {
    const B = await tenant();
    const co = await coOwner(B);
    asUser(B.userId);
    const first = ok(await createPatientImport(fileForm(SMALL)));
    asUser(co);
    expect(await createPatientImport(fileForm(SMALL))).toEqual({ ok: false, error: IMPORT_ERROR_COPY.openBatch });
    expect(await batchesOf(B.tenantId)).toHaveLength(1);
    expect(await db.patientImportRow.count({ where: { tenantId: B.tenantId } })).toBe(2);
    expect(await db.patient.count({ where: { tenantId: B.tenantId } })).toBe(0);

    // Descartado = cerrado: libera el consultorio y no se puede tocar más.
    ok(await discardPatientImport(first.batchId));
    expect(await setImportAssignment(first.batchId, null, 1)).toEqual({ ok: false, error: IMPORT_ERROR_COPY.closed });
    expect(await discardPatientImport(first.batchId)).toEqual({ ok: false, error: IMPORT_ERROR_COPY.closed });
    expect(ok(await getOpenPatientImport())).toBeNull();

    // Carrera: titular y co-titular suben a la vez. El único parcial `PatientImportBatch_open_key` deja pasar uno.
    // (`asUser` es global: cada llamada lee la sesión al arrancar, antes del primer await de la otra.)
    asUser(B.userId);
    const p1 = createPatientImport(fileForm(SMALL));
    asUser(co);
    const p2 = createPatientImport(fileForm(SMALL));
    const results = await Promise.all([p1, p2]);
    const wins = results.filter((r) => r.ok);
    expect(wins).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, error: IMPORT_ERROR_COPY.openBatch }]);
    const open = (await batchesOf(B.tenantId)).filter((b) => b.status === "DRAFT");
    expect(open).toHaveLength(1);
    expect(await db.patientImportRow.count({ where: { tenantId: B.tenantId, batchId: open[0].id } })).toBe(2);
    expect(
      (await importAudits(B.tenantId)).filter((a) => a.action === "patientImport.create"),
    ).toHaveLength(2);
  });

  // ── [IMP-UP3] ────────────────────────────────────────────────────────────────────────────────────────────────

  it("[IMP-UP3] topes: 4 MB, 10.000 filas, 40 columnas, vacío, .xls viejo → rechazo sin escribir; celda > 500 se corta con aviso", async () => {
    const D = await tenant();
    asUser(D.userId);
    const big = new Uint8Array(4 * 1024 * 1024 + 1).fill(0x61);
    const manyRows = drappCsv(
      Array.from({ length: 10_001 }, (_, i) => ({ firstName: "N", lastName: `A${i}`, identification: String(20_000_000 + i) })),
    );
    const manyCols =
      Array.from({ length: 41 }, (_, i) => (i === 0 ? "Nombre" : i === 1 ? "Apellido" : `extra${i}`)).join(",") +
      "\n" +
      Array.from({ length: 41 }, (_, i) => (i === 0 ? "Ana" : i === 1 ? "Gómez" : "x")).join(",") +
      "\n";
    const ole2 = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]);
    const cases: [string, FormData, string][] = [
      ["> 4 MB", fileForm(big), IMPORT_ERROR_COPY.fileTooBig],
      ["10.001 filas", fileForm(manyRows), IMPORT_ERROR_COPY.tooManyRows],
      ["41 columnas", fileForm(manyCols), IMPORT_ERROR_COPY.tooManyColumns],
      ["0 bytes", fileForm(new Uint8Array(0)), IMPORT_ERROR_COPY.emptyFile],
      ["solo encabezado", fileForm(drappCsv([])), IMPORT_ERROR_COPY.emptyFile],
      [".xls (OLE2)", fileForm(ole2, "viejo.xls"), IMPORT_ERROR_COPY.unreadable],
      ["sin archivo", new FormData(), IMPORT_ERROR_COPY.emptyFile],
    ];
    for (const [name, fd, error] of cases) {
      __rateLimitInternals.reset();
      expect(await createPatientImport(fd), name).toEqual({ ok: false, error });
    }
    expect(await batchesOf(D.tenantId)).toHaveLength(0);
    expect(await importAudits(D.tenantId)).toHaveLength(0);

    // La celda larga NO rechaza: se corta a 500 y la fila lleva CELL_TRUNCATED; texto fuera del encabezado → ROW_EXTRA_CELLS.
    __rateLimitInternals.reset();
    const long = "Z".repeat(600);
    const csv = drappCsv([
      { firstName: "Ana", lastName: long, identification: "30111222" },
      { firstName: "Bruno", lastName: "Paz", identification: "30111333" },
    ]).replace(/\n$/, ",sobra\n");
    const { batchId } = ok(await createPatientImport(fileForm(csv)));
    const rows = await rowsOf(batchId);
    expect(rows).toHaveLength(2);
    const r2 = rows.find((r) => r.rowNumber === 2)!;
    const r3 = rows.find((r) => r.rowNumber === 3)!;
    expect(r2.warnings).toContain("CELL_TRUNCATED");
    expect((r2.data as { row: { lastName: string } }).row.lastName.length).toBeLessThanOrEqual(500);
    expect(r3.warnings).toContain("ROW_EXTRA_CELLS");
    expect(r3.warnings).not.toContain("CELL_TRUNCATED");
  });

  // ── [IMP-UP4] ────────────────────────────────────────────────────────────────────────────────────────────────

  it("[IMP-UP4] rate limits por consultorio+usuario: la 7.ª subida de la hora y la 121.ª decisión del minuto no escriben", async () => {
    const E = await tenant();
    const co = await coOwner(E);
    asUser(E.userId);
    // §B.11: cada intento cuenta, también el rechazado por el archivo (es lo caro).
    for (let i = 0; i < 6; i++) {
      expect(await createPatientImport(fileForm(new Uint8Array(0)))).toEqual({ ok: false, error: IMPORT_ERROR_COPY.emptyFile });
    }
    expect(await createPatientImport(fileForm(SMALL))).toEqual({ ok: false, error: IMPORT_ERROR_COPY.rateLimited });
    expect(await batchesOf(E.tenantId)).toHaveLength(0);

    // Otro usuario del mismo consultorio tiene su propio cupo.
    asUser(co);
    const { batchId } = ok(await createPatientImport(fileForm(SMALL)));

    // Decisiones: 120 por minuto (los rechazados por datos inválidos también cuentan).
    for (let i = 0; i < 120; i++) {
      const r = await setImportAssignment(batchId, null, -1);
      expect(r.ok).toBe(false);
    }
    expect(await setImportAssignment(batchId, E.practitionerId, 0)).toEqual({ ok: false, error: IMPORT_ERROR_COPY.rateLimited });
    expect(await setImportDecisions(batchId, ACCEPT_SUGGESTIONS, 0)).toEqual({ ok: false, error: IMPORT_ERROR_COPY.rateLimited });
    expect(await discardPatientImport(batchId)).toEqual({ ok: false, error: IMPORT_ERROR_COPY.rateLimited });
    const [b] = await batchesOf(E.tenantId);
    expect(b).toMatchObject({ status: "DRAFT", version: 0, assignPractitionerId: null });
    // Las lecturas no consumen ni se frenan (la vista previa se recorre de a 50).
    expect(ok(await getPatientImportBatch(batchId)).version).toBe(0);
    // El titular (otro usuario) sigue decidiendo.
    asUser(E.userId);
    expect(ok(await setImportAssignment(batchId, E.practitionerId, 0))).toEqual({ version: 1 });
  }, 60_000);

  // ── [IMP-UP5] + [IMP-UP8] ────────────────────────────────────────────────────────────────────────────────────

  describe("archivo sintético de 6.231 filas", () => {
    const DS = generateSynthImport();
    let F: EphemeralTenant;
    let batchId: string;
    let ms = 0;
    const logged: string[] = [];

    beforeAll(async () => {
      F = await tenant();
      asUser(F.userId);
      __rateLimitInternals.reset();
      for (const lvl of ["debug", "info", "warn", "error"] as const) {
        vi.spyOn(logger, lvl).mockImplementation(((...args: unknown[]) => {
          logged.push(JSON.stringify(args));
        }) as never);
      }
      const t0 = Date.now();
      batchId = ok(await createPatientImport(fileForm(toDrappCsv(DS.rows), "export-drapp.csv"))).batchId;
      ms = Date.now() - t0;
      vi.restoreAllMocks();
    }, 120_000);

    it("[IMP-UP5] staging en < 10 s, una fila por fila del archivo y los conteos del generador", async () => {
      expect(ms).toBeLessThan(10_000);
      const [b] = await batchesOf(F.tenantId);
      expect(b).toMatchObject({ id: batchId, status: "DRAFT", source: "drapp", fileKind: "csv", rowCount: 6231, version: 0 });
      expect(await db.patientImportRow.count({ where: { batchId } })).toBe(6231);
      expect(await db.patient.count({ where: { tenantId: F.tenantId } })).toBe(0);
      const summary = ok(await getPatientImportBatch(batchId));
      expect(summary.needsMapping).toBe(false);
      expect(summary.counts.rows).toBe(6231);
      expect(summary.counts.byKind).toEqual(DS.expected.unitsByKind);
      expect(summary.counts.undecided).toBe(DS.expected.unitsByKind.CONFLICT);
      expect(summary.counts.noDni).toBe(DS.expected.missingDniUnits);
      expect(summary.tabCounts).toMatchObject({
        new: DS.expected.unitsByKind.NEW,
        merged: DS.expected.unitsByKind.MERGED,
        conflicts: DS.expected.unitsByKind.CONFLICT,
        fill: 0,
        reactivate: 0,
      });
      // Una sugerencia de obra social por grupo, y el mapa por defecto = las sugerencias.
      expect(summary.coverageGroups.length).toBeGreaterThan(0);
      for (const g of summary.coverageGroups) expect(g.decision).toEqual(g.suggestion);
    });

    it("[IMP-UP5] logs y audit sin PHI: ningún DNI, email ni apellido del archivo", async () => {
      expect(logged.some((l) => l.includes("patientImport.create"))).toBe(true);
      const audits = await importAudits(F.tenantId);
      expect(audits.map((a) => a.action)).toEqual(["patientImport.create"]);
      const haystack = [...logged, ...audits.map((a) => JSON.stringify(a.payload))].join("\n");
      const phi = new Set<string>();
      for (const r of DS.normalized) {
        if (r.documentId && r.documentId.length >= 7) phi.add(r.documentId);
        for (const e of r.emails) phi.add(e);
        if (r.lastName.length >= 6) phi.add(r.lastName);
      }
      expect(phi.size).toBeGreaterThan(1000);
      const leaks = [...phi].filter((s) => haystack.includes(s));
      expect(leaks).toEqual([]);
      expect(haystack).not.toContain("export-drapp.csv");
    });

    it("[IMP-UP8] vista previa paginada de a 50: unidades con TODAS sus filas, páginas y errores", async () => {
      asUser(F.userId);
      const total = DS.expected.unitsByKind.NEW;
      const p1 = ok(await listPatientImportRows(batchId, "new", 1));
      expect(p1.tab).toBe("new");
      if (p1.tab === "errors") throw new Error("tab");
      expect(p1.total).toBe(total);
      expect(p1.pages).toBe(Math.ceil(total / IMPORT_PAGE_SIZE));
      expect(p1.units).toHaveLength(IMPORT_PAGE_SIZE);
      expect(p1.units.every((u) => u.kind === "NEW" && u.rows.length >= 1 && u.unit !== null)).toBe(true);
      const p2 = ok(await listPatientImportRows(batchId, "new", 2));
      if (p2.tab === "errors") throw new Error("tab");
      const lead1 = p1.units.map((u) => u.leadRowNumber);
      const lead2 = p2.units.map((u) => u.leadRowNumber);
      expect(Math.max(...lead1)).toBeLessThan(Math.min(...lead2));
      const last = ok(await listPatientImportRows(batchId, "new", p1.pages));
      if (last.tab === "errors") throw new Error("tab");
      expect(last.units.length).toBe(total - (p1.pages - 1) * IMPORT_PAGE_SIZE);
      const beyond = ok(await listPatientImportRows(batchId, "new", p1.pages + 1));
      if (beyond.tab === "errors") throw new Error("tab");
      expect(beyond.units).toEqual([]);

      // Unificados: la unidad trae todas sus filas (la líder marcada) y la unificada.
      const merged = ok(await listPatientImportRows(batchId, "merged", 1));
      if (merged.tab === "errors") throw new Error("tab");
      expect(merged.units.length).toBeGreaterThan(0);
      for (const u of merged.units) {
        expect(u.rows.length).toBeGreaterThanOrEqual(2);
        expect(u.rows.filter((r) => r.isLead).map((r) => r.rowNumber)).toEqual([u.leadRowNumber]);
        expect(u.rows.every((r) => r.unitKey === u.unitKey && r.data !== null)).toBe(true);
      }
      // Conflictos: todos con su código y la sugerencia por fila.
      const conf = ok(await listPatientImportRows(batchId, "conflicts", 1));
      if (conf.tab === "errors") throw new Error("tab");
      expect(conf.total).toBe(DS.expected.unitsByKind.CONFLICT);
      expect(conf.units.every((u) => u.kind === "CONFLICT" && u.conflict !== null)).toBe(true);

      // Errores y advertencias: FILAS (no unidades), de a 50.
      const err = ok(await listPatientImportRows(batchId, "errors", 1));
      if (err.tab !== "errors") throw new Error("tab");
      const errTotal = await db.patientImportRow.count({
        where: { batchId, OR: [{ kind: "ERROR" }, { warnings: { isEmpty: false } }] },
      });
      expect(err.total).toBe(errTotal);
      expect(err.rows).toHaveLength(Math.min(IMPORT_PAGE_SIZE, errTotal));
      expect(err.rows.filter((r) => r.kind === "ERROR").length).toBeGreaterThan(0);

      // Página fuera de rango / tab inválida → datos inválidos.
      expect((await listPatientImportRows(batchId, "new", 0)).ok).toBe(false);
      expect((await listPatientImportRows(batchId, "otra" as never, 1)).ok).toBe(false);

      // Aislado: el titular de OTRO consultorio no lo ve (ni sabe que existe).
      const G = await tenant();
      asUser(G.userId);
      const notFound = { ok: false, error: "No encontramos esta importación. Puede que se haya descartado." };
      expect(await getPatientImportBatch(batchId)).toEqual(notFound);
      expect(await listPatientImportRows(batchId, "new", 1)).toEqual(notFound);
      expect(await setImportAssignment(batchId, null, 0)).toEqual(notFound);
      expect(await discardPatientImport(batchId)).toEqual(notFound);
      expect(ok(await getOpenPatientImport())).toBeNull();
      expect((await batchesOf(F.tenantId))[0]).toMatchObject({ status: "DRAFT", version: 0 });
    });
  });

  // ── [IMP-UP6] ────────────────────────────────────────────────────────────────────────────────────────────────

  it("[IMP-UP6] XLSX en castellano: lee la hoja de pacientes e ignora «Control duplicados» (aunque esté primero)", async () => {
    const H = await tenant();
    asUser(H.userId);
    const header = ["Nombre", "Apellido", "Documento", "Fecha de nacimiento", "Sexo", "Teléfono", "Email", "Cobertura / Financiador"];
    const wb = new ExcelJS.Workbook();
    // Primero la auxiliar, con los MISMOS encabezados (empata en puntaje): si no se la saltea por nombre, gana.
    const dup = wb.addWorksheet("Control duplicados");
    dup.addRow(header);
    dup.addRow(["Ana", "Gómez", 30123456, new Date(Date.UTC(1980, 2, 5)), "Femenino", "+54 9 11 2345-6789", "ana@ejemplo.test", ""]);
    dup.addRow(["Ana", "Gómez", 30123456, new Date(Date.UTC(1980, 2, 5)), "Femenino", "", "", ""]);
    const ws = wb.addWorksheet("Pacientes");
    ws.addRow(header);
    ws.addRow(["Ana", "Gómez", 30123456, new Date(Date.UTC(1980, 2, 5)), "Femenino", "+54 9 11 2345-6789", "ana@ejemplo.test", "OSDE - 210 #12345"]);
    ws.addRow(["Bruno", "Paz", "31.222.333", "1975-11-30", "Masculino", "", "BRUNO@EJEMPLO.TEST", ""]);
    ws.addRow([{ richText: [{ text: "Car" }, { text: "la" }] }, "Sosa", 32333444, null, "", "", "", "Particular"]);
    const bytes = new Uint8Array(await wb.xlsx.writeBuffer());

    const { batchId } = ok(await createPatientImport(fileForm(bytes, "pacientes.xlsx")));
    const [b] = await batchesOf(H.tenantId);
    expect(b).toMatchObject({ fileKind: "xlsx", source: "drapp", rowCount: 3 });
    const rows = await rowsOf(batchId);
    expect(rows.map((r) => r.rowNumber)).toEqual([2, 3, 4]);
    type R = { row: { firstName: string; documentId: string | null; dateOfBirth: string | null; sex: string | null; emails: string[] } };
    const data = rows.map((r) => (r.data as unknown as R).row);
    expect(data[0]).toMatchObject({ firstName: "Ana", documentId: "30123456", dateOfBirth: "1980-03-05", sex: "FEMALE" });
    expect(data[1]).toMatchObject({ documentId: "31222333", dateOfBirth: "1975-11-30", sex: "MALE", emails: ["bruno@ejemplo.test"] });
    expect(data[2]).toMatchObject({ firstName: "Carla", documentId: "32333444", dateOfBirth: null });
    expect(rows.map((r) => r.kind)).toEqual(["NEW", "NEW", "NEW"]);
    const summary = ok(await getPatientImportBatch(batchId));
    // «Particular» no es una obra social: su grupo sugiere NONE (sin cobertura, §B.4).
    expect(summary.coverageGroups.map((g) => [g.key, g.suggestion.action]).sort()).toEqual([
      [matchKey("OSDE"), "TEXT"],
      [matchKey("Particular"), "NONE"],
    ]);
  });

  // ── [IMP-UP7] ────────────────────────────────────────────────────────────────────────────────────────────────

  describe("[IMP-UP7] decisiones con expectedVersion", () => {
    let T: EphemeralTenant;
    let other: EphemeralTenant;
    let batchId: string;
    let fillId: string;
    let nameDbId: string;
    let archivedId: string;
    let osdeId: string;

    const CSV = drappCsv([
      /* 2 */ { firstName: "Ana", lastName: "Gómez", identification: "30111222", id: "e2" },
      /* 3 */ { firstName: "Ana", lastName: "Gómez", identification: "30.111.222", phones: "+54 9 11 2345 6789", id: "e3" },
      /* 4 */ { firstName: "Juan", lastName: "Pérez", identification: "30222333", id: "e4" },
      /* 5 */ { firstName: "Pedro", lastName: "López", identification: "30222333", id: "e5" },
      /* 6 */ { firstName: "Laura", lastName: "Díaz", identification: "30333444", phones: "+54 9 11 3456 7890", id: "e6" },
      /* 7 */ { firstName: "Marta", lastName: "Ruiz", identification: "30444555", id: "e7" },
      /* 8 */ { firstName: "Nora", lastName: "Vidal", identification: "30555666", financiers: "OSDE - 210 #999", id: "e8" },
      /* 9 */ { firstName: "", lastName: "", identification: "30777888", id: "e9" },
      /* 10 */ { firstName: "Sofía", lastName: "Vera", identification: "30666777", id: "e10" },
    ]);

    const row = async (n: number) => (await db.patientImportRow.findFirst({ where: { batchId, rowNumber: n } }))!;
    const version = async () => (await db.patientImportBatch.findUnique({ where: { id: batchId } }))!.version;

    beforeAll(async () => {
      T = await tenant();
      other = await tenant();
      const mk = (firstName: string, lastName: string, documentId: string, extra: object = {}) =>
        db.patient.create({ data: { tenantId: T.tenantId, firstName, lastName, documentId, ...extra }, select: { id: true } });
      fillId = (await mk("Laura", "Díaz", "30333444")).id;
      nameDbId = (await mk("Carla", "Sosa", "30444555")).id;
      archivedId = (await mk("Sofía", "Vera", "30666777", { archivedAt: new Date() })).id;
      osdeId = await addInsurer(db, T, { name: "OSDE" });
      asUser(T.userId);
      __rateLimitInternals.reset();
      batchId = ok(await createPatientImport(fileForm(CSV))).batchId;
    });

    it("clasifica contra la base, archivados incluidos (C-IMP4)", async () => {
      expect((await row(2)).kind).toBe("MERGED");
      expect((await row(3)).unitKey).toBe("u2");
      expect(await row(4)).toMatchObject({ kind: "CONFLICT", conflict: "DNI_NAME_FILE" });
      expect(await row(5)).toMatchObject({ kind: "CONFLICT", conflict: "DNI_NAME_FILE", unitKey: "u4" });
      expect(await row(6)).toMatchObject({ kind: "FILL", matchPatientId: fillId });
      expect((await row(6)).fillFields).toContain("phone");
      expect(await row(7)).toMatchObject({ kind: "CONFLICT", conflict: "DNI_NAME_DB", matchPatientId: nameDbId });
      expect(await row(8)).toMatchObject({ kind: "NEW" });
      expect(await row(9)).toMatchObject({ kind: "ERROR" });
      expect(await row(10)).toMatchObject({ kind: "CONFLICT", conflict: "ARCHIVED", matchPatientId: archivedId });

      const fill = ok(await listPatientImportRows(batchId, "fill", 1));
      if (fill.tab === "errors") throw new Error("tab");
      expect(fill.units).toHaveLength(1);
      expect(fill.units[0].match).toMatchObject({ id: fillId, firstName: "Laura", documentId: "30333444", archived: false });
      expect(fill.units[0].fill.map((f) => f.field)).toContain("phone");
      const conf = ok(await listPatientImportRows(batchId, "conflicts", 1));
      if (conf.tab === "errors") throw new Error("tab");
      expect(conf.units.map((u) => u.conflict).sort()).toEqual(["ARCHIVED", "DNI_NAME_DB", "DNI_NAME_FILE"]);
      expect(conf.units.find((u) => u.conflict === "ARCHIVED")!.match).toMatchObject({ archived: true, importUndone: false });
      expect(conf.units.find((u) => u.conflict === "DNI_NAME_FILE")!.rows).toHaveLength(2);
    });

    it("versión vieja, decisión que no corresponde o fila ajena → nada escrito", async () => {
      asUser(T.userId);
      const v = await version();
      expect(await setImportDecisions(batchId, [{ rowNumber: 7, decision: "NO_DNI" }], v + 1)).toEqual({
        ok: false,
        error: IMPORT_ERROR_COPY.stale,
      });
      const notAllowed = { ok: false, error: "Esa decisión no corresponde a esa fila. Recargá la página." };
      expect(await setImportDecisions(batchId, [{ rowNumber: 8, decision: "REACTIVATE" }], v)).toEqual(notAllowed);
      expect(await setImportDecisions(batchId, [{ rowNumber: 10, decision: "NO_DNI" }], v)).toEqual(notAllowed);
      expect(await setImportDecisions(batchId, [{ rowNumber: 9, decision: "DISCARD" }], v)).toEqual(notAllowed);
      // Una buena + una mala en el mismo envío: todo o nada.
      expect(
        await setImportDecisions(
          batchId,
          [
            { rowNumber: 7, decision: "NO_DNI" },
            { rowNumber: 8, decision: "SAME_PERSON" },
          ],
          v,
        ),
      ).toEqual(notAllowed);
      expect(await setImportDecisions(batchId, [{ rowNumber: 99, decision: "DISCARD" }], v)).toEqual({
        ok: false,
        error: "Alguna fila ya no está en la importación. Recargá la página.",
      });
      expect(await setImportDecisions(batchId, [{ rowNumber: 2, decision: "BORRAR" as never }], v)).toEqual({
        ok: false,
        error: "Datos inválidos.",
      });
      expect(await version()).toBe(v);
      expect((await rowsOf(batchId)).every((r) => r.decision === null)).toBe(true);
    });

    it("por fila en el conflicto del archivo y en «Separar»; por unidad contra la base; «Aceptar sugerencias»", async () => {
      asUser(T.userId);
      let v = await version();
      // Conflicto del archivo: por FILA.
      let r = ok(await setImportDecisions(batchId, [{ rowNumber: 4, decision: "KEEP" }], v));
      expect(r.version).toBe(v + 1);
      expect((await row(4)).decision).toBe("KEEP");
      expect((await row(5)).decision).toBeNull();
      expect(r.undecided).toBe(3); // u4 todavía tiene una fila sin decidir; u7 y u10 enteros.
      v = r.version;
      // «Separar» una fila de un unificado: solo esa fila.
      v = ok(await setImportDecisions(batchId, [{ rowNumber: 3, decision: "SPLIT" }], v)).version;
      expect((await row(3)).decision).toBe("SPLIT");
      expect((await row(2)).decision).toBeNull();
      // Contra la base: la decisión vale para la unidad.
      r = ok(await setImportDecisions(batchId, [{ rowNumber: 7, decision: "NO_DNI" }], v));
      expect((await row(7)).decision).toBe("NO_DNI");
      expect((await row(7)).decidedById).toBe(T.userId);
      expect(r.undecided).toBe(2);
      v = r.version;
      // «Aceptar sugerencias»: completa lo que falta, no pisa lo decidido.
      r = ok(await setImportDecisions(batchId, ACCEPT_SUGGESTIONS, v));
      expect((await row(4)).decision).toBe("KEEP");
      expect((await row(7)).decision).toBe("NO_DNI");
      const left = await db.patientImportRow.count({ where: { batchId, kind: "CONFLICT", decision: null } });
      expect(r.undecided).toBe(
        (await db.patientImportRow.groupBy({ by: ["unitKey"], where: { batchId, kind: "CONFLICT", decision: null } })).length,
      );
      if (left === 0) expect(r.undecided).toBe(0);
      const stored = (await db.patientImportBatch.findUnique({ where: { id: batchId } }))!;
      expect((stored.counts as { undecided: number }).undecided).toBe(r.undecided);
      // Borrar una decisión (null) también se puede.
      v = ok(await setImportDecisions(batchId, [{ rowNumber: 3, decision: null }], r.version)).version;
      expect((await row(3)).decision).toBeNull();
      expect(await version()).toBe(v);
    });

    it("obras sociales y asignación: solo ids del consultorio; la versión se exige", async () => {
      asUser(T.userId);
      let v = await version();
      const key = matchKey("OSDE");
      const summary = ok(await getPatientImportBatch(batchId));
      expect(summary.coverageGroups.map((g) => g.key)).toEqual([key]);
      expect(summary.coverageGroups[0].suggestion).toEqual({ action: "LINK", insurerId: osdeId });
      const invalid = { ok: false, error: "Alguna de las obras sociales elegidas ya no existe. Recargá la página." };
      const foreignInsurer = await addInsurer(db, other, { name: "Swiss Medical" });
      expect(await setImportInsurerMap(batchId, { [key]: { action: "LINK", insurerId: foreignInsurer } }, v)).toEqual(invalid);
      expect(await setImportInsurerMap(batchId, { [key]: { action: "LINK", insurerId: T.particularInsurerId } }, v)).toEqual(invalid);
      expect(await setImportInsurerMap(batchId, { otra: { action: "TEXT" } }, v)).toEqual(invalid);
      expect(await setImportInsurerMap(batchId, { [key]: { action: "TEXT" } }, v + 3)).toEqual({ ok: false, error: IMPORT_ERROR_COPY.stale });
      expect(await version()).toBe(v);
      v = ok(await setImportInsurerMap(batchId, { [key]: { action: "TEXT" } }, v)).version;
      expect(ok(await getPatientImportBatch(batchId)).coverageGroups[0].decision).toEqual({ action: "TEXT" });

      expect(await setImportAssignment(batchId, other.practitionerId, v)).toEqual({
        ok: false,
        error: IMPORT_ERROR_COPY.practitionerUnavailable,
      });
      v = ok(await setImportAssignment(batchId, T.practitionerId, v)).version;
      expect((await db.patientImportBatch.findUnique({ where: { id: batchId } }))!.assignPractitionerId).toBe(T.practitionerId);
      v = ok(await setImportAssignment(batchId, null, v)).version;
      expect(await version()).toBe(v);
    });

    it("mapeo: el encabezado tiene que ser el del archivo; re-mapear re-clasifica y conserva las obras sociales", async () => {
      asUser(T.userId);
      let v = await version();
      const stored = (await db.patientImportBatch.findUnique({ where: { id: batchId } }))!;
      const mapping = stored.mapping as { header: string[]; fields: (string | null)[] };
      const reordered = { header: [...mapping.header].reverse(), fields: [...mapping.fields].reverse() };
      expect(await setImportMapping(batchId, reordered, v)).toEqual({
        ok: false,
        error: "El mapeo no coincide con las columnas del archivo. Recargá la página.",
      });
      const noName = { header: mapping.header, fields: mapping.fields.map((f) => (f === "firstName" ? null : f)) };
      expect((await setImportMapping(batchId, noName, v)).ok).toBe(false);
      expect(await version()).toBe(v);

      // Sin la columna del teléfono: a Laura ya no se le completa el teléfono; las decisiones se reinician.
      const noPhones = { header: mapping.header, fields: mapping.fields.map((f) => (f === "phones" ? null : f)) };
      const r = ok(await setImportMapping(batchId, noPhones, v));
      expect(r).toEqual({ version: v + 1, needsMapping: false });
      expect((await row(6)).kind).toBe("FILL");
      expect((await row(6)).fillFields).not.toContain("phone");
      expect((await rowsOf(batchId)).every((x) => x.decision === null)).toBe(true);
      expect(ok(await getPatientImportBatch(batchId)).coverageGroups[0].decision).toEqual({ action: "TEXT" });
      v = r.version;
      // Volver al original.
      v = ok(await setImportMapping(batchId, mapping, v)).version;
      expect((await row(6)).fillFields).toContain("phone");
      expect(await version()).toBe(v);
    });

    it("COMMITTING: solo filas NEEDS_REVIEW (vuelven a PENDING), la asignación sigue; mapeo y descarte cerrados", async () => {
      asUser(T.userId);
      // Lo que deja un tramo de IMP-COMMIT cuando alguien cargó el DNI de la fila 8 mientras se importaba.
      await db.patientImportBatch.update({ where: { id: batchId }, data: { status: "COMMITTING" } });
      await db.patientImportRow.updateMany({
        where: { batchId, rowNumber: 8 },
        data: { status: "NEEDS_REVIEW", conflict: "DNI_NAME_DB", matchPatientId: nameDbId, warnings: ["NEEDS_REVIEW_DUP_DNI"] },
      });
      let v = await version();
      const notAllowed = { ok: false, error: "Esa decisión no corresponde a esa fila. Recargá la página." };
      expect(await setImportDecisions(batchId, [{ rowNumber: 7, decision: "DISCARD" }], v)).toEqual(notAllowed);
      expect(await setImportDecisions(batchId, [{ rowNumber: 8, decision: "KEEP" }], v)).toEqual(notAllowed);
      expect(await setImportDecisions(batchId, ACCEPT_SUGGESTIONS, v)).toEqual({ ok: false, error: IMPORT_ERROR_COPY.closed });
      expect((await row(8)).status).toBe("NEEDS_REVIEW");

      const r = ok(await setImportDecisions(batchId, [{ rowNumber: 8, decision: "SAME_PERSON" }], v));
      expect(r).toEqual({ version: v + 1, undecided: 0 });
      expect(await row(8)).toMatchObject({ status: "PENDING", decision: "SAME_PERSON", decidedById: T.userId });
      v = r.version;
      v = ok(await setImportAssignment(batchId, T.practitionerId, v)).version;
      const stored = (await db.patientImportBatch.findUnique({ where: { id: batchId } }))!;
      expect(await setImportMapping(batchId, stored.mapping, v)).toEqual({ ok: false, error: IMPORT_ERROR_COPY.closed });
      expect(await setImportInsurerMap(batchId, {}, v)).toEqual({ ok: false, error: IMPORT_ERROR_COPY.closed });
      expect(await discardPatientImport(batchId)).toEqual({ ok: false, error: IMPORT_ERROR_COPY.closed });
      expect(await version()).toBe(v);
      // El lote sigue abierto: nadie puede subir otro.
      expect(await createPatientImport(fileForm(SMALL))).toEqual({ ok: false, error: IMPORT_ERROR_COPY.openBatch });
      // Nunca se escribió un paciente desde la subida/decisiones.
      expect(await db.patient.count({ where: { tenantId: T.tenantId } })).toBe(3);
    });
  });
});
