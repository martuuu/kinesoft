import "server-only";
import { Prisma } from "@prisma/client";
import type { DbClient } from "@/lib/rls";
import type { ChargeCancelReason } from "@/lib/online-payments-types";
import { SYSTEM_CANCEL_SOURCES, type SystemCancelSource } from "@/lib/booking-close-logic";

/**
 * Cancelación en LOTE dentro de una transacción ajena (B4.1, para el candado
 * de día de B4.4: `applyDayLock` recalcula los afectados y los cancela en la
 * MISMA tx que crea el bloqueo, así no se cuela un alta entre el preview y el
 * candado).
 *
 * No es una action (server-only, sin `getActor`): la autorización
 * (`agenda.manageBlocks` / `manageOwnBlocks`) y la revalidación de caches son
 * del caller. Tampoco mira el acceso por paciente: cancelar por candado es
 * administrativo, como la recepción.
 *
 * Reglas:
 *   - solo cancela turnos ACTIVOS (PENDING / CONFIRMED) del tenant; los demás
 *     se reportan (`not-active`: ya cancelado, atendido, ausente) y los ids que
 *     no son del tenant como `not-found` (las FK saltean RLS y en prod la
 *     conexión tiene BYPASSRLS: el `tenantId` a mano es la barrera);
 *   - H1 (AUDIT): un turno con COBRO REGISTRADO no se cancela en lote y se
 *     reporta (`has-payment`): copago cobrado a mano (`paymentStatus`
 *     PAID/AUTHORIZED/REFUNDED), pago de la obra social confirmado
 *     (`insurerPaidAt`), un Payment de MP AUTHORIZED/PAID/REFUNDED o (T5,
 *     TP-2g) una seña online cobrada (`onlineDepositCents > 0`) — el mismo
 *     criterio que `bookingHasMoney`/`bookingHasPaymentWhere`. Esos se resuelven
 *     a mano (reprogramar o reintegrar desde Mercado Pago) desde el drawer;
 *   - las filas se lockean (`FOR UPDATE`) ANTES de leer su estado de cobro: un
 *     webhook de MP que marca el pago en paralelo espera a este COMMIT, y el
 *     UPDATE repite las condiciones (cinturón y tiradores);
 *   - `updatedAt` se mueve (Prisma `@updatedAt`): una vista vieja del drawer
 *     queda stale para el lock optimista;
 *   - un AuditEvent `booking.cancel.bulk` por turno, con el motivo, escrito
 *     con el MISMO tx: si el caller revierte, no queda ni la cancelación ni el
 *     rastro (`audit()` usa otra conexión y sobreviviría al rollback).
 *     `Booking` no tiene columna de motivo: el motivo vive en el audit.
 *
 * Lock order: el caller ya tomó lo suyo (p. ej. el lock de sedes); esto solo
 * agrega locks de fila sobre Booking, en orden de id (sin ciclos entre dos
 * lotes que se pisen) y, con `liveCharges`, DESPUÉS el UPDATE de OnlineCharge
 * (orden C2 (1e): Booking → OnlineCharge, el mismo del webhook de MP).
 *
 * CF5 (HOLD, D-CF5-9 / D-CF5-16) — `liveCharges`: además anula, en UNA
 * sentencia (`UPDATE … RETURNING`), los cobros ACTIVE (TURNERO y LINK) de los
 * turnos que efectivamente se cancelaron, y devuelve sus ids para que el caller
 * venza las preferencias después del COMMIT. Motivo (F7): un bloqueo cancelaba
 * la reserva del turnero y dejaba su cobro vivo, así que el paciente podía
 * pagar un turno ya cancelado. Un cobro AUTHORIZED (pago en curso) NO se toca:
 * el guard de M18 no permite AUTHORIZED→CANCELLED y su turno ya se saltea como
 * `has-payment`. Sin el flag (Planes) todo queda como antes, salida incluida:
 * Planes sigue dependiendo del cron, que además vence la preferencia.
 *
 * BC3 (M33, ADR-048, AUS-CXL) — `cancelSource` OBLIGATORIO: la fuente del rastro de cierre (`Booking_close_stamp`) va en
 * el MISMO UPDATE que el estado, con `cancelledByUserId` = `actorId`. La hora la pone la base (nunca `cancelledAt`). Solo
 * fuentes del SISTEMA (`SYSTEM_CANCEL_SOURCES`: BLOCK / PLAN / ARCHIVE / HOLD_LAPSED): un lote nunca genera cargo
 * (C-AUS3) y una fuente que podría llevarlo (STAFF / PATIENT_*) tira ANTES de escribir. Cada llamador la saca de
 * `closeSourceFor("<camino>")` (`lib/booking-close-logic.ts`); la huella `[AUS-CXL1]` fija las 8 llamadas.
 */
export type CancelSkipReason = "not-found" | "not-active" | "has-payment";

export type CancelBookingsResult = {
  /**
   * `roomId` (SV06b, aditivo): sala del turno al cancelar. El candado arma con
   * esto los `BookingChangeRef` del publish realtime: sin la sala, la vista
   * «Por sala» y la Sala de Espera no se enteraban de que el turno se fue.
   */
  cancelled: {
    id: string;
    patientId: string | null;
    practitionerId: string;
    scheduledFor: Date;
    roomId: string | null;
  }[];
  skipped: { id: string; reason: CancelSkipReason }[];
};

const ACTIVE = new Set(["PENDING", "CONFIRMED"]);
const MONEY = ["PAID", "AUTHORIZED", "REFUNDED"] as const;
const MONEY_SET = new Set<string>(MONEY);

/** Motivos con los que un lote anula los cobros vivos de sus turnos (`OnlineCharge_cancel_check` de M26). */
export type LiveChargesCancelReason = Extract<ChargeCancelReason, "slot_blocked" | "booking_cancelled">;

type CancelBookingsInput = {
  tenantId: string;
  bookingIds: readonly string[];
  reason: string;
  /** `UserProfile.id` de quien dispara el lote (audit + `Booking.cancelledByUserId`); null = el sistema sin actor. */
  actorId: string | null;
  /**
   * BC3 (AUS-CXL): fuente del rastro de cierre, `closeSourceFor("<camino>")`. Obligatoria. AUS-CXL-H2: el tipo es
   * `SystemCancelSource` (`closeSourceFor` es genérica): STAFF / PATIENT_* / UNKNOWN no compilan; el throw del cuerpo
   * queda como cinturón para un caller sin tipos o con un cast.
   */
  cancelSource: SystemCancelSource;
  /** Acción del audit; default `booking.cancel.bulk`. */
  auditAction?: string;
  /** CF5 (D-CF5-16): anular también los cobros ACTIVE de los turnos cancelados (ver cabecera). */
  liveCharges?: { cancelReason: LiveChargesCancelReason };
};

export type CancelBookingsWithChargesResult = CancelBookingsResult & { cancelledChargeIds: string[] };

// Sobrecargas: sin `liveCharges` la salida es EXACTAMENTE la de antes (hay tests y callers de Planes que la comparan
// con `toEqual`); con el flag suma `cancelledChargeIds`.
export async function cancelBookingsInTx(
  tx: DbClient,
  o: CancelBookingsInput & { liveCharges: { cancelReason: LiveChargesCancelReason } }
): Promise<CancelBookingsWithChargesResult>;
export async function cancelBookingsInTx(tx: DbClient, o: CancelBookingsInput): Promise<CancelBookingsResult>;
export async function cancelBookingsInTx(
  tx: DbClient,
  o: CancelBookingsInput
): Promise<CancelBookingsResult | CancelBookingsWithChargesResult> {
  const withCharges = <R extends CancelBookingsResult>(r: R, chargeIds: string[] = []) =>
    o.liveCharges ? { ...r, cancelledChargeIds: chargeIds } : r;
  // Cinturón del tipo: un caller sin tipos (o un cast) no cuela una fuente con cargo ni el `UNKNOWN` de la base.
  if (!(SYSTEM_CANCEL_SOURCES as readonly string[]).includes(o.cancelSource)) {
    throw new Error(`cancelBookingsInTx: fuente de cierre inválida para un lote (${String(o.cancelSource)})`);
  }
  const ids = [...new Set(o.bookingIds)].sort();
  if (ids.length === 0) return withCharges({ cancelled: [], skipped: [] });

  await tx.$queryRaw`
    SELECT id FROM "Booking"
    WHERE id IN (${Prisma.join(ids)}) AND "tenantId" = ${o.tenantId}
    ORDER BY id
    FOR UPDATE`;
  const rows = await tx.booking.findMany({
    where: { id: { in: ids }, tenantId: o.tenantId },
    select: {
      id: true,
      status: true,
      paymentStatus: true,
      insurerPaidAt: true,
      patientId: true,
      practitionerId: true,
      scheduledFor: true,
      roomId: true,
      onlineDepositCents: true,
      payment: { select: { status: true } },
    },
  });
  const byId = new Map(rows.map((r) => [r.id, r]));

  const skipped: CancelBookingsResult["skipped"] = [];
  const toCancel: typeof rows = [];
  for (const id of ids) {
    const r = byId.get(id);
    if (!r) skipped.push({ id, reason: "not-found" });
    else if (!ACTIVE.has(r.status)) skipped.push({ id, reason: "not-active" });
    else if (
      MONEY_SET.has(r.paymentStatus) ||
      r.insurerPaidAt != null ||
      (r.payment != null && MONEY_SET.has(r.payment.status)) ||
      r.onlineDepositCents > 0
    ) {
      skipped.push({ id, reason: "has-payment" });
    } else toCancel.push(r);
  }
  if (toCancel.length === 0) return withCharges({ cancelled: [], skipped });

  const res = await tx.booking.updateMany({
    where: {
      id: { in: toCancel.map((r) => r.id) },
      tenantId: o.tenantId,
      status: { in: ["PENDING", "CONFIRMED"] },
      paymentStatus: { notIn: [...MONEY] },
      insurerPaidAt: null,
      // La seña la escribe el trigger de M18 con el turno lockeado: con el FOR UPDATE de arriba no cambia, pero el
      // UPDATE repite la condición como las demás (cinturón y tiradores).
      onlineDepositCents: 0,
    },
    // Rastro de cierre (M33): fuente y quién en el MISMO UPDATE que el estado; la hora la pone `Booking_close_stamp`.
    data: { status: "CANCELLED", cancelSource: o.cancelSource, cancelledByUserId: o.actorId },
  });
  // Con las filas lockeadas no puede cambiar nada entre la lectura y el
  // UPDATE; si igual difiere, que el caller revierta todo antes que dejar un
  // lote a medias sin reportar.
  if (res.count !== toCancel.length) {
    throw new Error(`cancelBookingsInTx: se esperaban ${toCancel.length} filas y se cancelaron ${res.count}`);
  }
  await tx.auditEvent.createMany({
    data: toCancel.map((r) => ({
      tenantId: o.tenantId,
      actorId: o.actorId ?? undefined,
      action: o.auditAction ?? "booking.cancel.bulk",
      entity: "Booking",
      entityId: r.id,
      payload: { reason: o.reason, previousStatus: r.status },
    })),
  });
  let cancelledChargeIds: string[] = [];
  if (o.liveCharges) {
    // UNA sentencia para todo el lote (no una por turno: un candado de rango puede cancelar decenas). Solo ACTIVE:
    // AUTHORIZED→CANCELLED lo rechaza el guard de M18 y un PAID/EXPIRED ya no se paga por esta preferencia. Reloj
    // y forma de `cancelLiveLinksForBookingInTx` (lib/payment-links-internal.ts): columnas TIMESTAMP(3) en UTC.
    const nowIso = new Date().toISOString();
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE "OnlineCharge"
         SET "status" = 'CANCELLED',
             "cancelledAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC'),
             "cancelledByUserId" = ${o.actorId},
             "cancelReason" = ${o.liveCharges.cancelReason},
             "updatedAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC')
       WHERE "tenantId" = ${o.tenantId}
         AND "bookingId" IN (${Prisma.join(toCancel.map((r) => r.id))})
         AND "origin" IN ('TURNERO', 'LINK')
         AND "status" = 'ACTIVE'
      RETURNING "id"`;
    cancelledChargeIds = rows.map((r) => r.id).sort();
  }
  return withCharges(
    {
      cancelled: toCancel.map((r) => ({
        id: r.id,
        patientId: r.patientId,
        practitionerId: r.practitionerId,
        scheduledFor: r.scheduledFor,
        roomId: r.roomId,
      })),
      skipped,
    },
    cancelledChargeIds
  );
}
