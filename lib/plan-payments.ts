"use server";

/**
 * [PP-PLANPAY-a] Actions del staff para el pago del plan (C-PP-M5; diseño `wip-20/pp-design-planpay.md` §8.2 y P6 del
 * §10.6). Las consume STAFF3 (W4): el botón «Link de pago del plan» (siempre visible con «Falta pagar» > 0) y «Aplicar
 * saldo a favor». El portal NO pasa por acá: PAY llama a `createPlanPaymentLinkInTx` con `via: "portal"`.
 *
 * Molde de `createPaymentLink` (lib/payment-links.ts): soporte → zod → rate limit → modo de MP → `runWithRls` (plan del
 * consultorio, permiso de cobro, núcleo bajo los locks de §6, audit) → DESPUÉS del commit la preferencia y el
 * vencimiento de lo anulado. `withTxConflictRetry`: P2034/40P01 → un reintento (C2).
 *
 * Permiso (P6 + C-AS2): `canCollectCopago` sobre el RESPONSABLE del plan (la plata entra a su cuenta o a la del
 * consultorio); `collectOwn` además exige acceso full al paciente, como un link sin turno. La delegación de la cuenta la
 * decide `linkAccountGate` (como cualquier link del staff). El modo de cobro del plan NO se mira (P6).
 */
import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getActor } from "@/lib/session";
import { runWithRls, type DbClient } from "@/lib/rls";
import { auditInTx } from "@/lib/audit";
import { MEMBER_ACCESS_SELECT, canCollectCopago, capabilitiesForMembership, type Capability } from "@/lib/capabilities";
import { patientAccessFor } from "@/lib/visibility";
import { rateLimit, rateLimitedMessage } from "@/lib/rate-limit";
import { mpConnectMode } from "@/lib/env";
import { logger } from "@/lib/logger";
import { afterBookingsCommitted } from "@/lib/booking-events-internal";
import { withTxConflictRetry } from "@/lib/plan-lock";
import { expirePreferencesBestEffort } from "@/lib/mp-connect/account-client";
import { PAYMENT_LINK_COPY } from "@/lib/online-payments-copy";
import { ONLINE_PAYMENTS_AUDIT } from "@/lib/online-payments-types";
import { PAYMENT_LINK_EXTRA_COPY as X, linkAccountGate } from "@/lib/payment-links-logic";
import { openPaymentLinkPreference, paymentLinkUrl } from "@/lib/payment-links-internal";
import { PLAN_PAY_COPY } from "@/lib/plan-payment-logic";
import {
  applyPlanCreditInTx,
  createPlanDepositLinkInTx,
  createPlanPaymentLinkInTx,
  type AppliedAllocation,
  type PlanDepositLinkBlocked,
  type PlanLinkBlocked,
} from "@/lib/plan-payments-internal";
import { PLAN_DEPOSIT_COPY } from "@/lib/plan-deposit-types";
import type { ActionResult } from "@/lib/validation";

const CREATE_RATE = { limit: 30, windowMs: 10 * 60_000 } as const;

const CreateSchema = z
  .object({
    programId: z.string().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/),
    /** UUID del drawer/hoja (replay = el mismo cobro). */
    idempotencyKey: z.string().uuid(),
    expiresInDays: z.union([z.literal(1), z.literal(3), z.literal(7), z.literal(15), z.literal(30)]).optional(),
    /**
     * CF6b (C-PSM5, PAY6 de §B.6): `deposit` = el link «Seña del plan» por `min(seña, falta pagar)`, concepto «Seña del
     * plan» (sin título ni servicio). Ausente = `plan` (el saldo), como antes de M38: el cliente viejo no cambia.
     */
    purpose: z.enum(["plan", "deposit"]).optional(),
  })
  .strict();
const ApplySchema = z.object({ programId: z.string().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/) }).strict();

const PLAN_NOT_FOUND = "Plan no encontrado.";

async function actorCapsInTx(tx: DbClient, actor: { userId: string; tenantId: string }): Promise<ReadonlySet<Capability>> {
  const m = await tx.membership.findUnique({
    where: { userId_tenantId: { userId: actor.userId, tenantId: actor.tenantId } },
    select: MEMBER_ACCESS_SELECT,
  });
  return capabilitiesForMembership(m);
}

type Actor = Awaited<ReturnType<typeof getActor>>;

/** Plan del consultorio + permiso de cobro sobre su responsable. null = puede; string = el rechazo. */
async function gatePlanInTx(tx: DbClient, actor: Actor, programId: string): Promise<{ ok: true; caps: ReadonlySet<Capability> } | { ok: false; error: string }> {
  const program = await tx.treatmentProgram.findFirst({
    where: { id: programId, tenantId: actor.tenantId },
    select: { patientId: true, practitionerId: true },
  });
  if (!program) return { ok: false, error: PLAN_NOT_FOUND };
  const caps = await actorCapsInTx(tx, actor);
  if (!canCollectCopago(caps, actor.practitionerId, program.practitionerId)) {
    return { ok: false, error: caps.has("billing.collectOwn") && !caps.has("billing.collect") ? X.forbiddenOwn : X.forbidden };
  }
  if (!caps.has("billing.collect") && (await patientAccessFor(actor, program.patientId, tx)) !== "full") {
    return { ok: false, error: X.forbiddenOwn };
  }
  return { ok: true, caps };
}

function blockedCopy(b: PlanLinkBlocked | PlanDepositLinkBlocked): string {
  switch (b.reason) {
    case "deposit":
      return PLAN_DEPOSIT_COPY.block[b.block];
    case "not-found":
      return PLAN_NOT_FOUND;
    case "account-gate":
      return b.error;
    case "not-payable":
      return PLAN_PAY_COPY.notPayable[b.detail];
    default:
      return PLAN_PAY_COPY.block[b.reason];
  }
}

/**
 * «Link de pago del plan» (staff). P6: siempre que el plan sea pagable, sin mirar el modo de cobro.
 *
 * CF6b (C-PSM5): con `purpose: "deposit"` es el link «Seña del plan» (`createPlanDepositLinkInTx`, PSM-PAY): el equipo lo
 * genera siempre (sin mirar la política ni `chargeViaMp` de la foto), solo con la seña PENDING y por `min(seña, falta
 * pagar)`. Mismo gate (cobro sobre el responsable), mismos locks (C-PSM12), misma idempotencia por hoja y mismo después
 * del commit que el del saldo.
 */
export async function createPlanPaymentLink(raw: {
  programId: string;
  idempotencyKey: string;
  expiresInDays?: 1 | 3 | 7 | 15 | 30;
  purpose?: "plan" | "deposit";
}): Promise<
  ActionResult<{
    chargeId: string;
    url: string;
    amountCents: number;
    expiresAt: string;
    accountKind: "PRACTITIONER" | "CLINIC";
    /** Un plan que debe más de $ 1.000.000 se cobra en más de un pago (`PLAN_PAY_COPY.capped`). */
    capped: boolean;
    /** Se devolvió el link vivo (mismo monto) o el de esta misma hoja. */
    reused: boolean;
  }>
> {
  const actor = await getActor();
  if (actor.support) return { ok: false, error: X.support };
  const parsed = CreateSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: X.invalid };
  const input = parsed.data;
  const rl = await rateLimit(`payment-link:create:user:${actor.userId}`, CREATE_RATE);
  if (!rl.ok) return { ok: false, error: rateLimitedMessage(rl.retryAfterMs) };
  if (mpConnectMode() === "off") return { ok: false, error: X.connectOff };
  const tenantId = actor.tenantId;
  const now = new Date();

  const run = () =>
    runWithRls(tenantId, async (tx) => {
      const g = await gatePlanInTx(tx, actor, input.programId);
      if (!g.ok) return { kind: "fail" as const, error: g.error };
      const linkInput = {
        tenantId,
        programId: input.programId,
        via: "staff" as const,
        createdByUserId: actor.userId,
        sheetUuid: input.idempotencyKey,
        now,
        expiresInDays: input.expiresInDays,
        gate: (account: { kind: "PRACTITIONER" | "CLINIC"; practitionerId: string | null; linksDelegated: boolean }) => {
          const ownerName = account.kind === "CLINIC" ? actor.tenantName : "el profesional responsable";
          const gate = linkAccountGate(account, { practitionerId: actor.practitionerId ?? null, isAccountOwner: g.caps.has("account.owner") }, ownerName);
          return gate.ok ? null : gate.error;
        },
      };
      const r = input.purpose === "deposit" ? await createPlanDepositLinkInTx(tx, linkInput) : await createPlanPaymentLinkInTx(tx, linkInput);
      if (r.kind === "blocked") return { kind: "fail" as const, error: blockedCopy(r) };
      if (!r.replay && !r.reused) {
        // Audit sin concepto ni token (molde `paymentLink.create`): plan, monto y cuenta.
        await auditInTx(tx, {
          tenantId,
          actorId: actor.userId,
          action: ONLINE_PAYMENTS_AUDIT.paymentLinkCreate,
          entity: "OnlineCharge",
          entityId: r.chargeId,
          payload: {
            // Sin concepto (C-PSM13): `deposit` dice que es la seña sin nombrar el plan ni el servicio.
            purpose: input.purpose ?? "plan",
            kind: "FREE",
            amountCents: r.amountCents,
            programId: input.programId,
            accountKind: r.accountKind,
            capped: r.capped,
            cancelled: r.cancelledChargeIds.length,
          },
        });
      }
      return { kind: "ok" as const, r };
    });

  let outcome: Awaited<ReturnType<typeof run>>;
  try {
    outcome = await withTxConflictRetry(run);
  } catch (e) {
    // Doble click con la misma key a la vez: el segundo INSERT choca con el único de la key → se devuelve el primero.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      outcome = await withTxConflictRetry(run);
    } else {
      throw e;
    }
  }
  if (outcome.kind === "fail") return { ok: false, error: outcome.error };
  const r = outcome.r;

  // Después del commit: vencer lo que se anuló (best effort) y abrir la preferencia del link (idempotente).
  if (r.cancelledChargeIds.length > 0) {
    await expirePreferencesBestEffort(tenantId, r.cancelledChargeIds).catch((err: unknown) =>
      logger.warn("plan_payment_link.expire_failed", { tenantId, err: err instanceof Error ? err.name : "unknown" })
    );
  }
  const pref = await openPaymentLinkPreference({ tenantId, chargeId: r.chargeId });
  if (!pref.ok) return { ok: false, error: PAYMENT_LINK_COPY.preferenceFailed };
  return {
    ok: true,
    data: {
      chargeId: r.chargeId,
      url: paymentLinkUrl(r.publicToken),
      amountCents: r.amountCents,
      expiresAt: r.expiresAt.toISOString(),
      accountKind: r.accountKind,
      capped: r.capped,
      reused: r.reused,
    },
  };
}

/**
 * «Aplicar saldo a favor» (staff): aplica el crédito del plan a sus turnos impagos (greedy por fecha, de cualquier
 * profesional: P5). La salida del bloqueo (b) de `toggleBilling` y de la carrera 4 del §6 (un turno reactivado fuera de
 * una asignación). Idempotente: sin crédito o sin turnos que cubrir no escribe nada.
 */
export async function applyPlanCredit(raw: { programId: string }): Promise<ActionResult<{ markedPaid: number; coveredBookings: number; creditAfterCents: number }>> {
  const actor = await getActor();
  if (actor.support) return { ok: false, error: X.support };
  const parsed = ApplySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: X.invalid };
  const tenantId = actor.tenantId;

  const outcome = await withTxConflictRetry(() =>
    runWithRls(tenantId, async (tx) => {
      const g = await gatePlanInTx(tx, actor, parsed.data.programId);
      if (!g.ok) return { kind: "fail" as const, error: g.error };
      const program = await tx.treatmentProgram.findFirst({
        where: { id: parsed.data.programId, tenantId },
        select: { id: true, patientId: true },
      });
      if (!program) return { kind: "fail" as const, error: PLAN_NOT_FOUND };
      const a: AppliedAllocation = await applyPlanCreditInTx(tx, {
        tenantId,
        programId: program.id,
        patientId: program.patientId,
        byUserId: actor.userId,
      });
      if (a.inserted > 0 || a.released > 0) {
        await auditInTx(tx, {
          tenantId,
          actorId: actor.userId,
          action: "plan.credit_apply",
          entity: "TreatmentProgram",
          entityId: program.id,
          payload: {
            inserted: a.inserted,
            released: a.released,
            markedPaid: a.markedPaid.length,
            creditAfterCents: a.creditAfterCents,
          },
        });
      }
      return { kind: "ok" as const, a, patientId: program.patientId };
    })
  );
  if (outcome.kind === "fail") return { ok: false, error: outcome.error };
  const { a } = outcome;
  if (a.refs.length > 0) await afterBookingsCommitted(tenantId, a.refs);
  if (a.cancelledLinkIds.length > 0) {
    await expirePreferencesBestEffort(tenantId, a.cancelledLinkIds).catch((err: unknown) =>
      logger.warn("plan_credit_apply.expire_failed", { tenantId, err: err instanceof Error ? err.name : "unknown" })
    );
  }
  revalidatePath(`/pacientes/${outcome.patientId}`);
  return { ok: true, data: { markedPaid: a.markedPaid.length, coveredBookings: a.coveredBookingIds.length, creditAfterCents: a.creditAfterCents } };
}
