"use server";

/**
 * [PP-MGA] Actions del portal sobre UN turno del paciente: cancelar, «Avisar que no puedo ir», «Cambiar día y horario»
 * (más la lista de horarios) e iniciar el pago. Sirven a las dos caras de C-PP4/C-PP5:
 *  - el paciente con sesión en `/portal/c/<slug>/turnos/…` → `scope: { kind: "patient", slug }`;
 *  - el invitado en `/booking/<id>/gestionar` → `scope: { kind: "guest" }`: la cookie `ks_bm` viaja sola porque la action
 *    se postea a la ruta de la página (su `Path` es `/booking/<id>`).
 *
 * Contrato de identidad (PP-W2-FIX, literal): el principal se arma con `requirePortalPatient(slug)` o con la cookie de
 * gestión, **nunca con el input del cliente**: ni `tenantId`, ni `patientId`, ni `userId`, ni un `ref` que venga del form
 * o del body, y `now` no se pasa (reloj del server). Por eso cada schema es `strict()`: un cuerpo con una clave de más
 * (un `now` para correr el plazo, un `tenantId` para cambiar de consultorio) se rechaza entero, sin tocar la base. Después
 * cada núcleo (CXL, RSC, PAY) vuelve a atar todo a la fila (`where { id, tenantId, patientId }`) bajo su lock.
 *
 * Devuelven `PortalManageResult` (forma de `ActionResult` + `code`) y no tiran: la UI (W4, `useLightSave`) muestra
 * `error` y decide por `code` (`stale` → recargar el detalle). Sin PHI en los logs: ids, slug y `reason` (C-PP6).
 */
import { z } from "zod";
import { cookies, headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { logger } from "@/lib/logger";
import { rateLimit, rateLimitedMessage } from "@/lib/rate-limit";
import { clientIp } from "@/lib/client-ip";
import { isDayKey } from "@/lib/availability";
import { isSiteSlugShape } from "@/lib/clinic-site-logic";
import { BOOKING_MANAGE_COOKIE, bookingManageCookieOptions } from "@/lib/booking-manage-token";
import { bookingManage, clinicBooking, clinicBookings } from "@/lib/portal-paths";
import { requirePortalPatient, loadPortalClinicContext, type PortalPatientRef } from "@/lib/portal-identity-internal";
import { cancelPortalBooking, notifyPortalCannotAttend, type PortalSelfServicePrincipal } from "@/lib/portal-booking-cancel-internal";
import {
  listRescheduleSlotWindow,
  listRescheduleSlots,
  reschedulePortalBooking,
  type PortalRescheduleWho,
  type RescheduleSlotsUnavailable,
} from "@/lib/portal-booking-reschedule-internal";
import { portalPayFailureCopy, startPortalBookingPayment, type PortalPayer } from "@/lib/portal-payments-internal";
import { SELF_SERVICE_COPY, type SelfServiceErrorKey } from "@/lib/portal-self-service-copy";
import {
  resolveGuest,
  type PortalCancelActionData,
  type PortalManageErrorCode,
  type PortalManageResult,
  type PortalNotifyActionData,
  type PortalPayActionData,
  type PortalRescheduleActionData,
  type PortalRescheduleSlotsView,
} from "@/lib/portal-bookings-internal";

/** C-PP-M3 / RSC: la lista de horarios usa el bucket del turnero (es la misma lectura de densidad de agenda). */
const SLOTS_RATE = { limit: 60, windowMs: 60_000 } as const;

const BookingId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
/** Un instante ISO (lo que el DTO mandó como `scheduledForIso` / `PublicSlot.iso`); el núcleo lo vuelve a comparar. */
const Instant = z
  .string()
  .max(40)
  .refine((s) => !Number.isNaN(new Date(s).getTime()));
const Scope = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("patient"), slug: z.string().max(80).refine(isSiteSlugShape) }).strict(),
  z.object({ kind: z.literal("guest") }).strict(),
]);

const CancelSchema = z
  .object({
    scope: Scope,
    bookingId: BookingId,
    expectedScheduledFor: Instant,
    // BC3 C-AUS4: la hoja de a tiempo (`refund`/`cancel`) o la de «Cancelar igual» (`forfeit`, la pérdida del server).
    expected: z.union([
      z.object({ mode: z.enum(["refund", "cancel"]), refundCents: z.number().int().min(0).max(1_000_000_000) }).strict(),
      z
        .object({
          mode: z.literal("forfeit"),
          forfeitCents: z.number().int().min(0).max(1_000_000_000),
          feeCents: z.number().int().min(0).max(1_000_000_000),
          feeOwedCents: z.number().int().min(0).max(1_000_000_000),
        })
        .strict(),
    ]),
    sheetUuid: z.string().uuid(),
  })
  .strict();
const NotifySchema = z.object({ scope: Scope, bookingId: BookingId, expectedScheduledFor: Instant }).strict();
const RescheduleSchema = z
  .object({ scope: Scope, bookingId: BookingId, expectedScheduledFor: Instant, toScheduledFor: Instant })
  .strict();
const SlotsSchema = z
  .object({
    scope: Scope,
    bookingId: BookingId,
    from: z.string().refine(isDayKey).nullish(),
    day: z.string().refine(isDayKey).nullish(),
  })
  .strict();
const PaySchema = z
  .object({ scope: Scope, bookingId: BookingId, purpose: z.enum(["DEPOSIT", "REST"]), sheetUuid: z.string().uuid() })
  .strict();

type Scope = z.infer<typeof Scope>;

function fail<T>(code: PortalManageErrorCode, error?: string): PortalManageResult<T> {
  const copy = error ?? (code in SELF_SERVICE_COPY.errors ? SELF_SERVICE_COPY.errors[code as SelfServiceErrorKey] : SELF_SERVICE_COPY.errors.generic);
  return { ok: false, error: copy, code };
}

/** El input del cliente no pasa el schema (forma, clave de más, id raro): nada se lee ni se escribe. */
function invalid<T>(): PortalManageResult<T> {
  return fail("invalid", SELF_SERVICE_COPY.errors.generic);
}

function callerIp(): string {
  try {
    return clientIp(headers());
  } catch {
    return "unknown";
  }
}

/** La sesión del portal en ESE consultorio (C-PP1). `null` = sin sesión, staff/superadmin/deshabilitada o sin ficha. */
async function patientRef(scope: Scope): Promise<PortalPatientRef | null> {
  return scope.kind === "patient" ? requirePortalPatient(scope.slug) : null;
}

/** Lo que se invalida después de escribir: la lista y el detalle del portal, o la página de gestión del invitado. */
function revalidateBooking(scope: Scope, bookingId: string): void {
  try {
    if (scope.kind === "patient") {
      revalidatePath(clinicBookings(scope.slug));
      revalidatePath(clinicBooking(scope.slug, bookingId));
    } else {
      revalidatePath(bookingManage(bookingId));
    }
  } catch {
    // Fuera de un request de Next (scripts): no hay cache que invalidar.
  }
}

// ── Cancelar / Avisar (CXL) ────────────────────────────────────────────────────────────────────────────────────────

/**
 * «Cancelar turno» (C-PP-M2) y «Cancelar igual» (BC3 C-AUS4: tarde con seña o multa; cancela sin reintegro y el cargo se
 * crea solo). `expected` = lo que pintó la hoja (`readPortalCancelDecision` en el DTO): si la tx decide otra cosa, `stale`
 * (o `windowClosed` / `rescheduledLate` si la hoja era la de a tiempo) y nada se escribe. Tarda hasta ~8 s con reintegro
 * (la hoja muestra «Cancelando…», B7).
 */
export async function cancelPortalBookingAction(raw: unknown): Promise<PortalManageResult<PortalCancelActionData>> {
  const parsed = CancelSchema.safeParse(raw);
  if (!parsed.success) return invalid();
  const { scope, bookingId, expectedScheduledFor, expected, sheetUuid } = parsed.data;
  let principal: PortalSelfServicePrincipal;
  if (scope.kind === "patient") {
    const ref = await patientRef(scope);
    if (!ref) return fail("notAllowed");
    principal = { kind: "ref", ref };
  } else {
    // CXL lee `ks_bm` de `cookies()` y la verifica con `expectedBookingId`; el horario firmado se compara en la tx.
    principal = { kind: "guest" };
  }
  const r = await cancelPortalBooking({ principal, bookingId, expectedScheduledFor, expected, idempotencyKey: sheetUuid });
  if (!r.ok) return fail(r.error);
  revalidateBooking(scope, bookingId);
  return { ok: true, data: { replay: r.replay, refund: r.refund } };
}

/** «Avisar que no puedo ir» (C-PP-M4): no cancela ni reintegra; suena la campana del consultorio. */
export async function notifyPortalCannotAttendAction(raw: unknown): Promise<PortalManageResult<PortalNotifyActionData>> {
  const parsed = NotifySchema.safeParse(raw);
  if (!parsed.success) return invalid();
  const { scope, bookingId, expectedScheduledFor } = parsed.data;
  let principal: PortalSelfServicePrincipal;
  if (scope.kind === "patient") {
    const ref = await patientRef(scope);
    if (!ref) return fail("notAllowed");
    principal = { kind: "ref", ref };
  } else {
    principal = { kind: "guest" };
  }
  const r = await notifyPortalCannotAttend({ principal, bookingId, expectedScheduledFor });
  if (!r.ok) return fail(r.error);
  revalidateBooking(scope, bookingId);
  return { ok: true, data: { replay: r.replay, notifiedAtIso: r.notifiedAtIso } };
}

// ── Cambiar día y horario (RSC) ────────────────────────────────────────────────────────────────────────────────────

/**
 * Quién reprograma, para RSC: el `ref` que devolvió `requirePortalPatient` o los `claims` de la cookie YA verificada
 * contra la fila (`resolveGuest`: firma, turno, vencimiento y horario). Una cookie de otro turno, vieja o de un horario
 * que ya se movió → null.
 */
async function rescheduleWho(scope: Scope, bookingId: string): Promise<PortalRescheduleWho | null> {
  if (scope.kind === "patient") {
    const ref = await patientRef(scope);
    return ref ? { kind: "ref", ref } : null;
  }
  const guest = await resolveGuest(bookingId);
  return guest ? { kind: "guest", claims: guest.claims } : null;
}

/**
 * Horarios para «Cambiar día y horario»: la MISMA grilla que acepta la escritura (mismo profesional y servicio, sin el
 * propio turno, con su duración). Rate limit `pub:slots:<ip>` (60/min), el del turnero, ANTES de la identidad: es la
 * lectura de densidad de agenda que el limitador cuida, y así un barrido de ids tampoco cuesta lecturas.
 */
export async function listPortalRescheduleSlots(raw: unknown): Promise<PortalManageResult<PortalRescheduleSlotsView>> {
  const rl = await rateLimit(`pub:slots:${callerIp()}`, SLOTS_RATE);
  if (!rl.ok) return fail("rateLimited", rateLimitedMessage(rl.retryAfterMs));
  const parsed = SlotsSchema.safeParse(raw);
  if (!parsed.success) return invalid();
  const { scope, bookingId, from, day } = parsed.data;
  const who = await rescheduleWho(scope, bookingId);
  if (!who) return fail("notAllowed");

  const unavailable = async (u: RescheduleSlotsUnavailable): Promise<PortalManageResult<PortalRescheduleSlotsView>> => {
    if (u.reason === "not-found") return fail("notAllowed");
    // E4: «Escribile al consultorio» con WhatsApp y teléfono. El consultorio sale de la identidad, nunca del input.
    const tenantId = who.kind === "ref" ? who.ref.tenantId : who.claims.tenantId;
    const ctx = await loadPortalClinicContext(tenantId);
    return {
      ok: true,
      data: {
        kind: "unavailable",
        reason: u.reason,
        verdict: u.reason === "verdict" ? u.verdict : null,
        clinicContact: { whatsapp: ctx?.contact.whatsapp ?? null, phone: ctx?.contact.phone ?? null },
      },
    };
  };

  try {
    if (day) {
      const r = await listRescheduleSlots({ who, bookingId, day });
      if (r.kind !== "ok") return unavailable(r);
      return { ok: true, data: { kind: "day", remaining: r.remaining, currentIso: r.currentIso, slots: r.slots } };
    }
    const r = await listRescheduleSlotWindow({ who, bookingId, from: from ?? null });
    if (r.kind !== "ok") return unavailable(r);
    return { ok: true, data: { kind: "window", remaining: r.remaining, currentIso: r.currentIso, window: r.window } };
  } catch (err) {
    logger.error("portal.reschedule.slots_failed", { bookingId, error: err instanceof Error ? err.name : "unknown" });
    return fail("generic");
  }
}

/**
 * Confirmar el cambio (C-PP-M3). Al invitado se le re-escribe la cookie atada al horario NUEVO (R3: la vieja quedó
 * `stale`); el valor no vuelve al cliente (es httpOnly).
 */
export async function reschedulePortalBookingAction(raw: unknown): Promise<PortalManageResult<PortalRescheduleActionData>> {
  const parsed = RescheduleSchema.safeParse(raw);
  if (!parsed.success) return invalid();
  const { scope, bookingId, expectedScheduledFor, toScheduledFor } = parsed.data;
  const who = await rescheduleWho(scope, bookingId);
  if (!who) return fail("notAllowed");
  const h = (() => {
    try {
      return headers();
    } catch {
      return null;
    }
  })();
  const r = await reschedulePortalBooking(who, {
    bookingId,
    expectedScheduledFor,
    toScheduledFor,
    ip: h ? clientIp(h, null) : null,
    userAgent: h?.get("user-agent")?.slice(0, 300) ?? null,
  });
  if (!r.ok) return fail(r.error);
  if (r.manageCookie) {
    try {
      cookies().set(BOOKING_MANAGE_COOKIE, r.manageCookie.value, bookingManageCookieOptions(bookingId, r.manageCookie.maxAge));
    } catch (err) {
      // Sin la cookie nueva el invitado ve «este link ya no vale» y entra de nuevo por el mail (que ya salió con el link
      // nuevo): el turno se movió igual.
      logger.warn("portal.reschedule.cookie_failed", { bookingId, error: err instanceof Error ? err.name : "unknown" });
    }
  }
  revalidateBooking(scope, bookingId);
  return {
    ok: true,
    data: { fromScheduledForIso: r.fromScheduledForIso, scheduledForIso: r.scheduledForIso, remaining: r.remaining, replay: r.replay },
  };
}

// ── Pagar (PAY) ────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * «Pagar» de la hoja (C-PP-M1): PAY decide bajo `Booking FOR UPDATE` con los montos del server (nunca los del cliente)
 * y devuelve el checkout de Mercado Pago. La identidad la resuelve PAY con la misma sesión (slug) o la misma cookie.
 */
export async function startPortalBookingPaymentAction(raw: unknown): Promise<PortalManageResult<PortalPayActionData>> {
  const parsed = PaySchema.safeParse(raw);
  if (!parsed.success) return invalid();
  const { scope, bookingId, purpose, sheetUuid } = parsed.data;
  const payer: PortalPayer = scope.kind === "patient" ? { kind: "patient", slug: scope.slug } : { kind: "guest" };
  const r = await startPortalBookingPayment(payer, { bookingId, purpose, sheetUuid });
  if (!r.ok) return fail(r.reason, portalPayFailureCopy(r.reason));
  revalidateBooking(scope, bookingId);
  return { ok: true, data: { checkoutUrl: r.checkoutUrl, payUrl: r.payUrl } };
}
