import "server-only";
import type { DbClient } from "@/lib/rls";
import { lockCapacityMany, type CapacityLockKey } from "@/lib/booking-cap-lock";
import { liveBlocksInTx } from "@/lib/bookings-core";
import { ExceptionRangesJson } from "@/lib/availability-loader";
import { dayKeyOf, dbDateToDayKey } from "@/lib/availability/day";
import { NO_LOCATION_ID, type ScheduleExceptionInput, type ScheduleExceptionKind } from "@/lib/availability/types";
import { slotBlockedVerdict, type SlotBlockedVerdict } from "@/lib/slot-holds-logic";

/**
 * Reservas en pasarela frente a bloqueos — piezas server-only (CF5, sesión HOLD; diseño `wip-20/cf5-design-mon.md`
 * §3.2). Las usan los flujos de bloqueo (BLK: `createTimeBlock` / `applyDayLock`; EXC: `upsertException`), el webhook
 * de MP (MPW: respaldo de la confirmación) y el reintento del paciente (PUB). La parte pura y el porqué están en
 * `lib/slot-holds-logic.ts`.
 *
 * Ninguna valida authz: son internos con el `tenantId` del caller, que ya pasó por `getActor` (o es una superficie sin
 * Actor: webhook / turnero). Todas filtran `tenantId` a mano: en prod la conexión tiene BYPASSRLS.
 */

/**
 * Locks de cupo (`lib/booking-cap-lock.ts`) de TODO el alcance de un bloqueo: cada (profesional, servicio del tenant,
 * día AR), la misma clave que toman create/update/batch de la agenda, el submit del turnero y el webhook ANTES de
 * contar y escribir. Con esto un bloqueo y una confirmación de MP sobre el mismo día se serializan: o el webhook
 * confirma primero y el bloqueo ve el turno como afectado, o el bloqueo commitea primero y el webhook lo ve (C2 (1e):
 * cap → [sala] → sedes compartido → Booking → OnlineCharge).
 *
 * Copia LITERAL de `lockCapacityScope` de `lib/time-blocks.ts` (~:282-299, CF-LOCK): ese archivo es de BLK en MON-W2,
 * que lo reemplaza por este helper (handoff en `wip-20/cf5-handoffs.md` «CF5-HOLD»). Lo necesita también
 * `upsertException` (EXC), que hoy no toma ningún lock de cupo (F8) y por eso no se serializaba con el webhook.
 *
 * Orden fijo (profesional, servicio, día) por `orderedCapacityLockKeys` dentro de `lockCapacityMany`: una sola
 * sentencia, dedup incluido, espera en la primera ocupada sin tener tomadas las siguientes. Costo: 1 sentencia de
 * servicios + 1 de locks.
 */
export async function lockCapacityScopeInTx(
  tx: DbClient,
  o: { tenantId: string; practitionerIds: string[]; dayKeys: string[] }
): Promise<void> {
  const serviceIds = (await tx.service.findMany({ where: { tenantId: o.tenantId }, select: { id: true } })).map(
    (x) => x.id
  );
  const keys: CapacityLockKey[] = [];
  for (const practitionerId of o.practitionerIds) {
    for (const serviceId of serviceIds) {
      for (const dayKey of o.dayKeys) keys.push({ tenantId: o.tenantId, practitionerId, serviceId, dayKey });
    }
  }
  await lockCapacityMany(tx, keys);
}

type ExceptionRow = {
  primaryLocationId: string | null;
  id: string | null;
  practitionerId: string | null;
  date: Date | null;
  kind: ScheduleExceptionKind | null;
  ranges: unknown;
  reason: string | null;
};

/**
 * ¿Un bloqueo o una excepción tapa este turno? (`slotBlockedVerdict`, D-CF5-11: TimeBlock + ScheduleException CLOSED /
 * CUSTOM_HOURS; la plantilla semanal no). Lo llama el caller CON los locks de cupo tomados (si no, no protege nada).
 *
 * 2 sentencias, medidas en `[CF5-HOLD3]`:
 *   1. `liveBlocksInTx` (`lib/bookings-core.ts`): bloqueos vivos del profesional o de todos en los días AR del turno,
 *      SIN los de sala (`roomId: null`; un bloqueo de sala no saca el horario al profesional, D-CF5-9). La misma
 *      lectura que createBooking y la confirmación tardía.
 *   2. Las excepciones de esos días (del profesional o de todo el consultorio) + la sede principal en la MISMA fila
 *      (LEFT JOIN desde una fila fija: sin excepciones igual vuelve la sede). La sede principal resuelve el null de la
 *      base («principal») igual que el loader (`resolveLocation`): sin eso, un turno en la principal (locationId null)
 *      se tomaría como «sede desconocida» y un bloqueo de OTRA sede lo anularía.
 *
 * Las franjas de CUSTOM_HOURS se leen con `ExceptionRangesJson` del loader: JSON roto ⇒ día sin franjas (cerrar de
 * más es recuperable; abrir de más da turnos que no se pueden atender).
 */
export async function slotBlockedInTx(
  tx: DbClient,
  o: { tenantId: string; practitionerId: string; locationId: string | null; start: Date; end: Date }
): Promise<SlotBlockedVerdict> {
  const blocks = await liveBlocksInTx(tx, o);
  const from = dayKeyOf(o.start);
  const to = dayKeyOf(new Date(Math.max(o.start.getTime(), o.end.getTime() - 1)));
  const rows = await tx.$queryRaw<ExceptionRow[]>`
    SELECT p."primaryLocationId", e."id", e."practitionerId", e."date", e."kind"::text AS "kind", e."ranges", e."reason"
      FROM (SELECT (SELECT l."id" FROM "Location" l
                     WHERE l."tenantId" = ${o.tenantId} AND l."isPrimary"
                     ORDER BY l."id" LIMIT 1) AS "primaryLocationId") p
      LEFT JOIN "ScheduleException" e
        ON e."tenantId" = ${o.tenantId}
       AND e."date" BETWEEN ${from}::date AND ${to}::date
       AND (e."practitionerId" IS NULL OR e."practitionerId" = ${o.practitionerId})
       AND e."archivedAt" IS NULL -- BC4 C-ARC4 (c): una excepción archivada no cierra el día (W2-REV, ARC-AG-H4)
     ORDER BY e."id"`;
  const primaryLocationId = rows[0]?.primaryLocationId ?? null;
  const resolveLocation = (id: string | null | undefined): string => id ?? primaryLocationId ?? NO_LOCATION_ID;

  const exceptions: ScheduleExceptionInput[] = [];
  for (const e of rows) {
    if (e.id == null || e.date == null || e.kind == null) continue; // la fila del LEFT JOIN sin excepciones
    let ranges: ScheduleExceptionInput["ranges"] = null;
    if (e.kind === "CUSTOM_HOURS") {
      const parsed = ExceptionRangesJson.safeParse(e.ranges);
      ranges = parsed.success
        ? parsed.data
            .filter((r) => r.startMin < r.endMin)
            .map((r) => ({ startMin: r.startMin, endMin: r.endMin, locationId: resolveLocation(r.locationId) }))
        : [];
    }
    exceptions.push({
      id: e.id,
      practitionerId: e.practitionerId,
      date: dbDateToDayKey(e.date),
      kind: e.kind,
      ranges,
      reason: e.reason,
    });
  }

  return slotBlockedVerdict({
    practitionerId: o.practitionerId,
    locationId: resolveLocation(o.locationId),
    start: o.start,
    end: o.end,
    blocks,
    exceptions,
  });
}

/**
 * Cobros del turnero de estas reservas que todavía pueden pagarse por su preferencia (ACTIVE o AUTHORIZED): los que el
 * caller vence en Mercado Pago DESPUÉS del COMMIT (`expirePreferencesBestEffort`), tanto los que se anularon con la
 * reserva como los de un pago en curso que no se pudo anular (D-CF5-9). Llamarlo ANTES de `cancelBookingsInTx` con
 * `liveCharges` (después los anulados ya son CANCELLED y no vuelven), o sumarle sus `cancelledChargeIds`.
 * 1 sentencia (0 sin ids). Ids ordenados.
 */
export async function holdChargeIdsInTx(
  tx: DbClient,
  o: { tenantId: string; bookingIds: string[] }
): Promise<string[]> {
  const ids = [...new Set(o.bookingIds)];
  if (ids.length === 0) return [];
  const rows = await tx.onlineCharge.findMany({
    where: {
      tenantId: o.tenantId,
      bookingId: { in: ids },
      origin: "TURNERO",
      status: { in: ["ACTIVE", "AUTHORIZED"] },
    },
    select: { id: true },
    orderBy: { id: "asc" },
  });
  return rows.map((r) => r.id);
}
