import "server-only";
import type { Prisma } from "@prisma/client";
import { PUBLIC_HOLD_CAPACITY_MS, isLapsedPublicHold } from "@/lib/booking-capacity";
import { expireOwnHoldChargeInTx } from "@/lib/public-booking-charge-internal";
import { closeSourceFor } from "@/lib/booking-close-logic";

/**
 * CF4 ZF1 (ZA-1 del revisor ZA): liberar la reserva temporal del turnero que venció sin pago (`isLapsedPublicHold`)
 * cuando ESE paciente vuelve a tener turno en ESE instante.
 *
 * Por qué: desde TPX la reserva vencida no se muestra en ningún lado (E2, decisión 16 de Martin: «sin pago no hay
 * turno»), pero la fila PENDING/UNPAID sigue en el índice único parcial `Booking_tenant_patient_slot_active_key`
 * (tenant, paciente, instante). El paciente reserva online, no paga y llama: la Secretaria le carga el turno en ese
 * horario y chocaba con un turno invisible («ya tiene un turno que arranca exactamente a esa hora», o el P2002). El
 * turnero ya lo resolvía (`releaseOwnExpiredPublicHold`, revisión A2); ahora lo usan también el alta suelta, el lote y
 * el motor de planes, siempre en la MISMA tx que el INSERT (si el alta falla, la cancelación vuelve atrás) y DESPUÉS
 * de los locks de agenda (orden C2: advisory → fila de `Booking` → `OnlineCharge`, el mismo del webhook).
 *
 * Qué NO toca (el `updateMany` repite TODO, así una carrera con el webhook da count 0 y el INSERT choca como antes):
 *   - una reserva que todavía retiene el cupo (pasarela 15 + margen 10, `PUBLIC_HOLD_CAPACITY_MS`): el `createdAt`
 *     tiene que ser anterior al corte calculado con el `now` del caller (tomado después del lock);
 *   - una que no sea del turnero (key `pub:`) o que no esté PENDING + UNPAID/FAILED;
 *   - una con un pago de MP en curso o acreditado (cobro TURNERO AUTHORIZED/PAID): lo resuelve el webhook.
 * Su cobro ACTIVE vence en la misma tx (`expireOwnHoldChargeInTx`, C-TP8). Devuelve la ref para
 * `afterBookingsCommitted` (la Sala de Espera realtime tiene que ver la cancelación), o null si no liberó nada.
 */

export type ReleasedHoldRef = { id: string; practitionerId: string; scheduledFor: Date; roomId: string | null };

/** Lo mínimo de la fila (ya leída por el caller) para liberarla. `updatedAt` = CAS extra cuando el caller lo tiene. */
export type LapsedHoldCandidate = ReleasedHoldRef & { updatedAt?: Date };

export async function releaseLapsedPublicHoldInTx(
  tx: Prisma.TransactionClient,
  o: { tenantId: string; hold: LapsedHoldCandidate; now: Date }
): Promise<ReleasedHoldRef | null> {
  const res = await tx.booking.updateMany({
    where: {
      id: o.hold.id,
      tenantId: o.tenantId,
      ...(o.hold.updatedAt ? { updatedAt: o.hold.updatedAt } : {}),
      status: "PENDING",
      paymentStatus: { in: ["UNPAID", "FAILED"] },
      patientId: { not: null },
      idempotencyKey: { startsWith: "pub:" },
      // = `!isHoldingCapacity` (estricto, como `notLapsedPublicHoldWhere`): a los 25 min justos todavía retiene.
      createdAt: { lt: new Date(o.now.getTime() - PUBLIC_HOLD_CAPACITY_MS) },
      // T5 (TP-2c): un turno con un pago de MP en curso o acreditado no se libera, aunque el webhook todavía no haya
      // movido el turno.
      NOT: { onlineCharges: { some: { origin: "TURNERO", status: { in: ["AUTHORIZED", "PAID"] } } } },
    },
    // Rastro de cierre (M33): la decide el sistema (reserva vencida), sin usuario; la hora la pone `Booking_close_stamp`.
    data: { status: "CANCELLED", cancelSource: closeSourceFor("hold-lapsed"), cancelledByUserId: null },
  });
  if (res.count !== 1) return null;
  await expireOwnHoldChargeInTx(tx, { tenantId: o.tenantId, bookingId: o.hold.id });
  return { id: o.hold.id, practitionerId: o.hold.practitionerId, scheduledFor: o.hold.scheduledFor, roomId: o.hold.roomId };
}

/**
 * La variante que BUSCA la fila (1 sentencia más): el turnero en el submit y el alta suelta del staff cuando no corrió
 * el guard del paciente (los dos avisos ya confirmados, así que no hay lectura previa de la que sacar el candidato).
 * Antes vivía en `lib/public-booking-internal.ts` (se re-exporta desde ahí con el mismo nombre).
 */
export async function releaseOwnExpiredPublicHold(
  tx: Prisma.TransactionClient,
  o: { tenantId: string; patientId: string; scheduledFor: Date; now: Date }
): Promise<ReleasedHoldRef | null> {
  const own = await tx.booking.findFirst({
    where: {
      tenantId: o.tenantId,
      patientId: o.patientId,
      scheduledFor: o.scheduledFor,
      status: { not: "CANCELLED" },
    },
    select: {
      id: true,
      status: true,
      paymentStatus: true,
      createdAt: true,
      patientId: true,
      idempotencyKey: true,
      updatedAt: true,
      practitionerId: true,
      scheduledFor: true,
      roomId: true,
    },
  });
  if (!own || !isLapsedPublicHold(own, o.now)) return null;
  return releaseLapsedPublicHoldInTx(tx, { tenantId: o.tenantId, hold: own, now: o.now });
}
