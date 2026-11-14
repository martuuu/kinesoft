/**
 * BC3 · AUS-POL (W1) · Tipos de la política de reserva EFECTIVA por profesional (C-AUS1, decisión 33, ADR-048).
 *
 * Client-safe (solo tipos; sin zod ni Prisma en runtime): lo importan el turnero, el portal, Configuración y Mi agenda para
 * mostrar la política (C-AUS10) sin arrastrar el resolver del server. Los literales y el zod de lo que se CONFIGURA
 * (`amountKind`, la vista de una versión) son de AUS-CFG en `lib/practitioner-booking-policy-types.ts`; la versión del
 * server con `Date` es de AUS-K en `lib/absence-fee-logic.ts`. Acá no se repiten: se importan como tipo.
 *
 * Herencia (C-AUS1, literal):
 *   - Plazo = `COALESCE(PractitionerBookingPolicy.x, Tenant.portalXMinMinutes)`. NULL = sin plazo: sin autogestión y sin
 *     tardías (D-AUS-6, D-AUS-13).
 *   - Seña = la del profesional EN BLOQUE (modo, tipo y monto) si `depositMode` no es NULL; si no, `BookingPaymentPolicy`.
 *     Cuenta (`useClinicAccount`) y nota de cancelación son SIEMPRE del consultorio (D-AUS-14).
 *   - Multa = `AbsenceFeeRule`: la versión del profesional que cubre el instante o, si no tiene, la del consultorio que lo
 *     cubre. Una versión del profesional `active = false` APAGA la multa para él (no cae a la del consultorio): «apagar =
 *     versión active=false; volver a heredar = cerrar la del profesional» (§B, (D)).
 */
import type { AbsenceFeeRuleVersion } from "@/lib/absence-fee-logic";
import type { PaymentPolicyInput } from "@/lib/booking-payment-policy-types";
import type { AbsenceFeeRuleView } from "@/lib/practitioner-booking-policy-types";

/** De dónde sale un valor efectivo. */
export type PolicyScope = "practitioner" | "clinic";

/**
 * La multa que rige HOY para un profesional (la que vería un turno creado ahora), o null = sin multa (no hay versión, o la
 * que rige está apagada). Es lo que muestran el aviso (C-AUS10) y Configuración; para un cargo concreto vale
 * `absenceRuleAtInTx` (versión de `Booking.createdAt` + la de hoy) + `resolveAbsenceRule` de AUS-K. La forma es la vista
 * de AUS-CFG (fechas ISO, cruza al cliente tal cual) + el cierre y de dónde sale.
 */
export type EffectiveAbsenceFee = AbsenceFeeRuleView & {
  /** ISO. Vigencia por INSTANTE, semiabierta: `effectiveFrom ≤ t < effectiveTo` (D-CF2-18, molde del reparto de M21). */
  effectiveTo: string | null;
  scope: PolicyScope;
};

/** La política del consultorio (lo que hereda un profesional sin override). */
export type ClinicBookingPolicy = {
  cancelMinMinutes: number | null;
  rescheduleMinMinutes: number | null;
  /** Sin fila de `BookingPaymentPolicy` = `DEFAULT_PAYMENT_POLICY` (OFF), como el turnero de hoy. */
  deposit: PaymentPolicyInput;
  /** La versión del consultorio que cubre hoy, si está activa. */
  absenceFee: EffectiveAbsenceFee | null;
};

/** Política EFECTIVA de un profesional (C-AUS1). La salida de `effectiveBookingPolicy`. */
export type EffectiveBookingPolicy = {
  practitionerId: string;
  cancelMinMinutes: number | null;
  rescheduleMinMinutes: number | null;
  /**
   * Seña efectiva con la forma de `PaymentPolicyInput` (se pasa tal cual a `decideOnlineCharge` / `quoteOnlineCharge`).
   * `mode` OFF = el profesional no cobra seña aunque el consultorio sí (y al revés: consultorio OFF + profesional REQUIRED
   * cobra, §G-6).
   */
  deposit: PaymentPolicyInput;
  absenceFee: EffectiveAbsenceFee | null;
  /** true = ese valor sale del consultorio (para «Usar la del consultorio» en Mi agenda / Configuración). */
  inherits: { cancel: boolean; reschedule: boolean; deposit: boolean; absenceFee: boolean };
};

/**
 * Resultado del resolver para N profesionales en UNA sentencia. `byPractitioner` trae solo los ids que son del consultorio
 * (un id ajeno no aparece: `tenantId` a mano en el where).
 */
export type BookingPolicySet = {
  clinic: ClinicBookingPolicy;
  byPractitioner: ReadonlyMap<string, EffectiveBookingPolicy>;
};

/**
 * Las dos versiones que mira un cargo (C-AUS1): la que cubre `Booking.createdAt` y la de hoy, cada una ya resuelta
 * (profesional > consultorio, hueco = consultorio). Se pasan a `resolveAbsenceRule({ versions: absenceRuleVersions(r), … })`
 * de `lib/absence-fee-logic.ts`: elegir entre estas dos da lo mismo que elegir entre todas (la del profesional que cubre un
 * instante ya habría salido para ese instante).
 */
export type AbsenceRuleAt = {
  atVersion: AbsenceFeeRuleVersion | null;
  nowVersion: AbsenceFeeRuleVersion | null;
};

/** Aviso de la política al paciente (C-AUS10): líneas listas para mostrar, sin servicio ni diagnóstico. */
export type BookingPolicyNotice = {
  lines: string[];
};
