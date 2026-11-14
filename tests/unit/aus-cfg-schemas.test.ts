/**
 * [AUS-CFG-S] BC3 W1 · AUS-CFG: los zod de `lib/practitioner-booking-policy-types.ts` son espejo de los CHECK de M33
 * (`PractitionerBookingPolicy_windows_check` / `_deposit_check`, `AbsenceFeeRule_amount_check` / `_triggers_check`) y los
 * topes no se desalinean de los del consultorio (M27 / M18).
 *   [AUS-CFG-S1] topes = los del portal del consultorio y del cobro online.
 *   [AUS-CFG-S2] seña en bloque: tipo ↔ monto, modo válido, `.strict()`.
 *   [AUS-CFG-S3] multa: monto siempre (también apagada), prendida exige ausente y/o tardía.
 *   [AUS-CFG-S4] columnas ↔ valores (la seña todo o nada) y «lo mismo».
 *   [AUS-CFG-S5] el lector y el migration.sql hablan de los mismos topes (texto del CHECK).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { PORTAL_WINDOW_MAX_MINUTES } from "@/lib/portal-self-service-logic";
import { MAX_ONLINE_CHARGE_CENTS, MIN_ONLINE_CHARGE_CENTS } from "@/lib/online-charge-logic";
import {
  AbsenceFeeRuleSchema,
  INHERIT_ALL_POLICY,
  InheritAbsenceFeeRuleSchema,
  POLICY_FIXED_MAX_CENTS,
  POLICY_FIXED_MIN_CENTS,
  PRACTITIONER_WINDOW_MAX_MINUTES,
  PractitionerBookingPolicySchema,
  policyColumnsOf,
  policyValuesOf,
  sameAbsenceFeeRule,
  samePractitionerPolicy,
} from "@/lib/practitioner-booking-policy-types";

const POLICY = { practitionerId: "p1", cancelMinMinutes: 60, rescheduleMinMinutes: null, deposit: null, expectedUpdatedAt: null };
const RULE = {
  practitionerId: null,
  expectedOpenId: null,
  active: true,
  amountKind: "FIXED",
  fixedCents: 100,
  percentBps: null,
  onNoShow: true,
  onLateCancel: false,
  chargeViaMp: false,
};

describe("[AUS-CFG-S] zod de la configuración por profesional", () => {
  it("[AUS-CFG-S1] topes = portal del consultorio (M27) y cobro online (M18)", () => {
    expect(PRACTITIONER_WINDOW_MAX_MINUTES).toBe(PORTAL_WINDOW_MAX_MINUTES);
    expect(POLICY_FIXED_MIN_CENTS).toBe(MIN_ONLINE_CHARGE_CENTS);
    expect(POLICY_FIXED_MAX_CENTS).toBe(MAX_ONLINE_CHARGE_CENTS);
  });

  it("[AUS-CFG-S2] seña en bloque", () => {
    const ok = (deposit: unknown) => PractitionerBookingPolicySchema.safeParse({ ...POLICY, deposit }).success;
    expect(ok(null)).toBe(true);
    expect(ok({ mode: "REQUIRED", kind: "COPAGO", fixedCents: null, percentBps: null })).toBe(true);
    expect(ok({ mode: "OPTIONAL", kind: "FIXED", fixedCents: 100, percentBps: null })).toBe(true);
    expect(ok({ mode: "OFF", kind: "PERCENT", fixedCents: null, percentBps: 10_000 })).toBe(true);
    expect(ok({ mode: "REQUIRED", kind: "FIXED", fixedCents: 99, percentBps: null })).toBe(false);
    expect(ok({ mode: "REQUIRED", kind: "FIXED", fixedCents: null, percentBps: null })).toBe(false);
    expect(ok({ mode: "REQUIRED", kind: "PERCENT", fixedCents: null, percentBps: 10_001 })).toBe(false);
    expect(ok({ mode: "REQUIRED", kind: "COPAGO", fixedCents: 100, percentBps: null })).toBe(false);
    expect(ok({ mode: "ALWAYS", kind: "COPAGO", fixedCents: null, percentBps: null })).toBe(false);
    expect(ok({ mode: "OFF", kind: "COPAGO", fixedCents: null, percentBps: null, useClinicAccount: true })).toBe(false);
    // Plazos: 0..20160 o null; el form entero (sin campos ausentes ni de más).
    const win = (v: unknown) => PractitionerBookingPolicySchema.safeParse({ ...POLICY, cancelMinMinutes: v }).success;
    expect([0, 20_160, null].map(win)).toEqual([true, true, true]);
    expect([-1, 20_161, 1.5, "60"].map(win)).toEqual([false, false, false, false]);
    const { rescheduleMinMinutes: _omit, ...missing } = POLICY;
    void _omit;
    expect(PractitionerBookingPolicySchema.safeParse(missing).success).toBe(false);
    expect(PractitionerBookingPolicySchema.safeParse({ ...POLICY, tenantId: "x" }).success).toBe(false);
    expect(PractitionerBookingPolicySchema.safeParse({ ...POLICY, expectedUpdatedAt: "ayer" }).success).toBe(false);
  });

  it("[AUS-CFG-S3] multa", () => {
    const ok = (o: object) => AbsenceFeeRuleSchema.safeParse({ ...RULE, ...o }).success;
    expect(ok({})).toBe(true);
    expect(ok({ amountKind: "PERCENT", fixedCents: null, percentBps: 1 })).toBe(true);
    expect(ok({ fixedCents: 99 })).toBe(false);
    expect(ok({ fixedCents: 100_000_001 })).toBe(false);
    expect(ok({ fixedCents: null })).toBe(false);
    expect(ok({ amountKind: "PERCENT", fixedCents: null, percentBps: 0 })).toBe(false);
    expect(ok({ amountKind: "PERCENT", fixedCents: 100, percentBps: 100 })).toBe(false);
    expect(ok({ amountKind: "COPAGO" })).toBe(false);
    // Prendida exige ausente y/o tardía; apagada no (AbsenceFeeRule_triggers_check), pero sí el monto (amount_check).
    expect(ok({ onNoShow: false, onLateCancel: false })).toBe(false);
    expect(ok({ onNoShow: false, onLateCancel: true })).toBe(true);
    expect(ok({ active: false, onNoShow: false, onLateCancel: false })).toBe(true);
    expect(ok({ active: false, fixedCents: null })).toBe(false);
    expect(ok({ practitionerId: "" })).toBe(false);
    expect(ok({ extra: 1 })).toBe(false);
    expect(InheritAbsenceFeeRuleSchema.safeParse({ practitionerId: "p", expectedOpenId: "r" }).success).toBe(true);
    expect(InheritAbsenceFeeRuleSchema.safeParse({ practitionerId: "p", expectedOpenId: null }).success).toBe(false);
  });

  it("[AUS-CFG-S4] columnas ↔ valores y «lo mismo»", () => {
    const v = { cancelMinMinutes: 60, rescheduleMinMinutes: null, deposit: { mode: "REQUIRED", kind: "FIXED", fixedCents: 500, percentBps: null } } as const;
    const cols = policyColumnsOf(v);
    expect(cols).toEqual({
      cancelMinMinutes: 60,
      rescheduleMinMinutes: null,
      depositMode: "REQUIRED",
      depositKind: "FIXED",
      depositFixedCents: 500,
      depositPercentBps: null,
    });
    expect(policyValuesOf(cols)).toEqual(v);
    expect(policyColumnsOf(INHERIT_ALL_POLICY)).toEqual({
      cancelMinMinutes: null,
      rescheduleMinMinutes: null,
      depositMode: null,
      depositKind: null,
      depositFixedCents: null,
      depositPercentBps: null,
    });
    expect(samePractitionerPolicy(v, policyValuesOf(cols))).toBe(true);
    expect(samePractitionerPolicy(v, { ...v, deposit: null })).toBe(false);
    expect(samePractitionerPolicy(INHERIT_ALL_POLICY, { ...INHERIT_ALL_POLICY })).toBe(true);
    const r = { active: true, amountKind: "FIXED", fixedCents: 100, percentBps: null, onNoShow: true, onLateCancel: false, chargeViaMp: false } as const;
    expect(sameAbsenceFeeRule(r, { ...r })).toBe(true);
    expect(sameAbsenceFeeRule(r, { ...r, chargeViaMp: true })).toBe(false);
  });

  it("[AUS-CFG-S5] los CHECK de M33 dicen los mismos topes", () => {
    const sql = readFileSync("prisma/migrations/20261115120000_bc_cargos_ausencia/migration.sql", "utf8");
    expect(sql).toContain(`"cancelMinMinutes" IS NULL OR "cancelMinMinutes" BETWEEN 0 AND ${PRACTITIONER_WINDOW_MAX_MINUTES}`);
    expect(sql).toContain(`"depositFixedCents" BETWEEN ${POLICY_FIXED_MIN_CENTS} AND ${POLICY_FIXED_MAX_CENTS}`);
    expect(sql).toContain(`"fixedCents" BETWEEN ${POLICY_FIXED_MIN_CENTS} AND ${POLICY_FIXED_MAX_CENTS}`);
    expect(sql).toContain(`"percentBps" BETWEEN 1 AND 10000`);
    expect(sql).toContain(`CHECK (NOT "active" OR "onNoShow" OR "onLateCancel")`);
  });
});
