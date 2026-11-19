import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type React from "react";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [CF5-MES25/26] La agenda y el Mes con Turnos y Carga (CF5c, `cf5-design-mes.md` §5 y §7, sesión MES-AC):
 * - [CF5-MES25] `MonthView` recibe `density` e `initialMode` de las prefs, y `onPickDay(k, { open })` navega al Día del
 *   modo guardado con `?open=<id>` (fila de la lista del día en mobile, D-CF5-8);
 * - [CF5-MES26] un `openBookingId` que CAMBIA sin remontar (un `router.push` dentro de /agenda no remonta: Next 14.2 arma
 *   la key de la página sin los search params) abre el drawer y saca `?open` de la URL; el id del montaje no se reabre
 *   (ya lo abrió el estado inicial) y el mismo id se reabre si antes la prop volvió a null.
 *
 * Render estático (sin jsdom): los effects no corren solos. Para [CF5-MES26] el test envuelve los hooks de React del
 * código bajo test (`useEffect` registra el effect, `useRef` persiste entre renders por orden de llamada como haría una
 * instancia montada, `useState` registra cada `set`) y corre el effect REAL de la agenda con la semántica de React:
 * solo si cambiaron sus deps. La red (`window.history`) es un fake.
 */

const { dynamicLoads, router, seen, drawer, hooks } = vi.hoisted(() => ({
  dynamicLoads: [] as Promise<unknown>[],
  router: { push: [] as string[] },
  seen: { month: null as null | Record<string, unknown> },
  drawer: { last: undefined as undefined | { id: string; updatedAt: string } | null },
  hooks: {
    persist: false,
    refs: [] as Array<{ current: unknown }>,
    refIdx: 0,
    effects: [] as Array<{ fn: () => void | (() => void); deps?: ReadonlyArray<unknown> }>,
    sets: [] as unknown[],
  },
}));
vi.mock("react", async (orig) => {
  const R = await orig<typeof import("react")>();
  function useRef<T>(init: T) {
    const real = R.useRef(init);
    if (!hooks.persist) return real;
    const i = hooks.refIdx++;
    return (hooks.refs[i] ??= { current: init }) as { current: T };
  }
  function useEffect(fn: () => void | (() => void), deps?: ReadonlyArray<unknown>) {
    hooks.effects.push({ fn, deps });
    return R.useEffect(fn, deps);
  }
  function useState<S>(init: S | (() => S)) {
    const [s, set] = R.useState(init);
    const wrapped = (v: S | ((p: S) => S)) => {
      hooks.sets.push(v);
      set(v);
    };
    return [s, wrapped] as const;
  }
  // `cache` (lo usan `lib/session*` al importarse) no viaja en el spread del namespace CJS: se toma del default o, si no
  // está, pass-through (en este test nadie llama al server).
  const D = ((R as { default?: unknown }).default ?? R) as Record<string, unknown>;
  const cache = (R as Record<string, unknown>).cache ?? D.cache ?? (<F,>(fn: F) => fn);
  // GA · LOAD-AG: `go()` navega con `useNavigate` (adentro de `startTransition`). El renderer de server tira si se llama
  // a su `startTransition` y acá los clics invocan el callback real después del render: transición sincrónica.
  const useTransition = () => [false, (cb: () => void) => cb()] as const;
  return { ...R, cache, default: D, useRef, useEffect, useState, useTransition };
});
vi.mock("@/lib/two-factor", () => ({ getStepUpOptions: async () => null }));
vi.mock("next/dynamic", () => ({
  default: (loader: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
    let Loaded: React.ComponentType<Record<string, unknown>> | null = null;
    dynamicLoads.push(loader().then((C) => (Loaded = C)));
    return function DynamicMock(props: Record<string, unknown>) {
      return Loaded ? <Loaded {...props} /> : null;
    };
  },
}));
const { proxy } = vi.hoisted(() => ({
  proxy: () =>
    new Proxy({}, { get: (_t: object, k: string | symbol) => (k === "__esModule" ? true : k === "then" ? undefined : async () => ({ ok: true, data: {} })) }),
}));
vi.mock("@/components/providers/realtime-provider", () => ({
  useRealtime: () => ({ state: "off", subscribe: () => () => {}, onResync: () => () => {}, resync: () => {} }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: (href: string) => router.push.push(href), refresh: () => {}, replace: () => {} }),
}));
vi.mock("@/components/layout/tweaks-context", () => ({
  useTweaks: () => ({ agenda: { agendaShowWeekHeader: true, agendaShowSaturday: true, agendaShowSunday: false } }),
}));
vi.mock("@/components/ui/toast", () => ({
  useToast: () => ({ success: () => {}, error: () => {}, warning: () => {}, info: () => {}, show: () => {}, dismiss: () => {} }),
}));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => async () => true, useOptionalConfirm: () => async () => true }));
// La vista del Mes (chunk aparte, la arma MES-UI): se guardan las props que le arma la agenda = lo bajo test.
vi.mock("@/components/agenda/views/month-view", () => ({
  MonthView: (p: Record<string, unknown>) => {
    seen.month = p;
    return null;
  },
}));
// El drawer (chunk `ssr:false`): se registra qué turno recibe.
vi.mock("@/components/agenda/booking-drawer", () => ({
  BookingDrawer: (p: { booking: { id: string; updatedAt: string } | null }) => {
    drawer.last = p.booking ? { id: p.booking.id, updatedAt: p.booking.updatedAt } : null;
    return null;
  },
}));
vi.mock("@/lib/booking-share-actions", () => ({ getPatientShareContact: async () => ({ status: "hidden" }) }));
vi.mock("@/lib/agenda-month", () => proxy());
vi.mock("@/lib/preferences", () => proxy());
vi.mock("@/lib/availability-actions", () => proxy());
vi.mock("@/lib/bookings", () => proxy());
vi.mock("@/lib/plans-move", () => proxy());
vi.mock("@/lib/plans-read", () => proxy());
vi.mock("@/lib/plans-adopt", () => proxy());
vi.mock("@/lib/plans-edit", () => proxy());
vi.mock("@/lib/sessions", () => proxy());
vi.mock("@/lib/patients", () => proxy());
vi.mock("@/lib/time-blocks", () => proxy());
vi.mock("@/lib/exercises", () => proxy());
vi.mock("@/lib/diagnosis", () => proxy());
vi.mock("@/lib/diagnoses", () => proxy());
vi.mock("@/lib/conditions", () => proxy());
vi.mock("@/lib/clinical-notes", () => proxy());
vi.mock("@/lib/clinical-notes-read", () => proxy());
vi.mock("@/lib/patient-documents", () => proxy());
vi.mock("@/lib/online-charges-read", () => proxy());
vi.mock("@/lib/payment-links", () => proxy());

import { AgendaClient, type Props } from "@/components/agenda/agenda-client";
import type { BookingDTO } from "@/components/agenda/agenda-utils";
import { DEFAULT_AGENDA_VIEW_PREFS } from "@/lib/preferences-constants";

const DAY = "2026-11-10"; // martes
const MON = "2026-11-09";
const ar = (d: string, hhmm: string) => new Date(`${d}T${hhmm}:00-03:00`).toISOString();
function bk(id: string, pid: string, hhmm: string): BookingDTO {
  return {
    id,
    scheduledFor: ar(DAY, hhmm),
    durationMin: 45,
    status: "CONFIRMED",
    serviceId: "svc-kine",
    serviceName: "Kinesio",
    serviceColor: "#3b82f6",
    practitionerId: pid,
    patientId: `pt-${id}`,
    patientName: `Paciente ${id}`,
    patientCondition: null,
    obraSocial: "OSDE",
    copagoCents: 150000,
    updatedAt: ar(DAY, "08:00"),
    notes: null,
    title: null,
    description: null,
    patientAccess: "full",
    isOverbooked: false,
    arrivedAt: null,
    attendingAt: null,
    locationId: null,
    locationName: "Principal",
    isTelemedicine: false,
    telemedicineUrl: null,
    clinicalHidden: false,
  };
}
const pracs = [
  { id: "p1", name: "Ana Pérez" },
  { id: "p2", name: "Bruno Díaz" },
];
const bookings = [bk("b1", "p1", "09:00"), bk("b2", "p2", "10:00")];
const base: Props = {
  view: "timeline",
  dayKey: DAY,
  weekStartKey: MON,
  bookings,
  services: [{ id: "svc-kine", name: "Kinesio", durationMin: 45, priceCents: 1000, color: "#3b82f6" }],
  practitioners: pracs,
  patients: [],
  insurers: [],
  businessHours: { start: 8, end: 19, slotMinutes: 30 },
  viewer: { userId: "u1", practitionerId: "p1" },
  capabilities: ["agenda.viewAll"],
  locations: [{ id: "L1", name: "Principal", isPrimary: true }],
  agendaPrefs: { ...DEFAULT_AGENDA_VIEW_PREFS },
  initialAvailability: null,
};
const render = (p: Partial<Props> = {}) => renderToStaticMarkup(<AgendaClient {...base} {...p} />);

beforeAll(async () => {
  await Promise.all(dynamicLoads);
});
afterEach(() => {
  router.push.length = 0;
  seen.month = null;
  drawer.last = undefined;
  hooks.persist = false;
  hooks.refs = [];
  hooks.refIdx = 0;
  hooks.effects = [];
  hooks.sets = [];
});

// ─────────────────────────────────────────────────────────────────────────────
describe("[CF5-MES25] MonthView: densidad, modo guardado y Día con `?open=`", () => {
  const month = (p: Partial<Props> = {}) => render({ view: "month", bookings: [], initialMonth: null, ...p });

  it("[CF5-MES25] `density` e `initialMode` salen de `agendaPrefs` (sin modo guardado: undefined, la vista elige)", () => {
    month({ agendaPrefs: { ...DEFAULT_AGENDA_VIEW_PREFS, density: "compact", monthMode: "carga" } });
    expect(seen.month?.density).toBe("compact");
    expect(seen.month?.initialMode).toBe("carga");
    month();
    expect(seen.month?.density).toBe("comfortable");
    expect(seen.month?.initialMode).toBeUndefined();
  });

  it("[CF5-MES25] onPickDay(k, { open }) → Día del modo guardado con la selección y `open` al final", () => {
    month({ initialSelectedIds: ["p2"] });
    const pick = seen.month!.onPickDay as (k: string, o?: { open?: string }) => void;
    pick("2026-11-19", { open: "bk9" });
    expect(router.push).toEqual(["/agenda?view=timeline&date=2026-11-19&pros=p2&open=bk9"]);
    router.push.length = 0;
    // Sin `open` (clic en la celda, «Ver el día»): la URL de siempre.
    pick("2026-11-19");
    pick("2026-11-19", {});
    expect(router.push).toEqual([
      "/agenda?view=timeline&date=2026-11-19&pros=p2",
      "/agenda?view=timeline&date=2026-11-19&pros=p2",
    ]);
    router.push.length = 0;
    month({ agendaPrefs: { ...DEFAULT_AGENDA_VIEW_PREFS, mode: "practitioner" } });
    (seen.month!.onPickDay as (k: string, o?: { open?: string }) => void)("2026-11-19", { open: "bk9" });
    expect(router.push).toEqual(["/agenda?view=practitioner&date=2026-11-19&open=bk9"]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("[CF5-MES26] `openBookingId` que cambia sin remontar", () => {
  /** El effect de `?open=` de la agenda (el único que usa `openOnParamChange`). */
  const OPEN_EFFECT = /openOnParamChange/;
  let prevDeps: ReadonlyArray<unknown> | undefined;
  let replaced: string[] = [];

  /** Un render de la MISMA instancia montada: refs persistentes; el effect corre solo si cambiaron sus deps. */
  function commit(openBookingId: string | null, href: string) {
    hooks.persist = true;
    hooks.refIdx = 0;
    hooks.effects = [];
    hooks.sets = [];
    render({ openBookingId });
    const mine = hooks.effects.filter((e) => OPEN_EFFECT.test(e.fn.toString()));
    expect(mine).toHaveLength(1);
    const [eff] = mine;
    const changed = !prevDeps || !eff.deps || eff.deps.some((d, i) => !Object.is(d, prevDeps![i]));
    prevDeps = eff.deps;
    if (!changed) return { ran: false, sets: [] as unknown[] };
    const g = globalThis as { window?: unknown };
    g.window = {
      location: { href },
      history: { replaceState: (_s: unknown, _t: string, url: string) => replaced.push(url) },
    };
    try {
      eff.fn();
    } finally {
      delete g.window;
    }
    return { ran: true, sets: [...hooks.sets] };
  }
  const opened = (id: string) => {
    const b = bookings.find((x) => x.id === id)!;
    return { id: b.id, updatedAt: b.updatedAt };
  };
  const U = "https://x.test/agenda?view=timeline&date=2026-11-10";

  afterEach(() => {
    prevDeps = undefined;
    replaced = [];
  });

  it("[CF5-MES26] sin `open` al montar → Mes → Día con `?open=b2`: abre b2 y saca `open` de la URL", () => {
    expect(commit(null, U)).toEqual({ ran: true, sets: [] });
    expect(replaced).toEqual([]);
    const r = commit("b2", `${U}&open=b2`);
    expect(r.sets).toEqual([opened("b2")]);
    expect(replaced).toEqual([U]);
  });

  it("[CF5-MES26] el id del montaje no se reabre (lo abrió el estado inicial), pero el parámetro se saca igual", () => {
    const r = commit("b2", `${U}&open=b2`);
    expect(drawer.last).toEqual(opened("b2")); // [CF2-AG1-3a]: el primer render ya trae el drawer abierto
    expect(r).toEqual({ ran: true, sets: [] });
    expect(replaced).toEqual([U]);
    // Otro render con la misma prop (realtime, `router.refresh()`): el effect no corre, no reabre.
    expect(commit("b2", U)).toEqual({ ran: false, sets: [] });
  });

  it("[CF5-MES26] el mismo id se reabre si antes la prop volvió a null (Día → Mes → mismo turno)", () => {
    commit("b2", `${U}&open=b2`);
    expect(commit(null, U).sets).toEqual([]);
    expect(commit("b2", `${U}&open=b2`).sets).toEqual([opened("b2")]);
    // Y de un id a otro, directo.
    expect(commit("b1", `${U}&open=b1`).sets).toEqual([opened("b1")]);
    expect(replaced).toEqual([U, U, U]);
  });

  it("[CF5-MES26] un id que no está en la semana: no abre nada y el parámetro se saca igual", () => {
    commit(null, U);
    expect(commit("otro", `${U}&open=otro`).sets).toEqual([]);
    expect(replaced).toEqual([U]);
  });
});
