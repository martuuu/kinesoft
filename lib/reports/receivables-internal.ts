import "server-only";
/**
 * BC1 · Reportes · bloque (d) «Por cobrar y obras sociales» (REP-Q3; diseño `wip-20/bc-design-rep.md` «Módulos de
 * consulta» 4). Server-only: UNA transacción (C-REP7) con `statement_timeout` de 5 s y TRES sentencias de datos (+ el
 * `SET LOCAL` = 4 = techo, `[REP-B1]` / `[REP+6]`):
 *   1. Copagos pendientes: los candidatos de los últimos 12 meses con lo que hace falta para la escalera del copago; el
 *      monto y el «se debe» salen en TS de `resolveBookingCopagoCents` (`lib/copago.ts`, fuente única, AUDIT §5.5) y
 *      `copagoOwedCents` (`lib/copago-owed.ts`, el criterio ÚNICO de «Por cobrar» de la agenda, /sala y Recepción,
 *      [CF2-ZF1]). No se reimplementa ninguno en SQL: si la escalera o el predicado cambian, el reporte cambia con ellos.
 *   2. Sesiones de obra social sin liquidar (`insurerPaidAt IS NULL`) por obra social × mes AR, × `fixedFeeCents`, más
 *      (BC3 · 4B, C-4B/P4) el copago que tomó la OS (`copagoInsurerCents`, `insurerPendingCents`). Lo que la OS ya
 *      pagó (confirmada, `insurerPaidAt` no nulo) no es pendiente: no entra acá (Caja lo cuenta con
 *      `insurerCollectedCentsSql`).
 *   3. (BC3 · Reportes+, C-REP+ (d)) Cargos por ausencia PENDING por antigüedad (`reportFeePendingSql`, fila
 *      `BookingFee.practitionerId`, sin archivados), los mismos 4 tramos y el mismo corte que los copagos.
 *
 * Es una FOTO de hoy (antigüedad contra el día AR de `now`), no del período elegido: «lo que te deben» no depende del mes
 * que estás mirando. El período solo decide el encabezado; los dos tramos se cortan a 12 meses (`REPORT_AGING_MAX_DAYS`,
 * diseño (d): deuda vieja que nadie va a cobrar inflaría el total).
 *
 * F2 («Lo paga la obra social», `lib/booking-insurer-defer-logic.ts`): escribe `Booking.copagoCents = 0`, el nivel 1 de la
 * escalera. Con eso `resolveBookingCopagoCents` da 0 y `copagoOwedCents` da 0: el turno SALE de copagos sin ninguna regla
 * nueva, y su sesión SIGUE en «obras sociales sin liquidar» hasta que `billing.manage` confirme el pago de la OS
 * (`insurerPaidAt`), que es exactamente lo que F2 promete («la parte de la OS sigue Pendiente»).
 *
 * Qué cuenta en cada tramo (y por qué):
 *   - Copagos: lo que `copagoOwedCents` diga > 0 (llegó o fue atendido, no cancelado ni ausente, `paymentStatus` sin
 *     PAID / AUTHORIZED / REFUNDED, copago − seña online > 0). Invitados incluidos (deben como cualquiera; escalera del
 *     particular). Los turnos de plan también, como en /sala: el criterio es uno solo.
 *   - Obras sociales: turno REALIZADO (`bookingOutcome` "done": COMPLETED o CONFIRMED que ya pasó, el mismo «realizado»
 *     de Reportes e Inicio) de un paciente cuya cobertura vigente (id mayor, como `resolvePatientBillingInTx` y Caja)
 *     apunta a una obra social del catálogo que no es «Particular». Inactivas sí (D-REP-2: dejar de trabajar con una OS
 *     no borra lo que te debe). Texto libre no: no tiene arancel ni se puede confirmar (Facturación la cuenta $0).
 *     Arancel 0 → la fila sale con `cents: null` («sin arancel cargado»), nunca «$ 0».
 *   - Archivados fuera (C-REP4), también los invitados no (no tienen ficha que archivar).
 *
 * Alcance (C-REP1, decisión 12): `receivables.tenant` = todo el consultorio (o el `?pro`), con montos solo si ve plata
 * (`amounts`; la Secretaria ve SOLO conteos: los centavos ni se calculan en la respuesta, `receivablesAmount`);
 * `receivables.own` = el Profesional, solo SUS turnos (`Booking.practitionerId`), con montos; `none` = nada (null).
 *
 * Seguridad: `tenantId` a mano en cada tabla (`Coverage` no tiene: se llega por el paciente ya validado) y los turnos por
 * `reportBookingBaseSql` (C-REP4). Sin HC ni `Booking.title/description/notes` (C-REP3): ni nombres de pacientes viajan.
 */
import { Prisma } from "@prisma/client";
import type { DbClient } from "@/lib/rls";
import { runReportBlockTx } from "@/lib/reports/report-tx-internal";
import { addDays, dayWindow } from "@/lib/availability/day";
import type { DayKey } from "@/lib/availability/types";
import { toARDateKey } from "@/lib/datetime-ar";
import { resolveBookingCopagoCents } from "@/lib/copago";
import { copagoOwedCents } from "@/lib/copago-owed";
import { agingBucketOf, feeAgingRows, insurerPendingCents, receivablesAmount } from "@/lib/reports/report-logic";
import { reportFeePendingSql, reportInsurerCopagoCentsSql } from "@/lib/reports/report-fees-sql";
import {
  reportArDayKeySql,
  reportBookingBaseSql,
  reportBookingOutcomeSql,
} from "@/lib/reports/report-sql";
import {
  REPORT_AGING_BUCKETS,
  REPORT_AGING_MAX_DAYS,
  type ReportAgingBucket,
  type ReportAgingRow,
  type ReportBlockResult,
  type ReportInsurerPendingRow,
  type ReportReceivablesBlock,
  type ReportScope,
} from "@/lib/reports/report-types";

export type ReportReceivablesRequest = {
  tenantId: string;
  scope: Pick<ReportScope, "receivables">;
  /** El reloj del request: la antigüedad se cuenta contra su día AR. */
  now: Date;
};

const ts = (d: Date) => Prisma.sql`(${d.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;

type CopagoSqlRow = {
  practitionerId: string;
  status: string;
  paymentStatus: string | null;
  arrivedAt: Date | null;
  copagoCents: number | null;
  onlineDepositCents: number | null;
  dayKey: string;
  servicePriceCents: number;
  practitionerPriceCents: number | null;
  hasCoverage: boolean;
  coverageOverride: number | null;
  insurerCopago: number | null;
  insurerIsParticular: boolean;
  particularCopago: number | null;
};

type InsurerSqlRow = {
  insurerId: string;
  insurerName: string;
  feeCents: number;
  monthKey: string;
  sessions: number;
  /** 4B (C-4B/P4): Σ del copago que tomó la OS (`copagoInsurerCents`) en esa OS × mes. */
  copagoInsurerCents: number | bigint;
};

type FeePendingSqlRow = { dayKey: string; n: number | string; cents: number | string | bigint };

/** Copagos pendientes: una fila por tramo (siempre los 4, en orden) con su cantidad y sus centavos. */
export function agingRowsOf(
  owed: ReadonlyArray<{ dayKey: DayKey; cents: number }>,
  todayKey: DayKey
): Record<ReportAgingBucket, { count: number; cents: number }> {
  const acc = Object.fromEntries(REPORT_AGING_BUCKETS.map((b) => [b, { count: 0, cents: 0 }])) as Record<
    ReportAgingBucket,
    { count: number; cents: number }
  >;
  for (const o of owed) {
    if (!(o.cents > 0)) continue;
    const bucket = agingBucketOf(o.dayKey, todayKey);
    if (!bucket) continue;
    acc[bucket].count += 1;
    acc[bucket].cents += o.cents;
  }
  return acc;
}

export async function reportReceivablesInTx(
  tx: DbClient,
  req: ReportReceivablesRequest
): Promise<ReportReceivablesBlock | null> {
  const { tenantId: $t, scope, now } = req;
  const rs = scope.receivables;
  if (rs.kind === "none") return null;
  const $pid = rs.practitionerId ?? null;
  const proSql = $pid == null ? Prisma.sql`true` : Prisma.sql`b."practitionerId" = ${$pid}`;
  const todayKey = toARDateKey(now) as DayKey;
  // [hace 12 meses, fin de hoy AR): `agingBucketOf` descarta lo futuro y lo de más de 365 días; el corte en SQL es el
  // mismo borde (día AR), así no se traen filas que después se tiran.
  const fromAt = dayWindow(addDays(todayKey, -REPORT_AGING_MAX_DAYS)).start;
  const toAt = dayWindow(todayKey).end;
  const from = ts(fromAt);
  const to = ts(toAt);

  // 1 · Copagos: candidatos (el predicado de `copagoOwedCents` acota en SQL; la decisión final la toma la función) +
  // los insumos de la escalera. «Particular» del consultorio = sub-consulta escalar (una vez por sentencia).
  const copagoRows = await tx.$queryRaw<CopagoSqlRow[]>`
    SELECT b."practitionerId", b."status"::text AS "status", b."paymentStatus"::text AS "paymentStatus", b."arrivedAt",
           b."copagoCents", b."onlineDepositCents",
           ${reportArDayKeySql("b")} AS "dayKey",
           s."priceCents" AS "servicePriceCents", ps."priceCents" AS "practitionerPriceCents",
           (cv."id" IS NOT NULL) AS "hasCoverage", cv."copagoCents" AS "coverageOverride",
           i."copagoCents" AS "insurerCopago", COALESCE(i."isParticular", false) AS "insurerIsParticular",
           (SELECT pi."copagoCents" FROM "Insurer" pi WHERE pi."tenantId" = ${$t} AND pi."isParticular"
             ORDER BY pi."id" LIMIT 1) AS "particularCopago"
      FROM "Booking" b
      JOIN "Service" s ON s."id" = b."serviceId" AND s."tenantId" = ${$t}
      LEFT JOIN "Patient" pt ON pt."id" = b."patientId" AND pt."tenantId" = ${$t}
      LEFT JOIN "PractitionerService" ps
        ON ps."tenantId" = ${$t} AND ps."practitionerId" = b."practitionerId" AND ps."serviceId" = b."serviceId"
      LEFT JOIN LATERAL (
        SELECT c."id", c."copagoCents", c."insurerId" FROM "Coverage" c
         WHERE c."patientId" = pt."id" ORDER BY c."id" DESC LIMIT 1
      ) cv ON true
      LEFT JOIN "Insurer" i ON i."id" = cv."insurerId" AND i."tenantId" = ${$t}
     WHERE b."tenantId" = ${$t}
       AND b."scheduledFor" >= ${from} AND b."scheduledFor" < ${to}
       AND b."status" NOT IN ('CANCELLED', 'NO_SHOW') AND (b."status" = 'COMPLETED' OR b."arrivedAt" IS NOT NULL)
       AND b."paymentStatus"::text NOT IN ('PAID', 'AUTHORIZED', 'REFUNDED')
       AND (b."patientId" IS NULL OR (pt."id" IS NOT NULL AND pt."archivedAt" IS NULL))
       AND ${proSql} AND ${reportBookingBaseSql("b", now)}`;

  const owed: { dayKey: DayKey; cents: number }[] = [];
  for (const r of copagoRows) {
    const copagoCents = resolveBookingCopagoCents({
      bookingOverride: r.copagoCents,
      coverageOverride: r.hasCoverage ? r.coverageOverride : null,
      hasCoverage: r.hasCoverage,
      insurerCopago: r.insurerCopago,
      particularCopago: r.particularCopago,
      servicePriceCents: r.servicePriceCents,
      practitionerPriceCents: r.practitionerPriceCents,
      insurerIsParticular: r.insurerIsParticular,
    });
    const cents = copagoOwedCents({
      paymentStatus: r.paymentStatus as never,
      copagoCents,
      onlineDepositCents: r.onlineDepositCents ?? 0,
      status: r.status as never,
      arrivedAt: r.arrivedAt as never,
    });
    if (cents > 0) owed.push({ dayKey: r.dayKey as DayKey, cents });
  }
  const aging = agingRowsOf(owed, todayKey);
  const copagos: ReportAgingRow[] = REPORT_AGING_BUCKETS.map((bucket) => ({
    bucket,
    count: aging[bucket].count,
    cents: receivablesAmount(rs, aging[bucket].cents),
  }));
  const copagosCount = copagos.reduce((s, r) => s + r.count, 0);
  const copagosCents = REPORT_AGING_BUCKETS.reduce((s, b) => s + aging[b].cents, 0);

  // 2 · Obras sociales sin liquidar, por OS × mes AR del turno.
  const insurerRows = await tx.$queryRaw<InsurerSqlRow[]>`
    SELECT i."id" AS "insurerId", i."name" AS "insurerName", i."fixedFeeCents" AS "feeCents",
           to_char(b."scheduledFor" - INTERVAL '3 hours', 'YYYY-MM') AS "monthKey", count(*)::int AS "sessions",
           COALESCE(sum(${reportInsurerCopagoCentsSql("b")}), 0)::bigint AS "copagoInsurerCents"
      FROM "Booking" b
      JOIN "Patient" pt ON pt."id" = b."patientId" AND pt."tenantId" = ${$t} AND pt."archivedAt" IS NULL
      CROSS JOIN LATERAL (
        SELECT c."insurerId" FROM "Coverage" c WHERE c."patientId" = pt."id" ORDER BY c."id" DESC LIMIT 1
      ) cv
      JOIN "Insurer" i ON i."id" = cv."insurerId" AND i."tenantId" = ${$t} AND NOT i."isParticular"
     WHERE b."tenantId" = ${$t} AND b."insurerPaidAt" IS NULL
       AND b."scheduledFor" >= ${from} AND b."scheduledFor" < ${to}
       AND ${reportBookingOutcomeSql("b", now)} = 'done'
       AND ${proSql} AND ${reportBookingBaseSql("b", now)}
     GROUP BY i."id", i."name", i."fixedFeeCents", 4`;

  let insurerSessions = 0;
  let insurerCents = 0;
  const insurer: ReportInsurerPendingRow[] = insurerRows
    .map((r) => {
      const sessions = Number(r.sessions);
      const fee = Number(r.feeCents);
      const copagoInsurer = Number(r.copagoInsurerCents ?? 0);
      // 4B: sesiones × arancel + el copago que tomó la OS; arancel 0 → «sin arancel cargado» (null), como antes.
      const raw = insurerPendingCents(sessions, fee, copagoInsurer);
      insurerSessions += sessions;
      if (raw != null) insurerCents += raw;
      return {
        insurerId: r.insurerId,
        insurerName: r.insurerName,
        monthKey: r.monthKey,
        sessions,
        cents: raw == null ? null : receivablesAmount(rs, raw),
        copagoInsurerCents: receivablesAmount(rs, copagoInsurer),
      };
    })
    .sort((a, b) => a.insurerName.localeCompare(b.insurerName, "es") || a.monthKey.localeCompare(b.monthKey));

  // 3 · BC3 · Reportes+ (C-REP+ (d)): cargos por ausencia PENDING por día AR de `createdAt` (la sentencia nueva, de 3 a 4),
  // con el mismo corte de 12 meses y la misma fila (`BookingFee.practitionerId`: lo suyo para el Profesional). Sin
  // montos (Secretaria) `feeAgingRows` deja los `cents` en null.
  const feeRows = await tx.$queryRaw<FeePendingSqlRow[]>(
    reportFeePendingSql({ tenantId: $t, practitionerId: $pid, from: fromAt, to: toAt })
  );
  const fees = feeAgingRows(feeRows, todayKey, rs);

  return {
    amounts: rs.amounts,
    copagos,
    copagosTotal: { count: copagosCount, cents: receivablesAmount(rs, copagosCents) },
    insurer,
    insurerTotal: { sessions: insurerSessions, cents: receivablesAmount(rs, insurerCents) },
    fees,
  };
}

/** La página y la ruta del Excel: su tx, su `statement_timeout` y su error (un bloque roto no tumba la página). */
export async function loadReportReceivablesBlock(
  req: ReportReceivablesRequest
): Promise<ReportBlockResult<ReportReceivablesBlock> | null> {
  if (req.scope.receivables.kind === "none") return null;
  return runReportBlockTx(req.tenantId, "receivables", async (tx) => (await reportReceivablesInTx(tx, req))!);
}
