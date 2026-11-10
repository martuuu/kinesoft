import "server-only";
import { headers } from "next/headers";
import { z } from "zod";
// Turnero público: sin Actor → canal de servicio (BYPASSRLS), `tenantId` A MANO en cada where. Ver lib/db.ts#prismaService.
import { prismaService as prisma } from "@/lib/db";
import { clientIp } from "@/lib/client-ip";
import { logger } from "@/lib/logger";
import { rateLimit } from "@/lib/rate-limit";
import { isPublicReservation } from "@/lib/booking-capacity";
import { consumeConnectWebhook } from "@/lib/mp-connect/consume";
import { publicPayRetryStep, publicPayRetryUrl } from "@/lib/public-booking-payment";
import { slotBlockedInTx } from "@/lib/slot-holds-internal";
import type { ChargeStatus } from "@/lib/online-charge-logic";
import type { PublicPayRetryView } from "@/lib/public-booking-types";

/**
 * CF4 (E2, decisión 16 de Martin; sesión TPX): lo que hacen las páginas de regreso de Mercado Pago
 * (`app/(booking)/booking/[id]/{ok,failed,pending}`) con una reserva de cobro OBLIGATORIO, además de mostrar el estado.
 *
 *   - `confirmReturnedPayment` (`/ok`): MP vuelve a `/ok?payment_id=…` antes (o en vez) de que llegue el webhook. El
 *     server NO decide nada con la URL: con ese id consulta el pago a MP con el token de la cuenta del cobro y confirma
 *     por el MISMO camino que el webhook (`consumeConnectWebhook`, que re-consulta el pago, valida vendedor / modo /
 *     moneda / `oc:<id>` / monto, aplica la ventana de 15 min y el horario libre con los locks de agenda, y es
 *     idempotente). Un `payment_id` inventado no hace nada: MP responde 404 para ese token, o el pago es de otro cobro y
 *     se imputa donde corresponde, igual que si hubiera llegado su webhook. `status=approved` de la URL ni se lee.
 *   - `loadPublicPayRetry` (`/failed`, `/pending`, también `/ok` si el pago no se aprobó): «Intentar de nuevo» reabre
 *     el pago de la MISMA reserva mientras quede pasarela (`publicPayRetryStep`); si no, «Elegir otro horario».
 *     CF5 (F6, D-CF5-12): el botón ya no lleva al `checkoutUrl` sino a `/booking/<id>/pagar` (POST), que antes de
 *     reabrir le pregunta a Mercado Pago si ya hay un pago (`lib/public-booking-retry-internal.ts`). Esta lectura no
 *     llama a MP nunca: la preferencia (y su creación si MP estaba caído al reservar) la resuelve `/pagar`.
 *
 * Nunca tiran: la página tiene que mostrarse aunque MP o la base fallen (el poller y el webhook siguen).
 */

const BookingIdSchema = z.string().regex(/^[a-z0-9]{20,40}$/);
/** Ids de pago de MP: numéricos (como el CHECK de `OnlineCharge.mpPaymentId`). */
const PaymentIdSchema = z.string().regex(/^[0-9]{1,20}$/);

/** Lo que `?payment_id=` (o `collection_id`, el nombre viejo de MP) trae en la URL de regreso. */
export function returnedPaymentId(searchParams: Record<string, string | string[] | undefined> | undefined): string | null {
  const raw = searchParams?.payment_id ?? searchParams?.collection_id;
  const v = Array.isArray(raw) ? raw[0] : raw;
  return v && PaymentIdSchema.safeParse(v).success ? v : null;
}

export type ConfirmReturnResult = "applied" | "replay" | "ignored" | "mismatch" | "skipped" | "retry" | "error";

/**
 * CF4 ZF1 (ZA-4/ZA-5): presupuesto de llamadas a MP que una página ANÓNIMA puede gastar con el token del vendedor.
 *   - por IP: 20/min (el de siempre; por instancia mientras Upstash esté diferido, hallazgo 1 de CF4);
 *   - por RESERVA: 5 cada 10 min. Con el tope solo por IP, cualquiera hacía su propia reserva REQUIRED y pegaba
 *     `/booking/<id>/ok?payment_id=<n>` con `n` distintos desde varias IPs: un GET a MP por carga, que gasta la cuota de
 *     la API de ESA cuenta (los webhooks reales reciben 429 → 503 → reintento). Un paciente real carga `/ok` una o dos
 *     veces; el poller de la página no pasa por acá.
 * Lo comparten el GET del pago (`confirmReturnedPayment`) y la creación de la preferencia (`loadPublicPayRetry`).
 */
const RETURN_IP_LIMIT = { limit: 20, windowMs: 60_000 };
const RETURN_BOOKING_LIMIT = { limit: 5, windowMs: 10 * 60_000 };

/**
 * CF5 (PUB): `scope` separa el tope por reserva de `/pagar` (`"pay"`) del de las páginas de regreso (`"return"`). Con
 * una sola cuenta, un ciclo normal (regreso a `/failed?payment_id=…` + «Intentar de nuevo») gastaba 2 de las 5 cargas y
 * el tercer intento dentro de la pasarela de 15 min ya no podía ni verificar el pago. Cada `/pagar` cuesta hasta 3
 * llamadas (vencer, buscar, reabrir): 5 por reserva cada 10 min = ≤ 15 llamadas, y el tope por IP es el mismo para las
 * dos (20/min).
 */
export async function mpCallBudget(bookingId: string, scope: "return" | "pay" = "return"): Promise<boolean> {
  const ip = await rateLimit(`pub:return:${clientIp(headers())}`, RETURN_IP_LIMIT);
  if (!ip.ok) return false;
  const booking = await rateLimit(`pub:${scope}:b:${bookingId}`, RETURN_BOOKING_LIMIT);
  return booking.ok;
}

export async function confirmReturnedPayment(bookingId: string, paymentId: string | null): Promise<ConfirmReturnResult> {
  if (!paymentId || !BookingIdSchema.safeParse(bookingId).success) return "skipped";
  try {
    const b = await prisma.booking.findUnique({
      where: { id: bookingId },
      select: {
        tenantId: true,
        patientId: true,
        idempotencyKey: true,
        onlineCharges: {
          where: { origin: "TURNERO" },
          take: 1,
          select: { status: true, mpAccount: { select: { webhookRef: true, tenantId: true } } },
        },
      },
    });
    const c = b?.onlineCharges[0];
    if (!b || !isPublicReservation(b) || !c || c.mpAccount.tenantId !== b.tenantId) return "skipped";
    // CF4 ZF1 (ZA-4): solo un cobro que todavía espera el pago (ACTIVE) o lo tiene en revisión (AUTHORIZED) justifica
    // consultar a MP. PAID/REFUNDED = ya resuelto (el webhook llegó antes); EXPIRED/CANCELLED = la pasarela cerró: un
    // pago tardío lo resuelve el webhook (fuera de término, D-CF4-8), no esta página. Antes EXPIRED/CANCELLED seguían
    // consultando con cualquier `payment_id`.
    if (c.status !== "ACTIVE" && c.status !== "AUTHORIZED") return "skipped";
    // Cada regreso cuesta un GET a MP con el token del vendedor: tope por IP y por reserva (`mpCallBudget`), aparte del
    // poller del estado. Después de los cortes de arriba, así una carga que no iba a consultar no gasta presupuesto.
    if (!(await mpCallBudget(bookingId))) return "skipped";
    // CF5 (H-MPX-2): `request`, no `webhook`: una marca de REAUTH desde acá la audita como pedido del paciente.
    const r = await consumeConnectWebhook({ acct: c.mpAccount.webhookRef, paymentId, source: "request" });
    return r.status === 503 ? "retry" : r.result;
  } catch (e) {
    logger.error("booking.public.return_confirm_failed", { bookingId, err: e instanceof Error ? e.name : "unknown" });
    return "error";
  }
}


export async function loadPublicPayRetry(bookingId: string, now: Date = new Date()): Promise<PublicPayRetryView> {
  if (!BookingIdSchema.safeParse(bookingId).success) return null;
  try {
    const b = await prisma.booking.findUnique({
      where: { id: bookingId },
      select: {
        tenantId: true,
        status: true,
        createdAt: true,
        patientId: true,
        idempotencyKey: true,
        // CF5 (D-CF5-9): el horario de la reserva para ver si un bloqueo la tapa (columnas de la MISMA lectura).
        practitionerId: true,
        locationId: true,
        scheduledFor: true,
        durationMin: true,
        tenant: { select: { slug: true } },
        onlineCharges: {
          where: { origin: "TURNERO" },
          take: 1,
          select: { id: true, status: true, cancelReason: true },
        },
      },
    });
    if (!b || !isPublicReservation(b)) return null;
    const c = b.onlineCharges[0] ?? null;
    // CF5 (D-CF5-9): una reserva todavía PENDING con su cobro vivo puede haber quedado bajo un bloqueo que no la anuló
    // (creado antes de CF5, o por un camino que no mira reservas). Ofrecerle «Intentar de nuevo» sería mandarla a pagar
    // un horario que el profesional sacó: se le dice «bloqueó ese horario» (+2 sentencias, solo en ese caso; `/pagar` la
    // anula si el paciente igual insiste). Sin los locks de cupo: es una lectura para mostrar, no decide nada.
    const blocked =
      !!c &&
      b.status === "PENDING" &&
      c.status === "ACTIVE" &&
      (
        await slotBlockedInTx(prisma, {
          tenantId: b.tenantId,
          practitionerId: b.practitionerId,
          locationId: b.locationId,
          start: b.scheduledFor,
          end: new Date(b.scheduledFor.getTime() + b.durationMin * 60_000),
        })
      ).blocked;
    const step = publicPayRetryStep({
      bookingStatus: b.status,
      createdAt: b.createdAt,
      charge: c && { status: c.status as ChargeStatus, cancelReason: c.cancelReason },
      blocked,
      now,
    });
    const bookAgainUrl = `/c/${b.tenant.slug}/booking`;
    if (step.kind === "blocked") return { kind: "blocked", bookAgainUrl };
    if (step.kind === "expired") return { kind: "expired", bookAgainUrl };
    if (step.kind !== "retry" || !c) return null;
    // CF5 (F6, D-CF5-12): el botón va a `/pagar`, que vence la preferencia, busca un pago aprobado sin avisar y solo si
    // no hay ninguno la reabre (o la crea, si MP estaba caído al reservar: TP-D29). Antes acá se devolvía el
    // `checkoutUrl` tal cual (o se creaba la preferencia en cada carga anónima, ZA-5): el paciente podía pagar dos veces.
    return { kind: "retry", remainingMs: step.remainingMs, url: publicPayRetryUrl(bookingId) };
  } catch (e) {
    logger.error("booking.public.retry_load_failed", { bookingId, err: e instanceof Error ? e.name : "unknown" });
    return null;
  }
}
