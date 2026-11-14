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

/*
 * BC4 (C-ARC4 (a), ADR-050): además, el turno ARCHIVADO (`archivedAt` no NULL) no existe para ningún lector. Por
 * `Booking_archived_check` (M34) un archivado es siempre CANCELLED, así que cupos, conflictos y el índice parcial del
 * paciente ya lo ignoraban por `status`; este predicado lo saca de las pantallas que muestran cancelados (agenda, Mes,
 * ficha, portal, búsqueda, export de turnos, ICS) y de Reportes (`reportBookingBaseSql`, D-REP-3 enmendado, D-ARC-23).
 * Los consumidores no se tocan. Solo Archivados (`lib/archived/booking.ts`) y el archivar/restaurar leen archivados, y lo
 * hacen sin este helper. Combinarlo siempre con `AND: [...]` / `AND ${…}`, nunca esparcido con `...`: una clave propia
 * del caller pisaría `archivedAt`. El filtro es sobre la fila (sargable): `Booking_hcr_mine_idx` (M32, parcial
 * `status <> 'CANCELLED'`) se sigue usando igual. Sin índice nuevo en Booking (D-ARC-21).
 * Alias de BC4 con nombre de lo que hacen: `bookingVisibleWhere` / `bookingVisibleSql` (mismas funciones).
 */

/** Fragmento `where` de Prisma: combinarlo con `AND: [...]` (trae su propio `archivedAt` y su propio `NOT`). */
export function notLapsedPublicHoldWhere(now: Date): Prisma.BookingWhereInput {
  return {
    archivedAt: null,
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
 * El mismo predicado para SQL crudo (`alias` = el alias de "Booking" en la consulta, p. ej. `b`), entre paréntesis
 * (BC4: `(NOT (…) AND b."archivedAt" IS NULL)`, así un `OR` del caller no lo parte). `createdAt` es
 * `timestamp(3)` sin zona con hora UTC: el corte se pasa como ISO y se convierte igual que `agenda-occupancy-internal`.
 */
export function notLapsedPublicHoldSql(now: Date, alias: string): Prisma.Sql {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error("alias inválido");
  const a = Prisma.raw(`"${alias}"`);
  const cutoff = new Date(now.getTime() - PUBLIC_HOLD_CAPACITY_MS).toISOString();
  return Prisma.sql`(NOT (${a}."status" = 'PENDING' AND ${a}."paymentStatus"::text IN ('UNPAID', 'FAILED')
    AND ${a}."patientId" IS NOT NULL AND ${a}."idempotencyKey" LIKE 'pub:%'
    AND ${a}."createdAt" < (${cutoff}::timestamptz AT TIME ZONE 'UTC'))
    AND ${a}."archivedAt" IS NULL)`;
}

/** BC4 (C-ARC4 (a)): alias de `notLapsedPublicHoldWhere` (reserva vencida + archivado). */
export const bookingVisibleWhere = notLapsedPublicHoldWhere;

/** BC4 (C-ARC4 (a)): alias de `notLapsedPublicHoldSql` (reserva vencida + archivado). */
export const bookingVisibleSql = notLapsedPublicHoldSql;
