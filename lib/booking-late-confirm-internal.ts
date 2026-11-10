import "server-only";
import type { Prisma } from "@prisma/client";
import { overlapBlocks } from "@/lib/booking-capacity";
import {
  capacityKeysForWindow,
  hourKeyForStart,
  practitionerDayKeysForWindow,
  type AgendaLockKeys,
} from "@/lib/booking-cap-lock";
import {
  classifyForWrite,
  countAgendaOccupancy,
  intervalCapVerdict,
  liveBlocksInTx,
  loadInstantAvailability,
  practitionerServiceRule,
  type ServiceForRule,
} from "@/lib/bookings-core";

/**
 * CF4 (E2, decisión 16 de Martin: cobro obligatorio = pasarela de 15 min; sesión MPW). «¿El horario de esta reserva
 * temporal sigue libre?» para el webhook de Mercado Pago (`lib/mp-connect/consume.ts`) cuando el pago se aprobó a tiempo
 * (`paidWithinHold`) pero la reserva ya no retiene el cupo (`isHoldingCapacity` falso: el webhook llegó pasado el plazo
 * y el margen). Si está libre se confirma; si no, NO hay turno (queda la reserva vencida, el cobro PAID para conciliar y
 * el aviso «Pago recibido fuera de término»). Nunca sobreturno: esto reemplaza el «confirmar como sobreturno» de
 * cf4-design §C.b y el «confirmar igual» de TP-D24.
 *
 * Locks (contrato C2, `lib/booking-cap-lock.ts`): el caller toma `lateConfirmLockKeys` con `lockAgendaKeysMany`
 * ANTES de `Booking FOR UPDATE`: cupo → día del profesional → hora, las mismas claves que el submit del turnero
 * (`lib/public-booking.ts`, B4.1 + C-AS3 + CF (1d)) y que los write-paths de la agenda. Así un alta del staff y este
 * webhook se serializan: el que entra segundo cuenta con la fila del primero ya commiteada (READ COMMITTED). Las claves
 * dependen del horario LEÍDO antes de la tx: si la agenda movió el turno en el medio, el caller relee y reintenta
 * (`sameLateConfirmWindow`).
 */

export type LateConfirmWindow = { tenantId: string; practitionerId: string; serviceId: string; start: Date; end: Date };

/** Cupo + día + hora del profesional, igual que el submit del turnero (`public-booking.ts`, `lockAgendaKeysMany`). */
export function lateConfirmLockKeys(w: LateConfirmWindow): AgendaLockKeys {
  return {
    cap: capacityKeysForWindow(w),
    pday: practitionerDayKeysForWindow(w),
    hour: [hourKeyForStart({ tenantId: w.tenantId, practitionerId: w.practitionerId, start: w.start })],
  };
}

/** ¿Las claves tomadas con `a` siguen cubriendo el turno `b`? (Mismo profesional, servicio y ventana exacta.) */
export function sameLateConfirmWindow(a: LateConfirmWindow, b: LateConfirmWindow): boolean {
  return (
    a.tenantId === b.tenantId &&
    a.practitionerId === b.practitionerId &&
    a.serviceId === b.serviceId &&
    a.start.getTime() === b.start.getTime() &&
    a.end.getTime() === b.end.getTime()
  );
}

export type LateConfirmVerdict = {
  occupied: boolean;
  reason: "blocked" | "capacity" | "other-service" | "interval-cap" | null;
};

/**
 * Veredicto con los locks ya tomados (si no, no protege nada) y `now` tomado DESPUÉS del lock (misma regla que
 * `promoteHeldPublicBookingInTx`): las cuatro razones con las que la agenda marca sobreturno (`lib/bookings.ts`,
 * createBooking: bloqueo, cupo, otro servicio, tope del intervalo), en el mismo orden y con las mismas funciones,
 * excluyendo el propio turno (`excludeId`). La regla (cupo efectivo del profesional, tope e «atiende servicios
 * distintos a la vez») se lee acá, DENTRO de la tx y después del lock.
 *
 * TPX (D-MPW-1, default de CF4): el bloqueo también cuenta. Antes (MPW) un candado o bloqueo que el profesional puso
 * mientras el paciente pagaba no frenaba la confirmación tardía: el turno aparecía confirmado dentro del bloqueo. Igual
 * que createBooking: `liveBlocksInTx` (+1 sentencia, solo en este camino) DESPUÉS del lock de cupo, que `applyDayLock`
 * también toma, así que un bloqueo commiteado antes se ve y uno posterior espera y cuenta este turno como afectado.
 *
 * Cuesta ~6 sentencias (regla + carga del instante + bloqueos + conteo) y solo corre en el camino raro: pago a tiempo
 * con la reserva que ya no retiene cupo. Con la reserva vigente el caller no la llama (el cupo es suyo, como el de un
 * turno ya dado: un bloqueo nuevo no lo saca).
 */
export async function lateConfirmVerdictInTx(
  tx: Prisma.TransactionClient,
  o: LateConfirmWindow & {
    bookingId: string;
    patientId: string | null;
    /** Sede del turno (null = la deciden las franjas, como en la agenda). */
    locationId: string | null;
    service: ServiceForRule;
    now: Date;
  }
): Promise<LateConfirmVerdict> {
  const rule = await practitionerServiceRule(tx, o.tenantId, o.practitionerId, o.service);
  const input = await loadInstantAvailability(tx, {
    tenantId: o.tenantId,
    practitionerId: o.practitionerId,
    serviceId: o.serviceId,
    start: o.start,
    end: o.end,
  });
  const live = classifyForWrite(
    { ...input, blocks: await liveBlocksInTx(tx, { tenantId: o.tenantId, practitionerId: o.practitionerId, start: o.start, end: o.end }) },
    {
      when: o.start,
      durationMin: Math.round((o.end.getTime() - o.start.getTime()) / 60_000),
      practitionerId: o.practitionerId,
      serviceId: o.serviceId,
      locationId: o.locationId,
      cap: rule.cap,
      now: o.now,
      excludeBookingId: o.bookingId,
    }
  );
  if (live.blocked) return { occupied: true, reason: "blocked" };
  const icap = input.intervalCaps[o.practitionerId] ?? null;
  // `?? true`: default de M20, como el alta y la edición de la agenda (un profesional que ya no es reservable no trae
  // entrada; ante la duda, la regla más estricta).
  const exclusiveService = input.agendaRules[o.practitionerId]?.exclusiveService ?? true;
  const occ = await countAgendaOccupancy(tx, {
    tenantId: o.tenantId,
    practitionerId: o.practitionerId,
    serviceId: o.serviceId,
    start: o.start,
    end: o.end,
    now: o.now,
    excludeId: o.bookingId,
    cap: icap,
    exclusiveService,
    patientId: o.patientId,
  });
  if (overlapBlocks(occ.overlap, rule.cap)) return { occupied: true, reason: "capacity" };
  if (occ.otherService.count > 0) return { occupied: true, reason: "other-service" };
  if (intervalCapVerdict(occ.intervalStarts, icap, o.start)?.state === "full") return { occupied: true, reason: "interval-cap" };
  return { occupied: false, reason: null };
}
