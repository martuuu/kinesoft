import "server-only";
/**
 * DEC (13-nov) · decisión 5 de Martin: «la plata de pacientes archivados SALE de Reportes». Enmienda de C-REP2: Σ bloque
 * (a) = `collectedGroupsInTx` / `revenueAmountsInTx` RESTRINGIDOS a pacientes no archivados. Server-only.
 *
 * Qué es: la MISMA sentencia que `collectedLedgerInTx` (`lib/caja-internal.ts`: las 4 fuentes de la caja, la regla de
 * reparto vigente al cobrar, el reparto del pago del plan y su «por realizar»), con UN predicado más en cada rama que
 * toca a un paciente: `reportActivePatientSql` (no está archivado; «Import deshecho» también archiva). Un cobro SIN
 * paciente (el invitado de la recepción, `Booking.patientId` null) sigue contando: no hay ficha que archivar.
 *
 *   - `Payment` legado y cobro a mano: el paciente del turno (`b."patientId"`, puede ser null).
 *   - `OnlineCharge` (seña, link, pago del plan) y «por realizar»: `c."patientId"` (NOT NULL).
 *   - Arancel de OS: el paciente del turno (la rama ya exige `patientId IS NOT NULL`).
 *   - Asignaciones realizadas del plan (reparto P5-e): `a."patientId"` (el del plan, NOT NULL).
 *   - Cargo por ausencia a mano (BC3): `fm."patientId"` (el del cargo).
 *   - Seña del plan a mano (CF6b, C-PSM10): `dm."patientId"` (el de la seña, NOT NULL).
 *
 * Por qué una copia y no un parámetro de `collectedLedgerInTx`: Caja e Inicio son de otras sesiones y SIGUEN contando
 * archivados (la plata entró a la caja: el arqueo tiene que cerrar). Hasta que el cierre del Bloque C decida si eso se
 * unifica (hallazgo DEC-REP-1 en `wip-20/dec-hallazgos.md`), la versión restringida vive acá. El costo de la copia es la
 * deriva: si Caja cambia un predicado y esto no, Reportes y Caja dejan de coincidir aun sin archivados. Dos cinturones:
 *   - `[DEC-REP1]` (`tests/integration/rep-dec-archived.test.ts`): sin archivados, esta sentencia = la de Caja, grupos y
 *     plan, consultorio y por profesional, en un fixture con TODAS las ramas.
 *   - `[DEC-REP-G1]` (`tests/unit/rep-dec-ledger-guard.test.ts`): una huella del cuerpo de `collectedLedgerInTx`; si
 *     alguien lo cambia, el guard se pone rojo y avisa que hay que copiar el cambio acá (y actualizar la huella).
 * Los fragmentos compartidos con Caja e Ingresos (`lib/caja-collected-sql.ts`) se interpolan, no se copian: un cambio
 * ahí llega solo.
 *
 * Fuera de los predicados nuevos, el texto es el de Caja (comentarios de cada rama en `lib/caja-internal.ts`). El costo
 * en sentencias es el mismo (una): el bloque (a) sigue en 4 (C-REP7, `[REP-B1]`). El `NOT EXISTS` es por la PK de
 * `Patient` (una búsqueda por fila de la CTE).
 */
import { Prisma } from "@prisma/client";
import type { DbClient } from "@/lib/rls";
import { displayMemberName } from "@/lib/display-name";
import type { CajaRange, CollectedLedger } from "@/lib/caja-internal";
import {
  CAJA_CLINIC_ROW_ID,
  CAJA_CLINIC_ROW_NAME,
  type CollectedGroup,
  type CollectedMethod,
  type PlanLedger,
} from "@/lib/caja-types";
import type { RevenueSource } from "@/lib/revenue-share-types";
import {
  manualFeeCollectedItemsSql,
  manualPlanDepositCollectedItemsSql,
  insurerCollectedCentsSql,
  manualCollectedNetCentsSql,
  manualCollectedWhereSql,
  onlineChargeRowSql,
  planChargeAccountRowSql,
} from "@/lib/caja-collected-sql";

/**
 * La plata de `patientCol` cuenta en Reportes: no hay paciente (null) o no está archivado. `patientCol` es una columna
 * de la sentencia (`b."patientId"`, `c."patientId"`, `a."patientId"`), nunca un valor del usuario. El tenant va a mano
 * (en prod la conexión es BYPASSRLS). Alias `rep_arch` raro a propósito: no choca con los de la sentencia.
 */
export function reportActivePatientSql(patientCol: Prisma.Sql, tenantId: string): Prisma.Sql {
  return Prisma.sql`NOT EXISTS (SELECT 1 FROM "Patient" rep_arch
     WHERE rep_arch."id" = ${patientCol} AND rep_arch."tenantId" = ${tenantId} AND rep_arch."archivedAt" IS NOT NULL)`;
}

type LedgerRow = {
  kind: "cash" | "plan" | "pending";
  practitionerId: string;
  practitionerFullName: string | null;
  source: RevenueSource;
  method: string | null;
  dayKey: string | null;
  amountCents: bigint | number;
  startCents: bigint | number | null;
  count: number;
  ruleId: string | null;
  receiverPractitionerId: string | null;
  receiverFullName: string | null;
  shareBps: number | null;
  appliesManual: boolean | null;
  appliesOnline: boolean | null;
  appliesInsurer: boolean | null;
  isPlan: boolean;
  accountRowId: string | null;
  accountFullName: string | null;
};

const rowName = (id: string, fullName: string | null) => (id === CAJA_CLINIC_ROW_ID ? CAJA_CLINIC_ROW_NAME : displayMemberName(fullName));

/**
 * `collectedLedgerInTx` sin la plata de pacientes archivados (ver cabecera). Misma firma, mismo resultado cuando no
 * hay archivados (`[DEC-REP1]`). UNA sentencia.
 */
export async function reportCollectedLedgerInTx(
  tx: DbClient,
  tenantId: string,
  range: CajaRange,
  opts: { includeInsurer: boolean; practitionerId?: string | null },
): Promise<CollectedLedger> {
  const $t = tenantId;
  const $me = opts.practitionerId ?? null;
  const $ins = opts.includeInsurer;
  const S = Prisma.sql`(${range.start.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
  const E = Prisma.sql`(${range.end.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
  const active = (col: string) => reportActivePatientSql(Prisma.raw(col), $t);
  const planReal = Prisma.sql`(
      SELECT bk."pid", ${planChargeAccountRowSql("c", "ma")} AS "acct", GREATEST(a."createdAt", bk."sf") AS "at",
             a."cents"::bigint AS "cents", c."approvedAt" AS "approvedAt"
        FROM "OnlineChargeAllocation" a
        JOIN "OnlineCharge" c ON c."id" = a."chargeId" AND c."tenantId" = ${$t} AND c."status" = 'PAID'
        JOIN "MpAccount" ma ON ma."id" = c."mpAccountId" AND ma."tenantId" = ${$t}
        JOIN "Booking" d ON d."id" = a."bookingId" AND d."tenantId" = ${$t}
        LEFT JOIN LATERAL (
          SELECT r."practitionerId", r."scheduledFor" FROM "Booking" r
           WHERE d."status" IN ('CANCELLED', 'NO_SHOW') AND d."paymentStatus" = 'PAID' AND d."sessionId" IS NOT NULL
             AND r."tenantId" = ${$t} AND r."sessionId" = d."sessionId" AND r."status" = 'COMPLETED'
           ORDER BY r."scheduledFor", r."id" LIMIT 1) rp ON true
        CROSS JOIN LATERAL (
          SELECT CASE WHEN d."status" = 'COMPLETED' THEN d."practitionerId" ELSE rp."practitionerId" END AS "pid",
                 CASE WHEN d."status" = 'COMPLETED' THEN d."scheduledFor" ELSE rp."scheduledFor" END AS "sf") bk
       WHERE a."tenantId" = ${$t} AND a."reversedAt" IS NULL AND a."createdAt" < ${E} AND bk."pid" IS NOT NULL
         AND GREATEST(a."createdAt", bk."sf") < ${E}
         AND ${active(`a."patientId"`)}
    )`;
  const rows = await tx.$queryRaw<LedgerRow[]>`
    WITH items AS (
      SELECT b."practitionerId" AS "pid", 'online'::text AS "source", 'MERCADO_PAGO'::text AS "method",
             p."createdAt" AS "at", p."amountCents"::bigint AS "cents", 'cash'::text AS "kind", false AS "isPlan",
             NULL::text AS "acct"
        FROM "Payment" p JOIN "Booking" b ON b."id" = p."bookingId"
       WHERE b."tenantId" = ${$t} AND p."status" = 'PAID' AND p."createdAt" >= ${S} AND p."createdAt" < ${E}
         AND ${active(`b."patientId"`)}
      UNION ALL
      SELECT ${onlineChargeRowSql("c", "ma")}, 'online', 'MERCADO_PAGO', c."approvedAt", c."amountCents"::bigint,
             'cash', (c."programId" IS NOT NULL), NULL
        FROM "OnlineCharge" c
        JOIN "MpAccount" ma ON ma."id" = c."mpAccountId" AND ma."tenantId" = c."tenantId"
       WHERE c."tenantId" = ${$t} AND c."status" = 'PAID' AND c."approvedAt" >= ${S} AND c."approvedAt" < ${E}
         AND ${active(`c."patientId"`)}
      UNION ALL
      SELECT b."practitionerId", 'manual', COALESCE(b."copagoPaymentMethod"::text, 'UNKNOWN'), b."copagoPaidAt",
             ${manualCollectedNetCentsSql("b")}::bigint, 'cash', false, NULL
        FROM "Booking" b
       WHERE b."tenantId" = ${$t} AND b."copagoPaidAt" >= ${S} AND b."copagoPaidAt" < ${E} AND ${manualCollectedWhereSql("b")}
         AND ${active(`b."patientId"`)}
      UNION ALL
      SELECT fm."pid", 'manual', fm."method", fm."at", fm."cents", 'cash', false, NULL
        FROM ${manualFeeCollectedItemsSql($t, S, E)} fm
       WHERE fm."cents" > 0
         AND ${active(`fm."patientId"`)}
      UNION ALL
      SELECT dm."pid", 'manual', dm."method", dm."at", dm."cents", 'cash', false, NULL
        FROM ${manualPlanDepositCollectedItemsSql($t, S, E)} dm
       WHERE dm."cents" > 0
         AND ${active(`dm."patientId"`)}
      UNION ALL
      SELECT b."practitionerId", 'insurer', NULL::text, b."insurerPaidAt", ${insurerCollectedCentsSql("b", $t)}::bigint, 'cash', false, NULL
        FROM "Booking" b
       WHERE ${$ins}::boolean AND b."tenantId" = ${$t} AND b."patientId" IS NOT NULL
         AND b."insurerPaidAt" >= ${S} AND b."insurerPaidAt" < ${E}
         AND ${active(`b."patientId"`)}
      UNION ALL
      SELECT pr."pid", 'online', NULL::text, pr."at", pr."cents", 'plan', false, pr."acct"
        FROM ${planReal} pr
       WHERE pr."at" >= ${S}
    ),
    pending AS (
      SELECT x."acct", sum(x."inS")::bigint AS "inS", sum(x."inE")::bigint AS "inE"
        FROM (
          SELECT ${planChargeAccountRowSql("c", "ma")} AS "acct",
                 CASE WHEN c."approvedAt" < ${S} THEN c."amountCents" ELSE 0 END::bigint AS "inS",
                 c."amountCents"::bigint AS "inE"
            FROM "OnlineCharge" c
            JOIN "MpAccount" ma ON ma."id" = c."mpAccountId" AND ma."tenantId" = c."tenantId"
           WHERE c."tenantId" = ${$t} AND c."programId" IS NOT NULL AND c."status" = 'PAID' AND c."approvedAt" < ${E}
             AND ${active(`c."patientId"`)}
          UNION ALL
          SELECT pr."acct", -(CASE WHEN pr."approvedAt" < ${S} AND pr."at" < ${S} THEN pr."cents" ELSE 0 END),
                 -(CASE WHEN pr."approvedAt" < ${E} THEN pr."cents" ELSE 0 END)
            FROM ${planReal} pr
        ) x
       WHERE (${$me}::text IS NULL OR x."acct" = ${$me})
       GROUP BY x."acct"
    )
    SELECT x."kind", x."pid" AS "practitionerId", u."fullName" AS "practitionerFullName", x."source", x."method",
           to_char((x."at" - INTERVAL '3 hours')::date, 'YYYY-MM-DD') AS "dayKey",
           sum(x."cents")::bigint AS "amountCents", NULL::bigint AS "startCents", count(*)::int AS "count",
           r."id" AS "ruleId", r."receiverPractitionerId", ru."fullName" AS "receiverFullName",
           r."shareBps", r."appliesManual", r."appliesOnline", r."appliesInsurer",
           x."isPlan", x."acct" AS "accountRowId", au."fullName" AS "accountFullName"
      FROM items x
      LEFT JOIN LATERAL (
        SELECT s."id", s."receiverPractitionerId", s."shareBps", s."appliesManual", s."appliesOnline", s."appliesInsurer"
          FROM "PractitionerRevenueShare" s
         WHERE NOT x."isPlan" AND s."tenantId" = ${$t} AND s."giverPractitionerId" = x."pid"
           AND s."effectiveFrom" <= x."at" AND (s."effectiveTo" IS NULL OR x."at" < s."effectiveTo")
         ORDER BY s."effectiveFrom" DESC LIMIT 1) r ON true
      LEFT JOIN "Practitioner" pr ON pr."id" = x."pid"
      LEFT JOIN "UserProfile" u ON u."id" = pr."userId"
      LEFT JOIN "Practitioner" rp ON rp."id" = r."receiverPractitionerId"
      LEFT JOIN "UserProfile" ru ON ru."id" = rp."userId"
      LEFT JOIN "Practitioner" ap ON ap."id" = x."acct"
      LEFT JOIN "UserProfile" au ON au."id" = ap."userId"
     WHERE x."cents" > 0
       AND (${$me}::text IS NULL OR x."pid" = ${$me}
            OR (x."kind" = 'plan' AND x."acct" = ${$me})
            OR (r."receiverPractitionerId" = ${$me}
                AND CASE x."source" WHEN 'manual' THEN r."appliesManual" WHEN 'online' THEN r."appliesOnline" ELSE r."appliesInsurer" END))
     GROUP BY x."kind", x."pid", u."fullName", x."source", x."method", (x."at" - INTERVAL '3 hours')::date,
              r."id", r."receiverPractitionerId", ru."fullName", r."shareBps", r."appliesManual", r."appliesOnline", r."appliesInsurer",
              x."isPlan", x."acct", au."fullName"
    UNION ALL
    SELECT 'pending', p."acct", u."fullName", 'online', NULL, NULL, p."inE", p."inS", 0,
           NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, p."acct", u."fullName"
      FROM pending p
      LEFT JOIN "Practitioner" pr ON pr."id" = p."acct"
      LEFT JOIN "UserProfile" u ON u."id" = pr."userId"
     WHERE p."inS" <> 0 OR p."inE" <> 0
     ORDER BY 6, 2, 4, 5, 10`;
  const groups: CollectedGroup[] = [];
  const realized: PlanLedger["realized"] = [];
  const pending: PlanLedger["pending"] = [];
  for (const r of rows) {
    if (r.kind === "pending") {
      pending.push({
        accountRowId: r.practitionerId,
        accountRowName: rowName(r.practitionerId, r.practitionerFullName),
        startCents: Number(r.startCents ?? 0),
        endCents: Number(r.amountCents),
      });
    } else if (r.kind === "plan") {
      const acct = r.accountRowId ?? r.practitionerId;
      realized.push({
        practitionerId: r.practitionerId,
        practitionerName: displayMemberName(r.practitionerFullName),
        accountRowId: acct,
        accountRowName: rowName(acct, r.accountFullName),
        dayKey: r.dayKey as string,
        amountCents: Number(r.amountCents),
        count: r.count,
        ruleId: r.ruleId,
        receiverPractitionerId: r.receiverPractitionerId,
        receiverName: r.receiverPractitionerId ? displayMemberName(r.receiverFullName) : null,
        shareBps: r.shareBps,
        appliesOnline: r.appliesOnline,
      });
    } else {
      groups.push({
        practitionerId: r.practitionerId,
        practitionerName: rowName(r.practitionerId, r.practitionerFullName),
        source: r.source,
        method: r.method as CollectedMethod | null,
        dayKey: r.dayKey as string,
        amountCents: Number(r.amountCents),
        count: r.count,
        ruleId: r.ruleId,
        receiverPractitionerId: r.receiverPractitionerId,
        receiverName: r.receiverPractitionerId ? displayMemberName(r.receiverFullName) : null,
        shareBps: r.shareBps,
        appliesManual: r.appliesManual,
        appliesOnline: r.appliesOnline,
        appliesInsurer: r.appliesInsurer,
        ...(r.isPlan ? { planPayment: true as const } : {}),
      });
    }
  }
  return { groups, plan: { realized, pending } };
}

/** Los grupos de caja de `reportCollectedLedgerInTx` (la misma sentencia), para el período anterior. */
export async function reportCollectedGroupsInTx(
  tx: DbClient,
  tenantId: string,
  range: CajaRange,
  opts: { includeInsurer: boolean; practitionerId?: string | null },
): Promise<CollectedGroup[]> {
  return (await reportCollectedLedgerInTx(tx, tenantId, range, opts)).groups;
}
