"use server";

/**
 * HF-HIDE (hotfix del 29-nov, pedido de Martin; M42e): la X «No mostrar» de un turno CANCELADO en la agenda.
 *
 * Archivo propio y no `lib/bookings.ts`: ese archivo es serial (AGENTS §2) y esta escritura no toca nada de lo que
 * custodia (cupos, conflictos, copago, rastro de cierre, el único parcial del paciente). Solo estampa
 * `agendaHiddenAt` / `agendaHiddenByUserId`; la regla de lectura vive en `lib/agenda-hidden.ts` y la aplica
 * `listAgendaBookings`.
 *
 * Orden (AGENTS §4): `getActor()` → zod → lectura con `where: { tenantId }` a mano (en prod la conexión es BYPASSRLS) →
 * gate → UPDATE con CAS, todo en la MISMA `runWithRls`, con el audit `booking.agenda_hidden` adentro (existe si y solo
 * si existe el write).
 *
 * Permiso = el mismo que cancelar (`bookingGateInTx(...).canOperate`, la regla de `applyBookingUpdateInTx`): `full` sobre
 * el paciente o `agenda.operateAll` (Secretaría, Admin, Titular); guest con `guestOperable`. Facturación no opera turnos
 * → rechazo. Todos los roles con turnos ven la agenda (`agenda.viewAll`), así que quien opera el turno lo ve.
 *
 * Idempotente: un turno YA oculto (misma regla que la lectura, `isHiddenFromAgenda`) devuelve ok sin re-estampar (queda
 * el rastro de la primera vez), aunque la versión que mandó el cliente sea vieja: el resultado que pidió ya es el que hay.
 * Solo un CANCELLED se esconde: otro estado → error claro (un turno vivo nunca desaparece de la agenda por esta vía).
 *
 * Las horas son de la BASE (`clock_timestamp()` en `timestamp(3)` UTC, como el trigger `Booking_close_stamp` de M33), no
 * del server: la regla compara `agendaHiddenAt >= cancelledAt` y un desfase de relojes la podría invertir. `updatedAt`
 * se mueve con la misma hora (es una edición del staff: quien tiene el drawer abierto con la versión vieja recibe
 * «cambió en otra sesión», como con cualquier otra edición).
 */
import type { HideCancelledResult } from "@/lib/agenda-hide-internal";

export async function hideCancelledBookingFromAgenda(raw: {
  bookingId: string;
  expectedUpdatedAt?: string;
}): Promise<HideCancelledResult> {
  // `import()`: el cuerpo (sesión, Prisma, núcleo de turnos) no entra al grafo de quien importa la action.
  const { hideCancelledBookingImpl } = await import("@/lib/agenda-hide-internal");
  return hideCancelledBookingImpl(raw);
}
