import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * [CF5-P1] (§32, diseño UX §0 «Stale-UI bug 1», pedido de Martin) · en la ficha, cambiar el estado o borrar un turno
 * desde «Turnos» no actualizaba planes ni saldos: la vista solo parchaba la fila y el perfil guarda planes y saldos en
 * una copia de estado que la revalidación no toca.
 *
 * vitest corre React estable sin clics: se compone la lógica real que corre en prod (`runSave` del núcleo,
 * `retryWithForce` de la agenda y `statusChangeSaveable` / `settleTurnoMutation` de la vista) con la action
 * reemplazada por un doble (es la red). El cableado (vista → `onChanged`, perfil → `reloadPlans`) se afirma en el
 * fuente, como los guards de first load.
 */
import { createSaveGate, runSave, type SaveEffects, type SaveOutcome, type Saveable } from "@/lib/save-action-core";
import { retryWithForce } from "@/components/agenda/booking-drawer/force-outcome";
import {
  TURNO_STATUS_ERROR_TITLE,
  settleTurnoMutation,
  statusChangeSaveable,
  turnoStatusToast,
  type StatusChangeData,
} from "@/components/patients/profile/views/turnos-view-logic";

function fx() {
  const calls = { success: [] as Array<[string, unknown]>, error: [] as Array<[string, unknown]> };
  const effects: SaveEffects = {
    toast: { success: (t, o) => calls.success.push([t, o]), error: (t, o) => calls.error.push([t, o]) },
    setInline: () => {},
    report: () => {},
  };
  return { calls, effects };
}

type StatusResult =
  | { ok: true; data: { id: string; updatedAt: string }; notice?: string | null }
  | { ok: false; error: string; code?: string };

/** Lo mismo que hace `TurnosView.setStatus`: run(retryWithForce → statusChangeSaveable) y después settle. */
async function statusChange(server: () => Promise<StatusResult>, ask: () => Promise<boolean> = async () => true) {
  const { calls, effects } = fx();
  const log: string[] = [];
  // CF5-ZF6 FR-5: el optimismo va ANTES del `run` (adentro de `fn` quedaba retenido por la transition).
  log.push("optimistic");
  const outcome: SaveOutcome<StatusChangeData> = await runSave(
    createSaveGate(),
    async () => {
      const out = await retryWithForce(() => server() as never, ask, "reactivate");
      return statusChangeSaveable(out as never);
    },
    { key: "status:b1", success: (d: StatusChangeData) => turnoStatusToast("CANCELLED", d), errorTitle: TURNO_STATUS_ERROR_TITLE },
    effects
  );
  settleTurnoMutation(outcome, {
    commit: () => log.push("commit"),
    rollback: () => log.push("rollback"),
    onChanged: () => log.push("reloadPlans"),
  });
  return { outcome, log, calls };
}

async function remove(server: () => Promise<Saveable<undefined>>) {
  const { calls, effects } = fx();
  const log: string[] = [];
  log.push("drop");
  const outcome = await runSave(
    createSaveGate(),
    () => server(),
    // BC4 (ZF2): «Eliminar» pasó a «Archivar» (C-ARC10); `TURNO_DELETE_COPY` ya no existe. Mismos textos que el perfil.
    { key: "archive:b1", success: "Movido a Archivados.", errorTitle: "No pudimos archivar el turno" },
    effects
  );
  settleTurnoMutation(outcome, {
    rollback: () => log.push("restore"),
    onChanged: () => log.push("reloadPlans"),
  });
  return { outcome, log, calls };
}

describe("[CF5-P1] Turnos del perfil: planes y saldos se recargan después de un cambio exitoso", () => {
  it("cambio de estado ok → versión nueva en la fila, recarga planes y saldos, toast de la agenda", async () => {
    const r = await statusChange(async () => ({ ok: true, data: { id: "b1", updatedAt: "2026-11-10T12:00:00.000Z" } }));
    expect(r.outcome.kind).toBe("ok");
    expect(r.log).toEqual(["optimistic", "commit", "reloadPlans"]);
    expect(r.calls.success.map(([t]) => t)).toEqual(["Turno cancelado"]);
  });

  it("cambio de estado rechazado → la fila vuelve, NO recarga, toast de error", async () => {
    const r = await statusChange(async () => ({ ok: false, error: "El turno cambió en otra sesión." }));
    expect(r.outcome.kind).toBe("rejected");
    expect(r.log).toEqual(["optimistic", "rollback"]);
    expect(r.calls.error).toEqual([[TURNO_STATUS_ERROR_TITLE, { description: "El turno cambió en otra sesión.", id: "save-error:status:b1" }]]);
  });

  it("la red tira → la fila vuelve y NO recarga (y no llega al error boundary)", async () => {
    const r = await statusChange(async () => {
      throw new TypeError("Failed to fetch");
    });
    expect(r.outcome.kind).toBe("thrown");
    expect(r.log).toEqual(["optimistic", "rollback"]);
  });

  it("confirm de sobreturno cancelado → la fila vuelve, sin recarga ni toast", async () => {
    const r = await statusChange(
      async () => ({ ok: false, error: "Fuera de horario", outOfHours: { practitionerName: "Ana" } }) as never,
      async () => false
    );
    expect(r.outcome.kind).toBe("cancelled");
    expect(r.log).toEqual(["optimistic", "rollback"]);
    expect(r.calls.success).toEqual([]);
    expect(r.calls.error).toEqual([]);
  });

  it("archivado ok → recarga planes y saldos; rechazado → restaura la fila y NO recarga", async () => {
    const ok = await remove(async () => ({ ok: true, data: undefined }));
    expect(ok.log).toEqual(["drop", "reloadPlans"]);
    expect(ok.calls.success.map(([t]) => t)).toEqual(["Movido a Archivados."]);
    const bad = await remove(async () => ({ ok: false, error: "El turno tiene un cobro registrado." }));
    expect(bad.log).toEqual(["drop", "restore"]);
    expect(bad.calls.error.map(([t]) => t)).toEqual(["No pudimos archivar el turno"]);
  });

  it("skipped (otra escritura en vuelo) → rollback y NO recarga (CF5-ZF6 FR-5: el parche ya se aplicó antes del `run`)", () => {
    const log: string[] = [];
    settleTurnoMutation({ kind: "skipped" }, { rollback: () => log.push("rollback"), onChanged: () => log.push("reload") });
    expect(log).toEqual(["rollback"]);
  });

  it("cableado: la vista llama a `onChanged` vía settle y el perfil completo le pasa `reloadPlans`", () => {
    const view = readFileSync("components/patients/profile/views/turnos-view.tsx", "utf8");
    expect(view.match(/settleTurnoMutation\(outcome, \{[\s\S]*?onChanged,\s*\}\)/g)?.length).toBe(2);
    const profile = readFileSync("components/patients/patient-profile.tsx", "utf8");
    const full = profile.slice(profile.indexOf("<TurnosView"), profile.indexOf("/>", profile.indexOf("<TurnosView")));
    expect(full).toContain("onChanged={() => void reloadPlans()}");
  });
});
