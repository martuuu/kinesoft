/**
 * CF5-UIB (§32, MON-W3; D-CF5-9 «avisar y anular») · lógica pura del aviso previo al bloquear con reservas online que
 * se están pagando (`lib/payment-holds-confirm.ts`) y los dos flujos de excepciones (guardar y borrar) con las
 * dependencias inyectadas. Se prueba el símbolo real; se mockean solo las actions (la red).
 * TZ=UTC: las horas tienen que salir en hora AR igual.
 */
import { describe, expect, it, vi } from "vitest";
import {
  HOLDS_COPY,
  PAYMENT_HOLD_LABEL,
  confirmPaymentHolds,
  dayLockHoldsNote,
  holdLines,
  holdPromptOf,
  holdPromptText,
  holdsDoneToast,
  isHoldConfirm,
  type HoldConfirmResult,
} from "@/lib/payment-holds-confirm";

// 13:00Z = 10:00 AR; 14:30Z = 11:30 AR.
const holdsResult = (over: Partial<HoldConfirmResult["paymentHolds"]> = {}): HoldConfirmResult => ({
  ok: false,
  error: `${HOLDS_COPY.warn(1)} ${HOLDS_COPY.inFlight(1)}`,
  needsHoldConfirm: true,
  paymentHolds: {
    count: 2,
    inFlight: 1,
    bookings: [
      { id: "h2", scheduledFor: "2027-03-09T14:30:00.000Z", paymentHold: "in-flight", patientName: "Pedro" },
      { id: "h1", scheduledFor: "2027-03-09T13:00:00.000Z", paymentHold: "cancellable", patientName: " Juana " },
    ],
    ...over,
  },
});

describe("[CF5-UIB1] filas y aviso", () => {
  it("rótulos literales del pedido (canal de texto, no solo color)", () => {
    expect(PAYMENT_HOLD_LABEL.cancellable).toBe("Pagándose online · se anula");
    expect(PAYMENT_HOLD_LABEL["in-flight"]).toBe("Pago en proceso · no se puede anular");
  });

  it("filas por hora AR (TZ=UTC), paciente recortado, `kind` de excepciones o `paymentHold` de bloqueos", () => {
    expect(holdLines(holdsResult().paymentHolds.bookings)).toEqual([
      { id: "h1", when: "10:00", patient: "Juana", kind: "cancellable", label: "Pagándose online · se anula" },
      { id: "h2", when: "11:30", patient: "Pedro", kind: "in-flight", label: "Pago en proceso · no se puede anular" },
    ]);
    // `ExceptionPaymentHold` (sin datos del paciente).
    expect(holdLines([{ id: "e1", scheduledFor: "2027-03-09T13:00:00.000Z", kind: "in-flight" }])).toEqual([
      { id: "e1", when: "10:00", patient: null, kind: "in-flight", label: "Pago en proceso · no se puede anular" },
    ]);
  });

  it("varios días AR: el día adelante; medianoche AR = 00:00 (no 24:00)", () => {
    const lines = holdLines([
      { id: "a", scheduledFor: "2027-03-10T03:00:00.000Z", paymentHold: "cancellable" },
      { id: "b", scheduledFor: "2027-03-09T13:00:00.000Z", paymentHold: "cancellable" },
    ]);
    expect(lines.map((l) => l.when)).toEqual(["mar 09/03 · 10:00", "mié 10/03 · 00:00"]);
  });

  it("prompt: título singular/plural, copy del server tal cual y lo que quedó fuera del detalle", () => {
    const p = holdPromptOf(holdsResult({ count: 5 }));
    expect(p.title).toBe("Hay 5 reservas online pagándose");
    expect(p.message).toBe(`${HOLDS_COPY.warn(1)} ${HOLDS_COPY.inFlight(1)}`);
    expect(p.overflow).toBe(3);
    expect(holdPromptOf(holdsResult({ count: 1, inFlight: 0, bookings: [] })).title).toBe("Hay 1 reserva online pagándose");
  });

  it("texto plano para el `useConfirm` de borrar: copy + horas con su estado", () => {
    expect(holdPromptText(holdPromptOf(holdsResult()))).toBe(
      `${HOLDS_COPY.warn(1)} ${HOLDS_COPY.inFlight(1)} Horarios: 10:00 (se anula), 11:30 (pago en proceso).`
    );
    expect(holdPromptText(holdPromptOf(holdsResult({ count: 3 })))).toMatch(/y 1 más\.$/);
  });

  it("`isHoldConfirm` solo con `needsHoldConfirm: true` (un error común no abre el aviso)", () => {
    expect(isHoldConfirm(holdsResult())).toBe(true);
    expect(isHoldConfirm({ ok: false, error: "Datos inválidos" })).toBe(false);
    expect(isHoldConfirm({ ok: true, data: {} })).toBe(false);
    expect(isHoldConfirm(null)).toBe(false);
  });
});

describe("[CF5-UIB2] toast del resultado", () => {
  it("`HOLDS_COPY.done(n)` solo si se anuló alguna", () => {
    expect(holdsDoneToast({ cancelled: 1, inFlight: 0 })).toBe("Se anuló 1 reserva online que se estaba pagando.");
    expect(holdsDoneToast({ cancelled: 2, inFlight: 1 })).toBe("Se anularon 2 reservas online que se estaban pagando.");
    expect(holdsDoneToast({ cancelled: 0, inFlight: 1 })).toBeNull();
    expect(holdsDoneToast(undefined)).toBeNull();
  });
});

describe("[CF5-UIB3] confirmación en dos pasos (`confirmPaymentHolds`)", () => {
  it("sin reservas: una sola llamada con `false`, sin aviso", async () => {
    const send = vi.fn(async (_c: boolean) => ({ ok: true as const, data: { id: "x" } }));
    const ask = vi.fn(async () => true);
    expect(await confirmPaymentHolds(send, ask)).toEqual({ ok: true, data: { id: "x" } });
    expect(send.mock.calls).toEqual([[false]]);
    expect(ask).not.toHaveBeenCalled();
  });

  it("«Volver»: no escribe nada más (solo la primera llamada, que tampoco escribió) y devuelve null", async () => {
    const send = vi.fn(async (_c: boolean) => holdsResult());
    const ask = vi.fn(async (_p: unknown) => false);
    expect(await confirmPaymentHolds(send, ask)).toBeNull();
    expect(send.mock.calls).toEqual([[false]]);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0][0]).toMatchObject({ title: "Hay 2 reservas online pagándose", inFlight: 1 });
  });

  it("«Bloquear igual»: reenvía con `true` y devuelve lo del segundo envío", async () => {
    const done = { ok: true as const, data: { paymentHolds: { cancelled: 1, inFlight: 1 } } };
    const send = vi.fn(async (c: boolean) => (c ? done : holdsResult()));
    expect(await confirmPaymentHolds(send, async () => true)).toBe(done);
    expect(send.mock.calls).toEqual([[false], [true]]);
  });

  it("un error común (zod, permisos) no abre el aviso: vuelve tal cual", async () => {
    const err = { ok: false as const, error: "Elegí una fecha." };
    const ask = vi.fn(async () => true);
    expect(await confirmPaymentHolds(async () => err, ask)).toBe(err);
    expect(ask).not.toHaveBeenCalled();
  });
});

describe("[CF5-UIB4] candado del día: nota previa", () => {
  it("anulables + en curso, mismo copy que los otros caminos; sin reservas, null", () => {
    expect(
      dayLockHoldsNote([{ paymentHold: "cancellable" }, { paymentHold: "cancellable" }, { paymentHold: "in-flight" }, { paymentHold: null }])
    ).toBe(`${HOLDS_COPY.warn(2)} ${HOLDS_COPY.inFlight(1)}`);
    expect(dayLockHoldsNote([{ paymentHold: "in-flight" }])).toBe(HOLDS_COPY.inFlight(1));
    expect(dayLockHoldsNote([{ paymentHold: null }])).toBeNull();
    expect(dayLockHoldsNote([])).toBeNull();
  });
});
