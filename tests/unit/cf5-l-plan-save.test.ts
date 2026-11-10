/**
 * [CF5-L] Planes sobre `useSaveAction`: el puente `runPlanWrite` (components/planes/plan-save.ts) con el `runSave`
 * REAL de `lib/save-action-core.ts` (la misma corrida que usa el hook) y efectos de mentira que registran lo que vería
 * el usuario. Se mockea solo la action (una función que devuelve lo que devolvería el server o tira).
 */
import { describe, expect, it, vi } from "vitest";

// Los módulos de UI que exportan las piezas puras importan actions ("use server"): se cortan en la red.
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("@/lib/two-factor", () => ({ getStepUpOptions: async () => null }));
vi.mock("@/lib/plans-edit", () => ({}));
vi.mock("@/lib/plans-read", () => ({}));
import { SAVE_COPY, createSaveGate, runSave, type SaveEffects, type SaveOptions, type SaveOutcome, type Saveable } from "@/lib/save-action-core";
import { PLAN_SAVE_COPY, planFailKind, planSaveable, planWriteError, runPlanWrite } from "@/components/planes/plan-save";
import { archiveSessionDoneMessage } from "@/components/planes/plan-session-actions";
import { renewErrorsOf, repriceDoneMessage } from "@/components/planes/plan-edit-dialogs";

function harness() {
  const seen = { success: [] as string[], error: [] as string[], inline: [] as Array<string | null>, reported: 0 };
  const fx: SaveEffects = {
    toast: {
      success: (t) => void seen.success.push(t),
      error: (t, o) => void seen.error.push(`${t}: ${o?.description ?? ""}`),
    },
    setInline: (e) => void seen.inline.push(e),
    report: () => void seen.reported++,
  };
  const gate = createSaveGate();
  const run = <T,>(fn: () => Promise<Saveable<T> | null>, o?: SaveOptions<T>): Promise<SaveOutcome<T>> => runSave(gate, fn, o ?? {}, fx);
  return { run, seen, gate };
}

const STALE = { ok: false as const, kind: "stale" as const, error: "Alguien cambió el plan. Volvé a intentar." };
const PREVIEW = { stateToken: "t1", rows: [] } as unknown as import("@/lib/plans-types").PlanPreview;

describe("[CF5-L3] runPlanWrite: el resultado crudo vuelve clasificado después de `run`", () => {
  it("ok: devuelve el resultado entero (notice, data) y el toast de éxito lo arma `success` con el crudo", async () => {
    const h = harness();
    const out = await runPlanWrite(
      h.run,
      async () => ({ ok: true as const, data: { cancelledBookings: 1 }, notice: "1 turno con cobro quedó" }),
      { key: "archive", success: (r) => archiveSessionDoneMessage(r.data.cancelledBookings) }
    );
    expect(out).toEqual({ kind: "ok", result: { ok: true, data: { cancelledBookings: 1 }, notice: "1 turno con cobro quedó" } });
    expect(h.seen.success).toEqual(["Sesión archivada · turno cancelado"]);
    expect(h.seen.error).toEqual([]);
  });

  it("ok sin `data` (createPlan: { ok, programId, idempotent }) no se pierde", async () => {
    const h = harness();
    const out = await runPlanWrite(h.run, async () => ({ ok: true as const, programId: "prog-1", idempotent: true }), {
      success: (r) => (r.idempotent ? "El plan ya estaba creado" : "Plan creado"),
    });
    expect(out.kind === "ok" && out.result.programId).toBe("prog-1");
    expect(h.seen.success).toEqual(["El plan ya estaba creado"]);
  });

  it("stale con errorTo none: sin toast ni inline del hook; el caller recibe `stale` y el copy", async () => {
    const h = harness();
    const out = await runPlanWrite(h.run, async () => STALE, { errorTo: "none" });
    expect(out).toMatchObject({ kind: "failed", fail: "stale", error: STALE.error });
    expect(h.seen.error).toEqual([]);
    expect(h.seen.inline.filter(Boolean)).toEqual([]);
    expect(planWriteError(out)).toBe(STALE.error);
  });

  it("stale con el default (toast): el hook muestra el error y el caller igual ve `stale` (para recargar la card)", async () => {
    const h = harness();
    const out = await runPlanWrite(h.run, async () => STALE, { errorTitle: "No se archivó la sesión" });
    expect(out.kind === "failed" && out.fail).toBe("stale");
    expect(h.seen.error).toEqual([`No se archivó la sesión: ${STALE.error}`]);
  });

  it("stale-preview (sin `error`): entra al hook como rechazo y vuelve con el preview nuevo, sin copy inline", async () => {
    const h = harness();
    const out = await runPlanWrite(h.run, async () => ({ ok: false as const, kind: "stale-preview" as const, preview: PREVIEW }), {
      errorTo: "none",
    });
    expect(out.kind === "failed" && out.fail).toBe("stale-preview");
    expect(out.kind === "failed" && "preview" in out.result && out.result.preview).toBe(PREVIEW);
    expect(planWriteError(out)).toBeNull();
  });

  it("needs-confirmation: el reenvío con confirm es OTRO run, después de que el primero resolvió (no `skipped`)", async () => {
    const h = harness();
    const calls: boolean[] = [];
    const send = (confirm: boolean) =>
      runPlanWrite(
        h.run,
        async () => {
          calls.push(confirm);
          return confirm
            ? { ok: true as const, data: { bookings: null }, notice: undefined }
            : { ok: false as const, kind: "needs-confirmation" as const, error: "¿Reactivar el plan completado?" };
        },
        { errorTo: "none" }
      );
    const first = await send(false);
    expect(first).toMatchObject({ kind: "failed", fail: "needs-confirmation", error: "¿Reactivar el plan completado?" });
    expect(h.gate.inFlight).toBe(false);
    const second = await send(true);
    expect(second.kind).toBe("ok");
    expect(calls).toEqual([false, true]);
  });

  it("un throw de red no llega al error boundary: `thrown` con el copy del hook y reportado una vez", async () => {
    const h = harness();
    const out = await runPlanWrite(
      h.run,
      async () => {
        throw new TypeError("Failed to fetch");
      },
      { errorTo: "none" }
    );
    expect(out).toEqual({ kind: "thrown", error: SAVE_COPY.network });
    expect(planWriteError(out)).toBe(SAVE_COPY.network);
    expect(h.seen.reported).toBe(1);
  });

  it("doble clic: el segundo run mientras hay uno en vuelo vuelve `silent` y no llama a la action", async () => {
    const h = harness();
    let calls = 0;
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const action = async () => {
      calls++;
      await held;
      return { ok: true as const, data: undefined };
    };
    const a = runPlanWrite(h.run, action);
    const b = await runPlanWrite(h.run, action);
    expect(b).toEqual({ kind: "silent" });
    release();
    expect((await a).kind).toBe("ok");
    expect(calls).toBe(1);
  });

  it("`null` (el usuario canceló a mitad) → silent, sin feedback", async () => {
    const h = harness();
    const out = await runPlanWrite(h.run, async () => null, { success: "no" });
    expect(out).toEqual({ kind: "silent" });
    expect(h.seen.success).toEqual([]);
  });

  it("fieldErrors del server llegan al caller (renovar los pinta por campo)", async () => {
    const h = harness();
    const out = await runPlanWrite(
      h.run,
      async () => ({ ok: false as const, error: "Revisá los datos", fieldErrors: { code: ["Muy largo"] } }),
      { errorTo: "none" }
    );
    expect(out).toMatchObject({ kind: "failed", fail: "error", fieldErrors: { code: ["Muy largo"] } });
    expect(renewErrorsOf("Revisá los datos", out.kind === "failed" ? out.fieldErrors : undefined)).toEqual({
      form: "Revisá los datos",
      code: "Muy largo",
    });
  });
});

describe("[CF5-L4] piezas puras", () => {
  it("planSaveable / planFailKind", () => {
    expect(planSaveable({ ok: true, programId: "p" } as const)).toEqual({ ok: true, data: { ok: true, programId: "p" } });
    expect(planSaveable({ ok: false, kind: "stale-preview" })).toEqual({ ok: false, error: PLAN_SAVE_COPY.stalePreview });
    expect(planFailKind({ ok: false, kind: "stale" })).toBe("stale");
    expect(planFailKind({ ok: false, kind: "otra" })).toBe("error");
    expect(planFailKind({ ok: false })).toBe("error");
  });

  it("toasts de éxito", () => {
    expect(archiveSessionDoneMessage(0)).toBe("Sesión archivada");
    expect(repriceDoneMessage(0)).toBe("Precio actualizado");
    expect(repriceDoneMessage(1)).toBe("Precio actualizado · 1 turno");
    expect(repriceDoneMessage(3)).toBe("Precio actualizado · 3 turnos");
    expect(renewErrorsOf("x", undefined)).toEqual({ form: "x" });
  });
});
