import "server-only";
/**
 * [PP-RSC] «Cambiar día y horario» desde el portal del paciente y desde la gestión del invitado (plan §33b, C-PP-M3,
 * decisión 7, D-PP-5, R3, A1 del revisor de W1). Núcleo de server; no es `"use server"`: lo envuelven MGA
 * (`lib/portal-booking-manage.ts`, W3, con la identidad ya resuelta) y la route de UI-RSC (que escribe la cookie).
 *
 * Por qué un núcleo propio y no `applyBookingUpdateInTx` (`lib/bookings-core.ts`): ése exige un Actor de staff (gate
 * de acceso, capacidades, módulo de salas por plan) y ofrece forzar sobreturnos, fuera de horario y bloqueos. El
 * paciente no tiene Actor ni puede forzar nada: solo puede elegir un horario de la grilla PÚBLICA. Por eso se copia el
 * submit del turnero (`lib/public-booking.ts`, `submitPublicBooking`): locks de agenda del destino → grilla fresca con
 * el motor → `checkPublicSlot === "ok"` → sede bajo el lock compartido → escritura. La diferencia: no hay INSERT; se
 * actualiza LA MISMA fila (C-PP-M3), así la seña, los cobros, la sesión del plan, la evolución y los avisos siguen
 * colgando del mismo id.
 *
 * Lo que NO cambia (C-PP-M3 literal): id, profesional, servicio, duración, `copagoCents`, `programId`, `sessionId` ni
 * los cobros. Cambian `scheduledFor`, `locationId`, `roomId` (y `Session.scheduledFor` si es de plan, misma tx).
 *
 * Orden de locks (el del repo, C2): cupo + día + hora del DESTINO en una sentencia (`lockAgendaKeysMany`) →
 * `lockTenantLocationsShared` → `Booking FOR UPDATE`. Es el mismo orden que el turnero, la edición del staff
 * (claves → sedes → fila) y el webhook (claves → Booking → OnlineCharge), así que no hay ciclo posible con ninguno.
 * Las claves del horario VIEJO no se toman: liberar un lugar nunca rompe un tope (la edición del staff tampoco las toma).
 *
 * Canal: `prismaService` (BYPASSRLS, superficie sin Actor). Cada query lleva `tenantId` y `patientId` a mano: en prod
 * es la única barrera (AGENTS §4) y el par sale de la sesión del paciente (`requirePortalPatient`) o de la cookie de
 * gestión firmada (C-PP4), nunca del request.
 */
import { NotificationKind, Prisma } from "@prisma/client";
// Superficie del paciente, sin Actor: canal service (BYPASSRLS). Ver lib/db.ts#prismaService.
import { prismaService } from "@/lib/db";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { auditInTx } from "@/lib/audit";
import { sendEmail } from "@/lib/email";
// Registra el sink de EmailLog (ver `lib/email/log.ts`: cada emisor lo importa junto con `sendEmail`).
import "@/lib/email/log";
import { notifyTenantOwners } from "@/lib/notifications-internal";
import { afterBookingsCommitted, type BookingChangeRef } from "@/lib/booking-events-internal";
import { toARDateKey } from "@/lib/datetime-ar";
import { addDays, isDayKey } from "@/lib/availability";
import { loadAvailabilityInputs, type LoadedAvailabilityInput } from "@/lib/availability-loader";
import { lockTenantLocationsShared } from "@/lib/location-lock";
import {
  capacityKeysForWindow,
  hourKeyForStart,
  lockAgendaKeysMany,
  practitionerDayKeysForWindow,
} from "@/lib/booking-cap-lock";
import { lockActiveRoomInTx } from "@/lib/booking-rooms-internal";
import { defaultRoomFor } from "@/lib/availability/rooms";
import {
  PUBLIC_MAX_AHEAD_DAYS,
  PUBLIC_WINDOW_DAYS,
  PUBLIC_WINDOW_SCAN_DAYS,
  checkPublicSlot,
  publicDaySlots,
  publicLeadDay,
  publicSlotWindow,
  resolvePublicOffer,
} from "@/lib/public-booking-slots";
import type { PublicSlot, PublicSlotWindow } from "@/lib/public-booking-types";
import { releaseOwnExpiredPublicHold } from "@/lib/booking-lapsed-hold-internal";
import { publicSurfacesOpenFor } from "@/lib/public-booking-internal";
import { TENANT_ACCESS_SELECT } from "@/lib/tenant-access";
// La regla de sincronía Booking → Session del staff (I3), REUSADA (plan §5.1: nunca copiada). Ya está exportada.
// INT W2: NO `bookings-core` (arrastra al grafo del portal los módulos que nombran el modelo de notas, [FC-1e]). Mover
// el turno no cambia su estado: de la sincronía con la sesión solo aplica el write-through I3, con la misma función.
import { writeThroughPlanSessionInTx } from "@/lib/plan-session-sync-internal";
import { PORTAL_RESCHEDULE_AUDIT_ACTION, PORTAL_RESCHEDULE_MAX, decideReschedule, portalReceptionMark } from "@/lib/portal-self-service-logic";
import { loadEffectiveBookingPolicyInTx } from "@/lib/booking-policy-internal";
import type { PortalRescheduleAudit, RescheduleVerdict } from "@/lib/portal-self-service-types";
import type { PortalPatientRef } from "@/lib/portal-identity-internal";
import type { SelfServiceErrorKey } from "@/lib/portal-self-service-copy";
import {
  bookingManageLinkPath,
  makeBookingManageCookie,
  signBookingIcsToken,
  signBookingManageToken,
  type BookingManageClaims,
} from "@/lib/booking-manage-token";
import { patientMailRecipient } from "@/lib/booking-guest-mail";
import { buildPatientBookingMail, type PatientBookingMailDto } from "@/lib/booking-patient-notify-internal";
import { publicPractitionerName } from "@/lib/display-name";
import { publicClinicPhone } from "@/lib/public-insured-contact";
import { toWhatsAppE164 } from "@/lib/phone";
import { isSiteSlugShape, siteLogoUrl } from "@/lib/clinic-site-logic";
import { RESERVED_SLUGS } from "@/lib/onboarding-logic";

type Tx = Prisma.TransactionClient;

/** Nombre del audit: vive en `lib/portal-self-service-logic.ts` (una sola constante con CXL y MGA). */
export { PORTAL_RESCHEDULE_AUDIT_ACTION };

/** Tope de la tx (ver `reschedulePortalBooking`). */
export const RESCHEDULE_TX_TIMEOUT_MS = 10_000;

/** Tope de lo que espera la action por el mail al paciente (mismo criterio que `PRO_NOTIFY_TIMEOUT_MS`). */
export const RESCHEDULE_MAIL_TIMEOUT_MS = 3000;

/**
 * Quién reprograma. La identidad ya la resolvió el caller (C-PP1): `requirePortalPatient(slug)` para la cuenta, o
 * `verifyBookingManageCookie(valor, { expectedBookingId })` para el invitado. Acá se vuelve a atar todo a la fila
 * (`where { id, tenantId, patientId }`) y, en la cuenta, a que la ficha siga vinculada a ESE usuario.
 */
export type PortalRescheduleWho =
  /**
   * Fixer de PP-W2 (M1): lo que DEVOLVIÓ `requirePortalPatient(slug)`, entero. Antes era `{ kind: "patient", tenantId,
   * patientId, userId }`: ids sueltos que cualquier caller podía armar (o pasar del form). La identidad nunca sale de un
   * objeto que arma el cliente: MGA llama a `requirePortalPatient` y pasa su resultado tal cual.
   */
  | { kind: "ref"; ref: PortalPatientRef }
  /** Lo que devolvió `verifyBookingManageCookie(valor, { expectedBookingId })` (`v.claims`), nunca armado a mano. */
  | { kind: "guest"; claims: BookingManageClaims };

export type PortalRescheduleInput = {
  bookingId: string;
  /** El horario que el paciente estaba viendo (el ORIGINAL). Si ya no es ése → `stale`. */
  expectedScheduledFor: Date | string;
  /** El horario nuevo elegido de la grilla (`PublicSlot.iso`). */
  toScheduledFor: Date | string;
  /** Solo para el audit (`clientIp` del caller). */
  ip?: string | null;
  userAgent?: string | null;
};

/** Cookie de gestión re-emitida para el invitado (R3): la route de UI-RSC la escribe con `bookingManageCookieOptions`. */
export type ManageCookie = { value: string; maxAge: number };

export type PortalRescheduleResult =
  | {
      ok: true;
      bookingId: string;
      fromScheduledForIso: string;
      scheduledForIso: string;
      locationId: string | null;
      /** Cambios que le quedan después de éste (D-PP-5; 0 = el próximo va por WhatsApp). */
      remaining: number;
      /** Doble envío del mismo cambio: no se escribió nada ni se avisó otra vez. */
      replay: boolean;
      /** Solo para el invitado: la cookie nueva atada al horario nuevo (la vieja dio `stale` al moverse). */
      manageCookie: ManageCookie | null;
    }
  | { ok: false; error: SelfServiceErrorKey };

/** Lo que devuelve la tx (sin los avisos, que van después del commit). */
export type PortalRescheduleTxOutcome =
  | {
      kind: "ok";
      replay: false;
      bookingId: string;
      tenantId: string;
      patientId: string;
      practitionerId: string;
      from: Date;
      to: Date;
      fromRoomId: string | null;
      locationId: string | null;
      roomId: string | null;
      remaining: number;
      released: { id: string; practitionerId: string; scheduledFor: Date; roomId: string | null } | null;
    }
  | { kind: "ok"; replay: true; bookingId: string; tenantId: string; patientId: string; from: Date; to: Date; locationId: string | null; remaining: number }
  | { kind: "error"; error: SelfServiceErrorKey; reason: string };

/** El slot se ocupó / la tx encontró la fila cambiada: se revierte todo lo escrito en la tx. */
class RescheduleAbort extends Error {
  constructor(
    readonly error: SelfServiceErrorKey,
    readonly reason: string,
  ) {
    super(reason);
  }
}

function toDate(v: Date | string): Date | null {
  const d = v instanceof Date ? new Date(v.getTime()) : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

function whoScope(who: PortalRescheduleWho): { tenantId: string; patientId: string; userId: string | null } {
  return who.kind === "ref"
    ? { tenantId: who.ref.tenantId, patientId: who.ref.patientId, userId: who.ref.userId }
    : { tenantId: who.claims.tenantId, patientId: who.claims.patientId, userId: null };
}

/**
 * La grilla que vería un turno de ESTE largo, sin el propio turno.
 *  - Sin el propio turno: si no, el turno se cuenta a sí mismo en el cupo y en «otro servicio» de su día (con cupo 1,
 *    el paciente nunca podía moverlo dentro del mismo día; con la regla de servicios exclusivos, tampoco al lado).
 *  - Con la duración DEL TURNO (C-PP-M3: no cambia), no la del PractitionerService: un turno que el staff alargó a
 *    90' no puede caer en un hueco de 45' solo porque el servicio dura 45'. Se pisa la duración del servicio y de su
 *    fila PS en la copia del input; el resto del motor (paso de la grilla, cupo, anticipación) sale igual que en el
 *    turnero. La lista (`listRescheduleSlots*`) y la escritura usan esta MISMA vista: lo que se ofrece es lo que se acepta.
 */
function rescheduleView(
  input: LoadedAvailabilityInput,
  b: { id: string; practitionerId: string; serviceId: string; durationMin: number },
): LoadedAvailabilityInput {
  return {
    ...input,
    bookings: input.bookings.filter((x) => x.id !== b.id),
    services: input.services.map((s) => (s.id === b.serviceId ? { ...s, durationMin: b.durationMin } : s)),
    practitionerServices: input.practitionerServices.map((r) =>
      r.practitionerId === b.practitionerId && r.serviceId === b.serviceId ? { ...r, durationMin: b.durationMin } : r,
    ),
  };
}

/**
 * «Llegó» es `arrivedAt`, «Llamar» `calledAt` y «En atención» `attendingAt` (`lib/reception-state.ts`). B5 del revisor
 * de W1 pidió cortar la autogestión «después de Llegó» y K-SELF lo modeló con `attendingAt`: cualquiera de los tres
 * dice que el paciente ya está en el consultorio, así que se le pasa a `decideReschedule` el primero que haya
 * (fail-closed: un paciente sentado en la sala no mueve su turno a otro día desde el celular). La regla vive en
 * `portalReceptionMark` (`lib/portal-self-service-logic.ts`, INT de W2): la misma para CXL y MGA.
 */

function verdictError(v: RescheduleVerdict): SelfServiceErrorKey | null {
  if (v.kind === "allowed") return null;
  if (v.kind === "unavailable") return "notAllowed";
  switch (v.reason) {
    case "limit-reached":
      return "limitReached";
    case "out-of-window":
      return "windowClosed";
    default:
      return "notAllowed";
  }
}

/**
 * Audits de reprogramación del turno, en el formato que leen CXL/MGA (`PortalRescheduleAudit`, más `toScheduledFor`):
 * el contador de D-PP-5 es `.length` y A1 es `rescheduledOutsideCancelWindow(audits, cancelMin)`. Exportado para que
 * MGA y CXL lean el payload con el MISMO parseo (un payload ilegible queda con `null` y A1 lo cuenta como tarde).
 * Con la tx del caller (CXL, bajo su `Booking FOR UPDATE`) o con `prismaService` para pintar (MGA).
 */
export async function portalRescheduleAudits(
  db: Tx,
  tenantId: string,
  bookingId: string,
): Promise<Array<PortalRescheduleAudit & { toScheduledFor: string | null }>> {
  const rows = await db.auditEvent.findMany({
    where: { tenantId, entity: "Booking", entityId: bookingId, action: PORTAL_RESCHEDULE_AUDIT_ACTION },
    select: { payload: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((r) => {
    const p = (r.payload ?? {}) as Record<string, unknown>;
    return {
      fromScheduledFor: typeof p.fromScheduledFor === "string" ? p.fromScheduledFor : null,
      toScheduledFor: typeof p.toScheduledFor === "string" ? p.toScheduledFor : null,
      createdAt: r.createdAt,
    };
  });
}

const BOOKING_SELECT = {
  id: true,
  tenantId: true,
  patientId: true,
  practitionerId: true,
  serviceId: true,
  durationMin: true,
  scheduledFor: true,
  status: true,
  locationId: true,
  roomId: true,
  sessionId: true,
  arrivedAt: true,
  calledAt: true,
  attendingAt: true,
  patient: { select: { userId: true } },
} satisfies Prisma.BookingSelect;

/**
 * C-PP-M3 dentro de una tx que abre el caller (`reschedulePortalBooking`). Devuelve el outcome; tira solo por un error
 * inesperado o por `RescheduleAbort` (que el orquestador traduce). Pasos:
 *  1. Lectura SIN lock del turno (profesional, servicio y duración arman las claves del destino).
 *  2. `lockAgendaKeysMany` (cupo + día + hora del destino) → `lockTenantLocationsShared` → `Booking FOR UPDATE`.
 *  3. Re-lectura bajo el lock y re-evaluación completa: misma fila (profesional/servicio/duración intactos), mismo
 *     horario que vio el paciente, ficha del mismo usuario, consultorio abierto, `decideReschedule` con el contador del
 *     audit leído ahora (dos pedidos simultáneos del mismo turno se serializan en el FOR UPDATE: el segundo ve el audit
 *     del primero y el horario nuevo → `stale`).
 *  4. Grilla pública fresca sin el propio turno (`loadAvailabilityInputs` + `publicDaySlots`) → `checkPublicSlot`.
 *  5. Sede (ya con el lock compartido) y sala por defecto, como el turnero; reserva pública vencida del paciente en
 *     el destino → se libera (si no, el índice paciente-instante rechazaba su propio cambio).
 *  6. `UPDATE … WHERE status='CONFIRMED' AND scheduledFor = expected` con count 1 (0 → `stale`, nunca silencioso).
 *  7. Plan: `writeThroughPlanSessionInTx` (I3, write-through de `Session.scheduledFor`; la misma regla del staff).
 *  8. Audit `booking.portal.reschedule` con `{ fromScheduledFor, toScheduledFor }`.
 */
export async function reschedulePortalBookingInTx(
  tx: Tx,
  o: { who: PortalRescheduleWho; bookingId: string; from: Date; to: Date; now: Date; ip?: string | null; userAgent?: string | null },
): Promise<PortalRescheduleTxOutcome> {
  const { tenantId, patientId, userId } = whoScope(o.who);
  const err = (error: SelfServiceErrorKey, reason: string): PortalRescheduleTxOutcome => ({ kind: "error", error, reason });

  if (o.who.kind === "guest") {
    // La cookie es de UN turno y de UN horario (C-PP4): otro turno o un horario distinto del firmado = link viejo.
    if (o.who.claims.bookingId !== o.bookingId) return err("notAllowed", "guest-other-booking");
    if (o.who.claims.scheduledForMs !== o.from.getTime()) return err("stale", "guest-stale");
  }
  if (o.from.getTime() === o.to.getTime()) return err("notAllowed", "same-slot");

  // 1. Sin lock: solo para armar las claves. Todo se vuelve a mirar bajo el FOR UPDATE.
  const pre = await tx.booking.findFirst({
    where: { id: o.bookingId, tenantId, patientId },
    select: { practitionerId: true, serviceId: true, durationMin: true },
  });
  if (!pre) return err("notAllowed", "not-found");

  // 2. Locks en el orden del repo. Siempre las tres familias (como el turnero): la clave no depende de la config.
  const end = new Date(o.to.getTime() + pre.durationMin * 60_000);
  await lockAgendaKeysMany(tx, {
    cap: capacityKeysForWindow({ tenantId, practitionerId: pre.practitionerId, serviceId: pre.serviceId, start: o.to, end }),
    pday: practitionerDayKeysForWindow({ tenantId, practitionerId: pre.practitionerId, start: o.to, end }),
    hour: [hourKeyForStart({ tenantId, practitionerId: pre.practitionerId, start: o.to })],
  });
  await lockTenantLocationsShared(tx, tenantId);
  await tx.$queryRaw`SELECT "id" FROM "Booking" WHERE "id" = ${o.bookingId} AND "tenantId" = ${tenantId} AND "patientId" = ${patientId} FOR UPDATE`;

  // 3. Bajo el lock (READ COMMITTED: esta sentencia ya ve lo que commiteó quien tenía la fila).
  const b = await tx.booking.findFirst({ where: { id: o.bookingId, tenantId, patientId }, select: BOOKING_SELECT });
  if (!b) return err("notAllowed", "not-found");
  // C-PP1: la cuenta autoriza por (tenantId, userId). Si el consultorio desvinculó la ficha en el medio, no se escribe.
  if (userId != null && b.patient?.userId !== userId) return err("notAllowed", "unlinked");
  // Profesional, servicio y duración no cambian por esta vía; si el staff los cambió desde que se tomaron las claves,
  // las claves de arriba son de otra ventana: se corta sin escribir (el paciente recarga y ve el turno nuevo).
  if (b.practitionerId !== pre.practitionerId || b.serviceId !== pre.serviceId || b.durationMin !== pre.durationMin) {
    return err("stale", "row-changed");
  }

  const audits = await portalRescheduleAudits(tx, tenantId, b.id);

  if (b.scheduledFor.getTime() !== o.from.getTime()) {
    // Doble envío del MISMO cambio (doble toque, reintento después de un timeout): el turno ya está en el destino y el
    // último audit es ese movimiento → mismo resultado, sin escribir ni avisar otra vez. Cualquier otra diferencia
    // (lo movió el staff, otro cambio del paciente) = la vista quedó vieja.
    const last = audits[audits.length - 1];
    const fromIso = o.from.toISOString();
    const toIso = o.to.toISOString();
    if (
      b.scheduledFor.getTime() === o.to.getTime() &&
      b.status === "CONFIRMED" &&
      last?.fromScheduledFor === fromIso &&
      last?.toScheduledFor === toIso
    ) {
      return {
        kind: "ok",
        replay: true,
        bookingId: b.id,
        tenantId,
        patientId,
        from: o.from,
        to: o.to,
        locationId: b.locationId,
        remaining: Math.max(0, PORTAL_RESCHEDULE_MAX - audits.length),
      };
    }
    return err("stale", "moved");
  }

  const [tenant, policy] = await Promise.all([
    tx.tenant.findUnique({ where: { id: tenantId }, select: TENANT_ACCESS_SELECT }),
    // BC3 C-AUS1 / D-AUS-5: el plazo para reprogramar es del profesional del turno y hereda del consultorio.
    loadEffectiveBookingPolicyInTx(tx, tenantId, b.practitionerId, { now: o.now }),
  ]);
  // BO2-D: con el consultorio suspendido o dado de baja las superficies públicas sin Actor se cierran.
  if (!tenant || !publicSurfacesOpenFor(tenant, o.now)) return err("notAllowed", "tenant-closed");

  // Re-evaluación de la regla pura con lo que hay AHORA (la hoja que vio el paciente puede ser vieja).
  const verdict = decideReschedule({
    status: b.status,
    scheduledFor: b.scheduledFor,
    now: o.now,
    attendingAt: portalReceptionMark(b),
    rescheduleMinMinutes: policy?.rescheduleMinMinutes ?? null,
    reschedulesUsed: audits.length,
  });
  const vErr = verdictError(verdict);
  if (vErr || verdict.kind !== "allowed") return err(vErr ?? "notAllowed", `verdict:${"reason" in verdict ? verdict.reason : "?"}`);

  // 4. Grilla pública fresca del día AR del destino (nunca el día del host: en Vercel es UTC y un 22:00 AR cae al día
  //    siguiente), con el motor y sin el propio turno. "ok" es el único veredicto aceptable.
  const dayKey = toARDateKey(o.to);
  if (!isDayKey(dayKey)) return err("slotTaken", "bad-day");
  const fresh = rescheduleView(
    await loadAvailabilityInputs(tx, {
      tenantId,
      practitionerIds: [b.practitionerId],
      serviceId: b.serviceId,
      from: dayKey,
      to: dayKey,
    }),
    b,
  );
  if (!resolvePublicOffer(fresh, b.practitionerId, b.serviceId)) return err("notAllowed", "not-offered");
  const slots = publicDaySlots(fresh, { practitionerId: b.practitionerId, serviceId: b.serviceId, dayKey, now: o.now });
  if (checkPublicSlot(o.to, slots) !== "ok") return err("slotTaken", "slot");
  const slotLocationId = slots.find((s) => s.iso === o.to.toISOString())?.locationId ?? null;

  // 5. Sede de la franja del slot (el paciente no la elige), validada DESPUÉS del lock compartido de sedes.
  if (slotLocationId) {
    const loc = await tx.location.findFirst({
      where: { id: slotLocationId, tenantId, active: true },
      select: { id: true },
    });
    if (!loc) return err("slotTaken", "location-gone");
  }
  // Sala por defecto de la franja, como el turnero (SR-D3: sin chequeo de ocupación ni clave de sala). Archivada →
  // sin sala. La FK compuesta (roomId, locationId) de M4 no admite la sala vieja con otra sede: se recalcula siempre.
  const defaultRoomId = slotLocationId ? defaultRoomFor(fresh, b.practitionerId, o.to, b.durationMin, slotLocationId) : null;
  const roomId =
    defaultRoomId && slotLocationId
      ? ((await lockActiveRoomInTx(tx, { tenantId, roomId: defaultRoomId, locationId: slotLocationId }))?.id ?? null)
      : null;
  const released = await releaseOwnExpiredPublicHold(tx, { tenantId, patientId, scheduledFor: o.to, now: o.now });

  // 6. La MISMA fila. `scheduledFor = expected` y CONFIRMED en el WHERE: con el FOR UPDATE ya no debería fallar, pero
  //    si da 0 se revierte y se dice `stale` (nunca un «listo» sin haber escrito). Las marcas de recordatorio al
  //    paciente se limpian: eran del horario viejo y el cron no avisaría el nuevo (M27, G2). `isOverbooked` pasa a
  //    false: el horario nuevo salió de la grilla con cupo, no es un sobreturno.
  const upd = await tx.booking.updateMany({
    where: { id: b.id, tenantId, patientId, status: "CONFIRMED", scheduledFor: o.from },
    data: {
      scheduledFor: o.to,
      locationId: slotLocationId,
      roomId,
      isOverbooked: false,
      patientReminder24hSentAt: null,
      patientDayReminderSentAt: null,
    },
  });
  if (upd.count !== 1) throw new RescheduleAbort("stale", `update-count-${upd.count}`);

  // 7. Plan (decisión 7): misma sesión; la fecha planificada sigue al turno (I3), con la regla del staff.
  if (b.sessionId) {
    await writeThroughPlanSessionInTx(tx, { tenantId, sessionId: b.sessionId, at: o.to });
  }

  // 8. En la tx del write: el audit existe si y solo si el cambio existe (lo cuenta el tope de 2 y A1).
  await auditInTx(tx, {
    tenantId,
    actorId: userId ?? undefined,
    action: PORTAL_RESCHEDULE_AUDIT_ACTION,
    entity: "Booking",
    entityId: b.id,
    ip: o.ip ?? null,
    userAgent: o.userAgent ?? null,
    // `via` sigue siendo «patient» | «guest» (lo leen CXL y el contador de D-PP-5): el `kind: "ref"` del fixer de PP-W2
    // es solo la forma de pasar la identidad, no cambia quién reprogramó.
    payload: { fromScheduledFor: o.from.toISOString(), toScheduledFor: o.to.toISOString(), via: o.who.kind === "ref" ? "patient" : "guest" },
  });

  return {
    kind: "ok",
    replay: false,
    bookingId: b.id,
    tenantId,
    patientId,
    practitionerId: b.practitionerId,
    from: o.from,
    to: o.to,
    fromRoomId: b.roomId,
    locationId: slotLocationId,
    roomId,
    remaining: verdict.remaining - 1,
    released,
  };
}

/**
 * C-PP-M3 completo: tx + avisos después del commit. Nunca tira: un error inesperado vuelve `generic` (logueado solo
 * con ids y el nombre del error, C-PP6).
 *
 * Después del commit, en este orden (el de CF2 «Orden» del turnero):
 *   1. campana a titulares, profesional del turno y Secretaría (`notifyTenantOwners`): la fila existe antes del
 *      evento realtime, así el refresco de la campana la encuentra;
 *   2. `afterBookingsCommitted` con `prev` y `notify: "moved"` y `by` del paciente: realtime de las dos franjas,
 *      WhatsApp «turno movido» (si el consultorio lo tiene) y push «movido» al profesional (CF4) — el mismo canal que
 *      avisa hoy una reprogramación del staff;
 *   3. mail al paciente (`booking_rescheduled_patient`) con el link de gestión y el token `.ics` firmados sobre el
 *      horario NUEVO (R3: los del horario viejo dan `stale`), con tope de 3 s.
 * Un doble envío (`replay`) no avisa de nuevo; al invitado se le re-emite la cookie igual (si la primera respuesta se
 * perdió, la que tiene el navegador es la vieja).
 */
export async function reschedulePortalBooking(
  who: PortalRescheduleWho,
  input: PortalRescheduleInput,
): Promise<PortalRescheduleResult> {
  const from = toDate(input.expectedScheduledFor);
  const to = toDate(input.toScheduledFor);
  if (!from || !to || typeof input.bookingId !== "string" || input.bookingId.length === 0 || input.bookingId.length > 64) {
    return { ok: false, error: "notAllowed" };
  }
  const now = new Date();
  const scope = whoScope(who);

  let out: PortalRescheduleTxOutcome;
  try {
    // Tope de 10 s (el default de Prisma es 5): la tx ESPERA claves de agenda que puede tener tomadas un candado del
    // día (todas las claves de cupo del profesional) o un alta en lote; con 5 s, una espera legítima se volvía
    // «Transaction already closed» y el paciente veía `generic` sin que nada estuviera mal. La tx en sí es corta.
    out = await prismaService.$transaction(
      (tx) =>
        reschedulePortalBookingInTx(tx, {
          who,
          bookingId: input.bookingId,
          from,
          to,
          now,
          ip: input.ip,
          userAgent: input.userAgent,
        }),
      { timeout: RESCHEDULE_TX_TIMEOUT_MS },
    );
  } catch (e) {
    if (e instanceof RescheduleAbort) {
      logger.info("booking.portal.reschedule_rejected", { tenantId: scope.tenantId, bookingId: input.bookingId, reason: e.reason });
      return { ok: false, error: e.error };
    }
    // P2002 = el índice paciente-instante (`Booking_tenant_patient_slot_active_key`): el paciente ya tiene otro turno
    // que arranca justo a esa hora. La tx se revirtió entera; para él es «ese horario no está».
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      logger.info("booking.portal.reschedule_rejected", { tenantId: scope.tenantId, bookingId: input.bookingId, reason: "patient-slot" });
      return { ok: false, error: "slotTaken" };
    }
    logger.error("booking.portal.reschedule_failed", {
      tenantId: scope.tenantId,
      bookingId: input.bookingId,
      error: e instanceof Error ? e.name : "unknown",
    });
    return { ok: false, error: "generic" };
  }

  if (out.kind === "error") {
    logger.info("booking.portal.reschedule_rejected", { tenantId: scope.tenantId, bookingId: input.bookingId, reason: out.reason });
    return { ok: false, error: out.error };
  }

  const manageCookie =
    who.kind === "guest"
      ? makeBookingManageCookie({ bookingId: out.bookingId, patientId: out.patientId, tenantId: out.tenantId, scheduledFor: out.to })
      : null;

  if (!out.replay) {
    await afterReschedule(out, who);
  }

  return {
    ok: true,
    bookingId: out.bookingId,
    fromScheduledForIso: out.from.toISOString(),
    scheduledForIso: out.to.toISOString(),
    locationId: out.locationId,
    remaining: out.remaining,
    replay: out.replay,
    manageCookie,
  };
}

const AR_WHEN: Intl.DateTimeFormatOptions = {
  weekday: "short",
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "America/Argentina/Buenos_Aires",
};

/** Avisos post-commit. Nunca tira (el turno ya se movió): cada paso tiene su try y su log con ids. */
async function afterReschedule(
  out: Extract<PortalRescheduleTxOutcome, { kind: "ok"; replay: false }>,
  who: PortalRescheduleWho,
): Promise<void> {
  const { tenantId, bookingId } = out;
  // 1. Campana (staff: el nombre del paciente es dato del consultorio, como la respuesta de WhatsApp).
  try {
    const p = await prismaService.patient.findFirst({
      where: { id: out.patientId, tenantId },
      select: { firstName: true, lastName: true },
    });
    const name = `${p?.firstName ?? ""} ${p?.lastName ?? ""}`.trim() || "Un paciente";
    await notifyTenantOwners({
      tenantId,
      // Lo hizo el paciente, no el equipo: el mismo tipo que «avisó que no puede ir» (WA M15).
      kind: NotificationKind.BOOKING_PATIENT_REPLY,
      title: `${name} cambió su turno`,
      body: `Lo pasó del ${out.from.toLocaleString("es-AR", AR_WHEN)} al ${out.to.toLocaleString("es-AR", AR_WHEN)} desde el portal.`,
      link: `/agenda?date=${toARDateKey(out.to)}`,
      alsoPractitionerId: out.practitionerId,
      alsoAgendaOperators: true,
    });
  } catch (e) {
    logger.warn("booking.portal.reschedule_bell_failed", { tenantId, bookingId, error: e instanceof Error ? e.name : "unknown" });
  }

  // 2. Realtime + WhatsApp + push al profesional (`afterBookingsCommitted` nunca tira).
  const refs: BookingChangeRef[] = [
    {
      bookingId,
      practitionerId: out.practitionerId,
      scheduledFor: out.to,
      roomId: out.roomId,
      prev: { practitionerId: out.practitionerId, scheduledFor: out.from, roomId: out.fromRoomId },
      kind: "booking",
      notify: "moved",
    },
    // La reserva vencida liberada en el destino también cambió (la Sala de Espera la saca). Sin `notify`.
    ...(out.released
      ? [{ bookingId: out.released.id, practitionerId: out.released.practitionerId, scheduledFor: out.released.scheduledFor, roomId: out.released.roomId, kind: "booking" as const }]
      : []),
  ];
  // `userId: null` = lo hizo el paciente (`BookingChangeBy`): el profesional recibe el push «movido».
  await afterBookingsCommitted(tenantId, refs, { by: { userId: null, practitionerId: null } });

  // 3. Mail al paciente.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), RESCHEDULE_MAIL_TIMEOUT_MS);
    });
    const r = await Promise.race([sendRescheduledMail(out, who), timeout]);
    logger.info("booking.portal.reschedule_mail", { tenantId, bookingId, result: r });
  } catch (e) {
    logger.warn("booking.portal.reschedule_mail_failed", { tenantId, bookingId, error: e instanceof Error ? e.name : "unknown" });
  } finally {
    clearTimeout(timer);
  }
}

/** Arma y manda el mail «reprogramado» (K-MAIL). Devuelve solo un estado para el log (nunca el email ni el token). */
async function sendRescheduledMail(
  out: Extract<PortalRescheduleTxOutcome, { kind: "ok"; replay: false }>,
  who: PortalRescheduleWho,
): Promise<"sent" | "skipped" | "failed" | "no-recipient"> {
  const b = await prismaService.booking.findFirst({
    where: { id: out.bookingId, tenantId: out.tenantId, patientId: out.patientId },
    select: {
      scheduledFor: true,
      durationMin: true,
      patient: { select: { firstName: true, email: true } },
      // HF-TRN: el snapshot del turnero (ficha existente sin email → al email tipeado, `patientMailRecipient`).
      guestEmail: true,
      guestName: true,
      practitioner: { select: { user: { select: { fullName: true } } } },
      location: { select: { name: true, address: true, city: true } },
      tenant: {
        select: { name: true, slug: true, palette: true, phone: true, whatsapp: true, publicEmail: true, logoStorageKey: true, logoUpdatedAt: true },
      },
    },
  });
  if (!b) return "skipped";
  // La cuenta del portal recibe en su email; el invitado, en el de la ficha (el que dejó en el turnero). HF-TRN (decisión
  // de Martin del 29-nov): ficha existente SIN email → el email tipeado en el turnero (`Booking.guestEmail`), sin
  // escribirlo en la ficha (H4), con el nombre tipeado.
  let accountEmail: string | null = null;
  if (who.kind === "ref") {
    // Por id del UserProfile (la cuenta), no una ficha por `userId` (eso lo prohíbe `portal-identity-guard`).
    const accountId = who.ref.userId;
    const u = await prismaService.userProfile.findUnique({ where: { id: accountId }, select: { email: true } });
    accountEmail = u?.email ?? null;
  }
  const recipient = patientMailRecipient({
    accountEmail,
    patientEmail: b.patient?.email,
    patientFirstName: b.patient?.firstName,
    guestEmail: b.guestEmail,
    guestName: b.guestName,
  });
  const to = recipient.to;
  const appUrl = env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "");
  const t = b.tenant;
  // D-PP-15 / `PublicClinic.logoUrl`: la ruta del logo solo sirve con forma de slug de sede y no reservado.
  const logoPath = isSiteSlugShape(t.slug) && !RESERVED_SLUGS.has(t.slug) ? siteLogoUrl(t.slug, t.logoStorageKey, t.logoUpdatedAt) : null;
  const sign = { bookingId: out.bookingId, patientId: out.patientId, tenantId: out.tenantId, scheduledFor: out.to };
  const dto: PatientBookingMailDto = {
    tenantId: out.tenantId,
    bookingId: out.bookingId,
    to,
    patientFirstName: recipient.firstName,
    clinic: {
      name: t.name,
      logoUrl: logoPath ? `${appUrl}${logoPath}` : null,
      palette: t.palette,
      whatsappE164: toWhatsAppE164(t.whatsapp),
      phone: publicClinicPhone(t.phone),
      replyTo: t.publicEmail,
    },
    practitionerName: publicPractitionerName(b.practitioner.user?.fullName),
    scheduledFor: b.scheduledFor,
    durationMin: b.durationMin,
    location: b.location
      ? { name: b.location.name, address: [b.location.address, b.location.city].filter((x) => x && x.trim()).join(", ") || null }
      : null,
  };
  const mail = buildPatientBookingMail(
    dto,
    {
      type: "rescheduled",
      by: "patient",
      previousScheduledFor: out.from,
      // R3: firmados sobre el horario NUEVO; los del viejo quedaron `stale` con el UPDATE.
      manageUrl: `${appUrl}${bookingManageLinkPath(out.bookingId, signBookingManageToken(sign))}`,
      icsToken: signBookingIcsToken(sign),
    },
    { appUrl },
  );
  if (!mail) return "no-recipient";
  const r = await sendEmail(mail);
  return r.ok ? "sent" : r.skipped ? "skipped" : "failed";
}

// ─────────────────────────────────────────────────────────────────────────────
// Horarios para la pantalla «Cambiar día y horario» (UI-RSC / UI-CLI)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Por qué no se ofrece: `verdict` = `decideReschedule` no lo deja (la UI pinta la nota de contacto de K-SELF);
 * `not-offered` = el servicio no se ofrece online con ese profesional (servicio PRIVATE o deshabilitado: la grilla
 * pública no existe; va al consultorio); `not-found` = no es un turno de esta ficha (o el consultorio está cerrado).
 */
export type RescheduleSlotsUnavailable =
  | { kind: "unavailable"; reason: "verdict"; verdict: RescheduleVerdict }
  | { kind: "unavailable"; reason: "not-offered" | "not-found" };

export type RescheduleSlotsResult =
  | { kind: "ok"; remaining: number; currentIso: string; slots: PublicSlot[] }
  | RescheduleSlotsUnavailable;

export type RescheduleSlotWindowResult =
  | { kind: "ok"; remaining: number; currentIso: string; window: PublicSlotWindow }
  | RescheduleSlotsUnavailable;

/**
 * Fixer de PP-W2 (M1): la consulta de horarios recibe la MISMA identidad que la escritura (`who`), no
 * `{ tenantId, patientId }` sueltos: el consultorio y la ficha salen de la sesión o de la cookie firmada.
 */
type SlotsQuery = { who: PortalRescheduleWho; bookingId: string };

/** Lectura común (sin lock): turno de la ficha, consultorio abierto y veredicto con el contador del audit. */
async function rescheduleContext(q: SlotsQuery, now: Date) {
  // La cookie del invitado es de UN turno (C-PP4): otro turno = no existe para él.
  if (q.who.kind === "guest" && q.who.claims.bookingId !== q.bookingId) return { kind: "unavailable" as const, reason: "not-found" as const };
  const { tenantId, patientId } = whoScope(q.who);
  const b = await prismaService.booking.findFirst({
    where: { id: q.bookingId, tenantId, patientId },
    select: BOOKING_SELECT,
  });
  if (!b) return { kind: "unavailable" as const, reason: "not-found" as const };
  const [tenant, policy] = await Promise.all([
    prismaService.tenant.findUnique({ where: { id: tenantId }, select: TENANT_ACCESS_SELECT }),
    // BC3 C-AUS1 / D-AUS-5: plazo del profesional del turno (el mismo que vuelve a mirar la escritura).
    loadEffectiveBookingPolicyInTx(prismaService, tenantId, b.practitionerId, { now }),
  ]);
  if (!tenant || !publicSurfacesOpenFor(tenant, now)) return { kind: "unavailable" as const, reason: "not-found" as const };
  const audits = await portalRescheduleAudits(prismaService, tenantId, b.id);
  const verdict = decideReschedule({
    status: b.status,
    scheduledFor: b.scheduledFor,
    now,
    attendingAt: portalReceptionMark(b),
    rescheduleMinMinutes: policy?.rescheduleMinMinutes ?? null,
    reschedulesUsed: audits.length,
  });
  if (verdict.kind !== "allowed") return { kind: "unavailable" as const, reason: "verdict" as const, verdict };
  return { kind: "ok" as const, b, verdict, tenantId };
}

/** El horario actual del turno no es un destino (moverlo a donde ya está no es un cambio). */
function withoutCurrent(slots: PublicSlot[], currentIso: string): PublicSlot[] {
  return slots.filter((s) => s.iso !== currentIso);
}

/**
 * La grilla pública de UN día AR para el turno (mismo profesional y servicio, sin el propio turno, con su duración):
 * la MISMA vista que valida `reschedulePortalBookingInTx`. Identidad: el caller ya autorizó (C-PP1/C-PP4); acá se
 * ata a `(tenantId, patientId, bookingId)`. Sin rate limit propio: lo pone el wrapper `"use server"` (MGA).
 */
export async function listRescheduleSlots(q: SlotsQuery & { day: string }): Promise<RescheduleSlotsResult> {
  const now = new Date();
  if (!isDayKey(q.day)) return { kind: "unavailable", reason: "not-found" };
  const ctx = await rescheduleContext(q, now);
  if (ctx.kind !== "ok") return ctx;
  const { b, verdict, tenantId } = ctx;
  const input = rescheduleView(
    await loadAvailabilityInputs(prismaService, {
      tenantId,
      practitionerIds: [b.practitionerId],
      serviceId: b.serviceId,
      from: q.day,
      to: q.day,
    }),
    b,
  );
  if (!resolvePublicOffer(input, b.practitionerId, b.serviceId)) return { kind: "unavailable", reason: "not-offered" };
  const currentIso = b.scheduledFor.toISOString();
  const slots = publicDaySlots(input, { practitionerId: b.practitionerId, serviceId: b.serviceId, dayKey: q.day, now });
  return { kind: "ok", remaining: verdict.remaining, currentIso, slots: withoutCurrent(slots, currentIso) };
}

/**
 * La ventana de días hábiles (TP-1, la del turnero: 5 hábiles, «Completo», «Siguientes ›») para el turno. Misma vista
 * que el día suelto y que la escritura. `from` = día AR desde donde mirar (default hoy AR; uno pasado arranca hoy).
 * Misma recarga que `listPublicSlotWindow` cuando la anticipación cae al final de las 6 semanas cargadas.
 */
export async function listRescheduleSlotWindow(q: SlotsQuery & { from?: string | null }): Promise<RescheduleSlotWindowResult> {
  const now = new Date();
  if (q.from != null && !isDayKey(q.from)) return { kind: "unavailable", reason: "not-found" };
  const ctx = await rescheduleContext(q, now);
  if (ctx.kind !== "ok") return ctx;
  const { b, verdict, tenantId } = ctx;

  const today = toARDateKey(now);
  const fromDay = q.from && q.from > today ? q.from : today;
  const maxDay = addDays(today, PUBLIC_MAX_AHEAD_DAYS);
  const empty: PublicSlotWindow = { days: [], nextFrom: null, reachedEnd: true, skippedFrom: null };
  const currentIso = b.scheduledFor.toISOString();
  if (fromDay > maxDay) return { kind: "ok", remaining: verdict.remaining, currentIso, window: empty };
  const scanEnd = addDays(fromDay, PUBLIC_WINDOW_SCAN_DAYS - 1);
  const lastDay = scanEnd < maxDay ? scanEnd : maxDay;

  const load = async (from: string, to: string) =>
    rescheduleView(
      await loadAvailabilityInputs(prismaService, {
        tenantId,
        practitionerIds: [b.practitionerId],
        serviceId: b.serviceId,
        from,
        to,
      }),
      b,
    );
  let scanFrom = fromDay;
  let scanLast = lastDay;
  let input = await load(scanFrom, scanLast);
  const offer = resolvePublicOffer(input, b.practitionerId, b.serviceId);
  if (!offer) return { kind: "unavailable", reason: "not-offered" };
  const leadDay = publicLeadDay(offer, now);
  if (leadDay > addDays(lastDay, -PUBLIC_WINDOW_DAYS) && leadDay <= maxDay) {
    const end = addDays(leadDay, PUBLIC_WINDOW_SCAN_DAYS - 1);
    const reloadLast = end < maxDay ? end : maxDay;
    if (reloadLast > lastDay) {
      scanFrom = leadDay > fromDay ? leadDay : fromDay;
      scanLast = reloadLast;
      input = await load(scanFrom, scanLast);
    }
  }
  const w = publicSlotWindow(input, {
    practitionerId: b.practitionerId,
    serviceId: b.serviceId,
    fromDay: scanFrom,
    lastDay: scanLast,
    now,
  });
  // Sin el horario actual; un día que solo tenía ése libre pasa a «Completo».
  const days = w.days.map((d) => {
    const slots = withoutCurrent(d.slots, currentIso);
    return { ...d, slots, status: slots.length > 0 ? d.status : ("full" as const) };
  });
  return { kind: "ok", remaining: verdict.remaining, currentIso, window: { ...w, days } };
}
