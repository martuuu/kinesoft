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
 *
 * BC3 (M33, sesión AUS-$): suma el TERCER consumidor, la copia de Reportes sin archivados
 * (`lib/reports/money-ledger-internal.ts`, que ya interpolaba estos fragmentos), y dos fragmentos más que interpolan
 * las tres sentencias (Caja = Ingresos = Reportes, `[AUS-$1..8]`, `[AUS-4B6]`):
 *   - Rama manual de cargos por ausencia (C-AUS5, `manualFeeCollectedItemsSql`): `"BookingFee"` aparece SOLO acá
 *     (huella `[AUS-$7]`). Por MP el cargo ya cuenta en la rama online; cubierto por la seña, 0 plata nueva.
 *   - Lo que cuenta la OS (C-4B, `insurerCollectedCentsSql`): `COALESCE(insurerPaidCents, arancel resuelto al leer)`.
 *
 * CF6b (M38, sesión PSM-$, C-PSM10): la seña del plan cobrada a mano es otra rama manual ÚNICA de las tres sentencias
 * (`manualPlanDepositCollectedItemsSql`): la tabla de la seña aparece SOLO adentro de ese fragmento (huella
 * `[CF6-PSM-$4]`). Sus asignaciones a turnos no son plata nueva (ver el fragmento).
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

/** Alias de `BookingFee` en los fragmentos del cargo por ausencia. */
type FeeAlias = "f" | "rep_f";

/**
 * [AUS-$] BC3 · C-AUS5: lo que cuenta como plata nueva un cargo por ausencia cobrado A MANO = la multa menos lo que ya
 * cubrió la seña (`depositAppliedCents`: esa plata contó cuando se acreditó, por la rama online). Siempre > 0 en una
 * fila que cumple `manualFeeWhereSql` (el CHECK de estado exige `depositAppliedCents < amountCents` para cobrar el resto).
 */
export function manualFeeNetCentsSql(alias: FeeAlias = "f"): Prisma.Sql {
  const f = Prisma.raw(alias);
  return Prisma.sql`(${f}."amountCents" - ${f}."depositAppliedCents")`;
}

/**
 * [AUS-$] Condición de la rama manual de cargos: PAID con `paidVia = 'MANUAL'` (literal del índice parcial
 * `BookingFee_tenantId_paidAt_manual_idx`). El cobrado por MP (`ONLINE`) ya cuenta en la rama online (el link es un
 * `OnlineCharge` PAID con `feeId`) y el cubierto entero por la seña (`DEPOSIT`) no es plata nueva. «Anular cobro»
 * (PAID → PENDING) lo saca solo. El tenant y el rango por `paidAt` los pone el caller (o `manualFeeCollectedItemsSql`).
 */
export function manualFeeWhereSql(alias: FeeAlias = "f"): Prisma.Sql {
  const f = Prisma.raw(alias);
  return Prisma.sql`${f}."status" = 'PAID' AND ${f}."paidVia" = 'MANUAL'`;
}

/**
 * [AUS-$] BC3 · C-AUS5: la rama manual de cargos por ausencia, ÚNICA para Caja (`collectedLedgerInTx`), Ingresos
 * (`revenueAmountsInTx`) y Reportes (`reportCollectedLedgerInTx`, que le suma su predicado de archivados sobre
 * `"patientId"`). Subconsulta entre paréntesis con las columnas:
 *   - `pid` = `BookingFee.practitionerId` (instantánea inmutable: la fila del cargo, no la del turno actual);
 *   - `method` = `paymentMethod` (el CHECK lo exige con MANUAL; `UNKNOWN` solo por las dudas, como el copago);
 *   - `at` = `paidAt` (día del cobro, el de la regla de reparto vigente);
 *   - `cents` = `manualFeeNetCentsSql` (neta de la seña aplicada);
 *   - `patientId` = el del cargo (para el predicado de archivados de Reportes).
 * `tenantId` a mano (en prod la conexión es BYPASSRLS). `start` / `end` son los bordes del caller, ya convertidos a la
 * hora de pared UTC de las columnas `timestamp(3)`. Nunca toca `copagoCents` / `paymentStatus` del turno: el cargo es
 * otra plata, y el copago cobrado del mismo turno sigue en la rama manual del turno.
 */
export function manualFeeCollectedItemsSql(tenantId: string, start: Prisma.Sql, end: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(SELECT f."practitionerId" AS "pid", COALESCE(f."paymentMethod"::text, 'UNKNOWN') AS "method",
       f."paidAt" AS "at", ${manualFeeNetCentsSql("f")}::bigint AS "cents", f."patientId" AS "patientId"
     FROM "BookingFee" f
    WHERE f."tenantId" = ${tenantId} AND ${manualFeeWhereSql("f")} AND f."paidAt" >= ${start} AND f."paidAt" < ${end})`;
}

/**
 * [CF6-PSM-$] CF6b · C-PSM10 (ADR-052): la rama manual de la SEÑA DEL PLAN cobrada a mano, ÚNICA para Caja
 * (`collectedLedgerInTx`), Ingresos (`revenueAmountsInTx`) y Reportes (`reportCollectedLedgerInTx`, con su predicado de
 * archivados sobre `"patientId"`). La tabla de la seña aparece SOLO en el cuerpo de esta función (huella
 * `[CF6-PSM-$4]`). Mismas columnas que `manualFeeCollectedItemsSql`, para que los tres consumidores la sumen igual:
 *   - `pid` = `PlanDeposit.practitionerId` (el responsable del plan AL CREAR la seña, inmutable por el guard de M38: la
 *     seña conserva su fila aunque el plan cambie de responsable, C-PSM11; con su regla de reparto `appliesManual`,
 *     D-CF6-B12, sin «A transferir»);
 *   - `method` = `paymentMethod` (el CHECK `PlanDeposit_paid_via_check` lo exige con MANUAL; `UNKNOWN` por las dudas);
 *   - `at` = `paidAt` (día del cobro, el de la regla de reparto vigente);
 *   - `cents` = `amountCents` ENTERO (la seña a mano pasa a PAID por su monto: D-INT-W1-1 bloquea cobrarla si falta
 *     pagar menos que ella);
 *   - `patientId` = el de la seña (para el predicado de archivados de Reportes).
 * Por qué cuenta acá y no en las asignaciones: la plata entra a la caja UNA vez, cuando Recepción la cobra. Sus
 * asignaciones (`OnlineChargeAllocation."depositId"`) NO son plata nueva: un turno cubierto entero queda PAID con
 * MERCADO_PAGO sin quién cobró (`manualCollectedWhereSql` lo saca) y uno cubierto en parte resta lo asignado de su cobro
 * a mano por `collectedInAdvanceCentsSql` (que suma asignaciones SIN mirar la fuente: no cambia). Tampoco entran al
 * reparto `plan` de P5 (ni a «por realizar»): esas ramas van por JOIN interno a `OnlineCharge` (allowlist de C-PSM14), y
 * con la seña contarían dos veces la misma plata. La seña saldada por MP (`paidVia = 'ONLINE'`) ya cuenta como el pago
 * del plan que la saldó (rama online por `approvedAt`): acá no. «Anular cobro» (PAID → PENDING) la saca sola; una
 * perdonada nunca fue PAID(MANUAL). Literal del índice parcial `PlanDeposit_tenantId_paidAt_manual_idx` (M38).
 * `tenantId` a mano (en prod la conexión es BYPASSRLS); `start` / `end` son los bordes del caller en hora de pared UTC.
 */
export function manualPlanDepositCollectedItemsSql(tenantId: string, start: Prisma.Sql, end: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(SELECT d."practitionerId" AS "pid", COALESCE(d."paymentMethod"::text, 'UNKNOWN') AS "method",
       d."paidAt" AS "at", d."amountCents"::bigint AS "cents", d."patientId" AS "patientId"
     FROM "PlanDeposit" d
    WHERE d."tenantId" = ${tenantId} AND d."status" = 'PAID' AND d."paidVia" = 'MANUAL'
      AND d."paidAt" >= ${start} AND d."paidAt" < ${end})`;
}

/**
 * [AUS-4B6] BC3 · C-4B: lo que cuenta la OS de un turno confirmado (`insurerPaidAt` no nulo), ÚNICO para Caja, Ingresos
 * y Reportes = `COALESCE(insurerPaidCents, arancel resuelto, 0)`:
 *   - `insurerPaidCents` = lo que la OS pagó de verdad (confirmar con monto, 4B; incluye el copago que tomó la OS);
 *   - si es NULL (lo confirmado antes de M33 o con el toggle viejo sin marca, D-4B-8): el arancel de la cobertura
 *     vigente del paciente (la de id mayor) resuelto AL LEER (D-CF2-19): `Insurer.fixedFeeCents` si es una OS del
 *     catálogo y no «Particular»; si no, 0. Es la subconsulta escalar del LATERAL de siempre (mismo orden, mismo
 *     tenant a mano sobre `Patient` e `Insurer`); `COALESCE` no la evalúa cuando ya hay monto.
 * Versión TS para lectores Prisma: `insurerCollectedCents` (`lib/booking-insurer-paid-logic.ts`).
 */
export function insurerCollectedCentsSql(alias: BookingAlias, tenantId: string): Prisma.Sql {
  const b = Prisma.raw(alias);
  return Prisma.sql`COALESCE(${b}."insurerPaidCents", (
          SELECT CASE WHEN i."id" IS NOT NULL AND NOT i."isParticular" THEN i."fixedFeeCents" ELSE 0 END
            FROM "Coverage" cv
            JOIN "Patient" pt ON pt."id" = cv."patientId" AND pt."tenantId" = ${tenantId}
            LEFT JOIN "Insurer" i ON i."id" = cv."insurerId" AND i."tenantId" = ${tenantId}
           WHERE cv."patientId" = ${b}."patientId"
           ORDER BY cv."id" DESC LIMIT 1), 0)`;
}
