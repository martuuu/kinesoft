/**
 * [PP-W3F12] B4 del revisor de W3 (default del orquestador): en `afterBookingsCommitted`, los turnos cuyo WhatsApp del
 * cambio quedó ENCOLADO (paso 3) le llegan al paso 5 (`waNoticed`), que no les manda el mail (el push sí: eso lo prueba
 * `[PP-W3F12]` de `tests/integration/pp-push.test.ts` contra la base). Acá: el cableado del orquestador real con los
 * dos pasos reemplazados por dobles (son `import()` dinámicos: no hay red ni base).
 *   - con WhatsApp prendido, el set que el hook informa con `onNoticed` es el que recibe el paso 5;
 *   - si el hook no encola nada (no llama a `onNoticed`) o tira, el paso 5 recibe un set VACÍO y no se queda esperando;
 *   - con WhatsApp apagado, vacío (y el hook ni se carga).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidateTag: () => {}, revalidatePath: () => {}, unstable_cache: <T>(fn: T) => fn }));

const state = vi.hoisted(() => ({
  mode: "fake" as "fake" | "off",
  hook: { calls: 0, notice: null as string[] | null, throws: false },
  patient: [] as Array<ReadonlySet<string> | "none">,
}));

vi.mock("@/lib/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/env")>();
  return { ...actual, whatsappMode: () => state.mode, webPushVapid: () => null };
});
vi.mock("@/lib/whatsapp/booking-hook-internal", () => ({
  runWhatsAppBookingHook: async (_t: string, _r: unknown, opts?: { onNoticed?: (ids: ReadonlySet<string>) => void }) => {
    state.hook.calls += 1;
    if (state.hook.throws) throw new Error("graph caído");
    if (state.hook.notice) opts?.onNoticed?.(new Set(state.hook.notice));
    // El envío inline tarda: el paso 5 no lo espera (ya tiene el set).
    await new Promise((r) => setTimeout(r, 20));
    return { enqueued: state.hook.notice ?? [], inline: 0 };
  },
}));
vi.mock("@/lib/patient-push-events-internal", () => ({
  notifyPatientsOfClinicBookingChanges: async (_t: string, _r: unknown, _b: unknown, _n: unknown, opts?: { waNoticed?: Promise<ReadonlySet<string>> }) => {
    state.patient.push(opts?.waNoticed ? await opts.waNoticed : "none");
    return { status: "done", pushes: 0, mails: 0 };
  },
}));

import { afterBookingsCommitted, type BookingChangeRef } from "@/lib/booking-events-internal";
import { __setRealtimePublisherForTests } from "@/lib/realtime-publisher-internal";
import { realtimePublisherFake } from "@/tests/helpers/realtime-fake";

const FUTURE = new Date(Date.now() + 3 * 86_400_000);
const moved: BookingChangeRef = {
  bookingId: "b-moved",
  practitionerId: "p1",
  scheduledFor: FUTURE,
  prev: { practitionerId: "p1", scheduledFor: new Date(FUTURE.getTime() - 3_600_000) },
  kind: "booking",
  notify: "moved",
};
const BY = { userId: "u-secretaria", practitionerId: null };

describe("[PP-W3F12] orquestador: WhatsApp encolado → el paso 5 lo sabe", () => {
  beforeEach(() => {
    state.mode = "fake";
    state.hook = { calls: 0, notice: null, throws: false };
    state.patient = [];
    __setRealtimePublisherForTests(realtimePublisherFake);
  });
  afterEach(() => __setRealtimePublisherForTests(null));

  it("el set que el hook informa con `onNoticed` llega al paso 5", async () => {
    state.hook.notice = ["b-moved"];
    await afterBookingsCommitted("t1", [moved], { by: BY });
    expect(state.hook.calls).toBe(1);
    expect(state.patient.map((s) => (s === "none" ? s : [...s]))).toEqual([["b-moved"]]);
  });

  it("el hook no encoló nada o tiró → el paso 5 recibe un set vacío (no se cuelga)", async () => {
    await afterBookingsCommitted("t1", [moved], { by: BY });
    state.hook.throws = true;
    await afterBookingsCommitted("t1", [moved], { by: BY });
    expect(state.patient.map((s) => (s === "none" ? s : [...s]))).toEqual([[], []]);
  });

  it("WhatsApp apagado → el hook ni se carga y el paso 5 recibe vacío", async () => {
    state.mode = "off";
    await afterBookingsCommitted("t1", [moved], { by: BY });
    expect(state.hook.calls).toBe(0);
    expect(state.patient.map((s) => (s === "none" ? s : [...s]))).toEqual([[]]);
  });
});
