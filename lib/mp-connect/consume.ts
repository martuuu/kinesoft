import "server-only";
import { NotificationKind, Prisma } from "@prisma/client";
// Webhook sin Actor → canal service (BYPASSRLS, como la rama legada). `tenantId` A MANO en cada WHERE: es la única barrera.
import { prismaService } from "@/lib/db";
import { mpConnectMode } from "@/lib/env";
import { formatARS } from "@/lib/format";
import { ONLINE_PAYMENT_NOTIFICATION_COPY } from "@/lib/online-payments-copy";
import { logger } from "@/lib/logger";
import { isHoldingCapacity } from "@/lib/booking-capacity";
import { afterBookingsCommitted } from "@/lib/booking-events-internal";
import { notifyTenantOwners } from "@/lib/notifications-internal";
import { notifyPractitionerOfOnlineBooking } from "@/lib/booking-pro-notify-internal";
import { applyOnlineChargeToBookingInTx } from "@/lib/booking-copago-internal";
import { lockAgendaKeysMany } from "@/lib/booking-cap-lock";
import {
  lateConfirmLockKeys,
  lateConfirmVerdictInTx,
  sameLateConfirmWindow,
  type LateConfirmWindow,
} from "@/lib/booking-late-confirm-internal";
import { findAccountByWebhookRef } from "@/lib/mp-connect/accounts-internal";
import {
  expirePreferencesBestEffort,
  mpExpirePreference,
  withAccountToken,
  type MpAccountRef,
  type MpRefreshSource,
} from "@/lib/mp-connect/account-client";
import { mpFetch, type MpFetchResult } from "@/lib/mp-connect/http";
import { slotBlockedInTx } from "@/lib/slot-holds-internal";
import { effectiveBookingSql, effectiveKindSql } from "@/lib/online-charge-effective-sql";
import { parsePortalChargeKey } from "@/lib/portal-payments-logic";
import type { BookingChangeRef } from "@/lib/booking-events-internal";
import { auditInTx } from "@/lib/audit";
import { paidOnlinePatch, refundWaivePatch } from "@/lib/absence-fee-logic";
import { bookingFeeConcept } from "@/lib/booking-fee-message-logic";
import { BOOKING_FEE_AUDIT, type BookingFeeAuditPayload } from "@/lib/booking-fees-types";
import {
  PLAN_PAYMENT_NOTICE,
  lockPlanMoneyInTx,
  recheckPlanCoverageInTx,
  settlePlanChargeInTx,
} from "@/lib/plan-payments-internal";
import { settlePlanDepositForPlanChargeInTx, type PlanDepositLockRow } from "@/lib/plan-deposit-settle-internal";
// Ciclo de imports a propósito (solo llamadas en tiempo de ejecución, nada en el top-level): el reintegro pedido desde
// la app entra por este consumidor, y este dispara el reintegro automático de duplicados.
import {
  autoRefundDuplicates,
  duplicateRefundKey,
  duplicateRefundNotice,
  duplicatesOf,
} from "@/lib/online-charge-refund-internal";
import {
  bookingEffectFor,
  effectiveChargeTarget,
  mapMpStatus,
  nextChargeStatus,
  paidWithinHold,
  receiptColumnsFrom,
  type BookingEffect,
  type ChargeKind,
  type ChargeOrigin,
  type ChargeStatus,
  type HoldLapse,
  type ImputedKind,
  type MpPaymentStatus,
} from "@/lib/online-charge-logic";

/**
 * Consumidor del webhook de las cuentas conectadas (T5, C-TP7 del plan §25.6). Lo llama `handleConnectWebhook` con la
 * firma ya resuelta. Nunca escribe `Payment` (es el checkout legado, §25.2 hallazgo 1).
 *
 * Pasos:
 *   1. Cuenta por `webhookRef` (`?acct=`). Desconocida → 200 ignorado.
 *   2. GET del pago CON EL TOKEN DE LA CUENTA (`withAccountToken`: refresca si hace falta; `invalid_grant` → la cuenta
 *      pasa a REAUTH_REQUIRED y acá 503, MP reintenta). Esto es lo que hace segura a la rama aunque la notificación no
 *      venga firmada (hallazgo 8): el cuerpo del POST no se usa para nada, solo el `data.id`.
 *   3. Chequeos (cualquiera falla → 200 ignorado, no hay nada que reintentar): pago visible para ese token (404 = de otro
 *      vendedor), `collector_id` = la cuenta, `live_mode` según el modo, ARS, `external_reference` = `oc:<id>` de un cobro
 *      de ESA cuenta y ESE consultorio.
 *   4. Tx: [reserva temporal del turnero: locks de agenda] → `Booking FOR UPDATE` → `OnlineCharge FOR UPDATE` (mismo
 *      orden que el cobro a mano; el trigger de la seña escribe Booking con ese lock ya tomado) → idempotencia por (id,
 *      estado, reintegrado) en los intentos → monto ±5 centavos → `nextChargeStatus` → comprobante
 *      (`receiptColumnsFrom`) → efecto sobre el turno por el escritor único.
 *
 *      CF4 (E2, decisión 16 de Martin: cobro obligatorio = pasarela de 15 min; reemplaza TP-D24): el pago CONFIRMA la
 *      reserva temporal solo si MP lo aprobó dentro del plazo (`paidWithinHold`, con el `date_approved` del GET de arriba)
 *      y el horario sigue libre. Con la reserva todavía reteniendo cupo (`isHoldingCapacity`) el horario es suyo y no se
 *      consulta nada; si ya no lo retiene, `lateConfirmVerdictInTx` (cupo / otro servicio / tope del intervalo) con los
 *      locks de agenda tomados ANTES del lock de fila (orden C2; desde TPX también el bloqueo, D-MPW-1). En cualquier
 *      otro caso el turno NO se confirma: TPX (H-MPW-1) lo pasa a CANCELLED en la misma tx (nunca sobreturno, nunca se
 *      reactiva; así el índice único del paciente no le impide a él ni al staff volver a reservar ese horario), el
 *      cobro queda PAID para conciliar y se avisa «Pago recibido fuera de término». Las claves salen del horario leído ANTES de la tx: si la agenda lo movió en el medio, se relee y se
 *      reintenta una vez; si vuelve a pasar, 503 y MP reintenta.
 *   5. Después del commit (nunca adentro: un rollback no puede dejar un aviso de algo que no quedó escrito): la
 *      campana (`notifyTenantOwners`), `afterBookingsCommitted`, al pasar a PAID vencer la preferencia (evita un
 *      segundo pago), el reintegro automático de un duplicado y el aviso al profesional si el pago confirmó un turno
 *      del turnero.
 *
 *      CF5 (sesión MPW, cf5-design-mon §3.2/§4):
 *      - Turno y efecto EFECTIVOS (M26): un cobro imputado bloquea y afecta al turno destino (`effectiveChargeTarget`).
 *        Si se imputó entre la lectura de afuera y el lock, se revierte y se relee (hasta 2 veces; después 503).
 *      - Respaldo de bloqueos (D-CF5-9/11): confirmar una reserva pasa por `slotBlockedInTx` (bloqueo, día cerrado,
 *        horario especial) aunque todavía retenga el cupo; bloqueada ⇒ sin turno (`flags.lapsed = blocked`).
 *      - `rawPayload.flags` (duplicado, monto distinto, por qué no hubo turno) y `duplicates[]` en la MISMA escritura
 *        del intento (F3: antes `flags` no lo escribía nadie).
 *      - D-CF5-8: el pago duplicado de MP (otro pago aprobado sobre un cobro con comprobante) se reintegra solo después
 *        del commit (`autoRefundDuplicates`, idempotente por `duplicateRefundKey`), y el aviso dice cómo terminó.
 *      - `source` (H-MPX-2): «webhook» desde la ruta, «request» desde `/ok`, `/pagar` y el reintegro de la app.
 *
 *      PP M28 (PLANPAY-a, C-PP-M5; diseño `wip-20/pp-design-planpay.md` §6 y notas de contrato de MIG2):
 *      - Un PAGO DEL PLAN (`programId`, LINK FREE sin turno) toma la invariante de §6 en lugar del lock del turno:
 *        `lockPlanMoneyInTx` (paciente → turnos del plan FOR UPDATE → pagos del plan FOR UPDATE). Nunca locks de agenda: un
 *        pago del plan no confirma reservas. Después del UPDATE del cobro (a PAID PRIMERO: el guard de la asignación exige
 *        el cobro PAID), `settlePlanChargeInTx`: asignación del plan entero a sus turnos (P5: de cualquier profesional),
 *        `mark-paid` de los cubiertos enteros DESPUÉS de insertar, y los links ACTIVE de esos turnos anulados con
 *        `collected` (H-MIG2-4); al salir de PAID (reintegro, contracargo), todas sus asignaciones se revierten
 *        (`'refunded'`) y los turnos que pierden la cobertura vuelven a «por cobrar». El monto NO se recalcula: se asigna
 *        lo que llegó.
 *      - Cobro de un TURNO que pierde plata (sale de PAID): `recheckPlanCoverageInTx` con el turno ya bloqueado (una seña
 *        reintegrada en un turno que el plan completó → `unmark-paid`). F15: el reintegro de un FULL duplicado sobre un
 *        turno que cubrió el plan no lo deja REFUNDED.
 *      - Regla M2 de PAY + fila 57: un link anulado del portal (`parsePortalChargeKey`) o un pago del plan anulado
 *        (reemplazado o `collected`) que igual se paga es `collectedLink` → duplicado (aviso + «Reintegrar»).
 *
 *      CF6b M38 (C-PSM5/12/14; `wip-20/cf6-design-psm.md` §B.3): `lockPlanMoneyInTx` suma el paso 3 (la seña viva del
 *      plan FOR UPDATE, entre los turnos y los cobros). Un pago del plan que entra a PAID salda la seña PENDING
 *      (PAID ONLINE, `paidAt` = `approvedAt`); si el que la saldó pasa a REFUNDED, la seña queda WAIVED `refunded` con el
 *      rastro (`settlePlanDepositForPlanChargeInTx`, misma tx). `planCovered` ve también las asignaciones de la seña a mano.
 *
 *      BC3 M33 (AUS-MP; C-AUS2, C-AUS6, C-AUS8, D-AUS-17/18; diseño `wip-20/bc-design-aus.md`):
 *      - El link de un CARGO POR AUSENCIA (`feeId`, LINK FREE sin turno) bloquea en el orden de C-AUS6: el turno del cargo
 *        (`fee.bookingId`) FOR UPDATE → `BookingFee` FOR UPDATE → `OnlineCharge` FOR UPDATE. El turno se toma aunque el
 *        cobro no tenga `bookingId`: así el webhook espera detrás de quien marca, cobra, perdona o reactiva ese turno.
 *      - PAID con el cargo PENDING → el cargo pasa a PAID (`ONLINE`, `paidChargeId`) en la MISMA tx + audit
 *        `booking_fee.paid_online`; los otros links vivos del cargo se anulan (`collected`, E10) y se vencen después.
 *      - PAID con el cargo ya cobrado (a mano o por la seña) o perdonado → duplicado: bandera + campana del cargo al
 *        dueño de la cuenta, SIN reintegro automático (D-AUS-17; «Reintegrar» queda a mano en Cobros). El duplicado de
 *        OTRO pago sobre el mismo link (segundo checkout de la misma preferencia) sigue con el reintegro de D-CF5-8.
 *      - REFUNDED o contracargo del cobro que pagó el cargo → el cargo pasa a WAIVED (`refunded`) conservando el rastro
 *        del cobro + audit `booking_fee.refunded`.
 *      - La seña de un turno que consume un cargo vivo (`depositAppliedCents > 0`) reintegrada por fuera (panel de MP) o
 *        con contracargo → campana del cargo; el cargo NO cambia (D-AUS-18).
 *      - Avisos del cargo sin PHI (C-AUS8 + brief): ni servicio, ni profesional, ni nombre del paciente; solo el concepto
 *        (`bookingFeeConcept`: fecha y hora del turno) y el monto.
 */

type ConsumeResult = { ok: boolean; status: number; result: "applied" | "replay" | "ignored" | "mismatch" };

const IGNORED: ConsumeResult = { ok: true, status: 200, result: "ignored" };
const RETRY: ConsumeResult = { ok: false, status: 503, result: "ignored" };

/** `oc:<id del cobro>` (C-TP3); el id es un cuid. Cualquier otra cosa no es un cobro nuestro. */
const OC_RE = /^oc:([A-Za-z0-9_-]{1,64})$/;
/** Tolerancia de redondeo del monto, igual que la rama legada (§5.4). */
const AMOUNT_TOLERANCE_CENTS = 5;
/** Tope del historial de intentos en `rawPayload.attempts` (CHECK de 64 kB de M18). */
const MAX_ATTEMPTS_KEPT = 20;

/**
 * Allow-list de lo que se guarda del pago (`rawPayload`): sin payer, tarjeta, identificación ni metadata. Solo
 * escalares, strings truncados: el CHECK `OnlineCharge_rawPayload_check` (≤64 kB) no puede saltar por lo que mande MP.
 */
const KEEP = [
  "id",
  "status",
  "status_detail",
  "transaction_amount",
  "transaction_amount_refunded",
  "currency_id",
  "external_reference",
  "preference_id",
  "payment_method_id",
  "payment_type_id",
  "installments",
  "date_approved",
  "date_created",
  "date_last_updated",
  "live_mode",
  "collector_id",
] as const;

function redactPayment(p: Record<string, unknown>): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  for (const k of KEEP) {
    const v = p[k];
    if (v === null || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v))) out[k] = v as never;
    else if (typeof v === "string") out[k] = v.slice(0, 120);
  }
  return out;
}

type Attempt = Record<string, unknown> & { receivedAt: string; applied: boolean; refundedCents: number };

function jsonObject(raw: Prisma.JsonValue | null | undefined): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

function priorAttempts(raw: Prisma.JsonValue | null | undefined): Attempt[] {
  const a = jsonObject(raw).attempts;
  return Array.isArray(a) ? (a.filter((x) => x && typeof x === "object") as Attempt[]) : [];
}

/** Decimal de MP → centavos (como la rama legada y `receiptColumnsFrom`); inválido → null. */
function centsOf(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v * 100) : null;
}

/** ¿Es un error de token (`withAccountToken`) y no la respuesta del fetch? */
function isTokenError(r: unknown): r is { error: "reauth" | "no_credential" | "network" } {
  return !!r && typeof r === "object" && "error" in r && !("ok" in r);
}

type FetchOutcome = { kind: "ok"; payment: Record<string, unknown> } | { kind: "ignore"; reason: string } | { kind: "retry"; reason: string };

async function fetchPayment(account: MpAccountRef, paymentId: string, source: MpRefreshSource): Promise<FetchOutcome> {
  let r: MpFetchResult | { error: "reauth" | "no_credential" | "network" };
  try {
    // CF5 (H-MPX-2): `source` va a la marca de REAUTH (audit `source: "webhook"`, [CF5-MPW8]) y decide el aviso; con
    // `unauthorized`, un 401 con el token vigente fuerza UN refresh (D-CF5-15: app revocada en MP → REAUTH + aviso).
    r = await withAccountToken(account, (token) => mpFetch(`/v1/payments/${encodeURIComponent(paymentId)}`, { token }), {
      source,
      unauthorized: (x) => !x.ok && x.kind === "http" && x.status === 401,
    });
  } catch (err) {
    // `withAccountToken` no debería tirar (devuelve su error), pero si tira no hay token: 503, MP reintenta.
    logger.error("mp_connect.webhook.token_failed", { accountId: account.id, error: err instanceof Error ? err.name : "unknown" });
    return { kind: "retry", reason: "token_failed" };
  }
  if (isTokenError(r)) {
    // `reauth`: la cuenta ya quedó REAUTH_REQUIRED (lo hace `withAccountToken`); MP reintenta y, si el Titular reconecta
    // la MISMA cuenta de MP (conserva el `webhookRef`), el pago entra. `no_credential` = cuenta desconectada y purgada:
    // no hay con qué leer el pago; igual 503 (un 200 lo perdería en silencio) y queda el log para soporte.
    if (r.error === "no_credential") logger.error("mp_connect.webhook.no_credential", { accountId: account.id });
    return { kind: "retry", reason: r.error };
  }
  if (!r.ok) {
    // 404: el pago no es de este vendedor (o no existe). Es la defensa principal contra un POST armado con un id ajeno.
    if (r.kind === "http" && r.status === 404) return { kind: "ignore", reason: "payment_not_found" };
    return { kind: "retry", reason: r.kind === "http" ? `http_${r.status ?? 0}` : r.kind };
  }
  if (!r.json || typeof r.json !== "object" || Array.isArray(r.json)) return { kind: "retry", reason: "bad_response" };
  return { kind: "ok", payment: r.json as Record<string, unknown> };
}

type Notice = { title: string; body: string };

/**
 * BC3 (C-AUS8, D-AUS-17/18): avisos del cargo por ausencia. Todos dicen «cargo» en el título y van sin PHI: el cuerpo es
 * el concepto (`bookingFeeConcept`, solo fecha y hora del turno) y nunca el servicio, el profesional ni el paciente.
 */
const FEE_NOTICE = {
  paidTitle: (amount: string) => `Pago de un cargo por ausencia · ${amount}`,
  duplicateTitle: (amount: string) => `Pago de un cargo ya cobrado o perdonado · ${amount}`,
  duplicateBody: "El cargo ya estaba saldado: revisalo en Cobros y, si corresponde, reintegralo.",
  refundTitle: (amount: string) => `Reintegro del pago de un cargo por ausencia · ${amount}`,
  disputeTitle: (amount: string) => `Contracargo del pago de un cargo por ausencia · ${amount}`,
  refundBody: "El cargo quedó perdonado.",
  depositOutTitle: (amount: string) => `Reintegro de una seña que retenía un cargo · ${amount}`,
  // ZA-3 (D-AUS-18): la salida manual, con su límite (`generateExpired`, 30 días del cierre).
  depositOutBody:
    "El cargo no cambió. Si querés cobrar la seña devuelta, perdoná el cargo y generalo de nuevo desde el turno (hasta 30 días después de la ausencia).",
} as const;

/** El cargo de un link de cargo, leído con su `FOR UPDATE` (C-AUS6) y el turno para el aviso y el realtime. */
type FeeLockRow = {
  id: string;
  bookingId: string;
  kind: string;
  status: string;
  paidVia: string | null;
  paidChargeId: string | null;
  amountCents: number;
  depositAppliedCents: number;
  scheduledFor: Date;
  practitionerId: string;
  roomId: string | null;
};


/**
 * Las filas bloqueadas no son las que había que bloquear. Revierte la tx y el caller reintenta con una lectura nueva:
 * - CF4 (E2): el turno cambió de profesional, servicio u horario entre la lectura de afuera (de donde salen las claves
 *   de agenda) y el lock de fila: las claves tomadas no lo cubren;
 * - CF5 (M26, §4 del diseño): el turno EFECTIVO del cobro cambió (se imputó a otro turno entre la lectura y el lock).
 *   No se bloquea el turno nuevo con el cobro ya tomado: sería OnlineCharge → Booking, el orden inverso al de la
 *   imputación y el reintegro (deadlock).
 */
class ChargeRelock extends Error {
  constructor(readonly reason: "late_confirm" | "effective_booking") {
    super("charge_relock");
  }
}
/** Reintentos tras un relock (lectura nueva cada vez); el siguiente sería 503 y MP reintenta. */
const MAX_RELOCKS = 2;
/** Tope de `rawPayload.duplicates` (CHECK de 64 kB de M18, riesgo 12 del diseño). */
const MAX_DUPLICATES_KEPT = 10;

const windowOf = (
  tenantId: string,
  b: { practitionerId: string; serviceId: string; scheduledFor: Date; durationMin: number }
): LateConfirmWindow => ({
  tenantId,
  practitionerId: b.practitionerId,
  serviceId: b.serviceId,
  start: b.scheduledFor,
  end: new Date(b.scheduledFor.getTime() + b.durationMin * 60_000),
});

type TxOutcome =
  | { kind: "replay" }
  | {
      kind: "done";
      from: ChargeStatus;
      to: ChargeStatus;
      incoming: MpPaymentStatus;
      amountMismatch: boolean;
      /** Aprobado de OTRO pago sobre un cobro ya PAID, o sobre un turno ya cobrado. */
      duplicate: boolean;
      /**
       * CF5 (D-CF5-8): pagos duplicados de MP (otro pago aprobado sobre un cobro con comprobante) que ESTE intento dejó
       * en `rawPayload.duplicates[]` con `refund.state = pending`: los reintegra solos `autoRefundDuplicates` después
       * del commit, y el aviso sale recién entonces (con el resultado).
       */
      autoRefund: { paymentIds: string[]; amountCents: number } | null;
      bookingWritten: boolean;
      /** El pago aplicó el efecto `confirm` (PENDING del turnero → CONFIRMED): el turno online recién quedó reservado. */
      bookingConfirmed: boolean;
      /** CF4 (E2) + CF5: el pago iba a confirmar la reserva temporal pero no hubo turno (fuera de término, ocupado, bloqueado). */
      holdLapsed: HoldLapse | null;
      notice: Notice | null;
      /** Base del aviso (`<servicio> · <paciente>`) para el del reintegro automático. */
      noticeBase: string;
      charge: { practitionerId: string; patientId: string; createdByUserId: string | null; preferenceId: string | null };
      booking: { id: string; practitionerId: string; scheduledFor: Date; roomId: string | null } | null;
      /** PP M28: turnos que tocó la asignación o la reversión de un pago del plan (realtime después del commit). */
      planRefs: BookingChangeRef[];
      /** PP M28: links anulados en la tx (de turnos cubiertos y el pago del plan reemplazado): vencer sus preferencias. */
      planCancelledChargeIds: string[];
      /** BC3: el turno del cargo cuyo estado cambió en esta tx (realtime: chip «Debe $X», sección del cargo). */
      feeRef: BookingChangeRef | null;
      /** BC3: otros links vivos del cargo anulados al pagarse este (`collected`): vencer sus preferencias. */
      feeCancelledChargeIds: string[];
    };

/** PP M28: refs de realtime de los turnos que tocó un pago del plan (asignación, liberación, reversión). */
function planRefsOf(p: Awaited<ReturnType<typeof settlePlanChargeInTx>>): BookingChangeRef[] {
  const out = new Map<string, BookingChangeRef>();
  for (const r of p.applied?.refs ?? []) out.set(r.bookingId, r);
  for (const id of p.reversed?.bookingIds ?? []) {
    // La reversión sin reasignación no está en `applied.refs`: se arma con lo que el ref necesita (ninguna lectura extra:
    // `loadPlanAllocationInTx` ya leyó todos los turnos del plan y los que tienen asignaciones).
    if (!out.has(id)) {
      const r = p.applied?.allRefs.get(id);
      if (r) out.set(id, r);
    }
  }
  return [...out.values()];
}

export async function consumeConnectWebhook(o: {
  acct: string;
  paymentId: string;
  /**
   * CF5 (H-MPX-2): quién consume. `"webhook"` (default) desde la ruta firmada; `"request"` desde `/ok`, `/pagar` y el
   * reintegro pedido desde la app. Va a `withAccountToken`/`mpExpirePreference` (marca de REAUTH y aviso).
   */
  source?: "webhook" | "request";
}): Promise<{ ok: boolean; status: number; result: "applied" | "replay" | "ignored" | "mismatch" }> {
  const source: MpRefreshSource = o.source ?? "webhook";
  const account = await findAccountByWebhookRef(o.acct);
  if (!account) {
    logger.warn("mp_connect.webhook.unknown_acct");
    return IGNORED;
  }

  const fetched = await fetchPayment(account, o.paymentId, source);
  if (fetched.kind === "retry") {
    logger.warn("mp_connect.webhook.retry", { accountId: account.id, reason: fetched.reason });
    return RETRY;
  }
  if (fetched.kind === "ignore") {
    logger.warn("mp_connect.webhook.ignored", { accountId: account.id, reason: fetched.reason });
    return IGNORED;
  }
  const pay = fetched.payment;

  // ── Chequeos: lo que no es un pago de ESTA cuenta para un cobro de ESTE consultorio se ignora ──
  const ignore = (reason: string) => {
    logger.warn("mp_connect.webhook.ignored", { accountId: account.id, reason });
    return IGNORED;
  };
  if (String(pay.id ?? "") !== o.paymentId) return ignore("id_mismatch");
  if (String(pay.collector_id ?? "") !== account.mpUserId) return ignore("collector_mismatch");
  // `live_mode` según el modo: con `live` solo pagos reales; con `sandbox`/`fake`, solo de prueba. Un pago de prueba
  // en prod (o al revés) no es plata que se pueda imputar.
  const wantLive = mpConnectMode() === "live";
  if (pay.live_mode !== wantLive) return ignore("live_mode_mismatch");
  if (pay.currency_id !== "ARS") return ignore("currency");
  const ref = typeof pay.external_reference === "string" ? OC_RE.exec(pay.external_reference.trim()) : null;
  if (!ref) return ignore("not_ours");
  const chargeId = ref[1];
  const readHead = () =>
    prismaService.onlineCharge.findFirst({
      where: { id: chargeId, tenantId: account.tenantId, mpAccountId: account.id },
      select: {
        id: true,
        bookingId: true,
        // CF5 (M26): el turno EFECTIVO es el que se bloquea (imputado → el destino).
        imputedBookingId: true,
        origin: true,
        // PP M28: un pago del plan bloquea la plata del plan (§6) en vez de un turno: hacen falta el plan y el paciente
        // ANTES de la tx (el lock del paciente va primero). Columnas de la misma lectura.
        programId: true,
        patientId: true,
        // BC3 (C-AUS6): el link de un cargo bloquea el turno del cargo (identidad inmutable del cobro y del cargo). +1
        // sentencia por la relación, la misma lectura que `booking`.
        feeId: true,
        fee: { select: { bookingId: true } },
        // CF4 (E2): el horario de la reserva para las claves de agenda (+1 sentencia por la relación).
        booking: { select: { status: true, practitionerId: true, serviceId: true, scheduledFor: true, durationMin: true } },
      },
    });
  let head = await readHead();
  if (!head) return ignore("charge_not_found");

  const mpId = o.paymentId;
  const mpStatusRaw = typeof pay.status === "string" ? pay.status : "";
  const incoming = mapMpStatus(mpStatusRaw);
  const capturedCents = centsOf(pay.transaction_amount);
  const refundedCents = centsOf(pay.transaction_amount_refunded) ?? 0;
  const redacted = redactPayment(pay);
  const now = new Date();
  const tenantId = account.tenantId;

  // CF4 (E2): solo la reserva temporal del turnero (cobro TURNERO + turno PENDING) puede recibir el efecto `confirm`;
  // para el resto (links, turnos ya confirmados o cancelados) no se toma ningún lock de agenda (0 sentencias nuevas).
  // CF5: un cobro imputado nunca confirma nada (su turno efectivo es un CONFIRMED/COMPLETED, guard de M26).
  const lockWindowOf = (h: NonNullable<typeof head>): LateConfirmWindow | null =>
    !h.imputedBookingId && h.origin === "TURNERO" && h.booking?.status === "PENDING" ? windowOf(tenantId, h.booking) : null;
  /**
   * CF5 (M26): turno efectivo según la lectura de afuera (lo que se bloquea). BC3 (C-AUS6): el link de un cargo (sin
   * turno propio, nunca imputado: CHECK de forma de M33) bloquea el turno DEL CARGO.
   */
  const lockBookingOf = (h: NonNullable<typeof head>): string | null =>
    h.feeId ? (h.fee?.bookingId ?? null) : (h.imputedBookingId ?? h.bookingId);

  /** PP M28: el plan y el paciente de un pago del plan (identidad inmutable del cobro: no cambian entre lecturas). */
  const lockPlanOf = (h: NonNullable<typeof head>): { programId: string; patientId: string } | null =>
    h.programId ? { programId: h.programId, patientId: h.patientId } : null;

  const runTx = (
    lockedBookingId: string | null,
    lockWindow: LateConfirmWindow | null,
    lockPlan: { programId: string; patientId: string } | null,
    lockFeeId: string | null
  ) => prismaService.$transaction(async (tx): Promise<TxOutcome> => {
    // Orden C2 (`lib/booking-cap-lock.ts`): locks de agenda (cupo → día → hora, una sentencia) ANTES de las filas.
    if (lockWindow) await lockAgendaKeysMany(tx, lateConfirmLockKeys(lockWindow));
    // PP M28 (§6): un pago del plan nunca tiene turno ni ventana (CHECK de forma de M28): paciente → turnos del plan →
    // pagos del plan (este incluido). El `FOR UPDATE` del cobro de abajo es re-entrante.
    // CF6b (C-PSM12): el paso 3 (la seña viva del plan, FOR UPDATE) va adentro; su fila vuelve acá para saldarla abajo
    // sin releerla (C-PSM5).
    let planDeposits: PlanDepositLockRow[] = [];
    if (lockPlan) planDeposits = (await lockPlanMoneyInTx(tx, { tenantId, ...lockPlan, chargeIds: [chargeId] })).deposits;
    // Orden de locks de M18: turno (EFECTIVO desde M26) → cobro. El cobro a mano, la imputación y el reintegro pedido
    // desde la app también toman el turno primero.
    if (lockedBookingId) {
      await tx.$queryRaw`SELECT "id" FROM "Booking" WHERE "id" = ${lockedBookingId} AND "tenantId" = ${tenantId} FOR UPDATE`;
    }
    // BC3 (C-AUS6): Booking → BookingFee → OnlineCharge. La fila bloqueada se devuelve en su última versión (si esperó
    // detrás de otro escritor del cargo, ve lo que ése commiteó). El turno, sin lock acá (ya lo tiene el de arriba).
    let fee: FeeLockRow | null = null;
    if (lockFeeId) {
      [fee] = await tx.$queryRaw<FeeLockRow[]>`
        SELECT f."id", f."bookingId", f."kind", f."status", f."paidVia", f."paidChargeId", f."amountCents",
               f."depositAppliedCents", b."scheduledFor", b."practitionerId", b."roomId"
          FROM "BookingFee" f
          JOIN "Booking" b ON b."id" = f."bookingId" AND b."tenantId" = f."tenantId"
         WHERE f."id" = ${lockFeeId} AND f."tenantId" = ${tenantId}
           FOR UPDATE OF f`;
      fee ??= null;
    }
    await tx.$queryRaw`SELECT "id" FROM "OnlineCharge" WHERE "id" = ${chargeId} AND "tenantId" = ${tenantId} FOR UPDATE`;
    const c = await tx.onlineCharge.findFirstOrThrow({
      where: { id: chargeId, tenantId },
      select: {
        origin: true,
        kind: true,
        status: true,
        amountCents: true,
        copagoBasisCents: true,
        practitionerId: true,
        patientId: true,
        bookingId: true,
        // CF5 (M26): turno y efecto efectivos; `cancelReason` para el aviso «horario bloqueado» (D-CF5-9).
        imputedBookingId: true,
        imputedKind: true,
        cancelReason: true,
        // PP: la regla M2 de PAY (link del portal anulado) y el pago del plan (fila 57).
        idempotencyKey: true,
        programId: true,
        feeId: true,
        createdByUserId: true,
        preferenceId: true,
        mpPaymentId: true,
        rawPayload: true,
        patient: { select: { firstName: true, lastName: true } },
      },
    });
    const eff = effectiveChargeTarget({
      bookingId: c.bookingId,
      kind: c.kind as ChargeKind,
      imputedBookingId: c.imputedBookingId,
      imputedKind: c.imputedKind as ImputedKind | null,
    });
    // CF5 (§4): con el cobro ya bloqueado, ¿el turno bloqueado es el efectivo? Si se imputó en el medio, se revierte y
    // se reintenta con la lectura nueva (el efecto de un reintegro tiene que caer en el turno que lo tiene HOY).
    // BC3: el link de un cargo no tiene turno efectivo; lo que se bloqueó es el turno del cargo (y el cargo). `feeId` es
    // identidad (guard de M33): si la lectura de afuera no lo vio (no puede pasar), se relee.
    if (c.feeId) {
      if (c.feeId !== lockFeeId || !fee || fee.bookingId !== lockedBookingId) throw new ChargeRelock("effective_booking");
    } else if (eff.bookingId !== lockedBookingId) {
      throw new ChargeRelock("effective_booking");
    }
    const bk = eff.bookingId
      ? await tx.booking.findFirstOrThrow({
          where: { id: eff.bookingId, tenantId },
          select: {
            id: true,
            status: true,
            paymentStatus: true,
            copagoPaymentMethod: true,
            copagoCollectedById: true,
            practitionerId: true,
            serviceId: true,
            scheduledFor: true,
            durationMin: true,
            roomId: true,
            // TPX (D-MPW-1): la sede del turno para el bloqueo del veredicto. Columna de la misma lectura.
            locationId: true,
            createdAt: true,
            patientId: true,
            idempotencyKey: true,
            service: { select: { name: true, id: true, durationMin: true, maxConcurrent: true, practitionerId: true } },
          },
        })
      : null;
    // CF4 (E2): con la fila ya bloqueada, ¿las claves de agenda tomadas cubren este turno? Una reserva del turnero que
    // sigue PENDING tiene que llegar con su ventana exacta (la agenda pudo moverla, o «Deshacer» volverla a PENDING,
    // entre la lectura de afuera y el lock). Si no, se revierte y se reintenta: confirmar sin el lock correcto es la
    // carrera de [CF4-MPW4] (dos turnos en un cupo 1).
    if (bk && !eff.imputed && c.origin === "TURNERO" && bk.status === "PENDING" && (!lockWindow || !sameLateConfirmWindow(lockWindow, windowOf(tenantId, bk)))) {
      throw new ChargeRelock("late_confirm");
    }

    // Idempotencia por (id, estado, reintegrado): el mismo evento reenviado no escribe, no avisa ni emite. El monto
    // reintegrado entra en la clave porque un reintegro PARCIAL llega como `approved` con el mismo id.
    const attempts = priorAttempts(c.rawPayload);
    const seen = attempts.some((a) => String(a.id) === mpId && a.status === mpStatusRaw && Number(a.refundedCents ?? 0) === refundedCents);
    if (seen) return { kind: "replay" };

    const from = c.status as ChargeStatus;
    const amountMismatch =
      incoming === "approved" && (capturedCents === null || Math.abs(capturedCents - c.amountCents) > AMOUNT_TOLERANCE_CENTS);
    // Un cobro que ya tiene comprobante queda atado a ESE pago: otro pago (un segundo checkout de la misma preferencia)
    // no lo mueve. Un aprobado de otro pago es «duplicado»; un reintegro de otro pago no reintegra este cobro.
    const otherPayment = c.mpPaymentId !== null && c.mpPaymentId !== mpId;
    let to: ChargeStatus = otherPayment ? from : nextChargeStatus(from, incoming, { amountMismatch });
    const receipt = receiptColumnsFrom(pay, now);
    const writesReceipt = c.mpPaymentId === null && (to === "PAID" || to === "REFUNDED");
    // Sin un número de pago o un monto que entren en el CHECK del comprobante no se puede registrar PAID: queda como
    // estaba (el intento se guarda) y el log avisa. No pasa con MP real (ids numéricos, montos decimales).
    if (writesReceipt && (receipt.mpPaymentId === null || receipt.paidAmountCents === null || receipt.mpStatus === null)) {
      logger.error("mp_connect.webhook.bad_receipt", { chargeId });
      to = from;
    }
    const transition = to !== from;
    const bookingWasPaid = bk?.paymentStatus === "PAID";

    // ── Efecto sobre el turno (escritor único): se DECIDE antes de escribir el cobro ──
    // CF5: así `flags.lapsed` va en la MISMA escritura del intento (0 sentencias nuevas). Las lecturas de acá (otros
    // cobros, bloqueos, ocupación) no dependen del UPDATE del cobro.
    let effects: BookingEffect[] = ["none"];
    let holdLapsed: HoldLapse | null = null;
    if (bk && transition) {
      // ¿El copago del turno lo pagó ESTE cobro? Solo entonces su reintegro devuelve el turno a REFUNDED: si lo cobró
      // otro cobro FULL (o la recepción, con quién cobró), el reintegro de este no lo toca.
      // CF5 (EFF handoff 3): FULL y turno EFECTIVOS. Un pago total imputado a este turno también lo cubrió.
      let paidByMp = false;
      if (from === "PAID" && eff.kind === "FULL" && bk.copagoPaymentMethod === "MERCADO_PAGO" && bk.copagoCollectedById === null) {
        // PP M28 (F15): además de otro FULL, una asignación viva de un pago del plan PAID también cubre el turno: el
        // reintegro de un FULL duplicado sobre un turno que pagó el plan no lo deja REFUNDED. Misma sentencia que el
        // conteo de antes (+0). CF6b (C-PSM14): la asignación puede venir de la seña cobrada a mano (`depositId`); con
        // el JOIN interno al cobro, un turno cubierto por la seña en efectivo quedaba REFUNDED al reintegrar su FULL
        // duplicado, como si nadie lo hubiera pagado.
        const [o2] = await tx.$queryRaw<{ others: number; planCovered: boolean }[]>`
          SELECT (SELECT count(*) FROM "OnlineCharge" c
                   WHERE c."tenantId" = ${tenantId} AND c."status" = 'PAID' AND c."id" <> ${chargeId}
                     AND ${effectiveBookingSql("c", Prisma.sql`${bk.id}`)} AND ${effectiveKindSql("c", "FULL")})::int AS "others",
                 EXISTS (SELECT 1 FROM "OnlineChargeAllocation" a
                           LEFT JOIN "OnlineCharge" p ON p."id" = a."chargeId" AND p."tenantId" = a."tenantId"
                           LEFT JOIN "PlanDeposit" d ON d."id" = a."depositId" AND d."tenantId" = a."tenantId"
                          WHERE a."tenantId" = ${tenantId} AND a."bookingId" = ${bk.id} AND a."reversedAt" IS NULL
                            AND (p."status" = 'PAID' OR (d."status" = 'PAID' AND d."paidVia" = 'MANUAL'))) AS "planCovered"`;
        paidByMp = o2.others === 0 && !o2.planCovered;
      }
      const effectInput = {
        origin: c.origin as ChargeOrigin,
        // CF5 (M26): el efecto EFECTIVO (un FULL imputado como parcial cuenta como seña en el destino).
        kind: eff.kind,
        bookingStatus: bk.status,
        bookingPaymentStatus: bk.paymentStatus,
        paidByMp,
      };
      effects = bookingEffectFor(effectInput, from, to);
      if (effects.includes("confirm")) {
        // CF4 (E2): «pagó a tiempo» con el `date_approved` del GET a MP (`receipt.approvedAt`; sin fecha, nuestro reloj
        // al recibir, que nunca es anterior a la aprobación). `now` DESPUÉS del lock (como
        // `promoteHeldPublicBookingInTx`): quien entró antes ya escribió y, para nosotros, el plazo corrió.
        if (!paidWithinHold(receipt.approvedAt, bk.createdAt)) {
          holdLapsed = "late";
        } else {
          // CF5 (D-CF5-9/11, F7): respaldo de la confirmación. Un bloqueo, un día cerrado o un horario especial que el
          // profesional puso MIENTRAS el paciente pagaba no deja confirmar, aunque la reserva todavía retenga el cupo
          // (antes, con la reserva vigente, no se miraba nada y el turno quedaba confirmado dentro del bloqueo). +2
          // sentencias (bloqueos + excepciones del día), con los locks de cupo ya tomados: los flujos de bloqueo toman
          // el mismo cupo, así que uno commiteado antes se ve y uno posterior espera y ve este turno.
          const end = new Date(bk.scheduledFor.getTime() + bk.durationMin * 60_000);
          const blocked = await slotBlockedInTx(tx, {
            tenantId,
            practitionerId: bk.practitionerId,
            locationId: bk.locationId,
            start: bk.scheduledFor,
            end,
          });
          if (blocked.blocked) {
            holdLapsed = "blocked";
          } else if (!isHoldingCapacity(bk, new Date())) {
            const verdict = await lateConfirmVerdictInTx(tx, {
              ...windowOf(tenantId, bk),
              bookingId: bk.id,
              patientId: bk.patientId,
              locationId: bk.locationId,
              service: { id: bk.service.id, durationMin: bk.service.durationMin, maxConcurrent: bk.service.maxConcurrent, practitionerId: bk.service.practitionerId },
              now: new Date(),
            });
            // Un bloqueo que solo ve la ventana de la agenda (`classifyForWrite`) también es «bloqueado» para el aviso.
            if (verdict.occupied) holdLapsed = verdict.reason === "blocked" ? "blocked" : "occupied";
          }
        }
        if (holdLapsed) effects = bookingEffectFor(effectInput, from, to, { holdLapsed: true });
      }
    }

    // TP-ZF1 (B1 del revisor de T5-Z): un aprobado de OTRO pago es duplicado sea cual sea el estado del cobro. Antes
    // exigía `from === "PAID"`: con el cobro ya REFUNDED (o con otro monto), el segundo checkout no movía nada ni avisaba
    // y la plata quedaba en MP sin que nadie se enterara. `otherPayment` implica comprobante (PAID o REFUNDED).
    // CF5 ZA-2: un link que se anuló porque el turno se cobró o se le imputó un pago (`collected`) y aun así se pagó (MP
    // no llegó a vencer la preferencia, o el paciente ya estaba en el checkout) es plata de más aunque el turno no esté
    // PAID: con una imputación PARCIAL el turno queda UNPAID con la seña imputada, `bookingWasPaid` daba false y el
    // excedente entraba como «Pago de un link anulado» sin pista de reintegrar. El efecto `mark-paid` se mantiene (el
    // copago quedó cubierto); lo de más es lo imputado, que se devuelve con «Reintegrar» (aviso de duplicado, D-CF5-8).
    //
    // PP (contrato M2 de PP-W1-FIX para PAY + fila 57): también un link del PORTAL anulado (lo reemplazó el paciente con
    // otro propósito o monto, o lo anuló el staff) y un PAGO DEL PLAN anulado (reemplazado por `planLinkAction`, o
    // `collected` porque otro pago del plan entró antes). En los dos el paciente pagó algo que ya no era el link vigente:
    // aviso de duplicado con «Reintegrar». Un pago del plan duplicado igual se asigna (es plata del plan: el crédito
    // derivado la cuenta como pagada); si se reintegra, el consumidor revierte sus asignaciones.
    const collectedLink =
      from === "CANCELLED" &&
      (c.cancelReason === "collected" || parsePortalChargeKey(c.idempotencyKey) != null || c.programId != null);
    // BC3 (C-AUS8, D-AUS-17): el pago del link de un cargo. Lo que decide si es plata del cargo o un duplicado es el
    // ESTADO DEL CARGO (bloqueado arriba), no el del link: un link anulado viejo que se paga con el cargo todavía
    // pendiente salda el cargo; uno vivo que se paga con el cargo ya cobrado a mano, por la seña o perdonado, es de más.
    const feePayment = !!fee && to === "PAID" && from !== "PAID" && !otherPayment;
    const feePaid = feePayment && fee!.status === "PENDING";
    const feeDuplicate = feePayment && fee!.status !== "PENDING";
    // REFUNDED o contracargo del cobro que pagó el cargo → WAIVED `refunded` (el rastro del cobro se conserva).
    const feeRefunded =
      !!fee && from === "PAID" && to === "REFUNDED" && fee.status === "PAID" && fee.paidVia === "ONLINE" && fee.paidChargeId === chargeId;
    const duplicate =
      incoming === "approved" &&
      (otherPayment ||
        (!amountMismatch && to === "PAID" && from !== "PAID" && (c.feeId ? feeDuplicate : bookingWasPaid || collectedLink)));

    // ── rawPayload: intento + banderas + duplicados en UNA escritura (contrato §3.1; lo lee solo `chargeFlagsOf`) ──
    const history: Attempt[] = [
      ...attempts,
      { ...redacted, refundedCents, receivedAt: now.toISOString(), applied: transition },
    ].slice(-MAX_ATTEMPTS_KEPT);
    const prior = jsonObject(c.rawPayload);
    // CF5 (F3): antes `flags` se leía pero nadie lo escribía: el chip «Monto distinto» de un cobro no PAID y «Duplicado»
    // de un turno ya cobrado a mano solo salían de columnas. Las banderas solo se prenden (son historia del cobro).
    const flags: Record<string, unknown> = { ...jsonObject(prior.flags as Prisma.JsonValue) };
    if (duplicate) flags.duplicate = true;
    // El monto distinto de OTRO pago no es de este cobro (ese pago es un duplicado y se reintegra entero).
    if (amountMismatch && !otherPayment) flags.amountMismatch = true;
    if (holdLapsed) flags.lapsed = holdLapsed;
    const dups = duplicatesOf(prior);
    let autoRefund: { paymentIds: string[]; amountCents: number } | null = null;
    if (incoming === "approved" && otherPayment) {
      // D-CF5-8: el ÚNICO reintegro automático. Una entrada por pago (un replay con otro `refundedCents` no la repite).
      if (!dups.some((d) => d.paymentId === mpId)) {
        if (dups.length < MAX_DUPLICATES_KEPT) {
          dups.push({
            paymentId: mpId,
            amountCents: capturedCents,
            detectedAt: now.toISOString(),
            refund: { state: "pending", key: duplicateRefundKey(chargeId, mpId) },
          });
          autoRefund = { paymentIds: [mpId], amountCents: capturedCents ?? c.amountCents };
        } else {
          // 64 kB de M18: más de 10 duplicados no entran. Queda el aviso y el intento; el reintegro, a mano.
          logger.error("mp_connect.webhook.duplicates_full", { chargeId });
        }
      }
    } else if (otherPayment && (incoming === "refunded" || incoming === "charged_back")) {
      // El pago duplicado ya volvió al paciente (nuestro reintegro automático, uno hecho en MP o un contracargo): el
      // webhook de ESE pago cierra la entrada. Es lo que lleva `requested` → `done` cuando MP responde «en proceso».
      const d = dups.find((x) => x.paymentId === mpId);
      if (d && d.refund.state !== "done") {
        d.refund = { state: "done", key: d.refund.key || duplicateRefundKey(chargeId, mpId), at: now.toISOString(), ...(d.refund.refundId ? { refundId: d.refund.refundId } : {}) };
      }
    }
    const rawPayload = {
      ...prior,
      ...(transition ? { payment: redacted } : {}),
      attempts: history,
      ...(Object.keys(flags).length > 0 ? { flags } : {}),
      ...(dups.length > 0 ? { duplicates: dups } : {}),
    } as Prisma.InputJsonValue;

    const data: Prisma.OnlineChargeUpdateManyMutationInput = { rawPayload };
    if (transition) {
      data.status = to;
      if (writesReceipt) {
        data.mpPaymentId = receipt.mpPaymentId;
        data.paidAmountCents = receipt.paidAmountCents;
        data.approvedAt = receipt.approvedAt;
        data.settledAt = receipt.settledAt;
        data.paymentMethodId = receipt.paymentMethodId;
        data.paymentTypeId = receipt.paymentTypeId;
        data.installments = receipt.installments;
      }
      // El estado de MP del comprobante solo cambia junto con una transición (el guard lo rechaza si no).
      data.mpStatus = receipt.mpStatus;
      data.mpStatusDetail = receipt.mpStatusDetail;
      if (to === "REFUNDED") data.refundedAt = now;
    }
    // `updateMany` con tenantId: el canal service no tiene otra barrera. El guard de M18 valida la transición.
    await tx.onlineCharge.updateMany({ where: { id: chargeId, tenantId }, data });

    // ── Efecto sobre el turno: se APLICA después del cobro (como antes de CF5) ──
    let bookingWritten = false;
    let bookingConfirmed = false;
    if (bk && transition) {
      for (const effect of effects) {
        const r = await applyOnlineChargeToBookingInTx(tx, { tenantId, bookingId: bk.id, effect, copagoBasisCents: c.copagoBasisCents });
        bookingWritten ||= r.written;
        if (effect === "confirm" && r.written) bookingConfirmed = true;
      }
      // La seña la suma el trigger `online_charge_sync_booking` (mueve `onlineDepositCents` y `updatedAt`) en el turno
      // EFECTIVO con el efecto EFECTIVO (M26).
      if (eff.kind === "DEPOSIT" && (from === "PAID" || to === "PAID")) bookingWritten = true;
      // PP M28 (§2.4, diseño §6 «Webhook de un cobro de turno»): la plata salió del turno. Si el plan lo había completado
      // (PAID-MP con asignaciones) y ya no alcanza, vuelve a «por cobrar». Con el turno ya bloqueado; sin el lock del
      // paciente ni asignaciones nuevas (no hay ciclo con el webhook del plan). +1 sentencia solo al salir de PAID.
      if (from === "PAID" && to !== "PAID") {
        const r = await recheckPlanCoverageInTx(tx, { tenantId, bookingId: bk.id });
        bookingWritten ||= r.unmarked;
      }
    }

    // ── BC3 (C-AUS8): el cargo del link, en esta misma tx (ya bloqueado: Booking → BookingFee → OnlineCharge) ──
    let feeRef: BookingChangeRef | null = null;
    let feeCancelledChargeIds: string[] = [];
    if (fee && (feePaid || feeRefunded)) {
      const owed = fee.amountCents - fee.depositAppliedCents;
      // `updateMany` con el estado esperado en el WHERE (con el lock no puede cambiar; si cambiara, no se escribe sobre
      // otro estado) y SOLO las columnas del parche (W0-REV-1: nada de inventar el rastro del cobro).
      const n = feePaid
        ? await tx.bookingFee.updateMany({
            where: { id: fee.id, tenantId, status: "PENDING" },
            data: paidOnlinePatch({ chargeId, paidAt: receipt.approvedAt ?? now }),
          })
        : await tx.bookingFee.updateMany({
            where: { id: fee.id, tenantId, status: "PAID", paidVia: "ONLINE", paidChargeId: chargeId },
            data: refundWaivePatch(now),
          });
      if (n.count === 1) {
        const payload: BookingFeeAuditPayload = {
          feeId: fee.id,
          bookingId: fee.bookingId,
          kind: fee.kind as BookingFeeAuditPayload["kind"],
          amountCents: fee.amountCents,
          depositAppliedCents: fee.depositAppliedCents,
          owedCents: feePaid ? 0 : owed,
          chargeId,
          // El motivo del perdón (= `waiveReason`); el contracargo se distingue por el estado de MP del cobro.
          ...(feeRefunded ? { reason: "refunded" as const } : {}),
        };
        await auditInTx(tx, {
          tenantId,
          action: feePaid ? BOOKING_FEE_AUDIT.paidOnline : BOOKING_FEE_AUDIT.refunded,
          entity: "BookingFee",
          entityId: fee.id,
          payload,
        });
        feeRef = { bookingId: fee.bookingId, practitionerId: fee.practitionerId, scheduledFor: fee.scheduledFor, roomId: fee.roomId, kind: "booking" };
      }
      if (feePaid && n.count === 1) {
        // Saldado el cargo, otro link vivo suyo (uno reenviado mientras se pagaba el viejo) cobraría de más: se anula con
        // `collected` (E10: el motivo de siempre, sin tocar `OnlineCharge_cancel_check`) y se vence después del commit.
        const nowIso = now.toISOString();
        const rows = await tx.$queryRaw<{ id: string }[]>`
          UPDATE "OnlineCharge"
             SET "status" = 'CANCELLED', "cancelledAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC'), "cancelledByUserId" = NULL,
                 "cancelReason" = 'collected', "updatedAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC')
           WHERE "tenantId" = ${tenantId} AND "feeId" = ${fee.id} AND "id" <> ${chargeId} AND "status" = 'ACTIVE'
          RETURNING "id"`;
        feeCancelledChargeIds = rows.map((r) => r.id).sort();
      }
    }

    // ── BC3 (D-AUS-18): la seña que consume un cargo vivo sale de PAID por fuera (panel de MP, contracargo) ──
    // El cargo NO cambia (lo pagado ya contó como cubierto); se avisa. Con el turno efectivo bloqueado, todo escritor de un
    // cargo espera (C-AUS6): la lectura, en sentencia aparte, ve lo commiteado. +1 sentencia solo en esa salida de PAID.
    let depositFeeOut = false;
    if (bk && transition && from === "PAID" && to !== "PAID" && (eff.kind === "DEPOSIT" || eff.kind === "FULL")) {
      const [r] = await tx.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS "n" FROM "BookingFee" f
         WHERE f."tenantId" = ${tenantId} AND f."bookingId" = ${bk.id}
           AND f."status" IN ('PENDING', 'PAID') AND f."depositAppliedCents" > 0`;
      depositFeeOut = (r?.n ?? 0) > 0;
      if (depositFeeOut) logger.warn("mp_connect.webhook.fee_deposit_out", { chargeId, bookingId: bk.id });
    }

    // ── PP M28: pago del plan (sin turno) → asignación o reversión, en esta misma tx ──
    let plan: Awaited<ReturnType<typeof settlePlanChargeInTx>> | null = null;
    if (c.programId && transition) {
      // CF6b (C-PSM5): la seña del plan, en ESTA tx y después de escribir el cobro (su `approvedAt` es el `paidAt`): un pago
      // del plan que entra a PAID salda la seña PENDING; el reintegro del que la saldó la deja WAIVED `refunded`. No
      // mueve plata (la seña por MP no es fuente: lo es el cobro), así que el orden con la asignación no importa.
      await settlePlanDepositForPlanChargeInTx(tx, { tenantId, programId: c.programId, chargeId, from, to, deposits: planDeposits, now });
      plan = await settlePlanChargeInTx(tx, { tenantId, programId: c.programId, patientId: c.patientId, chargeId, from, to });
    }

    // ── Aviso (se manda después del commit) ──
    const amount = formatARS(capturedCents ?? c.amountCents);
    const who = `${c.patient.firstName} ${c.patient.lastName}`.trim();
    // BC3 (C-AUS8 + brief «PHI»): el link de un cargo nunca nombra al paciente ni el servicio: la base es el concepto.
    const base = fee ? bookingFeeConcept(fee.scheduledFor) : bk ? `${bk.service.name} · ${who}` : `Link de pago · ${who}`;
    const dead = bk?.status === "CANCELLED" || bk?.status === "NO_SHOW";
    // CF5 (D-CF5-9): la reserva se anuló por un bloqueo (cobro `slot_blocked`) o el respaldo de la confirmación vio el
    // horario bloqueado. Mismo hecho, mismo aviso.
    const blockedHold = c.cancelReason === "slot_blocked" || holdLapsed === "blocked";
    const N = ONLINE_PAYMENT_NOTIFICATION_COPY;
    let notice: Notice | null = null;
    const planBase = `${who || "Paciente"}`;
    if (incoming === "approved" && amountMismatch && !otherPayment) {
      notice = { title: `Pago con monto distinto · ${amount}`, body: `${base}. Esperábamos ${formatARS(c.amountCents)}. Revisalo en Mercado Pago.` };
    } else if (feeDuplicate) {
      // BC3 (D-AUS-17): sin reintegro automático; «Reintegrar» queda a mano en Cobros.
      notice = { title: FEE_NOTICE.duplicateTitle(amount), body: `${base}. ${FEE_NOTICE.duplicateBody}` };
    } else if (feePaid) {
      notice = { title: FEE_NOTICE.paidTitle(amount), body: base };
    } else if (feeRefunded) {
      notice = {
        title: incoming === "charged_back" ? FEE_NOTICE.disputeTitle(amount) : FEE_NOTICE.refundTitle(amount),
        body: `${base}. ${FEE_NOTICE.refundBody}`,
      };
    } else if (depositFeeOut && bk) {
      // BC3 (D-AUS-18): sin nombre ni servicio (es un aviso del cargo).
      notice = { title: FEE_NOTICE.depositOutTitle(amount), body: `${bookingFeeConcept(bk.scheduledFor)}. ${FEE_NOTICE.depositOutBody}` };
    } else if (duplicate) {
      // Con reintegro automático el aviso sale DESPUÉS de intentarlo (título según el resultado); este queda para el
      // turno ya cobrado a mano o por otro cobro (D-CF5-8: aviso + «Reintegrar» manual).
      notice = autoRefund ? null : { title: N.duplicateTitle(amount), body: `${base}. ${N.duplicateBody}` };
    } else if (c.programId && to === "PAID" && from !== "PAID") {
      // PP M28: «Pago del plan · $ X» con cuántos turnos cubrió y lo que quedó a favor (sin título del plan: C-PP6).
      notice = {
        title: PLAN_PAYMENT_NOTICE.paidTitle(amount),
        body: PLAN_PAYMENT_NOTICE.paidBody(planBase, plan?.applied?.coveredBookingIds.length ?? 0, plan?.applied?.creditAfterCents ?? 0),
      };
    } else if (c.programId && to === "REFUNDED" && from === "PAID" && incoming !== "charged_back") {
      notice = { title: PLAN_PAYMENT_NOTICE.refundTitle(amount), body: PLAN_PAYMENT_NOTICE.refundBody(planBase, plan?.reversed?.unmarked.length ?? 0) };
    } else if (to === "PAID" && from !== "PAID") {
      if (blockedHold) {
        notice = { title: N.blockedHoldTitle(amount), body: `${base}. ${N.blockedHoldBody}` };
      } else if (dead) {
        // CF5: la app ya imputa y reintegra (Cobros); antes «si corresponde, reintegralo desde Mercado Pago».
        notice = {
          title: `Pago de un turno ${bk?.status === "NO_SHOW" ? "con ausencia" : "cancelado"} · ${amount}`,
          body: `${base}. ${N.deadPaidBody}`,
        };
      } else if (from === "CANCELLED") {
        notice = { title: N.cancelledLinkTitle(amount), body: base };
      } else if (holdLapsed) {
        // CF4 (E2; reemplaza «Pago recibido (reserva vencida) · revisá que el horario siga libre» de TP-D24): no hay
        // turno. Mismos destinatarios que cualquier pago (Titulares, operadores de agenda, profesional, creador).
        logger.info("mp_connect.webhook.hold_lapsed", { chargeId, reason: holdLapsed });
        notice = { title: N.lateHoldTitle(amount), body: `${base}. ${N.lateHoldBody}` };
      } else if (from === "EXPIRED") {
        notice = { title: `Pago de un link vencido · ${amount}`, body: base };
      } else if (eff.kind === "DEPOSIT") {
        notice = { title: N.depositTitle(amount), body: base };
      } else {
        notice = { title: N.paymentTitle(amount), body: base };
      }
    } else if (to === "REFUNDED" && from !== "REFUNDED") {
      notice =
        incoming === "charged_back"
          ? { title: N.disputeTitle(amount), body: `${base}. Mercado Pago devolvió el pago por un contracargo.` }
          : { title: N.refundTitle(amount), body: base };
    } else if (incoming === "in_mediation" && !otherPayment) {
      notice = { title: N.disputeTitle(amount), body: base };
    }
    if (blockedHold && to === "PAID" && from !== "PAID") logger.info("mp_connect.webhook.hold_blocked", { chargeId });

    return {
      kind: "done",
      from,
      to,
      incoming,
      amountMismatch,
      duplicate,
      autoRefund,
      bookingWritten,
      bookingConfirmed,
      holdLapsed,
      notice,
      noticeBase: base,
      charge: { practitionerId: c.practitionerId, patientId: c.patientId, createdByUserId: c.createdByUserId, preferenceId: c.preferenceId },
      booking: bk ? { id: bk.id, practitionerId: bk.practitionerId, scheduledFor: bk.scheduledFor, roomId: bk.roomId } : null,
      planRefs: plan ? planRefsOf(plan) : [],
      planCancelledChargeIds: plan ? [...(plan.applied?.cancelledLinkIds ?? []), ...plan.cancelledPlanLinkIds] : [],
      feeRef,
      feeCancelledChargeIds,
    };
  // CF4 (E2): con la reserva del turnero la tx puede ESPERAR los locks de agenda (un alta del staff en curso) y correr
  // el veredicto (~5 sentencias): el default de 5 s de Prisma la abortaba bajo carga (500 → MP reintenta, pero el
  // aviso se demora). Mismo techo que los commits de la agenda (`COMMIT_TX` de plans: 15 s); MP espera ~20 s.
  }, lockWindow ? { timeout: 15_000, maxWait: 5_000 } : undefined);

  let outcome: TxOutcome | null = null;
  let lastRelock: ChargeRelock["reason"] | null = null;
  for (let attempt = 0; attempt <= MAX_RELOCKS && !outcome; attempt++) {
    if (attempt > 0) {
      head = await readHead();
      if (!head) return ignore("charge_not_found");
    }
    try {
      outcome = await runTx(lockBookingOf(head!), lockWindowOf(head!), lockPlanOf(head!), head!.feeId ?? null);
    } catch (err) {
      if (!(err instanceof ChargeRelock)) throw err;
      lastRelock = err.reason;
      logger.info("mp_connect.webhook.relock", { chargeId, reason: err.reason, attempt });
    }
  }
  if (!outcome) {
    // La agenda movió la reserva (o se imputó el cobro) entre la lectura y el lock, todas las veces: nada quedó
    // escrito; MP reintenta.
    logger.warn("mp_connect.webhook.retry", { accountId: account.id, reason: `${lastRelock ?? "late_confirm"}_relock` });
    return RETRY;
  }

  if (outcome.kind === "replay") return { ok: true, status: 200, result: "replay" };
  const done = outcome;

  const notifyOwners = (n: Notice) =>
    notifyTenantOwners({
      tenantId,
      kind: NotificationKind.PAYMENT_RECEIVED,
      title: n.title,
      body: n.body,
      link: `/pacientes/${done.charge.patientId}`,
      alsoPractitionerId: done.charge.practitionerId,
      alsoAgendaOperators: true,
      alsoUserId: done.charge.createdByUserId ?? undefined,
    });

  // CF2 (brief T.C «Orden»): la campana ANTES del evento realtime. El cliente refresca la campana cuando le llega el
  // evento del turno; con el orden de antes (realtime → notificación) el refresco no encontraba la fila todavía y el
  // aviso del pago aparecía recién en el próximo refresco. Mismo bug y mismo arreglo que en `submitPublicBooking`.
  if (outcome.notice) await notifyOwners(outcome.notice);

  // SV/§25.2 hallazgo 6: la agenda se entera por realtime + `updatedAt`. Solo si se escribió el turno.
  if (outcome.bookingWritten && outcome.booking) {
    await afterBookingsCommitted(tenantId, [
      {
        bookingId: outcome.booking.id,
        practitionerId: outcome.booking.practitionerId,
        scheduledFor: outcome.booking.scheduledFor,
        roomId: outcome.booking.roomId,
        kind: "booking",
      },
    ]);
  }
  // PP M28: los turnos que cubrió (o descubrió) un pago del plan. Sin `notify`: es plata, no un turno nuevo.
  if (outcome.planRefs.length > 0) await afterBookingsCommitted(tenantId, outcome.planRefs);
  // BC3: el cargo del turno cambió (pagado por MP o perdonado por el reintegro): la agenda y Recepción refrescan.
  if (outcome.feeRef) await afterBookingsCommitted(tenantId, [outcome.feeRef]);
  // BC3: los otros links vivos del cargo, anulados en la tx, se vencen en MP (best effort, como los del plan).
  if (outcome.feeCancelledChargeIds.length > 0) {
    try {
      await expirePreferencesBestEffort(tenantId, outcome.feeCancelledChargeIds, { source });
    } catch (err) {
      logger.warn("mp_connect.webhook.fee_expire_failed", { chargeId, error: err instanceof Error ? err.name : "unknown" });
    }
  }
  // PP M28 (H-MIG2-4): los links de los turnos que cubrió el plan, y el pago del plan reemplazado, se vencen en MP
  // DESPUÉS del commit (best effort; si MP falla, el consumidor igual los toma como duplicado: `collected`).
  if (outcome.planCancelledChargeIds.length > 0) {
    try {
      await expirePreferencesBestEffort(tenantId, outcome.planCancelledChargeIds, { source });
    } catch (err) {
      logger.warn("mp_connect.webhook.plan_expire_failed", { chargeId, error: err instanceof Error ? err.name : "unknown" });
    }
  }

  // Al pasar a PAID se vence la preferencia: un segundo pago del mismo link/checkout sería plata a reintegrar. Best
  // effort y DESPUÉS del commit: si MP falla, el cobro ya quedó PAID y un segundo pago igual se registra como duplicado.
  // CF2-ZF3 (ZA-3): ANTES del aviso al profesional. Ese aviso espera hasta 3 s (mail + push) y, con el orden de antes,
  // durante ese rato el link seguía cobrable; vencer primero achica la ventana del doble pago a la latencia de MP.
  // CF5 (D-CF5-8, riesgo 11): también ante un duplicado: si el paciente pudo pagar dos veces, la preferencia sigue
  // abierta (el vencimiento anterior falló, o hay dos pestañas): se vence de nuevo antes de reintegrar.
  if (((outcome.to === "PAID" && outcome.from !== "PAID") || outcome.autoRefund) && outcome.charge.preferenceId) {
    try {
      const r = await mpExpirePreference(account, outcome.charge.preferenceId, { source });
      if (!r.ok) logger.warn("mp_connect.webhook.expire_failed", { chargeId, error: r.error });
    } catch (err) {
      logger.warn("mp_connect.webhook.expire_failed", { chargeId, error: err instanceof Error ? err.name : "unknown" });
    }
  }

  // CF5 (D-CF5-8): el pago duplicado de MP se reintegra solo (≤ 5 s, nunca tira; lo que falla o no corre lo retoma el
  // cron con la misma clave) y RECIÉN AHÍ se avisa, con el resultado: «reintegrado» o «no pudimos: hacelo a mano».
  if (outcome.autoRefund) {
    const r = await autoRefundDuplicates({ tenantId, chargeId, account, paymentIds: outcome.autoRefund.paymentIds, source });
    const result = r.failed.length > 0 ? "failed" : r.refunded.length > 0 ? "refunded" : "pending";
    await notifyOwners(duplicateRefundNotice(outcome.noticeBase, outcome.autoRefund.amountCents, result));
  }

  // CF2 (D-CF2-11): un REQUIRED no avisa al profesional al reservarse (queda PENDING hasta el pago); lo avisa ESTE
  // webhook cuando el pago lo confirma. Solo con el efecto `confirm` escrito en esta transición: el replay corta antes
  // (idempotencia) y un pago sobre un turno ya confirmado (link, duplicado, reintegro) no es un turno nuevo. Sin hint:
  // el notificador lee las preferencias de la base. Se ESPERA (nunca tira, tope de 3 s): Vercel corta las promesas
  // sueltas al responder, y la latencia acá la paga MP, no el paciente.
  if (outcome.bookingConfirmed && outcome.booking) {
    await notifyPractitionerOfOnlineBooking(tenantId, outcome.booking.id);
    // PP CLAIM-TRN (H-CLAIM-5): el mail de confirmación AL PACIENTE sale con el turno CONFIRMED; en un REQUIRED eso
    // pasa acá (el alta lo dejó PENDING y no mandó nada). Sin hint: el notificador lee la seña/el pago ya commiteado y
    // arma «Pagaste…» y el reintegro al cancelar. `signup: "auto"`: una ficha ya vinculada (`userId`) no muestra el CTA.
    // Import dinámico: `public-booking-internal` arrastra el turnero entero y el consumidor lo necesita solo acá.
    // Nunca tira (tope propio de 3 s); el try es por la lectura del reclamo, que va antes y no tiene red propia: un
    // throw después del commit sería un 500 y MP reintentaría un evento que ya es replay.
    try {
      const { isClaimableTurneroBooking, notifyPatientOfOnlineBooking } = await import("@/lib/public-booking-internal");
      const claim = (await isClaimableTurneroBooking(tenantId, outcome.booking.id)) !== null;
      await notifyPatientOfOnlineBooking(tenantId, outcome.booking.id, { claim, signup: "auto" });
    } catch (err) {
      logger.warn("mp_connect.webhook.patient_notify_failed", { chargeId, error: err instanceof Error ? err.name : "unknown" });
    }
  }

  // PP (PUSH, §5.1): «Recibimos tu pago» al celular del paciente (solo push: MP ya le manda el comprobante). Solo en la
  // transición a PAID de ESTE evento (el replay cortó antes) y con el monto correcto; nunca el monto ni «del plan».
  // Nunca tira (tope de 3 s); el try es por el import.
  if (outcome.to === "PAID" && outcome.from !== "PAID" && !outcome.amountMismatch) {
    try {
      const { notifyPatientPaymentCredited } = await import("@/lib/patient-push-events-internal");
      await notifyPatientPaymentCredited({ tenantId, chargeId });
    } catch (err) {
      logger.warn("mp_connect.webhook.patient_push_failed", { chargeId, error: err instanceof Error ? err.name : "unknown" });
    }
  }

  if (outcome.amountMismatch) {
    logger.warn("mp_connect.webhook.amount_mismatch", { chargeId, captured: capturedCents });
    return { ok: true, status: 200, result: "mismatch" };
  }
  return { ok: true, status: 200, result: "applied" };
}
