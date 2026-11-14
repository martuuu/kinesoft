"use server";

/**
 * Franjas semanales por profesional y excepciones por día (B2.4a CFG-api-1,
 * B-pre). Tablas de `agenda_foundations`: `PractitionerSchedule` y
 * `ScheduleException`. Las consume el motor de disponibilidad vía
 * `lib/availability-loader.ts`; acá solo se configuran.
 *
 * Authz: leer = la propia o `agenda.viewAll`; escribir la semana y las excepciones de un profesional = el PROPIO
 * profesional o `schedule.configure` («Configuración»). Hasta CF2 escribir era solo `schedule.configure`; CF3 (AU-S,
 * D-CF3-7, decisión de Martin del 04-nov) le devuelve al profesional su semana y sus vacaciones desde «Mi agenda», con
 * los MISMOS validadores (sedes del tenant, salas, choque de sala con otros profesionales). Gate y validación en la tx:
 * `lib/practitioner-self-scope.ts`. Siguen del consultorio (solo `schedule.configure`): las excepciones de TODO el
 * consultorio (`practitionerId` null), el tope de turnos por intervalo y las reglas de agenda (pasos).
 *
 * Audit (`auditInTx`, en la tx del write): solo el camino propio (`via: "self"`: la superficie nueva, alguien sin
 * «Configuración» abre o cierra disponibilidad del turnero). Por «Configuración» sigue sin audit: horarios son ruido
 * operativo del recorte PL-A (§20.5.9).
 *
 * Tenant: `where: { tenantId }` a mano en cada query (BYPASSRLS en prod) y
 * los ids de entrada (profesional, sede) se validan contra el tenant DENTRO
 * de la tx que escribe: las FK saltean RLS, así que sin esto se podría colgar
 * una franja de la sede de otro consultorio.
 *
 * Concurrencia:
 *   • Guardar la semana es un REEMPLAZO ATÓMICO (deleteMany + createMany en una
 *     tx) con optimistic lock opcional: `version` = ISO del último `updatedAt`
 *     de las franjas del profesional (null = no tenía). Advisory lock por
 *     profesional para que dos guardados no se intercalen entre el chequeo de
 *     versión y el reemplazo.
 *   • Las escrituras que referencian sedes toman COMPARTIDO el lock de sedes
 *     del tenant (`lib/locations.ts` lo toma exclusivo al archivar): una
 *     franja nueva no puede caer en una sede que se está archivando.
 *
 * Fechas: `ScheduleException.date` es `@db.Date` → DayKey con
 * `dayKeyToDbDate`/`dbDateToDayKey` de `lib/schedule-validate.ts` (etiqueta de
 * día por UTC, ver ahí por qué). "Hoy" siempre con `toARDateKey`.
 *
 * Salas (PL-2f, C-PL1, PL-D7): la sala por franja es del módulo `salas` (Clínica / Libre). Sin él, una sala NUEVA
 * en una franja o excepción → `ForbiddenError(MODULE_DENIED_COPY.salas)`; la sala que la franja/excepción YA tenía
 * (cargada en Clínica, ahora «dormida») se conserva tal cual al guardar, sin validarla ni chequear choques: el
 * editor la reenvía sin mostrarla, y borrarla en cada guardado sería perder el dato que vuelve al subir de plan.
 */
import { displayMemberName } from "@/lib/display-name";
import { withSupportWritable } from "@/lib/support-writable";
import { readOnlyFailure, withReadOnlyResult } from "@/lib/read-only-result";
import { revalidatePath } from "next/cache";
import { Prisma } from "@prisma/client";
import { runWithRls, type DbClient } from "@/lib/rls";
import { capabilitiesForActor, requireCapability } from "@/lib/authz";
import { ForbiddenError } from "@/lib/session";
import { MODULE_DENIED_COPY, roomsEnabled } from "@/lib/tenant-modules";
import { logger } from "@/lib/logger";
import { toARDateKey } from "@/lib/datetime-ar";
// Lock compartido de sedes (ver cabecera); módulo único desde el integrador B2.
import { lockTenantLocationsShared } from "@/lib/location-lock";
import {
  dayKeyDiff,
  dayKeyToDbDate,
  dbDateToDayKey,
  rangeErrorsToFieldErrors,
  summarizeWeek,
  validateDayRanges,
  validateWeekRanges,
  type RangeRowError,
} from "@/lib/schedule-validate";
import {
  dayKeyShortLabel,
  effectiveRoomRowsOn,
  formatClock,
  roomConflictsToRowErrors,
  roomScheduleConflicts,
  type RoomUsageRow,
} from "@/lib/room-schedule-validate";
import { BAD_ROOM_ERROR } from "@/lib/bookings-constants";
import { dayWindow, dowOfDayKey } from "@/lib/availability/day";
import {
  EntityId,
  ExceptionHoldsOptionsSchema,
  ExceptionRangeInput,
  MAX_EXCEPTION_WINDOW_DAYS,
  SaveWeekInput,
  UpsertExceptionInput,
  type ExceptionHoldConfirm,
  type ExceptionHoldsDone,
  type ExceptionHoldsOptions,
  type ExceptionPaymentHold,
  type PractitionerScheduleSummaryRow,
  type PractitionerScheduleView,
  type ScheduleExceptionRow,
  type UpsertExceptionRaw,
} from "@/lib/practitioner-schedule-schemas";
import {
  FALLBACK_WORKING_DOWS,
  NO_LOCATION_ID,
  type DayKey,
  type ScheduleExceptionInput,
  type ScheduleRange,
} from "@/lib/availability/types";
// CF5 EXC (D-CF5-9): reservas en pasarela frente a un día cerrado / horario especial (ver «Excepciones por día»).
import { ExceptionRangesJson } from "@/lib/availability-loader";
import { holdChargeIdsInTx, lockCapacityScopeInTx } from "@/lib/slot-holds-internal";
import { paymentHoldKind, slotBlockedVerdict } from "@/lib/slot-holds-logic";
import { cancelBookingsInTx } from "@/lib/bookings-cancel-internal";
import { closeSourceFor } from "@/lib/booking-close-logic";
import { afterBookingsCommitted, type BookingChangeRef } from "@/lib/booking-events-internal";
import { expirePreferencesBestEffort } from "@/lib/mp-connect/account-client";
import { ONLINE_PAYMENTS_AUDIT } from "@/lib/online-payments-types";
import { HOLDS_COPY } from "@/lib/online-payments-copy";
import type { ActionResult } from "@/lib/validation";
import { bookablePractitionerWhere, isActorPractitioner } from "@/lib/practitioner-scope";
import { auditInTx } from "@/lib/audit";
import { getActor, type Actor } from "@/lib/session";
// BC4 (C-ARC1): archivar y restaurar solo con estos helpers (sello, CAS y audit en la tx del write).
import { archiveStamp, auditArchiveInTx, restoreStamp } from "@/lib/archive-internal";
import { ARCHIVE_COPY, type ArchiveDone } from "@/lib/archive-types";
import {
  assertSelfOrAgendaViewAll,
  assertSelfOrScheduleConfigure,
  writablePractitionerWhere,
  type SelfScopeVia,
} from "@/lib/practitioner-self-scope";
import { parsePractitionerBookingCap, type BookingCapMode } from "@/lib/booking-cap-config";
import { parsePractitionerAgendaRules, type PractitionerAgendaRulesWrite } from "@/lib/agenda-rules-config";
import { z } from "zod";

// CF3 AU-S: el profesional ya edita lo suyo; esto es para lo ajeno (sin «OWNER/ADMIN», que es jerga).
const SELF_WRITE_MSG = "Solo podés cambiar tu propia agenda. Para la de otro profesional o la de todo el consultorio hace falta el permiso «Configuración».";
const READ_MSG = "No tenés permiso para ver la agenda del consultorio.";
const EXCEPTION_RANGE_MSG = `Revisá el rango de fechas: «desde» no puede ser posterior a «hasta» y el rango abarca como mucho ${MAX_EXCEPTION_WINDOW_DAYS} días.`;
// T3c-1s: también para un profesional suspendido o deshabilitado en las escrituras (`findBookablePractitioner`): mismo
// copy que el de otro consultorio, así un id ajeno no se distingue de uno inactivo (y no cambia el contrato IDOR).
const PRAC_NOT_FOUND = "Profesional no encontrado.";
const TENANT_WIDE_ROOM_ERROR =
  "Un horario especial de todo el consultorio no lleva sala. Asignala en el horario especial de cada profesional.";

// ─────────────────────────────────────────────────────────────────────────────
// Internos (no exportados: un "use server" solo exporta actions)
// ─────────────────────────────────────────────────────────────────────────────

async function lockKey(tx: DbClient, key: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
}

/** Lectura: cualquier profesional del tenant (ver la semana de alguien suspendido no escribe nada). */
async function findPractitioner(tx: DbClient, tenantId: string, id: string) {
  return tx.practitioner.findFirst({ where: { id, tenantId }, select: { id: true } });
}

/**
 * Escritura (franjas y excepciones): el profesional tiene que ser RESERVABLE (T3c-1s, AS-1s, §23.2). Antes alcanzaba
 * con que fuera del tenant, así que se le cargaban horarios a un suspendido, a un deshabilitado en Plataforma o a la
 * Secretaria con su fila `Practitioner` vieja: disponibilidad para alguien a quien el motor nunca le ofrece turnos.
 * Mismo EXISTS en la misma sentencia (0 statements nuevos).
 */
async function findBookablePractitioner(
  tx: DbClient,
  actor: { tenantId: string; userId: string; practitionerId: string | null },
  id: string,
  via: SelfScopeVia
) {
  // CF3 AU-S: con `via: "self"` además del usuario del actor (`writablePractitionerWhere`); misma sentencia.
  return tx.practitioner.findFirst({ where: writablePractitionerWhere(actor, id, via), select: { id: true } });
}

/** Ids de sedes ACTIVAS del tenant dentro de `ids`. */
async function activeLocationSet(tx: DbClient, tenantId: string, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await tx.location.findMany({
    where: { tenantId, active: true, id: { in: [...new Set(ids)] } },
    select: { id: true },
  });
  return new Set(rows.map((r) => r.id));
}

async function tenantHours(tx: DbClient, tenantId: string) {
  const t = await tx.tenant.findFirst({
    where: { id: tenantId },
    select: { businessHoursStart: true, businessHoursEnd: true },
  });
  return {
    startMin: (t?.businessHoursStart ?? 8) * 60,
    endMin: (t?.businessHoursEnd ?? 19) * 60,
  };
}

/**
 * `tenantHours` + "¿el consultorio tiene alguna sala activa?" en UNA sentencia
 * (el `_count` de Prisma va como subconsulta agregada del mismo SELECT).
 *
 * SRZ (FX1): `getPractitionerSchedule` corría `loadRoomUsage` siempre, +1 query
 * aunque el consultorio no tuviera salas (revisión (a) de SR). Con esto, un
 * consultorio sin salas lee lo mismo que antes de SR (0 sentencias nuevas) y
 * uno con salas paga solo la de `roomUsage`. Una sala ARCHIVADA no cuenta:
 * `archiveRoom` se niega mientras haya franjas vigentes en ella (SR-D8) y
 * `loadRoomUsage` solo trae vigentes, así que no habría nada que mostrar.
 */
async function tenantHoursAndRooms(tx: DbClient, tenantId: string) {
  const t = await tx.tenant.findFirst({
    where: { id: tenantId },
    select: {
      businessHoursStart: true,
      businessHoursEnd: true,
      _count: { select: { rooms: { where: { tenantId, active: true } } } },
    },
  });
  return {
    hours: {
      startMin: (t?.businessHoursStart ?? 8) * 60,
      endMin: (t?.businessHoursEnd ?? 19) * 60,
    },
    hasActiveRooms: (t?._count.rooms ?? 0) > 0,
  };
}

async function versionOf(tx: DbClient, tenantId: string, practitionerId: string): Promise<string | null> {
  const agg = await tx.practitionerSchedule.aggregate({
    where: { tenantId, practitionerId },
    _max: { updatedAt: true },
  });
  return agg._max.updatedAt?.toISOString() ?? null;
}

/** Corta y revierte la tx con un resultado ya armado para la UI (CF5 EXC: también el aviso de reservas en pasarela). */
class Abort extends Error {
  constructor(public result: { ok: false; error: string; fieldErrors?: Record<string, string[]> } | ExceptionHoldConfirm) {
    super(result.error);
  }
}

/** `ranges` JSON de la base → forma tipada (defensivo: la base solo garantiza "array"). */
function parseStoredRanges(
  v: Prisma.JsonValue | null
): Array<ScheduleRange & { roomId: string | null }> | null {
  if (!Array.isArray(v)) return null;
  return v.flatMap((r) => {
    if (!r || typeof r !== "object" || Array.isArray(r)) return [];
    const o = r as Record<string, unknown>;
    return typeof o.startMin === "number" && typeof o.endMin === "number" && typeof o.locationId === "string"
      ? [
          {
            startMin: o.startMin,
            endMin: o.endMin,
            locationId: o.locationId,
            // SR1c: las excepciones previas a SR no lo traen = sin sala.
            roomId: typeof o.roomId === "string" && o.roomId ? o.roomId : null,
          },
        ]
      : [];
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Salas en franjas y excepciones (SR1c)
// ─────────────────────────────────────────────────────────────────────────────
//
// Lock `kinesoft:room-schedule:<tenantId>` (EXCLUSIVO, alcance de tx): serializa
// las escrituras de Configuración que ASIGNAN sala (semana y excepciones), para
// que dos profesionales no tomen la misma sala a la vez entre el "leo las
// franjas de los demás" y el "escribo la mía" (sin él, dos guardados
// simultáneos ven la sala libre y entran los dos). Orden fijo, sin ciclos:
//   sedes COMPARTIDO → room-schedule → `schedule:<pracId>` / `schedexc:…`.
// Solo se toma si el payload trae alguna sala: guardar un horario sin salas no
// se serializa contra el resto del consultorio. NINGÚN write-path de turnos lo
// toma (enmienda C2 1b): no entra en el orden paciente → cupo → sala → sedes.
// `archiveRoom` (SR1b) toma el de sedes EXCLUSIVO, así que la sala validada acá
// (después del compartido) no se archiva antes del COMMIT.

const roomScheduleLockKey = (tenantId: string) => `kinesoft:room-schedule:${tenantId}`;

type RoomInfoRow = { id: string; locationId: string; capacity: number; name: string };

/** Salas ACTIVAS del tenant (en sede activa) dentro de `ids`. Va DESPUÉS del lock compartido de sedes. */
async function activeRoomMap(tx: DbClient, tenantId: string, ids: string[]): Promise<Map<string, RoomInfoRow>> {
  if (ids.length === 0) return new Map();
  const rows = await tx.room.findMany({
    where: { tenantId, active: true, location: { active: true }, id: { in: [...new Set(ids)] } },
    select: { id: true, locationId: true, capacity: true, name: true },
  });
  return new Map(rows.map((r) => [r.id, r]));
}

/** Franja VENCIDA: su `validUntil` (inclusive) ya pasó en el día AR de hoy. */
function isExpiredRange(r: { validUntil?: DayKey | null }, today: DayKey): boolean {
  return r.validUntil != null && r.validUntil < today;
}

/**
 * Sede de las salas del tenant dentro de `ids`, ACTIVAS O NO (solo para
 * franjas vencidas, ver `badRoomErrors`). Solo corre si hay alguna franja
 * vencida con una sala que no está activa: guardar una semana normal no suma
 * sentencias.
 */
async function tenantRoomLocations(tx: DbClient, tenantId: string, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await tx.room.findMany({
    where: { tenantId, id: { in: [...new Set(ids)] } },
    select: { id: true, locationId: true },
  });
  return new Map(rows.map((r) => [r.id, r.locationId]));
}

/**
 * Errores por fila de sala: inexistente, ajena, archivada o de OTRA sede que
 * la franja (las FKs compuestas también lo frenarían, pero con un 23503 en vez
 * del error por fila).
 *
 * SRZ (FX1): una franja VENCIDA (`validUntil` < hoy AR) no se valida contra las
 * salas ACTIVAS. El bug: el editor re-manda todas las franjas (reemplazo
 * atómico), así que una franja vieja cuya sala se archivó después (archiveRoom
 * lo permite: ya no está vigente) dejaba la semana sin poder guardarse nunca
 * más. La vencida no rige ni choca con nadie (`roomScheduleConflicts` la
 * saltea). Igual se exige que la sala sea del tenant y de la misma sede
 * (`expiredRooms`): si no, la FK compuesta tira un 23503 → "No pudimos guardar".
 * El cliente hace lo mismo en `validateDraft` (FX3).
 */
function badRoomErrors(
  ranges: ReadonlyArray<{ locationId: string; roomId?: string | null; validUntil?: DayKey | null }>,
  rooms: ReadonlyMap<string, RoomInfoRow>,
  expired?: { today: DayKey; roomLocations: ReadonlyMap<string, string> }
): RangeRowError[] {
  const out: RangeRowError[] = [];
  ranges.forEach((r, index) => {
    if (!r.roomId) return;
    const locationId =
      rooms.get(r.roomId)?.locationId ??
      (expired && isExpiredRange(r, expired.today) ? expired.roomLocations.get(r.roomId) : undefined);
    if (locationId !== r.locationId) out.push({ index, message: BAD_ROOM_ERROR });
  });
  return out;
}

function nameOfUser(u: { fullName: string | null; email: string }): string {
  return displayMemberName(u.fullName); // DIR-0: nunca el email
}

const ROOM_USAGE_SELECT = {
  practitionerId: true,
  roomId: true,
  dow: true,
  startMin: true,
  endMin: true,
  validFrom: true,
  validUntil: true,
  practitioner: { select: { user: { select: { fullName: true, email: true } } } },
} satisfies Prisma.PractitionerScheduleSelect;

/**
 * Franjas con sala de los DEMÁS profesionales, vigentes hoy o a futuro (las
 * vencidas no chocan con nada). `roomIds` acota a esas salas (validación);
 * omitido = todas (lectura para la UI).
 */
async function loadRoomUsage(
  tx: DbClient,
  tenantId: string,
  o: { excludePractitionerId: string; today: DayKey; roomIds?: string[] }
): Promise<RoomUsageRow[]> {
  const rows = await tx.practitionerSchedule.findMany({
    where: {
      tenantId,
      practitionerId: { not: o.excludePractitionerId },
      roomId: o.roomIds ? { in: o.roomIds } : { not: null },
      OR: [{ validUntil: null }, { validUntil: { gte: dayKeyToDbDate(o.today) } }],
    },
    orderBy: [{ dow: "asc" }, { startMin: "asc" }, { practitionerId: "asc" }],
    select: ROOM_USAGE_SELECT,
  });
  return rows.map((r) => ({
    roomId: r.roomId!,
    practitionerId: r.practitionerId,
    practitionerName: nameOfUser(r.practitioner.user),
    dow: r.dow,
    startMin: r.startMin,
    endMin: r.endMin,
    validFrom: r.validFrom ? dbDateToDayKey(r.validFrom) : null,
    validUntil: r.validUntil ? dbDateToDayKey(r.validUntil) : null,
  }));
}

/** Nombres de profesionales del tenant (para el copy de choques con excepciones). */
async function practitionerNames(tx: DbClient, tenantId: string, ids: string[]): Promise<Record<string, string>> {
  if (ids.length === 0) return {};
  const rows = await tx.practitioner.findMany({
    where: { tenantId, id: { in: [...new Set(ids)] } },
    select: { id: true, user: { select: { fullName: true, email: true } } },
  });
  return Object.fromEntries(rows.map((r) => [r.id, nameOfUser(r.user)]));
}

/** Tope de excepciones futuras de otros que se revisan para avisos (perf de Configuración). */
const WARN_EXCEPTIONS_MAX = 200;

/**
 * SR-D4: una plantilla contra EXCEPCIONES futuras de otros profesionales no es
 * error, es aviso (la excepción es puntual y la puede haber cargado otro; el
 * día efectivo de cada uno lo vuelve a validar `upsertException`). Para cada
 * fecha con una excepción con sala de las mías, se arma el día efectivo de
 * los demás (excepción > consultorio > plantilla) y se cruzan mis franjas de
 * ese dow vigentes ese día.
 */
async function futureExceptionWarnings(
  tx: DbClient,
  tenantId: string,
  o: {
    practitionerId: string;
    today: DayKey;
    mine: ReadonlyArray<{ dow: number; startMin: number; endMin: number; roomId: string | null; validFrom: DayKey | null; validUntil: DayKey | null }>;
    rooms: ReadonlyMap<string, RoomInfoRow>;
    templates: ReadonlyArray<RoomUsageRow>;
  }
): Promise<string[]> {
  const roomIds = [...new Set(o.mine.flatMap((r) => (r.roomId ? [r.roomId] : [])))];
  if (roomIds.length === 0) return [];
  const withRoom = await tx.scheduleException.findMany({
    where: {
      tenantId,
      kind: "CUSTOM_HOURS",
      // BC4 (C-ARC4 (c)): una excepción archivada no rige; no avisa choques.
      archivedAt: null,
      date: { gte: dayKeyToDbDate(o.today) },
      practitionerId: { not: o.practitionerId },
      AND: [{ practitionerId: { not: null } }],
      OR: roomIds.map((id) => ({ ranges: { array_contains: [{ roomId: id }] } })),
    },
    orderBy: { date: "asc" },
    take: WARN_EXCEPTIONS_MAX,
    select: { date: true },
  });
  const dates = [...new Set(withRoom.map((e) => dbDateToDayKey(e.date)))];
  if (dates.length === 0) return [];
  const sameDays = await tx.scheduleException.findMany({
    where: { tenantId, archivedAt: null, date: { in: dates.map(dayKeyToDbDate) } },
    select: { date: true, practitionerId: true, kind: true, ranges: true },
  });
  const names = await practitionerNames(
    tx,
    tenantId,
    sameDays.flatMap((e) => (e.practitionerId ? [e.practitionerId] : []))
  );
  const capacities = new Map([...o.rooms.values()].map((r) => [r.id, r.capacity]));
  const warnings: string[] = [];
  for (const date of dates) {
    const dayExc = sameDays
      .filter((e) => dbDateToDayKey(e.date) === date && e.practitionerId !== o.practitionerId)
      .map((e) => ({ practitionerId: e.practitionerId, kind: e.kind, ranges: parseStoredRanges(e.ranges) }));
    // Si yo tengo excepción ese día, mi plantilla no rige: la valida upsertException.
    if (sameDays.some((e) => dbDateToDayKey(e.date) === date && e.practitionerId === o.practitionerId)) continue;
    // Ni la plantilla de nadie si el consultorio entero tiene excepción ese día.
    if (dayExc.some((e) => e.practitionerId == null)) continue;
    const others = effectiveRoomRowsOn(date, o.templates, dayExc, {
      excludePractitionerId: o.practitionerId,
      names,
    });
    // Solo interesan los choques en los que entra una EXCEPCIÓN (plantilla vs
    // plantilla ya es error duro).
    const fromExceptions = new Set(dayExc.flatMap((e) => (e.practitionerId ? [e.practitionerId] : [])));
    // Mi franja "ese día": la ventana de un solo día si su vigencia lo contiene;
    // si no, sin sala (no participa del cruce).
    const mineThatDay = o.mine.map((r) =>
      (r.validFrom == null || r.validFrom <= date) && (r.validUntil == null || date <= r.validUntil)
        ? { ...r, validFrom: date, validUntil: date }
        : { ...r, roomId: null }
    );
    const conflicts = roomScheduleConflicts(
      mineThatDay,
      others,
      capacities,
      { practitionerId: o.practitionerId, mode: "day" }
    );
    for (const c of conflicts) {
      if (!c.practitionerIds.some((p) => fromExceptions.has(p))) continue;
      const room = o.rooms.get(c.roomId);
      warnings.push(
        `El ${dayKeyShortLabel(date)}, ${room?.name ?? "esa sala"} ya la ${c.practitionerNames.length > 1 ? "usan" : "usa"} ${c.practitionerNames.join(" y ")} de ${formatClock(c.startMin)} a ${formatClock(c.endMin)} (horario especial). Revisá ese día.`
      );
    }
  }
  return [...new Set(warnings)];
}

function revalidateAll() {
  revalidatePath("/configuracion");
  revalidatePath("/agenda");
}

// ─────────────────────────────────────────────────────────────────────────────
// Franjas semanales
// ─────────────────────────────────────────────────────────────────────────────

/** Semana de un profesional del tenant; null si no existe (o es de otro tenant). */
export async function getPractitionerSchedule(
  practitionerId: string
): Promise<PractitionerScheduleView | null> {
  const actor = await getActor();
  const id = EntityId.safeParse(practitionerId);
  if (!id.success) return null;
  // CF3 AU-S: la propia o `agenda.viewAll` (hoy el profesional ya tiene `agenda.viewAll`; el gate deja explícito que
  // «Mi agenda» no depende de esa capacidad si la matriz cambia).
  await assertSelfOrAgendaViewAll(actor, id.data, READ_MSG);
  return runWithRls(actor.tenantId, async (tx) => {
    if (!(await findPractitioner(tx, actor.tenantId, id.data))) return null;
    const rows = await tx.practitionerSchedule.findMany({
      where: { tenantId: actor.tenantId, practitionerId: id.data },
      orderBy: [{ dow: "asc" }, { startMin: "asc" }],
      select: {
        id: true,
        dow: true,
        startMin: true,
        endMin: true,
        locationId: true,
        roomId: true,
        validFrom: true,
        validUntil: true,
        updatedAt: true,
      },
    });
    const version = rows.length
      ? new Date(Math.max(...rows.map((r) => r.updatedAt.getTime()))).toISOString()
      : null;
    const tenant = await tenantHoursAndRooms(tx, actor.tenantId);
    return {
      practitionerId: id.data,
      ranges: rows.map((r) => ({
        id: r.id,
        dow: r.dow,
        startMin: r.startMin,
        endMin: r.endMin,
        locationId: r.locationId,
        roomId: r.roomId,
        validFrom: r.validFrom ? dbDateToDayKey(r.validFrom) : null,
        validUntil: r.validUntil ? dbDateToDayKey(r.validUntil) : null,
      })),
      version,
      isFallback: rows.length === 0,
      tenantHours: tenant.hours,
      // SR1c: para que la UI valide la sala en el cliente con roomScheduleConflicts.
      // SRZ (FX1): sin salas activas no se consulta (ver `tenantHoursAndRooms`).
      // PL-2f: sin el módulo `salas` el editor no muestra salas: no hay choques que validar en el cliente.
      roomUsage: tenant.hasActiveRooms && roomsEnabled(actor.entitlements)
        ? await loadRoomUsage(tx, actor.tenantId, {
            excludePractitionerId: id.data,
            today: toARDateKey(new Date()),
          })
        : [],
    };
  });
}

/**
 * Reemplaza la semana completa del profesional (lo que no viene, se borra).
 * Errores de negocio por fila en `fieldErrors["ranges.<i>"]`.
 *
 * Semana vacía: se rechaza. Un profesional sin franjas NO queda "sin
 * atención": el motor le aplica el horario del consultorio lun-sáb (red de
 * seguridad permanente de B-pre), así que guardar "nada" haría lo contrario
 * de lo que el usuario cree. Para no atender un día: excepción CLOSED.
 *
 * SR1c: cada franja lleva `roomId` y vigencia (`validFrom`/`validUntil`)
 * opcionales; omitidos = sin sala y siempre (lo que mandaban el editor y el
 * onboarding antes de SR: reemplazar sigue borrando lo que no viene). Con sala:
 *   • la sala es del tenant, está activa y es de la MISMA sede que la franja
 *     (error por fila `BAD_ROOM_ERROR`);
 *   • SR-D4: choque DURO contra las plantillas de los demás profesionales
 *     (mismo dow, horario que se pisa, vigencias que se cruzan desde hoy) si
 *     los profesionales distintos a la vez superan `Room.capacity`; error por
 *     fila "Esa sala ya la usa …";
 *   • contra excepciones futuras de otros: solo `warnings` (se guarda igual).
 */
export async function savePractitionerWeek(...args: Parameters<typeof savePractitionerWeekImpl>): ReturnType<typeof savePractitionerWeekImpl> {
  return withReadOnlyResult(() => withSupportWritable("lib/practitioner-schedule.ts#savePractitionerWeek", () => savePractitionerWeekImpl(...args)));
}

async function savePractitionerWeekImpl(
  practitionerId: string,
  ranges: ReadonlyArray<{
    dow: number;
    startMin: number;
    endMin: number;
    locationId: string;
    roomId?: string | null;
    validFrom?: string | null;
    validUntil?: string | null;
  }>,
  expectedUpdatedAt?: string | null
): Promise<ActionResult<{ version: string | null; warnings?: string[] }>> {
  const actor = await getActor();
  const parsed = SaveWeekInput.safeParse({ practitionerId, ranges, expectedUpdatedAt });
  if (!parsed.success) {
    // Sin permiso, el 403 manda sobre la forma (no se le valida el payload a quien no puede escribir).
    await assertSelfOrScheduleConfigure(actor, typeof practitionerId === "string" ? practitionerId : null, SELF_WRITE_MSG);
    return { ok: false, error: "Datos inválidos", fieldErrors: parsed.error.flatten().fieldErrors };
  }
  const input = parsed.data;
  const { via } = await assertSelfOrScheduleConfigure(actor, input.practitionerId, SELF_WRITE_MSG);
  if (input.ranges.length === 0) {
    return {
      ok: false,
      error:
        "Cargá al menos una franja. Sin franjas, el profesional hereda el horario del consultorio; para no atender un día usá una excepción.",
    };
  }
  const shape = validateWeekRanges(input.ranges);
  if (!shape.ok) {
    return { ok: false, error: "Revisá las franjas marcadas.", fieldErrors: rangeErrorsToFieldErrors(shape.errors) };
  }

  const roomsOn = roomsEnabled(actor.entitlements);
  // PL-2f: sin el módulo, `roomIds` = salas dormidas a conservar (se verifican abajo); con él, las de siempre.
  const sentRoomIds = [...new Set(input.ranges.flatMap((r) => (r.roomId ? [r.roomId] : [])))];
  const roomIds = roomsOn ? sentRoomIds : [];
  const today = toARDateKey(new Date());

  try {
    const res = await runWithRls(actor.tenantId, async (tx) => {
      await lockTenantLocationsShared(tx, actor.tenantId);
      // Orden fijo: sedes compartido → room-schedule → schedule:<prac> (ver "Salas en franjas").
      if (roomIds.length > 0) await lockKey(tx, roomScheduleLockKey(actor.tenantId));
      await lockKey(tx, `kinesoft:schedule:${input.practitionerId}`);
      if (!(await findBookablePractitioner(tx, actor, input.practitionerId, via))) {
        throw new Abort({ ok: false, error: PRAC_NOT_FOUND });
      }
      if (!roomsOn && sentRoomIds.length > 0) {
        // PL-2f: sin salas solo pasan las salas que este profesional YA tiene en sus franjas (dormidas). Bajo el
        // lock del profesional: nadie más escribe sus franjas en el medio. Una sala que conserva su sede queda; si
        // la franja cambió de sede, la sala se cae (la FK compuesta (roomId, locationId) de M4 no la admite).
        const kept = await tx.practitionerSchedule.findMany({
          where: { tenantId: actor.tenantId, practitionerId: input.practitionerId, roomId: { in: sentRoomIds } },
          select: { roomId: true, locationId: true },
        });
        const sleeping = new Map(kept.map((r) => [r.roomId!, r.locationId]));
        if (sentRoomIds.some((id) => !sleeping.has(id))) throw new ForbiddenError(MODULE_DENIED_COPY.salas);
        input.ranges = input.ranges.map((r) =>
          r.roomId && sleeping.get(r.roomId) !== r.locationId ? { ...r, roomId: null } : r
        );
      }
      const active = await activeLocationSet(
        tx,
        actor.tenantId,
        input.ranges.map((r) => r.locationId)
      );
      const full = validateWeekRanges(input.ranges, { activeLocationIds: active });
      // Sala validada DESPUÉS del lock compartido de sedes (archiveRoom toma el exclusivo).
      // PL-2f: sin salas no se validan (las dormidas pueden estar archivadas: se conservan igual).
      const rooms = await activeRoomMap(tx, actor.tenantId, roomIds);
      const staleRoomIds = input.ranges.flatMap((r) =>
        r.roomId && !rooms.has(r.roomId) && isExpiredRange(r, today) ? [r.roomId] : []
      );
      const roomErrs = roomsOn
        ? badRoomErrors(input.ranges, rooms, {
            today,
            roomLocations: await tenantRoomLocations(tx, actor.tenantId, staleRoomIds),
          })
        : [];
      if (!full.ok || roomErrs.length > 0) {
        const shapeErrs = full.ok ? [] : full.errors;
        const taken = new Set(shapeErrs.map((e) => e.index));
        throw new Abort({
          ok: false,
          error: "Revisá las franjas marcadas.",
          fieldErrors: rangeErrorsToFieldErrors([...shapeErrs, ...roomErrs.filter((e) => !taken.has(e.index))]),
        });
      }
      let warnings: string[] = [];
      if (roomIds.length > 0) {
        const others = await loadRoomUsage(tx, actor.tenantId, {
          excludePractitionerId: input.practitionerId,
          today,
          roomIds,
        });
        const capacities = new Map([...rooms.values()].map((r) => [r.id, r.capacity]));
        const conflicts = roomScheduleConflicts(input.ranges, others, capacities, {
          practitionerId: input.practitionerId,
          from: today,
        });
        if (conflicts.length > 0) {
          throw new Abort({
            ok: false,
            error: "Revisá las franjas marcadas.",
            fieldErrors: rangeErrorsToFieldErrors(roomConflictsToRowErrors(conflicts)),
          });
        }
        warnings = await futureExceptionWarnings(tx, actor.tenantId, {
          practitionerId: input.practitionerId,
          today,
          mine: input.ranges,
          rooms,
          templates: others,
        });
      }
      const current = await versionOf(tx, actor.tenantId, input.practitionerId);
      if (input.expectedUpdatedAt !== undefined && input.expectedUpdatedAt !== current) {
        throw new Abort({
          ok: false,
          error: "Alguien cambió este horario mientras lo editabas. Recargá para ver la versión actual.",
        });
      }
      const before = await tx.practitionerSchedule.findMany({
        where: { tenantId: actor.tenantId, practitionerId: input.practitionerId },
        orderBy: [{ dow: "asc" }, { startMin: "asc" }],
        select: { dow: true, startMin: true, endMin: true, locationId: true },
      });
      await tx.practitionerSchedule.deleteMany({
        where: { tenantId: actor.tenantId, practitionerId: input.practitionerId },
      });
      await tx.practitionerSchedule.createMany({
        data: input.ranges.map((r) => ({
          tenantId: actor.tenantId,
          practitionerId: input.practitionerId,
          locationId: r.locationId,
          roomId: r.roomId,
          dow: r.dow,
          startMin: r.startMin,
          endMin: r.endMin,
          validFrom: r.validFrom ? dayKeyToDbDate(r.validFrom) : null,
          validUntil: r.validUntil ? dayKeyToDbDate(r.validUntil) : null,
        })),
      });
      if (via === "self") {
        // Ver la cabecera (Audit). Sin sala ni vigencia en el payload: el qué-días-y-a-qué-hora alcanza para rastrear.
        await auditInTx(tx, {
          tenantId: actor.tenantId,
          actorId: actor.userId,
          action: "practitionerSchedule.replace",
          entity: "Practitioner",
          entityId: input.practitionerId,
          payload: {
            via,
            from: before,
            to: input.ranges.map((r) => ({ dow: r.dow, startMin: r.startMin, endMin: r.endMin, locationId: r.locationId })),
          },
        });
      }
      return { before, warnings, version: await versionOf(tx, actor.tenantId, input.practitionerId) };
    });
    revalidateAll();
    return {
      ok: true,
      data: { version: res.version, ...(res.warnings.length > 0 ? { warnings: res.warnings } : {}) },
    };
  } catch (e) {
    // EV1-E2 (readonly-residual-actions): modo lectura / soporte → su copy, no el genérico de abajo.
    const ro = readOnlyFailure(e);
    if (ro) return ro;
    if (e instanceof Abort) return e.result;
    // PL-2f: el 403 del módulo `salas` sube como 403 (no como «No pudimos guardar»).
    if (e instanceof ForbiddenError) throw e;
    logger.error("schedule.saveWeek.failed", { err: e instanceof Error ? e.message : String(e) });
    return { ok: false, error: "No pudimos guardar el horario." };
  }
}

/**
 * Profesionales del tenant (membresía aceptada) con su horario resumido para
 * el listado de Configuración. Franjas vencidas (`validUntil` < hoy AR) no
 * cuentan. Sin franjas → resumen del horario heredado del consultorio.
 */
export async function getPractitionerScheduleSummary(): Promise<PractitionerScheduleSummaryRow[]> {
  const { actor } = await requireCapability("agenda.viewAll", READ_MSG);
  const today = dayKeyToDbDate(toARDateKey(new Date()));
  return runWithRls(actor.tenantId, async (tx) => {
    const [pracs, hours] = await Promise.all([
      tx.practitioner.findMany({
        // IAM-2e: solo quien atiende (rol clínico, sin suspender).
        where: bookablePractitionerWhere(actor.tenantId, { includeDisabledFilter: true }),
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          user: { select: { fullName: true, email: true } },
          schedules: {
            where: { tenantId: actor.tenantId, OR: [{ validUntil: null }, { validUntil: { gte: today } }] },
            select: { dow: true, startMin: true, endMin: true, locationId: true },
          },
        },
      }),
      tenantHours(tx, actor.tenantId),
    ]);
    return pracs.map((p) => {
      const isFallback = p.schedules.length === 0;
      const summary = isFallback
        ? summarizeWeek(FALLBACK_WORKING_DOWS.map((dow) => ({ dow, ...hours })))
        : summarizeWeek(p.schedules);
      return {
        practitionerId: p.id,
        name: displayMemberName(p.user.fullName),
        summary,
        isFallback,
        rangeCount: p.schedules.length,
        locationIds: [...new Set(p.schedules.map((s) => s.locationId))],
      };
    });
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Excepciones por día
// ─────────────────────────────────────────────────────────────────────────────

const EXC_SELECT = {
  id: true,
  practitionerId: true,
  date: true,
  kind: true,
  ranges: true,
  reason: true,
} satisfies Prisma.ScheduleExceptionSelect;

function toExceptionRow(r: Prisma.ScheduleExceptionGetPayload<{ select: typeof EXC_SELECT }>): ScheduleExceptionRow {
  return {
    id: r.id,
    practitionerId: r.practitionerId,
    date: dbDateToDayKey(r.date),
    kind: r.kind,
    ranges: r.kind === "CUSTOM_HOURS" ? parseStoredRanges(r.ranges) : null,
    reason: r.reason,
  };
}

// ── CF5 EXC: reservas en pasarela frente a la excepción (D-CF5-9, D-CF5-11, D-CF5-13; diseño cf5-design-mon §3.2) ──
//
// Por qué (F7/F8 de la auditoría del 10-nov): cerrar un día o achicarle el horario no miraba las reservas del turnero
// que el paciente estaba pagando, y `upsertException` no tomaba ningún lock de cupo. La reserva seguía reteniendo el
// horario y el webhook de Mercado Pago la confirmaba DENTRO del día cerrado (el veredicto de ocupación solo corre con
// la reserva ya vencida). Ahora, con el cupo del alcance tomado ANTES que todo lo demás (enmienda C2 (1e): cap (alcance)
// → sedes compartido → room-schedule → schedexc → Booking → OnlineCharge), se buscan las reservas en pasarela de ese
// día y se evalúan con `slotBlockedVerdict` contra las excepciones como quedan DESPUÉS del write: la que tapan se
// anulan con su cobro (`slot_blocked`), las de pago en curso (AUTHORIZED) se avisan y se les vence la preferencia.
// Con el cupo tomado, o el webhook confirma antes (y la reserva ya no es «en pasarela»: es un turno CONFIRMED que el
// staff resuelve) o espera a este COMMIT y su respaldo (`slotBlockedInTx`, MPW) ya ve la excepción.
//
// Alcance: un solo día AR (la excepción es de un día) y las reservas que EMPIEZAN ese día (la clave de cupo del webhook
// es la del día de inicio; un turno del turnero que cruza la medianoche AR no existe: las franjas no la cruzan). La
// plantilla semanal no se mira (D-CF5-11) y los bloqueos (TimeBlock) tampoco: los resuelve su propio flujo (BLK).

/** Profesionales del alcance: el de la excepción, o todos los del tenant si es de todo el consultorio. */
async function exceptionScopePractitionerIds(tx: DbClient, tenantId: string, practitionerId: string | null): Promise<string[]> {
  if (practitionerId) return [practitionerId];
  const rows = await tx.practitioner.findMany({ where: { tenantId }, select: { id: true }, orderBy: { id: "asc" } });
  return rows.map((r) => r.id);
}

type DayExceptionRow = {
  primaryLocationId: string | null;
  id: string | null;
  practitionerId: string | null;
  kind: "CLOSED" | "CUSTOM_HOURS" | null;
  ranges: unknown;
};

/** Cómo queda la excepción de la clave después del write: la nueva, o null si se borra. */
type ExceptionAfterWrite = { kind: "CLOSED" | "CUSTOM_HOURS"; ranges: ReadonlyArray<{ startMin: number; endMin: number; locationId: string }> | null } | null;

/**
 * Reservas en pasarela (`paymentHoldKind`) que la excepción de `key` deja afuera, con la excepción ya escrita como
 * `after` (reemplaza a la de la misma clave; null = borrada → rige la del consultorio, si hay). Lo llama el caller CON
 * los locks de cupo del alcance tomados y ANTES de escribir (con `cancelPaymentHolds: false` no se escribe nada).
 *
 * Sentencias: 1 (reservas PENDING del día) y, solo si hay alguna en pasarela, 1 más (excepciones del día + la sede
 * principal en la MISMA fila, como `slotBlockedInTx`: la principal resuelve el null de la base). Una reserva en la
 * principal con `locationId` null se tomaría si no como «sede desconocida» y una franja de otra sede la «cubriría».
 */
async function blockedHoldsInTx(
  tx: DbClient,
  o: { tenantId: string; key: { practitionerId: string | null; date: DayKey }; after: ExceptionAfterWrite; now: Date }
): Promise<ExceptionPaymentHold[]> {
  const w = dayWindow(o.key.date);
  const rows = await tx.booking.findMany({
    where: {
      tenantId: o.tenantId,
      status: "PENDING",
      scheduledFor: { gte: w.start, lt: w.end },
      ...(o.key.practitionerId ? { practitionerId: o.key.practitionerId } : {}),
    },
    select: {
      id: true,
      status: true,
      paymentStatus: true,
      createdAt: true,
      patientId: true,
      idempotencyKey: true,
      practitionerId: true,
      locationId: true,
      scheduledFor: true,
      durationMin: true,
    },
    orderBy: [{ scheduledFor: "asc" }, { id: "asc" }],
  });
  const holds = rows.flatMap((b) => {
    const kind = paymentHoldKind(b, o.now);
    return kind ? [{ ...b, kind }] : [];
  });
  if (holds.length === 0) return [];

  // DayKey como texto + `::date` (como `slotBlockedInTx`): un `Date` viajaría como timestamp y el cast dependería del
  // TimeZone de la sesión.
  const exRows = await tx.$queryRaw<DayExceptionRow[]>`
    SELECT p."primaryLocationId", e."id", e."practitionerId", e."kind"::text AS "kind", e."ranges"
      FROM (SELECT (SELECT l."id" FROM "Location" l
                     WHERE l."tenantId" = ${o.tenantId} AND l."isPrimary"
                     ORDER BY l."id" LIMIT 1) AS "primaryLocationId") p
      LEFT JOIN "ScheduleException" e
        ON e."tenantId" = ${o.tenantId}
       AND e."date" = ${o.key.date}::date
       AND e."archivedAt" IS NULL
     ORDER BY e."id"`;
  const primaryLocationId = exRows[0]?.primaryLocationId ?? null;
  const resolveLocation = (id: string | null | undefined): string => id || primaryLocationId || NO_LOCATION_ID;
  const sameKey = (practitionerId: string | null) => practitionerId === o.key.practitionerId;

  const exceptions: ScheduleExceptionInput[] = [];
  for (const e of exRows) {
    if (e.id == null || e.kind == null || sameKey(e.practitionerId)) continue; // fila del LEFT JOIN / la que se reemplaza
    let ranges: ScheduleExceptionInput["ranges"] = null;
    if (e.kind === "CUSTOM_HOURS") {
      // JSON roto ⇒ día sin franjas, como el loader y `slotBlockedInTx` (cerrar de más es recuperable).
      const parsed = ExceptionRangesJson.safeParse(e.ranges);
      ranges = parsed.success
        ? parsed.data
            .filter((r) => r.startMin < r.endMin)
            .map((r) => ({ startMin: r.startMin, endMin: r.endMin, locationId: resolveLocation(r.locationId) }))
        : [];
    }
    exceptions.push({ id: e.id, practitionerId: e.practitionerId, date: o.key.date, kind: e.kind, ranges, reason: null });
  }
  if (o.after) {
    exceptions.push({
      id: "after-write",
      practitionerId: o.key.practitionerId,
      date: o.key.date,
      kind: o.after.kind,
      ranges:
        o.after.kind === "CUSTOM_HOURS"
          ? (o.after.ranges ?? []).map((r) => ({ startMin: r.startMin, endMin: r.endMin, locationId: resolveLocation(r.locationId) }))
          : null,
      reason: null,
    });
  }

  return holds.flatMap((h) => {
    const verdict = slotBlockedVerdict({
      practitionerId: h.practitionerId,
      locationId: resolveLocation(h.locationId),
      start: h.scheduledFor,
      end: new Date(h.scheduledFor.getTime() + h.durationMin * 60_000),
      blocks: [],
      exceptions,
    });
    return verdict.blocked
      ? [{ id: h.id, practitionerId: h.practitionerId, scheduledFor: h.scheduledFor.toISOString(), kind: h.kind }]
      : [];
  });
}

/** El aviso de `cancelPaymentHolds: false`: las que se anulan + las de pago en curso, con el copy de K. */
function holdConfirmOf(holds: ExceptionPaymentHold[]): ExceptionHoldConfirm {
  const inFlight = holds.filter((h) => h.kind === "in-flight").length;
  const cancellable = holds.length - inFlight;
  const error = [cancellable > 0 ? HOLDS_COPY.warn(cancellable) : null, inFlight > 0 ? HOLDS_COPY.inFlight(inFlight) : null]
    .filter((x): x is string => x != null)
    .join(" ");
  return { ok: false, error, needsHoldConfirm: true, paymentHolds: { count: holds.length, inFlight, bookings: holds } };
}

type HoldsCancelled = ExceptionHoldsDone["paymentHolds"] & { chargeIds: string[]; refs: BookingChangeRef[] };

/**
 * En la tx del write, DESPUÉS de escribir la excepción: anula las `cancellable` con su cobro (`cancelBookingsInTx` con
 * `liveCharges: slot_blocked`, audit `booking.cancel.slotBlocked` en la misma tx; Booking FOR UPDATE id asc →
 * OnlineCharge, C2 (1e)). Las `in-flight` no se tocan (el guard de M18 no deja AUTHORIZED→CANCELLED). Los cobros a
 * vencer en Mercado Pago (los anulados y los de pago en curso) se juntan ANTES de cancelar (`holdChargeIdsInTx`) y se
 * vencen después del COMMIT (`afterHoldsCommitted`).
 */
async function cancelBlockedHoldsInTx(
  tx: DbClient,
  o: { tenantId: string; actorId: string | null; holds: ExceptionPaymentHold[]; reason: string }
): Promise<HoldsCancelled> {
  const inFlight = o.holds.filter((h) => h.kind === "in-flight").length;
  if (o.holds.length === 0) return { cancelled: 0, inFlight, chargeIds: [], refs: [] };
  const holdCharges = await holdChargeIdsInTx(tx, { tenantId: o.tenantId, bookingIds: o.holds.map((h) => h.id) });
  const cancellable = o.holds.filter((h) => h.kind === "cancellable").map((h) => h.id);
  if (cancellable.length === 0) return { cancelled: 0, inFlight, chargeIds: holdCharges, refs: [] };
  const res = await cancelBookingsInTx(tx, {
    tenantId: o.tenantId,
    bookingIds: cancellable,
    reason: o.reason,
    actorId: o.actorId,
    cancelSource: closeSourceFor("schedule-exception"),
    auditAction: ONLINE_PAYMENTS_AUDIT.bookingCancelSlotBlocked,
    liveCharges: { cancelReason: "slot_blocked" },
  });
  return {
    cancelled: res.cancelled.length,
    inFlight,
    chargeIds: [...new Set([...holdCharges, ...res.cancelledChargeIds])].sort(),
    refs: res.cancelled.map((c) => ({
      bookingId: c.id,
      practitionerId: c.practitionerId,
      scheduledFor: c.scheduledFor,
      roomId: c.roomId,
      // Como el candado (CF4 A.4): push «Se cancelaron N turnos tuyos» al profesional; si cerró su propio día, el
      // despachador lo descarta.
      notify: "cancelled" as const,
    })),
  };
}

/** Después del COMMIT: realtime + caches de los turnos anulados y vencer las preferencias (best effort, nunca tira). */
async function afterHoldsCommitted(
  tenantId: string,
  actor: { userId: string | null; practitionerId: string | null },
  done: HoldsCancelled
): Promise<void> {
  if (done.refs.length > 0) {
    // `?? null` como el candado: `by` acepta null («no atiende»), y el guard IAM-4a no deja el id crudo como valor.
    await afterBookingsCommitted(tenantId, done.refs, {
      by: { userId: actor.userId ?? null, practitionerId: actor.practitionerId ?? null },
    });
  }
  if (done.chargeIds.length > 0) await expirePreferencesBestEffort(tenantId, done.chargeIds);
}

/**
 * Excepciones entre `from` y `to` (DayKeys AR, inclusive). Con
 * `practitionerId`: las de ese profesional + las de todo el consultorio.
 *
 * CF3 ZF2: `ActionResult` (antes devolvía las filas y tiraba `Error` genérico con un rango inválido: en una server
 * action eso es un 500 sin copy en prod). El rango inválido y el permiso vuelven como `{ ok: false, error }`.
 */
export async function listExceptions(range: {
  from: string;
  to: string;
  practitionerId?: string;
}): Promise<ActionResult<ScheduleExceptionRow[]>> {
  const actor = await getActor();
  const parsed = ExceptionRangeInput.safeParse(range);
  if (!parsed.success) return { ok: false, error: EXCEPTION_RANGE_MSG };
  const { from, to, practitionerId } = parsed.data;
  // CF3 AU-S: las propias (+ las de todo el consultorio, que le aplican) o `agenda.viewAll`. Sin `practitionerId` =
  // todas las del tenant → solo `agenda.viewAll` (`isActorPractitioner` con undefined da false).
  try {
    await assertSelfOrAgendaViewAll(actor, practitionerId, READ_MSG);
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false, error: e.message };
    throw e;
  }
  const span = dayKeyDiff(from, to);
  if (span < 0 || span > MAX_EXCEPTION_WINDOW_DAYS) return { ok: false, error: EXCEPTION_RANGE_MSG };
  const rows = await runWithRls(actor.tenantId, (tx) =>
    tx.scheduleException.findMany({
      where: {
        tenantId: actor.tenantId,
        // BC4 (C-ARC4 (c)): las archivadas viven en Configuración → Archivados, no en el editor.
        archivedAt: null,
        date: { gte: dayKeyToDbDate(from), lte: dayKeyToDbDate(to) },
        ...(practitionerId ? { OR: [{ practitionerId }, { practitionerId: null }] } : {}),
      },
      orderBy: [{ date: "asc" }, { practitionerId: "asc" }],
      select: EXC_SELECT,
    })
  );
  return { ok: true, data: rows.map(toExceptionRow) };
}

/**
 * Crea o reemplaza la excepción de (profesional | consultorio, día). Hay a lo
 * sumo una por clave (índices únicos parciales `ScheduleException_*_key`);
 * como Prisma no puede hacer `upsert` sobre un índice parcial, se busca y se
 * actualiza o crea bajo un advisory lock de la clave.
 *
 * CF5 EXC: si la excepción deja afuera reservas del turnero que se están pagando, `cancelPaymentHolds` decide
 * (`ExceptionHoldsOptions`): `false` → `ExceptionHoldConfirm` sin escribir; `true`/omitido → guarda y las anula
 * (ver «reservas en pasarela frente a la excepción» arriba). Locks: cap (alcance) → sedes compartido → room-schedule
 * → schedexc → Booking → OnlineCharge (C2 (1e)).
 */
export async function upsertException(...args: Parameters<typeof upsertExceptionImpl>): ReturnType<typeof upsertExceptionImpl> {
  return withReadOnlyResult(() => withSupportWritable("lib/practitioner-schedule.ts#upsertException", () => upsertExceptionImpl(...args)));
}

async function upsertExceptionImpl(
  raw: UpsertExceptionRaw
): Promise<ActionResult<{ id: string } & ExceptionHoldsDone> | ExceptionHoldConfirm> {
  const actor = await getActor();
  const now = new Date();
  const parsed = UpsertExceptionInput.safeParse(raw);
  if (!parsed.success) {
    const rawPid = (raw as { practitionerId?: unknown } | null)?.practitionerId;
    await assertSelfOrScheduleConfigure(actor, typeof rawPid === "string" ? rawPid : null, SELF_WRITE_MSG);
    return { ok: false, error: "Datos inválidos", fieldErrors: parsed.error.flatten().fieldErrors };
  }
  const input = parsed.data;
  // CF3 AU-S: la de un profesional, el propio o «Configuración»; la de TODO el consultorio (null), solo «Configuración»
  // (`isActorPractitioner` con null da false).
  const { via } = await assertSelfOrScheduleConfigure(actor, input.practitionerId, SELF_WRITE_MSG);
  return writeExceptionCore(actor, now, input, via, null);
}

/** BC4 (§A-10): restaurar desde Archivados revive ESTA fila (no crea otra) con la validación del alta. */
type ExceptionRevive = { id: string; expectedArchivedAt: Date | null };
type ExceptionWriteInput = z.output<typeof UpsertExceptionInput>;

/**
 * Cuerpo común de `upsertException` y de `restoreException` (BC4, §A-10 «pasa por la misma validación del upsert»):
 * locks (cap → sedes compartido → room-schedule → schedexc), profesional reservable, sedes y salas activas, choque de
 * sala con el día efectivo de los demás y las reservas en pasarela. Con `revive`:
 *   - la clave viva tiene que estar libre (si no, C-ARC5 «Ya hay otra excepción ese día: editala.»): restaurar nunca
 *     pisa la que se cargó después;
 *   - la escritura es `restoreStamp()` sobre la fila archivada con CAS (`archivedAt` = el que vio la UI, o no nulo) y
 *     `scheduleException.restore` en la misma tx (C-ARC1/C-ARC7);
 *   - las salas «dormidas» (sin el módulo) son las de la propia fila: no hay otra fila viva que las conserve.
 * El gate y el «ya pasó» los resuelve el caller ANTES (son de la fila, no del payload).
 */
async function writeExceptionCore(
  actor: Actor,
  now: Date,
  input: ExceptionWriteInput,
  via: SelfScopeVia,
  revive: ExceptionRevive | null
): Promise<ActionResult<{ id: string } & ExceptionHoldsDone> | ExceptionHoldConfirm> {
  const ranges = input.kind === "CUSTOM_HOURS" ? (input.ranges ?? []) : null;
  if (ranges) {
    const shape = validateDayRanges(ranges);
    if (!shape.ok) {
      return { ok: false, error: "Revisá las franjas marcadas.", fieldErrors: rangeErrorsToFieldErrors(shape.errors) };
    }
  }
  const date = dayKeyToDbDate(input.date);
  const roomsOn = roomsEnabled(actor.entitlements);
  const sentRoomIds = [...new Set((ranges ?? []).flatMap((r) => (r.roomId ? [r.roomId] : [])))];
  // PL-2f: sin el módulo, las salas enviadas solo pueden ser las que la excepción de ese día ya tenía (dormidas:
  // se verifican en la tx y se conservan sin validar). Una excepción de todo el consultorio nunca tuvo sala.
  const roomIds = roomsOn ? sentRoomIds : [];
  if (!roomsOn && sentRoomIds.length > 0 && input.practitionerId == null) {
    throw new ForbiddenError(MODULE_DENIED_COPY.salas);
  }
  // SR1c: una excepción de TODO el consultorio no asigna sala: la usarían todos
  // los profesionales a la vez y chocaría consigo misma. La sala va en la
  // excepción de cada profesional.
  if (ranges && input.practitionerId == null && roomIds.length > 0) {
    return {
      ok: false,
      error: "Revisá las franjas marcadas.",
      fieldErrors: rangeErrorsToFieldErrors(
        ranges.flatMap((r, index) => (r.roomId ? [{ index, message: TENANT_WIDE_ROOM_ERROR }] : []))
      ),
    };
  }

  try {
    const res = await runWithRls(actor.tenantId, async (tx) => {
      // CF5 EXC (C2 (1e), F8): el cupo del alcance PRIMERO (el profesional o todos, ese día): la misma clave que toma
      // el webhook de Mercado Pago antes de confirmar una reserva. Sin esto la excepción no se serializaba con él.
      // Un `practitionerId` ajeno todavía no validado solo toma claves inocuas (hash con el tenant del actor).
      await lockCapacityScopeInTx(tx, {
        tenantId: actor.tenantId,
        practitionerIds: await exceptionScopePractitionerIds(tx, actor.tenantId, input.practitionerId),
        dayKeys: [input.date],
      });
      await lockTenantLocationsShared(tx, actor.tenantId);
      // Orden fijo: cap → sedes compartido → room-schedule → schedexc (ver "Salas en franjas").
      if (roomIds.length > 0) await lockKey(tx, roomScheduleLockKey(actor.tenantId));
      await lockKey(tx, `kinesoft:schedexc:${actor.tenantId}:${input.practitionerId ?? "*"}:${input.date}`);
      if (input.practitionerId && !(await findBookablePractitioner(tx, actor, input.practitionerId, via))) {
        throw new Abort({ ok: false, error: PRAC_NOT_FOUND });
      }
      if (!roomsOn && sentRoomIds.length > 0 && !revive) {
        // Bajo el lock `schedexc` de ese profesional y día: la excepción no cambia en el medio.
        const prev = await tx.scheduleException.findFirst({
          where: { tenantId: actor.tenantId, practitionerId: input.practitionerId, date, archivedAt: null },
          select: { ranges: true },
        });
        const sleeping = new Set((parseStoredRanges(prev?.ranges ?? null) ?? []).flatMap((r) => (r.roomId ? [r.roomId] : [])));
        if (sentRoomIds.some((id) => !sleeping.has(id))) throw new ForbiddenError(MODULE_DENIED_COPY.salas);
      }
      if (ranges) {
        const active = await activeLocationSet(tx, actor.tenantId, ranges.map((r) => r.locationId));
        const full = validateDayRanges(ranges, { activeLocationIds: active });
        const rooms = await activeRoomMap(tx, actor.tenantId, roomIds);
        const roomErrs = roomsOn ? badRoomErrors(ranges, rooms) : [];
        if (!full.ok || roomErrs.length > 0) {
          const shapeErrs = full.ok ? [] : full.errors;
          const taken = new Set(shapeErrs.map((e) => e.index));
          throw new Abort({
            ok: false,
            error: "Revisá las franjas marcadas.",
            fieldErrors: rangeErrorsToFieldErrors([...shapeErrs, ...roomErrs.filter((e) => !taken.has(e.index))]),
          });
        }
        if (roomIds.length > 0 && input.practitionerId) {
          // SR-D4: choque DURO contra el día EFECTIVO de los demás (su
          // excepción de ese día > la del consultorio > su plantilla vigente).
          const dow = dowOfDayKey(input.date);
          const [templates, dayExc] = await Promise.all([
            tx.practitionerSchedule.findMany({
              where: {
                tenantId: actor.tenantId,
                practitionerId: { not: input.practitionerId },
                roomId: { in: roomIds },
                dow,
                AND: [
                  { OR: [{ validFrom: null }, { validFrom: { lte: date } }] },
                  { OR: [{ validUntil: null }, { validUntil: { gte: date } }] },
                ],
              },
              select: ROOM_USAGE_SELECT,
            }),
            tx.scheduleException.findMany({
              // OR explícito: `{ not: X }` en SQL también descarta los NULL (la del consultorio).
              where: {
                tenantId: actor.tenantId,
                date,
                archivedAt: null,
                OR: [{ practitionerId: null }, { practitionerId: { not: input.practitionerId } }],
              },
              select: { practitionerId: true, kind: true, ranges: true },
            }),
          ]);
          const tplRows: RoomUsageRow[] = templates.map((r) => ({
            roomId: r.roomId!,
            practitionerId: r.practitionerId,
            practitionerName: nameOfUser(r.practitioner.user),
            dow: r.dow,
            startMin: r.startMin,
            endMin: r.endMin,
            validFrom: r.validFrom ? dbDateToDayKey(r.validFrom) : null,
            validUntil: r.validUntil ? dbDateToDayKey(r.validUntil) : null,
          }));
          const exc = dayExc.map((e) => ({
            practitionerId: e.practitionerId,
            kind: e.kind,
            ranges: parseStoredRanges(e.ranges),
          }));
          const names = await practitionerNames(
            tx,
            actor.tenantId,
            exc.flatMap((e) => (e.practitionerId && e.ranges?.some((r) => r.roomId) ? [e.practitionerId] : []))
          );
          const others = effectiveRoomRowsOn(input.date, tplRows, exc, {
            excludePractitionerId: input.practitionerId,
            names,
          });
          const conflicts = roomScheduleConflicts(
            ranges.map((r) => ({ ...r, dow, validFrom: input.date, validUntil: input.date })),
            others,
            new Map([...rooms.values()].map((r) => [r.id, r.capacity])),
            { practitionerId: input.practitionerId, mode: "day" }
          );
          if (conflicts.length > 0) {
            throw new Abort({
              ok: false,
              error: "Revisá las franjas marcadas.",
              fieldErrors: rangeErrorsToFieldErrors(roomConflictsToRowErrors(conflicts)),
            });
          }
        }
      }
      // CF5 EXC: reservas en pasarela que esta excepción (ya validada) deja afuera. ANTES de escribir: con `false` se
      // aborta sin tocar nada y la UI pregunta.
      const holds = await blockedHoldsInTx(tx, {
        tenantId: actor.tenantId,
        key: { practitionerId: input.practitionerId, date: input.date },
        after: { kind: input.kind, ranges },
        now,
      });
      if (holds.length > 0 && input.cancelPaymentHolds === false) throw new Abort(holdConfirmOf(holds));
      const cancelHolds = () =>
        cancelBlockedHoldsInTx(tx, {
          tenantId: actor.tenantId,
          actorId: actor.userId,
          holds,
          reason: `${input.kind === "CLOSED" ? "Día cerrado" : "Horario especial"} del ${input.date}`,
        });

      const data = {
        kind: input.kind,
        // Json nullable: null de SQL es `Prisma.DbNull` (un `null` JS sería JSON null).
        ranges: ranges ? (ranges as Prisma.InputJsonValue) : Prisma.DbNull,
        reason: input.reason,
      };
      // BC4 (M35): la clave única es solo de las VIVAS; una archivada del mismo día no se edita ni se revive acá.
      const existing = await tx.scheduleException.findFirst({
        where: { tenantId: actor.tenantId, practitionerId: input.practitionerId, date, archivedAt: null },
        select: { id: true },
      });
      if (revive) {
        if (existing) throw new Abort({ ok: false, error: ARCHIVE_COPY.conflictScheduleException });
        const back = await tx.scheduleException.updateMany({
          where: {
            id: revive.id,
            tenantId: actor.tenantId,
            archivedAt: revive.expectedArchivedAt ?? { not: null },
          },
          data: restoreStamp(),
        });
        if (back.count !== 1) {
          throw new Abort({ ok: false, error: revive.expectedArchivedAt ? ARCHIVE_COPY.stale : ARCHIVE_COPY.notFound });
        }
        await auditArchiveInTx(tx, {
          tenantId: actor.tenantId,
          actorId: actor.userId,
          kind: "scheduleException",
          id: revive.id,
          action: "restore",
          payload: { via, ...(input.practitionerId ? { practitionerId: input.practitionerId } : {}) },
        });
        return { id: revive.id, created: false, holds: await cancelHolds() };
      }
      const auditSelf = async (id: string, created: boolean) => {
        if (via !== "self") return;
        // Ver la cabecera (Audit). El motivo es texto libre del profesional («Vacaciones»): no va al payload.
        await auditInTx(tx, {
          tenantId: actor.tenantId,
          actorId: actor.userId,
          action: "scheduleException.upsert",
          entity: "ScheduleException",
          entityId: id,
          payload: { via, practitionerId: input.practitionerId, date: input.date, kind: input.kind, created },
        });
      };
      if (existing) {
        await tx.scheduleException.updateMany({
          where: { id: existing.id, tenantId: actor.tenantId },
          data,
        });
        await auditSelf(existing.id, false);
        return { id: existing.id, created: false, holds: await cancelHolds() };
      }
      const row = await tx.scheduleException.create({
        data: {
          tenantId: actor.tenantId,
          practitionerId: input.practitionerId,
          date,
          createdById: actor.userId,
          ...data,
        },
        select: { id: true },
      });
      await auditSelf(row.id, true);
      return { id: row.id, created: true, holds: await cancelHolds() };
    });
    revalidateAll();
    await afterHoldsCommitted(actor.tenantId, actor, res.holds);
    return {
      ok: true,
      data: { id: res.id, paymentHolds: { cancelled: res.holds.cancelled, inFlight: res.holds.inFlight } },
    };
  } catch (e) {
    // EV1-E2 (readonly-residual-actions): modo lectura / soporte → su copy, no el genérico de abajo.
    const ro = readOnlyFailure(e);
    if (ro) return ro;
    if (e instanceof Abort) return e.result;
    if (e instanceof ForbiddenError) throw e; // PL-2f: 403 del módulo `salas`
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      // BC4: al restaurar, la otra viva entró entre el chequeo y el UPDATE (el parcial `_live_key` frena): copy C-ARC5.
      return { ok: false, error: revive ? ARCHIVE_COPY.conflictScheduleException : "Ya hay una excepción para ese día. Recargá y editala." };
    }
    logger.error(revive ? "scheduleException.restore.failed" : "scheduleException.upsert.failed", {
      err: e instanceof Error ? e.message : String(e),
    });
    return { ok: false, error: revive ? ARCHIVE_COPY.generic : "No pudimos guardar la excepción." };
  }
}

/**
 * @deprecated BC4 (C-ARC6): «Eliminar» una excepción ya no borra: ARCHIVA (`archiveException`, mismo gate, mismos
 * argumentos y misma validación de reservas en pasarela). Queda con su nombre hasta ZF1 porque la UI de antes de W3
 * (`exceptions-editor.tsx`) la llama y está en `SUPPORT_WRITABLE_ACTIONS`. Sin permiso sigue TIRANDO `ForbiddenError`
 * (contrato de CF3 AU-S que fijan sus tests); `archiveException` lo devuelve como `{ ok: false }`.
 */
export async function deleteException(
  ...args: Parameters<typeof archiveExceptionImpl>
): Promise<ActionResult<ArchiveDone & ExceptionHoldsDone> | ExceptionHoldConfirm> {
  return withReadOnlyResult(() => withSupportWritable("lib/practitioner-schedule.ts#deleteException", () => archiveExceptionImpl(...args)));
}

/**
 * BC4 (§A-10, C-ARC2): «Archivar» una excepción de horario. Reabre el día (rige la del consultorio o la plantilla) y la
 * clave viva queda libre (únicos parciales de M35): cargar otra ese día crea una fila nueva. La archivada se ve y se
 * restaura en Configuración → Archivados (`lib/archived/schedule-exception.ts`).
 *
 * Gate: el de `deleteException` (C-ARC2 «ver y restaurar = el mismo gate que archivar»; ARC-K-H2: `schedule.configure`
 * todas, si no las propias). Sin permiso → `{ ok: false, error }` (la UI de Archivados no espera un throw).
 *
 * Soporte: SOLO LECTURA (sin `withSupportWritable`), como restaurar desde Archivados (ARC-K-H7, C-ARC2): su tx sale
 * como modo lectura y vuelve el copy de siempre. `deleteException` sigue en `SUPPORT_WRITABLE_ACTIONS` hasta ZF1
 * (ARC-AG-H2: si Martin quiere que soporte archive, se suma esta a la lista y se envuelve).
 */
export async function archiveException(
  ...args: Parameters<typeof archiveExceptionImpl>
): Promise<ActionResult<ArchiveDone & ExceptionHoldsDone> | ExceptionHoldConfirm> {
  return withReadOnlyResult(async () => {
    try {
      return await archiveExceptionImpl(...args);
    } catch (e) {
      if (e instanceof ForbiddenError) return { ok: false as const, error: e.message };
      throw e;
    }
  });
}

/**
 * Archivar (antes: borrar). CF5 EXC: archivar la excepción PROPIA de un profesional deja regir la de todo el consultorio
 * de ese día, si hay: un CERRADO o un horario especial más chico también le cierra el día (el otro camino de este
 * archivo que puede tapar una reserva en pasarela). Mismo trato que `upsertException`: `opts.cancelPaymentHolds`
 * (`false` → aviso sin escribir; `true`/omitido → archiva y anula) y el cupo de (profesional, día) ANTES de escribir.
 * Archivar la del consultorio solo abre (cada profesional vuelve a su excepción propia o a su plantilla, que no se
 * mira: D-CF5-11): sin locks nuevos.
 *
 * BC4: un solo UPDATE con `archiveStamp` y CAS `archivedAt IS NULL` + `scheduleException.archive` en la misma tx (con
 * `via`, también por «Configuración»: C-ARC7 audita todo archivar). Payload solo ids y enums: ni el motivo (texto libre)
 * ni el día (C-ARC7).
 */
async function archiveExceptionImpl(
  id: string,
  opts?: ExceptionHoldsOptions
): Promise<ActionResult<ArchiveDone & ExceptionHoldsDone> | ExceptionHoldConfirm> {
  const actor = await getActor();
  const now = new Date();
  const caps = await capabilitiesForActor(actor);
  const config = caps.has("schedule.configure");
  // CF3 AU-S: sin «Configuración» y sin profesional propio (Secretaria, Facturación, soporte) → el 403 de siempre, sin
  // consultar. Con profesional, el dueño de la fila se decide DENTRO de la tx (el id no dice de quién es).
  if (!config && !actor.practitionerId) throw new ForbiddenError(SELF_WRITE_MSG);
  const idOk = EntityId.safeParse(id);
  if (!idOk.success) return { ok: false, error: "Excepción no encontrada." };
  const optsOk = ExceptionHoldsOptionsSchema.safeParse(opts);
  if (!optsOk.success) return { ok: false, error: "Datos inválidos" };
  const cancelPaymentHolds = optsOk.data?.cancelPaymentHolds;
  const out = await runWithRls(actor.tenantId, async (tx) => {
    // Solo vivas: archivar una archivada es «no encontrada» (como borrar dos veces).
    const row = await tx.scheduleException.findFirst({
      where: { id: idOk.data, tenantId: actor.tenantId, archivedAt: null },
      select: { id: true, practitionerId: true, date: true, kind: true },
    });
    if (!row) return null;
    const via: SelfScopeVia = config ? "config" : "self";
    if (via === "self") {
      // Propia = del profesional del actor (nunca la de todo el consultorio: `practitionerId` null) y ese profesional
      // sigue siendo suyo y reservable en el tenant (misma validación que crear). Lo ajeno → 403 sin escribir; el id
      // ya es del tenant, así que el 403 no le revela nada que `listExceptions` no le muestre.
      const mine =
        isActorPractitioner(actor, row.practitionerId) &&
        (await findBookablePractitioner(tx, actor, row.practitionerId!, via));
      if (!mine) throw new ForbiddenError(SELF_WRITE_MSG);
    }
    const dayKey = dbDateToDayKey(row.date);
    let holds: ExceptionPaymentHold[] = [];
    if (row.practitionerId) {
      // Cupo (profesional, día) antes del write (C2 (1e)). Lo de antes son lecturas sin lock. Con el cupo tomado, un
      // upsert de la misma clave o de todo el consultorio ese día espera (toma el mismo cupo), así que las excepciones
      // que lee `blockedHoldsInTx` no cambian hasta el COMMIT. Si otro archivó la fila en el medio, el CAS no escribe
      // y se responde «no encontrada».
      await lockCapacityScopeInTx(tx, { tenantId: actor.tenantId, practitionerIds: [row.practitionerId], dayKeys: [dayKey] });
      holds = await blockedHoldsInTx(tx, {
        tenantId: actor.tenantId,
        key: { practitionerId: row.practitionerId, date: dayKey },
        after: null,
        now,
      });
      // Nada escrito todavía: devolver sin escribir es el aviso (la tx solo tomó locks y leyó).
      if (holds.length > 0 && cancelPaymentHolds === false) return { kind: "confirm" as const, confirm: holdConfirmOf(holds) };
    }
    const stamp = archiveStamp(actor);
    const archived = await tx.scheduleException.updateMany({
      where: { id: row.id, tenantId: actor.tenantId, archivedAt: null },
      data: stamp,
    });
    if (archived.count !== 1) return null;
    await auditArchiveInTx(tx, {
      tenantId: actor.tenantId,
      actorId: actor.userId,
      kind: "scheduleException",
      id: row.id,
      action: "archive",
      payload: { via, ...(row.practitionerId ? { practitionerId: row.practitionerId } : {}) },
    });
    const done = await cancelBlockedHoldsInTx(tx, {
      tenantId: actor.tenantId,
      actorId: actor.userId,
      holds,
      reason: `Excepción archivada del ${dayKey}: rige la de todo el consultorio`,
    });
    return { kind: "done" as const, done, archivedAt: stamp.archivedAt };
  });
  if (!out) return { ok: false, error: "Excepción no encontrada." };
  if (out.kind === "confirm") return out.confirm;
  revalidateAll();
  await afterHoldsCommitted(actor.tenantId, actor, out.done);
  return {
    ok: true,
    data: {
      kind: "scheduleException",
      id: idOk.data,
      archivedAt: out.archivedAt.toISOString(),
      paymentHolds: { cancelled: out.done.cancelled, inFlight: out.done.inFlight },
    },
  };
}

/**
 * BC4 (§A-10, D-ARC-10): restaurar una excepción archivada. La llama el área de Archivados
 * (`lib/archived/schedule-exception.ts`) y queda como action para el editor de W3.
 *   1. la fila archivada del tenant y el gate de archivar (C-ARC2), por fila: la propia o «Configuración»;
 *   2. solo si el día es hoy o futuro (AR): una vencida → «Ya pasó: no hace falta restaurarlo.» (C-ARC5);
 *   3. la MISMA validación del alta (`writeExceptionCore` con `revive`): profesional reservable, sedes y salas activas,
 *      choque de sala, la clave viva libre (si no, «Ya hay otra excepción ese día: editala.») y las reservas en pasarela.
 *      Restaurar sin pregunta previa NO anula reservas: `cancelPaymentHolds` por defecto es `false` acá (al revés que
 *      el alta, D-CF5-13): el panel de Archivados no tiene el paso de confirmar, y anular un pago en curso sin que nadie
 *      lo vea es peor que pedirle que confirme.
 */
export async function restoreException(
  id: string,
  opts?: { expectedArchivedAt?: string | null; cancelPaymentHolds?: boolean }
): Promise<ActionResult<{ id: string } & ExceptionHoldsDone> | ExceptionHoldConfirm> {
  return withReadOnlyResult(async () => {
    try {
      return await restoreExceptionImpl(id, opts);
    } catch (e) {
      if (e instanceof ForbiddenError) return { ok: false as const, error: e.message };
      throw e;
    }
  });
}

const RestoreExceptionOpts = z
  .object({
    expectedArchivedAt: z.string().datetime({ offset: true }).nullish(),
    cancelPaymentHolds: z.boolean().optional(),
  })
  .strict()
  .optional();

async function restoreExceptionImpl(
  id: string,
  opts?: { expectedArchivedAt?: string | null; cancelPaymentHolds?: boolean }
): Promise<ActionResult<{ id: string } & ExceptionHoldsDone> | ExceptionHoldConfirm> {
  const actor = await getActor();
  const now = new Date();
  const idOk = EntityId.safeParse(id);
  const optsOk = RestoreExceptionOpts.safeParse(opts);
  if (!idOk.success || !optsOk.success) return { ok: false, error: ARCHIVE_COPY.invalid };
  const row = await runWithRls(actor.tenantId, (tx) =>
    tx.scheduleException.findFirst({
      where: { id: idOk.data, tenantId: actor.tenantId, archivedAt: { not: null } },
      select: { id: true, practitionerId: true, date: true, kind: true, ranges: true, reason: true, archivedAt: true },
    })
  );
  if (!row) return { ok: false, error: ARCHIVE_COPY.notFound };
  // El gate del alta sobre la clave de la fila (C-ARC2): la del consultorio solo con «Configuración».
  const { via } = await assertSelfOrScheduleConfigure(actor, row.practitionerId, SELF_WRITE_MSG);
  const date = dbDateToDayKey(row.date);
  if (date < toARDateKey(now)) return { ok: false, error: ARCHIVE_COPY.expired };
  const expected = optsOk.data?.expectedArchivedAt ? new Date(optsOk.data.expectedArchivedAt) : null;
  if (expected && expected.getTime() !== row.archivedAt!.getTime()) return { ok: false, error: ARCHIVE_COPY.stale };
  // El payload es la propia fila: pasa por el mismo zod que el alta (una fila vieja con un rango roto no revive a ciegas).
  const parsed = UpsertExceptionInput.safeParse({
    practitionerId: row.practitionerId,
    date,
    kind: row.kind,
    ranges: row.kind === "CUSTOM_HOURS" ? parseStoredRanges(row.ranges) : null,
    reason: row.reason,
    cancelPaymentHolds: optsOk.data?.cancelPaymentHolds ?? false,
  });
  if (!parsed.success) return { ok: false, error: EXCEPTION_RESTORE_INVALID };
  return writeExceptionCore(actor, now, parsed.data, via, { id: row.id, expectedArchivedAt: row.archivedAt });
}

const EXCEPTION_RESTORE_INVALID = "Esta excepción tiene un horario que ya no es válido: cargala de nuevo desde Horarios.";

// ─────────────────────────────────────────────────────────────────────────────
// Tope de turnos por intervalo (T3e-2c, C-AS3)
// ─────────────────────────────────────────────────────────────────────────────

// Sin «OWNER/ADMIN» (jerga, y desde T3 también la Secretaria con «Configuración» configura horarios).
const CAP_WRITE_MSG = "Solo quien tiene permiso de «Configuración» puede cambiar el tope de turnos.";

/**
 * Tope de turnos del profesional (T3, decisión 6 del 19-oct; plan §23.7): «Usar el del consultorio» (INHERIT),
 * «Sin tope» (NONE) o «Propio: N cada X min» (CUSTOM). INHERIT/NONE guardan el par en NULL (CHECK
 * `Practitioner_bookingCap_check` de M12); lo que rige lo decide `effectiveIntervalCap`.
 *
 * `schedule.configure` como las franjas: es la agenda del profesional, no una preferencia suya (el propio profesional
 * sin «Configuración» no se lo saca: le cambiaría al consultorio qué entra como sobreturno). Profesional RESERVABLE
 * (`findBookablePractitioner`, T3c-1s): un tope para un suspendido o para la fila vieja de la Secretaria no rige nunca
 * y el mismo «Profesional no encontrado.» no distingue un id ajeno de uno inactivo. Audit en la misma tx con el antes
 * y el después; el mismo valor = ni write ni audit. Sin CAS (valores absolutos, el último gana, como el horario del
 * consultorio); `FOR UPDATE` para que el `from` del audit sea el que se pisó.
 */
export async function setPractitionerBookingCap(...args: Parameters<typeof setPractitionerBookingCapImpl>): ReturnType<typeof setPractitionerBookingCapImpl> {
  return withReadOnlyResult(() => withSupportWritable("lib/practitioner-schedule.ts#setPractitionerBookingCap", () => setPractitionerBookingCapImpl(...args)));
}

async function setPractitionerBookingCapImpl(
  practitionerId: string,
  input: { mode: BookingCapMode; count?: number | null; intervalMin?: number | null }
): Promise<ActionResult> {
  const { actor } = await requireCapability("schedule.configure", CAP_WRITE_MSG);
  const idOk = EntityId.safeParse(practitionerId);
  if (!idOk.success) return { ok: false, error: PRAC_NOT_FOUND };
  const parsed = parsePractitionerBookingCap(input ?? { mode: null });
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const to = parsed.data;
  const res = await runWithRls(actor.tenantId, async (tx) => {
    const found = await findBookablePractitioner(tx, actor, idOk.data, "config");
    if (!found) return "notFound" as const;
    const [prev] = await tx.$queryRaw<
      { bookingCapMode: BookingCapMode; bookingCapCount: number | null; bookingCapIntervalMin: number | null }[]
    >`SELECT "bookingCapMode"::text AS "bookingCapMode", "bookingCapCount", "bookingCapIntervalMin"
        FROM "Practitioner" WHERE "id" = ${found.id} AND "tenantId" = ${actor.tenantId} FOR UPDATE`;
    if (!prev) return "notFound" as const;
    if (
      prev.bookingCapMode === to.bookingCapMode &&
      prev.bookingCapCount === to.bookingCapCount &&
      prev.bookingCapIntervalMin === to.bookingCapIntervalMin
    ) {
      return "same" as const;
    }
    await tx.practitioner.updateMany({ where: { id: found.id, tenantId: actor.tenantId }, data: to });
    await auditInTx(tx, {
      tenantId: actor.tenantId,
      actorId: actor.userId,
      action: "practitioner.booking_cap",
      entity: "Practitioner",
      entityId: found.id,
      payload: {
        from: { mode: prev.bookingCapMode, count: prev.bookingCapCount, intervalMin: prev.bookingCapIntervalMin },
        to: { mode: to.bookingCapMode, count: to.bookingCapCount, intervalMin: to.bookingCapIntervalMin },
      },
    });
    return "changed" as const;
  });
  if (res === "notFound") return { ok: false, error: PRAC_NOT_FOUND };
  if (res === "changed") revalidateAll();
  return { ok: true, data: undefined };
}

// ─────────────────────────────────────────────────────────────────────────────
// Reglas de agenda del profesional (CF, §28; M20)
// ─────────────────────────────────────────────────────────────────────────────

const RULES_WRITE_MSG = "Solo quien tiene permiso de «Configuración» puede cambiar las reglas de agenda del profesional.";

// Forma en el borde (zod). El booleano NO se coacciona: `parsePractitionerAgendaRules` exige un boolean real (un
// «"true"» o un ausente que se tomara como false le cambiaría la regla sin que nadie la toque) y devuelve su copy.
const AgendaRuleValue = z.union([z.number(), z.string().max(16), z.null()]).optional();
const PractitionerAgendaRulesInput = z.object({
  allowParallelServices: z.unknown(),
  agendaSlotStepMin: AgendaRuleValue,
  publicSlotStepMin: AgendaRuleValue,
});

/**
 * Reglas de agenda del profesional (CF, decisiones 1 y 3; CF-D11): «Atiende servicios distintos a la vez»
 * (`allowParallelServices`, default apagado) y el intervalo de horarios propio de la agenda y del turnero (NULL =
 * «Usar el del consultorio»). Se manda el form ENTERO (los tres valores, CF-K).
 *
 * Mismo criterio que `setPractitionerBookingCap` (y por eso también `withSupportWritable`): `schedule.configure`,
 * porque es la agenda del consultorio y no una preferencia del profesional (el propio profesional sin «Configuración»
 * no se habilita a atender dos servicios a la vez); profesional RESERVABLE (`findBookablePractitioner`): un id ajeno,
 * suspendido o la fila vieja de la Secretaria dan el mismo «Profesional no encontrado.». Audit
 * `practitioner.agenda_rules` en la misma tx con el antes y el después; el mismo valor = ni write ni audit;
 * `FOR UPDATE` para que el `from` sea el que se pisó. Los valores los valida `parsePractitionerAgendaRules` antes de
 * escribir (copy y campo, en vez del 500 del CHECK de M20). Los turnos existentes no se tocan (CF-D1).
 */
export async function setPractitionerAgendaRules(...args: Parameters<typeof setPractitionerAgendaRulesImpl>): ReturnType<typeof setPractitionerAgendaRulesImpl> {
  return withReadOnlyResult(() => withSupportWritable("lib/practitioner-schedule.ts#setPractitionerAgendaRules", () => setPractitionerAgendaRulesImpl(...args)));
}

async function setPractitionerAgendaRulesImpl(
  practitionerId: string,
  input: { allowParallelServices: boolean; agendaSlotStepMin: number | string | null; publicSlotStepMin: number | string | null }
): Promise<ActionResult> {
  const { actor } = await requireCapability("schedule.configure", RULES_WRITE_MSG);
  const idOk = EntityId.safeParse(practitionerId);
  if (!idOk.success) return { ok: false, error: PRAC_NOT_FOUND };
  const shape = PractitionerAgendaRulesInput.safeParse(input ?? {});
  if (!shape.success) return { ok: false, error: "Datos inválidos" };
  const parsed = parsePractitionerAgendaRules(shape.data);
  if (!parsed.ok) return { ok: false, error: parsed.error, fieldErrors: { [parsed.field]: [parsed.error] } };
  const to = parsed.data;
  const res = await runWithRls(actor.tenantId, async (tx) => {
    const found = await findBookablePractitioner(tx, actor, idOk.data, "config");
    if (!found) return "notFound" as const;
    const [prev] = await tx.$queryRaw<PractitionerAgendaRulesWrite[]>`
      SELECT "allowParallelServices", "agendaSlotStepMin", "publicSlotStepMin"
        FROM "Practitioner" WHERE "id" = ${found.id} AND "tenantId" = ${actor.tenantId} FOR UPDATE`;
    if (!prev) return "notFound" as const;
    const from: PractitionerAgendaRulesWrite = {
      allowParallelServices: prev.allowParallelServices,
      agendaSlotStepMin: prev.agendaSlotStepMin,
      publicSlotStepMin: prev.publicSlotStepMin,
    };
    if (
      from.allowParallelServices === to.allowParallelServices &&
      from.agendaSlotStepMin === to.agendaSlotStepMin &&
      from.publicSlotStepMin === to.publicSlotStepMin
    ) {
      return "same" as const;
    }
    await tx.practitioner.updateMany({ where: { id: found.id, tenantId: actor.tenantId }, data: to });
    await auditInTx(tx, {
      tenantId: actor.tenantId,
      actorId: actor.userId,
      action: "practitioner.agenda_rules",
      entity: "Practitioner",
      entityId: found.id,
      payload: { from, to },
    });
    return "changed" as const;
  });
  if (res === "notFound") return { ok: false, error: PRAC_NOT_FOUND };
  if (res === "changed") revalidateAll();
  return { ok: true, data: undefined };
}
