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
import { notifyTenantOwners } from "@/lib/notifications-internal";
import { ONLINE_PAYMENT_NOTIFICATION_COPY } from "@/lib/online-payments-copy";
import { ONLINE_PAYMENTS_AUDIT } from "@/lib/online-payments-types";
import { chargeFlagsOf } from "@/lib/online-charges-view";
import { effectiveChargeTarget, type ChargeKind, type ChargeStatus, type ImputedKind } from "@/lib/online-charge-logic";
import { refundBlocker, type RefundBlocker } from "@/lib/online-charge-imputation-logic";
import { mpRefundPayment, type MpAccountRef, type MpRefreshSource, type MpRefundError } from "@/lib/mp-connect/account-client";
import { consumeConnectWebhook } from "@/lib/mp-connect/consume";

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
 * efectivo), `OnlineCharge FOR UPDATE` + relectura, UPDATE del payload, audit.
 *
 * Bloquea igual que la vista (`refundBlocker`): no PAID, ya reintegrado, en disputa, o con un pedido en curso
 * (`refund.state = requested` de menos de 15 min). Un pedido que FALLÓ, o uno `requested` viejo (CF5 ZA-1), se puede
 * repetir: la clave es la misma.
 * Devuelve la cuenta y el pago para `refundChargeAfterCommit`, que corre DESPUÉS del commit (nunca HTTP dentro de una tx).
 */
export async function beginChargeRefundInTx(
  tx: DbClient,
  o: { tenantId: string; chargeId: string; actorUserId: string; now: Date }
): Promise<
  | { kind: "ok"; account: MpAccountRef; mpPaymentId: string; amountCents: number; imputedBookingId: string | null }
  | { kind: "blocked"; reason: RefundBlocker | "not-found" }
> {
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
  // CF5 ZA-1: un `requested` viejo (la función murió antes del POST, o se perdió el webhook) se vuelve a pedir: el
  // UPDATE de abajo renueva `requestedAt` y el POST sale con la MISMA `refundKey` (MP no reintegra dos veces).
  const blocked = refundBlocker({
    status: c.status as ChargeStatus,
    mpStatus: c.mpStatus,
    refundState: flags.refundState,
    requestedAt: flags.refundRequestedAt,
    now: o.now,
  });
  if (blocked) return { kind: "blocked", reason: blocked };
  // PAID siempre tiene comprobante (CHECK de M18); sin número de pago no hay a qué reintegrar.
  if (!c.mpPaymentId) return { kind: "blocked", reason: "not-paid" };

  const prior = objectOf(c.rawPayload) ?? {};
  const refund = { state: "requested", key: refundKey(o.chargeId), requestedAt: o.now.toISOString(), byUserId: o.actorUserId };
  // `status: PAID` en el WHERE: con el lock tomado no puede cambiar, pero si cambiara no se marca un pedido sobre otro estado.
  await tx.onlineCharge.updateMany({
    where: { id: o.chargeId, tenantId: o.tenantId, status: "PAID" },
    data: { rawPayload: { ...prior, refund } as Prisma.InputJsonValue },
  });
  const amountCents = c.paidAmountCents ?? c.amountCents;
  await auditInTx(tx, {
    tenantId: o.tenantId,
    actorId: o.actorUserId,
    action: ONLINE_PAYMENTS_AUDIT.onlineChargeRefundRequested,
    entity: "OnlineCharge",
    entityId: o.chargeId,
    payload: { amountCents, imputedBookingId: c.imputedBookingId },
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
