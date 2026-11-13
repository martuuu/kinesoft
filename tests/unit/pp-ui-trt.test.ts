/**
 * [PP-UI-TRT] Lógica pura de «Tratamiento» del portal (`components/portal/treatment/treatment-format.ts`): resumen del
 * plan, ejercicios del plan sin repetir, clave del detalle (sin PHI en la URL, C-PP6), rótulos de dosis y pasos.
 * Fechas con TZ=UTC: el día es el de Argentina (un 23:30 AR no es «mañana»).
 */
import { describe, it, expect } from "vitest";
import {
  dayMonth,
  exerciseChips,
  exerciseSubtitle,
  instructionSteps,
  isRecentlyShared,
  parseExerciseKey,
  planExerciseKey,
  planSummary,
  sessionExerciseRows,
  sharedExerciseRow,
  uniquePlanExercises,
} from "@/components/portal/treatment/treatment-format";
import type { PortalPlanDTO } from "@/lib/portal-types";
import type { PortalExercisesDTO } from "@/lib/portal-exercises-types";

const NOW = new Date("2026-11-12T15:00:00.000Z"); // 12:00 AR
const DAY = 86_400_000;
const at = (d: number, h = 13) => new Date(Date.UTC(2026, 10, 12 + d, h, 0)).toISOString();

function plan(sessions: { done?: boolean; bookingAt?: string | null; who?: string }[]): PortalPlanDTO {
  return {
    programId: "prog-1",
    title: "Rehabilitación de rodilla",
    totalSessions: sessions.length,
    completedSessions: sessions.filter((s) => s.done).length,
    startDate: "2026-10-26T13:00:00.000Z",
    sessions: sessions.map((s, i) => ({
      id: `s${i}`,
      index: i + 1,
      ordinal: i + 1,
      scheduledFor: s.bookingAt ?? at(i - 5),
      completedAt: s.done ? at(i - 5) : null,
      booking: s.bookingAt
        ? { scheduledFor: s.bookingAt, durationMin: 45, serviceName: "Kinesiología", practitionerName: s.who ?? "Lic. Sosa" }
        : null,
    })),
  };
}

describe("[PP-UI-TRT1] resumen del plan", () => {
  it("hechas, pips con la próxima marcada, profesional del próximo turno y próximas con turno", () => {
    const p = plan([
      { done: true, bookingAt: at(-7), who: "Lic. Viejo" },
      { done: true, bookingAt: at(-3), who: "Lic. Viejo" },
      { bookingAt: at(2), who: "Lic. Sosa" },
      { bookingAt: at(1), who: "Lic. Sosa" },
      {},
    ]);
    const s = planSummary(p, NOW);
    expect(s.done).toBe(2);
    expect(s.total).toBe(5);
    expect(s.pips).toEqual(["done", "done", "next", "todo", "todo"]);
    expect(s.practitionerName).toBe("Lic. Sosa");
    // La más cercana primero, aunque su ordinal sea mayor.
    expect(s.upcoming.map((u) => u.ordinal)).toEqual([4, 3]);
    expect(s.unscheduled).toBe(1);
  });

  it("sin turno futuro: el profesional del último turno; sin turnos: null", () => {
    expect(planSummary(plan([{ done: true, bookingAt: at(-2), who: "Lic. Paz" }, {}]), NOW).practitionerName).toBe("Lic. Paz");
    expect(planSummary(plan([{}, {}]), NOW).practitionerName).toBeNull();
  });

  it("más de 20 sesiones: sin pips (va la barra)", () => {
    const p = plan(Array.from({ length: 24 }, () => ({})));
    expect(planSummary(p, NOW).pips).toEqual([]);
  });

  it("un turno ya pasado y sin marcar hecho no cuenta como próximo", () => {
    const s = planSummary(plan([{ bookingAt: at(-1) }]), NOW);
    expect(s.upcoming).toEqual([]);
    expect(s.unscheduled).toBe(0);
  });
});

const ex = (name: string, sets = 3, reps = 12) => ({ name, sets, reps, durationSeconds: null, instructions: null, media: null, gallery: [] });

describe("[PP-UI-TRT2] ejercicios del plan sin repetir", () => {
  const data: PortalExercisesDTO = {
    programTitle: "Rodilla",
    totalSessions: 3,
    sessions: [
      { index: 1, ordinal: 1, date: at(-3), exercises: [ex("Puente", 2, 10), ex("Plancha")] },
      { index: 2, ordinal: 2, date: at(2), exercises: [ex("Puente", 3, 12), ex("Sentadilla")] },
      { index: 3, ordinal: 3, date: at(5), exercises: [ex("Puente", 4, 15)] },
    ],
  };

  it("cada ejercicio una vez, en orden de aparición, con la indicación de la primera sesión de hoy en adelante", () => {
    const rows = uniquePlanExercises(data, NOW);
    expect(rows.map((r) => r.name)).toEqual(["Puente", "Plancha", "Sentadilla"]);
    expect(rows[0]).toMatchObject({ sets: 3, reps: 12, key: "plan-2-0" });
    // «Plancha» solo estaba en una sesión pasada: queda esa.
    expect(rows[1].key).toBe("plan-1-1");
  });

  it("con todas las sesiones pasadas: la última", () => {
    const rows = uniquePlanExercises(data, new Date(NOW.getTime() + 30 * DAY));
    expect(rows[0]).toMatchObject({ sets: 4, reps: 15, key: "plan-3-0" });
  });

  it("null → []", () => {
    expect(uniquePlanExercises(null, NOW)).toEqual([]);
  });

  it("filas de una sesión: la clave es index de la sesión + posición", () => {
    expect(sessionExerciseRows(data!.sessions[1]).map((r) => r.key)).toEqual(["plan-2-0", "plan-2-1"]);
  });
});

describe("[PP-UI-TRT3] clave del detalle (C-PP6: sin PHI en la URL)", () => {
  it("ida y vuelta para el plan y para un compartido", () => {
    expect(parseExerciseKey(planExerciseKey(7, 2))).toEqual({ kind: "plan", sessionIndex: 7, position: 2 });
    expect(parseExerciseKey("clz9x8y7w6v5u4t3s2r1")).toEqual({ kind: "shared", id: "clz9x8y7w6v5u4t3s2r1" });
  });

  it("rechaza lo que no es una clave (nombres, rutas, vacío)", () => {
    for (const bad of ["", "Puente de glúteos", "../x", "plan-1", "plan-a-b", "PLAN-1-2", "a/b", 7, null, undefined]) {
      expect(parseExerciseKey(bad), String(bad)).toBeNull();
    }
  });

  it("la clave del compartido es su id (no el del ejercicio ni el nombre)", () => {
    const row = sharedExerciseRow({
      id: "share123abc",
      name: "Movilidad de tobillo",
      sets: 2,
      reps: 15,
      durationSeconds: null,
      frequency: "antes de caminar",
      instructions: null,
      media: { kind: "image", url: "https://x/y.png" },
      weightGrams: null,
      restSeconds: null,
      gallery: [],
      sharedAt: at(-1),
    });
    expect(row.key).toBe("share123abc");
    expect(row.key).not.toContain("tobillo");
  });
});

describe("[PP-UI-TRT4] rótulos", () => {
  it("subtítulo de la fila como el prototipo", () => {
    expect(exerciseSubtitle({ sets: 3, reps: 12, durationSeconds: null, frequency: "Todos los días", media: null })).toBe(
      "3 series × 12 · todos los días",
    );
    expect(exerciseSubtitle({ sets: 3, reps: null, durationSeconds: 30, frequency: null, media: { kind: "video", url: "u" } })).toBe(
      "3 series × 30 segundos · video",
    );
    expect(exerciseSubtitle({ sets: 2, reps: 15, durationSeconds: null, frequency: "antes de caminar", media: { kind: "image", url: "u" } })).toBe(
      "2 series × 15 · antes de caminar · imagen",
    );
    expect(exerciseSubtitle({ sets: null, reps: 10, durationSeconds: null, frequency: null, media: null })).toBe("10 repeticiones");
    expect(exerciseSubtitle({ sets: null, reps: null, durationSeconds: null, frequency: null, media: null })).toBe("");
  });

  it("chips del detalle: el tiempo manda sobre las repeticiones; singulares", () => {
    expect(exerciseChips({ sets: 3, reps: 12, durationSeconds: null, frequency: "todos los días" })).toEqual([
      "3 series",
      "12 repeticiones",
      "Todos los días",
    ]);
    expect(exerciseChips({ sets: 1, reps: 1, durationSeconds: 90, frequency: null })).toEqual(["1 serie", "1 min 30 s"]);
    expect(exerciseChips({ sets: null, reps: 1, durationSeconds: 60, frequency: null })).toEqual(["1 minuto"]);
  });

  it("pasos de «Cómo se hace»: una línea por paso, sin numeración ni viñetas", () => {
    expect(instructionSteps("1. Acostate boca arriba.\n2) Subí la cadera.\n\n- Bajá despacio.")).toEqual([
      "Acostate boca arriba.",
      "Subí la cadera.",
      "Bajá despacio.",
    ]);
    expect(instructionSteps("Un solo renglón.")).toEqual(["Un solo renglón."]);
    expect(instructionSteps(null)).toEqual([]);
  });

  it("día AR (TZ=UTC): 23:30 AR del 11 es el 11, no el 12", () => {
    expect(dayMonth("2026-11-12T02:30:00.000Z", NOW)).toBe("11 de noviembre");
    expect(dayMonth("2025-10-26T13:00:00.000Z", NOW)).toBe("26 de octubre de 2025");
  });

  it("«Nuevo» solo los últimos 7 días", () => {
    expect(isRecentlyShared(new Date(NOW.getTime() - 2 * DAY).toISOString(), NOW)).toBe(true);
    expect(isRecentlyShared(new Date(NOW.getTime() - 8 * DAY).toISOString(), NOW)).toBe(false);
  });
});
