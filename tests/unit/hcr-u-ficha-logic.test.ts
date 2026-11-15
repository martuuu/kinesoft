/**
 * BC2 W3 · U-FICHA · lógica pura de «quién ve esta ficha» (`components/fichas/ficha-visibility-logic.ts`) y el menú de
 * la tarjeta con permisos del server (PA-4, EV2-D15 enmendada). TZ=UTC. Sin red: solo funciones puras.
 */
import { describe, expect, it } from "vitest";
import {
  FICHA_VISIBILITY_COPY as C,
  canManageFichaShare,
  fichaOwnership,
  foreignFichaLabel,
  hasHiddenHistory,
  sessionPendingConfirmation,
  visibilitySummary,
} from "@/components/fichas/ficha-visibility-logic";
import { fichaMenuItems } from "@/components/fichas/ficha-card-logic";
import type { ClinicalNoteDTO, TimelineSessionDTO } from "@/lib/clinical-notes-types";

const NOW = new Date("2026-11-13T15:00:00.000Z");

function note(over: Partial<ClinicalNoteDTO> = {}): ClinicalNoteDTO {
  return {
    id: "n-1",
    patientId: "p",
    bookingId: null,
    amendsNoteId: null,
    kind: "EVOLUTION",
    title: null,
    body: "HCR-SENTINEL-NOTE-pr-otro",
    occurredAt: "2026-11-10T12:00:00.000Z",
    author: { userId: "u-otro", practitionerId: "pr-otro", name: "Lic. Otro" },
    revision: 1,
    createdAt: "2026-11-10T12:00:00.000Z",
    updatedAt: "2026-11-10T12:00:00.000Z",
    voided: null,
    booking: null,
    permissions: { canEdit: false, canAmend: false, canVoid: false, editableUntil: null },
    bodyDoc: null,
    diagnoses: [],
    authorLicense: null,
    importSource: null,
    lateEntry: false,
    sharedDocument: { status: "none" },
    ...over,
  };
}
const session = (over: Record<string, unknown> = {}): TimelineSessionDTO =>
  ({
    id: "s-1",
    programId: "tp-1",
    programTitle: "Rodilla",
    completedAt: "2026-11-10T12:00:00.000Z",
    bookingId: null,
    notes: null,
    rpe: null,
    exercisesDone: 0,
    exercisesTotal: 0,
    ...over,
  }) as TimelineSessionDTO;

describe("[HCR-UF] U-FICHA · de quién es la ficha", () => {
  it("[HCR-UF1] propia = autor; ajena con enmendar/anular = custodio; ajena sin permisos = compartida conmigo", () => {
    const mine = note({ author: { userId: "u", practitionerId: "pr-yo", name: "Yo" } });
    expect(fichaOwnership(mine, "pr-yo")).toBe("mine");
    expect(fichaOwnership(note({ permissions: { canEdit: false, canAmend: true, canVoid: true, editableUntil: null } }), "pr-yo")).toBe(
      "custody"
    );
    expect(fichaOwnership(note(), "pr-yo")).toBe("shared");
    // Sin profesional nunca es suya ni de custodia (no se le ofrece compartir), aunque llegaran permisos.
    expect(fichaOwnership(note({ permissions: { canEdit: false, canAmend: true, canVoid: true, editableUntil: null } }), null)).toBe(
      "shared"
    );
  });

  it("[HCR-UF2] línea de lo ajeno: «Compartida con vos» (ZB-17: el autor ya está en la tarjeta) / custodia; la propia no tiene línea (lleva el chip)", () => {
    expect(foreignFichaLabel(note(), "pr-yo")).toBe("Compartida con vos");
    expect(foreignFichaLabel(note({ permissions: { canEdit: false, canAmend: true, canVoid: false, editableUntil: null } }), "pr-yo")).toBe(
      "De Lic. Otro · a tu cargo"
    );
    expect(foreignFichaLabel(note({ author: { userId: "u", practitionerId: "pr-yo", name: "Yo" } }), "pr-yo")).toBeNull();
  });

  it("[HCR-UF3] compartir solo el autor o el custodio, sobre la raíz viva (no enmienda ni anulada)", () => {
    const mine = { author: { userId: "u", practitionerId: "pr-yo", name: "Yo" } };
    expect(canManageFichaShare(note(mine), "pr-yo")).toBe(true);
    expect(canManageFichaShare(note({ ...mine, amendsNoteId: "n-0" }), "pr-yo")).toBe(false);
    expect(canManageFichaShare(note({ ...mine, voided: { at: "x", byUserId: "u", reason: "dup" } }), "pr-yo")).toBe(false);
    expect(canManageFichaShare(note(), "pr-yo")).toBe(false);
    expect(canManageFichaShare(note({ permissions: { canEdit: false, canAmend: true, canVoid: true, editableUntil: null } }), "pr-yo")).toBe(
      true
    );
  });
});

describe("[HCR-UF] U-FICHA · menú con los permisos del server (PA-4, EV2-D15)", () => {
  it("[HCR-UF4] ficha compartida conmigo: descargas sí; ni enmendar, ni anular, ni compartir con el paciente", () => {
    const ids = fichaMenuItems(note(), { now: NOW, isRoot: true, shareAvailable: true, backupStatus: null }).map((i) => i.id);
    expect(ids).toEqual(["pdf", "docx"]);
  });

  it("[HCR-UF5] custodio (canAmend + canVoid del server): enmendar, anular y compartir con el paciente", () => {
    const n = note({ permissions: { canEdit: false, canAmend: true, canVoid: true, editableUntil: null } });
    const ids = fichaMenuItems(n, { now: NOW, isRoot: true, shareAvailable: true, backupStatus: null }).map((i) => i.id);
    expect(ids).toEqual(["pdf", "docx", "share", "amend", "void"]);
  });
});

describe("[HCR-UF] U-FICHA · sesión del suplente y vacíos", () => {
  it("[HCR-UF6] «Pendiente de confirmar» solo si el server lo dice (sin el campo, nada)", () => {
    expect(sessionPendingConfirmation(session())).toBe(false);
    expect(sessionPendingConfirmation(session({ pendingConfirmation: false }))).toBe(false);
    expect(sessionPendingConfirmation(session({ pendingConfirmation: true }))).toBe(true);
    expect(C.pending).toBe("Pendiente de confirmar");
  });

  it("[HCR-UF7] historia oculta: solo un booleano del server; el copy no cuenta cuántas ni de quién (C-HCR4)", () => {
    expect(hasHiddenHistory(null)).toBe(false);
    expect(hasHiddenHistory({ latest: null, liveCount: 0, hasHiddenHistory: false })).toBe(false);
    expect(hasHiddenHistory({ latest: null, liveCount: 0, hasHiddenHistory: true } as never)).toBe(true);
    for (const s of [C.hiddenEmpty, C.hiddenNotice, C.hiddenHint, C.bookingTakenByOther]) {
      expect(s).not.toMatch(/\d/);
      expect(s).not.toMatch(/Lic\.|Dr\./);
    }
  });

  it("[HCR-UF8] resumen del selector: «Solo yo» por default; con destinatarios, sus nombres", () => {
    const r = [
      { practitionerId: "a", name: "Ana" },
      { practitionerId: "b", name: "Beto" },
      { practitionerId: "c", name: "Caro" },
    ];
    expect(visibilitySummary({ mode: "private" }, r)).toBe("Solo yo");
    expect(visibilitySummary({ mode: "shared", practitionerIds: [] }, r)).toBe("Solo yo");
    expect(visibilitySummary({ mode: "shared", practitionerIds: ["a"] }, r)).toBe("Compartida con Ana");
    expect(visibilitySummary({ mode: "shared", practitionerIds: ["a", "b"] }, r)).toBe("Compartida con Ana y Beto");
    expect(visibilitySummary({ mode: "shared", practitionerIds: ["a", "b", "c"] }, r)).toBe("Compartida con Ana y 2 más");
  });
});
