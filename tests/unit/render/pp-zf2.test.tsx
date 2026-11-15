/**
 * [PP-ZF2] Fixer de cierre de PP (páginas del consultorio del portal): hallazgos ZB del revisor de UI
 * (`wip-20/pp-z-findings.md` § ZB). Símbolos REALES (pages, primitivas, islas, CSS); se mockea solo el borde de server
 * (shell memoizado, lecturas de MGA, `home-data`) y la navegación de Next, como `pp-ui-cli.test.tsx`.
 *
 *   [PP-ZF2-1] ZB-3: `c/[slug]/error.tsx` queda dentro de la marca del consultorio, sin el `Button` del workspace.
 *   [PP-ZF2-2] ZB-4: catch-all del portal y del consultorio → `notFound()` (los 404 del portal), sin tapar rutas reales.
 *   [PP-ZF2-3] ZB-5: `PortalListRow labelFirst` (rótulo arriba, valor abajo) en el detalle y en los dos Perfil.
 *   [PP-ZF2-4] ZB-6: sede sin dirección no repite «Principal / Principal».
 *   [PP-ZF2-5] ZB-9: «Continuar» de «Cambiar día y horario» sticky encima de la barra (sin barra en el invitado).
 *   [PP-ZF2-6] ZB-10: Inicio con «Tu tratamiento» (plan vivo) y «Te falta pagar» (solo con deuda, número de Pagos).
 *   [PP-ZF2-7] ZB-13: barra a 360 sin «Tratamien…» y accesos 2×2 en escritorio, targets ≥ 44.
 *   [PP-ZF2-8] ZB-15: una sola fuente del copy de la hoja «Pagar» (dice que el link sigue activo 24 h).
 *   [PP-ZF2-9] ZB-17: el detalle muestra el valor del turno aunque el consultorio no cobre online.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement, type ReactElement } from "react";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const h = vi.hoisted(() => ({
  shell: null as unknown,
  list: { proximos: [] as unknown[], historial: [] as unknown[] },
  details: new Map<string, unknown>(),
  slots: null as unknown,
  extras: { plan: null as unknown, dueCents: 0 },
  extrasCalls: [] as { plan: boolean }[],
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
  permanentRedirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
}));
vi.mock("@/lib/portal-clinic-shell-internal", () => ({
  resolvePortalClinicShell: async () => ({ kind: "ok", shell: h.shell }),
  loadPortalClinicShell: async () => h.shell,
}));
vi.mock("@/lib/portal-bookings-internal", () => ({
  getPortalBookings: async (_slug: string, view: "proximos" | "historial") => h.list[view],
  getPortalBookingDetail: async (_slug: string, id: string) => h.details.get(id) ?? null,
}));
vi.mock("@/components/portal/clinic/home-data", () => ({
  loadClinicHomeExtras: async (_slug: string, opts: { plan: boolean }) => {
    h.extrasCalls.push(opts);
    return { plan: opts.plan ? h.extras.plan : null, dueCents: h.extras.dueCents };
  },
}));
vi.mock("@/lib/portal-booking-manage", () => ({
  listPortalRescheduleSlots: async () => h.slots,
  cancelPortalBookingAction: async () => ({ ok: true, data: { replay: false, refund: null } }),
  notifyPortalCannotAttendAction: async () => ({ ok: true, data: { replay: false, notifiedAtIso: new Date().toISOString() } }),
  reschedulePortalBookingAction: async () => ({ ok: false, error: "x", code: "generic" }),
  startPortalBookingPaymentAction: async () => ({ ok: false, error: "x", code: "generic" }),
}));
vi.mock("@/lib/client-error-report", () => ({ reportClientError: () => {} }));
vi.mock("next/headers", () => ({
  cookies: () => ({ get: () => undefined }),
  headers: () => new Headers({}),
}));

import ClinicHomePage from "@/app/(portal)/portal/c/[slug]/page";
import ClinicBookingPage from "@/app/(portal)/portal/c/[slug]/turnos/[id]/page";
import ClinicBookingReschedulePage from "@/app/(portal)/portal/c/[slug]/turnos/[id]/reprogramar/page";
import { PortalList, PortalListRow } from "@/components/portal/ui/list";
import { portalClinicNav } from "@/lib/portal-nav";
import { formatARS } from "@/lib/format";
import type { PortalBookingDetailResult, PortalBookingListItem } from "@/lib/portal-bookings-internal";
import type { CancelDecision, RescheduleVerdict } from "@/lib/portal-self-service-types";
import type { PortalPlanDTO } from "@/lib/portal-types";

const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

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

function shell(o: { hasPlan?: boolean } = {}) {
  return {
    userId: "user-1",
    ctx: CTX,
    nav: portalClinicNav(SLUG, new Set(CTX.modules), { hasPlan: o.hasPlan ?? false, hasSharedExercises: false, bookingOpen: true }),
    patient: { firstName: "Lucía", initials: "LF" },
    clinics: [{ slug: SLUG, name: CTX.name, palette: "mint" as const, logoUrl: null, nextBookingIso: null }],
    install: { scope: "clinic" as const, slug: SLUG, manifest: `/portal/c/${SLUG}/manifest.webmanifest`, pwaScope: `/portal/c/${SLUG}/` },
  };
}

const refund: CancelDecision = { mode: "refund", reason: "in-window", refundCents: 600_000, refundSubject: "deposit", deadlineIso: iso(now + 4 * DAY) };
const allowed: RescheduleVerdict = { kind: "allowed", remaining: 2, deadlineIso: iso(now + 4 * DAY) };

function detail(id: string, o: Partial<PortalBookingDetailResult["booking"]> = {}): PortalBookingDetailResult {
  const { contact: _contact, ...clinic } = CTX;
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
      clinicContact: null,
      cancelledBy: null,
      refund: null,
      pay: { kind: "unavailable", bookingId: id, reason: "off", message: "Este consultorio no tiene pagos online." },
      calendar: null,
      policyNotice: null, // BC3 (integrador W3, AUS-PORT-H5): obligatorio en el DTO
      fee: null, // [CZ-$11] CZ (ZB-4/22): obligatorio en el DTO (el cargo vivo del turno cerrado)
      ...o,
      selfService: { cancel: refund, reschedule: allowed, needsClinicContact: false },
    },
  };
}

const render = async (el: Promise<ReactElement> | ReactElement) => renderToStaticMarkup(await el);
const listItem = (id: string, at: number): PortalBookingListItem => ({
  bookingId: id,
  scheduledForIso: iso(at),
  durationMin: 45,
  status: "CONFIRMED",
  serviceName: "Consulta de osteopatía",
  practitionerName: "Lic. Carolina Ríos",
  locationName: "Sede Gorriti",
  isPlanBooking: false,
});

function plan(done: number, total: number): PortalPlanDTO {
  return {
    programId: "prog-1",
    title: "Rehabilitación de rodilla izquierda",
    totalSessions: total,
    completedSessions: done,
    startDate: iso(now - 20 * DAY),
    sessions: Array.from({ length: total }, (_, i) => ({
      id: `s${i}`,
      index: i + 1,
      ordinal: i + 1,
      scheduledFor: iso(now + (i - done) * DAY),
      completedAt: i < done ? iso(now - (done - i) * DAY) : null,
      booking: null,
    })),
  };
}

beforeEach(() => {
  h.shell = shell();
  h.list = { proximos: [], historial: [] };
  h.details.clear();
  h.slots = null;
  h.extras = { plan: null, dueCents: 0 };
  h.extrasCalls = [];
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("[PP-ZF2-1] ZB-3: error del consultorio dentro de su marca", () => {
  const FILE = "app/(portal)/portal/c/[slug]/error.tsx";
  it("existe, es de cliente, reporta como portal y no usa primitivas del workspace", () => {
    expect(existsSync(join(ROOT, FILE))).toBe(true);
    const src = read(FILE);
    expect(src.startsWith('"use client"')).toBe(true);
    expect(src).toMatch(/reportClientError\(error, \{ kind: "portal" \}\)/);
    expect(src).not.toMatch(/@\/components\/ui\//);
  });
  it("pinta el estado de error con «Probar de nuevo» y el código, nunca el mensaje", async () => {
    const mod = (await import("@/app/(portal)/portal/c/[slug]/error")) as { default: (p: { error: Error & { digest?: string }; reset: () => void }) => ReactElement };
    const html = renderToStaticMarkup(createElement(mod.default, { error: Object.assign(new Error("SECRETO de la base"), { digest: "d1g" }), reset: () => {} }));
    expect(html).toContain('role="alert"');
    expect(html).toContain("No pudimos cargar esta pantalla");
    expect(html).toContain("Probar de nuevo");
    expect(html).toContain("d1g");
    expect(html).toContain("data-clinic-error");
    expect(html).not.toContain("SECRETO");
  });
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("[PP-ZF2-2] ZB-4: catch-all del portal → 404 del portal", () => {
  const PAGES = ["app/(portal)/portal/[...rest]/page.tsx", "app/(portal)/portal/c/[slug]/[...rest]/page.tsx"];
  it("los dos catch-all existen, son force-dynamic y llaman notFound()", async () => {
    for (const p of PAGES) {
      expect(existsSync(join(ROOT, p)), p).toBe(true);
      expect(read(p)).toMatch(/export const dynamic = "force-dynamic"/);
    }
    const hub = (await import("@/app/(portal)/portal/[...rest]/page")) as { default: () => unknown };
    const clinic = (await import("@/app/(portal)/portal/c/[slug]/[...rest]/page")) as { default: () => unknown };
    expect(() => hub.default()).toThrow("NEXT_NOT_FOUND");
    expect(() => clinic.default()).toThrow("NEXT_NOT_FOUND");
  });
  it("no tapan rutas reales: los segmentos estáticos hermanos siguen existiendo y el catch-all no es opcional", () => {
    for (const real of [
      "app/(portal)/portal/manifest.webmanifest/route.ts",
      "app/(portal)/portal/reclamar/route.ts",
      "app/(portal)/portal/c/[slug]/manifest.webmanifest/route.ts",
      "app/(portal)/portal/c/[slug]/icons/[name]/route.tsx",
      "app/(portal)/portal/c/[slug]/cuenta/route.ts",
      "app/(portal)/portal/c/[slug]/pagos/plan/route.ts",
      "app/(portal)/portal/c/[slug]/pagos/pagar/route.ts",
      "app/(portal)/portal/c/[slug]/documentos/[id]/pdf/route.ts",
    ]) {
      expect(existsSync(join(ROOT, real)), real).toBe(true);
    }
    // `[[...rest]]` (opcional) atraparía `/portal` y `/portal/c/<slug>` (Inicio): tiene que ser `[...rest]`.
    expect(existsSync(join(ROOT, "app/(portal)/portal/[[...rest]]"))).toBe(false);
    expect(existsSync(join(ROOT, "app/(portal)/portal/c/[slug]/[[...rest]]"))).toBe(false);
  });
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("[PP-ZF2-3] ZB-5: filas de datos con el rótulo arriba", () => {
  it("`labelFirst` pinta el rótulo (sub) ANTES del valor; sin la prop, el orden de siempre", () => {
    const first = renderToStaticMarkup(createElement(PortalList, null, createElement(PortalListRow, { title: "VALOR", subtitle: "RÓTULO", labelFirst: true } as never)));
    expect(first.indexOf("RÓTULO")).toBeLessThan(first.indexOf("VALOR"));
    const plain = renderToStaticMarkup(createElement(PortalList, null, createElement(PortalListRow, { title: "VALOR", subtitle: "RÓTULO" })));
    expect(plain.indexOf("VALOR")).toBeLessThan(plain.indexOf("RÓTULO"));
  });
  it("detalle del turno: «Servicio» arriba de «Consulta de osteopatía · 45 min»", async () => {
    h.details.set("a", detail("a"));
    const html = await render(ClinicBookingPage({ params: { slug: SLUG, id: "a" } }));
    expect(html.indexOf(">Servicio<")).toBeGreaterThan(-1);
    expect(html.indexOf(">Servicio<")).toBeLessThan(html.indexOf("Consulta de osteopatía · 45 min"));
    expect(html.indexOf(">Profesional<")).toBeLessThan(html.indexOf(">Lic. Carolina Ríos<"));
  });
  it("los dos Perfil usan `labelFirst` en las filas de datos", () => {
    for (const p of ["app/(portal)/portal/c/[slug]/perfil/page.tsx", "app/(portal)/portal/(hub)/perfil/page.tsx"]) {
      expect((read(p).match(/labelFirst/g) ?? []).length, p).toBeGreaterThanOrEqual(4);
    }
  });
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("[PP-ZF2-4] ZB-6: sede sin dirección", () => {
  it("rótulo «Consultorio» y el nombre una sola vez (no «Principal / Principal»)", async () => {
    h.details.set("a", detail("a", { locationName: "Principal", locationAddress: null }));
    const html = await render(ClinicBookingPage({ params: { slug: SLUG, id: "a" } }));
    expect((html.match(/>Principal</g) ?? []).length).toBe(1);
    expect(html).toContain(">Consultorio<");
    expect(html).not.toContain("Cómo llegar");
  });
  it("con dirección: el nombre de la sede es el rótulo y la dirección el valor", async () => {
    h.details.set("a", detail("a"));
    const html = await render(ClinicBookingPage({ params: { slug: SLUG, id: "a" } }));
    expect(html.indexOf(">Sede Gorriti<")).toBeLessThan(html.indexOf(">Gorriti 4870, Palermo<"));
  });
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("[PP-ZF2-5] ZB-9: «Continuar» a mano", () => {
  const css = strip(read("components/portal/clinic/clinic.module.css"));
  it("`.pickBar` es sticky encima de la barra (84 px + safe-area) y en el invitado pegado al fondo", () => {
    const base = css.match(/\.pickBar\s*\{[^}]*\}/)?.[0] ?? "";
    expect(base).toMatch(/position:\s*sticky/);
    expect(base).toMatch(/bottom:\s*calc\(var\(--safe-bottom\) \+ 84px\)/);
    expect(css).toMatch(/\.pickBar\[data-guest\]\s*\{[^}]*bottom:\s*calc\(var\(--safe-bottom\) \+ 12px\)/);
    // Escritorio: la barra es el riel, el «Continuar» va pegado al fondo.
    expect(css).toMatch(/@container \(min-width: 900px\)[\s\S]*\.pickBar\s*\{[^}]*bottom:\s*16px/);
  });
  it("el markup del portal no lleva `data-guest`; el invitado sí (mismo componente)", async () => {
    h.details.set("a", detail("a"));
    h.slots = {
      ok: true,
      data: {
        kind: "window",
        remaining: 1,
        currentIso: iso(now + 5 * DAY),
        window: { days: [{ date: new Date(now + 7 * DAY).toISOString().slice(0, 10), status: "open", slots: [{ iso: iso(now + 7 * DAY), time: "09:00", available: true }] }], nextFrom: null, reachedEnd: true, skippedFrom: null },
      },
    };
    const html = await render(ClinicBookingReschedulePage({ params: { slug: SLUG, id: "a" } }));
    expect(html).toContain("data-pick-bar");
    expect(html).not.toMatch(/data-pick-bar[^>]*data-guest|data-guest[^>]*data-pick-bar/);
    expect(read("components/portal/clinic/reschedule-flow.tsx")).toMatch(/data-guest=\{p\.scope\.kind === "guest" \? "" : undefined\}/);
  });
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("[PP-ZF2-6] ZB-10: Inicio con «Tu tratamiento» y «Te falta pagar»", () => {
  it("con plan vivo: tarjeta con el título, hechas / total y link a Tratamiento", async () => {
    h.shell = shell({ hasPlan: true });
    h.extras = { plan: plan(3, 10), dueCents: 0 };
    const html = await render(ClinicHomePage({ params: { slug: SLUG } }));
    expect(h.extrasCalls).toEqual([{ plan: true }]);
    expect(html).toContain("data-home-plan");
    expect(html).toContain("Tu tratamiento");
    expect(html).toContain("Rehabilitación de rodilla izquierda");
    expect(html).toMatch(/<b>3<\/b>\s*<span>de 10 sesiones hechas<\/span>/);
    expect(html).toContain(`href="/portal/c/${SLUG}/tratamiento"`);
    expect(html).not.toContain("data-home-due");
  });
  it("sin plan visible no se pide el plan (0 sentencias de más) ni se pinta la tarjeta", async () => {
    const html = await render(ClinicHomePage({ params: { slug: SLUG } }));
    expect(h.extrasCalls).toEqual([{ plan: false }]);
    expect(html).not.toContain("data-home-plan");
  });
  it("con deuda: «Te falta pagar» con el monto del server y link a Pagos; sin deuda, nada", async () => {
    h.extras = { plan: null, dueCents: 1_100_000 };
    let html = await render(ClinicHomePage({ params: { slug: SLUG } }));
    expect(html).toContain("data-home-due");
    expect(html).toContain("Te falta pagar");
    expect(html).toContain(formatARS(1_100_000));
    expect(html).toMatch(new RegExp(`href="/portal/c/${SLUG}/pagos"[^>]*data-home-due|data-home-due[^>]*href="/portal/c/${SLUG}/pagos"`));
    h.extras = { plan: null, dueCents: 0 };
    html = await render(ClinicHomePage({ params: { slug: SLUG } }));
    expect(html).not.toContain("data-home-due");
  });
  it("Inicio sigue siendo server: la tarjeta y la fila no son islas de cliente", () => {
    const src = read("components/portal/clinic/home-cards.tsx");
    expect(src).not.toMatch(/"use client"/);
  });
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("[PP-ZF2-7] ZB-13: rótulos de la barra y accesos", () => {
  it("a ≤ 370 px la etiqueta achica (10.5 px, tracking −0.01em) y la píldora gana ancho; el link sigue ≥ 44", () => {
    const css = strip(read("components/portal/ui/tab-bar.module.css"));
    const narrow = css.match(/@container \(max-width: 370px\)\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
    expect(narrow).toMatch(/\.label\s*\{[^}]*font-size:\s*10\.5px/);
    expect(narrow).toMatch(/\.label\s*\{[^}]*letter-spacing:\s*-0\.01em/);
    expect(narrow).not.toMatch(/min-height/);
    expect(css).toMatch(/\.link\s*\{[^}]*min-height:\s*44px/);
  });
  it("en escritorio (≥ 900) los accesos de Inicio van 2×2", () => {
    const css = strip(read("components/portal/clinic/clinic.module.css"));
    expect(css).toMatch(/@container \(min-width: 900px\)[\s\S]*\.qa\s*\{[^}]*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/);
  });
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("[PP-ZF2-8] ZB-15: copy de la hoja «Pagar» en un solo lugar", () => {
  it("el detalle usa `PAY_SHEET_TEXT` (con «sigue activo 24 h») y `clinic-copy` ya no exporta su copia", async () => {
    expect(read("components/portal/clinic/clinic-copy.ts")).not.toMatch(/export const PAY_SHEET_COPY/);
    const src = read("components/portal/clinic/booking-manage.tsx");
    expect(src).not.toMatch(/PAY_SHEET_COPY/);
    // El cuerpo de la hoja se pinta al abrirla (estado de cliente): se fija la fuente que usa.
    expect(src).toMatch(/\{PAY_SHEET_TEXT\.how\}/);
    const { PAY_SHEET_TEXT } = await import("@/components/portal/payments/pay-sheet-copy");
    expect(PAY_SHEET_TEXT.how).toContain("el link de pago sigue activo 24 h");
    // Y el botón «Pagar» sigue en el detalle con el monto del server.
    h.details.set(
      "p",
      detail("p", { pay: { kind: "payable", bookingId: "p", options: [{ purpose: "REST", amountCents: 1_200_000, label: "Pagar el turno" }] } })
    );
    const html = await render(ClinicBookingPage({ params: { slug: SLUG, id: "p" } }));
    expect(html).toContain(`Pagar el turno · ${formatARS(1_200_000)}`);
  });
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("[PP-ZF2-9] ZB-17: valor del turno sin cobro online", () => {
  it("consultorio sin pagos online: «Valor del turno» con el monto y «Lo pagás en el consultorio»", async () => {
    h.details.set("a", detail("a", { copagoCents: 1_200_000 }));
    const html = await render(ClinicBookingPage({ params: { slug: SLUG, id: "a" } }));
    expect(html).toContain("Valor del turno");
    expect(html).toContain(formatARS(1_200_000));
    expect(html).toContain("Lo pagás en el consultorio.");
  });
  it("sin valor (a confirmar o 0) no se inventa un monto; turno de plan, tampoco (lo dice el plan)", async () => {
    h.details.set("a", detail("a", { copagoCents: null }));
    let html = await render(ClinicBookingPage({ params: { slug: SLUG, id: "a" } }));
    expect(html).not.toContain("Valor del turno");
    h.details.set("p", detail("p", { copagoCents: 900_000, isPlanBooking: true }));
    html = await render(ClinicBookingPage({ params: { slug: SLUG, id: "p" } }));
    expect(html).not.toContain("Valor del turno");
  });
  it("el DTO del detalle lleva `copagoCents` (allow-list) y el invitado lo recibe en null", () => {
    const src = read("lib/portal-bookings-internal.ts");
    expect(src).toMatch(/"copagoCents",/);
    expect(src).toMatch(/copagoCents: guest \? null : b\.copagoCents/);
  });
});
