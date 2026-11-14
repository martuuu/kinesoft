/**
 * [TP-2h] Lógica pura de las lecturas de cobros online del staff (C-TP9, `lib/online-charges-read.ts`): fila de la
 * base → `OnlineChargeView`, avisos, cursor de `/cobros` y el período del filtro.
 *
 * Por qué fuera del `"use server"`: un archivo de actions solo exporta funciones async (AGENTS §4) y esto se prueba
 * suelto (`tests/unit/tp2h-online-charges-view.test.ts`), en TZ=UTC y AR. Sin Prisma ni `env`; el cursor usa `Buffer`,
 * así que se importa solo desde el server.
 *
 * Qué NUNCA sale al DTO (C-TP9): `publicToken` suelto (solo la URL armada en `link`, y solo para quien puede
 * re-compartirlo), `rawPayload`, `idempotencyKey`, `preferenceId`/`checkoutUrl` ni nada de la credencial. La fila que
 * recibe `chargeViewOf` ya viene con un `select` que no los trae, salvo `publicToken` (para la URL) y las banderas de
 * `rawPayload` que `chargeFlagsOf` reduce a siete campos (CF5) ANTES de llegar acá.
 */
import { buildMpReceipt, chargeReceiptOf } from "@/lib/mp-receipt";
import { bookingWhenLabel, CHARGE_STATUS_LABEL, IMPUTATION_VIEW_COPY } from "@/lib/online-payments-copy";
import type { ChargeKind, ChargeOrigin, ChargeStatus, HoldLapse, ImputedKind } from "@/lib/online-charge-logic";
import { imputationBlocker, refundBlocker, refundRequestStale, type RefundPermission } from "@/lib/online-charge-imputation-logic";
import type { ChargeActionsView, ChargeImputationView } from "@/lib/online-charge-actions-types";
import type { OnlineChargeNotice, OnlineChargeView } from "@/lib/online-payments-types";
import { parsePortalChargeKey } from "@/lib/portal-payments-logic";
import type { ChargeSource } from "@/lib/cobros-view";

/** Lo que `online-charges-read.ts` lee de cada cobro (el `select` exacto, más los nombres ya resueltos). */
export type OnlineChargeRow = {
  id: string;
  origin: ChargeOrigin;
  kind: ChargeKind;
  status: ChargeStatus;
  practitionerId: string;
  bookingId: string | null;
  amountCents: number;
  concept: string | null;
  publicToken: string | null;
  createdAt: Date;
  expiresAt: Date;
  mpPaymentId: string | null;
  mpStatus: string | null;
  mpStatusDetail: string | null;
  paymentMethodId: string | null;
  paymentTypeId: string | null;
  installments: number | null;
  paidAmountCents: number | null;
  approvedAt: Date | null;
  refundedAt: Date | null;
  cancelledAt: Date | null;
  accountKind: "PRACTITIONER" | "CLINIC";
  practitionerName: string | null;
  /** Banderas que el webhook (TP-2a) deja en `rawPayload.flags`, ya reducidas por `chargeFlagsOf`. */
  flags: ChargeFlags;
  // ── CF5 (M26). OPCIONALES: los agrega el lector en W2 (RD); sin ellos la vista sale como antes (sin imputación y sin
  //    poder imputar un cobro con turno, fail closed). ──
  imputedBookingId?: string | null;
  imputedKind?: ImputedKind | null;
  /** `OnlineCharge.cancelReason` (p. ej. `slot_blocked`, D-CF5-9). */
  cancelReason?: string | null;
  /**
   * El turno de `bookingId` (el de ORIGEN si el cobro se imputó). `paymentStatus`/`copagoPaymentMethod`/
   * `copagoCollectedById` son opcionales: con ellos la vista ya descarta «cobrado en el consultorio» (`source-collected`);
   * sin ellos lo frena el server. `undefined` con `bookingId` = el lector no lo trajo → no se ofrece imputar.
   */
  booking?: {
    status: string;
    scheduledFor: Date;
    paymentStatus?: string;
    copagoPaymentMethod?: string | null;
    copagoCollectedById?: string | null;
  } | null;
  imputedBooking?: { scheduledFor: Date } | null;
  // ── PP (W2, PAY). OPCIONALES: los agrega el lector (`lib/online-charges-read.ts`, handoff PP-PAY → INT/STAFF3). Sin
  //    ellos el cobro sale con su origen de siempre («Link de pago» / «Turnero»). La key NO llega al DTO (C-TP9): solo
  //    se reduce a `source` acá. ──
  /** `OnlineCharge.idempotencyKey`: `portal:…` = lo creó el paciente desde el portal (D-PP-2, sin origen nuevo). */
  idempotencyKey?: string | null;
  /** `OnlineCharge.programId` (M28): pago del plan («Pago del plan»). */
  programId?: string | null;
  // ── BC3 (M33, AUS-MP). OPCIONALES: sin ellos la vista sale como antes (la action y la base frenan igual). ──
  /**
   * `OnlineCharge.feeId`: el link de un cargo por ausencia (C-AUS8). Su concepto ya viene sin PHI
   * (`bookingFeeConcept`, solo fecha y hora) y nunca se imputa (forma de M33): la vista no ofrece «Imputar».
   */
  feeId?: string | null;
  /**
   * C-AUS2 «fee-applied»: el turno efectivo tiene un cargo vivo que consume lo pagado. Hoy ningún lector lo trae (costaría
   * una sentencia más en las tres lecturas de `[CF5-RD3]`, AUS-MP-H1): «Imputar»/«Reintegrar» quedan habilitados y la
   * action devuelve `FEE_APPLIED_COPY` bajo lock. Con el dato, la vista los apaga con la misma regla.
   */
  feeApplied?: boolean;
};

/**
 * Lo único de `rawPayload` que llega a la vista (CF5, contrato de §3.1): dos booleanos del webhook, por qué una reserva
 * pagada no tuvo turno, el estado agregado de los reintegros automáticos de duplicados (D-CF5-8), el del reintegro
 * pedido desde la app, y cuánto reintegró MP de ESTE pago (F4: un reintegro parcial llega como `approved` sin
 * transición, así que es la única forma de verlo).
 */
export type ChargeFlags = {
  duplicate: boolean;
  amountMismatch: boolean;
  lapsed: HoldLapse | null;
  duplicateRefund: "done" | "pending" | "failed" | null;
  refundState: "requested" | "failed" | null;
  /**
   * CF5 ZA-1: cuándo se pidió el reintegro desde la app (`rawPayload.refund.requestedAt`, ISO). Solo para decidir si un
   * `requested` ya es viejo y se puede reintentar (`refundBlocker`); ni el usuario ni la clave salen de acá.
   */
  refundRequestedAt: string | null;
  refundedCents: number;
  /**
   * PP-W2 fixer (A1, ALTO): el reintegro lo pidió el PORTAL (`refund.via = portal`, cancelación en plazo, C-PP-M2) y el
   * cron todavía no lo dio por agotado (`exhaustedAt`). Mientras sea `true`, `retryPendingPatientRefunds` lo va a volver a
   * POSTear solo, aunque esté `failed`: `imputationBlocker` lo trata como `refund-pending` (si no, el staff imputaba la
   * seña a otro turno y el cron la devolvía igual). Un `exhaustedAt` ilegible cuenta como no agotado (fail closed).
   */
  portalRefundOpen: boolean;
};

const LAPSES: ReadonlySet<string> = new Set<HoldLapse>(["late", "occupied", "blocked"]);
/** Topes del contrato de `rawPayload` (CHECK de 64 kB de M18): 10 duplicados y 20 intentos. Más que eso no se lee. */
const MAX_DUPLICATES_READ = 10;
const MAX_ATTEMPTS_READ = 20;

const objectOf = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/**
 * `rawPayload` → `ChargeFlags`. Defensivo a propósito: `rawPayload` es JSONB que escriben el consumidor del webhook y el
 * reintegro con lo que manda MP (redactado), y su forma puede crecer. Acá se reconocen solo valores exactos (un `true`
 * literal, un estado de la lista) y cualquier otra cosa es «no». Así nada del payload (ids de MP, claves de
 * idempotencia, usuario que pidió el reintegro, texto del error, datos del pagador) llega al DTO.
 *
 * `refundedCents` = el máximo de `attempts[].refundedCents` del pago DE ESTE cobro (`mpPaymentId`, o `payment.id` del
 * payload): el reintegro automático de un duplicado es OTRO pago y no es un parcial de este. Sin ningún id, todos.
 */
export function chargeFlagsOf(rawPayload: unknown, o: { mpPaymentId?: string | null } = {}): ChargeFlags {
  const raw = objectOf(rawPayload) ?? {};
  const f = objectOf(raw.flags) ?? {};
  const lapsed = typeof f.lapsed === "string" && LAPSES.has(f.lapsed) ? (f.lapsed as HoldLapse) : null;

  const dups = Array.isArray(raw.duplicates) ? raw.duplicates.slice(0, MAX_DUPLICATES_READ).map(objectOf).filter((d) => d !== null) : [];
  let failed = false;
  let pending = false;
  let done = false;
  for (const d of dups) {
    const st = objectOf(d.refund)?.state;
    if (st === "failed") failed = true;
    else if (st === "pending" || st === "requested") pending = true;
    else if (st === "done") done = true;
  }
  const duplicateRefund = failed ? "failed" : pending ? "pending" : done ? "done" : null;

  const rf = objectOf(raw.refund);
  const rs = rf?.state;
  const refundState = rs === "requested" || rs === "failed" ? rs : null;
  // Solo una fecha ISO legible: cualquier otra cosa es «sin fecha» y el pedido sigue «en curso» (fail closed).
  const ra = rf?.requestedAt;
  const refundRequestedAt = typeof ra === "string" && Number.isFinite(Date.parse(ra)) ? ra : null;
  const ea = rf?.exhaustedAt;
  const portalRefundOpen =
    rf?.via === "portal" && refundState !== null && !(typeof ea === "string" && Number.isFinite(Date.parse(ea)));

  const payId = o.mpPaymentId ?? objectOf(raw.payment)?.id;
  const ownId = typeof payId === "string" || typeof payId === "number" ? String(payId) : null;
  let refundedCents = 0;
  const attempts = Array.isArray(raw.attempts) ? raw.attempts.slice(-MAX_ATTEMPTS_READ) : [];
  for (const a of attempts.map(objectOf)) {
    if (!a) continue;
    if (ownId !== null && String(a.id) !== ownId) continue;
    const c = a.refundedCents;
    if (typeof c === "number" && Number.isInteger(c) && c > refundedCents) refundedCents = c;
  }

  return {
    duplicate: f.duplicate === true || dups.length > 0,
    amountMismatch: f.amountMismatch === true || f.amount_mismatch === true,
    lapsed,
    duplicateRefund,
    refundState,
    refundRequestedAt,
    refundedCents,
    portalRefundOpen,
  };
}

/** Tolerancia del control de monto del webhook (§25.6: «monto ±5 centavos»). Fuera de esto, el aviso. */
export const AMOUNT_TOLERANCE_CENTS = 5;

/**
 * Avisos del cobro (C-TP9 `notices`). Cada uno sale de columnas que el guard de M18 escribe una sola vez, o de la
 * bandera del webhook:
 * - `late-after-cancel`: se pagó (o reintegró) un cobro que ya estaba anulado (el guard deja entrar el pago tardío
 *   y conserva `cancelledAt`: «un pago aprobado siempre se registra»);
 * - `amount-mismatch`: lo acreditado difiere del monto en más de 5 centavos, o el webhook lo marcó;
 * - `partial-refund`: MP lo informa como `approved` con `status_detail = partially_refunded`;
 * - `disputed`: en mediación o con contracargo;
 * - `duplicate`: el webhook lo marcó (el turno ya estaba cobrado), o `siblingPaid` (otro cobro FULL pagado del
 *   mismo turno en la misma lectura).
 * CF5:
 * - `partial-refund` también con `refundedCents > 0` (F4: el parcial de MP casi nunca actualiza `status_detail`);
 * - `duplicate-refunded` / `refund-pending` / `refund-failed`: el reintegro automático del duplicado (D-CF5-8) y el
 *   pedido desde la app, mientras el cobro siga PAID (ya REFUNDED, el pedido terminó);
 * - `slot-blocked`: anulado porque el profesional bloqueó el horario, o pagado con el horario bloqueado (D-CF5-9). Si
 *   además se pagó después de anulado, reemplaza a `late-after-cancel` (es el mismo hecho, con su motivo);
 * - `late-hold`: el pago de la reserva llegó fuera de término o con el horario ocupado (no hubo turno).
 */
export function chargeNoticesOf(r: OnlineChargeRow, o: { siblingPaid?: boolean } = {}): OnlineChargeNotice[] {
  const out: OnlineChargeNotice[] = [];
  const paid = r.status === "PAID" || r.status === "REFUNDED";
  const blocked = r.cancelReason === "slot_blocked" || r.flags.lapsed === "blocked";
  if (r.flags.duplicate || (paid && o.siblingPaid)) out.push("duplicate");
  if (paid && r.cancelledAt && !blocked) out.push("late-after-cancel");
  if (r.status === "PAID" && (r.mpStatusDetail === "partially_refunded" || r.flags.refundedCents > 0)) out.push("partial-refund");
  if (r.mpStatus === "in_mediation" || r.mpStatus === "charged_back") out.push("disputed");
  if (
    r.flags.amountMismatch ||
    (r.paidAmountCents != null && Math.abs(r.paidAmountCents - r.amountCents) > AMOUNT_TOLERANCE_CENTS)
  ) {
    out.push("amount-mismatch");
  }
  if (r.flags.duplicateRefund === "done") out.push("duplicate-refunded");
  if (r.status === "PAID" && (r.flags.refundState === "requested" || r.flags.duplicateRefund === "pending")) out.push("refund-pending");
  if (r.status === "PAID" && (r.flags.refundState === "failed" || r.flags.duplicateRefund === "failed")) out.push("refund-failed");
  if (blocked) out.push("slot-blocked");
  if (r.flags.lapsed === "late" || r.flags.lapsed === "occupied") out.push("late-hold");
  return out;
}

/** URL pública del link (`/pagar/<token>`, TP-3i). Sin token (cobro del turnero) → null. */
export function paymentLinkUrl(appUrl: string, publicToken: string | null): string | null {
  if (!publicToken || !/^[A-Za-z0-9_-]{22}$/.test(publicToken)) return null;
  return `${appUrl.replace(/\/+$/, "")}/pagar/${publicToken}`;
}

export type ChargeViewContext = {
  appUrl: string;
  /** ¿El viewer puede anular/reenviar ESTE cobro? (`canCollectCopago` con el profesional del cobro, sin soporte). */
  canManage?: boolean;
  /** Otro cobro FULL del mismo turno ya está pagado (lo calcula el caller con todas las filas del turno). */
  siblingPaid?: boolean;
  // ── CF5 ──
  /** ¿El viewer puede imputar cobros de este profesional? (`canCollectCopago` sin soporte, D-CF5-6). */
  canImpute?: boolean;
  /** `refundPermission(...)` del viewer para este cobro (D-CF5-7). Ausente = sin reintegro. */
  refund?: RefundPermission;
  /** El turno desde el que se mira (drawer del turno): si es el destino de la imputación, la vista dice «in». */
  perspectiveBookingId?: string | null;
  /** Reloj para decidir si un reintegro `requested` ya es viejo (CF5 ZA-1). Default: ahora (los tests lo fijan). */
  now?: Date;
  /**
   * [PP-STAFF3] Hallazgo 107: el pago del plan ya cubrió sesiones que no se pueden revertir (`plan-consumed`, P1). Lo
   * calcula el lector con `planConsumedChargeIdsInTx` (la misma regla que `beginChargeRefundInTx`).
   */
  planConsumed?: boolean;
};

/** La imputación del cobro vista desde el cobro (`out`) o desde el turno destino (`in`). */
function imputationViewOf(r: OnlineChargeRow, perspective: string | null | undefined): ChargeImputationView {
  if (!r.imputedBookingId || !r.imputedKind) return null;
  if (perspective && perspective === r.imputedBookingId) {
    const fromLabel = !r.bookingId
      ? IMPUTATION_VIEW_COPY.fromFreeLink
      : r.booking
        ? IMPUTATION_VIEW_COPY.fromBooking(bookingWhenLabel(r.booking.scheduledFor))
        : IMPUTATION_VIEW_COPY.fromUnknown;
    return { direction: "in", fromBookingId: r.bookingId, fromLabel, kind: r.imputedKind };
  }
  return {
    direction: "out",
    bookingId: r.imputedBookingId,
    whenLabel: r.imputedBooking ? bookingWhenLabel(r.imputedBooking.scheduledFor) : "",
    kind: r.imputedKind,
  };
}

/**
 * Qué puede hacer el viewer con el cobro. Mismas reglas puras que el server (`imputationBlocker` / `refundBlocker`),
 * con lo que trajo el lector: el botón y la action no pueden divergir, y el server las vuelve a correr bajo lock.
 * - imputar: el contexto lo permite y el cobro es imputable. Un cobro con turno cuyo turno no vino en la fila → no
 *   (fail closed: sin el estado del origen no se sabe si sigue vivo);
 * - reintegrar: el permiso del contexto, solo sobre un PAID sin reclamo (en curso → `refundPending`, la UI lo explica).
 *   CF5 ZA-1: un pedido `requested` viejo deja de ser `refundPending` y vuelve el botón (reintento con la misma clave);
 *   el aviso «Reintegro en curso» se mantiene (no se sabe si MP lo hizo) y la imputación sigue bloqueada.
 */
function actionsViewOf(r: OnlineChargeRow, ctx: ChargeViewContext): ChargeActionsView {
  const now = ctx.now ?? new Date();
  const refundPending =
    r.status === "PAID" && r.flags.refundState === "requested" && !refundRequestStale(r.flags.refundRequestedAt, now);
  let impute = false;
  // [PP-STAFF3] Un pago del plan no se imputa a un turno: su plata ya se reparte entre los turnos del plan por las
  // asignaciones (M28). Lo decide `imputationBlocker` (`plan-charge`, H-STAFF3-1): la misma regla que la action.
  if (ctx.canImpute && (r.bookingId == null || r.booking)) {
    const b = r.booking;
    impute =
      imputationBlocker({
        status: r.status,
        imputedBookingId: r.imputedBookingId ?? null,
        source:
          r.bookingId == null || !b
            ? null
            : {
                status: b.status,
                paymentStatus: b.paymentStatus ?? "UNPAID",
                copagoPaymentMethod: b.copagoPaymentMethod ?? null,
                copagoCollectedById: b.copagoCollectedById ?? null,
              },
        mpStatus: r.mpStatus,
        refundedCents: r.flags.refundedCents,
        refundState: r.flags.refundState,
        portalRefundOpen: r.flags.portalRefundOpen,
        programId: r.programId ?? null,
        // BC3 (M33): el link del cargo nunca se imputa; la seña que consume un cargo vivo, tampoco (si el lector lo trajo).
        feeLink: r.feeId != null,
        feeApplied: r.feeApplied === true,
      }) === null;
  }
  const rb = refundBlocker({
    status: r.status,
    mpStatus: r.mpStatus,
    refundState: r.flags.refundState,
    requestedAt: r.flags.refundRequestedAt,
    now,
    feeApplied: r.feeApplied === true,
  });
  const refund = rb === null || rb === "refund-pending" ? (ctx.refund ?? null) : null;
  // [PP-STAFF3] Hallazgo 107: con permiso pero sin poder (sesiones del plan ya realizadas), el botón sale deshabilitado
  // y explicado ANTES de la verificación en dos pasos. En curso manda (la UI no pide dos veces).
  const refundBlocked = refund && !refundPending && r.programId && ctx.planConsumed ? ("plan-consumed" as const) : null;
  // La clave solo cuando hay bloqueo: la forma de `actions` está fijada por los tests de CF5 (`toEqual`).
  return refundBlocked ? { impute, refund, refundPending, refundBlocked } : { impute, refund, refundPending };
}

/**
 * [PP-PAY] De dónde vino el cobro, para Cobros y el drawer (C-PP-M1: «Link de pago · desde el portal»; C-PP-M5: «Pago
 * del plan»). Sin enum nuevo (D-PP-2): un LINK con key `portal:` lo creó el paciente; con `programId` es el pago del
 * plan (del staff `plan:…` o del portal `portal:plan:…`). La key se lee con `parsePortalChargeKey` (K-PAY), la misma
 * regla que usa el webhook para tratar los anulados del portal como duplicados (M2): si las dos lecturas divergieran,
 * Cobros diría «desde el portal» de un cobro que el webhook no reconoce.
 */
export function chargeSourceOf(r: Pick<OnlineChargeRow, "origin" | "idempotencyKey" | "programId" | "feeId">): ChargeSource {
  if (r.origin === "TURNERO") return "turnero";
  // BC3: el link de un cargo por ausencia (staff `fee:` o portal `portal:fee:`) se rotula por el cargo.
  if (r.feeId) return "fee";
  const portal = parsePortalChargeKey(r.idempotencyKey) != null;
  if (r.programId) return portal ? "plan-portal" : "plan";
  return portal ? "portal" : "link";
}

export function chargeViewOf(r: OnlineChargeRow, ctx: ChargeViewContext): OnlineChargeView & { source: ChargeSource } {
  const receiptView =
    r.status === "PAID" || r.status === "REFUNDED"
      ? buildMpReceipt({
          mpPaymentId: r.mpPaymentId,
          approvedAt: r.approvedAt,
          paidAmountCents: r.paidAmountCents,
          paymentMethodId: r.paymentMethodId,
          paymentTypeId: r.paymentTypeId,
          installments: r.installments,
          mpStatus: r.mpStatus,
          refundedAt: r.refundedAt,
        })
      : null;
  const account = { kind: r.accountKind, practitionerName: r.accountKind === "PRACTITIONER" ? r.practitionerName : null };
  const url = r.origin === "LINK" ? paymentLinkUrl(ctx.appUrl, r.publicToken) : null;
  const live = r.status === "ACTIVE";
  return {
    id: r.id,
    origin: r.origin,
    kind: r.kind,
    status: r.status,
    statusLabel: CHARGE_STATUS_LABEL[r.status],
    amountCents: r.amountCents,
    concept: r.origin === "LINK" ? r.concept : null,
    createdAt: r.createdAt.toISOString(),
    expiresAt: r.expiresAt.toISOString(),
    practitionerName: r.practitionerName,
    accountKind: r.accountKind,
    receipt: receiptView
      ? {
          ...chargeReceiptOf(receiptView),
          paymentMethodId: r.paymentMethodId,
          paymentTypeId: r.paymentTypeId,
          installments: r.installments,
          mpStatus: r.mpStatus,
          account,
        }
      : null,
    // La URL solo para quien puede re-compartirla: el token es la llave de pago del link (C-TP9).
    link: url && ctx.canManage ? { url, canCancel: live, canResend: live } : null,
    notices: chargeNoticesOf(r, { siblingPaid: ctx.siblingPaid }),
    imputation: imputationViewOf(r, ctx.perspectiveBookingId),
    actions: actionsViewOf(r, ctx),
    source: chargeSourceOf(r),
  };
}

/**
 * Cobros FULL pagados de más en un mismo turno: el segundo (por fecha de aprobación) es el duplicado. Devuelve los
 * ids a marcar. El primero no se marca: es el cobro «bueno».
 */
export function duplicatePaidIds(rows: Pick<OnlineChargeRow, "id" | "bookingId" | "kind" | "status" | "approvedAt">[]): Set<string> {
  const byBooking = new Map<string, { id: string; at: number }[]>();
  for (const r of rows) {
    if (!r.bookingId || r.kind !== "FULL" || (r.status !== "PAID" && r.status !== "REFUNDED")) continue;
    const list = byBooking.get(r.bookingId) ?? [];
    list.push({ id: r.id, at: r.approvedAt?.getTime() ?? 0 });
    byBooking.set(r.bookingId, list);
  }
  const out = new Set<string>();
  for (const list of byBooking.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
    for (const x of list.slice(1)) out.add(x.id);
  }
  return out;
}

// ── /cobros: cursor y período ───────────────────────────────────────────────────────────────────────────────────────

export const ONLINE_CHARGES_PAGE_SIZE = 50;

/** Cursor opaco de keyset (`createdAt` desc, `id` desc): base64url de `<iso>|<id>`. */
export function encodeChargesCursor(r: { createdAt: Date; id: string }): string {
  return Buffer.from(`${r.createdAt.toISOString()}|${r.id}`, "utf8").toString("base64url");
}

/** Cursor inválido → null (la action lo rechaza: un cursor roto no puede volver a la primera página en silencio). */
export function decodeChargesCursor(c: string): { createdAt: Date; id: string } | null {
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(c)) return null;
  const raw = Buffer.from(c, "base64url").toString("utf8");
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)\|([A-Za-z0-9_-]{1,64})$/.exec(raw);
  if (!m) return null;
  const createdAt = new Date(m[1]);
  return Number.isNaN(createdAt.getTime()) ? null : { createdAt, id: m[2] };
}

/** Períodos del filtro de `/cobros` (TP-3g los pone en la URL): últimos N días o un mes calendario AR. */
export const CHARGE_PERIODS = ["7d", "30d", "90d"] as const;
export type ChargePeriod = (typeof CHARGE_PERIODS)[number] | `${number}-${number}`;

export function isChargePeriod(p: string): p is ChargePeriod {
  return (CHARGE_PERIODS as readonly string[]).includes(p) || /^\d{4}-(0[1-9]|1[0-2])$/.test(p);
}

/**
 * Rango [from, to) de `createdAt` para el período. Un mes es el mes calendario de ARGENTINA (`2026-10` = del 1/10
 * 00:00 AR al 1/11 00:00 AR), no el del host: en Vercel (UTC) el 31/10 a las 22:00 AR ya es noviembre. AR no tiene
 * horario de verano, así que el offset es fijo.
 */
export function chargePeriodRange(p: ChargePeriod, now: Date): { from: Date; to: Date | null } {
  const days = p === "7d" ? 7 : p === "30d" ? 30 : p === "90d" ? 90 : null;
  if (days !== null) return { from: new Date(now.getTime() - days * 86_400_000), to: null };
  const [y, m] = p.split("-").map(Number);
  const from = new Date(`${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-01T00:00:00.000-03:00`);
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  const to = new Date(`${String(ny).padStart(4, "0")}-${String(nm).padStart(2, "0")}-01T00:00:00.000-03:00`);
  return { from, to };
}
