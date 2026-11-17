/**
 * [CF6-EJP-U3] CF6a W3 · C-EJP8 (parte UI, D-CF6-A15 «la plantilla marca y conserva el privado»; handoff
 * «EJP-TPL → EJP-U3»). Antes (§A.0 ítem 4) el drawer sacaba al guardar TODO ejercicio no asignable: con «Solo yo»
 * eso borraba en silencio el ejercicio privado de un colega de la plantilla compartida. Ahora:
 *   1. la fila del privado ajeno se ve como «Ejercicio privado» con el chip «Privado de {autor}» (sin contenido);
 *   2. guardar conserva sus ids (el server los acepta porque ya estaban: `existingExerciseIds` lo lee de la fila);
 *   3. al aplicar la plantilla al crear un plan, los privados no cargados se avisan aparte de los no disponibles;
 *   4. decisión de sesión EJP-U3-D1: un privado SÍ se puede quitar, pero explícito (confirmación con `useConfirm`),
 *      porque quitarlo es sin vuelta para quien no lo ve (no está en el buscador y el server lo rechaza como nuevo).
 *
 * Render estático real (`renderToStaticMarkup`) y la lógica pura exportada; se mockean solo las server actions (red),
 * `next/navigation` y `next/cache`. Molde: `tests/unit/render/templates.test.tsx`.
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("@/lib/bookings", () => ({ listServices: async () => [], listPractitioners: async () => [] }));
vi.mock("@/lib/exercises", () => ({ listExercises: async () => [] }));
vi.mock("@/lib/locations", () => ({ listLocations: async () => [] }));
vi.mock("@/lib/plans", () => ({ previewPlan: async () => ({ ok: false, error: "x" }), createPlan: async () => ({ ok: false, error: "x" }) }));
vi.mock("@/lib/plans-move", () => ({ previewReplanPlan: async () => ({ ok: false, error: "x" }), replanPlan: async () => ({ ok: false, error: "x" }) }));
vi.mock("@/lib/plans-adopt", () => ({
  previewGeneratePlanBookings: async () => ({ ok: false, error: "x" }),
  generatePlanBookings: async () => ({ ok: false, error: "x" }),
}));
vi.mock("@/lib/plans-read", () => ({ getPlanDetail: async () => ({ ok: false, error: "x" }), getPatientPlans: async () => ({ ok: true, data: [] }) }));
vi.mock("@/lib/diagnosis", () => ({
  getDiagnosisPlanPrefill: async () => ({ ok: false, error: "x" }),
  createPlanFromDiagnosis: async () => ({ ok: false, error: "x" }),
  searchPatientsForAssignment: async () => [],
}));
vi.mock("@/lib/patient-search", () => ({ searchPatientsForBooking: async () => [] }));
vi.mock("@/lib/plan-templates", () => ({
  listPlanTemplates: async () => [],
  getPlanTemplate: async () => ({ ok: false, error: "x" }),
  createPlanTemplate: async () => ({ ok: false, error: "x" }),
  updatePlanTemplate: async () => ({ ok: false, error: "x" }),
  setPlanTemplateArchived: async () => ({ ok: true, data: undefined }),
  getTemplatePrefill: async () => ({ ok: false, error: "x" }),
}));

import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import {
  TEMPLATE_COPY,
  TemplateForm,
  exerciseRemovalNeedsConfirm,
  privateExerciseRemoveConfirm,
  savedExerciseIds,
  templateDraftFromDetail,
  templateDraftToCreate,
  templateUpdatePatch,
  templateWithoutExercise,
  validateTemplateDraft,
  type TemplateDraft,
} from "@/components/planes/templates/template-drawer";
import { templatePrefillWarnings } from "@/components/planes/plan-editor-drawer";
import {
  PLAN_TEMPLATE_MAX_EXERCISES,
  PLAN_TEMPLATE_PRIVATE_NAME,
  PLAN_TEMPLATE_PRIVATE_ORPHAN_AUTHOR,
  PlanTemplateUpdateSchema,
  type PlanTemplateDetail,
  type PlanTemplateDetailExercise,
} from "@/lib/plan-templates-types";

const render = (el: ReactElement) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>{el}</ConfirmProvider>
    </ToastProvider>
  );
const noop = () => {};
const UPDATED = new Date("2026-11-17T15:00:00.000Z");
const REF = { id: "tpl-1", updatedAt: UPDATED };

const OWN: PlanTemplateDetailExercise = { id: "ex-1", name: "Puente", assignable: true, privateOf: null };
const PRIV: PlanTemplateDetailExercise = { id: "ex-p", name: PLAN_TEMPLATE_PRIVATE_NAME, assignable: false, privateOf: "Ana Gómez" };
const ORPHAN: PlanTemplateDetailExercise = {
  id: "ex-o",
  name: PLAN_TEMPLATE_PRIVATE_NAME,
  assignable: false,
  privateOf: PLAN_TEMPLATE_PRIVATE_ORPHAN_AUTHOR,
};
/** Archivado o fuera del catálogo (incluye un privado ajeno ARCHIVADO: el server lo manda sin `privateOf`, EJP-TPL-D3). */
const GONE: PlanTemplateDetailExercise = { id: "ex-9", name: "Ejercicio no disponible", assignable: false, privateOf: null };

function detail(exercises: PlanTemplateDetailExercise[]): PlanTemplateDetail {
  return {
    id: "tpl-1",
    name: "Lumbalgia aguda",
    description: null,
    totalSessions: 10,
    frequency: 2,
    exerciseCount: exercises.length,
    discipline: "KINESIOLOGY",
    serviceId: null,
    serviceName: null,
    durationMin: null,
    schedule: null,
    pricing: null,
    hasNotes: false,
    authorId: "pr-1",
    authorName: "Lic. Pérez",
    canEdit: true,
    archivedAt: null,
    createdAt: UPDATED,
    updatedAt: UPDATED,
    notes: null,
    exercises,
  };
}

const formHtml = (d: TemplateDraft, disabled = false) =>
  render(<TemplateForm draft={d} onChange={noop} services={[]} errors={{}} disabled={disabled} onAddExercises={noop} />);

/** El `<li>` de un ejercicio (por su id) en el HTML del form. */
function rowOf(html: string, id: string): string {
  const m = html.match(new RegExp(`<li[^>]*data-exercise-id="${id}"[^>]*>[\\s\\S]*?</li>`));
  expect(m, `falta la fila ${id}`).not.toBeNull();
  return m![0];
}

describe("[CF6-EJP-U3-1] la plantilla lista el privado ajeno con el chip «Privado de X», sin contenido", () => {
  it("el borrador copia `privateOf`; lo que suma el buscador entra con `privateOf: null`", () => {
    const d = templateDraftFromDetail(detail([OWN, PRIV, GONE]));
    expect(d.exercises).toEqual([
      { id: "ex-1", name: "Puente", assignable: true, privateOf: null },
      { id: "ex-p", name: PLAN_TEMPLATE_PRIVATE_NAME, assignable: false, privateOf: "Ana Gómez" },
      { id: "ex-9", name: "Ejercicio no disponible", assignable: false, privateOf: null },
    ]);
  });

  it("fila del privado: «Ejercicio privado» + «Privado de Ana Gómez», sin tachar ni «se saca al guardar»", () => {
    const html = formHtml(templateDraftFromDetail(detail([OWN, PRIV, GONE])));
    const priv = rowOf(html, "ex-p");
    expect(priv).toContain('data-private="true"');
    expect(priv).toContain(PLAN_TEMPLATE_PRIVATE_NAME);
    expect(priv).toContain(TEMPLATE_COPY.privateOf("Ana Gómez"));
    expect(TEMPLATE_COPY.privateOf("Ana Gómez")).toBe("Privado de Ana Gómez");
    expect(priv).not.toContain("line-through");
    expect(priv).not.toContain(TEMPLATE_COPY.exerciseUnavailable);
    // El archivado (sin `privateOf`) sigue como antes: tachado y «se saca al guardar».
    const gone = rowOf(html, "ex-9");
    expect(gone).toContain("line-through");
    expect(gone).toContain(TEMPLATE_COPY.exerciseUnavailable);
    expect(gone).not.toContain('data-private="true"');
    // El contador de «ya no están disponibles» cuenta SOLO el archivado, no el privado.
    // ZB-5 (CF6a): con uno solo, «se saca» (antes decía «se sacan»).
    expect(html).toContain("1 ejercicio ya no está disponible: se saca al guardar.");
    expect(html).not.toContain("2 ejercicios ya no están disponibles");
    // La aclaración del privado: se conserva al guardar.
    expect(html).toContain(TEMPLATE_COPY.privateKept(1));
  });

  it("autor que ya no está: «Privado de alguien que ya no está»", () => {
    const html = formHtml(templateDraftFromDetail(detail([ORPHAN])));
    expect(rowOf(html, "ex-o")).toContain("Privado de alguien que ya no está");
    expect(html).not.toContain("ya no está disponible");
    // ZB-6 (CF6a): sin «de un colega» (falso con el autor que ya no está; el chip de cada fila dice de quién es).
    expect(TEMPLATE_COPY.privateKept(1)).toBe("1 ejercicio es privado: no lo ves, pero se conserva al guardar.");
    expect(TEMPLATE_COPY.privateKept(2)).toBe("2 ejercicios son privados: no los ves, pero se conservan al guardar.");
  });

  it("solo lectura: el chip se ve igual y no hay «Quitar»", () => {
    const html = formHtml(templateDraftFromDetail(detail([PRIV])), true);
    expect(rowOf(html, "ex-p")).toContain("Privado de Ana Gómez");
    expect(html).not.toContain("Quitar");
  });
});

describe("[CF6-EJP-U3-2] guardar CONSERVA el privado (antes lo sacaba: §A.0 ítem 4)", () => {
  it("ids que se guardan: asignables + privados, en orden y sin repetidos; el archivado sale", () => {
    const d = templateDraftFromDetail(detail([PRIV, OWN, GONE, ORPHAN]));
    expect(savedExerciseIds(d)).toEqual(["ex-p", "ex-1", "ex-o"]);
    expect(savedExerciseIds({ exercises: [...d.exercises, { ...d.exercises[0] }] })).toEqual(["ex-p", "ex-1", "ex-o"]);
    expect(templateDraftToCreate(d).exerciseIds).toEqual(["ex-p", "ex-1", "ex-o"]);
  });

  it("abrir y guardar una plantilla con un privado (sin tocar nada): no hay nada que guardar (no ensucia el audit)", () => {
    const base = templateDraftFromDetail(detail([OWN, PRIV]));
    expect(templateUpdatePatch(base, base, REF)).toBeNull();
    // Renombrar no manda `exerciseIds`.
    expect(templateUpdatePatch(base, { ...base, name: "Otra" }, REF)).toEqual({
      id: "tpl-1",
      expectedUpdatedAt: UPDATED.toISOString(),
      name: "Otra",
    });
  });

  it("con un archivado al lado: el patch saca el archivado y MANDA el privado", () => {
    const base = templateDraftFromDetail(detail([OWN, PRIV, GONE]));
    const patch = templateUpdatePatch(base, base, REF);
    expect(patch).toEqual({ id: "tpl-1", expectedUpdatedAt: UPDATED.toISOString(), exerciseIds: ["ex-1", "ex-p"] });
    expect(PlanTemplateUpdateSchema.safeParse(patch).success).toBe(true);
  });

  it("sumar uno desde el buscador: el privado sigue en la lista que viaja", () => {
    const base = templateDraftFromDetail(detail([PRIV]));
    const next: TemplateDraft = { ...base, exercises: [...base.exercises, { id: "ex-2", name: "Plancha", assignable: true, privateOf: null }] };
    expect(templateUpdatePatch(base, next, REF)?.exerciseIds).toEqual(["ex-p", "ex-2"]);
  });

  it("el tope cuenta también los privados conservados (el server los cuenta)", () => {
    const many: PlanTemplateDetailExercise[] = Array.from({ length: PLAN_TEMPLATE_MAX_EXERCISES }, (_, i) => ({
      id: `ex-${i}`,
      name: `E${i}`,
      assignable: true,
      privateOf: null,
    }));
    const d = { ...templateDraftFromDetail(detail([...many, PRIV])), name: "x" };
    expect(validateTemplateDraft(d).exercises).toBe(`Como máximo ${PLAN_TEMPLATE_MAX_EXERCISES} ejercicios`);
    const atCap = { ...templateDraftFromDetail(detail([...many.slice(1), PRIV])), name: "x" };
    expect(validateTemplateDraft(atCap).exercises).toBeUndefined();
  });
});

describe("[CF6-EJP-U3-3] aplicar la plantilla al crear un plan: aviso de los privados no cargados", () => {
  const base = { droppedExercises: 0, privateDropped: { count: 0, authors: [] as string[] }, serviceDropped: false };

  it("sin nada descartado: ningún aviso", () => {
    expect(templatePrefillWarnings(base)).toEqual([]);
  });

  it("singular / plural, con los autores", () => {
    expect(templatePrefillWarnings({ ...base, privateDropped: { count: 1, authors: ["Ana Gómez"] } })).toEqual([
      "La plantilla tenía 1 ejercicio privado de Ana Gómez: no se cargó.",
    ]);
    expect(templatePrefillWarnings({ ...base, privateDropped: { count: 3, authors: ["Ana Gómez", "Luis Paz"] } })).toEqual([
      "La plantilla tenía 3 ejercicios privados de Ana Gómez y Luis Paz: no se cargaron.",
    ]);
    expect(
      templatePrefillWarnings({ ...base, privateDropped: { count: 3, authors: ["Ana Gómez", "Luis Paz", PLAN_TEMPLATE_PRIVATE_ORPHAN_AUTHOR] } })
    ).toEqual(["La plantilla tenía 3 ejercicios privados de Ana Gómez, Luis Paz y alguien que ya no está: no se cargaron."]);
  });

  it("los no disponibles y los privados se avisan por separado (EJP-TPL-D2: no se cuentan dos veces); el servicio también", () => {
    expect(
      templatePrefillWarnings({ droppedExercises: 2, privateDropped: { count: 1, authors: ["Ana Gómez"] }, serviceDropped: true })
    ).toEqual([
      "La plantilla tenía 2 ejercicios que ya no están disponibles: no se cargaron.",
      "La plantilla tenía 1 ejercicio privado de Ana Gómez: no se cargó.",
      "El servicio de la plantilla ya no está disponible: elegí otro.",
    ]);
    expect(templatePrefillWarnings({ ...base, droppedExercises: 1 })).toEqual(["La plantilla tenía 1 ejercicio que ya no está disponible: no se cargó."]);
  });

  it("el editor de planes toastea con este helper al aplicar la plantilla (no con un copy suelto)", () => {
    const src = readFileSync(join(process.cwd(), "components/planes/plan-editor-drawer.tsx"), "utf8");
    expect(src).toMatch(/for \(const w of templatePrefillWarnings\(t\.data\)\) toast\.warning\(w\)/);
    expect(src).not.toMatch(/t\.data\.droppedExercises/);
  });
});

describe("[CF6-EJP-U3-4] quitar un privado: se puede, pero explícito (EJP-U3-D1)", () => {
  it("la fila del privado tiene «Quitar» con un nombre accesible que dice de quién es", () => {
    const html = formHtml(templateDraftFromDetail(detail([OWN, PRIV])));
    expect(rowOf(html, "ex-p")).toContain('aria-label="Quitar Ejercicio privado (Privado de Ana Gómez)"');
    expect(rowOf(html, "ex-1")).toContain('aria-label="Quitar Puente"');
  });

  it("solo el privado pide confirmación; el resto se quita directo como siempre", () => {
    const d = templateDraftFromDetail(detail([OWN, PRIV, GONE]));
    expect(d.exercises.map(exerciseRemovalNeedsConfirm)).toEqual([false, true, false]);
  });

  it("el copy de la confirmación explica que no se puede volver a sumar", () => {
    expect(privateExerciseRemoveConfirm("Ana Gómez")).toEqual({
      title: "¿Quitar el ejercicio privado?",
      message:
        "Es privado de Ana Gómez: no lo ves y no lo vas a poder volver a sumar. Si cerrás sin guardar, queda como estaba.",
      confirmLabel: "Quitar",
      tone: "danger",
    });
  });

  it("quitado explícitamente: deja de viajar en el patch", () => {
    const base = templateDraftFromDetail(detail([OWN, PRIV]));
    const next = templateWithoutExercise(base, "ex-p");
    expect(next.exercises.map((x) => x.id)).toEqual(["ex-1"]);
    expect(templateUpdatePatch(base, next, REF)?.exerciseIds).toEqual(["ex-1"]);
  });

  it("el botón pasa por `useConfirm` antes de quitar un privado (nunca window.confirm)", () => {
    const src = readFileSync(join(process.cwd(), "components/planes/templates/template-drawer.tsx"), "utf8");
    expect(src).toMatch(/useOptionalConfirm\(\)/);
    expect(src).toMatch(/exerciseRemovalNeedsConfirm\(x\)/);
    expect(src).not.toMatch(/window\.confirm/);
  });
});
