"use server";

/**
 * Public booking — server actions used by the unauthenticated turnero
 * at `/c/[slug]/booking`. Everything reachable from a stranger lives
 * here, with explicit tenant resolution by slug (no actor context).
 *
 * Security model:
 *   - All inputs are rate-limited (per IP).
 *   - Switch del turnero (EV0, `Tenant.publicBookingEnabled`, opt-in) Y acceso
 *     del consultorio (BO2-D, `publicSurfacesOpen`: suspendido/baja cierran): cerrado,
 *     `listPublicSlots`/`findFirstPublicSlot` responden como un slug
 *     inexistente y `submitPublicBooking` rechaza antes de escribir.
 *   - CF4 PUB (M6): `getPublicClinic` y `getPublicBookingStatus` ya NO viven acá
 *     (se llaman solo desde server components / route handlers): están en
 *     `lib/public-booking-read-internal.ts` (server-only), así dejan de ser
 *     endpoints RPC que cualquiera podía invocar con un action id.
 *   - `submitPublicBooking` NEVER writes to an existing Patient row (H4):
 *     it matches by normalized DNI and puts a differing contact on the
 *     booking snapshot (`guest*`) for the kine to review.
 *   - The PII prefill lookup (`findPatientByEmail`) is NOT exported from
 *     this file — it lives in `lib/public-booking-internal.ts` and is
 *     only callable from a server context that has already validated a
 *     Supabase session.
 */
import { cookies, headers } from "next/headers";
import { z } from "zod";
// No-Actor surface (anonymous turnero) → service channel (BYPASSRLS). See lib/db.ts#prismaService.
import { NotificationKind, Prisma } from "@prisma/client";
import { prismaService as prisma } from "@/lib/db";
import { notifyTenantOwners } from "@/lib/notifications-internal";
import { turneroChargeExpiresAt, turneroReplayStep } from "@/lib/public-booking-payment";
import { SLOT_BLOCKED_ERROR } from "@/lib/online-payments-copy";
import { decideOnlineCharge, type OnlineChargeDecision } from "@/lib/online-charge-logic";
import {
  cancelTurneroChargeWithoutPreference,
  createTurneroChargeInTx,
  loadPublicChargeContext,
  openTurneroPreference,
  resolvePublicCopagoCents,
} from "@/lib/public-booking-charge-internal";
import { isHoldingCapacity, publicPaymentWindowOpen } from "@/lib/booking-capacity";
import { afterBookingsCommitted, type BookingChangeRef } from "@/lib/booking-events-internal";
// CF4 (PNP, D-CF4-2): «Paciente nuevo» a los Titulares cuando el turnero crea la ficha. Sin VAPID: 0 sentencias.
import { notifyPatientPush, type PushEventsOutcome } from "@/lib/push-events-internal";
import { logger } from "@/lib/logger";
import { rateLimit } from "@/lib/rate-limit";
import { clientIp } from "@/lib/client-ip";
import { toARDateKey } from "@/lib/datetime-ar";
import { loadAvailabilityInputs } from "@/lib/availability-loader";
import { lockTenantLocationsShared } from "@/lib/location-lock";
import {
  capacityKeysForWindow,
  hourKeyForStart,
  lockAgendaKeysMany,
  practitionerDayKeysForWindow,
} from "@/lib/booking-cap-lock";
import { lockActiveRoomInTx } from "@/lib/booking-rooms-internal";
import { defaultRoomFor } from "@/lib/availability/rooms";
import { addDays, isDayKey } from "@/lib/availability";
import {
  PUBLIC_FIRST_FREE_HORIZON_DAYS,
  PUBLIC_MAX_AHEAD_DAYS,
  PUBLIC_WINDOW_DAYS,
  PUBLIC_WINDOW_SCAN_DAYS,
  checkPublicSlot,
  earliestPublicLeadDay,
  firstPublicSlotAcross,
  publicDaySlots,
  publicLeadDay,
  publicLeadWindowHasFree,
  publicSlotWindow,
  resolvePublicOffer,
} from "@/lib/public-booking-slots";
import { buildLeadContact, consentCoversLeadContact } from "@/lib/public-lead-contact";
import {
  buildInsuredContact,
  insuredContactEligible,
} from "@/lib/public-insured-contact";
import { notifyPractitionerOfOnlineBooking, type ProNotifyOutcome } from "@/lib/booking-pro-notify-internal";
import {
  PUBLIC_BOOKING_SWITCH_SELECT,
  PUBLIC_PARTICULAR_CHARGE_NOTE,
  TURNERO_SELF_SESSION_ERROR,
  isClaimableTurneroBooking,
  isPublicTurneroOpen,
  notifyPatientOfOnlineBooking,
  promoteHeldPublicBookingInTx,
  releaseOwnExpiredPublicHold,
  resolvePublicPatient,
  resolveTurneroSelf,
  turneroWhatsAppActive,
  type PatientNotifyOutcome,
  type TurneroSelf,
} from "@/lib/public-booking-internal";
// PP (CLAIM-TRN, C-PP3): prueba de reclamo `ks_claim`, pedido de vínculo (R1) y link de gestión del resultado (R7).
import { PORTAL_CLAIM_COOKIE, makePortalClaimCookie, portalClaimCookieOptions, portalClaimCookieTtlS } from "@/lib/portal-claim-token";
import { requestPortalLinkForAccount } from "@/lib/portal-link-internal";
import {
  bookingIcsLinkPath,
  bookingManageLinkPath,
  signBookingIcsToken,
  signBookingManageToken,
} from "@/lib/booking-manage-token";
import { WA_CONSENT_VERSION } from "@/lib/whatsapp/types";
import { missingTurneroReason } from "@/lib/public-wizard-state";
import { publicPractitionerWhere } from "@/lib/public-booking-read-internal";
import type { ActionResult } from "@/lib/validation";
import { publicPractitionerName } from "@/lib/display-name";
import {
  FirstPublicSlotSchema,
  ListPublicSlotWindowSchema,
  ListPublicSlotsSchema,
  SubmitSchema,
  normalizeDocumentId,
  type FirstPublicSlotInput,
  type ListPublicSlotWindowInput,
  type ListPublicSlotsInput,
  type PublicFirstSlot,
  type PublicInsuredContact,
  type PublicLeadContact,
  type PublicSlot,
  type PublicSlotWindow,
  type SubmitPublicBookingInput,
  type SubmitPublicBookingResult,
  type TurneroWaConsentOutcome,
} from "@/lib/public-booking-types";
import { decideTurneroWaConsent, turneroConsentFitsFicha } from "@/lib/public-booking-wa-consent";
// INT-W1: del módulo hoja, no de `bookings-core` (arrastraría `react.cache` a la cadena del wizard; ver el módulo).
import { importUndoneDbRejection } from "@/lib/booking-import-undone";

function callerIp(): string {
  const h = headers();
  return clientIp(h);
}

// ──────────────────────────────────────────────────────────────────────
// Public reads
// ──────────────────────────────────────────────────────────────────────

/**
 * Tenant por slug + profesional con membresía aceptada (o null). Con el
 * turnero apagado también null (EV0): cubre `listPublicSlots` y
 * `findFirstPublicSlot`, que si no seguían exponiendo la densidad de agenda de
 * un consultorio que no toma turnos online.
 *
 * CF2 (D-CF2-10, brief T.B): devuelve `{ tenant, practitioner }` con lo que necesita el contacto dentro de la
 * anticipación (`leadContact` de `listPublicSlotWindow`): el nombre del consultorio y el número / opt-in /
 * consentimiento del profesional, como columnas de las MISMAS dos lecturas de siempre (0 sentencias nuevas). El
 * nombre del profesional NO: `user: { select }` es una relación y Prisma 5 (sin `relationJoins`) la trae con un SELECT
 * aparte, medido +1 sentencia en CADA ventana (14 → 15, `[CF2-TS1-L8]`). Se lee solo cuando el contacto sale.
 * Sin profesional («cualquier profesional») `practitioner` es null: ahí nunca hay contacto.
 */
async function resolvePublicTarget(tenantSlug: string, practitionerId: string | null) {
  const tenant = await prisma.tenant.findUnique({
    where: { slug: tenantSlug },
    select: { id: true, name: true, ...PUBLIC_BOOKING_SWITCH_SELECT },
  });
  if (!tenant || !isPublicTurneroOpen(tenant)) return null;
  if (!practitionerId) return { tenant, practitioner: null };
  const practitioner = await prisma.practitioner.findFirst({
    where: { id: practitionerId, ...publicPractitionerWhere(tenant.id) },
    select: {
      id: true,
      contactWhatsapp: true,
      showContactInLeadWindow: true,
      contactConsentAt: true,
      contactConsentVersion: true,
      userId: true,
    },
  });
  if (!practitioner) return null;
  return { tenant, practitioner };
}

/**
 * Horarios de un día AR para (profesional, servicio[, sede]). Motor de B3.2:
 * franjas del profesional, excepciones, bloqueos (duros), PractitionerService
 * (solo habilitado + PUBLIC; duración, cupo, anticipación y horizonte propios).
 * Misma función que valida el submit (`publicDaySlots`).
 */
export async function listPublicSlots(raw: ListPublicSlotsInput): Promise<PublicSlot[]> {
  // Rate-limit slot polling so an attacker can't enumerate booking density.
  const rl = await rateLimit(`pub:slots:${callerIp()}`, {
    limit: 60,
    windowMs: 60_000,
  });
  // Signal the throttle distinctly instead of returning [] — otherwise the
  // wizard renders "no atiende este día" when the real cause is "esperá un
  // momento". Leaks no agenda density (no per-slot info in the message).
  if (!rl.ok) throw new Error("RATE_LIMITED");

  const parsed = ListPublicSlotsSchema.safeParse(raw);
  if (!parsed.success || !isDayKey(parsed.data.date)) return [];
  const input = parsed.data;

  const target = await resolvePublicTarget(input.tenantSlug, input.practitionerId);
  if (!target) return [];
  const { tenant } = target;

  // Día anclado a la pared AR (no al host: en Vercel es UTC). Ids ajenos al
  // tenant (servicio, sede) el loader los descarta → lista vacía.
  const availability = await loadAvailabilityInputs(prisma, {
    tenantId: tenant.id,
    practitionerIds: [input.practitionerId],
    serviceId: input.serviceId,
    excludeArchivedService: true, // BC4 (C-ARC4 (c)): el turnero no ofrece un servicio archivado
    locationId: input.locationId,
    from: input.date,
    to: input.date,
  });
  return publicDaySlots(availability, {
    practitionerId: input.practitionerId,
    serviceId: input.serviceId,
    dayKey: input.date,
    locationId: input.locationId ?? null,
    now: new Date(),
  });
}

/**
 * TP-1 (plan §22.5, TP-D2): los 5 días HÁBILES del profesional desde `from` (default hoy AR), con solo sus horarios
 * libres y «Completo» para los hábiles sin lugar; si los 5 están completos, avanza sola (`skippedFrom`). Reemplaza en
 * el wizard a `listPublicSlots` día por día (que queda como legado).
 *
 * Costo: UN hit de rate limit (mismo bucket `pub:slots:<ip>` que la lista: es la misma lectura de densidad de agenda)
 * y UNA carga del loader sobre `[from, min(from + 41, hoy + 90)]`: el loader hace las mismas queries para un día que
 * para 42 (el rango solo cambia los `where`), y el recorrido de días es puro (`publicSlotWindow`). Antes el wizard
 * pagaba un request + ~14 queries por cada día que el paciente miraba.
 *
 * Mismas compuertas que `listPublicSlots` (turnero del consultorio abierto, profesional público con
 * `resolvePublicTarget`, servicio ofrecido online por el motor) y misma grilla que valida el submit. Input inválido,
 * consultorio cerrado o servicio ajeno → ventana vacía (como el `[]` de la lista); el throttle tira `RATE_LIMITED`.
 */
export async function listPublicSlotWindow(raw: ListPublicSlotWindowInput): Promise<PublicSlotWindow> {
  const rl = await rateLimit(`pub:slots:${callerIp()}`, { limit: 60, windowMs: 60_000 });
  if (!rl.ok) throw new Error("RATE_LIMITED");

  const empty: PublicSlotWindow = { days: [], nextFrom: null, reachedEnd: true, skippedFrom: null };
  const parsed = ListPublicSlotWindowSchema.safeParse(raw);
  if (!parsed.success || (parsed.data.from != null && !isDayKey(parsed.data.from))) return empty;
  const input = parsed.data;

  // Hoy AR (no el del host: en Vercel es UTC y un sábado 22:30 ya sería domingo). Un `from` pasado arranca hoy.
  const now = new Date();
  const today = toARDateKey(now);
  const fromDay = input.from && input.from > today ? input.from : today;
  const maxDay = addDays(today, PUBLIC_MAX_AHEAD_DAYS);
  if (fromDay > maxDay) return empty;
  const scanEnd = addDays(fromDay, PUBLIC_WINDOW_SCAN_DAYS - 1);
  const lastDay = scanEnd < maxDay ? scanEnd : maxDay;

  const target = await resolvePublicTarget(input.tenantSlug, input.practitionerId);
  // `practitionerId` es obligatorio en el schema: con target, el profesional siempre vino (el `?.` es para el tipo).
  if (!target?.practitioner) return empty;
  const { tenant, practitioner } = target;

  const load = (from: string, to: string) =>
    loadAvailabilityInputs(prisma, {
      tenantId: tenant.id,
      practitionerIds: [input.practitionerId],
      serviceId: input.serviceId,
      excludeArchivedService: true, // BC4 (C-ARC4 (c)): el turnero no ofrece un servicio archivado
      locationId: input.locationId,
      from,
      to,
    });
  let scanFrom = fromDay;
  let scanLast = lastDay;
  let availability = await load(scanFrom, scanLast);
  // CF2 (D-CF2-10): ¿hay lugar libre HOY dentro de la anticipación? Con el input de ESTA primera carga y ANTES de la
  // recarga de abajo: la primera arranca hoy y cubre 6 semanas (hoy..hoy+2 que mira `publicLeadWindowHasFree`); la
  // recarga arranca en el día de anticipación y ya no ve los huecos de hoy. Solo para la ventana de hoy (la de
  // «Siguientes ›» no lo necesita) y solo con opt-in + número + consentimiento: el chequeo puro va al final porque es
  // el único que recorre slots. Recién con todo eso se gasta el rate limit propio (una IP que pide la ventana de hoy
  // en loop no saca el número más de 20 veces cada 10 min); excedido → se omite EN SILENCIO (la ventana sale igual,
  // el wizard muestra lo de siempre). El número nunca va a un log.
  let leadContact: PublicLeadContact | null = null;
  if (
    fromDay === today &&
    practitioner.showContactInLeadWindow &&
    practitioner.contactWhatsapp &&
    practitioner.contactConsentAt &&
    // CF2-ZF3 (ZA-2): el consentimiento vale para el texto que aceptó. Si `LEAD_CONTACT_CONSENT_VERSION` cambia (otro
    // texto legal), el número no sale hasta que vuelva a aceptar en Configuración → Mi agenda (que re-sella solo si la
    // versión no es la vigente, `practitioner-self-settings-logic.ts`). Antes bastaba con que hubiera una fecha.
    // CF3 (D-CF3-5): el v1 (que hablaba solo de este uso) sigue valiendo acá; el v2 también (`consentCoversLeadContact`).
    consentCoversLeadContact(practitioner.contactConsentVersion) &&
    publicLeadWindowHasFree(availability, {
      practitionerId: input.practitionerId,
      serviceId: input.serviceId,
      locationId: input.locationId ?? null,
      now,
    })
  ) {
    const lrl = await rateLimit(`pub:leadcontact:${callerIp()}`, { limit: 20, windowMs: 600_000 });
    if (lrl.ok) {
      // +1 lectura SOLO acá (contacto que sale, ya con el rate limit gastado), no en cada ventana: ver `resolvePublicTarget`.
      const user = await prisma.userProfile.findUnique({ where: { id: practitioner.userId }, select: { fullName: true } });
      leadContact = buildLeadContact({
        // DIR-0: el nombre público nunca cae al email (`publicPractitionerName`), igual que en `getPublicClinic`.
        name: publicPractitionerName(user?.fullName),
        e164: practitioner.contactWhatsapp,
        tenantName: tenant.name,
      });
    }
  }
  // CF (decisión 6): la anticipación del consultorio llega a 8 semanas y la búsqueda mira 6. Si el día de
  // anticipación cae en los últimos `PUBLIC_WINDOW_DAYS` de lo cargado (o después), lo cargado no alcanza para 5
  // hábiles: se vuelve a cargar desde ese día. SOLO en ese caso (+1 carga): con los 60' de siempre cae hoy o mañana y
  // el costo del TP-1 (una carga) no cambia. La anticipación se lee de la oferta ya cargada (PS > consultorio > 60,
  // `resolvePublicOffer`), así que no hay lectura previa de configuración.
  const offer = resolvePublicOffer(availability, input.practitionerId, input.serviceId);
  if (offer) {
    const leadDay = publicLeadDay(offer, now);
    if (leadDay > addDays(lastDay, -PUBLIC_WINDOW_DAYS) && leadDay <= maxDay) {
      const end = addDays(leadDay, PUBLIC_WINDOW_SCAN_DAYS - 1);
      const reloadLast = end < maxDay ? end : maxDay;
      if (reloadLast > lastDay) {
        scanFrom = leadDay > fromDay ? leadDay : fromDay;
        scanLast = reloadLast;
        availability = await load(scanFrom, scanLast);
      }
    }
  }
  const out = publicSlotWindow(availability, {
    practitionerId: input.practitionerId,
    serviceId: input.serviceId,
    fromDay: scanFrom,
    lastDay: scanLast,
    locationId: input.locationId ?? null,
    now,
  });
  // Clave OMITIDA si no hay contacto (no `undefined`): la ventana de siempre queda igual byte a byte.
  return leadContact ? { ...out, leadContact } : out;
}

/**
 * "Cualquier profesional" (B3.2): el primer horario libre de la grilla
 * pública entre quienes ofrecen el servicio online (y aceptan la cobertura,
 * si viene), desde `fromDate` (default hoy AR) por
 * `PUBLIC_FIRST_FREE_HORIZON_DAYS` días. null = nadie tiene lugar (o el
 * servicio/cobertura no es del consultorio). El wizard actual NO la usa; es
 * para B5.6. Lo devuelto se reserva con `submitPublicBooking` usando el
 * `practitionerId` y el `iso` (mismo motor: no puede salir "off-grid").
 */
export async function findFirstPublicSlot(raw: FirstPublicSlotInput): Promise<PublicFirstSlot | null> {
  // Mismo bucket que la lista: es otra forma de leer densidad de agenda.
  const rl = await rateLimit(`pub:slots:${callerIp()}`, { limit: 60, windowMs: 60_000 });
  if (!rl.ok) throw new Error("RATE_LIMITED");

  const parsed = FirstPublicSlotSchema.safeParse(raw);
  if (!parsed.success) return null;
  const input = parsed.data;
  const now = new Date();
  const today = toARDateKey(now);
  const fromDay = input.fromDate && isDayKey(input.fromDate) && input.fromDate > today ? input.fromDate : today;

  const target = await resolvePublicTarget(input.tenantSlug, null);
  if (!target) return null;
  const { tenant } = target;
  if (input.insurerId) {
    // Una cobertura ajena/inactiva no filtra nada en el motor (sin fila =
    // aceptada): mejor no ofrecer que ofrecer a quien no la acepta.
    const ins = await prisma.insurer.findFirst({
      where: { id: input.insurerId, tenantId: tenant.id, active: true },
      select: { id: true },
    });
    if (!ins) return null;
  }

  // Sin `practitionerIds`: el loader trae los reservables; PL-2f: solo los
  // prendidos en el turnero (`publicBookingOnly`, mismo where que `publicPractitionerWhere`).
  const load = (from: string) =>
    loadAvailabilityInputs(prisma, {
      tenantId: tenant.id,
      publicBookingOnly: true,
      serviceId: input.serviceId,
      excludeArchivedService: true, // BC4 (C-ARC4 (c)): el turnero no ofrece un servicio archivado
      locationId: input.locationId,
      from,
      to: addDays(from, PUBLIC_FIRST_FREE_HORIZON_DAYS - 1),
    });
  const search = (availability: Awaited<ReturnType<typeof load>>, from: string) =>
    firstPublicSlotAcross(availability, {
      serviceId: input.serviceId,
      practitionerIds: availability.templates.map((t) => t.practitionerId),
      insurerId: input.insurerId ?? null,
      locationId: input.locationId ?? null,
      fromDay: from,
      now,
    });
  const availability = await load(fromDay);
  const hit = search(availability, fromDay);
  if (hit) return hit;
  // CF (decisión 6): con una anticipación de semanas (consultorio o PS) los 14 días desde hoy son todos
  // `anticipacion-minima` y respondía «nadie tiene lugar». El inicio se corre al día de anticipación MÁS TEMPRANO
  // entre las ofertas y se mira el horizonte desde ahí. Solo si la primera búsqueda no encontró nada (el primer
  // horario libre no puede estar antes de ese día, así que el resultado es el mismo que arrancar ahí) y el día cae
  // después del inicio: con los 60' de siempre no hay carga de más salvo pasada la última franja del día.
  const leadDay = earliestPublicLeadDay(availability, {
    serviceId: input.serviceId,
    practitionerIds: availability.templates.map((t) => t.practitionerId),
    insurerId: input.insurerId ?? null,
    now,
  });
  if (!leadDay || leadDay <= fromDay || leadDay > addDays(today, PUBLIC_MAX_AHEAD_DAYS)) return null;
  return search(await load(leadDay), leadDay);
}

// ──────────────────────────────────────────────────────────────────────
// WhatsApp del profesional para pacientes con obra social (CF3, D-CF3-5)
// ──────────────────────────────────────────────────────────────────────

const InsuredContactInput = z.object({
  slug: z.string().min(1).max(80),
  practitionerId: z.string().min(1).max(64),
});

/**
 * CF3 (D-CF3-5, decisión 1 de Martin): a un paciente que declaró obra social el turnero no le muestra precio y le
 * ofrece escribirle al profesional para consultar el convenio. El número NUNCA va en el HTML (`getPublicClinic` manda
 * solo `insuredContactAvailable`): lo pide el wizard con esta action cuando el paciente llega al resumen.
 *
 * Barreras, en orden:
 *   1. Rate limit propio por IP ANTES de tocar la base (molde del contacto de CF2: 20 cada 10 min): la action es un
 *      oráculo «slug + id → número» y no tiene que servir para cosechar números en loop. Excedido → `rate_limited`.
 *   2. zod; turnero del consultorio abierto (switch + acceso, como `resolvePublicTarget`); profesional reservable EN
 *      ESE consultorio (`publicPractitionerWhere`: membresía, rol clínico, no suspendido, prendido en el turnero).
 *   3. Opt-in `showContactForInsured` + consentimiento v2 + celular válido (`insuredContactEligible`, la MISMA regla del
 *      booleano del payload).
 * Cualquier «no» responde el mismo `none` (no dice cuál). El texto prearmado no lleva PHI (`INSURED_CONTACT_MESSAGE`).
 * El número no va a ningún log.
 */
export async function getInsuredContact(slug: string, practitionerId: string): Promise<PublicInsuredContact> {
  const lrl = await rateLimit(`pub:insuredcontact:${callerIp()}`, { limit: 20, windowMs: 600_000 });
  if (!lrl.ok) return { ok: false, reason: "rate_limited" };
  const none: PublicInsuredContact = { ok: false, reason: "none" };
  const parsed = InsuredContactInput.safeParse({ slug, practitionerId });
  if (!parsed.success) return none;

  const tenant = await prisma.tenant.findUnique({
    where: { slug: parsed.data.slug },
    select: { id: true, ...PUBLIC_BOOKING_SWITCH_SELECT },
  });
  if (!tenant || !isPublicTurneroOpen(tenant)) return none;
  const p = await prisma.practitioner.findFirst({
    where: { id: parsed.data.practitionerId, ...publicPractitionerWhere(tenant.id) },
    select: {
      showContactForInsured: true,
      contactWhatsapp: true,
      contactConsentAt: true,
      contactConsentVersion: true,
      userId: true,
    },
  });
  if (!p || !insuredContactEligible(p)) return none;
  // El nombre solo cuando el contacto sale (relación = otra sentencia, como en la ventana de CF2).
  const user = await prisma.userProfile.findUnique({ where: { id: p.userId }, select: { fullName: true } });
  return buildInsuredContact({ ...p, name: publicPractitionerName(user?.fullName) }) ?? none;
}

// ──────────────────────────────────────────────────────────────────────
// Submit booking
// ──────────────────────────────────────────────────────────────────────

const PUBLIC_BOOKING_CLOSED_ERROR = "Este consultorio no toma turnos online.";
const SLOT_UNAVAILABLE_ERROR ="Ese horario se acaba de ocupar o ya no se puede reservar online. Elegí otro.";
const SLOT_OFF_GRID_ERROR = "Ese horario no está disponible para reservar online. Elegí otro.";
/**
 * T3 (AS-D9 / C-AS3): los rechazos «el horario ya no es reservable» llevan `fieldErrors.scheduledFor` además del copy,
 * para que el wizard los distinga sin comparar textos y vuelva a pedir la ventana. Casos: el paso de la grilla cambió
 * con el deploy (un asistente abierto con la grilla de 45 manda un 10:45 que en la de 30 es off-grid), se llenó el
 * tope por intervalo o el cupo, o un bloqueo/sede nuevo sacó el horario. El copy no cambia.
 */
const slotGone = (error: string) => ({ ok: false as const, error, fieldErrors: { scheduledFor: [error] } });
const SAME_SLOT_ERROR = "Ya tenés un turno reservado en ese horario.";
const GENERIC_SUBMIT_ERROR = "No pudimos registrar la reserva. Probá de nuevo en unos minutos.";
const CANCELLED_REPLAY_ERROR = "Ese turno fue cancelado. Recargá la página para reservar de nuevo.";
/** TP-0: el reintento de un PENDING cuyo plazo ya pasó (CF4: la pasarela de 15 min con cobro; el cupo se pudo dar a otro). */
const HOLD_EXPIRED_ERROR = "Tu reserva venció. Volvé a elegir el horario.";
/** TP-0: hay un pago AUTHORIZED en curso sobre ese turno; lo resuelve el webhook, no un reintento del wizard. */
const PAYMENT_IN_FLIGHT_ERROR = "Ya hay un pago en proceso para este turno. Esperá la confirmación de Mercado Pago.";
/** T5 (§25.5, TP-D29): REQUIRED con MP caído. El turno queda PENDING con su cobro; el reintento usa el mismo cobro. */
const PAYMENT_UNAVAILABLE_ERROR = "No pudimos abrir Mercado Pago. Probá de nuevo en unos minutos.";

/**
 * TP-0 (H-TP3): una reserva online sin cobro no le avisaba a nadie (el único aviso era el del webhook al acreditar).
 * Al titular/administradores, al profesional del turno y a quien opera la agenda (la Secretaria). Lo llama el caller
 * UNA vez, después del commit que dejó el turno CONFIRMED (alta o promoción con count 1), nunca en un replay.
 */
async function notifyPublicReservation(
  tenantId: string,
  b: { practitionerId: string; scheduledFor: Date; serviceName: string; who: string }
) {
  await notifyTenantOwners({
    tenantId,
    kind: NotificationKind.BOOKING_CREATED,
    title: "Turno online reservado",
    body: `${b.serviceName} · ${b.who} · ${b.scheduledFor.toLocaleString("es-AR", {
      weekday: "short",
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZone: "America/Argentina/Buenos_Aires",
    })}`,
    link: `/agenda?date=${toARDateKey(b.scheduledFor)}`,
    alsoPractitionerId: b.practitionerId,
    alsoAgendaOperators: true,
  });
}

/** La sede de la franja se archivó entre la validación y el INSERT (B3.2). */
class PublicLocationGoneError extends Error {}
/** El slot se ocupó (o se bloqueó) entre la lista/pre-chequeo y el INSERT (B4.1). */
class PublicSlotGoneError extends Error {}

/**
 * Crea (o reencuentra, si es un reintento) el turno público y, si corresponde, su
 * cobro online con la cuenta de Mercado Pago del profesional.
 *
 *   - Idempotencia: key POR INSTANCIA del wizard (UUID del cliente), con
 *     prefijo `pub:<tenant>:` para que nunca choque con una key de la agenda
 *     ni de otro tenant. Mismo intento (doble click, reintento tras un error
 *     de MP) → el mismo turno. Un turno CANCELLED nunca se revive: una reserva
 *     nueva trae otra key y crea otro turno.
 *   - Horario (B3.2, motor de disponibilidad): tiene que ser un slot de
 *     `publicDaySlots`, la MISMA grilla que lista el wizard: franjas del
 *     profesional (o el horario del tenant si no tiene), excepción del día,
 *     bloqueos duros (un slot bloqueado no se ofrece ni se acepta),
 *     anticipación PS > consultorio > 60 (CF), tope `maxLeadDays` y cupo
 *     profesional + servicio contando solo lo que sigue reteniendo
 *     (`isHoldingCapacity`). Solo servicios habilitados y PUBLIC para ese
 *     profesional; la duración es la de su PractitionerService. T3: paso
 *     `publicSlotStepFor(duración)` (AS-D9) y tope «N turnos cada X min» del
 *     profesional DURO (un intervalo lleno no se ofrece ni se acepta, C-AS3).
 *   - Sede: la de la franja del slot (el cliente no la elige ni la manda);
 *     se valida activa bajo el lock compartido de sedes dentro de la tx.
 *   - Re-reserva del propio slot vencido: si el paciente ya tenía en ese
 *     instante SU reserva pública impaga vencida, se cancela y se crea la nueva
 *     en la misma tx (`releaseOwnExpiredPublicHold`, revisión A2).
 *   - Ficha: `resolvePublicPatient` (H4): match por DNI normalizado, nunca
 *     parchea una ficha existente; el contacto distinto va al snapshot
 *     `guest*` del turno + nota para el kine.
 *   - Cobro online (T5, C-TP8; antes TP-0 con la cuenta de la plataforma, H-TP1): `decideOnlineCharge`
 *     (lib/online-charge-logic.ts) con la política del consultorio, `MP_CONNECT_MODE`, la cuenta del profesional (o
 *     la del consultorio con `useClinicAccount`), el «Pagar ahora» del paciente y el copago resuelto como la agenda.
 *       · sin cobro (OFF, modo off, sin cuenta, < $1, OPTIONAL sin «Pagar ahora») → CONFIRMED/UNPAID, `reserved`;
 *       · REQUIRED → PENDING (pasarela de 15 min, CF4) + cobro ACTIVE en la misma tx + preferencia después del commit →
 *         `checkout`; MP caído → error y el reintento usa el MISMO cobro (TP-D29: no se degrada);
 *       · OPTIONAL «Pagar ahora» → CONFIRMED + cobro → `checkout`; MP caído → reservado sin cobro +
 *         `notice: "payment-unavailable"`.
 *     `TURNERO_CHECKOUT`/`MP_ACCESS_TOKEN` ya no se leen: la cuenta de la plataforma no cobra turnos.
 *   - Replay (misma key) o gemelo del P2002: `turneroReplayStep` por la fila; el mismo `initPoint` si ya hay
 *     preferencia; nunca otro turno ni otro cobro. PENDING SIN cobro de T5 (checkout legado o anterior a TP-0) → la
 *     promoción de TP-0 (`promoteHeldPublicBookingInTx`), que no toca un PENDING con cobro vivo.
 *   - Aviso `BOOKING_CREATED` (H-TP3) una vez, después del commit que lo dejó CONFIRMED; nunca en replay. Un REQUIRED
 *     lo avisa el webhook al confirmarse con el pago.
 *   - CF2 (T.C «Orden»): campana → mail/push al profesional del turno sin await (`notifyPractitionerOfOnlineBooking`,
 *     D-CF2-11; solo turnos online confirmados, nunca los del staff, D-CF2-20) → `afterBookingsCommitted` → preferencia
 *     de MP → esperar el mail/push antes de responder. Igual en la promoción de un PENDING legado.
 */
export async function submitPublicBooking(
  raw: SubmitPublicBookingInput
): Promise<ActionResult<SubmitPublicBookingResult>> {
  // Aggressive rate limit — a single visitor submitting twice in a few
  // seconds is almost always a bot.
  const ip = callerIp();
  const rl = await rateLimit(`pub:submit:${ip}`, {
    limit: 5,
    windowMs: 5 * 60_000,
  });
  if (!rl.ok) {
    return { ok: false, error: "Demasiados intentos. Probá de nuevo en unos minutos." };
  }

  const parsed = SubmitSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: "Datos inválidos",
      fieldErrors: parsed.error.flatten().fieldErrors,
    };
  }
  const data = parsed.data;
  if (normalizeDocumentId(data.patient.documentId).length < 4) {
    return { ok: false, error: "Datos inválidos", fieldErrors: { documentId: ["DNI inválido"] } };
  }

  const tenant = await prisma.tenant.findUnique({ where: { slug: data.tenantSlug } });
  if (!tenant) return { ok: false, error: "Centro no encontrado." };
  // Turnero apagado (EV0): se corta ACÁ, antes del replay idempotente (que
  // armaría una preferencia nueva de MP sobre un turno viejo) y antes de
  // `resolvePublicPatient` (que crea fichas). Un request armado a mano contra
  // un consultorio cerrado no deja nada escrito. El estado de un turno ya
  // reservado (`getPublicBookingStatus`) y el webhook de MP no se gatean.
  // BO2-D: también con el consultorio suspendido / dado de baja (o en solo lectura con `enforce`): mismo corte,
  // mismo lugar, mismo copy.
  if (!isPublicTurneroOpen(tenant)) return { ok: false, error: PUBLIC_BOOKING_CLOSED_ERROR };
  // CF-FORM (§28, decisión 5): el «diagnóstico» obligatorio sale de la vertical de ESTA fila (Kinesiología → `title`,
  // General → `notes`), nunca del request. Antes de `resolvePublicPatient`: un submit incompleto no crea la ficha.
  const missingReason = missingTurneroReason(data.patient, tenant.vertical);
  if (missingReason) return { ok: false, ...missingReason };
  // PP (C-PP3, D-PP-10): «Para mí» exige una cuenta de paciente usable ANTES de escribir nada (ni ficha ni turno). Sin
  // `forWhom` (turnero anónimo) o con «Para otra persona» no se lee la sesión: no hay nada que vincular.
  let self: TurneroSelf | null = null;
  if (data.forWhom === "self") {
    self = await resolveTurneroSelf(tenant.id);
    if (!self) return { ok: false, error: TURNERO_SELF_SESSION_ERROR };
  }
  /** PP (C-PP3): solo el turnero anónimo deja prueba de reclamo; «Para mí» vincula en la tx y «Para otra persona» nunca. */
  const proofAllowed = !self && data.forWhom !== "other";

  // BC4 (C-ARC4 (c), §A-7): un servicio archivado no se reserva por el turnero, ni armando el request. Para el paciente
  // es «Servicio no encontrado.» (el copy de staff, «restauralo», no le sirve).
  const service = await prisma.service.findFirst({
    where: { id: data.serviceId, tenantId: tenant.id, archivedAt: null },
  });
  // Si ESTE profesional lo ofrece online lo decide el motor más abajo
  // (`resolvePublicOffer`): reemplaza el viejo "servicio atado a otro
  // profesional", que no veía PractitionerService (un servicio compartido
  // deshabilitado o PRIVATE para él se podía reservar armando el request).
  if (!service) return { ok: false, error: "Servicio no encontrado." };

  // CF2 (T.C): + las preferencias de aviso del profesional en la MISMA lectura (0 sentencias nuevas): con los dos
  // canales apagados (el default) `notifyPractitionerOfOnlineBooking` vuelve sin tocar la base.
  const practitioner = await prisma.practitioner.findFirst({
    where: { id: data.practitionerId, ...publicPractitionerWhere(tenant.id) },
    select: { id: true, userId: true, notifyBookingEmail: true, notifyBookingPush: true },
  });
  if (!practitioner) return { ok: false, error: "Profesional no encontrado." };
  const proNotifyHint = {
    prefs: { userId: practitioner.userId, email: practitioner.notifyBookingEmail, push: practitioner.notifyBookingPush },
  };

  const scheduledFor = new Date(data.scheduledFor);
  if (Number.isNaN(scheduledFor.getTime())) {
    return { ok: false, error: "Horario inválido." };
  }

  const idempotencyKey = `pub:${tenant.id}:${data.idempotencyKey}`;
  const who = `${data.patient.firstName} ${data.patient.lastName}`.trim();

  // ── Reintento del MISMO intento (doble click, error de MP) → mismo turno.
  const prior = await prisma.booking.findUnique({
    where: { idempotencyKey },
    select: {
      id: true,
      tenantId: true,
      practitionerId: true,
      serviceId: true,
      scheduledFor: true,
      status: true,
      patientId: true,
    },
  });
  let bookingId: string;
  /** Esta llamada escribió el turno (no es replay ni twin): es la única que puede avisar del alta. */
  let createdHere = false;
  /** Lo que decidió el alta de ESTA llamada sobre el cobro online (null en replay/twin: lo dice la fila). */
  let born: { decision: OnlineChargeDecision; chargeId: string | null } | null = null;
  /** WA-S8: qué decidió ESTA llamada sobre la casilla de WhatsApp (null = no la mandó). En replay se recalcula abajo. */
  let waConsent: ReturnType<typeof decideTurneroWaConsent> = null;
  /** ZF2: lo que se le dice a la UI. `saved` de la decisión baja a `not_saved` si la ficha no admitió la escritura. */
  let waOutcome: TurneroWaConsentOutcome | null = null;
  /** ZF2: la ficha del replay / gemelo, para recalcular el flag con lo que quedó escrito. */
  let replayPatientId: string | null = null;
  /**
   * CF2 (T.C «Orden»): mail/push al profesional del turno, arrancado después del commit y SIN await (corre en paralelo
   * con el realtime y la preferencia de MP); se ESPERA antes de cada return (Vercel corta lo suelto al responder).
   * Nunca tira y tiene tope propio de 3 s. null = esta llamada no avisa (replay, gemelo, REQUIRED sin pagar).
   */
  let proNotify: Promise<ProNotifyOutcome> | null = null;
  /**
   * CF4 (D-CF4-2): push «Paciente nuevo» a los Titulares cuando ESTA llamada creó la ficha y el turno. Mismo patrón que
   * `proNotify`: arranca después del commit sin await y se espera junto con él antes de cada return (los dos corren a
   * la vez dentro de la misma ventana de 3 s; cada uno tiene su tope y nunca tira). null = no avisa.
   */
  let patientPush: Promise<PushEventsOutcome> | null = null;
  /**
   * PP (K-MAIL → CLAIM-TRN): mail de confirmación AL PACIENTE, mismo patrón (después del commit, sin await, tope de 3 s,
   * nunca tira) y solo con el turno CONFIRMED. `mailSent` = el transporte lo aceptó antes de responder: es lo único que
   * habilita «te mandamos un email» en el resultado (`confirmationEmailSent`, `public-claims`).
   */
  let patientMail: Promise<PatientNotifyOutcome> | null = null;
  let mailSent = false;
  const awaitNotifies = async () => {
    const [, , mail] = await Promise.all([proNotify, patientPush, patientMail]);
    mailSent = mail?.status === "sent";
  };
  /** PP (R7): la ficha del turno, para firmar el link de gestión del resultado. */
  let resultPatientId: string | null = null;
  /** PP (C-PP3, R1): qué pasó con el vínculo en «Para mí». */
  let portalLink: SubmitPublicBookingResult["portalLink"];
  /**
   * PP (C-PP3): deja `ks_claim` (≤ 2 h y ≤ el turno, `Path=/`) atada a (consultorio, ficha, turno). Fixer de PP-W2: un
   * turno a 30 min deja una cookie de 30 min (pasado el turno no prueba nada y en un dispositivo compartido quedaba
   * viva para el siguiente). Nunca tira: sin la cookie el paciente igual puede reclamar con el link del mail, y el turno
   * ya está escrito.
   */
  const setClaimCookie = (patientId: string) => {
    try {
      const now = Date.now();
      const ttl = portalClaimCookieTtlS(scheduledFor, now);
      if (ttl <= 0) return;
      cookies().set(
        PORTAL_CLAIM_COOKIE,
        makePortalClaimCookie({ tenantId: tenant.id, patientId, bookingId, now, notAfter: scheduledFor }),
        portalClaimCookieOptions(ttl),
      );
    } catch (e) {
      logger.warn("booking.public.claim_cookie_failed", { bookingId, error: e instanceof Error ? e.name : "unknown" });
    }
  };
  if (prior) {
    const sameAttempt =
      prior.tenantId === tenant.id &&
      prior.practitionerId === data.practitionerId &&
      prior.serviceId === service.id &&
      prior.scheduledFor.getTime() === scheduledFor.getTime();
    if (!sameAttempt) {
      return { ok: false, error: "Tu reserva cambió. Recargá la página e intentá de nuevo." };
    }
    // Un CANCELLED no se revive (antes el upsert devolvía el turno cancelado y
    // el paciente pagaba un turno que la agenda ya no mostraba como activo).
    if (prior.status === "CANCELLED") {
      // CF5 (D-CF5-9, [CF5-PUB5]): si se anuló porque el profesional bloqueó el horario mientras el paciente pagaba
      // (cobro `slot_blocked`), se le dice eso y que elija otro. +1 lectura solo en este caso (turno ya CANCELLED).
      const blocked = await prisma.onlineCharge.count({
        where: { tenantId: prior.tenantId, bookingId: prior.id, origin: "TURNERO", cancelReason: "slot_blocked" },
      });
      return { ok: false, error: blocked > 0 ? SLOT_BLOCKED_ERROR : CANCELLED_REPLAY_ERROR };
    }
    bookingId = prior.id;
    replayPatientId = prior.patientId;
    resultPatientId = prior.patientId;
  } else {
    // ── Horario: tiene que ser de la grilla y tener cupo (misma función que
    // la lista del wizard). Antes se aceptaba cualquier instante futuro.
    const dateKey = toARDateKey(scheduledFor);
    if (!isDayKey(dateKey)) return { ok: false, error: "Horario inválido." };
    const availability = await loadAvailabilityInputs(prisma, {
      tenantId: tenant.id,
      practitionerIds: [data.practitionerId],
      serviceId: service.id,
      excludeArchivedService: true, // BC4 (C-ARC4 (c)): el turnero no ofrece un servicio archivado
      from: dateKey,
      to: dateKey,
    });
    const offer = resolvePublicOffer(availability, data.practitionerId, service.id);
    if (!offer) return { ok: false, error: "Servicio no encontrado." };
    const slots = publicDaySlots(availability, {
      practitionerId: data.practitionerId,
      serviceId: service.id,
      dayKey: dateKey,
      now: new Date(),
    });
    const verdict = checkPublicSlot(scheduledFor, slots);
    if (verdict === "off-grid") return slotGone(SLOT_OFF_GRID_ERROR);
    if (verdict === "unavailable") return slotGone(SLOT_UNAVAILABLE_ERROR);
    const slotLocationId = slots.find((s) => s.iso === scheduledFor.toISOString())?.locationId ?? null;

    let resolution: Awaited<ReturnType<typeof resolvePublicPatient>>;
    try {
      // PP (C-PP3, «Para mí»): con una ficha VIVA vinculada a la cuenta, esa es la del turno (identidad bloqueada: lo
      // tipeado no se usa para buscar ni crear fichas, ni va al snapshot). Sin ficha vinculada, la de siempre por DNI,
      // con el email de la CUENTA (verificado) y, si se crea, vinculada por CAS en la misma tx.
      resolution = self?.linkedPatientId
        ? {
            patientId: self.linkedPatientId,
            created: false,
            contactSnapshot: null,
            reviewNotes: [],
            contactMismatch: false,
            claimable: false,
            linked: false,
          }
        : await resolvePublicPatient(
        tenant.id,
        {
          firstName: data.patient.firstName,
          lastName: data.patient.lastName,
          // PP (CLAIM-TRN): teléfono O email; `""` = no lo dio.
          email: self ? self.user.email : data.patient.email || null,
          phone: data.patient.phone || null,
          documentId: data.patient.documentId,
          // CF-FORM: opcional (null = no la dio). `new Date("YYYY-MM-DD")` = medianoche UTC (AUDIT §5.11).
          dateOfBirth: data.patient.dateOfBirth ? new Date(data.patient.dateOfBirth) : null,
          coverageInsurer: data.patient.coverageInsurer || undefined,
          coveragePlan: data.patient.coveragePlan || undefined,
          emergencyName: data.patient.emergencyName || undefined,
          emergencyPhone: data.patient.emergencyPhone || undefined,
          // HF-TRN (M42e): null = no lo dio (el schema ya lo normalizó y validó).
          passport: data.patient.passport ?? null,
        },
        { practitionerId: data.practitionerId, linkUserId: self?.user.id ?? null }
      );
    } catch (e) {
      logger.error("booking.public.patient_failed", {
        tenant: tenant.slug,
        err: e instanceof Error ? e.message : String(e),
      });
      return { ok: false, error: GENERIC_SUBMIT_ERROR };
    }

    // WA-S8 (§26.5): consentimiento de WhatsApp, decidido FUERA de la tx (lectura de configuración, cacheada; sin la
    // casilla o con modo `off`, 0 sentencias). Se escribe ADENTRO de la tx del alta, más abajo. GA WA2 (WA2-CONS): con el
    // remitente de un turno de ESTE profesional (su número si el consultorio no tiene uno vivo, C-WA2-1).
    waConsent = decideTurneroWaConsent({
      requested: data.waConsent,
      accountActive: data.waConsent === true && (await turneroWhatsAppActive(tenant.id, data.practitionerId)),
      phone: data.patient.phone ?? "",
    });
    waOutcome = waConsent?.outcome ?? null;

    // T5 (C-TP8): política + cuenta del vendedor, FUERA de la tx (son lecturas de configuración; con modo `off` o
    // política OFF es una sola o ninguna). Nunca la cuenta de la plataforma (H-TP1).
    const chargeCtx = await loadPublicChargeContext(tenant.id, data.practitionerId);
    // Sin política activa, sin cuenta o con OPTIONAL sin «Pagar ahora» no puede haber cobro: no se lee la cobertura.
    const chargeable =
      chargeCtx.policy !== null &&
      chargeCtx.account !== null &&
      (chargeCtx.policy.mode === "REQUIRED" || data.payNow === true);
    try {
      // Una reserva pública VENCIDA del mismo paciente en este instante se
      // cancela en la misma tx (ver `releaseOwnExpiredPublicHold`): si no, el
      // índice único parcial rechazaba su propio re-intento.
      const created = await prisma.$transaction(async (tx) => {
        // B4.1 (TOCTOU de cupo, handoff de B3.2): el veredicto de arriba se
        // calculó FUERA de esta tx y antes de `resolvePublicPatient`; dos
        // pacientes distintos en un slot de cupo 1 lo leían "libre" los dos y
        // escribían los dos (test "[B4.1] cupo 1: tres submits concurrentes").
        // Primero el lock de cupo de (profesional, servicio, días AR) — la MISMA
        // clave que toman create/update/batch de la agenda, así que el turnero
        // y la agenda también se serializan entre sí — y recién después se
        // recarga y re-chequea la grilla con este tx: en READ COMMITTED la
        // recarga ya ve la fila del que entró antes. Orden de locks igual que
        // en lib/bookings.ts (cupo → día → hora → sedes, C2 (1d)): sin ciclos.
        //
        // T3 (C-AS3, enmienda C2 (1c)): además del cupo, la HORA AR del inicio
        // del profesional (`kinesoft:phour:…`), en la MISMA sentencia
        // (`lockAgendaKeysMany`: 0 sentencias nuevas). El tope por intervalo
        // cruza servicios y el lock de cupo lleva el servicio: sin la clave de
        // hora, una reserva online y un alta de la agenda de servicios
        // distintos en el mismo intervalo leían «0 de 1» las dos y entraban
        // las dos. La clave de hora es la misma que toman los write-paths de
        // la agenda, así que turnero y staff se serializan por el tope. Se
        // toma SIEMPRE (con o sin tope): la clave no depende de la config, y
        // un tope prendido en el medio no deja una ventana sin lock.
        //
        // CF (enmienda C2 (1d), ADR-032): y el DÍA AR del profesional (`kinesoft:pday:…`), entre el cupo y la hora,
        // también en la misma sentencia. La regla «no atiende servicios distintos a la vez» cruza servicios y ventanas:
        // 09:00 + 60' (Kine, online) y 09:30 + 60' (Evaluación, agenda) no comparten cupo (lleva el servicio) ni hora
        // (la de inicio); sin ésta las dos leían «0 de otro servicio» y entraban. Dos turnos que se pisan comparten
        // al menos un día de los que cubren. Siempre (no depende de `allowParallelServices`), como la hora. La recarga
        // fresca de abajo re-chequea la regla con el motor (`otro-servicio` → "unavailable").
        const end = new Date(scheduledFor.getTime() + offer.durationMin * 60_000);
        await lockAgendaKeysMany(tx, {
          cap: capacityKeysForWindow({
            tenantId: tenant.id,
            practitionerId: data.practitionerId,
            serviceId: service.id,
            start: scheduledFor,
            end,
          }),
          pday: practitionerDayKeysForWindow({
            tenantId: tenant.id,
            practitionerId: data.practitionerId,
            start: scheduledFor,
            end,
          }),
          hour: [hourKeyForStart({ tenantId: tenant.id, practitionerId: data.practitionerId, start: scheduledFor })],
        });
        const fresh = await loadAvailabilityInputs(tx, {
          tenantId: tenant.id,
          practitionerIds: [data.practitionerId],
          serviceId: service.id,
          excludeArchivedService: true, // BC4 (C-ARC4 (c)): el turnero no ofrece un servicio archivado
          from: dateKey,
          to: dateKey,
        });
        const freshVerdict = checkPublicSlot(
          scheduledFor,
          publicDaySlots(fresh, {
            practitionerId: data.practitionerId,
            serviceId: service.id,
            dayKey: dateKey,
            now: new Date(),
          })
        );
        // "ok" es el único veredicto aceptable (PublicSlotVerdict = "ok" |
        // "off-grid" | "unavailable"): un bloqueo o un cambio de franja en el
        // medio también sacan el slot de la grilla. T3: la recarga trae el
        // tope (`intervalCaps`) y TODOS los turnos del profesional, así que
        // este mismo recuento con el motor rechaza el intervalo que se llenó
        // mientras esperábamos el lock (`tope-intervalo` → "unavailable").
        if (freshVerdict !== "ok") throw new PublicSlotGoneError();
        if (slotLocationId) {
          // Lock compartido de sedes y RECIÉN DESPUÉS validar (lib/location-lock.ts):
          // un archivado no puede intercalarse entre el chequeo y el INSERT.
          await lockTenantLocationsShared(tx, tenant.id);
          const loc = await tx.location.findFirst({
            where: { id: slotLocationId, tenantId: tenant.id, active: true },
            select: { id: true },
          });
          if (!loc) throw new PublicLocationGoneError();
        }
        // SR (SR2b, SR-D3): la sala por defecto de la franja del slot, con la
        // grilla FRESCA (la de esta tx) y en la sede del slot. Se valida
        // DESPUÉS del lock compartido de sedes (`archiveRoom` toma el
        // exclusivo): archivada → el turno queda sin sala, no es error (el
        // paciente no la eligió). Sin chequeo de ocupación ni lock de sala:
        // el turnero no la toma (la barrera es la validación de Configuración).
        // Sin sala en la franja → 0 statements nuevos. `slotLocationId` null =
        // el tenant no tiene sedes → tampoco salas.
        const defaultRoomId = slotLocationId
          ? defaultRoomFor(fresh, data.practitionerId, scheduledFor, offer.durationMin, slotLocationId)
          : null;
        const roomId =
          defaultRoomId && slotLocationId
            ? ((await lockActiveRoomInTx(tx, { tenantId: tenant.id, roomId: defaultRoomId, locationId: slotLocationId }))?.id ??
              null)
            : null;
        const released = await releaseOwnExpiredPublicHold(tx, {
          tenantId: tenant.id,
          patientId: resolution.patientId,
          scheduledFor,
          now: new Date(),
        });
        // T5 (C-TP8): cuánto se cobra online. COPAGO = el del paciente identificado con la precedencia de la agenda
        // (AUDIT §5.5), no el precio crudo del servicio (TP-0 cobraba `Service.priceCents` aunque el paciente tuviera
        // obra social). Contacto distinto → particular (TP-D22). Sin cobro posible, `copagoCents` no se usa.
        const copagoCents = chargeable
          ? await resolvePublicCopagoCents(tx, {
              tenantId: tenant.id,
              patientId: resolution.patientId,
              // CF3 (D-CF3-1): el par del turno; el precio del profesional y `insurerIsParticular` los resuelve adentro
              // (paridad con la agenda). El servicio y el profesional ya se validaron contra el tenant arriba.
              practitionerId: data.practitionerId,
              serviceId: service.id,
              servicePriceCents: service.priceCents,
              contactMismatch: resolution.contactMismatch,
            })
          : service.priceCents;
        const decision = decideOnlineCharge({
          connectMode: chargeCtx.connectMode,
          policy: chargeCtx.policy,
          account: chargeCtx.account,
          payNow: data.payNow,
          copagoCents,
        });
        const charging = decision.kind === "charge" && chargeCtx.account !== null;
        const notes = [
          ...resolution.reviewNotes,
          ...(charging && resolution.contactMismatch ? [PUBLIC_PARTICULAR_CHARGE_NOTE] : []),
          data.patient.notes || "",
        ]
          .filter((l) => l.trim() !== "")
          .join("\n");
        const row = await tx.booking.create({
          data: {
            tenantId: tenant.id,
            practitionerId: data.practitionerId,
            serviceId: service.id,
            patientId: resolution.patientId,
            scheduledFor,
            // Override del profesional (PractitionerService.durationMin) o la del servicio.
            durationMin: offer.durationMin,
            locationId: slotLocationId,
            // Con sala, `slotLocationId` es explícito (CHECK SR-D6).
            roomId,
            notes: notes || null,
            title: data.patient.title || null,
            description: data.patient.description || null,
            guestName: resolution.contactSnapshot?.guestName ?? null,
            guestEmail: resolution.contactSnapshot?.guestEmail ?? null,
            guestPhone: resolution.contactSnapshot?.guestPhone ?? null,
            idempotencyKey,
            // PENDING solo con cobro OBLIGATORIO (REQUIRED): es el único estado que vence (CF4: 15 min de pasarela)
            // (`isHoldingCapacity`). Sin cobro, o con OPTIONAL «Pagar ahora» (TP-D16), nace reservado.
            status: decision.kind === "charge" && decision.required ? "PENDING" : "CONFIRMED",
            paymentStatus: "UNPAID",
          },
          select: { id: true, status: true, practitionerId: true, scheduledFor: true, roomId: true, createdAt: true },
        });
        // El cobro nace en la MISMA tx que el turno: un turno PENDING sin su cobro sería un hold que nadie puede pagar,
        // y un cobro sin turno, plata sin imputar. Si el INSERT falla (cuenta desconectada en el medio: guard de M18)
        // vuelve todo.
        let chargeId: string | null = null;
        if (decision.kind === "charge" && chargeCtx.account) {
          ({ chargeId } = await createTurneroChargeInTx(tx, {
            tenantId: tenant.id,
            bookingId: row.id,
            patientId: resolution.patientId,
            practitionerId: data.practitionerId,
            mpAccountId: chargeCtx.account.id,
            kind: decision.chargeKind,
            amountCents: decision.amountCents,
            copagoBasisCents: decision.chargeKind === "FULL" ? copagoCents : null,
            expiresAt: turneroChargeExpiresAt({ required: decision.required, createdAt: row.createdAt, scheduledFor }),
          }));
        }
        // WA-S8 (§26.5, WA-D3/WA-D17): el consentimiento en la MISMA tx del alta (si el turno no entra, no queda un
        // consentimiento de una reserva que no existe) y ANTES del commit, así el hook post-commit del aviso
        // (`afterBookingsCommitted`, C-WA8) ya lo ve. Sobre la ficha que usa la reserva, nueva o existente por DNI:
        // H4 prohíbe pisar el contacto de una ficha existente y acá NO se toca `phone` ni `email`; el consentimiento
        // queda anclado al número TIPEADO (`waPhoneE164`).
        // ZF2 (hallazgo 2): sobre una ficha EXISTENTE (match por DNI) solo si su celular ES el número tipeado
        // (`turneroConsentFitsFicha`). Antes se escribía siempre: el aviso no se desviaba (el canal quedaba
        // `phone_changed`), pero un anónimo con el DNI de otro le pisaba el consentimiento y le cortaba los avisos.
        // La ficha nueva (creada por esta reserva) sí: el número es el de quien la creó.
        let waSaved = false;
        if (waConsent?.outcome === "saved") {
          const fits =
            resolution.created ||
            turneroConsentFitsFicha({
              createdHere: false,
              fichaPhone:
                (await tx.patient.findFirst({ where: { id: resolution.patientId, tenantId: tenant.id }, select: { phone: true } }))?.phone ?? null,
              e164: waConsent.e164,
            });
          // WA-S8 H-1: el turnero anónimo no revierte una BAJA (REVOKED): eso queda para ALTA, el portal o la
          // Secretaría. OR explícito: un NOT REVOKED en SQL también dejaría afuera a los NULL (nunca respondió). ZF2: si
          // no escribió (REVOKED), el flag dice `not_saved` (antes decía `saved` y la UI prometía avisos).
          const n = !fits ? { count: 0 } : await tx.patient.updateMany({
            where: { id: resolution.patientId, tenantId: tenant.id, OR: [{ waConsent: null }, { waConsent: "GRANTED" }] },
            data: {
              waConsent: "GRANTED",
              waConsentAt: new Date(),
              waConsentSource: "TURNERO",
              waConsentByUserId: null,
              waConsentVersion: WA_CONSENT_VERSION,
              waPhoneE164: waConsent.e164,
            },
          });
          waSaved = n.count > 0;
        }
        return { ...row, released, decision, chargeId, waSaved };
      });
      bookingId = created.id;
      createdHere = true;
      resultPatientId = resolution.patientId;
      born = { decision: created.decision, chargeId: created.chargeId };
      // PP (C-PP3): la prueba de reclamo, SOLO si este flujo creó la ficha (`claimable`: alta nueva o el reintento de un
      // alta que perdió el horario) y la reserva fue anónima. Una ficha que matcheó por DNI nunca la lleva.
      const claimProof = proofAllowed && resolution.claimable;
      if (claimProof) setClaimCookie(resolution.patientId);
      if (self) {
        if (resolution.linked) {
          portalLink = "linked";
        } else if (!self.linkedPatientId && !resolution.created) {
          // «Para mí» cuyo DNI es de una ficha que no es de la cuenta: nunca se vincula acá (solo PD-15); R1 deja el
          // pedido para que lo decida el consultorio. Nunca tira para afuera: el turno ya está escrito.
          try {
            const req = await requestPortalLinkForAccount(self.user, {
              tenantId: tenant.id,
              patientId: resolution.patientId,
              bookingId: created.id,
            });
            if (req) portalLink = "requested";
          } catch (e) {
            logger.warn("booking.public.link_request_failed", { bookingId, error: e instanceof Error ? e.name : "unknown" });
          }
        }
      }
      if (waOutcome === "saved" && !created.waSaved) waOutcome = "not_saved";
      // CF2 (T.C «Orden», bug): la campana ANTES del realtime. El cliente refresca la campana cuando le llega el evento
      // del turno; antes la fila se escribía después de `afterBookingsCommitted` (y de la preferencia de MP) y el
      // refresco no la encontraba: el aviso aparecía recién en el polling siguiente. Solo si el turno quedó RESERVADO:
      // un REQUIRED (PENDING) lo avisa el webhook cuando el pago lo confirma. OPTIONAL «Pagar ahora» ya nace CONFIRMED
      // (pague o no, MP caído incluido), así que se avisa acá.
      if (created.status === "CONFIRMED") {
        await notifyPublicReservation(tenant.id, {
          practitionerId: data.practitionerId,
          scheduledFor,
          serviceName: service.name,
          who,
        });
        proNotify = notifyPractitionerOfOnlineBooking(tenant.id, created.id, proNotifyHint);
        patientMail = notifyPatientOfOnlineBooking(tenant.id, created.id, {
          claim: claimProof,
          signup: proofAllowed ? "auto" : "none",
          fallbackTo: self?.user.email ?? null,
          // La fila del consultorio ya está leída entera; sin cobro creado en esta alta no hay seña pagada que buscar.
          hint: { tenant, noPaidCharges: created.chargeId === null },
        });
      }
      // CF4: la ficha nueva avisa aunque el turno quede PENDING (REQUIRED): la ficha se crea igual (decisión 17 del
      // 09-nov). Solo Titular(es), sin el profesional del turno (ya tiene su aviso del turno online). Actor nulo: lo hizo
      // el paciente. Antes de `afterBookingsCommitted`, que NO lleva `by` ni etiqueta el ref: la reserva `pub:` ya tiene
      // su aviso (CF2) y no debe salir «Turno nuevo para vos». Si la tx del turno falla (horario tomado), la ficha que
      // `resolvePublicPatient` ya creó no avisa: sin turno, el alta no fue completa y no hay qué mirar.
      if (resolution.created) {
        patientPush = notifyPatientPush(
          tenant.id,
          { userId: null, practitionerId: null },
          { kind: "new", source: "turnero", patientId: resolution.patientId, assignedPractitionerId: data.practitionerId }
        );
      }
      // SV06a · Sala de Espera realtime: una sola llamada por commit, JUSTO
      // después de la tx y ANTES de crear la preferencia. Por qué ahí:
      //   - fuera de la tx (contrato del hook): adentro, un rollback dejaba un
      //     evento publicado de un turno que no existe;
      //   - antes de MP: la preferencia puede fallar (red, token) y el turno
      //     igual quedó escrito y reteniendo cupo; si el aviso fuera
      //     después, la agenda no se enteraba hasta el polling de 60 s.
      // Superficie sin Actor: el tenant sale del slug ya resuelto (`tenant.id`).
      // La reserva vencida que se canceló en la misma tx va como 2.º ref.
      // Los dos caminos de replay (key ya existente arriba y el twin del
      // P2002 abajo) NO pasan por acá: no escribieron nada, no avisan.
      const refs: BookingChangeRef[] = [
        {
          bookingId: created.id,
          practitionerId: created.practitionerId,
          scheduledFor: created.scheduledFor,
          roomId: created.roomId,
          kind: "booking",
        },
      ];
      if (created.released) {
        refs.push({
          bookingId: created.released.id,
          practitionerId: created.released.practitionerId,
          scheduledFor: created.released.scheduledFor,
          roomId: created.released.roomId,
          kind: "booking",
        });
      }
      await afterBookingsCommitted(tenant.id, refs);
      // PL-A (plan §20.5.9): las reservas públicas (y el reemplazo de un hold
      // vencido) dejaron de auditarse: ruido operativo; queda el log de abajo.
    } catch (e) {
      if (e instanceof PublicLocationGoneError || e instanceof PublicSlotGoneError) {
        return slotGone(SLOT_UNAVAILABLE_ERROR);
      }
      // P2002 distinguido por los DATOS, no por `meta.target` (que llega null
      // bajo RLS, ver `resolveUniqueViolation` en lib/bookings.ts):
      //   - hay una fila viva con ESTA key → dos submits del mismo intento se
      //     cruzaron → éxito idempotente con esa fila;
      //   - si no → índice parcial paciente+instante: ya tiene un turno activo
      //     que arranca a esa hora (reservado desde la agenda u otra pestaña).
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        const twin = await prisma.booking.findUnique({
          where: { idempotencyKey },
          select: { id: true, status: true, patientId: true },
        });
        if (twin && twin.status !== "CANCELLED") {
          // El otro submit escribió (turno y cobro) y avisa; este sigue como un replay de su fila.
          bookingId = twin.id;
          replayPatientId = twin.patientId;
          resultPatientId = twin.patientId;
        } else {
          return { ok: false, error: SAME_SLOT_ERROR };
        }
      } else if (importUndoneDbRejection(e)) {
        // CZ M33b (§H-1 de BC3): el trigger "Booking_reject_import_undone" frenó el INSERT porque la ficha es un «Import
        // deshecho». El turnero reactiva esa ficha antes de esta tx (D-IMP-2, `resolvePublicPatient`), así que solo llega
        // acá si un «Deshacer importación» la volvió a archivar entre la reactivación y el INSERT (carrera). Al paciente NO
        // se le muestra el copy del staff (`bookingRefsError`: «Ese paciente está en Archivados…»): sería un oráculo de DNI
        // para un anónimo y además no es algo que él pueda resolver. Reintentar sí: la próxima vuelta la reactiva de nuevo.
        // Se loguea aparte (solo el slug, sin PHI) para distinguirlo de un 500.
        logger.warn("booking.public.import_undone", { tenant: tenant.slug });
        return { ok: false, error: GENERIC_SUBMIT_ERROR };
      } else {
        logger.error("booking.public.create_failed", {
          tenant: tenant.slug,
          err: e instanceof Error ? e.message : String(e),
        });
        return { ok: false, error: GENERIC_SUBMIT_ERROR };
      }
    }
  }

  // WA-S8: en replay / gemelo no se escribe nada (lo escribió el alta original, misma key = misma instancia del
  // wizard = misma casilla); el flag se recalcula con la misma regla para que la UI diga lo mismo que la primera vez.
  // ZF2: `saved` solo si la ficha quedó GRANTED con ESE número (lo que escribió, o no, el alta original).
  if (!createdHere && data.waConsent === true) {
    waConsent = decideTurneroWaConsent({
      requested: true,
      accountActive: await turneroWhatsAppActive(tenant.id, data.practitionerId),
      phone: data.patient.phone ?? "",
    });
    waOutcome = waConsent?.outcome ?? null;
    if (waConsent?.outcome === "saved") {
      const p = replayPatientId
        ? await prisma.patient.findFirst({ where: { id: replayPatientId, tenantId: tenant.id }, select: { waConsent: true, waPhoneE164: true } })
        : null;
      if (!(p?.waConsent === "GRANTED" && p.waPhoneE164 === waConsent.e164)) waOutcome = "not_saved";
    }
  }
  const waFlag = waOutcome ? { whatsappConsent: waOutcome } : {};

  const logDone = (next: SubmitPublicBookingResult["next"], extra: Record<string, unknown> = {}) =>
    // VX2-d1 (AUDIT `turnero-revalidatepath-doble`): sin `revalidatePath("/agenda", "/dashboard")`. La invalidación
    // la hace `afterBookingsCommitted` (tags `bookingDays` + `dashboard`) justo después de cada commit; los replays no
    // escribieron nada y no tienen qué invalidar.
    logger.info("booking.public.create", {
      bookingId,
      tenant: tenant.slug,
      replay: !createdHere,
      next,
      charge: born ? (born.decision.kind === "charge" ? (born.decision.required ? "required" : "optional") : born.decision.reason) : "replay",
      // WA-S8: solo el resultado (nunca el número).
      ...(waOutcome ? { wa: waOutcome } : {}),
      ...extra,
    });
  /** PP (R7, C-PP4): link de gestión para «Guardá este link». Firmado sobre el horario del intento (= el de la fila). */
  const manageLinkPath = (): string | undefined => {
    if (!resultPatientId) return undefined;
    try {
      return bookingManageLinkPath(
        bookingId,
        signBookingManageToken({ bookingId, patientId: resultPatientId, tenantId: tenant.id, scheduledFor })
      );
    } catch {
      return undefined;
    }
  };
  /**
   * PP (R9/R11, H-TRN-1): `.ics` de solo lectura del resultado, con el token `ics` (dominio de MAC propio: no abre la
   * gestión). Mismo horario firmado que el link de gestión; si no se puede firmar, el resultado ofrece solo Google.
   */
  const icsLinkPath = (): string | undefined => {
    if (!resultPatientId) return undefined;
    try {
      return bookingIcsLinkPath(
        bookingId,
        signBookingIcsToken({ bookingId, patientId: resultPatientId, tenantId: tenant.id, scheduledFor })
      );
    } catch {
      return undefined;
    }
  };
  const reserved = (notice?: "payment-unavailable"): ActionResult<SubmitPublicBookingResult> => {
    logDone("reserved", notice ? { notice } : {});
    const link = manageLinkPath();
    const ics = icsLinkPath();
    return {
      ok: true,
      data: {
        bookingId,
        next: "reserved",
        initPoint: null,
        amountCents: null,
        ...(notice ? { notice } : {}),
        ...waFlag,
        ...(link ? { manageLinkPath: link } : {}),
        ...(ics ? { icsLinkPath: ics } : {}),
        ...(mailSent ? { confirmationEmailSent: true as const } : {}),
        ...(portalLink ? { portalLink } : {}),
      },
    };
  };
  const checkout = (initPoint: string, amountCents: number): ActionResult<SubmitPublicBookingResult> => {
    logDone("checkout");
    return {
      ok: true,
      data: { bookingId, next: "checkout", initPoint, amountCents, ...waFlag, ...(portalLink ? { portalLink } : {}) },
    };
  };
  // ── Alta de esta llamada. La campana (BOOKING_CREATED, H-TP3) ya salió arriba, antes del realtime; acá solo se
  // espera el mail/push del profesional (`proNotify`, null con REQUIRED) y el push de ficha nueva (`patientPush`, CF4)
  // antes de cada return.
  if (born) {
    if (born.decision.kind !== "charge" || !born.chargeId) {
      await awaitNotifies();
      return reserved();
    }
    const required = born.decision.required;
    const pref = await openTurneroPreference({ tenantId: tenant.id, chargeId: born.chargeId, mode: required ? "REQUIRED" : "OPTIONAL" });
    if (pref.ok) {
      await awaitNotifies();
      return checkout(pref.initPoint, born.decision.amountCents);
    }
    // TP-D29: REQUIRED no se degrada. El turno queda PENDING con su cobro vivo (sin preferencia) y el reintento del
    // paciente (misma key) vuelve a pedir la preferencia con EL MISMO cobro.
    if (required) {
      await awaitNotifies();
      return { ok: false, error: PAYMENT_UNAVAILABLE_ERROR };
    }
    // OPTIONAL: el paciente eligió pagar ahora pero MP no responde → reservado sin cobro y aviso.
    await cancelTurneroChargeWithoutPreference({ tenantId: tenant.id, chargeId: born.chargeId });
    await awaitNotifies();
    return reserved("payment-unavailable");
  }

  // ── Replay (misma key) o gemelo del P2002: se decide por la fila, sin crear otro turno ni otro cobro.
  const row = await prisma.booking.findFirst({
    where: { id: bookingId, tenantId: tenant.id },
    select: {
      status: true,
      paymentStatus: true,
      createdAt: true,
      patientId: true,
      idempotencyKey: true,
      onlineCharges: {
        where: { origin: "TURNERO" },
        select: { id: true, status: true, amountCents: true, checkoutUrl: true, cancelReason: true },
        take: 1,
      },
    },
  });
  if (!row) return { ok: false, error: GENERIC_SUBMIT_ERROR };
  // PP (C-PP3): la respuesta del alta (con su `Set-Cookie`) pudo perderse y por eso el wizard reintenta: si este turno es
  // el que creó la ficha online, se vuelve a dejar la prueba. Mismo criterio que el alta, leído de la base.
  if (proofAllowed && row.status !== "CANCELLED") {
    const claimable = await isClaimableTurneroBooking(tenant.id, bookingId);
    if (claimable) setClaimCookie(claimable.patientId);
  }
  const charge = row.onlineCharges[0] ?? null;
  const replayNow = new Date();
  const step = turneroReplayStep({
    bookingStatus: row.status,
    // CF4 (E2): con cobro del turnero manda la PASARELA (15 min): pasado ese plazo la preferencia ya venció en MP y
    // reabrirla sería cobrar fuera de término (pago sin turno). Los 10 min de margen del cupo no son para pagar.
    // Sin cobro (PENDING legado), el cupo de siempre (`isHoldingCapacity`).
    holdAlive: row.onlineCharges[0]
      ? publicPaymentWindowOpen(row.createdAt, replayNow) && isHoldingCapacity(row, replayNow)
      : isHoldingCapacity(row, replayNow),
    charge: charge && { status: charge.status, hasPreference: !!charge.checkoutUrl, cancelReason: charge.cancelReason },
  });
  switch (step) {
    case "cancelled":
      return { ok: false, error: CANCELLED_REPLAY_ERROR };
    case "reserved":
      return reserved();
    case "reserved-notice":
      return reserved("payment-unavailable");
    case "slot-blocked":
      // CF5 (D-CF5-9): el profesional bloqueó el horario mientras el paciente pagaba y la reserva se anuló con el cobro
      // en `slot_blocked`. Antes caía al `promote`, que releía el turno CANCELLED y devolvía el genérico «fue
      // cancelado» ([CF5-PUB5]): sin efectos, pero sin decirle por qué ni qué hacer.
      return { ok: false, error: SLOT_BLOCKED_ERROR };
    case "checkout": {
      // OPTIONAL (el turno ya está reservado, `CONFIRMED`): el MISMO `initPoint` (C-TP8). Su preferencia no se vence ni
      // se reabre (vale 48 h o hasta el turno) y la pasarela de `/pagar` no aplica: `publicPayRetryStep` la ve como
      // `none`. Un segundo pago ahí lo cubre el reintegro automático del duplicado (D-CF5-8).
      if (row.status !== "PENDING") return checkout(charge!.checkoutUrl!, charge!.amountCents);
      // CF5 (F6, D-CF5-12): REQUIRED. Antes se devolvía el MISMO `initPoint` sin preguntarle nada a MP: si el pago ya se
      // había aprobado y el webhook no llegaba, el paciente que volvía atrás y tocaba «Reservar» de nuevo pagaba dos
      // veces. Ahora el replay pasa por el reintento del server (vencer → buscar → consumir o reabrir, fail closed).
      // Import dinámico a propósito: el reintento arrastra la agenda (`slot-holds-internal` → `bookings-core` →
      // `react.cache`) y este módulo está en la cadena de imports del wizard (la sede lo renderiza en tests de render,
      // `cf3-sede-page`). Solo lo paga el replay REQUIRED.
      const { startPublicPayRetry } = await import("@/lib/public-booking-retry-internal");
      const r = await startPublicPayRetry(bookingId, replayNow);
      if (r.kind === "checkout") return checkout(r.url, charge!.amountCents);
      if (r.reason === "blocked") return { ok: false, error: SLOT_BLOCKED_ERROR };
      // Pago encontrado, en revisión o sin verificar: el wizard navega a esa pantalla de estado (`destinationAfterSubmit`
      // usa `initPoint` tal cual; es una ruta propia, no Mercado Pago).
      return checkout(r.path, charge!.amountCents);
    }
    case "open-preference": {
      const required = row.status === "PENDING";
      const pref = await openTurneroPreference({ tenantId: tenant.id, chargeId: charge!.id, mode: required ? "REQUIRED" : "OPTIONAL" });
      if (pref.ok) return checkout(pref.initPoint, charge!.amountCents);
      if (required) return { ok: false, error: PAYMENT_UNAVAILABLE_ERROR };
      await cancelTurneroChargeWithoutPreference({ tenantId: tenant.id, chargeId: charge!.id });
      return reserved("payment-unavailable");
    }
    case "hold-expired":
      return { ok: false, error: HOLD_EXPIRED_ERROR };
    case "payment-in-flight":
      return { ok: false, error: PAYMENT_IN_FLIGHT_ERROR };
    case "preference-error":
      return { ok: false, error: PAYMENT_UNAVAILABLE_ERROR };
    case "promote":
      break;
  }

  // ── PENDING SIN cobro de T5 (nació con el checkout legado o antes de TP-0): se promueve una sola vez.
  let promotion: Awaited<ReturnType<typeof promoteHeldPublicBookingInTx>>;
  try {
    promotion = await prisma.$transaction((tx) => promoteHeldPublicBookingInTx(tx, { tenantId: tenant.id, bookingId }));
  } catch (e) {
    logger.error("booking.public.promote_failed", {
      bookingId,
      tenant: tenant.slug,
      err: e instanceof Error ? e.message : String(e),
    });
    return { ok: false, error: GENERIC_SUBMIT_ERROR };
  }
  switch (promotion.kind) {
    case "promoted": {
      // Otro commit: su propio aviso y su evento realtime. Mismo orden que el alta (CF2, T.C): campana → mail/push sin
      // await → realtime → esperar mail/push. El profesional es el del intento (`sameAttempt` lo exige arriba).
      await notifyPublicReservation(tenant.id, {
        practitionerId: promotion.ref.practitionerId,
        scheduledFor: promotion.ref.scheduledFor,
        serviceName: service.name,
        who,
      });
      const promotedNotify = notifyPractitionerOfOnlineBooking(tenant.id, promotion.ref.id, proNotifyHint);
      // PP: el mail al paciente sale con el turno CONFIRMED (este commit). Prueba de reclamo con el mismo criterio que
      // el reintento de arriba.
      patientMail = notifyPatientOfOnlineBooking(tenant.id, promotion.ref.id, {
        claim: proofAllowed && (await isClaimableTurneroBooking(tenant.id, promotion.ref.id)) !== null,
        signup: proofAllowed ? "auto" : "none",
        fallbackTo: self?.user.email ?? null,
      });
      await afterBookingsCommitted(tenant.id, [
        {
          bookingId: promotion.ref.id,
          practitionerId: promotion.ref.practitionerId,
          scheduledFor: promotion.ref.scheduledFor,
          roomId: promotion.ref.roomId,
          kind: "booking",
        },
      ]);
      await promotedNotify;
      await awaitNotifies();
      return reserved();
    }
    case "already-confirmed":
      return reserved();
    case "cancelled":
      return { ok: false, error: CANCELLED_REPLAY_ERROR };
    case "expired":
      return { ok: false, error: HOLD_EXPIRED_ERROR };
    case "payment-in-flight":
      return { ok: false, error: PAYMENT_IN_FLIGHT_ERROR };
    case "not-public":
      return { ok: false, error: GENERIC_SUBMIT_ERROR };
  }
}
