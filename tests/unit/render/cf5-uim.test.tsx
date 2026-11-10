/**
 * [CF5-UIM] Imputar y reintegrar cobros online en la UI (CF5, `cf5-design-mon.md` §3.1 y §6 «UI»; D-CF5-2..8,
 * decisiones de Martin del 10-nov: imputación exacta y parcial, siempre al mismo profesional; reintegro por el dueño de
 * la cuenta).
 *
 * Render real (sin jsdom, como el resto de `tests/unit/render`: vitest corre React 18.3.1 estable con
 * `renderToStaticMarkup`, donde ni los efectos ni las transitions async corren). Por eso lo que pasa al tocar
 * «Imputar» / «Reintegrar» vive en funciones exportadas (`submitImputation`, `performRefund`) que se prueban con el
 * `runSave` REAL de `lib/save-action-core.ts` (el núcleo de `useSaveAction`). Se mockea solo la red (server actions).
 */
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";

const { proxy } = vi.hoisted(() => ({
  proxy: () =>
    new Proxy(
      {},
      {
        get: (_t: object, k: string | symbol) =>
          k === "__esModule" ? true : k === "then" ? undefined : async () => ({ ok: true, data: [] }),
      }
    ),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/lib/bookings", () => proxy());
vi.mock("@/lib/payment-links", () => proxy());
vi.mock("@/lib/online-charges-read", () => proxy());
vi.mock("@/lib/online-charge-actions", () => proxy());

import {
  IMPUTE_DRAWER_COPY,
  ImputeChargeBody,
  imputationFitLabel,
  imputeConfirmOptions,
  sortImputationTargets,
  submitImputation,
  type ImputeChargeBodyProps,
} from "@/components/payments/impute-charge-drawer";
import {
  REFUND_UI_COPY,
  RefundControl,
  performRefund,
  refundConfirmOptions,
  refundSuccessToast,
  refundTargetOf,
  type RefundTarget,
} from "@/components/payments/use-refund-charge";
import { ChargeReceiptsBody, PatientLinksBody, type ChargeMoneyHandlers } from "@/components/payments/patient-links-list";
import { BookingMoneyBody } from "@/components/payments/booking-money-section";
import {
  FACT_MONEY_COPY,
  FacturacionView,
  imputedTargetPatch,
  rowMoneyWanted,
} from "@/components/patients/profile/views/facturacion-view";
import { CobrosView, afterImpute, afterRefund, type CobrosViewProps } from "@/components/cobros/cobros-client";
import { ToastProvider } from "@/components/ui/toast";
import { ConfirmProvider, type ConfirmOptions } from "@/components/ui/confirm-dialog";
import { capabilitiesFor } from "@/lib/capabilities";
import { cobrosPeriodOptions, parseCobrosFilters } from "@/lib/cobros-view";
import { formatARS } from "@/lib/format";
import type { ImputationTargetView, ImputationTargetsView, ImputeActionResult } from "@/lib/online-charge-actions-types";
import { IMPUTE_COPY, REFUND_COPY } from "@/lib/online-payments-copy";
import type { OnlineChargeView } from "@/lib/online-payments-types";
import type { PatientBookingFull } from "@/lib/patients-types";
import { createSaveGate, runSave, type SaveOptions, type Saveable } from "@/lib/save-action-core";
import type { ActionResult } from "@/lib/validation";

// ── Fixtures ────────────────────────────────────────────────────────────────────────────────────────────────────────

let seq = 0;
function target(over: Partial<ImputationTargetView> = {}): ImputationTargetView {
  seq += 1;
  return {
    bookingId: `bk_t${seq}`,
    scheduledFor: "2026-10-20T13:00:00.000Z",
    whenLabel: "lun 20/10 a las 10:00",
    serviceName: "Kinesiología",
    status: "CONFIRMED",
    updatedAt: "2026-10-19T12:00:00.000Z",
    copagoCents: 1_000_000,
    depositCents: 0,
    remainingCents: 1_000_000,
    fit: "exact",
    afterCents: 0,
    inPlan: false,
    ...over,
  };
}

function targetsView(targets: ImputationTargetView[], over: Partial<ImputationTargetsView["charge"]> = {}): ImputationTargetsView {
  return {
    charge: {
      id: "oc_src",
      amountCents: 1_000_000,
      kind: "FULL",
      approvedAtLabel: "18/10/2026 09:30",
      practitionerName: "Ana Pérez",
      sourceLabel: "Turno del sáb 18/10 a las 09:00",
      ...over,
    },
    targets,
    truncated: false,
  };
}

const RECEIPT: NonNullable<OnlineChargeView["receipt"]> = {
  operationId: "123456789",
  approvedAt: "2026-10-18T12:30:00.000Z",
  approvedAtLabel: "18/10/2026 09:30",
  paidAmountCents: 1_000_000,
  methodLabel: "Visa",
  statusLabel: "Aprobado",
  refundedAt: null,
  paymentMethodId: "visa",
  paymentTypeId: "credit_card",
  installments: 1,
  mpStatus: "approved",
  account: { kind: "PRACTITIONER", practitionerName: "Ana Pérez" },
};

function charge(over: Partial<OnlineChargeView> = {}): OnlineChargeView {
  seq += 1;
  return {
    id: `oc_${seq}`,
    origin: "TURNERO",
    kind: "FULL",
    status: "PAID",
    statusLabel: "Pagado",
    amountCents: 1_000_000,
    concept: null,
    createdAt: "2026-10-18T12:00:00.000Z",
    expiresAt: "2026-10-18T12:15:00.000Z",
    practitionerName: "Ana Pérez",
    accountKind: "PRACTITIONER",
    receipt: RECEIPT,
    link: null,
    notices: [],
    imputation: null,
    actions: { impute: true, refund: { kind: "allowed", stepUp: false }, refundPending: false },
    ...over,
  };
}

let bseq = 0;
function booking(over: Partial<PatientBookingFull> = {}): PatientBookingFull {
  bseq += 1;
  return {
    id: `bk_${bseq}`,
    tenantId: "t1",
    patientId: "pat_1",
    serviceId: "svc_1",
    practitionerId: "pr_1",
    practitionerName: "Ana Pérez",
    status: "COMPLETED",
    paymentStatus: "UNPAID",
    copagoPaymentMethod: null,
    copagoCollectedById: null,
    onlineDepositCents: 0,
    insurerPaidAt: null,
    durationMin: 45,
    programId: null,
    sessionId: null,
    serviceName: "Kinesiología",
    obraSocial: "Particular",
    copagoCents: 1_000_000,
    osAmountCents: 0,
    refundedDepositAfterCollectCents: 0,
    updatedAt: new Date("2026-10-01T12:00:00Z"),
    scheduledFor: new Date("2026-10-01T13:00:00Z"),
    title: null,
    notes: null,
    idempotencyKey: `idem_${bseq}`,
    ...over,
  } as unknown as PatientBookingFull;
}

const wrap = (el: ReactElement) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>{el}</ConfirmProvider>
    </ToastProvider>
  );
const noop = () => {};
const money: ChargeMoneyHandlers = { onImpute: noop, onRefund: noop, isRefunding: () => false };

/** El `run` de `useSaveAction` sin React: el `runSave` real, con los efectos anotados. */
function fakeRun(defaults: Partial<SaveOptions<unknown>> = {}) {
  const gate = createSaveGate();
  const fx = {
    toasts: [] as { tone: "success" | "error"; title: string; description?: string }[],
    inline: [] as (string | null)[],
    calls: [] as SaveOptions<unknown>[],
  };
  const run = <T,>(fn: () => Promise<Saveable<T> | null>, o: SaveOptions<T>) => {
    fx.calls.push(o as SaveOptions<unknown>);
    return runSave(gate, fn, { ...(defaults as SaveOptions<T>), ...o }, {
      toast: {
        success: (title: string, opts?: { description?: string }) => fx.toasts.push({ tone: "success", title, description: opts?.description }),
        error: (title: string, opts?: { description?: string }) => fx.toasts.push({ tone: "error", title, description: opts?.description }),
      },
      setInline: (m) => fx.inline.push(m),
      report: () => {},
    });
  };
  return { run, fx };
}

// ── Drawer de imputar ───────────────────────────────────────────────────────────────────────────────────────────────

function body(p: Partial<ImputeChargeBodyProps> = {}) {
  return renderToStaticMarkup(
    <ImputeChargeBody state={{ status: "loading" }} selectedId={null} onSelect={noop} error={null} busy={false} onRetry={noop} onRefundInstead={null} {...p} />
  );
}

describe("[CF5-UIM] drawer «Imputar el pago a otro turno»", () => {
  const exact = target({ bookingId: "bk_exact", fit: "exact", remainingCents: 1_000_000, afterCents: 0 });
  const partial = target({ bookingId: "bk_partial", fit: "partial", remainingCents: 1_200_000, afterCents: 200_000, depositCents: 300_000 });
  const excess = target({ bookingId: "bk_excess", fit: "excess", remainingCents: 400_000, afterCents: 600_000, status: "COMPLETED" });

  it("[CF5-UIM1] exacto primero, después parcial y al final el excedido; cada uno con su texto", () => {
    expect(sortImputationTargets([excess, partial, exact]).map((t) => t.bookingId)).toEqual(["bk_exact", "bk_partial", "bk_excess"]);
    const html = body({ state: { status: "ready", view: targetsView([excess, partial, exact]) } });
    const order = ["bk_exact", "bk_partial", "bk_excess"].map((id) => html.indexOf(`data-target="${id}"`));
    expect(order.every((i) => i > 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(html).toContain(IMPUTE_COPY.fitExact);
    expect(html).toContain(IMPUTE_COPY.fitPartial(formatARS(200_000)));
    expect(html).toContain(IMPUTE_COPY.fitExcess(formatARS(400_000)));
    expect(html).toContain(IMPUTE_COPY.lead(formatARS(1_000_000), "Ana Pérez"));
    expect(html).toContain(IMPUTE_DRAWER_COPY.owes(formatARS(1_200_000)));
    expect(html).toContain(IMPUTE_DRAWER_COPY.deposit(formatARS(300_000)));
    expect(html).toContain(IMPUTE_DRAWER_COPY.status.COMPLETED);
  });

  it("[CF5-UIM1] el excedido se ve pero no se puede elegir (radio deshabilitado); los otros sí", () => {
    const html = body({ state: { status: "ready", view: targetsView([exact, partial, excess]) } });
    const radioOf = (id: string) => html.split(`data-target="${id}"`)[1].split("/>")[0];
    expect(radioOf("bk_excess")).toContain("disabled");
    expect(radioOf("bk_exact")).not.toContain("disabled");
    expect(radioOf("bk_partial")).not.toContain("disabled");
    expect(imputationFitLabel(excess)).toBe(IMPUTE_COPY.fitExcess(formatARS(400_000)));
  });

  it("[CF5-UIM2] la confirmación dice qué pasa y que no se puede deshacer (exacto y parcial)", () => {
    const ex = imputeConfirmOptions(1_000_000, exact);
    expect(ex.title).toBe(IMPUTE_COPY.confirmTitle);
    expect(ex.confirmLabel).toBe(IMPUTE_COPY.confirmLabel);
    expect(ex.message).toBe(IMPUTE_COPY.confirmBody(formatARS(1_000_000), exact.whenLabel, null));
    expect(ex.message).toContain("El turno queda pagado.");
    expect(ex.message).toMatch(/No se puede deshacer\.$/);
    const pa = imputeConfirmOptions(1_000_000, partial);
    expect(pa.message).toContain(`Queda ${formatARS(200_000)} por cobrar.`);
    expect(pa.message).toMatch(/No se puede deshacer\.$/);
  });

  it("[CF5-UIM3] imputa con el `updatedAt` del turno elegido, avisa con toast y cierra", async () => {
    const { run, fx } = fakeRun({ errorTo: "inline" });
    const asked: ConfirmOptions[] = [];
    const impute = vi.fn(async (): Promise<ImputeActionResult> => ({
      ok: true,
      data: { imputedKind: "FULL", targetBookingId: "bk_exact", remainingCents: 0, cancelledLinks: 0, replay: false },
    }));
    const res = await submitImputation({
      chargeId: "oc_src",
      amountCents: 1_000_000,
      target: exact,
      confirm: async (o) => (asked.push(o), true),
      run,
      impute,
    });
    expect(res.next).toBe("close");
    expect(asked).toHaveLength(1);
    expect(impute).toHaveBeenCalledWith({ chargeId: "oc_src", targetBookingId: "bk_exact", expectedTargetUpdatedAt: exact.updatedAt });
    expect(fx.toasts).toEqual([{ tone: "success", title: IMPUTE_COPY.done(exact.whenLabel), description: undefined }]);
  });

  it("[CF5-UIM3] si el turno cambió (stale): el error queda en el drawer y la lista se recarga", async () => {
    const { run, fx } = fakeRun({ errorTo: "inline" });
    const res = await submitImputation({
      chargeId: "oc_src",
      amountCents: 1_000_000,
      target: partial,
      confirm: async () => true,
      run,
      impute: async () => ({ ok: false, error: IMPUTE_COPY.stale, stale: true }),
    });
    expect(res).toEqual({ next: "reload" });
    expect(fx.inline.at(-1)).toBe(IMPUTE_COPY.stale);
    expect(fx.toasts).toEqual([]);
  });

  it("[CF5-UIM3] otro rechazo queda inline sin recargar; cancelar la confirmación o un excedido no llaman al server", async () => {
    const { run, fx } = fakeRun({ errorTo: "inline" });
    const rejected = await submitImputation({
      chargeId: "oc_src",
      amountCents: 1_000_000,
      target: exact,
      confirm: async () => true,
      run,
      impute: async () => ({ ok: false, error: IMPUTE_COPY.notLive }),
    });
    expect(rejected).toEqual({ next: "stay" });
    expect(fx.inline.at(-1)).toBe(IMPUTE_COPY.notLive);

    const impute = vi.fn(async (): Promise<ImputeActionResult> => ({ ok: false, error: "x" }));
    expect(await submitImputation({ chargeId: "oc_src", amountCents: 1, target: exact, confirm: async () => false, run, impute })).toEqual({ next: "stay" });
    const confirm = vi.fn(async () => true);
    expect(await submitImputation({ chargeId: "oc_src", amountCents: 1, target: excess, confirm, run, impute })).toEqual({ next: "stay" });
    expect(confirm).not.toHaveBeenCalled();
    expect(impute).not.toHaveBeenCalled();
  });

  it("[CF5-UIM4] sin turnos: el texto vacío y la sugerencia de reintegrar (con botón solo si el viewer reintegra)", () => {
    const empty = { status: "ready" as const, view: targetsView([]) };
    const withRefund = body({ state: empty, onRefundInstead: noop });
    expect(withRefund).toContain(IMPUTE_COPY.empty);
    expect(withRefund).toContain(IMPUTE_DRAWER_COPY.emptyHint);
    expect(withRefund).toContain('data-impute="refund-instead"');
    const noRefund = body({ state: empty, onRefundInstead: null });
    expect(noRefund).toContain(IMPUTE_COPY.empty);
    // CF5-ZF2 (ZB-12): quien no puede reintegrar no recibe la orden «reintegralo»: se le dice quién lo hace y dónde.
    expect(noRefund).toContain(IMPUTE_DRAWER_COPY.emptyHintNoRefund);
    expect(noRefund).not.toContain("reintegralo");
    expect(noRefund).not.toContain('data-impute="refund-instead"');
  });

  it("[CF5-UIM4] cargando, error de lectura con «Reintentar» y error de la imputación inline", () => {
    expect(body()).toContain(IMPUTE_DRAWER_COPY.loading);
    const err = body({ state: { status: "error", error: IMPUTE_DRAWER_COPY.loadFailed } });
    expect(err).toContain(IMPUTE_DRAWER_COPY.loadFailed);
    expect(err).toContain(IMPUTE_DRAWER_COPY.retry);
    const inline = body({ state: { status: "ready", view: targetsView([exact]) }, error: IMPUTE_COPY.stale });
    expect(inline).toContain('data-impute="error"');
    expect(inline).toContain(IMPUTE_COPY.stale);
  });
});

// ── Reintegro ───────────────────────────────────────────────────────────────────────────────────────────────────────

function refundTarget(over: Partial<RefundTarget> = {}): RefundTarget {
  return {
    chargeId: "oc_r",
    amountCents: 1_000_000,
    permission: { kind: "allowed", stepUp: false },
    pending: false,
    ownerHint: null,
    imputedWarning: null,
    duplicateRefundFailed: false,
    ...over,
  };
}

describe("[CF5-UIM] reintegrar", () => {
  it("[CF5-UIM5] quien no es dueño de la cuenta ve el botón deshabilitado con quién lo reintegra", () => {
    const pro = refundTargetOf(charge({ actions: { impute: false, refund: { kind: "owner-only", owner: "practitioner" }, refundPending: false } }));
    const htmlPro = renderToStaticMarkup(<RefundControl target={pro} busy={false} onRefund={noop} />);
    expect(htmlPro).toContain('data-refund="owner-only"');
    expect(htmlPro).toMatch(/<button[^>]*disabled=""[^>]*>Reintegrar<\/button>/);
    expect(htmlPro).toContain(REFUND_COPY.ownerPractitioner("Ana Pérez"));
    expect(htmlPro).toMatch(/aria-describedby="([^"]+)"[\s\S]*id="\1"/);

    const clinic = refundTargetOf(
      charge({ accountKind: "CLINIC", actions: { impute: false, refund: { kind: "owner-only", owner: "clinic-owner" }, refundPending: false } })
    );
    expect(renderToStaticMarkup(<RefundControl target={clinic} busy={false} onRefund={noop} />)).toContain(REFUND_COPY.ownerClinic);
  });

  it("[CF5-UIM5] dueño: botón habilitado («Reintegrando…» en vuelo); en curso: el texto sin botón; sin permiso: nada", () => {
    const html = renderToStaticMarkup(<RefundControl target={refundTarget()} busy={false} onRefund={noop} />);
    expect(html).toContain('data-refund="allowed"');
    expect(html).not.toContain("disabled");
    const busy = renderToStaticMarkup(<RefundControl target={refundTarget()} busy onRefund={noop} />);
    expect(busy).toContain(REFUND_UI_COPY.busy);
    expect(busy).toContain('aria-busy="true"');
    const pending = renderToStaticMarkup(<RefundControl target={refundTarget({ pending: true })} busy={false} onRefund={noop} />);
    expect(pending).toContain(REFUND_UI_COPY.pending);
    expect(pending).not.toContain("<button");
    expect(renderToStaticMarkup(<RefundControl target={refundTarget({ permission: null })} busy={false} onRefund={noop} />)).toBe("");
  });

  it("[CF5-UIM6] cuenta del consultorio: el reintegro pasa por el step-up (`stepUp: true` en el `run`)", async () => {
    const { run, fx } = fakeRun();
    const refund = vi.fn(async (): Promise<ActionResult<{ state: "refunded" | "requested"; amountCents: number; imputedTargetReopened: boolean }>> => ({
      ok: true,
      data: { state: "refunded", amountCents: 1_000_000, imputedTargetReopened: false },
    }));
    const clinic = refundTargetOf(
      charge({ id: "oc_clinic", accountKind: "CLINIC", actions: { impute: false, refund: { kind: "allowed", stepUp: true }, refundPending: false } })
    );
    const out = await performRefund({ target: clinic, confirm: async () => true, run, refund });
    expect(out.kind).toBe("ok");
    expect(refund).toHaveBeenCalledWith({ chargeId: "oc_clinic" });
    expect(fx.calls[0]).toMatchObject({ stepUp: true, key: "refund:oc_clinic" });
    expect(fx.toasts[0]).toMatchObject({ tone: "success", title: REFUND_COPY.done(formatARS(1_000_000)) });

    const own = await performRefund({ target: refundTarget({ chargeId: "oc_own" }), confirm: async () => true, run, refund });
    expect(own.kind).toBe("ok");
    expect(fx.calls[1]).toMatchObject({ stepUp: false });
  });

  it("[CF5-UIM6] owner-only o en curso no confirman ni llaman; cancelar no llama; un rechazo va a toast", async () => {
    const { run, fx } = fakeRun();
    const refund = vi.fn(async () => ({ ok: false as const, error: REFUND_COPY.reauth }));
    const confirm = vi.fn(async () => true);
    expect((await performRefund({ target: refundTarget({ permission: { kind: "owner-only", owner: "practitioner" } }), confirm, run, refund })).kind).toBe(
      "skipped"
    );
    expect((await performRefund({ target: refundTarget({ pending: true }), confirm, run, refund })).kind).toBe("skipped");
    expect(confirm).not.toHaveBeenCalled();
    expect((await performRefund({ target: refundTarget(), confirm: async () => false, run, refund })).kind).toBe("cancelled");
    expect(refund).not.toHaveBeenCalled();
    const rej = await performRefund({ target: refundTarget(), confirm, run, refund });
    expect(rej).toEqual({ kind: "rejected", error: REFUND_COPY.reauth });
    expect(fx.toasts.at(-1)).toMatchObject({ tone: "error", title: REFUND_UI_COPY.errorTitle, description: REFUND_COPY.reauth });
  });

  it("[CF5-UIM7] la confirmación avisa si el pago está imputado (el turno vuelve a quedar por cobrar)", () => {
    const out = refundTargetOf(charge({ imputation: { direction: "out", bookingId: "bk_t", whenLabel: "lun 20/10 a las 10:00", kind: "FULL" } }));
    const o = refundConfirmOptions(out);
    expect(o.title).toBe(REFUND_COPY.confirmTitle(formatARS(1_000_000)));
    expect(o.tone).toBe("danger");
    expect(o.message).toContain(REFUND_COPY.imputedWarning("lun 20/10 a las 10:00"));
    expect(o.message).toMatch(new RegExp(`${REFUND_COPY.confirmBody.replace(/\./g, "\\.")}$`));
    const here = refundTargetOf(charge({ imputation: { direction: "in", fromBookingId: "bk_s", fromLabel: "Turno del sáb 18/10", kind: "DEPOSIT" } }));
    expect(refundConfirmOptions(here).message).toContain(REFUND_UI_COPY.imputedHereWarning);
    expect(refundConfirmOptions(refundTargetOf(charge())).message).toBe(REFUND_COPY.confirmBody);
  });

  it("[CF5-UIM7] hallazgo 20: con el reintegro automático del duplicado fallido, el aviso va PRIMERO y dice que devuelve este pago", () => {
    const dup = refundTargetOf(charge({ notices: ["duplicate", "refund-failed"] }));
    expect(dup.duplicateRefundFailed).toBe(true);
    const msg = refundConfirmOptions(dup).message ?? "";
    expect(msg.startsWith(REFUND_UI_COPY.duplicateFailedWarning(formatARS(1_000_000)))).toBe(true);
    expect(msg).toContain("no el duplicado");
    expect(msg).toContain("Mercado Pago");
    // Un «refund-failed» sin duplicado (falló un reintegro pedido desde la app) no lleva ese aviso.
    expect(refundTargetOf(charge({ notices: ["refund-failed"] })).duplicateRefundFailed).toBe(false);
  });

  it("[CF5-UIM7] el toast del resultado: hecho, pedido y turno reabierto", () => {
    expect(refundSuccessToast({ state: "refunded", amountCents: 500_000, imputedTargetReopened: false })).toBe(REFUND_COPY.done(formatARS(500_000)));
    expect(refundSuccessToast({ state: "requested", amountCents: 500_000, imputedTargetReopened: false })).toBe(REFUND_COPY.requested);
    expect(refundSuccessToast({ state: "refunded", amountCents: 500_000, imputedTargetReopened: true })).toEqual({
      title: REFUND_COPY.done(formatARS(500_000)),
      description: REFUND_UI_COPY.reopened,
    });
  });
});

// ── Facturación del paciente ────────────────────────────────────────────────────────────────────────────────────────

const access = (role: "ASSISTANT" | "BILLING" | "PRACTITIONER", practitionerId: string | null = null) => ({
  capabilities: [...capabilitiesFor(role)],
  practitionerId,
});

describe("[CF5-UIM] Facturación muestra la imputación y las acciones", () => {
  it("[CF5-UIM8] un link imputado dice «Imputado al turno del …» y ya no ofrece imputar", () => {
    const linkCharge = charge({
      origin: "LINK",
      kind: "FREE",
      concept: "Sesión de octubre",
      imputation: { direction: "out", bookingId: "bk_t", whenLabel: "lun 20/10 a las 10:00", kind: "FULL" },
      actions: { impute: false, refund: { kind: "allowed", stepUp: false }, refundPending: false },
    });
    const html = renderToStaticMarkup(
      <PatientLinksBody
        rows={[linkCharge]}
        loading={false}
        error={null}
        canCreate={false}
        busyId={null}
        onNew={noop}
        onCopy={noop}
        onResend={noop}
        onCancel={noop}
        onReceipt={noop}
        money={money}
      />
    );
    expect(html).toContain("Imputado al turno del lun 20/10 a las 10:00");
    expect(html).not.toContain(IMPUTE_COPY.action);
    expect(html).toContain('data-refund="allowed"');
  });

  it("[CF5-UIM8] un link parcial dice «Imputado en parte …»; uno sin imputar ofrece «Imputar a un turno»; sin `money`, solo lectura", () => {
    const part = charge({ origin: "LINK", kind: "FREE", imputation: { direction: "out", bookingId: "bk_t", whenLabel: "lun 20/10 a las 10:00", kind: "DEPOSIT" } });
    const free = charge({ origin: "LINK", kind: "FREE" });
    const props = { loading: false, error: null, canCreate: false, busyId: null, onNew: noop, onCopy: noop, onResend: noop, onCancel: noop, onReceipt: noop };
    const html = renderToStaticMarkup(<PatientLinksBody {...props} rows={[part, free]} money={money} />);
    expect(html).toContain("Imputado en parte al turno del lun 20/10 a las 10:00");
    expect(html).toContain(IMPUTE_COPY.action);
    const ro = renderToStaticMarkup(<PatientLinksBody {...props} rows={[part, free]} />);
    expect(ro).toContain("Imputado en parte al turno del lun 20/10 a las 10:00");
    expect(ro).not.toContain(IMPUTE_COPY.action);
    expect(ro).not.toContain("data-refund");
  });

  it("[CF5-UIM8] el comprobante del turno destino dice «Viene de: …» con sus acciones", () => {
    const inCharge = charge({
      imputation: { direction: "in", fromBookingId: "bk_s", fromLabel: "Turno del sáb 18/10 a las 09:00", kind: "FULL" },
      actions: { impute: false, refund: { kind: "owner-only", owner: "practitioner" }, refundPending: false },
    });
    const html = renderToStaticMarkup(<ChargeReceiptsBody state={{ status: "ready", charges: [inCharge] }} money={money} />);
    expect(html).toContain("Viene de: Turno del sáb 18/10 a las 09:00");
    expect(html).toContain(REFUND_COPY.ownerPractitioner("Ana Pérez"));
  });

  it("[CF5-UIM8] un turno cancelado pagado por Mercado Pago ofrece «Imputar o reintegrar»; uno atendido, «Comprobante»", () => {
    const dead = booking({ status: "CANCELLED", paymentStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO", copagoCollectedById: null });
    const live = booking({ status: "COMPLETED", paymentStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO", copagoCollectedById: null });
    expect(rowMoneyWanted(dead)).toBe(true);
    expect(rowMoneyWanted(live)).toBe(false);
    expect(rowMoneyWanted({ ...dead, paymentStatus: "REFUNDED" })).toBe(false);
    expect(rowMoneyWanted(booking({ status: "NO_SHOW", onlineDepositCents: 300_000 }))).toBe(true);
    const html = wrap(<FacturacionView bookings={[dead, live]} loading={false} patchBooking={noop} billingAccess={access("ASSISTANT")} />);
    const rows = html.split('data-testid="fact-row"').slice(1);
    const deadRow = rows.find((r) => r.includes("Cancelado") || r.includes(FACT_MONEY_COPY.money)) ?? "";
    expect(html).toContain(FACT_MONEY_COPY.money);
    expect(deadRow).toContain("data-fact-money");
    expect(rows.filter((r) => r.includes(FACT_MONEY_COPY.money))).toHaveLength(1);
    expect(rows.filter((r) => r.includes(">Comprobante<"))).toHaveLength(1);
  });

  it("[CF5-UIM8] quien no cobra ese turno no ve «Imputar o reintegrar» (collectOwn de otro profesional)", () => {
    const dead = booking({ status: "CANCELLED", paymentStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO", copagoCollectedById: null, practitionerId: "pr_2" });
    const html = wrap(<FacturacionView bookings={[dead]} loading={false} patchBooking={noop} billingAccess={access("PRACTITIONER", "pr_1")} />);
    expect(html).not.toContain(FACT_MONEY_COPY.money);
  });

  it("[CF5-UIM11] sin relectura del perfil, el turno destino se parchea: FULL = pagado por Mercado Pago; parcial = seña", () => {
    const full = imputedTargetPatch(
      { kind: "imputed", chargeId: "oc", amountCents: 1_000_000, result: { imputedKind: "FULL", targetBookingId: "bk", remainingCents: 0, cancelledLinks: 0, replay: false }, target: target() },
      undefined
    );
    expect(full).toEqual({ paymentStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO", copagoCollectedById: null });
    const dep = imputedTargetPatch(
      { kind: "imputed", chargeId: "oc", amountCents: 300_000, result: { imputedKind: "DEPOSIT", targetBookingId: "bk", remainingCents: 700_000, cancelledLinks: 0, replay: false }, target: target() },
      { onlineDepositCents: 100_000 }
    );
    expect(dep).toEqual({ onlineDepositCents: 400_000 });
  });
});

// ── Drawer del turno ────────────────────────────────────────────────────────────────────────────────────────────────

describe("[CF5-UIM] drawer del turno", () => {
  const lines = { depositLine: null, remainingLine: null } as unknown as Parameters<typeof BookingMoneyBody>[0]["lines"];
  const base = { lines, canGenerate: false, hint: null, busy: false, waUrl: null, onGenerate: noop, onCopy: noop, onCancelLink: noop };

  it("[CF5-UIM10] cada pago dice de dónde vino o a dónde fue, con «Imputar a un turno» y «Reintegrar»", () => {
    const src = charge({ id: "oc_src" });
    const inCharge = charge({
      id: "oc_in",
      imputation: { direction: "in", fromBookingId: null, fromLabel: "Link de pago sin turno", kind: "DEPOSIT" },
      actions: { impute: false, refund: { kind: "allowed", stepUp: true }, refundPending: false },
    });
    const html = renderToStaticMarkup(
      <BookingMoneyBody {...base} charges={[src, inCharge]} onImpute={noop} onRefund={noop} isRefunding={() => false} />
    );
    expect(html).toContain("Viene de: Link de pago sin turno");
    const srcBlock = html.split('data-charge="oc_src"')[1].split('data-charge="oc_in"')[0];
    expect(srcBlock).toContain(IMPUTE_COPY.action);
    expect(srcBlock).toContain('data-refund="allowed"');
    const inBlock = html.split('data-charge="oc_in"')[1];
    expect(inBlock).not.toContain(IMPUTE_COPY.action);
    expect(inBlock).toContain("data-step-up");
  });

  it("[CF5-UIM10] sin handlers (callers previos a CF5) no hay acciones de plata", () => {
    const html = renderToStaticMarkup(<BookingMoneyBody {...base} charges={[charge()]} />);
    expect(html).not.toContain(IMPUTE_COPY.action);
    expect(html).not.toContain("data-refund");
  });
});

// ── /cobros ─────────────────────────────────────────────────────────────────────────────────────────────────────────

function cobros(rows: OnlineChargeView[], handlers: Partial<CobrosViewProps["handlers"]> = {}) {
  const NOW = new Date("2026-10-22T15:00:00.000Z");
  return renderToStaticMarkup(
    <CobrosView
      filters={parseCobrosFilters({})}
      rows={rows}
      summary={{ paidCents: 0, liveCount: 0, liveCents: 0 }}
      hasMore={false}
      loadingMore={false}
      error={null}
      practitioners={null}
      periodOptions={cobrosPeriodOptions(NOW)}
      navigating={false}
      busy={false}
      onFilter={noop}
      onMore={noop}
      handlers={{ onReceipt: noop, onCopy: noop, onResend: noop, onCancel: noop, onImpute: noop, onRefund: noop, isRefunding: () => false, ...handlers }}
    />
  );
}

describe("[CF5-UIM] /cobros", () => {
  it("[CF5-UIM9] la fila dice «Imputado al turno del …» / «Viene de: …» y muestra las acciones de plata", () => {
    const out = charge({ id: "oc_out", imputation: { direction: "out", bookingId: "bk", whenLabel: "lun 20/10 a las 10:00", kind: "DEPOSIT" } });
    const free = charge({ id: "oc_free" });
    const owner = charge({ id: "oc_owner", actions: { impute: false, refund: { kind: "owner-only", owner: "clinic-owner" }, refundPending: false } });
    const pend = charge({ id: "oc_pend", actions: { impute: false, refund: { kind: "allowed", stepUp: false }, refundPending: true } });
    const html = cobros([out, free, owner, pend]);
    const rowOf = (id: string) => html.split(`data-charge="${id}"`)[1].split("</tr>")[0];
    expect(rowOf("oc_out")).toContain("Imputado en parte al turno del lun 20/10 a las 10:00");
    expect(rowOf("oc_free")).toContain(IMPUTE_COPY.action);
    expect(rowOf("oc_free")).toContain('data-refund="allowed"');
    expect(rowOf("oc_owner")).toContain('data-refund="owner-only"');
    expect(rowOf("oc_owner")).toContain(REFUND_COPY.ownerClinic);
    expect(rowOf("oc_pend")).toContain(REFUND_UI_COPY.pending);
    expect(rowOf("oc_pend")).not.toContain('data-refund="allowed"');
  });

  it("[CF5-UIM9] sin handlers de plata (fixtures de TP-3g) la fila queda como antes", () => {
    const html = cobros([charge()], { onImpute: undefined, onRefund: undefined });
    expect(html).not.toContain(IMPUTE_COPY.action);
    expect(html).not.toContain("data-refund");
  });

  it("[CF5-UIM9] después de imputar o reintegrar la fila se parchea en su lugar (sin releer las páginas)", () => {
    const a = charge({ id: "oc_a" });
    const b = charge({ id: "oc_b" });
    const imp = afterImpute([a, b], "oc_a", { targetBookingId: "bk_t", imputedKind: "FULL" }, { whenLabel: "lun 20/10 a las 10:00" });
    expect(imp[0].imputation).toEqual({ direction: "out", bookingId: "bk_t", whenLabel: "lun 20/10 a las 10:00", kind: "FULL" });
    expect(imp[0].actions?.impute).toBe(false);
    expect(imp[1]).toBe(b);

    const sum = { paidCents: 2_000_000, liveCount: 0, liveCents: 0 };
    const done = afterRefund([a, b], sum, "oc_a", { state: "refunded" });
    expect(done.rows[0]).toMatchObject({ status: "REFUNDED", actions: { impute: false, refund: null, refundPending: false } });
    expect(done.summary.paidCents).toBe(1_000_000);
    const asked = afterRefund([a, b], sum, "oc_b", { state: "requested" });
    expect(asked.rows[1].actions?.refundPending).toBe(true);
    expect(asked.rows[1].notices).toContain("refund-pending");
    expect(asked.summary).toBe(sum);
  });
});
