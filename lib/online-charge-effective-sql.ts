import "server-only";
/**
 * Turno y efecto EFECTIVOS de un cobro online (CF5 · M26, sesión EFF; diseño `cf5-design-mon.md` §3.2). Server-only.
 *
 * Desde M26 un cobro PAID sin turno vivo (pago fuera de término, turno cancelado o ausente, link libre) se IMPUTA a otro
 * turno impago del mismo paciente y profesional. `"bookingId"` no se mueve (identidad inmutable del guard de M18, FK
 * compuesta e índice único del turnero): la imputación vive en columnas nuevas y el cobro vale para
 *     turno efectivo  = COALESCE("imputedBookingId", "bookingId")
 *     efecto efectivo = COALESCE("imputedKind", "kind")     (FULL = cubre lo que faltaba · DEPOSIT = parcial, como seña)
 * El trigger de M26 (`online_charge_sync_booking`) ya lleva `Booking.onlineDepositCents` con esta regla. Lo que NO lo
 * lleva solo son las LECTURAS de plata que filtran el cobro por `c."bookingId"` (F9: Caja, Ingresos, Facturación,
 * `toggleBilling`, el cambio de paciente y el link de pago): un cobro imputado seguía contando en el turno de ORIGEN
 * (cancelado) y no en el destino, y el cobro a mano del destino sumaba el copago entero → plata contada dos veces.
 *
 * Este módulo es la ÚNICA forma permitida de escribir esos predicados (riesgo 1 del diseño: el predicado efectivo puede
 * derivar). El ratchet `[CF5-EFF5]` (`tests/unit/cf5-eff-sql.test.ts`) falla si aparece en `lib/**` una SQL sobre
 * "OnlineCharge" con `"bookingId" =` crudo junto a `'DEPOSIT'`/`'FULL'`.
 *
 * Forma del predicado de turno: OR, NO `COALESCE(...) = x`. Con OR el planner combina `OnlineCharge_bookingId_idx` y el
 * parcial `OnlineCharge_imputedBookingId_idx` (BitmapOr); con COALESCE haría seq scan de la tabla por cada turno del
 * LATERAL. Es la misma forma que usa el trigger de M26. El `AND "imputedBookingId" IS NULL` de la primera rama es lo que
 * saca el cobro del turno de origen una vez imputado.
 *
 * El efecto va como literal SQL (no como parámetro): el valor sale de una unión cerrada validada acá, y comparar el
 * enum `OnlineChargeKind` con un parámetro `text` pediría un cast en cada uso.
 */
import { Prisma } from "@prisma/client";

/** Alias del cobro en la SQL. Cerrado a propósito: se interpola con `Prisma.raw`. */
export type ChargeSqlAlias = "c" | "oc" | "p";
/** Efectos que puede tener un cobro sobre su turno (FREE no tiene turno: nunca es efectivo de nada). */
export type EffectiveChargeKind = "FULL" | "DEPOSIT";

const ALIASES: ReadonlySet<string> = new Set<ChargeSqlAlias>(["c", "oc", "p"]);
const KINDS: ReadonlySet<string> = new Set<EffectiveChargeKind>(["FULL", "DEPOSIT"]);

function aliasOf(alias: ChargeSqlAlias): Prisma.Sql {
  // Defensa en profundidad: el tipo ya lo cierra, pero un `as` en un caller no puede colar SQL por acá.
  if (!ALIASES.has(alias)) throw new Error(`online-charge-effective-sql: alias inválido ${JSON.stringify(alias)}`);
  return Prisma.raw(alias);
}

/**
 * El cobro vale para el turno `bookingRef` (columna o parámetro: `Prisma.sql\`b."id"\`` / `Prisma.sql\`${id}\``):
 * `((c."bookingId" = ref AND c."imputedBookingId" IS NULL) OR c."imputedBookingId" = ref)`.
 */
export function effectiveBookingSql(alias: ChargeSqlAlias, bookingRef: Prisma.Sql): Prisma.Sql {
  const a = aliasOf(alias);
  return Prisma.sql`((${a}."bookingId" = ${bookingRef} AND ${a}."imputedBookingId" IS NULL) OR ${a}."imputedBookingId" = ${bookingRef})`;
}

/** El efecto efectivo del cobro es `kind`: `COALESCE(c."imputedKind", c."kind") = '<kind>'`. */
export function effectiveKindSql(alias: ChargeSqlAlias, kind: EffectiveChargeKind): Prisma.Sql {
  const a = aliasOf(alias);
  if (!KINDS.has(kind)) throw new Error(`online-charge-effective-sql: efecto inválido ${JSON.stringify(kind)}`);
  return Prisma.sql`COALESCE(${a}."imputedKind", ${a}."kind") = ${Prisma.raw(`'${kind}'`)}`;
}

/**
 * «Visto al cobrar» (C-TP10 + M26): la recepción vio el cobro cuando marcó el copago si estaba acreditado (`settledAt`)
 * o, para uno imputado, si la imputación ya estaba hecha (`imputedAt`, siempre posterior a `settledAt`):
 * `COALESCE(c."imputedAt", c."settledAt") <= ref`. Un cobro imputado DESPUÉS del cobro a mano no se resta: la recepción
 * cobró el copago entero y ese cobro es un reintegro pendiente (la misma regla que una seña acreditada tarde).
 */
export function chargeSeenAtCollectSql(alias: ChargeSqlAlias, collectedAtRef: Prisma.Sql): Prisma.Sql {
  const a = aliasOf(alias);
  return Prisma.sql`COALESCE(${a}."imputedAt", ${a}."settledAt") <= ${collectedAtRef}`;
}

/**
 * Fixer de PP-W2 (M4, fail-closed): ¿este pago del plan PAID aporta CRÉDITO? No si tiene un reintegro pedido
 * (`rawPayload.refund.state = requested`: la plata está por volver, §5.2.4) ni uno PARCIAL hecho en Mercado Pago (F4:
 * MP lo informa como `approved` sin transición; `chargeFlagsOf(...).refundedCents > 0`). Del parcial no se sabe cuánto
 * sigue siendo del plan, así que el pago entero deja de ser crédito (las asignaciones que ya tenía no se tocan).
 *
 * Espejo SQL de `chargeFlagsOf` (JS): `attempts[]` del pago del cobro (`mpPaymentId`; sin id, todos los intentos) con
 * `refundedCents` numérico > 0. La paridad la prueba `[PP-W2F11]` (`pp-planpay-a`). Una sola regla para el saldo del
 * plan (`planMoneyByProgramInTx`) y el freno de `toggleBilling`; `loadPlanAllocationInTx` usa `chargeFlagsOf` directo.
 */
export function planChargeCreditableSql(alias: ChargeSqlAlias): Prisma.Sql {
  const a = aliasOf(alias);
  return Prisma.sql`((${a}."rawPayload"->'refund'->>'state') IS DISTINCT FROM 'requested'
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(${a}."rawPayload"->'attempts') = 'array'
                                                            THEN ${a}."rawPayload"->'attempts' ELSE '[]'::jsonb END) x
                     WHERE jsonb_typeof(x->'refundedCents') = 'number' AND (x->>'refundedCents')::numeric > 0
                       AND (${a}."mpPaymentId" IS NULL OR x->>'id' = ${a}."mpPaymentId")))`;
}

/** Lo mismo que `effectiveBookingSql` para Prisma. Va en un `AND: [...]` si el `where` ya tiene su propio `OR`. */
export function effectiveBookingWhere(bookingId: string): Prisma.OnlineChargeWhereInput {
  return { OR: [{ bookingId, imputedBookingId: null }, { imputedBookingId: bookingId }] };
}

/** Lo mismo que `effectiveKindSql` para Prisma. Va en un `AND: [...]` si el `where` ya tiene su propio `OR`. */
export function effectiveKindWhere(kind: EffectiveChargeKind): Prisma.OnlineChargeWhereInput {
  if (!KINDS.has(kind)) throw new Error(`online-charge-effective-sql: efecto inválido ${JSON.stringify(kind)}`);
  return { OR: [{ imputedKind: kind }, { imputedKind: null, kind }] };
}
