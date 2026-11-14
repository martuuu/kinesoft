/**
 * BC3 · AUS-POL (W1) · `effectiveBookingPolicy` puro (C-AUS1, decisión 33, D-AUS-6/13/14/22) y el aviso (C-AUS10).
 * El SQL (1 sentencia para N profesionales, versión por instante en la base, aislamiento) lo prueba
 * `tests/integration/aus-pol.test.ts`; acá la regla de herencia y el copy, sin DB.
 *
 *   [AUS-POL1] plazos: herencia campo por campo (cancelar y reprogramar por separado; 0 es un plazo, no «hereda»).
 *   [AUS-POL2] seña: en bloque (modo, tipo y monto del profesional; cuenta y nota del consultorio).
 *   [AUS-POL3] un profesional sin override = el consultorio (igual campo por campo, `inherits` todo en true).
 *   [AUS-POL4] consultorio OFF (o sin fila) + profesional REQUIRED → cobra en `decideOnlineCharge`; y al revés no cobra.
 *   [AUS-POL5] multa de hoy: la versión propia manda (aun apagada: no cae al consultorio); sin propia, la del consultorio.
 *   [AUS-POL6] las dos versiones de `absenceRuleAtInTx` alcanzan para `resolveAbsenceRule` (AUS-K): mismo veredicto que con
 *              todas las versiones; filas crudas a `Date`; sin repetidos.
 *   [AUS-POL9] `bookingPolicyNotice`: plazos, seña, multa fija / % / en pesos; sin plazo no hay tardía; sin PHI.
 */
import { describe, expect, it } from "vitest";
import {
  activeDepositPolicy,
  anyDepositCharges,
  bookingPolicyNotice,
  bookingPolicySetFromRows,
  clinicBookingPolicy,
  effectiveBookingPolicy,
  absenceRuleAtFromRows,
  absenceRuleVersions,
  percentLabel,
  type RawClinicPolicyRow,
  type RawPractitionerPolicyRow,
  type RawRuleColumns,
} from "@/lib/booking-policy-logic";
import { decideOnlineCharge, quoteOnlineCharge } from "@/lib/online-charge-logic";
import { DEFAULT_PAYMENT_POLICY } from "@/lib/booking-payment-policy-types";
import type { EffectiveAbsenceFee, EffectiveBookingPolicy } from "@/lib/booking-policy-types";
import { absenceRuleVersionAt, resolveAbsenceRule, type AbsenceFeeRuleVersion } from "@/lib/absence-fee-logic";

const NO_RULE: RawRuleColumns = {
  ruleId: null,
  rulePractitionerId: null,
  ruleActive: null,
  ruleAmountKind: null,
  ruleFixedCents: null,
  rulePercentBps: null,
  ruleOnNoShow: null,
  ruleOnLateCancel: null,
  ruleChargeViaMp: null,
  ruleEffectiveFrom: null,
  ruleEffectiveTo: null,
};

const FROM = new Date("2026-11-01T12:00:00.000Z");

function rule(o: Partial<RawRuleColumns> & { ruleId: string }): RawRuleColumns {
  return {
    ...NO_RULE,
    ruleActive: true,
    ruleAmountKind: "FIXED",
    ruleFixedCents: 5_000_00,
    ruleOnNoShow: true,
    ruleOnLateCancel: true,
    ruleChargeViaMp: true,
    ruleEffectiveFrom: FROM,
    ...o,
  };
}

function clinicRow(o: Partial<RawClinicPolicyRow> = {}): RawClinicPolicyRow {
  return {
    ...NO_RULE,
    cancelMinMinutes: 24 * 60,
    rescheduleMinMinutes: 12 * 60,
    depositMode: "REQUIRED",
    depositKind: "PERCENT",
    depositFixedCents: null,
    depositPercentBps: 3_000,
    useClinicAccount: true,
    cancellationNote: "Nota del consultorio",
    ...o,
  };
}

function ownRow(o: Partial<RawPractitionerPolicyRow> = {}): RawPractitionerPolicyRow {
  return {
    ...NO_RULE,
    practitionerId: "p1",
    cancelMinMinutes: null,
    rescheduleMinMinutes: null,
    depositMode: null,
    depositKind: null,
    depositFixedCents: null,
    depositPercentBps: null,
    ...o,
  };
}

const eff = (c: RawClinicPolicyRow, own: RawPractitionerPolicyRow | null) =>
  effectiveBookingPolicy(clinicBookingPolicy(c), "p1", own);

describe("[AUS-POL] effectiveBookingPolicy (puro)", () => {
  it("[AUS-POL1] plazos: campo por campo; 0 es un plazo propio (no hereda)", () => {
    const e = eff(clinicRow(), ownRow({ cancelMinMinutes: 48 * 60 }));
    expect([e.cancelMinMinutes, e.rescheduleMinMinutes]).toEqual([48 * 60, 12 * 60]);
    expect([e.inherits.cancel, e.inherits.reschedule]).toEqual([false, true]);

    const r = eff(clinicRow(), ownRow({ rescheduleMinMinutes: 0 }));
    expect([r.cancelMinMinutes, r.rescheduleMinMinutes]).toEqual([24 * 60, 0]);
    expect(r.inherits.reschedule).toBe(false);

    // Consultorio sin plazo + profesional con plazo: el portal se prende para él (D-AUS-13, COALESCE).
    const on = eff(clinicRow({ cancelMinMinutes: null, rescheduleMinMinutes: null }), ownRow({ cancelMinMinutes: 120 }));
    expect([on.cancelMinMinutes, on.rescheduleMinMinutes]).toEqual([120, null]);
    // Los dos en NULL: sin plazo (sin autogestión ni tardías).
    const off = eff(clinicRow({ cancelMinMinutes: null, rescheduleMinMinutes: null }), ownRow());
    expect([off.cancelMinMinutes, off.rescheduleMinMinutes]).toEqual([null, null]);
  });

  it("[AUS-POL2] seña en bloque: modo, tipo y monto del profesional; cuenta y nota del consultorio", () => {
    const e = eff(
      clinicRow(),
      ownRow({ depositMode: "OPTIONAL", depositKind: "FIXED", depositFixedCents: 2_000_00, depositPercentBps: null })
    );
    expect(e.deposit).toEqual({
      mode: "OPTIONAL",
      chargeKind: "FIXED",
      fixedCents: 2_000_00,
      percentBps: null, // NO el 30 % del consultorio: en bloque, nunca mezclado
      useClinicAccount: true,
      cancellationNote: "Nota del consultorio",
    });
    expect(e.inherits.deposit).toBe(false);

    // depositMode NULL = los 4 del consultorio, aunque el profesional tenga plazos propios.
    const h = eff(clinicRow(), ownRow({ cancelMinMinutes: 60 }));
    expect(h.deposit).toEqual(clinicBookingPolicy(clinicRow()).deposit);
    expect(h.inherits.deposit).toBe(true);

    // Una forma fuera de los CHECK (base tocada a mano) tira, no se cobra con una forma inventada.
    expect(() => eff(clinicRow(), ownRow({ depositMode: "REQUIRED", depositKind: "OTRO" }))).toThrow(/CHECK/);
    expect(() => clinicBookingPolicy(clinicRow({ depositMode: "SIEMPRE" }))).toThrow(/CHECK/);
  });

  it("[AUS-POL3] sin override = el consultorio, campo por campo", () => {
    const clinic = clinicBookingPolicy(clinicRow({ ...rule({ ruleId: "rc" }) }));
    for (const own of [null, ownRow()]) {
      const e = effectiveBookingPolicy(clinic, "p1", own);
      expect(e).toEqual({
        practitionerId: "p1",
        cancelMinMinutes: clinic.cancelMinMinutes,
        rescheduleMinMinutes: clinic.rescheduleMinMinutes,
        deposit: clinic.deposit,
        absenceFee: clinic.absenceFee,
        inherits: { cancel: true, reschedule: true, deposit: true, absenceFee: true },
      });
    }
    // Sin fila de BookingPaymentPolicy = DEFAULT_PAYMENT_POLICY (OFF), como el turnero de antes.
    const none = clinicBookingPolicy(
      clinicRow({ depositMode: null, depositKind: null, depositPercentBps: null, useClinicAccount: null, cancellationNote: null })
    );
    expect(none.deposit).toEqual(DEFAULT_PAYMENT_POLICY);
  });

  it("[AUS-POL4] consultorio OFF (o sin fila) + profesional REQUIRED → cobra; consultorio REQUIRED + profesional OFF → no", () => {
    const req = { depositMode: "REQUIRED", depositKind: "FIXED", depositFixedCents: 1_500_00, depositPercentBps: null };
    const account = { kind: "PRACTITIONER" as const };
    for (const c of [
      clinicRow({ depositMode: "OFF", depositKind: "COPAGO", depositPercentBps: null }),
      clinicRow({ depositMode: null, depositKind: null, depositPercentBps: null, useClinicAccount: null, cancellationNote: null }),
    ]) {
      const e = eff(c, ownRow(req));
      expect(activeDepositPolicy(e)).not.toBeNull();
      expect(
        decideOnlineCharge({ connectMode: "fake", policy: activeDepositPolicy(e), account, payNow: undefined, copagoCents: 8_000_00 })
      ).toEqual({ kind: "charge", required: true, chargeKind: "DEPOSIT", amountCents: 1_500_00 });
      expect(quoteOnlineCharge({ policy: e.deposit, servicePriceCents: 8_000_00 })).toEqual({ amountCents: 1_500_00, chargeKind: "DEPOSIT" });
    }

    const offOwn = eff(clinicRow(), ownRow({ depositMode: "OFF", depositKind: "COPAGO" }));
    expect(activeDepositPolicy(offOwn)).toBeNull();
    expect(
      decideOnlineCharge({ connectMode: "fake", policy: activeDepositPolicy(offOwn), account, payNow: true, copagoCents: 8_000_00 })
    ).toEqual({ kind: "none", reason: "off" });

    // «Hay cobro» del portal = algún profesional con seña efectiva ≠ OFF (sin profesionales: el consultorio).
    const clinicOff = clinicRow({ depositMode: "OFF", depositKind: "COPAGO", depositPercentBps: null });
    expect(anyDepositCharges(bookingPolicySetFromRows(clinicOff, [ownRow(), ownRow({ practitionerId: "p2", ...req })]))).toBe(true);
    expect(anyDepositCharges(bookingPolicySetFromRows(clinicOff, [ownRow()]))).toBe(false);
    expect(anyDepositCharges(bookingPolicySetFromRows(clinicOff, []))).toBe(false);
    expect(anyDepositCharges(bookingPolicySetFromRows(clinicRow(), []))).toBe(true);
  });

  it("[AUS-POL5] multa de hoy: la propia manda (aun apagada); sin propia, la del consultorio; sin ninguna, sin multa", () => {
    const withClinicRule = clinicRow({ ...rule({ ruleId: "rc", ruleFixedCents: 3_000_00 }) });
    const inherited = eff(withClinicRule, ownRow());
    expect(inherited.absenceFee).toMatchObject({ id: "rc", scope: "clinic", fixedCents: 3_000_00, effectiveFrom: FROM.toISOString() });
    expect(inherited.inherits.absenceFee).toBe(true);

    const own = eff(withClinicRule, ownRow({ ...rule({ ruleId: "rp", rulePractitionerId: "p1", ruleAmountKind: "PERCENT", ruleFixedCents: null, rulePercentBps: 2_500 }) }));
    expect(own.absenceFee).toMatchObject({ id: "rp", scope: "practitioner", amountKind: "PERCENT", percentBps: 2_500 });
    expect(own.inherits.absenceFee).toBe(false);

    // «Apagar = versión active=false»: no cae a la del consultorio.
    const offOwn = eff(withClinicRule, ownRow({ ...rule({ ruleId: "rp-off", rulePractitionerId: "p1", ruleActive: false }) }));
    expect(offOwn.absenceFee).toBeNull();
    expect(offOwn.inherits.absenceFee).toBe(false);

    // Consultorio apagado y sin propia: sin multa (D-AUS-22: nace apagada).
    expect(eff(clinicRow({ ...rule({ ruleId: "rc-off", ruleActive: false }) }), ownRow()).absenceFee).toBeNull();
    expect(eff(clinicRow(), null).absenceFee).toBeNull();
  });

  it("[AUS-POL6] las dos versiones de absenceRuleAtInTx alcanzan para resolveAbsenceRule (AUS-K)", () => {
    // Línea de tiempo: consultorio c1 [T0,T2) activa, c2 [T2,∞) apagada; profesional p1 [T1,T3) activa (hueco desde T3).
    const d = (days: number) => new Date(FROM.getTime() + days * 86_400_000);
    const v = (o: Partial<AbsenceFeeRuleVersion> & { id: string }): AbsenceFeeRuleVersion => ({
      practitionerId: null,
      active: true,
      amountKind: "FIXED",
      fixedCents: 1_000_00,
      percentBps: null,
      onNoShow: true,
      onLateCancel: true,
      chargeViaMp: false,
      effectiveFrom: d(0),
      effectiveTo: null,
      ...o,
    });
    const all = [
      v({ id: "c1", effectiveFrom: d(0), effectiveTo: d(20) }),
      v({ id: "c2", active: false, effectiveFrom: d(20) }),
      v({ id: "p1", practitionerId: "p1", effectiveFrom: d(10), effectiveTo: d(30) }),
      v({ id: "q1", practitionerId: "q1", effectiveFrom: d(0) }),
    ];
    // Lo que trae el SQL = `absenceRuleVersionAt` en cada instante (misma resolución, comparado en integración).
    const twoOf = (at: Date, now: Date) =>
      absenceRuleVersions({ atVersion: absenceRuleVersionAt(all, "p1", at), nowVersion: absenceRuleVersionAt(all, "p1", now) });
    for (const [at, now] of [
      [d(5), d(15)],
      [d(15), d(25)],
      [d(15), d(35)],
      [d(25), d(25)],
      [d(-1), d(15)],
      [d(35), d(36)],
    ] as const) {
      for (const kind of ["NO_SHOW", "LATE_CANCEL"] as const) {
        const args = { practitionerId: "p1", bookingCreatedAt: at, now, kind };
        expect(resolveAbsenceRule({ ...args, versions: twoOf(at, now) })).toEqual(resolveAbsenceRule({ ...args, versions: all }));
      }
    }
    // Sin repetidos cuando la de createdAt es la de hoy.
    expect(twoOf(d(12), d(14)).map((x) => x.id)).toEqual(["p1"]);

    // Filas crudas: `Date` tal cual (el server); null = sin versión en ese instante.
    const r = absenceRuleAtFromRows(rule({ ruleId: "rx", ruleEffectiveTo: d(3) }), null);
    expect(r.atVersion).toMatchObject({ id: "rx", effectiveFrom: FROM, effectiveTo: d(3), amountKind: "FIXED" });
    expect(r.nowVersion).toBeNull();
    expect(() => absenceRuleAtFromRows(rule({ ruleId: "bad", ruleAmountKind: "OTRO" }), null)).toThrow(/CHECK/);
  });
});

describe("[AUS-POL9] bookingPolicyNotice (C-AUS10)", () => {
  const base: Pick<EffectiveBookingPolicy, "cancelMinMinutes" | "rescheduleMinMinutes" | "deposit" | "absenceFee"> = {
    cancelMinMinutes: 24 * 60,
    rescheduleMinMinutes: 24 * 60,
    deposit: DEFAULT_PAYMENT_POLICY,
    absenceFee: null,
  };
  const fee = (o: Partial<EffectiveAbsenceFee> = {}): EffectiveAbsenceFee => ({
    id: "r",
    practitionerId: null,
    active: true,
    amountKind: "FIXED" as const,
    fixedCents: 5_000_00,
    percentBps: null,
    onNoShow: true,
    onLateCancel: true,
    chargeViaMp: true,
    effectiveFrom: FROM.toISOString(),
    effectiveTo: null,
    scope: "clinic" as const,
    ...o,
  });

  it("[AUS-POL9] plazos: iguales, distintos, uno solo, ninguno, plazo 0", () => {
    expect(bookingPolicyNotice(base).lines).toEqual(["Podés cancelar o cambiar el día y horario desde la app hasta 24 h antes."]);
    expect(bookingPolicyNotice({ ...base, rescheduleMinMinutes: 12 * 60 }).lines[0]).toBe(
      "Podés cancelar desde la app hasta 24 h antes y cambiar el día y horario hasta 12 h antes."
    );
    expect(bookingPolicyNotice({ ...base, rescheduleMinMinutes: null }).lines[0]).toBe("Podés cancelar desde la app hasta 24 h antes.");
    expect(bookingPolicyNotice({ ...base, cancelMinMinutes: null, rescheduleMinMinutes: 90 }).lines[0]).toBe(
      "Podés cambiar el día y horario desde la app hasta 1 h 30 min antes."
    );
    expect(bookingPolicyNotice({ ...base, cancelMinMinutes: null, rescheduleMinMinutes: null }).lines).toEqual([
      "Para cancelar o cambiar el turno, escribile al consultorio.",
    ]);
    expect(bookingPolicyNotice({ ...base, cancelMinMinutes: 0, rescheduleMinMinutes: 0 }).lines[0]).toBe(
      "Podés cancelar o cambiar el día y horario desde la app hasta el horario del turno."
    );
  });

  it("[AUS-POL9] seña: obligatoria, opcional, pago completo; sin plazo solo el ausente", () => {
    const dep = { ...DEFAULT_PAYMENT_POLICY, mode: "REQUIRED" as const, chargeKind: "FIXED" as const, fixedCents: 2_000_00 };
    expect(bookingPolicyNotice({ ...base, deposit: dep }).lines[1]).toBe(
      "Si no venís o cancelás con menos de 24 h de anticipación, perdés la seña."
    );
    expect(bookingPolicyNotice({ ...base, deposit: { ...dep, mode: "OPTIONAL" } }).lines[1]).toBe(
      "Si pagaste la seña y no venís o cancelás con menos de 24 h de anticipación, la perdés."
    );
    expect(bookingPolicyNotice({ ...base, deposit: { ...dep, chargeKind: "COPAGO", fixedCents: null } }).lines[1]).toBe(
      "Si no venís o cancelás con menos de 24 h de anticipación, perdés lo que pagaste."
    );
    expect(bookingPolicyNotice({ ...base, cancelMinMinutes: null, deposit: dep }).lines[1]).toBe("Si no venís, perdés la seña.");
  });

  it("[AUS-POL9] multa: fija, %, en pesos con la cotización, disparadores, con seña; apagada no se muestra", () => {
    expect(bookingPolicyNotice({ ...base, absenceFee: fee() }).lines[1]).toMatch(/^Si no venís o cancelás con menos de 24 h de anticipación, se cobra un cargo de \$\s?5\.000\.$/);
    const pct = fee({ amountKind: "PERCENT", fixedCents: null, percentBps: 1_250, onLateCancel: false });
    expect(bookingPolicyNotice({ ...base, absenceFee: pct }).lines[1]).toBe("Si no venís, se cobra un cargo del 12,5 % del precio de la sesión.");
    expect(bookingPolicyNotice({ ...base, absenceFee: pct }, { feeQuoteCents: 1_000_00 }).lines[1]).toMatch(/^Si no venís, se cobra un cargo de \$\s?1\.000\.$/);
    // Cotización < $1: no se muestra en pesos (D-AUS-12).
    expect(bookingPolicyNotice({ ...base, absenceFee: pct }, { feeQuoteCents: 50 }).lines[1]).toContain("12,5 %");
    // Solo tardía y sin plazo: no hay tardía → no hay línea de multa (D-AUS-6).
    expect(bookingPolicyNotice({ ...base, cancelMinMinutes: null, absenceFee: fee({ onNoShow: false }) }).lines).toHaveLength(1);
    // Con seña: la línea de descuento (decisión 31).
    const dep = { ...DEFAULT_PAYMENT_POLICY, mode: "REQUIRED" as const, chargeKind: "FIXED" as const, fixedCents: 2_000_00 };
    // ZB-2: la seña es parte del cargo (no se suman); con FULL, «lo que pagaste».
    expect(bookingPolicyNotice({ ...base, deposit: dep, absenceFee: fee() }).lines.at(-1)).toBe("Ese cargo incluye la seña: no se suman.");
    const full = { ...dep, chargeKind: "COPAGO" as const };
    expect(bookingPolicyNotice({ ...base, deposit: full, absenceFee: fee() }).lines.at(-1)).toBe(
      "Ese cargo incluye lo que pagaste: no se suman."
    );
  });

  it("[AUS-POL9] sin PHI ni «→»; percentLabel sin locale del host", () => {
    const dep = { ...DEFAULT_PAYMENT_POLICY, mode: "REQUIRED" as const, chargeKind: "PERCENT" as const, percentBps: 3_000 };
    const text = bookingPolicyNotice({ ...base, deposit: dep, absenceFee: fee() }).lines.join(" ");
    expect(text).not.toMatch(/→|profesional|servicio|diagn/i);
    expect([percentLabel(1_000), percentLabel(1_250), percentLabel(1), percentLabel(10_000), percentLabel(1_205)]).toEqual([
      "10 %",
      "12,5 %",
      "0,01 %",
      "100 %",
      "12,05 %",
    ]);
  });
});
