import { Prisma } from "@prisma/client";
import { PUBLIC_HOLD_CAPACITY_MS } from "@/lib/booking-capacity";

/**
 * CF4 (E2, decisión 16 de Martin: «si el pago online no se concretó, no hay ningún tipo de reserva de turno»). Las
 * mitades de CONSULTA de `isLapsedPublicHold` (`lib/booking-capacity.ts`, el predicado puro): la reserva temporal del
 * turnero que venció sin pagar no aparece en la agenda (`listAgendaBookings`), la vista Mes, Ocupación, los turnos de
 * la ficha del paciente, el portal ni el ICS. Queda en la base.
 *
 * Se excluye la fila que cumple TODO esto (= `isLapsedPublicHold` para las filas que escribe la app):
 *   - `status = PENDING` y `paymentStatus ∈ {UNPAID, FAILED}`;
 *   - con paciente y key `pub:` (`isPublicReservation`);
 *   - `createdAt < now − PUBLIC_HOLD_CAPACITY_MS` (estricto: a los 25 min justos todavía retiene y se ve).
 *
 * Por qué `startsWith("pub:")` alcanza para `isPublicReservation` (regex `^pub:[^:]+:[^:]+$` o la key legada):
 *   - ningún write de la agenda escribe una key `pub:` (`acceptClientKey` la descarta en el alta y en el batch, que
 *     arma `<base>:<ISO>` con esa misma base); las únicas son las del turnero, `pub:<tenant>:<uuid>`;
 *   - la key LEGADA (pre-A2, `<tenant>:<prof>:<ISO>:<patientId>`) no se expresa en Prisma (sin regex). En prod no hay
 *     filas así desde el reset del 29-oct; si quedara alguna en otra base, se seguiría viendo (como «vencida»), que es
 *     el lado seguro (mostrar de más, nunca esconder un turno real).
 *
 * El índice único parcial del paciente (`Booking_tenant_patient_slot_active_key`) NO cambia: la fila oculta sigue
 * contando ahí. La re-reserva del mismo paciente en ese horario la libera `releaseOwnExpiredPublicHold` (la cancela en
 * la misma tx) y el pago fuera de término la cancela el webhook (H-MPW-1).
 */

/** Fragmento `where` de Prisma: combinarlo con `AND: [...]` (trae su propio `NOT`). */
export function notLapsedPublicHoldWhere(now: Date): Prisma.BookingWhereInput {
  return {
    NOT: {
      status: "PENDING",
      paymentStatus: { in: ["UNPAID", "FAILED"] },
      patientId: { not: null },
      idempotencyKey: { startsWith: "pub:" },
      createdAt: { lt: new Date(now.getTime() - PUBLIC_HOLD_CAPACITY_MS) },
    },
  };
}

/**
 * El mismo predicado para SQL crudo (`alias` = el alias de "Booking" en la consulta, p. ej. `b`). `createdAt` es
 * `timestamp(3)` sin zona con hora UTC: el corte se pasa como ISO y se convierte igual que `agenda-occupancy-internal`.
 */
export function notLapsedPublicHoldSql(now: Date, alias: string): Prisma.Sql {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error("alias inválido");
  const a = Prisma.raw(`"${alias}"`);
  const cutoff = new Date(now.getTime() - PUBLIC_HOLD_CAPACITY_MS).toISOString();
  return Prisma.sql`NOT (${a}."status" = 'PENDING' AND ${a}."paymentStatus"::text IN ('UNPAID', 'FAILED')
    AND ${a}."patientId" IS NOT NULL AND ${a}."idempotencyKey" LIKE 'pub:%'
    AND ${a}."createdAt" < (${cutoff}::timestamptz AT TIME ZONE 'UTC'))`;
}
