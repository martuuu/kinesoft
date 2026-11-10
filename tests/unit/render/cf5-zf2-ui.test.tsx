/**
 * [CF5-ZF2] Correcciones de UI del revisor ZB (cierre de CF5a; `wip-20/cf5-zb.md`).
 *
 * Render real sin jsdom (como el resto de `tests/unit/render`: `renderToStaticMarkup`, sin efectos). Lo que pasa en el
 * navegador (Esc, foco) vive en funciones puras exportadas que se prueban con objetos falsos.
 *
 * - ZB-1: el reintegro con la cuenta del consultorio pide la 2FA; sin `<StepUpProvider>` arriba, `useStepUpAction()`
 *   caía al fallback y el modal no se abría nunca. Se mockea SOLO el provider (con un contexto propio) para afirmar que
 *   el hook de las tres superficies corre DEBAJO de él. El resto es el componente real.
 * - ZB-2: pila de drawers (`drawerOwnsEscape`).
 * - ZB-5: el aviso de reservas en pasarela enfoca «Volver» al montar (`focusHoldsBack`).
 * - ZB-6: los links de Configuración llevan el foco a la sección o a la pestaña activa.
 * - ZB-9: cancelar la 2FA es `cancelled` (sin feedback), no un error.
 */
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement, ReactNode } from "react";

const { proxy, stepUp } = vi.hoisted(() => ({
  proxy: () =>
    new Proxy(
      {},
      {
        get: (_t: object, k: string | symbol) =>
          k === "__esModule" ? true : k === "then" ? undefined : async () => ({ ok: true, data: [] }),
      }
    ),
  /** Una entrada por llamada a `useStepUpAction()`: true = estaba debajo de un `StepUpProvider`. */
  stepUp: { calls: [] as boolean[] },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/lib/bookings", () => proxy());
vi.mock("@/lib/payment-links", () => proxy());
vi.mock("@/lib/online-charges-read", () => proxy());
vi.mock("@/lib/online-charge-actions", () => proxy());
vi.mock("@/components/account/step-up-modal", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/account/step-up-modal")>();
  const React = await import("react");
  const Inside = React.createContext(false);
  return {
    ...actual,
    StepUpProvider: ({ children }: { children: ReactNode }) =>
      React.createElement(Inside.Provider, { value: true }, React.createElement("div", { "data-step-up-provider": "" }, children)),
    useStepUpAction: () => {
      stepUp.calls.push(React.useContext(Inside));
      return async <T,>(fn: () => Promise<T>) => fn();
    },
  };
});

import { CobrosClient } from "@/components/cobros/cobros-client";
import { BookingMoneySection } from "@/components/payments/booking-money-section";
import { FacturacionView } from "@/components/patients/profile/views/facturacion-view";
import { ToastProvider } from "@/components/ui/toast";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { drawerHandlesEscape, drawerOwnsEscape } from "@/components/ui/drawer";
import { focusHoldsBack, PaymentHoldsWarning } from "@/components/schedule/payment-holds-warning";
import { holdPromptOf, type HoldConfirmResult } from "@/lib/payment-holds-confirm";
import { HOLDS_COPY } from "@/lib/online-payments-copy";
import {
  ACTIVE_CONFIG_TAB_SELECTORS,
  focusActiveConfigTab,
  focusConfigTarget,
  type FocusableLike,
} from "@/components/configuracion/config-tab-nav";
import { withStepUp } from "@/hooks/use-save-action";
import { STEP_UP_CANCELLED, STEP_UP_SETUP_REQUIRED, type RunStepUpAction } from "@/components/account/step-up-modal";
import { createSaveGate, runSave, type Saveable } from "@/lib/save-action-core";
import { cobrosPeriodOptions, parseCobrosFilters } from "@/lib/cobros-view";

const wrap = (el: ReactElement) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>{el}</ConfirmProvider>
    </ToastProvider>
  );

/** Renderiza y devuelve las llamadas a `useStepUpAction()` de ESE render. */
function stepUpCallsOf(el: ReactElement): { html: string; calls: boolean[] } {
  stepUp.calls = [];
  const html = wrap(el);
  return { html, calls: [...stepUp.calls] };
}

describe("[CF5-ZF2-1] ZB-1 · las tres superficies del reintegro montan `StepUpProvider`", () => {
  it("/cobros: el hook del reintegro corre debajo del provider", () => {
    const { html, calls } = stepUpCallsOf(
      <CobrosClient
        filters={parseCobrosFilters({})}
        initial={{ rows: [], summary: { paidCents: 0, liveCount: 0, liveCents: 0 }, nextCursor: null }}
        initialError={null}
        practitioners={null}
        periodOptions={cobrosPeriodOptions(new Date("2026-11-10T15:00:00.000Z"))}
      />
    );
    expect(html.startsWith("<div data-step-up-provider")).toBe(true);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every(Boolean)).toBe(true);
  });

  it("sección de plata del drawer del turno: ídem", () => {
    const { html, calls } = stepUpCallsOf(
      <BookingMoneySection
        booking={{
          id: "b1",
          patientId: "pt1",
          patientName: "Juana Gómez",
          practitionerId: "p1",
          practitionerName: "Ana Pérez",
          startsAt: "2026-10-05T12:00:00.000Z",
          status: "CONFIRMED",
          paymentStatus: "UNPAID",
          copagoCents: 2_000_000,
          onlineDepositCents: 0,
          paidOnline: false,
        }}
        canCollect
      />
    );
    expect(html.startsWith("<div data-step-up-provider")).toBe(true);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every(Boolean)).toBe(true);
  });

  it("Facturación del paciente: ídem (cubre también los links de pago y los comprobantes, que van adentro)", () => {
    const { html, calls } = stepUpCallsOf(<FacturacionView bookings={[]} loading={false} patchBooking={() => {}} />);
    expect(html.startsWith("<div data-step-up-provider")).toBe(true);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every(Boolean)).toBe(true);
  });
});

describe("[CF5-ZF2-2] ZB-2 · Esc solo cierra el drawer de arriba", () => {
  it("con el de imputar abierto sobre el del turno, el Esc es del de imputar; al cerrarse, vuelve al del turno", () => {
    const stack = [1, 2]; // 1 = drawer del turno, 2 = «Imputar el pago a otro turno» (abierto después)
    expect(drawerOwnsEscape(stack, 2)).toBe(true);
    expect(drawerOwnsEscape(stack, 1)).toBe(false);
    expect(drawerOwnsEscape([1], 1)).toBe(true);
    expect(drawerOwnsEscape([], 1)).toBe(false);
  });

  it("el de arriba marca el Esc como consumido: cualquier otro que respete `defaultPrevented` no lo procesa", () => {
    expect(drawerHandlesEscape({ key: "Escape", defaultPrevented: true })).toBe(false);
    expect(drawerHandlesEscape({ key: "Escape", defaultPrevented: false })).toBe(true);
  });
});

describe("[CF5-ZF2-5] ZB-5 · el aviso de reservas en pasarela enfoca «Volver» al montar", () => {
  const holds: HoldConfirmResult = {
    ok: false,
    error: HOLDS_COPY.warn(1),
    needsHoldConfirm: true,
    paymentHolds: {
      count: 1,
      inFlight: 0,
      bookings: [{ id: "h1", scheduledFor: "2027-03-09T13:00:00.000Z", paymentHold: "cancellable", patientName: "Juana" }],
    },
  };

  it("«Volver» lleva la marca que busca el foco y la sección es enfocable sin sumar una parada de Tab", () => {
    const html = renderToStaticMarkup(<PaymentHoldsWarning prompt={holdPromptOf(holds)} onConfirm={() => {}} onBack={() => {}} />);
    expect(html).toMatch(/<button[^>]*data-holds-back=""[^>]*>Volver<\/button>/);
    expect(html).toMatch(/<section[^>]*tabindex="-1"/);
  });

  it("enfoca «Volver»; sin él, la sección; sin sección, nada", () => {
    const back = { focus: vi.fn() };
    const section = { focus: vi.fn(), querySelector: vi.fn(() => back) };
    expect(focusHoldsBack(section as unknown as HTMLElement)).toBe(true);
    expect(section.querySelector).toHaveBeenCalledWith("[data-holds-back]");
    expect(back.focus).toHaveBeenCalledTimes(1);
    expect(section.focus).not.toHaveBeenCalled();

    const bare = { focus: vi.fn(), querySelector: vi.fn(() => null) };
    expect(focusHoldsBack(bare as unknown as HTMLElement)).toBe(false);
    expect(bare.focus).toHaveBeenCalledTimes(1);
    expect(focusHoldsBack(null)).toBe(false);
  });
});

function fakeEl(o: { tabindex?: string; visible?: boolean } = {}) {
  const attrs = new Map<string, string>(o.tabindex !== undefined ? [["tabindex", o.tabindex]] : []);
  const el: FocusableLike & { focused: FocusOptions[]; attrs: Map<string, string> } = {
    attrs,
    focused: [],
    hasAttribute: (n) => attrs.has(n),
    setAttribute: (n, v) => void attrs.set(n, v),
    focus: (opts) => void el.focused.push(opts ?? {}),
    getClientRects: () => ({ length: o.visible === false ? 0 : 1 }),
  };
  return el;
}

describe("[CF5-ZF2-6] ZB-6 · un link de Configuración lleva el foco al destino", () => {
  it("con sección: la sección queda enfocable (`tabindex=-1`) y recibe el foco sin otro salto de scroll", () => {
    const sec = fakeEl();
    focusConfigTarget(sec);
    expect(sec.attrs.get("tabindex")).toBe("-1");
    expect(sec.focused).toEqual([{ preventScroll: true }]);
    // Un tabindex propio no se pisa.
    const input = fakeEl({ tabindex: "0" });
    focusConfigTarget(input);
    expect(input.attrs.get("tabindex")).toBe("0");
  });

  it("sin sección: la vista va arriba y el foco a la pestaña activa; en el celular (barra oculta), al `select`", () => {
    const tab = fakeEl();
    const select = fakeEl();
    const scroll = vi.fn();
    const root = (map: Record<string, FocusableLike | null>) => ({ querySelector: (s: string) => map[s] ?? null });
    const [TAB, SELECT] = ACTIVE_CONFIG_TAB_SELECTORS;

    expect(focusActiveConfigTab(root({ [TAB]: tab, [SELECT]: select }), scroll)).toBe(true);
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(tab.focused).toHaveLength(1);
    expect(select.focused).toHaveLength(0);

    const hiddenTab = fakeEl({ visible: false });
    expect(focusActiveConfigTab(root({ [TAB]: hiddenTab, [SELECT]: select }))).toBe(true);
    expect(hiddenTab.focused).toHaveLength(0);
    expect(select.focused).toHaveLength(1);

    expect(focusActiveConfigTab(root({}))).toBe(false);
  });
});

describe("[CF5-ZF2-9] ZB-9 · cancelar la verificación en dos pasos no es un error", () => {
  const effects = () => {
    const out = { toasts: [] as string[], inline: [] as (string | null)[] };
    return {
      out,
      fx: {
        toast: { success: (t: string) => void out.toasts.push(`ok:${t}`), error: (t: string) => void out.toasts.push(`error:${t}`) },
        setInline: (m: string | null) => void out.inline.push(m),
        report: () => {},
      },
    };
  };
  const action = async (): Promise<Saveable<null>> => ({ ok: true, data: null });

  it("cancelar el modal → `cancelled`, sin toast de error", async () => {
    const cancelStepUp = (async () => ({ ok: false, error: STEP_UP_CANCELLED })) as unknown as RunStepUpAction;
    const { out, fx } = effects();
    const r = await runSave(createSaveGate(), withStepUp(cancelStepUp, action), { errorTitle: "No se hizo el reintegro" }, fx);
    expect(r).toEqual({ kind: "cancelled" });
    expect(out.toasts).toEqual([]);
  });

  it("los otros fallos del step-up (falta activar la 2FA) sí se muestran", async () => {
    const setupStepUp = (async () => ({ ok: false, error: STEP_UP_SETUP_REQUIRED })) as unknown as RunStepUpAction;
    const { out, fx } = effects();
    const r = await runSave(createSaveGate(), withStepUp(setupStepUp, action), { errorTitle: "No se hizo el reintegro" }, fx);
    expect(r).toMatchObject({ kind: "rejected", error: STEP_UP_SETUP_REQUIRED });
    expect(out.toasts).toEqual(["error:No se hizo el reintegro"]);
  });

  it("verificado: pasa el resultado de la action", async () => {
    const passStepUp: RunStepUpAction = async (fn) => fn();
    const { fx } = effects();
    expect(await runSave(createSaveGate(), withStepUp(passStepUp, action), {}, fx)).toEqual({ kind: "ok", data: null });
  });
});
