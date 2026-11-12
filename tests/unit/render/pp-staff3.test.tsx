/**
 * [PP-STAFF3] Pago del plan en el staff (C-PP-M5; plan §33 §5.5 W4). Render estático (`renderToStaticMarkup`) de los
 * componentes REALES y los helpers puros que deciden el copy; se mockean solo las server actions (red) y el router.
 *
 *   U1  modo del plan: los rótulos son los de Configuración (paridad con `PLAN_PAYMENT_MODE_COPY`) y el campo ofrece
 *       «Como el consultorio» + los 3.
 *   U2  D7 al cancelar el plan (H-PPB-2, P7 / P7-a): «se cancelan igual», la elección vale para todos; pausar no cambia.
 *   U3  Caja (H-PPB-1): «A transferir a», «A recibir de», «Pago del plan (cuenta del consultorio)», fila «Consultorio»
 *       y las líneas del plan por fila y en el total.
 *   U4  Cobros: «Reintegrar» de un pago del plan consumido sale deshabilitado y explicado (107), sin pedir la 2FA; el
 *       pago del plan no ofrece «Imputar»; `portalRefundOpen` tampoco (W2-FIX); «Ver turnos cubiertos».
 *   U5  detalle del plan: P3 «Pactado / Pagado / Falta pagar» (+ «Saldo a favor» solo si > 0), turnos cubiertos y cuándo
 *       se ofrece el link (P6).
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  usePathname: () => "/cobros",
  useSearchParams: () => new URLSearchParams(),
  redirect: () => {
    throw new Error("NEXT_REDIRECT");
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("@/lib/plan-payments", () => ({
  createPlanPaymentLink: async () => ({ ok: false, error: "x" }),
  applyPlanCredit: async () => ({ ok: false, error: "x" }),
}));
vi.mock("@/lib/plans-lifecycle", () => ({
  previewPlanStatusChange: async () => ({ ok: false, error: "x" }),
  changePlanStatus: async () => ({ ok: false, error: "x" }),
  updatePlanDetails: async () => ({ ok: false, error: "x" }),
  archivePlan: async () => ({ ok: false, error: "x" }),
  restoreProgram: async () => ({ ok: false, error: "x" }),
}));
vi.mock("@/lib/plan-payments-staff", () => ({
  getPlanPaymentPanel: async () => ({ ok: false, error: "x" }),
  setPlanPaymentMode: async () => ({ ok: false, error: "x" }),
  getPlanChargeDetail: async () => ({ ok: false, error: "x" }),
}));

import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { ToastProvider } from "@/components/ui/toast";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { PLAN_PAYMENT_MODE_COPY } from "@/lib/portal-settings-logic";
import { PLAN_MODE_COPY, STAFF_PLAN_MODE_LABEL, type PlanChargeDetailDTO, type PlanPaymentPanelDTO } from "@/lib/plan-payments-staff-types";
import { PlanPaymentModeField, planPaymentModeOptions } from "@/components/planes/plan-payment-mode-field";
import { d7Copy, planStatusMoneyNote } from "@/components/planes/plan-lifecycle-dialogs";
import { CajaView, flowLines, planLines } from "@/components/caja/caja-view";
import { buildCajaPageData, cajaPeriodFor, parseCajaSearchParams } from "@/lib/caja-logic";
import { CAJA_CLINIC_ROW_ID, type CollectedGroup, type PlanLedger } from "@/lib/caja-types";
import { chargeViewOf, type OnlineChargeRow } from "@/lib/online-charges-view";
import { cobroRowView, cobroMoneyActions } from "@/lib/cobros-view";
import { CobrosRow, rowRefundTarget } from "@/components/cobros/cobros-row";
import { planChargeDetailLines } from "@/components/cobros/plan-charge-detail";
import { performRefund, refundControlState, refundTargetOf } from "@/components/payments/use-refund-charge";
import { REFUND_COPY } from "@/lib/online-payments-copy";
import { PLAN_PAY_COPY, planPaymentIdempotencyKey } from "@/lib/plan-payment-logic";
import { PlanPaymentsSection, planP3Items } from "@/components/planes/plan-payments-section";
import { allocationLine, planPaymentPanelLoad, showPlanLinkButton, PLAN_LINK_DRAWER_COPY } from "@/components/planes/plan-payments-panel";
import { formatARS } from "@/lib/format";
import { balanceOutcome, planBalanceNotes } from "@/components/planes/plan-balance";
import type { PlanBalanceDTO } from "@/lib/plans-read-types";

const wrap = (el: ReactElement) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>{el}</ConfirmProvider>
    </ToastProvider>
  );

// ── U1 ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

describe("[PP-STAFF3-U1] modo de cobro del plan", () => {
  it("los rótulos y explicaciones son los de Configuración › «Cobro de planes» (copia client-safe sin divergir)", () => {
    expect(STAFF_PLAN_MODE_LABEL).toEqual(PLAN_PAYMENT_MODE_COPY);
  });

  it("el campo ofrece «Como el consultorio» primero (con el modo del consultorio nombrado) y los 3 modos", () => {
    const opts = planPaymentModeOptions("TOTAL");
    expect(opts.map((o) => o.value)).toEqual([null, "PER_BOOKING", "TOTAL", "BOTH"]);
    expect(opts[0].hint).toContain("Hoy: Total del plan.");
    // En el alta no se lee el del consultorio: no se inventa un nombre.
    expect(planPaymentModeOptions(null)[0].hint).not.toContain("Hoy:");
    // Sin «›» (ratchet CF5-B3).
    expect(opts[0].hint).not.toContain("›");

    const html = renderToStaticMarkup(<PlanPaymentModeField value={null} onChange={() => {}} clinic="PER_BOOKING" />);
    expect(html).toContain(PLAN_MODE_COPY.title);
    expect(html).toContain("Como el consultorio");
    expect(html).toContain("Total del plan");
    expect(html).toContain("Las dos");
    expect(html.match(/type="radio"/g)).toHaveLength(4);
    expect(html).toMatch(/data-plan-mode-option="inherit" data-checked=""/);
    // 44 px de área tocable por opción (la fila entera es el label).
    expect(html.match(/min-height:44px/g)?.length).toBe(4);
  });

  it("la línea del panel dice el modo propio o el heredado con «(como el consultorio)»", () => {
    expect(PLAN_MODE_COPY.current(null, "BOTH")).toBe("Las dos (como el consultorio)");
    expect(PLAN_MODE_COPY.current("TOTAL", "PER_BOOKING")).toBe("Total del plan");
  });
});

// ── U2 ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

describe("[PP-STAFF3-U2] D7 al cancelar el plan (H-PPB-2)", () => {
  it("cancelar: los que tienen plata «se cancelan igual» y la elección vale para todos (no dice «no se tocan»)", () => {
    const c = d7Copy({ unpaid: 3, withPayment: 2 }, "CANCELLED");
    expect(c.question).toBe("¿Qué hacemos con los 5 turnos que quedan?");
    expect(c.choice).toBe(true);
    expect(c.paidNote).toBe(
      "2 tienen plata: se cancelan igual. Lo pagado con el plan vuelve a favor del plan; una seña o un cobro a mano queda para resolver."
    );
    expect(c.paidNote).not.toContain("no se tocan");
    // Solo turnos con plata: igual se pregunta (antes no había elección y se cancelaban con el default sin decirlo).
    const only = d7Copy({ unpaid: 0, withPayment: 1 }, "CANCELLED");
    expect(only.choice).toBe(true);
    expect(only.cancelLabel).toBe("Cancelarlo (recomendado)");
    expect(only.paidNote).toMatch(/^1 tiene plata: se cancela igual\./);
  });

  it("pausar y dar el alta siguen con el copy de C13 («no se tocan»)", () => {
    expect(d7Copy({ unpaid: 1, withPayment: 2 }, "PAUSED").paidNote).toBe("2 tienen un cobro registrado y no se tocan");
    expect(d7Copy({ unpaid: 0, withPayment: 2 }, "COMPLETED").choice).toBe(false);
  });

  it("la nota de plata al cancelar ya no dice que los cobrados quedan en la agenda", () => {
    const n = planStatusMoneyNote("CANCELLED", "status")!;
    expect(n).not.toContain("quedan en la agenda");
    expect(n).toContain("a favor del plan");
    expect(planStatusMoneyNote("CANCELLED", "archive")).toBe(n);
    expect(planStatusMoneyNote("COMPLETED", "status")).toContain("quedan en la agenda");
  });
});

// ── U3 ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

describe("[PP-STAFF3-U3] Caja: rótulos del pago del plan (H-PPB-1)", () => {
  it("flowLines: el % y el plan van separados, cada uno con su monto", () => {
    const base = { practitionerId: "pr_b", practitionerName: "Beto Ruiz", bySource: { manual: 0, online: 0, insurer: 0 } };
    expect(flowLines({ ...base, cents: 30_000_00, plan: { cents: 30_000_00, account: "practitioner" } }, "a", false).map((l) => l.text)).toEqual([
      `A transferir a Beto Ruiz · ${formatARS(30_000_00)}`,
    ]);
    expect(flowLines({ ...base, cents: 40_000_00, plan: { cents: 30_000_00, account: "practitioner" } }, "de", false).map((l) => l.text)).toEqual([
      `de Beto Ruiz · ${formatARS(10_000_00)}`,
      `A recibir de Beto Ruiz · ${formatARS(30_000_00)}`,
    ]);
    expect(flowLines({ ...base, cents: 5_000_00, plan: { cents: 5_000_00, account: "clinic" } }, "de", false)[0].text).toBe(
      `Pago del plan (cuenta del consultorio) · ${formatARS(5_000_00)}`
    );
    // Sin plan: como siempre (con un solo flujo, sin monto).
    expect(flowLines({ ...base, cents: 1_000_00 }, "a", false).map((l) => l.text)).toEqual(["a Beto Ruiz"]);
    expect(planLines({ planCollectedCents: 0, planRealizedCents: 2_000_00, planPendingCents: 0 })).toEqual([
      `Sesiones del plan atendidas ${formatARS(2_000_00)}`,
    ]);
  });

  it("la vista real con un pago del plan de la cuenta de Ana atendido por Beto y otro de la cuenta del consultorio", () => {
    const TODAY = "2026-11-02";
    const roster = [
      { practitionerId: "pr_a", practitionerName: "Ana Paz" },
      { practitionerId: "pr_b", practitionerName: "Beto Ruiz" },
    ];
    const noRule = { ruleId: null, receiverPractitionerId: null, receiverName: null, shareBps: null, appliesManual: null, appliesOnline: null, appliesInsurer: null };
    const groups: CollectedGroup[] = [
      { practitionerId: "pr_a", practitionerName: "Ana Paz", source: "online", method: "MERCADO_PAGO", dayKey: TODAY, count: 1, amountCents: 80_000_00, planPayment: true, ...noRule },
      { practitionerId: CAJA_CLINIC_ROW_ID, practitionerName: "Consultorio", source: "online", method: "MERCADO_PAGO", dayKey: TODAY, count: 1, amountCents: 20_000_00, planPayment: true, ...noRule },
    ];
    const plan: PlanLedger = {
      realized: [
        { practitionerId: "pr_b", practitionerName: "Beto Ruiz", accountRowId: "pr_a", accountRowName: "Ana Paz", dayKey: TODAY, amountCents: 10_000_00, count: 1, ruleId: null, receiverPractitionerId: null, receiverName: null, shareBps: null, appliesOnline: null },
        { practitionerId: "pr_b", practitionerName: "Beto Ruiz", accountRowId: CAJA_CLINIC_ROW_ID, accountRowName: "Consultorio", dayKey: TODAY, amountCents: 5_000_00, count: 1, ruleId: null, receiverPractitionerId: null, receiverName: null, shareBps: null, appliesOnline: null },
      ],
      pending: [
        { accountRowId: "pr_a", accountRowName: "Ana Paz", startCents: 0, endCents: 70_000_00 },
        { accountRowId: CAJA_CLINIC_ROW_ID, accountRowName: "Consultorio", startCents: 0, endCents: 15_000_00 },
      ],
    };
    const scope = { kind: "tenant" } as const;
    const period = cajaPeriodFor(parseCajaSearchParams({}), TODAY, scope)!;
    const data = buildCajaPageData({ scope, period, groups, roster, rules: [], now: new Date("2026-11-02T18:00:00.000Z"), plan })!;
    const html = renderToStaticMarkup(<CajaView data={data} />);
    expect(html).toContain(`A transferir a Beto Ruiz · ${formatARS(10_000_00)}`);
    expect(html).toContain(`A recibir de Ana Paz · ${formatARS(10_000_00)}`);
    expect(html).toContain(`Pago del plan (cuenta del consultorio) · ${formatARS(5_000_00)}`);
    expect(html).toContain(`Pago del plan (cuenta del consultorio) a Beto Ruiz · ${formatARS(5_000_00)}`);
    expect(html).toContain("data-clinic-row");
    expect(html).toContain("Pagos de planes con la cuenta del consultorio");
    expect(html).toContain(`Pagos de planes cobrados ${formatARS(80_000_00)}`);
    expect(html).toContain(`Pagos de planes por realizar ${formatARS(70_000_00)}`);
    expect(html).toContain(`Sesiones del plan atendidas ${formatARS(15_000_00)}`);
    // Ningún «A transferir» desde la cuenta del consultorio (P5-b literal).
    expect(html).not.toContain("A transferir a Beto Ruiz · " + formatARS(5_000_00));
    // Los números cierran: lo de los planes no es plata nueva (Σ neto = Σ bruto).
    const t = data.settlement.totals;
    expect(t.net).toBe(t.gross);
  });
});

// ── U4 ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

const UUID = "0f8fad5b-d9cb-469f-a165-70867728950e";
function row(o: Partial<OnlineChargeRow> = {}): OnlineChargeRow {
  return {
    id: "c1",
    origin: "LINK",
    kind: "FREE",
    status: "PAID",
    practitionerId: "p1",
    bookingId: null,
    amountCents: 80_000_00,
    concept: "Saldo del plan",
    publicToken: "A".repeat(22),
    createdAt: new Date("2026-11-09T12:00:00Z"),
    expiresAt: new Date("2026-11-10T12:00:00Z"),
    mpPaymentId: "123",
    mpStatus: "approved",
    mpStatusDetail: "accredited",
    paymentMethodId: "visa",
    paymentTypeId: "credit_card",
    installments: 1,
    paidAmountCents: 80_000_00,
    approvedAt: new Date("2026-11-09T12:05:00Z"),
    refundedAt: null,
    cancelledAt: null,
    accountKind: "CLINIC",
    practitionerName: "Ana",
    flags: { duplicate: false, amountMismatch: false, lapsed: null, duplicateRefund: null, refundState: null, refundRequestedAt: null, refundedCents: 0, portalRefundOpen: false },
    programId: "prog1",
    idempotencyKey: planPaymentIdempotencyKey("staff", "prog1", UUID),
    ...o,
  };
}
const ALLOWED = { kind: "allowed" as const, stepUp: true };

describe("[PP-STAFF3-U4] Cobros: pago del plan", () => {
  it("107: con permiso y el plan consumido, «Reintegrar» sale deshabilitado con el porqué (no se pide la 2FA)", async () => {
    const v = chargeViewOf(row(), { appUrl: "https://app.test", canImpute: true, refund: ALLOWED, planConsumed: true });
    expect(v.actions).toMatchObject({ refund: ALLOWED, refundBlocked: "plan-consumed" });
    const m = cobroMoneyActions(v);
    expect(m).toMatchObject({ refund: "blocked", refundHint: REFUND_COPY.planConsumed, refundStepUp: false });
    expect(PLAN_PAY_COPY.planConsumed).toBe(REFUND_COPY.planConsumed);

    // Fila de /cobros y superficies con la vista completa: el mismo estado.
    const r = cobroRowView(v);
    expect(refundControlState(rowRefundTarget(r))).toEqual({ kind: "blocked", hint: REFUND_COPY.planConsumed });
    const t = refundTargetOf(v);
    expect(refundControlState(t)).toEqual({ kind: "blocked", hint: REFUND_COPY.planConsumed });
    // Nunca llega a confirmar ni a llamar la action (la 2FA va adentro del `run`).
    let confirmed = 0;
    let ran = 0;
    const out = await performRefund({
      target: t,
      confirm: async () => {
        confirmed++;
        return true;
      },
      run: async () => {
        ran++;
        return { kind: "skipped" };
      },
      refund: async () => ({ ok: false, error: "x" }),
    });
    expect(out.kind).toBe("skipped");
    expect(confirmed + ran).toBe(0);

    const html = wrap(<table><tbody><CobrosRow row={r} busy={false} handlers={{ onReceipt: () => {}, onCopy: () => {}, onResend: () => {}, onCancel: () => {}, onImpute: () => {}, onRefund: () => {} }} /></tbody></table>);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-refund="blocked"/);
    expect(html).toContain(REFUND_COPY.planConsumed);
    expect(html).not.toContain(">Imputar"); // un pago del plan no se imputa (CHECK de M28)
    expect(html).toContain("Ver turnos cubiertos");
    expect(html).toContain("Pago del plan");
  });

  it("sin consumo, el reintegro sigue ofrecido como siempre (y la clave `refundBlocked` no aparece)", () => {
    const v = chargeViewOf(row(), { appUrl: "https://app.test", canImpute: true, refund: ALLOWED, planConsumed: false });
    expect(v.actions).toEqual({ impute: false, refund: ALLOWED, refundPending: false });
    expect(refundControlState(refundTargetOf(v))).toEqual({ kind: "allowed", stepUp: true });
  });

  it("sin permiso de reintegro, el bloqueo del plan no inventa un botón", () => {
    const v = chargeViewOf(row(), { appUrl: "https://app.test", refund: null, planConsumed: true });
    expect(v.actions?.refundBlocked).toBeUndefined();
    expect(cobroMoneyActions(v).refund).toBeNull();
  });

  it("W2-FIX: un cobro con un reintegro del portal abierto (`portalRefundOpen`) no ofrece «Imputar»", () => {
    const flags = { ...row().flags, refundState: "failed" as const, portalRefundOpen: true };
    const loose = row({ programId: null, idempotencyKey: null, bookingId: null, flags });
    expect(chargeViewOf(loose, { appUrl: "https://app.test", canImpute: true }).actions?.impute).toBe(false);
    // Control: el mismo cobro sin el pedido del portal SÍ se imputa (un link sin turno PAID).
    expect(chargeViewOf(row({ programId: null, idempotencyKey: null }), { appUrl: "https://app.test", canImpute: true }).actions?.impute).toBe(true);
  });

  it("detalle del pago del plan: vivas con fecha y profesional, revertidas con el motivo", () => {
    const d: PlanChargeDetailDTO = {
      chargeId: "c1",
      amountCents: 80_000_00,
      assignedCents: 10_000_00,
      unassignedCents: 70_000_00,
      allocations: [
        { scheduledFor: "2026-11-10T13:00:00.000Z", bookingStatus: "COMPLETED", practitionerName: "Beto Ruiz", cents: 10_000_00, reversed: null },
        { scheduledFor: "2026-11-17T13:00:00.000Z", bookingStatus: "CANCELLED", practitionerName: "Ana Paz", cents: 10_000_00, reversed: "released" },
      ],
    };
    const lines = planChargeDetailLines(d);
    expect(lines[0]).toMatchObject({ text: "10/11/2026, 10:00 · Beto Ruiz", amount: formatARS(10_000_00), reversed: false });
    expect(lines[1].text).toContain("Liberado al cancelar el plan");
    expect(lines[1].reversed).toBe(true);
  });
});

// ── U5 ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

const balance = (o: Partial<PlanBalanceDTO> = {}): PlanBalanceDTO => ({
  agreedCents: 80_000_00,
  accruedCents: 20_000_00,
  collectedCents: 30_000_00,
  inProcessCents: 0,
  pendingCents: 0,
  creditCents: 10_000_00,
  dueCents: 50_000_00,
  overpaidCents: 0,
  insurerPaidBookings: 0,
  ...o,
});

describe("[PP-STAFF3-U5] detalle del plan: P3, link y turnos cubiertos", () => {
  it("P3: «Pactado / Pagado / Falta pagar»; «Saldo a favor» solo si pagó de más; sin precio, nada", () => {
    expect(planP3Items(balance()).map((i) => `${i.label} ${i.value}`)).toEqual([
      `Pactado ${formatARS(80_000_00)}`,
      `Pagado ${formatARS(30_000_00)}`,
      `Falta pagar ${formatARS(50_000_00)}`,
    ]);
    expect(planP3Items(balance({ collectedCents: 90_000_00, dueCents: 0, overpaidCents: 10_000_00 })).map((i) => i.key)).toEqual(["agreed", "paid", "due", "overpaid"]);
    expect(planP3Items(balance({ agreedCents: null, dueCents: null }))).toEqual([]);
    // El «A favor del paciente» del staff (contra lo realizado) NO es el «Saldo a favor» de P3 (H-PPB-5).
    expect(planP3Items(balance()).some((i) => i.key === "overpaid")).toBe(false);

    const html = wrap(<PlanPaymentsSection programId="prog1" balance={balance()} archived={false} onChanged={() => {}} />);
    expect(html).toContain("Pagos del plan");
    expect(html).toContain(`data-p3="due"`);
    expect(html).toContain(formatARS(50_000_00));
  });

  it("P6: el link del plan se ofrece a quien cobra con «Falta pagar» > 0 (sin mirar el modo); en proceso o archivado, no", () => {
    const d: Pick<PlanPaymentPanelDTO, "canCollect" | "linkable" | "liveLink"> = { canCollect: true, linkable: true, liveLink: null };
    expect(showPlanLinkButton(d, 50_000_00, false)).toBe(true);
    expect(showPlanLinkButton(d, 0, false)).toBe(false);
    expect(showPlanLinkButton(d, null, false)).toBe(false);
    expect(showPlanLinkButton(d, 50_000_00, true)).toBe(false);
    expect(showPlanLinkButton({ ...d, canCollect: false }, 50_000_00, false)).toBe(false);
    expect(showPlanLinkButton({ ...d, linkable: false }, 50_000_00, false)).toBe(false);
    const live = { chargeId: "c9", amountCents: 1, expiresAt: "2026-11-12T00:00:00.000Z", url: null };
    expect(showPlanLinkButton({ ...d, liveLink: { ...live, status: "AUTHORIZED" } }, 50_000_00, false)).toBe(false);
    // Un link vivo ACTIVE no esconde el botón: generarlo de nuevo reusa (mismo monto) o reemplaza (`planLinkAction`).
    expect(showPlanLinkButton({ ...d, liveLink: { ...live, status: "ACTIVE" } }, 50_000_00, false)).toBe(true);
    expect(PLAN_LINK_DRAWER_COPY.capped(150_000_000)).toBe(PLAN_PAY_COPY.capped(150_000_000));
  });

  it("turnos cubiertos: «Pagado con el plan» o «Parte paga con el plan $ X», y el cancelado se marca", () => {
    expect(allocationLine({ bookingId: "b1", scheduledFor: "2026-11-10T13:00:00.000Z", bookingStatus: "CONFIRMED", cents: 10_000_00, covered: true })).toEqual({
      when: "10/11/2026, 10:00",
      label: "Pagado con el plan",
    });
    expect(allocationLine({ bookingId: "b2", scheduledFor: "2026-11-11T13:00:00.000Z", bookingStatus: "CANCELLED", cents: 4_000_00, covered: false }).label).toBe(
      `Parte paga con el plan ${formatARS(4_000_00)} · Turno cancelado`
    );
  });
});

describe("[PP-STAFF3-U6] saldo del staff: «Pagado por adelantado» (§10.3)", () => {
  it("plan abierto con precio, cobrado más que lo realizado y no más que lo pactado → adelanto, sin «reintegro a mano»", () => {
    const b = balance({ accruedCents: 0, collectedCents: 80_000_00, creditCents: 80_000_00, dueCents: 0, overpaidCents: 0 });
    expect(balanceOutcome(b, "ACTIVE")).toMatchObject({ key: "advance", label: "Pagado por adelantado", value: formatARS(80_000_00) });
    expect(planBalanceNotes(b, "ACTIVE").join(" ")).not.toContain("reintegro");
    // Cancelado, o pagado de más que lo pactado, o sin status (callers viejos): sigue «A favor del paciente».
    expect(balanceOutcome(b, "CANCELLED").label).toBe("A favor del paciente");
    expect(balanceOutcome({ ...b, overpaidCents: 1_000_00 }, "ACTIVE").label).toBe("A favor del paciente");
    expect(balanceOutcome(b).label).toBe("A favor del paciente");
  });
});

// Hallazgo 160 (W4R-6): el panel se ocultaba comparando el TEXTO del error (`startsWith("No tenés permiso")`); un cambio
// de copy lo volvía un error visible para la Secretaría sin cobros. Ahora decide por `code: "no-access"`.
describe("[PP-ZF4-3] «Pagos del plan»: sin acceso se oculta por el código, no por el copy", () => {
  it("code no-access → oculto con cualquier copy; sin código → error visible aunque diga «No tenés permiso»", () => {
    expect(planPaymentPanelLoad({ ok: false, error: "Otro texto cualquiera", code: "no-access" })).toEqual({ kind: "hidden" });
    expect(planPaymentPanelLoad({ ok: false, error: "No tenés permiso para ver esto." })).toEqual({
      kind: "error",
      error: "No tenés permiso para ver esto.",
    });
    expect(planPaymentPanelLoad({ ok: false, error: "No encontramos el plan." })).toEqual({ kind: "error", error: "No encontramos el plan." });
    const src = readFileSync("components/planes/plan-payments-panel.tsx", "utf8");
    expect(src).not.toMatch(/startsWith\(\s*["']No tenés permiso/);
  });
});
