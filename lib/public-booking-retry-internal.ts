import "server-only";
import { z } from "zod";
// Turnero público: sin Actor → canal de servicio (BYPASSRLS), `tenantId` A MANO en cada where. Ver lib/db.ts#prismaService.
import { prismaService as prisma } from "@/lib/db";
import { logger } from "@/lib/logger";
import { isPublicReservation } from "@/lib/booking-capacity";
import { cancelBookingsInTx } from "@/lib/bookings-cancel-internal";
import { closeSourceFor } from "@/lib/booking-close-logic";
import { afterBookingsCommitted } from "@/lib/booking-events-internal";
import { consumeConnectWebhook } from "@/lib/mp-connect/consume";
import {
  expirePreferencesBestEffort,
  mpExpirePreference,
  mpReopenPreference,
  mpSearchPaymentsByReference,
  type MpAccountRef,
} from "@/lib/mp-connect/account-client";
import { openTurneroPreference } from "@/lib/public-booking-charge-internal";
import { publicPayRetryStep, turneroChargeExpiresAt } from "@/lib/public-booking-payment";
import { mpCallBudget } from "@/lib/public-booking-return-internal";
import { slotBlockedInTx } from "@/lib/slot-holds-internal";
import { ONLINE_PAYMENTS_AUDIT } from "@/lib/online-payments-types";
import type { ChargeStatus } from "@/lib/online-charge-logic";

/**
 * CF5 (sesión PUB, F6, D-CF5-9/12): «Intentar de nuevo» del paciente SIN cobro duplicado. Decisión de Martin (10-nov):
 * «permitimos un segundo intento. OJO, repasar bien QUE NO SE HAGA UN COBRO DUPLICADO».
 *
 * El bug (F6): el botón era un `next/link` al MISMO `checkoutUrl` (con prefetch), `/failed` y `/pending` no le
 * preguntaban nada a Mercado Pago y el replay del wizard devolvía el mismo initPoint. Si el pago se había aprobado
 * pero el webhook todavía no llegaba (o se perdió), la reserva seguía PENDING con el cobro ACTIVE, la pantalla ofrecía
 * reintentar y el paciente pagaba DOS veces.
 *
 * Ahora el reintento pasa siempre por el server (`app/(booking)/booking/[id]/pagar/route.ts` y el replay del wizard):
 *   1. Tope de llamadas a MP por IP y por reserva (`mpCallBudget(…, "pay")`): es una superficie anónima que gasta la
 *      cuota de la API del vendedor.
 *   2. `publicPayRetryStep` ≠ `retry` (confirmada, pagada, pago en revisión, pasarela vencida, ya anulada por un
 *      bloqueo…) ⇒ la pantalla de estado que corresponde, sin tocar MP.
 *   3. ¿Un bloqueo tapa el horario? (`slotBlockedInTx`, D-CF5-9) ⇒ se anula la reserva con su cobro (`slot_blocked`),
 *      se vence la preferencia después del COMMIT y va a `/failed` («El profesional bloqueó ese horario»).
 *   4. Se VENCE la preferencia en MP: mientras se busca, nadie puede empezar a pagarla.
 *   5. Se BUSCAN los pagos del cobro (`oc:<id>`). Cada uno vivo (approved, authorized, in_process, pending,
 *      in_mediation) se consume por el MISMO camino que el webhook (`consumeConnectWebhook`, idempotente; dos aprobados
 *      = duplicado con reintegro automático, D-CF5-8) y NO se reabre: el paciente va a ver el estado real.
 *   6. Ninguno vivo ⇒ se REABRE la preferencia hasta el fin de la pasarela (alta + 15 min) y va al checkout.
 * Fail closed (D-CF5-12): si la búsqueda no responde (red, 5xx, token revocado, sin tope), NO se reabre ⇒
 * `/failed?verify=1` («No pudimos verificar tu pago…»). Mejor un «probá en unos segundos» que un segundo cobro.
 *
 * Lo que queda (riesgos 3 y 11 del diseño): la búsqueda de MP puede atrasarse unos segundos respecto de un pago recién
 * aprobado, y dos pestañas en `/pagar` pueden intercalar vencer y reabrir mientras una paga. En los dos casos el
 * respaldo es el reintegro automático del duplicado (D-CF5-8, consumidor de MPW) y S15 del diagnóstico.
 *
 * Nunca tira: ante cualquier error inesperado responde `/failed?verify=1` (no reabre).
 */

const BookingIdSchema = z.string().regex(/^[a-z0-9]{20,40}$/);

/** Estados de MP con un pago que existe y puede terminar acreditado: con uno de estos NO se abre otro checkout. */
const LIVE_MP_STATUSES = new Set(["approved", "authorized", "in_process", "pending", "in_mediation"]);

export type PublicPayRetryResult =
  | { kind: "checkout"; url: string }
  /**
   * `reason` (aditivo al contrato de §3.2, para el replay del wizard): `blocked` = el horario lo bloqueó el profesional
   * (el wizard responde `SLOT_BLOCKED_ERROR` en vez de mandarlo a una pantalla); el resto solo explica el `path`.
   */
  | { kind: "status"; path: string; reason: "not-retry" | "blocked" | "found" | "verify" | "unavailable" };

const pathOf = (bookingId: string, page: "ok" | "failed" | "pending", verify = false) =>
  `/booking/${encodeURIComponent(bookingId)}/${page}${verify ? "?verify=1" : ""}`;

export async function startPublicPayRetry(bookingId: string, now: Date = new Date()): Promise<PublicPayRetryResult> {
  if (!BookingIdSchema.safeParse(bookingId).success) return { kind: "status", path: "/", reason: "not-retry" };
  const verify = (why: string): PublicPayRetryResult => {
    logger.warn("booking.public.pay_retry_unverified", { bookingId, why });
    return { kind: "status", path: pathOf(bookingId, "failed", true), reason: "verify" };
  };
  try {
    // 1. Tope ANTES de leer nada: cada `/pagar` puede costar 3 llamadas a MP con el token del vendedor.
    if (!(await mpCallBudget(bookingId, "pay"))) return verify("budget");

    const b = await prisma.booking.findUnique({
      where: { id: bookingId },
      select: {
        tenantId: true,
        status: true,
        createdAt: true,
        patientId: true,
        idempotencyKey: true,
        practitionerId: true,
        locationId: true,
        scheduledFor: true,
        durationMin: true,
        roomId: true,
        onlineCharges: {
          where: { origin: "TURNERO" },
          take: 1,
          select: {
            id: true,
            status: true,
            cancelReason: true,
            preferenceId: true,
            checkoutUrl: true,
            mpAccount: { select: { id: true, tenantId: true, kind: true, status: true, mpUserId: true, webhookRef: true } },
          },
        },
      },
    });
    if (!b || !isPublicReservation(b)) return { kind: "status", path: pathOf(bookingId, "ok"), reason: "not-retry" };
    const c = b.onlineCharges[0] ?? null;

    // 2. Solo una reserva PENDING con su cobro ACTIVE y la pasarela abierta se reintenta.
    const step = publicPayRetryStep({
      bookingStatus: b.status,
      createdAt: b.createdAt,
      charge: c && { status: c.status as ChargeStatus, cancelReason: c.cancelReason },
      now,
    });
    if (step.kind !== "retry" || !c) {
      const page = step.kind === "wait" ? "pending" : step.kind === "none" ? "ok" : "failed";
      return { kind: "status", path: pathOf(bookingId, page), reason: step.kind === "blocked" ? "blocked" : "not-retry" };
    }
    // Defensa en profundidad: el cobro tiene que ser de una cuenta del MISMO consultorio (como `confirmReturnedPayment`).
    if (c.mpAccount.tenantId !== b.tenantId) return verify("account_tenant");
    const tenantId = b.tenantId;
    const end = new Date(b.scheduledFor.getTime() + b.durationMin * 60_000);

    // 3. ¿Un bloqueo tapa el horario? Primero una lectura sin locks (lo normal es que no): solo si lo tapa se abre la tx
    // que la anula, con el turno lockeado y el veredicto repetido adentro (orden §4: Booking → OnlineCharge; sin locks
    // de cupo porque anular libera cupo, no lo toma).
    const pre = await slotBlockedInTx(prisma, {
      tenantId,
      practitionerId: b.practitionerId,
      locationId: b.locationId,
      start: b.scheduledFor,
      end,
    });
    if (pre.blocked) {
      const out = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Booking" WHERE "id" = ${bookingId} AND "tenantId" = ${tenantId} FOR UPDATE`;
        const cur = await tx.booking.findFirst({
          where: { id: bookingId, tenantId },
          select: { status: true, practitionerId: true, locationId: true, scheduledFor: true, durationMin: true },
        });
        if (!cur || cur.status !== "PENDING") return null;
        const v = await slotBlockedInTx(tx, {
          tenantId,
          practitionerId: cur.practitionerId,
          locationId: cur.locationId,
          start: cur.scheduledFor,
          end: new Date(cur.scheduledFor.getTime() + cur.durationMin * 60_000),
        });
        if (!v.blocked) return null;
        return cancelBookingsInTx(tx, {
          tenantId,
          bookingIds: [bookingId],
          reason: "slot_blocked",
          actorId: null,
          cancelSource: closeSourceFor("public-retry-blocked"),
          auditAction: ONLINE_PAYMENTS_AUDIT.bookingCancelSlotBlocked,
          liveCharges: { cancelReason: "slot_blocked" },
        });
      });
      if (out && out.cancelled.length > 0) {
        // Después del COMMIT: la preferencia ya no se puede pagar, y la agenda se entera de que el hueco se liberó.
        await expirePreferencesBestEffort(tenantId, out.cancelledChargeIds, { source: "request" });
        await afterBookingsCommitted(
          tenantId,
          out.cancelled.map((x) => ({
            bookingId: x.id,
            practitionerId: x.practitionerId,
            scheduledFor: x.scheduledFor,
            roomId: x.roomId,
            kind: "booking" as const,
          }))
        );
        logger.info("booking.public.pay_retry", { bookingId, outcome: "slot_blocked" });
        return { kind: "status", path: pathOf(bookingId, "failed"), reason: "blocked" };
      }
      // Otro lo resolvió en el medio (webhook, recepción, el bloqueo se borró): que la pantalla muestre el estado real.
      return { kind: "status", path: pathOf(bookingId, "pending"), reason: "not-retry" };
    }

    const account: MpAccountRef = c.mpAccount;
    // 4. Vencer ANTES de buscar: mientras se busca nadie puede empezar a pagar esta preferencia. Si falla se sigue: la
    // búsqueda decide (si MP no responde, tampoco va a responder la búsqueda y no se reabre).
    if (c.preferenceId) {
      const exp = await mpExpirePreference(account, c.preferenceId, { source: "request" });
      if (!exp.ok) logger.warn("booking.public.pay_retry_expire_failed", { bookingId, error: exp.error });
    }

    // 5. Buscar. Fail closed: sin respuesta de MP no se reabre (D-CF5-12).
    const found = await mpSearchPaymentsByReference(account, `oc:${c.id}`, { source: "request" });
    if (!found.ok) return verify(`search_${found.error}`);
    const live = found.payments.filter((p) => LIVE_MP_STATUSES.has(String(p.status ?? "").toLowerCase()));
    if (live.length > 0) {
      // TODOS, no solo el primero: si ya hubo dos aprobados (el duplicado que esto quiere evitar), el consumidor los
      // ve como tales y reintegra el segundo solo (D-CF5-8). El consumidor re-consulta cada pago con el token del
      // vendedor y valida vendedor, modo, moneda, referencia y monto: lo de la búsqueda no decide nada por sí solo.
      for (const p of live) {
        const pid = String(p.id ?? "");
        if (!/^[0-9]{1,20}$/.test(pid)) continue;
        await consumeConnectWebhook({ acct: account.webhookRef, paymentId: pid, source: "request" });
      }
      const after = await prisma.onlineCharge.findFirst({ where: { id: c.id, tenantId }, select: { status: true } });
      logger.info("booking.public.pay_retry", { bookingId, outcome: "found", count: live.length, charge: after?.status ?? null });
      if (after?.status === "PAID") return { kind: "status", path: pathOf(bookingId, "ok"), reason: "found" };
      if (after?.status === "AUTHORIZED") return { kind: "status", path: pathOf(bookingId, "pending"), reason: "found" };
      // Hay un pago vivo en MP que el consumidor no pudo aplicar todavía (MP no respondió el GET, monto raro…): NO se
      // reabre. El webhook (o el próximo intento) lo resuelve.
      return verify("found_unapplied");
    }

    // Lo que pasó mientras tanto en la base (el webhook llegó durante la búsqueda): solo un cobro que sigue ACTIVE se
    // reabre.
    const cur = await prisma.onlineCharge.findFirst({
      where: { id: c.id, tenantId },
      select: { status: true, preferenceId: true, checkoutUrl: true },
    });
    if (!cur || cur.status !== "ACTIVE") {
      return { kind: "status", path: pathOf(bookingId, cur?.status === "PAID" ? "ok" : "pending"), reason: "not-retry" };
    }

    // 6. Ninguno vivo: se reabre hasta el fin de la pasarela (el mismo vencimiento del cobro, C-TP8) y al checkout.
    if (cur.preferenceId && cur.checkoutUrl) {
      const until = turneroChargeExpiresAt({ required: true, createdAt: b.createdAt, scheduledFor: b.scheduledFor });
      const re = await mpReopenPreference(account, cur.preferenceId, until, { source: "request" });
      if (!re.ok) {
        logger.warn("booking.public.pay_retry_reopen_failed", { bookingId, error: re.error });
        return { kind: "status", path: pathOf(bookingId, "failed"), reason: "unavailable" };
      }
      // CF5 RACE ([CF5-RACE6], H-RACE-1): el webhook del primer pago pudo aplicarse ENTRE la relectura de arriba y la
      // reapertura (la búsqueda de MP se atrasa, riesgo 3): el cobro ya está PAID y acabamos de reabrir su preferencia.
      // Se relee DESPUÉS de reabrir: si ya no está ACTIVE, se vuelve a vencer y va al estado real. Si el webhook
      // commitea después de esta relectura, su propio vencimiento post-commit llega después de la reapertura: en los
      // dos órdenes la preferencia termina vencida. +1 sentencia solo en esta rama; +1 llamada a MP solo si perdió.
      const afterReopen = await prisma.onlineCharge.findFirst({ where: { id: c.id, tenantId }, select: { status: true } });
      if (afterReopen?.status !== "ACTIVE") {
        const exp = await mpExpirePreference(account, cur.preferenceId, { source: "request" });
        if (!exp.ok) logger.warn("booking.public.pay_retry_expire_failed", { bookingId, error: exp.error });
        logger.info("booking.public.pay_retry", { bookingId, outcome: "reopen_lost", charge: afterReopen?.status ?? null });
        return { kind: "status", path: pathOf(bookingId, afterReopen?.status === "PAID" ? "ok" : "pending"), reason: "found" };
      }
      logger.info("booking.public.pay_retry", { bookingId, outcome: "reopened" });
      return { kind: "checkout", url: cur.checkoutUrl };
    }
    // Sin preferencia (MP estaba caído al reservar, TP-D29): se pide una para EL MISMO cobro (single-flight + CAS en
    // `openTurneroPreference`; nace con el vencimiento del cobro).
    const pref = await openTurneroPreference({ tenantId, chargeId: c.id, mode: "REQUIRED" });
    if (!pref.ok) return { kind: "status", path: pathOf(bookingId, "failed"), reason: "unavailable" };
    logger.info("booking.public.pay_retry", { bookingId, outcome: "opened" });
    return { kind: "checkout", url: pref.initPoint };
  } catch (e) {
    logger.error("booking.public.pay_retry_failed", { bookingId, err: e instanceof Error ? e.name : "unknown" });
    return { kind: "status", path: pathOf(bookingId, "failed", true), reason: "verify" };
  }
}
