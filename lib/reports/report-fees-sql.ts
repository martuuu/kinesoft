import "server-only";
/**
 * BC3 · Reportes+ (C-REP+, enmienda C-REP2/C-REP7; ADR-048) · fragmentos SQL de cancelaciones tardías y cargos por
 * ausencia. Server-only. Sesión REP+K (W1); los interpola REP+S (W3) en los bloques que ya existen, **sin tx nueva**
 * (E5): (a) +0 (una columna en la sentencia de señas), (b) +0 (columnas en el agregado y una rama más del `UNION ALL`),
 * (d) +1 (de 3 a 4: `reportFeePendingSql`). Los tipos y la proyección pura están en `report-types.ts` / `report-logic.ts`.
 *
 * Reglas que valen para todos (las mismas de `report-sql.ts`):
 *   - El tenant va a mano en cada tabla (en prod la conexión es BYPASSRLS y ese `where` es la única barrera). En las
 *     subconsultas correlacionadas sale de la fila del caller (`a."tenantId"`), que ya está acotada al consultorio.
 *   - Alias internos raros (`rep_cb`, `rep_f`, `rep_e`, `fa`, `oa`) para no pisar los del caller; la rama online usa
 *     `c` / `ma` porque `onlineChargeRowSql` los fija (subconsulta propia: tapan a los del caller, no los pisan). El
 *     fragmento del plazo (AUS-POL) usa `pbp` / `tn`: el caller no puede llamar así a su fila de `Booking`.
 *     El alias del caller se interpola crudo: solo un identificador simple (`aliasSql`).
 *   - Instantes: las columnas `timestamp(3)` sin zona guardan UTC; los bordes se pasan como ISO y se convierten igual.
 *     Días AR con −3 FIJO (`reportArDayKeySql`): una sola conversión en todo Reportes.
 *   - Pacientes archivados fuera (C-REP4 / DEC 13-nov): `reportActivePatientSql` sobre `BookingFee."patientId"` /
 *     `OnlineCharge."patientId"` (los dos NOT NULL: un cargo nunca es de un invitado, E9).
 *   - C-REP3 / C-AUS8: ningún fragmento lee contenido del turno ni nada clínico; los cargos salen como conteos y
 *     centavos, sin concepto ni servicio.
 *
 * Tardía (C-AUS3, C-REP+ (b)): `status = 'CANCELLED'`, `cancelledAt` no nulo (la hora la pone la BASE: el trigger
 * `Booking_close_stamp` de M33), `cancelSource` fuera de BLOCK / PLAN / ARCHIVE / HOLD_LAPSED (UNKNOWN cuenta y es del
 * consultorio, D-AUS-21), y `scheduledFor − ref < plazo efectivo ACTUAL` del profesional, con `ref` =
 * `patientCancelRequestedAt` si `patientReplyFor = scheduledFor` (E13: el aviso de ESE horario, no uno viejo), si no
 * `cancelledAt`. El borde exacto es «a tiempo» (espeja `isWithinWindow`: `scheduledFor − ref ≥ plazo`). Sin plazo efectivo
 * no hay tardía (D-AUS-6). Plazo efectivo = `COALESCE(PractitionerBookingPolicy.cancelMinMinutes,
 * Tenant.portalCancelMinMinutes)` (C-AUS1): va en SQL porque el bloque (b) no puede sumar una sentencia, y es el
 * fragmento de AUS-POL (`effectiveCancelMinMinutesSql`), no una copia; `[AUS-POL7]` lo compara con el resolver.
 * «Reprogramado tarde» (A1 del portal) NO se reconstruye acá: pide leer el audit por fila (fuera del presupuesto); el
 * turno reprogramado y después cancelado se mide con su propio rastro.
 */
import { Prisma } from "@prisma/client";
import { effectiveCancelMinMinutesSql } from "@/lib/booking-policy-internal";
import { manualFeeNetCentsSql, manualFeeWhereSql, onlineChargeRowSql } from "@/lib/caja-collected-sql";
import { reportActivePatientSql } from "@/lib/reports/money-ledger-internal";
import { REPORT_LATE_CANCEL_EXCLUDED_SOURCES, REPORT_PATIENT_CANCEL_SOURCES } from "@/lib/reports/report-types";

/** Mismo criterio que `report-sql.ts`: el alias se interpola crudo, así que solo un identificador simple. */
function aliasSql(alias: string): Prisma.Sql {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error("alias inválido");
  return Prisma.raw(`"${alias}"`);
}

/** Instante como literal `timestamp` UTC, comparable con las columnas sin zona. */
function utcInstant(d: Date): Prisma.Sql {
  return Prisma.sql`(${d.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
}

/** Lista cerrada de literales (constantes del módulo, nunca del usuario) como `('A', 'B')`. */
function literalList(values: readonly string[]): Prisma.Sql {
  for (const v of values) if (!/^[A-Z_]+$/.test(v)) throw new Error("literal inválido");
  return Prisma.raw(`(${values.map((v) => `'${v}'`).join(", ")})`);
}

/** Filtro opcional por la fila del cargo (`BookingFee."practitionerId"`, la instantánea de C-AUS5). */
function feeProSql(f: Prisma.Sql, practitionerId: string | null): Prisma.Sql {
  return practitionerId ? Prisma.sql`AND ${f}."practitionerId" = ${practitionerId}` : Prisma.empty;
}

// ─── (b) Cancelaciones tardías ───────────────────────────────────────────────

/**
 * Plazo efectivo ACTUAL para cancelar del profesional del turno `alias`, en minutos (`NULL` = sin plazo). Es el fragmento
 * ÚNICO de AUS-POL (`effectiveCancelMinMinutesSql`, C-AUS1: un solo resolver; `[AUS-POL7]` lo compara con
 * `effectiveBookingPolicy`) con las columnas de la fila del caller: dos subconsultas escalares por PK (+0 sentencias).
 */
export function reportCancelWindowMinutesSql(alias: string): Prisma.Sql {
  aliasSql(alias);
  if (alias === "pbp" || alias === "tn") throw new Error("alias inválido");
  return effectiveCancelMinMinutesSql({
    tenantId: Prisma.raw(`"${alias}"."tenantId"`),
    practitionerId: Prisma.raw(`"${alias}"."practitionerId"`),
  });
}

/**
 * ¿El turno `alias` es una cancelación tardía que cuenta en Reportes? Siempre `boolean` (nunca NULL: va directo a un
 * `FILTER (WHERE …)` o a una columna). Ver la cabecera para la regla entera.
 */
export function reportLateCancelSql(alias: string): Prisma.Sql {
  const a = aliasSql(alias);
  return Prisma.sql`COALESCE((${a}."status" = 'CANCELLED' AND ${a}."cancelledAt" IS NOT NULL
      AND ${a}."cancelSource" NOT IN ${literalList(REPORT_LATE_CANCEL_EXCLUDED_SOURCES)}
      AND ${a}."scheduledFor" - (CASE
            WHEN ${a}."patientCancelRequestedAt" IS NOT NULL AND ${a}."patientReplyFor" = ${a}."scheduledFor"
              THEN ${a}."patientCancelRequestedAt"
            ELSE ${a}."cancelledAt" END)
          < make_interval(mins => ${reportCancelWindowMinutesSql(alias)})), false)`;
}

/**
 * ¿La cancelación la hizo el paciente desde la app (portal o link de gestión)? Lo demás (STAFF, UNKNOWN) es del
 * consultorio (D-AUS-21). Siempre `boolean`. Se usa junto con `reportLateCancelSql` (tardías del paciente / del consultorio).
 */
export function reportCancelByPatientSql(alias: string): Prisma.Sql {
  const a = aliasSql(alias);
  return Prisma.sql`COALESCE(${a}."cancelSource" IN ${literalList(REPORT_PATIENT_CANCEL_SOURCES)}, false)`;
}

/**
 * Leyenda «Se registran desde <fecha>» (D-AUS-20): el día AR del primer `cancelledAt` del consultorio, `NULL` si todavía
 * no hay ninguno (la proyección usa hoy: `lateCancelSinceKey`). Subconsulta escalar para una COLUMNA del agregado de (b)
 * (+0): `min` por el índice parcial `Booking_tenantId_cancelledAt_idx` (una búsqueda). Cuenta todas las fuentes: marca
 * desde cuándo existe el rastro, no qué se cuenta.
 */
export function reportCancelTrailSinceKeySql(tenantId: string): Prisma.Sql {
  return Prisma.sql`(SELECT to_char(min(rep_cb."cancelledAt") - INTERVAL '3 hours', 'YYYY-MM-DD')
      FROM "Booking" rep_cb
     WHERE rep_cb."tenantId" = ${tenantId} AND rep_cb."cancelledAt" IS NOT NULL)`;
}

// ─── Cargos por ausencia ─────────────────────────────────────────────────────

export type ReportFeeRange = {
  tenantId: string;
  /** Semiabierto `[start, end)` (medianoche AR del período). */
  start: Date;
  end: Date;
  /** Fila del cargo (`BookingFee."practitionerId"`): `null` = todo el consultorio. */
  practitionerId: string | null;
};

/**
 * (b) Conteos del período por profesional, como SUBCONSULTA para una rama del `UNION ALL` del agregado (+0). Columnas:
 * `pid text`, `event text` (`generated` por `createdAt`, `paid` por `paidAt` con el cargo HOY en PAID —a mano, MP o con
 * la seña—, `waived` por `waivedAt`) y `n int`. Un cargo puede aportar a varios eventos del mismo período (se generó y se
 * cobró). Lo que se cobró y después se perdonó (reintegro, reactivar) ya no cuenta como cobrado. REP+S la envuelve:
 * `(SELECT 'fee', ev.pid, …, ev.event, ev.n, … FROM (${reportFeeEventsSql(r)}) ev)`.
 */
export function reportFeeEventsSql(r: ReportFeeRange): Prisma.Sql {
  const f = Prisma.raw("rep_f");
  const S = utcInstant(r.start);
  const E = utcInstant(r.end);
  return Prisma.sql`SELECT rep_f."practitionerId" AS pid, rep_e."event" AS event, count(*)::int AS n
      FROM "BookingFee" rep_f
      CROSS JOIN LATERAL (VALUES ('generated', rep_f."createdAt"),
                                 ('paid', CASE WHEN rep_f."status" = 'PAID' THEN rep_f."paidAt" END),
                                 ('waived', rep_f."waivedAt")) rep_e("event", "at")
     WHERE rep_f."tenantId" = ${r.tenantId}
       AND rep_e."at" >= ${S} AND rep_e."at" < ${E}
       ${feeProSql(f, r.practitionerId)}
       AND ${reportActivePatientSql(Prisma.raw(`rep_f."patientId"`), r.tenantId)}
     GROUP BY rep_f."practitionerId", rep_e."event"`;
}

/**
 * (a) La plata de los cargos del período, como UNA columna `json` para la sentencia de señas (+0).
 *
 * CF6a · RC-S (C-RC1): la columna es un ARRAY `json` con UNA FILA POR PROFESIONAL (`[]` sin cargos; nunca NULL). Cada
 * elemento trae `pid`, `name` (`UserProfile.fullName`, para la fila que no está en el roster) y las cifras (centavos y
 * conteos, siempre números; lo parsea `feeMoneyFromJson`, que arma el total como Σ filas):
 *   - `generatedCount/Cents`: por `createdAt`, la multa entera (`amountCents`);
 *   - `manualCount/Cents`: PAID a mano por `paidAt`, `amountCents − depositAppliedCents` (C-AUS5: lo mismo que cuenta la
 *     rama manual de Caja; ya está ADENTRO de «Cobrado en el consultorio», es un desglose);
 *   - `onlineCount/Cents`: `OnlineCharge` PAID con `feeId` por `approvedAt`: la misma rama online de Caja, ya ADENTRO de
 *     «Pagos online» (incluye un pago duplicado: entró la plata, D-AUS-17);
 *   - `depositCount/Cents`: cargos PAID por `paidAt` que consumieron lo pagado de antemano (`depositAppliedCents`): 0 plata
 *     nueva (ya contó como seña al acreditarse);
 *   - `waivedCount/Cents`: por `waivedAt`, la multa entera.
 * Fila: `BookingFee."practitionerId"` (la instantánea del cargo) para lo que sale de `BookingFee`; para lo cobrado por MP,
 * la fila de Caja del cobro (`onlineChargeRowSql`), así la columna «Cargos cobrados» de un profesional cae en la MISMA
 * fila que esa plata en la liquidación de Caja. Las dos ramas van agrupadas por fila en un `UNION ALL` y se suman por
 * `pid`; el nombre sale de un LEFT JOIN a `Practitioner` (con `tenantId` a mano) y `UserProfile`. Sigue siendo una
 * subconsulta escalar de la sentencia de señas: +0 sentencias.
 */
export function reportFeeMoneyJsonSql(r: ReportFeeRange): Prisma.Sql {
  const f = Prisma.raw("rep_f");
  const S = utcInstant(r.start);
  const E = utcInstant(r.end);
  const inRange = (col: Prisma.Sql) => Prisma.sql`(${col} >= ${S} AND ${col} < ${E})`;
  const gen = inRange(Prisma.sql`rep_f."createdAt"`);
  const paid = Prisma.sql`(rep_f."status" = 'PAID' AND ${inRange(Prisma.sql`rep_f."paidAt"`)})`;
  const waived = inRange(Prisma.sql`rep_f."waivedAt"`);
  const onlineRow = onlineChargeRowSql("c", "ma");
  return Prisma.sql`(SELECT COALESCE(json_agg(json_build_object(
        'pid', rep_r."pid", 'name', rep_up."fullName",
        'generatedCount', rep_r."generatedCount", 'generatedCents', rep_r."generatedCents",
        'manualCount', rep_r."manualCount", 'manualCents', rep_r."manualCents",
        'depositCount', rep_r."depositCount", 'depositCents', rep_r."depositCents",
        'waivedCount', rep_r."waivedCount", 'waivedCents', rep_r."waivedCents",
        'onlineCount', rep_r."onlineCount", 'onlineCents', rep_r."onlineCents") ORDER BY rep_r."pid"), '[]'::json)
      FROM (
        SELECT rep_u."pid",
               sum(rep_u."generatedCount")::int AS "generatedCount", sum(rep_u."generatedCents")::bigint AS "generatedCents",
               sum(rep_u."manualCount")::int AS "manualCount", sum(rep_u."manualCents")::bigint AS "manualCents",
               sum(rep_u."depositCount")::int AS "depositCount", sum(rep_u."depositCents")::bigint AS "depositCents",
               sum(rep_u."waivedCount")::int AS "waivedCount", sum(rep_u."waivedCents")::bigint AS "waivedCents",
               sum(rep_u."onlineCount")::int AS "onlineCount", sum(rep_u."onlineCents")::bigint AS "onlineCents"
          FROM (
            SELECT rep_f."practitionerId" AS "pid",
                   count(*) FILTER (WHERE ${gen})::int AS "generatedCount",
                   COALESCE(sum(rep_f."amountCents") FILTER (WHERE ${gen}), 0)::bigint AS "generatedCents",
                   count(*) FILTER (WHERE ${paid} AND ${manualFeeWhereSql("rep_f")})::int AS "manualCount",
                   COALESCE(sum(${manualFeeNetCentsSql("rep_f")})
                     FILTER (WHERE ${paid} AND ${manualFeeWhereSql("rep_f")}), 0)::bigint AS "manualCents",
                   count(*) FILTER (WHERE ${paid} AND rep_f."depositAppliedCents" > 0)::int AS "depositCount",
                   COALESCE(sum(rep_f."depositAppliedCents") FILTER (WHERE ${paid}), 0)::bigint AS "depositCents",
                   count(*) FILTER (WHERE ${waived})::int AS "waivedCount",
                   COALESCE(sum(rep_f."amountCents") FILTER (WHERE ${waived}), 0)::bigint AS "waivedCents",
                   0::int AS "onlineCount", 0::bigint AS "onlineCents"
              FROM "BookingFee" rep_f
             WHERE rep_f."tenantId" = ${r.tenantId}
               AND (${gen} OR ${paid} OR ${waived})
               ${feeProSql(f, r.practitionerId)}
               AND ${reportActivePatientSql(Prisma.raw(`rep_f."patientId"`), r.tenantId)}
             GROUP BY rep_f."practitionerId"
            UNION ALL
            SELECT ${onlineRow} AS "pid", 0::int, 0::bigint, 0::int, 0::bigint, 0::int, 0::bigint, 0::int, 0::bigint,
                   count(*)::int, COALESCE(sum(c."amountCents"), 0)::bigint
              FROM "OnlineCharge" c
              JOIN "MpAccount" ma ON ma."id" = c."mpAccountId" AND ma."tenantId" = c."tenantId"
             WHERE c."tenantId" = ${r.tenantId} AND c."feeId" IS NOT NULL AND c."status" = 'PAID'
               AND c."approvedAt" >= ${S} AND c."approvedAt" < ${E} AND c."amountCents" > 0
               AND ${reportActivePatientSql(Prisma.raw(`c."patientId"`), r.tenantId)}
               AND (${r.practitionerId}::text IS NULL OR ${onlineRow} = ${r.practitionerId})
             GROUP BY 1
          ) rep_u
         GROUP BY rep_u."pid"
      ) rep_r
      LEFT JOIN "Practitioner" rep_pr ON rep_pr."id" = rep_r."pid" AND rep_pr."tenantId" = ${r.tenantId}
      LEFT JOIN "UserProfile" rep_up ON rep_up."id" = rep_pr."userId")`;
}

export type ReportFeePendingRange = {
  tenantId: string;
  /** Fila del cargo: `null` = todo el consultorio (o el `?pro` ya validado). */
  practitionerId: string | null;
  /** Corte de antigüedad `[from, to)` (los mismos 12 meses de los copagos, `REPORT_AGING_MAX_DAYS`). */
  from: Date;
  to: Date;
};

/**
 * (d) La sentencia NUEVA del bloque (de 3 a 4): cargos PENDING por día AR de `createdAt` (cuándo nació la deuda), con
 * cuántos son y lo que se debe (`amountCents − depositAppliedCents`). Es una FOTO de hoy, como los copagos. Usa el parcial
 * `BookingFee_tenantId_patientId_pending_idx`. Filas `{ dayKey, n, cents }` → `feeAgingRows` (report-logic).
 */
export function reportFeePendingSql(r: ReportFeePendingRange): Prisma.Sql {
  const f = Prisma.raw("rep_f");
  return Prisma.sql`SELECT to_char(rep_f."createdAt" - INTERVAL '3 hours', 'YYYY-MM-DD') AS "dayKey", count(*)::int AS n,
         COALESCE(sum(rep_f."amountCents" - rep_f."depositAppliedCents"), 0)::bigint AS cents
      FROM "BookingFee" rep_f
     WHERE rep_f."tenantId" = ${r.tenantId} AND rep_f."status" = 'PENDING'
       AND rep_f."createdAt" >= ${utcInstant(r.from)} AND rep_f."createdAt" < ${utcInstant(r.to)}
       ${feeProSql(f, r.practitionerId)}
       AND ${reportActivePatientSql(Prisma.raw(`rep_f."patientId"`), r.tenantId)}
     GROUP BY 1`;
}

/** (d) 4B: lo que la OS tomó del copago (`copagoInsurerCents`, C-4B/P4), para sumar en «Pendiente de la OS». */
export function reportInsurerCopagoCentsSql(alias: string): Prisma.Sql {
  const a = aliasSql(alias);
  return Prisma.sql`COALESCE(${a}."copagoInsurerCents", 0)`;
}
