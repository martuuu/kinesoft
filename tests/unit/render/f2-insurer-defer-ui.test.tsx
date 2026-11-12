/**
 * F2-U · [F2-U1..U7] «Lo paga la obra social» y «Cobrar al paciente $X» en la UI (`wip-20/f2-handoffs.md` H2/H3).
 *
 *   [F2-U1] El selector que pinta cada superficie sale de la fila que ya tiene (agenda/sala/Recepción por `insurerKey`,
 *           Facturación por `obraSocial` + arancel) y del gate del server: visible, oculta o bloqueada (P2).
 *   [F2-U2] El modal de cobro: el chip «Obra social» aparte de los medios; elegido, el botón dice «Pasar a la obra
 *           social»; bloqueado, el motivo con el link a Obras sociales de Configuración (`PathHintLink`).
 *   [F2-U3] La llamada a `setBookingCopagoPayer` con la firma de H2 y una clave estable por apertura del modal.
 *   [F2-U4] El reverso: el botón dice «Cobrar al paciente $ X» con el monto; 0 o vacío no se manda.
 *   [F2-U5] Facturación: «Lo cubre la obra social» y «Cobrar al paciente» en la fila con copago $ 0 y OS real.
 *   [F2-U6] El drawer (fila Copago): lo mismo, por `insurerKey`.
 *   [F2-U7] Recepción: el parche de la fila tras pasar a la OS la saca de «Por cobrar».
 *
 * Render real con `renderToStaticMarkup` (sin jsdom, como el resto de `tests/unit/render`); se mockean solo las server
 * actions (red/DB) y los hooks de toast/confirm del drawer.
 */
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/lib/bookings", () => ({ setBookingCopagoPaid: vi.fn(), setBookingInsurerPaid: vi.fn() }));
vi.mock("@/lib/booking-insurer-defer", () => ({ setBookingCopagoPayer: vi.fn(), getCopagoPayerSuggestion: vi.fn() }));
vi.mock("@/lib/online-charges-read", () => ({
  getBookingOnlineCharges: async () => ({ ok: true, data: [] }),
  listPatientOnlineCharges: async () => ({ ok: true, data: [] }),
}));
vi.mock("@/lib/payment-links", () => ({
  cancelPaymentLink: async () => ({ ok: false, error: "mock" }),
  getPaymentLinkShare: async () => ({ ok: false, error: "mock" }),
  sendPaymentLinkEmail: async () => ({ ok: false, error: "mock" }),
}));

import { CollectForm, CopagoPayerBlockNote, CopagoPatientForm, validatePatientAmount, withInsurerToggle } from "@/components/agenda/booking-drawer/collect-modal";
import {
  copagoPayerArgs,
  copagoPayerUiFor,
  createPayerKeySlot,
  insurerCoversRow,
  newCopagoPayerKey,
  payerBlockParts,
  payerFactsFromAgendaRow,
  payerFactsFromFacturacion,
  type AgendaPayerRow,
} from "@/components/agenda/booking-drawer/copago-payer";
import { BillingRows } from "@/components/agenda/booking-drawer/billing-rows";
import type { DrawerBooking } from "@/components/agenda/booking-drawer/types";
import { receptionCollectHandlers } from "@/components/agenda/reception/reception-collect";
import type { BookingDTO } from "@/components/agenda/agenda-utils";
import { FacturacionView } from "@/components/patients/profile/views/facturacion-view";
import { ToastProvider } from "@/components/ui/toast";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { COPAGO_PAYER_COPY, canSetCopagoPayer } from "@/lib/booking-insurer-defer-logic";
import { CopagoPayerKeySchema } from "@/lib/booking-insurer-defer-types";
import { copagoOwedCents } from "@/lib/copago-owed";
import { capabilitiesFor } from "@/lib/capabilities";
import { formatARS } from "@/lib/format";
import type { PatientBookingFull } from "@/lib/patients-types";

const wrap = (el: ReactElement) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>{el}</ConfirmProvider>
    </ToastProvider>
  );
const noop = () => {};

function agendaRow(over: Partial<AgendaPayerRow> = {}): AgendaPayerRow {
  return { patientId: "pt1", insurerKey: "ins_osde", status: "COMPLETED", paymentStatus: "UNPAID", copagoCents: 150_000, ...over };
}

describe("[F2-U1] selector por superficie", () => {
  const ui = (over: Partial<AgendaPayerRow>, can = true) => copagoPayerUiFor(payerFactsFromAgendaRow(agendaRow(over)), can)?.kind ?? null;

  it("agenda/sala/Recepción: OS del catálogo, debe y suelto → «Obra social»; con copago $ 0 → «Cobrar al paciente»", () => {
    expect(ui({})).toBe("insurer");
    expect(ui({ status: "CONFIRMED" })).toBe("insurer"); // el drawer cobra antes de llegar; el server decide igual
    expect(ui({ copagoCents: 0 })).toBe("patient");
  });

  it("oculta: sin permiso, particular / texto libre (el cable dice «particular»), no la ve, invitado, plan, cobrado, seña, cancelado", () => {
    expect(ui({}, false)).toBeNull();
    expect(ui({ insurerKey: "particular" })).toBeNull();
    expect(ui({ insurerKey: null })).toBeNull();
    expect(ui({ insurerKey: undefined })).toBeNull();
    expect(ui({ patientId: null, insurerKey: "particular" })).toBeNull();
    expect(ui({ programId: "prog_1" })).toBeNull();
    expect(ui({ pricedByPlan: true })).toBeNull();
    for (const ps of ["PAID", "AUTHORIZED", "REFUNDED"] as const) expect(ui({ paymentStatus: ps })).toBeNull();
    expect(ui({ onlineDepositCents: 50_000 })).toBeNull();
    expect(ui({ paidOnline: true })).toBeNull();
    expect(ui({ status: "CANCELLED" })).toBeNull();
    expect(ui({ status: "NO_SHOW" })).toBeNull();
    // FAILED sigue debiendo (pago de MP fallido): sí.
    expect(ui({ paymentStatus: "FAILED" })).toBe("insurer");
  });

  const fact = (over: Partial<Parameters<typeof payerFactsFromFacturacion>[0]> = {}) =>
    payerFactsFromFacturacion({
      status: "COMPLETED",
      paymentStatus: "UNPAID",
      copagoCents: 600_000,
      obraSocial: "OSDE",
      osAmountCents: 400_000,
      insurerPaidAt: null,
      programId: null,
      sessionId: null,
      ...over,
    });

  it("Facturación: con arancel → «Obra social»; OS sin arancel → bloqueada (P2) con el motivo; Particular → oculta", () => {
    expect(copagoPayerUiFor(fact(), true)).toEqual({ kind: "insurer" });
    expect(copagoPayerUiFor(fact({ osAmountCents: 0 }), true)).toEqual({ kind: "blocked", block: "noInsurerFee" });
    expect(copagoPayerUiFor(fact({ obraSocial: "Particular", osAmountCents: 0 }), true)).toBeNull();
    // Sin permiso no se explica nada (no es su decisión).
    expect(copagoPayerUiFor(fact({ osAmountCents: 0 }), false)).toBeNull();
    // La OS ya pagó: no se pasa a la OS; el reverso con copago $ 0 sí (P3, la OS pagó menos).
    expect(copagoPayerUiFor(fact({ insurerPaidAt: new Date() }), true)).toBeNull();
    expect(copagoPayerUiFor(fact({ copagoCents: 0, insurerPaidAt: new Date() }), true)).toEqual({ kind: "patient" });
  });

  it("«Lo cubre la obra social» = copago $ 0, OS real, sin cobrar y suelto (no depende de quién mira)", () => {
    expect(insurerCoversRow(fact({ copagoCents: 0 }))).toBe(true);
    expect(insurerCoversRow(fact())).toBe(false);
    expect(insurerCoversRow(fact({ copagoCents: 0, obraSocial: "Particular" }))).toBe(false);
    expect(insurerCoversRow(fact({ copagoCents: 0, paymentStatus: "PAID" }))).toBe(false);
    expect(insurerCoversRow(fact({ copagoCents: 0, programId: "prog_1" }))).toBe(false);
  });

  it("el gate es el del server: Secretaría sí, el profesional solo en sus turnos", () => {
    const sec = capabilitiesFor("ASSISTANT");
    const pro = capabilitiesFor("PRACTITIONER");
    expect(canSetCopagoPayer(sec, null, "p1")).toBe(true);
    expect(canSetCopagoPayer(pro, "p1", "p1")).toBe(true);
    expect(canSetCopagoPayer(pro, "p1", "p2")).toBe(false);
  });
});

describe("[F2-U2] modal de cobro: la opción «Obra social»", () => {
  const form = (insurer: Parameters<typeof CollectForm>[0]["insurer"]) =>
    renderToStaticMarkup(
      <CollectForm
        amountCents={150_000}
        imputation="Se imputa a Ana"
        method={null}
        onMethod={noop}
        error={null}
        saving={false}
        onCancel={noop}
        onConfirm={noop}
        insurer={insurer}
      />
    );

  it("sin la opción, el modal de siempre (sin chip ni aviso)", () => {
    const html = form(null);
    expect(html).not.toContain('data-testid="collect-insurer"');
    expect(html).not.toContain(COPAGO_PAYER_COPY.insurerOption + "<");
    expect(html).toContain(`Marcar pagado · ${formatARS(150_000)}`);
  });

  it("con la opción: chip «Obra social» aparte de los medios, sin elegir", () => {
    const html = form({ kind: "option", selected: false, onToggle: noop });
    expect(html).toContain('data-testid="collect-insurer"');
    expect(html).toContain("¿No lo paga el paciente?");
    expect(html).toMatch(/aria-pressed="false"[^>]*>Obra social</);
    // No es un medio de pago: no va adentro del fieldset del picker (radios).
    expect(html).not.toMatch(/type="radio"[^>]*value="OBRA_SOCIAL"/);
    expect(html).toContain(`Marcar pagado · ${formatARS(150_000)}`);
  });

  it("elegida: el botón dice «Pasar a la obra social» y la nota explica que no entra plata", () => {
    const html = form({ kind: "option", selected: true, onToggle: noop });
    expect(html).toMatch(/aria-pressed="true"[^>]*>Obra social</);
    expect(html).toContain(">" + COPAGO_PAYER_COPY.insurerConfirm + "<");
    expect(html).not.toContain("Marcar pagado");
    expect(html).toContain("No entra plata");
  });

  it("bloqueada (P2): el motivo con el link a Obras sociales de Configuración, sin «→»", () => {
    const html = form({ kind: "blocked", block: "noInsurerFee" });
    expect(html).toContain('data-testid="collect-insurer-blocked"');
    expect(html).toContain("Cargá el arancel de la obra social desde ");
    expect(html).toMatch(/<a [^>]*href="\/configuracion\?tab=obras-sociales"[^>]*>Obras sociales<\/a> de Configuración\./);
    expect(html).not.toContain("→");
    // Sin chip: no se ofrece lo que va a rebotar.
    expect(html).not.toContain('data-testid="collect-insurer"');
  });

  it("el texto del bloqueo es el mismo copy del server, partido alrededor del lugar", () => {
    for (const b of ["noInsurerFee", "freeText", "noCoverage", "particular"] as const) {
      const p = payerBlockParts(b);
      expect(p.linked).toBe(true);
      const html = renderToStaticMarkup(<CopagoPayerBlockNote block={b} />);
      expect(html).toContain(p.before);
    }
  });

  it("elegir «Obra social» vacía el medio (excluyentes); apagarla no toca el medio", () => {
    const cleared = vi.fn();
    const toggled = vi.fn();
    const off = withInsurerToggle({ kind: "option", selected: false, onToggle: toggled }, cleared);
    if (off?.kind !== "option") throw new Error("esperaba option");
    off.onToggle();
    expect(cleared).toHaveBeenCalledTimes(1);
    expect(toggled).toHaveBeenCalledTimes(1);
    const on = withInsurerToggle({ kind: "option", selected: true, onToggle: toggled }, cleared);
    if (on?.kind !== "option") throw new Error("esperaba option");
    on.onToggle();
    expect(cleared).toHaveBeenCalledTimes(1);
    expect(withInsurerToggle(null, cleared)).toBeNull();
  });
});

describe("[F2-U3] la llamada a la action", () => {
  it("firma de H2: (id, input, expectedUpdatedAt ISO, idempotencyKey)", () => {
    const at = new Date("2026-11-12T13:00:00.000Z");
    expect(copagoPayerArgs({ id: "b1", updatedAt: at }, { to: "insurer" }, "k")).toEqual(["b1", { to: "insurer" }, at.toISOString(), "k"]);
    expect(copagoPayerArgs({ id: "b1", updatedAt: at.toISOString() }, { to: "patient", amountCents: 150_000 }, "k")).toEqual([
      "b1",
      { to: "patient", amountCents: 150_000 },
      at.toISOString(),
      "k",
    ]);
  });

  it("la clave es la misma en una apertura (doble clic, reintento) y otra al abrir de nuevo; es un UUID que el server acepta", () => {
    let n = 0;
    const slot = createPayerKeySlot(() => `k${++n}`);
    expect(slot.keyFor("b1")).toBe("k1");
    expect(slot.keyFor("b1")).toBe("k1");
    expect(slot.keyFor("b2")).toBe("k2");
    slot.reset();
    expect(slot.keyFor("b2")).toBe("k3");
    expect(CopagoPayerKeySchema.safeParse(newCopagoPayerKey()).success).toBe(true);
    expect(newCopagoPayerKey()).not.toBe(newCopagoPayerKey());
  });
});

describe("[F2-U4] «Cobrar al paciente $X»", () => {
  const form = (amountCents: number | null, loading = false) =>
    renderToStaticMarkup(
      <CopagoPatientForm amountCents={amountCents} onAmount={noop} loading={loading} error={null} saving={false} onCancel={noop} onConfirm={noop} />
    );

  it("el botón dice el monto (formatARS) y el campo arranca con la sugerencia", () => {
    const html = form(150_000);
    expect(html).toContain(COPAGO_PAYER_COPY.patientConfirm(formatARS(150_000)));
    expect(html).toContain('value="1.500"');
    expect(html).toContain("Monto a cobrarle al paciente");
  });

  it("mientras llega la sugerencia el botón no manda", () => {
    const html = form(null, true);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Cobrar al paciente/);
  });

  it("0, vacío o con decimales de centavo no se mandan (copy del server)", () => {
    expect(validatePatientAmount(null)).toEqual({ ok: false, error: COPAGO_PAYER_COPY.amountInvalid });
    expect(validatePatientAmount(0)).toEqual({ ok: false, error: COPAGO_PAYER_COPY.amountInvalid });
    expect(validatePatientAmount(1.5)).toEqual({ ok: false, error: COPAGO_PAYER_COPY.amountInvalid });
    expect(validatePatientAmount(150_000)).toEqual({ ok: true, cents: 150_000 });
  });
});

let seq = 0;
function factRow(over: Partial<PatientBookingFull> = {}): PatientBookingFull {
  seq += 1;
  return {
    id: `bk_${seq}`,
    tenantId: "t1",
    patientId: "pat_1",
    serviceId: "svc_1",
    practitionerId: "pr_1",
    status: "COMPLETED",
    paymentStatus: "UNPAID",
    copagoPaymentMethod: null,
    insurerPaidAt: null,
    durationMin: 45,
    programId: null,
    sessionId: null,
    serviceName: "Kinesiología",
    obraSocial: "OSDE",
    copagoCents: 0,
    osAmountCents: 400_000,
    updatedAt: new Date("2026-10-01T12:00:00Z"),
    scheduledFor: new Date("2026-10-01T13:00:00Z"),
    title: null,
    notes: null,
    idempotencyKey: `idem_${seq}`,
    ...over,
  } as unknown as PatientBookingFull;
}
const rowOf = (html: string, i: number) => html.split('data-testid="fact-row"')[i + 1] ?? "";
const access = (role: "ASSISTANT" | "BILLING" | "PRACTITIONER", practitionerId: string | null = null) => ({
  capabilities: [...capabilitiesFor(role)],
  practitionerId,
});

describe("[F2-U5] Facturación", () => {
  it("copago $ 0 con OS real: «Lo cubre la obra social» y «Cobrar al paciente»; la OS sigue «Pendiente»", () => {
    const html = wrap(<FacturacionView bookings={[factRow()]} loading={false} patchBooking={noop} billingAccess={access("ASSISTANT")} />);
    const row = rowOf(html, 0);
    expect(row).toContain(COPAGO_PAYER_COPY.insurerCovers);
    expect(row).toContain('data-testid="fact-to-patient"');
    expect(row).toContain(">" + COPAGO_PAYER_COPY.patientOption + "<");
    expect(row).toContain("Pendiente");
    expect(row).not.toContain(">Cobrar<");
  });

  it("quien no cobra ese turno ve el rótulo pero no el botón; sin `billingAccess`, falla cerrado", () => {
    const pro = wrap(
      <FacturacionView bookings={[factRow({ practitionerId: "pr_otro" })]} loading={false} patchBooking={noop} billingAccess={access("PRACTITIONER", "pr_mio")} />
    );
    expect(rowOf(pro, 0)).toContain(COPAGO_PAYER_COPY.insurerCovers);
    expect(rowOf(pro, 0)).not.toContain('data-testid="fact-to-patient"');
    const none = wrap(<FacturacionView bookings={[factRow()]} loading={false} patchBooking={noop} />);
    expect(rowOf(none, 0)).not.toContain('data-testid="fact-to-patient"');
  });

  it("no aplica (Particular, copago > 0, cobrado, plan): sin rótulo ni botón", () => {
    const html = wrap(
      <FacturacionView
        bookings={[
          factRow({ obraSocial: "Particular", osAmountCents: 0 }),
          factRow({ copagoCents: 600_000 }),
          factRow({ paymentStatus: "PAID", copagoPaymentMethod: "CASH" }),
        ]}
        loading={false}
        patchBooking={noop}
        billingAccess={access("ASSISTANT")}
      />
    );
    for (const i of [0, 1, 2]) {
      expect(rowOf(html, i)).not.toContain(COPAGO_PAYER_COPY.insurerCovers);
      expect(rowOf(html, i)).not.toContain('data-testid="fact-to-patient"');
    }
    expect(rowOf(html, 1)).toContain(">Cobrar<");
  });
});

function drawerBooking(over: Partial<DrawerBooking & { insurerKey?: string | null }> = {}): DrawerBooking {
  return {
    id: "b1",
    scheduledFor: "2026-10-05T12:00:00.000Z",
    durationMin: 45,
    status: "CONFIRMED",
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

describe("[F2-U6] drawer: fila Copago", () => {
  const render = (b: DrawerBooking, role: "ASSISTANT" | "PRACTITIONER", pid: string | null = null) =>
    wrap(<BillingRows booking={b} caps={capabilitiesFor(role)} viewerPractitionerId={pid} />);

  it("copago $ 0 con OS del catálogo: «Lo cubre la obra social» + «Cobrar al paciente» para quien cobra", () => {
    const html = render(drawerBooking(), "ASSISTANT");
    expect(html).toContain('data-testid="copago-insurer"');
    expect(html).toContain(COPAGO_PAYER_COPY.insurerCovers);
    expect(html).toContain(">" + COPAGO_PAYER_COPY.patientOption + "<");
  });

  it("profesional sobre un turno ajeno: el rótulo sin el botón", () => {
    const html = render(drawerBooking(), "PRACTITIONER", "p_otro");
    expect(html).toContain(COPAGO_PAYER_COPY.insurerCovers);
    expect(html).not.toContain(">" + COPAGO_PAYER_COPY.patientOption + "<");
  });

  it("particular / no la ve / con copago: nada de F2 (sigue «Por cobrar» + «Cobrar» cuando debe)", () => {
    expect(render(drawerBooking({ insurerKey: "particular" }), "ASSISTANT")).not.toContain("copago-insurer");
    expect(render(drawerBooking({ insurerKey: null }), "ASSISTANT")).not.toContain("copago-insurer");
    const owes = render(drawerBooking({ copagoCents: 150_000 }), "ASSISTANT");
    expect(owes).not.toContain("copago-insurer");
    expect(owes).toContain("Por cobrar");
  });
});

describe("[F2-U7] Recepción: el parche tras pasar a la OS", () => {
  it("la fila vuelve con copago $ 0 y la versión nueva: sale de «Por cobrar»; el gate es el de cobrar", () => {
    const b = {
      id: "b1",
      patientId: "pt1",
      practitionerId: "p1",
      status: "COMPLETED",
      paymentStatus: "UNPAID",
      copagoCents: 150_000,
      updatedAt: "2026-11-12T12:00:00.000Z",
      patientName: "Juana",
      insurerKey: "ins_osde",
    } as unknown as BookingDTO;
    expect(copagoOwedCents(b)).toBe(150_000);
    const onChanged = vi.fn();
    const h = receptionCollectHandlers(b, onChanged, vi.fn());
    expect(h.canSetPayer).toBe(true);
    h.onPayerSaved({ updatedAt: "2026-11-12T12:05:00.000Z", copagoCents: 0 });
    const next = onChanged.mock.calls[0][0] as BookingDTO;
    expect(next.copagoCents).toBe(0);
    expect(next.updatedAt).toBe("2026-11-12T12:05:00.000Z");
    expect(next.paymentStatus).toBe("UNPAID");
    expect(copagoOwedCents(next)).toBe(0);
  });
});
