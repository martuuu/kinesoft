/**
 * [PP-UI-PAY] Render de la pestaña «Pagos» del consultorio (plan §33 §5.1, P3, P2, D-PP-18, H-PPB-5), del comprobante,
 * del alias `cuenta` (§5.5) y del «Volver a <Consultorio>» de `/pagar` (H-PAY-2).
 *
 * Símbolos REALES: las pages de `app/(portal)/portal/c/[slug]/{pagos,cuenta}/**`, `components/portal/payments/*`,
 * `portalPayErrorMessage` y `PayLinkView`. Se mockea solo el borde de server (el shell memoizado del layout y las
 * lecturas de la pestaña) con DTOs de la forma exacta del contrato, y la navegación de Next. Sin DOM:
 * `renderToStaticMarkup`. La hoja es un `<dialog>` cerrado pero con su form en el HTML, así que se afirma qué elección
 * (y ningún monto) viaja en el POST.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { formatARS } from "@/lib/format";

const h = vi.hoisted(() => ({
  redirects: [] as string[],
  shell: null as unknown,
  page: null as unknown,
  receipt: null as unknown,
}));

vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/portal/c/palermo/pagos",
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
  loadPortalClinicShell: async () => h.shell,
  resolvePortalClinicShell: async () => (h.shell ? { kind: "ok", shell: h.shell } : { kind: "not-found" }),
}));
vi.mock("@/lib/portal-payments-page-internal", async (orig) => {
  const actual = await orig<typeof import("@/lib/portal-payments-page-internal")>();
  return {
    portalPayErrorMessage: actual.portalPayErrorMessage,
    getPortalPaymentsPage: async () => h.page,
    getPortalPaymentReceipt: async (_slug: string, id: string) => ((h.receipt as { id?: string } | null)?.id === id ? h.receipt : null),
  };
});

import PaymentsPage from "@/app/(portal)/portal/c/[slug]/pagos/page";
import ReceiptPage from "@/app/(portal)/portal/c/[slug]/pagos/[id]/page";
import { GET as legacyAccountGET } from "@/app/(portal)/portal/c/[slug]/cuenta/route";
import { PayLinkView } from "@/components/payments/pay-link-view";
import type { PortalPaymentsPageDTO, PortalPlanPayOffer } from "@/lib/portal-payments-page-internal";
import type { PortalAccountDTO } from "@/lib/portal-account-types";

const SLUG = "palermo";
const NOW = Date.now();
const iso = (days: number) => new Date(NOW + days * 86_400_000).toISOString();

function shell(over: { surfacesOpen?: boolean; mpConnected?: boolean; policyMode?: "OFF" | "OPTIONAL" | "REQUIRED"; whatsapp?: string | null } = {}) {
  return {
    userId: "u1",
    ctx: {
      slug: SLUG,
      name: "Kine Palermo",
      vertical: "KINESIOLOGY",
      palette: "mint",
      logoUrl: null,
      contact: { whatsapp: over.whatsapp === undefined ? "+5491122223333" : over.whatsapp, phone: "011 4444-5555" },
      windows: { cancelMinMinutes: null, rescheduleMinMinutes: null },
      dayReminderHour: null,
      payments: { policyMode: over.policyMode ?? "OPTIONAL", planPaymentMode: "PER_BOOKING", mpConnected: over.mpConnected ?? true },
      modules: ["planes"],
      bookingOpen: true,
      surfacesOpen: over.surfacesOpen ?? true,
    },
    nav: { tabs: [], treatment: { plan: true, exercises: false, documents: false }, treatmentLabel: "Tratamiento", canBook: true },
    patient: { firstName: "Ana", initials: "AP" },
    clinics: [],
    install: { scope: "clinic", manifest: "/portal/c/palermo/manifest.webmanifest" },
  };
}

type Plan = PortalAccountDTO["plans"][number];
function plan(over: Partial<Plan> = {}): Plan {
  return {
    programId: "prog1",
    title: "Rehabilitación de rodilla",
    sessionWord: "sesión",
    agreed: { kind: "amount", cents: 11_000_000 },
    collectedCents: 2_200_000,
    pendingCents: 1_100_000,
    // «a favor contra lo devengado» del staff: NUNCA se pinta como «Saldo a favor» (H-PPB-5).
    creditCents: 777_700,
    inProcessCents: 0,
    status: "ACTIVE",
    dueCents: 8_800_000,
    overpaidCents: 0,
    ...over,
  };
}

function page(over: {
  plans?: Plan[];
  offers?: Record<string, PortalPlanPayOffer>;
  payable?: PortalPaymentsPageDTO["payments"]["payable"];
  planOfBooking?: Record<string, string>;
  history?: PortalPaymentsPageDTO["payments"]["history"];
  inProcessCents?: number;
  looseBookings?: PortalAccountDTO["looseBookings"];
  totals?: Partial<PortalAccountDTO["totals"]>;
}): PortalPaymentsPageDTO {
  const plans = over.plans ?? [];
  return {
    payments: {
      account: {
        plans,
        looseBookings: over.looseBookings ?? [],
        totals: { pendingCents: plans.reduce((a, p) => a + p.pendingCents, 0), creditCents: 0, overpaidCents: plans.reduce((a, p) => a + p.overpaidCents, 0), ...over.totals },
      },
      payable: over.payable ?? [],
      history: over.history ?? [],
      inProcessCents: over.inProcessCents ?? 0,
    },
    offers: over.offers ?? {},
    planOfBooking: over.planOfBooking ?? {},
  };
}

const offer = (mode: PortalPlanPayOffer["mode"], pay: PortalPlanPayOffer["pay"]): Record<string, PortalPlanPayOffer> => ({ prog1: { programId: "prog1", mode, pay } });

async function render(el: Promise<ReactElement> | ReactElement): Promise<string> {
  return renderToStaticMarkup(await el);
}
const pagos = (searchParams: Record<string, string> = {}) => render(PaymentsPage({ params: { slug: SLUG }, searchParams }));

beforeEach(() => {
  h.redirects = [];
  h.shell = shell();
  h.page = page({});
  h.receipt = null;
});

function expectCleanCopy(html: string) {
  expect(html).not.toMatch(/reembolso/i);
  expect(html).not.toContain("→");
  // Ningún monto crudo en centavos.
  expect(html).not.toMatch(/\b\d{6,}\b(?![^<]*cuenta)/);
}

describe("[PP-UI-PAY-R1] P3 · plan con modo TOTAL", () => {
  it("Pactado / Pagado / Falta pagar del server; sin «Saldo a favor» (el crédito del staff no se pinta); «Pagar el plan» con su hoja", async () => {
    h.page = page({ plans: [plan()], offers: offer("TOTAL", { kind: "payable", amountCents: 8_800_000, capped: false }) });
    const html = await pagos();
    expect(html).toMatch(/<h1[^>]*>Pagos<\/h1>/);
    expect(html).toContain('data-plan-card="prog1"');
    expect(html).toMatch(/data-p3="agreed"><span>Pactado<\/span><b[^>]*>\$\s*110\.000<\/b>/);
    expect(html).toMatch(/data-p3="paid"><span>Pagado<\/span><b[^>]*>\$\s*22\.000<\/b>/);
    expect(html).toMatch(/data-p3="due"><span>Falta pagar<\/span><b[^>]*>\$\s*88\.000<\/b>/);
    expect(html).not.toContain("Saldo a favor");
    expect(html).not.toContain(formatARS(777_700));
    // «Te falta pagar» = lo atendido y sin pagar (totals.pendingCents).
    expect(html).toContain("Te falta pagar");
    expect(html).toContain(formatARS(1_100_000));
    // La hoja: form POST a la ruta de la pestaña, la elección del plan y NINGÚN monto en los campos.
    expect(html).toContain('data-pay-sheet="plan"');
    expect(html).toContain(`action="/portal/c/${SLUG}/pagos/pagar"`);
    expect(html).toContain('method="post"');
    expect(html).toContain('name="choice" value="plan:prog1"');
    expect(html).not.toMatch(/name="(amount|amountCents|monto)"/);
    expect(html).toContain("Vas a pagar");
    expect(html).toContain("Ir a Mercado Pago");
    expectCleanCopy(html);
  });

  it("pagó de más → «Saldo a favor» en el plan y en el estado de cuenta; COMPLETED con deuda también se paga (P2)", async () => {
    h.page = page({
      plans: [plan({ status: "COMPLETED", collectedCents: 11_500_000, dueCents: 0, overpaidCents: 500_000, pendingCents: 0 })],
      offers: offer("TOTAL", { kind: "none" }),
    });
    let html = await pagos();
    expect(html).toMatch(/data-p3="overpaid"><span>Saldo a favor<\/span><b[^>]*>\$\s*5\.000<\/b>/);
    expect(html).toContain('data-p3="overpaid-total"');
    expect(html).toContain("Terminado");
    expect(html).not.toContain('data-pay-sheet="plan"');

    h.page = page({ plans: [plan({ status: "COMPLETED" })], offers: offer("TOTAL", { kind: "payable", amountCents: 8_800_000, capped: false }) });
    html = await pagos();
    expect(html).toContain('data-pay-sheet="plan"');
  });

  it("plan sin precio → «A confirmar en el consultorio», nunca $ 0; con tope de MP, la hoja lo avisa", async () => {
    h.page = page({ plans: [plan({ agreed: null, dueCents: null })] });
    let html = await pagos();
    expect(html).toMatch(/data-p3="due"><span>Falta pagar<\/span><b[^>]*>A confirmar en el consultorio<\/b>/);
    h.page = page({ plans: [plan({ dueCents: 150_000_000 })], offers: offer("TOTAL", { kind: "payable", amountCents: 100_000_000, capped: true }) });
    html = await pagos();
    expect(html).toContain("Mercado Pago cobra hasta");
  });

  it("pago del plan en proceso → la tarjeta lo dice y no ofrece pagar", async () => {
    h.page = page({
      plans: [plan({ inProcessCents: 1_100_000 })],
      offers: offer("TOTAL", { kind: "blocked", reason: "in-flight", message: "Hay un pago en proceso." }),
      inProcessCents: 1_100_000,
    });
    const html = await pagos();
    expect(html).toContain("Hay un pago en proceso.");
    expect(html).not.toContain('data-pay-sheet="plan"');
    expect(html).toContain("Mercado Pago está procesando tu pago de");
    expect(html).toMatch(/data-p3="in-process"/);
  });
});

describe("[PP-ZG-11] ZB-11 · el subtítulo de «Te falta pagar» con plan", () => {
  it("con un plan que debe → `dueSubWithPlan`; sin plan (solo sueltos) → `dueSub`", async () => {
    h.page = page({ plans: [plan()] });
    let html = await pagos();
    expect(html).toContain("Te falta pagar");
    expect(html).toContain("también del plan. Lo que falta del plan completo está abajo.");

    // Plan saldado (dueCents 0) o sin precio (null): vuelve el subtítulo de siempre.
    h.page = page({ plans: [plan({ dueCents: 0 })] });
    html = await pagos();
    expect(html).toContain("Por lo que ya te atendieron y todavía no pagaste.");
    expect(html).not.toContain("también del plan");

    h.page = page({
      looseBookings: [{ id: "l1", date: iso(-3), serviceName: "Consulta", amount: { kind: "amount", cents: 1_200_000 }, paid: false, inProcess: false, pending: false, cancelled: false }],
      totals: { pendingCents: 1_200_000 },
    });
    html = await pagos();
    expect(html).toContain("Por lo que ya te atendieron y todavía no pagaste.");
    expect(html).not.toContain("también del plan");
  });
});

describe("[PP-UI-PAY-R2] sin plan", () => {
  it("«Estás al día», sin tarjeta de plan, historial vacío", async () => {
    const html = await pagos();
    expect(html).not.toContain("data-plan-card");
    expect(html).toContain("Estás al día");
    expect(html).toContain("Todavía no hiciste pagos online en este consultorio.");
    // Con cobro online no dice «los pagos se hacen en el consultorio» (eso es solo con el cobro apagado, R5).
    expect(html).toContain("No debés nada de lo que ya te atendieron.");
    expect(html).not.toContain("Los pagos se hacen en el consultorio.");
    expect(html).not.toContain("Para pagar");
  });

  it("turno suelto «a confirmar» ya atendido → «No tenés deuda con monto definido» y la fila «A confirmar»", async () => {
    h.page = page({
      looseBookings: [{ id: "l1", date: iso(-3), serviceName: "Consulta", amount: { kind: "to_confirm" }, paid: false, inProcess: false, pending: false, cancelled: false }],
    });
    const html = await pagos();
    expect(html).toContain("No tenés deuda con monto definido");
    expect(html).toContain("Turnos atendidos sin pagar");
    expect(html).toContain("A confirmar en el consultorio");
  });
});

describe("[PP-UI-PAY-R3] modo por turno (PER_BOOKING)", () => {
  it("el plan dice que se paga turno por turno y no ofrece «Pagar el plan»; «Para pagar» con las opciones del server", async () => {
    h.page = page({
      plans: [plan()],
      offers: offer("PER_BOOKING", { kind: "none" }),
      payable: [
        {
          bookingId: "b1",
          scheduledFor: iso(5),
          isPlan: false,
          options: [
            { purpose: "DEPOSIT", amountCents: 600_000, label: "Pagar la seña" },
            { purpose: "REST", amountCents: 1_250_000, label: "Pagar el turno" },
          ],
        },
      ],
      looseBookings: [{ id: "b1", date: iso(5), serviceName: "Consulta", amount: { kind: "amount", cents: 1_250_000 }, paid: false, inProcess: false, pending: true, cancelled: false }],
    });
    const html = await pagos();
    expect(html).toContain("En este consultorio el plan se paga sesión por sesión, desde cada turno.");
    expect(html).not.toContain('data-pay-sheet="plan"');
    expect(html).not.toContain("plan:prog1");
    expect(html).toContain('data-payable="b1"');
    expect(html).toContain('value="turno:b1:DEPOSIT"');
    expect(html).toContain('value="turno:b1:REST"');
    expect(html).toContain("Pagar la seña");
    expect(html).toContain(formatARS(600_000));
    expect(html).toContain("La seña se descuenta del valor del turno.");
    // Hallazgo 61: el turno que está en «Para pagar» no se repite en «Turnos atendidos sin pagar».
    expect(html).not.toContain("Turnos atendidos sin pagar");
    expectCleanCopy(html);
  });
});

describe("[PP-UI-PAY-R4] modo «Ambos» (D-PP-18)", () => {
  it("UNA hoja con «Todo lo que falta» y el turno del plan ya hecho como radios", async () => {
    h.page = page({
      plans: [plan()],
      offers: offer("BOTH", { kind: "payable", amountCents: 8_800_000, capped: false }),
      payable: [{ bookingId: "b2", scheduledFor: iso(-7), isPlan: true, options: [{ purpose: "REST", amountCents: 1_100_000, label: "Pagar el turno" }] }],
      planOfBooking: { b2: "prog1" },
    });
    const html = await pagos();
    const sheet = html.slice(html.indexOf('data-pay-sheet="plan"'));
    expect(sheet).toMatch(/type="radio" name="choice" checked="" value="plan:prog1"/);
    expect(sheet).toContain('type="radio" name="choice" value="turno:b2:REST"');
    expect(sheet).toContain("Todo lo que falta");
    expect(sheet).toContain("Solo el turno del");
    // Y el turno sigue en «Para pagar» (PER_BOOKING ∪ BOTH, prototipo).
    expect(html).toContain('data-payable="b2"');
  });
});

describe("[PP-UI-PAY-R5] consultorio suspendido / Mercado Pago apagado", () => {
  it.each([
    ["suspendido", { surfacesOpen: false }],
    ["MP apagado", { mpConnected: false }],
    ["política OFF", { policyMode: "OFF" as const }],
  ])("%s → no se ofrece nada y aparece el contacto del consultorio", async (_n, over) => {
    h.shell = shell(over);
    h.page = page({
      plans: [plan()],
      offers: offer("TOTAL", { kind: "payable", amountCents: 8_800_000, capped: false }),
      payable: [{ bookingId: "b1", scheduledFor: iso(5), isPlan: false, options: [{ purpose: "REST", amountCents: 1_250_000, label: "Pagar el turno" }] }],
    });
    const html = await pagos();
    expect(html).toContain('data-payments-online="off"');
    expect(html).not.toContain('method="post"');
    expect(html).not.toContain("data-pay-sheet");
    expect(html).not.toContain("Para pagar<");
    expect(html).toContain("data-pay-contact");
    expect(html).toContain("Para pagar, escribile o llamá al consultorio.");
    expect(html).not.toContain("podés pagar online");
    expect(html).toContain("https://wa.me/");
    expect(html).toContain('href="tel:');
  });
});

describe("[PP-UI-PAY-R6] errores de vuelta del POST e historial", () => {
  it("?error= conocido → alerta con el copy fijo; desconocido → nada (no se pinta la URL)", async () => {
    let html = await pagos({ error: "plan-no-account" });
    expect(html).toContain('role="alert"');
    expect(html).toContain("No hay una cuenta de Mercado Pago conectada para cobrar este plan.");
    html = await pagos({ error: "<b>hola</b>" });
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain("hola");
  });

  it("historial: pago con comprobante (link) y reintegro como fila aparte con «+ $»", async () => {
    h.page = page({
      history: [
        { id: "ch1", title: "Seña del turno del vie 10/10 10:00", status: "REFUNDED", amountCents: 600_000, at: iso(-30), refundedAt: iso(-25), receipt: null, bookingId: "b9" },
        { id: "ch2", title: "Saldo del plan", status: "PAID", amountCents: 1_100_000, at: iso(-10), refundedAt: null, receipt: null, bookingId: null },
      ],
    });
    const html = await pagos();
    expect(html).toContain("Pagos y reintegros");
    expect(html).toContain(`href="/portal/c/${SLUG}/pagos/ch2"`);
    expect(html).toContain(`href="/portal/c/${SLUG}/pagos/ch1"`);
    expect(html).toContain("Reintegro · Seña del turno del vie 10/10 10:00");
    expect(html).toContain(`+ ${formatARS(600_000)}`);
    expectCleanCopy(html);
  });
});

describe("[PP-UI-PAY-R7] comprobante, alias y /pagar", () => {
  it("comprobante: marca del consultorio, monto, estado y filas de Mercado Pago; otro id → 404", async () => {
    h.receipt = {
      id: "ch2",
      title: "Saldo del plan",
      status: "PAID",
      amountCents: 1_100_000,
      at: iso(-10),
      refundedAt: null,
      receipt: { operationId: "1794283826269002", approvedAtLabel: "08/11/2026, 21:14", methodLabel: "Tarjeta de débito Visa", paidAmountCents: 1_100_000 },
      bookingId: "b7",
    };
    const html = await render(ReceiptPage({ params: { slug: SLUG, id: "ch2" } }));
    expect(html).toContain("Kine Palermo");
    expect(html).toContain(formatARS(1_100_000));
    expect(html).toContain("Pagado");
    expect(html).toContain("1794283826269002");
    expect(html).toContain("Tarjeta de débito Visa");
    expect(html).toContain(`href="/portal/c/${SLUG}/turnos/b7"`);
    await expect(render(ReceiptPage({ params: { slug: SLUG, id: "otro" } }))).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("§5.5: /cuenta → 308 a /pagos", async () => {
    // `cuenta` es un route: 308 HTTP sin pasar por el layout (ni leer nada).
    const res = legacyAccountGET(new Request(`http://localhost:3000/portal/c/${SLUG}/cuenta`), { params: { slug: SLUG } });
    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe(`http://localhost:3000/portal/c/${SLUG}/pagos`);
  });

  it("[PP-W4F3] W4R-3: /pagos/plan es un route → 308 HTTP a /pagos, no-store (sin pasar por el layout)", async () => {
    const mod = (await import("@/app/(portal)/portal/c/[slug]/pagos/plan/route")) as {
      GET: (req: Request, ctx: { params: { slug: string } }) => Response;
    };
    const res = mod.GET(new Request(`http://localhost:3000/portal/c/${SLUG}/pagos/plan`), { params: { slug: SLUG } });
    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe(`http://localhost:3000/portal/c/${SLUG}/pagos`);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("H-PAY-2: /pagar de un link del portal → «Volver a <Consultorio>»; uno del staff, sin «Volver»", () => {
    const base = {
      status: "paid" as const,
      clinicName: "Kine Palermo",
      practitionerName: null,
      amountCents: 600_000,
      concept: "Seña del turno del vie 10/10 10:00",
      expiresAt: iso(1),
      checkoutUrl: null,
      receipt: null,
    };
    let html = renderToStaticMarkup(
      <PayLinkView link={{ ...base, back: { label: "Volver a Kine Palermo", href: `/portal/c/${SLUG}/pagos` } }} r="ok" resetHref="/pagar/x" />
    );
    expect(html).toContain("Volver a Kine Palermo");
    expect(html).toContain(`href="/portal/c/${SLUG}/pagos"`);
    html = renderToStaticMarkup(<PayLinkView link={{ ...base, back: null }} r={null} resetHref="/pagar/x" />);
    expect(html).not.toContain("data-pay-back");
  });
});
