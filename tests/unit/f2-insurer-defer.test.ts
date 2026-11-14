/**
 * F2-S · [F2-1..3] «Lo paga la obra social» y su reverso, lo puro (`lib/booking-insurer-defer-logic.ts` y el zod de
 * `lib/booking-insurer-defer-types.ts`). Investigación: `wip-20/f2-obra-social-investigacion.md` §3A.
 *
 *   [F2-1] Elegibilidad: sí con cobertura del catálogo con arancel, UNPAID/FAILED y suelto; no con plan, cobrado,
 *          retenido, reintegrado, seña, plata online o legada, cancelado/ausente, Particular, texto libre, sin
 *          arancel, invitado o copago ya en $0. Gate P1 = el de cobrar (Secretaría sí).
 *   [F2-2] El parche deja el copago en 0 y la versión nueva; sobre esa fila los predicados REALES de «Por cobrar»
 *          (`copagoOwedCents`, `copagoTag`, `owesCopago`, `copagoCollectViewFor`, `loosePendingCents`) dan 0 / sin
 *          «Por cobrar». Nada de eso se toca: la paridad sale del nivel 1 de la escalera.
 *   [F2-3] El reverso con X > 0 vuelve a deber X (si ocurrió); X = 0, negativo, decimal, string o fuera de tope: el
 *          zod lo rechaza.
 */
import { describe, expect, it, vi } from "vitest";

// `portal-account-internal` arrastra la lectura de planes y el cliente de la base: se cortan esos bordes (molde de
// tp2g-money-predicates); `loosePendingCents`, que es lo que se prueba, corre real.
vi.mock("@/lib/plans-read-load-internal", () => ({ balanceOf: vi.fn(), loadPlansInTx: vi.fn() }));
vi.mock("@/lib/db", () => ({ prismaService: {} }));
import type { BookingDTO } from "@/components/agenda/agenda-utils";
import { capabilitiesFor } from "@/lib/capabilities";
import { copagoOwedCents } from "@/lib/copago-owed";
import { copagoTag } from "@/lib/copago-tag";
import { owesCopago } from "@/lib/reception-desk-state";
import { copagoCollectViewFor } from "@/lib/booking-collect";
import { loosePendingCents } from "@/lib/portal-account-internal";
import { resolveBookingCopagoCents } from "@/lib/copago";
import {
  COPAGO_PAYER_COPY,
  COPAGO_PAYER_FIX_HINT,
  COPAGO_PAYER_POLICY,
  canSetCopagoPayer,
  copagoPayerBlock,
  copagoPayerOptionFor,
  copagoPayerWrite,
  withCopagoPayer,
  type CopagoPayerFacts,
} from "@/lib/booking-insurer-defer-logic";
import { COPAGO_PAYER_MAX_CENTS, CopagoPayerInputSchema, CopagoPayerKeySchema } from "@/lib/booking-insurer-defer-types";

/** Entradas que el zod tiene que rechazar sin escribir. */
const INVALID_INPUTS: readonly unknown[] = [
  { to: "patient", amountCents: 0 },
  { to: "patient", amountCents: -100 },
  { to: "patient", amountCents: 2_500.5 },
  { to: "patient", amountCents: "250000" },
  { to: "patient", amountCents: 100_000_01 },
  { to: "patient" },
  { to: "insurer", amountCents: 100 },
  { to: "patient", amountCents: 100, method: "CASH" },
  { to: "obra-social" },
  null,
  true,
];

const OS: CopagoPayerFacts = {
  status: "COMPLETED",
  paymentStatus: "UNPAID",
  effectiveCopagoCents: 6_000_00,
  onlineDepositCents: 0,
  plan: false,
  insurerPaid: false,
  coverage: { kind: "insurer", feeCents: 12_000_00 },
  money: { legacyPayment: false, onlineCharge: false, planAllocatedCents: 0 },
};
const f = (o: Partial<CopagoPayerFacts>): CopagoPayerFacts => ({ ...OS, ...o });

describe("[F2-1] elegibilidad de «Lo paga la obra social»", () => {
  it("[F2-1] sí: cobertura del catálogo con arancel, suelto, UNPAID o FAILED, con o sin llegada", () => {
    expect(copagoPayerBlock("insurer", OS)).toBeNull();
    expect(copagoPayerBlock("insurer", f({ paymentStatus: "FAILED" }))).toBeNull();
    // Un turno futuro (CONFIRMED) también: el drawer y Facturación ya lo muestran «Por cobrar» (`copagoCollectViewFor`).
    expect(copagoPayerBlock("insurer", f({ status: "CONFIRMED" }))).toBeNull();
  });

  it.each([
    ["turno de plan", f({ plan: true }), "plan"],
    ["cancelado", f({ status: "CANCELLED" }), "cancelled"],
    ["ausente", f({ status: "NO_SHOW" }), "cancelled"],
    ["PAID", f({ paymentStatus: "PAID" }), "paid"],
    ["AUTHORIZED", f({ paymentStatus: "AUTHORIZED" }), "paid"],
    ["REFUNDED", f({ paymentStatus: "REFUNDED" }), "paid"],
    ["sin paymentStatus (no se adivina)", f({ paymentStatus: undefined }), "paid"],
    ["seña cobrada", f({ onlineDepositCents: 1_000_00 }), "online"],
    ["seña corrupta (negativa): falla cerrado", f({ onlineDepositCents: -1 }), "online"],
    ["pagado entero online", f({ paidOnline: true }), "online"],
    ["link de pago vivo / cobro online", f({ money: { legacyPayment: false, onlineCharge: true, planAllocatedCents: 0 } }), "online"],
    ["asignación del plan", f({ money: { legacyPayment: false, onlineCharge: false, planAllocatedCents: 1 } }), "online"],
    ["Payment legado con plata", f({ money: { legacyPayment: true, onlineCharge: false, planAllocatedCents: 0 } }), "legacyPayment"],
    ["la OS ya pagó", f({ insurerPaid: true }), "insurerPaid"],
    ["sin cobertura / invitado", f({ coverage: { kind: "none" } }), "noCoverage"],
    ["cobertura que el actor no ve", f({ coverage: { kind: "unknown" } }), "noCoverage"],
    ["Particular", f({ coverage: { kind: "particular" } }), "particular"],
    ["OS en texto libre", f({ coverage: { kind: "freeText" } }), "freeText"],
    ["OS sin arancel", f({ coverage: { kind: "insurer", feeCents: 0 } }), "noInsurerFee"],
    ["arancel corrupto (decimal)", f({ coverage: { kind: "insurer", feeCents: 1.5 } }), "noInsurerFee"],
    ["copago ya en $0", f({ effectiveCopagoCents: 0 }), "nothingToDefer"],
  ] as const)("[F2-1] no: %s → %s", (_n, facts, want) => {
    expect(copagoPayerBlock("insurer", facts)).toBe(want);
  });

  it("[F2-1] cada bloqueo tiene copy en voseo que no está vacío; P2 manda a Obras sociales de Configuración", () => {
    for (const [k, v] of Object.entries(COPAGO_PAYER_COPY.blocks)) expect([k, v.length > 10]).toEqual([k, true]);
    for (const k of ["noCoverage", "particular", "freeText", "noInsurerFee"] as const) {
      // Sin «→» (CF5-B3): el lugar como texto de `pathHintText`, y el hint exportado para linkearlo en la UI.
      expect(COPAGO_PAYER_COPY.blocks[k]).toContain("desde Obras sociales, en Configuración.");
    }
    expect(COPAGO_PAYER_FIX_HINT).toMatchObject({ label: "Obras sociales", within: "Configuración", href: "/configuracion?tab=obras-sociales" });
  });

  it("[F2-1] defaults P1-P3 fijados (cambiarlos es una decisión de Martin, no un refactor)", () => {
    // BC3 4B (M33): + D-4B-9, volver al paciente después del pago de la OS conserva la marca «A cargo de la OS».
    expect(COPAGO_PAYER_POLICY).toEqual({
      gate: "collect",
      requireInsurerFee: true,
      undeferAfterInsurerPaid: true,
      keepInsurerMarkAfterInsurerPaid: true,
    });
  });

  it("[F2-1] P2 en (b/c): sin exigir arancel, texto libre y arancel 0 pasan; Particular y sin cobertura no", () => {
    const loose = { requireInsurerFee: false, undeferAfterInsurerPaid: true };
    expect(copagoPayerBlock("insurer", f({ coverage: { kind: "freeText" } }), loose)).toBeNull();
    expect(copagoPayerBlock("insurer", f({ coverage: { kind: "insurer", feeCents: 0 } }), loose)).toBeNull();
    expect(copagoPayerBlock("insurer", f({ coverage: { kind: "particular" } }), loose)).toBe("particular");
    expect(copagoPayerBlock("insurer", f({ coverage: { kind: "none" } }), loose)).toBe("noCoverage");
  });

  it("[F2-1] gate P1 = el de cobrar: Secretaría, Facturación, Titular y Admin sí; el profesional solo en sus turnos", () => {
    for (const role of ["ASSISTANT", "BILLING", "OWNER", "ADMIN"] as const) {
      expect([role, canSetCopagoPayer(capabilitiesFor(role), null, "p-1")]).toEqual([role, true]);
    }
    const pro = capabilitiesFor("PRACTITIONER");
    expect(canSetCopagoPayer(pro, "p-1", "p-1")).toBe(true);
    expect(canSetCopagoPayer(pro, "p-1", "p-2")).toBe(false);
    expect(canSetCopagoPayer(pro, null, "p-2")).toBe(false);
    expect(canSetCopagoPayer(new Set(), null, "p-1")).toBe(false);
  });

  it("[F2-1] selector de la UI: «insurer» si debe y la OS lo cubre; «patient» con $0 y OS del catálogo; nada sin permiso", () => {
    expect(copagoPayerOptionFor(OS, true)).toBe("insurer");
    expect(copagoPayerOptionFor(OS, false)).toBeNull();
    // La agenda no trae el arancel (`feeCents: null`): se ofrece y el server decide con el real.
    expect(copagoPayerOptionFor(f({ coverage: { kind: "insurer", feeCents: null }, money: undefined }), true)).toBe("insurer");
    expect(copagoPayerOptionFor(f({ coverage: { kind: "particular" } }), true)).toBeNull();
    expect(copagoPayerOptionFor(f({ paymentStatus: "PAID" }), true)).toBeNull();
    expect(copagoPayerOptionFor(f({ effectiveCopagoCents: 0 }), true)).toBe("patient");
    // Con la OS ya confirmada el reverso sigue (P3: «la OS pagó menos»).
    expect(copagoPayerOptionFor(f({ effectiveCopagoCents: 0, insurerPaid: true }), true)).toBe("patient");
    // Un Particular en $0 (cortesía) no ofrece «Cobrar al paciente»: no es un caso de F2.
    expect(copagoPayerOptionFor(f({ effectiveCopagoCents: 0, coverage: { kind: "particular" } }), true)).toBeNull();
    expect(copagoPayerOptionFor(f({ effectiveCopagoCents: 0, plan: true }), true)).toBeNull();
  });
});

/** Fila de la agenda/sala como la arma el server: `copagoCents` ya resuelto; atendido y UNPAID. */
function agendaRow(o: Partial<BookingDTO> = {}): BookingDTO {
  return {
    id: "b-1",
    updatedAt: "2026-11-12T13:00:00.000Z",
    practitionerId: "p-1",
    status: "COMPLETED",
    paymentStatus: "UNPAID",
    copagoCents: 6_000_00,
    onlineDepositCents: 0,
    arrivedAt: "2026-11-12T12:55:00.000Z",
    copagoPaymentMethod: null,
    ...o,
  } as unknown as BookingDTO;
}

describe("[F2-2] el parche saca el turno de «Por cobrar» en todos los predicados (sin tocarlos)", () => {
  it("[F2-2] `copagoPayerWrite` escribe SOLO el copago (0 para la OS)", () => {
    expect(copagoPayerWrite({ to: "insurer" })).toEqual({ copagoCents: 0 });
  });

  it("[F2-2] después de diferir: owed 0, tag null, /sala no lo cuenta, drawer/Facturación sin «Por cobrar», portal 0", () => {
    const before = agendaRow();
    expect(copagoOwedCents(before)).toBe(6_000_00);
    expect(copagoTag(before)?.[0]).toBe("owed");
    expect(owesCopago({ row: before })).toBe(true);

    const after = withCopagoPayer(before, { updatedAt: new Date("2026-11-12T13:01:00.000Z"), copagoCents: 0 });
    expect(after.updatedAt).toBe("2026-11-12T13:01:00.000Z");
    expect(after.copagoCents).toBe(0);
    // El estado del cobro NO cambia: sigue UNPAID sin medio (no entró plata).
    expect(after.paymentStatus).toBe("UNPAID");
    expect(after.copagoPaymentMethod).toBeNull();
    expect(copagoOwedCents(after)).toBe(0);
    expect(copagoTag(after)).toBeNull();
    expect(owesCopago({ row: after })).toBe(false);
    expect(copagoCollectViewFor(after, true)).toEqual({ label: null, action: null });
    expect(loosePendingCents({ status: "COMPLETED", paymentStatus: "UNPAID", copagoCents: 0, onlineDepositCents: 0 })).toBe(0);
  });

  it("[F2-2] el override 0 manda en la escalera aunque la OS tenga copago (nivel 1 de `lib/copago.ts`, sin tocarlo)", () => {
    const base = {
      coverageOverride: null,
      hasCoverage: true,
      insurerCopago: 6_000_00,
      particularCopago: null,
      servicePriceCents: 20_000_00,
    };
    expect(resolveBookingCopagoCents({ ...base, bookingOverride: null })).toBe(6_000_00);
    expect(resolveBookingCopagoCents({ ...base, bookingOverride: 0 })).toBe(0);
  });
});

describe("[F2-3] reverso «Cobrar al paciente $X»", () => {
  it("[F2-3] con X > 0 el turno vuelve a deber X (si ocurrió); uno futuro no debe todavía pero el drawer dice «Por cobrar»", () => {
    const deferred = agendaRow({ copagoCents: 0 });
    expect(copagoPayerBlock("patient", f({ effectiveCopagoCents: 0 }))).toBeNull();
    const w = copagoPayerWrite({ to: "patient", amountCents: 2_500_00 });
    expect(w).toEqual({ copagoCents: 2_500_00 });
    const back = withCopagoPayer(deferred, { updatedAt: "2026-11-12T14:00:00.000Z", copagoCents: w.copagoCents });
    expect(copagoOwedCents(back)).toBe(2_500_00);
    expect(copagoTag(back)).toEqual(["owed", "Por cobrar", expect.stringContaining("2.500")]);
    expect(owesCopago({ row: back })).toBe(true);
    expect(copagoCollectViewFor(back, true)).toEqual({ label: "Por cobrar", action: "collect" });
    expect(loosePendingCents({ status: "COMPLETED", paymentStatus: "UNPAID", copagoCents: 2_500_00, onlineDepositCents: 0 })).toBe(2_500_00);
    const future = withCopagoPayer(agendaRow({ copagoCents: 0, status: "CONFIRMED", arrivedAt: null }), { updatedAt: back.updatedAt, copagoCents: 2_500_00 });
    expect(copagoOwedCents(future)).toBe(0);
    expect(copagoCollectViewFor(future, true)).toEqual({ label: "Por cobrar", action: "collect" });
  });

  it("[F2-3] el reverso solo sale de un copago en $0 (si no, se usa «Cobrar») y bloquea igual plan/cobrado/online", () => {
    expect(copagoPayerBlock("patient", f({ effectiveCopagoCents: 6_000_00 }))).toBe("notDeferred");
    expect(copagoPayerBlock("patient", f({ effectiveCopagoCents: 0, plan: true }))).toBe("plan");
    expect(copagoPayerBlock("patient", f({ effectiveCopagoCents: 0, paymentStatus: "PAID" }))).toBe("paid");
    expect(copagoPayerBlock("patient", f({ effectiveCopagoCents: 0, status: "NO_SHOW" }))).toBe("cancelled");
    expect(copagoPayerBlock("patient", f({ effectiveCopagoCents: 0, onlineDepositCents: 5 }))).toBe("online");
    // P3: con la OS ya confirmada se permite (es el caso «pagó menos»); con la política en false, no.
    expect(copagoPayerBlock("patient", f({ effectiveCopagoCents: 0, insurerPaid: true }))).toBeNull();
    expect(
      copagoPayerBlock("patient", f({ effectiveCopagoCents: 0, insurerPaid: true }), { requireInsurerFee: true, undeferAfterInsurerPaid: false })
    ).toBe("insurerPaid");
    // El reverso no exige cobertura: si la cambiaron después de diferir, igual hay que poder cobrarle al paciente.
    expect(copagoPayerBlock("patient", f({ effectiveCopagoCents: 0, coverage: { kind: "none" } }))).toBeNull();
  });

  it.each(INVALID_INPUTS.map((x) => [x] as const))("[F2-3] el zod rechaza %j", (input) => {
    expect(CopagoPayerInputSchema.safeParse(input).success).toBe(false);
  });

  it("[F2-3] el zod acepta los dos sentidos en centavos Int, hasta el mismo tope que el alta del turno", () => {
    expect(CopagoPayerInputSchema.parse({ to: "insurer" })).toEqual({ to: "insurer" });
    expect(CopagoPayerInputSchema.parse({ to: "patient", amountCents: 1 })).toEqual({ to: "patient", amountCents: 1 });
    expect(CopagoPayerInputSchema.parse({ to: "patient", amountCents: COPAGO_PAYER_MAX_CENTS }).to).toBe("patient");
    expect(COPAGO_PAYER_MAX_CENTS).toBe(100_000_00);
  });

  it("[F2-3] la clave de idempotencia es un UUID", () => {
    expect(CopagoPayerKeySchema.safeParse("6f1c2a2e-6a8e-4c43-9b0e-3a4d1d7f9e10").success).toBe(true);
    expect(CopagoPayerKeySchema.safeParse("doble-clic").success).toBe(false);
  });
});
