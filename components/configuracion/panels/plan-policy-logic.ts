/**
 * CF6b W3 · PSM-U-CFG (M38, ADR-052; `wip-20/cf6-design-psm.md` §B.3 C-PSM1, §B.4 B3/B18) · lógica PURA de la tarjeta
 * «Planes: seña y multa» (Configuración › General, debajo de «Cargo por ausencia», y «Mi agenda»). Sin React ni `next/*`:
 * la prueba `tests/unit/render/cf6-psm-u-cfg.test.tsx` y la usa `plan-policy-card.tsx` (chunk diferido).
 *
 *   - `planPolicyDraftOf`: lo vigente → borrador. La regla propia del profesional manda EN BLOQUE (D-CF6-B3): sin propia,
 *     «Usar la del consultorio» con los valores del consultorio de base para «Propia».
 *   - `planPolicySaveOf`: qué guardar (nada, una versión nueva con CAS por `expectedOpenId`, «Usar la del consultorio»
 *     o el error de cada campo). Valida ANTES de mandar con los topes de los CHECK de M38 (fijo $1..$1.000.000, %
 *     0,01..100) y, de última, con el MISMO zod que la action (`PlanPolicyRuleSchema`): un input que sale de acá no puede
 *     ser un 23514. La barrera real es el server.
 *   - `planPolicyServerErrors`: el rechazo de la action (`fieldErrors` del zod o el copy de conflicto / permiso) → los
 *     errores del form, para que el error salga al lado del campo y el resto (conflicto incluido) abajo del botón.
 *
 * Por qué con NONE se guardan montos y motivos vacíos: el CHECK `PlanPolicyRule_{deposit,fee}_check` lo exige
 * (`normalizePlanPolicyValues`, K1). El borrador sí recuerda el último monto escrito, por si se vuelve a prender.
 * Copy en voseo, sin servicio, profesional ni diagnóstico (C-PSM13); montos con `formatARS`.
 */
import { formatARS } from "@/lib/format";
import { percentLabel } from "@/lib/booking-policy-logic";
import { windowDuration } from "@/lib/window-duration";
import { normalizePlanPolicyValues, planRuleHasDeposit, planRuleHasFee, samePlanPolicyRule } from "@/lib/plan-policy-logic";
import {
  PLAN_POLICY_COPY,
  PLAN_POLICY_FIELD_COPY,
  PLAN_POLICY_FIXED_MAX_CENTS,
  PLAN_POLICY_FIXED_MIN_CENTS,
  PLAN_POLICY_PERCENT_BPS_MAX,
  PlanPolicyRuleSchema,
  type InheritPlanPolicyRuleInput,
  type PlanDepositKind,
  type PlanFeeKind,
  type PlanPolicyRuleInput,
  type PlanPolicyRuleValues,
  type PlanPolicyRuleView,
} from "@/lib/plan-policy-types";
import { formatPercentBps, parsePercentBps } from "./mi-agenda-logic";

export const PLAN_POLICY_UI_COPY = {
  title: "Planes: seña y multa",
  clinicIntro:
    "La seña que se le pide al paciente al empezar un plan y el cargo si falta o cancela tarde una sesión del plan. Quien marca «Ausente» o cancela tarde decide en el momento si se cobra.",
  clinicNote:
    "Cada plan se queda con la regla vigente el día que se crea: los cambios valen para los planes nuevos y los que ya existen siguen con la suya.",
  selfIntro:
    "La seña y el cargo por ausencia de tus planes. Cada plan se queda con la regla vigente el día que se crea.",
  inheritPrefix: "Usar la del consultorio",
  own: "Propia",
  depositTitle: "Seña del plan",
  depositNone: "Sin seña",
  depositFixed: "Monto fijo",
  depositPercent: "Porcentaje del total del plan",
  depositHint:
    "Se pide una sola vez, al crear el plan, y se descuenta de lo que falta pagar. Un plan sin precio no lleva seña. No frena agendar ni atender.",
  feeTitle: "Cargo por ausencia en los planes",
  feeNone: "Sin cargo",
  feeFixed: "Monto fijo",
  feePercent: "Porcentaje del precio de la sesión",
  feeWhen: "Cuándo se cobra",
  feeOnNoShow: "Si no viene (Ausente)",
  feeOnLateCancel: "Si cancela tarde",
  feeLateNeedsWindow: "Para cobrar por cancelación tardía hace falta un plazo para cancelar desde la app.",
  feeHint:
    "Se suma a lo que debe del plan y la sesión no se pierde. Si el plan no tiene precio, el porcentaje va sobre el precio Particular.",
  viaMp: "Cobrar por Mercado Pago",
  // ZB-11 / PSM-E2E-H3 (CF6b ZF2): el interruptor arranca prendido aunque no haya cuenta con qué cobrar; el hint lo dice.
  viaMpHint:
    "El paciente puede pagar la seña y los cargos del plan desde el portal o con un link. Sin una cuenta de Mercado Pago con la que cobrar, se paga en el consultorio.",
  noAccountSelf:
    "No tenés Mercado Pago conectado y el consultorio no presta su cuenta: tus pacientes van a ver «Se paga en el consultorio».",
  noAccountOther:
    "No tiene Mercado Pago conectado y el consultorio no presta su cuenta: sus pacientes van a ver «Se paga en el consultorio».",
  offSelf: "Tus planes no llevan seña ni cargo por ausencia.",
  offOther: "Sus planes no llevan seña ni cargo por ausencia.",
  save: "Guardar seña y multa",
  saveInherit: "Usar la del consultorio",
  percentRange: "Poné un porcentaje de 0,01 a 100.",
  fixedRange: "El monto tiene que ser de $ 1 a $ 1.000.000.",
  summaryOff: "sin seña ni cargo",
} as const;

const UI = PLAN_POLICY_UI_COPY;

export type PlanPolicyDraft = {
  /** Solo un profesional: true = «Usar la del consultorio» (cierra la propia al guardar). */
  inherit: boolean;
  depositKind: PlanDepositKind;
  depositFixedCents: number | null;
  depositPercentText: string;
  feeKind: PlanFeeKind;
  feeFixedCents: number | null;
  feePercentText: string;
  feeOnNoShow: boolean;
  feeOnLateCancel: boolean;
  chargeViaMp: boolean;
};

export type PlanPolicyDraftErrors = Partial<
  Record<"depositFixedCents" | "depositPercentBps" | "feeFixedCents" | "feePercentBps" | "feeOnNoShow" | "form", string>
>;

export type PlanPolicySave =
  | { kind: "none" }
  | { kind: "invalid"; errors: PlanPolicyDraftErrors }
  | { kind: "set"; input: PlanPolicyRuleInput }
  | { kind: "inherit"; input: InheritPlanPolicyRuleInput };

export type PlanPolicyCtx = {
  /** null = la del consultorio. */
  practitionerId: string | null;
  /** La versión vigente PROPIA del alcance (null = no hay). */
  own: PlanPolicyRuleView | null;
  /** La vigente del consultorio (base de «Propia» y resumen de «Usar la del consultorio»). */
  clinic: PlanPolicyRuleView | null;
};

/**
 * Lo vigente → borrador. Sin base (consultorio sin fila, o profesional sin propia y consultorio sin fila): sin seña ni
 * cargo, por las dos causas cuando se prenda, y «Cobrar por Mercado Pago» según haya cobros online. Un profesional sin
 * propia arranca en «Usar la del consultorio».
 */
export function planPolicyDraftOf(own: PlanPolicyRuleView | null, o: { scope: "clinic" | "practitioner"; clinic: PlanPolicyRuleView | null; mpEnabled: boolean }): PlanPolicyDraft {
  const base = own ?? (o.scope === "practitioner" ? o.clinic : null);
  const inherit = o.scope === "practitioner" && own == null;
  if (!base) {
    return {
      inherit,
      depositKind: "NONE",
      depositFixedCents: null,
      depositPercentText: "",
      feeKind: "NONE",
      feeFixedCents: null,
      feePercentText: "",
      feeOnNoShow: true,
      feeOnLateCancel: true,
      chargeViaMp: o.mpEnabled,
    };
  }
  const feeOff = base.feeKind === "NONE";
  return {
    inherit,
    depositKind: base.depositKind,
    depositFixedCents: base.depositFixedCents,
    depositPercentText: formatPercentBps(base.depositPercentBps),
    feeKind: base.feeKind,
    feeFixedCents: base.feeFixedCents,
    feePercentText: formatPercentBps(base.feePercentBps),
    // Con la multa apagada los motivos se guardan en false (CHECK): al prenderla se ofrecen los dos marcados.
    feeOnNoShow: feeOff ? true : base.feeOnNoShow,
    feeOnLateCancel: feeOff ? true : base.feeOnLateCancel,
    chargeViaMp: base.chargeViaMp,
  };
}

const fixedOk = (c: number | null): c is number =>
  c != null && Number.isInteger(c) && c >= PLAN_POLICY_FIXED_MIN_CENTS && c <= PLAN_POLICY_FIXED_MAX_CENTS;
const pctOk = (bps: number | null): bps is number => bps != null && bps >= 1 && bps <= PLAN_POLICY_PERCENT_BPS_MAX;

type Amount = { fixed: number | null; percent: number | null; error?: { field: "fixed" | "percent"; message: string } };

function amountOf(kind: "NONE" | "FIXED" | "PERCENT", fixedCents: number | null, percentText: string, missing: { fixed: string; percent: string }): Amount {
  if (kind === "NONE") return { fixed: null, percent: null };
  if (kind === "FIXED") {
    if (fixedOk(fixedCents)) return { fixed: fixedCents, percent: null };
    return { fixed: null, percent: null, error: { field: "fixed", message: fixedCents == null ? missing.fixed : UI.fixedRange } };
  }
  const bps = parsePercentBps(percentText);
  if (pctOk(bps)) return { fixed: null, percent: bps };
  return { fixed: null, percent: null, error: { field: "percent", message: percentText.trim() === "" ? missing.percent : UI.percentRange } };
}

/** Los valores que se guardarían con este borrador (o los errores de campo). */
export function planPolicyValuesOfDraft(d: PlanPolicyDraft): { ok: true; values: PlanPolicyRuleValues } | { ok: false; errors: PlanPolicyDraftErrors } {
  const C = PLAN_POLICY_FIELD_COPY;
  const errors: PlanPolicyDraftErrors = {};
  const dep = amountOf(d.depositKind, d.depositFixedCents, d.depositPercentText, { fixed: C.depositFixed, percent: C.depositPercent });
  if (dep.error) errors[dep.error.field === "fixed" ? "depositFixedCents" : "depositPercentBps"] = dep.error.message;
  const fee = amountOf(d.feeKind, d.feeFixedCents, d.feePercentText, { fixed: C.feeFixed, percent: C.feePercent });
  if (fee.error) errors[fee.error.field === "fixed" ? "feeFixedCents" : "feePercentBps"] = fee.error.message;
  if (d.feeKind !== "NONE" && !d.feeOnNoShow && !d.feeOnLateCancel) errors.feeOnNoShow = C.feeTriggers;
  if (Object.keys(errors).length) return { ok: false, errors };
  const values = normalizePlanPolicyValues({
    depositKind: d.depositKind,
    depositFixedCents: dep.fixed,
    depositPercentBps: dep.percent,
    feeKind: d.feeKind,
    feeFixedCents: fee.fixed,
    feePercentBps: fee.percent,
    feeOnNoShow: d.feeOnNoShow,
    feeOnLateCancel: d.feeOnLateCancel,
    chargeViaMp: d.chargeViaMp,
  });
  return { ok: true, values };
}

const isOff = (v: PlanPolicyRuleValues) => v.depositKind === "NONE" && v.feeKind === "NONE";

/** Qué guardar con el borrador: nada, una versión nueva (CAS por la vigente que se vio), «Usar la del consultorio» o el error. */
export function planPolicySaveOf(d: PlanPolicyDraft, ctx: PlanPolicyCtx): PlanPolicySave {
  if (ctx.practitionerId !== null && d.inherit) {
    return ctx.own ? { kind: "inherit", input: { practitionerId: ctx.practitionerId, expectedOpenId: ctx.own.id } } : { kind: "none" };
  }
  const r = planPolicyValuesOfDraft(d);
  if (!r.ok) return { kind: "invalid", errors: r.errors };
  const values = r.values;
  // PSM-POL-D2: el consultorio sin vigente y en NONE/NONE no escribe nada (sin fila ya es «sin seña ni multa»).
  if (ctx.practitionerId === null && !ctx.own && isOff(values)) return { kind: "none" };
  if (ctx.own && samePlanPolicyRule(values, ctx.own)) return { kind: "none" };
  const input: PlanPolicyRuleInput = { practitionerId: ctx.practitionerId, expectedOpenId: ctx.own?.id ?? null, ...values };
  // Última barrera del cliente: el MISMO zod que la action (espejo de los CHECK de M38).
  const parsed = PlanPolicyRuleSchema.safeParse(input);
  if (!parsed.success) {
    const errs = planPolicyServerErrors({ error: PLAN_POLICY_COPY.invalid, fieldErrors: parsed.error.flatten().fieldErrors });
    return { kind: "invalid", errors: errs };
  }
  return { kind: "set", input };
}

const FIELD_KEYS = ["depositFixedCents", "depositPercentBps", "feeFixedCents", "feePercentBps", "feeOnNoShow"] as const;

/**
 * El rechazo de la action → errores del form. Los `fieldErrors` del zod van al campo; un rechazo sin campo (conflicto del
 * CAS, permiso, solo lectura, genérico) va a `form`, abajo del botón: el conflicto pide recargar, nunca pisa en silencio.
 */
export function planPolicyServerErrors(r: { error: string; fieldErrors?: Record<string, string[] | undefined> }): PlanPolicyDraftErrors {
  const out: PlanPolicyDraftErrors = {};
  for (const k of FIELD_KEYS) {
    const m = r.fieldErrors?.[k]?.[0];
    if (m) out[k] = m;
  }
  if (!Object.keys(out).length) out.form = r.error;
  return out;
}

/** «Si cancela tarde (con menos de 24 h)»: el plazo efectivo para cancelar (null = sin plazo: no hay tardías). */
export function planLateCancelLabel(cancelMinMinutes: number | null): string {
  if (cancelMinMinutes == null) return UI.feeOnLateCancel;
  if (cancelMinMinutes === 0) return "Si cancela después del horario del turno";
  return `${UI.feeOnLateCancel} (con menos de ${windowDuration(cancelMinMinutes)})`;
}

/**
 * Resumen corto de una regla (para «Usar la del consultorio (…)» y la fila de cada profesional): «seña de $ 20.000 ·
 * cargo de $ 5.000 si falta o cancela tarde». Mismas frases que la línea del alta (D-POL-1), en minúscula y corta.
 */
export function planPolicySummary(r: PlanPolicyRuleValues | null): string {
  if (!r) return UI.summaryOff;
  const parts: string[] = [];
  if (planRuleHasDeposit(r)) {
    parts.push(
      r.depositKind === "FIXED" ? `seña de ${formatARS(r.depositFixedCents)}` : `seña del ${percentLabel(r.depositPercentBps ?? 0)} del total`,
    );
  }
  if (planRuleHasFee(r)) {
    const cond = r.feeOnNoShow && r.feeOnLateCancel ? "falta o cancela tarde" : r.feeOnNoShow ? "falta" : "cancela tarde";
    const what =
      r.feeKind === "FIXED" ? `cargo de ${formatARS(r.feeFixedCents)}` : `cargo del ${percentLabel(r.feePercentBps ?? 0)} de la sesión`;
    parts.push(`${what} si ${cond}`);
  }
  return parts.length ? parts.join(" · ") : UI.summaryOff;
}
