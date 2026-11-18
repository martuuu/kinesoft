import "server-only";
import type { Prisma } from "@prisma/client";
import type { DbClient } from "@/lib/rls";
import { planBalance, type PlanPricing } from "@/lib/plan-pricing";
import { planMoneyByProgramInTx, planMoneyOf, type PlanMoney } from "@/lib/plan-payments-internal";
import { planOwedCents } from "@/lib/plan-payment-logic";
import { planDepositRequestedCents } from "@/lib/plan-deposit-logic";
import type { PlanBalanceDTO } from "@/lib/plans-read-types";

/**
 * Carga cruda de planes y saldo (P7), SIN el resolver de HC (BC2 W2, W2-REV-1).
 *
 * Por qué está aparte de `lib/plans-read-internal.ts`: el portal (`lib/portal-account-internal.ts`) usa la carga y el
 * saldo, y el portal no puede alcanzar `lib/clinical-*` (C-HCR10, AUDIT §5.59, guard `portal-documents-guard`
 * [FC-1e]). Desde BC2 R-PLAN la proyección del staff importa el resolver para nulificar lo clínico del plan; la carga y
 * el saldo no lo necesitan (el saldo no mira nada clínico). `plans-read-internal` re-exporta todo esto, así que los
 * demás callers no cambian. Nada de lo que se carga acá viaja al cliente sin pasar por las proyecciones del staff
 * (`project*`, con el resolver) o, en el portal, por `balanceOf` (solo plata).
 */

/** Estados que liberan la sesión (I2, C4): todo lo demás la ocupa. */
const INACTIVE_FOR_SESSION = ["CANCELLED", "NO_SHOW"] as const;

/**
 * Lo que se lee de cada plan. Trae columnas clínicas (título, notas) porque
 * el nivel se decide por fila después; la proyección (abajo) es la que decide
 * qué sale. Nada de esto viaja al cliente sin pasar por `project*`.
 */
export const PLAN_READ_SELECT = {
  id: true,
  patientId: true,
  title: true,
  notes: true,
  status: true,
  discipline: true,
  practitionerId: true,
  serviceId: true,
  locationId: true,
  templateId: true,
  durationMin: true,
  schedule: true,
  pricingMode: true,
  pricePerSessionCents: true,
  totalPriceCents: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
  // BC2 W3 (U-PLAN): `assignedPractitionerId` = responsable de un plan legacy (`planClinicalFor`); columna de la misma
  // fila (+0 sentencias) y el portal no la proyecta.
  patient: { select: { firstName: true, lastName: true, assignedPractitionerId: true } },
  practitioner: { select: { user: { select: { fullName: true, email: true } } } },
  service: { select: { name: true } },
  // Todos los turnos del plan, en cualquier estado: el saldo (P7) cuenta los
  // cancelados y ausentes cobrados, y R-LEGACY mira si hay alguno.
  // D-CF5-14: `onlineDepositCents` (seña online efectiva, también la imputada) = cobrado de un turno no PAID. Columna
  // del mismo SELECT de la relación: +0 sentencias.
  // BC2 R-PLAN (C-HCR6): `practitionerId` = «quien tiene un turno del plan» ve la parte operativa (+0 sentencias).
  bookings: {
    select: { status: true, paymentStatus: true, copagoCents: true, onlineDepositCents: true, insurerPaidAt: true, practitionerId: true },
  },
  sessions: {
    orderBy: { index: "asc" },
    select: {
      id: true,
      index: true,
      practitionerId: true,
      scheduledFor: true,
      completedAt: true,
      archivedAt: true,
      title: true,
      notes: true,
      // BC2 R-PLAN (C-HCR6): el autor clínico decide quién ve `notes` (el suplente ve lo suyo); +0 sentencias.
      clinicalAuthorPractitionerId: true,
      // CZ-HC (ZB-21): sin esto, una sesión YA confirmada de un autor que no es el responsable cuenta como candidata en
      // `pendingConfirmationSessionIdsInTx` y cuesta una sentencia de más (el resultado es el mismo). Columna de la misma
      // relación: +0 sentencias.
      clinicalConfirmedAt: true,
      priceCents: true,
      _count: { select: { exercises: true } },
      // Solo el turno ACTIVO (I2: a lo sumo uno). Es el criterio de
      // `sessionWithoutActiveBookingWhere`; el test lo compara con el predicado.
      bookings: {
        where: { status: { notIn: [...INACTIVE_FOR_SESSION] } },
        select: { id: true, scheduledFor: true, status: true, updatedAt: true },
        orderBy: { scheduledFor: "asc" },
      },
    },
  },
  // La vigente (único parcial: a lo sumo una sin `supersededAt`).
  authorizations: {
    where: { supersededAt: null },
    select: { id: true, code: true, authorizedSessions: true, startsOn: true, expiresOn: true },
    take: 1,
  },
} satisfies Prisma.TreatmentProgramSelect;

export type RawPlan = Prisma.TreatmentProgramGetPayload<{ select: typeof PLAN_READ_SELECT }> & {
  /**
   * PP M28 (diseño §2.6): plata de los pagos del plan (crédito sin aplicar y pagos en proceso). Solo viene si el caller
   * lo pidió (`loadPlansInTx(…, { money: true })`); ausente = el saldo de antes de M28 (sin el crédito).
   */
  planMoney?: PlanMoney;
};

/**
 * Lee planes del tenant. `where` es un fragmento SIN tenantId: el `tenantId`
 * va acá a mano, dentro de un `AND`, porque en prod la conexión tiene
 * BYPASSRLS y es la única barrera (y un spread del caller podría pisarlo).
 *
 * PP M28 · `money: true` suma UNA sentencia por lote (`planMoneyByProgramInTx`, solo si hay planes) y deja el crédito
 * del plan en `planMoney`, que `balanceOf` suma a lo cobrado. Es opt-in a propósito: los techos de sentencias del
 * perfil y de `/planes` (`pf2-profile-budget`) son de otros dueños y se discuten antes de subir; sin la opción, el
 * saldo de un plan pagado por adelantado mostraría «pendiente» lo que ya está en el crédito (handoff de PLANPAY-a).
 */
export async function loadPlansInTx(
  tx: DbClient,
  tenantId: string,
  where: Prisma.TreatmentProgramWhereInput,
  opts: { take?: number; money?: boolean } = {}
): Promise<RawPlan[]> {
  const plans: RawPlan[] = await tx.treatmentProgram.findMany({
    where: { AND: [{ tenantId }, where] },
    select: PLAN_READ_SELECT,
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    ...(opts.take ? { take: opts.take } : {}),
  });
  if (!opts.money || plans.length === 0) return plans;
  const money = await planMoneyByProgramInTx(tx, tenantId, plans.map((p) => p.id));
  return plans.map((p) => ({ ...p, planMoney: planMoneyOf(money, p.id) }));
}

function pricingOf(p: Pick<RawPlan, "pricingMode" | "pricePerSessionCents" | "totalPriceCents">): PlanPricing {
  if (p.pricingMode === "PER_SESSION" && p.pricePerSessionCents != null) {
    return { mode: "PER_SESSION", pricePerSessionCents: p.pricePerSessionCents };
  }
  if (p.pricingMode === "PACKAGE" && p.totalPriceCents != null) {
    return { mode: "PACKAGE", totalPriceCents: p.totalPriceCents };
  }
  return null;
}

/**
 * Saldo P7 con el `planBalance` puro (S16p, sin editarlo). `insurerPaidAt` NO
 * entra en "cobrado" (copago del paciente ≠ arancel de la OS: ver la decisión
 * en `PlanBalanceDTO`); se cuenta aparte.
 *
 * CF6b: con la plata del plan (`money: true`) suma la seña (`deposit`, con lo que se pide = min(seña, falta pagar)),
 * los cargos pendientes (`feesOwedCents`) y «Debe del plan» (`owedCents`). +0 sentencias: todo viene de `planMoney`.
 */
export function balanceOf(p: RawPlan): PlanBalanceDTO {
  const live = p.sessions.filter((s) => s.archivedAt == null);
  const b = planBalance({
    pricing: pricingOf(p),
    sessions: live.map((s) => ({ priceCents: s.priceCents, completed: s.completedAt != null })),
    bookings: p.bookings,
    // S14r (08-oct): en un plan CANCELLED el pactado = devengado (no cuenta las
    // sesiones canceladas que el paciente ya no va a hacer).
    programStatus: p.status,
    // PP M28 (§2.6, K-PAY-2): el crédito sin aplicar es plata cobrada del plan. Una sola vez: lo asignado ya está en el
    // copago PAID o en `onlineDepositCents` de cada turno, y `planPaymentView` NO recibe este `planBalance` (lo arma
    // ella con los mismos dos términos).
    ...(p.planMoney
      ? { planCreditCents: p.planMoney.creditCents, planChargesInProcessCents: p.planMoney.inProcessCents }
      : {}),
  });
  const out: PlanBalanceDTO = { ...b, insurerPaidBookings: p.bookings.filter((x) => x.insurerPaidAt != null).length };
  if (!p.planMoney) return out;
  // CF6b (C-PSM6/C-PSM9, P0-12): la seña y los cargos salen de `planMoneyByProgramInTx` (la única fuente), sin sumar
  // términos propios: la seña ya entró al saldo por el crédito (arriba) y los cargos van aparte, como «Debe del plan».
  const m = p.planMoney;
  out.feesOwedCents = m.feesOwedCents;
  out.owedCents = planOwedCents({ dueCents: b.dueCents, feesOwedCents: m.feesOwedCents });
  out.deposit = m.deposit
    ? {
        status: m.deposit.status,
        amountCents: m.deposit.amountCents,
        paidVia: m.deposit.paidVia,
        requestedCents:
          m.deposit.status === "PENDING" ? planDepositRequestedCents({ amountCents: m.deposit.amountCents, dueCents: b.dueCents }) : 0,
      }
    : null;
  return out;
}
