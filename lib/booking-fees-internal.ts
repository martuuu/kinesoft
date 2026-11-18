import "server-only";
import { Prisma, type BookingStatus } from "@prisma/client";
import { prismaService } from "@/lib/db";
import type { DbClient } from "@/lib/rls";
import { auditInTx } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { mpConnectMode } from "@/lib/env";
import { sendEmail } from "@/lib/email";
// Registra el sink de EmailLog (cada emisor lo importa junto con `sendEmail`, `lib/email/log.ts`).
import "@/lib/email/log";
import { plain, type EmailClinicBrand } from "@/lib/email/templates";
import { bookingFeePatientEmail } from "@/lib/email/templates-fees";
import { MEMBER_ACCESS_SELECT, canCollectCopago, capabilitiesForMembership, type Capability } from "@/lib/capabilities";
import { canonicalUrl } from "@/lib/booking-patient-notify-internal";
import { bookingFeeConcept } from "@/lib/booking-fee-message-logic";
import { absenceRuleAtInTx, effectiveCancelMinMinutesSql } from "@/lib/booking-policy-internal";
import { absenceRuleVersions } from "@/lib/booking-policy-logic";
import {
  FEE_LINK_TTL_DAYS,
  bookingFeeEligibility,
  canDecideFee,
  canGenerateFeeLater,
  collectManualPatch,
  copagoCollectedByHand,
  feeOwedCents,
  feePromptOf,
  feeQuoteStillValid,
  feeReactivateDecision,
  feeWaiveDecision,
  isLateCancel,
  quoteAbsenceFee,
  uncollectPatch,
  waivePatch,
  type AbsenceFeeQuote,
} from "@/lib/absence-fee-logic";
import { quotePlanAbsenceFee, type PlanFeeBase } from "@/lib/plan-policy-logic";
import { isPlanFeeKind, type PlanFeeRule } from "@/lib/plan-policy-types";
import { closedAtOf, feeCapableSource, isCancelSource } from "@/lib/booking-close-logic";
import {
  BOOKING_FEE_AUDIT,
  BOOKING_FEE_COPY,
  BOOKING_FEE_MIN_CENTS,
  FEE_COLLECT_MODAL_MAX,
  bookingFeeDbError,
  bookingFeeIdempotencyKey,
  feeLinkIdempotencyKey,
  isBookingFeeKind,
  isBookingFeeOrigin,
  isBookingFeePaidVia,
  isBookingFeeStatus,
  isBookingFeeWaiveReason,
  type BookingFeeAuditPayload,
  type BookingFeeDbError,
  type BookingFeeErrorCode,
  type BookingFeeKind,
  type BookingFeeOrigin,
  type BookingFeePaidVia,
  type BookingFeeStatus,
  type BookingFeeWaiveReason,
  type FeeCollectInput,
  type FeeGenerateInput,
  type FeeResendInput,
  type FeeTransitionInput,
  type PatientFeeDue,
} from "@/lib/booking-fees-types";
import { effectiveBookingSql, effectiveKindSql, planChargeCreditableSql } from "@/lib/online-charge-effective-sql";
import { ONLINE_PAYMENTS_AUDIT } from "@/lib/online-payments-types";
import { newPaymentLinkToken, openPaymentLinkPreference, paymentLinkUrl } from "@/lib/payment-links-internal";
import { expirePreferencesBestEffort } from "@/lib/mp-connect/account-client";
import { afterBookingsCommitted } from "@/lib/booking-events-internal";
import { mpAppUrl } from "@/lib/mp-connect/http";
import { clinicPayments } from "@/lib/portal-paths";
import { isSiteSlugShape, siteLogoUrl } from "@/lib/clinic-site-logic";
import { RESERVED_SLUGS } from "@/lib/onboarding-logic";
import { toArMobileE164 } from "@/lib/phone-e164";
import { PAYMENT_METHODS, type PaymentMethod } from "@/lib/payment-method";

/**
 * BC3 W2 · AUS-FEE (M33 `bc_cargos_ausencia`, ADR-048; `wip-20/bc-design-aus.md` C-AUS1/2/5/6/7/8/9) · núcleo del CARGO
 * POR AUSENCIA (`BookingFee`): cotizar, crear (con su link de MP), perdonar al reactivar, cobrar / anular / perdonar a mano,
 * generar después, reenviar el link, «Debe $X» y las vistas. La regla pura vive en `lib/absence-fee-logic.ts` (AUS-K); acá
 * solo el SQL, los locks y el después del commit. Lo usan `lib/booking-fees.ts` ("use server"), `lib/bookings*.ts`
 * (AUS-BK: `feePrompt`, «Cobrar», reactivar), el portal (AUS-PORT: «Cancelar igual») y el estado de cuenta (AUS-P).
 *
 * Contratos que se cumplen ACÁ:
 *  - **Locks (C-AUS6):** `Booking FOR UPDATE` → `BookingFee FOR UPDATE` → `OnlineCharge`, siempre. Los `*InTx` que reciben
 *    un turno ya bloqueado lo dicen; las acciones (`*FeeInTx` de abajo) toman el turno ellas. Nada de red adentro: la
 *    preferencia de MP, el vencimiento de las viejas y el mail van en `afterFeeCommitted`, DESPUÉS del commit.
 *  - **Plata (C-AUS5):** nunca toca `copagoCents`, `paymentStatus`, `copagoPaidAt` ni el saldo del plan. La plata del cargo
 *    la cuentan Caja / Ingresos / Reportes por el fragmento único de `lib/caja-collected-sql.ts` (AUS-$).
 *  - **Lo pagado de antemano (C-AUS2 / E8 / AUS-K-H6):** `OnlineCharge` PAID del turno EFECTIVO con efecto DEPOSIT o FULL,
 *    SIN asignaciones del plan (no se leen) y SIN los cobros con reintegro pedido o parcial (`planChargeCreditableSql`):
 *    esa plata está volviendo y no puede «cubrir» una multa.
 *  - **PHI (C-AUS8):** audits, concepto del link, mail y logs llevan solo ids, centavos y la fecha del turno.
 *  - **Aislamiento:** `tenantId` A MANO en cada where (en prod la conexión tiene BYPASSRLS). `tx` = `runWithRls` o
 *    `prismaService` (portal invitado). Fechas a la base en UTC explícito.
 *  - **Errores de la base:** un error dentro de la tx la deja abortada en Postgres, así que no se «devuelve»: se tira como
 *    `BookingFeeWriteError` (con el copy ya mapeado por `bookingFeeDbError`) y el caller lo traduce FUERA de la tx con
 *    `bookingFeeWriteErrorOf(e)`.
 */

type Tx = DbClient;

const DAY_MS = 24 * 60 * 60 * 1000;
const utc = (d: Date) => Prisma.sql`(${d.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;

// ─── Errores ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Un error de la base de M33 ya mapeado a copy (la tx quedó abortada: el caller la deja caer). */
export class BookingFeeWriteError extends Error {
  constructor(public readonly failure: BookingFeeDbError) {
    super(failure.code);
    this.name = "BookingFeeWriteError";
  }
}

function prismaCodeOf(e: unknown): { code: string | null; message: string; target: string | readonly string[] | null } {
  const message = e instanceof Error ? e.message : String(e ?? "");
  let code: string | null = null;
  let target: string | readonly string[] | null = null;
  if (e instanceof Prisma.PrismaClientKnownRequestError) {
    const meta = e.meta as { code?: unknown; target?: unknown } | undefined;
    code = typeof meta?.code === "string" ? meta.code : e.code;
    target = Array.isArray(meta?.target) || typeof meta?.target === "string" ? (meta.target as string | string[]) : null;
  }
  if (!code || code === "P2010") {
    const m = /SQLSTATE[: ]+([0-9A-Z]{5})|code: "([0-9A-Z]{5})"|Code: `([0-9A-Z]{5})`/.exec(message);
    code = m?.[1] ?? m?.[2] ?? m?.[3] ?? code;
  }
  return { code, message, target };
}

/**
 * Lo que se le muestra al usuario por un error del cargo: un `BookingFeeWriteError` tal cual, o un error crudo de M33
 * (P0001 de los guards, 23505 de los únicos, 23514, 23503) mapeado con `bookingFeeDbError`. null = no es del cargo.
 */
export function bookingFeeWriteErrorOf(e: unknown): BookingFeeDbError | null {
  if (e instanceof BookingFeeWriteError) return e.failure;
  return bookingFeeDbError(prismaCodeOf(e));
}

/** Corre una escritura y convierte un error de M33 en `BookingFeeWriteError` (la tx igual queda abortada). */
async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const mapped = bookingFeeDbError(prismaCodeOf(e));
    if (mapped) throw new BookingFeeWriteError(mapped);
    throw e;
  }
}

export type FeeFailure = { code: BookingFeeErrorCode; error: string; quote?: FeeGenerateQuote };
const failure = (code: BookingFeeErrorCode, error?: string): FeeFailure => ({ code, error: error ?? (BOOKING_FEE_COPY[code] as string) });

// ─── Hechos del turno y cotización (C-AUS1/2/3) ─────────────────────────────────────────────────────────────────────

export type FeeBookingFacts = {
  id: string;
  patientId: string | null;
  practitionerId: string;
  serviceId: string;
  programId: string | null;
  roomId: string | null;
  status: BookingStatus;
  createdAt: Date;
  scheduledFor: Date;
  cancelledAt: Date | null;
  noShowAt: Date | null;
  cancelSource: string | null;
  patientCancelRequestedAt: Date | null;
  patientReplyFor: Date | null;
  /** Lo pagado de antemano (C-AUS2, sin asignaciones del plan ni cobros con reintegro pedido o parcial). */
  prepaidCents: number;
  /** Plazo efectivo para cancelar del profesional (COALESCE con el consultorio). null = sin plazo. */
  cancelMinMinutes: number | null;
  /** Escalera de `lib/copago.ts` sin overrides: profesional → «Particular» → servicio. */
  particularQuoteCents: number | null;
  /** Huella de una reserva del turnero que nunca se pagó (AUS-K-H2): no pudo estar CONFIRMED. */
  unpaidPublicHold: boolean;
  /**
   * CZ (ZA-5): el copago del turno se cobró A MANO (`copagoCollectedByHand`: PAID y no el pagado total online). Escalares
   * de la misma fila (+0 sentencias): la pregunta del cierre (`feePromptOf(…, { copagoCollected })`) y la de «Generar
   * cargo» suman «El copago ya está cobrado.».
   */
  copagoCollected: boolean;
  /**
   * CF6b (C-PSM8, PSM-K1-H4 / D-K1-2): la cuota del turno ya está paga (`paymentStatus = 'PAID'`, con cualquier medio:
   * a mano o cubierta con el crédito del plan, que es MERCADO_PAGO sin quién cobró y por eso `copagoCollected` da false).
   * En un turno de plan la pregunta suma «La sesión ya está paga: queda para el turno que la reemplace.»
   * (`feePromptOf(…, { sessionPaid })`). Escalar de la misma fila (+0).
   */
  sessionPaid: boolean;
  /**
   * CF6b (C-PSM8 / D-CF6-B8): la FOTO del plan del turno (`TreatmentProgram.planRuleId` → `PlanPolicyRule`, solo la parte
   * multa). null = turno suelto o plan sin foto (planes de antes de M38: nunca cobran). Viene en la MISMA sentencia de los
   * hechos (C-PSM15: cerrar un turno de plan con cargo posible es +2 = lock + hechos; la regla viene en los hechos).
   */
  planRule: PlanFeeRule | null;
  /** CF6b (C-PSM8 / D-CF6-B7): la base del % de la multa del plan. Sin `programId`, `planHasPrice` false y cuota null. */
  planFeeBase: PlanFeeBase;
  liveFee: { id: string; status: BookingFeeStatus; paidVia: BookingFeePaidVia | null } | null;
};

type FactsRow = Omit<
  FeeBookingFacts,
  "liveFee" | "prepaidCents" | "particularQuoteCents" | "cancelMinMinutes" | "copagoCollected" | "sessionPaid" | "planRule" | "planFeeBase"
> & {
  paymentStatus: string;
  copagoPaymentMethod: string | null;
  copagoCollectedById: string | null;
  prepaidCents: number | bigint | null;
  cancelMinMinutes: number | null;
  particularQuoteCents: number | null;
  planRuleId: string | null;
  planHasPrice: boolean | null;
  sessionPriceCents: number | null;
  planFeeKind: string | null;
  planFeeFixedCents: number | null;
  planFeePercentBps: number | null;
  planFeeOnNoShow: boolean | null;
  planFeeOnLateCancel: boolean | null;
  planChargeViaMp: boolean | null;
  liveFeeId: string | null;
  liveFeeStatus: string | null;
  liveFeePaidVia: string | null;
};

/**
 * La foto del plan como `PlanFeeRule`. Un `feeKind` fuera del CHECK (no debería existir: lo valida M38) se lee como NONE:
 * fail-closed hacia el paciente (sin cargo), igual que la multa por turno sin regla.
 */
function planFeeRuleOf(r: FactsRow): PlanFeeRule | null {
  if (!r.programId || !r.planRuleId) return null;
  return {
    id: r.planRuleId,
    feeKind: isPlanFeeKind(r.planFeeKind) ? r.planFeeKind : "NONE",
    feeFixedCents: r.planFeeFixedCents == null ? null : Number(r.planFeeFixedCents),
    feePercentBps: r.planFeePercentBps == null ? null : Number(r.planFeePercentBps),
    feeOnNoShow: r.planFeeOnNoShow === true,
    feeOnLateCancel: r.planFeeOnLateCancel === true,
    chargeViaMp: r.planChargeViaMp === true,
  };
}

/**
 * UNA sentencia: el turno, lo pagado de antemano, el plazo efectivo, el precio particular, el cargo vivo y la huella de
 * reserva impaga. Sin lock (el caller ya tiene el turno si va a escribir). Los subselects van por índice
 * (`OnlineCharge_bookingId_idx` / `_imputedBookingId_idx`, `BookingFee_bookingId_live_key`).
 *
 * CF6b (C-PSM8 / C-PSM15): en la MISMA sentencia, la foto del plan del turno (`TreatmentProgram.planRuleId` → la versión
 * de `PlanPolicyRule`), si el plan tiene precio (`pricingMode`) y la cuota de la sesión (`COALESCE(Session.priceCents,
 * pricePerSessionCents)`). Tres LEFT JOIN por clave primaria; un turno suelto los trae en NULL. No toma ningún lock del
 * plan (C-PSM12: el cargo de un turno de plan no mueve asignaciones). `Session` no tiene `tenantId`: se ata por el
 * `programId` del turno, que ya está atado al consultorio por el JOIN del plan.
 */
export async function loadFeeFactsInTx(tx: Tx, tenantId: string, bookingId: string): Promise<FeeBookingFacts | null> {
  const rows = await tx.$queryRaw<FactsRow[]>`
    SELECT b."id", b."patientId", b."practitionerId", b."serviceId", b."programId", b."roomId", b."status"::text AS "status",
           b."createdAt", b."scheduledFor", b."cancelledAt", b."noShowAt", b."cancelSource",
           b."patientCancelRequestedAt", b."patientReplyFor",
           b."paymentStatus"::text AS "paymentStatus", b."copagoPaymentMethod"::text AS "copagoPaymentMethod", b."copagoCollectedById",
           (SELECT COALESCE(SUM(c."amountCents"), 0)::int FROM "OnlineCharge" c
             WHERE c."tenantId" = b."tenantId" AND c."status" = 'PAID'
               AND ${effectiveBookingSql("c", Prisma.sql`b."id"`)}
               AND (${effectiveKindSql("c", "DEPOSIT")} OR ${effectiveKindSql("c", "FULL")})
               AND ${planChargeCreditableSql("c")}) AS "prepaidCents",
           ${effectiveCancelMinMinutesSql({ tenantId: Prisma.sql`b."tenantId"`, practitionerId: Prisma.sql`b."practitionerId"` })} AS "cancelMinMinutes",
           COALESCE(
             (SELECT ps."priceCents" FROM "PractitionerService" ps
               WHERE ps."tenantId" = b."tenantId" AND ps."practitionerId" = b."practitionerId" AND ps."serviceId" = b."serviceId"),
             (SELECT i."copagoCents" FROM "Insurer" i WHERE i."tenantId" = b."tenantId" AND i."isParticular" LIMIT 1),
             (SELECT s."priceCents" FROM "Service" s WHERE s."id" = b."serviceId" AND s."tenantId" = b."tenantId")
           ) AS "particularQuoteCents",
           (EXISTS (SELECT 1 FROM "OnlineCharge" t WHERE t."tenantId" = b."tenantId" AND t."bookingId" = b."id" AND t."origin" = 'TURNERO')
            AND NOT EXISTS (SELECT 1 FROM "OnlineCharge" t WHERE t."tenantId" = b."tenantId" AND t."bookingId" = b."id"
                             AND t."origin" = 'TURNERO' AND t."status" IN ('PAID', 'REFUNDED'))) AS "unpaidPublicHold",
           -- W2-REV-2 (INT-W2, default hasta que decida Martin; W0-REV-6): la foto rige solo con el plan VIVO (ACTIVE o
           -- PAUSED, sin archivar). Un plan cancelado, terminado o archivado «dejando los turnos» da none/plan: sin pregunta,
           -- sin cargo, sin «Generar cargo» y sin el aviso del portal (planNoticeOf lee estos mismos hechos). +0 sentencias.
           CASE WHEN p."archivedAt" IS NULL AND p."status" IN ('ACTIVE', 'PAUSED') THEN p."planRuleId" END AS "planRuleId",
           (p."pricingMode" IS NOT NULL) AS "planHasPrice",
           COALESCE(s."priceCents", p."pricePerSessionCents") AS "sessionPriceCents",
           pr."feeKind" AS "planFeeKind", pr."feeFixedCents" AS "planFeeFixedCents", pr."feePercentBps" AS "planFeePercentBps",
           pr."feeOnNoShow" AS "planFeeOnNoShow", pr."feeOnLateCancel" AS "planFeeOnLateCancel", pr."chargeViaMp" AS "planChargeViaMp",
           lf."id" AS "liveFeeId", lf."status" AS "liveFeeStatus", lf."paidVia" AS "liveFeePaidVia"
      FROM "Booking" b
      LEFT JOIN "TreatmentProgram" p ON p."id" = b."programId" AND p."tenantId" = b."tenantId"
      LEFT JOIN "PlanPolicyRule" pr ON pr."id" = p."planRuleId" AND pr."tenantId" = p."tenantId"
      LEFT JOIN "Session" s ON s."id" = b."sessionId" AND s."programId" = p."id"
      LEFT JOIN LATERAL (
        SELECT f."id", f."status", f."paidVia" FROM "BookingFee" f
         WHERE f."tenantId" = b."tenantId" AND f."bookingId" = b."id" AND f."status" IN ('PENDING', 'PAID')
         LIMIT 1
      ) lf ON true
     WHERE b."id" = ${bookingId} AND b."tenantId" = ${tenantId}`;
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id,
    patientId: r.patientId,
    practitionerId: r.practitionerId,
    serviceId: r.serviceId,
    programId: r.programId,
    roomId: r.roomId,
    status: r.status,
    createdAt: r.createdAt,
    scheduledFor: r.scheduledFor,
    cancelledAt: r.cancelledAt,
    noShowAt: r.noShowAt,
    cancelSource: r.cancelSource,
    patientCancelRequestedAt: r.patientCancelRequestedAt,
    patientReplyFor: r.patientReplyFor,
    prepaidCents: Number(r.prepaidCents ?? 0),
    cancelMinMinutes: r.cancelMinMinutes == null ? null : Number(r.cancelMinMinutes),
    particularQuoteCents: r.particularQuoteCents == null ? null : Number(r.particularQuoteCents),
    unpaidPublicHold: r.unpaidPublicHold === true,
    copagoCollected: copagoCollectedByHand(r),
    sessionPaid: r.paymentStatus === "PAID",
    planRule: planFeeRuleOf(r),
    planFeeBase: {
      planHasPrice: r.programId != null && r.planHasPrice === true,
      sessionPriceCents: r.sessionPriceCents == null ? null : Number(r.sessionPriceCents),
      particularQuoteCents: r.particularQuoteCents == null ? null : Number(r.particularQuoteCents),
    },
    liveFee:
      r.liveFeeId && isBookingFeeStatus(r.liveFeeStatus)
        ? { id: r.liveFeeId, status: r.liveFeeStatus, paidVia: isBookingFeePaidVia(r.liveFeePaidVia) ? r.liveFeePaidVia : null }
        : null,
  };
}

export type FeeQuoteNone = { kind: "none"; reason: "on-time" | "not-found" };
export type FeeQuoteResult = { quote: AbsenceFeeQuote | FeeQuoteNone; facts: FeeBookingFacts | null };
export type FeeQuote = Extract<AbsenceFeeQuote, { kind: "fee" }>;

/**
 * La cotización de un cierre (C-AUS1/2/3): 1 sentencia de hechos + 1 de la regla (`absenceRuleAtInTx`) solo si el turno es
 * elegible. `fromStatus` = el estado ANTES del cierre (el guard de M33 y E9 exigen CONFIRMED).
 * CF6b (C-PSM8 / C-PSM15): un turno de plan cotiza SOLO por la foto que ya trajeron los hechos (`quotePlanAbsenceFee`):
 * 1 sentencia en total, con foto o sin ella. Sin foto → `{ none, "plan" }` (planes de antes de M38).
 *  - `late: "check"` (default): para LATE_CANCEL decide «tarde» con el plazo efectivo y `cancelledAt ?? now` (E13);
 *    a tiempo → `{ kind: "none", reason: "on-time" }`.
 *  - `late: "assume"`: el caller ya sabe que es tarde (el portal con el reprogramado tarde A1).
 */
export async function quoteFeeInTx(
  tx: Tx,
  o: {
    tenantId: string;
    bookingId: string;
    kind: BookingFeeKind;
    fromStatus: BookingStatus;
    now: Date;
    late?: "check" | "assume";
    cancelledAt?: Date;
  }
): Promise<FeeQuoteResult> {
  const facts = await loadFeeFactsInTx(tx, o.tenantId, o.bookingId);
  if (!facts) return { quote: { kind: "none", reason: "not-found" }, facts: null };
  return { quote: await quoteFromFactsInTx(tx, o, facts), facts };
}

async function quoteFromFactsInTx(
  tx: Tx,
  o: { tenantId: string; kind: BookingFeeKind; fromStatus: BookingStatus; now: Date; late?: "check" | "assume"; cancelledAt?: Date },
  facts: FeeBookingFacts
): Promise<AbsenceFeeQuote | FeeQuoteNone> {
  const ineligible = bookingFeeEligibility({
    fromStatus: o.fromStatus,
    programId: facts.programId,
    patientId: facts.patientId,
    planRuleId: facts.planRule?.id ?? null,
  });
  if (ineligible) return { kind: "none", reason: ineligible };
  // «Tarde» es la misma regla para el turno suelto y el de plan (C-AUS3 / E13, C-PSM8): el plazo efectivo del profesional
  // del turno, con `cancelledAt` real (o ahora).
  if (o.kind === "LATE_CANCEL" && (o.late ?? "check") === "check") {
    const late = isLateCancel({
      scheduledFor: facts.scheduledFor,
      cancelledAt: o.cancelledAt ?? o.now,
      patientCancelRequestedAt: facts.patientCancelRequestedAt,
      patientReplyFor: facts.patientReplyFor,
      windowMinutes: facts.cancelMinMinutes,
    });
    if (!late) return { kind: "none", reason: "on-time" };
  }
  if (facts.programId != null) {
    // C-PSM8 / D-CF6-B8: en un turno de plan rige SOLO la foto (ni la regla de hoy ni la multa por turno: 0 sentencias
    // más). D-CF6-B9: lo pagado de antemano no se aplica (`prepaidCents = 0`; sigue contando en el saldo del plan).
    return quotePlanAbsenceFee({
      kind: o.kind,
      booking: { fromStatus: o.fromStatus, programId: facts.programId, patientId: facts.patientId },
      planRule: facts.planRule,
      base: facts.planFeeBase,
    });
  }
  const r = await absenceRuleAtInTx(tx, o.tenantId, { practitionerId: facts.practitionerId, at: facts.createdAt, now: o.now });
  return quoteAbsenceFee({
    kind: o.kind,
    booking: { fromStatus: o.fromStatus, programId: facts.programId, patientId: facts.patientId, createdAt: facts.createdAt },
    practitionerId: facts.practitionerId,
    versions: absenceRuleVersions(r),
    now: o.now,
    particularQuoteCents: facts.particularQuoteCents,
    prepaidCents: facts.prepaidCents,
  });
}

// ─── Crear el cargo y su link (C-AUS2/8) ────────────────────────────────────────────────────────────────────────────

/** Lo que `afterFeeCommitted` hace después del commit (sin red adentro de la tx). */
export type FeeAfterCommit = {
  tenantId: string;
  feeId: string;
  /** Link nuevo del cargo (ACTIVE sin preferencia): se abre la preferencia. */
  linkChargeId: string | null;
  /** Links que se anularon en la tx: se vencen sus preferencias (best effort). */
  cancelledChargeIds: string[];
  /** Mandar el mail del cargo al paciente (si tiene email). */
  mail: boolean;
  /**
   * El turno del cargo para el evento realtime + invalidar `bookingDays`/`dashboard` (`afterBookingsCommitted`, sin `by`:
   * sin push). Lo ponen las ACCIONES del cargo (cobrar a mano cambia Caja/Ingresos; Recepción refresca «Debe $X»). Los
   * `*InTx` que corren dentro del cierre de un turno (AUS-BK, AUS-PORT) lo dejan vacío: ese caller ya emite el suyo.
   */
  bookingRef?: { bookingId: string; practitionerId: string; scheduledFor: Date; roomId: string | null } | null;
};

export type CreatedFee = {
  id: string;
  status: BookingFeeStatus;
  amountCents: number;
  depositAppliedCents: number;
  owedCents: number;
  updatedAt: Date;
};

export type CreateFeeOutcome = {
  kind: "created" | "replay";
  fee: CreatedFee;
  linkChargeId: string | null;
  after: FeeAfterCommit;
};

const FEE_SELECT = {
  id: true,
  bookingId: true,
  status: true,
  amountCents: true,
  depositAppliedCents: true,
  updatedAt: true,
} satisfies Prisma.BookingFeeSelect;

function createdFeeOf(f: Prisma.BookingFeeGetPayload<{ select: typeof FEE_SELECT }>): CreatedFee {
  const status: BookingFeeStatus = isBookingFeeStatus(f.status) ? f.status : "PENDING";
  return {
    id: f.id,
    status,
    amountCents: f.amountCents,
    depositAppliedCents: f.depositAppliedCents,
    owedCents: feeOwedCents({ status, amountCents: f.amountCents, depositAppliedCents: f.depositAppliedCents }),
    updatedAt: f.updatedAt,
  };
}

function auditPayload(p: BookingFeeAuditPayload): Record<string, unknown> {
  // Copia campo por campo (el tipo es cerrado: solo ids y centavos, C-AUS8); sin `undefined` en el JSON.
  return Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined));
}

/**
 * Crea el cargo de un turno YA cerrado con ese motivo (el guard de M33 lo exige) y con el turno `FOR UPDATE` (C-AUS6).
 * Escribe el cargo (nace PENDING, o PAID por lo pagado de antemano), el audit `booking_fee.generate` (entityId = cargo) y,
 * si corresponde (C-AUS8: MP prendido, cuenta ACTIVE, `chargeViaMp`, diferencia ≥ $1), el LINK FREE con `feeId`
 * (`fee:<feeId>:auto`, 7 días, concepto sin PHI). Mismo nonce → `replay` (sin escribir nada).
 *
 * `createdByUserId`: quien marcó / el usuario del paciente / `PORTAL_GUEST_CREATOR` (también en el link). `actorUserId`:
 * el actor del audit (null = el invitado del link de gestión). `booking` (opcional): patientId / practitionerId /
 * scheduledFor ya leídos (los `facts` de `quoteFeeInTx`); sin eso se leen (+1 sentencia).
 * Tira `BookingFeeWriteError` ante un error de la base (p. ej. `alreadyLive`).
 */
export async function createFeeInTx(
  tx: Tx,
  o: {
    tenantId: string;
    bookingId: string;
    quote: FeeQuote;
    origin: BookingFeeOrigin;
    createdByUserId: string;
    actorUserId: string | null;
    idempotencyNonce: string;
    now: Date;
    booking?: { patientId: string | null; practitionerId: string; scheduledFor: Date };
  }
): Promise<CreateFeeOutcome> {
  // C-PSM8: el paciente no cancela turnos de plan desde la app (C-AUS4): el cargo de un turno de plan nace del staff
  // (STAFF al marcar, STAFF_LATER al generarlo después). Defensa en profundidad: hoy el portal no cotiza turnos de plan
  // (`portal-booking-cancel-internal.ts`, `b.programId == null`), y si algún día lo hiciera no escribe un cargo.
  if (o.quote.scope === "plan" && o.origin !== "STAFF" && o.origin !== "STAFF_LATER") throw new BookingFeeWriteError(failure("invalid"));
  const key = bookingFeeIdempotencyKey(o.origin, o.bookingId, o.idempotencyNonce);
  const prev = await tx.bookingFee.findFirst({ where: { tenantId: o.tenantId, idempotencyKey: key }, select: FEE_SELECT });
  if (prev) {
    if (prev.bookingId !== o.bookingId) throw new BookingFeeWriteError(failure("invalid"));
    return {
      kind: "replay",
      fee: createdFeeOf(prev),
      linkChargeId: null,
      after: { tenantId: o.tenantId, feeId: prev.id, linkChargeId: null, cancelledChargeIds: [], mail: false },
    };
  }
  const b =
    o.booking ??
    (await tx.booking.findFirst({
      where: { id: o.bookingId, tenantId: o.tenantId },
      select: { patientId: true, practitionerId: true, scheduledFor: true },
    }));
  if (!b || !b.patientId) throw new BookingFeeWriteError(failure("stale"));
  const q = o.quote;
  const created = await guarded(() =>
    tx.bookingFee.create({
      data: {
        tenantId: o.tenantId,
        bookingId: o.bookingId,
        patientId: b.patientId as string,
        practitionerId: b.practitionerId,
        kind: q.feeKind,
        // CF6b (C-PSM9 / M38 `BookingFee_rule_source_check`): exactamente una regla. Turno suelto: la versión de
        // `AbsenceFeeRule`; turno de plan: la foto (`planRuleId`), `ruleId` NULL, `depositAppliedCents` 0 y PENDING (lo
        // exige `booking_fee_guard`; un error vuelve mapeado por `bookingFeeDbError`).
        ruleId: q.ruleId,
        planRuleId: q.planRuleId,
        amountCents: q.quoteCents,
        depositAppliedCents: q.depositAppliedCents,
        status: q.status,
        origin: o.origin,
        idempotencyKey: key,
        createdByUserId: o.createdByUserId,
        paidAt: q.status === "PAID" ? o.now : null,
        paidVia: q.paidVia,
      },
      select: FEE_SELECT,
    })
  );
  const fee = createdFeeOf(created);

  let linkChargeId: string | null = null;
  if (q.chargeViaMp && fee.status === "PENDING" && fee.owedCents >= BOOKING_FEE_MIN_CENTS) {
    const link = await insertFeeLinkInTx(tx, {
      tenantId: o.tenantId,
      feeId: fee.id,
      patientId: b.patientId,
      practitionerId: b.practitionerId,
      amountCents: fee.owedCents,
      scheduledFor: b.scheduledFor,
      idempotencyKey: feeLinkIdempotencyKey(fee.id),
      createdByUserId: o.createdByUserId,
      now: o.now,
    });
    if (link.kind === "created") linkChargeId = link.chargeId;
  }

  await auditInTx(tx, {
    tenantId: o.tenantId,
    actorId: o.actorUserId ?? undefined,
    action: BOOKING_FEE_AUDIT.generate,
    entity: "BookingFee",
    entityId: fee.id,
    payload: auditPayload({
      feeId: fee.id,
      bookingId: o.bookingId,
      kind: q.feeKind,
      origin: o.origin,
      // Turno suelto: el payload de BC3 al carácter (sin `planRuleId`). Turno de plan: la foto, sin `ruleId`.
      ruleId: q.ruleId ?? undefined,
      planRuleId: q.planRuleId ?? undefined,
      amountCents: q.quoteCents,
      depositAppliedCents: q.depositAppliedCents,
      owedCents: fee.owedCents,
      chargeId: linkChargeId ?? undefined,
    }),
  });

  return {
    kind: "created",
    fee,
    linkChargeId,
    after: { tenantId: o.tenantId, feeId: fee.id, linkChargeId, cancelledChargeIds: [], mail: true },
  };
}

type LinkInsertOutcome = { kind: "created"; chargeId: string; expiresAt: Date } | { kind: "skipped"; reason: "mp-off" | "no-account" };

/**
 * La cuenta que cobra el link del cargo: la del profesional del cargo ACTIVE o, con `useClinicAccount` del consultorio
 * (la cuenta es SIEMPRE del consultorio, C-AUS1), la del consultorio. UNA sentencia; `tenantId` a mano.
 */
async function feeLinkAccountInTx(tx: Tx, tenantId: string, practitionerId: string): Promise<string | null> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT a."id" FROM "MpAccount" a
     WHERE a."tenantId" = ${tenantId} AND a."status" = 'ACTIVE'
       AND (a."practitionerId" = ${practitionerId}
            OR (a."practitionerId" IS NULL AND EXISTS (
                  SELECT 1 FROM "BookingPaymentPolicy" bpp WHERE bpp."tenantId" = ${tenantId} AND bpp."useClinicAccount")))
     ORDER BY (a."practitionerId" IS NULL), a."id"
     LIMIT 1`;
  return rows[0]?.id ?? null;
}

/** INSERT del LINK FREE con `feeId` (el cargo ya está bloqueado o recién creado). El guard de M33 revalida monto y estado. */
async function insertFeeLinkInTx(
  tx: Tx,
  o: {
    tenantId: string;
    feeId: string;
    patientId: string;
    practitionerId: string;
    amountCents: number;
    scheduledFor: Date;
    idempotencyKey: string;
    createdByUserId: string;
    now: Date;
  }
): Promise<LinkInsertOutcome> {
  if (mpConnectMode() === "off") return { kind: "skipped", reason: "mp-off" };
  const accountId = await feeLinkAccountInTx(tx, o.tenantId, o.practitionerId);
  if (!accountId) return { kind: "skipped", reason: "no-account" };
  // 7 días desde que se crea el link (reloj real: `createdAt` lo pone la base y el CHECK de M18 exige ≤ 31 días desde
  // ahí; un `now` inyectado por un test o un reintento no puede correr el vencimiento).
  const expiresAt = new Date(Date.now() + FEE_LINK_TTL_DAYS * DAY_MS);
  const token = await newPaymentLinkToken();
  const c = await guarded(() =>
    tx.onlineCharge.create({
      data: {
        tenantId: o.tenantId,
        origin: "LINK",
        kind: "FREE",
        mpAccountId: accountId,
        practitionerId: o.practitionerId,
        patientId: o.patientId,
        feeId: o.feeId,
        amountCents: o.amountCents,
        concept: bookingFeeConcept(o.scheduledFor),
        publicToken: token,
        expiresAt,
        idempotencyKey: o.idempotencyKey,
        createdByUserId: o.createdByUserId,
      },
      select: { id: true },
    })
  );
  return { kind: "created", chargeId: c.id, expiresAt };
}

/** Anula los links ACTIVE del cargo en la tx (`collected` al cobrar a mano, `manual` al perdonar / reactivar / reenviar; E10). */
async function cancelLiveFeeLinksInTx(
  tx: Tx,
  o: { tenantId: string; feeId: string; reason: "collected" | "manual"; byUserId: string | null; now: Date }
): Promise<string[]> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    UPDATE "OnlineCharge"
       SET "status" = 'CANCELLED', "cancelledAt" = ${utc(o.now)}, "cancelledByUserId" = ${o.byUserId},
           "cancelReason" = ${o.reason}, "updatedAt" = ${utc(o.now)}
     WHERE "tenantId" = ${o.tenantId} AND "feeId" = ${o.feeId} AND "status" = 'ACTIVE'
    RETURNING "id"`;
  return rows.map((r) => r.id).sort();
}

// ─── Lock y lectura del cargo (C-AUS6) ──────────────────────────────────────────────────────────────────────────────

type LockedFee = {
  id: string;
  bookingId: string;
  patientId: string;
  practitionerId: string;
  kind: BookingFeeKind;
  amountCents: number;
  depositAppliedCents: number;
  status: BookingFeeStatus;
  paidVia: BookingFeePaidVia | null;
  updatedAt: Date;
  scheduledFor: Date;
  bookingPractitionerId: string;
  roomId: string | null;
  /** Hay un pago de MP retenido (AUTHORIZED) de un link del cargo. */
  linkInFlight: boolean;
};

type LockedFeeRow = Omit<LockedFee, "kind" | "status" | "paidVia"> & { kind: string; status: string; paidVia: string | null };

/** `Booking FOR UPDATE` (por el `bookingId` del cargo, que es inmutable) → `BookingFee FOR UPDATE`. 2 sentencias. */
async function lockFeeInTx(tx: Tx, tenantId: string, feeId: string): Promise<LockedFee | null> {
  const bk = await tx.$queryRaw<{ id: string }[]>`
    SELECT b."id" FROM "Booking" b
     WHERE b."tenantId" = ${tenantId}
       AND b."id" = (SELECT f."bookingId" FROM "BookingFee" f WHERE f."id" = ${feeId} AND f."tenantId" = ${tenantId})
       FOR UPDATE OF b`;
  if (bk.length === 0) return null;
  const rows = await tx.$queryRaw<LockedFeeRow[]>`
    SELECT f."id", f."bookingId", f."patientId", f."practitionerId", f."kind", f."amountCents", f."depositAppliedCents",
           f."status", f."paidVia", f."updatedAt", b."scheduledFor", b."practitionerId" AS "bookingPractitionerId", b."roomId",
           EXISTS (SELECT 1 FROM "OnlineCharge" c WHERE c."tenantId" = f."tenantId" AND c."feeId" = f."id" AND c."status" = 'AUTHORIZED')
             AS "linkInFlight"
      FROM "BookingFee" f
      JOIN "Booking" b ON b."id" = f."bookingId" AND b."tenantId" = f."tenantId"
     WHERE f."id" = ${feeId} AND f."tenantId" = ${tenantId}
       FOR UPDATE OF f`;
  const r = rows[0];
  if (!r || !isBookingFeeKind(r.kind) || !isBookingFeeStatus(r.status)) return null;
  return { ...r, kind: r.kind, status: r.status, paidVia: isBookingFeePaidVia(r.paidVia) ? r.paidVia : null };
}

/** Capacidades del actor leídas en la tx (fila de Membership; misma lectura que `actorCapsInTx` de bookings-core). */
async function actorCapsInTx(tx: Tx, actor: FeeActor): Promise<ReadonlySet<Capability>> {
  const m = await tx.membership.findUnique({
    where: { userId_tenantId: { userId: actor.userId, tenantId: actor.tenantId } },
    select: MEMBER_ACCESS_SELECT,
  });
  return capabilitiesForMembership(m);
}

export type FeeActor = { userId: string; tenantId: string; practitionerId: string | null };

/**
 * C-AUS7 / D-AUS-1: perdonan y generan el profesional del cargo o el Titular (`account.manage`). `canDecideFee` nunca trata
 * un actor sin profesional (Secretaria, Facturación: `null`) como dueño (IAM-4a).
 */
function mayDecideFee(caps: ReadonlySet<Capability>, actorPractitionerId: string | null, feePractitionerId: string): boolean {
  return canDecideFee({ feePractitionerId, actorPractitionerId, canManageAccount: caps.has("account.manage") });
}

const sameVersion = (d: Date, iso: string) => d.getTime() === Date.parse(iso);

const refOf = (f: LockedFee): NonNullable<FeeAfterCommit["bookingRef"]> => ({
  bookingId: f.bookingId,
  practitionerId: f.bookingPractitionerId,
  scheduledFor: f.scheduledFor,
  roomId: f.roomId,
});

// ─── Reactivar el turno (C-AUS7) ────────────────────────────────────────────────────────────────────────────────────

export type ReactivateFeeOutcome =
  | { kind: "none" }
  | { kind: "waived"; feeId: string; after: FeeAfterCommit }
  | { kind: "blocked"; code: "reactivateUncollectFirst" | "reactivateForbidden"; error: string };

/** ZA-1: lo que `mayWaive` mira del cargo vivo (misma fila del `FOR UPDATE`). */
export type ReactivateFeeRef = { practitionerId: string; createdByUserId: string | null };

/**
 * Antes de reactivar un turno cerrado (con el turno `FOR UPDATE`): toma el cargo vivo `FOR UPDATE` y aplica
 * `feeReactivateDecision`. PENDING o PAID(DEPOSIT) → WAIVED `reactivated` (solo el perdón, W0-REV-1) + links ACTIVE
 * anulados (`manual`) + audit `booking_fee.waive`. Cobrado a mano o por MP → `blocked` (el caller no escribe nada).
 * Sin cargo vivo: 1 sentencia y `none`.
 */
export async function waiveOnReactivateInTx(
  tx: Tx,
  o: {
    tenantId: string;
    bookingId: string;
    actorUserId: string;
    now: Date;
    /**
     * ZA-1 (C-AUS7 / D-AUS-1): reactivar PERDONA el cargo pendiente, así que exige el permiso de perdonar
     * (`canDecideFee`) o haber creado ese cargo (deshacer la propia marca). Solo se consulta con un cargo a perdonar.
     */
    mayWaive: (f: ReactivateFeeRef) => Promise<boolean>;
  }
): Promise<ReactivateFeeOutcome> {
  const rows = await tx.$queryRaw<
    { id: string; kind: string; status: string; paidVia: string | null; practitionerId: string; createdByUserId: string | null }[]
  >`
    SELECT f."id", f."kind", f."status", f."paidVia", f."practitionerId", f."createdByUserId" FROM "BookingFee" f
     WHERE f."tenantId" = ${o.tenantId} AND f."bookingId" = ${o.bookingId} AND f."status" IN ('PENDING', 'PAID')
       FOR UPDATE`;
  const f = rows[0];
  if (!f || !isBookingFeeStatus(f.status)) return { kind: "none" };
  const decision = feeReactivateDecision({ status: f.status, paidVia: isBookingFeePaidVia(f.paidVia) ? f.paidVia : null });
  if (decision === "none") return { kind: "none" };
  if (decision !== "waive") return { kind: "blocked", code: "reactivateUncollectFirst", error: BOOKING_FEE_COPY.reactivateUncollectFirst };
  if (!(await o.mayWaive({ practitionerId: f.practitionerId, createdByUserId: f.createdByUserId }))) {
    return { kind: "blocked", code: "reactivateForbidden", error: BOOKING_FEE_COPY.reactivateForbidden };
  }
  await guarded(() =>
    tx.bookingFee.updateMany({
      where: { id: f.id, tenantId: o.tenantId, status: f.status },
      data: waivePatch({ reason: "reactivated", byUserId: o.actorUserId, now: o.now }),
    })
  );
  const cancelled = await cancelLiveFeeLinksInTx(tx, { tenantId: o.tenantId, feeId: f.id, reason: "manual", byUserId: o.actorUserId, now: o.now });
  await auditInTx(tx, {
    tenantId: o.tenantId,
    actorId: o.actorUserId,
    action: BOOKING_FEE_AUDIT.waive,
    entity: "BookingFee",
    entityId: f.id,
    payload: auditPayload({ feeId: f.id, bookingId: o.bookingId, kind: isBookingFeeKind(f.kind) ? f.kind : "NO_SHOW", reason: "reactivated" }),
  });
  return {
    kind: "waived",
    feeId: f.id,
    after: { tenantId: o.tenantId, feeId: f.id, linkChargeId: null, cancelledChargeIds: cancelled, mail: false },
  };
}

// ─── Cobrar, anular el cobro y perdonar a mano (C-AUS5/7) ───────────────────────────────────────────────────────────

export type FeeTransitionOutcome =
  | { kind: "ok"; fee: { id: string; status: BookingFeeStatus; updatedAt: Date }; after: FeeAfterCommit }
  | ({ kind: "error" } & FeeFailure);

const transitionError = (code: BookingFeeErrorCode, error?: string): FeeTransitionOutcome => ({ kind: "error", ...failure(code, error) });

async function updatedFee(tx: Tx, tenantId: string, id: string) {
  const r = await tx.bookingFee.findFirst({ where: { id, tenantId }, select: { id: true, status: true, updatedAt: true } });
  return { id, status: (r && isBookingFeeStatus(r.status) ? r.status : "PENDING") as BookingFeeStatus, updatedAt: r?.updatedAt ?? new Date(0) };
}

/**
 * «Cobrar» a mano (C-AS2 / C-AUS5): PENDING → PAID(MANUAL) con medio y quién; anula los links ACTIVE del cargo
 * (`collected`); audit `booking_fee.collect`. Permiso: `canCollectCopago` sobre el profesional del cargo (la Secretaria sí).
 * Con un pago de MP retenido (AUTHORIZED) se rechaza (no se cobra dos veces).
 */
export async function collectFeeInTx(tx: Tx, actor: FeeActor, input: FeeCollectInput, now: Date): Promise<FeeTransitionOutcome> {
  const f = await lockFeeInTx(tx, actor.tenantId, input.feeId);
  if (!f) return transitionError("notFound");
  const caps = await actorCapsInTx(tx, actor);
  if (!canCollectCopago(caps, actor.practitionerId, f.practitionerId)) return transitionError("forbidden", BOOKING_FEE_COPY.collectForbidden);
  if (!sameVersion(f.updatedAt, input.expectedUpdatedAt)) return transitionError("stale");
  if (f.status !== "PENDING") return transitionError("notPending");
  if (f.linkInFlight) return transitionError("feeInFlight");
  const method = (PAYMENT_METHODS as readonly string[]).includes(input.method) ? (input.method as PaymentMethod) : null;
  if (!method) return transitionError("invalid");
  await guarded(() =>
    tx.bookingFee.updateMany({
      where: { id: f.id, tenantId: actor.tenantId, status: "PENDING" },
      data: collectManualPatch({ method, collectedById: actor.userId, now }),
    })
  );
  const cancelled = await cancelLiveFeeLinksInTx(tx, { tenantId: actor.tenantId, feeId: f.id, reason: "collected", byUserId: actor.userId, now });
  await auditInTx(tx, {
    tenantId: actor.tenantId,
    actorId: actor.userId,
    action: BOOKING_FEE_AUDIT.collect,
    entity: "BookingFee",
    entityId: f.id,
    payload: auditPayload({
      feeId: f.id,
      bookingId: f.bookingId,
      kind: f.kind,
      amountCents: f.amountCents,
      depositAppliedCents: f.depositAppliedCents,
      owedCents: f.amountCents - f.depositAppliedCents,
      paymentMethod: method,
    }),
  });
  return {
    kind: "ok",
    fee: await updatedFee(tx, actor.tenantId, f.id),
    after: { tenantId: actor.tenantId, feeId: f.id, linkChargeId: null, cancelledChargeIds: cancelled, mail: false, bookingRef: refOf(f) },
  };
}

/** «Anular cobro» (E11): PAID(MANUAL) → PENDING limpiando el cobro; audit `booking_fee.uncollect`. Mismo permiso que cobrar. */
export async function uncollectFeeInTx(tx: Tx, actor: FeeActor, input: FeeTransitionInput, now: Date): Promise<FeeTransitionOutcome> {
  void now;
  const f = await lockFeeInTx(tx, actor.tenantId, input.feeId);
  if (!f) return transitionError("notFound");
  const caps = await actorCapsInTx(tx, actor);
  if (!canCollectCopago(caps, actor.practitionerId, f.practitionerId)) return transitionError("forbidden", BOOKING_FEE_COPY.collectForbidden);
  if (!sameVersion(f.updatedAt, input.expectedUpdatedAt)) return transitionError("stale");
  if (f.status !== "PAID" || f.paidVia !== "MANUAL") return transitionError("notPending", BOOKING_FEE_COPY.notPending);
  await guarded(() =>
    tx.bookingFee.updateMany({ where: { id: f.id, tenantId: actor.tenantId, status: "PAID", paidVia: "MANUAL" }, data: uncollectPatch() })
  );
  await auditInTx(tx, {
    tenantId: actor.tenantId,
    actorId: actor.userId,
    action: BOOKING_FEE_AUDIT.uncollect,
    entity: "BookingFee",
    entityId: f.id,
    payload: auditPayload({ feeId: f.id, bookingId: f.bookingId, kind: f.kind, amountCents: f.amountCents, depositAppliedCents: f.depositAppliedCents }),
  });
  return {
    kind: "ok",
    fee: await updatedFee(tx, actor.tenantId, f.id),
    after: { tenantId: actor.tenantId, feeId: f.id, linkChargeId: null, cancelledChargeIds: [], mail: false, bookingRef: refOf(f) },
  };
}

/**
 * «Perdonar» (C-AUS7): solo el profesional del cargo o el Titular (`account.manage`). PENDING o PAID(DEPOSIT) → WAIVED
 * `manual` escribiendo SOLO el perdón (W0-REV-1); cobrado a mano → «Anulá el cobro antes»; por MP → reintegro en Cobros.
 * Anula los links ACTIVE (`manual`); audit `booking_fee.waive`. Perdonar libera lo pagado a las reglas de siempre (C-AUS2).
 */
export async function waiveFeeInTx(tx: Tx, actor: FeeActor, input: FeeTransitionInput, now: Date): Promise<FeeTransitionOutcome> {
  const f = await lockFeeInTx(tx, actor.tenantId, input.feeId);
  if (!f) return transitionError("notFound");
  const caps = await actorCapsInTx(tx, actor);
  if (!mayDecideFee(caps, actor.practitionerId, f.practitionerId)) {
    return transitionError("forbidden");
  }
  if (!sameVersion(f.updatedAt, input.expectedUpdatedAt)) {
    return f.status === "WAIVED" ? transitionError("alreadyWaived") : transitionError("stale");
  }
  const d = feeWaiveDecision({ status: f.status, paidVia: f.paidVia });
  if (d === "already-waived") return transitionError("alreadyWaived");
  if (d === "uncollect-first") return transitionError("uncollectFirst");
  if (d === "refund-in-cobros") return transitionError("refundInCobros");
  if (f.linkInFlight) return transitionError("feeInFlight");
  await guarded(() =>
    tx.bookingFee.updateMany({
      where: { id: f.id, tenantId: actor.tenantId, status: f.status },
      data: waivePatch({ reason: "manual", byUserId: actor.userId, now }),
    })
  );
  const cancelled = await cancelLiveFeeLinksInTx(tx, { tenantId: actor.tenantId, feeId: f.id, reason: "manual", byUserId: actor.userId, now });
  await auditInTx(tx, {
    tenantId: actor.tenantId,
    actorId: actor.userId,
    action: BOOKING_FEE_AUDIT.waive,
    entity: "BookingFee",
    entityId: f.id,
    payload: auditPayload({ feeId: f.id, bookingId: f.bookingId, kind: f.kind, amountCents: f.amountCents, depositAppliedCents: f.depositAppliedCents, reason: "manual" }),
  });
  return {
    kind: "ok",
    fee: await updatedFee(tx, actor.tenantId, f.id),
    after: { tenantId: actor.tenantId, feeId: f.id, linkChargeId: null, cancelledChargeIds: cancelled, mail: false, bookingRef: refOf(f) },
  };
}

// ─── Generar después (C-AUS7, ≤ 30 días) ────────────────────────────────────────────────────────────────────────────

export type FeeGenerateQuote = {
  kind: BookingFeeKind;
  quoteCents: number;
  prepaidCents: number;
  depositAppliedCents: number;
  owedCents: number;
  /**
   * CF6b (C-PSM8, B.0.5: los rótulos nuevos los arma el server): de dónde sale la regla. `"plan"` = la foto del plan
   * (`prepaidCents` 0). Opcional SOLO en el tipo (los fixtures de render viejos no la traen): el server la manda siempre.
   */
  scope?: "booking" | "plan";
  /**
   * CF6b: la línea de la pregunta de «Generar cargo», la MISMA que la del cierre (`feePromptOf` con el copago cobrado a
   * mano y la sesión paga de los hechos). En un turno de plan es «Se suma a lo que debe del plan: …» (+ «La sesión ya está
   * paga: …»); PSM-U-AG la usa en lugar de armarla en el cliente. Opcional SOLO en el tipo, como `scope`.
   */
  line?: string | null;
};

export type GenerateFeeOutcome =
  | { kind: "created" | "replay"; fee: CreatedFee; after: FeeAfterCommit }
  | ({ kind: "error" } & FeeFailure);

type GenerateCheck = { ok: true; kind: BookingFeeKind; quote: FeeQuote } | { ok: false; failure: FeeFailure };

const generateQuoteOf = (q: FeeQuote, facts: Pick<FeeBookingFacts, "id" | "copagoCollected" | "sessionPaid">): FeeGenerateQuote => ({
  kind: q.feeKind,
  quoteCents: q.quoteCents,
  prepaidCents: q.prepaidCents,
  depositAppliedCents: q.depositAppliedCents,
  owedCents: q.owedCents,
  scope: q.scope,
  line: feePromptOf(facts.id, q, { copagoCollected: facts.copagoCollected, sessionPaid: facts.sessionPaid }).line,
});

/**
 * ¿Se puede «Generar cargo» sobre este turno ahora? (la usan la action y la vista). Cerrado NO_SHOW o CANCELLED con rastro
 * (`noShowAt` / `cancelledAt`) de ≤ 30 días; la cancelación tiene que ser del staff o del paciente (no del sistema ni
 * `UNKNOWN`, AUS-K-H5) y tarde contra el plazo efectivo con `cancelledAt` real; sin cargo vivo. El estado previo no se
 * guarda (AUS-K-H2): se toma CONFIRMED salvo que el turno tenga la huella de una reserva del turnero que nunca se pagó.
 */
async function generateCheckInTx(tx: Tx, tenantId: string, facts: FeeBookingFacts, now: Date): Promise<GenerateCheck> {
  const no = (code: BookingFeeErrorCode): GenerateCheck => ({ ok: false, failure: failure(code) });
  if (facts.status !== "NO_SHOW" && facts.status !== "CANCELLED") return no("noFee");
  const kind: BookingFeeKind = facts.status === "NO_SHOW" ? "NO_SHOW" : "LATE_CANCEL";
  if (facts.liveFee) return no("alreadyLive");
  const closedAt = closedAtOf({ status: facts.status, cancelledAt: facts.cancelledAt, noShowAt: facts.noShowAt });
  if (!closedAt) return no("noTrail");
  if (!canGenerateFeeLater({ closedAt, now })) return no("generateExpired");
  if (kind === "LATE_CANCEL" && !(isCancelSource(facts.cancelSource) && feeCapableSource(facts.cancelSource))) return no("noFee");
  const fromStatus: BookingStatus = facts.unpaidPublicHold ? "PENDING" : "CONFIRMED";
  const q = await quoteFromFactsInTx(tx, { tenantId, kind, fromStatus, now, late: "check", cancelledAt: closedAt }, facts);
  if (q.kind !== "fee") return no("noFee");
  return { ok: true, kind, quote: q };
}

/**
 * «Generar cargo» (STAFF_LATER): toma el turno `FOR UPDATE`, replay por clave (`bookingFeeIdempotencyKey("STAFF_LATER",
 * bookingId, idempotencyKey)`), permiso `canDecideFee`, `generateCheckInTx` y la cotización que vio (`quoteCents`; si
 * cambió, `quoteChanged` con la nueva). Crea con `createFeeInTx` (cargo + link + audit).
 */
export async function generateBookingFeeInTx(tx: Tx, actor: FeeActor, input: FeeGenerateInput, now: Date): Promise<GenerateFeeOutcome> {
  const err = (code: BookingFeeErrorCode, extra: Partial<FeeFailure> = {}): GenerateFeeOutcome => ({ kind: "error", ...failure(code), ...extra });
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Booking" WHERE "id" = ${input.bookingId} AND "tenantId" = ${actor.tenantId} FOR UPDATE`;
  if (locked.length === 0) return err("notFound");
  const key = bookingFeeIdempotencyKey("STAFF_LATER", input.bookingId, input.idempotencyKey);
  const prev = await tx.bookingFee.findFirst({ where: { tenantId: actor.tenantId, idempotencyKey: key }, select: FEE_SELECT });
  if (prev) {
    if (prev.bookingId !== input.bookingId) return err("invalid");
    return { kind: "replay", fee: createdFeeOf(prev), after: { tenantId: actor.tenantId, feeId: prev.id, linkChargeId: null, cancelledChargeIds: [], mail: false } };
  }
  const facts = await loadFeeFactsInTx(tx, actor.tenantId, input.bookingId);
  if (!facts) return err("notFound");
  const caps = await actorCapsInTx(tx, actor);
  if (!mayDecideFee(caps, actor.practitionerId, facts.practitionerId)) {
    return err("forbidden");
  }
  const check = await generateCheckInTx(tx, actor.tenantId, facts, now);
  if (!check.ok) return { kind: "error", ...check.failure };
  if (!feeQuoteStillValid(input.quoteCents, check.quote)) return err("quoteChanged", { quote: generateQuoteOf(check.quote, facts) });
  const r = await createFeeInTx(tx, {
    tenantId: actor.tenantId,
    bookingId: input.bookingId,
    quote: check.quote,
    origin: "STAFF_LATER",
    createdByUserId: actor.userId,
    actorUserId: actor.userId,
    idempotencyNonce: input.idempotencyKey,
    now,
    booking: facts,
  });
  const bookingRef = { bookingId: facts.id, practitionerId: facts.practitionerId, scheduledFor: facts.scheduledFor, roomId: facts.roomId };
  return { kind: r.kind, fee: r.fee, after: { ...r.after, bookingRef } };
}

// ─── Link del cargo: reenviar (D-AUS-16) ───────────────────────────────────────────────────────────────────────────

export type ResendFeeOutcome =
  | { kind: "ok"; replay: boolean; chargeId: string; expiresAt: Date | null; after: FeeAfterCommit }
  | ({ kind: "error" } & FeeFailure);

/**
 * «Reenviar link» (D-AUS-16): permiso de cobro (`canCollectCopago`), cargo PENDING con diferencia ≥ $1, sin pago retenido.
 * Replay por la clave `fee:<feeId>:<uuid>`. Anula el link ACTIVE (`manual`), crea el nuevo y audita la creación del link
 * (`paymentLink.create`, entity OnlineCharge, solo ids y centavos). Después del commit: preferencia + el mismo mail con el
 * `payUrl` nuevo. No exige `chargeViaMp` (lo decide quien reenvía, como un link de pago del staff).
 */
export async function resendFeeLinkInTx(tx: Tx, actor: FeeActor, input: FeeResendInput, now: Date): Promise<ResendFeeOutcome> {
  const err = (code: BookingFeeErrorCode, error?: string): ResendFeeOutcome => ({ kind: "error", ...failure(code, error) });
  const f = await lockFeeInTx(tx, actor.tenantId, input.feeId);
  if (!f) return err("notFound");
  const caps = await actorCapsInTx(tx, actor);
  if (!canCollectCopago(caps, actor.practitionerId, f.practitionerId)) return err("forbidden", BOOKING_FEE_COPY.collectForbidden);
  const key = feeLinkIdempotencyKey(f.id, input.idempotencyKey);
  const prev = await tx.onlineCharge.findFirst({ where: { tenantId: actor.tenantId, feeId: f.id, idempotencyKey: key }, select: { id: true, expiresAt: true } });
  if (prev) {
    return { kind: "ok", replay: true, chargeId: prev.id, expiresAt: prev.expiresAt, after: { tenantId: actor.tenantId, feeId: f.id, linkChargeId: null, cancelledChargeIds: [], mail: false } };
  }
  if (f.status !== "PENDING") return err("notPending");
  if (f.linkInFlight) return err("feeInFlight");
  const owed = f.amountCents - f.depositAppliedCents;
  if (owed < BOOKING_FEE_MIN_CENTS) return err("noFee");
  if (mpConnectMode() === "off") return err("generic", BOOKING_FEE_COPY.noLink);
  const cancelled = await cancelLiveFeeLinksInTx(tx, { tenantId: actor.tenantId, feeId: f.id, reason: "manual", byUserId: actor.userId, now });
  const r = await insertFeeLinkInTx(tx, {
    tenantId: actor.tenantId,
    feeId: f.id,
    patientId: f.patientId,
    practitionerId: f.practitionerId,
    amountCents: owed,
    scheduledFor: f.scheduledFor,
    idempotencyKey: key,
    createdByUserId: actor.userId,
    now,
  });
  if (r.kind !== "created") throw new BookingFeeWriteError(failure("generic", BOOKING_FEE_COPY.noLink)); // revierte la anulación
  await auditInTx(tx, {
    tenantId: actor.tenantId,
    actorId: actor.userId,
    action: ONLINE_PAYMENTS_AUDIT.paymentLinkCreate,
    entity: "OnlineCharge",
    entityId: r.chargeId,
    payload: { purpose: "fee", feeId: f.id, bookingId: f.bookingId, kind: "FREE", amountCents: owed, patientId: f.patientId, practitionerId: f.practitionerId, expiresInDays: FEE_LINK_TTL_DAYS },
  });
  return {
    kind: "ok",
    replay: false,
    chargeId: r.chargeId,
    expiresAt: r.expiresAt,
    after: { tenantId: actor.tenantId, feeId: f.id, linkChargeId: r.chargeId, cancelledChargeIds: cancelled, mail: true, bookingRef: refOf(f) },
  };
}

// ─── Lecturas: «Debe $X» y vistas (C-AUS9) ──────────────────────────────────────────────────────────────────────────

/**
 * Qué cargos ve para cobrar: `billing.collect` (Secretaria, Facturación, Admin, Titular) = todos (null); `collectOwn`
 * (el profesional) = solo los suyos (su id); sin permiso de cobro = ninguno (undefined).
 */
export function feeScopeOf(caps: ReadonlySet<Capability>, actorPractitionerId: string | null): string | null | undefined {
  if (caps.has("billing.collect")) return null;
  if (caps.has("billing.collectOwn") && actorPractitionerId) return actorPractitionerId;
  return undefined;
}

/**
 * «Debe $X» de Recepción y Sala: lo que debe cada paciente pedido por sus cargos PENDING, en UNA sentencia (índice
 * `BookingFee_tenantId_patientId_pending_idx`). `ownPractitionerId` = solo los cargos de ese profesional (`collectOwn`).
 * Pacientes sin deuda no vuelven. El caller valida el tope (≤ 200, `PatientFeeDuesInputSchema`).
 */
export async function patientFeeDuesInTx(
  tx: Tx,
  tenantId: string,
  patientIds: readonly string[],
  ownPractitionerId: string | null
): Promise<PatientFeeDue[]> {
  const ids = [...new Set(patientIds)];
  if (ids.length === 0) return [];
  const rows = await tx.$queryRaw<{ patientId: string; owedCents: number; count: number }[]>`
    SELECT f."patientId", SUM(f."amountCents" - f."depositAppliedCents")::int AS "owedCents", COUNT(*)::int AS "count"
      FROM "BookingFee" f
     WHERE f."tenantId" = ${tenantId} AND f."status" = 'PENDING' AND f."patientId" = ANY(${ids}::text[])
       AND (${ownPractitionerId}::text IS NULL OR f."practitionerId" = ${ownPractitionerId})
     GROUP BY f."patientId"
     ORDER BY f."patientId"`;
  return rows.map((r) => ({ patientId: r.patientId, owedCents: Number(r.owedCents), count: Number(r.count) }));
}

/** Un cargo como lo pinta la UI (sección del drawer, modal de cobro, Facturación). Sin PHI: ids, centavos, fecha. */
export type BookingFeeView = {
  id: string;
  bookingId: string;
  patientId: string;
  kind: BookingFeeKind;
  status: BookingFeeStatus;
  origin: BookingFeeOrigin;
  amountCents: number;
  depositAppliedCents: number;
  owedCents: number;
  paidVia: BookingFeePaidVia | null;
  paymentMethod: PaymentMethod | null;
  paidAt: string | null;
  waivedAt: string | null;
  waiveReason: BookingFeeWaiveReason | null;
  createdAt: string;
  /** Versión (`expectedUpdatedAt` de cobrar / anular / perdonar). */
  updatedAt: string;
  scheduledFor: string;
  /** «Cargo por ausencia del turno del lun 10/11 10:30» (C-AUS8). */
  concept: string;
  /** Link de MP vivo o el último (para «Reenviar link»). */
  link: { chargeId: string; status: string; url: string | null; expiresAt: string | null } | null;
  can: { collect: boolean; uncollect: boolean; waive: boolean; resend: boolean };
};

type FeeViewRow = {
  id: string;
  bookingId: string;
  patientId: string;
  practitionerId: string;
  kind: string;
  status: string;
  origin: string;
  amountCents: number;
  depositAppliedCents: number;
  paidVia: string | null;
  paymentMethod: string | null;
  paidAt: Date | null;
  waivedAt: Date | null;
  waiveReason: string | null;
  createdAt: Date;
  updatedAt: Date;
  scheduledFor: Date;
  linkId: string | null;
  linkStatus: string | null;
  linkToken: string | null;
  linkExpiresAt: Date | null;
  /** CZ (ZA-3 de BC3): la seña que consumió el cargo se reintegró por fuera (panel de MP) DESPUÉS de crearlo. */
  depositRefundedAt: Date | null;
  /** Lo reintegrado de esos cobros (Σ pagado), solo si `depositRefundedAt`. */
  depositRefundedCents: number | null;
};

/**
 * Filas de cargos con su último link, en UNA sentencia. `where` es un fragmento fijo del código.
 *
 * CZ (ZA-3 de BC3 · AUS-MP-H6, D-AUS-18): `dr` = la seña que el cargo consumió (`depositAppliedCents > 0`) y que después
 * pasó a REFUNDED (reintegro hecho desde el panel de Mercado Pago o contracargo: la app lo frena con «fee-applied», el
 * webhook no). Cobros efectivos del turno con efecto DEPOSIT o FULL (los links del cargo son FREE: no entran), reintegrados
 * DESPUÉS de crear el cargo (antes no podían haber contado como pagado). El cargo NO cambia (lo pagado ya contó); la
 * sección lo dice con una línea fija, así no queda solo en la campana (`lib/mp-connect/consume.ts`, `depositFeeOut`).
 * Agregado sobre `OnlineCharge_bookingId_idx` / `_imputedBookingId_idx`, en la misma sentencia (+0).
 */
async function feeViewRowsInTx(tx: Tx, tenantId: string, where: Prisma.Sql, limit: number): Promise<FeeViewRow[]> {
  return tx.$queryRaw<FeeViewRow[]>`
    SELECT f."id", f."bookingId", f."patientId", f."practitionerId", f."kind", f."status", f."origin", f."amountCents",
           f."depositAppliedCents", f."paidVia", f."paymentMethod"::text AS "paymentMethod", f."paidAt", f."waivedAt",
           f."waiveReason", f."createdAt", f."updatedAt", b."scheduledFor",
           l."id" AS "linkId", l."status"::text AS "linkStatus", l."publicToken" AS "linkToken", l."expiresAt" AS "linkExpiresAt",
           dr."refundedAt" AS "depositRefundedAt", dr."refundedCents" AS "depositRefundedCents"
      FROM "BookingFee" f
      JOIN "Booking" b ON b."id" = f."bookingId" AND b."tenantId" = f."tenantId"
      LEFT JOIN LATERAL (
        SELECT c."id", c."status", c."publicToken", c."expiresAt" FROM "OnlineCharge" c
         WHERE c."tenantId" = f."tenantId" AND c."feeId" = f."id"
         ORDER BY (c."status" IN ('ACTIVE', 'AUTHORIZED')) DESC, c."createdAt" DESC
         LIMIT 1
      ) l ON true
      LEFT JOIN LATERAL (
        SELECT max(c."refundedAt") AS "refundedAt",
               COALESCE(SUM(COALESCE(c."paidAmountCents", c."amountCents")), 0)::int AS "refundedCents"
          FROM "OnlineCharge" c
         WHERE c."tenantId" = f."tenantId" AND ${effectiveBookingSql("c", Prisma.sql`f."bookingId"`)}
           AND (${effectiveKindSql("c", "DEPOSIT")} OR ${effectiveKindSql("c", "FULL")})
           AND c."status" = 'REFUNDED' AND c."refundedAt" >= f."createdAt"
      ) dr ON f."depositAppliedCents" > 0
     WHERE f."tenantId" = ${tenantId} AND ${where}
     ORDER BY f."createdAt" DESC, f."id"
     LIMIT ${limit}`;
}

function feeViewOf(r: FeeViewRow, caps: ReadonlySet<Capability>, actorPractitionerId: string | null): BookingFeeView | null {
  if (!isBookingFeeKind(r.kind) || !isBookingFeeStatus(r.status) || !isBookingFeeOrigin(r.origin)) return null;
  const paidVia = isBookingFeePaidVia(r.paidVia) ? r.paidVia : null;
  const owedCents = feeOwedCents({ status: r.status, amountCents: r.amountCents, depositAppliedCents: r.depositAppliedCents });
  const collect = canCollectCopago(caps, actorPractitionerId, r.practitionerId);
  const decide = mayDecideFee(caps, actorPractitionerId, r.practitionerId);
  const method = r.paymentMethod && (PAYMENT_METHODS as readonly string[]).includes(r.paymentMethod) ? (r.paymentMethod as PaymentMethod) : null;
  const linkLive = r.linkStatus === "ACTIVE" || r.linkStatus === "AUTHORIZED";
  return {
    id: r.id,
    bookingId: r.bookingId,
    patientId: r.patientId,
    kind: r.kind,
    status: r.status,
    origin: r.origin,
    amountCents: r.amountCents,
    depositAppliedCents: r.depositAppliedCents,
    owedCents,
    paidVia,
    paymentMethod: method,
    paidAt: r.paidAt?.toISOString() ?? null,
    waivedAt: r.waivedAt?.toISOString() ?? null,
    waiveReason: isBookingFeeWaiveReason(r.waiveReason) ? r.waiveReason : null,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    scheduledFor: r.scheduledFor.toISOString(),
    concept: bookingFeeConcept(r.scheduledFor),
    link: r.linkId
      ? {
          chargeId: r.linkId,
          status: r.linkStatus ?? "ACTIVE",
          url: linkLive && r.linkToken ? paymentLinkUrl(r.linkToken) : null,
          expiresAt: r.linkExpiresAt?.toISOString() ?? null,
        }
      : null,
    can: {
      collect: collect && r.status === "PENDING" && r.linkStatus !== "AUTHORIZED",
      uncollect: collect && r.status === "PAID" && paidVia === "MANUAL",
      waive: decide && feeWaiveDecision({ status: r.status, paidVia }) === "ok" && r.linkStatus !== "AUTHORIZED",
      resend: collect && r.status === "PENDING" && owedCents >= BOOKING_FEE_MIN_CENTS && r.linkStatus !== "AUTHORIZED" && mpConnectMode() !== "off",
    },
  };
}

export type BookingFeesData = {
  fees: BookingFeeView[];
  generate: (FeeGenerateQuote & { deadline: string }) | null;
  /**
   * CZ (ZA-5): el copago del turno se cobró a mano (`copagoCollectedByHand`). La pregunta de «Generar cargo» suma
   * `BOOKING_FEE_COPY.promptCopago`, igual que la del cierre. Opcional SOLO en el tipo (los fixtures de W3 no la traen): el
   * server la manda siempre.
   */
  copagoCollected?: boolean;
  /**
   * CZ (ZA-3 de BC3 · AUS-MP-H6): la seña que consumió el cargo VIVO del turno (PENDING o PAID, `depositAppliedCents > 0`;
   * hay uno solo por `BookingFee_bookingId_live_key`) se reintegró por fuera de la app (panel de Mercado Pago o
   * contracargo) DESPUÉS de crear el cargo: ISO del último reintegro, o null. La sección pinta «La seña de $X se reintegró
   * desde Mercado Pago el dd/mm: el cargo no cambió.». Va en la sección (no por cargo) porque es un hecho del turno y la
   * línea se dice una vez, en el cargo vivo. Opcional SOLO en el tipo (los fixtures de W3 no la traen): el server la manda.
   */
  depositRefundedAt?: string | null;
  /**
   * El $X de esa línea: lo reintegrado, topeado en lo que el cargo consumió (`LEAST(Σ pagado reintegrado,
   * depositAppliedCents)`). Un FULL reintegrado devuelve más que la seña; al cargo solo le importa la parte que lo
   * cubría, y decir «La seña de $20.000» de un copago entero confundiría. 0 sin reintegro.
   */
  depositRefundedCents?: number;
};

/**
 * La sección del cargo del turno (drawer, diferida): sus cargos (vivos y perdonados, más nuevos primero) y, si se puede
 * «Generar cargo» ahora y el actor puede decidir, la cotización. Lectura sin locks. Permiso: cobrar o decidir sobre el
 * profesional del turno (si no, `forbidden`).
 */
export async function bookingFeesInTx(
  tx: Tx,
  actor: FeeActor,
  caps: ReadonlySet<Capability>,
  bookingId: string,
  now: Date
): Promise<{ kind: "ok"; data: BookingFeesData } | ({ kind: "error" } & FeeFailure)> {
  const facts = await loadFeeFactsInTx(tx, actor.tenantId, bookingId);
  if (!facts) return { kind: "error", ...failure("notFound") };
  const canCollect = canCollectCopago(caps, actor.practitionerId, facts.practitionerId);
  const canDecide = mayDecideFee(caps, actor.practitionerId, facts.practitionerId);
  if (!canCollect && !canDecide) return { kind: "error", ...failure("forbidden", BOOKING_FEE_COPY.viewForbidden) };
  const rows = await feeViewRowsInTx(tx, actor.tenantId, Prisma.sql`f."bookingId" = ${bookingId}`, 20);
  const fees = rows.map((r) => feeViewOf(r, caps, actor.practitionerId)).filter((v): v is BookingFeeView => v != null);
  let generate: BookingFeesData["generate"] = null;
  if (canDecide && !facts.liveFee && (facts.status === "NO_SHOW" || facts.status === "CANCELLED")) {
    const check = await generateCheckInTx(tx, actor.tenantId, facts, now);
    const closedAt = closedAtOf({ status: facts.status, cancelledAt: facts.cancelledAt, noShowAt: facts.noShowAt });
    if (check.ok && closedAt) {
      generate = { ...generateQuoteOf(check.quote, facts), deadline: new Date(closedAt.getTime() + 30 * DAY_MS).toISOString() };
    }
  }
  // CZ (ZA-5): el copago cobrado a mano viaja con la sección (la pregunta de «Generar cargo» suma la línea).
  // CZ (ZA-3): la seña reintegrada por fuera, del cargo VIVO (de las mismas filas: +0 sentencias). Un perdonado ya no
  // retiene nada y su línea no aplica.
  const refunded = rows.find(
    (r) => (r.status === "PENDING" || r.status === "PAID") && r.depositAppliedCents > 0 && r.depositRefundedAt != null
  );
  return {
    kind: "ok",
    data: {
      fees,
      generate,
      copagoCollected: facts.copagoCollected,
      depositRefundedAt: refunded?.depositRefundedAt?.toISOString() ?? null,
      depositRefundedCents: refunded ? Math.min(Number(refunded.depositRefundedCents ?? 0), refunded.depositAppliedCents) : 0,
    },
  };
}

/** El modal de cobro desde el chip (C-AUS9): los cargos PENDING del paciente (≤ 10) que el actor puede cobrar. */
export async function patientFeesToCollectInTx(
  tx: Tx,
  actor: FeeActor,
  caps: ReadonlySet<Capability>,
  patientId: string
): Promise<BookingFeeView[]> {
  const own = feeScopeOf(caps, actor.practitionerId);
  if (own === undefined) return [];
  const where = own
    ? Prisma.sql`f."patientId" = ${patientId} AND f."status" = 'PENDING' AND f."practitionerId" = ${own}`
    : Prisma.sql`f."patientId" = ${patientId} AND f."status" = 'PENDING'`;
  const rows = await feeViewRowsInTx(tx, actor.tenantId, where, FEE_COLLECT_MODAL_MAX);
  return rows.map((r) => feeViewOf(r, caps, actor.practitionerId)).filter((v): v is BookingFeeView => v != null);
}

// ─── Después del commit (C-AUS6/8) ──────────────────────────────────────────────────────────────────────────────────

/**
 * DESPUÉS del commit; nunca tira. Vence las preferencias de los links anulados, abre la del link nuevo (si MP falla, el
 * link queda CANCELLED `preference_failed` y el mail sale sin botón) y manda el mail `booking_fee_patient` (entity
 * `BookingFee`) si `mail` y el paciente tiene email — también cuando el cargo quedó cubierto por lo pagado (AUS-MAIL-H4).
 * Lectura del mail por el canal service con `tenantId` a mano (el invitado no tiene Actor). Sin PHI en el mail ni en logs.
 */
export async function afterFeeCommitted(after: FeeAfterCommit): Promise<void> {
  try {
    if (after.cancelledChargeIds.length > 0) await expirePreferencesBestEffort(after.tenantId, after.cancelledChargeIds);
  } catch (e) {
    logger.warn("booking_fee.expire_failed", { tenantId: after.tenantId, feeId: after.feeId, error: e instanceof Error ? e.name : "unknown" });
  }
  let linkOk = false;
  if (after.linkChargeId) {
    try {
      const pref = await openPaymentLinkPreference({ tenantId: after.tenantId, chargeId: after.linkChargeId });
      linkOk = pref.ok;
    } catch (e) {
      logger.warn("booking_fee.preference_failed", { tenantId: after.tenantId, feeId: after.feeId, error: e instanceof Error ? e.name : "unknown" });
    }
  }
  if (after.bookingRef) {
    // Nunca tira (contrato de `afterBookingsCommitted`); sin `by`: sin push. Invalida `bookingDays`/`dashboard` (Ingresos).
    await afterBookingsCommitted(after.tenantId, [{ ...after.bookingRef, kind: "booking" }]);
  }
  if (!after.mail) return;
  try {
    await sendFeeMail(after, linkOk ? after.linkChargeId : null);
  } catch (e) {
    logger.warn("booking_fee.mail_failed", { tenantId: after.tenantId, feeId: after.feeId, error: e instanceof Error ? e.name : "unknown" });
  }
}

const EMAIL_SHAPE = /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[^\s@<>()",;]+$/;
const validEmail = (s: string | null | undefined): string | null => {
  const v = (s ?? "").trim();
  return v.length <= 254 && EMAIL_SHAPE.test(v) ? v : null;
};

async function sendFeeMail(after: FeeAfterCommit, linkChargeId: string | null): Promise<void> {
  const fee = await prismaService.bookingFee.findFirst({
    where: { id: after.feeId, tenantId: after.tenantId },
    select: {
      id: true,
      kind: true,
      status: true,
      amountCents: true,
      depositAppliedCents: true,
      planRuleId: true,
      booking: {
        select: {
          scheduledFor: true,
          patient: { select: { email: true, userId: true, user: { select: { email: true } } } },
          tenant: { select: { name: true, slug: true, palette: true, logoStorageKey: true, logoUpdatedAt: true, whatsapp: true, phone: true, publicEmail: true } },
        },
      },
    },
  });
  // Un cargo perdonado en el medio (reactivar) ya no se avisa.
  if (!fee || fee.status === "WAIVED" || !isBookingFeeKind(fee.kind)) return;
  const patient = fee.booking.patient;
  const to = validEmail(patient?.user?.email ?? patient?.email);
  if (!to) return;
  const link = linkChargeId
    ? await prismaService.onlineCharge.findFirst({
        where: { id: linkChargeId, tenantId: after.tenantId, feeId: fee.id, status: "ACTIVE" },
        select: { publicToken: true, expiresAt: true },
      })
    : null;
  const appUrl = mpAppUrl();
  const t = fee.booking.tenant;
  const abs = (path: string | null): string | null => {
    if (!path) return null;
    try {
      return canonicalUrl(new URL(path, appUrl).href, appUrl);
    } catch {
      return null;
    }
  };
  const slugOk = isSiteSlugShape(t.slug) && !RESERVED_SLUGS.has(t.slug);
  let portalUrl: string | null = null;
  if (patient?.userId && slugOk) {
    try {
      portalUrl = abs(clinicPayments(t.slug));
    } catch {
      portalUrl = null;
    }
  }
  const clinic: EmailClinicBrand = {
    name: t.name,
    logoUrl: abs(slugOk ? siteLogoUrl(t.slug, t.logoStorageKey, t.logoUpdatedAt) : null),
    palette: t.palette,
    whatsappE164: toArMobileE164(t.whatsapp),
    phone: t.phone?.trim() || null,
  };
  const payUrl = link?.publicToken ? canonicalUrl(paymentLinkUrl(link.publicToken), appUrl) : null;
  const rendered = bookingFeePatientEmail({
    clinic,
    kind: fee.kind,
    scheduledFor: fee.booking.scheduledFor,
    amountCents: fee.amountCents,
    depositAppliedCents: fee.depositAppliedCents,
    payUrl,
    payExpiresAt: payUrl ? (link?.expiresAt ?? null) : null,
    portalUrl,
    // CF6b (D-CF6-B14): cargo de un turno de plan = el mail de siempre con «Se suma a lo que debés de tu plan.» (sin título, C-PSM13).
    plan: fee.planRuleId != null,
  });
  await sendEmail({
    ...rendered,
    kind: "booking_fee_patient",
    to,
    tenantId: after.tenantId,
    entity: "BookingFee",
    entityId: fee.id,
    fromName: plain(t.name) || null,
    replyTo: validEmail(t.publicEmail),
  });
}
