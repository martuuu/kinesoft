import "server-only";
/**
 * BC1 · Reportes · bloque (c) «Pacientes» (REP-Q3; diseño `wip-20/bc-design-rep.md` «Módulos de consulta» 3). Server-only:
 * UNA transacción por bloque (C-REP7) con `statement_timeout` de 5 s y TRES sentencias de datos (+ el `SET LOCAL` = 4,
 * el techo del presupuesto):
 *   1. Nuevos del período y del anterior, por mes AR (C-IMP9).
 *   2. Activos del período por cobertura vigente (el conteo de activos sale de la misma sentencia: Σ filas).
 *   3. «Para reactivar» (D-REP-1) con su total (`count(*) OVER ()`) en la misma sentencia.
 *
 * C-IMP9 (literal): «Paciente nuevo del mes AR = `createdAt` en el mes AND `importBatchId IS NULL` AND `externalSource IS
 * NULL`. Reactivar conserva el `createdAt` original.» Por qué las DOS columnas: `importBatchId` marca lo que creó un lote;
 * `externalSource` marca además lo que un import solo COMPLETÓ (una ficha cargada a mano que matcheó con drapp gana
 * `externalId`, D-IMP-4: «los existentes que matchean con drapp tampoco son nuevos»). Sin esto, el primer import de 6.231
 * fichas haría del mes del import el «mes récord» de pacientes nuevos. C-REP4 además saca los archivados (también de
 * «nuevos»: un «Import deshecho» queda archivado y un alta borrada a mano no es un paciente que llegó).
 *
 * Alcance (C-REP1, decisión 12): el bloque (c) es «Consultorio» para el Profesional: los AGREGADOS (nuevos, activos, por
 * cobertura) son del consultorio entero y la lista «para reactivar» es solo de SUS pacientes (`patientLists.own` =
 * atendidos por él). En la vista de equipo el `?pro` filtra todo a «pacientes con turnos con ese profesional» (el mismo
 * criterio que las listas `own`; no `assignedPractitionerId`, que el import deja vacío en «Consultorio común»). Soporte:
 * agregados sí (como la Secretaria), lista no (`patientLists.none`): la sentencia 3 ni lee nombre ni teléfono.
 *
 * C-REP3: no se lee nada de HC ni `Booking.title/description/notes`; el nombre sale CORTO (`shortNameFromParts`) y el
 * teléfono SOLO en «para reactivar». Los turnos pasan por `reportBookingBaseSql` (C-REP4, el punto que editará Archivados)
 * y `tenantId` va a mano en CADA tabla (en prod la conexión es BYPASSRLS: es la única barrera).
 *
 * Fechas: columnas `timestamp(3)` sin zona en UTC; los bordes viajan como ISO (`::timestamptz AT TIME ZONE 'UTC'`, molde
 * de `lib/caja-internal.ts`) y el mes / día AR de una fila es `(col - INTERVAL '3 hours')` (−3 fijo, convención de
 * `lib/agenda-occupancy-internal.ts`): un alta del 30/09 a las 23:30 AR es de SEPTIEMBRE aunque en UTC ya sea octubre.
 */
import { Prisma } from "@prisma/client";
import type { DbClient } from "@/lib/rls";
import { dayWindow } from "@/lib/availability/day";
import type { DayKey } from "@/lib/availability/types";
import { toARDateKey } from "@/lib/datetime-ar";
import { shortNameFromParts } from "@/lib/patient-short-name";
import { compareValues } from "@/lib/reports/report-logic";
import { reportBookingBaseSql, reportBookingOutcomeSql } from "@/lib/reports/report-sql";
import { runReportBlockTx } from "@/lib/reports/report-tx-internal";
import type {
  ReportBlockResult,
  ReportCoverageRow,
  ReportPatientsBlock,
  ReportPeriod,
  ReportReactivateRow,
  ReportScope,
  ReportSeriesPoint,
} from "@/lib/reports/report-types";

export type ReportPatientsRequest = {
  tenantId: string;
  scope: Pick<ReportScope, "operations" | "patientLists">;
  period: Pick<ReportPeriod, "start" | "end" | "fromKey" | "toKey" | "previous">;
  /** El reloj del request (lo pasa la página / la ruta): «para reactivar» y «realizado» son relativos a ahora. */
  now: Date;
};

/** D-REP-1: «atendido en los últimos 6 meses». */
export const REACTIVATE_WINDOW_MONTHS = 6;
/**
 * Tope de filas de «para reactivar» que viajan a la página y al Excel (`reactivateCount` es el total real). Un consultorio
 * con años de historia puede tener miles; la lista sirve para llamar, no para auditar, y cada fila lleva un teléfono.
 */
export const REACTIVATE_MAX_ROWS = 500;

/** Nombre de la fila sin obra social (sin cobertura, o cobertura a la fila «Particular»). */
const PARTICULAR = "Particular";

const ts = (d: Date) => Prisma.sql`(${d.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;

/** "YYYY-MM" de cada mes del período (incluye los parciales de un rango), en orden. */
function monthKeysBetween(fromKey: DayKey, toKey: DayKey): string[] {
  const out: string[] = [];
  let y = Number(fromKey.slice(0, 4));
  let m = Number(fromKey.slice(5, 7));
  const end = toKey.slice(0, 7);
  for (let guard = 0; guard < 400; guard++) {
    const k = `${y}-${String(m).padStart(2, "0")}`;
    out.push(k);
    if (k >= end) break;
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

/**
 * El día AR `months` meses calendario antes de `dayKey` (el 31/08 − 6 → 28/02 o 29/02: el día se recorta al último del
 * mes, nunca se pasa al siguiente). Aritmética sobre la clave, sin reloj del host.
 */
export function monthsBeforeDayKey(dayKey: DayKey, months: number): DayKey {
  const y = Number(dayKey.slice(0, 4));
  const m = Number(dayKey.slice(5, 7)) - 1 - months;
  const d = Number(dayKey.slice(8, 10));
  const ty = y + Math.floor(m / 12);
  const tm = ((m % 12) + 12) % 12;
  const last = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
  return `${ty}-${String(tm + 1).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}` as DayKey;
}

/** Turno «realizado» = `bookingOutcome` "done" (`reportBookingOutcomeSql`: COMPLETED, o CONFIRMED que ya empezó). */
function doneSql(alias: string, now: Date): Prisma.Sql {
  return Prisma.sql`${reportBookingOutcomeSql(alias, now)} = 'done'`;
}

/** Hay un turno (no oculto) del paciente `patientAlias` con el profesional `pro`. Sin `pro`, siempre true. */
function hasBookingWithSql(tenantId: string, patientAlias: string, pro: string | null, now: Date): Prisma.Sql {
  if (pro == null) return Prisma.sql`true`;
  const p = Prisma.raw(`"${patientAlias}"`);
  return Prisma.sql`EXISTS (SELECT 1 FROM "Booking" wb
     WHERE wb."tenantId" = ${tenantId} AND wb."patientId" = ${p}."id" AND wb."practitionerId" = ${pro}
       AND ${reportBookingBaseSql("wb", now)})`;
}

type NewRow = { monthKey: string; current: number; previous: number };
type CoverageSqlRow = { insurerId: string | null; insurerName: string | null; count: number };
type ReactivateSqlRow = {
  id: string | null;
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  lastVisitKey: string | null;
  total: number;
};

/**
 * Coberturas: catálogo (no «Particular») por id; «Particular» y sin cobertura juntas (`insurerId` null, «Particular»);
 * texto libre por nombre (sin distinguir mayúsculas), también con `insurerId` null. Un texto libre «particular» cae en
 * «Particular». Orden: más pacientes primero, empate por nombre.
 */
function foldCoverage(rows: readonly CoverageSqlRow[]): ReportCoverageRow[] {
  const byKey = new Map<string, ReportCoverageRow>();
  for (const r of rows) {
    const name = r.insurerName?.trim() || PARTICULAR;
    const isParticular = r.insurerId == null && name.toLocaleLowerCase("es-AR") === PARTICULAR.toLocaleLowerCase("es-AR");
    const key = r.insurerId ? `id:${r.insurerId}` : isParticular ? "particular" : `txt:${name.toLocaleLowerCase("es-AR")}`;
    const prev = byKey.get(key);
    if (prev) prev.count += Number(r.count);
    else byKey.set(key, { insurerId: r.insurerId, insurerName: isParticular ? PARTICULAR : name, count: Number(r.count) });
  }
  return [...byKey.values()].sort((a, b) => b.count - a.count || a.insurerName.localeCompare(b.insurerName, "es"));
}

export async function reportPatientsInTx(tx: DbClient, req: ReportPatientsRequest): Promise<ReportPatientsBlock | null> {
  const { tenantId: $t, scope, period, now } = req;
  if (scope.operations.kind === "none") return null;
  // Agregados: el `?pro` de la vista de equipo filtra; el Profesional (`clinic`) ve el consultorio entero.
  const aggPro = scope.operations.kind === "team" ? scope.operations.practitionerId : null;

  // 1 · Nuevos (C-IMP9) del período y del anterior en UNA sentencia.
  const S = ts(period.start);
  const E = ts(period.end);
  const PS = ts(period.previous.start);
  const PE = ts(period.previous.end);
  const newRows = await tx.$queryRaw<NewRow[]>`
    SELECT to_char(p."createdAt" - INTERVAL '3 hours', 'YYYY-MM') AS "monthKey",
           count(*) FILTER (WHERE p."createdAt" >= ${S} AND p."createdAt" < ${E})::int AS "current",
           count(*) FILTER (WHERE p."createdAt" >= ${PS} AND p."createdAt" < ${PE})::int AS "previous"
      FROM "Patient" p
     WHERE p."tenantId" = ${$t}
       AND p."archivedAt" IS NULL AND p."importBatchId" IS NULL AND p."externalSource" IS NULL
       AND ((p."createdAt" >= ${S} AND p."createdAt" < ${E}) OR (p."createdAt" >= ${PS} AND p."createdAt" < ${PE}))
       AND ${hasBookingWithSql($t, "p", aggPro, now)}
     GROUP BY 1`;
  const currentByMonth = new Map<string, number>();
  let newCurrent = 0;
  let newPrevious = 0;
  for (const r of newRows) {
    const c = Number(r.current);
    if (c > 0) currentByMonth.set(r.monthKey, c);
    newCurrent += c;
    newPrevious += Number(r.previous);
  }
  const newByMonth: ReportSeriesPoint[] = monthKeysBetween(period.fromKey, period.toKey).map((key) => ({
    key,
    value: currentByMonth.get(key) ?? 0,
  }));

  // 2 · Activos (al menos un turno realizado en el período) por cobertura vigente (la de id mayor, como
  // `resolvePatientBillingInTx`). `Coverage` no tiene `tenantId`: se llega por el paciente ya validado contra el tenant.
  const proBooking = aggPro == null ? Prisma.sql`true` : Prisma.sql`b."practitionerId" = ${aggPro}`;
  const coverageRows = await tx.$queryRaw<CoverageSqlRow[]>`
    WITH act AS (
      SELECT DISTINCT b."patientId" AS "id"
        FROM "Booking" b
        JOIN "Patient" p ON p."id" = b."patientId" AND p."tenantId" = ${$t} AND p."archivedAt" IS NULL
       WHERE b."tenantId" = ${$t} AND b."scheduledFor" >= ${S} AND b."scheduledFor" < ${E}
         AND ${doneSql("b", now)} AND ${proBooking} AND ${reportBookingBaseSql("b", now)}
    )
    SELECT CASE WHEN i."id" IS NOT NULL AND NOT i."isParticular" THEN i."id" END AS "insurerId",
           CASE WHEN i."id" IS NOT NULL THEN CASE WHEN i."isParticular" THEN NULL ELSE i."name" END
                ELSE NULLIF(btrim(cv."insurer"), '') END AS "insurerName",
           count(*)::int AS "count"
      FROM act a
      LEFT JOIN LATERAL (
        SELECT c."insurer", c."insurerId" FROM "Coverage" c WHERE c."patientId" = a."id" ORDER BY c."id" DESC LIMIT 1
      ) cv ON true
      LEFT JOIN "Insurer" i ON i."id" = cv."insurerId" AND i."tenantId" = ${$t}
     GROUP BY 1, 2`;
  const byCoverage = foldCoverage(coverageRows);
  const active = byCoverage.reduce((s, r) => s + r.count, 0);

  // 3 · «Para reactivar» (D-REP-1): atendido (realizado) en los últimos 6 meses, sin ningún turno futuro vivo en el
  // consultorio (con cualquier profesional: si ya volvió a sacar con un colega, no hay nada que reactivar) y con teléfono.
  // Lista `own`: la última visita CON ÉL. Lista `none` (soporte): solo el total, sin leer nombre ni teléfono.
  const lists = scope.patientLists;
  const listPro = lists.kind === "none" ? aggPro : lists.practitionerId;
  const withRows = lists.kind !== "none";
  const todayKey = toARDateKey(now) as DayKey;
  const W = ts(dayWindow(monthsBeforeDayKey(todayKey, REACTIVATE_WINDOW_MONTHS)).start);
  const N = ts(now);
  const listProSql = listPro == null ? Prisma.sql`true` : Prisma.sql`b."practitionerId" = ${listPro}`;
  const cols = withRows
    ? Prisma.sql`p."id", p."firstName", p."lastName", p."phone",
                 to_char(l."at" - INTERVAL '3 hours', 'YYYY-MM-DD') AS "lastVisitKey"`
    : Prisma.sql`NULL::text AS "id", NULL::text AS "firstName", NULL::text AS "lastName", NULL::text AS "phone",
                 NULL::text AS "lastVisitKey"`;
  const reactRows = await tx.$queryRaw<ReactivateSqlRow[]>`
    WITH l AS (
      SELECT b."patientId" AS "id", max(b."scheduledFor") AS "at"
        FROM "Booking" b
       WHERE b."tenantId" = ${$t} AND b."patientId" IS NOT NULL
         AND b."scheduledFor" >= ${W} AND b."scheduledFor" <= ${N} AND ${doneSql("b", now)}
         AND ${listProSql} AND ${reportBookingBaseSql("b", now)}
       GROUP BY b."patientId"
    )
    SELECT ${cols}, count(*) OVER ()::int AS "total"
      FROM l
      JOIN "Patient" p ON p."id" = l."id" AND p."tenantId" = ${$t} AND p."archivedAt" IS NULL
     WHERE NULLIF(btrim(p."phone"), '') IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM "Booking" f
          WHERE f."tenantId" = ${$t} AND f."patientId" = p."id" AND f."scheduledFor" > ${N}
            AND f."status" NOT IN ('CANCELLED', 'NO_SHOW') AND ${reportBookingBaseSql("f", now)})
     ORDER BY l."at" ASC, p."id"
     LIMIT ${withRows ? REACTIVATE_MAX_ROWS : 1}`;
  const reactivateCount = reactRows.length > 0 ? Number(reactRows[0].total) : 0;
  const reactivate: ReportReactivateRow[] = withRows
    ? reactRows.map((r) => ({
        patientId: r.id!,
        patientShortName: shortNameFromParts(r.firstName, r.lastName),
        phone: r.phone!.trim(),
        lastVisitKey: r.lastVisitKey as DayKey,
      }))
    : [];

  return {
    newByMonth,
    newTotal: compareValues(newCurrent, newPrevious),
    active,
    reactivateCount,
    reactivate,
    byCoverage,
  };
}

/** La página y la ruta del Excel: su tx, su `statement_timeout` y su error (un bloque roto no tumba la página). */
export async function loadReportPatientsBlock(
  req: ReportPatientsRequest
): Promise<ReportBlockResult<ReportPatientsBlock> | null> {
  if (req.scope.operations.kind === "none") return null;
  return runReportBlockTx(req.tenantId, "patients", async (tx) => (await reportPatientsInTx(tx, req))!);
}
