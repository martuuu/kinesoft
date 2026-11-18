/**
 * [PP-K-PAY] Pago del plan, puro (C-PP-M5 del plan §33 §5.3; diseño `wip-20/pp-design-planpay.md` §2.8 y §5, con las
 * enmiendas del gate P1-P7 de su §10, que mandan). Sin DB, sin red, sin reloj propio (`now` entra por parámetro).
 *
 * Lo consumen:
 *   - PLANPAY-a (W2): el webhook (`allocatePlanChargeInTx`), «Aplicar saldo a favor» (`applyPlanCreditInTx`), el consumo
 *     del crédito en `commitPlanRowsInTx` (E-1) y el link del plan (`createPlanPaymentLinkInTx`);
 *   - PLANPAY-b (W3): cancelar el plan (P7, `releaseForPlanCancelInTx`) y el estado de cuenta del portal (P3);
 *   - UI-PAY / STAFF3 (W4): la vista «Pactado / Pagado / Falta pagar» y el copy.
 *
 * Por qué vive aparte y puro: la misma regla decide lo que el server ESCRIBE (filas de `OnlineChargeAllocation`) y lo
 * que la UI MUESTRA. Si fueran dos copias, la UI prometería cubrir un turno que el webhook no cubre. Y porque la base
 * (M28, `online_charge_allocation_guard()`) tiene sus propios topes: lo que proponga este módulo tiene que pasar ese
 * guard fila por fila, o el webhook aborta con P0001 y Mercado Pago reintenta para siempre (lo fija el test de
 * propiedades `[PP-KPAY22]`, que re-implementa el guard).
 *
 * Crédito del plan [E-2]: NO tiene filas. Es Σ amountCents de los pagos del plan PAID − Σ cents de sus asignaciones
 * vivas. Este módulo lo devuelve calculado, nunca lo «guarda».
 *
 * CF6b (M38, C-PSM6, PSM-K2): la seña del plan cobrada A MANO es la segunda fuente de asignaciones (`depositId`) y suma
 * al crédito igual que un pago del plan. Cada peso de cualquiera de las dos fuentes está en UNA sola de tres partes:
 * adentro del copago de un turno PAID cubierto entero, adentro de `onlineDepositCents` de un turno no PAID, o en el
 * crédito sin asignar. Por eso `planBalance` y `planPaymentView` NO suman un término por la seña (entra por el crédito) y
 * D-CF5-14 queda literal. Lo fija `[CF6-PSM-K2-4]` (600 semillas con el guard de M38 re-implementado).
 *
 * Plata 100 % en centavos `Int`. Una entrada que no es plata (float, negativo) tira `RangeError`: es un bug del caller
 * (un `Number()*100` en algún lado) y redondearla escondería un cobro de más o de menos (molde `distributePackage`).
 */
import { formatARS } from "@/lib/format";
import {
  planBalance,
  type PlanBalance,
  type PricingBookingStatus,
  type PricingPaymentStatus,
} from "@/lib/plan-pricing";
import {
  MAX_ONLINE_CHARGE_CENTS,
  MIN_ONLINE_CHARGE_CENTS,
  type ChargeStatus,
} from "@/lib/online-charge-logic";
import { PAYMENT_LINK_COPY, REFUND_COPY } from "@/lib/online-payments-copy";
import type { PlanDepositPaidVia, PlanDepositStatus } from "@/lib/plan-deposit-types";

// ── Modo de cobro del plan (M28 · decisión 8) ───────────────────────────────────────────────────────────────────────

/** `BookingPaymentPolicy.planPaymentMode` / `TreatmentProgram.paymentMode` (TEXT + CHECK en M28, sin enum). */
export type PlanPaymentMode = "PER_BOOKING" | "TOTAL" | "BOTH";
export const PLAN_PAYMENT_MODES = ["PER_BOOKING", "TOTAL", "BOTH"] as const satisfies readonly PlanPaymentMode[];

/**
 * El valor si es uno de los 3 del CHECK, o null. Mayúsculas exactas: el CHECK de M28 rechaza «total» o "" con 23514,
 * así que en la base nunca hay otra cosa; esto es la defensa ante un string que no salió de la base.
 */
export function asPlanPaymentMode(v: unknown): PlanPaymentMode | null {
  return typeof v === "string" && (PLAN_PAYMENT_MODES as readonly string[]).includes(v) ? (v as PlanPaymentMode) : null;
}

/**
 * Modo efectivo = override del plan ?? el del consultorio ?? PER_BOOKING (sin fila de política = lo de hoy).
 * Gobierna SOLO los botones del portal (P6: el staff genera el link del plan sin mirarlo).
 */
export function effectivePlanPaymentMode(policyMode: unknown, programMode: unknown): PlanPaymentMode {
  return asPlanPaymentMode(programMode) ?? asPlanPaymentMode(policyMode) ?? "PER_BOOKING";
}

/** PER_BOOKING → «Pagar» por turno · TOTAL → «Pagar el plan» · BOTH → las dos (D-PP-18: una hoja con las dos). */
export function portalOffersBookingPay(mode: PlanPaymentMode): boolean {
  return mode === "PER_BOOKING" || mode === "BOTH";
}
export function portalOffersPlanPay(mode: PlanPaymentMode): boolean {
  return mode === "TOTAL" || mode === "BOTH";
}

// ── Validación de plata ─────────────────────────────────────────────────────────────────────────────────────────────

const isCents = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
function cents(n: unknown, what: string): number {
  if (!isCents(n)) throw new RangeError(`plan-payment-logic: ${what} inválido (${String(n)})`);
  return n;
}
function ms(d: Date | string, what: string): number {
  const t = typeof d === "string" ? Date.parse(d) : d instanceof Date ? d.getTime() : NaN;
  if (!Number.isFinite(t)) throw new RangeError(`plan-payment-logic: ${what} no es una fecha`);
  return t;
}

// ── P3 · la vista del paciente ──────────────────────────────────────────────────────────────────────────────────────

export type PlanPaymentView = {
  /** Pactado: paquete, o precio × sesiones vivas (P4); plan CANCELLED = devengado (S14r). null = sin precio. */
  agreedCents: number | null;
  /** Pagado: copago de los PAID + señas/asignaciones de los no PAID (`planBalance`) + crédito del plan sin aplicar. */
  paidCents: number;
  /** En proceso: copagos AUTHORIZED (`planBalance`) + pagos del plan AUTHORIZED. No es Pagado. */
  inProcessCents: number;
  /** Falta pagar = max(0, pactado − pagado − en proceso). null = sin precio. */
  dueCents: number | null;
  /** Saldo a favor = max(0, pagado − pactado). Se muestra solo si > 0 (P3); sin precio = 0. */
  overpaidCents: number;
  /**
   * El saldo de siempre (P7 contra lo devengado, sin los términos de M28): el staff lo sigue viendo así (§10.3). Va
   * tal cual sale de `planBalance` para que nadie lo recalcule.
   */
  balance: PlanBalance;
};

/**
 * P3 (§10.3): «Pactado / Pagado / Falta pagar», y «Saldo a favor» solo si pagó más de lo pactado. Prepagar 8 sesiones y
 * hacer 2 NO es «a favor» (el «a favor contra lo devengado» de `planBalance` es del staff).
 *
 * La base es `planBalance` (lib/plan-pricing.ts, de PLANPAY-a), sin copiar su fórmula. Los dos términos de M28 se
 * suman ACÁ y NO se le pasan: si PLANPAY-a extiende `planBalance` con `planCreditCents` (diseño §2.6), esta llamada no
 * lo manda y el crédito no se cuenta dos veces. Contrato para PLANPAY-a: la cifra «Falta pagar» de la app sale de esta
 * función (una sola fórmula); `planBalance` puede devolverla, pero llamando a `planDueCents`.
 */
export function planPaymentView(
  input: Parameters<typeof planBalance>[0] & {
    /**
     * Σ fuentes acreditables − Σ sus asignaciones vivas (crédito derivado, E-2). Desde M38 incluye la seña PAID a mano
     * (`planMoneyByProgramInTx`, C-PSM6): la seña no entra por ningún otro lado.
     */
    planCreditCents?: number;
    /** Σ amountCents de los pagos del plan AUTHORIZED. */
    planChargesInProcessCents?: number;
  }
): PlanPaymentView {
  const credit = cents(input.planCreditCents ?? 0, "planCreditCents");
  const chargesInProcess = cents(input.planChargesInProcessCents ?? 0, "planChargesInProcessCents");
  const balance = planBalance({
    pricing: input.pricing,
    sessions: input.sessions,
    bookings: input.bookings,
    programStatus: input.programStatus,
  });
  const paidCents = balance.collectedCents + credit;
  const inProcessCents = balance.inProcessCents + chargesInProcess;
  return {
    agreedCents: balance.agreedCents,
    paidCents,
    inProcessCents,
    dueCents: planDueCents({ agreedCents: balance.agreedCents, paidCents, inProcessCents }),
    overpaidCents: balance.agreedCents == null ? 0 : Math.max(0, paidCents - balance.agreedCents),
    balance,
  };
}

/** Falta pagar = max(0, pactado − pagado − en proceso); null sin precio. La única fórmula (diseño §4). */
export function planDueCents(v: { agreedCents: number | null; paidCents: number; inProcessCents: number }): number | null {
  return v.agreedCents == null ? null : Math.max(0, v.agreedCents - v.paidCents - v.inProcessCents);
}

/**
 * C-PSM9: «Debe del plan» = «Falta pagar» + cargos pendientes de turnos del plan (`feesOwedCents` de
 * `planMoneyByProgramInTx`). Los cargos van APARTE del saldo (C-PSM6): no son pactado ni pagado, y un cargo cobrado no
 * es «Pagado» del plan. Sin precio, «Falta pagar» no existe y debe solo los cargos.
 */
export function planOwedCents(v: { dueCents: number | null; feesOwedCents: number }): number {
  return (v.dueCents == null ? 0 : cents(v.dueCents, "dueCents")) + cents(v.feesOwedCents, "feesOwedCents");
}

// ── ¿Se puede pagar el plan? (P2, P6) ───────────────────────────────────────────────────────────────────────────────

export type PlanProgramStatus = "ACTIVE" | "COMPLETED" | "PAUSED" | "CANCELLED";

export type PlanPayBlock = "mp-off" | "not-payable" | "mode" | "no-account" | "in-flight" | "nothing-due" | "below-min";
export type PlanNotPayableDetail = "status" | "archived" | "no-price" | "no-practitioner";

export type PlanPayDecision =
  | { ok: true; amountCents: number; capped: boolean }
  | { ok: false; reason: Exclude<PlanPayBlock, "not-payable"> }
  | { ok: false; reason: "not-payable"; detail: PlanNotPayableDetail };

/**
 * ¿Se puede generar (o reusar) el link del pago del plan, y por cuánto? `dueCents` lo calcula el server DENTRO de la tx
 * con los locks de §6 (con `planPaymentView`); acá solo se decide.
 *
 * - P2: el plan ACTIVE o COMPLETED (con deuda); PAUSED y CANCELLED no. Sin precio, archivado o sin responsable, no: el
 *   guard de M28 exige que el profesional del cobro sea el responsable (Caja le atribuye la plata a la cuenta que cobró).
 * - P6: el modo solo gobierna el portal (`via: "portal"` con PER_BOOKING → `mode`). El staff lo ignora.
 * - En proceso (`inFlight`: un pago del plan o un cobro de un turno del plan AUTHORIZED) → bloquea (§2.2).
 * - Monto: falta pagar, con el tope del CHECK `OnlineCharge_amount_check` ($1..$1.000.000). Un plan que debe más de
 *   $1.000.000 se cobra en más de un pago: `capped` y lo que quede sigue en «Falta pagar». La asignación es greedy, así
 *   que un pago parcial del plan cubre los primeros turnos y deja el resto por cobrar (decisión con default, ver reporte).
 *
 * Orden: lo definitivo primero (MP apagado, plan no pagable), después lo que resuelve el consultorio (modo, cuenta) y al
 * final lo que se resuelve solo (en proceso) o no hace falta (nada que pagar).
 */
export function canPayPlan(i: {
  via: "staff" | "portal";
  /** `mpConnectMode()` (ya normalizado: "off" | "fake" | "sandbox" | "live"). */
  connectMode: string;
  /** La cuenta que cobraría (la del responsable o la del consultorio) está ACTIVE. */
  accountActive: boolean;
  program: { status: PlanProgramStatus; archived: boolean; hasPrice: boolean; practitionerId: string | null };
  /** Modo efectivo (`effectivePlanPaymentMode`). */
  mode: PlanPaymentMode;
  dueCents: number | null;
  inFlight: boolean;
}): PlanPayDecision {
  if (i.connectMode === "off") return { ok: false, reason: "mp-off" };
  const detail = planNotPayableDetail(i.program, i.dueCents);
  if (detail) return { ok: false, reason: "not-payable", detail };
  if (i.via === "portal" && !portalOffersPlanPay(i.mode)) return { ok: false, reason: "mode" };
  if (!i.accountActive) return { ok: false, reason: "no-account" };
  if (i.inFlight) return { ok: false, reason: "in-flight" };
  const due = cents(i.dueCents, "dueCents");
  if (due === 0) return { ok: false, reason: "nothing-due" };
  if (due < MIN_ONLINE_CHARGE_CENTS) return { ok: false, reason: "below-min" };
  return due > MAX_ONLINE_CHARGE_CENTS
    ? { ok: true, amountCents: MAX_ONLINE_CHARGE_CENTS, capped: true }
    : { ok: true, amountCents: due, capped: false };
}

/**
 * ¿El plan admite un pago del plan? (P2 + el guard de M28: el profesional del cobro es el responsable.) Una sola regla
 * para `canPayPlan` y `canPayPlanDeposit` (la seña por MP ES un pago del plan, C-PSM5): si divergieran, el portal
 * ofrecería «Pagar la seña» en un plan que `online_charge_guard` rechaza.
 */
export function planNotPayableDetail(
  p: { status: PlanProgramStatus; archived: boolean; hasPrice: boolean; practitionerId: string | null },
  dueCents: number | null
): PlanNotPayableDetail | null {
  if (!p.practitionerId) return "no-practitioner";
  if (p.archived) return "archived";
  if (p.status !== "ACTIVE" && p.status !== "COMPLETED") return "status";
  if (!p.hasPrice || dueCents == null) return "no-price";
  return null;
}

// ── Claves y concepto (C-PP6) ───────────────────────────────────────────────────────────────────────────────────────

/** C-PP6 (literal): el concepto del pago del plan, sin servicio ni título del plan (pueden ser datos clínicos). */
export const PLAN_CHARGE_CONCEPT = "Saldo del plan";

const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * idempotencyKey del pago del plan (§2.2): `plan:<programId>:<uuid>` (staff) o `portal:plan:<programId>:<uuid>`
 * (portal); el uuid es el de la hoja/drawer (replay = mismo cobro). ≤ 120 por el CHECK `OnlineCharge_idempotencyKey_check`
 * (8..120): 12 + 40 + 1 + 36 = 89 en el peor caso. Un id o uuid que no tiene esa forma tira (el zod de la action ya los
 * frenó: si llega acá es un bug y una key con «:» adentro se leería mal).
 */
export function planPaymentIdempotencyKey(via: "staff" | "portal", programId: string, sheetUuid: string): string {
  if (!ID_RE.test(programId)) throw new RangeError("planPaymentIdempotencyKey: programId inválido");
  if (!UUID_RE.test(sheetUuid)) throw new RangeError("planPaymentIdempotencyKey: uuid inválido");
  return via === "portal" ? `portal:plan:${programId}:${sheetUuid}` : `plan:${programId}:${sheetUuid}`;
}

// ── Link vivo del plan (B6 del revisor de W1) ─────────────────────────────────────────────────────────────────────────

/** El pago del plan vivo (ACTIVE o AUTHORIZED) del `programId`: el único parcial de M28 deja uno solo por plan. */
export type PlanLiveLink = { id: string; status: "ACTIVE" | "AUTHORIZED"; amountCents: number; expiresAt: Date };

/**
 * Qué hacer con el link del pago del plan antes de devolver uno (staff o portal):
 *   - `reuse`: devolver el `/pagar` de ese cobro (no se crea nada);
 *   - `create`: anular `cancelChargeId` si viene (en la misma tx, con los locks de §6) y crear el nuevo. Con
 *     `cancelChargeId` es el «reemplazar» de `portalLinkAction`;
 *   - `blocked`: hay un pago del plan AUTHORIZED (Mercado Pago retiene plata que puede acreditarse): ni reusar ni anular.
 *
 * Por qué existe (B6): el único parcial `OnlineCharge_programId_live_link_key` de M28 admite UN pago del plan vivo; crear
 * otro sin anular el vivo da 23505. Y reusar el vivo con otro monto (cambió lo que falta: un turno se cobró a mano, se
 * asignó crédito, cambió el precio) cobraría un monto viejo; uno ACTIVE vencido por reloj (el cron todavía no lo pasó a
 * EXPIRED) mostraría «vencido» en `/pagar`. Mismo criterio que el default de K-PAY para el turno (hallazgo #38), sin
 * distinguir quién lo armó: el monto del staff también sale de `canPayPlan` (lo que falta), así que uno distinto es viejo.
 *
 * Quien anula: motivo `manual` (como `PORTAL_REPLACED_LINK_REASON`) y, después del commit, `expirePreferencesBestEffort`
 * sobre ese cobro (contrato M2 de PP-W1-FIX para PAY y PLANPAY-a, `pp-handoffs.md`).
 */
export function planLinkAction(i: {
  liveLink: PlanLiveLink | null;
  /** Lo que se cobraría ahora: `canPayPlan(...).amountCents` (con el tope de $1.000.000). */
  amountCents: number;
  now: Date;
}): { action: "reuse"; chargeId: string } | { action: "create"; cancelChargeId: string | null } | { action: "blocked" } {
  const l = i.liveLink;
  if (!l) return { action: "create", cancelChargeId: null };
  if (l.status === "AUTHORIZED") return { action: "blocked" };
  const fresh = l.expiresAt.getTime() > i.now.getTime();
  if (fresh && l.amountCents === i.amountCents) return { action: "reuse", chargeId: l.id };
  return { action: "create", cancelChargeId: l.id };
}

// ── Asignación (§2.8 enmendado por P5) ──────────────────────────────────────────────────────────────────────────────

/** Un turno DEL PLAN (de cualquier profesional: P5). El server pasa TODOS los turnos del plan, también los muertos. */
export type AllocBooking = {
  id: string;
  status: PricingBookingStatus;
  paymentStatus: PricingPaymentStatus;
  /** La cuota (espejo de `Session.priceCents` en un turno de plan). null/0 = sin nada que cubrir (el guard lo exige). */
  copagoCents: number | null;
  /**
   * `Booking.onlineDepositCents` leído DENTRO de la tx con el turno bloqueado: señas efectivas PAID + asignaciones vivas
   * de pagos PAID (`booking_online_deposit_total`, M28). Es exactamente el total con el que el guard compara.
   */
  onlineDepositCents: number;
  scheduledFor: Date | string;
  /** P5: NO filtra (cualquier profesional del plan). Lo usa la UI («Pagado con el plan»). */
  practitionerId: string;
  /** `Payment` legado PAID/AUTHORIZED (checkout de la plataforma): ya se pagó por otro lado. */
  legacyMoney: boolean;
  /**
   * Hay un cobro AUTHORIZED con este turno efectivo (link, turnero o imputado), o el turno es una reserva del turnero
   * esperando su pago (`isUnpaidPublicPending`). Mercado Pago puede acreditarlo: cubrirlo con el plan cobraría dos veces.
   */
  inFlight: boolean;
  /** H-MIG2-4: ids de los cobros ACTIVE (link o turnero) con este turno efectivo; si el plan lo cubre, se anulan. */
  activeChargeIds?: readonly string[];
  /** PAID con quién cobró o con medio ≠ Mercado Pago (cobro a mano). Lo usan cancelar el plan y el reintegro. */
  collectedByHand?: boolean;
  /** Un FULL efectivo PAID de este turno (propio o imputado, M26): el PAID no es del plan. */
  ownFullPaid?: boolean;
  /** Sala de espera: el paciente llegó (no es «futuro» aunque `scheduledFor` lo sea). */
  attendingAt?: Date | string | null;
};

/** Un pago del plan (`OnlineCharge` con `programId`). Solo los PAID se asignan y son crédito. */
export type AllocCharge = {
  id: string;
  amountCents: number;
  approvedAt: Date | string;
  status: ChargeStatus;
  /** Reintegro pedido y todavía sin respuesta de MP (CF5 `requested`): su plata no se consume (§5.2.4). */
  refundRequested?: boolean;
};

/**
 * M38 (C-PSM6, B.1 #4): la seña del plan (`PlanDeposit`). Es FUENTE de asignaciones solo PAID a mano (`paidVia =
 * 'MANUAL'`): es lo único que aceptan `online_charge_allocation_guard` (rama `depositId`) y lo único que suma
 * `booking_online_deposit_total` (tercer término). Una seña saldada por Mercado Pago NO es fuente: su plata es la del pago
 * del plan que la saldó (`AllocCharge`), y contarla también la sumaría dos veces. PENDING y WAIVED no son plata.
 * El server pasa las señas del plan (a lo sumo una viva); el monto es inmutable (guard de M38).
 */
export type AllocDeposit = {
  id: string;
  amountCents: number;
  status: PlanDepositStatus;
  paidVia: PlanDepositPaidVia | null;
  /** `PlanDeposit.paidAt` (el orden entre fuentes, como `approvedAt` de un pago). null si no está PAID. */
  paidAt: Date | string | null;
};

/**
 * M38: la fuente de una asignación, EXACTAMENTE una (CHECK `OnlineChargeAllocation_source_check`): un pago del plan
 * (`chargeId`) o la seña cobrada a mano (`depositId`). Las filas que propone este módulo llevan solo la clave de su
 * fuente: una asignación de un pago del plan sigue siendo `{ chargeId, bookingId, cents }`, como antes de M38.
 */
export type AllocSource = { chargeId: string; depositId?: undefined } | { depositId: string; chargeId?: undefined };

/**
 * Una asignación VIVA (`reversedAt` NULL). El server pasa TODAS las vivas del plan, de las dos fuentes. Así como sale de
 * la base: `chargeId` NULL en las de la seña (M38). Exactamente una de las dos (si no, `RangeError`: fila rota o un
 * SELECT que no trae `depositId`, y repartir con ella mal atribuida pasaría el tope de una fuente).
 */
export type LiveAllocation = { id: string; chargeId: string | null; depositId?: string | null; bookingId: string; cents: number };

export type AllocationInput = {
  charges: readonly AllocCharge[];
  /** M38: las señas del plan (opcional: sin seña, el motor es el de M28 al carácter). */
  deposits?: readonly AllocDeposit[];
  bookings: readonly AllocBooking[];
  live: readonly LiveAllocation[];
};

export type AllocationRelease = { allocationId: string; bookingId: string; cents: number } & AllocSource;

/** Una fila a insertar en `OnlineChargeAllocation`, con la clave de su fuente (`chargeId` o `depositId`). */
export type AllocationInsert = { bookingId: string; cents: number } & AllocSource;

/**
 * Lo que el server escribe, EN ESTE ORDEN y en la tx con la invariante de §6 (paciente → Booking FOR UPDATE → cobros
 * FOR UPDATE):
 *   1. `releases` → `reversedAt = now()` de la base, `reverseReason = 'released'` (antes de insertar: el tope del cobro
 *      en el guard cuenta las vivas, y lo liberado es lo que se reasigna);
 *   2. `inserts` → una fila por elemento, en este orden (el guard suma de a una);
 *   3. `markPaid` → `mark-paid` del escritor único, DESPUÉS de insertar (el guard exige el turno UNPAID/FAILED);
 *   4. `cancelLinks` → `cancelLiveLinksForBookingInTx(…, { reason: "collected" })` por turno (H-MIG2-4).
 */
export type AllocationPlan = {
  releases: AllocationRelease[];
  inserts: AllocationInsert[];
  markPaid: string[];
  cancelLinks: { bookingId: string; chargeIds: string[] }[];
  /**
   * Crédito después de aplicar: Σ fuentes acreditables (pagos PAID y la seña PAID a mano) − Σ sus vivas (incluye la plata
   * de un cobro con reintegro pedido).
   */
  creditAfterCents: number;
};

const DEAD = new Set<PricingBookingStatus>(["CANCELLED", "NO_SHOW"]);
const ALIVE = new Set<PricingBookingStatus>(["PENDING", "CONFIRMED", "COMPLETED"]);
/** El guard de M28: el turno tiene que estar UNPAID o FAILED al insertar. */
const ALLOCATABLE_PAYMENT = new Set<PricingPaymentStatus>(["UNPAID", "FAILED"]);
/**
 * Estados en los que sacar una asignación de un turno no deja plata contada dos veces. PAID y AUTHORIZED no: `planBalance`
 * cuenta el copago ENTERO de un PAID, y un AUTHORIZED puede terminar PAID por su propio FULL (que cobró copago − lo
 * asignado); si la asignación volviera al crédito, esa parte se contaría en el turno y en el crédito.
 */
const MONEY_SAFE_PAYMENT = new Set<PricingPaymentStatus>(["UNPAID", "FAILED", "REFUNDED"]);

function moneySafe(b: AllocBooking): boolean {
  return MONEY_SAFE_PAYMENT.has(b.paymentStatus) && !b.inFlight && !b.legacyMoney;
}

/** PAID solo por el plan (`mark-paid` de la cobertura): sin cobro a mano, sin FULL propio, sin legado ni nada en vuelo. */
function paidOnlyByPlan(b: AllocBooking): boolean {
  return b.paymentStatus === "PAID" && !b.collectedByHand && !b.ownFullPaid && !b.legacyMoney && !b.inFlight;
}

/** La seña es fuente (y crédito) solo PAID a mano: lo mismo que miran el guard y el total del trigger de M38. */
const depositIsSource = (d: AllocDeposit) => d.status === "PAID" && d.paidVia === "MANUAL";

function validate(i: AllocationInput): void {
  for (const c of i.charges) {
    cents(c.amountCents, `amountCents del cobro ${c.id}`);
    ms(c.approvedAt, `approvedAt del cobro ${c.id}`);
  }
  for (const d of i.deposits ?? []) {
    cents(d.amountCents, `amountCents de la seña ${d.id}`);
    if (depositIsSource(d)) ms(d.paidAt ?? "", `paidAt de la seña ${d.id}`);
  }
  for (const b of i.bookings) {
    if (b.copagoCents != null) cents(b.copagoCents, `copagoCents del turno ${b.id}`);
    cents(b.onlineDepositCents, `onlineDepositCents del turno ${b.id}`);
    ms(b.scheduledFor, `scheduledFor del turno ${b.id}`);
  }
  for (const a of i.live) {
    cents(a.cents, `cents de la asignación ${a.id}`);
    if ((a.chargeId != null) === (a.depositId != null)) {
      throw new RangeError(`plan-payment-logic: la asignación ${a.id} no tiene exactamente una fuente`);
    }
  }
}

const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Clave interna de una fuente: los ids de `OnlineCharge` y `PlanDeposit` son de tablas distintas y pueden coincidir. */
const srcKey = (s: { chargeId?: string | null; depositId?: string | null }) =>
  s.depositId != null ? `d:${s.depositId}` : `c:${s.chargeId}`;
const sourceOf = (s: { chargeId?: string | null; depositId?: string | null }): AllocSource =>
  s.depositId != null ? { depositId: s.depositId } : { chargeId: s.chargeId as string };

type Src = {
  key: string;
  source: AllocSource;
  amountCents: number;
  at: number;
  /** Sus vivas cuentan en `booking_online_deposit_total` (pago PAID o seña PAID a mano). Es también «es crédito». */
  counts: boolean;
  /** Se puede consumir ahora (un pago con reintegro pedido cuenta pero no se consume, §5.2.4). */
  consumable: boolean;
};

/**
 * Las dos fuentes en el orden en que se consumen: por fecha de cobro (`approvedAt` / `paidAt`), a igual fecha la seña
 * primero (es el pago «al empezar», D-CF6-B5) y después por id. Entre pagos del plan es el orden de M28 sin cambios.
 */
function sourcesOf(i: AllocationInput): Src[] {
  const out: (Src & { rank: number; id: string })[] = [];
  for (const c of i.charges) {
    out.push({
      key: srcKey({ chargeId: c.id }),
      source: { chargeId: c.id },
      amountCents: c.amountCents,
      at: ms(c.approvedAt, ""),
      counts: c.status === "PAID",
      consumable: c.status === "PAID" && !c.refundRequested,
      rank: 1,
      id: c.id,
    });
  }
  for (const d of i.deposits ?? []) {
    const source = depositIsSource(d);
    out.push({
      key: srcKey({ depositId: d.id }),
      source: { depositId: d.id },
      amountCents: d.amountCents,
      at: source ? ms(d.paidAt ?? "", "") : Number.POSITIVE_INFINITY,
      counts: source,
      consumable: source,
      rank: 0,
      id: d.id,
    });
  }
  return out
    .sort((a, b) => a.at - b.at || a.rank - b.rank || byId(a, b))
    .map(({ rank: _r, id: _i, ...s }) => s);
}

/**
 * Núcleo de §2.8 (reglas en orden):
 *   1. Liberar las vivas de turnos CANCELLED/NO_SHOW cuyo estado de plata lo permite (`moneySafe`; un muerto PAID nunca:
 *      su reemplazo quedó en $0 por `priorPaidStamp` y liberarlo dejaría la sesión sin cobrar).
 *   2. Elegibles: vivos (PENDING/CONFIRMED/COMPLETED), UNPAID/FAILED, con cuota > 0, sin legado ni nada en vuelo, con
 *      `copago − onlineDepositCents > 0`; por `scheduledFor` y `id` (las realizadas impagas quedan primero).
 *   3. Disponible por cobro PAID sin reintegro pedido: amountCents − Σ vivas del cobro (después de liberar).
 *   4. Greedy: cada turno toma de los cobros por `approvedAt` y `id` (el más viejo primero). P5: SIN regla de
 *      profesional. Un cobro se puede partir entre turnos y un turno entre cobros.
 *   5. `markPaid` = turnos con total + asignado = cuota.
 *
 * Igual que el guard de M28 por construcción: cuota no NULL y total + esta ≤ cuota (paso 2 y 4); Σ vivas del cobro +
 * esta ≤ monto (paso 3); turno vivo e impago (paso 2); cobro PAID (paso 3); cents ≥ 1 (solo se toma lo positivo).
 *
 * M38 (C-PSM6): dos fuentes. La seña PAID a mano es una fuente más, con el mismo tope por fuente (`used + cents ≤
 * amountCents`, rama `depositId` del guard) y el mismo total del turno (el trigger suma sus vivas). Sin señas, la salida
 * es la de M28 al carácter (`[PP-KPAY13..24]` sin cambios).
 */
function core(i: AllocationInput, o: { targets?: ReadonlySet<string>; onlyCompleted?: boolean }): AllocationPlan {
  validate(i);
  const bookings = [...i.bookings].sort(byId);
  const bookingById = new Map(bookings.map((b) => [b.id, b]));
  const sources = sourcesOf(i);
  const countsKeys = new Set(sources.filter((s) => s.counts).map((s) => s.key));

  // 1. Liberar.
  const releases: AllocationRelease[] = [];
  const released = new Set<string>();
  const releasedOnBooking = new Map<string, number>();
  for (const a of [...i.live].sort(byId)) {
    const b = bookingById.get(a.bookingId);
    if (!b || !DEAD.has(b.status) || !moneySafe(b)) continue;
    releases.push({ allocationId: a.id, ...sourceOf(a), bookingId: a.bookingId, cents: a.cents });
    released.add(a.id);
    // El total del trigger solo suma las de fuentes que cuentan (pago PAID, seña PAID a mano): liberar una de otra
    // fuente no le cambia el total al turno.
    if (countsKeys.has(srcKey(a))) releasedOnBooking.set(a.bookingId, (releasedOnBooking.get(a.bookingId) ?? 0) + a.cents);
  }

  // 3. Disponible por fuente: el guard suma TODAS las vivas de la fuente (de cualquier turno), así que acá también.
  const used = new Map<string, number>();
  for (const a of i.live) if (!released.has(a.id)) used.set(srcKey(a), (used.get(srcKey(a)) ?? 0) + a.cents);
  const available = new Map<string, number>();
  for (const s of sources) {
    if (!s.consumable) continue;
    available.set(s.key, Math.max(0, s.amountCents - (used.get(s.key) ?? 0)));
  }

  // 2. Elegibles.
  const depositAfter = (b: AllocBooking) => b.onlineDepositCents - (releasedOnBooking.get(b.id) ?? 0);
  const eligible = bookings
    .filter(
      (b) =>
        ALIVE.has(b.status) &&
        (!o.onlyCompleted || b.status === "COMPLETED") &&
        (!o.targets || o.targets.has(b.id)) &&
        ALLOCATABLE_PAYMENT.has(b.paymentStatus) &&
        !b.legacyMoney &&
        !b.inFlight &&
        b.copagoCents != null &&
        b.copagoCents > 0 &&
        b.copagoCents - depositAfter(b) > 0
    )
    .sort((a, b) => ms(a.scheduledFor, "") - ms(b.scheduledFor, "") || byId(a, b));

  // 4. Llenado greedy.
  const inserts: AllocationPlan["inserts"] = [];
  const markPaid: string[] = [];
  const cancelLinks: AllocationPlan["cancelLinks"] = [];
  for (const b of eligible) {
    const cuota = b.copagoCents as number;
    let need = cuota - depositAfter(b);
    let got = 0;
    for (const s of sources) {
      if (need === 0) break;
      const avail = available.get(s.key) ?? 0;
      if (avail === 0) continue;
      const take = Math.min(need, avail);
      inserts.push({ ...s.source, bookingId: b.id, cents: take });
      available.set(s.key, avail - take);
      need -= take;
      got += take;
    }
    if (got === 0) continue;
    if (need === 0) markPaid.push(b.id);
    const links = [...new Set(b.activeChargeIds ?? [])].sort();
    if (links.length > 0) cancelLinks.push({ bookingId: b.id, chargeIds: links });
  }

  // Crédito después: por fuente que cuenta, monto − vivas (sin negativos: el guard ya impide pasarse).
  const usedAfter = new Map(used);
  for (const ins of inserts) usedAfter.set(srcKey(ins), (usedAfter.get(srcKey(ins)) ?? 0) + ins.cents);
  let creditAfterCents = 0;
  for (const s of sources) {
    if (s.counts) creditAfterCents += Math.max(0, s.amountCents - (usedAfter.get(s.key) ?? 0));
  }
  return { releases, inserts, markPaid, cancelLinks, creditAfterCents };
}

/**
 * Asignación de los pagos del plan a sus turnos (§2.8 + P5 + H-MIG2-4). Lo usa el webhook al acreditarse un pago del
 * plan y «Aplicar saldo a favor». Idempotente: con el resultado aplicado, correrlo de nuevo no hace nada (el crédito es
 * derivado: reaplicar es un no-op, carrera 1 del §6).
 */
export function allocatePlanPayment(i: AllocationInput): AllocationPlan {
  return core(i, {});
}

/**
 * E-1: consumo del crédito cuando se crea o se cobra un turno del plan (`commitPlanRowsInTx`, «Aplicar saldo a favor»
 * antes de cobrar a mano). Con `bookingIds`, solo esos turnos reciben asignación (en orden de fecha); liberar sigue
 * mirando el plan entero (liberar siempre es correcto y suma crédito). Sin `bookingIds` es `allocatePlanPayment`.
 * Recomendación para PLANPAY-a: llamarla SIN `bookingIds` en `commitPlanRowsInTx` (greedy por fecha sobre el plan entero,
 * diseño §6); con `bookingIds` solo cuando el staff aplica el saldo a UN turno puntual.
 */
export function applyPlanCreditToBooking(i: AllocationInput & { bookingIds?: readonly string[] }): AllocationPlan {
  return core(i, i.bookingIds ? { targets: new Set(i.bookingIds) } : {});
}

// ── Cancelar el plan (P7 + fila 18 de pp-hallazgos) ─────────────────────────────────────────────────────────────────

export type PlanCancelRelease = {
  /** Turnos a cancelar (futuros: PENDING/CONFIRMED, `scheduledFor > now`, sin `attendingAt`). */
  cancel: string[];
  /** `unmark-paid` ANTES de liberar: los PAID solo por el plan (vuelven a UNPAID sin medio). */
  unmarkPaid: string[];
  /** → `reversedAt`, `'released'`: la plata vuelve al crédito del plan. */
  releases: AllocationRelease[];
  /**
   * Asignaciones que NO se liberan aunque el turno se cancele: el turno está PAID por otra plata (cobro a mano, FULL
   * propio, legado) o con un pago en vuelo. Liberarlas contaría esa parte dos veces (en el copago PAID del turno y en el
   * crédito). Quedan en el turno cancelado, como la plata del turno muerto cubierto (§2.4).
   */
  kept: AllocationRelease[];
  /** P7-a: turnos que se cancelan con plata PROPIA (seña, cobro a mano, FULL, legado o en vuelo) → «Plata a resolver». */
  moneyToResolve: string[];
  /**
   * Fila 18 / M-2 (default a): el crédito se imputa a turnos REALIZADOS impagos del mismo plan. Se aplica DESPUÉS de
   * `cancelBookingsInTx`, con el mismo orden que `AllocationPlan`.
   */
  allocation: AllocationPlan;
  /** Lo que queda «a favor»: va al reintegro (total hoy, CF5; parcial con M29). */
  creditAfterCents: number;
  /**
   * M38 (C-PSM11): las señas PENDING del plan → WAIVED `plan_closed` en la misma tx (sin `waivedByUserId`: lo hace el
   * cierre del plan). Una seña PAID no se perdona: su plata sigue las reglas de arriba (lo asignado a futuros vuelve al
   * crédito, el crédito cubre realizados impagos y lo que sobra queda «a favor»). Devolverla es «Anular cobro» o el
   * reintegro total de Cobros, nunca este cierre.
   */
  waiveDepositIds: string[];
};

/**
 * P7 (§10.7): cancelar el plan cancela sus turnos futuros, también los pagados, y lo asignado vuelve al crédito; el
 * crédito va a turnos realizados impagos del mismo plan y, si sobra, al reintegro (fila 18). Pausar NO llama a esto.
 *
 * Orden para PLANPAY-b, con el lock del paciente ya tomado (§6): `unmarkPaid` → `releases` → `cancelBookingsInTx(cancel)`
 * (P7-a: también los de `moneyToResolve`) → `allocation` (releases, inserts, markPaid, cancelLinks).
 *
 * `bookingIds` (opcional) = los que el caller va a cancelar; se acota a PENDING/CONFIRMED (nunca se libera un realizado).
 */
export function releaseOnPlanCancel(
  i: AllocationInput & { now: Date; bookingIds?: readonly string[] }
): PlanCancelRelease {
  validate(i);
  const now = i.now.getTime();
  const requested = i.bookingIds ? new Set(i.bookingIds) : null;
  const toCancel = [...i.bookings]
    .filter(
      (b) =>
        (b.status === "PENDING" || b.status === "CONFIRMED") &&
        (requested ? requested.has(b.id) : ms(b.scheduledFor, "") > now && b.attendingAt == null)
    )
    .sort((a, b) => ms(a.scheduledFor, "") - ms(b.scheduledFor, "") || byId(a, b));
  const cancelSet = new Set(toCancel.map((b) => b.id));
  // M38: las vivas que el trigger cuenta en el turno son las de pagos PAID y las de la seña PAID a mano (las dos son
  // plata DEL PLAN, no «plata propia» del turno).
  const paidIds = new Set(sourcesOf(i).filter((s) => s.counts).map((s) => s.key));

  const unmarkPaid: string[] = [];
  const releases: AllocationRelease[] = [];
  const kept: AllocationRelease[] = [];
  const moneyToResolve: string[] = [];
  const releasedOnBooking = new Map<string, number>();
  for (const b of toCancel) {
    const liveOn = i.live.filter((a) => a.bookingId === b.id).sort(byId);
    const planOnly = paidOnlyByPlan(b) && liveOn.length > 0;
    const releasable = planOnly || moneySafe(b);
    if (planOnly) unmarkPaid.push(b.id);
    for (const a of liveOn) {
      const row: AllocationRelease = { allocationId: a.id, ...sourceOf(a), bookingId: a.bookingId, cents: a.cents };
      if (releasable) {
        releases.push(row);
        if (paidIds.has(srcKey(a))) releasedOnBooking.set(b.id, (releasedOnBooking.get(b.id) ?? 0) + a.cents);
      } else {
        kept.push(row);
      }
    }
    const planOnBooking = liveOn.filter((a) => paidIds.has(srcKey(a))).reduce((t, a) => t + a.cents, 0);
    const ownDeposit = b.onlineDepositCents - planOnBooking;
    const ownMoney =
      ownDeposit > 0 ||
      (b.paymentStatus === "PAID" && !planOnly) ||
      b.paymentStatus === "AUTHORIZED" ||
      !!b.collectedByHand ||
      !!b.ownFullPaid ||
      b.legacyMoney ||
      b.inFlight;
    if (ownMoney) moneyToResolve.push(b.id);
  }

  // Estado después de desmarcar, liberar y cancelar: lo que ve la asignación de la fila 18.
  const releasedIds = new Set(releases.map((r) => r.allocationId));
  const unmarked = new Set(unmarkPaid);
  const after: AllocationInput = {
    charges: i.charges,
    deposits: i.deposits,
    live: i.live.filter((a) => !releasedIds.has(a.id)),
    bookings: i.bookings.map((b) =>
      cancelSet.has(b.id)
        ? {
            ...b,
            status: "CANCELLED" as const,
            paymentStatus: unmarked.has(b.id) ? ("UNPAID" as const) : b.paymentStatus,
            onlineDepositCents: b.onlineDepositCents - (releasedOnBooking.get(b.id) ?? 0),
          }
        : b
    ),
  };
  const allocation = core(after, { onlyCompleted: true });
  return {
    cancel: toCancel.map((b) => b.id),
    unmarkPaid,
    releases,
    kept,
    moneyToResolve,
    allocation,
    creditAfterCents: allocation.creditAfterCents,
    waiveDepositIds: (i.deposits ?? []).filter((d) => d.status === "PENDING").map((d) => d.id).sort(),
  };
}

// ── Reintegro del pago del plan (§5.1; P1: solo total) ──────────────────────────────────────────────────────────────

export type PlanRefundBlocker = "plan-consumed";

/** El turno de cada asignación VIVA del cobro (de cualquier profesional: P5-d). */
export type PlanRefundBookingFacts = {
  status: PricingBookingStatus;
  paymentStatus: PricingPaymentStatus;
  collectedByHand: boolean;
  scheduledFor: Date | string;
  attendingAt: Date | string | null;
  ownFullPaid?: boolean;
  legacyMoney?: boolean;
  inFlight?: boolean;
};

/**
 * ¿Se puede reintegrar ENTERO un pago del plan? (P1: el parcial es M29.) Cada asignación viva tiene que ser reversible:
 *   (a) turno PENDING/CONFIRMED futuro, sin `attendingAt`, y sin otra plata (impago, o PAID solo por el plan); o
 *   (b) turno CANCELLED/NO_SHOW sin cobrar (en la práctica, crédito).
 * Si no → `plan-consumed`. Bloqueadas a propósito: realizadas, pasadas, cobradas en parte a mano, con un FULL propio o
 * algo en vuelo (revertir dejaría el copago PAID contando plata que volvió) y muertas PAID (su reemplazo quedó en $0:
 * revertir dejaría la sesión sin cobrar, el bug A1 de ES1).
 */
export function planRefundBlocker(bookings: readonly PlanRefundBookingFacts[], now: Date): PlanRefundBlocker | null {
  for (const raw of bookings) {
    const b: AllocBooking = {
      id: "",
      status: raw.status,
      paymentStatus: raw.paymentStatus,
      copagoCents: null,
      onlineDepositCents: 0,
      scheduledFor: raw.scheduledFor,
      practitionerId: "",
      legacyMoney: !!raw.legacyMoney,
      inFlight: !!raw.inFlight,
      collectedByHand: raw.collectedByHand,
      ownFullPaid: raw.ownFullPaid,
    };
    const future =
      (b.status === "PENDING" || b.status === "CONFIRMED") &&
      ms(raw.scheduledFor, "scheduledFor") > now.getTime() &&
      raw.attendingAt == null &&
      !raw.collectedByHand;
    const reversible = (future && (moneySafe(b) || paidOnlyByPlan(b))) || (DEAD.has(b.status) && moneySafe(b));
    if (!reversible) return "plan-consumed";
  }
  return null;
}

/**
 * ¿Un turno «Pagado con el plan» perdió la cobertura? (§2.4, F15.) Lo aplica el server donde cambie la plata de un turno
 * de plan (reversión por reintegro o contracargo, seña reintegrada) → `unmark-paid`. `hasPlanAllocations` = el turno
 * tiene filas de asignación, VIVAS O REVERTIDAS: después de revertir ya no hay vivas, y es justo cuando hay que desmarcar.
 * Con un FULL propio vigente, un cobro a mano o el legado, el PAID no es del plan y no se toca.
 */
export function planCoverageLost(b: {
  paymentStatus: PricingPaymentStatus;
  collectedByHand: boolean;
  ownFullPaid: boolean;
  legacyMoney: boolean;
  hasPlanAllocations: boolean;
  copagoCents: number | null;
  onlineDepositCents: number;
}): boolean {
  return (
    b.paymentStatus === "PAID" &&
    !b.collectedByHand &&
    !b.ownFullPaid &&
    !b.legacyMoney &&
    b.hasPlanAllocations &&
    b.onlineDepositCents < (b.copagoCents ?? 0)
  );
}

// ── Copy (voseo; vocabulario de §25.10: «link de pago», «reintegro», «Mercado Pago») ───────────────────────────────

export const PLAN_PAY_COPY = {
  agreed: "Pactado",
  paid: "Pagado",
  due: "Falta pagar",
  overpaid: "Saldo a favor",
  /** C-PSM9: «Falta pagar» + cargos pendientes de turnos del plan (`planOwedCents`). */
  owed: "Debe del plan",
  payPlan: "Pagar el plan",
  staffPlanLink: "Link de pago del plan",
  block: {
    "mp-off": "Los cobros con Mercado Pago no están disponibles en este momento.",
    "no-account": "No hay una cuenta de Mercado Pago conectada para cobrar este plan.",
    mode: "Este plan se paga turno por turno.",
    "in-flight": PAYMENT_LINK_COPY.inFlight,
    "nothing-due": "Este plan no tiene nada para pagar.",
    "below-min": "Lo que falta pagar es menos de $ 1: no se puede cobrar con Mercado Pago.",
  },
  notPayable: {
    status: "Solo se puede pagar un plan activo o terminado.",
    archived: "Este plan está archivado.",
    "no-price": "Este plan no tiene precio.",
    "no-practitioner": "Este plan no tiene profesional responsable.",
  },
  capped: (dueCents: number) =>
    `Mercado Pago cobra hasta ${formatARS(MAX_ONLINE_CHARGE_CENTS)} por pago. Faltan ${formatARS(dueCents)}: el resto se paga después.`,
  /** P1: el reintegro parcial es M29 (sin prometer fecha). */
  planConsumed: REFUND_COPY.planConsumed,
  /** [E-4] (H-PPA-3): el reprecio a «sin precio» de un plan con pagos por adelantado (`repricePlanInTx`). */
  hasPlanPayments: "Este plan tiene pagos por adelantado: no puede quedar sin precio.",
  coveredByPlan: "Pagado con el plan",
  partlyByPlan: (cents: number) => `Parte paga con el plan ${formatARS(cents)}`,
} as const satisfies {
  block: Record<Exclude<PlanPayBlock, "not-payable">, string>;
  notPayable: Record<PlanNotPayableDetail, string>;
  [k: string]: unknown;
};
