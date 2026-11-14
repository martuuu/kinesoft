import "server-only";
import { Prisma } from "@prisma/client";
import type { DbClient } from "@/lib/rls";
import {
  absenceRuleAtFromRows,
  bookingPolicySetFromRows,
  type RawClinicPolicyRow,
  type RawPractitionerPolicyRow,
  type RawRuleColumns,
} from "@/lib/booking-policy-logic";
import type { AbsenceRuleAt, BookingPolicySet, EffectiveBookingPolicy } from "@/lib/booking-policy-types";

/**
 * BC3 · AUS-POL (W1) · Lecturas de la política de reserva efectiva (C-AUS1, decisión 33, ADR-048). La regla de herencia es
 * `effectiveBookingPolicy` (`lib/booking-policy-logic.ts`, pura); acá solo el SQL.
 *
 *   - `loadEffectiveBookingPoliciesInTx(tx, tenantId, practitionerIds)`: el consultorio + N profesionales en UNA sentencia
 *     (sin N+1: Configuración, el wizard del turnero, el portal y Reportes piden varios a la vez). `[AUS-POL8]` lo cuenta.
 *   - `loadEffectiveBookingPolicyInTx(tx, tenantId, practitionerId)`: el mismo SQL para uno (turnero, pasarela, portal,
 *     diálogos del staff). null = el profesional no es del consultorio.
 *   - `absenceRuleAtInTx(tx, tenantId, { practitionerId, at })`: las dos versiones de la multa que mira un cargo (la que
 *     cubre `Booking.createdAt` y la de hoy), en UNA sentencia.
 *   - `effectiveCancelMinMinutesSql(...)`: el plazo efectivo para cancelar como fragmento SQL, para las sentencias que ya
 *     existen (Reportes (b), C-REP+: +0 sentencias) sin una segunda copia del COALESCE.
 *
 * Cliente: `tx` es un `runWithRls` (Actor) o `prismaService` (turnero / webhook, sin Actor). En los dos casos `tenantId` va
 * A MANO en cada where (en prod la conexión tiene BYPASSRLS: es la única barrera, AGENTS §4): un id de profesional de otro
 * consultorio no trae nada. Solo lectura: no toma locks (la política no es plata; quien escribe un cargo bloquea el turno,
 * C-AUS6, y lee la regla después).
 *
 * Instantes: toda fecha entra como `(<iso>::timestamptz AT TIME ZONE 'UTC')` (las columnas son `timestamp(3)` en UTC; el
 * molde de `lib/patient-push-events-internal.ts`): un `Date` crudo dependería del TimeZone de la sesión. Vigencia
 * SEMIABIERTA `effectiveFrom ≤ t < effectiveTo` (D-CF2-18, igual que el reparto en `lib/caja-internal.ts`): cerrar una
 * versión a las 13:00 y abrir la nueva a las 13:00 no deja un instante con dos ni con ninguna.
 */

const utc = (d: Date) => Prisma.sql`(${d.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;

/**
 * Columnas de una versión con el prefijo que espera `RawRuleColumns`. `alias` es un identificador fijo del código (nunca un
 * input), por eso va con `Prisma.raw`.
 */
function ruleColumns(alias: string): Prisma.Sql {
  const a = Prisma.raw(alias);
  return Prisma.sql`${a}."id" AS "ruleId", ${a}."practitionerId" AS "rulePractitionerId", ${a}."active" AS "ruleActive",
    ${a}."amountKind" AS "ruleAmountKind", ${a}."fixedCents" AS "ruleFixedCents", ${a}."percentBps" AS "rulePercentBps",
    ${a}."onNoShow" AS "ruleOnNoShow", ${a}."onLateCancel" AS "ruleOnLateCancel", ${a}."chargeViaMp" AS "ruleChargeViaMp",
    ${a}."effectiveFrom" AS "ruleEffectiveFrom", ${a}."effectiveTo" AS "ruleEffectiveTo"`;
}

/** `effectiveFrom ≤ t < effectiveTo` (semiabierta). */
function covers(alias: string, t: Prisma.Sql): Prisma.Sql {
  const a = Prisma.raw(alias);
  return Prisma.sql`${a}."effectiveFrom" <= ${t} AND (${a}."effectiveTo" IS NULL OR ${t} < ${a}."effectiveTo")`;
}

type PolicyRow = RawRuleColumns & {
  /** null = la fila del consultorio. */
  practitionerId: string | null;
  cancelMinMinutes: number | null;
  rescheduleMinMinutes: number | null;
  depositMode: string | null;
  depositKind: string | null;
  depositFixedCents: number | null;
  depositPercentBps: number | null;
  useClinicAccount: boolean | null;
  cancellationNote: string | null;
};

/**
 * Política efectiva del consultorio y de cada profesional pedido, en UNA sentencia:
 *   - fila del consultorio: plazos de `Tenant` + `BookingPaymentPolicy` (LEFT: sin fila = OFF) + su versión de la multa
 *     que cubre `now`;
 *   - una fila por profesional pedido QUE SEA DEL CONSULTORIO (`p."tenantId"` a mano): su override (LEFT: sin fila =
 *     hereda todo) + su PROPIA versión que cubre `now` (la herencia de la multa la decide la lógica pura).
 * Los enums de M18 (`mode`, `chargeKind`) salen como texto: la lógica valida la lista. Un `tenantId` que no existe → null.
 * Ids repetidos o vacíos no cambian el resultado (`ANY` sobre el array). Lista vacía = solo el consultorio (misma sentencia).
 */
export async function loadEffectiveBookingPoliciesInTx(
  tx: DbClient,
  tenantId: string,
  practitionerIds: readonly string[],
  opts: { now?: Date } = {}
): Promise<BookingPolicySet | null> {
  const now = utc(opts.now ?? new Date());
  const ids = [...new Set(practitionerIds.filter((id) => typeof id === "string" && id.length > 0))];
  const rows = await tx.$queryRaw<PolicyRow[]>`
    SELECT NULL::text AS "practitionerId",
           tn."portalCancelMinMinutes" AS "cancelMinMinutes", tn."portalRescheduleMinMinutes" AS "rescheduleMinMinutes",
           bpp."mode"::text AS "depositMode", bpp."chargeKind"::text AS "depositKind",
           bpp."fixedCents" AS "depositFixedCents", bpp."percentBps" AS "depositPercentBps",
           bpp."useClinicAccount" AS "useClinicAccount", bpp."cancellationNote" AS "cancellationNote",
           ${ruleColumns("cr")}
      FROM "Tenant" tn
      LEFT JOIN "BookingPaymentPolicy" bpp ON bpp."tenantId" = tn."id"
      LEFT JOIN LATERAL (
        SELECT r.* FROM "AbsenceFeeRule" r
         WHERE r."tenantId" = tn."id" AND r."practitionerId" IS NULL AND ${covers("r", now)}
         ORDER BY r."effectiveFrom" DESC
         LIMIT 1
      ) cr ON true
     WHERE tn."id" = ${tenantId}
    UNION ALL
    SELECT p."id",
           o."cancelMinMinutes", o."rescheduleMinMinutes",
           o."depositMode", o."depositKind", o."depositFixedCents", o."depositPercentBps",
           NULL::boolean, NULL::text,
           ${ruleColumns("pr")}
      FROM "Practitioner" p
      LEFT JOIN "PractitionerBookingPolicy" o ON o."practitionerId" = p."id" AND o."tenantId" = p."tenantId"
      LEFT JOIN LATERAL (
        SELECT r.* FROM "AbsenceFeeRule" r
         WHERE r."tenantId" = p."tenantId" AND r."practitionerId" = p."id" AND ${covers("r", now)}
         ORDER BY r."effectiveFrom" DESC
         LIMIT 1
      ) pr ON true
     WHERE p."tenantId" = ${tenantId} AND p."id" = ANY(${ids}::text[])`;
  const clinicRow = rows.find((r) => r.practitionerId == null);
  if (!clinicRow) return null;
  const own = rows.filter((r): r is PolicyRow & { practitionerId: string } => r.practitionerId != null);
  return bookingPolicySetFromRows(clinicRow as RawClinicPolicyRow, own as RawPractitionerPolicyRow[]);
}

/** Uno solo (turnero, pasarela, portal, diálogos del staff): misma sentencia. null = el profesional no es del consultorio. */
export async function loadEffectiveBookingPolicyInTx(
  tx: DbClient,
  tenantId: string,
  practitionerId: string,
  opts: { now?: Date } = {}
): Promise<EffectiveBookingPolicy | null> {
  if (!practitionerId) return null;
  const set = await loadEffectiveBookingPoliciesInTx(tx, tenantId, [practitionerId], opts);
  return set?.byPractitioner.get(practitionerId) ?? null;
}

/**
 * Las dos versiones de la multa que mira un cargo (C-AUS1), en UNA sentencia: la que cubre `at` (= `Booking.createdAt`) y
 * la que cubre `now`, cada una con la MISMA resolución: la del profesional si tiene una que cubra ese instante (activa o
 * apagada), si no la del consultorio (hueco del profesional = consultorio). Quién decide si rige es
 * `resolveAbsenceRule({ versions: absenceRuleVersions(r), … })` de `lib/absence-fee-logic.ts` (AUS-K, la única regla de
 * «rige o no»; esto solo trae las versiones). `practitionerId` = el del TURNO (el guard de `BookingFee` exige que la regla sea
 * del consultorio o de ese profesional).
 */
export async function absenceRuleAtInTx(
  tx: DbClient,
  tenantId: string,
  o: { practitionerId: string; at: Date; now?: Date }
): Promise<AbsenceRuleAt> {
  const at = utc(o.at);
  const now = utc(o.now ?? new Date());
  // Profesional primero (`practitionerId IS NULL` = false ordena antes), después el más reciente: con versiones bien
  // cerradas hay a lo sumo una por alcance que cubra un instante; el desempate es por si acaso.
  const pick = (t: Prisma.Sql, which: string) => Prisma.sql`(
    SELECT ${which}::text AS "which", ${ruleColumns("r")}
      FROM "AbsenceFeeRule" r
     WHERE r."tenantId" = ${tenantId} AND (r."practitionerId" = ${o.practitionerId} OR r."practitionerId" IS NULL)
       AND ${covers("r", t)}
     ORDER BY (r."practitionerId" IS NULL), r."effectiveFrom" DESC
     LIMIT 1)`;
  const rows = await tx.$queryRaw<(RawRuleColumns & { which: "at" | "now" })[]>`
    ${pick(at, "at")} UNION ALL ${pick(now, "now")}`;
  return absenceRuleAtFromRows(rows.find((r) => r.which === "at") ?? null, rows.find((r) => r.which === "now") ?? null);
}

/**
 * El plazo efectivo para cancelar como fragmento SQL (C-AUS1: `COALESCE(PractitionerBookingPolicy.cancelMinMinutes,
 * Tenant.portalCancelMinMinutes)`), para meterlo en una sentencia que ya existe (Reportes (b), C-REP+: tardías contra el
 * plazo efectivo ACTUAL de cada profesional, +0 sentencias). `tenantId` y `practitionerId` son expresiones SQL de la
 * sentencia que lo usa (p. ej. `Prisma.raw('b."tenantId"')`): identificadores fijos del código, nunca input. NULL = sin
 * plazo = sin tardías (D-AUS-6). `[AUS-POL7]` prueba que da lo mismo que el resolver.
 */
export function effectiveCancelMinMinutesSql(o: { tenantId: Prisma.Sql; practitionerId: Prisma.Sql }): Prisma.Sql {
  return Prisma.sql`COALESCE(
    (SELECT pbp."cancelMinMinutes" FROM "PractitionerBookingPolicy" pbp
      WHERE pbp."practitionerId" = ${o.practitionerId} AND pbp."tenantId" = ${o.tenantId}),
    (SELECT tn."portalCancelMinMinutes" FROM "Tenant" tn WHERE tn."id" = ${o.tenantId}))`;
}
