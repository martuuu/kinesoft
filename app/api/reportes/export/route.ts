import { isActorPractitioner } from "@/lib/practitioner-scope";
import { tryGetActor, type Actor } from "@/lib/session";
import { memberCapabilitiesForActor } from "@/lib/authz";
import { modulesFor } from "@/lib/tenant-modules";
import { rateLimit } from "@/lib/rate-limit";
import { auditSecurityEvent } from "@/lib/audit";
import { reportError } from "@/lib/error-report";
import { listPractitioners } from "@/lib/bookings";
import { displayMemberName } from "@/lib/display-name";
import { formatDateAR } from "@/lib/format";
import { toARDateKey } from "@/lib/datetime-ar";
import { readIdleShellState } from "@/lib/idle-logout-internal";
import { paymentMethodLabel } from "@/lib/payment-method";
import type { CajaRosterEntry } from "@/lib/caja-types";
import { parseReportSearchParams, reportPeriodFor } from "@/lib/reports/report-period";
import { reportScopeFor } from "@/lib/reports/report-scope";
import {
  REPORT_AGING_LABELS,
  REPORT_BLOCK_TITLES,
  REPORT_MONEY_LINES,
  REPORT_MONEY_ARCHIVED_NOTE,
  REPORT_MONEY_LINE_LABELS,
  REPORT_WEEKDAY_LABELS,
  type ReportBlock,
  type ReportBlockResult,
  type ReportBookingsBlock,
  type ReportBookingsPractitionerRow,
  type ReportMoneyBlock,
  type ReportOutcomeCounts,
  type ReportPatientsBlock,
  type ReportPeriod,
  type ReportReceivablesBlock,
  type ReportScope,
  type ReportSeriesGranularity,
  type ReportSeriesPoint,
} from "@/lib/reports/report-types";
import { loadReportMoneyBlock } from "@/lib/reports/money-internal";
import { loadReportBookingsBlock } from "@/lib/reports/bookings-internal";
import { loadReportPatientsBlock } from "@/lib/reports/patients-internal";
import { loadReportReceivablesBlock } from "@/lib/reports/receivables-internal";
import {
  XLSX_MIME,
  XLSX_BOOKINGS_PLUS_COLUMNS,
  bookingsPlusXlsxRows,
  buildReportWorkbook,
  moneyFeeXlsxRows,
  receivablesFeeXlsxRows,
  type XlsxBlock,
  type XlsxCellInput,
  type XlsxColumn,
} from "@/lib/reports/xlsx-internal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * BC1 · REP-R (C-REP5; decisión 13 de Martin) · `GET /api/reportes/export?periodo=…&fecha=…&desde=…&hasta=…&pro=…` → el
 * .xlsx de `/reportes`, armado en el server con ExcelJS (0 kB al navegador).
 *
 * Los mismos chequeos que `app/api/pacientes/export/route.ts`, en el mismo orden, y los de Reportes:
 *   1. cierre por inactividad (`kine_idle` vencida → 401 ANTES de armar el actor; PV-Z ZA M2: en la PC compartida que
 *      Chrome reabrió, un GET directo bajaba la plata del consultorio sin pasar por el layout `(app)`);
 *   2. actor (401);
 *   3. soporte → 403 (BO2-E: soporte mira en pantalla, no baja datos del consultorio; `reportScopeFor` también le da
 *      `canExport: false`, pero se corta antes de leer nada) y módulo `reportes` revocado por Plataforma → 403 (C-REP6:
 *      el layout es UX, la barrera es la ruta);
 *   4. rate limit 5 por minuto por usuario (`export:reports:<user>`), ANTES de cualquier lectura;
 *   5. alcance con `reportScopeFor` sobre las caps del miembro (C-REP1): `view: "none"` o `!canExport` → 403;
 *   6. los MISMOS `parseReportSearchParams` → `reportPeriodFor` → `reportScopeFor` y los MISMOS `loadReport*Block` que la
 *      página (con el roster de `listPractitioners()`, como Caja): el Excel no puede mostrar algo que la pantalla no
 *      muestra (el Profesional, ni un peso de un colega). Una tx por bloque, en paralelo como los `<Suspense>`;
 *   7. `auditSecurityEvent('report.export')` (lista cerrada de `lib/audit.ts`) sin PHI (bloques, período, alcance y
 *      cantidad de filas) ANTES del primer byte; si el audit falla → 503 sin cuerpo (molde C-FC7: sin rastro no hay
 *      archivo). No `auditInTx`: sin write al que atarse, en un consultorio en SOLO LECTURA la tx de `runWithRls` es
 *      read-only y el INSERT rebotaba (25006) → 503 (REP-R-1, aplicado en INT-W3; `[REP-X6b]`).
 *
 * Qué va en el libro (una hoja por bloque, C-REP5): encabezado con consultorio, período (y el anterior con el que se
 * compara), alcance y hora de generación; abajo UNA tabla «larga» por hoja con una columna «Sección» (Resumen, Por
 * profesional, Por día…) porque `buildReportWorkbook` arma una sola tabla por hoja: así el contador filtra por sección y
 * suma columnas sin celdas combinadas. Montos en centavos → `"$" #,##0.00`; días AR → `Date` real; texto neutralizado
 * contra fórmulas (todo eso lo hace `xlsx-internal`). Sin DNI, email, notas ni nada clínico: los loaders ya no los leen
 * (C-REP3) y acá no se suma nada; el teléfono sale SOLO en «Para reactivar», igual que en la página.
 *
 * Un bloque roto (timeout / error del loader) no tumba el Excel, como no tumba la página: su hoja queda con el aviso y
 * el audit lo registra en `failed`. Un Excel sin el aviso parecería «$ 0 cobrado».
 *
 * Nombre del archivo: el período (`reporte-2026-10-01-a-2026-10-31.xlsx`); nunca el nombre del consultorio ni de un
 * profesional (`?pro`).
 */
const NO_STORE = { "Cache-Control": "no-store" } as const;

const plain = (status: number, body: string | null, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { ...NO_STORE, ...headers } });

export async function GET(req: Request): Promise<Response> {
  if ((await readIdleShellState()).kind === "expired") return plain(401, "Unauthorized");
  const actor = await tryGetActor();
  if (!actor) return plain(401, "Unauthorized");
  if (actor.support) return plain(403, "Forbidden");
  if (!modulesFor(actor.entitlements).has("reportes")) return plain(403, "Forbidden");

  const rl = await rateLimit(`export:reports:${actor.userId}`, { limit: 5, windowMs: 60_000 });
  if (!rl.ok) return plain(429, "Too many requests", { "Retry-After": String(Math.ceil(rl.retryAfterMs / 1000)) });

  const caps = await memberCapabilitiesForActor(actor);
  const now = new Date();
  const params = parseReportSearchParams(new URL(req.url).searchParams);
  const period = reportPeriodFor(params, toARDateKey(now));
  const team = await teamRoster(actor);
  const scope = reportScopeFor(
    { caps, practitionerId: actor.practitionerId, support: !!actor.support },
    { requestedPro: params.pro, teamPractitionerIds: team.map((e) => e.practitionerId) }
  );
  if (scope.view === "none" || !scope.canExport) return plain(403, "Forbidden");

  // Como `loadCajaPage`: el Profesional suspendido no está en el roster reservable, pero su fila igual va (en $ 0).
  // IAM-4a: nunca `=== actor.practitionerId` crudo (null === null); el guard pide el helper o un valor ya acotado.
  const ownPid = actor.practitionerId;
  const roster: CajaRosterEntry[] =
    ownPid !== null && !team.some((e) => isActorPractitioner(actor, e.practitionerId))
      ? [...team, { practitionerId: ownPid, practitionerName: actor.practitionerName }]
      : team;

  const [money, bookings, patients, receivables] = await Promise.all([
    loadReportMoneyBlock({ tenantId: actor.tenantId, scope, period, roster }),
    loadReportBookingsBlock({ tenantId: actor.tenantId, scope, period, now, roster }),
    loadReportPatientsBlock({ tenantId: actor.tenantId, scope, period, now }),
    loadReportReceivablesBlock({ tenantId: actor.tenantId, scope, now }),
  ]);

  const ctx: SheetContext = {
    tenantName: actor.tenantName,
    period,
    scope,
    filterName: scope.practitionerFilter
      ? (team.find((e) => e.practitionerId === scope.practitionerFilter)?.practitionerName ?? null)
      : null,
    generatedAt: now,
  };
  const results: { [K in ReportBlock]: ReportBlockResult<BlockData[K]> | null } = { money, bookings, patients, receivables };
  // El orden de la página: equipo (a)(b)(c)(d); Profesional «Tus números» ((a), (d)) y después «Consultorio» ((b), (c)).
  const order: readonly ReportBlock[] =
    scope.view === "practitioner"
      ? ["money", "receivables", "bookings", "patients"]
      : ["money", "bookings", "patients", "receivables"];

  const sheets: XlsxBlock[] = [];
  const included: ReportBlock[] = [];
  const failed: ReportBlock[] = [];
  for (const block of order) {
    const r = results[block];
    if (r === null) continue; // el alcance no ve ese bloque (la Secretaria no ve plata): ni la hoja.
    if (!r.ok) {
      failed.push(block);
      sheets.push(failedSheet(block, r.reason, ctx));
      continue;
    }
    included.push(block);
    sheets.push(sheetFor(block, r.data, ctx));
  }
  const rows = sheets.reduce((n, s) => n + s.rows.length, 0);

  // Libro antes del audit: si ExcelJS tira (un monto que no es entero de centavos es un bug, `xlsx-internal` no lo
  // redondea callado), no queda un `report.export` de algo que nunca salió.
  let xlsx: Buffer;
  try {
    xlsx = await buildReportWorkbook(sheets);
  } catch (err) {
    reportError("reports.export.build_failed", err, { tenantId: actor.tenantId });
    return plain(500, null);
  }

  try {
    await auditSecurityEvent({
      tenantId: actor.tenantId,
      actorId: actor.userId,
      action: "report.export",
      entity: "Report",
      // Solo ids, claves y conteos: ni el nombre del consultorio ni el del profesional del `?pro` (su id alcanza).
      payload: {
        blocks: included,
        ...(failed.length ? { failed } : {}),
        period: { kind: period.kind, fromKey: period.fromKey, toKey: period.toKey },
        scope: { view: scope.view, money: scope.money.kind, practitionerFilter: scope.practitionerFilter },
        rows,
      },
    });
  } catch (err) {
    reportError("reports.export.audit_failed", err, { tenantId: actor.tenantId });
    return plain(503, null);
  }

  const filename = `reporte-${period.fromKey}-a-${period.toKey}.xlsx`;
  return new Response(new Uint8Array(xlsx), {
    status: 200,
    headers: {
      ...NO_STORE,
      "Content-Type": XLSX_MIME,
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Content-Length": String(xlsx.length),
      "X-Content-Type-Options": "nosniff",
    },
  });
}

/**
 * Equipo para `?pro` y las filas en $ 0: `listPractitioners()` (cacheado por tenant; los reservables del consultorio,
 * `bookablePractitionerWhere`), igual que Caja. Se filtra por el tenant del actor por las dudas (el cache es por el
 * actor de la sesión, que es este mismo).
 */
async function teamRoster(actor: Actor): Promise<CajaRosterEntry[]> {
  const list = await listPractitioners();
  return list
    .filter((p) => p.tenantId === actor.tenantId)
    .map((p) => ({ practitionerId: p.id, practitionerName: displayMemberName(p.user?.fullName) }));
}

// ─── Hojas ───────────────────────────────────────────────────────────────────

type BlockData = {
  money: ReportMoneyBlock;
  bookings: ReportBookingsBlock;
  patients: ReportPatientsBlock;
  receivables: ReportReceivablesBlock;
};

type SheetContext = {
  tenantName: string;
  period: ReportPeriod;
  scope: ReportScope;
  /** Nombre del profesional del `?pro` (vista de equipo). */
  filterName: string | null;
  generatedAt: Date;
};

type Row = Record<string, XlsxCellInput>;

const MONTH_NAMES = [
  "Enero",
  "Febrero",
  "Marzo",
  "Abril",
  "Mayo",
  "Junio",
  "Julio",
  "Agosto",
  "Septiembre",
  "Octubre",
  "Noviembre",
  "Diciembre",
] as const;

/** "YYYY-MM-DD" → "dd/mm/aaaa" sin `toLocale*` (no depende del ICU ni del TZ del host). */
const ddmmyyyy = (k: string) => `${k.slice(8, 10)}/${k.slice(5, 7)}/${k.slice(0, 4)}`;
/** "YYYY-MM" → «Octubre 2026». */
const monthLabel = (m: string) => `${MONTH_NAMES[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

/** Fracción exacta para la columna `percent` (0,25 = 25 %); null sin base, como el «—» de la página. */
const fraction = (part: number, total: number): number | null => (total > 0 ? part / total : null);
const changeOf = (current: number, previous: number): number | null => (previous ? (current - previous) / previous : null);
/** Los % que el loader ya da enteros (ocupación): a fracción. */
const pctToFraction = (pct: number | null): number | null => (pct == null ? null : pct / 100);

/** Alcance de la hoja, con el copy de la página: «Todo el consultorio», «Tus números», «Consultorio». */
function scopeLabelFor(block: ReportBlock, ctx: SheetContext): string {
  if (ctx.scope.view === "practitioner") {
    return block === "money" || block === "receivables"
      ? "Tus números"
      : "Consultorio (el total del equipo, sin el detalle de tus colegas)";
  }
  return ctx.filterName ? `Todo el consultorio · ${ctx.filterName}` : "Todo el consultorio";
}

function headerLines(block: ReportBlock, ctx: SheetContext): string[] {
  const p = ctx.period;
  const lines = [ctx.tenantName, `${REPORT_BLOCK_TITLES[block]} · ${p.label}${p.isCurrent ? " (hasta hoy)" : ""}`];
  if (block === "receivables") {
    // Por cobrar no depende del período: es lo pendiente a hoy (copagos de hasta 12 meses y OS sin liquidar).
    lines.push(`Pendiente al ${ddmmyyyy(toARDateKey(ctx.generatedAt))}, de los últimos 12 meses`);
  } else {
    lines.push(
      `Del ${ddmmyyyy(p.fromKey)} al ${ddmmyyyy(p.toKey)} · se compara con el ${ddmmyyyy(p.previous.fromKey)} al ${ddmmyyyy(p.previous.toKey)}`
    );
    if (p.clamped) lines.push("El rango pedido pasaba de un año: se tomaron los últimos 366 días.");
  }
  // DEC (decisión 5): la plata de archivados no está en el reporte y sí en Caja; lo mismo que dice la página.
  if (block === "money") lines.push(REPORT_MONEY_ARCHIVED_NOTE);
  lines.push(`Alcance: ${scopeLabelFor(block, ctx)}`);
  lines.push(`Generado el ${ddmmyyyy(toARDateKey(ctx.generatedAt))} a las ${formatDateAR(ctx.generatedAt, "time")}`);
  return lines;
}

const FAILED_COPY: Record<"timeout" | "error", string> = {
  timeout: "No pudimos cargar este bloque: tardó demasiado. Probá de nuevo en un rato o elegí un período más corto.",
  error: "No pudimos cargar este bloque. Probá de nuevo en un rato.",
};

function failedSheet(block: ReportBlock, reason: "timeout" | "error", ctx: SheetContext): XlsxBlock {
  return {
    sheetName: REPORT_BLOCK_TITLES[block],
    headerLines: headerLines(block, ctx),
    columns: [
      { key: "section", label: "Sección", type: "text" },
      { key: "concept", label: "Detalle", type: "text", width: 100 },
    ],
    rows: [{ section: "Aviso", concept: FAILED_COPY[reason] }],
  };
}

function sheetFor<B extends ReportBlock>(block: B, data: BlockData[B], ctx: SheetContext): XlsxBlock {
  const base = { sheetName: REPORT_BLOCK_TITLES[block], headerLines: headerLines(block, ctx) };
  switch (block) {
    case "money":
      return { ...base, ...moneyTable(data as ReportMoneyBlock) };
    case "bookings":
      return { ...base, ...bookingsTable(data as ReportBookingsBlock) };
    case "patients":
      return { ...base, ...patientsTable(data as ReportPatientsBlock) };
    default:
      return { ...base, ...receivablesTable(data as ReportReceivablesBlock) };
  }
}

type Table = Pick<XlsxBlock, "columns" | "rows">;

/** Serie de la página (por día si el período tiene ≤ 62 días, si no por mes) como filas con su fecha real. */
function seriesRows(series: readonly ReportSeriesPoint[], granularity: ReportSeriesGranularity, section: string, valueKey: string): Row[] {
  return series.map((pt) =>
    granularity === "day"
      ? { section, concept: ddmmyyyy(pt.key), date: pt.key, [valueKey]: pt.value }
      : { section, concept: monthLabel(pt.key), date: `${pt.key}-01`, [valueKey]: pt.value }
  );
}

const SECTION: XlsxColumn = { key: "section", label: "Sección", type: "text" };
const CONCEPT: XlsxColumn = { key: "concept", label: "Concepto", type: "text" };

// (a) Ingresos y caja
function moneyTable(m: ReportMoneyBlock): Table {
  const columns: XlsxColumn[] = [
    SECTION,
    CONCEPT,
    { key: "date", label: "Fecha", type: "date" },
    { key: "count", label: "Cobros", type: "int" },
    { key: "manual", label: "Copagos", type: "money" },
    { key: "online", label: "Online", type: "money" },
    { key: "insurer", label: "Obra social", type: "money" },
    { key: "gross", label: "Bruto", type: "money" },
    { key: "given", label: "Reparto: destinó", type: "money" },
    { key: "received", label: "Reparto: recibió", type: "money" },
    { key: "amount", label: "Monto", type: "money" },
    { key: "previous", label: "Período anterior", type: "money" },
    { key: "change", label: "Variación", type: "percent" },
  ];
  const rows: Row[] = [
    ...REPORT_MONEY_LINES.map((line) => ({ section: "Resumen", concept: REPORT_MONEY_LINE_LABELS[line], amount: m.lines[line] })),
    {
      section: "Resumen",
      concept: "Total cobrado",
      amount: m.total.current,
      previous: m.total.previous,
      change: changeOf(m.total.current, m.total.previous),
    },
    ...m.methods.map((x) => ({ section: "Por medio de pago", concept: paymentMethodLabel(x.method === "UNKNOWN" ? null : x.method), count: x.count, amount: x.cents })),
    // «Monto» de un profesional = lo suyo después del reparto (lo que cobró + lo que recibió − lo que destinó).
    ...m.byPractitioner.map((r) => ({
      section: m.scope === "own" ? "Lo tuyo" : "Por profesional",
      concept: r.practitionerName,
      count: r.count,
      manual: r.bySource.manual,
      online: r.bySource.online,
      insurer: r.bySource.insurer,
      gross: r.grossCents,
      given: r.givenCents,
      received: r.receivedCents,
      amount: r.netCents,
    })),
    // BC3 Reportes+ (REP+S-H1): cargos por ausencia como desglose (lo cobrado ya está en las líneas; no se suma otra vez).
    ...moneyFeeXlsxRows(m.fees),
    ...seriesRows(m.series, m.granularity, m.granularity === "day" ? "Cobrado por día" : "Cobrado por mes", "amount"),
  ];
  return { columns, rows };
}

// (b) Turnos y ausentismo
function bookingsTable(b: ReportBookingsBlock): Table {
  const columns: XlsxColumn[] = [
    SECTION,
    CONCEPT,
    { key: "date", label: "Fecha", type: "date" },
    { key: "done", label: "Realizados", type: "int" },
    { key: "missed", label: "Ausentes", type: "int" },
    { key: "upcoming", label: "Próximos", type: "int" },
    { key: "cancelled", label: "Cancelados", type: "int" },
    { key: "absence", label: "Ausentismo", type: "percent" },
    { key: "occupancy", label: "Ocupación", type: "percent" },
    // BC3 Reportes+ (REP+S-H1): tardías (vacías sin rastro) y conteos de cargos por ausencia.
    ...XLSX_BOOKINGS_PLUS_COLUMNS,
  ];
  const counts = (c: ReportOutcomeCounts) => ({
    done: c.done,
    missed: c.missed,
    upcoming: c.upcoming,
    cancelled: c.cancelled,
    // Ausentismo = ausentes / (realizados + ausentes), la regla de `absencePct`, sin redondear al entero.
    absence: fraction(c.missed, c.done + c.missed),
  });
  const proRow = (section: string, r: ReportBookingsPractitionerRow): Row => ({
    section,
    concept: r.practitionerName,
    ...counts(r.counts),
    occupancy: pctToFraction(r.occupancyPct),
  });
  const rows: Row[] = [
    { section: "Resumen", concept: "Período", ...counts(b.totals), occupancy: pctToFraction(b.occupancyPct) },
    { section: "Resumen", concept: "Período anterior", ...counts(b.previousTotals) },
    ...b.byWeekday.map((w) => ({
      section: "Por día de la semana",
      concept: REPORT_WEEKDAY_LABELS[w.dow],
      ...counts(w.counts),
      occupancy: pctToFraction(w.occupancyPct),
    })),
    ...b.byPractitioner.map((r) => proRow("Por profesional", r)),
    ...(b.mine ? [proRow("Tus turnos", b.mine)] : []),
    ...b.absenceRanking.map((r) => ({
      section: "Pacientes con más ausencias",
      concept: r.patientShortName,
      done: r.attended - r.missed,
      missed: r.missed,
      absence: fraction(r.missed, r.attended),
    })),
    ...bookingsPlusXlsxRows(b),
    ...seriesRows(b.series, b.granularity, b.granularity === "day" ? "Realizados por día" : "Realizados por mes", "done"),
  ];
  return { columns, rows };
}

// (c) Pacientes
function patientsTable(p: ReportPatientsBlock): Table {
  const columns: XlsxColumn[] = [
    SECTION,
    CONCEPT,
    { key: "date", label: "Fecha", type: "date" },
    { key: "count", label: "Cantidad", type: "int" },
    { key: "previous", label: "Período anterior", type: "int" },
    { key: "change", label: "Variación", type: "percent" },
    // C-REP3: el único lugar con teléfono, como en la página («Para reactivar», para poder llamarlos).
    { key: "phone", label: "Teléfono", type: "text" },
  ];
  const rows: Row[] = [
    {
      section: "Resumen",
      concept: "Pacientes nuevos",
      count: p.newTotal.current,
      previous: p.newTotal.previous,
      change: changeOf(p.newTotal.current, p.newTotal.previous),
    },
    { section: "Resumen", concept: "Pacientes activos (con al menos un turno realizado)", count: p.active },
    { section: "Resumen", concept: "Para reactivar", count: p.reactivateCount },
    ...p.newByMonth.map((pt) => ({ section: "Nuevos por mes", concept: monthLabel(pt.key), date: `${pt.key}-01`, count: pt.value })),
    ...p.byCoverage.map((c) => ({ section: "Por cobertura", concept: c.insurerName, count: c.count })),
    ...p.reactivate.map((r) => ({ section: "Para reactivar", concept: r.patientShortName, date: r.lastVisitKey, phone: r.phone })),
  ];
  return { columns, rows };
}

// (d) Por cobrar y obras sociales
function receivablesTable(r: ReportReceivablesBlock): Table {
  // Sin montos (Secretaria): ni la columna. Una columna «Monto» vacía se leería como «$ 0 pendiente».
  const columns: XlsxColumn[] = [
    SECTION,
    CONCEPT,
    { key: "date", label: "Mes", type: "date" },
    { key: "count", label: "Cantidad", type: "int" },
    ...(r.amounts ? [{ key: "amount", label: "Monto", type: "money" } as const] : []),
  ];
  const rows: Row[] = [
    ...r.copagos.map((a) => ({ section: "Copagos pendientes", concept: REPORT_AGING_LABELS[a.bucket], count: a.count, amount: a.cents })),
    { section: "Copagos pendientes", concept: "Total", count: r.copagosTotal.count, amount: r.copagosTotal.cents },
    ...r.insurer.map((i) => ({
      section: "Obras sociales sin liquidar",
      concept: `${i.insurerName} · ${monthLabel(i.monthKey)}`,
      date: `${i.monthKey}-01`,
      count: i.sessions,
      amount: i.cents,
    })),
    { section: "Obras sociales sin liquidar", concept: "Total", count: r.insurerTotal.sessions, amount: r.insurerTotal.cents },
    // BC3 Reportes+ (REP+S-H1): cargos por ausencia pendientes por tramo (sin montos, los `cents` ya vienen null).
    ...receivablesFeeXlsxRows(r.fees),
  ];
  return { columns, rows };
}
