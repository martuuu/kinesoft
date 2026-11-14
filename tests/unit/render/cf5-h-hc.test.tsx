/**
 * CF5-H (§32, diseño UX §2 «CF5-H», §5 [CF5-H1..H3]) · feedback de los guardados de la historia clínica y de
 * Seguimiento.
 *
 * Vitest corre React estable con `renderToStaticMarkup` (sin clics, diseño §0): los estados del botón se afirman
 * renderizando el componente REAL con un `save` en ese estado (`SessionNotes` lo recibe por props), y los toasts
 * corriendo `runSave` (el núcleo real del hook) con las MISMAS opciones que usa la pantalla (`SESSION_SAVE_OPTIONS`).
 * Se mockean solo las server actions (red) y el framework (`next/navigation`, `next/dynamic`).
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
}));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("@/lib/two-factor", () => ({ getStepUpOptions: async () => null }));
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
vi.mock("@/lib/clinical-notes", () => ({
  createClinicalNote: async () => ({ ok: false, error: "x" }),
  editClinicalNote: async () => ({ ok: false, error: "x" }),
  amendClinicalNote: async () => ({ ok: false, error: "x" }),
  voidClinicalNote: async () => ({ ok: false, error: "x" }),
}));
vi.mock("@/lib/clinical-notes-read", () => ({ getClinicalNoteHistory: async () => null }));
vi.mock("@/lib/patient-documents", () => ({
  shareClinicalNoteWithPatient: async () => ({ ok: false, error: "x" }),
  getPatientPortalShareInfo: async () => ({ ok: false, error: "x" }),
  revokePatientDocument: async () => ({ ok: false, error: "x" }),
}));
vi.mock("@/lib/patients", () => ({ sendPatientPortalInvite: async () => ({ ok: false, error: "x" }) }));

import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { SessionDetail, SessionNotes, type SessionDTO } from "@/components/seguimiento/session-detail";
import {
  SEGUIMIENTO_SAVE_COPY,
  SESSION_SAVE_OPTIONS,
  createPatchCoalescer,
  sessionMetaDraftFrom,
  sessionRecordToast,
} from "@/components/seguimiento/seguimiento-model";
import { NoteCard } from "@/components/clinical-notes/note-card";
import { VoidNoteForm } from "@/components/clinical-notes/void-note-dialog";
import { CLINICAL_NOTES_UI_COPY } from "@/components/clinical-notes/clinical-notes-ui";
import { fichaMenuTriggerBusy } from "@/components/fichas/ficha-card-logic";
import { FICHA_CARD_COPY, SHARE_FICHA_COPY } from "@/components/fichas/fichas-copy";
import { createSaveGate, runSave, type SaveEffects } from "@/lib/save-action-core";
import type { SaveAction } from "@/hooks/use-save-action";
import { permissionsFor } from "@/lib/clinical-notes-logic";
import type { ClinicalNoteDTO } from "@/lib/clinical-notes-types";

const html = (el: ReactElement) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>{el}</ConfirmProvider>
    </ToastProvider>
  );

// ── Fixtures ────────────────────────────────────────────────────────────────────────────────────────────────────

const detail = (over: Partial<SessionDTO> = {}): SessionDTO =>
  ({
    id: "s1",
    programId: "prog1",
    index: 2,
    ordinal: 3,
    totalLive: 10,
    // BC2 (C-HCR6): `getSessionDetail` trae qué de lo clínico ve y escribe quien mira; acá, el equipo del plan.
    clinical: { visible: true, writable: true, pendingConfirmation: false, canConfirm: false },
    title: null,
    scheduledFor: new Date("2026-10-06T12:00:00.000Z"),
    completedAt: null,
    notes: null,
    rpe: null,
    evaPre: null,
    evaPost: null,
    exercises: [],
    program: {
      id: "prog1",
      title: "Plan rodilla",
      patientId: "pat1",
      discipline: null,
      patient: { firstName: "Ana", lastName: "Gómez" },
      case: null,
      sessions: [],
    },
    ...over,
  }) as unknown as SessionDTO;

/** Un `save` de prueba en un estado fijo (el hook real no se puede llevar a «guardando» sin clics). */
function fakeSave(state: { busyKey?: string; savedKey?: string } = {}): SaveAction {
  return {
    run: (async () => ({ kind: "skipped" })) as SaveAction["run"],
    busy: state.busyKey !== undefined,
    isBusy: (k = "save") => k === state.busyKey,
    justSaved: (k = "save") => k === state.savedKey,
    markEdited: () => {},
    error: null,
    fieldErrors: undefined,
    clearError: () => {},
  };
}

const notes = (p: { dirty: boolean; save: SaveAction; evolution?: boolean }) =>
  html(
    <SessionNotes
      session={detail()}
      draft={sessionMetaDraftFrom(detail())}
      onChange={() => {}}
      dirty={p.dirty}
      disabled={false}
      save={p.save}
      onSave={() => {}}
      error={null}
      evolution={p.evolution ? { onLoad: () => {} } : null}
    />
  );

/** El tag del botón de «Guardar anotaciones» (por su `data-testid`) y su texto. */
function notesButton(out: string): { tag: string; text: string } {
  const m = out.match(/<button([^>]*data-testid="session-notes-save"[^>]*)>([^<]*)</);
  expect(m, "no está el botón de «Guardar anotaciones»").not.toBeNull();
  return { tag: m![1], text: m![2] };
}

function fakeEffects() {
  const calls = { success: [] as string[], error: [] as string[], inline: [] as (string | null)[] };
  const fx: SaveEffects = {
    toast: {
      success: (t: string) => calls.success.push(t),
      error: (t: string) => calls.error.push(t),
    },
    setInline: (e) => calls.inline.push(e),
    report: () => {},
  };
  return { fx, calls };
}

// ── [CF5-H1] ────────────────────────────────────────────────────────────────────────────────────────────────────

describe("[CF5-H1] «Guardar anotaciones»: «Sin cambios» / «Guardando…» / «Guardado ✓»", () => {
  it("sin cambios: dice «Sin cambios» y queda aria-disabled (no un disabled mudo con el mismo texto)", () => {
    const b = notesButton(notes({ dirty: false, save: fakeSave() }));
    expect(b.text).toBe("Sin cambios");
    expect(b.tag).toContain('aria-disabled="true"');
    expect(b.tag).not.toContain("aria-busy");
  });

  it("con cambios: «Guardar anotaciones», habilitado", () => {
    const b = notesButton(notes({ dirty: true, save: fakeSave() }));
    expect(b.text).toBe(SEGUIMIENTO_SAVE_COPY.saveNotes);
    expect(b.tag).not.toContain("aria-disabled");
  });

  it("guardando: «Guardando…» con aria-busy en ESE botón", () => {
    const b = notesButton(notes({ dirty: true, save: fakeSave({ busyKey: SESSION_SAVE_OPTIONS.notes.key }) }));
    expect(b.text).toBe("Guardando…");
    expect(b.tag).toContain('aria-busy="true"');
  });

  it("recién guardado y sin volver a editar: «Guardado ✓»", () => {
    const b = notesButton(notes({ dirty: false, save: fakeSave({ savedKey: SESSION_SAVE_OPTIONS.notes.key }) }));
    expect(b.text).toBe("Guardado ✓");
  });

  it("otro guardado en vuelo (cerrar la sesión) no pone «Guardando…» en las anotaciones", () => {
    const b = notesButton(notes({ dirty: true, save: fakeSave({ busyKey: SESSION_SAVE_OPTIONS.finish.key }) }));
    expect(b.text).toBe(SEGUIMIENTO_SAVE_COPY.saveNotes);
  });

  it("«Registrar sesión» guardando: «Guardando…» con aria-busy", () => {
    const out = notes({ dirty: true, evolution: true, save: fakeSave({ busyKey: SESSION_SAVE_OPTIONS.evolution.key }) });
    expect(out).toMatch(/<button[^>]*aria-busy="true"[^>]*>Guardando…</);
    expect(out).not.toContain("session-notes-save");
  });

  it("en la pantalla real: «Cerrar sesión» quieto (sin aria-busy) y las anotaciones sin cambios", () => {
    const out = html(<SessionDetail session={detail()} scheduledLabel="x" />);
    expect(out).toMatch(/<button[^>]*>Cerrar sesión/);
    expect(out).not.toContain("aria-busy");
    expect(notesButton(out).text).toBe("Sin cambios");
  });
});

// ── [CF5-H2] ────────────────────────────────────────────────────────────────────────────────────────────────────

describe("[CF5-H2] toasts de los guardados (runSave real con las opciones de la pantalla)", () => {
  it("«Guardar anotaciones» → «Anotaciones guardadas»", async () => {
    const { fx, calls } = fakeEffects();
    const out = await runSave(createSaveGate(), async () => ({ ok: true, data: undefined }), SESSION_SAVE_OPTIONS.notes, fx);
    expect(out.kind).toBe("ok");
    expect(calls.success).toEqual(["Anotaciones guardadas"]);
  });

  it("«Cerrar sesión» → «Sesión cerrada»", async () => {
    const { fx, calls } = fakeEffects();
    await runSave(
      createSaveGate(),
      async () => ({ ok: true, data: { alreadyCompleted: false, programCompleted: false, suggestDischarge: false } }),
      SESSION_SAVE_OPTIONS.finish,
      fx
    );
    expect(calls.success).toEqual(["Sesión cerrada"]);
  });

  it("«Registrar sesión» → «Sesión registrada»; si ya tenía registro (loaded:false) no hay toast de éxito", async () => {
    const a = fakeEffects();
    await runSave(createSaveGate(), async () => ({ ok: true, data: { loaded: true } }), SESSION_SAVE_OPTIONS.evolution, a.fx);
    expect(a.calls.success).toEqual(["Sesión registrada"]);
    const b = fakeEffects();
    await runSave(createSaveGate(), async () => ({ ok: true, data: { loaded: false } }), SESSION_SAVE_OPTIONS.evolution, b.fx);
    expect(b.calls.success).toEqual([]);
    expect(sessionRecordToast({ loaded: false })).toBeNull();
  });

  it("un rechazo del server queda inline (errorTo de la pantalla) y sin toast de éxito", async () => {
    const { fx, calls } = fakeEffects();
    const out = await runSave(
      createSaveGate(),
      async () => ({ ok: false as const, error: "La sesión está archivada" }),
      { ...SESSION_SAVE_OPTIONS.notes, errorTo: "inline" },
      fx
    );
    expect(out.kind).toBe("rejected");
    expect(calls.success).toEqual([]);
    expect(calls.inline).toContain("La sesión está archivada");
  });

  it("copy literal de los toasts de fichas (anular, dejar de compartir, crear/editar/enmendar)", () => {
    expect(CLINICAL_NOTES_UI_COPY.voided).toBe("Ficha anulada");
    expect(SHARE_FICHA_COPY.unshared).toBe("La ficha ya no se comparte");
    expect(FICHA_CARD_COPY.unshareFailedTitle).toBe("No pudimos dejar de compartir la ficha");
    expect(SEGUIMIENTO_SAVE_COPY.exerciseAdded).toBe("Ejercicio agregado");
  });
});

// ── [CF5-H3] ────────────────────────────────────────────────────────────────────────────────────────────────────

const NOW = new Date("2026-10-15T14:00:00.000Z");
function sharedNote(): ClinicalNoteDTO {
  const n: ClinicalNoteDTO = {
    id: "note-1",
    patientId: "pat-1",
    bookingId: "bk-1",
    amendsNoteId: null,
    kind: "EVOLUTION",
    title: "Control",
    body: "Mejoró.",
    occurredAt: "2026-10-15T12:30:00.000Z",
    author: { userId: "u1", practitionerId: "pr-1", name: "Lic. Pérez" },
    revision: 1,
    createdAt: "2026-10-15T13:00:00.000Z",
    updatedAt: "2026-10-15T13:00:00.000Z",
    voided: null,
    booking: { id: "bk-1", scheduledFor: "2026-10-15T12:30:00.000Z", status: "COMPLETED", serviceName: "Sesión" },
    permissions: { canEdit: false, canAmend: false, canVoid: false, editableUntil: null },
    bodyDoc: null,
    diagnoses: [],
    authorLicense: null,
    importSource: null,
    lateEntry: false,
    sharedDocument: { status: "live", documentId: "d1", sharedAt: NOW.toISOString() },
  };
  n.permissions = permissionsFor(
    { authorUserId: "u1", createdAt: new Date(n.createdAt), voidedAt: null, amendsNoteId: null },
    { actorUserId: "u1", isClinicalOwner: false, canWrite: true, now: NOW }
  );
  return n;
}

describe("[CF5-H3] «Dejar de compartir» con estado ocupado", () => {
  it("dejando de compartir: el «⋯» queda ocupado (deshabilitado + aria-busy) y dice «Dejando de compartir…»", () => {
    expect(fichaMenuTriggerBusy(true)).toEqual({ disabled: true, ariaBusy: true, status: "Dejando de compartir…" });
    expect(fichaMenuTriggerBusy(false)).toEqual({ disabled: false, ariaBusy: undefined, status: "" });
  });

  it("tarjeta compartida en reposo: región viva montada (vacía, fuera del flujo) y el «⋯» sin aria-busy", () => {
    const out = html(<NoteCard note={sharedNote()} now={NOW} context={{ patient: { id: "pat-1", name: "Ana Gómez", email: null, firstName: "Ana", lastName: "Gómez", dni: null }, backup: null }} />);
    expect(out).toMatch(/<span role="status" data-unshare-status="" class="k-sr-only"[^>]*><\/span>/);
    const trigger = out.match(/<button([^>]*data-testid="ficha-menu-trigger"[^>]*)>/);
    expect(trigger).not.toBeNull();
    expect(trigger![1]).not.toContain("aria-busy");
    expect(trigger![1]).not.toContain("disabled");
  });

  it("anular: el botón del modal no dice «Anulando…» en reposo (busyText solo con busy)", () => {
    const out = html(<VoidNoteForm note={sharedNote()} onCancel={() => {}} onVoided={() => {}} />);
    expect(out).toContain(`>${CLINICAL_NOTES_UI_COPY.voidConfirm}<`);
    expect(out).not.toContain(CLINICAL_NOTES_UI_COPY.voiding);
  });
});

// ── Series/reps: lo que llega con otro guardado en vuelo no se pierde ─────────────────────────────────────────────

describe("[CF5-H1b] series/reps autoguardados: gana el último valor", () => {
  it("junta los cambios retenidos y los entrega una sola vez", () => {
    const q = createPatchCoalescer<{ sets?: number; reps?: number }>();
    expect(q.take()).toBeNull();
    q.hold({ sets: 1 });
    q.hold({ sets: 12 });
    q.hold({ reps: 8 });
    expect(q.take()).toEqual({ sets: 12, reps: 8 });
    expect(q.take()).toBeNull();
  });
});
