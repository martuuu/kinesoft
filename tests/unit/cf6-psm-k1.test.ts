/**
 * [CF6-PSM-K1-1..8] CF6b W1 · PSM-K1: piezas PURAS de la regla del plan y de la multa del plan (`wip-20/cf6-design-psm.md`
 * §B.3 C-PSM1/2/8/9/13/16, §B.4 D-CF6-B3/B7/B8/B9, §B.6). Símbolos reales, nada que mockear: `lib/plan-policy-logic.ts`,
 * `lib/plan-policy-types.ts`, `lib/absence-fee-logic.ts` (`feePromptOf`), `lib/booking-fees-types.ts`
 * (`bookingFeeDbError`) y `lib/booking-policy-logic.ts` (`planPolicyNotice`).
 *
 * Corre en `TZ=UTC` y en AR: todo compara INSTANTES. Los bordes de vigencia están a las 23:30 AR (= otro día en UTC).
 * Los textos de error son los RAISE literales de M38 (`prisma/migrations/20261120120000_cf6_plan_sena_multa`).
 */
import { describe, expect, it } from "vitest";
import { feePromptOf, quoteAbsenceFee, type AbsenceFeeQuote } from "@/lib/absence-fee-logic";
import { BOOKING_FEE_COPY, bookingFeeDbError } from "@/lib/booking-fees-types";
import { planPolicyNotice } from "@/lib/booking-policy-logic";
import { formatARS } from "@/lib/format";
import {
  decidePlanPolicyInherit,
  decidePlanPolicySet,
  effectivePlanPolicyRule,
  normalizePlanPolicyValues,
  planFeeAmountCents,
  planPolicyRuleFromRow,
  planPolicyRuleViewOf,
  planRuleApplyDecision,
  planRuleSnapshotId,
  planRuleVersionAt,
  quotePlanAbsenceFee,
  samePlanPolicyRule,
} from "@/lib/plan-policy-logic";
import {
  ApplyPlanPolicyRuleSchema,
  InheritPlanPolicyRuleSchema,
  PLAN_POLICY_AUDIT,
  PLAN_POLICY_COPY,
  PLAN_POLICY_OFF,
  PlanPolicyRuleSchema,
  planPolicyDbError,
  planPolicyLockKey,
  type PlanFeeRule,
  type PlanPolicyRuleValues,
  type PlanPolicyRuleVersion,
} from "@/lib/plan-policy-types";

const AR = (s: string) => new Date(`${s}-03:00`);
const PRO = "pro_1";
const OTHER = "pro_2";

function version(over: Partial<PlanPolicyRuleVersion> & { id: string }): PlanPolicyRuleVersion {
  return {
    practitionerId: null,
    depositKind: "PERCENT",
    depositFixedCents: null,
    depositPercentBps: 2_000,
    feeKind: "FIXED",
    feeFixedCents: 500_000,
    feePercentBps: null,
    feeOnNoShow: true,
    feeOnLateCancel: true,
    chargeViaMp: true,
    effectiveFrom: AR("2026-11-01T00:00:00"),
    effectiveTo: null,
    ...over,
  };
}

function foto(over: Partial<PlanFeeRule> = {}): PlanFeeRule {
  return { id: "ppr_1", feeKind: "FIXED", feeFixedCents: 500_000, feePercentBps: null, feeOnNoShow: true, feeOnLateCancel: true, chargeViaMp: false, ...over };
}

const CONFIRMED = { fromStatus: "CONFIRMED" as const, programId: "pr_1", patientId: "pat_1" };
const PRICED = { planHasPrice: true, sessionPriceCents: 1_000_000, particularQuoteCents: 800_000 };
const UNPRICED = { planHasPrice: false, sessionPriceCents: null, particularQuoteCents: 800_000 };

type FeeQuote = Extract<AbsenceFeeQuote, { kind: "fee" }>;
function fee(q: AbsenceFeeQuote): FeeQuote {
  if (q.kind !== "fee") throw new Error(`esperaba un cargo, vino ${JSON.stringify(q)}`);
  return q;
}

describe("[CF6-PSM-K1] regla del plan y multa del plan (piezas puras)", () => {
  it("[CF6-PSM-K1-1] herencia EN BLOQUE (profesional > consultorio), la foto, el CAS y la forma de la regla", () => {
    const clinic = version({ id: "c1" });
    // La propia del profesional APAGADA (NONE/NONE) manda igual: apagar es una versión, no un hueco (D-CF6-B3).
    const proOff = version({
      id: "p1",
      practitionerId: PRO,
      ...PLAN_POLICY_OFF,
      effectiveFrom: AR("2026-11-05T23:30:00"),
      effectiveTo: AR("2026-11-10T23:30:00"),
    });
    const other = version({ id: "x1", practitionerId: OTHER, effectiveFrom: AR("2026-11-02T00:00:00") });
    const vs = [clinic, proOff, other];
    expect(planRuleVersionAt(vs, PRO, AR("2026-11-07T12:00:00"))?.id).toBe("p1");
    // Borde semiabierto [from, to): el instante exacto de cierre ya es del consultorio (hueco = vuelve a heredar).
    expect(planRuleVersionAt(vs, PRO, AR("2026-11-10T23:30:00"))?.id).toBe("c1");
    expect(planRuleVersionAt(vs, PRO, new Date(AR("2026-11-10T23:30:00").getTime() - 1))?.id).toBe("p1");
    expect(planRuleVersionAt(vs, PRO, AR("2026-11-05T23:29:59"))?.id).toBe("c1");
    // La de otro profesional nunca; plan sin responsable = solo la del consultorio; antes de todo, ninguna.
    expect(planRuleVersionAt(vs, "pro_9", AR("2026-11-07T12:00:00"))?.id).toBe("c1");
    expect(planRuleVersionAt([other], PRO, AR("2026-11-07T12:00:00"))).toBeNull();
    expect(planRuleVersionAt(vs, null, AR("2026-11-07T12:00:00"))?.id).toBe("c1");
    expect(planRuleVersionAt(vs, PRO, AR("2026-10-31T23:59:59"))).toBeNull();

    // Vista de Configuración: la propia manda EN BLOQUE (aunque esté apagada); sin propia, hereda.
    const view = { clinicPlanRule: planPolicyRuleViewOf(clinic), practitionerPlanRules: { [PRO]: planPolicyRuleViewOf(proOff) } };
    expect(effectivePlanPolicyRule(view, PRO)).toMatchObject({ rule: { id: "p1", depositKind: "NONE", feeKind: "NONE" }, scope: "practitioner", inherits: false });
    expect(effectivePlanPolicyRule(view, OTHER)).toMatchObject({ rule: { id: "c1" }, scope: "clinic", inherits: true });
    expect(effectivePlanPolicyRule(view, null)).toMatchObject({ rule: { id: "c1" }, scope: "clinic", inherits: false });
    expect(effectivePlanPolicyRule({ clinicPlanRule: null, practitionerPlanRules: {} }, PRO)).toEqual({ rule: null, scope: null, inherits: true });
    expect(planPolicyRuleViewOf(clinic).effectiveFrom).toBe("2026-11-01T03:00:00.000Z");

    // La foto (C-PSM2): solo con seña o multa distinta de NONE.
    expect(planRuleSnapshotId(clinic)).toBe("c1");
    expect(planRuleSnapshotId(proOff)).toBeNull();
    expect(planRuleSnapshotId(null)).toBeNull();
    expect(planRuleSnapshotId(version({ id: "d", feeKind: "NONE", feeFixedCents: null, feeOnNoShow: false, feeOnLateCancel: false }))).toBe("d");
    expect(planRuleSnapshotId(version({ id: "f", depositKind: "NONE", depositPercentBps: null }))).toBe("f");

    // C-PSM16: solo si el plan no tiene foto y la vigente tiene la multa prendida; CAS por la versión que vio.
    expect(planRuleApplyDecision({ programPlanRuleId: null, current: clinic, expectedPlanRuleId: "c1" })).toBe("apply");
    expect(planRuleApplyDecision({ programPlanRuleId: "c0", current: clinic, expectedPlanRuleId: "c1" })).toBe("already");
    expect(planRuleApplyDecision({ programPlanRuleId: null, current: proOff, expectedPlanRuleId: "p1" })).toBe("no-fee");
    expect(planRuleApplyDecision({ programPlanRuleId: null, current: null, expectedPlanRuleId: "c1" })).toBe("no-fee");
    expect(planRuleApplyDecision({ programPlanRuleId: null, current: clinic, expectedPlanRuleId: "c0" })).toBe("changed");
    // INT-W1 (W1-REV-1): un solo input con los dos CAS (el del plan y el de la versión que vio el `useConfirm`).
    const applyIn = { programId: "prog_1", expectedUpdatedAt: "2026-11-20T12:00:00.000Z", expectedPlanRuleId: "c1" };
    expect(ApplyPlanPolicyRuleSchema.safeParse(applyIn).success).toBe(true);
    expect(ApplyPlanPolicyRuleSchema.safeParse({ programId: "prog_1", expectedUpdatedAt: applyIn.expectedUpdatedAt }).success).toBe(false);
    expect(ApplyPlanPolicyRuleSchema.safeParse({ programId: "prog_1", expectedPlanRuleId: "c1" }).success).toBe(false);
    expect(ApplyPlanPolicyRuleSchema.safeParse({ ...applyIn, expectedUpdatedAt: "ayer" }).success).toBe(false);
    expect(ApplyPlanPolicyRuleSchema.safeParse({ ...applyIn, extra: 1 }).success).toBe(false);

    // Cerrar y abrir con CAS (C-PSM1).
    const open = { id: "c1", ...normalizePlanPolicyValues(clinic) };
    expect(decidePlanPolicySet({ open, expectedOpenId: "c0", next: PLAN_POLICY_OFF })).toEqual({ kind: "conflict" });
    expect(decidePlanPolicySet({ open: null, expectedOpenId: "c1", next: PLAN_POLICY_OFF })).toEqual({ kind: "conflict" });
    expect(decidePlanPolicySet({ open, expectedOpenId: "c1", next: normalizePlanPolicyValues(clinic) })).toEqual({ kind: "same", id: "c1" });
    expect(decidePlanPolicySet({ open, expectedOpenId: "c1", next: PLAN_POLICY_OFF })).toEqual({ kind: "write", closeId: "c1" });
    expect(decidePlanPolicySet({ open: null, expectedOpenId: null, next: PLAN_POLICY_OFF })).toEqual({ kind: "write", closeId: null });
    expect(decidePlanPolicyInherit({ open: { id: "p1" }, expectedOpenId: "p1" })).toEqual({ kind: "close", closeId: "p1" });
    expect(decidePlanPolicyInherit({ open: null, expectedOpenId: "p1" })).toEqual({ kind: "conflict" });
    expect(decidePlanPolicyInherit({ open: { id: "p2" }, expectedOpenId: "p1" })).toEqual({ kind: "conflict" });
    expect(samePlanPolicyRule(PLAN_POLICY_OFF, { ...PLAN_POLICY_OFF, chargeViaMp: true })).toBe(false);
    expect(planPolicyLockKey("t1", null)).toBe("kinesoft:planpol:t1:clinic");
    expect(planPolicyLockKey("t1", PRO)).toBe("kinesoft:planpol:t1:pro_1");

    // zod = espejo de PlanPolicyRule_{deposit,fee}_check: lo que pasa no puede ser un 23514.
    const input = (v: Partial<PlanPolicyRuleValues>) => ({ practitionerId: null, expectedOpenId: null, ...normalizePlanPolicyValues(clinic), ...v });
    expect(PlanPolicyRuleSchema.safeParse(input({})).success).toBe(true);
    expect(PlanPolicyRuleSchema.safeParse(input(PLAN_POLICY_OFF)).success).toBe(true);
    expect(PlanPolicyRuleSchema.safeParse(input({ depositPercentBps: 0 })).success).toBe(false);
    expect(PlanPolicyRuleSchema.safeParse(input({ depositPercentBps: 10_001 })).success).toBe(false);
    expect(PlanPolicyRuleSchema.safeParse(input({ depositPercentBps: null })).success).toBe(false);
    expect(PlanPolicyRuleSchema.safeParse(input({ depositFixedCents: 100 })).success).toBe(false); // PERCENT con monto fijo
    expect(PlanPolicyRuleSchema.safeParse(input({ feeFixedCents: 99 })).success).toBe(false);
    expect(PlanPolicyRuleSchema.safeParse(input({ feeFixedCents: 100_000_001 })).success).toBe(false);
    expect(PlanPolicyRuleSchema.safeParse(input({ feeOnNoShow: false, feeOnLateCancel: false })).success).toBe(false);
    expect(PlanPolicyRuleSchema.safeParse(input({ ...PLAN_POLICY_OFF, feeOnNoShow: true })).success).toBe(false);
    expect(PlanPolicyRuleSchema.safeParse(input({ feeFixedCents: 1.5 })).success).toBe(false);
    expect(PlanPolicyRuleSchema.safeParse({ ...input({}), nombre: "x" }).success).toBe(false); // strict
    expect(InheritPlanPolicyRuleSchema.safeParse({ practitionerId: PRO, expectedOpenId: "p1" }).success).toBe(true);
    expect(InheritPlanPolicyRuleSchema.safeParse({ practitionerId: PRO, expectedOpenId: null }).success).toBe(false);
    // normalizar: NONE limpia montos y motivos; no inventa un monto que falta.
    expect(normalizePlanPolicyValues({ ...normalizePlanPolicyValues(clinic), feeKind: "NONE" })).toMatchObject({
      feeFixedCents: null,
      feePercentBps: null,
      feeOnNoShow: false,
      feeOnLateCancel: false,
    });
    expect(normalizePlanPolicyValues({ ...PLAN_POLICY_OFF, feeKind: "FIXED", feeFixedCents: null }).feeFixedCents).toBeNull();

    // Filas crudas (json_agg: fechas como texto) y valores imposibles.
    const raw = { ...normalizePlanPolicyValues(clinic), id: "c1", practitionerId: null, effectiveFrom: "2026-11-01T03:00:00.000Z", effectiveTo: null };
    expect(planPolicyRuleFromRow(raw)).toEqual(clinic);
    expect(() => planPolicyRuleFromRow({ ...raw, feeKind: "OTRA" })).toThrow(/PlanPolicyRule c1/);
    expect(() => planPolicyRuleFromRow({ ...raw, effectiveFrom: "no-es-fecha" })).toThrow();

    // Audit sin PHI: solo nombres de acción estables.
    expect(Object.values(PLAN_POLICY_AUDIT)).toEqual(["plan_policy_rule.set", "plan_policy_rule.inherit", "plan_policy_rule.apply"]);
  });

  it("[CF6-PSM-K1-2] FIXED: el monto de la foto tal cual, con o sin precio del plan", () => {
    const q = fee(quotePlanAbsenceFee({ kind: "NO_SHOW", booking: CONFIRMED, planRule: foto({ feeFixedCents: 450_000 }), base: PRICED }));
    expect(q).toMatchObject({ kind: "fee", scope: "plan", feeKind: "NO_SHOW", ruleId: null, planRuleId: "ppr_1", quoteCents: 450_000, owedCents: 450_000 });
    expect(planFeeAmountCents(foto({ feeFixedCents: 450_000 }), UNPRICED)).toBe(450_000);
    expect(fee(quotePlanAbsenceFee({ kind: "LATE_CANCEL", booking: CONFIRMED, planRule: foto(), base: UNPRICED })).feeKind).toBe("LATE_CANCEL");
  });

  it("[CF6-PSM-K1-3] PERCENT sobre la cuota (COALESCE(Session.priceCents, pricePerSessionCents)), half-up a pesos", () => {
    const pct = (bps: number) => foto({ feeKind: "PERCENT", feeFixedCents: null, feePercentBps: bps });
    // 10 % de $12.345 = $1.234,50 → $1.235; 10 % de $12.344 = $1.234,40 → $1.234 (percentOfCentsHalfUpPesos).
    expect(planFeeAmountCents(pct(1_000), { ...PRICED, sessionPriceCents: 1_234_500 })).toBe(123_500);
    expect(planFeeAmountCents(pct(1_000), { ...PRICED, sessionPriceCents: 1_234_400 })).toBe(123_400);
    // 100 % = la cuota entera (D-CF6-B10: la sesión sigue disponible y la multa se suma).
    expect(fee(quotePlanAbsenceFee({ kind: "NO_SHOW", booking: CONFIRMED, planRule: pct(10_000), base: PRICED })).quoteCents).toBe(1_000_000);
    // Con precio, la base es la cuota aunque el Particular sea otro.
    expect(planFeeAmountCents(pct(5_000), { planHasPrice: true, sessionPriceCents: 1_000_000, particularQuoteCents: 9_000_000 })).toBe(500_000);
    // Con precio y sin cuota (sesión sin precio), NO cae al Particular: sin cargo.
    expect(quotePlanAbsenceFee({ kind: "NO_SHOW", booking: CONFIRMED, planRule: pct(5_000), base: { ...PRICED, sessionPriceCents: null } })).toEqual({ kind: "none", reason: "below-min" });
    expect(quotePlanAbsenceFee({ kind: "NO_SHOW", booking: CONFIRMED, planRule: pct(5_000), base: { ...PRICED, sessionPriceCents: 0 } })).toEqual({ kind: "none", reason: "below-min" });
  });

  it("[CF6-PSM-K1-4] PERCENT de un plan SIN precio: sobre el precio Particular (D-CF6-B7)", () => {
    const pct = foto({ feeKind: "PERCENT", feeFixedCents: null, feePercentBps: 2_500 });
    expect(fee(quotePlanAbsenceFee({ kind: "NO_SHOW", booking: CONFIRMED, planRule: pct, base: UNPRICED })).quoteCents).toBe(200_000);
    // Sin precio la cuota no se mira aunque venga (el plan no tiene precio: la cuota es un resto).
    expect(planFeeAmountCents(pct, { planHasPrice: false, sessionPriceCents: 4_000_000, particularQuoteCents: 800_000 })).toBe(200_000);
    // Sin Particular tampoco: sin cargo.
    expect(quotePlanAbsenceFee({ kind: "NO_SHOW", booking: CONFIRMED, planRule: pct, base: { ...UNPRICED, particularQuoteCents: null } })).toEqual({ kind: "none", reason: "below-min" });
  });

  it("[CF6-PSM-K1-5] sin cargo: menos de $1, motivo apagado, multa NONE, invitado, no CONFIRMED y plan sin foto", () => {
    // 0,01 % de $4.000 = $0,40 → $0 (half-up a pesos) → sin cargo; 50 % de $1 = $0,50 → $1 justo → cargo.
    const tiny = foto({ feeKind: "PERCENT", feeFixedCents: null, feePercentBps: 1 });
    expect(quotePlanAbsenceFee({ kind: "NO_SHOW", booking: CONFIRMED, planRule: tiny, base: { ...PRICED, sessionPriceCents: 400_000 } })).toEqual({ kind: "none", reason: "below-min" });
    const half = foto({ feeKind: "PERCENT", feeFixedCents: null, feePercentBps: 5_000 });
    expect(fee(quotePlanAbsenceFee({ kind: "NO_SHOW", booking: CONFIRMED, planRule: half, base: { ...PRICED, sessionPriceCents: 100 } })).quoteCents).toBe(100);
    // Motivo apagado en la foto.
    expect(quotePlanAbsenceFee({ kind: "LATE_CANCEL", booking: CONFIRMED, planRule: foto({ feeOnLateCancel: false }), base: PRICED })).toEqual({ kind: "none", reason: "kind-off" });
    expect(quotePlanAbsenceFee({ kind: "NO_SHOW", booking: CONFIRMED, planRule: foto({ feeOnNoShow: false }), base: PRICED })).toEqual({ kind: "none", reason: "kind-off" });
    // La foto tiene seña pero no multa.
    const depositOnly = foto({ feeKind: "NONE", feeFixedCents: null, feeOnNoShow: false, feeOnLateCancel: false });
    expect(quotePlanAbsenceFee({ kind: "NO_SHOW", booking: CONFIRMED, planRule: depositOnly, base: PRICED })).toEqual({ kind: "none", reason: "kind-off" });
    // Invitado y no CONFIRMED (E9 sigue).
    expect(quotePlanAbsenceFee({ kind: "NO_SHOW", booking: { ...CONFIRMED, patientId: null }, planRule: foto(), base: PRICED })).toEqual({ kind: "none", reason: "guest" });
    for (const s of ["PENDING", "COMPLETED", "CANCELLED", "NO_SHOW"] as const) {
      expect(quotePlanAbsenceFee({ kind: "NO_SHOW", booking: { ...CONFIRMED, fromStatus: s }, planRule: foto(), base: PRICED })).toEqual({ kind: "none", reason: "not-confirmed" });
    }
    // Plan sin foto (todos los de antes de M38): nunca.
    expect(quotePlanAbsenceFee({ kind: "NO_SHOW", booking: CONFIRMED, planRule: null, base: PRICED })).toEqual({ kind: "none", reason: "plan" });
  });

  it("[CF6-PSM-K1-6] prepaid = 0: la forma exacta que exige la rama del plan de booking_fee_guard; rige la foto sola (D-CF6-B8)", () => {
    const q = fee(quotePlanAbsenceFee({ kind: "NO_SHOW", booking: CONFIRMED, planRule: foto({ chargeViaMp: true }), base: PRICED }));
    // planRuleId = la foto, ruleId NULL, depositAppliedCents = 0, PENDING por el total (M38).
    expect(q).toEqual({
      kind: "fee",
      scope: "plan",
      feeKind: "NO_SHOW",
      ruleId: null,
      planRuleId: "ppr_1",
      quoteCents: 500_000,
      prepaidCents: 0,
      depositAppliedCents: 0,
      owedCents: 500_000,
      status: "PENDING",
      paidVia: null,
      chargeViaMp: true,
    });
    // Exactamente una regla (BookingFee_rule_source_check), en las dos variantes.
    const loose = fee(
      quoteAbsenceFee({
        kind: "NO_SHOW",
        booking: { fromStatus: "CONFIRMED", programId: null, patientId: "pat_1", createdAt: AR("2026-11-05T10:00:00") },
        practitionerId: PRO,
        versions: [
          {
            id: "afr_1",
            practitionerId: null,
            active: true,
            amountKind: "FIXED",
            fixedCents: 300_000,
            percentBps: null,
            onNoShow: true,
            onLateCancel: true,
            chargeViaMp: false,
            effectiveFrom: AR("2026-11-01T00:00:00"),
            effectiveTo: null,
          },
        ],
        now: AR("2026-11-12T10:00:00"),
        particularQuoteCents: null,
        prepaidCents: 100_000,
      })
    );
    expect([loose.scope, loose.ruleId, loose.planRuleId, loose.depositAppliedCents]).toEqual(["booking", "afr_1", null, 100_000]);
    for (const x of [q, loose]) expect([x.ruleId, x.planRuleId].filter((v) => v != null)).toHaveLength(1);
    // La foto sola: la cotización no recibe la regla de hoy ni la multa por turno (no hay forma de pasarlas) y el MP es el
    // de la foto.
    expect(fee(quotePlanAbsenceFee({ kind: "NO_SHOW", booking: CONFIRMED, planRule: foto({ chargeViaMp: false }), base: PRICED })).chargeViaMp).toBe(false);
  });

  it("[CF6-PSM-K1-7] copy: la pregunta del turno de plan (C-PSM8) y el aviso del plan en el portal (C-PSM13)", () => {
    const q = fee(quotePlanAbsenceFee({ kind: "NO_SHOW", booking: CONFIRMED, planRule: foto(), base: PRICED }));
    const p = feePromptOf("bk_1", q);
    // Misma pregunta (título y botones); la línea es la del plan.
    expect(p.title).toBe(`¿Cobrar cargo por ausencia de ${formatARS(500_000)}?`);
    expect([p.chargeLabel, p.skipLabel]).toEqual(["Cobrar", "No cobrar"]);
    expect(p).toMatchObject({ bookingId: "bk_1", kind: "NO_SHOW", quoteCents: 500_000, prepaidCents: 0, depositAppliedCents: 0, owedCents: 500_000 });
    expect(p.line).toBe("Se suma a lo que debe del plan: se lo cobrás en Recepción.");
    expect(feePromptOf("bk_1", { ...q, chargeViaMp: true }).line).toBe(
      "Se suma a lo que debe del plan: se lo cobrás en Recepción o lo paga por el link."
    );
    // Cuota ya cobrada (a mano o con el plan): suma la línea de la sesión, nunca «El copago ya está cobrado.».
    const paidLine = "Se suma a lo que debe del plan: se lo cobrás en Recepción. La sesión ya está paga: queda para el turno que la reemplace.";
    expect(feePromptOf("bk_1", q, { sessionPaid: true }).line).toBe(paidLine);
    expect(feePromptOf("bk_1", q, { copagoCollected: true }).line).toBe(paidLine);
    expect(feePromptOf("bk_1", q, { copagoCollected: false, sessionPaid: false }).line).toBe(p.line);
    expect(BOOKING_FEE_COPY.promptPlanSessionPaid).toBe("La sesión ya está paga: queda para el turno que la reemplace.");
    // El turno suelto no cambia: sin seña, la línea de la deuda; `sessionPaid` no le suma nada.
    const looseQuote = { ...q, scope: "booking", ruleId: "afr_1", planRuleId: null } as unknown as FeeQuote;
    expect(feePromptOf("bk_1", looseQuote).line).toBe(BOOKING_FEE_COPY.promptDebt(false));
    expect(feePromptOf("bk_1", looseQuote, { sessionPaid: true }).line).toBe(BOOKING_FEE_COPY.promptDebt(false));
    expect(JSON.stringify(feePromptOf("bk_1", q, { sessionPaid: true }))).not.toMatch(/→|plan_|ppr_/);

    // Aviso del plan en el portal (C-PSM13, literal).
    const notice = (r: Parameters<typeof planPolicyNotice>[0], m: number | null, o?: Parameters<typeof planPolicyNotice>[2]) =>
      planPolicyNotice(r, m, o).lines;
    expect(notice(foto(), 1_440)).toEqual([
      `Si no venís o avisás con menos de 24 h, se cobra un cargo de ${formatARS(500_000)}, que se suma a lo que debés del plan.`,
    ]);
    expect(notice(foto({ feeOnLateCancel: false }), 1_440)).toEqual([
      `Si no venís, se cobra un cargo de ${formatARS(500_000)}, que se suma a lo que debés del plan.`,
    ]);
    expect(notice(foto({ feeOnNoShow: false }), 120)).toEqual([
      `Si avisás con menos de 2 h, se cobra un cargo de ${formatARS(500_000)}, que se suma a lo que debés del plan.`,
    ]);
    // Sin plazo no hay tardía (D-AUS-6); solo tardía y sin plazo → sin aviso.
    expect(notice(foto(), null)).toEqual([`Si no venís, se cobra un cargo de ${formatARS(500_000)}, que se suma a lo que debés del plan.`]);
    expect(notice(foto({ feeOnNoShow: false }), null)).toEqual([]);
    const pct = foto({ feeKind: "PERCENT", feeFixedCents: null, feePercentBps: 1_250 });
    expect(notice(pct, 1_440)).toEqual([
      "Si no venís o avisás con menos de 24 h, se cobra un cargo del 12,5 % del precio de la sesión, que se suma a lo que debés del plan.",
    ]);
    expect(notice(pct, 1_440, { feeQuoteCents: 125_000 })[0]).toContain(`un cargo de ${formatARS(125_000)},`);
    // Sin foto o sin multa: sin líneas (nunca la seña ni la multa por turno).
    expect(notice(null, 1_440)).toEqual([]);
    expect(notice(foto({ feeKind: "NONE", feeFixedCents: null, feeOnNoShow: false, feeOnLateCancel: false }), 1_440)).toEqual([]);
  });

  it("[CF6-PSM-K1-8] mapeo de los errores nuevos de M38 a copy (nunca crudos)", () => {
    const db = (code: string, message: string) => bookingFeeDbError({ code, message });
    // booking_fee_guard, rama del plan (RAISE literales de M38).
    expect(db("P0001", "BookingFee bf_1: la regla ppr_1 no es la del plan del turno o no cobra ese motivo; INSERT rechazado")?.code).toBe("stale");
    expect(db("P0001", "BookingFee bf_1: el cargo de un turno de plan usa la regla del plan, no aplica lo pagado de antemano y nace PENDING; INSERT rechazado")?.code).toBe("generic");
    // Se conservan los de M33 (el primer RAISE de M38 ya no dice «es de un plan»).
    expect(db("P0001", "BookingFee bf_1: el turno bk_1 no está cerrado con ese motivo o no es de ese profesional; INSERT rechazado")?.code).toBe("stale");
    expect(db("P0001", "BookingFee bf_1: el turno bk_1 no está cerrado con ese motivo, es de un plan o no es de ese profesional; INSERT rechazado")?.code).toBe("stale");
    expect(db("P0001", "BookingFee bf_1: la regla afr_1 no es del consultorio ni de ese profesional; INSERT rechazado")?.code).toBe("stale");
    expect(db("P0001", "BookingFee bf_1: nace PENDING o PAID por lo pagado de antemano; INSERT rechazado")?.code).toBe("generic");
    // CHECK y FK nuevos sobre BookingFee.
    expect(db("23514", 'new row for relation "BookingFee" violates check constraint "BookingFee_rule_source_check"')?.code).toBe("generic");
    expect(db("23503", 'insert or update on table "BookingFee" violates foreign key constraint "BookingFee_planRule_tenant_fkey"')?.code).toBe("stale");

    // PlanPolicyRule (plan_policy_rule_guard, únicos parciales, CHECK y FK).
    const pp = (code: string, message: string) => planPolicyDbError({ code, message });
    expect(pp("23514", "PlanPolicyRule ppr_1: solo se cierra una versión vigente; UPDATE rechazado")?.code).toBe("conflict");
    expect(pp("P0001", "PlanPolicyRule no se borra nunca (se cierra): DELETE rechazado")?.code).toBe("generic");
    expect(pp("23505", 'duplicate key value violates unique constraint "PlanPolicyRule_clinic_open_key"')?.code).toBe("conflict");
    expect(pp("23505", 'duplicate key value violates unique constraint "PlanPolicyRule_practitioner_open_key"')?.code).toBe("conflict");
    expect(pp("23514", 'new row for relation "PlanPolicyRule" violates check constraint "PlanPolicyRule_fee_check"')?.code).toBe("invalid");
    expect(pp("23503", 'violates foreign key constraint "PlanPolicyRule_practitioner_tenant_fkey"')?.code).toBe("notFound");
    expect(pp("23505", 'duplicate key value violates unique constraint "BookingFee_bookingId_live_key"')).toBeNull();
    expect(pp("P0001", "algo que no es de M38")).toBeNull();
    expect(pp("23514", "PlanPolicyRule ppr_1: solo se cierra una versión vigente; UPDATE rechazado")?.error).toBe(PLAN_POLICY_COPY.conflict);

    // Ningún copy muestra nombres de tablas, SQLSTATE ni flechas.
    for (const v of [...Object.values(PLAN_POLICY_COPY), BOOKING_FEE_COPY.promptPlanDebt(true), BOOKING_FEE_COPY.promptPlanSessionPaid]) {
      expect(v).not.toMatch(/PlanPolicyRule|BookingFee|P0001|23514|→/);
    }
  });
});
