import "server-only";
/**
 * Estado de cuenta del portal (ES4 S24p, brief §3.5 / §4). Lectura de plata vista por el PACIENTE, por el canal
 * service (BYPASSRLS, sin Actor): cada query va acotada a mano por el par (tenantId, patientId) que devolvió
 * `requirePortalPatient` — es la única barrera.
 *
 * Reglas (por qué):
 *   - Saldo de planes = P7 con `loadPlansInTx` + `balanceOf` (sin editarlos): el mismo número que ve el consultorio en
 *     la PlanCard. Si el portal recalculara, los dos lados podrían contradecirse.
 *   - Un monto sale SOLO de una fuente explícita. En un turno suelto eso es `Booking.copagoCents != null` (override del
 *     profesional, estampado del motor de Planes o congelado al marcar cobrado, Q8). Con `copagoCents` null NO se
 *     resuelve la precedencia de `lib/copago.ts` en lectura: con una OS sin copago configurado cae en
 *     `Insurer.copagoCents` (nace en 0 → «$0», falso) o en el precio de lista del Service (dato comercial del
 *     consultorio, prohibido en el DTO). Para el paciente eso es «A confirmar en el consultorio» (`to_confirm`).
 *   - DTO por allowlist: `select` explícito y proyección campo a campo. `PLAN_READ_SELECT` trae columnas clínicas
 *     (título de sesión, notas, cuotas por sesión) porque es el select compartido del staff: acá solo se usan para el
 *     saldo y nunca se copian al DTO.
 *   - Gate por módulo (`portalSectionsFor`): sin `planes` (Clínica general) no se leen planes aunque haya filas
 *     legacy; la cuenta se muestra igual con los turnos sueltos (ES4-D11).
 *   - PP-PLANPAY-b (H-PPA-4 + P3 del gate): `loadPlansInTx(…, { money: true })` (+1 sentencia por lote): el saldo suma
 *     el crédito de los pagos del plan UNA vez (lo asignado ya está en el copago PAID o en `onlineDepositCents` de cada
 *     turno; el crédito es solo lo SIN asignar, `planMoneyByProgramInTx`). Sin la opción, un plan pagado por adelantado
 *     sin turnos mostraba «Te falta pagar» lo que ya estaba pagado. El portal muestra P3: «Pactado» (`agreed`),
 *     «Pagado» (`collectedCents`), «Falta pagar» (`dueCents`, contra lo PACTADO) y «Saldo a favor» (`overpaidCents`,
 *     solo si pagó de más). El «a favor contra lo devengado» (`creditCents`) sigue en el DTO para el staff y los tests
 *     viejos, pero NO es «saldo a favor» del paciente (un plan prepago no es «a favor»): `totals.overpaidCents` es el
 *     que va. `status` deja a UI-PAY ofrecer «Pagar el plan» también en un plan TERMINADO con deuda (P2); el link lo
 *     vuelve a validar el server (`createPlanPaymentLinkInTx`).
 */
import { Prisma } from "@prisma/client";
// Superficie del paciente, sin Actor: canal service (BYPASSRLS). Ver lib/db.ts#prismaService.
import { prismaService as prisma } from "@/lib/db";
import type { DbClient } from "@/lib/rls";
// BC2 (W2-REV-1): de la carga SIN el resolver; el portal no alcanza `lib/clinical-*` ([FC-1e], C-HCR10).
import { balanceOf, loadPlansInTx } from "@/lib/plans-read-load-internal";
import { portalSectionsFor } from "@/lib/portal-nav";
import type { PortalPatientRef } from "@/lib/portal-identity-internal";
import type { PortalAccountDTO, PortalMoney } from "@/lib/portal-account-types";
import { notLapsedPublicHoldWhere } from "@/lib/booking-visibility";

/** ES4-D7: turnos sueltos de los últimos 12 meses + futuros, máx. 50. */
export const LOOSE_WINDOW_DAYS = 365;
export const LOOSE_MAX = 50;
/** Tope de planes listados (un paciente real tiene uno o dos; acota el payload ante datos raros). */
const PLANS_MAX = 20;

export function explicitMoney(cents: number | null): PortalMoney {
  return cents == null ? { kind: "to_confirm" } : { kind: "amount", cents };
}

/**
 * Turnos sueltos que se listan: los no cancelados ni ausentes, y además los cancelados/ausentes con plata en juego
 * (cobrados o en proceso), porque esa plata existe aunque el turno no. Un cancelado sin cobrar no es deuda del TURNO y
 * solo confundiría. BC3: si la ausencia o la cancelación tardía generó un cargo, el cargo es otra fila con su propio monto
 * (`loadPortalFeesInTx`, «Cargos» del estado de cuenta), nunca el copago del turno (C-AUS5).
 */
const LOOSE_VISIBLE: Prisma.BookingWhereInput = {
  OR: [
    { status: { notIn: ["CANCELLED", "NO_SHOW"] } },
    { paymentStatus: { in: ["PAID", "AUTHORIZED"] } },
    { payment: { is: { status: { in: ["PAID", "AUTHORIZED"] } } } },
    // T5 (TP-2g): un cancelado con seña online cobrada también tiene plata en juego (el reintegro es desde MP).
    { onlineDepositCents: { gt: 0 } },
  ],
};

const LOOSE_SELECT = {
  id: true,
  scheduledFor: true,
  status: true,
  paymentStatus: true,
  copagoCents: true,
  onlineDepositCents: true,
  service: { select: { name: true } },
  payment: { select: { status: true } },
} satisfies Prisma.BookingSelect;

type LooseRow = Prisma.BookingGetPayload<{ select: typeof LOOSE_SELECT }>;

type LooseMoneyRow = Pick<LooseRow, "status" | "paymentStatus" | "copagoCents"> & {
  payment?: { status: LooseRow["paymentStatus"] } | null;
  /** T5 (M18): Σ de señas online PAID del turno (escalar que mantiene el trigger). Requerida desde TP-2i. */
  onlineDepositCents: number;
};

/** Cobrado: el estado del turno o el del `Payment` de MP (el webhook puede ir adelante del turno). */
export function looseIsPaid(b: Pick<LooseMoneyRow, "paymentStatus" | "payment">): boolean {
  return b.paymentStatus === "PAID" || b.payment?.status === "PAID";
}

/** Pago en proceso (AUTHORIZED) y todavía no cobrado. */
export function looseInProcess(b: Pick<LooseMoneyRow, "paymentStatus" | "payment">): boolean {
  return !looseIsPaid(b) && (b.paymentStatus === "AUTHORIZED" || b.payment?.status === "AUTHORIZED");
}

/**
 * Deuda de un turno suelto: solo uno REALIZADO, con monto explícito y sin cobrar (ni en proceso). Un futuro todavía
 * no se debe; uno «a confirmar» no tiene cifra honesta para sumar.
 *
 * ES4-Z (B3, decisión con default): REFUNDED NO reabre la deuda. Un reintegro lo decide el consultorio (devolvió la
 * plata por algo); mostrarle al paciente «Te falta pagar» por un turno que le devolvieron sería falso. Si el
 * consultorio quiere volver a cobrarlo, lo marca impago.
 *
 * T5 (TP-2g, C-TP11): la seña online cobrada se descuenta: el paciente debe max(0, copago − seña). Sin esto, quien
 * pagó $ 6.000 de seña por el turnero veía «Te falta pagar» el copago entero (la seña no marca el copago, TP-D7).
 */
export function loosePendingCents(b: LooseMoneyRow): number {
  if (b.status !== "COMPLETED" || b.copagoCents == null) return 0;
  if (b.paymentStatus === "PAID" || b.paymentStatus === "AUTHORIZED" || b.paymentStatus === "REFUNDED") return 0;
  if (looseIsPaid(b) || looseInProcess(b)) return 0;
  const deposit = b.onlineDepositCents ?? 0;
  return Math.max(0, b.copagoCents - (Number.isSafeInteger(deposit) && deposit > 0 ? deposit : 0));
}

export async function loadPortalAccount(
  ref: Pick<PortalPatientRef, "tenantId" | "patientId" | "modules" | "tenant">,
  now: Date = new Date()
): Promise<PortalAccountDTO> {
  const { tenantId, patientId } = ref;
  const withPlans = portalSectionsFor(ref.modules).has("plan");
  const sessionWord: "sesión" | "turno" = ref.tenant.vertical === "KINESIOLOGY" ? "sesión" : "turno";

  const [rawPlans, loose] = await Promise.all([
    withPlans
      ? // `loadPlansInTx` pone el tenantId en un AND aparte; el patientId va en el fragmento.
        loadPlansInTx(prisma as unknown as DbClient, tenantId, { patientId, archivedAt: null }, { take: PLANS_MAX, money: true })
      : Promise.resolve([]),
    prisma.booking.findMany({
      where: {
        AND: [
          { tenantId, patientId, programId: null },
          { scheduledFor: { gte: new Date(now.getTime() - LOOSE_WINDOW_DAYS * 86_400_000) } },
          LOOSE_VISIBLE,
          // CF4 (E2, TPX): la reserva temporal vencida sin pago no es un turno del paciente (`isLapsedPublicHold`).
          notLapsedPublicHoldWhere(now),
        ],
      },
      orderBy: [{ scheduledFor: "desc" }, { id: "asc" }],
      take: LOOSE_MAX,
      select: LOOSE_SELECT,
    }),
  ]);

  const plans: PortalAccountDTO["plans"] = [];
  for (const p of rawPlans) {
    // Defensa en profundidad sobre BYPASSRLS: la fila tiene que ser de ESTE paciente.
    if (p.patientId !== patientId) continue;
    const b = balanceOf(p);
    // Un plan cancelado sin plata en juego no aporta nada a un estado de cuenta.
    if (p.status === "CANCELLED" && b.collectedCents + b.pendingCents + b.creditCents + b.inProcessCents + b.overpaidCents === 0) continue;
    // CF6b (C-PSM3 / C-PSM13): lo que se pide de la seña sale de `balanceOf` (min(seña, falta pagar), la misma cuenta que el
    // panel del plan y el link), +0 sentencias: viene de `planMoneyByProgramInTx`. Un plan cancelado no pide seña (la
    // PENDING pasa a WAIVED `plan_closed` en la tx de cancelar, C-PSM11; esto es la defensa si una fila vieja quedara).
    const depositDueCents =
      p.status !== "CANCELLED" && b.deposit?.status === "PENDING" && b.deposit.requestedCents > 0 ? b.deposit.requestedCents : 0;
    plans.push({
      programId: p.id,
      title: p.title,
      sessionWord,
      // `agreedCents` null = plan sin precio pactado (p. ej. lo cubre la OS): a confirmar, no $0.
      agreed: explicitMoney(b.agreedCents),
      collectedCents: b.collectedCents,
      pendingCents: b.pendingCents,
      creditCents: b.creditCents,
      inProcessCents: b.inProcessCents,
      status: p.status,
      // P3: `null` = sin precio pactado (a confirmar), nunca $0.
      dueCents: b.dueCents,
      overpaidCents: b.overpaidCents,
      // Solo si hay algo que pedir: sin seña pendiente, la fila tiene la forma de siempre (ver el tipo).
      ...(depositDueCents > 0 ? { depositDueCents } : {}),
    });
  }

  const looseBookings: PortalAccountDTO["looseBookings"] = loose.map((b) => ({
    id: b.id,
    date: b.scheduledFor.toISOString(),
    serviceName: b.service.name,
    amount: explicitMoney(b.copagoCents),
    paid: looseIsPaid(b),
    inProcess: looseInProcess(b),
    pending: loosePendingCents(b) > 0,
    cancelled: b.status === "CANCELLED" || b.status === "NO_SHOW",
  }));

  const pendingCents =
    plans.reduce((a, p) => a + p.pendingCents, 0) + loose.reduce((a, b) => a + loosePendingCents(b), 0);
  const creditCents = plans.reduce((a, p) => a + p.creditCents, 0);
  const overpaidCents = plans.reduce((a, p) => a + p.overpaidCents, 0);

  return { plans, looseBookings, totals: { pendingCents, creditCents, overpaidCents } };
}

// ── BC3 · Cargos por ausencia del estado de cuenta (C-AUS8, AUS-P) ────────────────────────────────────────────────────

/** Pagados que se siguen mostrando (como el historial de pagos: 12 meses). Los PENDING se muestran siempre: son deuda. */
export const PORTAL_FEES_PAID_DAYS = 365;
/** Tope de cargos listados (un paciente real tiene cero o uno; acota el payload ante datos raros). */
export const PORTAL_FEES_MAX = 20;

/** Un link vivo (ACTIVE/AUTHORIZED) del cargo, lo que necesita `decidePortalFeePayment`. */
export type PortalFeeLiveCharge = { id: string; status: string; idempotencyKey: string | null; amountCents: number; expiresAt: Date };

/**
 * Un cargo de la ficha como lo lee el estado de cuenta. Lleva `practitionerId` y `bookingId` para el server (la cuenta y el
 * lock), pero el DTO del portal NO los copia (`portalFeeOf` en `lib/portal-payments-internal.ts`, allow-list).
 */
export type PortalFeeRow = {
  id: string;
  bookingId: string;
  patientId: string;
  practitionerId: string;
  kind: string;
  status: string;
  paidVia: string | null;
  amountCents: number;
  depositAppliedCents: number;
  createdAt: Date;
  /** Del turno del cargo: el concepto sale de acá (`bookingFeeConcept`, fecha y hora AR, sin servicio). */
  scheduledFor: Date;
  /** «Cobrar por Mercado Pago» de la versión de la regla que generó el cargo. */
  chargeViaMp: boolean;
  /** Hay cuenta ACTIVE que cobraría: la del profesional del cargo o la del consultorio con `useClinicAccount`. */
  accountActive: boolean;
  live: PortalFeeLiveCharge[];
};

type RawFeeRow = Omit<PortalFeeRow, "live"> & { live: { id: string; status: string; idempotencyKey: string | null; amountCents: number; expiresAt: string }[] | null };

/**
 * Los cargos de la ficha para el estado de cuenta: PENDING (siempre) y PAID de los últimos 12 meses, sin los perdonados
 * (perdonar o reactivar no le deja nada que hacer al paciente; un pago reintegrado sale en «Pagos y reintegros»). **Una**
 * sentencia: el turno (fecha), la regla (`chargeViaMp`), la cuenta que cobraría (EXISTS sobre `MpAccount` con la regla del
 * turnero: la del profesional o la del consultorio con `useClinicAccount`) y los links vivos del cargo (JSON).
 *
 * CF6b (C-PSM14, literal del contrato): LEFT JOIN a las DOS reglas con `COALESCE(r."chargeViaMp", pr."chargeViaMp", false)`.
 * El cargo de un turno de plan tiene `planRuleId` (la foto) y `ruleId` NULL (C-PSM9); con el JOIN interno a
 * `AbsenceFeeRule` de BC3 ese cargo no salía en «Cargos» y el paciente no tenía cómo verlo ni pagarlo. La base exige
 * exactamente una de las dos (`BookingFee_rule_source_check`), así que el COALESCE nunca mezcla; el `false` final es la
 * defensa ante una fila sin regla (no se ofrece Mercado Pago). Lo custodia `[CF6-PSM-JG2]`.
 *
 * Canal del caller (`runWithRls(tenantId)` o service): `tenantId` y `patientId` a mano en cada tabla, la única barrera en
 * prod (BYPASSRLS). Sin locks: es lectura; «Pagar» vuelve a decidir con el turno y el cargo bloqueados.
 */
export async function loadPortalFeesInTx(
  tx: DbClient,
  ref: { tenantId: string; patientId: string },
  now: Date = new Date()
): Promise<PortalFeeRow[]> {
  const since = new Date(now.getTime() - PORTAL_FEES_PAID_DAYS * 86_400_000);
  const rows = await tx.$queryRaw<RawFeeRow[]>(Prisma.sql`
    SELECT f."id", f."bookingId", f."patientId", f."practitionerId", f."kind", f."status", f."paidVia",
           f."amountCents", f."depositAppliedCents", f."createdAt", b."scheduledFor",
           COALESCE(r."chargeViaMp", pr."chargeViaMp", false) AS "chargeViaMp",
           EXISTS (SELECT 1 FROM "MpAccount" a
                    WHERE a."tenantId" = f."tenantId" AND a."status" = 'ACTIVE'
                      AND (a."practitionerId" = f."practitionerId"
                           OR (a."practitionerId" IS NULL AND COALESCE(p."useClinicAccount", false)))) AS "accountActive",
           (SELECT json_agg(json_build_object(
                     'id', c."id", 'status', c."status", 'idempotencyKey', c."idempotencyKey", 'amountCents', c."amountCents",
                     'expiresAt', to_char(c."expiresAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ORDER BY c."id")
              FROM "OnlineCharge" c
             WHERE c."tenantId" = f."tenantId" AND c."feeId" = f."id" AND c."status" IN ('ACTIVE', 'AUTHORIZED')) AS "live"
      FROM "BookingFee" f
      JOIN "Booking" b ON b."id" = f."bookingId" AND b."tenantId" = f."tenantId"
      LEFT JOIN "AbsenceFeeRule" r ON r."id" = f."ruleId" AND r."tenantId" = f."tenantId"
      LEFT JOIN "PlanPolicyRule" pr ON pr."id" = f."planRuleId" AND pr."tenantId" = f."tenantId"
      LEFT JOIN "BookingPaymentPolicy" p ON p."tenantId" = f."tenantId"
     WHERE f."tenantId" = ${ref.tenantId} AND f."patientId" = ${ref.patientId}
       AND (f."status" = 'PENDING' OR (f."status" = 'PAID' AND f."createdAt" >= (${since.toISOString()}::timestamptz AT TIME ZONE 'UTC')))
     ORDER BY (f."status" = 'PENDING') DESC, f."createdAt" DESC, f."id" DESC
     LIMIT ${PORTAL_FEES_MAX}`);
  return rows
    // Defensa en profundidad sobre BYPASSRLS: la fila tiene que ser de ESTA ficha.
    .filter((r) => r.patientId === ref.patientId)
    .map((r) => ({
      ...r,
      amountCents: Number(r.amountCents),
      depositAppliedCents: Number(r.depositAppliedCents),
      live: (r.live ?? []).map((c) => ({
        id: c.id,
        status: c.status,
        idempotencyKey: c.idempotencyKey,
        amountCents: Number(c.amountCents),
        expiresAt: new Date(c.expiresAt),
      })),
    }));
}
