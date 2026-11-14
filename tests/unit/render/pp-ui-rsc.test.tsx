/**
 * [PP-UI-RSC] Render de la gestión del invitado (`/booking/<id>/gestionar` y `/reprogramar`; prototipo
 * `design_source/pp0/turnero.html#gestionar`, `#gestionar~cancelado`, `#gestionar~vencido`, `#g-reprogramar`).
 *
 * Símbolos REALES: las pages de `app/(booking)/booking/[id]/{gestionar,reprogramar}` y `components/booking/manage/*` (con
 * las islas de UI-CLI que reusan). Se mockea solo el borde de server (la lectura de MGA, la cookie ya resuelta en
 * `guest-manage-internal`, las actions `"use server"`) con DTOs de la forma exacta del contrato, y la navegación de Next.
 * Sin DOM (vitest en `node`): `renderToStaticMarkup`; las hojas son `<dialog>` cerrados con su contenido en el HTML, así
 * que el monto exacto del reintegro (R5) se afirma en el markup. El camino real contra Postgres (canje, cookie, barrido
 * de PHI, `.ics`) está en `tests/integration/pp-ui-rsc.test.ts`.
 *
 *   [PP-UI-RSC-R1] turno en plazo con seña: lo de C-PP4, «Seña pagada», cancelar con el monto exacto, pagar el resto,
 *                  cambiar, calendario, «Guardá este link», CTA de cuenta del consultorio, marca y paleta, crédito al pie.
 *   [PP-UI-RSC-R2] fuera de plazo / bloqueado → sin cancelar, WhatsApp y Llamar del consultorio (E4).
 *   [PP-UI-RSC-R3] cancelado: reintegro en curso (línea de tiempo), a cargo del consultorio, por el consultorio; «Sacar
 *                  otro turno» solo con el turnero abierto.
 *   [PP-UI-RSC-R4] «Este link ya no sirve»: genérica (sin consultorio) y con el contacto cuando se pudo derivar.
 *   [PP-UI-RSC-R5] `?t=` → redirige al canje sin leer el turno; metadata noindex + no-referrer en las dos pages.
 *   [PP-UI-RSC-R6] «Cambiar día y horario» del invitado: selector con «‹ Tu turno», no disponible con contacto, link vencido.
 *   [PP-UI-RSC-R7] superficie pública: ningún import del workspace (Drawer/Modal/Toast/useConfirm/framer) en `manage/*`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";

const h = vi.hoisted(() => ({
  redirects: [] as string[],
  detail: null as unknown,
  detailCalls: 0,
  expiredClinic: null as unknown,
  manageLink: null as string | null,
  slots: null as unknown,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/booking/bk1/gestionar",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (to: string) => {
    h.redirects.push(to);
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
}));
vi.mock("next/headers", () => ({
  headers: () => new Headers({ "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)" }),
  cookies: () => ({ get: () => undefined }),
}));
vi.mock("@/lib/portal-bookings-internal", () => ({
  getGuestBookingDetail: async () => {
    h.detailCalls++;
    return h.detail;
  },
}));
vi.mock("@/components/booking/manage/guest-manage-internal", () => ({
  guestExpiredClinic: async () => h.expiredClinic,
  guestManageLink: () => h.manageLink,
}));
vi.mock("@/lib/portal-booking-manage", () => ({
  listPortalRescheduleSlots: async () => h.slots,
  cancelPortalBookingAction: async () => ({ ok: true, data: { replay: false, refund: null } }),
  notifyPortalCannotAttendAction: async () => ({ ok: true, data: { replay: false, notifiedAtIso: new Date().toISOString() } }),
  reschedulePortalBookingAction: async () => ({ ok: false, error: "x", code: "generic" }),
  startPortalBookingPaymentAction: async () => ({ ok: false, error: "x", code: "generic" }),
}));

import GuestManagePage, { metadata as manageMetadata } from "@/app/(booking)/booking/[id]/gestionar/page";
import GuestReschedulePage, { metadata as rescheduleMetadata } from "@/app/(booking)/booking/[id]/reprogramar/page";
import { GUEST_COPY } from "@/components/booking/manage/manage-copy";
import { PLATFORM_CREDIT_LEAD } from "@/lib/portal-branding";
import { BRAND_NAME } from "@/lib/brand";
import { formatARS } from "@/lib/format";
import type { PortalBookingDetailResult } from "@/lib/portal-bookings-internal";
import type { CancelDecision, RescheduleVerdict } from "@/lib/portal-self-service-types";

const ID = "bk1";
const DAY = 86_400_000;
const now = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const CONTACT = { whatsapp: "+5491122223333", phone: "011 4444-5555" };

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

const refund: CancelDecision = { mode: "refund", reason: "in-window", refundCents: 600_000, refundSubject: "deposit", deadlineIso: iso(now + 4 * DAY) };
const allowed: RescheduleVerdict = { kind: "allowed", remaining: 2, deadlineIso: iso(now + 4 * DAY) };

function detail(o: Partial<PortalBookingDetailResult["booking"]> = {}, clinic: Partial<typeof CLINIC> = {}): PortalBookingDetailResult {
  const cancel = o.selfService?.cancel ?? refund;
  const reschedule = o.selfService?.reschedule ?? allowed;
  const needs = cancel.mode === "notify" || cancel.mode === "contact" || reschedule.kind === "contact";
  return {
    viewer: "guest",
    clinic: { ...CLINIC, ...clinic },
    booking: {
      bookingId: ID,
      scheduledForIso: iso(now + 5 * DAY),
      durationMin: 45,
      status: "CONFIRMED",
      serviceName: "Consulta de osteopatía",
      practitionerName: "Lic. Carolina Ríos",
      locationName: "Sede Gorriti",
      locationAddress: "Gorriti 4870, Palermo",
      paidOnlineCents: 600_000,
      isPlanBooking: false,
      clinicContact: needs ? CONTACT : null,
      cancelledBy: null,
      refund: null,
      pay: {
        kind: "payable",
        bookingId: ID,
        options: [{ purpose: "REST", amountCents: 650_000, label: "Pagar el resto" }],
      },
      calendar: { googleUrl: "https://calendar.google.com/x", icsUrl: `https://app.test/booking/${ID}/ics?t=icstok` },
      policyNotice: null, // BC3 (integrador W3, AUS-PORT-H5): obligatorio en el DTO
      ...o,
      selfService: { cancel, reschedule, needsClinicContact: needs },
    } as PortalBookingDetailResult["booking"],
  };
}

const render = async (el: Promise<unknown> | unknown) => renderToStaticMarkup((await el) as ReactElement);
const manage = (searchParams: Record<string, string> = {}) => render(GuestManagePage({ params: { id: ID }, searchParams }));

beforeEach(() => {
  h.redirects = [];
  h.detail = detail();
  h.detailCalls = 0;
  h.expiredClinic = null;
  h.manageLink = `/booking/${ID}/gestionar?t=linktok.mac`;
  h.slots = null;
});

describe("[PP-UI-RSC-R1] turno en plazo con seña", () => {
  it("lo de C-PP4 y las acciones con las reglas del portal; marca, paleta, crédito, «Guardá este link» y CTA", async () => {
    const html = await manage();
    expect(html).toContain(`>${GUEST_COPY.title}<`);
    expect(html).toContain('data-guest-booking="CONFIRMED"');
    expect(html).toContain('data-palette="mint"');
    expect(html).toContain("Kine Palermo");
    for (const t of ["Consulta de osteopatía · 45 min", "Lic. Carolina Ríos", "Sede Gorriti", "Gorriti 4870, Palermo"]) expect(html).toContain(t);
    expect(html).toContain(GUEST_COPY.depositPaid);
    expect(html).toContain(formatARS(600_000));
    // R5: la hoja de cancelar dice el monto EXACTO del server.
    expect(html).toContain("Cancelar turno");
    expect(html).toMatch(new RegExp(formatARS(600_000).replace(/[$.]/g, (c) => `\\${c}`)));
    // Pagar el resto con el monto del server; cambiar día y horario a la ruta del invitado.
    expect(html).toContain(`Pagar el resto · ${formatARS(650_000)}`);
    expect(html).toContain(`href="/booking/${ID}/reprogramar"`);
    // Calendario (R9/R11): iPhone → el `.ics` primero; el `.ics` con su token de solo lectura.
    expect(html.indexOf('data-cal="apple"')).toBeGreaterThan(-1);
    expect(html.indexOf('data-cal="apple"')).toBeLessThan(html.indexOf('data-cal="google"'));
    expect(html).toContain(`/booking/${ID}/ics?t=icstok`);
    // R7 / R3: «Guardá este link» con el link vigente.
    expect(html).toContain(GUEST_COPY.saveTitle);
    expect(html).toContain(`/booking/${ID}/gestionar?t=linktok.mac`);
    // CTA de cuenta que vuelve a este consultorio; crédito de la plataforma en texto al pie.
    expect(html).toContain(GUEST_COPY.accountTitle);
    expect(html).toContain('href="/portal?c=palermo"');
    expect(html).toContain(PLATFORM_CREDIT_LEAD);
    expect(html).toContain(BRAND_NAME);
    // Nunca lo que el invitado no ve: plan, documentos, otros turnos, cobertura.
    expect(html).not.toMatch(/Parte de tu plan|Tratamiento|Documentos|Mis turnos|obra social|cobertura/i);
    // En plazo nada manda al consultorio: sin accesos directos.
    expect(html).not.toContain("wa.me");
  });

  it("sin link firmable no pinta «Guardá este link» (y el resto sigue)", async () => {
    h.manageLink = null;
    const html = await manage();
    expect(html).not.toContain(GUEST_COPY.saveTitle);
    expect(html).toContain('data-guest-booking="CONFIRMED"');
  });
});

describe("[PP-UI-RSC-R2] fuera de plazo o bloqueado", () => {
  it("contact → sin cancelar; WhatsApp y Llamar del consultorio (E4)", async () => {
    h.detail = detail({
      paidOnlineCents: 0,
      pay: { kind: "unavailable", bookingId: ID, reason: "off", message: "x" },
      selfService: {
        cancel: { mode: "contact", reason: "window-off", blockers: [] },
        reschedule: { kind: "contact", reason: "out-of-window" } as RescheduleVerdict,
        needsClinicContact: true,
      },
    });
    const html = await manage();
    expect(html).not.toContain(">Cancelar turno<");
    expect(html).not.toContain(`href="/booking/${ID}/reprogramar"`);
    expect(html).toContain("https://wa.me/5491122223333");
    expect(html).toContain('href="tel:01144445555"');
    expect(html).not.toContain(GUEST_COPY.depositPaid);
  });
});

describe("[PP-UI-RSC-R3] cancelado", () => {
  it("reintegro en curso: línea de tiempo con el monto; «Sacar otro turno» con el turnero abierto", async () => {
    h.detail = detail({ status: "CANCELLED", cancelledBy: "patient", refund: { status: "requested", cents: 600_000 }, calendar: null });
    const html = await manage();
    expect(html).toContain('data-refund="requested"');
    expect(html).toContain(formatARS(600_000));
    expect(html).toContain('href="/c/palermo/booking"');
    expect(html).not.toContain(`href="/booking/${ID}/reprogramar"`);
    expect(html).not.toContain(">Cancelar turno<");
    expect(html).not.toContain(GUEST_COPY.depositPaid);
  });

  it("a cargo del consultorio y cancelado por el consultorio; sin turnero abierto no hay «Sacar otro turno»", async () => {
    h.detail = detail({ status: "CANCELLED", cancelledBy: "patient", refund: { status: "pending", cents: 600_000 }, calendar: null });
    expect(await manage()).toContain("El consultorio te va a devolver lo que pagaste.");
    h.detail = detail({ status: "CANCELLED", cancelledBy: "clinic", refund: null, calendar: null }, { bookingOpen: false });
    const html = await manage();
    expect(html).toContain("El consultorio canceló este turno");
    expect(html).not.toContain('href="/c/palermo/booking"');
  });
});

/** Texto de los `<span>` de una fila de la lista (rótulo y valor en el orden del DOM), por el texto del valor. */
function rowSpans(html: string, value: string): string[] {
  const at = html.indexOf(`>${value}<`);
  const open = html.lastIndexOf("<span", html.lastIndexOf("<span", at) - 1);
  const close = html.indexOf("</span></span>", at) + "</span>".length;
  return [...html.slice(open, close).matchAll(/<span[^>]*>([^<]+)<\/span>/g)].map((m) => m[1]!);
}

describe("[PP-ZF3-6] ZB-5/ZB-6: filas de dato del invitado", () => {
  it("rótulo chico arriba y valor abajo (`labelFirst`, como el prototipo «gestionar»)", async () => {
    const html = await manage();
    expect(rowSpans(html, "Consulta de osteopatía · 45 min")).toEqual(["Servicio", "Consulta de osteopatía · 45 min"]);
    expect(rowSpans(html, "Lic. Carolina Ríos")).toEqual(["Profesional", "Lic. Carolina Ríos"]);
    expect(rowSpans(html, "Gorriti 4870, Palermo")).toEqual(["Sede Gorriti", "Gorriti 4870, Palermo"]);
  });

  it("sede sin dirección: «Consultorio / Principal», nunca «Principal / Principal»", async () => {
    h.detail = detail({ locationName: "Principal", locationAddress: null });
    const html = await manage();
    expect(html).not.toMatch(/>Principal<\/span><span[^>]*>Principal</);
    expect(rowSpans(html, "Principal")).toEqual(["Consultorio", "Principal"]);
  });
});

describe("[PP-UI-RSC-R4] «Este link ya no sirve»", () => {
  it("genérica: sin consultorio, sin paleta, sin nada del turno", async () => {
    h.detail = null;
    const html = await manage();
    expect(html).toContain("data-guest-expired");
    expect(html).toContain(GUEST_COPY.expiredTitle);
    expect(html).not.toContain("data-palette");
    expect(html).not.toContain("Kine Palermo");
    expect(html).not.toContain("wa.me");
    expect(html).toContain(PLATFORM_CREDIT_LEAD);
  });

  it("con el consultorio derivado de la cookie: marca, paleta y WhatsApp / Llamar", async () => {
    h.detail = null;
    h.expiredClinic = { slug: "palermo", name: "Kine Palermo", palette: "mint", logoUrl: null, contact: CONTACT };
    const html = await manage();
    expect(html).toContain(GUEST_COPY.expiredTitle);
    expect(html).toContain('data-palette="mint"');
    expect(html).toContain("Kine Palermo");
    expect(html).toContain("https://wa.me/5491122223333");
  });
});

describe("[PP-UI-RSC-R5] canje y headers", () => {
  it("con ?t= redirige al canje SIN leer el turno", async () => {
    await expect(manage({ t: "abc.def" })).rejects.toThrow(/NEXT_REDIRECT/);
    expect(h.redirects).toEqual([`/booking/${ID}/gestionar/canje?t=abc.def`]);
    expect(h.detailCalls).toBe(0);
  });

  it("noindex y no-referrer en las dos pages", () => {
    for (const m of [manageMetadata, rescheduleMetadata]) {
      expect(m.robots).toEqual({ index: false, follow: false });
      expect(m.referrer).toBe("no-referrer");
    }
  });
});

describe("[PP-UI-RSC-R6] «Cambiar día y horario» del invitado", () => {
  it("selector con «‹ Tu turno» y la ventana del server", async () => {
    h.slots = {
      ok: true,
      data: {
        kind: "window",
        remaining: 2,
        currentIso: iso(now + 5 * DAY),
        window: {
          days: [{ date: "2030-01-07", status: "open", slots: [{ iso: "2030-01-07T13:00:00.000Z", time: "10:00", available: true }] }],
          nextFrom: null,
          skippedFrom: null,
        },
      },
    };
    const html = await render(GuestReschedulePage({ params: { id: ID } }));
    expect(html).toContain('data-reschedule-step="pick"');
    expect(html).toContain(`href="/booking/${ID}/gestionar"`);
    expect(html).toContain(`>${GUEST_COPY.back}<`);
    expect(html).toContain('data-palette="mint"');
  });

  it("no disponible: la nota y los accesos al consultorio; link vencido → «Este link ya no sirve»", async () => {
    h.detail = detail({
      selfService: { cancel: refund, reschedule: { kind: "contact", reason: "limit-reached" } as RescheduleVerdict, needsClinicContact: true },
    });
    const html = await render(GuestReschedulePage({ params: { id: ID } }));
    expect(html).toContain('data-reschedule-step="unavailable"');
    expect(html).toContain("https://wa.me/5491122223333");
    h.detail = null;
    expect(await render(GuestReschedulePage({ params: { id: ID } }))).toContain(GUEST_COPY.expiredTitle);
  });
});

describe("[PP-UI-RSC-R7] superficie pública", () => {
  it("components/booking/manage/* no importa nada del workspace", () => {
    const dir = join(process.cwd(), "components/booking/manage");
    const files = [
      ...readdirSync(dir).map((f) => join(dir, f)),
      join(process.cwd(), "app/(booking)/booking/[id]/gestionar/page.tsx"),
      join(process.cwd(), "app/(booking)/booking/[id]/reprogramar/page.tsx"),
    ].filter((f) => /\.tsx?$/.test(f));
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      expect(src, f).not.toMatch(/from "@\/components\/ui\/(drawer|modal|toast|confirm|button)/);
      expect(src, f).not.toMatch(/framer-motion|@\/lib\/motion|useConfirm|window\.confirm/);
    }
  });
});
