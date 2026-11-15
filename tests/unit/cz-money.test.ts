/**
 * [CZ-$] CZ W1 · plata y portal (server), brief CZ 35.4 nota (e). Lógica pura, símbolos reales (nada mockeado):
 *  - [CZ-$1] ZA-5: `feePromptOf(bookingId, q, opts?: { copagoCollected?: boolean })` suma «El copago ya está cobrado.» al
 *    final de la línea de las tres variantes (deuda, retenida, descuento); sin `opts` o con `false`, el texto de siempre.
 *  - [CZ-$2] ZA-5: `copagoCollectedByHand` = PAID y no el pagado total online (MERCADO_PAGO sin quién cobró).
 *  - [CZ-$3] ZG-2 (3): `formatArPhone(e164)` → «+54 9 11 2222-3333»; lo que no es un celular AR en E.164 vuelve tal cual.
 *  - [CZ-$4] ZG-2 (3): el label del WhatsApp de la cancelación tardía y el pie de los mails del consultorio, legibles.
 * `portalBookingFeeOf` ([CZ-$5]) vive en un módulo de server que no carga sin Next (React `cache`): va en la integración,
 * con los lectores de la sección del cargo, el Inicio y el detalle del portal (`tests/integration/cz-money.test.ts`).
 */
import { describe, expect, it } from "vitest";
import { copagoCollectedByHand, feePromptOf, type AbsenceFeeQuote } from "@/lib/absence-fee-logic";
import { BOOKING_FEE_COPY } from "@/lib/booking-fees-types";
import { formatArPhone } from "@/lib/phone-format";
import { lateCancelContact } from "@/lib/booking-fee-message-logic";
import { bookingFeePatientEmail, type BookingFeePatientMail } from "@/lib/email/templates-fees";

type FeeQuote = Extract<AbsenceFeeQuote, { kind: "fee" }>;

/** Cotización mínima con la forma real (los campos que `feePromptOf` no lee van con valores neutros). */
function quote(over: Partial<FeeQuote>): FeeQuote {
  return {
    kind: "fee",
    feeKind: "NO_SHOW",
    ruleId: "rule_1",
    quoteCents: 500_000,
    prepaidCents: 0,
    depositAppliedCents: 0,
    owedCents: 500_000,
    chargeViaMp: false,
    ...over,
  } as FeeQuote;
}

describe("[CZ-$1] ZA-5: la pregunta de la multa dice que el copago ya está cobrado", () => {
  it("el literal es el de la decisión 9 del 15-nov", () => {
    expect(BOOKING_FEE_COPY.promptCopago).toBe("El copago ya está cobrado.");
  });

  const variants: [string, FeeQuote, string][] = [
    ["deuda (sin seña)", quote({}), BOOKING_FEE_COPY.promptDebt(false)],
    ["deuda por MP", quote({ chargeViaMp: true }), BOOKING_FEE_COPY.promptDebt(true)],
    [
      "seña retenida (cubre todo)",
      quote({ prepaidCents: 600_000, depositAppliedCents: 500_000, owedCents: 0 }),
      BOOKING_FEE_COPY.promptRetained(600_000),
    ],
    [
      "seña descontada",
      quote({ prepaidCents: 200_000, depositAppliedCents: 200_000, owedCents: 300_000 }),
      BOOKING_FEE_COPY.promptDiscount(200_000, 300_000),
    ],
  ];

  for (const [name, q, base] of variants) {
    it(`${name}: con copago cobrado suma la línea al final; sin opts o con false, igual que antes`, () => {
      expect(feePromptOf("b_1", q).line).toBe(base);
      expect(feePromptOf("b_1", q, {}).line).toBe(base);
      expect(feePromptOf("b_1", q, { copagoCollected: false }).line).toBe(base);
      const withCopago = feePromptOf("b_1", q, { copagoCollected: true });
      expect(withCopago.line).toBe(`${base} El copago ya está cobrado.`);
      // El resto de la pregunta no cambia (el cliente solo muestra `line`).
      const { line: _a, ...rest } = withCopago;
      const { line: _b, ...restBase } = feePromptOf("b_1", q);
      expect(rest).toEqual(restBase);
    });
  }
});

describe("[CZ-$2] ZA-5: copago cobrado A MANO", () => {
  const cases: [string, Parameters<typeof copagoCollectedByHand>[0], boolean][] = [
    ["sin pagar", { paymentStatus: "UNPAID", copagoPaymentMethod: null, copagoCollectedById: null }, false],
    ["reintegrado", { paymentStatus: "REFUNDED", copagoPaymentMethod: "CASH", copagoCollectedById: "u1" }, false],
    ["efectivo en Recepción", { paymentStatus: "PAID", copagoPaymentMethod: "CASH", copagoCollectedById: "u1" }, true],
    ["transferencia", { paymentStatus: "PAID", copagoPaymentMethod: "TRANSFER", copagoCollectedById: "u1" }, true],
    // El staff marcó «Mercado Pago» a mano (posnet / QR del consultorio): quién cobró queda escrito.
    ["MP marcado a mano", { paymentStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO", copagoCollectedById: "u1" }, true],
    // El webhook de un FULL o la cobertura entera del plan: medio MERCADO_PAGO sin quién cobró = pagado online.
    ["pagado total online", { paymentStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO", copagoCollectedById: null }, false],
    // Antes de M12 no había medio: es manual (la misma regla que la Caja).
    ["cobro viejo sin medio", { paymentStatus: "PAID", copagoPaymentMethod: null, copagoCollectedById: null }, true],
  ];
  for (const [name, b, want] of cases) {
    it(`${name} → ${want}`, () => expect(copagoCollectedByHand(b)).toBe(want));
  }
});

describe("[CZ-$3] ZG-2 (3): `formatArPhone`", () => {
  it("agrupa área y abonado como se dicta en AR", () => {
    expect(formatArPhone("+5491122223333")).toBe("+54 9 11 2222-3333");
    expect(formatArPhone("+5493515123456")).toBe("+54 9 351 512-3456");
    expect(formatArPhone("+5492966123456")).toBe("+54 9 2966 12-3456");
    expect(formatArPhone("  +5491145678901 ")).toBe("+54 9 11 4567-8901");
  });

  it("lo que no es un celular AR en E.164 vuelve tal cual (recortado), sin inventar formato", () => {
    expect(formatArPhone("011 4567-8901")).toBe("011 4567-8901");
    expect(formatArPhone("+541145678901")).toBe("+541145678901"); // fijo, sin el 9
    expect(formatArPhone("+54911222233334")).toBe("+54911222233334"); // un dígito de más
    expect(formatArPhone("+15551234567")).toBe("+15551234567");
    expect(formatArPhone(" ")).toBe("");
    expect(formatArPhone(null)).toBe("");
    expect(formatArPhone(undefined)).toBe("");
  });

  it("no pierde ni agrega dígitos", () => {
    for (const n of ["+5491122223333", "+5493515123456", "+5492202456789", "+5492966123456"]) {
      expect(formatArPhone(n).replace(/\D/g, "")).toBe(n.slice(1));
    }
  });
});

describe("[CZ-$4] ZG-2 (3): el WhatsApp del consultorio se lee", () => {
  const MON = new Date("2026-11-09T13:30:00.000Z");

  it("cancelación tardía: label legible, el wa.me sigue con los dígitos", () => {
    const c = lateCancelContact({ whatsapp: "+5491145678901", phone: null }, MON);
    expect(c.whatsappLabel).toBe("+54 9 11 4567-8901");
    expect(c.whatsappHref).toMatch(/^https:\/\/wa\.me\/5491145678901\?text=/);
    expect(lateCancelContact({ whatsapp: null, phone: null }, MON).whatsappLabel).toBeNull();
  });

  it("pie del mail del consultorio (texto y HTML): legible y con el href intacto", () => {
    const m = bookingFeePatientEmail({
      clinic: { name: "Kinesio Palermo", palette: "mint", whatsappE164: "+5491145678901", phone: null, address: null },
      kind: "NO_SHOW",
      scheduledFor: MON,
      amountCents: 500_000,
      depositAppliedCents: 0,
      payUrl: null,
      payExpiresAt: null,
      portalUrl: null,
    } as BookingFeePatientMail);
    expect(m.text).toContain("WhatsApp +54 9 11 4567-8901");
    expect(m.text).not.toContain("WhatsApp +5491145678901");
    expect(m.html).toContain("+54 9 11 4567-8901");
    expect(m.html).toContain("https://wa.me/5491145678901");
  });
});
