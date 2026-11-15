/**
 * BC3 W1 · AUS-4BK · [AUS-4B*] lo puro de la 4B de F2 (`lib/booking-insurer-paid-logic.ts` y la marca de
 * `lib/booking-insurer-defer-logic.ts`). Contrato C-4B y defaults D-4B-1..9 de `wip-20/bc-design-aus.md`.
 *
 *   [AUS-4B1] La marca «A cargo de la OS»: pasar a la OS la escribe con el copago que regía; volver al paciente antes
 *             del pago de la OS la limpia y después la conserva (D-4B-9 = [AUS-4B8]).
 *   [AUS-4B2] Confirmar con monto: esperado = arancel + copago que tomó la OS (P4); el zod del monto.
 *   [AUS-4B3] Diferencia tildada por default (D-4B-3) → el write lleva `copagoCents = D`; solo con la marca y con el
 *             reverso de 3A posible.
 *   [AUS-4B4] Destildada → el write no toca el copago.
 *   [AUS-4B6] Lo que cuenta como cobrado de la OS: `COALESCE(insurerPaidCents, arancel)` (versión TS).
 */
import { describe, expect, it } from "vitest";
import { formatARS } from "@/lib/format";
import { COPAGO_PAYER_POLICY, copagoInsurerMarkWrite, type CopagoPayerFacts } from "@/lib/booking-insurer-defer-logic";
import { COPAGO_PAYER_MAX_CENTS } from "@/lib/booking-insurer-defer-types";
import {
  INSURER_PAID_AUDIT,
  INSURER_PAID_COPY,
  INSURER_PAID_MAX_CENTS,
  INSURER_PAID_POLICY,
  InsurerPaidInputSchema,
  insurerCollectedCents,
  insurerDifferenceBlock,
  insurerDifferenceCents,
  insurerDifferenceOffer,
  insurerExpectedCents,
  insurerPaidWrite,
  insurerPendingDifferenceTrim,
  withInsurerPaid,
  type InsurerPaidFacts,
} from "@/lib/booking-insurer-paid-logic";

const FEE = 12_000_00;
const COPAGO = 6_000_00;
const AT = new Date("2026-11-14T13:00:00.000Z");

/** Un turno «a cargo de la OS» como lo deja 3A: copago 0 explícito, impago, suelto, sin plata online. */
const PAYER: CopagoPayerFacts = {
  status: "COMPLETED",
  paymentStatus: "UNPAID",
  effectiveCopagoCents: 0,
  onlineDepositCents: 0,
  plan: false,
  insurerPaid: false,
  coverage: { kind: "insurer", feeCents: FEE },
  money: { legacyPayment: false, onlineCharge: false, planAllocatedCents: 0 },
};
const MARKED: InsurerPaidFacts = { feeCents: FEE, copagoInsurerCents: COPAGO, payer: PAYER };
const facts = (o: Partial<InsurerPaidFacts> = {}, p: Partial<CopagoPayerFacts> = {}): InsurerPaidFacts => ({
  ...MARKED,
  ...o,
  payer: { ...PAYER, ...p },
});

describe("[AUS-4B1] marca «A cargo de la OS» (3A + M33)", () => {
  it("[AUS-4B1] pasar a la OS escribe cuándo, quién y el copago que regía", () => {
    expect(copagoInsurerMarkWrite("insurer", { at: AT, byUserId: "u-1", fromCents: COPAGO, insurerPaid: false })).toEqual({
      copagoInsurerAt: AT,
      copagoInsurerById: "u-1",
      copagoInsurerCents: COPAGO,
    });
    // Un actor sin userId (no debería pasar): quién null, el CHECK lo admite (solo exige `at` con `by`).
    expect(copagoInsurerMarkWrite("insurer", { at: AT, byUserId: null, fromCents: 0, insurerPaid: false })).toMatchObject({
      copagoInsurerById: null,
      copagoInsurerCents: 0,
    });
  });

  it("[AUS-4B8] volver al paciente ANTES del pago de la OS limpia la marca; DESPUÉS la conserva (D-4B-9)", () => {
    expect(copagoInsurerMarkWrite("patient", { at: AT, byUserId: "u-1", fromCents: 0, insurerPaid: false })).toEqual({
      copagoInsurerAt: null,
      copagoInsurerById: null,
      copagoInsurerCents: null,
    });
    expect(copagoInsurerMarkWrite("patient", { at: AT, byUserId: "u-1", fromCents: 0, insurerPaid: true })).toEqual({});
    expect(COPAGO_PAYER_POLICY.keepInsurerMarkAfterInsurerPaid).toBe(true);
    // Con la política en false la limpia siempre.
    expect(
      copagoInsurerMarkWrite("patient", { at: AT, byUserId: "u-1", fromCents: 0, insurerPaid: true }, { keepInsurerMarkAfterInsurerPaid: false })
    ).toEqual({ copagoInsurerAt: null, copagoInsurerById: null, copagoInsurerCents: null });
  });
});

describe("[AUS-4B2] confirmar con monto: esperado y entrada", () => {
  it("[AUS-4B2] P4: arancel vigente + copago que tomó la OS; sin marca, solo el arancel", () => {
    expect(INSURER_PAID_POLICY.expectedIncludesCopago).toBe(true);
    expect(insurerExpectedCents(MARKED)).toBe(FEE + COPAGO);
    expect(insurerExpectedCents({ feeCents: FEE, copagoInsurerCents: null })).toBe(FEE);
    expect(insurerExpectedCents({ feeCents: FEE, copagoInsurerCents: 0 })).toBe(FEE);
    // Texto libre / Particular / sin cobertura: arancel 0 (como Caja).
    expect(insurerExpectedCents({ feeCents: 0, copagoInsurerCents: COPAGO })).toBe(COPAGO);
    expect(insurerExpectedCents(MARKED, { expectedIncludesCopago: false })).toBe(FEE);
  });

  it("[AUS-4B2] la diferencia es max(0, esperado − pagado): pagar de más no deja saldo a favor", () => {
    expect(insurerDifferenceCents(FEE + COPAGO, FEE)).toBe(COPAGO);
    expect(insurerDifferenceCents(FEE + COPAGO, 0)).toBe(FEE + COPAGO);
    expect(insurerDifferenceCents(FEE, FEE + 1)).toBe(0);
  });

  it("[AUS-4B2] zod: 0 vale (la OS rechazó), negativo / decimal / string / fuera del CHECK / claves de más no", () => {
    expect(InsurerPaidInputSchema.safeParse({ paidCents: 0, collectDifferenceCents: null }).success).toBe(true);
    expect(InsurerPaidInputSchema.safeParse({ paidCents: INSURER_PAID_MAX_CENTS, collectDifferenceCents: null }).success).toBe(true);
    expect(INSURER_PAID_MAX_CENTS).toBe(100_000_000);
    for (const bad of [
      { paidCents: -1, collectDifferenceCents: null },
      { paidCents: 1.5, collectDifferenceCents: null },
      { paidCents: "1000", collectDifferenceCents: null },
      { paidCents: INSURER_PAID_MAX_CENTS + 1, collectDifferenceCents: null },
      { paidCents: 100, collectDifferenceCents: 0 },
      { paidCents: 100, collectDifferenceCents: -5 },
      { paidCents: 100, collectDifferenceCents: COPAGO_PAYER_MAX_CENTS + 1 },
      { paidCents: 100 },
      { paidCents: 100, collectDifferenceCents: null, insurerPaidAt: "2026-01-01" },
      null,
    ]) {
      expect([bad, InsurerPaidInputSchema.safeParse(bad).success]).toEqual([bad, false]);
    }
  });

  it("[AUS-4B2] el write pone fecha y monto, y nada de la marca ni del cobro del paciente", () => {
    expect(insurerPaidWrite({ paidCents: FEE, collectDifferenceCents: null }, AT)).toEqual({ insurerPaidAt: AT, insurerPaidCents: FEE });
    expect(INSURER_PAID_AUDIT).toBe("booking.insurer_paid");
  });
});

describe("[AUS-4B3] / [AUS-4B4] la diferencia al paciente", () => {
  it("[AUS-4B3] pagó menos: se ofrece TILDADA y el write lleva `copagoCents = D` en el mismo UPDATE", () => {
    const o = insurerDifferenceOffer(MARKED, FEE);
    expect(o).toEqual({ expectedCents: FEE + COPAGO, differenceCents: COPAGO, offer: true, checked: true, block: null });
    expect(insurerPaidWrite({ paidCents: FEE, collectDifferenceCents: o.differenceCents }, AT)).toEqual({
      insurerPaidAt: AT,
      insurerPaidCents: FEE,
      copagoCents: COPAGO,
    });
    expect(INSURER_PAID_COPY.collectDifference(COPAGO)).toMatch(/^Cobrar la diferencia al paciente \(\$\s?6\.000\)$/);
  });

  it("[AUS-4B4] destildada: el write no toca el copago (sigue en $0, a cargo de la OS)", () => {
    expect(insurerPaidWrite({ paidCents: FEE, collectDifferenceCents: null }, AT)).not.toHaveProperty("copagoCents");
  });

  it("[AUS-4B3] pagó todo o de más, o menos de $1 de diferencia: no se ofrece", () => {
    expect(insurerDifferenceOffer(MARKED, FEE + COPAGO)).toMatchObject({ differenceCents: 0, offer: false, checked: false, block: "noDifference" });
    expect(insurerDifferenceOffer(MARKED, FEE + COPAGO - 99)).toMatchObject({ differenceCents: 99, offer: false, block: "noDifference" });
    expect(insurerDifferenceOffer(MARKED, FEE + COPAGO - 100)).toMatchObject({ differenceCents: 100, offer: true });
  });

  it.each([
    ["sin la marca (no se pasó a la OS)", facts({ copagoInsurerCents: null }), "notMarked"],
    ["turno de plan", facts({}, { plan: true }), "plan"],
    ["cancelado", facts({}, { status: "CANCELLED" }), "cancelled"],
    ["ausente", facts({}, { status: "NO_SHOW" }), "cancelled"],
    ["copago ya cobrado", facts({}, { paymentStatus: "PAID" }), "paid"],
    ["retenido por MP", facts({}, { paymentStatus: "AUTHORIZED" }), "paid"],
    ["link vivo / pago online", facts({}, { money: { legacyPayment: false, onlineCharge: true, planAllocatedCents: 0 } }), "online"],
    ["seña cobrada", facts({}, { onlineDepositCents: 1_000_00 }), "online"],
    ["Payment legado", facts({}, { money: { legacyPayment: true, onlineCharge: false, planAllocatedCents: 0 } }), "legacyPayment"],
    ["el copago ya no está en $0", facts({}, { effectiveCopagoCents: 2_000_00 }), "notDeferred"],
    ["override en null (falla cerrado)", facts({}, { effectiveCopagoCents: -1 }), "notDeferred"],
  ] as const)("[AUS-4B3] no se ofrece: %s → %s", (_n, fx, code) => {
    expect(insurerDifferenceBlock(fx, COPAGO)).toBe(code);
    expect(insurerDifferenceOffer(fx, FEE)).toMatchObject({ offer: false, checked: false, block: code });
  });

  it("[AUS-4B3] la diferencia de más del tope de un copago no se escribe (se cobra por fuera)", () => {
    const big = facts({ feeCents: COPAGO_PAYER_MAX_CENTS + 1_00, copagoInsurerCents: 0 });
    expect(insurerDifferenceBlock(big, COPAGO_PAYER_MAX_CENTS + 1)).toBe("tooLarge");
  });

  it("[AUS-4B3] la propuesta (sin monto todavía) no bloquea por monto; con la OS ya confirmada en la fila, igual se decide", () => {
    expect(insurerDifferenceBlock(MARKED, null)).toBeNull();
    expect(insurerDifferenceBlock(facts({}, { insurerPaid: true }), COPAGO)).toBeNull();
  });
});

// CZ-T (INT-W1-H4): mutaciones de control sobre `lib/booking-insurer-paid-logic.ts` que sobrevivían a [AUS-4B*].
// Evidencia en `wip-20/cz-hallazgos.md` «## CZ-T».
describe("[CZ-T] endurecimiento de la 4B pura", () => {
  it("[CZ-T6] la diferencia sigue la política del reverso de 3A con la OS ya confirmada (P3): en `false`, no se ofrece", () => {
    // `insurerDifferenceBlock` evalúa el reverso «como si la OS ya estuviera pagada» (se confirma en la MISMA tx). Sin ese
    // `insurerPaid: true`, apagar `undeferAfterInsurerPaid` dejaba cobrarle la diferencia al paciente igual: la política
    // de 3A y la de 4B se separaban. El objeto no está congelado (`as const` es solo de tipos): se restaura en el finally.
    const policy = COPAGO_PAYER_POLICY as { undeferAfterInsurerPaid: boolean };
    const prev = policy.undeferAfterInsurerPaid;
    try {
      policy.undeferAfterInsurerPaid = false;
      expect(insurerDifferenceBlock(MARKED, COPAGO)).toBe("insurerPaid");
      expect(insurerDifferenceOffer(MARKED, FEE)).toMatchObject({ offer: false, checked: false, block: "insurerPaid" });
    } finally {
      policy.undeferAfterInsurerPaid = prev;
    }
    expect(insurerDifferenceBlock(MARKED, COPAGO)).toBeNull();
  });

  it("[CZ-T7] esperado: arancel o copago negativo, decimal o NaN cuentan 0 (nunca restan de lo que debe la OS)", () => {
    // La base lo impide (CHECKs de M33 e Insurer), pero el modal arma los hechos desde el cable: un dato corrupto no puede
    // achicar el sugerido ni volverlo decimal.
    expect(insurerExpectedCents({ feeCents: -1_000_00, copagoInsurerCents: COPAGO })).toBe(COPAGO);
    expect(insurerExpectedCents({ feeCents: 1_000.5, copagoInsurerCents: null })).toBe(0);
    expect(insurerExpectedCents({ feeCents: Number.NaN, copagoInsurerCents: null })).toBe(0);
    expect(insurerExpectedCents({ feeCents: FEE, copagoInsurerCents: -1_000_00 })).toBe(FEE);
  });
});

describe("[AUS-4B6] lo que cuenta como cobrado de la OS (versión TS del fragmento)", () => {
  it("[AUS-4B6] COALESCE(insurerPaidCents, arancel resuelto): lo pagado manda, aunque sea 0; null = el arancel (D-4B-8)", () => {
    expect(insurerCollectedCents(9_000_00, FEE)).toBe(9_000_00);
    expect(insurerCollectedCents(0, FEE)).toBe(0);
    expect(insurerCollectedCents(null, FEE)).toBe(FEE);
    expect(insurerCollectedCents(undefined, FEE)).toBe(FEE);
  });
});

describe("[AUS-4B2] parche de la fila del cliente", () => {
  it("[AUS-4B2] confirmación, monto, copago (D o el que tenía) y versión nueva; respeta string/Date de la fila", () => {
    const row = { id: "b1", updatedAt: "2026-11-14T12:00:00.000Z", insurerPaidAt: null as string | null, copagoCents: 0 as number | null };
    const r = { updatedAt: "2026-11-14T13:00:01.000Z", insurerPaidAt: AT.toISOString(), insurerPaidCents: FEE, copagoCents: COPAGO };
    expect(withInsurerPaid(row, r)).toEqual({ id: "b1", updatedAt: r.updatedAt, insurerPaidAt: AT.toISOString(), insurerPaidCents: FEE, copagoCents: COPAGO });
    const dated = withInsurerPaid({ updatedAt: row.updatedAt, insurerPaidAt: new Date(0) as Date | null, copagoCents: 0 }, r);
    expect(dated.insurerPaidAt).toBeInstanceOf(Date);
  });

  it("[AUS-4B2] AUS-4BU-H1: `copagoCents` null en la respuesta (sigue la escalera) no pisa el de la fila", () => {
    const row = { id: "b1", updatedAt: "2026-11-14T12:00:00.000Z", insurerPaidAt: null as string | null, copagoCents: 4_000_00 };
    const r = { updatedAt: "2026-11-14T13:00:01.000Z", insurerPaidAt: AT.toISOString(), insurerPaidCents: FEE, copagoCents: null };
    expect(withInsurerPaid(row, r)).toEqual({ ...row, updatedAt: r.updatedAt, insurerPaidAt: AT.toISOString(), insurerPaidCents: FEE });
  });

  it("[AUS-4B2] ZA-2: confirmar sin tilde recorta la diferencia vieja contra lo pagado; nunca agrega deuda", () => {
    // Diferencia vieja de 6.000 (copago override) y la OS pagó todo: pasa a 0.
    expect(insurerPendingDifferenceTrim(facts({}, { effectiveCopagoCents: COPAGO }), FEE + COPAGO)).toBe(0);
    // Pagó 17.000 de 18.000: la deuda pasa a 1.000.
    expect(insurerPendingDifferenceTrim(facts({}, { effectiveCopagoCents: COPAGO }), 17_000_00)).toBe(1_000_00);
    // D-4B-9 con 2.000 y la OS pagó solo el arancel (faltan 6.000): no sube a 6.000 (sin tilde no se agrega deuda).
    expect(insurerPendingDifferenceTrim(facts({}, { effectiveCopagoCents: 2_000_00 }), FEE)).toBeNull();
    // Sin marca, copago 0 / escalera (-1), o ya cobrado: no aplica.
    expect(insurerPendingDifferenceTrim(facts({ copagoInsurerCents: null }, { effectiveCopagoCents: COPAGO }), FEE + COPAGO)).toBeNull();
    expect(insurerPendingDifferenceTrim(facts({}, { effectiveCopagoCents: 0 }), FEE + COPAGO)).toBeNull();
    expect(insurerPendingDifferenceTrim(facts({}, { effectiveCopagoCents: -1 }), FEE + COPAGO)).toBeNull();
    expect(insurerPendingDifferenceTrim(facts({}, { effectiveCopagoCents: COPAGO, paymentStatus: "PAID" }), FEE + COPAGO)).toBeNull();
    expect(INSURER_PAID_COPY.pendingDifferenceTrim(1_000_00)).toBe(`El copago pendiente del paciente pasa a ${formatARS(1_000_00)}.`);
    expect(INSURER_PAID_COPY.pendingDifferenceTrim(0)).toBe("El paciente ya no debe la diferencia anterior.");
  });

  it("[AUS-4B2] el copy no nombra servicio ni profesional y está en voseo", () => {
    const all = JSON.stringify({ ...INSURER_PAID_COPY, blocks: INSURER_PAID_COPY.blocks });
    expect(all).not.toMatch(/→/);
    expect(INSURER_PAID_COPY.blocks.alreadyConfirmed).toMatch(/desconfirmalo/);
    expect(INSURER_PAID_COPY.suggestedHint("$ 12.000", "$ 6.000")).toBe("Arancel $ 12.000 + copago que tomó la obra social $ 6.000.");
    expect(INSURER_PAID_COPY.suggestedHint("$ 12.000", null)).toBe("Arancel $ 12.000.");
    // ZB-23: con el total esperado, va adelante.
    expect(INSURER_PAID_COPY.suggestedHint("$ 12.000", "$ 6.000", "$ 18.000")).toBe(
      "Esperado $ 18.000: arancel $ 12.000 + copago que tomó la obra social $ 6.000."
    );
    expect(INSURER_PAID_COPY.suggestedHint("$ 12.000", null, "$ 12.000")).toBe("Arancel $ 12.000.");
  });
});
