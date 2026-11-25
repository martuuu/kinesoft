/**
 * [GA-LEGC-1..9] GA WA2 LEGC-K (decisión 7 de Martin, 24-nov; `wip-20/ga-wa2-design.md` §E): `/condiciones`, los
 * botones «Botón de arrepentimiento» y «Darme de baja» del pie, y el pedido que abren en `/contacto`.
 *
 * Render real (server components llamados como función, sin jsdom). Se mockea solo lo de afuera: la base (filas de
 * `SaasPlanConfig` y de `SaasOfferConfig`, como `ga-ofe-web`), `next/cache`, la sesión (para afirmar que los pedidos
 * legales NO la leen), `useFormState`/`useFormStatus` (el react-dom 18 de node no los trae) y la server action del lead.
 * `buildConditions`, `getPublicPlanCatalog`, `getPublicOffer`, `ContactForm`, el pie y el registro son los reales.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T,>(fn: T) => fn };
});

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({ plans: [] as Row[], offer: null as Row | null, formState: null as unknown, snapshotCalls: 0 }));

vi.mock("@/lib/db", () => ({
  prismaService: {
    saasPlanConfig: { findMany: async () => h.plans },
    saasOfferConfig: { findUnique: async () => h.offer },
  },
}));
vi.mock("next/cache", () => ({ unstable_cache: (fn: unknown) => fn }));
vi.mock("next/navigation", async (orig) => ({
  ...(await orig<typeof import("next/navigation")>()),
  usePathname: () => "/condiciones",
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));
vi.mock("react-dom", async (orig) => ({
  ...(await orig<typeof import("react-dom")>()),
  useFormState: () => [h.formState, "/contacto"],
  useFormStatus: () => ({ pending: false, data: null, method: null, action: null }),
}));
vi.mock("@/lib/leads", () => ({ submitLeadForm: vi.fn() }));
vi.mock("@/lib/tickets", () => ({ submitSessionTicket: vi.fn() }));
vi.mock("@/lib/error-report", () => ({ reportError: () => undefined }));
vi.mock("@/lib/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/session")>();
  return {
    ...actual,
    getAccessSnapshot: vi.fn(async () => {
      h.snapshotCalls += 1;
      // Un Titular con su consultorio andando: sin la regla de LEGC, `/contacto` lo mandaría a Configuración.
      return { state: { kind: "ok" }, tenantBlocks: [], profile: null };
    }),
  };
});

import CondicionesPage, { dynamic, metadata, revalidate } from "@/app/(marketing)/condiciones/page";
import MarketingLayout from "@/app/(marketing)/layout";
import ContactoPage, { generateMetadata as contactoMetadata } from "@/app/contacto/page";
import { requestRefText } from "@/components/landing/contact-form";
import { buildConditions, longDateOfKey, type ConditionsInput } from "@/components/marketing/conditions/content";
import { footerColumns } from "@/components/marketing/site-footer";
import { formatARS } from "@/lib/format";
import { annualMonthlyEquivalentCents, annualTotalCents, OFFER_DEFAULTS } from "@/lib/marketing/offer";
import { CONDICIONES_PATH, findMarketingRoute, ga4Routes, sitemapEntries } from "@/lib/marketing/routes";
import { defaultPublicPlans } from "@/lib/saas-plans-public";
import { PLAN_DEFAULTS, SAAS_PLANS } from "@/lib/saas-plans-logic";
import { searchIntentFor } from "@/lib/seo/keywords";
import {
  LEGAL_REQUEST_HREF,
  TICKET_MOTIVO,
  isTicketTopicAllowed,
  ticketRef,
  ticketSourceFromMotivo,
  ticketTopicFromMotivo,
} from "@/lib/support-ticket-sources";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const text = (s: string) =>
  s
    .replace(/<script[\s\S]*?<\/script>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;| /g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

// Precios que NO son los de M42d a propósito: si la página tuviera un número escrito, no coincidiría con estos.
const PRICES: Record<string, number | null> = { INDIVIDUAL: 3_100_000, CONSULTORIO: 8_200_000, CLINICA: 14_300_000, LIBRE: null };
const planRows = (trial = 21): Row[] =>
  SAAS_PLANS.map((plan) => {
    const d = PLAN_DEFAULTS[plan];
    return {
      plan,
      label: d.label,
      priceCents: PRICES[plan],
      maxUsers: d.limits.maxUsers,
      maxProfessionals: d.limits.maxProfessionals,
      maxStaff: d.limits.maxStaff,
      trialDays: plan === "LIBRE" ? 0 : trial,
      isPublic: d.isPublic,
      sortOrder: d.sortOrder,
    };
  });
const utcDay = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));
const offerRow = (patch: Row = {}): Row => ({
  annualDiscountPct: 15,
  sitePriceCents: 14_900_000,
  annualPublic: true,
  launchEnabled: true,
  launchStartsOn: null,
  launchEndsOn: utcDay(2027, 3, 31),
  launchPlans: ["CONSULTORIO", "CLINICA"],
  ...patch,
});

const condiciones = async () => renderToStaticMarkup(<MarketingLayout>{await CondicionesPage()}</MarketingLayout>);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // 25-nov-2026 12:00 en Argentina.
  vi.setSystemTime(new Date("2026-11-25T15:00:00.000Z"));
  h.plans = planRows();
  h.offer = offerRow();
  h.formState = null;
  h.snapshotCalls = 0;
});
afterEach(() => vi.useRealTimers());

describe("[GA-LEGC-1] /condiciones en el registro, el sitemap y el árbol", () => {
  it("indexable, en el sitemap, legal, fuera de GA4, con intención de búsqueda y su page.tsx estática con ISR", () => {
    const r = findMarketingRoute(CONDICIONES_PATH);
    expect(r).toMatchObject({ kind: "legal", indexable: true, parent: "/", ga4: false });
    expect(r!.title.length).toBeLessThanOrEqual(44);
    expect(r!.description.length).toBeGreaterThanOrEqual(50);
    expect(r!.description.length).toBeLessThanOrEqual(160);
    expect(sitemapEntries().map((e) => e.path)).toContain(CONDICIONES_PATH);
    expect(ga4Routes().map((g) => g.path)).not.toContain(CONDICIONES_PATH);
    expect(searchIntentFor(CONDICIONES_PATH).primary).toMatch(/condiciones/);
    expect(existsSync(join(ROOT, "app/(marketing)/condiciones/page.tsx"))).toBe(true);
    expect(dynamic).toBe("force-static");
    expect(revalidate).toBe(3600);
    expect(metadata.robots).toBeUndefined();
    expect(JSON.stringify(metadata.title)).toContain("Condiciones de contratación");
  });
});

describe("[GA-LEGC-2] motivos arrepentimiento y baja → tema del ticket", () => {
  it("abren WITHDRAWAL / CANCELLATION con origen LANDING (su regla), sin tocar la biyección de slugs", () => {
    for (const [motivo, topic] of [
      ["arrepentimiento", "WITHDRAWAL"],
      [" Baja ", "CANCELLATION"],
    ] as const) {
      expect(ticketTopicFromMotivo(motivo)).toBe(topic);
      const source = ticketSourceFromMotivo(motivo);
      expect(source).toBe("LANDING");
      expect(isTicketTopicAllowed("LEAD", source, topic)).toBe(true);
      expect(isTicketTopicAllowed("TENANT", "PLAN_CHANGE", topic)).toBe(false);
    }
    expect(Object.keys(TICKET_MOTIVO)).not.toContain("arrepentimiento");
    expect(Object.keys(TICKET_MOTIVO)).not.toContain("baja");
    expect(LEGAL_REQUEST_HREF).toEqual({ WITHDRAWAL: "/contacto?motivo=arrepentimiento", CANCELLATION: "/contacto?motivo=baja" });
  });

  it("número de pedido: los últimos 8 del id en mayúsculas; el acuse lo muestra solo si la action lo trae", () => {
    expect(ticketRef("cmabc123def456ghi789jkl0")).toBe("I789JKL0");
    expect(ticketRef("t-1")).toBe("T1");
    expect(requestRefText({ ok: true, data: { received: true, ticketRef: "I789JKL0" } })).toBe("Tu número de pedido es I789JKL0.");
    expect(requestRefText({ ok: true, data: { received: true } })).toBeNull();
    expect(requestRefText({ ok: false, error: "x" })).toBeNull();
    expect(requestRefText(null)).toBeNull();
  });
});

describe("[GA-LEGC-3] el pie: los dos botones a la vista y /condiciones en Legales", () => {
  it("en toda página del sitio, con su rótulo literal y su destino", async () => {
    expect(footerColumns()[3].items.map((i) => i.href)).toContain(CONDICIONES_PATH);
    const html = await condiciones();
    const foot = html.match(/<footer[\s\S]*<\/footer>/)?.[0] ?? "";
    expect(foot).toMatch(/<a[^>]*href="\/contacto\?motivo=arrepentimiento"[^>]*>Botón de arrepentimiento<\/a>/);
    expect(foot).toMatch(/<a[^>]*href="\/contacto\?motivo=baja"[^>]*>Darme de baja<\/a>/);
    expect(foot).toMatch(/href="\/condiciones"[^>]*>Condiciones de contratación</);
  });
});

const baseInput = (patch: Partial<ConditionsInput> = {}): ConditionsInput => ({
  plans: defaultPublicPlans().map((p) => ({ ...p, priceCents: PRICES[p.plan], trialDays: p.plan === "LIBRE" ? 0 : 21 })),
  offer: { ...OFFER_DEFAULTS, launch: { ...OFFER_DEFAULTS.launch, endsOn: "2027-03-31" } },
  stage: "anual",
  today: "2026-11-25",
  billingMode: "off",
  entity: { name: null, cuit: null, address: null },
  ...patch,
});
const ids = (m: ReturnType<typeof buildConditions>) => m.sections.map((s) => s.id);
const all = (m: ReturnType<typeof buildConditions>) => m.sections.flatMap((s) => s.paragraphs).join(" ");

describe("[GA-LEGC-4] contenido: todo sale del catálogo y de la oferta pública", () => {
  it("etapa anual: precio mensual, total del año y equivalente, prueba, oferta con su vigencia, baja y arrepentimiento", () => {
    const m = buildConditions(baseInput());
    expect(ids(m)).toEqual(["precios", "pago-anual", "prueba", "oferta", "baja", "arrepentimiento", "proveedor"]);
    const prices = m.sections[0].prices!;
    expect(prices.map((r) => r.plan)).toEqual(["Individual", "Consultorio", "Clínica"]);
    expect(prices[1].monthly).toBe(formatARS(8_200_000));
    expect(prices[1].annual).toEqual({
      total: formatARS(annualTotalCents(8_200_000, 15)),
      equivalent: formatARS(annualMonthlyEquivalentCents(8_200_000, 15)),
    });
    const t = all(m);
    expect(t).toContain("No discriminamos el IVA");
    expect(t).toContain("21 días de prueba gratis");
    expect(t).toContain("hasta el 31 de marzo de 2027 inclusive");
    expect(t).toContain("Consultorio y Clínica");
    expect(t).toContain(formatARS(14_900_000));
    expect(t).toContain("10 días corridos");
    expect(t).toContain("Ley 24.240");
    expect(t).toContain("Resolución 424/2020");
    expect(t).toContain("reintegro");
    expect(t).not.toMatch(/reembols/i);
    expect(m.sections.find((s) => s.id === "baja")!.actions).toEqual([{ href: "/contacto?motivo=baja", label: "Darme de baja" }]);
    expect(m.sections.find((s) => s.id === "arrepentimiento")!.actions).toEqual([
      { href: "/contacto?motivo=arrepentimiento", label: "Botón de arrepentimiento" },
    ]);
  });

  it("etapa lista: sin pago anual ni oferta (no se ofrecen); oferta vencida o apagada: sin oferta", () => {
    const lista = buildConditions(baseInput({ stage: "lista" }));
    expect(ids(lista)).not.toContain("pago-anual");
    expect(ids(lista)).not.toContain("oferta");
    expect(lista.sections[0].prices!.every((r) => r.annual === null)).toBe(true);
    expect(ids(buildConditions(baseInput({ today: "2027-04-01" })))).not.toContain("oferta");
    const off = baseInput();
    expect(ids(buildConditions({ ...off, offer: { ...off.offer, launch: { ...off.offer.launch, enabled: false } } }))).not.toContain("oferta");
  });

  it("prueba distinta por plan: la lista por plan; sin prueba: sin sección", () => {
    const plans = baseInput().plans.map((p) => ({ ...p, trialDays: p.plan === "INDIVIDUAL" ? 14 : p.plan === "LIBRE" ? 0 : 30 }));
    expect(all(buildConditions(baseInput({ plans })))).toContain("Individual, 14; Consultorio, 30; Clínica, 30");
    expect(ids(buildConditions(baseInput({ plans: plans.map((p) => ({ ...p, trialDays: 0 })) })))).not.toContain("prueba");
  });

  it("Configuración › Facturación solo con el cobro por Mercado Pago; proveedor solo con LEGAL_ENTITY cargado", () => {
    expect(all(buildConditions(baseInput()))).not.toContain("Facturación, en Configuración");
    expect(all(buildConditions(baseInput({ billingMode: "mp" })))).toContain("Facturación, en Configuración");
    const sin = buildConditions(baseInput());
    expect(sin.entityLine).toBeNull();
    expect(all(sin)).not.toMatch(/CUIT|null|undefined/);
    const con = buildConditions(baseInput({ entity: { name: "Ejemplo SRL", cuit: "30-00000000-0", address: null } }));
    expect(con.entityLine).toBe("Ejemplo SRL · CUIT 30-00000000-0");
  });

  it("sin precios (base caída): lo dice, sin tabla vacía con números inventados", () => {
    const m = buildConditions(baseInput({ plans: defaultPublicPlans().map((p) => ({ ...p, priceCents: null })) }));
    expect(m.sections[0].prices).toEqual([]);
    expect(all(m)).toContain("no pudimos cargar los precios");
    expect(ids(m)).not.toContain("pago-anual");
  });

  it("fecha larga desde la clave, sin Date", () => {
    expect(longDateOfKey("2027-03-31")).toBe("31 de marzo de 2027");
    expect(() => longDateOfKey("2027-13-01")).toThrow();
  });
});

describe("[GA-LEGC-5] la página real lee el catálogo y la oferta de la base", () => {
  it("muestra los precios de la fila, la oferta con su fecha, los dos botones y un solo h1", async () => {
    const html = await condiciones();
    const t = text(html);
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
    const ars = (c: number) => formatARS(c).replace(/\s/g, " ");
    expect(t).toContain(ars(3_100_000));
    expect(t).toContain(ars(14_300_000));
    expect(t).toContain("31 de marzo de 2027");
    expect(t).toContain("21 días de prueba gratis");
    const main = html.replace(/<footer[\s\S]*<\/footer>/, "");
    expect(main).toMatch(/href="\/contacto\?motivo=arrepentimiento"[^>]*>Botón de arrepentimiento</);
    expect(main).toMatch(/href="\/contacto\?motivo=baja"[^>]*>Darme de baja</);
  });

  it("etapa lista en la base (anual apagado): sin pago anual ni oferta", async () => {
    h.offer = offerRow({ annualPublic: false });
    const t = text(await condiciones());
    expect(t).not.toContain("Pago anual");
    expect(t).not.toContain("Oferta lanzamiento");
  });
});

describe("[GA-LEGC-6] el código no trae precios ni fechas escritos, y marca lo que revisa el abogado", () => {
  it("content.ts y la página sin montos ni días literales; con `// LEG-ABOGADO:`", () => {
    const src = read("components/marketing/conditions/content.ts") + read("components/marketing/conditions/conditions-page.tsx") + read("app/(marketing)/condiciones/page.tsx");
    // La Ley 24.240 es el único número con punto de miles que puede estar escrito.
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1").replace(/Ley 24\.240/g, "Ley");
    expect(code).not.toMatch(/\$\s?\d/);
    expect(code).not.toMatch(/\b\d{1,3}\.\d{3}\b/);
    expect(code).not.toMatch(/\b(14|15|30)\s+días\b/);
    expect(code).not.toMatch(/202[6-9]-\d{2}-\d{2}/);
    expect(src.match(/\/\/ LEG-ABOGADO:/g)!.length).toBeGreaterThanOrEqual(4);
    expect(read(".docs/LEGALES-ABOGADO.md")).toContain("/condiciones y botones de arrepentimiento y baja");
  });
});

async function contacto(sp: Record<string, string>): Promise<string> {
  const el = (await ContactoPage({ searchParams: sp })) as ReactElement;
  return renderToStaticMarkup(el);
}

describe("[GA-LEGC-7] /contacto?motivo=arrepentimiento|baja: form público con el tema, aunque haya sesión", () => {
  it("no lee la sesión ni redirige a Configuración; el form lleva el tema, el mensaje escrito y no pregunta el plan", async () => {
    for (const [motivo, topic, title] of [
      ["arrepentimiento", "WITHDRAWAL", "Botón de arrepentimiento"],
      ["baja", "CANCELLATION", "Darme de baja"],
    ] as const) {
      const html = await contacto({ motivo });
      expect(h.snapshotCalls).toBe(0);
      expect(html).toContain(`name="topic" value="${topic}"`);
      expect(html).toContain('name="source" value="LANDING"'); // la regla de los dos temas (LEAD + LANDING).
      expect(html).not.toContain('name="planInterest"');
      expect(text(html)).toContain(title);
      expect(text(html)).toContain("Enviar pedido");
      expect(text(contactoMetadata({ searchParams: { motivo } }).title as string)).toBe(title);
    }
    // Control: un motivo común con la misma sesión sí redirige (la regla de LEGC no se filtró a los demás).
    await expect(contacto({ motivo: "contacto" })).rejects.toThrow(/REDIRECT:\/configuracion/);
    expect(h.snapshotCalls).toBe(1);
  });

  it("el acuse del pedido muestra el número que devuelve la action", async () => {
    h.formState = { ok: true, data: { received: true, ticketRef: "AB12CD34" } };
    const t = text(await contacto({ motivo: "baja" }));
    expect(t).toContain("Recibimos tu pedido de baja.");
    expect(t).toContain("Tu número de pedido es AB12CD34.");
  });
});
