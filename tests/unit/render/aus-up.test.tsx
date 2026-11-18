/**
 * [AUS-UP] BC3 W3 · la cara del paciente de C-AUS4 y C-AUS10 (render, sin DOM: `renderToStaticMarkup`).
 *
 *   [AUS-UP1] portal, tarde con seña o multa (`forfeit`): «Cancelar igual» y la hoja «¿Cancelar igual?» con la pérdida
 *             TAL CUAL la armó el server (sin reintegro); sin «Avisar que no puedo ir».
 *   [AUS-UP2] portal, tarde sin penalidad (`whatsapp`): SIN botón de cancelar ni hoja; el mensaje armado con «Copiar»,
 *             el WhatsApp clickeable (el `wa.me` del server, con el mensaje) y el teléfono.
 *             [AUS-UP2b/2c] (dados vuelta por el integrador W3 al aplicar el handoff): la page del detalle sin accesos repetidos y con
 *             el aviso de la política.
 *   [AUS-UP3] turno de plan: como PP («Avisar que no puedo ir», sin cancelar).
 *   [AUS-UP4] lo que confirma «Cancelar igual» = los 3 números de la decisión (R5), y a tiempo lo de siempre.
 *   [AUS-UP5] link de gestión del invitado: las dos ramas tardías, sin accesos duplicados, y el aviso de la política.
 *   [AUS-UP6] turnero: el resumen muestra el aviso de la política del profesional elegido (con el servicio, el de ese
 *             servicio); sin profesional, nada.
 *   [AUS-UP7] resultado: `/ok` pide el aviso (`{ policyNotice: true }`) y la pantalla lo pinta con el turno en pie; el
 *             poller no lo borra; sin aviso o con el pago caído, nada.
 *
 * Se mockea solo el borde de server (las lecturas, las actions `"use server"`) y la navegación de Next.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";

const h = vi.hoisted(() => ({
  details: new Map<string, unknown>(),
  guest: null as unknown,
  status: null as unknown,
  statusOpts: [] as unknown[],
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/portal/c/palermo/turnos/x",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
}));
vi.mock("next/headers", () => ({
  headers: () => new Headers({ "user-agent": "Mozilla/5.0" }),
  cookies: () => ({ get: () => undefined }),
}));
vi.mock("@/lib/portal-bookings-internal", () => ({
  getPortalBookingDetail: async (_slug: string, id: string) => h.details.get(id) ?? null,
  getGuestBookingDetail: async () => h.guest,
}));
vi.mock("@/lib/portal-clinic-shell-internal", () => ({
  loadPortalClinicShell: async () => ({ nav: { canBook: true } }),
}));
vi.mock("@/components/booking/manage/guest-manage-internal", () => ({
  guestExpiredClinic: async () => null,
  guestManageLink: () => null,
}));
vi.mock("@/lib/portal-booking-manage", () => ({
  cancelPortalBookingAction: async () => ({ ok: true, data: { replay: false, refund: null } }),
  notifyPortalCannotAttendAction: async () => ({ ok: true, data: { replay: false, notifiedAtIso: new Date().toISOString() } }),
  startPortalBookingPaymentAction: async () => ({ ok: false, error: "x", code: "generic" }),
}));
vi.mock("@/lib/public-booking-read-internal", () => ({
  getPublicBookingStatus: async (_id: string, opts?: unknown) => {
    h.statusOpts.push(opts);
    return h.status;
  },
}));
vi.mock("@/lib/public-booking-return-internal", () => ({
  confirmReturnedPayment: async () => undefined,
  returnedPaymentId: () => null,
  loadPublicPayRetry: async () => null,
}));
vi.mock("@/lib/public-booking", () => ({
  listPublicSlots: vi.fn(async () => []),
  listPublicSlotWindow: vi.fn(async () => ({ days: [], nextFrom: null, reachedEnd: true, skippedFrom: null })),
  findFirstPublicSlot: vi.fn(async () => null),
  submitPublicBooking: vi.fn(),
  getInsuredContact: vi.fn(async () => ({ ok: false, reason: "none" })),
}));

import ClinicBookingPage from "@/app/(portal)/portal/c/[slug]/turnos/[id]/page";
import GuestManagePage from "@/app/(booking)/booking/[id]/gestionar/page";
import BookingOkPage from "@/app/(booking)/booking/[id]/ok/page";
import { BookingCancelAction, cancelExpectedFor } from "@/components/portal/clinic/booking-manage";
import { manageTexts } from "@/components/portal/clinic/booking-manage-texts";
import { BookingResult } from "@/components/booking/booking-result";
import { SummaryAside } from "@/components/booking/public-booking-wizard";
import { checkoutCopyFor } from "@/lib/public-wizard-state";
import { SELF_SERVICE_COPY } from "@/lib/portal-self-service-copy";
import { lateCancelContact } from "@/lib/booking-fee-message-logic";
import type { PortalBookingDetailResult } from "@/lib/portal-bookings-internal";
import type { CancelDecision, RescheduleVerdict } from "@/lib/portal-self-service-types";
import type { PublicBookingStatus, PublicClinic } from "@/lib/public-booking-types";

const DAY = 86_400_000;
const now = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const CONTACT = { whatsapp: "+5491122223333", phone: "011 4444-5555" };
const WHEN = iso(now + 6 * 3_600_000);
const late = { reason: "late" as const, rescheduledLate: false, alreadyNotified: false, notifiedAtIso: null };
const LINES = ["Perdés la seña de $ 5.000.", "Se te cobra un cargo de $ 3.000."];
const forfeit: CancelDecision = {
  mode: "forfeit",
  ...late,
  forfeitCents: 500_000,
  feeCents: 800_000,
  feeOwedCents: 300_000,
  lines: LINES,
  confirmLabel: "Cancelar igual",
};
const contactView = lateCancelContact(CONTACT, WHEN);
const whatsapp: CancelDecision = { mode: "whatsapp", ...late, ...contactView };
const noReschedule: RescheduleVerdict = { kind: "contact", reason: "out-of-window" };
const POLICY = ["Podés cancelar o cambiar el turno hasta 24 h antes.", "Si cancelás con menos de 24 h, perdés la seña.", "Si no venís, se cobra un cargo de $ 8.000."];

const CLINIC = {
  slug: "palermo",
  name: "Kine Palermo",
  vertical: "KINESIOLOGY" as const,
  palette: "mint" as const,
  logoUrl: null,
  windows: { cancelMinMinutes: 1440, rescheduleMinMinutes: 720 },
  dayReminderHour: null,
  payments: { policyMode: "OPTIONAL" as const, planPaymentMode: "PER_BOOKING" as const, mpConnected: true },
  modules: ["turneroPublico"] as ("planes" | "ejercicios" | "turneroPublico")[],
  bookingOpen: true,
  surfacesOpen: true,
};

function detail(
  viewer: "patient" | "guest",
  id: string,
  cancel: CancelDecision,
  o: Partial<PortalBookingDetailResult["booking"]> = {},
): PortalBookingDetailResult {
  const reschedule = noReschedule;
  const needs = cancel.mode !== "refund" && cancel.mode !== "cancel" && cancel.mode !== "forfeit" ? true : reschedule.kind === "contact";
  return {
    viewer,
    clinic: CLINIC,
    booking: {
      bookingId: id,
      scheduledForIso: WHEN,
      durationMin: 45,
      status: "CONFIRMED",
      serviceName: "Consulta de osteopatía",
      practitionerName: "Lic. Carolina Ríos",
      locationName: "Sede Gorriti",
      locationAddress: null,
      paidOnlineCents: 0,
      copagoCents: null,
      isPlanBooking: false,
      clinicContact: needs ? CONTACT : null,
      cancelledBy: null,
      refund: null,
      pay: { kind: "unavailable", bookingId: id, reason: "off", message: "Este consultorio no tiene pagos online." },
      calendar: null,
      policyNotice: POLICY,
      ...o,
      selfService: { cancel, reschedule, needsClinicContact: needs },
    } as PortalBookingDetailResult["booking"],
  } as PortalBookingDetailResult;
}

const render = async (el: Promise<unknown> | unknown) => renderToStaticMarkup((await el) as ReactElement);
const portal = (id: string) => render(ClinicBookingPage({ params: { slug: "palermo", id } }));
const guest = () => render(GuestManagePage({ params: { id: "g1" }, searchParams: {} }));
const count = (html: string, needle: string) => html.split(needle).length - 1;

beforeEach(() => {
  h.details.clear();
  h.guest = null;
  h.status = null;
  h.statusOpts = [];
});

describe("[AUS-UP1] portal · tarde con seña o multa (forfeit)", () => {
  it("«Cancelar igual» + hoja «¿Cancelar igual?» con la pérdida del server, sin reintegro ni «Avisar»", async () => {
    h.details.set("f", detail("patient", "f", forfeit));
    const html = await portal("f");
    expect(html).toContain("data-cancel-forfeit");
    expect(html).toContain(">Cancelar igual<");
    expect(html).toContain(SELF_SERVICE_COPY.forfeitSheet.title);
    for (const l of LINES) expect(html).toContain(l);
    expect(html).toContain(SELF_SERVICE_COPY.forfeitSheet.dismiss);
    expect(html).not.toContain("Te devolvemos");
    expect(html).not.toContain(SELF_SERVICE_COPY.actions.notify);
    expect(html).not.toContain(SELF_SERVICE_COPY.cancelSheet.title);
  });
});

describe("[AUS-UP2] portal · tarde sin penalidad (whatsapp)", () => {
  it("sin botón de cancelar ni hoja; mensaje con «Copiar», WhatsApp armado clickeable y teléfono", async () => {
    h.details.set("w", detail("patient", "w", whatsapp));
    const html = await portal("w");
    expect(html).toContain("data-late-contact");
    expect(html).toContain(SELF_SERVICE_COPY.lateContact.title);
    expect(html).toContain(contactView.message);
    expect(html).toContain(SELF_SERVICE_COPY.lateContact.copyMessage);
    expect(contactView.whatsappHref).toContain("text=");
    expect(html).toContain(`href="${contactView.whatsappHref!.replace(/&/g, "&amp;")}"`);
    expect(html).toContain(contactView.whatsappLabel!);
    expect(html).toContain(`href="${contactView.phoneHref}"`);
    expect(html).toContain(contactView.phoneLabel!);
    expect(html).not.toContain(SELF_SERVICE_COPY.actions.cancel);
    expect(html).not.toContain(SELF_SERVICE_COPY.actions.notify);
    expect(html).not.toContain("data-confirm-cancel");
  });

  it("sin WhatsApp ni teléfono usables: solo el mensaje (nada clickeable inventado)", async () => {
    const bare: CancelDecision = { mode: "whatsapp", ...late, ...lateCancelContact(null, WHEN) };
    h.details.set("b", detail("patient", "b", bare));
    const html = await portal("b");
    expect(html).toContain(lateCancelContact(null, WHEN).message);
    expect(html).not.toContain("data-late-contact-chat");
    expect(html).not.toContain("data-late-contact-phone");
  });

  // Lo da vuelta el integrador W3 al aplicar «AUS-UP (W3) → integrador W3» en la page del detalle (archivo sin dueño):
  // `showClinicContact(b.selfService)` en vez de `needsClinicContact`, como ya hace el invitado ([AUS-UP5]).
  it("[AUS-UP2b] sin los accesos genéricos repetidos (un solo WhatsApp, el del mensaje armado)", async () => {
    h.details.set("w", detail("patient", "w", whatsapp));
    const html = await portal("w");
    expect(count(html, "https://wa.me/")).toBe(1);
    expect(html).not.toContain("data-clinic-contact");
  });

  // Ídem: el aviso de la política del profesional en el detalle del portal (C-AUS10), sin repetir la línea de plazos.
  it("[AUS-UP2c] el aviso de la política del profesional en el detalle del portal", async () => {
    h.details.set("f", detail("patient", "f", forfeit));
    const html = await portal("f");
    expect(html).toContain("data-policy-notice");
    expect(html).toContain(POLICY[2]);
    expect(html).not.toContain(POLICY[0]);
  });
});

describe("[AUS-UP3] turno de plan: como PP", () => {
  it("«Avisar que no puedo ir», sin «Cancelar turno» ni «Cancelar igual»", async () => {
    const notify: CancelDecision = { mode: "notify", reason: "plan-booking", alreadyNotified: false, notifiedAtIso: null };
    h.details.set("p", detail("patient", "p", notify, { isPlanBooking: true, policyNotice: null }));
    const html = await portal("p");
    expect(html).toContain(SELF_SERVICE_COPY.actions.notify);
    expect(html).not.toContain(SELF_SERVICE_COPY.actions.cancel);
    expect(html).not.toContain("Cancelar igual");
    expect(html).not.toContain("data-late-contact");
  });
});

// [CF6-PSM-ZF2-1] CF6b PSM-E2E-H1 / ZB-4 (C-PSM13): el aviso DEL PLAN es una sola línea (`planPolicyNotice`, sin la de plazos).
// Antes `PolicyNotice` hacía `slice(1)` y en un turno de plan no se veía nada; el suelto sigue salteando la de plazos.
describe("[CF6-PSM-ZF2-1] turno de plan: el aviso del plan se ve entero en el detalle del portal", () => {
  const PLAN_LINE = "Si no venís, se cobra un cargo de $ 5.000, que se suma a lo que debés del plan.";
  const notify: CancelDecision = { mode: "notify", reason: "plan-booking", alreadyNotified: false, notifiedAtIso: null };

  it("la única línea del plan se pinta (no la descarta el corte de la línea de plazos)", async () => {
    h.details.set("p", detail("patient", "p", notify, { isPlanBooking: true, policyNotice: [PLAN_LINE] }));
    const html = await portal("p");
    expect(html).toContain("data-policy-notice");
    expect(html).toContain(PLAN_LINE);
    expect(count(html, "data-policy-notice")).toBe(1);
  });

  it("control: el turno suelto sigue sin repetir la línea de plazos; cancelado, sin aviso", async () => {
    h.details.set("f", detail("patient", "f", forfeit));
    const loose = await portal("f");
    expect(loose).toContain(POLICY[2]);
    expect(loose).not.toContain(POLICY[0]);
    h.details.set("c", detail("patient", "c", notify, { isPlanBooking: true, status: "CANCELLED", policyNotice: [PLAN_LINE] }));
    expect(await portal("c")).not.toContain("data-policy-notice");
  });
});

describe("[AUS-UP4] lo que se confirma (R5)", () => {
  it("forfeit → los 3 números TAL CUAL; refund/cancel → lo de PP; el resto no confirma nada", () => {
    expect(cancelExpectedFor(forfeit)).toEqual({ mode: "forfeit", forfeitCents: 500_000, feeCents: 800_000, feeOwedCents: 300_000 });
    expect(
      cancelExpectedFor({ mode: "refund", reason: "in-window", refundCents: 612_350, refundSubject: "deposit", deadlineIso: iso(now + DAY) }),
    ).toEqual({ mode: "refund", refundCents: 612_350 });
    expect(cancelExpectedFor({ mode: "cancel", reason: "in-window", deadlineIso: iso(now + DAY) })).toEqual({ mode: "cancel", refundCents: 0 });
    expect(cancelExpectedFor(whatsapp)).toBeNull();
    expect(cancelExpectedFor({ mode: "notify", reason: "plan-booking", alreadyNotified: false, notifiedAtIso: null })).toBeNull();
  });
});

describe("[AUS-UP5] link de gestión del invitado", () => {
  it("whatsapp: el bloque del mensaje, UN solo acceso de WhatsApp (sin los accesos genéricos repetidos) y sin cancelar", async () => {
    h.guest = detail("guest", "g1", whatsapp);
    const html = await guest();
    expect(html).toContain("data-late-contact");
    expect(html).toContain(contactView.message);
    expect(count(html, "https://wa.me/")).toBe(1);
    expect(html).not.toContain("data-clinic-contact");
    expect(html).not.toContain(SELF_SERVICE_COPY.actions.cancel);
  });

  it("forfeit: «Cancelar igual» con la pérdida; el aviso de la política del profesional (sin repetir la línea de plazos)", async () => {
    h.guest = detail("guest", "g1", forfeit);
    const html = await guest();
    expect(html).toContain(">Cancelar igual<");
    for (const l of LINES) expect(html).toContain(l);
    expect(html).toContain("data-policy-notice");
    expect(html).toContain(POLICY[1]);
    expect(html).toContain(POLICY[2]);
    expect(html).not.toContain(POLICY[0]);
  });

  it("sin aviso (null) o solo la línea de plazos: no se pinta el bloque", async () => {
    h.guest = detail("guest", "g1", forfeit, { policyNotice: null });
    expect(await guest()).not.toContain("data-policy-notice");
    h.guest = detail("guest", "g1", forfeit, { policyNotice: [POLICY[0]] });
    expect(await guest()).not.toContain("data-policy-notice");
  });
});

describe("[AUS-UP6] turnero: aviso de la política en el resumen", () => {
  const pro = (id: string) => ({ id, name: `Lic. ${id}`, specialty: null, licenseNumber: null, yearsExp: null, acceptedInsurerIds: [] });
  const clinic: PublicClinic = {
    slug: "demo",
    name: "Kine Demo",
    legalName: null,
    palette: "sky",
    practitioners: [pro("Ana"), pro("Beto")],
    services: [
      { id: "S", name: "Sesión", description: null, durationMin: 45, priceCents: 1_500_000, practitionerId: null, practitionerIds: ["Ana", "Beto"] },
    ],
    insurers: [],
    bookingPolicies: {
      Ana: { lines: ["Podés cancelar hasta 24 h antes.", "Si no venís, se cobra un cargo del 50 % del precio de la sesión."], byService: { S: ["Podés cancelar hasta 24 h antes.", "Si no venís, se cobra un cargo de $ 7.500."] } },
    },
  };
  const checkout = checkoutCopyFor({ payment: null, priceCents: 1_500_000 });
  const aside = (practitioner: PublicClinic["practitioners"][number] | null, withService: boolean) =>
    renderToStaticMarkup(
      <SummaryAside
        clinic={clinic}
        practitioner={practitioner}
        anyPractitioner={false}
        service={withService ? clinic.services[0] : null}
        slotISO={null}
        location={null}
        checkout={checkout}
      />,
    );

  it("con profesional y servicio: las líneas de ese servicio (el cargo en pesos)", () => {
    const html = aside(clinic.practitioners[0], true);
    expect(html).toContain("data-policy-notice");
    expect(html).toContain("Si no venís, se cobra un cargo de $ 7.500.");
    expect(html).not.toContain("50 %");
  });

  it("sin profesional, o profesional sin aviso: nada", () => {
    expect(aside(null, true)).not.toContain("data-policy-notice");
    expect(aside(clinic.practitioners[1], true)).not.toContain("data-policy-notice");
  });
});

describe("[AUS-UP7] resultado y /ok", () => {
  const base: PublicBookingStatus = {
    bookingId: "bk_1",
    status: "CONFIRMED",
    paymentStatus: "UNPAID",
    tenantSlug: "norte",
    tenantName: "Consultorio Norte",
    serviceName: "Kinesiología",
    practitionerName: "Ana Pérez",
    scheduledFor: "2026-10-14T23:30:00.000Z",
    durationMin: 45,
    patientInitials: "J. P.",
    amountCents: 1_500_000,
    onlinePayment: false,
  };

  it("/ok pide el aviso (+1 solo ahí) y lo pinta con el turno reservado", async () => {
    h.status = { ...base, policyNotice: POLICY };
    const html = await render(BookingOkPage({ params: { id: "bk_1" }, searchParams: {} }));
    expect(h.statusOpts).toEqual([{ policyNotice: true }]);
    expect(html).toContain("data-policy-notice");
    for (const l of POLICY) expect(html).toContain(l);
  });

  it("sin aviso (null / ausente) o con el pago caído: no se pinta", () => {
    expect(renderToStaticMarkup(<BookingResult initial={{ ...base, policyNotice: null }} variant="ok" />)).not.toContain("data-policy-notice");
    expect(renderToStaticMarkup(<BookingResult initial={base} variant="ok" />)).not.toContain("data-policy-notice");
    const failed = { ...base, status: "PENDING" as const, paymentStatus: "FAILED" as const, onlinePayment: true, policyNotice: POLICY };
    expect(renderToStaticMarkup(<BookingResult initial={failed} variant="failed" />)).not.toContain("data-policy-notice");
  });
});

describe("[AUS-ZF2-4b] la isla de cancelar también se monta en un turno cancelado (ZB-4), sin ofrecer nada", () => {
  it("`closed`: sin botones ni hoja aunque la decisión vieja diga `forfeit`; abierto, «Cancelar igual»", () => {
    const props = { scope: { kind: "guest" as const }, bookingId: "b1", scheduledForIso: "2026-11-20T15:00:00.000Z", summary: "x", texts: manageTexts(forfeit, "C"), cancel: forfeit };
    expect(renderToStaticMarkup(<BookingCancelAction {...props} closed />)).toBe("");
    expect(renderToStaticMarkup(<BookingCancelAction {...props} />)).toContain("data-cancel-forfeit");
  });
});
