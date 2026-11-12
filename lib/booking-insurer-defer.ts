"use server";

/**
 * F2 (12-nov) «Lo paga la obra social» y su reverso «Cobrar al paciente $X» (`wip-20/f2-obra-social-investigacion.md`
 * §3A/§5; decisiones P1-P3 en `COPAGO_PAYER_POLICY`, `lib/booking-insurer-defer-logic.ts`). Sin migración y SIN tocar
 * `lib/copago.ts` ni `lib/bookings.ts` (serial): escritor del copago fuera de bookings, como el del webhook de MP
 * (`lib/booking-copago-internal.ts`).
 *
 * Contrato (AGENTS.md §4): `getActor()` → zod → `runWithRls(tenantId, tx => …)` con `tenantId` a mano en cada WHERE
 * (en prod la conexión tiene BYPASSRLS: es la única barrera) → `Booking FOR UPDATE` → re-evaluar TODO dentro de la tx
 * con la fila bloqueada → `updateMany` con CAS por `updatedAt` → audit en la misma tx (o los dos, o ninguno).
 */
import { revalidatePath } from "next/cache";
import { Prisma, type PaymentStatus } from "@prisma/client";
import { getActor } from "@/lib/session";
import { runWithRls, type DbClient } from "@/lib/rls";
import { auditInTx } from "@/lib/audit";
import { actorCapsInTx } from "@/lib/bookings-core";
import { afterBookingsCommitted } from "@/lib/booking-events-internal";
import { getParticularCopagoCents, resolveBookingCopagoCents } from "@/lib/billing-internal";
import { STALE_ERROR } from "@/lib/bookings-constants";
import { COLLECT_COPY } from "@/lib/booking-collect";
import { withReadOnlyResult } from "@/lib/read-only-result";
import {
  COPAGO_PAYER_AUDIT,
  COPAGO_PAYER_COPY,
  canSetCopagoPayer,
  copagoPayerBlock,
  copagoPayerWrite,
  type CopagoPayerBlock,
  type CopagoPayerCoverage,
  type CopagoPayerMoney,
} from "@/lib/booking-insurer-defer-logic";
import {
  CopagoPayerInputSchema,
  CopagoPayerKeySchema,
  type CopagoPayerErrorCode,
  type CopagoPayerInput,
  type CopagoPayerResult,
  type CopagoPayerSuggestion,
} from "@/lib/booking-insurer-defer-types";
import type { ActionResult } from "@/lib/validation";

const ROW_SELECT = {
  id: true,
  patientId: true,
  practitionerId: true,
  serviceId: true,
  scheduledFor: true,
  roomId: true,
  updatedAt: true,
  status: true,
  paymentStatus: true,
  copagoCents: true,
  onlineDepositCents: true,
  insurerPaidAt: true,
  programId: true,
  sessionId: true,
  pricedByPlan: true,
} as const;

type Row = Prisma.BookingGetPayload<{ select: typeof ROW_SELECT }>;

/**
 * La cobertura vigente (id mayor, como `resolvePatientBillingInTx`) y lo que la escalera necesita. `tenantId` a mano
 * en el paciente y en la fila del catálogo: una `Coverage` no tiene `tenantId` propio y la FK a `Insurer` saltea RLS.
 */
async function coverageInTx(tx: DbClient, tenantId: string, patientId: string | null) {
  if (!patientId) return null;
  return tx.coverage.findFirst({
    where: { patientId, patient: { tenantId } },
    orderBy: { id: "desc" },
    select: {
      copagoCents: true,
      insurerRef: { select: { tenantId: true, copagoCents: true, fixedFeeCents: true, isParticular: true } },
    },
  });
}
type CoverageRow = Awaited<ReturnType<typeof coverageInTx>>;

function coverageKind(c: CoverageRow, tenantId: string): CopagoPayerCoverage {
  if (!c) return { kind: "none" };
  // Una fila del catálogo de OTRO consultorio (dato corrupto) cuenta como texto libre: falla cerrado con P2.
  const ref = c.insurerRef && c.insurerRef.tenantId === tenantId ? c.insurerRef : null;
  if (!ref) return { kind: "freeText" };
  if (ref.isParticular) return { kind: "particular" };
  return { kind: "insurer", feeCents: ref.fixedFeeCents };
}

/**
 * La escalera de `lib/copago.ts` SIN el override del turno (`bookingOverride: null`): lo que el turno cobraría si no
 * tuviera copago propio. Mismas lecturas que el congelado de `toggleBilling` (Q8 / CF3 PR-C1): cobertura, «Particular»
 * y precio del servicio con el del profesional del turno en UNA sentencia (LEFT JOIN). Es un llamado, no un cambio.
 */
async function ladderCentsInTx(tx: DbClient, tenantId: string, row: Pick<Row, "patientId" | "practitionerId" | "serviceId">) {
  const [coverage, particularCopago, [service]] = await Promise.all([
    coverageInTx(tx, tenantId, row.patientId),
    getParticularCopagoCents(tenantId, tx),
    tx.$queryRaw<{ priceCents: number; practitionerPriceCents: number | null }[]>`
      SELECT s."priceCents", ps."priceCents" AS "practitionerPriceCents"
      FROM "Service" s
      LEFT JOIN "PractitionerService" ps
        ON ps."serviceId" = s."id" AND ps."practitionerId" = ${row.practitionerId} AND ps."tenantId" = ${tenantId}
      WHERE s."id" = ${row.serviceId} AND s."tenantId" = ${tenantId}`,
  ]);
  const ref = coverage?.insurerRef && coverage.insurerRef.tenantId === tenantId ? coverage.insurerRef : null;
  const ladderCents = resolveBookingCopagoCents({
    bookingOverride: null,
    coverageOverride: coverage?.copagoCents ?? null,
    hasCoverage: !!coverage,
    insurerCopago: ref ? ref.copagoCents : null,
    particularCopago,
    servicePriceCents: service?.priceCents ?? 0,
    practitionerPriceCents: service?.practitionerPriceCents ?? null,
    insurerIsParticular: ref?.isParticular === true,
  });
  return { ladderCents, coverage: coverageKind(coverage, tenantId) };
}

/**
 * Plata online o legada del turno, en UNA sentencia y DESPUÉS del `FOR UPDATE` (snapshot nuevo: ve lo que un webhook
 * que esperaba el mismo lock commiteó; molde de `toggleBilling`, `lib/bookings.ts`).
 * - `OnlineCharge` ACTIVE (link o turnero vivo), AUTHORIZED o PAID, propio o imputado a este turno (M26). Más amplio
 *   que el de `toggleBilling` a propósito: acá no hay un caso en que un cobro online vivo deba dejar pasar el cambio.
 * - asignaciones vivas de un pago del plan (M28).
 * - `Payment` legado con plata.
 */
async function moneyInTx(tx: DbClient, tenantId: string, id: string): Promise<CopagoPayerMoney> {
  const [m] = await tx.$queryRaw<{ legacyStatus: string | null; onlineCharge: boolean; planAllocatedCents: number }[]>`
    SELECT
      (SELECT p."status"::text FROM "Payment" p WHERE p."bookingId" = ${id}) AS "legacyStatus",
      EXISTS (SELECT 1 FROM "OnlineCharge" c
               WHERE c."tenantId" = ${tenantId} AND (c."bookingId" = ${id} OR c."imputedBookingId" = ${id})
                 AND c."status" IN ('ACTIVE', 'AUTHORIZED', 'PAID')) AS "onlineCharge",
      COALESCE((SELECT sum(a."cents") FROM "OnlineChargeAllocation" a
                 WHERE a."tenantId" = ${tenantId} AND a."bookingId" = ${id} AND a."reversedAt" IS NULL), 0)::int AS "planAllocatedCents"`;
  return {
    legacyPayment: m.legacyStatus === "PAID" || m.legacyStatus === "AUTHORIZED" || m.legacyStatus === "REFUNDED",
    onlineCharge: m.onlineCharge,
    planAllocatedCents: m.planAllocatedCents,
  };
}

const fail = (code: CopagoPayerErrorCode, error: string) => ({ ok: false as const, error, code });

function blockFailure(b: CopagoPayerBlock) {
  return fail(b, COPAGO_PAYER_COPY.blocks[b]);
}

/**
 * Pasa el copago del turno a la obra social (`{ to: "insurer" }`: copago del turno = $0, sale de «Por cobrar») o lo
 * vuelve al paciente (`{ to: "patient", amountCents }`: copago = X > 0, vuelve a «Por cobrar»). Solo turnos sueltos,
 * impagos (UNPAID/FAILED), sin plata online ni legada; «insurer» exige cobertura del catálogo con arancel (P2).
 *
 * - `expectedUpdatedAt`: la versión de la fila que la recepción ve (ISO). Distinta → `stale`, sin escribir.
 * - `idempotencyKey`: UUID por instancia del modal. Si ya se aplicó con esa clave (doble clic, reintento de red), no
 *   escribe y devuelve la fila actual con `replayed: true`. Sin migración no hay una columna para la clave: va en el
 *   payload del audit del write (mismo molde que el replay de la cancelación del portal, `replayOf` en
 *   `lib/portal-booking-cancel-internal.ts`), y se busca con el turno ya bloqueado, así dos envíos simultáneos se
 *   serializan y el segundo ve el audit del primero.
 *
 * Escribe SOLO `copagoCents` (y `updatedAt`): no toca `paymentStatus`, medio, quién cobró, `copagoPaidAt` ni
 * `insurerPaidAt`, así Caja, Reparto, Ingresos y el percibido de Facturación no cuentan plata nueva ([F2-7]).
 */
export async function setBookingCopagoPayer(
  id: string,
  input: CopagoPayerInput,
  expectedUpdatedAt: string,
  idempotencyKey: string
): Promise<CopagoPayerResult> {
  const actor = await getActor();
  const parsed = CopagoPayerInputSchema.safeParse(input);
  if (!parsed.success) {
    const patientSide = typeof input === "object" && input != null && (input as { to?: unknown }).to === "patient";
    return fail("invalid", patientSide ? COPAGO_PAYER_COPY.amountInvalid : COPAGO_PAYER_COPY.keyInvalid);
  }
  const key = CopagoPayerKeySchema.safeParse(idempotencyKey);
  const expected = typeof expectedUpdatedAt === "string" ? new Date(expectedUpdatedAt) : null;
  if (!key.success || typeof id !== "string" || id.length === 0 || !expected || Number.isNaN(+expected)) {
    return fail("invalid", COPAGO_PAYER_COPY.keyInvalid);
  }
  const data = parsed.data;
  const action = COPAGO_PAYER_AUDIT[data.to];
  const tenantId = actor.tenantId;

  const res = await withReadOnlyResult(() =>
    runWithRls(tenantId, async (tx) => {
      // 1. El turno bloqueado ANTES de leer nada que decida: el cobro a mano (`toggleBilling`) y el webhook de MP toman
      //    el mismo lock primero (orden turno → cobro), así nadie cambia el estado entre esta decisión y el write. Con
      //    `tenantId` en el WHERE: un id de otro consultorio no bloquea ni encuentra nada (404 sin escribir).
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "Booking" WHERE "id" = ${id} AND "tenantId" = ${tenantId} FOR UPDATE`;
      if (locked.length !== 1) return { kind: "notfound" as const };
      // 2. La fila, leída con el lock tomado (sentencia nueva = snapshot nuevo).
      const row = await tx.booking.findFirst({ where: { id, tenantId }, select: ROW_SELECT });
      if (!row) return { kind: "notfound" as const };
      // 3. Replay: la misma clave ya se aplicó en este sentido. Antes del stale: el reintento llega con la versión
      //    vieja (la del primer envío) y tiene que leerse como éxito, no como «cambió en otra sesión».
      const prior = await tx.auditEvent.findFirst({
        where: { tenantId, entity: "Booking", entityId: id, action, payload: { path: ["idempotencyKey"], equals: key.data } },
        select: { id: true },
      });
      if (prior) {
        const copagoCents = row.copagoCents ?? (await ladderCentsInTx(tx, tenantId, row)).ladderCents;
        return { kind: "ok" as const, updatedAt: row.updatedAt, copagoCents, replayed: true, row };
      }
      if (+row.updatedAt !== +expected) return { kind: "stale" as const };
      // 4. Gate (P1): el de cobrar el turno, con la membresía leída en ESTA tx.
      const caps = await actorCapsInTx(tx, actor);
      if (!canSetCopagoPayer(caps, actor.practitionerId, row.practitionerId)) {
        return caps.has("billing.collectOwn")
          ? { kind: "forbidden" as const, code: "forbiddenOwn" as const, error: COLLECT_COPY.ownOnly }
          : { kind: "forbidden" as const, code: "forbiddenRole" as const, error: COLLECT_COPY.roleCannotCollect };
      }
      // 5. Hechos con la fila bloqueada y decisión pura (la misma que usa la UI).
      const [money, ladder] = await Promise.all([moneyInTx(tx, tenantId, id), ladderCentsInTx(tx, tenantId, row)]);
      const block = copagoPayerBlock(data.to, {
        status: row.status,
        paymentStatus: row.paymentStatus,
        effectiveCopagoCents: row.copagoCents ?? ladder.ladderCents,
        onlineDepositCents: row.onlineDepositCents,
        plan: row.programId != null || row.sessionId != null || row.pricedByPlan,
        insurerPaid: row.insurerPaidAt != null,
        coverage: ladder.coverage,
        money,
      });
      if (block) return { kind: "blocked" as const, block };
      // 6. Write con CAS por `updatedAt` + las precondiciones en el WHERE (defensa: con el lock no deberían fallar).
      const write = copagoPayerWrite(data);
      const unpaid: PaymentStatus[] = ["UNPAID", "FAILED"];
      const upd = await tx.booking.updateMany({
        where: {
          id,
          tenantId,
          updatedAt: row.updatedAt,
          paymentStatus: { in: unpaid },
          programId: null,
          sessionId: null,
          pricedByPlan: false,
          status: { notIn: ["CANCELLED", "NO_SHOW"] },
        },
        data: write,
      });
      if (upd.count === 0) return { kind: "stale" as const };
      // 7. Audit en la misma tx (PL-A, plata). Payload sin PHI: la clave, el override de antes (null = seguía la
      //    escalera), lo que regía (`fromCents`), la escalera sin override (`resolvedCents`) y lo escrito.
      await auditInTx(tx, {
        tenantId,
        actorId: actor.userId ?? undefined,
        action,
        entity: "Booking",
        entityId: id,
        payload: {
          idempotencyKey: key.data,
          overrideCents: row.copagoCents,
          fromCents: row.copagoCents ?? ladder.ladderCents,
          resolvedCents: ladder.ladderCents,
          toCents: write.copagoCents,
        },
      });
      const after = await tx.booking.findFirst({ where: { id, tenantId }, select: { updatedAt: true } });
      return { kind: "ok" as const, updatedAt: after!.updatedAt, copagoCents: write.copagoCents, replayed: false, row };
    })
  );

  if ("ok" in res) return fail("readOnly", res.error);
  if (res.kind === "notfound") return fail("notFound", "Turno no encontrado.");
  if (res.kind === "stale") return fail("stale", STALE_ERROR);
  if (res.kind === "forbidden") return fail(res.code, res.error);
  if (res.kind === "blocked") return blockFailure(res.block);
  if (!res.replayed) {
    // Post-commit, como `toggleBilling`: Facturación del paciente y la agenda/sala (realtime + caches). Sin `by`: un
    // cambio de a quién se le cobra no es un aviso push para el profesional (CF4, mismo criterio que el cobro).
    if (res.row.patientId) revalidatePath(`/pacientes/${res.row.patientId}`);
    await afterBookingsCommitted(tenantId, [
      {
        bookingId: res.row.id,
        practitionerId: res.row.practitionerId,
        scheduledFor: res.row.scheduledFor,
        kind: "booking",
        roomId: res.row.roomId,
      },
    ]);
  }
  return { ok: true, data: { updatedAt: res.updatedAt.toISOString(), copagoCents: res.copagoCents, replayed: res.replayed } };
}

/**
 * Valor inicial del monto de «Cobrar al paciente» (F2-U lo pide al abrir el campo). El copago que regía cuando se pasó
 * a la OS (`fromCents` del último `booking.copago.insurer_defer`) o, sin rastro (p. ej. una OS con copago 0 por
 * convenio), la escalera sin el override. Solo lectura; mismo gate que la action.
 */
export async function getCopagoPayerSuggestion(id: string): Promise<ActionResult<CopagoPayerSuggestion>> {
  const actor = await getActor();
  if (typeof id !== "string" || id.length === 0) return { ok: false, error: "Turno no encontrado." };
  const tenantId = actor.tenantId;
  const res = await runWithRls(tenantId, async (tx) => {
    const row = await tx.booking.findFirst({
      where: { id, tenantId },
      select: { practitionerId: true, patientId: true, serviceId: true },
    });
    if (!row) return { kind: "notfound" as const };
    const caps = await actorCapsInTx(tx, actor);
    if (!canSetCopagoPayer(caps, actor.practitionerId, row.practitionerId)) {
      return { kind: "forbidden" as const, error: caps.has("billing.collectOwn") ? COLLECT_COPY.ownOnly : COLLECT_COPY.roleCannotCollect };
    }
    const last = await tx.auditEvent.findFirst({
      where: { tenantId, entity: "Booking", entityId: id, action: COPAGO_PAYER_AUDIT.insurer },
      orderBy: { createdAt: "desc" },
      select: { payload: true },
    });
    const p = last?.payload && typeof last.payload === "object" && !Array.isArray(last.payload) ? (last.payload as Record<string, unknown>) : null;
    const from = p?.fromCents;
    if (typeof from === "number" && Number.isInteger(from) && from > 0) return { kind: "ok" as const, suggestedCents: from };
    return { kind: "ok" as const, suggestedCents: (await ladderCentsInTx(tx, tenantId, row)).ladderCents };
  });
  if (res.kind === "notfound") return { ok: false, error: "Turno no encontrado." };
  if (res.kind === "forbidden") return { ok: false, error: res.error };
  return { ok: true, data: { suggestedCents: res.suggestedCents } };
}
