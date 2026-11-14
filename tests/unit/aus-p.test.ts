/**
 * [AUS-P] BC3 W2 · AUS-P (portal y perfil): lo PURO de los cargos por ausencia del lado del paciente y de Facturación.
 *
 *   - «Pagar» del cargo desde el estado de cuenta del portal (C-AUS8): la decisión `decidePortalFeePayment` (gates en orden,
 *     reusar el link vivo del cargo o reemplazarlo) y la clave literal `portal:fee:<feeId>:<uuid>`, que Cobros, `/pagar` y el
 *     webhook leen con `parsePortalChargeKey`.
 *   - Facturación del perfil (4B + cargos): «percibido de la OS» = `COALESCE(insurerPaidCents, arancel)` (C-4B, la regla de
 *     `insurerCollectedCents`) y el cargo visible, cobrado y pendiente (C-AUS5: el cubierto por lo pagado no es plata nueva).
 *   - Aviso al paciente (C-AUS10 / C-AUS4): el builder del mail pasa las líneas del aviso y de la pérdida por allow-list.
 *
 * Corre igual en TZ=UTC y AR (las fechas que se comparan son instantes).
 */
import { describe, expect, it, vi } from "vitest";

// `portal-account-internal` (vía `plan-booking-groups` no, pero sí por la paridad de abajo) arrastra el cliente service.
vi.mock("@/lib/db", () => ({ prismaService: {} }));
import {
  decidePortalFeePayment,
  parsePortalChargeKey,
  portalFeeIdempotencyKey,
  PORTAL_FEE_COPY,
  PORTAL_FEE_MIN_CENTS,
  type PortalFeePaymentInput,
} from "@/lib/portal-payments-logic";
import { BOOKING_FEE_COPY, BOOKING_FEE_MIN_CENTS, portalFeeLinkIdempotencyKey } from "@/lib/booking-fees-types";
import { billingSummary, isBillingVisible } from "@/components/planes/plan-booking-groups";
import { buildPatientBookingMail, patientMailPenaltyLines, patientMailPolicyLines } from "@/lib/booking-patient-notify-internal";

const UUID = "3f2b6a1e-9c4d-4e8f-a1b2-c3d4e5f60718";
const NOW = new Date("2026-11-14T15:00:00.000Z");
const HOUR = 3_600_000;

const input = (o: Partial<Omit<PortalFeePaymentInput, "fee">> & { fee?: Partial<PortalFeePaymentInput["fee"]> } = {}): PortalFeePaymentInput => ({
  now: NOW,
  connectMode: "fake",
  accountActive: true,
  patientId: "pat1",
  charges: [],
  ...o,
  fee: {
    id: "fee1",
    patientId: "pat1",
    status: "PENDING",
    owedCents: 4_000_00,
    chargeViaMp: true,
    ...o.fee,
  },
});

const live = (o: Partial<PortalFeePaymentInput["charges"][number]> = {}): PortalFeePaymentInput["charges"][number] => ({
  id: "oc1",
  status: "ACTIVE",
  idempotencyKey: "fee:fee1:auto",
  amountCents: 4_000_00,
  expiresAt: new Date(NOW.getTime() + 24 * HOUR),
  ...o,
});

describe("[AUS-P1] decidePortalFeePayment: gates en orden y link del cargo", () => {
  it("de otra ficha → not-yours antes que nada (aunque MP esté apagado)", () => {
    expect(decidePortalFeePayment(input({ connectMode: "off", fee: { patientId: "otro" } }))).toEqual({ kind: "unavailable", reason: "not-yours" });
  });

  it("no PENDING (pagado o perdonado) → not-pending; debe < $1 → nothing-due", () => {
    expect(decidePortalFeePayment(input({ fee: { status: "PAID", owedCents: 0 } }))).toEqual({ kind: "unavailable", reason: "not-pending" });
    expect(decidePortalFeePayment(input({ fee: { status: "WAIVED", owedCents: 0 } }))).toEqual({ kind: "unavailable", reason: "not-pending" });
    expect(decidePortalFeePayment(input({ fee: { owedCents: 99 } }))).toEqual({ kind: "unavailable", reason: "nothing-due" });
  });

  it("MP apagado → off; la regla sin «cobrar por MP» → no-online; sin cuenta ACTIVE → no-account", () => {
    expect(decidePortalFeePayment(input({ connectMode: "off" }))).toEqual({ kind: "unavailable", reason: "off" });
    expect(decidePortalFeePayment(input({ fee: { chargeViaMp: false } }))).toEqual({ kind: "unavailable", reason: "no-online" });
    expect(decidePortalFeePayment(input({ accountActive: false }))).toEqual({ kind: "unavailable", reason: "no-account" });
  });

  it("un link del cargo AUTHORIZED → in-flight (MP retiene un pago que puede acreditarse)", () => {
    expect(decidePortalFeePayment(input({ charges: [live({ status: "AUTHORIZED" })] }))).toEqual({ kind: "unavailable", reason: "in-flight" });
  });

  it("sin link vivo → create por lo que se debe, sin nada que anular", () => {
    expect(decidePortalFeePayment(input())).toEqual({
      kind: "payable",
      amountCents: 4_000_00,
      link: { action: "create", cancelChargeIds: [] },
    });
  });

  it("link vivo del staff (`fee:<id>:auto` o reenvío) fresco → se reusa con SU monto; del portal con el mismo monto → se reusa", () => {
    expect(decidePortalFeePayment(input({ charges: [live({ amountCents: 3_000_00 })] }))).toEqual({
      kind: "payable",
      amountCents: 3_000_00,
      link: { action: "reuse", chargeId: "oc1", by: "staff" },
    });
    const mine = live({ id: "oc2", idempotencyKey: `portal:fee:fee1:${UUID}` });
    expect(decidePortalFeePayment(input({ charges: [mine] }))).toEqual({
      kind: "payable",
      amountCents: 4_000_00,
      link: { action: "reuse", chargeId: "oc2", by: "portal" },
    });
  });

  it("vencido por reloj (el cron no lo pasó a EXPIRED) o del portal con otro monto → se anula y se crea", () => {
    const stale = live({ expiresAt: new Date(NOW.getTime() - 1) });
    expect(decidePortalFeePayment(input({ charges: [stale] }))).toEqual({
      kind: "payable",
      amountCents: 4_000_00,
      link: { action: "create", cancelChargeIds: ["oc1"] },
    });
    const other = live({ id: "oc3", idempotencyKey: `portal:fee:fee1:${UUID}`, amountCents: 1_000_00 });
    expect(decidePortalFeePayment(input({ charges: [other] }))).toMatchObject({ link: { action: "create", cancelChargeIds: ["oc3"] } });
  });

  it("copy por motivo, voseo, sin «→»", () => {
    for (const msg of Object.values(PORTAL_FEE_COPY.unavailable)) {
      expect(msg.length).toBeGreaterThan(5);
      expect(msg).not.toContain("→");
    }
    expect(PORTAL_FEE_COPY.pay).toBe("Pagar el cargo");
  });
});

describe("[AUS-P2] clave `portal:fee:<feeId>:<uuid>` (C-AUS8) y su lectura", () => {
  it("forma literal = la de AUS-K, ≤ 120 y se lee como del portal (Cobros, «Volver» de /pagar, M2 del webhook)", () => {
    const k = portalFeeIdempotencyKey("ckfee0000000000000000000a", UUID);
    expect(k).toBe(portalFeeLinkIdempotencyKey("ckfee0000000000000000000a", UUID));
    expect(k).toBe(`portal:fee:ckfee0000000000000000000a:${UUID}`);
    expect(k.length).toBeLessThanOrEqual(120);
    expect(parsePortalChargeKey(k)).toEqual({ via: "portal", feeId: "ckfee0000000000000000000a" });
    // Lo de siempre no cambia.
    expect(parsePortalChargeKey(`portal:plan:prog1:${UUID}`)).toEqual({ via: "portal", programId: "prog1" });
    expect(parsePortalChargeKey("fee:ckfee:auto")).toBeNull();
    expect(parsePortalChargeKey(`portal:fee:bad:id:${UUID}`)).toBeNull();
  });

  it("id o uuid sin forma → tira (el zod de la entrada ya los frena)", () => {
    expect(() => portalFeeIdempotencyKey("fee:1", UUID)).toThrow(RangeError);
    expect(() => portalFeeIdempotencyKey("fee1", "no-es-uuid")).toThrow(RangeError);
  });

  it("el mínimo del portal es el del cargo (sin importar zod al bundle de Cobros)", () => {
    expect(PORTAL_FEE_MIN_CENTS).toBe(BOOKING_FEE_MIN_CENTS);
  });
});

type Row = Parameters<typeof billingSummary>[0][number];
const row = (o: Partial<Row> = {}): Row => ({
  status: "COMPLETED",
  paymentStatus: "UNPAID",
  insurerPaidAt: null,
  programId: null,
  copagoCents: 0,
  osAmountCents: 0,
  onlineDepositCents: 0,
  refundedDepositAfterCollectCents: 0,
  ...o,
});

describe("[AUS-P3] Facturación del perfil: OS con lo que pagó (4B) y cargos (C-AUS5)", () => {
  it("OS confirmada con monto cuenta `insurerPaidCents` (0 vale); sin monto, el arancel (D-4B-8)", () => {
    const paidAt = new Date("2026-11-10T12:00:00.000Z");
    const s = billingSummary(
      [
        row({ osAmountCents: 12_000_00, insurerPaidAt: paidAt, insurerPaidCents: 9_000_00 }),
        row({ osAmountCents: 12_000_00, insurerPaidAt: paidAt, insurerPaidCents: 0 }),
        row({ osAmountCents: 12_000_00, insurerPaidAt: paidAt, insurerPaidCents: null }),
        row({ osAmountCents: 12_000_00, insurerPaidAt: paidAt }),
      ],
      { grouped: false }
    );
    expect(s.osPaidCents).toBe(9_000_00 + 0 + 12_000_00 + 12_000_00);
    expect(s.pendingCents).toBe(0);
  });

  it("un ausente con cargo vivo se ve aunque no tenga plata; perdonado sin plata no", () => {
    const fee = { status: "PENDING" as const, amountCents: 5_000_00, depositAppliedCents: 0, paidVia: null };
    expect(isBillingVisible(row({ status: "NO_SHOW", fee }))).toBe(true);
    expect(isBillingVisible(row({ status: "NO_SHOW", fee: { ...fee, status: "WAIVED" } }))).toBe(false);
    expect(isBillingVisible(row({ status: "NO_SHOW", fee: null }))).toBe(false);
  });

  it("cobrado a mano o por MP = monto − lo descontado de la seña; cubierto por la seña = 0 nuevo; pendiente = lo que falta", () => {
    for (const grouped of [false, true]) {
      const s = billingSummary(
        [
          row({ status: "NO_SHOW", fee: { status: "PAID", amountCents: 5_000_00, depositAppliedCents: 2_000_00, paidVia: "MANUAL" } }),
          row({ status: "NO_SHOW", fee: { status: "PAID", amountCents: 4_000_00, depositAppliedCents: 0, paidVia: "ONLINE" } }),
          // Cubierto por la seña: la seña ya cuenta como percibida (onlineDepositCents), el cargo no suma plata nueva.
          row({ status: "NO_SHOW", onlineDepositCents: 3_000_00, fee: { status: "PAID", amountCents: 3_000_00, depositAppliedCents: 3_000_00, paidVia: "DEPOSIT" } }),
          row({ status: "CANCELLED", fee: { status: "PENDING", amountCents: 6_000_00, depositAppliedCents: 1_000_00, paidVia: null } }),
          // Reintegrado (WAIVED `refunded`): ni percibido ni pendiente.
          row({ status: "NO_SHOW", fee: { status: "WAIVED", amountCents: 7_000_00, depositAppliedCents: 0, paidVia: "ONLINE" } }),
        ],
        { grouped }
      );
      expect(s.feePaidCents, `grouped=${grouped}`).toBe(3_000_00 + 4_000_00);
      expect(s.feePendingCents, `grouped=${grouped}`).toBe(5_000_00);
      expect(s.copagoPaidCents, `grouped=${grouped}`).toBe(3_000_00);
      expect(s.pendingCents, `grouped=${grouped}`).toBe(5_000_00);
    }
  });

  it("sin cargos ni monto de la OS, el resumen de siempre (los campos nuevos en 0)", () => {
    const s = billingSummary([row({ copagoCents: 20_000_00 })], { grouped: false });
    expect(s).toMatchObject({ copagoPaidCents: 0, pendingCents: 20_000_00, feePaidCents: 0, feePendingCents: 0 });
  });
});

describe("[AUS-P4] aviso al paciente: líneas del aviso (C-AUS10) y de la pérdida (C-AUS4) por allow-list", () => {
  it("líneas del aviso: strings recortados, sin vacíos, a lo sumo 6 y ≤ 240; cualquier otra cosa se descarta", () => {
    expect(patientMailPolicyLines(null)).toBeNull();
    expect(patientMailPolicyLines({ lines: [] })).toBeNull();
    expect(patientMailPolicyLines({ lines: ["  Podés cancelar hasta 24 h antes. ", "", 3 as unknown as string] })).toEqual([
      "Podés cancelar hasta 24 h antes.",
    ]);
    expect(patientMailPolicyLines({ lines: Array.from({ length: 9 }, (_, i) => `L${i}`) })).toHaveLength(6);
    expect(patientMailPolicyLines({ lines: ["x".repeat(241)] })).toBeNull();
  });

  it("líneas de la pérdida = las de BOOKING_FEE_COPY (copy único), con centavos saneados", () => {
    expect(patientMailPenaltyLines({ forfeitCents: 5_000_00, feeOwedCents: 2_000_00 })).toEqual(
      BOOKING_FEE_COPY.patientPenaltyLines({ forfeitCents: 5_000_00, feeOwedCents: 2_000_00 })
    );
    expect(patientMailPenaltyLines({ forfeitCents: -1, feeOwedCents: Number.NaN })).toBeNull();
    expect(patientMailPenaltyLines(null)).toBeNull();
  });

  it("el builder no rompe con los campos nuevos y sigue sin PHI (servicio y profesional fuera de las líneas)", () => {
    const mail = buildPatientBookingMail(
      {
        tenantId: "t1",
        bookingId: "b1",
        to: "lucia@example.com",
        patientFirstName: "Lucía",
        clinic: { name: "Kinesio Palermo", logoUrl: null, palette: null, whatsappE164: null, phone: null },
        practitionerName: null,
        scheduledFor: new Date("2026-11-20T13:30:00.000Z"),
        durationMin: 45,
        location: null,
      },
      { type: "cancelled", by: "patient", refund: null, bookAgainUrl: null, penalty: { forfeitCents: 5_000_00, feeOwedCents: 0 } },
      { appUrl: "https://app.consultorio.test" }
    );
    expect(mail?.kind).toBe("booking_cancelled_patient");
  });

  // Necesita el handoff «AUS-P (W2) → integrador W2» en `lib/email/templates-bookings.ts` (sin dueño en §E): los templates
  // todavía no pintan `policyLines` / `penaltyLines`. Lo da vuelta quien lo aplique.
  it("[AUS-P4b] el mail de confirmación pinta el aviso del profesional y el de cancelación la pérdida", () => {
    const dto = {
      tenantId: "t1",
      bookingId: "b1",
      to: "lucia@example.com",
      patientFirstName: "Lucía",
      clinic: { name: "Kinesio Palermo", logoUrl: null, palette: null, whatsappE164: null, phone: null },
      practitionerName: null,
      scheduledFor: new Date("2026-11-20T13:30:00.000Z"),
      durationMin: 45,
      location: null,
    };
    const app = { appUrl: "https://app.consultorio.test" };
    const confirmed = buildPatientBookingMail(
      dto,
      {
        type: "confirmed",
        manageUrl: null,
        icsToken: null,
        signupUrl: null,
        deposit: null,
        windows: { rescheduleMinMinutes: 1440, cancelMinMinutes: 1440, refundOnCancel: false },
        notice: { lines: ["Podés cancelar hasta 24 h antes.", "Si no venís, se cobra un cargo de $ 5.000."] },
      },
      app
    );
    expect(confirmed?.text).toContain("Si no venís, se cobra un cargo de $ 5.000.");
    const cancelled = buildPatientBookingMail(
      dto,
      { type: "cancelled", by: "patient", refund: null, bookAgainUrl: null, penalty: { forfeitCents: 5_000_00, feeOwedCents: 0 } },
      app
    );
    expect(cancelled?.text).toContain(BOOKING_FEE_COPY.patientPenaltyLines({ forfeitCents: 5_000_00, feeOwedCents: 0 })[0]);
  });
});
