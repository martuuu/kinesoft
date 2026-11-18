/**
 * [CF6-PSM-ZF1] Cierre Z de CF6b, fixer de server (ZF1). Los hallazgos de ZA/ZB que se arreglan en `lib/**` y se prueban
 * sin base (`wip-20/cf6b-hallazgos.md` «ZA», «ZB» y «ZF1»):
 *
 * - ZA-1 / ZB-21 (= PSM-U-AG-H2, media): un turno de plan cubierto ENTERO por crédito del plan (la seña cobrada a mano
 *   en efectivo, o un pago del plan por MP) queda `PAID` + `MERCADO_PAGO` sin cobrador (`mark-paid` de
 *   `applyOnlineChargeToBookingInTx`), y `copagoCollectViewFor` decía «Pagado por Mercado Pago». Ahora dice «Pagado con
 *   el plan» (C-PSM6: para el paciente las dos fuentes son lo mismo) y no ofrece deshacer.
 * - ZB-2 (media): `collectCovered` se contradecía con el plan ya pago («ya está pago» / «casi pago… cobrá lo que falta»).
 * - ZB-7, ZB-8, ZB-15, ZB-16 y ZB-20 (bajos de copy / UX de server).
 *
 * Los de base (W2-REV-3, W2-REV-5, ZB-5, ZB-13, ZB-14, ZB-7 por la action) están en las suites de integración de CF6b
 * con el mismo prefijo `[CF6-PSM-ZF1-n]`.
 */
import { describe, expect, it, vi } from "vitest";
// Los módulos `*-internal` importan `lib/session` (React `cache`, solo en el server): se reemplaza por la identidad, como
// `module-segment-guard`. Solo se leen constantes de copy y funciones puras; nada toca la base.
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));
import { copagoCollectViewFor, PLAN_COVERED_LABEL, type CopagoCollectBooking } from "@/lib/booking-collect";
import { PLAN_PAY_COPY } from "@/lib/plan-payment-logic";
import { PLAN_DEPOSIT_COPY } from "@/lib/plan-deposit-types";
import { planPolicySummaryLines } from "@/lib/plan-policy-internal";
import { portalPayErrorMessage } from "@/lib/portal-payments-page-internal";
import { PLAN_ENGINE_COPY } from "@/lib/plans-engine-internal";
import { PLAN_ADOPT_COPY } from "@/lib/plans-adopt-internal";
import { PLAN_DEPOSIT_ACTION_COPY } from "@/lib/plan-deposits-internal";
import { PLAN_DEPOSIT_PANEL_COPY } from "@/lib/plan-payments-staff-types";
import { linkAmountOptions } from "@/lib/payment-link-form";
import type { PaymentLinkSuggestions } from "@/lib/payment-links-types";
import type { PlanPolicyRuleValues } from "@/lib/plan-policy-types";
import { formatARS } from "@/lib/format";

const CUOTA = 10_000_00;

/** Turno de plan como lo deja `mark-paid` tras una asignación del plan que lo cubre entero (escenario de ZA: t1 y t2). */
const covered: CopagoCollectBooking & { pricedByPlan: boolean; onlineDepositCents: number } = {
  paymentStatus: "PAID",
  copagoPaymentMethod: "MERCADO_PAGO",
  copagoCollectedById: null,
  practitionerId: "p1",
  copagoCents: CUOTA,
  status: "CONFIRMED",
  pricedByPlan: true,
  onlineDepositCents: CUOTA,
};

describe("[CF6-PSM-ZF1] cierre Z de CF6b · server", () => {
  it("[CF6-PSM-ZF1-1] ZA-1: un turno de plan cubierto entero por el plan dice «Pagado con el plan» y no ofrece deshacer", () => {
    expect(copagoCollectViewFor(covered, true)).toEqual({ label: "Pagado con el plan", action: null });
    // El drawer de la agenda no trae `copagoCollectedById`: pasa `null` por `po` (paidOnline), que sale de las mismas columnas.
    expect(copagoCollectViewFor({ ...covered, copagoCollectedById: null }, false)).toEqual({ label: "Pagado con el plan", action: null });
    // Una cuota que excede lo asignado (seña en parte + el resto a mano) es un cobro a mano: sigue con su medio y su deshacer.
    expect(
      copagoCollectViewFor({ ...covered, onlineDepositCents: 5_000_00, copagoPaymentMethod: "CASH", copagoCollectedById: "u1" }, true)
    ).toEqual({ label: "Pagado · Efectivo", action: "undo" });
    // En parte por el plan y marcado por MP sin cobrador (no debería pasar, pero no se adivina «con el plan»): el de T5.
    expect(copagoCollectViewFor({ ...covered, onlineDepositCents: 5_000_00 }, true)).toEqual({ label: "Pagado por Mercado Pago", action: null });
    // Un turno SUELTO pagado entero por su cobro FULL (T5): sigue «Pagado por Mercado Pago».
    expect(copagoCollectViewFor({ ...covered, pricedByPlan: false, onlineDepositCents: 0 }, true)).toEqual({
      label: "Pagado por Mercado Pago",
      action: null,
    });
    // Un turno de plan pagado por su propio cobro FULL (las asignaciones no lo cubren): también el de T5.
    expect(copagoCollectViewFor({ ...covered, onlineDepositCents: 0 }, true)).toEqual({ label: "Pagado por Mercado Pago", action: null });
    // Proyección que no trae el cobrador (`undefined`): no se adivina, queda el comportamiento de T3.
    const { copagoCollectedById: _drop, ...noCollector } = covered;
    void _drop;
    expect(copagoCollectViewFor(noCollector, true)).toEqual({ label: "Pagado · Mercado Pago", action: "undo" });
    // Paridad con el rótulo del panel del plan (no se importa `plan-payment-logic` en el chunk de /agenda).
    expect(PLAN_COVERED_LABEL).toBe(PLAN_PAY_COPY.coveredByPlan);
  });

  it("[CF6-PSM-ZF1-2] ZB-2: `collectCovered` es cierto con el plan ya pago y con falta < seña", () => {
    expect(PLAN_DEPOSIT_COPY.collectCovered).toBe(
      "Al plan le falta pagar menos que la seña: perdoná la seña y, si falta algo, cobralo como pago del plan."
    );
  });

  it("[CF6-PSM-ZF1-3] ZB-8: la línea del alta de una seña FIJA dice que no pasa del total del plan; la de % no cambia", () => {
    const base: PlanPolicyRuleValues = {
      depositKind: "FIXED",
      depositFixedCents: 20_000_00,
      depositPercentBps: null,
      feeKind: "NONE",
      feeFixedCents: null,
      feePercentBps: null,
      feeOnNoShow: false,
      feeOnLateCancel: false,
      chargeViaMp: true,
    } as PlanPolicyRuleValues;
    expect(planPolicySummaryLines(base)[0]).toBe(`Seña del plan: ${formatARS(20_000_00)}, sin pasar del total del plan.`);
    expect(planPolicySummaryLines({ ...base, depositKind: "PERCENT", depositFixedCents: null, depositPercentBps: 2000 })[0]).toBe(
      "Seña del plan: el 20 % del total."
    );
  });

  it("[CF6-PSM-ZF1-4] ZB-15: los rechazos de «Pagar la seña» que ve el paciente no usan el copy del equipo", () => {
    expect(portalPayErrorMessage("sena-no-account")).toBe("Este consultorio no cobra la seña online por ahora: la pagás en el consultorio.");
    expect(portalPayErrorMessage("sena-policy-off")).toBe("La seña de este plan se paga en el consultorio.");
    expect(portalPayErrorMessage("sena-no-online")).toBe("La seña de este plan se paga en el consultorio.");
    // El resto sigue (el equipo usa `PLAN_DEPOSIT_COPY.block` sin cambios).
    expect(portalPayErrorMessage("sena-in-flight")).toBe(PLAN_DEPOSIT_COPY.block["in-flight"]);
    expect(PLAN_DEPOSIT_COPY.block["no-account"]).toBe("No hay una cuenta de Mercado Pago conectada para cobrar este plan.");
  });

  it("[CF6-PSM-ZF1-5] ZB-16: copy de server («finalizado», sujeto y orden reales, el panel ya se relee solo)", () => {
    expect(PLAN_ENGINE_COPY.applyRuleClosed).toBe("El plan está cancelado o finalizado: no se le aplica el cargo por ausencia.");
    expect(PLAN_ADOPT_COPY.removeWithFee).toBe(
      "Este turno tiene un cargo por ausencia: para sacarlo del plan, perdoná el cargo (si ya está cobrado, anulá antes el cobro)."
    );
    expect(PLAN_DEPOSIT_ACTION_COPY.stale).toBe("La seña cambió mientras la mirabas: ya actualizamos el panel.");
    expect(PLAN_DEPOSIT_ACTION_COPY.notFound).toBe("No encontramos esa seña: ya actualizamos el panel.");
  });

  it("[CF6-PSM-ZF1-6] ZB-7: un turno de plan (`canDeposit: false`) no ofrece «Otro monto»; sin el campo, como antes", () => {
    const s: PaymentLinkSuggestions = {
      remainingCents: CUOTA,
      totalCents: CUOTA,
      depositPaidCents: 0,
      canTotal: true,
      accountKind: "PRACTITIONER",
      blocked: null,
    };
    expect(linkAmountOptions(s).map((o) => o.key)).toEqual(["TOTAL", "OTHER"]);
    expect(linkAmountOptions({ ...s, canDeposit: true }).map((o) => o.key)).toEqual(["TOTAL", "OTHER"]);
    expect(linkAmountOptions({ ...s, canDeposit: false }).map((o) => o.key)).toEqual(["TOTAL"]);
  });

  it("[CF6-PSM-ZF1-7] ZB-20: «Cargos por ausencia pendientes» dice dónde se cobran", () => {
    expect(PLAN_DEPOSIT_PANEL_COPY.feesOwed("$ 5.000")).toBe("Cargos por ausencia pendientes: $ 5.000. Se cobran desde el turno, en la agenda.");
  });
});
