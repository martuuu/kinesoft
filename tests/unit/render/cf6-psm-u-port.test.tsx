/**
 * [CF6-PSM-U-PORT] CF6b W3 · el portal con la seña y la multa del plan (C-PSM13, C-PSM5; handoff «PSM-PORT → W3»).
 *
 *  - PORT1: Inicio con la fila APARTE «Tenés que pagar la seña de tu plan: $X.» (`ClinicHomeExtras.depositDueCents`), sin
 *    sumarla a «Te falta pagar» ni a la del cargo.
 *  - PORT2: Pagos con la fila «Seña del plan» y «Pagar la seña» (`offers[programId].deposit.pay === "online"`, la misma hoja
 *    POST con `sena:<programId>` y ningún monto en el form) o «Se paga en el consultorio»; ausente = nada.
 *  - PORT3: la elección `sena:` de la hoja (encode/parse estricto) llega al POST real.
 *  - PORT4: los cargos de turnos de plan salen UNA vez, en «Cargos» (nunca en la tarjeta del plan), y ni el concepto de la
 *    hoja de la seña ni la fila de Inicio llevan título del plan, servicio ni profesional. Bytes: las superficies siguen
 *    siendo server components (la isla `pay-sheet` no suma imports).
 *
 * Símbolos REALES: las pages `app/(portal)/portal/c/[slug]/{page,pagos/page}.tsx`, `components/portal/**` y el route
 * handler del POST. Se mockea solo el borde de server (shell memoizado, lecturas) con DTOs de la forma del contrato. Sin
 * DOM: `renderToStaticMarkup`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReactElement } from "react";

const h = vi.hoisted(() => ({
  shell: null as unknown,
  page: null as unknown,
  extras: { plan: null as unknown, dueCents: 0, feeDueCents: 0, depositDueCents: 0 as number | undefined },
  started: [] as unknown[],
}));

vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));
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
vi.mock("@/lib/portal-clinic-shell-internal", () => ({
  loadPortalClinicShell: async () => h.shell,
  resolvePortalClinicShell: async () => (h.shell ? { kind: "ok", shell: h.shell } : { kind: "not-found" }),
}));
vi.mock("@/lib/portal-bookings-internal", () => ({
  getPortalBookings: async () => [],
  getPortalBookingDetail: async () => null,
}));
vi.mock("@/components/portal/clinic/home-data", () => ({
  loadClinicHomeExtras: async () => ({ ...h.extras }),
}));
vi.mock("@/lib/portal-payments-page-internal", async (orig) => {
  const actual = await orig<typeof import("@/lib/portal-payments-page-internal")>();
  return {
    portalPayErrorMessage: actual.portalPayErrorMessage,
    getPortalPaymentsPage: async () => h.page,
    startPortalPayment: async (_slug: string, choice: unknown) => {
      h.started.push(choice);
      return { ok: true, checkoutUrl: "https://mp.example/checkout/1" };
    },
  };
});

import ClinicHomePage from "@/app/(portal)/portal/c/[slug]/page";
import PaymentsPage from "@/app/(portal)/portal/c/[slug]/pagos/page";
import { POST as payPOST } from "@/app/(portal)/portal/c/[slug]/pagos/pagar/route";
import { encodePayChoice, parsePayChoice, PAYMENTS_COPY } from "@/components/portal/payments/payments-logic";
import { PLAN_DEPOSIT_FLIGHT } from "@/components/portal/payments/payments-view";
import { PLAN_DEPOSIT_COPY } from "@/lib/plan-deposit-types";
import { formatARS } from "@/lib/format";
import { clinicPayments } from "@/lib/portal-paths";
import type { PortalPaymentsPageDTO, PortalPlanPayOffer } from "@/lib/portal-payments-page-internal";
import type { PortalAccountDTO } from "@/lib/portal-account-types";
import type { PortalFeeDTO } from "@/lib/portal-payments-internal";

const ROOT = process.cwd();
const SLUG = "palermo";
const PLAN_TITLE = "Rehabilitación de rodilla";
const PRO = "Lic. Martina Gómez";
const SERVICE = "Kinesiología motora";
const render = async (el: Promise<ReactElement> | ReactElement) => renderToStaticMarkup(await el);
/** `renderToStaticMarkup` escapa el texto: comparo contra el HTML del literal. */
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");
const count = (hay: string, needle: string) => hay.split(needle).length - 1;

function shell(over: { policyMode?: "OFF" | "OPTIONAL" | "REQUIRED"; mpConnected?: boolean } = {}) {
  return {
    userId: "u1",
    ctx: {
      slug: SLUG,
      name: "Kine Palermo",
      vertical: "KINESIOLOGY",
      palette: "mint",
      logoUrl: null,
      contact: { whatsapp: "+5491122223333", phone: "011 4444-5555" },
      windows: { cancelMinMinutes: null, rescheduleMinMinutes: null },
      dayReminderHour: null,
      payments: { policyMode: over.policyMode ?? "OPTIONAL", planPaymentMode: "PER_BOOKING", mpConnected: over.mpConnected ?? true },
      modules: ["planes"],
      bookingOpen: true,
      surfacesOpen: true,
    },
    nav: {
      tabs: [{ key: "tratamiento", href: `/portal/c/${SLUG}/tratamiento`, label: "Tratamiento" }],
      treatment: { plan: true, exercises: false, documents: false },
      treatmentLabel: "Tratamiento",
      canBook: true,
    },
    patient: { firstName: "Ana", initials: "AP" },
    clinics: [],
    install: { scope: "clinic", manifest: "/portal/c/palermo/manifest.webmanifest" },
  };
}

type Plan = PortalAccountDTO["plans"][number];
function plan(over: Partial<Plan> = {}): Plan {
  return {
    programId: "prog1",
    title: PLAN_TITLE,
    sessionWord: "sesión",
    agreed: { kind: "amount", cents: 11_000_000 },
    collectedCents: 0,
    pendingCents: 0,
    creditCents: 0,
    inProcessCents: 0,
    status: "ACTIVE",
    dueCents: 11_000_000,
    overpaidCents: 0,
    ...over,
  };
}

function fee(over: Partial<PortalFeeDTO> = {}): PortalFeeDTO {
  return {
    feeId: "fee1",
    // El concepto del server (C-AUS8 / C-PSM13): sin título del plan, servicio ni profesional.
    title: "Cargo por ausencia del turno del lun 9/11 10:30",
    kind: "NO_SHOW",
    status: "PENDING",
    paidWith: null,
    amountCents: 500_000,
    depositAppliedCents: 0,
    owedCents: 500_000,
    createdAt: new Date().toISOString(),
    pay: { kind: "payable", amountCents: 500_000, label: "Pagar el cargo" },
    ...over,
  };
}

function page(over: { plans?: Plan[]; offers?: Record<string, PortalPlanPayOffer>; fees?: PortalFeeDTO[]; pendingCents?: number } = {}): PortalPaymentsPageDTO {
  const plans = over.plans ?? [];
  const fees = over.fees ?? [];
  return {
    payments: {
      account: {
        plans,
        looseBookings: [],
        totals: { pendingCents: over.pendingCents ?? 0, creditCents: 0, overpaidCents: 0 },
      },
      payable: [],
      history: [],
      inProcessCents: 0,
      fees,
      feesOwedCents: fees.filter((f) => f.status === "PENDING").reduce((a, f) => a + f.owedCents, 0),
    },
    offers: over.offers ?? {},
    planOfBooking: {},
  } as PortalPaymentsPageDTO;
}

const withDeposit = (pay: "online" | "clinic" | "in-flight", amountCents = 2_000_000, base: Partial<PortalPlanPayOffer> = {}): Record<string, PortalPlanPayOffer> => ({
  prog1: { programId: "prog1", mode: "PER_BOOKING", pay: { kind: "none" }, ...base, deposit: { amountCents, pay } },
});

const home = () => render(ClinicHomePage({ params: { slug: SLUG } }));
const pagos = () => render(PaymentsPage({ params: { slug: SLUG }, searchParams: {} }));

beforeEach(() => {
  h.shell = shell();
  h.page = page();
  h.extras = { plan: null, dueCents: 0, feeDueCents: 0, depositDueCents: 0 };
  h.started = [];
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("[CF6-PSM-U-PORT1] Inicio: la seña del plan en una fila aparte (C-PSM13)", () => {
  it("el copy es el literal de C-PSM13", () => {
    expect(PLAN_DEPOSIT_COPY.homePending(2_000_000)).toBe(`Tenés que pagar la seña de tu plan: ${formatARS(2_000_000)}.`);
  });

  it("con seña pendiente: la fila con el monto y link a Pagos; no se suma a «Te falta pagar» ni al cargo", async () => {
    h.extras = { plan: null, dueCents: 600_000, feeDueCents: 200_000, depositDueCents: 2_000_000 };
    const html = await home();
    expect(html).toContain('data-home-deposit=""');
    expect(html).toContain(esc(PLAN_DEPOSIT_COPY.homePending(2_000_000)));
    const row = html.match(/<a [^>]*data-home-deposit=""[^>]*>/)?.[0] ?? "";
    expect(row).toContain(`href="${clinicPayments(SLUG)}"`);
    // Cada fila con SU número: ninguna suma con la seña.
    expect(html).toContain('data-home-due=""');
    expect(html).toContain('data-home-fee=""');
    expect(html).toContain(formatARS(600_000));
    for (const sum of [2_600_000, 2_200_000, 2_800_000, 800_000]) expect(html).not.toContain(formatARS(sum));
    // Sin título del plan ni profesional en la fila.
    const deposit = html.slice(html.indexOf('data-home-deposit=""'));
    expect(deposit.slice(0, deposit.indexOf("</a>"))).not.toContain(PLAN_TITLE);
  });

  it("solo la seña: la home no dice «Te falta pagar» por ella", async () => {
    h.extras = { plan: null, dueCents: 0, feeDueCents: 0, depositDueCents: 1_500_000 };
    const html = await home();
    expect(html).toContain('data-home-deposit=""');
    expect(html).not.toContain('data-home-due=""');
    expect(html).not.toContain(PAYMENTS_COPY.due);
  });

  it("sin seña (0, negativa, no entera o ausente en un DTO viejo): nada", async () => {
    for (const v of [0, -100, Number.NaN, 12.5, undefined]) {
      h.extras = { plan: null, dueCents: 0, feeDueCents: 0, depositDueCents: v };
      const html = await home();
      expect(html, String(v)).not.toContain('data-home-deposit=""');
      expect(html).not.toContain("NaN");
    }
  });
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("[CF6-PSM-U-PORT2] Pagos: «Seña del plan» con «Pagar la seña» o «Se paga en el consultorio» (C-PSM13 / C-PSM5)", () => {
  it("online: la fila con el monto y la hoja POST con `sena:prog1` y ningún monto en el form", async () => {
    h.page = page({ plans: [plan({ depositDueCents: 2_000_000 })], offers: withDeposit("online") });
    const html = await pagos();
    expect(html).toContain('data-plan-deposit="online"');
    expect(html).toMatch(/data-p3="deposit"><span>Seña del plan<\/span><b[^>]*>\$\s*20\.000<\/b>/);
    expect(html).toContain('data-pay-sheet="sena-prog1"');
    expect(html).toContain(PLAN_DEPOSIT_COPY.pay);
    expect(html).toContain(`action="/portal/c/${SLUG}/pagos/pagar"`);
    expect(html).toContain('name="choice" value="sena:prog1"');
    expect(html).not.toMatch(/name="(amount|amountCents|monto)"/);
    expect(html).not.toContain(PLAN_DEPOSIT_COPY.payAtClinic);
    // La seña no se suma a «Falta pagar» del plan ni a «Te falta pagar».
    expect(html).toMatch(/data-p3="due"><span>Falta pagar<\/span><b[^>]*>\$\s*110\.000<\/b>/);
    expect(html).not.toContain(formatARS(13_000_000));
    expect(html).not.toContain(PAYMENTS_COPY.due);
  });

  it("clinic: la fila con «Se paga en el consultorio» y sin hoja", async () => {
    h.page = page({ plans: [plan({ depositDueCents: 2_000_000 })], offers: withDeposit("clinic") });
    const html = await pagos();
    expect(html).toContain('data-plan-deposit="clinic"');
    expect(html).toMatch(/data-p3="deposit"><span>Seña del plan<\/span><b[^>]*>\$\s*20\.000<\/b>/);
    expect(html).toContain(PLAN_DEPOSIT_COPY.payAtClinic);
    expect(html).not.toContain('data-pay-sheet="sena-prog1"');
    expect(html).not.toContain("sena:prog1");
  });

  it("[CF6-PSM-ZF2-7] ZB-14: con un pago del plan en proceso, la seña dice que ese pago la cubre (no «Se paga en el consultorio»)", async () => {
    h.page = page({ plans: [plan({ depositDueCents: 2_000_000 })], offers: withDeposit("in-flight") });
    const html = await pagos();
    expect(html).toContain('data-plan-deposit="in-flight"');
    expect(html).toContain("data-plan-deposit-flight");
    expect(html).toContain(PLAN_DEPOSIT_FLIGHT);
    expect(PLAN_DEPOSIT_FLIGHT).toBe("Tenés un pago del plan en proceso en Mercado Pago: cuando se acredite, cubre la seña.");
    expect(html).not.toContain(PLAN_DEPOSIT_COPY.payAtClinic);
    expect(html).not.toContain('data-pay-sheet="sena-prog1"');
  });

  it("«online» del server pero el portal sin cobro online (política OFF): se paga en el consultorio, con el contacto", async () => {
    h.shell = shell({ policyMode: "OFF" });
    h.page = page({ plans: [plan({ status: "PAUSED", depositDueCents: 2_000_000 })], offers: withDeposit("online") });
    const html = await pagos();
    expect(html).toContain('data-plan-deposit="clinic"');
    expect(html).not.toContain("sena:prog1");
    expect(html).toContain('data-pay-contact=""');
  });

  it("sin `deposit` en la oferta (o monto inválido): ninguna fila de la seña", async () => {
    h.page = page({ plans: [plan()], offers: { prog1: { programId: "prog1", mode: "PER_BOOKING", pay: { kind: "none" } } } });
    let html = await pagos();
    expect(html).not.toContain("data-plan-deposit");
    expect(html).not.toContain(PLAN_DEPOSIT_COPY.row);
    for (const bad of [0, -1, Number.NaN]) {
      h.page = page({ plans: [plan()], offers: withDeposit("online", bad) });
      html = await pagos();
      expect(html, String(bad)).not.toContain("data-plan-deposit");
    }
  });

  it("con «Pagar el plan» también ofrecido: dos hojas distintas, cada una con su elección", async () => {
    h.page = page({
      plans: [plan({ depositDueCents: 2_000_000 })],
      offers: withDeposit("online", 2_000_000, { mode: "TOTAL", pay: { kind: "payable", amountCents: 11_000_000, capped: false } }),
    });
    const html = await pagos();
    expect(html).toContain('name="choice" value="plan:prog1"');
    expect(html).toContain('name="choice" value="sena:prog1"');
  });
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("[CF6-PSM-U-PORT3] la elección `sena:` de la hoja llega al POST (PSM-PORT-H2)", () => {
  it("ida y vuelta estricta; cualquier otra forma → null; encode rechaza un id inválido", () => {
    const d = { kind: "deposit", programId: "prog_9-x" } as const;
    expect(encodePayChoice(d)).toBe("sena:prog_9-x");
    expect(parsePayChoice(encodePayChoice(d))).toEqual(d);
    for (const bad of ["sena:", "sena:a:b", "sena:a/b", `sena:${"x".repeat(41)}`, "seña:prog1", "SENA:prog1"]) {
      expect(parsePayChoice(bad), bad).toBeNull();
    }
    expect(() => encodePayChoice({ kind: "deposit", programId: "a:b" })).toThrow(RangeError);
  });

  it("el route handler real parsea `sena:<id>` y despacha `{ kind: \"deposit\", programId }` (303 a Mercado Pago)", async () => {
    const form = new FormData();
    form.set("choice", "sena:prog1");
    form.set("sheetUuid", "3f2504e0-4f89-41d3-9a0c-0305e82c3301");
    const req = new Request(`https://app.example/portal/c/${SLUG}/pagos/pagar`, {
      method: "POST",
      body: form,
      headers: { origin: "https://app.example" },
    });
    const res = await payPOST(req, { params: { slug: SLUG } });
    expect(h.started).toEqual([{ kind: "deposit", programId: "prog1" }]);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://mp.example/checkout/1");
  });
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("[CF6-PSM-U-PORT4] cargos de plan una vez, sin PHI, y sin JS nuevo (C-PSM13, B.0.5)", () => {
  it("el cargo de un turno de plan sale una sola vez, en «Cargos», no en la tarjeta del plan", async () => {
    h.page = page({ plans: [plan({ depositDueCents: 2_000_000 })], offers: withDeposit("online"), fees: [fee()] });
    const html = await pagos();
    expect(count(html, 'data-fee="fee1"')).toBe(1);
    expect(count(html, 'name="choice" value="cargo:fee1"')).toBe(1);
    const card = html.slice(html.indexOf('data-plan-card="prog1"'));
    expect(card.slice(0, card.indexOf("</section>"))).not.toContain("fee1");
    expect(html).toContain('data-fees=""');
  });

  it("la hoja de la seña y la fila de «Cargos» no llevan título del plan, servicio ni profesional", async () => {
    h.page = page({ plans: [plan({ depositDueCents: 2_000_000 })], offers: withDeposit("online"), fees: [fee()] });
    const html = await pagos();
    // La hoja de la seña: del disparador hasta el cierre de su <dialog>.
    const start = html.indexOf('data-pay-sheet="sena-prog1"');
    expect(start).toBeGreaterThan(-1);
    const sheet = html.slice(start, html.indexOf("</dialog>", start));
    expect(sheet).toContain(PLAN_DEPOSIT_COPY.row);
    for (const phi of [PLAN_TITLE, PRO, SERVICE]) expect(sheet).not.toContain(phi);
    const fees = html.slice(html.indexOf('data-fees=""'));
    for (const phi of [PLAN_TITLE, PRO, SERVICE]) expect(fees.slice(0, fees.indexOf("</section>"))).not.toContain(phi);
  });

  it("bytes: las superficies siguen siendo server components y la isla de la hoja no importa nada nuevo", () => {
    const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
    for (const p of [
      "components/portal/payments/payments-view.tsx",
      "components/portal/clinic/home-cards.tsx",
      "components/portal/payments/payments-logic.ts",
      "app/(portal)/portal/c/[slug]/page.tsx",
    ]) {
      expect(read(p), p).not.toMatch(/^\s*["']use client["']/m);
    }
    const islandImports = read("components/portal/payments/pay-sheet.tsx")
      .split("\n")
      .filter((l) => /^import\b/.test(l))
      .map((l) => l.replace(/\s+/g, " ").trim());
    expect(islandImports).toEqual([
      'import { useEffect, useState, type ReactNode } from "react";',
      'import { PortalSheet } from "@/components/portal/ui/sheet";',
      'import { sheetUuid } from "@/components/portal/clinic/clinic-format";',
      'import { IconExternal } from "@/components/portal/clinic/icons";',
      'import c from "@/components/portal/clinic/clinic.module.css";',
      'import { PAY_SHEET_TEXT as T } from "./pay-sheet-copy";',
      'import s from "./payments.module.css";',
    ]);
    // `plan-deposit-types` solo desde server components (no viaja al cliente por la isla).
    expect(read("components/portal/payments/pay-sheet-copy.ts")).not.toMatch(/^import\b/m);
  });
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("[CF6-PSM-U-PORT5] estado de cuenta con SOLO la seña pendiente: no dice «Estás al día» (W3-REV-5, INT-W3)", () => {
  const summary = (html: string) => {
    const i = html.indexOf("data-payments-summary=");
    expect(i).toBeGreaterThan(-1);
    return html.slice(i, html.indexOf("</section>", i));
  };

  it("solo la seña: «Seña pendiente» y el literal de Inicio, sin «Estás al día» ni «Te falta pagar»", async () => {
    h.page = page({ plans: [plan({ depositDueCents: 2_000_000 })], offers: withDeposit("online") });
    const sum = summary(await pagos());
    expect(sum).toContain('data-payments-summary="deposit"');
    expect(sum).not.toContain(esc(PAYMENTS_COPY.upToDate));
    expect(sum).not.toContain(PAYMENTS_COPY.due);
    expect(sum).toContain(PLAN_DEPOSIT_COPY.pendingChip);
    expect(sum).toContain(esc(PLAN_DEPOSIT_COPY.homePending(2_000_000)));
  });

  it("dos planes con seña: el subtítulo nombra la suma de lo que se pide (cada fila sigue en su tarjeta)", async () => {
    h.page = page({
      plans: [plan({ depositDueCents: 2_000_000 }), plan({ programId: "prog2", depositDueCents: 500_000 })],
      offers: withDeposit("online"),
    });
    expect(summary(await pagos())).toContain(esc(PLAN_DEPOSIT_COPY.homePending(2_500_000)));
  });

  it("con deuda de turnos además de la seña: «Te falta pagar» con SU número, sin sumar la seña (C-PSM13)", async () => {
    h.page = page({ plans: [plan({ depositDueCents: 2_000_000 })], offers: withDeposit("online"), pendingCents: 600_000 });
    const sum = summary(await pagos());
    expect(sum).toContain('data-payments-summary="due"');
    expect(sum).toContain(formatARS(600_000));
    expect(sum).not.toContain(formatARS(2_600_000));
    expect(sum).not.toContain(PLAN_DEPOSIT_COPY.pendingChip);
  });

  it("sin seña (0, ausente o no entera): igual que antes, «Estás al día»", async () => {
    for (const v of [0, undefined, 12.5]) {
      h.page = page({ plans: [plan({ depositDueCents: v })], offers: {} });
      const sum = summary(await pagos());
      expect(sum, String(v)).toContain('data-payments-summary="ok"');
      expect(sum).toContain(esc(PAYMENTS_COPY.upToDate));
    }
  });
});
