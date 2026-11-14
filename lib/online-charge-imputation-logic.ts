/**
 * [CF5-K] Reglas puras de la imputación de un cobro online a otro turno y de su reintegro (CF5, `cf5-design-mon.md`
 * §3.1; decisiones D-CF5-2..8, confirmadas por Martin el 10-nov: imputación exacta y parcial, siempre al mismo
 * profesional; reintegro por el dueño de la cuenta, siempre total).
 *
 * Por qué fuera del server: la UI (UIM: drawer «Imputar», botón «Reintegrar») habilita y explica con estas mismas
 * funciones, y el server (IMP/ACT) las vuelve a correr con los hechos leídos BAJO LOCK. Si fueran dos copias, el botón
 * y la action divergirían (el mismo cuidado que `canCollectCopago`). Puro y client-safe: sin DB, sin red, sin
 * `@prisma/client`; los estados van como string (como `lib/online-charge-logic.ts`).
 *
 * Lo que NO decide esto: que el destino sea del mismo paciente y profesional lo frena además el guard de M26 (P0001) y
 * la FK compuesta (23503); que no haya dos imputaciones, el guard. Esto es la primera barrera y el copy, no la única.
 */
import { remainingOf, type ChargeStatus } from "@/lib/online-charge-logic";
import { IMPUTE_COPY, REFUND_COPY } from "@/lib/online-payments-copy";
import type { Capability } from "@/lib/capabilities";

const isCents = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n);
const DISPUTED: ReadonlySet<string> = new Set(["in_mediation", "charged_back"]);

// ── Origen (D-CF5-4) ────────────────────────────────────────────────────────────────────────────────────────────────

export type ImputationSourceFacts = {
  status: ChargeStatus;
  imputedBookingId: string | null;
  /** El turno de origen (`bookingId`); null = link FREE sin turno. */
  source: { status: string; paymentStatus: string; copagoPaymentMethod: string | null; copagoCollectedById: string | null } | null;
  mpStatus: string | null;
  /** máx. attempts[].refundedCents (F4) */
  refundedCents: number;
  refundState: "requested" | "failed" | null;
  /**
   * PP-W2 fixer (A1): `chargeFlagsOf(...).portalRefundOpen`. Un reintegro del portal sin agotar lo re-postea el cron
   * aunque esté `failed`: bloquea como `refund-pending`. Obligatorio a propósito (sin valor no compila: nadie lo olvida).
   */
  portalRefundOpen: boolean;
  /**
   * H-STAFF3-1 (integrador de W4): `OnlineCharge.programId` (M28). Un pago del plan no tiene turno propio: su plata se
   * reparte entre los turnos del plan por `OnlineChargeAllocation`. Obligatorio, como `portalRefundOpen`.
   */
  programId: string | null;
  /**
   * BC3 (M33, C-AUS8): `OnlineCharge.feeId` no nulo = el link de un cargo por ausencia. Nunca se imputa (CHECK
   * `OnlineCharge_fee_shape_check`: sin turno, sin plan y sin imputación). Opcional: sin el dato, un link FREE sigue como
   * antes y la base lo frena con 23514.
   */
  feeLink?: boolean;
  /**
   * BC3 (M33, C-AUS2 «fee-applied»): el turno de origen tiene un cargo vivo (PENDING o PAID) con `depositAppliedCents > 0`,
   * es decir, un cargo que consume lo pagado de antemano. Mientras exista, lo pagado queda retenido: no se imputa (el guard
   * de M33 lo rechaza con P0001) ni se reintegra (`refundBlocker`). Perdonar el cargo lo libera. Opcional para no romper a
   * los lectores de antes de BC3 (los tests y la portada del portal): sin el dato = sin cargo, y la base es la red.
   */
  feeApplied?: boolean;
};

/**
 * Copy de «fee-applied» (C-AUS2). COPIADO de `BOOKING_FEE_COPY.feeApplied` (`lib/booking-fees-types.ts`) y no importado:
 * ese módulo trae zod, y este lo importan módulos que bajan al cliente del portal. `[AUS-MP4k]` fija que son iguales.
 */
export const FEE_APPLIED_COPY = "Lo pagado está retenido por un cargo por ausencia: perdonalo antes de imputarlo o reintegrarlo.";
/** El link de un cargo por ausencia (C-AUS8) no se imputa a otro turno: si sobra, se reintegra (D-AUS-17). */
export const FEE_LINK_NOT_IMPUTABLE_COPY = "El pago de un cargo por ausencia no se imputa a otro turno. Si hace falta, reintegralo.";

export type ImputationBlocker =
  | "plan-charge"
  | "fee-link"
  | "not-paid"
  | "already-imputed"
  | "source-live"
  | "source-collected"
  | "fee-applied"
  | "disputed"
  | "partial-refund"
  | "refund-pending";

/**
 * ¿Se puede mover este pago a otro turno? `null` = sí. Precedencia = el orden del union (lo primero que hay que
 * resolver):
 * - `plan-charge`: un pago del plan (`programId`) nunca se imputa a un turno (ya cubre los turnos del plan por las
 *   asignaciones de M28). Sin esto la action llegaba al UPDATE y el CHECK `OnlineCharge_program_shape_check` lo rechazaba
 *   con 23514 → error genérico (F11 del diseño de PLANPAY, H-STAFF3-1). Va primero: ningún otro motivo aplica;
 * - `not-paid`: solo un cobro PAID (el guard de M26 exige lo mismo, y no cambiar el estado en el mismo UPDATE);
 * - `already-imputed`: la imputación es write-once (D-CF5-5: un error se corrige reintegrando);
 * - `source-live`: el turno de origen tiene que estar CANCELLED o NO_SHOW (un pago de un turno vigente es de ese turno);
 * - `source-collected`: el origen se cobró EN EL CONSULTORIO (con quién cobró, o con otro medio que Mercado Pago). Pasa
 *   con la seña de un turno que después se cobró entero a mano: imputar la seña sumaría plata que el paciente ya pagó
 *   dos veces; lo que corresponde es reintegrarla (F9). PAID por Mercado Pago sin quién cobró es el `mark-paid` del
 *   propio cobro (D-CF4-8 / D-CF5-1) y sí se puede mover (IMP le hace `unmark-paid`);
 * - `disputed`: reclamo abierto en MP (mediación o contracargo): la plata puede volver sola;
 * - `partial-refund`: MP informa un reintegro parcial como `approved` sin transición (F4): el cobro sigue PAID pero ya
 *   no vale su `amountCents`; Caja, Ingresos y Facturación suman `amountCents` (TP-D25), así que no se imputa;
 * - `refund-pending`: hay un reintegro pedido que MP todavía no confirmó. Uno que FALLÓ no bloquea: la plata sigue en
 *   la cuenta del consultorio. SALVO que lo haya pedido el portal y no esté agotado (`portalRefundOpen`, A1 del revisor
 *   de PP-W2): ése lo vuelve a pedir el cron solo, así que la plata todavía se va.
 *
 * BC3 (M33):
 * - `fee-link`: el pago de un cargo por ausencia (`feeId`) nunca se imputa (forma de M33). Va después de `plan-charge`
 *   (los dos son identidad del cobro, y un cobro no es las dos cosas: CHECK de forma);
 * - `fee-applied` (C-AUS2): el origen tiene un cargo vivo que consume lo pagado. Va después de los motivos del origen
 *   (vivo, cobrado a mano) y antes de reclamo / parcial / en curso: perdonar el cargo es lo primero que lo destraba.
 */
export function imputationBlocker(s: ImputationSourceFacts): ImputationBlocker | null {
  if (s.programId) return "plan-charge";
  if (s.feeLink === true) return "fee-link";
  if (s.status !== "PAID") return "not-paid";
  if (s.imputedBookingId) return "already-imputed";
  if (s.source) {
    if (s.source.status !== "CANCELLED" && s.source.status !== "NO_SHOW") return "source-live";
    const byHand =
      s.source.paymentStatus === "PAID" && (s.source.copagoPaymentMethod !== "MERCADO_PAGO" || s.source.copagoCollectedById !== null);
    if (byHand) return "source-collected";
  }
  if (s.feeApplied === true) return "fee-applied";
  if (s.mpStatus && DISPUTED.has(s.mpStatus)) return "disputed";
  // Un valor basura (no entero / negativo) no es «sin reintegro»: fail closed.
  if (!isCents(s.refundedCents) || s.refundedCents !== 0) return "partial-refund";
  if (s.refundState === "requested" || s.portalRefundOpen) return "refund-pending";
  return null;
}

// ── Destino (D-CF5-3) ───────────────────────────────────────────────────────────────────────────────────────────────

export type ImputationTargetFacts = {
  id: string;
  patientId: string | null;
  practitionerId: string;
  status: string;
  paymentStatus: string;
  /** Un `Payment` legado PAID o AUTHORIZED del turno. */
  legacyPaid: boolean;
  /** Un cobro online AUTHORIZED (efectivo) sobre el turno. */
  inFlight: boolean;
  resolvedCopagoCents: number;
  onlineDepositCents: number;
};

export type TargetBlocker =
  | "same-booking"
  | "other-patient"
  | "other-practitioner"
  | "not-live"
  | "already-paid"
  | "in-flight"
  | "nothing-owed";

/**
 * ¿Este turno puede recibir el pago? `null` = sí.
 * - mismo paciente y mismo profesional (D-CF5-6, decisión de Martin): un pago a la cuenta de un profesional no cubre el
 *   turno de otro; si es de otro, se reintegra y el paciente reserva con ese profesional;
 * - CONFIRMED o COMPLETED: una reserva PENDING del turnero queda afuera (imputar sería confirmarla, y eso pide los
 *   locks de agenda); CANCELLED/NO_SHOW no tienen nada que cobrar;
 * - copago UNPAID o FAILED, sin `Payment` legado ni pago de Mercado Pago en proceso (cobrar dos veces);
 * - y que falte algo (`remainingOf`, la misma cuenta que «Por cobrar»).
 */
export function targetBlocker(
  charge: { bookingId: string | null; patientId: string; practitionerId: string },
  t: ImputationTargetFacts
): TargetBlocker | null {
  if (charge.bookingId != null && t.id === charge.bookingId) return "same-booking";
  if (t.patientId == null || t.patientId !== charge.patientId) return "other-patient";
  if (t.practitionerId !== charge.practitionerId) return "other-practitioner";
  if (t.status !== "CONFIRMED" && t.status !== "COMPLETED") return "not-live";
  if (t.paymentStatus === "AUTHORIZED" || t.inFlight) return "in-flight";
  if (t.legacyPaid || (t.paymentStatus !== "UNPAID" && t.paymentStatus !== "FAILED")) return "already-paid";
  if (remainingOf(t) <= 0) return "nothing-owed";
  return null;
}

/**
 * Cuánto del turno cubre el pago (D-CF5-2: sin excedente; no hay «saldo a favor» fuera de los planes).
 * - `exact`: lo cubre entero → el turno queda PAID por Mercado Pago (`imputedKind` FULL);
 * - `partial`: cubre una parte → cuenta como seña (`imputedKind` DEPOSIT; el trigger de M26 la suma a
 *   `onlineDepositCents`) y queda `afterCents` por cobrar;
 * - `excess`: el pago supera lo que falta → no se imputa (se reintegra). `afterCents` = lo que falta hoy, sin cambios.
 * Un monto o un saldo que no son centavos enteros > 0 → `excess` (fail closed: nunca se imputa algo que no sale limpio).
 */
export function imputationFit(
  amountCents: number,
  remainingCents: number
):
  | { fit: "exact"; imputedKind: "FULL"; afterCents: 0 }
  | { fit: "partial"; imputedKind: "DEPOSIT"; afterCents: number }
  | { fit: "excess"; imputedKind: null; afterCents: number } {
  const remaining = isCents(remainingCents) && remainingCents > 0 ? remainingCents : 0;
  if (!isCents(amountCents) || amountCents <= 0 || remaining === 0 || amountCents > remaining) {
    return { fit: "excess", imputedKind: null, afterCents: remaining };
  }
  if (amountCents === remaining) return { fit: "exact", imputedKind: "FULL", afterCents: 0 };
  return { fit: "partial", imputedKind: "DEPOSIT", afterCents: remaining - amountCents };
}

/** Copy de cada motivo por el que no se imputa (IMPUTE_COPY, literal de §3.1). Los del destino sin texto propio = «ya no está por cobrar». */
export function imputationBlockerCopy(r: ImputationBlocker | TargetBlocker | "excess" | "stale"): string {
  switch (r) {
    case "plan-charge":
      return IMPUTE_COPY.planCharge;
    case "fee-link":
      return FEE_LINK_NOT_IMPUTABLE_COPY;
    case "fee-applied":
      return FEE_APPLIED_COPY;
    case "not-paid":
      return IMPUTE_COPY.notPaid;
    case "already-imputed":
      return IMPUTE_COPY.alreadyImputed;
    case "source-live":
      return IMPUTE_COPY.sourceLive;
    case "source-collected":
      return IMPUTE_COPY.sourceCollected;
    case "disputed":
      return IMPUTE_COPY.disputed;
    case "partial-refund":
      return IMPUTE_COPY.partialRefund;
    case "refund-pending":
      return IMPUTE_COPY.refundPending;
    case "other-practitioner":
      return IMPUTE_COPY.otherPractitioner;
    case "in-flight":
      return IMPUTE_COPY.inFlight;
    case "excess":
      return IMPUTE_COPY.excess;
    case "stale":
      return IMPUTE_COPY.stale;
    case "same-booking":
    case "other-patient":
    case "not-live":
    case "already-paid":
    case "nothing-owed":
      return IMPUTE_COPY.notLive;
  }
}

// ── Reintegro (D-CF5-7) ─────────────────────────────────────────────────────────────────────────────────────────────

export type RefundPermission = { kind: "allowed"; stepUp: boolean } | { kind: "owner-only"; owner: "practitioner" | "clinic-owner" } | null;

/**
 * Quién reintegra (D-CF5-7, decisión de Martin: el dueño de la cuenta, porque la plata sale de SU Mercado Pago):
 * - soporte nunca (no tiene `billing.*` y además no mueve plata ajena) → null;
 * - quien no puede cobrar ese turno (`canCollectCopago` con el profesional del cobro) ni lo ve → null;
 * - cuenta de un PROFESIONAL: solo ese profesional (sin step-up: es su cuenta, como conectarla); el resto
 *   (Secretaría, Titular, co-titular) ve «Lo reintegra <profesional>…» (`owner-only`);
 * - cuenta del CONSULTORIO: el Titular principal (`account.owner`; el co-titular no lo tiene) con verificación en dos
 *   pasos, igual que conectar o desconectar esa cuenta (`lib/mp-connect-actions.ts`); el resto, `owner-only`.
 */
export function refundPermission(o: {
  support: boolean;
  caps: ReadonlySet<Capability>;
  actorPractitionerId: string | null;
  chargePractitionerId: string;
  account: { kind: "PRACTITIONER" | "CLINIC"; practitionerId: string | null };
}): RefundPermission {
  if (o.support) return null;
  // = canCollectCopago (lib/capabilities.ts) inline: este módulo es client-safe y capabilities trae el mapa de roles.
  const collects =
    o.caps.has("billing.collect") ||
    (o.caps.has("billing.collectOwn") && o.actorPractitionerId != null && o.actorPractitionerId === o.chargePractitionerId);
  if (!collects) return null;
  if (o.account.kind === "PRACTITIONER") {
    const owner = o.account.practitionerId != null && o.actorPractitionerId === o.account.practitionerId;
    return owner ? { kind: "allowed", stepUp: false } : { kind: "owner-only", owner: "practitioner" };
  }
  return o.caps.has("account.owner") ? { kind: "allowed", stepUp: true } : { kind: "owner-only", owner: "clinic-owner" };
}

/**
 * `plan-consumed` (PP, H-PPA-2): solo lo devuelve `beginChargeRefundInTx` para un pago del plan con sesiones ya
 * realizadas o cobradas (`planRefundCheckInTx`, mira el estado de los turnos bajo lock); `refundBlocker` (que solo ve el
 * cobro) nunca lo devuelve.
 */
export type RefundBlocker = "not-paid" | "already-refunded" | "fee-applied" | "disputed" | "refund-pending" | "plan-consumed";

/**
 * CF5 ZA-1: a partir de cuánto un reintegro pedido desde la app y todavía `requested` se puede volver a pedir. El POST
 * a MP sale DESPUÉS del commit que marca `requested` (`beginChargeRefundInTx` → `refundChargeAfterCommit`): si la
 * función muere en el medio (timeout o redeploy de Vercel), o MP lo aceptó y se perdió el webhook con el consumidor
 * en 503, el cobro quedaba PAID «en curso» para siempre, sin botón y sin proceso que lo destrabe. 15 min = holgado
 * contra el ciclo normal (POST + consumidor tardan segundos; el webhook de MP, minutos como mucho).
 */
export const REFUND_REQUEST_STALE_MS = 15 * 60_000;

/** ¿El pedido `requested` ya es viejo? Sin `now` o sin fecha legible → no (fail closed: sigue «en curso»). */
export function refundRequestStale(requestedAt: string | null | undefined, now: Date | null | undefined): boolean {
  if (!now || !requestedAt) return false;
  const at = Date.parse(requestedAt);
  return Number.isFinite(at) && now.getTime() - at > REFUND_REQUEST_STALE_MS;
}

/**
 * ¿Se puede pedir el reintegro? `null` = sí. Siempre TOTAL (D-CF5-7: Caja, Ingresos y Facturación suman `amountCents`
 * de los PAID, TP-D25; un parcial dejaría esos números mal). Un reintegro que falló se puede reintentar: la clave de
 * idempotencia es la misma (`kinesoft-refund-<id>`), así que MP no devuelve dos veces.
 *
 * CF5 ZA-1: un `requested` de más de `REFUND_REQUEST_STALE_MS` también se puede reintentar, con la MISMA clave: si MP ya
 * lo había hecho devuelve el mismo reintegro (o `already_refunded`) y el consumidor cierra el cobro; nunca hay dos.
 * Solo el reintegro: `imputationBlocker` sigue en `refund-pending` (la plata pudo haber vuelto).
 *
 * BC3 (C-AUS2): `feeApplied` = el turno efectivo del cobro tiene un cargo vivo que consume lo pagado (lo lee el caller
 * bajo el lock del turno). Mientras exista, la seña queda retenida: no se reintegra (perdonar el cargo la libera). La
 * base NO lo frena en el reintegro (MP devuelve la plata igual): esta es la barrera, en la vista, en la action y bajo
 * lock en `beginChargeRefundInTx`. Opcional: sin el dato, como antes (el link del cargo y los cobros sin turno nunca
 * lo tienen).
 */
export function refundBlocker(o: {
  status: ChargeStatus;
  mpStatus: string | null;
  refundState: "requested" | "failed" | null;
  requestedAt?: string | null;
  now?: Date | null;
  feeApplied?: boolean;
}): RefundBlocker | null {
  if (o.status === "REFUNDED") return "already-refunded";
  if (o.status !== "PAID") return "not-paid";
  if (o.feeApplied === true) return "fee-applied";
  if (o.mpStatus && DISPUTED.has(o.mpStatus)) return "disputed";
  if (o.refundState === "requested" && !refundRequestStale(o.requestedAt, o.now)) return "refund-pending";
  return null;
}

/** Copy de cada motivo por el que no se reintegra. */
export function refundBlockerCopy(r: RefundBlocker): string {
  switch (r) {
    case "not-paid":
      return IMPUTE_COPY.notPaid;
    case "already-refunded":
      return REFUND_COPY.alreadyRefunded;
    case "fee-applied":
      return FEE_APPLIED_COPY;
    case "disputed":
      return IMPUTE_COPY.disputed;
    case "refund-pending":
      return IMPUTE_COPY.refundPending;
    case "plan-consumed":
      return REFUND_COPY.planConsumed;
  }
}

