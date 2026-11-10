/**
 * [CF5-L] Planes: render estático (`renderToStaticMarkup`, sin clics) de los componentes REALES con los estados de
 * carga que dejan `useSaveAction` + `Button busy/busyText`. Lo async (que el botón cambie EN el clic) no se ve con
 * React estable en node (UX §0): lo cubre `cf5-l-plan-save.test.ts` (corrida real de `runSave`) y el E2E.
 * Se mockean solo las actions (red) y `next/navigation`.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("@/lib/two-factor", () => ({ getStepUpOptions: async () => null }));
vi.mock("@/lib/plans-edit", () => ({
  archivePlanSessions: async () => ({ ok: false, error: "x" }),
  restoreSession: async () => ({ ok: false, error: "x" }),
}));
vi.mock("@/lib/plan-templates", () => ({
  listPlanTemplates: async () => [],
  setPlanTemplateArchived: async () => ({ ok: true, data: undefined }),
  deletePlanTemplate: async () => ({ ok: true, data: undefined }),
}));

import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { TemplateRowItem } from "@/components/planes/templates/template-list";
import { PlanSessionActions } from "@/components/planes/plan-session-actions";
import type { PlanEditTarget, PlanPermissions } from "@/components/planes/plan-editor-types";
import type { PlanTemplateRow } from "@/lib/plan-templates-types";

const render = (el: ReactElement) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>{el}</ConfirmProvider>
    </ToastProvider>
  );
const noop = () => {};

const UPDATED = new Date("2026-10-05T15:00:00.000Z");
const ROW: PlanTemplateRow = {
  id: "tpl-1",
  name: "Lumbalgia aguda",
  description: null,
  totalSessions: 10,
  frequency: 2,
  exerciseCount: 3,
  discipline: "KINESIOLOGY",
  serviceId: "svc-k",
  serviceName: "Sesión kinésica",
  durationMin: null,
  schedule: null,
  pricing: null,
  hasNotes: false,
  authorId: "pr-1",
  authorName: null,
  canEdit: true,
  archivedAt: null,
  createdAt: UPDATED,
  updatedAt: UPDATED,
} as PlanTemplateRow;

/** El `<button>` cuyo `aria-label` arranca con `label` (los de la fila llevan el nombre de la plantilla). */
function buttonTag(html: string, label: string): { tag: string; text: string } {
  const re = new RegExp(`<button[^>]*aria-label="${label}[^"]*"[^>]*>([^<]*)</button>`);
  const m = html.match(re);
  if (!m) throw new Error(`no hay botón «${label}» en ${html}`);
  return { tag: m[0], text: m[1] };
}

describe("[CF5-L5] plantillas: la fila dice qué botón está guardando", () => {
  it("quieta: Archivar y Borrar habilitados, sin aria-busy", () => {
    const html = render(<TemplateRowItem row={ROW} busy={null} onOpen={noop} onArchive={noop} onDelete={noop} />);
    for (const l of ["Archivar", "Borrar"]) {
      const b = buttonTag(html, l);
      expect(b.text).toBe(l);
      expect(b.tag).not.toContain("aria-busy");
      expect(b.tag).not.toContain("disabled");
    }
  });

  it("archivando: SOLO Archivar dice «Archivando…» con aria-busy; Borrar queda deshabilitado sin carga", () => {
    const html = render(<TemplateRowItem row={ROW} busy="archive" onOpen={noop} onArchive={noop} onDelete={noop} />);
    const a = buttonTag(html, "Archivar");
    expect(a.text).toBe("Archivando…");
    expect(a.tag).toContain('aria-busy="true"');
    const d = buttonTag(html, "Borrar");
    expect(d.text).toBe("Borrar");
    expect(d.tag).toContain("disabled");
    expect(d.tag).not.toContain("aria-busy");
  });

  it("borrando: «Borrando…»; una archivada que se restaura dice «Restaurando…»", () => {
    const del = render(<TemplateRowItem row={ROW} busy="delete" onOpen={noop} onArchive={noop} onDelete={noop} />);
    expect(buttonTag(del, "Borrar").text).toBe("Borrando…");
    const archived = { ...ROW, archivedAt: UPDATED } as PlanTemplateRow;
    const res = render(<TemplateRowItem row={archived} busy="archive" onOpen={noop} onArchive={noop} onDelete={noop} />);
    expect(buttonTag(res, "Restaurar").text).toBe("Restaurando…");
  });

  it("otra fila guardando (`locked`): los botones de esta no se pueden tocar, pero no dicen «…ando»", () => {
    const html = render(<TemplateRowItem row={ROW} busy={null} locked onOpen={noop} onArchive={noop} onDelete={noop} />);
    const a = buttonTag(html, "Archivar");
    expect(a.text).toBe("Archivar");
    expect(a.tag).toContain("disabled");
    expect(a.tag).not.toContain("aria-busy");
  });
});

describe("[CF5-L6] acciones por sesión sobre el hook", () => {
  const PLAN: PlanEditTarget = {
    programId: "prog-1",
    patientId: "pat-1",
    updatedAt: "2026-10-06T12:00:00.000Z",
    status: "ACTIVE",
    discipline: "KINESIOLOGY",
    pricingMode: "PER_SESSION",
    totalLive: 10,
    done: 4,
  };
  const MANAGER: PlanPermissions = { manage: true, schedule: true, authorize: true, restore: true, templates: true };

  it("en reposo nada dice «Archivando…» / «Restaurando…» ni lleva aria-busy", () => {
    const html = render(
      <PlanSessionActions
        plan={PLAN}
        session={{ id: "ses-3", ordinal: 3, state: "unbooked", sinTurno: true, archivedAt: null, booking: null }}
        permissions={MANAGER}
        onOpenEditor={noop}
        onChanged={noop}
      />
    );
    expect(html).toContain("Archivar sesión");
    expect(html).not.toContain("Archivando…");
    expect(html).not.toContain("aria-busy");
  });
});

describe("[CF5-L7] `components/planes/**`: el texto de carga sale del botón, no de ternarios sueltos", () => {
  const walk = (d: string): string[] =>
    readdirSync(d).flatMap((f) => {
      const p = join(d, f);
      return statSync(p).isDirectory() ? walk(p) : /\.tsx$/.test(f) ? [p] : [];
    });
  const files = walk("components/planes");

  it("ningún `{pending|saving|committing|… ? \"Guardando…\" :` (el «Guardando…» va en `busyText` con `busy`)", () => {
    const hits = files.flatMap((f) =>
      readFileSync(f, "utf8")
        .split("\n")
        .map((l, i) => ({ f, i: i + 1, l }))
        .filter(({ l }) => /\?\s*"Guardando…"\s*:/.test(l))
    );
    expect(hits.map((h) => `${h.f}:${h.i} ${h.l.trim()}`)).toEqual([]);
  });

  it("toda escritura de Planes pasa por `useSaveAction` (ningún `useTransition`/`setSaving` para guardar)", () => {
    const writers = files.filter((f) => /from "@\/lib\/(plans-lifecycle|plans-edit|plans|plans-move|plans-adopt|plan-templates|sessions)"/.test(readFileSync(f, "utf8")));
    for (const f of writers) {
      const src = readFileSync(f, "utf8");
      expect(src, f).not.toMatch(/\bsetSaving\(|\bsetCommitting\(|\bsetReducing\(|\bsetBusy\(/);
    }
    // Los que escriben importan el hook (planes-client solo LEE: `listSchedulablePlanSessions`).
    const mutating = writers.filter((f) => /\b(archivePlan|changePlanStatus|updatePlanDetails|restoreProgram|archivePlanSessions|restoreSession|addPlanSessions|repricePlan|renewPlanAuthorization|createPlan|replanPlan|generatePlanBookings|createPlanTemplate|updatePlanTemplate|setPlanTemplateArchived|deletePlanTemplate|rescheduleSession)\(/.test(readFileSync(f, "utf8")));
    expect(mutating.length).toBeGreaterThanOrEqual(7);
    for (const f of mutating) expect(readFileSync(f, "utf8"), f).toContain("useSaveAction(");
  });
});
