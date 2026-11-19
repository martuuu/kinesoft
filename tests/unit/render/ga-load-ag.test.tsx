/**
 * [GA-LOAD-AG2..4] La agenda adopta el estado de carga (GA · LOAD-AG, relevamiento
 * `.docs/plannings-claude/ga-load0-relevamiento.md` §2.a y fila LOAD-AG de §6 W2):
 * - AG2: las flechas de semana (`go()`) navegan con `useNavigate`: avisan a la barra global (`__kNav.start`) y el
 *   `router.push` corre ADENTRO de la transición. En Semana la grilla lleva `.k-swap` (se atenúa con `html[data-nav]`).
 * - AG3: «Crear como plan» del modal navega igual y muestra la A4 (`aria-busy`) mientras la página nueva no llegó.
 * - AG4: los filtros de Ocupación van en `NavForm`: mientras navega, «Actualizando…» y `data-pending`.
 *
 * Mismo andamiaje que `ga-load-nav.test.tsx`: vitest corre React estable sin DOM y el `startTransition` del renderer
 * de server tira al llamarlo. Se mockea `useTransition` (React, no el código bajo test) con una transición falsa que dice
 * si algo corre adentro, y el router con un doble que lo anota. Para «hacer clic» sin DOM, la sonda llama al componente
 * real adentro de su propio render (los hooks quedan en la sonda), busca en el árbol devuelto el elemento con el handler
 * y lo invoca: es el mismo closure que recibe el botón en la app.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type React from "react";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const tr = vi.hoisted(() => ({ inside: 0, pending: false }));
vi.mock("react", async (importOriginal) => {
  const real = await importOriginal<typeof import("react")>();
  const start = (cb: () => unknown) => {
    tr.inside++;
    try {
      cb();
    } finally {
      tr.inside--;
    }
  };
  return { ...real, useTransition: () => [tr.pending, start] as const };
});

const nav = vi.hoisted(() => ({
  calls: [] as Array<{ href: string; inTransition: boolean; started: string[] }>,
  started: [] as string[],
}));
vi.mock("next/navigation", () => {
  const router = {
    push: (href: string) => nav.calls.push({ href, inTransition: tr.inside > 0, started: [...nav.started] }),
    replace: (href: string) => nav.calls.push({ href, inTransition: tr.inside > 0, started: [...nav.started] }),
    refresh: () => {},
    prefetch: () => {},
  };
  return { useRouter: () => router, usePathname: () => "/agenda", useSearchParams: () => new URLSearchParams() };
});

// Lo diferido no se carga: este test mira la navegación, no las vistas (las cubre `agenda-client.test.tsx`).
vi.mock("next/dynamic", () => ({ default: () => () => null }));
const { proxy } = vi.hoisted(() => ({
  proxy: () =>
    new Proxy({}, { get: (_t: object, k: string | symbol) => (k === "__esModule" ? true : k === "then" ? undefined : async () => ({ ok: true, data: {} })) }),
}));
vi.mock("@/components/providers/realtime-provider", () => ({
  useRealtime: () => ({ state: "off", subscribe: () => () => {}, onResync: () => () => {}, resync: () => {} }),
}));
vi.mock("@/components/layout/tweaks-context", () => ({
  useTweaks: () => ({ agenda: { agendaShowWeekHeader: true, agendaShowSaturday: true, agendaShowSunday: false } }),
}));
vi.mock("@/components/ui/toast", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => vi.fn(async () => true), useOptionalConfirm: () => vi.fn(async () => true) }));
vi.mock("@/lib/preferences", () => proxy());
vi.mock("@/lib/availability-actions", () => proxy());
vi.mock("@/lib/bookings", () => proxy());

import { AgendaClient, type Props } from "@/components/agenda/agenda-client";
import { CreateAsPlanLink } from "@/components/agenda/booking-modal/multi-section";
import { OccupancyView } from "@/components/agenda/occupancy/occupancy-view";

beforeEach(() => {
  nav.calls = [];
  nav.started = [];
  tr.pending = false;
  (globalThis as { window?: unknown }).window = {
    __kNav: { start: (href: string) => (nav.started.push(href), true) },
  };
  return () => {
    delete (globalThis as { window?: unknown }).window;
  };
});

/** Renderiza `Comp(props)` adentro de una sonda y devuelve el árbol que devolvió (sin bajar a los hijos). */
function probe<P>(Comp: (p: P) => ReactNode, props: P): ReactNode {
  let tree: ReactNode = null;
  function Probe() {
    tree = Comp(props);
    return null;
  }
  renderToStaticMarkup(<Probe />);
  return tree;
}

/** El primer elemento del árbol (sin renderizar componentes) cuyo prop `name` es una función. */
function findHandler(node: ReactNode, name: string): ((...a: unknown[]) => unknown) | null {
  if (Array.isArray(node)) {
    for (const n of node) {
      const h = findHandler(n, name);
      if (h) return h;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  const p = (node as ReactElement<Record<string, unknown>>).props;
  if (typeof p[name] === "function") return p[name] as (...a: unknown[]) => unknown;
  return findHandler(p.children as ReactNode, name);
}

const DAY = "2026-10-05"; // lunes
const base: Props = {
  view: "week",
  dayKey: DAY,
  weekStartKey: DAY,
  bookings: [],
  services: [{ id: "svc", name: "Kinesio", durationMin: 45, priceCents: 1000, color: "#3b82f6" }],
  practitioners: [{ id: "p1", name: "Ana Pérez" }],
  patients: [],
  insurers: [],
  businessHours: { start: 8, end: 19, slotMinutes: 30 },
  viewer: { userId: "u1", practitionerId: "p1" },
  capabilities: ["agenda.viewAll"],
  locations: [{ id: "L1", name: "Principal", isPrimary: true }],
  agendaPrefs: {
    mode: "day",
    zoom: 30,
    density: "comfortable",
    favoritePractitionerIds: [],
    locationId: null,
    arrivalAlert: "visual",
    callAlert: "visual",
    salaGroupBy: "practitioner",
    receptionLayout: "board",
  },
  initialAvailability: null,
};

describe("[GA-LOAD-AG2] agenda: `go()` navega con la barra global y la semana se atenúa", () => {
  it("la flecha «semana siguiente» avisa a la barra y empuja adentro de la transición", () => {
    const tree = probe(AgendaClient, base);
    const onNavigateWeeks = findHandler(tree, "onNavigateWeeks");
    expect(onNavigateWeeks).toBeTypeOf("function");
    onNavigateWeeks!(1);
    expect(nav.calls).toHaveLength(1);
    const call = nav.calls[0];
    expect(call.href).toBe("/agenda?view=week&date=2026-10-12");
    expect(call.inTransition).toBe(true);
    // La barra se prende ANTES del push (el script espera el cambio de URL para apagarse).
    expect(call.started).toEqual(["/agenda?view=week&date=2026-10-12"]);
  });

  it("elegir un día en la barra usa el mismo camino", () => {
    const tree = probe(AgendaClient, base);
    findHandler(tree, "onPickDay")!("2026-10-08");
    expect(nav.calls.map((c) => [c.href, c.inTransition])).toEqual([["/agenda?view=week&date=2026-10-08", true]]);
    expect(nav.started).toEqual(["/agenda?view=week&date=2026-10-08"]);
  });

  it("Semana lleva `.k-swap` (se atenúa con `html[data-nav]`); Día sigue con `.k-page-in`", () => {
    const week = renderToStaticMarkup(<AgendaClient {...base} />);
    expect(week).toContain('class="k-swap"');
    expect(week).not.toContain('class="k-page-in"');
    const day = renderToStaticMarkup(<AgendaClient {...base} view="timeline" />);
    expect(day).toContain('class="k-page-in"');
    expect(day).not.toContain('class="k-swap"');
  });
});

describe("[GA-LOAD-AG3] «Crear como plan»: navega con la barra y muestra la A4 mientras llega el editor", () => {
  const ready = { kind: "ready" as const, href: "/planes?nuevo=1&p=abc", hint: "Arma un plan con estos turnos." };

  it("el clic avisa a la barra y empuja adentro de la transición", () => {
    const tree = probe(CreateAsPlanLink, { state: ready });
    findHandler(tree, "onClick")!();
    expect(nav.calls).toEqual([{ href: ready.href, inTransition: true, started: [ready.href] }]);
  });

  it("mientras navega, el botón lleva `aria-busy` (la A4) y no admite otro clic", () => {
    tr.pending = true;
    const html = renderToStaticMarkup(<CreateAsPlanLink state={ready} />);
    expect(html).toMatch(/<button[^>]*aria-busy="true"/);
    expect(html).toMatch(/<button[^>]*disabled=""/);
  });

  it("en reposo, sin `aria-busy`", () => {
    const html = renderToStaticMarkup(<CreateAsPlanLink state={ready} />);
    expect(html).not.toContain("aria-busy");
  });
});

describe("[GA-LOAD-AG4] Ocupación: los filtros van en NavForm", () => {
  const data = {
    params: { tab: "pasado", weeks: 4, pro: null },
    scope: { kind: "team", practitionerId: null },
    practitioners: [{ id: "p-1", name: "Ana Pérez" }],
    practitionerName: null,
    cap: null,
    truncated: false,
    tables: [],
  } as unknown as React.ComponentProps<typeof OccupancyView>["data"];

  it("mientras navega: `aria-busy`, `data-pending` y «Actualizando…»", () => {
    tr.pending = true;
    const html = renderToStaticMarkup(<OccupancyView data={data} />);
    expect(html).toMatch(/<form[^>]*aria-busy="true"[^>]*data-pending=""/);
    expect(html).toMatch(/<span class="[^"]*pending[^"]*" role="status">Actualizando…<\/span>/);
  });

  it("sin JS sigue siendo un GET a /agenda/ocupacion (sin `method`: el default)", () => {
    const html = renderToStaticMarkup(<OccupancyView data={data} />);
    expect(html).toMatch(/<form[^>]*action="\/agenda\/ocupacion"/);
    expect(html).not.toMatch(/<form[^>]*method=/);
    expect(html).not.toContain("Actualizando…");
  });
});
