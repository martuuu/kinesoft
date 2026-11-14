/**
 * CF5-UIB (§32, MON-W3; D-CF5-9) · render del aviso previo al bloquear con reservas online pagándose, las filas
 * marcadas del candado del día y los flujos de excepciones (guardar y borrar) con el símbolo real del editor.
 * `renderToStaticMarkup` en node (sin DOM ni clics): los flujos se prueban con las dependencias inyectadas.
 */
import { describe, expect, it, vi } from "vitest";
// `useSaveAction` → `step-up-modal` → `lib/two-factor` → `lib/session.ts` (usa `cache` de React, solo server).
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T,>(fn: T) => fn };
});
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("@/lib/time-blocks", () => ({
  createTimeBlock: vi.fn(),
  previewDayLock: async () => null,
  applyDayLock: async () => null,
  removeDayLock: async () => null,
  dayLockGroupSpans: async () => ({ ok: true, data: [] }),
}));
vi.mock("@/lib/practitioner-schedule", () => ({
  archiveException: vi.fn(),
  upsertException: vi.fn(),
  listExceptions: vi.fn(),
  getPractitionerSchedule: vi.fn(),
}));
import { renderToStaticMarkup } from "react-dom/server";
import { PaymentHoldsWarning } from "@/components/schedule/payment-holds-warning";
import { DayLockAffectedList, PaymentHoldChip } from "@/components/agenda/day-lock/day-lock-dialog";
import { BlockMode } from "@/components/agenda/booking-modal/block-mode";
import {
  archiveExceptionWithHolds,
  exceptionToast,
  holdsConfirmOptions,
  upsertExceptionWithHolds,
} from "@/components/configuracion/panels/practitioners/exceptions-editor";
import { ToastProvider } from "@/components/ui/toast";
import { HOLDS_COPY, holdPromptOf, type HoldConfirmResult } from "@/lib/payment-holds-confirm";
import type { DayLockAffected } from "@/lib/time-blocks-schemas";

const holds: HoldConfirmResult = {
  ok: false,
  error: `${HOLDS_COPY.warn(1)} ${HOLDS_COPY.inFlight(1)}`,
  needsHoldConfirm: true,
  paymentHolds: {
    count: 2,
    inFlight: 1,
    bookings: [
      { id: "h1", scheduledFor: "2027-03-09T13:00:00.000Z", paymentHold: "cancellable", patientName: "Juana" },
      { id: "h2", scheduledFor: "2027-03-09T14:30:00.000Z", paymentHold: "in-flight", patientName: "Pedro" },
    ],
  },
};

describe("[CF5-UIB5] aviso previo (`PaymentHoldsWarning`)", () => {
  it("título, copy del server, una fila por reserva con su chip de texto y los dos botones", () => {
    const html = renderToStaticMarkup(
      <PaymentHoldsWarning prompt={holdPromptOf(holds)} onConfirm={() => {}} onBack={() => {}} />
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("Hay 2 reservas online pagándose");
    expect(html).toContain(HOLDS_COPY.warn(1));
    const rows = html.split("<li").slice(1);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('data-hold-kind="cancellable"');
    expect(rows[0]).toContain("10:00");
    expect(rows[0]).toContain("Juana");
    expect(rows[0]).toContain("Pagándose online · se anula");
    expect(rows[1]).toContain("11:30");
    expect(rows[1]).toContain("Pago en proceso · no se puede anular");
    expect(html).toContain(">Volver<");
    expect(html).toContain(">Bloquear igual<");
    expect(html).not.toContain("aria-busy");
  });

  it("tras «Bloquear igual»: el botón dice «Bloqueando…» con `aria-busy` y «Volver» queda deshabilitado", () => {
    const html = renderToStaticMarkup(
      <PaymentHoldsWarning prompt={holdPromptOf(holds)} onConfirm={() => {}} onBack={() => {}} confirming />
    );
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("Bloqueando…");
    expect(html).not.toContain(">Bloquear igual<");
  });

  it("lo que no entra en el detalle se cuenta", () => {
    const html = renderToStaticMarkup(
      <PaymentHoldsWarning
        prompt={holdPromptOf({ ...holds, paymentHolds: { ...holds.paymentHolds, count: 4 } })}
        onConfirm={() => {}}
        onBack={() => {}}
      />
    );
    expect(html).toContain("y 2 reservas más.");
  });
});

describe("[CF5-UIB6] candado del día: filas marcadas", () => {
  const row = (id: string, paymentHold: DayLockAffected["paymentHold"]): DayLockAffected => ({
    id,
    practitionerId: "p1",
    scheduledFor: "2027-03-09T13:00:00.000Z",
    durationMin: 45,
    patientName: "Paciente",
    status: "PENDING",
    hasPayment: false,
    inPlan: false,
    paymentHold,
  });

  it("las reservas en pasarela llevan su chip de texto; un turno común no", () => {
    const html = renderToStaticMarkup(
      <DayLockAffectedList
        affected={[row("a", "cancellable"), row("b", "in-flight"), row("c", null)]}
        practitioners={[{ id: "p1", name: "Ana" }]}
        planesEnabled={false}
      />
    );
    const rows = html.split("<li").slice(1);
    expect(rows[0]).toContain('data-testid="day-lock-hold-chip"');
    expect(rows[0]).toContain("Pagándose online · se anula");
    expect(rows[1]).toContain("Pago en proceso · no se puede anular");
    expect(rows[2]).not.toContain("day-lock-hold-chip");
  });

  it("el chip explica el porqué en el `title`", () => {
    const html = renderToStaticMarkup(<PaymentHoldChip kind="in-flight" />);
    expect(html).toMatch(/title="[^"]*no se puede anular/);
  });
});

describe("[CF5-UIB7] «Bloquear horario» del modal", () => {
  it("avisa en el formulario que las reservas online pagándose se avisan antes", () => {
    const html = renderToStaticMarkup(
      <ToastProvider>
        <BlockMode practitionerId="p1" startIso="2027-03-09T13:00:00.000Z" onDone={() => {}} onCancel={() => {}} canBlockAll={false} />
      </ToastProvider>
    );
    expect(html).toContain("Si hay reservas online");
    expect(html).toContain("Bloquear horario");
    expect(html).not.toContain("payment-holds-warning");
  });
});

describe("[CF5-UIB8] excepciones: aviso en dos pasos al guardar y al archivar (BC4: antes borrar)", () => {
  it("archivar · «Volver» en el segundo confirm: una sola llamada (con `false`), no se escribe nada", async () => {
    const del = vi.fn(async (_id: string, _o: { cancelPaymentHolds: boolean }) => holds);
    const confirm = vi.fn(async () => false);
    expect(await archiveExceptionWithHolds("e1", { archive: del, confirm })).toBeNull();
    expect(del.mock.calls).toEqual([["e1", { cancelPaymentHolds: false }]]);
    expect(confirm).toHaveBeenCalledWith({
      title: "Hay 2 reservas online pagándose",
      message: `${holds.error} Horarios: 10:00 (se anula), 11:30 (pago en proceso).`,
      // CF5-ZF2 (ZB-13): el botón dice lo que hace el usuario (BC4 ARC-U-CONF: archivar; antes «Borrar igual»).
      confirmLabel: "Archivar igual",
      cancelLabel: "Volver",
      tone: "danger",
    });
  });

  it("archivar · «Archivar igual»: reenvía con `true`", async () => {
    const ok = { ok: true as const, data: { paymentHolds: { cancelled: 1, inFlight: 1 } } };
    const del = vi.fn(async (_id: string, o: { cancelPaymentHolds: boolean }) => (o.cancelPaymentHolds ? ok : holds));
    expect(await archiveExceptionWithHolds("e1", { archive: del, confirm: async () => true })).toBe(ok);
    expect(del.mock.calls.map((c) => c[1])).toEqual([{ cancelPaymentHolds: false }, { cancelPaymentHolds: true }]);
  });

  it("archivar sin reservas (o la del consultorio): sin segundo confirm", async () => {
    const confirm = vi.fn(async () => true);
    const del = vi.fn(async () => ({ ok: true as const, data: { paymentHolds: { cancelled: 0, inFlight: 0 } } }));
    await archiveExceptionWithHolds("e1", { archive: del, confirm });
    expect(confirm).not.toHaveBeenCalled();
    expect(del).toHaveBeenCalledTimes(1);
  });

  it("guardar · el MISMO payload, primero con `false` y, confirmado, con `true`; «Volver» no reenvía", async () => {
    const payload = { practitionerId: "p1", date: "2027-03-09", kind: "CLOSED" as const, ranges: null, reason: "Feriado" };
    const upsert = vi.fn(async (raw: typeof payload & { cancelPaymentHolds: boolean }) =>
      raw.cancelPaymentHolds ? { ok: true as const, data: { id: "x", paymentHolds: { cancelled: 1, inFlight: 0 } } } : holds
    );
    const out = await upsertExceptionWithHolds(payload, { upsert, ask: async () => true });
    expect(out).toMatchObject({ ok: true });
    expect(upsert.mock.calls).toEqual([[{ ...payload, cancelPaymentHolds: false }], [{ ...payload, cancelPaymentHolds: true }]]);

    upsert.mockClear();
    const ask = vi.fn(async (_p: unknown) => false);
    expect(await upsertExceptionWithHolds(payload, { upsert, ask })).toBeNull();
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0][0]).toMatchObject({ title: "Hay 2 reservas online pagándose" });
  });

  it("toast del resultado: título de siempre + `HOLDS_COPY.done` si se anuló alguna", () => {
    expect(exceptionToast("Excepción borrada", { paymentHolds: { cancelled: 1, inFlight: 0 } })).toEqual({
      title: "Excepción borrada",
      description: "Se anuló 1 reserva online que se estaba pagando.",
    });
    expect(exceptionToast("Excepción creada", { paymentHolds: { cancelled: 0, inFlight: 2 } })).toEqual({
      title: "Excepción creada",
    });
    expect(holdsConfirmOptions(holdPromptOf(holds)).confirmLabel).toBe("Archivar igual");
  });
});
