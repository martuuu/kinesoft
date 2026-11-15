/**
 * [P3-S20] Seguimiento (C13): bucket "Sin turno" con "Agendar", "Sin
 * evolución" → "Cargar evolución", banner de alta (D22) y "Sesión n de N" por
 * ORDINAL (M13), nunca por `index`.
 *
 * Render estático (`renderToStaticMarkup`, sin jsdom): se mockean solo las
 * server actions (red) y `next/navigation`; los componentes son los reales.
 * Fechas en UTC con el offset AR explícito: da lo mismo con TZ=UTC y TZ=AR.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
}));
// El modal "Agendar" es lazy (`next/dynamic`, gate de bundle P3.Z): sin el
// runtime de Next no se resuelve el import, así que el stub expone las props
// con las que se lo montaría. Se mockea el framework, no el modal.
vi.mock("next/dynamic", () => ({
  default: () => (p: { open?: boolean; sessionLabel?: string }) =>
    React.createElement("div", { "data-lazy-schedule-open": String(!!p.open), "data-label": p.sessionLabel ?? "" }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("@/lib/sessions", () => ({
  addSessionExercise: async () => ({ ok: true, data: undefined }),
  completeSessionFromSeguimiento: async () => ({ ok: true, data: { alreadyCompleted: false, programCompleted: false } }),
  loadSessionEvolution: async () => ({ ok: true, data: { loaded: true } }),
  removeSessionExercise: async () => ({ ok: true, data: undefined }),
  reorderSessionExercises: async () => ({ ok: true, data: undefined }),
  updateSessionExercise: async () => ({ ok: true, data: undefined }),
  updateSessionMeta: async () => ({ ok: true, data: undefined }),
}));
vi.mock("@/lib/plans-adopt", () => ({
  previewGeneratePlanBookings: async () => ({ ok: false, error: "x" }),
  generatePlanBookings: async () => ({ ok: false, error: "x" }),
}));
vi.mock("@/lib/exercises", () => ({ listExercises: async () => [] }));
// EV2-3c: el detalle monta el editor de fichas (`FichaDrawer` desde FC-3h), que importa las actions de fichas (red).
vi.mock("@/lib/clinical-notes", () => ({
  createClinicalNote: async () => ({ ok: false, error: "x" }),
  editClinicalNote: async () => ({ ok: false, error: "x" }),
  amendClinicalNote: async () => ({ ok: false, error: "x" }),
  voidClinicalNote: async () => ({ ok: false, error: "x" }),
}));

import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { SeguimientoLanding } from "@/components/seguimiento/seguimiento-landing";
import { SessionDetail, sessionNoteEditorMode, urlWithoutAgendarParam, type SessionDTO } from "@/components/seguimiento/session-detail";
import {
  SEGUIMIENTO_COPY,
  dischargeCopy,
  isSessionWithoutEvolution,
  landingLenses,
  scheduleOutcome,
  sessionCounterLabel,
  sessionHeading,
  sessionHref,
  sortByOrdinal,
  sessionClinicalNoteAction,
  splitOverdueGroups,
  type SessionClinicalNote,
} from "@/components/seguimiento/seguimiento-model";
import type { OpenSessionBuckets, OpenSessionRow } from "@/lib/sessions-types";
import type { PlanPreview } from "@/lib/plans-types";

const html = (el: ReactElement) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>{el}</ConfirmProvider>
    </ToastProvider>
  );

const row = (over: Partial<OpenSessionRow> & { id: string }): OpenSessionRow => ({
  index: 7,
  scheduledFor: new Date("2026-10-06T12:00:00.000Z"),
  completedAt: null,
  pendingConfirmation: false, // CZ-HC (ZB-21): campo obligatorio; los casos que lo prenden lo pisan
  patientId: "pat1",
  patientName: "Ana Pérez",
  programTitle: "Lumbalgia",
  totalSessions: 12,
  exerciseCount: 0,
  doneCount: 0,
  ordinal: 3,
  totalLive: 10,
  ...over,
});

const EMPTY = { rows: [], total: 0 };
const buckets = (over: Partial<OpenSessionBuckets> = {}): OpenSessionBuckets => ({
  overdue: EMPTY,
  today: EMPTY,
  upcoming: EMPTY,
  recent: EMPTY,
  ...over,
});

// ─── Modelo puro ─────────────────────────────────────────────────────────────

describe("[P3-S20] modelo de Seguimiento", () => {
  it("'Sesión n de N' sale del ordinal y totalLive; sin ordinal = archivada", () => {
    expect(sessionCounterLabel(3, 10)).toBe("Sesión 3 de 10");
    expect(sessionCounterLabel(null, 10)).toBe("Sesión archivada");
    expect(sessionCounterLabel(undefined, undefined)).toBe("Sesión archivada");
  });

  it("una sesión a medida suma su Session.title", () => {
    expect(sessionHeading({ ordinal: 4, totalLive: 10, title: "Evaluación final" })).toBe(
      "Sesión 4 de 10 · Evaluación final"
    );
    expect(sessionHeading({ ordinal: 4, totalLive: 10, title: "  " })).toBe("Sesión 4 de 10");
    expect(sessionHeading({ ordinal: 4, totalLive: 10, title: null })).toBe("Sesión 4 de 10");
  });

  it("[EV2-Z M1] hint de «Sin ficha» literal (cuenta la ficha de HC y el registro de la sesión)", () => {
    expect(SEGUIMIENTO_COPY.sinEvolucionHint).toBe(
      "Realizadas en los últimos 14 días sin ficha ni registro de la sesión (anotaciones, RPE o ejercicios)."
    );
    const s = row({ id: "ev1", completedAt: new Date("2026-10-05T13:00:00.000Z") });
    const out = html(
      <SeguimientoLanding buckets={buckets({ recent: { rows: [s], total: 1 }, realizadasSinEvolucion: { rows: [s], total: 1 } })} plansEnabled />
    );
    expect(out).toContain("sin ficha ni registro de la sesión (anotaciones, RPE o ejercicios).");
  });

  it("copy de alta literal C13", () => {
    expect(dischargeCopy(10)).toBe("Completó las 10 sesiones. ¿Le das el alta?");
    expect(dischargeCopy(1)).toBe("Completó la sesión. ¿Le das el alta?");
  });

  it("sin evolución = realizada, sin meta y con todos los ejercicios PENDING", () => {
    const base = { completedAt: new Date(), notes: null, rpe: null, paInPre: null, paInPost: null, exercises: [] };
    expect(isSessionWithoutEvolution(base)).toBe(true);
    expect(isSessionWithoutEvolution({ ...base, completedAt: null })).toBe(false);
    expect(isSessionWithoutEvolution({ ...base, notes: "bien" })).toBe(false);
    expect(isSessionWithoutEvolution({ ...base, paInPost: 0 })).toBe(false);
    expect(isSessionWithoutEvolution({ ...base, exercises: [{ status: "PENDING" }] })).toBe(true);
    expect(isSessionWithoutEvolution({ ...base, exercises: [{ status: "DONE" }] })).toBe(false);
  });

  it("el riel se ordena por fecha con empate por index (= ordinal), no por index", () => {
    const s = sortByOrdinal([
      { id: "a", index: 1, scheduledFor: new Date("2026-10-09T12:00:00Z") },
      { id: "b", index: 5, scheduledFor: new Date("2026-10-06T12:00:00Z") },
      { id: "c", index: 3, scheduledFor: new Date("2026-10-06T12:00:00Z") },
    ]);
    expect(s.map((x) => x.id)).toEqual(["c", "b", "a"]);
  });

  it("los lentes marcan ids de sin turno / sin evolución", () => {
    const l = landingLenses({
      sinTurno: { rows: [row({ id: "s1" })], total: 1 },
      realizadasSinEvolucion: { rows: [row({ id: "s2" })], total: 1 },
    });
    expect(l.sinTurno.has("s1")).toBe(true);
    expect(l.sinEvolucion.has("s2")).toBe(true);
    expect(landingLenses({}).sinTurno.size).toBe(0);
  });

  it("href del detalle con y sin ?agendar=1", () => {
    expect(sessionHref("ses1")).toBe("/seguimiento/ses1");
    expect(sessionHref("ses1", { agendar: true })).toBe("/seguimiento/ses1?agendar=1");
  });

  it("resultado de generatePlanBookings → estado del modal", () => {
    const preview = { rows: [], stateToken: "t" } as unknown as PlanPreview;
    expect(scheduleOutcome({ ok: true, data: { createdBookings: 1, adoptedBookings: 0 } })).toEqual({
      kind: "done",
      message: "Turno agendado.",
    });
    expect(scheduleOutcome({ ok: true, data: { createdBookings: 1, adoptedBookings: 0 }, notice: "cobro previo" })).toMatchObject({
      notice: "cobro previo",
    });
    expect(scheduleOutcome({ ok: false, kind: "stale-preview", preview })).toMatchObject({ kind: "stale", preview });
    expect(scheduleOutcome({ ok: false, kind: "stale", error: "x" })).toMatchObject({ kind: "stale", preview: null });
    expect(scheduleOutcome({ ok: false, error: "No tenés permiso." })).toEqual({ kind: "error", message: "No tenés permiso." });
  });
});

// ─── Landing ─────────────────────────────────────────────────────────────────

describe("[P3-S20] landing de Seguimiento", () => {
  it("muestra el ordinal, nunca el index crudo", () => {
    const out = html(<SeguimientoLanding buckets={buckets({ today: { rows: [row({ id: "s1" })], total: 1 } })} plansEnabled />);
    expect(out).toContain("Sesión 3 de 10");
    expect(out).not.toContain("Sesión 7");
    expect(out).not.toContain("7 / 12");
  });

  it("bucket 'Sin turno' con 'Agendar' que abre el detalle con ?agendar=1", () => {
    const s = row({ id: "sinT1" });
    const out = html(
      <SeguimientoLanding
        buckets={buckets({ upcoming: { rows: [s], total: 1 }, sinTurno: { rows: [s], total: 1 } })}
        plansEnabled
      />
    );
    expect(out).toContain(">Sin turno<");
    expect(out).toContain('href="/seguimiento/sinT1?agendar=1"');
    expect(out).toContain(">Agendar<");
  });

  it("sin el módulo planes no se ofrece 'Agendar'", () => {
    const s = row({ id: "sinT1" });
    const out = html(<SeguimientoLanding buckets={buckets({ sinTurno: { rows: [s], total: 1 } })} plansEnabled={false} />);
    expect(out).not.toContain("?agendar=1");
    expect(out).not.toContain(">Agendar<");
  });

  it("[EV2-3c] 'Sin evolución': tag en Realizadas y 'Registrar sesión' (EV2-D19, antes 'Cargar evolución')", () => {
    const s = row({ id: "ev1", completedAt: new Date("2026-10-05T13:00:00.000Z") });
    const out = html(
      <SeguimientoLanding
        buckets={buckets({ recent: { rows: [s], total: 1 }, realizadasSinEvolucion: { rows: [s], total: 1 } })}
        plansEnabled
      />
    );
    expect(out).toContain(">Sin ficha<");
    expect(out).toContain(">Registrar sesión<");
    expect(out).not.toContain("Cargar ficha");
    // La realizada sin evolución no dice "Hecho".
    expect(out).not.toContain("Hecho");
  });

  it("banner de alta (D22) con link a la tab Planes del plan", () => {
    const out = html(
      <SeguimientoLanding
        buckets={buckets({
          suggestDischarge: {
            rows: [
              {
                programId: "prog1",
                patientId: "pat1",
                patientName: "Ana Pérez",
                programTitle: "Lumbalgia",
                discipline: "KINESIOLOGY",
                totalLive: 10,
                lastCompletedAt: new Date("2026-10-05T13:00:00.000Z"),
              },
            ],
            total: 1,
          },
        })}
        plansEnabled
      />
    );
    expect(out).toContain("Completó las 10 sesiones. ¿Le das el alta?");
    expect(out).toMatch(/href="\/pacientes\/pat1\?tab=planes(&amp;|&)programa=prog1"/);
  });

  it("buckets nuevos vacíos o ausentes no agregan secciones", () => {
    const out = html(<SeguimientoLanding buckets={buckets()} plansEnabled />);
    expect(out).not.toContain(">Sin turno<");
    expect(out).not.toContain(">Sin ficha<");
    expect(out).not.toContain("¿Le das el alta?");
  });
});

// ─── Detalle ─────────────────────────────────────────────────────────────────

function detail(over: Record<string, unknown> = {}, program: Record<string, unknown> = {}): SessionDTO {
  return {
    id: "ses3",
    programId: "prog1",
    practitionerId: "pr1",
    index: 7,
    scheduledFor: new Date("2026-10-06T12:00:00.000Z"),
    completedAt: null,
    notes: null,
    rpe: null,
    paInPre: null,
    paInPost: null,
    title: null,
    priceCents: null,
    archivedAt: null,
    updatedAt: new Date("2026-10-01T12:00:00.000Z"),
    ordinal: 3,
    totalLive: 10,
    // BC2 (C-HCR6): `getSessionDetail` trae qué de lo clínico ve y escribe quien mira; acá, el equipo del plan.
    clinical: { visible: true, writable: true, pendingConfirmation: false, canConfirm: false },
    exercises: [],
    program: {
      id: "prog1",
      patientId: "pat1",
      title: "Lumbalgia",
      discipline: "KINESIOLOGY",
      totalSessions: 12,
      patient: { id: "pat1", firstName: "Ana", lastName: "Pérez" },
      case: null,
      sessions: [
        { id: "ses3", index: 7, scheduledFor: new Date("2026-10-06T12:00:00.000Z"), completedAt: null, paInPre: null, paInPost: null },
      ],
      ...program,
    },
    ...over,
  } as unknown as SessionDTO;
}

describe("[P3-S20] detalle de sesión", () => {
  it("encabezado con 'Sesión n de N' (ordinal) y el título de la sesión a medida", () => {
    const out = html(<SessionDetail session={detail({ title: "Evaluación final" })} scheduledLabel="mar 06/10 09:00" />);
    expect(out).toContain("Sesión 3 de 10 · Evaluación final");
    expect(out).not.toContain("Sesión 7");
  });

  it("'Agendar' solo si la página dice que se puede (sin turno + plans.schedule)", () => {
    expect(html(<SessionDetail session={detail()} scheduledLabel="x" canSchedule />)).toContain(">Agendar<");
    expect(html(<SessionDetail session={detail()} scheduledLabel="x" />)).not.toContain(">Agendar<");
  });

  it("?agendar=1 abre el modal de agendar", () => {
    const out = html(<SessionDetail session={detail()} scheduledLabel="x" canSchedule autoOpenSchedule />);
    expect(out).toContain('data-lazy-schedule-open="true"');
    // Control: sin el param se monta cerrado.
    expect(html(<SessionDetail session={detail()} scheduledLabel="x" canSchedule />)).toContain('data-lazy-schedule-open="false"');
  });

  // P3.Z (F3b): el param quedaba en la URL → recargar, volver atrás o compartir
  // el link reabría el modal. Al montar se reemplaza la URL sin el param
  // (`history.replaceState`); el cálculo de la URL nueva es puro y va acá.
  it("[P3-Z-F3b] la URL sin ?agendar=1 conserva el resto (o null si no hay nada que limpiar)", () => {
    expect(urlWithoutAgendarParam("https://app.test/seguimiento/s1?agendar=1")).toBe("/seguimiento/s1");
    expect(urlWithoutAgendarParam("https://app.test/seguimiento/s1?x=2&agendar=1#n")).toBe("/seguimiento/s1?x=2#n");
    expect(urlWithoutAgendarParam("https://app.test/seguimiento/s1?x=2")).toBeNull();
    expect(urlWithoutAgendarParam("https://app.test/seguimiento/s1")).toBeNull();
  });

  it("[EV2-3c] realizada sin evolución → tag 'Sin evolución' y botón 'Registrar sesión' (EV2-D19)", () => {
    const out = html(
      <SessionDetail session={detail({ completedAt: new Date("2026-10-06T13:00:00.000Z") })} scheduledLabel="x" canSchedule />
    );
    expect(out).toContain(">Sin ficha<");
    expect(out).toContain("Registrar sesión");
    // Sin `clinicalNote` (la página no la pasó: sin turno / sin acceso) no hay evolución de HC.
    expect(out).not.toContain("Cargar ficha");
    expect(out).not.toContain("Guardar anotaciones");
    // Realizada: no se agenda ni se cierra.
    expect(out).not.toContain(">Agendar<");
    expect(out).not.toContain("Cerrar sesión");
  });

  it("realizada con evolución → sin 'Cargar evolución'", () => {
    const out = html(
      <SessionDetail
        session={detail({ completedAt: new Date("2026-10-06T13:00:00.000Z"), notes: "Respondió bien" })}
        scheduledLabel="x"
      />
    );
    expect(out).not.toContain("Registrar sesión");
    expect(out).not.toContain(">Sin ficha<");
  });
});

describe("[EV2-3c] Seguimiento: evolución de HC del turno de la sesión (EV2-D19)", () => {
  const done = { completedAt: new Date("2026-10-06T13:00:00.000Z") };
  const note = (over: Partial<SessionClinicalNote> = {}): SessionClinicalNote => ({
    patientId: "pat1",
    booking: { id: "bk1", scheduledFor: "2026-10-06T12:00:00.000Z", serviceName: "Kinesiología" },
    canCreate: true,
    hasLiveNote: false,
    ...over,
  });

  it("profesional con escritura (canCreate): 'Cargar evolución' además de 'Registrar sesión'", () => {
    const out = html(<SessionDetail session={detail(done)} scheduledLabel="x" clinicalNote={note()} />);
    expect(out).toContain(">Cargar ficha<");
    expect(out).toContain("Registrar sesión");
    expect(out).toContain(">Sin ficha<");
  });

  it("también en una sesión todavía no realizada (el turno puede estar en curso)", () => {
    const out = html(<SessionDetail session={detail()} scheduledLabel="x" clinicalNote={note()} />);
    expect(out).toContain(">Cargar ficha<");
    expect(out).toContain("Cerrar sesión");
  });

  it("sin escritura (canCreate false, sin nota): ni botón ni link", () => {
    const out = html(<SessionDetail session={detail(done)} scheduledLabel="x" clinicalNote={note({ canCreate: false })} />);
    expect(out).not.toContain("Cargar ficha");
    expect(out).not.toContain("Ver ficha");
  });

  it("con evolución viva: 'Ver evolución' al perfil con ?turno= y la sesión deja de estar 'Sin evolución' (EV2-D18)", () => {
    const out = html(
      <SessionDetail session={detail(done)} scheduledLabel="x" clinicalNote={note({ canCreate: false, hasLiveNote: true })} />
    );
    expect(out).toContain('href="/pacientes/pat1?tab=evoluciones&amp;turno=bk1"');
    expect(out).toContain(">Ver ficha<");
    expect(out).not.toContain(">Cargar ficha<");
    expect(out).not.toContain(">Sin ficha<");
    // EV2-Z A2: la evolución de HC NO bloquea registrar la sesión del plan (EVA, ejercicios): sigue «Registrar sesión».
    expect(out).toContain("Registrar sesión");
    expect(out).not.toContain("Guardar anotaciones");
    expect(out).not.toMatch(/<textarea[^>]*disabled/);
  });

  it("[EV2-Z A2] con HC y la sesión ya registrada: «Guardar anotaciones», sin «Registrar sesión» ni tag", () => {
    const out = html(
      <SessionDetail
        session={detail({ ...done, notes: "Respondió bien" })}
        scheduledLabel="x"
        clinicalNote={note({ canCreate: false, hasLiveNote: true })}
      />
    );
    expect(out).not.toContain("Registrar sesión");
    // CF5-H: es el botón de «Guardar anotaciones» (`SaveButton`); sin cambios en el borrador dice «Sin cambios».
    expect(out).toMatch(/data-testid="session-notes-save"[^>]*>Sin cambios</);
    expect(out).not.toContain(">Sin ficha<");
  });

  it("[EV2-Z A1] el editor de la evolución recibe el nombre del paciente («Apellido, Nombre») y el turno", () => {
    // [PF1.2] El editor es dinámico y se monta al primer «Cargar evolución»: el `mode` se fija en el helper que usa
    // SessionDetail, y el HTML inicial ya no trae el editor (ni su chunk).
    const mode = sessionNoteEditorMode(detail(done), note());
    expect(mode).toMatchObject({ type: "create", patientName: "Pérez, Ana", fixedBooking: { id: "bk1" } });
    const out = html(<SessionDetail session={detail(done)} scheduledLabel="x" clinicalNote={note()} />);
    expect(out).toContain(">Cargar ficha<");
    expect(out).not.toContain("data-editor-mode");
  });

  it("[EV2-Z M2] el encabezado envuelve y «Cargar/Ver evolución» van en su propia fila, después de las acciones", () => {
    const open = html(<SessionDetail session={detail()} scheduledLabel="x" canSchedule clinicalNote={note()} />);
    expect(open).toMatch(/<div class="k-glass[^"]*"[^>]*flex-wrap:wrap/);
    const row = open.indexOf("data-session-note-action");
    expect(row).toBeGreaterThan(open.indexOf("Cerrar sesión"));
    expect(open.slice(row, row + 400)).toMatch(/flex-basis:100%[\s\S]*>Cargar ficha</);
    const viewed = html(<SessionDetail session={detail(done)} scheduledLabel="x" clinicalNote={note({ hasLiveNote: true })} />);
    const r2 = viewed.indexOf("data-session-note-action");
    expect(r2).toBeGreaterThan(viewed.indexOf("Realizada"));
    expect(viewed.slice(r2, r2 + 500)).toContain(">Ver ficha<");
    // Sin evolución de HC que ofrecer no queda una fila vacía.
    expect(html(<SessionDetail session={detail(done)} scheduledLabel="x" />)).not.toContain("data-session-note-action");
  });

  it("modelo: sessionClinicalNoteAction e isSessionWithoutEvolution con HC", () => {
    expect(sessionClinicalNoteAction(null)).toBeNull();
    expect(sessionClinicalNoteAction(note())).toEqual({ kind: "create" });
    expect(sessionClinicalNoteAction(note({ canCreate: false }))).toBeNull();
    expect(sessionClinicalNoteAction(note({ hasLiveNote: true, canCreate: false }))).toEqual({
      kind: "view",
      href: "/pacientes/pat1?tab=evoluciones&turno=bk1",
    });
    const probe = { completedAt: "2026-10-06T13:00:00.000Z", notes: null, rpe: null, paInPre: null, paInPost: null, exercises: [] };
    expect(isSessionWithoutEvolution(probe)).toBe(true);
    expect(isSessionWithoutEvolution(probe, { hasClinicalNote: true })).toBe(false);
  });
});

// ─── PF1.2 · C8 (VX0-b) ──────────────────────────────────────────────────────

describe("[PF1.2] Seguimiento: Hoy primero y vencidas compactas por paciente (C8)", () => {
  const overdueRows = [
    row({ id: "o1", patientId: "a", patientName: "Ana Pérez" }),
    row({ id: "o2", patientId: "b", patientName: "Bruno Díaz" }),
    row({ id: "o3", patientId: "a", patientName: "Ana Pérez" }),
    row({ id: "o4", patientId: "c", patientName: "Carla Gómez" }),
    row({ id: "o5", patientId: "c", patientName: "Carla Gómez" }),
    row({ id: "o6", patientId: "c", patientName: "Carla Gómez" }),
    row({ id: "o7", patientId: "d", patientName: "Diego Ruiz" }),
    row({ id: "o8", patientId: "e", patientName: "Eva Sosa" }),
  ];

  it("agrupa por paciente en el orden de llegada y no parte grupos al colapsar a 6", () => {
    const { visible, hidden, hiddenRows } = splitOverdueGroups(overdueRows);
    expect(visible.map((g) => [g.patientId, g.rows.map((r) => r.id)])).toEqual([
      ["a", ["o1", "o3"]],
      ["b", ["o2"]],
      ["c", ["o4", "o5", "o6"]],
    ]);
    expect(hidden.map((g) => g.patientId)).toEqual(["d", "e"]);
    expect(hiddenRows).toBe(2);
    // El primer grupo se ve aunque solo él pase el límite (la sección nunca queda vacía).
    expect(splitOverdueGroups(overdueRows, 1).visible.map((g) => g.patientId)).toEqual(["a"]);
  });

  it("Hoy va antes que Vencidas; vencidas con «Ver todas (N)» y sin el tag «Sin cerrar» repetido", () => {
    const out = html(
      <SeguimientoLanding
        buckets={buckets({
          today: { rows: [row({ id: "t1", patientName: "Tomás Hoy" })], total: 1 },
          overdue: { rows: overdueRows, total: overdueRows.length },
        })}
        plansEnabled
      />
    );
    expect(out.indexOf('id="seg-hoy"')).toBeGreaterThan(-1);
    expect(out.indexOf('id="seg-hoy"')).toBeLessThan(out.indexOf('id="seg-vencidas"'));
    expect(out).toContain("<details");
    expect(out).toContain(">Ver todas (8)<");
    expect(out).not.toContain(">Sin cerrar<");
    // Cada vencida es un link a su detalle; el nombre del paciente aparece una vez por grupo.
    expect(out).toContain('href="/seguimiento/o5"');
    expect(out.match(/>Carla Gómez</g)?.length).toBe(1);
  });

  it("sin ejercicios no pinta «0 / 0 ejercicios»; vacío con copy propio y un solo h1", () => {
    const out = html(<SeguimientoLanding buckets={buckets({ today: { rows: [row({ id: "s1" })], total: 1 } })} plansEnabled />);
    expect(out).not.toContain("0 / 0 ejercicios");
    expect(out).toContain("No hay sesiones próximas.");
    expect(out.match(/<h1\b/g)?.length).toBe(1);
    const withEx = html(
      <SeguimientoLanding buckets={buckets({ today: { rows: [row({ id: "s2", exerciseCount: 4, doneCount: 1 })], total: 1 } })} plansEnabled />
    );
    expect(withEx).toContain("1 / 4 ejercicios");
  });
});

describe("[PF1.2] detalle de sesión responsive a 1024 (ev2-seguimiento-detalle-1024)", () => {
  it("la grilla ya no es la fija 260/1fr/320 en línea: va por clases del CSS Module (container query)", () => {
    const out = html(<SessionDetail session={detail()} scheduledLabel="x" />);
    expect(out).not.toContain("grid-template-columns:260px 1fr 320px");
    expect(out).toMatch(/class="[^"]*detailWrap[^"]*"/);
    expect(out).toMatch(/class="[^"]*rail[^"]*"/);
    expect(out).toMatch(/class="[^"]*side[^"]*"/);
  });
});

// ─── CF-L2: la EVA sale de Seguimiento (decisión de Martin 30-oct, brief CF «L») ─────────────────────────────────
// Los datos (`Session.paInPre/paInPost`, `EvaScore`) y el contrato de las actions quedan: el cliente deja de MANDAR
// las claves de EVA (undefined = «no tocar» en `SessionMeta`), así una EVA vieja guardada no se borra al cerrar.
describe("[CF-L2] Seguimiento sin EVA", () => {
  it("[CF-L2] el detalle no pinta EVA pre/post ni la curva de dolor; RPE y anotaciones siguen", () => {
    const legacy = detail(
      { paInPre: 7, paInPost: 3 },
      {
        sessions: [
          { id: "ses2", index: 6, scheduledFor: new Date("2026-10-03T12:00:00.000Z"), completedAt: new Date("2026-10-03T13:00:00.000Z"), paInPre: 8, paInPost: 5 },
          { id: "ses3", index: 7, scheduledFor: new Date("2026-10-06T12:00:00.000Z"), completedAt: null, paInPre: 7, paInPost: 3 },
        ],
      }
    );
    const out = html(<SessionDetail session={legacy} scheduledLabel="x" />);
    expect(out).not.toMatch(/EVA/);
    expect(out).not.toContain("Dolor");
    expect(out).toContain("RPE");
    expect(out).toContain("Anotaciones del profesional"); // CF4-PRO
    expect(out).toContain("Cerrar sesión");
  });

  it("[CF-L2] el copy de Seguimiento no menciona la EVA", () => {
    for (const v of Object.values(SEGUIMIENTO_COPY)) expect(v).not.toMatch(/EVA/);
  });

  it("[CF-L2] cerrar/registrar/guardar mandan el payload sin claves de EVA y el schema real lo acepta", async () => {
    const { sessionMetaDraftFrom, sessionMetaPayload, sameSessionMetaDraft } = await import(
      "@/components/seguimiento/seguimiento-model"
    );
    const { SessionMeta } = await import("@/lib/validation");
    const draft = sessionMetaDraftFrom({ notes: "  Respondió bien ", rpe: 6, paInPre: 7, paInPost: 3 } as never);
    expect(draft).toEqual({ notes: "  Respondió bien ", rpe: 6 });
    const payload = sessionMetaPayload(draft);
    expect(payload).toEqual({ notes: "  Respondió bien ", rpe: 6 });
    expect(Object.keys(payload).sort()).toEqual(["notes", "rpe"]);
    // `SessionMeta` es el que parsea `completeSessionFromSeguimiento` / `loadSessionEvolution`: sin EVA = undefined
    // = la fila conserva lo que tenía.
    const parsed = SessionMeta.parse(payload);
    expect(parsed.paInPre).toBeUndefined();
    expect(parsed.paInPost).toBeUndefined();
    expect(parsed.rpe).toBe(6);
    // Vaciar sigue siendo un cambio válido (null), y el dirty-guard solo mira notas y RPE.
    expect(sessionMetaPayload({ notes: " ", rpe: "" })).toEqual({ notes: null, rpe: null });
    expect(sameSessionMetaDraft({ notes: "a ", rpe: 6 }, { notes: "a", rpe: 6 })).toBe(true);
    expect(sameSessionMetaDraft({ notes: "a", rpe: 6 }, { notes: "a", rpe: "" })).toBe(false);
  });
});
