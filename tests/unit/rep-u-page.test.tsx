import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cloneElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SUPPORT_CAPS, capabilitiesFor } from "@/lib/capabilities";

/**
 * BC1 · REP-U · la página `/reportes` (`app/(app)/reportes/page.tsx`) con la sesión, el muro y los LOADERS mockeados (la
 * DB es la red: los loaders reales los cubren `tests/integration/rep-*.test.ts`). Se usan `parseReportSearchParams`,
 * `reportPeriodFor` y `reportScopeFor` reales: lo que se afirma es el alcance que le llega a cada loader y lo que ve cada rol.
 *
 *   [REP-U7] Titular: los 4 bloques en orden (a)(b)(c)(d), loaders con el alcance de equipo, `roster` y el `?pro` validado;
 *            Excel con los mismos parámetros; selector de profesional.
 *   [REP-U8] Secretaria: sin bloque (a) (ni esqueleto), por cobrar en conteos, Excel sí (D-REP-K3).
 *   [REP-U9] Profesional: «Tus números» ((a), (d)) y «Consultorio» ((b), (c)); sin selector de profesional.
 *   [REP-U10] Soporte: sin Excel. Sin alcance → /dashboard. Muro de módulo → null antes de leer la sesión.
 */
const h = vi.hoisted(() => ({
  wall: "ok" as unknown,
  actor: {
    tenantId: "t1",
    tenantName: "Consultorio Uno",
    userId: "u1",
    practitionerId: "p1" as string | null,
    practitionerName: "Ana Pérez",
    support: null as null | { sessionId: string; superadminEmail: string },
  },
  caps: new Set<string>() as ReadonlySet<string>,
  calls: {} as Record<string, unknown[]>,
  redirected: null as string | null,
  actorCalls: 0,
}));

vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    h.redirected = to;
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
  useRouter: () => ({ push: () => {} }),
}));
vi.mock("@/lib/module-wall", () => ({ moduleWall: async () => h.wall }));
vi.mock("@/lib/session", () => ({
  getActor: async () => {
    h.actorCalls++;
    return h.actor;
  },
}));
vi.mock("@/lib/authz", () => ({ memberCapabilitiesForActor: async () => h.caps }));
vi.mock("@/lib/bookings", () => ({
  listPractitioners: async () => [
    { id: "p1", tenantId: "t1", user: { fullName: "Ana Pérez" } },
    { id: "p2", tenantId: "t1", user: { fullName: "Bruno Gómez" } },
    { id: "px", tenantId: "otro", user: { fullName: "De otro consultorio" } },
  ],
}));

const record = (name: string, value: unknown) => (req: unknown) => {
  h.calls[name] = [...(h.calls[name] ?? []), req];
  return Promise.resolve(value);
};
const OUT = (n: number) => ({ done: n, missed: 0, upcoming: 0, cancelled: 0 });
vi.mock("@/lib/reports/money-internal", () => ({
  loadReportMoneyBlock: (req: { scope: { money: { kind: string } } }) =>
    record("money", req.scope.money.kind === "none" ? null : {
      ok: true,
      data: {
        scope: req.scope.money.kind,
        lines: { onlineDeposits: 0, onlinePayments: 0, inClinic: 100_00, insurer: 0 },
        total: { current: 100_00, previous: 0, delta: 100_00, deltaPct: null },
        methods: [],
        byPractitioner: [],
        series: [{ key: "2026-11-01", value: 100_00 }],
        granularity: "day",
      },
    })(req),
}));
vi.mock("@/lib/reports/bookings-internal", () => ({
  loadReportBookingsBlock: (req: unknown) =>
    record("bookings", {
      ok: true,
      data: {
        totals: OUT(4),
        previousTotals: OUT(2),
        absencePct: 0,
        previousAbsencePct: 0,
        occupancyPct: 50,
        byWeekday: [],
        byPractitioner: [],
        mine: null,
        absenceRanking: [],
        series: [{ key: "2026-11-01", value: 4 }],
        granularity: "day",
      },
    })(req),
}));
vi.mock("@/lib/reports/patients-internal", () => ({
  loadReportPatientsBlock: (req: unknown) =>
    record("patients", {
      ok: true,
      data: {
        newByMonth: [{ key: "2026-11", value: 1 }],
        newTotal: { current: 1, previous: 1, delta: 0, deltaPct: 0 },
        active: 3,
        reactivateCount: 0,
        reactivate: [],
        byCoverage: [],
      },
    })(req),
}));
vi.mock("@/lib/reports/receivables-internal", () => ({
  loadReportReceivablesBlock: (req: { scope: { receivables: { kind: string; amounts?: boolean } } }) =>
    record("receivables", {
      ok: false,
      reason: "timeout",
    })(req),
}));

import ReportesPage from "@/app/(app)/reportes/page";
import { BookingsSlot, MoneySlot, PatientsSlot, ReceivablesSlot } from "@/components/reportes/report-slots";
import { DownloadButton } from "@/components/ui/download-button";

const SLOTS = new Set<unknown>([MoneySlot, BookingsSlot, PatientsSlot, ReceivablesSlot]);

/** Resuelve los slots async (lo que haría el RSC) y deja el resto para `renderToStaticMarkup`. */
async function resolve(node: ReactNode): Promise<ReactNode> {
  if (Array.isArray(node)) return Promise.all(node.map(resolve));
  if (!isValidElement(node)) return node;
  const el = node as ReactElement<{ children?: ReactNode }>;
  if (SLOTS.has(el.type)) return resolve(await (el.type as (p: unknown) => Promise<ReactNode>)(el.props));
  if (el.props?.children === undefined) return el;
  const kids = await resolve(el.props.children);
  return cloneElement(el, undefined, ...(Array.isArray(kids) ? kids : [kids]));
}

/**
 * GA · LOAD-MISC: el Excel baja con `DownloadButton` (fetch + blob), que pinta un `<button>` sin `href`. La ruta se lee
 * del árbol (props del botón, también adentro de `actions` del `PageHeader`) antes de renderizar.
 */
let exportHref: string | null = null;
function findDownloadHref(node: unknown, depth = 0): string | null {
  if (depth > 40 || node == null) return null;
  if (Array.isArray(node)) {
    for (const n of node) {
      const r = findDownloadHref(n, depth + 1);
      if (r) return r;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  const props = (node as ReactElement<Record<string, unknown>>).props;
  if (node.type === DownloadButton) return String(props.href);
  for (const v of Object.values(props ?? {})) {
    const r = findDownloadHref(v, depth + 1);
    if (r) return r;
  }
  return null;
}

async function render(sp: Record<string, string> = {}) {
  exportHref = null;
  const el = await ReportesPage({ searchParams: sp });
  if (el == null) return "";
  const tree = await resolve(el);
  exportHref = findDownloadHref(tree);
  return renderToStaticMarkup(tree as ReactElement);
}
const text = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const scopeOf = (name: string) => (h.calls[name]?.[0] as { scope: Record<string, unknown> }).scope;

beforeEach(() => {
  // Reloj fijo (solo `Date`): «hoy» = 13-nov-2026 AR, así «mes en curso» y `navNext` no dependen del día en que corre.
  vi.useFakeTimers({ now: new Date("2026-11-13T15:00:00Z"), toFake: ["Date"] });
  h.wall = "ok";
  h.actor.practitionerId = "p1";
  h.actor.support = null;
  h.calls = {};
  h.redirected = null;
  h.actorCalls = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("[REP-U7] Titular", () => {
  it("[REP-U7a] los 4 bloques en orden, alcance de equipo con roster del consultorio, Excel y selector", async () => {
    h.caps = capabilitiesFor("OWNER");
    const out = await render({ periodo: "mes", fecha: "2026-10", pro: "p2" });
    const t = text(out);
    expect(t).toContain("Reportes");
    expect(t).toContain("Todo el consultorio · Bruno Gómez");
    const order = ["Ingresos y caja", "Turnos y ausentismo", "Pacientes", "Por cobrar y obras sociales"].map((s) => t.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);

    const money = h.calls.money[0] as { scope: { money: { kind: string }; practitionerFilter: string }; roster: unknown[]; period: { fromKey: string; toKey: string } };
    expect(money.scope.money.kind).toBe("tenant");
    expect(money.scope.practitionerFilter).toBe("p2");
    expect(money.period).toMatchObject({ fromKey: "2026-10-01", toKey: "2026-10-31" });
    // El roster es SOLO el del consultorio (el de otro tenant se descarta) y viaja a (a) y (b) (REP-Q2-2).
    expect(money.roster).toEqual([
      { practitionerId: "p1", practitionerName: "Ana Pérez" },
      { practitionerId: "p2", practitionerName: "Bruno Gómez" },
    ]);
    expect((h.calls.bookings[0] as { roster: unknown[] }).roster).toEqual(money.roster);
    expect(scopeOf("bookings").operations).toEqual({ kind: "team", practitionerId: "p2" });
    expect(scopeOf("receivables").receivables).toEqual({ kind: "tenant", practitionerId: "p2", amounts: true });

    expect(exportHref).toBe("/api/reportes/export?fecha=2026-10-01&pro=p2");
    expect(t).toContain("Descargar Excel");
    expect(out).toContain('name="pro"');
    expect(out).toContain('<option value="p2" selected="">Bruno Gómez</option>');
    expect(out).not.toContain("De otro consultorio");
    // (d) roto por timeout: aviso con «Reintentar» a la MISMA URL normalizada; el resto del reporte se ve.
    expect(t).toContain("No pudimos armar «Por cobrar y obras sociales».");
    expect(out).toContain('href="/reportes?fecha=2026-10-01&amp;pro=p2"');
  });

  it("[REP-U7b] un `?pro` que no es del equipo se ignora (ni filtra ni viaja al Excel)", async () => {
    h.caps = capabilitiesFor("OWNER");
    const out = await render({ pro: "px" });
    expect(scopeOf("money").practitionerFilter).toBeNull();
    // Mes en curso normalizado (`fecha` = día 1) y sin el `pro` ajeno, tampoco en las flechas.
    expect(exportHref).toBe("/api/reportes/export?fecha=2026-11-01");
    expect(out).not.toContain("pro=px");
    expect(text(out)).toContain("Todo el consultorio");
  });
});

describe("[REP-U8] Secretaria", () => {
  it("[REP-U8a] sin bloque (a) ni su esqueleto; por cobrar en conteos; baja el Excel", async () => {
    h.actor.practitionerId = null;
    h.caps = capabilitiesFor("ASSISTANT");
    const t = text(await render());
    expect(t).not.toContain("Ingresos y caja");
    expect(t).toContain("Turnos y ausentismo");
    expect(scopeOf("money").money).toEqual({ kind: "none" });
    expect(scopeOf("receivables").receivables).toMatchObject({ kind: "tenant", amounts: false });
    expect(t).toContain("Descargar Excel");
    expect(t).toMatch(/cantidades/);
  });
});

describe("[REP-U9] Profesional", () => {
  it("[REP-U9a] «Tus números» ((a) y (d)) arriba y «Consultorio» ((b) y (c)) abajo, sin selector de profesional", async () => {
    h.caps = capabilitiesFor("PRACTITIONER");
    const out = await render({ pro: "p2" });
    const t = text(out);
    const own = t.indexOf("Tus números", t.indexOf("Reportes") + 1);
    const clinic = t.indexOf("Consultorio", own);
    expect(own).toBeGreaterThan(-1);
    expect(clinic).toBeGreaterThan(own);
    const inOwn = t.slice(own, clinic);
    expect(inOwn).toContain("Ingresos y caja");
    expect(inOwn).toContain("Por cobrar y obras sociales");
    expect(t.slice(clinic)).toContain("Turnos y ausentismo");
    expect(t.slice(clinic)).toContain("Pacientes");
    expect(out).toContain("<h3");
    expect(out).not.toContain('name="pro"');
    // `?pro` de un colega no le cambia nada: su plata, su operación «clinic».
    expect(scopeOf("money").money).toEqual({ kind: "own", practitionerId: "p1" });
    expect(scopeOf("bookings").operations).toEqual({ kind: "clinic", practitionerId: "p1" });
    expect(exportHref).toBe("/api/reportes/export?fecha=2026-11-01");
    expect(out).not.toContain("pro=p2");
  });
});

describe("[REP-U10] soporte, sin alcance y muro", () => {
  it("[REP-U10a] soporte: sin Excel y sin listas", async () => {
    h.actor.practitionerId = null;
    h.actor.support = { sessionId: "s1", superadminEmail: "x@y" };
    h.caps = SUPPORT_CAPS;
    const out = await render();
    expect(exportHref).toBeNull();
    expect(out).not.toContain("Descargar Excel");
    expect(scopeOf("bookings").patientLists).toEqual({ kind: "none" });
  });

  it("[REP-U10b] sin caps para ver nada → /dashboard, sin abrir ningún bloque", async () => {
    h.actor.practitionerId = null;
    h.caps = new Set();
    await expect(render()).rejects.toThrow("NEXT_REDIRECT /dashboard");
    expect(h.calls).toEqual({});
  });

  it("[REP-U10c] muro de módulo: null antes de leer la sesión (VX-Z B1)", async () => {
    h.wall = "redirect";
    expect(await ReportesPage({ searchParams: {} })).toBeNull();
    expect(h.actorCalls).toBe(0);
  });
});
