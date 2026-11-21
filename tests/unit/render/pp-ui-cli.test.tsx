/**
 * [PP-UI-CLI] Render de las pantallas del consultorio del portal: layout (marca, barra, PWA de H-PWA-1, redirects),
 * Inicio, Turnos (Próximos / Historial), detalle del turno en cada variante de R4 (refund / cancel / notify / contact,
 * ya avisado, cancelado con y sin reintegro) y «Cambiar día y horario» (permitido, agotado, no ofrecido, error y los
 * pasos de confirmar y listo).
 *
 * Símbolos REALES: las pages y el layout de `app/(portal)/portal/c/[slug]/**` y las islas de `components/portal/clinic/*`.
 * Se mockea solo el borde de server (las lecturas de MGA, el shell memoizado y las actions `"use server"`) con DTOs de la
 * forma exacta del contrato (`PortalBookingDetailResult`, `PortalClinicShell`), y la navegación de Next. Sin DOM (vitest
 * en `node`): `renderToStaticMarkup`. Las hojas son `<dialog>` cerrados pero con su contenido en el HTML, así que el
 * monto exacto del reintegro (R5) se afirma en el markup.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";

const h = vi.hoisted(() => ({
  pathname: "/portal/c/palermo",
  redirects: [] as string[],
  shell: null as unknown,
  shellResult: null as unknown,
  list: { proximos: [] as unknown[], historial: [] as unknown[] },
  details: new Map<string, unknown>(),
  slots: null as unknown,
  needsOnboarding: false,
  uiCookie: undefined as string | undefined,
  /** `x-pathname` del middleware (pathname + search); lo leen el layout (sección del ingreso) y el 404 del consultorio. */
  xPathname: null as string | null,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => h.pathname,
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (to: string) => {
    h.redirects.push(to);
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
  permanentRedirect: (to: string) => {
    h.redirects.push(`308 ${to}`);
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
}));
vi.mock("@/lib/portal-clinic-shell-internal", () => ({
  resolvePortalClinicShell: async () => h.shellResult,
  loadPortalClinicShell: async () => h.shell,
}));
vi.mock("@/lib/portal-bookings-internal", () => ({
  getPortalBookings: async (_slug: string, view: "proximos" | "historial") => h.list[view],
  getPortalBookingDetail: async (_slug: string, id: string) => h.details.get(id) ?? null,
}));
vi.mock("@/lib/portal-booking-manage", () => ({
  listPortalRescheduleSlots: async () => h.slots,
  cancelPortalBookingAction: async () => ({ ok: true, data: { replay: false, refund: null } }),
  notifyPortalCannotAttendAction: async () => ({ ok: true, data: { replay: false, notifiedAtIso: new Date().toISOString() } }),
  reschedulePortalBookingAction: async () => ({ ok: false, error: "x", code: "generic" }),
  startPortalBookingPaymentAction: async () => ({ ok: false, error: "x", code: "generic" }),
}));
vi.mock("@/components/pwa/sw-register", () => ({ SwRegister: () => null }));
// PP-ZF2-6 (ZB-10): Inicio suma plan y deuda (`home-data`, server); acá sin plan ni deuda (lo cubre `pp-zf2.test.tsx`).
vi.mock("@/components/portal/clinic/home-data", () => ({ loadClinicHomeExtras: async () => ({ plan: null, dueCents: 0 }) }));
vi.mock("@/components/portal/auth/onboarding-gate", () => ({ portalNeedsOnboarding: async () => h.needsOnboarding }));
vi.mock("next/headers", () => ({
  cookies: () => ({ get: (k: string) => (k === "ks_ui" && h.uiCookie ? { value: h.uiCookie } : undefined) }),
  headers: () => new Headers(h.xPathname ? { "x-pathname": h.xPathname } : {}),
}));

import ClinicLayout, { generateMetadata, generateViewport } from "@/app/(portal)/portal/c/[slug]/layout";
import ClinicHomePage from "@/app/(portal)/portal/c/[slug]/page";
import ClinicBookingsPage from "@/app/(portal)/portal/c/[slug]/turnos/page";
import ClinicBookingPage from "@/app/(portal)/portal/c/[slug]/turnos/[id]/page";
import ClinicBookingReschedulePage from "@/app/(portal)/portal/c/[slug]/turnos/[id]/reprogramar/page";
import { RescheduleConfirm, RescheduleDone } from "@/components/portal/clinic/reschedule-flow";
import { GUEST_COPY } from "@/components/booking/manage/manage-copy";
import { portalClinicNav } from "@/lib/portal-nav";
import { formatARS } from "@/lib/format";
import { SELF_SERVICE_COPY } from "@/lib/portal-self-service-copy";
import { PLATFORM_CREDIT } from "@/lib/portal-branding";
import { BRAND_NAME } from "@/lib/brand";
import type { PortalBookingDetailResult, PortalBookingListItem } from "@/lib/portal-bookings-internal";
import type { CancelDecision, RescheduleVerdict } from "@/lib/portal-self-service-types";

const SLUG = "palermo";
const DAY = 86_400_000;
const now = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();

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

function shell(o: { hasPlan?: boolean; clinics?: number; canBook?: boolean } = {}) {
  const nav = portalClinicNav(SLUG, new Set(CTX.modules), {
    hasPlan: o.hasPlan ?? false,
    hasSharedExercises: false,
    bookingOpen: o.canBook ?? true,
  });
  const clinics = [
    { slug: SLUG, name: CTX.name, palette: "mint" as const, logoUrl: null, nextBookingIso: iso(now + 2 * DAY) },
    ...(o.clinics === 2 ? [{ slug: "belgrano", name: "Osteo Belgrano", palette: "sky" as const, logoUrl: null, nextBookingIso: null }] : []),
  ];
  return {
    userId: "user-1",
    ctx: CTX,
    nav,
    patient: { firstName: "Lucía", initials: "LF" },
    clinics,
    install:
      clinics.length === 1
        ? { scope: "clinic" as const, slug: SLUG, manifest: `/portal/c/${SLUG}/manifest.webmanifest`, pwaScope: `/portal/c/${SLUG}/` }
        : { scope: "hub" as const, manifest: "/portal/manifest.webmanifest", pwaScope: "/portal/" },
  };
}

const refund: CancelDecision = { mode: "refund", reason: "in-window", refundCents: 600_000, refundSubject: "deposit", deadlineIso: iso(now + 4 * DAY) };
const allowed: RescheduleVerdict = { kind: "allowed", remaining: 2, deadlineIso: iso(now + 4 * DAY) };

function detail(id: string, o: Partial<PortalBookingDetailResult["booking"]> = {}): PortalBookingDetailResult {
  const cancel = o.selfService?.cancel ?? refund;
  const reschedule = o.selfService?.reschedule ?? allowed;
  const needs = cancel.mode === "notify" || cancel.mode === "contact" || reschedule.kind === "contact";
  const { ctx: _c, ...rest } = { ctx: null, ...CTX };
  void _c;
  const { contact: _contact, ...clinic } = rest;
  void _contact;
  return {
    viewer: "patient",
    clinic,
    booking: {
      bookingId: id,
      scheduledForIso: iso(now + 5 * DAY),
      durationMin: 45,
      status: "CONFIRMED",
      serviceName: "Consulta de osteopatía",
      practitionerName: "Lic. Carolina Ríos",
      locationName: "Sede Gorriti",
      locationAddress: "Gorriti 4870, Palermo",
      paidOnlineCents: 0,
      copagoCents: null,
      isPlanBooking: false,
      clinicContact: needs ? CTX.contact : null,
      cancelledBy: null,
      refund: null,
      pay: { kind: "unavailable", bookingId: id, reason: "off", message: "Este consultorio no tiene pagos online." },
      calendar: { googleUrl: "https://calendar.google.com/x", icsUrl: `https://app.test/booking/${id}/ics?t=tok` },
      policyNotice: null, // BC3 (integrador W3, AUS-PORT-H5): obligatorio en el DTO
      fee: null, // [CZ-$11] CZ (ZB-4/22): obligatorio en el DTO (el cargo vivo del turno cerrado)
      ...o,
      selfService: { cancel, reschedule, needsClinicContact: needs },
    },
  };
}

const render = async (el: Promise<ReactElement> | ReactElement) => renderToStaticMarkup(await el);
const listItem = (id: string, at: number, o: Partial<PortalBookingListItem> = {}): PortalBookingListItem => ({
  bookingId: id,
  scheduledForIso: iso(at),
  durationMin: 45,
  status: "CONFIRMED",
  serviceName: "Consulta de osteopatía",
  practitionerName: "Lic. Carolina Ríos",
  locationName: "Sede Gorriti",
  isPlanBooking: false,
  ...o,
});

beforeEach(() => {
  h.pathname = `/portal/c/${SLUG}`;
  h.redirects = [];
  h.shell = shell();
  h.shellResult = { kind: "ok", shell: h.shell };
  h.list = { proximos: [], historial: [] };
  h.details.clear();
  h.slots = null;
  h.needsOnboarding = false;
  h.uiCookie = undefined;
  h.xPathname = null;
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("[PP-UI-CLI-R1] layout del consultorio", () => {
  it("marca del consultorio (data-palette, nombre), barra con «Documentos» sin plan, sin el crédito de la plataforma", async () => {
    const html = await render(ClinicLayout({ params: { slug: SLUG }, children: <p>hijo</p> }));
    expect(html).toContain('data-palette="mint"');
    expect(html).toContain("Kine Palermo");
    // GA SET-3P (C-SET24): la quinta pestaña es «Mis datos» (clave y ruta `perfil`).
    for (const t of ["Inicio", "Turnos", "Documentos", "Pagos", "Mis datos"]) expect(html).toContain(`>${t}<`);
    expect(html).not.toContain(PLATFORM_CREDIT);
    expect(html).not.toContain(BRAND_NAME);
    // PP0-b con UN consultorio: la marca lleva al hub (no hay hoja).
    expect(html).toContain('href="/portal"');
    expect(html).not.toContain("Tus consultorios");
    expect(html).toContain("hijo");
  });

  it("con plan → «Tratamiento»; con 2 consultorios → hoja «Tus consultorios» con el otro como link y el actual marcado", async () => {
    h.shell = shell({ hasPlan: true, clinics: 2 });
    h.shellResult = { kind: "ok", shell: h.shell };
    const html = await render(ClinicLayout({ params: { slug: SLUG }, children: null }));
    expect(html).toContain(">Tratamiento<");
    expect(html).toContain("Tus consultorios");
    expect(html).toContain('href="/portal/c/belgrano"');
    expect(html).toContain("Estás acá");
    expect(html).toContain("Sin turnos próximos");
  });

  it("pantalla empujada (detalle) → «‹ Turnos» en vez de la marca", async () => {
    h.pathname = `/portal/c/${SLUG}/turnos/bk1`;
    const html = await render(ClinicLayout({ params: { slug: SLUG }, children: null }));
    expect(html).toContain(`href="/portal/c/${SLUG}/turnos"`);
    expect(html).toMatch(/<span>Turnos<\/span>/);
  });

  it("sin sesión → ingreso con ?c=; rechazada → hub; slug viejo → 308; ajeno → 404", async () => {
    for (const [r, expected] of [
      [{ kind: "signed-out" }, `/portal?c=${SLUG}`],
      [{ kind: "denied" }, "/portal"],
      [{ kind: "moved", slug: "palermo-nuevo" }, "308 /portal/c/palermo-nuevo"],
    ] as const) {
      h.shellResult = r;
      h.redirects = [];
      await expect(ClinicLayout({ params: { slug: SLUG }, children: null })).rejects.toThrow(/NEXT_REDIRECT/);
      expect(h.redirects).toEqual([expected]);
    }
    h.shellResult = { kind: "not-found" };
    await expect(ClinicLayout({ params: { slug: SLUG }, children: null })).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("[PP-INT-W4-4] UI-TRT #2: sin sesión desde Documentos (o un documento) el layout también pide volver ahí (`&n=`)", async () => {
    h.shellResult = { kind: "signed-out" };
    for (const [xp, expected] of [
      [`/portal/c/${SLUG}/documentos`, `/portal?c=${SLUG}&n=documentos`],
      [`/portal/c/${SLUG}/documentos/doc1?e=429`, `/portal?c=${SLUG}&n=documentos`],
      // Fuera de la allow-list (FC-4i: solo «documentos») no viaja nada: nunca un path libre.
      [`/portal/c/${SLUG}/turnos/bk1`, `/portal?c=${SLUG}`],
      [`/portal/c/${SLUG}/..%2F..%2Fadmin`, `/portal?c=${SLUG}`],
      [null, `/portal?c=${SLUG}`],
    ] as const) {
      h.xPathname = xp;
      h.redirects = [];
      await expect(ClinicLayout({ params: { slug: SLUG }, children: null })).rejects.toThrow(/NEXT_REDIRECT/);
      expect(h.redirects, String(xp)).toEqual([expected]);
    }
    h.xPathname = null;
  });

  it("[PP-INT-W4-5] 404 dentro del consultorio: marco del consultorio, sin datos, «Volver al inicio» de ESE consultorio", async () => {
    const { default: ClinicNotFound } = await import("@/app/(portal)/portal/c/[slug]/not-found");
    h.xPathname = `/portal/c/${SLUG}/ejercicios/plan-9-9`;
    let html = renderToStaticMarkup(<ClinicNotFound />);
    expect(html).toContain("No encontramos esta página");
    expect(html).toContain('data-portal-not-found="clinic"');
    expect(html).toContain(`href="/portal/c/${SLUG}"`);
    expect(html).toContain("Volver al inicio");
    h.xPathname = null;
    html = renderToStaticMarkup(<ClinicNotFound />);
    expect(html).toContain('href="/portal"');
    const { default: PortalNotFound } = await import("@/app/(portal)/portal/not-found");
    html = renderToStaticMarkup(<PortalNotFound />);
    expect(html).toContain('data-portal-not-found="hub"');
    expect(html).toContain('href="/portal"');
  });

  it("[PP-W4F1] W4R-1: slug viejo → 308 al MISMO path con el slug vigente (sub-ruta y query; BO-D9 en links profundos)", async () => {
    h.shellResult = { kind: "moved", slug: "palermo-nuevo" };
    for (const [xp, expected] of [
      ["/portal/c/viejo/documentos/abc?e=x", "308 /portal/c/palermo-nuevo/documentos/abc?e=x"],
      ["/portal/c/viejo/turnos/bk1", "308 /portal/c/palermo-nuevo/turnos/bk1"],
      ["/portal/c/viejo", "308 /portal/c/palermo-nuevo"],
      // Lo que se escapa del consultorio (o del portal) al normalizar cae en el Inicio del slug vigente.
      ["/portal/c/viejo/../../dashboard", "308 /portal/c/palermo-nuevo"],
      ["/portal/c/viejo/..%2F..%2Fadmin", "308 /portal/c/palermo-nuevo/..%2F..%2Fadmin"],
      [null, "308 /portal/c/palermo-nuevo"],
    ] as const) {
      h.xPathname = xp;
      h.redirects = [];
      await expect(ClinicLayout({ params: { slug: "viejo" }, children: null })).rejects.toThrow(/NEXT_REDIRECT/);
      expect(h.redirects, String(xp)).toEqual([expected]);
    }
  });

  it("[PP-W4F2] W4R-2: cuenta sin Términos desde un link profundo → la incorporación vuelve a ESA pantalla", async () => {
    h.needsOnboarding = true;
    h.xPathname = `/portal/c/${SLUG}/documentos/abc`;
    await expect(ClinicLayout({ params: { slug: SLUG }, children: null })).rejects.toThrow(/NEXT_REDIRECT/);
    expect(h.redirects).toEqual([`/portal/incorporacion?next=%2Fportal%2Fc%2F${SLUG}%2Fdocumentos%2Fabc`]);
    // Fuera del portal → el Inicio del consultorio (safePortalNext), nunca un destino libre.
    h.xPathname = "//evil.example/x";
    h.redirects = [];
    await expect(ClinicLayout({ params: { slug: SLUG }, children: null })).rejects.toThrow(/NEXT_REDIRECT/);
    expect(h.redirects).toEqual([`/portal/incorporacion?next=${encodeURIComponent(`/portal/c/${SLUG}`)}`]);
  });

  it("cuenta sin la incorporación (Términos) → incorporación que vuelve al consultorio (H-AUTH-1)", async () => {
    h.needsOnboarding = true;
    await expect(ClinicLayout({ params: { slug: SLUG }, children: null })).rejects.toThrow(/NEXT_REDIRECT/);
    expect(h.redirects).toEqual([`/portal/incorporacion?next=${encodeURIComponent(`/portal/c/${SLUG}`)}`]);
  });

  it("PP0-a: la barra sigue la preferencia del dispositivo (cookie ks_ui): flotante y oculta por defecto, fija si se eligió", async () => {
    let html = await render(ClinicLayout({ params: { slug: SLUG }, children: null }));
    expect(html).toContain('data-variant="floating"');
    expect(html).toContain("data-autohide");
    h.uiCookie = "v1:tier=auto&bar=fixed&hide=0&chrome=sidebar&rail=1";
    html = await render(ClinicLayout({ params: { slug: SLUG }, children: null }));
    expect(html).toContain('data-variant="fixed"');
    expect(html).not.toContain("data-autohide");
  });

  it("H-PWA-1 / D-PP-16: manifest del consultorio con UNO, del hub con 2+; apple icon solo del consultorio; themeColor", async () => {
    const one = await generateMetadata({ params: { slug: SLUG } });
    expect(one.manifest).toBe(`/portal/c/${SLUG}/manifest.webmanifest`);
    expect(JSON.stringify(one.icons)).toContain(`/portal/c/${SLUG}/icons/maskable-512.png`);
    expect(one.appleWebApp).toMatchObject({ capable: true });
    h.shell = shell({ clinics: 2 });
    h.shellResult = { kind: "ok", shell: h.shell };
    const two = await generateMetadata({ params: { slug: SLUG } });
    expect(two.manifest).toBe("/portal/manifest.webmanifest");
    expect(two.icons).toBeUndefined();
    const vp = await generateViewport({ params: { slug: SLUG } });
    expect(vp.themeColor).toMatch(/^#[0-9a-f]{6}$/i);
    h.shellResult = { kind: "signed-out" };
    expect((await generateMetadata({ params: { slug: SLUG } })).manifest).toBeUndefined();
  });
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("[PP-UI-CLI-R2] Inicio", () => {
  it("próximo turno con «Cambiar día y horario» (el server lo permite), accesos y «Después»", async () => {
    h.list.proximos = [listItem("bk1", now + 5 * DAY), listItem("bk2", now + 9 * DAY), listItem("bk3", now + 12 * DAY)];
    h.details.set("bk1", detail("bk1"));
    const html = await render(ClinicHomePage({ params: { slug: SLUG } }));
    expect(html).toContain("Hola, Lucía");
    expect(html).toContain("Tu próximo turno");
    expect(html).toContain(`href="/portal/c/${SLUG}/turnos/bk1/reprogramar"`);
    expect(html).toContain(`href="/portal/c/${SLUG}/turnos/bk1"`);
    expect(html).toContain("Después");
    expect(html).toContain(`href="/portal/c/${SLUG}/turnos/bk2"`);
    expect(html).toContain(`href="/c/${SLUG}/booking"`); // Sacar turno (turnero abierto)
    expect(html).toContain(">Documentos<");
    expect(html).toContain("Podés cambiar tu turno hasta 12 h antes y cancelarlo hasta 24 h antes.");
  });

  it("fuera de plazo → «Ver turno» + «Cómo llegar» (sin «Cambiar día y horario»)", async () => {
    h.list.proximos = [listItem("bk1", now + 3 * 3_600_000)];
    h.details.set(
      "bk1",
      detail("bk1", {
        selfService: {
          cancel: { mode: "notify", reason: "out-of-window", alreadyNotified: false, notifiedAtIso: null },
          reschedule: { kind: "contact", reason: "out-of-window" },
          needsClinicContact: true,
        },
      })
    );
    const html = await render(ClinicHomePage({ params: { slug: SLUG } }));
    expect(html).not.toContain("/reprogramar");
    expect(html).toContain("Cómo llegar");
    expect(html).toMatch(/en 3 horas/);
  });

  it("sin turnos → vacío con «Sacar turno»; con el turnero cerrado, sin «Sacar turno»", async () => {
    let html = await render(ClinicHomePage({ params: { slug: SLUG } }));
    expect(html).toContain("No tenés turnos próximos");
    expect(html).toContain(`href="/c/${SLUG}/booking"`);
    h.shell = shell({ canBook: false });
    html = await render(ClinicHomePage({ params: { slug: SLUG } }));
    expect(html).not.toContain(`/c/${SLUG}/booking`);
  });
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("[PP-UI-CLI-R3] Turnos: Próximos / Historial", () => {
  it("Próximos agrupado por mes, con plan marcado y PENDING «A confirmar»; segmentado con la vista actual", async () => {
    h.list.proximos = [listItem("a", now + 2 * DAY, { isPlanBooking: true }), listItem("b", now + 3 * DAY, { status: "PENDING" })];
    const html = await render(ClinicBookingsPage({ params: { slug: SLUG } }));
    expect(html).toContain('data-bookings-view="proximos"');
    expect(html).toContain("Parte de tu plan");
    expect(html).toContain("A confirmar");
    expect(html).toMatch(/aria-current="page"[^>]*>Próximos</);
    expect(html).toContain(`href="/portal/c/${SLUG}/turnos/a"`);
  });

  it("Historial con estados y el pie de 12 meses; vacíos con su copy", async () => {
    h.list.historial = [listItem("c", now - 3 * DAY, { status: "COMPLETED" }), listItem("d", now - 9 * DAY, { status: "CANCELLED" })];
    let html = await render(ClinicBookingsPage({ params: { slug: SLUG }, searchParams: { ver: "historial" } }));
    expect(html).toContain("Realizado");
    expect(html).toContain("Cancelado");
    expect(html).toContain("Ves los turnos de los últimos 12 meses.");
    h.list.historial = [];
    html = await render(ClinicBookingsPage({ params: { slug: SLUG }, searchParams: { ver: "historial" } }));
    expect(html).toContain("Todavía no tenés turnos anteriores");
    html = await render(ClinicBookingsPage({ params: { slug: SLUG } }));
    expect(html).toContain("No tenés turnos próximos");
  });
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("[PP-UI-CLI-R4] detalle: cada variante de cancelar (R4) con el monto exacto (R5)", () => {
  const page = (id: string) => render(ClinicBookingPage({ params: { slug: SLUG, id } }));

  it("refund: «Cancelar turno» + hoja con el monto EXACTO del server; «Cambiar día y horario»; calendario", async () => {
    h.details.set("r", detail("r", { selfService: { cancel: { ...refund, refundCents: 612_350 }, reschedule: allowed, needsClinicContact: false } }));
    const html = await page("r");
    expect(html).toContain(SELF_SERVICE_COPY.actions.cancel);
    expect(html).toContain(`Te devolvemos la seña de ${formatARS(612_350)} por Mercado Pago`);
    expect(html).toContain(`href="/portal/c/${SLUG}/turnos/r/reprogramar"`);
    expect(html).toContain("https://app.test/booking/r/ics?t=tok");
    expect(html).toContain("Cómo llegar");
    expect(html).not.toContain(SELF_SERVICE_COPY.actions.notify);
    expect(html).not.toContain("data-clinic-contact");
  });

  it("cancel (sin plata): hoja sin reintegro", async () => {
    h.details.set("c", detail("c", { selfService: { cancel: { mode: "cancel", reason: "in-window", deadlineIso: iso(now + DAY) }, reschedule: allowed, needsClinicContact: false } }));
    const html = await page("c");
    expect(html).toContain(SELF_SERVICE_COPY.cancelSheet.noMoney);
    expect(html).not.toContain("Te devolvemos");
  });

  it("turno de plan (D-PP-3): «Avisar que no puedo ir», sin «Cancelar turno», nota del plan, etiqueta", async () => {
    h.details.set(
      "p",
      detail("p", {
        isPlanBooking: true,
        selfService: { cancel: { mode: "notify", reason: "plan-booking", alreadyNotified: false, notifiedAtIso: null }, reschedule: allowed, needsClinicContact: true },
      })
    );
    const html = await page("p");
    expect(html).toContain(SELF_SERVICE_COPY.actions.notify);
    expect(html).not.toContain(SELF_SERVICE_COPY.actions.cancel);
    expect(html).toContain("Los turnos de tu plan no se cancelan desde acá");
    expect(html).toContain("Parte de tu plan");
    expect(html).toContain("Le avisamos a Kine Palermo");
  });

  it("fuera de plazo (D-PP-4): aviso + WhatsApp y teléfono del consultorio, sin «Cambiar día y horario»", async () => {
    h.details.set(
      "o",
      detail("o", {
        selfService: {
          cancel: { mode: "notify", reason: "out-of-window", alreadyNotified: false, notifiedAtIso: null },
          reschedule: { kind: "contact", reason: "out-of-window" },
          needsClinicContact: true,
        },
      })
    );
    const html = await page("o");
    expect(html).toContain("Ya pasó el plazo para cambiar este turno online");
    expect(html).toContain("https://wa.me/5491122223333");
    expect(html).toContain("tel:01144445555");
    expect(html).not.toContain("/reprogramar");
  });

  it("ya avisó: nota «Le avisaste…» y sin el botón de avisar", async () => {
    h.details.set(
      "n",
      detail("n", {
        selfService: {
          cancel: { mode: "notify", reason: "out-of-window", alreadyNotified: true, notifiedAtIso: iso(now - 60_000) },
          reschedule: { kind: "contact", reason: "out-of-window" },
          needsClinicContact: true,
        },
      })
    );
    const html = await page("n");
    expect(html).toContain("Le avisaste a Kine Palermo");
    expect(html).not.toContain(SELF_SERVICE_COPY.actions.notify);
  });

  it("contact (plazo apagado / bloqueo): «escribile al consultorio» con accesos, sin hoja", async () => {
    h.details.set(
      "k",
      detail("k", {
        selfService: { cancel: { mode: "contact", reason: "window-off", blockers: [] }, reschedule: { kind: "contact", reason: "window-off" }, needsClinicContact: true },
      })
    );
    const html = await page("k");
    expect(html).toContain("Para cambiar o cancelar este turno, escribile al consultorio.");
    expect(html).toContain("data-clinic-contact");
    expect(html).not.toContain("<dialog");
  });

  it("cancelado por el paciente con reintegro en curso → línea de tiempo con el monto; por el consultorio → nota", async () => {
    h.details.set(
      "x",
      detail("x", {
        status: "CANCELLED",
        cancelledBy: "patient",
        refund: { status: "requested", cents: 600_000 },
        calendar: null,
        selfService: { cancel: { mode: null, reason: "not-active" }, reschedule: { kind: "unavailable", reason: "not-active" }, needsClinicContact: false },
      })
    );
    let html = await page("x");
    expect(html).toContain('data-refund="requested"');
    expect(html).toContain("Reintegro en proceso");
    expect(html).toContain(formatARS(600_000));
    expect(html).not.toContain("<dialog");
    h.details.set("y", detail("y", { status: "CANCELLED", cancelledBy: "clinic", calendar: null, selfService: { cancel: { mode: null, reason: "not-active" }, reschedule: { kind: "unavailable", reason: "not-active" }, needsClinicContact: false } }));
    html = await page("y");
    expect(html).toContain("El consultorio canceló este turno");
  });

  it("pagar: opción del server con su monto; del plan → «Ir a Pagos»", async () => {
    h.details.set(
      "pay",
      detail("pay", { pay: { kind: "payable", bookingId: "pay", options: [{ purpose: "DEPOSIT", amountCents: 600_000, label: "Pagar la seña" }] } })
    );
    let html = await page("pay");
    expect(html).toContain(`Pagar la seña · ${formatARS(600_000)}`);
    expect(html).toContain("Ir a Mercado Pago");
    h.details.set(
      "plan",
      detail("plan", { isPlanBooking: true, pay: { kind: "unavailable", bookingId: "plan", reason: "plan-total", message: "Este turno es parte de tu plan: pagalo desde «Pagar el plan»." } })
    );
    html = await page("plan");
    expect(html).toContain("pagalo desde «Pagar el plan»");
    expect(html).toContain(`href="/portal/c/${SLUG}/pagos"`);
  });

  it("turno ajeno o inexistente → 404", async () => {
    await expect(page("nope")).rejects.toThrow("NEXT_NOT_FOUND");
  });
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("[PP-UI-CLI-R5] «Cambiar día y horario»", () => {
  const page = (id: string) => render(ClinicBookingReschedulePage({ params: { slug: SLUG, id } }));
  const day = (offset: number) => new Date(now + offset * DAY).toISOString().slice(0, 10);

  it("permitido: días de la ventana (libres y completos), horarios, cambios restantes (D-PP-5)", async () => {
    h.details.set("a", detail("a"));
    h.slots = {
      ok: true,
      data: {
        kind: "window",
        remaining: 1,
        currentIso: iso(now + 5 * DAY),
        window: {
          days: [
            { date: day(6), status: "full", slots: [] },
            { date: day(7), status: "open", slots: [{ iso: iso(now + 7 * DAY), time: "09:00", available: true }] },
          ],
          nextFrom: day(9),
          reachedEnd: false,
          skippedFrom: null,
        },
      },
    };
    const html = await page("a");
    expect(html).toContain('data-reschedule-step="pick"');
    expect(html).toContain(SELF_SERVICE_COPY.reschedule.dayFull);
    expect(html).toContain("1 libre");
    expect(html).toContain("Te queda 1 cambio para este turno.");
    expect(html).toContain("Días siguientes");
  });

  it("cambios agotados → nota de K-SELF + accesos; no ofrecido online → «escribile»; error de la lista → su copy", async () => {
    h.details.set("l", detail("l", { selfService: { cancel: refund, reschedule: { kind: "contact", reason: "limit-reached" }, needsClinicContact: true } }));
    let html = await page("l");
    expect(html).toContain("Ya cambiaste este turno 2 veces");
    expect(html).toContain("data-clinic-contact");
    h.details.set("n", detail("n"));
    h.slots = { ok: true, data: { kind: "unavailable", reason: "not-offered", verdict: null, clinicContact: CTX.contact } };
    html = await page("n");
    expect(html).toContain("Este turno no se puede cambiar online");
    h.slots = { ok: false, error: "Demasiados intentos. Probá de nuevo en un minuto.", code: "rateLimited" };
    html = await page("n");
    expect(html).toContain("Demasiados intentos");
  });

  it("confirmar: Antes / Ahora y la seña sigue con el turno; listo: mail y calendario", () => {
    const html = renderToStaticMarkup(
      <RescheduleConfirm
        currentIso={iso(now + 5 * DAY)}
        toIso={iso(now + 7 * DAY)}
        serviceName="Consulta"
        durationMin={45}
        practitionerName="Lic. Carolina Ríos"
        placeLabel="Sede Gorriti · Gorriti 4870"
        paidOnlineCents={600_000}
        busy={false}
        confirming={false}
        canConfirm
        onConfirm={() => {}}
        onBack={() => {}}
      />
    );
    expect(html).toContain(SELF_SERVICE_COPY.reschedule.confirm);
    expect(html).toContain(`La seña de ${formatARS(600_000)} sigue con tu turno`);
    const done = renderToStaticMarkup(
      <RescheduleDone iso={iso(now + 7 * DAY)} now={new Date(now)} practitionerName="Lic. Carolina Ríos" links={{ list: "/l", calendar: "/d#calendario" }} />
    );
    expect(done).toContain(SELF_SERVICE_COPY.reschedule.doneTitle);
    expect(done).toContain("Te mandamos un mail con los datos nuevos.");
    expect(done).toContain('href="/d#calendario"');
    expect(done).toContain(SELF_SERVICE_COPY.actions.myBookings);
    // [PP-INT-W4-3] H-RSC-UI-3: el invitado vuelve a SU turno (no tiene «Mis turnos»).
    const guestDone = renderToStaticMarkup(
      <RescheduleDone guest iso={iso(now + 7 * DAY)} now={new Date(now)} practitionerName="Lic. Carolina Ríos" links={{ list: "/booking/b1/gestionar", calendar: "/booking/b1/gestionar#calendario", listLabel: GUEST_COPY.backToBooking }} />
    );
    expect(guestDone).toContain("Volver a tu turno");
    expect(GUEST_COPY.backToBooking).toBe("Volver a tu turno");
    expect(guestDone).not.toContain(SELF_SERVICE_COPY.actions.myBookings);
    expect(guestDone).toContain('href="/booking/b1/gestionar"');
  });
});
