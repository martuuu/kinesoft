/**
 * Booking overlap capacity — pure, framework-free, unit-testable
 * (docs/TESTING.md capa 1).
 *
 * `Service.maxConcurrent` decides how many patients may share a time window:
 *   - null / undefined  → UNLIMITED. Overlaps are the norm — a kinesiólogo
 *     attends several patients in parallel in one franja. Never blocks.
 *   - 1                 → single-occupancy (osteopatía: uno por horario).
 *   - N                 → up to N simultaneous.
 *
 * These are the ONLY two axes of the booking-overlap rule, kept here so the
 * decision is testable without a DB and shared by every create/update/batch
 * path in `lib/bookings.ts` and the public turnero.
 */

/**
 * Given how many existing (non-cancelled, SAME-service) turnos already overlap
 * the new one, would adding one more exceed the service's capacity?
 *
 * Adding the new turno makes the concurrency `overlapCount + 1`, so it is
 * blocked when `overlapCount + 1 > maxConcurrent`, i.e. `overlapCount >=
 * maxConcurrent`. Unlimited (`null`) never blocks.
 */
export function overlapBlocks(
  overlapCount: number,
  maxConcurrent: number | null | undefined
): boolean {
  if (maxConcurrent == null) return false; // unlimited → overlaps allowed freely
  return overlapCount >= maxConcurrent;
}

export type PatientDayStatus = "overlap" | "same-day" | null;

/**
 * Patient-level guard for a NEW turno — orthogonal to the professional's
 * capacity (`overlapBlocks`). A patient can't be in two places at once, and a
 * *second* turno the same day is intentional but worth a confirmation.
 *
 * Given the patient's OTHER non-cancelled turnos on the SAME AR day (across all
 * professionals) and the new turno's `[newStart, newEnd)` window:
 *   - "overlap"  → the new turno overlaps one the patient already has → hard stop.
 *   - "same-day" → they share the day but none overlaps → soft confirm.
 *   - null       → no other turno that day → create freely.
 *
 * Pure so the rule is unit-testable without a DB (docs/TESTING.md capa 1); the
 * caller owns the day-window query + the "exclude the row being edited" filter.
 */
export function patientDayStatus(
  sameDayTurnos: ReadonlyArray<{ scheduledFor: Date; durationMin: number }>,
  newStart: Date,
  newEnd: Date
): PatientDayStatus {
  if (sameDayTurnos.length === 0) return null;
  const overlaps = sameDayTurnos.some(
    (t) =>
      t.scheduledFor < newEnd &&
      new Date(t.scheduledFor.getTime() + t.durationMin * 60_000) > newStart
  );
  return overlaps ? "overlap" : "same-day";
}

/**
 * Plazo para PAGAR una reserva pública con cobro obligatorio: la «pasarela de pago».
 *
 * Historia: 30 min desde el 30-sep (decisión del dueño). CF4 (E2, decisión 16 de Martin, 09-nov: «el turno no se
 * reserva sin pagar… arranca la "Pasarela de pago" que le da 15 min para pagar») → 15 min. La preferencia de Mercado
 * Pago vence con este plazo (`turneroChargeExpiresAt`) y el webhook confirma solo si MP aprobó el pago dentro de él
 * (`paidWithinHold`, con 2 min de tolerancia de reloj). Sin cron ni migración: se aplica al calcular.
 *
 * NO es lo que retiene el cupo: eso es `PUBLIC_HOLD_CAPACITY_MS` (este plazo + el margen de abajo).
 */
export const PENDING_PUBLIC_HOLD_MS = 15 * 60_000;

/**
 * CF4 (E2): margen invisible para el paciente que el horario sigue retenido DESPUÉS de los 15 min de la pasarela. Un
 * pago aprobado en el minuto 14 puede notificarse minutos después (MP reintenta el webhook, el paciente tarda en volver
 * a `/ok`): sin margen, otro paciente o el staff tomaban el horario en el medio y el pago a tiempo terminaba «fuera de
 * término» (sin turno, a reintegrar). Solo entra en el CUPO (`publicHoldExpired` / `isHoldingCapacity`), nunca en la
 * ventana de pago (`paidWithinHold`): el paciente ve 15 min y pagar en el minuto 20 no confirma.
 */
export const PUBLIC_HOLD_CONFIRM_GRACE_MS = 10 * 60_000;

/** Lo que una reserva pública impaga retiene el cupo: la pasarela (15) + el margen de confirmación (10) = 25 min. */
export const PUBLIC_HOLD_CAPACITY_MS = PENDING_PUBLIC_HOLD_MS + PUBLIC_HOLD_CONFIRM_GRACE_MS;

/**
 * CF4 (E2): ¿sigue abierta la pasarela de pago de esta reserva? Inclusivo, como el cupo: a los 15 min justos todavía se
 * puede pagar. Lo usan el reintento («Intentar de nuevo» de `/failed` y `/pending`, el replay del wizard) y la cuenta
 * regresiva «Te quedan N min para pagar». Puro, `now` del caller.
 */
export function publicPaymentWindowOpen(createdAt: Date, now: Date): boolean {
  return now.getTime() - createdAt.getTime() <= PENDING_PUBLIC_HOLD_MS;
}

/**
 * «Te quedan N min para pagar»: minutos enteros hacia arriba (con 30 s quedan «1 min», nunca «0 min»: con la pasarela
 * cerrada la página ya no muestra el reintento). Acá y no en `public-booking-payment.ts` para que `/booking/[id]/*` no
 * arrastre el comprobante de MP a su bundle.
 */
export function payMinutesLeft(remainingMs: number): number {
  return Math.max(1, Math.ceil(remainingMs / 60_000));
}

/** Milisegundos que le quedan a la pasarela (0 si ya se cerró). */
export function publicPaymentRemainingMs(createdAt: Date, now: Date): number {
  return Math.max(0, createdAt.getTime() + PENDING_PUBLIC_HOLD_MS - now.getTime());
}

/**
 * Formato de key de la reserva pública ACTUAL (A2b-S-pub):
 * `pub:<tenantId>:<uuid del wizard>` — exactamente dos `:`.
 */
const PUBLIC_KEY_RE = /^pub:[^:]+:[^:]+$/;
/**
 * Formato de key de la reserva pública PRE-A2 (la que ya está en prod):
 * `<tenantId>:<practitionerId>:<ISO del turno>:<patientId>` (a550972). El
 * último segmento tiene que ser el `patientId` de la fila.
 */
const LEGACY_PUBLIC_KEY_RE = /^[^:]+:[^:]+:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z:([^:]+)$/;

/**
 * ¿Esta fila la creó el turnero público? Se decide por la `idempotencyKey`,
 * que ningún write de la recepción puede imitar:
 *   - agenda (createBooking): UUID del modal o 32 hex al azar, sin `:`; una key
 *     de cliente con prefijo `pub:` se descarta (lib/bookings.ts), y además
 *     `pub:<cuid>:<uuid>` no entra en el tope de 64 caracteres;
 *   - batch: `<base>:<ISO>` — termina en la fecha, nunca en un patientId, y
 *     tiene más de dos `:`;
 *   - agenda PRE-af74e2c: usaba el MISMO formato determinístico que la pública
 *     vieja (`tenant:prof:ISO:identity`). Con paciente nacía CONFIRMED y la
 *     agenda no vuelve un turno a PENDING (BookingUpdate ya no lo acepta), así
 *     que solo podría confundirse una fila que alguien pasó a PENDING a mano
 *     antes de A2: el precheck de prod lo cuenta (ver reporte de A2-fix). Con
 *     guest la identity es el email/teléfono, no un patientId → no matchea.
 * Exige además paciente: la reserva pública siempre crea o vincula ficha (H4).
 */
export function isPublicReservation(b: {
  idempotencyKey: string;
  patientId: string | null;
}): boolean {
  if (b.patientId == null) return false;
  if (PUBLIC_KEY_RE.test(b.idempotencyKey)) return true;
  const legacy = LEGACY_PUBLIC_KEY_RE.exec(b.idempotencyKey);
  return legacy != null && legacy[1] === b.patientId;
}

/**
 * ¿Este turno (no cancelado) sigue ocupando cupo en `now`?
 *
 * Contrato (lo consumen create/update/batch/suggestNextFreeSlot de
 * `lib/bookings.ts`, el turnero público y el webhook de MP; el caller ya
 * filtró `status != CANCELLED` en la query y trae `idempotencyKey` en el select):
 *   - Deja de contar SOLO la reserva pública impaga y vencida:
 *     `isPublicReservation` (por la key, ver arriba) && `status === "PENDING"`
 *     && `paymentStatus ∈ {UNPAID, FAILED}` && `createdAt` quedó hace MÁS de
 *     `PUBLIC_HOLD_CAPACITY_MS` (CF4: 15 de pasarela + 10 de margen = 25 min;
 *     exactamente 25 min todavía sostiene).
 *   - Todo lo demás sostiene el cupo, incluido un CANCELLED que llegara igual
 *     (ese filtro es del caller, no de acá).
 *
 * Por qué la key y no solo `patientId != null` (fix de la revisión de A2):
 * el turno GUEST de la recepción también nace PENDING/UNPAID, y bastaba
 * asignarle paciente desde el drawer (o destildar el copago de un PENDING viejo)
 * para que quedara idéntico a una reserva pública: dejaba de contar para el
 * cupo y se rotulaba "vencida". Ante la duda el predicado RETIENE: una key
 * desconocida nunca libera cupo.
 *
 * FAILED cuenta igual que UNPAID (A2b): una tarjeta rechazada deja el turno
 * PENDING/FAILED y, si solo venciera UNPAID, retenía el cupo para siempre.
 *
 * Puro y sin reloj propio: `now` lo pasa el caller (tests en TZ=UTC).
 */
export function isHoldingCapacity(
  b: {
    status: string;
    paymentStatus: string;
    createdAt: Date;
    patientId: string | null;
    idempotencyKey: string;
  },
  now: Date
): boolean {
  return !publicHoldExpired({ ...b, publicReservation: isPublicReservation(b) }, now);
}

/**
 * ¿Es una reserva pública todavía impaga (PENDING + UNPAID/FAILED)? La mitad
 * "sin reloj" de `isHoldingCapacity`, con el discriminante ya resuelto
 * (`publicReservation`): la agenda la usa para rotular sin recibir la key.
 */
export function isUnpaidPublicPending(b: {
  status: string;
  paymentStatus: string;
  publicReservation: boolean;
}): boolean {
  return (
    b.publicReservation &&
    b.status === "PENDING" &&
    (b.paymentStatus === "UNPAID" || b.paymentStatus === "FAILED")
  );
}

/**
 * Reserva pública impaga cuyo plazo de cupo ya pasó (no retiene cupo). CF4 (E2): el plazo es
 * `PUBLIC_HOLD_CAPACITY_MS` (pasarela de 15 + margen de 10), no los 15 de la pasarela.
 */
export function publicHoldExpired(
  b: { status: string; paymentStatus: string; publicReservation: boolean; createdAt: Date },
  now: Date
): boolean {
  return isUnpaidPublicPending(b) && now.getTime() - b.createdAt.getTime() > PUBLIC_HOLD_CAPACITY_MS;
}

/**
 * CF4 (E2, decisión 16 de Martin): «reserva temporal vencida sin pago = no existe». El predicado ÚNICO de qué filas
 * NO se muestran en agenda, Mes, Ocupación, turnos de la ficha, portal ni ICS: la reserva pública impaga (PENDING +
 * UNPAID/FAILED, key del turnero) que ya no retiene el cupo. Es exactamente `!isHoldingCapacity` (el mismo plazo de
 * 25 min): mientras el horario esté retenido la reserva se ve como «Pendiente de pago»; cuando el horario se libera,
 * desaparece. La fila queda en la base (rastro del intento y de su cobro).
 *
 * Su par para las consultas es `notLapsedPublicHoldWhere` / `notLapsedPublicHoldSql` (`lib/booking-visibility.ts`):
 * mismas condiciones, con la key por prefijo `pub:` (ver allí por qué es equivalente).
 *
 * Un pago que llega fuera de término deja el turno CANCELLED (H-MPW-1), así que no cae acá: se ve como cancelado.
 */
export function isLapsedPublicHold(
  b: { status: string; paymentStatus: string; createdAt: Date; patientId: string | null; idempotencyKey: string },
  now: Date
): boolean {
  return !isHoldingCapacity(b, now);
}
