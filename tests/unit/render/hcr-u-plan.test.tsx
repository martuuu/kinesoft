/**
 * BC2 W3 · U-PLAN (ADR-046; `wip-20/bc-design-hcr.md` §E «U-PLAN», C-HCR6, D-HCR-3, D-HCR-4, D-HCR-5).
 *   - Seguimiento (detalle de la sesión): lo clínico se pinta según `session.clinical` del server (oculto / solo lectura /
 *     edición), «Pendiente de confirmar» y «Confirmar» para el responsable o el equipo; cerrar sin poder escribir no
 *     reenvía la meta.
 *   - Planes: «Equipo del plan», «Seguir el plan con…» (grant PLAN) y «Sigue el plan (era el responsable)» (D-HCR-3);
 *     las notas del plan solo para el equipo; el título por nivel (D-HCR-5).
 * Render real sin DOM (`renderToStaticMarkup`); se mockean solo las server actions (red) y la navegación. Los textos
 * clínicos son centinelas: si una vista los pinta donde no debe, el `not.toContain` lo agarra.
 */
import React from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  usePathname: () => "/pacientes/pat-1",
  useSearchParams: () => new URLSearchParams(),
}));
// Lo lazy (`next/dynamic`) se pinta como un marcador con sus props: se mockea el framework, no el componente.
vi.mock("next/dynamic", () => ({
  default: () => (p: Record<string, unknown>) =>
    React.createElement("div", {
      "data-lazy": "",
      "data-program": typeof p.programId === "string" ? p.programId : undefined,
      "data-session": typeof p.sessionId === "string" ? p.sessionId : undefined,
      "data-flags": p.flags ? JSON.stringify(p.flags) : undefined,
    }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("@/lib/sessions", () => ({
  addSessionExercise: async () => ({ ok: true, data: undefined }),
  completeSessionFromSeguimiento: async () => ({ ok: true, data: {} }),
  loadSessionEvolution: async () => ({ ok: true, data: { loaded: true } }),
  removeSessionExercise: async () => ({ ok: true, data: undefined }),
  reorderSessionExercises: async () => ({ ok: true, data: undefined }),
  updateSessionExercise: async () => ({ ok: true, data: undefined }),
  updateSessionMeta: async () => ({ ok: true, data: undefined }),
  rescheduleSession: async () => ({ ok: false, error: "x" }),
}));
vi.mock("@/lib/clinical-grants", () => ({
  confirmSessionClinical: async () => ({ ok: true, data: { confirmedAt: "2026-11-13T12:00:00.000Z" } }),
  listPatientClinicalGrants: async () => ({ ok: true, data: { grants: [], recipients: [] } }),
  revokeClinicalGrant: async () => ({ ok: true, data: { revokedAt: "x" } }),
  shareClinicalPlan: async () => ({ ok: true, data: { created: 1, alreadyShared: 0, grantIds: ["g"] } }),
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
vi.mock("@/lib/plans-lifecycle", () => ({
  previewPlanStatusChange: async () => ({ ok: false, error: "x" }),
  changePlanStatus: async () => ({ ok: false, error: "x" }),
  updatePlanDetails: async () => ({ ok: false, error: "x" }),
  archivePlan: async () => ({ ok: false, error: "x" }),
  restoreProgram: async () => ({ ok: false, error: "x" }),
}));
vi.mock("@/lib/plans-read", () => ({
  getPlanHistory: async () => ({ ok: false, error: "x" }),
  getPatientPlans: async () => ({ ok: false, error: "x" }),
  getPlanDetail: async () => ({ ok: false, error: "x" }),
}));
vi.mock("@/lib/plans-edit", () => ({
  previewAddPlanSessions: async () => ({ ok: false, error: "x" }),
  addPlanSessions: async () => ({ ok: false, error: "x" }),
  archivePlanSessions: async () => ({ ok: false, error: "x" }),
  restoreSession: async () => ({ ok: false, error: "x" }),
  previewRepricePlan: async () => ({ ok: false, error: "x" }),
  repricePlan: async () => ({ ok: false, error: "x" }),
  renewPlanAuthorization: async () => ({ ok: false, error: "x" }),
}));
vi.mock("@/lib/plan-templates", () => ({
  listPlanTemplates: async () => [],
  getTemplatePrefill: async () => ({ ok: false, error: "x" }),
}));

import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { SessionDetail, type SessionDTO } from "@/components/seguimiento/session-detail";
import { SessionConfirmButton } from "@/components/seguimiento/session-confirm-button";
import {
  SESSION_CLINICAL_UI_COPY,
  canRemoveSessionExercise,
  sessionClinicalUi,
} from "@/components/seguimiento/session-clinical-model";
import { PlanCard, planDetailsActionLabel } from "@/components/planes/plan-card";
import { PlanTeamBody } from "@/components/planes/plan-team";
import {
  PLAN_TEAM_COPY,
  planClinicalOf,
  planFollowCandidates,
  planFollowDoneMessage,
  planFollowers,
} from "@/components/planes/plan-team-model";
import { sesionesPlanTitle } from "@/components/patients/profile/views/sesiones-view";
import type { PlanPermissions } from "@/components/planes/plan-editor-types";
import type { ClinicalGrantDTO } from "@/lib/clinical-grants-types";
import type { PlanDTO } from "@/lib/plans-read-types";
import type { SessionClinicalView } from "@/lib/sessions-types";

const html = (el: ReactElement) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>{el}</ConfirmProvider>
    </ToastProvider>
  );
const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const noop = () => {};

const S_NOTE = "HCR-SENTINEL-SESSION-NOTE-pr2";
const S_EX = "HCR-SENTINEL-EXERCISE-NOTE-pr2";

const EDIT: SessionClinicalView = { visible: true, writable: true, pendingConfirmation: false, canConfirm: false };
const READ: SessionClinicalView = { visible: true, writable: false, pendingConfirmation: false, canConfirm: false };
const HIDDEN: SessionClinicalView = { visible: false, writable: false, pendingConfirmation: false, canConfirm: false };

function detail(clinical: SessionClinicalView, over: Record<string, unknown> = {}): SessionDTO {
  const hidden = !clinical.visible;
  return {
    id: "ses3",
    programId: "prog1",
    practitionerId: "pr2",
    index: 3,
    scheduledFor: new Date("2026-10-06T12:00:00.000Z"),
    completedAt: null,
    // El server nulifica lo que no se ve: el fixture copia esa forma.
    notes: hidden ? null : S_NOTE,
    rpe: hidden ? null : 6,
    paInPre: null,
    paInPost: null,
    title: null,
    priceCents: null,
    archivedAt: null,
    updatedAt: new Date("2026-10-01T12:00:00.000Z"),
    ordinal: 3,
    totalLive: 10,
    exercises: [
      {
        id: "sx1",
        exerciseId: "ex1",
        order: 1,
        status: "PENDING",
        sets: 3,
        reps: 12,
        notes: hidden ? null : S_EX,
        exercise: { id: "ex1", name: "Puente de glúteos", muscleGroups: null },
      },
    ],
    program: {
      id: "prog1",
      patientId: "pat1",
      title: "Lumbalgia",
      discipline: "KINESIOLOGY",
      totalSessions: 12,
      notes: null,
      patient: { id: "pat1", firstName: "Ana", lastName: "Pérez" },
      case: null,
      sessions: [{ id: "ses3", index: 3, title: null, scheduledFor: new Date("2026-10-06T12:00:00.000Z"), completedAt: null }],
    },
    clinical,
    ...over,
  } as unknown as SessionDTO;
}

// ─── Seguimiento: lógica ─────────────────────────────────────────────────────────────────────────────────────────

describe("[HCR-UPLAN1] sessionClinicalUi: qué pinta Seguimiento según `session.clinical` (C-HCR6)", () => {
  it("equipo / suplente sobre lo suyo → edita, registra y cierra CON la meta", () => {
    expect(sessionClinicalUi(EDIT)).toEqual({
      notes: "edit",
      exerciseNotes: "edit",
      probeEvolution: true,
      canRecord: true,
      sendMetaOnClose: true,
      pending: false,
      canConfirm: false,
    });
  });

  it("lee por el atajo del responsable → solo lectura, sin registrar y cierra SIN reenviar la meta", () => {
    expect(sessionClinicalUi(READ)).toMatchObject({ notes: "read", exerciseNotes: "read", canRecord: false, sendMetaOnClose: false });
  });

  it("solo operativo (Titular, a cargo de otro plan, «todo el consultorio») → oculto y sin «Sin ficha» (los campos vienen en null)", () => {
    expect(sessionClinicalUi(HIDDEN)).toMatchObject({ notes: "hidden", probeEvolution: false, canRecord: false, sendMetaOnClose: false });
  });

  it("suplente en una sesión sin autor: escribe sin ver lo de otro (writable sin visible)", () => {
    const ui = sessionClinicalUi({ visible: false, writable: true, pendingConfirmation: false, canConfirm: false });
    expect(ui).toMatchObject({ notes: "edit", probeEvolution: false, canRecord: true, sendMetaOnClose: true });
  });

  it("«Confirmar» solo con pendiente Y canConfirm; pendiente sin visible no cuenta; sin DTO = nada", () => {
    expect(sessionClinicalUi({ ...EDIT, pendingConfirmation: true, canConfirm: true })).toMatchObject({ pending: true, canConfirm: true });
    expect(sessionClinicalUi({ ...EDIT, pendingConfirmation: true })).toMatchObject({ pending: true, canConfirm: false });
    expect(sessionClinicalUi({ ...HIDDEN, pendingConfirmation: true, canConfirm: true })).toMatchObject({ pending: false, canConfirm: false });
    expect(sessionClinicalUi(undefined)).toMatchObject({ notes: "hidden", pending: false, canConfirm: false, sendMetaOnClose: false });
  });

  it("quitar un ejercicio CON nota solo si escribe lo clínico (D-HCR-4); sin nota, siempre (operativo)", () => {
    expect(canRemoveSessionExercise({ exerciseNotes: "edit" }, "x")).toBe(true);
    expect(canRemoveSessionExercise({ exerciseNotes: "read" }, "x")).toBe(false);
    expect(canRemoveSessionExercise({ exerciseNotes: "read" }, null)).toBe(true);
    expect(canRemoveSessionExercise({ exerciseNotes: "hidden" }, null)).toBe(true);
  });
});

// ─── Seguimiento: render ─────────────────────────────────────────────────────────────────────────────────────────

describe("[HCR-UPLAN2] detalle de la sesión: la parte clínica oculta a quien solo tiene la operativa", () => {
  it("sin ver ni escribir: sin panel de anotaciones, sin «+ Nota», con «Cerrar sesión» y los ejercicios", () => {
    const out = html(<SessionDetail session={detail(HIDDEN)} scheduledLabel="x" />);
    // ZB-10: en vez de la columna vacía, una tarjeta genérica (no dice si hay texto) sin campos ni «Guardar».
    expect(out).toContain('data-testid="session-notes-hidden"');
    expect(text(out)).toContain(SESSION_CLINICAL_UI_COPY.notesHidden);
    expect(SESSION_CLINICAL_UI_COPY.notesHidden).toBe("Las notas del plan las ve y las escribe el equipo del plan.");
    expect(out).not.toContain("<textarea");
    expect(out).not.toContain("+ Nota");
    expect(out).not.toContain("session-notes-save");
    expect(out).toContain("Cerrar sesión");
    expect(out).toContain("Puente de glúteos");
    expect(out).not.toContain(S_NOTE);
  });

  it("realizada y oculta: sin «Sin ficha» ni «Registrar sesión» (el tag saldría de campos en null)", () => {
    const out = html(<SessionDetail session={detail(HIDDEN, { completedAt: new Date("2026-10-06T13:00:00.000Z") })} scheduledLabel="x" />);
    expect(out).toContain("Realizada");
    expect(out).not.toContain(">Sin ficha<");
    expect(out).not.toContain("Registrar sesión");
  });

  it("control: el equipo ve y edita (panel, «+ Nota» o «Editar nota», «Guardar anotaciones»); con registro no quita", () => {
    const out = html(<SessionDetail session={detail(EDIT)} scheduledLabel="x" />);
    expect(out).toContain("Anotaciones del profesional");
    expect(out).toContain(S_NOTE);
    expect(out).toContain("Editar nota");
    expect(out).toContain('data-testid="session-notes-save"');
    // BC4 (§A-1 / D-ARC-3, [ARC-U-PAT8]): el ejercicio del fixture tiene nota = registro: ni el equipo lo quita (se marca
    // Salteado y se agrega el nuevo). Antes (BC2) el equipo sí veía «Quitar».
    expect(out).not.toContain('aria-label="Quitar ejercicio"');
  });
});

describe("[HCR-UPLAN3] detalle de la sesión: solo lectura (AUTHOR del responsable)", () => {
  const out = html(<SessionDetail session={detail(READ)} scheduledLabel="x" />);

  it("ve las anotaciones y la nota del ejercicio, sin guardar ni editar", () => {
    expect(out).toContain(S_NOTE);
    expect(out).toContain(S_EX);
    expect(out).toContain(SESSION_CLINICAL_UI_COPY.readOnly);
    expect(out).not.toContain('data-testid="session-notes-save"');
    expect(out).not.toContain("Editar nota");
    expect(out).not.toContain("+ Nota");
    expect(out).toMatch(/<textarea[^>]*disabled=""/);
  });

  it("no ofrece quitar un ejercicio con nota (la borraría)", () => {
    expect(out).not.toContain('aria-label="Quitar ejercicio"');
  });
});

describe("[HCR-UPLAN4] «Pendiente de confirmar» y «Confirmar» (C-HCR6)", () => {
  it("responsable o equipo: chip + «Confirmar»", () => {
    const out = html(<SessionDetail session={detail({ ...EDIT, pendingConfirmation: true, canConfirm: true })} scheduledLabel="x" />);
    expect(out).toContain('data-testid="session-pending-confirmation"');
    expect(text(out)).toContain(SESSION_CLINICAL_UI_COPY.pendingTag);
    expect(text(out)).toContain(SESSION_CLINICAL_UI_COPY.pendingHintTeam);
    // El botón es lazy (`next/dynamic`): se monta con el id de la sesión.
    expect(out).toMatch(/data-lazy=""[^>]*data-session="ses3"/);
    // ZB-9: el tag y «Confirmar» van en el encabezado de «Anotaciones del profesional» (lo que se confirma), no arriba.
    const notesAt = out.indexOf("Anotaciones del profesional");
    expect(notesAt).toBeGreaterThan(-1);
    expect(out.indexOf('data-testid="session-pending-confirmation"')).toBeGreaterThan(notesAt);
    expect(out.indexOf('data-testid="session-pending-confirmation"')).toBeLessThan(out.indexOf("<textarea"));
    expect(html(<SessionConfirmButton sessionId="ses3" />)).toMatch(/<button[^>]*>Confirmar<\/button>/);
  });

  it("[ZB-9] con `clinicalAuthorName` el equipo lee quién la cargó; sin el campo, el aviso genérico", () => {
    const out = html(
      <SessionDetail
        session={detail({ ...EDIT, pendingConfirmation: true, canConfirm: true, clinicalAuthorName: "Sara" })}
        scheduledLabel="x"
      />,
    );
    expect(text(out)).toContain("La cargó Sara, que no es del equipo del plan. Revisá lo que cargó y confirmalo.");
    expect(text(out)).not.toContain(SESSION_CLINICAL_UI_COPY.pendingHintTeam);
    // El suplente nunca recibe el campo; si llegara, sin canConfirm sigue el aviso del autor.
    const sub = html(
      <SessionDetail
        session={detail({ ...EDIT, pendingConfirmation: true, canConfirm: false, clinicalAuthorName: "Sara" })}
        scheduledLabel="x"
      />,
    );
    expect(text(sub)).toContain(SESSION_CLINICAL_UI_COPY.pendingHintAuthor);
    expect(text(sub)).not.toContain("La cargó Sara");
  });

  it("el suplente que la cargó: chip y aviso, sin «Confirmar» (no se confirma a sí mismo)", () => {
    const out = html(<SessionDetail session={detail({ ...EDIT, pendingConfirmation: true, canConfirm: false })} scheduledLabel="x" />);
    expect(text(out)).toContain(SESSION_CLINICAL_UI_COPY.pendingTag);
    expect(text(out)).toContain(SESSION_CLINICAL_UI_COPY.pendingHintAuthor);
    expect(out).not.toContain('data-session="ses3"');
  });

  it("sin pendiente: nada", () => {
    const out = html(<SessionDetail session={detail(EDIT)} scheduledLabel="x" />);
    expect(out).not.toContain("session-pending-confirmation");
    expect(text(out)).not.toContain(SESSION_CLINICAL_UI_COPY.pendingTag);
  });

  it("cableado: «Confirmar» llama a `confirmSessionClinical` con el id de la sesión, sin `useConfirm` (no es destructivo)", () => {
    const btn = readFileSync(join(process.cwd(), "components/seguimiento/session-confirm-button.tsx"), "utf8");
    expect(btn).toContain("confirmSessionClinical({ sessionId })");
    expect(btn).not.toMatch(/import \{[^}]*useConfirm/);
    // ZF1: la action revalida /seguimiento/<id>; el botón ya no refresca a mano.
    expect(btn).not.toContain("router.refresh");
    const src = readFileSync(join(process.cwd(), "components/seguimiento/session-detail.tsx"), "utf8");
    // El módulo de permisos no entra estático al detalle (bundle de /seguimiento/[id]).
    expect(src).not.toMatch(/from "@\/lib\/clinical-grants"/);
    // Cerrar sin poder escribir no reenvía la meta (el server rechaza un cierre «con texto» de quien no escribe).
    expect(src).toMatch(/cui\.sendMetaOnClose \? sessionMetaPayload\(draft\) : undefined/);
  });
});

// ─── Planes ──────────────────────────────────────────────────────────────────────────────────────────────────────

const PRO: PlanPermissions = { manage: true, schedule: true, authorize: true, restore: false, templates: true };

function plan(over: Partial<PlanDTO> & { clinical?: { team: boolean; canShare: boolean } } = {}): PlanDTO {
  return {
    id: "prog-1",
    patientId: "pat-1",
    level: "full",
    discipline: "KINESIOLOGY",
    status: "ACTIVE",
    archivedAt: null,
    linked: true,
    title: "Plan lumbar",
    practitionerId: "pr-1",
    practitionerName: "Lic. Pérez",
    serviceId: null,
    serviceName: null,
    locationId: null,
    totalLive: 0,
    done: 0,
    sinTurno: 0,
    nextSession: null,
    updatedAt: new Date("2026-10-05T15:00:00.000Z"),
    createdAt: new Date("2026-09-01T15:00:00.000Z"),
    notes: null,
    pricingMode: "PER_SESSION",
    balance: {
      agreedCents: 0,
      accruedCents: 0,
      collectedCents: 0,
      inProcessCents: 0,
      pendingCents: 0,
      creditCents: 0,
      dueCents: 0,
      overpaidCents: 0,
      insurerPaidBookings: 0,
    },
    sessions: [],
    ...over,
  } as PlanDTO;
}

const card = (p: PlanDTO) =>
  html(<PlanCard plan={p} patientId="pat-1" permissions={PRO} focused onOpenEditor={noop} onChanged={noop} />);

const grant = (over: Partial<ClinicalGrantDTO> & { id: string }): ClinicalGrantDTO => ({
  scope: "PLAN",
  source: "MANUAL",
  authorPractitionerId: "pr-1",
  grantee: { practitionerId: "pr-2", name: "Lic. Gómez" },
  noteId: null,
  fileId: null,
  programId: "prog-1",
  createdAt: "2026-11-13T12:00:00.000Z",
  ...over,
});

describe("[HCR-UPLAN5] equipo del plan: de dónde sale y a quién se ofrece", () => {
  it("`clinical` del server; ausente, nivel admin o valores no booleanos = nada (lado seguro)", () => {
    expect(planClinicalOf(plan({ clinical: { team: true, canShare: true } }))).toEqual({ team: true, canShare: true });
    expect(planClinicalOf(plan())).toEqual({ team: false, canShare: false });
    expect(planClinicalOf(plan({ level: "admin", clinical: { team: true, canShare: true } }))).toEqual({ team: false, canShare: false });
    expect(planClinicalOf({ level: "full", clinical: { team: "yes" } } as object)).toEqual({ team: false, canShare: false });
  });

  it("seguidores = PLAN vivos de ESTE plan; PLAN_HANDOFF marcado (D-HCR-3); los de otro plan o de otro scope, no", () => {
    const f = planFollowers(
      [
        grant({ id: "g1", grantee: { practitionerId: "pr-3", name: "Lic. Zapata" }, source: "PLAN_HANDOFF" }),
        grant({ id: "g2" }),
        grant({ id: "g3", programId: "prog-OTRO" }),
        grant({ id: "g4", scope: "AUTHOR", programId: null }),
      ],
      "prog-1"
    );
    expect(f).toEqual([
      { grantId: "g2", practitionerId: "pr-2", name: "Lic. Gómez", handoff: false },
      { grantId: "g1", practitionerId: "pr-3", name: "Lic. Zapata", handoff: true },
    ]);
  });

  it("candidatos: ni el responsable ni los que ya lo siguen", () => {
    const recipients = [
      { practitionerId: "pr-1", name: "Lic. Pérez" },
      { practitionerId: "pr-2", name: "Lic. Gómez" },
      { practitionerId: "pr-4", name: "Lic. Ruiz" },
    ];
    expect(planFollowCandidates(recipients, [{ practitionerId: "pr-2" }], "pr-1")).toEqual([{ practitionerId: "pr-4", name: "Lic. Ruiz" }]);
  });

  it("toast de compartir (doble clic = ya lo seguía, no es error)", () => {
    expect(planFollowDoneMessage({ created: 1, alreadyShared: 0 })).toBe("Plan compartido con 1 profesional");
    expect(planFollowDoneMessage({ created: 2, alreadyShared: 1 })).toBe("Plan compartido con 2 profesionales");
    expect(planFollowDoneMessage({ created: 0, alreadyShared: 1 })).toBe("Ya seguía el plan.");
  });
});

describe("[HCR-UPLAN6] PlanCard: «Seguir el plan con…» y las notas solo para el equipo (C-HCR6, HCR-R-PLAN-H4)", () => {
  it("responsable: monta la sección del equipo (lazy) con sus banderas", () => {
    const out = card(plan({ clinical: { team: true, canShare: true } }));
    expect(out).toMatch(/data-lazy=""[^>]*data-program="prog-1"[^>]*data-flags=/);
    expect(out).toContain(`data-flags="${JSON.stringify({ team: true, canShare: true }).replace(/"/g, "&quot;")}"`);
  });

  it("Titular / a cargo de otro plan (no es del equipo): sin sección del equipo y «Editar nombre» a secas", () => {
    const out = card(plan({ clinical: { team: false, canShare: false } }));
    expect(out).not.toContain("data-flags=");
    expect(out).toContain(">Editar nombre<");
    expect(out).not.toContain("Editar nombre y notas");
    expect(planDetailsActionLabel(true)).toBe("Editar nombre y notas");
  });

  it("archivado: sin sección del equipo (no se comparte un plan archivado)", () => {
    const out = card(plan({ archivedAt: new Date("2026-10-10T12:00:00.000Z"), clinical: { team: true, canShare: true } }));
    expect(out).not.toContain("data-flags=");
  });

  it("el drawer manda `notes` solo si es del equipo (el server rechaza al resto)", () => {
    const src = readFileSync(join(process.cwd(), "components/planes/plan-lifecycle-dialogs.tsx"), "utf8");
    expect(src).toContain("const notesChanged = notesEditable && ");
    expect(src).toMatch(/notesEditable = false/);
    const cardSrc = readFileSync(join(process.cwd(), "components/planes/plan-card.tsx"), "utf8");
    expect(cardSrc).toContain("notesEditable={clinical.team}");
  });
});

describe("[HCR-UPLAN7] PlanTeamBody: equipo visible", () => {
  const ready = (followers: ReturnType<typeof planFollowers>) => ({ status: "ready" as const, followers, recipients: [] });

  it("responsable: él, los que lo siguen (con «era el responsable») y los botones", () => {
    const out = html(
      <PlanTeamBody
        programId="prog-1"
        responsibleName="Lic. Pérez"
        legacy={false}
        flags={{ team: true, canShare: true }}
        state={ready([
          { grantId: "g2", practitionerId: "pr-2", name: "Lic. Gómez", handoff: false },
          { grantId: "g1", practitionerId: "pr-3", name: "Lic. Zapata", handoff: true },
        ])}
        onStop={noop}
        onFollow={noop}
        onRetry={noop}
      />
    );
    const t = text(out);
    expect(out).toContain('aria-labelledby="plan-team-prog-1"');
    expect(t).toContain(`Lic. Pérez ${PLAN_TEAM_COPY.responsible}`);
    expect(t).toContain(`Lic. Gómez ${PLAN_TEAM_COPY.follows}`);
    expect(t).toContain(`Lic. Zapata ${PLAN_TEAM_COPY.followsHandoff}`);
    expect(PLAN_TEAM_COPY.followsHandoff).toBe("Sigue el plan (era el responsable)");
    expect(out).toContain(`>${PLAN_TEAM_COPY.follow}<`);
    expect(PLAN_TEAM_COPY.follow).toBe("Seguir el plan con…");
    expect(out).toContain(`aria-label="${PLAN_TEAM_COPY.stop}: Lic. Gómez"`);
  });

  it("miembro del equipo que no lo maneja: responsable + «Seguís este plan», sin compartir ni quitar", () => {
    const out = html(
      <PlanTeamBody
        programId="prog-1"
        responsibleName="Lic. Pérez"
        legacy={false}
        flags={{ team: true, canShare: false }}
        state={{ status: "idle" }}
        onStop={noop}
        onFollow={noop}
        onRetry={noop}
      />
    );
    expect(text(out)).toContain(PLAN_TEAM_COPY.youFollow);
    expect(out).not.toContain(PLAN_TEAM_COPY.follow);
    expect(out).not.toContain(PLAN_TEAM_COPY.stop);
  });

  it("error al cargar: aviso con «Reintentar»; legacy dice «Profesional a cargo»", () => {
    const out = html(
      <PlanTeamBody
        programId="prog-1"
        responsibleName="Lic. Pérez"
        legacy
        flags={{ team: true, canShare: true }}
        state={{ status: "error" }}
        onStop={noop}
        onFollow={noop}
        onRetry={noop}
      />
    );
    expect(out).toMatch(/role="alert"/);
    expect(text(out)).toContain(PLAN_TEAM_COPY.retry);
    expect(text(out)).toContain(PLAN_TEAM_COPY.responsibleLegacy);
    expect(out).not.toContain(`>${PLAN_TEAM_COPY.follow}<`);
  });

  it("«Dejar de compartir» pide confirmación ANTES del primer await (destructivo)", () => {
    const src = readFileSync(join(process.cwd(), "components/planes/plan-team.tsx"), "utf8");
    const fn = src.slice(src.indexOf("const stop = async"), src.indexOf("return (", src.indexOf("const stop = async")));
    expect(fn.indexOf("await confirm(")).toBeGreaterThan(-1);
    expect(fn.indexOf("await confirm(")).toBeLessThan(fn.indexOf("revokeClinicalGrant"));
  });
});

describe("[HCR-UPLAN8] título del plan por nivel (D-HCR-5)", () => {
  it("Sesiones del perfil: el título solo con nivel full", () => {
    expect(sesionesPlanTitle({ title: "Plan lumbar", level: "full" })).toBe("Plan lumbar");
    expect(sesionesPlanTitle({ title: "Plan lumbar", level: "admin" })).toBeNull();
  });
});
