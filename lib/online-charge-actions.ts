"use server";

/**
 * [CF5-ACT] Imputar y reintegrar cobros online (CF5 · MON-W3; diseño `wip-20/cf5-design-mon.md` §3.2 «Actions», §4 y
 * §6; decisiones de Martin del 10-nov: imputación exacta y parcial, siempre al mismo profesional (D-CF5-2..6);
 * reintegro por el dueño de la cuenta (D-CF5-7), siempre TOTAL).
 *
 * Las firmas son las del stub de K (contrato congelado con UIM). Orden literal de §3.2:
 *   getActor → zod → withReadOnlyResult → caps (`canCollectCopago` con el profesional DEL COBRO) →
 *   [reintegro: `refundPermission`; cuenta del consultorio → `requireStepUp(actor)` ANTES de la tx] → `runWithRls` →
 *   post-commit: `expirePreferencesBestEffort`, `afterBookingsCommitted(refs, { by })`, `revalidatePath` del paciente y
 *   de /cobros.
 *
 * Soporte nunca imputa ni reintegra (D-CF5-6/7): mueve plata ajena. Se corta antes de leer nada.
 *
 * Por qué el permiso se mira con el profesional del cobro y no con el del turno: un pago sin turno vivo (link FREE,
 * turno cancelado) no tiene otro profesional al que mirar, y el destino de una imputación es SIEMPRE del mismo
 * profesional (D-CF5-3; lo vuelve a exigir `targetBlocker` bajo lock y el guard de M26). `practitionerId` del cobro es
 * inmutable (guard de M18): leerlo sin lock antes de los internos no abre carrera.
 *
 * Los internos (`imputeChargeInTx`, `beginChargeRefundInTx`) toman los locks en el orden de §4 (Booking efectivo →
 * OnlineCharge) y re-chequean todo bajo lock; acá solo va la autorización, el mapeo a copy y lo de después del commit.
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getActor, writableError } from "@/lib/session";
import { runWithRls } from "@/lib/rls";
import { capabilitiesForActor } from "@/lib/authz";
import { canCollectCopago } from "@/lib/capabilities";
import { withReadOnlyResult } from "@/lib/read-only-result";
import { requireStepUp } from "@/lib/two-factor-step-up";
import { afterBookingsCommitted } from "@/lib/booking-events-internal";
import { displayMemberName } from "@/lib/display-name";
import { expirePreferencesBestEffort, type MpRefundError } from "@/lib/mp-connect/account-client";
import { ImputationGuardError, imputationTargetsInTx, imputeChargeInTx } from "@/lib/online-charge-imputation-internal";
import { ChargeRefundRelockError, beginChargeRefundInTx, refundChargeAfterCommit } from "@/lib/online-charge-refund-internal";
import { imputationBlockerCopy, refundBlocker, refundBlockerCopy, refundPermission } from "@/lib/online-charge-imputation-logic";
import type { ChargeStatus } from "@/lib/online-charge-logic";
import { chargeFlagsOf } from "@/lib/online-charges-view";
import { IMPUTE_COPY, REFUND_COPY } from "@/lib/online-payments-copy";
import type { MpAccountStatus } from "@/lib/online-payments-types";
import type {
  ImputationTargetsView,
  ImputeActionResult,
  ImputeOnlineChargeInput,
  RefundOnlineChargeInput,
  RefundOnlineChargeResult,
} from "@/lib/online-charge-actions-types";
import type { ActionResult } from "@/lib/validation";
import type { DbClient } from "@/lib/rls";

/**
 * Copy propio de las actions (no está en §3.1). `notFound` no distingue «no existe» de «es de otro consultorio»: no
 * confirma ids ajenos. `relock`: el cobro se imputó dos veces seguidas mientras se pedía el reintegro (ver abajo).
 */
const COPY = {
  invalid: "Pedido inválido.",
  notFound: "No encontramos ese pago.",
  notFoundTarget: "No encontramos ese pago o ese turno.",
  support: "Desde una sesión de soporte no se imputan ni se reintegran pagos.",
  forbidden: "No tenés permiso para cobrar los turnos de ese profesional.",
  relock: "El pago cambió mientras lo reintegrábamos. Probá de nuevo.",
} as const;

/**
 * El «por qué» de `REFUND_COPY.failed(why)` por código de `mpRefundPayment` (contrato de MPX). `reauth` (401/403: la
 * app no tiene el scope `write` o se revocó) y `no_credential` tienen su texto propio en REFUND_COPY. `network` incluye
 * 5xx/429/timeout: reintentar usa la MISMA clave (`kinesoft-refund-<id>`), así que MP no devuelve dos veces.
 */
const REFUND_WHY: Record<Exclude<MpRefundError["error"], "reauth" | "no_credential">, string> = {
  network: "no respondió a tiempo",
  not_found: "no encontró el pago",
  insufficient_funds: "no hay saldo suficiente en la cuenta",
  rejected: "lo rechazó",
  bad_response: "respondió algo inesperado",
  already_refunded: "ya estaba reintegrado",
};

const Id = z.string().trim().min(1).max(100);
const ChargeSchema = z.object({ chargeId: Id }).strict();
const ImputeSchema = z
  .object({ chargeId: Id, targetBookingId: Id, expectedTargetUpdatedAt: z.string().datetime({ offset: true }) })
  .strict();

type Fail = { ok: false; error: string };
const fail = (error: string): Fail => ({ ok: false, error });

/** Cuenta caída (hallazgo RD-1: el permiso de la vista no mira `MpAccount.status`; se resuelve acá, sin sentencia extra). */
function accountStatusCopy(status: MpAccountStatus): string | null {
  if (status === "DISCONNECTED") return REFUND_COPY.disconnected;
  if (status === "REAUTH_REQUIRED") return REFUND_COPY.reauth;
  return null;
}

function refundFailedCopy(code: MpRefundError["error"]): string {
  if (code === "reauth") return REFUND_COPY.reauth;
  if (code === "no_credential") return REFUND_COPY.disconnected;
  return REFUND_COPY.failed(REFUND_WHY[code]);
}

/**
 * La cuenta cambió de estado entre la lectura previa y el lock del cobro (la desconectaron justo). Se tira DENTRO de
 * `runWithRls` para que el rollback deshaga la marca `refund = requested` y el audit de `beginChargeRefundInTx`.
 */
class RefundAccountNotLiveError extends Error {
  readonly copy: string;
  constructor(copy: string) {
    super("refund_account_not_live");
    this.name = "RefundAccountNotLiveError";
    this.copy = copy;
  }
}

/** Profesional y paciente del cobro (1 sentencia, sin lock: los dos son inmutables por el guard de M18). */
async function chargeOwnerInTx(tx: DbClient, tenantId: string, chargeId: string) {
  return tx.onlineCharge.findFirst({ where: { id: chargeId, tenantId }, select: { practitionerId: true, patientId: true } });
}

// ── Lista de destinos ───────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Turnos impagos del mismo paciente y profesional a los que se puede imputar el pago (drawer «Imputar», D-CF5-3).
 * Lectura: sin modo lectura que valga (mirar no escribe). Mismo permiso que imputar: quien no puede imputar no ve la
 * lista de turnos del paciente por esta puerta.
 */
export async function listImputationTargets(raw: { chargeId: string }): Promise<ActionResult<ImputationTargetsView>> {
  const actor = await getActor();
  const parsed = ChargeSchema.safeParse(raw);
  if (!parsed.success) return fail(COPY.invalid);
  if (actor.support) return fail(COPY.support);
  const { chargeId } = parsed.data;
  const tenantId = actor.tenantId;
  const caps = await capabilitiesForActor(actor);

  return runWithRls(tenantId, async (tx): Promise<ActionResult<ImputationTargetsView>> => {
    const owner = await chargeOwnerInTx(tx, tenantId, chargeId);
    if (!owner) return fail(COPY.notFound);
    if (!canCollectCopago(caps, actor.practitionerId, owner.practitionerId)) return fail(COPY.forbidden);
    const res = await imputationTargetsInTx(tx, { tenantId, chargeId, now: new Date() });
    if (!res.ok) return fail(res.reason === "not-found" ? COPY.notFound : imputationBlockerCopy(res.reason));
    return { ok: true, data: res.view };
  });
}

// ── Imputar ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Imputa un pago PAID a un turno impago del mismo paciente y profesional (D-CF5-2..5). Write-once: no se deshace (un
 * error se arregla reintegrando). `blocked` no deja nada escrito (contrato de IMP), así que la tx se commitea igual y
 * se devuelve el copy; `ImputationGuardError` (el guard de M26 rechazó el UPDATE: la tx quedó abortada) se atrapa AFUERA
 * de `runWithRls`, después del rollback.
 */
export async function imputeOnlineCharge(raw: ImputeOnlineChargeInput): Promise<ImputeActionResult> {
  const actor = await getActor();
  const parsed = ImputeSchema.safeParse(raw);
  if (!parsed.success) return fail(COPY.invalid);
  const input = parsed.data;
  const tenantId = actor.tenantId;

  return withReadOnlyResult(async (): Promise<ImputeActionResult> => {
    if (actor.support) return fail(COPY.support);
    // Antes de leer: en modo lectura el UPDATE fallaría igual (25006 → withReadOnlyResult), pero así un pedido bloqueado
    // no devuelve el motivo del bloqueo en lugar de «modo lectura».
    const ro = writableError(actor);
    if (ro) return fail(ro);
    const caps = await capabilitiesForActor(actor);

    let out:
      | Fail
      | { ok: false; error: string; stale: true }
      | { ok: true; patientId: string; r: Extract<Awaited<ReturnType<typeof imputeChargeInTx>>, { kind: "ok" }> };
    try {
      out = await runWithRls(tenantId, async (tx): Promise<typeof out> => {
        const owner = await chargeOwnerInTx(tx, tenantId, input.chargeId);
        if (!owner) return fail(COPY.notFoundTarget);
        if (!canCollectCopago(caps, actor.practitionerId, owner.practitionerId)) return fail(COPY.forbidden);
        const r = await imputeChargeInTx(tx, {
          tenantId,
          chargeId: input.chargeId,
          targetBookingId: input.targetBookingId,
          expectedTargetUpdatedAt: new Date(input.expectedTargetUpdatedAt),
          actorUserId: actor.userId,
          now: new Date(),
        });
        if (r.kind === "blocked") {
          if (r.reason === "stale") return { ok: false, error: IMPUTE_COPY.stale, stale: true };
          if (r.reason === "not-found") return fail(COPY.notFoundTarget);
          return fail(imputationBlockerCopy(r.reason));
        }
        return { ok: true, patientId: owner.patientId, r };
      });
    } catch (e) {
      if (e instanceof ImputationGuardError) return fail(imputationBlockerCopy(e.reason));
      throw e;
    }
    if (!out.ok) return out;

    const { r, patientId } = out;
    // Un replay (doble click, reintento de red) no escribió nada: no hay qué vencer, publicar ni revalidar.
    if (!r.replay) {
      // Después del commit y best effort: la base ya anuló los links del destino (el consumidor no los acepta como
      // vivos); vencer la preferencia es para que el paciente ni pueda pagarlos. Una falla de MP no deshace nada.
      if (r.cancelledChargeIds.length > 0) await expirePreferencesBestEffort(tenantId, r.cancelledChargeIds);
      // Sin `notify` en los refs (IMP): no es un cambio de agenda, solo de plata de turnos ya dados.
      await afterBookingsCommitted(tenantId, r.refs, { by: { userId: actor.userId ?? null, practitionerId: actor.practitionerId ?? null } });
      revalidatePath(`/pacientes/${patientId}`);
      revalidatePath("/cobros");
    }
    return {
      ok: true,
      data: {
        imputedKind: r.imputedKind,
        targetBookingId: input.targetBookingId,
        remainingCents: r.remainingCents,
        cancelledLinks: r.cancelledChargeIds.length,
        replay: r.replay,
      },
    };
  });
}

// ── Reintegrar ──────────────────────────────────────────────────────────────────────────────────────────────────────

type RefundHead = {
  practitionerId: string;
  patientId: string;
  status: ChargeStatus;
  mpStatus: string | null;
  mpPaymentId: string | null;
  rawPayload: unknown;
  accountKind: "PRACTITIONER" | "CLINIC";
  accountPractitionerId: string | null;
  accountStatus: MpAccountStatus;
  practitionerName: string | null;
  /** BC3 (C-AUS2): el turno efectivo tiene un cargo vivo que consume lo pagado (sin lock: lo repite `beginChargeRefundInTx`). */
  feeApplied: boolean;
};

/**
 * Reintegro TOTAL de un pago (D-CF5-7). Quién: el profesional dueño de la cuenta que cobró; en la cuenta del
 * consultorio, el Titular principal con verificación en dos pasos (como conectar o desconectar esa cuenta). El resto
 * recibe «Lo reintegra …».
 *
 * Tres tramos, porque el step-up tiene que ir ANTES de la tx que escribe (tira `StepUpRequiredError` y la UI abre el
 * desafío; nada quedó escrito) y el HTTP a MP nunca va dentro de una tx:
 *   1. Lectura (1 sentencia: cobro + cuenta + nombre del profesional) → permiso, estado de la cuenta (RD-1) y
 *      `refundBlocker` (así no se pide un código para un pago que igual no se puede reintegrar).
 *   2. `beginChargeRefundInTx` (Booking efectivo → OnlineCharge FOR UPDATE, `refund = requested`, audit). Si el cobro se
 *      imputó entre la lectura y el lock tira `ChargeRefundRelockError`: se reintenta UNA vez con una lectura nueva
 *      (contrato de MPW: tomar el turno nuevo con el cobro ya bloqueado sería el orden inverso al del consumidor).
 *   3. Después del commit, `refundChargeAfterCommit`: POST a MP con `kinesoft-refund-<id>` y el resultado entra por el
 *      consumidor del webhook (escritor único del cobro y del turno, con UN aviso «Reintegro registrado» y su
 *      `afterBookingsCommitted`). Acá no se publica nada del turno.
 */
export async function refundOnlineCharge(raw: RefundOnlineChargeInput): Promise<ActionResult<RefundOnlineChargeResult>> {
  const actor = await getActor();
  const parsed = ChargeSchema.safeParse(raw);
  if (!parsed.success) return fail(COPY.invalid);
  const { chargeId } = parsed.data;
  const tenantId = actor.tenantId;

  return withReadOnlyResult(async (): Promise<ActionResult<RefundOnlineChargeResult>> => {
    if (actor.support) return fail(COPY.support);
    // Antes del step-up: en modo lectura no se le pide el código a nadie para algo que no se va a poder escribir.
    const ro = writableError(actor);
    if (ro) return fail(ro);
    const caps = await capabilitiesForActor(actor);

    // 1. Lectura previa (sin lock).
    const [head] = await runWithRls(
      tenantId,
      (tx) => tx.$queryRaw<RefundHead[]>`
        SELECT c."practitionerId", c."patientId", c."status"::text AS "status", c."mpStatus", c."mpPaymentId", c."rawPayload",
          a."kind"::text AS "accountKind", a."practitionerId" AS "accountPractitionerId", a."status"::text AS "accountStatus",
          u."fullName" AS "practitionerName",
          EXISTS (SELECT 1 FROM "BookingFee" f
                   WHERE f."tenantId" = c."tenantId" AND f."bookingId" = COALESCE(c."imputedBookingId", c."bookingId")
                     AND f."status" IN ('PENDING', 'PAID') AND f."depositAppliedCents" > 0) AS "feeApplied"
        FROM "OnlineCharge" c
        JOIN "MpAccount" a ON a."id" = c."mpAccountId" AND a."tenantId" = c."tenantId"
        JOIN "Practitioner" p ON p."id" = c."practitionerId" AND p."tenantId" = c."tenantId"
        LEFT JOIN "UserProfile" u ON u."id" = p."userId"
        WHERE c."id" = ${chargeId} AND c."tenantId" = ${tenantId}`
    );
    if (!head) return fail(COPY.notFound);
    // IAM-4a: alias del profesional del actor (null = no tiene agenda); `refundPermission` lo chequea no-null antes de
    // compararlo con el dueño de la cuenta, igual que `canCollectCopago` (mismo patrón que las lecturas de RD).
    const me = actor.practitionerId;
    const permission = refundPermission({
      support: false,
      caps,
      actorPractitionerId: me,
      chargePractitionerId: head.practitionerId,
      account: { kind: head.accountKind, practitionerId: head.accountPractitionerId },
    });
    if (!permission) return fail(COPY.forbidden);
    if (permission.kind === "owner-only") {
      return fail(
        permission.owner === "clinic-owner"
          ? REFUND_COPY.ownerClinic
          : REFUND_COPY.ownerPractitioner(displayMemberName(head.practitionerName) || "el profesional")
      );
    }
    const accountCopy = accountStatusCopy(head.accountStatus);
    if (accountCopy) return fail(accountCopy);
    const preFlags = chargeFlagsOf(head.rawPayload, { mpPaymentId: head.mpPaymentId });
    // CF5 ZA-1: mismo criterio que la vista y que `beginChargeRefundInTx` (un `requested` viejo se reintenta).
    const pre = refundBlocker({
      status: head.status,
      mpStatus: head.mpStatus,
      refundState: preFlags.refundState,
      requestedAt: preFlags.refundRequestedAt,
      now: new Date(),
      // BC3 (C-AUS2): antes del step-up, así no se pide un código para una seña que retiene un cargo.
      feeApplied: head.feeApplied === true,
    });
    if (pre) return fail(refundBlockerCopy(pre));

    // Cuenta del consultorio: 2FA reciente ANTES de escribir (tira; la UI reintenta tras el desafío).
    if (permission.stepUp) await requireStepUp(actor);

    // 2. Marca + audit bajo lock (reintento único ante un relock).
    const begin = () =>
      runWithRls(tenantId, async (tx) => {
        const r = await beginChargeRefundInTx(tx, { tenantId, chargeId, actorUserId: actor.userId, now: new Date() });
        if (r.kind === "ok") {
          const copy = accountStatusCopy(r.account.status);
          if (copy) throw new RefundAccountNotLiveError(copy);
        }
        return r;
      });
    let begun: Awaited<ReturnType<typeof begin>>;
    try {
      try {
        begun = await begin();
      } catch (e) {
        if (!(e instanceof ChargeRefundRelockError)) throw e;
        begun = await begin();
      }
    } catch (e) {
      if (e instanceof ChargeRefundRelockError) return fail(COPY.relock);
      if (e instanceof RefundAccountNotLiveError) return fail(e.copy);
      throw e;
    }
    if (begun.kind === "blocked") return fail(begun.reason === "not-found" ? COPY.notFound : refundBlockerCopy(begun.reason));

    // 3. Después del commit: MP y el consumidor. Se revalida aunque falle: `refund.state = failed` cambia la vista
    //    («Reintegro sin hacer» con su «Reintentar»).
    const res = await refundChargeAfterCommit({ tenantId, chargeId, account: begun.account, mpPaymentId: begun.mpPaymentId });
    revalidatePath(`/pacientes/${head.patientId}`);
    revalidatePath("/cobros");
    if (res.state === "failed") return fail(refundFailedCopy(res.code));
    return {
      ok: true,
      data: {
        state: res.state,
        amountCents: begun.amountCents,
        // El turno al que estaba imputado vuelve a quedar por cobrar (FULL → REFUNDED; seña → baja por el trigger).
        // Con `requested` todavía no: lo cierra el webhook de MP.
        imputedTargetReopened: res.state === "refunded" && begun.imputedBookingId != null,
      },
    };
  });
}
