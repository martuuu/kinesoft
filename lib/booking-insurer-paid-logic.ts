/**
 * BC3 · 4B de F2 (M33, ADR-048; `wip-20/bc-design-aus.md` C-4B y D-4B-1..9): «Confirmar la obra social con cuánto
 * pagó». Lo puro y client-safe (sin Prisma runtime, sin `server-only`): lo usan el server
 * (`lib/booking-insurer-paid.ts`, la action en `lib/booking-insurer-defer.ts`) y el modal de AUS-4BU
 * (`components/billing/insurer-confirm-modal.tsx`), así lo que la pantalla propone y lo que el server acepta salen de la
 * MISMA función.
 *
 * Modelo (M33, columnas de `Booking`):
 * - `copagoInsurerAt/ById/Cents`: la marca «A cargo de la OS» que escribe 3A al pasar el copago (`copagoCents = 0`) y el
 *   copago que regía en ese momento (P4: la OS se hizo cargo del arancel + ese copago).
 * - `insurerPaidCents`: lo que la OS pagó de verdad al confirmar; NULL = el arancel resuelto al leer (lo confirmado antes
 *   de M33 o por el toggle viejo, D-4B-8). CHECK `Booking_insurer_paid_cents_check`: solo con `insurerPaidAt`.
 *
 * Plata (C-4B): Caja, Ingresos y Reportes cuentan la OS como `COALESCE(insurerPaidCents, arancel resuelto)`
 * (`insurerCollectedCents` es la versión TS para los lectores Prisma; la SQL es de `lib/caja-collected-sql.ts`, AUS-$).
 * `lib/copago.ts` y `lib/copago-owed.ts` no cambian: la diferencia que paga el paciente entra como `copagoCents = D` y
 * se cobra con el «Cobrar» de siempre.
 */
import { z } from "zod";
import { formatARS } from "@/lib/format";
import { copagoPayerBlock, type CopagoPayerBlock, type CopagoPayerFacts } from "@/lib/booking-insurer-defer-logic";
import { COPAGO_PAYER_MAX_CENTS } from "@/lib/booking-insurer-defer-types";

/**
 * Defaults D-4B-n en UN lugar (Martin los confirma al cierre del Bloque C, §H-9). Cambiar un valor acá cambia server y
 * UI juntos; `[AUS-4B*]` fija los defaults.
 */
export const INSURER_PAID_POLICY = {
  /** P4 / D-4B-4: lo esperado de la OS = arancel vigente al confirmar + el copago que tomó la OS (si se le pasó). */
  expectedIncludesCopago: true as boolean,
  /** P3 = (b) / D-4B-3: si pagó menos, se propone «Cobrar la diferencia al paciente» TILDADO (se puede destildar). */
  differenceCheckedByDefault: true as boolean,
  /**
   * Diferencia mínima que se propone: menos de $1 no se ofrece (mismo criterio que el cargo mínimo, D-AUS-12). Un
   * redondeo de la liquidación no vuelve el turno a «Por cobrar».
   */
  minDifferenceCents: 100,
} as const;

/** Tope del monto que pagó la OS: el MISMO del CHECK de M33 (`insurerPaidCents BETWEEN 0 AND 100000000`). */
export const INSURER_PAID_MAX_CENTS = 100_000_000;

/**
 * Entrada de «Confirmar con monto». `paidCents` = lo que pagó la OS (0 = rechazó la prestación; más que lo esperado =
 * pagó de más, sin diferencia). `collectDifferenceCents`: null = no cobrar la diferencia (destildada o no había);
 * un número = la diferencia que el modal mostró tildada. El server la recalcula con la fila bloqueada y, si no coincide
 * (cambió el arancel, se cobró algo), rechaza sin escribir (`differenceChanged`) en vez de cobrar otro monto (R5).
 */
export const InsurerPaidInputSchema = z
  .object({
    paidCents: z.number().int().min(0).max(INSURER_PAID_MAX_CENTS),
    collectDifferenceCents: z.number().int().positive().max(COPAGO_PAYER_MAX_CENTS).nullable(),
  })
  .strict();
export type InsurerPaidInput = z.infer<typeof InsurerPaidInputSchema>;

/** Por qué no se confirma con monto (sin escribir). */
export type InsurerPaidBlock =
  /** La OS ya está confirmada: para corregir el monto se desconfirma primero (D-4B-6 limpia el monto). */
  | "alreadyConfirmed"
  /** Turno de un invitado: Caja cuenta la OS solo con paciente (`b."patientId" IS NOT NULL`). */
  | "noPatient"
  /** La diferencia que vio el modal ya no es la del server (arancel nuevo, copago cobrado, etc.). */
  | "differenceChanged";

/** Por qué no se propone cobrar la diferencia (además de los bloqueos de «Cobrar al paciente» de 3A). */
export type InsurerDifferenceBlock = CopagoPayerBlock | "notMarked" | "noDifference" | "tooLarge";

export type InsurerPaidErrorCode =
  | "invalid"
  | "notFound"
  | "stale"
  | "forbidden"
  | "readOnly"
  // BC4 ZA-2: el turno está en Archivados (no recibe plata).
  | "archived"
  | InsurerPaidBlock
  | InsurerDifferenceBlock;

/**
 * Lo que el server sabe del turno para confirmar (leído con el turno `FOR UPDATE`; en la UI, de la propuesta).
 * - `feeCents`: el arancel vigente resuelto como lo resuelve Caja (cobertura de id mayor; fila del catálogo del
 *   consultorio que no es «Particular» → `fixedFeeCents`; si no, 0).
 * - `copagoInsurerCents`: la marca de 4B (null = no se pasó a la OS).
 * - `payer`: los hechos de «Cobrar al paciente» de 3A, para decidir si la diferencia se puede escribir como copago.
 */
export type InsurerPaidFacts = {
  feeCents: number;
  copagoInsurerCents: number | null;
  payer: CopagoPayerFacts;
};

/** P4: lo que la OS tenía que pagar. Sin marca, solo el arancel (el copago lo paga el paciente aparte). */
export function insurerExpectedCents(
  f: Pick<InsurerPaidFacts, "feeCents" | "copagoInsurerCents">,
  policy: Pick<typeof INSURER_PAID_POLICY, "expectedIncludesCopago"> = INSURER_PAID_POLICY
): number {
  const fee = Number.isInteger(f.feeCents) && f.feeCents > 0 ? f.feeCents : 0;
  const copago = policy.expectedIncludesCopago && f.copagoInsurerCents != null && f.copagoInsurerCents > 0 ? f.copagoInsurerCents : 0;
  return fee + copago;
}

/** La diferencia que queda para el paciente: `max(0, esperado − pagado)`. */
export function insurerDifferenceCents(expectedCents: number, paidCents: number): number {
  return Math.max(0, expectedCents - paidCents);
}

/**
 * ¿Se puede cobrar al paciente la diferencia (escribir `copagoCents = D`)? Solo cuando el turno está «a cargo de la OS»
 * (marca de 4B) y el reverso de 3A lo admitiría con la OS ya pagada: suelto, no cancelado ni ausente, impago, sin plata
 * online/legada y con copago $0. Si no, la OS se confirma igual con su monto y la diferencia se cobra por fuera.
 * `differenceCents` null = todavía no se sabe cuánto pagó (la propuesta): no bloquea por monto.
 */
export function insurerDifferenceBlock(
  f: InsurerPaidFacts,
  differenceCents: number | null,
  policy: Pick<typeof INSURER_PAID_POLICY, "minDifferenceCents"> = INSURER_PAID_POLICY
): InsurerDifferenceBlock | null {
  if (f.copagoInsurerCents == null) return "notMarked";
  // Con la OS confirmada en la MISMA tx: el reverso de 3A con `undeferAfterInsurerPaid` (P3).
  const b = copagoPayerBlock("patient", { ...f.payer, insurerPaid: true });
  if (b) return b;
  if (differenceCents != null) {
    if (differenceCents < policy.minDifferenceCents) return "noDifference";
    if (differenceCents > COPAGO_PAYER_MAX_CENTS) return "tooLarge";
  }
  return null;
}

/**
 * Lo que el modal muestra para un monto tipeado (y lo que el server recalcula): la diferencia y si se ofrece el tilde.
 * `checked` = el estado inicial del tilde (D-4B-3).
 */
export function insurerDifferenceOffer(
  f: InsurerPaidFacts,
  paidCents: number
): { expectedCents: number; differenceCents: number; offer: boolean; checked: boolean; block: InsurerDifferenceBlock | null } {
  const expectedCents = insurerExpectedCents(f);
  const differenceCents = insurerDifferenceCents(expectedCents, paidCents);
  const block = insurerDifferenceBlock(f, differenceCents);
  return { expectedCents, differenceCents, offer: block == null, checked: block == null && INSURER_PAID_POLICY.differenceCheckedByDefault, block };
}

/**
 * ZA-2 (P4): confirmar SIN tilde un turno con la marca de 4B que ya le debe una diferencia al paciente (una confirmación
 * anterior que se desconfirmó, o D-4B-9) la recorta contra lo que pagó la OS ahora, para que «OS + lo que debe el
 * paciente» nunca supere lo esperado. Solo achica: nunca agrega deuda sin el tilde. Devuelve el copago nuevo, o `null`
 * si no cambia. El server lo escribe en el MISMO UPDATE; el modal (con la propuesta) lo muestra antes de confirmar.
 * `f.payer.effectiveCopagoCents` es el override del turno (-1 = sigue la escalera: no hay diferencia que recortar).
 */
export function insurerPendingDifferenceTrim(f: InsurerPaidFacts, paidCents: number): number | null {
  const current = f.payer.effectiveCopagoCents;
  const unpaid = f.payer.paymentStatus === "UNPAID" || f.payer.paymentStatus === "FAILED";
  if (f.copagoInsurerCents == null || !(current > 0) || !unpaid) return null;
  const next = Math.min(current, insurerDifferenceCents(insurerExpectedCents(f), paidCents));
  return next !== current ? next : null;
}

/**
 * Lo que se escribe al confirmar: la fecha, el monto y, si se cobra la diferencia, el copago D (en el MISMO UPDATE con
 * CAS). Nunca toca `paymentStatus`, el medio, quién cobró, `copagoPaidAt` ni la marca de 4B (D-4B-9: después del pago
 * de la OS la marca se conserva).
 */
export function insurerPaidWrite(
  input: InsurerPaidInput,
  at: Date
): { insurerPaidAt: Date; insurerPaidCents: number; copagoCents?: number } {
  return {
    insurerPaidAt: at,
    insurerPaidCents: input.paidCents,
    ...(input.collectDifferenceCents != null ? { copagoCents: input.collectDifferenceCents } : {}),
  };
}

/**
 * Lo que cuenta como cobrado de la OS en un turno confirmado (C-4B): lo que pagó o, si no se cargó (antes de M33 o por
 * el toggle viejo), el arancel resuelto al leer. Versión TS del fragmento SQL `COALESCE("insurerPaidCents", <arancel>)`
 * para los lectores Prisma (Facturación, Ingresos mientras siga por Prisma).
 */
export function insurerCollectedCents(insurerPaidCents: number | null | undefined, resolvedFeeCents: number): number {
  return insurerPaidCents ?? resolvedFeeCents;
}

/** Acción del audit: la MISMA que el toggle de `lib/bookings.ts` (un consumidor de «la OS pagó» no distingue el camino). */
export const INSURER_PAID_AUDIT = "booking.insurer_paid" as const;

/** Resultado OK de la action. */
export type InsurerPaidOk = {
  /** `Booking.updatedAt` nuevo (ISO). */
  updatedAt: string;
  insurerPaidAt: string;
  insurerPaidCents: number;
  /** El copago del turno después: D si se cobró la diferencia; si no, el que ya tenía (null = sigue la escalera). */
  copagoCents: number | null;
  /** La diferencia que quedó para el paciente (0 si no se cobró). */
  differenceCents: number;
  /** true = la misma `idempotencyKey` ya se había aplicado: no se escribió nada. */
  replayed: boolean;
};
export type InsurerPaidResult = { ok: true; data: InsurerPaidOk } | { ok: false; error: string; code: InsurerPaidErrorCode };

/** Propuesta para abrir el modal (`getInsurerPaidProposal`). */
export type InsurerPaidProposal = InsurerPaidFacts & {
  /** P4: el monto sugerido (arancel + copago que tomó la OS). */
  expectedCents: number;
  /** Ya confirmada: el modal no se ofrece (se desconfirma primero). */
  alreadyConfirmed: boolean;
};

/**
 * Parche de la fila del cliente tras confirmar (molde de `withCopagoPayer`): la confirmación, el monto, el copago nuevo
 * (si se cobró la diferencia) y la versión.
 */
export function withInsurerPaid<T extends { updatedAt: string; insurerPaidAt?: string | Date | null; copagoCents?: number | null }>(
  b: T,
  r: Pick<InsurerPaidOk, "updatedAt" | "insurerPaidAt" | "insurerPaidCents" | "copagoCents">
): T & { insurerPaidCents: number } {
  return {
    ...b,
    insurerPaidAt: typeof b.insurerPaidAt === "string" || b.insurerPaidAt == null ? r.insurerPaidAt : new Date(r.insurerPaidAt),
    insurerPaidCents: r.insurerPaidCents,
    // AUS-4BU-H1: `copagoCents` null en la respuesta = «sigue la escalera» (no se tocó): no pisar el de la fila.
    ...(r.copagoCents != null ? { copagoCents: r.copagoCents } : {}),
    updatedAt: new Date(r.updatedAt).toISOString(),
  };
}

/** Copy en voseo (lo comparten la action y el modal de AUS-4BU). Sin servicio, profesional ni diagnóstico. */
export const INSURER_PAID_COPY = {
  title: "Confirmar pago de la obra social",
  amountLabel: "¿Cuánto pagó la obra social?",
  /**
   * Ayuda bajo el monto sugerido (montos ya formateados). ZB-23: con `expectedLabel` (el total esperado) y copago, el
   * total va adelante («Esperado $X: arancel … + copago …»); sin él, el texto de antes.
   */
  suggestedHint: (feeLabel: string, copagoLabel: string | null, expectedLabel?: string) =>
    copagoLabel
      ? expectedLabel
        ? `Esperado ${expectedLabel}: arancel ${feeLabel} + copago que tomó la obra social ${copagoLabel}.`
        : `Arancel ${feeLabel} + copago que tomó la obra social ${copagoLabel}.`
      : `Arancel ${feeLabel}.`,
  /** ZA-2: confirmar sin tilde recorta la diferencia que el paciente ya debía (`insurerPendingDifferenceTrim`). */
  pendingDifferenceTrim: (cents: number) =>
    cents > 0 ? `El copago pendiente del paciente pasa a ${formatARS(cents)}.` : "El paciente ya no debe la diferencia anterior.",
  /** El tilde de P3 (b). */
  collectDifference: (cents: number) => `Cobrar la diferencia al paciente (${formatARS(cents)})`,
  differenceOutside: (cents: number) => `La obra social pagó ${formatARS(cents)} menos. La diferencia se cobra por fuera.`,
  confirm: "Confirmar",
  done: "Listo: pago de la obra social confirmado.",
  doneWithDifference: (cents: number) => `Listo: pago confirmado. El paciente debe ${formatARS(cents)}.`,
  failed: "No pudimos confirmar el pago de la obra social",
  amountInvalid: "Ingresá cuánto pagó la obra social (puede ser $ 0).",
  keyInvalid: "Recargá la página y volvé a intentar.",
  blocks: {
    alreadyConfirmed: "El pago de la obra social ya está confirmado. Para corregir el monto, desconfirmalo primero.",
    noPatient: "Este turno no tiene paciente: no hay obra social que confirmar.",
    differenceChanged: "La diferencia cambió mientras confirmabas. Revisá el monto y volvé a confirmar.",
    notMarked: "Este turno no estaba a cargo de la obra social: la diferencia se cobra por fuera.",
    noDifference: "No hay diferencia para cobrarle al paciente.",
    tooLarge: "La diferencia supera el máximo de un copago: cobrala por fuera.",
  } satisfies Record<InsurerPaidBlock | "notMarked" | "noDifference" | "tooLarge", string>,
} as const;
