/**
 * [HF-TRN-U*] Hotfix del 29-nov (pedidos de Martin sobre el turnero y la gestión del turno, en prod):
 *   U1 · «Fecha y hora»: «Continuar» en una barra PEGADA al pie (sticky) en los pasos de elegir; en «Tus datos» no.
 *   U2 · Celular: el «+54» es un botón que pasa a un número del exterior (`foreignSwitch`) y la ayuda lo dice; sin
 *        `foreignSwitch` (resto de la app) el adorno sigue `aria-hidden`; con `arOnly` no hay botón.
 *   U3 · Celular y Email alineados: `.grid2` con `align-items: start` (la ayuda del Celular no baja al Email).
 *   U4 · «Más datos: obra social, afiliado, etc. (opcional)».
 *   U5 · Pasaporte (opcional) en la identidad, con la regla del CHECK de M42e (`turneroPassportInvalid`).
 *   U6 · «Tu turno» del invitado: tarjeta de estado «Turno cancelado» / «Turno reprogramado» con `role="status"`.
 * Render estático de los componentes reales (sin jsdom). Las actions son red: se mockean solo para que los módulos carguen.
 * Lo del server (pasaporte guardado, mails al `guestEmail`) está en `tests/integration/hf-trn.test.ts` y `hf-mail.test.ts`.
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@/lib/public-booking", () => ({
  listPublicSlots: vi.fn(async () => []),
  listPublicSlotWindow: vi.fn(async () => ({ days: [], nextFrom: null, reachedEnd: true, skippedFrom: null })),
  findFirstPublicSlot: vi.fn(async () => null),
  submitPublicBooking: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/booking/bk1/gestionar",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
}));
vi.mock("@/lib/portal-booking-manage", () => ({
  listPortalRescheduleSlots: async () => null,
  cancelPortalBookingAction: async () => ({ ok: true, data: { replay: false, refund: null } }),
  notifyPortalCannotAttendAction: async () => ({ ok: true, data: { replay: false, notifiedAtIso: new Date().toISOString() } }),
  reschedulePortalBookingAction: async () => ({ ok: false, error: "x", code: "generic" }),
  startPortalBookingPaymentAction: async () => ({ ok: false, error: "x", code: "generic" }),
}));

import { DataStep, MORE_DATA_COPY, TURNERO_PASSPORT_HINT } from "@/components/booking/wizard/data-step";
import { turneroPassportInvalid } from "@/components/booking/wizard/passport";
import { PublicBookingWizard, formatSlotShortAR, type PatientHC } from "@/components/booking/public-booking-wizard";
import { PhoneInput } from "@/components/ui/phone-input";
import { PHONE_INPUT_COPY } from "@/components/ui/phone-input-logic";
import { GuestBookingView } from "@/components/booking/manage/guest-booking";
import { MANAGE_STATUS_COPY } from "@/components/booking/manage/status-card";
import { bookingManageRescheduled } from "@/components/booking/manage/manage-copy";
import { PASSPORT_INVALID_COPY } from "@/lib/passport";
import type { PublicClinic } from "@/lib/public-booking-types";
import type { PortalBookingDetailResult } from "@/lib/portal-bookings-internal";
import type { CancelDecision, RescheduleVerdict } from "@/lib/portal-self-service-types";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const HC: PatientHC = {
  firstName: "", lastName: "", email: "", phone: "", documentId: "", dateOfBirth: "", coverageInsurer: "",
  coveragePlan: "", emergencyName: "", emergencyPhone: "", notes: "", title: "", description: "", passport: "",
};
const clinic = (over: Partial<PublicClinic> = {}): PublicClinic =>
  ({
    slug: "demo", name: "Kine Demo", legalName: null, palette: "sky",
    practitioners: [
      { id: "ana", name: "Lic. Ana", specialty: null, licenseNumber: null, yearsExp: null },
      { id: "beto", name: "Lic. Beto", specialty: null, licenseNumber: null, yearsExp: null },
    ],
    services: [{ id: "S", name: "Sesión", description: null, durationMin: 45, priceCents: 0, practitionerId: null, practitionerIds: ["ana", "beto"] }],
    ...over,
  }) as PublicClinic;
const dataStep = (hc: PatientHC = HC) =>
  renderToStaticMarkup(<DataStep clinic={clinic()} session={null} hc={hc} setHc={() => {}} error={null} />);

describe("[HF-TRN-U] turnero", () => {
  it("[HF-TRN-U1] los pasos de elegir llevan la barra pegada de «Continuar»; el CSS la fija al pie", () => {
    const html = renderToStaticMarkup(<PublicBookingWizard clinic={clinic()} session={null} prefill={null} />);
    const footer = html.match(/<footer[^>]*data-sticky-actions[^>]*>/)?.[0] ?? "";
    expect(footer).not.toBe("");
    expect(html.slice(html.indexOf(footer))).toMatch(/Continuar/);
    const css = read("components/booking/public-booking.module.css");
    const rule = css.match(/\.actionsSticky\s*\{[^}]*\}/)?.[0] ?? "";
    expect(rule).toMatch(/position:\s*sticky/);
    expect(rule).toMatch(/bottom:\s*0/);
    // «Tus datos» no la usa (el botón va después del formulario, con el motivo de por qué está apagado).
    expect(read("components/booking/public-booking-wizard.tsx")).toMatch(/step < 3 \? `\$\{s\.actions\} \$\{s\.actionsSticky\}`/);
    // El horario elegido en la barra, corto y en hora AR (24 h).
    expect(formatSlotShortAR("2026-12-01T13:00:00.000Z")).toBe("mar 1/12 · 10:00");
    expect(formatSlotShortAR("2026-12-01T02:30:00.000Z")).toBe("lun 30/11 · 23:30"); // 02:30 UTC del 1/12 = 23:30 AR del 30/11
  });

  it("[HF-TRN-U2] Celular: «+54» es un botón con nombre accesible y la ayuda del exterior; fuera del turnero no cambia", () => {
    const html = dataStep();
    const phoneBlock = html.slice(html.indexOf('for="booking-phone"'), html.indexOf('for="booking-email"'));
    expect(phoneBlock).toMatch(new RegExp(`<button[^>]*type="button"[^>]*data-phone-foreign-switch[^>]*aria-label="${esc(PHONE_INPUT_COPY.foreignSwitch)}"`));
    expect(phoneBlock).toContain(PHONE_INPUT_COPY.foreignHint);
    // Resto de la app (sin `foreignSwitch`): el adorno sigue siendo texto decorativo.
    const plain = renderToStaticMarkup(<PhoneInput name="p" defaultValue="" />);
    expect(plain).toMatch(/<span aria-hidden="true" data-phone-prefix/);
    expect(plain).not.toContain("data-phone-foreign-switch");
    // `arOnly` (WhatsApp del profesional): nunca ofrece el exterior.
    expect(renderToStaticMarkup(<PhoneInput name="p" defaultValue="" arOnly foreignSwitch />)).not.toContain("data-phone-foreign-switch");
    // Con un internacional ya tipeado, no hay «+54» (ni botón).
    expect(renderToStaticMarkup(<PhoneInput value="+59899123456" onChange={() => {}} foreignSwitch />)).not.toContain("data-phone-prefix");
  });

  it("[HF-TRN-U3] Celular y Email alineados arriba (`.grid2` con align-items: start)", () => {
    const css = read("components/booking/public-booking.module.css");
    const rule = css.match(/\n\.grid2\s*\{[^}]*\}/)?.[0] ?? "";
    expect(rule).toMatch(/align-items:\s*start/);
    // Las ayudas van DEBAJO de su input (la del Celular, dentro de su propio campo).
    const html = dataStep();
    const phoneBlock = html.slice(html.indexOf('for="booking-phone"'), html.indexOf('for="booking-email"'));
    expect(phoneBlock.indexOf('id="booking-phone"')).toBeLessThan(phoneBlock.indexOf(PHONE_INPUT_COPY.foreignHint));
  });

  it("[HF-TRN-U4] el pliegue de opcionales dice qué hay adentro", () => {
    const html = dataStep();
    expect(MORE_DATA_COPY.title).toBe("Más datos: obra social, afiliado, etc.");
    expect(html).toMatch(new RegExp(`<summary[^>]*><span>${esc(MORE_DATA_COPY.title)} <span class="k-hint">\\(opcional\\)</span></span></summary>`));
  });

  it("[HF-TRN-U5] Pasaporte opcional junto al DNI, con la regla del CHECK de M42e", () => {
    const html = dataStep();
    expect(html).toMatch(/<label for="booking-passport" class="k-label">Pasaporte<span class="k-hint"> \(opcional\)<\/span><\/label>/);
    const input = html.match(/<input[^>]*id="booking-passport"[^>]*>/)?.[0] ?? "";
    expect(input).not.toContain("required");
    expect(input).toContain('name="passport"');
    expect(input).toContain('maxLength="60"');
    expect(html).toContain(TURNERO_PASSPORT_HINT);
    // Está en la grilla de identidad (antes del contacto), no plegado en «Más datos».
    expect(html.indexOf('id="booking-passport"')).toBeLessThan(html.indexOf("<details"));
    // Regla pura = la del server (`PatientHCSchema.passport`): vacío sirve; fuera del CHECK no.
    for (const ok of ["", "   ", "ab123456", " AA-12.34 ", "A B1"]) expect(turneroPassportInvalid(ok), ok).toBe(false);
    for (const bad of ["A1", "AB*12", "-AB12", "A".repeat(31)]) expect(turneroPassportInvalid(bad), bad).toBe(true);
    // El wizard apaga «Confirmar» con el motivo en texto.
    expect(read("components/booking/public-booking-wizard.tsx")).toMatch(/passportBad \? PASSPORT_INVALID_COPY : null/);
    expect(PASSPORT_INVALID_COPY).toMatch(/pasaporte/i);
  });
});

// ── Gestión del turno del invitado ─────────────────────────────────────────────────────────────────────────────────
const DAY = 86_400_000;
const now = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const allowed: RescheduleVerdict = { kind: "allowed", remaining: 2, deadlineIso: iso(now + 4 * DAY) };
const cancelOk: CancelDecision = { mode: "cancel", reason: "in-window", deadlineIso: iso(now + 4 * DAY) } as CancelDecision;

function res(o: Partial<PortalBookingDetailResult["booking"]> = {}): PortalBookingDetailResult {
  return {
    viewer: "guest",
    clinic: {
      slug: "palermo", name: "Kine Palermo", vertical: "KINESIOLOGY", palette: "mint", logoUrl: null,
      windows: { cancelMinMinutes: 1440, rescheduleMinMinutes: 720 }, dayReminderHour: null,
      payments: { policyMode: "OFF", planPaymentMode: "PER_BOOKING", mpConnected: false },
      modules: ["turneroPublico"], bookingOpen: true, surfacesOpen: true,
    },
    booking: {
      bookingId: "bk1", scheduledForIso: iso(now + 5 * DAY), durationMin: 45, status: "CONFIRMED",
      serviceName: "Consulta", practitionerName: "Lic. Carolina Ríos", locationName: null, locationAddress: null,
      paidOnlineCents: 0, isPlanBooking: false, clinicContact: null, cancelledBy: null, refund: null,
      pay: { kind: "unavailable", reason: "nothing", message: "" }, calendar: null, policyNotice: null,
      selfService: { cancel: cancelOk, reschedule: allowed, needsClinicContact: false },
      ...o,
    } as PortalBookingDetailResult["booking"],
  } as PortalBookingDetailResult;
}
const view = (r: PortalBookingDetailResult, justRescheduled = false) =>
  renderToStaticMarkup(<GuestBookingView res={r} manageLink={null} now={new Date(now)} userAgent={null} justRescheduled={justRescheduled} />);
const statusCard = (html: string) => html.match(/<section id="guest-status"[^>]*>[\s\S]*?<\/section>/)?.[0] ?? "";

describe("[HF-TRN-U6] «Tu turno»: tarjeta de estado", () => {
  it("cancelado por el paciente: «Turno cancelado» arriba (antes de los datos), role=status, tono cancelado y «Sacar otro turno»", () => {
    const html = view(res({ status: "CANCELLED", cancelledBy: "patient", selfService: { cancel: { mode: null, reason: "not-active" } as unknown as CancelDecision, reschedule: { kind: "unavailable", reason: "not-active" }, needsClinicContact: false } }));
    const card = statusCard(html);
    expect(card).toMatch(/role="status"/);
    expect(card).toMatch(/data-tone="cancelled"/);
    expect(card).toContain(`>${MANAGE_STATUS_COPY.cancelledTitle}<`);
    expect(card).toContain("Cancelaste el turno");
    expect(card).toContain("Sacar otro turno");
    expect(html.indexOf('id="guest-status"')).toBeLessThan(html.indexOf("Lic. Carolina Ríos"));
  });

  it("cancelado por el consultorio: la misma tarjeta con su texto; recién reprogramado no la tapa", () => {
    const html = view(res({ status: "CANCELLED", cancelledBy: "clinic" }), true);
    expect(statusCard(html)).toContain("El consultorio canceló este turno");
    expect(html).not.toContain(MANAGE_STATUS_COPY.rescheduledTitle);
  });

  it("recién reprogramado (`?reprogramado=1`): «Turno reprogramado» con el día nuevo; sin el parámetro, nada", () => {
    const html = view(res(), true);
    const card = statusCard(html);
    expect(card).toMatch(/data-tone="rescheduled"/);
    expect(card).toMatch(/role="status"/);
    expect(card).toContain(`>${MANAGE_STATUS_COPY.rescheduledTitle}<`);
    expect(card).toContain("Nuevo día y horario: ");
    expect(card).toContain(", con Lic. Carolina Ríos.");
    expect(view(res())).not.toContain('id="guest-status"');
    expect(bookingManageRescheduled("/booking/bk1/gestionar")).toBe("/booking/bk1/gestionar?reprogramado=1");
    // El «Listo» de reprogramar vuelve con el parámetro (y la page lo lee).
    expect(read("app/(booking)/booking/[id]/reprogramar/page.tsx")).toContain("list: bookingManageRescheduled(detail)");
    expect(read("app/(booking)/booking/[id]/gestionar/page.tsx")).toContain('justRescheduled={searchParams?.reprogramado === "1"}');
  });

  it("los colores salen de tokens (sin hex ni rgba en la tarjeta)", () => {
    const css = read("components/booking/manage/manage.module.css");
    const block = css.slice(css.indexOf(".status {"));
    expect(block).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
    expect(block).toMatch(/--danger-bg/);
    expect(block).toMatch(/--success-bg/);
  });
});
