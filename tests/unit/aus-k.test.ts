/**
 * [AUS-K1-14] BC3 W1 · AUS-K: núcleo PURO del cargo por ausencia (`wip-20/bc-design-aus.md` §C C-AUS1/2/3/4/7, §D, §F).
 * Símbolos reales, nada que mockear: `lib/absence-fee-logic.ts`, `lib/booking-fees-types.ts`, `lib/booking-close-logic.ts`.
 *
 * Corre en `TZ=UTC` (`npm test`) y en `TZ=America/Argentina/Buenos_Aires` (`npm run test:tz-ar`): toda la lógica compara
 * INSTANTES (`getTime()`), nunca días de calendario del host. Los fixtures usan turnos y cierres a las 23:30 AR (= otro
 * día en UTC) para que una comparación por fecha local se note en una de las dos corridas.
 */
import { describe, expect, it } from "vitest";
import {
  type AbsenceFeeRuleVersion,
  absenceFeeAmountCents,
  absenceRuleVersionAt,
  applyPrepaidToFee,
  bookingFeeEligibility,
  canGenerateFeeLater,
  collectManualPatch,
  feeGenerateDeadline,
  feeLinkEligible,
  feePromptOf,
  feeQuoteStillValid,
  feeReactivateDecision,
  feeWaiveDecision,
  isLateCancel,
  lateCancelRef,
  patientLatePenalty,
  prepaidCentsOf,
  quoteAbsenceFee,
  refundWaivePatch,
  resolveAbsenceRule,
  samePatientPenalty,
  uncollectPatch,
  waivePatch,
  canDecideFee,
} from "@/lib/absence-fee-logic";
import {
  BOOKING_FEE_COPY,
  FeeDecisionSchema,
  FeeCollectInputSchema,
  PatientFeeDuesInputSchema,
  bookingFeeDbError,
  bookingFeeIdempotencyKey,
  feeLinkIdempotencyKey,
  portalFeeLinkIdempotencyKey,
} from "@/lib/booking-fees-types";
import {
  CANCEL_SOURCES,
  CLOSE_PATH_SOURCE,
  closeTrailPatch,
  feeCapableSource,
  lateCancelCountsInReports,
  patientClosePath,
  type ClosePath,
} from "@/lib/booking-close-logic";
import { formatARS } from "@/lib/format";
import { quotePlanAbsenceFee } from "@/lib/plan-policy-logic";
import type { PlanFeeRule } from "@/lib/plan-policy-types";

const AR = (s: string) => new Date(`${s}-03:00`);
const PRO = "pro_1";
const OTHER = "pro_2";

function rule(over: Partial<AbsenceFeeRuleVersion> & { id: string }): AbsenceFeeRuleVersion {
  return {
    practitionerId: null,
    active: true,
    amountKind: "FIXED",
    fixedCents: 500_000,
    percentBps: null,
    onNoShow: true,
    onLateCancel: true,
    chargeViaMp: true,
    effectiveFrom: AR("2026-11-01T00:00:00"),
    effectiveTo: null,
    ...over,
  };
}

describe("[AUS-K] núcleo del cargo por ausencia", () => {
  it("[AUS-K1] versión por instante: la del profesional gana a la del consultorio; borde semiabierto [from, to)", () => {
    const clinic = rule({ id: "c1" });
    const proOld = rule({
      id: "p1",
      practitionerId: PRO,
      fixedCents: 300_000,
      effectiveFrom: AR("2026-11-05T10:00:00"),
      effectiveTo: AR("2026-11-10T23:30:00"),
    });
    const proNew = rule({ id: "p2", practitionerId: PRO, fixedCents: 700_000, effectiveFrom: AR("2026-11-10T23:30:00") });
    const vs = [clinic, proOld, proNew, rule({ id: "x", practitionerId: OTHER, effectiveFrom: AR("2026-11-02T00:00:00") })];
    expect(absenceRuleVersionAt(vs, PRO, AR("2026-11-07T09:00:00"))?.id).toBe("p1");
    // El borde exacto `effectiveTo` ya es de la versión siguiente (misma convención que Caja: from ≤ at < to).
    expect(absenceRuleVersionAt(vs, PRO, AR("2026-11-10T23:30:00"))?.id).toBe("p2");
    expect(absenceRuleVersionAt(vs, PRO, new Date(AR("2026-11-10T23:30:00").getTime() - 1))?.id).toBe("p1");
    // Antes del override del profesional rige la del consultorio; la de otro profesional nunca.
    expect(absenceRuleVersionAt(vs, PRO, AR("2026-11-03T12:00:00"))?.id).toBe("c1");
    expect(absenceRuleVersionAt(vs, "pro_9", AR("2026-11-03T12:00:00"))?.id).toBe("c1");
    // Antes de cualquier regla: sin multa (D-AUS-22: nace apagada; solo cobra turnos sacados después de activarla).
    expect(absenceRuleVersionAt(vs, PRO, AR("2026-10-31T23:59:59"))).toBeNull();
  });

  it("[AUS-K2] con hueco: el profesional cerró su override (volvió a heredar) → rige la del consultorio", () => {
    const clinic = rule({ id: "c1", fixedCents: 200_000 });
    const pro = rule({
      id: "p1",
      practitionerId: PRO,
      effectiveFrom: AR("2026-11-03T00:00:00"),
      effectiveTo: AR("2026-11-06T00:00:00"),
    });
    expect(absenceRuleVersionAt([clinic, pro], PRO, AR("2026-11-04T00:00:00"))?.id).toBe("p1");
    expect(absenceRuleVersionAt([clinic, pro], PRO, AR("2026-11-08T00:00:00"))?.id).toBe("c1");
    // Hueco en las dos (el consultorio cerró sin abrir otra): sin multa.
    const clinicClosed = rule({ id: "c0", effectiveTo: AR("2026-11-02T00:00:00") });
    expect(absenceRuleVersionAt([clinicClosed], PRO, AR("2026-11-04T00:00:00"))).toBeNull();
  });

  it("[AUS-K3] activa al crear Y activa hoy (con la misma resolución) y el motivo prendido en las dos", () => {
    const created = AR("2026-11-05T10:00:00");
    const now = AR("2026-11-12T23:30:00");
    const on = rule({ id: "c1", effectiveTo: AR("2026-11-10T00:00:00") });
    const off = rule({ id: "c2", active: false, effectiveFrom: AR("2026-11-10T00:00:00") });
    const base = { practitionerId: PRO, bookingCreatedAt: created, now, kind: "NO_SHOW" as const };
    expect(resolveAbsenceRule({ ...base, versions: [on] })).toEqual({ kind: "none", reason: "no-rule-today" });
    expect(resolveAbsenceRule({ ...base, versions: [on, off] })).toEqual({ kind: "none", reason: "inactive-today" });
    const onAgain = rule({ id: "c2", fixedCents: 900_000, effectiveFrom: AR("2026-11-10T00:00:00") });
    const ok = resolveAbsenceRule({ ...base, versions: [on, onAgain] });
    // Monto de la versión que cubre `Booking.createdAt` (c1), no la de hoy.
    expect(ok.kind === "rule" && ok.rule.id).toBe("c1");
    expect(ok.kind === "rule" && ok.today.id).toBe("c2");
    // Apagada al crear (aunque hoy esté prendida): sin cargo.
    const offAtCreation = rule({ id: "c1", active: false, effectiveTo: AR("2026-11-10T00:00:00") });
    expect(resolveAbsenceRule({ ...base, versions: [offAtCreation, onAgain] })).toEqual({
      kind: "none",
      reason: "inactive-at-creation",
    });
    // Turno sacado antes de que existiera la multa: sin cargo.
    expect(resolveAbsenceRule({ ...base, versions: [onAgain] })).toEqual({ kind: "none", reason: "no-rule" });
    // Hoy el motivo está apagado (solo tardías): sin cargo por ausente.
    const lateOnly = rule({ id: "c2", onNoShow: false, effectiveFrom: AR("2026-11-10T00:00:00") });
    expect(resolveAbsenceRule({ ...base, versions: [on, lateOnly] })).toEqual({ kind: "none", reason: "kind-off" });
    expect(resolveAbsenceRule({ ...base, kind: "LATE_CANCEL", versions: [on, lateOnly] }).kind).toBe("rule");
    // MP: la de hoy también tiene que tenerlo prendido (el link se arma hoy).
    const noMpToday = rule({ id: "c2", chargeViaMp: false, effectiveFrom: AR("2026-11-10T00:00:00") });
    const r = resolveAbsenceRule({ ...base, versions: [on, noMpToday] });
    expect(r.kind === "rule" && r.chargeViaMp).toBe(false);
  });

  it("[AUS-K4] FIXED: el monto de la regla tal cual", () => {
    expect(absenceFeeAmountCents(rule({ id: "r", fixedCents: 450_000 }), null)).toBe(450_000);
    expect(absenceFeeAmountCents(rule({ id: "r", fixedCents: 450_000 }), 1_000_000)).toBe(450_000);
  });

  it("[AUS-K5] PERCENT sobre particularQuoteCents, redondeado a pesos half-up; sin precio → sin cargo", () => {
    const pct = (bps: number) => rule({ id: "r", amountKind: "PERCENT", fixedCents: null, percentBps: bps });
    // 10 % de $12.345 = $1.234,50 → $1.235 (half-up).
    expect(absenceFeeAmountCents(pct(1_000), 1_234_500)).toBe(123_500);
    // 10 % de $12.344 = $1.234,40 → $1.234.
    expect(absenceFeeAmountCents(pct(1_000), 1_234_400)).toBe(123_400);
    // 33,33 % de $10.000 = $3.333 exacto.
    expect(absenceFeeAmountCents(pct(3_333), 1_000_000)).toBe(333_300);
    // 100 %.
    expect(absenceFeeAmountCents(pct(10_000), 1_500_000)).toBe(1_500_000);
    // $0,50 justo → $1 (half-up), $0,49 → $0.
    expect(absenceFeeAmountCents(pct(5_000), 100)).toBe(100);
    expect(absenceFeeAmountCents(pct(4_900), 100)).toBe(0);
    expect(absenceFeeAmountCents(pct(1_000), null)).toBe(0);
    expect(absenceFeeAmountCents(pct(1_000), 0)).toBe(0);
  });

  it("[AUS-K6] menos de $1 → sin cargo (D-AUS-12)", () => {
    const tiny = rule({ id: "r", amountKind: "PERCENT", fixedCents: null, percentBps: 1 });
    const q = quoteAbsenceFee({
      kind: "NO_SHOW",
      booking: { fromStatus: "CONFIRMED", programId: null, patientId: "pat", createdAt: AR("2026-11-05T10:00:00") },
      practitionerId: PRO,
      versions: [tiny],
      now: AR("2026-11-12T10:00:00"),
      particularQuoteCents: 400_000, // 0,01 % de $4.000 = $0,40 → $0 (half-up a pesos)
      prepaidCents: 0,
    });
    expect(q).toEqual({ kind: "none", reason: "below-min" });
  });

  it("[AUS-K7] la mayor: multa < pagado → PAID por lo pagado (DEPOSIT), el sobrante no queda a favor", () => {
    expect(applyPrepaidToFee(300_000, 500_000)).toEqual({
      depositAppliedCents: 300_000,
      owedCents: 0,
      status: "PAID",
      paidVia: "DEPOSIT",
    });
  });

  it("[AUS-K8] la mayor: multa = pagado → PAID; multa > pagado → PENDING por la diferencia; sin pagado → PENDING entera", () => {
    expect(applyPrepaidToFee(500_000, 500_000)).toEqual({
      depositAppliedCents: 500_000,
      owedCents: 0,
      status: "PAID",
      paidVia: "DEPOSIT",
    });
    expect(applyPrepaidToFee(800_000, 500_000)).toEqual({
      depositAppliedCents: 500_000,
      owedCents: 300_000,
      status: "PENDING",
      paidVia: null,
    });
    expect(applyPrepaidToFee(800_000, 0)).toEqual({ depositAppliedCents: 0, owedCents: 800_000, status: "PENDING", paidVia: null });
  });

  it("[AUS-K9] pagado de antemano: solo cobros PAID efectivos del turno; sin asignaciones del plan ni links libres", () => {
    const B = "bk_1";
    const c = (over: Partial<Parameters<typeof prepaidCentsOf>[0][number]>) => ({
      status: "PAID",
      kind: "DEPOSIT" as const,
      bookingId: B,
      imputedBookingId: null,
      imputedKind: null,
      amountCents: 100_000,
      ...over,
    });
    const charges = [
      c({}), // seña del turno: cuenta
      c({ status: "ACTIVE" }), // sin pagar: no
      c({ status: "REFUNDED" }), // reintegrado: no
      c({ imputedBookingId: "bk_otro", imputedKind: "DEPOSIT" }), // imputado a otro turno: ya no es de este
      c({ bookingId: null, kind: "FREE", imputedBookingId: B, imputedKind: "DEPOSIT", amountCents: 50_000 }), // imputado acá
      c({ bookingId: null, kind: "FREE", amountCents: 70_000 }), // link libre / pago del plan / link de cargo: no
      c({ bookingId: "bk_otro" }), // de otro turno
    ];
    expect(prepaidCentsOf(charges, B)).toBe(150_000);

    // CF6b (C-PSM8, D-CF6-B9): en un turno de plan lo pagado de antemano NO se aplica al cargo (sigue contando en el saldo
    // del plan, D-CF5-14): prepaid = 0, nada aplicado y nace PENDING por el total, aunque el turno tenga seña o asignaciones.
    const foto: PlanFeeRule = { id: "ppr_1", feeKind: "FIXED", feeFixedCents: 400_000, feePercentBps: null, feeOnNoShow: true, feeOnLateCancel: false, chargeViaMp: false };
    const plan = quotePlanAbsenceFee({
      kind: "NO_SHOW",
      booking: { fromStatus: "CONFIRMED", programId: "pr_1", patientId: "pat" },
      planRule: foto,
      base: { planHasPrice: true, sessionPriceCents: 1_000_000, particularQuoteCents: null },
    });
    expect(plan).toMatchObject({ kind: "fee", scope: "plan", prepaidCents: 0, depositAppliedCents: 0, owedCents: 400_000, status: "PENDING", paidVia: null });
  });

  it("[AUS-K10] FULL cuenta como pagado de antemano (D-AUS-10 / §H-3)", () => {
    const B = "bk_1";
    expect(
      prepaidCentsOf(
        [
          { status: "PAID", kind: "FULL", bookingId: B, imputedBookingId: null, imputedKind: null, amountCents: 1_200_000 },
          { status: "PAID", kind: "FREE", bookingId: null, imputedBookingId: B, imputedKind: "FULL", amountCents: 300_000 },
        ],
        B,
      ),
    ).toBe(1_500_000);
  });

  it("[AUS-K11] tarde contra patientCancelRequestedAt del MISMO horario, no contra uno viejo; sin plazo no hay tardía", () => {
    const scheduledFor = AR("2026-11-13T10:30:00");
    const W = 24 * 60; // 24 h
    // Avisó a las 9:00 del día anterior (25,5 h antes) para ESTE horario; el staff cancela hoy 9:00: a tiempo.
    const sameSlot = {
      scheduledFor,
      cancelledAt: AR("2026-11-13T09:00:00"),
      patientCancelRequestedAt: AR("2026-11-12T09:00:00"),
      patientReplyFor: scheduledFor,
      windowMinutes: W,
    };
    expect(lateCancelRef(sameSlot).getTime()).toBe(AR("2026-11-12T09:00:00").getTime());
    expect(isLateCancel(sameSlot)).toBe(false);
    // El aviso era de OTRO horario (el turno se reprogramó después): se mide contra la cancelación → tarde.
    const oldSlot = { ...sameSlot, patientReplyFor: AR("2026-11-10T10:30:00") };
    expect(lateCancelRef(oldSlot).getTime()).toBe(AR("2026-11-13T09:00:00").getTime());
    expect(isLateCancel(oldSlot)).toBe(true);
    // Borde exacto: `scheduledFor − ref = plazo` es a tiempo (misma regla `≥` que isWithinWindow); 1 ms después, tarde.
    const edge = { scheduledFor, cancelledAt: AR("2026-11-12T10:30:00"), patientCancelRequestedAt: null, patientReplyFor: null, windowMinutes: W };
    expect(isLateCancel(edge)).toBe(false);
    expect(isLateCancel({ ...edge, cancelledAt: new Date(edge.cancelledAt.getTime() + 1) })).toBe(true);
    // Sin plazo (NULL) o fuera del CHECK: nunca tardía (D-AUS-6, fail-closed a «sin cargo»).
    expect(isLateCancel({ ...oldSlot, windowMinutes: null })).toBe(false);
    expect(isLateCancel({ ...oldSlot, windowMinutes: 99_999 })).toBe(false);
    // Plazo 0: solo es tarde si se cancela con el turno ya empezado.
    expect(isLateCancel({ ...edge, windowMinutes: 0, cancelledAt: AR("2026-11-13T10:29:00") })).toBe(false);
    expect(isLateCancel({ ...edge, windowMinutes: 0, cancelledAt: AR("2026-11-13T10:31:00") })).toBe(true);
  });

  it("[AUS-K12] «Generar cargo»: hasta 30 días (instantes UTC) después del cierre; sin rastro no se genera", () => {
    const closed = AR("2026-11-01T23:30:00"); // 02:30 UTC del 2-nov
    const deadline = feeGenerateDeadline(closed);
    expect(deadline.getTime() - closed.getTime()).toBe(30 * 24 * 60 * 60 * 1000);
    expect(canGenerateFeeLater({ closedAt: closed, now: deadline })).toBe(true);
    expect(canGenerateFeeLater({ closedAt: closed, now: new Date(deadline.getTime() + 1) })).toBe(false);
    expect(canGenerateFeeLater({ closedAt: closed, now: AR("2026-12-01T23:29:59") })).toBe(true);
    expect(canGenerateFeeLater({ closedAt: closed, now: AR("2026-12-01T23:30:01") })).toBe(false);
    expect(canGenerateFeeLater({ closedAt: null, now: closed })).toBe(false);
  });

  it("[AUS-K13] nunca cargo: plan sin foto, invitado, no CONFIRMED; con foto cotiza por la regla del plan; fuentes del sistema; el rastro nunca escribe la hora", () => {
    expect(bookingFeeEligibility({ fromStatus: "CONFIRMED", programId: null, patientId: "p" })).toBeNull();
    // CF6b (C-PSM8, P0-17): plan SIN foto (todos los de antes de M38, o un caller de BC3 que no pasa la foto) → nunca.
    expect(bookingFeeEligibility({ fromStatus: "CONFIRMED", programId: "pr", patientId: "p" })).toBe("plan");
    expect(bookingFeeEligibility({ fromStatus: "CONFIRMED", programId: "pr", patientId: "p", planRuleId: null })).toBe("plan");
    // Con foto: elegible (cotiza por la regla del plan); invitado y no CONFIRMED siguen afuera.
    expect(bookingFeeEligibility({ fromStatus: "CONFIRMED", programId: "pr", patientId: "p", planRuleId: "ppr" })).toBeNull();
    expect(bookingFeeEligibility({ fromStatus: "CONFIRMED", programId: "pr", patientId: null, planRuleId: "ppr" })).toBe("guest");
    expect(bookingFeeEligibility({ fromStatus: "PENDING", programId: "pr", patientId: "p", planRuleId: "ppr" })).toBe("not-confirmed");
    // La foto solo cuenta con programId: en un turno suelto no cambia nada.
    expect(bookingFeeEligibility({ fromStatus: "CONFIRMED", programId: null, patientId: "p", planRuleId: "ppr" })).toBeNull();
    const foto: PlanFeeRule = { id: "ppr", feeKind: "PERCENT", feeFixedCents: null, feePercentBps: 5_000, feeOnNoShow: true, feeOnLateCancel: true, chargeViaMp: true };
    const planBooking = { fromStatus: "CONFIRMED" as const, programId: "pr", patientId: "p" };
    const base = { planHasPrice: true, sessionPriceCents: 1_200_000, particularQuoteCents: 900_000 };
    expect(quotePlanAbsenceFee({ kind: "NO_SHOW", booking: planBooking, planRule: null, base })).toEqual({ kind: "none", reason: "plan" });
    expect(quotePlanAbsenceFee({ kind: "NO_SHOW", booking: planBooking, planRule: foto, base })).toMatchObject({
      kind: "fee",
      scope: "plan",
      ruleId: null,
      planRuleId: "ppr",
      quoteCents: 600_000,
    });
    // Por AbsenceFeeRule, un turno de plan nunca cotiza (aunque el objeto traiga la foto por tipado estructural).
    const looseVersions = [rule({ id: "c1" })];
    const planWithFoto = { ...planBooking, createdAt: AR("2026-11-05T10:00:00"), planRuleId: "ppr" };
    expect(
      quoteAbsenceFee({ kind: "NO_SHOW", booking: planWithFoto, practitionerId: PRO, versions: looseVersions, now: AR("2026-11-12T10:00:00"), particularQuoteCents: null, prepaidCents: 0 })
    ).toEqual({ kind: "none", reason: "plan" });
    expect(bookingFeeEligibility({ fromStatus: "CONFIRMED", programId: null, patientId: null })).toBe("guest");
    expect(bookingFeeEligibility({ fromStatus: "PENDING", programId: null, patientId: "p" })).toBe("not-confirmed");
    expect(bookingFeeEligibility({ fromStatus: "COMPLETED", programId: null, patientId: "p" })).toBe("not-confirmed");

    // Fuente por camino: los 15 caminos tienen una fuente del CHECK; candado, plan, archivo y reserva vencida nunca cobran.
    for (const [path, src] of Object.entries(CLOSE_PATH_SOURCE)) {
      expect(CANCEL_SOURCES, path).toContain(src);
    }
    for (const s of ["BLOCK", "PLAN", "ARCHIVE", "HOLD_LAPSED", "UNKNOWN"] as const) expect(feeCapableSource(s)).toBe(false);
    for (const s of ["STAFF", "PATIENT_PORTAL", "PATIENT_LINK"] as const) expect(feeCapableSource(s)).toBe(true);
    // Reportes (C-REP+, D-AUS-21): UNKNOWN cuenta; las del sistema no.
    expect(lateCancelCountsInReports("UNKNOWN")).toBe(true);
    expect(lateCancelCountsInReports("HOLD_LAPSED")).toBe(false);
    expect(patientClosePath("patient")).toBe("portal");
    expect(patientClosePath("guest")).toBe("manage-link");

    // Parche del rastro: fuente y quién SOLO en la transición; nunca `cancelledAt` / `noShowAt`.
    const cancel = closeTrailPatch({ from: "CONFIRMED", to: "CANCELLED", path: "staff-status", byUserId: "u1" });
    expect(cancel).toEqual({ cancelSource: "STAFF", cancelledByUserId: "u1" });
    expect(closeTrailPatch({ from: "CONFIRMED", to: "NO_SHOW", path: "reception-no-show", byUserId: "u2" })).toEqual({
      noShowByUserId: "u2",
    });
    expect(closeTrailPatch({ from: "CANCELLED", to: "CANCELLED", path: "staff-status", byUserId: "u1" })).toEqual({});
    expect(closeTrailPatch({ from: "NO_SHOW", to: "CONFIRMED", path: "staff-status", byUserId: "u1" })).toEqual({});
    expect(closeTrailPatch({ from: "CONFIRMED", to: "CANCELLED", path: "manage-link", byUserId: null })).toEqual({
      cancelSource: "PATIENT_LINK",
      cancelledByUserId: null,
    });
    for (const p of Object.keys(CLOSE_PATH_SOURCE) as ClosePath[]) {
      for (const to of ["CANCELLED", "NO_SHOW"] as const) {
        try {
          const patch = closeTrailPatch({ from: "CONFIRMED", to, path: p, byUserId: "u" });
          expect(Object.keys(patch)).not.toContain("cancelledAt");
          expect(Object.keys(patch)).not.toContain("noShowAt");
        } catch (e) {
          // Un camino que no puede cerrar con ese estado (p. ej. el candado marcando Ausente) es un bug del caller.
          expect(String(e)).toMatch(/booking-close-logic/);
        }
      }
    }
    expect(() => closeTrailPatch({ from: "CONFIRMED", to: "NO_SHOW", path: "day-lock", byUserId: null })).toThrow();
  });

  it("[AUS-K14] cotización, pregunta, perdón (W0-REV-1), copy y mapeo de los errores de M33", () => {
    const versions = [rule({ id: "c1", fixedCents: 800_000 })];
    const booking = { fromStatus: "CONFIRMED" as const, programId: null, patientId: "pat", createdAt: AR("2026-11-05T10:00:00") };
    const q = quoteAbsenceFee({
      kind: "NO_SHOW",
      booking,
      practitionerId: PRO,
      versions,
      now: AR("2026-11-12T10:00:00"),
      particularQuoteCents: null,
      prepaidCents: 500_000,
    });
    expect(q).toMatchObject({
      kind: "fee",
      scope: "booking",
      feeKind: "NO_SHOW",
      ruleId: "c1",
      planRuleId: null,
      quoteCents: 800_000,
      prepaidCents: 500_000,
      depositAppliedCents: 500_000,
      owedCents: 300_000,
      status: "PENDING",
      chargeViaMp: true,
    });
    if (q.kind !== "fee") throw new Error("esperaba un cargo");
    // Cotización cambiada → se vuelve a preguntar.
    expect(feeQuoteStillValid(800_000, q)).toBe(true);
    expect(feeQuoteStillValid(700_000, q)).toBe(false);
    // Turno de plan → nunca por AbsenceFeeRule (con foto va por `quotePlanAbsenceFee`, [AUS-K13]).
    expect(quoteAbsenceFee({ kind: "NO_SHOW", booking: { ...booking, programId: "pr" }, practitionerId: PRO, versions, now: AR("2026-11-12T10:00:00"), particularQuoteCents: null, prepaidCents: 0 })).toEqual({ kind: "none", reason: "plan" });

    // Pregunta del staff (C-AUS3): copy armado en el server.
    const prompt = feePromptOf("bk_1", q);
    expect(prompt.title).toBe(`¿Cobrar cargo por ausencia de ${formatARS(800_000)}?`);
    expect(prompt.line).toBe(`Se descuenta la seña de ${formatARS(500_000)}: quedan ${formatARS(300_000)}.`);
    expect([prompt.chargeLabel, prompt.skipLabel]).toEqual(["Cobrar", "No cobrar"]);
    const covered = quoteAbsenceFee({ kind: "NO_SHOW", booking, practitionerId: PRO, versions, now: AR("2026-11-12T10:00:00"), particularQuoteCents: null, prepaidCents: 900_000 });
    if (covered.kind !== "fee") throw new Error("esperaba un cargo");
    expect(feePromptOf("bk_1", covered).line).toBe(`La seña de ${formatARS(900_000)} queda retenida.`);
    const noPrepaid = quoteAbsenceFee({ kind: "NO_SHOW", booking, practitionerId: PRO, versions, now: AR("2026-11-12T10:00:00"), particularQuoteCents: null, prepaidCents: 0 });
    if (noPrepaid.kind !== "fee") throw new Error("esperaba un cargo");
    // ZB-8: sin pagado de antemano, dice que crea una deuda (no que registra un pago); sin prometer mail.
    expect(feePromptOf("bk_1", noPrepaid).line).toBe(
      noPrepaid.chargeViaMp
        ? "Queda como deuda del paciente: se la cobrás en Recepción o él la paga por el link."
        : "Queda como deuda del paciente: se la cobrás en Recepción."
    );
    expect(feePromptOf("bk_1", { ...noPrepaid, chargeViaMp: true }).line).toMatch(/por el link\.$/);
    expect(feePromptOf("bk_1", { ...noPrepaid, chargeViaMp: false }).line).toMatch(/en Recepción\.$/);
    // Nada de «→» en el copy (brief: sin flechas).
    expect(JSON.stringify(prompt)).not.toContain("→");

    // Paciente tarde (C-AUS4): sin nada → WhatsApp; con seña y/o multa → «Cancelar igual» con la pérdida armada.
    expect(patientLatePenalty({ prepaidCents: 0, quote: null })).toEqual({ mode: "whatsapp" });
    const p1 = patientLatePenalty({ prepaidCents: 500_000, quote: q });
    expect(p1).toEqual({ mode: "forfeit", forfeitCents: 500_000, feeCents: 800_000, feeOwedCents: 300_000 });
    expect(patientLatePenalty({ prepaidCents: 500_000, quote: null })).toEqual({ mode: "forfeit", forfeitCents: 500_000, feeCents: 0, feeOwedCents: 0 });
    expect(samePatientPenalty(p1, { mode: "forfeit", forfeitCents: 500_000, feeCents: 800_000, feeOwedCents: 300_000 })).toBe(true);
    expect(samePatientPenalty(p1, { mode: "forfeit", forfeitCents: 500_000, feeCents: 900_000, feeOwedCents: 400_000 })).toBe(false);
    expect(BOOKING_FEE_COPY.patientPenaltyLines({ forfeitCents: 500_000, feeOwedCents: 300_000 })).toEqual([
      `Perdés la seña de ${formatARS(500_000)}.`,
      `Se te cobra un cargo de ${formatARS(300_000)}.`,
    ]);

    // Link (C-AUS8 / D-AUS-12).
    expect(feeLinkEligible({ chargeViaMp: true, mpEnabled: true, accountActive: true, owedCents: 100 })).toBe(true);
    expect(feeLinkEligible({ chargeViaMp: true, mpEnabled: true, accountActive: true, owedCents: 99 })).toBe(false);
    expect(feeLinkEligible({ chargeViaMp: false, mpEnabled: true, accountActive: true, owedCents: 5_000 })).toBe(false);

    // Perdonar y reactivar (C-AUS7). Perdonar escribe SOLO el perdón (W0-REV-1).
    expect(feeWaiveDecision({ status: "PENDING", paidVia: null })).toBe("ok");
    expect(feeWaiveDecision({ status: "PAID", paidVia: "DEPOSIT" })).toBe("ok");
    expect(feeWaiveDecision({ status: "PAID", paidVia: "MANUAL" })).toBe("uncollect-first");
    expect(feeWaiveDecision({ status: "PAID", paidVia: "ONLINE" })).toBe("refund-in-cobros");
    expect(feeWaiveDecision({ status: "WAIVED", paidVia: null })).toBe("already-waived");
    expect(feeReactivateDecision(null)).toBe("none");
    expect(feeReactivateDecision({ status: "PENDING", paidVia: null })).toBe("waive");
    expect(feeReactivateDecision({ status: "PAID", paidVia: "DEPOSIT" })).toBe("waive");
    expect(feeReactivateDecision({ status: "PAID", paidVia: "MANUAL" })).toBe("blocked-manual");
    expect(feeReactivateDecision({ status: "PAID", paidVia: "ONLINE" })).toBe("blocked-online");
    const now = new Date("2026-11-14T12:00:00Z");
    expect(Object.keys(waivePatch({ reason: "manual", byUserId: "u", now })).sort()).toEqual(
      ["status", "waiveReason", "waivedAt", "waivedByUserId"].sort(),
    );
    expect(refundWaivePatch(now)).toEqual({ status: "WAIVED", waivedAt: now, waivedByUserId: null, waiveReason: "refunded" });
    expect(collectManualPatch({ method: "CASH", collectedById: "u", now })).toEqual({
      status: "PAID",
      paidVia: "MANUAL",
      paidAt: now,
      paymentMethod: "CASH",
      collectedById: "u",
    });
    expect(uncollectPatch()).toEqual({ status: "PENDING", paidAt: null, paidVia: null, paymentMethod: null, collectedById: null, paidChargeId: null });
    expect(canDecideFee({ feePractitionerId: PRO, actorPractitionerId: PRO, canManageAccount: false })).toBe(true);
    expect(canDecideFee({ feePractitionerId: PRO, actorPractitionerId: OTHER, canManageAccount: false })).toBe(false);
    expect(canDecideFee({ feePractitionerId: PRO, actorPractitionerId: null, canManageAccount: true })).toBe(true);

    // zod.
    expect(FeeDecisionSchema.safeParse({ decision: "charge", quoteCents: 800_000 }).success).toBe(true);
    expect(FeeDecisionSchema.safeParse({ decision: "maybe", quoteCents: 800_000 }).success).toBe(false);
    expect(FeeDecisionSchema.safeParse({ decision: "skip", quoteCents: 1.5 }).success).toBe(false);
    expect(FeeCollectInputSchema.safeParse({ feeId: "f1", method: "CASH", expectedUpdatedAt: "2026-11-14T12:00:00.000Z" }).success).toBe(true);
    expect(FeeCollectInputSchema.safeParse({ feeId: "f1", method: "CHEQUE", expectedUpdatedAt: "2026-11-14T12:00:00.000Z" }).success).toBe(false);
    expect(PatientFeeDuesInputSchema.safeParse(Array.from({ length: 201 }, (_, i) => `p${i}`)).success).toBe(false);

    // Claves (C-AUS8): dentro del CHECK de 8..120.
    expect(feeLinkIdempotencyKey("fee_1")).toBe("fee:fee_1:auto");
    expect(feeLinkIdempotencyKey("fee_1", "6f1c1f5e-3c4b-4b8e-9d2a-1a2b3c4d5e6f")).toBe("fee:fee_1:6f1c1f5e-3c4b-4b8e-9d2a-1a2b3c4d5e6f");
    expect(portalFeeLinkIdempotencyKey("fee_1", "6f1c1f5e-3c4b-4b8e-9d2a-1a2b3c4d5e6f")).toBe("portal:fee:fee_1:6f1c1f5e-3c4b-4b8e-9d2a-1a2b3c4d5e6f");
    const k = bookingFeeIdempotencyKey("STAFF", "c".repeat(30), "6f1c1f5e-3c4b-4b8e-9d2a-1a2b3c4d5e6f");
    expect(k.length).toBeGreaterThanOrEqual(8);
    expect(k.length).toBeLessThanOrEqual(120);

    // Errores de la base → copy (texto del P0001 primero; nunca crudo; sin PHI).
    const db = (code: string, message: string) => bookingFeeDbError({ code, message });
    expect(db("P0001", "BookingFee abc: el turno bk no está cerrado con ese motivo, es de un plan o no es de ese profesional; INSERT rechazado")?.code).toBe("stale");
    expect(db("P0001", "BookingFee abc: transición PAID → WAIVED no permitida")?.code).toBe("uncollectFirst");
    expect(db("P0001", "BookingFee abc: transición WAIVED → PENDING no permitida")?.code).toBe("alreadyWaived");
    expect(db("P0001", "BookingFee abc: transición PENDING → PAID no permitida")?.code).toBe("notPending");
    expect(db("P0001", "BookingFee abc: perdonar un cargo pendiente no registra un cobro; UPDATE rechazado")?.code).toBe("generic");
    expect(db("23514", "AbsenceFeeRule r1: solo se cierra una versión vigente; UPDATE rechazado")?.code).toBe("ruleChanged");
    expect(db("23505", 'duplicate key value violates unique constraint "BookingFee_bookingId_live_key"')?.code).toBe("alreadyLive");
    expect(db("23505", 'duplicate key value violates unique constraint "BookingFee_tenantId_idempotencyKey_key"')?.code).toBe("replay");
    expect(db("23505", 'duplicate key value violates unique constraint "AbsenceFeeRule_clinic_open_key"')?.code).toBe("ruleChanged");
    expect(db("23505", 'duplicate key value violates unique constraint "OnlineCharge_feeId_live_link_key"')?.code).toBe("linkLive");
    expect(db("P0001", "OnlineCharge oc: lo pagado está retenido por un cargo por ausencia (fee-applied); UPDATE rechazado")?.code).toBe("feeApplied");
    expect(db("P0001", "OnlineCharge oc: el cargo f no está pendiente, no es de este paciente y profesional, o el monto supera lo que se debe; INSERT rechazado")?.code).toBe("notPending");
    expect(db("23503", 'update or delete on table "Booking" violates foreign key constraint "BookingFee_bookingId_fkey"')?.code).toBe("hasFeeDelete");
    expect(db("23503", 'violates foreign key constraint "BookingFee_booking_tenant_patient_fkey"')?.code).toBe("hasFeePatient");
    expect(db("23514", 'new row violates check constraint "BookingFee_state_check"')?.code).toBe("generic");
    expect(db("23503", 'violates foreign key constraint "Booking_patientId_fkey"')).toBeNull();
    expect(db("P0001", "algo que no es de M33")).toBeNull();
    // Prisma P2002 (create del ORM) informa los campos, no el índice.
    expect(bookingFeeDbError({ code: "P2002", message: "Unique constraint failed", target: ["tenantId", "idempotencyKey"] })?.code).toBe("replay");
    expect(bookingFeeDbError({ code: "P2002", message: "Unique constraint failed", target: ["bookingId"] })?.code).toBe("alreadyLive");
    for (const v of Object.values(BOOKING_FEE_COPY)) if (typeof v === "string") expect(v).not.toMatch(/BookingFee|P0001|→/);
  });
});
