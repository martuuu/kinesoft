/**
 * [PP-K-PAY] Pago de un turno desde el portal, puro (C-PP-M1 del plan §33 §5.3; C-PP6 para el concepto). Sin DB, sin
 * red, sin reloj propio. Lo consumen PAY (W2: `lib/portal-payments-internal.ts`, la action y la tx) y UI-PAY (W4: la hoja
 * «Pagar» con las opciones que el server acepta).
 *
 * Regla de esta sesión: los montos NO tienen fórmula propia. La seña sale de `decideOnlineCharge` (la del turnero, con la
 * política del consultorio) y «lo que falta» de `linkAmountFor` (la de los links del staff); el bloqueo, de
 * `bookingLinkBlock`. Si el portal tuviera su copia, podría cobrar una seña distinta de la del turnero o un resto
 * distinto del que cobra la Secretaría (lo fija `[PP-KPAY2]` con paridad contra esos símbolos).
 *
 * El cobro es un `OnlineCharge` LINK (D-PP-2, sin `OnlineChargeOrigin.PORTAL`: ADD VALUE no corre en una tx y deja el
 * rollback inseguro) con `idempotencyKey = portal:<bookingId>:<DEPOSIT|REST>:<uuid de la hoja>` y
 * `createdByUserId` = el paciente. Se reusa `/pagar/[token]` entero.
 */
import { decideOnlineCharge, type ChargeKind, type OnlineChargePolicy } from "@/lib/online-charge-logic";
import {
  bookingLinkBlock,
  linkAmountFor,
  PAYMENT_LINK_EXTRA_COPY,
  type LinkBookingFacts,
} from "@/lib/payment-links-logic";
import { PAYMENT_LINK_COPY } from "@/lib/online-payments-copy";
import type { ChargeCancelReason } from "@/lib/online-payments-types";
import { toARDateKey, toARDow, toARMinutes } from "@/lib/datetime-ar";
import { portalOffersBookingPay, type PlanPaymentMode } from "@/lib/plan-payment-logic";

/** Qué paga el paciente: una seña (DEPOSIT, no marca el copago: TP-D7) o lo que falta (REST = FULL, lo marca). */
export type PortalPayPurpose = "DEPOSIT" | "REST";
export const PORTAL_PAY_PURPOSES = ["DEPOSIT", "REST"] as const satisfies readonly PortalPayPurpose[];

/** Un cobro con turno EFECTIVO = este (`effectiveBookingWhere`), en ACTIVE, AUTHORIZED o PAID. `kind` = el efectivo. */
export type PortalChargeFacts = {
  id: string;
  origin: "TURNERO" | "LINK";
  kind: ChargeKind;
  status: string;
  idempotencyKey: string | null;
  amountCents: number;
  expiresAt: Date;
};

export type PortalBookingPaymentInput = {
  now: Date;
  /** `loadPublicChargeContext(tenantId, booking.practitionerId)` tal cual (regla del turnero: cuenta propia o la del consultorio). */
  ctx: { connectMode: string; policy: OnlineChargePolicy | null; account: { kind: "PRACTITIONER" | "CLINIC" } | null };
  /** La ficha del paciente del portal en este consultorio (`requirePortalPatient`). */
  patientId: string;
  booking: {
    id: string;
    patientId: string | null;
    status: "PENDING" | "CONFIRMED" | "CANCELLED" | "NO_SHOW" | "COMPLETED";
    paymentStatus: "UNPAID" | "AUTHORIZED" | "PAID" | "REFUNDED" | "FAILED";
    scheduledFor: Date | string;
    /** `resolveLinkCopagoInTx` (la precedencia de la agenda y del cobro a mano, AUDIT §5.5). */
    resolvedCopagoCents: number;
    /** `Booking.onlineDepositCents`: señas efectivas PAID + asignaciones vivas del plan (M28). */
    onlineDepositCents: number;
    /** `isUnpaidPublicPending`: reserva del turnero esperando su pago. */
    publicHold: boolean;
    /** `Payment` legado PAID/AUTHORIZED. */
    legacyPaid: boolean;
    programId: string | null;
  };
  /** Modo efectivo del plan (`effectivePlanPaymentMode`) si el turno es de un plan; null si es suelto. */
  planPaymentMode: PlanPaymentMode | null;
  charges: readonly PortalChargeFacts[];
  /** El link vivo del pago del plan (único parcial de M28), si el turno es de un plan y lo hay. */
  planLiveLink: { id: string; status: "ACTIVE" | "AUTHORIZED" } | null;
};

/**
 * Qué hacer con el link del turno para ESTE propósito:
 *   - `reuse`: devolver el `/pagar` de ese cobro (no se crea nada);
 *   - `create`: en la misma tx con el turno bloqueado, anular `cancelChargeIds` (motivo `PORTAL_REPLACED_LINK_REASON`) y
 *     el pago del plan `cancelPlanChargeId` si lo hay (§2.2: «desde el portal anula el del plan»), y crear el nuevo.
 */
export type PortalLinkAction =
  | { action: "reuse"; chargeId: string; by: "staff" | "portal" }
  | { action: "create"; cancelChargeIds: string[]; cancelPlanChargeId: string | null };

export type PortalPayOption = {
  purpose: PortalPayPurpose;
  chargeKind: "FULL" | "DEPOSIT";
  amountCents: number;
  link: PortalLinkAction;
};

export type PortalPayUnavailable =
  | "off"
  | "no-account"
  | "not-yours"
  | "status"
  | "plan-total"
  | "paid"
  | "hold"
  | "in-flight"
  | "nothing-due";

export type PortalBookingPayment =
  | { kind: "unavailable"; reason: PortalPayUnavailable }
  | { kind: "payable"; options: PortalPayOption[] };

/** Motivo de anulación del link que el portal reemplaza (el mismo que «Anular» del staff, §2.2 del diseño). */
export const PORTAL_REPLACED_LINK_REASON: ChargeCancelReason = "manual";

/** C-PP-M1: el link del portal vence a las 24 h. */
export const PORTAL_LINK_TTL_MS = 24 * 60 * 60 * 1000;
export function portalLinkExpiresAt(now: Date): Date {
  return new Date(now.getTime() + PORTAL_LINK_TTL_MS);
}

// ── Claves ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `portal:<bookingId>:<DEPOSIT|REST>:<uuid de la hoja>` (C-PP-M1, literal; replay = mismo cobro). ≤ 120 por el CHECK
 * `OnlineCharge_idempotencyKey_check` (8..120): 7 + 40 + 1 + 7 + 1 + 36 = 92 en el peor caso. Un id o uuid sin esa forma
 * tira: el zod de la action ya los frenó, y una key con «:» de más se leería como otro turno o propósito.
 */
export function portalBookingIdempotencyKey(bookingId: string, purpose: PortalPayPurpose, sheetUuid: string): string {
  if (!ID_RE.test(bookingId)) throw new RangeError("portalBookingIdempotencyKey: bookingId inválido");
  if (purpose !== "DEPOSIT" && purpose !== "REST") throw new RangeError("portalBookingIdempotencyKey: propósito inválido");
  if (!UUID_RE.test(sheetUuid)) throw new RangeError("portalBookingIdempotencyKey: uuid inválido");
  return `portal:${bookingId}:${purpose}:${sheetUuid}`;
}

/**
 * Lee una key del portal (Cobros: «Link de pago · desde el portal»; el reuso por propósito). Turno:
 * `portal:<bookingId>:<DEPOSIT|REST>:<uuid>`; plan: `portal:plan:<programId>:<uuid>` (`planPaymentIdempotencyKey`);
 * cargo por ausencia (BC3): `portal:fee:<feeId>:<uuid>` (`portalFeeIdempotencyKey`).
 * Un cuid nunca es «plan», así que no hay ambigüedad. Cualquier otra cosa (staff `link:`, turnero `pub:`) → null.
 */
export function parsePortalChargeKey(
  key: string | null | undefined
):
  | { via: "portal"; bookingId: string; purpose: PortalPayPurpose }
  | { via: "portal"; programId: string }
  | { via: "portal"; feeId: string }
  | null {
  if (!key || !key.startsWith("portal:")) return null;
  const parts = key.split(":");
  if (parts.length !== 4 || !UUID_RE.test(parts[3])) return null;
  if (parts[1] === "plan") return ID_RE.test(parts[2]) ? { via: "portal", programId: parts[2] } : null;
  // BC3 (C-AUS8, AUS-P): «Pagar» de un cargo por ausencia desde el estado de cuenta, `portal:fee:<feeId>:<uuid>`. Un cuid
  // nunca es «fee» (como «plan»): sin ambigüedad con un turno.
  if (parts[1] === "fee") return ID_RE.test(parts[2]) ? { via: "portal", feeId: parts[2] } : null;
  if (!ID_RE.test(parts[1]) || (parts[2] !== "DEPOSIT" && parts[2] !== "REST")) return null;
  return { via: "portal", bookingId: parts[1], purpose: parts[2] };
}

// ── Concepto (C-PP6) ────────────────────────────────────────────────────────────────────────────────────────────────

const AR_DOW_SHORT = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"] as const;

/**
 * C-PP6, literal: «Seña del turno del lun 10/11 10:30». Sin servicio, profesional ni nada clínico: el concepto lo ven
 * el paciente, Mercado Pago y la recepción. Día y hora AR con `lib/datetime-ar.ts` (en Vercel, UTC, un turno de las 23:30
 * AR es del día siguiente). REST = «Saldo del turno del …» (default de esta sesión, a juego con «Saldo del plan»).
 * No reusa `bookingWhenLabel` porque esa forma lleva «a las» y el contrato no.
 */
export function portalChargeConcept(purpose: PortalPayPurpose, scheduledFor: Date | string): string {
  const d = typeof scheduledFor === "string" ? new Date(scheduledFor) : scheduledFor;
  const head = purpose === "DEPOSIT" ? "Seña del turno" : "Saldo del turno";
  if (Number.isNaN(d.getTime())) return head;
  const [, mm, dd] = toARDateKey(d).split("-");
  const min = toARMinutes(d);
  const hh = String(Math.floor(min / 60)).padStart(2, "0");
  const mi = String(min % 60).padStart(2, "0");
  return `${head} del ${AR_DOW_SHORT[toARDow(d)]} ${dd}/${mm} ${hh}:${mi}`;
}

// ── Link: las 4 ramas de `bookingLinkBlock` para el portal ──────────────────────────────────────────────────────────

const purposeOfKind = (k: ChargeKind): PortalPayPurpose => (k === "DEPOSIT" ? "DEPOSIT" : "REST");
const isLiveLink = (c: PortalChargeFacts) => c.origin === "LINK" && c.status === "ACTIVE";

/**
 * C-PP-M1 (`bookingLinkBlock` para el portal):
 *   - algo AUTHORIZED (link del turno o pago del plan) → `blocked` (MP retiene un pago que puede acreditarse);
 *   - link vivo del STAFF → se reusa su `/pagar` (es la única opción: lo armó la recepción);
 *   - link vivo del PORTAL con el mismo propósito → se reusa;
 *   - link vivo del PORTAL con otro propósito y ACTIVE → se anula y se crea.
 * Dos defensas de esta sesión (no cambian el contrato, evitan cobrar un monto viejo; ver reporte):
 *   - mismo propósito con OTRO monto (cambió el copago o se pagó una seña) → se anula y se crea;
 *   - un ACTIVE ya vencido por reloj (el cron todavía no lo pasó a EXPIRED) no se reusa: su `/pagar` diría «vencido».
 * El único parcial `OnlineCharge_bookingId_live_link_key` deja a lo sumo un link vivo por turno: «crear» siempre anula el
 * que haya.
 */
export function portalLinkAction(i: {
  charges: readonly PortalChargeFacts[];
  purpose: PortalPayPurpose;
  amountCents: number;
  planLiveLink: PortalBookingPaymentInput["planLiveLink"];
  now: Date;
}): PortalLinkAction | { action: "blocked" } {
  if (i.charges.some((c) => c.status === "AUTHORIZED") || i.planLiveLink?.status === "AUTHORIZED") return { action: "blocked" };
  const live = i.charges.filter(isLiveLink).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const fresh = live.filter((c) => c.expiresAt.getTime() > i.now.getTime());
  const staff = fresh.find((c) => !parsePortalChargeKey(c.idempotencyKey));
  if (staff) return { action: "reuse", chargeId: staff.id, by: "staff" };
  const same = fresh.find((c) => purposeOfKind(c.kind) === i.purpose && c.amountCents === i.amountCents);
  if (same) return { action: "reuse", chargeId: same.id, by: "portal" };
  return {
    action: "create",
    cancelChargeIds: live.map((c) => c.id),
    cancelPlanChargeId: i.planLiveLink?.status === "ACTIVE" ? i.planLiveLink.id : null,
  };
}

// ── C-PSM7 · turnos de plan sin seña por turno ──────────────────────────────────────────────────────────────────────

/**
 * C-PSM7 (CF6b, ADR-052): ¿el turno admite una seña POR TURNO (DEPOSIT)? No si es de un plan (`programId != null`), para
 * todos los planes, con foto o sin ella: el plan tiene su propia seña y una seña por turno encima cobraría dos veces el
 * adelanto. Una sola regla para el portal (`decidePortalBookingPayment`) y el link del equipo (`purpose: DEPOSIT` se
 * rechaza con `PLAN_BOOKING_NO_DEPOSIT_COPY`, PSM-BK en `lib/payment-links.ts`). REST/FULL no cambia.
 */
export function perBookingDepositAllowed(b: { programId: string | null }): boolean {
  return b.programId == null;
}

/** Copy del rechazo del link DEPOSIT del equipo en un turno de plan (default de PSM-K2; C-PSM7 no fija el texto). */
export const PLAN_BOOKING_NO_DEPOSIT_COPY = "Este turno es de un plan: no lleva seña por turno. La seña se cobra desde el plan.";

// ── Decisión ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** `bookingLinkBlock` devuelve copy del staff: se traduce por identidad de la constante (no por texto). */
function blockReason(copy: string): PortalPayUnavailable {
  if (copy === PAYMENT_LINK_EXTRA_COPY.bookingInactive) return "status";
  if (copy === PAYMENT_LINK_COPY.alreadyPaid) return "paid";
  if (copy === PAYMENT_LINK_EXTRA_COPY.publicHold) return "hold";
  // `inFlight` y cualquier motivo que `bookingLinkBlock` sume mañana: fail closed como «en proceso».
  return "in-flight";
}

/**
 * C-PP-M1: ¿se puede pagar este turno desde el portal y con qué opciones? El server la llama DENTRO de la tx con el
 * turno bloqueado (Booking FOR UPDATE → cobros), con los montos que ella devuelve y nunca con los del cliente.
 *
 * Gates, en orden:
 *   1. Turno de la ficha (si no, `not-yours`: mismo copy que inexistente, antes que nada que hable del consultorio).
 *   2. `decideOnlineCharge` con la política y la cuenta de `loadPublicChargeContext`: MP apagado, sin política, OFF o
 *      política inválida → `off`; sin cuenta ACTIVE → `no-account` (la regla del turnero, sin copiarla). Después,
 *      CONFIRMED o COMPLETED (`status`).
 *   3. Turno de un plan cobrado TOTAL → `plan-total` (se paga con «Pagar el plan», §2.1).
 *   4. `bookingLinkBlock` (cobrado, en hold, en proceso; el link vivo lo decide `portalLinkAction`) y el pago del plan
 *      AUTHORIZED → en proceso.
 * Opciones:
 *   - DEPOSIT: la seña de la política (`decideOnlineCharge` con `payNow`, `chargeKind = DEPOSIT`) solo si el turno no
 *     tiene nada de antemano (`onlineDepositCents = 0`) y `linkAmountFor("DEPOSIT")` la acepta (menor que lo que falta,
 *     $1..$1.000.000). Con COPAGO no hay seña. CF6b (C-PSM7): **nunca en un turno de plan** (`programId != null`), con
 *     foto o sin ella: el plan tiene su propia seña (`PlanDeposit`). Lo existente no se migra: el link vivo del staff se
 *     sigue reusando abajo (se puede pagar hasta vencer).
 *   - REST: `linkAmountFor("REST")` = copago resuelto − señas (FULL). En un turno de plan sigue según `planPaymentMode`.
 * Sin ninguna → `nothing-due`.
 */
export function decidePortalBookingPayment(i: PortalBookingPaymentInput): PortalBookingPayment {
  const b = i.booking;
  // Primero la ficha (C-PP5): un turno ajeno responde igual que uno inexistente, sin revelar si su profesional tiene
  // Mercado Pago conectado.
  if (b.patientId == null || b.patientId !== i.patientId) return { kind: "unavailable", reason: "not-yours" };
  const gate = decideOnlineCharge({
    connectMode: i.ctx.connectMode,
    policy: i.ctx.policy,
    account: i.ctx.account,
    payNow: true,
    copagoCents: b.resolvedCopagoCents,
  });
  if (gate.kind === "none" && (gate.reason === "off" || gate.reason === "no-account")) {
    return { kind: "unavailable", reason: gate.reason };
  }
  if (b.status !== "CONFIRMED" && b.status !== "COMPLETED") return { kind: "unavailable", reason: "status" };
  if (b.programId != null && !portalOffersBookingPay(i.planPaymentMode ?? "PER_BOOKING")) {
    return { kind: "unavailable", reason: "plan-total" };
  }

  // El link vivo (LINK ACTIVE) no bloquea acá: lo resuelve `portalLinkAction` (reusar o reemplazar).
  const facts: LinkBookingFacts = {
    status: b.status,
    paymentStatus: b.paymentStatus,
    publicHold: b.publicHold,
    legacyPaid: b.legacyPaid,
    charges: i.charges
      .filter((c) => !isLiveLink(c))
      .map((c) => ({ origin: c.origin, kind: c.kind, status: c.status })),
  };
  const block = bookingLinkBlock(facts);
  if (block) return { kind: "unavailable", reason: blockReason(block) };
  if (i.planLiveLink?.status === "AUTHORIZED" || i.charges.some((c) => c.status === "AUTHORIZED")) {
    return { kind: "unavailable", reason: "in-flight" };
  }

  // Link vivo del staff: es lo único que se ofrece (su monto y propósito los decidió la recepción).
  const staffAction = portalLinkAction({ charges: i.charges, purpose: "REST", amountCents: -1, planLiveLink: i.planLiveLink, now: i.now });
  if (staffAction.action === "reuse" && staffAction.by === "staff") {
    const c = i.charges.find((x) => x.id === staffAction.chargeId) as PortalChargeFacts;
    return {
      kind: "payable",
      options: [
        {
          purpose: purposeOfKind(c.kind),
          chargeKind: c.kind === "DEPOSIT" ? "DEPOSIT" : "FULL",
          amountCents: c.amountCents,
          link: staffAction,
        },
      ],
    };
  }

  const amounts: { purpose: PortalPayPurpose; chargeKind: "FULL" | "DEPOSIT"; amountCents: number }[] = [];
  const policy = i.ctx.policy;
  if (
    perBookingDepositAllowed(b) &&
    policy &&
    policy.chargeKind !== "COPAGO" &&
    b.onlineDepositCents === 0 &&
    gate.kind === "charge" &&
    gate.chargeKind === "DEPOSIT"
  ) {
    const dep = linkAmountFor("DEPOSIT", {
      resolvedCopagoCents: b.resolvedCopagoCents,
      onlineDepositCents: b.onlineDepositCents,
      amountCents: gate.amountCents,
    });
    if (dep.ok && dep.kind === "DEPOSIT") amounts.push({ purpose: "DEPOSIT", chargeKind: "DEPOSIT", amountCents: dep.amountCents });
  }
  const rest = linkAmountFor("REST", { resolvedCopagoCents: b.resolvedCopagoCents, onlineDepositCents: b.onlineDepositCents });
  if (rest.ok && rest.kind === "FULL") amounts.push({ purpose: "REST", chargeKind: "FULL", amountCents: rest.amountCents });
  if (amounts.length === 0) return { kind: "unavailable", reason: "nothing-due" };

  const options: PortalPayOption[] = [];
  for (const a of amounts) {
    const link = portalLinkAction({ charges: i.charges, purpose: a.purpose, amountCents: a.amountCents, planLiveLink: i.planLiveLink, now: i.now });
    // No puede pasar (lo AUTHORIZED ya cortó arriba); fail closed si alguien cambia el orden.
    if (link.action === "blocked") return { kind: "unavailable", reason: "in-flight" };
    options.push({ ...a, link });
  }
  return { kind: "payable", options };
}

/** La opción que el paciente eligió en la hoja, o null si el server ya no la ofrece (cambió algo: se rechaza). */
export function pickPortalPayOption(d: PortalBookingPayment, purpose: PortalPayPurpose): PortalPayOption | null {
  return d.kind === "payable" ? d.options.find((o) => o.purpose === purpose) ?? null : null;
}

// ── Copy del portal (voseo; «seña», «link de pago», «Mercado Pago») ─────────────────────────────────────────────────

export const PORTAL_PAY_COPY = {
  payDeposit: "Pagar la seña",
  payRest: "Pagar el turno",
  payRestAfterDeposit: "Pagar lo que falta",
  unavailable: {
    off: "Este consultorio no tiene pagos online.",
    "no-account": "Este turno no se puede pagar online: lo pagás en el consultorio.",
    "not-yours": "Turno no encontrado.",
    status: "Solo podés pagar turnos confirmados o atendidos.",
    "plan-total": "Este turno es parte de tu plan: pagalo desde «Pagar el plan».",
    paid: "Este turno ya está pagado.",
    hold: "Este turno está esperando el pago de la reserva.",
    "in-flight": PAYMENT_LINK_COPY.inFlight,
    "nothing-due": "Este turno no tiene nada para pagar.",
  },
  /** Cobros (staff): el origen de un link creado por el paciente (C-PP-M1). */
  fromPortal: "Link de pago · desde el portal",
} as const satisfies { unavailable: Record<PortalPayUnavailable, string>; [k: string]: unknown };

// ── BC3 · «Pagar» un cargo por ausencia desde el estado de cuenta (C-AUS8, AUS-P) ───────────────────────────────────

/**
 * Mínimo que se cobra online por un cargo = `BOOKING_FEE_MIN_CENTS` ($1, D-AUS-12: una diferencia menor se cobra en el
 * consultorio). Copia del literal y no import: `lib/booking-fees-types.ts` trae zod, y este módulo lo leen Cobros y
 * `/pagar` (cliente) por `parsePortalChargeKey`. La paridad la fija `[AUS-P2]`.
 */
export const PORTAL_FEE_MIN_CENTS = 100;

/** Por qué el portal no ofrece «Pagar» un cargo. */
export type PortalFeePayUnavailable =
  | "not-yours"
  | "not-pending"
  | "nothing-due"
  | "off"
  | "no-online"
  | "no-account"
  | "in-flight";

/** Un link VIVO (ACTIVE o AUTHORIZED) del cargo (`OnlineCharge.feeId` = este; único parcial de M33: a lo sumo uno). */
export type PortalFeeChargeFacts = {
  id: string;
  status: string;
  idempotencyKey: string | null;
  amountCents: number;
  expiresAt: Date;
};

export type PortalFeePaymentInput = {
  now: Date;
  /** `mpConnectMode()` (o «off» con el consultorio suspendido, BO2-D). */
  connectMode: string;
  /** Hay cuenta ACTIVE que cobraría: la del profesional del cargo, o la del consultorio con `useClinicAccount`. */
  accountActive: boolean;
  /** La ficha del portal (`requirePortalPatient`). */
  patientId: string;
  fee: {
    id: string;
    patientId: string;
    status: string;
    /** `feeOwedCents` (AUS-K) del server: PENDING = monto − lo descontado de lo pagado; si no, 0. */
    owedCents: number;
    /** «Cobrar por Mercado Pago» de la versión de la regla que generó el cargo (`BookingFee.ruleId`). */
    chargeViaMp: boolean;
  };
  charges: readonly PortalFeeChargeFacts[];
};

/**
 * - `reuse`: devolver el `/pagar` de ese link (el automático o el reenvío del staff, o uno del portal con el mismo monto);
 * - `create`: con el turno y el cargo bloqueados, anular `cancelChargeIds` (motivo `manual`, E10) y crear el nuevo.
 */
export type PortalFeeLinkAction =
  | { action: "reuse"; chargeId: string; by: "staff" | "portal" }
  | { action: "create"; cancelChargeIds: string[] };

export type PortalFeePayment =
  | { kind: "unavailable"; reason: PortalFeePayUnavailable }
  | { kind: "payable"; amountCents: number; link: PortalFeeLinkAction };

/**
 * `portal:fee:<feeId>:<uuid de la hoja>` (C-AUS8, literal; = `portalFeeLinkIdempotencyKey` de AUS-K, que no valida).
 * 11 + 40 + 1 + 36 = 88 ≤ 120 (CHECK de M18). Un id o un uuid sin forma tira: una key con «:» de más se leería como otra.
 */
export function portalFeeIdempotencyKey(feeId: string, sheetUuid: string): string {
  if (!ID_RE.test(feeId)) throw new RangeError("portalFeeIdempotencyKey: feeId inválido");
  if (!UUID_RE.test(sheetUuid)) throw new RangeError("portalFeeIdempotencyKey: uuid inválido");
  return `portal:fee:${feeId}:${sheetUuid}`;
}

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * ¿Se puede pagar este cargo desde el portal y con qué link? El server la llama DENTRO de la tx con el turno y el cargo
 * bloqueados (C-AUS6: Booking → BookingFee → OnlineCharge), con el monto que devuelve y nunca con uno del cliente.
 *
 * Gates, en orden: de la ficha (`not-yours`, antes que nada que hable del consultorio) → PENDING (`not-pending`) → debe
 * ≥ $1 (`nothing-due`: menos se cobra en el consultorio, D-AUS-12) → MP prendido (`off`) → la regla cobra por MP
 * (`no-online`) → cuenta ACTIVE (`no-account`) → nada AUTHORIZED (`in-flight`).
 * Link (molde de `portalLinkAction`): el link vivo del STAFF fresco se reusa tal cual (lo armó el consultorio); uno del
 * PORTAL fresco con el mismo monto, también; un ACTIVE vencido por reloj o del portal con otro monto se anula y se crea.
 */
export function decidePortalFeePayment(i: PortalFeePaymentInput): PortalFeePayment {
  const f = i.fee;
  if (f.patientId !== i.patientId) return { kind: "unavailable", reason: "not-yours" };
  if (f.status !== "PENDING") return { kind: "unavailable", reason: "not-pending" };
  const owed = Number.isSafeInteger(f.owedCents) ? f.owedCents : 0;
  if (owed < PORTAL_FEE_MIN_CENTS) return { kind: "unavailable", reason: "nothing-due" };
  if (i.connectMode === "off") return { kind: "unavailable", reason: "off" };
  if (!f.chargeViaMp) return { kind: "unavailable", reason: "no-online" };
  if (!i.accountActive) return { kind: "unavailable", reason: "no-account" };
  if (i.charges.some((c) => c.status === "AUTHORIZED")) return { kind: "unavailable", reason: "in-flight" };

  const live = i.charges.filter((c) => c.status === "ACTIVE").sort(byId);
  const fresh = live.filter((c) => c.expiresAt.getTime() > i.now.getTime());
  const staff = fresh.find((c) => parsePortalChargeKey(c.idempotencyKey) == null);
  if (staff) return { kind: "payable", amountCents: staff.amountCents, link: { action: "reuse", chargeId: staff.id, by: "staff" } };
  const same = fresh.find((c) => c.amountCents === owed);
  if (same) return { kind: "payable", amountCents: owed, link: { action: "reuse", chargeId: same.id, by: "portal" } };
  return { kind: "payable", amountCents: owed, link: { action: "create", cancelChargeIds: live.map((c) => c.id) } };
}

/** Copy del cargo en el portal (voseo; sin servicio, profesional ni diagnóstico: C-AUS8). */
export const PORTAL_FEE_COPY = {
  pay: "Pagar el cargo",
  unavailable: {
    "not-yours": "Cargo no encontrado.",
    "not-pending": "Este cargo no tiene nada para pagar.",
    "nothing-due": "Este cargo lo pagás en el consultorio.",
    off: PORTAL_PAY_COPY.unavailable.off,
    "no-online": "Este cargo lo pagás en el consultorio.",
    "no-account": "Este cargo no se puede pagar online: lo pagás en el consultorio.",
    "in-flight": PAYMENT_LINK_COPY.inFlight,
  },
  /** Estado de cada cargo en «Cargos» del estado de cuenta. */
  status: {
    pending: "Pendiente",
    paid: "Pagado",
    prepaid: "Se descontó de lo que pagaste",
  },
} as const satisfies { unavailable: Record<PortalFeePayUnavailable, string>; [k: string]: unknown };
