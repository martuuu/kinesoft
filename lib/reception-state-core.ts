/**
 * [GA-LOAD-BX] Núcleo del estado de recepción: el estado derivado de un turno y los minutos en sala. Puro y sin
 * imports de valor.
 *
 * Por qué un módulo aparte: la card de la agenda (`receptionCardBadge` / `waitingPulse` de `lib/agenda-client-state`)
 * solo necesita esto, pero importarlo de `lib/reception-state` metía en el first load de `/agenda` todo el módulo
 * (transiciones, copy de errores, `applyReceptionAction` y `sortForReception`): webpack no
 * separa un módulo por export, el tree-shaking es global al build. `/agenda` estaba en 179,9/180 kB gz.
 *
 * La regla y su historia están en la cabecera de `lib/reception-state.ts`, que re-exporta todo esto (los imports de
 * siempre no cambian). El guard `[GA-LOAD-BX1]` frena que la agenda vuelva a importar el módulo completo.
 */

export type ReceptionState =
  | "por-llegar"
  | "demorado"
  | "en-sala"
  | "llamado"
  | "en-atencion"
  | "atendido"
  | "ausente"
  | "cancelado";

/** Minutos de tolerancia antes de marcar "demorado" (ver cabecera de `lib/reception-state.ts`). */
export const LATE_AFTER_MIN = 10;

/** Lo que la recepción lee de un turno (Date del server o ISO del DTO). */
export type ReceptionBooking = {
  id: string;
  scheduledFor: Date | string;
  durationMin: number;
  status: string;
  arrivedAt?: Date | string | null;
  attendingAt?: Date | string | null;
  /** SV (M5): la recepción lo llamó. Opcional: sin el campo = no llamado. */
  calledAt?: Date | string | null;
  /** Para el status de origen de "deshacer" (`undoStatus`). `null` = guest;
   *  sin el campo (undefined) se asume paciente. */
  patientId?: string | null;
  paymentStatus?: string;
  /** Server: la key decide `isPublicReservation`. */
  idempotencyKey?: string;
  /** Cliente (BookingDTO, la key no viaja): el flag ya calculado por el server. */
  publicReservation?: boolean;
};

export type ReceptionOptions = { lateAfterMin?: number };

/** Helpers compartidos con `lib/reception-state` (no son API para pantallas). */
export const MIN_MS = 60_000;
export const toDate = (d: Date | string): Date => (d instanceof Date ? d : new Date(d));
export const present = (d: Date | string | null | undefined): d is Date | string => d != null && d !== "";

export function receptionState(b: ReceptionBooking, now: Date, opts: ReceptionOptions = {}): ReceptionState {
  if (b.status === "CANCELLED") return "cancelado";
  if (b.status === "NO_SHOW") return "ausente";
  if (b.status === "COMPLETED") return "atendido";
  if (present(b.attendingAt)) return "en-atencion";
  if (present(b.calledAt)) return "llamado";
  if (present(b.arrivedAt)) return "en-sala";
  const late = opts.lateAfterMin ?? LATE_AFTER_MIN;
  return now.getTime() - toDate(b.scheduledFor).getTime() > late * MIN_MS ? "demorado" : "por-llegar";
}

/** Minutos en sala de espera (desde `arrivedAt`); null si no está en sala. */
export function waitingMinutes(b: ReceptionBooking, now: Date, opts: ReceptionOptions = {}): number | null {
  if (receptionState(b, now, opts) !== "en-sala" || !present(b.arrivedAt)) return null;
  return Math.max(0, Math.floor((now.getTime() - toDate(b.arrivedAt).getTime()) / MIN_MS));
}
