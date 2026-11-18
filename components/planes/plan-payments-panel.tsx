"use client";

/**
 * [PP-STAFF3] «Pagos del plan» en el detalle del plan (C-PP-M5; P3, P5, P6; plan §33 §5.5 W4). Diferido: lo baja la
 * card por `next/dynamic` recién al abrirse (`PlanPaymentsSection`), y pide su lectura (`getPlanPaymentPanel`) al montar.
 *
 * Qué muestra, de arriba abajo:
 *   1. «Cobro desde el portal»: el modo del plan (o «como el consultorio») y «Cambiar» → drawer con el radio (D-PP-18).
 *      Solo quien edita el plan (`plans.manage`); el modo decide SOLO los botones del portal (P6).
 *   2. El link de pago del plan vivo (si hay) con «Copiar link»; en proceso en Mercado Pago → el aviso, sin botón.
 *   3. «Link de pago del plan» (P6: el staff puede siempre, sin mirar el modo) → drawer: genera o reusa
 *      (`planLinkAction` en el server: mismo monto y vigente = el mismo; otro monto = anula y crea) y comparte.
 *   4. «Crédito del plan» (pagado − asignado, E-2) con «Aplicar crédito» (`applyPlanCredit`).
 *   5. Los turnos cubiertos por el plan («Pagado con el plan» / «Parte paga con el plan $ X», D-PLANPAY-6), de cualquier
 *      profesional (P5).
 *
 * Toda escritura por `useSaveAction` (AGENTS §5). Después de escribir: `onChanged` (la card recarga planes y saldos, así
 * el P3 de arriba se actualiza) + relectura del panel.
 *
 * CF6b (PSM-U-PLAN; C-PSM4, C-PSM5, C-PSM9, C-PSM16):
 *   - «Seña del plan»: el estado lo arma el server (`deposit.label`) y las banderas `can*` dicen qué botón va. «Cobrar
 *     seña» abre un drawer con el medio de pago (C-AS2, sin preselección); «Anular cobro» y «Perdonar seña» confirman con
 *     `useConfirm` ANTES de escribir; «Link de la seña» es el mismo drawer del link del plan con `purpose: "deposit"`. La
 *     versión del CAS de las tres actions es `deposit.updatedAt`; `stale` relee el panel.
 *   - «Cargos por ausencia pendientes» (C-PSM9): la parte de «Debe del plan» que no es «Falta pagar».
 *   - «Aplicar la regla vigente» (C-PSM16): solo un plan SIN foto (`planRuleId === null`), vivo (ACTIVE/PAUSED, sin
 *     archivar; D-INT-W2-1) y con la multa prendida en la regla vigente DEL RESPONSABLE (W1-REV-7). La regla se pide en
 *     diferido (`getPlanPolicyForPlan`) al montar el panel, nunca en el first load.
 *   - Las actions nuevas bajan por `import()` recién al usarlas (molde `setPlanPaymentMode` del editor): un import
 *     estático de un `"use server"` hace que los render tests evalúen la sesión al cargar el módulo.
 */
import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { Button } from "@/components/ui/button";
import { Drawer, DRAWER_FOOTER_ATTR } from "@/components/ui/drawer";
import { useConfirm, type ConfirmOptions } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { useSaveAction } from "@/hooks/use-save-action";
import { formatARS } from "@/lib/format";
import { formatArDateTime } from "@/lib/mp-receipt";
import { MAX_ONLINE_CHARGE_CENTS } from "@/lib/online-charge-logic";
import { applyPlanCredit, createPlanPaymentLink } from "@/lib/plan-payments";
import { getPlanPaymentPanel, setPlanPaymentMode } from "@/lib/plan-payments-staff";
import {
  PLAN_DEPOSIT_PANEL_COPY as DC,
  PLAN_MODE_COPY,
  PLAN_PAYMENTS_PANEL_COPY as C,
  type PlanPaymentPanelAllocation,
  type PlanPaymentPanelDeposit,
  type PlanPaymentPanelDTO,
  type PlanPaymentPanelResult,
} from "@/lib/plan-payments-staff-types";
import { PLAN_DEPOSIT_COPY } from "@/lib/plan-deposit-types";
import type { PlanPolicyForPlanView } from "@/lib/plan-policy-internal";
import type { ProgramStatusValue } from "@/lib/plans-read-types";
import { PAYMENT_METHOD_LABEL, type PaymentMethod } from "@/lib/payment-method";
import { PaymentMethodPicker, rememberPaymentMethod } from "@/components/billing/payment-method-picker";
import { PlanPaymentModeField, type PlanPaymentModeValue } from "@/components/planes/plan-payment-mode-field";
import tap from "@/components/planes/planes-mobile.module.css";

// El compartir (WhatsApp, email) ya es diferido en el resto de las superficies (§25.11): acá también.
const PaymentLinkShare = dynamic(() => import("@/components/payments/payment-link-share").then((m) => m.PaymentLinkShare), {
  ssr: false,
});

// ── Actions de CF6b, diferidas (ver la cabecera) ────────────────────────────────────────────────────────────────────

type DepositActionResult = Awaited<ReturnType<typeof import("@/lib/plan-deposits").collectPlanDeposit>>;
type ApplyRuleResult = Awaited<ReturnType<typeof import("@/lib/plans-edit").applyPlanPolicyRule>>;
type PolicyForPlanResult = Awaited<ReturnType<typeof import("@/lib/plan-policy").getPlanPolicyForPlan>>;

const collectPlanDepositAction = async (i: { depositId: string; method: PaymentMethod; expectedUpdatedAt: string; idempotencyKey: string }): Promise<DepositActionResult> =>
  (await import("@/lib/plan-deposits")).collectPlanDeposit(i);
const uncollectPlanDepositAction = async (i: { depositId: string; expectedUpdatedAt: string; idempotencyKey: string }): Promise<DepositActionResult> =>
  (await import("@/lib/plan-deposits")).uncollectPlanDeposit(i);
const waivePlanDepositAction = async (i: { depositId: string; expectedUpdatedAt: string; idempotencyKey: string }): Promise<DepositActionResult> =>
  (await import("@/lib/plan-deposits")).waivePlanDeposit(i);
const applyPlanPolicyRuleAction = async (i: { programId: string; expectedUpdatedAt: string; expectedPlanRuleId: string }): Promise<ApplyRuleResult> =>
  (await import("@/lib/plans-edit")).applyPlanPolicyRule(i);
const getPlanPolicyForPlanAction = async (i: { practitionerId: string | null }): Promise<PolicyForPlanResult> =>
  (await import("@/lib/plan-policy")).getPlanPolicyForPlan(i);

export type Load = { kind: "loading" } | { kind: "error"; error: string } | { kind: "hidden" } | { kind: "ready"; data: PlanPaymentPanelDTO };

/**
 * Lo que el panel necesita del plan para C-PSM16 y que el DTO del panel no trae: estado, responsable y la versión del
 * CAS (`PlanEditTarget.updatedAt`, la misma de archivar/restaurar desde la card). Lo pasa la card por la sección.
 */
export type PlanRuleTarget = { status: ProgramStatusValue; practitionerId: string | null; updatedAt: string };

export type PlanPaymentsPanelProps = {
  programId: string;
  /** «Falta pagar» del saldo del plan (P3, `PlanBalanceDTO.dueCents`; null = sin precio). */
  dueCents: number | null;
  archived: boolean;
  /** Después de escribir: la card recarga planes y saldos. */
  onChanged: () => void;
  /** C-PSM16. Ausente = no se ofrece «Aplicar la regla vigente» (la sección todavía no lo pasa: handoff a INT-W3). */
  plan?: PlanRuleTarget;
};

/**
 * Texto de cada turno cubierto (puro, para el test). C-PSM15: el rótulo lo arma el server (`label`, igual para la plata
 * de un pago del plan y la de la seña); el armado local queda solo para un DTO sin `label` (fixtures de antes de CF6b).
 */
export function allocationLine(a: PlanPaymentPanelAllocation): { when: string; label: string } {
  const dead = a.bookingStatus === "CANCELLED" || a.bookingStatus === "NO_SHOW";
  return {
    when: formatArDateTime(a.scheduledFor),
    label: a.label ?? [a.covered ? C.allocationCovered : C.allocationPart(formatARS(a.cents)), dead ? C.allocationDead : null].filter(Boolean).join(" · "),
  };
}

// ── Seña del plan (C-PSM4, C-PSM5) ──────────────────────────────────────────────────────────────────────────────────

/** Copy de sesión de PSM-U-PLAN (defaults para ZB; los literales de contrato vienen de `PLAN_DEPOSIT_COPY`). */
export const PLAN_DEPOSIT_UI_COPY = {
  collectTitle: "Cobrar la seña del plan",
  collectAmount: (amount: string) => `Se registra la seña del plan: ${amount}. Cubre los turnos del plan en orden de fecha.`,
  collectConfirm: (amount: string) => `Cobrar ${amount}`,
  collectBusy: "Cobrando…",
  methodRequired: "Elegí cómo pagó.",
  collected: (amount: string, method: PaymentMethod) => `Seña cobrada · ${amount} · ${PAYMENT_METHOD_LABEL[method]}`,
  collectDirty: "Elegiste un medio de pago y no cobraste la seña. ¿Lo descartás?",
  uncollectConfirm: {
    title: "¿Anular el cobro de la seña?",
    message: "La seña vuelve a quedar pendiente y deja de cubrir los turnos del plan. Sale de la Caja del día en que se cobró.",
    confirmLabel: "Anular cobro",
    cancelLabel: "Volver",
    tone: "danger",
  } satisfies ConfirmOptions,
  uncollected: "Listo: anulamos el cobro de la seña",
  waiveConfirm: {
    title: "¿Perdonar la seña?",
    message: "No se le pide más la seña al paciente y no se puede volver a pedir. Si había un link de la seña, se anula.",
    confirmLabel: "Perdonar seña",
    cancelLabel: "Volver",
    // ZB-19 (CF6b ZF2): perdonar la seña es irreversible (D-CF6-B17), como el perdón del cargo, que ya es `danger`.
    tone: "danger",
  } satisfies ConfirmOptions,
  waived: "Listo: la seña quedó perdonada",
  linkAmount: (amount: string) => `Se cobra la seña del plan: ${amount}.`,
  linkHint: "Lo pagado es crédito del plan: cubre los turnos del plan en orden de fecha, de cualquier profesional.",
  linkNew: "Link de la seña listo.",
  // ZB-5 (CF6b ZF2): M28 deja UN link vivo por plan; generar el de un propósito anula el del otro sin avisar.
  liveLink: (amount: string, until: string) => `Link de la seña vivo por ${amount} · vence ${until}`,
  replacesPlanLink: "Hay un link de pago del plan vivo: al generar el de la seña, ese se anula.",
  replacesDepositLink: "Hay un link de la seña vivo: al generar el del plan, ese se anula. Lo que se pague del plan también cubre la seña.",
} as const;

export type PlanDepositButtons = { collect: boolean; uncollect: boolean; waive: boolean; link: boolean; blocked: string | null };

/**
 * Qué botones van en la fila de la seña (puro). Las banderas son del server (`can*`, bajo el mismo gate que la action);
 * acá solo se apaga lo que un plan archivado ya no admite: cobrar y el link (PSM-DEP-D2). Anular y perdonar valen con el
 * plan cerrado (C-PSM11: devolver la seña es «Anular cobro»). `blocked` = por qué no se cobra una seña PENDING
 * (D-INT-W1-1 `covered` o un pago en proceso); con `covered`, «Perdonar seña» queda al lado si el actor puede.
 */
export function planDepositButtons(d: PlanPaymentPanelDeposit, archived: boolean): PlanDepositButtons {
  const pending = d.status === "PENDING";
  return {
    collect: pending && d.canCollect && d.collectBlocked == null && !archived,
    uncollect: d.status === "PAID" && d.paidVia === "MANUAL" && d.canUncollect,
    waive: pending && d.canWaive,
    link: pending && d.canLink && !archived,
    blocked: pending && !archived ? d.collectBlocked : null,
  };
}

/** El error de «Cobrar seña» que se muestra: con `covered`, SIEMPRE el literal de D-INT-W1-1 (no otro texto del server). */
export function collectDepositErrorText(code: string | undefined, error: string): string {
  return code === "covered" ? PLAN_DEPOSIT_COPY.collectCovered : error;
}

/** Códigos de las actions de la seña que dicen «lo que mostraste ya cambió»: se relee el panel. */
const DEPOSIT_RELOAD_CODES = new Set(["stale", "notPending", "covered", "inFlight", "planClosed", "notFound", "used"]);

/**
 * W3-REV-6 (CF6b ZF2): «Anular cobro» / «Perdonar seña» como flujo puro, para testear el orden: el `useConfirm` va
 * ANTES de escribir (nunca adentro de `save.run`), «Volver» no escribe, y la clave de idempotencia se arma en `act`
 * (una por confirmación). `reload` = el server dijo que lo mostrado ya cambió (se relee el panel).
 */
export async function planDepositTransitionFlow(deps: {
  kind: "uncollect" | "waive";
  confirm: (o: ConfirmOptions) => Promise<boolean>;
  act: () => Promise<{ ok: true } | { ok: false; code?: string }>;
}): Promise<"cancelled" | "done" | "reload" | "failed"> {
  const ok = await deps.confirm(deps.kind === "uncollect" ? PLAN_DEPOSIT_UI_COPY.uncollectConfirm : PLAN_DEPOSIT_UI_COPY.waiveConfirm);
  if (!ok) return "cancelled";
  const r = await deps.act();
  if (r.ok) return "done";
  return r.code && DEPOSIT_RELOAD_CODES.has(r.code) ? "reload" : "failed";
}

// ── «Aplicar la regla vigente» (C-PSM16) ────────────────────────────────────────────────────────────────────────────

/**
 * ZB-13 (CF6b ZF2): `canApplyRule` es el gate del server (responsable del plan o el Titular, sin soporte). Antes se
 * miraba solo `canEditMode` y el botón le salía a cualquiera con `plans.manage`, que el server rechazaba
 * (`applyRuleForbidden`). Sin la clave (DTO de antes), `canEditMode` como hasta ahora.
 */
type PlanRuleGate = Pick<PlanPaymentPanelDTO, "planRuleId" | "canEditMode" | "canApplyRule">;

/** El plan admite la acción (sin mirar la regla): sin foto, vivo y sin archivar, con responsable y quien puede aplicarla. */
export function planRuleApplicable(d: PlanRuleGate, plan: PlanRuleTarget | undefined, archived: boolean): plan is PlanRuleTarget {
  if (!plan || archived || !(d.canApplyRule ?? d.canEditMode)) return false;
  // `undefined` = DTO sin la clave (fixture de antes de CF6b): no se sabe si tiene foto → no se ofrece.
  if (d.planRuleId !== null) return false;
  if (plan.status !== "ACTIVE" && plan.status !== "PAUSED") return false;
  return plan.practitionerId != null;
}

/** El botón: además, la regla vigente del responsable tiene la multa prendida y hay versión que escribir. */
export function showApplyRuleButton(
  d: PlanRuleGate,
  plan: PlanRuleTarget | undefined,
  archived: boolean,
  view: Pick<PlanPolicyForPlanView, "hasFee" | "snapshotId"> | null
): boolean {
  return planRuleApplicable(d, plan, archived) && view != null && view.hasFee && view.snapshotId != null;
}

/** «$X» de C-PSM16: fija → «de $X»; porcentaje → «del N % del precio de la sesión» (la multa del plan, C-PSM8). */
export function applyRuleFeePhrase(view: Pick<PlanPolicyForPlanView, "feeFixedCents" | "rule">): string {
  if (view.feeFixedCents != null) return `de ${formatARS(view.feeFixedCents)}`;
  const bps = view.rule?.feePercentBps ?? 0;
  const whole = Math.floor(bps / 100);
  const frac = String(bps % 100).padStart(2, "0").replace(/0+$/, "");
  return `del ${frac ? `${whole},${frac}` : whole} % del precio de la sesión`;
}

/**
 * C-PSM16: el mensaje del `useConfirm`. CF6d · ZB-18 de CF6b (decisión de Martin del 18-nov): nombra solo el motivo que
 * la regla tiene prendido. Con los dos decía «falta o se cancela tarde» aunque la regla cobrara solo uno, y el confirm
 * prometía un cargo que después no salía. Con los dos prendidos, o sin la regla en la lectura (no se sabe cuál), queda el
 * literal de C-PSM16 (`[CF6D-UIX3]`).
 */
export function applyRuleConfirmMessage(view: Pick<PlanPolicyForPlanView, "feeFixedCents" | "rule">): string {
  const noShow = view.rule?.feeOnNoShow === true;
  const late = view.rule?.feeOnLateCancel === true;
  const when =
    noShow && !late
      ? "si el paciente falta a una sesión de este plan"
      : late && !noShow
        ? "si se cancela tarde una sesión de este plan"
        : "si el paciente falta o se cancela tarde una sesión de este plan";
  return `Desde ahora, ${when}, se puede cobrar un cargo ${applyRuleFeePhrase(view)}. No se le pide seña.`;
}

export const APPLY_RULE_COPY = {
  button: "Aplicar la regla vigente",
  // ZB-17 (CF6b ZF2): «el de la regla de los planes de hoy» era confuso.
  hint: "Este plan se creó sin cargo por ausencia. Podés aplicarle el que hoy rige para los planes nuevos.",
  title: "¿Aplicar la regla vigente?",
  confirmLabel: "Aplicar",
  cancelLabel: "Volver",
  busy: "Aplicando…",
  done: "Listo: el plan ya tiene el cargo por ausencia",
} as const;

export type ApplyRuleFlowOutcome = "cancelled" | "applied" | "rule-changed" | "stale" | "failed";

/**
 * El flujo de C-PSM16 (puro respecto de React; lo prueba `[CF6-PSM-U-PLAN3]` con dependencias falsas): primero el
 * `useConfirm` con el monto de la regla que se muestra, DESPUÉS la action con `expectedPlanRuleId` = el `snapshotId` de
 * esa misma lectura (si la vigente cambió mientras se confirmaba, el server devuelve `rule-changed` y se vuelve a leer).
 */
export async function applyPlanRuleFlow(deps: {
  programId: string;
  plan: PlanRuleTarget;
  view: Pick<PlanPolicyForPlanView, "feeFixedCents" | "rule" | "snapshotId">;
  confirm: (o: ConfirmOptions) => Promise<boolean>;
  /** `save.run` + la action: devuelve el resultado crudo, o null si `run` no la llamó (en vuelo). */
  apply: (i: { programId: string; expectedUpdatedAt: string; expectedPlanRuleId: string }) => Promise<ApplyRuleResult | null>;
}): Promise<ApplyRuleFlowOutcome> {
  const { view } = deps;
  if (!view.snapshotId) return "failed";
  const ok = await deps.confirm({
    title: APPLY_RULE_COPY.title,
    message: applyRuleConfirmMessage(view),
    confirmLabel: APPLY_RULE_COPY.confirmLabel,
    cancelLabel: APPLY_RULE_COPY.cancelLabel,
  });
  if (!ok) return "cancelled";
  const r = await deps.apply({ programId: deps.programId, expectedUpdatedAt: deps.plan.updatedAt, expectedPlanRuleId: view.snapshotId });
  if (!r) return "failed";
  if (r.ok) return "applied";
  if ("kind" in r && r.kind === "rule-changed") return "rule-changed";
  if ("kind" in r && r.kind === "stale") return "stale";
  return "failed";
}

/**
 * ZB-5: de qué es el link vivo (`liveLink.purpose`, del server). Sin la clave (DTO de antes) → `null` y se pinta como
 * antes («Link de pago vivo…»), sin avisar de un reemplazo que no se puede afirmar.
 */
export function liveLinkPurpose(live: PlanPaymentPanelDTO["liveLink"]): "deposit" | "plan" | null {
  return live?.purpose ?? null;
}

/** ZB-5: la línea del drawer de un link cuando hay un link ACTIVE del OTRO propósito (que se anula al generar). */
export function linkReplaceNotice(live: PlanPaymentPanelDTO["liveLink"], drawer: "plan" | "deposit"): string | null {
  if (!live || live.status !== "ACTIVE") return null;
  const p = liveLinkPurpose(live);
  if (p === null || p === drawer) return null;
  return drawer === "deposit" ? PLAN_DEPOSIT_UI_COPY.replacesPlanLink : PLAN_DEPOSIT_UI_COPY.replacesDepositLink;
}

/** ¿Se ofrece «Link de pago del plan»? (puro). P6: sin mirar el modo; el server decide el monto y lo demás. */
export function showPlanLinkButton(d: Pick<PlanPaymentPanelDTO, "canCollect" | "linkable" | "liveLink">, dueCents: number | null, archived: boolean): boolean {
  if (archived || !d.canCollect || !d.linkable) return false;
  if (d.liveLink?.status === "AUTHORIZED") return false; // en proceso: el server lo bloquearía igual (in-flight)
  return (dueCents ?? 0) > 0;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

const sectionTitle: CSSProperties = { margin: 0, fontSize: 12, fontWeight: 700, letterSpacing: "0.04em", textTransform: "uppercase", color: "var(--navy-400)" };
const rowLine: CSSProperties = { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", justifyContent: "space-between" };
const muted: CSSProperties = { margin: 0, fontSize: 12.5, color: "var(--navy-500)", lineHeight: 1.45 };

/**
 * Qué pinta el panel con la respuesta de `getPlanPaymentPanel`. Sin permiso (ni cobra ni edita el plan) el panel no
 * aparece: no es un error que haya que mostrar. Hallazgo 160 (W4R-6): se decide por `code: "no-access"`, no por el
 * texto del error (antes se comparaba el prefijo del copy de NO_ACCESS, que un cambio de copy rompía). `[PP-ZF4-3]`.
 */
export function planPaymentPanelLoad(r: PlanPaymentPanelResult): Load {
  if (r.ok) return { kind: "ready", data: r.data };
  return r.code === "no-access" ? { kind: "hidden" } : { kind: "error", error: r.error };
}

export function PlanPaymentsPanel({ programId, dueCents, archived, onChanged, plan }: PlanPaymentsPanelProps) {
  const toast = useToast();
  const confirm = useConfirm();
  const save = useSaveAction();
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [reload, setReload] = useState(0);
  const [drawer, setDrawer] = useState<"mode" | "link" | "deposit-link" | "deposit-collect" | null>(null);
  // C-PSM16: la regla vigente del RESPONSABLE (W1-REV-7), leída en diferido solo si el plan admite la acción.
  const [ruleView, setRuleView] = useState<PlanPolicyForPlanView | null>(null);
  const [ruleReload, setRuleReload] = useState(0);

  useEffect(() => {
    let alive = true;
    getPlanPaymentPanel({ programId })
      .then((r) => {
        if (!alive) return;
        setLoad(planPaymentPanelLoad(r));
      })
      .catch(() => {
        if (alive) setLoad({ kind: "error", error: C.loadError });
      });
    return () => {
      alive = false;
    };
  }, [programId, reload]);

  // La clave de la lectura de la regla: el responsable, solo cuando el plan la admite (sin foto, vivo, quien edita).
  const ruleFor = load.kind === "ready" && planRuleApplicable(load.data, plan, archived) ? plan!.practitionerId : null;
  useEffect(() => {
    if (!ruleFor) {
      setRuleView(null);
      return;
    }
    let alive = true;
    getPlanPolicyForPlanAction({ practitionerId: ruleFor })
      .then((r) => {
        if (alive) setRuleView(r.ok ? r.data : null);
      })
      .catch(() => {
        // Informativo: sin la regla no se ofrece el botón (nada que avisar).
        if (alive) setRuleView(null);
      });
    return () => {
      alive = false;
    };
  }, [ruleFor, ruleReload]);

  const refresh = useCallback(() => {
    setReload((n) => n + 1);
    onChanged();
  }, [onChanged]);

  if (load.kind === "hidden") return null;
  if (load.kind === "loading") {
    return (
      <p aria-busy="true" style={muted}>
        {C.loading}
      </p>
    );
  }
  if (load.kind === "error") {
    return (
      <div role="alert" style={{ ...rowLine, justifyContent: "flex-start" }}>
        <span style={{ fontSize: 12.5, color: "var(--danger-fg)" }}>{load.error}</span>
        <Button type="button" variant="ghost" size="md" onClick={() => setReload((n) => n + 1)}>
          {C.retry}
        </Button>
      </div>
    );
  }

  const d = load.data;
  const live = d.liveLink;
  const applyCredit = async () => {
    const out = await save.run(() => applyPlanCredit({ programId }), {
      key: "credit",
      success: (r) => C.creditApplied(r.coveredBookings),
    });
    if (out.kind === "ok") refresh();
  };

  // ── Seña: anular el cobro y perdonar (confirmación ANTES de escribir; una clave por confirmación) ──
  const depositTransition = async (dep: PlanPaymentPanelDeposit, kind: "uncollect" | "waive") => {
    const outcome = await planDepositTransitionFlow({
      kind,
      confirm,
      act: async () => {
        const input = { depositId: dep.id, expectedUpdatedAt: dep.updatedAt, idempotencyKey: newKey() };
        let code: string | undefined;
        const out = await save.run(
          async () => {
            const r = await (kind === "uncollect" ? uncollectPlanDepositAction(input) : waivePlanDepositAction(input));
            if (!r.ok) code = r.code;
            return r;
          },
          { key: kind, success: kind === "uncollect" ? PLAN_DEPOSIT_UI_COPY.uncollected : PLAN_DEPOSIT_UI_COPY.waived }
        );
        return out.kind === "ok" ? { ok: true } : { ok: false, code: out.kind === "rejected" ? code : undefined };
      },
    });
    if (outcome === "done") refresh();
    else if (outcome === "reload") setReload((n) => n + 1);
  };

  // ── C-PSM16 ──
  const showApply = showApplyRuleButton(d, plan, archived, ruleView);
  const applyRule = async () => {
    if (!plan || !ruleView) return;
    const outcome = await applyPlanRuleFlow({
      programId,
      plan,
      view: ruleView,
      confirm,
      apply: async (input) => {
        let raw: ApplyRuleResult | null = null;
        await save.run(
          async () => {
            raw = await applyPlanPolicyRuleAction(input);
            return raw;
          },
          { key: "rule", success: APPLY_RULE_COPY.done }
        );
        return raw;
      },
    });
    if (outcome === "applied") {
      setRuleView(null);
      refresh();
    } else if (outcome === "rule-changed") {
      // La vigente cambió mientras se confirmaba: el toast ya dijo «Revisá el monto…»; se vuelve a leer la regla.
      setRuleReload((n) => n + 1);
    } else if (outcome === "stale") {
      // El plan cambió (otra pestaña): la card trae la versión nueva del plan y el panel se relee.
      refresh();
    }
  };

  const dep = d.deposit ?? null;
  const depButtons = dep ? planDepositButtons(dep, archived) : null;
  const feesOwed = d.feesOwedCents ?? 0;

  return (
    <div data-testid="plan-payments-panel" style={{ display: "grid", gap: 12 }}>
      {/* 1. Modo de cobro desde el portal */}
      <div style={rowLine} data-plan-mode={d.mode.own ?? "inherit"}>
        <span style={{ fontSize: 13, color: "var(--navy-700)" }}>
          <strong style={{ fontWeight: 700 }}>{PLAN_MODE_COPY.title}:</strong> {PLAN_MODE_COPY.current(d.mode.own, d.mode.clinic)}
        </span>
        {d.canEditMode && !archived && (
          <Button type="button" variant="ghost" size="md" onClick={() => setDrawer("mode")} disabled={save.busy}>
            {PLAN_MODE_COPY.change}
          </Button>
        )}
      </div>

      {/* 2. Link vivo */}
      {live && live.status === "AUTHORIZED" && (
        <p role="status" style={muted}>
          {C.liveLinkInFlight(formatARS(live.amountCents))}
        </p>
      )}
      {live && live.status === "ACTIVE" && live.url && (
        <LiveLinkRow url={live.url} amountCents={live.amountCents} expiresAt={live.expiresAt} purpose={liveLinkPurpose(live)} onCopied={(ok) => (ok ? toast.success(C.copied) : toast.error(C.copyFailed))} />
      )}

      {/* 3. Link de pago del plan (P6) */}
      {showPlanLinkButton(d, dueCents, archived) && (
        <div style={{ display: "grid", gap: 4 }}>
          <div>
            {/* busy-ok: solo abre el drawer (que tiene su propio «Generando…»); se apaga mientras «Aplicar crédito» guarda. */}
            <Button type="button" variant="primary" size="md" onClick={() => setDrawer("link")} disabled={save.busy}>
              {C.link}
            </Button>
          </div>
          <p style={muted}>{linkReplaceNotice(live, "plan") ?? (live?.status === "ACTIVE" ? C.liveLinkReplace : C.linkHint)}</p>
        </div>
      )}
      {d.inProcessCents > 0 && !(live && live.status === "AUTHORIZED") && <p style={muted}>{C.inProcess(formatARS(d.inProcessCents))}</p>}

      {/* CF6b · Seña del plan (C-PSM4/5) */}
      {dep && depButtons && (
        <PlanDepositRow
          deposit={dep}
          buttons={depButtons}
          busy={save.busy}
          busyKey={save.isBusy("uncollect") ? "uncollect" : save.isBusy("waive") ? "waive" : null}
          onCollect={() => setDrawer("deposit-collect")}
          onUncollect={() => void depositTransition(dep, "uncollect")}
          onWaive={() => void depositTransition(dep, "waive")}
          onLink={() => setDrawer("deposit-link")}
        />
      )}

      {/* CF6b · C-PSM9: lo que «Debe del plan» suma a «Falta pagar» (los cargos no son «Pagado» del plan) */}
      {feesOwed > 0 && (
        <p data-testid="plan-fees-owed" style={{ ...muted, color: "var(--warn-fg)", fontWeight: 600 }}>
          {DC.feesOwed(formatARS(feesOwed))}
        </p>
      )}

      {/* 4. Crédito del plan */}
      {d.creditCents > 0 && (
        <div data-testid="plan-credit" style={{ display: "grid", gap: 6, padding: 12, borderRadius: "var(--r-sm)", background: "var(--sky-50)", border: "1px solid var(--sky-200)" }}>
          <div style={rowLine}>
            <span style={{ fontSize: 13, color: "var(--navy-900)" }}>
              <strong style={{ fontWeight: 700 }}>{C.creditTitle}:</strong> <span className="k-mono">{formatARS(d.creditCents)}</span>
            </span>
            {d.canCollect && !archived && (
              <Button type="button" variant="ghost" size="md" busy={save.isBusy("credit")} busyText={C.applyingCredit} disabled={save.busy} onClick={() => void applyCredit()}>
                {C.applyCredit}
              </Button>
            )}
          </div>
          <p style={muted}>{C.creditHint}</p>
        </div>
      )}

      {/* 5. Turnos cubiertos */}
      <div style={{ display: "grid", gap: 6 }}>
        <h4 style={sectionTitle}>{C.allocationsTitle}</h4>
        {d.allocations.length === 0 ? (
          <p style={muted}>{C.noAllocations}</p>
        ) : (
          <ul data-testid="plan-allocations" style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 4 }}>
            {d.allocations.map((a) => {
              const l = allocationLine(a);
              return (
                <li key={a.bookingId} data-booking={a.bookingId} data-covered={a.covered ? "" : undefined} style={{ ...rowLine, fontSize: 12.5, color: "var(--navy-700)" }}>
                  <span>{l.when}</span>
                  <span style={{ fontWeight: 600, color: a.covered ? "var(--lime-700)" : "var(--navy-700)" }}>{l.label}</span>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* CF6b · C-PSM16: plan sin regla, vivo, con la multa prendida en la regla vigente del responsable */}
      {showApply && (
        <div data-testid="plan-apply-rule" style={{ display: "grid", gap: 4 }}>
          <p style={muted}>{APPLY_RULE_COPY.hint}</p>
          <div>
            <Button type="button" variant="ghost" size="md" busy={save.isBusy("rule")} busyText={APPLY_RULE_COPY.busy} disabled={save.busy} onClick={() => void applyRule()}>
              {APPLY_RULE_COPY.button}
            </Button>
          </div>
        </div>
      )}

      {drawer === "deposit-collect" && dep && (
        <PlanDepositCollectDrawer
          deposit={dep}
          onClose={() => setDrawer(null)}
          onCollected={() => {
            setDrawer(null);
            refresh();
          }}
          onOutdated={() => setReload((n) => n + 1)}
        />
      )}
      {drawer === "deposit-link" && dep && (
        <PlanLinkDrawer
          programId={programId}
          purpose="deposit"
          replaces={linkReplaceNotice(live, "deposit")}
          dueCents={dep.requestedCents}
          onClose={() => setDrawer(null)}
          onCreated={() => setReload((n) => n + 1)}
        />
      )}

      {drawer === "mode" && (
        <PlanPaymentModeDrawer
          programId={programId}
          initial={d.mode.own}
          clinic={d.mode.clinic}
          onClose={() => setDrawer(null)}
          onSaved={() => {
            setDrawer(null);
            setReload((n) => n + 1);
          }}
        />
      )}
      {drawer === "link" && (
        <PlanLinkDrawer
          programId={programId}
          replaces={linkReplaceNotice(live, "plan")}
          dueCents={dueCents ?? 0}
          onClose={() => setDrawer(null)}
          onCreated={() => setReload((n) => n + 1)}
        />
      )}
    </div>
  );
}

/** Exportada para el render test. ZB-5: el rótulo dice de qué es el link vivo (seña o plan). */
export function LiveLinkRow({
  url,
  amountCents,
  expiresAt,
  purpose = null,
  onCopied,
}: {
  url: string;
  amountCents: number;
  expiresAt: string;
  purpose?: "deposit" | "plan" | null;
  onCopied: (ok: boolean) => void;
}) {
  const label = purpose === "deposit" ? PLAN_DEPOSIT_UI_COPY.liveLink : C.liveLink;
  return (
    <div data-testid="plan-live-link" data-live-purpose={purpose ?? undefined} style={{ display: "grid", gap: 6 }}>
      <p style={{ margin: 0, fontSize: 12.5, color: "var(--navy-700)" }}>{label(formatARS(amountCents), formatArDateTime(expiresAt))}</p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", minWidth: 0 }}>
        <input className="k-input" readOnly value={url} aria-label={C.link} onFocus={(e) => e.currentTarget.select()} style={{ flex: "1 1 220px", minWidth: 0 }} />
        <Button type="button" variant="ghost" size="md" onClick={() => void copyText(url).then(onCopied)}>
          {C.copy}
        </Button>
      </div>
    </div>
  );
}

// ── Fila «Seña del plan» ────────────────────────────────────────────────────────────────────────────────────────────

/** Exportada para el render test (el panel carga en un efecto y `renderToStaticMarkup` solo ve «Cargando…»). */
export function PlanDepositRow({
  deposit,
  buttons,
  busy,
  busyKey,
  onCollect,
  onUncollect,
  onWaive,
  onLink,
}: {
  deposit: PlanPaymentPanelDeposit;
  buttons: PlanDepositButtons;
  busy: boolean;
  busyKey: "uncollect" | "waive" | null;
  onCollect: () => void;
  onUncollect: () => void;
  onWaive: () => void;
  onLink: () => void;
}) {
  const any = buttons.collect || buttons.uncollect || buttons.waive || buttons.link;
  return (
    <div
      data-testid="plan-deposit"
      data-deposit-status={deposit.status}
      style={{ display: "grid", gap: 6, padding: 12, borderRadius: "var(--r-sm)", border: "1px solid var(--navy-100)" }}
    >
      {/* ZB-1 (CF6b ZF2): título aparte, como «Turnos cubiertos por el plan»; antes «Seña del plan: Seña pendiente: $X»
          (doble rótulo, porque `deposit.label` del server ya empieza con «Seña…»). */}
      <h4 style={sectionTitle}>{DC.title}</h4>
      <span style={{ fontSize: 13, color: "var(--navy-900)" }}>{deposit.label}</span>
      {buttons.blocked && (
        <p data-deposit-blocked="" style={muted}>
          {buttons.blocked}
        </p>
      )}
      {any && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          {/* busy-ok: «Cobrar seña» y «Link de la seña» solo abren su drawer (que tiene su propio «Cobrando…» / «Generando…»). */}
          {buttons.collect && (
            <Button type="button" variant="primary" size="md" onClick={onCollect} disabled={busy}>
              {DC.collect}
            </Button>
          )}
          {buttons.link && (
            <Button type="button" variant="ghost" size="md" onClick={onLink} disabled={busy}>
              {DC.link}
            </Button>
          )}
          {buttons.uncollect && (
            <Button type="button" variant="ghost" size="md" onClick={onUncollect} disabled={busy} busy={busyKey === "uncollect"} busyText="Anulando…">
              {DC.uncollect}
            </Button>
          )}
          {buttons.waive && (
            <Button type="button" variant="ghost" size="md" onClick={onWaive} disabled={busy} busy={busyKey === "waive"} busyText="Perdonando…">
              {DC.waive}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

// ── Drawer «Cobrar seña» (C-PSM4, C-AS2) ────────────────────────────────────────────────────────────────────────────

/**
 * El medio de pago es obligatorio y sin preselección (`PaymentMethodPicker`, molde `FeeCollectModal`): el drawer con el
 * medio elegido y «Cobrar $X» es la confirmación del cobro (no se apila otro diálogo encima). El monto es el de la fila:
 * con «Falta pagar» menor que la seña el server rechaza con `covered` (D-INT-W1-1) y se muestra ese literal.
 */
function PlanDepositCollectDrawer({
  deposit,
  onClose,
  onCollected,
  onOutdated,
}: {
  deposit: PlanPaymentPanelDeposit;
  onClose: () => void;
  onCollected: () => void;
  /** La seña ya no es la que se mostró (stale, covered, en proceso…): el panel se relee detrás del drawer. */
  onOutdated: () => void;
}) {
  const save = useSaveAction({ errorTo: "inline" });
  // Una clave por apertura (PSM-DEP-D5): el reintento tras un error de red es un replay, no un segundo cobro.
  const key = useRef(newKey());
  const [method, setMethod] = useState<PaymentMethod | null>(null);
  const [missing, setMissing] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const amount = formatARS(deposit.amountCents);

  const submit = async () => {
    if (save.busy) return;
    if (!method) {
      setMissing(true);
      return;
    }
    setErrorText(null);
    let code: string | undefined;
    const out = await save.run(
      async () => {
        const r = await collectPlanDepositAction({ depositId: deposit.id, method, expectedUpdatedAt: deposit.updatedAt, idempotencyKey: key.current });
        if (!r.ok) code = r.code;
        return r;
      },
      { key: "collect", success: PLAN_DEPOSIT_UI_COPY.collected(amount, method) }
    );
    if (out.kind === "ok") {
      rememberPaymentMethod(method);
      onCollected();
      return;
    }
    if (out.kind === "rejected") {
      setErrorText(collectDepositErrorText(code, out.error));
      if (code && DEPOSIT_RELOAD_CODES.has(code)) onOutdated();
    }
  };

  const shownError = errorText ?? save.error;
  return (
    <Drawer
      open
      onClose={onClose}
      title={PLAN_DEPOSIT_UI_COPY.collectTitle}
      width={460}
      dirty={method !== null && !save.busy}
      dirtyMessage={PLAN_DEPOSIT_UI_COPY.collectDirty}
    >
      <div className={tap.tapScope} style={{ display: "grid", gap: 14 }} data-testid="plan-deposit-collect">
        <p style={{ margin: 0, fontSize: 14, color: "var(--navy-900)" }}>{PLAN_DEPOSIT_UI_COPY.collectAmount(amount)}</p>
        <PaymentMethodPicker
          value={method}
          onChange={(m) => {
            setMethod(m);
            setMissing(false);
          }}
          disabled={save.busy}
          error={missing ? PLAN_DEPOSIT_UI_COPY.methodRequired : null}
        />
        {shownError && (
          <p role="alert" className="k-alert" style={{ margin: 0 }}>
            {shownError}
          </p>
        )}
        <div {...{ [DRAWER_FOOTER_ATTR]: "" }} style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
          <Button type="button" variant="ghost" size="md" onClick={onClose} disabled={save.busy}>
            Cancelar
          </Button>
          <Button type="button" variant="primary" size="md" onClick={() => void submit()} disabled={save.busy} busy={save.isBusy("collect")} busyText={PLAN_DEPOSIT_UI_COPY.collectBusy}>
            {PLAN_DEPOSIT_UI_COPY.collectConfirm(amount)}
          </Button>
        </div>
      </div>
    </Drawer>
  );
}

// ── Drawer «Cobro desde el portal» ─────────────────────────────────────────────────────────────────────────────────

function PlanPaymentModeDrawer({
  programId,
  initial,
  clinic,
  onClose,
  onSaved,
}: {
  programId: string;
  initial: PlanPaymentModeValue;
  clinic: PlanPaymentPanelDTO["mode"]["clinic"];
  onClose: () => void;
  onSaved: () => void;
}) {
  const save = useSaveAction({ errorTo: "inline" });
  const [value, setValue] = useState<PlanPaymentModeValue>(initial);
  const dirty = value !== initial;
  const submit = async () => {
    if (save.busy) return;
    if (!dirty) return onClose();
    const out = await save.run(() => setPlanPaymentMode({ programId, mode: value }), { key: "mode", success: PLAN_MODE_COPY.saved });
    if (out.kind === "ok") onSaved();
  };
  return (
    <Drawer open onClose={onClose} title={PLAN_MODE_COPY.drawerTitle} width={460} dirty={dirty && !save.busy} dirtyMessage={PLAN_MODE_COPY.dirty}>
      <div className={tap.tapScope} style={{ display: "grid", gap: 14 }}>
        <PlanPaymentModeField value={value} onChange={setValue} clinic={clinic} disabled={save.busy} />
        {save.error && (
          <p role="alert" style={{ margin: 0, fontSize: 13, color: "var(--danger-fg)" }}>
            {save.error}
          </p>
        )}
        <div {...{ [DRAWER_FOOTER_ATTR]: "" }} style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
          <Button type="button" variant="ghost" size="md" onClick={onClose} disabled={save.busy}>
            Cancelar
          </Button>
          <Button type="button" variant="primary" size="md" onClick={() => void submit()} disabled={save.busy || !dirty} busy={save.isBusy("mode")} busyText="Guardando…">
            {PLAN_MODE_COPY.save}
          </Button>
        </div>
      </div>
    </Drawer>
  );
}

// ── Drawer «Link de pago del plan» ─────────────────────────────────────────────────────────────────────────────────

type Created = { chargeId: string; url: string; amountCents: number; expiresAt: string; accountKind: "PRACTITIONER" | "CLINIC"; capped: boolean; reused: boolean };

export const PLAN_LINK_DRAWER_COPY = {
  amount: (amount: string) => `Se cobra lo que falta del plan: ${amount}.`,
  generate: "Generar link",
  account: { CLINIC: "Cobra la cuenta de Mercado Pago del consultorio.", PRACTITIONER: "Cobra la cuenta de Mercado Pago del profesional responsable del plan." },
  readyFor: (amount: string, until: string) => `Link por ${amount} · vence ${until}`,
  /** = `PLAN_PAY_COPY.capped` (lib/plan-payment-logic.ts), sin arrastrar la lógica de asignación a este chunk. */
  capped: (dueCents: number) =>
    `Mercado Pago cobra hasta ${formatARS(MAX_ONLINE_CHARGE_CENTS)} por pago. Faltan ${formatARS(dueCents)}: el resto se paga después.`,
  close: "Listo",
} as const;

/**
 * UUID v4 (el zod de `createPlanPaymentLink` exige `uuid()`, no la clave libre de `newIdempotencyKey`). Sin
 * `crypto.randomUUID` (contexto no seguro) se arma con `getRandomValues`, que existe en todos los navegadores.
 */
function newKey(): string {
  const c: Crypto = globalThis.crypto;
  if (typeof c.randomUUID === "function") return c.randomUUID();
  const b = c.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * `purpose: "deposit"` (C-PSM5): el link «Seña del plan» por `min(seña, falta pagar)` (`dueCents` = `requestedCents` de
 * la fila); mismo núcleo, cuenta y replay que el del saldo, con su clave propia por apertura.
 */
function PlanLinkDrawer({
  programId,
  dueCents,
  onClose,
  onCreated,
  purpose = "plan",
  replaces = null,
}: {
  programId: string;
  dueCents: number;
  onClose: () => void;
  onCreated: () => void;
  purpose?: "plan" | "deposit";
  /** ZB-5: hay un link vivo del otro propósito y generar este lo anula. */
  replaces?: string | null;
}) {
  const save = useSaveAction({ errorTo: "inline" });
  // Una clave por instancia del drawer (AGENTS §4): un reintento tras un error de red manda la MISMA clave y el server
  // devuelve el mismo link en vez de crear dos (`plan:<programId>:<uuid>`, replay).
  const key = useRef(newKey());
  const [created, setCreated] = useState<Created | null>(null);
  const deposit = purpose === "deposit";
  const title = deposit ? DC.link : C.link;
  const newText = deposit ? PLAN_DEPOSIT_UI_COPY.linkNew : C.linkNew;

  const generate = async () => {
    const out = await save.run(() => createPlanPaymentLink({ programId, idempotencyKey: key.current, ...(deposit ? { purpose: "deposit" as const } : {}) }), {
      key: "link",
      success: (r) => (r.reused ? C.linkReused : newText),
    });
    if (out.kind === "ok") {
      setCreated(out.data);
      onCreated();
    }
  };

  return (
    <Drawer open onClose={onClose} title={title} width={480}>
      <div className={tap.tapScope} style={{ display: "grid", gap: 14 }} data-testid="plan-link-drawer" data-purpose={purpose}>
        {!created ? (
          <>
            <p style={{ margin: 0, fontSize: 14, color: "var(--navy-900)" }}>
              {deposit ? PLAN_DEPOSIT_UI_COPY.linkAmount(formatARS(dueCents)) : PLAN_LINK_DRAWER_COPY.amount(formatARS(dueCents))}
            </p>
            <p style={muted}>{deposit ? PLAN_DEPOSIT_UI_COPY.linkHint : C.linkHint}</p>
            {replaces && (
              <p data-link-replaces="" style={muted}>
                {replaces}
              </p>
            )}
            {save.error && (
              <p role="alert" className="k-alert" style={{ margin: 0 }}>
                {save.error}
              </p>
            )}
            <div {...{ [DRAWER_FOOTER_ATTR]: "" }} style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
              <Button type="button" variant="ghost" size="md" onClick={onClose} disabled={save.busy}>
                Cancelar
              </Button>
              <Button type="button" variant="primary" size="md" onClick={() => void generate()} disabled={save.busy} busy={save.isBusy("link")} busyText={C.linkBusy}>
                {PLAN_LINK_DRAWER_COPY.generate}
              </Button>
            </div>
          </>
        ) : (
          <>
            <p role="status" style={{ margin: 0, fontSize: 14, fontWeight: 600, color: "var(--navy-900)" }}>
              {created.reused ? C.linkReused : newText}
            </p>
            <p style={{ margin: 0, fontSize: 13.5, color: "var(--navy-700)" }}>
              {PLAN_LINK_DRAWER_COPY.readyFor(formatARS(created.amountCents), formatArDateTime(created.expiresAt))}
            </p>
            <p style={muted}>{PLAN_LINK_DRAWER_COPY.account[created.accountKind]}</p>
            {created.capped && <p style={muted}>{PLAN_LINK_DRAWER_COPY.capped(dueCents)}</p>}
            <input className="k-input" readOnly value={created.url} aria-label={title} onFocus={(e) => e.currentTarget.select()} />
            <PaymentLinkShare chargeId={created.chargeId} url={created.url} patientName="" />
            <div {...{ [DRAWER_FOOTER_ATTR]: "" }} style={{ display: "flex", justifyContent: "flex-end" }}>
              <Button type="button" variant="primary" size="md" onClick={onClose}>
                {PLAN_LINK_DRAWER_COPY.close}
              </Button>
            </div>
          </>
        )}
      </div>
    </Drawer>
  );
}
