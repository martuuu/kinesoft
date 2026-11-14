/**
 * F2 (12-nov) «Por cobrar → Obra social», versión 3A sin migración (`wip-20/f2-obra-social-investigacion.md` §3A y §5):
 * lo puro. Client-safe (sin Prisma runtime, sin zod, sin `server-only`): lo usan la action
 * (`lib/booking-insurer-defer.ts`) y la UI de F2-U (drawer, /sala, Recepción, Facturación), así lo que la pantalla
 * ofrece y lo que el server acepta salen de la MISMA función.
 *
 * Qué hace «Lo paga la obra social»: escribe `Booking.copagoCents = 0`, el nivel 1 de la escalera de `lib/copago.ts`
 * (el override del turno manda siempre y 0 es válido). `lib/copago.ts` no se toca y ningún predicado de «Por cobrar»
 * cambia: `copagoOwedCents` (tag, /sala, Recepción), `copagoCollectViewFor` (drawer, Facturación) y
 * `loosePendingCents` (portal) ya dan 0 con copago 0. Es el mismo estado que un paciente cuya OS tiene copago 0, que
 * existe y funciona. La parte de la OS (`Insurer.fixedFeeCents`) sigue «Pendiente» en Facturación hasta que
 * `billing.manage` la confirma, como hoy. El reverso «Cobrar al paciente $X» vuelve a poner un copago > 0.
 *
 * Por qué no un medio de pago `OBRA_SOCIAL` ni reusar `insurerPaidAt`/`paymentStatus`: §3B y §4A de la investigación
 * (marcaría PAID y entraría como plata cobrada en Caja, Ingresos y Facturación; FAILED/AUTHORIZED son de Mercado Pago).
 *
 * Lo que 3A NO daba llegó con la 4B (BC3, M33): la marca distinguible de «copago $0 por convenio»
 * (`copagoInsurerMarkWrite`), el monto real que pagó la OS y la diferencia automática (`lib/booking-insurer-paid-logic.ts`)
 * y el listado de pendientes de OS (Reportes (d), REP+). 3A sigue escribiendo `copagoCents = 0`.
 */
import type { PaymentStatus } from "@prisma/client";
import { canCollectCopago, canConfirmInsurer, type Capability } from "@/lib/capabilities";
import { PATH_HINTS, pathHintText } from "@/lib/path-hints";

/**
 * Decisiones de F2 en UN lugar (defaults del orquestador del 12-nov; Martin puede cambiarlos). Cambiar un valor acá
 * cambia server y UI juntos; los tests `[F2-*]` fijan los defaults.
 */
export const COPAGO_PAYER_POLICY = {
  /**
   * P1 = (a): quién pasa un turno a la OS y lo vuelve al paciente. `"collect"` = quien cobra el turno
   * (`canCollectCopago`: `billing.collect`, incluida la Secretaría, o `billing.collectOwn` en sus turnos). Es una
   * decisión del mostrador, como elegir el medio. `"manage"` = solo `billing.manage` (opción b). Confirmar el pago de
   * la OS sigue siendo `billing.manage` en cualquier caso (`setBookingInsurerPaid`).
   */
  gate: "collect" as "collect" | "manage",
  /**
   * P2 = (a): solo con cobertura del catálogo, no «Particular», con arancel cargado (`Insurer.fixedFeeCents` > 0).
   * Con arancel 0, texto libre o Particular el turno saldría de «Por cobrar» sin figurar pendiente en ningún lado (la
   * columna OS de Facturación suma el arancel): la plata se pierde de vista. En `false` (opción b/c) alcanza con una
   * cobertura que no sea Particular, aunque sea texto libre o sin arancel.
   */
  requireInsurerFee: true as boolean,
  /**
   * P3 = (a): la diferencia cuando la OS paga menos la carga la recepción a mano con el reverso. Por eso el reverso se
   * permite con la OS ya confirmada (`insurerPaidAt`): es justamente el caso «llegó la liquidación y pagó menos».
   * Pasar a la OS un turno que la OS ya pagó, no (no tiene sentido y escondería la deuda).
   */
  undeferAfterInsurerPaid: true as boolean,
  /**
   * 4B (M33, D-4B-9 / C-4B): «Cobrar al paciente» DESPUÉS del pago de la OS conserva la marca «A cargo de la OS»
   * (`copagoInsurerAt/ById/Cents`): la OS se hizo cargo y pagó; lo que se le cobra al paciente es la diferencia. Antes
   * del pago de la OS la limpia (el turno vuelve a ser del paciente). En `false` la limpia siempre.
   */
  keepInsurerMarkAfterInsurerPaid: true as boolean,
} as const;

/** Por qué no se puede (el server rechaza sin escribir; la UI no ofrece la opción). Orden = orden de evaluación. */
export type CopagoPayerBlock =
  | "plan"
  | "cancelled"
  | "paid"
  | "online"
  | "legacyPayment"
  | "insurerPaid"
  | "noCoverage"
  | "particular"
  | "freeText"
  | "noInsurerFee"
  | "nothingToDefer"
  | "notDeferred";

/**
 * La cobertura vigente del paciente (la de id mayor, como `resolvePatientBillingInTx`), reducida a lo que decide F2.
 * - `insurer`: cobertura que apunta a una fila del catálogo que no es «Particular». `feeCents` = su arancel; `null` =
 *   este cable no lo trae (la UI de la agenda no lo tiene): no bloquea en la UI y el server decide con el real.
 * - `freeText`: cobertura con nombre libre, sin `insurerId`.
 * - `particular`: cobertura a la fila «Particular» del consultorio.
 * - `none`: sin cobertura (o turno de un invitado sin paciente).
 * - `unknown`: el cable no dice (p. ej. `insurerKey` null = el actor no ve la cobertura). La UI no ofrece «Obra social».
 */
export type CopagoPayerCoverage =
  | { kind: "insurer"; feeCents: number | null }
  | { kind: "freeText" }
  | { kind: "particular" }
  | { kind: "none" }
  | { kind: "unknown" };

/**
 * Plata online o legada del turno que solo el server lee (en la tx, con el turno `FOR UPDATE`). En la UI va
 * `undefined`: lo que la fila ya trae (`paymentStatus`, `onlineDepositCents`, `paidOnline`) alcanza para no ofrecer lo
 * que va a rebotar; el resto lo frena el server.
 */
export type CopagoPayerMoney = {
  /** `Payment` legado (checkout viejo de MP) PAID / AUTHORIZED / REFUNDED. */
  legacyPayment: boolean;
  /** Algún `OnlineCharge` del turno (propio o imputado) ACTIVE (link vivo), AUTHORIZED o PAID. */
  onlineCharge: boolean;
  /** Σ asignaciones vivas de un pago del plan a este turno (M28). */
  planAllocatedCents: number;
};

export type CopagoPayerFacts = {
  status: string;
  paymentStatus: PaymentStatus | null | undefined;
  /**
   * El copago que hoy rige el turno: el override (`Booking.copagoCents`) o, si es null, la escalera. En la agenda y en
   * Facturación es el `copagoCents` del DTO (ya resuelto en el server).
   */
  effectiveCopagoCents: number;
  /** `Booking.onlineDepositCents` (Σ señas PAID, trigger de M18). */
  onlineDepositCents?: number | null;
  /** Pagado entero por un cobro online (cable `po`). */
  paidOnline?: boolean;
  /** Turno de plan: `programId`/`sessionId` o `pricedByPlan`. */
  plan: boolean;
  /** `insurerPaidAt` puesto: la OS ya está confirmada. */
  insurerPaid: boolean;
  coverage: CopagoPayerCoverage;
  money?: CopagoPayerMoney;
};

const CLOSED_PAYMENT: ReadonlySet<string> = new Set(["PAID", "AUTHORIZED", "REFUNDED"]);

/**
 * Por qué NO se puede pasar el copago `to` (null = se puede). Falla cerrado: ante la duda, bloquea.
 *
 * Comunes a los dos sentidos (sin escribir nada):
 * - `plan`: el `copagoCents` de un turno de plan es la cuota de su sesión (`pricedByPlan`, CHECK de M1); pisarlo
 *   rompe el saldo P7 y la paridad C5. Lo que el paciente debe del plan es el saldo del plan.
 * - `cancelled`: cancelado o ausente, no hay nada que cobrar a nadie.
 * - `paid`: el copago ya está cobrado, retenido por MP o reintegrado. Cambiar a quién se le cobra un turno cobrado
 *   dejaría la plata cobrada contra un copago distinto (Caja cuenta `copagoCents − señas`).
 * - `online`: seña cobrada, pago online, link vivo o asignación del plan. Con copago 0 la seña quedaría «a favor» y
 *   habría que reintegrar; un link vivo cobraría el monto viejo (mismo criterio que `toggleBilling`,
 *   `lib/bookings.ts`, que bloquea el cobro a mano por lo mismo).
 * - `legacyPayment`: el `Payment` de MP de antes de T5 con plata.
 *
 * Solo «Lo paga la obra social» (`insurer`):
 * - `insurerPaid`: la OS ya pagó este turno.
 * - cobertura (P2): `noCoverage`, `particular`, `freeText`, `noInsurerFee`.
 * - `nothingToDefer`: el copago ya es $0 (no hay nada en «Por cobrar» que pasar).
 *
 * Solo «Cobrar al paciente» (`patient`):
 * - `notDeferred`: el copago no es $0, el turno ya le cobra al paciente (se usa «Cobrar» normal).
 * - con la OS ya confirmada se permite (P3, `undeferAfterInsurerPaid`).
 */
export function copagoPayerBlock(
  to: "insurer" | "patient",
  f: CopagoPayerFacts,
  policy: Pick<typeof COPAGO_PAYER_POLICY, "requireInsurerFee" | "undeferAfterInsurerPaid"> = COPAGO_PAYER_POLICY
): CopagoPayerBlock | null {
  if (f.plan) return "plan";
  if (f.status === "CANCELLED" || f.status === "NO_SHOW") return "cancelled";
  // Sin `paymentStatus` (proyección que no lo trae) no se adivina: falla cerrado, como `copagoCollectViewFor`.
  if (!f.paymentStatus || CLOSED_PAYMENT.has(f.paymentStatus)) return "paid";
  const dep = f.onlineDepositCents;
  if ((typeof dep === "number" && dep !== 0) || f.paidOnline === true) return "online";
  if (f.money && (f.money.onlineCharge || f.money.planAllocatedCents !== 0)) return "online";
  if (f.money?.legacyPayment) return "legacyPayment";
  if (to === "insurer") {
    if (f.insurerPaid) return "insurerPaid";
    const c = f.coverage;
    if (c.kind === "none" || c.kind === "unknown") return "noCoverage";
    if (c.kind === "particular") return "particular";
    if (policy.requireInsurerFee) {
      if (c.kind === "freeText") return "freeText";
      // `feeCents` null = el cable no lo trae: no bloquea acá (UI); el server siempre pasa el real.
      if (c.feeCents != null && !(Number.isInteger(c.feeCents) && c.feeCents > 0)) return "noInsurerFee";
    }
    if (!(f.effectiveCopagoCents > 0)) return "nothingToDefer";
    return null;
  }
  if (f.insurerPaid && !policy.undeferAfterInsurerPaid) return "insurerPaid";
  if (f.effectiveCopagoCents !== 0) return "notDeferred";
  return null;
}

/**
 * Selector para la UI (F2-U): qué opción mostrar en la fila, o null.
 * - `"insurer"`: «Obra social» al lado de los medios de «Cobrar» (el turno debe y la OS lo puede cubrir).
 * - `"patient"`: «Cobrar al paciente» en una fila con copago $0 y OS del catálogo (la que se pasó a la OS o la que
 *   tiene copago 0 por convenio: las dos son ciertas y el reverso sirve igual).
 * `can` = `canSetCopagoPayer(...)` con las capabilities del viewer (el mismo gate que el server). Con `money`
 * undefined, lo que solo ve el server (link vivo, `Payment` legado) no se conoce acá: la opción puede rebotar con el
 * copy del bloqueo, nunca escribir de más.
 */
export function copagoPayerOptionFor(f: CopagoPayerFacts, can: boolean): "insurer" | "patient" | null {
  if (!can) return null;
  if (f.effectiveCopagoCents > 0) return copagoPayerBlock("insurer", f) == null ? "insurer" : null;
  if (f.coverage.kind !== "insurer") return null;
  return copagoPayerBlock("patient", f) == null ? "patient" : null;
}

/** Gate de F2 (P1, `COPAGO_PAYER_POLICY.gate`): el mismo en el server y en la UI. */
export function canSetCopagoPayer(
  caps: ReadonlySet<Capability>,
  actorPractitionerId: string | null,
  bookingPractitionerId: string | null
): boolean {
  return COPAGO_PAYER_POLICY.gate === "manage"
    ? canConfirmInsurer(caps)
    : canCollectCopago(caps, actorPractitionerId, bookingPractitionerId);
}

/** Lo que se escribe en el turno: SOLO el copago (paymentStatus, medio, quién cobró y `copagoPaidAt` no se tocan). */
export function copagoPayerWrite(input: { to: "insurer" } | { to: "patient"; amountCents: number }): { copagoCents: number } {
  return { copagoCents: input.to === "insurer" ? 0 : input.amountCents };
}

/**
 * 4B (M33, C-4B): la marca «A cargo de la OS» que acompaña al copago en el MISMO `updateMany` con CAS.
 * - `insurer`: cuándo, quién y el copago que regía (`fromCents`: el override del turno o la escalera; P4 = lo que la OS
 *   tomó además del arancel). El CHECK `Booking_copago_insurer_check` exige los tres juntos (quién puede ser null: un
 *   actor sin `userId`) y paciente en el turno (3A ya lo exige por la cobertura).
 * - `patient` antes del pago de la OS: limpia la marca. Después (`insurerPaid`): la conserva (D-4B-9), salvo la política.
 * Devuelve `{}` cuando no hay nada que escribir (el copago va igual).
 */
export function copagoInsurerMarkWrite(
  to: "insurer" | "patient",
  ctx: { at: Date; byUserId: string | null; fromCents: number; insurerPaid: boolean },
  policy: Pick<typeof COPAGO_PAYER_POLICY, "keepInsurerMarkAfterInsurerPaid"> = COPAGO_PAYER_POLICY
): { copagoInsurerAt?: Date | null; copagoInsurerById?: string | null; copagoInsurerCents?: number | null } {
  if (to === "insurer") return { copagoInsurerAt: ctx.at, copagoInsurerById: ctx.byUserId, copagoInsurerCents: ctx.fromCents };
  if (ctx.insurerPaid && policy.keepInsurerMarkAfterInsurerPaid) return {};
  return { copagoInsurerAt: null, copagoInsurerById: null, copagoInsurerCents: null };
}

/** Acciones del audit (payload: ids y montos, sin PHI). */
export const COPAGO_PAYER_AUDIT = {
  insurer: "booking.copago.insurer_defer",
  patient: "booking.copago.insurer_undefer",
} as const;

/**
 * Parche de la fila del cliente tras la action (molde de `withCopagoPaid`, `lib/booking-collect.ts`): el copago nuevo
 * y la versión nueva. El estado del cobro no cambia (sigue UNPAID/FAILED sin medio).
 */
export function withCopagoPayer<T extends { updatedAt: string; copagoCents: number }>(
  b: T,
  r: { updatedAt: Date | string; copagoCents: number }
): T {
  return { ...b, copagoCents: r.copagoCents, updatedAt: new Date(r.updatedAt).toISOString() };
}

/**
 * Dónde se arregla P2 (cobertura y arancel). CF5-B3: sin «Configuración → Obras sociales» (ratchet
 * `cf5-path-separators` en 0); el server lo dice como texto (`pathHintText`) y la UI puede linkearlo con
 * `PathHintLink` usando `COPAGO_PAYER_FIX_HINT`.
 */
export const COPAGO_PAYER_FIX_HINT = PATH_HINTS["obras-sociales"];
const OS_WHERE = pathHintText(COPAGO_PAYER_FIX_HINT);

/** Copy en voseo (lo comparten la action y la UI). Los errores, por código de bloqueo. */
export const COPAGO_PAYER_COPY = {
  /** Chip/opción al lado de los medios de «Cobrar». */
  insurerOption: "Obra social",
  /** Botón primario con la opción elegida. */
  insurerConfirm: "Pasar a la obra social",
  /** Rótulo de la fila con copago $0 y OS real sin confirmar (drawer, Facturación). */
  insurerCovers: "Lo cubre la obra social",
  /** Botón del reverso (el monto ya formateado con `formatARS`). */
  patientConfirm: (amountLabel: string) => `Cobrar al paciente ${amountLabel}`,
  patientOption: "Cobrar al paciente",
  insurerDone: "Listo: lo cubre la obra social. Queda pendiente en Facturación.",
  patientDone: "Listo: el turno vuelve a «Por cobrar».",
  insurerFailed: "No pudimos pasar el cobro a la obra social",
  patientFailed: "No pudimos volver el cobro al paciente",
  amountInvalid: "Ingresá un monto mayor a $ 0.",
  keyInvalid: "Recargá la página y volvé a intentar.",
  blocks: {
    plan: "Este turno es de un plan: lo que debe el paciente sale del saldo del plan.",
    cancelled: "El turno está cancelado o ausente: no hay nada que cobrar.",
    paid: "El copago de este turno ya está cobrado o en proceso. Si hay que corregirlo, deshacé el cobro primero.",
    online: "Este turno tiene un pago, una seña o un link de Mercado Pago: el cobro no se cambia a mano.",
    legacyPayment: "Este turno se pagó por Mercado Pago: el cobro no se cambia a mano.",
    insurerPaid: "La obra social ya pagó este turno.",
    noCoverage: `El paciente no tiene obra social cargada. Cargala en sus datos y el arancel desde ${OS_WHERE}.`,
    particular: `El paciente figura como particular. Si tiene obra social, cargala en sus datos y el arancel desde ${OS_WHERE}.`,
    freeText: `La obra social del paciente no está en el listado del consultorio. Elegila en sus datos y cargá su arancel desde ${OS_WHERE}.`,
    noInsurerFee: `Cargá el arancel de la obra social desde ${OS_WHERE}.`,
    nothingToDefer: "Este turno no tiene copago para cobrarle al paciente.",
    notDeferred: "Este turno ya tiene copago a cargo del paciente: cobralo con «Cobrar».",
  } satisfies Record<CopagoPayerBlock, string>,
} as const;
