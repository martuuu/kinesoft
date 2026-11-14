import "server-only";
/**
 * BC1 · Reportes · bloque (b) «Turnos y ausentismo» (REP-Q2; diseño `wip-20/bc-design-rep.md` (b), C-REP3, C-REP4,
 * C-REP7). Lo llaman la página `/reportes` y el Excel con el MISMO alcance (`reportScopeFor`) y la misma proyección.
 *
 * Una transacción (`runWithRls`) con:
 *   1. `SET LOCAL statement_timeout = '5s'` (C-REP7: un consultorio enorme rompe SU bloque, no la página);
 *   2. `loadAvailabilityInputs(rangesOnly)`: las franjas del período (plantilla, excepciones, bloqueos y sede) que usa
 *      el motor. 6-7 sentencias, las mismas que el Mes (la 7.ª, `Location … IN`, solo si hay plantillas con sede): la
 *      disponibilidad NO se re-implementa acá;
 *   3. UNA sentencia sobre `"Booking"` (CTE + UNION ALL, molde `agenda-occupancy-internal`): el agregado profesional ×
 *      día AR × resultado del período Y del anterior, y los tramos (inicio, duración, sobreturno) de los turnos del
 *      período que ocupan, para la Carga de `lib/agenda-month-load.ts`;
 *   4. el ranking de ausencias (top 20 con ≥ 2), con el nombre del paciente para `shortNameFromParts`;
 *   5. los nombres de los profesionales que no vinieron en `roster` (0 sentencias si el caller los pasa todos, 1 si no).
 * Techo: 1 + 7 + 3 = 11 sentencias (10 con `roster`), fijado por `[REP-Q5]`. Lo propio del bloque (C-REP7, «≤ 4 por
 * bloque») son el `SET LOCAL`, el agregado, el ranking y los nombres; las 6-7 del motor son las mismas del Mes.
 *
 * Qué turnos y qué resultado: SOLO `lib/reports/report-sql.ts` (`reportBookingBaseSql` + `reportBookingOutcomeSql`),
 * que espejan `bookingOutcome` (`lib/dashboard-logic.ts`) y `notLapsedPublicHoldSql`, sacan los pacientes archivados
 * y las reservas `pub:` canceladas que nunca se cobraron. BC4: los turnos archivados los saca `notLapsedPublicHoldSql` (D-ARC-23).
 *
 * Día y día de semana AR: la clave `YYYY-MM-DD` sale de la sentencia (−3 fijo) y el día de semana de esa clave en JS
 * (`dowOfDayKey`), nunca `getDay()` del host (en Vercel, UTC, el domingo 23:30 AR sería lunes).
 *
 * Alcance (C-REP1, decisión 12): `team` → todo el consultorio con filas por profesional (o solo el `?pro` validado,
 * que filtra TODO el bloque); `clinic` (el Profesional) → los agregados del CONSULTORIO sin filas de colegas + `mine`,
 * su detalle; el ranking sigue a `patientLists` (`own` = solo sus turnos). `projectRowsForScope` es la última barrera.
 *
 * C-REP3 «Sin HC»: nunca se leen título, descripción ni notas del turno, ni nada clínico (guard `[REP-C1]`). Del
 * paciente sale solo el nombre corto; el teléfono no (es solo de «para reactivar», bloque (c)). Logs: ids y códigos.
 */
import { Prisma } from "@prisma/client";
import type { DbClient } from "@/lib/rls";
import { runReportBlockTx } from "@/lib/reports/report-tx-internal";
import { loadAvailabilityInputs } from "@/lib/availability-loader";
import { dayKeyRange, dowOfDayKey } from "@/lib/availability/day";
import type { DayKey, Dow } from "@/lib/availability/types";
import { aggregateMonthLoad, type MonthLoadBooking } from "@/lib/agenda-month-load";
import { displayMemberName } from "@/lib/display-name";
import { shortNameFromParts } from "@/lib/patient-short-name";
import type { CajaRosterEntry } from "@/lib/caja-types";
import {
  reportArDayKeySql,
  reportBookingBaseSql,
  reportBookingOutcomeSql,
  reportBookingWindowSql,
} from "@/lib/reports/report-sql";
import { toARDateKey } from "@/lib/datetime-ar";
import {
  reportCancelByPatientSql,
  reportCancelTrailSinceKeySql,
  reportFeeEventsSql,
  reportLateCancelSql,
} from "@/lib/reports/report-fees-sql";
import {
  absencePct,
  addFeeEvent,
  addLateCancels,
  addOutcome,
  emptyFeeCounts,
  emptyLateCancelCounts,
  emptyOutcomeCounts,
  lateCancelCoverage,
  lateCancelSinceKey,
  orderWeekdays,
  pctOf,
  projectRowsForScope,
  reportSeriesKeys,
  seriesGranularity,
} from "@/lib/reports/report-logic";
import type {
  ReportAbsenceRankingRow,
  ReportBlockResult,
  ReportBookingsBlock,
  ReportBookingsPractitionerRow,
  ReportFeeCounts,
  ReportLateCancelCounts,
  ReportLateCancels,
  ReportOutcome,
  ReportOutcomeCounts,
  ReportPeriod,
  ReportScope,
  ReportWeekdayRow,
} from "@/lib/reports/report-types";

export type ReportBookingsRequest = {
  tenantId: string;
  /** `operations` decide el agregado y las filas; `patientLists`, el ranking. */
  scope: Pick<ReportScope, "operations" | "patientLists">;
  period: Pick<ReportPeriod, "start" | "end" | "fromKey" | "toKey" | "days" | "previous">;
  /** El reloj del bloque (base, resultado y «próximos» con el mismo). Default: ahora. */
  now?: Date;
  /** Nombres ya cargados por la página (mismo tipo que Caja / REP-Q1); los que falten se leen en 1 sentencia. */
  roster?: readonly CajaRosterEntry[];
};

/** Top del ranking de ausencias (diseño (b)) y el mínimo para entrar. */
export const REPORT_ABSENCE_RANKING_LIMIT = 20;
export const REPORT_ABSENCE_RANKING_MIN = 2;

// Tope de la tx (≤ 11 sentencias × 5 s): `REPORT_BLOCK_TX_OPTS` de `report-tx-internal.ts` (común a los 4 bloques).

/**
 * Una fila del `UNION ALL`. `k`:
 *   - `agg`: profesional × día AR × resultado, con las tardías (`nl`, `nlp`: BC3 · C-REP+ (b));
 *   - `span`: un turno del período que ocupa (Carga);
 *   - `fee`: conteo de un evento de cargos del período (`outcome` = `generated` / `paid` / `waived`, NO un resultado de
 *     turno; `pid` = `BookingFee.practitionerId`);
 *   - `since`: UNA fila con la leyenda «Se registran desde» en `day` (día AR del primer `cancelledAt` del consultorio, o
 *     null si todavía no hay ninguno).
 */
type BaseRow = {
  k: "agg" | "span" | "fee" | "since";
  pid: string | null;
  day: string | null;
  outcome: string | null;
  n: number;
  at: Date | null;
  dur: number | null;
  ob: boolean | null;
  nl: number | null;
  nlp: number | null;
};

type RankingRow = { patientId: string; firstName: string | null; lastName: string | null; missed: number; attended: number };

type Load = { avail: number; busy: number };
const addLoad = (m: Map<string | number, Load>, key: string | number, avail: number, busy: number) => {
  const cur = m.get(key) ?? { avail: 0, busy: 0 };
  cur.avail += avail;
  cur.busy += busy;
  m.set(key, cur);
};
const loadPct = (l: Load | undefined): number | null => (l ? pctOf(l.busy, l.avail) : null);

function emptyBlock(req: ReportBookingsRequest): ReportBookingsBlock {
  const series = reportSeriesKeys(req.period).map((key) => ({ key, value: 0 }));
  return {
    totals: emptyOutcomeCounts(),
    previousTotals: emptyOutcomeCounts(),
    absencePct: null,
    previousAbsencePct: null,
    occupancyPct: null,
    byWeekday: [],
    byPractitioner: [],
    mine: null,
    absenceRanking: [],
    series,
    granularity: seriesGranularity(req.period),
  };
}

/** Filtro por profesional de la sentencia (vacío = todo el consultorio). */
function proFilterSql(alias: string, practitionerId: string | null): Prisma.Sql {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error("alias inválido");
  return practitionerId ? Prisma.sql`AND ${Prisma.raw(`"${alias}"`)}."practitionerId" = ${practitionerId}` : Prisma.empty;
}

/**
 * El bloque dentro de una tx ya abierta (con su GUC de tenant). Sin el `SET LOCAL`: lo pone `loadReportBookingsBlock`
 * (o el caller que agrupe bloques en otra tx).
 */
export async function reportBookingsInTx(tx: DbClient, req: ReportBookingsRequest): Promise<ReportBookingsBlock> {
  const { tenantId, scope, period } = req;
  const now = req.now ?? new Date();
  const ops = scope.operations;
  if (ops.kind === "none") return emptyBlock(req);

  // `team` con `?pro` → TODO el bloque es de ese profesional. `clinic` → el consultorio entero (agregado) y el
  // detalle del propio sale de las mismas filas: nunca se filtra la sentencia por él, si no el «Consultorio» sería suyo.
  const sqlPro = ops.kind === "team" ? ops.practitionerId : null;
  const prev = period.previous;
  const winStart = prev.start < period.start ? prev.start : period.start;
  const winEnd = prev.end > period.end ? prev.end : period.end;

  // ── 2. Franjas (el motor) ──
  const input = await loadAvailabilityInputs(tx, {
    tenantId,
    from: period.fromKey,
    to: period.toKey,
    rangesOnly: true,
    ...(sqlPro ? { practitionerIds: [sqlPro] } : {}),
  });

  // ── 3. Agregado (período + anterior) y tramos (período) en una sentencia ──
  // BC3 · Reportes+ (C-REP+ (b), +0 sentencias): las tardías son dos columnas más del agregado (`late`, `bypat`, con el
  // plazo efectivo ACTUAL de cada profesional, fragmento único de AUS-POL vía `reportLateCancelSql`), la leyenda es una
  // rama de UNA fila (`since`, subconsulta escalar por el índice parcial de `cancelledAt`) y los cargos del período son
  // una rama más (`fee`, `reportFeeEventsSql`, sin archivados). BLOCK / PLAN / ARCHIVE / HOLD_LAPSED nunca cuentan como
  // tardías y no se lee `cancelledByUserId` (en BLOCK / PLAN es quien disparó el lote, no quien canceló: AUS-CXL-H3).
  const rows = await tx.$queryRaw<BaseRow[]>(Prisma.sql`
    WITH rb AS (
      SELECT b."practitionerId" AS pid, b."scheduledFor" AS at, b."durationMin" AS dur, b."isOverbooked" AS ob,
             b."status"::text AS st, ${reportArDayKeySql("b")} AS day, ${reportBookingOutcomeSql("b", now)} AS outcome,
             ${reportLateCancelSql("b")} AS late, ${reportCancelByPatientSql("b")} AS bypat
        FROM "Booking" b
       WHERE b."tenantId" = ${tenantId}
         AND ${reportBookingWindowSql("b", winStart, winEnd)}
         ${proFilterSql("b", sqlPro)}
         AND ${reportBookingBaseSql("b", now)}
    )
    (SELECT 'agg' AS k, pid, day, outcome, COUNT(*)::int AS n,
            NULL::timestamp(3) AS at, NULL::int AS dur, NULL::boolean AS ob,
            COUNT(*) FILTER (WHERE late)::int AS nl, COUNT(*) FILTER (WHERE late AND bypat)::int AS nlp
       FROM rb WHERE outcome IS NOT NULL GROUP BY pid, day, outcome)
    UNION ALL
    (SELECT 'span', pid, day, NULL, 1, at, dur, ob, NULL::int, NULL::int
       FROM rb WHERE st <> 'CANCELLED' AND day >= ${period.fromKey} AND day <= ${period.toKey})
    UNION ALL
    (SELECT 'fee', ev.pid, NULL::text, ev.event, ev.n, NULL::timestamp(3), NULL::int, NULL::boolean, NULL::int, NULL::int
       FROM (${reportFeeEventsSql({ tenantId, start: period.start, end: period.end, practitionerId: sqlPro })}) ev)
    UNION ALL
    (SELECT 'since', NULL::text, ${reportCancelTrailSinceKeySql(tenantId)}, NULL::text, 0,
            NULL::timestamp(3), NULL::int, NULL::boolean, NULL::int, NULL::int)`);

  const inCur = (day: string) => day >= period.fromKey && day <= period.toKey;
  const inPrev = (day: string) => day >= prev.fromKey && day <= prev.toKey;
  const granularity = seriesGranularity(period);
  const seriesKeys = reportSeriesKeys(period);
  const seriesMap = new Map<string, number>(seriesKeys.map((k) => [k, 0]));

  let totals = emptyOutcomeCounts();
  let previousTotals = emptyOutcomeCounts();
  let lateCurrent = emptyLateCancelCounts();
  let latePrevious = emptyLateCancelCounts();
  let feeTotals = emptyFeeCounts();
  let sinceRaw: string | null = null;
  const byPro = new Map<string, ReportOutcomeCounts>();
  const lateByPro = new Map<string, ReportLateCancelCounts>();
  const feeByPro = new Map<string, ReportFeeCounts>();
  const byDow = new Map<number, ReportOutcomeCounts>();
  const spans: MonthLoadBooking[] = [];
  for (const r of rows) {
    if (r.k === "since") {
      sinceRaw = r.day;
      continue;
    }
    if (r.k === "fee") {
      // La rama de cargos NO es un resultado de turno: nunca pasa por `addOutcome`.
      const n = Number(r.n);
      feeTotals = addFeeEvent(feeTotals, r.outcome, n);
      if (r.pid != null) feeByPro.set(r.pid, addFeeEvent(feeByPro.get(r.pid) ?? emptyFeeCounts(), r.outcome, n));
      continue;
    }
    if (r.pid == null || r.day == null) continue;
    if (r.k === "span") {
      if (r.at == null) continue;
      // `status` solo lo mira `aggregateMonthLoad` para descartar CANCELLED: la sentencia ya los sacó.
      spans.push({ practitionerId: r.pid, scheduledFor: r.at, status: "CONFIRMED", durationMin: r.dur ?? 0, isOverbooked: r.ob === true });
      continue;
    }
    if (r.outcome == null) continue;
    const outcome = r.outcome as ReportOutcome;
    const nl = Number(r.nl ?? 0);
    const nlp = Number(r.nlp ?? 0);
    if (inCur(r.day)) {
      totals = addOutcome(totals, outcome, r.n);
      byPro.set(r.pid, addOutcome(byPro.get(r.pid) ?? emptyOutcomeCounts(), outcome, r.n));
      if (nl > 0) {
        lateCurrent = addLateCancels(lateCurrent, nl, nlp);
        lateByPro.set(r.pid, addLateCancels(lateByPro.get(r.pid) ?? emptyLateCancelCounts(), nl, nlp));
      }
      const dow = dowOfDayKey(r.day);
      byDow.set(dow, addOutcome(byDow.get(dow) ?? emptyOutcomeCounts(), outcome, r.n));
      if (outcome === "done") {
        const key = granularity === "day" ? r.day : r.day.slice(0, 7);
        if (seriesMap.has(key)) seriesMap.set(key, seriesMap.get(key)! + r.n);
      }
    } else if (inPrev(r.day)) {
      previousTotals = addOutcome(previousTotals, outcome, r.n);
      if (nl > 0) latePrevious = addLateCancels(latePrevious, nl, nlp);
    }
  }
  // Leyenda (D-AUS-20): sin rastro todavía → hoy. La cobertura dice si los números del tramo están completos.
  const sinceKey = lateCancelSinceKey(sinceRaw, toARDateKey(now) as DayKey);
  const lateCancels: ReportLateCancels = {
    current: lateCurrent,
    previous: latePrevious,
    sinceKey,
    coverage: lateCancelCoverage(sinceKey, period),
    previousCoverage: lateCancelCoverage(sinceKey, prev),
  };

  // ── Carga: la misma fórmula del Mes (`aggregateMonthLoad`), reagrupada por día de semana y por profesional ──
  const carga = aggregateMonthLoad(input, spans, { from: period.fromKey, to: period.toKey }, []);
  const keys = dayKeyRange(period.fromKey, period.toKey);
  const loadByDow = new Map<string | number, Load>();
  const loadByPro = new Map<string | number, Load>();
  const loadTotal = new Map<string | number, Load>();
  carga.d.forEach((day, di) => {
    if (day === 0) return;
    const dow = dowOfDayKey(keys[di]);
    day.forEach((cell, pi) => {
      if (cell === 0) return;
      const [avail, busy] = cell;
      addLoad(loadByDow, dow, avail, busy);
      addLoad(loadByPro, carga.p[pi], avail, busy);
      addLoad(loadTotal, "all", avail, busy);
    });
  });

  // Días de la semana con algo que mostrar (turnos o franjas): no se inventan filas vacías.
  const dows = new Set<number>([...byDow.keys(), ...[...loadByDow.entries()].filter(([, l]) => l.avail > 0).map(([d]) => d as number)]);
  const byWeekday: ReportWeekdayRow[] = orderWeekdays(
    [...dows].map((dow) => ({
      dow: dow as Dow,
      counts: byDow.get(dow) ?? emptyOutcomeCounts(),
      occupancyPct: loadPct(loadByDow.get(dow)),
    }))
  );

  // ── Profesionales: los del equipo (orden del motor) y después los que solo tienen turnos (cancelados incluidos) ──
  const proIds = [...carga.p];
  // Un profesional con cargos del período y sin turnos (la fila del cargo es una instantánea) también tiene fila.
  const extra = [...new Set([...byPro.keys(), ...feeByPro.keys()])].filter((id) => !proIds.includes(id)).sort();
  proIds.push(...extra);
  const wanted = ops.kind === "team" ? proIds : [ops.practitionerId];
  const names = await practitionerNames(tx, tenantId, wanted, req.roster);
  const proRow = (id: string): ReportBookingsPractitionerRow => {
    const counts = byPro.get(id) ?? emptyOutcomeCounts();
    return {
      practitionerId: id,
      practitionerName: names.get(id) ?? displayMemberName(null),
      counts,
      absencePct: absencePct(counts),
      occupancyPct: loadPct(loadByPro.get(id)),
      lateCancels: lateByPro.get(id) ?? emptyLateCancelCounts(),
      fees: feeByPro.get(id) ?? emptyFeeCounts(),
    };
  };
  const byPractitioner = ops.kind === "team" ? projectRowsForScope(proIds.map(proRow), ops) : [];
  const mine = ops.kind === "clinic" ? proRow(ops.practitionerId) : null;

  // ── 4. Ranking de ausencias ──
  const absenceRanking = await absenceRankingInTx(tx, req, now);

  return {
    totals,
    previousTotals,
    absencePct: absencePct(totals),
    previousAbsencePct: absencePct(previousTotals),
    occupancyPct: loadPct(loadTotal.get("all")),
    byWeekday,
    byPractitioner,
    mine,
    absenceRanking,
    series: seriesKeys.map((key) => ({ key, value: seriesMap.get(key) ?? 0 })),
    granularity,
    lateCancels,
    // C-REP+ «Profesional = solo lo suyo» (W3-REV-2): en `clinic` el agregado de cargos es el SUYO, nunca el del
    // consultorio (la página ya no lo pinta, pero el Excel vuelca `fees` del bloque: `bookingsPlusXlsxRows`).
    fees: ops.kind === "clinic" ? (feeByPro.get(ops.practitionerId) ?? emptyFeeCounts()) : feeTotals,
  };
}

/**
 * Top 20 pacientes con ≥ 2 ausencias en el período (sin invitados). `attended` = realizados + ausentes (la base del %
 * de ausentismo). Orden: más ausencias primero; a igual cantidad, el de menos turnos con resultado (peor proporción);
 * después el id (estable entre la página y el Excel). Alcance de `patientLists`: equipo todos (o el `?pro`), el
 * Profesional SUS turnos (una ausencia con un colega no es suya), soporte nada.
 */
async function absenceRankingInTx(tx: DbClient, req: ReportBookingsRequest, now: Date): Promise<ReportAbsenceRankingRow[]> {
  const lists = req.scope.patientLists;
  if (lists.kind === "none") return [];
  const pro = lists.practitionerId;
  const { tenantId, period } = req;
  const o = reportBookingOutcomeSql("b", now);
  const rows = await tx.$queryRaw<RankingRow[]>(Prisma.sql`
    SELECT r.pid AS "patientId", p."firstName", p."lastName", r.missed, r.attended
      FROM (
        SELECT b."patientId" AS pid,
               COUNT(*) FILTER (WHERE ${o} = 'missed')::int AS missed,
               COUNT(*) FILTER (WHERE ${o} IN ('done', 'missed'))::int AS attended
          FROM "Booking" b
         WHERE b."tenantId" = ${tenantId}
           AND ${reportBookingWindowSql("b", period.start, period.end)}
           AND b."patientId" IS NOT NULL
           ${proFilterSql("b", pro)}
           AND ${reportBookingBaseSql("b", now)}
         GROUP BY b."patientId"
        HAVING COUNT(*) FILTER (WHERE ${o} = 'missed') >= ${REPORT_ABSENCE_RANKING_MIN}
         ORDER BY missed DESC, attended ASC, pid ASC
         LIMIT ${REPORT_ABSENCE_RANKING_LIMIT}
      ) r
      JOIN "Patient" p ON p."id" = r.pid AND p."tenantId" = ${tenantId}
     ORDER BY r.missed DESC, r.attended ASC, r.pid ASC`);
  return rows.map((r) => ({
    patientId: r.patientId,
    patientShortName: shortNameFromParts(r.firstName, r.lastName),
    missed: r.missed,
    attended: r.attended,
  }));
}

/**
 * Nombres para mostrar: los del `roster` y, los que falten, en UNA sentencia acotada al consultorio. JOIN a mano y no
 * `findMany({ select: { user: … } })`: sin la preview `relationJoins`, Prisma resuelve la relación con una SEGUNDA
 * sentencia (`UserProfile … IN (…)`), medido en `[REP-Q5]` (12 sentencias contra el techo de 11).
 */
async function practitionerNames(
  tx: DbClient,
  tenantId: string,
  ids: readonly string[],
  roster: readonly CajaRosterEntry[] | undefined
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const r of roster ?? []) out.set(r.practitionerId, r.practitionerName);
  const missing = ids.filter((id) => !out.has(id));
  if (missing.length === 0) return out;
  const found = await tx.$queryRaw<{ id: string; fullName: string | null }[]>(Prisma.sql`
    SELECT pr."id", u."fullName"
      FROM "Practitioner" pr
      JOIN "UserProfile" u ON u."id" = pr."userId"
     WHERE pr."tenantId" = ${tenantId} AND pr."id" IN (${Prisma.join(missing)})`);
  for (const p of found) out.set(p.id, displayMemberName(p.fullName));
  return out;
}

/**
 * El bloque en su propia transacción con el techo de C-REP7. Nunca tira: un `statement_timeout` → `timeout`, otra
 * falla → `error` (la página muestra el aviso en ese bloque y el resto sigue). El log lleva solo el tenant y el tipo
 * de error (PHI fuera de los logs).
 */
export async function loadReportBookingsBlock(req: ReportBookingsRequest): Promise<ReportBlockResult<ReportBookingsBlock>> {
  if (req.scope.operations.kind === "none") return { ok: true, data: emptyBlock(req) };
  return runReportBlockTx(req.tenantId, "bookings", (tx) => reportBookingsInTx(tx, req));
}
