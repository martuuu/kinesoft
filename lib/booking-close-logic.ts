/**
 * BC3 W1 · AUS-K (M33 `bc_cargos_ausencia`, ADR-048; `wip-20/bc-design-aus.md` §0.3, C-AUS3, C-REP+, D-AUS-21) · la
 * FUENTE del rastro de cierre por camino y el parche que cada camino suma a su UPDATE de `Booking`. Puro y client-safe
 * (solo `import type` de Prisma): lo importan `lib/bookings*.ts` (AUS-BK), `cancelBookingsInTx` y sus 8 llamadas
 * (AUS-CXL), el portal y el link de gestión (AUS-PORT), los fragmentos de Reportes (REP+K) y el cargo (AUS-FEE).
 *
 * Contrato del rastro (handoff de AUS-MIG, M33 `Booking_close_stamp`):
 *   - la HORA la pone la base (`clock_timestamp`): este módulo NUNCA devuelve `cancelledAt` ni `noShowAt` (si alguien los
 *     escribiera, el trigger los pisa en la transición y los restaura sin ella, sin error);
 *   - `cancelSource` + `cancelledByUserId` / `noShowByUserId` van SOLO en la transición y en el MISMO UPDATE que cambia
 *     `status` (sin transición el trigger congela el rastro; reactivar lo limpia solo);
 *   - sin fuente la base estampa `UNKNOWN` (el código viejo). `cancelBookingsInTx` exige la fuente: la saca de acá.
 */
import type { BookingStatus } from "@prisma/client";

// ─── Vocabulario (CHECK `Booking_close_trail_check` de M33; TEXT + CHECK, sin enum) ─────────────────────────────────

export const CANCEL_SOURCES = [
  "STAFF",
  "PATIENT_PORTAL",
  "PATIENT_LINK",
  "BLOCK",
  "PLAN",
  "ARCHIVE",
  "HOLD_LAPSED",
  "UNKNOWN",
] as const;
export type CancelSource = (typeof CANCEL_SOURCES)[number];

export function isCancelSource(v: unknown): v is CancelSource {
  return typeof v === "string" && (CANCEL_SOURCES as readonly string[]).includes(v);
}

/**
 * Cierres que decide el SISTEMA, no una persona sobre ese turno: candado / bloqueo (BLOCK), plan (PLAN), archivo (ARCHIVE,
 * BC4) y reserva vencida (HOLD_LAPSED). Nunca generan cargo (C-AUS3: «Lote, candado, plan, archivo y reserva vencida
 * nunca generan cargo») y Reportes no los cuenta como cancelación tardía (C-REP+).
 */
export const SYSTEM_CANCEL_SOURCES = ["BLOCK", "PLAN", "ARCHIVE", "HOLD_LAPSED"] as const satisfies readonly CancelSource[];

/** Las únicas fuentes de una cancelación que puede llevar cargo: la cancela una persona (el staff o el paciente). */
export const FEE_CAPABLE_CANCEL_SOURCES = ["STAFF", "PATIENT_PORTAL", "PATIENT_LINK"] as const satisfies readonly CancelSource[];

/**
 * ¿Una cancelación con esta fuente puede llevar cargo por tardía? `UNKNOWN` NO: es el código viejo (o un UPDATE sin
 * fuente) y no se sabe quién canceló; ante la duda, sin cargo (fail-closed hacia el paciente). «Generar cargo» después
 * (STAFF_LATER) usa esta misma regla.
 */
export function feeCapableSource(source: CancelSource | null | undefined): boolean {
  return source != null && (FEE_CAPABLE_CANCEL_SOURCES as readonly string[]).includes(source);
}

/** C-REP+ / D-AUS-21: cuenta como cancelación (tardía si corresponde) toda fuente que no sea del sistema; `UNKNOWN` sí. */
export function lateCancelCountsInReports(source: CancelSource | null | undefined): boolean {
  return source != null && !(SYSTEM_CANCEL_SOURCES as readonly string[]).includes(source);
}

// ─── Caminos (§0.3 del diseño, re-verificado 14-nov) ────────────────────────────────────────────────────────────────

/**
 * Cada camino que cierra un turno y la fuente que estampa. La clave es el NOMBRE del camino (no la función: las
 * funciones se mueven); el comentario dice dónde está hoy. Un camino nuevo que cancele se suma acá y en `[AUS-CXL]`.
 */
export const CLOSE_PATH_SOURCE = {
  /** Drawer, Turnos del paciente, Inicio: `setBookingStatus` → `updateBooking` → `applyBookingUpdateInTx` (bookings-core). */
  "staff-status": "STAFF",
  /** Recepción / Sala «Ausente»: `markReceptionAction` (lib/bookings.ts). Solo NO_SHOW. */
  "reception-no-show": "STAFF",
  /** Reservas que se pagan con el candado: `cancelPaymentHoldsInTx` (lib/time-blocks.ts). */
  "payment-hold-block": "BLOCK",
  /** Candado del día: `applyDayLockImpl` (lib/time-blocks.ts). */
  "day-lock": "BLOCK",
  /** Holds por excepción de horario: `cancelBlockedHoldsInTx` (lib/practitioner-schedule.ts). */
  "schedule-exception": "BLOCK",
  /** Reintento del turnero con el horario ya bloqueado: `startPublicPayRetry` (lib/public-booking-retry-internal.ts). */
  "public-retry-blocked": "BLOCK",
  /** Replanificar: `replanInTx` (lib/plans-move-internal.ts). */
  "plan-replan": "PLAN",
  /** Futuros del plan: `applyFutureBookingsInTx` (lib/plans-lifecycle-internal.ts). */
  "plan-future": "PLAN",
  /** Futuros del plan con plata (P7-a, por `cancelBookingsInTx` y la escritura directa): `cancelPlanFutureWithMoneyInTx`. */
  "plan-future-money": "PLAN",
  /** Sesión del plan archivada: `archiveSessionsInTx` (lib/plans-edit-internal.ts). */
  "plan-session-archive": "PLAN",
  /** Portal con sesión (`who.via = "patient"`): `cancelPortalBookingInTx` (lib/portal-booking-cancel-internal.ts). */
  portal: "PATIENT_PORTAL",
  /** Link de gestión sin sesión (`who.via = "guest"`): el mismo `cancelPortalBookingInTx`. */
  "manage-link": "PATIENT_LINK",
  /** Reserva del turnero vencida: `releaseLapsedPublicHoldInTx` (lib/booking-lapsed-hold-internal.ts). */
  "hold-lapsed": "HOLD_LAPSED",
  /** Webhook, pago tardío de un hold (`cancel-lapsed`): lib/booking-copago-internal.ts. */
  "webhook-cancel-lapsed": "HOLD_LAPSED",
  /** Archivar (BC4, reservado). */
  archive: "ARCHIVE",
} as const satisfies Record<string, CancelSource>;
export type ClosePath = keyof typeof CLOSE_PATH_SOURCE;

/** Caminos que solo marcan Ausente (no cancelan). */
const NO_SHOW_ONLY: ReadonlySet<ClosePath> = new Set<ClosePath>(["reception-no-show"]);
/** Caminos que pueden marcar Ausente: el staff (drawer / Turnos / Inicio) y Recepción. El resto solo cancela. */
const CAN_NO_SHOW: ReadonlySet<ClosePath> = new Set<ClosePath>(["staff-status", "reception-no-show"]);

/**
 * AUS-CXL-H2: genérica, devuelve el literal de ESE camino (`closeSourceFor("day-lock")` es `"BLOCK"`), así
 * `cancelBookingsInTx` tipa `cancelSource` como fuente del sistema y una fuente con cargo no compila.
 */
export function closeSourceFor<P extends ClosePath>(path: P): (typeof CLOSE_PATH_SOURCE)[P] {
  return CLOSE_PATH_SOURCE[path];
}

/** Las fuentes que un lote del sistema (`cancelBookingsInTx`) puede estampar. */
export type SystemCancelSource = (typeof SYSTEM_CANCEL_SOURCES)[number];

/** El camino del paciente según `who.via` de `resolvePortalCancelWho` (portal con sesión o link de gestión). */
export function patientClosePath(via: "patient" | "guest"): "portal" | "manage-link" {
  return via === "guest" ? "manage-link" : "portal";
}

// ─── Parche del rastro ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Lo que el camino suma a su UPDATE de `Booking`, además de `status`. NUNCA trae la hora (`cancelledAt` / `noShowAt`).
 * Vacío cuando no hay transición a un estado cerrado (mismo estado, reactivar, completar): la base congela o limpia.
 */
export type CloseTrailPatch =
  | Record<string, never>
  | { cancelSource: CancelSource; cancelledByUserId: string | null }
  | { noShowByUserId: string | null };

/**
 * El parche del rastro de una transición `from → to` por `path`. `byUserId` = `UserProfile.id` de quien cierra (el staff,
 * el paciente con sesión) o null (invitado del link, sistema sin actor).
 *
 * Un camino que no puede cerrar con ese estado (el candado marcando Ausente, Recepción cancelando) es un bug del caller:
 * tira (el error no tiene PHI: solo el nombre del camino y el estado).
 */
export function closeTrailPatch(args: {
  from: BookingStatus;
  to: BookingStatus;
  path: ClosePath;
  byUserId: string | null;
}): CloseTrailPatch {
  const { from, to, path, byUserId } = args;
  if (from === to) return {};
  if (to === "CANCELLED") {
    if (NO_SHOW_ONLY.has(path)) throw new Error(`booking-close-logic: el camino ${path} no cancela`);
    return { cancelSource: CLOSE_PATH_SOURCE[path], cancelledByUserId: byUserId };
  }
  if (to === "NO_SHOW") {
    if (!CAN_NO_SHOW.has(path)) throw new Error(`booking-close-logic: el camino ${path} no marca Ausente`);
    return { noShowByUserId: byUserId };
  }
  return {};
}

/** ¿`from → to` reabre un turno cerrado? (C-AUS7: reactivar perdona el cargo PENDING o PAID por lo pagado.) */
export function isReactivation(from: BookingStatus, to: BookingStatus): boolean {
  return (from === "CANCELLED" || from === "NO_SHOW") && (to === "CONFIRMED" || to === "COMPLETED" || to === "PENDING");
}

/**
 * El instante del cierre para «Generar cargo» (C-AUS7): `noShowAt` si está Ausente, `cancelledAt` si está cancelado.
 * null = sin rastro (cerrado antes de M33, o un estado que no es de cierre): no se genera.
 */
export function closedAtOf(b: { status: BookingStatus; cancelledAt: Date | null; noShowAt: Date | null }): Date | null {
  if (b.status === "NO_SHOW") return b.noShowAt;
  if (b.status === "CANCELLED") return b.cancelledAt;
  return null;
}
