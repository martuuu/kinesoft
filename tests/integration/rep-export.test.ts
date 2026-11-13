/**
 * [REP-X4..6] Reportes · la ruta del Excel `GET /api/reportes/export` (BC1 · W3, sesión REP-R; C-REP5). Los [REP-X1..3]
 * son de `tests/unit/rep-xlsx.test.ts` (el armado del libro, REP-X de W1); acá va lo de la RUTA, que el diseño cuenta
 * en el mismo rango «[REP-X1-6]».
 *
 * Corre el handler REAL (inactividad → sesión → soporte → módulo → rate limit → caps → período → alcance → los cuatro
 * `loadReport*Block` → `buildReportWorkbook` → `auditInTx`) contra Postgres en los 3 roles (`test:integration` =
 * `kinesoft_app` con RLS; `:owner` = BYPASSRLS como prod; `:service`) y con TZ=UTC. Se mockean solo la sesión de
 * Supabase / cookies / `next/cache` (setup) y el step-up de la 2FA para ENTRAR como soporte (no es lo que se prueba).
 *
 * Lo que se afirma es el ARCHIVO: se vuelve a leer con ExcelJS (hojas, encabezado, `numFmt` "$", celdas `Date`, texto
 * neutralizado) y se compara contra los MISMOS loaders con el alcance real del miembro (paridad con la página). Datos
 * 100 % sintéticos: la caja de `tests/helpers/caja-fixture.ts` (montos literales) + un paciente centinela con DNI, email,
 * notas, teléfono y un nombre que es una fórmula.
 *
 *   [REP-X4]  Titular: una hoja por bloque con encabezado (consultorio, período, alcance), montos con "$", fechas Date,
 *             Σ igual al bloque (a) de la página; `?pro` en el encabezado y nunca en el nombre del archivo.
 *   [REP-X4b] Sin PHI: ni DNI, ni email, ni notas (paciente o turno), ni apellido completo; teléfono SOLO en «Para
 *             reactivar»; nombre-fórmula y obra social-fórmula como texto neutralizado, ninguna celda fórmula.
 *   [REP-X4c] Profesional: «Tus números» primero, la plata = SU bloque (ningún monto ni nombre de colegas).
 *   [REP-X4d] Secretaria: sin hoja de plata y «Por cobrar» sin columna de montos (ningún "$" en el libro).
 *   [REP-X5]  401 sin sesión, 403 soporte, 403 con `reportes` revocado, 429 a la 6.ª en el minuto (con Retry-After).
 *   [REP-X6]  `report.export` auditado una vez por descarga, payload sin PHI (bloques, período, alcance, filas); los
 *             rechazos no auditan.
 *   [REP-X6b] un consultorio en solo lectura también baja su Excel (REP-R-1, `auditSecurityEvent` desde INT-W3).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import ExcelJS from "exceljs";
import type { PrismaClient } from "@prisma/client";
import { GET as exportReport } from "@/app/api/reportes/export/route";
import { getActor } from "@/lib/session";
import { memberCapabilitiesForActor } from "@/lib/authz";
import { startSupport } from "@/lib/platform-support";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { SUPPORT_COOKIE } from "@/lib/support-session-internal";
import { reportPeriodFor } from "@/lib/reports/report-period";
import { reportScopeFor } from "@/lib/reports/report-scope";
import { REPORT_BLOCK_TITLES, type ReportMoneyBlock } from "@/lib/reports/report-types";
import { loadReportMoneyBlock } from "@/lib/reports/money-internal";
import { XLSX_MIME } from "@/lib/reports/xlsx-internal";
import { seedCajaFixture, CAJA_FIXTURE_NAMES, type CajaFixture } from "@/tests/helpers/caja-fixture";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import { addInsurer, addStaff, createEphemeralTenant, ownerClient, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

// El 401 real: con el actor demo de `.env.local`, `tryGetActor()` caería al consultorio demo. Se apaga ANTES de cargar
// `lib/session` y solo en este archivo (molde `hc-export-routes.test.ts`).
const demo = vi.hoisted(() => {
  const prev = process.env.KINESOFT_ALLOW_DEMO_ACTOR;
  process.env.KINESOFT_ALLOW_DEMO_ACTOR = "0";
  return { prev };
});

// Entrar «como soporte» pide el step-up del superadmin (2FA); acá solo importa la sesión de soporte resultante.
vi.mock("@/lib/two-factor-step-up", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/two-factor-step-up")>()),
  requireStepUp: async () => {},
}));

const RUN = process.env.INTEGRATION === "1";
const ar = (s: string) => new Date(`${s}-03:00`);
const NOW = ar("2026-10-20T18:00:00");
const MONEY_FMT = '"$" #,##0.00';
const DATE_FMT = "dd/mm/yyyy";

// Centinelas del paciente (sintéticos). El nombre ES una fórmula: si una celda la evaluara, Excel abriría el link.
const PHI = {
  firstName: '=HYPERLINK("http://x.invalid","ver")',
  lastName: "Zentinelapellidorepx",
  dni: "30111222",
  email: "phi-repx@sentinel.invalid",
  phone: "+54 11 4444-0101",
  notes: "NOTA-PACIENTE-REPX",
  bookingNotes: "NOTA-TURNO-REPX",
  bookingTitle: "TITULO-TURNO-REPX",
  insurer: "+Prepaga REPX",
} as const;

type SheetRow = Record<string, ExcelJS.Cell>;
type Sheet = { ws: ExcelJS.Worksheet; header: string[]; rows: SheetRow[]; labels: string[] };

async function readWorkbook(res: Response): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(await res.arrayBuffer()) as unknown as ExcelJS.Buffer);
  return wb;
}

/** Encabezado (líneas antes de la tabla) y filas de la tabla por label de columna. */
function sheetOf(wb: ExcelJS.Workbook, name: string): Sheet {
  const ws = wb.getWorksheet(name);
  if (!ws) throw new Error(`sin hoja «${name}»: ${wb.worksheets.map((w) => w.name).join(", ")}`);
  let headerRow = 0;
  for (let r = 1; r <= ws.rowCount; r++) {
    if (ws.getRow(r).getCell(1).value === "Sección") {
      headerRow = r;
      break;
    }
  }
  if (!headerRow) throw new Error(`sin fila de títulos en «${name}»`);
  const header: string[] = [];
  for (let r = 1; r < headerRow; r++) {
    const v = ws.getRow(r).getCell(1).value;
    if (typeof v === "string" && v) header.push(v);
  }
  const labels: string[] = [];
  ws.getRow(headerRow).eachCell((c, i) => (labels[i - 1] = String(c.value)));
  const rows: SheetRow[] = [];
  for (let r = headerRow + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const out: SheetRow = {};
    labels.forEach((label, i) => (out[label] = row.getCell(i + 1)));
    rows.push(out);
  }
  return { ws, header, rows, labels };
}

const bySection = (s: Sheet, section: string) => s.rows.filter((r) => r["Sección"].value === section);
const rowOf = (s: Sheet, section: string, concept: string) => {
  const row = s.rows.find((r) => r["Sección"].value === section && r["Concepto"].value === concept);
  if (!row) throw new Error(`sin fila ${section} / ${concept} en ${s.ws.name}`);
  return row;
};

/** Todas las celdas del libro (para buscar PHI y fórmulas en cualquier lado, encabezado incluido). */
function allCells(wb: ExcelJS.Workbook): { sheet: string; cell: ExcelJS.Cell }[] {
  const out: { sheet: string; cell: ExcelJS.Cell }[] = [];
  wb.eachSheet((ws) => ws.eachRow({ includeEmpty: false }, (row) => row.eachCell({ includeEmpty: false }, (cell) => out.push({ sheet: ws.name, cell }))));
  return out;
}

const textOf = (wb: ExcelJS.Workbook) => allCells(wb).map(({ cell }) => String(cell.value ?? "")).join("\n");

/** Montos del libro: los números de celdas con formato $ (en pesos, como los ve el contador). */
const moneyValues = (wb: ExcelJS.Workbook) =>
  allCells(wb)
    .filter(({ cell }) => cell.numFmt === MONEY_FMT)
    .map(({ cell }) => cell.value as number);

describe.skipIf(!RUN)("[REP-X] Reportes · ruta del Excel", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let S: EphemeralTenant;
  let fx: CajaFixture;
  let secretaria: { userId: string };
  let phiPatientId: string;
  let tenantName: string;

  const get = (qs = "") => exportReport(new Request(`http://localhost:3000/api/reportes/export${qs}`));
  const events = () =>
    db.auditEvent.findMany({ where: { tenantId: T.tenantId, action: "report.export" }, select: { actorId: true, entity: true, payload: true } });

  async function booking(at: Date, status: "COMPLETED" | "NO_SHOW" | "CONFIRMED", practitionerId: string) {
    await db.booking.create({
      data: {
        tenantId: T.tenantId,
        patientId: phiPatientId,
        practitionerId,
        serviceId: T.serviceId,
        scheduledFor: at,
        durationMin: 45,
        status,
        idempotencyKey: randomUUID(),
        notes: PHI.bookingNotes,
        title: PHI.bookingTitle,
        description: PHI.bookingNotes,
      },
    });
  }

  /** El bloque (a) de la PÁGINA para `userId`: mismo período, mismo `reportScopeFor`, mismo loader. */
  async function pageMoney(userId: string): Promise<ReportMoneyBlock> {
    asUser(userId);
    const actor = await getActor();
    const caps = await memberCapabilitiesForActor(actor);
    const team = Object.values(fx.practitioners);
    const scope = reportScopeFor(
      { caps, practitionerId: actor.practitionerId, support: false },
      { requestedPro: null, teamPractitionerIds: team.map((p) => p.practitionerId) }
    );
    const period = reportPeriodFor({ period: "mes", date: null, from: null, to: null, pro: null }, fx.dayKey);
    const roster = team.map((p) => ({ practitionerId: p.practitionerId, practitionerName: p.name }));
    const r = await loadReportMoneyBlock({ tenantId: T.tenantId, scope, period, roster });
    if (!r || !r.ok) throw new Error("bloque (a) roto o sin alcance");
    return r.data;
  }

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
    S = await createEphemeralTenant(db);
    await db.userProfile.update({ where: { id: S.userId }, data: { isPlatformAdmin: true } });
    fx = await seedCajaFixture(T, { now: NOW, db });
    secretaria = await addStaff(db, T, "ASSISTANT");
    tenantName = (await db.tenant.findUniqueOrThrow({ where: { id: T.tenantId }, select: { name: true } })).name;

    const insurerId = await addInsurer(db, T, { name: PHI.insurer, fixedFeeCents: 370_000 });
    const p = await db.patient.create({
      data: {
        tenantId: T.tenantId,
        firstName: PHI.firstName,
        lastName: PHI.lastName,
        documentId: PHI.dni,
        email: PHI.email,
        phone: PHI.phone,
        notes: PHI.notes,
      },
    });
    phiPatientId = p.id;
    await db.coverage.create({ data: { patientId: p.id, insurer: PHI.insurer, insurerId } });
    const junior = fx.practitioners.junior.practitionerId;
    // Atendido en julio y el 15/10 (dentro de los 6 meses), sin turno futuro y con teléfono → «Para reactivar»; el de
    // octubre lo hace «activo» (entra en «Por cobertura») y es una sesión de obra social sin liquidar.
    await booking(ar("2026-07-10T10:00:00"), "COMPLETED", junior);
    await booking(ar("2026-10-15T10:00:00"), "COMPLETED", junior);
    // Dos ausencias en octubre → ranking de ausencias (≥ 2).
    await booking(ar("2026-10-06T10:00:00"), "NO_SHOW", junior);
    await booking(ar("2026-10-13T10:00:00"), "NO_SHOW", junior);
  }, 120_000);

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    __rateLimitInternals.reset();
    cookies().delete(SUPPORT_COOKIE);
    await db.auditEvent.deleteMany({ where: { tenantId: T.tenantId, action: "report.export" } });
  });

  afterEach(() => {
    vi.useRealTimers();
    asAnonymous();
  });

  afterAll(async () => {
    if (demo.prev === undefined) delete process.env.KINESOFT_ALLOW_DEMO_ACTOR;
    else process.env.KINESOFT_ALLOW_DEMO_ACTOR = demo.prev;
    cookies().delete(SUPPORT_COOKIE);
    if (db) {
      await db.supportSession.updateMany({ where: { superadminId: S?.userId, endedAt: null }, data: { endedAt: new Date(), endedReason: "test" } });
      await db.auditEvent.deleteMany({ where: { tenantId: { in: [T?.tenantId, S?.tenantId].filter(Boolean) as string[] }, action: "report.export" } });
      await T?.cleanup();
      await S?.cleanup();
      await db.$disconnect();
    }
  });

  it("[REP-X4] Titular: una hoja por bloque con encabezado, montos con $, fechas Date y la plata = el bloque (a) de la página", async () => {
    const page = await pageMoney(T.userId);
    asUser(T.userId);
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe(XLSX_MIME);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="reporte-2026-10-01-a-2026-10-31.xlsx"');

    const wb = await readWorkbook(res);
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      REPORT_BLOCK_TITLES.money,
      REPORT_BLOCK_TITLES.bookings,
      REPORT_BLOCK_TITLES.patients,
      REPORT_BLOCK_TITLES.receivables,
    ]);

    const money = sheetOf(wb, REPORT_BLOCK_TITLES.money);
    expect(money.header[0]).toBe(tenantName);
    expect(money.header).toContain("Ingresos y caja · Octubre 2026 (hasta hoy)");
    expect(money.header).toContain("Del 01/10/2026 al 31/10/2026 · se compara con el 01/09/2026 al 30/09/2026");
    expect(money.header).toContain("Alcance: Todo el consultorio");
    expect(money.header.some((l) => l.startsWith("Generado el 20/10/2026 a las 18:00"))).toBe(true);
    // [DEC-REP8] decisión 5: la hoja de la plata avisa lo mismo que la página; las otras no.
    expect(money.header).toContain("No incluye lo cobrado a pacientes archivados (Caja sí lo cuenta).");
    expect(sheetOf(wb, REPORT_BLOCK_TITLES.bookings).header.join(" ")).not.toContain("archivados");

    // Paridad con la página (C-REP2 vía el loader): las 4 líneas y el total, en pesos, como número con formato $.
    const total = rowOf(money, "Resumen", "Total cobrado");
    expect(total["Monto"].value).toBe(page.total.current / 100);
    expect(total["Monto"].numFmt).toBe(MONEY_FMT);
    expect(total["Período anterior"].value).toBe(page.total.previous / 100);
    expect(rowOf(money, "Resumen", "Señas online")["Monto"].value).toBe(page.lines.onlineDeposits / 100);
    expect(rowOf(money, "Resumen", "Cobrado en el consultorio")["Monto"].value).toBe(page.lines.inClinic / 100);
    expect(rowOf(money, "Resumen", "Obras sociales (aranceles)")["Monto"].value).toBe(page.lines.insurer / 100);
    // Σ neto por profesional = total cobrado (el reparto mueve plata entre filas, no la crea), al centavo.
    const pros = bySection(money, "Por profesional");
    expect(pros.map((r) => r["Concepto"].value).sort()).toEqual(page.byPractitioner.map((r) => r.practitionerName).sort());
    const netCents = pros.reduce((n, r) => n + Math.round((r["Monto"].value as number) * 100), 0);
    expect(netCents).toBe(page.total.current);

    // Serie por día: celdas Date reales a las 00:00 UTC del día AR (no texto, no 03:00).
    const days = bySection(money, "Cobrado por día");
    expect(days).toHaveLength(31);
    const d20 = days.find((r) => r["Concepto"].value === "20/10/2026")!;
    expect(d20["Fecha"].value).toBeInstanceOf(Date);
    expect((d20["Fecha"].value as Date).toISOString()).toBe("2026-10-20T00:00:00.000Z");
    expect(d20["Fecha"].numFmt).toBe(DATE_FMT);

    // Turnos: el ausentismo como % real (fracción con formato %), no un texto.
    const bookings = sheetOf(wb, REPORT_BLOCK_TITLES.bookings);
    const period = rowOf(bookings, "Resumen", "Período");
    expect(typeof period["Ausentes"].value).toBe("number");
    expect(period["Ausentes"].value as number).toBeGreaterThanOrEqual(2);

    // `?pro` del equipo: el encabezado dice de quién es; el nombre del archivo, nunca.
    asUser(T.userId);
    const filtered = await get(`?pro=${fx.practitioners.junior.practitionerId}`);
    expect(filtered.status).toBe(200);
    expect(filtered.headers.get("content-disposition")).not.toContain("Bruno");
    const fmoney = sheetOf(await readWorkbook(filtered), REPORT_BLOCK_TITLES.money);
    expect(fmoney.header).toContain(`Alcance: Todo el consultorio · ${CAJA_FIXTURE_NAMES.junior}`);
    expect(bySection(fmoney, "Por profesional").map((r) => r["Concepto"].value)).toEqual([CAJA_FIXTURE_NAMES.junior]);
  });

  it("[REP-X4b] sin DNI, email, notas ni apellido; teléfono solo en «Para reactivar»; fórmulas neutralizadas", async () => {
    asUser(T.userId);
    const wb = await readWorkbook(await get());
    const text = textOf(wb);
    for (const s of [PHI.dni, PHI.email, PHI.notes, PHI.bookingNotes, PHI.bookingTitle, PHI.lastName]) expect(text).not.toContain(s);

    // Ninguna celda es una fórmula (ni el encabezado, que también trae datos del consultorio).
    for (const { cell } of allCells(wb)) expect(cell.type).not.toBe(ExcelJS.ValueType.Formula);

    const patients = sheetOf(wb, REPORT_BLOCK_TITLES.patients);
    const reactivate = bySection(patients, "Para reactivar");
    const mine = reactivate.find((r) => String(r["Concepto"].value).includes("HYPERLINK"));
    expect(mine, "el paciente centinela está en «Para reactivar»").toBeTruthy();
    // Nombre corto (C-REP3) y neutralizado: texto que empieza con «'», no una fórmula.
    expect(mine!["Concepto"].value).toBe(`'${PHI.firstName} Z.`);
    expect(mine!["Teléfono"].value).toBe(`'${PHI.phone}`); // «+54…» también dispara fórmulas: neutralizado.
    expect(mine!["Fecha"].value).toBeInstanceOf(Date);
    expect((mine!["Fecha"].value as Date).toISOString()).toBe("2026-10-15T00:00:00.000Z");

    // El teléfono no aparece en ninguna otra hoja ni sección.
    for (const { sheet, cell } of allCells(wb)) {
      if (String(cell.value ?? "").includes("4444-0101")) {
        expect(sheet).toBe(REPORT_BLOCK_TITLES.patients);
        expect(patients.ws.getRow(Number(cell.row)).getCell(1).value).toBe("Para reactivar");
      }
    }

    // La obra social con nombre-fórmula: texto neutralizado en «Por cobertura».
    expect(bySection(patients, "Por cobertura").map((r) => r["Concepto"].value)).toContain(`'${PHI.insurer}`);
    const receivables = sheetOf(wb, REPORT_BLOCK_TITLES.receivables);
    expect(bySection(receivables, "Obras sociales sin liquidar").map((r) => r["Concepto"].value)).toContain(
      `'${PHI.insurer} · Octubre 2026`
    );
    // Ranking de ausencias: el centinela con 2 ausencias y el nombre corto neutralizado.
    const bookings = sheetOf(wb, REPORT_BLOCK_TITLES.bookings);
    const ranked = bySection(bookings, "Pacientes con más ausencias").find((r) => String(r["Concepto"].value).includes("HYPERLINK"));
    expect(ranked?.["Ausentes"].value).toBe(2);
    expect(ranked?.["Concepto"].value).toBe(`'${PHI.firstName} Z.`);
  });

  it("[REP-X4c] Profesional: «Tus números» primero y la plata es SOLO la suya (ningún monto ni nombre de colegas)", async () => {
    const junior = fx.practitioners.junior;
    const own = await pageMoney(junior.userId);
    expect(own.scope).toBe("own");
    asUser(junior.userId);
    const res = await get();
    expect(res.status).toBe(200);
    const wb = await readWorkbook(res);
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      REPORT_BLOCK_TITLES.money,
      REPORT_BLOCK_TITLES.receivables,
      REPORT_BLOCK_TITLES.bookings,
      REPORT_BLOCK_TITLES.patients,
    ]);
    const money = sheetOf(wb, REPORT_BLOCK_TITLES.money);
    expect(money.header).toContain("Alcance: Tus números");
    expect(sheetOf(wb, REPORT_BLOCK_TITLES.bookings).header).toContain(
      "Alcance: Consultorio (el total del equipo, sin el detalle de tus colegas)"
    );
    expect(rowOf(money, "Resumen", "Total cobrado")["Monto"].value).toBe(own.total.current / 100);
    expect(bySection(money, "Lo tuyo").map((r) => r["Concepto"].value)).toEqual([CAJA_FIXTURE_NAMES.junior]);
    expect(bySection(money, "Por profesional")).toHaveLength(0);

    // Todo monto del libro sale del bloque `own` (la misma proyección que su pantalla): ninguno de un colega.
    const allowed = new Set<number>();
    const add = (c: number | null | undefined) => c != null && allowed.add(c / 100);
    Object.values(own.lines).forEach(add);
    add(own.total.current);
    add(own.total.previous);
    own.methods.forEach((m) => add(m.cents));
    own.series.forEach((p) => add(p.value));
    for (const r of own.byPractitioner) [r.bySource.manual, r.bySource.online, r.bySource.insurer, r.grossCents, r.givenCents, r.receivedCents, r.netCents].forEach(add);
    const moneySheetOnly = allCells(wb)
      .filter(({ sheet, cell }) => sheet === REPORT_BLOCK_TITLES.money && cell.numFmt === MONEY_FMT)
      .map(({ cell }) => cell.value as number);
    expect(moneySheetOnly.length).toBeGreaterThan(0);
    for (const v of moneySheetOnly) expect(allowed.has(v), `monto ${v} fuera del bloque own`).toBe(true);

    // Ni el nombre de un colega en ninguna hoja (Turnos en `clinic` no tiene filas por profesional).
    const text = textOf(wb);
    expect(text).not.toContain(CAJA_FIXTURE_NAMES.principal);
    expect(text).not.toContain(CAJA_FIXTURE_NAMES.other);
    expect(bySection(sheetOf(wb, REPORT_BLOCK_TITLES.bookings), "Tus turnos").map((r) => r["Concepto"].value)).toEqual([
      CAJA_FIXTURE_NAMES.junior,
    ]);

    // `?pro` de un colega no le abre nada: mismo libro (alcance y montos de lo suyo).
    asUser(junior.userId);
    const pro = sheetOf(await readWorkbook(await get(`?pro=${fx.practitioners.principal.practitionerId}`)), REPORT_BLOCK_TITLES.money);
    expect(pro.header).toContain("Alcance: Tus números");
    expect(rowOf(pro, "Resumen", "Total cobrado")["Monto"].value).toBe(own.total.current / 100);
  });

  it("[REP-X4d] Secretaria: sin hoja de plata y «Por cobrar» en conteos, sin un solo $", async () => {
    asUser(secretaria.userId);
    const res = await get();
    expect(res.status).toBe(200);
    const wb = await readWorkbook(res);
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      REPORT_BLOCK_TITLES.bookings,
      REPORT_BLOCK_TITLES.patients,
      REPORT_BLOCK_TITLES.receivables,
    ]);
    expect(moneyValues(wb)).toEqual([]);
    const rec = sheetOf(wb, REPORT_BLOCK_TITLES.receivables);
    expect(rec.labels).toEqual(["Sección", "Concepto", "Mes", "Cantidad"]);
    expect(typeof rowOf(rec, "Copagos pendientes", "Total")["Cantidad"].value).toBe("number");
  });

  it("[REP-X5] 401 sin sesión · 403 soporte · 403 con «reportes» revocado · 429 a la 6.ª en el minuto", async () => {
    asAnonymous();
    const anon = await get();
    expect(anon.status).toBe(401);
    expect(anon.headers.get("content-disposition")).toBeNull();

    asUser(S.userId);
    const s = await startSupport(T.tenantId, "Ayuda con reportes REP-X5");
    if (!s.ok) throw new Error(s.error);
    try {
      const res = await get();
      expect(res.status).toBe(403);
      expect(res.headers.get("content-disposition")).toBeNull();
    } finally {
      await db.supportSession.update({ where: { id: s.data.sessionId }, data: { endedAt: new Date(), endedReason: "test" } });
      cookies().delete(SUPPORT_COOKIE);
    }

    // C-REP6: Plataforma puede sacarle el módulo a un consultorio; la ruta (no solo el layout) lo respeta.
    await db.tenant.update({ where: { id: T.tenantId }, data: { moduleRevokes: ["reportes"] } });
    try {
      asUser(T.userId);
      expect((await get()).status).toBe(403);
    } finally {
      await db.tenant.update({ where: { id: T.tenantId }, data: { moduleRevokes: [] } });
    }

    __rateLimitInternals.reset();
    asUser(secretaria.userId);
    for (let i = 0; i < 5; i++) expect((await get()).status).toBe(200);
    const sixth = await get();
    expect(sixth.status).toBe(429);
    expect(Number(sixth.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(sixth.headers.get("content-disposition")).toBeNull();
    // Por usuario: la Titular sigue pudiendo.
    asUser(T.userId);
    expect((await get()).status).toBe(200);
  });

  it("[REP-X6] audita `report.export` una vez por descarga, sin PHI; los rechazos no auditan", async () => {
    asAnonymous();
    await get();
    asUser(secretaria.userId);
    expect(await events()).toHaveLength(0);

    asUser(T.userId);
    const res = await get(`?pro=${fx.practitioners.junior.practitionerId}`);
    expect(res.status).toBe(200);
    const wb = await readWorkbook(res);
    const dataRows = wb.worksheets.reduce((n, ws) => n + sheetOf(wb, ws.name).rows.length, 0);

    const evs = await events();
    expect(evs).toHaveLength(1);
    expect(evs[0].actorId).toBe(T.userId);
    expect(evs[0].entity).toBe("Report");
    expect(evs[0].payload).toEqual({
      blocks: ["money", "bookings", "patients", "receivables"],
      period: { kind: "mes", fromKey: "2026-10-01", toKey: "2026-10-31" },
      scope: { view: "team", money: "tenant", practitionerFilter: fx.practitioners.junior.practitionerId },
      rows: dataRows,
    });
    const raw = JSON.stringify(evs[0].payload);
    for (const s of [tenantName, CAJA_FIXTURE_NAMES.junior, PHI.firstName, PHI.lastName, PHI.dni, PHI.phone, PHI.insurer]) {
      expect(raw).not.toContain(s);
    }
  });

  it("[REP-X6b] un consultorio en solo lectura también baja su Excel (y queda auditado)", async () => {
    const prev = process.env.TENANT_ACCESS_ENFORCEMENT;
    const { subscriptionStatus } = await db.tenant.findUniqueOrThrow({ where: { id: T.tenantId }, select: { subscriptionStatus: true } });
    await db.tenant.update({ where: { id: T.tenantId }, data: { subscriptionStatus: "CANCELLED" } });
    process.env.TENANT_ACCESS_ENFORCEMENT = "enforce";
    try {
      asUser(T.userId);
      const res = await get();
      expect(res.status).toBe(200);
      expect(await events()).toHaveLength(1);
    } finally {
      if (prev === undefined) delete process.env.TENANT_ACCESS_ENFORCEMENT;
      else process.env.TENANT_ACCESS_ENFORCEMENT = prev;
      await db.tenant.update({ where: { id: T.tenantId }, data: { subscriptionStatus } });
    }
  });
});
