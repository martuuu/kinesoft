"use server";

/**
 * F2 (12-nov) «Lo paga la obra social» y su reverso «Cobrar al paciente $X» (`wip-20/f2-obra-social-investigacion.md`
 * §3A/§5; decisiones P1-P3 en `COPAGO_PAYER_POLICY`, `lib/booking-insurer-defer-logic.ts`). Sin migración y SIN tocar
 * `lib/copago.ts` ni `lib/bookings.ts` (serial): escritor del copago fuera de bookings, como el del webhook de MP
 * (`lib/booking-copago-internal.ts`).
 *
 * BC3 · 4B (M33, C-4B): pasar a la OS escribe además la marca «A cargo de la OS» (`copagoInsurerAt/ById/Cents`) en el
 * mismo UPDATE, y este módulo expone «Confirmar la OS con cuánto pagó» (`setBookingInsurerPaidAmount`,
 * `getInsurerPaidProposal`), cuyo cuerpo vive en `lib/booking-insurer-paid.ts` (server-only).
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
  copagoInsurerMarkWrite,
  copagoPayerBlock,
  copagoPayerWrite,
  type CopagoPayerBlock,
} from "@/lib/booking-insurer-defer-logic";
import {
  bookingMoneyInTx,
  confirmInsurerPaidAmount,
  coverageKindOf,
  insurerCoverageInTx,
  insurerPaidProposalInTx,
  ownInsurerRef,
  resolvedInsurerFeeCents,
} from "@/lib/booking-insurer-paid";
import {
  INSURER_PAID_COPY,
  INSURER_PAID_POLICY,
  InsurerPaidInputSchema,
  insurerDifferenceCents,
  insurerExpectedCents,
  type InsurerPaidErrorCode,
  type InsurerPaidInput,
  type InsurerPaidProposal,
  type InsurerPaidResult,
} from "@/lib/booking-insurer-paid-logic";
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
  copagoInsurerCents: true,
} as const;

type Row = Prisma.BookingGetPayload<{ select: typeof ROW_SELECT }>;

/**
 * La escalera de `lib/copago.ts` SIN el override del turno (`bookingOverride: null`): lo que el turno cobraría si no
 * tuviera copago propio. Mismas lecturas que el congelado de `toggleBilling` (Q8 / CF3 PR-C1): cobertura, «Particular»
 * y precio del servicio con el del profesional del turno en UNA sentencia (LEFT JOIN). Es un llamado, no un cambio.
 */
async function ladderCentsInTx(tx: DbClient, tenantId: string, row: Pick<Row, "patientId" | "practitionerId" | "serviceId">) {
  const [coverage, particularCopago, [service]] = await Promise.all([
    insurerCoverageInTx(tx, tenantId, row.patientId),
    getParticularCopagoCents(tenantId, tx),
    tx.$queryRaw<{ priceCents: number; practitionerPriceCents: number | null }[]>`
      SELECT s."priceCents", ps."priceCents" AS "practitionerPriceCents"
      FROM "Service" s
      LEFT JOIN "PractitionerService" ps
        ON ps."serviceId" = s."id" AND ps."practitionerId" = ${row.practitionerId} AND ps."tenantId" = ${tenantId}
      WHERE s."id" = ${row.serviceId} AND s."tenantId" = ${tenantId}`,
  ]);
  const ref = ownInsurerRef(coverage, tenantId);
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
  return { ladderCents, coverage: coverageKindOf(coverage, tenantId) };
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
        return { kind: "ok" as const, updatedAt: row.updatedAt, copagoCents, copagoInsurerCents: row.copagoInsurerCents, replayed: true, row };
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
      const [money, ladder] = await Promise.all([bookingMoneyInTx(tx, tenantId, id), ladderCentsInTx(tx, tenantId, row)]);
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
      //    4B (M33, C-4B): en el MISMO UPDATE va la marca «A cargo de la OS» (cuándo, quién y el copago que regía) o,
      //    al volver al paciente ANTES del pago de la OS, su limpieza; después del pago se conserva (D-4B-9).
      const fromCents = row.copagoCents ?? ladder.ladderCents;
      const write = copagoPayerWrite(data);
      const mark = copagoInsurerMarkWrite(data.to, {
        at: new Date(),
        byUserId: actor.userId ?? null,
        fromCents,
        insurerPaid: row.insurerPaidAt != null,
      });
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
          // La OS no se paga en el medio (con el lock no debería pasar): la marca se decidió con este valor.
          insurerPaidAt: row.insurerPaidAt == null ? null : { not: null },
        },
        data: { ...write, ...mark },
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
          fromCents,
          resolvedCents: ladder.ladderCents,
          toCents: write.copagoCents,
        },
      });
      const after = await tx.booking.findFirst({ where: { id, tenantId }, select: { updatedAt: true, copagoInsurerCents: true } });
      return {
        kind: "ok" as const,
        updatedAt: after!.updatedAt,
        copagoCents: write.copagoCents,
        copagoInsurerCents: after!.copagoInsurerCents,
        replayed: false,
        row,
      };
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
  return {
    ok: true,
    data: {
      updatedAt: res.updatedAt.toISOString(),
      copagoCents: res.copagoCents,
      copagoInsurerCents: res.copagoInsurerCents,
      replayed: res.replayed,
    },
  };
}

/**
 * Valor inicial del monto de «Cobrar al paciente» (F2-U lo pide al abrir el campo). Con la marca de 4B: la diferencia
 * si la OS se confirmó con monto y pagó menos, o el copago que tomó la OS (`copagoInsurerCents`). Sin marca (turnos
 * pasados antes de M33 que el backfill no marcó): el copago que regía cuando se pasó a la OS (`fromCents` del último
 * `booking.copago.insurer_defer`) o, sin rastro (p. ej. una OS con copago 0 por convenio), la escalera sin el override.
 * Solo lectura; mismo gate que la action.
 */
export async function getCopagoPayerSuggestion(id: string): Promise<ActionResult<CopagoPayerSuggestion>> {
  const actor = await getActor();
  if (typeof id !== "string" || id.length === 0) return { ok: false, error: "Turno no encontrado." };
  const tenantId = actor.tenantId;
  const res = await runWithRls(tenantId, async (tx) => {
    const row = await tx.booking.findFirst({
      where: { id, tenantId },
      select: { practitionerId: true, patientId: true, serviceId: true, copagoInsurerCents: true, insurerPaidCents: true },
    });
    if (!row) return { kind: "notfound" as const };
    const caps = await actorCapsInTx(tx, actor);
    if (!canSetCopagoPayer(caps, actor.practitionerId, row.practitionerId)) {
      return { kind: "forbidden" as const, error: caps.has("billing.collectOwn") ? COLLECT_COPY.ownOnly : COLLECT_COPY.roleCannotCollect };
    }
    // 4B (M33): con la marca, la sugerencia sale de la fila. Si la OS ya se confirmó con monto y pagó menos, la
    // diferencia (P4: arancel vigente + copago que tomó la OS − lo pagado); si no, el copago que tomó la OS.
    if (row.copagoInsurerCents != null) {
      if (row.insurerPaidCents != null) {
        const fee = resolvedInsurerFeeCents(await insurerCoverageInTx(tx, tenantId, row.patientId), tenantId);
        const d = insurerDifferenceCents(insurerExpectedCents({ feeCents: fee, copagoInsurerCents: row.copagoInsurerCents }), row.insurerPaidCents);
        if (d >= INSURER_PAID_POLICY.minDifferenceCents) return { kind: "ok" as const, suggestedCents: d };
      }
      if (row.copagoInsurerCents > 0) return { kind: "ok" as const, suggestedCents: row.copagoInsurerCents };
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

/**
 * BC3 · 4B (C-4B, D-4B-3/4/5): confirmar el pago de la obra social CON cuánto pagó. Escribe `insurerPaidAt` +
 * `insurerPaidCents` y, si el modal mandó la diferencia tildada («Cobrar la diferencia al paciente ($D)», P3 b),
 * `copagoCents = D` en el MISMO UPDATE. Gate `billing.manage` (D-4B-5, el mismo que el toggle viejo). La diferencia se
 * recalcula con el turno bloqueado: si no es la que vio el modal → `differenceChanged`, sin escribir.
 *
 * - `expectedUpdatedAt`: la versión que ve Facturación (ISO). Distinta → `stale`.
 * - `idempotencyKey`: UUID por apertura del modal; el reintento devuelve lo escrito con `replayed: true`.
 * Desconfirmar sigue por `setBookingInsurerPaid(id, false)` (`lib/bookings.ts`), que limpia también el monto (D-4B-6).
 */
export async function setBookingInsurerPaidAmount(
  id: string,
  input: InsurerPaidInput,
  expectedUpdatedAt: string,
  idempotencyKey: string
): Promise<InsurerPaidResult> {
  const actor = await getActor();
  const failPaid = (code: InsurerPaidErrorCode, error: string) => ({ ok: false as const, error, code });
  const parsed = InsurerPaidInputSchema.safeParse(input);
  if (!parsed.success) return failPaid("invalid", INSURER_PAID_COPY.amountInvalid);
  const key = CopagoPayerKeySchema.safeParse(idempotencyKey);
  const expected = typeof expectedUpdatedAt === "string" ? new Date(expectedUpdatedAt) : null;
  if (!key.success || typeof id !== "string" || id.length === 0 || !expected || Number.isNaN(+expected)) {
    return failPaid("invalid", INSURER_PAID_COPY.keyInvalid);
  }
  return confirmInsurerPaidAmount(actor, { id, input: parsed.data, expectedUpdatedAt: expected, idempotencyKey: key.data });
}

/**
 * Lo que el modal de «Confirmar con monto» necesita al abrirse (solo lectura; gate `billing.manage`): arancel vigente,
 * la marca de 4B, el sugerido (P4) y los hechos para calcular la diferencia por monto (`insurerDifferenceOffer`).
 */
export async function getInsurerPaidProposal(id: string): Promise<ActionResult<InsurerPaidProposal>> {
  const actor = await getActor();
  if (typeof id !== "string" || id.length === 0) return { ok: false, error: "Turno no encontrado." };
  const res = await runWithRls(actor.tenantId, (tx) => insurerPaidProposalInTx(tx, actor, id));
  if (res.kind === "notfound") return { ok: false, error: "Turno no encontrado." };
  if (res.kind === "forbidden") return { ok: false, error: res.error };
  return { ok: true, data: res.proposal };
}
