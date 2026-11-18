import "server-only";
import { Prisma } from "@prisma/client";
import { cookies } from "next/headers";
import { z } from "zod";
import { auditInTx } from "@/lib/audit";
import { isPublicReservation, isUnpaidPublicPending } from "@/lib/booking-capacity";
import { BOOKING_MANAGE_COOKIE, isBookingManageStale, verifyBookingManageCookie } from "@/lib/booking-manage-token";
import { logger } from "@/lib/logger";
import { expirePreferencesBestEffort } from "@/lib/mp-connect/account-client";
import { buildMpReceipt, chargeReceiptOf } from "@/lib/mp-receipt";
import { effectiveBookingWhere } from "@/lib/online-charge-effective-sql";
import { ONLINE_PAYMENTS_AUDIT } from "@/lib/online-payments-types";
import {
  newPaymentLinkToken,
  openPaymentLinkPreference,
  paymentLinkUrl,
  resolveLinkCopagoInTx,
} from "@/lib/payment-links-internal";
import { effectivePlanPaymentMode } from "@/lib/plan-payment-logic";
import { loadPortalAccount, loadPortalFeesInTx, type PortalFeeRow } from "@/lib/portal-account-internal";
import { mpConnectMode } from "@/lib/env";
import { feeOwedCents } from "@/lib/absence-fee-logic";
import { bookingFeeConcept } from "@/lib/booking-fee-message-logic";
import { isBookingFeeKind, isBookingFeeStatus, type BookingFeeKind, type BookingFeeStatus } from "@/lib/booking-fees-types";
import type { PortalAccountDTO } from "@/lib/portal-account-types";
import { requirePortalPatient, type PortalPatientRef } from "@/lib/portal-identity-internal";
import {
  decidePortalBookingPayment,
  decidePortalFeePayment,
  pickPortalPayOption,
  portalFeeIdempotencyKey,
  PORTAL_FEE_COPY,
  type PortalFeePayment,
  type PortalFeePayUnavailable,
  portalBookingIdempotencyKey,
  portalChargeConcept,
  portalLinkExpiresAt,
  PORTAL_PAY_COPY,
  PORTAL_PAY_PURPOSES,
  PORTAL_REPLACED_LINK_REASON,
  type PortalBookingPayment,
  type PortalChargeFacts,
  type PortalPayPurpose,
  type PortalPayUnavailable,
} from "@/lib/portal-payments-logic";
import { loadPublicChargeContext } from "@/lib/public-booking-charge-internal";
import { publicSurfacesOpenFor } from "@/lib/public-booking-internal";
import { TENANT_ACCESS_SELECT } from "@/lib/tenant-access";
import { rateLimit } from "@/lib/rate-limit";
import { runWithRls } from "@/lib/rls";

/**
 * [PP-PAY] Pago de un turno desde el portal (plan §33 §5.3 C-PP-M1, literal; D-PP-2: LINK con key `portal:`, sin
 * `OnlineChargeOrigin.PORTAL`). Server de lo que decide `lib/portal-payments-logic.ts` (K-PAY): acá solo hay lecturas,
 * locks, escrituras y la autorización; ningún monto ni regla tiene fórmula propia.
 *
 * Quién autoriza (C-PP1 / C-PP4): el paciente de la sesión (`requirePortalPatient(slug)`, por `(tenantId, userId)`) o el
 * invitado con la cookie de gestión de ESE turno (`ks_bm`, `Path=/booking/<id>`). Nunca el email, nunca un id del
 * cliente sin cruzarlo con el par (tenantId, patientId) del vínculo o de la cookie firmada.
 *
 * Por qué así:
 *   - `runWithRls(tenantId)` y no `prismaService` para la tx: el portal no tiene Actor, pero el GUC del tenant sí se puede
 *     poner, y bajo `kinesoft_app` la RLS queda de segunda barrera (en prod la conexión es BYPASSRLS: la primera es el
 *     `where: { tenantId, patientId }` a mano). `loadPublicChargeContext` lee por el canal service, como el turnero.
 *   - Orden de locks Booking → OnlineCharge (el del webhook, el de los links del staff y el de cancelar): el turno
 *     `FOR UPDATE` antes de mirar sus cobros. Dos hojas abiertas a la vez esperan una a la otra y la segunda ve el link de
 *     la primera; el único parcial `OnlineCharge_bookingId_live_link_key` queda de red.
 *   - La preferencia se abre DESPUÉS del commit (`openPaymentLinkPreference`, la del staff: `back_urls` a
 *     `/pagar/<token>?r=…`, vence con el link). Una llamada de red con el turno bloqueado frenaría a la agenda hasta 8 s.
 *   - M2 (revisor de W1): lo que se anula para reemplazar (link del portal con otro propósito, pago del plan ACTIVE)
 *     vence su preferencia después del commit, best effort, como «Anular» (`lib/payment-links.ts`). Si no, el checkout
 *     viejo sigue abierto en Mercado Pago y el paciente puede pagar la seña Y el resto. La otra mitad de M2 (contar el
 *     link `portal:` anulado como duplicado en el webhook) es de `lib/mp-connect/consume.ts` (PLANPAY-a).
 *   - `createdByUserId` (NOT NULL en un LINK por `OnlineCharge_shape_check`) = el usuario del paciente; el invitado no
 *     tiene usuario y va con `PORTAL_GUEST_CREATOR` (sin FK, como todo `createdByUserId`; `notifyTenantOwners` lo ignora
 *     porque no es miembro). El replay compara ese valor: la key de la hoja de otra persona no devuelve el link ajeno.
 *   - C-PP6: logs con ids y `reason`; el concepto sale de `portalChargeConcept` (fecha y hora, sin servicio).
 */

type Tx = Prisma.TransactionClient;

/** `createdByUserId` del link que crea un invitado (sin cuenta). Valor fijo: nunca un email ni nada del paciente. */
export const PORTAL_GUEST_CREATOR = "portal-guest";

/**
 * Tope por ficha: 20 hojas confirmadas cada 10 minutos (cada una puede abrir una preferencia en Mercado Pago). UI-PAY
 * (W4) lo reusa con la MISMA clave para «Pagar el plan»: un solo cupo por ficha, pague turnos o el plan.
 */
export const PAY_RATE = { limit: 20, windowMs: 10 * 60_000 } as const;

// ── Quién paga ──────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * La identidad del que paga, tal como llega del borde:
 *   - `patient`: la página del consultorio (`/portal/c/<slug>/…`); se resuelve con `requirePortalPatient(slug)`;
 *   - `guest`: la gestión del invitado (`/booking/<id>/…`); se resuelve con la cookie `ks_bm` de ESE turno. `cookie`
 *     opcional para los tests y para una route que ya la leyó; si falta se lee de `cookies()`.
 */
export type PortalPayer = { kind: "patient"; slug: string } | { kind: "guest"; cookie?: string | null };

type ResolvedPayer = {
  tenantId: string;
  patientId: string;
  /** `createdByUserId` / `cancelledByUserId` / `actorId` del audit. */
  userId: string | null;
  /** Invitado: el `scheduledFor` que firmó la cookie (si el turno se movió, la cookie ya no vale). */
  signedScheduledForMs: number | null;
};

async function resolvePayer(who: PortalPayer, bookingId: string): Promise<ResolvedPayer | null> {
  if (who.kind === "patient") {
    const ref = await requirePortalPatient(who.slug);
    if (!ref) return null;
    return { tenantId: ref.tenantId, patientId: ref.patientId, userId: ref.userId, signedScheduledForMs: null };
  }
  const value = who.cookie !== undefined ? who.cookie : cookies().get(BOOKING_MANAGE_COOKIE)?.value ?? null;
  // `expectedBookingId` obligatorio (B1 de W1): la cookie de otro turno no vale acá aunque la firma cierre.
  const v = verifyBookingManageCookie(value, { expectedBookingId: bookingId });
  if (v.status !== "ok") return null;
  return {
    tenantId: v.claims.tenantId,
    patientId: v.claims.patientId,
    userId: null,
    signedScheduledForMs: v.claims.scheduledForMs,
  };
}

// ── Lectura del turno y de lo que decide K-PAY ──────────────────────────────────────────────────────────────────────

const BOOKING_SELECT = {
  id: true,
  patientId: true,
  practitionerId: true,
  serviceId: true,
  status: true,
  paymentStatus: true,
  scheduledFor: true,
  copagoCents: true,
  onlineDepositCents: true,
  idempotencyKey: true,
  programId: true,
  payment: { select: { status: true } },
} satisfies Prisma.BookingSelect;

type BookingRow = Prisma.BookingGetPayload<{ select: typeof BOOKING_SELECT }>;

/** El turno, SOLO si es de la ficha (`where { id, tenantId, patientId }`): uno ajeno es indistinguible de uno inexistente. */
async function loadOwnBooking(tx: Tx, p: ResolvedPayer, bookingId: string): Promise<BookingRow | null> {
  const b = await tx.booking.findFirst({ where: { id: bookingId, tenantId: p.tenantId, patientId: p.patientId }, select: BOOKING_SELECT });
  if (!b || b.patientId !== p.patientId) return null;
  // C-PP4: reprogramar mata la cookie del invitado (`s` = `scheduledFor` al firmar).
  if (p.signedScheduledForMs != null && b.scheduledFor.getTime() !== p.signedScheduledForMs) return null;
  return b;
}

/**
 * Todo lo que `decidePortalBookingPayment` necesita, leído en la tx del caller (K-PAY-1):
 *   - cobros con turno EFECTIVO = este (`effectiveBookingWhere`, CF5) en ACTIVE/AUTHORIZED/PAID, con el efecto efectivo;
 *   - `loadPublicChargeContext(tenantId, practitionerId)` (la regla del turnero: MP prendido, política ≠ OFF, cuenta
 *     propia ACTIVE o la del consultorio con `useClinicAccount`);
 *   - el copago con la precedencia de la agenda (`resolveLinkCopagoInTx`, AUDIT §5.5);
 *   - si es de un plan: el modo efectivo (`effectivePlanPaymentMode`) y el pago del plan vivo (único parcial de M28).
 */
async function decideInTx(tx: Tx, p: ResolvedPayer, b: BookingRow, now: Date) {
  const rows = await tx.onlineCharge.findMany({
    where: { tenantId: p.tenantId, status: { in: ["ACTIVE", "AUTHORIZED", "PAID"] }, AND: [effectiveBookingWhere(b.id)] },
    select: { id: true, origin: true, kind: true, imputedKind: true, status: true, idempotencyKey: true, amountCents: true, expiresAt: true },
  });
  const charges: PortalChargeFacts[] = rows.map((c) => ({
    id: c.id,
    origin: c.origin,
    kind: c.imputedKind ?? c.kind,
    status: c.status,
    idempotencyKey: c.idempotencyKey,
    amountCents: c.amountCents,
    expiresAt: c.expiresAt,
  }));
  const ctx = await loadPublicChargeContext(p.tenantId, b.practitionerId);

  let planPaymentMode: ReturnType<typeof effectivePlanPaymentMode> | null = null;
  let planLiveLink: { id: string; status: "ACTIVE" | "AUTHORIZED" } | null = null;
  if (b.programId) {
    const [program, policy, live] = await Promise.all([
      tx.treatmentProgram.findFirst({ where: { id: b.programId, tenantId: p.tenantId, patientId: p.patientId }, select: { paymentMode: true } }),
      tx.bookingPaymentPolicy.findUnique({ where: { tenantId: p.tenantId }, select: { planPaymentMode: true } }),
      tx.onlineCharge.findFirst({
        where: { tenantId: p.tenantId, programId: b.programId, origin: "LINK", status: { in: ["ACTIVE", "AUTHORIZED"] } },
        select: { id: true, status: true },
      }),
    ]);
    planPaymentMode = effectivePlanPaymentMode(policy?.planPaymentMode ?? null, program?.paymentMode ?? null);
    planLiveLink = live ? { id: live.id, status: live.status as "ACTIVE" | "AUTHORIZED" } : null;
  }

  const resolvedCopagoCents = await resolveLinkCopagoInTx(tx, p.tenantId, b);
  const decision = decidePortalBookingPayment({
    now,
    ctx: { connectMode: ctx.connectMode, policy: ctx.policy, account: ctx.account },
    patientId: p.patientId,
    booking: {
      id: b.id,
      patientId: b.patientId,
      status: b.status,
      paymentStatus: b.paymentStatus,
      scheduledFor: b.scheduledFor,
      resolvedCopagoCents,
      onlineDepositCents: b.onlineDepositCents,
      publicHold: isUnpaidPublicPending({
        status: b.status,
        paymentStatus: b.paymentStatus,
        publicReservation: isPublicReservation({ idempotencyKey: b.idempotencyKey, patientId: b.patientId }),
      }),
      legacyPaid: b.payment?.status === "PAID" || b.payment?.status === "AUTHORIZED",
      programId: b.programId,
    },
    planPaymentMode,
    charges,
    planLiveLink,
  });
  return { decision, ctx, resolvedCopagoCents };
}

/** ¿El consultorio tiene las superficies públicas abiertas (no suspendido / cerrado, BO2-D)? 1 sentencia. */
async function surfacesOpenInTx(tx: Tx, tenantId: string, now: Date): Promise<boolean> {
  const t = await tx.tenant.findFirst({ where: { id: tenantId }, select: TENANT_ACCESS_SELECT });
  return !!t && publicSurfacesOpenFor(t, now);
}

// ── Crear (C-PP-M1) ─────────────────────────────────────────────────────────────────────────────────────────────────

export type PortalPayFailure =
  | PortalPayUnavailable
  /** Turno inexistente, ajeno, cookie inválida o de otro turno: el mismo copy que `not-yours` (no se revela nada). */
  | "not-found"
  | "invalid"
  | "rate-limited"
  /** La opción que eligió la hoja ya no está (cambió el copago, se pagó una seña, la recepción armó un link). */
  | "changed"
  /** Replay de una hoja cuyo link ya se cerró (vencido, anulado, pagado). */
  | "closed"
  | "preference-failed"
  | "busy";

export type CreatePortalBookingPaymentInTxResult =
  | {
      ok: true;
      chargeId: string;
      /** `replay` = la misma hoja ya lo había creado; `reuse` = link vivo del staff o del portal; `created` = nuevo. */
      outcome: "replay" | "reuse" | "created";
      reusedFrom: "staff" | "portal" | null;
      status: string;
      /** M2: lo anulado para reemplazar (links del turno y el pago del plan). El caller vence sus preferencias DESPUÉS del commit. */
      cancelledChargeIds: string[];
    }
  | { ok: false; reason: PortalPayFailure };

/**
 * C-PP-M1 dentro de la tx del caller (el GUC del tenant ya puesto). Firma de la sesión:
 * `createPortalBookingPaymentInTx(tenantId, patientId, bookingId, purpose, uuid)` + el `tx`, el usuario y el reloj.
 *
 * Pasos: `Booking FOR UPDATE` → turno de la ficha → replay por la key (ANTES de las reglas, que ahora verían el propio
 * link vivo) → `decidePortalBookingPayment` → `pickPortalPayOption(purpose)` (null = el server ya no ofrece eso: se
 * rechaza; nunca el monto del cliente) → `portalLinkAction`: `reuse` devuelve ese cobro; `create` anula
 * `cancelChargeIds` (motivo `manual`) y el pago del plan ACTIVE `cancelPlanChargeId` y crea el LINK nuevo de 24 h.
 */
export async function createPortalBookingPaymentInTx(
  tx: Tx,
  i: {
    tenantId: string;
    patientId: string;
    bookingId: string;
    purpose: PortalPayPurpose;
    uuid: string;
    /** El usuario del paciente; null = invitado (`PORTAL_GUEST_CREATOR`). */
    userId: string | null;
    now: Date;
    /** Invitado: el `scheduledFor` que firmó la cookie. */
    signedScheduledForMs?: number | null;
  }
): Promise<CreatePortalBookingPaymentInTxResult> {
  let key: string;
  try {
    key = portalBookingIdempotencyKey(i.bookingId, i.purpose, i.uuid);
  } catch {
    return { ok: false, reason: "invalid" };
  }
  const payer: ResolvedPayer = {
    tenantId: i.tenantId,
    patientId: i.patientId,
    userId: i.userId,
    signedScheduledForMs: i.signedScheduledForMs ?? null,
  };
  const creator = i.userId ?? PORTAL_GUEST_CREATOR;

  // `tenantId` en el where: en prod la conexión es BYPASSRLS. Sin `patientId` acá a propósito: el lock no revela nada y
  // el filtro por ficha va en la lectura siguiente (un turno ajeno sale como inexistente).
  await tx.$queryRaw`SELECT "id" FROM "Booking" WHERE "id" = ${i.bookingId} AND "tenantId" = ${i.tenantId} FOR UPDATE`;
  const b = await loadOwnBooking(tx, payer, i.bookingId);
  if (!b) return { ok: false, reason: "not-found" };

  const prev = await tx.onlineCharge.findFirst({
    where: { tenantId: i.tenantId, idempotencyKey: key, origin: "LINK" },
    select: { id: true, status: true, bookingId: true, patientId: true, createdByUserId: true },
  });
  if (prev) {
    // La key nace con el turno adentro, pero se re-chequea todo: una fila de otra ficha o de otra persona no se devuelve.
    if (prev.bookingId !== b.id || prev.patientId !== i.patientId || prev.createdByUserId !== creator) {
      return { ok: false, reason: "invalid" };
    }
    return { ok: true, chargeId: prev.id, outcome: "replay", reusedFrom: null, status: prev.status, cancelledChargeIds: [] };
  }

  // Fixer de PP-W2: consultorio suspendido o cerrado → las superficies sin Actor no escriben (BO2-D), como CXL y RSC.
  // Va después del replay (la misma hoja ya creada devuelve lo suyo) y antes de decidir. `off` = «este consultorio no
  // tiene pagos online» (sin decirle al paciente por qué).
  if (!(await surfacesOpenInTx(tx, i.tenantId, i.now))) return { ok: false, reason: "off" };

  const { decision, ctx, resolvedCopagoCents } = await decideInTx(tx, payer, b, i.now);
  const option = pickPortalPayOption(decision, i.purpose);
  if (!option) return { ok: false, reason: decision.kind === "unavailable" ? decision.reason : "changed" };

  if (option.link.action === "reuse") {
    return { ok: true, chargeId: option.link.chargeId, outcome: "reuse", reusedFrom: option.link.by, status: "ACTIVE", cancelledChargeIds: [] };
  }

  // `decidePortalBookingPayment` ya exigió cuenta ACTIVE (si no, `no-account`); el guard de M18 la vuelve a exigir.
  if (!ctx.account) return { ok: false, reason: "no-account" };

  const cancelledChargeIds: string[] = [];
  const nowIso = i.now.toISOString();
  if (option.link.cancelChargeIds.length > 0) {
    // Solo ACTIVE: un AUTHORIZED ya cortó en la decisión (y el guard de M18 no deja anularlo). Fechas en UTC explícito
    // (`timestamp` sin zona), como `cancelLiveLinksForBookingInTx`.
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE "OnlineCharge"
         SET "status" = 'CANCELLED',
             "cancelledAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC'),
             "cancelledByUserId" = ${i.userId},
             "cancelReason" = ${PORTAL_REPLACED_LINK_REASON},
             "updatedAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC')
       WHERE "tenantId" = ${i.tenantId} AND "bookingId" = ${b.id} AND "origin" = 'LINK' AND "status" = 'ACTIVE'
         AND "id" = ANY(${option.link.cancelChargeIds}::text[])
      RETURNING "id"`;
    cancelledChargeIds.push(...rows.map((r) => r.id));
  }
  if (option.link.cancelPlanChargeId && b.programId) {
    // §2.2 del diseño de PLANPAY: pagar un turno del plan desde el portal anula el link vivo del plan (si no, el plan
    // cubriría este turno y el link del turno seguiría cobrable: doble cobro). Solo ACTIVE, del MISMO plan y paciente.
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE "OnlineCharge"
         SET "status" = 'CANCELLED',
             "cancelledAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC'),
             "cancelledByUserId" = ${i.userId},
             "cancelReason" = ${PORTAL_REPLACED_LINK_REASON},
             "updatedAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC')
       WHERE "tenantId" = ${i.tenantId} AND "id" = ${option.link.cancelPlanChargeId} AND "programId" = ${b.programId}
         AND "patientId" = ${i.patientId} AND "origin" = 'LINK' AND "status" = 'ACTIVE'
      RETURNING "id"`;
    cancelledChargeIds.push(...rows.map((r) => r.id));
  }

  const token = await newPaymentLinkToken();
  const created = await tx.onlineCharge.create({
    data: {
      tenantId: i.tenantId,
      origin: "LINK",
      kind: option.chargeKind,
      mpAccountId: ctx.account.id,
      practitionerId: b.practitionerId,
      patientId: i.patientId,
      bookingId: b.id,
      amountCents: option.amountCents,
      // Como `linkAmountFor` del staff: el FULL guarda sobre qué copago se calculó (lo lee el webhook al marcar).
      copagoBasisCents: option.chargeKind === "FULL" ? resolvedCopagoCents : null,
      concept: portalChargeConcept(i.purpose, b.scheduledFor),
      publicToken: token,
      expiresAt: portalLinkExpiresAt(i.now),
      idempotencyKey: key,
      createdByUserId: creator,
    },
    select: { id: true },
  });

  // Audit sin concepto ni token (C-PP6). `via` distingue el origen sin enum nuevo (D-PP-2).
  await auditInTx(tx, {
    tenantId: i.tenantId,
    actorId: i.userId ?? undefined,
    action: ONLINE_PAYMENTS_AUDIT.paymentLinkCreate,
    entity: "OnlineCharge",
    entityId: created.id,
    payload: {
      via: "portal",
      guest: i.userId == null,
      purpose: i.purpose,
      kind: option.chargeKind,
      amountCents: option.amountCents,
      bookingId: b.id,
      patientId: i.patientId,
      practitionerId: b.practitionerId,
      accountKind: ctx.account.kind,
      replacedChargeIds: cancelledChargeIds,
    },
  });

  return { ok: true, chargeId: created.id, outcome: "created", reusedFrom: null, status: "ACTIVE", cancelledChargeIds };
}

/**
 * Fixer de PP-W2: la fila de ESTA hoja después de un P2002, con las mismas comprobaciones que el replay de la tx
 * (turno, ficha y creador). null = no hay fila con esa key (el P2002 vino de otro índice).
 */
async function replayByKey(
  payer: ResolvedPayer,
  bookingId: string,
  purpose: PortalPayPurpose,
  sheetUuid: string,
): Promise<CreatePortalBookingPaymentInTxResult | null> {
  let key: string;
  try {
    key = portalBookingIdempotencyKey(bookingId, purpose, sheetUuid);
  } catch {
    return null;
  }
  const prev = await runWithRls(payer.tenantId, (tx) =>
    tx.onlineCharge.findFirst({
      where: { tenantId: payer.tenantId, idempotencyKey: key, origin: "LINK" },
      select: { id: true, status: true, bookingId: true, patientId: true, createdByUserId: true },
    })
  );
  const creator = payer.userId ?? PORTAL_GUEST_CREATOR;
  if (!prev || prev.bookingId !== bookingId || prev.patientId !== payer.patientId || prev.createdByUserId !== creator) return null;
  return { ok: true, chargeId: prev.id, outcome: "replay", reusedFrom: null, status: prev.status, cancelledChargeIds: [] };
}

const StartSchema = z.object({
  bookingId: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
  purpose: z.enum(PORTAL_PAY_PURPOSES),
  sheetUuid: z.string().uuid(),
});

export type StartPortalBookingPaymentResult =
  | { ok: true; checkoutUrl: string; payUrl: string; chargeId: string }
  | { ok: false; reason: PortalPayFailure; message: string };

/** Copy de los rechazos del server (los de la decisión vienen de `PORTAL_PAY_COPY.unavailable`). */
export const PORTAL_PAY_SERVER_COPY = {
  "not-found": PORTAL_PAY_COPY.unavailable["not-yours"],
  invalid: "No pudimos abrir el pago. Volvé a intentarlo.",
  "rate-limited": "Hiciste muchos intentos seguidos. Esperá unos minutos y volvé a intentarlo.",
  changed: "El monto de este turno cambió. Revisalo y volvé a intentarlo.",
  closed: "Este link de pago ya no está activo. Volvé a intentarlo.",
  "preference-failed": "Mercado Pago no respondió. Volvé a intentarlo en unos minutos.",
  busy: "Hay otro pago de este turno en marcha. Esperá un momento y volvé a intentarlo.",
} as const satisfies Record<Exclude<PortalPayFailure, PortalPayUnavailable>, string>;

export function portalPayFailureCopy(reason: PortalPayFailure): string {
  if (reason in PORTAL_PAY_SERVER_COPY) return PORTAL_PAY_SERVER_COPY[reason as keyof typeof PORTAL_PAY_SERVER_COPY];
  return PORTAL_PAY_COPY.unavailable[reason as PortalPayUnavailable];
}

const fail = (reason: PortalPayFailure): StartPortalBookingPaymentResult => ({ ok: false, reason, message: portalPayFailureCopy(reason) });

/**
 * Punto de entrada de la hoja «Pagar» (form POST de UI-PAY y de la gestión del invitado, W4). Devuelve la URL del
 * checkout de Mercado Pago para el 303; nunca tira por un rechazo de negocio.
 *
 * Orden: zod → identidad (`requirePortalPatient` o cookie del turno) → rate limit por ficha → tx de C-PP-M1 →
 * DESPUÉS del commit: vencer las preferencias anuladas (M2) → abrir la preferencia del link (idempotente; en el reuso
 * del staff devuelve la que ya tenía).
 */
export async function startPortalBookingPayment(
  who: PortalPayer,
  raw: { bookingId: string; purpose: string; sheetUuid: string },
  now: Date = new Date()
): Promise<StartPortalBookingPaymentResult> {
  const parsed = StartSchema.safeParse(raw);
  if (!parsed.success) return fail("invalid");
  const input = parsed.data;

  const payer = await resolvePayer(who, input.bookingId);
  if (!payer) return fail("not-found");

  const rl = await rateLimit(`portal-pay:${payer.tenantId}:${payer.patientId}`, PAY_RATE);
  if (!rl.ok) return fail("rate-limited");

  const run = () =>
    runWithRls(payer.tenantId, (tx) =>
      createPortalBookingPaymentInTx(tx, {
        tenantId: payer.tenantId,
        patientId: payer.patientId,
        bookingId: input.bookingId,
        purpose: input.purpose,
        uuid: input.sheetUuid,
        userId: payer.userId,
        now,
        signedScheduledForMs: payer.signedScheduledForMs,
      })
    );

  let r: CreatePortalBookingPaymentInTxResult;
  try {
    r = await run();
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      // Doble envío de la MISMA hoja: el segundo espera el lock del turno y ve la fila del primero en el replay, así que
      // esto casi no pasa. Fixer de PP-W2: NO se decide por `e.meta.target` (con `kinesoft_app` y el adapter llega null:
      // todo P2002 caía en `busy`, incluso el doble envío de la misma hoja). Se re-lee por la key de ESTA hoja: si está
      // (y es de esta ficha, este turno y este creador), es el replay; si no, el P2002 fue de otro índice («un link vivo
      // por turno»): otro pago del turno está en marcha.
      const replay = await replayByKey(payer, input.bookingId, input.purpose, input.sheetUuid);
      if (!replay) return fail("busy");
      r = replay;
    } else {
      throw e;
    }
  }
  if (!r.ok) {
    logger.info("portal.pay.rejected", { tenantId: payer.tenantId, bookingId: input.bookingId, reason: r.reason });
    return fail(r.reason);
  }

  // M2 (literal): después del commit, vencer las preferencias de lo anulado (links del turno y pago del plan).
  if (r.cancelledChargeIds.length > 0) await expirePreferencesBestEffort(payer.tenantId, r.cancelledChargeIds);

  if (r.status !== "ACTIVE") return fail("closed");
  const pref = await openPaymentLinkPreference({ tenantId: payer.tenantId, chargeId: r.chargeId });
  if (!pref.ok) return fail("preference-failed");
  const token = await runWithRls(payer.tenantId, (tx) =>
    tx.onlineCharge.findFirst({ where: { id: r.chargeId, tenantId: payer.tenantId }, select: { publicToken: true } })
  );
  return {
    ok: true,
    checkoutUrl: pref.checkoutUrl,
    payUrl: token?.publicToken ? paymentLinkUrl(token.publicToken) : "",
    chargeId: r.chargeId,
  };
}

// ── Opciones de la hoja ─────────────────────────────────────────────────────────────────────────────────────────────

/** Lo que pinta la hoja «Pagar» de un turno (UI-PAY / gestión del invitado). Sin ids de cobros ni nada de la cuenta. */
export type PortalBookingPayOptionsDTO =
  | { kind: "payable"; bookingId: string; options: { purpose: PortalPayPurpose; amountCents: number; label: string }[] }
  | { kind: "unavailable"; bookingId: string; reason: PortalPayUnavailable | "not-found"; message: string };

function optionLabel(purpose: PortalPayPurpose, onlineDepositCents: number): string {
  if (purpose === "DEPOSIT") return PORTAL_PAY_COPY.payDeposit;
  return onlineDepositCents > 0 ? PORTAL_PAY_COPY.payRestAfterDeposit : PORTAL_PAY_COPY.payRest;
}

function toOptionsDTO(bookingId: string, d: PortalBookingPayment, onlineDepositCents: number): PortalBookingPayOptionsDTO {
  if (d.kind === "unavailable") {
    return { kind: "unavailable", bookingId, reason: d.reason, message: PORTAL_PAY_COPY.unavailable[d.reason] };
  }
  return {
    kind: "payable",
    bookingId,
    options: d.options.map((o) => ({ purpose: o.purpose, amountCents: o.amountCents, label: optionLabel(o.purpose, onlineDepositCents) })),
  };
}

/**
 * Las opciones que el server aceptaría AHORA para el turno (misma decisión que `createPortalBookingPaymentInTx`, sin
 * lock ni escritura). La hoja las muestra; el POST las vuelve a decidir bajo lock.
 */
export async function getPortalBookingPayOptions(
  who: PortalPayer,
  bookingId: string,
  now: Date = new Date()
): Promise<PortalBookingPayOptionsDTO> {
  const notFound: PortalBookingPayOptionsDTO = {
    kind: "unavailable",
    bookingId,
    reason: "not-found",
    message: PORTAL_PAY_SERVER_COPY["not-found"],
  };
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(bookingId)) return notFound;
  const payer = await resolvePayer(who, bookingId);
  if (!payer) return notFound;
  return runWithRls(payer.tenantId, async (tx) => {
    const b = await loadOwnBooking(tx, payer, bookingId);
    if (!b) return notFound;
    // Fixer de PP-W2: con el consultorio suspendido la hoja no ofrece pagar (la escritura tampoco lo deja).
    if (!(await surfacesOpenInTx(tx, payer.tenantId, now))) {
      return { kind: "unavailable", bookingId: b.id, reason: "off", message: PORTAL_PAY_COPY.unavailable.off };
    }
    const { decision } = await decideInTx(tx, payer, b, now);
    return toOptionsDTO(b.id, decision, b.onlineDepositCents);
  });
}

// ── Pestaña «Pagos» del consultorio (UI-PAY, W4) ────────────────────────────────────────────────────────────────────

/**
 * Turnos que se miran para «Para pagar»: confirmados o atendidos, impagos, de los últimos 90 días o de los próximos 30
 * (un plan PER_BOOKING con 20 sesiones futuras no puede llenar la lista y tapar la sesión ya hecha que se debe). Los
 * más viejos primero: lo atendido e impago es lo que el paciente debe.
 */
export const PAYABLE_LOOKBACK_DAYS = 90;
export const PAYABLE_AHEAD_DAYS = 30;
/** Tope de turnos que se deciden por render (cada uno son ~6 lecturas: un paciente real tiene uno o dos). */
export const PAYABLE_MAX = 10;
/** Historial: los últimos 12 meses, máx. 50 (como los turnos sueltos del estado de cuenta, ES4-D7). */
export const PAYMENTS_HISTORY_DAYS = 365;
export const PAYMENTS_HISTORY_MAX = 50;

/**
 * Pestaña «Pagos» (D-PP-14: datos de facturación + historial; no se guardan tarjetas). DTO por allow-list, sin PHI:
 * ni servicio, ni profesional, ni plan por nombre, ni token, ni ids de Mercado Pago salvo el N.º de operación del
 * comprobante (lo ve el paciente en su resumen de MP). El estado de cuenta es el de `loadPortalAccount` tal cual (sus
 * consumidores no cambian); esto le suma lo que pide la pestaña del prototipo:
 *   - `payable`: «Para pagar» (cada turno con las opciones que el server aceptaría, misma decisión que la hoja);
 *   - `history`: «Pagos y reintegros» online (PAID / REFUNDED / en proceso) con el comprobante;
 *   - `inProcessCents`: el aviso «Mercado Pago está procesando tu pago de $ …».
 * El pago del plan («Pagar el plan») lo agrega PLANPAY-b/UI-PAY con `canPayPlan` (W3).
 */
export type PortalPaymentsDTO = {
  account: PortalAccountDTO;
  payable: {
    bookingId: string;
    /** ISO 8601. */
    scheduledFor: string;
    isPlan: boolean;
    options: { purpose: PortalPayPurpose; amountCents: number; label: string }[];
  }[];
  history: {
    id: string;
    /** El concepto del link (C-PP6: sin servicio) o «Seña del turno del …» / «Turno del …» del turnero. */
    title: string;
    status: "PAID" | "REFUNDED" | "AUTHORIZED";
    amountCents: number;
    /** ISO 8601: aprobación (o creación si está en proceso). */
    at: string;
    /** Reintegro: ISO y monto («+ $ 6.000» en el prototipo). */
    refundedAt: string | null;
    receipt: { operationId: string; approvedAtLabel: string; methodLabel: string; paidAmountCents: number } | null;
    bookingId: string | null;
  }[];
  inProcessCents: number;
  /**
   * BC3 (C-AUS8, AUS-P): «Cargos» del estado de cuenta: los cargos por ausencia de la ficha (PENDING siempre, PAID de los
   * últimos 12 meses; los perdonados no). Allow-list: el concepto (`bookingFeeConcept`: fecha y hora AR, sin servicio ni
   * profesional), tipo, estado, centavos y la oferta «Pagar» que el server aceptaría AHORA (misma decisión que el POST).
   * `loadPortalPayments` lo trae SIEMPRE; opcional solo para los DTO sintéticos de los tests de render previos a BC3 (la UI
   * lee `fees ?? []`).
   */
  fees?: PortalFeeDTO[];
  /** Σ de lo que se debe de cargos PENDING (`owedCents`). Aparte de `account.totals` (que no cambia de forma). Ídem `fees`. */
  feesOwedCents?: number;
};

/** Un cargo por ausencia en el estado de cuenta del portal (BC3, C-AUS8). */
export type PortalFeeDTO = {
  feeId: string;
  /** «Cargo por ausencia del turno del lun 9/11 10:30» (C-AUS8 literal; el mismo concepto que el link y Cobros). */
  title: string;
  kind: BookingFeeKind;
  status: BookingFeeStatus;
  /** Cómo se pagó (solo PAID): `prepaid` = se descontó de lo pagado de antemano; `online` = Mercado Pago; `clinic` = en el consultorio. */
  paidWith: "prepaid" | "online" | "clinic" | null;
  amountCents: number;
  depositAppliedCents: number;
  /** Lo que falta pagar (PENDING: monto − lo descontado; si no, 0). */
  owedCents: number;
  /** ISO 8601. */
  createdAt: string;
  pay:
    | { kind: "payable"; amountCents: number; label: string }
    | { kind: "unavailable"; reason: PortalFeePayUnavailable; message: string };
};

/** UI-PAY (W4): exportado para el comprobante (`pagos/<id>`), que proyecta UN cobro igual que el historial. */
export const HISTORY_SELECT = {
  id: true,
  origin: true,
  kind: true,
  status: true,
  amountCents: true,
  concept: true,
  bookingId: true,
  createdAt: true,
  approvedAt: true,
  refundedAt: true,
  mpPaymentId: true,
  mpStatus: true,
  paidAmountCents: true,
  paymentMethodId: true,
  paymentTypeId: true,
  installments: true,
  booking: { select: { scheduledFor: true } },
} satisfies Prisma.OnlineChargeSelect;

export type HistoryRow = Prisma.OnlineChargeGetPayload<{ select: typeof HISTORY_SELECT }>;

/** Título de un cobro del turnero (no tiene concepto): misma forma que C-PP6, sin servicio. */
function historyTitle(c: HistoryRow): string {
  if (c.origin === "LINK" && c.concept?.trim()) return c.concept.trim();
  const at = c.booking?.scheduledFor ?? null;
  if (c.kind === "DEPOSIT") return at ? portalChargeConcept("DEPOSIT", at) : "Seña del turno";
  return at ? portalChargeConcept("REST", at).replace(/^Saldo del turno/, "Turno") : "Turno";
}

export function historyOf(c: HistoryRow): PortalPaymentsDTO["history"][number] {
  const r =
    c.status === "PAID" || c.status === "REFUNDED"
      ? buildMpReceipt({
          mpPaymentId: c.mpPaymentId,
          approvedAt: c.approvedAt,
          paidAmountCents: c.paidAmountCents,
          paymentMethodId: c.paymentMethodId,
          paymentTypeId: c.paymentTypeId,
          installments: c.installments,
          mpStatus: c.mpStatus,
          refundedAt: c.refundedAt,
        })
      : null;
  const receipt = r ? chargeReceiptOf(r) : null;
  return {
    id: c.id,
    title: historyTitle(c),
    status: c.status as "PAID" | "REFUNDED" | "AUTHORIZED",
    amountCents: c.amountCents,
    at: (c.approvedAt ?? c.createdAt).toISOString(),
    refundedAt: c.refundedAt ? c.refundedAt.toISOString() : null,
    receipt: receipt
      ? { operationId: receipt.operationId, approvedAtLabel: receipt.approvedAtLabel, methodLabel: receipt.methodLabel, paidAmountCents: receipt.paidAmountCents }
      : null,
    bookingId: c.bookingId,
  };
}

/**
 * Lectura de la pestaña «Pagos» para una ficha ya autorizada (`requirePortalPatient`). La page llama a
 * `getPortalPayments(slug)`; esta es la que se prueba con el ref armado.
 */
export async function loadPortalPayments(
  ref: Pick<PortalPatientRef, "tenantId" | "patientId" | "userId" | "modules" | "tenant"> & { surfacesOpen?: boolean },
  now: Date = new Date()
): Promise<PortalPaymentsDTO & { fees: PortalFeeDTO[]; feesOwedCents: number }> {
  const { tenantId, patientId } = ref;
  const payer: ResolvedPayer = { tenantId, patientId, userId: ref.userId, signedScheduledForMs: null };
  const account = await loadPortalAccount(ref, now);

  const { payable, history, fees } = await runWithRls(tenantId, async (tx) => {
    const candidates = await tx.booking.findMany({
      where: {
        tenantId,
        patientId,
        status: { in: ["CONFIRMED", "COMPLETED"] },
        paymentStatus: { in: ["UNPAID", "FAILED"] },
        scheduledFor: {
          gte: new Date(now.getTime() - PAYABLE_LOOKBACK_DAYS * 86_400_000),
          lte: new Date(now.getTime() + PAYABLE_AHEAD_DAYS * 86_400_000),
        },
      },
      orderBy: [{ scheduledFor: "asc" }, { id: "asc" }],
      take: PAYABLE_MAX,
      select: BOOKING_SELECT,
    });
    const payable: PortalPaymentsDTO["payable"] = [];
    // Fixer de PP-W2: consultorio suspendido (`ref.surfacesOpen` de `requirePortalPatient`) → nada «para pagar» (el
    // historial sí: es plata que ya entró). Sin la clave (tests) se decide como siempre: la escritura vuelve a cortar.
    const open = ref.surfacesOpen !== false;
    // En serie: es una sola tx (una conexión) y cada decisión lee lo suyo.
    for (const b of open ? candidates : []) {
      if (b.patientId !== patientId) continue;
      const { decision } = await decideInTx(tx, payer, b, now);
      if (decision.kind !== "payable") continue;
      payable.push({
        bookingId: b.id,
        scheduledFor: b.scheduledFor.toISOString(),
        isPlan: b.programId != null,
        options: decision.options.map((o) => ({ purpose: o.purpose, amountCents: o.amountCents, label: optionLabel(o.purpose, b.onlineDepositCents) })),
      });
    }

    const rows = await tx.onlineCharge.findMany({
      where: {
        tenantId,
        patientId,
        status: { in: ["PAID", "REFUNDED", "AUTHORIZED"] },
        createdAt: { gte: new Date(now.getTime() - PAYMENTS_HISTORY_DAYS * 86_400_000) },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: PAYMENTS_HISTORY_MAX,
      select: HISTORY_SELECT,
    });
    // BC3 (C-AUS8): «Cargos» en la MISMA tx (+1 sentencia; la oferta «Pagar» sale de la misma decisión pura que el POST).
    const feeRows = await loadPortalFeesInTx(tx, { tenantId, patientId }, now);
    const connectMode = open ? mpConnectMode() : "off";
    const fees = feeRows.map((r) => portalFeeOf(r, { patientId, connectMode, now })).filter((f): f is PortalFeeDTO => f != null);
    return { payable, history: rows.map(historyOf), fees };
  });

  const inProcessCents = history.filter((h) => h.status === "AUTHORIZED").reduce((a, h) => a + h.amountCents, 0);
  const feesOwedCents = fees.filter((f) => f.status === "PENDING").reduce((a, f) => a + f.owedCents, 0);
  return { account, payable, history, inProcessCents, fees, feesOwedCents };
}

/** La decisión «Pagar» de un cargo leído (sin lock): la misma que `createPortalFeePaymentInTx` toma bajo lock. */
function decideFee(r: PortalFeeRow, o: { patientId: string; connectMode: string; now: Date }): PortalFeePayment {
  const status = isBookingFeeStatus(r.status) ? r.status : "WAIVED";
  return decidePortalFeePayment({
    now: o.now,
    connectMode: o.connectMode,
    accountActive: r.accountActive,
    patientId: o.patientId,
    fee: {
      id: r.id,
      patientId: r.patientId,
      status,
      owedCents: feeOwedCents({ status, amountCents: r.amountCents, depositAppliedCents: r.depositAppliedCents }),
      chargeViaMp: r.chargeViaMp,
    },
    charges: r.live,
  });
}

/** Proyección por allow-list de un cargo al DTO del portal (C-AUS8: nada de servicio, profesional, regla ni ids de cobro). */
function portalFeeOf(r: PortalFeeRow, o: { patientId: string; connectMode: string; now: Date }): PortalFeeDTO | null {
  if (!isBookingFeeKind(r.kind) || !isBookingFeeStatus(r.status)) return null;
  const d = decideFee(r, o);
  const paidWith: PortalFeeDTO["paidWith"] =
    r.status !== "PAID" ? null : r.paidVia === "DEPOSIT" ? "prepaid" : r.paidVia === "ONLINE" ? "online" : "clinic";
  return {
    feeId: r.id,
    title: bookingFeeConcept(r.scheduledFor),
    kind: r.kind,
    status: r.status,
    paidWith,
    amountCents: r.amountCents,
    depositAppliedCents: r.depositAppliedCents,
    owedCents: feeOwedCents({ status: r.status, amountCents: r.amountCents, depositAppliedCents: r.depositAppliedCents }),
    createdAt: r.createdAt.toISOString(),
    pay:
      d.kind === "payable"
        ? { kind: "payable", amountCents: d.amountCents, label: PORTAL_FEE_COPY.pay }
        : { kind: "unavailable", reason: d.reason, message: PORTAL_FEE_COPY.unavailable[d.reason] },
  };
}

// ── BC3 · «Pagar» un cargo por ausencia (C-AUS8, AUS-P) ─────────────────────────────────────────────────────────────

export type PortalFeePayFailure =
  | PortalFeePayUnavailable
  /** Cargo inexistente o de otra ficha: el mismo copy que `not-yours` (no se revela nada). */
  | "not-found"
  | "invalid"
  | "rate-limited"
  /** Replay de una hoja cuyo link ya se cerró (vencido, anulado, pagado). */
  | "closed"
  | "preference-failed"
  | "busy";

export type CreatePortalFeePaymentInTxResult =
  | {
      ok: true;
      chargeId: string;
      outcome: "replay" | "reuse" | "created";
      reusedFrom: "staff" | "portal" | null;
      status: string;
      /** Links del cargo anulados para reemplazar: el caller vence sus preferencias DESPUÉS del commit (M2). */
      cancelledChargeIds: string[];
    }
  | { ok: false; reason: PortalFeePayFailure };

type FeeLockRow = {
  id: string;
  bookingId: string;
  patientId: string;
  practitionerId: string;
  status: string;
  amountCents: number;
  depositAppliedCents: number;
  scheduledFor: Date;
  chargeViaMp: boolean;
  useClinicAccount: boolean;
};

/**
 * C-AUS8 «Pagar» del estado de cuenta, dentro de la tx del caller (GUC del tenant puesto). Solo el paciente con cuenta: la
 * clave es `portal:fee:<feeId>:<uuid de la hoja>` y el creador, su usuario.
 *
 * Locks (C-AUS6): `Booking FOR UPDATE` (el turno del cargo; el `bookingId` es identidad inmutable del cargo, así que leerlo
 * antes sin lock es seguro) → `BookingFee FOR UPDATE` → `OnlineCharge`. El mismo orden que marcar, cobrar, perdonar y el
 * webhook: una carrera con «Cobrar» de la recepción espera al turno y después ve el cargo PAID (`not-pending`).
 *
 * Pasos: clave → turno → cargo de la ficha → replay por la clave (ANTES de las reglas) → consultorio abierto →
 * cuenta que cobraría → `decidePortalFeePayment` → `reuse` devuelve ese link; `create` anula los vivos (motivo `manual`,
 * E10) y crea el LINK FREE con `feeId` (sin turno ni plan, `practitionerId` = el del cargo, monto = lo que se debe, 24 h,
 * como los links del portal: C-PP-M1). El guard de M33 vuelve a exigir cargo PENDING, misma ficha y profesional y monto ≤
 * lo que se debe.
 *
 * CF6b (C-PSM14, literal): el cargo se lee con LEFT JOIN a las DOS reglas y `COALESCE(r."chargeViaMp", pr."chargeViaMp",
 * false)`: el cargo de un turno de plan (`planRuleId` = la foto, `ruleId` NULL, C-PSM9) se paga por «Pagar» como uno suelto
 * (C-PSM9: «link vale como C-AUS8»). Con el JOIN interno de BC3 salía `not-found`. `FOR UPDATE OF f` bloquea solo el cargo
 * (el lado no anulable del outer join). El concepto sigue siendo `bookingFeeConcept` (fecha y hora, sin plan ni servicio,
 * C-PSM13) y el audit, solo ids y centavos.
 */
export async function createPortalFeePaymentInTx(
  tx: Tx,
  i: { tenantId: string; patientId: string; feeId: string; uuid: string; userId: string; now: Date }
): Promise<CreatePortalFeePaymentInTxResult> {
  let key: string;
  try {
    key = portalFeeIdempotencyKey(i.feeId, i.uuid);
  } catch {
    return { ok: false, reason: "invalid" };
  }

  // El turno del cargo, sin lock (identidad inmutable) y solo de ESTA ficha: un cargo ajeno sale como inexistente.
  const head = await tx.bookingFee.findFirst({
    where: { id: i.feeId, tenantId: i.tenantId, patientId: i.patientId },
    select: { bookingId: true },
  });
  if (!head) return { ok: false, reason: "not-found" };
  await tx.$queryRaw`SELECT "id" FROM "Booking" WHERE "id" = ${head.bookingId} AND "tenantId" = ${i.tenantId} FOR UPDATE`;
  const [fee] = await tx.$queryRaw<FeeLockRow[]>`
    SELECT f."id", f."bookingId", f."patientId", f."practitionerId", f."status", f."amountCents", f."depositAppliedCents",
           b."scheduledFor", COALESCE(r."chargeViaMp", pr."chargeViaMp", false) AS "chargeViaMp",
           COALESCE(p."useClinicAccount", false) AS "useClinicAccount"
      FROM "BookingFee" f
      JOIN "Booking" b ON b."id" = f."bookingId" AND b."tenantId" = f."tenantId"
      LEFT JOIN "AbsenceFeeRule" r ON r."id" = f."ruleId" AND r."tenantId" = f."tenantId"
      LEFT JOIN "PlanPolicyRule" pr ON pr."id" = f."planRuleId" AND pr."tenantId" = f."tenantId"
      LEFT JOIN "BookingPaymentPolicy" p ON p."tenantId" = f."tenantId"
     WHERE f."id" = ${i.feeId} AND f."tenantId" = ${i.tenantId} AND f."patientId" = ${i.patientId}
       FOR UPDATE OF f`;
  if (!fee || fee.patientId !== i.patientId) return { ok: false, reason: "not-found" };

  const prev = await tx.onlineCharge.findFirst({
    where: { tenantId: i.tenantId, idempotencyKey: key, origin: "LINK" },
    select: { id: true, status: true, feeId: true, patientId: true, createdByUserId: true },
  });
  if (prev) {
    // La key nace con el cargo adentro, pero se re-chequea todo: una fila de otra ficha o de otra persona no se devuelve.
    if (prev.feeId !== fee.id || prev.patientId !== i.patientId || prev.createdByUserId !== i.userId) return { ok: false, reason: "invalid" };
    return { ok: true, chargeId: prev.id, outcome: "replay", reusedFrom: null, status: prev.status, cancelledChargeIds: [] };
  }

  // Consultorio suspendido o cerrado → las superficies sin Actor no escriben (BO2-D), como el pago de un turno.
  const open = await surfacesOpenInTx(tx, i.tenantId, i.now);

  // La cuenta que cobraría (regla del turnero, sin la de la plataforma): la ACTIVE del profesional del cargo, o la del
  // consultorio con `useClinicAccount`. El guard de M18/M33 la vuelve a exigir ACTIVE, del consultorio y del profesional.
  const accounts = await tx.mpAccount.findMany({
    where: { tenantId: i.tenantId, status: "ACTIVE", OR: [{ practitionerId: fee.practitionerId }, { practitionerId: null }] },
    select: { id: true, kind: true, practitionerId: true },
  });
  const account =
    accounts.find((a) => a.practitionerId === fee.practitionerId) ??
    (fee.useClinicAccount ? accounts.find((a) => a.practitionerId == null) : undefined) ??
    null;

  const live = await tx.onlineCharge.findMany({
    where: { tenantId: i.tenantId, feeId: fee.id, status: { in: ["ACTIVE", "AUTHORIZED"] } },
    select: { id: true, status: true, idempotencyKey: true, amountCents: true, expiresAt: true },
  });
  const status = isBookingFeeStatus(fee.status) ? fee.status : "WAIVED";
  const decision = decidePortalFeePayment({
    now: i.now,
    connectMode: open ? mpConnectMode() : "off",
    accountActive: account != null,
    patientId: i.patientId,
    fee: {
      id: fee.id,
      patientId: fee.patientId,
      status,
      owedCents: feeOwedCents({ status, amountCents: Number(fee.amountCents), depositAppliedCents: Number(fee.depositAppliedCents) }),
      chargeViaMp: fee.chargeViaMp,
    },
    charges: live,
  });
  if (decision.kind === "unavailable") return { ok: false, reason: decision.reason === "not-yours" ? "not-found" : decision.reason };
  if (decision.link.action === "reuse") {
    return { ok: true, chargeId: decision.link.chargeId, outcome: "reuse", reusedFrom: decision.link.by, status: "ACTIVE", cancelledChargeIds: [] };
  }
  if (!account) return { ok: false, reason: "no-account" };

  const cancelledChargeIds: string[] = [];
  const nowIso = i.now.toISOString();
  if (decision.link.cancelChargeIds.length > 0) {
    // Solo ACTIVE del MISMO cargo (un AUTHORIZED ya cortó en la decisión). Motivo `manual` (E10: no se toca el CHECK de
    // motivos). Fechas en UTC explícito (`timestamp` sin zona), como el reemplazo de links de un turno.
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE "OnlineCharge"
         SET "status" = 'CANCELLED',
             "cancelledAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC'),
             "cancelledByUserId" = ${i.userId},
             "cancelReason" = ${PORTAL_REPLACED_LINK_REASON},
             "updatedAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC')
       WHERE "tenantId" = ${i.tenantId} AND "feeId" = ${fee.id} AND "origin" = 'LINK' AND "status" = 'ACTIVE'
         AND "id" = ANY(${decision.link.cancelChargeIds}::text[])
      RETURNING "id"`;
    cancelledChargeIds.push(...rows.map((r) => r.id));
  }

  const token = await newPaymentLinkToken();
  const created = await tx.onlineCharge.create({
    data: {
      tenantId: i.tenantId,
      origin: "LINK",
      kind: "FREE",
      mpAccountId: account.id,
      practitionerId: fee.practitionerId,
      patientId: i.patientId,
      feeId: fee.id,
      amountCents: decision.amountCents,
      concept: bookingFeeConcept(fee.scheduledFor),
      publicToken: token,
      expiresAt: portalLinkExpiresAt(i.now),
      idempotencyKey: key,
      createdByUserId: i.userId,
    },
    select: { id: true },
  });

  // Audit solo con ids y centavos (C-AUS8): sin concepto ni token.
  await auditInTx(tx, {
    tenantId: i.tenantId,
    actorId: i.userId,
    action: ONLINE_PAYMENTS_AUDIT.paymentLinkCreate,
    entity: "OnlineCharge",
    entityId: created.id,
    payload: {
      via: "portal",
      guest: false,
      purpose: "fee",
      kind: "FREE",
      amountCents: decision.amountCents,
      feeId: fee.id,
      bookingId: fee.bookingId,
      patientId: i.patientId,
      practitionerId: fee.practitionerId,
      accountKind: account.kind,
      replacedChargeIds: cancelledChargeIds,
    },
  });

  return { ok: true, chargeId: created.id, outcome: "created", reusedFrom: null, status: "ACTIVE", cancelledChargeIds };
}

const FeeStartSchema = z.object({
  feeId: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
  sheetUuid: z.string().uuid(),
});

export type StartPortalFeePaymentResult =
  | { ok: true; checkoutUrl: string; payUrl: string; chargeId: string }
  | { ok: false; reason: PortalFeePayFailure; message: string };

/** Copy de los rechazos de «Pagar» un cargo (los de la decisión vienen de `PORTAL_FEE_COPY.unavailable`). */
export const PORTAL_FEE_SERVER_COPY = {
  "not-found": PORTAL_FEE_COPY.unavailable["not-yours"],
  invalid: PORTAL_PAY_SERVER_COPY.invalid,
  "rate-limited": PORTAL_PAY_SERVER_COPY["rate-limited"],
  closed: PORTAL_PAY_SERVER_COPY.closed,
  "preference-failed": PORTAL_PAY_SERVER_COPY["preference-failed"],
  busy: "Hay otro pago de este cargo en marcha. Esperá un momento y volvé a intentarlo.",
} as const satisfies Record<Exclude<PortalFeePayFailure, PortalFeePayUnavailable>, string>;

export function portalFeePayFailureCopy(reason: PortalFeePayFailure): string {
  if (Object.prototype.hasOwnProperty.call(PORTAL_FEE_SERVER_COPY, reason)) {
    return PORTAL_FEE_SERVER_COPY[reason as keyof typeof PORTAL_FEE_SERVER_COPY];
  }
  return PORTAL_FEE_COPY.unavailable[reason as PortalFeePayUnavailable];
}

const failFee = (reason: PortalFeePayFailure): StartPortalFeePaymentResult => ({ ok: false, reason, message: portalFeePayFailureCopy(reason) });

/**
 * «Pagar» un cargo por ausencia desde el estado de cuenta del portal (C-AUS8). Molde de `startPortalBookingPayment`:
 * zod → `requirePortalPatient(slug)` (solo el paciente con cuenta: el estado de cuenta es del portal) → rate limit por ficha
 * (el MISMO cupo que pagar un turno o el plan, `PAY_RATE`) → tx de `createPortalFeePaymentInTx` → DESPUÉS del commit:
 * vencer las preferencias de lo anulado (M2) → abrir la preferencia del link (idempotente). Nunca tira por un rechazo.
 */
export async function startPortalFeePayment(
  slug: string,
  raw: { feeId: string; sheetUuid: string },
  now: Date = new Date()
): Promise<StartPortalFeePaymentResult> {
  const parsed = FeeStartSchema.safeParse(raw);
  if (!parsed.success) return failFee("invalid");
  const input = parsed.data;

  const ref = await requirePortalPatient(slug);
  if (!ref) return failFee("not-found");
  const { tenantId, patientId, userId } = ref;

  const rl = await rateLimit(`portal-pay:${tenantId}:${patientId}`, PAY_RATE);
  if (!rl.ok) return failFee("rate-limited");

  const run = () =>
    runWithRls(tenantId, (tx) =>
      createPortalFeePaymentInTx(tx, { tenantId, patientId, feeId: input.feeId, uuid: input.sheetUuid, userId, now })
    );

  let r: CreatePortalFeePaymentInTxResult;
  try {
    r = await run();
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      // Doble envío de la MISMA hoja: el segundo espera el lock del turno y ve la fila del primero en el replay, así que esto
      // casi no pasa. Como en el pago del turno, NO se decide por `e.meta.target`: se re-lee por la key de ESTA hoja. Si no
      // está, el P2002 vino del único «un link vivo por cargo»: otro pago del cargo está en marcha.
      const key = portalFeeIdempotencyKey(input.feeId, input.sheetUuid);
      const prev = await runWithRls(tenantId, (tx) =>
        tx.onlineCharge.findFirst({
          where: { tenantId, idempotencyKey: key, origin: "LINK" },
          select: { id: true, status: true, feeId: true, patientId: true, createdByUserId: true },
        })
      );
      if (!prev || prev.feeId !== input.feeId || prev.patientId !== patientId || prev.createdByUserId !== userId) return failFee("busy");
      r = { ok: true, chargeId: prev.id, outcome: "replay", reusedFrom: null, status: prev.status, cancelledChargeIds: [] };
    } else {
      throw e;
    }
  }
  if (!r.ok) {
    logger.info("portal.fee_pay.rejected", { tenantId, feeId: input.feeId, reason: r.reason });
    return failFee(r.reason);
  }

  // M2: después del commit, vencer las preferencias de lo anulado (el link automático vencido o uno del portal viejo).
  if (r.cancelledChargeIds.length > 0) await expirePreferencesBestEffort(tenantId, r.cancelledChargeIds);

  if (r.status !== "ACTIVE") return failFee("closed");
  const pref = await openPaymentLinkPreference({ tenantId, chargeId: r.chargeId });
  if (!pref.ok) return failFee("preference-failed");
  const token = await runWithRls(tenantId, (tx) =>
    tx.onlineCharge.findFirst({ where: { id: r.chargeId, tenantId }, select: { publicToken: true } })
  );
  return {
    ok: true,
    checkoutUrl: pref.checkoutUrl,
    payUrl: token?.publicToken ? paymentLinkUrl(token.publicToken) : "",
    chargeId: r.chargeId,
  };
}

/** Entrada de la page `/portal/c/<slug>/pagos`. null → 404 (como un consultorio ajeno). */
export async function getPortalPayments(slug: string): Promise<PortalPaymentsDTO | null> {
  const ref = await requirePortalPatient(slug);
  if (!ref) return null;
  return loadPortalPayments(ref);
}

