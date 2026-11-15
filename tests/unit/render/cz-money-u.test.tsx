/**
 * [CZ-$U] CZ W1 · la UI de plata (brief CZ 35.4 nota (g)). Consume los campos literales de CZ-$ (`fee`, `feeDueCents`,
 * `copagoCollected`, `depositRefundedAt`, `BOOKING_FEE_COPY.promptCopago`):
 *  - [CZ-$U1] ZB-13: Inicio del portal con la fila «Tenés un cargo pendiente de $X para pagar.» y link a Pagos; sin
 *    cargo, nada. No se suma a «Te falta pagar» (ese número es el de lo atendido: sería doble conteo).
 *  - [CZ-$U2] ZB-4/22: el turno cancelado con un cargo pendiente, DESPUÉS de recargar, dice la pérdida con el copy del
 *    resultado de «Cancelar igual»; el portal con «Ir a Pagos», el invitado con «el consultorio te dice cómo pagarlo».
 *  - [CZ-$U3] ZA-5: «Generar cargo» de la sección del drawer lleva la línea «El copago ya está cobrado.».
 *  - [CZ-$U4] ZA-3: la sección del cargo dice que la seña se reintegró desde Mercado Pago y que el cargo no cambió.
 *  - [CZ-$U5] ZG-2 (4): el chip «Por cobrar» de /sala cuenta lo mismo que el panel (`cashWithFees`): también los cargos.
 *
 * Símbolos reales (pages, vistas, lógica pura); se mockea solo el borde de server y la navegación, como `pp-zf2`.
 * TZ=UTC: las fechas salen en hora AR.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReactElement } from "react";

const h = vi.hoisted(() => ({
  shell: null as unknown,
  details: new Map<string, unknown>(),
  extras: { plan: null as unknown, dueCents: 0, feeDueCents: 0 },
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/portal/c/palermo",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
}));
vi.mock("next/headers", () => ({ cookies: () => ({ get: () => undefined }), headers: () => new Headers({}) }));
vi.mock("@/lib/portal-clinic-shell-internal", () => ({ loadPortalClinicShell: async () => h.shell }));
vi.mock("@/lib/portal-bookings-internal", () => ({
  getPortalBookings: async () => [],
  getPortalBookingDetail: async (_slug: string, id: string) => h.details.get(id) ?? null,
}));
vi.mock("@/components/portal/clinic/home-data", () => ({
  loadClinicHomeExtras: async () => ({ plan: null, dueCents: h.extras.dueCents, feeDueCents: h.extras.feeDueCents }),
}));
vi.mock("@/lib/portal-booking-manage", () => ({
  cancelPortalBookingAction: async () => ({ ok: true, data: { replay: false, refund: null } }),
  notifyPortalCannotAttendAction: async () => ({ ok: true, data: { replay: false, notifiedAtIso: new Date().toISOString() } }),
  startPortalBookingPaymentAction: async () => ({ ok: false, error: "x", code: "generic" }),
}));
vi.mock("@/lib/booking-fees", () => ({}));
vi.mock("@/lib/client-error-report", () => ({ reportClientError: () => {} }));

import ClinicHomePage from "@/app/(portal)/portal/c/[slug]/page";
import ClinicBookingPage from "@/app/(portal)/portal/c/[slug]/turnos/[id]/page";
import { GuestBookingView } from "@/components/booking/manage/guest-booking";
import { HOME_FEE_COPY } from "@/components/portal/clinic/home-cards";
import { FEE_SECTION_COPY, FeeSectionBody, depositRefundOf, feeRowView, generatePromptOf } from "@/components/agenda/booking-drawer/fee-section";
import { cashWithFees, feeOwedCents } from "@/components/sala/desk/desk-fee-cash";
import { deskEntries, deskFilters, deskViewer, matchesDeskFilter } from "@/lib/reception-desk-state";
import { portalClinicNav } from "@/lib/portal-nav";
import { SELF_SERVICE_COPY } from "@/lib/portal-self-service-copy";
import { BOOKING_FEE_COPY } from "@/lib/booking-fees-types";
import { formatARS } from "@/lib/format";
import { clinicPayments } from "@/lib/portal-paths";
import type { BookingDTO } from "@/components/agenda/agenda-utils";
import type { FeeDueMap } from "@/components/agenda/reception/fee-due-chip";
import type { BookingFeeView, BookingFeesData } from "@/lib/booking-fees-internal";
import type { PortalBookingDetailResult } from "@/lib/portal-bookings-internal";

const ROOT = process.cwd();
const SLUG = "palermo";
const DAY = 86_400_000;
const now = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const render = async (el: Promise<ReactElement> | ReactElement) => renderToStaticMarkup(await el);
/** `renderToStaticMarkup` escapa el texto: comparo contra el HTML del literal. */
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");

const CTX = {
  slug: SLUG,
  name: "Kine Palermo",
  vertical: "KINESIOLOGY" as const,
  palette: "mint" as const,
  logoUrl: null,
  contact: { whatsapp: "+5491122223333", phone: "011 4444-5555" },
  windows: { cancelMinMinutes: 1440, rescheduleMinMinutes: 720 },
  dayReminderHour: null,
  payments: { policyMode: "OPTIONAL" as const, planPaymentMode: "PER_BOOKING" as const, mpConnected: true },
  modules: ["planes", "ejercicios", "turneroPublico"] as ("planes" | "ejercicios" | "turneroPublico")[],
  bookingOpen: true,
  surfacesOpen: true,
};

function shell() {
  return {
    userId: "user-1",
    ctx: CTX,
    nav: portalClinicNav(SLUG, new Set(CTX.modules), { hasPlan: false, hasSharedExercises: false, bookingOpen: true }),
    patient: { firstName: "Lucía", initials: "LF" },
    clinics: [{ slug: SLUG, name: CTX.name, palette: "mint" as const, logoUrl: null, nextBookingIso: null }],
    install: { scope: "clinic" as const, slug: SLUG, manifest: `/portal/c/${SLUG}/manifest.webmanifest`, pwaScope: `/portal/c/${SLUG}/` },
  };
}

type Fee = { kind: "NO_SHOW" | "LATE_CANCEL"; amountCents: number; status: "PENDING" | "PAID"; owedCents: number } | null;

/** Turno cancelado por el paciente («Cancelar igual»), ya recargado: el DTO trae el cargo vivo (`fee`, de CZ-$). */
function cancelledDetail(id: string, fee: Fee, viewer: "patient" | "guest" = "patient"): PortalBookingDetailResult {
  const { contact: _contact, ...clinic } = CTX;
  void _contact;
  return {
    viewer,
    clinic,
    booking: {
      bookingId: id,
      scheduledForIso: iso(now + 2 * 3_600_000),
      durationMin: 45,
      status: "CANCELLED",
      serviceName: "Consulta de osteopatía",
      practitionerName: "Lic. Carolina Ríos",
      locationName: "Sede Gorriti",
      locationAddress: null,
      paidOnlineCents: 0,
      copagoCents: null,
      isPlanBooking: false,
      clinicContact: null,
      cancelledBy: "patient",
      refund: null,
      pay: { kind: "unavailable", bookingId: id, reason: "status", message: "" },
      calendar: null,
      policyNotice: null,
      fee,
      selfService: { cancel: { mode: null, reason: "not-active" }, reschedule: { kind: "unavailable", reason: "not-active" }, needsClinicContact: false },
    },
  } as unknown as PortalBookingDetailResult;
}

beforeEach(() => {
  h.shell = shell();
  h.details.clear();
  h.extras = { plan: null, dueCents: 0, feeDueCents: 0 };
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("[CZ-$U1] ZB-13: Inicio del portal con el cargo pendiente", () => {
  it("el copy es el literal de la decisión 8", () => {
    expect(HOME_FEE_COPY.pending(formatARS(2_000_00))).toBe(`Tenés un cargo pendiente de ${formatARS(2_000_00)} para pagar.`);
  });

  it("con cargo: la fila con el monto y link a Pagos; «Te falta pagar» no lo suma (sin doble conteo)", async () => {
    h.extras = { plan: null, dueCents: 6_000_00, feeDueCents: 2_000_00 };
    const html = await render(ClinicHomePage({ params: { slug: SLUG } }));
    expect(html).toContain('data-home-fee=""');
    expect(html).toContain(esc(HOME_FEE_COPY.pending(formatARS(2_000_00))));
    // La etiqueta <a> de la fila (el orden de los atributos no importa).
    const row = html.match(/<a [^>]*data-home-fee=""[^>]*>/)?.[0] ?? "";
    expect(row).toContain(`href="${clinicPayments(SLUG)}"`);
    // La fila de lo atendido sigue con SU número (no 8.000).
    expect(html).toContain(formatARS(6_000_00));
    expect(html).not.toContain(formatARS(8_000_00));
  });

  it("sin cargo (o 0 / negativo / no entero): nada", async () => {
    for (const v of [0, -100, Number.NaN]) {
      h.extras = { plan: null, dueCents: 0, feeDueCents: v };
      const html = await render(ClinicHomePage({ params: { slug: SLUG } }));
      expect(html).not.toContain('data-home-fee=""');
    }
  });
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("[CZ-$U2] ZB-4/22: el turno cancelado dice la pérdida después de recargar", () => {
  // Multa de $ 5.000 con $ 1.000 de seña descontada: se deben $ 4.000 (lo que dijo «Cancelar igual»), no $ 5.000.
  const owed = { kind: "LATE_CANCEL" as const, amountCents: 5_000_00, status: "PENDING" as const, owedCents: 4_000_00 };

  it("portal: el copy de «Cancelar igual» con cuenta y el link «Ir a Pagos»", async () => {
    h.details.set("c", cancelledDetail("c", owed));
    const html = await render(ClinicBookingPage({ params: { slug: SLUG, id: "c" } }));
    const text = SELF_SERVICE_COPY.cancelled.forfeit({ forfeitCents: 0, feeOwedCents: 4_000_00 }, true);
    expect(html).toContain(esc(text));
    expect(html).toContain('data-cancelled-fee=""');
    expect(html).toContain(`href="${clinicPayments(SLUG)}"`);
  });

  it("portal: cargo perdonado o cobrado, o sin cargo → como antes (sin pérdida ni link)", async () => {
    // (El DTO no trae un cargo perdonado: `portalBookingFeeOf` lo deja en null.)
    for (const fee of [null, { ...owed, status: "PAID" as const, owedCents: 0 }]) {
      h.details.set("c", cancelledDetail("c", fee));
      const html = await render(ClinicBookingPage({ params: { slug: SLUG, id: "c" } }));
      expect(html).not.toContain('data-cancelled-fee=""');
      expect(html).toContain(esc(SELF_SERVICE_COPY.cancelled.noMoney));
    }
  });

  it("invitado: el copy sin cuenta («el consultorio te dice cómo pagarlo»), sin link a Pagos", async () => {
    const res = cancelledDetail("g", owed, "guest");
    const html = await render(<GuestBookingView res={res} manageLink={null} now={new Date(now)} userAgent={null} />);
    expect(html).toContain(esc(SELF_SERVICE_COPY.cancelled.forfeit({ forfeitCents: 0, feeOwedCents: 4_000_00 }, false)));
    expect(html).not.toContain("/pagos");
  });
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const noop = () => {};
const view = (o: Partial<BookingFeeView> = {}): BookingFeeView =>
  ({
    id: "fee1",
    bookingId: "b1",
    patientId: "p1",
    kind: "NO_SHOW",
    status: "PAID",
    origin: "STAFF",
    amountCents: 5_000_00,
    depositAppliedCents: 2_000_00,
    owedCents: 0,
    paidVia: "DEPOSIT",
    paymentMethod: null,
    paidAt: "2026-11-10T13:30:00.000Z",
    waivedAt: null,
    waiveReason: null,
    createdAt: "2026-11-10T13:30:00.000Z",
    updatedAt: "2026-11-10T13:30:00.000Z",
    scheduledFor: "2026-11-10T13:30:00.000Z",
    concept: "Cargo por ausencia del turno del lun 10/11 10:30",
    link: null,
    can: { collect: false, uncollect: false, waive: false, resend: false },
    ...o,
  }) as BookingFeeView;

describe("[CZ-$U3] ZA-5: «Generar cargo» con el copago cobrado a mano", () => {
  const q = { kind: "NO_SHOW" as const, quoteCents: 5_000_00, prepaidCents: 0, depositAppliedCents: 0, owedCents: 5_000_00 };

  it("el literal de CZ-$ es el de la decisión 9", () => {
    expect(BOOKING_FEE_COPY.promptCopago).toBe("El copago ya está cobrado.");
  });

  it("suma la línea solo con `copagoCollected`; sin ella, la pregunta de siempre", () => {
    expect(generatePromptOf(q).message).toBeUndefined();
    expect(generatePromptOf(q, false).message).toBeUndefined();
    expect(generatePromptOf(q, true).message).toBe(BOOKING_FEE_COPY.promptCopago);
    const withDeposit = { ...q, prepaidCents: 2_000_00, depositAppliedCents: 2_000_00, owedCents: 3_000_00 };
    expect(generatePromptOf(withDeposit, true).message).toBe(`${BOOKING_FEE_COPY.promptDiscount(2_000_00, 3_000_00)} ${BOOKING_FEE_COPY.promptCopago}`);
  });

  it("el componente pasa `copagoCollected` del lector a la pregunta", () => {
    const src = readFileSync(join(ROOT, "components/agenda/booking-drawer/fee-section.tsx"), "utf8");
    expect(src).toMatch(/generatePromptOf\(quote, data\.copagoCollected/);
  });
});

describe("[CZ-$U4] ZA-3: la seña reintegrada desde el panel de Mercado Pago queda dicha en la sección del cargo", () => {
  // 12/11 23:30 AR = 13/11 02:30 UTC.
  const AT = "2026-11-13T02:30:00.000Z";
  const data = (fees: BookingFeeView[], o: Partial<BookingFeesData> = {}): BookingFeesData => ({ fees, generate: null, ...o });

  it("copy literal con el monto reintegrado y el día en hora AR, en el cargo vivo", () => {
    const f = view();
    const refund = depositRefundOf(data([f], { depositRefundedAt: AT, depositRefundedCents: 2_000_00 }), f);
    expect(refund).toEqual({ at: AT, cents: 2_000_00 });
    const v = feeRowView(f, undefined, refund);
    expect(v.details).toContain(`La seña de ${formatARS(2_000_00)} se reintegró desde Mercado Pago el 12/11: el cargo no cambió.`);
    expect(v.details).toContain(FEE_SECTION_COPY.depositRefunded(formatARS(2_000_00), "12/11"));
    // Ya no dice «Se descontó la seña»: esa seña volvió al paciente.
    expect(v.details).not.toContain(FEE_SECTION_COPY.discounted(formatARS(2_000_00)));
  });

  it("render: la línea sale en la sección; sin reintegro, perdonado o sin seña aplicada, como antes", () => {
    const props = { busyKey: null, collecting: null, method: null, methodError: null, onAction: noop, onMethod: noop, onCollectConfirm: noop, onCollectCancel: noop, onGenerate: noop };
    const line = esc(FEE_SECTION_COPY.depositRefunded(formatARS(2_000_00), "12/11"));
    const withRefund = renderToStaticMarkup(<FeeSectionBody data={data([view()], { depositRefundedAt: AT, depositRefundedCents: 2_000_00 })} {...props} />);
    expect(withRefund).toContain(line);
    expect(renderToStaticMarkup(<FeeSectionBody data={data([view()])} {...props} />)).not.toContain("reintegró");
    const waived = view({ status: "WAIVED", waiveReason: "manual", waivedAt: AT });
    expect(depositRefundOf(data([waived], { depositRefundedAt: AT, depositRefundedCents: 2_000_00 }), waived)).toBeNull();
    const noDeposit = view({ depositAppliedCents: 0 });
    expect(depositRefundOf(data([noDeposit], { depositRefundedAt: AT, depositRefundedCents: 2_000_00 }), noDeposit)).toBeNull();
    expect(depositRefundOf(data([view()], { depositRefundedAt: AT, depositRefundedCents: 0 }), view())).toBeNull();
    expect(feeRowView(view()).details).toContain(FEE_SECTION_COPY.discounted(formatARS(2_000_00)));
  });
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("[CZ-$U5] ZG-2 (4): el chip «Por cobrar» de /sala cuenta los cargos como el panel", () => {
  const D = "2026-11-14";
  const at = (hh: string) => new Date(`${D}T${hh}:00-03:00`).toISOString();
  const NOW = new Date(`${D}T10:42:00-03:00`);
  const dto = (id: string, over: Partial<BookingDTO> = {}): BookingDTO =>
    ({
      id,
      scheduledFor: at("09:00"),
      durationMin: 45,
      status: "CONFIRMED",
      serviceId: "s",
      serviceName: "Kinesiología",
      serviceColor: "#3d74b5",
      practitionerId: "p1",
      patientId: `pat-${id}`,
      patientName: `Paciente ${id}`,
      patientCondition: null,
      obraSocial: "Particular",
      copagoCents: 600_000,
      updatedAt: at("08:00"),
      notes: null,
      title: null,
      description: null,
      patientAccess: "full",
      arrivedAt: null,
      attendingAt: null,
      calledAt: null,
      paymentStatus: "UNPAID",
      ...over,
    }) as BookingDTO;
  // «a» debe copago (p1); «ajeno» debe copago de p2; «aus» Ausente con cargo; «aus2» el mismo paciente; «cancel» cancelado
  // con cargo (no entra); «nada» no debe.
  const rows = [
    dto("a", { status: "COMPLETED" }),
    dto("ajeno", { status: "COMPLETED", practitionerId: "p2" }),
    dto("aus", { status: "NO_SHOW", patientId: "pat-x", scheduledFor: at("08:00") }),
    dto("aus2", { status: "NO_SHOW", patientId: "pat-x", scheduledFor: at("09:45") }),
    dto("cancel", { status: "CANCELLED", patientId: "pat-y", scheduledFor: at("08:30") }),
    dto("nada", { status: "COMPLETED", paymentStatus: "PAID", copagoPaymentMethod: "CASH" }),
  ];
  const dues: FeeDueMap = new Map([
    ["pat-x", { owedCents: 500_000, count: 1 }],
    ["pat-y", { owedCents: 200_000, count: 1 }],
  ]);
  const count = (viewer: ReturnType<typeof deskViewer>, d: FeeDueMap) => {
    const es = deskEntries(rows, NOW, viewer);
    const cash = { viewer, feeOwed: (pid: string | null) => feeOwedCents(d, pid) > 0 };
    return { chip: es.filter((e) => matchesDeskFilter(e, "por-cobrar", cash)).length, panel: cashWithFees(es, viewer, d).entries.length, es };
  };

  it("Secretaria: el chip = el panel, con el Ausente que debe el cargo (y sin el cancelado)", () => {
    const sec = deskViewer(null, ["agenda.reception", "agenda.operateAll", "billing.collect"]);
    const c = count(sec, dues);
    expect(c.chip).toBe(c.panel);
    expect(c.chip).toBe(4); // a, ajeno, aus, aus2
    const sinDeudas = count(sec, new Map());
    expect(sinDeudas.chip).toBe(sinDeudas.panel);
    expect(sinDeudas.chip).toBe(2);
  });

  it("profesional que cobra lo suyo: el chip tampoco cuenta el copago ajeno que el panel no lista", () => {
    const pro = deskViewer("p1", ["agenda.reception", "billing.collectOwn"]);
    const c = count(pro, dues);
    expect(c.chip).toBe(c.panel);
    expect(deskFilters(pro.canCollect).some((f) => f.id === "por-cobrar")).toBe(true);
  });

  it("sin opciones, `matchesDeskFilter` es el de siempre (solo copago, sin mirar el viewer)", () => {
    const sec = deskViewer(null, ["agenda.reception", "agenda.operateAll", "billing.collect"]);
    const es = deskEntries(rows, NOW, sec);
    expect(es.filter((e) => matchesDeskFilter(e, "por-cobrar")).map((e) => e.row.id).sort()).toEqual(["a", "ajeno"]);
  });

  it("la Lista usa el mismo criterio para el contador y para la tabla", () => {
    const src = readFileSync(join(ROOT, "components/sala/desk/desk-list.tsx"), "utf8");
    expect(src.match(/matchesDeskFilter\(e, [^)]*, cashFilter\)/g)?.length).toBe(2);
  });
});
