import "server-only";
/**
 * [PP-PLANPAY-b] Predicados de plata que comparten Caja (`lib/caja-internal.ts`) e Ingresos del Inicio
 * (`lib/dashboard.ts` → `revenueAmountsInTx`). Server-only.
 *
 * Por qué un módulo aparte: hasta PP las dos SQL repetían A MANO el mismo LATERAL de «señas vistas al cobrar» y la
 * paridad Caja = Ingresos (`[CF2-PS2-2]`, `[CF5-EFF1]`) dependía de que nadie cambiara uno sin el otro. M28 (pago del
 * plan) suma un segundo término al mismo descuento y una regla nueva de «fila» para los pagos del plan cobrados con la
 * cuenta del consultorio (P5-a): si cada SQL lo escribía por su lado, la paridad volvía a depender de la memoria.
 * Desde PLANPAY-b los dos consumidores interpolan ESTOS fragmentos y la paridad la prueba `[PP-PLANPAY-b4]`.
 *
 *   - «Cobrado de antemano» de un turno cobrado a mano (`collectedInAdvanceCentsSql`) = señas efectivas vistas al cobrar
 *     (C-TP10 + TP-ZF1 M1 + CF5 M26, sin cambio) + asignaciones de pagos del plan vistas al cobrar (diseño PLANPAY §3:
 *     creadas antes del cobro a mano y no revertidas antes de él). El cobro a mano solo cuenta el RESTO: lo asignado ya
 *     entró, una vez, en la rama online (el pago del plan por `approvedAt`). Una asignación revertida DESPUÉS del cobro
 *     a mano (reintegro hecho en MP) se sigue restando, con la misma regla que la seña reintegrada después: la recepción
 *     cobró solo el resto.
 *   - Fila de un cobro online (`onlineChargeRowSql`): la del profesional del cobro (`practitionerId`, inmutable), salvo
 *     un PAGO DEL PLAN cobrado con la cuenta del CONSULTORIO (`MpAccount.kind = 'CLINIC'`), que va a la fila
 *     «Consultorio» (P5-a, default de la fila 11 de pp-hallazgos). Los cobros de TURNO con la cuenta del consultorio
 *     siguen en la fila del profesional, como siempre. `MpAccount.kind` es inmutable de hecho (§10.5 del diseño).
 */
import { Prisma } from "@prisma/client";
import { chargeSeenAtCollectSql, effectiveBookingSql, effectiveKindSql } from "@/lib/online-charge-effective-sql";
import { CAJA_CLINIC_ROW_ID } from "@/lib/caja-types";

/** Alias de la tabla `Booking` en el fragmento (cerrado: se interpola con `Prisma.raw`). */
type BookingAlias = "b";
/** Alias de `OnlineCharge` / `MpAccount` en el fragmento de la fila. */
type ChargeAlias = "c";
type AccountAlias = "ma";

/**
 * Centavos «cobrados de antemano» de un turno cobrado a mano (`b."copagoPaidAt"` no nulo): señas efectivas PAID (o
 * reintegradas después del cobro) vistas al cobrar + asignaciones de pagos del plan vistas al cobrar. Dos subconsultas
 * escalares correlacionadas (la de la seña es la del LATERAL de siempre; la del plan usa `OnlineChargeAllocation_bookingId_idx`).
 * Siempre un número (COALESCE a 0).
 */
export function collectedInAdvanceCentsSql(alias: BookingAlias = "b"): Prisma.Sql {
  const b = Prisma.raw(alias);
  const paidAt = Prisma.sql`${b}."copagoPaidAt"`;
  return Prisma.sql`(COALESCE((SELECT sum(c."amountCents") FROM "OnlineCharge" c
       WHERE c."tenantId" = ${b}."tenantId" AND ${effectiveBookingSql("c", Prisma.sql`${b}."id"`)} AND ${effectiveKindSql("c", "DEPOSIT")}
         AND (c."status" = 'PAID' OR (c."status" = 'REFUNDED' AND c."refundedAt" > ${paidAt}))
         AND ${chargeSeenAtCollectSql("c", paidAt)}), 0)
    + COALESCE((SELECT sum(a."cents") FROM "OnlineChargeAllocation" a
       WHERE a."tenantId" = ${b}."tenantId" AND a."bookingId" = ${b}."id"
         AND a."createdAt" <= ${paidAt} AND (a."reversedAt" IS NULL OR a."reversedAt" > ${paidAt})), 0))`;
}

/** Lo que cuenta la rama manual por turno: `GREATEST(0, copago − cobrado de antemano)`. */
export function manualCollectedNetCentsSql(alias: BookingAlias = "b"): Prisma.Sql {
  const b = Prisma.raw(alias);
  return Prisma.sql`GREATEST(0, COALESCE(${b}."copagoCents", 0) - ${collectedInAdvanceCentsSql(alias)})`;
}

/**
 * Condiciones de la rama manual (además del tenant y del rango por `copagoPaidAt`, que pone cada caller): PAID, sin el
 * `Payment` legado PAID (ya contó arriba) y sin el pagado TOTAL online (medio MERCADO_PAGO sin quién cobró: lo escribe
 * el webhook o la cobertura entera del plan, ya contó como online). `COALESCE`: un cobro de antes de M12 tiene el medio
 * NULL y es manual.
 */
export function manualCollectedWhereSql(alias: BookingAlias = "b"): Prisma.Sql {
  const b = Prisma.raw(alias);
  return Prisma.sql`${b}."paymentStatus" = 'PAID'
    AND NOT EXISTS (SELECT 1 FROM "Payment" p WHERE p."bookingId" = ${b}."id" AND p."status" = 'PAID')
    AND NOT COALESCE(${b}."copagoPaymentMethod" = 'MERCADO_PAGO' AND ${b}."copagoCollectedById" IS NULL, false)`;
}

/**
 * Fila de Caja / Ingresos de un cobro online (`c` = OnlineCharge, `ma` = su MpAccount, unida por el caller con
 * `ma."id" = c."mpAccountId" AND ma."tenantId" = c."tenantId"`): `CAJA_CLINIC_ROW_ID` para un pago del plan cobrado con
 * la cuenta del consultorio (P5-a), si no el profesional del cobro.
 */
export function onlineChargeRowSql(c: ChargeAlias = "c", ma: AccountAlias = "ma"): Prisma.Sql {
  const ca = Prisma.raw(c);
  const aa = Prisma.raw(ma);
  return Prisma.sql`(CASE WHEN ${ca}."programId" IS NOT NULL AND ${aa}."kind" = 'CLINIC' THEN ${CAJA_CLINIC_ROW_ID}::text
    ELSE ${ca}."practitionerId" END)`;
}

/**
 * Cuenta que recibió un pago del plan, como fila: `CAJA_CLINIC_ROW_ID` (cuenta del consultorio) o el profesional dueño
 * de la cuenta (= `c."practitionerId"`, el responsable del plan: lo exige el CHECK de cuenta de M18). Es la contraparte
 * de «A transferir» en el reparto (P5-b).
 */
export function planChargeAccountRowSql(c: ChargeAlias = "c", ma: AccountAlias = "ma"): Prisma.Sql {
  const ca = Prisma.raw(c);
  const aa = Prisma.raw(ma);
  return Prisma.sql`(CASE WHEN ${aa}."kind" = 'CLINIC' THEN ${CAJA_CLINIC_ROW_ID}::text ELSE ${ca}."practitionerId" END)`;
}
