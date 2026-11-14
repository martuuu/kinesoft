/**
 * [AUS-U3-L] BC3 W3 · lógica PURA de los editores de plazos, seña y cargo por ausencia (Configuración y «Mi agenda»;
 * C-AUS1, decisiones 15 y 33; D-AUS-13/14/15/22). Vive en `components/configuracion/panels/mi-agenda-logic.ts`.
 *
 *   [AUS-U3-L1] plazos: «Usar el del consultorio (…)» = NULL; presets; un valor propio fuera de los presets se ofrece.
 *   [AUS-U3-L2] seña en bloque (D-AUS-14): heredada → null; propia → los 4 campos; errores de monto; sin cobros online la
 *               seña guardada se conserva tal cual (no se pierde por apagar MP).
 *   [AUS-U3-L3] el form de plazos y seña: sin cambios = no dirty; input = el schema de la action.
 *   [AUS-U3-L4] multa del consultorio: nace apagada (D-AUS-22): apagada sin fila = nada que guardar; prendida exige monto
 *               y motivo; apagar una vigente = versión `active=false` con el último monto.
 *   [AUS-U3-L5] multa del profesional: «Usar la del consultorio» con una propia = inherit; sin propia = nada; «Propia»
 *               apagada sin monto escrito = usa el último válido (CHECK de M33).
 *   [AUS-U3-L6] resúmenes y aviso de cuenta (TP-D8) sin servicio ni diagnóstico; voseo, `formatARS`, sin «→».
 *   [AUS-U3-L7] vista previa del aviso al paciente = `bookingPolicyNotice` de la política efectiva (el resolver único).
 *   [AUS-U3-L8] porcentajes: «30» ↔ 3000 bps (la misma función que «Cobros online»).
 */
import { describe, expect, it } from "vitest";
import {
  BOOKING_POLICY_UI_COPY,
  depositAccountWarning,
  depositDraftErrors,
  depositDraftOf,
  depositInputOf,
  depositSummary,
  feeDraftOf,
  feeRuleSummary,
  feeSaveOf,
  formatPercentBps,
  parsePercentBps,
  policyFormDirty,
  policyFormDraftOf,
  policyFormInput,
  policyPreviewLines,
  policyWindowMinutes,
  policyWindowOptions,
  policyWindowValue,
  practitionerPolicySummary,
} from "@/components/configuracion/panels/mi-agenda-logic";
import { AbsenceFeeRuleSchema, PractitionerBookingPolicySchema } from "@/lib/practitioner-booking-policy-types";
import type { AbsenceFeeRuleView, PractitionerBookingPolicyView } from "@/lib/practitioner-booking-policy-types";
import type { PaymentPolicyInput } from "@/lib/booking-payment-policy-types";
import { formatARS } from "@/lib/format";

const PID = "prac_1";
const CLINIC_DEPOSIT: PaymentPolicyInput = {
  mode: "OPTIONAL",
  chargeKind: "PERCENT",
  fixedCents: null,
  percentBps: 3000,
  useClinicAccount: false,
  cancellationNote: null,
};
const CLINIC_RULE: AbsenceFeeRuleView = {
  id: "rule_c",
  practitionerId: null,
  effectiveFrom: "2026-11-10T12:00:00.000Z",
  active: true,
  amountKind: "FIXED",
  fixedCents: 500_000,
  percentBps: null,
  onNoShow: true,
  onLateCancel: true,
  chargeViaMp: true,
};
const OWN_RULE: AbsenceFeeRuleView = {
  ...CLINIC_RULE,
  id: "rule_p",
  practitionerId: PID,
  amountKind: "PERCENT",
  fixedCents: null,
  percentBps: 5000,
  onLateCancel: false,
  chargeViaMp: false,
};
const POLICY: PractitionerBookingPolicyView = {
  practitionerId: PID,
  updatedAt: "2026-11-12T10:00:00.000Z",
  cancelMinMinutes: 720,
  rescheduleMinMinutes: null,
  deposit: { mode: "REQUIRED", kind: "FIXED", fixedCents: 300_000, percentBps: null },
};
const CLINIC = { cancelMinMinutes: 1440, rescheduleMinMinutes: null, deposit: CLINIC_DEPOSIT, feeRule: CLINIC_RULE };

describe("[AUS-U3-L] lógica de plazos, seña y cargo por ausencia", () => {
  it("[AUS-U3-L1] plazos: heredar = NULL, presets y valor propio fuera de los presets", () => {
    const opts = policyWindowOptions(1440, null);
    expect(opts[0]).toEqual({ value: "", label: "Usar el del consultorio (24 horas antes)" });
    expect(opts.map((o) => o.value)).toEqual(["", "120", "720", "1440", "2880", "4320"]);
    expect(policyWindowOptions(null, null)[0].label).toBe("Usar el del consultorio (sin plazo: no se cancela desde la app)");
    expect(policyWindowOptions(1440, 90).map((o) => o.value)).toContain("90");
    expect(policyWindowValue(null)).toBe("");
    expect(policyWindowValue(720)).toBe("720");
    expect(policyWindowMinutes("")).toBeNull();
    expect(policyWindowMinutes("720")).toBe(720);
  });

  it("[AUS-U3-L2] seña en bloque: heredada, propia, errores y sin cobros online", () => {
    const inherited = depositDraftOf(null, CLINIC_DEPOSIT);
    expect(inherited).toMatchObject({ inherit: true, mode: "OPTIONAL", kind: "PERCENT", percentText: "30" });
    expect(depositInputOf(inherited)).toBeNull();
    const own = depositDraftOf(POLICY.deposit, CLINIC_DEPOSIT);
    expect(own).toMatchObject({ inherit: false, mode: "REQUIRED", kind: "FIXED", fixedCents: 300_000 });
    expect(depositInputOf(own)).toEqual(POLICY.deposit);
    // Consultorio sin seña: «Propia» arranca en opcional (el modo que no le corta la reserva a nadie).
    expect(depositDraftOf(null, { ...CLINIC_DEPOSIT, mode: "OFF" }).mode).toBe("OPTIONAL");
    expect(depositDraftErrors({ ...own, fixedCents: null })).toEqual({ fixedCents: "Poné el monto de la seña." });
    expect(depositDraftErrors({ ...own, kind: "PERCENT", percentText: "150" }).percentBps).toBe("Poné un porcentaje de 0,01 a 100.");
    expect(depositDraftErrors({ ...own, mode: "OFF", fixedCents: null })).toEqual({});
    // Apagada propia («sin seña para mí»): modo OFF con un tipo válido para el CHECK.
    expect(depositInputOf({ ...own, mode: "OFF", fixedCents: null })).toEqual({ mode: "OFF", kind: "COPAGO", fixedCents: null, percentBps: null });
  });

  it("[AUS-U3-L3] form de plazos y seña: dirty e input del schema de la action", () => {
    const d = policyFormDraftOf(POLICY, CLINIC_DEPOSIT);
    expect(policyFormDirty(d, { policy: POLICY, clinicDeposit: CLINIC_DEPOSIT })).toBe(false);
    const r = policyFormInput({ ...d, cancel: "" }, { practitionerId: PID, policy: POLICY, clinicDeposit: CLINIC_DEPOSIT });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.input).toEqual({
      practitionerId: PID,
      cancelMinMinutes: null,
      rescheduleMinMinutes: null,
      deposit: POLICY.deposit,
      expectedUpdatedAt: POLICY.updatedAt,
    });
    expect(PractitionerBookingPolicySchema.safeParse(r.input).success).toBe(true);
    expect(policyFormDirty({ ...d, cancel: "" }, { policy: POLICY, clinicDeposit: CLINIC_DEPOSIT })).toBe(true);
    // Sin fila: todo heredado, no dirty; `expectedUpdatedAt` null.
    const fresh = policyFormDraftOf(null, CLINIC_DEPOSIT);
    expect(policyFormDirty(fresh, { policy: null, clinicDeposit: CLINIC_DEPOSIT })).toBe(false);
    const f = policyFormInput({ ...fresh, reschedule: "2880" }, { practitionerId: PID, policy: null, clinicDeposit: CLINIC_DEPOSIT });
    expect(f.ok && f.input).toMatchObject({ rescheduleMinMinutes: 2880, deposit: null, expectedUpdatedAt: null });
    // Sin cobros online (`clinicDeposit` null): la seña propia guardada viaja tal cual (no se borra por apagar MP).
    const noMp = policyFormInput(policyFormDraftOf(POLICY, null), { practitionerId: PID, policy: POLICY, clinicDeposit: null });
    expect(noMp.ok && noMp.input.deposit).toEqual(POLICY.deposit);
    // Error de la seña: no sale.
    const bad = policyFormInput({ ...d, deposit: { ...d.deposit, fixedCents: null } }, { practitionerId: PID, policy: POLICY, clinicDeposit: CLINIC_DEPOSIT });
    expect(bad).toEqual({ ok: false, errors: { fixedCents: "Poné el monto de la seña." } });
  });

  it("[AUS-U3-L4] multa del consultorio: nace apagada; prendida exige monto y motivo; apagar conserva el monto", () => {
    const fresh = feeDraftOf(null, { scope: "clinic", clinic: null, mpEnabled: true });
    expect(fresh).toMatchObject({ inherit: false, active: false, amountKind: "FIXED", fixedCents: null });
    expect(feeSaveOf(fresh, { practitionerId: null, own: null, clinic: null })).toEqual({ kind: "none" });
    const on = { ...fresh, active: true };
    expect(feeSaveOf(on, { practitionerId: null, own: null, clinic: null })).toEqual({
      kind: "invalid",
      errors: { fixedCents: "Poné el monto del cargo." },
    });
    expect(feeSaveOf({ ...on, fixedCents: 400_000, onNoShow: false, onLateCancel: false }, { practitionerId: null, own: null, clinic: null })).toEqual({
      kind: "invalid",
      errors: { onNoShow: "Elegí si el cargo va por ausencia, por cancelación tardía o por las dos." },
    });
    const set = feeSaveOf({ ...on, fixedCents: 400_000 }, { practitionerId: null, own: null, clinic: null });
    expect(set.kind).toBe("set");
    if (set.kind !== "set") return;
    expect(set.input).toMatchObject({ practitionerId: null, expectedOpenId: null, active: true, fixedCents: 400_000, percentBps: null });
    expect(AbsenceFeeRuleSchema.safeParse(set.input).success).toBe(true);
    // Vigente igual = nada; apagar = versión apagada con el último monto.
    const cur = feeDraftOf(CLINIC_RULE, { scope: "clinic", clinic: CLINIC_RULE, mpEnabled: true });
    expect(feeSaveOf(cur, { practitionerId: null, own: CLINIC_RULE, clinic: CLINIC_RULE })).toEqual({ kind: "none" });
    const off = feeSaveOf({ ...cur, active: false, fixedCents: null }, { practitionerId: null, own: CLINIC_RULE, clinic: CLINIC_RULE });
    expect(off.kind === "set" && off.input).toMatchObject({ active: false, fixedCents: 500_000, expectedOpenId: "rule_c" });
    expect(off.kind === "set" && AbsenceFeeRuleSchema.safeParse(off.input).success).toBe(true);
    // Porcentaje.
    const pct = feeSaveOf({ ...cur, amountKind: "PERCENT", percentText: "12,5" }, { practitionerId: null, own: CLINIC_RULE, clinic: CLINIC_RULE });
    expect(pct.kind === "set" && pct.input).toMatchObject({ amountKind: "PERCENT", fixedCents: null, percentBps: 1250 });
  });

  it("[AUS-U3-L5] multa del profesional: heredar, propia y «sin cargo para mí»", () => {
    const inh = feeDraftOf(null, { scope: "practitioner", clinic: CLINIC_RULE, mpEnabled: true });
    expect(inh).toMatchObject({ inherit: true, amountKind: "FIXED", fixedCents: 500_000 });
    expect(feeSaveOf(inh, { practitionerId: PID, own: null, clinic: CLINIC_RULE })).toEqual({ kind: "none" });
    const own = feeDraftOf(OWN_RULE, { scope: "practitioner", clinic: CLINIC_RULE, mpEnabled: true });
    expect(own).toMatchObject({ inherit: false, amountKind: "PERCENT", percentText: "50" });
    expect(feeSaveOf({ ...own, inherit: true }, { practitionerId: PID, own: OWN_RULE, clinic: CLINIC_RULE })).toEqual({
      kind: "inherit",
      input: { practitionerId: PID, expectedOpenId: "rule_p" },
    });
    // «Propia» apagada sin regla del consultorio ni monto escrito: el CHECK pide monto → el mínimo, apagado.
    const none = feeDraftOf(null, { scope: "practitioner", clinic: null, mpEnabled: true });
    const offMine = feeSaveOf({ ...none, inherit: false, active: false }, { practitionerId: PID, own: null, clinic: null });
    expect(offMine.kind).toBe("set");
    expect(offMine.kind === "set" && offMine.input).toMatchObject({ practitionerId: PID, active: false, amountKind: "FIXED", fixedCents: 100 });
    expect(offMine.kind === "set" && AbsenceFeeRuleSchema.safeParse(offMine.input).success).toBe(true);
  });

  it("[AUS-U3-L6] resúmenes y aviso de cuenta: sin servicio ni diagnóstico, con formatARS y sin «→»", () => {
    expect(feeRuleSummary(null, 1440)).toBe("Sin cargo por ausencia");
    expect(feeRuleSummary({ ...CLINIC_RULE, active: false }, 1440)).toBe("Sin cargo por ausencia");
    expect(feeRuleSummary(CLINIC_RULE, 1440)).toBe(`${formatARS(500_000)} si no viene o cancela con menos de 24 h`);
    expect(feeRuleSummary(OWN_RULE, 1440)).toBe("50 % del precio de la sesión si no viene");
    expect(feeRuleSummary({ ...CLINIC_RULE, onNoShow: false }, null)).toBe(
      `${formatARS(500_000)} si cancela tarde (sin plazo para cancelar no se aplica)`
    );
    expect(depositSummary({ mode: "OFF", kind: "COPAGO", fixedCents: null, percentBps: null })).toBe("Sin seña online");
    expect(depositSummary({ mode: "REQUIRED", kind: "FIXED", fixedCents: 300_000, percentBps: null })).toBe(`Obligatoria: ${formatARS(300_000)}`);
    expect(depositSummary({ mode: "OPTIONAL", kind: "PERCENT", fixedCents: null, percentBps: 3000 })).toBe("Opcional: 30 % del valor del turno");
    expect(depositSummary({ mode: "REQUIRED", kind: "COPAGO", fixedCents: null, percentBps: null })).toBe("Obligatoria: el valor del turno");

    expect(practitionerPolicySummary({ policy: null, feeRule: null }, true)).toBe(BOOKING_POLICY_UI_COPY.allInherited);
    expect(practitionerPolicySummary({ policy: POLICY, feeRule: OWN_RULE }, true)).toBe(
      "Cancelar: 12 horas antes · Seña propia · Cargo propio"
    );
    // Sin cobros online la seña propia no se menciona (no rige).
    expect(practitionerPolicySummary({ policy: POLICY, feeRule: null }, false)).toBe("Cancelar: 12 horas antes");

    expect(depositAccountWarning("REQUIRED", false, { self: true })).toBe(BOOKING_POLICY_UI_COPY.noAccountSelf);
    expect(depositAccountWarning("OPTIONAL", false, { self: false })).toBe(BOOKING_POLICY_UI_COPY.noAccountOther);
    expect(depositAccountWarning("REQUIRED", true, { self: true })).toBeNull();
    expect(depositAccountWarning("REQUIRED", null, { self: true })).toBeNull();
    expect(depositAccountWarning("OFF", false, { self: true })).toBeNull();

    const blob = JSON.stringify(BOOKING_POLICY_UI_COPY);
    expect(blob).not.toMatch(/→|diagn|servicio de/i);
    expect(blob).not.toMatch(/\btenés que\b.*\busted\b/);
  });

  it("[AUS-U3-L7] vista previa = aviso de la política efectiva (resolver único + bookingPolicyNotice)", () => {
    const form = policyFormDraftOf(POLICY, CLINIC_DEPOSIT);
    const fee = feeDraftOf(OWN_RULE, { scope: "practitioner", clinic: CLINIC_RULE, mpEnabled: true });
    const lines = policyPreviewLines({ practitionerId: PID, form, fee, clinic: CLINIC });
    expect(lines[0]).toBe("Podés cancelar desde la app hasta 12 h antes.");
    expect(lines).toContain("Si no venís o cancelás con menos de 12 h de anticipación, perdés la seña.");
    expect(lines).toContain("Si no venís, se cobra un cargo del 50 % del precio de la sesión.");
    // Todo heredado: lo del consultorio (24 h, seña opcional del 30 %, cargo fijo de $5.000).
    const inh = policyPreviewLines({
      practitionerId: PID,
      form: policyFormDraftOf(null, CLINIC_DEPOSIT),
      fee: feeDraftOf(null, { scope: "practitioner", clinic: CLINIC_RULE, mpEnabled: true }),
      clinic: CLINIC,
    });
    expect(inh[0]).toBe("Podés cancelar desde la app hasta 24 h antes.");
    expect(inh).toContain(`Si no venís o cancelás con menos de 24 h de anticipación, se cobra un cargo de ${formatARS(500_000)}.`);
    // Propia apagada: sin línea de cargo.
    const offFee = { ...fee, active: false };
    expect(policyPreviewLines({ practitionerId: PID, form, fee: offFee, clinic: CLINIC }).some((l) => l.includes("cargo"))).toBe(false);
  });

  it("[AUS-U3-L8] porcentajes", () => {
    expect(parsePercentBps("30")).toBe(3000);
    expect(parsePercentBps("12,5")).toBe(1250);
    expect(parsePercentBps("0,01")).toBe(1);
    expect(parsePercentBps("abc")).toBeNull();
    expect(formatPercentBps(1250)).toBe("12,5");
    expect(formatPercentBps(null)).toBe("");
  });
});
