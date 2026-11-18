import "server-only";
import type { Prisma } from "@prisma/client";
// Superficie del paciente, sin Actor: lecturas por el canal service con el par (tenantId, patientId) A MANO en cada
// WHERE (en prod la conexión tiene BYPASSRLS: es la única barrera, AGENTS §4). La decisión de cancelar va por
// `runWithRls` porque es la MISMA lectura que la tx de CXL (`readPortalCancelDecision`).
import { prismaService as prisma } from "@/lib/db";
import { runWithRls } from "@/lib/rls";
import { cookies } from "next/headers";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import {
  BOOKING_MANAGE_COOKIE,
  isBookingManageStale,
  signBookingIcsToken,
  verifyBookingManageCookie,
  type BookingManageClaims,
} from "@/lib/booking-manage-token";
import { requirePortalPatient, loadPortalClinicContext, type PortalClinicContext, type PortalPatientRef } from "@/lib/portal-identity-internal";
import {
  PORTAL_CANCEL_AUDIT,
  readPortalCancelDecision,
  resolvePortalPrincipal,
  type PortalSelfServicePrincipal,
} from "@/lib/portal-booking-cancel-internal";
import { portalRescheduleAudits } from "@/lib/portal-booking-reschedule-internal";
import {
  getPortalBookingPayOptions,
  type PortalBookingPayOptionsDTO,
  type PortalPayer,
  type PortalPayFailure,
} from "@/lib/portal-payments-internal";
import type { SelfServiceErrorKey } from "@/lib/portal-self-service-copy";
import { portalRefundPatientStatus } from "@/lib/online-charge-refund-internal";
import { effectiveBookingWhere } from "@/lib/online-charge-effective-sql";
import { notLapsedPublicHoldWhere } from "@/lib/booking-visibility";
import { publicPractitionerName } from "@/lib/display-name";
import { googleCalendarUrl } from "@/lib/calendar-links";
import { bookingIcs, type ClinicBookingsView } from "@/lib/portal-paths";
import { decideReschedule, needsClinicContact, portalReceptionMark } from "@/lib/portal-self-service-logic";
import { loadEffectiveBookingPolicyInTx } from "@/lib/booking-policy-internal";
import { bookingPolicyNotice, planPolicyNotice } from "@/lib/booking-policy-logic";
import { loadFeeFactsInTx } from "@/lib/booking-fees-internal";
import { planFeeAmountCents } from "@/lib/plan-policy-logic";
import type { PublicSlot, PublicSlotWindow } from "@/lib/public-booking-types";
import type {
  CancelDecision,
  ClinicContactAccess,
  RescheduleVerdict,
  SelfServiceBookingDTO,
  SelfServiceBookingStatus,
  SelfServiceState,
} from "@/lib/portal-self-service-types";
import { PORTAL_PAY_COPY } from "@/lib/portal-payments-logic";
import { feeOwedCents } from "@/lib/absence-fee-logic";
import { isBookingFeeKind, isBookingFeeStatus, type BookingFeeKind, type BookingFeeStatus } from "@/lib/booking-fees-types";

/**
 * [PP-MGA] Lectura de los turnos del paciente en el portal (`/portal/c/<slug>/turnos`, Próximos / Historial y el
 * detalle) y de la gestión del invitado (`/booking/<id>/gestionar`, C-PP4). Solo lee: las escrituras son de CXL, RSC y
 * PAY, y las envuelve `lib/portal-booking-manage.ts` (`"use server"`).
 *
 * Identidad (C-PP1 / C-PP4, contrato PP-W2-FIX literal): el principal se arma SOLO acá adentro, con
 * `requirePortalPatient(slug)` (por `(tenantId, userId)`, nunca por email) o con la cookie de gestión `ks_bm` de ESE turno
 * (`verifyBookingManageCookie(valor, { expectedBookingId })` + el horario firmado contra el de la fila). Ninguna función
 * recibe `tenantId`, `patientId`, `userId`, un `ref` ni un `now` del caller: el reloj es del server. Un turno ajeno, de
 * otro consultorio o de una cookie vieja es indistinguible de uno inexistente (`null`).
 *
 * El veredicto de la hoja sale de las MISMAS lecturas que la escritura (R4): cancelar con `readPortalCancelDecision`
 * (CXL, que ya calcula A1 con los audits de reprogramar, «Llegó» con `portalReceptionMark` y los bloqueos de C-PP-M2),
 * reprogramar con `decideReschedule` sobre `portalRescheduleAudits` (RSC, el mismo parseo del contador de D-PP-5) y
 * pagar con `getPortalBookingPayOptions` (PAY). Si MGA reconstruyera esas entradas, la hoja y la tx podían diferir y el
 * paciente veía `stale` en cada intento.
 *
 * C-PP6 · DTO por allow-list (`PORTAL_BOOKING_DETAIL_KEYS`, la barre el test): fecha y hora, servicio, profesional (nombre
 * público), sede, estado, plata online y la autogestión. Nunca DNI, teléfono, email, cobertura, notas, título ni
 * descripción del turno (los escribe el profesional), ni nada clínico.
 *
 * Invitado (B4 del revisor de W1, hallazgo 55): `isPlanBooking: false`, solo la seña PROPIA del turno (sin lo que le
 * asignaron los pagos del plan) y nada que delate un plan: el motivo «turno de plan» de cancelar se muestra como
 * «escribile al consultorio» y el «pagalo desde el plan» de pagar, como «lo pagás en el consultorio». El invitado puede
 * ser cualquiera que tenga el mail (C-PP4 alcanza un turno, no la ficha): que esté en tratamiento es dato de salud.
 */

/** Próximos: un turno que ya empezó (o que el consultorio todavía no cerró) sigue arriba hasta 4 h después. */
export const PORTAL_UPCOMING_GRACE_MS = 4 * 60 * 60 * 1000;
/** Historial: los últimos 12 meses, hasta 50 (mismo criterio que los turnos sueltos del estado de cuenta, ES4-D7). */
export const PORTAL_HISTORY_DAYS = 365;
export const PORTAL_LIST_MAX = 50;

const DAY_MS = 86_400_000;
const BOOKING_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

// ── DTOs ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Fila de Próximos / Historial (allow-list `PORTAL_BOOKING_LIST_KEYS`). */
export type PortalBookingListItem = {
  bookingId: string;
  scheduledForIso: string;
  durationMin: number;
  status: SelfServiceBookingStatus;
  serviceName: string;
  /** Nombre PÚBLICO del profesional (`publicPractitionerName`, nunca el email, DIR-0). */
  practitionerName: string;
  locationName: string | null;
  isPlanBooking: boolean;
};

export const PORTAL_BOOKING_LIST_KEYS = [
  "bookingId",
  "scheduledForIso",
  "durationMin",
  "status",
  "serviceName",
  "practitionerName",
  "locationName",
  "isPlanBooking",
] as const satisfies readonly (keyof PortalBookingListItem)[];

/** Estado del reintegro de un turno cancelado (R5), sumado sobre sus cobros efectivos. */
export type PortalBookingRefund = { status: "requested" | "pending" | "done"; cents: number };

/** Calendario (C-CAL): título sin PHI «Turno en <Consultorio>»; `.ics` con el token de SOLO lectura del turno. */
export type PortalBookingCalendar = { googleUrl: string; icsUrl: string };

/**
 * CZ (ZB-4/22) · El cargo por ausencia VIVO del turno (PENDING o PAID; uno perdonado no le deja nada al paciente, como en
 * «Pagos»). Solo centavos, tipo y estado (C-AUS8: nada de regla, profesional ni ids). `amountCents` = la multa entera
 * (`BookingFee.amountCents`, como `PortalFeeDTO`); `owedCents` = lo que se le cobra aparte (multa − lo cubierto por la
 * seña; 0 si ya no está pendiente), el «$Y» de «Se te cobra un cargo de $Y.» que vio al «Cancelar igual».
 */
export type PortalBookingFee = { kind: BookingFeeKind; amountCents: number; status: BookingFeeStatus; owedCents: number };

/**
 * Detalle del turno (K-SELF `SelfServiceBookingDTO` + lo que pide la pantalla del prototipo). `pay` es lo que el server
 * aceptaría AHORA (la hoja «Pagar»); `calendar` solo de un turno activo y futuro.
 */
export type PortalBookingDetailDTO = SelfServiceBookingDTO & {
  /**
   * [PP-ZF2-9] (ZB-17) Valor del turno para el paciente (`Booking.copagoCents`, lo que le toca pagar a él: el mismo
   * número que «Pagos» usa para un turno suelto). null = a confirmar en el consultorio. El detalle lo muestra aunque el
   * consultorio no cobre online (el prototipo siempre pinta «Valor del turno»). Nunca el arancel de la obra social ni el
   * precio de lista (P4-C). El invitado lo recibe en null (B3/B4 de W3: con obra social, el copago le contaría la
   * cobertura a quien tenga el link).
   */
  copagoCents: number | null;
  /** Cancelado: por el paciente (audit `booking.portal.cancel`) o por el consultorio. null si no está cancelado. */
  cancelledBy: "patient" | "clinic" | null;
  refund: PortalBookingRefund | null;
  pay: PortalBookingPayOptionsDTO;
  calendar: PortalBookingCalendar | null;
  /**
   * BC3 C-AUS10: la política DEL PROFESIONAL del turno (plazos, seña y multa) en el copy único de `bookingPolicyNotice`
   * (`lib/booking-policy-logic.ts`); la UI pinta las líneas tal cual. Solo de un turno PENDING / CONFIRMED que todavía no
   * empezó; si no, null. Sin precio: un % se muestra como «X % del precio de la sesión» (§H-8). Obligatorio desde el
   * integrador W3 (AUS-PORT-H5): el server la manda SIEMPRE (allow-list) y los fixtures la declaran.
   *
   * CF6b (C-PSM13): en un turno de PLAN el aviso es el DEL PLAN (`planPolicyNotice` con la foto y el monto en pesos), nunca
   * la seña ni la multa por turno; sin foto o sin multa, null. Al invitado no se le muestra ninguno (B4: no se entera de que
   * el turno es de un plan, y el aviso por turno sería falso).
   */
  policyNotice: string[] | null;
  /**
   * CZ (ZB-4/22): el cargo por ausencia vivo de un turno cancelado o ausente (`loadMoney`), para que la pérdida siga a la
   * vista después de recargar (antes solo se veía en la hoja de «Cancelar igual»). null = sin cargo vivo o turno activo.
   * Mismo patrón para el invitado: el campo viaja siempre (allow-list) y el monto es el del turno de SU link (la misma
   * cifra que le mostró la hoja antes de confirmar; no revela cobertura ni plan).
   */
  fee: PortalBookingFee | null;
};

export const PORTAL_BOOKING_DETAIL_KEYS = [
  "bookingId",
  "scheduledForIso",
  "durationMin",
  "status",
  "serviceName",
  "practitionerName",
  "locationName",
  "locationAddress",
  "paidOnlineCents",
  "copagoCents",
  "isPlanBooking",
  "selfService",
  "clinicContact",
  "cancelledBy",
  "refund",
  "pay",
  "calendar",
  "policyNotice",
  "fee",
] as const satisfies readonly (keyof PortalBookingDetailDTO)[];

/**
 * Marca y plazos para la pantalla del detalle (sobre todo la del invitado, que no tiene el layout del portal). Es
 * `PortalClinicContext` SIN `contact`: WhatsApp y teléfono viajan solo en `booking.clinicContact` y solo si algún camino
 * manda al consultorio (K-SELF `needsClinicContact`). BC3 (C-AUS1, D-AUS-5): en el detalle, `windows` son los plazos
 * EFECTIVOS del profesional de ESE turno (heredan del consultorio), los mismos que deciden cancelar y reprogramar: la nota
 * («podés cancelarlo hasta 24 h antes») y la regla dicen lo mismo.
 */
export type PortalBookingClinicDTO = Omit<PortalClinicContext, "contact">;

export type PortalBookingDetailResult = {
  viewer: "patient" | "guest";
  clinic: PortalBookingClinicDTO;
  booking: PortalBookingDetailDTO;
};

// ── Lecturas ────────────────────────────────────────────────────────────────────────────────────────────────────────

const LIST_SELECT = {
  id: true,
  scheduledFor: true,
  durationMin: true,
  status: true,
  programId: true,
  service: { select: { name: true } },
  // DIR-0: sin `email`; el portal nunca muestra el email del profesional como nombre.
  practitioner: { select: { user: { select: { fullName: true } } } },
  location: { select: { name: true } },
} satisfies Prisma.BookingSelect;

/**
 * Próximos / Historial del paciente con sesión en `/portal/c/<slug>/turnos`. `null` = sin ficha vinculada en ese
 * consultorio (la página manda a ingresar). Una sentencia después de la identidad.
 *  - Próximos: PENDING / CONFIRMED desde hace 4 h (`PORTAL_UPCOMING_GRACE_MS`), sin la reserva del turnero vencida sin pago
 *    (`notLapsedPublicHoldWhere`, CF4 E2: no es un turno del paciente), el más cercano primero.
 *  - Historial: lo que no está en Próximos (cancelado, realizado, ausente o pasado) de los últimos 12 meses, el más
 *    nuevo primero. Un turno cancelado a futuro también va acá: ya no es «próximo».
 */
export async function getPortalBookings(slug: string, view: ClinicBookingsView): Promise<PortalBookingListItem[] | null> {
  const ref = await requirePortalPatient(slug);
  if (!ref) return null;
  return listBookingsOf(ref, view === "historial" ? "historial" : "proximos", new Date());
}

async function listBookingsOf(ref: PortalPatientRef, view: ClinicBookingsView, now: Date): Promise<PortalBookingListItem[]> {
  const since = new Date(now.getTime() - PORTAL_UPCOMING_GRACE_MS);
  const own: Prisma.BookingWhereInput = { tenantId: ref.tenantId, patientId: ref.patientId };
  const where: Prisma.BookingWhereInput =
    view === "proximos"
      ? { ...own, status: { in: ["PENDING", "CONFIRMED"] }, scheduledFor: { gte: since }, AND: [notLapsedPublicHoldWhere(now)] }
      : {
          ...own,
          scheduledFor: { gte: new Date(now.getTime() - PORTAL_HISTORY_DAYS * DAY_MS) },
          AND: [
            notLapsedPublicHoldWhere(now),
            { OR: [{ status: { in: ["CANCELLED", "COMPLETED", "NO_SHOW"] } }, { scheduledFor: { lt: since } }] },
          ],
        };
  const rows = await prisma.booking.findMany({
    where,
    orderBy: view === "proximos" ? [{ scheduledFor: "asc" }, { id: "asc" }] : [{ scheduledFor: "desc" }, { id: "desc" }],
    take: PORTAL_LIST_MAX,
    select: LIST_SELECT,
  });
  return rows.map((b) => ({
    bookingId: b.id,
    scheduledForIso: b.scheduledFor.toISOString(),
    durationMin: b.durationMin,
    status: b.status as SelfServiceBookingStatus,
    serviceName: b.service.name,
    practitionerName: publicPractitionerName(b.practitioner.user.fullName),
    locationName: b.location?.name ?? null,
    isPlanBooking: b.programId != null,
  }));
}

/** Detalle de un turno del paciente con sesión. `null` = no es suyo, no existe o no tiene ficha en ese consultorio. */
export async function getPortalBookingDetail(slug: string, bookingId: string): Promise<PortalBookingDetailResult | null> {
  if (!BOOKING_ID_RE.test(bookingId ?? "")) return null;
  const ref = await requirePortalPatient(slug);
  if (!ref) return null;
  return detailFor({ kind: "patient", ref, slug }, bookingId);
}

/**
 * Detalle del turno para la gestión del invitado (`/booking/<id>/gestionar`). La cookie se lee de `cookies()` (en la
 * página y en las actions viaja sola: su `Path` es `/booking/<id>`); `cookieValue` es para los tests y para una route
 * que ya la leyó. `null` = sin cookie, de otro turno, vencida o de un horario viejo (reprogramado): «este link ya no vale».
 */
export async function getGuestBookingDetail(bookingId: string, cookieValue?: string | null): Promise<PortalBookingDetailResult | null> {
  if (!BOOKING_ID_RE.test(bookingId ?? "")) return null;
  const guest = await resolveGuest(bookingId, cookieValue);
  if (!guest) return null;
  return detailFor({ kind: "guest", ...guest }, bookingId);
}

// ── Identidad ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** El invitado: la cookie firmada de ESTE turno, sin vencer y con el horario que firmó. */
export type PortalGuest = { cookie: string; claims: BookingManageClaims };

function readManageCookie(): string | null {
  try {
    return cookies().get(BOOKING_MANAGE_COOKIE)?.value ?? null;
  } catch {
    return null; // fuera de un request (scripts): sin cookie
  }
}

/**
 * C-PP4: firma + `expectedBookingId` (B1) + vencimiento, y el horario firmado contra el de la fila (`isBookingManageStale`:
 * reprogramar mata la cookie vieja, R3). La fila se busca con `where { id, tenantId, patientId }` de la cookie: una
 * cookie bien firmada de un turno que ya no es de esa ficha no alcanza nada. Exportada para las actions de MGA.
 */
export async function resolveGuest(bookingId: string, cookieValue?: string | null): Promise<PortalGuest | null> {
  const value = cookieValue !== undefined ? cookieValue : readManageCookie();
  if (!value) return null;
  const v = verifyBookingManageCookie(value, { expectedBookingId: bookingId });
  if (v.status !== "ok") return null;
  const b = await prisma.booking.findFirst({
    where: { id: bookingId, tenantId: v.claims.tenantId, patientId: v.claims.patientId },
    select: { scheduledFor: true },
  });
  if (!b || isBookingManageStale(v.claims, b.scheduledFor)) return null;
  return { cookie: value, claims: v.claims };
}

/**
 * CF6b (C-PSM13) · el aviso de política de un turno de PLAN: «Si no venís o avisás con menos de 24 h, se cobra un cargo de
 * $X, que se suma a lo que debés del plan.». Rige SOLO la foto del plan (`TreatmentProgram.planRuleId`, D-CF6-B8), con el
 * plazo efectivo del profesional del turno (C-AUS3 / E13) y el monto en pesos de `planFeeAmountCents` (K1, la única cuenta
 * del monto: la misma que cobra el cierre, W1-REV-3). Los tres salen de `loadFeeFactsInTx` (PSM-FEE): UNA sentencia, sin
 * locks, la misma lectura que cotiza el cargo al cerrar el turno, así el aviso y el cargo no pueden decir cifras distintas.
 *
 * Sin foto, multa NONE o monto 0 (PERCENT sin cuota ni precio Particular, o menos de $1) → null: no se promete un cargo que
 * nunca se cobraría (W1-REV-3, resuelto acá sin tocar K1). El texto no lleva título del plan, servicio ni profesional.
 */
async function planNoticeOf(tenantId: string, bookingId: string): Promise<string[] | null> {
  const facts = await loadFeeFactsInTx(prisma, tenantId, bookingId);
  const rule = facts?.planRule ?? null;
  if (!facts || !rule || rule.feeKind === "NONE") return null;
  const feeQuoteCents = planFeeAmountCents(rule, facts.planFeeBase);
  if (feeQuoteCents === 0) return null;
  const lines = planPolicyNotice(rule, facts.cancelMinMinutes, { feeQuoteCents }).lines;
  return lines.length > 0 ? lines : null;
}

type Viewer =
  | { kind: "patient"; ref: PortalPatientRef; slug: string }
  | ({ kind: "guest" } & PortalGuest);

const DETAIL_SELECT = {
  id: true,
  scheduledFor: true,
  durationMin: true,
  status: true,
  programId: true,
  onlineDepositCents: true,
  copagoCents: true,
  // PP-W3F11 (B3): para saber si el PAID es solo del plan (no salen al DTO).
  paymentStatus: true,
  copagoPaymentMethod: true,
  copagoCollectedById: true,
  arrivedAt: true,
  calledAt: true,
  attendingAt: true,
  practitionerId: true,
  service: { select: { name: true } },
  practitioner: { select: { user: { select: { fullName: true } } } },
  location: { select: { name: true, address: true } },
} satisfies Prisma.BookingSelect;

async function detailFor(viewer: Viewer, bookingId: string): Promise<PortalBookingDetailResult | null> {
  const now = new Date();
  const scope =
    viewer.kind === "patient"
      ? { tenantId: viewer.ref.tenantId, patientId: viewer.ref.patientId }
      : { tenantId: viewer.claims.tenantId, patientId: viewer.claims.patientId };
  const [b, ctx] = await Promise.all([
    prisma.booking.findFirst({ where: { id: bookingId, ...scope }, select: DETAIL_SELECT }),
    loadPortalClinicContext(scope.tenantId),
  ]);
  if (!b || !ctx) return null;
  const guest = viewer.kind === "guest";

  // Cancelar: la MISMA lectura que la tx de CXL (con el principal resuelto por CXL, así el vínculo de la ficha a la
  // cuenta se vuelve a exigir adentro). null = consultorio cerrado (BO2-D) o ya no es suyo → nada para ofrecer.
  const principal: PortalSelfServicePrincipal =
    viewer.kind === "patient" ? { kind: "ref", ref: viewer.ref } : { kind: "guest", manageCookie: viewer.cookie };
  const who = await resolvePortalPrincipal(bookingId, principal, now);
  if ("error" in who) return null;
  const activeFuture = (b.status === "PENDING" || b.status === "CONFIRMED") && b.scheduledFor.getTime() > now.getTime();
  const [cancelRaw, audits, pay, money, policy, planNotice] = await Promise.all([
    runWithRls(scope.tenantId, (tx) => readPortalCancelDecision(tx, { tenantId: scope.tenantId, bookingId, who, now })),
    portalRescheduleAudits(prisma, scope.tenantId, bookingId),
    getPortalBookingPayOptions(payerOf(viewer), bookingId, now),
    loadMoney({ ...scope, bookingId }, b.status === "CANCELLED", b.status === "CANCELLED" || b.status === "NO_SHOW"),
    // C-AUS1 / D-AUS-5: plazos del profesional del turno (1 sentencia; la decisión de cancelar lee el mismo resolver).
    loadEffectiveBookingPolicyInTx(prisma, scope.tenantId, b.practitionerId, { now }),
    // CF6b (C-PSM13): el aviso del plan, +1 sentencia SOLO en un turno de plan activo y futuro visto por el paciente.
    b.programId != null && !guest && activeFuture ? planNoticeOf(scope.tenantId, b.id) : Promise.resolve(null),
  ]);
  const windows = {
    cancelMinMinutes: policy?.cancelMinMinutes ?? null,
    rescheduleMinMinutes: policy?.rescheduleMinMinutes ?? null,
  };

  const closed: CancelDecision = { mode: null, reason: "not-active" };
  let cancel: CancelDecision = cancelRaw ?? closed;
  let reschedule: RescheduleVerdict = ctx.surfacesOpen
    ? decideReschedule({
        status: b.status as SelfServiceBookingStatus,
        scheduledFor: b.scheduledFor,
        now,
        attendingAt: portalReceptionMark(b),
        rescheduleMinMinutes: windows.rescheduleMinMinutes,
        reschedulesUsed: audits.length,
      })
    : { kind: "unavailable", reason: "not-active" };
  if (cancelRaw == null) reschedule = { kind: "unavailable", reason: "not-active" };
  // B4: el invitado no se entera de que el turno es de un plan. «Avisar» de un turno de plan pasa a «escribile al
  // consultorio» (bloqueo sin motivo: el copy de K-SELF dice solo «Para cancelarlo, escribile al consultorio.»). El
  // veredicto de reprogramar no dice nada del plan y queda igual (decisión 7: el de plan se reprograma).
  if (guest && cancel.mode === "notify" && cancel.reason === "plan-booking") {
    cancel = { mode: "contact", reason: "blocked", blockers: [] };
  }
  // PP-W3F11 (B3 del revisor de W3): tampoco se entera de la cobertura. «Tu obra social o prepaga ya pagó este turno»
  // le dice a quien tenga el link (un dispositivo compartido, un familiar) que la persona tiene obra social y que ya
  // liquidó: queda «escribile al consultorio» SIN ese motivo (los demás bloqueos son de la plata que el invitado ve).
  if (guest && cancel.mode === "contact" && cancel.reason === "blocked" && cancel.blockers.includes("insurer-paid")) {
    cancel = { ...cancel, blockers: cancel.blockers.filter((r) => r !== "insurer-paid") };
  }
  const selfService: SelfServiceState = {
    cancel,
    reschedule,
    // Misma regla que `buildSelfServiceState` (K-SELF, E4; BC3: `whatsapp` también): algún camino manda al consultorio.
    needsClinicContact: needsClinicContact(cancel, reschedule),
  };

  // PP-W3F11 (B3): «Este turno ya está pagado» con `paidOnlineCents: 0` le cuenta al invitado que lo pagó el plan (B4).
  // Si lo único que lo pagó son asignaciones de un pago del plan («Pagado con el plan»: PAID por Mercado Pago, sin
  // cobrador, sin cobro propio PAID y con lo asignado > 0), ve «no tiene nada para pagar», que es igual de cierto.
  // Pagado a mano o con un cobro propio: «ya está pagado» no revela nada y queda.
  const paidOnlyByPlan =
    b.paymentStatus === "PAID" &&
    b.copagoPaymentMethod === "MERCADO_PAGO" &&
    b.copagoCollectedById == null &&
    !money.ownPaid &&
    b.onlineDepositCents - money.ownDepositCents > 0;
  const payDto: PortalBookingPayOptionsDTO =
    guest && pay.kind === "unavailable" && pay.reason === "plan-total"
      ? { kind: "unavailable", bookingId, reason: "no-account", message: PORTAL_PAY_COPY.unavailable["no-account"] }
      : guest && pay.kind === "unavailable" && pay.reason === "paid" && paidOnlyByPlan
        ? { kind: "unavailable", bookingId, reason: "nothing-due", message: PORTAL_PAY_COPY.unavailable["nothing-due"] }
        : pay;

  const practitionerName = publicPractitionerName(b.practitioner.user.fullName);
  const booking: PortalBookingDetailDTO = {
    bookingId: b.id,
    scheduledForIso: b.scheduledFor.toISOString(),
    durationMin: b.durationMin,
    status: b.status as SelfServiceBookingStatus,
    serviceName: b.service.name,
    practitionerName,
    locationName: b.location?.name ?? null,
    locationAddress: b.location?.address ?? null,
    // B4: el invitado ve solo la seña propia (sin las asignaciones de los pagos del plan que suma `onlineDepositCents`).
    paidOnlineCents: guest ? money.ownDepositCents : b.onlineDepositCents,
    copagoCents: guest ? null : b.copagoCents,
    isPlanBooking: guest ? false : b.programId != null,
    selfService,
    clinicContact: selfService.needsClinicContact ? { whatsapp: ctx.contact.whatsapp, phone: ctx.contact.phone } : null,
    cancelledBy: b.status === "CANCELLED" ? (money.cancelledByPatient ? "patient" : "clinic") : null,
    refund: b.status === "CANCELLED" ? (guest ? money.ownRefund : money.refund) : null,
    pay: payDto,
    calendar: calendarOf({ ...scope, bookingId: b.id, b, clinicName: ctx.name, practitionerName, now }),
    policyNotice: !activeFuture
      ? null
      : b.programId != null
        ? // CF6b (C-PSM13): turno de plan → el aviso del plan (o nada). Nunca `bookingPolicyNotice` (seña y multa por turno).
          planNotice
        : policy
          ? bookingPolicyNotice(policy).lines
          : null,
    fee: money.fee,
  };
  // Allow-list explícita (no un spread de `ctx`): si ID suma un campo al contexto, no viaja solo al invitado.
  const clinic: PortalBookingClinicDTO = {
    slug: ctx.slug,
    name: ctx.name,
    vertical: ctx.vertical,
    palette: ctx.palette,
    logoUrl: ctx.logoUrl,
    windows,
    dayReminderHour: ctx.dayReminderHour,
    payments: ctx.payments,
    modules: ctx.modules,
    bookingOpen: ctx.bookingOpen,
    surfacesOpen: ctx.surfacesOpen,
  };
  return { viewer: viewer.kind, clinic, booking };
}

/** PAY resuelve su propia identidad: la misma sesión (slug) o la misma cookie, nunca ids sueltos. */
function payerOf(viewer: Viewer): PortalPayer {
  return viewer.kind === "patient" ? { kind: "patient", slug: viewer.slug } : { kind: "guest", cookie: viewer.cookie };
}

type MoneyFacts = {
  /** Σ de las señas efectivas PAID del turno que NO son pagos del plan (lo que ve el invitado, B4). */
  ownDepositCents: number;
  /** PP-W3F11: hay algún cobro propio (no del plan) PAID efectivo en el turno (seña o pago entero). */
  ownPaid: boolean;
  refund: PortalBookingRefund | null;
  /** Lo mismo, solo con los cobros propios del turno (sin pagos del plan). */
  ownRefund: PortalBookingRefund | null;
  cancelledByPatient: boolean;
  /** CZ (ZB-4/22): el cargo vivo del turno cerrado (cancelado o ausente). */
  fee: PortalBookingFee | null;
};

/**
 * Cobros efectivos del turno (`effectiveBookingWhere`, CF5: lo imputado A él cuenta, lo imputado DESDE él a otro no) y,
 * si está cancelado, el audit de la cancelación del paciente. 1-2 sentencias; CZ (ZB-4/22): +1 en paralelo SOLO con el
 * turno cerrado (cancelado o ausente), el cargo vivo por `BookingFee_bookingId_live_key`, con `tenantId` y `patientId` A
 * MANO (canal service, BYPASSRLS: es la única barrera; el par sale de la sesión o de la cookie, nunca del cliente).
 */
async function loadMoney(
  scope: { tenantId: string; patientId: string; bookingId: string },
  cancelled: boolean,
  closed: boolean
): Promise<MoneyFacts> {
  const { tenantId, patientId, bookingId } = scope;
  const [charges, cancelAudit, feeRow] = await Promise.all([
    prisma.onlineCharge.findMany({
      where: { tenantId, ...effectiveBookingWhere(bookingId) },
      select: { kind: true, imputedKind: true, status: true, amountCents: true, paidAmountCents: true, programId: true, rawPayload: true },
      orderBy: { id: "asc" },
    }),
    cancelled
      ? prisma.auditEvent.findFirst({
          where: { tenantId, entity: "Booking", entityId: bookingId, action: PORTAL_CANCEL_AUDIT },
          select: { id: true },
        })
      : Promise.resolve(null),
    closed
      ? prisma.bookingFee.findFirst({
          where: { tenantId, patientId, bookingId, status: { in: ["PENDING", "PAID"] } },
          select: { kind: true, status: true, amountCents: true, depositAppliedCents: true },
        })
      : Promise.resolve(null),
  ]);
  const own = charges.filter((c) => c.programId == null);
  const ownDepositCents = own
    .filter((c) => c.status === "PAID" && (c.imputedKind ?? c.kind) === "DEPOSIT")
    .reduce((s, c) => s + c.amountCents, 0);
  return {
    ownDepositCents,
    ownPaid: own.some((c) => c.status === "PAID"),
    refund: cancelled ? refundOf(charges) : null,
    ownRefund: cancelled ? refundOf(own) : null,
    cancelledByPatient: cancelAudit != null,
    fee: portalBookingFeeOf(feeRow),
  };
}

/** Proyección por allow-list del cargo (Prisma da `String`: kind y estado fuera de vocabulario → sin cargo). */
export function portalBookingFeeOf(
  r: { kind: string; status: string; amountCents: number; depositAppliedCents: number } | null
): PortalBookingFee | null {
  if (!r || !isBookingFeeKind(r.kind) || !isBookingFeeStatus(r.status) || r.status === "WAIVED") return null;
  return {
    kind: r.kind,
    amountCents: r.amountCents,
    status: r.status,
    owedCents: feeOwedCents({ status: r.status, amountCents: r.amountCents, depositAppliedCents: r.depositAppliedCents }),
  };
}

/** Estado del reintegro para el paciente (CXL): `pending` manda (lo hace el consultorio), después `requested`, `done`. */
function refundOf(charges: ReadonlyArray<{ status: string; rawPayload: unknown; amountCents: number; paidAmountCents: number | null }>): PortalBookingRefund | null {
  let cents = 0;
  const states = new Set<"done" | "requested" | "pending">();
  for (const c of charges) {
    const s = portalRefundPatientStatus(c);
    if (!s) continue;
    states.add(s);
    cents += c.paidAmountCents ?? c.amountCents;
  }
  if (states.size === 0) return null;
  const status = states.has("pending") ? "pending" : states.has("requested") ? "requested" : "done";
  return { status, cents };
}

/**
 * «Agregar al calendario» (C-CAL): solo un turno PENDING / CONFIRMED que todavía no empezó. Título sin PHI («Turno en
 * <Consultorio>»: ni servicio ni profesional en el título); el profesional va en el detalle del evento. El `.ics` lleva
 * el token de SOLO lectura del turno (`signBookingIcsToken`, M5): no gestiona nada y vence con el link.
 */
function calendarOf(o: {
  tenantId: string;
  patientId: string;
  bookingId: string;
  b: { scheduledFor: Date; durationMin: number; status: string; location: { name: string; address: string | null } | null };
  clinicName: string;
  practitionerName: string;
  now: Date;
}): PortalBookingCalendar | null {
  const { b } = o;
  if ((b.status !== "PENDING" && b.status !== "CONFIRMED") || b.scheduledFor.getTime() <= o.now.getTime()) return null;
  try {
    const end = new Date(b.scheduledFor.getTime() + Math.max(1, b.durationMin) * 60_000);
    const location = b.location ? [b.location.name, b.location.address].map((s) => s?.trim()).filter(Boolean).join(", ") : null;
    const googleUrl = googleCalendarUrl({
      title: `Turno en ${o.clinicName}`,
      start: b.scheduledFor,
      end,
      details: o.practitionerName ? `Con ${o.practitionerName}` : null,
      location,
    });
    const icsToken = signBookingIcsToken({ bookingId: o.bookingId, patientId: o.patientId, tenantId: o.tenantId, scheduledFor: b.scheduledFor });
    const icsUrl = new URL(bookingIcs(o.bookingId, icsToken), env.NEXT_PUBLIC_APP_URL).href;
    return { googleUrl, icsUrl };
  } catch (err) {
    // Un dato raro (duración 0, fecha fuera de rango) no tira la página: el detalle sale sin calendario.
    logger.warn("portal.booking.calendar_failed", { tenantId: o.tenantId, bookingId: o.bookingId, error: err instanceof Error ? err.name : "unknown" });
    return null;
  }
}

// ── Contrato de las actions (`lib/portal-booking-manage.ts`) ────────────────────────────────────────────────────────
// Los tipos viven acá y no en el archivo `"use server"` (AGENTS §4: ese archivo exporta solo funciones async). La UI
// los importa con `import type` (se borran al compilar: no arrastran este módulo `server-only` al cliente).

/**
 * Desde dónde actúa el paciente. Es lo ÚNICO de identidad que manda el cliente, y no autoriza nada: con `patient` el
 * server corre `requirePortalPatient(slug)` (la sesión); con `guest`, lee la cookie `ks_bm` del turno. Nunca `tenantId`,
 * `patientId`, `userId`, un `ref` ni un `now` (los schemas son `strict`: una clave de más rechaza el pedido entero).
 */
export type PortalManageScope = { kind: "patient"; slug: string } | { kind: "guest" };

export type PortalManageErrorCode =
  | SelfServiceErrorKey
  /** El input no pasó el schema (forma, clave de más, id raro): no se leyó ni se escribió nada. */
  | "invalid"
  /** `pub:slots:<ip>` agotado (lista de horarios). */
  | "rateLimited"
  /** PAY: el copy sale de `portalPayFailureCopy`. */
  | PortalPayFailure;

/** Forma de `ActionResult` (lib/validation.ts) + `code` para que la UI decida (p. ej. `stale` → recargar el detalle). */
export type PortalManageResult<T> = { ok: true; data: T } | { ok: false; error: string; code: PortalManageErrorCode };

export type PortalCancelActionInput = {
  scope: PortalManageScope;
  bookingId: string;
  /** `scheduledForIso` del DTO que pintó la hoja. */
  expectedScheduledFor: string;
  /**
   * Lo que pintó la hoja (R5): a tiempo `{ mode: cancel.mode, refundCents: cancel.mode === "refund" ? cancel.refundCents : 0 }`;
   * «Cancelar igual» (BC3 C-AUS4) `{ mode: "forfeit", forfeitCents, feeCents, feeOwedCents }` tal cual vino en `cancel`.
   */
  expected: { mode: "refund" | "cancel"; refundCents: number } | { mode: "forfeit"; forfeitCents: number; feeCents: number; feeOwedCents: number };
  /** UUID por instancia de la hoja. */
  sheetUuid: string;
};
export type PortalCancelActionData = { replay: boolean; refund: PortalBookingRefund | null };

export type PortalNotifyActionInput = { scope: PortalManageScope; bookingId: string; expectedScheduledFor: string };
export type PortalNotifyActionData = { replay: boolean; notifiedAtIso: string };

export type PortalRescheduleActionInput = {
  scope: PortalManageScope;
  bookingId: string;
  expectedScheduledFor: string;
  /** `PublicSlot.iso` elegido de `listPortalRescheduleSlots`. */
  toScheduledFor: string;
};
/** Al invitado la cookie nueva se la escribe la action (httpOnly, `Path=/booking/<id>`); acá no viaja su valor. */
export type PortalRescheduleActionData = {
  fromScheduledForIso: string;
  scheduledForIso: string;
  remaining: number;
  replay: boolean;
};

/** Sin `day`: la ventana TP-1 desde `from` (default hoy AR). Con `day`: los horarios de ese día AR. */
export type PortalRescheduleSlotsInput = { scope: PortalManageScope; bookingId: string; from?: string | null; day?: string | null };
export type PortalRescheduleSlotsView =
  | { kind: "window"; remaining: number; currentIso: string; window: PublicSlotWindow }
  | { kind: "day"; remaining: number; currentIso: string; slots: PublicSlot[] }
  /**
   * No hay horarios para ofrecer: `verdict` (K-SELF no lo deja: nota con `rescheduleContactNote`) o `not-offered` (el
   * servicio no se ofrece online con ese profesional, hallazgo 84: «Escribile al consultorio»). Trae el contacto (E4).
   */
  | { kind: "unavailable"; reason: "verdict" | "not-offered"; verdict: RescheduleVerdict | null; clinicContact: ClinicContactAccess };

export type PortalPayActionInput = { scope: PortalManageScope; bookingId: string; purpose: "DEPOSIT" | "REST"; sheetUuid: string };
/** La UI navega a `checkoutUrl` (Mercado Pago); `payUrl` es `/pagar/<token>` para «abrir de nuevo». */
export type PortalPayActionData = { checkoutUrl: string; payUrl: string };
