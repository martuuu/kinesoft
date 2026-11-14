/**
 * BC3 · AUS-4BU (W3) · [AUS-4BU1..8] UI de 4B: «Confirmar pago de la obra social» con monto (C-4B, D-4B-3/4/5).
 *
 *   [AUS-4BU1] El cuerpo del modal: campo con el sugerido (P4), ayuda «Arancel + copago que tomó la OS» y «Confirmar».
 *   [AUS-4BU2] Pagó menos con la marca: tilde «Cobrar la diferencia al paciente ($D)» TILDADO (D-4B-3); destildado manda null.
 *   [AUS-4BU3] Sin la marca: «se cobra por fuera»; diferencia < $1: ni tilde ni nota; pagó de más o igual: nada; vacío: no manda.
 *   [AUS-4BU4] Ya confirmada / la propuesta falló: el motivo y sin «Confirmar».
 *   [AUS-4BU5] La firma exacta de `setBookingInsurerPaidAmount` (id, input, ISO, UUID por apertura) y el ruteo de errores.
 *   [AUS-4BU6] Drawer: «Confirmar pago de la obra social» en «Lo cubre la obra social» solo con `billing.manage`.
 *   [AUS-4BU7] Facturación: la marca sin confirmar pide el monto; el toggle viejo que rebota con `INSURER_AMOUNT_REQUIRED_ERROR`.
 *   [AUS-4BU8] El toast de éxito dice la diferencia cuando quedó para el paciente.
 *
 * Render con `renderToStaticMarkup` (sin jsdom, como el resto de `tests/unit/render`); se mockean solo las actions.
 */
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/lib/bookings", () => ({ setBookingCopagoPaid: vi.fn(), setBookingInsurerPaid: vi.fn() }));
vi.mock("@/lib/booking-insurer-defer", () => ({
  setBookingCopagoPayer: vi.fn(),
  getCopagoPayerSuggestion: vi.fn(),
  getInsurerPaidProposal: vi.fn(),
  setBookingInsurerPaidAmount: vi.fn(),
}));

import {
  InsurerConfirmForm,
  insurerConfirmArgs,
  insurerConfirmDoneCopy,
  insurerConfirmErrorRoute,
  insurerConfirmView,
} from "@/components/billing/insurer-confirm-modal";
import { BillingRows, INSURER_CONFIRM_LABEL } from "@/components/agenda/booking-drawer/billing-rows";
import {
  createPayerKeySlot,
  insurerConfirmNeedsAmount,
  insurerConfirmOfferedOnRow,
  isInsurerAmountRequiredError,
} from "@/components/agenda/booking-drawer/copago-payer";
import type { DrawerBooking } from "@/components/agenda/booking-drawer/types";
import { ToastProvider } from "@/components/ui/toast";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { INSURER_PAID_COPY, type InsurerPaidProposal } from "@/lib/booking-insurer-paid-logic";
import { CopagoPayerKeySchema } from "@/lib/booking-insurer-defer-types";
import { INSURER_AMOUNT_REQUIRED_ERROR } from "@/lib/bookings-types";
import { capabilitiesFor } from "@/lib/capabilities";
import { formatARS } from "@/lib/format";

const wrap = (el: ReactElement) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>{el}</ConfirmProvider>
    </ToastProvider>
  );
const noop = () => {};

/** Turno suelto, COMPLETED, impago, copago $ 0 (pasado a la OS con $ 3.000), arancel $ 12.000 → esperado $ 15.000. */
function proposal(over: Partial<InsurerPaidProposal> = {}): InsurerPaidProposal {
  const base = {
    feeCents: 1_200_000,
    copagoInsurerCents: 300_000,
    payer: {
      status: "COMPLETED",
      paymentStatus: "UNPAID",
      effectiveCopagoCents: 0,
      onlineDepositCents: 0,
      paidOnline: false,
      plan: false,
      insurerPaid: false,
      coverage: { kind: "insurer", feeCents: 1_200_000 },
    },
    alreadyConfirmed: false,
    ...over,
  } as InsurerPaidProposal;
  return { ...base, expectedCents: over.expectedCents ?? base.feeCents + (base.copagoInsurerCents ?? 0) };
}

function form(p: Partial<Parameters<typeof InsurerConfirmForm>[0]> = {}) {
  return wrap(
    <InsurerConfirmForm
      proposal={proposal()}
      loading={false}
      loadError={null}
      amountCents={1_500_000}
      onAmount={noop}
      userChecked={null}
      onChecked={noop}
      notice={null}
      saving={false}
      onCancel={noop}
      onConfirm={noop}
      {...p}
    />
  );
}

describe("[AUS-4BU1] cuerpo del modal", () => {
  it("el campo con el sugerido, la ayuda P4 y «Confirmar» habilitado", () => {
    const html = form();
    expect(html).toContain(INSURER_PAID_COPY.amountLabel);
    // ZB-23 (ZF2): con copago que tomó la OS, el total esperado adelante.
    expect(html).toContain(INSURER_PAID_COPY.suggestedHint(formatARS(1_200_000), formatARS(300_000), formatARS(1_500_000)));
    expect(html).toContain(`Esperado ${formatARS(1_500_000)}`);
    expect(html).toContain(">" + INSURER_PAID_COPY.confirm + "<");
    expect(html).not.toContain('data-testid="insurer-confirm-difference"');
    expect(html).not.toContain("→");
  });
  it("sin la marca, la ayuda dice solo el arancel", () => {
    const html = form({ proposal: proposal({ copagoInsurerCents: null }), amountCents: 1_200_000 });
    expect(html).toContain(INSURER_PAID_COPY.suggestedHint(formatARS(1_200_000), null));
  });
  it("cargando la propuesta: el campo espera y no se puede confirmar", () => {
    const html = form({ proposal: null, loading: true, amountCents: null });
    expect(html).toContain("Buscando el arancel…");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Confirmar<\/button>/);
  });
});

describe("[AUS-4BU2] diferencia tildada (P3 b, D-4B-3)", () => {
  it("pagó $ 9.000 de $ 15.000: tilde «Cobrar la diferencia ($ 6.000)» tildado y manda la diferencia", () => {
    const v = insurerConfirmView(proposal(), 900_000, null);
    expect(v).toMatchObject({ expectedCents: 1_500_000, differenceCents: 600_000, offer: true, checked: true, outsideNote: null });
    expect(v.input).toEqual({ paidCents: 900_000, collectDifferenceCents: 600_000 });
    const html = form({ amountCents: 900_000 });
    expect(html).toContain('data-testid="insurer-confirm-difference"');
    expect(html).toContain(INSURER_PAID_COPY.collectDifference(600_000));
    expect(html).toMatch(/type="checkbox"[^>]*checked=""/);
  });
  it("destildado: confirma la OS sin cobrarle la diferencia al paciente", () => {
    const v = insurerConfirmView(proposal(), 900_000, false);
    expect(v.checked).toBe(false);
    expect(v.input).toEqual({ paidCents: 900_000, collectDifferenceCents: null });
  });
  it("pagó $ 0 (la OS rechazó): la diferencia es todo lo esperado", () => {
    expect(insurerConfirmView(proposal(), 0, null).input).toEqual({ paidCents: 0, collectDifferenceCents: 1_500_000 });
  });
});

describe("[AUS-4BU3] cuándo no hay tilde", () => {
  it("sin la marca de 4B: la nota «se cobra por fuera», sin tilde", () => {
    const p = proposal({ copagoInsurerCents: null });
    const v = insurerConfirmView(p, 1_000_000, true);
    expect(v.offer).toBe(false);
    expect(v.outsideNote).toBe(INSURER_PAID_COPY.differenceOutside(200_000));
    expect(v.input).toEqual({ paidCents: 1_000_000, collectDifferenceCents: null });
    const html = form({ proposal: p, amountCents: 1_000_000 });
    expect(html).toContain('data-testid="insurer-confirm-outside"');
    expect(html).not.toContain('data-testid="insurer-confirm-difference"');
  });
  it("diferencia < $ 1: ni tilde ni nota (un redondeo no vuelve el turno a «Por cobrar»)", () => {
    const v = insurerConfirmView(proposal(), 1_499_950, null);
    expect(v).toMatchObject({ offer: false, outsideNote: null });
    expect(v.input?.collectDifferenceCents).toBeNull();
  });
  it("pagó igual o de más: nada que cobrar", () => {
    expect(insurerConfirmView(proposal(), 1_500_000, null)).toMatchObject({ offer: false, outsideNote: null, differenceCents: 0 });
    expect(insurerConfirmView(proposal(), 2_000_000, null).input).toEqual({ paidCents: 2_000_000, collectDifferenceCents: null });
  });
  it("turno ya cobrado (no se puede reabrir el copago): la OS se confirma y la diferencia va por fuera", () => {
    const p = proposal();
    const v = insurerConfirmView({ ...p, payer: { ...p.payer, paymentStatus: "PAID" } }, 900_000, true);
    expect(v.offer).toBe(false);
    expect(v.outsideNote).toBe(INSURER_PAID_COPY.differenceOutside(600_000));
  });
  it("vacío o decimal: no se manda", () => {
    expect(insurerConfirmView(proposal(), null, null).input).toBeNull();
    expect(insurerConfirmView(proposal(), 10.5, null).input).toBeNull();
    expect(form({ amountCents: null })).toMatch(/<button[^>]*disabled=""[^>]*>Confirmar<\/button>/);
  });
});

describe("[AUS-4BU4] bloqueos en el modal", () => {
  it("ya confirmada: el motivo (desconfirmar primero) y sin «Confirmar»", () => {
    const html = form({ proposal: proposal({ alreadyConfirmed: true }) });
    expect(html).toContain('data-testid="insurer-confirm-blocked"');
    expect(html).toContain(INSURER_PAID_COPY.blocks.alreadyConfirmed);
    expect(html).not.toContain(">" + INSURER_PAID_COPY.confirm + "<");
    expect(html).toContain(">Cerrar<");
  });
  it("la propuesta falló (permiso, no existe): el error del server", () => {
    const html = form({ proposal: null, loadError: "No tenés permiso para confirmar pagos de obra social." });
    expect(html).toContain("No tenés permiso para confirmar pagos de obra social.");
    expect(html).not.toContain(">" + INSURER_PAID_COPY.confirm + "<");
  });
  it("un rechazo con motivo (diferencia cambiada) se muestra arriba de los botones", () => {
    const html = form({ notice: INSURER_PAID_COPY.blocks.differenceChanged });
    expect(html).toContain('data-testid="insurer-confirm-notice"');
    expect(html).toContain(INSURER_PAID_COPY.blocks.differenceChanged);
  });
});

describe("[AUS-4BU5] firma de la action y ruteo de errores", () => {
  it("id, input, updatedAt en ISO (Date o string) y la clave de la apertura (UUID, estable en reintentos)", () => {
    const slot = createPayerKeySlot();
    const k1 = slot.keyFor("b1");
    expect(CopagoPayerKeySchema.safeParse(k1).success).toBe(true);
    expect(slot.keyFor("b1")).toBe(k1);
    const input = { paidCents: 900_000, collectDifferenceCents: 600_000 };
    expect(insurerConfirmArgs({ id: "b1", updatedAt: new Date("2026-11-14T10:00:00Z") }, input, k1)).toEqual([
      "b1",
      input,
      "2026-11-14T10:00:00.000Z",
      k1,
    ]);
    expect(insurerConfirmArgs({ id: "b1", updatedAt: "2026-11-14T10:00:00.000Z" }, input, k1)[2]).toBe("2026-11-14T10:00:00.000Z");
  });
  it("stale → recargar afuera; differenceChanged → recargar la propuesta; bloqueos → en el modal; el resto → toast", () => {
    expect(insurerConfirmErrorRoute("stale", "x")).toBe("stale");
    expect(insurerConfirmErrorRoute("differenceChanged", "x")).toBe("reload");
    for (const c of ["alreadyConfirmed", "noPatient", "notMarked", "tooLarge", "noDifference"] as const) {
      expect(insurerConfirmErrorRoute(c, "x")).toBe("inline");
    }
    expect(insurerConfirmErrorRoute("forbidden", "x")).toBe("toast");
    expect(insurerConfirmErrorRoute("paid", "x")).toBe("toast");
  });
});

function drawerBooking(over: Partial<DrawerBooking & { insurerKey?: string | null }> = {}): DrawerBooking {
  return {
    id: "b1",
    scheduledFor: "2026-10-05T12:00:00.000Z",
    durationMin: 45,
    status: "COMPLETED",
    serviceName: "Kinesio",
    serviceColor: "#3b82f6",
    practitionerId: "p1",
    patientId: "pt1",
    patientName: "Juana Gómez",
    patientCondition: null,
    obraSocial: "OSDE",
    copagoCents: 0,
    updatedAt: "2026-10-05T11:00:00.000Z",
    notes: null,
    title: null,
    description: null,
    patientAccess: "basic",
    paymentStatus: "UNPAID",
    copagoPaymentMethod: null,
    insurerKey: "ins_osde",
    ...over,
  } as DrawerBooking;
}

describe("[AUS-4BU6] drawer: «Confirmar pago de la obra social»", () => {
  const render = (b: DrawerBooking, role: "BILLING" | "ASSISTANT" | "OWNER") =>
    wrap(<BillingRows booking={b} caps={capabilitiesFor(role)} viewerPractitionerId={null} />);

  it("el rótulo del botón es el título del modal", () => {
    expect(INSURER_CONFIRM_LABEL).toBe(INSURER_PAID_COPY.title);
  });
  it("Facturación y Titular (billing.manage) lo ven en «Lo cubre la obra social»", () => {
    for (const role of ["BILLING", "OWNER"] as const) {
      const html = render(drawerBooking(), role);
      expect(html).toContain('data-testid="copago-insurer-confirm"');
      expect(html).toContain(">" + INSURER_CONFIRM_LABEL + "<");
    }
  });
  it("la Secretaria cobra pero no confirma la OS: sin el botón", () => {
    const html = render(drawerBooking(), "ASSISTANT");
    expect(html).toContain('data-testid="copago-insurer"');
    expect(html).not.toContain('data-testid="copago-insurer-confirm"');
  });
  it("con copago a cobrar (no lo cubre la OS) o particular: sin el botón", () => {
    expect(render(drawerBooking({ copagoCents: 150_000 }), "BILLING")).not.toContain("copago-insurer-confirm");
    expect(render(drawerBooking({ insurerKey: "particular", obraSocial: "Particular" }), "BILLING")).not.toContain("copago-insurer-confirm");
  });
  it("el gate puro", () => {
    expect(insurerConfirmOfferedOnRow(true, true)).toBe(true);
    expect(insurerConfirmOfferedOnRow(true, false)).toBe(false);
    expect(insurerConfirmOfferedOnRow(false, true)).toBe(false);
  });
});

describe("[AUS-4BU7] Facturación: cuándo va al modal", () => {
  it("la marca de 4B sin confirmar pide el monto; confirmada o sin marca, no", () => {
    expect(insurerConfirmNeedsAmount({ copagoInsurerAt: "2026-11-01T10:00:00Z", insurerPaidAt: null })).toBe(true);
    expect(insurerConfirmNeedsAmount({ copagoInsurerAt: new Date(), insurerPaidAt: new Date() })).toBe(false);
    expect(insurerConfirmNeedsAmount({ copagoInsurerAt: null, insurerPaidAt: null })).toBe(false);
    expect(insurerConfirmNeedsAmount({})).toBe(false);
  });
  it("el toggle viejo que rebota con INSURER_AMOUNT_REQUIRED_ERROR lleva al modal; otro error, no", () => {
    expect(isInsurerAmountRequiredError(INSURER_AMOUNT_REQUIRED_ERROR)).toBe(true);
    expect(isInsurerAmountRequiredError("El turno cambió en otra sesión.")).toBe(false);
    expect(isInsurerAmountRequiredError(null)).toBe(false);
  });
});

describe("[AUS-4BU8] toast de éxito", () => {
  it("sin diferencia «Listo: pago… confirmado»; con diferencia, cuánto debe el paciente", () => {
    expect(insurerConfirmDoneCopy({ differenceCents: 0 })).toBe(INSURER_PAID_COPY.done);
    expect(insurerConfirmDoneCopy({ differenceCents: 600_000 })).toBe(INSURER_PAID_COPY.doneWithDifference(600_000));
  });
});

describe("[AUS-ZF2-6] ZA-2: desconfirmar y reconfirmar sin tilde muestra el copago pendiente recortado", () => {
  // Confirmación anterior con la diferencia tildada ($ 6.000) que se desconfirmó: el copago del turno quedó en $ 6.000.
  const prev = () => {
    const p = proposal();
    return { ...p, payer: { ...p.payer, effectiveCopagoCents: 600_000 } };
  };
  it("la OS pagó todo: «El paciente ya no debe la diferencia anterior», sin tilde", () => {
    const v = insurerConfirmView(prev(), 1_500_000, null);
    expect(v.offer).toBe(false);
    expect(v.trimNote).toBe(INSURER_PAID_COPY.pendingDifferenceTrim(0));
    expect(form({ proposal: prev(), amountCents: 1_500_000 })).toContain('data-testid="insurer-confirm-trim"');
  });
  it("pagó $ 12.000 y destilda: el pendiente pasa a $ 3.000 (nunca suma deuda sin el tilde)", () => {
    expect(insurerConfirmView(prev(), 1_200_000, false).trimNote).toBe(INSURER_PAID_COPY.pendingDifferenceTrim(300_000));
  });
  it("sin diferencia anterior, o con el tilde puesto: no hay nota", () => {
    expect(insurerConfirmView(proposal(), 1_500_000, null).trimNote).toBeNull();
    // Con el tilde puesto (sin diferencia anterior), la diferencia va por el tilde, no por el recorte.
    expect(insurerConfirmView(proposal(), 900_000, true)).toMatchObject({ checked: true, trimNote: null });
    expect(form({ amountCents: 1_500_000 })).not.toContain('data-testid="insurer-confirm-trim"');
  });
});
