"use server";

/**
 * Disponibilidad para el staff (B3.3 AV-actions, B-pre): lo que consumen la
 * agenda multi-profesional (B4.x) y el modal de turnos (B5.x). Solo LECTURA:
 * acá no se escribe nada; las altas validan de nuevo en `lib/bookings.ts`.
 *
 *   getAgendaAvailability  franjas, candado y bloqueos por profesional × día
 *   listAvailableSlots     slots de un día (un profesional o "any")
 *   classifyBookingInstant aviso en vivo del modal antes de enviar
 *   previewRecurrence      fechas + resumen + clase por fecha (modo Sesiones)
 *   listAvailableDays      libres por día de un profesional (tira de días del modal, GA WA2)
 *
 * Patrón de cada action: `requireCapability("agenda.viewAll")` (ForbiddenError
 * si falta; la tienen OWNER/ADMIN/PRACTITIONER/ASSISTANT/BILLING, sin
 * membresía no hay actor) → zod → `runWithRls(tenantId, tx => …)` donde PRIMERO
 * se validan contra el tenant los ids de entrada (profesional, servicio, sede,
 * paciente, cobertura) y DESPUÉS se carga TODO con una sola llamada a
 * `loadAvailabilityInputs(tx, …)` (que también lleva `where: { tenantId }` a
 * mano: en prod la conexión tiene BYPASSRLS). Un id ajeno da error explícito,
 * no una respuesta vacía que parezca "sin disponibilidad" (IDOR visible en
 * los tests).
 *
 * Sin PHI en las respuestas (ver `lib/availability-actions-types.ts`): BILLING
 * ve esto y no tiene `clinical.read`.
 *
 * Sin cache (`unstable_cache`) a propósito: la disponibilidad cambia con cada
 * turno, y un slot "libre" viejo en el modal es un sobreturno sorpresa. Por
 * eso tampoco hay un tag `availability` en `lib/cache-tags.ts` (no habría
 * nada que invalidar). La página de agenda es `force-dynamic`.
 *
 * Reloj: `now = new Date()` acá (instante real); todo cálculo de día/hora va
 * por el motor (`lib/availability/*` sobre `lib/datetime-ar.ts`).
 */
import { z } from "zod";
import { requireCapability } from "@/lib/authz";
import { runWithRls, type DbClient } from "@/lib/rls";
import type { ActionResult } from "@/lib/validation";
import {
  loadAvailabilityInputs,
  loadAvailabilityInputsForDays,
  type LoadedAvailabilityInput,
} from "@/lib/availability-loader";
import {
  NEXT_FREE_HORIZON_DAYS,
  addDays,
  buildSlots,
  classifyBatchInstant,
  classifyInstant,
  dayKeyOf,
  dayKeyRange,
  dayLockState,
  dayWindow,
  defaultRoomFor,
  eligiblePractitioners,
  acceptsInsurer,
  expandDates,
  firstFreeAcrossPractitioners,
  resolvePractitionerService,
  roomAssignmentsFor,
  roomOccupancyAt,
  scheduledRanges,
  summarizeRange,
  workingRanges,
  type AvailabilityBooking,
  type ClassifyInstantInput,
  type DayKey,
  type ResolvedPractitionerService,
  type SlotResult,
} from "@/lib/availability";
import { formatWallTime, minutesOfDayAR } from "@/lib/availability/day";
import { defaultLocationFor } from "@/lib/bookings-core";
import { loadRoomBookingsInTx, lockActiveRoomInTx } from "@/lib/booking-rooms-internal";
import { BAD_ROOM_ERROR } from "@/lib/bookings-constants";
import { ARCHIVE_COPY } from "@/lib/archive-types";
import { modulesFor, roomsEnabled } from "@/lib/tenant-modules";
import { bookingUnitOf } from "@/lib/copy/booking-unit";
import { toARDateKey } from "@/lib/datetime-ar";
import { summarizeSlots } from "@/lib/slot-picker-state";
import {
  AgendaAvailabilityQuery,
  AvailableDaysQuery,
  ClassifyInstantQuery,
  ListSlotsQuery,
  RecurrencePreviewQuery,
} from "@/lib/availability-actions-schemas";
import {
  STAFF_SLOT_STEP_MIN,
  type AgendaAvailability,
  type AgendaAvailabilityQueryInput,
  type AgendaBlockView,
  type AgendaRoomBlockView,
  type AnyPractitionerSlot,
  type AvailableDay,
  type AvailableDaysQueryInput,
  type ClassifyInstantQueryInput,
  type InstantCheck,
  type ListSlotsQueryInput,
  type ListSlotsResult,
  type PractitionerDayAvailability,
  type RecurrencePreview,
  type RecurrencePreviewItem,
  type RecurrencePreviewQueryInput,
  type StaffSlot,
} from "@/lib/availability-actions-types";

const VIEW_MSG = "No tenés permiso para ver la agenda del equipo.";
const MIN_MS = 60_000;

// ─────────────────────────────────────────────────────────────────────────────
// Helpers internos (no exportados: el archivo es "use server")
// ─────────────────────────────────────────────────────────────────────────────

type IdsToCheck = {
  practitionerIds?: ReadonlyArray<string>;
  serviceId?: string;
  /**
   * CZ (BC4 ZA-8): con esto un servicio ARCHIVADO se rechaza (`ARCHIVE_COPY.serviceArchived`) salvo que `bookingId`
   * sea un turno del consultorio con ESE servicio (reprogramarlo). Sin la clave, como antes (classify / recurrencia).
   */
  archivedService?: { bookingId: string | null };
  locationId?: string | null;
  patientId?: string | null;
  insurerId?: string | null;
};

/**
 * Valida contra el tenant los ids de entrada (las FK y el loader filtran en
 * silencio; acá se rechaza con un mensaje). Devuelve el error o null.
 * Profesional: cualquiera del tenant (uno dado de baja puede tener turnos
 * futuros que la agenda tiene que ubicar). Sede: activa. Paciente: no
 * archivado no se exige (solo marca ocupación).
 */
async function checkTenantIds(tx: DbClient, tenantId: string, ids: IdsToCheck): Promise<string | null> {
  const pracIds = ids.practitionerIds ? Array.from(new Set(ids.practitionerIds)) : [];
  const [pracs, svc, loc, pat, ins] = await Promise.all([
    pracIds.length
      ? tx.practitioner.findMany({ where: { tenantId, id: { in: pracIds } }, select: { id: true } })
      : Promise.resolve([] as { id: string }[]),
    ids.serviceId
      ? // CZ: `archivedAt` en la MISMA sentencia (0 nuevas).
        tx.service.findFirst({ where: { tenantId, id: ids.serviceId }, select: { id: true, archivedAt: true } })
      : Promise.resolve(null),
    ids.locationId
      ? tx.location.findFirst({ where: { tenantId, id: ids.locationId, active: true }, select: { id: true } })
      : Promise.resolve(null),
    ids.patientId
      ? tx.patient.findFirst({ where: { tenantId, id: ids.patientId }, select: { id: true } })
      : Promise.resolve(null),
    ids.insurerId
      ? tx.insurer.findFirst({ where: { tenantId, id: ids.insurerId }, select: { id: true } })
      : Promise.resolve(null),
  ]);
  if (pracs.length !== pracIds.length) return "Profesional inválido.";
  if (ids.serviceId && !svc) return "Servicio inválido.";
  if (svc?.archivedAt && ids.archivedService) {
    // +1 sentencia solo con servicio archivado Y turno a reprogramar (lo raro). `tenantId` a mano (prod = BYPASSRLS):
    // un turno de otro consultorio con el mismo id de servicio no existe, pero un id de turno ajeno tampoco abre nada.
    const bookingId = ids.archivedService.bookingId;
    const own = bookingId
      ? await tx.booking.findFirst({ where: { tenantId, id: bookingId, serviceId: svc.id }, select: { id: true } })
      : null;
    if (!own) return ARCHIVE_COPY.serviceArchived;
  }
  if (ids.locationId && !loc) return "Sede inválida.";
  if (ids.patientId && !pat) return "Paciente inválido.";
  if (ids.insurerId && !ins) return "Obra social inválida.";
  return null;
}

function invalid(error: { flatten: () => { fieldErrors: Record<string, string[] | undefined> } }) {
  const fe = error.flatten().fieldErrors;
  const fieldErrors: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(fe)) if (v?.length) fieldErrors[k] = v;
  return { ok: false as const, error: "Datos inválidos", fieldErrors };
}

/** Regla efectiva (duración, cupo, habilitado) de profesional + servicio. */
function ruleFor(input: LoadedAvailabilityInput, practitionerId: string, serviceId: string): ResolvedPractitionerService | null {
  const service = input.services.find((s) => s.id === serviceId);
  if (!service) return null;
  const rule = input.practitionerServices.find((r) => r.practitionerId === practitionerId && r.serviceId === serviceId);
  return resolvePractitionerService(rule, service, practitionerId);
}

function blockReasonsOf(input: LoadedAvailabilityInput, ids: ReadonlyArray<string>): string[] {
  const reasons = ids
    .map((id) => input.blocks.find((b) => b.id === id)?.reason?.trim())
    .filter((r): r is string => !!r);
  return Array.from(new Set(reasons));
}

/** Estado del paciente en [when, when+dur): duplicado / superpuesto / libre. */
function patientConflictAt(
  bookings: ReadonlyArray<AvailabilityBooking>,
  patientId: string | null | undefined,
  whenMs: number,
  durationMin: number
): StaffSlot["patientConflict"] {
  if (!patientId) return null;
  const end = whenMs + durationMin * MIN_MS;
  let overlap = false;
  for (const b of bookings) {
    if (b.patientId !== patientId) continue;
    const s = b.scheduledFor.getTime();
    if (s === whenMs) return "duplicado";
    if (s < end && s + b.durationMin * MIN_MS > whenMs) overlap = true;
  }
  return overlap ? "paciente-superpuesto" : null;
}

function staffSlots(
  input: LoadedAvailabilityInput,
  q: {
    practitionerId: string;
    serviceId: string;
    dayKey: DayKey;
    locationId: string | null;
    patientId: string | null;
    durationMin: number;
    cap: number | null;
    stepMin: number;
    now: Date;
  }
): StaffSlot[] {
  const opts = { locationId: q.locationId };
  // T3 (C-AS3): el cupo cuenta profesional + servicio; el tope por intervalo cruza servicios, así que con tope se
  // conservan TODOS los turnos del profesional y van aparte en `intervalCap`. El staff ve el slot `tope-intervalo`
  // (no disponible, con `intervalCapUse` para «Tope completo (2/2)») y lo puede forzar como sobreturno en el alta.
  const ofPractitioner = input.bookings.filter((b) => b.practitionerId === q.practitionerId);
  const intervalCap = input.intervalCaps[q.practitionerId] ?? null;
  // CF (M20, decisiones 1 y 2): profesional que no atiende servicios distintos a la vez. El slot que pisa OTRO
  // servicio de OTRO paciente sale `otro-servicio` (el staff lo puede forzar como sobreturno). Va con el paciente
  // del modal: su propio turno de otro servicio no cuenta (CF-D3; ese choque ya lo marca `patientConflict`).
  const exclusive = input.agendaRules[q.practitionerId]?.exclusiveService
    ? { serviceId: q.serviceId, patientId: q.patientId, bookings: ofPractitioner }
    : null;
  const slots: SlotResult[] = buildSlots({
    dayKey: q.dayKey,
    ranges: workingRanges(q.practitionerId, q.dayKey, input, opts),
    stepMin: q.stepMin,
    durationMin: q.durationMin,
    // Staff: sin anticipación mínima ni horizonte (`minLeadMinutes`/`maxLeadDays`
    // de PractitionerService son del canal público). "pasado" sigue valiendo.
    lead: { minMinutes: 0, maxDays: null },
    now: q.now,
    bookings: ofPractitioner.filter((b) => b.serviceId === q.serviceId),
    cap: q.cap,
    intervalCap: intervalCap ? { practitionerId: q.practitionerId, cap: intervalCap, bookings: ofPractitioner } : null,
    exclusive,
  });
  return slots.map((s) => ({
    ...s,
    patientConflict: patientConflictAt(input.bookings, q.patientId, Date.parse(s.iso), q.durationMin),
  }));
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. Agenda: franjas, candado y bloqueos por profesional × día
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Disponibilidad de la ventana [from, to] (≤ 14 días AR) para la agenda.
 * Sin `practitionerIds` = todos los profesionales con membresía aceptada.
 * Con `locationId`, franjas y bloqueos de esa sede (los turnos no se filtran:
 * eso es `listBookingsInRange`). No devuelve turnos.
 */
export async function getAgendaAvailability(
  raw: AgendaAvailabilityQueryInput
): Promise<ActionResult<AgendaAvailability>> {
  const { actor } = await requireCapability("agenda.viewAll", VIEW_MSG);
  const parsed = AgendaAvailabilityQuery.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const { from, to, practitionerIds } = parsed.data;
  const locationId = parsed.data.locationId ?? null;
  const tenantId = actor.tenantId;

  const loaded = await runWithRls(tenantId, async (tx) => {
    const err = await checkTenantIds(tx, tenantId, { practitionerIds, locationId });
    if (err) return { err, input: null } as const;
    const input = await loadAvailabilityInputs(tx, {
      tenantId,
      practitionerIds,
      locationId: locationId ?? undefined,
      from,
      to,
    });
    return { err: null, input } as const;
  });
  if (loaded.err !== null) return { ok: false, error: loaded.err };
  const { input } = loaded;

  const opts = { locationId };
  const pracIds = input.templates.map((t) => t.practitionerId);
  const days = dayKeyRange(from, to).map((dayKey) => {
    const byPractitioner: Record<string, PractitionerDayAvailability> = {};
    for (const pid of pracIds) {
      const lock = dayLockState(pid, dayKey, input, opts);
      byPractitioner[pid] = {
        scheduledRanges: scheduledRanges(pid, dayKey, input, opts),
        workingRanges: workingRanges(pid, dayKey, input, opts),
        dayLockState: { ...lock, blockIds: [...lock.blockIds] },
      };
    }
    const clinic = dayLockState(null, dayKey, input, opts);
    // SR, vista "Por sala": quién tiene cada sala ese día (franjas CRUDAS con
    // sala, SR1a). Sale del mismo `input` (0 sentencias); ausente = nadie con
    // sala, así un consultorio sin salas recibe la misma forma que antes.
    const roomAssignments = roomAssignmentsFor(input, dayKey, pracIds);
    return {
      dayKey,
      clinic: { ...clinic, blockIds: [...clinic.blockIds] },
      byPractitioner,
      ...(Object.keys(roomAssignments).length ? { roomAssignments } : {}),
    };
  });

  const capOf: AgendaAvailability["capOf"] = {};
  const enabledServiceIds: AgendaAvailability["enabledServiceIds"] = {};
  for (const pid of pracIds) {
    capOf[pid] = {};
    enabledServiceIds[pid] = [];
    for (const s of input.services) {
      const eff = ruleFor(input, pid, s.id)!;
      capOf[pid][s.id] = eff.cap;
      if (eff.enabled) enabledServiceIds[pid].push(s.id);
    }
  }

  const blocks: AgendaBlockView[] = input.blocks.map((b) => ({
    id: b.id,
    practitionerId: b.practitionerId,
    locationId: b.locationId,
    startsAt: b.startsAt.toISOString(),
    endsAt: b.endsAt.toISOString(),
    allDay: b.allDay,
    reason: b.reason,
    groupId: b.groupId,
  }));
  // SR (§17.5): bloqueos de SALA, aparte de `blocks` (no bloquean
  // profesionales). Se eligió `input.roomBlocks` del loader (SR1a, ya separados
  // de `blocks` y filtrados por sede) en vez de los helpers de SR-B
  // (`roomBlocksWhere` + `ROOM_BLOCK_SELECT`): esos son otra query, y esto sale
  // de la MISMA sentencia de TimeBlock que ya corría. Ausente = ninguno.
  const roomBlocks: AgendaRoomBlockView[] = input.roomBlocks.map((b) => ({
    id: b.id,
    roomId: b.roomId,
    startsAt: b.startsAt.toISOString(),
    endsAt: b.endsAt.toISOString(),
    reason: b.reason,
  }));

  return {
    ok: true,
    data: {
      ...(roomBlocks.length ? { roomBlocks } : {}),
      from,
      to,
      locationId,
      primaryLocationId: input.primaryLocationId,
      tenantHours: { ...input.tenantHours },
      practitioners: input.templates.map((t) => ({ practitionerId: t.practitionerId, isFallback: t.isFallback })),
      days,
      blocks,
      capOf,
      enabledServiceIds,
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. Slots del día (modal)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * CZ (BC4 ZA-8): `bookingId` = el turno que se reprograma. Va acá y no en `ListSlotsQuery`
 * (lib/availability-actions-schemas.ts, fuera de la fila de CZ-BK): mismo largo que `Id` de ese archivo y "" = sin turno.
 */
const ListSlotsQueryCz = ListSlotsQuery.extend({
  bookingId: z.string().trim().min(1).max(64).nullish().or(z.literal("").transform(() => null)),
});

/**
 * Slots de UN día AR para un profesional, o con `practitionerId: "any"` el
 * primer hueco del día por cada profesional elegible (servicio habilitado y,
 * con `insurerId`, cobertura aceptada) + el hueco más temprano entre todos
 * (`firstFreeAcrossPractitioners`, que puede caer otro día si este está lleno).
 *
 * Paso (CF-D6): `stepMin` pedido ?? el del profesional ?? el del consultorio
 * ?? `STAFF_SLOT_STEP_MIN` (15; ver la decisión en el archivo de tipos), POR
 * profesional: en "any" cada uno arma su grilla con su paso. Sin anticipación mínima (es el staff). Profesional puntual con el
 * servicio deshabilitado o sin la cobertura: igual devuelve slots (la grilla
 * informa la ocupación), con `serviceEnabled`/`acceptsInsurer` en false para
 * que la UI avise. Ojo: con el servicio deshabilitado el alta se RECHAZA
 * (`createBooking`/batch, "servicio no habilitado"); la UI manda a habilitarlo
 * en Configuración → Profesionales. La cobertura no aceptada solo avisa. El
 * turnero y "any" no ofrecen ninguno de los dos casos.
 */
export async function listAvailableSlots(
  raw: ListSlotsQueryInput & { bookingId?: string | null }
): Promise<ActionResult<ListSlotsResult>> {
  const { actor } = await requireCapability("agenda.viewAll", VIEW_MSG);
  const parsed = ListSlotsQueryCz.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const q = parsed.data;
  const tenantId = actor.tenantId;
  const locationId = q.locationId ?? null;
  const patientId = q.patientId ?? null;
  const insurerId = q.insurerId ?? null;
  const now = new Date();
  const isAny = q.practitionerId === "any";

  // "any" necesita el horizonte de `nextFreeSlot` (14 días desde el cursor):
  // se carga un día más para no tratar como libre lo que no se cargó.
  const to = isAny ? addDays(q.dayKey, NEXT_FREE_HORIZON_DAYS + 1) : q.dayKey;

  const loaded = await runWithRls(tenantId, async (tx) => {
    const err = await checkTenantIds(tx, tenantId, {
      practitionerIds: isAny ? undefined : [q.practitionerId],
      serviceId: q.serviceId,
      locationId,
      patientId,
      insurerId,
      // CZ (BC4 ZA-8, decisión del 15-nov): «búsqueda de horarios con un servicio archivado: solo para reprogramar».
      // Antes la grilla respondía igual y el alta recién rebotaba al enviar.
      archivedService: { bookingId: q.bookingId ?? null },
    });
    if (err) return { err, input: null } as const;
    const input = await loadAvailabilityInputs(tx, {
      tenantId,
      practitionerIds: isAny ? undefined : [q.practitionerId],
      serviceId: q.serviceId,
      locationId: locationId ?? undefined,
      patientId: patientId ?? undefined,
      from: q.dayKey,
      to,
    });
    return { err: null, input } as const;
  });
  if (loaded.err !== null) return { ok: false, error: loaded.err };
  const { input } = loaded;
  // CF (CF-D6): el pedido explícito gana; si no, la regla del profesional (que ya hereda la del consultorio). El
  // `SlotPicker` no lo manda, así que en el modal rige la regla. Sin regla cargada (profesional no reservable, p. ej.
  // dado de baja con turnos futuros) cae en 15, como antes.
  const stepFor = (pid: string) => q.stepMin ?? input.agendaRules[pid]?.agendaStepMin ?? STAFF_SLOT_STEP_MIN;

  if (!isAny) {
    const pid = q.practitionerId;
    const eff = ruleFor(input, pid, q.serviceId)!;
    const durationMin = q.durationMin ?? eff.durationMin;
    const stepMin = stepFor(pid);
    const lock = dayLockState(pid, q.dayKey, input, { locationId });
    return {
      ok: true,
      data: {
        mode: "practitioner",
        dayKey: q.dayKey,
        practitionerId: pid,
        serviceId: q.serviceId,
        durationMin,
        cap: eff.cap,
        stepMin,
        serviceEnabled: eff.enabled,
        acceptsInsurer: insurerId ? acceptsInsurer(input.practitionerPayers, pid, insurerId) : true,
        isFallbackSchedule: input.templates.find((t) => t.practitionerId === pid)?.isFallback ?? true,
        dayLockState: { ...lock, blockIds: [...lock.blockIds] },
        slots: staffSlots(input, {
          practitionerId: pid,
          serviceId: q.serviceId,
          dayKey: q.dayKey,
          locationId,
          patientId,
          durationMin,
          cap: eff.cap,
          stepMin,
          now,
        }),
      },
    };
  }

  const eligible = eligiblePractitioners({
    practitionerIds: input.templates.map((t) => t.practitionerId),
    serviceId: q.serviceId,
    insurerId,
    practitionerServices: input.practitionerServices,
    practitionerPayers: input.practitionerPayers,
    services: input.services,
  });
  const practitioners: AnyPractitionerSlot[] = eligible.map((pid) => {
    const eff = ruleFor(input, pid, q.serviceId)!;
    const durationMin = q.durationMin ?? eff.durationMin;
    const stepMin = stepFor(pid);
    const slots = staffSlots(input, {
      practitionerId: pid,
      serviceId: q.serviceId,
      dayKey: q.dayKey,
      locationId,
      patientId,
      durationMin,
      cap: eff.cap,
      stepMin,
      now,
    });
    const usable = slots.filter((s) => s.available && !s.patientConflict);
    return { practitionerId: pid, durationMin, cap: eff.cap, stepMin, firstSlot: usable[0] ?? null, availableCount: usable.length };
  });

  // Cursor de `nextFreeSlot` = from + 15 → arrancar 15' antes del inicio del
  // día da exactamente las 00:00 AR; si el día ya empezó, desde ahora.
  const dayStart = dayWindow(q.dayKey).start.getTime();
  const from = new Date(Math.max(now.getTime(), dayStart - 15 * MIN_MS));
  const firstFree = firstFreeAcrossPractitioners({
    practitionerIds: eligible,
    serviceId: q.serviceId,
    insurerId,
    from,
    durationMin: q.durationMin,
    patientId,
    locationId,
    services: input.services,
    practitionerServices: input.practitionerServices,
    practitionerPayers: input.practitionerPayers,
    // `classify`/`nextFreeSlot` esperan franjas SIN restar bloqueos (handoff B2.1b).
    rangesFor: (pid, dayKey) => scheduledRanges(pid, dayKey, input, { locationId }),
    blocks: input.blocks,
    bookings: input.bookings,
    now,
    // T3 (C-AS3): el «primer hueco» saltea los intervalos con el tope lleno, igual que la grilla de arriba (que los
    // marca `tope-intervalo`): si no, el modal sugería un horario que el alta después frena con «Cargar como
    // sobreturno».
    intervalCaps: input.intervalCaps,
    // CF (M20): tampoco sugiere un horario que pisa otro servicio (el alta lo pediría como sobreturno). El paso del
    // primer hueco sigue en 15 (CF-D6, paridad §5.27).
    agendaRules: input.agendaRules,
  });

  return {
    ok: true,
    data: {
      mode: "any",
      dayKey: q.dayKey,
      serviceId: q.serviceId,
      stepMin: q.stepMin ?? STAFF_SLOT_STEP_MIN,
      practitioners,
      firstFree,
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 2b. Días con horarios libres (tira de días del modal «Nuevo turno», GA WA2)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * GA WA2 (BK-S, `ga-wa2-design.md` §C «Días con libres»): para `days` (≤ 14) días AR desde `from`, cuántos horarios
 * libres tiene UN profesional para el servicio. Es lo que la tira de días del modal muestra como «6 libres» / «Lleno» /
 * «—» (BK-U2, W3).
 *
 * Paridad con el selector: el conteo de cada día es `summarizeSlots(staffSlots(...)).free` con los MISMOS parámetros
 * que `listAvailableSlots` en modo profesional (duración pedida ?? la del profesional para el servicio, paso de la
 * regla del profesional, sede, paciente). Si divergieran, la tira diría «3 libres» y al elegir el día el selector
 * mostraría otra cosa. Una sola carga (`loadAvailabilityInputs` sobre toda la ventana, molde del modo "any") y el
 * motor por día en memoria: 14 llamadas a `listAvailableSlots` serían 14 transacciones y 14 cargas.
 *
 * Mismo authz y validación que las demás: `agenda.viewAll`, ids contra el tenant (error explícito, no una tira vacía)
 * y servicio archivado rechazado (sin turno a reprogramar: la tira es del alta). Sin PHI: solo días, conteos y estado.
 */
export async function listAvailableDays(raw: AvailableDaysQueryInput): Promise<ActionResult<AvailableDay[]>> {
  const { actor } = await requireCapability("agenda.viewAll", VIEW_MSG);
  const parsed = AvailableDaysQuery.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const q = parsed.data;
  const tenantId = actor.tenantId;
  const locationId = q.locationId ?? null;
  const patientId = q.patientId ?? null;
  const now = new Date();
  const to = addDays(q.from, q.days - 1);
  const pid = q.practitionerId;

  const loaded = await runWithRls(tenantId, async (tx) => {
    const err = await checkTenantIds(tx, tenantId, {
      practitionerIds: [pid],
      serviceId: q.serviceId,
      locationId,
      patientId,
      archivedService: { bookingId: null },
    });
    if (err) return { err, input: null } as const;
    const input = await loadAvailabilityInputs(tx, {
      tenantId,
      practitionerIds: [pid],
      serviceId: q.serviceId,
      locationId: locationId ?? undefined,
      patientId: patientId ?? undefined,
      from: q.from,
      to,
    });
    return { err: null, input } as const;
  });
  if (loaded.err !== null) return { ok: false, error: loaded.err };
  const { input } = loaded;

  const eff = ruleFor(input, pid, q.serviceId)!;
  const durationMin = q.durationMin ?? eff.durationMin;
  // Mismo paso que `listAvailableSlots` sin `stepMin` (el `SlotPicker` no lo manda): regla del profesional ?? 15.
  const stepMin = input.agendaRules[pid]?.agendaStepMin ?? STAFF_SLOT_STEP_MIN;
  // «Hoy» AR con `lib/datetime-ar.ts`: con el reloj del host (UTC en Vercel), después de las 21 AR ya sería mañana.
  const today = toARDateKey(now);

  const out: AvailableDay[] = dayKeyRange(q.from, to).map((dayKey) => {
    if (dayKey < today) return { dayKey, free: 0, status: "past" };
    const lock = dayLockState(pid, dayKey, input, { locationId });
    if (lock.status === "locked") {
      // Sin franjas o excepción «Cerrado» = no atiende; solo bloqueos que tapan todo = bloqueado.
      return { dayKey, free: 0, status: lock.reason === "bloqueo" ? "locked" : "closed" };
    }
    const slots = staffSlots(input, {
      practitionerId: pid,
      serviceId: q.serviceId,
      dayKey,
      locationId,
      patientId,
      durationMin,
      cap: eff.cap,
      stepMin,
      now,
    });
    const free = summarizeSlots(slots).free;
    if (free > 0) return { dayKey, free, status: "free" };
    // Hoy con todo lo que queda ya pasado (la tarde después del último horario): «pasado», no «lleno».
    const allPast = slots.length > 0 && slots.every((s) => !s.available && s.reason === "pasado");
    return { dayKey, free: 0, status: allPast ? "past" : "full" };
  });
  return { ok: true, data: out };
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. Clase de un instante (aviso en vivo del modal)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * "Libre / sobreturno / fuera de horario / bloqueado / paciente ocupado /
 * duplicado" para el turno que el staff está armando, antes de enviar. Es un
 * aviso: la decisión final la toma `createBooking`/`updateBooking` (B3.1) con
 * sus propios `allowOutOfHours`/`allowBlocked`, dentro de su transacción.
 */
export async function classifyBookingInstant(raw: ClassifyInstantQueryInput): Promise<ActionResult<InstantCheck>> {
  const { actor } = await requireCapability("agenda.viewAll", VIEW_MSG);
  const parsed = ClassifyInstantQuery.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const q = parsed.data;
  const tenantId = actor.tenantId;
  const locationId = q.locationId ?? null;
  const patientId = q.patientId ?? null;
  const when = new Date(q.scheduledFor);

  const now = new Date();

  const loaded = await runWithRls(tenantId, async (tx) => {
    const err = await checkTenantIds(tx, tenantId, {
      practitionerIds: [q.practitionerId],
      serviceId: q.serviceId,
      locationId,
      patientId,
    });
    if (err) return { err, input: null } as const;
    // Día del inicio y, si el turno cruza la medianoche AR, el siguiente
    // (duración ≤ 480: a lo sumo un día más).
    const fromKey = dayKeyOf(when);
    const toKey = dayKeyOf(new Date(when.getTime() + (q.durationMin ?? 480) * MIN_MS));
    const input = await loadAvailabilityInputs(tx, {
      tenantId,
      practitionerIds: [q.practitionerId],
      serviceId: q.serviceId,
      locationId: locationId ?? undefined,
      patientId: patientId ?? undefined,
      from: fromKey,
      to: toKey,
    });
    const eff = ruleFor(input, q.practitionerId, q.serviceId)!;
    const durationMin = q.durationMin ?? eff.durationMin;

    // ── SR: sala ───────────────────────────────────────────────────────────
    // Misma resolución que `createBooking`: sede = la elegida o la de la franja
    // (null = principal); sala por defecto = `defaultRoomFor` en esa sede.
    // `q.roomId` ausente = la por defecto; null/"" = "Sin sala" (no se chequea);
    // un id = esa sala, que tiene que ser de la sede final (si no, el alta daría
    // BAD_ROOM_ERROR: se avisa igual acá).
    const loc = locationId ?? defaultLocationFor(input, q.practitionerId, when, durationMin);
    const roomLoc = loc ?? input.primaryLocationId;
    // PL-2f (PL-D7): sin el módulo `salas` las salas «duermen»: ni sala por defecto ni la pedida, y sin chequeo de
    // ocupación (mismo criterio que el loader y `createBooking`; sin esto el aviso del modal decía «sala ocupada» de
    // una sala que el consultorio ya no ve). El plan viene del Actor: sin query.
    const roomsOn = roomsEnabled(actor.entitlements);
    let defaultRoomId = roomsOn ? defaultRoomFor(input, q.practitionerId, when, durationMin, loc) : null;
    const target = !roomsOn ? null : q.roomId === undefined ? defaultRoomId : q.roomId;
    // El loader trae solo los turnos de ESTE profesional: la sala la ocupan
    // otros, así que la ocupación sale de una carga propia de la sala
    // (`loadRoomBookingsInTx`, una sentencia con turnos + bloqueos de sala) y
    // del MISMO predicado que el write-path (`roomOccupancyAt`). Solo si hay
    // sala: sin sala, 0 sentencias nuevas. Con sala, +2 (sala + ocupación).
    let roomBusy: InstantCheck["roomBusy"] = null;
    if (target) {
      const room = roomLoc ? await lockActiveRoomInTx(tx, { tenantId, roomId: target, locationId: roomLoc }) : null;
      if (!room) {
        if (q.roomId !== undefined) return { err: BAD_ROOM_ERROR, input: null } as const;
        // La por defecto archivada: el alta la deja sin sala.
        defaultRoomId = null;
      } else {
        const end = new Date(when.getTime() + durationMin * MIN_MS);
        const occ = await loadRoomBookingsInTx(tx, { tenantId, roomId: room.id, from: when, to: end });
        const o = roomOccupancyAt(
          occ.bookings,
          {
            roomId: room.id,
            practitionerId: q.practitionerId,
            when,
            durationMin,
            capacity: room.capacity,
            now,
            excludeBookingId: q.excludeBookingId ?? null,
          },
          occ.blocks
        );
        if (o.atCapacity) {
          roomBusy = { roomName: room.name, blocked: o.blocked ? { reason: o.blocked.reason } : null };
        }
      }
    }
    return { err: null, input, eff, durationMin, defaultRoomId, roomBusy } as const;
  });
  if (loaded.err !== null) return { ok: false, error: loaded.err };
  const { input, eff, durationMin } = loaded;

  const c = classifyInstant({
    when,
    durationMin,
    patientId,
    practitionerId: q.practitionerId,
    serviceId: q.serviceId,
    locationId,
    cap: eff.cap,
    rangesFor: (pid, dayKey) => scheduledRanges(pid, dayKey, input, { locationId }),
    blocks: input.blocks,
    bookings: input.bookings,
    now,
    excludeBookingId: q.excludeBookingId ?? null,
    // T3 (C-AS3): `input.bookings` ya trae todos los turnos del profesional (el loader no acota por servicio), que
    // es contra lo que se cuenta el tope.
    intervalCap: input.intervalCaps[q.practitionerId] ?? null,
    // CF (M20): con la regla, el motor suma la clase `otro-servicio` y `otherServiceBusy`/`otherServiceId`.
    ...(input.agendaRules[q.practitionerId]?.exclusiveService ? { exclusiveService: true } : {}),
  });
  return {
    ok: true,
    data: {
      class: c.class,
      outOfHours: c.outOfHours,
      blocked: c.blocked,
      blockIds: [...c.blockIds],
      blockReasons: blockReasonsOf(input, c.blockIds),
      used: c.used,
      cap: c.cap,
      durationMin,
      serviceEnabled: eff.enabled,
      defaultRoomId: loaded.defaultRoomId,
      roomBusy: loaded.roomBusy,
      // Solo con tope (sin tope el motor no los manda y el payload queda como antes).
      ...(c.intervalCapped != null ? { intervalCapped: c.intervalCapped } : {}),
      ...(c.intervalCapUse ? { intervalCapUse: c.intervalCapUse } : {}),
      // CF: solo con la regla (sin ella el motor no los manda y el payload queda como antes).
      ...(c.otherServiceBusy != null ? { otherServiceBusy: c.otherServiceBusy, otherServiceId: c.otherServiceId ?? null } : {}),
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. Vista previa de una serie (modo Sesiones del modal, B5.3)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Fechas de la serie (`expandDates`, misma regla que el multi-turno), su
 * resumen ("8 sesiones · Semanal 02/03 → 20/04") y, por fecha, el status que
 * daría el batch (`classifyBatchInstant`) más la clase completa y los flags
 * fuera-de-horario/bloqueado. No crea nada.
 */
export async function previewRecurrence(raw: RecurrencePreviewQueryInput): Promise<ActionResult<RecurrencePreview>> {
  const { actor } = await requireCapability("agenda.viewAll", VIEW_MSG);
  const parsed = RecurrencePreviewQuery.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const q = parsed.data;
  const tenantId = actor.tenantId;
  const locationId = q.locationId ?? null;
  const patientId = q.patientId ?? null;
  const anchor = new Date(q.anchor);

  const dates = expandDates({ anchor, count: q.count, daysOfWeek: q.daysOfWeek, frequency: q.frequency });
  // count ≥ 1 siempre da al menos el ancla (o el primer día pedido de su semana).
  if (dates.length === 0) return { ok: false, error: "La serie no tiene fechas." };

  // PF2-c (C-PF8): UNA carga del motor por días sueltos (`loadAvailabilityInputsForDays`, el loader de Planes):
  // las queries de ventana (excepciones, bloqueos, turnos) llevan un OR de tramos y la cantidad de sentencias no
  // crece con las fechas. Antes eran ventanas de ≤ 62 días con una carga entera cada una (~10 sentencias por
  // ventana): una mensual ×20 eran ~10 cargas, 95-106 sentencias. Por fecha se cargan los días AR que toca
  // [inicio, inicio + duración] (con `q.durationMin ?? 480`, la misma cota que usaba la ventana para su último día):
  // así una sesión que cruza la medianoche ve los turnos y bloqueos del día siguiente, igual que antes. Plantillas,
  // servicios y reglas son los mismos que con la ventana contigua (contrato de `availability-loader-days`), y el
  // motor no mira días fuera de los pedidos. Igualdad de `items`/`summary` contra el algoritmo anterior:
  // tests/integration/pf2-agenda-budget.test.ts (TZ=UTC y AR).
  const spanMin = q.durationMin ?? 480;
  const days = new Set<DayKey>();
  for (const d of dates) {
    const last = dayKeyOf(new Date(d.getTime() + spanMin * MIN_MS));
    for (let k = dayKeyOf(d); k <= last; k = addDays(k, 1)) days.add(k);
  }

  const loaded = await runWithRls(tenantId, async (tx) => {
    const err = await checkTenantIds(tx, tenantId, {
      practitionerIds: [q.practitionerId],
      serviceId: q.serviceId,
      locationId,
      patientId,
    });
    if (err) return { err, input: null } as const;
    const input = await loadAvailabilityInputsForDays(tx, {
      tenantId,
      practitionerIds: [q.practitionerId],
      serviceId: q.serviceId,
      locationId: locationId ?? undefined,
      patientId: patientId ?? undefined,
      days: [...days],
    });
    return { err: null, input } as const;
  });
  if (loaded.err !== null) return { ok: false, error: loaded.err };
  const { input } = loaded;

  const eff = ruleFor(input, q.practitionerId, q.serviceId)!;
  const durationMin = q.durationMin ?? eff.durationMin;
  const now = new Date();

  const base: Omit<ClassifyInstantInput, "when"> = {
    durationMin,
    patientId,
    practitionerId: q.practitionerId,
    serviceId: q.serviceId,
    locationId,
    cap: eff.cap,
    rangesFor: (pid, dayKey) => scheduledRanges(pid, dayKey, input, { locationId }),
    blocks: input.blocks,
    bookings: input.bookings,
    now,
    // T3 (C-AS3): el lote marca las fechas que pasan el tope («{n} fechas superan el tope»). No cambia `status`
    // (el motor lo deja como el multi-turno de hoy) ni `counts`: van como flag aparte, como `outOfHours`.
    intervalCap: input.intervalCaps[q.practitionerId] ?? null,
    // CF (CF-D4): con la regla, chocar con otro servicio sube la fecha a «sobreturno» y queda `otherServiceBusy`.
    ...(input.agendaRules[q.practitionerId]?.exclusiveService ? { exclusiveService: true } : {}),
  };
  const items: RecurrencePreviewItem[] = dates.map((when) => {
    const batch = classifyBatchInstant({ ...base, when });
    const full = classifyInstant({ ...base, when });
    return {
      iso: when.toISOString(),
      dayKey: dayKeyOf(when),
      time: formatWallTime(Math.floor(minutesOfDayAR(when))),
      status: batch.status,
      class: full.class,
      outOfHours: batch.outOfHours,
      blocked: batch.blocked,
      blockReasons: blockReasonsOf(input, batch.blockIds),
      used: batch.used,
      cap: batch.cap,
      ...(batch.intervalCapped != null ? { intervalCapped: batch.intervalCapped } : {}),
      ...(batch.intervalCapUse ? { intervalCapUse: batch.intervalCapUse } : {}),
      // Solo cuando choca: la regla viene prendida por default (M20), así que con `!= null` cada fecha de cada
      // consultorio sumaba `otherServiceBusy: false` y la respuesta crecía para todos (PF2-c fija la forma).
      ...(batch.otherServiceBusy ? { otherServiceBusy: true } : {}),
    };
  });

  const counts: RecurrencePreview["counts"] = { libre: 0, sobreturno: 0, duplicado: 0, outOfHours: 0, blocked: 0 };
  for (const it of items) {
    counts[it.status]++;
    if (it.outOfHours) counts.outOfHours++;
    if (it.blocked) counts.blocked++;
  }

  return {
    ok: true,
    data: {
      frequency: q.frequency,
      // VX3-f: «sesiones» en Kinesiología, «turnos» en Clínica general. La unidad sale de los módulos del actor
      // (no del cliente): el resumen se arma una sola vez y con la palabra correcta.
      summary: summarizeRange(dates, q.frequency, bookingUnitOf(modulesFor(actor.entitlements))),
      durationMin,
      requested: q.count,
      items,
      counts,
    },
  };
}
