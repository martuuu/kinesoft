"use server";

/**
 * [PP-STAFF3] Pago del plan en el staff (C-PP-M5; plan §33 §5.5 W4 «STAFF3»): lo que la card del plan y /cobros
 * necesitan leer, y el modo de cobro del plan (`TreatmentProgram.paymentMode`, «lo elige el profesional al crear o
 * editar el plan», diseño de PLANPAY §2.1).
 *
 * Las escrituras de plata del plan siguen en `lib/plan-payments.ts` (PLANPAY-a: «Link de pago del plan» y «Aplicar
 * saldo a favor»): acá solo se LEE lo que esas actions necesitan pintar, y se escribe una columna de configuración.
 *
 * Por qué un archivo nuevo y no `lib/plans.ts` / `lib/plans-read.ts`: el panel se carga DIFERIDO al abrir la card (la
 * lectura del perfil ya está en su techo de sentencias, `pf2-profile-budget` = 39 con H-PPA-4), y el modo no es parte del
 * motor de turnos del alta (`createPlanInTx`). El alta lo guarda en un segundo paso (`PlanEditorDrawer`): un plan nuevo
 * no tiene pagos, así que entre los dos pasos el modo heredado no cambia nada que se pueda cobrar.
 *
 * Patrón de siempre (AGENTS §4): `getActor()` → zod → `where: { tenantId }` A MANO → `runWithRls`. Ids de entrada
 * validados contra el tenant (el plan, el cobro).
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getActor, ForbiddenError } from "@/lib/session";
import { runWithRls, type DbClient } from "@/lib/rls";
import { auditInTx } from "@/lib/audit";
import { assertModule, capabilitiesForActor } from "@/lib/authz";
import { canCollectCopago, type Capability } from "@/lib/capabilities";
import { patientAccessFor } from "@/lib/visibility";
import { assertPlanManageInTx } from "@/lib/plan-authz-internal";
import { withReadOnlyResult } from "@/lib/read-only-result";
import { displayMemberName } from "@/lib/display-name";
import { isActorPractitioner } from "@/lib/practitioner-scope";
import { planMoneyByProgramInTx, planMoneyOf, pricingOfProgram, type PlanMoney } from "@/lib/plan-payments-internal";
import { paymentLinkUrl } from "@/lib/payment-links-internal";
import { PLAN_PAY_COPY, asPlanPaymentMode, effectivePlanPaymentMode, planPaymentView, type PlanProgramStatus } from "@/lib/plan-payment-logic";
import { planDepositCollectBlock, planDepositRequestedCents } from "@/lib/plan-deposit-logic";
import { PLAN_DEPOSIT_CHARGE_CONCEPT, PLAN_DEPOSIT_COPY, PLAN_DEPOSIT_MIN_CENTS, type PlanDepositWaiveReason } from "@/lib/plan-deposit-types";
import { formatARS } from "@/lib/format";
import {
  PLAN_DEPOSIT_PANEL_COPY,
  PLAN_MODE_COPY,
  PLAN_PAYMENTS_PANEL_COPY,
  STAFF_PLAN_PAYMENT_MODES,
  type PlanChargeDetailDTO,
  type PlanPaymentPanelAllocation,
  type PlanPaymentPanelDeposit,
  type PlanPaymentPanelResult,
} from "@/lib/plan-payments-staff-types";
import type { ActionResult } from "@/lib/validation";

const NO_ACCESS = "No tenés permiso para ver los pagos de este plan.";
const CHARGE_NOT_FOUND = "No encontramos el cobro.";

const Id = z.string().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/);
const ProgramInput = z.object({ programId: Id }).strict();
const ChargeInput = z.object({ chargeId: z.string().trim().min(1).max(64) }).strict();
const ModeInput = z.object({ programId: Id, mode: z.enum(STAFF_PLAN_PAYMENT_MODES).nullable() }).strict();

type Actor = Awaited<ReturnType<typeof getActor>>;

/**
 * ¿Puede cobrar el plan? El mismo criterio que las actions de PLANPAY-a (`gatePlanInTx`): `canCollectCopago` sobre el
 * RESPONSABLE y, con `collectOwn`, acceso full al paciente. Soporte nunca (no tiene `billing.*`).
 */
function collectsPlan(actor: Actor, caps: ReadonlySet<Capability>, practitionerId: string | null, access: string): boolean {
  if (actor.support) return false;
  if (!canCollectCopago(caps, actor.practitionerId ?? null, practitionerId)) return false;
  return caps.has("billing.collect") || access === "full";
}

/** El gate de editar el plan (`plans.manage` + full + `clinical.read`), sin tirar: el panel solo decide si muestra «Cambiar». */
function editsPlan(actor: Actor, caps: ReadonlySet<Capability>, access: string): boolean {
  return !actor.support && caps.has("plans.manage") && caps.has("clinical.read") && access === "full";
}

/**
 * C-PSM15: el rótulo de un turno cubierto lo arma el server (el mismo para la plata de un pago del plan y la de la seña:
 * las dos son crédito del plan, C-PSM6). Mismo texto que `allocationLine` del panel, que pasa a usar este.
 */
function planAllocationLabel(a: Pick<PlanPaymentPanelAllocation, "covered" | "cents" | "bookingStatus">): string {
  const dead = a.bookingStatus === "CANCELLED" || a.bookingStatus === "NO_SHOW";
  const base = a.covered ? PLAN_PAY_COPY.coveredByPlan : PLAN_PAY_COPY.partlyByPlan(a.cents);
  return dead ? `${base} · ${PLAN_PAYMENTS_PANEL_COPY.allocationDead}` : base;
}

const WAIVE_REASONS: ReadonlySet<string> = new Set<PlanDepositWaiveReason>(["manual", "plan_closed", "refunded"]);

/** Estado de la seña en el panel (armado por el server, C-PSM15). */
function depositLabel(d: { status: string; amountCents: number; paidVia: string | null; requestedCents: number; waiveReason: PlanDepositWaiveReason | null }): string {
  const C = PLAN_DEPOSIT_PANEL_COPY.status;
  const amount = formatARS(d.amountCents);
  if (d.status === "PENDING") return d.requestedCents === 0 ? C.pendingNothing(amount) : C.pending(formatARS(d.requestedCents), amount);
  if (d.status === "PAID") return d.paidVia === "ONLINE" ? C.paidOnline(amount) : C.paidManual(amount);
  return C.waived[d.waiveReason ?? "manual"](amount);
}

/**
 * «Falta pagar» del plan para lo que se pide de la seña: la MISMA fórmula que el link (`planPaymentView` con el crédito y
 * lo en proceso de `planMoneyByProgramInTx`, C-PSM6), sin sumar términos propios. Solo con la seña PENDING (+2).
 */
async function planDueForPanelInTx(
  tx: DbClient,
  o: { tenantId: string; programId: string; status: string; pricing: ReturnType<typeof pricingOfProgram>; money: PlanMoney }
): Promise<number | null> {
  const sessions = await tx.session.findMany({
    where: { programId: o.programId, archivedAt: null, program: { tenantId: o.tenantId } },
    select: { priceCents: true, completedAt: true },
  });
  const bookings = await tx.booking.findMany({
    where: { tenantId: o.tenantId, programId: o.programId },
    select: { status: true, paymentStatus: true, copagoCents: true, onlineDepositCents: true },
  });
  return planPaymentView({
    pricing: o.pricing,
    sessions: sessions.map((s) => ({ priceCents: s.priceCents, completed: s.completedAt != null })),
    bookings,
    programStatus: o.status as PlanProgramStatus,
    planCreditCents: o.money.creditCents,
    planChargesInProcessCents: o.money.inProcessCents,
  }).dueCents;
}

/**
 * Panel «Pagos del plan» de la card (diferido: se pide al abrir la card). Sin PHI: montos, fechas de turnos y el modo.
 * Sentencias: plan + acceso + política + plata del plan + asignaciones + link vivo (6, una tx).
 *
 * CF6b (PSM-PAYR, P0-12): suma la seña (`deposit`) y los cargos pendientes (`feesOwedCents`), los dos de
 * `planMoneyByProgramInTx` (única fuente, C-PSM6). Con seña: +1 (la fila, para `updatedAt`/medio/motivo); con la seña
 * PENDING, +2 más (sesiones y turnos, para «falta pagar» y lo que se pide = min(seña, falta)). Sin seña: igual que antes.
 * Las asignaciones se leen de las dos fuentes (sin JOIN al cobro, C-PSM14) y su rótulo lo arma el server (C-PSM15).
 */
export async function getPlanPaymentPanel(raw: { programId: string }): Promise<PlanPaymentPanelResult> {
  const actor = await getActor();
  const parsed = ProgramInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: PLAN_MODE_COPY.notFound };
  try {
    assertModule(actor, "planes");
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false, error: e.message };
    throw e;
  }
  const tenantId = actor.tenantId;
  const caps = await capabilitiesForActor(actor);
  const programId = parsed.data.programId;

  const out = await runWithRls(tenantId, async (tx: DbClient) => {
    const program = await tx.treatmentProgram.findFirst({
      where: { id: programId, tenantId },
      select: {
        id: true,
        patientId: true,
        practitionerId: true,
        status: true,
        archivedAt: true,
        pricingMode: true,
        pricePerSessionCents: true,
        totalPriceCents: true,
        paymentMode: true,
        // CF6b (PSM-PLAN-H2): la foto, para el botón de C-PSM16 (+0: misma fila).
        planRuleId: true,
      },
    });
    if (!program) return { ok: false as const, error: PLAN_MODE_COPY.notFound };
    const access = await patientAccessFor(actor, program.patientId, tx);
    if (access === "none") return { ok: false as const, error: PLAN_MODE_COPY.notFound };
    const canCollect = collectsPlan(actor, caps, program.practitionerId, access);
    const canEditMode = editsPlan(actor, caps, access);
    // Quien no cobra ni edita el plan (p. ej. una Secretaría sin cobros) no ve la plata del plan desde acá.
    // El panel decide por `code` (hallazgo 160), nunca por el texto de NO_ACCESS.
    if (!canCollect && !canEditMode) return { ok: false as const, error: NO_ACCESS, code: "no-access" as const };

    const policy = await tx.bookingPaymentPolicy.findUnique({ where: { tenantId }, select: { planPaymentMode: true } });
    const money = planMoneyOf(await planMoneyByProgramInTx(tx, tenantId, [program.id]), program.id);
    const allocations = await tx.$queryRaw<
      { bookingId: string; scheduledFor: Date; bookingStatus: string; paymentStatus: string; cents: number }[]
    >`
      SELECT a."bookingId", b."scheduledFor", b."status"::text AS "bookingStatus", b."paymentStatus"::text AS "paymentStatus",
             sum(a."cents")::int AS "cents"
        FROM "OnlineChargeAllocation" a
        JOIN "Booking" b ON b."id" = a."bookingId" AND b."tenantId" = a."tenantId"
       WHERE a."tenantId" = ${tenantId} AND a."programId" = ${program.id} AND a."reversedAt" IS NULL
       GROUP BY a."bookingId", b."scheduledFor", b."status", b."paymentStatus"
       ORDER BY b."scheduledFor", a."bookingId"`;
    const live = money.liveLinkId
      ? await tx.onlineCharge.findFirst({
          where: { id: money.liveLinkId, tenantId, programId: program.id, status: { in: ["ACTIVE", "AUTHORIZED"] } },
          // ZB-5 (cierre Z): `concept` dice si el link vivo es el de la seña o el del plan (M28 deja uno solo por plan). +0.
          select: { id: true, status: true, amountCents: true, expiresAt: true, publicToken: true, concept: true },
        })
      : null;
    // CF6b: la fila de la seña (lo que `PlanMoney.deposit` no trae: `updatedAt` para el CAS de PSM-DEP, medio, motivo).
    const depositRow = money.deposit
      ? await tx.planDeposit.findFirst({
          where: { id: money.deposit.id, tenantId, programId: program.id },
          select: { updatedAt: true, paidAt: true, paymentMethod: true, waiveReason: true },
        })
      : null;
    const dueCents =
      money.deposit?.status === "PENDING"
        ? await planDueForPanelInTx(tx, { tenantId, programId: program.id, status: program.status, pricing: pricingOfProgram(program), money })
        : null;
    return { ok: true as const, program, policy, money, allocations, live, depositRow, dueCents, canCollect, canEditMode };
  });
  if (!out.ok) return { ok: false, error: out.error, ...("code" in out ? { code: out.code } : {}) };

  const { program, money, live } = out;
  const own = asPlanPaymentMode(program.paymentMode);
  const clinic = asPlanPaymentMode(out.policy?.planPaymentMode) ?? "PER_BOOKING";
  const now = Date.now();
  const linkable =
    program.archivedAt == null &&
    (program.status === "ACTIVE" || program.status === "COMPLETED") &&
    program.pricingMode != null &&
    program.practitionerId != null;
  const inFlight = live?.status === "AUTHORIZED" || money.inProcessCents > 0;
  let deposit: PlanPaymentPanelDeposit | null = null;
  if (money.deposit && out.depositRow) {
    const d = money.deposit;
    const pending = d.status === "PENDING";
    const requestedCents = pending ? planDepositRequestedCents({ amountCents: d.amountCents, dueCents: out.dueCents }) : 0;
    const block = pending ? planDepositCollectBlock({ status: d.status, planChargeInFlight: inFlight, amountCents: d.amountCents, dueCents: out.dueCents }) : null;
    const waiveReason = out.depositRow.waiveReason != null && WAIVE_REASONS.has(out.depositRow.waiveReason) ? (out.depositRow.waiveReason as PlanDepositWaiveReason) : null;
    deposit = {
      id: d.id,
      status: d.status,
      amountCents: d.amountCents,
      paidVia: d.paidVia,
      requestedCents,
      updatedAt: out.depositRow.updatedAt.toISOString(),
      paidAt: out.depositRow.paidAt?.toISOString() ?? null,
      paymentMethod: out.depositRow.paymentMethod ?? null,
      waiveReason,
      label: depositLabel({ status: d.status, amountCents: d.amountCents, paidVia: d.paidVia, requestedCents, waiveReason }),
      canCollect: out.canCollect && pending && block == null,
      collectBlocked:
        !pending || block == null || block === "not-pending"
          ? null
          : block === "covered"
            ? PLAN_DEPOSIT_COPY.collectCovered
            : PLAN_DEPOSIT_COPY.planPaymentInFlight,
      canUncollect: out.canCollect && d.status === "PAID" && d.paidVia === "MANUAL",
      // C-PSM4 / D-CF6-B11: el responsable del plan o el Titular (`account.manage`, también el co-titular). Soporte nunca.
      // W2-REV-1: `isActorPractitioner` (`[IAM-4a]`), que ya exige un `practitionerId` no nulo de los dos lados.
      canWaive: pending && !actor.support && (isActorPractitioner(actor, program.practitionerId) || caps.has("account.manage")),
      // C-PSM5: «el equipo genera el link siempre» (sin política ni `chargeViaMp`); la cuenta y el resto los decide el server.
      canLink: out.canCollect && pending && linkable && !inFlight && requestedCents >= PLAN_DEPOSIT_MIN_CENTS,
    };
  }
  return {
    ok: true,
    data: {
      programId: program.id,
      mode: { own, clinic, effective: effectivePlanPaymentMode(clinic, own) },
      canEditMode: out.canEditMode,
      canCollect: out.canCollect,
      // ZB-13 (= PSM-U-PLAN-H3): el gate de `applyPlanPolicyRuleInTx` (responsable del plan o `account.manage`; soporte
      // nunca escribe). Antes el panel usaba `canEditMode` y un profesional ajeno con `plans.manage` veía el botón y rebotaba.
      canApplyRule: !actor.support && (isActorPractitioner(actor, program.practitionerId) || caps.has("account.manage")),
      creditCents: money.creditCents,
      paidCents: money.paidCents,
      inProcessCents: money.inProcessCents,
      liveLink:
        live && (live.status === "ACTIVE" || live.status === "AUTHORIZED")
          ? {
              chargeId: live.id,
              status: live.status,
              amountCents: live.amountCents,
              expiresAt: live.expiresAt.toISOString(),
              purpose: live.concept === PLAN_DEPOSIT_CHARGE_CONCEPT ? ("deposit" as const) : ("plan" as const),
              // C-TP9: la URL es la llave de pago; solo para quien cobra, y solo si todavía se puede pagar.
              url:
                out.canCollect && live.status === "ACTIVE" && live.publicToken && live.expiresAt.getTime() > now
                  ? paymentLinkUrl(live.publicToken)
                  : null,
            }
          : null,
      allocations: out.allocations.map((a) => {
        const row = { bookingStatus: a.bookingStatus, cents: a.cents, covered: a.paymentStatus === "PAID" };
        return {
          bookingId: a.bookingId,
          scheduledFor: a.scheduledFor.toISOString(),
          ...row,
          label: planAllocationLabel(row),
        };
      }),
      linkable,
      deposit,
      feesOwedCents: money.feesOwedCents,
      planRuleId: program.planRuleId,
    },
  };
}

/**
 * Modo de cobro del plan desde el portal (`TreatmentProgram.paymentMode`; null = hereda el del consultorio). Decide
 * SOLO los botones del portal (P6: el staff genera el link del plan igual).
 *
 * SQL crudo SIN `updatedAt` (molde de `savePlanPaymentMode`, PP-W3F10): `updatedAt` es el CAS de las ediciones del plan
 * (`expectedUpdatedAt` de precio, cantidad, ciclo de vida). Moverlo por un dato de configuración del portal dejaba
 * «Alguien cambió el plan» en un diálogo de precio abierto al mismo tiempo, sin que nada del plan hubiera cambiado.
 */
export async function setPlanPaymentMode(raw: {
  programId: string;
  mode: "PER_BOOKING" | "TOTAL" | "BOTH" | null;
}): Promise<ActionResult<{ changed: boolean }>> {
  return withReadOnlyResult(() => setPlanPaymentModeImpl(raw));
}

async function setPlanPaymentModeImpl(raw: {
  programId: string;
  mode: "PER_BOOKING" | "TOTAL" | "BOTH" | null;
}): Promise<ActionResult<{ changed: boolean }>> {
  const actor = await getActor();
  const parsed = ModeInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: PLAN_MODE_COPY.invalid };
  const { programId, mode } = parsed.data;
  const tenantId = actor.tenantId;
  const caps = await capabilitiesForActor(actor);

  let r: { ok: false; error: string } | { ok: true; changed: boolean; patientId: string };
  try {
    r = await runWithRls(tenantId, async (tx: DbClient) => {
      // FOR UPDATE: dos «Guardar» a la vez escriben en orden y el audit dice el `from` real de cada uno.
      const [program] = await tx.$queryRaw<{ patientId: string; paymentMode: string | null; archivedAt: Date | null }[]>`
        SELECT "patientId", "paymentMode", "archivedAt" FROM "TreatmentProgram"
         WHERE "id" = ${programId} AND "tenantId" = ${tenantId}
         FOR UPDATE`;
      if (!program) return { ok: false as const, error: PLAN_MODE_COPY.notFound };
      await assertPlanManageInTx(tx, actor, caps, program.patientId);
      if (program.archivedAt) return { ok: false as const, error: PLAN_MODE_COPY.archived };
      const from = asPlanPaymentMode(program.paymentMode);
      if (from === mode) return { ok: true as const, changed: false, patientId: program.patientId };
      await tx.$executeRaw`
        UPDATE "TreatmentProgram" SET "paymentMode" = ${mode} WHERE "id" = ${programId} AND "tenantId" = ${tenantId}`;
      await auditInTx(tx, {
        tenantId,
        actorId: actor.userId,
        action: "program.paymentMode",
        entity: "TreatmentProgram",
        entityId: programId,
        payload: { from: from ?? "inherit", to: mode ?? "inherit" },
      });
      return { ok: true as const, changed: true, patientId: program.patientId };
    });
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false, error: e.message };
    throw e;
  }
  if (!r.ok) return { ok: false, error: r.error };
  if (r.changed) revalidatePath(`/pacientes/${r.patientId}`);
  return { ok: true, data: { changed: r.changed } };
}

/**
 * Cobros › detalle de un pago del plan: a qué turnos se asignó (vivas y revertidas) y cuánto sigue a favor del plan.
 * Gate = el de /cobros para ese cobro (`canCollectCopago` con el profesional del cobro; soporte nunca). Un cobro que no
 * es del plan, o de otro consultorio, da «no encontrado».
 */
export async function getPlanChargeDetail(raw: { chargeId: string }): Promise<ActionResult<PlanChargeDetailDTO>> {
  const actor = await getActor();
  const parsed = ChargeInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: CHARGE_NOT_FOUND };
  if (actor.support) return { ok: false, error: NO_ACCESS };
  const tenantId = actor.tenantId;
  const caps = await capabilitiesForActor(actor);
  const chargeId = parsed.data.chargeId;

  const out = await runWithRls(tenantId, async (tx: DbClient) => {
    const c = await tx.onlineCharge.findFirst({
      where: { id: chargeId, tenantId, programId: { not: null } },
      select: { id: true, amountCents: true, status: true, practitionerId: true },
    });
    if (!c) return { ok: false as const, error: CHARGE_NOT_FOUND };
    if (!canCollectCopago(caps, actor.practitionerId ?? null, c.practitionerId)) return { ok: false as const, error: NO_ACCESS };
    const rows = await tx.$queryRaw<
      { scheduledFor: Date; bookingStatus: string; fullName: string | null; cents: number; reversedAt: Date | null; reverseReason: string | null }[]
    >`
      SELECT b."scheduledFor", b."status"::text AS "bookingStatus", u."fullName", a."cents", a."reversedAt", a."reverseReason"
        FROM "OnlineChargeAllocation" a
        JOIN "Booking" b ON b."id" = a."bookingId" AND b."tenantId" = a."tenantId"
        LEFT JOIN "Practitioner" p ON p."id" = b."practitionerId" AND p."tenantId" = b."tenantId"
        LEFT JOIN "UserProfile" u ON u."id" = p."userId"
       WHERE a."tenantId" = ${tenantId} AND a."chargeId" = ${c.id}
       ORDER BY b."scheduledFor", a."createdAt", a."id"`;
    return { ok: true as const, c, rows };
  });
  if (!out.ok) return { ok: false, error: out.error };
  const assignedCents = out.rows.reduce((t, a) => t + (a.reversedAt == null ? a.cents : 0), 0);
  return {
    ok: true,
    data: {
      chargeId: out.c.id,
      amountCents: out.c.amountCents,
      assignedCents,
      unassignedCents: out.c.status === "PAID" ? Math.max(0, out.c.amountCents - assignedCents) : 0,
      allocations: out.rows.map((a) => ({
        scheduledFor: a.scheduledFor.toISOString(),
        bookingStatus: a.bookingStatus,
        practitionerName: displayMemberName(a.fullName) || null,
        cents: a.cents,
        reversed: a.reversedAt == null ? null : a.reverseReason === "released" || a.reverseReason === "refunded" ? a.reverseReason : "other",
      })),
    },
  };
}
