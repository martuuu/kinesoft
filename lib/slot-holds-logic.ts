/**
 * Reservas en pasarela frente a bloqueos — parte PURA (CF5, sesión HOLD; diseño `wip-20/cf5-design-mon.md` §3.1).
 * Sin DB ni reloj propio (`now` lo pasa el caller): la importan el server (bloqueos, candado, excepciones, webhook,
 * reintento del paciente) y sus unit tests (`tests/unit/cf5-holds-logic.test.ts`, TZ=UTC).
 *
 * Por qué existe (F7 de la auditoría del 10-nov): un bloqueo nuevo («Bloquear horario», candado del día, día cerrado,
 * horario especial) no miraba las reservas del turnero que el paciente estaba pagando. La reserva seguía reteniendo el
 * cupo y el webhook la confirmaba igual (el veredicto de ocupación solo corre con la reserva ya vencida): el turno
 * aparecía confirmado DENTRO del bloqueo. D-CF5-9 (decisión de Martin, 10-nov: «avisar y anular»): esas reservas se
 * anulan con su cobro; una con el pago en curso (AUTHORIZED) no se puede anular (el guard de M18 lo impide), se avisa y
 * se vence su preferencia; si el pago igual entra, el respaldo de la confirmación (`slotBlockedVerdict`) no da turno.
 */
import { isHoldingCapacity, isPublicReservation } from "@/lib/booking-capacity";
import { blocksHitting, fitsInRanges } from "@/lib/availability/classify";
import { winningException } from "@/lib/availability/ranges";
import { dayKeyOf, dayKeyRange, dayWindow } from "@/lib/availability/day";
import type { ScheduleExceptionInput, TimeBlockInput } from "@/lib/availability/types";

/**
 * - `cancellable`: reserva del turnero impaga (UNPAID/FAILED) que todavía retiene el cupo → el bloqueo la anula y anula
 *   su cobro (`cancelBookingsInTx` con `liveCharges`).
 * - `in-flight`: reserva con el pago en curso (AUTHORIZED) → no se anula: se avisa y se vence la preferencia.
 */
export type PaymentHoldKind = "cancellable" | "in-flight";

/**
 * ¿Es una reserva en pasarela? `isPublicReservation` (la key del turnero, nunca la agenda ni un guest de la recepción)
 * && PENDING && `isHoldingCapacity(now)`; con el turno AUTHORIZED es `in-flight` (un AUTHORIZED siempre retiene cupo).
 * Una vencida (25 min sin pago) ya no ocupa el horario: no hay nada que anular, el cron la limpia. PAID/REFUNDED en
 * PENDING no es una reserva en pasarela (el lote igual la saltea como `has-payment`).
 *
 * 0 sentencias: las columnas ya vienen en el select de `findAffectedBookings` (`lib/time-blocks.ts`).
 */
export function paymentHoldKind(
  b: { status: string; paymentStatus: string; createdAt: Date; patientId: string | null; idempotencyKey: string },
  now: Date
): PaymentHoldKind | null {
  if (b.status !== "PENDING" || !isPublicReservation(b) || !isHoldingCapacity(b, now)) return null;
  if (b.paymentStatus === "AUTHORIZED") return "in-flight";
  if (b.paymentStatus === "UNPAID" || b.paymentStatus === "FAILED") return "cancellable";
  return null;
}

export type SlotBlockedReason = "time-block" | "closed" | "custom-hours";
export type SlotBlockedVerdict = { blocked: boolean; reason: SlotBlockedReason | null };

const MIN_MS = 60_000;

/**
 * ¿Un bloqueo o una excepción del día tapa [start, end) de este profesional? Respaldo de la confirmación (D-CF5-11) y
 * criterio de qué reservas anula una excepción nueva (EXC).
 *
 *   1. TimeBlock: `blocksHitting` (`lib/availability/classify.ts`), la misma regla que la agenda y el motor — del
 *      profesional o de todos, de la sede del turno o de todas, `allDay` = días AR completos, solape semiabierto.
 *      Los bloqueos de SALA no llegan acá (el caller los excluye: `liveBlocksInTx` filtra `roomId: null`): una sala
 *      bloqueada no saca el horario a nadie (D-CF5-9).
 *   2. Excepción ganadora de CADA día AR que toca el turno (`winningException`: la del profesional gana a la del
 *      consultorio, como `workingRanges`): CLOSED → `closed`; CUSTOM_HOURS → la porción del turno en ese día tiene que
 *      entrar entera en sus franjas (`fitsInRanges`, franjas contiguas de la misma sede se unen) o es `custom-hours`.
 *      La plantilla semanal NO se mira (D-CF5-11): un turno dado fuera de horario es decisión del staff, no un bloqueo.
 *
 * `locationId` = sede del turno YA resuelta (null de la base = la principal; el caller la resuelve como el loader).
 * null acá = sede desconocida → conservador: cualquier bloqueo de sede cuenta y cualquier franja la cubre (es lo que
 * hacen `blocksHitting` / `fitsInRanges` sin sede). Las `ranges` de las excepciones vienen con la sede resuelta igual.
 */
export function slotBlockedVerdict(o: {
  practitionerId: string;
  locationId: string | null;
  start: Date;
  end: Date;
  blocks: readonly TimeBlockInput[];
  exceptions: readonly ScheduleExceptionInput[];
}): SlotBlockedVerdict {
  if (blocksHitting(o.blocks, o).length > 0) return { blocked: true, reason: "time-block" };

  // Días AR del turno: [start, end) semiabierto (un turno que termina 00:00 AR no toca el día siguiente).
  const lastInstant = new Date(Math.max(o.start.getTime(), o.end.getTime() - 1));
  for (const dayKey of dayKeyRange(dayKeyOf(o.start), dayKeyOf(lastInstant))) {
    const ex = winningException(o.practitionerId, dayKey, o);
    if (!ex) continue;
    if (ex.kind === "CLOSED") return { blocked: true, reason: "closed" };
    // CUSTOM_HOURS: la porción del turno que cae en este día AR, en minutos de pared (fraccionarios si hay segundos:
    // el offset AR es de horas enteras, así que restar la medianoche AR da los minutos de pared exactos).
    const w = dayWindow(dayKey);
    const from = Math.max(o.start.getTime(), w.start.getTime());
    const to = Math.min(o.end.getTime(), w.end.getTime());
    const startMin = (from - w.start.getTime()) / MIN_MS;
    const durationMin = (to - from) / MIN_MS;
    if (!fitsInRanges(ex.ranges ?? [], startMin, durationMin, o.locationId)) {
      return { blocked: true, reason: "custom-hours" };
    }
  }
  return { blocked: false, reason: null };
}
