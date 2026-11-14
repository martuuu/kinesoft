import "server-only";
import { Prisma } from "@prisma/client";
import { auditInTx } from "@/lib/audit";
import { applyOnlineChargeToBookingInTx } from "@/lib/booking-copago-internal";
import type { BookingChangeRef } from "@/lib/booking-events-internal";
import { resolveBookingCopagoCents } from "@/lib/copago";
import { displayMemberName } from "@/lib/display-name";
import type { ImputationTargetsView, ImputationTargetView } from "@/lib/online-charge-actions-types";
import { effectiveBookingSql, effectiveKindSql } from "@/lib/online-charge-effective-sql";
import {
  imputationBlocker,
  imputationFit,
  targetBlocker,
  type ImputationBlocker,
  type ImputationSourceFacts,
  type ImputationTargetFacts,
  type TargetBlocker,
} from "@/lib/online-charge-imputation-logic";
import { remainingOf, type ChargeKind, type ChargeStatus, type ImputedKind } from "@/lib/online-charge-logic";
import { chargeFlagsOf } from "@/lib/online-charges-view";
import { bookingWhenLabel, IMPUTATION_VIEW_COPY } from "@/lib/online-payments-copy";
import { ONLINE_PAYMENTS_AUDIT } from "@/lib/online-payments-types";
import { cancelLiveLinksForBookingInTx, resolveLinkCopagoInTx } from "@/lib/payment-links-internal";
import type { DbClient } from "@/lib/rls";

/**
 * [CF5-IMP] Imputar un cobro online PAID a OTRO turno impago del mismo paciente y profesional (CF5 · MON-W2; diseño
 * `cf5-design-mon.md` §3.2 y §4; decisiones de Martin del 10-nov: «la posibilidad de imputar un cobro a un impago»,
 * «monto exacto y parcial, ya que si es seña siempre es parcial», «siempre al mismo profesional del turno; si es otro, se
 * devuelve por la app o por Mercado Pago y se crea un turno nuevo con el otro»).
 *
 * Por qué existe: un pago puede quedar sin turno vivo (pago fuera de término de la pasarela, turno cancelado o ausente,
 * link libre). Hasta CF5 la única salida era reintegrarlo desde Mercado Pago aunque el paciente tuviera otro turno impago
 * con el mismo profesional. `"bookingId"` no se puede mover (identidad inmutable del guard de M18, FK compuesta e índice
 * único del turnero): M26 suma `imputed*` y el cobro vale para el turno EFECTIVO (`COALESCE(imputedBookingId,
 * bookingId)`) con el efecto EFECTIVO (`COALESCE(imputedKind, kind)`).
 *
 * Solo los internos, en la tx del caller (la action `imputeOnlineCharge` de ACT, W3: getActor → zod → read-only →
 * `canCollectCopago` con el profesional del cobro → `runWithRls` → acá; después del commit vence las preferencias de
 * `cancelledChargeIds`, llama `afterBookingsCommitted(refs)` y revalida). `tenantId` a mano en cada sentencia: en prod
 * la conexión es BYPASSRLS y el WHERE es la única barrera (un id de otro consultorio da `not-found`, nunca un error).
 *
 * Orden de locks (§4, enmienda C2 (1e)): `Booking FOR UPDATE` (origen y destino, por id ascendente, UNA sentencia) →
 * `OnlineCharge FOR UPDATE`. Es el mismo orden que el webhook (turno efectivo → cobro) y que el cobro a mano (turno →
 * cobro): un reintegro que llega mientras se imputa espera al otro, y el consumidor re-bloquea si el turno efectivo
 * cambió. Sin advisory locks: imputar no cambia cupo ni agenda (solo plata de turnos ya dados).
 *
 * Nada de excedente (D-CF5-2): si el pago supera lo que falta del destino, no se escribe NADA (`excess`); se reintegra.
 */

/** Por qué no se imputó. `stale` = el destino cambió desde que se listó (optimistic lock: la UI recarga). */
export type ImputeChargeBlockReason = ImputationBlocker | TargetBlocker | "excess" | "stale" | "not-found";

export type ImputeChargeResult =
  | {
      kind: "ok";
      imputedKind: ImputedKind;
      remainingCents: number;
      /** Turnos que cambiaron (destino siempre; origen si se desmarcó o perdió la seña): `afterBookingsCommitted`. */
      refs: BookingChangeRef[];
      /** Links / «Pagar ahora» del destino anulados (`collected`): vencer sus preferencias DESPUÉS del commit. */
      cancelledChargeIds: string[];
      /** Ya estaba imputado a ESTE destino (doble click, reintento de red): no se escribió nada. */
      replay: boolean;
    }
  | { kind: "blocked"; reason: ImputeChargeBlockReason };

/**
 * El guard de M26 rechazó la imputación (SQLSTATE P0001). No debería pasar: las mismas reglas se chequean antes, con
 * los turnos y el cobro bloqueados. Si pasa (un camino nuevo que escribió sin lock), la tx queda abortada en Postgres y
 * NO se puede seguir en ella: por eso se TIRA (rollback de todo, incluidos los links anulados) en vez de devolver
 * `blocked`. La action lo atrapa afuera de `runWithRls` y muestra `imputationBlockerCopy(err.reason)`.
 */
export class ImputationGuardError extends Error {
  readonly reason: ImputationBlocker | TargetBlocker;
  constructor(reason: ImputationBlocker | TargetBlocker) {
    super(`imputación rechazada por el guard: ${reason}`);
    this.name = "ImputationGuardError";
    this.reason = reason;
  }
}

/**
 * Mensaje del guard de M26 → motivo (contrato de MIG, `cf5-handoffs.md` «Nota para IMP»). «No es un turno vivo del
 * mismo profesional y paciente» no dice cuál de las tres falló: un destino de otro paciente lo frena el guard ANTES que
 * la FK compuesta (23503), así que llega este mismo texto; se muestra como `not-live` («Ese turno ya no está por cobrar.
 * Elegí otro.»), que vale para los tres. Otro error (u otro P0001) → null: el caller lo re-tira tal cual.
 */
export function imputationGuardReasonOf(e: unknown): ImputationBlocker | TargetBlocker | null {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError || e instanceof Prisma.PrismaClientUnknownRequestError)) return null;
  const meta = e instanceof Prisma.PrismaClientKnownRequestError ? (e.meta as { code?: unknown; message?: unknown } | undefined) : undefined;
  const text = `${typeof meta?.message === "string" ? meta.message : ""} ${e.message}`;
  if (/solo se imputa un cobro pagado y sin cambiarle el estado/.test(text)) return "not-paid";
  if (/no es un turno vivo del mismo profesional y paciente/.test(text)) return "not-live";
  if (/el turno de origen sigue vivo/.test(text)) return "source-live";
  if (/la imputación ya se registró/.test(text)) return "already-imputed";
  // M33 (C-AUS2): no debería llegar (se chequea antes bajo lock, `feeApplied`); es la red si un camino nuevo crea el cargo
  // sin el lock del turno.
  if (/\(fee-applied\)/.test(text)) return "fee-applied";
  return null;
}

// ── Lectura de hechos ───────────────────────────────────────────────────────────────────────────────────────────────

type SourceRow = {
  sourceStatus: string | null;
  sourcePaymentStatus: string | null;
  sourceMethod: string | null;
  sourceCollectedById: string | null;
  /** M33 (C-AUS2): el origen tiene un cargo vivo que consume lo pagado (`feeAppliedSql`). */
  sourceFeeApplied: boolean | null;
};

/**
 * M33 (C-AUS2, «fee-applied»): ¿el turno `bookingIdSql` tiene un cargo vivo que consume lo pagado de antemano? Es la
 * MISMA condición que el guard de M33 (`online_charge_guard`, rama de la imputación): PENDING o PAID con
 * `depositAppliedCents > 0`. Va como columna de la sentencia que ya lee el turno (+0). Bajo el `Booking FOR UPDATE` es
 * exacta: todo escritor de un cargo toma antes ese mismo lock (C-AUS6).
 */
const feeAppliedSql = (tenantId: string, bookingIdSql: Prisma.Sql) => Prisma.sql`EXISTS (
  SELECT 1 FROM "BookingFee" f
   WHERE f."tenantId" = ${tenantId} AND f."bookingId" = ${bookingIdSql}
     AND f."status" IN ('PENDING', 'PAID') AND f."depositAppliedCents" > 0)`;

type ChargeFactsRow = {
  status: ChargeStatus;
  kind: ChargeKind;
  amountCents: number;
  practitionerId: string;
  patientId: string;
  bookingId: string | null;
  imputedBookingId: string | null;
  imputedKind: ImputedKind | null;
  mpStatus: string | null;
  mpPaymentId: string | null;
  rawPayload: unknown;
  /** M28: pago del plan (H-STAFF3-1: bloquea la imputación con copy, antes del UPDATE). */
  programId: string | null;
  /** M33: el link de un cargo por ausencia (C-AUS8): nunca se imputa (CHECK de forma). */
  feeId: string | null;
};

/**
 * Hechos del origen para `imputationBlocker` (D-CF5-4). `refundedCents`, `refundState` y `portalRefundOpen` (A1 del
 * revisor de PP-W2) salen SOLO de `chargeFlagsOf` (F4).
 */
function sourceFactsOf(c: ChargeFactsRow, s: SourceRow | null): ImputationSourceFacts {
  const flags = chargeFlagsOf(c.rawPayload, { mpPaymentId: c.mpPaymentId });
  return {
    status: c.status,
    imputedBookingId: c.imputedBookingId,
    // Sin turno de origen (link FREE) → null. Con `bookingId` pero sin fila (no debería: FK RESTRICT) → un origen
    // «vivo» ficticio: fail closed, nunca se imputa algo cuyo origen no se pudo ver.
    source: c.bookingId
      ? s && s.sourceStatus
        ? {
            status: s.sourceStatus,
            paymentStatus: s.sourcePaymentStatus ?? "UNPAID",
            copagoPaymentMethod: s.sourceMethod,
            copagoCollectedById: s.sourceCollectedById,
          }
        : { status: "CONFIRMED", paymentStatus: "UNPAID", copagoPaymentMethod: null, copagoCollectedById: null }
      : null,
    mpStatus: c.mpStatus,
    refundedCents: flags.refundedCents,
    refundState: flags.refundState,
    portalRefundOpen: flags.portalRefundOpen,
    programId: c.programId,
    feeLink: c.feeId != null,
    // Sin turno de origen no hay cargo que consuma nada; con turno sin fila, el origen ficticio de arriba ya bloquea.
    feeApplied: c.bookingId != null && s?.sourceFeeApplied === true,
  };
}

const utc = (d: Date) => Prisma.sql`(${d.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;

// ── Lista de destinos ───────────────────────────────────────────────────────────────────────────────────────────────

const DEFAULT_LIMIT = 30;
const FIT_RANK = { exact: 0, partial: 1, excess: 2 } as const;

/**
 * Turnos impagos del mismo paciente y profesional a los que se puede imputar el cobro (drawer «Imputar», D-CF5-3).
 *
 * ≤ 3 sentencias, sin importar cuántos candidatos haya ([CF5-IMP10], techo ≤ 5):
 *   1. el cobro + el turno de origen + el nombre del profesional (un SELECT con JOINs; `include` de Prisma serían 3);
 *   2. los candidatos con su servicio, el precio del profesional (`PractitionerService`, LEFT JOIN) y los dos EXISTS que
 *      los descartan (`Payment` legado PAID/AUTHORIZED, cobro online AUTHORIZED efectivo): PENDING, PAID y AUTHORIZED no
 *      entran nunca;
 *   3. SOLO si algún candidato no tiene copago propio: la cobertura del paciente y el «Particular» del consultorio, una
 *      vez para todos (el paciente es el mismo). Misma escalera que `resolveLinkCopagoInTx` (AUDIT §5.5): el «lo que
 *      falta» del drawer es el mismo que cobraría la Secretaría a mano o un link de pago. `resolveLinkCopagoInTx` por
 *      candidato serían hasta 4 sentencias × 30.
 *
 * Sin lock: es una lectura para mostrar. La imputación vuelve a leer todo bajo lock y compara `updatedAt` del destino.
 *
 * Los `limit` candidatos más cercanos a `now` (pasados impagos y próximos), y se ordenan «lo cubre entero» primero,
 * después los parciales y al final los que el pago excede (se muestran deshabilitados con su motivo); dentro de cada
 * grupo, por fecha. `truncated` = había más.
 */
export async function imputationTargetsInTx(
  tx: DbClient,
  o: { tenantId: string; chargeId: string; now: Date; limit?: number }
): Promise<{ ok: true; view: ImputationTargetsView } | { ok: false; reason: ImputationBlocker | "not-found" }> {
  const limit = Math.min(Math.max(Math.trunc(o.limit ?? DEFAULT_LIMIT) || DEFAULT_LIMIT, 1), DEFAULT_LIMIT);

  const [c] = await tx.$queryRaw<
    (ChargeFactsRow & SourceRow & { id: string; approvedAt: Date | null; practitionerName: string | null; sourceScheduledFor: Date | null })[]
  >`
    SELECT c."id", c."status"::text AS "status", c."kind"::text AS "kind", c."amountCents", c."practitionerId", c."patientId",
      c."bookingId", c."imputedBookingId", c."imputedKind"::text AS "imputedKind", c."mpStatus", c."mpPaymentId", c."approvedAt",
      c."rawPayload", c."programId", c."feeId", u."fullName" AS "practitionerName",
      s."status"::text AS "sourceStatus", s."paymentStatus"::text AS "sourcePaymentStatus",
      s."copagoPaymentMethod"::text AS "sourceMethod", s."copagoCollectedById" AS "sourceCollectedById",
      s."scheduledFor" AS "sourceScheduledFor",
      (s."id" IS NOT NULL AND ${feeAppliedSql(o.tenantId, Prisma.sql`s."id"`)}) AS "sourceFeeApplied"
    FROM "OnlineCharge" c
    JOIN "Practitioner" p ON p."id" = c."practitionerId" AND p."tenantId" = c."tenantId"
    LEFT JOIN "UserProfile" u ON u."id" = p."userId"
    LEFT JOIN "Booking" s ON s."id" = c."bookingId" AND s."tenantId" = c."tenantId"
    WHERE c."id" = ${o.chargeId} AND c."tenantId" = ${o.tenantId}`;
  if (!c) return { ok: false, reason: "not-found" };
  const blocked = imputationBlocker(sourceFactsOf(c, c));
  if (blocked) return { ok: false, reason: blocked };

  const rows = await tx.$queryRaw<
    {
      id: string;
      patientId: string | null;
      practitionerId: string;
      status: string;
      paymentStatus: string;
      copagoCents: number | null;
      onlineDepositCents: number;
      scheduledFor: Date;
      updatedAt: Date;
      inPlan: boolean;
      serviceName: string;
      servicePriceCents: number;
      practitionerPriceCents: number | null;
    }[]
  >`
    SELECT b."id", b."patientId", b."practitionerId", b."status"::text AS "status", b."paymentStatus"::text AS "paymentStatus",
      b."copagoCents", b."onlineDepositCents", b."scheduledFor", b."updatedAt",
      (b."programId" IS NOT NULL OR b."pricedByPlan") AS "inPlan",
      sv."name" AS "serviceName", sv."priceCents" AS "servicePriceCents", ps."priceCents" AS "practitionerPriceCents"
    FROM "Booking" b
    JOIN "Service" sv ON sv."id" = b."serviceId" AND sv."tenantId" = b."tenantId"
    LEFT JOIN "PractitionerService" ps
      ON ps."tenantId" = b."tenantId" AND ps."practitionerId" = b."practitionerId" AND ps."serviceId" = b."serviceId"
    WHERE b."tenantId" = ${o.tenantId} AND b."patientId" = ${c.patientId} AND b."practitionerId" = ${c.practitionerId}
      AND b."status" IN ('CONFIRMED', 'COMPLETED') AND b."paymentStatus" IN ('UNPAID', 'FAILED')
      AND b."id" <> ${c.bookingId ?? ""}
      AND NOT EXISTS (SELECT 1 FROM "Payment" pm WHERE pm."bookingId" = b."id" AND pm."status" IN ('PAID', 'AUTHORIZED'))
      AND NOT EXISTS (SELECT 1 FROM "OnlineCharge" oc WHERE oc."tenantId" = ${o.tenantId} AND oc."status" = 'AUTHORIZED'
                        AND ${effectiveBookingSql("oc", Prisma.sql`b."id"`)})
    ORDER BY abs(extract(epoch FROM (b."scheduledFor" - ${utc(o.now)}))) ASC, b."id" ASC
    LIMIT ${limit + 1}`;
  const truncated = rows.length > limit;
  const candidates = rows.slice(0, limit);

  let ladder: { particularCopago: number | null; hasCoverage: boolean; coverageCopago: number | null; insurerCopago: number | null; insurerIsParticular: boolean } | null =
    null;
  if (candidates.some((b) => b.copagoCents == null)) {
    // = `resolveLinkCopagoInTx` (cobertura más reciente por id; «Particular» del consultorio), en UNA sentencia.
    const [l] = await tx.$queryRaw<
      { particularCopago: number | null; hasCoverage: boolean; coverageCopago: number | null; insurerCopago: number | null; insurerIsParticular: boolean | null }[]
    >`
      SELECT (SELECT i."copagoCents" FROM "Insurer" i WHERE i."tenantId" = ${o.tenantId} AND i."isParticular" LIMIT 1) AS "particularCopago",
        (cov."id" IS NOT NULL) AS "hasCoverage", cov."copagoCents" AS "coverageCopago", cov."insurerCopago", cov."insurerIsParticular"
      FROM (SELECT 1) AS one
      LEFT JOIN LATERAL (
        SELECT cv."id", cv."copagoCents", ins."copagoCents" AS "insurerCopago", ins."isParticular" AS "insurerIsParticular"
        FROM "Coverage" cv
        JOIN "Patient" pa ON pa."id" = cv."patientId" AND pa."tenantId" = ${o.tenantId}
        LEFT JOIN "Insurer" ins ON ins."id" = cv."insurerId"
        WHERE cv."patientId" = ${c.patientId}
        ORDER BY cv."id" DESC
        LIMIT 1
      ) cov ON true`;
    ladder = {
      particularCopago: l?.particularCopago ?? null,
      hasCoverage: l?.hasCoverage === true,
      coverageCopago: l?.coverageCopago ?? null,
      insurerCopago: l?.insurerCopago ?? null,
      insurerIsParticular: l?.insurerIsParticular === true,
    };
  }

  const charge = { bookingId: c.bookingId, patientId: c.patientId, practitionerId: c.practitionerId };
  const targets: ImputationTargetView[] = [];
  for (const b of candidates) {
    const copagoCents =
      b.copagoCents != null
        ? b.copagoCents
        : resolveBookingCopagoCents({
            bookingOverride: null,
            coverageOverride: ladder?.coverageCopago ?? null,
            hasCoverage: ladder?.hasCoverage === true,
            insurerCopago: ladder?.insurerCopago ?? null,
            particularCopago: ladder?.particularCopago ?? null,
            servicePriceCents: b.servicePriceCents ?? 0,
            practitionerPriceCents: b.practitionerPriceCents,
            insurerIsParticular: ladder?.insurerIsParticular === true,
          });
    const facts: ImputationTargetFacts = {
      id: b.id,
      patientId: b.patientId,
      practitionerId: b.practitionerId,
      status: b.status,
      paymentStatus: b.paymentStatus,
      legacyPaid: false, // descartado en la SQL
      inFlight: false, // ídem
      resolvedCopagoCents: copagoCents,
      onlineDepositCents: b.onlineDepositCents,
    };
    // Las mismas reglas que la imputación (la SQL ya filtra; esto deja afuera «no falta nada» y es la paridad).
    if (targetBlocker(charge, facts)) continue;
    const remainingCents = remainingOf(facts);
    const fit = imputationFit(c.amountCents, remainingCents);
    targets.push({
      bookingId: b.id,
      scheduledFor: b.scheduledFor.toISOString(),
      whenLabel: bookingWhenLabel(b.scheduledFor),
      serviceName: b.serviceName,
      status: b.status as ImputationTargetView["status"],
      updatedAt: b.updatedAt.toISOString(),
      copagoCents,
      depositCents: b.onlineDepositCents,
      remainingCents,
      fit: fit.fit,
      afterCents: fit.afterCents,
      inPlan: b.inPlan,
    });
  }
  targets.sort((a, b) => FIT_RANK[a.fit] - FIT_RANK[b.fit] || a.scheduledFor.localeCompare(b.scheduledFor) || a.bookingId.localeCompare(b.bookingId));

  return {
    ok: true,
    view: {
      charge: {
        id: c.id,
        amountCents: c.amountCents,
        kind: c.kind,
        approvedAtLabel: c.approvedAt ? bookingWhenLabel(c.approvedAt) : null,
        practitionerName: displayMemberName(c.practitionerName) || null,
        sourceLabel: !c.bookingId
          ? IMPUTATION_VIEW_COPY.fromFreeLink
          : c.sourceScheduledFor
            ? IMPUTATION_VIEW_COPY.fromBooking(bookingWhenLabel(c.sourceScheduledFor))
            : IMPUTATION_VIEW_COPY.fromUnknown,
      },
      targets,
      truncated,
    },
  };
}

// ── Imputar ─────────────────────────────────────────────────────────────────────────────────────────────────────────

type BookingFactsRow = {
  id: string;
  patientId: string | null;
  practitionerId: string;
  serviceId: string;
  status: string;
  paymentStatus: string;
  copagoPaymentMethod: string | null;
  copagoCollectedById: string | null;
  copagoCents: number | null;
  onlineDepositCents: number;
  scheduledFor: Date;
  roomId: string | null;
  updatedAt: Date;
  legacyPaid: boolean;
  inFlight: boolean;
  otherFullPaid: boolean;
  /** M33 (C-AUS2): cargo vivo que consume lo pagado (solo importa en el origen). */
  feeApplied: boolean;
};

const refOf = (b: BookingFactsRow): BookingChangeRef => ({
  bookingId: b.id,
  practitionerId: b.practitionerId,
  scheduledFor: b.scheduledFor,
  roomId: b.roomId,
  kind: "booking",
});

/**
 * Imputa el cobro `chargeId` al turno `targetBookingId`. Pasos (§3.2, en este orden):
 *   1. `Booking FOR UPDATE` del origen (si hay) y del destino, por id ascendente, en una sentencia. El `bookingId` del
 *      cobro se lee antes SIN lock: es inmutable (guard de M18), así que no puede cambiar entre esa lectura y el lock.
 *   2. `OnlineCharge FOR UPDATE` + los hechos de los dos turnos (sentencia aparte, después de los locks: snapshot nuevo
 *      que ve lo que commiteó quien tenía el turno, igual que `toggleBilling`).
 *   3. Replay: ya imputado a ESTE destino → ok sin escribir (antes de `already-imputed` y de `stale`: la propia
 *      imputación movió el `updatedAt` del destino).
 *   4. Origen (`imputationBlocker`) → destino cambiado (`stale`) → copago resuelto del destino (`resolveLinkCopagoInTx`,
 *      la escalera de la agenda) → destino (`targetBlocker`, que necesita ese copago para «no falta nada») →
 *      `imputationFit`. `excess` corta acá: NADA escrito
 *      (D-CF5-2). Por eso los chequeos van antes que cualquier escritura (el diseño listaba anular los links antes del
 *      copago; no depende de él y así un `excess` no deja links anulados en una tx que el caller commitea).
 *   5. Anula los links / «Pagar ahora» vivos del DESTINO (`collected`, con el turnero: el turno es CONFIRMED o COMPLETED,
 *      TP-ZF1). Con la plata imputada un link por «lo que falta» cobraría de más; en el parcial también (su monto se
 *      calculó con el saldo de antes).
 *   6. Si el cobro es un FULL que había dejado el origen PAID por Mercado Pago (D-CF4-8 / D-CF5-1) y ningún otro pago
 *      total ni `Payment` legado lo sigue cubriendo → `unmark-paid` del origen.
 *   7. UPDATE `imputed*` (el trigger de M26 mueve la seña efectiva del origen al destino y les toca `updatedAt`).
 *   8. FULL (exacto) → `mark-paid` del destino con el copago resuelto (lo congela, como el webhook).
 *   9. `auditInTx` (`onlineCharge.imputed`, sin PHI).
 */
export async function imputeChargeInTx(
  tx: DbClient,
  o: { tenantId: string; chargeId: string; targetBookingId: string; expectedTargetUpdatedAt: Date; actorUserId: string; now: Date }
): Promise<ImputeChargeResult> {
  const { tenantId } = o;
  const [head] = await tx.$queryRaw<{ bookingId: string | null }[]>`
    SELECT "bookingId" FROM "OnlineCharge" WHERE "id" = ${o.chargeId} AND "tenantId" = ${tenantId}`;
  if (!head) return { kind: "blocked", reason: "not-found" };
  const sourceId = head.bookingId;
  const lockIds = [...new Set([sourceId, o.targetBookingId].filter((x): x is string => typeof x === "string" && x.length > 0))].sort();

  // 1. Turnos (id ascendente: dos imputaciones cruzadas toman los locks en el mismo orden).
  await tx.$queryRaw`
    SELECT "id" FROM "Booking" WHERE "tenantId" = ${tenantId} AND "id" IN (${Prisma.join(lockIds)}) ORDER BY "id" FOR UPDATE`;
  // 2. Cobro, después los hechos de los turnos.
  const [c] = await tx.$queryRaw<ChargeFactsRow[]>`
    SELECT "status"::text AS "status", "kind"::text AS "kind", "amountCents", "practitionerId", "patientId", "bookingId",
      "imputedBookingId", "imputedKind"::text AS "imputedKind", "mpStatus", "mpPaymentId", "rawPayload", "programId", "feeId"
    FROM "OnlineCharge" WHERE "id" = ${o.chargeId} AND "tenantId" = ${tenantId} FOR UPDATE`;
  if (!c) return { kind: "blocked", reason: "not-found" };
  const rows = await tx.$queryRaw<BookingFactsRow[]>`
    SELECT b."id", b."patientId", b."practitionerId", b."serviceId", b."status"::text AS "status",
      b."paymentStatus"::text AS "paymentStatus", b."copagoPaymentMethod"::text AS "copagoPaymentMethod",
      b."copagoCollectedById", b."copagoCents", b."onlineDepositCents", b."scheduledFor", b."roomId", b."updatedAt",
      EXISTS (SELECT 1 FROM "Payment" pm WHERE pm."bookingId" = b."id" AND pm."status" IN ('PAID', 'AUTHORIZED')) AS "legacyPaid",
      EXISTS (SELECT 1 FROM "OnlineCharge" oc WHERE oc."tenantId" = ${tenantId} AND oc."status" = 'AUTHORIZED'
                AND ${effectiveBookingSql("oc", Prisma.sql`b."id"`)}) AS "inFlight",
      EXISTS (SELECT 1 FROM "OnlineCharge" oc WHERE oc."tenantId" = ${tenantId} AND oc."id" <> ${o.chargeId}
                AND oc."status" = 'PAID' AND ${effectiveBookingSql("oc", Prisma.sql`b."id"`)}
                AND ${effectiveKindSql("oc", "FULL")}) AS "otherFullPaid",
      ${feeAppliedSql(tenantId, Prisma.sql`b."id"`)} AS "feeApplied"
    FROM "Booking" b WHERE b."tenantId" = ${tenantId} AND b."id" IN (${Prisma.join(lockIds)})`;
  const byId = new Map(rows.map((r) => [r.id, r]));
  const target = byId.get(o.targetBookingId);
  if (!target) return { kind: "blocked", reason: "not-found" };
  const source = sourceId ? (byId.get(sourceId) ?? null) : null;

  // 3. Replay.
  if (c.imputedBookingId === o.targetBookingId && c.imputedKind) {
    const remainingCents =
      c.imputedKind === "FULL" ? 0 : remainingOf({ resolvedCopagoCents: await resolveLinkCopagoInTx(tx, tenantId, target), onlineDepositCents: target.onlineDepositCents });
    return { kind: "ok", imputedKind: c.imputedKind, remainingCents, refs: [], cancelledChargeIds: [], replay: true };
  }

  // 4. Reglas (las mismas funciones puras que habilitan el botón, con los hechos leídos bajo lock).
  const sourceBlock = imputationBlocker(
    sourceFactsOf(
      c,
      source
        ? {
            sourceStatus: source.status,
            sourcePaymentStatus: source.paymentStatus,
            sourceMethod: source.copagoPaymentMethod,
            sourceCollectedById: source.copagoCollectedById,
            sourceFeeApplied: source.feeApplied,
          }
        : null
    )
  );
  if (sourceBlock) return { kind: "blocked", reason: sourceBlock };
  if (target.updatedAt.getTime() !== o.expectedTargetUpdatedAt.getTime()) return { kind: "blocked", reason: "stale" };
  const resolvedCopagoCents = await resolveLinkCopagoInTx(tx, tenantId, target);
  const targetFacts: ImputationTargetFacts = {
    id: target.id,
    patientId: target.patientId,
    practitionerId: target.practitionerId,
    status: target.status,
    paymentStatus: target.paymentStatus,
    legacyPaid: target.legacyPaid,
    inFlight: target.inFlight,
    resolvedCopagoCents,
    onlineDepositCents: target.onlineDepositCents,
  };
  const targetBlock = targetBlocker({ bookingId: c.bookingId, patientId: c.patientId, practitionerId: c.practitionerId }, targetFacts);
  if (targetBlock) return { kind: "blocked", reason: targetBlock };
  const remainingBefore = remainingOf(targetFacts);
  const fit = imputationFit(c.amountCents, remainingBefore);
  if (fit.fit === "excess") return { kind: "blocked", reason: "excess" };

  // 5. Links vivos del destino.
  const { cancelledChargeIds } = await cancelLiveLinksForBookingInTx(tx, {
    tenantId,
    bookingId: target.id,
    reason: "collected",
    byUserId: o.actorUserId,
    includeTurnero: true,
  });

  // 6. Origen: deja de figurar pagado con la plata que se va.
  let sourceUnmarked = false;
  if (source && c.kind === "FULL" && !source.otherFullPaid && !source.legacyPaid) {
    sourceUnmarked = (
      await applyOnlineChargeToBookingInTx(tx, { tenantId, bookingId: source.id, effect: "unmark-paid", copagoBasisCents: null })
    ).written;
  }

  // 7. La imputación (write-once, D-CF5-5). El WHERE repite lo que el guard exige: con el lock no debería fallar.
  let n: number;
  try {
    n = await tx.$executeRaw`
      UPDATE "OnlineCharge"
         SET "imputedBookingId" = ${target.id}, "imputedKind" = ${fit.imputedKind}::"OnlineChargeKind",
             "imputedAt" = ${utc(o.now)}, "imputedByUserId" = ${o.actorUserId}, "updatedAt" = ${utc(o.now)}
       WHERE "id" = ${o.chargeId} AND "tenantId" = ${tenantId} AND "status" = 'PAID' AND "imputedBookingId" IS NULL`;
  } catch (e) {
    const reason = imputationGuardReasonOf(e);
    if (reason) throw new ImputationGuardError(reason);
    throw e;
  }
  // 0 filas con el cobro bloqueado y PAID sin imputar es imposible; si pasa, nada de lo de arriba puede quedar.
  if (n !== 1) throw new ImputationGuardError("not-paid");

  // 8. Exacto: el destino queda pagado por Mercado Pago con el copago congelado.
  if (fit.imputedKind === "FULL") {
    await applyOnlineChargeToBookingInTx(tx, { tenantId, bookingId: target.id, effect: "mark-paid", copagoBasisCents: resolvedCopagoCents });
  }

  // 9. Audit (ids y montos, sin PHI).
  await auditInTx(tx, {
    tenantId,
    actorId: o.actorUserId,
    action: ONLINE_PAYMENTS_AUDIT.onlineChargeImputed,
    entity: "OnlineCharge",
    entityId: o.chargeId,
    payload: {
      sourceBookingId: sourceId,
      targetBookingId: target.id,
      kind: c.kind,
      imputedKind: fit.imputedKind,
      amountCents: c.amountCents,
      remainingBeforeCents: remainingBefore,
      remainingCents: fit.afterCents,
      sourceUnmarked,
      cancelledChargeIds,
    },
  });

  // El destino cambió siempre (mark-paid o la seña del trigger). El origen, si se desmarcó o perdió una seña.
  const refs: BookingChangeRef[] = [refOf(target)];
  if (source && (sourceUnmarked || c.kind === "DEPOSIT")) refs.push(refOf(source));
  return { kind: "ok", imputedKind: fit.imputedKind, remainingCents: fit.afterCents, refs, cancelledChargeIds, replay: false };
}
