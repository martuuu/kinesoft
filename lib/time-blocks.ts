"use server";

/**
 * Bloqueos de horario (B2.4b CFG-api-2, B-pre): franjas en las que un
 * profesional (o "todos") no atiende. El motor (`lib/availability/ranges.ts`)
 * los RESTA de las franjas; el turnero y Planes los tratan como bloqueo duro y
 * el staff puede confirmar encima como sobreturno (decisión 1, `allowBlocked`).
 *
 * Crear, listar y borrar (soft, `deletedAt`): `createTimeBlock` no cancela
 * turnos de la agenda, devuelve los activos que quedaron debajo para que la
 * UI decida. El candado de día (B4.4: `previewDayLock` / `applyDayLock` /
 * `removeDayLock`, al final del archivo) cancela por decisión del staff, con
 * preview recalculado y cancelación en la MISMA tx que crea el bloqueo.
 *
 * Excepción (CF5, D-CF5-9, decisión de Martin del 10-nov «avisar y anular»):
 * las reservas online que se están PAGANDO debajo del bloqueo (`paymentHoldKind`)
 * se anulan siempre, en la misma tx, con su cobro (`slot_blocked`) — en los dos
 * flujos y aunque el candado elija «Mantener». Antes (F7) quedaban vivas, seguían
 * reteniendo el cupo y el webhook de MP las confirmaba DENTRO del bloqueo.
 * `createTimeBlock` avisa antes (`cancelPaymentHolds: false` → `needsHoldConfirm`
 * sin escribir). Una con el pago en curso (AUTHORIZED) no se puede anular (guard
 * de M18): queda, se avisa y se vence su preferencia después del COMMIT. Un
 * bloqueo de SALA no mira reservas (no le saca el horario a nadie).
 *
 * Authz (`lib/capabilities.ts#canManageBlocksFor`):
 *   - PRACTITIONER (`agenda.manageOwnBlocks`): solo su propia agenda;
 *   - "todos" (fila con practitionerId null, decisión 8) o agendas ajenas:
 *     `agenda.manageBlocks` (OWNER/ADMIN/ASSISTANT);
 *   - listar: `agenda.viewAll`.
 * Las capabilities fallan cerrado con `ForbiddenError` (como `requireCapability`).
 *
 * Aislamiento: `where: { tenantId }` a mano en todo (en prod la conexión tiene
 * BYPASSRLS) y profesional/sede de entrada validados contra el tenant en la tx
 * que escribe — las FK de TimeBlock saltean RLS.
 *
 * Sede (integrador B2, handoff de B2.4a): con `locationId`, lock COMPARTIDO de
 * sedes del tenant (`lib/location-lock.ts`) y DESPUÉS validar que la sede sea
 * del tenant y esté activa — así `archiveLocation` (exclusivo) no se intercala
 * y no nace un bloqueo colgado de una sede archivada.
 *
 * Bloqueo de SALA (SR-B, §17.5 "Bloquear sala"): `roomId` en `createTimeBlock`
 * y en el candado (preview / apply / desbloquear).
 *   - Una fila con `roomId`, `locationId` = sede de la sala y `practitionerId`
 *     null (CHECK `TimeBlock_room_scope_check` de M4). Bloquea SOLO la sala:
 *     para el alta cuenta como sala llena (aviso + forzar, SR1d/SR2a), nunca
 *     saca slots a un profesional (el loader, SR1a, lo excluye de "todos").
 *   - Authz: la regla del candado para "todos" (`canManageBlocksFor(…, null)`
 *     = `agenda.manageBlocks`: OWNER/ADMIN/Secretaria). El profesional no
 *     bloquea salas: una sala es de todo el equipo.
 *   - Locks (C2 1b, handoff de SR-C): la clave de sala de CADA día AR de la
 *     ventana (`lockCapacityAndRoomsMany(tx, [], roomKeysForWindow(…))`, una
 *     sentencia, deduplicada y ordenada) ANTES del compartido de sedes; recién
 *     después se valida la sala (activa, de la sede, del tenant) — el mismo
 *     orden que el alta con sala (paciente → cupo → sala → sedes → filas), y
 *     `archiveRoom` toma el exclusivo de sedes. Sin claves de cupo: un bloqueo
 *     de sala no cambia la disponibilidad de nadie, solo la ocupación de la
 *     sala, que el alta cuenta con la clave de sala tomada.
 *   - Afectados: los turnos activos de ESA sala (mismo `DayLockAffected`).
 *     Mantener o cancelar sigue la regla del candado; mantener NO les saca la
 *     sala.
 *   - Todo lo que interpreta `practitionerId: null` como "todos" (listar,
 *     desbloquear, el reuso del candado) suma `NOT_ROOM_BLOCK`.
 */
import { withReadOnlyResult } from "@/lib/read-only-result";
import { ReadOnlyModeError } from "@/lib/tenant-access";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import type { Prisma } from "@prisma/client";
import { runWithRls, type DbClient } from "@/lib/rls";
import { getActor, ForbiddenError, type Actor } from "@/lib/session";
import { assertModule, memberCapabilitiesForActor, requireCapability } from "@/lib/authz";
import { roomsEnabled } from "@/lib/tenant-modules";
import { canManageBlocksFor, type Capability } from "@/lib/capabilities";
import { isHoldingCapacity } from "@/lib/booking-capacity";
import { lockTenantLocationsShared } from "@/lib/location-lock";
import { lockCapacityAndRoomsMany, roomKeysForWindow } from "@/lib/booking-cap-lock";
import { holdChargeIdsInTx, lockCapacityScopeInTx } from "@/lib/slot-holds-internal";
import { paymentHoldKind } from "@/lib/slot-holds-logic";
import { expirePreferencesBestEffort } from "@/lib/mp-connect/account-client";
import { ONLINE_PAYMENTS_AUDIT } from "@/lib/online-payments-types";
import { HOLDS_COPY } from "@/lib/online-payments-copy";
import { BAD_ROOM_ERROR } from "@/lib/bookings-constants";
import { dayKeyOf, dayKeyRange } from "@/lib/availability/day";
import { cancelBookingsInTx, type CancelBookingsResult } from "@/lib/bookings-cancel-internal";
import { closeSourceFor } from "@/lib/booking-close-logic";
import {
  afterAvailabilityCommitted,
  afterBookingsCommitted,
  type BookingChangeRef,
} from "@/lib/booking-events-internal";
import { logger } from "@/lib/logger";
import type { ActionResult } from "@/lib/validation";
import { z } from "zod";
// BC4 (C-ARC1/C-ARC7): restaurar audita con el helper del núcleo, en la tx del write.
import { auditArchiveInTx } from "@/lib/archive-internal";
import {
  AFFECTED_LIST_LIMIT,
  DayLockApply,
  DayLockGroupSpansQuery,
  DayLockPreviewQuery,
  DayLockRemove,
  NOT_ROOM_BLOCK,
  TIME_BLOCK_MAX_DAYS,
  TimeBlockCreate,
  TimeBlockDelete,
  TimeBlockList,
  arDayStart,
  dayLockDayKeys,
  dayLockWindow,
  normalizeBlockWindow,
  type AffectedBooking,
  type ApplyDayLockResult,
  type CreateTimeBlockActionResult,
  type CreateTimeBlockHoldConfirm,
  type CreateTimeBlockResult,
  type DayLockAffected,
  type DayLockApplyData,
  type DayLockApplyInput,
  type DayLockGroupSpan,
  type DayLockGroupSpansInput,
  type DayLockPreview,
  type DayLockPreviewInput,
  type DayLockRemoveInput,
  type PaymentHoldsOutcome,
  type RemoveDayLockData,
  type TimeBlockCreateInput,
  type TimeBlockDeleteInput,
  type TimeBlockListInput,
  type TimeBlockRow,
} from "@/lib/time-blocks-schemas";

const DAY_MS = 24 * 60 * 60_000;
const FORBIDDEN_OTHERS = "Solo podés bloquear tu propia agenda.";
const FORBIDDEN_DELETE = "Solo podés quitar bloqueos de tu propia agenda.";
const VIEW_MSG = "No tenés permiso para ver la agenda del equipo.";
const FORBIDDEN_ROOM = "Solo el equipo de administración o recepción puede bloquear una sala.";
// Ventana hacia atrás para encontrar turnos que EMPEZARON antes del bloqueo y
// lo pisan: el tope de duración de un servicio (`Service.durationMin` ≤ 480).
const MAX_BOOKING_MIN = 480;

/**
 * Aviso realtime de "cambió la disponibilidad" (SV-D12) por un bloqueo que se
 * creó, borró o des-bloqueó. Se llama SIEMPRE después del commit y fuera de
 * `runWithRls` (mismas reglas que el hook de turnos) y nunca tira.
 * `practitionerId: null` = todo el consultorio (bloqueo de "todos", de sala o de
 * varios profesionales).
 *
 * UNA sola llamada por commit (FX1b, §18.2 «1 commit = 1 POST»): SV06b mandaba
 * un `afterAvailabilityCommitted` por día AR (hasta 7 en paralelo) = 7 POST a
 * Broadcast y 7 `revalidateTag` del mismo `bookingDays` (que es por tenant, no
 * por día) para un solo bloqueo de una semana. Ahora:
 *   - la ventana cae en UN día AR → ese día (`dayKeyOf` = `toARDateKey`; con el
 *     día del host, un bloqueo de 22 h AR caía en el día siguiente en Vercel);
 *   - cae en más de uno → `day: null`, que el cliente ya trata como «re-pedí lo
 *     que estés mirando». El último instante es `endsAt - 1 ms`: un bloqueo de
 *     día completo termina a las 00:00 AR del día siguiente y no lo toca.
 */
async function emitAvailability(
  tenantId: string,
  practitionerId: string | null,
  startsAt: Date,
  endsAt: Date,
  // CF5: cuando el bloqueo además anuló reservas en pasarela, `afterBookingsCommitted` ya invalidó `bookingDays` en
  // este request (el mismo criterio que el candado: no se repite).
  opts?: { invalidateCaches?: boolean }
): Promise<void> {
  const first = dayKeyOf(startsAt);
  const last = dayKeyOf(new Date(Math.max(startsAt.getTime(), endsAt.getTime() - 1)));
  await afterAvailabilityCommitted(tenantId, { practitionerId, day: first === last ? first : null }, opts);
}

/** Un solo profesional concreto → su id; "todos", sala o varios → null. */
function availabilityScopeOf(practitionerIds: readonly (string | null)[], roomId: string | null): string | null {
  if (roomId) return null;
  const uniq = [...new Set(practitionerIds)];
  return uniq.length === 1 ? uniq[0] : null;
}

async function actorWithCaps() {
  const actor = await getActor();
  const caps = await memberCapabilitiesForActor(actor);
  return { actor, caps };
}

function toRow(b: {
  id: string;
  practitionerId: string | null;
  locationId: string | null;
  startsAt: Date;
  endsAt: Date;
  allDay: boolean;
  reason: string | null;
  groupId: string | null;
  roomId: string | null;
  createdById: string;
}): TimeBlockRow {
  return {
    id: b.id,
    practitionerId: b.practitionerId,
    locationId: b.locationId,
    startsAt: b.startsAt.toISOString(),
    endsAt: b.endsAt.toISOString(),
    allDay: b.allDay,
    reason: b.reason,
    groupId: b.groupId,
    roomId: b.roomId,
    createdById: b.createdById,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers internos (NO exportados: este archivo es "use server" y todo export
// sería una action invocable desde el cliente — y estos reciben un `tx`).
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Lock COMPARTIDO de sedes y RECIÉN DESPUÉS validar la sede (patrón obligatorio
 * de `lib/location-lock.ts`: validar antes deja abierta la carrera con
 * `archiveLocation`).
 */
async function lockAndCheckLocation(
  tx: DbClient,
  tenantId: string,
  locationId: string
): Promise<{ ok: true; isPrimary: boolean } | { ok: false; error: string }> {
  await lockTenantLocationsShared(tx, tenantId);
  const loc = await tx.location.findFirst({
    where: { id: locationId, tenantId },
    select: { isPrimary: true, active: true },
  });
  if (!loc) return { ok: false, error: "Sede no encontrada." };
  if (!loc.active) return { ok: false, error: "La sede está archivada." };
  return { ok: true, isPrimary: loc.isPrimary };
}

/**
 * Sala de un bloqueo de sala (SR-B): activa, de una sede activa, del tenant y
 * — si el caller mandó sede — de ESA sede. Devuelve la sede de la sala, que es
 * la que se guarda (CHECK de M4: sala ⇒ sede). Sala ajena, archivada o de otra
 * sede: el mismo `BAD_ROOM_ERROR` (no se distingue "no existe" de "no es tuya").
 */
async function findActiveRoom(
  tx: DbClient,
  o: { tenantId: string; roomId: string; locationId: string | null }
): Promise<{ ok: true; locationId: string } | { ok: false; error: string }> {
  const room = await tx.room.findFirst({
    where: { id: o.roomId, tenantId: o.tenantId, active: true, location: { active: true } },
    select: { locationId: true },
  });
  if (!room || (o.locationId !== null && room.locationId !== o.locationId)) {
    return { ok: false, error: BAD_ROOM_ERROR };
  }
  return { ok: true, locationId: room.locationId };
}

/**
 * Locks de un bloqueo de sala y RECIÉN DESPUÉS validar la sala (ver cabecera):
 *   1. la clave de sala de CADA día AR de [start, end) en UNA sentencia
 *      (`lockCapacityAndRoomsMany` con cupo vacío: dedup + orden de C2 1b).
 *      Es la clave que toma el alta con sala ANTES de contar la ocupación:
 *      o el alta entró antes (la esperamos y sale en los afectados) o espera
 *      nuestro COMMIT y su conteo ve el bloqueo (`room-busy` con `blocked`);
 *   2. el compartido de sedes (`archiveRoom` / `archiveLocation` toman el
 *      exclusivo: la sala no se archiva entre la validación y el INSERT).
 */
async function lockAndCheckRoom(
  tx: DbClient,
  o: { tenantId: string; roomId: string; locationId: string | null; start: Date; end: Date }
): Promise<{ ok: true; locationId: string } | { ok: false; error: string }> {
  await lockCapacityAndRoomsMany(
    tx,
    [],
    roomKeysForWindow({ tenantId: o.tenantId, roomId: o.roomId, start: o.start, end: o.end })
  );
  await lockTenantLocationsShared(tx, o.tenantId);
  return findActiveRoom(tx, o);
}

/**
 * Bloquear / desbloquear una sala: la regla del candado para "todos" (`agenda.manageBlocks`).
 * PL-2f (C-PL1): y el módulo `salas` (desde Consultorio, GA WEB-0E) ANTES que la capability: sin el módulo, «Bloquear
 * sala» no existe (403 con el copy de upsell), y los bloqueos de sala que quedaron de antes «duermen» (el loader los
 * ignora; no se tocan).
 */
function assertCanManageRoom(actor: Actor, caps: ReadonlySet<Capability>): void {
  assertModule(actor, "salas");
  const actorPractitionerId = actor.practitionerId;
  if (!canManageBlocksFor(caps, actorPractitionerId, null)) {
    throw new ForbiddenError(caps.has("agenda.manageOwnBlocks") ? FORBIDDEN_ROOM : "No tenés permiso para bloquear la agenda.");
  }
}

// Mismo criterio de "cobro registrado" que `cancelBookingsInTx` (H1): acá solo
// sirve para AVISAR en el preview; la barrera real es la de la cancelación.
const MONEY = new Set(["PAID", "AUTHORIZED", "REFUNDED"]);

/**
 * Turnos ACTIVOS (PENDING/CONFIRMED que siguen ocupando cupo, §5.18) que caen,
 * aunque sea en parte, en [startsAt, endsAt). Extraído de `createTimeBlock`
 * (handoff de B2.4b) para que `applyDayLock` lo RECALCULE dentro de su tx.
 *   - `practitionerIds` null = todos los profesionales;
 *   - `locationId` acota a esa sede (`Booking.locationId` null = principal,
 *     contrato de M-agenda); null = todas;
 *   - `roomId` (SR-B): SOLO los turnos de esa sala, de cualquier profesional
 *     (ignora `practitionerIds` y la sede: un turno con sala tiene su sede
 *     explícita por el CHECK de M4).
 * Ordenados por hora e id. Sin límite: el caller recorta si muestra.
 */
async function findAffectedBookings(
  tx: DbClient,
  o: {
    tenantId: string;
    startsAt: Date;
    endsAt: Date;
    /**
     * CF-LOCK: ventanas exactas dentro de [startsAt, endsAt) (una por día de un candado de rango). Sin esto se toma
     * la ventana entera: con una franja de 9 a 12 en 5 días, el sobre [lun 9:00, vie 12:00) traería los turnos de la
     * tarde. Se consulta el sobre UNA vez y se filtra en memoria (no una consulta por día).
     */
    windows?: readonly { startsAt: Date; endsAt: Date }[];
    practitionerIds: string[] | null;
    locationId: string | null;
    locationIsPrimary: boolean;
    roomId?: string | null;
    now: Date;
  }
): Promise<DayLockAffected[]> {
  const where: Prisma.BookingWhereInput = {
    tenantId: o.tenantId,
    status: { in: ["PENDING", "CONFIRMED"] },
    scheduledFor: {
      gte: new Date(o.startsAt.getTime() - MAX_BOOKING_MIN * 60_000),
      lt: o.endsAt,
    },
    ...(o.roomId
      ? { roomId: o.roomId }
      : {
          ...(o.practitionerIds ? { practitionerId: { in: o.practitionerIds } } : {}),
          ...(o.locationId
            ? {
                OR: [{ locationId: o.locationId }, ...(o.locationIsPrimary ? [{ locationId: null }] : [])],
              }
            : {}),
        }),
  };
  const candidates = await tx.booking.findMany({
    where,
    orderBy: [{ scheduledFor: "asc" }, { id: "asc" }],
    select: {
      id: true,
      practitionerId: true,
      scheduledFor: true,
      durationMin: true,
      status: true,
      paymentStatus: true,
      insurerPaidAt: true,
      createdAt: true,
      patientId: true,
      idempotencyKey: true,
      guestName: true,
      // S18b H2 (P3.Z): solo para `inPlan`; no sale al cable.
      programId: true,
      // T5 (TP-2g/TP-2i): una seña online cobrada también es «con cobro» en el preview del candado. Escalar.
      onlineDepositCents: true,
      patient: { select: { firstName: true, lastName: true } },
      payment: { select: { status: true } },
    },
  });
  const windows = o.windows ?? [{ startsAt: o.startsAt, endsAt: o.endsAt }];
  return candidates
    .filter((b) => {
      const s = b.scheduledFor.getTime();
      const e = s + b.durationMin * 60_000;
      return (
        windows.some((w) => s < w.endsAt.getTime() && e > w.startsAt.getTime()) &&
        // Una reserva pública impaga y vencida ya no ocupa el horario (§5.18).
        isHoldingCapacity(b, o.now)
      );
    })
    .map((b) => ({
      id: b.id,
      practitionerId: b.practitionerId,
      scheduledFor: b.scheduledFor.toISOString(),
      durationMin: b.durationMin,
      patientName: b.patient ? `${b.patient.firstName} ${b.patient.lastName}`.trim() : (b.guestName ?? null),
      status: b.status as "PENDING" | "CONFIRMED",
      hasPayment:
        MONEY.has(b.paymentStatus) ||
        b.insurerPaidAt != null ||
        (b.payment != null && MONEY.has(b.payment.status)) ||
        b.onlineDepositCents > 0,
      inPlan: b.programId != null,
      // CF5 (D-CF5-9): reserva en pasarela, con las columnas que ya trae el select (0 sentencias). Un bloqueo de SALA no
      // mira reservas: no le saca el horario al profesional, así que no hay nada que anular ni avisar.
      paymentHold: o.roomId ? null : paymentHoldKind(b, o.now),
    }));
}

/**
 * CF5 (D-CF5-9): anula, dentro de la tx del bloqueo y CON los locks de cupo tomados, las reservas en pasarela de
 * `holds` (las `paymentHold` de `findAffectedBookings`):
 *   1. `holdChargeIdsInTx` ANTES de cancelar (después los anulados ya son CANCELLED y no vuelven): los cobros del
 *      turnero ACTIVE y AUTHORIZED, cuyas preferencias el caller vence DESPUÉS del COMMIT. Los AUTHORIZED también: el
 *      pago en curso no se puede anular, pero sin vencer la preferencia el paciente podría reintentar y pagar otra vez;
 *   2. `cancelBookingsInTx` solo con las `cancellable`, con `liveCharges: slot_blocked` (el paciente ve «El profesional
 *      bloqueó ese horario», `turneroReplayStep`) y el audit `booking.cancel.slotBlocked`. Las `in-flight` ni se pasan:
 *      saldrían como `has-payment` y el guard de M18 no deja AUTHORIZED→CANCELLED.
 * Orden de locks (C2 (1e)): cupo → [sedes] → Booking FOR UPDATE (id asc) → UPDATE OnlineCharge, el del webhook.
 */
async function cancelPaymentHoldsInTx(
  tx: DbClient,
  o: { tenantId: string; holds: readonly DayLockAffected[]; reason: string; actorId: string | null }
): Promise<{
  cancelled: CancelBookingsResult["cancelled"];
  skipped: CancelBookingsResult["skipped"];
  chargeIds: string[];
  inFlight: number;
}> {
  const inFlight = o.holds.filter((h) => h.paymentHold === "in-flight").length;
  if (o.holds.length === 0) return { cancelled: [], skipped: [], chargeIds: [], inFlight };
  const holdCharges = await holdChargeIdsInTx(tx, { tenantId: o.tenantId, bookingIds: o.holds.map((h) => h.id) });
  const cancellable = o.holds.filter((h) => h.paymentHold === "cancellable").map((h) => h.id);
  if (cancellable.length === 0) return { cancelled: [], skipped: [], chargeIds: holdCharges, inFlight };
  const res = await cancelBookingsInTx(tx, {
    tenantId: o.tenantId,
    bookingIds: cancellable,
    reason: o.reason,
    actorId: o.actorId,
    cancelSource: closeSourceFor("payment-hold-block"),
    auditAction: ONLINE_PAYMENTS_AUDIT.bookingCancelSlotBlocked,
    liveCharges: { cancelReason: "slot_blocked" },
  });
  return {
    cancelled: res.cancelled,
    skipped: res.skipped,
    // Unión: un LINK vivo de la reserva (raro, pero `liveCharges` lo anula) no sale en `holdChargeIdsInTx`.
    chargeIds: [...new Set([...holdCharges, ...res.cancelledChargeIds])].sort(),
    inFlight,
  };
}

/** Refs del publish realtime (SV06b) de turnos cancelados bajo lock (fechas `Date` y sala de la fila). */
function cancelledRefs(cancelled: CancelBookingsResult["cancelled"]): BookingChangeRef[] {
  return cancelled
    .map((c) => ({
      bookingId: c.id,
      practitionerId: c.practitionerId,
      scheduledFor: c.scheduledFor,
      roomId: c.roomId,
      // CF4 (A.4): push «Se cancelaron N turnos tuyos» (uno por profesional por commit); si el bloqueo lo puso el
      // propio profesional sobre su agenda, el despachador lo descarta.
      notify: "cancelled" as const,
    }))
    .sort((a, b) => a.bookingId.localeCompare(b.bookingId));
}

/** Aviso previo de `createTimeBlock` (`HOLDS_COPY`): las que se anulan y, si hay, las que tienen el pago en curso. */
function holdsWarning(count: number, inFlight: number): string {
  // CF5 (INT): «se van a anular» cuenta solo las anulables; las que tienen el pago en curso no se anulan (D-CF5-9) y van
  // con su propia frase. Mismo criterio que `holdConfirmOf` de las excepciones.
  const cancellable = count - inFlight;
  return [cancellable > 0 ? HOLDS_COPY.warn(cancellable) : null, inFlight > 0 ? HOLDS_COPY.inFlight(inFlight) : null]
    .filter((x): x is string => x != null)
    .join(" ");
}

/**
 * Vence en MP, DESPUÉS del COMMIT, las preferencias de los cobros de las reservas anuladas o con el pago en curso.
 * `expirePreferencesBestEffort` nunca tira; el `catch` es cinturón: el bloqueo ya está commiteado y la respuesta al
 * staff no puede depender de MP. Si no se vence, el cobro ya
 * quedó CANCELLED (o la reserva sin cupo para confirmar): un pago que igual entre lo frena el respaldo de la
 * confirmación (`slotBlockedVerdict`) y queda visible para reintegrar.
 */
async function expireHoldPreferences(tenantId: string, chargeIds: string[], where: string): Promise<void> {
  if (chargeIds.length === 0) return;
  try {
    await expirePreferencesBestEffort(tenantId, chargeIds);
  } catch (err) {
    logger.warn(`${where}: no se pudieron vencer las preferencias de las reservas en pasarela`, {
      tenantId,
      err: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function listTimeBlocks(
  raw: TimeBlockListInput
): Promise<ActionResult<TimeBlockRow[]>> {
  const { actor } = await requireCapability("agenda.viewAll", VIEW_MSG);
  const parsed = TimeBlockList.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: "Datos inválidos", fieldErrors: parsed.error.flatten().fieldErrors };
  }
  const { from, to, practitionerIds, locationId, roomIds } = parsed.data;
  // PL-2f: sin el módulo `salas`, los bloqueos de sala duermen: la vista «Por sala» no existe y la lectura da vacío.
  if (roomIds && !roomsEnabled(actor.entitlements)) return { ok: true, data: [] };
  const tenantId = actor.tenantId;
  const fromStart = arDayStart(from);
  const toEnd = new Date(arDayStart(to).getTime() + DAY_MS);

  const and: Prisma.TimeBlockWhereInput[] = [];
  // SR-B: o solo los de esas salas, o ninguno de sala (con practitionerId null
  // se leerían como "todo el equipo").
  and.push(roomIds ? { roomId: { in: roomIds } } : NOT_ROOM_BLOCK);
  // "todos" (null) aplica a cualquier profesional pedido; idem "todas las sedes".
  if (practitionerIds && !roomIds) {
    and.push({ OR: [{ practitionerId: { in: practitionerIds } }, { practitionerId: null }] });
  }
  if (locationId) {
    and.push({ OR: [{ locationId }, { locationId: null }] });
  }
  const rows = await runWithRls(tenantId, (tx) =>
    tx.timeBlock.findMany({
      where: {
        tenantId,
        deletedAt: null,
        startsAt: { lt: toEnd },
        endsAt: { gt: fromStart },
        AND: and,
      },
      orderBy: [{ startsAt: "asc" }, { id: "asc" }],
    })
  );
  return { ok: true, data: rows.map(toRow) };
}

// BO3-F: el cuerpo va en `createTimeBlockImpl`; el wrapper convierte el ReadOnlyModeError (modo lectura / soporte)
// en `{ ok:false, error }` para que en prod Next no redacte el mensaje (lib/read-only-result.ts).
export async function createTimeBlock(...args: Parameters<typeof createTimeBlockImpl>): Promise<CreateTimeBlockActionResult> {
  return withReadOnlyResult(() => createTimeBlockImpl(...args));
}

async function createTimeBlockImpl(raw: TimeBlockCreateInput): Promise<CreateTimeBlockActionResult> {
  const parsed = TimeBlockCreate.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: "Datos inválidos", fieldErrors: parsed.error.flatten().fieldErrors };
  }
  const input = parsed.data;
  const { actor, caps } = await actorWithCaps();
  const tenantId = actor.tenantId;
  // SR-B: bloqueo de sala = una fila con practitionerId null (no es "todos").
  const roomId = input.roomId ?? null;

  // Destinos: null = "todos" (una sola fila). Duplicados colapsados.
  const targets: (string | null)[] = roomId
    ? [null]
    : input.practitionerIds
      ? [...new Set(input.practitionerIds)]
      : [input.practitionerId ?? null];
  if (roomId) {
    assertCanManageRoom(actor, caps);
  } else {
    for (const t of targets) {
      if (!canManageBlocksFor(caps, actor.practitionerId, t)) {
        throw new ForbiddenError(
          caps.has("agenda.manageOwnBlocks") ? FORBIDDEN_OTHERS : "No tenés permiso para bloquear la agenda."
        );
      }
    }
  }

  const win = normalizeBlockWindow({
    startsAt: new Date(input.startsAt),
    endsAt: new Date(input.endsAt),
    allDay: input.allDay,
  });
  if (win.endsAt.getTime() - win.startsAt.getTime() > TIME_BLOCK_MAX_DAYS * DAY_MS) {
    return {
      ok: false,
      error: `Un bloqueo puede durar como máximo ${TIME_BLOCK_MAX_DAYS} días.`,
      fieldErrors: { endsAt: [`Máximo ${TIME_BLOCK_MAX_DAYS} días.`] },
    };
  }
  // Grupo solo para 2+ filas: un bloqueo suelto se borra por id.
  const groupId = targets.length > 1 ? randomUUID() : null;
  const pracIds = targets.filter((t): t is string => t !== null);
  const now = new Date();

  type TxOut =
    | { kind: "error"; error: string }
    | { kind: "holds"; holds: CreateTimeBlockHoldConfirm["paymentHolds"] }
    | {
        kind: "ok";
        ids: string[];
        locationId: string | null;
        affected: CreateTimeBlockResult["affected"];
        paymentHolds: PaymentHoldsOutcome;
        refs: BookingChangeRef[];
        chargeIds: string[];
      };
  let out: TxOut;
  try {
    out = await runWithRls(tenantId, async (tx): Promise<TxOut> => {
      let locationId = input.locationId ?? null;
      let locationIsPrimary = false;
      if (roomId) {
        // Sala → sedes → validar (ver `lockAndCheckRoom`). Sin locks de cupo:
        // el bloqueo de sala no toca la disponibilidad de ningún profesional.
        const room = await lockAndCheckRoom(tx, {
          tenantId,
          roomId,
          locationId,
          start: win.startsAt,
          end: win.endsAt,
        });
        if (!room.ok) return { kind: "error", error: room.error };
        locationId = room.locationId;
      } else {
        if (pracIds.length) {
          const found = await tx.practitioner.count({ where: { tenantId, id: { in: pracIds } } });
          if (found !== pracIds.length) return { kind: "error", error: "Profesional no encontrado." };
        }
        // Revisión de B-pre: los locks de cupo del alcance, como `applyDayLock`.
        // Sin ellos, un alta EN VUELO (ya re-chequeó bloqueos con su lock
        // tomado, todavía sin COMMIT) no veía este bloqueo y este bloqueo no la
        // veía a ella: el turno entraba sin marca de sobreturno y sin figurar en
        // `affected`. Con ellos: o el alta entró antes (esperamos su COMMIT y
        // `findAffectedBookings` la reporta) o espera el nuestro y ve el bloqueo.
        await lockCapacityScopeInTx(tx, {
          tenantId,
          practitionerIds: targets.includes(null)
            ? (await tx.practitioner.findMany({ where: { tenantId }, select: { id: true } })).map((p) => p.id)
            : pracIds,
          dayKeys: dayKeyRange(
            dayKeyOf(win.startsAt),
            dayKeyOf(new Date(Math.max(win.startsAt.getTime(), win.endsAt.getTime() - 1)))
          ),
        });
        if (locationId) {
          const loc = await lockAndCheckLocation(tx, tenantId, locationId);
          if (!loc.ok) return { kind: "error", error: loc.error };
          locationIsPrimary = loc.isPrimary;
        }
      }

      // Turnos activos debajo del bloqueo, ANTES de escribir (CF5): con reservas en pasarela y `cancelPaymentHolds:
      // false` se vuelve sin crear nada. Bajo los locks de cupo: una reserva del turnero en vuelo o ya entró (y sale
      // acá) o espera nuestro COMMIT y ve el bloqueo. El resto sigue siendo SOLO lectura (el candado B4.4 decide).
      const hit = await findAffectedBookings(tx, {
        tenantId,
        startsAt: win.startsAt,
        endsAt: win.endsAt,
        practitionerIds: targets.includes(null) ? null : pracIds,
        locationId,
        locationIsPrimary,
        roomId,
        now,
      });
      const holds = hit.filter((b) => b.paymentHold != null);
      if (holds.length > 0 && input.cancelPaymentHolds === false) {
        return {
          kind: "holds",
          holds: {
            count: holds.length,
            inFlight: holds.filter((b) => b.paymentHold === "in-flight").length,
            bookings: holds.slice(0, AFFECTED_LIST_LIMIT).map((b) => ({
              id: b.id,
              practitionerId: b.practitionerId,
              scheduledFor: b.scheduledFor,
              durationMin: b.durationMin,
              patientName: b.patientName,
              paymentHold: b.paymentHold!,
            })),
          },
        };
      }

      const ids: string[] = [];
      for (const practitionerId of targets) {
        const row = await tx.timeBlock.create({
          data: {
            tenantId,
            practitionerId,
            locationId,
            roomId,
            startsAt: win.startsAt,
            endsAt: win.endsAt,
            allDay: input.allDay,
            reason: input.reason,
            groupId,
            createdById: actor.userId,
          },
          select: { id: true },
        });
        ids.push(row.id);
      }

      // CF5 (D-CF5-9 / D-CF5-13): con `true` o sin el flag, las reservas en pasarela se anulan en esta misma tx.
      const held = await cancelPaymentHoldsInTx(tx, {
        tenantId,
        holds,
        reason: `Bloqueo de horario${input.reason ? `: ${input.reason}` : ""}`,
        actorId: actor.userId,
      });
      // Lo que quedó debajo: sin las anuladas (ya no ocupan el horario). Las del pago en curso siguen.
      const gone = new Set(held.cancelled.map((c) => c.id));
      const remaining = hit.filter((b) => !gone.has(b.id));
      const bookings: AffectedBooking[] = remaining.slice(0, AFFECTED_LIST_LIMIT).map((b) => ({
        id: b.id,
        practitionerId: b.practitionerId,
        scheduledFor: b.scheduledFor,
        durationMin: b.durationMin,
        patientName: b.patientName,
      }));
      return {
        kind: "ok",
        ids,
        locationId,
        affected: { count: remaining.length, bookings },
        paymentHolds: { cancelled: held.cancelled.length, inFlight: held.inFlight },
        refs: cancelledRefs(held.cancelled),
        chargeIds: held.chargeIds,
      };
    });
  } catch (e) {
    // BO3-F: el modo lectura / soporte sube al wrapper con su copy (no el genérico de acá).
    if (e instanceof ReadOnlyModeError) throw e;
    logger.error("timeBlock.create.failed", { err: e instanceof Error ? e.message : String(e) });
    return { ok: false, error: "No pudimos crear el bloqueo." };
  }
  if (out.kind === "error") return { ok: false, error: out.error };
  if (out.kind === "holds") {
    return {
      ok: false,
      error: holdsWarning(out.holds.count, out.holds.inFlight),
      needsHoldConfirm: true,
      paymentHolds: out.holds,
    };
  }

  // CF5: primero vencer las preferencias (achica la ventana en la que el paciente todavía puede pagar en MP).
  await expireHoldPreferences(tenantId, out.chargeIds, "timeBlock.create");
  revalidatePath("/agenda");
  // CF5: si se anularon reservas en pasarela, publicarlas como el candado (invalida `bookingDays` + `dashboard` y avisa
  // a las agendas abiertas). Sin anuladas, nada cambia respecto de antes: ningún publish de turnos.
  if (out.refs.length > 0) {
    await afterBookingsCommitted(tenantId, out.refs, {
      by: { userId: actor.userId ?? null, practitionerId: actor.practitionerId ?? null },
    });
  }
  // SV06b: el alta no toca turnos de la agenda, pero cambia los slots (o la
  // ocupación de la sala): las agendas abiertas hacen `router.refresh()` al recibirlo.
  await emitAvailability(
    tenantId,
    availabilityScopeOf(targets, roomId),
    win.startsAt,
    win.endsAt,
    out.refs.length > 0 ? { invalidateCaches: false } : undefined
  );
  return {
    ok: true,
    data: {
      ids: out.ids,
      groupId,
      startsAt: win.startsAt.toISOString(),
      endsAt: win.endsAt.toISOString(),
      affected: out.affected,
      paymentHolds: out.paymentHolds,
    },
  };
}

/**
 * Borrado soft (`deletedAt`) de un bloqueo (`{ id }`) o de todo su grupo
 * (`{ groupId }`). Todas las filas tienen que estar autorizadas para el actor;
 * si una no lo está, no se borra ninguna.
 */
// BO3-F: el cuerpo va en `deleteTimeBlockImpl`; el wrapper convierte el ReadOnlyModeError (modo lectura / soporte)
// en `{ ok:false, error }` para que en prod Next no redacte el mensaje (lib/read-only-result.ts).
export async function deleteTimeBlock(...args: Parameters<typeof deleteTimeBlockImpl>): Promise<ActionResult<{ deleted: number }>> {
  return withReadOnlyResult(() => deleteTimeBlockImpl(...args));
}

async function deleteTimeBlockImpl(
  raw: TimeBlockDeleteInput
): Promise<ActionResult<{ deleted: number }>> {
  const parsed = TimeBlockDelete.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Datos inválidos" };
  const { actor, caps } = await actorWithCaps();
  const tenantId = actor.tenantId;
  const key = parsed.data;

  type TxOut =
    | { kind: "notFound" }
    | { kind: "forbidden" }
    | { kind: "ok"; ids: string[]; scope: string | null; startsAt: Date; endsAt: Date };
  let out: TxOut;
  try {
    out = await runWithRls(tenantId, async (tx): Promise<TxOut> => {
      const rows = await tx.timeBlock.findMany({
        where: {
          tenantId,
          deletedAt: null,
          ...("id" in key ? { id: key.id } : { groupId: key.groupId }),
        },
        select: { id: true, practitionerId: true, roomId: true, startsAt: true, endsAt: true },
      });
      if (rows.length === 0) return { kind: "notFound" };
      if (rows.some((r) => !canManageBlocksFor(caps, actor.practitionerId, r.practitionerId))) {
        return { kind: "forbidden" };
      }
      const ids = rows.map((r) => r.id);
      // BC4 (M34, §A-11): quién lo quitó, en el MISMO update (rastro de Archivados; restaurar limpia los dos).
      await tx.timeBlock.updateMany({
        where: { tenantId, id: { in: ids }, deletedAt: null },
        data: { deletedAt: new Date(), deletedByUserId: actor.userId },
      });
      // Ventana y alcance del aviso realtime (SV06b): unión de las filas del
      // grupo (todas comparten ventana, pero no se asume).
      return {
        kind: "ok",
        ids,
        scope: availabilityScopeOf(
          rows.map((r) => r.practitionerId),
          rows.find((r) => r.roomId)?.roomId ?? null
        ),
        startsAt: new Date(Math.min(...rows.map((r) => r.startsAt.getTime()))),
        endsAt: new Date(Math.max(...rows.map((r) => r.endsAt.getTime()))),
      };
    });
  } catch (e) {
    // BO3-F: el modo lectura / soporte sube al wrapper con su copy (no el genérico de acá).
    if (e instanceof ReadOnlyModeError) throw e;
    logger.error("timeBlock.delete.failed", { err: e instanceof Error ? e.message : String(e) });
    return { ok: false, error: "No pudimos quitar el bloqueo." };
  }
  if (out.kind === "notFound") return { ok: false, error: "Bloqueo no encontrado." };
  if (out.kind === "forbidden") throw new ForbiddenError(FORBIDDEN_DELETE);

  revalidatePath("/agenda");
  // SV06b: quitar un bloqueo vuelve a ofrecer esos slots.
  await emitAvailability(tenantId, out.scope, out.startsAt, out.endsAt);
  return { ok: true, data: { deleted: out.ids.length } };
}

// ─────────────────────────────────────────────────────────────────────────────
// Candado de día (B4.4 AG-lock, plan §11.3): preview → aplicar → desbloquear.
//
// Flujo de la UI (`components/agenda/day-lock/day-lock-dialog.tsx`):
//   1. `previewDayLock` lista los turnos activos que quedarían debajo;
//   2. el staff elige mantenerlos o cancelarlos y `applyDayLock` manda los ids
//      que VIO (`expectedAffectedIds`);
//   3. `applyDayLock`, en UNA tx: locks → recalcula afectados → si difieren de
//      lo que vio el usuario NO aplica (`changed`, la UI re-muestra) → crea
//      el/los TimeBlock → anula SIEMPRE las reservas en pasarela (CF5,
//      D-CF5-9; el preview las marca con `paymentHold`) → si eligió cancelar,
//      `cancelBookingsInTx` con el resto (los que tienen cobro NO se cancelan:
//      H1, se resuelven a mano).
//
// Carrera bloqueo vs alta (riesgo del diseño de B-pre). Recalcular dentro de
// la tx cubre el turno que se COMMITEÓ entre el preview y el apply. Para el
// que está EN VUELO a la vez, se toman los locks de cupo
// (`lib/booking-cap-lock.ts`) de cada (profesional, servicio) del alcance en
// ese día AR — la misma clave que toman create/update/batch de la agenda y el
// submit del turnero ANTES de contar y escribir:
//   - si el alta entró primero, este tx espera su COMMIT y el recálculo (READ
//     COMMITTED: snapshot nuevo por sentencia) ya la ve → `changed`;
//   - si entró el candado primero, el turnero espera nuestro COMMIT, recarga
//     la disponibilidad dentro de su tx y ve el bloqueo → rechaza el slot.
// El alta de la AGENDA re-chequea los bloqueos DENTRO de su tx, después del
// lock de cupo (`liveBlocksInTx` en `lib/bookings.ts`), así que también ve un
// candado commiteado mientras esperaba. `createTimeBlock` (bloqueo suelto)
// toma los mismos locks desde la revisión de B-pre (`lockCapacityScopeInTx`,
// `lib/slot-holds-internal.ts`: CF5 lo comparte con `upsertException` para que
// las claves no diverjan). Con ellos, el webhook de MP que confirma una
// reserva en pasarela (toma el cupo antes) se serializa con el bloqueo (C2 1e).
// Orden de locks = el de `lib/bookings.ts` y `lib/public-booking.ts`: cupo →
// sedes → Booking → OnlineCharge. Las claves de cupo en orden fijo (profesional, servicio): dos
// candados simultáneos no se esperan en ciclo, y un alta toma una sola clave
// por día.
// ─────────────────────────────────────────────────────────────────────────────

const FORBIDDEN_ALL = "Solo el equipo de administración o recepción puede bloquear la agenda de todos.";

function assertCanManageTargets(
  caps: ReadonlySet<Capability>,
  actorPractitionerId: string | null,
  targets: (string | null)[]
): void {
  for (const t of targets) {
    if (!canManageBlocksFor(caps, actorPractitionerId, t)) {
      throw new ForbiddenError(
        t === null && caps.has("agenda.manageOwnBlocks")
          ? FORBIDDEN_ALL
          : caps.has("agenda.manageOwnBlocks")
            ? FORBIDDEN_OTHERS
            : "No tenés permiso para bloquear la agenda."
      );
    }
  }
}

/** null = "todos" (una fila null); lista = una fila por profesional, sin duplicados. */
function dayLockTargets(practitionerIds: string[] | null): (string | null)[] {
  return practitionerIds ? [...new Set(practitionerIds)] : [null];
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  const sa = new Set(a);
  const sb = new Set(b);
  if (sa.size !== sb.size) return false;
  for (const id of sa) if (!sb.has(id)) return false;
  return true;
}

/**
 * CF-LOCK: ventanas del candado, UNA por día AR del rango (`dayLockDayKeys`, aritmética AR sin `setHours`/`getDay`
 * del host), y su sobre [primera, última). Sin `endDayKey` es un solo día: lo de siempre.
 */
function dayLockWindows(input: {
  dayKey: string;
  endDayKey?: string | null;
  allDay: boolean;
  startMin?: number;
  endMin?: number;
}): { dayKeys: string[]; windows: { startsAt: Date; endsAt: Date }[]; startsAt: Date; endsAt: Date } {
  const dayKeys = dayLockDayKeys(input);
  const windows = dayKeys.map((k) => dayLockWindow(k, input));
  return { dayKeys, windows, startsAt: windows[0].startsAt, endsAt: windows[windows.length - 1].endsAt };
}

/** Rótulo del motivo de cancelación del candado: el día, o «del X al Y» en un rango. */
function dayLockSpanText(dayKeys: readonly string[]): string {
  return dayKeys.length === 1 ? `del día ${dayKeys[0]}` : `del ${dayKeys[0]} al ${dayKeys[dayKeys.length - 1]}`;
}

export async function previewDayLock(raw: DayLockPreviewInput): Promise<ActionResult<DayLockPreview>> {
  const parsed = DayLockPreviewQuery.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: "Datos inválidos", fieldErrors: parsed.error.flatten().fieldErrors };
  }
  const input = parsed.data;
  const { actor, caps } = await actorWithCaps();
  const tenantId = actor.tenantId;
  const roomId = input.roomId ?? null;
  const targets = dayLockTargets(input.practitionerIds);
  if (roomId) assertCanManageRoom(actor, caps);
  else assertCanManageTargets(caps, actor.practitionerId, targets);
  const pracIds = targets.filter((t): t is string => t !== null);
  const win = dayLockWindows(input);

  type TxOut = { kind: "error"; error: string } | { kind: "ok"; affected: DayLockAffected[] };
  let out: TxOut;
  try {
    out = await runWithRls(tenantId, async (tx): Promise<TxOut> => {
      if (roomId) {
        // Solo lectura: sin locks (el apply los toma y vuelve a validar).
        const room = await findActiveRoom(tx, { tenantId, roomId, locationId: input.locationId ?? null });
        if (!room.ok) return { kind: "error", error: room.error };
        const affected = await findAffectedBookings(tx, {
          tenantId,
          startsAt: win.startsAt,
          endsAt: win.endsAt,
          windows: win.windows,
          practitionerIds: null,
          locationId: room.locationId,
          locationIsPrimary: false,
          roomId,
          now: new Date(),
        });
        return { kind: "ok", affected };
      }
      if (pracIds.length) {
        const found = await tx.practitioner.count({ where: { tenantId, id: { in: pracIds } } });
        if (found !== pracIds.length) return { kind: "error", error: "Profesional no encontrado." };
      }
      let locationIsPrimary = false;
      if (input.locationId) {
        // Solo lectura: sin lock (el apply lo toma y vuelve a validar).
        const loc = await tx.location.findFirst({
          where: { id: input.locationId, tenantId },
          select: { isPrimary: true, active: true },
        });
        if (!loc) return { kind: "error", error: "Sede no encontrada." };
        if (!loc.active) return { kind: "error", error: "La sede está archivada." };
        locationIsPrimary = loc.isPrimary;
      }
      const affected = await findAffectedBookings(tx, {
        tenantId,
        startsAt: win.startsAt,
        endsAt: win.endsAt,
        windows: win.windows,
        practitionerIds: input.practitionerIds ? pracIds : null,
        locationId: input.locationId ?? null,
        locationIsPrimary,
        now: new Date(),
      });
      return { kind: "ok", affected };
    });
  } catch (e) {
    logger.error("dayLock.preview.failed", { err: e instanceof Error ? e.message : String(e) });
    return { ok: false, error: "No pudimos revisar los turnos de ese día." };
  }
  if (out.kind === "error") return { ok: false, error: out.error };
  return {
    ok: true,
    data: {
      dayKey: input.dayKey,
      endDayKey: win.dayKeys[win.dayKeys.length - 1],
      days: win.dayKeys.length,
      startsAt: win.startsAt.toISOString(),
      endsAt: win.endsAt.toISOString(),
      allDay: input.allDay,
      affected: out.affected,
    },
  };
}

// BO3-F: el cuerpo va en `applyDayLockImpl`; el wrapper convierte el ReadOnlyModeError (modo lectura / soporte)
// en `{ ok:false, error }` para que en prod Next no redacte el mensaje (lib/read-only-result.ts).
export async function applyDayLock(...args: Parameters<typeof applyDayLockImpl>): Promise<ApplyDayLockResult> {
  return withReadOnlyResult(() => applyDayLockImpl(...args));
}

async function applyDayLockImpl(raw: DayLockApplyInput): Promise<ApplyDayLockResult> {
  const parsed = DayLockApply.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: "Datos inválidos", fieldErrors: parsed.error.flatten().fieldErrors };
  }
  const input = parsed.data;
  const { actor, caps } = await actorWithCaps();
  const tenantId = actor.tenantId;
  const roomId = input.roomId ?? null;
  const targets = dayLockTargets(input.practitionerIds);
  if (roomId) assertCanManageRoom(actor, caps);
  else assertCanManageTargets(caps, actor.practitionerId, targets);
  const pracIds = targets.filter((t): t is string => t !== null);
  const win = dayLockWindows(input);
  // Con sala se reemplaza por la sede de la sala (validada en la tx).
  let locationId = input.locationId ?? null;
  const now = new Date();

  type TxOut =
    | { kind: "error"; error: string }
    | { kind: "changed"; affected: DayLockAffected[] }
    | { kind: "ok"; data: DayLockApplyData; refs: BookingChangeRef[]; chargeIds: string[] };
  let out: TxOut;
  try {
    out = await runWithRls(tenantId, async (tx): Promise<TxOut> => {
      let locationIsPrimary = false;
      if (roomId) {
        // 1-3 (sala, SR-B): clave de sala de CADA día del sobre → sedes → validar la sala. En un rango con franja el
        //    sobre incluye las noches: lockear de más esos días no cambia nada (son los mismos días AR).
        const room = await lockAndCheckRoom(tx, {
          tenantId,
          roomId,
          locationId,
          start: win.startsAt,
          end: win.endsAt,
        });
        if (!room.ok) return { kind: "error", error: room.error };
        locationId = room.locationId;
      } else {
        // 1. Profesionales del alcance (validados contra el tenant: las FK saltean RLS).
        let lockPracIds: string[];
        if (pracIds.length) {
          const found = await tx.practitioner.findMany({
            where: { tenantId, id: { in: pracIds } },
            select: { id: true },
          });
          if (found.length !== pracIds.length) return { kind: "error", error: "Profesional no encontrado." };
          lockPracIds = found.map((p) => p.id);
        } else {
          lockPracIds = (
            await tx.practitioner.findMany({ where: { tenantId }, select: { id: true } })
          ).map((p) => p.id);
        }

        // 2. Locks de cupo de TODOS los días del rango (ver cabecera de la sección), en orden fijo: sin los del 2.º día
        //    en adelante, un alta en vuelo ese día no se vería en el recálculo ni vería el bloqueo.
        await lockCapacityScopeInTx(tx, { tenantId, practitionerIds: lockPracIds, dayKeys: win.dayKeys });

        // 3. Sede: lock compartido y después validar.
        if (locationId) {
          const loc = await lockAndCheckLocation(tx, tenantId, locationId);
          if (!loc.ok) return { kind: "error", error: loc.error };
          locationIsPrimary = loc.isPrimary;
        }
      }

      // 4. Recalcular afectados: si no es lo que vio el usuario, no aplicar.
      const affected = await findAffectedBookings(tx, {
        tenantId,
        startsAt: win.startsAt,
        endsAt: win.endsAt,
        windows: win.windows,
        practitionerIds: input.practitionerIds ? pracIds : null,
        locationId,
        locationIsPrimary,
        roomId,
        now,
      });
      if (!sameIds(affected.map((a) => a.id), input.expectedAffectedIds)) {
        return { kind: "changed", affected };
      }

      // 5. Bloqueo(s). Idempotente: si cada destino ya tiene un bloqueo vivo
      //    idéntico (doble click, reintento tras un timeout), se reusa.
      //    SR-B: `roomId` en el filtro — sin él, un candado "todos" de una
      //    sede reusaría el bloqueo de UNA sala (también practitionerId null).
      //    CF-LOCK: en un rango, "idéntico" = cada (destino, día) ya tiene su fila con esa ventana. Si falta alguna se
      //    crea el rango entero con un grupo nuevo (no se completan huecos: el grupo nuevo es lo que «Quitar todo el
      //    bloqueo» borra, y mezclar filas de otro grupo lo dejaría a medias).
      const existing = await tx.timeBlock.findMany({
        where: {
          tenantId,
          deletedAt: null,
          startsAt: { in: win.windows.map((w) => w.startsAt) },
          locationId,
          roomId,
          practitionerId: input.practitionerIds ? { in: pracIds } : null,
        },
        select: { id: true, practitionerId: true, groupId: true, startsAt: true, endsAt: true },
        orderBy: { createdAt: "asc" },
      });
      const keyOf = (practitionerId: string | null, startsAt: Date) => `${practitionerId ?? "*"}|${startsAt.getTime()}`;
      const endOf = new Map(win.windows.map((w) => [w.startsAt.getTime(), w.endsAt.getTime()]));
      const byTargetDay = new Map<string, { id: string; groupId: string | null }>();
      for (const e of existing) {
        if (endOf.get(e.startsAt.getTime()) !== e.endsAt.getTime()) continue;
        const k = keyOf(e.practitionerId, e.startsAt);
        if (!byTargetDay.has(k)) byTargetDay.set(k, e);
      }
      const cells = win.windows.flatMap((w) => targets.map((t) => keyOf(t, w.startsAt)));
      const reused = cells.every((k) => byTargetDay.has(k));
      // Grupo para 2+ filas: varios destinos (decisión 8) o varios días (CF-LOCK). Una fila suelta se borra por id.
      const grouped = targets.length > 1 || win.windows.length > 1;

      let ids: string[];
      let groupId: string | null;
      if (reused) {
        ids = cells.map((k) => byTargetDay.get(k)!.id);
        groupId = grouped ? (byTargetDay.get(cells[0])!.groupId ?? null) : null;
      } else {
        // Decisión 8: "todos" = una fila null; subconjunto = N filas con groupId. CF-LOCK: × cada día del rango.
        groupId = grouped ? randomUUID() : null;
        ids = [];
        for (const w of win.windows) {
          for (const practitionerId of targets) {
            const row = await tx.timeBlock.create({
              data: {
                tenantId,
                practitionerId,
                locationId,
                roomId,
                startsAt: w.startsAt,
                endsAt: w.endsAt,
                allDay: input.allDay,
                reason: input.reason,
                groupId,
                createdById: actor.userId,
              },
              select: { id: true },
            });
            ids.push(row.id);
          }
        }
      }

      // 6. Turnos de debajo.
      const byId = new Map(affected.map((a) => [a.id, a]));
      const reason = `${roomId ? "Bloqueo de sala" : "Candado"} ${dayLockSpanText(win.dayKeys)}${input.reason ? `: ${input.reason}` : ""}`;
      // 6a. CF5 (D-CF5-9): las reservas en pasarela se anulan SIEMPRE, se elija mantener o cancelar (con «Mantener»
      //     seguían reteniendo el cupo y el webhook las confirmaba dentro del candado, F7). Un candado de sala no las
      //     marca (`paymentHold` null): no hay nada que anular. Las del pago en curso quedan y se vence su preferencia.
      const held = await cancelPaymentHoldsInTx(tx, {
        tenantId,
        holds: affected.filter((a) => a.paymentHold != null),
        reason,
        actorId: actor.userId,
      });
      const holdCancelled = new Set(held.cancelled.map((c) => c.id));
      const holdSkipped = new Set(held.skipped.map((s) => s.id));
      let restCancelled: CancelBookingsResult["cancelled"] = [];
      let restSkipped: CancelBookingsResult["skipped"] = [];
      let restChargeIds: string[] = [];
      if (input.bookingsDecision === "cancel") {
        // 6b. El resto, como siempre (H1: los que tienen cobro no se cancelan y vuelven en `skipped`). CF5 (D-CF5-16):
        //     con `liveCharges` el link de pago vivo de un turno cancelado se anula con él (`booking_cancelled`, como
        //     cancelar desde el drawer): si no, el paciente podía pagar un turno ya cancelado. Las reservas con el pago
        //     en curso entran acá y salen como `has-payment`.
        const rest = affected.filter((a) => !holdCancelled.has(a.id) && !holdSkipped.has(a.id));
        if (rest.length > 0) {
          const res = await cancelBookingsInTx(tx, {
            tenantId,
            bookingIds: rest.map((a) => a.id),
            reason,
            actorId: actor.userId,
            cancelSource: closeSourceFor("day-lock"),
            auditAction: "booking.cancel.dayLock",
            liveCharges: { cancelReason: "booking_cancelled" },
          });
          restCancelled = res.cancelled;
          restSkipped = res.skipped;
          restChargeIds = res.cancelledChargeIds;
        }
      }
      const allCancelled = [...held.cancelled, ...restCancelled];
      const cancelledIds = new Set(allCancelled.map((c) => c.id));
      // En el orden del preview (por hora), no en el de los lotes.
      const cancelled = affected.filter((a) => cancelledIds.has(a.id));
      const skipped: DayLockApplyData["skipped"] = [...held.skipped, ...restSkipped]
        .filter((s) => byId.has(s.id))
        .map((s) => ({ booking: byId.get(s.id)!, reason: s.reason }));
      const kept =
        input.bookingsDecision === "cancel" ? [] : affected.filter((a) => !cancelledIds.has(a.id) && !holdSkipped.has(a.id));
      // SV06b: refs del publish realtime armados con lo que devolvió
      // `cancelBookingsInTx` bajo lock (fechas `Date` y sala de la fila), no
      // con `DayLockAffected` (ISO, pensado para la UI, sin sala).
      const refs = cancelledRefs(allCancelled);
      return {
        kind: "ok",
        data: {
          ids,
          groupId,
          startsAt: win.startsAt.toISOString(),
          endsAt: win.endsAt.toISOString(),
          reused,
          decision: input.bookingsDecision,
          kept,
          cancelled,
          skipped,
          paymentHolds: { cancelled: held.cancelled.length, inFlight: held.inFlight },
        },
        refs,
        chargeIds: [...new Set([...held.chargeIds, ...restChargeIds])].sort(),
      };
    });
  } catch (e) {
    // BO3-F: el modo lectura / soporte sube al wrapper con su copy (no el genérico de acá).
    if (e instanceof ReadOnlyModeError) throw e;
    logger.error("dayLock.apply.failed", { err: e instanceof Error ? e.message : String(e) });
    return { ok: false, error: "No pudimos bloquear el día. No se cambió nada." };
  }
  if (out.kind === "error") return { ok: false, error: out.error };
  if (out.kind === "changed") {
    return {
      ok: false,
      changed: true,
      error: "La agenda cambió mientras decidías: revisá la lista actualizada de turnos.",
      affected: {
        dayKey: input.dayKey,
        endDayKey: win.dayKeys[win.dayKeys.length - 1],
        days: win.dayKeys.length,
        startsAt: win.startsAt.toISOString(),
        endsAt: win.endsAt.toISOString(),
        allDay: input.allDay,
        affected: out.affected,
      },
    };
  }

  const data = out.data;
  // CF5: vencer en MP las preferencias de las reservas anuladas / en curso y de los links anulados, antes que nada.
  await expireHoldPreferences(tenantId, out.chargeIds, "dayLock.apply");
  revalidatePath("/agenda");
  // SV06b: antes acá se revalidaban `bookingDays`/`dashboard` inline y no se
  // avisaba a nadie (§18.1: el candado era un write-path de Booking fuera del
  // hook). Ahora, después del commit:
  //   1. `afterBookingsCommitted` invalida `bookingDays` + `dashboard` (cancelar
  //      mueve los conteos y los días con turnos) y publica los cancelados con
  //      su sala. «Mantener» → `refs: []` → invalida igual pero NO publica
  //      turnos (SV-D12: ninguno cambió), salvo las reservas en pasarela que
  //      el candado anuló igual (CF5, D-CF5-9);
  //   2. `afterAvailabilityCommitted` avisa el bloqueo en sí (el día ya no
  //      ofrece slots). Un candado de varios profesionales, de "todos" o de
  //      sala va con `practitionerId: null`. No re-invalida `bookingDays`: ya
  //      lo hizo el paso 1 en este mismo request.
  //      CF-LOCK: un rango manda UNO solo con `day: null` («re-pedí lo que estés mirando»), como `emitAvailability`
  //      (FX1b, «1 commit = 1 POST»): uno por día eran hasta 31 POST a Broadcast por un clic.
  //   CF4: `by` = quién puso el candado; sin él no sale ningún push.
  await afterBookingsCommitted(tenantId, out.refs, {
    by: { userId: actor.userId ?? null, practitionerId: actor.practitionerId ?? null },
  });
  await afterAvailabilityCommitted(
    tenantId,
    { practitionerId: availabilityScopeOf(targets, roomId), day: win.dayKeys.length === 1 ? input.dayKey : null },
    { invalidateCaches: false }
  );
  return { ok: true, data };
}

/**
 * Desbloquear un día: soft-delete (`deletedAt`) de los bloqueos CONTENIDOS en
 * ese día AR del alcance (`practitionerId`: sus filas; null: todas las del
 * día). Un candado de RANGO (CF-LOCK) son filas de un día con el mismo
 * `groupId`, así que desbloquear un día quita SOLO ese día (decisión con
 * default de CF-LOCK: «me voy de vacaciones pero el miércoles atiendo»). Con
 * `groupId` («Quitar todo el bloqueo (lun 3 al vie 7)») quita todas las filas vivas
 * de ese grupo dentro del alcance, de todos sus días, si el grupo toca el día
 * pedido. No toca:
 *   - bloqueos de varios días (vacaciones): quitarlos desbloquearía también
 *     los otros días → se informan en `remaining` con `multiDay`;
 *   - visto desde un profesional, el bloqueo de "todos" (alcanza al resto del
 *     equipo) → se informa en `remaining`;
 *   - los no tildados (`blockIds`) → `remaining`.
 * Si algún bloqueo a borrar no es del actor (PRACTITIONER), no se borra
 * ninguno (`ForbiddenError`).
 */
// BO3-F: el cuerpo va en `removeDayLockImpl`; el wrapper convierte el ReadOnlyModeError (modo lectura / soporte)
// en `{ ok:false, error }` para que en prod Next no redacte el mensaje (lib/read-only-result.ts).
export async function removeDayLock(...args: Parameters<typeof removeDayLockImpl>): Promise<ActionResult<RemoveDayLockData>> {
  return withReadOnlyResult(() => removeDayLockImpl(...args));
}

async function removeDayLockImpl(raw: DayLockRemoveInput): Promise<ActionResult<RemoveDayLockData>> {
  const parsed = DayLockRemove.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: "Datos inválidos", fieldErrors: parsed.error.flatten().fieldErrors };
  }
  const { dayKey, practitionerId, blockIds, groupId } = parsed.data;
  const roomId = parsed.data.roomId ?? null;
  const { actor, caps } = await actorWithCaps();
  const tenantId = actor.tenantId;
  if (roomId) assertCanManageRoom(actor, caps);
  else assertCanManageTargets(caps, actor.practitionerId, [practitionerId]);
  const dayStart = arDayStart(dayKey);
  const dayEnd = new Date(dayStart.getTime() + DAY_MS);

  type TxOut =
    | { kind: "none" }
    | { kind: "forbidden" }
    | {
        kind: "ok";
        deletedIds: string[];
        remaining: RemoveDayLockData["remaining"];
        /** Días AR de lo borrado (para el aviso realtime de un grupo: `day: null` si son varios). */
        days: string[];
      };
  let out: TxOut;
  try {
    out = await runWithRls(tenantId, async (tx): Promise<TxOut> => {
      if (groupId) {
        // CF-LOCK «Quitar todo el bloqueo»: el grupo en el alcance del pedido (mismo filtro sala / no-sala y de
        // profesional que el desbloqueo por día). Tiene que tocar el día desde el que se pidió.
        const rows = await tx.timeBlock.findMany({
          where: {
            tenantId,
            deletedAt: null,
            groupId,
            ...(roomId ? { roomId } : NOT_ROOM_BLOCK),
            ...(practitionerId ? { practitionerId } : {}),
          },
          orderBy: [{ startsAt: "asc" }, { id: "asc" }],
        });
        if (!rows.some((b) => b.startsAt.getTime() < dayEnd.getTime() && b.endsAt.getTime() > dayStart.getTime())) {
          return { kind: "none" };
        }
        // Todas o ninguna (como `deleteTimeBlock`): un grupo con una fila ajena no se borra a medias.
        if (rows.some((b) => !canManageBlocksFor(caps, actor.practitionerId, b.practitionerId))) {
          return { kind: "forbidden" };
        }
        const deletedIds = rows.map((b) => b.id);
        await tx.timeBlock.updateMany({
          where: { tenantId, id: { in: deletedIds }, deletedAt: null },
          // BC4 (M34): quién lo quitó, en el mismo update.
          data: { deletedAt: new Date(), deletedByUserId: actor.userId },
        });
        // Lo que sigue tocando el día pedido (otros bloqueos, no del grupo).
        const remaining = await tx.timeBlock.findMany({
          where: {
            tenantId,
            deletedAt: null,
            startsAt: { lt: dayEnd },
            endsAt: { gt: dayStart },
            ...(roomId ? { roomId } : NOT_ROOM_BLOCK),
            ...(practitionerId ? { OR: [{ practitionerId }, { practitionerId: null }] } : {}),
          },
          orderBy: [{ startsAt: "asc" }, { id: "asc" }],
        });
        return {
          kind: "ok",
          deletedIds,
          remaining: remaining.map((b) => ({
            ...toRow(b),
            multiDay: b.startsAt.getTime() < dayStart.getTime() || b.endsAt.getTime() > dayEnd.getTime(),
          })),
          days: [...new Set(rows.map((b) => dayKeyOf(b.startsAt)))],
        };
      }
      const touching = await tx.timeBlock.findMany({
        where: {
          tenantId,
          deletedAt: null,
          startsAt: { lt: dayEnd },
          endsAt: { gt: dayStart },
          // SR-B: o ESA sala, o nada de salas (no son de la agenda de nadie).
          ...(roomId ? { roomId } : NOT_ROOM_BLOCK),
          ...(practitionerId ? { OR: [{ practitionerId }, { practitionerId: null }] } : {}),
        },
        orderBy: [{ startsAt: "asc" }, { id: "asc" }],
      });
      if (touching.length === 0) return { kind: "none" };
      const pick = blockIds ? new Set(blockIds) : null;
      const isMultiDay = (b: { startsAt: Date; endsAt: Date }) =>
        b.startsAt.getTime() < dayStart.getTime() || b.endsAt.getTime() > dayEnd.getTime();
      const toDelete = touching.filter(
        (b) =>
          !isMultiDay(b) &&
          (practitionerId === null || b.practitionerId === practitionerId) &&
          (pick === null || pick.has(b.id))
      );
      if (toDelete.some((b) => !canManageBlocksFor(caps, actor.practitionerId, b.practitionerId))) {
        return { kind: "forbidden" };
      }
      const deletedIds = toDelete.map((b) => b.id);
      if (deletedIds.length) {
        await tx.timeBlock.updateMany({
          where: { tenantId, id: { in: deletedIds }, deletedAt: null },
          // BC4 (M34): quién lo quitó, en el mismo update.
          data: { deletedAt: new Date(), deletedByUserId: actor.userId },
        });
      }
      const gone = new Set(deletedIds);
      const remaining = touching
        .filter((b) => !gone.has(b.id))
        .map((b) => ({ ...toRow(b), multiDay: isMultiDay(b) }));
      return { kind: "ok", deletedIds, remaining, days: [dayKey] };
    });
  } catch (e) {
    // BO3-F: el modo lectura / soporte sube al wrapper con su copy (no el genérico de acá).
    if (e instanceof ReadOnlyModeError) throw e;
    logger.error("dayLock.remove.failed", { err: e instanceof Error ? e.message : String(e) });
    return { ok: false, error: "No pudimos desbloquear el día." };
  }
  if (out.kind === "none") return { ok: false, error: "Ese día no tiene bloqueos." };
  if (out.kind === "forbidden") throw new ForbiddenError(FORBIDDEN_DELETE);

  if (out.deletedIds.length) {
    revalidatePath("/agenda");
    // SV06b: desbloquear devuelve los slots del día. Solo si se borró algo: sin
    // cambios no hay nada que avisar. Alcance = el pedido (sala → null).
    // CF-LOCK: quitar un grupo de varios días → uno solo con `day: null` (FX1b).
    await afterAvailabilityCommitted(tenantId, {
      practitionerId: roomId ? null : practitionerId,
      day: out.days.length === 1 ? out.days[0] : null,
    });
  }
  return { ok: true, data: { deleted: out.deletedIds.length, remaining: out.remaining } };
}

/**
 * CF-LOCK: cuántos días AR tiene cada bloqueo de rango (grupo), para que el diálogo ofrezca «Quitar todo el bloqueo
 * (N días)» desde cualquiera de sus días. El diálogo solo conoce los bloqueos de la ventana que mira la agenda; el
 * grupo puede seguir fuera de ella. Solo lectura: mismo permiso que `listTimeBlocks` (`agenda.viewAll`), `where
 * tenantId` a mano (BYPASSRLS en prod) y solo grupos de más de un día (uno de varios profesionales en un día no es
 * un rango). Las filas de sala cuentan también: un bloqueo de sala de varios días se quita igual.
 */
export async function dayLockGroupSpans(raw: DayLockGroupSpansInput): Promise<ActionResult<DayLockGroupSpan[]>> {
  const { actor } = await requireCapability("agenda.viewAll", VIEW_MSG);
  const parsed = DayLockGroupSpansQuery.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Datos inválidos" };
  const tenantId = actor.tenantId;
  const rows = await runWithRls(tenantId, (tx) =>
    tx.timeBlock.findMany({
      where: { tenantId, deletedAt: null, groupId: { in: [...new Set(parsed.data.groupIds)] } },
      select: { groupId: true, startsAt: true },
    })
  );
  const byGroup = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!r.groupId) continue;
    const days = byGroup.get(r.groupId) ?? new Set<string>();
    days.add(dayKeyOf(r.startsAt));
    byGroup.set(r.groupId, days);
  }
  const data: DayLockGroupSpan[] = [];
  for (const [groupId, days] of byGroup) {
    if (days.size < 2) continue;
    const sorted = [...days].sort();
    data.push({ groupId, firstDayKey: sorted[0], lastDayKey: sorted[sorted.length - 1], days: sorted.length });
  }
  data.sort((a, b) => a.groupId.localeCompare(b.groupId));
  return { ok: true, data };
}

// ─────────────────────────────────────────────────────────────────────────────
// BC4 · Archivados (§A-11, D-ARC-11): restaurar un bloqueo quitado
// ─────────────────────────────────────────────────────────────────────────────

const RESTORE_BLOCK_EXPIRED = "Ya pasó: no hace falta restaurarlo.";
const RESTORE_BLOCK_FORBIDDEN = "No tenés permiso para restaurar este bloqueo.";
const RestoreTimeBlockInput = z
  .object({
    id: z.string().trim().min(1).max(64),
    expectedDeletedAt: z.string().datetime({ offset: true }).nullish(),
  })
  .strict();

/** «Hay N turnos en ese horario: siguen como están.» (§A-11: el aviso cuenta los vivos que se superponen). */
function restoredOverlapNotice(n: number): string | undefined {
  if (n === 0) return undefined;
  return n === 1
    ? "Hay 1 turno en ese horario: sigue como está."
    : `Hay ${n} turnos en ese horario: siguen como están.`;
}

/**
 * BC4 (§A-11, C-ARC2): devuelve un bloqueo quitado. Lo llama el área de Archivados (`lib/archived/time-block.ts`).
 *   - El id puede ser el de CUALQUIER fila del grupo: se restaura la QUITA entera (mismo `groupId` y mismo `deletedAt`:
 *     `deleteTimeBlock`, `removeDayLock` y `archiveRoom` estampan un solo instante por operación). Un día que se
 *     desbloqueó suelto antes («el miércoles atiendo») tiene otro `deletedAt` y no vuelve con el resto.
 *   - Solo las filas que terminan en el futuro; si no queda ninguna → «Ya pasó: no hace falta restaurarlo.».
 *   - Permiso: el de quitar (`canManageBlocksFor`, todas o ninguna); un bloqueo de sala, además el módulo `salas`.
 *   - Locks y validación del alta (`createTimeBlock`): cupo del alcance → sala → sedes compartido, y la sede y la sala
 *     tienen que seguir activas (un bloqueo que quitó `archiveRoom` no revive sobre una sala archivada).
 *   - NO cancela turnos: avisa cuántos vivos quedan debajo. Si hay reservas del turnero pagándose debajo, NO restaura
 *     (el alta las anularía; desde Archivados no hay paso de confirmar): se rechaza con el conteo.
 *   - Un UPDATE con CAS (`deletedAt` = el de la quita) que limpia `deletedAt` y `deletedByUserId`, y
 *     `timeBlock.restore` en la misma tx (C-ARC7: ids y conteos). Quitar sigue sin audit (PL-A2, §20.5.9).
 */
export async function restoreTimeBlock(
  raw: z.input<typeof RestoreTimeBlockInput>
): Promise<ActionResult<{ restored: number; notice?: string }>> {
  return withReadOnlyResult(() => restoreTimeBlockImpl(raw));
}

async function restoreTimeBlockImpl(
  raw: z.input<typeof RestoreTimeBlockInput>
): Promise<ActionResult<{ restored: number; notice?: string }>> {
  const parsed = RestoreTimeBlockInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Datos inválidos." };
  const { actor, caps } = await actorWithCaps();
  const tenantId = actor.tenantId;
  const now = new Date();

  type TxOut =
    | { kind: "error"; error: string }
    | {
        kind: "ok";
        ids: string[];
        scope: string | null;
        startsAt: Date;
        endsAt: Date;
        overlapping: number;
      };
  let out: TxOut;
  try {
    out = await runWithRls(tenantId, async (tx): Promise<TxOut> => {
      const ref = await tx.timeBlock.findFirst({
        where: { id: parsed.data.id, tenantId, deletedAt: { not: null } },
        select: { id: true, groupId: true, deletedAt: true },
      });
      if (!ref) return { kind: "error", error: "No lo encontramos en Archivados. Puede que ya lo hayan restaurado." };
      const expected = parsed.data.expectedDeletedAt ? new Date(parsed.data.expectedDeletedAt) : null;
      if (expected && expected.getTime() !== ref.deletedAt!.getTime()) {
        return { kind: "error", error: "Alguien lo cambió mientras mirabas. Volvé a abrir Archivados." };
      }
      const all = await tx.timeBlock.findMany({
        where: { tenantId, deletedAt: ref.deletedAt, ...(ref.groupId ? { groupId: ref.groupId } : { id: ref.id }) },
        orderBy: [{ startsAt: "asc" }, { id: "asc" }],
      });
      const rows = all.filter((b) => b.endsAt.getTime() > now.getTime());
      if (rows.length === 0) return { kind: "error", error: RESTORE_BLOCK_EXPIRED };

      const roomRows = rows.filter((b) => b.roomId);
      const pracRows = rows.filter((b) => !b.roomId);
      if (roomRows.length > 0 && (!roomsEnabled(actor.entitlements) || !canManageBlocksFor(caps, actor.practitionerId, null))) {
        return { kind: "error", error: RESTORE_BLOCK_FORBIDDEN };
      }
      if (pracRows.some((b) => !canManageBlocksFor(caps, actor.practitionerId, b.practitionerId))) {
        return { kind: "error", error: RESTORE_BLOCK_FORBIDDEN };
      }

      const startsAt = new Date(Math.min(...rows.map((b) => b.startsAt.getTime())));
      const endsAt = new Date(Math.max(...rows.map((b) => b.endsAt.getTime())));
      const lastInstant = (b: { startsAt: Date; endsAt: Date }) =>
        new Date(Math.max(b.startsAt.getTime(), b.endsAt.getTime() - 1));
      const pracIds = [...new Set(pracRows.flatMap((b) => (b.practitionerId ? [b.practitionerId] : [])))];
      const forAll = pracRows.some((b) => b.practitionerId === null);

      // Orden del alta (C2 1b): cupo → sala → sedes.
      if (pracRows.length > 0) {
        await lockCapacityScopeInTx(tx, {
          tenantId,
          practitionerIds: forAll
            ? (await tx.practitioner.findMany({ where: { tenantId }, select: { id: true } })).map((p) => p.id)
            : pracIds,
          dayKeys: [...new Set(pracRows.flatMap((b) => dayKeyRange(dayKeyOf(b.startsAt), dayKeyOf(lastInstant(b)))))].sort(),
        });
      }
      const roomIds = [...new Set(roomRows.map((b) => b.roomId!))];
      for (const roomId of roomIds) {
        const mine = roomRows.filter((b) => b.roomId === roomId);
        const room = await lockAndCheckRoom(tx, {
          tenantId,
          roomId,
          locationId: mine[0].locationId,
          start: new Date(Math.min(...mine.map((b) => b.startsAt.getTime()))),
          end: new Date(Math.max(...mine.map((b) => b.endsAt.getTime()))),
        });
        if (!room.ok) return { kind: "error", error: room.error };
      }
      const locationIds = [...new Set(pracRows.flatMap((b) => (b.locationId ? [b.locationId] : [])))];
      let locationIsPrimary = false;
      for (const locationId of locationIds) {
        const loc = await lockAndCheckLocation(tx, tenantId, locationId);
        if (!loc.ok) return { kind: "error", error: loc.error };
        locationIsPrimary = loc.isPrimary;
      }

      // Lo que queda debajo (solo lectura): los turnos vivos se avisan; las reservas en pasarela frenan.
      const hit: DayLockAffected[] = [];
      if (pracRows.length > 0) {
        hit.push(
          ...(await findAffectedBookings(tx, {
            tenantId,
            startsAt,
            endsAt,
            windows: pracRows.map((b) => ({ startsAt: b.startsAt, endsAt: b.endsAt })),
            practitionerIds: forAll ? null : pracIds,
            locationId: locationIds.length === 1 ? locationIds[0] : null,
            locationIsPrimary,
            now,
          }))
        );
      }
      for (const roomId of roomIds) {
        hit.push(
          ...(await findAffectedBookings(tx, {
            tenantId,
            startsAt,
            endsAt,
            windows: roomRows.filter((b) => b.roomId === roomId).map((b) => ({ startsAt: b.startsAt, endsAt: b.endsAt })),
            practitionerIds: null,
            locationId: null,
            locationIsPrimary: false,
            roomId,
            now,
          }))
        );
      }
      const holds = hit.filter((b) => b.paymentHold != null).length;
      if (holds > 0) {
        return {
          kind: "error",
          error: `Hay ${holds} ${holds === 1 ? "reserva online pagándose" : "reservas online pagándose"} en ese horario: no lo restauramos para no anularlas. Creá el bloqueo de nuevo desde la agenda.`,
        };
      }

      const ids = rows.map((b) => b.id);
      const back = await tx.timeBlock.updateMany({
        where: { tenantId, id: { in: ids }, deletedAt: ref.deletedAt },
        data: { deletedAt: null, deletedByUserId: null },
      });
      if (back.count !== ids.length) throw new StaleRestore();
      await auditArchiveInTx(tx, {
        tenantId,
        actorId: actor.userId,
        kind: "timeBlock",
        id: ref.id,
        action: "restore",
        payload: { count: ids.length, ...(ref.groupId ? { via: "group" as const, groupId: ref.groupId } : {}) },
      });
      return {
        kind: "ok",
        ids,
        scope: availabilityScopeOf(
          rows.map((b) => b.practitionerId),
          roomRows[0]?.roomId ?? null
        ),
        startsAt,
        endsAt,
        overlapping: new Set(hit.map((b) => b.id)).size,
      };
    });
  } catch (e) {
    if (e instanceof ReadOnlyModeError) throw e;
    if (e instanceof StaleRestore) {
      return { ok: false, error: "Alguien lo cambió mientras mirabas. Volvé a abrir Archivados." };
    }
    logger.error("timeBlock.restore.failed", { err: e instanceof Error ? e.message : String(e) });
    return { ok: false, error: "No pudimos restaurar el bloqueo." };
  }
  if (out.kind === "error") return { ok: false, error: out.error };

  revalidatePath("/agenda");
  // SV06b: restaurar vuelve a sacar esos slots (como crear el bloqueo).
  await emitAvailability(tenantId, out.scope, out.startsAt, out.endsAt);
  const notice = restoredOverlapNotice(out.overlapping);
  return { ok: true, data: { restored: out.ids.length, ...(notice ? { notice } : {}) } };
}

/** El CAS de restaurar no tocó todas las filas (otra pestaña restauró una en el medio): se revierte la tx entera. */
class StaleRestore extends Error {}
