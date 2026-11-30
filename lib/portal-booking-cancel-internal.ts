import "server-only";
import { z } from "zod";
import { NotificationKind, Prisma } from "@prisma/client";
// Superficie del paciente, sin Actor: la tx va por `runWithRls(tenantId)` (RLS aplicado con el GUC del consultorio del
// turno) y las lecturas de después del commit por el canal service; `tenantId` A MANO en cada WHERE (en prod la conexión
// tiene BYPASSRLS: es la única barrera, AGENTS §4).
import { prismaService } from "@/lib/db";
import { runWithRls, type DbClient } from "@/lib/rls";
import { auditInTx } from "@/lib/audit";
import { env, mpConnectMode } from "@/lib/env";
import { logger } from "@/lib/logger";
import { formatARS } from "@/lib/format";
import { sendEmail } from "@/lib/email";
// Registra el sink de EmailLog (cada emisor lo importa junto con `sendEmail`, `lib/email/log.ts`).
import "@/lib/email/log";
import { notifyTenantOwners } from "@/lib/notifications-internal";
import { afterBookingsCommitted } from "@/lib/booking-events-internal";
import { cookies } from "next/headers";
import { BOOKING_MANAGE_COOKIE, verifyBookingManageCookie } from "@/lib/booking-manage-token";
import { requirePortalPatient, type PortalPatientRef } from "@/lib/portal-identity-internal";
import { patientMailRecipient } from "@/lib/booking-guest-mail";
import { buildPatientBookingMail, type PatientBookingMailDto, type PatientBookingMailEvent } from "@/lib/booking-patient-notify-internal";
import { bookingWhenAR } from "@/lib/booking-pro-notify-logic";
import { publicPractitionerName } from "@/lib/display-name";
import { effectiveBookingWhere } from "@/lib/online-charge-effective-sql";
import { chargeFlagsOf } from "@/lib/online-charges-view";
import { cancelLiveLinksForBookingInTx } from "@/lib/payment-links-internal";
import { expirePreferencesBestEffort, type MpAccountRef } from "@/lib/mp-connect/account-client";
import {
  ChargeRefundRelockError,
  beginChargeRefundInTx,
  portalRefundPatientStatus,
  refundPortalChargesAfterCommit,
} from "@/lib/online-charge-refund-internal";
import {
  PORTAL_RESCHEDULE_AUDIT_ACTION,
  decideCancelMode,
  portalCancelIsLate,
  portalReceptionMark,
  rescheduledOutsideCancelWindow,
} from "@/lib/portal-self-service-logic";
import { loadEffectiveBookingPolicyInTx } from "@/lib/booking-policy-internal";
import { patientLatePenalty, samePatientPenalty } from "@/lib/absence-fee-logic";
import { closeTrailPatch, patientClosePath } from "@/lib/booking-close-logic";
import { BOOKING_FEE_COPY, PatientPenaltyExpectedSchema } from "@/lib/booking-fees-types";
import {
  afterFeeCommitted,
  bookingFeeWriteErrorOf,
  createFeeInTx,
  quoteFeeInTx,
  type FeeAfterCommit,
  type FeeQuote,
} from "@/lib/booking-fees-internal";
import { PORTAL_GUEST_CREATOR } from "@/lib/portal-payments-internal";
import type {
  CancelDecision,
  PortalLatePenalty,
  PortalRescheduleAudit,
  SelfServiceBookingStatus,
  SelfServiceChargeInput,
  SelfServiceChargeKind,
  SelfServiceChargeStatus,
  SelfServiceCopagoStatus,
  SelfServiceMpAccountStatus,
} from "@/lib/portal-self-service-types";
import type { SelfServiceErrorKey } from "@/lib/portal-self-service-copy";
import { clinicBookingWizard } from "@/lib/portal-paths";
import { isSiteSlugShape, siteLogoUrl } from "@/lib/clinic-site-logic";
import { RESERVED_SLUGS } from "@/lib/onboarding-logic";
import { toWhatsAppE164 } from "@/lib/phone";
import { publicSurfacesOpenFor } from "@/lib/public-booking-internal";

/**
 * [PP-CXL] Cancelar un turno desde el portal (C-PP-M2) y «Avisar que no puedo ir» (C-PP-M4). Núcleo de server, sin
 * action: la action del portal (MGA, W3) resuelve la identidad y llama a `cancelPortalBooking` /
 * `notifyPortalCannotAttend`; acá se autoriza OTRA VEZ por `(tenantId, patientId)` dentro de la tx.
 *
 * Por qué así (decisión 2 de Martin, R4/R5 del gate, D-PP-6/7):
 *  - La hoja muestra lo que el server decidió (`decideCancelMode`, MGA) y la tx lo vuelve a decidir con el turno
 *    `FOR UPDATE`. Si cambió algo entre las dos (un pago que entró, un reintegro del staff, el plazo que venció, un
 *    cobro a mano), NO se escribe nada y el paciente ve `stale` (o `windowClosed` / `rescheduledLate`, que dicen por
 *    qué): el monto que vio es el que se reintegra (R5), nunca otro.
 *  - **Fail-closed sin escribir**: cualquier bloqueo de C-PP-M2 (copago a mano, obra social, `Payment` legado, cobro
 *    AUTHORIZED, reintegro en curso o en disputa, cuenta no ACTIVE, MP apagado), «Llegó» (`portalReceptionMark`), turno de plan,
 *    fuera de plazo o reprogramado fuera de plazo (A1) → error, cero filas tocadas.
 *  - Reintegro TOTAL por cobro con `beginChargeRefundInTx` (la misma marca, el mismo audit y la MISMA clave
 *    `kinesoft-refund-<chargeId>` que «Reintegrar» del staff): portal y staff a la vez = un reintegro. Los cobros son
 *    los EFECTIVOS del turno (`effectiveBookingWhere`): lo imputado A este turno se reintegra (decisión 37); lo imputado
 *    DESDE él a otro turno no se toca (sigue pagando el otro).
 *
 * BC3 (C-AUS4, decisiones 32 y 34; AUS-PORT): el plazo es el EFECTIVO del profesional del turno (`effectiveBookingPolicy`,
 * C-AUS1) y «tarde» ya no es «Avisar»: sin pagado de antemano ni multa → `whatsapp` (sin botón, nada se escribe); con
 * alguno → `forfeit` («Cancelar igual»: cancela SIN reintegro, anula los links del turno y el cargo `LATE_CANCEL` se crea
 * solo con origen PATIENT_PORTAL / PATIENT_LINK, `forfeitInTx`). Toda cancelación del paciente deja el rastro
 * (`cancelSource` + `cancelledByUserId`) en el MISMO UPDATE que el estado. «Avisar que no puedo ir» queda para el plan.
 *
 * Orden de locks (§6, el del webhook de MP y el de la imputación): `Booking FOR UPDATE` → `OnlineCharge FOR UPDATE`
 * (adentro de `beginChargeRefundInTx`, que re-toma el mismo turno: re-entrante). Nada de locks de agenda: cancelar no
 * ocupa cupo. El POST a Mercado Pago va DESPUÉS del commit (nunca HTTP con el turno bloqueado).
 */

/** Audit de la cancelación del paciente (uno por turno; es también la marca del replay). */
export const PORTAL_CANCEL_AUDIT = "booking.portal.cancel";
/** Audit de «Avisar que no puedo ir» desde el portal (el chip lo deja `patientCancelRequestedAt`; esto es el rastro). */
export const PORTAL_CANNOT_ATTEND_AUDIT = "booking.portal.cannot_attend";
/** Audit que escribe RSC al reprogramar (contrato de K-SELF, hallazgo 26): de acá sale el flag A1. Misma constante que RSC. */
export const PORTAL_RESCHEDULE_AUDIT = PORTAL_RESCHEDULE_AUDIT_ACTION;
/** C-PP-M2: presupuesto del reintegro después del commit (el paciente espera la respuesta de la hoja). */
export const PORTAL_REFUND_BUDGET_MS = 8_000;

/**
 * Quién pide (C-PP1 / C-PP4; misma forma que `PortalPayer` de PAY, `lib/portal-payments-internal.ts`, para que MGA arme
 * una sola cosa):
 *  - `{ kind: "patient", slug }`: la sesión del portal en `/portal/c/<slug>/…`, resuelta acá con
 *    `requirePortalPatient(slug)` (por `(tenantId, userId)`, nunca por email);
 *  - `{ kind: "ref", ref }`: lo mismo ya resuelto por el caller: `ref` es LO QUE DEVOLVIÓ `requirePortalPatient` (una
 *    action de MGA que ya lo llamó, o los tests). Fixer de PP-W2 (M1): reemplaza a `{ kind: "patient", userId,
 *    patientId }` + `tenantId` del input, que dejaba armar la identidad con ids sueltos: la identidad nunca puede venir
 *    de un objeto que arma el cliente. MGA NUNCA arma `ref` a mano ni lo recibe del form (contrato PP-W2-FIX);
 *  - `{ kind: "guest", manageCookie? }`: el invitado con la cookie de gestión `ks_bm` de ESE turno (`Path=/booking/<id>`),
 *    verificada acá con `expectedBookingId`; sin `manageCookie` se lee de `cookies()`.
 * El consultorio sale SIEMPRE de la identidad (sesión, `ref` o cookie firmada), nunca del input. En los tres casos la tx
 * vuelve a exigir el par: `Booking WHERE id, tenantId, patientId` y, con sesión, el vínculo `Patient.userId = userId`
 * sin archivar.
 */
export type PortalSelfServicePrincipal =
  | { kind: "patient"; slug: string }
  | { kind: "ref"; ref: PortalPatientRef }
  | { kind: "guest"; manageCookie?: string | null };

/**
 * Lo que vio el paciente en la hoja (sale del DTO de MGA): si la tx decide otra cosa, `stale`.
 *  - `refund` / `cancel` (a tiempo, C-PP-M2): el monto exacto del reintegro;
 *  - `forfeit` (tarde, BC3 C-AUS4): la pérdida que mostró «Cancelar igual» (`forfeitCents`, `feeCents`, `feeOwedCents`),
 *    tal cual la armó el server (R5). Si la tx calcula otra (entró un pago, cambió la multa) → `stale`.
 */
export type PortalCancelExpected =
  | { mode: "refund" | "cancel"; refundCents: number }
  | { mode: "forfeit"; forfeitCents: number; feeCents: number; feeOwedCents: number };

/**
 * Lo que manda la hoja. Fixer de PP-W2 (M1): sin `tenantId` (sale de la identidad) ni `now` (el reloj es del server:
 * un `now` del input dejaba a quien arma el objeto correr el plazo de cancelar). El reloj de los tests va como
 * parámetro aparte (`cancelPortalBooking(input, now)`).
 */
export type PortalCancelInput = {
  principal: PortalSelfServicePrincipal;
  bookingId: string;
  /** El horario que vio el paciente (ISO o Date). El UPDATE lo vuelve a exigir. */
  expectedScheduledFor: Date | string;
  expected: PortalCancelExpected;
  /** UUID por instancia de la hoja (como `idempotencyKey` del staff): queda en el audit. */
  idempotencyKey: string;
};

/** Estado del reintegro para el paciente (R5): `requested` / `done` = Mercado Pago; `pending` = lo hace el consultorio. */
export type PortalRefundView = { status: "requested" | "pending" | "done"; cents: number };

export type PortalCancelResult =
  | { ok: true; replay: boolean; refund: PortalRefundView | null }
  | { ok: false; error: SelfServiceErrorKey };

export type PortalNotifyInput = Omit<PortalCancelInput, "expected" | "idempotencyKey">;
export type PortalNotifyResult = { ok: true; replay: boolean; notifiedAtIso: string } | { ok: false; error: SelfServiceErrorKey };

const InputSchema = z.object({
  bookingId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  expectedScheduledFor: z.coerce.date(),
});
const InWindowExpectedSchema = z.object({ mode: z.enum(["refund", "cancel"]), refundCents: z.number().int().min(0) });

/**
 * `expected` de las dos hojas. La rama `forfeit` valida los tres montos con `PatientPenaltyExpectedSchema` (AUS-K, `.strict()`
 * y SIN `mode`: se saca antes, AUS-T-H4). Cualquier otra forma → `generic` sin leer nada.
 */
function parseExpected(raw: unknown): PortalCancelExpected | null {
  if (raw && typeof raw === "object" && (raw as { mode?: unknown }).mode === "forfeit") {
    const { mode: _mode, ...rest } = raw as Record<string, unknown>;
    const p = PatientPenaltyExpectedSchema.safeParse(rest);
    return p.success ? { mode: "forfeit", ...p.data } : null;
  }
  const p = InWindowExpectedSchema.safeParse(raw);
  return p.success ? p.data : null;
}

type Who = {
  tenantId: string;
  patientId: string;
  userId: string | null;
  via: "patient" | "guest";
  cookieScheduledForMs: number | null;
};

/**
 * Resuelve el principal: la firma de la cookie o la sesión del portal. El par (tenantId, patientId) se vuelve a exigir
 * en la tx; acá solo se decide de quién es el pedido y de qué consultorio.
 */
async function resolvePrincipal(
  bookingId: string,
  p: PortalSelfServicePrincipal,
  now: Date
): Promise<Who | { error: SelfServiceErrorKey }> {
  if (p?.kind === "patient") {
    const ref = typeof p.slug === "string" ? await requirePortalPatient(p.slug) : null;
    if (!ref) return { error: "notAllowed" };
    return { tenantId: ref.tenantId, patientId: ref.patientId, userId: ref.userId, via: "patient", cookieScheduledForMs: null };
  }
  if (p?.kind === "ref") {
    const ref = p.ref;
    if (!ref || !ref.tenantId || !ref.patientId || !ref.userId) return { error: "notAllowed" };
    return { tenantId: ref.tenantId, patientId: ref.patientId, userId: ref.userId, via: "patient", cookieScheduledForMs: null };
  }
  if (p?.kind === "guest") {
    let value = p.manageCookie;
    if (value === undefined) {
      try {
        value = cookies().get(BOOKING_MANAGE_COOKIE)?.value ?? null;
      } catch {
        value = null; // fuera de un request (tests, scripts): sin cookie
      }
    }
    const v = verifyBookingManageCookie(value, { expectedBookingId: bookingId, now });
    // `stale` no sale sin `currentScheduledFor`; el horario de la cookie se compara en la tx, con el turno bloqueado.
    if (v.status !== "ok") return { error: "notAllowed" };
    return { tenantId: v.claims.tenantId, patientId: v.claims.patientId, userId: null, via: "guest", cookieScheduledForMs: v.claims.scheduledForMs };
  }
  return { error: "notAllowed" };
}

/** Error que revierte la tx (después de la primera escritura). La sale como `{ ok: false, error }`. */
export class PortalCancelAbort extends Error {
  constructor(readonly key: SelfServiceErrorKey, readonly why: string) {
    super(`portal_cancel_abort:${why}`);
    this.name = "PortalCancelAbort";
  }
}

const BOOKING_SELECT = {
  id: true,
  status: true,
  scheduledFor: true,
  createdAt: true,
  practitionerId: true,
  roomId: true,
  programId: true,
  // B5 / H-RSC-1: las tres marcas de Recepción («Llegó» = `arrivedAt`); van a `portalReceptionMark`.
  arrivedAt: true,
  calledAt: true,
  attendingAt: true,
  paymentStatus: true,
  copagoPaymentMethod: true,
  copagoCollectedById: true,
  insurerPaidAt: true,
  patientCancelRequestedAt: true,
  patientReplyFor: true,
  payment: { select: { status: true, amountCents: true } },
} as const;

const CHARGE_SELECT = {
  id: true,
  kind: true,
  imputedKind: true,
  status: true,
  amountCents: true,
  paidAmountCents: true,
  mpStatus: true,
  mpPaymentId: true,
  rawPayload: true,
  mpAccount: { select: { status: true } },
} as const;

type LoadedBooking = Prisma.BookingGetPayload<{ select: typeof BOOKING_SELECT }>;
type LoadedCharge = Prisma.OnlineChargeGetPayload<{ select: typeof CHARGE_SELECT }>;

type Loaded =
  | { kind: "error"; error: SelfServiceErrorKey; why: string }
  | { kind: "ok"; b: LoadedBooking; charges: LoadedCharge[]; decision: CancelDecision; feeQuote: FeeQuote | null };

/**
 * BC3 C-AUS4 · la pérdida si cancela tarde AHORA: lo pagado de antemano (C-AUS2: PAID efectivos DEPOSIT/FULL, sin las
 * asignaciones del plan ni los cobros con reintegro pedido, AUS-K-H6) y la multa por tardía que aplicaría (C-AUS1,
 * versión por instante). Las dos salen de `quoteFeeInTx` (AUS-FEE, 2 sentencias): la MISMA cotización que usa el staff,
 * así la hoja, la tx y el cargo que nace dicen lo mismo.
 *  - «Tarde» para la multa: el chequeo de AUS-FEE (C-AUS3 / E13: si avisó a tiempo para ESTE horario, no es tardía), salvo
 *    A1 (reprogramado fuera del plazo de cancelar = tarde, C-AUS4), que va con `late: "assume"`.
 *  - El copy de la pérdida va armado (`BOOKING_FEE_COPY`, único) para que el portal no cargue `booking-fees-types`.
 */
async function latePenaltyInTx(
  tx: DbClient,
  o: { tenantId: string; bookingId: string; now: Date; rescheduledLate: boolean }
): Promise<{ penalty: PortalLatePenalty; feeQuote: FeeQuote | null }> {
  const q = await quoteFeeInTx(tx, {
    tenantId: o.tenantId,
    bookingId: o.bookingId,
    kind: "LATE_CANCEL",
    fromStatus: "CONFIRMED",
    now: o.now,
    ...(o.rescheduledLate ? { late: "assume" as const } : {}),
  });
  const feeQuote = q.quote.kind === "fee" ? q.quote : null;
  const p = patientLatePenalty({ prepaidCents: q.facts?.prepaidCents ?? 0, quote: feeQuote });
  if (p.mode === "whatsapp") return { penalty: p, feeQuote: null };
  return {
    penalty: { ...p, lines: BOOKING_FEE_COPY.patientPenaltyLines(p), confirmLabel: BOOKING_FEE_COPY.cancelAnyway },
    feeQuote,
  };
}

/**
 * Autoriza, bloquea el turno (`lock`) y decide (las dos acciones y la vista comparten esto). 7-8 sentencias, cero
 * escrituras: tenant (acceso + contacto), vínculo del paciente (solo con sesión), `Booking FOR UPDATE` por `(id, tenantId,
 * patientId)`, el turno, sus cobros efectivos, los audits de reprogramar y la política EFECTIVA del profesional del turno
 * (BC3 C-AUS1: el plazo para cancelar es suyo y hereda del consultorio, `effectiveBookingPolicy`); si cancelar AHORA es
 * tarde, +2 de la cotización (`latePenaltyInTx`).
 */
async function loadAndDecide(
  tx: DbClient,
  o: { tenantId: string; bookingId: string; who: Who; now: Date; lock: boolean }
): Promise<Loaded> {
  const { tenantId, bookingId, who, now } = o;
  // El principal se resolvió para UN consultorio: componer la tx con el GUC de otro no autoriza nada.
  if (who.tenantId !== tenantId) return { kind: "error", error: "notAllowed", why: "tenant-mismatch" };
  const tenant = await tx.tenant.findFirst({
    where: { id: tenantId },
    select: { whatsapp: true, phone: true, status: true, subscriptionStatus: true, trialEndsAt: true, subscriptionStatusChangedAt: true },
  });
  // Consultorio suspendido / cerrado: las superficies sin Actor no escriben (BO2-D), como «Mis datos» del portal.
  if (!tenant || !publicSurfacesOpenFor(tenant, now)) return { kind: "error", error: "notAllowed", why: "tenant" };
  if (who.userId) {
    const linked = await tx.patient.findFirst({
      where: { id: who.patientId, tenantId, userId: who.userId, archivedAt: null },
      select: { id: true },
    });
    if (!linked) return { kind: "error", error: "notAllowed", why: "not-linked" };
  }
  if (o.lock) {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "Booking" WHERE "id" = ${bookingId} AND "tenantId" = ${tenantId} AND "patientId" = ${who.patientId} FOR UPDATE`;
    if (locked.length !== 1) return { kind: "error", error: "notAllowed", why: "not-found" };
  }
  const b = await tx.booking.findFirst({ where: { id: bookingId, tenantId, patientId: who.patientId }, select: BOOKING_SELECT });
  if (!b) return { kind: "error", error: "notAllowed", why: "not-found" };
  // La cookie del invitado está firmada sobre un horario: si el turno se movió, es de un link viejo (R3, C-PP4).
  if (who.cookieScheduledForMs != null && who.cookieScheduledForMs !== b.scheduledFor.getTime()) {
    return { kind: "error", error: "stale", why: "cookie-stale" };
  }
  const [charges, audits, policy] = await Promise.all([
    tx.onlineCharge.findMany({ where: { tenantId, ...effectiveBookingWhere(bookingId) }, select: CHARGE_SELECT, orderBy: { id: "asc" } }),
    tx.auditEvent.findMany({
      where: { tenantId, entityId: bookingId, action: PORTAL_RESCHEDULE_AUDIT },
      select: { payload: true, createdAt: true },
    }),
    loadEffectiveBookingPolicyInTx(tx, tenantId, b.practitionerId, { now }),
  ]);
  // C-AUS1: plazo efectivo del profesional del turno (null = sin plazo: sin autogestión, D-AUS-13).
  const cancelMinMinutes = policy?.cancelMinMinutes ?? null;
  const rescheduleAudits: PortalRescheduleAudit[] = audits.map((a) => {
    const p = a.payload && typeof a.payload === "object" && !Array.isArray(a.payload) ? (a.payload as Record<string, unknown>) : {};
    const from = p.fromScheduledFor;
    return { fromScheduledFor: typeof from === "string" ? from : null, createdAt: a.createdAt };
  });
  const rescheduledLate = rescheduledOutsideCancelWindow(rescheduleAudits, cancelMinMinutes);
  // La pérdida solo se cotiza cuando `decideCancelMode` va a llegar a la rama tardía (CONFIRMED suelto, sin «Llegó», antes
  // del horario y tarde): el resto de los casos no gasta las 2 lecturas.
  const late =
    b.status === "CONFIRMED" &&
    b.programId == null &&
    portalReceptionMark(b) == null &&
    now.getTime() < b.scheduledFor.getTime() &&
    portalCancelIsLate({ scheduledFor: b.scheduledFor, now, cancelMinMinutes, rescheduledOutsideCancelWindow: rescheduledLate })
      ? await latePenaltyInTx(tx, { tenantId, bookingId, now, rescheduledLate })
      : null;
  const decision = decideCancelMode({
    status: b.status as SelfServiceBookingStatus,
    scheduledFor: b.scheduledFor,
    now,
    attendingAt: portalReceptionMark(b),
    rescheduledOutsideCancelWindow: rescheduledLate,
    cancelMinMinutes,
    isPlanBooking: b.programId != null,
    latePenalty: late?.penalty ?? null,
    clinicContact: { whatsapp: tenant.whatsapp?.trim() || null, phone: tenant.phone?.trim() || null },
    patientCancelRequestedAt: b.patientCancelRequestedAt,
    patientReplyFor: b.patientReplyFor,
    money: {
      copagoStatus: b.paymentStatus as SelfServiceCopagoStatus,
      copagoPaymentMethod: b.copagoPaymentMethod,
      copagoCollectedById: b.copagoCollectedById,
      insurerPaidAt: b.insurerPaidAt,
      legacyPayment: b.payment ? { status: b.payment.status as SelfServiceCopagoStatus, amountCents: b.payment.amountCents } : null,
      charges: charges.map(toChargeInput),
      mpEnabled: mpConnectMode() !== "off",
    },
  });
  return { kind: "ok", b, charges, decision, feeQuote: decision.mode === "forfeit" ? (late?.feeQuote ?? null) : null };
}

function toChargeInput(c: LoadedCharge): SelfServiceChargeInput {
  const f = chargeFlagsOf(c.rawPayload, { mpPaymentId: c.mpPaymentId });
  return {
    id: c.id,
    // Efecto EFECTIVO (`COALESCE(imputedKind, kind)`): un pago libre imputado como seña cuenta como seña.
    kind: (c.imputedKind ?? c.kind) as SelfServiceChargeKind,
    status: c.status as SelfServiceChargeStatus,
    amountCents: c.amountCents,
    paidAmountCents: c.paidAmountCents,
    mpStatus: c.mpStatus,
    refundState: f.refundState,
    refundRequestedAt: f.refundRequestedAt,
    refundedCents: f.refundedCents,
    accountStatus: c.mpAccount.status as SelfServiceMpAccountStatus,
  };
}

/** Lo que la tx deja para después del commit. */
export type PortalCancelTxOutcome =
  | { kind: "error"; error: SelfServiceErrorKey; why: string }
  | { kind: "replay"; refund: PortalRefundView | null }
  | {
      kind: "cancelled";
      tenantId: string;
      bookingId: string;
      patientId: string;
      practitionerId: string;
      scheduledFor: Date;
      roomId: string | null;
      refundCents: number;
      refunds: { chargeId: string; account: MpAccountRef; mpPaymentId: string }[];
      cancelledChargeIds: string[];
      /** BC3 C-AUS4: canceló tarde con «Cancelar igual» (sin reintegro). null = a tiempo (C-PP-M2). */
      forfeit: { forfeitCents: number; feeCents: number; feeOwedCents: number } | null;
      /** Lo de después del commit del cargo automático (preferencia del link y mail, AUS-FEE). null = sin cargo. */
      feeAfter: FeeAfterCommit | null;
    };

/** Replay (C-PP-M2): el turno ya está cancelado por el portal → lo mismo que la primera vez, sin escribir. */
async function replayOf(tx: DbClient, tenantId: string, bookingId: string): Promise<PortalCancelTxOutcome | null> {
  const a = await tx.auditEvent.findFirst({
    where: { tenantId, entityId: bookingId, action: PORTAL_CANCEL_AUDIT },
    orderBy: { createdAt: "asc" },
    select: { payload: true },
  });
  if (!a) return null;
  const p = (a.payload && typeof a.payload === "object" ? a.payload : {}) as Record<string, unknown>;
  const cents = typeof p.refundCents === "number" && Number.isInteger(p.refundCents) ? p.refundCents : 0;
  const ids = Array.isArray(p.refundChargeIds) ? p.refundChargeIds.filter((x): x is string => typeof x === "string") : [];
  if (cents <= 0 || ids.length === 0) return { kind: "replay", refund: null };
  const rows = await tx.onlineCharge.findMany({
    where: { tenantId, id: { in: ids } },
    select: { status: true, rawPayload: true, amountCents: true, paidAmountCents: true },
  });
  // PP-ZF3 (ZA-5): un cobro sin reintegro del portal (`null`: el cron cerró el pedido como `superseded` porque la seña
  // ahora paga otro turno) no cuenta, igual que en el detalle del turno (`refundOf` de portal-bookings-internal). Antes
  // `[null]` daba «requested» y el replay le prometía al paciente una devolución que no va a llegar.
  const live = rows.flatMap((r) => {
    const st = portalRefundPatientStatus(r);
    return st ? [{ st, cents: r.paidAmountCents ?? r.amountCents }] : [];
  });
  const status = aggregateRefundStatus(live.map((r) => r.st));
  if (!status) return { kind: "replay", refund: null };
  // Con todos los cobros vivos, el monto es el de la primera vez (el audit); si alguno salió, la suma de los que quedan
  // (la misma cuenta que el detalle).
  const liveCents = live.length === ids.length ? cents : live.reduce((a, r) => a + r.cents, 0);
  return { kind: "replay", refund: { status, cents: liveCents } };
}

/**
 * Varios cobros → un estado para el paciente: alguno `pending` gana; todos `done` = done; si no, `requested`. Los `null`
 * (cobros sin reintegro del portal) no cuentan; sin ninguno, `null` = no hay reintegro que mostrar (ZA-5).
 */
function aggregateRefundStatus(states: ReadonlyArray<"done" | "requested" | "pending" | "refunded" | null>): PortalRefundView["status"] | null {
  const live = states.filter((s): s is "done" | "requested" | "pending" | "refunded" => s !== null);
  if (live.length === 0) return null;
  if (live.some((s) => s === "pending")) return "pending";
  if (live.every((s) => s === "done" || s === "refunded")) return "done";
  return "requested";
}

/**
 * C-PP-M2 · la tx, en el orden literal del contrato. La llama `cancelPortalBooking` dentro de `runWithRls(tenantId)`;
 * se exporta para quien necesite componerla en su propia tx (con el mismo `tenantId` de GUC). Los errores ANTES de la
 * primera escritura vuelven como `{ kind: "error" }` (nada escrito); DESPUÉS, tira `PortalCancelAbort` para revertir
 * (la action no lo ve: `cancelPortalBooking` lo traduce). `idempotencyKey` y el principal ya validados.
 */
export async function cancelPortalBookingInTx(
  tx: DbClient,
  o: {
    tenantId: string;
    bookingId: string;
    who: Who;
    expectedScheduledFor: Date;
    expected: PortalCancelExpected;
    idempotencyKey: string;
    now: Date;
  }
): Promise<PortalCancelTxOutcome> {
  const { tenantId, bookingId, who, now } = o;
  // 1. `Booking FOR UPDATE` (+ autorización) y 2. re-evaluar `decideCancelMode` con el turno bloqueado.
  const l = await loadAndDecide(tx, { tenantId, bookingId, who, now, lock: true });
  if (l.kind === "error") return l;
  const { b, charges, decision: d, feeQuote } = l;
  if (b.status === "CANCELLED") {
    return (await replayOf(tx, tenantId, bookingId)) ?? { kind: "error", error: "notAllowed", why: "cancelled-by-clinic" };
  }
  if (b.scheduledFor.getTime() !== o.expectedScheduledFor.getTime()) return { kind: "error", error: "stale", why: "moved" };
  const ex = o.expected;
  // BC3 C-AUS4: tarde. La hoja que vio era la de a tiempo → dice por qué ya no (plazo vencido o A1); `whatsapp` no tiene
  // botón (nada que confirmar); `forfeit` exige la MISMA pérdida (R5).
  if (d.mode === "whatsapp" || d.mode === "forfeit") {
    if (ex.mode !== "forfeit") {
      return { kind: "error", error: d.rescheduledLate ? "rescheduledLate" : "windowClosed", why: `late-${d.mode}` };
    }
    if (d.mode === "whatsapp") return { kind: "error", error: "stale", why: "late-whatsapp" };
    if (!samePatientPenalty(ex, { mode: "forfeit", forfeitCents: d.forfeitCents, feeCents: d.feeCents, feeOwedCents: d.feeOwedCents })) {
      return { kind: "error", error: "stale", why: "penalty-changed" };
    }
    return forfeitInTx(tx, { tenantId, bookingId, who, b, d, feeQuote, expectedScheduledFor: o.expectedScheduledFor, idempotencyKey: o.idempotencyKey, now });
  }
  if (d.mode === "notify" && d.reason === "rescheduled-late") return { kind: "error", error: "rescheduledLate", why: d.reason };
  if (d.mode === "notify" && d.reason === "out-of-window") return { kind: "error", error: "windowClosed", why: d.reason };
  if (d.mode !== "refund" && d.mode !== "cancel") return { kind: "error", error: d.mode == null ? "notAllowed" : "stale", why: d.reason };
  // R5: lo que vio el paciente es lo que se hace. Otra variante u otro monto (entró un pago, el staff reintegró) → stale.
  const refundCents = d.mode === "refund" ? d.refundCents : 0;
  if (ex.mode === "forfeit" || d.mode !== ex.mode || refundCents !== ex.refundCents) {
    return { kind: "error", error: "stale", why: "decision-changed" };
  }

  // 3. Reintegro TOTAL de cada cobro PAID efectivo (D-PP-6; decisión 37: lo imputado A este turno también).
  const refunds: { chargeId: string; account: MpAccountRef; mpPaymentId: string }[] = [];
  for (const c of charges) {
    if (c.status !== "PAID") continue;
    let r: Awaited<ReturnType<typeof beginChargeRefundInTx>>;
    try {
      r = await beginChargeRefundInTx(tx, { tenantId, chargeId: c.id, actorUserId: who.userId, now, via: "portal" });
    } catch (err) {
      // Imputado en el medio: con el turno bloqueado no debería pasar; si pasa, se revierte y el paciente reintenta.
      if (err instanceof ChargeRefundRelockError) throw new PortalCancelAbort("stale", "relock");
      throw err;
    }
    // `decideCancelMode` ya miró `refundBlocker` con la misma lectura; un bloqueo acá es una carrera perdida.
    if (r.kind !== "ok") throw new PortalCancelAbort("stale", `refund-${r.reason}`);
    refunds.push({ chargeId: c.id, account: r.account, mpPaymentId: r.mpPaymentId });
  }

  // 4. CANCELLED con el horario esperado (count 1). `updateMany` mueve `updatedAt`: el drawer abierto del staff queda viejo.
  const upd = await tx.booking.updateMany({
    where: {
      id: bookingId,
      tenantId,
      patientId: who.patientId,
      status: { in: ["PENDING", "CONFIRMED"] },
      scheduledFor: o.expectedScheduledFor,
    },
    // BC3: el rastro va en el MISMO UPDATE que el estado (la hora la pone la base): PATIENT_PORTAL / PATIENT_LINK.
    data: { status: "CANCELLED", ...closeTrailPatch({ from: "CONFIRMED", to: "CANCELLED", path: patientClosePath(who.via), byUserId: who.userId }) },
  });
  if (upd.count !== 1) throw new PortalCancelAbort("stale", "update-count");

  // 5. Links vivos del turno (staff, portal y el «Pagar ahora» del turnero): un turno cancelado no se paga.
  const { cancelledChargeIds } = await cancelLiveLinksForBookingInTx(tx, {
    tenantId,
    bookingId,
    reason: "booking_cancelled",
    byUserId: who.userId,
    includeTurnero: true,
  });

  // 6. Audit (también la marca del replay). Sin PHI: ids, montos y el horario.
  await auditInTx(tx, {
    tenantId,
    actorId: who.userId ?? undefined,
    action: PORTAL_CANCEL_AUDIT,
    entity: "Booking",
    entityId: bookingId,
    payload: {
      via: who.via,
      idempotencyKey: o.idempotencyKey,
      scheduledFor: b.scheduledFor.toISOString(),
      refundCents,
      refundChargeIds: refunds.map((r) => r.chargeId),
      cancelledChargeIds,
    },
  });

  return {
    kind: "cancelled",
    tenantId,
    bookingId,
    patientId: who.patientId,
    practitionerId: b.practitionerId,
    scheduledFor: b.scheduledFor,
    roomId: b.roomId,
    refundCents,
    refunds,
    cancelledChargeIds,
    forfeit: null,
    feeAfter: null,
  };
}

/**
 * BC3 C-AUS4 · «Cancelar igual» (tarde con pagado de antemano o multa), con el turno ya `FOR UPDATE` y la pérdida ya
 * comparada con `expected`. Orden de locks C-AUS6 (`Booking` → `BookingFee` → `OnlineCharge`):
 *  1. CANCELLED con el rastro PATIENT_PORTAL / PATIENT_LINK en el mismo UPDATE (sin reintegro: lo pagado queda);
 *  2. el cargo se crea solo (`createFeeInTx` de AUS-FEE: `LATE_CANCEL`, origen PATIENT_*, la mayor entre seña y multa,
 *     link FREE de 7 días si corresponde, audit `booking_fee.generate`), con la cotización de la decisión: `createdByUserId`
 *     = el usuario del paciente o `PORTAL_GUEST_CREATOR` (E12); la clave sale del UUID de la hoja (replay = el mismo);
 *  3. los links vivos DEL TURNO se anulan (el link del cargo no tiene turno: no lo toca);
 *  4. el audit de la cancelación (marca del replay), sin PHI.
 * Un error del cargo revierte todo (el paciente reintenta): nunca un turno cancelado tarde sin su cargo.
 */
async function forfeitInTx(
  tx: DbClient,
  o: {
    tenantId: string;
    bookingId: string;
    who: Who;
    b: LoadedBooking;
    d: Extract<CancelDecision, { mode: "forfeit" }>;
    feeQuote: FeeQuote | null;
    expectedScheduledFor: Date;
    idempotencyKey: string;
    now: Date;
  }
): Promise<PortalCancelTxOutcome> {
  const { tenantId, bookingId, who, b, d } = o;
  const upd = await tx.booking.updateMany({
    where: { id: bookingId, tenantId, patientId: who.patientId, status: "CONFIRMED", scheduledFor: o.expectedScheduledFor },
    data: { status: "CANCELLED", ...closeTrailPatch({ from: "CONFIRMED", to: "CANCELLED", path: patientClosePath(who.via), byUserId: who.userId }) },
  });
  if (upd.count !== 1) throw new PortalCancelAbort("stale", "update-count");

  let feeId: string | null = null;
  let feeAfter: FeeAfterCommit | null = null;
  if (o.feeQuote) {
    try {
      const r = await createFeeInTx(tx, {
        tenantId,
        bookingId,
        quote: o.feeQuote,
        origin: who.via === "patient" ? "PATIENT_PORTAL" : "PATIENT_LINK",
        createdByUserId: who.userId ?? PORTAL_GUEST_CREATOR,
        actorUserId: who.userId,
        idempotencyNonce: o.idempotencyKey,
        now: o.now,
        // Ya leídos con el turno bloqueado (−1 sentencia).
        booking: { patientId: who.patientId, practitionerId: b.practitionerId, scheduledFor: b.scheduledFor },
      });
      feeId = r.fee.id;
      feeAfter = r.after;
    } catch (err) {
      // Un error de la base del cargo (otro vivo, regla cambiada) revierte la cancelación: el paciente reintenta y ve la
      // pérdida de ahora (nunca un turno cancelado tarde sin su cargo). Sin PHI en el log: solo el código.
      const f = bookingFeeWriteErrorOf(err);
      if (f) throw new PortalCancelAbort("stale", `fee-${f.code}`);
      throw err;
    }
  }

  const { cancelledChargeIds } = await cancelLiveLinksForBookingInTx(tx, {
    tenantId,
    bookingId,
    reason: "booking_cancelled",
    byUserId: who.userId,
    includeTurnero: true,
  });

  await auditInTx(tx, {
    tenantId,
    actorId: who.userId ?? undefined,
    action: PORTAL_CANCEL_AUDIT,
    entity: "Booking",
    entityId: bookingId,
    payload: {
      via: who.via,
      idempotencyKey: o.idempotencyKey,
      scheduledFor: b.scheduledFor.toISOString(),
      refundCents: 0,
      refundChargeIds: [],
      cancelledChargeIds,
      late: true,
      forfeitCents: d.forfeitCents,
      feeCents: d.feeCents,
      feeOwedCents: d.feeOwedCents,
      feeId,
    },
  });

  return {
    kind: "cancelled",
    tenantId,
    bookingId,
    patientId: who.patientId,
    practitionerId: b.practitionerId,
    scheduledFor: b.scheduledFor,
    roomId: b.roomId,
    refundCents: 0,
    refunds: [],
    cancelledChargeIds,
    forfeit: { forfeitCents: d.forfeitCents, feeCents: d.feeCents, feeOwedCents: d.feeOwedCents },
    feeAfter,
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * C-PP-M2 completo: valida, tx (`cancelPortalBookingInTx` en `runWithRls`) y después del commit vence las
 * preferencias, reintegra (8 s), avisa a la agenda / push / WhatsApp (`afterBookingsCommitted`), suena la campana y
 * manda el mail al paciente con el monto exacto (R5). Es lo que llama la action de MGA. Nunca tira.
 */
export async function cancelPortalBooking(input: PortalCancelInput, now: Date = new Date()): Promise<PortalCancelResult> {
  const parsed = InputSchema.safeParse(input);
  const expected = parseExpected(input.expected);
  if (!parsed.success || !expected || !UUID_RE.test(input.idempotencyKey ?? "")) return { ok: false, error: "generic" };
  const { bookingId, expectedScheduledFor } = parsed.data;
  const who = await resolvePrincipal(bookingId, input.principal, now);
  if ("error" in who) return { ok: false, error: who.error };
  const tenantId = who.tenantId;

  let out: PortalCancelTxOutcome;
  try {
    out = await runWithRls(
      tenantId,
      (tx) =>
        cancelPortalBookingInTx(tx, {
          tenantId,
          bookingId,
          who,
          expectedScheduledFor,
          expected,
          idempotencyKey: input.idempotencyKey,
          now,
        }),
      // Varios cobros = varias marcas + audits: más que los 5 s de default no hace falta, pero un webhook de MP con el
      // turno tomado puede hacerla esperar.
      { timeout: 15_000, maxWait: 5_000 }
    );
  } catch (err) {
    if (err instanceof PortalCancelAbort) {
      logger.info("portal.cancel.aborted", { tenantId, bookingId, reason: err.why });
      return { ok: false, error: err.key };
    }
    logger.error("portal.cancel.failed", { tenantId, bookingId, error: err instanceof Error ? err.name : "unknown" });
    return { ok: false, error: "generic" };
  }
  if (out.kind === "error") {
    logger.info("portal.cancel.rejected", { tenantId, bookingId, reason: out.why });
    return { ok: false, error: out.error };
  }
  if (out.kind === "replay") return { ok: true, replay: true, refund: out.refund };

  const refund = await afterPortalCancelCommitted(out);
  logger.info("portal.cancel", { tenantId, bookingId, refunds: out.refunds.length, refund: refund?.status ?? "none" });
  return { ok: true, replay: false, refund };
}

/** Lo de después del commit de la cancelación. Cada paso en su try: el turno ya quedó cancelado. */
async function afterPortalCancelCommitted(o: Extract<PortalCancelTxOutcome, { kind: "cancelled" }>): Promise<PortalRefundView | null> {
  const mode = mpConnectMode();
  if (o.cancelledChargeIds.length > 0 && mode !== "off") {
    try {
      await expirePreferencesBestEffort(o.tenantId, o.cancelledChargeIds);
    } catch (err) {
      logger.warn("portal.cancel.expire_failed", { tenantId: o.tenantId, error: err instanceof Error ? err.name : "unknown" });
    }
  }

  // BC3 C-AUS4: el cargo automático (preferencia del link y mail al paciente), después del commit y sin el turno tomado.
  if (o.feeAfter) {
    try {
      await afterFeeCommitted(o.feeAfter);
    } catch (err) {
      logger.warn("portal.cancel.fee_after_failed", { tenantId: o.tenantId, error: err instanceof Error ? err.name : "unknown" });
    }
  }

  let refund: PortalRefundView | null = null;
  if (o.refunds.length > 0) {
    const states = await refundPortalChargesAfterCommit({ tenantId: o.tenantId, charges: o.refunds, budgetMs: PORTAL_REFUND_BUDGET_MS });
    // Los estados de `refundPortalChargesAfterCommit` nunca son null: con cobros, siempre hay estado.
    refund = { status: aggregateRefundStatus(o.refunds.map((r) => states.get(r.chargeId) ?? "requested")) ?? "requested", cents: o.refundCents };
  }

  try {
    // `by.userId: null` = el paciente (CF4): el profesional del turno recibe el push «cancelado» y WhatsApp avisa.
    await afterBookingsCommitted(
      o.tenantId,
      [{ bookingId: o.bookingId, practitionerId: o.practitionerId, scheduledFor: o.scheduledFor, roomId: o.roomId, notify: "cancelled" }],
      { by: { userId: null, practitionerId: null } }
    );
  } catch (err) {
    logger.warn("portal.cancel.publish_failed", { tenantId: o.tenantId, error: err instanceof Error ? err.name : "unknown" });
  }

  const ctx = await loadMailContext(o.tenantId, o.bookingId);
  if (ctx) {
    const when = bookingWhenAR(o.scheduledFor);
    const money = refund
      ? refund.status === "pending"
        ? ` No pudimos devolverle ${formatARS(refund.cents)} por Mercado Pago: reintegralo desde Cobros.`
        : ` Se le devuelven ${formatARS(refund.cents)} por Mercado Pago.`
      : o.forfeit
        ? lateCancelBellLine(o.forfeit)
        : "";
    try {
      await notifyTenantOwners({
        tenantId: o.tenantId,
        kind: NotificationKind.BOOKING_CANCELLED,
        title: `Turno cancelado · ${ctx.patientName}`,
        body: `Lo canceló desde el portal: ${when.dayLabel} a las ${when.time}. El horario quedó libre.${money}`,
        link: `/agenda?date=${when.dayKey}`,
        alsoPractitionerId: o.practitionerId,
        alsoAgendaOperators: true,
      });
    } catch (err) {
      logger.warn("portal.cancel.notify_failed", { tenantId: o.tenantId, error: err instanceof Error ? err.name : "unknown" });
    }
    await sendPatientMail(ctx, {
      type: "cancelled",
      by: "patient",
      // El mail solo conoce «pedido» y «lo hace el consultorio»: uno ya hecho es «pedido» (MP tarda en acreditarlo).
      refund: refund ? { status: refund.status === "pending" ? "pending" : "requested", cents: refund.cents } : null,
      // BC3 C-AUS4 (handoff AUS-P): la pérdida confirmada en «Cancelar igual» (las líneas las arma el builder, copy único).
      penalty: o.forfeit && (o.forfeit.forfeitCents > 0 || o.forfeit.feeOwedCents > 0)
        ? { forfeitCents: o.forfeit.forfeitCents, feeOwedCents: o.forfeit.feeOwedCents }
        : null,
      bookAgainUrl: ctx.bookAgainUrl,
    });
  }
  return refund;
}

/**
 * BC3 C-AUS4: la línea de plata de la campana cuando canceló tarde («Cancelar igual»): qué quedó retenido y qué cargo
 * nació. Solo montos (el nombre del paciente ya va en el título, como cualquier cancelación del portal).
 */
function lateCancelBellLine(f: { forfeitCents: number; feeCents: number; feeOwedCents: number }): string {
  const parts: string[] = [];
  if (f.forfeitCents > 0) parts.push(`lo pagado (${formatARS(f.forfeitCents)}) queda retenido`);
  if (f.feeCents > 0) {
    parts.push(
      f.feeOwedCents > 0
        ? `se generó un cargo por cancelación tardía de ${formatARS(f.feeCents)} (debe ${formatARS(f.feeOwedCents)})`
        : `se generó un cargo por cancelación tardía de ${formatARS(f.feeCents)}, cubierto por lo pagado`
    );
  }
  return parts.length > 0 ? ` Fuera de plazo: ${parts.join(" y ")}.` : " Fuera de plazo.";
}

type MailContext = { dto: PatientBookingMailDto; patientName: string; bookAgainUrl: string | null };

/**
 * Lo que necesitan la campana y el mail (una lectura, canal service, `tenantId` a mano). El DTO del mail es la
 * allow-list de C-PP6: nombre del consultorio, marca, contacto público, profesional (nombre PÚBLICO), fecha y sede;
 * nunca servicio ni nada clínico. Logo: la misma regla que `PublicClinic.logoUrl` (ruta `/<slug>/logo` con slug de sede
 * válido y no reservado; si no, la inicial).
 */
async function loadMailContext(tenantId: string, bookingId: string): Promise<MailContext | null> {
  try {
    const b = await prismaService.booking.findFirst({
      where: { id: bookingId, tenantId },
      select: {
        scheduledFor: true,
        durationMin: true,
        patient: { select: { firstName: true, lastName: true, email: true, user: { select: { email: true } } } },
        // HF-TRN: el snapshot del turnero (ficha existente sin email → al email tipeado, `patientMailRecipient`).
        guestEmail: true,
        guestName: true,
        practitioner: { select: { user: { select: { fullName: true } } } },
        location: { select: { name: true, address: true } },
        tenant: {
          select: { name: true, slug: true, palette: true, logoStorageKey: true, logoUpdatedAt: true, whatsapp: true, phone: true, publicEmail: true },
        },
      },
    });
    if (!b || !b.patient) return null;
    const recipient = patientMailRecipient({
      accountEmail: b.patient.user?.email,
      patientEmail: b.patient.email,
      patientFirstName: b.patient.firstName,
      guestEmail: b.guestEmail,
      guestName: b.guestName,
    });
    const appUrl = env.NEXT_PUBLIC_APP_URL;
    const t = b.tenant;
    const logoPath =
      isSiteSlugShape(t.slug) && !RESERVED_SLUGS.has(t.slug) ? siteLogoUrl(t.slug, t.logoStorageKey, t.logoUpdatedAt) : null;
    const abs = (path: string | null) => {
      if (!path) return null;
      try {
        return new URL(path, appUrl).href;
      } catch {
        return null;
      }
    };
    return {
      patientName: `${b.patient.firstName} ${b.patient.lastName}`.trim() || "Un paciente",
      bookAgainUrl: abs(clinicBookingWizard(t.slug)),
      dto: {
        tenantId,
        bookingId,
        // La cuenta del portal primero (es el buzón con el que entra); si no, el de la ficha (invitado del turnero). HF-TRN
        // (decisión de Martin del 29-nov): ficha existente SIN email → el email tipeado en el turnero (`guestEmail`), sin
        // escribirlo en la ficha (H4) y saludando con el nombre tipeado. La campana (`patientName`) sigue con la ficha.
        to: recipient.to,
        patientFirstName: recipient.firstName,
        clinic: {
          name: t.name,
          logoUrl: abs(logoPath),
          palette: t.palette,
          whatsappE164: toWhatsAppE164(t.whatsapp),
          phone: t.phone?.trim() || null,
          replyTo: t.publicEmail,
        },
        practitionerName: publicPractitionerName(b.practitioner.user.fullName),
        scheduledFor: b.scheduledFor,
        durationMin: b.durationMin,
        location: b.location ? { name: b.location.name, address: b.location.address } : null,
      },
    };
  } catch (err) {
    logger.warn("portal.cancel.mail_context_failed", { tenantId, error: err instanceof Error ? err.name : "unknown" });
    return null;
  }
}

/** Mail al paciente (K-MAIL). Nunca tira; sin email válido `buildPatientBookingMail` da null y no se manda. */
async function sendPatientMail(ctx: MailContext, event: PatientBookingMailEvent): Promise<void> {
  try {
    const mail = buildPatientBookingMail(ctx.dto, event, { appUrl: env.NEXT_PUBLIC_APP_URL });
    if (!mail) return;
    await sendEmail(mail);
  } catch (err) {
    logger.warn("portal.cancel.mail_failed", { tenantId: ctx.dto.tenantId, bookingId: ctx.dto.bookingId, error: err instanceof Error ? err.name : "unknown" });
  }
}

// ── C-PP-M4 · «Avisar que no puedo ir» ─────────────────────────────────────────────────────────────────────────────

/**
 * C-PP-M4: lo que `decideCancelMode` da como `notify`. Desde BC3 (C-AUS4, E14) es SOLO el turno de plan: el suelto tarde es
 * `whatsapp` (sin botón) o `forfeit` («Cancelar igual»), y acá da `stale`.
 * Escribe `patientCancelRequestedAt` + `patientReplyFor` como la respuesta de WhatsApp (`lib/whatsapp/reply-internal.ts`
 * `buttonInTx`): SIN mover `updatedAt` (WA-D22: el drawer abierto del staff no queda viejo por un aviso) y con
 * `patientReplyFor = scheduledFor` (el chip vale solo para ESTE horario). Suena la campana. No cancela ni reintegra.
 * Avisar dos veces el mismo horario = replay (ni otra campana ni otra fila).
 */
export async function notifyPortalCannotAttend(input: PortalNotifyInput, now: Date = new Date()): Promise<PortalNotifyResult> {
  const parsed = InputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "generic" };
  const { bookingId, expectedScheduledFor } = parsed.data;
  const who = await resolvePrincipal(bookingId, input.principal, now);
  if ("error" in who) return { ok: false, error: who.error };
  const tenantId = who.tenantId;

  type Out =
    | { kind: "error"; error: SelfServiceErrorKey; why: string }
    | { kind: "replay"; at: string }
    | { kind: "done"; at: string; practitionerId: string; scheduledFor: Date; roomId: string | null };
  let out: Out;
  try {
    out = await runWithRls(tenantId, async (tx): Promise<Out> => {
      const l = await loadAndDecide(tx, { tenantId, bookingId, who, now, lock: true });
      if (l.kind === "error") return l;
      const { b, decision: d } = l;
      if (d.mode == null) return { kind: "error", error: "notAllowed", why: d.reason };
      if (b.scheduledFor.getTime() !== expectedScheduledFor.getTime()) return { kind: "error", error: "stale", why: "moved" };
      if (d.mode !== "notify") return { kind: "error", error: "stale", why: `mode-${d.mode}` };
      if (d.alreadyNotified && d.notifiedAtIso) return { kind: "replay", at: d.notifiedAtIso };
      const nowIso = now.toISOString();
      // `timestamp` sin zona: la fecha va en UTC explícito (un parámetro `timestamptz` se convertiría con el TimeZone de
      // la sesión), como `cancelLiveLinksForBookingInTx`.
      const n = await tx.$executeRaw`
        UPDATE "Booking" SET "patientCancelRequestedAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC'), "patientReplyFor" = "scheduledFor"
         WHERE "id" = ${bookingId} AND "tenantId" = ${tenantId} AND "patientId" = ${who.patientId}
           AND "scheduledFor" = ${expectedScheduledFor} AND "status" IN ('CONFIRMED', 'PENDING')`;
      if (n !== 1) return { kind: "error", error: "stale", why: "update-count" };
      await auditInTx(tx, {
        tenantId,
        actorId: who.userId ?? undefined,
        action: PORTAL_CANNOT_ATTEND_AUDIT,
        entity: "Booking",
        entityId: bookingId,
        payload: { via: who.via, reason: d.reason, scheduledFor: b.scheduledFor.toISOString() },
      });
      return { kind: "done", at: nowIso, practitionerId: b.practitionerId, scheduledFor: b.scheduledFor, roomId: b.roomId };
    });
  } catch (err) {
    logger.error("portal.notify.failed", { tenantId, bookingId, error: err instanceof Error ? err.name : "unknown" });
    return { ok: false, error: "generic" };
  }
  if (out.kind === "error") {
    logger.info("portal.notify.rejected", { tenantId, bookingId, reason: out.why });
    return { ok: false, error: out.error };
  }
  if (out.kind === "replay") return { ok: true, replay: true, notifiedAtIso: out.at };

  try {
    // `reception` y no `booking` (como la respuesta de WhatsApp): la agenda y la sala ven el chip en vivo, pero no es un
    // cambio del turno (sin push «cancelado», sin aviso de WhatsApp al paciente).
    await afterBookingsCommitted(tenantId, [
      { bookingId, practitionerId: out.practitionerId, scheduledFor: out.scheduledFor, roomId: out.roomId, kind: "reception" },
    ]);
  } catch (err) {
    logger.warn("portal.notify.publish_failed", { tenantId, error: err instanceof Error ? err.name : "unknown" });
  }
  try {
    const p = await prismaService.patient.findFirst({ where: { id: who.patientId, tenantId }, select: { firstName: true, lastName: true } });
    const name = p ? `${p.firstName} ${p.lastName}`.trim() : "";
    const when = bookingWhenAR(out.scheduledFor);
    await notifyTenantOwners({
      tenantId,
      kind: NotificationKind.BOOKING_PATIENT_REPLY,
      title: `${name || "Un paciente"} avisó que no puede ir`,
      body: `Avisó desde el portal que no puede ir al turno del ${when.dayLabel} a las ${when.time}. El turno sigue agendado: cancelalo o reprogramalo desde la agenda.`,
      link: `/agenda?date=${when.dayKey}`,
      alsoPractitionerId: out.practitionerId,
      alsoAgendaOperators: true,
    });
  } catch (err) {
    logger.warn("portal.notify.bell_failed", { tenantId, error: err instanceof Error ? err.name : "unknown" });
  }
  return { ok: true, replay: false, notifiedAtIso: out.at };
}

/**
 * Para la VISTA (MGA arma el DTO del detalle con esto): la misma decisión que la tx, con las mismas lecturas y sin
 * `FOR UPDATE` ni escrituras. Así la hoja muestra exactamente lo que la tx va a volver a calcular (R4/R5) y el armado
 * de `CancelModeInput` vive en un solo lugar. `null` = no autorizado / no encontrado / consultorio cerrado.
 */
export async function readPortalCancelDecision(
  tx: DbClient,
  o: { tenantId: string; bookingId: string; who: PortalCancelWho; now?: Date }
): Promise<CancelDecision | null> {
  const l = await loadAndDecide(tx, { ...o, now: o.now ?? new Date(), lock: false });
  return l.kind === "ok" ? l.decision : null;
}

/** El principal ya resuelto (de `resolvePortalPrincipal`), para `cancelPortalBookingInTx` / `readPortalCancelDecision`. */
export type PortalCancelWho = Who;
export { resolvePrincipal as resolvePortalPrincipal };
