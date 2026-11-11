/**
 * [PP-PLANPAY-a U*] Piezas puras de PLANPAY-a: `planBalance` extendido (P3, diseño §2.6) y su paridad con la única
 * fórmula de «Falta pagar» de K-PAY (`planDueCents` / `planPaymentView`, nota K-PAY-2: sin doble conteo del crédito).
 */
import { describe, expect, it } from "vitest";
import { planBalance } from "@/lib/plan-pricing";
import { planDueCents, planPaymentView } from "@/lib/plan-payment-logic";

const SESSIONS_8 = Array.from({ length: 8 }, (_, i) => ({ priceCents: 1_000_000, completed: i < 2 }));
const PER_SESSION = { mode: "PER_SESSION" as const, pricePerSessionCents: 1_000_000 };
const PACKAGE = { mode: "PACKAGE" as const, totalPriceCents: 8_000_000 };
const UNPAID = (n: number) => Array.from({ length: n }, () => ({ status: "CONFIRMED" as const, paymentStatus: "UNPAID" as const, copagoCents: 1_000_000, onlineDepositCents: 0 }));

describe("[PP-PLANPAY-a U1] planBalance con el crédito del plan (P3, §2.6)", () => {
  it("sin los términos de M28 el saldo de siempre no cambia (K-PAY-2) y suma dueCents/overpaidCents", () => {
    const b = planBalance({ pricing: PACKAGE, sessions: SESSIONS_8, bookings: UNPAID(8) });
    expect(b).toMatchObject({ agreedCents: 8_000_000, collectedCents: 0, inProcessCents: 0, pendingCents: 2_000_000, creditCents: 0 });
    expect(b.dueCents).toBe(8_000_000);
    expect(b.overpaidCents).toBe(0);
  });

  it("el crédito suma a cobrado y los pagos AUTHORIZED a en proceso; «Falta pagar» contra lo PACTADO", () => {
    const b = planBalance({ pricing: PER_SESSION, sessions: SESSIONS_8, bookings: UNPAID(8), planCreditCents: 3_000_000, planChargesInProcessCents: 1_000_000 });
    expect(b.collectedCents).toBe(3_000_000);
    expect(b.inProcessCents).toBe(1_000_000);
    expect(b.dueCents).toBe(4_000_000);
    // Staff (P7, contra lo devengado): 2 realizadas de $ 10.000 y $ 30.000 de crédito → $ 10.000 «a favor».
    expect(b.creditCents).toBe(1_000_000);
    expect(b.overpaidCents).toBe(0);
  });

  it("pagó de más: «Saldo a favor» = cobrado − pactado; sin precio no hay cifra", () => {
    const b = planBalance({ pricing: PACKAGE, sessions: SESSIONS_8, bookings: UNPAID(8), planCreditCents: 9_000_000 });
    expect(b.dueCents).toBe(0);
    expect(b.overpaidCents).toBe(1_000_000);
    const none = planBalance({ pricing: null, sessions: SESSIONS_8, bookings: UNPAID(8), planCreditCents: 9_000_000 });
    expect(none.dueCents).toBeNull();
    expect(none.overpaidCents).toBe(0);
  });

  it("plata que no es de centavos enteros tira (un Number()*100 en algún caller)", () => {
    expect(() => planBalance({ pricing: PACKAGE, sessions: SESSIONS_8, bookings: [], planCreditCents: 10.5 })).toThrow(RangeError);
    expect(() => planBalance({ pricing: PACKAGE, sessions: SESSIONS_8, bookings: [], planChargesInProcessCents: -1 })).toThrow(RangeError);
  });

  it("paridad: planBalance(…crédito).dueCents = planDueCents = planPaymentView(…).dueCents, en una tabla de casos (§4)", () => {
    const cases = [
      { pricing: PACKAGE, bookings: UNPAID(8), credit: 0, inProc: 0 },
      { pricing: PER_SESSION, bookings: [...UNPAID(7), { status: "CONFIRMED" as const, paymentStatus: "UNPAID" as const, copagoCents: 1_000_000, onlineDepositCents: 300_000 }], credit: 0, inProc: 0 },
      { pricing: PACKAGE, bookings: [...UNPAID(6), { status: "COMPLETED" as const, paymentStatus: "PAID" as const, copagoCents: 1_000_000, onlineDepositCents: 0 }], credit: 2_000_000, inProc: 0 },
      { pricing: PER_SESSION, bookings: [...UNPAID(7), { status: "CONFIRMED" as const, paymentStatus: "AUTHORIZED" as const, copagoCents: 1_000_000, onlineDepositCents: 0 }], credit: 0, inProc: 500_000 },
      { pricing: null, bookings: UNPAID(8), credit: 100, inProc: 0 },
    ];
    for (const c of cases) {
      const base = { pricing: c.pricing, sessions: SESSIONS_8, bookings: c.bookings };
      const extended = planBalance({ ...base, planCreditCents: c.credit, planChargesInProcessCents: c.inProc });
      const view = planPaymentView({ ...base, planCreditCents: c.credit, planChargesInProcessCents: c.inProc });
      expect(extended.dueCents).toBe(planDueCents({ agreedCents: extended.agreedCents, paidCents: extended.collectedCents, inProcessCents: extended.inProcessCents }));
      expect(extended.dueCents).toBe(view.dueCents);
      expect(extended.overpaidCents).toBe(view.overpaidCents);
      // K-PAY-2: la vista NO recibe el saldo extendido (no cuenta el crédito dos veces).
      expect(view.paidCents).toBe(extended.collectedCents);
    }
  });
});
