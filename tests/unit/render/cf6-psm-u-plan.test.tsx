/**
 * [CF6-PSM-U-PLAN] CF6b W3 · UI de la seña y la multa del plan (C-PSM4, C-PSM5, C-PSM9, C-PSM16; P0-14).
 *
 * Render estático (`renderToStaticMarkup`) de los componentes REALES y los helpers puros que deciden copy y botones; se
 * mockean solo las server actions (red) y el router. Nunca el componente bajo test.
 *
 *   1  fila «Seña del plan»: rótulo del server, botones según `can*` (cobrar / link / anular / perdonar), `covered`
 *      bloquea cobrar y deja «Perdonar seña» al lado, archivado apaga cobrar y el link.
 *   2  «Cobrar seña»: `covered` muestra SIEMPRE el literal de D-INT-W1-1; los rótulos de los turnos cubiertos son los del
 *      server (C-PSM15); el link de la seña va con `purpose: "deposit"`; las actions bajan por `import()`.
 *   3  C-PSM16: cuándo sale «Aplicar la regla vigente», el literal del `useConfirm` y el flujo (confirmar ANTES de
 *      escribir, `expectedPlanRuleId` = `snapshotId` de la lectura del RESPONSABLE, `rule-changed` vuelve a leer).
 *   4  alta del plan: la línea de seña y multa sale de la lectura diferida, sin precio se cambia la de la seña, el form
 *      no la espera y el editor la pide con el responsable.
 *   5  saldo: «Debe del plan» solo con cargos pendientes, chip «Seña pendiente» solo con la seña PENDING, paridad de
 *      los literales copiados y sin módulos pesados en el first load del perfil.
 *   6  card del plan: el chip «Seña pendiente» en el encabezado (plegada) y no repetido en el cuerpo.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  usePathname: () => "/pacientes/pat-1",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("@/lib/plan-payments", () => ({
  createPlanPaymentLink: async () => ({ ok: false, error: "x" }),
  applyPlanCredit: async () => ({ ok: false, error: "x" }),
}));
vi.mock("@/lib/plan-payments-staff", () => ({
  getPlanPaymentPanel: async () => ({ ok: false, error: "x" }),
  setPlanPaymentMode: async () => ({ ok: false, error: "x" }),
}));
vi.mock("@/lib/plans-lifecycle", () => ({
  previewPlanStatusChange: async () => ({ ok: false, error: "x" }),
  changePlanStatus: async () => ({ ok: false, error: "x" }),
  updatePlanDetails: async () => ({ ok: false, error: "x" }),
  archivePlan: async () => ({ ok: false, error: "x" }),
  restoreProgram: async () => ({ ok: false, error: "x" }),
}));
vi.mock("@/lib/plans-read", () => ({
  getPlanHistory: async () => ({ ok: false, error: "x" }),
  getPatientPlans: async () => ({ ok: false, error: "x" }),
  getPlanDetail: async () => ({ ok: false, error: "x" }),
}));
vi.mock("@/lib/plans-edit", () => ({
  previewAddPlanSessions: async () => ({ ok: false, error: "x" }),
  addPlanSessions: async () => ({ ok: false, error: "x" }),
  archivePlanSessions: async () => ({ ok: false, error: "x" }),
  restoreSession: async () => ({ ok: false, error: "x" }),
  previewRepricePlan: async () => ({ ok: false, error: "x" }),
  repricePlan: async () => ({ ok: false, error: "x" }),
  renewPlanAuthorization: async () => ({ ok: false, error: "x" }),
  applyPlanPolicyRule: async () => ({ ok: false, error: "x" }),
}));
vi.mock("@/lib/sessions", () => ({ rescheduleSession: async () => ({ ok: false, error: "x" }) }));
vi.mock("@/lib/plan-templates", () => ({
  listPlanTemplates: async () => [],
  getTemplatePrefill: async () => ({ ok: false, error: "x" }),
}));
vi.mock("@/lib/patient-search", () => ({ searchPatientsForBooking: async () => [] }));
vi.mock("@/lib/diagnosis", () => ({
  getDiagnosisPlanPrefill: async () => ({ ok: false, error: "x" }),
  createPlanFromDiagnosis: async () => ({ ok: false, error: "x" }),
  searchPatientsForAssignment: async () => [],
}));

import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { ConfirmProvider, type ConfirmOptions } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { formatARS } from "@/lib/format";
import { PLAN_DEPOSIT_COPY } from "@/lib/plan-deposit-types";
import { PLAN_PAY_COPY } from "@/lib/plan-payment-logic";
import { PLAN_DEPOSIT_PANEL_COPY, type PlanPaymentPanelDeposit, type PlanPaymentPanelDTO } from "@/lib/plan-payments-staff-types";
import type { PlanPolicyForPlanView } from "@/lib/plan-policy-internal";
import type { PlanBalanceDTO, PlanDTO } from "@/lib/plans-read-types";
import { emptyDraft, type PlanEditorOptions } from "@/lib/plan-editor-state";
import {
  APPLY_RULE_COPY,
  LiveLinkRow,
  PLAN_DEPOSIT_UI_COPY,
  PlanDepositRow,
  allocationLine,
  linkReplaceNotice,
  liveLinkPurpose,
  planRuleApplicable,
  planDepositTransitionFlow,
  applyPlanRuleFlow,
  applyRuleConfirmMessage,
  collectDepositErrorText,
  planDepositButtons,
  showApplyRuleButton,
  type PlanRuleTarget,
} from "@/components/planes/plan-payments-panel";
import { PLAN_POLICY_FORM_COPY, PlanForm, planPolicyFormLines } from "@/components/planes/plan-form";
import { PLAN_BALANCE_CF6_COPY, PlanBalance, planBalanceItems, planDepositPending, planOwedItem } from "@/components/planes/plan-balance";
import { PlanCard } from "@/components/planes/plan-card";
import type { PlanPermissions } from "@/components/planes/plan-editor-types";

const render = (el: ReactElement) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>{el}</ConfirmProvider>
    </ToastProvider>
  );
const noop = () => {};
const src = (f: string) => readFileSync(join(process.cwd(), f), "utf8");

const dep = (o: Partial<PlanPaymentPanelDeposit> = {}): PlanPaymentPanelDeposit => ({
  id: "dep-1",
  status: "PENDING",
  amountCents: 20_000_00,
  paidVia: null,
  requestedCents: 20_000_00,
  updatedAt: "2026-11-20T15:00:00.000Z",
  paidAt: null,
  paymentMethod: null,
  waiveReason: null,
  label: "Seña pendiente: $ 20.000",
  canCollect: true,
  collectBlocked: null,
  canUncollect: false,
  canWaive: true,
  canLink: true,
  ...o,
});

const rowHtml = (d: PlanPaymentPanelDeposit, archived = false) =>
  render(
    <PlanDepositRow
      deposit={d}
      buttons={planDepositButtons(d, archived)}
      busy={false}
      busyKey={null}
      onCollect={noop}
      onUncollect={noop}
      onWaive={noop}
      onLink={noop}
    />
  );

// ── 1 ────────────────────────────────────────────────────────────────────────────────────────────────────────────────

describe("[CF6-PSM-U-PLAN1] fila «Seña del plan» del panel (C-PSM4/5)", () => {
  it("PENDING: rótulo del server + «Cobrar seña», «Link de la seña» y «Perdonar seña»; nunca «Anular cobro»", () => {
    const html = rowHtml(dep());
    // [CF6-PSM-ZF2-2] ZB-1: el título va aparte (h4), sin «Seña del plan: Seña pendiente: …» (doble rótulo).
    expect(html).toContain(`>${PLAN_DEPOSIT_PANEL_COPY.title}</h4>`);
    expect(html).not.toContain(`${PLAN_DEPOSIT_PANEL_COPY.title}:`);
    expect(html).toContain(">Seña pendiente: $ 20.000<");
    expect(html).toContain(PLAN_DEPOSIT_PANEL_COPY.collect);
    expect(html).toContain(PLAN_DEPOSIT_PANEL_COPY.link);
    expect(html).toContain(PLAN_DEPOSIT_PANEL_COPY.waive);
    expect(html).not.toContain(PLAN_DEPOSIT_PANEL_COPY.uncollect);
    expect(html).toContain('data-deposit-status="PENDING"');
  });

  it("las banderas del server mandan: sin `canCollect` / `canWaive` / `canLink` no hay botón", () => {
    expect(planDepositButtons(dep({ canCollect: false, canWaive: false, canLink: false }), false)).toEqual({
      collect: false,
      uncollect: false,
      waive: false,
      link: false,
      blocked: null,
    });
    const html = rowHtml(dep({ canCollect: false, canWaive: false, canLink: false }));
    expect(html).not.toContain("<button");
  });

  it("D-INT-W1-1 `covered`: no se ofrece cobrar, se explica con el literal y «Perdonar seña» queda al lado", () => {
    const d = dep({ collectBlocked: PLAN_DEPOSIT_COPY.collectCovered, requestedCents: 5_000_00 });
    const b = planDepositButtons(d, false);
    expect(b.collect).toBe(false);
    expect(b.waive).toBe(true);
    expect(b.blocked).toBe(PLAN_DEPOSIT_COPY.collectCovered);
    const html = rowHtml(d);
    expect(html).toContain(PLAN_DEPOSIT_COPY.collectCovered);
    expect(html).toContain(PLAN_DEPOSIT_PANEL_COPY.waive);
    expect(html).not.toContain(`>${PLAN_DEPOSIT_PANEL_COPY.collect}<`);
  });

  it("PAID a mano con `canUncollect`: solo «Anular cobro»; PAID por Mercado Pago: nada (se devuelve con el reintegro de Cobros)", () => {
    const manual = dep({ status: "PAID", paidVia: "MANUAL", canUncollect: true, canCollect: false, canWaive: false, canLink: false, label: "Seña cobrada en el consultorio: $ 20.000" });
    expect(planDepositButtons(manual, false)).toMatchObject({ collect: false, uncollect: true, waive: false, link: false });
    expect(rowHtml(manual)).toContain(PLAN_DEPOSIT_PANEL_COPY.uncollect);
    const online = { ...manual, paidVia: "ONLINE" as const, label: "Seña pagada con Mercado Pago: $ 20.000" };
    expect(planDepositButtons(online, false)).toMatchObject({ uncollect: false });
    expect(rowHtml(online)).not.toContain("<button");
  });

  it("plan archivado: ni cobrar ni el link (PSM-DEP-D2); perdonar y anular siguen (C-PSM11)", () => {
    expect(planDepositButtons(dep(), true)).toMatchObject({ collect: false, link: false, waive: true, blocked: null });
    expect(planDepositButtons(dep({ status: "PAID", paidVia: "MANUAL", canUncollect: true }), true).uncollect).toBe(true);
  });

  it("WAIVED: solo el rótulo (D-CF6-B17: una perdonada no se regenera, no hay «volver a pedir»)", () => {
    const html = rowHtml(dep({ status: "WAIVED", waiveReason: "manual", canCollect: false, canWaive: false, canLink: false, label: "Seña de $ 20.000 perdonada" }));
    expect(html).toContain("Seña de $ 20.000 perdonada");
    expect(html).not.toContain("<button");
  });
});

// ── 2 ────────────────────────────────────────────────────────────────────────────────────────────────────────────────

describe("[CF6-PSM-U-PLAN2] cobrar, link y rótulos del server", () => {
  it("«Cobrar seña» con `covered`: SIEMPRE el literal de D-INT-W1-1; el resto, el error del server tal cual", () => {
    expect(collectDepositErrorText("covered", "otro texto")).toBe(PLAN_DEPOSIT_COPY.collectCovered);
    expect(collectDepositErrorText("stale", "La seña cambió: recargá.")).toBe("La seña cambió: recargá.");
    expect(collectDepositErrorText(undefined, "Datos inválidos.")).toBe("Datos inválidos.");
  });

  it("C-PSM15: el rótulo de cada turno cubierto es el del server; sin `label` (fixture viejo), el armado local", () => {
    const base = { bookingId: "b1", scheduledFor: "2026-11-24T13:00:00.000Z", bookingStatus: "CONFIRMED", cents: 5_000_00, covered: false };
    expect(allocationLine({ ...base, label: "Parte paga con el plan $ 5.000 · Turno cancelado" }).label).toBe("Parte paga con el plan $ 5.000 · Turno cancelado");
    expect(allocationLine(base).label).toBe(`Parte paga con el plan ${formatARS(5_000_00)}`);
  });

  it("el panel: link de la seña con `purpose: \"deposit\"`, CAS con `deposit.updatedAt`, actions por `import()` y medio C-AS2", () => {
    const panel = src("components/planes/plan-payments-panel.tsx");
    expect(panel).toMatch(/createPlanPaymentLink\(\{ programId, idempotencyKey: key\.current, \.\.\.\(deposit \? \{ purpose: "deposit" as const \} : \{\}\) \}\)/);
    expect(panel).toContain("expectedUpdatedAt: deposit.updatedAt");
    expect(panel).toContain("expectedUpdatedAt: dep.updatedAt");
    // Sin import estático de los `"use server"` nuevos (el render test evaluaría la sesión; bajan al usarse).
    for (const m of ["@/lib/plan-deposits", "@/lib/plan-policy", "@/lib/plans-edit"]) {
      expect(panel).not.toMatch(new RegExp(`^import \\{[^}]*\\} from "${m}";`, "m"));
      expect(panel).toContain(`await import("${m}")`);
    }
    expect(panel).toContain("<PaymentMethodPicker");
    // Las confirmaciones con `useConfirm`, nunca las del navegador.
    expect(panel).not.toMatch(/window\.(confirm|alert)/);
    expect(panel).toContain("useConfirm()");
  });
});

// ── 3 ────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const view = (o: Partial<PlanPolicyForPlanView> = {}): PlanPolicyForPlanView => ({
  rule: null,
  scope: "practitioner",
  snapshotId: "ppr-1",
  hasDeposit: false,
  hasFee: true,
  feeFixedCents: 8_000_00,
  lines: [],
  ...o,
});
const TARGET: PlanRuleTarget = { status: "ACTIVE", practitionerId: "pr-1", updatedAt: "2026-11-20T15:00:00.000Z" };
const PANEL: Pick<PlanPaymentPanelDTO, "planRuleId" | "canEditMode"> = { planRuleId: null, canEditMode: true };

describe("[CF6-PSM-U-PLAN3] «Aplicar la regla vigente» (C-PSM16)", () => {
  it("solo con el plan SIN foto, ACTIVE/PAUSED sin archivar, con responsable, quien edita y la multa vigente prendida", () => {
    expect(showApplyRuleButton(PANEL, TARGET, false, view())).toBe(true);
    expect(showApplyRuleButton(PANEL, { ...TARGET, status: "PAUSED" }, false, view())).toBe(true);
    // Con foto, o el DTO sin la clave (no se sabe): no.
    expect(showApplyRuleButton({ ...PANEL, planRuleId: "ppr-0" }, TARGET, false, view())).toBe(false);
    expect(showApplyRuleButton({ canEditMode: true }, TARGET, false, view())).toBe(false);
    // D-INT-W2-1: cerrado o archivado, no.
    expect(showApplyRuleButton(PANEL, { ...TARGET, status: "COMPLETED" }, false, view())).toBe(false);
    expect(showApplyRuleButton(PANEL, { ...TARGET, status: "CANCELLED" }, false, view())).toBe(false);
    expect(showApplyRuleButton(PANEL, TARGET, true, view())).toBe(false);
    expect(showApplyRuleButton(PANEL, { ...TARGET, practitionerId: null }, false, view())).toBe(false);
    expect(showApplyRuleButton({ ...PANEL, canEditMode: false }, TARGET, false, view())).toBe(false);
    // Sin multa vigente, sin versión o sin la lectura: no.
    expect(showApplyRuleButton(PANEL, TARGET, false, view({ hasFee: false }))).toBe(false);
    expect(showApplyRuleButton(PANEL, TARGET, false, view({ snapshotId: null }))).toBe(false);
    expect(showApplyRuleButton(PANEL, TARGET, false, null)).toBe(false);
    // Sin el plan (la sección todavía no lo pasa): no.
    expect(showApplyRuleButton(PANEL, undefined, false, view())).toBe(false);
  });

  it("el `useConfirm` es el literal de C-PSM16 con el «$X» de la regla (fija; con %, «del N % del precio de la sesión»)", () => {
    expect(applyRuleConfirmMessage(view())).toBe(
      `Desde ahora, si el paciente falta o se cancela tarde una sesión de este plan, se puede cobrar un cargo de ${formatARS(8_000_00)}. No se le pide seña.`
    );
    const pct = view({ feeFixedCents: null, rule: { feePercentBps: 2_550 } as PlanPolicyForPlanView["rule"] });
    expect(applyRuleConfirmMessage(pct)).toBe(
      "Desde ahora, si el paciente falta o se cancela tarde una sesión de este plan, se puede cobrar un cargo del 25,5 % del precio de la sesión. No se le pide seña."
    );
  });

  it("[CF6D-UIX3] ZB-18: el confirm nombra solo el motivo prendido de la regla; con los dos (o sin saberlo), el literal", () => {
    const rule = (noShow: boolean, late: boolean) =>
      ({ feeOnNoShow: noShow, feeOnLateCancel: late, feePercentBps: null }) as unknown as PlanPolicyForPlanView["rule"];
    const fee = formatARS(8_000_00);
    expect(applyRuleConfirmMessage(view({ rule: rule(true, false) }))).toBe(
      `Desde ahora, si el paciente falta a una sesión de este plan, se puede cobrar un cargo de ${fee}. No se le pide seña.`
    );
    expect(applyRuleConfirmMessage(view({ rule: rule(false, true) }))).toBe(
      `Desde ahora, si se cancela tarde una sesión de este plan, se puede cobrar un cargo de ${fee}. No se le pide seña.`
    );
    const both = `Desde ahora, si el paciente falta o se cancela tarde una sesión de este plan, se puede cobrar un cargo de ${fee}. No se le pide seña.`;
    expect(applyRuleConfirmMessage(view({ rule: rule(true, true) }))).toBe(both);
    // Sin la regla en la lectura (o una fila rara con los dos apagados; `hasFee` no la deja llegar): el literal de C-PSM16.
    expect(applyRuleConfirmMessage(view({ rule: null }))).toBe(both);
    expect(applyRuleConfirmMessage(view({ rule: rule(false, false) }))).toBe(both);
    // Con %, el motivo y la frase del monto se combinan igual.
    const pct = { feeOnNoShow: false, feeOnLateCancel: true, feePercentBps: 2_000 } as unknown as PlanPolicyForPlanView["rule"];
    expect(applyRuleConfirmMessage(view({ feeFixedCents: null, rule: pct }))).toBe(
      "Desde ahora, si se cancela tarde una sesión de este plan, se puede cobrar un cargo del 20 % del precio de la sesión. No se le pide seña."
    );
  });

  it("flujo: confirma ANTES de escribir; cancelar no escribe; manda la versión del plan y el `snapshotId` mostrado", async () => {
    const calls: string[] = [];
    let asked: ConfirmOptions | null = null;
    let sent: unknown = null;
    const confirmYes = async (o: ConfirmOptions) => {
      calls.push("confirm");
      asked = o;
      return true;
    };
    const apply = async (i: unknown) => {
      calls.push("apply");
      sent = i;
      return { ok: true as const, data: { updatedAt: "x", planRuleId: "ppr-1", changed: true } };
    };
    expect(await applyPlanRuleFlow({ programId: "prog-1", plan: TARGET, view: view(), confirm: confirmYes, apply })).toBe("applied");
    expect(calls).toEqual(["confirm", "apply"]);
    expect(asked!.message).toBe(applyRuleConfirmMessage(view()));
    expect(sent).toEqual({ programId: "prog-1", expectedUpdatedAt: TARGET.updatedAt, expectedPlanRuleId: "ppr-1" });

    calls.length = 0;
    const no = async () => {
      calls.push("confirm");
      return false;
    };
    expect(await applyPlanRuleFlow({ programId: "prog-1", plan: TARGET, view: view(), confirm: no, apply })).toBe("cancelled");
    expect(calls).toEqual(["confirm"]);
  });

  it("flujo: `rule-changed` (la vigente cambió) y `stale` (el plan cambió) se distinguen para releer lo que corresponde", async () => {
    const yes = async () => true;
    const changed = async () => ({ ok: false as const, kind: "rule-changed" as const, error: "La regla cambió" });
    const stale = async () => ({ ok: false as const, kind: "stale" as const, error: "El plan cambió" });
    const other = async () => ({ ok: false as const, error: "Sin permiso" });
    expect(await applyPlanRuleFlow({ programId: "p", plan: TARGET, view: view(), confirm: yes, apply: changed })).toBe("rule-changed");
    expect(await applyPlanRuleFlow({ programId: "p", plan: TARGET, view: view(), confirm: yes, apply: stale })).toBe("stale");
    expect(await applyPlanRuleFlow({ programId: "p", plan: TARGET, view: view(), confirm: yes, apply: other })).toBe("failed");
  });

  it("W1-REV-7: la regla se pide SIEMPRE con el responsable del plan (no con quien mira)", () => {
    const panel = src("components/planes/plan-payments-panel.tsx");
    expect(panel).toContain("planRuleApplicable(load.data, plan, archived) ? plan!.practitionerId : null");
    expect(panel).toContain("getPlanPolicyForPlanAction({ practitionerId: ruleFor })");
  });
});

// ── 4 ────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const OPTIONS: PlanEditorOptions = {
  services: [{ id: "svc-k", name: "Sesión kinésica", discipline: "KINESIOLOGY", durationMin: 45, priceCents: 1_500_000 }],
  practitioners: [{ id: "pr-1", name: "Lic. Pérez" }],
  locations: [],
};
const LINES = ["Seña del plan: $ 20.000.", "Si el paciente falta, se cobra un cargo de $ 8.000, que se suma a lo que debe del plan."];

describe("[CF6-PSM-U-PLAN4] alta del plan: línea de seña y multa (P0-14)", () => {
  it("las líneas son las del server; sin precio, la de la seña se cambia (C-PSM3: un plan sin precio no lleva seña)", () => {
    const v = { lines: LINES, hasDeposit: true };
    expect(planPolicyFormLines(v, true)).toEqual(LINES);
    expect(planPolicyFormLines(v, false)).toEqual([PLAN_POLICY_FORM_COPY.noPriceNoDeposit, LINES[1]]);
    // Sin seña en la regla, la primera línea no es la de la seña: no se toca.
    expect(planPolicyFormLines({ lines: [LINES[1]], hasDeposit: false }, false)).toEqual([LINES[1]]);
  });

  const formHtml = (planPolicy: { lines: string[]; hasDeposit: boolean; hasFee: boolean } | null, priceMode: "NONE" | "PER_SESSION", mode: "create" | "replan" = "create") =>
    render(
      <PlanForm
        mode={mode}
        draft={{ ...emptyDraft({ today: "2026-11-20", patientId: "pat-1" }), priceMode, priceCents: priceMode === "NONE" ? null : 1_500_000 }}
        onChange={noop}
        options={OPTIONS}
        errors={{}}
        needsPatient={false}
        showAuthorization={false}
        planPolicy={planPolicy}
      />
    );

  it("el form la pinta debajo del precio; sin la lectura (todavía no llegó) no pinta nada ni espera", () => {
    const html = formHtml({ lines: LINES, hasDeposit: true, hasFee: true }, "PER_SESSION");
    expect(html).toContain("data-plan-policy");
    expect(html).toContain(PLAN_POLICY_FORM_COPY.title);
    expect(html).toContain(LINES[0]);
    expect(html).toContain(LINES[1]);
    expect(html.indexOf("Precio por sesión")).toBeLessThan(html.indexOf(PLAN_POLICY_FORM_COPY.title));
    const none = formHtml({ lines: LINES, hasDeposit: true, hasFee: true }, "NONE");
    expect(none).toContain(PLAN_POLICY_FORM_COPY.noPriceNoDeposit);
    expect(none).not.toContain(LINES[0]);
    expect(formHtml(null, "PER_SESSION")).not.toContain("data-plan-policy");
    // Re-planificar no toca la foto (C-PSM2): no hay línea.
    expect(formHtml({ lines: LINES, hasDeposit: true, hasFee: true }, "PER_SESSION", "replan")).not.toContain("data-plan-policy");
    // [CF6-PSM-ZF2-4] ZB-9: la regla sin seña ni multa no pinta el recuadro (ruido en cada alta); con una de las dos, sí.
    expect(formHtml({ lines: ["Sin seña ni cargo por ausencia."], hasDeposit: false, hasFee: false }, "PER_SESSION")).not.toContain("data-plan-policy");
    expect(formHtml({ lines: [LINES[1]], hasDeposit: false, hasFee: true }, "PER_SESSION")).toContain(LINES[1]);
  });

  it("el editor la pide en diferido (`import()`), con el responsable elegido, solo en el alta", () => {
    const ed = src("components/planes/plan-editor-drawer.tsx");
    expect(ed).toContain('(await import("@/lib/plan-policy")).getPlanPolicyForPlan(input)');
    expect(ed).not.toMatch(/^import \{[^}]*\} from "@\/lib\/plan-policy";/m);
    expect(ed).toContain('const policyFor = mode === "create" && loaded ? (draft?.practitionerId ?? null) : null;');
    expect(ed).toContain("getPlanPolicyForPlan({ practitionerId: policyFor })");
    expect(ed).toContain('planPolicy={mode === "create" ? shownPolicy : null}');
  });
});

// ── 5 ────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const balance = (o: Partial<PlanBalanceDTO> = {}): PlanBalanceDTO => ({
  agreedCents: 100_000_00,
  accruedCents: 20_000_00,
  collectedCents: 30_000_00,
  inProcessCents: 0,
  pendingCents: 0,
  creditCents: 10_000_00,
  dueCents: 70_000_00,
  overpaidCents: 0,
  insurerPaidBookings: 0,
  feesOwedCents: 0,
  owedCents: 70_000_00,
  deposit: null,
  ...o,
});

describe("[CF6-PSM-U-PLAN5] saldo del plan: «Debe del plan» y chip «Seña pendiente»", () => {
  it("los literales copiados son los del contrato (paridad con `PLAN_PAY_COPY.owed` y `PLAN_DEPOSIT_COPY.pendingChip`)", () => {
    expect(PLAN_BALANCE_CF6_COPY.owed).toBe(PLAN_PAY_COPY.owed);
    expect(PLAN_BALANCE_CF6_COPY.depositPending).toBe(PLAN_DEPOSIT_COPY.pendingChip);
  });

  it("C-PSM9: «Debe del plan» = `owedCents` del server, solo con cargos pendientes; sin las claves de CF6b, nada", () => {
    expect(planOwedItem(balance())).toBeNull();
    const withFees = balance({ feesOwedCents: 8_000_00, owedCents: 78_000_00 });
    expect(planOwedItem(withFees)).toEqual({ key: "owed", label: "Debe del plan", value: formatARS(78_000_00), tone: "warn" });
    expect(planBalanceItems(withFees).at(-1)?.key).toBe("owed");
    const legacy = balance();
    delete legacy.feesOwedCents;
    delete legacy.owedCents;
    expect(planOwedItem(legacy)).toBeNull();
    const html = render(<PlanBalance balance={withFees} status="ACTIVE" />);
    expect(html).toContain('data-balance="owed"');
    expect(html).toContain(formatARS(78_000_00));
  });

  it("chip «Seña pendiente» solo con la seña PENDING (full y compact); `depositChip={false}` lo apaga", () => {
    const pending = balance({ deposit: { status: "PENDING", amountCents: 20_000_00, paidVia: null, requestedCents: 20_000_00 } });
    expect(planDepositPending(pending)).toBe(true);
    expect(planDepositPending(balance({ deposit: { status: "PAID", amountCents: 20_000_00, paidVia: "MANUAL", requestedCents: 0 } }))).toBe(false);
    expect(planDepositPending(balance())).toBe(false);
    expect(render(<PlanBalance balance={pending} status="ACTIVE" />)).toContain("Seña pendiente");
    expect(render(<PlanBalance balance={pending} variant="compact" />)).toContain("Seña pendiente");
    expect(render(<PlanBalance balance={pending} status="ACTIVE" depositChip={false} />)).not.toContain("Seña pendiente");
    expect(render(<PlanBalance balance={balance()} status="ACTIVE" />)).not.toContain("Seña pendiente");
  });

  it("bytes (B.0.5): el saldo y la card no importan la lógica de pagos del plan ni las actions nuevas", () => {
    for (const f of ["components/planes/plan-balance.tsx", "components/planes/plan-card.tsx"]) {
      const s = src(f);
      expect(s, f).not.toMatch(/from "@\/lib\/plan-payment-logic"/);
      expect(s, f).not.toMatch(/from "@\/lib\/plan-deposit-types"/);
      expect(s, f).not.toMatch(/@\/lib\/plan-deposits"|@\/lib\/plan-policy"/);
    }
  });
});

// ── 6 ────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const PRO: PlanPermissions = { manage: true, schedule: true, authorize: true, restore: false, templates: true };

function plan(over: Partial<PlanDTO> = {}): PlanDTO {
  return {
    id: "prog-1",
    patientId: "pat-1",
    level: "full",
    discipline: "KINESIOLOGY",
    status: "ACTIVE",
    archivedAt: null,
    linked: true,
    title: "Plan lumbar",
    practitionerId: "pr-1",
    practitionerName: "Lic. Pérez",
    serviceId: "svc-1",
    serviceName: "Sesión kinésica",
    locationId: "loc-1",
    totalLive: 10,
    done: 2,
    sinTurno: 0,
    nextSession: null,
    updatedAt: new Date("2026-11-20T15:00:00.000Z"),
    createdAt: new Date("2026-11-01T15:00:00.000Z"),
    notes: null,
    pricingMode: "PER_SESSION",
    balance: balance({ deposit: { status: "PENDING", amountCents: 20_000_00, paidVia: null, requestedCents: 20_000_00 } }),
    sessions: [],
    ...over,
  } as PlanDTO;
}

describe("[CF6-PSM-U-PLAN6] card del plan: chip «Seña pendiente» en el encabezado", () => {
  const count = (html: string) => html.split('data-plan-deposit="pending"').length - 1;

  it("plegada: el chip está en el encabezado; abierta: no se repite en el cuerpo", () => {
    const folded = render(<PlanCard plan={plan()} patientId="pat-1" permissions={PRO} onOpenEditor={noop} onChanged={noop} />);
    expect(folded).toContain("Seña pendiente");
    expect(count(folded)).toBe(1);
    const open = render(<PlanCard plan={plan()} patientId="pat-1" permissions={PRO} focused onOpenEditor={noop} onChanged={noop} />);
    expect(count(open)).toBe(1);
    expect(open).toContain('data-testid="plan-balance"');
  });

  it("sin seña pendiente, o con el plan archivado, no hay chip", () => {
    const paid = plan({ balance: balance({ deposit: { status: "PAID", amountCents: 20_000_00, paidVia: "ONLINE", requestedCents: 0 } }) });
    expect(render(<PlanCard plan={paid} patientId="pat-1" permissions={PRO} onOpenEditor={noop} onChanged={noop} />)).not.toContain("Seña pendiente");
    const archived = plan({ archivedAt: new Date("2026-11-21T15:00:00.000Z") });
    expect(render(<PlanCard plan={archived} patientId="pat-1" permissions={PRO} onOpenEditor={noop} onChanged={noop} />)).not.toContain("Seña pendiente");
  });
});

describe("[CF6-PSM-U-PLAN7] C-PSM16 cableado de la card al panel (INT-W3, W3-REV-2 / PSM-U-PLAN-H1)", () => {
  it("la card pasa estado, responsable y la versión del CAS de archivar/restaurar; la sección la reenvía al panel", () => {
    const card = src("components/planes/plan-card.tsx");
    expect(card).toMatch(
      /<PlanPaymentsSection [^>]*plan=\{\{ status: plan\.status, practitionerId: plan\.practitionerId, updatedAt: target\.updatedAt \}\}/
    );
    // `target.updatedAt` es la misma versión que usan archivar y restaurar (no una copia propia).
    expect(card).toMatch(/archivePlan\(\{ programId: plan\.id, expectedUpdatedAt: target\.updatedAt \}\)/);
    const section = src("components/planes/plan-payments-section.tsx");
    expect(section).toMatch(/<PlanPaymentsPanel [^>]*plan=\{plan\} \/>/);
    // Solo el tipo: el panel sigue diferido (`dynamic`), sin import estático.
    expect(section).toContain('import type { PlanRuleTarget } from "@/components/planes/plan-payments-panel";');
    expect(section).not.toMatch(/^import \{[^}]*\} from "@\/components\/planes\/plan-payments-panel"/m);
  });
});

// ── Cierre Z (ZF2) ───────────────────────────────────────────────────────────────────────────────────────────────────

describe("[CF6-ZF2] cierre Z de CF6b · panel del plan (ZB-5, ZB-13, ZB-17, ZB-19)", () => {
  type Live = NonNullable<PlanPaymentPanelDTO["liveLink"]>;
  const live = (o: Partial<Live> = {}): Live => ({
    chargeId: "oc-1",
    status: "ACTIVE",
    amountCents: 20_000_00,
    expiresAt: "2026-11-25T15:00:00.000Z",
    url: "https://pagar.example/x",
    ...o,
  });

  it("[CF6-PSM-ZF2-10] ZB-5: el link vivo dice de qué es y cada drawer avisa que anula el del otro propósito", () => {
    expect(liveLinkPurpose(null)).toBeNull();
    expect(liveLinkPurpose(live())).toBeNull(); // DTO sin la clave: como antes, sin afirmar nada
    expect(liveLinkPurpose(live({ purpose: "deposit" }))).toBe("deposit");
    // Drawer de la seña con el link del plan vivo, y al revés.
    expect(linkReplaceNotice(live({ purpose: "plan" }), "deposit")).toBe(PLAN_DEPOSIT_UI_COPY.replacesPlanLink);
    expect(linkReplaceNotice(live({ purpose: "deposit" }), "plan")).toBe(PLAN_DEPOSIT_UI_COPY.replacesDepositLink);
    // El mismo propósito (el server reusa o reemplaza el suyo), en proceso (no se genera) o sin saber: nada.
    expect(linkReplaceNotice(live({ purpose: "deposit" }), "deposit")).toBeNull();
    expect(linkReplaceNotice(live({ purpose: "plan", status: "AUTHORIZED" }), "deposit")).toBeNull();
    expect(linkReplaceNotice(live(), "plan")).toBeNull();
    expect(linkReplaceNotice(null, "plan")).toBeNull();
    expect(PLAN_DEPOSIT_UI_COPY.replacesPlanLink).toBe("Hay un link de pago del plan vivo: al generar el de la seña, ese se anula.");
    expect(PLAN_DEPOSIT_UI_COPY.replacesDepositLink).toBe(
      "Hay un link de la seña vivo: al generar el del plan, ese se anula. Lo que se pague del plan también cubre la seña."
    );
    // La fila del link vivo: «Link de la seña vivo por $X» o el de siempre.
    const dep = render(<LiveLinkRow url="https://pagar.example/x" amountCents={20_000_00} expiresAt="2026-11-25T15:00:00.000Z" purpose="deposit" onCopied={noop} />);
    expect(dep).toContain(`Link de la seña vivo por ${formatARS(20_000_00)} · vence`);
    expect(dep).toContain('data-live-purpose="deposit"');
    const plan = render(<LiveLinkRow url="https://pagar.example/x" amountCents={20_000_00} expiresAt="2026-11-25T15:00:00.000Z" purpose="plan" onCopied={noop} />);
    expect(plan).toContain(`Link de pago vivo por ${formatARS(20_000_00)} · vence`);
    // El panel pasa la línea a los dos drawers.
    const panel = src("components/planes/plan-payments-panel.tsx");
    expect(panel).toContain('replaces={linkReplaceNotice(live, "deposit")}');
    expect(panel).toContain('replaces={linkReplaceNotice(live, "plan")}');
  });

  it("[CF6-PSM-ZF2-11] ZB-13: «Aplicar la regla vigente» sigue el gate del server (`canApplyRule`); sin la clave, `canEditMode`", () => {
    expect(planRuleApplicable({ ...PANEL, canApplyRule: false }, TARGET, false)).toBe(false);
    expect(planRuleApplicable({ ...PANEL, canEditMode: false, canApplyRule: true }, TARGET, false)).toBe(true);
    expect(planRuleApplicable(PANEL, TARGET, false)).toBe(true);
    expect(showApplyRuleButton({ ...PANEL, canApplyRule: false }, TARGET, false, view())).toBe(false);
  });

  it("[CF6-PSM-ZF2-12] ZB-17 / ZB-19: hint de C-PSM16 y «Perdonar seña» irreversible (`danger`, «Perdonando…»)", () => {
    expect(APPLY_RULE_COPY.hint).toBe("Este plan se creó sin cargo por ausencia. Podés aplicarle el que hoy rige para los planes nuevos.");
    expect(PLAN_DEPOSIT_UI_COPY.waiveConfirm.tone).toBe("danger");
    const busy = render(
      <PlanDepositRow deposit={dep()} buttons={planDepositButtons(dep(), false)} busy busyKey="waive" onCollect={noop} onUncollect={noop} onWaive={noop} onLink={noop} />
    );
    expect(busy).toContain("Perdonando…");
    expect(busy).not.toContain("Guardando…");
  });
});

describe("[CF6-PSM-ZF2-13] W3-REV-6: anular el cobro / perdonar la seña confirman ANTES de escribir", () => {
  it("confirmar → acción; «Volver» no escribe; el código del server decide si se relee", async () => {
    const calls: string[] = [];
    let asked: ConfirmOptions | null = null;
    const confirmAs = (answer: boolean) => async (o: ConfirmOptions) => {
      calls.push("confirm");
      asked = o;
      return answer;
    };
    const act = (r: { ok: true } | { ok: false; code?: string }) => async () => {
      calls.push("act");
      return r;
    };
    expect(await planDepositTransitionFlow({ kind: "waive", confirm: confirmAs(true), act: act({ ok: true }) })).toBe("done");
    expect(calls).toEqual(["confirm", "act"]);
    expect(asked).toBe(PLAN_DEPOSIT_UI_COPY.waiveConfirm);

    calls.length = 0;
    expect(await planDepositTransitionFlow({ kind: "uncollect", confirm: confirmAs(false), act: act({ ok: true }) })).toBe("cancelled");
    expect(calls).toEqual(["confirm"]);
    expect(asked).toBe(PLAN_DEPOSIT_UI_COPY.uncollectConfirm);

    expect(await planDepositTransitionFlow({ kind: "uncollect", confirm: confirmAs(true), act: act({ ok: false, code: "stale" }) })).toBe("reload");
    expect(await planDepositTransitionFlow({ kind: "waive", confirm: confirmAs(true), act: act({ ok: false, code: "forbidden" }) })).toBe("failed");
    expect(await planDepositTransitionFlow({ kind: "waive", confirm: confirmAs(true), act: act({ ok: false }) })).toBe("failed");
  });

  it("el panel usa el flujo y arma la clave adentro de `act` (después de confirmar)", () => {
    const panel = src("components/planes/plan-payments-panel.tsx");
    expect(panel).toContain("await planDepositTransitionFlow({");
    expect(panel.indexOf("act: async () => {\n        const input = { depositId: dep.id, expectedUpdatedAt: dep.updatedAt, idempotencyKey: newKey() };")).toBeGreaterThan(-1);
  });
});
