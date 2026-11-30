import type { Prisma } from "@prisma/client";

/**
 * HF-HIDE (hotfix del 29-nov, pedido de Martin; M42e): la X «No mostrar» de un turno CANCELADO en la agenda.
 *
 * Un turno cancelado sigue en la agenda como «Cancelado» (fondo de estado, tachado). Con muchas cancelaciones el día se
 * llena de tarjetas muertas, y la Secretaría pidió poder sacarlas. No es borrar ni archivar (ADR-050): el turno sigue
 * en la ficha del paciente (pestaña Turnos), Archivados, Reportes, Caja y los exports; solo la AGENDA deja de listarlo.
 *
 * Regla de lectura (la única; la usa `listAgendaBookings`): un turno está oculto de la agenda si
 *   - `status = 'CANCELLED'`, y
 *   - `agendaHiddenAt` no es NULL, y
 *   - `cancelledAt` es NULL o `agendaHiddenAt >= cancelledAt`.
 * La tercera condición es la que hace que «vuelva solo» sin tocar el núcleo de turnos (`lib/bookings.ts` es serial):
 *   - reactivar o reprogramar desde la ficha saca el turno de CANCELLED → la primera condición ya no se cumple;
 *   - si después se cancela OTRA VEZ, el trigger `Booking_close_stamp` (M33) pone un `cancelledAt` nuevo, posterior al
 *     escondido, y el turno se vuelve a ver: una cancelación nueva es una decisión nueva (si no, cancelar un turno que
 *     alguna vez se escondió lo haría desaparecer en el acto, sin que nadie tocara la X).
 *   - `cancelledAt` NULL con CANCELLED = un turno cancelado antes de M33 (sin rastro de cierre) que nunca cambió de
 *     estado desde entonces: el escondido vale.
 * Las dos horas son de la BASE (`clock_timestamp()` en `timestamp(3)` UTC, igual que el trigger): la action estampa con
 * SQL y no con el reloj del server, así un desfase de relojes no invierte la comparación.
 *
 * Por qué un fragmento con la referencia de columna y no un `NOT { agendaHiddenAt: { not: null } }` pelado: sin la
 * comparación con `cancelledAt` el escondido sería para siempre (ver arriba). Prisma 5 compara dos columnas con
 * `tx.booking.fields.cancelledAt` (field reference); se recibe por parámetro para que este módulo no importe un
 * cliente.
 *
 * Combinarlo con `AND: [...]` (trae su propio `NOT`), como `notLapsedPublicHoldWhere`. Sin NULL en el resultado:
 * `status` no es nullable, los `IS (NOT) NULL` nunca dan NULL y la comparación solo se evalúa con las dos columnas
 * puestas, así el `NOT` nunca deja afuera una fila por un NULL. Sin índice propio: filtra las filas que la agenda ya
 * trae por rango (`Booking_tenantId_scheduledFor_idx`).
 */
export function agendaNotHiddenWhere(cancelledAtRef: Prisma.DateTimeFieldRefInput<"Booking">): Prisma.BookingWhereInput {
  return {
    NOT: {
      status: "CANCELLED",
      agendaHiddenAt: { not: null },
      OR: [{ cancelledAt: null }, { agendaHiddenAt: { gte: cancelledAtRef } }],
    },
  };
}

/** La misma regla en JS (la action la usa para ser idempotente sin otra lectura). */
export function isHiddenFromAgenda(b: {
  status: string;
  agendaHiddenAt: Date | null;
  cancelledAt: Date | null;
}): boolean {
  return (
    b.status === "CANCELLED" &&
    b.agendaHiddenAt != null &&
    (b.cancelledAt == null || b.agendaHiddenAt.getTime() >= b.cancelledAt.getTime())
  );
}
