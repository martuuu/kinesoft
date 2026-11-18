import "server-only";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { auditInTx } from "@/lib/audit";
import { mpConnectMode } from "@/lib/env";
import { logger } from "@/lib/logger";
import { resolveChargeAccount } from "@/lib/mp-connect/accounts-internal";
import { expirePreferencesBestEffort } from "@/lib/mp-connect/account-client";
import { effectiveBookingSql } from "@/lib/online-charge-effective-sql";
import { ONLINE_PAYMENTS_AUDIT } from "@/lib/online-payments-types";
import { openPaymentLinkPreference } from "@/lib/payment-links-internal";
import { withTxConflictRetry } from "@/lib/plan-lock";
import {
  canPayPlan,
  effectivePlanPaymentMode,
  PLAN_PAY_COPY,
  type PlanNotPayableDetail,
  type PlanPayBlock,
  type PlanPaymentMode,
  type PlanProgramStatus,
} from "@/lib/plan-payment-logic";
import { canPayPlanDeposit } from "@/lib/plan-deposit-logic";
import { PLAN_DEPOSIT_COPY, type PlanDepositPayBlock } from "@/lib/plan-deposit-types";
import {
  createPlanDepositLinkInTx,
  createPlanPaymentLinkInTx,
  pricingOfProgram,
  type PlanDepositLinkBlocked,
  type PlanLinkBlocked,
} from "@/lib/plan-payments-internal";
import { requirePortalPatient, type PortalPatientRef } from "@/lib/portal-identity-internal";
import { portalSectionsFor } from "@/lib/portal-nav";
import {
  HISTORY_SELECT,
  historyOf,
  loadPortalPayments,
  PAY_RATE,
  portalPayFailureCopy,
  PORTAL_FEE_SERVER_COPY,
  PORTAL_PAY_SERVER_COPY,
  portalFeePayFailureCopy,
  startPortalBookingPayment,
  startPortalFeePayment,
  type PortalFeePayFailure,
  type PortalPayFailure,
  type PortalPaymentsDTO,
} from "@/lib/portal-payments-internal";
import { PORTAL_FEE_COPY, PORTAL_PAY_COPY } from "@/lib/portal-payments-logic";
import { rateLimit } from "@/lib/rate-limit";
import { runWithRls } from "@/lib/rls";
import type { PayChoice } from "@/components/portal/payments/payments-logic";

/**
 * [PP-UI-PAY] Server de la pestaña «Pagos» del consultorio (plan §33 §5.1 y §5.3 C-PP-M1 / C-PP-M5; P2, P3, P6;
 * D-PP-14, D-PP-18; H-PPB-5). Lo que suma a PAY (W2) y PLANPAY-a (W2):
 *
 *   - **«Pagar el plan»** desde el portal: nadie lo había cableado (PAY dejó la firma de `createPlanPaymentLinkInTx` con
 *     `via: "portal"` y PLANPAY-a el núcleo). `startPortalPlanPayment` es el molde de `startPortalBookingPayment`
 *     (identidad → zod → rate limit → tx → después del commit vencer lo anulado y abrir la preferencia) con el núcleo de
 *     PLANPAY-a, que decide el monto bajo los locks de §6 (lo que falta del pactado, tope $ 1.000.000) y el modo (P6:
 *     `via: "portal"` exige TOTAL o BOTH).
 *   - **La oferta** que pinta la tarjeta del plan (`loadPortalPlanPayOffers`): la MISMA decisión pura (`canPayPlan`) con
 *     las mismas entradas que el núcleo, sin lock ni escritura. `dueCents` es el del estado de cuenta (`balanceOf` con
 *     `money: true`, la fórmula única de K-PAY-2 / H-PPA-4): el POST lo vuelve a calcular bajo lock y, si cambió, cobra
 *     el monto nuevo o rechaza (nunca el del cliente: el form no lleva montos).
 *
 * Identidad (C-PP1, PP-W2-FIX literal): SOLO `requirePortalPatient(slug)`; el `programId` del form se cruza con el par
 * (tenantId, patientId) del vínculo ANTES de llamar al núcleo (que filtra solo por tenant: lo pensó para el staff, que
 * ya pasó `gatePlanInTx`). Un plan ajeno responde igual que uno inexistente.
 *
 * C-PP6: logs con ids y `reason`; el concepto del cobro es `PLAN_CHARGE_CONCEPT` («Saldo del plan»), sin el título.
 */

type Tx = Prisma.TransactionClient;

// ── Oferta «Pagar el plan» ──────────────────────────────────────────────────────────────────────────────────────────

/** El plan como lo trae el estado de cuenta (P3): lo que la oferta necesita de él (CF6b: y lo que se pide de la seña). */
export type PortalPlanStatementInput = Pick<PortalPaymentsDTO["account"]["plans"][number], "programId" | "status" | "dueCents"> & {
  depositDueCents?: number;
};

/**
 * CF6b (C-PSM5 / C-PSM13): la fila «Seña del plan» de Pagos. `amountCents` = lo que se pide (min(seña, falta pagar), del
 * estado de cuenta); `pay` = «Pagar la seña» (`online`) si `canPayPlanDeposit` (vía portal) acepta AHORA, o «Se paga en el
 * consultorio» (`clinic`) si no. La UI arma los textos con `PLAN_DEPOSIT_COPY` (`row`, `pay`, `payAtClinic`).
 * ZB-14 (= PSM-PORT-D2, cierre Z): `in-flight` = hay un pago del plan en proceso en Mercado Pago; si se acredita, salda
 * la seña (C-PSM5), así que «Se paga en el consultorio» no era cierto. La UI que no lo conoce cae en la rama de `clinic`.
 */
export type PortalPlanDepositOffer = { amountCents: number; pay: "online" | "clinic" | "in-flight" };

export type PortalPlanPayOffer = {
  programId: string;
  /** Modo efectivo del plan (override del plan ?? el del consultorio ?? PER_BOOKING). */
  mode: PlanPaymentMode;
  /**
   * - `payable`: «Pagar el plan» con el monto que el server cobraría AHORA (`capped` = más de $ 1.000.000: el resto
   *   después);
   * - `blocked`: el plan debe y el modo lo ofrece, pero hoy no se puede (en proceso, sin cuenta, MP apagado): la tarjeta
   *   dice por qué;
   * - `none`: nada que ofrecer (PAUSED/CANCELLED, sin deuda, sin precio, o el modo es por turno: P2).
   */
  pay:
    | { kind: "payable"; amountCents: number; capped: boolean }
    | { kind: "blocked"; reason: Exclude<PlanPayBlock, "not-payable" | "mode" | "nothing-due">; message: string }
    | { kind: "none" };
  /**
   * CF6b (C-PSM13): la seña PENDING del plan («Seña del plan»). La clave viaja SOLO si hay algo que pedir: sin seña
   * pendiente la oferta tiene la forma de siempre (los tests de PP-UI-PAY afirman la forma exacta con `toEqual`, y los
   * fixtures de render la arman sin la clave). Ausente = nada que mostrar.
   */
  deposit?: PortalPlanDepositOffer;
};

/** P2: solo ACTIVE o COMPLETED con «Falta pagar» > 0 piden la lectura de la oferta (0 sentencias para el resto). */
function wantsOffer(p: PortalPlanStatementInput): boolean {
  return (p.status === "ACTIVE" || p.status === "COMPLETED") && p.dueCents != null && p.dueCents > 0;
}

/** CF6b: un plan con seña pendiente que pedir también lee la oferta (la de la seña), aunque el plan esté en pausa. */
function wantsDeposit(p: PortalPlanStatementInput): boolean {
  return (p.depositDueCents ?? 0) > 0;
}

/**
 * Oferta de cada plan del estado de cuenta (H-PPB-5). Sentencias: 0 sin planes con deuda; si no, 1 (planes) + 1
 * (política) + 1 por profesional (cuenta) + 1 por plan (en proceso). Un paciente real tiene uno o dos planes.
 *
 * CF6b (C-PSM5 / C-PSM13): la seña PENDING del plan sale en la misma oferta (`deposit`), con la MISMA decisión pura que el
 * link (`canPayPlanDeposit` con `via: "portal"`: MP prendido, cuenta ACTIVE, política ≠ OFF y `chargeViaMp` de la foto, sin
 * mirar `planPaymentMode`, D-CF6-B15). Cuesta +1 sentencia (la foto, `chargeViaMp`) SOLO si algún plan pide seña; sin seña
 * pendiente, lo de siempre. «Pagar la seña» vuelve a decidir bajo los locks del plan (`startPortalPlanDepositPayment`).
 *
 * `surfacesOpen === false` (consultorio suspendido o de baja, BO2-D) → nada se ofrece: como el núcleo (`mp-off`).
 */
export async function loadPortalPlanPayOffers(
  ref: Pick<PortalPatientRef, "tenantId" | "patientId" | "surfacesOpen">,
  plans: readonly PortalPlanStatementInput[]
): Promise<Record<string, PortalPlanPayOffer>> {
  const out: Record<string, PortalPlanPayOffer> = {};
  const wanted = plans.filter((p) => wantsOffer(p) || wantsDeposit(p));
  if (wanted.length === 0) {
    for (const p of plans) out[p.programId] = { programId: p.programId, mode: "PER_BOOKING", pay: { kind: "none" } };
    return out;
  }
  const { tenantId, patientId } = ref;
  const ids = wanted.map((p) => p.programId);

  const { programs, policy, inFlight, ruleChargeViaMp } = await runWithRls(tenantId, async (tx) => {
    const programs = await tx.treatmentProgram.findMany({
      // Defensa en profundidad sobre BYPASSRLS: del consultorio Y de esta ficha.
      where: { tenantId, patientId, id: { in: ids } },
      select: {
        id: true,
        status: true,
        archivedAt: true,
        practitionerId: true,
        paymentMode: true,
        pricingMode: true,
        pricePerSessionCents: true,
        totalPriceCents: true,
        // CF6b: la foto (C-PSM2), para `chargeViaMp` de la seña. Columna de la misma lectura.
        planRuleId: true,
      },
    });
    // CF6b (C-PSM5): `chargeViaMp` de la foto de los planes que piden seña, en UNA sentencia (0 si ninguno pide).
    const depositPlanIds = new Set(wanted.filter(wantsDeposit).map((p) => p.programId));
    const ruleIds = [...new Set(programs.filter((p) => depositPlanIds.has(p.id) && p.planRuleId).map((p) => p.planRuleId as string))];
    const ruleChargeViaMp = new Map<string, boolean>();
    if (ruleIds.length > 0) {
      const rules = await tx.planPolicyRule.findMany({ where: { tenantId, id: { in: ruleIds } }, select: { id: true, chargeViaMp: true } });
      for (const r of rules) ruleChargeViaMp.set(r.id, r.chargeViaMp);
    }
    const policy = await tx.bookingPaymentPolicy.findUnique({
      where: { tenantId },
      select: { mode: true, useClinicAccount: true, planPaymentMode: true },
    });
    const inFlight = new Set<string>();
    // Misma regla que el núcleo (§2.2): un pago del plan o un cobro de un turno del plan AUTHORIZED.
    for (const p of programs) {
      const [r] = await tx.$queryRaw<{ inFlight: boolean }[]>`
        SELECT EXISTS (
          SELECT 1 FROM "OnlineCharge" c
           WHERE c."tenantId" = ${tenantId} AND c."status" = 'AUTHORIZED'
             AND (c."programId" = ${p.id}
                  OR EXISTS (SELECT 1 FROM "Booking" b WHERE b."tenantId" = ${tenantId} AND b."programId" = ${p.id}
                               AND ${effectiveBookingSql("c", Prisma.sql`b."id"`)}))) AS "inFlight"`;
      if (r?.inFlight) inFlight.add(p.id);
    }
    return { programs, policy, inFlight, ruleChargeViaMp };
  });

  // Cuenta que cobraría (la del responsable o la del consultorio con `useClinicAccount`), una por profesional.
  const accounts = new Map<string, boolean>();
  for (const pid of new Set(programs.map((p) => p.practitionerId).filter((x): x is string => !!x))) {
    const acc = await resolveChargeAccount({ tenantId, practitionerId: pid, useClinicAccount: policy?.useClinicAccount ?? false });
    accounts.set(pid, !!acc && acc.status === "ACTIVE");
  }
  // Fila 40: el portal cobra como el turnero (política OFF o sin fila = no se cobra online desde el portal).
  const portalPolicyOff = !policy || policy.mode === "OFF";
  const open = ref.surfacesOpen !== false;

  const byId = new Map(programs.map((p) => [p.id, p]));
  const connectMode = open ? mpConnectMode() : "off";
  for (const p of plans) {
    const row = byId.get(p.programId);
    // CF6b (C-PSM13): la fila «Seña del plan». Con la seña pendiente la fila sale SIEMPRE (el paciente la debe): con
    // «Pagar la seña» si el portal la puede cobrar ahora, o «Se paga en el consultorio» si no (sin MP, sin cuenta, política
    // OFF, la foto no cobra por MP, plan en pausa o un pago del plan en proceso: decisión de sesión PSM-PORT-D2). El monto
    // es el del estado de cuenta (min(seña, falta pagar)); como ya es ≤ «Falta pagar», pasarlo como monto de la seña da la
    // misma cifra que `planDepositRequestedCents` con la fila real. El POST la vuelve a decidir bajo lock.
    let deposit: PortalPlanDepositOffer | null = null;
    if (row && wantsDeposit(p)) {
      const asked = p.depositDueCents as number;
      const d = canPayPlanDeposit({
        via: "portal",
        connectMode,
        accountActive: !!row.practitionerId && accounts.get(row.practitionerId) === true,
        policyMode: policy?.mode ?? null,
        ruleChargeViaMp: row.planRuleId ? ruleChargeViaMp.get(row.planRuleId) === true : false,
        program: {
          status: row.status as PlanProgramStatus,
          archived: row.archivedAt != null,
          hasPrice: pricingOfProgram(row) != null,
          practitionerId: row.practitionerId,
        },
        deposit: { status: "PENDING", amountCents: asked },
        dueCents: p.dueCents,
        inFlight: inFlight.has(row.id),
      });
      deposit = d.ok
        ? { amountCents: d.amountCents, pay: "online" }
        : { amountCents: asked, pay: d.reason === "in-flight" ? "in-flight" : "clinic" };
    }
    if (!row || !wantsOffer(p)) {
      out[p.programId] = {
        programId: p.programId,
        mode: effectivePlanPaymentMode(policy?.planPaymentMode, row?.paymentMode ?? null),
        pay: { kind: "none" },
        ...(deposit ? { deposit } : {}),
      };
      continue;
    }
    const mode = effectivePlanPaymentMode(policy?.planPaymentMode, row.paymentMode);
    const d = canPayPlan({
      via: "portal",
      connectMode,
      accountActive: !!row.practitionerId && accounts.get(row.practitionerId) === true && !portalPolicyOff,
      program: {
        status: row.status as PlanProgramStatus,
        archived: row.archivedAt != null,
        hasPrice: pricingOfProgram(row) != null,
        practitionerId: row.practitionerId,
      },
      mode,
      dueCents: p.dueCents,
      inFlight: inFlight.has(row.id),
    });
    let pay: PortalPlanPayOffer["pay"];
    if (d.ok) pay = { kind: "payable", amountCents: d.amountCents, capped: d.capped };
    else if (d.reason === "not-payable" || d.reason === "mode" || d.reason === "nothing-due") pay = { kind: "none" };
    else pay = { kind: "blocked", reason: d.reason, message: PLAN_PAY_COPY.block[d.reason] };
    out[p.programId] = { programId: p.programId, mode, pay, ...(deposit ? { deposit } : {}) };
  }
  return out;
}

// ── Página ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export type PortalPaymentsPageDTO = {
  payments: PortalPaymentsDTO;
  offers: Record<string, PortalPlanPayOffer>;
  /** bookingId → programId de los turnos de plan de «Para pagar» (la hoja del modo «Ambos», D-PP-18). */
  planOfBooking: Record<string, string>;
};

/**
 * Entrada de la page `/portal/c/<slug>/pagos`. null → 404 (como un consultorio ajeno). La identidad se resuelve UNA vez
 * y la usan las tres lecturas (estado de cuenta + «Para pagar» + historial de PAY; oferta del plan; turnos de plan).
 */
export async function getPortalPaymentsPage(slug: string, now: Date = new Date()): Promise<PortalPaymentsPageDTO | null> {
  const ref = await requirePortalPatient(slug);
  if (!ref) return null;
  return loadPortalPaymentsPage(ref, now);
}

export async function loadPortalPaymentsPage(
  ref: Pick<PortalPatientRef, "tenantId" | "patientId" | "userId" | "modules" | "tenant" | "surfacesOpen">,
  now: Date = new Date()
): Promise<PortalPaymentsPageDTO> {
  const payments = await loadPortalPayments(ref, now);
  const planBookingIds = payments.payable.filter((p) => p.isPlan).map((p) => p.bookingId);
  const [offers, planRows] = await Promise.all([
    loadPortalPlanPayOffers(ref, payments.account.plans),
    planBookingIds.length === 0
      ? Promise.resolve([] as { id: string; programId: string | null }[])
      : runWithRls(ref.tenantId, (tx) =>
          tx.booking.findMany({
            where: { tenantId: ref.tenantId, patientId: ref.patientId, id: { in: planBookingIds } },
            select: { id: true, programId: true },
          })
        ),
  ]);
  const planOfBooking: Record<string, string> = {};
  for (const r of planRows) if (r.programId) planOfBooking[r.id] = r.programId;
  return { payments, offers, planOfBooking };
}

// ── Comprobante ─────────────────────────────────────────────────────────────────────────────────────────────────────

export type PortalPaymentReceiptDTO = PortalPaymentsDTO["history"][number];

/**
 * Un cobro del historial de ESTA ficha (`pagos/<id>`), con la misma proyección que la lista (`historyOf`). Solo
 * PAID / REFUNDED / AUTHORIZED (lo que lista el historial): un link vivo o anulado no tiene comprobante. Un id ajeno,
 * de otra ficha o de otro consultorio → null (404).
 */
export async function getPortalPaymentReceipt(slug: string, chargeId: string): Promise<PortalPaymentReceiptDTO | null> {
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(chargeId)) return null;
  const ref = await requirePortalPatient(slug);
  if (!ref) return null;
  const row = await runWithRls(ref.tenantId, (tx) =>
    tx.onlineCharge.findFirst({
      where: { id: chargeId, tenantId: ref.tenantId, patientId: ref.patientId, status: { in: ["PAID", "REFUNDED", "AUTHORIZED"] } },
      select: HISTORY_SELECT,
    })
  );
  return row ? historyOf(row) : null;
}

// ── Iniciar el pago (form POST de la hoja) ──────────────────────────────────────────────────────────────────────────

export type PortalPlanPayFailure =
  | Exclude<PlanLinkBlocked["reason"], "account-gate">
  | "invalid"
  | "rate-limited"
  | "closed"
  | "preference-failed"
  | "busy";

/**
 * CF6b (C-PSM5): por qué no sale «Pagar la seña». Los motivos de `canPayPlanDeposit` (salvo `not-payable`, que va como
 * `plan-not-payable-<detalle>`, el mismo copy que el plan) y los del POST.
 */
export type PortalPlanDepositPayFailure =
  | Exclude<PlanDepositPayBlock, "not-payable">
  | "not-found"
  | "invalid"
  | "rate-limited"
  | "closed"
  | "preference-failed"
  | "busy";

/**
 * Código del `?error=` (sin PHI): el de PAY tal cual, `plan-<motivo>` / `plan-not-payable-<detalle>`, `fee-<motivo>`
 * (BC3, «Pagar» un cargo por ausencia, C-AUS8) o `sena-<motivo>` (CF6b, «Pagar la seña», C-PSM5).
 */
export type PortalPayErrorCode =
  | PortalPayFailure
  | `plan-${PortalPlanPayFailure}`
  | `plan-not-payable-${PlanNotPayableDetail}`
  | `fee-${PortalFeePayFailure}`
  | `sena-${PortalPlanDepositPayFailure}`;

export type StartPortalPaymentResult = { ok: true; checkoutUrl: string } | { ok: false; code: PortalPayErrorCode };

const PlanStartSchema = z.object({
  programId: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
  sheetUuid: z.string().uuid(),
});

const PLAN_SERVER_COPY = {
  "not-found": "Plan no encontrado.",
  invalid: PORTAL_PAY_SERVER_COPY.invalid,
  "rate-limited": PORTAL_PAY_SERVER_COPY["rate-limited"],
  closed: PORTAL_PAY_SERVER_COPY.closed,
  "preference-failed": PORTAL_PAY_SERVER_COPY["preference-failed"],
  busy: "Hay otro pago de este plan en marcha. Esperá un momento y volvé a intentarlo.",
} as const;

/** Clave PROPIA del objeto: `in` daría true con «constructor» o «__proto__» y pintaría una función como copy. */
const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** El copy de un `?error=` conocido; null = código desconocido (se ignora: no se pinta texto que venga de la URL). */
export function portalPayErrorMessage(code: string | null | undefined): string | null {
  if (typeof code !== "string" || code.length === 0 || code.length > 60) return null;
  if (code.startsWith("fee-")) {
    const r = code.slice("fee-".length);
    return own(PORTAL_FEE_SERVER_COPY, r) || own(PORTAL_FEE_COPY.unavailable, r) ? portalFeePayFailureCopy(r as PortalFeePayFailure) : null;
  }
  if (code.startsWith("sena-")) {
    // CF6b: el copy de «Pagar la seña» (los motivos de la decisión, de `PLAN_DEPOSIT_COPY.block`; los del POST, los del plan).
    const r = code.slice("sena-".length);
    if (r === "not-payable") return null;
    // ZB-15 (= PSM-PORT-D5): lo ve el PACIENTE; `PLAN_DEPOSIT_COPY.block` es del equipo (jerga de la cuenta de MP, y
    // «Se paga en el consultorio» sin punto es el rótulo de la fila, no un mensaje de error).
    if (r === "no-account") return "Este consultorio no cobra la seña online por ahora: la pagás en el consultorio.";
    if (r === "policy-off" || r === "no-online") return "La seña de este plan se paga en el consultorio.";
    if (own(PLAN_DEPOSIT_COPY.block, r)) return PLAN_DEPOSIT_COPY.block[r as PlanDepositPayBlock];
    if (own(PLAN_SERVER_COPY, r)) return PLAN_SERVER_COPY[r as keyof typeof PLAN_SERVER_COPY];
    return null;
  }
  if (code.startsWith("plan-not-payable-")) {
    const detail = code.slice("plan-not-payable-".length);
    return own(PLAN_PAY_COPY.notPayable, detail) ? PLAN_PAY_COPY.notPayable[detail as PlanNotPayableDetail] : null;
  }
  if (code.startsWith("plan-")) {
    const r = code.slice("plan-".length);
    if (own(PLAN_SERVER_COPY, r)) return PLAN_SERVER_COPY[r as keyof typeof PLAN_SERVER_COPY];
    if (own(PLAN_PAY_COPY.block, r)) return PLAN_PAY_COPY.block[r as keyof typeof PLAN_PAY_COPY.block];
    return null;
  }
  if (own(PORTAL_PAY_SERVER_COPY, code) || own(PORTAL_PAY_COPY.unavailable, code)) return portalPayFailureCopy(code as PortalPayFailure);
  return null;
}

/**
 * «Pagar el plan» desde el portal (C-PP-M5, P2, P6). Molde de `startPortalBookingPayment`; el núcleo es el de PLANPAY-a.
 *
 * Orden: zod → `requirePortalPatient(slug)` (y el módulo `planes`: sin él el portal no muestra planes) → rate limit por
 * ficha (el MISMO cupo que pagar un turno) → tx: el plan tiene que ser de ESTA ficha → `createPlanPaymentLinkInTx`
 * (`via: "portal"`, creador = el usuario del paciente, `sheetUuid` = la hoja: replay = el mismo cobro) → audit solo si
 * creó → DESPUÉS del commit: vencer lo anulado (M2) y abrir la preferencia.
 */
export async function startPortalPlanPayment(
  slug: string,
  raw: { programId: string; sheetUuid: string },
  now: Date = new Date()
): Promise<StartPortalPaymentResult> {
  return startPortalPlanLink(slug, raw, now, "plan");
}

/**
 * CF6b (C-PSM5) «Pagar la seña» desde el portal. El MISMO camino que «Pagar el plan» (identidad, módulo, cupo, el plan de
 * ESTA ficha, replay por la hoja, vencer lo anulado y abrir la preferencia DESPUÉS del commit), con el núcleo de la seña
 * (`createPlanDepositLinkInTx`): monto = min(seña, falta pagar) decidido bajo los locks del plan (C-PSM12), concepto «Seña
 * del plan» (sin título ni servicio, C-PSM13), y la regla del portal de C-PSM5 (MP prendido, cuenta ACTIVE, política ≠ OFF
 * y `chargeViaMp` de la foto, sin mirar `planPaymentMode`). Audit `paymentLinkCreate` con `purpose: "deposit"`, solo ids
 * y centavos. Errores: `sena-<motivo>` (o `plan-not-payable-<detalle>`, el mismo copy que el plan).
 */
export async function startPortalPlanDepositPayment(
  slug: string,
  raw: { programId: string; sheetUuid: string },
  now: Date = new Date()
): Promise<StartPortalPaymentResult> {
  return startPortalPlanLink(slug, raw, now, "deposit");
}

type PlanLinkOutcome =
  | { kind: "blocked"; reason: "not-found" }
  | PlanLinkBlocked
  | PlanDepositLinkBlocked
  | { kind: "ok"; r: Extract<Awaited<ReturnType<typeof createPlanPaymentLinkInTx>>, { kind: "ok" }>; status: string | null };

async function startPortalPlanLink(
  slug: string,
  raw: { programId: string; sheetUuid: string },
  now: Date,
  purpose: "plan" | "deposit"
): Promise<StartPortalPaymentResult> {
  const fail = (
    r: PortalPlanPayFailure | PortalPlanDepositPayFailure | `not-payable-${PlanNotPayableDetail}`
  ): StartPortalPaymentResult =>
    // `not-payable` lleva el mismo copy en los dos (`PLAN_PAY_COPY.notPayable`); el resto de la seña va con `sena-`.
    ({ ok: false, code: (purpose === "deposit" && !r.startsWith("not-payable-") ? `sena-${r}` : `plan-${r}`) as PortalPayErrorCode });
  const parsed = PlanStartSchema.safeParse(raw);
  if (!parsed.success) return fail("invalid");
  const { programId, sheetUuid } = parsed.data;

  const ref = await requirePortalPatient(slug);
  if (!ref || !portalSectionsFor(ref.modules).has("plan")) return fail("not-found");
  const { tenantId, patientId, userId } = ref;

  const rl = await rateLimit(`portal-pay:${tenantId}:${patientId}`, PAY_RATE);
  if (!rl.ok) return fail("rate-limited");

  const run = () =>
    runWithRls(tenantId, async (tx: Tx): Promise<PlanLinkOutcome> => {
      const own = await tx.treatmentProgram.findFirst({ where: { id: programId, tenantId, patientId }, select: { id: true } });
      if (!own) return { kind: "blocked" as const, reason: "not-found" as const };
      const linkInput = { tenantId, programId, via: "portal" as const, createdByUserId: userId, sheetUuid, now };
      const r = purpose === "deposit" ? await createPlanDepositLinkInTx(tx, linkInput) : await createPlanPaymentLinkInTx(tx, linkInput);
      if (r.kind === "blocked") return r;
      if (!r.replay && !r.reused) {
        // Audit sin concepto ni token (C-PP6 / C-PSM13), como el del staff y el del turno desde el portal.
        await auditInTx(tx, {
          tenantId,
          actorId: userId,
          action: ONLINE_PAYMENTS_AUDIT.paymentLinkCreate,
          entity: "OnlineCharge",
          entityId: r.chargeId,
          payload: {
            via: "portal",
            purpose,
            kind: "FREE",
            amountCents: r.amountCents,
            programId,
            patientId,
            accountKind: r.accountKind,
            capped: r.capped,
            replacedChargeIds: r.cancelledChargeIds,
          },
        });
      }
      // El replay devuelve la fila de la hoja sin mirar su estado: si ya se pagó, venció o se anuló, no hay checkout.
      const status = r.replay
        ? (await tx.onlineCharge.findFirst({ where: { id: r.chargeId, tenantId }, select: { status: true } }))?.status ?? null
        : "ACTIVE";
      return { kind: "ok" as const, r, status };
    });

  let outcome: PlanLinkOutcome;
  try {
    outcome = await withTxConflictRetry(run);
  } catch (e) {
    // Doble envío de la MISMA hoja a la vez: el segundo espera el lock del paciente y ve la fila del primero en el
    // replay, así que esto casi no pasa. Si pasa (P2002 de la key), se reintenta una vez: el replay la encuentra. Si el
    // P2002 vino del único «un pago del plan vivo» (otra hoja ganó), el reintento ve ese link y decide con él.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      try {
        outcome = await withTxConflictRetry(run);
      } catch (e2) {
        if (e2 instanceof Prisma.PrismaClientKnownRequestError && e2.code === "P2002") return fail("busy");
        throw e2;
      }
    } else {
      throw e;
    }
  }

  if (outcome.kind === "blocked") {
    logger.info(purpose === "deposit" ? "portal.plan_deposit_pay.rejected" : "portal.plan_pay.rejected", {
      tenantId,
      programId,
      reason: outcome.reason,
      ...(outcome.reason === "deposit" ? { block: outcome.block } : {}),
    });
    if (outcome.reason === "not-payable") return fail(`not-payable-${outcome.detail}`);
    if (outcome.reason === "deposit") return fail(outcome.block);
    // `account-gate` es solo del staff (delegación): el portal no pasa `gate`. Si apareciera, es «sin cuenta».
    return fail(outcome.reason === "account-gate" ? "no-account" : outcome.reason);
  }
  const { r, status } = outcome;
  // M2 (literal): después del commit, vencer las preferencias de lo anulado (el pago del plan reemplazado y los links
  // de los turnos del plan, §2.2).
  if (r.cancelledChargeIds.length > 0) {
    await expirePreferencesBestEffort(tenantId, r.cancelledChargeIds).catch((err: unknown) =>
      logger.warn("portal.plan_pay.expire_failed", { tenantId, err: err instanceof Error ? err.name : "unknown" })
    );
  }
  if (status !== "ACTIVE") return fail("closed");
  const pref = await openPaymentLinkPreference({ tenantId, chargeId: r.chargeId });
  if (!pref.ok) return fail("preference-failed");
  return { ok: true, checkoutUrl: pref.checkoutUrl };
}

/**
 * La elección del POST: la de la hoja (`PayChoice`, `components/portal/payments/payments-logic.ts`), con «Pagar la seña» (`sena:<programId>`, CF6b) incluida.
 */
export type PortalPayChoice = PayChoice;

/**
 * Lo que hace el POST de la hoja con la elección ya parseada: el turno va al núcleo de PAY (C-PP-M1), el plan al de
 * arriba y el cargo por ausencia al de AUS-P (`startPortalFeePayment`). El monto NUNCA viene del form.
 */
export async function startPortalPayment(
  slug: string,
  choice: PortalPayChoice,
  sheetUuid: string,
  now: Date = new Date()
): Promise<StartPortalPaymentResult> {
  if (choice.kind === "plan") return startPortalPlanPayment(slug, { programId: choice.programId, sheetUuid }, now);
  // CF6b (C-PSM5): «Pagar la seña» de la fila «Seña del plan».
  if (choice.kind === "deposit") return startPortalPlanDepositPayment(slug, { programId: choice.programId, sheetUuid }, now);
  // BC3 (C-AUS8, handoff AUS-P → AUS-U4): «Pagar» un cargo de «Cargos». El núcleo decide el monto bajo los locks de C-AUS6.
  if (choice.kind === "fee") {
    const r = await startPortalFeePayment(slug, { feeId: choice.feeId, sheetUuid }, now);
    return r.ok ? { ok: true, checkoutUrl: r.checkoutUrl } : { ok: false, code: `fee-${r.reason}` };
  }
  const r = await startPortalBookingPayment({ kind: "patient", slug }, { bookingId: choice.bookingId, purpose: choice.purpose, sheetUuid }, now);
  return r.ok ? { ok: true, checkoutUrl: r.checkoutUrl } : { ok: false, code: r.reason };
}

