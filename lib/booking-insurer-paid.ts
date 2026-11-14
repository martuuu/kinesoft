/**
 * BC3 · 4B de F2 (M33, ADR-048; `wip-20/bc-design-aus.md` C-4B, D-4B-1..9): lo de servidor de «Confirmar la obra
 * social con cuánto pagó» y las lecturas que comparte con 3A (`lib/booking-insurer-defer.ts`).
 *
 * Interno (`server-only`), sin `"use server"`: las actions públicas (`setBookingInsurerPaidAmount`,
 * `getInsurerPaidProposal`) son envoltorios finos en `lib/booking-insurer-defer.ts` (el módulo de actions de la OS:
 * `getActor()` + zod), así ningún helper de tx queda expuesto como endpoint (guard `server-surface-guard`). Como escribe
 * `Booking` fuera de un `*-internal`, emite él mismo después del commit (`confirmInsurerPaidAmount` →
 * `afterBookingsCommitted`, guard-realtime (c)).
 *
 * Contrato (AGENTS.md §4): `getActor()` → zod (en la action) → `runWithRls` → `Booking FOR UPDATE` (C-AUS6: el turno
 * primero, siempre) → `tenantId` a mano en cada WHERE (en prod la conexión tiene BYPASSRLS: es la única barrera) →
 * decisión pura con la fila bloqueada → `updateMany` con CAS por `updatedAt` → audit en la misma tx (sin PHI: ids y
 * centavos).
 */
import "server-only";
import { revalidatePath } from "next/cache";
import type { PaymentStatus } from "@prisma/client";
import { runWithRls, type DbClient } from "@/lib/rls";
import type { Actor } from "@/lib/session";
import { auditInTx } from "@/lib/audit";
import { actorCapsInTx } from "@/lib/bookings-core";
import { canConfirmInsurer } from "@/lib/capabilities";
import { COLLECT_COPY } from "@/lib/booking-collect";
import { afterBookingsCommitted } from "@/lib/booking-events-internal";
import { STALE_ERROR } from "@/lib/bookings-constants";
import { ARCHIVE_COPY } from "@/lib/archive-copy";
import { withReadOnlyResult } from "@/lib/read-only-result";
import { COPAGO_PAYER_COPY, type CopagoPayerCoverage, type CopagoPayerFacts, type CopagoPayerMoney } from "@/lib/booking-insurer-defer-logic";
import {
  INSURER_PAID_AUDIT,
  INSURER_PAID_COPY,
  insurerDifferenceBlock,
  insurerDifferenceCents,
  insurerPendingDifferenceTrim,
  insurerExpectedCents,
  insurerPaidWrite,
  type InsurerDifferenceBlock,
  type InsurerPaidErrorCode,
  type InsurerPaidFacts,
  type InsurerPaidInput,
  type InsurerPaidProposal,
  type InsurerPaidResult,
} from "@/lib/booking-insurer-paid-logic";

/**
 * La cobertura vigente (id mayor, como `resolvePatientBillingInTx` y la rama OS de Caja) con lo que deciden 3A y 4B.
 * `tenantId` a mano en el paciente; la fila del catálogo se valida contra el consultorio al usarla (una `Coverage` no
 * tiene `tenantId` propio y la FK a `Insurer` saltea RLS).
 */
export async function insurerCoverageInTx(tx: DbClient, tenantId: string, patientId: string | null) {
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
export type InsurerCoverageRow = Awaited<ReturnType<typeof insurerCoverageInTx>>;

/** La fila del catálogo SOLO si es del consultorio (una de otro, dato corrupto, cuenta como texto libre). */
export function ownInsurerRef(c: InsurerCoverageRow, tenantId: string) {
  return c?.insurerRef && c.insurerRef.tenantId === tenantId ? c.insurerRef : null;
}

/** La cobertura reducida a lo que decide 3A (P2). */
export function coverageKindOf(c: InsurerCoverageRow, tenantId: string): CopagoPayerCoverage {
  if (!c) return { kind: "none" };
  const ref = ownInsurerRef(c, tenantId);
  if (!ref) return { kind: "freeText" };
  if (ref.isParticular) return { kind: "particular" };
  return { kind: "insurer", feeCents: ref.fixedFeeCents };
}

/**
 * El arancel vigente resuelto EXACTAMENTE como la rama OS de Caja (`lib/caja-internal.ts`, `collectedLedgerInTx`): fila
 * del catálogo del consultorio que no es «Particular» → `fixedFeeCents`; texto libre, Particular o sin cobertura → 0.
 */
export function resolvedInsurerFeeCents(c: InsurerCoverageRow, tenantId: string): number {
  const ref = ownInsurerRef(c, tenantId);
  return ref && !ref.isParticular ? ref.fixedFeeCents : 0;
}

/**
 * Plata online o legada del turno, en UNA sentencia y DESPUÉS del `FOR UPDATE` (snapshot nuevo: ve lo que un webhook
 * que esperaba el mismo lock commiteó; molde de `toggleBilling`, `lib/bookings.ts`).
 * - `OnlineCharge` ACTIVE (link o turnero vivo), AUTHORIZED o PAID, propio o imputado a este turno (M26).
 * - asignaciones vivas de un pago del plan (M28).
 * - `Payment` legado con plata.
 */
export async function bookingMoneyInTx(tx: DbClient, tenantId: string, id: string): Promise<CopagoPayerMoney> {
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

const ROW_SELECT = {
  id: true,
  patientId: true,
  practitionerId: true,
  scheduledFor: true,
  roomId: true,
  updatedAt: true,
  status: true,
  paymentStatus: true,
  copagoCents: true,
  onlineDepositCents: true,
  insurerPaidAt: true,
  insurerPaidCents: true,
  copagoInsurerCents: true,
  programId: true,
  sessionId: true,
  pricedByPlan: true,
  // BC4 ZA-2: un turno archivado no recibe plata (C-ARC4 (d)).
  archivedAt: true,
} as const;

type Row = {
  id: string;
  patientId: string | null;
  practitionerId: string;
  scheduledFor: Date;
  roomId: string | null;
  updatedAt: Date;
  status: string;
  paymentStatus: PaymentStatus;
  copagoCents: number | null;
  onlineDepositCents: number;
  insurerPaidAt: Date | null;
  insurerPaidCents: number | null;
  copagoInsurerCents: number | null;
  programId: string | null;
  sessionId: string | null;
  pricedByPlan: boolean;
  archivedAt: Date | null;
};

/**
 * Los hechos de 4B con la fila (y, si hace falta, la plata) ya leídos. El copago efectivo es el override del turno: 3A
 * escribe 0 explícito al pasar a la OS, así un turno «a cargo de la OS» siempre lo tiene. Con el override en null (sigue
 * la escalera) no se adivina: cuenta como «no está en $0» y la diferencia no se ofrece (falla cerrado: `notDeferred`).
 */
function factsOf(row: Row, feeCents: number, money: CopagoPayerMoney | undefined): InsurerPaidFacts {
  const payer: CopagoPayerFacts = {
    status: row.status,
    paymentStatus: row.paymentStatus,
    effectiveCopagoCents: row.copagoCents ?? -1,
    onlineDepositCents: row.onlineDepositCents,
    plan: row.programId != null || row.sessionId != null || row.pricedByPlan,
    insurerPaid: row.insurerPaidAt != null,
    // La cobertura ya decidió al pasar a la OS (P2); para el reverso de 3A no cuenta.
    coverage: { kind: "insurer", feeCents: feeCents },
    money,
  };
  return { feeCents, copagoInsurerCents: row.copagoInsurerCents, payer };
}

/** El copy de un bloqueo de la diferencia: los de 3A con su texto, los propios de 4B con el suyo. */
export function insurerDifferenceBlockCopy(b: InsurerDifferenceBlock): string {
  return b in INSURER_PAID_COPY.blocks
    ? INSURER_PAID_COPY.blocks[b as keyof typeof INSURER_PAID_COPY.blocks]
    : COPAGO_PAYER_COPY.blocks[b as keyof typeof COPAGO_PAYER_COPY.blocks];
}

export type ConfirmInsurerPaidOutcome =
  | { kind: "notfound" }
  | { kind: "stale" }
  | { kind: "forbidden"; error: string }
  | { kind: "blocked"; code: InsurerPaidErrorCode; error: string }
  | {
      kind: "ok";
      replayed: boolean;
      updatedAt: Date;
      insurerPaidAt: Date;
      insurerPaidCents: number;
      copagoCents: number | null;
      differenceCents: number;
      row: Pick<Row, "id" | "patientId" | "practitionerId" | "scheduledFor" | "roomId">;
    };

/**
 * Confirmar la OS con monto (C-4B), dentro de la tx de `runWithRls` del llamador. Orden:
 * 1. `Booking FOR UPDATE` con `tenantId` (C-AUS6; un id de otro consultorio no bloquea nada → notfound).
 * 2. La fila con el lock tomado.
 * 3. Replay por `idempotencyKey` (en el payload del audit, molde de 3A): antes del stale, el reintento llega con la
 *    versión vieja y tiene que leerse como éxito.
 * 4. Stale → gate `billing.manage` (D-4B-5) → ya confirmada → invitado.
 * 5. El arancel vigente (1 sentencia) y, solo si se pide la diferencia, la plata del turno (1 sentencia).
 * 6. `updateMany` con CAS (+ `insurerPaidAt` null y, con diferencia, las precondiciones del reverso de 3A) → audit.
 * `paidAt` = `new Date()` del server, como `copagoPaidAt` y el toggle viejo de la OS (`lib/bookings.ts`).
 */
export async function confirmInsurerPaidInTx(
  tx: DbClient,
  actor: Actor,
  args: { id: string; input: InsurerPaidInput; expectedUpdatedAt: Date; idempotencyKey: string }
): Promise<ConfirmInsurerPaidOutcome> {
  const { id, input, idempotencyKey } = args;
  const tenantId = actor.tenantId;
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Booking" WHERE "id" = ${id} AND "tenantId" = ${tenantId} FOR UPDATE`;
  if (locked.length !== 1) return { kind: "notfound" };
  const row = (await tx.booking.findFirst({ where: { id, tenantId }, select: ROW_SELECT })) as Row | null;
  if (!row) return { kind: "notfound" };

  const prior = await tx.auditEvent.findFirst({
    where: { tenantId, entity: "Booking", entityId: id, action: INSURER_PAID_AUDIT, payload: { path: ["idempotencyKey"], equals: idempotencyKey } },
    select: { payload: true },
  });
  if (prior && row.insurerPaidAt) {
    const p = (prior.payload ?? {}) as Record<string, unknown>;
    return {
      kind: "ok",
      replayed: true,
      updatedAt: row.updatedAt,
      insurerPaidAt: row.insurerPaidAt,
      insurerPaidCents: row.insurerPaidCents ?? input.paidCents,
      copagoCents: row.copagoCents,
      differenceCents: typeof p.collectedDifferenceCents === "number" ? p.collectedDifferenceCents : 0,
      row,
    };
  }
  if (+row.updatedAt !== +args.expectedUpdatedAt) return { kind: "stale" };
  // BC4 ZA-2 ([ARC-ZA2]): confirmar el pago de la OS sobre un turno ARCHIVADO dejaba plata en un turno que no se ve en la
  // agenda, en Reportes ni en Facturación (C-ARC4 (d): toda escritura sobre un archivado se rechaza; `toggleBilling` ya
  // lo hacía). Después del stale: una versión vieja sigue siendo «cambió en otra sesión».
  if (row.archivedAt) return { kind: "blocked", code: "archived", error: ARCHIVE_COPY.bookingArchived };

  const caps = await actorCapsInTx(tx, actor);
  if (!canConfirmInsurer(caps)) return { kind: "forbidden", error: COLLECT_COPY.insurerOnly };
  if (row.insurerPaidAt) return { kind: "blocked", code: "alreadyConfirmed", error: INSURER_PAID_COPY.blocks.alreadyConfirmed };
  if (!row.patientId) return { kind: "blocked", code: "noPatient", error: INSURER_PAID_COPY.blocks.noPatient };

  const coverage = await insurerCoverageInTx(tx, tenantId, row.patientId);
  const feeCents = resolvedInsurerFeeCents(coverage, tenantId);
  const collect = input.collectDifferenceCents;
  const money = collect != null ? await bookingMoneyInTx(tx, tenantId, id) : undefined;
  const facts = factsOf(row, feeCents, money);
  const expectedCents = insurerExpectedCents(facts);
  const differenceCents = insurerDifferenceCents(expectedCents, input.paidCents);
  if (collect != null) {
    const block = insurerDifferenceBlock(facts, differenceCents);
    if (block) return { kind: "blocked", code: block, error: insurerDifferenceBlockCopy(block) };
    if (collect !== differenceCents) {
      return { kind: "blocked", code: "differenceChanged", error: INSURER_PAID_COPY.blocks.differenceChanged };
    }
  }

  const write = insurerPaidWrite(input, new Date());
  const unpaid: PaymentStatus[] = ["UNPAID", "FAILED"];
  // ZA-2 (P4): sin tilde, un turno con la marca de 4B que ya le debe una diferencia al paciente (una confirmación
  // anterior desconfirmada, o D-4B-9) la RECORTA contra lo que pagó la OS ahora: «OS + lo que debe el paciente» nunca
  // supera lo esperado. Solo achica (nunca agrega deuda sin el tilde); +0 sentencias (fila y arancel ya leídos).
  const trim = collect == null ? insurerPendingDifferenceTrim(facts, input.paidCents) : null;
  const upd = await tx.booking.updateMany({
    where: {
      id,
      tenantId,
      updatedAt: row.updatedAt,
      insurerPaidAt: null,
      // BC4 ZA-2: defensa (con el lock y el chequeo de arriba no debería pasar).
      archivedAt: null,
      // Defensa del reverso (con el lock no deberían fallar): mismas precondiciones que el `updateMany` de 3A.
      ...(collect != null
        ? {
            copagoCents: 0,
            copagoInsurerAt: { not: null },
            paymentStatus: { in: unpaid },
            programId: null,
            sessionId: null,
            pricedByPlan: false,
            status: { notIn: ["CANCELLED", "NO_SHOW"] },
          }
        : {}),
      ...(trim != null ? { copagoCents: row.copagoCents, paymentStatus: { in: unpaid } } : {}),
    },
    data: trim != null ? { ...write, copagoCents: trim } : write,
  });
  if (upd.count === 0) return { kind: "stale" };
  await auditInTx(tx, {
    tenantId,
    actorId: actor.userId ?? undefined,
    action: INSURER_PAID_AUDIT,
    entity: "Booking",
    entityId: id,
    payload: {
      idempotencyKey,
      paidCents: input.paidCents,
      feeCents,
      copagoInsurerCents: row.copagoInsurerCents,
      expectedCents,
      differenceCents,
      collectedDifferenceCents: collect ?? 0,
      ...(collect != null ? { copagoFromCents: row.copagoCents, copagoToCents: collect } : {}),
      ...(trim != null ? { copagoFromCents: row.copagoCents, copagoToCents: trim } : {}),
    },
  });
  const after = await tx.booking.findFirst({ where: { id, tenantId }, select: { updatedAt: true } });
  return {
    kind: "ok",
    replayed: false,
    updatedAt: after!.updatedAt,
    insurerPaidAt: write.insurerPaidAt,
    insurerPaidCents: write.insurerPaidCents,
    copagoCents: collect ?? trim ?? row.copagoCents,
    differenceCents: collect ?? 0,
    row,
  };
}

/**
 * El flujo entero de «Confirmar con monto» con la entrada ya validada (la action `setBookingInsurerPaidAmount` de
 * `lib/booking-insurer-defer.ts` hace `getActor()` + zod y delega acá): la tx (`withReadOnlyResult` + `runWithRls`) y,
 * después del commit, Facturación del paciente y la agenda/sala (la diferencia vuelve a «Por cobrar»). Sin `by`: no es
 * un aviso push para el profesional (mismo criterio que el cobro y el toggle de la OS).
 */
export async function confirmInsurerPaidAmount(
  actor: Actor,
  args: { id: string; input: InsurerPaidInput; expectedUpdatedAt: Date; idempotencyKey: string }
): Promise<InsurerPaidResult> {
  const fail = (code: InsurerPaidErrorCode, error: string) => ({ ok: false as const, error, code });
  const res = await withReadOnlyResult(() => runWithRls(actor.tenantId, (tx) => confirmInsurerPaidInTx(tx, actor, args)));
  if ("ok" in res) return fail("readOnly", res.error);
  if (res.kind === "notfound") return fail("notFound", "Turno no encontrado.");
  if (res.kind === "stale") return fail("stale", STALE_ERROR);
  if (res.kind === "forbidden") return fail("forbidden", res.error);
  if (res.kind === "blocked") return fail(res.code, res.error);
  if (!res.replayed) {
    if (res.row.patientId) revalidatePath(`/pacientes/${res.row.patientId}`);
    await afterBookingsCommitted(actor.tenantId, [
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
      insurerPaidAt: res.insurerPaidAt.toISOString(),
      insurerPaidCents: res.insurerPaidCents,
      copagoCents: res.copagoCents,
      differenceCents: res.differenceCents,
      replayed: res.replayed,
    },
  };
}

export type InsurerPaidProposalOutcome =
  | { kind: "notfound" }
  | { kind: "forbidden"; error: string }
  | { kind: "ok"; proposal: InsurerPaidProposal };

/**
 * La propuesta para abrir el modal (solo lectura, sin lock): arancel vigente, la marca de 4B, el sugerido (P4) y los
 * hechos con los que el modal calcula la diferencia por cada monto tipeado (`insurerDifferenceOffer`). La plata del
 * turno se lee solo si está marcado (si no, la diferencia no se ofrece igual). El server la vuelve a decidir al
 * confirmar con el turno bloqueado.
 */
export async function insurerPaidProposalInTx(tx: DbClient, actor: Actor, id: string): Promise<InsurerPaidProposalOutcome> {
  const tenantId = actor.tenantId;
  const row = (await tx.booking.findFirst({ where: { id, tenantId }, select: ROW_SELECT })) as Row | null;
  if (!row) return { kind: "notfound" };
  const caps = await actorCapsInTx(tx, actor);
  if (!canConfirmInsurer(caps)) return { kind: "forbidden", error: COLLECT_COPY.insurerOnly };
  const coverage = await insurerCoverageInTx(tx, tenantId, row.patientId);
  const feeCents = resolvedInsurerFeeCents(coverage, tenantId);
  const money = row.copagoInsurerCents != null ? await bookingMoneyInTx(tx, tenantId, id) : undefined;
  const facts = factsOf(row, feeCents, money);
  return {
    kind: "ok",
    proposal: { ...facts, expectedCents: insurerExpectedCents(facts), alreadyConfirmed: row.insurerPaidAt != null },
  };
}
