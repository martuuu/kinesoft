import "server-only";
import { NotificationKind, Prisma } from "@prisma/client";
// El reintegro automático corre DESPUÉS del commit del webhook (sin Actor) y en el cron: canal service (BYPASSRLS) con
// `tenantId` A MANO en cada WHERE, como el consumidor. `beginChargeRefundInTx` recibe la tx del caller (la action, con
// RLS) y no usa este cliente.
import { prismaService } from "@/lib/db";
import type { DbClient } from "@/lib/rls";
import { auditInTx } from "@/lib/audit";
import { formatARS } from "@/lib/format";
import { logger } from "@/lib/logger";
import { notify, notifyTenantOwners } from "@/lib/notifications-internal";
import { bookingWhenAR } from "@/lib/booking-pro-notify-logic";
import { ONLINE_PAYMENT_NOTIFICATION_COPY } from "@/lib/online-payments-copy";
import { ONLINE_PAYMENTS_AUDIT } from "@/lib/online-payments-types";
import { chargeFlagsOf } from "@/lib/online-charges-view";
import { effectiveChargeTarget, type ChargeKind, type ChargeStatus, type ImputedKind } from "@/lib/online-charge-logic";
import { refundBlocker, type RefundBlocker } from "@/lib/online-charge-imputation-logic";
import { mpRefundPayment, type MpAccountRef, type MpRefreshSource, type MpRefundError } from "@/lib/mp-connect/account-client";
import { consumeConnectWebhook } from "@/lib/mp-connect/consume";
import { planRefundCheckInTx } from "@/lib/plan-payments-internal";

/**
 * Reintegros de cobros online (CF5, sesión MPW; diseño `wip-20/cf5-design-mon.md` §3.2, D-CF5-7/8).
 *
 * Dos caminos, los dos TOTALES y con `X-Idempotency-Key` fija por cobro (o por cobro + pago):
 *   1. **Pedido desde la app** (ACT, «Reintegrar»): `beginChargeRefundInTx` (en la tx de la action: Booking efectivo →
 *      OnlineCharge, marca `rawPayload.refund = requested` + audit) → COMMIT → `refundChargeAfterCommit` (POST a MP sin
 *      tx, y el resultado entra por el MISMO consumidor del webhook, con `source: "request"`: el escritor único del
 *      estado del cobro y del turno sigue siendo `consume.ts`, nunca esto).
 *   2. **Duplicado de MP** (D-CF5-8, el ÚNICO automático): el consumidor deja el pago en `rawPayload.duplicates[]` con
 *      `refund.state = pending` en la misma escritura del intento, y después del commit llama a `autoRefundDuplicates`
 *      (≤ 5 s: MP espera ~20 s la respuesta del webhook, riesgo 5). Lo que falla o no llega a correr lo retoma el cron
 *      (`retryPendingDuplicateRefunds`, etapa del mantenimiento de MP) con la MISMA clave: MP no reintegra dos veces.
 *
 * Contrato de `rawPayload` (§3.1): solo el consumidor y este archivo lo escriben; se lee únicamente con `chargeFlagsOf`.
 *   `duplicates[≤10]: { paymentId, amountCents, detectedAt, refund: { state: pending|requested|done|failed, key, at?,
 *   refundId?, error? } }` · `refund: { state: requested|failed, key, requestedAt, byUserId, refundId?, error? }`.
 *
 * Locks (§4): pedir el reintegro = `Booking (efectivo) FOR UPDATE → OnlineCharge FOR UPDATE` (mismo orden que el
 * consumidor y la imputación). REGISTRAR el resultado de un reintegro = solo `OnlineCharge FOR UPDATE`, nunca Booking
 * después (sería el orden inverso al del consumidor: deadlock). Nada de esto toma locks de agenda.
 */

/** Clave de idempotencia del reintegro pedido desde la app: una por cobro (reintentar = la misma, MP no devuelve dos veces). */
export const refundKey = (chargeId: string) => `kinesoft-refund-${chargeId}`;
/** Clave del reintegro automático de un pago duplicado: una por (cobro, pago de MP). */
export const duplicateRefundKey = (chargeId: string, paymentId: string) => `kinesoft-dup-${chargeId}-${paymentId}`;

/** Tope del reintegro automático dentro del webhook (riesgo 5 del diseño: MP corta a los ~20 s). */
export const AUTO_REFUND_BUDGET_MS = 5_000;
/** El cron reintenta un duplicado durante esta ventana desde que se detectó; después queda «sin hacer» para el staff. */
export const DUPLICATE_REFUND_RETRY_WINDOW_MS = 7 * 86_400_000;
/** Cobros con duplicados pendientes que mira una corrida del cron (acotado, sigue mañana). */
const SWEEP_TAKE = 50;
/**
 * Errores de un reintegro automático que vale la pena reintentar desde el cron: red / 5xx / 429 (`network`), la cuenta
 * a reconectar o sin credencial (se resuelve al reconectar) y sin saldo del vendedor (se resuelve solo). `rejected`,
 * `not_found`, `bad_response` y `already_refunded` no cambian reintentando.
 */
const RETRYABLE: ReadonlySet<string> = new Set<MpRefundError["error"]>(["network", "reauth", "no_credential", "insufficient_funds"]);

type Json = Record<string, unknown>;
const objectOf = (v: unknown): Json | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null);

type DuplicateEntry = {
  paymentId: string;
  amountCents: number | null;
  detectedAt: string;
  refund: { state: "pending" | "requested" | "done" | "failed"; key: string; at?: string; refundId?: string; error?: string };
};

/** `rawPayload.duplicates` saneado (lo escriben el consumidor y este archivo; igual se lee a la defensiva). */
export function duplicatesOf(raw: unknown): DuplicateEntry[] {
  const arr = objectOf(raw)?.duplicates;
  if (!Array.isArray(arr)) return [];
  const out: DuplicateEntry[] = [];
  for (const d of arr.map(objectOf)) {
    if (!d || typeof d.paymentId !== "string") continue;
    const r = objectOf(d.refund) ?? {};
    const state = r.state === "pending" || r.state === "requested" || r.state === "done" || r.state === "failed" ? r.state : "pending";
    out.push({
      paymentId: d.paymentId,
      amountCents: typeof d.amountCents === "number" && Number.isInteger(d.amountCents) ? d.amountCents : null,
      detectedAt: typeof d.detectedAt === "string" ? d.detectedAt : new Date(0).toISOString(),
      refund: {
        state,
        key: typeof r.key === "string" ? r.key : "",
        ...(typeof r.at === "string" ? { at: r.at } : {}),
        ...(typeof r.refundId === "string" ? { refundId: r.refundId } : {}),
        ...(typeof r.error === "string" ? { error: r.error } : {}),
      },
    });
  }
  return out;
}

const ACCOUNT_SELECT = { id: true, tenantId: true, kind: true, status: true, mpUserId: true, webhookRef: true } as const;

/**
 * El turno efectivo cambió entre la lectura y el lock (se imputó el cobro en el medio). Revierte la tx: el caller (ACT)
 * reintenta UNA vez con una lectura nueva. No se toma el turno nuevo con el cobro ya bloqueado: sería
 * OnlineCharge → Booking, el orden inverso al del consumidor (deadlock).
 */
export class ChargeRefundRelockError extends Error {
  constructor() {
    super("charge_refund_relock");
    this.name = "ChargeRefundRelockError";
  }
}

/**
 * Paso 1 del reintegro pedido desde la app, DENTRO de la tx de la action (ya pasó authz: `refundPermission` y, en la
 * cuenta del consultorio, `requireStepUp`). 4-5 sentencias: lectura del cobro, `Booking FOR UPDATE` (si hay turno
 * efectivo), `OnlineCharge FOR UPDATE` + relectura, [BC3: el cargo que retiene lo pagado, solo un PAID con turno],
 * UPDATE del payload, audit.
 *
 * Bloquea igual que la vista (`refundBlocker`): no PAID, ya reintegrado, en disputa, o con un pedido en curso
 * (`refund.state = requested` de menos de 15 min). Un pedido que FALLÓ, o uno `requested` viejo (CF5 ZA-1), se puede
 * repetir: la clave es la misma.
 * Devuelve la cuenta y el pago para `refundChargeAfterCommit`, que corre DESPUÉS del commit (nunca HTTP dentro de una tx).
 */
export async function beginChargeRefundInTx(
  tx: DbClient,
  o: {
    tenantId: string;
    chargeId: string;
    /**
     * Quién lo pide. PP CXL: `null` = el paciente invitado (gestiona con la cookie del turno, sin cuenta); con cuenta del
     * portal va su `userId` (no es miembro del consultorio: el audit lo guarda igual, `actorId` no tiene FK).
     */
    actorUserId: string | null;
    now: Date;
    /**
     * PP CXL (C-PP-M2): `portal` = el reintegro automático de una cancelación en plazo. Queda en `refund.via` y es lo
     * que mira el cron `retryPendingPatientRefunds`: los pedidos del staff NO se reintentan solos (el staff ve
     * «Reintegro sin hacer» y decide), los del paciente sí, porque nadie del consultorio apretó nada. Sin valor =
     * `staff` y el payload queda igual que antes de PP (sin la clave).
     */
    via?: "staff" | "portal";
  }
): Promise<
  | { kind: "ok"; account: MpAccountRef; mpPaymentId: string; amountCents: number; imputedBookingId: string | null }
  | { kind: "blocked"; reason: RefundBlocker | "not-found" }
> {
  // PP (H-PPA-2; §5.2, P1, fila 14): un pago del PLAN que ya cubrió sesiones realizadas o cobradas (de CUALQUIER
  // profesional, P5-d) no se reintegra entero; el parcial es M29. Va PRIMERO por el orden de locks de §6 (paciente →
  // turnos del plan → cobro, el mismo del webhook): `planRefundCheckInTx` los toma, y el `FOR UPDATE` del cobro de abajo
  // es re-entrante. Es la única puerta de un reintegro pedido desde la app: «Reintegrar» del staff, la cancelación del
  // portal y, por lo tanto, el cron (`retryPendingPatientRefunds` solo re-POSTea lo que esta función ya marcó).
  // Un cobro que no es del plan cuesta 1 sentencia (lee `programId`) y sigue como siempre.
  const plan = await planRefundCheckInTx(tx, { tenantId: o.tenantId, chargeId: o.chargeId, now: o.now });
  if (plan.blocker) return { kind: "blocked", reason: plan.blocker };

  const head = await tx.onlineCharge.findFirst({
    where: { id: o.chargeId, tenantId: o.tenantId },
    select: { bookingId: true, imputedBookingId: true },
  });
  if (!head) return { kind: "blocked", reason: "not-found" };
  const lockedBookingId = head.imputedBookingId ?? head.bookingId;
  if (lockedBookingId) {
    await tx.$queryRaw`SELECT "id" FROM "Booking" WHERE "id" = ${lockedBookingId} AND "tenantId" = ${o.tenantId} FOR UPDATE`;
  }
  await tx.$queryRaw`SELECT "id" FROM "OnlineCharge" WHERE "id" = ${o.chargeId} AND "tenantId" = ${o.tenantId} FOR UPDATE`;
  const c = await tx.onlineCharge.findFirst({
    where: { id: o.chargeId, tenantId: o.tenantId },
    select: {
      status: true,
      kind: true,
      bookingId: true,
      imputedBookingId: true,
      imputedKind: true,
      mpStatus: true,
      mpPaymentId: true,
      amountCents: true,
      paidAmountCents: true,
      rawPayload: true,
      mpAccount: { select: ACCOUNT_SELECT },
    },
  });
  if (!c) return { kind: "blocked", reason: "not-found" };
  const eff = effectiveChargeTarget({
    bookingId: c.bookingId,
    kind: c.kind as ChargeKind,
    imputedBookingId: c.imputedBookingId,
    imputedKind: c.imputedKind as ImputedKind | null,
  });
  if (eff.bookingId !== lockedBookingId) throw new ChargeRefundRelockError();

  const flags = chargeFlagsOf(c.rawPayload, { mpPaymentId: c.mpPaymentId });
  // BC3 (C-AUS2, «fee-applied»): con el turno efectivo ya bloqueado, ¿tiene un cargo vivo que consume lo pagado? Sentencia
  // aparte DESPUÉS del lock (snapshot nuevo: ve el cargo que commiteó quien tenía el turno; todo escritor de un cargo toma
  // antes ese lock, C-AUS6). Misma condición que el guard de M33. +1 sentencia solo para un PAID con turno (la base no
  // frena un reintegro: esta es la barrera). El link de un cargo (sin turno) no la paga y se reintegra (→ WAIVED `refunded`).
  let feeApplied = false;
  if (eff.bookingId && c.status === "PAID") {
    const [f] = await tx.$queryRaw<{ feeApplied: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM "BookingFee" f
                      WHERE f."tenantId" = ${o.tenantId} AND f."bookingId" = ${eff.bookingId}
                        AND f."status" IN ('PENDING', 'PAID') AND f."depositAppliedCents" > 0) AS "feeApplied"`;
    feeApplied = f?.feeApplied === true;
  }
  // CF5 ZA-1: un `requested` viejo (la función murió antes del POST, o se perdió el webhook) se vuelve a pedir: el
  // UPDATE de abajo renueva `requestedAt` y el POST sale con la MISMA `refundKey` (MP no reintegra dos veces).
  const blocked = refundBlocker({
    status: c.status as ChargeStatus,
    mpStatus: c.mpStatus,
    refundState: flags.refundState,
    requestedAt: flags.refundRequestedAt,
    now: o.now,
    feeApplied,
  });
  if (blocked) return { kind: "blocked", reason: blocked };
  // PAID siempre tiene comprobante (CHECK de M18); sin número de pago no hay a qué reintegrar.
  if (!c.mpPaymentId) return { kind: "blocked", reason: "not-paid" };

  const prior = objectOf(c.rawPayload) ?? {};
  const refund = {
    state: "requested",
    key: refundKey(o.chargeId),
    requestedAt: o.now.toISOString(),
    byUserId: o.actorUserId,
    // Fixer de PP-W2 (A1): el turno EFECTIVO al pedirlo (`imputedBookingId ?? bookingId`, leído bajo el lock). El cron
    // compara contra el de ahora: si el cobro se imputó después a otro turno, esa plata ya paga ese turno y NO se
    // re-postea (`retryPendingPatientRefunds` → `supersedePatientRefundIfRetargeted`). Solo en los del portal: los del
    // staff no los reintenta nadie solo.
    ...(o.via === "portal" ? { via: "portal", effectiveBookingId: eff.bookingId } : {}),
  };
  // `status: PAID` en el WHERE: con el lock tomado no puede cambiar, pero si cambiara no se marca un pedido sobre otro estado.
  await tx.onlineCharge.updateMany({
    where: { id: o.chargeId, tenantId: o.tenantId, status: "PAID" },
    data: { rawPayload: { ...prior, refund } as Prisma.InputJsonValue },
  });
  const amountCents = c.paidAmountCents ?? c.amountCents;
  await auditInTx(tx, {
    tenantId: o.tenantId,
    actorId: o.actorUserId ?? undefined,
    action: ONLINE_PAYMENTS_AUDIT.onlineChargeRefundRequested,
    entity: "OnlineCharge",
    entityId: o.chargeId,
    payload: {
      amountCents,
      imputedBookingId: c.imputedBookingId,
      ...(o.via === "portal" ? { via: "portal" } : {}),
      // PP (H-PPA-2): qué revierte el reintegro de un pago del plan (lo escribe el consumidor al registrar el resultado).
      ...(plan.programId
        ? { programId: plan.programId, assignedCents: plan.assignedCents, creditCents: plan.creditCents, bookings: plan.bookings }
        : {}),
    },
  });
  return { kind: "ok", account: c.mpAccount, mpPaymentId: c.mpPaymentId, amountCents, imputedBookingId: c.imputedBookingId };
}

/** Registra en `rawPayload` el resultado de un reintegro. Solo `OnlineCharge FOR UPDATE` (§4). */
async function recordOnCharge(
  tenantId: string,
  chargeId: string,
  edit: (prior: Json) => { payload: Json; audit?: { action: string; payload: Record<string, unknown> } } | null
): Promise<void> {
  await prismaService.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "OnlineCharge" WHERE "id" = ${chargeId} AND "tenantId" = ${tenantId} FOR UPDATE`;
    const c = await tx.onlineCharge.findFirst({ where: { id: chargeId, tenantId }, select: { rawPayload: true } });
    if (!c) return;
    const next = edit(objectOf(c.rawPayload) ?? {});
    if (!next) return;
    await tx.onlineCharge.updateMany({ where: { id: chargeId, tenantId }, data: { rawPayload: next.payload as Prisma.InputJsonValue } });
    if (next.audit) {
      await auditInTx(tx, { tenantId, action: next.audit.action, entity: "OnlineCharge", entityId: chargeId, payload: next.audit.payload });
    }
  });
}

/**
 * Paso 2 del reintegro pedido desde la app, DESPUÉS del commit de `beginChargeRefundInTx`. POST total a MP con
 * `refundKey` y, si MP lo aceptó (o ya estaba reintegrado), el resultado entra por el consumidor (`source: "request"`):
 * GET del pago → PAID → REFUNDED, efecto sobre el turno efectivo (`mark-refunded`, o la seña que baja por el trigger),
 * aviso «Reintegro registrado» UNA vez (si el webhook de MP llegó antes, esto es un replay y no repite nada).
 *
 * - `refunded`: el cobro quedó REFUNDED.
 * - `requested`: MP lo aceptó pero el pago todavía no figura reintegrado (lo cierra el webhook). `refund.state` queda
 *   `requested` mientras el cobro siga PAID.
 * - `failed`: `refund.state = failed` con el código (la vista muestra «Reintegro sin hacer» y se puede reintentar).
 * Nunca tira: un error inesperado se registra como `network` (reintentable con la misma clave).
 */
export async function refundChargeAfterCommit(o: {
  tenantId: string;
  chargeId: string;
  account: MpAccountRef;
  mpPaymentId: string;
}): Promise<{ state: "refunded" | "requested" } | { state: "failed"; code: MpRefundError["error"] }> {
  let code: MpRefundError["error"] | null = null;
  let refundId: string | null = null;
  try {
    const r = await mpRefundPayment(o.account, o.mpPaymentId, { idempotencyKey: refundKey(o.chargeId), source: "request" });
    if (r.ok) refundId = r.refundId;
    else if (r.error !== "already_refunded") code = r.error;
  } catch (err) {
    logger.warn("online_charge.refund.post_failed", { chargeId: o.chargeId, error: err instanceof Error ? err.name : "unknown" });
    code = "network";
  }

  if (code) {
    const failedCode = code;
    try {
      await recordOnCharge(o.tenantId, o.chargeId, (prior) => {
        const r = objectOf(prior.refund) ?? {};
        return {
          payload: { ...prior, refund: { ...r, state: "failed", key: refundKey(o.chargeId), error: failedCode, at: new Date().toISOString() } },
        };
      });
    } catch (err) {
      logger.error("online_charge.refund.record_failed", { chargeId: o.chargeId, error: err instanceof Error ? err.name : "unknown" });
    }
    return { state: "failed", code: failedCode };
  }

  // MP lo hizo: el cobro y el turno los mueve el consumidor (escritor único). Un 503 del consumidor (MP caído justo
  // ahora) deja el cobro PAID con `requested`: lo cierra el webhook de MP cuando llegue.
  try {
    await consumeConnectWebhook({ acct: o.account.webhookRef, paymentId: o.mpPaymentId, source: "request" });
  } catch (err) {
    logger.warn("online_charge.refund.consume_failed", { chargeId: o.chargeId, error: err instanceof Error ? err.name : "unknown" });
  }
  let status: string | null = null;
  try {
    if (refundId) {
      const id = refundId;
      await recordOnCharge(o.tenantId, o.chargeId, (prior) => {
        const r = objectOf(prior.refund);
        if (!r) return null;
        return { payload: { ...prior, refund: { ...r, refundId: id } } };
      });
    }
    status = (await prismaService.onlineCharge.findFirst({ where: { id: o.chargeId, tenantId: o.tenantId }, select: { status: true } }))?.status ?? null;
  } catch (err) {
    logger.warn("online_charge.refund.reread_failed", { chargeId: o.chargeId, error: err instanceof Error ? err.name : "unknown" });
  }
  return { state: status === "REFUNDED" ? "refunded" : "requested" };
}

/**
 * Reintegro automático de pagos duplicados (D-CF5-8), DESPUÉS del commit del consumidor. Por cada pago:
 *   1. `refund.state = requested` (si estaba `pending` o `failed`; `done` → nada que hacer);
 *   2. POST total a MP con `duplicateRefundKey` (idempotente: tres replays o el cron después = un solo reintegro);
 *   3. resultado: aprobado → `done` (o `requested` si MP lo dejó en proceso: lo cierra el webhook del pago duplicado,
 *      que el consumidor marca `done`); error → `failed` con el código; ya reintegrado → `done`. Audit
 *      `onlineCharge.duplicate_refund` con el estado.
 * Presupuesto total `AUTO_REFUND_BUDGET_MS`: lo que no llega a correr queda `pending` y lo retoma el cron. NUNCA tira
 * (corre en el webhook: un throw acá sería un 500 y MP reintentaría un pago que ya quedó registrado).
 * `refunded` incluye los que quedaron `requested` (MP los aceptó); `failed`, los que MP rechazó o no respondió.
 */
export async function autoRefundDuplicates(o: {
  tenantId: string;
  chargeId: string;
  account: MpAccountRef;
  paymentIds: string[];
  /** Quién corre el reintegro (marca de REAUTH y aviso de `withAccountToken`). Default «webhook». */
  source?: MpRefreshSource;
  budgetMs?: number;
}): Promise<{ refunded: string[]; failed: string[] }> {
  const refunded: string[] = [];
  const failed: string[] = [];
  const deadline = Date.now() + (o.budgetMs ?? AUTO_REFUND_BUDGET_MS);
  for (const paymentId of [...new Set(o.paymentIds)]) {
    const left = deadline - Date.now();
    if (left <= 0) break; // queda `pending`: el cron lo retoma con la misma clave
    const key = duplicateRefundKey(o.chargeId, paymentId);
    try {
      let go = false;
      await recordOnCharge(o.tenantId, o.chargeId, (prior) => {
        const dups = duplicatesOf(prior);
        const d = dups.find((x) => x.paymentId === paymentId);
        if (!d || d.refund.state === "done") return null;
        d.refund = { ...d.refund, state: "requested", key, at: new Date().toISOString() };
        delete d.refund.error;
        go = true;
        return { payload: { ...prior, duplicates: dups } };
      });
      if (!go) continue;

      let r: Awaited<ReturnType<typeof mpRefundPayment>>;
      try {
        r = await mpRefundPayment(o.account, paymentId, { idempotencyKey: key, source: o.source ?? "webhook", timeoutMs: Math.max(1_000, left) });
      } catch (err) {
        logger.warn("online_charge.dup_refund.post_failed", { chargeId: o.chargeId, error: err instanceof Error ? err.name : "unknown" });
        r = { ok: false, error: "network" };
      }
      const ok = r.ok || r.error === "already_refunded";
      // MP devuelve el reintegro «approved» cuando ya lo hizo; otro estado (in_process) lo cierra el webhook del pago.
      const state: DuplicateEntry["refund"]["state"] = r.ok ? (r.status === "approved" ? "done" : "requested") : ok ? "done" : "failed";
      const refundIdOf = r.ok ? r.refundId : undefined;
      const error = r.ok ? undefined : r.error;
      await recordOnCharge(o.tenantId, o.chargeId, (prior) => {
        const dups = duplicatesOf(prior);
        const d = dups.find((x) => x.paymentId === paymentId);
        if (!d) return null;
        // El webhook del reintegro (MP lo manda apenas reintegra; el fake ANTES de responder) pudo marcarlo `done`: un
        // `requested` no lo pisa.
        const nextState = d.refund.state === "done" && state !== "failed" ? "done" : state;
        d.refund = {
          state: nextState,
          key,
          at: new Date().toISOString(),
          ...(refundIdOf ? { refundId: refundIdOf } : d.refund.refundId ? { refundId: d.refund.refundId } : {}),
          ...(nextState === "failed" && error ? { error } : {}),
        };
        return {
          payload: { ...prior, duplicates: dups },
          audit: { action: ONLINE_PAYMENTS_AUDIT.onlineChargeDuplicateRefund, payload: { paymentId, state: nextState, ...(error ? { error } : {}) } },
        };
      });
      if (ok) refunded.push(paymentId);
      else failed.push(paymentId);
    } catch (err) {
      // Base caída entre pasos: el estado quedó `requested` o `pending`; el cron lo retoma con la misma clave.
      logger.error("online_charge.dup_refund.failed", { chargeId: o.chargeId, error: err instanceof Error ? err.name : "unknown" });
      failed.push(paymentId);
    }
  }
  return { refunded, failed };
}

/** Título y cuerpo de la campana para un pago duplicado según cómo terminó su reintegro automático. */
export function duplicateRefundNotice(
  base: string,
  amountCents: number,
  outcome: "refunded" | "failed" | "pending"
): { title: string; body: string } {
  const amount = formatARS(amountCents);
  const C = ONLINE_PAYMENT_NOTIFICATION_COPY;
  if (outcome === "refunded") return { title: C.duplicateRefundedTitle(amount), body: `${base}. ${C.duplicateRefundedBody}` };
  if (outcome === "failed") return { title: C.duplicateTitle(amount), body: `${base}. ${C.duplicateRefundFailedBody}` };
  return { title: C.duplicateTitle(amount), body: `${base}. ${C.duplicateBody}` };
}

/**
 * Etapa del cron (`runMpConnectMaintenance`): reintenta los reintegros automáticos de duplicados que quedaron `pending`
 * (el webhook no llegó a correrlos), `requested` (sin respuesta de MP) o `failed` con un error reintentable, detectados
 * hace menos de `DUPLICATE_REFUND_RETRY_WINDOW_MS`. Misma clave → MP no reintegra dos veces. Si alguno que había
 * fallado sale bien, avisa «Pago duplicado reintegrado» (el staff había recibido «No pudimos reintegrarlo solo»: sin
 * este aviso podría reintegrarlo a mano).
 *
 * Acotado: `SWEEP_TAKE` cobros y el presupuesto de tiempo del caller; nunca tira (cuenta en `failed`).
 * `opts.tenantIds`: como el resto del cron, para los tests que comparten la base.
 */
export async function retryPendingDuplicateRefunds(
  now: Date,
  budgetMs: number,
  opts: { tenantIds?: readonly string[] } = {}
): Promise<{ retried: number; failed: number }> {
  const deadline = Date.now() + budgetMs;
  let retried = 0;
  let failed = 0;
  if (budgetMs <= 0) return { retried, failed };
  const since = new Date(now.getTime() - DUPLICATE_REFUND_RETRY_WINDOW_MS).toISOString();
  const scope =
    opts.tenantIds && opts.tenantIds.length > 0 ? Prisma.sql`AND c."tenantId" IN (${Prisma.join([...opts.tenantIds])})` : Prisma.empty;
  if (opts.tenantIds && opts.tenantIds.length === 0) return { retried, failed };
  let rows: { id: string; tenantId: string }[] = [];
  try {
    // Sin índice a propósito: corre una vez por día, sobre los cobros con `duplicates` (rarísimos), acotado.
    rows = await prismaService.$queryRaw<{ id: string; tenantId: string }[]>`
      SELECT c."id", c."tenantId" FROM "OnlineCharge" c
       WHERE jsonb_typeof(c."rawPayload"->'duplicates') = 'array' ${scope}
         AND EXISTS (SELECT 1 FROM jsonb_array_elements(c."rawPayload"->'duplicates') d
                      WHERE d->'refund'->>'state' IN ('pending', 'requested', 'failed')
                        AND d->>'detectedAt' >= ${since})
       ORDER BY c."updatedAt" ASC, c."id" ASC
       LIMIT ${SWEEP_TAKE}`;
  } catch (err) {
    logger.warn("cron.mp_connect.dup_refund_scan_failed", { error: err instanceof Error ? err.name : "unknown" });
    return { retried, failed: 1 };
  }

  for (const row of rows) {
    const left = deadline - Date.now();
    if (left <= 0) break;
    try {
      const c = await prismaService.onlineCharge.findFirst({
        where: { id: row.id, tenantId: row.tenantId },
        select: { rawPayload: true, mpAccount: { select: ACCOUNT_SELECT } },
      });
      // Cuenta no ACTIVE: el token no sirve (REAUTH / desconectada). Se reintenta cuando el Titular reconecte.
      if (!c || c.mpAccount.status !== "ACTIVE") continue;
      const due = duplicatesOf(c.rawPayload).filter(
        (d) =>
          d.detectedAt >= since &&
          (d.refund.state === "pending" || d.refund.state === "requested" || (d.refund.state === "failed" && RETRYABLE.has(d.refund.error ?? "network")))
      );
      if (due.length === 0) continue;
      const r = await autoRefundDuplicates({
        tenantId: row.tenantId,
        chargeId: row.id,
        account: c.mpAccount,
        paymentIds: due.map((d) => d.paymentId),
        source: "cron",
        budgetMs: left,
      });
      retried += r.refunded.length;
      failed += r.failed.length;
      if (r.refunded.length > 0) {
        const cents = due.filter((d) => r.refunded.includes(d.paymentId)).reduce((a, d) => a + (d.amountCents ?? 0), 0);
        await notifyDuplicateRefundOutcome({ tenantId: row.tenantId, chargeId: row.id, amountCents: cents, outcome: "refunded" });
      }
    } catch (err) {
      failed++;
      logger.warn("cron.mp_connect.dup_refund_failed", { chargeId: row.id, error: err instanceof Error ? err.name : "unknown" });
    }
  }
  return { retried, failed };
}

/**
 * Campana del reintegro automático fuera del webhook (cron): mismos destinatarios que cualquier pago del cobro.
 * Lee lo mínimo para el cuerpo (`<servicio> · <paciente>`, como el consumidor). Nunca tira.
 */
async function notifyDuplicateRefundOutcome(o: {
  tenantId: string;
  chargeId: string;
  amountCents: number;
  outcome: "refunded" | "failed";
}): Promise<void> {
  try {
    const c = await prismaService.onlineCharge.findFirst({
      where: { id: o.chargeId, tenantId: o.tenantId },
      select: {
        practitionerId: true,
        patientId: true,
        createdByUserId: true,
        patient: { select: { firstName: true, lastName: true } },
        booking: { select: { service: { select: { name: true } } } },
        imputedBooking: { select: { service: { select: { name: true } } } },
      },
    });
    if (!c) return;
    const who = `${c.patient.firstName} ${c.patient.lastName}`.trim();
    const svc = c.imputedBooking?.service.name ?? c.booking?.service.name ?? null;
    const base = svc ? `${svc} · ${who}` : `Link de pago · ${who}`;
    const n = duplicateRefundNotice(base, o.amountCents, o.outcome);
    await notifyTenantOwners({
      tenantId: o.tenantId,
      kind: NotificationKind.PAYMENT_RECEIVED,
      title: n.title,
      body: n.body,
      link: `/pacientes/${c.patientId}`,
      alsoPractitionerId: c.practitionerId,
      alsoAgendaOperators: true,
      alsoUserId: c.createdByUserId ?? undefined,
    });
  } catch (err) {
    logger.warn("online_charge.dup_refund.notify_failed", { chargeId: o.chargeId, error: err instanceof Error ? err.name : "unknown" });
  }
}

// ── PP CXL · reintegros automáticos del paciente (C-PP-M2) ──────────────────────────────────────────────────────────

/**
 * Pedido `requested` del paciente sin cerrar: a los 15 min el cron lo vuelve a pedir con la MISMA clave (la función que
 * hizo el POST pudo morir, o el webhook de MP perderse). Es el mismo umbral que `refundBlocker` usa para dejar que el
 * staff lo repita (CF5 ZA-1): antes de eso un `requested` es un pedido en vuelo y repetirlo no agrega nada.
 */
export const PATIENT_REFUND_RETRY_AFTER_MS = 15 * 60_000;
/** C-PP-M2: el cron reintenta el reintegro del paciente durante 7 días desde el pedido; después avisa «Reintegro sin hacer». */
export const PATIENT_REFUND_RETRY_WINDOW_MS = 7 * 86_400_000;
/** Cobros con reintegros del paciente pendientes que mira una corrida del cron (acotado, sigue mañana). */
const PATIENT_SWEEP_TAKE = 50;

/** Lo que el cron y la vista del paciente leen de `rawPayload.refund` cuando lo pidió el portal. */
type PortalRefundEntry = {
  state: "requested" | "failed";
  requestedAt: string | null;
  error: string | null;
  exhaustedAt: string | null;
};

/** `rawPayload.refund` si lo pidió el portal (`via: "portal"`, escrito por `beginChargeRefundInTx`); si no, null. */
export function portalRefundOf(raw: unknown): PortalRefundEntry | null {
  const r = objectOf(objectOf(raw)?.refund);
  if (!r || r.via !== "portal") return null;
  if (r.state !== "requested" && r.state !== "failed") return null;
  const iso = (v: unknown) => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? v : null);
  return {
    state: r.state,
    requestedAt: iso(r.requestedAt),
    error: typeof r.error === "string" ? r.error : null,
    exhaustedAt: iso(r.exhaustedAt),
  };
}

/** Un error de `mpRefundPayment` que reintentar no arregla (`rejected`, `not_found`, `bad_response`, …). */
export function isRetryableRefundError(code: string | null | undefined): boolean {
  return RETRYABLE.has(code ?? "network");
}

/**
 * Cómo ve el PACIENTE el reintegro de un cobro que se pidió al cancelar desde el portal (MGA lo pinta con
 * `SELF_SERVICE_COPY.cancelled.*`; el mail de la cancelación usa lo mismo):
 * - `done`: el cobro quedó REFUNDED;
 * - `requested`: Mercado Pago lo está haciendo (o el cron lo va a reintentar: red, cuenta a reconectar, sin saldo);
 * - `pending`: el automático no va a salir (se agotaron los 7 días o MP lo rechazó de una forma que reintentar no
 *   arregla) → «El consultorio te va a devolver la seña»;
 * - `null`: no hay reintegro del portal en ese cobro.
 */
export function portalRefundPatientStatus(c: { status: string; rawPayload: unknown }): "done" | "requested" | "pending" | null {
  if (c.status === "REFUNDED") return "done";
  if (c.status !== "PAID") return null;
  const r = portalRefundOf(c.rawPayload);
  if (!r) return null;
  if (r.exhaustedAt || (r.state === "failed" && !isRetryableRefundError(r.error))) return "pending";
  return "requested";
}

/**
 * C-PP-M2 · reintegro automático del paciente, después del commit de la cancelación: `refundChargeAfterCommit` por
 * cobro con un presupuesto TOTAL (`budgetMs`, 8 s en el portal: el paciente está esperando la respuesta de la hoja y
 * Vercel corta las promesas sueltas). Lo que no llega a terminar queda `requested` y lo retoma el cron a los 15 min con
 * la MISMA clave (`kinesoft-refund-<chargeId>`): MP nunca reintegra dos veces. Nunca tira.
 */
export async function refundPortalChargesAfterCommit(o: {
  tenantId: string;
  charges: ReadonlyArray<{ chargeId: string; account: MpAccountRef; mpPaymentId: string }>;
  budgetMs: number;
}): Promise<Map<string, "refunded" | "requested" | "pending">> {
  const out = new Map<string, "refunded" | "requested" | "pending">();
  const deadline = Date.now() + o.budgetMs;
  for (const c of o.charges) {
    const left = deadline - Date.now();
    if (left <= 0) {
      out.set(c.chargeId, "requested");
      continue;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const timeout = new Promise<"timeout">((res) => {
        timer = setTimeout(() => res("timeout"), left);
      });
      const r = await Promise.race([refundChargeAfterCommit({ tenantId: o.tenantId, ...c }), timeout]);
      if (r === "timeout") out.set(c.chargeId, "requested");
      else if (r.state === "failed") out.set(c.chargeId, isRetryableRefundError(r.code) ? "requested" : "pending");
      else out.set(c.chargeId, r.state);
    } catch (err) {
      logger.warn("portal.cancel.refund_failed", { chargeId: c.chargeId, error: err instanceof Error ? err.name : "unknown" });
      out.set(c.chargeId, "requested");
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  return out;
}

/** Audit del reintegro del paciente que el cron dio por agotado (uno por cobro: la marca `exhaustedAt` lo cierra). */
export const PATIENT_REFUND_EXHAUSTED_AUDIT = "onlineCharge.refund_exhausted";

/** Título y cuerpo del aviso «Reintegro sin hacer» (C-PP-M2) al dueño de la cuenta que cobró. */
export const PATIENT_REFUND_EXHAUSTED_COPY = {
  title: (amount: string) => `Reintegro sin hacer · ${amount}`,
  body: (who: string, when: string) =>
    `${who} canceló desde el portal su turno del ${when} y no pudimos devolverle el pago por Mercado Pago. Reintegralo desde Cobros o desde Mercado Pago.`,
} as const;

/** Membresía usable: no suspendida, invitación aceptada y usuario no deshabilitado (HD-12, como `notifyMpReauth`). */
const USABLE_MEMBER = { disabledAt: null, acceptedAt: { not: null }, user: { disabledAt: null } } as const;

/**
 * «Dueño de la cuenta» que cobró (CF5: solo él reintegra): la del CONSULTORIO → el Titular principal (OWNER usable);
 * la de un PROFESIONAL → ese profesional con membresía usable acá. Mismo criterio que `notifyMpReauth`; copiado y no
 * importado porque ese módulo es una hoja que solo exporta el aviso de reconexión.
 */
async function refundOwnerUserIds(tenantId: string, account: { kind: string; practitionerId: string | null }): Promise<string[]> {
  if (account.kind === "CLINIC" || !account.practitionerId) {
    const owners = await prismaService.membership.findMany({
      where: { tenantId, role: "OWNER", ...USABLE_MEMBER },
      select: { userId: true },
    });
    return owners.map((m) => m.userId);
  }
  const prac = await prismaService.practitioner.findFirst({
    where: {
      id: account.practitionerId,
      tenantId,
      user: { disabledAt: null, memberships: { some: { tenantId, disabledAt: null, acceptedAt: { not: null } } } },
    },
    select: { userId: true },
  });
  return prac?.userId ? [prac.userId] : [];
}

/**
 * Marca el reintegro del paciente como AGOTADO (`exhaustedAt`) y avisa «Reintegro sin hacer» al dueño de la cuenta, UNA
 * vez: la marca se escribe con el cobro `FOR UPDATE` y solo si no estaba (dos corridas del cron a la vez avisan una).
 * Un `requested` pasa a `failed` (con el último código, o `network`): así Cobros lo muestra «Reintegro sin hacer» con
 * «Reintentar» y la misma clave (si MP en realidad lo había hecho, el reintento da `already_refunded` y lo cierra).
 */
async function exhaustPatientRefund(
  tenantId: string,
  chargeId: string,
  now: Date,
  reason: "expired" | "hopeless" | "no-payment",
): Promise<boolean> {
  let marked = false;
  await recordOnCharge(tenantId, chargeId, (prior) => {
    const r = objectOf(prior.refund);
    if (!r || r.via !== "portal" || typeof r.exhaustedAt === "string") return null;
    marked = true;
    const error = typeof r.error === "string" ? r.error : "network";
    return {
      payload: { ...prior, refund: { ...r, state: "failed", error, exhaustedAt: now.toISOString(), exhaustedReason: reason } },
      audit: { action: PATIENT_REFUND_EXHAUSTED_AUDIT, payload: { via: "portal", error, reason } },
    };
  });
  if (!marked) return false;
  try {
    const c = await prismaService.onlineCharge.findFirst({
      where: { id: chargeId, tenantId },
      select: {
        amountCents: true,
        paidAmountCents: true,
        patientId: true,
        patient: { select: { firstName: true, lastName: true } },
        booking: { select: { scheduledFor: true } },
        imputedBooking: { select: { scheduledFor: true } },
        mpAccount: { select: { kind: true, practitionerId: true } },
      },
    });
    if (!c) return true;
    const when = c.imputedBooking?.scheduledFor ?? c.booking?.scheduledFor ?? null;
    const w = when ? bookingWhenAR(when) : null;
    const who = `${c.patient.firstName} ${c.patient.lastName}`.trim() || "Un paciente";
    for (const userId of await refundOwnerUserIds(tenantId, c.mpAccount)) {
      await notify({
        tenantId,
        userId,
        kind: NotificationKind.PAYMENT_RECEIVED,
        title: PATIENT_REFUND_EXHAUSTED_COPY.title(formatARS(c.paidAmountCents ?? c.amountCents)),
        body: PATIENT_REFUND_EXHAUSTED_COPY.body(who, w ? `${w.dayLabel} a las ${w.time}` : "cancelado"),
        link: "/cobros",
      });
    }
  } catch (err) {
    logger.warn("cron.patient_refund.notify_failed", { chargeId, error: err instanceof Error ? err.name : "unknown" });
  }
  return true;
}

/** Por qué el reintegro del portal ya no corresponde: la plata ahora paga otro turno. */
export type PatientRefundRetarget = "imputed" | "booking-changed";

/**
 * Fixer de PP-W2 (A1, ALTO). ¿El cobro cambió de turno desde que el portal pidió el reintegro? Puro.
 *   - `imputed`: se imputó DESPUÉS del pedido (`imputedAt > refund.requestedAt`), o se imputó y el pedido no tiene fecha
 *     legible (fail closed);
 *   - `booking-changed`: el turno efectivo de ahora no es el que quedó en `refund.effectiveBookingId`, o el pedido no lo
 *     guardó (fail closed: sin saber a qué turno iba la plata no se re-postea; lo resuelve el consultorio).
 * `null` = sigue siendo el mismo turno: el cron puede reintentar.
 */
export function patientRefundRetargeted(
  c: { bookingId: string | null; kind: string; imputedBookingId: string | null; imputedKind: string | null; imputedAt: Date | null },
  refund: Record<string, unknown>,
): PatientRefundRetarget | null {
  const eff = effectiveChargeTarget({
    bookingId: c.bookingId,
    kind: c.kind as ChargeKind,
    imputedBookingId: c.imputedBookingId,
    imputedKind: c.imputedKind as ImputedKind | null,
  }).bookingId;
  const requestedMs = typeof refund.requestedAt === "string" ? Date.parse(refund.requestedAt) : NaN;
  if (c.imputedAt && (!Number.isFinite(requestedMs) || c.imputedAt.getTime() > requestedMs)) return "imputed";
  const stored = refund.effectiveBookingId;
  if (stored !== null && typeof stored !== "string") return "booking-changed";
  if (stored !== eff) return c.imputedBookingId ? "imputed" : "booking-changed";
  return null;
}

const RETARGET_SELECT = { bookingId: true, kind: true, imputedBookingId: true, imputedKind: true, imputedAt: true } as const;

/**
 * A1: con el cobro `FOR UPDATE` (§4: solo el cobro, nunca Booking después), vuelve a mirar `patientRefundRetargeted` y,
 * si el turno cambió, cierra el pedido SIN POST: `refund.state = superseded` + `exhaustedAt` + `exhaustedReason` y el
 * audit `onlineCharge.refund_exhausted` con el motivo. No avisa «Reintegro sin hacer»: la plata no se perdió, el staff
 * la usó en otro turno, y el aviso empujaría a reintegrarla dos veces. `superseded` no es un estado que lea
 * `chargeFlagsOf` (Cobros no muestra «Reintegro sin hacer» ni el paciente «lo devuelve el consultorio») y deja de
 * bloquear la imputación. Devuelve el motivo si cerró el pedido; `null` si no había nada que cerrar.
 */
async function supersedePatientRefundIfRetargeted(tenantId: string, chargeId: string, now: Date): Promise<PatientRefundRetarget | null> {
  let reason: PatientRefundRetarget | null = null;
  await prismaService.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "OnlineCharge" WHERE "id" = ${chargeId} AND "tenantId" = ${tenantId} FOR UPDATE`;
    const c = await tx.onlineCharge.findFirst({ where: { id: chargeId, tenantId }, select: { rawPayload: true, ...RETARGET_SELECT } });
    if (!c) return;
    const prior = objectOf(c.rawPayload) ?? {};
    const r = objectOf(prior.refund);
    if (!r || r.via !== "portal" || typeof r.exhaustedAt === "string") return;
    const why = patientRefundRetargeted(c, r);
    if (!why) return;
    reason = why;
    await tx.onlineCharge.updateMany({
      where: { id: chargeId, tenantId },
      data: {
        rawPayload: { ...prior, refund: { ...r, state: "superseded", exhaustedAt: now.toISOString(), exhaustedReason: why } } as Prisma.InputJsonValue,
      },
    });
    await auditInTx(tx, {
      tenantId,
      action: PATIENT_REFUND_EXHAUSTED_AUDIT,
      entity: "OnlineCharge",
      entityId: chargeId,
      payload: { via: "portal", reason: why, imputedBookingId: c.imputedBookingId },
    });
  });
  if (reason) logger.info("cron.patient_refund.superseded", { chargeId, reason });
  return reason;
}

/**
 * C-PP-M2 · etapa del cron diario (`runMpConnectMaintenance`, después de los duplicados): reintegros que pidió el
 * PORTAL (`refund.via = portal`) y siguen sin cerrar en un cobro PAID:
 *   - `requested` de hace más de 15 min, o `failed` con un error reintentable (red, cuenta a reconectar, sin saldo),
 *     de hasta 7 días desde el pedido → se vuelve a POSTear con la MISMA clave (`refundChargeAfterCommit`), solo con la
 *     cuenta ACTIVE y Mercado Pago prendido (`mpEnabled`); si no, espera a la próxima corrida;
 *   - más de 7 días, o un `failed` que reintentar no arregla → «agotado»: `exhaustPatientRefund` (aviso «Reintegro sin
 *     hacer» al dueño de la cuenta, una vez) y el paciente pasa a ver «El consultorio te va a devolver la seña»
 *     (`portalRefundPatientStatus` → `pending`).
 * Lo pedido por el staff no entra (sin `via`): ahí decide quien apretó «Reintegrar». Si el staff vuelve a pedir uno del
 * paciente, `beginChargeRefundInTx` reescribe `refund` sin `via` y el cron lo suelta.
 *
 * Fixer de PP-W2 (A1, ALTO): ANTES de cualquier POST se mira si el cobro cambió de turno desde el pedido (imputado a
 * otro turno: `patientRefundRetargeted`). Si cambió, se cierra el pedido sin POST (`supersedePatientRefundIfRetargeted`,
 * bajo el lock del cobro). Antes el cron devolvía una seña que ya pagaba otro turno. La imputación nueva además queda
 * bloqueada mientras el pedido del portal esté abierto (`portalRefundOpen` en `imputationBlocker`): esto es la red.
 *
 * Acotado (`PATIENT_SWEEP_TAKE` y el presupuesto del caller), idempotente y nunca tira. `opts.tenantIds` como el resto
 * del cron (tests que comparten la base).
 */
export async function retryPendingPatientRefunds(
  now: Date,
  budgetMs: number,
  opts: { tenantIds?: readonly string[]; mpEnabled?: boolean } = {}
): Promise<{ retried: number; failed: number; exhausted: number }> {
  const out = { retried: 0, failed: 0, exhausted: 0 };
  if (budgetMs <= 0) return out;
  if (opts.tenantIds && opts.tenantIds.length === 0) return out;
  const deadline = Date.now() + budgetMs;
  const scope =
    opts.tenantIds && opts.tenantIds.length > 0 ? Prisma.sql`AND c."tenantId" IN (${Prisma.join([...opts.tenantIds])})` : Prisma.empty;
  // PP-ZF3 (ZA-4): el barrido tomaba los 50 más viejos por `updatedAt` y salteaba SIN escribir lo que no se podía
  // reintentar (cuenta no ACTIVE, MP apagado, `requested` de menos de 15 min). Esas filas no mueven `updatedAt`: con 50
  // trabados de una cuenta desconectada, los de las demás cuentas no se reintentaban nunca, hasta que los 50 cumplían
  // 7 días. Ahora son dos lecturas y cada fila que entra se escribe (POST, agotar o `superseded`), así que ninguna tapa
  // a otra:
  //   1. vencidos (pedido de hace más de 7 días, o sin fecha legible): se agotan con la cuenta que sea, sin POST;
  //   2. reintentables: cuenta ACTIVE (y MP prendido), sin los `requested` de menos de 15 min.
  // Un rechazo sin arreglo o una imputación de una cuenta no ACTIVE espera a que se reconecte o a los 7 días (antes
  // se cerraba en la corrida; el paciente sigue viendo «pedido» y la imputación sigue bloqueada mientras tanto).
  // Las fechas van como texto ISO (las escribe `toISOString`): se comparan como texto, y lo que no tiene esa forma
  // cuenta como sin fecha legible (fail-closed, igual que el `Date.parse` del loop).
  const expiredCutoff = new Date(now.getTime() - PATIENT_REFUND_RETRY_WINDOW_MS).toISOString();
  const retryCutoff = new Date(now.getTime() - PATIENT_REFUND_RETRY_AFTER_MS).toISOString();
  const requestedAt = Prisma.sql`COALESCE(c."rawPayload"->'refund'->>'requestedAt', '')`;
  const isoShape = Prisma.sql`${requestedAt} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,3})?Z$'`;
  const open = Prisma.sql`c."status" = 'PAID' ${scope}
         AND c."rawPayload"->'refund'->>'via' = 'portal'
         AND c."rawPayload"->'refund'->>'state' IN ('requested', 'failed')
         AND c."rawPayload"->'refund'->'exhaustedAt' IS NULL`;
  let rows: { id: string; tenantId: string }[] = [];
  try {
    // Sin índice a propósito: corre una vez por día sobre los PAID con un reintegro del portal sin cerrar (rarísimos).
    const expired = await prismaService.$queryRaw<{ id: string; tenantId: string }[]>`
      SELECT c."id", c."tenantId" FROM "OnlineCharge" c
       WHERE ${open}
         AND (NOT (${isoShape}) OR ${requestedAt} < ${expiredCutoff})
       ORDER BY c."updatedAt" ASC, c."id" ASC
       LIMIT ${PATIENT_SWEEP_TAKE}`;
    const retryable =
      opts.mpEnabled === false
        ? []
        : await prismaService.$queryRaw<{ id: string; tenantId: string }[]>`
      SELECT c."id", c."tenantId" FROM "OnlineCharge" c
        JOIN "MpAccount" a ON a."id" = c."mpAccountId" AND a."tenantId" = c."tenantId" AND a."status" = 'ACTIVE'
       WHERE ${open}
         AND ${isoShape} AND ${requestedAt} >= ${expiredCutoff}
         AND NOT (c."rawPayload"->'refund'->>'state' = 'requested' AND ${requestedAt} > ${retryCutoff})
       ORDER BY c."updatedAt" ASC, c."id" ASC
       LIMIT ${PATIENT_SWEEP_TAKE}`;
    rows = [...expired, ...retryable];
  } catch (err) {
    logger.warn("cron.patient_refund.scan_failed", { error: err instanceof Error ? err.name : "unknown" });
    return { ...out, failed: 1 };
  }

  for (const row of rows) {
    if (Date.now() >= deadline) break;
    try {
      const c = await prismaService.onlineCharge.findFirst({
        where: { id: row.id, tenantId: row.tenantId, status: "PAID" },
        select: { rawPayload: true, mpPaymentId: true, mpAccount: { select: ACCOUNT_SELECT }, ...RETARGET_SELECT },
      });
      const r = c ? portalRefundOf(c.rawPayload) : null;
      if (!c || !r || r.exhaustedAt) continue;
      // A1: lectura sin lock como filtro barato; si parece cambiado, se decide y se escribe con el cobro bloqueado.
      const rawRefund = objectOf(objectOf(c.rawPayload)?.refund) ?? {};
      if (patientRefundRetargeted(c, rawRefund) && (await supersedePatientRefundIfRetargeted(row.tenantId, row.id, now))) {
        out.exhausted++;
        continue;
      }
      const requestedMs = r.requestedAt ? Date.parse(r.requestedAt) : NaN;
      // Sin fecha legible no hay ventana que medir: se agota (fail-closed: lo resuelve el consultorio, nunca un POST
      // eterno).
      const expired = !Number.isFinite(requestedMs) || now.getTime() - requestedMs > PATIENT_REFUND_RETRY_WINDOW_MS;
      const hopeless = r.state === "failed" && !isRetryableRefundError(r.error);
      if (expired || hopeless || !c.mpPaymentId) {
        const why = expired ? "expired" : hopeless ? "hopeless" : "no-payment";
        if (await exhaustPatientRefund(row.tenantId, row.id, now, why)) out.exhausted++;
        continue;
      }
      if (r.state === "requested" && now.getTime() - requestedMs < PATIENT_REFUND_RETRY_AFTER_MS) continue;
      // Cuenta no ACTIVE o MP apagado: el token no sirve; se reintenta en la próxima corrida (dentro de los 7 días).
      if (c.mpAccount.status !== "ACTIVE" || opts.mpEnabled === false) continue;
      const res = await refundPortalChargesAfterCommit({
        tenantId: row.tenantId,
        charges: [{ chargeId: row.id, account: c.mpAccount, mpPaymentId: c.mpPaymentId }],
        budgetMs: Math.max(1_000, deadline - Date.now()),
      });
      const st = res.get(row.id);
      if (st === "refunded" || st === "requested") out.retried++;
      else out.failed++;
      if (st === "pending" && (await exhaustPatientRefund(row.tenantId, row.id, now, "hopeless"))) out.exhausted++;
    } catch (err) {
      out.failed++;
      logger.warn("cron.patient_refund.failed", { chargeId: row.id, error: err instanceof Error ? err.name : "unknown" });
    }
  }
  return out;
}
