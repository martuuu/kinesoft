/**
 * BC3 · AUS-TRN (W2) · El wizard del turnero con la seña y el aviso POR PROFESIONAL (C-AUS1, C-AUS10, §G-6, E15).
 * Lógica pura de `lib/public-wizard-state.ts` sobre el payload de `getPublicClinic` (el SQL y el +1 declarado están en
 * `tests/integration/aus-pol.test.ts` `[AUS-POL10]`).
 *
 *   [AUS-TRN1] `wizardOnlinePaymentFor` cotiza con la seña EFECTIVA del profesional (`onlinePayment.byPractitioner`), no
 *              con la del consultorio: consultorio OPTIONAL COPAGO + profesional REQUIRED FIXED → seña REQUIRED; otro
 *              profesional sin override → la del consultorio.
 *   [AUS-TRN2] payload viejo (sin `byPractitioner`) = conducta de antes; una clave heredada (`constructor`) no cuenta.
 *   [AUS-TRN3] `reservesWithoutOnlinePayment` decide con la seña del profesional (FIXED $1.500 cobra aunque Particular
 *              esté en $ 0; la del consultorio, COPAGO, no cobraría).
 *   [AUS-TRN4] `wizardPolicyNoticeFor`: las líneas del profesional; con el servicio y la multa en %, las de ese servicio
 *              (pesos, §H-8); sin mapa, sin profesional o con una clave heredada → [] (no inventa una política).
 */
import { describe, expect, it } from "vitest";
import { reservesWithoutOnlinePayment, wizardOnlinePaymentFor, wizardPolicyNoticeFor } from "@/lib/public-wizard-state";
import type { PublicClinic } from "@/lib/public-booking-types";

function clinic(over: Partial<PublicClinic> = {}): PublicClinic {
  return {
    slug: "x",
    name: "X",
    legalName: null,
    palette: "sky",
    practitioners: [],
    services: [],
    onlinePayment: {
      // El consultorio: OPTIONAL por el copago completo.
      mode: "OPTIONAL",
      chargeKind: "COPAGO",
      fixedCents: null,
      percentBps: null,
      cancellationNote: "Nota del consultorio",
      practitionerIds: ["A", "B"],
      particularCopagoCents: 0,
      byPractitioner: {
        A: { mode: "REQUIRED", chargeKind: "FIXED", fixedCents: 1_500_00, percentBps: null },
        B: { mode: "OPTIONAL", chargeKind: "COPAGO", fixedCents: null, percentBps: null },
      },
    },
    particularQuotes: { A: { S1: 8_000_00 }, B: { S1: 6_000_00 } },
    ...over,
  };
}

describe("[AUS-TRN] wizard con la política por profesional", () => {
  it("[AUS-TRN1] cotiza con la seña efectiva del profesional; el que hereda, con la del consultorio", () => {
    const c = clinic();
    expect(wizardOnlinePaymentFor(c, "A", 8_000_00, undefined, "S1")).toEqual({
      mode: "REQUIRED",
      quote: { amountCents: 1_500_00, chargeKind: "DEPOSIT" },
      cancellationNote: "Nota del consultorio",
      baseCents: 8_000_00,
    });
    expect(wizardOnlinePaymentFor(c, "B", 6_000_00, undefined, "S1")).toEqual({
      mode: "OPTIONAL",
      quote: { amountCents: 6_000_00, chargeKind: "FULL" },
      cancellationNote: "Nota del consultorio",
      baseCents: 6_000_00,
    });
    // Un profesional que no cobra (no está en `practitionerIds`) sigue sin cobro aunque tenga una entrada.
    const off = clinic();
    off.onlinePayment!.practitionerIds = ["B"];
    expect(wizardOnlinePaymentFor(off, "A", 8_000_00, undefined, "S1")).toBeNull();
  });

  it("[AUS-TRN2] sin byPractitioner (payload viejo) = la del consultorio; una clave heredada no cuenta", () => {
    const c = clinic();
    delete c.onlinePayment!.byPractitioner;
    expect(wizardOnlinePaymentFor(c, "A", 8_000_00, undefined, "S1")?.mode).toBe("OPTIONAL");
    const proto = clinic();
    proto.onlinePayment!.practitionerIds = ["constructor"];
    proto.onlinePayment!.byPractitioner = {};
    proto.particularQuotes = { constructor: { S1: 8_000_00 } } as unknown as PublicClinic["particularQuotes"];
    expect(wizardOnlinePaymentFor(proto, "constructor", 8_000_00, undefined, "S1")).toMatchObject({
      mode: "OPTIONAL",
      quote: { chargeKind: "FULL", amountCents: 8_000_00 },
    });
  });

  it("[AUS-TRN3] reservesWithoutOnlinePayment decide con la seña del profesional", () => {
    // Sin cotización por servicio (payload de antes de CF3): la base es Particular en $ 50.
    const c = clinic({ particularQuotes: undefined });
    c.onlinePayment!.particularCopagoCents = 50_00;
    // B: 0,5 % de $ 50 redondea a $ 0 → el server no cobraría → «se reserva sin pago online».
    c.onlinePayment!.byPractitioner!.B = { mode: "OPTIONAL", chargeKind: "PERCENT", fixedCents: null, percentBps: 50 };
    expect(reservesWithoutOnlinePayment(c, "B")).toBe(true);
    // Con la del consultorio (COPAGO por $ 50) sí cobraría: el wizard no mira la política del consultorio para B.
    delete c.onlinePayment!.byPractitioner;
    expect(reservesWithoutOnlinePayment(c, "B")).toBe(false);
  });

  it("[AUS-TRN4] wizardPolicyNoticeFor: líneas del profesional, las del servicio con la multa en %, y [] sin datos", () => {
    const c = clinic({
      bookingPolicies: {
        A: { lines: ["Podés cancelar desde la app hasta 24 h antes.", "Si no venís, se cobra un cargo del 50 % del precio de la sesión."], byService: { S1: ["Podés cancelar desde la app hasta 24 h antes.", "Si no venís, se cobra un cargo de $ 4.000."] } },
        B: { lines: ["Para cancelar o cambiar el turno, escribile al consultorio."] },
      },
    });
    expect(wizardPolicyNoticeFor(c, "A", "S1")).toEqual(["Podés cancelar desde la app hasta 24 h antes.", "Si no venís, se cobra un cargo de $ 4.000."]);
    expect(wizardPolicyNoticeFor(c, "A", "S2")[1]).toContain("50 %");
    expect(wizardPolicyNoticeFor(c, "A", null)[1]).toContain("50 %");
    expect(wizardPolicyNoticeFor(c, "B", "S1")).toEqual(["Para cancelar o cambiar el turno, escribile al consultorio."]);
    expect(wizardPolicyNoticeFor(c, null, "S1")).toEqual([]);
    expect(wizardPolicyNoticeFor(c, "Z", "S1")).toEqual([]);
    expect(wizardPolicyNoticeFor(c, "constructor", "S1")).toEqual([]);
    expect(wizardPolicyNoticeFor(clinic(), "A", "S1")).toEqual([]);
  });
});
