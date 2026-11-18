import "server-only";
/**
 * Caja por profesional (CF2 · P.2, plan §29: D-CF2-16..19) · la SQL y el loader de `/caja`. Server-only.
 *
 * La lógica (scope, período, liquidación con reparto, medios, proyección) es pura y vive en `lib/caja-logic.ts`; acá
 * solo la transacción y LAS DOS sentencias:
 *   1. `collectedGroupsInTx`: lo cobrado en `[start, end)` agrupado por (profesional, fuente, medio, día AR, regla de
 *      reparto vigente AL COBRAR). La reusa la tarjeta «Cobrado hoy» del Inicio (`lib/dashboard.ts`, scope `desk`).
 *   2. `revenueSharesForPeriodInTx`: las reglas que tocan el período («Reparto vigente»).
 *
 * PARIDAD con Ingresos: los predicados de cada fuente son LITERALMENTE los de `revenueAmountsInTx` (`lib/dashboard.ts`,
 * que no se toca): MP legado por `Payment.createdAt`; `OnlineCharge` PAID por `approvedAt` al profesional de la CARGA
 * (inmutable); copago manual PAID por `copagoPaidAt` NETO de las señas vistas al cobrar (el LATERAL `d`, C-TP10 +
 * enmienda TP-ZF1 M1; CF5 M26: por el turno y el efecto EFECTIVOS del cobro, `lib/online-charge-effective-sql.ts`, y
 * «visto al cobrar» = `COALESCE(imputedAt, settledAt) <= copagoPaidAt`: un cobro imputado a este turno antes del cobro
 * a mano se resta como una seña; antes contaba en el turno de origen y el manual sumaba el copago entero → la plata dos
 * veces), sin el turno con `Payment` legado ni el pagado total online por el webhook; OS por
 * `insurerPaidAt` × el arancel de la cobertura vigente del paciente (la de id mayor) resuelto AL LEER (D-CF2-19).
 * BC3 (C-4B): la OS cuenta lo que pagó (`insurerPaidCents`) si está y si no el arancel, con `insurerCollectedCentsSql`;
 * y (C-AUS5) el cargo por ausencia cobrado a mano es una rama `manual` más (`manualFeeCollectedItemsSql`, fila = el
 * profesional del cargo, por `paidAt`, neta de la seña aplicada, con la regla de reparto `appliesManual`). Los dos
 * fragmentos viven en `lib/caja-collected-sql.ts` y los interpolan Ingresos y Reportes: no se copian.
 * CF6b (M38, C-PSM10): la seña del plan cobrada a mano es otra rama `manual` (`manualPlanDepositCollectedItemsSql`, fila
 * = el responsable al crearla, por `paidAt`, con la regla `appliesManual`). Sus asignaciones no forman grupo ni entran
 * al reparto `plan` (P5): solo restan del cobro a mano del turno lo que cubrieron (`manualCollectedNetCentsSql`).
 * Σ grupos = lo que muestra el widget de Ingresos, tenant y por profesional (`tests/integration/cf2-caja.test.ts`
 * `[CF2-PS2-2]`). Si se cambia un predicado acá, se cambia allá (y al revés).
 *
 * Fechas: las columnas son `timestamp(3)` sin zona en UTC. Los bordes viajan como ISO y se pasan a la hora de pared
 * UTC (`::timestamptz AT TIME ZONE 'UTC'`, molde de `revenueAmountsInTx`): un `Date` crudo dependería del TimeZone de
 * la sesión. El día AR del cobro es `("at" - INTERVAL '3 hours')::date` (−3 fijo, convención de
 * `lib/agenda-occupancy-internal.ts`): un cobro de las 23:30 AR es de ESE día aunque en UTC ya sea el siguiente.
 *
 * Reparto: `LEFT JOIN LATERAL` a la regla del profesional al que se atribuye el cobro con `effectiveFrom ≤ at <
 * COALESCE(effectiveTo, ∞)` (D-CF2-18: vigencia por INSTANTE). Un cambio de regla a las 13:00 deja lo de antes con la
 * vieja y lo de 13:00:00.000 en adelante con la nueva; nunca reescribe lo ya cobrado.
 *
 * Seguridad: `"tenantId" = $t` a mano en CADA rama y en la regla (en prod la conexión es BYPASSRLS: es la única
 * barrera). Scope `own`: la SQL trae lo del actor y, de quien le destina, SOLO los grupos cuya regla lo tiene como
 * receptor sobre esa fuente (lo necesario para calcular lo que recibe); `buildCajaPageData` → `projectCajaForScope`
 * deja únicamente la fila del actor, así que el bruto ajeno nunca sale del server.
 */
import { Prisma } from "@prisma/client";
import { runWithRls, type DbClient } from "@/lib/rls";
import type { Actor } from "@/lib/session";
import type { Capability } from "@/lib/capabilities";
import { listPractitioners } from "@/lib/bookings";
import { displayMemberName, displayUserName } from "@/lib/display-name";
import { toARDateKey } from "@/lib/datetime-ar";
import { buildCajaPageData, cajaPeriodFor, cajaScopeFor, cajaSourcesFor, parseCajaSearchParams } from "@/lib/caja-logic";
import {
  CAJA_CLINIC_ROW_ID,
  CAJA_CLINIC_ROW_NAME,
  type CajaPageData,
  type CajaRosterEntry,
  type CollectedGroup,
  type CollectedMethod,
  type PlanLedger,
} from "@/lib/caja-types";
import type { RevenueShareRuleView, RevenueSource } from "@/lib/revenue-share-types";
import {
  manualFeeCollectedItemsSql,
  manualPlanDepositCollectedItemsSql,
  insurerCollectedCentsSql,
  manualCollectedNetCentsSql,
  manualCollectedWhereSql,
  onlineChargeRowSql,
  planChargeAccountRowSql,
} from "@/lib/caja-collected-sql";

/** `[start, end)` en instantes reales (de `cajaPeriodFor` o `dayWindow`). */
export type CajaRange = { start: Date; end: Date };
/** Los `searchParams` de la página (o un `URLSearchParams`): lo que acepta `parseCajaSearchParams`. */
export type CajaSearchParamsInput = Parameters<typeof parseCajaSearchParams>[0];

type LedgerRow = {
  /** `cash` = un grupo de caja · `plan` = fuente `plan` del reparto · `pending` = «por realizar» de una cuenta. */
  kind: "cash" | "plan" | "pending";
  practitionerId: string;
  practitionerFullName: string | null;
  source: RevenueSource;
  method: string | null;
  dayKey: string | null;
  amountCents: bigint | number;
  /** Solo `pending`: el stock al INICIO del período (`amountCents` es el del cierre). */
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
  /** `plan`: fila de la cuenta que cobró (responsable o `CAJA_CLINIC_ROW_ID`). */
  accountRowId: string | null;
  accountFullName: string | null;
};

/** Lo que trae la sentencia de la caja: los grupos de plata y, aparte, el reparto del pago del plan. */
export type CollectedLedger = { groups: CollectedGroup[]; plan: PlanLedger };

const rowName = (id: string, fullName: string | null) => (id === CAJA_CLINIC_ROW_ID ? CAJA_CLINIC_ROW_NAME : displayMemberName(fullName));

/**
 * Lo cobrado en `range`, agrupado (ver cabecera). UNA sentencia: CTE `UNION ALL` de las 4 fuentes → regla vigente por
 * LATERAL → nombres → `GROUP BY`.
 *
 *   - `includeInsurer: false` (Secretaria, D-CF2-16): la rama de OS ni se evalúa (`false AND …`): el arancel no se lee.
 *   - `practitionerId` (scope `own`): lo cobrado por él + lo que otro le destina (regla con él de receptor que APLICA
 *     a esa fuente). `null`/ausente = todo el consultorio.
 *   - Montos en 0 no forman grupo (un copago de $0 marcado cobrado o una OS «Particular»: no hay plata que contar y
 *     inflaban la cantidad de cobros); no cambian ninguna suma, así que la paridad sigue.
 *   - `sum(...)::bigint`: un grupo es de UN día, pero un `int` se desborda en $21,4 M; se convierte a `number` acá.
 *
 * [PP-PLANPAY-b] (C-PP-M5 + P5 del diseño PLANPAY §10.5), en la MISMA sentencia (+0: `[CF2-PS2-10]` y el presupuesto
 * del Inicio no se mueven):
 *   - Caja: el pago del plan cuenta UNA vez, a `approvedAt`, en la fila de la cuenta que lo recibió
 *     (`onlineChargeRowSql`: responsable, o «Consultorio» con la cuenta del consultorio, P5-a), marcado `isPlan` y SIN
 *     regla de reparto (`noShare`). Las asignaciones NO son plata nueva: no forman grupo de caja; solo restan del cobro
 *     a mano lo que ya cubrieron (`manualCollectedNetCentsSql`, helper único con Ingresos).
 *   - Reparto, fuente `plan` (`kind = 'plan'`): asignaciones vivas de pagos del plan PAID a turnos REALIZADOS, de quien
 *     atendió (`Booking.practitionerId` actual), en `GREATEST(asignación, turno)` (P5-c), con SU regla (P5-e, bandera
 *     `appliesOnline`). Un turno muerto PAGADO entero por el plan (H-MIG2-5) cuenta cuando se completa el reemplazo de
 *     su misma `sessionId`, con el profesional y la fecha del reemplazo; uno muerto cubierto en parte no (su asignación
 *     se libera al crédito en la próxima aplicación, §5.3) y queda «por realizar».
 *   - «Por realizar» (`kind = 'pending'`): stock por cuenta al inicio y al cierre (ver `PlanPendingRow`).
 *   - Scope `own`: además de lo suyo, las asignaciones realizadas que COBRÓ su cuenta (las tiene que transferir) y su
 *     «por realizar»; las de quien le destina, solo si la regla lo tiene de receptor sobre `online`.
 */
export async function collectedLedgerInTx(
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
  // Asignaciones vivas de pagos del plan PAID ya realizadas antes del cierre del período (subconsulta, no CTE: la
  // sentencia sigue empezando por `WITH items AS`, que es como la reconocen los presupuestos de CF2). «Realizada» = el
  // turno está COMPLETED, o es un muerto PAID por el plan cuyo reemplazo de la misma sesión se completó (H-MIG2-5).
  // `a."createdAt" < E` usa `OnlineChargeAllocation_tenantId_createdAt_idx` (el instante es ≥ createdAt). Va dos
  // veces (caja del período y «por realizar»); en un consultorio son decenas o cientos de filas.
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
    )`;
  const rows = await tx.$queryRaw<LedgerRow[]>`
    WITH items AS (
      SELECT b."practitionerId" AS "pid", 'online'::text AS "source", 'MERCADO_PAGO'::text AS "method",
             p."createdAt" AS "at", p."amountCents"::bigint AS "cents", 'cash'::text AS "kind", false AS "isPlan",
             NULL::text AS "acct"
        FROM "Payment" p JOIN "Booking" b ON b."id" = p."bookingId"
       WHERE b."tenantId" = ${$t} AND p."status" = 'PAID' AND p."createdAt" >= ${S} AND p."createdAt" < ${E}
      UNION ALL
      SELECT ${onlineChargeRowSql("c", "ma")}, 'online', 'MERCADO_PAGO', c."approvedAt", c."amountCents"::bigint,
             'cash', (c."programId" IS NOT NULL), NULL
        FROM "OnlineCharge" c
        JOIN "MpAccount" ma ON ma."id" = c."mpAccountId" AND ma."tenantId" = c."tenantId"
       WHERE c."tenantId" = ${$t} AND c."status" = 'PAID' AND c."approvedAt" >= ${S} AND c."approvedAt" < ${E}
      UNION ALL
      SELECT b."practitionerId", 'manual', COALESCE(b."copagoPaymentMethod"::text, 'UNKNOWN'), b."copagoPaidAt",
             ${manualCollectedNetCentsSql("b")}::bigint, 'cash', false, NULL
        FROM "Booking" b
       WHERE b."tenantId" = ${$t} AND b."copagoPaidAt" >= ${S} AND b."copagoPaidAt" < ${E} AND ${manualCollectedWhereSql("b")}
      UNION ALL
      SELECT fm."pid", 'manual', fm."method", fm."at", fm."cents", 'cash', false, NULL
        FROM ${manualFeeCollectedItemsSql($t, S, E)} fm
       WHERE fm."cents" > 0
      UNION ALL
      SELECT dm."pid", 'manual', dm."method", dm."at", dm."cents", 'cash', false, NULL
        FROM ${manualPlanDepositCollectedItemsSql($t, S, E)} dm
       WHERE dm."cents" > 0
      UNION ALL
      SELECT b."practitionerId", 'insurer', NULL::text, b."insurerPaidAt", ${insurerCollectedCentsSql("b", $t)}::bigint, 'cash', false, NULL
        FROM "Booking" b
       WHERE ${$ins}::boolean AND b."tenantId" = ${$t} AND b."patientId" IS NOT NULL
         AND b."insurerPaidAt" >= ${S} AND b."insurerPaidAt" < ${E}
      UNION ALL
      SELECT pr."pid", 'online', NULL::text, pr."at", pr."cents", 'plan', false, pr."acct"
        FROM ${planReal} pr
       WHERE pr."at" >= ${S}
    ),
    pending AS (
      -- Stock «por realizar» por cuenta: pagado antes del borde − realizado antes del borde (de esos mismos pagos).
      SELECT x."acct", sum(x."inS")::bigint AS "inS", sum(x."inE")::bigint AS "inE"
        FROM (
          SELECT ${planChargeAccountRowSql("c", "ma")} AS "acct",
                 CASE WHEN c."approvedAt" < ${S} THEN c."amountCents" ELSE 0 END::bigint AS "inS",
                 c."amountCents"::bigint AS "inE"
            FROM "OnlineCharge" c
            JOIN "MpAccount" ma ON ma."id" = c."mpAccountId" AND ma."tenantId" = c."tenantId"
           WHERE c."tenantId" = ${$t} AND c."programId" IS NOT NULL AND c."status" = 'PAID' AND c."approvedAt" < ${E}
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
      -- P5: un pago del plan (isPlan) no trae regla: su reparto es por asignación realizada (kind = 'plan').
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
        // Ausente si no es un pago del plan: los `toEqual` de CF2 (grupos sin plan) no cambian.
        ...(r.isPlan ? { planPayment: true as const } : {}),
      });
    }
  }
  return { groups, plan: { realized, pending } };
}

/** Los grupos de caja de `collectedLedgerInTx` (la misma sentencia), para quien no necesita el reparto del plan. */
export async function collectedGroupsInTx(
  tx: DbClient,
  tenantId: string,
  range: CajaRange,
  opts: { includeInsurer: boolean; practitionerId?: string | null },
): Promise<CollectedGroup[]> {
  return (await collectedLedgerInTx(tx, tenantId, range, opts)).groups;
}

type RuleRow = {
  id: string;
  giverPractitionerId: string;
  giverFullName: string | null;
  receiverPractitionerId: string;
  receiverFullName: string | null;
  shareBps: number;
  appliesManual: boolean;
  appliesOnline: boolean;
  appliesInsurer: boolean;
  effectiveFrom: Date;
  effectiveTo: Date | null;
  createdById: string | null;
  createdByFullName: string | null;
  createdByExists: boolean;
  closedById: string | null;
  closedByFullName: string | null;
  closedByExists: boolean;
};

/**
 * «Reparto vigente»: las reglas que rigieron en algún instante de `range` (`effectiveFrom < end` y `effectiveTo`
 * nulo o `> start`), de la más nueva a la más vieja. UNA sentencia con los nombres resueltos. «Creada/cerrada por»
 * se resuelve por la membresía DEL consultorio (CF2-ZF3, ZA-5; mismo criterio que `listRevenueSharesInTx`): quien ya
 * no es miembro (se fue, o el superadmin que cerró una al deshabilitar a alguien) queda `null`; antes el JOIN directo
 * a `UserProfile` mostraba su nombre aunque fuera de otro consultorio. `(userId, tenantId)` es único: no duplica filas.
 * Con `practitionerId`
 * (scope `own`), solo las que lo tienen de un lado o del otro (`projectRulesForScope` lo vuelve a filtrar).
 */
export async function revenueSharesForPeriodInTx(
  tx: DbClient,
  tenantId: string,
  range: CajaRange,
  opts: { practitionerId?: string | null } = {},
): Promise<RevenueShareRuleView[]> {
  const $t = tenantId;
  const $me = opts.practitionerId ?? null;
  const rows = await tx.$queryRaw<RuleRow[]>`
    SELECT s."id", s."giverPractitionerId", gu."fullName" AS "giverFullName",
           s."receiverPractitionerId", ru."fullName" AS "receiverFullName",
           s."shareBps", s."appliesManual", s."appliesOnline", s."appliesInsurer", s."effectiveFrom", s."effectiveTo",
           s."createdById", cu."fullName" AS "createdByFullName", (cu."id" IS NOT NULL) AS "createdByExists",
           s."closedById", ku."fullName" AS "closedByFullName", (ku."id" IS NOT NULL) AS "closedByExists"
      FROM "PractitionerRevenueShare" s
      LEFT JOIN "Practitioner" gp ON gp."id" = s."giverPractitionerId"
      LEFT JOIN "UserProfile" gu ON gu."id" = gp."userId"
      LEFT JOIN "Practitioner" rp ON rp."id" = s."receiverPractitionerId"
      LEFT JOIN "UserProfile" ru ON ru."id" = rp."userId"
      LEFT JOIN "Membership" cm ON cm."tenantId" = s."tenantId" AND cm."userId" = s."createdById"
      LEFT JOIN "UserProfile" cu ON cu."id" = cm."userId"
      LEFT JOIN "Membership" km ON km."tenantId" = s."tenantId" AND km."userId" = s."closedById"
      LEFT JOIN "UserProfile" ku ON ku."id" = km."userId"
     WHERE s."tenantId" = ${$t}
       AND s."effectiveFrom" < (${range.end.toISOString()}::timestamptz AT TIME ZONE 'UTC')
       AND (s."effectiveTo" IS NULL OR s."effectiveTo" > (${range.start.toISOString()}::timestamptz AT TIME ZONE 'UTC'))
       AND (${$me}::text IS NULL OR s."giverPractitionerId" = ${$me} OR s."receiverPractitionerId" = ${$me})
     ORDER BY s."effectiveFrom" DESC, s."id"`;
  return rows.map((r) => ({
    id: r.id,
    giverPractitionerId: r.giverPractitionerId,
    giverName: displayMemberName(r.giverFullName),
    receiverPractitionerId: r.receiverPractitionerId,
    receiverName: displayMemberName(r.receiverFullName),
    shareBps: r.shareBps,
    sources: { manual: r.appliesManual, online: r.appliesOnline, insurer: r.appliesInsurer },
    effectiveFrom: r.effectiveFrom.toISOString(),
    effectiveTo: r.effectiveTo ? r.effectiveTo.toISOString() : null,
    createdByName: r.createdByExists ? displayUserName(r.createdByFullName) : null,
    closedByName: r.closedByExists ? displayUserName(r.closedByFullName) : null,
  }));
}

/**
 * Profesionales para las filas en $0: `listPractitioners()` (cacheado por tenant, tag `practitioners`; en la carga
 * caliente no cuesta sentencias). Se filtra por el tenant del actor por las dudas: la lista sale del actor de la
 * SESIÓN y este loader recibe el actor por parámetro.
 */
async function cajaRoster(actor: Actor): Promise<CajaRosterEntry[]> {
  const list = await listPractitioners();
  return list
    .filter((p) => p.tenantId === actor.tenantId)
    .map((p) => ({ practitionerId: p.id, practitionerName: displayMemberName(p.user?.fullName) }));
}

/**
 * Datos de `/caja` para el actor (D-CF2-16/17). `null` = scope `none` (la página redirige a `/dashboard`); el soporte
 * es SIEMPRE `none` aunque el caller le pase otras caps (BO2-E: no ve la plata de un consultorio ajeno).
 *
 * `caps` = las del miembro (`memberCapabilitiesForActor(actor)`, que al soporte ya le saca `billing.*`). `sp` = los
 * `searchParams` de la página (`?vista=dia|mes&fecha=…&mes=…`; lo inválido abre hoy). La Secretaria siempre ve hoy.
 *
 * Costo: UNA `runWithRls` con 2 sentencias (grupos + reglas), en paralelo con el roster cacheado. Sin `none` no se
 * consulta nada. Reloj: `now` del server; el día AR sale de `toARDateKey` (nunca del host).
 */
export async function loadCajaPage(
  actor: Actor,
  caps: ReadonlySet<Capability>,
  sp: CajaSearchParamsInput,
): Promise<CajaPageData | null> {
  const scope = actor.support ? ({ kind: "none" } as const) : cajaScopeFor(caps, actor.practitionerId);
  if (scope.kind === "none") return null;
  const now = new Date();
  const period = cajaPeriodFor(parseCajaSearchParams(sp), toARDateKey(now), scope);
  if (!period) return null;
  const range = { start: period.start, end: period.end };
  const includeInsurer = cajaSourcesFor(scope).includes("insurer");
  const practitionerId = scope.kind === "own" ? scope.practitionerId : null;
  const tenantId = actor.tenantId;
  const [roster, { groups, plan, rules }] = await Promise.all([
    cajaRoster(actor),
    runWithRls(tenantId, async (tx) => {
      const { groups, plan } = await collectedLedgerInTx(tx, tenantId, range, { includeInsurer, practitionerId });
      const rules = await revenueSharesForPeriodInTx(tx, tenantId, range, { practitionerId });
      return { groups, plan, rules };
    }),
  ]);
  // `own`: si el actor no está en el roster (suspendido: no es reservable), su fila igual aparece en $0.
  const fullRoster =
    practitionerId && !roster.some((e) => e.practitionerId === practitionerId)
      ? [...roster, { practitionerId, practitionerName: actor.practitionerName }]
      : roster;
  return buildCajaPageData({ scope, period, groups, roster: fullRoster, rules, now, plan });
}
